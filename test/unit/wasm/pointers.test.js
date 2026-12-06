// test/unit/wasm/pointers.test.js
// Addresses of scalar fields, elements and package-level variables are compile errors in wasm packages.

import {
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertProgramOutput,
	compile,
	compileHybrid,
	compileWasm,
	runWasm,
	section,
	test,
} from "../helpers.js";

const SCALAR_ADDR_MSG =
	"cannot take the address of a field, element or package-level variable of type";

section("WASM Pointers — Scalar Interior Addresses Are Rejected");

test("set(&s.X, 7) mutates struct scalar field through pointer parameter (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
	Y int
}

func set(p *int, v int) {
	*p = v
}

func Main() int {
	s := S{X: 1, Y: 2}
	set(&s.X, 7)
	return s.X*10 + s.Y
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("*(&xs[1]) = 9 mutates slice element through dereference assignment (rejected in wasm)", () => {
	const src = `
package main

func Main() int {
	xs := []int{10, 20, 30}
	*(&xs[1]) = 9
	return xs[0] + xs[1] + xs[2]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("&s.Inner.X mutates nested struct scalar field through accessor ref (rejected in wasm)", () => {
	const src = `
package main

type Inner struct {
	X int
}

type Outer struct {
	Inner Inner
	Y     int
}

func set(p *int, v int) {
	*p = v
}

func Main() int {
	s := Outer{Inner: Inner{X: 1}, Y: 2}
	set(&s.Inner.X, 7)
	return s.Inner.X*10 + s.Y
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("&arr[0].X and *(&arr[1].Y) mutate array element fields (rejected in wasm)", () => {
	const src = `
package main

type Item struct {
	X int
	Y int
}

func set(p *int, v int) {
	*p = v
}

func Main() int {
	arr := [2]Item{{X: 1, Y: 2}, {X: 3, Y: 4}}
	set(&arr[0].X, 7)
	*(&arr[1].Y) = 9
	return arr[0].X*1000 + arr[0].Y*100 + arr[1].X*10 + arr[1].Y
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("p := &xs[1]; xs = xs[1:]; *p = 9 preserves backing array aliasing after reslicing (rejected in wasm)", () => {
	const src = `
package main

func Main() int32 {
	xs := []int32{10, 20, 30}
	p := &xs[1]
	xs = xs[1:]
	*p = 9
	return xs[0]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("reading *p through accessor ref reads struct field (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
}

func get(p *int) int {
	return *p
}

func Main() int {
	s := S{X: 42}
	return get(&s.X)
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("reading *p through accessor ref reads slice element (rejected in wasm)", () => {
	const src = `
package main

func get(p *int32) int32 {
	return *p
}

func Main() int32 {
	xs := []int32{10, 20, 30}
	return get(&xs[2])
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("*(&arr[1]) = 99 on fixed-size array element (rejected in wasm)", () => {
	const src = `
package main

func Main() int {
	arr := [3]int{10, 20, 30}
	*(&arr[1]) = 99
	return arr[1]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("p == q for two separate &s.X evaluates to true (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
	Y int
}

func Main() int {
	s := S{X: 1, Y: 2}
	p := &s.X
	q := &s.X
	if p == q {
		return 1
	}
	return 0
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("p == q for &s.X and &s.Y evaluates to false (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
	Y int
}

func Main() int {
	s := S{X: 1, Y: 2}
	p := &s.X
	q := &s.Y
	if p == q {
		return 1
	}
	return 0
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("p != q for &s.X and &s.Y evaluates to true (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
	Y int
}

func Main() int {
	s := S{X: 1, Y: 2}
	p := &s.X
	q := &s.Y
	if p != q {
		return 1
	}
	return 0
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("p == q for &s.X and &x (box) evaluates to false (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
}

func Main() int {
	s := S{X: 1}
	x := 1
	p := &s.X
	q := &x
	if p == q {
		return 1
	}
	return 0
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("p := &xs[1]; xs = append(xs, 4); *p = 9 preserves old backing array (rejected in wasm)", () => {
	const src = `
package main

func Main() int {
	xs := []int{10, 20, 30}
	p := &xs[1]
	xs = append(xs, 4)
	*p = 99
	// xs was reallocated on append; p points to the old backing array.
	// xs[1] should still be 20, not 99.
	return xs[1]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("struct field of type *int holding accessor ref survives struct copy (rejected in wasm)", () => {
	const src = `
package main

type Other struct {
	X int
}

type Holder struct {
	P *int
}

func Main() int {
	other := Other{X: 10}
	s1 := Holder{P: &other.X}
	s2 := s1
	*s2.P = 99
	return other.X
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("struct equality when fields are scalar pointers holding accessor refs (rejected in wasm)", () => {
	const src = `
package main

type Target struct {
	X int
	Y int
}

type RefHolder struct {
	P *int
}

func Main() int {
	t := Target{X: 1, Y: 2}
	h1 := RefHolder{P: &t.X}
	h2 := RefHolder{P: &t.X}
	h3 := RefHolder{P: &t.Y}

	eq12 := h1 == h2
	eq13 := h1 == h3

	res := 0
	if eq12 {
		res += 1
	}
	if !eq13 {
		res += 10
	}
	return res
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("*p += 5 compound assignment on accessor ref to struct scalar field &s.X (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
	Y int
}

func Main() int {
	s := S{X: 10, Y: 20}
	p := &s.X
	*p += 5
	return s.X*100 + s.Y
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("(*p)++ and (*p)-- increment/decrement on accessor ref to struct scalar field &s.X (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X int
	Y int
}

func Main() int {
	s := S{X: 10, Y: 20}
	p := &s.X
	(*p)++
	q := &s.Y
	(*q)--
	return s.X*100 + s.Y
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("*p += 5 compound assignment on accessor ref to slice element &xs[1] (rejected in wasm)", () => {
	const src = `
package main

func Main() int {
	xs := []int{10, 20, 30}
	p := &xs[1]
	*p += 5
	return xs[0] + xs[1] + xs[2]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("&s.Slice takes address of struct slice field without invalid accessor ref (rejected in wasm)", () => {
	const src = `
package main

type S struct {
	X     int
	Slice []int
}

func Main() int {
	s := S{X: 42, Slice: []int{1, 2, 3}}
	p := &s.Slice
	return s.X + len(*p) + (*p)[1]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("whole array assignment writes into storage seen by &a[1] (P20) (rejected in wasm)", () => {
	const src = `
package main

func Main() int {
	a := [3]int{1, 2, 3}
	p := &a[1]
	a = [3]int{4, 5, 6}
	return *p
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("whole struct assignment writes into storage seen by &s (P25)", () => {
	const src = `
package main

type S struct{ A int }

func Main() int {
	s := S{1}
	p := &s
	s = S{5}
	return p.A
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.wasmRes, 5n);
	assertEqual(res.jsRes, 5);
});

test("whole struct assignment keeps field pointer &s.A valid (rejected in wasm)", () => {
	const src = `
package main

type S struct{ A, B int }

func Main() int {
	s := S{1, 2}
	p := &s.B
	s = S{5, 7}
	return *p
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("whole struct assignment through a field array pointer &w.arr[0] (rejected in wasm)", () => {
	const src = `
package main

type W struct{ arr [2]int }

func Main() int {
	w := W{[2]int{1, 2}}
	p := &w.arr[0]
	w = W{[2]int{8, 9}}
	return *p
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("assigning a field array wholesale keeps &w.arr[1] valid (rejected in wasm)", () => {
	const src = `
package main

type W struct{ arr [2]int }

func Main() int {
	var w W
	p := &w.arr[1]
	w.arr = [2]int{3, 4}
	return *p
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("tuple swap of address-taken structs reads before it writes", () => {
	const src = `
package main

type S struct{ A int }

func Main() int {
	a := S{1}
	b := S{2}
	p := &a
	a, b = b, a
	return p.A*100 + a.A*10 + b.A
}
`;
	// WASM-only: the JS backend's tuple swap of address-taken values differs.
	const { wasm, stringTable } = compileHybrid(src);
	assertEqual(runWasm(wasm, { stringTable }).exports.Main(), 221n);
});

test("tuple swap of address-taken arrays reads before it writes (rejected in wasm)", () => {
	const src = `
package main

func Main() int {
	a := [2]int{1, 2}
	b := [2]int{3, 4}
	p := &a[0]
	a, b = b, a
	return *p*10 + b[0]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("whole array of structs assignment keeps &a[i] valid", () => {
	const src = `
package main

type S struct{ A int }

func Main() int {
	a := [2]S{{1}, {2}}
	p := &a[1]
	a = [2]S{{5}, {6}}
	return p.A
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.wasmRes, 6n);
	assertEqual(res.jsRes, 6);
});

test("package-level array assignment keeps &g[0] valid (rejected in wasm)", () => {
	const src = `
package main

var g [2]int

func Main() int {
	p := &g[0]
	g = [2]int{4, 5}
	return *p
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(errors, SCALAR_ADDR_MSG);
});

test("package-level struct assignment keeps &g valid", () => {
	const src = `
package main

type S struct{ A int }

var g S

func Main() int {
	p := &g
	g = S{7}
	return p.A
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.wasmRes, 7n);
	assertEqual(res.jsRes, 7);
});

test("*p = make(...) through a pointer to a nil map replaces the map", () => {
	const src = `
package main

func fill(p *map[string]int) {
	m := *p
	if m == nil {
		m = make(map[string]int)
	}
	m["a"] = 1
	*p = m
}

func Main() int {
	var m map[string]int
	fill(&m)
	fill(&m)
	return len(m)*10 + m["a"]
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.wasmRes, 11n);
	assertEqual(res.jsRes, 11);
});

section(
	"WASM Pointers — pointers to pointers and pointer receivers on named maps",
);

test("pointers to pointers and pointer receivers on named maps and slices match Go", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T struct{ X int }
type M map[string]int
type S []int

func (m *M) Put(k string, v int) {
	if *m == nil {
		*m = M{}
	}
	(*m)[k] = v
}
func (m M) Get(k string) int { return m[k] }
func (s *S) Add(v int)       { *s = append(*s, v) }
func (s S) Sum() (t int) {
	for _, v := range s {
		t += v
	}
	return
}

func setPP(pp **T, v *T)   { *pp = v }
func readPP(pp **T) int    { return (*pp).X }
func bump(pi **int)        { **pi += 5 }
func swap(a, b **T)        { *a, *b = *b, *a }
func newPP() **T           { t := &T{77}; return &t }
func nilcheck(pp **T) bool { return pp == nil || *pp == nil }

func main() {
	p := &T{3}
	pp := &p
	fmt.Println((*pp).X, (**pp).X)
	(*pp).X = 9
	fmt.Println(p.X)
	q := &T{5}
	*pp = q
	fmt.Println(p.X, (*pp).X, *pp == q, p == q)
	ppp := &pp
	(**ppp).X = 11
	fmt.Println(q.X, (***ppp).X, **ppp == q)
	var np *T
	pn := &np
	*pn = &T{1}
	fmt.Println(np.X, *pn != nil)

	x := 1
	px := &x
	ppx := &px
	**ppx = 2
	bump(ppx)
	fmt.Println(x, *px == x, **ppx)
	a, b := &T{1}, &T{2}
	setPP(&a, b)
	fmt.Println(a.X, readPP(&a), a == b)
	c := &T{3}
	swap(&a, &c)
	fmt.Println(a.X, c.X)
	fmt.Println(readPP(newPP()), nilcheck(nil))
	var nn *T
	fmt.Println(nilcheck(&nn))
	pps := []**T{&a, &c}
	fmt.Println((*pps[1]).X)

	g := M{}
	g.Put("a", 1)
	fmt.Println(len(g), g["a"], g.Get("a"))
	var m M
	m.Put("a", 1)
	(&m).Put("d", 4)
	pm := &m
	pm.Put("e", 5)
	fmt.Println(len(m), len(*pm), (*pm).Get("e"))
	var sl S
	sl.Add(1)
	sl.Add(2)
	psl := &sl
	psl.Add(3)
	fmt.Println(sl, sl.Sum(), psl.Sum(), len(sl))
}
`,
		`3 3
9
5 5 true true
11 11 true
1 true
7 true 7
2 2 true
3 2
77 true
true
2
1 1 1
3 3 5
[1 2 3] 6 6 3
`,
	);
});

section("WASM Pointers — Writes Through A Dereferenced Struct Pointer");

const DEREF_TYPES = `
package main

import "fmt"

type In struct{ Y int }
type T struct {
	X   int
	Arr [3]int
	In  In
	S   string
}

func (t *T) Inc()    { t.X++ }
func (t T) Get() int { return t.X }
`;

test("(*p).X and (**pp).X assignments, op-assigns and inc/dec write the pointee", async () => {
	await assertProgramOutput(
		`${DEREF_TYPES}
func setPP(pp **T, v *T) { *pp = v }
func incPP(pp **T)       { (**pp).X++ }

func main() {
	p := &T{X: 1}
	pp := &p
	(**pp).X++
	fmt.Println(p.X)
	(**pp).X += 2
	fmt.Println(p.X)
	(**pp).X = 50
	fmt.Println(p.X)
	(*pp).X++
	(*p).X++
	fmt.Println(p.X)
	q := &T{X: 5}
	setPP(pp, q)
	incPP(pp)
	fmt.Println(q.X, p.X)
}
`,
		"2\n4\n50\n52\n6 6\n",
	);
});

test("nested field, array and index stores through (**pp) and (***ppp) write the pointee", async () => {
	await assertProgramOutput(
		`${DEREF_TYPES}
func main() {
	p := &T{X: 1}
	pp := &p
	ppp := &pp
	(**pp).Arr[1] = 3
	(**pp).Arr[2] += 4
	(**pp).In.Y++
	(**pp).S = "hi"
	fmt.Println(p.Arr, p.In.Y, p.S)
	(***ppp).X = 9
	(***ppp).X++
	(***ppp).Arr[0] = 8
	(*p).In.Y += 5
	fmt.Println(p.X, p.Arr, p.In.Y)
}
`,
		"[0 3 4] 1 hi\n10 [8 3 4] 6\n",
	);
});

test("pointer-receiver methods on (*p) and (**pp) mutate the pointee, and a plain *p read still copies", async () => {
	await assertProgramOutput(
		`${DEREF_TYPES}
func main() {
	p := &T{X: 1}
	pp := &p
	(**pp).Inc()
	(*p).Inc()
	fmt.Println(p.X, (**pp).Get())
	v := **pp
	v.X = 99
	v.In.Y = 5
	fmt.Println(p.X, p.In.Y, v.X)
}
`,
		"3 3\n3 0 99\n",
	);
});

section("WASM Pointers — Method Expressions With A nil Receiver");

test("a method expression called with an untyped nil receiver", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type U struct{ X int }

func (u *U) IsNil() bool { return u == nil }

type undefined struct{}

func (u *undefined) IsNil() bool { return u == nil }

type Box[T any] struct{ V T }

func (b *Box[T]) IsNil() bool { return b == nil }

func main() {
	fmt.Println((*U).IsNil(nil))
	fmt.Println((*undefined).IsNil(nil))
	fmt.Println((*Box[int]).IsNil(nil))
}
`,
		"true\ntrue\ntrue\n",
	);
});

test("a method expression called with a typed receiver or a stored func", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type U struct{ X int }

func (u *U) IsNil() bool { return u == nil }

func main() {
	fmt.Println((*U).IsNil(&U{}), (*U).IsNil((*U)(nil)))
	f := (*U).IsNil
	fmt.Println(f(nil), f(&U{}))
}
`,
		"false true\ntrue false\n",
	);
});

section("WASM Pointers — Defined Pointer Types");

test("dereferencing a defined pointer type reads the pointee", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	type P1 *int
	x := 3
	var p P1 = &x
	fmt.Println(*p)
}
`,
		"3\n",
	);
});

test("a defined pointer type declared at package level reads the pointee", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P1 *int

func main() {
	x := 3
	var p P1 = &x
	fmt.Println(*p)
	var q P1
	fmt.Println(q == nil)
}
`,
		"3\ntrue\n",
	);
});

test("a pointer type defined from another defined pointer type or a generic reads the pointee", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P1 *int
type P2 P1
type Opt[T any] *T

func main() {
	x := 3
	var p P2 = &x
	fmt.Println(*p)
	var o Opt[int] = &x
	fmt.Println(*o)
}
`,
		"3\n3\n",
	);
});

test("write, compound assignment and inc/dec through a defined pointer type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P1 *int

func main() {
	var p P1 = new(int)
	*p = 4
	*p += 2
	*p++
	fmt.Println(*p)
}
`,
		"7\n",
	);
});

test("a nil defined pointer type panics on dereference and recovers", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P1 *int

func try(p P1) {
	defer func() { fmt.Println(recover() != nil) }()
	*p = 1
}

func main() {
	try(nil)
	var p P1
	defer func() { fmt.Println(recover() != nil) }()
	fmt.Println(*p)
}
`,
		"true\ntrue\n",
	);
});

test("selectors through a defined pointer to a struct read, write and compound-assign", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ X int }
type PS *S

func main() {
	s := S{3}
	var p PS = &s
	fmt.Println(p.X)
	p.X = 9
	p.X += 2
	p.X++
	fmt.Println(p.X, s.X)
}
`,
		"3\n12 12\n",
	);
});

test("a defined pointer to a struct as a parameter and dereferenced whole", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ X, Y int }
type PS *S

func get(p PS) int { return p.X + p.Y }

func main() {
	s := S{3, 4}
	var p PS = &s
	fmt.Println(get(p))
	t := *p
	t.X = 100
	fmt.Println(s.X, t.X)
	*p = S{7, 8}
	fmt.Println(s.X, s.Y)
}
`,
		"7\n3 100\n7 8\n",
	);
});

section("WASM Pointers — Selectors And Arrays Through Defined Pointer Types");

// Compile errors of `src` for every target (js, both, wasm).
function compileTarget(src, target) {
	return target === "wasm" ? compileWasm(src) : compile(src, { target });
}

test("a field the struct behind a defined pointer lacks is a compile error", () => {
	const src = `package main

import "fmt"

type S struct{ X int }
type PS *S

func main() {
	s := S{3}
	var p PS = &s
	fmt.Println(p.Y)
}
`;
	for (const t of ["js", "both", "wasm"]) {
		const { errors } = compileTarget(src, t);
		assertErrorContains(
			errors,
			"p.Y undefined (type PS has no field or method Y)",
		);
	}
});

test("a defined pointer type has no methods, not even those of the pointee", () => {
	const src = `package main

type S struct{ X int }

func (s *S) M() {}

type PS *S

func main() {
	s := S{3}
	var p PS = &s
	p.M()
}
`;
	for (const t of ["js", "both", "wasm"]) {
		const { errors } = compileTarget(src, t);
		assertErrorContains(
			errors,
			"p.M undefined (type PS has no field or method M)",
		);
	}
});

test("a method promoted through the struct behind a defined pointer is a compile error", () => {
	const src = `package main

import "fmt"

type Inner struct{ A int }

func (i Inner) Get() int { return i.A }

type Outer struct{ Inner }
type PO *Outer

func main() {
	o := Outer{Inner{4}}
	var p PO = &o
	fmt.Println(p.Get())
}
`;
	for (const t of ["js", "both", "wasm"]) {
		const { errors } = compileTarget(src, t);
		assertErrorContains(
			errors,
			"p.Get undefined (type PO has no field or method Get)",
		);
	}
});

test("a selector on a plain pointer to a non-struct is a compile error", () => {
	const src = `package main

func main() {
	var p *int
	_ = p.Y
}
`;
	for (const t of ["js", "both", "wasm"]) {
		const { errors } = compileTarget(src, t);
		assertErrorContains(errors, "*int has no field or method 'Y'");
	}
});

test("a method through a plain pointer still resolves", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ X int }

func (s *S) M() int { return s.X }

func main() {
	s := S{3}
	p := &s
	fmt.Println(p.M(), p.X)
}
`,
		"3 3\n",
	);
});

test("promoted fields read, write and compound-assign through a defined pointer", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Inner struct{ A int }
type Outer struct{ Inner }
type PO *Outer

func main() {
	o := Outer{Inner{9}}
	var p PO = &o
	fmt.Println(p.A)
	p.A = 12
	fmt.Println(o.A)
	p.A += 3
	p.A++
	fmt.Println(o.A, p.Inner.A)
}
`,
		"9\n12\n16 16\n",
	);
});

test("a defined pointer to an array indexes, slices, measures and stores", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type PA *[3]int

func main() {
	a := [3]int{10, 20, 30}
	var p PA = &a
	fmt.Println(p[1], len(p), cap(p))
	p[1] = 5
	p[2] += 4
	fmt.Println(a[1], a[2])
	s := p[:]
	s[0] = 1
	fmt.Println(a[0], len(s), len(p[1:]))
}
`,
		"20 3 3\n5 34\n1 3 2\n",
	);
});

test("range over a defined pointer to an array", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type PA *[3]int

func main() {
	a := [3]int{4, 5, 6}
	var p PA = &a
	for i, v := range p {
		fmt.Println(i, v)
	}
	var q PA
	for i := range q {
		fmt.Println(i)
	}
	fmt.Println(len(q), cap(q))
}
`,
		"0 4\n1 5\n2 6\n0\n1\n2\n3 3\n",
	);
});

test("a generic defined pointer to an array indexes and measures", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Opt[T any] *T

func main() {
	a := [2]int{7, 8}
	var o Opt[[2]int] = &a
	fmt.Println(o[0], len(o))
}
`,
		"7 2\n",
	);
});

test("indexing or ranging with a variable over a nil defined array pointer panics", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type PA *[3]int

func try(f func()) {
	defer func() { fmt.Println(recover() != nil) }()
	f()
}

func main() {
	var p PA
	try(func() { fmt.Println(p[1]) })
	try(func() {
		for i, v := range p {
			fmt.Println(i, v)
		}
	})
}
`,
		"true\ntrue\n",
	);
});

section(
	"WASM Pointers — new of a func type and pointers to defined complex types",
);

test("new of a defined func type is a nil closure box", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F func() int

func main() {
	pf := new(F)
	fmt.Println(*pf == nil)
}
`,
		"true\n",
	);
});
test("new of a func literal type stores and calls a closure", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F func() int

func main() {
	pg := new(func() int)
	fmt.Println(*pg == nil)
	*pg = func() int { return 5 }
	fmt.Println((*pg)())
}
`,
		"true\n5\n",
	);
});
test("a *F variable takes a closure through the pointer", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F func() int

func main() {
	var pf *F = new(F)
	fn := func() int { return 7 }
	*pf = fn
	fmt.Println((*pf)(), *pf != nil)
}
`,
		"7 true\n",
	);
});
test("a struct field of type *F boxes a closure", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F func() int

type holder struct{ P *F }

func main() {
	h := holder{new(F)}
	*h.P = func() int { return 3 }
	fmt.Println((*h.P)(), h.P != nil)
}
`,
		"3 true\n",
	);
});
test("a *F parameter replaces the caller's closure", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F func() int

func set(p *F, f F) { *p = f }

func main() {
	pf := new(F)
	set(pf, func() int { return 11 })
	fmt.Println((*pf)())
}
`,
		"11\n",
	);
});

test("pointers to func-typed locals work on both and wasm (F72, S-wb25-S-wb28)", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F func() int

func (f *F) Set(v int) {
	*f = func() int { return v }
}

func (f F) Val() int {
	if f == nil {
		return -1
	}
	return f()
}

func param(f F) int {
	p := &f
	*p = func() int { return 5 }
	return f()
}

func main() {
	var f F = func() int { return 1 }
	p := &f
	*p = func() int { return 3 }
	fmt.Println(f())

	fmt.Println(param(nil))

	var h F = func() int { return 1 }
	c := func() {
		ph := &h
		*ph = func() int { return 7 }
	}
	c()
	fmt.Println(h())

	var g func() int = func() int { return 1 }
	q := &g
	*q = func() int { return 6 }
	fmt.Println(g())

	var m F
	m.Set(11)
	fmt.Println(m())

	pm := &m
	fmt.Println(pm.Val())
	mv := m.Set
	mv(22)
	pv := pm.Val
	fmt.Println(pv())
}
`,
		"3\n5\n7\n6\n11\n11\n22\n",
	);
});

test("func-typed fields, elements and package variables keep the scalar-interior error", () => {
	const interiorMsg =
		"cannot take the address of a field, element or package-level variable of type";
	const cases = [
		`package main
type F func() int
type S struct{ f F }
func main() {
	var s S
	_ = &s.f
}
`,
		`package main
type F func() int
func main() {
	fs := make([]F, 1)
	_ = &fs[0]
}
`,
		`package main
type F func() int
var pkgF F
func main() {
	_ = &pkgF
}
`,
	];
	for (const src of cases) {
		const { errors } = compileWasm(src);
		assertErrorContains(errors, interiorMsg);
	}
});

test("pointers to reference-like types keep working", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type C complex128

var g C

func main() {
	a := new(any)
	b := new([]int)
	c := new(map[string]int)
	d := new(complex128)
	var e [2]complex128
	s := make([]C, 2)
	m := map[int]C{1: 2}
	z := C(1 + 2i)
	fmt.Println(*a == nil, *b == nil, *c == nil, *d, e[0], g, s, m, z*z, z == z, real(z), imag(z))
}
`,
		"true true true (0+0i) (0+0i) (0+0i) [(0+0i) (0+0i)] map[1:(2+0i)] (-3+4i) true 1 2\n",
	);
});

section("WASM Pointers — Recursive Named Types");

test("recursive pointer named types (F14, S-wb18)", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type P *P

func main() {
	type Q *Q
	type QQ **QQ
	type QSlice *[]QSlice
	var p P
	var q Q
	var qq QQ
	var qs QSlice
	fmt.Println(p == nil, q == nil, qq == nil, qs == nil)
}
`,
		"true true true true\n",
	);
});

test("recursive non-pointer named types (S-wb19) and struct control", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type N struct {
	next *N
	s    []N
	m    map[int]N
}

func main() {
	type L []L
	type R []*R
	type M map[string]M
	type Fn func() Fn
	var l L
	var r R
	var m M
	var fn Fn
	var n N
	fmt.Println(len(l), len(r), len(m), fn == nil, n.next == nil)
}
`,
		"0 0 0 true true\n",
	);
});

test("recursive named types store and read values", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type P *P

func main() {
	type Q *Q
	type L []L
	type M map[string]M
	type Fn func() Fn

	var p P = new(P)
	*p = p
	var q Q = new(Q)
	*q = q
	var l L
	l = append(l, l)
	m := make(M)
	m["a"] = m
	var fn Fn
	fn = func() Fn { return fn }

	fmt.Println(*p == p, *q == q, len(l), len(l[0]), len(m), len(m["a"]), fn()() != nil)
}
`,
		"true true 1 0 1 1 true\n",
	);
});

test("recursive non-struct named types in struct fields, maps, generics, and methods", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type L []L
type M map[string]M
type M2 map[string]M2
type Fn func() Fn
type Wrap []L

type S struct {
	l L
}

type box[T any] struct {
	v T
}

func (l L) Depth() int {
	if len(l) == 0 {
		return 0
	}
	return 1 + l[0].Depth()
}

func main() {
	var s S
	var leaf L
	s.l = append(s.l, leaf)
	s.l = append(s.l, s.l)

	var b box[L]
	b.v = append(b.v, leaf)

	var w Wrap
	w = append(w, s.l)

	ml := make(map[int]L)
	ml[1] = s.l
	mm := make(map[int]M)
	mm[1] = make(M)
	mm[1]["k"] = mm[1]
	m2 := make(M2)
	m2["z"] = m2
	mf := make(map[int]Fn)
	var f Fn
	f = func() Fn { return f }
	mf[1] = f

	fmt.Println(len(s.l), s.l.Depth(), len(b.v), len(w[0]), len(ml[1]), len(mm[1]["k"]), len(m2["z"]), mf[1]()() != nil)
}
`,
		"2 1 1 2 2 1 1 true\n",
	);

	// compileWasm on exported struct + exported generic Box[L]
	const { errors, wasm } = compileWasm(`package main
type L []L
type S struct { l L }
type Box[T any] struct { V T }
func F() int {
	var s S
	var b Box[L]
	return len(s.l) + len(b.V)
}
`);
	assertEqual(errors.length, 0);
	assertEqual(wasm instanceof Uint8Array, true);
});

test("mutually recursive non-struct named types across slices, maps, funcs, pointers, and arrays", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type AS []BS
type BS []AS

type AM map[string]BM
type BM map[string]AM

type AF func() BF
type BF func() AF

type AP *BP
type BP []AP

type PP1 *PP2
type PP2 *PP1

type PA *PB
type PB [2]PA

type MixA map[int]MixB
type MixB []MixC
type MixC func(MixA) MixC

type SimA []struct {
	x []SimA
	y []SimB
}
type SimB []SimB

func main() {
	var as AS
	var bs BS
	as = append(as, bs)
	bs = append(bs, as)

	am := make(AM)
	bm := make(BM)
	am["x"] = bm
	bm["y"] = am

	var af AF
	var bf BF
	af = func() BF { return bf }
	bf = func() AF { return af }

	var bp BP
	var ap AP = &bp
	bp = append(bp, ap)

	var p1 PP1 = new(PP2)
	var p2 PP2 = new(PP1)
	*p1 = p2
	*p2 = p1

	var pb PB
	var pa PA = &pb
	pb[0] = pa

	ma := make(MixA)
	var mc MixC
	mc = func(x MixA) MixC { return mc }
	ma[1] = MixB{mc}

	var sa SimA
	var sb SimB
	sb = append(sb, sb)
	sa = append(sa, struct {
		x []SimA
		y []SimB
	}{x: []SimA{sa}, y: []SimB{sb}})

	fmt.Println(len(as), len(bs), len(am["x"]["y"]), af()() != nil, len(bp), *bp[0] != nil, *p1 == p2, *p2 == p1, pb[0] == pa, ma[1][0](ma) != nil, len(sa), len(sb))
}
`,
		"1 1 1 true 1 true true true true true 1 1\n",
	);
});
