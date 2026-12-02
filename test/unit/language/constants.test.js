// GoFront test suite — exact constant expressions (Tasks 0.13a/0.13b)

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertOutput,
	compile,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	runWasm,
	section,
	summarize,
	test,
} from "../helpers.js";

function wasmLines(src) {
	const { wasm, stringTable, errors } = compileWasm(src);
	assertEqual(errors?.length ?? 0, 0);
	const { exports, lines } = runWasm(wasm, { stringTable });
	exports.Main();
	return lines.join("\n");
}

section("Constants — shared folder (Task 0.13a)");

test("int64 constant expressions are exact in WASM", () => {
	const out = wasmLines(`package main

import "math"

func Main() {
	var a int64 = 1 << 40
	var b int64 = 1 << 62
	var c int64 = math.MaxInt64
	var d int64 = math.MaxUint64 >> 1
	var e int64 = -1 << 63
	var f int64 = 1e18 + 1
	println(a, b, c)
	println(d, e, f)
}
`);
	assertEqual(
		out,
		"1099511627776 4611686018427387904 9223372036854775807\n" +
			"9223372036854775807 -9223372036854775808 1000000000000000001",
	);
});

test("untyped constants may overflow intermediately: big >> 98 == 4", () => {
	const out = wasmLines(`package main

const big = 1 << 100
const scaled = big / (1 << 90)

func Main() {
	var x = big >> 98
	println(x, scaled)
}
`);
	assertEqual(out, "4 1024");
});

test("typed constants follow their type: ^uint8(0), uint64 above 2^63", () => {
	const out = wasmLines(`package main

import "strconv"

const M uint8 = ^uint8(0)

func Main() {
	println(M, ^uint16(1))
	var u uint64 = uint64(1<<63 + 5)
	println(strconv.FormatUint(u, 10))
}
`);
	assertEqual(out, "255 65534\n9223372036854775813");
});

test("error: int32(1 << 40) overflows", () => {
	const { errors } = compile(`package main

func main() {
	x := int32(1 << 40)
	_ = x
}
`);
	assertErrorContains(errors, "constant 1099511627776 overflows int32");
});

test("error: var x int8 = 200 overflows", () => {
	const { errors } = compile(`package main

func main() {
	var x int8 = 200
	_ = x
}
`);
	assertErrorContains(
		errors,
		"cannot use 200 (untyped int constant) as int8 value in variable declaration (overflows)",
	);
});

test("error: typed constant arithmetic overflows its type", () => {
	const { errors } = compile(`package main

const a int8 = 100
const b = a * 2

func main() {}
`);
	assertErrorContains(errors, "constant 200 overflows int8");
});

test("error: constant division by zero", () => {
	const { errors } = compile(`package main

const k = 1 / 0

func main() {}
`);
	assertErrorContains(errors, "invalid operation: division by zero");
});

test("valid programs at the edges do not report overflow", () => {
	const { errors } = compile(`package main

import "math"

const big = 1 << 100

func main() {
	var a int8 = -128
	var b uint64 = math.MaxUint64
	var c int64 = math.MinInt64
	var d = big >> 98
	var e float64 = big
	_, _, _, _, _ = a, b, c, d, e
}
`);
	assertEqual(errors.map((e) => e.message).join("\n"), "");
});

test("constant builtin keys resolve to their index", () => {
	const res = compileHybrid(`package main

const K = len("abc")

func Main() int {
	a := [5]int{K: 5, len("a"): 1}
	b := [4]int{min(3, 2): 7}
	return a[3]*100 + a[1]*10 + b[2]
}
`).run("Main");
	assertEqual(res.jsRes, 517);
});

test("x <<= n accepts any integer count type", () => {
	const res = compileHybrid(`package main

func Main() int {
	x := 1
	var n uint = 3
	x <<= n
	var m uint8 = 1
	x >>= m
	y := int64(1) << m
	return x*100 + int(y)
}
`).run("Main");
	assertEqual(res.jsRes, 402);
	assertEqual(Number(res.wasmRes), 402);
});

test("a shift has the type of its left operand", () => {
	const res = compileHybrid(`package main

func Main() int64 {
	var x int64 = 1
	var n uint16 = 40
	return x << n
}
`).run("Main");
	assertEqual(Number(res.jsRes), 1099511627776);
	assertEqual(Number(res.wasmRes), 1099511627776);
});

test("error: negative constant shift count", () => {
	const { errors } = compile(`package main

func main() {
	x := 1
	const s = -1
	console.log(x << s)
}
`);
	assertErrorContains(errors, "invalid shift count");
});

test("error: negative constant shift count in <<=", () => {
	const { errors } = compile(`package main

func main() {
	x := 1
	x <<= -2
	console.log(x)
}
`);
	assertErrorContains(errors, "invalid shift count");
});

test("error: float shift count", () => {
	const { errors } = compile(`package main

func main() {
	x := 1
	var f float64 = 3
	console.log(x << f)
}
`);
	assertErrorContains(errors, "not an integer type");
});

test("error: duplicate index through a folded builtin key", () => {
	const { errors } = compile(`package main

func main() {
	a := [5]int{3: 1, len("abc"): 2}
	_ = a
}
`);
	assertErrorContains(errors, "duplicate index 3 in array or slice literal");
});

test("dot-imported constant array key places the value", async () => {
	const { mod } = await compileHybridProject(
		{
			"consts/c.go": `//gofront:target both
package consts

const K = 2
`,
			"main.go": `package main

import . "./consts"

func Main() int {
	a := [3]int{K: 5}
	return a[2]*10 + a[0]
}
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), 50);
});

section("Constants — JS backend emits folded values (Task 0.13b)");

test("JS emits the folded literal for 1 << 40", () => {
	const { js, warnings } = compile(`package main

const x = 1 << 40

func main() {
	var a int64 = 1 << 40
	println(a, x)
}
`);
	assertEqual(js.includes("1099511627776"), true);
	assertEqual(js.includes("1 << 40"), false);
	assertEqual(warnings.length, 0);
});

test("float64(x * 1000) with x = 1 << 40 matches on both backends", () => {
	const res = compileHybrid(`package main

const x = 1 << 40

func Main() float64 {
	var y int64 = 1 << 40
	if float64(y*1000) != float64(x*1000) {
		return -1
	}
	return float64(x * 1000)
}
`).run("Main");
	assertEqual(res.jsRes, 1099511627776000);
});

test("1 << 62 and math.MaxInt64 / 2 match on both backends", () => {
	const res = compileHybrid(`package main

import "math"

func Main() float64 {
	var a int64 = 1 << 62
	var b int64 = math.MaxInt64 / 2
	return float64(a) + float64(b)
}
`).run("Main");
	assertEqual(res.jsRes, 2 ** 62 * 2);
});

test("a[^uint8(0)] indexes element 255 on both backends", () => {
	const res = compileHybrid(`package main

func Main() int {
	var a [256]int
	for i := range a {
		a[i] = i * 2
	}
	return a[^uint8(0)]
}
`).run("Main");
	assertEqual(res.jsRes, 510);
});

test("uint64 exact 64-bit constant in JS and no precision warning", () => {
	const src = `package main

func main() {
	var u uint64 = uint64(1<<63 + 5)
	println(u)
}
`;
	const { js, warnings } = compile(src);
	assertEqual(js.includes("9223372036854775813n"), true);
	assertEqual(warnings.length, 0);
	const both = compile(src, { target: "both" });
	assertEqual(both.warnings.length, 0);
});

section("Constants — review fixes (overflow contexts, precision warning)");

const mainWith = (body, imports = "") =>
	`package main\n${imports}\nfunc main() {\n${body}\n}\n`;

test("error: x := 1 << 63 overflows int (M2)", () => {
	const { errors } = compile(mainWith("x := 1 << 63\nprintln(x)"));
	assertErrorContains(
		errors,
		"(untyped int constant 9223372036854775808) as int value in variable declaration (overflows)",
	);
});

test("error: x := math.MaxUint64 overflows int (M2)", () => {
	const { errors } = compile(
		mainWith("x := math.MaxUint64\nprintln(x)", 'import "math"'),
	);
	assertErrorContains(
		errors,
		"(untyped int constant 18446744073709551615) as int value in variable declaration (overflows)",
	);
});

test("error: x = 300 into int8 overflows (M2)", () => {
	const { errors } = compile(mainWith("var x int8\nx = 300\nprintln(x)"));
	assertErrorContains(
		errors,
		"cannot use 300 (untyped int constant) as int8 value in assignment (overflows)",
	);
});

test("error: x + 300 with x int8 overflows int8 (M2)", () => {
	const { errors } = compile(
		mainWith("var x int8 = 1\ny := x + 300\nprintln(y)"),
	);
	assertErrorContains(errors, "300 (untyped int constant) overflows int8");
});

test("error: println(1 << 64) overflows int (M2)", () => {
	const { errors } = compile(mainWith("println(1 << 64)"));
	assertErrorContains(
		errors,
		"as int value in argument to built-in println (overflows)",
	);
	const viaAny = compile(`package main

func f(v any) {}

func main() {
	f(1 << 64)
}
`);
	assertErrorContains(
		viaAny.errors,
		"as int value in argument to f (overflows)",
	);
});

test("shift-assign counts beyond the operand type do not overflow", () => {
	const { errors } = compile(
		mainWith(
			"var x int8 = 1\nx <<= 300\nvar y uint8 = 64\ny >>= 200\nprintln(x, y)",
		),
	);
	assertEqual(errors.length, 0);
});

test("in-range constants in the same contexts still compile (M2)", () => {
	const { errors } = compile(
		mainWith(
			"x := 1 << 62\nvar y int8\ny = 127\nz := y + 1\nvar u uint64 = math.MaxUint64\nprintln(x, y, z, u, 1<<62, x < math.MaxInt64)",
			'import "math"',
		),
	);
	assertEqual(errors.length, 0);
});

test("warning: integral float and named constants in integer contexts (M3)", () => {
	const msgs = (src) => compile(src).warnings.map((message) => ({ message }));
	assertErrorContains(
		msgs(mainWith("var x int = int(1e18 + 1)\nprintln(x)")),
		"constant 1000000000000000001 exceeds JS Number precision",
	);
	// Float contexts, exact int64/uint64 BigInts and exactly representable values stay quiet.
	const quiet = compile(
		mainWith(
			"var f float64 = 1e18 + 1\nvar x int64 = 1e18 + 1\nvar m int64 = math.MaxInt64\nvar u uint64 = 1 << 63\nprintln(f, x, m, u, math.MaxInt32)",
			'import "math"',
		),
	);
	assertEqual(quiet.warnings.length, 0);
});

section("Shift and constant diagnostics");

test("error: shifting a float64 operand", () => {
	const { errors } = compile(`package main
func main() {
	var f float64 = 1
	y := f << 2
	_ = y
}`);
	assertErrorContains(errors, "must be integer");
});

for (const target of ["js", "both", "wasm"]) {
	test(`error: -uint16(c+1) overflows on ${target}`, () => {
		const { errors } = compile(
			`package main
const c uint16 = 3
var v = -uint16(c + 1)
func main() { _ = v }`,
			{ target },
		);
		assertErrorContains(errors, "constant -4 overflows uint16");
	});
}

test("error: const shifted by a negative count reports once", () => {
	const { errors } = compile(`package main
const c = 1 << -1
func main() { _ = c }`);
	assertEqual(errors.length, 1);
	assertErrorContains(errors, "is negative");
});

test("warning: precision warnings fire for integer contexts only, with a position", () => {
	const fromFile = new URL("../fixtures/main.go", import.meta.url).pathname;
	const warnings = (decl) =>
		compile(`package main\n\n${decl}\nfunc main() { println(g) }`, { fromFile })
			.warnings;
	assertEqual(warnings("var g float64 = 1<<53 + 1").length, 0);
	assertEqual(warnings("var g float64 = 9007199254740993").length, 0);
	const [w] = warnings("var g int = 1<<53 + 1");
	assertErrorContains([{ message: w }], "main.go at line 3:");
	assertErrorContains([{ message: w }], "exceeds JS Number precision");
});

test("untyped float addition and subtraction are exact", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c = 0.2 + 0.1
const d = 0.3 - 0.1
const e = -0.2 + 0.1

func main() {
	fmt.Println(0.2 + 0.1)
	fmt.Println(c == 0.3)
	fmt.Println(d, e)
	x := 0.2
	fmt.Println(x + 0.1)
}
`,
		"0.3\ntrue\n0.2 -0.1\n0.30000000000000004\n",
	);
});

section("Constants — complex values (Task 4.1)");

test("real and imag of a complex constant are constants", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c = 3 + 4i
const r = real(c)

func main() {
	var a [int(r)]int
	var b [int(imag(c))]int
	fmt.Println(len(a), len(b))
}
`,
		"3 4\n",
	);
});

test("complex constants fold by value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const p = (1 + 2i) * (3 - 1i)
const q = complex(1, 2) / (1 + 1i)

func main() {
	fmt.Println(p, q, p == 5+5i, -p)
}
`,
		"(5+5i) (1.5+0.5i) true (-5-5i)\n",
	);
});

section("Constants — integral complex constants as real numbers (Task 4.2)");

test("an integral complex constant works wherever its real part does", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c = 2 + 0i
const h = 0.5 + 0i

func half(f float64) float64 { return f }

func get() int { return c }

func main() {
	s := uint(3)
	var x int = (1 + 0i) << s
	var arr [4]int
	fmt.Println(x, get(), half(h), half(c), arr[1:int(c)], int(c), float32(h))
	var f float32 = 1.5
	var n int8 = 3
	fmt.Println(f*h, n+c, n == c+1, real(c))
}
`,
		"8 2 0.5 2 [0] 2 0.5\n0.75 5 true 2\n",
	);
});

test("an integral complex constant is a valid index and array length", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const two = 2 + 0i

func main() {
	s := []int{10, 20, 30}
	var a [1 + 0i]int
	var b [two]int
	fmt.Println(s[1+0i], s[two], s[0+0i:two], len(a), len(b), len(make([]int, two)))
}
`,
		"20 30 [10 20] 1 2 2\n",
	);
});

test("negative huge float constants print the sign once", () => {
	const { errors } = compile(`package main

func main() {
	var f float32 = -1e400
	var g float32 = -1.25e400
	_, _ = f, g
}
`);
	assertErrorContains(errors, "(untyped float constant -1e+400)");
	assertErrorContains(errors, "(untyped float constant -1.25e+400)");
});

test("a complex constant with an imaginary part is not a real number", () => {
	const { errors } = compile(`package main

func main() {
	var n int = 1
	_ = n + 2i
	_ = n + (1.5 + 0i)
	_ = float64(2i)
	_ = int(1.5 + 0i)
}
`);
	assertErrorContains(
		errors,
		"2i (untyped complex constant (0 + 2i)) truncated to int",
	);
	assertErrorContains(
		errors,
		"(untyped complex constant (1.5 + 0i)) truncated to int",
	);
	assertErrorContains(
		errors,
		"cannot convert 2i (untyped complex constant (0 + 2i)) to type float64",
	);
	assertErrorContains(
		errors,
		"cannot convert 1.5 + 0i (untyped complex constant (1.5 + 0i)) to type int",
	);
});

section("Constants — float, complex and default-type overflow (Task 4.3)");

test("a non-constant shift of a float or complex constant needs an integer context", () => {
	const { errors } = compile(`package main

func main() {
	var b uint = 1
	_ = (1 + 0i) << b
	x := 1.0 << b
	var v any = 2.0 << b
	_, _ = x, v
}
`);
	assertErrorContains(errors, "1 + 0i (type complex128) must be integer");
	assertErrorContains(
		errors,
		"shifted operand 1.0 (type float64) must be integer",
	);
	assertErrorContains(
		errors,
		"shifted operand 2.0 (type float64) must be integer",
	);
});

test("an untyped constant compared with an interface must fit its default type", () => {
	const { errors } = compile(`package main

func main() {
	var b any
	_ = b == 1e400
}
`);
	assertErrorContains(
		errors,
		"1e400 (untyped float constant 1e+400) overflows float64",
	);
});

section("Constants — range operand (Task 4.4)");

test("a constant range operand that fits an int still ranges", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	n := 0
	for i := range 3 {
		n += i
	}
	for range 1 << 62 {
		break
	}
	fmt.Println(n)
}
`,
		"3\n",
	);
});

section("Constants — exact untyped floats past float64 range");

for (const [name, body, want] of [
	[
		"float64(1e500)",
		"_ = float64(1e500)",
		"cannot convert 1e500 (untyped float constant 1e+500) to type float64",
	],
	[
		"a named float type",
		"type F float64\n\t_ = F(1e500)",
		"cannot convert 1e500 (untyped float constant 1e+500) to type F",
	],
	[
		"a float64 variable",
		"var f float64 = 1e500\n\t_ = f",
		"cannot use 1e500 (untyped float constant 1e+500) as float64 value in variable declaration (overflows)",
	],
	[
		"a float64 constant",
		"const x float64 = 1e500\n\t_ = x",
		"cannot use 1e500 (untyped float constant 1e+500) as float64 value in constant declaration (overflows)",
	],
	[
		"float64(1e400)",
		"_ = float64(1e400)",
		"cannot convert 1e400 (untyped float constant 1e+400) to type float64",
	],
	[
		"a literal far past the decimal limit",
		"_ = float64(-1e999999)",
		"cannot convert -1e999999 (untyped float constant -1e+999999) to type float64",
	],
]) {
	test(`${name} overflows float64`, () => {
		const { errors } = compile(`package main\n\nfunc main() {\n\t${body}\n}\n`);
		assertErrorContains(errors, want);
	});
}

test("untyped float division stays exact past float64 range", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const big = 1e300
const huge = 1e500

func main() {
	fmt.Println(big * big / 1e300)
	fmt.Println(huge / 1e400)
	fmt.Println(huge * 1e-450)
	fmt.Println(1.0 / 4, 10.0 / 4)
	fmt.Println(huge > 1e400, huge/1e400 == 1e100, 0.1+0.2 == 0.3)
}
`,
		"1e+300\n1e+100\n1e+50\n0.25 2.5\ntrue true true\n",
	);
});

section("Constants — untyped operands of complex");

for (const [name, body] of [
	[
		"second operand against a named float32",
		"type MyF32 float32\n\tvar f MyF32 = 1\n\t_ = complex(f, 1e40)",
	],
	[
		"first operand against a float32",
		"var f float32 = 1\n\t_ = complex(1e40, f)",
	],
]) {
	test(`complex: ${name} must fit float32`, () => {
		const { errors } = compile(`package main\n\nfunc main() {\n\t${body}\n}\n`);
		assertErrorContains(
			errors,
			"1e40 (untyped float constant 1e+40) overflows float32",
		);
	});
}

test("complex with untyped operands that fit still compiles", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var f float32 = 1
	var g float64 = 2
	fmt.Println(complex(f, 1e30), complex(1e300, g))
}
`,
		"(1+1e+30i) (1e+300+2i)\n",
	);
});

section("Constants — len and cap of a later package variable");

test("len and cap of a later package variable fold", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const C = len(later)
const D = cap(later)

var later = mk()

func mk() [3]int { return [3]int{1, 2, 3} }

func main() {
	var a [C]int
	var b [D]int
	fmt.Println(C, D, len(a), len(b))
}
`,
		"3 3 3 3\n",
	);
});

test("len of a later package variable holding a pointer to an array folds", async () => {
	await assertOutput(
		`package main

import "fmt"

const C = len(later)

var later = &arr

var arr [4]int

func main() {
	var a [C]int
	fmt.Println(C, len(a))
}
`,
		"4 4\n",
		{ targets: ["js", "wasm"] },
	);
});

test("an untyped operand rounds to the typed float32 constant's type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const k float32 = 0.01
const kc complex64 = 1 + 0.01i

func main() {
	fmt.Println(k == 0.01, imag(kc) == 0.01, real(kc)+0.01 == 1.01)
}
`,
		"true true true\n",
	);
});

for (const [name, body, want] of [
	[
		"a product past the exact range",
		"_ = float64(1e999999 * 2)",
		"cannot convert 1e999999 * 2 (untyped float constant 2e+999999) to type float64",
	],
	[
		"a float64 variable from a product past the exact range",
		"var f float64 = 1e999999 * 2\n\t_ = f",
		"cannot use 1e999999 * 2 (untyped float constant 2e+999999) as float64 value in variable declaration (overflows)",
	],
	[
		"a negated integral product",
		"_ = float64(-(1e300 * 1e300))",
		"(untyped float constant -1e+600) to type float64",
	],
	[
		"a sum of a huge product and a fraction",
		"_ = float64(1e4000 * 1e4000 + 0.5)",
		"(untyped float constant 1e+8000) to type float64",
	],
	[
		"a quotient of in-range operands",
		"_ = float64(1e200 / 3e-200)",
		"cannot convert 1e200 / 3e-200 (untyped float constant 3.33333e+399) to type float64",
	],
	[
		"a non-terminating quotient scaled past the range",
		"_ = float64((1.0 / 3.0) * 1e500)",
		"(untyped float constant 3.33333e+499) to type float64",
	],
]) {
	test(`${name} overflows float64`, () => {
		const { errors } = compile(`package main\n\nfunc main() {\n\t${body}\n}\n`);
		assertErrorContains(errors, want);
	});
}

for (const [name, decls, body, want] of [
	[
		"int(1e-6000)",
		"",
		"_ = int(1e-6000)",
		"cannot convert 1e-6000 (untyped float constant) to type int",
	],
	[
		"an int variable",
		"",
		"var x int = 1e-6000\n\t_ = x",
		"cannot use 1e-6000 (untyped float constant) as int value in variable declaration (truncated)",
	],
	[
		"an array length",
		"var a [1e-6000]int\n",
		"_ = a",
		"invalid array length 1e-6000 (untyped float constant): must be integer",
	],
	[
		"a slice literal index",
		"",
		"_ = []int{1e-6000: 1}",
		"index 1e-6000 must be integer constant",
	],
	["a shift count", "", "x := 1 << 1e-6000\n\t_ = x", "invalid shift count"],
]) {
	test(`a tiny float is not the integer 0: ${name}`, () => {
		const { errors } = compile(
			`package main\n\n${decls}\nfunc main() {\n\t${body}\n}\n`,
		);
		assertErrorContains(errors, want);
	});
}

test("untyped float arithmetic stays exact past float64 range in both directions", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	fmt.Println(1e6000 > 1e5000, 1e6000/1e5999 == 10, (1e200/3e-200)/1e300)
	fmt.Println(1e-6000 > 0, 1e-6000 < 1e-5000, int(1e-6000*1e6000))
	fmt.Println(1e4000*1e-3999, 1e400-1e400+1, (1.0/3.0)*3 == 1)
}
`,
		"true true 3.333333333333333e+99\ntrue true 1\n10 1 true\n",
	);
});

for (const [name, body, want] of [
	[
		"a product just past float64 range",
		"_ = float64(1e5000 * 5e-4692)",
		"cannot convert 1e5000 * 5e-4692 (untyped float constant 5e+308) to type float64",
	],
	[
		"a negated product just past float64 range",
		"var f float64 = -1e5000 * 5e-4692\n\t_ = f",
		"(untyped float constant -5e+308) as float64 value in variable declaration (overflows)",
	],
	[
		"a product just below float64 range",
		"_ = int(1e-5000 * 1e4676)",
		"cannot convert 1e-5000 * 1e4676 (untyped float constant 1e-324) to type int",
	],
	[
		"a product in the subnormal range",
		"var a [1e-5000 * 1e4692]int\n\t_ = a",
		"invalid array length 1e-5000 * 1e4692 (untyped float constant): must be integer",
	],
]) {
	test(`untyped float at the float64 limits: ${name}`, () => {
		const { errors } = compile(`package main\n\nfunc main() {\n\t${body}\n}\n`);
		assertErrorContains(errors, want);
	});
}

test("untyped float arithmetic stays exact at the float64 limits", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	fmt.Println((1e-5000*1e4676) > 0, (1e-5000*1e4676)*1e324, -(1e-5000*1e4676) < 0)
	fmt.Println((1e5000*5e-4692)/1e10, (1e5000*5e-4692) > 1e308, -(1e5000*5e-4692)/1e10)
	fmt.Println(1e-5000*1e4690, -1e-5000*1e4690, (1e-5000*1e4690)*1e310, 1e-5000*3e4676)
	fmt.Println(1e5000*1e-4700 == 1e300, 1e5000*1e-4692-1e308, 1e5000*1.7976931348623157e-4692)
	fmt.Println(-1e-1300 < 0, -1e-5000 < 0, -1e-400, -1e-400*1e400)
}
`,
		"true 1 true\n5e+298 true -5e+298\n1e-310 -1e-310 1 5e-324\n" +
			"true 0 1.7976931348623157e+308\ntrue true 0 -1\n",
	);
});

section("Constants — typed float arithmetic overflow");

for (const [name, decls, body, want] of [
	[
		"a float32 sum",
		"const a float32 = 3e38\nconst b = a + a\n",
		"_ = b",
		"constant 6e+38 overflows float32",
	],
	[
		"a float32 variable",
		"const a float32 = 3e38\n",
		"var b float32 = a + a\n\t_ = b",
		"constant 6e+38 overflows float32",
	],
	[
		"a float64 product",
		"const f float64 = 1e308\nconst g = f * 10\n",
		"_ = g",
		"constant 1e+309 overflows float64",
	],
	[
		"a float64 constant converted to float32",
		"const d float64 = 1e300\n",
		"_ = float32(d)",
		"constant 1e+300 overflows float32",
	],
]) {
	test(`typed float overflow: ${name}`, () => {
		const { errors } = compile(
			`package main\n\n${decls}\nfunc main() {\n\t${body}\n}\n`,
		);
		assertErrorContains(errors, want);
	});
}

test("typed float arithmetic that fits still folds", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const a float32 = 1e38
const t float64 = 1.0 / 3.0

func main() {
	fmt.Println(a*2, a/3, t*3 == 1)
}
`,
		"2e+38 3.3333331e+37 true\n",
	);
});

section("Constants — len and cap through a later package variable");

for (const [name, decls] of [
	[
		"a dereference",
		"const C = len(*later)\n\nvar later = &arr\n\nvar arr [4]int",
	],
	["an index", "const C = len(later[1])\n\nvar later = [2][4]int{}"],
	[
		"a field",
		"const C = len(later.a)\n\ntype S struct{ a [4]int }\n\nvar later = S{}",
	],
	[
		"a promoted field through a pointer",
		"const C = len(later.a)\n\ntype T struct{ S }\n\ntype S struct{ a [4]int }\n\nvar later = &T{}",
	],
	["a conversion", "const C = len(later)\n\nvar later = (*[4]int)(nil)"],
	["new", "const C = len(later)\n\nvar later = new([4]int)"],
	[
		"a package-level array length",
		"var a [len(later.a)]int\n\nconst C = len(a)\n\ntype S struct{ a [4]int }\n\nvar later = S{}",
	],
]) {
	test(`len of a later package variable through ${name} folds`, async () => {
		await assertOutput(
			`package main

import "fmt"

${decls}

func main() {
	var x [C]int
	fmt.Println(C, len(x))
}
`,
			"4 4\n",
			{ targets: ["js", "wasm"] },
		);
	});
}

test("len and cap of the address of a later package variable fold", async () => {
	await assertOutput(
		`package main

import "fmt"

const (
	A = len(&later)
	B = cap(&later)
	C = len(&ls.a)
	D = len(&la[0])
	E = cap((&later))
)

var x [len(&ls.a)]int

type S struct{ a [3]int }

var later = [4]int{}
var ls = S{}
var la = [2][5]int{}

func main() {
	var y [A + C]int
	fmt.Println(A, B, C, D, E, len(x), len(y))
}
`,
		"4 4 3 5 4 3 7\n",
		{ targets: ["js", "both", "wasm"] },
	);
});

test("a later package variable named in a constant has its own type", () => {
	const { errors } = compile(`package main

const C = later

var later = [4]int{}

func main() { _ = C }
`);
	assertErrorContains(
		errors,
		"later (variable of type [4]int) is not constant",
	);
});

test("len of a later package variable stays non-constant when Go's is", () => {
	const { errors } = compile(`package main

const C = len(later[f()])

func f() int { return 0 }

var later = [2][4]int{}

func main() { _ = C }
`);
	assertErrorContains(
		errors,
		"len(later[f()]) (value of type int) is not constant",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
