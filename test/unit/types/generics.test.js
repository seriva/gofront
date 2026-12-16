// GoFront test suite — generics (type parameters, inference, constraints)

import { fileURLToPath } from "node:url";
import { mentionsTypeParam as jsMentionsTypeParam } from "../../../src/backend/js/expressions.js";
import { mentionsTypeParam as loweringMentionsTypeParam } from "../../../src/lower/gen-types.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { mentionsTypeParam } from "../../../src/typechecker/types.js";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertJsProgramOutput,
	assertJsTargetsOutput,
	assertOutput,
	assertThrows,
	compile,
	compileDir,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	Lexer,
	lazyAllTargetsSuite,
	lazyOutputSuite,
	lazyProgramSuite,
	Parser,
	runJs,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

// ═════════════════════════════════════════════════════════════
// Phase 1–2: Lexer and parser structure
// ═════════════════════════════════════════════════════════════

section("Generics — Lexer & Parser");

test("a method of a non-generic named field is callable inside a generic struct", async () => {
	await assertJsProgramOutput(
		`package main
type Counter int
func (c Counter) Double() int { return int(c) * 2 }
type Holder[T any] struct { c Counter; v T }
func main() {
	h := Holder[string]{c: 3, v: "ok"}
	fn := h.c.Double
	println(h.c.Double(), h.v, fn())
}`,
		"6 ok 6\n",
	);
});

test("lexer emits TILDE token for ~", () => {
	const tokens = new Lexer("package main\nvar x = ~0", "test.go").tokenize();
	const tilde = tokens.find((t) => t.value === "~");
	assert(tilde, "expected TILDE token");
});

test("generic function declaration parses without error", () => {
	const { js, errors } = compile(`package main
func Identity[T any](x T) T {
	return x
}
func main() {
	console.log(Identity(42))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("generic function with multiple type params", () => {
	const { js, errors } = compile(`package main
func Pair[T any, U any](a T, b U) (T, U) {
	return a, b
}
func main() {
	x, y := Pair(1, "hello")
	console.log(x, y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 hello");
});

test("generic struct declaration and usage", () => {
	const { js, errors } = compile(`package main
type Box[T any] struct {
	Value T
}
func main() {
	b := Box[int]{Value: 42}
	console.log(b.Value)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

// ═════════════════════════════════════════════════════════════
// Phase 3: Call-site disambiguation
// ═════════════════════════════════════════════════════════════

section("Generics — Disambiguation");

test("Foo[0] is parsed as index expression, not type args", () => {
	const { js, errors } = compile(`package main
func main() {
	Foo := []int{10, 20, 30}
	console.log(Foo[0])
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test("f(a[lowerVar]) is an index expression, not a generic type arg", () => {
	const { js, errors } = compile(`package main
func double(x int) int { return x * 2 }
func main() {
	items := []int{10, 20, 30}
	idx := 2
	console.log(double(items[idx]))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "60");
});

test("a[b[0]] is parsed as nested index, not type args", () => {
	const { js, errors } = compile(`package main
func main() {
	b := []int{2}
	a := []int{0, 0, 42}
	console.log(a[b[0]])
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("explicit type args: Foo[int](42)", () => {
	const { js, errors } = compile(`package main
func Identity[T any](x T) T {
	return x
}
func main() {
	console.log(Identity[int](42))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("generic composite literal: Box[string]{}", () => {
	const { js, errors } = compile(`package main
type Box[T any] struct {
	Value T
}
func main() {
	b := Box[string]{Value: "hi"}
	console.log(b.Value)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "hi");
});

// ═════════════════════════════════════════════════════════════
// Phase 4–5: TypeChecker — compilation without errors
// ═════════════════════════════════════════════════════════════

section("Generics — Type checking");

test("generic func with any constraint compiles", () => {
	const { errors } = compile(`package main
func Wrap[T any](x T) T { return x }
func main() {
	_ = Wrap(42)
}`);
	assertEqual(errors.length, 0);
});

test("generic func body type-checks with T in scope", () => {
	const { js, errors } = compile(`package main
func First[T any](items []T) T {
	return items[0]
}
func main() {
	console.log(First([]int{10, 20}))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test("generic struct with method", () => {
	const { js, errors } = compile(`package main
type Stack[T any] struct {
	items []T
}
func (s *Stack[T]) Push(v T) {
	s.items = append(s.items, v)
}
func (s *Stack[T]) Peek() T {
	return s.items[len(s.items)-1]
}
func main() {
	s := Stack[int]{items: []int{}}
	s.Push(10)
	s.Push(20)
	console.log(s.Peek())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "20");
});

// ═════════════════════════════════════════════════════════════
// Phase 6: Type inference and constraints
// ═════════════════════════════════════════════════════════════

section("Generics — Inference & constraints");

test("type inference: Identity(42) infers T=int", () => {
	const { js, errors } = compile(`package main
func Identity[T any](x T) T { return x }
func main() {
	result := Identity(42)
	console.log(result + 1)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "43");
});

test("type inference: Map function infers T and U", () => {
	const { js, errors } = compile(`package main
func Map[T any, U any](items []T, f func(T) U) []U {
	var out []U
	for _, item := range items {
		out = append(out, f(item))
	}
	return out
}
func main() {
	nums := []int{1, 2, 3}
	strs := Map(nums, func(n int) string { return fmt.Sprintf("%d!", n) })
	for _, s := range strs {
		console.log(s)
	}
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1!\n2!\n3!");
});

test("type inference with string type", () => {
	const { js, errors } = compile(`package main
func Repeat[T any](x T, n int) []T {
	var out []T
	for i := 0; i < n; i++ {
		out = append(out, x)
	}
	return out
}
func main() {
	words := Repeat("go", 3)
	console.log(len(words))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3");
});

test("comparable constraint compiles", () => {
	const { js, errors } = compile(`package main
func Equal[T comparable](a T, b T) bool {
	return a == b
}
func main() {
	console.log(Equal(1, 1))
	console.log(Equal("a", "b"))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true\nfalse");
});

test("interface constraint satisfied", () => {
	const { js, errors } = compile(`package main
type Stringer interface {
	String() string
}
type Name struct { first string }
func (n Name) String() string { return n.first }
func Show[T Stringer](x T) string {
	return x.String()
}
func main() {
	console.log(Show(Name{first: "Alice"}))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Alice");
});

const compileRejectCases = [
	[
		"constraint violation produces type error",
		"package main\ntype Stringer interface {\n\tString() string\n}\nfunc Show[T Stringer](x T) string {\n\treturn x.String()\n}\nfunc main() {\n\tShow(42)\n}",
		"does not satisfy constraint",
	],
	[
		"named-type union constraint violated when arg does not match",
		"package main\ntype Cat struct{}\ntype Dog struct{}\ntype Pet interface { Cat | Dog }\nfunc adopt[T Pet](p T) {}\ntype Fish struct{}\nfunc main() { adopt(Fish{}) }",
		"does not satisfy constraint",
	],
	[
		"No method error when calling undefined method on interface variable",
		'package main\ntype Reader interface { Read() string }\nfunc consume(r Reader) {\n  r.Write("x")\n}\nfunc main() {}',
		"No method",
	],
	[
		"generic alias with the wrong number of type arguments is an error",
		"package main\ntype Set[T comparable] = map[T]struct{}\nfunc main() { s := Set[int, string]{}; _ = s }",
		"got 2 type arguments but Set has 1 type parameters",
	],
	[
		"core type: several underlying types keep Cannot index type",
		'package main\nfunc F[T int | string](x T) { _ = x[0] }\nfunc main() { F[string]("a") }',
		"Cannot index type T",
	],
	[
		"core type: several underlying types cannot be sliced",
		"package main\nfunc F[T ~[]int | ~[]string](x T) { _ = x[1:] }\nfunc main() {}",
		"Cannot slice type T",
	],
	[
		"T(n) in an unconstrained generic function still errors",
		"package main\nfunc a[T any](n int) T { return T(n) }\nfunc main() { _ = a[int](1) }",
		"cannot convert",
	],
	[
		"inferred type argument that fails its constraint is rejected",
		'package main\n\nimport "slices"\n\nfunc main() {\n\t_ = slices.Sort[[]func()]\n}\n',
		"does not satisfy",
	],
	[
		"partial instantiation with an uninferable type parameter is rejected as a value",
		"package main\n\nfunc G[A, B any](a A) B {\n\tvar b B\n\treturn b\n}\n\nfunc main() {\n\tf := G[int]\n\t_ = f\n}\n",
		"cannot infer B",
	],
	[
		"string type parameter cannot be incremented",
		"package main\n\nfunc F[T ~string](a T) T {\n\ta++\n\treturn a\n}\n",
		"non-numeric type",
	],
	[
		"mixed string/int type parameter cannot be incremented",
		"package main\n\nfunc F[T ~int | ~string](a T) T {\n\ta++\n\treturn a\n}\n",
		"non-numeric type",
	],
	[
		"&& on an any type parameter is rejected",
		"package main\n\nfunc F[T any](a, b T) bool {\n\treturn a && b\n}\n",
		"operator && not defined on a",
	],
	[
		"|| on an int type parameter is rejected",
		"package main\n\nfunc F[T ~int](a, b T) bool {\n\treturn a || b\n}\n",
		"operator || not defined on a",
	],
	[
		"shift count of an any type parameter is rejected",
		"package main\n\nfunc F[T any](x int, s T) int {\n\treturn x << s\n}\n",
		"shift count",
	],
	[
		"compound shift count of an any type parameter is rejected",
		"package main\n\nfunc F[T any](x int, s T) int {\n\tx <<= s\n\treturn x\n}\n",
		"shift count",
	],
	[
		"shift count type parameter that is not integer is rejected",
		"package main\n\nfunc F[T ~int, U any](a T, b U) T {\n\treturn a << b\n}\n",
		"shift count",
	],
	[
		"shift of a type parameter by a fractional constant is rejected",
		"package main\n\nfunc F[T ~int](a T) T {\n\treturn a << 1.5\n}\n",
		"not an integer",
	],
	[
		"shift of a type parameter by a negative constant is rejected",
		"package main\n\nfunc F[T ~int](a T) T {\n\treturn a << -1\n}\n",
		"negative",
	],
	[
		"== on an any type parameter is rejected",
		"package main\n\nfunc F[T any](a, b T) bool {\n\treturn a == b\n}\n",
		"incomparable types in type set",
	],
	[
		"== on a slice-constrained type parameter is rejected",
		"package main\n\nfunc F[T ~[]int](a, b T) bool {\n\treturn a == b\n}\n",
		"incomparable types in type set",
	],
	[
		"!= on a mixed type set with a slice is rejected",
		"package main\n\nfunc F[T ~int | ~[]int](a, b T) bool {\n\treturn a != b\n}\n",
		"incomparable types in type set",
	],
	[
		"== on a method-only constraint is rejected",
		"package main\n\nfunc F[T interface{ M() }](a, b T) bool {\n\treturn a == b\n}\n",
		"incomparable types in type set",
	],
	[
		"generic slice type instantiation enforces comparable",
		"package main\ntype List[T comparable] []T\nfunc main() { var x List[[]int]; _ = x }",
		"does not satisfy",
	],
	[
		"a dependent constraint is still enforced",
		"package main\ntype Cmp[T any] interface{ Less(T) bool }\ntype Tree[T Cmp[T]] struct{ v T }\ntype N int\nfunc main() { var x Tree[N]; _ = x }",
		"does not satisfy constraint",
	],
	[
		"a function-local generic type inside a nested block is rejected",
		"package main\nfunc main() {\n\tif true {\n\t\ttype L[T any] struct{ k T }\n\t}\n}",
		"cannot have type parameters",
	],
	[
		"a built-in function is still not a selector base",
		"package main\n\nfunc main() {\n\t_ = len.X\n}\n",
		"invalid use of len (built-in)",
	],
	[
		"error has no method other than Error",
		"package main\n\nfunc main() {\n\t_ = error.Foo\n}\n",
		"Foo",
	],
];

for (const [name, code, expected] of compileRejectCases) {
	test(name, () => {
		const { errors } = compile(code);
		assertErrorContains(errors, expected);
	});
}

// ═════════════════════════════════════════════════════════════
// Phase 7: End-to-end output
// ═════════════════════════════════════════════════════════════

section("Generics — End-to-end");

test("Filter generic function", () => {
	const { js, errors } = compile(`package main
func Filter[T any](items []T, pred func(T) bool) []T {
	var out []T
	for _, item := range items {
		if pred(item) {
			out = append(out, item)
		}
	}
	return out
}
func main() {
	nums := []int{1, 2, 3, 4, 5, 6}
	evens := Filter(nums, func(n int) bool { return n % 2 == 0 })
	for _, n := range evens {
		console.log(n)
	}
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "2\n4\n6");
});

test("Reduce generic function", () => {
	const { js, errors } = compile(`package main
func Reduce[T any, U any](items []T, init U, f func(U, T) U) U {
	acc := init
	for _, item := range items {
		acc = f(acc, item)
	}
	return acc
}
func main() {
	sum := Reduce([]int{1, 2, 3, 4}, 0, func(acc int, n int) int { return acc + n })
	console.log(sum)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test("generic struct with explicit instantiation", () => {
	const { js, errors } = compile(`package main
type Pair[T any, U any] struct {
	First  T
	Second U
}
func main() {
	p := Pair[int, string]{First: 42, Second: "hello"}
	console.log(p.First, p.Second)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42 hello");
});

test("generic function passed as value", () => {
	const { js, errors } = compile(`package main
func Identity[T any](x T) T { return x }
func Apply(f func(int) int, x int) int { return f(x) }
func main() {
	console.log(Apply(Identity[int], 99))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "99");
});

test("generic function with user-defined type arg in argument position", () => {
	const { js, errors } = compile(`package main
type MyNum struct { N int }
func Identity[T any](x T) T { return x }
func Apply(f func(MyNum) MyNum, x MyNum) MyNum { return f(x) }
func main() {
	result := Apply(Identity[MyNum], MyNum{N: 5})
	console.log(result.N)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5");
});

test("user-defined type arg before rparen in call", () => {
	const { js, errors } = compile(`package main
type MyStr struct { S string }
func Identity[T any](x T) T { return x }
func Take(f func(MyStr) MyStr) string {
	result := f(MyStr{S: "hello"})
	return result.S
}
func main() {
	console.log(Take(Identity[MyStr]))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "hello");
});

test("multiple generic calls in sequence", () => {
	const { js, errors } = compile(`package main
func Wrap[T any](x T) T { return x }
func main() {
	a := Wrap(1)
	b := Wrap("two")
	c := Wrap(true)
	console.log(a, b, c)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 two true");
});

test("union constraint ~int | ~string", () => {
	const { js, errors } = compile(`package main
type Addable interface {
	~int | ~string
}
func Add[T Addable](a T, b T) T {
	return a + b
}
func main() {
	console.log(Add(3, 4))
	console.log(Add("hello", " world"))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7\nhello world");
});

test("named-type union constraint satisfied when arg matches term", () => {
	const { errors } = compile(`package main
type Cat struct{}
type Dog struct{}
type Pet interface { Cat | Dog }
func adopt[T Pet](p T) {}
func main() { adopt(Cat{}) }`);
	assertEqual(errors.length, 0);
});

test("approx constraint (~int) accepts a matching type — no error", () => {
	const { errors } = compile(`package main
type Num interface { ~int }
func double[T Num](v T) T { return v + v }
func main() { console.log(double(7)) }`);
	assertEqual(errors.length, 0);
});

test("slice indexed by uppercase field selector as call arg is an index, not type args", () => {
	const { js, errors } = compile(`package main
type D struct{ Parent int }
type Mat = []float32
func first(m Mat) float32 { return m[0] }
func main() {
	gm := make([]Mat, 2)
	gm[1] = Mat{7}
	d := D{Parent: 1}
	console.log(first(gm[d.Parent]), len(gm[d.Parent]))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7 1");
});

// ═════════════════════════════════════════════════════════════
// Generic type aliases (Go 1.24, Task 0.14)
// ═════════════════════════════════════════════════════════════

section("Generics — Type aliases");

test("generic alias of a map used as a composite literal (parity)", () => {
	const h = compileHybrid(`package main
type Set[T comparable] = map[T]struct{}
func Main() int {
	s := Set[int]{1: {}, 2: {}}
	s[3] = struct{}{}
	_, ok := s[2]
	_, missing := s[9]
	n := 0
	if ok { n += 100 }
	if missing { n += 10 }
	return len(s)*1000 + n
}`);
	assertEqual(Number(h.run("Main").wasmRes), 3100);
});

test("generic alias as a parameter type is identical to the aliased type", () => {
	const h = compileHybrid(`package main
type Set[T comparable] = map[T]struct{}
func count[K comparable](s Set[K]) int { return len(s) }
func size(s map[string]struct{}) int { return len(s) }
func Main() int {
	s := Set[string]{"a": {}}
	var m map[string]struct{} = s
	ints := map[int]struct{}{1: {}, 2: {}}
	return count(s)*10 + size(m) + count(ints)*100
}`);
	assertEqual(Number(h.run("Main").wasmRes), 211);
});

test("generic alias as the value of a map keyed by another generic's parameter", () => {
	const h = compileHybrid(`package main
type Set[T comparable] = map[T]struct{}
type Graph[K comparable] struct { adj map[K]Set[K] }
func (g *Graph[K]) Add(a, b K) {
	if _, ok := g.adj[a]; !ok { g.adj[a] = Set[K]{} }
	g.adj[a][b] = struct{}{}
}
func Main() int {
	g := &Graph[string]{adj: map[string]Set[string]{}}
	g.Add("a", "b")
	g.Add("a", "c")
	g.Add("b", "c")
	return len(g.adj)*10 + len(g.adj["a"])
}`);
	assertEqual(Number(h.run("Main").wasmRes), 22);
});

test("generic alias of a generic struct keeps the struct's identity and methods", () => {
	const h = compileHybrid(`package main
type Box[T any] struct { Val T }
func (b Box[T]) Get() T { return b.Val }
type Alias[T any] = Box[T]
func unwrap(b Box[int]) int { return b.Get() }
func Main() int {
	a := Alias[int]{Val: 42}
	var b Box[int] = a
	return unwrap(a) + b.Val
}`);
	assertEqual(Number(h.run("Main").wasmRes), 84);
});

test("generic alias of an anonymous struct with a positional literal", () => {
	const h = compileHybrid(`package main
type Pair[T any] = struct{ A, B T }
func sum(p struct{ A, B int }) int { return p.A + p.B }
func Main() int {
	p := Pair[int]{3, 4}
	q := p
	q.A = 9
	k := Pair[int]{B: 5}
	return p.A*1000 + p.B*100 + sum(q)*10 + k.A + k.B
}`);
	assertEqual(Number(h.run("Main").wasmRes), 3535);
});

test("generic alias with swapped parameters substitutes in order", () => {
	const h = compileHybrid(`package main
type KV[K comparable, V any] struct { K K; V V }
type VK[V any, K comparable] = KV[K, V]
func Main() int {
	x := VK[int, string]{K: "a", V: 7}
	var y KV[string, int] = x
	return y.V + len(y.K)*10
}`);
	assertEqual(Number(h.run("Main").wasmRes), 17);
});

test("generic alias does not hit the CompositeLit internal error", () => {
	const h = compileHybrid(`package main
type Box[T any] struct { Val T }
type Alias[T any] = Box[T]
func Main() int { b := Alias[int]{Val: 42}; return b.Val }`);
	assertEqual(Number(h.run("Main").wasmRes), 42);
});

test("methods survive on the result of a generic constructor call", () => {
	const decls = `package main
import "fmt"
type Stack[T any] struct{ items []T }
func NewStack[T any](x T) *Stack[T] { return &Stack[T]{items: []T{x}} }
func (s *Stack[T]) Push(x T) { s.items = append(s.items, x) }
func (s *Stack[T]) Len() int { return len(s.items) }
type Box[T any] struct{ v T }
func NewBox[T any](x T) Box[T] { return Box[T]{v: x} }
func (b Box[T]) Get() T { return b.v }
`;
	const bodies = [
		"a := NewStack(1); a.Push(2); fmt.Println(a.Len())",
		"a := NewStack[int](3); a.Push(2); fmt.Println(a.Len())",
		"b := NewBox(7); fmt.Println(b.Get())",
		"b := NewBox[int](7); fmt.Println(b.Get())",
	];
	const expected = ["2", "2", "7", "7"];
	bodies.forEach((body, i) => {
		const { js, errors } = compile(`${decls}func main() { ${body} }`);
		assertEqual(errors.length, 0, errors.map((e) => e.message).join("; "));
		assertEqual(runJs(js), expected[i]);
	});
});

test("generic constructor results satisfy interfaces", () => {
	const decls = `package main
type Stack[T any] struct{ items []T }
func NewStack[T any](x T) *Stack[T] { return &Stack[T]{items: []T{x}} }
func (s *Stack[T]) Len() int { return len(s.items) }
type Box[T any] struct{ v T }
func NewBox[T any](x T) Box[T] { return Box[T]{v: x} }
func (b Box[T]) Get() T { return b.v }
type Lener interface{ Len() int }
type Getter interface{ Get() string }
func show(l Lener) { println(l.Len()) }
func showG[T Lener](l T) { println(l.Len()) }
`;
	const bodies = [
		"s := NewStack(1); show(s)",
		"show(NewStack[int](1))",
		"var i Lener = NewStack(1); fmt.Println(i.Len())",
		"var i interface{ Len() int } = NewStack[int](1); fmt.Println(i.Len())",
		"showG(NewStack(1))",
		'var g Getter = NewBox("a"); fmt.Println(len(g.Get()))',
		'var g Getter = NewBox[string]("a"); fmt.Println(len(g.Get()))',
	];
	bodies.forEach((body) => {
		const { js, errors } = compile(`${decls}func main() { ${body} }`);
		assertEqual(
			errors.length,
			0,
			`${body}: ${errors.map((e) => e.message).join("; ")}`,
		);
		assertEqual(runJs(js), "1");
	});
});

const runGenAllA = lazyAllTargetsSuite(`package main

import "fmt"

type List[T any] []T
func (l List[T]) Len() int { return len(l) }
func MkList[T any](x T) List[T] { return List[T]{x} }
type L interface{ Len() int }

type Set[T comparable] map[T]struct{}
func (s Set[T]) Has(x T) bool { _, ok := s[x]; return ok }
func MkSet[T comparable](x T) Set[T] { return Set[T]{x: {}} }
type H interface{ Has(x int) bool }

type Fn[T any] func(T) T
func (f Fn[T]) Apply(x T) T { return f(x) }
func MkFn[T any](f func(T) T) Fn[T] { return Fn[T](f) }
type A interface{ Apply(x int) int }

func CaseGenNonStructMethodsA() {
	var x L = MkList(1)
	var y H = MkSet(1)
	var z A = MkFn(func(v int) int { return v + 1 })
	println(List[int]{1, 2}.Len(), MkList(1).Len(), x.Len())
	println(Set[int]{1: {}}.Has(1), MkSet(1).Has(1), y.Has(1))
	println(MkFn(func(v int) int { return v * 2 }).Apply(3), z.Apply(3))
}

type W[T any] []T
func (w W[T]) Len() int { return len(w) }
func (w *W[T]) Push(v T) { *w = append(*w, v) }

type M[K comparable, V any] map[K]V
func (m M[K, V]) Has(k K) bool { _, ok := m[k]; return ok }

type Arr[T any] [2]T
func (a Arr[T]) First() T { return a[0] }

type B[T any] int
func (b B[T]) Z() T { var z T; return z }

type P interface{ Push(v int) }
type Z interface{ Z() string }

func CaseGenNonStructMethodsB() {
	w := W[int]{1, 2, 3}
	fmt.Println(w.Len())
	w.Push(4)
	fmt.Println(w.Len())

	m := M[string, int]{"a": 1}
	fmt.Println(m.Has("a"), m.Has("b"))

	arr := Arr[string]{"hi", "lo"}
	fmt.Println(arr.First())

	var zi Z = B[string](1)
	fmt.Printf("%q %q\\n", B[string](1).Z(), zi.Z())

	var l L = W[int]{1, 2}
	fmt.Println(l.Len(), l.(W[int]).Len())

	var p P = &w
	p.Push(5)
	pushExpr := (*W[int]).Push
	pushExpr(&w, 6)
	fmt.Println(w.Len())
}

type Num interface{ ~int | ~float64 }
type Box[T Num] struct{ v T }

func (b Box[T]) Scaled(n int) T { return T(n) * 2 }

func CaseConvertNumericConstraintMethod() {
	fmt.Println(Box[float64]{}.Scaled(3))
}

type Inner[T any] struct{ v T }
func (i Inner[T]) Get() T { return i.v }
type WEmb struct{ Inner[int] }

func CasePromoteMethodEmbeddedGen() {
	println(WEmb{}.Get())
}

type PEmb[T any] struct{ *Inner[T] }

func CasePromoteFieldEmbeddedPtrGen() {
	p := PEmb[string]{&Inner[string]{"x"}}
	println(p.v)
}

type Base struct{ n int }
func (b Base) Hello() int { return b.n + 1 }
type E struct{ Base }
type Deep struct{ E }

func CasePromoteTwoLevels() {
	println(Deep{}.Hello())
}

type Int interface {
	~int | ~int8 | ~uint8 | ~int32 | ~uint32
}

func HalfInt[T Int](x T) T { return x / 2 }
func WrapInt[T Int](x T) T { return x + 1 }
func GenInt[T Int](x T) T  { return x - 1 }
func ShlInt[T Int](x T) T  { return x << 7 }

func CaseGenIntArithWrap() {
	println(HalfInt[int](9), WrapInt[uint8](255))
	println(GenInt(uint8(0)), GenInt(int8(-128)), GenInt(uint32(0)))
	println(HalfInt(int8(-7)), WrapInt(int32(2147483647)), ShlInt(uint8(3)))
}

type Int64U interface {
	~int8 | ~uint8 | ~int64 | ~uint64 | ~int
}

func AccInt[T Int64U](x T) T {
	x += 100
	x *= 2
	x++
	x >>= 1
	return x
}

func NegInt[T Int64U](x T) T { return x - 1 }

func CaseGenCompound64Wrap() {
	println(AccInt(int8(60)), AccInt(uint8(200)), AccInt(int(5)))
	println(NegInt(uint64(0)), NegInt(int64(-9223372036854775808)))
}

func HalfNum[T Num](x T) T { return x / 2 }

func CaseGenFloatArithUnchanged() {
	fmt.Println(HalfNum(9.0), HalfNum(9))
}

type SliceIface[E any] interface{ ~[]E }
func FSlice[S SliceIface[E], E any](s S) E { return s[0] }

func CaseConstraintLaterTypeParam() {
	println(FSlice([]int{7}))
}

type NStr interface{ ~int | ~string }
type NM interface{ NStr }
type D NStr

func gN[T NStr](x T) T { return x }
func hNM[T NM](x T) T  { return x }
func kD[T D](x T) T    { return x }
func eqC[T comparable](a, b T) bool { return a == b }

func CaseConstraintIfacesValid() {
	println(gN(3), hNM("s"), kD(4), eqC(1, 1))
}

func main() {}
`);

test("methods on generic non-struct named types compile and run on all targets", async () => {
	await runGenAllA("CaseGenNonStructMethodsA", "2 1 1\ntrue true true\n6 4\n");
});

test("generic non-struct methods: slice, map, array, basic, pointer receiver, interface, and zero T (G1.1-G1.3)", async () => {
	await runGenAllA(
		"CaseGenNonStructMethodsB",
		`3
4
true false
hi
"" ""
2 2
6
`,
	);
});

test("== on a type parameter compares struct and array arguments by value", () => {
	const res = compileHybrid(`package main

type P struct{ A int }

func eq[T comparable](a, b T) bool { return a == b }
func ne[T comparable](a, b T) bool { return a != b }

func Main() int {
	r := 0
	if eq(P{1}, P{1}) { r += 1 }
	if ne(P{1}, P{2}) { r += 2 }
	if eq([2]int{1, 2}, [2]int{1, 2}) { r += 4 }
	if eq(1, 1) { r += 8 }
	p := &P{1}
	if !eq(p, &P{1}) { r += 16 }
	return r
}
`).run("Main");
	assertEqual(res.jsRes, 31);
	assertEqual(Number(res.wasmRes), 31);
});

test("a generic struct holding a struct value copies it on assignment", () => {
	const res = compileHybrid(`package main

type P struct{ A int }
type W[T any] struct{ v T }

func Main() int {
	a := W[P]{P{1}}
	b := a
	b.v.A = 9
	return a.v.A*10 + b.v.A
}
`).run("Main");
	assertEqual(res.jsRes, 19);
	assertEqual(Number(res.wasmRes), 19);
});

test("a T value passed on inside generic code is copied for struct arguments", () => {
	const res = compileHybrid(`package main

type P struct{ A int }

func id[T any](x T) T { return x }
func keep[T any](x T) T { y := id(x); return y }

func Main() int {
	p := P{1}
	q := keep(p)
	q.A = 5
	return p.A*10 + q.A
}
`).run("Main");
	assertEqual(res.jsRes, 15);
	assertEqual(Number(res.wasmRes), 15);
});

section(
	"Generic named types — embedding, defined types, type switches (Task 0.32)",
);

function genericsParity(name, src, expected) {
	test(name, () => {
		const res = compileHybrid(src).run("Main");
		assertEqual(res.jsRes, expected);
		assertEqual(Number(res.wasmRes), expected);
	});
}

genericsParity(
	"a generic struct sees methods and fields promoted from an embedded struct (P44)",
	`package main

type Base struct{ n int }

func (b Base) N() int { return b.n }

type Outer[T any] struct {
	Base
	v T
}

func Main() int {
	o := Outer[string]{Base: Base{n: 7}, v: "x"}
	p := &Outer[int]{Base: Base{n: 3}}
	return o.N() + o.n + p.N()*100
}
`,
	314,
);

genericsParity(
	"a pointer-receiver method promoted into a generic struct writes the embedded value",
	`package main

type Base struct{ n int }

func (b *Base) Inc() { b.n++ }

type Outer[T any] struct {
	Base
	v T
}

func Main() int {
	o := Outer[string]{Base: Base{n: 7}}
	o.Inc()
	return o.n
}
`,
	8,
);

genericsParity(
	"type S3[T any] Base gets Base's fields and its own methods (P45)",
	`package main

type Base struct{ n int }

type S3[T any] Base

func (s S3[T]) N() int { return s.n }

func Main() int {
	return S3[int]{n: 5}.N() + S3[string]{n: 1}.N()*10
}
`,
	15,
);

genericsParity(
	"a type switch tells instantiations of one generic type apart (P42)",
	`package main

type Stack[T any] struct{ items []T }
type Pt struct{ X int }

func Main() int {
	var x any = &Stack[string]{}
	var y any = Stack[int]{}
	var z any = &Stack[Pt]{}
	r := 0
	switch x.(type) {
	case *Stack[int]:
		r = 1
	case *Stack[string]:
		r = 2
	}
	switch y.(type) {
	case Stack[string]:
		r += 10
	case Stack[int]:
		r += 20
	}
	if _, ok := x.(*Stack[int]); ok {
		r += 100
	}
	if _, ok := z.(*Stack[Pt]); ok {
		r += 1000
	}
	if _, ok := z.(*Stack[string]); ok {
		r += 10000
	}
	return r
}
`,
	1022,
);

section("Generics — embedded instances and array type arguments");

const runGenProgA = lazyProgramSuite(`package main

import (
	"errors"
	"fmt"
	"math"
)

type Inner[T any] struct{ v T }
type WEmb[T any] struct {
	Inner[T]
	w int
}

func CaseEmbeddedPromotesFields() {
	x := WEmb[int]{Inner: Inner[int]{v: 4}, w: 1}
	println(x.v, x.w)
}

type ArrField struct {
	a [2]int
	b int
}

func CaseArrayFieldNamedLikeGeneric() {
	x := ArrField{a: [2]int{1, 2}, b: 3}
	println(x.a[1], x.b)
}

type Stack[T any] struct{ items []T }

func (s Stack[T]) Copy() Stack[T] {
	c := s
	return c
}

func CaseTypeAssertArrayArg() {
	var s Stack[[2]int]
	var x any = s
	_, ok := x.(Stack[[2]int])
	println(ok)
	_, ok = x.(Stack[int])
	println(ok)
}

type List[T any] struct {
	Val  T
	Next *List[T]
}

func (l *List[T]) Last() T {
	p := l
	for p.Next != nil {
		p = p.Next
	}
	return p.Val
}

func CaseGenReceiverCopyAndSelfPtr() {
	s := Stack[int]{}
	println(len(s.Copy().items))
	l := &List[int]{Val: 1, Next: &List[int]{Val: 2}}
	println(l.Last())
}

func Id[T any](x T) T { return x }

func CaseInstantiatedFuncValue() {
	f := Id[int]
	println(f(3))
}

func MaxNum[T ~int | ~float64](a, b T) T {
	if a > b {
		return a
	}
	return b
}
func SumNum[T ~int | ~float64](a, b T) T { return a + b }
func takesF64(f float64) float64         { return f }

func CaseUntypedConstWidestKind() {
	fmt.Println(math.Sqrt(MaxNum(4, 9.0)))
	fmt.Println(takesF64(SumNum(1, 2.5)))
	var f float64 = MaxNum(1, 2.5)
	fmt.Println(f)
	var h float64 = SumNum(1, 2.5) + 1
	fmt.Println(h)
}

type MyErr struct{}
func (*MyErr) Error() string { return "my" }

type Other struct{}
func (*Other) Error() string { return "o" }

type Code int
func (c Code) Error() string { return fmt.Sprint("code ", int(c)) }

type Name string

func As[T any](err error) bool {
	for err != nil {
		if _, ok := err.(T); ok {
			return true
		}
		err = errors.Unwrap(err)
	}
	return false
}

func Is2[T any](v any) bool {
	_, ok := v.(T)
	return ok
}

func Cast[T any](v any) T { return v.(T) }

func Kind[T any](v any) string {
	switch v.(type) {
	case T:
		return "T"
	case string:
		return "str"
	}
	return "none"
}

func Bind[T any](v any) string {
	switch x := v.(type) {
	case T:
		_ = x
		return "T"
	}
	return "no"
}

func CaseTypeAssertsSwitchToTypeParam() {
	wrapped := fmt.Errorf("%w", &MyErr{})
	fmt.Println(As[*Other](wrapped), As[*MyErr](&MyErr{}), As[*MyErr](wrapped))
	fmt.Println(Is2[int](1), Is2[string](1), Is2[string]("a"), Is2[bool](true), Is2[bool]("a"))
	fmt.Println(Is2[*MyErr](&MyErr{}), Is2[*Other](&MyErr{}), Is2[error](&MyErr{}), Is2[error](1))
	fmt.Println(Is2[Code](Code(1)), Is2[int](Code(1)), Is2[Name](Name("n")), Is2[string](Name("n")))
	fmt.Println(Is2[Stack[int]](Stack[int]{}), Is2[Stack[int]](Stack[string]{}), Is2[*Stack[int]](&Stack[int]{}), Is2[*Stack[int]](&Stack[string]{}))
	fmt.Println(Cast[int](3), Cast[string]("q"), Cast[Code](Code(7)), Cast[Name](Name("nm"))+"!")
	fmt.Println(Kind[int](1), Kind[string]("a"), Kind[bool](1), Kind[*MyErr](&MyErr{}))
	fmt.Println(Bind[Code](Code(4)), Bind[int](5), Bind[bool](5), Bind[*MyErr](&MyErr{}))
}

type Num interface {
	~int | ~int8 | ~uint8 | ~int16 | ~uint16 | ~int32 | ~uint32 | ~float32 | ~float64
}
type BoxNum[T Num] struct{ v T }

func Half[T Num](x int) T      { return T(x / 2) }
func convN[T Num](x int) T     { return T(x) }
func Wrap[T Num](x int) T      { return T(x + 1) }
func FromF[T Num](f float64) T { return T(f) }
func Twice[T Num](x int) T     { return convN[T](x) }

func CaseConvertToTypeParamTruncWrap() {
	fmt.Println(Half[int](9), convN[int8](200), Wrap[uint8](255))
	fmt.Println(convN[uint8](-1), convN[int16](40000), convN[uint16](-1), convN[int32](1<<31), convN[int](7))
	fmt.Println(FromF[int](3.9), FromF[int](-3.9), FromF[float32](0.1) == float32(0.1), FromF[float64](2.5))
	fmt.Println(Twice[int8](300), Twice[uint8](300))
	var b BoxNum[int8]
	b.v = convN[int8](200)
	fmt.Println(b.v)
}

type Pair[A, B any] struct {
	a A
	b B
}
type P struct{ X int }
type Arr2 [2]int

func mk[T any]() any            { return &Stack[T]{} }
func mkv[T any]() any           { return Stack[T]{} }
func mkp[A, B any]() any        { return &Pair[A, B]{} }
func eq[T comparable](a, b T) bool { return a == b }
func ne[T comparable](a, b T) bool { return a != b }

func mut[T any](xs ...T) {
	var z T
	xs[0] = z
}

func zeros[T any](n int) []T {
	out := make([]T, n)
	var z T
	for i := range out {
		out[i] = z
	}
	return out
}

func CaseErasedGenericsIdentityZero() {
	_, ok := mk[int]().(*Stack[string])
	_, ok2 := mk[int]().(*Stack[int])
	_, ok3 := mkv[string]().(Stack[string])
	_, ok4 := mkv[string]().(Stack[int])
	fmt.Println(ok, ok2, ok3, ok4)
	_, ok5 := mkp[int, string]().(*Pair[int, string])
	_, ok6 := mkp[int, string]().(*Pair[string, int])
	fmt.Println(ok5, ok6)
	fmt.Println(eq[any](P{1}, P{1}), eq[any](P{1}, P{2}), eq[P](P{1}, P{1}), eq[int](1, 1), eq[string]("a", "b"), ne[any](P{1}, P{1}))
	fmt.Println(eq[any](1, "a"), eq[any](nil, nil), eq[*P](&P{1}, &P{1}), eq[any](P{1}, 1))
	p := &P{1}
	fmt.Println(eq[*P](p, p), eq[any](p, p), eq[any](p, &P{1}), eq[Arr2](Arr2{1, 2}, Arr2{1, 2}), eq[Arr2](Arr2{1, 2}, Arr2{2, 1}))
	c := []int{4, 5}
	mut(c...)
	fmt.Println(c)
	d := []string{"a", "b"}
	mut(d...)
	fmt.Println(d, len(d[0]))
	e := []P{{1}, {2}}
	mut(e...)
	fmt.Println(e)
	mut(1, 2)
	fmt.Println(zeros[int](2), zeros[string](2), zeros[P](1), zeros[bool](1))
}

func recB[T any](x any, n int) bool {
	if n == 0 {
		return false
	}
	return recA[T](x, n-1)
}

func recA[T any](x any, n int) bool {
	if n > 0 {
		return recB[T](x, n)
	}
	_, ok := x.(T)
	return ok
}

func CaseMutuallyRecGenFuncs() {
	println(recB[string](1, 1))
	println(recA[int](1, 0), recA[string](1, 2), recB[int](1, 2))
}

func main() {}
`);

test("an embedded generic instance promotes its fields on every target", async () => {
	await runGenProgA("CaseEmbeddedPromotesFields", "4 1\n");
});

test("an array field named like a generic still parses as a field", async () => {
	await runGenProgA("CaseArrayFieldNamedLikeGeneric", "2 3\n");
});

test("a type assertion accepts an array type argument", async () => {
	await runGenProgA("CaseTypeAssertArrayArg", "true\nfalse\n");
});

section(
	"Generics — receiver type parameters, function values, explicit arguments",
);

test("a generic receiver value copies into a local of its own type", async () => {
	await runGenProgA("CaseGenReceiverCopyAndSelfPtr", "0\n2\n");
});

test("an instantiated generic function is a value", async () => {
	await runGenProgA("CaseInstantiatedFuncValue", "3\n");
});

test("explicit type arguments are checked", () => {
	assertErrorContains(
		compile(`package main
func Sum[T int | float64](a, b T) T { return a + b }
func f() int {
	return 3 + Sum[float64](1, 2)
}
func main() { f() }`).errors,
		"(value of type float64) as int value in return statement",
	);
	assertErrorContains(
		compile(`package main
func Id[T any](x T) T { return x }
func main() { Id[int, int](1) }`).errors,
		"got 2 type arguments",
	);
	assertErrorContains(
		compile(`package main
import "strings"
func main() { strings.ToUpper[int]("a") }`).errors,
		"not a generic function",
	);
	assertErrorContains(
		compile(`package main
func C[T any](n int) T { return T(n) }
func main() { C[int](1) }`).errors,
		"cannot convert",
	);
});

test("valid explicit instantiations still compile", () => {
	const { errors } = compile(`package main
func Sum[T int | float64](a, b T) T { return a + b }
func Conv[T int | float64](n int) T { return T(n) }
func main() {
	_ = 3 + Sum[int](1, 2)
	_ = Conv[float64](1)
}`);
	assertEqual(errors.length, 0);
});

test("untyped constants infer T from the widest constant kind", async () => {
	await runGenProgA("CaseUntypedConstWidestKind", "3\n3.5\n2.5\n4.5\n");
});

test("a self-referential instantiation reports a cycle", () => {
	assertErrorContains(
		compile(`package main
type T[X any] struct{ n *T[[]X] }
func main() {
	var t T[int]
	_ = t
}`).errors,
		"instantiation cycle",
	);
});

test("growing instantiation cycles report an error quickly", () => {
	for (const src of [
		`package main
type Pair[A, B any] struct{ a A; b B }
type Chain[T any] struct{ next *Chain[Pair[T, T]] }
func main() {
	var c Chain[int]
	_ = c
}`,
		`package main
type Chain[T any] struct{ next *Chain[[]T]; m map[string]*Chain[*T] }
func main() {
	var c Chain[int]
	_ = c
}`,
	]) {
		const start = Date.now();
		assertErrorContains(compile(src).errors, "instantiation cycle");
		assert(Date.now() - start < 5000, "cycle detection took too long");
	}
});

test("non-cyclic recursive generic types still compile", () => {
	const { errors } = compile(`package main
type List[T any] struct{ next *List[T]; v T }
type Tree[T any] struct{ kids []Tree[T] }
func main() {
	var a List[List[int]]
	var b Tree[Tree[string]]
	_, _ = a, b
}`);
	assertEqual(errors.length, 0);
});

const TWO_PACKAGES = {
	"a/a.go": `package a

type Pt struct{ X int }
`,
	"b/b.go": `package b

type Pt struct{ Y string }
`,
};

const twoPackageMain = (body) => `package main

import (
	"fmt"

	"./a"
	"./b"
)

type Box[T any] struct{ v T }

func main() {
${body}
}
`;

test("package-qualified type arguments keep their own fields", () => {
	withTempDir(
		{
			...TWO_PACKAGES,
			"main.go": twoPackageMain(`	x := Box[a.Pt]{a.Pt{X: 1}}
	y := Box[b.Pt]{b.Pt{Y: "s"}}
	fmt.Println(x.v.X, y.v.Y)`),
		},
		(dir) => {
			// Type-checks: `y.v.Y` resolves against b.Pt, `x.v.X` against a.Pt.
			const { errors } = compileDir(dir);
			assertEqual(errors?.length ?? 0, 0);
		},
	);
});

section("Generics — dynamic types, conversions and identity");

test("type assertions and switches to a type parameter use the instantiated type", async () => {
	await runGenProgA(
		"CaseTypeAssertsSwitchToTypeParam",
		"false true true\ntrue false true true false\ntrue false true false\ntrue false true false\ntrue false true false\n3 q code 7 nm!\nT T none T\nT T no T\n",
	);
});

test("conversions to a type parameter truncate and wrap like the instantiated type", async () => {
	await runGenProgA(
		"CaseConvertToTypeParamTruncWrap",
		"4 -56 0\n255 -25536 65535 -2147483648 7\n3 -3 true 2.5\n44 44\n-56\n",
	);
});

test("erased generics keep instance identity, compare any by value and zero T", async () => {
	await runGenProgA(
		"CaseErasedGenericsIdentityZero",
		"false true true false\ntrue false\ntrue false true true false false\nfalse true false false\ntrue true false true false\n[0 5]\n[ b] 0\n[{0} {2}]\n[0 0] [ ] [{0}] [false]\n",
	);
});

test("mutually recursive generic functions keep their type information", async () => {
	await runGenProgA("CaseMutuallyRecGenFuncs", "false\ntrue false true\n");
});

const runGenProgB = lazyProgramSuite(`package main

import "fmt"

type P struct{ V int }

func Clone[T any](s []T) []T {
	var out []T
	for _, v := range s {
		out = append(out, v)
	}
	return out
}

func CaseCloneRangeCopies() {
	a := []P{{1}}
	b := Clone(a)
	b[0].V = 9
	fmt.Println(a, b)
}

type Pair struct {
	Key string
	Val int
}

type ListMap[T any] struct {
	items []T
}

func (l ListMap[T]) Map(f func(T) T) (out ListMap[T]) {
	for _, item := range l.items {
		out.items = append(out.items, f(item))
	}
	return out
}

func CaseListMapCallbackMutates() {
	l := ListMap[Pair]{items: []Pair{{"a", 1}, {"b", 2}}}
	_ = l.Map(func(p Pair) Pair {
		p.Val *= 10
		return p
	})
	fmt.Println(l.items)
}

func SumSlice[T ~int | ~int64](xs []T) T {
	var s T
	for _, x := range xs {
		s += x + 1
	}
	return s
}

func CaseGenSumInt64Int() {
	println(SumSlice([]int64{1 << 60, 1}))
	println(SumSlice([]int{1, 2}))
}

type IDs []int
func (s IDs) Sum() int { t := 0; for _, v := range s { t += v }; return t }
type Set map[string]bool

func FirstS[S ~[]E, E any](s S) E { return s[0] }
func TailS[S ~[]E, E any](s S) S  { return s[1:] }
func CountS[S ~[]E, E any](s S) int {
	n := 0
	for range s { n++ }
	for i := range s { n += i }
	return n + len(s) + cap(s)
}
func PutS[S ~[]E, E any](s S, v E) { s[0] = v }

func CaseCoreSliceIndexRange() {
	xs := []int{7, 8, 9}
	fmt.Println(FirstS[[]int, int](xs), len(TailS[[]int, int](xs)), CountS[[]int, int](xs))
	PutS[[]int, int](xs, 5)
	fmt.Println(xs[0], FirstS[IDs, int](IDs{4}))
}

func MkS[S ~[]E, E any](n int) S  { return make(S, n) }
func DblS[S ~[]E, E any](s S) S   { return append(s, s...) }
func CpS[S ~[]E, E any](d, s S) int { return copy(d, s) }
func LitS[S ~[]E, E any](a, b E) S { return S{a, b} }

func CaseCoreSliceMakeAppendCopyLit() {
	fmt.Println(len(MkS[IDs, int](3)))
	fmt.Println(DblS[IDs, int](IDs{1, 2}).Sum())
	d := make([]int, 2)
	fmt.Println(CpS[[]int, int](d, []int{5, 6, 7}), d)
	fmt.Println(LitS[IDs, int](3, 4).Sum())
}

func GetM[M ~map[K]V, K comparable, V any](m M, k K) V { return m[k] }
func LenM[M ~map[K]V, K comparable, V any](m M) int       { return len(m) }
func MkM[M ~map[K]V, K comparable, V any]() M           { return make(M) }
func KeysM[M ~map[K]V, K comparable, V any](m M) int {
	n := 0
	for range m { n++ }
	return n
}

func CaseCoreMapIndexRangeLenMake() {
	s := Set{"a": true}
	fmt.Println(GetM[Set, string, bool](s, "a"), LenM[Set, string, bool](s), KeysM[Set, string, bool](s))
	m := MkM[Set, string, bool]()
	m["x"] = true
	fmt.Println(len(m))
}

func ZS[S ~[]E, E any](s S) S    { return S(nil) }
func IdS[S ~[]E, E any](s S) S   { return s }

func CaseCoreInference() {
	fmt.Println(FirstS([]int{7, 8}))
	fmt.Println(ZS([]int{1}) == nil)
	fmt.Println(LenM(map[string]int{"a": 1}), LenM(Set{"k": true}))
	fmt.Println(IdS(IDs{1, 2}).Sum())
}

func ZeroS[S ~[]E, E any]() S    { var z S; return z }
func NilS[S ~[]E, E any]() S     { return S(nil) }
func ClS[S ~[]E, E any](s S) S   { return append(S(nil), s...) }

func CaseCoreZeroNilAppend() {
	fmt.Println(ZeroS[IDs, int]() == nil, NilS[IDs, int]() == nil, len(ZeroS[[]int, int]()))
	c := ClS(IDs{1, 2})
	c[0] = 9
	fmt.Println(c.Sum())
}

func IdNamedS[S ~[]E, E any](s S) S { return append(s, s...) }
func KeepM[M ~map[K]V, K comparable, V any](m M) M {
	m2 := make(M)
	for k, v := range m { m2[k] = v }
	return m2
}

func CaseNamedSliceMapTypeArgs() {
	fmt.Println(IdNamedS[IDs, int](IDs{1, 2}).Sum())
	k := KeepM[Set, string, bool](Set{"a": true})
	fmt.Println(len(k), k["a"])
}

func IndexSlice[S ~[]E, E comparable](s S, v E) int {
	for i, x := range s {
		if x == v { return i }
	}
	return -1
}

func CaseTypeLitTypeArgsFuncVal() {
	f := IndexSlice[[]int, int]
	g := LenM[map[string]int, string, int]
	println(f([]int{4, 5}, 5), g(map[string]int{"a": 1}))
}

func main() {}
`);

test("Clone over []P copies range values when appending", async () => {
	const src = `package main

import "fmt"

type P struct{ V int }

func Clone[T any](s []T) []T {
	var out []T
	for _, v := range s {
		out = append(out, v)
	}
	return out
}

func main() {
	a := []P{{1}}
	b := Clone(a)
	b[0].V = 9
	fmt.Println(a, b)
}
`;
	await runGenProgB("CaseCloneRangeCopies", "[{1}] [{9}]\n");
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[{1}] [{9}]");
});

test("List[T].Map with callback mutating Pair leaves source intact", async () => {
	const src = `package main

import "fmt"

type Pair struct {
	Key string
	Val int
}

type List[T any] struct {
	items []T
}

func (l List[T]) Map(f func(T) T) (out List[T]) {
	for _, item := range l.items {
		out.items = append(out.items, f(item))
	}
	return out
}

func main() {
	l := List[Pair]{items: []Pair{{"a", 1}, {"b", 2}}}
	_ = l.Map(func(p Pair) Pair {
		p.Val *= 10
		return p
	})
	fmt.Println(l.items)
}
`;
	await runGenProgB("CaseListMapCallbackMutates", "[{a 1} {b 2}]\n");
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[{a 1} {b 2}]");
});

test("generic Sum over int64 and int slices (Task 1.3)", async () => {
	await runGenProgB("CaseGenSumInt64Int", "1152921504606846979\n5\n");
});

section("Generics — core types of constrained type parameters");

test("core type: index, slice, len, cap, range on [S ~[]E, E any]", async () => {
	await runGenProgB("CaseCoreSliceIndexRange", "7 2 12\n5 4\n");
});

test("core type: make, append, copy, composite literal on a slice core", async () => {
	await runGenProgB("CaseCoreSliceMakeAppendCopyLit", "3\n6\n2 [5 6]\n7\n");
});

test("core type: map index, range, len, make on [M ~map[K]V, K comparable, V any]", async () => {
	await runGenProgB("CaseCoreMapIndexRangeLenMake", "true 1 1\n1\n");
});

test("inference through core types derives E, K and V", async () => {
	await runGenProgB("CaseCoreInference", "7\ntrue\n1 1\n3\n");
});

test("core type: var zero S, S(nil) and append(S(nil), s...)", async () => {
	await runGenProgB("CaseCoreZeroNilAppend", "true true 0\n11\n");
});

test("named slice and map type arguments produce valid WASM", async () => {
	await runGenProgB("CaseNamedSliceMapTypeArgs", "6\n1 true\n");
});

test("type-literal type arguments instantiate a function value", async () => {
	await runGenProgB("CaseTypeLitTypeArgsFuncVal", "1 1\n");
});

test("slices.Index[[]int, int] is a function value in JS", async () => {
	await assertJsProgramOutput(
		`package main
import (
	"fmt"
	"slices"
)
func main() {
	f := slices.Index[[]int, int]
	fmt.Println(f([]int{1}, 1))
}
`,
		"0\n",
	);
});

test("a[foo, bar] on a non-generic value is an error, not an instantiation", () => {
	assertErrorContains(
		compile("package main\nfunc main() { var a int; _ = a[foo, bar] }").errors,
		"cannot index a",
	);
	assertErrorContains(
		compile(
			"package main\nfunc Main() int { var a int = 42; return a[foo, bar] }",
		).errors,
		"cannot index a",
	);
});

section(
	"Generics — instantiation cycles, T(n) conversions, embedded promotion",
);

const cycleDecl = `package main
type Stack[T any] struct{ items []T }
func (s Stack[T]) Wrap() Stack[[]T] { return Stack[[]T]{} }
func main() {}
`;
const cycleBody = `package main
type Stack[T any] struct{ items []T }
func (s Stack[T]) Wrap() int {
	x := Stack[[]T]{}
	return len(x.items)
}
func main() {}
`;

for (const [name, src] of [
	["declaration", cycleDecl],
	["body", cycleBody],
]) {
	test(`an instantiation cycle in a method ${name} is diagnosed on js`, () => {
		const { errors } = compile(src);
		assertErrorContains(errors, "instantiation cycle");
	});
	test(`an instantiation cycle in a method ${name} is diagnosed on wasm`, () => {
		const { errors } = compile(src, { target: "wasm" });
		assertErrorContains(errors, "instantiation cycle");
	});
}

test("T(n) inside a method of a generic type converts with a numeric constraint", async () => {
	await runGenAllA("CaseConvertNumericConstraintMethod", "6\n");
});

test("methods promote through an embedded generic instance", async () => {
	await runGenAllA("CasePromoteMethodEmbeddedGen", "0\n");
});

test("fields promote through an embedded pointer to a generic instance", async () => {
	await runGenAllA("CasePromoteFieldEmbeddedPtrGen", "x\n");
});

test("methods promote through two levels of embedding", async () => {
	await runGenAllA("CasePromoteTwoLevels", "1\n");
});

test("generic integer arithmetic truncates and wraps for the instantiated type", async () => {
	await runGenAllA(
		"CaseGenIntArithWrap",
		"4 0\n255 127 4294967295\n-3 -2147483648 128\n",
	);
});

test("generic compound assignment, increments and 64-bit arithmetic wrap", async () => {
	await runGenAllA(
		"CaseGenCompound64Wrap",
		"32 44 105\n18446744073709551615 9223372036854775807\n",
	);
});

test("generic float arithmetic is unchanged", async () => {
	await runGenAllA("CaseGenFloatArithUnchanged", "4.5 4\n");
});

const runGenProgC = lazyProgramSuite(`package main

import "fmt"

type Color int
func (c Color) String() string { return "col" }

type Cs []int
func (c Cs) String() string { return "cs" }

func SStr[T fmt.Stringer](x T) string { return x.String() }

func CaseConstraintMethodNamedNonStruct() {
	fmt.Println(SStr(Color(2)), SStr(Cs{1}))
}

type NM interface {
	~int
	comparable
}
func hNMComp[T NM](x T) T { return x }

func CaseIfaceIntComparable() {
	println(hNMComp(3))
}

type CS interface {
	comparable
	~int | ~string
}
func sameCS[T CS](a, b T) bool { return a == b }

func CaseIfaceComparableIntString() {
	println(sameCS(1, 1), sameCS("a", "b"))
}

type CM interface {
	comparable
	M()
}
type TM struct{ n int }
func (TM) M() {}
func eqCM[V CM](a, b V) bool { return a == b }

func CaseIfaceComparableMethod() {
	println(eqCM(TM{1}, TM{1}))
}

func main() {}
`);

test("a constraint method is callable on named non-struct type arguments", async () => {
	await runGenProgC("CaseConstraintMethodNamedNonStruct", "col cs\n");
});

section("Generics — constraints referencing later type parameters");

test("a constraint may reference a type parameter declared later", async () => {
	await runGenAllA("CaseConstraintLaterTypeParam", "7\n");
});

section("Generics — constraint interfaces outside constraints");

function constraintErrorsOn(target, src) {
	if (target === "wasm") return compileWasm(src).errors ?? [];
	return compile(src, { target }).errors ?? [];
}

const CONSTRAINT_PRELUDE = "package main\ntype N interface{ ~int | ~string }\n";
const CONSTRAINT_USES = [
	[
		"a var of constraint type",
		`${CONSTRAINT_PRELUDE}func main() {\n\tvar x N\n\t_ = x\n}`,
		"cannot use type N outside a type constraint",
	],
	[
		"a package-level var of constraint type",
		`${CONSTRAINT_PRELUDE}var x N\nfunc main() { _ = x }`,
		"cannot use type N outside a type constraint",
	],
	[
		"a struct field of constraint type",
		`${CONSTRAINT_PRELUDE}type S struct{ F N }\nfunc main() { _ = S{} }`,
		"cannot use type N outside a type constraint",
	],
	[
		"a struct field naming a constraint declared later",
		"package main\ntype S struct{ F N }\ntype N interface{ ~int | ~string }\nfunc main() { _ = S{} }",
		"cannot use type N outside a type constraint",
	],
	[
		"a param of constraint type",
		`${CONSTRAINT_PRELUDE}func f(n N) {}\nfunc main() {}`,
		"cannot use type N outside a type constraint",
	],
	[
		"a result of constraint type",
		`${CONSTRAINT_PRELUDE}func f() N { panic(0) }\nfunc main() {}`,
		"cannot use type N outside a type constraint",
	],
	[
		"a constraint embedding a type set",
		"package main\ntype N interface{ ~int | ~string }\ntype E interface{ N }\nfunc main() {\n\tvar x E\n\t_ = x\n}",
		"cannot use type E outside a type constraint",
	],
	[
		"a var of type comparable",
		"package main\nfunc main() {\n\tvar c comparable\n\t_ = c\n}",
		"cannot use type comparable outside a type constraint",
	],
];

for (const [name, src, want] of CONSTRAINT_USES) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} is rejected (${target})`, () => {
			assertErrorContains(constraintErrorsOn(target, src), want);
		});
	}
}

test("constraint interfaces stay valid in constraint positions", async () => {
	await runGenAllA("CaseConstraintIfacesValid", "3 s 4 true\n");
});

section("comparable embedded in a constraint interface");

test("interface{ ~int; comparable } constrains a type parameter", async () => {
	await runGenProgC("CaseIfaceIntComparable", "3\n");
});

test("interface{ comparable; ~int | ~string } constrains a type parameter", async () => {
	await runGenProgC("CaseIfaceComparableIntString", "true false\n");
});

test("interface{ comparable; M() } allows == in the body", async () => {
	await runGenProgC("CaseIfaceComparableMethod", "true\n");
});

for (const [name, src, want] of [
	[
		"[]int against interface{ comparable; ~[]int }",
		"package main\ntype CS interface {\n\tcomparable\n\t~[]int\n}\nfunc h[T CS](x T) T { return x }\nfunc main() { _ = h([]int{}) }",
		"does not satisfy",
	],
	[
		"a var of type interface{ comparable }",
		"package main\nfunc main() {\n\tvar x interface{ comparable }\n\t_ = x\n}",
		"outside a type constraint",
	],
	[
		"a var of a named interface embedding comparable",
		"package main\ntype C interface {\n\tcomparable\n\tM()\n}\nfunc main() {\n\tvar x C\n\t_ = x\n}",
		"outside a type constraint",
	],
]) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} is rejected (${target})`, () => {
			assertErrorContains(constraintErrorsOn(target, src), want);
		});
	}
}

section("Explicit func type arguments");

const runGenAllB = lazyAllTargetsSuite(`package main

import "fmt"

func mkFuncM[V any]() any { return map[string]V{} }
func zeroFuncM[V any]() V {
	var z V
	return z
}

func CaseExplicitFuncTypeArgInst() {
	w := mkFuncM[func(int)]()
	_, ok := w.(map[string]int)
	println(ok, zeroFuncM[func(int)]() == nil)
}

func pairKV[K comparable, V any]() int {
	var m map[K]V
	var s []V
	return len(m) + len(s)
}

func CaseFuncTypeArgsSeveralParams() {
	println(pairKV[string, func(int) bool](), pairKV[int, func()]())
}

func oneIdx() int { return 1 }

func CaseIndexByCalledFuncLit() {
	a := []int{10, 20, 30}
	m := map[int]string{1: "one"}
	println(a[oneIdx()], m[func() int { return 1 }()], a[func() int { return 2 }()])
}

func arrV[V any](a [2]V) any { return a }

func CaseArrInferTwoTypes() {
	fmt.Printf("%T %v\\n", arrV([2]int{1, 2}), arrV([2]int{1, 2}))
	fmt.Printf("%T %v\\n", arrV([2]string{"a", "b"}), arrV([2]string{"a", "b"}))
}

func nestA[V any](a [2][2]V) any { return a }
func ptrA[V any](a *[2]V) any   { return a }
func slA[V any](a [2][]V) any   { return a }
func firstA[V any](a [2]V) V    { return a[0] }

func CaseArrInferNestedPtrSlice() {
	x := [2]int{5, 6}
	fmt.Printf("%T\\n", nestA([2][2]int{}))
	fmt.Printf("%T\\n", ptrA(&x))
	fmt.Printf("%T\\n", slA([2][]int{}))
	fmt.Println(firstA([2]string{"a", "b"}), firstA(x))
}

type IntSet2 interface{ ~int | ~int64 }
type MyInt2 int

func at2[T ~int](s []string, i T) string               { return s[i] }
func small2[T ~int | ~uint8](s []string, i T) []string { return s[:i] }
func mk2[T IntSet2](n T) int                           { return len(make([]int, n)) + cap(make([]int, 0, n)) }
func keyed2[K comparable, V any](m map[K]V, k K) V     { return m[k] }
func elem2[T any](xs []T, i int) T                     { return xs[i] }

func CaseIntegerTypeSetsIndexSize() {
	s := []string{"a", "b", "c"}
	fmt.Println(at2(s, MyInt2(1)), small2(s, uint8(2)), mk2(MyInt2(3)), mk2(2))
	fmt.Println(keyed2(map[string]int{"x": 7}, "x"), keyed2(map[any]int{1.5: 8}, 1.5))
	fmt.Println(elem2([]string{"p", "q"}, 1))
}

type Int64Set interface{ ~int | ~int64 | ~uint64 }

func mk64[T Int64Set](n T) int               { return len(make([]int, n)) }
func mkCap64[T Int64Set](n T) int            { return cap(make([]int, 0, n)) }
func mkMap64[T Int64Set](n T) int            { return len(make(map[string]int, n)) }
func at64[T Int64Set](s []string, n T) string { return s[n] }
func hi64[T Int64Set](s []string, n T) []string { return s[:n] }
func lo64[T Int64Set](s []string, n T) []string { return s[n:] }
func both64[T Int64Set](s []string, n T) []string { return s[n-1 : n+1 : n+1] }
func str64[T Int64Set](s string, n T) byte   { return s[n] }

func CaseInt64TypeParamSizeIndex() {
	s := []string{"a", "b", "c", "d"}
	fmt.Println(mk64(int64(3)), mk64(uint64(2)), mk64(4))
	fmt.Println(mkCap64(int64(3)), mkCap64(uint64(2)), mkCap64(4))
	fmt.Println(mkMap64(int64(3)), mkMap64(uint64(2)), mkMap64(4))
	fmt.Println(at64(s, int64(1)), at64(s, uint64(2)), at64(s, 3))
	fmt.Println(hi64(s, int64(1)), hi64(s, uint64(2)), hi64(s, 3))
	fmt.Println(lo64(s, int64(1)), lo64(s, uint64(2)), lo64(s, 3))
	fmt.Println(both64(s, int64(2)), both64(s, uint64(3)), both64(s, 1))
	fmt.Println(str64("xyz", int64(1)), str64("xyz", uint64(2)), str64("xyz", 0))
}

type SUnion interface{ ~int }
type UUnion interface{ ~uint }
type IUnion interface{ SUnion | UUnion }
type VUnion interface{ IUnion | ~string }
type MyIntUnion int

func fUnion[T IUnion](x T) T       { return x }
func gUnion[T VUnion](x T) T       { return x }
func hUnion[T ~int | ~uint](x T) T { return x }

func CaseUnionNamedInterfaces() {
	fmt.Println(fUnion(1), fUnion(uint(2)), fUnion(MyIntUnion(3)))
	fmt.Println(gUnion(4), gUnion(uint(5)), gUnion("six"), hUnion(7), hUnion(uint(8)))
}

type BoxAnon[T any] struct{ V T }
type OuterAnon[T any] struct{ B T }

func CaseAnonStructDistinct() {
	a := BoxAnon[struct{ X int }]{}
	b := BoxAnon[struct{ S string }]{}
	println(a.V.X, b.V.S)
}

func CaseAnonStructNested() {
	a := OuterAnon[BoxAnon[struct{ X int }]]{}
	b := OuterAnon[BoxAnon[struct{ S string }]]{}
	println(a.B.V.X, b.B.V.S)
}

func main() {}
`);

const runGenJsMid = lazyOutputSuite(
	`package main

import "fmt"

func mk[V any]() any                  { return map[string]V{} }
func pair[K comparable, V any]() any { return map[K]V{} }

func CaseExplicitFuncTypeName() {
	w := mk[func(int)]()
	fmt.Printf("%T\\n", w)
}

func CaseFuncTypeArgsSeveralParamsJs() {
	fmt.Printf("%T\\n", mk[func(int) string]())
	fmt.Printf("%T\\n", pair[string, func(int) bool]())
	fmt.Printf("%T\\n", pair[int, func()]())
}

func main() {}
`,
	{ targets: ["js", "both"] },
);

test("an explicit func type argument instantiates a generic function", async () => {
	await runGenAllB("CaseExplicitFuncTypeArgInst", "false true\n");
});

test("an explicit func type argument keeps its type name", async () => {
	await runGenJsMid("CaseExplicitFuncTypeName", "map[string]func(int)\n");
});

test("func type arguments with results and several parameters instantiate", async () => {
	await runGenJsMid(
		"CaseFuncTypeArgsSeveralParamsJs",
		"map[string]func(int) string\nmap[string]func(int) bool\nmap[int]func()\n",
	);
});

test("func type arguments with several parameters compile on every target", async () => {
	await runGenAllB("CaseFuncTypeArgsSeveralParams", "0 0\n");
});

test("an index by a called func literal still indexes", async () => {
	await runGenAllB("CaseIndexByCalledFuncLit", "20 one 30\n");
});

section("Generics — type arguments inferred from array parameters");

test("arr[V](a [2]V) infers V from [2]int and [2]string", async () => {
	await runGenAllB("CaseArrInferTwoTypes", "[2]int [1 2]\n[2]string [a b]\n");
});

test("V is inferred through nested, pointer and slice-of-array forms", async () => {
	await runGenAllB(
		"CaseArrInferNestedPtrSlice",
		"[2][2]int\n*[2]int\n[2][]int\na 5\n",
	);
});

for (const target of ["js", "both", "wasm"]) {
	const gen = `package main

import "fmt"

func arr[V any](a [2]V) any { return a }

func main() {
	fmt.Println(arr(ARG))
}
`;
	const errs = (arg) => {
		const src = gen.replace("ARG", arg);
		return (
			(target === "wasm" ? compileWasm(src) : compile(src, { target }))
				.errors ?? []
		);
	};
	test(`an array of the wrong length is rejected (${target})`, () => {
		assertErrorContains(
			errs("[3]int{}"),
			"(value of type [3]int) as [2]int value in argument",
		);
	});
	test(`a slice for an array parameter is rejected (${target})`, () => {
		assertErrorContains(errs("[]int{1, 2}"), "Cannot infer type arguments");
	});
}

section(
	"Generics — type-parameter index and size operands need integer type sets",
);

{
	const operandProgram = (
		constraintDecl,
		constraint,
		use,
		call,
	) => `package main

import "fmt"

${constraintDecl}
func f[T ${constraint}](i T) {
	s := []int{1, 2, 3}
	_ = s
	${use}
}

func main() {
	${call}
	fmt.Println("ok")
}
`;
	const NON_INT_USES = [
		"_ = s[i]",
		"_ = s[:i]",
		"_ = make([]int, i)",
		"_ = make(map[string]int, i)",
	];
	for (const [name, decl, constraint, arg] of [
		["any", "", "any", "1"],
		["comparable", "", "comparable", "1"],
		["fmt.Stringer", "", "fmt.Stringer", "nil"],
		["~int | ~string", "", "~int | ~string", "1"],
		["~float64", "", "~float64", "1.5"],
		[
			"a named interface with ~float64",
			"type F interface{ ~float64 }",
			"F",
			"1.5",
		],
	]) {
		for (const use of NON_INT_USES) {
			for (const target of ["js", "wasm"]) {
				for (const called of [true, false]) {
					test(`[T ${name}] ${use} is rejected, ${called ? "called" : "never called"} (${target})`, () => {
						const src = operandProgram(
							decl,
							constraint,
							use,
							called ? `f(${arg})` : "",
						);
						const { errors } =
							target === "wasm" ? compileWasm(src) : compile(src, { target });
						assertErrorContains(errors ?? [], "must be integer");
					});
				}
			}
		}
	}

	test("a non-integer type-parameter index reports once when instantiated on wasm", () => {
		const { errors } = compileWasm(
			operandProgram("", "~float64", "_ = s[i]", "f(1.5)"),
		);
		const n =
			(errors ?? [])
				.map((e) => e.message)
				.join("\n")
				.split("must be integer").length - 1;
		assertEqual(n, 1);
	});

	test("integer type sets index and size (js, both, wasm)", async () => {
		await runGenAllB("CaseIntegerTypeSetsIndexSize", "b [a b] 6 4\n7 8\nq\n");
	});
}

section("Generics — 64-bit type-parameter index and size operands");

test("an int64 or uint64 type-parameter make size, index and bound run (js, both, wasm)", async () => {
	await runGenAllB(
		"CaseInt64TypeParamSizeIndex",
		"3 2 4\n3 2 4\n0 0 0\nb c d\n[a] [a b] [a b c]\n[b c d] [c d] [d]\n[b c] [c d] [a b]\n121 122 120\n",
	);
});

section("Generics — union constraints with named-interface terms");

const UNION_DECLS = `type S interface{ ~int }
type U interface{ ~uint }
type I interface{ S | U }
type V interface{ I | ~string }
type MyInt int

func f[T I](x T) T { return x }
func g[T V](x T) T { return x }
func h[T ~int | ~uint](x T) T { return x }
`;

test("a union of named interfaces accepts a type from any term (js, both, wasm)", async () => {
	await runGenAllB("CaseUnionNamedInterfaces", "1 2 3\n4 5 six 7 8\n");
});

for (const target of ["js", "both", "wasm"]) {
	for (const [name, call] of [
		["a string for a union of named interfaces", 'f("a")'],
		["a float for a union of named interfaces", "f(1.5)"],
		["an int8 for a union of named interfaces", "f(int8(1))"],
		["a float for a nested named union", "g(1.5)"],
		["a string for a ~int | ~uint union", 'h("a")'],
	]) {
		test(`${name} does not satisfy the constraint (${target})`, () => {
			const src = `package main

${UNION_DECLS}
func main() { ${call} }
`;
			const { errors } =
				target === "wasm" ? compileWasm(src) : compile(src, { target });
			assertErrorContains(errors ?? [], "does not satisfy constraint");
		});
	}
}

section("Generic instances over anonymous struct type arguments");

test("distinct anonymous struct arguments give distinct instances", async () => {
	await runGenAllB("CaseAnonStructDistinct", "0 \n");
});

test("nested generics keep anonymous struct arguments apart", async () => {
	await runGenAllB("CaseAnonStructNested", "0 \n");
});

const runGenAllC = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"slices"
)

type Box[T any] struct{ V T }

func CaseAnonStructSharedInstance() {
	a := Box[struct{ X int }]{}
	a = Box[struct{ X int }]{V: struct{ X int }{3}}
	var b Box[struct{ X int }] = a
	println(a.V.X, b.V.X)
}

func CaseAnonStructDiffFieldNames() {
	a := Box[struct{ X int }]{}
	b := Box[struct{ Y int }]{}
	println(a.V.X, b.V.Y)
}

type S struct{ X int }
func fNewS[S any](v S) *S { return new(S) }

type __S struct{ X int }
func fNew__S[__S any](v __S) *__S { return new(__S) }

func CaseNewTypeParamS() {
	fmt.Println(*fNewS[int](3))
	fmt.Println(*fNewS[S](S{}))
}

func CaseNewTypeParam__S() {
	fmt.Println(*fNew__S[int](3))
	fmt.Println(*fNew__S[__S](__S{}))
}

func CaseNewTypeParamAnonStruct() {
	println(fNewS[struct{ X int }](struct{ X int }{}).X)
}

func CaseSlicesSortValue() {
	xs := []int{2, 1}
	f := slices.Sort[[]int]
	f(xs)
	fmt.Println(xs)
}

func ZSlice[S ~[]E, E any](s S) E {
	var z E
	return z
}

func CasePartialGenInferredElem() {
	f := ZSlice[[]int]
	println(f([]int{3}))
}

func CaseSlicesIndexValue() {
	f := slices.Index[[]int]
	fmt.Println(f([]int{4, 5}, 5))
}

func FirstSlice[S ~[]E, E any](s S) E { return s[0] }

func CaseFullAndPartialSliceVals() {
	xs := []int{2, 1}
	g := slices.Sort[[]int, int]
	g(xs)
	f := FirstSlice[[]int]
	fmt.Println(xs, f(xs))
}

func OuterSort[S ~[]E, E int | string](xs S) {
	f := slices.Sort[S]
	f(xs)
}

func OuterZ[S ~[]E, E any](xs S) E {
	f := ZSlice[S]
	return f(xs)
}

func CaseGenFuncValEnclosingTypeParam() {
	xs := []int{2, 1}
	OuterSort(xs)
	fmt.Println(xs, OuterZ([]int{5}))
}

func main() {}
`);

test("the same anonymous struct written twice shares one instance", async () => {
	await runGenAllC("CaseAnonStructSharedInstance", "3 3\n");
});

test("anonymous structs differing in field name stay distinct", async () => {
	await runGenAllC("CaseAnonStructDiffFieldNames", "0 0\n");
});

section("Generics — new of a type parameter");

test("new(T) of a type parameter named S like a package struct", async () => {
	await runGenAllC("CaseNewTypeParamS", "0\n{0}\n");
});

test("new(T) of a type parameter named __S like a package struct", async () => {
	await runGenAllC("CaseNewTypeParam__S", "0\n{0}\n");
});

test("new(T) of a type parameter instantiated with an anonymous struct", async () => {
	await runGenAllC("CaseNewTypeParamAnonStruct", "0\n");
});

section(
	"Generics — instantiated function values infer constraint type parameters",
);

test("R9.3 slices.Sort[[]int] as a value sorts", async () => {
	await runGenAllC("CaseSlicesSortValue", "[1 2]\n");
});

test("R9.9 partially instantiated user generic keeps the inferred element type", async () => {
	await runGenAllC("CasePartialGenInferredElem", "0\n");
});

test("R9.10 slices.Index[[]int] as a value finds the element", async () => {
	await runGenAllC("CaseSlicesIndexValue", "1\n");
});

test("fully instantiated slices.Sort[[]int, int] and partial First[[]int] still work", async () => {
	await runGenAllC("CaseFullAndPartialSliceVals", "[1 2] 1\n");
});

section("Generics — review fixes: func values, operators on type parameters");

test("generic func value over an enclosing type parameter infers its element", async () => {
	await runGenAllC("CaseGenFuncValEnclosingTypeParam", "[1 2] 0\n");
});

test("&& on a ~bool type parameter has the type parameter's type", () => {
	const { errors } = compile(`package main

func F[T ~bool](a, b T) T {
	return a && b
}

func main() {
	_ = F(true, false)
}
`);
	assert(errors.length === 0, errors.map((e) => e.message ?? e).join("\n"));
});

test("shift of a concrete operand by an integer type parameter is valid", () => {
	const { errors } = compile(`package main

func F[T ~uint](x int, s T) int {
	return x << s
}

func main() {
	_ = F(1, uint(2))
}
`);
	assert(errors.length === 0, errors.map((e) => e.message ?? e).join("\n"));
});

test("== on comparable, ordered and nil-comparable type parameters stays valid", () => {
	const { errors } = compile(`package main

import "cmp"

func A[T comparable](a, b T) bool { return a == b }
func B[T cmp.Ordered](a, b T) bool { return a != b }
func C[T ~[]int](a T) bool { return a == nil }
func D[T interface {
	comparable
	M()
}](a, b T) bool {
	return a == b
}

func main() {
	_ = A(1, 2)
	_ = B(1, 2)
	_ = C([]int{})
}
`);
	assert(errors.length === 0, errors.map((e) => e.message ?? e).join("\n"));
});

section("Generics — operands of type-parameter operators");

const runGenAllD1 = lazyAllTargetsSuite(`package main

import "fmt"

func FSh[T ~uint8](s T) int { return 1 << s }
func GSh[T ~uint](s T) {
	x := 1 << s
	fmt.Printf("%T %v\\n", x, x)
}
func HSh[T ~uint](s T) int { return 1.0 << s }

func CaseUntypedConstShiftedByTypeParam() {
	fmt.Println(FSh(uint8(10)))
	GSh(uint(4))
	fmt.Println(HSh(uint(3)))
}

func A64[T ~uint64](s T) {
	x := 1 << s
	println(x+1, x == 1024, 1<<s == 1024)
}
func B64[T ~uint64](s T) int             { return 1 << s }
func C64[T ~uint64](s T) int             { var x int = 1 << s; return (1 << s) + x }
func D64[T ~uint | ~uint64](s T) int     { return 1 << s }
func E64[T ~uint64](s T) int             { a := 1; b := a << s; a <<= s; return a + b }
func F64[T ~uint64](s T) int32           { var x int32 = 1 << s; return x }

func CaseShift64BitCount() {
	A64(uint64(10))
	println(B64(uint64(10)), C64(uint64(10)), D64(uint64(10)), D64(uint(10)), E64(uint64(10)), F64(uint64(10)))
	var a int32 = 1
	var c int64 = 3
	var u uint64 = 4
	println(a<<c, 1<<u)
}

func tryShift(name string, f func()) {
	defer func() { fmt.Println(name, recover()) }()
	f()
}
func GNeg[T ~int32](s T) int32 { var x int32 = 1 << s; return x }
func HNeg[T ~int](s T) int     { return 1 << s }
func LNeg[T ~int](s T) int     { a := 1; a <<= s; return a }

func CaseNegativeShiftPanics() {
	fmt.Println(GNeg(int32(10)), HNeg(10), LNeg(10))
	tryShift("G", func() { GNeg(int32(-1)) })
	tryShift("H", func() { HNeg(-1) })
	tryShift("L", func() { LNeg(-1) })
}

type S[T any] struct{ X T }
func (s S[T]) SM() T { return s.X }
type W[T any] S[T]
func (w W[T]) Get() T       { return w.X }
func (w *W[T]) Set(v T)     { w.X = v }
func (w *W[T]) IsNil() bool { return w == nil }

type Getter interface{ Get() int }
type Niler interface{ IsNil() bool }

func CaseGenDefinedOverStructFields() {
	var w W[int]
	w.X = 42
	fmt.Println(w.X)
	p := &w
	p.X = 7
	fmt.Println(w.X)
	v := W[int]{X: 3}
	v.X++
	fmt.Println(v.X, v)
	ws := []W[int]{{X: 1}}
	ws[0].X = 5
	fmt.Println(ws[0].X)
}

func CaseGenDefinedOverStructMethods() {
	w := W[int]{X: 3}
	w.Set(9)
	var g Getter = w
	println(w.Get(), g.Get())
	s := S[int]{X: 1}
	w2 := W[int](s)
	w2.X = 2
	println(s.X, w2.Get(), S[int](w2).SM())
	var a any = w2
	_, ok := a.(S[int])
	_, ok2 := a.(W[int])
	println(ok, ok2)
	var p *W[int]
	var n Niler = p
	println(n != nil, n.IsNil())
	var b any = []W[int]{{X: 1}, {X: 2}}
	println(b.([]W[int])[1].X)
}

func main() {}
`);

test("R11.4 an untyped constant shifted by a type parameter keeps its untyped type", async () => {
	await runGenAllD1("CaseUntypedConstShiftedByTypeParam", "1024\nint 16\n8\n");
});

test("R11.4 a shift by a 64-bit type-parameter count runs on every target", async () => {
	await runGenAllD1(
		"CaseShift64BitCount",
		"1025 true true\n1024 2048 1024 1024 2048 1024\n8 16\n",
	);
});

test("R11.4 a negative type-parameter shift count panics", async () => {
	await runGenAllD1(
		"CaseNegativeShiftPanics",
		"1024 1024 1024\nG runtime error: negative shift amount\nH runtime error: negative shift amount\nL runtime error: negative shift amount\n",
	);
});

test("R14.1 fields of a generic type declared over a struct type", async () => {
	await runGenAllD1("CaseGenDefinedOverStructFields", "42\n7\n4 {4}\n5\n");
});

test("R14.1 methods of a generic type declared over a struct type", async () => {
	await runGenAllD1(
		"CaseGenDefinedOverStructMethods",
		"9 9\n1 2 2\nfalse true\ntrue true\n2\n",
	);
});

test("defined types over another package's struct get a class", async () => {
	for (const target of ["js", "both", "wasm"]) {
		const directive = target === "js" ? "" : `//gofront:target ${target}\n`;
		const { lines } = await compileHybridProject({
			"sub/sub.go": `${target === "js" ? "" : "//gofront:target both\n"}package sub

type S struct{ X int }
`,
			"main.go": `${directive}package main

import (
	"fmt"
	"./sub"
)

type W[T any] sub.S
type V sub.S

func (w W[T]) Get() int { return w.X }
func (v V) Get() int    { return v.X }

func main() {
	w := W[int]{X: 5}
	w.X++
	v := V(sub.S{X: 2})
	var a any = W[string](sub.S{X: 3})
	_, ok1 := a.(W[string])
	_, ok2 := a.(W[int])
	fmt.Println(w.X, w, w.Get(), v, v.Get(), ok1, ok2)
}
`,
		});
		assertEqual(lines.join("\n"), "6 {6} 6 {2} 2 true false", target);
	}
});

const runGenAllD2 = lazyAllTargetsSuite(`package main

import "fmt"

type SD[A, B any] struct {
	X A
	Y B
}
type WD[A, B any] SD[B, A]
type VD[A, B any] SD[A, int]
type PD struct{ X string }
type QD[T any] PD

func convW[T any](s SD[string, T]) any { return WD[T, string](s) }

func CaseConvertStructToGenDefType() {
	var a any = WD[int, string](SD[string, int]{X: "a", Y: 1})
	_, ok1 := a.(WD[int, string])
	_, ok2 := a.(WD[string, int])
	fmt.Println(ok1, ok2)
	var b any = VD[string, bool](SD[string, int]{X: "b"})
	_, ok3 := b.(VD[string, bool])
	_, ok4 := b.(VD[string, int])
	fmt.Println(ok3, ok4)
	var c any = QD[string](PD{X: "c"})
	_, ok5 := c.(QD[string])
	_, ok6 := c.(QD[int])
	fmt.Println(ok5, ok6)
	w := WD[int, string](SD[string, int]{X: "d", Y: 2})
	var d any = SD[string, int](w)
	_, ok7 := d.(SD[string, int])
	_, ok8 := d.(SD[int, string])
	fmt.Println(ok7, ok8)
	e := convW[bool](SD[string, bool]{X: "e", Y: true})
	_, ok9 := e.(WD[bool, string])
	_, ok10 := e.(WD[string, bool])
	fmt.Println(ok9, ok10)
	fmt.Println(a, b, c, d, e)
}

type Phantom[T any] struct{ X int }
type SameUnder[A, B any] struct {
	X int
	Y string
}

func convPhantom[T any](p Phantom[int]) any { return Phantom[T](p) }

func CaseConvertBetweenInstantiations() {
	var a any = Phantom[string](Phantom[int]{X: 42})
	_, ok1 := a.(Phantom[string])
	_, ok2 := a.(Phantom[int])
	fmt.Println(ok1, ok2)
	var b any = QD[int](QD[string]{X: "c"})
	_, ok3 := b.(QD[int])
	_, ok4 := b.(QD[string])
	fmt.Println(ok3, ok4)
	var c any = SameUnder[bool, float64](SameUnder[int, string]{X: 1, Y: "hi"})
	_, ok5 := c.(SameUnder[bool, float64])
	_, ok6 := c.(SameUnder[int, string])
	fmt.Println(ok5, ok6)
	d := convPhantom[bool](Phantom[int]{X: 7})
	_, ok7 := d.(Phantom[bool])
	_, ok8 := d.(Phantom[int])
	fmt.Println(ok7, ok8)
	fmt.Println(a, b, c, d)
}

type NumTP interface{ ~int | ~float64 }
type StrTP interface{ ~string | ~[]byte }
type NamerTP interface{ Name() string }
type NTP struct{}
func (NTP) Name() string { return "n" }

func sameTP[T any](t T) T              { var u T = t; return u }
func zeroTP[T any]() (z T)             { return z }
func oneTP[T NumTP]() T                { return 1 }
func convTP[T NumTP](n int) T          { return T(n) }
func strTP[T StrTP](t T) string        { return string(t) }
func boxTP[T any](t T) any             { return t }
func nameTP[T NamerTP](t T) NamerTP    { return t }
func sliceTP[S ~[]int](s S) []int      { return s }
func fromSliceTP[S ~[]int]() S         { var s S = []int{1, 2}; return s }
func ptrTP[T any](p *T) *T             { return (*T)(p) }
func nilOfTP[P ~*int]() P              { return nil }

func CaseValuesOfTypeParam() {
	x := 4
	fmt.Println(sameTP(3), zeroTP[int](), oneTP[float64](), convTP[float64](2))
	fmt.Println(strTP("ab"), boxTP(3), nameTP(NTP{}).Name())
	fmt.Println(sliceTP([]int{1}), fromSliceTP[[]int](), *ptrTP(&x), nilOfTP[*int]() == nil)
}

type NC interface{ M() int }
type AC struct{}
func (AC) M() int { return 3 }

func callC[T NC](t T) int                { return t.M() }
func sumC[S ~[]int](s S) int             { t := 0; for _, v := range s { t += v }; return t }
func cntC[T ~int](n T)                   { for i := range n { fmt.Print(i, " ") }; fmt.Println() }

func CaseRangeAndMethodThroughConstraint() {
	fmt.Println(callC(AC{}), sumC([]int{2, 3}))
	cntC(3)
}

type SDeref struct{ X int }
func (s SDeref) M() int { return s.X }
func fDeref[T ~*SDeref](t T) int { return (*t).X + (*t).M() }

func CaseDerefPtrCoreType() {
	s := SDeref{42}
	println(fDeref(&s))
}

type MySt struct{ X int }
type SliceAlias[E any] = []E

func FApprox[S ~struct{ X E }, E any](s S) E { var z E; return z }
func GApprox[T ~SliceAlias[int]](t T) int    { return len(t) }

func CaseStructApproxAliasTerms() {
	f := FApprox[MySt]
	println(f(MySt{1}), GApprox([]int{1}))
}

type SA struct{ A int }
func FIsect[T interface{ ~int | ~string; ~int }](a, b T) T { return a + b }
func GIsect[X ~[]E, E any](x X) int                         { return len(x) }
func HIsect[M ~map[K]V, K comparable, V any](m M) int       { return len(m) }
func PIsect[T ~struct{ A int }](t T) int                    { return 1 }

func CaseValidApproxAndIntersected() {
	println(FIsect(1, 2), GIsect([]int{1, 2}), HIsect(map[string]int{"a": 1}), PIsect(SA{1}))
}

type SM struct{ v int }
func (s SM) M() int { return s.v }
type PSM struct{ v int }
func (p *PSM) M() int { return p.v }
type MyIntM int
func (m MyIntM) M() int { return int(m) }

func callN(n NC) int {
	fn := NC.M
	return NC.M(n) + fn(n)
}
func callT[T NC](t T) int {
	g := T.M
	return T.M(t) + g(t)
}
func callNilN() (panicked bool) {
	defer func() {
		if recover() != nil {
			panicked = true
		}
	}()
	var n NC
	_ = NC.M(n)
	return false
}

func CaseIfaceAndTypeParamMethodExprs() {
	s := SM{v: 9}
	ps := &PSM{v: 7}
	mi := MyIntM(5)
	println(callN(s), callN(ps), callN(mi))
	println(callT(s), callT(ps), callT(mi))
	println(callNilN())
}

func fShadow[T NC](t T) int {
	res := T.M(t)
	{
		T := struct{ M int }{M: 5}
		res += T.M
	}
	{
		T := SM{v: 3}
		res += T.M()
	}
	{
		T := t
		res += T.M()
	}
	g := (T).M
	res += g(t)
	return res
}

func CaseShadowedTypeParamLocalMethodExpr() {
	println(fShadow(SM{v: 10}))
}

func main() {}
`);

test("converting a struct to a generic defined type tags the target's instantiation", async () => {
	await runGenAllD2(
		"CaseConvertStructToGenDefType",
		"true false\ntrue false\ntrue false\ntrue false\ntrue false\n{a 1} {b 0} {c} {d 2} {e true}\n",
	);
});

test("converting between instantiations of one generic type tags the target's", async () => {
	await runGenAllD2(
		"CaseConvertBetweenInstantiations",
		"true false\ntrue false\ntrue false\ntrue false\n{42} {c} {1 hi} {7}\n",
	);
});

// R12: a builtin's operand in a generic body is checked against the type
// set once, at the definition; instantiating the function (wasm
// monomorphisation) adds no second error and no internal compiler error.
const R12_BUILTINS = [
	["len(v)", "_ = len(v)", "for built-in len"],
	["cap(v)", "_ = cap(v)", "for cap"],
	["clear(v)", "clear(v)", "cannot clear v"],
	["delete(v, 1)", "delete(v, 1)", "is not a map"],
	[
		"append(v, 1)",
		"_ = append(v, 1)",
		"invalid append: argument must be a slice",
	],
	["copy(v, v)", "copy(v, v)", "invalid copy: argument must be a slice"],
	["min(v, v)", "_ = min(v, v)", "cannot be ordered"],
	["max(v, v)", "_ = max(v, v)", "cannot be ordered"],
];

for (const [name, stmt, msg] of R12_BUILTINS) {
	test(`R12 ${name} with T any is one error per definition on every target`, () => {
		const src = `package main

func F[T any](v T) {
	${stmt}
}

func main() {
	F(map[int]int{})
	F([]int{})
}
`;
		for (const target of ["js", "both", "wasm"]) {
			const { errors } = compile(src, { target });
			assertEqual(errors.length, 1);
			assertEqual(errors[0].line, 4);
			assertErrorContains(errors, `v (variable of type T constrained by any)`);
			assertErrorContains(errors, msg);
		}
	});
}

// ═════════════════════════════════════════════════════════════
// Values of type-parameter type
// ═════════════════════════════════════════════════════════════

section("Generics — values of type-parameter type");

const TYPE_PARAM_VALUE_REJECTS = [
	[
		"an int variable assigned to a type parameter",
		`func f[T any]() { var b int; var t T = b; _ = t }
func main() { f[int]() }`,
		"cannot use b (variable of type int) as T value in variable declaration",
	],
	[
		"a type parameter assigned to another",
		`func f[T, U any](t T) { var u U = t; _ = u }
func main() { f[int, int](1) }`,
		"cannot use t (variable of type T constrained by any) as U value in variable declaration",
	],
	[
		"an untyped constant returned as a type parameter of any constraint",
		`func f[T any]() T { return 1 }
func main() { f[int]() }`,
		"cannot use 1 (untyped int constant) as T value in return statement",
	],
	[
		"an untyped constant passed to a type parameter of any constraint",
		`func g[T any](t T) {}
func f[T any]() { g[T](1) }
func main() { f[int]() }`,
		"cannot use 1 (untyped int constant) as T value in argument",
	],
	[
		"a constant no type of the set represents",
		`func f[T ~int | ~float64]() { var t T = 1.5; _ = t }
func main() { f[int]() }`,
		"cannot use 1.5 (untyped float constant) as T value in variable declaration",
	],
	[
		"a type parameter assigned to a concrete type",
		`func f[T any](t T) { var b int = t; _ = b }
func main() { f(1) }`,
		"cannot use t (variable of type T constrained by any) as int value in variable declaration",
	],
	[
		"a forwarded call result of type-parameter type",
		`func g(a, b int) {}
func h[T any](f func() (T, int)) { g(f()) }
func main() { h(func() (int, int) { return 1, 2 }) }`,
		"cannot use f() (value of type T constrained by any) as int value in argument to g",
	],
	[
		"a pointer to a type parameter used as a pointer to an interface",
		`func f[T any](xs *T) { var p *any = xs; _ = p }
func main() { x := 1; f(&x) }`,
		"cannot use xs (variable of type *T) as *any value in variable declaration",
	],
	[
		"a type parameter converted to a type outside its set",
		`func f[T any](t T) string { return string(t) }
func main() { f(1) }`,
		"cannot convert t (variable of type T constrained by any) to type string",
	],
	[
		"a type parameter with a numeric set converted to bool",
		`func f[T ~int | ~float64](t T) bool { return bool(t) }
func main() { f(1) }`,
		"cannot convert int (in T) to type bool",
	],
	[
		"an interface value converted to a type parameter",
		`func f[T any](a any) T { return T(a) }
func main() { f[int](1) }`,
		"need type assertion",
	],
	[
		"a slice of a type parameter converted to a slice of another type",
		`func f[T any](xs []T) []uint { return []uint(xs) }
func main() { f([]int{1}) }`,
		"cannot convert xs (variable of type []T) to type []uint",
	],
	[
		"a slice of a generic struct converted to another instantiation",
		`type S[T any] struct{ X T }
func f[T any](s []S[T]) []S[int] { return []S[int](s) }
func main() { _ = f([]S[string]{{X: "a"}}) }`,
		"cannot convert s (variable of type []S[T]) to type []S[int]",
	],
	[
		"an array of a generic struct converted to another instantiation",
		`type S[T any] struct{ X T }
func f[T any](a [2]S[T]) [2]S[int] { return [2]S[int](a) }
func main() { _ = f([2]S[string]{}) }`,
		"cannot convert a (variable of type [2]S[T]) to type [2]S[int]",
	],
	[
		"a map of a generic struct converted to another instantiation",
		`type S[T any] struct{ X T }
func f[T any](m map[string]S[T]) map[string]S[int] { return map[string]S[int](m) }
func main() { _ = f(map[string]S[string]{}) }`,
		"cannot convert m (variable of type map[string]S[T]) to type map[string]S[int]",
	],
	[
		"a slice of an anonymous struct with a type parameter converted to a concrete one",
		`func f[T any](s []struct{ X T }) []struct{ X int } { return []struct{ X int }(s) }
func main() { _ = f([]struct{ X string }{}) }`,
		"cannot convert s (variable of type []struct",
	],
	[
		"an array of an anonymous struct with a type parameter converted to a concrete one",
		`func f[T any](a [2]struct{ X T }) [2]struct{ X int } { return [2]struct{ X int }(a) }
func main() { _ = f([2]struct{ X string }{}) }`,
		"cannot convert a (variable of type [2]struct",
	],
	[
		"a constant truncated by a type of the set",
		`func f[T ~int | ~float64]() T { return T(1.5) }
func main() { f[int]() }`,
		"cannot convert 1.5 (untyped float constant) to type T",
	],
];

for (const [name, body, msg] of TYPE_PARAM_VALUE_REJECTS) {
	test(`${name} is rejected on every target`, () => {
		for (const target of ["js", "both", "wasm"]) {
			const { errors } = compile(`package main\n${body}`, { target });
			assertErrorContains(errors, msg);
			if (msg.startsWith("cannot use f()"))
				assert(!errors.some((e) => String(e).includes("?:?")), "has position");
		}
	});
}

test("values of type-parameter type that Go accepts still compile", async () => {
	await runGenAllD2(
		"CaseValuesOfTypeParam",
		"3 0 1 2\nab 3 n\n[1] [1 2] 4 true\n",
	);
});

// ═════════════════════════════════════════════════════════════
// Type parameters through their core type
// ═════════════════════════════════════════════════════════════

section("Generics — core type of a type parameter");

const CORE_TYPE_REJECTS = [
	[
		"range over a float type parameter",
		`func f[T ~float64](x T) { for i := range x { _ = i } }
func main() { f(2.0) }`,
		"cannot range over x (variable of type T constrained by ~float64)",
	],
	[
		"range over a bool type parameter",
		`func f[T ~bool](x T) { for range x {} }
func main() { f(true) }`,
		"cannot range over x (variable of type T constrained by ~bool)",
	],
	[
		"range over a type parameter of any constraint",
		`func f[T any](x T) { for range x {} }
func main() { f(1) }`,
		"cannot range over x (variable of type T constrained by any)",
	],
	[
		"range over a type parameter with a mixed union",
		`func f[T ~[]int | ~string](x T) { for range x {} }
func main() { f("a") }`,
		"cannot range over x (variable of type T constrained by ~[]int | ~string)",
	],
	[
		"range over a type parameter whose core type is not an iterator",
		`func run[F ~func(int)](fn F) { for range fn {} }
func main() { run(func(int) {}) }`,
		"cannot range over func",
	],
	[
		"two iteration variables over a one-value iterator type parameter",
		`func f[A ~func(func(int) bool)](a A) { for i, v := range a { _, _ = i, v } }
func main() {}`,
		"too many loop variables (got 2, max 1)",
	],
	[
		"a field read of a type parameter with a struct core type",
		`func f[T ~struct{ X int }](t T) int { return t.X }
func main() { _ = f(struct{ X int }{1}) }`,
		"t.X undefined (type T has no field or method X)",
	],
	[
		"a field write through a type parameter with a struct core type",
		`func f[T ~struct{ X int }](mk func() T) { mk().X = 1 }
func main() {}`,
		"mk().X undefined (type T has no field or method X)",
	],
	[
		"a field read of a type parameter with a pointer core type",
		`type S struct{ X int }
func f[T interface{ *S }](t T) int { return t.X }
func main() {}`,
		"t.X undefined (type T has no field or method X)",
	],
	[
		"a method the constraint does not declare",
		`type N interface{ M() int }
func f[T N](t T) int { return t.Other() }
func main() {}`,
		"t.Other undefined (type T has no field or method Other)",
	],
];

for (const [name, body, msg] of CORE_TYPE_REJECTS) {
	test(`${name} is rejected on every target`, () => {
		for (const target of ["js", "both", "wasm"]) {
			const { errors } = compile(`package main\n${body}`, { target });
			assertErrorContains(errors, msg);
		}
	});
}

test("a type parameter ranges and calls methods through its constraint", async () => {
	await runGenAllD2("CaseRangeAndMethodThroughConstraint", "3 5\n0 1 2 \n");
});

test("dereferencing a value whose type parameter has a pointer core type", async () => {
	await runGenAllD2("CaseDerefPtrCoreType", "84\n");
});

// ═════════════════════════════════════════════════════════════
// Constraint type sets
// ═════════════════════════════════════════════════════════════

section("Generics — constraint type sets");

const TYPE_SET_REJECTS = [
	[
		"disjoint union elements leave an empty type set",
		`func F[T interface{ ~int; ~string }](a, b T) bool { return a < b }
func main() {}`,
		"type parameter T cannot use operator <",
	],
	[
		"~ over a defined type",
		`type MyInt int
func F[T ~MyInt](a T) T { return -a }
func main() {}`,
		"invalid use of ~ (underlying type of MyInt is int)",
	],
	[
		"~ over an interface",
		`func F[T ~error](a T) {}
func main() {}`,
		"invalid use of ~ (error is an interface)",
	],
	[
		"a type argument that is not a map for ~map[K]V",
		`func F[M ~map[K]V, K comparable, V any](m M) {}
func main() { F[int, int, int](1) }`,
		"int does not satisfy ~map[int]int",
	],
	[
		"an explicit non-slice argument for ~[]E",
		`func F[S ~[]E, E any](s S) {}
func main() { _ = F[int] }`,
		"S (type int) does not satisfy ~[]E",
	],
	[
		"an empty type set rejects an inferred argument",
		`func F[T interface{ ~int; ~string }](x T) {}
func main() { F(1) }`,
		"does not satisfy",
	],
	[
		"an empty type set rejects an explicit argument",
		`func F[T interface{ ~int; ~string }](x T) {}
func main() { _ = F[int] }`,
		"does not satisfy",
	],
	[
		"a further union element narrows the first",
		`func F[T interface{ ~int | ~string; ~int }](x T) T { return x }
func main() { _ = F("a") }`,
		"does not satisfy",
	],
	[
		"embedded constraint interfaces intersect",
		`type A interface{ ~int }
type B interface{ ~string }
func F[T interface{ A; B }](x T) {}
func main() { F(1) }`,
		"does not satisfy",
	],
	[
		"methods alongside a union are still required",
		`func F[T interface{ ~int; M() }](x T) {}
func main() { F(1) }`,
		"does not satisfy constraint",
	],
	[
		"a named composite constraint rejects a non-matching argument",
		`type C interface{ ~[]int }
func F[T C](x T) {}
func main() { F(1) }`,
		"does not satisfy",
	],
	[
		"a substituted composite term rejects a non-matching argument",
		`type Slice[E any] interface{ ~[]E }
func F[S Slice[E], E any](s S) {}
func main() { F[int, int](1) }`,
		"does not satisfy",
	],
	[
		"an array term of another length",
		`func F[A ~[2]E, E any](a A) E { var z E; return z }
func main() { _ = F[[3]int] }`,
		"does not satisfy ~[2]E",
	],
	[
		"== on a type parameter with an empty type set",
		`func F[T interface{ ~int; ~string }](a, b T) bool { return a == b }
func main() {}`,
		"empty type set",
	],
	[
		"~comparable",
		`func F[T ~comparable](a T) {}
func main() {}`,
		"invalid use of ~",
	],
	[
		"~ over a type parameter",
		`func F[E any, T ~E](a T) {}
func main() {}`,
		"cannot be a type parameter",
	],
	[
		"~ over an instantiated generic type",
		`type Box[E any] struct{ v E }
func F[T ~Box[int]](a T) {}
func main() {}`,
		"invalid use of ~",
	],
	[
		"a generic alias checks its constraint with the other arguments",
		`type A[S ~[]E, E any] = []S
func main() { var x A[int, int]; _ = x }`,
		"does not satisfy",
	],
];

for (const [name, body, msg] of TYPE_SET_REJECTS) {
	test(`${name} is rejected on every target`, () => {
		for (const target of ["js", "both", "wasm"]) {
			const { errors } = compile(`package main\n${body}`, { target });
			assertErrorContains(errors, msg);
		}
	});
}

test("struct approximation patterns and generic aliases of ~ terms compile", async () => {
	await runGenAllD2("CaseStructApproxAliasTerms", "0 1\n");
});

test("valid approximation terms and intersected unions still compile", async () => {
	await runGenAllD2("CaseValidApproxAndIntersected", "3 2 1 1\n");
});

test("a generic struct can hold a non-generic type that refers to itself", () => {
	const { js, errors } = compile(`package main
type tree struct {
	kids []*tree
	n    int
}
type Holder[T any] struct {
	root *tree
	val  T
}
func main() {
	h := &Holder[string]{root: &tree{n: 1}, val: "x"}
	h.root.kids = append(h.root.kids, &tree{n: 2})
	console.log(h.root.kids[0].n, h.val)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "2 x");
});

test("a generic struct holding mutually recursive types type-checks per instance", () => {
	const { errors } = compile(`package main
type a struct{ b *b }
type b struct{ as []*a }
type H[T any] struct{ x a; v T }
func main() {
	var i H[int]
	var s H[string]
	i.x.b = &b{}
	s.x.b = i.x.b
	s.v = "ok"
	console.log(s.v)
}`);
	assertEqual(errors.length, 0);
});

test("interface and type-parameter method expressions compile and run on all targets (G2.1-G2.3)", async () => {
	await runGenAllD2(
		"CaseIfaceAndTypeParamMethodExprs",
		"18 14 10\n18 14 10\ntrue\n",
	);
});

test("shadowed local variables named after type parameter keep working alongside T.M method expressions", async () => {
	await runGenAllD2("CaseShadowedTypeParamLocalMethodExpr", "38\n");
});

test("pointer-to-interface method expressions are rejected on all targets", () => {
	const cases = [
		[
			"named interface",
			`package main
type N interface{ M() int }
func main() { _ = (*N).M }`,
			"*N.M undefined (type *N is pointer to interface, not interface)",
		],
		[
			"alias to named interface",
			`package main
type N interface{ M() int }
type AI = N
func main() { _ = (*AI).M }`,
			"*AI.M undefined (type *N is pointer to interface, not interface)",
		],
		[
			"alias to pointer to named interface",
			`package main
type N interface{ M() int }
type PI = *N
func main() { _ = PI.M }`,
			"PI.M undefined (type *N is pointer to interface, not interface)",
		],
		[
			"generic named interface",
			`package main
type GN[T any] interface{ M() T }
func main() { _ = (*GN[int]).M }`,
			"*GN[int].M undefined (type *GN[int] is pointer to interface, not interface)",
		],
		[
			"stdlib named interface",
			`package main
import "fmt"
func main() { _ = (*fmt.Stringer).String }`,
			"*fmt.Stringer.String undefined (type *fmt.Stringer is pointer to interface, not interface)",
		],
		[
			"anonymous interface",
			`package main
func main() { _ = (*interface{ M() int }).M }`,
			"is pointer to interface, not interface",
		],
	];
	for (const [, src, want] of cases) {
		for (const target of ["js", "both", "wasm"]) {
			const { errors } = compile(src, { target });
			assertErrorContains(errors, want);
		}
	}
});

test("type-parameter method expressions, calls, and values handle typed nil pointers on all targets", async () => {
	const src = `package main

import (
	"bytes"
	"fmt"
)

type I interface{ IsNil() bool }
type S struct{}
func (s *S) IsNil() bool { return s == nil }

type S2 struct{}
func (s *S2) IsNil() bool { return s == nil }

type PS = *S

type MyInt int
func (m *MyInt) IsNil() bool { return m == nil }

type GInt[E any] int
func (g *GInt[E]) IsNil() bool { return g == nil }

type Counter interface {
	Inc()
	Get() int
}
type CountS struct{ n int }
func (s *CountS) Inc() {
	if s != nil {
		s.n++
	}
}
func (s *CountS) Get() int {
	if s == nil {
		return -1
	}
	return s.n
}

type Valer interface{ Val() int }
type NInt int
func (n NInt) Val() int { return int(n) }

type Box[E any] struct{ v E }
func (b *Box[E]) IsNil() bool { return b == nil }

type Stringer interface{ String() string }

func viaIface[T I](t T) bool {
	fn := T.IsNil
	mv := t.IsNil
	var x I = t
	return T.IsNil(t) && fn(t) && t.IsNil() && mv() && x != nil && x.IsNil()
}

func viaPtrSet[T interface{ *S; IsNil() bool }](t T) bool {
	fn := T.IsNil
	mv := t.IsNil
	return T.IsNil(t) && fn(t) && t.IsNil() && mv()
}

func viaGenericPtrSet[X any, T interface{ *X; IsNil() bool }](t T) bool {
	fn := T.IsNil
	mv := t.IsNil
	return T.IsNil(t) && fn(t) && t.IsNil() && mv()
}

func viaAddr[X any, P interface{ *X; Inc(); Get() int }](x X) int {
	v := x
	p := P(&v)
	fn := P.Inc
	mv := p.Inc
	P.Inc(p)
	fn(p)
	p.Inc()
	mv()
	return P.Get(p)
}

func viaUnion[T interface{ *S | *S2; IsNil() bool }](t T) bool {
	fn := T.IsNil
	return T.IsNil(t) && fn(t) && t.IsNil()
}

func viaOuterBox[E any](p *Box[E]) bool {
	return viaIface(p)
}

func viaVal[T Valer](t T) int {
	mv := t.Val
	return T.Val(t) + mv()
}

func viaStringer[T Stringer](t T) string {
	fn := T.String
	return T.String(t) + "|" + fn(t)
}

func main() {
	var p *S
	var p2 *S2
	var pa PS
	var pm *MyInt
	var pg *GInt[int]
	var pb *Box[int]
	var buf *bytes.Buffer
	inst := viaIface[*S]
	fmt.Println(viaIface(p), viaIface(pa), viaIface(pm), viaIface(pg), viaIface(pb), inst(p))
	fmt.Println(viaPtrSet(p), viaGenericPtrSet[S, *S](p), viaUnion(p), viaUnion(p2))
	fmt.Println(viaOuterBox(pb), viaVal(NInt(7)), viaAddr[CountS, *CountS](CountS{n: 10}), viaStringer(buf))
}`;
	await assertAllTargetsOutput(
		src,
		"true true true true true true\ntrue true true true\ntrue 14 14 <nil>|<nil>\n",
	);
});

test("type-parameter method expressions panic with nil dereference for nil interfaces and value receivers on nil pointers", async () => {
	const src = `package main

import "fmt"

type I interface{ IsNil() bool }
type V interface{ Val() int }
type S struct{ n int }
func (s S) Val() int { return s.n }
type MyInt int
func (m MyInt) Val() int { return int(m) }

func callNilIface[T I](t T) (msg string) {
	defer func() { msg = fmt.Sprint(recover()) }()
	_ = T.IsNil(t)
	return "no panic"
}

func callVal[T V](t T) (msg string) {
	defer func() { msg = fmt.Sprint(recover()) }()
	_ = T.Val(t)
	return "no panic"
}

func main() {
	var i I
	var ps *S
	var pm *MyInt
	fmt.Println(callNilIface(i))
	fmt.Println(callVal(ps))
	fmt.Println(callVal(pm))
}`;
	const want =
		"runtime error: invalid memory address or nil pointer dereference\n" +
		"runtime error: invalid memory address or nil pointer dereference\n" +
		"runtime error: invalid memory address or nil pointer dereference\n";
	await assertAllTargetsOutput(src, want);
});

test("G4.1–G4.1b: generic clear on map, slice, struct slice, string slice, union, and nil", async () => {
	const src = `package main

import "fmt"

type MyMap map[string]int
type MyIntSlice []int
type MyStruct struct{ a int }
type MyStructSlice []MyStruct
type MyStrSlice []string

func clearMap[M ~map[string]int](m M) int {
	clear(m)
	return len(m)
}

func clearSlice[S ~[]int](s S) S {
	clear(s)
	return s
}

func clearStructSlice[S ~[]MyStruct](s S) S {
	clear(s)
	s[0].a = 5
	return s
}

func clearStrSlice[S ~[]string](s S) S {
	clear(s)
	return s
}

func clearUnion[T ~map[string]int | ~[]int](x T) T {
	clear(x)
	return x
}

func main() {
	m := MyMap{"a": 1, "b": 2}
	fmt.Println(clearMap(m))

	s := MyIntSlice{10, 20}
	fmt.Println(clearSlice(s))

	ss := MyStructSlice{{a: 1}, {a: 2}}
	fmt.Println(clearStructSlice(ss))

	strs := MyStrSlice{"x", "y"}
	fmt.Printf("%q\\n", clearStrSlice(strs))

	um := map[string]int{"k": 9}
	us := []int{7, 8}
	fmt.Println(len(clearUnion(um)), clearUnion(us))

	var nilM MyMap
	var nilS MyIntSlice
	fmt.Println(clearMap(nilM), len(clearSlice(nilS)))
}`;
	const want = '0\n[0 0]\n[{5} {0}]\n["" ""]\n0 [0 0]\n0 0\n';
	await assertAllTargetsOutput(src, want);
});

test("G4.2: generic len and cap on slice, array, array-pointer, and map unions", async () => {
	const src = `package main

import "fmt"

type MyMap map[string][]int
type MyArr [3]int
type MyArrPtr *[3]int
type MethodArr [3]int

func (a MethodArr) Sum() int    { return a[0] + a[1] + a[2] }
func (a *MethodArr) Tag() string { return "ok" }

type Holder[T ~[]int | ~*[3]int] struct{ v T }

func (h Holder[T]) Len() int { return len(h.v) }
func (h Holder[T]) Cap() int { return cap(h.v) }

type PtrList[T ~[]int | ~*[3]int] []T

func (l PtrList[T]) FirstLen() int { return len(l[0]) }
func (l PtrList[T]) FirstCap() int { return cap(l[0]) }

type FirstLener interface {
	FirstLen() int
	FirstCap() int
}

func inspectMethodArr[T ~[]int | *MethodArr](v T) (int, int, string) {
	return len(v), cap(v), fmt.Sprintf("%T", v)
}

func getLen[T ~[]int | ~*[3]int](v T) int {
	return len(v)
}

func getCap[T ~[3]int | ~*[3]int](v T) int {
	return cap(v)
}

func getLenArr[T ~[3]int | ~*[3]int](v T) int {
	return len(v)
}

func getCapSlice[T ~[]int | ~*[3]int](v T) int {
	return cap(v)
}

func getLenMapOrPtr[T ~map[string][]int | ~*[3]int](v T) int {
	return len(v)
}

func getLenByteMap[T ~map[string][]byte | ~*[3]int](v T) int {
	return len(v)
}

func getLenNamedArrPtr[T ~[]int | ~*MyArr](v T) int {
	return len(v)
}

func getCapNamedArrPtr[T ~[]int | ~*MyArr](v T) int {
	return cap(v)
}

func getLenZeroArr[T ~[]int | ~*[0]int](v T) int {
	return len(v)
}

func getCapZeroArr[T ~[]int | ~*[0]int](v T) int {
	return cap(v)
}

func wrapLen[T ~[]int | ~*[3]int](v T) int {
	return getLen(v)
}

func makeLenFn[T ~[]int | ~*[3]int]() func(T) int {
	return getLen[T]
}

func makeCapFn[T ~[]int | ~*[3]int]() func(T) int {
	return getCapSlice[T]
}

func lenFromCall[T ~[]int | ~*[3]int](fn func() T) int {
	return len(fn())
}

func capFromCall[T ~[]int | ~*[3]int](fn func() T) int {
	return cap(fn())
}

func main() {
	a := [3]int{1, 2, 3}
	s := []int{10, 20, 30, 40}
	fmt.Println(getLen(&a), getLen(s))
	fmt.Println(getCap(a), getCap(&a))
	fmt.Println(getLenArr(a), getLenArr(&a))
	fmt.Println(getCapSlice(&a), getCapSlice(s[:2]))

	var nilPtr *[3]int
	var nilSlice []int
	var nilMyArrPtr *MyArr
	var nilNamedPtr MyArrPtr
	var nilZeroPtr *[0]int
	fmt.Println(getLen(nilPtr), getCapSlice(nilPtr), getLen(nilSlice), getCapSlice(nilSlice))
	fmt.Println(getLenNamedArrPtr(nilMyArrPtr), getCapNamedArrPtr(nilMyArrPtr))
	fmt.Println(getLen(nilNamedPtr), getCapSlice(nilNamedPtr))
	fmt.Println(getLenZeroArr(nilZeroPtr), getCapZeroArr(nilZeroPtr))

	var h Holder[*[3]int]
	pl := PtrList[MyArrPtr]{nilNamedPtr}
	var fl FirstLener = pl
	var nilMethodArr *MethodArr
	ml, mc, mt := inspectMethodArr(nilMethodArr)
	fmt.Println(h.Len(), h.Cap(), wrapLen(nilPtr), makeLenFn[MyArrPtr]()(nilNamedPtr), makeCapFn[MyArrPtr]()(nilNamedPtr))
	fmt.Println(pl.FirstLen(), pl.FirstCap(), fl.FirstLen(), fl.FirstCap(), ml, mc, mt)

	calls := 0
	nextNil := func() *[3]int { calls++; return nil }
	fmt.Println(lenFromCall(nextNil), capFromCall(nextNil), calls)

	m := map[string][]int{"value": {1, 2, 3}, "other": {4}}
	mm := MyMap{"value": {1, 2, 3}, "other": {4}}
	mk := make(map[string][]int)
	mk["value"] = []int{1, 2, 3}
	mk["other"] = []int{4}
	bm := map[string][]byte{"value": {1, 2, 3, 4}, "other": {5}}
	var nilMap MyMap
	fmt.Println(getLenMapOrPtr(m), getLenMapOrPtr(mm), getLenMapOrPtr(&a), getLenMapOrPtr(mk), len(mm), len(m), getLenByteMap(bm), getLenMapOrPtr(nilMap))
}`;
	const want =
		"3 4\n" +
		"3 3\n" +
		"3 3\n" +
		"3 4\n" +
		"3 3 0 0\n" +
		"3 3\n" +
		"3 3\n" +
		"0 0\n" +
		"3 3 3 3 3\n" +
		"3 3 3 3 3 3 *main.MethodArr\n" +
		"3 3 2\n" +
		"2 2 3 2 2 2 2 0\n";
	await assertAllTargetsOutput(src, want);
});

test("G4.3: copy and append([]byte{}, v...) on ~string | ~[]byte type parameters", async () => {
	const src = `package main

import "fmt"

type MyStr string
type MyBytes []byte

func doCopy[T ~string | ~[]byte](src T) (int, string) {
	dst := make([]byte, 2)
	n := copy(dst, src)
	return n, string(dst)
}

func doAppend[T ~string | ~[]byte](v T) string {
	b := append([]byte{}, v...)
	return string(b)
}

func main() {
	n1, s1 := doCopy("hi")
	n2, s2 := doCopy([]byte("yo"))
	n3, s3 := doCopy(MyStr("ok"))
	n4, s4 := doCopy(MyBytes("go"))
	fmt.Printf("%d:%s %d:%s %d:%s %d:%s\\n", n1, s1, n2, s2, n3, s3, n4, s4)
	fmt.Printf("%q %q %q %q\\n", doAppend("hi"), doAppend([]byte("yo")), doAppend(MyStr("ok")), doAppend(MyBytes("go")))
}`;
	const want = '2:hi 2:yo 2:ok 2:go\n"hi" "yo" "ok" "go"\n';
	await assertAllTargetsOutput(src, want);
	const { errors } = compile(
		"package main\nfunc f[T ~string | ~[]int](v T) []int { return append([]int{}, v...) }",
	);
	assertErrorContains(errors, "argument to append");
});

test("G5.1-G5.4: generic string(t) and T(x) conversions for ~string, ~[]byte/~[]rune, and ~complex", async () => {
	const src = `package main

import "fmt"

type MyStr string
type MyBytes []byte
type MyRunes []rune
type MyC128 complex128
type MyC64 complex64

func toStrBytes[T ~string | ~[]byte](t T) string { return string(t) }
func toStrRunes[T ~string | ~[]rune](t T) string { return string(t) }
func toStrInt[T ~int | ~int32](t T) string { return string(t) }

func halfComplex[T ~complex128 | ~complex64]() T { return T(1.5) }
func fromInt[T ~string](n int) T { return T(n) }
func fromBytes[T ~string](b []byte) T { return T(b) }
func fromRunes[T ~string](r []rune) T { return T(r) }

func strToSlice[T ~[]byte | ~[]rune](s string) T { return T(s) }
func sliceToStr[S ~string, T ~[]byte | ~[]rune](t T) S { return S(t) }

func main() {
	fmt.Printf("%q %q %q\\n", toStrBytes("ab"), toStrBytes([]byte("cd")), toStrBytes([]byte(nil)))
	fmt.Printf("%q %q %q\\n", toStrRunes("xy"), toStrRunes([]rune("ok")), toStrRunes([]rune(nil)))
	fmt.Printf("%q %q %q\\n", toStrInt(65), toStrInt(int32(0x110000)), toStrInt(int32(-1)))

	fmt.Println(halfComplex[complex128](), halfComplex[complex64](), halfComplex[MyC128](), halfComplex[MyC64]())
	fmt.Printf("%q %q %q\\n", fromInt[string](65), fromBytes[MyStr]([]byte("hi")), fromRunes[MyStr]([]rune("ok")))

	fmt.Println(strToSlice[[]byte]("hi"), strToSlice[MyBytes]("yo"))
	fmt.Println(strToSlice[[]rune]("ok"), strToSlice[MyRunes]("go"))
	fmt.Printf("%q %q\\n", sliceToStr[MyStr]([]byte("zz")), sliceToStr[string]([]rune("yy")))
}`;
	const want =
		'"ab" "cd" ""\n' +
		'"xy" "ok" ""\n' +
		'"A" "\uFFFD" "\uFFFD"\n' +
		"(1.5+0i) (1.5+0i) (1.5+0i) (1.5+0i)\n" +
		'"A" "hi" "ok"\n' +
		"[104 105] [121 111]\n" +
		"[111 107] [103 111]\n" +
		'"zz" "yy"\n';
	await assertAllTargetsOutput(src, want);

	const { errors } = compile(
		"package main\nfunc f[T ~complex64]() T { return T(1e40) }",
	);
	assertErrorContains(errors, "cannot convert 1e40");
});

test("G5.4: generic T(b) and T(r) on ~[]byte / ~[]rune share backing array and preserve cap/nil", async () => {
	const src = `package main

import "fmt"

type MyBytes []byte
type MyRunes []rune
type MyStr string
type BytesAlias = []byte
type RunesAlias = []rune

func toBytes[T ~[]byte](b []byte) T { return T(b) }
func toRunes[T ~[]rune](r []rune) T { return T(r) }
func fromMyBytes[T ~[]byte](b MyBytes) T { return T(b) }
func fromMyRunes[T ~[]rune](r MyRunes) T { return T(r) }
func convBytes[A ~[]byte | ~string, B ~[]byte](a A) B { return B(a) }
func convRunes[A ~[]rune | ~string, B ~[]rune](a A) B { return B(a) }
func toUint8s[T ~[]uint8](b []uint8) T { return T(b) }
func toInt32s[T ~[]int32](r []int32) T { return T(r) }
func nilBytes[T ~[]byte]() T { return T(nil) }
func nilRunes[T ~[]rune]() T { return T(nil) }
func mkSlice[S ~[]E, E any](n int) S { return make(S, n) }
func appBytes[T ~[]byte](b T) T { return append(b, 'a', 'b') }
func boxBytes[T ~[]byte](b []byte) any { return T(b) }

func main() {
	ob := []byte("hi")
	ab := toBytes[[]byte](ob)
	ab[0] = 'X'
	fmt.Println(string(ob), string(ab))

	ob2 := []byte("hi")
	mb := toBytes[MyBytes](ob2)
	mb[0] = 'Y'
	fmt.Println(string(ob2), string(mb))

	mb2 := MyBytes("hi")
	ab2 := fromMyBytes[[]byte](mb2)
	ab2[0] = 'Z'
	fmt.Println(string(mb2), string(ab2))

	ob3 := []byte("hi")
	alB := toBytes[BytesAlias](ob3)
	alB[0] = 'A'
	fmt.Println(string(ob3), string(alB))

	or := []rune("hi")
	ar := toRunes[[]rune](or)
	ar[0] = 'X'
	fmt.Println(string(or), string(ar))

	or2 := []rune("hi")
	mr := toRunes[MyRunes](or2)
	mr[0] = 'Y'
	fmt.Println(string(or2), string(mr))

	mr2 := MyRunes("hi")
	ar2 := fromMyRunes[[]rune](mr2)
	ar2[0] = 'Z'
	fmt.Println(string(mr2), string(ar2))

	or3 := []rune("hi")
	alR := toRunes[RunesAlias](or3)
	alR[0] = 'A'
	fmt.Println(string(or3), string(alR))

	// Spare capacity and subslice sharing
	buf := make([]byte, 1, 3)
	buf[0] = 'a'
	sub := toBytes[[]byte](buf)
	fmt.Println(len(sub), cap(sub))
	sub = append(sub, 'b')
	buf = buf[:2]
	fmt.Println(string(buf), string(sub))

	rbuf := make([]rune, 1, 3)
	rbuf[0] = 'a'
	rsub := toRunes[[]rune](rbuf)
	fmt.Println(len(rsub), cap(rsub))
	rsub = append(rsub, 'b')
	rbuf = rbuf[:2]
	fmt.Println(string(rbuf), string(rsub))

	full := []byte("abcd")
	part := full[1:3]
	part2 := toBytes[[]byte](part)
	part2[0] = 'X'
	fmt.Println(string(full), string(part), string(part2), cap(part2))

	rfull := []rune("abcd")
	rpart := rfull[1:3]
	rpart2 := toRunes[[]rune](rpart)
	rpart2[0] = 'X'
	fmt.Println(string(rfull), string(rpart), string(rpart2), cap(rpart2))

	// nil and empty preservation
	var nb []byte
	var nr []rune
	fmt.Println(toBytes[[]byte](nb) == nil, toBytes[MyBytes](nb) == nil, nilBytes[[]byte]() == nil, nilBytes[MyBytes]() == nil)
	fmt.Println(toRunes[[]rune](nr) == nil, toRunes[MyRunes](nr) == nil, nilRunes[[]rune]() == nil, nilRunes[MyRunes]() == nil)
	fmt.Println(toBytes[[]byte]([]byte{}) == nil, convBytes[string, []byte]("") == nil, toRunes[[]rune]([]rune{}) == nil, convRunes[string, []rune]("") == nil)

	// Generic-to-generic (slice shares, string converts)
	ob4 := []byte("ab")
	cb := convBytes[[]byte, MyBytes](ob4)
	cb[1] = 'Z'
	fmt.Println(string(ob4), string(cb), string(convBytes[string, []byte]("ok")), string(convBytes[MyStr, MyBytes](MyStr("go"))))

	or4 := []rune("ab")
	cr := convRunes[[]rune, MyRunes](or4)
	cr[1] = 'Z'
	fmt.Println(string(or4), string(cr), string(convRunes[string, []rune]("ok")), string(convRunes[MyStr, MyRunes](MyStr("go"))))

	// ~[]uint8 and ~[]int32
	ou := []uint8{1, 2}
	au := toUint8s[[]uint8](ou)
	au[0] = 9
	oi := []int32{1, 2}
	ai := toInt32s[[]int32](oi)
	ai[0] = 9
	fmt.Println(ou[0], au[0], oi[0], ai[0])

	// Slices produced by generic make/append (plain Array in JS) still share backing store
	gm := mkSlice[[]byte, byte](2)
	gm[0], gm[1] = 'a', 'b'
	gm2 := toBytes[[]byte](gm)
	gm2[0] = 'M'
	ga := appBytes[[]byte](nil)
	ga2 := toBytes[[]byte](ga)
	ga2[0] = 'N'
	fmt.Println(string(gm), string(gm2), string(ga), string(ga2))

	// Boxing converted named slice keeps its dynamic type and shares backing store
	ob5 := []byte("hi")
	bx := boxBytes[MyBytes](ob5)
	unbx := bx.(MyBytes)
	unbx[0] = 'B'
	fmt.Printf("%T %s %s\\n", bx, string(ob5), string(unbx))
}`;
	const want =
		"Xi Xi\n" +
		"Yi Yi\n" +
		"Zi Zi\n" +
		"Ai Ai\n" +
		"Xi Xi\n" +
		"Yi Yi\n" +
		"Zi Zi\n" +
		"Ai Ai\n" +
		"1 3\n" +
		"ab ab\n" +
		"1 3\n" +
		"ab ab\n" +
		"aXcd Xc Xc 3\n" +
		"aXcd Xc Xc 3\n" +
		"true true true true\n" +
		"true true true true\n" +
		"false false false false\n" +
		"aZ aZ ok go\n" +
		"aZ aZ ok go\n" +
		"9 9 9 9\n" +
		"Mb Mb Nb Nb\n" +
		"main.MyBytes Bi Bi\n";
	await assertAllTargetsOutput(src, want);
});

test("type-parameter switch tags compare by value equality on JS (G6)", async () => {
	const src = `package main


type P struct{ n int }

func match[T comparable](x, y T) bool {
	switch x {
	case y:
		return true
	}
	return false
}

func matchLabeled[T comparable](x, y T) bool {
L:
	switch x {
	case y:
		for i := 0; i < 1; i++ {
			break L
		}
	default:
		return false
	}
	return true
}

func findIndex[T comparable](ys []T, x T) int {
	for i, y := range ys {
		switch y {
		case x:
			return i
		}
	}
	return -1
}

func matchAny[T comparable](x T) string {
	switch x {
	case any(P{1}):
		return "p1"
	}
	return "no"
}

func eq[T comparable](x, y T) bool {
	return x == y
}

func matchExprless[T comparable](x, y T) bool {
	switch {
	case x == y:
		return true
	}
	return false
}

func matchAnyTag(x, y any) bool {
	switch x {
	case y:
		return true
	}
	return false
}

func main() {
	// G6.1: struct, array, complex128, any
	println(match(P{1}, P{1}), match(P{1}, P{2}))
	println(match([2]int{1, 2}, [2]int{1, 2}), match([2]int{1, 2}, [2]int{1, 3}))
	println(match(complex(1, 2), complex(1, 2)), match(complex(1, 2), complex(1, 3)))
	println(match[any](P{1}, P{1}), match[any](P{1}, P{2}))

	// G6.2: labeled switch with break L, switch inside for range, interface-typed case
	println(matchLabeled(P{1}, P{1}), matchLabeled(P{1}, P{2}))
	println(findIndex([]P{{0}, {1}, {2}}, P{1}))
	println(matchAny(P{1}), matchAny(P{2}))

	// Controls
	println(match(5, 5), match(5, 6))
	println(eq(P{1}, P{1}))
	println(matchExprless(P{1}, P{1}))
	println(matchAnyTag(P{1}, P{1}))
}`;
	const want =
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"1\n" +
		"p1 no\n" +
		"true false\n" +
		"true\n" +
		"true\n" +
		"true\n";
	await assertAllTargetsOutput(src, want);
});

test("address-taken type-parameter params and locals stay unboxed for struct T on JS (G7)", async () => {
	const src = `package main

import "fmt"

type Box struct{ N int }

func makePtr[T any](v T) *T {
	return &v
}

func makeLocalPtr[T any](v T) *T {
	x := v
	return &x
}

func reassignAfterAddr[T any](v, w T) *T {
	p := &v
	v = w
	return p
}

func closureAfterAddr[T any](v T) func() T {
	p := &v
	return func() T {
		return *p
	}
}

func main() {
	// G7.1: &v on param and &x on local
	fmt.Println(makePtr(Box{11}).N)
	fmt.Println(makeLocalPtr(Box{99}).N)

	// G7.2: reassign after &v, and *p read in closure
	fmt.Println(reassignAfterAddr(Box{1}, Box{33}).N)
	fn := closureAfterAddr(Box{7})
	fmt.Println(fn().N)

	// Controls: mutating through returned *Box, caller copy unchanged, non-struct 42 and [2]int
	p := makePtr(Box{11})
	p.N = 22
	fmt.Println(p.N, *p)

	srcBox := Box{5}
	makePtr(srcBox).N = 6
	fmt.Println(srcBox.N)

	pi := makePtr(42)
	*pi = 43
	fmt.Println(*pi, *makeLocalPtr(44), *reassignAfterAddr(1, 2), closureAfterAddr(3)())

	pa := makePtr([2]int{3, 4})
	fmt.Println((*pa)[0], (*pa)[1])
}`;
	const want =
		"11\n" +
		"99\n" +
		"33\n" +
		"7\n" +
		"22 {22}\n" +
		"5\n" +
		"43 44 2 3\n" +
		"3 4\n";
	await assertAllTargetsOutput(src, want);
});

test("assignments and type-switch bindings on address-taken type-parameter vars (G7 review)", async () => {
	const src = `package main


type Box struct{ N int }
type Nested struct{ Inner struct{ X int } }

func reassign[T any](v, w T) *T {
	p := &v
	v = w
	return p
}

func swap[T any](a, b T) (*T, *T) {
	p, q := &a, &b
	a, b = b, a
	return p, q
}

func reassignBlank[T any](v, w T) *T {
	p := &v
	v, _ = w, 0
	return p
}

func pairOf[T any](w T) (T, int) {
	return w, 9
}

func reassignMultiRet[T any](v, w T) (*T, int) {
	p := &v
	var k int
	v, k = pairOf(w)
	return p, k
}

func reassignInForPost[T any](v, w T) *T {
	p := &v
	for i := 0; i < 1; v = w {
		i++
	}
	return p
}

func reassignInClosure[T any](v, w T) *T {
	p := &v
	fn := func() { v = w }
	fn()
	return p
}

func reassignInForMultiInit[T any](a, b T) T {
	for v, i := a, 0; i < 1; i++ {
		p := &v
		*p = b
	}
	return a
}

func typeSwitchAddr[T any](x any) *T {
	switch v := x.(type) {
	case T:
		return &v
	}
	return nil
}

func typeSwitchMultiCaseAddr[T any](x any) any {
	switch v := x.(type) {
	case T:
		p := &v
		return *p
	case int:
		p := &v
		return *p
	case Box:
		p := &v
		return p.N
	default:
		p := &v
		return *p
	}
}

func typeSwitchPtrAsAny[T any](x any) any {
	switch v := x.(type) {
	case T:
		return &v
	}
	return nil
}

func main() {
	// Single, swap, blank, multi-return, for-post, closure reassign on anon struct
	type AS = struct{ N int }
	println(reassign(AS{1}, AS{33}).N)
	pa, pb := swap(AS{1}, AS{2})
	println(pa.N, pb.N)
	println(reassignBlank(AS{1}, AS{33}).N)
	pm, km := reassignMultiRet(AS{1}, AS{44})
	println(pm.N, km)
	println(reassignInForPost(AS{1}, AS{55}).N)
	println(reassignInClosure(AS{1}, AS{66}).N)
	aInit := AS{1}
	println(reassignInForMultiInit(aInit, AS{99}).N, aInit.N)

	// Nested anonymous struct value independence after reassign
	n1 := Nested{Inner: struct{ X int }{1}}
	n2 := Nested{Inner: struct{ X int }{20}}
	pn := reassign(n1, n2)
	n2.Inner.X = 999
	println(pn.Inner.X)

	// Non-struct controls for swap and blank reassign
	pi1, pi2 := swap(10, 20)
	println(*pi1, *pi2, *reassignBlank(1, 33))
	parr := reassign([2]int{1, 2}, [2]int{3, 4})
	println((*parr)[0], (*parr)[1])

	// Type-switch binding &v for struct, anon struct, scalar, array
	println(typeSwitchAddr[Box](Box{77}).N)
	println(typeSwitchAddr[AS](AS{88}).N)
	println(*typeSwitchAddr[int](42))
	tsa := typeSwitchAddr[[2]int]([2]int{5, 6})
	println((*tsa)[0], (*tsa)[1])

	// Mutating returned *T from type switch does not mutate original interface value
	orig := any(Box{10})
	pOrig := typeSwitchAddr[Box](orig)
	pOrig.N = 99
	println(orig.(Box).N, pOrig.N)

	// Box vs *Box dynamic type when &v from case T enters any
	ptrAny := typeSwitchPtrAsAny[Box](any(Box{7}))
	_, isVal := ptrAny.(Box)
	boxPtr, isPtr := ptrAny.(*Box)
	println(isVal, isPtr, boxPtr.N)

	// Multi-case type switch with mixed clause types
	println(typeSwitchMultiCaseAddr[Box](Box{7}).(Box).N)
	println(typeSwitchMultiCaseAddr[Box](123).(int))
	println(typeSwitchMultiCaseAddr[Box]("hi").(string))
	println(typeSwitchMultiCaseAddr[int](55).(int))
	println(typeSwitchMultiCaseAddr[int](Box{8}).(int))
}`;
	const want =
		"33\n" +
		"2 1\n" +
		"33\n" +
		"44 9\n" +
		"55\n" +
		"66\n" +
		"1 1\n" +
		"20\n" +
		"20 10 33\n" +
		"3 4\n" +
		"77\n" +
		"88\n" +
		"42\n" +
		"5 6\n" +
		"10 99\n" +
		"false true 7\n" +
		"7\n" +
		"123\n" +
		"hi\n" +
		"55\n" +
		"8\n";
	await assertAllTargetsOutput(src, want);
});

test("interface switch and equality with type-parameter operands box and track type-info (G6 review)", async () => {
	const src = `package main


type P struct{ n int }
type MyInt int
type I interface{ Val() int }
type CI interface {
	comparable
	I
}

func (p P) Val() int { return p.n }

type Wrap[T comparable] struct{ V T }

func (w Wrap[T]) EqAny(a any) bool    { return w.V == a }
func (w Wrap[T]) EqAnyRev(a any) bool { return a == w.V }
func (w Wrap[T]) MatchIn(a any) bool {
	switch a {
	case w.V:
		return true
	}
	return false
}

func matchInAny[T comparable](target any, x T) bool {
	switch target {
	case x:
		return true
	}
	return false
}

func matchInIface[T CI](target I, x T) bool {
	switch target {
	case x:
		return true
	}
	return false
}

func eqAny[T comparable](x T, target any) bool {
	return x == target
}

func eqAnyRev[T comparable](target any, x T) bool {
	return target == x
}

func neqAny[T comparable](x T, target any) bool {
	return x != target
}

func neqAnyRev[T comparable](target any, x T) bool {
	return target != x
}

func eqIface[T CI](x T, target I) bool {
	return x == target
}

func main() {
	type AS = struct{ n int }
	// Interface-tagged switch with typeParam case
	println(matchInAny(any(P{1}), P{1}), matchInAny(any(P{1}), P{2}))
	println(matchInAny(any(MyInt(1)), MyInt(1)), matchInAny(any(MyInt(1)), MyInt(2)), matchInAny(any(1), MyInt(1)))
	println(matchInAny(any([2]int{1, 2}), [2]int{1, 2}), matchInAny(any([2]int{1, 2}), [2]int{1, 3}))
	println(matchInAny(any(AS{1}), AS{1}), matchInAny(any(AS{1}), AS{2}))
	println(matchInAny[any](any(P{1}), P{1}), matchInAny[any](any(P{1}), P{2}))
	println(matchInIface(I(P{1}), P{1}), matchInIface(I(P{1}), P{2}))

	// Binary == / != between typeParam and interface (both operand orders)
	println(eqAny(P{1}, any(P{1})), eqAny(P{1}, any(P{2})))
	println(eqAnyRev(any(P{1}), P{1}), eqAnyRev(any(P{1}), P{2}))
	println(neqAny(P{1}, any(P{1})), neqAny(P{1}, any(P{2})))
	println(neqAnyRev(any(P{1}), P{1}), neqAnyRev(any(P{1}), P{2}))
	println(eqAny(MyInt(1), any(MyInt(1))), eqAnyRev(any(MyInt(1)), MyInt(1)), eqAny(MyInt(1), any(1)))
	println(eqAny([2]int{1, 2}, any([2]int{1, 2})), eqAnyRev(any([2]int{1, 2}), [2]int{1, 3}))
	println(eqAny(AS{1}, any(AS{1})), eqAnyRev(any(AS{1}), AS{2}))
	println(eqAny[any](P{1}, any(P{1})), eqAnyRev[any](any(P{1}), P{2}))
	println(eqIface(P{1}, I(P{1})), eqIface(P{1}, I(P{2})))

	// Typed nil pointer vs nil interface
	var np *P
	println(eqAny(np, any((*P)(nil))), eqAny(np, any(nil)))

	// Generic struct methods
	w := Wrap[P]{V: P{7}}
	println(w.EqAny(any(P{7})), w.EqAnyRev(any(P{7})), w.MatchIn(any(P{7})), w.MatchIn(any(P{8})))
}`;
	const want =
		"true false\n" +
		"true false false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"false true\n" +
		"false true\n" +
		"true true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true false\n" +
		"true true true false\n";
	await assertAllTargetsOutput(src, want);
});

test("type assertions clone type-parameter values and keep original interfaces intact", async () => {
	const src = `package main


type Box struct{ N int }
type GBox[T any] struct{ N T }
type AS = struct{ N int }

func commaOkMutate[T any](orig any, w T) T {
	v, ok := orig.(T)
	if ok {
		p := &v
		*p = w
	}
	return v
}

func commaOkPtrToAny[T any](x any) {
	v, ok := x.(T)
	if ok {
		p := &v
		_ = any(p)
	}
}

func singleAssertMutateAndAny[T any](orig any, w T) T {
	v := orig.(T)
	p := &v
	_ = any(p)
	*p = w
	return v
}

func ifInitCommaOk[T any](orig any, w T) T {
	var out T
	if v, ok := orig.(T); ok {
		p := &v
		_ = any(p)
		*p = w
		out = v
	}
	return out
}

func forInitCommaOk[T any](orig any, w T) T {
	var out T
	for v, ok := orig.(T); ok; ok = false {
		p := &v
		_ = any(p)
		*p = w
		out = v
	}
	return out
}

func assignCommaOk[T any](orig any, w T) T {
	var v T
	var ok bool
	v, ok = orig.(T)
	if ok {
		p := &v
		_ = any(p)
		*p = w
	}
	return v
}

func main() {
	// Comma-ok mutation does not alias original interface
	origB := any(Box{10})
	vB := commaOkMutate[Box](origB, Box{99})
	println(origB.(Box).N, vB.N)

	origAS := any(AS{11})
	vAS := commaOkMutate[AS](origAS, AS{88})
	println(origAS.(AS).N, vAS.N)

	origArr := any([2]int{1, 2})
	vArr := commaOkMutate[[2]int](origArr, [2]int{9, 8})
	println(origArr.([2]int)[0], vArr[0])

	// Passing &v to any does not mutate x's dynamic type tag
	xB := any(Box{10})
	commaOkPtrToAny[Box](xB)
	println(xB.(Box).N)

	xAS := any(AS{12})
	commaOkPtrToAny[AS](xAS)
	println(xAS.(AS).N)

	// Single-result assertion
	sB := any(Box{20})
	svB := singleAssertMutateAndAny[Box](sB, Box{21})
	println(sB.(Box).N, svB.N)

	sAS := any(AS{22})
	svAS := singleAssertMutateAndAny[AS](sAS, AS{23})
	println(sAS.(AS).N, svAS.N)

	// if / for / assign comma-ok forms
	iB := any(Box{30})
	ivB := ifInitCommaOk[Box](iB, Box{31})
	println(iB.(Box).N, ivB.N)

	fB := any(Box{40})
	fvB := forInitCommaOk[Box](fB, Box{41})
	println(fB.(Box).N, fvB.N)

	fI := any(45)
	fvI := forInitCommaOk[int](fI, 46)
	println(fI.(int), fvI)

	aB := any(Box{50})
	avB := assignCommaOk[Box](aB, Box{51})
	println(aB.(Box).N, avB.N)

	// Comma-ok on generic struct type
	gOrig := any(GBox[int]{N: 60})
	gv, gok := gOrig.(GBox[int])
	if gok {
		gv.N = 61
	}
	println(gOrig.(GBox[int]).N, gv.N)
}`;
	const want =
		"10 99\n" +
		"11 88\n" +
		"1 9\n" +
		"10\n" +
		"12\n" +
		"20 21\n" +
		"22 23\n" +
		"30 31\n" +
		"40 41\n" +
		"45 46\n" +
		"50 51\n" +
		"60 61\n";
	await assertAllTargetsOutput(src, want);
});

test("pointer-to-type-parameter entering any tags anonymous structs and non-struct boxes", async () => {
	const src = `package main


type Box struct{ N int }
type ValBox struct{ value int }
type MyInt int
type AS = struct{ N int }
type ASVal = struct{ value int }
type Empty = struct{}
type Wrap[T any] struct{ V T }

func ts[T any](x any) any {
	switch v := x.(type) {
	case T:
		return &v
	}
	return nil
}

func makePtr[T any](v T) any {
	return &v
}

func ptrField[T any](w *Wrap[T]) any {
	return &w.V
}

func sliceElemPtrAndVal[T any](s []T) (any, any) {
	p := &s[0]
	a := any(p)
	v := s[0]
	return a, any(v)
}

func main() {
	// Type switch returning &v for anonymous struct alias (package-level)
	orig := any(AS{7})
	a := ts[AS](orig)
	_, v1 := a.(AS)
	p1, k1 := a.(*AS)
	if k1 {
		p1.N = 70
	}
	println(v1, k1, p1 != nil, orig.(AS).N)

	// Local anonymous struct alias
	type LocalAS = struct{ N int }
	la := ts[LocalAS](any(LocalAS{17}))
	_, lv1 := la.(LocalAS)
	lp1, lk1 := la.(*LocalAS)
	println(lv1, lk1, lp1 != nil)

	// Direct &AS entering any
	dc := any(&AS{9})
	_, dv := dc.(AS)
	dp, dk := dc.(*AS)
	println(dv, dk, dp != nil)

	// makePtr across anon struct, value-field structs, empty struct, and non-structs
	bAS := makePtr(AS{8})
	_, mvAS := bAS.(AS)
	mpAS, mkAS := bAS.(*AS)
	println(mvAS, mkAS, mpAS != nil && mpAS.N == 8)

	bVB := makePtr(ValBox{2})
	_, mvVB := bVB.(ValBox)
	mpVB, mkVB := bVB.(*ValBox)
	println(mvVB, mkVB, mpVB != nil && (*mpVB).value == 2)

	bASV := makePtr(ASVal{3})
	_, mvASV := bASV.(ASVal)
	mpASV, mkASV := bASV.(*ASVal)
	println(mvASV, mkASV, mpASV != nil && (*mpASV).value == 3)

	bEmp := makePtr(Empty{})
	_, mvEmp := bEmp.(Empty)
	mpEmp, mkEmp := bEmp.(*Empty)
	println(mvEmp, mkEmp, mpEmp != nil)

	bInt := makePtr(42)
	_, mvInt := bInt.(int)
	mpInt, mkInt := bInt.(*int)
	println(mvInt, mkInt, mpInt != nil && *mpInt == 42)

	bArr := makePtr([2]int{4, 5})
	_, mvArr := bArr.([2]int)
	mpArr, mkArr := bArr.(*[2]int)
	println(mvArr, mkArr, mpArr != nil && (*mpArr)[1] == 5)

	bMy := makePtr(MyInt(6))
	_, mvMy := bMy.(MyInt)
	mpMy, mkMy := bMy.(*MyInt)
	println(mvMy, mkMy, mpMy != nil && *mpMy == 6)

	// Field address &w.V entering any and mutating through asserted pointer
	wb := Wrap[Box]{V: Box{3}}
	ab := ptrField(&wb)
	_, fbv := ab.(Box)
	fbp, fbk := ab.(*Box)
	if fbk {
		fbp.N = 30
	}
	println(fbv, fbk, wb.V.N)

	wa := Wrap[AS]{V: AS{4}}
	aa := ptrField(&wa)
	_, fav := aa.(AS)
	fap, fak := aa.(*AS)
	if fak {
		fap.N = 40
	}
	println(fav, fak, wa.V.N)

	// Slice element pointer boxed then value copied and boxed
	sb := []Box{{N: 1}}
	spB, svB := sliceElemPtrAndVal(sb)
	_, spBIsVal := spB.(Box)
	_, spBIsPtr := spB.(*Box)
	_, svBIsVal := svB.(Box)
	_, svBIsPtr := svB.(*Box)
	println(spBIsVal, spBIsPtr, svBIsVal, svBIsPtr)

	sa := []AS{{N: 2}}
	spA, svA := sliceElemPtrAndVal(sa)
	_, spAIsVal := spA.(AS)
	_, spAIsPtr := spA.(*AS)
	_, svAIsVal := svA.(AS)
	_, svAIsPtr := svA.(*AS)
	println(spAIsVal, spAIsPtr, svAIsVal, svAIsPtr)

	// *any holding Box stays *any (does not unwrap to *Box), complex128 stays boxed
	pa := makePtr[any](Box{5})
	_, paBox := pa.(*Box)
	paPtr, paAny := pa.(*any)
	println(paBox, paAny, paPtr != nil && (*paPtr).(Box).N == 5)

	pc := makePtr(complex(1, 2))
	_, pcVal := pc.(complex128)
	pcPtr, pcOk := pc.(*complex128)
	println(pcVal, pcOk, pcPtr != nil && *pcPtr == complex(1, 2))

	// Grouped vs expanded anonymous struct fields match identical type
	type AS1 = struct{ X, Y int }
	type AS2 = struct{ X int; Y int }
	var g any = AS1{1, 2}
	_, g1 := g.(AS1)
	_, g2 := g.(AS2)
	_, g3 := g.(struct{ X int; Y int })
	println(g1, g2, g3)

	// Type switch case T with T = AS rejects *AS and int
	println(ts[AS](any(&AS{1})) == nil, ts[AS](any(123)) == nil)
}`;
	const want =
		"false true true 7\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true true\n" +
		"false true 30\n" +
		"false true 40\n" +
		"false true true false\n" +
		"false true true false\n" +
		"false true true\n" +
		"false true true\n" +
		"true true true\n" +
		"true true\n";
	await assertAllTargetsOutput(src, want);
});

test("pointer-to-type-parameter scalar field, nil, new, complex, and interface comparisons (js, both)", async () => {
	const src = `package main


type Box struct{ N int }
type MyInt int
type AS = struct{ N int }
type Empty = struct{}
type Wrap[T any] struct{ V T }

func ptrOf[T any](v T) *T { return &v }
func ptrField[T any](w *Wrap[T]) any { return &w.V }
func nilPtr[T any]() any { var p *T; return p }
func newPtr[T any](v T) any { p := new(T); *p = v; return p }
func eqPtr[T any](v T, a any) (bool, bool) {
	p := &v
	a2 := any(p)
	sw := false
	switch a2 {
	case p:
		sw = true
	}
	return p == a, sw
}

func main() {
	// Scalar field pointer entering any
	wi := Wrap[int]{V: 5}
	ai := ptrField(&wi)
	_, fiv := ai.(int)
	fip, fik := ai.(*int)
	if fik {
		*fip = 50
	}
	println(fiv, fik, wi.V)

	// Plain *T for complex128 without entering any
	cp := ptrOf(complex(3, 4))
	println(*cp == complex(3, 4))

	// Typed nil *T entering any
	nb := nilPtr[Box]()
	nbp, nbk := nb.(*Box)
	na := nilPtr[AS]()
	nap, nak := na.(*AS)
	ni := nilPtr[int]()
	nip, nik := ni.(*int)
	nm := nilPtr[MyInt]()
	nmp, nmk := nm.(*MyInt)
	println(nb != nil && nbk && nbp == nil, na != nil && nak && nap == nil, ni != nil && nik && nip == nil, nm != nil && nmk && nmp == nil)

	// new(T) entering any
	newB := newPtr(Box{3})
	nb2, nb2k := newB.(*Box)
	newAS := newPtr(AS{4})
	na2, na2k := newAS.(*AS)
	newE := newPtr(Empty{})
	_, ne2k := newE.(*Empty)
	newI := newPtr(7)
	ni2, ni2k := newI.(*int)
	println(nb2k && nb2.N == 3, na2k && na2.N == 4, ne2k, ni2k && *ni2 == 7)

	// Comparing *T with interface
	e1, sw1 := eqPtr(Box{1}, any(&Box{1}))
	e2, sw2 := eqPtr(AS{1}, any(&AS{1}))
	e3, sw3 := eqPtr(5, any(5))
	println(e1, sw1, e2, sw2, e3, sw3)
}`;
	const want =
		"false true 50\n" +
		"true\n" +
		"true true true true\n" +
		"true true true true\n" +
		"false true false true false true\n";
	await assertJsTargetsOutput(src, want);
});

test("value switch on pointer-to-type-parameter and pointers against interface, nil, and pointer cases (js, both)", async () => {
	const src = `package main


type Box struct{ N int }
type MyInt int
type MyIntM int
func (m *MyIntM) Ping() int { return int(*m) }
type Pinger interface{ Ping() int }
type AS = struct{ N int }
type Empty = struct{}
type Wrap[T any] struct{ V T }

func (w *Wrap[T]) FieldPtrAny() any { return &w.V }

func (w *Wrap[T]) MatchFieldPtr(a any) bool {
	p := &w.V
	switch p {
	case a:
		return true
	}
	return false
}

func swPtr[T any](v T) (bool, bool, bool) {
	p := &v
	a := any(p)
	r1 := false
	switch p {
	case a:
		r1 = true
	}
	var np *T
	na := any(np)
	r2 := false
	switch np {
	case na:
		r2 = true
	}
	// Typed nil must not match nil interface, but must match literal nil.
	var nilAny any
	r3 := false
	switch np {
	case nilAny:
		r3 = false
	case nil:
		r3 = true
	}
	return r1, r2, r3
}

func swPtrOnly[T any](p *T, a any) bool {
	switch p {
	case a:
		return true
	}
	return false
}

func swMixedAndLabeled[T any](v T, other T) (int, int, int) {
	p := &v
	q := &v
	o := &other
	a := any(p)
	c1 := 0
L1:
	switch p {
	case nil:
		c1 = 1
	case o:
		c1 = 2
	case a:
		c1 = 3
		break L1
	}
	c2 := 0
L2:
	switch p2 := &v; p2 {
	case nil:
		c2 = 1
	case q:
		c2 = 2
		break L2
	case a:
		c2 = 3
	}
	var np *T
	c3 := 0
L3:
	switch np {
	case a:
		c3 = 1
	case nil:
		c3 = 2
		break L3
	}
	return c1, c2, c3
}

func swSliceElemPtr[T any](s []T) (bool, bool, bool) {
	p := &s[0]
	q := &s[0]
	a := any(p)
	a2 := any(q)
	r1, r2, r3 := false, false, false
	switch p {
	case q:
		r1 = true
	}
	switch p {
	case a:
		r2 = true
	}
	switch p {
	case a2:
		r3 = true
	}
	return r1, r2, r3
}

func swCallOnce[T any](v T) (int, bool) {
	p := &v
	a := any(p)
	calls := 0
	getP := func() *T {
		calls++
		return p
	}
	var other T
	o := &other
	var otherAny any = 999
	matched := false
	switch getP() {
	case nil:
	case o:
	case otherAny:
	case a:
		matched = true
	}
	return calls, matched
}

func swMultiFallReassign[T any](v1, v2 T) (bool, int, bool, bool) {
	p := &v1
	a := any(p)
	m1 := false
	switch p {
	case nil, a:
		m1 = true
	}
	ft := 0
	switch p {
	case a:
		ft += 10
		fallthrough
	case nil:
		ft += 1
	}
	_, stillVal := any(v1).(T)
	p = &v2
	m2 := false
	switch p {
	case a:
		m2 = true
	}
	return m1, ft, m2, stillVal
}

func swDoubleAndSlicePtr[T any](p *[]T, a any) (bool, bool, bool) {
	var npp **T
	na := any(npp)
	d1, d2 := false, false
	switch npp {
	case na:
		d1 = true
	}
	switch npp {
	case any(nil):
		d2 = true
	}
	s1 := false
	switch p {
	case a:
		s1 = true
	}
	return d1, d2, s1
}

func main() {
	r1, r2, r3 := swPtr(Empty{})
	println(r1, r2, r3)
	r1, r2, r3 = swPtr(Box{1})
	println(r1, r2, r3)
	r1, r2, r3 = swPtr(AS{1})
	println(r1, r2, r3)
	r1, r2, r3 = swPtr(5)
	println(r1, r2, r3)
	r1, r2, r3 = swPtr(MyInt(5))
	println(r1, r2, r3)
	r1, r2, r3 = swPtr(MyIntM(5))
	println(r1, r2, r3)
	r1, r2, r3 = swPtr([2]int{1, 2})
	println(r1, r2, r3)
	r1, r2, r3 = swPtr(complex(1, 2))
	println(r1, r2, r3)
	r1, r2, r3 = swPtr[any](Box{1})
	println(r1, r2, r3)

	// Switch-only generic function (relies on _stmtUsesTypeInfo for *T tag)
	var nb *Box
	var ne *Empty
	var nm *MyIntM
	ve := Empty{}
	pe := &ve
	println(swPtrOnly(nb, any(nb)), swPtrOnly(ne, any(ne)), swPtrOnly(nm, any(nm)), swPtrOnly(pe, any(pe)), swPtrOnly(nb, any(nil)))

	// Labeled switches, init switches, mixed cases (nil, *T, any)
	c1, c2, c3 := swMixedAndLabeled(Empty{}, Empty{})
	println(c1, c2, c3)
	c1, c2, c3 = swMixedAndLabeled(Box{1}, Box{2})
	println(c1, c2, c3)
	c1, c2, c3 = swMixedAndLabeled(MyIntM(1), MyIntM(2))
	println(c1, c2, c3)

	// Slice element pointers (&s[0] == &s[0] and interface cases)
	r1, r2, r3 = swSliceElemPtr([]int{10})
	println(r1, r2, r3)
	r1, r2, r3 = swSliceElemPtr([]Box{{10}})
	println(r1, r2, r3)
	r1, r2, r3 = swSliceElemPtr([]AS{{10}})
	println(r1, r2, r3)
	r1, r2, r3 = swSliceElemPtr([]Empty{{}})
	println(r1, r2, r3)
	r1, r2, r3 = swSliceElemPtr([]MyIntM{10})
	println(r1, r2, r3)

	// Generic struct method switching on &w.V
	we := Wrap[Empty]{V: Empty{}}
	wb := Wrap[Box]{V: Box{9}}
	wm := Wrap[MyIntM]{V: MyIntM(9)}
	println(we.MatchFieldPtr(we.FieldPtrAny()), wb.MatchFieldPtr(wb.FieldPtrAny()), wm.MatchFieldPtr(wm.FieldPtrAny()))

	// Concrete pointer & named tags against interface cases (any and named interface)
	var pb *Box
	ab := any(pb)
	var pi *int
	ai := any(pi)
	var pas *AS
	aas := any(pas)
	var pm MyIntM = 7
	ppm := &pm
	var ping Pinger = ppm
	var pmNil *MyIntM
	var pingNil Pinger = pmNil
	var nilPing Pinger
	var mi MyInt = 3
	ami := any(mi)
	rb, ri, ras, rm, rmNil, rmNotNil, rmi := false, false, false, false, false, true, false
	switch pb {
	case ab:
		rb = true
	}
	switch pi {
	case ai:
		ri = true
	}
	switch pas {
	case aas:
		ras = true
	}
	switch ppm {
	case ping:
		rm = true
	}
	switch pmNil {
	case nilPing:
		rmNotNil = false
	case pingNil:
		rmNil = true
	}
	switch mi {
	case ami:
		rmi = true
	}
	println(rb, ri, ras, rm, rmNil, rmNotNil, rmi)
	println(pb == ab, pi == ai, pas == aas, ppm == ping, pmNil == pingNil, pmNil == nilPing, mi == ami)

	// Call-once, multi-expr case, fallthrough, reassignment, value preservation
	callsE, matchE := swCallOnce(Empty{})
	callsM, matchM := swCallOnce(MyIntM(5))
	println(callsE, matchE, callsM, matchM)
	m1, ft, m2, sv := swMultiFallReassign(Empty{}, Empty{})
	println(m1, ft, m2, sv)
	m1, ft, m2, sv = swMultiFallReassign(Box{1}, Box{2})
	println(m1, ft, m2, sv)

	// Nested generic pointers (**T and *[]T) and reverse switch on any
	var npsl *[]int
	d1, d2, s1 := swDoubleAndSlicePtr(npsl, any(npsl))
	_, _, s2 := swDoubleAndSlicePtr(npsl, any(nil))
	revRes := 0
	switch any((*Box)(nil)) {
	case nil:
		revRes = 1
	case (*int)(nil):
		revRes = 2
	case (*Box)(nil):
		revRes = 3
	}
	println(d1, d2, s1, s2, revRes)
}`;
	const want =
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true true false\n" +
		"3 2 2\n" +
		"3 2 2\n" +
		"3 2 2\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true\n" +
		"true true true true true true true\n" +
		"true true true true true false true\n" +
		"1 true 1 true\n" +
		"true 11 false true\n" +
		"true 11 false true\n" +
		"true false true false 3\n";
	await assertJsTargetsOutput(src, want);
});

section("Generics — constraints on generic type instantiation");

const BOX_I = `package main
type I interface{ Foo() }
type Box[T I] struct{ V T }
`;

test("generic struct instantiation enforces its constraint", () => {
	const { errors } = compile(`${BOX_I}
func main() { _ = Box[int]{V: 1} }`);
	assertErrorContains(errors, "does not satisfy constraint");
});

test("generic struct in a var declaration enforces its constraint", () => {
	const { errors } = compile(`${BOX_I}
func main() { var b Box[int]; _ = b }`);
	assertErrorContains(errors, "does not satisfy constraint");
});

test("generic type instantiation checks the type argument count", () => {
	const { errors } = compile(`${BOX_I}
func main() { var b Box[int, int]; _ = b }`);
	assertErrorContains(errors, "type arguments");
});

test("generic type instantiation rejects a foreign unexported-method constraint", () => {
	withTempDir(
		{
			"util/util.go": `package util
type I interface{ foo() }
type Box[T I] struct{ V T }
`,
			"main.go": `package main
import "./util"
func main() { var b util.Box[int]; _ = b }
`,
		},
		(dir) => {
			assertThrows(() => compileDir(dir), "does not satisfy constraint");
		},
	);
});

test("generic type constraints accept satisfied, forward-declared and recursive uses", () => {
	const { errors } = compile(`package main
type I interface{ Foo() }
type Box[T I] struct{ V T }
var gb Box[Good]
type Wrapper struct{ B Box[Good] }
type Good struct{}
func (Good) Foo() {}
type Node[T comparable] struct{ Next *Node[T]; V T }
type GoodAlias[T I] = Box[T]
func Use[T I](b Box[T]) {}
func main() {
	_ = Box[Good]{}
	var a GoodAlias[Good]
	_ = a
	_ = Node[int]{}
	_ = gb
	_ = Wrapper{}
}`);
	assertEqual(errors.length, 0);
});

test("forward-declared generic type use is checked once methods are collected", () => {
	const { errors } = compile(`${BOX_I}
var gb Box[Bad]
type Bad struct{}
func main() {}`);
	assertErrorContains(errors, "does not satisfy constraint");
});

test("generic type constraints may name the declaration's own type parameters", () => {
	const { errors } = compile(`package main
type Cmp[T any] interface{ Less(T) bool }
type Tree[T Cmp[T]] struct{ v T }
type S[T any, U []T] struct{}
type Setter[T any] interface{ *T; Set(int) }
type Box2[T any, PT Setter[T]] struct{ v T }
type N int
func (a N) Less(b N) bool { return a < b }
type X struct{}
func (*X) Set(int) {}
func Mk[T any, PT Setter[T]]() Box2[T, PT] { var b Box2[T, PT]; return b }
func Ins[T Cmp[T]](t *Tree[T]) { var x Tree[T]; _ = x }
func main() {
	var x Tree[N]
	var s S[int, []int]
	var b Box2[X, *X]
	_, _, _ = x, s, b
	_ = Mk[X, *X]()
}`);
	assertEqual(errors.length, 0);
});

const TYPE_PARAM_ARG_PRELUDE = `package main
type I interface{ Foo() }
type Box[T I] struct{ V T }
`;

for (const [name, decl] of [
	["a function parameter", "func F[T any](b Box[T]) {}"],
	["a struct field", "type W[T any] struct{ b Box[T] }"],
	[
		"a map-keyed type",
		"type Set[T comparable] map[T]bool\nfunc F[T any](s Set[T]) {}",
	],
	["a generic alias", "type Good[T any] = Box[T]"],
	["a result type", "func mk[T any]() Box[T] { var b Box[T]; return b }"],
	[
		"a constraint of another interface",
		"type J interface{ Bar() }\nfunc F[T J](b Box[T]) {}",
	],
	[
		"a narrower type set",
		"type Num interface{ ~int | ~float64 }\ntype V[T Num] struct{ v T }\nfunc F[T ~int | ~string](a V[T]) {}",
	],
]) {
	test(`a type parameter argument must satisfy the constraint (${name})`, () => {
		const { errors } = compile(
			`${TYPE_PARAM_ARG_PRELUDE}${decl}\nfunc main() {}`,
		);
		assertErrorContains(errors, "does not satisfy");
	});
}

test("a type parameter argument that satisfies the constraint is accepted", () => {
	const { errors } = compile(`${TYPE_PARAM_ARG_PRELUDE}
type J interface{ I; Bar() }
func F[T I](b Box[T]) {}
func G[T J](b Box[T]) {}
type W[T I] struct{ b Box[T] }
func (b Box[T]) M() {}
type Num interface{ ~int | ~float64 }
type Big interface{ ~int | ~float64 | ~string }
type V[T Num] struct{ a T }
type U[T Big] struct{ a T }
func H[T Num](a V[T], b U[T]) {}
type Set[T comparable] map[T]bool
type Ord interface{ comparable; ~int | ~string }
func K[T Ord](s Set[T]) {}
type Good[T I] = Box[T]
type Later[T I] struct{ b Later2[T] }
type Later2[T I] struct{ b T }
func main() {}`);
	assertEqual(errors.length, 0);
});

test("instantiating a generic with a type-parameter argument no longer reaches the backend", () => {
	const { errors } = compile(`${TYPE_PARAM_ARG_PRELUDE}
func mk[T any]() Box[T] { var b Box[T]; return b }
func main() { _ = mk[string]() }`);
	assertErrorContains(errors, "does not satisfy constraint");
});

section("Generics — local type declarations");

for (const [name, decl, use] of [
	["struct", "type L[T any] struct{ k T }", "l := L[int]{k: 3}; _ = l"],
	["defined slice", "type L[T any] []T", "var x L[int]; _ = x"],
	["alias", "type L[T any] = []T", "var x L[int]; _ = x"],
]) {
	for (const target of ["js", "wasm"]) {
		test(`a function-local generic ${name} is rejected on ${target}`, () => {
			const src = `package main
func main() {
	${decl}
	${use}
}`;
			const { errors } =
				target === "wasm" ? compileWasm(src) : compile(src, { target });
			assertErrorContains(
				errors,
				"function-local type cannot have type parameters",
			);
		});
	}
}

test("package-level generic types and non-generic local types still compile", () => {
	const { errors } = compile(`package main
type G[T any] struct{ k T }
func main() {
	type L struct{ k int }
	_ = G[int]{k: 1}
	_ = L{k: 2}
}`);
	assertEqual(errors.length, 0);
});

section("Zero values of aliases of instantiated generic structs");

const runGenAllE1 = lazyAllTargetsSuite(`package main

import (
	"errors"
	"fmt"
)

type Pair[T any] struct{ A, B T }
type IntPair = Pair[int]
type PP = Pair[Pair[int]]
type Wrap struct{ P IntPair }

func CaseAliasGenStructZeroVar() {
	var p IntPair
	var q PP
	fmt.Println(p.A == 0, p.B, q.A.A)
}

func CaseAliasGenStructNewFieldMake() {
	n := new(IntPair)
	var w Wrap
	m := make([]IntPair, 1)
	fmt.Println(n.B, w.P.B, m[0].B)
}

func CaseErrorMethodExpr() {
	err := errors.New("boom")
	fmt.Println(error.Error(err))
}

func CaseErrorMethodValue() {
	f := error.Error
	fmt.Println(f(errors.New("x")))
}

type XExact int
type SExact[T any, U []T] struct{ u U }
func ShowExact[T XExact](v T) { println(v) }
func WrapExact[U XExact](u U) { ShowExact(u) }

func CaseExactConstraintSatisfied() {
	_ = SExact[int, []int]{}
	ShowExact(XExact(2))
	WrapExact(XExact(3))
}

func IdAUnion[T ~int | ~string](x T) T { return x }
func IdBSub[T ~int](x T) T              { return IdAUnion(x) }

func CaseTypeParamSubsetAccepted() {
	println(IdBSub(3))
}

func fCmpAny[T comparable](a T, b any) bool { return a == b }

func CaseTypeParamCmpAny() {
	println(fCmpAny(1, 1), fCmpAny(1, "x"))
}

type GEq[T any] struct{ V T }
type GGEq[T any] struct{ In GEq[T] }
func eqGG[T comparable](a GGEq[T]) bool { return a != a }

func CaseEmbeddedGenComparable() {
	var a GGEq[int]
	println(a != a, eqGG(a))
}

func main() {}
`);

test("var of an alias of an instantiated generic struct is zeroed", async () => {
	await runGenAllE1("CaseAliasGenStructZeroVar", "true 0 0\n");
});

test("new, struct fields and make of the alias keep their zero values", async () => {
	await runGenAllE1("CaseAliasGenStructNewFieldMake", "0 0 0\n");
});

section("error as a method-expression / method-value base");

test("error.Error(err) is a method expression on every target", async () => {
	await runGenAllE1("CaseErrorMethodExpr", "boom\n");
});

test("f := error.Error is a method value of the interface type on every target", async () => {
	await runGenAllE1("CaseErrorMethodValue", "x\n");
});

section("Constraint satisfaction — every constraint kind");

// Compile errors of `src` on `js`, `both` and `wasm`.
const rejectedOnAllTargets = (src, want) => {
	for (const target of ["js", "both", "wasm"]) {
		const { errors } =
			target === "wasm" ? compileWasm(src) : compile(src, { target });
		try {
			assertErrorContains(errors ?? [], want);
		} catch (e) {
			throw new Error(`${target}: ${e.message}`);
		}
	}
};

for (const [name, src, want] of [
	[
		"a type argument outside an exact-type constraint of a generic type",
		`package main
type S[T any, U []T] struct{}
func main() { var x S[int, []string]; _ = x }
`,
		"[]string does not satisfy []int",
	],
	[
		"a type argument outside an exact-type constraint of a generic function",
		`package main
func G[T any, U []T](u U) {}
func main() { G[int, []string](nil) }
`,
		"[]string does not satisfy []int",
	],
	[
		"a defined type outside a plain type constraint of a function",
		`package main
type X int
type Y int
func Show[T X](v T) {}
func main() { Show(Y(1)) }
`,
		"Y does not satisfy X",
	],
	[
		"a defined type outside a plain type constraint of a generic type",
		`package main
type X int
type Y int
type B[T X] struct{}
func main() { var b B[Y]; _ = b }
`,
		"Y does not satisfy X",
	],
	[
		"a type parameter as the constraint of a generic type",
		`package main
type Box[T T] struct{}
func main() {}
`,
		"cannot use a type parameter as constraint",
	],
	[
		"a type parameter as the constraint of a generic function",
		`package main
func F[T any, U T]() {}
func main() {}
`,
		"cannot use a type parameter as constraint",
	],
	[
		"a type parameter with a wider constraint than the plain type",
		`package main
type X int
func Show[T X](v T) {}
func Wrap[U any](u U) { Show(u) }
func main() {}
`,
		"does not satisfy",
	],
]) {
	test(`${name} is rejected`, () => rejectedOnAllTargets(src, want));
}

test("a type argument identical to an exact-type constraint satisfies it", async () => {
	await runGenAllE1("CaseExactConstraintSatisfied", "2\n3\n");
});

section("Constraint satisfaction — type parameters as arguments and operands");

for (const [name, src, want] of [
	[
		"a type parameter argument whose set is outside the callee's set",
		`package main
func IdA[T ~int](x T) T { return x }
func IdB[T ~string](x T) T { return IdA(x) }
func main() {}
`,
		"does not satisfy ~int",
	],
	[
		"a type parameter argument over a wider union than the callee's",
		`package main
func IdA[T ~int](x T) T { return x }
func IdB[T ~int | ~int8](x T) T { return IdA(x) }
func main() {}
`,
		"does not satisfy ~int",
	],
	[
		"a type parameter compared with an error operand",
		`package main
func f[T comparable](a T, b error) bool { return a == b }
func main() {}
`,
		"mismatched types T and error",
	],
	[
		"a type parameter compared with a method interface operand",
		`package main
import "fmt"
func f[T comparable](a T, b fmt.Stringer) bool { return a == b }
func main() {}
`,
		"mismatched types T and fmt.Stringer",
	],
	[
		"a switch case of an interface type on a type parameter",
		`package main
func f[T comparable](a T, b error) bool {
	switch a {
	case b:
		return true
	}
	return false
}
func main() {}
`,
		"invalid case b in switch on a",
	],
	[
		"a type parameter compared with a concrete type",
		`package main
func f[T comparable](a T, b int) bool { return a == b }
func main() {}
`,
		"mismatched types T and int",
	],
	[
		"a pointer argument beside a map key of another type",
		`package main
type S struct{}
func put[K comparable](m map[K]int, k K) { m[k] = 1 }
func main() { m := map[any]int{}; put(m, &S{}) }
`,
		"type *S of &S{} does not match inferred type any for K",
	],
]) {
	test(`${name} is rejected`, () => rejectedOnAllTargets(src, want));
}

test("a type parameter argument whose set lies inside the callee's set is accepted", async () => {
	await runGenAllE1("CaseTypeParamSubsetAccepted", "3\n");
});

test("a type parameter compared with an any operand", async () => {
	await runGenAllE1("CaseTypeParamCmpAny", "true false\n");
});

test("embedding G[T] in GG[T] keeps comparability for a comparable T", async () => {
	await runGenAllE1("CaseEmbeddedGenComparable", "false false\n");
});

section("Receiver type parameters — spelled names and declared constraints");

const runGenAllE2 = lazyAllTargetsSuite(`package main

type BoxV[T any] struct{ V T }
func (b BoxV[U]) M() U { return b.V }

type I interface{ Foo() string }
type A struct{}
func (A) Foo() string { return "foo" }

type BoxI[T I] struct{ V T }
func (b BoxI[T]) M() { println(b.V.Foo()) }

type BoxIU[T I] struct{ V T }
func (b BoxIU[U]) M() string { return b.V.Foo() }

type Num interface{ ~int | ~float64 }
type Acc[T Num] struct{ S T }
func (a *Acc[N]) Add(x N) { a.S += x }
func (a Acc[N]) Zero() N  { var z N; return z }

type Pair[K comparable, V comparable] struct{ K K; V V }
func (p Pair[A, B]) Swap() Pair[B, A] { return Pair[B, A]{p.V, p.K} }

func CaseRecvValRename() { println(BoxV[int]{3}.M()) }
func CaseRecvConstraintFieldVal() { BoxI[A]{}.M() }
func CaseRecvRenamedZero() {
	a := Acc[int]{}
	a.Add(3)
	a.Add(4)
	println(a.S, a.Zero())
}
func CaseRecvSwappedPair() {
	q := Pair[int, string]{1, "a"}.Swap()
	println(q.K, q.V)
}
func CaseRecvConstraintKept() { println(BoxIU[A]{}.M()) }

func main() {}
`);

const runGenAllE3 = lazyAllTargetsSuite(`package main

import "fmt"

type BoxPtr[T any] struct{ V T }
func (b *BoxPtr[U]) M() U { return b.V }

type I interface{ Foo() string }
type A struct{}
func (A) Foo() string { return "foo" }
type BoxPtrI[T I] struct{ V T }
func (b *BoxPtrI[T]) M() { println(b.V.Foo()) }

func CaseRecvPtrRename() { println((&BoxPtr[int]{3}).M()) }
func CaseRecvConstraintFieldPtr() { (&BoxPtrI[A]{}).M() }

type NInt int
func ShowN[T ~int](v T)              { fmt.Println(v) }
func WrapN[U int](u U)               { ShowN(u) }
func IdAN[T ~int | string](x T) T    { return x }
func IdBN[U int](x U) U              { return IdAN(x) }
func IdCN[U ~int](x U) U             { return IdAN(x) }

func CasePeerUnionApproxInside() {
	WrapN(3)
	fmt.Println(IdBN(4), IdCN(NInt(5)))
}

type B[T any] struct{ V T }
func (b B[T]) Get() T      { return b.V }
func (b *B[T]) Set(v T)    { b.V = v }
type AliasB[T any] = B[T]

type BoxA[T any] struct{ V T }
func (b BoxA[T]) Get() T { return b.V }
type AA[T any] = BoxA[T]

func CaseInstAliasConv() {
	b := B[int]{5}
	fmt.Println(AliasB[int](b))
}
func CaseInstAliasMethodExpr() {
	println(AliasB[int].Get(B[int]{6}))
}
func CaseGenAliasMethodExpr() {
	f := AA[int].Get
	_ = AA[int].Get(BoxA[int]{1})
	println(f(BoxA[int]{1}))
}
func CasePtrInstAliasMethodExpr() {
	b := &B[int]{}
	(*AliasB[int]).Set(b, 4)
	println(b.V)
}
func CaseInstAliasAssertLit() {
	var x any = AliasB[int]{5}
	_, ok := x.(AliasB[int])
	fmt.Println(ok, AliasB[int]{5})
}

func main() {}
`);

const runGenAllE4 = lazyAllTargetsSuite(`package main

import "fmt"

type T string
type BoxR[T any] struct{ V T }
func (b BoxR[U]) M(x T) { var y T = x; fmt.Println(b.V, y) }

type BoxBlank[T any] struct{ V T }
func (b BoxBlank[_]) M(x T) { fmt.Println(b.V, x) }
func (b BoxBlank[_]) Is(x any) bool { _, ok := x.(T); return ok }

type PairR[A any, B any] struct{ a A; b B }
func (p PairR[_, _]) M()                { fmt.Println(p.a, p.b) }
func (p PairR[X, _]) F() X              { return p.a }
func (p PairR[_, Y]) K() PairR[Y, Y]    { return PairR[Y, Y]{p.b, p.b} }
func ZeroR[T any](x T) T                { var z T; return z }
func (p PairR[_, _]) MZero()            { fmt.Printf("%q %v\\n", ZeroR(p.b), ZeroR(p.a)) }
func (p *PairR[_, Y]) Set(y Y)          { p.b = y; p.a = ZeroR(p.a) }

type PairSwap[A any, B interface{ ~[]A }] struct{ a A; b B }
func (p PairSwap[B, A]) M() B { return p.b[0] }

type PairPeer[A any, B interface{ ~[]A }] struct{ a A; b B }
func (p PairPeer[A, B]) M() int { var x B = p.b; return len(x) }

type ICmp interface{ Foo() }
type XCmp int
func (XCmp) Foo() {}
func fCmpIface[T interface{ ~int; Foo() }](a T, b ICmp) bool { return a == b }
func gCmpIface[T interface{ ~int; Foo() }](a ICmp, b T) bool { return a != b }

func fVar[T any](a ...T) T      { var z T; if len(a) > 0 { z = a[len(a)-1] }; return z }
func gVar[T any](a T, b ...T) T { return a }
type MyInt int

func CaseBlankRenamedWithPkgT() { BoxR[int]{42}.M("hello") }
func CaseBlankRecvWithPkgT() {
	BoxBlank[int]{42}.M("hello")
	fmt.Println(BoxBlank[int]{}.Is(T("a")), BoxBlank[int]{}.Is(1))
}
func CaseBlankAndRenamedRecv() {
	p := PairR[int, string]{1, "s"}
	p.M()
	fmt.Println(p.F(), p.K())
}
func CaseGenCallsInferredBlank() {
	p := PairR[int, string]{1, "s"}
	p.MZero()
	p.Set("t")
	fmt.Println(p)
}
func CaseSwappedRecvPeer() { println(PairSwap[int, []int]{1, []int{99}}.M()) }
func CasePeerInMethod()    { println(PairPeer[int, []int]{1, []int{99}}.M()) }
func CaseTypeParamCmpImplIface() {
	println(fCmpIface(XCmp(1), XCmp(1)), gCmpIface(XCmp(1), XCmp(2)))
}
func CaseVariadicInferEveryArg() {
	fmt.Printf("%T %v\\n", fVar(1, 2.5), fVar(1, 2.5))
	fmt.Printf("%T\\n", gVar(1, 2.5, 3))
	var m MyInt = 3
	fmt.Printf("%T %T\\n", fVar(m, 4), fVar(4, m))
	xs := []int{1, 2}
	fmt.Printf("%T %T\\n", fVar(xs...), gVar(1, xs...))
}

func main() {}
`);

for (const [name, fnName, out] of [
	[
		"a value receiver that renames the type parameter",
		"CaseRecvValRename",
		"3\n",
	],
	[
		"a pointer receiver that renames the type parameter",
		"CaseRecvPtrRename",
		"3\n",
	],
	[
		"a constraint method called on a field in a value receiver method",
		"CaseRecvConstraintFieldVal",
		"foo\n",
	],
	[
		"a constraint method called on a field in a pointer receiver method",
		"CaseRecvConstraintFieldPtr",
		"foo\n",
	],
	[
		"a renamed type parameter that keeps its zero value",
		"CaseRecvRenamedZero",
		"7 0\n",
	],
	[
		"a renamed type parameter in a swapped instance",
		"CaseRecvSwappedPair",
		"a 1\n",
	],
	[
		"a renamed type parameter that keeps its constraint method",
		"CaseRecvConstraintKept",
		"foo\n",
	],
]) {
	test(`${name} works`, async () => {
		const suite =
			fnName === "CaseRecvPtrRename" || fnName === "CaseRecvConstraintFieldPtr"
				? runGenAllE3
				: runGenAllE2;
		await suite(fnName, out);
	});
}

test("renamed receiver type parameters keep the declared constraints", () =>
	rejectedOnAllTargets(
		`package main
type Pair[K comparable, V any] struct{ K K; V V }
func (p Pair[A, B]) Swap() Pair[B, A] { return Pair[B, A]{p.V, p.K} }
func main() {}
`,
		"B does not satisfy comparable",
	));

section("Type sets — approximation terms, peer constraints, blank receivers");

for (const [name, src, want] of [
	[
		"a ~int type parameter passed to an int | string constraint",
		`package main
func IdA[T int | string](x T) T { return x }
func IdB[U ~int](x U) U { return IdA(x) }
func main() {}
`,
		"U does not satisfy int | string",
	],
	[
		"a ~int type parameter passed to an int constraint",
		`package main
func Show[T int](v T) {}
func Wrap[U ~int](u U) { Show(u) }
func main() {}
`,
		"U does not satisfy int",
	],
	[
		"a ~int type parameter as the argument of a generic type constrained by int",
		`package main
type B[T int | string] struct{}
func Wrap[U ~int]() { var b B[U]; _ = b }
func main() {}
`,
		"U does not satisfy int | string",
	],
	[
		"the declared name of a blank receiver type parameter",
		`package main
type Box[T any] struct{ V T }
func (b Box[_]) M() T { return b.V }
func main() {}
`,
		"Unknown type 'T'",
	],
	[
		"a type parameter ordered against an interface on the right",
		`package main
type I interface{ Foo() }
func f[T interface{ ~int; Foo() }](a T, b I) bool { return a < b }
func main() {}
`,
		"invalid operation: a < b (type parameter I cannot use operator <)",
	],
	[
		"an interface ordered against a type parameter on the right",
		`package main
type I interface{ Foo() }
func f[T interface{ ~int; Foo() }](a I, b T) bool { return a >= b }
func main() {}
`,
		"invalid operation: a >= b (type parameter T cannot use operator >=)",
	],
	[
		"a type parameter embedded in its own interface constraint",
		`package main
type Box[T interface{ T }] struct{}
func main() {}
`,
		"term cannot be a type parameter",
	],
	[
		"a type parameter as a union term of its own constraint",
		`package main
type Box[T ~int | T] struct{}
func main() {}
`,
		"term cannot be a type parameter",
	],
	[
		"a peer type parameter as a union term of an interface constraint",
		`package main
func F[T any, U interface{ int | T }]() {}
func main() {}
`,
		"term cannot be a type parameter",
	],
	[
		"a peer type parameter embedded in a function's interface constraint",
		`package main
func F[T any, U interface{ T; M() }]() {}
func main() {}
`,
		"term cannot be a type parameter",
	],
	[
		"a type parameter as an approximation term of a generic type",
		`package main
type Box[T any, U ~T] struct{}
func main() {}
`,
		"type in term ~T cannot be a type parameter",
	],
	[
		"two blank receiver type parameters compared with each other",
		`package main
type Pair[A comparable, B comparable] struct{ a A; b B }
func (p Pair[_, _]) M() bool { return p.a == p.b }
func main() {}
`,
		"mismatched types _ and _",
	],
	[
		"a variadic argument that does not match the inferred type",
		`package main
type S struct{}
func f[T any](a ...T) {}
func main() { var x any = 1; f(x, &S{}) }
`,
		"in call to f, type *S of &S{} does not match inferred type any for T",
	],
	[
		"a trailing variadic argument that does not match the inferred type",
		`package main
type S struct{}
func f[T any](a T, b ...T) {}
func main() { var x any = 1; f(x, x, &S{}) }
`,
		"in call to f, type *S of &S{} does not match inferred type any for T",
	],
]) {
	test(`${name} is rejected`, () => rejectedOnAllTargets(src, want));
}

for (const [name, suite, fnName, out] of [
	[
		"type parameters whose ~int set lies inside the callee's set",
		runGenAllE3,
		"CasePeerUnionApproxInside",
		"3\n4 5\n",
	],
	[
		"a renamed receiver next to a package type of the declared name",
		runGenAllE4,
		"CaseBlankRenamedWithPkgT",
		"42 hello\n",
	],
	[
		"a blank receiver next to a package type of the declared name",
		runGenAllE4,
		"CaseBlankRecvWithPkgT",
		"42 hello\ntrue false\n",
	],
	[
		"blank and renamed receiver type parameters of one type",
		runGenAllE4,
		"CaseBlankAndRenamedRecv",
		"1 s\n1 {s s}\n",
	],
	[
		"generic calls inferred from blank receiver type parameters",
		runGenAllE4,
		"CaseGenCallsInferredBlank",
		'"" 0\n{0 t}\n',
	],
	[
		"swapped receiver type parameter names with a peer constraint",
		runGenAllE4,
		"CaseSwappedRecvPeer",
		"99\n",
	],
	[
		"a peer constraint used inside a method of a generic type",
		runGenAllE4,
		"CasePeerInMethod",
		"1\n",
	],
	[
		"a type parameter compared with an interface it implements",
		runGenAllE4,
		"CaseTypeParamCmpImplIface",
		"true true\n",
	],
	[
		"a variadic call inferring from every argument",
		runGenAllE4,
		"CaseVariadicInferEveryArg",
		"float64 2.5\nfloat64\nmain.MyInt main.MyInt\nint int\n",
	],
]) {
	test(`${name} works`, () => suite(fnName, out));
}

// Instantiated generic aliases in expression position.
for (const [name, fnName, out] of [
	["an instantiated alias converts a value", "CaseInstAliasConv", "{5}\n"],
	[
		"an instantiated alias is a method-expression base",
		"CaseInstAliasMethodExpr",
		"6\n",
	],
	[
		"a generic alias of a generic type is a method-expression base",
		"CaseGenAliasMethodExpr",
		"1\n",
	],
	[
		"a pointer to an instantiated alias is a method-expression base",
		"CasePtrInstAliasMethodExpr",
		"4\n",
	],
	[
		"an instantiated alias stays usable in assertions and literals",
		"CaseInstAliasAssertLit",
		"true {5}\n",
	],
]) {
	test(`${name}`, () => runGenAllE3(fnName, out));
}

// ═════════════════════════════════════════════════════════════
// mentionsTypeParam: one traversal, three option sets
// ═════════════════════════════════════════════════════════════

section("Generics — mentionsTypeParam");

{
	const T = { kind: "typeParam", name: "T" };
	const INT = { kind: "basic", name: "int" };
	const fn = (...params) => ({ kind: "func", params, returns: [] });
	const inner = {
		kind: "named",
		name: "Inner",
		typeArgs: [T],
		underlying: { kind: "struct", fields: new Map([["v", T]]) },
	};
	const node = { kind: "named", name: "Node", typeArgs: [], underlying: null };
	node.underlying = {
		kind: "struct",
		fields: new Map([["next", { kind: "pointer", base: node }]]),
	};
	let deep = T;
	for (let i = 0; i < 17; i++) deep = { kind: "slice", elem: deep };
	const iface = (name) => ({
		kind: "interface",
		...(name ? { name } : {}),
		methods: new Map([["M", fn(T)]]),
	});
	const struct = (name, fields) => ({
		kind: "struct",
		...(name ? { name } : {}),
		fields: new Map(Object.entries(fields)),
	});
	// [name, type, default, followUnderlying+skipNamedComposite, skipNamedComposite]
	const shapes = [
		["bare typeParam", T, true, true, true],
		["basic int", INT, false, false, false],
		["[]T", { kind: "slice", elem: T }, true, true, true],
		["*T", { kind: "pointer", base: T }, true, true, true],
		["map[int]T", { kind: "map", key: INT, value: T }, true, true, true],
		["func(T)", fn(T), true, true, true],
		["func(int)", fn(INT), false, false, false],
		[
			"named with typeArgs",
			{ kind: "named", name: "G", typeArgs: [T], underlying: INT },
			true,
			true,
			true,
		],
		[
			"named, only underlying mentions T",
			{
				kind: "named",
				name: "Box",
				typeArgs: [],
				underlying: { kind: "slice", elem: T },
			},
			false,
			true,
			false,
		],
		["anonymous struct with T field", struct(null, { a: T }), true, true, true],
		[
			"anonymous struct without T",
			struct(null, { a: INT }),
			false,
			false,
			false,
		],
		["named struct with T field", struct("S", { a: T }), true, false, false],
		[
			"named struct embedding Inner[T]",
			struct("S2", { Inner: inner }),
			true,
			false,
			false,
		],
		["anonymous interface{ M(T) }", iface(null), true, true, true],
		["named interface{ M(T) }", iface("I"), true, false, false],
		["self-referential named type", node, false, false, false],
		["T nested 17 levels deep", deep, true, true, true],
	];
	for (const [name, t, dflt, lowering, js] of shapes) {
		test(`mentionsTypeParam: ${name}`, () => {
			assertEqual(mentionsTypeParam(t), dflt, "default");
			assertEqual(
				mentionsTypeParam(t, {
					followUnderlying: true,
					skipNamedComposite: true,
				}),
				lowering,
				"followUnderlying + skipNamedComposite",
			);
			assertEqual(
				mentionsTypeParam(t, { skipNamedComposite: true }),
				js,
				"skipNamedComposite",
			);
			assertEqual(loweringMentionsTypeParam(t), lowering, "lowering preset");
			assertEqual(jsMentionsTypeParam(t), js, "JS backend preset");
		});
	}
}

section("Generics — struct definition expansion clones the AST");

test("_expandGenericStructDefs clones a base StructType holding cyclic and BigInt annotations", () => {
	const source = `package main
type Base struct{ Next *Base; N int64 }
type S[T any] Base
`;
	const ast = new Parser(
		new Lexer(source, "test.go").tokenize(),
		"test.go",
		source,
	).parse();
	const decls = ast.decls.filter((d) => d.kind === "TypeDecl");
	const base = decls.find((d) => d.name === "Base");
	const gen = decls.find((d) => d.name === "S");
	base.type._type = { self: null };
	base.type._type.self = base.type._type;
	base.type._const = 10n;
	base.type.fields[0]._extra = { x: 1 };
	new TypeChecker()._expandGenericStructDefs(decls);
	const copy = gen.type;
	assertEqual(copy.kind, "StructType");
	assert(copy !== base.type, "copy is a new node");
	assertEqual(copy._line, base.type._line);
	assertEqual(copy._col, base.type._col);
	const stray = [];
	const seen = new Set();
	const shared = [];
	const walk = (n, o) => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		if (n === o) shared.push(n);
		for (const k of Object.keys(n)) {
			if (k.startsWith("_") && k !== "_line" && k !== "_col") stray.push(k);
			walk(n[k], o);
		}
	};
	walk(copy, null);
	assertEqual(stray.length, 0, `stray keys: ${stray}`);
	const baseNodes = new Set();
	const collect = (n) => {
		if (!n || typeof n !== "object" || baseNodes.has(n)) return;
		baseNodes.add(n);
		for (const k of Object.keys(n)) if (!k.startsWith("_")) collect(n[k]);
	};
	collect(base.type);
	for (const n of seen)
		assert(!baseNodes.has(n), "copy shares a node with Base");
});

test("a checked function declaration carries no _returnType tag", () => {
	const source = `package main
func f() int { return 1 }
func main() { println(f()) }
`;
	const ast = new Parser(
		new Lexer(source, "test.go").tokenize(),
		"test.go",
		source,
	).parse();
	new TypeChecker().check(ast);
	for (const d of ast.decls)
		assertEqual(d._returnType, undefined, "no _returnType");
});

// ═════════════════════════════════════════════════════════════
// Local names by binding
// ═════════════════════════════════════════════════════════════

const runGenJsTail = lazyOutputSuite(
	`package main

import (
	"fmt"
	"slices"
)

func fRen[T any](x T) T     { true := x; return true }
func gRen[T any](x T) T     { yield := x; return yield }
func hRen[T any](x T) T     { var true T = x; return true }
func kRen[T any](true T) T  { return true }

func CaseRenamedBindingTypeParam() {
	println(fRen(42), gRen(43), hRen(44), kRen(45))
}

func fConc(x int) int     { true := x; return true }
func gConc(x []int) []int { true := x; return true }

func CaseRenamedBindingConcrete() {
	fmt.Println(fConc(7), gConc([]int{1, 2}))
}

type PClone struct{ A int }
func fClone[T any](x T) (T, T) { true := x; y := true; return true, y }

func CaseRenamedStructCloneOnRead() {
	a, b := fClone(PClone{3})
	a2, b2 := fClone(PClone{4})
	fmt.Println(a, b, a2, b2)
}

func FInt32Tp[int32 any](x int32) []int32    { return []int32{x} }
func GInt32Tp[int32 any](x int32) []int32    { s := make([]int32, 1); s[0] = x; return s }
func HInt32Tp[int32 any](x int32) [1]int32   { return [1]int32{x} }

func CaseTypeParamInt32NotElement() {
	println(FInt32Tp("ok")[0], GInt32Tp("ok2")[0], HInt32Tp("ok3")[0])
}

func FRealInt32[T any](x T) []int32 { return []int32{2147483647} }

func CaseControlRealInt32Slice() {
	s := FRealInt32(1)
	s[0]++
	println(s[0])
}

func doAppendTp[S ~[]byte](s S, x string) S { return append(s, x...) }
func appv[S ~[]byte](s S, v []byte) S       { return append(s, v...) }

func CaseAppendTypeParamByteSlice() {
	var nilB []byte
	a := doAppendTp(nilB, "hi")
	a[0] += 200
	a[1] += 200
	fmt.Println(a)
	b := appv([]byte(nil), []byte{255, 2})
	b[0]++
	fmt.Println(b)
	var c []byte
	c = appv(c, []byte{255})
	c[0]++
	fmt.Println(c)
}

func app1[S ~[]E, E any](s S, e E) S { return append(s, e) }

func CaseAppendElementTypedKind() {
	a := app1([]int32(nil), int32(2147483647))
	a[0]++
	fmt.Println(a)
	b := app1([]byte(nil), byte(255))
	b[0]++
	fmt.Println(b)
	c := app1([]int(nil), 5)
	fmt.Println(c)
}

type St struct{ A int }
func cpS[S ~[]St](dst, src S)  { copy(dst, src) }
func cp[E any](dst, src []E)   { copy(dst, src) }

func CaseCopyTypeParamSliceClones() {
	a := []St{{1}, {2}}
	b := []St{{99}, {2}}
	cpS(b, a)
	a[0].A = 99
	fmt.Println(a, b)
	x := [][1]int{{1}}
	y := [][1]int{{7}}
	cp(x, y)
	y[0][0] = 0
	fmt.Println(x, y)
	p := []int{1, 2}
	q := []int{9, 8, 7}
	cp(p, q)
	fmt.Println(p)
}

func ap[E any](dst, src []E) []E              { return append(dst, src...) }
func apS[S ~[]E, E any](dst, src S) S         { return append(dst, src...) }

func CaseAppendSpreadClonesStruct() {
	t := []St{{5}}
	r := ap([]St{{1}}, t)
	t[0].A = 0
	fmt.Println(r, t)
	u := []St{{6}}
	r2 := apS([]St(nil), u)
	u[0].A = 0
	fmt.Println(r2, u)
	v := [][1]int{{3}}
	r3 := ap([][1]int(nil), v)
	v[0][0] = 0
	fmt.Println(r3, v)
}

type StackT[E any] struct{ items []E }
func (s *StackT[E]) Push(e E)      { s.items = append(s.items, e) }
func (s *StackT[E]) PushAll(es []E) { s.items = append(s.items, es...) }
func (s *StackT[E]) Fill(es []E)   { copy(s.items, es) }
func wrap[E any](e E) []E          { var r []E; r = append(r, e); return r }
func two[E any](e E) []E           { return wrap(e) }

func CaseAppendCopyStructMethods() {
	var a StackT[int16]
	a.Push(32767)
	a.items[0]++
	fmt.Println(a.items)
	var c StackT[St]
	t := []St{{1}}
	c.PushAll(t)
	t[0].A = 5
	c.Fill([]St{{8}})
	fmt.Println(c.items, t)
	x := two(uint16(65535))
	x[0]++
	fmt.Println(x)
	fmt.Println(two(300), two("s"))
}

func mkT[E any](n int) []E              { return make([]E, n) }
func mkcT[E any](n, c int) []E          { return make([]E, n, c) }
func mkST[S ~[]E, E any](n int) S       { return make(S, n) }
func mkScT[S ~[]E, E any](n int) S      { return make(S, n, n+2) }
func outerT[E any](n int) []E           { return mkT[E](n) }
type BufT[E any] struct{ b []E }
func (b *BufT[E]) Init(n int) { b.b = make([]E, n) }

func CaseMakeTypeParamSliceKind() {
	c := mkT[int16](1)
	c[0] = -32768
	c[0]--
	fmt.Println(c)
	d := mkcT[uint8](1, 4)
	d[0]--
	d = append(d, 255)
	d[1]++
	fmt.Println(d, len(d), cap(d))
	e := mkST[[]int32](1)
	e[0]--
	e[0] -= 2147483647
	e[0]--
	fmt.Println(e)
	f := mkScT[[]uint16](1)
	f[0]--
	fmt.Println(f, cap(f))
	g := outerT[int8](2)
	g[1] -= 127
	g[1] -= 2
	fmt.Println(g)
	var bb BufT[uint32]
	bb.Init(1)
	bb.b[0]--
	fmt.Println(bb.b)
	s := mkT[St](2)
	s[0].A = 5
	a := mkT[[2]int](2)
	a[0][1] = 5
	fmt.Println(s, a, mkT[int](1), mkT[string](1), mkT[*int](1))
}

func lit[E any](a, b E) []E            { return []E{a, b} }
func empty[E any](a E) []E             { s := []E{}; s = append(s, a); return s }
func litS[S ~[]E, E any](a E) S        { return S{a} }
func keyedS[S ~[]E, E any](a E) S      { return S{1: a} }
func nested[E any](a E) [][]E          { return [][]E{{a}} }
func keyed[E any](a E) []E             { return []E{2: a, 0: a} }
func sparse[E any](a E) []E            { return []E{40: a} }
func inMap[E any](a E) map[string][]E  { return map[string][]E{"x": {a}} }
type BoxLit[E any] struct{ s []E }
func boxes[E any](a E) []BoxLit[E]     { return []BoxLit[E]{{s: []E{a}}} }

func CaseSliceLitTypeParamElemKind() {
	l := lit[uint8](255, 0)
	l[0]++
	fmt.Println(l)
	e := empty[uint8](255)
	e[0]++
	fmt.Println(e)
	s := litS[[]int16](32767)
	s[0]++
	ks := keyedS[[]uint16](65535)
	ks[1]++
	ks[0]--
	fmt.Println(s, ks)
	n := nested[uint8](255)
	n[0][0]++
	fmt.Println(n)
	k := keyed[int8](127)
	k[2]++
	k[1]--
	fmt.Println(k)
	sp := sparse[uint8](255)
	sp[40]++
	sp[0]--
	fmt.Println(sp[0], sp[40], len(sp))
	m := inMap[int32](2147483647)
	m["x"][0]++
	b := boxes[uint8](255)
	b[0].s[0]++
	fmt.Println(m, b[0].s)
	f := lit[float32](16777216, 0.1)
	f[0]++
	fmt.Println(f)
	st := lit(St{1}, St{2})
	st[0].A = 9
	fmt.Println(st, lit(1, 2), lit("a", "b"), lit([2]int{1, 2}, [2]int{}))
}

type BSlice []uint8
func (b BSlice) M() int             { return len(b) }
type VSlice[E any] []E
func (v VSlice[E]) Len() int        { return len(v) }
func vlit[E any](a E) VSlice[E]     { return VSlice[E]{a} }
func vkey[E any](a E) VSlice[E]     { return VSlice[E]{1: a} }

func CaseNamedSliceLiteralsWithMethods() {
	b := BSlice{255}
	b[0]++
	v := vlit[uint8](255)
	v[0]++
	w := vkey[int16](32767)
	w[1]++
	fmt.Println(b, b.M(), v, v.Len(), w)
	x := VSlice[int16]{32767}
	x[0]++
	fmt.Println(x, vlit("s"))
}

func CaseSlicesRepeatGrowConcatKind() {
	w := slices.Repeat([]uint8{200}, 2)
	w[0] += 100
	fmt.Println(w)
	gr := slices.Grow([]int16(nil), 3)
	gr = append(gr, 32767)
	gr[0]++
	fmt.Println(gr)
	cc := slices.Concat([]uint8{255}, []uint8{1})
	cc[0]++
	fmt.Println(cc)
}

func main() {}
`,
	{ targets: ["js", "both"] },
);

section("Generics — renamed bindings of type-parameter type");

test("a local named like a JS literal and typed T reads back as itself", async () => {
	await runGenJsTail("CaseRenamedBindingTypeParam", "42 43 44 45\n");
});

test("control: a renamed local of a concrete type reads back as itself", async () => {
	await runGenJsTail("CaseRenamedBindingConcrete", "7 [1 2]\n");
});

test("a renamed struct local of type T is still cloned on read", async () => {
	await runGenJsTail("CaseRenamedStructCloneOnRead", "{3} {3} {4} {4}\n");
});

section("Generics — typed arrays by resolved element type");

test("a type parameter named int32 is not the int32 element type", async () => {
	await runGenJsTail("CaseTypeParamInt32NotElement", "ok ok2 ok3\n");
});

test("control: a real int32 slice stays a typed array", async () => {
	await runGenJsTail("CaseControlRealInt32Slice", "-2147483648\n");
});

test("append on a type-parameter byte slice allocates a typed array", async () => {
	await runGenJsTail("CaseAppendTypeParamByteSlice", "[48 49]\n[0 2]\n[0]\n");
});

test("append of an element on S ~[]E allocates by the instantiated element kind", async () => {
	await runGenJsTail("CaseAppendElementTypedKind", "[-2147483648]\n[0]\n[5]\n");
});

test("copy on a type-parameter slice clones struct and array elements", async () => {
	await runGenJsTail(
		"CaseCopyTypeParamSliceClones",
		"[{99} {2}] [{1} {2}]\n[[7]] [[0]]\n[9 8]\n",
	);
});

test("append(dst, src...) on a type parameter clones struct elements", async () => {
	await runGenJsTail(
		"CaseAppendSpreadClonesStruct",
		"[{1} {5}] [{0}]\n[{6}] [{0}]\n[[3]] [[0]]\n",
	);
});

test("append and copy in generic struct methods size and clone by the element type", async () => {
	await runGenJsTail(
		"CaseAppendCopyStructMethods",
		"[-32768]\n[{8}] [{5}]\n[0]\n[300] [s]\n",
	);
});

test("make on a type-parameter slice allocates by the instantiated element kind", async () => {
	await runGenJsTail(
		"CaseMakeTypeParamSliceKind",
		"[32767]\n[255 0] 2 4\n[2147483647]\n[65535] 3\n[0 127]\n[4294967295]\n[{5} {0}] [[0 5] [0 0]] [0] [] [<nil>]\n",
	);
});

test("slice literals of type-parameter elements use the instantiated element kind", async () => {
	await runGenJsTail(
		"CaseSliceLitTypeParamElemKind",
		"[0 0]\n[0]\n[-32768] [65535 0]\n[[0]]\n[127 -1 -128]\n255 0 41\nmap[x:[-2147483648]] [0]\n[1.6777216e+07 0.1]\n[{9} {2}] [1 2] [a b] [[1 2] [0 0]]\n",
	);
});

test("literals of named slice types with methods keep the element kind", async () => {
	await runGenJsTail(
		"CaseNamedSliceLiteralsWithMethods",
		"[0] 1 [0] 1 [0 -32768]\n[-32768] [s]\n",
	);
});

test("slices.Repeat, Grow and Concat keep the element kind", async () => {
	await runGenJsTail(
		"CaseSlicesRepeatGrowConcatKind",
		"[44 200]\n[-32768]\n[0 1]\n",
	);
});

section("Generics — duplicate type parameters and package-level names");

for (const [name, code] of [
	[
		"func type parameters",
		`package main\nfunc f[P, P any]() {}\nfunc main() {}`,
	],
	[
		"generic type parameters",
		`package main\ntype G[P, P any] struct{ v P }\nfunc main() {}`,
	],
	[
		"generic alias type parameters",
		`package main\ntype A[P, P any] = []P\nfunc main() {}`,
	],
	[
		"method receiver type arguments",
		`package main\ntype G[T any] struct{}\nfunc (g G[P, P]) m() {}\nfunc main() {}`,
	],
]) {
	test(`${name} repeating a name is rejected`, () => {
		const { errors } = compile(code);
		assertErrorContains(errors, "redeclared in this block");
	});
}

for (const [name, code] of [
	["var over type", `package main\nvar T = 1\ntype T int\nfunc main() {}`],
	["type over var", `package main\ntype T int\nvar T = 1\nfunc main() {}`],
	["func over var", `package main\nfunc F() {}\nvar F = 1\nfunc main() {}`],
	["var over func", `package main\nvar F = 1\nfunc F() {}\nfunc main() {}`],
	["const over type", `package main\nconst T = 1\ntype T int\nfunc main() {}`],
	["type over type", `package main\ntype T int\ntype T string\nfunc main() {}`],
	["var over var", `package main\nvar T = 1\nvar T = 2\nfunc main() {}`],
	[
		"const over const",
		`package main\nconst T = 1\nconst T = 2\nfunc main() {}`,
	],
]) {
	test(`package-level ${name} is rejected`, () => {
		const { errors } = compile(code);
		assertErrorContains(errors, "redeclared in this block");
	});
}

test("multiple init functions and blank names stay valid", () => {
	const { errors } = compile(`package main
func init() {}
func init() {}
var _ = 1
var _ = 2
func main() {}`);
	assertEqual(errors.length, 0);
});

// Indexing and slicing a type parameter whose core type is a pointer to an
// array: Go's shorthand for pointers to arrays (`p[i]`, `p[lo:hi]`).

test("a type parameter with a pointer-to-array core type can be indexed", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func store[P ~*[2]S](p P) {
	p[0] = S{1}
}

func main() {
	var a [2]S
	store(&a)
	a[1] = S{2}
	fmt.Println(a[0].A, a[1].A)
}
`,
		"1 2\n",
	);
});

test("a type parameter with a pointer-to-array core type can be sliced", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func tail[P ~*[2]int](p P) []int {
	return p[:]
}

func main() {
	a := [2]int{3, 4}
	s := tail(&a)
	s[0] = 9
	fmt.Println(s[0], s[1], a[0], a[1])
}
`,
		"9 4 9 4\n",
	);
});

test("indexing a type parameter without a pointer-to-array core is rejected", () => {
	const { errors } = compile(`package main
func f[T any](t T) int {
	return t[0]
}
func main() { _ = f(1) }`);
	assertErrorContains(errors, "Cannot index type T");
});

section("Generics — struct literals of type-parameter types");

test("keyed struct literal of a type parameter builds the instantiation", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type P struct{ A int }

func (p P) Get() int { return p.A * 10 }

func st[T ~struct{ A int }](a int) T { return T{A: a} }

func main() { fmt.Println(st[P](4).Get()) }
`,
		"40\n",
	);
});

test("positional struct literal of a type parameter builds the instantiation", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type P struct{ A int }

func (p P) Get() int { return p.A * 10 }

func st[T ~struct{ A int }](a int) T { return T{a} }

func main() { fmt.Println(st[P](4).Get()) }
`,
		"40\n",
	);
});

test("elided struct literals of a type parameter build the instantiation", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type P struct{ A int }

func (p P) Get() int { return p.A * 10 }

func f[T ~struct{ A int }]() []T { return []T{{A: 4}} }

func main() { xs := f[P](); fmt.Println(xs[0].Get()) }
`,
		"40\n",
	);
});

test("address-of a struct literal of a type parameter is the instantiation's pointer", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type P struct{ A int }

func mk[T ~struct{ A int }](a int) *T { return &T{A: a} }

func main() { p := mk[P](5); fmt.Println(*p) }
`,
		"{5}\n",
	);
});

test("elided address-of slice elements of a type parameter are the instantiation's pointers", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type P struct{ A int }

func f[T ~struct{ A int }]() []*T { return []*T{{A: 1}} }

func main() { xs := f[P](); fmt.Println(*xs[0]) }
`,
		"{1}\n",
	);
});

test("keyed struct literal of a type parameter whose field name matches a class binding", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type Inner struct{ A int }

type P struct{ Inner }

func mk[X ~struct{ Inner }](a int) X { return X{Inner: Inner{A: a}} }

func main() { p := mk[P](4); fmt.Println(p.Inner.A) }
`,
		"4\n",
	);
});

test("keyed struct literal of a type parameter whose field name matches an unrelated type", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type Node struct{ V int }

type P struct{ Node int }

func mk[X ~struct{ Node int }](a int) X { return X{Node: a} }

func main() { p := mk[P](4); fmt.Println(p.Node) }
`,
		"4\n",
	);
});

test("elided and address-of struct literals of a type parameter keep class-binding field names", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type Node struct{ V int }

type P struct{ Node int }

func f[X ~struct{ Node int }](a int) []X { return []X{{Node: a}} }

func mk[X ~struct{ Node int }](a int) *X { return &X{Node: a} }

func main() {
	xs := f[P](4)
	p := mk[P](5)
	fmt.Println(xs[0].Node, p.Node)
}
`,
		"4 5\n",
	);
});

test("keyed struct literal of a type parameter whose field name matches an imported type", async () => {
	await assertOutput(
		`package main

import (
	"fmt"

	"./lib"
)

type P struct{ Node int }

func mk[X ~struct{ Node int }](a int) X { return X{Node: a} }

func main() {
	var _ lib.Node
	p := mk[P](4)
	fmt.Println(p.Node)
}
`,
		"4\n",
		{
			targets: ["js", "both"],
			files: {
				"lib/lib.go": `package lib

type Node struct{ V int }
`,
			},
		},
	);
});

test("keyed struct literal of a type parameter with a JS-reserved field name", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type P struct{ new int }

func mk[X ~struct{ new int }](a int) X { return X{new: a} }

func main() { p := mk[P](4); fmt.Println(p.new) }
`,
		"4\n",
	);
});

test("keyed struct literal of a non-generic type keeps class-binding field names", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type Inner struct{ A int }

type Node struct{ V int }

type P struct{ Inner; Node int }

func main() {
	p := P{Inner: Inner{A: 4}, Node: 5}
	fmt.Println(p.Inner.A, p.Node)
}
`,
		"4 5\n",
	);
});

test("type-parameter struct literal shadowing a named wrapper type and empty literal", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T int

func (T) M() {}

type P struct{ A int }

func mk[T ~struct{ A int }](a int) (T, T) {
	return T{A: a}, T{}
}

func main() {
	a, b := mk[P](4)
	fmt.Println(a.A, b.A)
}
`,
		"4 0\n",
	);
});

test("nilable-union type parameter compares == nil and != nil on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func isNil[T interface{ ~map[string]int | ~[]int }](m T) (bool, bool) {
	return m == nil, m != nil
}

func isNilFn[T interface{ ~map[string]int | ~func() }](m T) bool {
	return m == nil
}

func main() {
	var m map[string]int
	var s []int
	var fn func()
	fmt.Println(isNil(m))
	fmt.Println(isNil(map[string]int{}))
	fmt.Println(isNil(s))
	fmt.Println(isNil([]int{}))
	fmt.Println(isNilFn(m), isNilFn(map[string]int{}), isNilFn(fn), isNilFn(func() {}))
}
`,
		"true false\nfalse true\ntrue false\nfalse true\ntrue false true false\n",
	);
});

test("map composite literal through a type parameter works on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T int

func (T) M() {}

func mk[T ~map[string]int](k string, v int) (T, T, T) {
	return T{k: v}, T{"lit": v + 1}, T{}
}

func main() {
	a, b, c := mk[map[string]int]("a", 1)
	fmt.Println(a["a"], b["lit"], len(c), c == nil)
}
`,
		"1 2 0 false\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
