// GoFront test suite — bracket lists: type arguments, indexes and type parameters

import { exprToTypeNode } from "../../../src/parser/type-expr.js";
import { opensTypeParams } from "../../../src/parser/type-param-split.js";
import {
	assertEqual,
	assertErrorContains,
	assertOutput,
	compile,
	Lexer,
	Parser,
	section,
	summarize,
	test,
} from "../helpers.js";

function parse(source) {
	const tokens = new Lexer(source, "t.go").tokenize();
	return new Parser(tokens, "t.go", source).parse();
}

section("exprToTypeNode");

const ident = (name) => ({ kind: "Ident", name });

test("Ident and SelectorExpr become TypeName", () => {
	assertEqual(exprToTypeNode(ident("int")).name, "int");
	const sel = { kind: "SelectorExpr", expr: ident("pkg"), field: "T" };
	const t = exprToTypeNode(sel);
	assertEqual(t.kind, "TypeName");
	assertEqual(t.name, "pkg.T");
});

test("a dereference becomes PointerType", () => {
	const t = exprToTypeNode({
		kind: "UnaryExpr",
		op: "*",
		operand: ident("T"),
	});
	assertEqual(t.kind, "PointerType");
	assertEqual(t.base.name, "T");
});

test("IndexExpr and InstantiationExpr become GenericTypeName", () => {
	const box = { kind: "IndexExpr", expr: ident("Box"), index: ident("int") };
	const t = exprToTypeNode(box);
	assertEqual(t.kind, "GenericTypeName");
	assertEqual(t.name, "Box");
	assertEqual(t.typeArgs[0].name, "int");
	const nested = exprToTypeNode({
		kind: "IndexExpr",
		expr: ident("Id"),
		index: box,
	});
	assertEqual(nested.typeArgs[0].kind, "GenericTypeName");
	const inst = exprToTypeNode({
		kind: "InstantiationExpr",
		expr: ident("P"),
		typeArgs: [{ kind: "TypeName", name: "int" }],
	});
	assertEqual(inst.kind, "GenericTypeName");
	assertEqual(inst.typeArgs.length, 1);
});

test("TypeExpr yields its type; other expressions yield null", () => {
	const type = { kind: "SliceType", elem: { kind: "TypeName", name: "int" } };
	assertEqual(exprToTypeNode({ kind: "TypeExpr", type }), type);
	assertEqual(exprToTypeNode({ kind: "BasicLit", value: "1" }), null);
	assertEqual(
		exprToTypeNode({ kind: "UnaryExpr", op: "-", operand: ident("x") }),
		null,
	);
});

section("Generic function values and nested instantiations");

const PRELUDE = `package main
import "fmt"
type Box[T any] struct{ v T }
type myInt int
func Id[T any](x T) T { return x }
`;

test("nested instantiation as a type argument (F146)", async () => {
	await assertOutput(
		`package main
import "fmt"
type G[T any] struct{ v T }
func gen[T any](x int) int { return x }
func main() { fmt.Println(gen[G[[2]int]](3)) }
`,
		"3\n",
	);
});

test("generic type argument as a value (R-ex12)", async () => {
	await assertOutput(
		`${PRELUDE}
func main() {
	g := Id[Box[int]]
	fmt.Println(g(Box[int]{3}).v)
}
`,
		"3\n",
	);
});

test("controls: Id[myInt], Id[*int], Id[Box[int]](…)", async () => {
	await assertOutput(
		`${PRELUDE}
func main() {
	g := Id[myInt]
	fmt.Println(g(3))
	p := new(int)
	h := Id[*int]
	fmt.Println(h(p) == p)
	fmt.Println(Id[Box[int]](Box[int]{3}).v)
}
`,
		"3\ntrue\n3\n",
	);
});

test("method expressions on a type with one non-name type argument", async () => {
	await assertOutput(
		`package main
import (
	"fmt"
	"strings"
)
type Box[T any] struct{ v T }
func (b Box[T]) Get() T { return b.v }
func (b *Box[T]) Set(v T) { b.v = v }
func main() {
	x := 3
	fmt.Println(*Box[*int].Get(Box[*int]{&x}))
	b := &Box[*int]{}
	(*Box[*int]).Set(b, &x)
	fmt.Println(*b.v)
	fmt.Println(Box[Box[int]].Get(Box[Box[int]]{Box[int]{4}}).v)
	sb := Box[strings.Builder].Get(Box[strings.Builder]{})
	fmt.Println(sb.Len())
}
`,
		"3\n3\n4\n0\n",
	);
});

section("Bracket lists in expressions");

test("several type arguments as a value (F87)", async () => {
	await assertOutput(
		`package main
import "fmt"
type P[A, B any] struct{ a A; b B }
func Mk[A, B any](a A, b B) P[A, B] { return P[A, B]{a, b} }
func main() {
	f := Mk[int, string]
	fmt.Println(f(1, "x"))
}
`,
		"{1 x}\n",
	);
});

test("pointer-to-array type argument (F127)", async () => {
	await assertOutput(
		`package main
import "fmt"
func f[T any]() int { return 1 }
func main() { fmt.Println(f[*[3]int]()) }
`,
		"1\n",
	);
});

test("pointer-to-array and pointer-to-func type arguments with arguments", async () => {
	await assertOutput(
		`package main
import "fmt"
func as[T any](x T) T { return x }
func main() {
	fmt.Println(*as[*[2]int](&[2]int{1, 2}))
	f := as[*func(int)]
	fmt.Println(f(nil) == nil)
}
`,
		"[1 2]\ntrue\n",
	);
});

test("interface literal type argument as a value (R-ex10)", async () => {
	await assertOutput(
		`package main
import "fmt"
type impl struct{}
func (impl) M() int { return 1 }
func Id[T any](x T) T { return x }
func main() {
	g := Id[interface{ M() int }]
	fmt.Println(g(impl{}) != nil)
}
`,
		"true\n",
	);
});

test("a dereference index followed by a call is an index (R-ex11)", async () => {
	await assertOutput(
		`package main
import "fmt"
func main() {
	fns := []func(int) int{func(x int) int { return x }, func(x int) int { return x + 1 }}
	i := 1
	p := &i
	fmt.Println(fns[*p](1))
}
`,
		"2\n",
	);
});

test("dereference and parenthesised indexes inside call arguments", async () => {
	await assertOutput(
		`package main
import "fmt"
func main() {
	m := map[int]int{3: 4}
	k := 3
	n, s := &k, &k
	fmt.Println(len(m), m[*n])
	fmt.Println(m[(*s)])
}
`,
		"1 4\n4\n",
	);
});

test("controls: type literal lists, values, selectors and composite keys", async () => {
	await assertOutput(
		`package main
import "fmt"
type myInt int
type D struct{ F int }
type G[T, U any] struct{ t T; u U }
func Id[T any](x T) T { return x }
func f[A, B any]() int { return 1 }
func h[T any](x T) bool { return true }
func main() {
	fmt.Println(f[[]int, map[string]int]())
	var x G[*int, []int]
	fmt.Println(x.t == nil)
	fmt.Println(h[func(int) bool](nil))
	fmt.Println(Id[(int)](6))
	xs := []int{0, 5, 7}
	d := D{F: 1}
	fmt.Println(xs[d.F])
	fns := []func(int) int{func(x int) int { return x + 1 }}
	fmt.Println(fns[0](1))
	m := map[string]func() int{"a": func() int { return 7 }}
	fmt.Println(m["a"]())
	mk := map[[2]int]int{{1, 2}: 5}
	fmt.Println(mk[[2]int{1, 2}])
	a := []int{1, 2, 3, 4}
	fmt.Println(a[1:2:3], len(a[1:2:3]), cap(a[1:2:3]))
	if 1 == a[0] {
		fmt.Println("one")
	}
}
`,
		"1\ntrue\ntrue\n6\n5\n2\n7\n5\n[2] 1 2\none\n",
	);
});

test("a trailing comma keeps one index or type argument", async () => {
	await assertOutput(
		`package main
import "fmt"
type Box[T any] struct{ v T }
func Id[T any](x T) T { return x }
func main() {
	a := []int{1, 2}
	i := 1
	m := map[string]int{"k": 7}
	g := Id[string,]
	fmt.Println(a[i,], m["k",], Id[int,](1), g("s"), Box[int,]{3}.v)
}
`,
		"2 7 1 s 3\n",
	);
});

test("a type as the index of a value is not an expression", () => {
	const { errors } = compile(
		"package main\nfunc main() { a := []int{1}; _ = a[[]int] }",
	);
	assertErrorContains(errors, "[]int (type) is not an expression");
	assertEqual(
		errors.some((e) => String(e.message ?? e).includes("list of 1")),
		false,
	);
	assertErrorContains(
		compile("package main\nfunc main() { var a int; _ = a[foo, bar] }").errors,
		"cannot index a with a list of 2 elements",
	);
});

test("an index of a function that is not generic checks the index", () => {
	const value = compile(
		"package main\nfunc f(x int) int { return x }\nfunc main() { x := 0; _ = f[x] }",
	).errors;
	assertErrorContains(value, "Cannot index type func(int) int");
	assertEqual(
		value.some((e) => String(e.message ?? e).includes("declared and not used")),
		false,
	);
	assertErrorContains(
		compile(
			"package main\nfunc f(x int) int { return x }\nfunc main() { _ = f[nope] }",
		).errors,
		"Undefined: 'nope'",
	);
	assertErrorContains(
		compile(
			"package main\nfunc f(x int) int { return x }\nfunc main() { _ = f[*int] }",
		).errors,
		"cannot instantiate f: not a generic function",
	);
});

function firstStmt(body) {
	const ast = parse(`package main\nfunc f() {\n${body}\n}\n`);
	const stmt = ast.decls.find((d) => d.kind === "FuncDecl").body.stmts[0];
	return stmt.rhs?.[0] ?? stmt.expr;
}

test("index and slice forms keep their AST kinds", () => {
	assertEqual(firstStmt("_ = a[i]").kind, "IndexExpr");
	assertEqual(firstStmt("_ = a[i:j:k]").kind, "SliceExpr");
	assertEqual(firstStmt("_ = a[:]").kind, "SliceExpr");
	assertEqual(firstStmt("_ = m[k]").kind, "IndexExpr");
	assertEqual(firstStmt("_ = x[i][j]").kind, "IndexExpr");
	assertEqual(firstStmt("_ = x[i][j]").expr.kind, "IndexExpr");
	assertEqual(firstStmt("_ = m[[2]int{1, 2}]").index.kind, "CompositeLit");
	assertEqual(firstStmt("_ = a[*p](1)").func.kind, "IndexExpr");
	assertEqual(firstStmt("_ = f[[]int]").kind, "InstantiationExpr");
	assertEqual(firstStmt("_ = f[a, b]").kind, "InstantiationExpr");
	assertEqual(firstStmt("_ = a[i,]").kind, "IndexExpr");
	assertEqual(firstStmt("_ = f[Id]{1}").typeExpr.kind, "InstantiationExpr");
});

section("Type parameter lists");

const run = (decls, main, want) =>
	assertOutput(
		`package main
import "fmt"
type B []uint8
${decls}
func main() {
${main}
}
`,
		want,
	);

test("pointer constraint first (F19)", async () => {
	await run(
		"func g[T *int](x T) int { return *x }",
		"v := 4\n\tfmt.Println(g(&v))",
		"4\n",
	);
});

test("union of pointers (S-par4)", async () => {
	await run(
		"func f[P *int | *string](p P) bool { return p != nil }",
		"v := 1\n\tfmt.Println(f(&v))",
		"true\n",
	);
});

test("union starting with a slice, map, interface or generic (F105, R-uc2, S-par3, R-uc3)", async () => {
	await run(
		`func f[S []uint8 | B](s S) int { return len(s) }
func g[T map[string]int | int](t T) int { return 1 }
func h[T interface{ ~int } | ~string](t T) T { return t }
type Pair[K, V any] struct{ k K; v V }
func p[T Pair[int, string] | int](t T) int { return 1 }`,
		`fmt.Println(f([]uint8{1}), g(0), h("a"), p(2))`,
		"1 1 a 1\n",
	);
});

test("type declarations with Go's parameter rules (R-td3–R-td6)", async () => {
	await run(
		`type G1[S []uint8 | B] struct{ s S }
type G2[T interface{ ~int } | ~string] struct{ t T }
type G3[T *int,] struct{ t T }
type G4[T *int | ~string] struct{ t T }`,
		`v := 1
	fmt.Println(len(G1[B]{B{1}}.s), G2[string]{"a"}.t, G3[*int]{&v}.t != nil, G4[string]{"a"}.t)`,
		"1 a true a\n",
	);
});

test("controls: array lengths, plain unions, unnamed generic receivers", async () => {
	await run(
		`const N = 2
type A1 [N + 1]int
type A2 [N * 2]int
func u[T int | string](t T) T { return t }
type GA[T any] [1]T
func (GA[T]) M() int { return 9 }`,
		`fmt.Println(len(A1{}), len(A2{}), u(3), GA[int]{}.M())`,
		"3 4 3 9\n",
	);
});

test("generic and alias specs inside a grouped type declaration", async () => {
	await run(
		`type (
	G[T any] struct{ v T }
	H[T *int | ~string] struct{ v T }
	Box[T any] struct{ v T }
	A[T any] = Box[T]
	N [2]int
)`,
		`x := 1
	fmt.Println(G[int]{3}.v, *H[*int]{&x}.v, A[string]{"a"}.v, len(N{}))`,
		"3 1 a 2\n",
	);
});

test("errors inside type arguments are reported where they occur", () => {
	assertErrorContains(
		compile(
			"package main\ntype Box[T any] struct{ v T }\ntype T Box[interface{ M() + }]\nfunc main() {}",
		).errors,
		"Expected type, got '+'",
	);
	assertErrorContains(
		compile(
			"package main\ntype Box[T any] struct{ v T }\nfunc f(x Box[1]) {}\nfunc main() {}",
		).errors,
		"expected type argument",
	);
});

function typeDecl(src) {
	return parse(`package main\n${src}\n`).decls[0];
}

test("type G[T *int] struct{} is an array; T any keeps a bare TypeName", () => {
	assertEqual(typeDecl("type G[T *int] struct{}").type.kind, "ArrayType");
	const d = typeDecl("type G[T any] struct{}");
	assertEqual(d.typeParams[0].constraint.kind, "TypeName");
	const u = typeDecl("type G[T int | string] struct{}");
	assertEqual(u.typeParams[0].constraint.kind, "UnionConstraint");
});

test("type G[T (int)] and [T (int) | string] are arrays, as in Go", () => {
	assertEqual(typeDecl("type G[T (int)] struct{}").type.kind, "ArrayType");
	assertEqual(
		typeDecl("type G[T (int) | string] struct{}").type.kind,
		"ArrayType",
	);
	assertEqual(typeDecl("type G[T (*int)] struct{}").type.kind, "ArrayType");
});

test("a type element in any union term opens type parameters, as in Go", async () => {
	for (const src of [
		"type G[T (int) | ([]int)] struct{ v T }",
		"type G[T (int) | (map[int]int)] struct{ v T }",
		"type G[T (int) | (struct{ a int })] struct{ v T }",
		"type G[T (int) | (func())] struct{ v T }",
		"type G[T (int) | (interface{ ~int })] struct{ v T }",
		"type G[T (int) | (([]int))] struct{ v T }",
		"type G[T (int) | string | ([]int)] struct{ v T }",
		"type G[T *int | ([]int)] struct{ v T }",
		"type G[T * ([]int)] struct{ v T }",
		"type G[T *([]int)] struct{ v T }",
	]) {
		assertEqual(`${src}: ${typeDecl(src).typeParams?.length}`, `${src}: 1`);
	}
	await run(
		`type G[T (int) | ([]int)] struct{ v T }
type H[T *int | ([]int)] struct{ v T }
type (
	K[T (int) | (map[string]int)] struct{ v T }
	A[T (int) | (([]int))] = G[T]
)
type S[T * ([]int)] struct{ v T }`,
		`x := 3
	s := []int{5}
	fmt.Println(G[int]{1}.v, len(G[[]int]{[]int{1, 2}}.v), *H[*int]{&x}.v, K[map[string]int]{map[string]int{"a": 7}}.v["a"], A[int]{9}.v, (*S[*[]int]{&s}.v)[0])`,
		"1 2 3 7 9 5\n",
	);
});

// Whether the first `[` in src opens type parameters.
function opensParams(src) {
	const tokens = new Lexer(src, "t.go").tokenize();
	return opensTypeParams(
		tokens,
		tokens.findIndex((t) => t.value === "["),
	);
}

test("pointers, calls and composite literals in union terms stay array lengths, as in Go", () => {
	for (const src of [
		"type G[T (int) | *[]int] struct{}",
		"type G[T *int | *[]int] struct{}",
		"type G[T *int | (*[]int)] struct{}",
		"type G[T (int) | (*[]int)] struct{}",
		"type G[T (int) | (string)] struct{}",
		"type G[T * (int) | string] struct{}",
		"type A [(2)]int",
		"type A [N * (N)]int",
		"type A [N | (N)]int",
		"type A [N(M) | 3]int",
		"type A [N.x]int",
		"type A [N]int",
	]) {
		assertEqual(`${src}: ${opensParams(src)}`, `${src}: false`);
	}
});

test("a parenthesized first constraint opens type parameters", async () => {
	for (const src of [
		"type G[T (*int) | ~string] struct{ v T }",
		"type G[T (int) | []int] struct{ v T }",
		"type G[T (int) | interface{ ~int }] struct{ v T }",
		"type G[T (int), U int] struct{ t T; u U }",
		"type G[T (*int),] struct{ v T }",
		"type G[T ([]int)] struct{ v T }",
		"type G[T (func(int) int)] struct{ v T }",
	]) {
		const d = typeDecl(src);
		assertEqual(d.typeParams?.[0]?.name, "T");
	}
	await run(
		`type G[T (*int) | ~string] struct{ v T }
type H[T (int), U int] struct{ t T; u U }
type S[T ([]int)] struct{ v T }`,
		`x := 4
	fmt.Println(*G[*int]{&x}.v, G[string]{"s"}.v, H[int, int]{1, 2}.u, S[[]int]{[]int{3}}.v[0])`,
		"4 s 2 3\n",
	);
});

section("parenthesized types");

test("parenthesized receivers: (P), (*T), *(T)", async () => {
	await run(
		`type P int
type T struct{ n int }
type R struct{ n int }
func (p (P)) M() int { return 1 }
func (t (*T)) M() int { return t.n }
func (t *(R)) M() int { return t.n * 4 }`,
		`t := &T{2}
	r := &R{2}
	fmt.Println(P(0).M(), t.M(), r.M())`,
		"1 2 8\n",
	);
});

test("parenthesized types in var, field, element, key, assertion, type argument and param", async () => {
	await run(
		`func Id[T any](t T) T { return t }
type S struct{ a (int) }
func f(x (int)) int { return x }`,
		`var x (int) = 3
	s := S{a: 4}
	e := [](int){7}
	m := map[(string)]int{"a": 1}
	var a any = 5
	fmt.Println(x, s.a, e[0], m["a"], a.((int)), Id[(int)](6), f(5))`,
		"3 4 7 1 5 6 5\n",
	);
});

test("func (t (*T)) parses like func (t *T)", () => {
	const m = (src) => parse(`package main\ntype T int\n${src}\n`).decls[1];
	const a = m("func (t (*T)) M() {}");
	const b = m("func (t *T) M() {}");
	assertEqual(a.recvPointer, true);
	assertEqual(a.recvType.kind, b.recvType.kind);
	assertEqual(a.recvType.name, b.recvType.name);
	const c = m("func (t *(T)) M() {}");
	assertEqual(c.recvPointer, true);
	assertEqual(c.recvType.kind, "TypeName");
});

test("a parenthesized type reports its syntax errors", () => {
	assertErrorContains(
		compile("package main\nvar x (int\nfunc main() {}").errors,
		"expected ')'",
	);
});

section("parenthesized composite literal types");

for (const [name, expr] of [
	["F55", "(([]int)){1, 2}"],
	["R-cl1", "(P){1}"],
	["R-cl2", "([]int){1}"],
	["generic", "(Box[int]){1}"],
	["generic pointer arg", "(Box[*int]){nil}"],
	["generic paren arg", "(Box[(int)]){1}"],
	["index-shaped", "(a[i]){1}"],
	["generic in a call", "f((Box[int]){1})"],
	["index-shaped in a call", "f((a[i]){1})"],
]) {
	test(`${name}: ${expr} is a syntax error`, () => {
		assertErrorContains(
			compile(
				`package main\ntype P []int\ntype Box[T any] struct{ v T }\nvar a []int\nvar i int\nfunc f(x any) {}\nfunc main() {\n_ = ${expr}\n}`,
			).errors,
			"cannot parenthesize type in composite literal",
		);
	});
}

test("(m[0]){1} leaves the { to the caller, as in Go", () => {
	assertErrorContains(
		compile(
			"package main\nvar m map[int]int\nfunc f(x any) {}\nfunc main() {\nf((m[0]){1})\n}",
		).errors,
		"expected ')'",
	);
});

test("parenthesized operands elsewhere still parse", async () => {
	await run(
		"func g(a, b int) int { return a + b }",
		`x := true
	xs := []int{1, 2}
	n := 0
	if (x) {
		n++
	}
	for _, v := range (xs) {
		n += v
	}
	y := (n)
	fmt.Println(g((y), (n)), []int{(n)}[0])`,
		"8 4\n",
	);
});

summarize();
