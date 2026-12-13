// test/unit/wasm/stdlib.test.js
// WASM-specific stdlib behavior: any equality, out-of-bounds panics, functions
// as values, native call sites, injected clock, and time host imports.
// General Go-oracle stdlib parity lives in test/unit/stdlib/*.test.js.

import { WASM_NATIVES } from "../../../src/backend/wasm/natives.js";
import { NATIVES } from "../../../src/typechecker/types.js";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertThrows,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	runWasm,
	section,
	test,
	withTempDir,
} from "../helpers.js";

section("WASM stdlib — strings & bounds panics");

test("strings Split/Fields/Join/Trim*/Replace/Title/Index*", () => {
	const src = `
package main

import "strings"

func Main() string {
	parts := strings.Split("a,b,c", ",")
	f := strings.Fields("  x  y z ")
	out := strings.Join(parts, "-") + "|" + strings.Join(f, "+")
	out += "|" + strings.Trim("xxhixx", "x") + "|" + strings.TrimPrefix("prefix-body", "prefix-")
	out += "|" + strings.TrimSuffix("a.go", ".go") + "|" + strings.Replace("aaaa", "a", "b", 2)
	out += "|" + strings.Title("hello world")
	if strings.ContainsRune("héllo", 'é') && strings.IndexByte("abc", 'c') == 2 &&
		strings.ContainsAny("abc", "xyzc") && strings.IndexAny("golang", "ln") == 2 &&
		strings.LastIndexByte("abcabc", 'b') == 4 {
		out += "|ok"
	}
	return out + "|" + strings.TrimLeft("--x--", "-") + "|" + strings.TrimRight("--x--", "-")
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "a-b-c|x+y+z|hi|body|a|bbaa|Hello World|ok|x--|--x");
	assertEqual(wasmRes, jsRes);
});

test("slices out of bounds error parity", () => {
	const testPanics = [
		`package main; import "slices"; func Main() { slices.Insert([]int{1, 2}, 5, 99) }`,
		`package main; import "slices"; func Main() { slices.Delete([]int{1, 2}, 1, 5) }`,
		`package main; import "slices"; func Main() { slices.Replace([]int{1, 2}, 1, 5, 99) }`,
		`package main; import "slices"; func Main() { slices.Grow([]int{1, 2}, -1) }`,
	];
	for (const src of testPanics) {
		const res = compileHybrid(src).run("Main");
		// run() verifies both WASM and JS throw matching error messages
		assertEqual(res.jsRes, undefined);
		assertEqual(res.wasmRes, undefined);
	}
});

test("Phase 6 negative bounds panics parity", () => {
	const testPanic = (goCode, expectedSubstring) => {
		const src = `
package main

import (
	${goCode.includes("bytes.") ? '"bytes"' : ""}
	${goCode.includes("rand.") ? '"math/rand"' : ""}
)

func Main() {
	${goCode}
}
`;
		const h = compileHybrid(src);
		h.run("Main");
		const wasmInst = runWasm(h.wasm, { stringTable: h.stringTable });
		assertThrows(() => wasmInst.exports.Main(), expectedSubstring);
	};

	testPanic("rand.Intn(0)", "invalid argument to Intn");
	testPanic("rand.Perm(-1)", "makeslice: len out of range");
	testPanic(
		"rand.Shuffle(-1, func(i, j int){})",
		"invalid argument to Shuffle",
	);
	testPanic(
		"var b bytes.Buffer; b.Grow(-1)",
		"bytes.Buffer.Grow: negative count",
	);
});

section("WASM — any equality");

test("== and != on any compare boxed values, strings and nil", () => {
	const src = `
package main

func Main() string {
	var a any = "x"
	var b any = "x"
	var c any = 3
	var d any = nil
	var e any = 3
	out := ""
	if a == b {
		out += "1"
	}
	if a != c {
		out += "2"
	}
	if d == nil {
		out += "3"
	}
	if a != d {
		out += "4"
	}
	if c == e {
		out += "5"
	}
	return out
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "12345");
	assertEqual(wasmRes, jsRes);
});

section("WASM stdlib — injected clock");

test("time.Now and time.Since with injected clock", () => {
	const oldClock = globalThis.__GOFRONT_CLOCK;
	try {
		globalThis.__GOFRONT_CLOCK = () => 1704067200000; // 2024-01-01 00:00:00 UTC
		const src = `
package main

import (
	"fmt"
	"time"
)

func Main() string {
	t := time.Now()
	elapsed := time.Since(t)
	return fmt.Sprintf("yr=%d milli=%d elapsedZero=%t",
		t.Year(),
		t.UnixMilli(),
		elapsed == 0,
	)
}
`;
		const { wasmRes, jsRes } = compileHybrid(src).run("Main");
		assertEqual(wasmRes, jsRes);
	} finally {
		globalThis.__GOFRONT_CLOCK = oldClock;
	}
});

section("WASM stdlib — functions as values (Task 0.35)");

test("fmt.Sprint as a package-level func value (P72)", () => {
	const src = `
package main

import "fmt"

var sp = fmt.Sprint

func Main() string { return sp(1) + "|" + sp(1, 2) + "|" + sp() + "|" + sp("a", 2) }
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "1|1 2||a2");
	assertEqual(jsRes, "1|1 2||a2");
});

test("strings.ToUpper passed to a func(string) string parameter", () => {
	const src = `
package main

import "strings"

func apply(f func(string) string, s string) string { return f(s) }

func Main() string {
	g := strings.TrimSpace
	return apply(strings.ToUpper, "abc") + g("  x ")
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ABCx");
	assertEqual(jsRes, "ABCx");
});

test("fmt.Sprintf and sort.Ints as local func values", () => {
	const src = `
package main

import (
	"fmt"
	"sort"
)

func Main() string {
	f := fmt.Sprintf
	xs := []int{3, 1, 2}
	sl := sort.Ints
	sl(xs)
	return f("%d-%s-%v", 3, "x", xs[0])
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "3-x-1");
	assertEqual(jsRes, "3-x-1");
});

section("WASM stdlib — native call sites");

// Tests run concurrently, so each registers its own native name.
const NATIVE_NAMES = ["Bias", "Agree", "Plain", "Value", "Decline"];
for (const n of NATIVE_NAMES) NATIVES.add(`str.${n}`);

const NATIVE_STR_PKG = `//go:build gofront

//gofront:target both

package str

${NATIVE_NAMES.map(
	(n) => `//gofront:native str.${n}
func ${n}(s, sub string) int {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return i
		}
	}
	return -1
}
`,
).join("\n")}
//gofront:native str.Decline
func Generic[T comparable](xs []T, v T) int {
	for i, x := range xs {
		if x == v {
			return i
		}
	}
	return -1
}
`;

const STR_IMPORT = ["str_index", ["externref", "externref"], ["i32"]];

// Pushes both strings and calls the existing `env.str_index` host import;
// `bias` shifts the result so a test can tell the native ran.
function strIndexNative(bias = 0) {
	return {
		imports: [STR_IMPORT],
		emit(e, call, _typeArgs, target) {
			e.emitExpr(call.args[0], "externref");
			e.emitExpr(call.args[1], "externref");
			e.pushInstruction({
				op: "call",
				funcIndex: e.mod.getOrAddFuncImport("env", ...STR_IMPORT),
			});
			if (bias !== 0) {
				e.pushInstruction({ op: "i32.const", value: bias });
				e.pushInstruction("i32.add");
			}
			if ((target ?? "i64") === "i64") e.pushInstruction("i64.extend_i32_s");
			return true;
		},
	};
}

WASM_NATIVES.set("str.Bias", strIndexNative(100));
WASM_NATIVES.set("str.Agree", strIndexNative());
WASM_NATIVES.set("str.Value", strIndexNative(100));
WASM_NATIVES.set("str.Decline", { emit: () => false });

// Builds a wasm `lib` over the temp `str` package and returns `lib.Run()`.
async function runWithStr(body) {
	let out;
	await withTempDir({ "str/str.go": NATIVE_STR_PKG }, async (stdlib) => {
		const res = await compileHybridProject(
			{
				"lib/lib.go": `//gofront:target wasm
package lib

import "str"

${body}
`,
				"main.go": `package main

import "./lib"

func main() { println(lib.Run()) }
`,
			},
			{ stdlibRoot: stdlib },
		);
		out = res.lines.join("\n");
	});
	return out;
}

test("a wasm native replaces the call with host code", async () => {
	// 2 from the host search, plus the bias only the native adds.
	assertEqual(
		await runWithStr(`func Run() int { return str.Bias("hello", "ll") }`),
		"102",
	);
});

test("an agreeing wasm native matches the Go body", async () => {
	const run = (fn) =>
		runWithStr(
			`func Run() int { return str.${fn}("hello", "ll")*10 + str.${fn}("abc", "z") }`,
		);
	assertEqual(await run("Agree"), await run("Plain"));
	assertEqual(await run("Plain"), "19");
});

test("a wasm native used as a value calls the Go body", async () => {
	assertEqual(
		await runWithStr(`func Run() int {
	f := str.Value
	return f("hello", "ll")
}`),
		"2",
	);
});

test("a wasm native that declines calls the Go body", async () => {
	assertEqual(
		await runWithStr(
			`func Run() int { return str.Generic([]int{4, 5, 6}, 6) + str.Decline("hello", "ll") }`,
		),
		"4",
	);
});

section("WASM stdlib — time host imports");

const TIME_PKG = `//gofront:target wasm
package clock

import "time"

//gofront:export
func Offset() int {
	_, off := time.Now().Zone()
	_ = off
	return time.Now().Year()
}
`;

test("time.Now and Zone run through the facade; the facade carries no dead stdlib block", async () => {
	const res = await compileHybridProject({
		"clock/clock.go": TIME_PKG,
		"main.go": `package main

import "./clock"

func main() {
	println(clock.Offset() >= 2024)
}
`,
	});
	assertEqual(res.lines.join("\n"), "true");
	assert(res.js.includes("time_now_ms"), "env table has time_now_ms");
	assert(!res.js.includes("bytes_trim"), "no bytes_trim in facade");
	assert(!res.js.includes("stdlib_sys"), "no stdlib_sys in facade");
});

test("a wasm package without time has no time imports", () => {
	const src = `
package main

import "strings"

func Main() string {
	return strings.ToUpper("a")
}
`;
	const { wat, errors } = compileWasm(src, { emitWat: true });
	assertEqual(errors.length, 0);
	assert(!wat.includes("time_now_ms"), "no time_now_ms import");
	assert(!wat.includes("time_timezone_offset"), "no timezone import");
});

test("a partial last line is written when the program ends", async () => {
	await assertAllTargetsOutput(
		`package main

func main() { print("a", "b", 1) }
`,
		"ab1",
	);
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() { fmt.Println("x"); fmt.Print("hello") }
`,
		"x\nhello",
	);
});

test("println prints a defined bool type as true or false", async () => {
	await assertAllTargetsOutput(
		`package main

type MyBool bool

func main() {
	var b MyBool = true
	println(b, MyBool(false))
}
`,
		"true false\n",
	);
});
