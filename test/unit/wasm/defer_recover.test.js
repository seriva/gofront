// test/unit/wasm/defer_recover.test.js
// Tests for Task H4.4: Defer & Recover in WASM backend and JS-strict parity.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFiles, evictParseCache } from "../../../src/compiler.js";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertJsTargetsOutput,
	assertProgramOutput,
	assertValidWasm,
	assertWasmProgramOutput,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	lazyAllTargetsSuite,
	lazyOutputSuite,
	lazyProgramSuite,
	runProgram,
	runWasm,
	section,
	test,
} from "../helpers.js";

// Compiles `source` twice on one path for each target, as `gofront dev` does
// when the file is unchanged: the second type-check sees the lowered syntax
// tree the first compile left in the parse cache, so a deferred call's
// hoisted temporaries must type-check again.
function assertRecompiles(source, targets = ["js", "both", "wasm"]) {
	const dir = mkdtempSync(join(tmpdir(), "gofront-defer-"));
	try {
		const goPath = join(dir, "main.go");
		writeFileSync(goPath, source);
		for (const target of targets) {
			try {
				compileFiles([goPath], { forceTarget: target });
				const second = compileFiles([goPath], { forceTarget: target });
				if (target === "wasm") assertValidWasm(second.wasm);
			} catch (e) {
				throw new Error(`${target}: second compile failed: ${e.message}`);
			} finally {
				evictParseCache(goPath);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

section("WASM Defer — LIFO Execution Order");

test("Multiple defers execute in LIFO order", () => {
	const src = `
package main

var order []int

func record(x int) {
	order = append(order, x)
}

func Run() {
	order = nil
	defer record(1)
	defer record(2)
	defer record(3)
	record(0)
}

func Main() int {
	Run()
	return order[0]*1000 + order[1]*100 + order[2]*10 + order[3]
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 321n);
	assertEqual(res.jsRes, 321);
});

test("Defers execute on early return", () => {
	const src = `
package main

var logStr string

func Run(early bool) string {
	logStr = ""
	defer func() {
		logStr = logStr + "D1;"
	}()
	if early {
		return logStr + "Early;"
	}
	defer func() {
		logStr = logStr + "D2;"
	}()
	return logStr + "Normal;"
}

func Main() string {
	r1 := Run(true)
	s1 := logStr
	r2 := Run(false)
	s2 := logStr
	return r1 + "|" + s1 + "|" + r2 + "|" + s2
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	// When early=true:
	// return logStr + "Early;" evaluates to "Early;" before D1 runs.
	// Then D1 runs: logStr becomes "D1;".
	// When early=false:
	// returns "Normal;" before D2 and D1 run.
	// D2 runs (logStr = "D2;"), then D1 runs (logStr = "D2;D1;").
	assertEqual(res.wasmRes, "Early;|D1;|Normal;|D2;D1;");
	assertEqual(res.jsRes, "Early;|D1;|Normal;|D2;D1;");
});

test("Defers inside loops execute in reverse order", () => {
	const src = `
package main

var out string

func appendStr(s string) {
	out = out + s
}

func Run() string {
	out = ""
	for i := 0; i < 3; i++ {
		v := i
		defer func() {
			if v == 0 {
				out = out + "0"
			} else if v == 1 {
				out = out + "1"
			} else {
				out = out + "2"
			}
		}()
	}
	out = out + "start:"
	return out
}

func Main() string {
	ret := Run()
	return ret + "|" + out
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	// LIFO: loop 0, 1, 2 queued defers; they run 2, 1, 0
	assertEqual(res.wasmRes, "start:|start:210");
	assertEqual(res.jsRes, "start:|start:210");
});

test("Deferred function arguments are evaluated when defer statement is executed", () => {
	const src = `
package main

var result int

func save(x int) {
	result = x
}

func Run() int {
	x := 10
	defer save(x)
	x = 20
	return x
}

func Main() int {
	ret := Run()
	return ret*100 + result
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	// ret is 20, result is 10 (evaluated at defer time) -> 2010
	assertEqual(res.wasmRes, 2010n);
	assertEqual(res.jsRes, 2010);
});

section("WASM Defer — Named Return Values");

test("Defer can read and mutate named return values", () => {
	const src = `
package main

func Compute() (res int) {
	defer func() {
		res = res + 5
	}()
	return 10
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Compute");
	// return 10 sets res = 10, defer adds 5 -> 15
	assertEqual(res.wasmRes, 15n);
	assertEqual(res.jsRes, 15);
});

test("Naked return with defer mutating named return values", () => {
	const src = `
package main

func Compute() (res int) {
	res = 40
	defer func() {
		res = res + 2
	}()
	return
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Compute");
	assertEqual(res.wasmRes, 42n);
	assertEqual(res.jsRes, 42);
});

test("Multiple named returns mutated in defer", () => {
	const src = `
package main

func SwapAndInc(a int, b int) (x int, y int) {
	defer func() {
		x = x + 10
		y = y + 20
	}()
	return b, a
}

func Main() int {
	x, y := SwapAndInc(1, 2)
	// x should be 2 + 10 = 12
	// y should be 1 + 20 = 21
	return x*100 + y
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 1221n);
	assertEqual(res.jsRes, 1221);
});

section("WASM Recover — Basic Recovery");

test("recover() catches panic and function returns normally", () => {
	const src = `
package main

func SafeDiv(a int, b int) (res int) {
	defer func() {
		if r := recover(); r != nil {
			res = -1
		}
	}()
	if b == 0 {
		panic("divide by zero")
	}
	return a / b
}

func Main() int {
	ok := SafeDiv(10, 2)
	bad := SafeDiv(10, 0)
	return ok*100 + bad
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	// ok is 5, bad is -1 -> 500 - 1 = 499
	assertEqual(res.wasmRes, 499n);
	assertEqual(res.jsRes, 499);
});

test("println of a recovered panic value prints an interface shape on wasm", async () => {
	const src = `package main
func main() {
	defer func() { println(recover()) }()
	panic("boom")
}`;
	const out = await runProgram(src, { target: "wasm" });
	assert(
		/^\(0x[0-9a-f]+,0x[0-9a-f]+\)\n$/.test(out),
		`recovered value line ${JSON.stringify(out)}`,
	);
});

test("recover() returns nil when there is no panic", () => {
	const src = `
package main

var wasNil bool

func Run() {
	defer func() {
		r := recover()
		wasNil = (r == nil)
	}()
}

func Main() int {
	Run()
	if wasNil {
		return 1
	}
	return 0
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 1n);
	assertEqual(res.jsRes, 1);
});

test("recover() outside of defer returns nil", () => {
	const src = `
package main

func Main() int {
	r := recover()
	if r == nil {
		return 1
	}
	return 0
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 1n);
	assertEqual(res.jsRes, 1);
});

test("recover() recovers panic message string", () => {
	const src = `
package main

func CatchMessage() (msg string) {
	defer func() {
		if r := recover(); r != nil {
			msg = r.(string)
		}
	}()
	panic("custom panic message")
	return "unreached"
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("CatchMessage");
	assertEqual(res.wasmRes, "custom panic message");
	assertEqual(res.jsRes, "custom panic message");
});

section("WASM Panic & Recover — Unwinding & Propagation");

test("Unrecovered panic unwinds through defers and propagates to caller", () => {
	const src = `
package main

var trace string

func inner() {
	defer func() {
		trace = trace + "inner_defer;"
	}()
	panic("inner_panic")
}

func outer() string {
	defer func() {
		if r := recover(); r != nil {
			trace = trace + "recovered:" + r.(string) + ";"
		}
	}()
	defer func() {
		trace = trace + "outer_defer;"
	}()
	inner()
	return "unreached"
}

func Main() string {
	trace = ""
	outer()
	return trace
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, "inner_defer;outer_defer;recovered:inner_panic;");
	assertEqual(res.jsRes, "inner_defer;outer_defer;recovered:inner_panic;");
});

test("Unrecovered panic rethrows to JS host with original message", () => {
	const src = `
package main

var deferRan bool

func Run() {
	defer func() {
		deferRan = true
	}()
	panic("uncaught wasm panic")
}
`;
	const hybrid = compileHybrid(src);
	// Both JS and WASM will throw "uncaught wasm panic"
	hybrid.run("Run");
});

test("Runtime error (integer divide by zero) can be recovered", () => {
	const src = `
package main

func SafeDiv(a int, b int) int {
	var recovered bool
	defer func() {
		if r := recover(); r != nil {
			recovered = true
		}
	}()
	_ = recovered
	v := a / b
	return v
}

func Main() int {
	return SafeDiv(10, 0)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 0n);
	assertEqual(res.jsRes, 0);
});

section("WASM Defer — Regression Tests (Review Findings)");

test("Blank identifier in named returns with defer and naked return", () => {
	const src = `
package main

func Run() (a int, _ string, b int) {
	defer func() {
		a = a + 1
		b = b + 2
	}()
	a = 10
	b = 20
	return
}

func Main() int {
	a, _, b := Run()
	return a*100 + b
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 1122n);
	assertEqual(res.jsRes, 1122);
});

test("Nested panic & recover preserves outer unrecovered panic on stack", () => {
	const src = `
package main

var trace string

func inner() {
	defer func() {
		if r := recover(); r != nil {
			trace = trace + "inner_rec:" + r.(string) + ";"
		}
	}()
	panic("inner_panic")
}

func outer() {
	defer func() {
		if r := recover(); r != nil {
			trace = trace + "outer_rec:" + r.(string) + ";"
		}
	}()
	defer func() {
		trace = trace + "outer_defer1;"
		inner()
	}()
	panic("outer_panic")
}

func Main() string {
	trace = ""
	outer()
	return trace
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(
		res.wasmRes,
		"outer_defer1;inner_rec:inner_panic;outer_rec:outer_panic;",
	);
	assertEqual(
		res.jsRes,
		"outer_defer1;inner_rec:inner_panic;outer_rec:outer_panic;",
	);
});

test("Multi-value call arguments in defer: defer f(g())", () => {
	const src = `
package main

func pair() (int, int) {
	return 10, 20
}

var sum int

func add(a int, b int) {
	sum = a + b
}

func Run() {
	defer add(pair())
}

func Main() int {
	Run()
	return sum
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 30n);
	assertEqual(res.jsRes, 30);
});

test("Method receiver and function variable evaluation hoisted at defer time", () => {
	const src = `
package main

type Counter struct {
	val int
}

func (c *Counter) Add(x int) {
	c.val = c.val + x
}

var res1 int
var res2 int

func RunReceiver() {
	c1 := &Counter{val: 10}
	c2 := &Counter{val: 100}
	c := c1
	defer c.Add(5)
	c = c2
	res1 = c1.val
	res2 = c2.val
}

var out int

func RunFnVar() {
	f1 := func() { out = 10 }
	f2 := func() { out = 20 }
	f := f1
	defer f()
	f = f2
}

func Main() int {
	RunReceiver()
	RunFnVar()
	return res1*10000 + res2*10 + out
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	// In RunReceiver: at return time, res1 is 10, res2 is 100.
	// After defer c1.Add(5) runs, c1.val becomes 15, c2.val remains 100.
	// In RunFnVar: f1() runs in defer, out becomes 10.
	// Return value: 10 * 10000 + 100 * 10 + 10 = 101010
	assertEqual(res.wasmRes, 101010n);
	assertEqual(res.jsRes, 101010);
});

test("Explicit panic with integer variable matches JS error message", () => {
	const src = `
package main

func Fail(code int) {
	panic(code)
}

func Main() {
	Fail(404)
}
`;
	const hybrid = compileHybrid(src);
	hybrid.run("Main");
});

section("Recoverable nil traps");

test("nil dereferences, nil func calls and other traps are recoverable panics", async () => {
	await assertProgramOutput(
		`package main


type N struct{ v int }

func (n N) Val() int { return n.v }
func (n *N) Inc()    { n.v++ }

type S struct{ A int }

type St struct{ cb func() int }

type H func()

func try(name string, f func()) {
	defer func() { println(name, "recovered:", recover() != nil) }()
	f()
}

func nested(f func()) {
	defer func() { recover() }()
	func() { f() }()
}

func Bump(old int) (res int) {
	defer func() { res = old + 1 }()
	return 0
}

func main() {
	var np *N
	try("value method on nil pointer", func() { println(np.Val()) })
	try("pointer method on nil pointer", func() { np.Inc() })
	var p *S
	try("deref nil struct pointer", func() { _ = *p })
	try("field of nil pointer", func() { println(p.A) })
	var ip *int
	try("deref nil int pointer", func() { println(*ip) })
	var fn func()
	try("nil func", func() { fn() })
	var h H
	try("nil named func", func() { h() })
	var st St
	try("nil func field", func() { st.cb() })
	fs := make([]func() int, 2)
	try("nil func element", func() { fs[1]() })
	z := 0
	try("division by zero", func() { println(1 / z) })
	try("index out of range", func() { var xs []int; _ = xs[3] })
	try("nil map write", func() { var m map[string]int; m["a"] = 1 })
	nested(func() { var q *S; _ = *q })
	println(Bump(1))
}
`,
		`value method on nil pointer recovered: true
pointer method on nil pointer recovered: true
deref nil struct pointer recovered: true
field of nil pointer recovered: true
deref nil int pointer recovered: true
nil func recovered: true
nil named func recovered: true
nil func field recovered: true
nil func element recovered: true
division by zero recovered: true
index out of range recovered: true
nil map write recovered: true
2
`,
	);
});

section("Runtime panics recover as error values");

const runPanicRecoverProgramSuite = lazyProgramSuite(`package main

import (
	"errors"
	"fmt"
)

func CaseRecoveredOOBError() {
	defer func() {
		r := recover()
		e, ok := r.(error)
		println(ok)
		if ok {
			println(e.Error())
		}
	}()
	a := []int{1}
	i := 5
	println(a[i])
}

func CaseSwitchClauseDefer1() {
	for i := 1; i <= 2; i++ {
		switch i {
		case 1:
			s := "zero"
			defer func() { println("deferred", s) }()
		case 2:
			s := i
			defer func() { println("deferred2", s-1) }()
		}
	}
}

func CaseSwitchClauseDefer2() {
	for i := 1; i <= 2; i++ {
		switch i {
		case 1, 2:
			s := i
			defer func() {
				if s == 1 {
					println("deferred zero")
				} else {
					println("deferred2", s-1)
				}
			}()
		}
	}
}

func CaseRecoverIntType() {
	defer func() {
		r := recover()
		fmt.Printf("%T %v\\n", r, r)
		switch v := r.(type) {
		case string:
			fmt.Println("string", v)
		case int:
			fmt.Println("int", v)
		}
	}()
	panic(42)
}

func tryPrintf(f func()) {
	defer func() {
		r := recover()
		fmt.Printf("%T %v\\n", r, r)
	}()
	f()
}

func CaseRecoverFloatBool() {
	tryPrintf(func() { panic(1.5) })
	tryPrintf(func() { panic(true) })
}

type Code int

func CaseRecoverSizedCode() {
	tryPrintf(func() { panic(int64(7)) })
	tryPrintf(func() { panic(Code(3)) })
}

type P struct{ X, Y int }

func CaseRecoverStructError() {
	tryPrintf(func() { panic(P{1, 2}) })
	tryPrintf(func() { panic(errors.New("bad")) })
	tryPrintf(func() { panic("text") })
}

func CaseRecoverIntEqual() {
	defer func() {
		r := recover()
		fmt.Println(r == 42, r == "42")
		fmt.Printf("%T\\n", r)
	}()
	panic(42)
}

type MyErr struct{}

func (MyErr) Error() string { return "mine" }

func CaseRecoverFormattedErr() {
	tryPrintf(func() { panic(MyErr{}) })
	tryPrintf(func() { panic(errors.New("bad")) })
}

type T int
type Str string

func CaseRecoverFormattedTyped() {
	tryPrintf(func() { panic(true) })
	tryPrintf(func() { panic(uint64(1) << 63) })
	tryPrintf(func() { panic(T(5)) })
	tryPrintf(func() { panic(Str("s")) })
	tryPrintf(func() { panic(1 + 2i) })
}

func main() {}
`);

const runDeferPanicAllTargetsSuite = lazyAllTargetsSuite(`package main

import "fmt"

type rt string

func (rt) Error() string { return "boom" }

func CasePreserveErrValue() {
	defer func() {
		r := recover()
		fmt.Println(r)
		e, ok := r.(rt)
		fmt.Println(ok, string(e))
	}()
	panic(error(rt("q")))
}

func CaseStringPanicNotError() {
	defer func() {
		r := recover()
		_, ok := r.(error)
		_, isStr := r.(string)
		fmt.Println(ok, isStr, r)
	}()
	panic("runtime error: foo")
}

func CaseDefinedStringErrType() {
	defer func() {
		r := recover()
		fmt.Println(r)
		_, ok := r.(rt)
		fmt.Println(ok)
	}()
	panic(rt("q"))
}

func main() {}
`);

test("a recovered index-out-of-range panic is an error with the Go message", async () => {
	await runPanicRecoverProgramSuite(
		"CaseRecoveredOOBError",
		"true\nruntime error: index out of range [5] with length 1\n",
	);
});

section("WASM Defer — closures in switch clauses");

test("deferred closures capture clause locals of different types", async () => {
	await runPanicRecoverProgramSuite(
		"CaseSwitchClauseDefer1",
		"deferred2 1\ndeferred zero\n",
	);
});

test("deferred closure in a switch clause inside a loop", async () => {
	await runPanicRecoverProgramSuite(
		"CaseSwitchClauseDefer2",
		"deferred2 1\ndeferred zero\n",
	);
});

section("Non-string panic values");

test("panic and recover preserve error values", async () => {
	await runDeferPanicAllTargetsSuite("CasePreserveErrValue", "boom\ntrue q\n");
});

section("Host imports that throw");

test("a host import that throws is recoverable and returns the message", () => {
	const src = `package main

func Main() (res string) {
	defer func() {
		r := recover()
		if s, ok := r.(string); ok {
			res = s
		} else {
			res = "other"
		}
	}()
	s := "abc"
	n := 0
	if s+s == "x" {
		n = 1
	}
	if n == 0 {
		return "no panic"
	}
	return "x"
}`;
	const { wasm, stringTable } = compileWasm(src);
	const { exports } = runWasm(wasm, {
		stringTable,
		extraImports: {
			env: {
				str_concat: () => {
					throw new Error("host boom");
				},
			},
		},
	});
	assertEqual(exports.Main(), "host boom");
});

section("Panic values keep their type");

test("a user string panic that reads like a runtime error is not an error", async () => {
	await runDeferPanicAllTargetsSuite(
		"CaseStringPanicNotError",
		"false true runtime error: foo\n",
	);
});

test("panic with a defined string error type keeps its type and Error method", async () => {
	await runDeferPanicAllTargetsSuite(
		"CaseDefinedStringErrType",
		"boom\ntrue\n",
	);
});

test("recover() returns an int panic value with its dynamic type", async () => {
	await runPanicRecoverProgramSuite("CaseRecoverIntType", "int 42\nint 42\n");
});

test("recover() returns float and bool panic values with their types", async () => {
	await runPanicRecoverProgramSuite(
		"CaseRecoverFloatBool",
		"float64 1.5\nbool true\n",
	);
});

test("recover() returns sized and defined number panic values with their types", async () => {
	await runPanicRecoverProgramSuite(
		"CaseRecoverSizedCode",
		"int64 7\nmain.Code 3\n",
	);
});

test("recover() keeps struct and error panic values", async () => {
	await runPanicRecoverProgramSuite(
		"CaseRecoverStructError",
		"main.P {1 2}\n*errors.errorString bad\nstring text\n",
	);
});

test("recover() returns an untyped rune panic value as an int32", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	defer func() {
		r := recover()
		fmt.Printf("%T %v\\n", r, r)
		fmt.Println(r == int32(97))
	}()
	panic('a')
}
`,
		"int32 97\ntrue\n",
	);
});

test("an uncaught rune panic still reaches the host as an Error with its text", () => {
	const src = `package main

func Fail() {
	panic('a')
}

func Main() {
	Fail()
}
`;
	const { wasm, stringTable } = compileWasm(src);
	assertValidWasm(wasm);
	const { exports } = runWasm(wasm, { stringTable });
	let err = null;
	try {
		exports.Main();
	} catch (e) {
		err = e;
	}
	assert(err instanceof Error, "expected an Error");
	assert(err.message.includes("97"), `message was ${err?.message}`);
});

test("a recovered integer panic value compares equal to the integer", async () => {
	await runPanicRecoverProgramSuite("CaseRecoverIntEqual", "true false\nint\n");
});

test("an uncaught integer panic still reaches the host as an Error with its text", () => {
	const src = `package main

func Fail() {
	panic(42)
}

func Main() {
	Fail()
}
`;
	const { wasm, stringTable } = compileWasm(src);
	const { exports } = runWasm(wasm, { stringTable });
	let err = null;
	try {
		exports.Main();
	} catch (e) {
		err = e;
	}
	assert(err instanceof Error, "expected an Error");
	assert(err.message.includes("42"), `message was ${err?.message}`);
});

section("Uncaught panic text of basic and defined values");

// The message of the Error a `wasm` export throws when it panics with
// `expr` (declared types in `decls`), as `go run` prints after `panic: `.
function uncaughtPanicText(
	expr,
	{ decls = "", imports = "", viaAny = false, body: custom = null } = {},
) {
	const body =
		custom ?? (viaAny ? `var v any = ${expr}\n\tpanic(v)` : `panic(${expr})`);
	const src = `package main

import (
	"errors"
	"math"
	${imports}
)

var _ = errors.New
var _ = math.NaN

${decls}

func Main() {
	${body}
}
`;
	const { wasm, stringTable } = compileWasm(src);
	assertValidWasm(wasm);
	const { exports } = runWasm(wasm, { stringTable });
	try {
		exports.Main();
	} catch (e) {
		assert(e instanceof Error, `expected an Error, got ${e}`);
		return e.message;
	}
	throw new Error("expected a panic");
}

const PANIC_DECLS = `
type Str string
type T int
type U uint32
type F float64
type B bool
type I8 int8
type C complex128
type C64 complex64
`;

const PANIC_TEXTS = [
	["true", "true"],
	["false", "false"],
	["uint64(1) << 63", "9223372036854775808"],
	["uint32(1) << 31", "2147483648"],
	["uint(7)", "7"],
	["uint16(65535)", "65535"],
	["uintptr(5)", "5"],
	["int8(-3)", "-3"],
	["int64(-9)", "-9"],
	["42", "42"],
	["'a'", "97"],
	["1.5", "1.5"],
	['"s"', "s"],
	["uint8(200)", "200"],
	["1 + 2i", "(1+2i)"],
	["complex64(1 + 2i)", "(1+2i)"],
	["1 - 2i", "(1-2i)"],
	["1 + 0i", "(1+0i)"],
	["complex(1, math.Copysign(0, -1))", "(1-0i)"],
	["complex(0, 0)", "(0+0i)"],
	["complex(math.Copysign(0, -1), math.Copysign(0, -1))", "(-0-0i)"],
	["complex(math.Inf(1), math.Inf(-1))", "(+Inf-Infi)"],
	["complex(1, math.Inf(1))", "(1+Infi)"],
	["complex(math.NaN(), math.NaN())", "(NaN+NaNi)"],
	["complex(1, math.NaN())", "(1+NaNi)"],
	["complex64(complex(1.5, -2.5))", "(1.5-2.5i)"],
	['Str("s")', 'main.Str("s")'],
	["T(5)", "main.T(5)"],
	["U(2147483648)", "main.U(2147483648)"],
	["F(1.5)", "main.F(1.5)"],
	["B(true)", "main.B(true)"],
	["I8(-4)", "main.I8(-4)"],
	["C(1 + 2i)", "main.C(1+2i)"],
	["C64(1 - 2i)", "main.C64(1-2i)"],
];

for (const [expr, text] of PANIC_TEXTS) {
	test(`an uncaught panic(${expr}) reaches the host as ${text}`, () => {
		assertEqual(uncaughtPanicText(expr, { decls: PANIC_DECLS }), text);
	});
}

for (const [expr, text] of PANIC_TEXTS) {
	test(`an uncaught panic of ${expr} held in an any reaches the host as ${text}`, () => {
		assertEqual(
			uncaughtPanicText(expr, { decls: PANIC_DECLS, viaAny: true }),
			text,
		);
	});
}

const METHOD_DECLS = `
type MyErr struct{}
func (MyErr) Error() string { return "mine" }
type S struct{}
func (S) String() string { return "str" }
type Both struct{}
func (Both) Error() string { return "err" }
func (Both) String() string { return "strr" }
type PE struct{}
func (*PE) Error() string { return "pe" }
type TS int
func (t TS) String() string { return "ts" }
type TE int
func (t TE) Error() string { return "te" }
type SE string
func (s SE) Error() string { return "se:" + string(s) }
type In struct{}
func (In) Error() string { return "inner" }
type Out struct{ In }
type P struct{ X int }
type Arr [2]int
type CS string
func (CS) String() string { return "cs" }
type CC complex128
func (CC) String() string { return "cc" }
`;

const METHOD_TEXTS = [
	['errors.New("bad")', "bad"],
	["MyErr{}", "mine"],
	["S{}", "str"],
	["Both{}", "err"],
	["&PE{}", "pe"],
	["TS(1)", "ts"],
	["TE(2)", "te"],
	['SE("x")', "se:x"],
	["Out{}", "inner"],
	["&Out{}", "inner"],
	['CS("a")', "cs"],
	["CC(1 + 2i)", "cc"],
	["P{3}", "[panic object]"],
	["&P{3}", "[panic object]"],
	["[2]int{1, 2}", "[panic object]"],
	["Arr{1, 2}", "[panic object]"],
	["[]int{1}", "[panic object]"],
	['map[string]int{"a": 1}', "[panic object]"],
	["func() {}", "[panic object]"],
];

for (const [expr, text] of METHOD_TEXTS) {
	test(`an uncaught panic(${expr}) reaches the host as ${text}`, () => {
		assertEqual(uncaughtPanicText(expr, { decls: METHOD_DECLS }), text);
	});
	test(`an uncaught panic of ${expr} held in an any reaches the host as ${text}`, () => {
		assertEqual(
			uncaughtPanicText(expr, { decls: METHOD_DECLS, viaAny: true }),
			text,
		);
	});
}

test("an uncaught panic of an error variable reaches the host as its Error text", () => {
	assertEqual(
		uncaughtPanicText("e", {
			decls: `${METHOD_DECLS}
var e error = MyErr{}`,
		}),
		"mine",
	);
});

test("an uncaught panic with an Error method needs no use of the error type", () => {
	const src = `package main

type MyErr struct{}

func (MyErr) Error() string { return "mine" }

func Main() {
	panic(MyErr{})
}
`;
	const { wasm, stringTable } = compileWasm(src);
	assertValidWasm(wasm);
	const { exports } = runWasm(wasm, { stringTable });
	try {
		exports.Main();
	} catch (e) {
		assertEqual(e.message, "mine");
		return;
	}
	throw new Error("expected a panic");
});

test("recover() still returns the error value of a panic whose text is formatted", async () => {
	await runPanicRecoverProgramSuite(
		"CaseRecoverFormattedErr",
		"main.MyErr mine\n*errors.errorString bad\n",
	);
});

section("panic(nil)");

const PANIC_NIL_SOURCES = {
	"panic(nil)": "panic(nil)",
	"panic of a nil any": "var a any\n\tpanic(a)",
	"panic of a nil error": "var e error\n\tpanic(e)",
};

for (const [name, body] of Object.entries(PANIC_NIL_SOURCES)) {
	const src = `package main

import "fmt"

func main() {
	defer func() {
		r := recover()
		fmt.Printf("%T %v\\n", r, r)
	}()
	${body}
}
`;
	test(`${name} recovers a *runtime.PanicNilError on wasm`, async () => {
		await assertWasmProgramOutput(
			src,
			"*runtime.PanicNilError panic called with nil argument\n",
		);
	});
	test(`${name} still recovers nil on the JS targets`, async () => {
		await assertJsTargetsOutput(src, "<nil> <nil>\n");
	});
	test(`an uncaught ${name} reaches the host as an Error`, () => {
		assertEqual(
			uncaughtPanicText("", {
				body,
			}),
			"panic called with nil argument",
		);
	});
}

test("the value of panic(nil) is a non-nil error", async () => {
	await assertWasmProgramOutput(
		`package main


func main() {
	defer func() {
		r := recover()
		e, ok := r.(error)
		println(r != nil, ok, e.Error())
	}()
	panic(nil)
}
`,
		"true true panic called with nil argument\n",
	);
});

test("a typed nil pointer in an interface is not a nil panic", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type E struct{}

func (*E) Error() string { return "e" }

func main() {
	defer func() {
		r := recover()
		fmt.Printf("%T\\n", r)
	}()
	var p *E
	panic(p)
}
`,
		"*main.E\n",
	);
});

test("recover() still returns the typed value of a panic whose text is formatted", async () => {
	await runPanicRecoverProgramSuite(
		"CaseRecoverFormattedTyped",
		"bool true\nuint64 9223372036854775808\nmain.T 5\nmain.Str s\ncomplex128 (1+2i)\n",
	);
	await assertWasmProgramOutput(
		`package main

import "fmt"

func try(f func()) {
	defer func() {
		r := recover()
		fmt.Printf("%T %v\\n", r, r)
	}()
	f()
}

func main() {
	try(func() { panic(complex64(1 - 2i)) })
}
`,
		"complex64 (1-2i)\n",
	);
	await assertWasmProgramOutput(
		`package main

type C complex128

func main() {
	defer func() {
		r := recover()
		c, ok := r.(C)
		println(ok, real(c), imag(c))
	}()
	panic(C(3 + 4i))
}
`,
		"true 3 4\n",
	);
});

test("uncaught panic of simd and shared values reports [panic object] on wasm", () => {
	assertEqual(
		uncaughtPanicText("simd.NewF32x4(1, 2, 3, 4)", {
			imports: `"gofront/simd"`,
		}),
		"[panic object]",
	);
	assertEqual(
		uncaughtPanicText("sbuf", {
			imports: `"gofront/shared"`,
			decls: "var sbuf = shared.NewFloat32(2)",
		}),
		"[panic object]",
	);
});

test("uncaught panic of mangled and local defined basic types omits internal suffixes", async () => {
	const cases = [
		[
			`package main
type Map int
func main() { panic(Map(5)) }`,
			"main.Map(5)",
		],
		[
			`package main
type T int
func f() {
	type T int
	panic(T(5))
}
func main() { f() }`,
			"main.T(5)",
		],
		[
			`package main
type Map string
func f() {
	type Map string
	var v any = Map("hi")
	panic(v)
}
func main() { f() }`,
			'main.Map("hi")',
		],
	];
	for (const [src, want] of cases) {
		let err = null;
		try {
			await runProgram(src, { target: "wasm" });
		} catch (e) {
			err = e;
		}
		assert(err instanceof Error, `expected Error for ${want}, got ${err}`);
		assertEqual(err.message, want);
	}
});

test("uncaught panic of foreign wasm-package defined basic types uses package qualifier", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/util.go": `//gofront:target wasm
package util

type Map int
type T int
type S string
type C complex128

func PanicMap() { panic(Map(5)) }
func PanicT() { panic(T(5)) }
func PanicS() { panic(S("x")) }
func PanicC() { panic(C(1 + 2i)) }
func PanicLocal() {
	type T int
	panic(T(7))
}
`,
			"main.go": `//gofront:target wasm
package main

import "./util"

func RunMap() { util.PanicMap() }
func RunT() { util.PanicT() }
func RunS() { util.PanicS() }
func RunC() { util.PanicC() }
func RunLocal() { util.PanicLocal() }
`,
		},
		{ exports: ["RunMap", "RunT", "RunS", "RunC", "RunLocal"] },
	);
	for (const [fn, want] of [
		["RunMap", "util.Map(5)"],
		["RunT", "util.T(5)"],
		["RunS", 'util.S("x")'],
		["RunC", "util.C(1+2i)"],
		["RunLocal", "util.T(7)"],
	]) {
		let err = null;
		try {
			mod[fn]();
		} catch (e) {
			err = e;
		}
		assert(err instanceof Error, `expected Error for ${fn}, got ${err}`);
		assertEqual(err.message, want);
	}
});

section("WASM Defer — untyped constant arguments");

const DEFER_CONST_SUITE_SRC = `package main

import "fmt"

type MyFloat float64
type MyInt int
type MyS string

const kConst = 1.5

func fUntyped(x float64, n int8, s float32) { fmt.Println(x, n, s) }
func fDefined(x MyFloat, n MyInt, s MyS)    { fmt.Println(x, n, s) }
func fConstExpr(x MyFloat, y MyFloat)       { fmt.Println(x, y) }
func fBool(b bool)                          { println(b) }
func fp(p *int)                             { fmt.Println("ptr", p == nil) }
func fs(p fmt.Stringer)                     { fmt.Println("stringer", p == nil) }
func fe(p error)                            { fmt.Println("error", p == nil) }
func fa(p any)                              { fmt.Println("any", p == nil) }
func fl(p []int)                            { fmt.Println("slice", p == nil) }
func fm(p map[string]int)                   { fmt.Println("map", p == nil) }
func ff(p func())                           { fmt.Println("func", p == nil) }
func fPtr(p *int)                           { println(p == nil) }
func id[T any](x T, y complex128)           { fmt.Println(x, y) }
func idf[T any](x T, y float64)             { fmt.Println(x, y) }

func CaseUntypedConst() {
	defer fUntyped(2, 3, 1)
	fmt.Println("body")
}

func CaseDefinedConst() {
	defer fDefined(2.5, 3, "a")
	fmt.Println("body")
}

func CaseNamedConstExpr() {
	defer fConstExpr(kConst, kConst*2+1)
	fmt.Println("body")
}

func CaseUntypedBool() {
	x := 1
	defer fBool(x == 1)
	x = 2
}

func CaseDeferNilAll() {
	defer fp(nil)
	defer fs(nil)
	defer fe(nil)
	defer fa(nil)
	defer fl(nil)
	defer fm(nil)
	defer ff(nil)
	fmt.Println("body")
}

func CaseTypedNilVar() {
	var p *int
	defer fPtr(p)
	v := 1
	p = &v
}

func CaseInferredGeneric() {
	defer id(1, 2)
	defer idf("a", 2)
	defer id[int](1, 2)
	fmt.Println("body")
}

func main() {}
`;

const runDeferConstSuite = lazyAllTargetsSuite(DEFER_CONST_SUITE_SRC);
let deferConstRecompiled = false;
async function checkDeferConst(fnName, expected) {
	await runDeferConstSuite(fnName, expected);
	if (!deferConstRecompiled) {
		assertRecompiles(DEFER_CONST_SUITE_SRC);
		deferConstRecompiled = true;
	}
}

const DEFER_JS_VAR_SRC = `package main

import "fmt"

func fj1(ys ...int)        { fmt.Println(ys) }
func gj1(a int, ys ...int) { fmt.Println(a, ys) }
func hj1(ys ...string)     { fmt.Println(ys) }
func fj2(ys ...int)        { fmt.Println(ys) }

func CaseSpreadStaysSlice() {
	s := []int{1, 2}
	defer fj1(s...)
	t := []int{1, 2, 3}
	defer gj1(0, t...)
	u := []string{"a", "b"}
	defer hj1(u...)
	fmt.Println("body")
}

func CaseVariadicEvalAtDefer() {
	x := 1
	defer fj2(x, x+1)
	x = 5
	s := []int{1, 2}
	defer fj2(s...)
	s[0] = 9
	s = nil
	defer fj2()
	fmt.Println("body", x, s)
}

func main() {}
`;

const runDeferJsVarSuite = lazyOutputSuite(DEFER_JS_VAR_SRC, {
	targets: ["js", "both"],
});
let deferJsVarRecompiled = false;
async function checkDeferJsVar(fnName, expected) {
	await runDeferJsVarSuite(fnName, expected);
	if (!deferJsVarRecompiled) {
		assertRecompiles(DEFER_JS_VAR_SRC, ["js", "both"]);
		deferJsVarRecompiled = true;
	}
}

const DEFER_VAR_SUITE_SRC = `package main

import "fmt"

func fFloat64(ys ...float64) { fmt.Println(ys) }
func fInt(ys ...int)         { fmt.Println("f", ys) }
func gInt(a int, ys ...int)  { fmt.Println("g", a, ys) }
func fStr(ys ...string)      { fmt.Println(len(ys), ys) }
func fAny(ys ...any)         { fmt.Println(len(ys), ys) }

type Tv struct{ n int }

func (t Tv) m(ys ...int)  { fmt.Println("m", t.n, ys) }
func (t *Tv) p(ys ...int) { fmt.Println("p", t.n, ys) }

type B bool

func fB(b B)        { fmt.Println("f", b) }
func fb(b bool)     { fmt.Println("fb", b) }
func faB(a any)     { fmt.Printf("fa %T %v\\n", a, a) }
func fvB(bs ...B)   { fmt.Println("fv", bs) }

type TB struct{}

func (TB) m(b B) { fmt.Println("m", b) }

func aShift(z int8)   { fmt.Println("int8", z) }
func bShift(z uint8)  { fmt.Println("uint8", z) }
func cShift(z int64)  { fmt.Println("int64", z) }
func dShift(z any)    { fmt.Printf("%T %v\\n", z, z) }

func CaseVariadicFloat64() {
	x := 4.0
	defer fFloat64(x)
	x = 5
	fmt.Println("body", x)
}

func CaseVariadicInt() {
	s := []int{7, 8, 9}
	defer fInt()
	defer fInt(1)
	defer fInt(1, 2, 3)
	defer fInt(s...)
	defer gInt(0)
	defer gInt(0, 5)
	defer gInt(0, s...)
	s[0] = 70
	fmt.Println("body")
}

func CaseVariadicString() {
	u := []string{"x", "y"}
	defer fStr("a", "b", "c")
	defer fStr(u...)
	fmt.Println("body")
}

func CaseVariadicAnyFmt() {
	defer fAny(1, "a")
	defer fmt.Println("x", 1)
	defer fmt.Printf("%d-%s\\n", 2, "b")
	fmt.Println("body")
}

func CaseVariadicMethodLit() {
	tv := Tv{n: 1}
	defer tv.m(1, 2)
	defer tv.p(3)
	defer func(ys ...int) { fmt.Println("lit", ys) }(1, 2)
	defer func(ys ...int) { fmt.Println("lit", ys) }()
	fmt.Println("body")
}

func CaseDeferBoolPlain() {
	x := 1
	defer fB(x == 1)
	defer fb(x == 2)
	defer faB(x == 1)
}

func CaseDeferBoolMethod() {
	x := 1
	var t TB
	defer t.m(x == 1)
	defer fvB(x == 1, x < 0)
	defer func(b B) { fmt.Println("lit", b) }(x == 1)
}

func CaseDeferShift() {
	n := 3
	defer aShift(1 << n)
	defer bShift(1 << n)
	defer cShift(1 << n)
	defer dShift(1 << n)
}

func main() {}
`;

const runDeferVarSuite = lazyAllTargetsSuite(DEFER_VAR_SUITE_SRC);
let deferVarRecompiled = false;
async function checkDeferVar(fnName, expected) {
	await runDeferVarSuite(fnName, expected);
	if (!deferVarRecompiled) {
		assertRecompiles(DEFER_VAR_SUITE_SRC);
		deferVarRecompiled = true;
	}
}

test("untyped constants take the parameter type of a deferred call", async () => {
	await checkDeferConst("CaseUntypedConst", "body\n2 3 1\n");
});

section("WASM Defer — constants and nil for the callee's parameter");

test("untyped constants take a defined parameter type", async () => {
	await checkDeferConst("CaseDefinedConst", "body\n2.5 3 a\n");
});

test("a named constant and a constant expression take the parameter type", async () => {
	await checkDeferConst("CaseNamedConstExpr", "body\n1.5 4\n");
});

test("an untyped bool value is computed at the defer statement", async () => {
	await checkDeferConst("CaseUntypedBool", "true\n");
});

test("defer f(nil) for every nilable parameter type", async () => {
	await checkDeferConst(
		"CaseDeferNilAll",
		"body\nfunc true\nmap true\nslice true\nany true\nerror true\nstringer true\nptr true\n",
	);
});

test("a typed nil variable is still evaluated at the defer statement", async () => {
	await checkDeferConst("CaseTypedNilVar", "true\n");
});

section("WASM Defer — inferred generic callees");

test("constants for an inferred generic callee take the declared parameter type", async () => {
	await checkDeferConst(
		"CaseInferredGeneric",
		"body\n1 (2+0i)\na 2\n1 (2+0i)\n",
	);
});

section("Defer — variadic and spread arguments (JS targets)");

test("a spread argument of a deferred call stays a slice", async () => {
	await checkDeferJsVar(
		"CaseSpreadStaysSlice",
		"body\n[a b]\n0 [1 2 3]\n[1 2]\n",
	);
});

test("deferred variadic arguments are evaluated at the defer statement", async () => {
	await checkDeferJsVar(
		"CaseVariadicEvalAtDefer",
		"body 5 []\n[]\n[9 2]\n[1 2]\n",
	);
});

section("WASM Defer — variadic callees on every target");

test("a deferred call of a variadic float64 function", async () => {
	await checkDeferVar("CaseVariadicFloat64", "body 5\n[4]\n");
});

test("a deferred call of a variadic int function with none, one, many and spread arguments", async () => {
	await checkDeferVar(
		"CaseVariadicInt",
		"body\ng 0 [70 8 9]\ng 0 [5]\ng 0 []\nf [70 8 9]\nf [1 2 3]\nf [1]\nf []\n",
	);
});

test("a deferred call of a variadic string function", async () => {
	await checkDeferVar("CaseVariadicString", "body\n2 [x y]\n3 [a b c]\n");
});

test("a deferred call of a variadic any function and fmt.Println", async () => {
	await checkDeferVar("CaseVariadicAnyFmt", "body\n2-b\nx 1\n2 [1 a]\n");
});

test("deferred variadic method and func literal calls", async () => {
	await checkDeferVar(
		"CaseVariadicMethodLit",
		"body\nlit []\nlit [1 2]\np 1 [3]\nm 1 [1 2]\n",
	);
});

section("Deferred non-constant untyped arguments take the parameter's type");

test("defer f(x == 1) with defined and plain bool parameters", async () => {
	await checkDeferVar("CaseDeferBoolPlain", "fa bool true\nfb false\nf true\n");
});

test("defer with a comparison for a method, variadic and closure parameter", async () => {
	await checkDeferVar(
		"CaseDeferBoolMethod",
		"lit true\nfv [true false]\nm true\n",
	);
});

test("defer f(1 << n) takes int8, uint8, int64 and any parameters", async () => {
	await checkDeferVar("CaseDeferShift", "int 8\nint64 8\nuint8 8\nint8 8\n");
});

section("Defer in package-level VarDecl function literals");

test("defer inside a package-level VarDecl function literal runs", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func g() { fmt.Println("g") }

var f = func() int { defer g(); return 1 }

func main() { fmt.Println(f()) }
`,
		"g\n1\n",
	);
});
