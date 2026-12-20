// GoFront test suite — control flow, defer, async, scoping

import { fileURLToPath } from "node:url";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertProgramOutput,
	compile,
	compileWasm,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

section("defer and error");

test("defer runs after function body", () => {
	const { js } = compile(`package main
func main() {
  console.log("start")
  defer console.log("deferred")
  console.log("end")
}`);
	assertEqual(runJs(js), "start\nend\ndeferred");
});

test("defer runs in LIFO order", () => {
	const { js } = compile(`package main
func main() {
  defer console.log("first")
  defer console.log("second")
  defer console.log("third")
  console.log("body")
}`);
	assertEqual(runJs(js), "body\nthird\nsecond\nfirst");
});

test("defer inside called function", () => {
	const { js } = compile(`package main
func greet() {
  defer console.log("bye")
  console.log("hello")
}
func main() {
  greet()
  console.log("after")
}`);
	assertEqual(runJs(js), "hello\nbye\nafter");
});

test("defer inside if inside switch case", () => {
	const { js } = compile(`package main
func run() string {
  x := 1
  switch x {
  case 1:
    if true {
      defer console.log("deferred-in-if-in-switch")
    }
    console.log("case-body")
  }
  return "done"
}
func main() {
  result := run()
  console.log(result)
}`);
	assertEqual(runJs(js), "case-body\ndeferred-in-if-in-switch\ndone");
});

test("defer inside for inside switch case", () => {
	const { js } = compile(`package main
func run() {
  x := 1
  switch x {
  case 1:
    for i := 0; i < 1; i++ {
      defer console.log("deferred-in-for-in-switch")
    }
    console.log("after-for")
  }
}
func main() {
  run()
}`);
	assertEqual(runJs(js), "after-for\ndeferred-in-for-in-switch");
});

test("defer inside nested block inside switch case", () => {
	const { js } = compile(`package main
func run() {
  x := 1
  switch x {
  case 1:
    {
      defer console.log("deferred-in-block-in-switch")
    }
    console.log("case-end")
  }
}
func main() {
  run()
}`);
	assertEqual(runJs(js), "case-end\ndeferred-in-block-in-switch");
});

test("defer in closure does not add try/finally to parent", () => {
	// The _hasDefer flag must be scoped to each function body.
	// A defer inside a closure should NOT cause the outer function to emit try/finally.
	const { js } = compile(`package main
func main() {
  fn := func() {
    defer console.log("inner defer")
    console.log("inner body")
  }
  fn()
  console.log("outer done")
}`);
	assertEqual(runJs(js), "inner body\ninner defer\nouter done");
	// Outer function (main) should NOT have __defers — only the closure should
	const mainBody = js.split("function main()")[1];
	const closureStart = mainBody.indexOf("function()");
	const beforeClosure = mainBody.slice(0, closureStart);
	assert(
		!beforeClosure.includes("__defers"),
		"outer function should not have __defers",
	);
});

test("function without defer produces no try/finally wrapper", () => {
	const { js } = compile(`package main
func add(a int, b int) int {
  return a + b
}
func main() {
  console.log(add(1, 2))
}`);
	assertEqual(runJs(js), "3");
	assert(!js.includes("__defers"), "output should not contain __defers");
	assert(!js.includes("try {"), "output should not contain try/finally");
});

test("error() creates an error value", () => {
	const { js } = compile(`package main
func divide(a int, b int) (int, error) {
  if b == 0 {
    return 0, error("division by zero")
  }
  return a / b, nil
}
func main() {
  result, err := divide(10, 2)
  if err == nil {
    console.log(result)
  }
  _, err2 := divide(5, 0)
  if err2 != nil {
    console.log(err2.Error())
  }
}`);
	assertEqual(runJs(js), "5\ndivision by zero");
});

test("error as return type (nil success)", () => {
	const { js } = compile(`package main
func validate(x int) error {
  if x < 0 {
    return error("negative")
  }
  return nil
}
func main() {
  err := validate(5)
  if err == nil {
    console.log("ok")
  }
  err2 := validate(-1)
  if err2 != nil {
    console.log("invalid")
  }
}`);
	assertEqual(runJs(js), "ok\ninvalid");
});

// ═════════════════════════════════════════════════════════════

section("async/await");

test("async function compiles and resolves", () => {
	const { errors } = compile(`package main
async func fetchData() string {
  return "hello"
}
async func main() {
  result := await fetchData()
  console.log(result)
}`);
	assertEqual(errors.length, 0);
});

test("await call is a valid expression statement", () => {
	const { errors } = compile(`package main
async func work() string {
  return "hello"
}
async func main() {
  await work()
}`);
	assertEqual(errors.length, 0);
});

test("async function literal", () => {
	const { errors } = compile(`package main
func main() {
  fn := async func() string {
    return "world"
  }
  console.log(fn)
}`);
	assertEqual(errors.length, 0);
});

// ═════════════════════════════════════════════════════════════
// Type error negative tests
// ═════════════════════════════════════════════════════════════

section("Edge cases");

test("empty struct compiles and is usable", () => {
	const { js } = compile(`package main
type Empty struct {}
func main() {
  e := Empty{}
  console.log(e)
}`);
	assertEqual(runJs(js), "{}");
});

test("nil slice has zero length", () => {
	const { js } = compile(`package main
func main() {
  var xs []int
  console.log(len(xs))
}`);
	assertEqual(runJs(js), "0");
});

test("append to nil slice", () => {
	const { js } = compile(`package main
func main() {
  var xs []int
  xs = append(xs, 1)
  xs = append(xs, 2)
  console.log(len(xs))
  console.log(xs[0])
  console.log(xs[1])
}`);
	assertEqual(runJs(js), "2\n1\n2");
});

test("zero value int is 0", () => {
	const { js } = compile(`package main
func main() {
  var n int
  console.log(n)
}`);
	assertEqual(runJs(js), "0");
});

test("zero value string is empty", () => {
	const { js } = compile(`package main
func main() {
  var s string
  console.log(s == "")
}`);
	assertEqual(runJs(js), "true");
});

test("zero value bool is false", () => {
	const { js } = compile(`package main
func main() {
  var b bool
  console.log(b)
}`);
	assertEqual(runJs(js), "false");
});

test("struct zero value fields", () => {
	const { js } = compile(`package main
type Point struct { X int; Y int }
func main() {
  var p Point
  console.log(p.X)
  console.log(p.Y)
}`);
	assertEqual(runJs(js), "0\n0");
});

test("defer runs even when function returns early", () => {
	const { js } = compile(`package main
func check(x int) {
  defer console.log("cleanup")
  if x < 0 {
    console.log("negative")
    return
  }
  console.log("positive")
}
func main() {
  check(-1)
  check(1)
}`);
	assertEqual(runJs(js), "negative\ncleanup\npositive\ncleanup");
});

test("multiple defers in LIFO order with early return", () => {
	const { js } = compile(`package main
func run() {
  defer console.log("a")
  defer console.log("b")
  return
  defer console.log("never")
}
func main() {
  run()
}`);
	assertEqual(runJs(js), "b\na");
});

test("nil error comparison", () => {
	const { js } = compile(`package main
func ok() error { return nil }
func bad() error { return error("boom") }
func main() {
  e1 := ok()
  e2 := bad()
  console.log(e1 == nil)
  console.log(e2 == nil)
  console.log(e2.Error())
}`);
	assertEqual(runJs(js), "true\nfalse\nboom");
});

test("empty switch falls through to default", () => {
	const { js } = compile(`package main
func label(n int) string {
  switch n {
  case 1:
    return "one"
  case 2:
    return "two"
  default:
    return "other"
  }
}
func main() {
  console.log(label(1))
  console.log(label(2))
  console.log(label(99))
}`);
	assertEqual(runJs(js), "one\ntwo\nother");
});

test("map with missing key returns zero value", () => {
	const { js } = compile(`package main
func main() {
  m := map[string]int{"a": 1}
  console.log(m["a"])
  console.log(m["missing"])
}`);
	assertEqual(runJs(js), "1\n0");
});

test("iota in const block", () => {
	const { js } = compile(`package main
const (
  A = iota
  B
  C
)
func main() {
  console.log(A)
  console.log(B)
  console.log(C)
}`);
	assertEqual(runJs(js), "0\n1\n2");
});

test("variadic function receives all args", () => {
	const { js } = compile(`package main
func sum(nums ...int) int {
  total := 0
  for _, n := range nums {
    total += n
  }
  return total
}
func main() {
  console.log(sum(1, 2, 3, 4))
}`);
	assertEqual(runJs(js), "10");
});

// ═════════════════════════════════════════════════════════════
// Example app compilation tests
// ═════════════════════════════════════════════════════════════

section("Scoping and closures");

test("inner scope variable shadows outer", () => {
	const { js } = compile(`package main
func main() {
  x := "outer"
  {
    x := "inner"
    console.log(x)
  }
  console.log(x)
}`);
	assertEqual(runJs(js), "inner\nouter");
});

test("if-init variable scoped to if block", () => {
	const { js } = compile(`package main
func div(a int, b int) (int, bool) {
  if b == 0 { return 0, false }
  return a / b, true
}
func main() {
  if result, ok := div(10, 2); ok {
    console.log(result)
  }
  if result, ok := div(10, 0); !ok {
    console.log("zero division")
    console.log(result)
  }
}`);
	assertEqual(runJs(js), "5\nzero division\n0");
});

test("closure over loop variable via capture", () => {
	const { js } = compile(`package main
func main() {
  fns := []func() int{}
  for i := 0; i < 3; i++ {
    captured := i
    fns = append(fns, func() int { return captured })
  }
  for _, f := range fns {
    console.log(f())
  }
}`);
	assertEqual(runJs(js), "0\n1\n2");
});

test("nested closures share captured variable", () => {
	const { js } = compile(`package main
func counter() (func(), func() int) {
  n := 0
  inc := func() { n++ }
  get := func() int { return n }
  return inc, get
}
func main() {
  inc, get := counter()
  inc()
  inc()
  inc()
  console.log(get())
}`);
	assertEqual(runJs(js), "3");
});

// ═════════════════════════════════════════════════════════════
// Named returns
// ═════════════════════════════════════════════════════════════

section("Named returns");

test("named return modified before bare return", () => {
	const { js } = compile(`package main
func clamp(n int, lo int, hi int) (result int) {
  result = n
  if result < lo { result = lo }
  if result > hi { result = hi }
  return
}
func main() {
  console.log(clamp(5, 0, 10))
  console.log(clamp(-3, 0, 10))
  console.log(clamp(15, 0, 10))
}`);
	assertEqual(runJs(js), "5\n0\n10");
});

test("named returns in loop accumulation", () => {
	const { js } = compile(`package main
func sum(xs []int) (total int) {
  for _, x := range xs {
    total += x
  }
  return
}
func main() {
  console.log(sum([]int{1, 2, 3, 4, 5}))
}`);
	assertEqual(runJs(js), "15");
});

// ═════════════════════════════════════════════════════════════
// Pointer receivers
section("goto (Task 0.17)");

const GOTO_SRC = `package main
func Main() int {
	i := 0
loop:
	i++
	if i < 3 { goto loop }
	return i
}`;

for (const target of ["js", "wasm", "both"]) {
	test(`goto reports a targeted diagnostic in a ${target} package`, () => {
		const { errors } = compile(GOTO_SRC, { target });
		assertErrorContains(
			errors,
			"goto is not supported; restructure with labeled break/continue",
		);
		const msgs = errors.map((e) => e.message).join("\n");
		assert(!msgs.includes("Undefined: 'goto'"), msgs);
		assert(!msgs.includes("missing return"), msgs);
	});
}

test("goto is rejected by the WASM compile too", () => {
	const { errors } = compileWasm(GOTO_SRC);
	assertErrorContains(errors, "goto is not supported");
});

test("goto without a label is a parse error", () => {
	const { errors } = compile("package main\nfunc main() { goto }");
	assertErrorContains(errors, "expected");
});

section("else-if init statements");

test("else if with an init statement runs the init and scopes its names to the chain", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	a, b := 1, 5
	if a > 5 {
		fmt.Println("if")
	} else if b := b + 1; b > 5 {
		fmt.Println("elif", b)
	} else {
		fmt.Println("else", b)
	}
	fmt.Println(b)
	if a > 5 {
		fmt.Println("if")
	} else if c := a + 1; c > 5 {
		fmt.Println("c big")
	} else if d := c * 10; d > 15 {
		fmt.Println("d", c, d)
	} else {
		fmt.Println("else", c, d)
	}
}
`,
		"elif 6\n5\nd 2 20\n",
	);
});

section("switch case lists");

test("case lists stop evaluating once an expression matches", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g(n int) int {
	fmt.Println("g", n)
	return n
}

func main() {
	switch g(5) {
	case g(1), g(5), g(6):
		fmt.Println("hit")
	}
	switch {
	case g(0) > 1, g(2) > 1, g(3) > 1:
		fmt.Println("hit2")
	}
	switch g(7) {
	case g(1), g(5):
	case g(7), g(8):
		fmt.Println("hit3")
	}
}
`,
		"g 5\ng 1\ng 5\nhit\ng 0\ng 2\nhit2\ng 7\ng 1\ng 5\ng 7\nhit3\n",
	);
});

test("fallthrough switches short-circuit case lists too", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g(n int) int {
	fmt.Println("g", n)
	return n
}

func main() {
	switch g(5) {
	case g(1), g(5), g(6):
		fmt.Println("a")
		fallthrough
	case 9:
		fmt.Println("b")
	}
}
`,
		"g 5\ng 1\ng 5\na\nb\n",
	);
});

test("struct-valued switch tags compare by value", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type P struct{ X, Y int }

func main() {
	p := P{1, 2}
	switch p {
	case P{0, 0}:
		fmt.Println("origin")
	case P{1, 2}:
		fmt.Println("p12")
	default:
		fmt.Println("other")
	}
	a := [2]int{3, 4}
	switch a {
	case [2]int{3, 4}:
		fmt.Println("a34")
	default:
		fmt.Println("other")
	}
}
`,
		"p12\na34\n",
	);
});

// ═════════════════════════════════════════════════════════════

section("Stacked labels and range assignment");

test("a labeled for with a shadowing init keeps continue working", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	n := 1
inner:
	for n := n + 1; n < 3; n++ {
		if n > 5 {
			break inner
		}
		continue inner
	}
	_ = n
	fmt.Println("done")
}
`,
		"done\n",
	);
});

test("for _, v = range m assigns an existing variable", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	m := map[string]int{"a": 1}
	var v int
	for _, v = range m {
	}
	fmt.Println(v)
}
`,
		"1\n",
	);
});

test("range over nil maps from literals and variables runs zero iterations", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct {
	a int
	m map[string]int
}

func main() {
	s := S{1, nil}
	for range s.m {
	}
	s2 := S{m: nil}
	for k := range s2.m {
		fmt.Println(k)
	}
	var mm map[string]int = nil
	for k, v := range mm {
		fmt.Println(k, v)
	}
	fmt.Println("ok")
}
`,
		"ok\n",
	);
});

test("string range offsets count UTF-16 units so s[i:] lines up", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	s := "éa😀b"
	for i, r := range s {
		fmt.Println(i, r, s[i:])
	}
}
`,
		"0 233 éa😀b\n1 97 a😀b\n2 128512 😀b\n4 98 b\n",
	);
});

section("Unparenthesized composite literals in statement headers");

function headerErrorsOn(target, src) {
	try {
		if (target === "wasm") return compileWasm(src).errors ?? [];
		return compile(src, { target }).errors ?? [];
	} catch (e) {
		return [{ message: e.message }];
	}
}

const HEADER_PRELUDE =
	"package main\ntype Other struct{ val int }\ntype S struct{}\n";

for (const [name, body] of [
	[
		"if s := &Other{...}; in a method on *S",
		"func (s *S) M() int {\n\tif s := &Other{val: 5}; s.val > 0 {\n\t\treturn s.val\n\t}\n\treturn 0\n}\nfunc main() { _ = (&S{}).M() }",
	],
	[
		"if s := &Other{...}; in a plain function",
		"func f() int {\n\tif s := &Other{val: 5}; s.val > 0 {\n\t\treturn s.val\n\t}\n\treturn 0\n}\nfunc main() { _ = f() }",
	],
	[
		"if o := Other{...}; without &",
		"func f() int {\n\tif o := Other{val: 5}; o.val > 0 {\n\t\treturn o.val\n\t}\n\treturn 0\n}\nfunc main() { _ = f() }",
	],
	[
		"switch o := Other{...}; o.val",
		"func main() {\n\tswitch o := Other{1}; o.val {\n\tcase 1:\n\t}\n}",
	],
	[
		"for o := Other{...}; o.val < 3; o.val++",
		"func main() {\n\tfor o := Other{1}; o.val < 3; o.val++ {\n\t}\n}",
	],
]) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} must be parenthesized (${target})`, () => {
			const errs = headerErrorsOn(target, HEADER_PRELUDE + body);
			assertErrorContains(errs, "must be parenthesized");
		});
	}
}

test("a parenthesized composite literal in an if header shadows the receiver", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Other struct{ val int }
type S struct{}

func (s *S) M() int {
	if s := (&Other{val: 5}); s.val > 0 {
		return s.val
	}
	return 0
}

func main() {
	fmt.Println((&S{}).M())
}
`,
		"5\n",
	);
});

test("headers that are not composite literals keep parsing", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T struct{ n int }

func (t T) f() int { return t.n }

func get() bool { return true }

func main() {
	t := T{1}
	if x := get(); x {
		fmt.Println("x")
	}
	if (T{1}) == t {
		fmt.Println("eq")
	}
	for _, v := range []T{{2}} {
		fmt.Println(v.n)
	}
	switch x := (T{3}).f(); x {
	case 3:
		fmt.Println("three")
	}
	ok := true
	if ok { fmt.Println("one-line") }; fmt.Println("after")
	if ok {
		fmt.Println("body")
	}
	fmt.Println(t.n)
}
`,
		"x\neq\n2\nthree\none-line\nafter\nbody\n1\n",
	);
});

for (const [name, stmts] of [
	[
		"if ok { f() }; then a block",
		'\tif ok { f() };\n\t{\n\t\tprintln("block")\n\t}',
	],
	[
		"if ok { f() }; then a map literal",
		'\tif ok { f() }; a := map[string]int{"a": 1}\n\t_ = a',
	],
	[
		"for ok { f() }; then a block",
		'\tfor ok { f(); break };\n\t{\n\t\tprintln("block")\n\t}',
	],
	[
		"switch ok {}; then a block",
		'\tswitch ok {};\n\t{\n\t\tprintln("block")\n\t}',
	],
	[
		"for range { f() }; then a block",
		'\t_ = ok\n\tfor _, v := range []int{1} { _ = v };\n\t{\n\t\tprintln("block")\n\t}',
	],
]) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} still compiles (${target})`, () => {
			const src = `package main\nfunc f() {}\nfunc main() {\n\tok := true\n${stmts}\n}`;
			const errs = headerErrorsOn(target, src);
			assertEqual(errs.map((e) => e.message).join("; "), "");
		});
	}
}

section("defer of a value-only builtin");

for (const [call, text, decls] of [
	["min(f2())", "min(f2())", "func f2() int { return 1 }\n"],
	["append(s, 1)", "append(s, 1)", ""],
	["new(int)", "new(int)", ""],
]) {
	test(`defer ${call} is rejected`, () => {
		const { errors } = compile(`package main
${decls}func main() {
	s := []int{}
	_ = s
	defer ${call}
}`);
		assertErrorContains(errors, `defer discards result of ${text}`);
	});
}

test("defer of copy, print and panic still compiles and runs", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	a := []int{1}
	defer copy(a, a)
	defer print()
	defer func() { recover() }()
	defer panic(nil)
	fmt.Println("ok")
}`,
		"ok\n",
	);
});

section("defer of a method expression");

// A method expression's base is a type, not a receiver: the receiver is an
// argument, evaluated at the defer statement like any other.
test("defer of a method expression runs on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"errors"
	"fmt"
	"strings"
)

type I interface{ M() }

type S struct{ v int }

func (s S) M()  { fmt.Println("S.M", s.v) }
func (s *S) P() { fmt.Println("S.P", s.v) }

type Box[T any] struct{ v T }

func (b Box[T]) Show() { fmt.Println("Box", b.v) }

type Shower interface{ Show() }

func G[T Shower](x T) {
	defer T.Show(x)
	fmt.Println("G body")
}

type Str struct{}

func (Str) String() string { return "str" }

func main() {
	var b strings.Builder
	e := errors.New("def")
	var i I = S{3}
	p := &S{9}
	defer fmt.Println("end", b.String())
	defer error.Error(e)
	defer I.M(i)
	defer S.M(S{7})
	defer (*S).P(p)
	defer (*S).M(p)
	defer fmt.Stringer.String(Str{})
	defer (*strings.Builder).WriteString(&b, "x")
	defer Box[int].Show(Box[int]{6})
	defer (S.M)(S{2})
	G(Box[string]{"g"})
	p.v = 10
}
`,
		"G body\nBox g\nS.M 2\nBox 6\nS.M 10\nS.P 10\nS.M 7\nS.M 3\nend \n",
	);
});

section("stacked labels");

for (const [name, body, msg] of [
	[
		"break outer label of a stacked switch",
		"A: B: switch x {\n\tcase 1:\n\t\tbreak A\n\t}",
		"invalid break label A",
	],
	[
		"break outer label of a stacked for",
		"A: B: for {\n\t\tbreak A\n\t}",
		"invalid break label A",
	],
	[
		"continue outer label of a stacked for",
		"A: B: for {\n\t\tcontinue A\n\t}",
		"invalid continue label A",
	],
]) {
	test(`${name} is rejected`, () => {
		const { errors } = compile(`package main
func main() {
	x := 1
	_ = x
	${body}
}`);
		assertErrorContains(errors, msg);
	});
}

test("a single label still breaks its loop", () => {
	const { errors } = compile(`package main
func main() {
	A: for {
		break A
	}
}`);
	assertEqual(errors.length, 0);
});

test("a labeled for still breaks and continues by its label", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	n := 0
	B:
	for n < 5 {
		n++
		if n < 3 {
			continue B
		}
		break B
	}
	fmt.Println(n)
}`,
		"3\n",
	);
});

section("Empty statement (Task 1.2)");

test("empty statements compile and run on js and wasm", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	for { ; break }
	if true { ; }
	switch {
	case true:
		;
	}
	;;
	fmt.Println("ok")
}
`,
		"ok\n",
	);
});

test("empty init statements in if and switch headers compile and run", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	x := 3
	if ; x > 2 {
		fmt.Println("ok")
	}
	switch ; x {
	case 3:
		fmt.Println("sw")
	}
}
`,
		"ok\nsw\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
