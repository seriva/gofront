// test/unit/wasm/generics.test.js
// Tests for Phase H4 Task H4.2: Generics monomorphisation in WASM and JS-strict parity.

import {
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertProgramOutput,
	compile,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	runJs,
	runWasm,
	section,
	test,
} from "../helpers.js";

section("WASM Generics — Functions & Instantiation");

test("Identity generic function with int and string", () => {
	const src = `
package main

func Identity[T any](x T) T {
	return x
}

func Main() string {
	a := Identity(42)
	b := Identity("hello")
	if a == 42 && b == "hello" {
		return "ok"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("Pair generic function with multiple type params and multi-value returns", () => {
	const src = `
package main

func Pair[T any, U any](a T, b U) (T, U) {
	return a, b
}

func Main() string {
	x, y := Pair(100, "stars")
	if x == 100 && y == "stars" {
		return "matched"
	}
	return "mismatch"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "matched");
	assertEqual(jsRes, wasmRes);
});

test("Explicit instantiation syntax Identity[int](99)", () => {
	const src = `
package main

func Identity[T any](x T) T {
	return x
}

func Main() int {
	return Identity[int](99)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 99);
	assertEqual(Number(jsRes), Number(wasmRes));
});

test("Multiple generic calls in sequence with different types", () => {
	const src = `
package main

func Wrap[T any](x T) T {
	return x
}

func Main() string {
	a := Wrap(1)
	b := Wrap("two")
	c := Wrap(true)
	if a == 1 && b == "two" && c {
		return "all_good"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "all_good");
	assertEqual(jsRes, wasmRes);
});

section("WASM Generics — Structs & Methods");

test("Generic struct composite literals and field access", () => {
	const src = `
package main

type Box[T any] struct {
	Value T
}

func Main() string {
	b1 := Box[int]{Value: 42}
	b2 := Box[string]{Value: "world"}
	if b1.Value == 42 && b2.Value == "world" {
		return "boxed"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "boxed");
	assertEqual(jsRes, wasmRes);
});

test("Generic struct with pointer receiver methods (Stack)", () => {
	const src = `
package main

type Stack[T any] struct {
	items []T
}

func (s *Stack[T]) Push(v T) {
	s.items = append(s.items, v)
}

func (s *Stack[T]) Peek() T {
	return s.items[len(s.items)-1]
}

func (s *Stack[T]) Size() int {
	return len(s.items)
}

func Main() int {
	s := Stack[int]{items: []int{}}
	s.Push(10)
	s.Push(20)
	s.Push(30)
	if s.Size() == 3 {
		return s.Peek()
	}
	return -1
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 30);
	assertEqual(Number(jsRes), Number(wasmRes));
});

test("Generic struct with value receiver method", () => {
	const src = `
package main

type Holder[T any] struct {
	Val T
}

func (h Holder[T]) Get() T {
	return h.Val
}

func Main() string {
	h := Holder[string]{Val: "gold"}
	return h.Get()
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "gold");
	assertEqual(jsRes, wasmRes);
});

test("Nested generic structs Box[Box[int]]", () => {
	const src = `
package main

type Box[T any] struct {
	Value T
}

func Main() int {
	inner := Box[int]{Value: 77}
	outer := Box[Box[int]]{Value: inner}
	return outer.Value.Value
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 77);
	assertEqual(Number(jsRes), Number(wasmRes));
});

test("Slice of generic structs", () => {
	const src = `
package main

type Pair[T any, U any] struct {
	Key   T
	Value U
}

func Main() string {
	pairs := []Pair[string, int]{
		Pair[string, int]{Key: "a", Value: 1},
		Pair[string, int]{Key: "b", Value: 2},
	}
	if len(pairs) == 2 && pairs[0].Key == "a" && pairs[1].Value == 2 {
		return "pairs_ok"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "pairs_ok");
	assertEqual(jsRes, wasmRes);
});

section("WASM Generics — Higher-Order Functions & Slices");

test("Generic Filter with closure predicate", () => {
	const src = `
package main

func Filter[T any](items []T, pred func(T) bool) []T {
	var out []T
	for _, item := range items {
		if pred(item) {
			out = append(out, item)
		}
	}
	return out
}

func Main() int {
	nums := []int{1, 2, 3, 4, 5, 6}
	evens := Filter(nums, func(n int) bool { return n%2 == 0 })
	sum := 0
	for _, n := range evens {
		sum += n
	}
	return sum
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 12);
	assertEqual(Number(jsRes), Number(wasmRes));
});

test("Generic Map transforming slice types T -> U", () => {
	const src = `
package main

func Map[T any, U any](items []T, f func(T) U) []U {
	var out []U
	for _, item := range items {
		out = append(out, f(item))
	}
	return out
}

func Main() string {
	nums := []int{1, 2, 3}
	words := Map(nums, func(n int) string {
		if n == 1 {
			return "one"
		}
		if n == 2 {
			return "two"
		}
		return "three"
	})
	res := ""
	for _, w := range words {
		res += w + ","
	}
	return res
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "one,two,three,");
	assertEqual(jsRes, wasmRes);
});

test("Generic Reduce accumulator", () => {
	const src = `
package main

func Reduce[T any, U any](items []T, init U, f func(U, T) U) U {
	acc := init
	for _, item := range items {
		acc = f(acc, item)
	}
	return acc
}

func Main() int {
	items := []int{1, 2, 3, 4}
	return Reduce(items, 10, func(acc int, n int) int { return acc + n })
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 20);
	assertEqual(Number(jsRes), Number(wasmRes));
});

test("Generic function returning slice Repeat[T]", () => {
	const src = `
package main

func Repeat[T any](x T, n int) []T {
	var out []T
	for i := 0; i < n; i++ {
		out = append(out, x)
	}
	return out
}

func Main() int {
	strs := Repeat("go", 5)
	return len(strs)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 5);
	assertEqual(Number(jsRes), Number(wasmRes));
});

test("Generic function passed as closure value to another function", () => {
	const src = `
package main

func Identity[T any](x T) T {
	return x
}

func Apply(f func(int) int, x int) int {
	return f(x)
}

func Main() int {
	return Apply(Identity[int], 99)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 99);
	assertEqual(Number(jsRes), Number(wasmRes));
});

section("WASM Generics — Constraints & Type Assertions");

test("Comparable constraint Equal[T comparable]", () => {
	const src = `
package main

func Equal[T comparable](a T, b T) bool {
	return a == b
}

func Main() string {
	b1 := Equal(1, 1)
	b2 := Equal(1, 2)
	b3 := Equal("hello", "hello")
	b4 := Equal("hello", "world")
	if b1 && !b2 && b3 && !b4 {
		return "comparable_ok"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "comparable_ok");
	assertEqual(jsRes, wasmRes);
});

test("Interface constraint Show[T Stringer]", () => {
	const src = `
package main

type Stringer interface {
	String() string
}

type Name struct {
	first string
}

func (n Name) String() string {
	return n.first
}

func Show[T Stringer](x T) string {
	return x.String()
}

func Main() string {
	return Show(Name{first: "Alice"})
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "Alice");
	assertEqual(jsRes, wasmRes);
});

test("Union constraint Add[T Addable] with ~int | ~string", () => {
	const src = `
package main

type Addable interface {
	~int | ~string
}

func Add[T Addable](a T, b T) T {
	return a + b
}

func Main() string {
	n := Add(10, 20)
	s := Add("foo", "bar")
	if n == 30 && s == "foobar" {
		return "union_ok"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "union_ok");
	assertEqual(jsRes, wasmRes);
});

test("Type assertion on generic struct boxed in any (hybrid parity)", () => {
	const src = `
package main

type Box[T any] struct {
	Value T
}

func Main() string {
	var a any = Box[int]{Value: 42}
	b, ok := a.(Box[int])
	_, notOk := a.(int)
	if ok && !notOk && b.Value == 42 {
		return "assert_ok"
	}
	return "fail"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "assert_ok");
	assertEqual(jsRes, wasmRes);
});

test("WASM strict distinction between Box[int] and Box[string] in assertions and type switches", () => {
	const src = `
package main

type Box[T any] struct {
	Value T
}

func Inspect(x any) string {
	switch v := x.(type) {
	case Box[int]:
		if v.Value == 10 {
			return "box_int"
		}
		return "box_int_other"
	case Box[string]:
		return "box_string:" + v.Value
	default:
		return "unknown"
	}
}

func Main() string {
	var a any = Box[int]{Value: 42}
	_, okInt := a.(Box[int])
	_, okStr := a.(Box[string])
	s1 := Inspect(Box[int]{Value: 10})
	s2 := Inspect(Box[string]{Value: "hi"})
	s3 := Inspect(123)
	if okInt && !okStr && s1 == "box_int" && s2 == "box_string:hi" && s3 == "unknown" {
		return "wasm_monomorph_strict"
	}
	return "fail"
}
`;
	const { wasm, stringTable } = compileWasm(src);
	const { exports } = runWasm(wasm, { stringTable });
	const res = exports.Main();
	assertEqual(res, "wasm_monomorph_strict");
});

// ── Task 0.3 — Generic Named Func Types ───────────────────────

section("WASM Generics — Generic Named Func Types (Task 0.3)");

test("function returning Seq[int] ranged over in a parity test", () => {
	const src = `
package main

type Seq[V any] func(yield func(V) bool)

func Count() Seq[int] {
	return func(yield func(int) bool) {
		if !yield(10) { return }
		if !yield(20) { return }
		if !yield(30) { return }
	}
}

func Main() int {
	sum := 0
	for v := range Count() {
		sum += v
	}
	return sum
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 60n);
	assertEqual(Number(jsRes), 60);
});

test("generic Map[A, B any](s Seq[A], f func(A) B) Seq[B]", () => {
	const src = `
package main

type Seq[V any] func(yield func(V) bool)

func FromSlice[T any](xs []T) Seq[T] {
	return func(yield func(T) bool) {
		for _, x := range xs {
			if !yield(x) { return }
		}
	}
}

func Map[A, B any](s Seq[A], f func(A) B) Seq[B] {
	return func(yield func(B) bool) {
		for a := range s {
			if !yield(f(a)) { return }
		}
	}
}

func Main() int {
	xs := []int{1, 2, 3}
	double := func(x int) int { return x * 2 }
	sum := 0
	for v := range Map(FromSlice(xs), double) {
		sum += v
	}
	return sum
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 12n);
	assertEqual(Number(jsRes), 12);
});

section("WASM Generics — Generic Calls Inside Generic Bodies");

test("generic function calling another generic with its type parameter", () => {
	const src = `
package main

type Number interface { ~int | ~float64 }

func less[T Number](a, b T) bool { return a < b }

func Max[T Number](a, b T) T {
	if less(a, b) {
		return b
	}
	return a
}

func Main() float64 {
	return float64(Max(3, 7)) + Max(2.5, 1.5)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 9.5);
	assertEqual(jsRes, wasmRes);
});

test("linked wasm program with generics and a cross-package call", async () => {
	const res = await compileHybridProject({
		"util/util.go": `//gofront:target both
package util

func Two() int { return 2 }

func Id[T any](x T) T { return x }
`,
		"lib/lib.go": `//gofront:target wasm
package lib

import "../util"

func Run() int { return util.Two() + util.Id(40) }
`,
		"main.go": `package main

import "./lib"

func main() { println(lib.Run()) }
`,
	});
	assertEqual(res.lines.join("\n"), "42");
});

test("a recursive generic struct in a both package links into wasm and js", async () => {
	const res = await compileHybridProject({
		"util/util.go": `//gofront:target both
package util

type List[T any] struct {
	V    T
	Next *List[T]
}

func (l *List[T]) Len() int {
	if l.Next == nil {
		return 1
	}
	return 1 + l.Next.Len()
}

func Three() int {
	l := &List[int]{V: 1, Next: &List[int]{V: 2, Next: &List[int]{V: 3}}}
	return l.Len()
}
`,
		"lib/lib.go": `//gofront:target wasm
package lib

import "../util"

func Run() int { return util.Three() * 10 }
`,
		"main.go": `package main

import (
	"./lib"
	"./util"
)

func main() { println(lib.Run() + util.Three()) }
`,
	});
	assertEqual(res.lines.join("\n"), "33");
});

section("Generic zero values and type-parameter operators (Task 0.18)");

// Builds \`lib\` once as \`both\` (JS code path) and once as \`wasm\`, prints
// \`lib.Run()\` from a JS root and throws when the two backends disagree.
async function libParity(libBody) {
	const run = async (target) => {
		const res = await compileHybridProject({
			"lib/lib.go": `//gofront:target ${target}\npackage lib\n\n${libBody}`,
			"main.go": `package main\n\nimport "./lib"\n\nfunc main() { println(lib.Run()) }\n`,
		});
		return res.lines.join("\n");
	};
	const js = await run("both");
	const wasm = await run("wasm");
	if (js !== wasm)
		throw new Error(
			`Output mismatch:\n  JS:   ${JSON.stringify(js)}\n  WASM: ${JSON.stringify(wasm)}`,
		);
	return js;
}

test('cmp.Or("", "x") and cmp.Or(0, 3) skip zero values', async () => {
	const out = await libParity(`import (
	"cmp"
	"fmt"
)

func Run() string {
	return fmt.Sprintf("%s|%d|%q|%d", cmp.Or("", "x"), cmp.Or(0, 3), cmp.Or("", ""), cmp.Or(0, 0))
}
`);
	assertEqual(out, 'x|3|""|0');
});

const STACK = `
type Stack[T any] struct {
	items []T
}

func (s *Stack[T]) Push(v T) { s.items = append(s.items, v) }

func (s *Stack[T]) Pop() (T, bool) {
	var zero T
	if len(s.items) == 0 {
		return zero, false
	}
	v := s.items[len(s.items)-1]
	s.items = s.items[:len(s.items)-1]
	return v, true
}
`;

test("Stack[int].Pop on an empty stack returns 0", () => {
	const src = `
package main
${STACK}
func Main() int {
	s := &Stack[int]{}
	s.Push(4)
	a, _ := s.Pop()
	b, ok := s.Pop()
	var t Stack[string]
	c, _ := t.Pop()
	if ok || c != "" {
		return -1
	}
	return a*10 + b
}
`;
	const { wasmRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), 40);
});

test("Stack[int].Pop through an interface returns 0", () => {
	const src = `
package main

import "fmt"
${STACK}

type IntPopper interface {
	Pop() (int, bool)
}

func Main() {
	var p IntPopper = &Stack[int]{}
	v, ok := p.Pop()
	fmt.Println(v, ok)
}
`;
	const { output } = compileHybrid(src).run("Main");
	assertEqual(output, "0 false");
});

test("Abs[T Number](x T) T using -x", () => {
	const src = `
package main

import "fmt"

type Number interface {
	~int | ~int64 | ~float64
}

func Abs[T Number](x T) T {
	if x < 0 {
		return -x
	}
	return +x
}

func Main() {
	fmt.Println(Abs(-3), Abs(2), Abs(int64(-5)), Abs(-1.5))
}
`;
	const { output } = compileHybrid(src).run("Main");
	assertEqual(output, "3 2 5 1.5");
});

test("^x on an integer type parameter", () => {
	const src = `
package main

type Signed interface {
	~int | ~int32
}

func Flip[T Signed](x T) T { return ^x }

func Main() int {
	return Flip(5) + int(Flip(int32(-1)))
}
`;
	const { wasmRes } = compileHybrid(src).run("Main");
	assertEqual(Number(wasmRes), -6);
});

test("[2]T zero value in a generic body", () => {
	const src = `
package main

import "fmt"

type Point struct {
	X, Y int
}

func Pair[T any]() [2]T {
	var a [2]T
	return a
}

func Main() {
	p := Pair[Point]()
	p[0].X = 5
	fmt.Println(p[0].X, p[1].X, Pair[bool]()[0], Pair[float64]()[1])
}
`;
	const { output } = compileHybrid(src).run("Main");
	assertEqual(output, "5 0 false 0");
});

// JS only: WASM monomorphisation does not substitute T in \`new(T)\` and drops
// named results when it copies a generic body (both fail to compile there).
test("*new(T), named results and recovered results are zero in JS", () => {
	const { js, errors } = compile(
		`
package main

import "fmt"

type Point struct {
	X, Y int
}

func NewZero[T any]() T { return *new(T) }

func Named[T any]() (r T, ok bool) { return }

func Recovered[T any]() T {
	defer func() { recover() }()
	panic("boom")
}

func main() {
	a, _ := Named[float64]()
	b, ok := Named[Point]()
	fmt.Println(NewZero[int](), NewZero[string]() == "", NewZero[Point]().X, a, b.X, ok, Recovered[int](), Recovered[bool]())
}
`,
		{ strict: true },
	);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0 true 0 0 0 false 0 false");
});

test("generic body forwards its type parameter's zero value", () => {
	const src = `
package main

import "fmt"

func Zero[T any]() T {
	var z T
	return z
}

func Wrap[T any]() T { return Zero[T]() }

func Apply(f func() int) int { return f() }

func Main() {
	fmt.Println(Wrap[int](), Apply(Zero[int]), len(Wrap[string]()), Wrap[bool]())
}
`;
	const { output } = compileHybrid(src).run("Main");
	assertEqual(output, "0 0 0 false");
});

test("generic struct fields of type T start at T's zero value", () => {
	const src = `
package main

import "fmt"

type Box[T any] struct {
	V T
	N int
}

func (b Box[T]) Get() T { return b.V }

func Main() {
	var a Box[int]
	b := Box[int]{N: 2}
	c := &Box[string]{}
	fmt.Println(a.V, b.Get(), b.N, c.Get() == "", len(c.V))
}
`;
	const { output } = compileHybrid(src).run("Main");
	assertEqual(output, "0 0 2 true 0");
});

test("unary - on a non-numeric type parameter is rejected", () => {
	const { errors } = compile(`
package main

func Neg[T ~string](x T) T { return -x }
`);
	assertErrorContains(
		errors,
		"operator - not defined on x (variable of type T constrained by ~string)",
	);
});

test("unary ^ on a float type parameter is rejected", () => {
	const { errors } = compile(`
package main

type Float interface {
	~float32 | ~float64
}

func Flip[T Float](x T) T { return ^x }
`);
	assertErrorContains(
		errors,
		"operator ^ not defined on x (variable of type T constrained by Float)",
	);
});

test("unary ^, - and + on a type parameter whose constraint embeds a type set", () => {
	const src = `
package main

import "fmt"

type Integer interface{ ~int | ~int64 }

type Num2 interface{ Integer }

type Num3 interface {
	Integer
	String() string
}

type MyInt int

func (m MyInt) String() string { return "m" }

func B[T Num2](x T) T { return ^x }

func E[T Num3](x T) T { return ^x }

func G[T interface{ Integer }](x T) T { return ^x }

func N[T Num2](x T) T { return -x }

func P[T Num2](x T) T { return +x }

func Main() {
	fmt.Println(B(2), int(E(MyInt(3))), G(int64(4)), N(7), P(8))
}
`;
	const { output } = compileHybrid(src).run("Main");
	assertEqual(output, "-3 -4 -5 -7 8");
});

test("unary operators on type parameters reject constraints outside their type set", () => {
	const cases = [
		[
			"func F[T ~int | ~string](x T) T { return -x }",
			"operator - not defined on x (variable of type T constrained by ~int | ~string)",
		],
		[
			"func F[T ~float64 | ~int](x T) T { return ^x }",
			"operator ^ not defined on x (variable of type T constrained by ~float64 | ~int)",
		],
		[
			"func F[T any](x T) T { return +x }",
			"operator + not defined on x (variable of type T constrained by any)",
		],
		[
			"func F[T comparable](x T) T { return ^x }",
			"operator ^ not defined on x (variable of type T constrained by comparable)",
		],
		[
			"type Mixed interface{ ~int | ~string }\ntype Wrap interface{ Mixed }\nfunc F[T Wrap](x T) T { return -x }",
			"operator - not defined on x (variable of type T constrained by Wrap)",
		],
	];
	for (const [decl, msg] of cases) {
		const { errors } = compile(`package main\n\n${decl}\n`);
		assertErrorContains(errors, msg);
	}
});

// JS only: WASM does not support partial explicit instantiation (pre-existing).
test("partial explicit instantiation infers the remaining type arguments in JS", () => {
	const { js, errors } = compile(
		`
package main

import "fmt"

func Two[A, B any](b B) (A, B) {
	var a A
	var bb B
	return a, bb
}

func Conv[U, T any](x T) U {
	var u U
	return u
}

func main() {
	a, b := Two[int](true)
	fmt.Println(a, b)
	fmt.Println(Conv[int]("a"), Conv[string](1) == "")
}
`,
		{ strict: true },
	);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0 false\n0 true");
});

section("Recursive generic types (Task 0.31)");

function genericParity(name, src, expected) {
	test(name, () => {
		const res = compileHybrid(src).run("Main");
		assertEqual(res.jsRes, expected);
		assertEqual(Number(res.wasmRes), expected);
	});
}

genericParity(
	"a generic list refers to its own instantiation (P10)",
	`package main

type List[T any] struct {
	V    T
	Next *List[T]
}

func (l *List[T]) Len() int {
	if l.Next == nil {
		return 1
	}
	return 1 + l.Next.Len()
}

func Main() int {
	l := &List[int]{V: 1, Next: &List[int]{V: 2, Next: &List[int]{V: 3}}}
	return l.Next.V*10 + l.Len()
}
`,
	23,
);

genericParity(
	"a generic tree holds a slice of its own instantiation",
	`package main

type Tree[T any] struct {
	V        T
	Children []Tree[T]
}

func count[T any](t Tree[T]) int {
	n := 1
	for _, c := range t.Children {
		n += count(c)
	}
	return n
}

func Main() int {
	t := Tree[string]{V: "a", Children: []Tree[string]{{V: "bb"}, {V: "ccc", Children: []Tree[string]{{V: "d"}}}}}
	return count(t)*10 + len(t.Children[1].V)
}
`,
	43,
);

genericParity(
	"mutually recursive generic types A[T] and B[T]",
	`package main

type A[T any] struct {
	V T
	B *B[T]
}

type B[T any] struct {
	W T
	A *A[T]
}

func Main() int {
	a := &A[int]{V: 1}
	b := &B[int]{W: 5, A: a}
	a.B = b
	return a.B.A.B.W*10 + a.V
}
`,
	51,
);

test("Conversion to a type parameter (JS and WASM parity for in-range values)", () => {
	const src = `
package main

type num interface {
	~int | ~int8 | ~uint16 | ~int64 | ~uint64 | ~float64
}

func conv[T num](n uint64) T {
	return T(n)
}

func Main() int {
	return int(conv[int](7)) + int(conv[int8](100)) + int(conv[uint16](60000)) + int(conv[int64](1<<40)/1099511627776) + int(conv[float64](3))
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 60111);
	assertEqual(jsRes, wasmRes);
});

test("Conversion to a type parameter rejects a non-numeric operand", () => {
	const { errors } = compile(`package main

type num interface{ ~int | ~int64 }

func conv[T num](s string) T {
	return T(s)
}

func main() {}`);
	assertErrorContains(
		errors,
		"cannot convert s (variable of type string) to type T",
	);
});

section("Generics — nested instances and named results");

test("nested generic instances through slices.Values and named results in generic methods", async () => {
	await assertProgramOutput(
		`package main

import (
	"fmt"
	"slices"
)

type Box[T any] struct{ V T }

type Pointer[T any] struct{ p *T }

func (x *Pointer[T]) Swap(nv *T) (old *T) {
	old = x.p
	x.p = nv
	return
}

type Pair[K comparable, V any] struct {
	Key K
	Val V
}

func Both[T any](a, b T) (first, second T) {
	first, second = b, a
	return
}

func main() {
	bs := []Box[Box[int]]{{Box[int]{1}}, {Box[int]{2}}}
	t := 0
	for v := range slices.Values(bs) {
		t += v.V.V
	}
	fmt.Println(t)
	var pp Pointer[int]
	a, b := 1, 2
	pp.p = &a
	old := pp.Swap(&b)
	fmt.Println(*old, *pp.p)
	ps := []Pair[string, Box[int]]{{"a", Box[int]{5}}}
	for _, p := range slices.All(ps) {
		fmt.Println(p.Key, p.Val.V)
	}
	x, y := Both("a", "b")
	fmt.Println(x, y)
}
`,
		`3
1 2
a 5
b a
`,
	);
});

section("WASM Generics — named slice and map type arguments");

test("append of S, a method on a returned S and make(S) match Go", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type IDs []int

func (s IDs) Sum() int {
	t := 0
	for _, v := range s {
		t += v
	}
	return t
}

func Id[S ~[]E, E any](s S) S { return append(s, s...) }
func Tail[S ~[]E, E any](s S) S { return s[1:] }
func Mk[S ~[]E, E any](n int) S { return make(S, n) }
func Lit[S ~[]E, E any](a, b E) S { return S{a, b} }
func First[S ~[]E, E any](s S) E { return s[0] }

func main() {
	fmt.Println(Id[IDs, int](IDs{1, 2}).Sum())
	fmt.Println(Tail[IDs, int](IDs{1, 2, 3}).Sum())
	fmt.Println(len(Mk[IDs, int](3)))
	fmt.Println(Lit[IDs, int](3, 4).Sum())
	fmt.Println(First(IDs{7, 8}), First([]string{"a"}))
}
`,
		"6\n5\n3\n7\n7 a\n",
	);
});

test("M ~map[K]V over a named map type matches Go", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Set map[string]bool

func Clone[M ~map[K]V, K comparable, V any](m M) M {
	out := make(M, len(m))
	for k, v := range m {
		out[k] = v
	}
	return out
}
func Has[M ~map[K]V, K comparable, V any](m M, k K) bool {
	_, ok := m[k]
	return ok
}
func Count[M ~map[K]V, K comparable, V any](m M) int {
	n := 0
	for range m {
		n++
	}
	return n
}

func main() {
	s := Set{"a": true, "b": true}
	c := Clone(s)
	c["z"] = true
	fmt.Println(len(s), len(c), Has(c, "z"), Has(s, "z"), Count(c))
}
`,
		"2 3 true false 3\n",
	);
});

section("WASM generics — core-typed type arguments");

test("a call inside a generic function passes its own S ~[]E on", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Ordered interface{ ~int | ~string }

func Sort[S ~[]E, E Ordered](x S) {
	for i := 1; i < len(x); i++ {
		for j := i; j > 0 && x[j] < x[j-1]; j-- {
			x[j], x[j-1] = x[j-1], x[j]
		}
	}
}

func Sorted[E Ordered](a []E) []E {
	s := append([]E(nil), a...)
	Sort(s)
	return s
}

func main() {
	fmt.Println(Sorted([]int{3, 1, 2}), Sorted([]string{"b", "a"}))
}
`,
		"[1 2 3] [a b]\n",
	);
});

test("a partial instantiation F[S](nil, n) infers E from S", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func Grow[S ~[]E, E any](s S, n int) S {
	if n > 0 {
		s = append(s[:cap(s)], make([]E, n)...)[:len(s)]
	}
	return s
}

func Concat[S ~[]E, E any](parts ...S) S {
	size := 0
	for _, p := range parts {
		size += len(p)
	}
	out := Grow[S](nil, size)
	for _, p := range parts {
		out = append(out, p...)
	}
	return out
}

func main() {
	fmt.Println(Concat([]int{1}, nil, []int{2, 3}), len(Concat([]string{"a"})))
}
`,
		"[1 2 3] 1\n",
	);
});

test("an array element type is a type argument", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func Has[S ~[]E, E comparable](s S, v E) bool {
	for _, x := range s {
		if x == v {
			return true
		}
	}
	return false
}

func Id[T any](x T) T { return x }

func main() {
	fmt.Println(Has([][2]int{{1, 2}}, [2]int{1, 2}), Id([][2]int{{3, 4}}))
}
`,
		"true [[3 4]]\n",
	);
});

section("%T of generic instances");

test("%T spells a generic instance with its type arguments", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Foo struct{ a int }
type Box[T any] struct{ v T }
type Pair[K comparable, V any] struct {
	k K
	v V
}

func main() {
	fmt.Printf("%T\\n", Box[int]{})
	fmt.Printf("%T\\n", Pair[string, int]{})
	fmt.Printf("%T\\n", &Box[string]{})
	fmt.Printf("%T\\n", []Box[int]{})
	fmt.Printf("%T\\n", Box[Foo]{})
	fmt.Printf("%T\\n", Box[*Foo]{})
	fmt.Printf("%T\\n", Box[Pair[string, []int]]{})
	fmt.Printf("%T\\n", Pair[Foo, map[string]Foo]{})
	fmt.Printf("%v\\n", Box[Foo]{})
}
`,
		"main.Box[int]\nmain.Pair[string,int]\n*main.Box[string]\n[]main.Box[int]\nmain.Box[main.Foo]\nmain.Box[*main.Foo]\nmain.Box[main.Pair[string,[]int]]\nmain.Pair[main.Foo,map[string]main.Foo]\n{{0}}\n",
	);
});

section("Anonymous struct and interface type arguments");

test("an anonymous struct type argument keeps its fields", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func id[T any](v T) T { return v }

func main() {
	st := struct{ A [2]int }{}
	a := id(st)
	a.A[0] = 1
	fmt.Println(st.A[0], a.A[0])
	fmt.Println(id[struct{ N int }](struct{ N int }{4}).N)
}
`,
		"0 1\n4\n",
	);
});

test("different anonymous struct arguments give different instances", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func id[T any](v T) T { return v }

func main() {
	fmt.Println(id(struct{ X int }{1}).X, id(struct{ S string }{"s"}).S)
}
`,
		"1 s\n",
	);
});

test("func types over anonymous structs give distinct instances and %T names", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Box[T any] struct{ f T }

func main() {
	a := Box[func(struct{ X int }) int]{func(s struct{ X int }) int { return s.X }}
	b := Box[func(struct{ S string }) string]{func(s struct{ S string }) string { return s.S }}
	fmt.Println(a.f(struct{ X int }{1}), b.f(struct{ S string }{"hi"}))
	fmt.Printf("%T\\n%T\\n", a, b)
}
`,
		"1 hi\nmain.Box[func(struct { X int }) int]\nmain.Box[func(struct { S string }) string]\n",
	);
});

test("%T of an anonymous struct argument with several and embedded fields", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P struct{ N int }
type Box[T any] struct{ v T }

func main() {
	fmt.Printf("%T\\n", Box[struct{ X int; Y int; S string }]{})
	fmt.Printf("%T\\n", Box[struct{ P; M int }]{})
	fmt.Printf("%T\\n", Box[struct{}]{})
}
`,
		"main.Box[struct { X int; Y int; S string }]\nmain.Box[struct { main.P; M int }]\nmain.Box[struct {}]\n",
	);
});

test("a type parameter shadowing a struct name takes an anonymous struct argument", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ X int }

func f[S any](v S) *S { return new(S) }

func main() {
	fmt.Println(f[struct{ X int }](struct{ X int }{}).X)
}
`,
		"0\n",
	);
});

test("anonymous interface type arguments give distinct instances", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type A struct{}

func (A) M() int { return 1 }

type B struct{}

func (B) K() int { return 2 }

func id[T any](v T) T { return v }

func main() {
	x := id[interface{ M() int }](A{})
	y := id[interface{ K() int }](B{})
	fmt.Println(x.M(), y.K())
}
`,
		"1 2\n",
	);
});

section("Generic rewrites keep static types");

test("an anonymous struct built from a type parameter keeps its fields in a nested generic call", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func inner[T any](v T) T { return v }

func outer[T any](x T) T { return inner(struct{ A T }{A: x}).A }

func main() {
	fmt.Println(outer(3))
	fmt.Println(outer("s"))
}
`,
		"3\ns\n",
	);
});

test("a pointer conversion of a type parameter compiles", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Proxy struct{ N int }

func f[T comparable](x T) int {
	p := (*T)(nil)
	if p == nil {
		return 0
	}
	return 1
}

func g[T any](x T) int {
	p := (*T)(&x)
	if p != nil {
		return 1
	}
	return 0
}

func h[T any](x T) int {
	p := (**T)(nil)
	if p == nil {
		return 0
	}
	return 1
}

func main() {
	fmt.Println(f(3))
	fmt.Println(f(Proxy{1}))
	fmt.Println(g(3))
	fmt.Println(h(3))
}
`,
		"0\n0\n1\n0\n",
	);
});

section("Monomorphisation scopes");

test("a user func named append does not leak into stdlib generics (F6.1)", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"slices"
)

func append(x int) int { return x + 1 }

func main() {
	s := []int{3, 1}
	slices.Sort(s)
	fmt.Println(append(1), s)
}
`,
		"2 [1 3]\n",
	);
});

test("a type named like an unrelated declaration stays shared with stdlib generics", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"slices"
)

type Ordered int
type byte struct{ X int }

func main() {
	s := []int{3, 1}
	slices.Sort(s)
	fmt.Println(Ordered(1), s)
}
`,
		"1 [1 3]\n",
	);
});

test("main shadowing append does not change a linked package's generic (F6.1)", async () => {
	const res = await compileHybridProject({
		"util/util.go": `//gofront:target wasm
package util

func Grow[T any](s []T, v T) []T { return append(s, v) }

func Plain(s []int) []int { return append(s, 9) }
`,
		"main.go": `//gofront:target wasm
package main

import "./util"

func append(x int) int { return x + 1 }

func main() {
	println(len(util.Grow([]int{1}, 2)), append(1), len(util.Plain(nil)))
}
`,
	});
	assertEqual(res.lines.join("\n"), "2 2 1");
});

test("a linked package's generic calls the builtin when a sibling package shadows it (F6.2)", async () => {
	const res = await compileHybridProject({
		"util/util.go": `//gofront:target wasm
package util

func Grow[T any](s []T, v T) []T { return append(s, v) }
`,
		"lib/lib.go": `//gofront:target wasm
package lib

import "../util"

var append = 42

func Run() int { return len(util.Grow([]int{1}, 2)) + append }
`,
		"main.go": `//gofront:target wasm
package main

import (
	"./lib"
	"./util"
)

func main() { println(lib.Run(), len(util.Grow([]int{1}, 2))) }
`,
	});
	assertEqual(res.lines.join("\n"), "44 2");
});

const PKG_SHADOWS = [
	["func append(x int) int { return x + 1 }", "append(1)", "2"],
	["func new(x int) int { return x + 1 }", "new(1)", "2"],
	["func copy(x int) int { return x + 1 }", "copy(1)", "2"],
	["func make(x int) int { return x + 1 }", "make(1)", "2"],
	["func cap(x int) int { return x + 1 }", "cap(1)", "2"],
	["func panic(x int) int { return x + 1 }", "panic(1)", "2"],
	["func min(x int) int { return x + 1 }", "min(1)", "2"],
	["func max(x int) int { return x + 1 }", "max(1)", "2"],
	["var append = 42", "append", "42"],
	["const copy = 42", "copy", "42"],
	["var panic = 42", "panic", "42"],
	["const min = 42", "min", "42"],
];

for (const [decl, use, want] of PKG_SHADOWS) {
	test(`main \`${decl}\` beside a linked package calling the builtins`, async () => {
		const res = await compileHybridProject({
			"util/util.go": `//gofront:target wasm
package util

func Grow[T any](s []T, v T) []T {
	t := make([]T, len(s), cap(s)+1)
	copy(t, s)
	return append(t, v)
}

func Plain(a, b int) int { return min(a, b) + max(a, b) }

func Fresh() int { p := new(int); *p = 5; return *p }

func Check(ok bool) {
	if !ok {
		panic("bad")
	}
}
`,
			"main.go": `//gofront:target wasm
package main

import "./util"

${decl}

func main() {
	println(len(util.Grow([]int{1}, 2)), util.Plain(1, 2), util.Fresh(), ${use})
}
`,
		});
		assertEqual(res.lines.join("\n"), `2 3 5 ${want}`);
	});
}

for (const name of [
	"append",
	"new",
	"copy",
	"make",
	"cap",
	"panic",
	"min",
	"max",
]) {
	test(`main \`type ${name} int\` does not shadow the builtin in a linked package`, async () => {
		const res = await compileHybridProject({
			"util/util.go": `//gofront:target wasm
package util

func Grow[T any](s []T, v T) []T {
	t := make([]T, len(s), cap(s)+1)
	copy(t, s)
	return append(t, v)
}

func Plain(a, b int) int { return min(a, b) + max(a, b) }

func Fresh() int { p := new(int); *p = 5; return *p }

func Check(ok bool) {
	if !ok {
		panic("bad")
	}
}
`,
			"main.go": `//gofront:target wasm
package main

import "./util"

type ${name} int

func main() {
	var x ${name} = 7
	util.Check(true)
	println(len(util.Grow([]int{1}, 2)), util.Plain(1, 2), util.Fresh(), int(x))
}
`,
		});
		assertEqual(res.lines.join("\n"), "2 3 5 7");
	});
}

const SHADOWS = [
	["func append(x int) int { return x + 1 }", "append(1)", "2"],
	["func new(x int) int { return x + 1 }", "new(1)", "2"],
	["func copy(x int) int { return x + 1 }", "copy(1)", "2"],
	["func make(x int) int { return x + 1 }", "make(1)", "2"],
	["func cap(x int) int { return x + 1 }", "cap(1)", "2"],
	["func panic(x int) int { return x + 1 }", "panic(1)", "2"],
	["func min(x int) int { return x + 1 }", "min(1)", "2"],
	["func max(x int) int { return x + 1 }", "max(1)", "2"],
	["var append = 42", "append", "42"],
	["var new = 42", "new", "42"],
	["const copy = 42", "copy", "42"],
	["const make = 42", "make", "42"],
	["const cap = 42", "cap", "42"],
	["var panic = 42", "panic", "42"],
	["var min = 42", "min", "42"],
	["const max = 42", "max", "42"],
];

for (const [decl, use, want] of SHADOWS) {
	test(`user \`${decl}\` beside slices.Sort and maps.Keys`, async () => {
		await assertAllTargetsOutput(
			`package main

import (
	"fmt"
	"maps"
	"slices"
)

${decl}

func main() {
	s := []int{3, 1}
	slices.Sort(s)
	ks := slices.Sorted(maps.Keys(map[string]int{"b": 1, "a": 2}))
	fmt.Println(${use}, s, ks)
}
`,
			`${want} [1 3] [a b]\n`,
		);
	});
}

section("Generics — local types in generic bodies");

test("a local struct type per instantiation of a generic function", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g[T any](v T) {
	type Q struct{ X T }
	fmt.Println(Q{v}.X)
}

func main() {
	g(5)
	g("hi")
}
`,
		"5\nhi\n",
	);
});

test("local slice, alias and generic-instance types per instantiation", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T2[A any] struct{ V A }

func g[T any](v T) {
	type S []T
	type A = T
	type Q T2[T]
	s := S{v, v}
	var a A = v
	q := Q{V: v}
	fmt.Println(len(s), s[1], a, q.V)
}

func main() {
	g(5)
	g(1.5)
	g("x")
}
`,
		"2 5 5 5\n2 1.5 1.5 1.5\n2 x x x\n",
	);
});

test("a local type inside a closure of a generic function", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g[T any](v T) func() {
	return func() {
		type Q struct{ X T }
		fmt.Println(Q{v}.X)
	}
}

func main() {
	g(5)()
	g("hi")()
	g(1.5)()
}
`,
		"5\nhi\n1.5\n",
	);
});

test("a local type inside a generic method", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Box[T any] struct{ V T }

func (b Box[T]) Show() {
	type Q struct{ X T }
	fmt.Println(Q{b.V}.X)
}

func main() {
	Box[int]{7}.Show()
	Box[string]{"s"}.Show()
}
`,
		"7\ns\n",
	);
});

test("local types stay correct with one instantiation, no type parameter, or one per function", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g[T any](v T) {
	type Q struct{ X T }
	fmt.Println(Q{v}.X)
}

func k[T any](v T) {
	type Q struct{ X int }
	fmt.Println(Q{3}.X, v)
}

func h[T any](v T) {
	type Q struct{ Y T }
	fmt.Println(Q{v}.Y)
}

func main() {
	g(5)
	k(1)
	k("a")
	h("hi")
}
`,
		"5\n3 1\n3 a\nhi\n",
	);
});

test("a local type that shares its name with a package type and another function's local", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Q struct{ Z bool }

func g[T any](v T) {
	type Q struct{ X T }
	fmt.Println(Q{v}.X)
}

func h() {
	type Q struct{ X int }
	fmt.Println(Q{1}.X)
}

func main() {
	g(5)
	g("hi")
	h()
	fmt.Println(Q{true}.Z)
}
`,
		"5\nhi\n1\ntrue\n",
	);
});

test("a local type built from a per-instantiation local type is renamed with it", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g[T any](v T) {
	type A struct{ X T }
	type B struct{ In A }
	fmt.Println(B{A{v}}.In.X)
}

func main() {
	g(5)
	g("hi")
}
`,
		"5\nhi\n",
	);
});

test("a per-instantiation local type does not take the name of a package func", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func Q__L1() int { return 42 }

func g[T any](v T) {
	type Q struct{ X T }
	fmt.Println(Q{v}.X, Q__L1())
}

func main() {
	g(5)
	g("hi")
}
`,
		"5 42\nhi 42\n",
	);
});

test("a per-instantiation local type does not take the name of a package var", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

var Q__L1 = 42

func g[T any](v T) {
	type Q struct{ X T }
	fmt.Println(Q{v}.X, Q__L1)
}

func main() {
	g(5)
	g("hi")
}
`,
		"5 42\nhi 42\n",
	);
});

test("a per-instantiation local type does not take the name of a local variable", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func g[T any](v T) {
	type Q struct{ X T }
	Q__L1 := 42
	fmt.Println(Q{v}.X, Q__L1)
}

func main() {
	g(5)
	g("hi")
}
`,
		"5 42\nhi 42\n",
	);
});

test("an interface method named like a per-instantiation type keeps an independent local type shared", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type impl struct{}

func (impl) A() int { return 9 }

func g[T any](v T) any {
	type A struct{ X T }
	_ = A{v}
	type B struct{ X interface{ A() int }; N int }
	return B{impl{}, 3}
}

func main() {
	fmt.Printf("%v %T\\n", g(1), g("x"))
}
`,
		"{{} 3} main.B\n",
	);
});

test("a func parameter named like a per-instantiation type keeps an independent local type shared", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func g[T any](v T) any {
	type A struct{ X T }
	_ = A{v}
	type Map struct{ N int; F func(A int) }
	return Map{3, nil}
}

func main() {
	fmt.Printf("%v %T\\n", g(1), g("x"))
}
`,
		"{3 <nil>} main.Map\n",
	);
});

test("shadowed type parameter in T(x) call is not substituted (F122)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type N interface{ ~int }
type S int

func f[T N](x T) int {
	res := int(x)
	{
		T := func(v int) int { return v + 10 }
		res += T(5)
	}
	return res
}

func main() {
	fmt.Println(f(S(1)))
}
`,
		"16\n",
	);
});

test("shadowed type parameter in (*T)(x) call is not substituted (S-wb2)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func f[T any](t T) int {
	{
		T := new(func(int) int)
		*T = func(x int) int { return x + 1 }
		return (*T)(5)
	}
}

func main() {
	fmt.Println(f(1))
}
`,
		"6\n",
	);
});

test("shadowed type parameter controls: local types and value shadows in generic body", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func f1[T any](t T) int {
	{
		type T struct{ X int }
		return T{3}.X
	}
}

func f2[T any](t T) int {
	{
		type T []int
		s := make(T, 4)
		p := new(T)
		return len(s) + len(*p)
	}
}

func f3[T any](t T) int {
	{
		type T int
		return int(T(7))
	}
}

func f4[T any](t T) int {
	fn := func(x int) int { return x + 2 }
	{
		T := fn
		g := T
		return g(4)
	}
}

func f5[T any](t T) int {
	{
		type S int
		make := func(x S, n int) int { return int(x) + n }
		T := S(10)
		return make(T, 4)
	}
}

func main() {
	fmt.Println(f1(1), f2(1), f3(1), f4(1), f5("a"))
}
`,
		"3 4 7 6 14\n",
	);
});

test("generic call with local type inside a generic function (F74)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func id[T any](v T) T { return v }

func g[T any](v T) T {
	type Q struct{ X T }
	q := id(Q{v})
	_ = id(Q{v})
	return q.X
}

func main() {
	fmt.Println(g(5))
	fmt.Println(g("hi"))
}
`,
		"5\nhi\n",
	);
});

test("generic call with local type inside a non-generic function (S-wb1)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func id[T any](v T) T { return v }

func g() {
	type Q struct{ X int }
	q := id(Q{5})
	fmt.Println(q.X)
}

func main() {
	g()
}
`,
		"5\n",
	);
});

test("cross-package generic called with local type keeps declaring package scope", async () => {
	const files = {
		"lib/lib.go": `package lib

func helper(n int) int { return n + 10 }

func Wrap[T any](v T, n int) (T, int) { return v, helper(n) }
`,
		"main.go": `package main

import (
	"fmt"
	"./lib"
)

func g() {
	type Q struct{ X int }
	q, n := lib.Wrap(Q{5}, 3)
	fmt.Println(q.X, n)
}

func main() {
	g()
}
`,
	};
	for (const target of ["js", "both", "wasm"]) {
		const { lines } = await compileHybridProject(files, { target });
		assertEqual(`${target}: ${lines.join("|")}`, `${target}: 5 13`);
	}
});

test("nested generic types instantiated over local type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Inner[T any] struct{ V T }
type Outer[T any] struct{ In Inner[T] }

func g() {
	type Q struct{ X int }
	o := Outer[Q]{In: Inner[Q]{V: Q{X: 5}}}
	fmt.Println(o.In.V.X)
}

func main() {
	g()
}
`,
		"5\n",
	);
});

test("methods on generic type instantiated over local type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Box[T any] struct{ V T }

func (b Box[T]) Get() T      { return b.V }
func (b *Box[T]) Set(v T)    { b.V = v }

func g() {
	type Q struct{ X int }
	b := Box[Q]{V: Q{X: 5}}
	fmt.Println(b.Get().X)
	b.Set(Q{X: 9})
	fmt.Println(b.Get().X)
}

func main() {
	g()
}
`,
		"5\n9\n",
	);
});

test("generic function over local type: cross-package, nested, methods, local const, no var capture", async () => {
	const files = {
		"lib/lib.go": `package lib

func helper(n int) int { return n + 10 }

func Wrap[T any](v T, n int) (T, int) { return v, helper(n) }

type Inner[T any] struct{ V T }
type Outer[T any] struct{ In Inner[T] }

func (o Outer[T]) Get() (T, int) { return o.In.V, helper(1) }
`,
		"main.go": `package main

import (
	"fmt"
	"./lib"
)

var base = 100

func readBase[T any](v T) (T, int) { return v, base }

type A[T any] struct {
	V T
	B *B[T]
}
type B[T any] struct{ A *A[T] }

func g[T any](v T) (T, int) {
	const N = 2
	type Q struct {
		X   T
		Arr [N]int
	}
	base := 1
	q, n1 := lib.Wrap(Q{X: v, Arr: [N]int{1, 2}}, 3)
	o := lib.Outer[Q]{In: lib.Inner[Q]{V: q}}
	q2, n2 := o.Get()
	q3, n3 := readBase(q2)
	a := &A[Q]{V: q3}
	a.B = &B[Q]{A: a}
	return a.B.A.V.X, n1 + n2 + n3 + base + a.V.Arr[1]
}

func main() {
	a, n1 := g(5)
	b, n2 := g("hi")
	fmt.Println(a, n1, b, n2)
}
`,
	};
	for (const target of ["js", "both", "wasm"]) {
		const { lines } = await compileHybridProject(files, { target });
		assertEqual(`${target}: ${lines.join("|")}`, `${target}: 5 127 hi 127`);
	}
});

test("method values on type-parameter receivers bind receiver as is", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type S struct{ X int }

func (s S) Val() int { return s.X }

type Valer interface {
	Val() int
}

func getVal[T Valer](t T) func() int {
	mv := t.Val
	return mv
}

func getValUnion[T interface {
	*S
	Val() int
}](t T) func() int {
	mv := t.Val
	return mv
}

func main() {
	// F123b: T=*S with interface constraint
	s1 := &S{X: 7}
	mv1 := getVal(s1)
	s1.X = 99
	fmt.Println(mv1())

	// S-wb10: T=*S with union constraint
	s2 := &S{X: 7}
	mv2 := getValUnion(s2)
	s2.X = 99
	fmt.Println(mv2())

	// Control: T instantiated with interface Valer
	s3 := &S{X: 7}
	var v Valer = s3
	mv3 := getVal(v)
	s3.X = 99
	fmt.Println(mv3())

	// Control: T instantiated with value S
	s4 := S{X: 7}
	mv4 := getVal(s4)
	s4.X = 99
	fmt.Println(mv4())
}
`,
		"99\n99\n99\n7\n",
	);
});
