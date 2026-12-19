import {
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertOutput,
	assertWasmProgramOutput,
	compile,
	compileWasm,
	runJs,
	section,
	test,
} from "../helpers.js";

section("Pointers into scalar storage in wasm/both packages");

const MSG =
	"cannot take the address of a field, element or package-level variable of type";

const cases = {
	"&s.X (int field)": `
type S struct{ X int }
func Main() int { s := S{}; p := &s.X; *p = 1; return s.X }`,
	"&xs[i] ([]float64)": `
func Main() int { xs := []float64{1, 2}; p := &xs[1]; *p = 3; return int(xs[1]) }`,
	"&arr[i] ([4]int32)": `
func Main() int { var arr [4]int32; p := &arr[1]; *p = 3; return int(arr[1]) }`,
	"&s.A[1] (array field)": `
type S struct{ A [2]int }
func Main() int { s := S{}; p := &s.A[1]; *p = 3; return s.A[1] }`,
	"&g (package-level int)": `
var g int
func Main() int { p := &g; *p = 5; return g }`,
	"s.Count.Inc() (named scalar field)": `
type C int
func (c *C) Inc() { *c++ }
type S struct{ Count C }
func Main() int { s := S{}; s.Count.Inc(); return int(s.Count) }`,
	"xs[i].Inc() (named scalar element)": `
type C int
func (c *C) Inc() { *c++ }
func Main() int { xs := []C{1, 2}; xs[0].Inc(); return int(xs[0]) }`,
	"g.Inc() (package-level named scalar)": `
type C int
func (c *C) Inc() { *c++ }
var g C
func Main() int { g.Inc(); return int(g) }`,
	"&s.E (error field)": `
import "errors"
type S struct{ E error }
func set(p *error) { *p = errors.New("x") }
func Main() int { s := S{}; set(&s.E); if s.E == nil { return 0 }; return 1 }`,
	"&es[0] ([]error element)": `
import "errors"
func set(p *error) { *p = errors.New("x") }
func Main() int { es := make([]error, 1); set(&es[0]); if es[0] == nil { return 0 }; return 1 }`,
	"&s.Sh (interface field)": `
type Shape interface{ Area() int }
type Sq struct{ N int }
func (q Sq) Area() int { return q.N }
type S struct{ Sh Shape }
func set(p *Shape) { *p = Sq{2} }
func Main() int { s := S{}; set(&s.Sh); return s.Sh.Area() }`,
	"&s.P (pointer field)": `
type S struct{ P *int }
func Main() int { s := S{}; x := 3; pp := &s.P; *pp = &x; return *s.P }`,
	"&s.F (func field)": `
type S struct{ F func() int }
func Main() int { s := S{}; pf := &s.F; *pf = func() int { return 4 }; return s.F() }`,
	"s.M.Reset() (named map field)": `
type M map[string]int
func (m *M) Reset() { *m = M{"z": 9} }
type S struct{ M M }
func Main() int { s := S{}; s.M.Reset(); return s.M["z"] }`,
	"&s.V (simd.F32x4 field)": `
import "gofront/simd"
type S struct{ V simd.F32x4 }
func Main() int { s := S{}; p := &s.V; *p = simd.Splat(2); return int(s.V.Lane(0)) }`,
};

for (const target of ["wasm", "both"]) {
	for (const [name, body] of Object.entries(cases)) {
		test(`${target}: ${name} is rejected`, () => {
			const src = `//gofront:target ${target}\npackage main\n${body}\n`;
			const { errors } = compile(src);
			assertErrorContains(errors, MSG);
			const hint = errors.map((e) => e.message).join("\n");
			if (!hint.includes("parent struct pointer"))
				throw new Error(`missing hint: ${hint}`);
			assertErrorContains(errors, `in a ${target} package`);
			if (!/at line \d+:\d+/.test(hint))
				throw new Error(`missing location: ${hint}`);
		});
	}
}

const funcCases = {
	"&g (func local)": `
type F func() int
func Main() int { g := F(func() int { return 1 }); p := &g; *p = func() int { return 5 }; return g() }`,
	"f.Set() (pointer method on a named func local)": `
type F func() int
func (f *F) Set() { *f = func() int { return 5 } }
func Main() int { var f F = func() int { return 1 }; f.Set(); return f() }`,
};

for (const target of ["wasm", "both"]) {
	for (const [name, body] of Object.entries(funcCases)) {
		test(`${target}: ${name} is accepted`, () => {
			const src = `//gofront:target ${target}\npackage main\n${body}\n`;
			const { errors } = compile(src);
			assertEqual(errors.length, 0);
		});
	}
}

test("js: writes through a pointer to a func variable reach it", () => {
	const src = `package main
type F func() int
func (f *F) Set() { *f = func() int { return 5 } }
func setF(p *F) { *p = func() int { return 6 } }
func main() {
	g := F(func() int { return 1 })
	pg := &g
	pg.Set()
	var f F = func() int { return 1 }
	f.Set()
	h := F(func() int { return 1 })
	setF(&h)
	println(g(), f(), h())
}`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5 5 6");
});

test("js package still mutates through pointer to scalar field", () => {
	const src = `package main
type S struct{ X int }
func main() { s := S{}; p := &s.X; *p = 7; println(s.X) }`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7");
});

test("both: struct-typed addresses and locals still compile", () => {
	const src = `//gofront:target both
package main
type Item struct{ V int }
type Inner struct{ N int }
type Outer struct{ In Inner }
type C int
func (c *C) Inc() { *c++ }
type P struct{ A int }
type Grid struct{ Cells [2]int }
func fill(a *[2]int) { a[1] = 3 }
var pkgStruct P
func Main() int {
	g := Grid{}
	fill(&g.Cells)
	items := []Item{{1}, {2}}
	a := &items[1]
	o := Outer{}
	b := &o.In
	c := &pkgStruct
	var x int
	px := &x
	var k C
	k.Inc()
	d := &Item{V: 4}
	*px = 1
	return a.V + b.N + c.A + x + int(k) + d.V + g.Cells[1]
}`;
	const { errors } = compileWasm(src);
	assertEqual(errors.length, 0);
});

section("Map elements are not addressable");

const MAP_MSG = "cannot take the address of a map element";

const mapCases = {
	"&m[k]": `
func main() { m := map[string]int{}; p := &m["a"]; _ = p }`,
	"&m[k].f (struct value)": `
type P struct{ X int }
func main() { m := map[string]P{}; p := &m["a"].X; _ = p }`,
	"&m[k][i] (array value)": `
func main() { m := map[string][2]int{}; p := &(m["a"][0]); _ = p }`,
	"m[k].M() (pointer method on struct value)": `
type P struct{ X int }
func (p *P) Bump() { p.X++ }
func main() { m := map[string]P{}; m["a"].Bump() }`,
	"m[k].M() (pointer method on named scalar)": `
type C int
func (c *C) Inc() { *c++ }
func main() { m := map[string]C{}; m["a"].Inc() }`,
};

for (const target of ["js", "both"]) {
	for (const [name, body] of Object.entries(mapCases)) {
		test(`${target}: ${name} is rejected`, () => {
			const src = `//gofront:target ${target}\npackage main\n${body}\n`;
			const { errors } = compile(src);
			assertErrorContains(errors, MAP_MSG);
			const text = errors.map((e) => e.message).join("\n");
			if (!/at line \d+:\d+/.test(text))
				throw new Error(`missing location: ${text}`);
		});
	}
}

test("js: members promoted through an embedded pointer of a map value compile", () => {
	const src = `package main
type In struct{ X int }
func (p *In) Bump() { p.X++ }
type V struct{ *In }
type Mid struct{ V }
func main() {
	m := map[string]V{"a": {&In{1}}}
	m["a"].Bump()
	mm := map[string]Mid{"a": {V{&In{1}}}}
	mm["a"].Bump()
	mm["a"].Bump()
	println(m["a"].X, mm["a"].X)
}`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "2 3");
});

test("js: addresses through map values that are pointers or slices compile", () => {
	const src = `package main
type P struct{ X int }
func (p *P) Bump() { p.X++ }
func main() {
	mp := map[string]*P{"a": {1}}
	ms := map[string][]int{"a": {1, 2}}
	q := &mp["a"].X
	r := &ms["a"][1]
	mp["a"].Bump()
	*q += 5
	*r = 6
	println(mp["a"].X, ms["a"][1])
}`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7 6");
});

section("Parenthesised pointer-type and nil conversions");

test("(*S)(&b) converts between pointer types with identical fields in js", () => {
	const { js, errors } = compile(`package main
type Base struct{ n int }
type S Base
func main() {
	b := Base{1}
	p := (*S)(&b)
	println(p.n)
	p.n = 5
	println(b.n)
	q := (*Base)(p)
	println(q.n)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1\n5\n5");
});

test("(*S)(&b) between distinct struct types is rejected in wasm packages", () => {
	const src = `package main
type Base struct{ n int }
type S Base
func main() {
	b := Base{1}
	p := (*S)(&b)
	println(p.n)
}`;
	for (const target of ["wasm", "both"])
		assertErrorContains(
			compile(src, { target }).errors,
			"pointers to distinct struct types cannot share storage",
		);
});

test("(*S)(&b) still rejects structs with different fields", () => {
	const { errors } = compile(`package main
type Base struct{ n int }
type S struct{ n string }
func main() {
	b := Base{1}
	_ = (*S)(&b)
}`);
	assertErrorContains(
		errors,
		"cannot convert &b (value of type *Base) to type *S",
	);
});

test("(*T)(nil), NS(nil), F(nil), (*int)(nil) and M(nil) run on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ n int }
type NS []int
type F func()
type M map[string]int
type P *int

func main() {
	var t *T = (*T)(nil)
	a := NS(nil)
	b := F(nil)
	c := (*int)(nil)
	d := M(nil)
	e := P(nil)
	fmt.Println(t == nil, a == nil, b == nil, c == nil, d == nil, e == nil)
	fmt.Println(len(a), len(d))
}
`,
		"true true true true true true\n0 0\n",
	);
});

test("var x I = (*T)(nil) compiles on every target and is non-nil in wasm", async () => {
	const src = `package main

import "fmt"

type I interface{ M() bool }
type T struct{}

func (*T) M() bool { return true }

func main() {
	var x I = (*T)(nil)
	fmt.Println(x != nil)
}
`;
	assertEqual(compile(src).errors.length, 0);
	await assertWasmProgramOutput(src, "true\n");
});

test("int(nil) and string(nil) stay conversion errors", () => {
	assertErrorContains(
		compile("package main\nfunc main() { _ = int(nil) }").errors,
		"cannot convert nil",
	);
	assertErrorContains(
		compile("package main\nfunc main() { _ = (*int)(1) }").errors,
		"cannot convert",
	);
});

test("pointer conversions keep their valid forms and reject a different base", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MyInt int
type B interface{}

func main() {
	x := 7
	p := (*MyInt)(&x)
	*p = 9
	var a any = 1
	var b B = a
	q := (*any)(&b)
	fmt.Println(x, *q)
}
`,
		"9 1\n",
	);
	assertErrorContains(
		compile(`package main
func main() { x := 1; _ = (*float64)(&x) }`).errors,
		"cannot convert &x (value of type *int) to type *float64",
	);
});

test("pointers to structs differing only in tags convert in a js package", () => {
	const { errors } = compile(`package main
type A struct{ N int }
type B struct{ N int \`json:"n"\` }
func main() {
	a := A{1}
	p := (*B)(&a)
	println(p.N)
}`);
	assertEqual(errors.length, 0);
});

test("conversions between byte, rune, string and integer forms stay valid", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MI int
type MS string

func main() {
	s := "hi"
	r := []rune("héllo")
	fmt.Println(string(r), []byte(s), string(rune(65)), MI(1), MS("a"), float32(0.1))
	var n MI = 66
	fmt.Println(string(rune(n)), string(MS(s)))
}
`,
		"héllo [104 105] A 1 a 0.1\nB hi\n",
	);
});

test("named pointer types convert only when identical underneath", () => {
	const decl = `package main
type MyInt int
type P1 *int
type P2 *MyInt
type P3 *int
func main() { var p P1; `;
	assertErrorContains(
		compile(`${decl}_ = P2(p) }`).errors,
		"cannot convert p (variable of type P1) to type P2",
	);
	assertErrorContains(
		compile(`${decl}_ = (*MyInt)(p) }`).errors,
		"cannot convert p (variable of type P1) to type *MyInt",
	);
	assertEqual(compile(`${decl}_ = P3(p) }`).errors.length, 0);
});

section("Slice to array pointer conversions");

const SLICE_PTR_MSG =
	"cannot convert a slice to an array pointer in a wasm package";

const slicePtrCases = {
	"(*[2]int)(s)": `func main() { s := []int{1, 2}; p := (*[2]int)(s); println(p[0]) }`,
	"(*[0]int)([]int(nil))": `func main() { p := (*[0]int)([]int(nil)); println(p == nil) }`,
	"(*A)(s) with a defined array type": `type A [2]int
func main() { s := []int{1, 2}; p := (*A)(s); println(p[0]) }`,
};

for (const target of ["wasm", "both"]) {
	for (const [name, body] of Object.entries(slicePtrCases)) {
		test(`${target}: ${name} is rejected`, () => {
			const { errors } = compile(`package main\n${body}\n`, { target });
			assertErrorContains(errors, SLICE_PTR_MSG);
			assertErrorContains(errors, "convert to an array ([N]T(s)) instead");
		});
	}
}

test("js: (*[2]int)(s) still compiles", () => {
	const { errors } = compile(`package main
func main() { s := []int{1, 2}; p := (*[2]int)(s); println(p[0]) }`);
	assertEqual(errors.length, 0);
});

const TP_SLICE_PTR = `package main
import "fmt"
func f[S ~[]int](s S) int { p := (*[2]int)(s); return p[1] }
func main() { fmt.Println(f([]int{1, 2})) }
`;

test("js: a type-parameter slice converts to an array pointer", async () => {
	await assertOutput(TP_SLICE_PTR, "2\n", { targets: ["js"] });
});

for (const target of ["wasm", "both"]) {
	test(`${target}: a type-parameter slice to an array pointer reports the slice restriction`, () => {
		const { errors } = compile(TP_SLICE_PTR, { target });
		assertErrorContains(errors, SLICE_PTR_MSG);
		assertEqual(
			errors.some((e) =>
				String(e.message ?? e).includes("cannot convert []int"),
			),
			false,
		);
	});
}

// Conversions to a type parameter whose type set holds array pointers: the
// result shares the slice's storage, as `(*[2]int)(s)` does.
const TP_TO_ARRAY_PTR = `package main

import "fmt"

func ptr[S ~[]int, P ~*[2]int](s S) int { p := P(s); (*p)[0] = 7; return (*p)[1]*10 + s[0] }
func ptr2[P ~*[2]int](s []int) int { p := (P)(s); return (*p)[1] }
func mixed[P ~[2]int | ~*[2]int | ~[]int](s []int) P { return P(s) }
func srcPtr[S ~[]int | ~*[2]int, P ~*[2]int](s S) P { return P(s) }

func main() {
	fmt.Println(ptr[[]int, *[2]int]([]int{4, 5}), ptr2[*[2]int]([]int{4, 5}))
	s := []int{1, 2}
	a := mixed[[2]int](s)
	p := mixed[*[2]int](s)
	q := mixed[[]int](s)
	s[1] = 8
	fmt.Println(a[1], (*p)[1], q[1])
	x := &[2]int{3, 4}
	fmt.Println(srcPtr[*[2]int, *[2]int](x) == x, (*srcPtr[[]int, *[2]int]([]int{6, 7}))[1])
}
`;

test("js: a slice converts to a type parameter constrained to array pointers", async () => {
	await assertOutput(TP_TO_ARRAY_PTR, "57 5\n2 8 8\ntrue 7\n", {
		targets: ["js"],
	});
});

for (const target of ["wasm", "both"]) {
	test(`${target}: a slice to a type parameter constrained to array pointers reports the slice restriction`, () => {
		const { errors } = compile(
			`package main
func f[S ~[]int, P ~*[2]int](s S) int { p := P(s); return (*p)[0] }
func main() { println(f[[]int, *[2]int]([]int{4, 5})) }
`,
			{ target },
		);
		assertErrorContains(errors, SLICE_PTR_MSG);
		assertEqual(errors.length, 1);
	});

	test(`${target}: an invalid union conversion to an array pointer reports only Go's error`, () => {
		const { errors } = compile(
			`package main
func f[S ~[]int | ~[]string](s S) { _ = (*[2]int)(s) }
func main() { f([]int{1, 2}) }
`,
			{ target },
		);
		assertErrorContains(
			errors,
			"cannot convert []string (in S) to type *[2]int",
		);
		assertEqual(errors.length, 1);
	});
}

// Conversions to a type parameter whose type set holds arrays copy the
// slice's elements, as `[2]int(s)` does.
test("a slice converted to a type parameter constrained to arrays is a copy", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ X int }

func arr[S ~[]int, P ~[2]int](s S) int { p := P(s); s[0] = 99; return p[0] }
func arrT[P ~[1]T](s []T) int { p := P(s); s[0].X = 9; return p[0].X }
func bytes[P ~[2]byte](s []byte) P { p := P(s); s[0] = 'z'; return p }
func nest[P ~[1][2]int](s [][2]int) P { p := P(s); s[0][0] = 9; return p }
func mix[S ~[]int | ~[2]int, P ~[2]int](s S) P { return P(s) }

type B[P ~[2]int] struct{}

func (B[P]) M(s []int) P { return P(s) }

func short[P ~[3]int](s []int) (r P) {
	defer func() { fmt.Println(recover()) }()
	return P(s)
}

func main() {
	fmt.Println(arr[[]int, [2]int]([]int{4, 5}), arrT[[1]T]([]T{{1}}))
	fmt.Println(B[[2]int]{}.M([]int{5, 6}))
	b := bytes[[2]byte]([]byte("ab"))
	fmt.Println(string(b[:]), nest[[1][2]int]([][2]int{{1, 2}}))
	x := [2]int{7, 8}
	m := mix[[2]int, [2]int](x)
	x[0] = 0
	fmt.Println(m)
	short[[3]int]([]int{1})
}
`,
		"4 1\n[5 6]\nab [[1 2]]\n[7 8]\nruntime error: cannot convert slice with length 1 to array or pointer to array with length 3\n",
	);
});

test("(*[0]int)(nil) is a nil pointer conversion and runs on every target", async () => {
	await assertAllTargetsOutput(
		`package main

func main() {
	p := (*[0]int)(nil)
	println(p == nil)
}
`,
		"true\n",
	);
});

test("(*error)(p) and (*error)(nil) convert on every target", async () => {
	await assertAllTargetsOutput(
		`package main

func main() {
	var p *error
	q := (*error)(p)
	r := (*error)(nil)
	println(q == nil, r == nil)
}
`,
		"true true\n",
	);
});

test("(*int) and (*any) conversions still work on every target", async () => {
	await assertAllTargetsOutput(
		`package main

func main() {
	var p *int
	var a *any
	q := (*int)(p)
	r := (*any)(a)
	s := (*int)(nil)
	u := (*any)(nil)
	println(q == nil, r == nil, s == nil, u == nil)
}
`,
		"true true true true\n",
	);
});

test("a shadowed error keeps the deref error", () => {
	const { errors } = compile(`package main
func main() {
	error := 3
	_ = (*error)(nil)
}`);
	assertErrorContains(errors, "cannot dereference non-pointer type");
});
