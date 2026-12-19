import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertContains,
	assertEqual,
	assertErrorContains,
	compile,
	Lexer,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

// ── Phase 1 — Lexer ─────────────────────────────────────────

section("Complex: Lexer — imaginary literals");

test("lexer: 3i produces IMAG token", () => {
	const tokens = new Lexer("3i").tokenize();
	assertEqual(tokens[0].type, "IMAG");
	assertEqual(tokens[0].value, "3");
});

test("lexer: 1.5i produces IMAG token", () => {
	const tokens = new Lexer("1.5i").tokenize();
	assertEqual(tokens[0].type, "IMAG");
	assertEqual(tokens[0].value, "1.5");
});

test("lexer: 0i produces IMAG token", () => {
	const tokens = new Lexer("0i").tokenize();
	assertEqual(tokens[0].type, "IMAG");
	assertEqual(tokens[0].value, "0");
});

test("lexer: 1_000i strips underscores", () => {
	const tokens = new Lexer("1_000i").tokenize();
	assertEqual(tokens[0].type, "IMAG");
	assertEqual(tokens[0].value, "1000");
});

test("lexer: semicolon inserted after imaginary literal", () => {
	const tokens = new Lexer("3i\n").tokenize();
	assertEqual(tokens[0].type, "IMAG");
	assertEqual(tokens[1].type, ";");
});

// ── Phase 2–3 — Types and parsing ───────────────────────────

section("Complex: Types and parsing");

test("complex128 is a valid type", () => {
	const { errors } = compile(`package main
func main() {
	var z complex128
	_ = z
}`);
	assertEqual(errors.length, 0);
});

test("complex64 is a valid type", () => {
	const { errors } = compile(`package main
func main() {
	var z complex64
	_ = z
}`);
	assertEqual(errors.length, 0);
});

test("imaginary literal has untyped complex type", () => {
	const { errors } = compile(`package main
func main() {
	z := 3i
	_ = z
}`);
	assertEqual(errors.length, 0);
});

test("var z complex128 zero value", () => {
	const { js, errors } = compile(`package main
func main() {
	var z complex128
	println(z)
}`);
	assertEqual(errors.length, 0);
	assertContains(js, "re: 0, im: 0");
});

// ── Phase 4 — Builtins ──────────────────────────────────────

section("Complex: Builtins");

test("complex(r, i) compiles and runs", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(3, 4)
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3 4");
});

test("real(z) returns float64", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(5, 7)
	r := real(z)
	println(r)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5");
});

test("imag(z) returns float64", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(5, 7)
	i := imag(z)
	println(i)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7");
});

test("error: complex() with wrong number of args", () => {
	const { errors } = compile(`package main
func main() {
	z := complex(1)
	_ = z
}`);
	assertErrorContains(
		errors,
		"not enough arguments for complex(1) (expected 2, found 1)",
	);
});

test("error: real() on non-complex type", () => {
	const { errors } = compile(`package main
func main() {
	x := 5
	r := real(x)
	_ = r
}`);
	assertErrorContains(errors, "cannot use int as complex in real()");
});

test("error: imag() on non-complex type", () => {
	const { errors } = compile(`package main
func main() {
	x := "hello"
	i := imag(x)
	_ = i
}`);
	assertErrorContains(errors, "cannot use string as complex in imag()");
});

test("real and imag accept untyped numeric constants on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c = imag(3)

func main() {
	fmt.Println(imag(1), real(1.5), c)
	var f float64 = real(2.5)
	fmt.Println(f)
}
`,
		"0 1.5 0\n2.5\n",
	);
});

test("imag of an untyped string is still rejected", () => {
	const { errors } = compile(`package main
func main() {
	_ = imag("x")
}`);
	assertErrorContains(errors, "cannot use untyped string as complex in imag()");
});

test("error: complex() with non-numeric args", () => {
	const { errors } = compile(`package main
func main() {
	z := complex("a", "b")
	_ = z
}`);
	assertErrorContains(errors, "as float in complex()");
});

// ── Phase 5 — Arithmetic and codegen ────────────────────────

section("Complex: Arithmetic and codegen");

test("complex addition", () => {
	const { js, errors } = compile(`package main
func main() {
	a := complex(1, 2)
	b := complex(3, 4)
	c := a + b
	println(real(c), imag(c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "4 6");
});

test("complex subtraction", () => {
	const { js, errors } = compile(`package main
func main() {
	a := complex(5, 7)
	b := complex(2, 3)
	c := a - b
	println(real(c), imag(c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3 4");
});

test("complex multiplication", () => {
	const { js, errors } = compile(`package main
func main() {
	a := complex(1, 2)
	b := complex(3, 4)
	c := a * b
	println(real(c), imag(c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "-5 10");
});

test("complex division", () => {
	const { js, errors } = compile(`package main
func main() {
	a := complex(10, 0)
	b := complex(2, 0)
	c := a / b
	println(real(c), imag(c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5 0");
});

test("complex equality", () => {
	const { js, errors } = compile(`package main
func main() {
	a := complex(1, 2)
	b := complex(1, 2)
	if a == b {
		println("equal")
	}
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "equal");
});

test("complex inequality", () => {
	const { js, errors } = compile(`package main
func main() {
	a := complex(1, 2)
	b := complex(3, 4)
	if a != b {
		println("not equal")
	}
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "not equal");
});

test("error: complex less-than comparison", () => {
	const { errors } = compile(`package main
func main() {
	a := complex(1, 2)
	b := complex(3, 4)
	if a < b {
		println("less")
	}
}`);
	assertErrorContains(errors, "invalid operation");
});

test("error: complex modulo", () => {
	const { errors } = compile(`package main
func main() {
	a := complex(1, 2)
	b := complex(3, 4)
	c := a % b
	_ = c
}`);
	assertErrorContains(errors, "invalid operation");
});

test("real + imaginary literal produces complex", () => {
	const { js, errors } = compile(`package main
func main() {
	z := 1 + 2i
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2");
});

test("int * complex promotes int to complex", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(1, 2)
	w := 3 * z
	println(real(w), imag(w))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3 6");
});

// ── Phase 6 — Formatting ────────────────────────────────────

section("Complex: Formatting");

test("fmt.Sprintf %v formats complex", () => {
	const { js, errors } = compile(`package main
import "fmt"
func main() {
	z := complex(3, 4)
	s := fmt.Sprintf("%v", z)
	println(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "(3+4i)");
});

test("fmt.Sprintf %v formats complex with negative imag", () => {
	const { js, errors } = compile(`package main
import "fmt"
func main() {
	z := complex(1, -2)
	s := fmt.Sprintf("%v", z)
	println(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "(1-2i)");
});

// ── Phase 7 — Conversions ───────────────────────────────────

section("Complex: Conversions");

test("complex128(intVal) is rejected, complex(float64(x), 0) works", () => {
	assertErrorContains(
		compile(`package main
func main() {
	x := 5
	z := complex128(x)
	println(real(z), imag(z))
}`).errors,
		"cannot convert x (variable of type int) to type complex128",
	);
	const { js, errors } = compile(`package main
func main() {
	x := 5
	z := complex(float64(x), 0)
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5 0");
});

test("complex64 to complex128 conversion", () => {
	const { js, errors } = compile(`package main
func main() {
	var z complex64 = complex(1, 2)
	w := complex128(z)
	println(real(w), imag(w))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2");
});

test("error: float64(complexVal) rejected", () => {
	const { errors } = compile(`package main
func main() {
	z := complex(1, 2)
	f := float64(z)
	_ = f
}`);
	assertErrorContains(
		errors,
		"cannot convert z (variable of type complex128) to type float64",
	);
});

// ── Phase 8 — Compound assignment ───────────────────────────

section("Complex: Compound assignment");

test("+= on complex variable", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(1, 2)
	z += complex(3, 4)
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "4 6");
});

test("-= on complex variable", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(5, 7)
	z -= complex(2, 3)
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3 4");
});

test("*= on complex variable", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(1, 2)
	z *= complex(3, 4)
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "-5 10");
});

test("/= on complex variable", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(10, 0)
	z /= complex(2, 0)
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5 0");
});

// ── End-to-end ──────────────────────────────────────────────

section("Complex: End-to-end");

test("complex conjugate function", () => {
	const { js, errors } = compile(`package main
func conj(z complex128) complex128 {
	return complex(real(z), -imag(z))
}
func main() {
	z := complex(3, 4)
	c := conj(z)
	println(real(c), imag(c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3 -4");
});

test("complex absolute value via real and imag", () => {
	const { js, errors } = compile(`package main
func abs(z complex128) float64 {
	r := real(z)
	i := imag(z)
	return r*r + i*i
}
func main() {
	z := complex(3, 4)
	println(abs(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "25");
});

test("untyped int assigned to complex128 var", () => {
	const { js, errors } = compile(`package main
func main() {
	var z complex128 = 5
	println(real(z), imag(z))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5 0");
});

test("imaginary literal multiplication", () => {
	const { js, errors } = compile(`package main
func main() {
	z := 1 + 2i
	w := z * 3i
	println(real(w), imag(w))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "-6 3");
});

test("unary minus on complex", () => {
	const { js, errors } = compile(`package main
func main() {
	z := complex(3, 4)
	w := -z
	println(real(w), imag(w))
}`);
	assertEqual(errors.length, 0);
	// -z should negate both parts: -3, -4
	// Actually with current impl, unary minus on complex object won't work trivially
	// Let's handle via the unary check allowing complex
	assertEqual(runJs(js), "-3 -4");
});

section("Complex: untyped constants in complex context");

test("untyped constants convert to complex128 on return and assignment", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func f() complex128 { return 1 }

func main() {
	fmt.Println(f())
	var c complex128 = 5
	c = 7
	fmt.Println(c, c == 7, c*2)
	c += 1
	fmt.Println(c, c != 8, 2*c)
}
`,
		"(1+0i)\n(7+0i) true (14+0i)\n(8+0i) false (16+0i)\n",
	);
});

test("untyped constants convert in arguments, literals and variable declarations", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func g(z complex128) complex128 { return z * 2 }

func main() {
	fmt.Println(g(3))
	fmt.Println([]complex128{1, 2})
	var d complex128 = 1.5
	e := complex128(2)
	fmt.Println(d, e)
}
`,
		"(6+0i)\n[(1+0i) (2+0i)]\n(1.5+0i) (2+0i)\n",
	);
});

test("untyped constant operands of complex() round to float32 for complex64", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var c complex64 = complex(float32(1), 0.01)
	fmt.Println(imag(c) == 0.01)
	d := complex(0.01, float32(1))
	fmt.Println(real(d) == 0.01)
	var f float32 = 1
	var w float32 = 0.01
	e := complex(f, 0.01)
	fmt.Println(imag(e) == w)
	fmt.Println(float64(imag(c)))
	h := complex(float32(1), 0.5)
	fmt.Println(h)
	var z complex128 = complex(1, 0.01)
	fmt.Println(imag(z) == 0.01)
}
`,
		"true\ntrue\ntrue\n0.009999999776482582\n(1+0.5i)\ntrue\n",
	);
});

test("untyped complex constants converted to complex64 round to float32", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func f(c complex64) float32 { return imag(c) }

func main() {
	var c complex64 = 1 + 0.01i
	fmt.Println(imag(c) == 0.01, float64(imag(c)))
	var d complex64 = 0.1
	fmt.Println(float64(real(d)))
	var z complex128 = 1 + 0.01i
	fmt.Println(imag(z) == 0.01, imag(z))
	e := complex64(2 + 0.01i)
	fmt.Println(imag(e) == 0.01, f(0.01i) == 0.01)
}
`,
		"true 0.009999999776482582\n0.10000000149011612\ntrue 0.01\ntrue true\n",
	);
});

test("a named complex constant takes float32 components in complex64", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const k = 1 + 0.01i
const k2 = 2i
const k3 = 1 + 0.5i
const k4 = k * 2

func main() {
	var c complex64 = k
	fmt.Println(imag(c) == 0.01)
	e := complex64(k)
	fmt.Println(imag(e) == 0.01)
	var d complex64
	d = k
	fmt.Println(imag(d) == 0.01)
	var f complex64 = k2
	fmt.Println(f)
	var g complex128 = k
	fmt.Println(imag(g) == 0.01, g)
	var h complex64 = k3
	fmt.Println(h)
	var j complex64 = k4
	fmt.Println(imag(j) == 0.02)
	const local = 3 + 0.01i
	var l complex64 = local
	fmt.Println(imag(l) == 0.01)
}
`,
		"true\ntrue\ntrue\n(0+2i)\ntrue (1+0.01i)\n(1+0.5i)\ntrue\ntrue\n",
	);
});

section("Complex: complex64 keeps float32 components in JavaScript");

test("a typed complex64 constant and complex64 arithmetic round to float32", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const kt complex64 = 1 + 0.01i

func main() {
	var c complex64 = 2
	x := c * (1 + 0.01i)
	fmt.Println(imag(kt) == 0.01, imag(x) == 0.02)
}
`,
		"true true\n",
	);
});

test("complex64 addition, subtraction, multiplication and division follow float32 results", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var c complex64 = 2
	var d complex64 = 1 + 0.1i
	s := c + (1 + 0.01i)
	fmt.Println(real(s), imag(s))
	t := c - (1 + 0.01i)
	fmt.Println(real(t), imag(t))
	m := d * d
	fmt.Println(real(m), imag(m))
	q := c / (1 + 0.01i)
	fmt.Println(real(q), imag(q))
	fmt.Println(d * (3 + 0.7i))
}
`,
		"3 0.01\n1 -0.01\n0.99 0.2\n1.9998 -0.019998\n(2.93+1i)\n",
	);
});

test("complex64 compound assignment and local typed constants keep float32 components", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	const kt complex64 = 1 + 0.01i
	var c complex64 = 2
	c *= 1 + 0.01i
	fmt.Println(imag(c) == 0.02, imag(kt) == 0.01)
	var d complex64 = 2
	d /= 1 + 0.01i
	fmt.Println(real(d), imag(d))
	d += kt
	d -= kt
	fmt.Println(real(d), imag(d))
}
`,
		"true true\n1.9998 -0.019998\n1.9998 -0.019998\n",
	);
});

test("complex128 arithmetic keeps full precision", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const k complex128 = 1 + 0.01i

func main() {
	var c complex128 = 2
	x := c * (1 + 0.01i)
	fmt.Println(imag(k) == 0.01, imag(x) == 0.02, x)
	fmt.Println(c * c, c + (1 + 0.01i))
}
`,
		"true true (2+0.02i)\n(4+0i) (3+0.01i)\n",
	);
});

section("Complex: append of untyped constants");

test("append converts untyped constants to the complex element type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Zs []complex128

func main() {
	var c []complex128
	c = append(c, 7)
	fmt.Println(c)
	c = append(c, 7.5, 2)
	fmt.Println(c)
	var z Zs
	z = append(z, 3)
	fmt.Println(z)
	var d []complex128
	d = append(d, 3i)
	d = append(d, c...)
	fmt.Println(d)
}
`,
		"[(7+0i)]\n[(7+0i) (7.5+0i) (2+0i)]\n[(3+0i)]\n[(0+3i) (7+0i) (7.5+0i) (2+0i)]\n",
	);
});

test("append rounds a complex64 constant to float32", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var c []complex64
	c = append(c, 1+0.01i)
	var x complex64 = 1 + 0.01i
	fmt.Println(imag(c[0]) == 0.01, imag(c[0]) == imag(x))
	c = append(c, 2)
	fmt.Println(c[1])
}
`,
		"true true\n(2+0i)\n",
	);
});

section("Complex: equality evaluates each operand once");

const HEAD = `package main

import "fmt"
`;

test("a switch on a complex value calls the case expression once", async () => {
	await assertAllTargetsOutput(
		`${HEAD}
func main() {
	calls := 0
	next := func() complex128 {
		calls++
		return 1
	}
	_ = next
	var c complex128 = 1
	switch c {
	case next():
		fmt.Println("hit", calls)
	}
}
`,
		"hit 1\n",
	);
});

test("== and != call a complex operand once", async () => {
	await assertAllTargetsOutput(
		`${HEAD}
func main() {
	calls := 0
	next := func() complex128 {
		calls++
		return 1
	}
	_ = next
	var c complex128 = 1
	fmt.Println(c == next(), calls)
	calls = 0
	fmt.Println(c != next(), calls)
	calls = 0
	fmt.Println(next() == c, calls)
	calls = 0
	fmt.Println(next() != next(), calls)
}
`,
		"true 1\nfalse 1\ntrue 1\nfalse 2\n",
	);
});

test("complex64 equality calls an operand once", async () => {
	await assertAllTargetsOutput(
		`${HEAD}
func main() {
	calls := 0
	next := func() complex128 {
		calls++
		return 1
	}
	_ = next
	var c complex64 = 1
	next64 := func() complex64 {
		calls++
		return 1
	}
	fmt.Println(c == next64(), calls)
}
`,
		"true 1\n",
	);
});

test("a case list with a call evaluates it once", async () => {
	await assertAllTargetsOutput(
		`${HEAD}
func main() {
	calls := 0
	next := func() complex128 {
		calls++
		return 1
	}
	_ = next
	var c complex128 = 1
	switch c {
	case 2, next():
		fmt.Println("hit", calls)
	}
}
`,
		"hit 1\n",
	);
});

test("complex equality results are unchanged", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	a := complex(1, 2)
	b := complex(1, 2)
	c := complex(1, 3)
	fmt.Println(a == b, a != b, a == c, a != c, a == complex(1, 2))
}
`,
		"true false false true true\n",
	);
});

test("complex ++ and -- add and subtract one on every target (O8.3, O8.4)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P struct{ C complex128 }

func main() {
	var c complex128 = 1i
	c++
	var d complex64 = 1i
	d--
	m := map[string]complex128{"a": 1i}
	m["a"]++
	p := P{1i}
	p.C++
	q := &p
	q.C--
	for e := 0i; real(e) < 2; e++ {
		fmt.Println(e)
	}
	fmt.Println(c, d, m, p)
}
`,
		"(0+0i)\n(1+0i)\n(1+1i) (-1+1i) map[a:(1+1i)] {(0+1i)}\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
