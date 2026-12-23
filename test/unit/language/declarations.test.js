// GoFront test suite — declarations, constants, type aliases

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	assert,
	assertAllTargetsOutput,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertJsTargetsOutput,
	assertOutput,
	assertProgramOutput,
	compile,
	compileDir,
	compileFile,
	FIXTURES,
	runJs,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

section("Package init & redeclarations");

test("init() functions execute before main in order", () => {
	const { js, errors } = compileFile(join(FIXTURES, "init_test.go"));
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "AB");
});

test("short variable re-declaration (:=)", () => {
	const { js, errors } = compileFile(join(FIXTURES, "redecl_test.go"));
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "20 30");
});

test("error messages include filenames", () => {
	const { errors } = compileFile(join(FIXTURES, "type_alias_test.go"));
	assertErrorContains(errors, "type_alias_test.go");
});

test("generated code size - len helper", () => {
	const { js } = compile(`package main
func main() {
    xs := []int{1,2}
    console.log(len(xs))
}`);
	assertContains(js, "__len");
	assertEqual(runJs(js), "2");
});

// ═════════════════════════════════════════════════════════════
// Embedded structs
// ═════════════════════════════════════════════════════════════

section("Variadic spread (...)");

test("append with spread merges two slices", () => {
	const js = compile(`package main
func main() {
	a := []int{1, 2, 3}
	b := []int{4, 5, 6}
	a = append(a, b...)
	console.log(len(a))
}`).js;
	assertEqual(runJs(js), "6");
});

test("append spread of empty slice is a no-op", () => {
	const js = compile(`package main
func main() {
	a := []int{1, 2, 3}
	b := []int{}
	a = append(a, b...)
	console.log(len(a))
}`).js;
	assertEqual(runJs(js), "3");
});

test("append spread into nil slice", () => {
	const js = compile(`package main
func main() {
	var a []int
	b := []int{1, 2, 3}
	a = append(a, b...)
	console.log(len(a))
}`).js;
	assertEqual(runJs(js), "3");
});

test("spread into variadic function", () => {
	const js = compile(`package main
func sum(nums ...int) int {
	total := 0
	for _, n := range nums {
		total += n
	}
	return total
}
func main() {
	nums := []int{1, 2, 3, 4}
	console.log(sum(nums...))
}`).js;
	assertEqual(runJs(js), "10");
});

// ═════════════════════════════════════════════════════════════

section("Labeled break / continue");

test("labeled break exits outer loop", () => {
	const js = compile(`package main
func main() {
	result := 0
Outer:
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			if j == 1 {
				break Outer
			}
			result++
		}
	}
	console.log(result)
}`).js;
	assertEqual(runJs(js), "1");
});

test("labeled break exits for from inside switch", () => {
	const js = compile(`package main
func main() {
	result := 0
Search:
	for i := 0; i < 5; i++ {
		switch i {
		case 3:
			break Search
		default:
			result++
		}
	}
	console.log(result)
}`).js;
	assertEqual(runJs(js), "3");
});

test("labeled continue on for range loop", () => {
	const js = compile(`package main
func main() {
	result := 0
	items := []int{1, 2, 3}
Outer:
	for _, x := range items {
		for _, y := range items {
			if y == 2 {
				continue Outer
			}
			result += x
		}
	}
	console.log(result)
}`).js;
	assertEqual(runJs(js), "6");
});

test("labeled continue skips to outer loop", () => {
	const js = compile(`package main
func main() {
	result := 0
Outer:
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			if j == 1 {
				continue Outer
			}
			result++
		}
	}
	console.log(result)
}`).js;
	assertEqual(runJs(js), "3");
});

// ── Sized integer types ───────────────────────────────────────

section("for-condition loop (while pattern)");

test("for cond {} compiles to while loop", () => {
	const js = compile(`package main
func main() {
	n := 0
	for n < 3 {
		n = n + 1
	}
	console.log(n)
}`).js;
	assertEqual(runJs(js), "3");
});

test("for cond {} with break", () => {
	const js = compile(`package main
func main() {
	i := 0
	for i < 10 {
		if i == 4 { break }
		i = i + 1
	}
	console.log(i)
}`).js;
	assertEqual(runJs(js), "4");
});

// ── print / println builtins ──────────────────────────────────

section("Standalone block statement");

test("standalone block introduces new scope", () => {
	const js = compile(`package main
func main() {
	x := 1
	{
		x := 2
		console.log(x)
	}
	console.log(x)
}`).js;
	assertEqual(runJs(js), "2\n1");
});

// ── Const expression arithmetic ───────────────────────────────

section("Const expression arithmetic");

test("const from arithmetic expression", () => {
	const js = compile(`package main
const Base = 10
const Double = Base * 2
const Offset = Double + 5
func main() {
	console.log(Offset)
}`).js;
	assertEqual(runJs(js), "25");
});

// ── Untyped constants ─────────────────────────────────────────

section("Untyped constants");

test("untyped int const assigns to float64 var", () => {
	const { js, errors } = compile(`package main
const x = 5
func main() {
	var f float64 = x
	console.log(f)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5");
});

test("untyped float const assigns to float64 var", () => {
	const { js, errors } = compile(`package main
const pi = 3.14
func main() {
	var f float64 = pi
	console.log(f)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3.14");
});

test("untyped string const assigns to string var", () => {
	const { js, errors } = compile(`package main
const greeting = "hello"
func main() {
	var s string = greeting
	console.log(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "hello");
});

test("untyped bool const assigns to bool var", () => {
	const { js, errors } = compile(`package main
const yes = true
func main() {
	var b bool = yes
	console.log(b)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("untyped int const in float64 function arg", () => {
	const { js, errors } = compile(`package main
const limit = 100
func compute(f float64) float64 { return f * 2 }
func main() {
	console.log(compute(limit))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "200");
});

test("untyped const arithmetic stays untyped", () => {
	const { js, errors } = compile(`package main
const a = 10
const b = a * 3
const c = b + 5
func main() {
	var f float64 = c
	console.log(f)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "35");
});

test("untyped int + typed int = typed int", () => {
	const { js, errors } = compile(`package main
const offset = 10
func main() {
	var x int = 5
	y := x + offset
	console.log(y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "15");
});

test("typed const int cannot implicitly assign to float64 param in strict Go", () => {
	const { errors } = compile(`package main
const x int = 42
func main() {
	var f float64 = x
	console.log(f)
}`);
	assertErrorContains(
		errors,
		"cannot use x (constant 42 of type int) as float64 value in variable declaration",
	);
});

test("untyped float const in arithmetic with int var", () => {
	const { js, errors } = compile(`package main
const scale = 2.5
func main() {
	var n int = 4
	result := float64(n) * scale
	console.log(result)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test(":= materializes untyped to default type", () => {
	const { js, errors } = compile(`package main
const x = 42
func main() {
	y := x
	console.log(y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("const iota values are untyped", () => {
	const { js, errors } = compile(`package main
const (
	A = iota
	B
	C
)
func main() {
	var f float64 = C
	console.log(f)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "2");
});

test("integer division with untyped int constants folds to the truncated value", () => {
	const { js, errors } = compile(`package main
const a = 7
const b = 2
func main() {
	console.log(a / b)
}`);
	assertEqual(errors.length, 0);
	assert(
		js.includes("console.log(3)"),
		"should emit the folded integer quotient",
	);
	assertEqual(runJs(js), "3");
});

test("mixed untyped int and float produces float result", () => {
	const { js, errors } = compile(`package main
const i = 10
const f = 2.5
func main() {
	console.log(i + f)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "12.5");
});

test("untyped string const in string concatenation", () => {
	const { js, errors } = compile(`package main
const prefix = "Hello"
func main() {
	var s string = prefix + " World"
	console.log(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Hello World");
});

test("untyped const returned from function", () => {
	const { js, errors } = compile(`package main
const val = 99
func getVal() int { return val }
func main() {
	console.log(getVal())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "99");
});

test("untyped const returned as float64", () => {
	const { js, errors } = compile(`package main
const val = 99
func getVal() float64 { return val }
func main() {
	console.log(getVal())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "99");
});

// ═════════════════════════════════════════════════════════════
// CLI — additional flags
// ═════════════════════════════════════════════════════════════

section("switch with init statement");

test("switch with init; tag compiles and runs", () => {
	const js = compile(`package main
func classify(n int) string {
	switch x := n * 2; {
	case x > 10:
		return "big"
	case x > 4:
		return "medium"
	default:
		return "small"
	}
}
func main() {
	console.log(classify(6))
	console.log(classify(3))
	console.log(classify(1))
}`).js;
	assertEqual(runJs(js), "big\nmedium\nsmall");
});

test("switch init scopes the variable", () => {
	const { errors } = compile(`package main
func main() {
	switch x := 10; x {
	case 10:
		console.log("ten")
	}
	_ = x
}`);
	assertErrorContains(errors, "x");
});

// ═════════════════════════════════════════════════════════════
// fmt.Print and fmt.Printf
// ═════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════
// [...]T array length inference
// ═════════════════════════════════════════════════════════════

section("[...]T array length inference");

test("[...]int{} infers correct length", () => {
	const js = compile(`package main
func main() {
	a := [...]int{10, 20, 30}
	console.log(len(a))
}`).js;
	assertEqual(runJs(js), "3");
});

test("[...]string{} compiles and is iterable", () => {
	const js = compile(`package main
func main() {
	words := [...]string{"go", "front", "js"}
	for _, w := range words {
		console.log(w)
	}
}`).js;
	assertEqual(runJs(js), "go\nfront\njs");
});

test("[...]T{} can be indexed and assigned", () => {
	const js = compile(`package main
func main() {
	a := [...]int{1, 2, 3}
	a[1] = 99
	console.log(a[0], a[1], a[2])
}`).js;
	assertEqual(runJs(js), "1 99 3");
});

test("[...]T{} single element infers length 1", () => {
	const js = compile(`package main
func main() {
	a := [...]bool{true}
	console.log(len(a))
}`).js;
	assertEqual(runJs(js), "1");
});

test("[...]T{} type error on wrong element type", () => {
	const { errors } = compile(`package main
func main() {
	_ = [...]int{1, "bad", 3}
}`);
	assertErrorContains(errors, "string");
});

// ═════════════════════════════════════════════════════════════
// min() / max() builtins
// ═════════════════════════════════════════════════════════════

section("min() / max() builtins");

test("min() returns smallest value", () => {
	const js = compile(`package main
func main() {
	console.log(min(3, 1, 2))
}`).js;
	assertEqual(runJs(js), "1");
});

test("max() returns largest value", () => {
	const js = compile(`package main
func main() {
	console.log(max(3, 1, 2))
}`).js;
	assertEqual(runJs(js), "3");
});

test("min/max with two args", () => {
	const js = compile(`package main
func main() {
	a := 10
	b := 20
	console.log(min(a, b))
	console.log(max(a, b))
}`).js;
	assertEqual(runJs(js), "10\n20");
});

test("min/max with float64", () => {
	const js = compile(`package main
func main() {
	console.log(min(1.5, 2.3, 0.7))
	console.log(max(1.5, 2.3, 0.7))
}`).js;
	assertEqual(runJs(js), "0.7\n2.3");
});

// ═════════════════════════════════════════════════════════════
// clear() builtin
// ═════════════════════════════════════════════════════════════

section("clear() builtin");

test("clear() zeroes a slice and keeps its length", () => {
	const js = compile(`package main
func main() {
	s := []int{1, 2, 3}
	clear(s)
	console.log(len(s), s[0] + s[1] + s[2])
}`).js;
	assertEqual(runJs(js), "3 0");
});

test("clear() empties a map", () => {
	const js = compile(`package main
func main() {
	m := map[string]int{"a": 1, "b": 2}
	clear(m)
	console.log(len(m))
}`).js;
	assertEqual(runJs(js), "0");
});

// ═════════════════════════════════════════════════════════════
// range over integer (Go 1.22)
// ═════════════════════════════════════════════════════════════

section("range over integer");

test("for i := range N iterates 0..N-1", () => {
	const js = compile(`package main
func main() {
	sum := 0
	for i := range 5 {
		sum = sum + i
	}
	console.log(sum)
}`).js;
	assertEqual(runJs(js), "10");
});

test("for range N runs N times (no variable)", () => {
	const js = compile(`package main
func main() {
	count := 0
	for range 3 {
		count = count + 1
	}
	console.log(count)
}`).js;
	assertEqual(runJs(js), "3");
});

test("for i := range variable", () => {
	const js = compile(`package main
func main() {
	n := 4
	sum := 0
	for i := range n {
		sum = sum + i
	}
	console.log(sum)
}`).js;
	assertEqual(runJs(js), "6");
});

test("range over integer does not break variadic range", () => {
	const js = compile(`package main
func sum(ns ...int) int {
	total := 0
	for _, n := range ns { total = total + n }
	return total
}
func main() {
	console.log(sum(1, 2, 3, 4))
}`).js;
	assertEqual(runJs(js), "10");
});

// ═════════════════════════════════════════════════════════════
// Type aliases (type A = B)
// ═════════════════════════════════════════════════════════════

section("Type aliases");

test("type alias is transparent", () => {
	const { js, errors } = compile(`package main
type MyInt = int
func double(n MyInt) MyInt {
	return n * 2
}
func main() {
	x := 5
	console.log(double(x))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test("type alias for string", () => {
	const { js, errors } = compile(`package main
type Name = string
func greet(n Name) string {
	return "Hello, " + n
}
func main() {
	console.log(greet("World"))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Hello, World");
});

test("type alias does not require conversion", () => {
	const { js, errors } = compile(`package main
type MyInt = int
func main() {
	var x MyInt = 5
	var y int = x
	console.log(y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5");
});

test("type alias for struct", () => {
	const { js, errors } = compile(`package main
type Point struct { X int; Y int }
type Coord = Point
func main() {
	p := Coord{X: 3, Y: 4}
	console.log(p.X, p.Y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3 4");
});

const ALIAS_BASE = `package main

import "fmt"

type Base struct{ V int }

func (b Base) Get() int { return b.V }

type A = Base
type W struct{ A }
`;

test("alias of a struct: positional literal", async () => {
	await assertAllTargetsOutput(
		`${ALIAS_BASE}
func main() { fmt.Println(A{3}) }
`,
		"{3}\n",
	);
});

test("alias of a struct: keyed literal keeps the methods", async () => {
	await assertAllTargetsOutput(
		`${ALIAS_BASE}
func main() { fmt.Println(A{V: 3}.Get()) }
`,
		"3\n",
	);
});

test("alias of a struct: copy through the base type", async () => {
	await assertAllTargetsOutput(
		`${ALIAS_BASE}
func main() {
	var t Base = A{V: 1}
	u := t
	u.V = 2
	fmt.Println(t, u)
}
`,
		"{1} {2}\n",
	);
});

test("alias of a struct: embedded under the alias name", async () => {
	await assertAllTargetsOutput(
		`${ALIAS_BASE}
func main() {
	w := W{A{5}}
	fmt.Println(w.V, w.A.V, w.Get(), W{A: A{V: 7}}.V)
}
`,
		"5 5 5 7\n",
	);
});

// ── Grouped type declarations ─────────────────────────────────

section("Grouped type declarations");

test("grouped type with struct and alias", () => {
	const { js, errors } = compile(`package main
type (
	Point struct { X int; Y int }
	Name = string
)
func main() {
	p := Point{X: 1, Y: 2}
	var n Name = "hello"
	console.log(p.X, p.Y, n)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2 hello");
});

test("grouped type with interface and structs", () => {
	const { js, errors } = compile(`package main
type (
	Animal interface { Sound() string }
	Dog struct { Name string }
	Cat struct {}
)
func (d Dog) Sound() string { return "woof" }
func (c Cat) Sound() string { return "meow" }
func main() {
	var a Animal = Dog{Name: "Rex"}
	console.log(a.Sound())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "woof");
});

test("grouped type with multiple aliases", () => {
	const { js, errors } = compile(`package main
type (
	MyInt = int
	MyStr = string
	MyBool = bool
)
func main() {
	var x MyInt = 42
	var s MyStr = "go"
	var b MyBool = true
	console.log(x, s, b)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42 go true");
});

test("empty grouped type declaration", () => {
	const { js, errors } = compile(`package main
type ()
func main() { console.log("ok") }`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "ok");
});

test("grouped type inside function body", () => {
	const { js, errors } = compile(`package main
func main() {
	type (
		Pair struct { A int; B int }
		Label = string
	)
	p := Pair{A: 10, B: 20}
	var l Label = "sum"
	console.log(l, p.A + p.B)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "sum 30");
});

// ── Blank identifier in assignments ──────────────────────────

section("Blank identifier in assignments");

test("_ = expr discards value without error", () => {
	const { js, errors } = compile(`package main
func sideEffect() int { return 42 }
func main() {
  _ = sideEffect()
  println("ok")
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "ok");
});

test("_, err = f() discards first return value", () => {
	const { js, errors } = compile(`package main
func twoVals() (int, string) { return 1, "hello" }
func main() {
  var s string
  _, s = twoVals()
  println(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "hello");
});

test("x, _ = f() discards second return value", () => {
	const { js, errors } = compile(`package main
func twoVals() (int, string) { return 7, "discard" }
func main() {
  var n int
  n, _ = twoVals()
  println(n)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7");
});

section("Blank functions and methods");

test("two blank functions compile and run on every target", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func _() {}
func _() {}

func main() { fmt.Println("ok") }
`,
		"ok\n",
	);
});

test("two blank methods compile and run on every target", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T struct{ x int }

func (T) _() {}
func (T) _() {}

func main() { fmt.Println("ok") }
`,
		"ok\n",
	);
});

test("blank methods on value and pointer receivers compile and run", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T struct{ x int }

func (T) _() {}
func (t *T) _() {}
func (t *T) _() {}

func main() { fmt.Println("ok") }
`,
		"ok\n",
	);
});

section("Blank struct fields hold their zero value");

test("blank fields hold zero in prints, equality, map keys and any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct {
	a int
	_ int
	b int
}

type S2 struct {
	a int
	_ int
	_ int
	b int
}

func f() int {
	fmt.Println("f called")
	return 7
}

func main() {
	fmt.Println(S{1, 5, 2})
	fmt.Printf("%+v\\n", S{1, 5, 2})
	fmt.Println(S2{1, 5, 6, 2})
	fmt.Println(S{1, 5, 2} == S{1, 6, 2})
	m := map[S]int{S{1, 5, 2}: 1, S{1, 6, 2}: 2}
	fmt.Println(len(m), m[S{1, 5, 2}])
	var x, y any = S{1, 5, 2}, S{1, 6, 2}
	fmt.Println(x == y)
	fmt.Println(S{1, f(), 2})
}
`,
		`{1 0 2}
{a:1 _:0 b:2}
{1 0 0 2}
true
1 2
true
f called
{1 0 2}
`,
	);
});

// ── Const expression repetition with iota ────────────────────

section("Const expression repetition with iota");

test("repeated iota expression B = iota*2", () => {
	const { js, errors } = compile(`package main
const (
  A = iota * 2
  B
  C
)
func main() {
  println(A, B, C)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0 2 4");
});

test("bit-shift iota pattern", () => {
	const { js, errors } = compile(`package main
const (
  Read   = 1 << iota
  Write
  Exec
)
func main() {
  println(Read, Write, Exec)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2 4");
});

test("plain iota (no expression) still works", () => {
	const { js, errors } = compile(`package main
const (
  Zero = iota
  One
  Two
)
func main() {
  println(Zero, One, Two)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0 1 2");
});

test("iota in an unparenthesised const declaration is 0", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const A = iota
const B int8 = iota
const X, Y = 1 << iota, iota + 5

func main() {
	const L = iota
	fmt.Println(A, B, X, Y, L)
	fmt.Printf("%T\\n", B)
}
`,
		"0 0 1 5 0\nint8\n",
	);
});

test("iota outside a const declaration is still an error", () => {
	const { errors } = compile(`package main
func main() {
	var x = iota
	_ = x
}`);
	assertErrorContains(errors, "iota");
});

test("package-level var initialized with const declared afterwards executes without TDZ", () => {
	const { js, errors } = compile(`package main
var InitialSize = DefaultCap * 2
const DefaultCap = 16

func main() {
  println(InitialSize)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "32");
});

// ── Unimplemented Go features ─────────────────────────────────

section("Excluded packages and //go:embed diagnostics");

test("//go:embed without the embed import reports a targeted diagnostic", () => {
	const errors = withTempDir(
		{
			"hello.txt": "hi",
			"main.go": `package main
//go:embed hello.txt
var s string
func main() {}`,
		},
		(dir) => {
			try {
				compileDir(dir);
			} catch (e) {
				return e.errors;
			}
			return [];
		},
	);
	assertErrorContains(
		errors,
		'go:embed only allowed in Go files that import "embed"',
	);
});

test("//go:embed inside raw strings and block comments is not a directive", () => {
	const raw = compile(
		"package main\nvar s = `\n//go:embed x\n`\nfunc main() { _ = s }",
	);
	assertEqual(raw.errors.length, 0);
	const blk = compile("package main\n/*\n//go:embed x\n*/\nfunc main() {}");
	assertEqual(blk.errors.length, 0);
});

test("user types named like excluded stdlib receivers compile", () => {
	const cases = [
		`package main
type Context struct{}
func (Context) Done() int { return 1 }
func main() { c := Context{}; _ = c.Done() }`,
		`package main
type time struct{ After int }
func main() { t := time{}; _ = t.After }`,
		`package main
type sync struct{ Cond int }
func main() { x := sync{}; _ = x.Cond }`,
	];
	for (const src of cases) assertEqual(compile(src).errors.length, 0);
});

test("real stdlib excluded members keep their diagnostics", () => {
	assertErrorContains(
		compile(`package main
import "encoding/csv"
func main() {}`).errors,
		"package 'encoding/csv' is not available",
	);
	assertErrorContains(
		compile(`package main
import "time"
func main() { _ = time.After(1) }`).errors,
		"time.After is not available: channels",
	);
	assertErrorContains(
		compile(`package main
import "sync"
func main() { var c sync.Cond; _ = c }`).errors,
		"sync.Cond is not available",
	);
});

test("local package sharing a stdlib identifier is not excluded", () => {
	withTempDir(
		{
			"iter/i.go": `package iter
func Pull() int { return 1 }
`,
			"a.go": `package main
import "iter"
func main() { _ = other(); var _ iter.Seq[int] }
`,
			"b.go": `package main
import iter "./iter"
func other() int { return iter.Pull() }
`,
		},
		(dir) => {
			compileDir(dir);
		},
	);
});

test("importing excluded stdlib packages reports manifest reason", () => {
	const cases = [
		["reflect", "needs the Go runtime"],
		["unsafe", "needs the Go runtime"],
		["net/http", "needs host services"],
		["text/template", "needs runtime reflection"],
		["math/big", "deferred; open an issue if you need it"],
		["compress/gzip", "deferred; open an issue if you need it"],
	];
	for (const [pkg, reason] of cases) {
		const { errors } = compile(`package main
import _ "${pkg}"
func main() {}`);
		assertErrorContains(errors, reason);
	}
});

section("Blank package variables and nil slice conversions");

test("repeated var _ runs every initialiser", async () => {
	const src = `package main

import "fmt"

func f() int { fmt.Println("f"); return 1 }
func g() int { fmt.Println("g"); return 2 }

var _ = f()
var _ = g()

func main() {
	fmt.Println("main")
}
`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "f\ng\nmain");
	await assertProgramOutput(src, "f\ng\nmain\n");
});

test("[]T(nil) is the nil slice", async () => {
	const src = `package main

import "fmt"

func main() {
	xs := []int(nil)
	fmt.Println(xs == nil, len(xs), []int(nil))
	fmt.Println([]int(nil))
}
`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true 0 []\n[]");
	await assertProgramOutput(src, "true 0 []\n[]\n");
});

section("Block shadowing with var and const");

test("var shadowing an outer variable reads the outer one in its initializer", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

func main() {
	y := 10
	{
		var y = y + 1
		fmt.Println(y)
	}
	fmt.Println(y)
}
`,
		"11\n10\n",
	);
});

test("multi-name var shadowing reads the outer variable", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

func main() {
	y := 10
	{
		var a, y = 1, y + 2
		fmt.Println(a, y)
	}
	fmt.Println(y)
}
`,
		"1 12\n10\n",
	);
});

test("const shadowing after a read of the outer variable", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	y := 10
	{
		fmt.Print(y, " ")
		const y = 99
		fmt.Print(y, " ")
	}
	fmt.Println(y)
}
`,
		"10 99 10\n",
	);
});

test("const shadowing inside a switch clause", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	y := 10
	switch 1 {
	case 1:
		fmt.Print(y, " ")
		const y = 99
		fmt.Print(y, " ")
	}
	fmt.Println(y)
}
`,
		"10 99 10\n",
	);
});

test("var redeclaring a range variable in the loop body", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	sum := 0
	for i := range 3 {
		_ = i
		var i = 10
		sum += i
	}
	for _, v := range []int{1, 2} {
		_ = v
		var v = 10
		sum += v
	}
	for i, c := range "ab" {
		_, _ = i, c
		var c = 100
		sum += c
	}
	fmt.Println(sum)
}
`,
		"250\n",
	);
});

test("var and const shadowing inside a type switch clause and an if body", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

func main() {
	y := 10
	var v any = 1
	switch v.(type) {
	case int:
		fmt.Print(y, " ")
		var y = y * 2
		fmt.Print(y, " ")
	}
	if y > 0 {
		fmt.Print(y, " ")
		const y = 7
		fmt.Print(y, " ")
	}
	fmt.Println(y)
}
`,
		"10 20 10 7 10\n",
	);
});

test("const shadowing reads the outer constant", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
func main() {
	const c = 5
	{ const c = c * 2; fmt.Println(c) }
	fmt.Println(c)
	const ( a, b = 1, 2 )
	{ const a, b = b, a; fmt.Println(a, b) }
}
`,
		"10\n5\n2 1\n",
	);
});

test("grouped var specs shadow one spec at a time", async () => {
	await assertJsTargetsOutput(
		`package main
import "fmt"
func main() {
	y := 10
	{
		var (
			y = y + 1
			z = y * 2
		)
		fmt.Println(y, z)
	}
	fmt.Println(y)
}
`,
		"11 22\n10\n",
	);
});

test("var redeclaring iterator and map range variables", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
func seq(yield func(int) bool) { yield(1); yield(2) }
func main() {
	sum := 0
	for v := range seq { _ = v; var v = 10; sum += v }
	for k, v := range map[int]int{1: 2} { _, _ = k, v; var k, v = 5, 6; sum += k + v }
	fmt.Println(sum)
}
`,
		"31\n",
	);
});

test("typed and multi-value var shadowing copies the outer value", async () => {
	await assertJsTargetsOutput(
		`package main
import "fmt"
func f() (int, int) { return 3, 4 }
func main() {
	a := 1
	{ var a, b = f(); fmt.Println(a, b) }
	{ var a, b int = a, a + 1; fmt.Println(a, b) }
	x := [2]int{1, 2}
	{ var x = x; x[0] = 9; fmt.Println(x) }
	fmt.Println(a, x)
}
`,
		"3 4\n1 2\n[9 2]\n1 [1 2]\n",
	);
});

test("address-taken var shadowing an outer variable", async () => {
	await assertJsTargetsOutput(
		`package main
import "fmt"
func main() {
	y := 10
	{ var y = y + 1; p := &y; *p += 1; fmt.Println(y) }
	fmt.Println(y)
}
`,
		"12\n10\n",
	);
});

test("comma-ok var shadowing an outer variable", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
func main() {
	m := map[string]int{"a": 1}
	v := 5
	{ var v, ok = m["a"]; fmt.Println(v, ok) }
	fmt.Println(v)
}
`,
		"1 true\n5\n",
	);
});

test("var shadowing reads outer variable in initializer (F149, S-wb3..S-wb5)", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"
func main() {
	y := 10
	{
		var y = y + 1
		fmt.Println(y)
	}
	fmt.Println(y)
	var v any = 10
	switch y := v.(type) {
	case int:
		{
			var y = y * 2
			fmt.Println(y)
		}
	}
	{
		var y, z = y + 2, y
		fmt.Println(y)
		fmt.Println(z)
	}
	if true {
		var y int = y - 1
		fmt.Println(y)
	}
	func() {
		var y = y * 3
		fmt.Println(y)
	}()
}
`,
		"11\n10\n20\n12\n10\n9\n30\n",
	);
});

test("multi-value var and := shadowing reads outer variable", async () => {
	await assertAllTargetsOutput(
		`package main
import "fmt"

var g = 20

func pair(x int) (int, int) {
	return x + 1, x + 2
}

func main() {
	a := 10
	{
		var a, b = pair(a)
		fmt.Println(a, b)
	}
	{
		a, b := pair(a)
		fmt.Println(a, b)
	}
	fmt.Println(a)
	if a, b := pair(a); a > 0 {
		fmt.Println(a, b)
	}
	{
		_, a := pair(a)
		fmt.Println(a)
	}
	{
		var a, b = pair(a)
		p := &a
		*p += 1
		fmt.Println(a, b)
	}
	{
		c := 10
		inc := func() { c++ }
		inc()
		{
			a, c := pair(c)
			fmt.Println(a, c)
		}
		fmt.Println(c)
	}
	{
		b := 1
		a, b := pair(a + b)
		fmt.Println(a, b)
	}
	{
		var g, h = pair(g)
		fmt.Println(g, h)
	}
	fmt.Println(g)
	{
		var a, b int = pair(a)
		fmt.Println(a, b)
	}
	{
		var a, b any = pair(a)
		fmt.Println(a, b)
	}
	m := map[int]int{10: 42}
	{
		var v, ok any = m[a]
		fmt.Println(v, ok)
	}
	var x any = 7
	{
		var v, ok any = x.(int)
		fmt.Println(v, ok)
	}
}
`,
		"11 12\n11 12\n10\n11 12\n12\n12 12\n12 13\n11\n12 13\n21 22\n20\n11 12\n11 12\n42 true\n7 true\n",
	);
});

test("a comma-ok var declaration reads the outer variable it shadows", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	a := 10
	m := map[int]int{10: 42}
	{
		var a, ok = m[a]
		fmt.Println(a, ok)
	}
	fmt.Println(a)
}
`,
		"42 true\n10\n",
	);
});

test("a multi-value interface var declaration reads the outer variable it shadows", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type I interface{ Val() int }
type S struct{ n int }

func (s S) Val() int { return s.n }

func pairS(n int) (S, S) { return S{n}, S{n + 1} }

func main() {
	a := 10
	{
		var a, b I = pairS(a)
		fmt.Println(a.Val(), b.Val())
	}
	fmt.Println(a)
}
`,
		"10 11\n10\n",
	);
});

test("blank any, simd, and shared fields format their zero values in fmt", async () => {
	await assertOutput(
		`package main

import (
	"fmt"
	"gofront/shared"
	"gofront/simd"
)

type SAny struct {
	_ any
	a int
}
type SSimd struct {
	_ simd.F32x4
	a int
}
type SShared struct {
	_ shared.Float32
	a int
}

func main() {
	fmt.Println(SAny{a: 7})
	fmt.Println(SSimd{a: 3})
	fmt.Println(SShared{a: 1})
}
`,
		"{<nil> 7}\n{[0 0 0 0] 3}\n{<nil> 1}\n",
		{ targets: ["js", "wasm"] },
	);
});

test("positional struct literals with non-adjacent blank fields evaluate side effects in source order", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct {
	_ int
	a int
	_ int
}
type G[T any] struct {
	_ T
	a T
	_ T
}

func f(n int) int {
	fmt.Print(n, " ")
	return n
}

func main() {
	s := S{f(1), f(2), f(3)}
	fmt.Println("|", s)
	g := G[int]{f(4), f(5), f(6)}
	fmt.Println("|", g)
	a := struct {
		_ int
		a int
		_ int
	}{f(7), f(8), f(9)}
	fmt.Println("|", a)
}
`,
		"1 2 3 | {0 2 0}\n4 5 6 | {0 5 0}\n7 8 9 | {0 8 0}\n",
	);
});

test("generic trailing blank fields, type-param struct literals, and mixed-type blank fields match Go", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type G1[T any] struct {
	a int
	_ T
}
type G2[T any] struct {
	_ T
	_ T
}
type S struct {
	_ int
	a int
	_ int
}
type MixB struct {
	_ int
	a int
	_ string
}

func mk[T ~struct {
	_ int
	a int
	_ int
}]() T {
	return T{1, 2, 3}
}

func f(n int) int {
	fmt.Print(n, " ")
	return n
}

func mkOrder[T ~struct {
	_ int
	a int
	_ int
}]() T {
	return T{f(1), f(2), f(3)}
}

func main() {
	fmt.Println(G1[string]{1, "hi"} == G1[string]{a: 1})
	fmt.Println(G2[string]{"a", "b"} == G2[string]{})
	fmt.Println(mk[S]() == S{9, 2, 8})
	o := mkOrder[S]()
	fmt.Println("|", o)
	mb := MixB{1, 2, "y"}
	fmt.Println(mb, mb == MixB{a: 2})
	ab := struct {
		_ int
		a int
		_ string
	}{1, 2, "y"}
	fmt.Println(ab, ab == struct {
		_ int
		a int
		_ string
	}{a: 2})
}
`,
		"true\ntrue\ntrue\n1 2 3 | {0 2 0}\n{0 2 } true\n{0 2 } true\n",
	);
});

test("named non-struct type with pointer-receiver Unwrap() []error works on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"errors"
	"fmt"
)

var ErrA = errors.New("a")

type MultiErr string

func (e *MultiErr) Error() string   { return string(*e) }
func (e *MultiErr) Unwrap() []error { return []error{ErrA} }

func main() {
	m := MultiErr("both")
	var e error = &m
	fmt.Println(e.Error(), errors.Is(e, ErrA))
}
`,
		"both true\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
