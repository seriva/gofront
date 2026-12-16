import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertJsTargetsOutput,
	assertProgramOutput,
	compile,
	compileDir,
	runJs,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

// ── Phase 1 — Type checking: & and * produce correct types ──

section("Pointer type checking");

test("& produces pointer type", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 42
	p := &x
	_ = p
	println(*p)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("* dereferences pointer type", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 10
	p := &x
	y := *p
	println(y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test("error: cannot dereference non-pointer type", () => {
	const { errors } = compile(`package main
func main() {
	x := 42
	y := *x
	_ = y
}`);
	assertErrorContains(errors, "cannot dereference non-pointer type");
});

test("nil assignable to pointer type", () => {
	const { js, errors } = compile(`package main
func main() {
	var p *int
	p = nil
	_ = p
	println(p == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

// ── Phase 3-4 — Boxed locals and shared mutation ──

section("Boxed locals and shared mutation");

test("new(int) produces { value: 0 }", () => {
	const { js, errors } = compile(`package main
func main() {
	p := new(int)
	println(*p)
	*p = 42
	println(*p)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0\n42");
});

test("address-taken int is boxed", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 5
	p := &x
	println(*p)
}`);
	assertEqual(errors.length, 0);
	assertContains(js, "{ value: 5 }");
	assertEqual(runJs(js), "5");
});

test("shared mutation through pointer to int", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 10
	p := &x
	*p = 20
	println(x)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "20");
});

test("swap via pointers works correctly", () => {
	const { js, errors } = compile(`package main
func swap(a *int, b *int) {
	tmp := *a
	*a = *b
	*b = tmp
}
func main() {
	x := 10
	y := 20
	swap(&x, &y)
	println(x, y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "20 10");
});

test("struct pointer does not double-box", () => {
	const { js, errors } = compile(`package main
type Point struct {
	X int
	Y int
}
func main() {
	p := Point{X: 1, Y: 2}
	ptr := &p
	ptr.X = 10
	println(p.X)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

test("non-address-taken variable is not boxed", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 42
	println(x)
}`);
	assertEqual(errors.length, 0);
	// Should NOT contain { value: 42 } since address is never taken
	assertEqual(js.includes("{ value: 42 }"), false);
	assertEqual(runJs(js), "42");
});

test("address-taken string is boxed", () => {
	const { js, errors } = compile(`package main
func main() {
	s := "hello"
	p := &s
	*p = "world"
	println(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "world");
});

test("shared mutation through pointer to bool", () => {
	const { js, errors } = compile(`package main
func main() {
	b := true
	p := &b
	*p = false
	println(b)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "false");
});

// ── Phase 5 — Function parameters ──

section("Pointer function parameters");

test("pass pointer to function, mutation visible to caller", () => {
	const { js, errors } = compile(`package main
func inc(p *int) {
	*p = *p + 1
}
func main() {
	x := 10
	inc(&x)
	println(x)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "11");
});

test("return pointer from function, dereference at call site", () => {
	const { js, errors } = compile(`package main
func newInt(v int) *int {
	p := new(int)
	*p = v
	return p
}
func main() {
	p := newInt(42)
	println(*p)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

// ── Phase 7 — Pointer comparison and nil ──

section("Pointer comparison and nil");

test("pointer equality: same box returns true", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 10
	p1 := &x
	p2 := &x
	println(p1 == p2)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("pointer equality: different boxes returns false", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 10
	y := 10
	p1 := &x
	p2 := &y
	println(p1 == p2)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "false");
});

test("pointer to nil comparison", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 10
	p := &x
	println(p == nil)
	println(p != nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "false\ntrue");
});

test("var *int defaults to nil", () => {
	const { js, errors } = compile(`package main
func main() {
	var p *int
	println(p == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

// ── End-to-end ──

section("Pointer end-to-end");

test("closure captures address-taken variable by reference", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 0
	inc := func() {
		*&x = x + 1
	}
	inc()
	inc()
	inc()
	println(x)
}`);
	// Note: &x inside closure refers to same box
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3");
});

test("multiple pointers to same variable share mutations", () => {
	const { js, errors } = compile(`package main
func main() {
	x := 1
	p1 := &x
	p2 := &x
	*p1 = 100
	println(*p2)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "100");
});

test("pointer parameter reassignment does not affect caller box", () => {
	const { js, errors } = compile(`package main
func reassign(p *int) {
	q := new(int)
	*q = 999
	// reassigning p does not affect caller's variable
	p = q
	_ = p
}
func main() {
	x := 42
	reassign(&x)
	println(x)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

section(
	"Address-taken variables from destructuring declarations and parameters",
);

test("address of variables declared together, by var, and of parameters", () => {
	// Expected output captured from Go.
	const { js, errors } = compile(`package main
func pair() (int, int) { return 7, 8 }
func bump(x int) int {
	p := &x
	*p += 1
	return x
}
func main() {
	a1, a2 := 1, 2
	p := &a1
	*p = 10
	println(a1, a2)
	x1, x2 := pair()
	q := &x2
	*q += 100
	println(x1, x2)
	var v1, v2 = 3, 4
	r := &v2
	*r = 40
	println(v1, v2)
	var v = 3
	pv := &v
	*pv = 30
	var a, b = pair()
	pb := &b
	*pb = 80
	println(v, a, b, bump(4))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), ["10 2", "7 108", "3 40", "30 7 80 5"].join("\n"));
});

section("Nil pointers in JS");

const NIL_PTR_SRC = `package main

import "fmt"

type List struct {
	next *List
}

func (l *List) Len() int {
	if l == nil {
		return 0
	}
	return 1 + l.next.Len()
}

type S struct{ A int }

func main() {
	l := &List{&List{nil}}
	fmt.Println(l.Len())
	fmt.Println((*List).Len(l))
	func() {
		defer func() { fmt.Println(recover()) }()
		var p *S
		_ = *p
	}()
	xs := []int{1, 2}
	clear(xs)
	fmt.Println(xs)
}
`;

for (const target of ["js", "both"]) {
	test(`nil receivers, nil dereference and clear on ${target}`, () => {
		const { js, errors } = compile(NIL_PTR_SRC, { target });
		assertEqual(errors.length, 0);
		const out = runJs(js).split("\n");
		assertEqual(out[0], "2");
		assertEqual(out[1], "2");
		assertContains(out[2], "nil pointer dereference");
		assertEqual(out[3], "[0 0]");
	});
}

section("Element pointers");

test("whole-element stores keep element pointers valid", async () => {
	const src = `package main


type S struct{ A int }
type T struct{ V int }

func first[X any](xs []X) *X { return &xs[0] }

func main() {
	xs := []S{{1}, {2}}
	p := &xs[0]
	xs[0] = S{9}
	println(p.A, xs[0].A)
	ys := []T{{1}}
	q := first(ys)
	q.V = 7
	println(ys[0].V)
	arr := [2]S{{1}, {2}}
	r := &arr[1]
	arr[1] = S{8}
	println(r.A)
}
`;
	await assertProgramOutput(src, "9 9\n7\n8\n");
});

test("erased generic element pointers follow the type argument", () => {
	const src = `package main

import "fmt"

type S struct{ A int }

func first[T any](xs []T) *T { return &xs[0] }
func set[T any](p *T, v T)   { *p = v }

func main() {
	a, b := &S{1}, &S{2}
	ps := []*S{a}
	set(first(ps), b)
	fmt.Println(a.A, b.A, ps[0].A)
	ms := []map[string]int{{"x": 1}}
	set(first(ms), map[string]int{"y": 2})
	fmt.Println(ms[0]["x"], ms[0]["y"])
	as := []any{S{1}}
	set(first(as), any(5))
	fmt.Println(as[0])
	vs := []S{{1}}
	set(first(vs), S{4})
	first(vs).A++
	fmt.Println(vs[0].A)
}
`;
	const { js, errors } = compile(src, { target: "both" });
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2 2\n0 2\n5\n5");
});

test("tuple assignment through type-parameter pointers swaps values", () => {
	const src = `package main

import "fmt"

type S struct{ A int }

func swap[T any](a, b *T) { *a, *b = *b, *a }

func main() {
	x, y := 1, 2
	swap[int](&x, &y)
	fmt.Println(x, y)
	s, t := S{1}, S{2}
	swap[S](&s, &t)
	fmt.Println(s, t)
	ps, pt := &S{1}, &S{2}
	swap[*S](&ps, &pt)
	fmt.Println(ps.A, pt.A)
	m, n := map[string]int{"a": 1}, map[string]int{"b": 2}
	swap[map[string]int](&m, &n)
	fmt.Println(m["b"], n["a"])
	var i, j any = 1, "z"
	swap[any](&i, &j)
	fmt.Println(i, j)
}
`;
	for (const target of ["js", "both"]) {
		const { js, errors } = compile(src, { target });
		assertEqual(errors.length, 0);
		assertEqual(runJs(js), "2 1\n{2} {1}\n2 1\n2 1\nz 1");
	}
});

test("op-assign and inc/dec through type-parameter pointers", () => {
	const src = `package main


type Num interface{ ~int | ~int64 }

func add[T ~int](a *T) { *a += 5 }
func inc[T ~int](a *T) { *a++ }
func adj[T Num](a, b *T) {
	*a += *b
	*b -= 1
}

func main() {
	x := 1
	add[int](&x)
	println(x)
	inc[int](&x)
	println(x)
	p, q := 1, 10
	adj[int](&p, &q)
	println(p, q)
}
`;
	for (const target of ["js", "both"]) {
		const { js, errors } = compile(src, { target });
		assertEqual(errors.length, 0);
		assertEqual(runJs(js), "6\n7\n11 9");
	}
});

// Runs `src` as a `js` package and as the JS half of a `both` package.
function runJsAndBoth(src) {
	const outs = [];
	for (const target of ["js", "both"]) {
		const { js, errors } = compile(src, { target });
		assertEqual(errors.map((e) => e.message).join("\n"), "");
		outs.push(runJs(js));
	}
	assertEqual(outs[0], outs[1], "js and both disagree");
	return outs[0];
}

section(
	"Nil pointer receivers through interfaces, method values and expressions",
);

test("nil receiver reached through an interface, a method value and a method expression", () => {
	assertEqual(
		runJsAndBoth(`package main
type L struct{ n int }
func (l *L) Len() int {
	if l == nil {
		return 0
	}
	return l.n
}
type Lener interface{ Len() int }
func main() {
	var nl *L
	var li Lener = nl
	f := nl.Len
	g := (*L).Len
	println(li.Len(), f(), g(nl))
}`),
		"0 0 0",
	);
});

test("a typed nil pointer in an error is not nil and keeps its method set", () => {
	assertEqual(
		runJsAndBoth(`package main
type E struct{}
func (e *E) Error() string { return "e" }
func main() {
	var err error = (*E)(nil)
	_, ok := err.(error)
	println(ok, err.Error(), err != nil)
}`),
		"true e true",
	);
});

test("a nil-safe pointer method runs through an interface holding a nil pointer", () => {
	assertEqual(
		runJsAndBoth(`package main
type T struct{ v int }
func (t *T) PGet() int {
	if t == nil {
		return -1
	}
	return t.v
}
type G interface{ PGet() int }
func main() {
	var t *T
	var g G = t
	println(g.PGet())
}`),
		"-1",
	);
});

test("a value method called through an interface holding a nil pointer panics", () => {
	assertEqual(
		runJsAndBoth(`package main
import "fmt"
type S struct{ v int }
func (s S) Get() int { return s.v }
type G interface{ Get() int }
func main() {
	defer func() { fmt.Println(recover()) }()
	var s *S
	var g G = s
	fmt.Println(g.Get())
}`),
		"runtime error: invalid memory address or nil pointer dereference",
	);
});

test("asserting a typed nil back to its pointer type gives nil", () => {
	assertEqual(
		runJsAndBoth(`package main
import "fmt"
type T struct{ v int }
func (t *T) M() {}
func main() {
	var a any = (*T)(nil)
	p := a.(*T)
	q, ok := a.(*T)
	fmt.Println(a == nil, p == nil, q == nil, ok)
	switch v := a.(type) {
	case *T:
		fmt.Println(v == nil)
	}
	fmt.Println(a)
}`),
		"false true true true\ntrue\n<nil>",
	);
});

section("Dynamic type checks");

test("assertion and type switch on a slice of a type parameter match tagged slices", () => {
	assertEqual(
		runJsAndBoth(`package main
func F[T any](x any) bool {
	_, ok := x.([]T)
	return ok
}
func G[T any](x any) string {
	switch x.(type) {
	case []T:
		return "slice"
	}
	return "other"
}
func main() {
	println(F[int]([]int{1, 2}), G[int]([]int{1, 2}), G[int](3))
}`),
		"true slice other",
	);
});

test("any and interface{} spell the same element type in assertions", () => {
	assertEqual(
		runJsAndBoth(`package main
func main() {
	x := []interface{}{}
	var a any = x
	_, ok1 := a.([]any)
	y := []any{}
	var b any = y
	_, ok2 := b.([]interface{})
	m := map[string]interface{}{}
	var c any = m
	_, ok3 := c.(map[string]any)
	println(ok1, ok2, ok3)
}`),
		"true true true",
	);
});

// ── Element pointers survive whole-element stores ──

section("Element pointers and whole-element stores");

test("a slice element argument to a field-write callee is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	fw(xs[0], xs)
	x := S{1}
	keep := func(x S) func() { return func() { fmt.Println(x) } }
	f := keep(x)
	x.A = 9
	f()
}
`,
		"{1}\n{1}\n",
	);
});

test("a slice element argument called from a nested closure is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func main() {
	xs := []S{{1}, {2}}
	f := func(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }
	g := func() { f(xs[0], xs) }
	g()
}
`,
		"{1}\n",
	);
});

test("a package-level var FuncLit callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

var f = func(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	f(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a package-level var FuncLit callee called from a nested closure is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

var f = func(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	g := func() { f(xs[0], xs) }
	g()
}
`,
		"{1}\n",
	);
});

test("a method value callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	t := T{}
	mv := t.fw
	mv(xs[0], xs)
	xs[0].A = 1
	g := func() { mv(xs[0], xs) }
	g()
}
`,
		"{1}\n{1}\n",
	);
});

test("a package-level method value callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

var t = T{}

var mv = t.fw

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	mv(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a pointer-receiver method value callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	p := &T{}
	mv := p.fw
	mv(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a promoted method call's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type In struct{}

func (i In) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type T struct{ In }

func main() {
	xs := []S{{1}, {2}}
	t := T{}
	t.fw(xs[0], xs)
	xs[0].A = 1
	g := func() { t.fw(xs[0], xs) }
	g()
}
`,
		"{1}\n{1}\n",
	);
});

test("a promoted method value callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type In struct{}

func (i In) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type T struct{ In }

func main() {
	xs := []S{{1}, {2}}
	t := T{}
	mv := t.fw
	mv(xs[0], xs)
	xs[0].A = 1
	g := func() { mv(xs[0], xs) }
	g()
}
`,
		"{1}\n{1}\n",
	);
});

test("a package-level promoted method value callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type In struct{}

func (i In) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type T struct{ In }

var t = T{}
var mv = t.fw

func main() {
	xs := []S{{1}, {2}}
	mv(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a chained method-value binding's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

var pf = func(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{1}, {2}}
	t := T{}
	mv := t.fw
	mv2 := mv
	mv2(xs[0], xs)
	xs[0].A = 1
	var mv3 = mv
	mv3(xs[0], xs)
	xs[0].A = 1
	m := pf
	m(xs[0], xs)
}
`,
		"{1}\n{1}\n{1}\n",
	);
});

test("a package-level var alias of a callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func fw2(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

var t = T{}
var mv = t.fw
var mv2 = mv
var g = fwd
var fwd = func(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }
var gf = fw2

func main() {
	xs := []S{{1}, {2}}
	mv2(xs[0], xs)
	xs[0].A = 1
	g(xs[0], xs)
	xs[0].A = 1
	gf(xs[0], xs)
}
`,
		"{1}\n{1}\n{1}\n",
	);
});

test("a multi-level and pointer-embedded promoted method's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type In struct{}

func (i In) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }
func (i *In) fwP(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type Mid struct{ In }
type T struct{ Mid }
type P struct{ *In }

func main() {
	xs := []S{{1}, {2}}
	t := T{}
	t.fw(xs[0], xs)
	xs[0].A = 1
	p := P{In: &In{}}
	p.fw(xs[0], xs)
	xs[0].A = 1
	p.fwP(xs[0], xs)
}
`,
		"{1}\n{1}\n{1}\n",
	);
});

test("a generic embedded promoted method value's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type In struct{}

func (i In) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type G[T any] struct{ In }

func main() {
	xs := []S{{1}, {2}}
	g := G[S]{}
	mv := g.fw
	mv(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a method expression callee's slice element argument is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }
func (t *T) fp(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

var f = T.fw

func main() {
	xs := []S{{1}, {2}}
	f(T{}, xs[0], xs)
	xs[0].A = 1
	f2 := T.fw
	f2(T{}, xs[0], xs)
	xs[0].A = 1
	fp := (*T).fp
	fp(&T{}, xs[0], xs)
}
`,
		"{1}\n{1}\n{1}\n",
	);
});

test("a promoted method value aliased in another file's copy decision (js)", () => {
	const js = withTempDir(
		{
			"main.go": `package main

import "fmt"

type S struct{ A int }
type In struct{}

func (i In) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type T struct{ In }

var t = T{}
var mv = t.fw

func main() {
	xs := []S{{1}, {2}}
	use(xs)
}
`,
			"other.go": `package main

func use(xs []S) {
	mv(xs[0], xs)
}
`,
		},
		(dir) => compileDir(dir, { forceTarget: "js" }).js,
	);
	assertEqual(runJs(js), "{1}");
});

test("value-receiver method copy, IIFE, pointer-receiver mutation, transitive helper, reassigned var, and nested slice elem (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type Inner struct{ A int }
type S struct{ Inner }

func (s *S) Set(v int) { s.A = v }
func (s S) show(xs []S) { xs[0].A = 9; fmt.Println(s.A) }

func helper(xs []S) { xs[0].A = 9 }
func outer(s S, xs []S) { helper(xs); fmt.Println(s.A) }
func fwPtr(s S, xs []S) { xs[0].Set(9); fmt.Println(s.A) }
func fwInner(in Inner, xs []S) { xs[0].A = 9; fmt.Println(in.A) }
func fwPlain(s S, xs []S) { xs[0].A = 9; fmt.Println(s.A) }

func main() {
	xs := []S{{Inner{1}}}
	xs[0].show(xs)

	xs[0].A = 1
	(func(s S, xs []S) { xs[0].A = 9; fmt.Println(s.A) })(xs[0], xs)

	xs[0].A = 1
	fwPtr(xs[0], xs)

	xs[0].A = 1
	outer(xs[0], xs)

	xs[0].A = 1
	f := func(s S, xs []S) { fmt.Println(s.A) }
	f = func(s S, xs []S) { xs[0].A = 9; fmt.Println(s.A) }
	f(xs[0], xs)

	xs[0].A = 1
	fwPlain((xs[0]), xs)

	xs[0].A = 1
	fwInner(xs[0].Inner, xs)
}
`,
		"1\n1\n1\n1\n1\n1\n1\n",
	);
});

test("a pointer into a slice from a callee sees a later element store", async () => {
	await assertAllTargetsOutput(
		`package main


type S struct{ A int }

func first(xs []S) *S { return &xs[0] }

func main() {
	ys := []S{{1}, {2}}
	q := first(ys)
	ys[0] = S{9}
	println(q.A)
}
`,
		"9\n",
	);
});

test("a tuple assignment into slice elements keeps element pointers", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func main() {
	xs := []S{{1}, {2}}
	p := &xs[0]
	xs[1], xs[0] = S{4}, S{3}
	fmt.Println(p.A, xs)
	xs[0], xs[1] = xs[1], xs[0]
	fmt.Println(p.A, xs)
}
`,
		"3 [{3} {4}]\n4 [{4} {3}]\n",
	);
});

test("an element pointer survives a reslice, append and indexed store", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func idx() int { return 0 }

func main() {
	xs := []S{{1}, {2}, {3}}
	p := &xs[0]
	xs = xs[:1]
	xs = append(xs, S{5})
	xs[idx()] = S{7}
	fmt.Println(p.A, xs)
	var arr [3]S
	q := &arr[0]
	arr[idx()] = S{6}
	fmt.Println(q.A)
	ys := make([]S, 2)
	r := &ys[1]
	ys[idx()+1] = S{8}
	fmt.Println(r.A)
}
`,
		"7 [{7} {5}]\n6\n8\n",
	);
});

test("storing into a slice element beyond the length of a grown slice", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type S struct {
	A int
	B [2]int
}

func main() {
	xs := make([]S, 0, 4)
	xs = xs[:2]
	xs[0] = S{A: 1}
	ys := xs[:4]
	ys[3] = S{A: 4, B: [2]int{1, 2}}
	grid := make([][2]int, 2)
	grid[1] = [2]int{5, 6}
	fmt.Println(xs, ys, grid)
}
`,
		"[{1 [0 0]} {0 [0 0]}] [{1 [0 0]} {0 [0 0]} {0 [0 0]} {4 [1 2]}] [[0 0] [5 6]]\n",
	);
});

test("multi-value assignment into a dereferenced pointer", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func f() (int, error) { return 9, nil }

func main() {
	var x int
	var err error
	p := &x
	*p, err = f()
	fmt.Println(x, err)
}
`,
		"9 <nil>\n",
	);
});

test("shadowed named result inside a loop", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func g() (int, error) { return 1, nil }

func f() (err error) {
	for i := 0; i < 2; i++ {
		err = nil
		_, err := g()
		_ = err
	}
	return
}

func main() {
	fmt.Println(f())
}
`,
		"<nil>\n",
	);
});

section("Pointer conversions and comma-ok boxing");

test("a method called on a converted struct pointer runs the target type's method (js)", () => {
	const { js, errors } = compile(`package main
type Base struct{ n int }
type S Base
func (s *S) Inc() { s.n++ }
func main() {
	b := Base{1}
	(*S)(&b).Inc()
	println(b.n)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "2");
});

test("a variable bound by a comma-ok map lookup can be address-taken", async () => {
	await assertAllTargetsOutput(
		`package main


func main() {
	m := map[string]int{"k": 3}
	x, y := m["k"]
	p := &x
	*p = 9
	println(x, y)
}
`,
		"9 true\n",
	);
});

test("an address-taken variable assigned by comma-ok forms keeps its box", async () => {
	await assertAllTargetsOutput(
		`package main


func main() {
	var i any = 3
	x, ok := i.(int)
	p := &x
	*p = 9
	println(x, ok)
	var y int
	var ok2 bool
	q := &y
	y, ok2 = i.(int)
	*q += 1
	println(y, ok2)
	m := map[string]int{"k": 3}
	var z int
	r := &z
	z, ok2 = m["k"]
	*r += 1
	println(z, ok2)
}
`,
		"9 true\n4 true\n4 true\n",
	);
});

test("method values and expressions on a nil pointer receiver do not dereference it", async () => {
	await assertAllTargetsOutput(
		`package main


type Box[T any] struct{ v T }

func (b *Box[T]) M() int { return 0 }

type S struct{}

func (s *S) Ping() { println("ping") }

func main() {
	var b *Box[int]
	g := (*Box[int]).M
	println(g(b))
	var s *S
	f := s.Ping
	f()
	h := (*S).Ping
	h(s)
}
`,
		"0\nping\nping\n",
	);
});

test("len and cap of a nil array pointer evaluate the call and return N", async () => {
	await assertAllTargetsOutput(
		`package main


func getNil() *[3]int {
	println("getNil")
	return nil
}

func main() {
	println(len(getNil()))
	println(cap(getNil()))
	var p *[4]int
	println(len(p), cap(p))
}
`,
		"getNil\n3\ngetNil\n3\n4 4\n",
	);
});

test("address of a scalar named return variable", async () => {
	await assertAllTargetsOutput(
		`package main


func g() (v int) {
	p := &v
	v = 42
	print(*p, " ")
	return
}

func main() {
	println(g())
}
`,
		"42 42\n",
	);
});

test("pointer method on a scalar named return variable", async () => {
	await assertAllTargetsOutput(
		`package main


type Num int

func (n *Num) Inc() { *n++ }

func g() (n Num) {
	n.Inc()
	return
}

func main() {
	println(g())
}
`,
		"1\n",
	);
});

test("deferred write through a pointer to a named return variable", async () => {
	await assertAllTargetsOutput(
		`package main


func g() (v int) {
	p := &v
	defer func() { *p += 10 }()
	return 5
}

func main() {
	println(g())
}
`,
		"15\n",
	);
});

test("boxed named results with several values, loops and recover", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) { yield(1); yield(2) }

func multi() (a int, b string, err error) {
	pa := &a
	pb := &b
	defer func() { *pa += 1; *pb += "!" }()
	for i := range 3 {
		if i == 1 {
			return 7, "x", nil
		}
	}
	return
}

func iter() (v int) {
	p := &v
	for x := range seq {
		*p = x * 10
		if x == 2 {
			return x + 1
		}
	}
	return
}

func recovered() (v int) {
	p := &v
	defer func() { recover(); *p += 1 }()
	panic("x")
}

func main() {
	fmt.Println(multi())
	fmt.Println(iter())
	fmt.Println(recovered())
}
`,
		"8 x! <nil>\n3\n1\n",
	);
});

section("Elided &T in composite literals");

test("an elided &T builds a pointer to a slice, array or map on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S []int
type IP *[]int
type P struct{ X int }

func main() {
	xs := []*[]int{{100: 7}, {1, 2}}
	fmt.Println(len(*xs[0]), (*xs[0])[100], (*xs[0])[0], len(*xs[1]))
	*xs[1] = append(*xs[1], 3)
	fmt.Println(len(*xs[1]), (*xs[1])[2])
	ys := []*[101]int{{100: 8}}
	fmt.Println(len(*ys[0]), ys[0][100], ys[0][0])
	zs := []*[3]int{{1: 5}}
	zs[0][2] = 9
	fmt.Println(*zs[0])
	m := map[string]*[]int{"a": {4: 1}}
	fmt.Println(len(*m["a"]), (*m["a"])[4])
	nested := [][]*[]int{{{2: 9}}}
	fmt.Println(len(*nested[0][0]), (*nested[0][0])[2])
	arr := [2]*[]int{{4: 1}}
	fmt.Println(len(*arr[0]), arr[1] == nil)
	named := []*S{{3: 4}}
	fmt.Println(len(*named[0]), (*named[0])[3])
	np := []IP{{2: 6}}
	fmt.Println(len(*np[0]), (*np[0])[2])
	mp := []*map[string]int{{"k": 1}}
	(*mp[0])["j"] = 2
	fmt.Println(len(*mp[0]), (*mp[0])["k"])
	grid := []*[2][2]int{{{1, 2}, {1: 3}}}
	fmt.Println(grid[0][1][1], grid[0][0][1])
	ps := []*P{{X: 2}, {3}}
	fmt.Println(ps[0].X, ps[1].X)
	big := []*[]int{{1 << 20: 1}}
	fmt.Println(len(*big[0]), (*big[0])[1<<20])
}
`,
		`101 7 0 2
3 3
101 8 0
[0 5 9]
5 1
3 9
5 true
4 4
3 6
2 1
3 2
2 3
1048577 1
`,
	);
});

section("Boxing by declaration");

test("range variable shadowing an address-taken scalar reads the outer binding in the range expression", async () => {
	await assertAllTargetsOutput(
		`package main


type P struct{ n int }

func main() {
	v := 1
	q := &v
	*q = 1
	ps := []P{{1}, {2}, {3}}
	for _, v := range ps[v:] {
		p := &v
		println(p.n)
	}
}
`,
		`2
3
`,
	);
});

test("an address-taken scalar in a nested range leaves the outer struct unboxed", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ a int }

func main() {
	x := S{1}
	n := 0
	q := &x
	q.a++
	for _, s := range []int{1, 2} {
		x := s
		r := &x
		*r += 1
		n += x
	}
	n += x.a
	fmt.Println(n, x)
}
`,
		`7 {2}
`,
	);
});

test("an address-taken block variable beside a struct range variable of the same name", async () => {
	await assertAllTargetsOutput(
		`package main


type S struct{ a int }

func main() {
	x := 1
	n := 0
	for _, s := range []S{{1}, {2}} {
		x := s
		q := &x
		q.a++
		n += x.a
		{
			x := 3
			r := &x
			*r += 1
			n += x
		}
		n += x.a
	}
	println(n, x)
}
`,
		`18 1
`,
	);
});

test("a scalar range variable beside an address-taken one of the same name", async () => {
	await assertAllTargetsOutput(
		`package main


func main() {
	x := 1
	n := 0
	for i := 0; i < 2; i++ {
		for _, x := range []int{1, 2} {
			p := &x
			*p += 1
			n += x
		}
		n += x
	}
	println(n, x)
}
`,
		`12 1
`,
	);
});

test("an address-taken block variable in a struct range leaves the outer scalar unboxed", async () => {
	await assertAllTargetsOutput(
		`package main


type S struct{ a int }

func main() {
	x := 1
	n := 0
	for _, s := range []S{{1}, {2}} {
		{
			x := s.a
			q := &x
			*q += 1
			n += x
		}
		n += x
	}
	println(n, x)
}
`,
		`7 1
`,
	);
});

test("an address-taken block variable in a map range leaves the outer scalar unboxed", async () => {
	await assertAllTargetsOutput(
		`package main


func main() {
	x := 10
	n := 0
	for k, v := range map[int]int{1: 1} {
		{
			x := v
			r := &x
			*r += 1
			n += x + k
		}
		n += x
	}
	println(n, x)
}
`,
		`13 10
`,
	);
});

test("boxing is decided per declaration, not per name (controls)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func boxed(v int) int {
	p := &v
	*p += 1
	return v
}

func plain(v string) string { return v + "!" }

func main() {
	x := 1
	p := &x
	*p = 2
	f := func() string {
		x := "s"
		return x
	}
	a := 1
	{
		a := 2.5
		q := &a
		*q += 1
		fmt.Println(a)
	}
	fmt.Println(x, f(), a, boxed(4), plain("v"))
}
`,
		`3.5
2 s 1 5 v!
`,
	);
});

test("boxed and unboxed declarations of one name through every declaring form", async () => {
	await assertAllTargetsOutput(
		`package main


type S struct{ a int }

func two() (int, int) { return 4, 5 }

func main() {
	x := 1
	p := &x
	*p = 2
	n := 0
	m := map[int]int{1: 7}
	{
		x, ok := m[1]
		n += x
		_ = ok
	}
	{
		x, y := two()
		n += x + y
	}
	{
		var i interface{} = 9
		switch x := i.(type) {
		case int:
			q := &x
			*q += 1
			n += x
		}
	}
	for _, x := range []S{{1}, {2}} {
		q := &x
		q.a++
		n += x.a
	}
	f := func(x int) int { return x + 1 }
	n += f(3)
	println(n, x)
}
`,
		`35 2
`,
	);
});

test("address-taken variadic parameters in functions, methods, closures and function literals", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ a int }

func sum(xs ...int) int {
	p := &xs
	t := 0
	for _, x := range *p {
		t += x
	}
	return t
}

func structs(xs ...S) int {
	p := &xs
	(*p)[0].a = 10
	return xs[0].a + len(*p)
}

func arrs(xs ...[2]int) int {
	p := &xs
	*p = append(*p, [2]int{5, 6})
	return len(xs) + xs[len(xs)-1][1]
}


func reassign(xs ...int) int {
	p := &xs
	xs = []int{7}
	return (*p)[0]
}


type T struct{}

func (T) M(pre string, xs ...int) string {
	p := &xs
	return fmt.Sprint(pre, len(*p), *p)
}

func closure(xs ...int) func() int {
	p := &xs
	return func() int { return len(*p) + len(xs) }
}

func capt(xs ...int) int {
	f := func() { xs = append(xs, 9) }
	p := &xs
	f()
	return len(*p)
}

func spread(xs ...int) int {
	p := &xs
	(*p)[0] = 42
	return xs[0]
}

func gen[T any](xs ...T) int {
	p := &xs
	*p = append(*p, xs[0])
	return len(xs)
}

type P struct{ n int }

func (q *P) Add(xs ...int) {
	p := &xs
	for _, x := range *p {
		q.n += x
	}
}

func deferred(xs ...int) (r int) {
	p := &xs
	defer func() { r = len(*p) }()
	xs = append(xs, 1, 2)
	return 0
}

func shadow(xs ...int) int {
	n := 0
	{
		xs := 5
		q := &xs
		*q++
		n += xs
	}
	return n + len(xs)
}

func main() {
	fmt.Println(sum(1, 2, 3), sum())
	fmt.Println(structs(S{1}, S{2}))
	fmt.Println(arrs([2]int{1, 2}))
	fmt.Println(reassign(1, 2))
	fmt.Println(T{}.M("m", 1, 2))
	fmt.Println(closure(1, 2)())
	fmt.Println(capt(1))
	s := []int{1, 2}
	fmt.Println(spread(s...), s[0])
	fmt.Println(gen(S{1}, S{2}), gen("a"))
	pp := &P{}
	pp.Add(1, 2, 3)
	fmt.Println(pp.n, deferred(1), shadow(1, 2))
	lit := func(xs ...string) string {
		p := &xs
		return fmt.Sprint(len(*p), *p)
	}
	fmt.Println(lit("a", "b"))
	g := func(xs ...int) func() int {
		p := &xs
		return func() int { (*p)[0]++; return xs[0] }
	}
	fmt.Println(g(5)())
}
`,
		`6 0
12
8
7
m2 [1 2]
4
2
42 42
3 2
6 3 8
2 [a b]
6
`,
	);
});

test("address of an element of a variadic parameter on JavaScript", () => {
	assertEqual(
		runJs(
			compile(`package main
import "fmt"
func elem(xs ...int) int {
	q := &xs[0]
	*q = 100
	return xs[0]
}
func main() { fmt.Println(elem(1, 2)) }`).js,
		),
		"100",
	);
});

section("Type-parameter field addresses");

test("address of a struct-typed type-parameter field dereferences to the value", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ N int }

type G[E any] struct{ V E }

func rd[E any](v E) E {
	g := G[E]{V: v}
	p := &g.V
	return *p
}

func main() { fmt.Println(rd(S{13})) }
`,
		"{13}\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
