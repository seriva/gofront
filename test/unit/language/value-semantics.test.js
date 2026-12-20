// GoFront test suite — Go value semantics for structs/arrays and T vs *T in interfaces

import { CodeGen } from "../../../src/backend/js/index.js";
import {
	assert,
	assertAllTargetsOutput,
	assertContains,
	assertEqual,
	assertJsTargetsOutput,
	assertOutput,
	compile,
	compileHybridProject,
	evalGeneratedModule,
	lazyAllTargetsSuite,
	lazyProgramSuite,
	runJs,
	section,
	test,
} from "../helpers.js";

function run(src) {
	const { js, errors } = compile(src);
	assertEqual(errors.map((e) => e.message).join("\n"), "");
	return { js, out: runJs(js) };
}

const VEC = `package main
type Vec struct {
	X int
	Y int
}
func (v *Vec) Grow() { v.X++ }
func (v Vec) Scaled(k int) Vec {
	v.X *= k
	v.Y *= k
	return v
}
`;

section("Struct value semantics");

test("assignment copies a struct", () => {
	const { out } = run(`${VEC}
func main() {
	t := Vec{X: 1, Y: 2}
	u := t
	u.X = 9
	println(t.X, u.X)
}`);
	assertEqual(out, "1 9");
});

test("mutating the source after `:=` does not affect the copy", () => {
	const { out } = run(`${VEC}
func main() {
	t := Vec{X: 1, Y: 2}
	u := t
	t.X = 9
	arr := [2]int{1, 2}
	b := arr
	arr[0] = 7
	vs := []Vec{{1, 1}}
	c := vs[0]
	vs[0].X = 5
	println(u.X, t.X, b[0], arr[0], c.X, vs[0].X)
}`);
	assertEqual(out, "1 9 1 7 1 5");
});

test("range value is a snapshot when the body writes the collection", () => {
	const { out } = run(`${VEC}
func main() {
	vs := []Vec{{1, 1}, {2, 2}}
	sum := 0
	for i, v := range vs {
		vs[i].X = 100
		sum += v.X
	}
	println(sum, vs[0].X)
}`);
	assertEqual(out, "3 100");
});

test("a returned local captured by a mutating closure is copied", () => {
	const { out } = run(`${VEC}
var bump func()
func mk() Vec {
	v := Vec{X: 1}
	bump = func() { v.X++ }
	return v
}
func main() {
	r := mk()
	bump()
	println(r.X)
}`);
	assertEqual(out, "1");
});

test("value receiver mutations do not leak to the caller", () => {
	const { out } = run(`${VEC}
func main() {
	t := Vec{X: 1, Y: 2}
	w := t.Scaled(3)
	println(t.X, w.X)
}`);
	assertEqual(out, "1 3");
});

test("struct parameters are copies", () => {
	const { out } = run(`${VEC}
func mutate(v Vec) Vec {
	v.X = 100
	return v
}
func ident(v Vec) Vec { return v }
func main() {
	t := Vec{X: 1, Y: 2}
	m := mutate(t)
	id := ident(t)
	id.Y = 50
	println(t.X, m.X, t.Y, id.Y)
}`);
	assertEqual(out, "1 100 2 50");
});

test("nested struct and array fields are deep-copied", () => {
	const { out } = run(`${VEC}
type Box struct {
	Min Vec
	Arr [2]int
}
func main() {
	b := Box{Min: Vec{1, 2}}
	b2 := b
	b2.Min.X = 99
	b2.Arr[0] = 5
	println(b.Min.X, b2.Min.X, b.Arr[0], b2.Arr[0])
}`);
	assertEqual(out, "1 99 0 5");
});

test("slice literals and range values copy struct elements", () => {
	const { out } = run(`${VEC}
func main() {
	t := Vec{X: 1, Y: 2}
	vs := []Vec{t, t}
	vs[0].X = 42
	for _, v := range vs {
		v.Y = -1
	}
	for i := range vs {
		vs[i].Grow()
	}
	println(t.X, vs[0].X, vs[1].X, vs[0].Y)
}`);
	assertEqual(out, "1 43 2 2");
});

test("pointers still share, and *p copies", () => {
	const { out } = run(`${VEC}
func main() {
	t := Vec{X: 1}
	p := &t
	p.Grow()
	q := *p
	q.X = 0
	println(t.X, q.X)
}`);
	assertEqual(out, "2 0");
});

test("read-only struct locals are not copied", () => {
	const { js } = run(`${VEC}
func sum(vs []Vec) int {
	s := 0
	for _, v := range vs {
		s += v.X
	}
	return s
}
func main() { println(sum([]Vec{{1, 2}})) }`);
	assert(!/__arr0\[__i0\]\.__clone\(\)/.test(js), `unexpected copy:\n${js}`);
});

const runValueCopyCases = lazyAllTargetsSuite(`package main

import "fmt"

type V1T struct{ A [2]int }

func CaseV1PtrStore() {
	var s, s2 V1T
	ps := &s
	*ps = s2
	ps.A[0] = 9
	fmt.Println(s2, s)
}

func CaseV2MultiAssignPtrStore() {
	var s, s2 V1T
	ps := &s
	x := 0
	*ps, x = s2, 1
	ps.A[0] = 9
	fmt.Println(s2, s, x)
	p := &V1T{[2]int{5, 6}}
	t2 := V1T{[2]int{1, 2}}
	*p, x = t2, 9
	t2.A[0] = 99
	fmt.Println(*p, t2)
}

type V3P struct{ M int }
type V3W struct {
	Q V3P
	A [2]int
}

func CaseV3NestedPtrStore() {
	var a, b V3W
	pa := &a
	*pa = b
	pa.Q.M = 3
	pa.A[1] = 4
	fmt.Println(b, a)
	*pa = V3W{V3P{1}, [2]int{7, 8}}
	fmt.Println(a)
}

type V41V struct{ M, K int }

func CaseV41ClosureReadReassign() {
	v := V41V{9, 5}
	w := v
	w = v
	v.K = 7
	fmt.Println(w)
	func() { _ = w.M }()
}

type V43V struct {
	V3P
	K int
}

func CaseV43ClosureMutateCopy() {
	v := V43V{V3P{-4}, 7}
	w := v
	f := func() { v.M = 5 }
	v = w
	f()
	fmt.Println(w, v)
}

type CapS struct{ N int }

func CaseCapturedAddrInPlace() {
	w := CapS{1}
	src := CapS{2}
	pw := &w
	f := func() { w.N += 10 }
	w = src
	f()
	fmt.Println(*pw, pw == &w, src)
}

type V42P2 struct{ A [2]int }
type V42W struct{ Q V42P2 }

func CaseV42LitFieldCopies() {
	p := V42P2{[2]int{1, 2}}
	var a V42W
	pa := &a
	*pa = V42W{Q: p}
	pa.Q.A[0] = 9
	fmt.Println(p, a)
	b := V42W{Q: p}
	b.Q.A[1] = 8
	fmt.Println(p, b)
}

type PtrNum int

func (n *PtrNum) Inc() { *n++ }

func CasePtrNumDeref() {
	var x PtrNum
	p := &x
	(*p).Inc()
	(*p).Inc()
	println(x)
}

type SliceL []int
type PtrStr string

func (l *SliceL) Add(n int) { *l = append(*l, n) }
func (s *PtrStr) Bang()     { *s += "!" }

func CasePtrSliceStringDeref() {
	var l SliceL
	pl := &l
	(*pl).Add(1)
	(*pl).Add(2)
	var s PtrStr = "hi"
	ps := &s
	(*ps).Bang()
	fmt.Println(l, s)
}

type PtrS struct{ N int }
type PtrA [2]int

func CaseAddrDerefIdentity() {
	var x PtrNum
	p := &x
	q := &(*p)
	*q = 99
	fmt.Println(x, q == p)

	var s PtrS
	ps := &s
	qs := &(*ps)
	qs.N = 7
	fmt.Println(s, qs == ps)

	var a PtrA
	pa := &a
	qa := &(*pa)
	qa[1] = 5
	fmt.Println(a, qa == pa)

	var i int
	pi := &i
	qi := &((*pi))
	*qi = 3
	fmt.Println(i, qi == pi)
}

func CaseAddrDerefPtrPtr() {
	var x PtrNum
	p := &x
	pp := &p
	(**pp).Inc()
	q := &(**pp)
	*q += 10
	println(x, q == p)
}

func (s *PtrS) Inc() { s.N++ }
func (a *PtrA) Inc() { a[0]++ }

func CaseStructArrayPtrDeref() {
	var s PtrS
	ps := &s
	(*ps).Inc()
	var a PtrA
	pa := &a
	(*pa).Inc()
	fmt.Println(s, a)
}

func CaseGetOnceDeref() {
	var x PtrNum
	calls := 0
	get := func() *PtrNum {
		calls++
		return &x
	}
	(*get()).Inc()
	println(x, calls)
}

func tryPanicPrint(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func CaseNilDerefPanic() {
	var pn *PtrNum
	var ps *PtrS
	tryPanicPrint(func() { (*pn).Inc() })
	tryPanicPrint(func() { _ = &(*pn) })
	tryPanicPrint(func() { (*ps).Inc() })
	tryPanicPrint(func() { _ = &(*ps) })
}

type CopyK struct {
	S string
	N int
}

func CaseRangeKeyCopy() {
	m := map[CopyK]int{{"a", 1}: 2}
	var k2 CopyK
	for k2 = range m {
	}
	k2.N = 99
	for k := range m {
		k.N = 5
	}
	fmt.Println(m, k2)
}

func CaseRangeKeyValCopy() {
	m := map[CopyK]CopyK{{"a", 1}: {"b", 2}}
	var k2, v2 CopyK
	for k2, v2 = range m {
	}
	k2.N = 98
	v2.N = 97
	for k, v := range m {
		k.N = 5
		v.N = 6
	}
	fmt.Println(m, k2, v2)
}

type CommaP struct{ X, Y int }

func CaseCommaOkMapCopy() {
	m := map[string]CommaP{"a": {1, 1}}
	pt, _ := m["a"]
	pt.X = 100
	fmt.Println(m["a"])
	q, ok := m["zz"]
	q.X = 5
	var r CommaP
	var ok3 bool
	r, ok3 = m["a"]
	r.Y = 7
	arrm := map[int][2]int{1: {1, 2}}
	a, _ := arrm[1]
	a[0] = 9
	if w, ok := m["a"]; ok {
		w.X = 3
	}
	fmt.Println(m, ok, q, r, ok3, arrm, a)
}

func CaseCommaOkAssertCopy() {
	var x any = CopyK{"x", 1}
	y, ok := x.(CopyK)
	y.N = 50
	var z CopyK
	z, ok = x.(CopyK)
	z.N = 51
	fmt.Println(x, y, z, ok)
}

func CaseFmtPrintOrderSlice() {
	w := make([]byte, 3)
	p := []byte("abc")
	fmt.Println(w, copy(w, p))
	m := map[string]int{}
	set := func() int { m["k"] = 1; return 2 }
	fmt.Println(m, set())
}

type ElemP struct{ N, M int }

func CaseAppendCopyClone() {
	a := []ElemP{{1, 1}}
	b := append([]ElemP(nil), a...)
	b[0].N = 50
	fmt.Println(a)
	c := make([]ElemP, 1)
	copy(c, a)
	c[0].N = 7
	fmt.Println(a, c)
	d := append(a, a...)
	d[1].N = 9
	fmt.Println(a, d)
}

func main() {}
`);

test("a store through a pointer copies array fields (V1)", async () => {
	await runValueCopyCases("CaseV1PtrStore", "{[0 0]} {[9 0]}\n");
});

test("a multi-assignment through a pointer copies array fields (V2)", async () => {
	await runValueCopyCases(
		"CaseV2MultiAssignPtrStore",
		"{[0 0]} {[9 0]} 1\n{[1 2]} {[99 2]}\n",
	);
});

test("a store through a pointer copies nested struct fields (V3)", async () => {
	await runValueCopyCases(
		"CaseV3NestedPtrStore",
		"{{0} [0 0]} {{3} [0 4]}\n{{1} [7 8]}\n",
	);
});

test("a struct reassigned to a variable a closure reads keeps its own copy (V4.1)", async () => {
	await runValueCopyCases("CaseV41ClosureReadReassign", "{9 5}\n");
});

test("a struct stored into a variable a closure mutates is a copy (V4.3)", async () => {
	await runValueCopyCases("CaseV43ClosureMutateCopy", "{{-4} 7} {{5} 7}\n");
});

test("a captured struct whose address is taken is stored in place and copies its source", async () => {
	await runValueCopyCases("CaseCapturedAddrInPlace", "{12} true {2}\n");
});

test("struct fields of a composite literal are copies (V4.2)", async () => {
	await runValueCopyCases(
		"CaseV42LitFieldCopies",
		"{[1 2]} {{[9 2]}}\n{[1 2]} {{[1 8]}}\n",
	);
});

section("Pointer identity");

test("a pointer-receiver call on (*p) of a named number changes the pointee (V5.1)", async () => {
	await runValueCopyCases("CasePtrNumDeref", "2\n");
});

test("a pointer-receiver call on (*p) of a named slice or string changes the pointee", async () => {
	await runValueCopyCases("CasePtrSliceStringDeref", "[1 2] hi!\n");
});

test("&(*p) is p itself for scalars, structs and arrays", async () => {
	await runValueCopyCases(
		"CaseAddrDerefIdentity",
		"99 true\n{7} true\n[0 5] true\n3 true\n",
	);
});

test("&(*p) through a pointer to a pointer is the inner pointer", async () => {
	await runValueCopyCases("CaseAddrDerefPtrPtr", "11 true\n");
});

test("struct and array pointer-receiver calls on (*p) still change the pointee", async () => {
	await runValueCopyCases("CaseStructArrayPtrDeref", "{1} [1 0]\n");
});

test("(*get()).Inc() calls get once", async () => {
	await runValueCopyCases("CaseGetOnceDeref", "1 1\n");
});

test("&(*p) and (*p).M() on a nil pointer panic", async () => {
	await runValueCopyCases(
		"CaseNilDerefPanic",
		"runtime error: invalid memory address or nil pointer dereference\nruntime error: invalid memory address or nil pointer dereference\nruntime error: invalid memory address or nil pointer dereference\nruntime error: invalid memory address or nil pointer dereference\n",
	);
});

// A four-deep nested closure takes `&x` at the deepest level, and a
// package-level literal (outside any function declaration) takes `&y`.
const NESTED_ADDR_PROGRAM = `package main

var f = func() int {
	y := 2
	p := &y
	*p = 5
	return y
}

func main() {
	x := 1
	a := func() int {
		b := func() int {
			c := func() int {
				d := func() int {
					p := &x
					*p = 9
					return x
				}
				return d()
			}
			return c()
		}
		return b()
	}
	println(a(), f())
}
`;

test("nested closures and a package-level literal box the variables they address", () => {
	const { out } = run(NESTED_ADDR_PROGRAM);
	assertEqual(out, "9 5");
});

test("each function body is scanned for taken addresses once, not once per literal", () => {
	const origScan = CodeGen.prototype._scanAddressTaken;
	const scanned = [];
	CodeGen.prototype._scanAddressTaken = function (node, ...rest) {
		scanned.push(node);
		return origScan.call(this, node, ...rest);
	};
	let js;
	try {
		({ js } = compile(NESTED_ADDR_PROGRAM));
	} finally {
		CodeGen.prototype._scanAddressTaken = origScan;
	}
	// One scan for main's declaration, one for the package-level literal no
	// parent scan covers, and none for the four literals nested in main's body.
	assertEqual(scanned.length, 2);
	assertEqual(runJs(js), "9 5");
});

section("Interfaces holding T vs *T");

test("type switch distinguishes T from *T", () => {
	const { out } = run(`${VEC}
func kind(s any) string {
	switch s.(type) {
	case *Vec:
		return "ptr"
	case Vec:
		return "val"
	}
	return "other"
}
func main() {
	t := Vec{}
	println(kind(t), kind(&t), kind(Vec{}), kind(&Vec{}))
}`);
	assertEqual(out, "val ptr val ptr");
});

test("interface holds a copy of a struct value", () => {
	const { out } = run(`${VEC}
type Shape interface{ Area() int }
func (v Vec) Area() int { return v.X * v.Y }
func main() {
	t := Vec{2, 2}
	var s Shape = t
	t.X = 1000
	println(s.Area())
}`);
	assertEqual(out, "4");
});

test("type assertion to *T and T", () => {
	const { out } = run(`${VEC}
func main() {
	t := Vec{X: 3}
	var a any = &t
	var b any = t
	_, okA := a.(Vec)
	p, okP := a.(*Vec)
	_, okB := b.(*Vec)
	println(okA, okP, p.X, okB)
}`);
	assertEqual(out, "false true 3 false");
});

section("Full slice expressions alias (Task 0.19a)");

test("b[:] and a[:] share the backing store in a js package", () => {
	const { js, out } = run(`package main

func main() {
	b := []int{1, 2, 3}
	s := b[:]
	s[0] = 9
	a := [2]string{"x", "y"}
	t := a[0:]
	t[1] = "z"
	println(b[0], a[1])
}`);
	assertEqual(out, "9 z");
	assert(!js.includes(".slice()"), "full slice must not copy");
});

section("Tuple assignment order");

const runValueProgramCases = lazyProgramSuite(`package main

import "fmt"

type TupleS struct{ A, B int }

func CaseTupleTargetsNoCopy() {
	var s, t TupleS = TupleS{1, 2}, TupleS{3, 4}
	s, s.A = t, 9
	fmt.Println(s, t)
	other := [2]int{7, 8}
	var arr [2]int
	arr, arr[0] = other, 5
	fmt.Println(arr)
}

func CaseTupleIndexOrder() {
	k := 0
	xs := []int{0, 2}
	k, xs[k] = 1, 5
	fmt.Println(k, xs)
	i := 0
	ys := []int{1, 2, 3}
	i, ys[i] = ys[i], i+10
	fmt.Println(i, ys)
	ys[0], ys[1] = ys[1], ys[0]
	fmt.Println(ys)
	m := map[int]int{}
	j := 1
	j, m[j] = 4, 7
	fmt.Println(j, m)
	p := &TupleS{1, 2}
	q := &TupleS{3, 4}
	p, p.A = q, 9
	fmt.Println(*p, *q)
}

type TupleP struct{ A int }

func CaseTupleFieldIndex() {
	ps := []TupleP{{0}, {0}}
	n := 0
	n, ps[n].A = 1, 50
	fmt.Println(ps, n)
	var arr [2]TupleP
	k := 0
	k, arr[k].A = 1, 7
	fmt.Println(arr, k)
}

type NilS struct {
	A   int
	Arr [2]int
}

func nilFi() int    { fmt.Println("fi"); return 1 }
func nilFa() [2]int { fmt.Println("fa"); return [2]int{1, 2} }

func tryNilPrint(name string, f func()) {
	defer func() { fmt.Println(name, recover() != nil) }()
	f()
}

func CaseNilFieldStoreOrder() {
	var ps *NilS
	tryNilPrint("A", func() { ps.A = nilFi() })
	tryNilPrint("Arr", func() { ps.Arr = nilFa() })
	tryNilPrint("Arr0", func() { ps.Arr[0] = nilFi() })
}

func main() {}
`);

test("tuple targets that name struct or array storage are not copied", async () => {
	await runValueProgramCases("CaseTupleTargetsNoCopy", "{9 4} {3 4}\n[5 8]\n");
});

test("index operands are evaluated before the assignment", async () => {
	await runValueProgramCases(
		"CaseTupleIndexOrder",
		"1 [5 2]\n1 [10 2 3]\n[2 10 3]\n4 map[1:7]\n{3 4} {3 4}\n",
	);
});

test("tuple assignment evaluates the index inside a field target first", async () => {
	await runValueProgramCases(
		"CaseTupleFieldIndex",
		"[{50} {0}] 1\n[{7} {0}] 1\n",
	);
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

section("Nil slices stay nil");

test("nil slice elements and struct fields print as []", () => {
	assertEqual(
		runJsAndBoth(`package main
import "fmt"
type A struct{ S []int }
func main() {
	fmt.Println(make([][]int, 2))
	fmt.Println(A{})
	fmt.Println(fmt.Sprintf("%+v", []A{{}}))
}`),
		"[[] []]\n{[]}\n[{S:[]}]",
	);
});

test("append with nothing to add keeps a nil slice nil", () => {
	assertEqual(
		runJsAndBoth(`package main
func main() {
	var ap []int
	ap = append(ap, ap...)
	println(ap == nil)
	println(append([]int(nil), []int{}...) == nil, append([]byte(nil), ""...) == nil)
	b := append([]byte(nil), "hi"...)
	println(len(b), b[0])
}`),
		"true\ntrue true\n2 104",
	);
});

// ── Struct values copied out of maps, range keys and interfaces ──

section("Copies out of maps, range keys and interfaces");

test("a range key assigned to an existing variable is a copy", async () => {
	await runValueCopyCases("CaseRangeKeyCopy", "map[{a 1}:2] {a 99}\n");
});

test("range key and value of struct type are copies", async () => {
	await runValueCopyCases(
		"CaseRangeKeyValCopy",
		"map[{a 1}:{b 2}] {a 98} {b 97}\n",
	);
});

test("comma-ok map reads of struct and array values are copies", async () => {
	await runValueCopyCases(
		"CaseCommaOkMapCopy",
		"{1 1}\nmap[a:{1 1}] false {5 0} {1 7} true map[1:[1 2]] [9 2]\n",
	);
});

test("comma-ok type assertions to a struct are copies", async () => {
	await runValueCopyCases(
		"CaseCommaOkAssertCopy",
		"{x 1} {x 50} {x 51} true\n",
	);
});

test("fmt prints the contents a slice holds after later operands run", async () => {
	await runValueCopyCases(
		"CaseFmtPrintOrderSlice",
		"[97 98 99] 3\nmap[k:1] 2\n",
	);
});

section("Slice element copies");

test("append and copy clone struct elements", async () => {
	await runValueCopyCases(
		"CaseAppendCopyClone",
		"[{1 1}]\n[{1 1}] [{7 1}]\n[{1 1}] [{1 1} {9 1}]\n",
	);
});

for (const target of ["js", "both", "wasm"]) {
	test(`a pointer into another package's slice sees a later element store (${target})`, async () => {
		const { lines } = await compileHybridProject({
			"p/p.go": `//gofront:target ${target}
package p

type S struct{ A int }

func First(xs []S) *S { return &xs[0] }
`,
			"main.go": `//gofront:target ${target}
package main

import (
	"fmt"
	"./p"
)

func main() {
	ys := []p.S{{1}, {2}}
	q := p.First(ys)
	ys[0] = p.S{9}
	fmt.Println(q.A)
}
`,
		});
		assertEqual(lines.join("\n"), "9");
	});
}

section("Anonymous struct values");

const runAnonValueCases = lazyAllTargetsSuite(`package main

import "fmt"

type AnonP struct{ N int }
type AnonH struct{ In struct{ A [2]int } }
type AnonEmbedS struct{ AnonP }

func (AnonEmbedS) M() {}

type AnonConvS struct{ A [2]int }
type AnonAliasT = struct{ A [2]int }
type AnonAliasS = struct{ A [2]int }
type AnonAliasU = AnonAliasT
type AnonArrP struct{ A [2]int }
type AnonVec [2]int

func CaseAnonArrayField() {
	st := struct{ A [2]int }{}
	cp := st
	cp.A[1] = 6
	println(st.A[1], cp.A[1])
}

func CaseAnonStructField() {
	st := struct{ In AnonP }{}
	cp := st
	cp.In.N = 5
	println(st.In.N, cp.In.N)
}

func CaseAnonNestedCopy() {
	a := struct {
		In  struct{ A [2]int }
		Ps  [2]AnonP
		Ptr *AnonP
		S   []int
	}{Ptr: &AnonP{1}, S: []int{1, 2}}
	b := a
	b.In.A[0] = 7
	b.Ps[0].N = 9
	b.Ps[1].N = 10
	b.Ptr.N = 8
	b.S[0] = 7
	println(a.In.A[0], b.In.A[0], a.Ps[0].N, b.Ps[0].N, a.Ps[1].N, b.Ps[1].N)
	println(a.Ptr.N, a.S[0])
}

func anonParam(t struct{ A [2]int }) struct{ A [2]int } {
	t.A[0] = 1
	return t
}

func CaseAnonParamsReturns() {
	var s struct{ A [2]int }
	r := anonParam(s)
	println(s.A[0], r.A[0])
	arr := [2]struct{ A [2]int }{}
	e := arr[0]
	e.A[0] = 3
	c := arr
	c[1].A[0] = 4
	println(arr[0].A[0], e.A[0], arr[1].A[0], c[1].A[0])
	g := func() struct{ A [2]int } { return s }
	h := g()
	h.A[1] = 5
	println(s.A[1], h.A[1])
}

func CaseNamedWithAnonField() {
	h := AnonH{}
	g := h
	g.In.A[1] = 5
	println(h.In.A[1], g.In.A[1])
}

func CaseAnonEqAfterCopy() {
	st := struct{ A [2]int }{}
	cp := st
	cp.A[0] = 9
	println(cp == st)
	cp.A[0] = 0
	println(cp == st)
}

func CaseAnonBoxedAny() {
	st := struct{ A [2]int }{[2]int{1, 2}}
	var a any = st
	st.A[0] = 7
	st.A[1] = 8
	fmt.Println(a.(struct{ A [2]int }).A)
	b := a.(struct{ A [2]int })
	b.A[0] = 5
	fmt.Println(a.(struct{ A [2]int }).A, b.A)
}

func CaseAnonSliceAppendRange() {
	e := struct{ A [2]int }{}
	sl := []struct{ A [2]int }{e}
	e.A[0] = 9
	sl = append(sl, e)
	e.A[1] = 5
	for _, v := range sl {
		v.A[0] = 1
	}
	fmt.Println(sl[0].A, sl[1].A, e.A)
	for _, v := range sl {
		fmt.Println(v.A)
	}
}

func CaseAnonDerefReturn() {
	s := struct{ A [2]int }{}
	p := &s
	cp := *p
	cp.A[0] = 4
	f := func() struct{ A [2]int } { return s }
	r := f()
	r.A[1] = 5
	fmt.Println(s.A, cp.A, r.A)
}

func anonDup[T any](v T) (T, T) { return v, v }
func anonId[T any](v T) T       { return v }

func CaseGenericCopyAnonArray() {
	st := struct{ A [2]int }{}
	x, y := anonDup(st)
	x.A[0] = 1
	println(st.A[0], x.A[0], y.A[0])
}

func CaseGenericIdAnon() {
	st := struct{ A [2]int }{}
	a := anonId(st)
	a.A[0] = 1
	println(st.A[0], a.A[0])
}

func CaseGenericCopyAnonPtr() {
	st := struct {
		Ptr *AnonP
		A   [2]int
	}{&AnonP{1}, [2]int{}}
	x, y := anonDup(st)
	x.Ptr.N = 5
	x.A[0] = 2
	println(st.Ptr.N, y.Ptr.N, st.A[0], x.A[0], y.A[0])
}

func CaseElidedAnonSliceLit() {
	sl := []struct{ A [2]int }{{}, {A: [2]int{1, 2}}}
	fmt.Println(sl[0].A, sl[1].A, len(sl))
}

func CaseElidedAnonMapArrayLit() {
	m := map[string]struct{ N int }{"k": {}}
	arr := [2]struct{ S string }{{}, {"x"}}
	println(m["k"].N, len(arr), arr[0].S == "", arr[1].S)
}

func CaseAnonMapReadCopy() {
	m := map[string]struct{ A [2]int }{"k": {}}
	v := m["k"]
	v.A[0] = 1
	println(m["k"].A[0], v.A[0])
}

func CaseElidedAnonPtrLit() {
	a := []*struct{ N int }{{}}
	b := []*struct{ N int }{{N: 3}}
	println(a[0].N, b[0].N)
	a[0].N = 2
	println(a[0].N, b[0].N)
}

func CaseElidedNamedLit() {
	a := []AnonP{{}}
	m := map[string]*AnonP{"k": {}}
	println(a[0].N, m["k"].N)
}

func CaseGenericCopyAnonMap() {
	st := struct{ M map[string]int }{M: map[string]int{"a": 1}}
	x, y := anonDup(st)
	x.M["a"] = 9
	println(st.M["a"], x.M["a"], y.M["a"])
	arr := [2]struct{ M map[string]int }{{M: map[string]int{"a": 1}}}
	p, _ := anonDup(arr)
	p[0].M["a"] = 5
	println(arr[0].M["a"], p[0].M["a"])
}

func CaseGenericCopyAnonByteArr() {
	st := struct{ B [4]byte }{[4]byte{1, 2, 3, 4}}
	x, y := anonDup(st)
	x.B[0] = 7
	fmt.Println(len(x.B), x.B[0], x.B, st.B, y.B)
	s := x.B[1:3]
	fmt.Println(s, len(s))
}

func CaseConvToEmbeddedAnon() {
	s := AnonEmbedS{AnonP{7}}
	u := struct{ AnonP }(s)
	var a any = u
	_, isS := a.(AnonEmbedS)
	_, isM := a.(interface{ M() })
	u.AnonP.N = 9
	println(isS, isM, u.N, s.N)
}

func CaseConvToAnonStruct() {
	s := AnonConvS{[2]int{1, 2}}
	u := struct{ A [2]int }(s)
	s.A[0] = 9
	var a any = u
	fmt.Printf("%T %v\\n", a, u)
	v := struct{ A [2]int }{[2]int{3, 4}}
	fmt.Println(v, s)
}

func CaseAliasAnonFields() {
	var s AnonAliasT
	s.A[0] = 1
	fmt.Println(s.A[0])
	var z AnonAliasS
	fmt.Println(z.A[0])
	var u AnonAliasU
	u.A[1] = 5
	cp := u
	cp.A[0] = 2
	fmt.Println(u.A, cp.A)
}

func vecMod(s struct{ V AnonVec }) { s.V[0] = 9 }

func anonGenArr[T any](a T) {
	st := struct{ X [2]T }{}
	st.X[0] = a
	cp := st
	cp.X[0] = a
	println(len(cp.X))
}

func CaseAnonFieldwiseCopies() {
	st := struct {
		AnonArrP
		B [2]int
	}{}
	cp := st
	cp.AnonArrP.A[0] = 7
	println(st.AnonArrP.A[0], cp.AnonArrP.A[0])

	x := struct{ V AnonVec }{}
	vecMod(x)
	println(x.V[0])

	var a any = struct{ A [2]int }{}
	switch v := a.(type) {
	case struct{ A [2]int }:
		v.A[0] = 5
		println(v.A[0], a.(struct{ A [2]int }).A[0])
	}

	s := struct{ A [2]int }{}
	seq := func(yield func(struct{ A [2]int }) bool) { yield(s) }
	for v := range seq {
		v.A[0] = 4
	}
	println(s.A[0])
	anonGenArr(1)
}

func CaseGenericMapsSharedCopyArrays() {
	m := map[string]int{"a": 1}
	x, y := anonDup(m)
	x["a"] = 9
	println(x["a"], y["a"], m["a"])
	b, _ := anonDup([4]byte{1, 2, 3, 4})
	println(len(b))
	s := []int{1}
	c, d := anonDup([2][]int{s, s})
	c[0][0] = 7
	println(d[0][0], s[0])
}

func CaseAliasAnonAssertSwitch() {
	var a any = 42
	_, ok := a.(AnonAliasT)
	println(ok)
	switch a.(type) {
	case AnonAliasT:
		println("T")
	default:
		println("other")
	}
	func() {
		defer func() { println(recover() != nil) }()
		_ = a.(AnonAliasT)
	}()
	var b any = AnonAliasT{}
	_, ok = b.(AnonAliasT)
	println(ok)
}

func CaseAliasAnonSwitchBindCopy() {
	var a any = AnonAliasT{}
	switch v := a.(type) {
	case AnonAliasT:
		v.A[0] = 5
		println(v.A[0], a.(AnonAliasT).A[0])
	}
}

func main() {}
`);

test("an anonymous struct copy clones its array field", async () => {
	await runAnonValueCases("CaseAnonArrayField", "0 6\n");
});

test("an anonymous struct copy clones its struct field", async () => {
	await runAnonValueCases("CaseAnonStructField", "0 5\n");
});

test("an anonymous struct copy clones nested aggregates and shares pointers and slices", async () => {
	await runAnonValueCases("CaseAnonNestedCopy", "0 7 0 9 0 10\n8 7\n");
});

test("anonymous struct params, returns, array elements and array copies are independent", async () => {
	await runAnonValueCases("CaseAnonParamsReturns", "0 1\n0 3 0 4\n0 5\n");
});

test("a named struct with an anonymous struct field copies it", async () => {
	await runAnonValueCases("CaseNamedWithAnonField", "0 5\n");
});

test("an anonymous struct compares by value after a copy is modified", async () => {
	await runAnonValueCases("CaseAnonEqAfterCopy", "false\ntrue\n");
});

test("an anonymous struct boxed into any is a copy", async () => {
	await runAnonValueCases("CaseAnonBoxedAny", "[1 2]\n[1 2] [5 2]\n");
});

test("anonymous struct slice literal elements, append and range values are copies", async () => {
	await runAnonValueCases(
		"CaseAnonSliceAppendRange",
		"[0 0] [9 0] [9 5]\n[0 0]\n[9 0]\n",
	);
});

test("dereferencing and returning an anonymous struct copies it", async () => {
	await runAnonValueCases("CaseAnonDerefReturn", "[0 0] [4 0] [0 5]\n");
});

test("a scalar-only anonymous struct copy still uses __sclone", () => {
	const { js, out } = run(`package main


func main() {
	st := struct{ N int }{}
	cp := st
	cp.N = 5
	println(st.N, cp.N)
}
`);
	assertContains(js, "__sclone(");
	assertEqual(out, "0 5");
});

test("a defined array with methods compares with an interface structurally", async () => {
	await assertJsTargetsOutput(
		`package main


type MyArr [2]int

func (MyArr) M() {}

type I interface{ M() }

func main() {
	var ia I = MyArr{1, 2}
	ma := MyArr{1, 2}
	println(ia == ma, ma == ia, ia != ma, ma != ia)
	switch ma {
	case ia:
		println("iface")
	default:
		println("none")
	}
	var ia1 I = MyArr{3, 4}
	switch ma {
	case ia1:
		println("ia1")
	case MyArr{1, 2}:
		println("concrete")
	}
}
`,
		"true true false false\niface\nconcrete\n",
	);
});

test("a defined struct with methods and a plain array keep matching Go against interfaces", async () => {
	await assertJsTargetsOutput(
		`package main


type S struct{ A, B int }

func (S) M() {}

type I interface{ M() }

func main() {
	var i I = S{1, 2}
	s := S{1, 2}
	println(i == s, s == i, i != s, s != i)
	switch s {
	case i:
		println("iface")
	}
	var j I = S{3, 4}
	switch s {
	case j:
		println("j")
	case S{1, 2}:
		println("concrete")
	}
	var a any = [2]int{1, 2}
	p := [2]int{1, 2}
	println(a == p, p == a)
	switch p {
	case a:
		println("any")
	}
}
`,
		"true true false false\niface\nconcrete\ntrue true\nany\n",
	);
});

test("a generic copy of an anonymous struct clones its array field", async () => {
	await runAnonValueCases("CaseGenericCopyAnonArray", "0 1 0\n");
});

test("a generic identity of an anonymous struct returns an independent copy", async () => {
	await runAnonValueCases("CaseGenericIdAnon", "0 1\n");
});

test("a generic copy of an anonymous struct keeps sharing the pointee", async () => {
	await runAnonValueCases("CaseGenericCopyAnonPtr", "5 5 0 2 0\n");
});

test("an elided anonymous struct literal in a slice fills zero values", async () => {
	await runAnonValueCases("CaseElidedAnonSliceLit", "[0 0] [1 2] 2\n");
});

test("elided anonymous struct literals in maps and arrays fill zero values", async () => {
	await runAnonValueCases("CaseElidedAnonMapArrayLit", "0 2 true x\n");
});

test("a value read from a map of anonymous structs is a copy", async () => {
	await runAnonValueCases("CaseAnonMapReadCopy", "0 1\n");
});

test("an elided anonymous struct pointer literal builds a struct", async () => {
	await runAnonValueCases("CaseElidedAnonPtrLit", "0 3\n2 3\n");
});

test("elided named struct literals keep working", async () => {
	await runAnonValueCases("CaseElidedNamedLit", "0 0\n");
});

test("generic copies of anonymous structs share map fields", async () => {
	await runAnonValueCases("CaseGenericCopyAnonMap", "9 9 9\n5 5\n");
});

test("generic copies of anonymous structs copy byte array fields", async () => {
	await runAnonValueCases(
		"CaseGenericCopyAnonByteArr",
		"4 7 [7 2 3 4] [1 2 3 4] [1 2 3 4]\n[2 3] 2\n",
	);
});

test("conversion to an embedding anonymous struct drops the source type", async () => {
	await runAnonValueCases("CaseConvToEmbeddedAnon", "false false 9 7\n");
});

test("conversion to an anonymous struct type copies and parses", async () => {
	await runAnonValueCases(
		"CaseConvToAnonStruct",
		"struct { A [2]int } {[1 2]}\n{[3 4]} {[9 2]}\n",
	);
});

test("alias of an anonymous struct has fields and zero value", async () => {
	await runAnonValueCases("CaseAliasAnonFields", "1\n0\n[0 5] [2 5]\n");
});

test("anonymous struct copies are field-wise for embedded, defined-array and type-parameter arrays", async () => {
	await runAnonValueCases("CaseAnonFieldwiseCopies", "0 7\n0\n5 0\n0\n2\n");
});

test("generic copies keep maps shared and copy arrays", async () => {
	await runAnonValueCases("CaseGenericMapsSharedCopyArrays", "9 9 9\n4\n7 7\n");
});

test("assertions and type switches on an anonymous struct alias check the type", async () => {
	await runAnonValueCases(
		"CaseAliasAnonAssertSwitch",
		"false\nother\ntrue\ntrue\n",
	);
});

test("a type-switch binding of an anonymous struct alias is a copy", async () => {
	await runAnonValueCases("CaseAliasAnonSwitchBindCopy", "5 0\n");
});

section("Whole-value stores in closures");

const closureCases = [];
let runClosureSuite = null;
const closureCase = (name, body, want) => {
	const fn = `CaseClosure${closureCases.length}`;
	closureCases.push(`func ${fn}() {\n${body}\n}`);
	test(name, async () => {
		if (!runClosureSuite) {
			runClosureSuite = lazyAllTargetsSuite(`package main

import "fmt"

type S struct{ N int }

${closureCases.join("\n\n")}

func main() {}
`);
		}
		await runClosureSuite(fn, want);
	});
};

closureCase(
	"a struct reassigned in a closure stays visible through its pointer",
	`	s := S{1}
	ps := &s
	f := func() { s = S{2} }
	f()
	fmt.Println(*ps, ps == &s)`,
	"{2} true\n",
);

closureCase(
	"a nested-block shadow in a closure does not detach the outer pointer",
	`	s := S{1}
	ps := &s
	f := func() {
		if true {
			s := S{9}
			_ = s
		}
		s = S{2}
	}
	f()
	fmt.Println(*ps, ps == &s)`,
	"{2} true\n",
);

closureCase(
	"a nested-block array shadow in a closure keeps the outer slice view",
	`	arr := [2]int{1, 2}
	sl := arr[:]
	f := func() {
		if true {
			arr := [2]int{9, 9}
			_ = arr
		}
		arr = [2]int{3, 4}
	}
	f()
	fmt.Println(sl)`,
	"[3 4]\n",
);

closureCase(
	"an array reassigned in a closure keeps its identity",
	`	arr := [2]int{1, 2}
	pa := &arr
	f := func() { arr = [2]int{3, 4} }
	f()
	fmt.Println(*pa, pa == &arr)`,
	"[3 4] true\n",
);

closureCase(
	"a multi-assignment in a closure stores through the pointer",
	`	s := S{1}
	ps := &s
	j := 0
	f := func() { s, j = S{2}, 1 }
	f()
	fmt.Println(*ps, j)`,
	"{2} 1\n",
);

closureCase(
	"copying another struct in a closure keeps the pointer identity",
	`	s := S{1}
	ps := &s
	t := S{5}
	f := func() { s = t; s.N = 5 }
	f()
	fmt.Println(*ps, ps == &s)`,
	"{5} true\n",
);

closureCase(
	"assigning a dereferenced pointer in a closure keeps the pointer identity",
	`	s := S{1}
	ps := &s
	f := func() { s = *ps; s.N = 5 }
	f()
	fmt.Println(*ps, ps == &s)`,
	"{5} true\n",
);

closureCase(
	"a pointer returned from another closure sees the store",
	`	s := S{1}
	get := func() *S { return &s }
	set := func() { s = S{2} }
	p := get()
	set()
	fmt.Println(p == &s, *p == s)`,
	"true true\n",
);

closureCase(
	"the address is taken after the closure is created",
	`	s := S{1}
	f := func() { s = S{2} }
	ps := &s
	f()
	fmt.Println(*ps)`,
	"{2}\n",
);

closureCase(
	"a closure in a range body stores through the pointer",
	`	s := S{1}
	ps := &s
	for i := 3; i < 4; i++ {
		func() { s = S{i} }()
	}
	fmt.Println(*ps)`,
	"{3}\n",
);

closureCase(
	"a closure that declares its own struct does not touch the outer one",
	`	s := S{1}
	ps := &s
	f := func() {
		s := S{9}
		s = S{8}
		fmt.Println(s)
	}
	f()
	fmt.Println(*ps)`,
	"{8}\n{1}\n",
);

test("an interface compares equal to a struct or array value on the JS targets (O8.1, O8.2)", async () => {
	await assertJsTargetsOutput(
		`package main


type I interface{}
type P struct{ X int }
type Q struct{ X int }

func main() {
	var i I = P{1}
	println(i == P{1}, P{1} == i, i != P{1}, i != P{2})
	var a any = [2]int{1, 2}
	println(a == [2]int{1, 2}, a != [2]int{1, 3})
	var b any = P{1}
	var a1 any = &P{1}
	var a2 any = Q{1}
	println(b == P{1}, P{1} == b, P{1} == a1, P{1} == a2)
	p := &P{1}
	var ip any = p
	println(ip == p, p == ip)
	switch b {
	case P{2}:
		println("two")
	case P{1}:
		println("one")
	}
}
`,
		"true true false true\ntrue true\ntrue true false false\ntrue true\none\n",
	);
});

test("a struct switch tag compares against interface cases by dynamic type on the JS targets", async () => {
	await assertJsTargetsOutput(
		`package main


type P struct{ X int }
type Q struct{ X int }

func main() {
	var a1 any = &P{1}
	var a2 any = Q{1}
	var a3 any = P{1}
	switch (P{1}) {
	case a1:
		println("a1")
	case a2:
		println("a2")
	default:
		println("none")
	}
	switch (P{1}) {
	case a3:
		println("a3")
	default:
		println("none")
	}
}
`,
		"none\na3\n",
	);
});

section("Whole-value stores");

// Each body runs in its own exported function; `S` is `struct{ N int }`.
const storeDecls = new Set();
const storeCases = [];
let runStoreSuite = null;
const storeCase = (name, decls, body, want) => {
	if (decls) storeDecls.add(decls);
	const fn = `CaseStore${storeCases.length}`;
	storeCases.push(`func ${fn}() {\n${body}\n}`);
	test(name, async () => {
		if (!runStoreSuite) {
			runStoreSuite = lazyAllTargetsSuite(`package main

import "fmt"

type S struct{ N int }

${[...storeDecls].join("\n\n")}

${storeCases.join("\n\n")}

func main() {}
`);
		}
		await runStoreSuite(fn, want);
	});
};

storeCase(
	"a comma-ok map read into an address-taken struct updates it in place",
	"",
	`	s := S{1}
	ps := &s
	m := map[string]S{"k": {5}}
	var ok bool
	s, ok = m["k"]
	fmt.Println(*ps, ps == &s, ok)`,
	"{5} true true\n",
);

storeCase(
	"a comma-ok type assertion into an address-taken struct updates it in place",
	"",
	`	s := S{1}
	ps := &s
	var i any = S{6}
	var ok bool
	s, ok = i.(S)
	fmt.Println(*ps, ps == &s, ok)`,
	"{6} true true\n",
);

storeCase(
	"a comma-ok map read into a sliced array updates the slice view",
	"",
	`	var arr [2]int
	sl := arr[:]
	m := map[string][2]int{"k": {7, 8}}
	var ok bool
	arr, ok = m["k"]
	fmt.Println(sl, ok)`,
	"[7 8] true\n",
);

storeCase(
	"a comma-ok type assertion into a sliced array updates the slice view",
	"",
	`	var arr [2]int
	sl := arr[:]
	var i any = [2]int{3, 4}
	var ok bool
	arr, ok = i.([2]int)
	fmt.Println(sl, ok)`,
	"[3 4] true\n",
);

storeCase(
	"a missed comma-ok map read zeroes an address-taken struct in place",
	"",
	`	s := S{1}
	ps := &s
	m := map[string]S{}
	var ok bool
	s, ok = m["k"]
	fmt.Println(*ps, ps == &s, ok)`,
	"{0} true false\n",
);

storeCase(
	"a comma-ok result into an address-taken bool updates it in place",
	"",
	`	var ok bool
	pok := &ok
	m := map[string]int{"k": 1}
	_, ok = m["k"]
	fmt.Println(*pok)`,
	"true\n",
);

storeCase(
	"a comma-ok map read through *p stores into the pointee",
	"",
	`	s := S{1}
	p := &s
	m := map[string]S{"k": {5}}
	var ok bool
	*p, ok = m["k"]
	fmt.Println(s, ok)`,
	"{5} true\n",
);

storeCase(
	"a comma-ok type assertion through *p stores into the pointee",
	"",
	`	s := S{1}
	p := &s
	var i any = S{6}
	var ok bool
	*p, ok = i.(S)
	fmt.Println(s, ok)`,
	"{6} true\n",
);

const GENERIC_STORE = `func fromMap[T any](p *T, m map[string]T) bool {
	var ok bool
	*p, ok = m["k"]
	return ok
}

func fromAssert[T any](p *T, a any) bool {
	var ok bool
	*p, ok = a.(T)
	return ok
}`;

storeCase(
	"a generic *T comma-ok map read and assertion store for struct, array and int",
	GENERIC_STORE,
	`	var s S
	var arr [2]int
	var n int
	fmt.Println(fromMap(&s, map[string]S{"k": {5}}), s)
	fmt.Println(fromMap(&arr, map[string][2]int{"k": {5, 6}}), arr)
	fmt.Println(fromMap(&n, map[string]int{"k": 5}), n)
	fmt.Println(fromAssert(&s, S{7}), s)
	fmt.Println(fromAssert(&arr, [2]int{7, 8}), arr)
	fmt.Println(fromAssert(&n, 7), n)
	fmt.Println(fromAssert(&n, "x"), n)`,
	"true {5}\ntrue [5 6]\ntrue 5\ntrue {7}\ntrue [7 8]\ntrue 7\nfalse 0\n",
);

storeCase(
	"a generic *T comma-ok map read stores a copy, not the map's array",
	GENERIC_STORE,
	`	var arr [2]int
	m := map[string][2]int{"k": {5, 6}}
	fromMap(&arr, m)
	arr[0] = 9
	fmt.Println(m["k"], arr)`,
	"[5 6] [9 6]\n",
);

section("Whole-value stores by range");

storeCase(
	"a slice or map range assigns through *p into the pointee",
	"",
	`	s := S{1}
	p := &s
	for _, *p = range []S{{5}} {
	}
	fmt.Println(s)
	for _, *p = range map[int]S{1: {6}} {
	}
	fmt.Println(s)
	var k int
	for k, *p = range map[int]S{2: {7}} {
	}
	fmt.Println(k, s)`,
	"{5}\n{6}\n2 {7}\n",
);

storeCase(
	"a slice or map range into an address-taken struct updates it in place",
	"",
	`	s := S{1}
	ps := &s
	for _, s = range []S{{2}} {
	}
	fmt.Println(*ps, ps == &s)
	s = S{1}
	for _, s = range map[int]S{1: {3}} {
	}
	fmt.Println(*ps, ps == &s)`,
	"{2} true\n{3} true\n",
);

storeCase(
	"a slice or map range into a sliced array updates the slice view",
	"",
	`	var arr [2]int
	sl := arr[:]
	for _, arr = range [][2]int{{7, 8}} {
	}
	fmt.Println(sl)
	for _, arr = range map[int][2]int{1: {5, 6}} {
	}
	fmt.Println(sl)`,
	"[7 8]\n[5 6]\n",
);

storeCase(
	"a range into a generic *T target stores struct, array and int values",
	`func fromSlice[T any](p *T, xs []T) {
	for _, *p = range xs {
	}
}

func rangeFromMap[T any](p *T, m map[string]T) {
	for _, *p = range m {
	}
}`,
	`	var s S
	var arr [2]int
	var n int
	xs := [][2]int{{1, 2}}
	fromSlice(&s, []S{{5}})
	fromSlice(&arr, xs)
	fromSlice(&n, []int{5})
	fmt.Println(s, arr, n)
	rangeFromMap(&s, map[string]S{"a": {6}})
	am := map[string][2]int{"a": {3, 4}}
	rangeFromMap(&arr, am)
	rangeFromMap(&n, map[string]int{"a": 6})
	arr[0] = 9
	fmt.Println(s, arr, n, xs, am)`,
	"{5} [1 2] 5\n{6} [9 4] 6 [[1 2]] map[a:[3 4]]\n",
);

storeCase(
	"a tuple store mixes an address-taken struct and a *p target",
	"",
	`	a, b := S{1}, S{2}
	pa, pb := &a, &b
	q := &b
	a, *q = S{3}, S{4}
	fmt.Println(*pa, pa == &a, *pb, pb == &b)`,
	"{3} true {4} true\n",
);

section("Whole-value stores from calls and through array pointers");

const PAIRS = `func pairS() (S, bool)      { return S{5}, true }
func pairA() ([2]int, bool) { return [2]int{7, 8}, true }`;

storeCase(
	"a multi-value call into an address-taken struct updates it in place",
	PAIRS,
	`	s := S{1}
	ps := &s
	var ok bool
	s, ok = pairS()
	fmt.Println(*ps, ps == &s, ok)`,
	"{5} true true\n",
);

storeCase(
	"a multi-value call into a sliced array updates the slice view",
	PAIRS,
	`	var arr [2]int
	sl := arr[:]
	var ok bool
	arr, ok = pairA()
	fmt.Println(sl, ok)`,
	"[7 8] true\n",
);

storeCase(
	"a multi-value call into an address-taken field and a map element stores both",
	`func pairSI() (S, int) { return S{5}, 3 }`,
	`	type W struct{ In S }
	var w W
	pin := &w.In
	m := map[string]int{}
	w.In, m["a"] = pairSI()
	fmt.Println(*pin, m)`,
	"{5} map[a:3]\n",
);

storeCase(
	"a for post statement storing a multi-value call updates in place",
	PAIRS,
	`	var arr [2]int
	sl := arr[:]
	u := S{1}
	pu := &u
	var ok bool
	for i := 0; i < 1; arr, ok = pairA() {
		i++
	}
	fmt.Println(sl, ok)
	for i := 0; i < 1; u, ok = pairS() {
		i++
	}
	fmt.Println(*pu, pu == &u, ok)`,
	"[7 8] true\n{5} true true\n",
);

storeCase(
	"a multi-value call through *p of an array updates the slice view",
	PAIRS,
	`	arr := [2]int{1, 2}
	sl := arr[:]
	p := &arr
	var ok bool
	*p, ok = pairA()
	fmt.Println(sl, ok)`,
	"[7 8] true\n",
);

storeCase(
	"an assignment through *p of an array updates the slice view",
	"type A [2]int",
	`	arr := [2]int{1, 2}
	sl := arr[:]
	p := &arr
	*p = [2]int{3, 4}
	fmt.Println(sl, arr)
	var na A
	nsl := na[:]
	pn := &na
	*pn = A{1, 1}
	fmt.Println(nsl)
	b := [2]int{5, 6}
	*p = b
	b[0] = 0
	fmt.Println(sl, b)
	*p, *pn = [2]int{2, 2}, A{3, 3}
	fmt.Println(sl, nsl)`,
	"[3 4] [3 4]\n[1 1]\n[5 6] [0 6]\n[2 2] [3 3]\n",
);

storeCase(
	"a comma-ok map read, type assertion and range through *p of an array update the slice view",
	"",
	`	arr := [2]int{1, 2}
	sl := arr[:]
	p := &arr
	m := map[string][2]int{"k": {5, 6}}
	var ok bool
	*p, ok = m["k"]
	fmt.Println(sl, ok)
	var a any = [2]int{7, 8}
	*p, ok = a.([2]int)
	fmt.Println(sl, ok)
	for _, *p = range [][2]int{{9, 10}} {
	}
	fmt.Println(sl)`,
	"[5 6] true\n[7 8] true\n[9 10]\n",
);

storeCase(
	"a store into an array of arrays keeps the slice views of its rows",
	"type StoreT2D struct{ M [2][2]int }",
	`	m := [2][2]int{{1, 2}, {3, 4}}
	sl := m[0][:]
	p := &m
	*p = [2][2]int{{5, 6}, {7, 8}}
	fmt.Println(sl, m)
	m = [2][2]int{{9, 10}, {11, 12}}
	fmt.Println(sl, *p)
	var t StoreT2D
	ts := t.M[1][:]
	pt := &t
	t = StoreT2D{M: [2][2]int{{5, 6}, {7, 8}}}
	fmt.Println(ts, *pt)`,
	"[5 6] [[5 6] [7 8]]\n[9 10] [[9 10] [11 12]]\n[7 8] {[[5 6] [7 8]]}\n",
);

section("Conversions share or copy like Go");

const runConvAndGenStoreCases = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"gofront/simd"
)

type ConvT struct{ X, Y int }
type ConvG[V any] struct {
	X V
	Y int
}
type ConvU struct{ X, Y int }
type ConvArrT struct{ A [2]int }

func CaseStructSelfConv() {
	src := ConvT{1, 2}
	dst := ConvT(src)
	dst.X = 2
	println(src.X, dst.X)
	gs := ConvG[int]{1, 2}
	gdst := ConvG[int](gs)
	gdst.X = 2
	println(gs.X, gdst.X)
}

func CaseStructDistinctConv() {
	src := ConvT{1, 2}
	u := ConvU(src)
	u.X = 2
	println(src.X, u.X)
}

func CaseStructSelfConvArrays() {
	src := ConvArrT{[2]int{1, 2}}
	dst := ConvArrT(src)
	dst.A[0] = 9
	fmt.Println(src.A, dst.A)
}

type SliceInts []int
type SliceB []byte

func slConv[S ~[]int](s S) []int { return []int(s) }

func CaseSliceToSliceShare() {
	s := []int{1, 2}
	t := []int(s)
	t[0] = 99
	println(s[0], t[0])

	b := []byte("ab")
	tb := []byte(b)
	tb[0] = 'Z'
	println(string(b), string(tb))

	n := SliceInts{7, 8}
	m := []int(n)
	m[0] = 9
	println(n[0], m[0])

	nb := SliceB("ab")
	xb := []byte(nb)
	xb[0] = 'Z'
	println(string(nb))

	g := SliceInts{1, 2}
	gc := slConv(g)
	gc[1] = 8
	println(g[1])

	r := []rune("hé")
	r2 := []rune(r)
	r2[0] = 'X'
	println(string(r), string(r2))
}

func CaseNamedSliceAndByteString() {
	s := []int{1, 2}
	n := SliceInts(s)
	n[0] = 5
	println(s[0])

	str := "ab"
	b := []byte(str)
	b[0] = 'Z'
	println(str, string(b))

	var ns []int
	println([]int(ns) == nil)
}

type B []byte
type R []rune
type Str string

func convTP[S ~[]byte | ~string](s S) []byte          { return []byte(s) }
func convTPR[S ~[]rune | ~string](s S) []rune         { return []rune(s) }
func strTPR[S ~[]rune | ~string](s S) string          { return string(s) }
func strTPB[S ~[]byte | ~string](s S) string          { return string(s) }
func convTPU[S interface{ []uint8 | B }](s S) []byte  { return []byte(s) }
func convTPN[S B | ~string](s S) []byte               { return []byte(s) }
func convTPNB[S B | []byte](s S) B                    { return B(s) }
func convTPStr[S ~string](s S) []byte                 { return []byte(s) }
func convTPStrR[S ~string](s S) []rune                { return []rune(s) }
func toTPStr[S ~[]byte | ~string](s S) Str            { return Str(s) }
func strMixTP[S ~[]byte | ~[]rune | ~string](s S) string { return string(s) }
func strMixITP[S ~int32 | ~int64 | ~string](s S) string  { return string(s) }
func runesOfTP[S ~[]rune | ~string](s S) int             { return len([]rune(s)) }

func CaseTypeParamSliceStringConv() {
	b := []byte("ab")
	tb := convTP(b)
	tb[0] = 'Z'
	sb := convTP("ab")
	sb[0] = 'Z'
	println(string(b), string(tb))
	println(string(sb), len(sb))
	var nb []byte
	println(convTP(nb) == nil, len(convTP("")))

	r := []rune("hé")
	tr := convTPR(r)
	tr[0] = 'X'
	sr := convTPR("hé")
	sr[0] = 'Y'
	println(string(r), string(tr), string(sr), len(sr))
	println(strTPR(r), strTPR("ok"), strTPB(b), strTPB("ok2"))

	u := []uint8("cd")
	tu := convTPU(u)
	tu[0] = 'Q'
	println(string(u))

	nbv := B("ef")
	tn := convTPN(nbv)
	tn[0] = 'W'
	println(string(nbv), string(convTPN("gh")))

	x := []byte("ij")
	y := convTPNB(x)
	y[0] = 'V'
	println(string(x))

	println(string(convTPStr(Str("kl"))), string(convTPStrR("mn")))
	println(toTPStr(b), toTPStr("op"))

	var nr []rune
	var nb2 []byte
	println(string(nr) == "", strMixTP(nr) == "", strMixTP(nb2) == "", strTPR(nr) == "")
	println(strMixTP([]rune("xé")), strMixTP([]byte("y")), strMixTP("z"))
	println(strMixITP(int32(65)), strMixITP(int64(66)), strMixITP("w"))
	println(runesOfTP("hé"), runesOfTP([]rune("abc")))
}

func toArrTP[S ~[]int](s S) [2]int { return [2]int(s) }

func CaseArrFromSliceTypeParam() {
	s := []int{1, 2, 3}
	a := toArrTP(s)
	a[0] = 9
	fmt.Println(s, a)
}

type StoreG[E any] struct{ M [2]E }
type StoreN[E any] struct {
	A  [2][2]E
	In StoreG[E]
}

func genSet[V any](p *V, v V)    { *p = v }
func zeroArr[E any]() [2]E        { var a [2]E; return a }
func mkArr[E any](x, y E) [2]E    { return [2]E{x, y} }
func mkG[E any](x, y E) StoreG[E] { return StoreG[E]{M: [2]E{x, y}} }

func probeG[E any](x, y E) {
	var g StoreG[E]
	sg := g.M[:]
	genSet(&g, StoreG[E]{M: [2]E{x, y}})
	fmt.Println(sg)
}

func CaseGenericStoreInGenericStruct() {
	var gb StoreG[byte]
	sb := gb.M[:]
	genSet(&gb, StoreG[byte]{M: [2]byte{10, 20}})
	var gi StoreG[int]
	si := gi.M[:]
	genSet(&gi, StoreG[int]{M: [2]int{1, 2}})
	var gf StoreG[float64]
	sf := gf.M[:]
	genSet(&gf, StoreG[float64]{M: [2]float64{1.5, 2.5}})
	var gu StoreG[uint16]
	su := gu.M[:]
	genSet(&gu, StoreG[uint16]{M: [2]uint16{300, 400}})
	var g8 StoreG[int8]
	s8 := g8.M[:]
	genSet(&g8, StoreG[int8]{M: [2]int8{-1, 5}})
	var gbo StoreG[bool]
	sbo := gbo.M[:]
	genSet(&gbo, StoreG[bool]{M: [2]bool{true, false}})
	var gs StoreG[string]
	ss := gs.M[:]
	genSet(&gs, StoreG[string]{M: [2]string{"a", "b"}})
	var ga StoreG[[2]byte]
	sa := ga.M[1][:]
	genSet(&ga, StoreG[[2]byte]{M: [2][2]byte{{1, 2}, {3, 4}}})
	fmt.Println(sb, si, sf, su, s8, sbo, ss, sa)

	var n StoreN[byte]
	na := n.A[1][:]
	ni := n.In.M[:]
	genSet(&n, StoreN[byte]{A: [2][2]byte{{1, 2}, {3, 4}}, In: StoreG[byte]{M: [2]byte{5, 6}}})
	fmt.Println(na, ni)

	var b [2]byte
	bs := b[:]
	genSet(&b, mkArr[byte](3, 4))
	z := zeroArr[byte]()
	zs := z[:]
	genSet(&z, [2]byte{7, 8})
	var g2 StoreG[byte]
	g2s := g2.M[:]
	genSet(&g2, mkG[byte](9, 10))
	z16 := zeroArr[uint16]()
	z16s := z16[:]
	genSet(&z16, [2]uint16{11, 12})
	zf := zeroArr[float32]()
	zfs := zf[:]
	genSet(&zf, [2]float32{1.25, 2})
	fmt.Println(bs, zs, g2s, z16s, zfs)
	var gi64 StoreG[int64]
	si64 := gi64.M[:]
	genSet(&gi64, StoreG[int64]{M: [2]int64{1 << 40, -3}})
	fmt.Println(si64)

	probeG[byte](1, 2)
	probeG[int8](-3, 4)
	probeG[string]("x", "y")
	var g3 StoreG[byte]
	g3s := g3.M[:]
	g3 = StoreG[byte]{M: [2]byte{13, 14}}
	pg := &g3
	fmt.Println(g3s)
	*pg = StoreG[byte]{M: [2]byte{15, 16}}
	fmt.Println(g3s)
	g3.M = [2]byte{17, 18}
	fmt.Println(g3s)
}

func toBTP[S ~[]byte | ~string](s S) B    { return B(s) }
func toRTP[S ~[]rune | ~string](s S) R    { return R(s) }
func strBTP[S ~string](s S) B             { return B(s) }
func strRTP[S ~string](s S) R             { return R(s) }
func bytesBTP[S ~[]byte](s S) B           { return B(s) }
func runesRTP[S ~[]rune](s S) R           { return R(s) }
func toBUTP[S ~[]uint8 | ~string](s S) B  { return B(s) }

func CaseNamedSliceFromStringTypeParam() {
	b := toBTP("pq")
	b[0] = 'P'
	src := []byte("xy")
	b2 := toBTP(src)
	b2[0] = 'X'
	b3 := toBTP(Str("ab"))
	b3[1] = 'B'
	var nb []byte
	fmt.Println(string(b), string(src), string(b3), toBTP(nb) == nil, len(toBTP("")))
	r := toRTP("hé")
	r[0] = 'H'
	rs := []rune("ok")
	r2 := toRTP(rs)
	r2[0] = 'O'
	fmt.Println(string(r), string(rs), len(r))
	c := strBTP(Str("mn"))
	c[0] = 'M'
	d := strRTP("ü!")
	d[1] = '?'
	fmt.Println(string(c), string(d), len(d))
	e := bytesBTP(src)
	e[1] = 'Y'
	f := runesRTP(rs)
	f[1] = 'K'
	fmt.Println(string(src), string(rs))
	g := toBUTP("uv")
	g[0] = 'U'
	fmt.Println(string(g))
	fmt.Printf("%T %T\\n", b, r)
}

type CopyArrT struct{ M [2]int }
type CopyArrP struct{ X *int }
type CopyArrA2 [2]int

func toArrMixC[S ~[]int | ~[2]int](s S) [2]int       { return [2]int(s) }
func toArrC[S ~[]CopyArrT](s S) [2]CopyArrT          { return [2]CopyArrT(s) }
func toArrTMixC[S ~[]CopyArrT | ~[2]CopyArrT](s S) [2]CopyArrT { return [2]CopyArrT(s) }
func toNestedC[S ~[][2]int](s S) [2][2]int          { return [2][2]int(s) }
func toElemC[E any](s []E) [2]E                      { return [2]E(s) }
func toNamedC[S ~[]int | ~[2]int](s S) CopyArrA2     { return CopyArrA2(s) }
func toBytesC[S ~[]byte | ~[2]byte](s S) [2]byte     { return [2]byte(s) }

func CaseArrFromSliceCopiesElems() {
	s := []int{1, 2, 3}
	a := toArrMixC(s)
	a[0] = 99
	fmt.Println(s, a)
	arr := [2]int{4, 5}
	a2 := toArrMixC(arr)
	a2[0] = 98
	fmt.Println(arr, a2)
	n := toNamedC(s[1:])
	n[0] = 97
	fmt.Println(s, n)
	bs := []byte{1, 2, 3}
	b := toBytesC(bs)
	b[0] = 9
	ba := [2]byte{7, 8}
	b2 := toBytesC(ba)
	b2[1] = 0
	fmt.Println(bs, b, ba, b2)

	ts := []CopyArrT{{M: [2]int{1, 2}}, {M: [2]int{3, 4}}}
	ta := toArrC(ts)
	ta[0].M[0] = 99
	fmt.Println(ts[0].M, ta[0].M)
	tm := toArrTMixC(ts)
	tm[1].M[1] = 88
	tarr := [2]CopyArrT{{M: [2]int{5, 6}}, {}}
	tm2 := toArrTMixC(tarr)
	tm2[0].M[0] = 77
	fmt.Println(ts[1].M, tm[1].M, tarr[0].M, tm2[0].M)

	ca := [2]CopyArrT(ts)
	ca[0].M[1] = 66
	fmt.Println(ts[0].M, ca[0].M)
	ns := [][2]int{{1, 2}, {3, 4}}
	cn := [2][2]int(ns)
	cn[1][0] = 55
	gn := toNestedC(ns)
	gn[0][0] = 44
	fmt.Println(ns, cn, gn)
	ge := toElemC(ts)
	ge[1].M[0] = 33
	gi := toElemC([]int{6, 7})
	fmt.Println(ts[1].M, ge[1].M, gi)
	x := 1
	ps := []CopyArrP{{&x}, {&x}}
	pa := [2]CopyArrP(ps)
	*pa[0].X = 5
	fmt.Println(x, pa[0].X == ps[0].X)
	sub := ts[1:]
	one := [1]CopyArrT(sub)
	one[0].M[0] = 11
	fmt.Println(ts[1].M, one[0].M)
	anon := []struct{ M [1]int }{{M: [1]int{1}}}
	aa := [1]struct{ M [1]int }(anon)
	aa[0].M[0] = 2
	fmt.Println(anon[0].M, aa[0].M)
}

func tryShortConv(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func CaseShortSliceConvPanic() {
	tryShortConv(func() { fmt.Println([2]int([]int{1})) })
	tryShortConv(func() { fmt.Println(toArrMixC([]int{7})) })
	tryShortConv(func() { var nb []byte; fmt.Println([0]byte(nb), [2]byte([]byte("ab"))) })
}

type SimdS struct {
	V simd.F32x4
	M simd.Mask32x4
}
type SimdG[E any] struct {
	M [2]E
	X E
}
type SimdOuter struct {
	In SimdS
	A  [2][2]simd.F32x4
}

func simdSwap[V any](a, b *V) { *a, *b = *b, *a }
func simdId[V any](v V) V     { return v }

func CaseSimdGenericStore() {
	v1 := simd.F32x4{1, 2, 3, 4}
	v2 := simd.F32x4{5, 6, 7, 8}
	m1 := v1.Equal(simd.F32x4{1, 0, 3, 0})
	m2 := m1.Not()

	var dv simd.F32x4
	genSet(&dv, v1)
	var dm simd.Mask32x4
	genSet(&dm, m1)
	fmt.Println(dv, dm)

	var s SimdS
	genSet(&s, SimdS{V: v1, M: m1})
	var anon struct {
		V simd.F32x4
		M simd.Mask32x4
	}
	genSet(&anon, struct {
		V simd.F32x4
		M simd.Mask32x4
	}{V: v2, M: m2})
	fmt.Println(s.V, s.M, anon.V, anon.M)

	var gf SimdG[simd.F32x4]
	sf := gf.M[:]
	genSet(&gf, SimdG[simd.F32x4]{M: [2]simd.F32x4{v1, v2}, X: v2})
	var gm SimdG[simd.Mask32x4]
	sm := gm.M[:]
	genSet(&gm, SimdG[simd.Mask32x4]{M: [2]simd.Mask32x4{m1, m2}, X: m2})
	fmt.Println(gf.M[0], sf[1], gf.X, gm.M[0], sm[1], gm.X)

	var af [2]simd.F32x4
	saf := af[:]
	genSet(&af, [2]simd.F32x4{v1, v2})
	var am [2]simd.Mask32x4
	sam := am[:]
	genSet(&am, [2]simd.Mask32x4{m1, m2})
	fmt.Println(saf[0], saf[1], sam[0], sam[1])

	var out SimdOuter
	row := out.A[1][:]
	genSet(&out, SimdOuter{In: SimdS{V: v1, M: m1}, A: [2][2]simd.F32x4{{v1, v2}, {v2, v1}}})
	fmt.Println(out.In.V, out.In.M, row[0], row[1])

	a, b := v1, v2
	simdSwap(&a, &b)
	ma, mb := m1, m2
	simdSwap(&ma, &mb)
	fmt.Println(a, b, ma, mb, simdId(v1), simdId(m1), simdId(s).V, simdId(gf).M[0])
}

type SC struct {
	C128 complex128
	C64  complex64
}
type GC[E any] struct {
	M [2]E
}

func getComplex[V any](p *V) V { return *p }

func CaseComplexGenericStore() {
	var c complex128
	genSet(&c, complex(1, 2))
	var c64 complex64
	genSet(&c64, complex(float32(3), float32(4)))
	fmt.Println(c, c64, getComplex(&c), getComplex(&c64))

	s := SC{C128: complex(1, 2), C64: complex(float32(5), float32(6))}
	prev128, prev64 := s.C128, s.C64
	genSet(&s, SC{C128: complex(7, 8), C64: complex(float32(9), float32(10))})
	fmt.Println(prev128, prev64, s.C128, s.C64)

	var gc GC[complex128]
	gc.M[0] = complex(1, 1)
	sl := gc.M[:]
	prevElem := gc.M[0]
	genSet(&gc, GC[complex128]{M: [2]complex128{complex(2, 3), complex(4, 5)}})
	fmt.Println(prevElem, sl[0], sl[1])

	var reIm struct {
		re, im float64
	}
	genSet(&reIm, struct {
		re, im float64
	}{re: 11, im: 12})
	fmt.Println(reIm.re, reIm.im)
}

func main() {}
`);

test("a struct self-conversion T(src) copies the value", async () => {
	await runConvAndGenStoreCases("CaseStructSelfConv", "1 2\n1 2\n");
});

test("a conversion to a distinct struct type still copies", async () => {
	await runConvAndGenStoreCases("CaseStructDistinctConv", "1 2\n");
});

test("a struct self-conversion copies array fields", async () => {
	await runConvAndGenStoreCases("CaseStructSelfConvArrays", "[1 2] [9 2]\n");
});

test("slice-to-slice conversions share the backing array", async () => {
	await runConvAndGenStoreCases(
		"CaseSliceToSliceShare",
		"99 99\nZb Zb\n9 9\nZb\n8\nXé Xé\n",
	);
});

test("converting to a named slice shares and []byte(string) copies", async () => {
	await runConvAndGenStoreCases(
		"CaseNamedSliceAndByteString",
		"5\nab Zb\ntrue\n",
	);
});

section("Whole-struct stores through pointers");

const ptrStoreDecls = new Set();
const ptrStoreCases = [];
let runPtrStoreSuite = null;
const ptrStoreCase = (name, decls, body, want) => {
	if (decls) ptrStoreDecls.add(decls);
	const fn = `CasePtrStore${ptrStoreCases.length}`;
	ptrStoreCases.push(`func ${fn}() {\n${body}\n}`);
	test(name, async () => {
		if (!runPtrStoreSuite) {
			runPtrStoreSuite = lazyAllTargetsSuite(`package main

import "fmt"

type T struct{ M [2]int }
type Inner struct{ M [2]int }
type Outer struct{ In Inner }

${[...ptrStoreDecls].join("\n\n")}

${ptrStoreCases.join("\n\n")}

func main() {}
`);
		}
		await runPtrStoreSuite(fn, want);
	});
};

ptrStoreCase(
	"*pt = T{...} keeps slices of array fields live",
	"",
	`	var t T
	s := t.M[:]
	pt := &t
	*pt = T{M: [2]int{1, 2}}
	fmt.Println(s)`,
	"[1 2]\n",
);

ptrStoreCase(
	"*po = Outer{...} keeps slices of nested array fields live",
	"",
	`	var o Outer
	s := o.In.M[:]
	po := &o
	*po = Outer{In: Inner{M: [2]int{3, 4}}}
	fmt.Println(s)`,
	"[3 4]\n",
);

ptrStoreCase(
	"a generic *p = v keeps slices of array fields live",
	"func set[V any](p *V, v V) { *p = v }",
	`	var t T
	s := t.M[:]
	set(&t, T{M: [2]int{5, 6}})
	fmt.Println(s)`,
	"[5 6]\n",
);

ptrStoreCase(
	"*pt = other keeps slices live and does not alias other",
	"",
	`	var t T
	s := t.M[:]
	other := T{M: [2]int{4, 5}}
	pt := &t
	*pt = other
	other.M[0] = 0
	fmt.Println(s, t.M, other.M)`,
	"[4 5] [4 5] [0 5]\n",
);

ptrStoreCase(
	"*t = T{...} in a pointer-receiver method keeps slices live",
	"func (t *T) reset() { *t = T{M: [2]int{8, 9}} }",
	`	var t T
	s := t.M[:]
	t.reset()
	fmt.Println(s)`,
	"[8 9]\n",
);

ptrStoreCase(
	"*p = T{...} on &arr[0] keeps slices live",
	"",
	`	var arr [2]T
	s := arr[0].M[:]
	p := &arr[0]
	*p = T{M: [2]int{6, 7}}
	fmt.Println(s)`,
	"[6 7]\n",
);

ptrStoreCase(
	"*pt, n = mk() keeps slices live",
	"func mk() (T, int) { return T{M: [2]int{1, 2}}, 3 }",
	`	var t T
	s := t.M[:]
	pt := &t
	var n int
	*pt, n = mk()
	fmt.Println(s, n)`,
	"[1 2] 3\n",
);

ptrStoreCase(
	"*pu, n = T{...}, 6 keeps slices live",
	"",
	`	var u T
	s := u.M[:]
	pu := &u
	var n int
	*pu, n = T{M: [2]int{4, 5}}, 6
	fmt.Println(s, n)`,
	"[4 5] 6\n",
);

ptrStoreCase(
	"a generic multi-value *p store keeps slices live",
	"func setm[V any](p *V, v V) { var n int; *p, n = v, 1; _ = n }",
	`	var t T
	s := t.M[:]
	setm(&t, T{M: [2]int{9, 8}})
	fmt.Println(s)`,
	"[9 8]\n",
);

ptrStoreCase(
	"direct stores without a pointer keep slices live",
	"",
	`	var t T
	s := t.M[:]
	t = T{M: [2]int{1, 2}}
	fmt.Println(s)
	var w Outer
	ws := w.In.M[:]
	w.In = Inner{M: [2]int{3, 4}}
	fmt.Println(ws)
	var a [2]int
	as := a[:]
	a = [2]int{5, 6}
	fmt.Println(as)`,
	"[1 2]\n[3 4]\n[5 6]\n",
);

test("a whole-value store evaluates the target's operands before the right-hand side", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct {
	M [2]int
	X int
}
type S struct{ X int }

func (t *T) reset(v func() T) { *t = v() }

func ptrOf[V any](log *string, p *V) *V { *log += "L"; return p }
func setg[V any](log *string, p *V, v func() V) { *ptrOf(log, p) = v() }
func setgm[V any](log *string, p *V, v func() V) { *ptrOf(log, p), _ = v(), 1 }

func main() {
	order := ""
	var t T
	var s S
	var a [2]int
	var xs [2][2]int
	var ts [2]T
	px, pts := &xs[0], &ts[0]
	_, _ = px, pts
	getP := func() *T { order += "L"; return &t }
	getV := func() T { order += "R"; return T{M: [2]int{1, 2}, X: 3} }
	getSP := func() *S { order += "L"; return &s }
	getSV := func() S { order += "R"; return S{4} }
	getAP := func() *[2]int { order += "L"; return &a }
	getAV := func() [2]int { order += "R"; return [2]int{5, 6} }
	idx := func() int { order += "L"; return 1 }
	show := func(what string) { fmt.Println(what, order); order = "" }

	*getP() = getV()
	show("struct")
	*getP(), _ = getV(), 1
	show("multi")
	*getSP() = getSV()
	show("flat")
	*getAP() = getAV()
	show("array")
	*getAP(), _ = getAV(), 1
	show("array multi")
	xs[idx()] = getAV()
	show("element")
	ts[idx()] = getV()
	show("struct element")
	setg(&order, &t, getV)
	show("generic")
	setgm(&order, &t, getV)
	show("generic multi")
	setg(&order, &a, getAV)
	show("generic array")
	(&t).reset(getV)
	fmt.Println(t.M, t.X, s.X, a, xs[1], ts[1].M)
}
`,
		"struct LR\nmulti LR\nflat LR\narray LR\narray multi LR\nelement LR\nstruct element LR\ngeneric LR\ngeneric multi LR\ngeneric array LR\n[1 2] 3 4 [5 6] [5 6] [1 2]\n",
	);
});

// The Go spec leaves open whether `pt` is read before or after a call on the
// right-hand side (gc happens to read it after).  GoFront reads the pointer
// first on every target, as it does for a struct without array fields.
test("*pt = f() reads the pointer before f reassigns it, on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct {
	M [2]int
	X int
}

func main() {
	t1 := T{M: [2]int{1, 2}, X: 1}
	t2 := T{M: [2]int{3, 4}, X: 2}
	pt := &t1
	*pt = func() T { pt = &t2; return T{M: [2]int{9, 9}, X: 9} }()
	fmt.Println(t1.M, t1.X, t2.M, t2.X)
	t1 = T{M: [2]int{1, 2}, X: 1}
	t2 = T{M: [2]int{3, 4}, X: 2}
	pt = &t1
	var n int
	*pt, n = func() (T, int) { pt = &t2; return T{M: [2]int{9, 9}, X: 9}, 5 }()
	fmt.Println(t1.M, t1.X, t2.M, t2.X, n)
}
`,
		"[9 9] 9 [3 4] 2\n[9 9] 9 [3 4] 2 5\n",
	);
});

test("a generic *p store into an array pointee keeps slices of it live", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ M [2]int }
type Arr [2]int

func set[V any](p *V, v V) { *p = v }

func setOk[V any](p *V, m map[string]V) bool {
	var ok bool
	*p, ok = m["k"]
	return ok
}

func setAssert[V any](p *V, a any) {
	*p, _ = a.(V)
}

func setRange[V any](p *V, xs []V) {
	for _, *p = range xs {
	}
}

func setMulti[V any](p *V, v V) int {
	var n int
	*p, n = v, 1
	return n
}

func main() {
	var a [2]int
	s := a[:]
	set(&a, [2]int{5, 6})
	fmt.Println(s)

	var b [2]byte
	bs := b[:]
	set(&b, [2]byte{3, 4})
	fmt.Println(bs)

	var na Arr
	ns := na[:]
	set(&na, Arr{7, 8})
	fmt.Println(ns)

	var f [2]float64
	fs := f[:]
	set(&f, [2]float64{1.5, 2.5})
	fmt.Println(fs)

	var ta [2]T
	inner := ta[1].M[:]
	set(&ta, [2]T{{M: [2]int{1, 1}}, {M: [2]int{2, 2}}})
	fmt.Println(inner)

	var aa [2][2]int
	in2 := aa[1][:]
	set(&aa, [2][2]int{{1, 2}, {3, 4}})
	fmt.Println(in2)

	var t T
	tm := t.M[:]
	set(&t.M, [2]int{4, 4})
	fmt.Println(tm)

	src := [2]int{1, 2}
	var dst [2]int
	ds := dst[:]
	set(&dst, src)
	src[0] = 9
	fmt.Println(ds, dst)

	var c [2]int
	cs := c[:]
	ok := setOk(&c, map[string][2]int{"k": {1, 9}})
	fmt.Println(cs, ok)

	var d [2]int
	dss := d[:]
	setAssert(&d, [2]int{2, 8})
	fmt.Println(dss)

	var e [2]int
	es := e[:]
	setRange(&e, [][2]int{{1, 1}, {3, 7}})
	fmt.Println(es)

	var g [2]int
	gs := g[:]
	n := setMulti(&g, [2]int{6, 5})
	fmt.Println(gs, n)

	x := 1
	set(&x, 5)
	var sl []int
	set(&sl, []int{1})
	fmt.Println(x, sl)
}
`,
		"[5 6]\n[3 4]\n[7 8]\n[1.5 2.5]\n[2 2]\n[3 4]\n[4 4]\n[1 2] [1 2]\n[1 9] true\n[2 8]\n[3 7]\n[6 5] 1\n5 [1]\n",
	);
});

test("conversions from a slice-or-string type parameter follow the type argument", async () => {
	await runConvAndGenStoreCases(
		"CaseTypeParamSliceStringConv",
		"Zb Zb\nZb 2\ntrue 0\nXé Xé Yé 2\nXé ok Zb ok2\nQd\nWf gh\nVj\nkl mn\nZb op\ntrue true true true\nxé y z\nA B w\n2 3\n",
	);
});

test("an array conversion from a slice type parameter copies the elements", async () => {
	await runConvAndGenStoreCases("CaseArrFromSliceTypeParam", "[1 2 3] [9 2]\n");
});

test("a generic *p store into a generic struct copies its array fields into the existing storage", async () => {
	await runConvAndGenStoreCases(
		"CaseGenericStoreInGenericStruct",
		"[10 20] [1 2] [1.5 2.5] [300 400] [-1 5] [true false] [a b] [3 4]\n[3 4] [5 6]\n[3 4] [7 8] [9 10] [11 12] [1.25 2]\n[1099511627776 -3]\n[1 2]\n[-3 4]\n[x y]\n[13 14]\n[15 16]\n[17 18]\n",
	);
});

test("a named slice conversion from a string type parameter builds a new slice", async () => {
	await runConvAndGenStoreCases(
		"CaseNamedSliceFromStringTypeParam",
		"Pq Xy aB true 0\nHé Ok 2\nMn ü? 2\nXY OK\nUv\nmain.B main.R\n",
	);
});

test("an array conversion from a slice copies struct and array elements", async () => {
	await runConvAndGenStoreCases(
		"CaseArrFromSliceCopiesElems",
		"[1 2 3] [99 2]\n[4 5] [98 5]\n[1 2 3] [97 3]\n[1 2 3] [9 2] [7 8] [7 0]\n[1 2] [99 2]\n[3 4] [3 88] [5 6] [77 6]\n[1 2] [1 66]\n[[1 2] [3 4]] [[1 2] [55 4]] [[44 2] [3 4]]\n[3 4] [33 4] [6 7]\n5 true\n[3 4] [11 4]\n[1] [2]\n",
	);
});

test("an array conversion from a short slice panics and a nil slice converts to [0]T", async () => {
	await runConvAndGenStoreCases(
		"CaseShortSliceConvPanic",
		"runtime error: cannot convert slice with length 1 to array or pointer to array with length 2\nruntime error: cannot convert slice with length 1 to array or pointer to array with length 2\n[] [97 98]\n<nil>\n",
	);
});

test("a generic *p store handles SIMD vectors and masks directly, in structs, and in arrays", async () => {
	await runConvAndGenStoreCases(
		"CaseSimdGenericStore",
		"[1 2 3 4] [true false true false]\n[1 2 3 4] [true false true false] [5 6 7 8] [false true false true]\n[1 2 3 4] [5 6 7 8] [5 6 7 8] [true false true false] [false true false true] [false true false true]\n[1 2 3 4] [5 6 7 8] [true false true false] [false true false true]\n[1 2 3 4] [true false true false] [5 6 7 8] [1 2 3 4]\n[5 6 7 8] [1 2 3 4] [false true false true] [true false true false] [1 2 3 4] [true false true false] [1 2 3 4] [1 2 3 4]\n",
	);
});

test("a generic *p store handles complex values without aliasing and keeps anonymous {re, im} structs mutable", async () => {
	await runConvAndGenStoreCases(
		"CaseComplexGenericStore",
		"(1+2i) (3+4i) (1+2i) (3+4i)\n(1+2i) (5+6i) (7+8i) (9+10i)\n(1+1i) (2+3i) (4+5i)\n11 12\n",
	);
});

section("Whole-array stores keep the destination array");

const runArrayNilAndArgsCases = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"slices"
)

type ArrH struct{ M [2]int }
type ArrG[E any] struct{ M [2]E }

func setArrH(h *ArrH, v [2]int)         { h.M = v }
func setArrG[E any](g *ArrG[E], v [2]E) { g.M = v }
func setArrP(p *[2]int, v [2]int)       { *p = v }
func setArrE(s [][2]int, v [2]int)      { s[0] = v }

func CaseWholeArrayFieldElemStores() {
	var h ArrH
	hs := h.M[:]
	setArrH(&h, [2]int{3, 4})
	fmt.Println(hs)

	var g ArrG[int]
	gs := g.M[:]
	setArrG(&g, [2]int{5, 6})
	fmt.Println(gs)

	var a [2]int
	as := a[:]
	setArrP(&a, [2]int{7, 8})
	fmt.Println(as)

	e := [][2]int{{0, 0}, {0, 0}}
	es := e[0][:]
	setArrE(e, [2]int{9, 1})
	fmt.Println(es)

	var b [2]int
	bs := b[:]
	b = [2]int{2, 3}
	fmt.Println(bs)

	m := map[int]*[2]int{1: new([2]int)}
	ms := m[1][:]
	*m[1] = [2]int{4, 4}
	fmt.Println(ms)
}

type IdS struct{ X int }
type IdH struct {
	S IdS
	N struct{ A [2]int }
}

func setIdS(h *IdH, v IdS)      { h.S = v }
func setIdN(h *IdH, a [2]int)   { h.N.A = a }

func CaseWholeStructNestedArrayIdent() {
	var h IdH
	p := &h.S
	setIdS(&h, IdS{5})
	fmt.Println(p.X)
	q := h.N.A[:]
	setIdN(&h, [2]int{1, 2})
	fmt.Println(q)
}

type PairG[E any] struct{ V, W E }

func setGV[E any](g *PairG[E], v E)    { g.V = v }
func setGEl[E any](s []E, v E)         { s[0] = v }
func setGArr[E any](s *[1]E, v E)      { s[0] = v }
func swapGV[E any](g *PairG[E])        { g.V, g.W = g.W, g.V }
func setLocalArr[E any](v E) E {
	var a [1]E
	p := &a[0]
	a[0] = v
	return *p
}

func CaseGenericFieldElemStores() {
	var g PairG[[2]int]
	gv := g.V[:]
	setGV(&g, [2]int{6, 7})
	fmt.Println(gv)

	var h PairG[IdS]
	hp := &h.V
	setGV(&h, IdS{8})
	fmt.Println(hp.X)

	sa := [][2]int{{0, 0}}
	sav := sa[0][:]
	setGEl(sa, [2]int{3, 4})
	fmt.Println(sav)

	ss := []IdS{{}}
	ssp := &ss[0]
	setGEl(ss, IdS{9})
	fmt.Println(ssp.X)

	var arr [1]IdS
	ap := &arr[0]
	setGArr(&arr, IdS{11})
	fmt.Println(ap.X)

	k := &PairG[IdS]{V: IdS{1}, W: IdS{2}}
	kp := &k.V
	swapGV(k)
	fmt.Println(k.V, k.W, kp.X)

	fmt.Println(setLocalArr(IdS{14}))

	ints := []int{1, 2}
	setGEl(ints, 5)
	strs := []string{"a"}
	setGEl(strs, "z")
	ms := []map[int]int{nil}
	setGEl(ms, map[int]int{1: 1})
	var gp PairG[*IdS]
	setGV(&gp, &IdS{3})
	fmt.Println(ints, strs, ms, gp.V.X)
}

type SliceS struct {
	A int
	B [2]int
}

func showSliceS(s SliceS, m []SliceS)    { m[0] = SliceS{A: 9}; fmt.Println(s) }
func showSliceA(a [2]int, m [][2]int)     { m[0] = [2]int{9, 9}; fmt.Println(a) }
func (s SliceS) Show(m []SliceS)          { m[0] = SliceS{A: 9}; fmt.Println(s) }
func keepSliceS(s SliceS) func()          { return func() { fmt.Println(s) } }

func CaseWholeElemSliceLeaveAlone() {
	m := []SliceS{{A: 1}}
	showSliceS(m[0], m)
	a := [][2]int{{1, 1}}
	showSliceA(a[0], a)
	r := []SliceS{{A: 1}}
	r[0].Show(r)
	k := []SliceS{{A: 1}}
	f := keepSliceS(k[0])
	k[0] = SliceS{A: 9}
	f()
	func() {
		d := []SliceS{{A: 1}}
		defer func(s SliceS) { fmt.Println(s) }(d[0])
		d[0] = SliceS{A: 5}
	}()
	x := []SliceS{{A: 1}}
	n := append(x, SliceS{A: 2})
	n[0] = SliceS{A: 7}
	y := []SliceS{{A: 1}}
	old := y
	y = append(y, SliceS{A: 3})
	y[0] = SliceS{A: 8}
	z := make([]SliceS, 2, 2)
	w := append(z, SliceS{})
	w[1] = SliceS{A: 5}
	fmt.Println(x, n, old, y, z)
	src := []SliceS{{A: 1}}
	dst := make([]SliceS, 1)
	copy(dst, src)
	dst[0] = SliceS{A: 2}
	q := []SliceS{{A: 1}, {A: 2}}
	q[0] = q[1]
	q[1] = SliceS{A: 4}
	fmt.Println(src, dst, q)
}

type SliceV [2]int

func (v SliceV) Show(m []SliceV) { m[0] = SliceV{9, 9}; fmt.Println(v) }
func setSlEl[E any](m []E, v E)  { m[0] = v }

func CaseElemPointerHeldCopies() {
	m := []SliceS{{A: 1}}
	mp := &m[0]
	showSliceS(m[0], m)
	m[0] = SliceS{A: 1}
	m[0].Show(m)
	m[0] = SliceS{A: 1}
	g := SliceS.Show
	g(m[0], m)
	fmt.Println(mp.A)
	vs := []SliceV{{1, 1}}
	vv := vs[0][:]
	vs[0].Show(vs)
	fmt.Println(vv)
	x := []SliceS{{A: 1}}
	xp := &x[0]
	n := append(x, SliceS{A: 2})
	n[0] = SliceS{A: 7}
	x[0] = SliceS{A: 3}
	fmt.Println(x, n, xp.A)
	dst := []SliceS{{}}
	dp := &dst[0]
	setSlEl(dst, SliceS{A: 12})
	fmt.Println(dp.A)
	r := []SliceS{{A: 1}, {A: 2}, {A: 3}}
	rp := &r[0]
	slices.Reverse(r)
	fmt.Println(rp.A, r)
	w := []SliceS{{A: 1}, {A: 2}}
	wp := &w[0]
	w[0], w[1] = w[1], w[0]
	fmt.Println(wp.A, w)
}

func nilIdxFi() int    { fmt.Println("fi"); return 1 }
func nilNameTry(name string, f func()) {
	defer func() { fmt.Println(name, recover() != nil) }()
	f()
}

func CaseNilArrPtrRhsFirst() {
	var p *[2]int
	var q *int
	nilNameTry("p0", func() { p[0] = nilIdxFi() })
	nilNameTry("q", func() { *q = nilIdxFi() })
}

type NilStIn struct {
	A   int
	Arr [2]int
}
type NilStS struct {
	A   int
	Arr [2]int
	In  NilStIn
	P   *NilStIn
}
type NilStO struct{ P *NilStS }

func nfi() int    { fmt.Print("f "); return 1 }
func nfa() [2]int { fmt.Print("f "); return [2]int{1, 2} }
func nfs() NilStIn { fmt.Print("f "); return NilStIn{} }

func CaseNilStructPtrRhsFirst() {
	var ps *NilStS
	var pi *NilStIn
	var o NilStO
	sp := []*NilStS{nil}
	s := &NilStS{}
	nilNameTry("ps.A", func() { ps.A = nfi() })
	nilNameTry("ps.Arr", func() { ps.Arr = nfa() })
	nilNameTry("ps.In", func() { ps.In = nfs() })
	nilNameTry("pi.Arr", func() { pi.Arr = nfa() })
	nilNameTry("o.P.Arr", func() { o.P.Arr = nfa() })
	nilNameTry("sp[0].Arr", func() { sp[0].Arr = nfa() })
	nilNameTry("ps.Arr[0]", func() { ps.Arr[0] = nfi() })
	nilNameTry("ps.In.A", func() { ps.In.A = nfi() })
	nilNameTry("ps.In.Arr", func() { ps.In.Arr = nfa() })
	nilNameTry("o.P.Arr[0]", func() { o.P.Arr[0] = nfi() })
	nilNameTry("ps.P.A", func() { ps.P.A = nfi() })
	nilNameTry("s.P.A", func() { s.P.A = nfi() })
	nilNameTry("(*ps).A", func() { (*ps).A = nfi() })
	nilNameTry("(*ps).Arr", func() { (*ps).Arr = nfa() })
	var p *[2]int
	x := 0
	nilNameTry("p[0],x", func() { p[0], x = nfi(), 2 })
	nilNameTry("(*ps).A,x", func() { (*ps).A, x = nfi(), 2 })
	nilNameTry("x,ps.Arr", func() { x, ps.Arr = 2, nfa() })
	t := &NilStS{P: &NilStIn{}}
	t.In.A = nfi()
	t.Arr = nfa()
	t.P.Arr = nfa()
	(*t).In.Arr = nfa()
	fmt.Println(t.A, t.Arr, t.In, *t.P, x)
}

type NilCallIn struct{ Arr [2]int }
type NilCallP struct{ A int }
type NilCallN struct {
	Arr [2]int
	In  NilCallIn
	Sl  []int
	P   *NilCallP
	X   int
	I64 int64
}

func gsnCall() *NilCallN { fmt.Print("g "); return nil }
func gpaCall() *[2]int   { fmt.Print("g "); return nil }
func cfa() [2]int        { fmt.Print("f "); return [2]int{1, 2} }
func cfi() int           { fmt.Print("i "); return 0 }
func cfj() int           { fmt.Print("j "); return 1 }

func CaseNilCallPtrAndIndex() {
	var pa *[2]int
	var ps *NilCallN
	x := 0
	nilNameTry("g.Arr", func() { gsnCall().Arr = cfa() })
	nilNameTry("g.In.Arr", func() { gsnCall().In.Arr = cfa() })
	nilNameTry("(*g).Arr", func() { (*gsnCall()).Arr = cfa() })
	nilNameTry("g.In", func() { gsnCall().In = NilCallIn{Arr: cfa()} })
	nilNameTry("g.Arr[i]", func() { gsnCall().Arr[cfi()] = cfj() })
	nilNameTry("g.In.Arr[i]", func() { gsnCall().In.Arr[cfi()] = cfj() })
	nilNameTry("g.Sl[i]", func() { gsnCall().Sl[cfi()] = cfj() })
	nilNameTry("g.P.A", func() { gsnCall().P.A = cfi() })
	nilNameTry("g.X", func() { gsnCall().X = cfi() })
	nilNameTry("gpa[i]", func() { gpaCall()[cfi()] = cfj() })
	nilNameTry("*gpa", func() { *gpaCall() = cfa() })
	nilNameTry("pa[i]", func() { pa[cfi()] = cfj() })
	nilNameTry("ps.Arr[i]", func() { ps.Arr[cfi()] = cfj() })
	nilNameTry("ps.Sl[i]", func() { ps.Sl[cfi()] = cfj() })
	nilNameTry("ps.In.Arr[i]", func() { ps.In.Arr[cfi()] = 3 })
	nilNameTry("pa[i]+=", func() { pa[cfi()] += cfj() })
	nilNameTry("g.Arr[i]+=", func() { gsnCall().Arr[cfi()] += cfj() })
	nilNameTry("g.X+=", func() { gsnCall().X += cfi() })
	nilNameTry("g.I64-=", func() { gsnCall().I64 -= int64(cfi()) })
	nilNameTry("g.Arr[i],x", func() { gsnCall().Arr[cfi()], x = cfj(), 2 })
	nilNameTry("ps.X,ps.Arr[i]", func() { ps.X, ps.Arr[cfi()] = cfj(), 3 })
	fmt.Println(x)
}

type ArgS struct{ A int }
type ArgO struct {
	F   ArgS
	Arr [2]int
}

func argShowp(s ArgS, pa *[2]ArgS) { pa[0] = ArgS{9}; fmt.Println(s) }
func argF1(s ArgS, p *ArgO)       { p.F = ArgS{9}; fmt.Println(s) }
func argF2(a [2]int, p *ArgO)     { p.Arr = [2]int{9, 9}; fmt.Println(a) }
func (s ArgS) rv(p *ArgO)         { p.F = ArgS{9}; fmt.Println(s) }
func argShow(s ArgS, m []ArgS)    { m[0] = ArgS{9}; fmt.Println(s) }
func argF4(s ArgS, p *ArgS)       { *p = ArgS{5}; fmt.Println(s) }
func argShowq(s ArgS, q []*ArgS)  { *q[0] = ArgS{9}; fmt.Println(s) }
func argKeep(s ArgS) func()       { return func() { fmt.Println("keep", s) } }

func CaseArgSharedStorageCopy() {
	arr := [2]ArgS{{1}, {2}}
	argShowp(arr[0], &arr)
	o := ArgO{F: ArgS{1}, Arr: [2]int{1, 1}}
	argF1(o.F, &o)
	o = ArgO{F: ArgS{1}, Arr: [2]int{1, 1}}
	argF2(o.Arr, &o)
	o = ArgO{F: ArgS{1}}
	o.F.rv(&o)
	arr2 := [2]ArgS{{1}, {2}}
	p := &arr2[1]
	argShow(arr2[0], arr2[:])
	s := ArgS{1}
	argF4(s, &s)
	ps := []*ArgS{{1}}
	argShowq(*ps[0], ps)
	r := &ArgO{F: ArgS{1}}
	k := argKeep(r.F)
	r.F = ArgS{8}
	k()
	ff := func(s ArgS) { r.F = ArgS{11}; fmt.Println("closure", s) }
	ff(r.F)
	pa := &[2]ArgO{}
	ak := argKeep(pa[0].F)
	pa[0] = ArgO{F: ArgS{9}}
	ak()
	fmt.Println(p.A)
}

type RecV [2]int
type RecO2 struct{ *ArgS }
type RecO3 struct{ ArgS }
type RecO5 struct{ RecO2 }

func (s *ArgS) Inc()         { s.A++ }
func (s ArgS) Get() int      { return s.A }
func (s ArgS) Show(p *ArgS)  { *p = ArgS{9}; fmt.Println("Show", s) }
func (v RecV) Sum(p *RecV) int { *p = RecV{9, 9}; return v[0] + v[1] }

func CaseValueRecvPtrEmbedCopy() {
	ptr := &ArgS{1}
	ptr.Show(ptr)
	pv := &RecV{1, 2}
	fmt.Println(pv.Sum(pv))
	o := RecO2{&ArgS{1}}
	o.Show(o.ArgS)
	po := &RecO3{ArgS{1}}
	po.Show(&po.ArgS)
	o5 := &RecO5{RecO2{&ArgS{1}}}
	o5.Inc()
	o5.Show(o5.ArgS)
	xs := []RecO2{{&ArgS{1}}}
	xp := &xs[0]
	xs[0].Inc()
	fmt.Println(xs[0].A, xp.A, xs[0].Get())
}

type PromBase struct {
	F   ArgS
	Arr [2]ArgS
}
type PromW struct{ *PromBase }
type PromW2 struct{ PromW }
type PromW3 struct{ PromW2 }
type PromG[T any] struct{ *PromBase }

func promF(s ArgS, b *PromBase)      { b.F = ArgS{9}; fmt.Println(s) }
func promFa(a [2]ArgS, b *PromBase)  { b.Arr = [2]ArgS{{9}, {9}}; fmt.Println(a) }
func (s ArgS) promRv(b *PromBase)    { b.F = ArgS{9}; fmt.Println(s) }
func promKeep(s ArgS) func()         { return func() { fmt.Println("keep", s) } }

func CasePromotedEmbeddedPtrArgRecv() {
	w := PromW{&PromBase{F: ArgS{1}}}
	promF(w.F, w.PromBase)
	w = PromW{&PromBase{Arr: [2]ArgS{{1}, {2}}}}
	promFa(w.Arr, w.PromBase)
	w = PromW{&PromBase{F: ArgS{1}}}
	w.F.promRv(w.PromBase)
	w2 := PromW2{PromW{&PromBase{F: ArgS{1}}}}
	promF(w2.F, w2.PromBase)
	w3 := PromW3{PromW2{PromW{&PromBase{F: ArgS{1}}}}}
	promF(w3.F, w3.PromBase)
	w3 = PromW3{PromW2{PromW{&PromBase{Arr: [2]ArgS{{1}, {2}}}}}}
	promF(w3.Arr[0], w3.PromBase)
	g := PromG[int]{&PromBase{F: ArgS{1}}}
	promF(g.F, g.PromBase)
	w = PromW{&PromBase{F: ArgS{1}}}
	k := promKeep(w.F)
	w.F = ArgS{5}
	k()
	w = PromW{&PromBase{F: ArgS{1}}}
	mv := w.F.promRv
	mv(w.PromBase)
	w = PromW{&PromBase{F: ArgS{1}}}
	func() {
		defer w.F.promRv(w.PromBase)
		defer promF(w.F, w.PromBase)
		w.F = ArgS{3}
	}()
	ws := []PromW{{&PromBase{F: ArgS{1}}}}
	promF(ws[0].F, ws[0].PromBase)
	m := map[string]PromW{"a": {&PromBase{F: ArgS{1}}}}
	promF(m["a"].F, m["a"].PromBase)
}

type PromV struct{ PromBase }
type PromWV struct{ *PromV }

func promSet(w PromW)          { w.F = ArgS{9}; w.Arr = [2]ArgS{{7}, {7}} }
func promSet2(w PromW2)        { w.F = ArgS{8}; w.Arr[1] = ArgS{6} }
func promSetv(w PromWV)        { w.F = ArgS{4} }
func promSetg(w PromG[int])    { w.F = ArgS{5} }
func promSetpw(w *PromW)       { w.F = ArgS{3} }
func promTuple(w PromW, s ArgS) { w.F, w.Arr = s, [2]ArgS{{5}, {5}} }

func CasePromotedEmbeddedPtrStore() {
	b := &PromBase{F: ArgS{1}, Arr: [2]ArgS{{1}, {2}}}
	p := &b.F
	pa := &b.Arr
	pe := &b.Arr[1]
	promSet(PromW{b})
	fmt.Println(*p, *pa, *pe)
	promSet2(PromW2{PromW{b}})
	fmt.Println(*p, *pa, *pe)
	promSetg(PromG[int]{b})
	fmt.Println(*p)
	promSetpw(&PromW{b})
	fmt.Println(*p)
	promTuple(PromW{b}, ArgS{2})
	fmt.Println(*p, *pa, *pe)
	v := &PromV{PromBase{F: ArgS{1}}}
	pv := &v.F
	promSetv(PromWV{v})
	fmt.Println(*pv)
}

type MapNilIn struct{ A int }
type MapNilN struct {
	A  int
	M  map[int]int
	MS map[int]MapNilIn
	P  *MapNilN
}

func gsnMap() *MapNilN { fmt.Print("g "); return nil }

func CaseMapNilPtrStoreCalls() {
	var ps *MapNilN
	nilNameTry("ps.M[i]=j", func() { ps.M[cfi()] = cfj() })
	nilNameTry("ps.MS[i]=", func() { ps.MS[cfi()] = MapNilIn{cfj()} })
	nilNameTry("g.M[i]=j", func() { gsnMap().M[cfi()] = cfj() })
	nilNameTry("ps.P.M[i]", func() { ps.P.M[cfi()] = cfj() })
	nilNameTry("ps.M[i]+=", func() { ps.M[cfi()] += cfj() })
	nilNameTry("tuple", func() { ps.M[cfi()], ps.A = cfj(), 1 })
	nilNameTry("g tuple", func() { gsnMap().M[cfi()], ps.A = cfj(), 1 })
	n := &MapNilN{M: map[int]int{}}
	n.M, n.M[cfi()] = nil, 1
	fmt.Println(n.M == nil)
}

func main() {}
`);

test("whole-array stores into fields and elements write in place (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseWholeArrayFieldElemStores",
		"[3 4]\n[5 6]\n[7 8]\n[9 1]\n[2 3]\n[4 4]\n",
	);
});

test("whole-struct and nested array stores through a pointer keep identity (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseWholeStructNestedArrayIdent",
		"5\n[1 2]\n",
	);
});

test("generic field and element stores of an array or struct write in place (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseGenericFieldElemStores",
		"[6 7]\n8\n[3 4]\n9\n11\n{2} {1} 2\n{14}\n[5 2] [z] [map[1:1]] 3\n",
	);
});

test("whole-value stores into package-level variables write in place (js and wasm)", async () => {
	// A \`both\` package may not mutate a package-level variable.
	await assertOutput(
		`package main

import "fmt"

type S struct{ X int }
type H struct{ M [2]int }

var ga [2]int
var gh H
var gs S
var gss [2]S

func setGA(v [2]int) { ga = v }
func setGH(v [2]int) { gh.M = v }
func setGS(v S)      { gs = v }
func setGSS(v S)     { gss[1] = v }

func main() {
	gv := ga[:]
	hv := gh.M[:]
	gp := &gs
	sp := &gss[1]
	setGA([2]int{1, 2})
	setGH([2]int{3, 4})
	setGS(S{5})
	setGSS(S{6})
	fmt.Println(gv, hv, gp.X, sp.X)
	ga, gs = [2]int{7, 7}, S{8}
	fmt.Println(gv, gp.X)
}
`,
		"[1 2] [3 4] 5 6\n[7 7] 8\n",
		{ targets: ["js", "wasm"] },
	);
});

test("slice element stores in another package write in place (all targets)", async () => {
	for (const forceTarget of ["js", "both", "wasm"]) {
		const { lines } = await compileHybridProject(
			{
				"pkga/a.go": `package pkga

type S struct{ X int }

func SetEl(s [][2]int, v [2]int) { s[0] = v }
func SetS(s []S, v S)            { s[0] = v }
`,
				"main.go": `package main

import (
	"fmt"

	"./pkga"
)

func main() {
	sl := [][2]int{{0, 0}}
	sv := sl[0][:]
	pkga.SetEl(sl, [2]int{1, 2})
	ss := []pkga.S{{}}
	sp := &ss[0]
	pkga.SetS(ss, pkga.S{X: 3})
	fmt.Println(sv, sp.X)
}
`,
			},
			{ forceTarget },
		);
		assertEqual(lines.join("\n"), "[1 2] 3", forceTarget);
	}
});

test("whole-element slice stores leave arguments, closures and grown slices alone (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseWholeElemSliceLeaveAlone",
		"{1 [0 0]}\n[1 1]\n{1 [0 0]}\n{1 [0 0]}\n{1 [0 0]}\n[{1 [0 0]}] [{7 [0 0]} {2 [0 0]}] [{1 [0 0]}] [{8 [0 0]} {3 [0 0]}] [{0 [0 0]} {0 [0 0]}]\n[{1 [0 0]}] [{2 [0 0]}] [{2 [0 0]} {4 [0 0]}]\n",
	);
});

test("with an element pointer held, element copies stay copies and the pointer sees stores (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseElemPointerHeldCopies",
		"{1 [0 0]}\n{1 [0 0]}\n{1 [0 0]}\n9\n[1 1]\n[9 9]\n[{3 [0 0]}] [{7 [0 0]} {2 [0 0]}] 3\n12\n3 [{3 [0 0]} {2 [0 0]} {1 [0 0]}]\n2 [{2 [0 0]} {1 [0 0]}]\n",
	);
});

test("copy into slice elements writes into them where an element pointer is held (js targets)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func set[E any](m []E, v E) { m[0] = v }

func main() {
	dst := []S{{}, {}}
	dp := &dst[0]
	copy(dst, []S{{A: 11}, {A: 12}})
	fmt.Println(dp.A, dst)
	set(dst, S{A: 13})
	fmt.Println(dp.A)
	ar := [][2]int{{1, 2}, {3, 4}}
	av := ar[1][:]
	copy(ar, ar[1:])
	fmt.Println(av, ar)
	ar[0] = [2]int{5, 6}
	fmt.Println(av, ar)
}
`,
		"11 [{11} {12}]\n13\n[3 4] [[3 4] [3 4]]\n[3 4] [[5 6] [3 4]]\n",
	);
});

test("element pointers taken in one package reach stores in another, and copies stay copies (all targets)", async () => {
	for (const forceTarget of ["js", "both", "wasm"]) {
		const { lines } = await compileHybridProject(
			{
				"pkga/a.go": `package pkga

type S struct{ X int }

func SetS(s []S, v S)   { s[0] = v }
func Show(s S, m []S) S { m[0] = S{X: 9}; return s }
func Grow(s []S) []S    { return append(s, S{X: 5}) }
`,
				"pkgb/b.go": `package pkgb

import "../pkga"

func Run() (int, pkga.S, []pkga.S) {
	ss := []pkga.S{{}}
	sp := &ss[0]
	pkga.SetS(ss, pkga.S{X: 3})
	m := []pkga.S{{X: 1}}
	got := pkga.Show(m[0], m)
	g := []pkga.S{{X: 1}}
	n := pkga.Grow(g)
	n[0] = pkga.S{X: 7}
	return sp.X, got, g
}
`,
				"main.go": `package main

import (
	"fmt"

	"./pkga"
	"./pkgb"
)

func main() {
	fmt.Println(pkgb.Run())
	m := []pkga.S{{X: 1}}
	fmt.Println(pkga.Show(m[0], m))
}
`,
			},
			{ forceTarget },
		);
		assertEqual(lines.join("\n"), "3 {1} [{1}]\n{1}", forceTarget);
	}
});

section("Stores through nil pointers evaluate the right-hand side first");

test("p[0] = f() and *q = f() through nil pointers call f before the panic (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseNilArrPtrRhsFirst",
		"fi\np0 true\nfi\nq true\n",
	);
});

test("field stores through a nil struct pointer call the right-hand side first (both, wasm)", async () => {
	await runValueProgramCases(
		"CaseNilFieldStoreOrder",
		"fi\nA true\nfa\nArr true\nfi\nArr0 true\n",
	);
});

test("stores through nil struct pointers call the right-hand side before the panic (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseNilStructPtrRhsFirst",
		"f ps.A true\nf ps.Arr true\nf ps.In true\nf pi.Arr true\nf o.P.Arr true\nf sp[0].Arr true\nf ps.Arr[0] true\nf ps.In.A true\nf ps.In.Arr true\nf o.P.Arr[0] true\nf ps.P.A true\nf s.P.A true\nf (*ps).A true\nf (*ps).Arr true\nf p[0],x true\nf (*ps).A,x true\nf x,ps.Arr true\nf f f f 0 [1 2] {1 [1 2]} {0 [1 2]} 2\n",
	);
});

test("stores through a nil pointer from a call, or with a call index, run every call first (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseNilCallPtrAndIndex",
		"g f g.Arr true\ng f g.In.Arr true\ng f (*g).Arr true\ng f g.In true\ng i j g.Arr[i] true\ng i j g.In.Arr[i] true\ng i j g.Sl[i] true\ng i g.P.A true\ng i g.X true\ng i j gpa[i] true\ng f *gpa true\ni j pa[i] true\ni j ps.Arr[i] true\ni j ps.Sl[i] true\ni ps.In.Arr[i] true\ni j pa[i]+= true\ng i j g.Arr[i]+= true\ng i g.X+= true\ng i g.I64-= true\ng i j g.Arr[i],x true\ni j ps.X,ps.Arr[i] true\n0\n",
	);
});

test("++ through a nil pointer runs a call index first; a variable index is read at the store (js targets)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type N struct {
	Arr [2]int
	X   int
}

func gsn() *N { fmt.Print("g "); return nil }
func fi() int { fmt.Print("i "); return 0 }

func try(name string, f func()) {
	defer func() { fmt.Println(name, recover() != nil) }()
	f()
}

func main() {
	var ps *N
	var pa *[2]int
	try("ps.Arr[i]++", func() { ps.Arr[fi()]++ })
	try("pa[i]--", func() { pa[fi()]-- })
	try("g.Arr[i]++", func() { gsn().Arr[fi()]++ })
	try("g.X++", func() { gsn().X++ })
	n := &N{}
	n.Arr[fi()]++
	k := 0
	bump := func() int { k = 1; return 9 }
	n.Arr[k] = bump()
	fmt.Println(n.Arr)
}
`,
		"i ps.Arr[i]++ true\ni pa[i]-- true\ng i g.Arr[i]++ true\ng g.X++ true\ni [1 9]\n",
	);
});

section("Arguments and receivers read from shared storage are copies");

test("an array argument to a closure that writes the caller's variable is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func main() {
	arr := [2]S{{1}, {2}}
	f := func(a [2]S) { arr[0] = S{9}; fmt.Println(a[0]) }
	f(arr)
	fmt.Println(arr[0])
}
`,
		"{1}\n{9}\n",
	);
});

test("an array argument to a closure called from a nested closure is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func main() {
	arr := [2]S{{1}, {2}}
	f := func(a [2]S) { arr[0] = S{9}; fmt.Println(a[0]) }
	g := func() { f(arr) }
	g()
}
`,
		"{1}\n",
	);
});

test("an argument read through a pointer, array element or address-taken variable keeps its value (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseArgSharedStorageCopy",
		"{1}\n{1}\n[1 1]\n{1}\n{1}\n{1}\n{1}\nkeep {1}\nclosure {8}\nkeep {0}\n2\n",
	);
});

test("a value receiver reached through a pointer or embedded pointer is a copy (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseValueRecvPtrEmbedCopy",
		"Show {1}\n3\nShow {1}\nShow {1}\nShow {2}\n2 2 2\n",
	);
});

test("an argument or receiver read from a field promoted through an embedded pointer is a copy (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CasePromotedEmbeddedPtrArgRecv",
		"{1}\n[{1} {2}]\n{1}\n{1}\n{1}\n{1}\n{1}\nkeep {1}\n{1}\n{1}\n{1}\n{1}\n{1}\n",
	);
});

test("whole-value stores into a field promoted through an embedded pointer write in place (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CasePromotedEmbeddedPtrStore",
		"{9} [{7} {7}] {7}\n{8} [{7} {6}] {6}\n{5}\n{3}\n{2} [{5} {5}] {5}\n{4}\n",
	);
});

test("a field promoted through an embedded pointer of another package is shared storage (all targets)", async () => {
	for (const forceTarget of ["js", "both", "wasm"]) {
		const { lines } = await compileHybridProject(
			{
				"pkga/a.go": `package pkga
type S struct{ A int }
type Base struct{ F S }
type Gen[T any] struct {
	F S
	V T
}
`,
				"main.go": `package main
import (
	"fmt"
	"./pkga"
)
type W struct{ *pkga.Base }
type WG struct{ *pkga.Gen[int] }
func f(s pkga.S, b *pkga.Base)      { b.F = pkga.S{9}; fmt.Println(s) }
func fg(s pkga.S, b *pkga.Gen[int]) { b.F = pkga.S{9}; fmt.Println(s) }
func set(w W)                       { w.F = pkga.S{7} }
func setg(w WG)                     { w.F = pkga.S{6} }
func main() {
	w := W{&pkga.Base{F: pkga.S{1}}}
	f(w.F, w.Base)
	wg := WG{&pkga.Gen[int]{F: pkga.S{1}}}
	fg(wg.F, wg.Gen)
	b := &pkga.Base{F: pkga.S{1}}
	p := &b.F
	set(W{b})
	g := &pkga.Gen[int]{F: pkga.S{1}}
	pg := &g.F
	setg(WG{g})
	fmt.Println(*p, *pg)
}
`,
			},
			{ forceTarget },
		);
		assertEqual(lines.join("\n"), "{1}\n{1}\n{7} {6}", forceTarget);
	}
});

test("an argument or receiver read from a package-level variable is a copy (js, wasm)", async () => {
	await assertOutput(
		`package main

import "fmt"

type S struct{ A int }
type O struct{ F S }

var G O

func keep(s S) func() { return func() { fmt.Println("keep", s) } }
func show(s S)        { G.F = S{7}; fmt.Println("show", s) }
func (s S) M()        { G = O{F: S{6}}; fmt.Println("M", s) }

func main() {
	G.F = S{1}
	k := keep(G.F)
	G.F = S{2}
	k()
	show(G.F)
	G.F.M()
	fmt.Println(G.F)
}
`,
		"keep {1}\nshow {2}\nM {7}\n{6}\n",
		{ targets: ["js", "wasm"] },
	);
});

test("await in the arguments of a copied receiver or of a for post store stays valid (js)", async () => {
	const { js, errors } = compile(`package main

import "fmt"

type S struct{ A int }
type O struct{ F S }
type N struct{ M map[int]int }

func (s S) Add(n int, m []S) int { return s.A + n + m[1].A }
func show(s S, n int)            { fmt.Println(s, n) }

async func later(n int) int { return n }

async func main() {
	xs := []S{{1}, {2}}
	p := &xs[1]
	r := xs[0].Add(await later(5), xs)
	po := &O{F: S{3}}
	r2 := po.F.Add(await later(1), xs)
	show(po.F, await later(7))
	n := &N{M: map[int]int{}}
	for i := 0; i < 2; n.M[0] = await later(i) {
		i++
	}
	for i := 0; i < 1; n.M[await later(3)]++ {
		i++
	}
	fmt.Println(r, r2, p.A, n.M)
}
`);
	assertEqual(errors.map((e) => e.message).join("\n"), "");
	const mod = await evalGeneratedModule(js);
	await new Promise((r) => setTimeout(r, 20));
	assertEqual(mod.out, "{3} 7\n8 6 2 map[0:2 3:1]\n");
});

test("map stores through a nil struct pointer run their calls before the panic (all targets)", async () => {
	await runArrayNilAndArgsCases(
		"CaseMapNilPtrStoreCalls",
		"i j ps.M[i]=j true\ni j ps.MS[i]= true\ng i j g.M[i]=j true\ni j ps.P.M[i] true\ni j ps.M[i]+= true\ni j tuple true\ng i j g tuple true\ni true\n",
	);
});

test("map ++ through a nil struct pointer runs a call index first (js targets)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type N struct{ M map[int]int }

func fi() int { fmt.Print("i "); return 0 }

func try(name string, f func()) {
	defer func() { fmt.Println(name, recover() != nil) }()
	f()
}

func main() {
	var ps *N
	try("ps.M[i]++", func() { ps.M[fi()]++ })
}
`,
		"i ps.M[i]++ true\n",
	);
});

test("package-level transparent alias globals zero-initialise on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type A = [2]int
type S = string
type I = int
type M = map[string]int

var a A
var s S
var i I
var m M

func main() {
	fmt.Printf("%d %q %d %v\\n", a[0], s, i, m == nil)
}
`,
		'0 "" 0 true\n',
	);
});

section("Slice-element arguments through unresolvable callees are copies");

test("a slice element argument forwarded through a func-typed parameter is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func call(f func(S, []S), s S, xs []S) { f(s, xs) }

func main() {
	xs := []S{{A: 1}}
	call(fw, xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a slice element argument to a call-returned method value is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }
type T struct{}

func (t T) fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func do() func(S, []S) { t := T{}; return t.fw }

func main() {
	xs := []S{{A: 1}}
	mv := do()
	mv(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a slice element argument to an interface method callee is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

type I interface{ Do(s S, xs []S) }
type W struct{}

func (w W) Do(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{A: 1}}
	var w I = W{}
	w.Do(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a slice element argument to a func-typed field callee is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

type H struct{ f func(S, []S) }

func main() {
	xs := []S{{A: 1}}
	h := H{f: func(s S, ys []S) { ys[0].A = 9; fmt.Println(s) }}
	h.f(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a slice element argument to a slice-element callee is a copy (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func main() {
	xs := []S{{A: 1}}
	fs := []func(S, []S){func(s S, ys []S) { ys[0].A = 9; fmt.Println(s) }}
	fs[0](xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("a direct call to a field-write callee still copies the slice element (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

func main() {
	xs := []S{{A: 1}}
	fw(xs[0], xs)
}
`,
		"{1}\n",
	);
});

test("interface, field and slice-element callees copy where an element pointer is held (js, both)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }

type I interface{ Do(s S, xs []S) }
type W struct{}

func (w W) Do(s S, xs []S) { fw(s, xs) }

type H struct{ f func(S, []S) }

func main() {
	xs := []S{{A: 1}}
	_ = &xs[0]
	var w I = W{}
	w.Do(xs[0], xs)
	xs2 := []S{{A: 1}}
	h := H{f: fw}
	h.f(xs2[0], xs2)
	xs3 := []S{{A: 1}}
	fs := []func(S, []S){fw}
	fs[0](xs3[0], xs3)
}
`,
		"{1}\n{1}\n{1}\n",
	);
});
