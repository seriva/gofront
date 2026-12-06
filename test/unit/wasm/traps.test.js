// test/unit/wasm/traps.test.js
// Tests for Phase 3c: Traps, Panics, and Math / Math/bits imports.

import {
	assertAllTargetsOutput,
	assertEqual,
	assertWasmProgramOutput,
	compileHybrid,
	compileWasm,
	runWasm,
	section,
	test,
} from "../helpers.js";

section("WASM Traps — Division by Zero & Integer Wraps");

test("Integer division by zero panics in WASM and JS-strict", () => {
	const src = `
package main

func DivZero(a int32) int32 {
    return a / 0
}

func Main() {
    DivZero(10)
}
`;

	const hybrid = compileHybrid(src);
	hybrid.run("Main"); // will assert both JS and WASM threw the exact same panic message
});

test("Integer modulo by zero panics in WASM and JS-strict", () => {
	const src = `
package main

func RemZero(a int32) int32 {
    return a % 0
}

func Main() {
    RemZero(10)
}
`;

	const hybrid = compileHybrid(src);
	hybrid.run("Main");
});

test("MinInt32 / -1 and MinInt64 / -1 wrap without trapping", () => {
	const src = `
package main

func DivMinInt32() int32 {
    var a int32 = -2147483648
    var b int32 = -1
    return a / b
}

func RemMinInt32() int32 {
    var a int32 = -2147483648
    var b int32 = -1
    return a % b
}

func Main() {
    println("div:", DivMinInt32())
    println("rem:", RemMinInt32())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "div: -2147483648\nrem: 0");
});

test("Explicit panic surfaces as standard Error in JS caller", () => {
	const src = `
package main

func Fail() {
    panic("something went terribly wrong")
}

func Main() {
    Fail()
}
`;

	const hybrid = compileHybrid(src);
	hybrid.run("Main");
});

section("WASM Math — Native Opcode and Imported Transcendental Functions");

test("math package native opcodes and transcendental functions", () => {
	const src = `
package main

import "math"

func CalcMath(x float64) float64 {
    sq := math.Sqrt(x)
    s := math.Sin(0.0)
    c := math.Cos(0.0)
    fl := math.Floor(3.7)
    ce := math.Ceil(3.2)
    ab := math.Abs(-42.0)
    mn := math.Min(10.0, 20.0)
    mx := math.Max(10.0, 20.0)
    return sq + s + c + fl + ce + ab + mn + mx
}

func Main() {
    println("math:", CalcMath(16.0))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	// 4 (sqrt) + 0 (sin) + 1 (cos) + 3 (floor) + 4 (ceil) + 42 (abs) + 10 (min) + 20 (max) = 84
	assertEqual(res.output, "math: 84");
});

test("math.Mod/Round/Hypot/Cbrt match Go semantics on WASM and JS-strict", () => {
	const src = `
package main

import "math"

func Main() {
    println("mod:", math.Mod(7.5, 2.0), math.Mod(-7.5, 2.0))
    println("round:", math.Round(2.5), math.Round(-2.5), math.Round(0.4))
    println("hypot:", math.Hypot(3.0, 4.0))
    println("cbrt:", math.Cbrt(27.0))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "mod: 1.5 -1.5\nround: 3 -3 0\nhypot: 5\ncbrt: 3");
});

test("math/bits bitwise operations map to instructions", () => {
	const src = `
package main

import "math/bits"

func TestBits32(x uint32) int {
    return bits.LeadingZeros32(x) + bits.TrailingZeros32(x) + bits.OnesCount32(x)
}

func Rotate32(x uint32) uint32 {
    return bits.RotateLeft32(x, 2)
}

func Main() {
    // For x = 8 (0b1000):
    // LeadingZeros: 32 - 4 = 28
    // TrailingZeros: 3
    // OnesCount: 1
    // Total = 32
    println("bits32:", TestBits32(8))
    println("rot32:", Rotate32(1))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "bits32: 32\nrot32: 4");
});

test("math/bits RotateLeft64 with int32 shift count", () => {
	const src = `
package main

import "math/bits"

func Rotate64(x uint64, k int32) uint64 {
    return bits.RotateLeft64(x, int(k))
}

func Main() {
    println("rot64:", Rotate64(1, 3))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "rot64: 8");
});

test("Explicit panic with integer argument", () => {
	const src = `
package main

func Fail() {
    panic(42)
}

func Main() {
    Fail()
}
`;

	const hybrid = compileHybrid(src);
	hybrid.run("Main");
});

test("Nil pointer dereference traps and surfaces as standard Error in JS caller", () => {
	const src = `
package main

type Point struct {
	X int
	Y int
}

func Deref(p *Point) int {
	return p.X + p.Y
}

func Main() {
	var p *Point
	Deref(p)
}
`;

	const { wasm, stringTable } = compileWasm(src);
	let caught = false;
	try {
		const { exports } = runWasm(wasm, { stringTable });
		exports.Main();
	} catch (e) {
		caught = true;
		assertEqual(
			e.message,
			"runtime error: invalid memory address or nil pointer dereference",
		);
	}
	assertEqual(caught, true);
});

section("Nil writes and pointer-to-pointer are recoverable");

test("nil pointer writes, array pointer accesses and ranges panic like Go", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ A int }

func try(name string, f func()) {
	defer func() { fmt.Println(name, recover()) }()
	f()
}

func main() {
	var p *int
	try("assign", func() { *p = 3 })
	try("inc", func() { *p++ })
	try("addassign", func() { *p += 2 })
	try("read", func() { fmt.Println(*p) })
	var s *string
	try("string", func() { *s = "x" })
	var tp *T
	try("struct", func() { *tp = T{1} })
	var ap *[3]int
	try("index", func() { fmt.Println(ap[1]) })
	try("store", func() { ap[1] = 2 })
	try("incr", func() { ap[1]++ })
	try("copy", func() { a := *ap; fmt.Println(a) })
	try("slice", func() { fmt.Println(ap[:]) })
	try("keys", func() {
		for i := range ap {
			fmt.Println(i)
		}
	})
	try("values", func() {
		for i, v := range ap {
			fmt.Println(i, v)
		}
	})
	try("len", func() { fmt.Println(len(ap)) })
}
`,
		"assign runtime error: invalid memory address or nil pointer dereference\ninc runtime error: invalid memory address or nil pointer dereference\naddassign runtime error: invalid memory address or nil pointer dereference\nread runtime error: invalid memory address or nil pointer dereference\nstring runtime error: invalid memory address or nil pointer dereference\nstruct runtime error: invalid memory address or nil pointer dereference\nindex runtime error: invalid memory address or nil pointer dereference\nstore runtime error: invalid memory address or nil pointer dereference\nincr runtime error: invalid memory address or nil pointer dereference\ncopy runtime error: invalid memory address or nil pointer dereference\nslice runtime error: invalid memory address or nil pointer dereference\n0\n1\n2\nkeys <nil>\nvalues runtime error: invalid memory address or nil pointer dereference\n3\nlen <nil>\n",
	);
});

test("a pointer to a pointer reads and writes through both levels", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	x := 9
	pp := new(*int)
	*pp = &x
	fmt.Println(**pp, *pp == &x)
	**pp = 4
	q := *pp
	*q += 1
	fmt.Println(x, **pp)
	var np **int
	defer func() { fmt.Println(recover()) }()
	fmt.Println(*np)
}
`,
		"9 true\n5 5\nruntime error: invalid memory address or nil pointer dereference\n",
	);
});

test("a promoted value method through a nil embedded pointer panics recoverably", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Base struct{ n int }

func (b Base) Val() int { return b.n }

type P struct{ *Base }
type Q struct{ P }

func try(f func()) {
	defer func() { fmt.Println(recover() != nil) }()
	f()
}

func main() {
	try(func() { fmt.Println(P{}.Val()) })
	try(func() { fmt.Println(Q{}.Val()) })
	fmt.Println(P{&Base{4}}.Val())
}
`,
		"true\ntrue\n4\n",
	);
});

test("a method value on a nil interface panics when it is evaluated", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type N interface{ Name() string }
type T struct{}

func (T) Name() string { return "t" }

func main() {
	var ok N = T{}
	f := ok.Name
	fmt.Println(f())
	defer func() { fmt.Println(recover().(error).Error()) }()
	var n N
	_ = n.Name
}
`,
		"t\nruntime error: invalid memory address or nil pointer dereference\n",
	);
});

test("plain stores through nil pointers evaluate RHS before panicking", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type S struct {
	A   int
	Arr [2]int
	Sub Sub
}

type Sub struct {
	X int
}

func fArr() [2]int {
	fmt.Println("fArr")
	return [2]int{1, 2}
}

func fInt(label string) int {
	fmt.Println(label)
	return 7
}

func fSub() Sub {
	fmt.Println("fSub")
	return Sub{X: 3}
}

func fStruct() S {
	fmt.Println("fStruct")
	return S{A: 9}
}

func try(name string, f func()) {
	defer func() {
		fmt.Println(name, recover())
	}()
	f()
}

func main() {
	var p *[2]int
	var pi *int
	var ps *S

	try("arr-deref", func() { *p = fArr() })
	try("int-deref", func() { *pi = fInt("fi-deref") })
	try("arr-index", func() { p[0] = fInt("fi-index") })
	idx := 1
	try("arr-dyn-index", func() { p[idx] = fInt("fi-dyn-index") })
	try("field", func() { ps.A = fInt("fi-field") })
	try("field-arr", func() { ps.Arr = fArr() })
	try("field-sub", func() { ps.Sub = fSub() })

	// Controls: struct deref and compound op= already evaluate RHS first.
	try("struct-deref", func() { *ps = fStruct() })
	try("int-add", func() { *pi += fInt("fi-add") })
	try("arr-add", func() { p[0] += fInt("fi-arr-add") })
	try("field-add", func() { ps.A += fInt("fi-field-add") })
	try("int-inc", func() { *pi++ })
}
`,
		[
			"fArr",
			"arr-deref runtime error: invalid memory address or nil pointer dereference",
			"fi-deref",
			"int-deref runtime error: invalid memory address or nil pointer dereference",
			"fi-index",
			"arr-index runtime error: invalid memory address or nil pointer dereference",
			"fi-dyn-index",
			"arr-dyn-index runtime error: invalid memory address or nil pointer dereference",
			"fi-field",
			"field runtime error: invalid memory address or nil pointer dereference",
			"fArr",
			"field-arr runtime error: invalid memory address or nil pointer dereference",
			"fSub",
			"field-sub runtime error: invalid memory address or nil pointer dereference",
			"fStruct",
			"struct-deref runtime error: invalid memory address or nil pointer dereference",
			"fi-add",
			"int-add runtime error: invalid memory address or nil pointer dereference",
			"fi-arr-add",
			"arr-add runtime error: invalid memory address or nil pointer dereference",
			"fi-field-add",
			"field-add runtime error: invalid memory address or nil pointer dereference",
			"int-inc runtime error: invalid memory address or nil pointer dereference",
			"",
		].join("\n"),
	);
});

test("chained pointer-target stores evaluate RHS before intermediate nil checks", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type Sub struct {
	X   int
	Arr [2]int
}

type S struct {
	A     int
	Arr   [2]int
	Sub   Sub
	PSub  *Sub
	PInt  *int
	Slice []int
	Map   map[int]int
}

type Emb struct {
	*Sub
}

type Box[T any] struct {
	V T
}

type PA *[2]Sub
type PS *S
type PP **int

func fInt(label string) int {
	fmt.Println("rhs:" + label)
	return 7
}

func fArr(label string) [2]int {
	fmt.Println("rhs:" + label)
	return [2]int{1, 2}
}

func fSub(label string) Sub {
	fmt.Println("rhs:" + label)
	return Sub{X: 3}
}

func idx(label string, v int) int {
	fmt.Println("idx:" + label)
	return v
}

func getPS(label string, p *S) *S {
	fmt.Println("getPS:" + label)
	return p
}

func getPArrS(label string, p *[2]Sub) *[2]Sub {
	fmt.Println("getPArrS:" + label)
	return p
}

func getPP(label string, p **int) **int {
	fmt.Println("getPP:" + label)
	return p
}

func setGeneric[T any](p *[2]Box[T], f func() T) {
	p[0].V = f()
}

func try(name string, f func()) {
	defer func() {
		fmt.Println(name, recover())
	}()
	f()
}

func main() {
	var pArrS *[2]Sub
	var pArr2 *[2][2]int
	var ps *S
	psNonNil := &S{}
	var pp **int
	var pNil *int
	ppNonNil := &pNil
	var ppp ***int
	var ppS **S
	var psNil *S
	ppSNonNil := &psNil
	var ppArr **[2]int
	var pSlice *[]int
	var pMap *map[int]int
	var pe *Emb
	peNonNil := &Emb{}
	var eVal Emb
	var pa PA
	var dps PS
	var dpp PP

	// 1. Field stores through pointer index or selector chains.
	try("parrs-field", func() { pArrS[0].X = fInt("1") })
	try("deref-parrs-field", func() { (*pArrS)[0].X = fInt("2") })
	try("ps-sub-field", func() { ps.Sub.X = fInt("6") })
	try("deref-ps-sub-field", func() { (*ps).Sub.X = fInt("6b") })
	try("ps-psub-nil-ps", func() { ps.PSub.X = fInt("7") })
	try("ps-psub-nil-sub", func() { psNonNil.PSub.X = fInt("7b") })
	try("parrs-dyn-field", func() { pArrS[idx("15", 0)].X = fInt("15") })
	try("call-parrs-field", func() { getPArrS("c1", nil)[idx("c1", 0)].X = fInt("c1") })
	try("call-ps-sub", func() { getPS("c2", nil).Sub.X = fInt("c2") })
	try("call-ps-psub", func() { getPS("c3", nil).PSub.X = fInt("c3") })
	try("emb-nil-pe", func() { pe.X = fInt("e1") })
	try("emb-nil-sub", func() { peNonNil.X = fInt("e2") })
	try("emb-val-nil-sub", func() { eVal.X = fInt("e3") })
	try("emb-cmp-nil-sub", func() { peNonNil.X += fInt("e4") })
	try("emb-inc-nil-sub", func() { eVal.X++ })
	try("paren-ps-sub", func() { (ps.Sub.X) = fInt("p1") })
	try("paren-pp", func() { (*(*pp)) = fInt("p2") })

	// 2. Index stores through struct pointer fields or nested array pointers.
	try("parr2-idx", func() { pArr2[0][0] = fInt("3") })
	try("deref-parr2-idx", func() { (*pArr2)[0][0] = fInt("4") })
	try("parr2-dyn", func() { pArr2[idx("16a", 0)][idx("16b", 0)] = fInt("16") })
	try("ps-arr-idx", func() { ps.Arr[0] = fInt("5") })
	try("deref-ps-arr-idx", func() { (*ps).Arr[0] = fInt("5b") })
	try("ps-arr-dyn", func() { ps.Arr[idx("17", 0)] = fInt("17") })
	try("parrs-arr-idx", func() { pArrS[0].Arr[0] = fInt("18") })
	try("ps-slice-nil-ps", func() { ps.Slice[0] = fInt("s1") })
	try("ps-slice-nil-sl", func() { psNonNil.Slice[0] = fInt("s2") })
	try("deref-pslice", func() { (*pSlice)[0] = fInt("s3") })
	try("ps-map-nil-ps", func() { ps.Map[0] = fInt("m1") })
	try("deref-pmap", func() { (*pMap)[0] = fInt("m2") })
	try("call-ps-arr", func() { getPS("c4", nil).Arr[idx("c4", 0)] = fInt("c4") })

	// 3. Multi-level pointer dereference stores.
	try("pp-nil", func() { **pp = fInt("d1") })
	try("pp-inner-nil", func() { **ppNonNil = fInt("d2") })
	try("ppp-nil", func() { ***ppp = fInt("d3") })
	try("pps-nil", func() { **ppS = S{A: fInt("d4")} })
	try("pps-inner-nil", func() { **ppSNonNil = S{A: fInt("d5")} })
	try("pparr-nil", func() { **ppArr = fArr("d6") })
	try("deref-ps-pint", func() { *ps.PInt = fInt("d7") })
	try("call-pp-nil", func() { **getPP("c5", nil) = fInt("c5") })

	// 4. Defined pointers, generic, stable store, and multi/compound assign.
	try("def-pa", func() { pa[0].X = fInt("def1") })
	try("def-ps", func() { dps.Arr[0] = fInt("def2") })
	try("def-pp", func() { **dpp = fInt("def3") })
	var gArr *[2]Box[int]
	try("generic", func() { setGeneric(gArr, func() int { return fInt("gen") }) })
	try("stable-parrs", func() { pArrS[0] = fSub("st1") })
	var x int
	try("multi-psub", func() { ps.PSub.X, x = fInt("ma"), fInt("mb") })
	try("multi-pp", func() { **pp, x = fInt("mc"), fInt("md") })
	try("multi-slice", func() { ps.Slice[0], x = fInt("me"), fInt("mf") })
	try("cmp-psub", func() { ps.PSub.X += fInt("cmp1") })
	try("cmp-pp", func() { **pp += fInt("cmp2") })
	_ = x

	// 5. Happy-path writes through chained pointers.
	var arrS [2]Sub
	pValid := &arrS
	pValid[1].X = 11
	pValid[0].Arr[1] = 22
	sub1 := &Sub{X: 1}
	sObj := &S{PSub: sub1}
	sObj.PSub.X = 99
	a := 1
	paInt := &a
	ppOk := &paInt
	**ppOk = 88
	var arr2 [2][2]int
	pValid2 := &arr2
	pValid2[1][0] = 33
	fmt.Println("ok", arrS[1].X, arrS[0].Arr[1], sub1.X, a, arr2[1][0])
}
`,
		[
			"rhs:1",
			"parrs-field runtime error: invalid memory address or nil pointer dereference",
			"rhs:2",
			"deref-parrs-field runtime error: invalid memory address or nil pointer dereference",
			"rhs:6",
			"ps-sub-field runtime error: invalid memory address or nil pointer dereference",
			"rhs:6b",
			"deref-ps-sub-field runtime error: invalid memory address or nil pointer dereference",
			"rhs:7",
			"ps-psub-nil-ps runtime error: invalid memory address or nil pointer dereference",
			"rhs:7b",
			"ps-psub-nil-sub runtime error: invalid memory address or nil pointer dereference",
			"idx:15",
			"rhs:15",
			"parrs-dyn-field runtime error: invalid memory address or nil pointer dereference",
			"getPArrS:c1",
			"idx:c1",
			"rhs:c1",
			"call-parrs-field runtime error: invalid memory address or nil pointer dereference",
			"getPS:c2",
			"rhs:c2",
			"call-ps-sub runtime error: invalid memory address or nil pointer dereference",
			"getPS:c3",
			"rhs:c3",
			"call-ps-psub runtime error: invalid memory address or nil pointer dereference",
			"rhs:e1",
			"emb-nil-pe runtime error: invalid memory address or nil pointer dereference",
			"rhs:e2",
			"emb-nil-sub runtime error: invalid memory address or nil pointer dereference",
			"rhs:e3",
			"emb-val-nil-sub runtime error: invalid memory address or nil pointer dereference",
			"rhs:e4",
			"emb-cmp-nil-sub runtime error: invalid memory address or nil pointer dereference",
			"emb-inc-nil-sub runtime error: invalid memory address or nil pointer dereference",
			"rhs:p1",
			"paren-ps-sub runtime error: invalid memory address or nil pointer dereference",
			"rhs:p2",
			"paren-pp runtime error: invalid memory address or nil pointer dereference",
			"rhs:3",
			"parr2-idx runtime error: invalid memory address or nil pointer dereference",
			"rhs:4",
			"deref-parr2-idx runtime error: invalid memory address or nil pointer dereference",
			"idx:16a",
			"idx:16b",
			"rhs:16",
			"parr2-dyn runtime error: invalid memory address or nil pointer dereference",
			"rhs:5",
			"ps-arr-idx runtime error: invalid memory address or nil pointer dereference",
			"rhs:5b",
			"deref-ps-arr-idx runtime error: invalid memory address or nil pointer dereference",
			"idx:17",
			"rhs:17",
			"ps-arr-dyn runtime error: invalid memory address or nil pointer dereference",
			"rhs:18",
			"parrs-arr-idx runtime error: invalid memory address or nil pointer dereference",
			"rhs:s1",
			"ps-slice-nil-ps runtime error: invalid memory address or nil pointer dereference",
			"rhs:s2",
			"ps-slice-nil-sl runtime error: index out of range [0] with length 0",
			"rhs:s3",
			"deref-pslice runtime error: invalid memory address or nil pointer dereference",
			"rhs:m1",
			"ps-map-nil-ps runtime error: invalid memory address or nil pointer dereference",
			"rhs:m2",
			"deref-pmap runtime error: invalid memory address or nil pointer dereference",
			"getPS:c4",
			"idx:c4",
			"rhs:c4",
			"call-ps-arr runtime error: invalid memory address or nil pointer dereference",
			"rhs:d1",
			"pp-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:d2",
			"pp-inner-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:d3",
			"ppp-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:d4",
			"pps-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:d5",
			"pps-inner-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:d6",
			"pparr-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:d7",
			"deref-ps-pint runtime error: invalid memory address or nil pointer dereference",
			"getPP:c5",
			"rhs:c5",
			"call-pp-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:def1",
			"def-pa runtime error: invalid memory address or nil pointer dereference",
			"rhs:def2",
			"def-ps runtime error: invalid memory address or nil pointer dereference",
			"rhs:def3",
			"def-pp runtime error: invalid memory address or nil pointer dereference",
			"rhs:gen",
			"generic runtime error: invalid memory address or nil pointer dereference",
			"rhs:st1",
			"stable-parrs runtime error: invalid memory address or nil pointer dereference",
			"rhs:ma",
			"rhs:mb",
			"multi-psub runtime error: invalid memory address or nil pointer dereference",
			"rhs:mc",
			"rhs:md",
			"multi-pp runtime error: invalid memory address or nil pointer dereference",
			"rhs:me",
			"rhs:mf",
			"multi-slice runtime error: invalid memory address or nil pointer dereference",
			"rhs:cmp1",
			"cmp-psub runtime error: invalid memory address or nil pointer dereference",
			"rhs:cmp2",
			"cmp-pp runtime error: invalid memory address or nil pointer dereference",
			"ok 11 22 99 88 33",
			"",
		].join("\n"),
	);
});

test("aliased multi-assignments defer intermediate LHS nil and bounds checks until after RHS", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type Sub2 struct {
	Y int
}

type Sub struct {
	X    int
	Ok   bool
	Arr  [2]int
	Sub2 *Sub2
}

type S struct {
	A    int
	Sub  Sub
	PSub *Sub
	PMap map[int]*Sub
}

type K struct {
	X int
}

type SK struct {
	K K
}

type PS *S
type PA *[2]*int
type PP **int

var gPS *S

type SP struct {
	P *int
}

type GLeaf[T any] struct {
	V T
}

type GNode[T any] struct {
	Leaf *GLeaf[T]
}

func fInt(label string) int {
	fmt.Println("rhs:" + label)
	return 7
}

func fSub(label string) *Sub {
	fmt.Println("rhs:" + label)
	return &Sub{X: 1}
}

func fArr(label string) [2]int {
	fmt.Println("rhs:" + label)
	return [2]int{11, 22}
}

func twoPtr() (*Sub, int) {
	fmt.Println("rhs:twoPtr")
	return &Sub{X: 1}, 7
}

func fAny(label string, v any) any {
	fmt.Println("rhs:" + label)
	return v
}

func idx(label string, v int) int {
	fmt.Println("idx:" + label)
	return v
}

func getPS(label string, p *S) *S {
	fmt.Println("getPS:" + label)
	return p
}

func setAlias[T any](n *GNode[T], nw *GLeaf[T], f func() T) {
	n.Leaf, n.Leaf.V = nw, f()
}

func try(name string, f func()) {
	defer func() {
		fmt.Println(name, recover())
	}()
	f()
}

func main() {
	// 1. Direct repros: nil/empty aliased LHS chains with RHS calls or tuples.
	try("multi-alias-nil", func() {
		var ps *S
		ps.PSub, ps.PSub.X = &Sub{X: 1}, fInt("multi-alias-nil")
	})
	try("multi-alias-tuple", func() {
		var ps *S
		ps.PSub, ps.PSub.X = twoPtr()
	})
	try("sp-alias-nil", func() {
		var sp *SP
		c := 2
		sp.P, *sp.P = &c, fInt("sp-alias-nil")
	})
	try("parr-alias-nil", func() {
		var pArr *[2]*int
		c := 2
		pArr[0], *pArr[0] = &c, fInt("parr-alias-nil")
	})
	try("xs-alias-empty", func() {
		var xs []*Sub
		xs[0], xs[0].X = &Sub{X: 1}, fInt("xs-alias-empty")
	})

	// 2. Non-nil outer with nil inner, 3-level chains, double deref, RHS0-only call.
	try("psub-inner-nil", func() {
		ps := &S{}
		defer func() { fmt.Println("psub-inner-nil-stored", ps.PSub != nil) }()
		ps.PSub, ps.PSub.X = &Sub{X: 1}, fInt("psub-inner-nil")
	})
	try("psub-3lvl-nil", func() {
		ps := &S{}
		defer func() { fmt.Println("psub-3lvl-stored", ps.PSub != nil) }()
		ps.PSub, ps.PSub.Sub2.Y = &Sub{Sub2: &Sub2{Y: 1}}, fInt("psub-3lvl-nil")
	})
	try("pp-alias-nil", func() {
		var pp **int
		c := 2
		*pp, **pp = &c, fInt("pp-alias-nil")
	})
	try("pp-inner-nil", func() {
		var p *int
		pp := &p
		c := 2
		*pp, **pp = &c, fInt("pp-inner-nil")
	})
	try("rhs0-only-call", func() {
		var ps *S
		ps.PSub, ps.PSub.X = fSub("rhs0-only"), 7
	})

	// 3. Comma-ok, for-post, LHS calls in aliased chains, parens, maps, index chains, generics.
	try("co-assert-nil", func() {
		var ps *S
		ps.PSub, ps.PSub.Ok = fAny("co-assert", &Sub{X: 1}).(*Sub)
	})
	try("co-map-nil", func() {
		var ps *S
		m := map[int]*Sub{7: {X: 1}}
		ps.PSub, ps.PSub.Ok = m[fInt("co-map")]
	})
	try("for-post-nil", func() {
		var ps *S
		for k := 0; k < 1; ps.PSub, ps.PSub.X, k = (&Sub{X: 1}), fInt("for-post"), k+1 {
		}
	})
	try("lhs-calls-alias", func() {
		var xs []*Sub
		xs[idx("a", 0)], xs[idx("b", 0)].X = &Sub{X: 1}, fInt("lhs-calls")
	})
	try("lhs-root-calls", func() {
		getPS("a", nil).PSub, getPS("b", nil).PSub.X = &Sub{X: 1}, fInt("lhs-root")
	})
	try("paren-alias", func() {
		var ps *S
		(ps.PSub), (ps.PSub).X = &Sub{X: 1}, fInt("paren-alias")
	})
	try("map-alias-nil", func() {
		var ps *S
		ps.PMap[0], ps.PMap[0].X = &Sub{X: 1}, fInt("map-alias-nil")
	})
	try("idx-chain-multi", func() {
		var ps *S
		var arr [2]int
		var x int
		arr[ps.A], x = fInt("idx-m1"), fInt("idx-m2")
		_ = x
	})
	try("idx-chain-cmp", func() {
		var ps *S
		var arr [2]int
		arr[ps.A] += fInt("idx-cmp")
	})
	try("generic-alias-nil", func() {
		var gn *GNode[int]
		setAlias(gn, &GLeaf[int]{V: 1}, func() int { return fInt("gen-alias") })
	})
	try("triple-alias-nil", func() {
		var ps *S
		ps.PSub, ps.PSub.Sub2, ps.PSub.Sub2.Y = &Sub{}, &Sub2{}, fInt("triple")
	})
	try("root-reassign-boxed", func() {
		var ps *S
		_ = &ps
		ps, ps.PSub.X = &S{PSub: &Sub{X: 1}}, fInt("root-boxed")
	})
	try("root-reassign-global", func() {
		gPS = nil
		gPS, gPS.PSub.X = &S{PSub: &Sub{X: 1}}, fInt("root-global")
	})
	try("def-ptr-alias", func() {
		var ps PS
		ps.PSub, ps.PSub.X = &Sub{X: 1}, fInt("def-ps")
	})
	try("def-parr-alias", func() {
		var pa PA
		c := 2
		pa[0], *pa[0] = &c, fInt("def-pa")
	})
	try("def-pp-alias", func() {
		var pp PP
		c := 2
		*pp, **pp = &c, fInt("def-pp")
	})
	try("stable-arr-alias", func() {
		var ps *S
		ps.PSub, ps.PSub.Arr = &Sub{X: 1}, fArr("stable-arr")
	})
	try("nested-idx-alias", func() {
		var ps *S
		var xs []*Sub
		xs[ps.A], xs[ps.A].X = &Sub{X: 1}, fInt("nested-idx")
	})

	// 4. Happy-path aliasing: second target writes through the pre-store reference.
	oldSub := &Sub{X: 10}
	nwSub := &Sub{X: 20}
	psOk := &S{PSub: oldSub}
	psOk.PSub, psOk.PSub.X = nwSub, fInt("ok-psub")

	sa, sc := 1, 2
	spOk := &SP{P: &sa}
	spOk.P, *spOk.P = &sc, fInt("ok-sp")

	aa, ac := 1, 2
	arrP := [2]*int{&aa}
	pArrOk := &arrP
	pArrOk[0], *pArrOk[0] = &ac, fInt("ok-parr")

	oldX := &Sub{X: 10}
	nwX := &Sub{X: 20}
	xsOk := []*Sub{oldX}
	xsOk[0], xsOk[0].X = nwX, fInt("ok-xs")

	pa, pc := 1, 2
	p1 := &pa
	ppOk := &p1
	*ppOk, **ppOk = &pc, fInt("ok-pp")

	oldM := &Sub{X: 10}
	nwM := &Sub{X: 20}
	mOk := map[int]*Sub{0: oldM}
	mOk[0], mOk[0].X = nwM, fInt("ok-map")

	oldCo := &Sub{X: 10}
	nwCo := &Sub{X: 20}
	psCo := &S{PSub: oldCo}
	psCo.PSub, psCo.PSub.Ok = fAny("ok-co", nwCo).(*Sub)

	sk := &SK{K: K{X: 1}}
	km := map[K]int{}
	sk.K.X, km[sk.K] = 99, fInt("ok-kmap")

	fmt.Println("ok", oldSub.X, nwSub.X, sa, sc, aa, ac, oldX.X, nwX.X, pa, pc, oldM.X, nwM.X, oldCo.Ok, nwCo.Ok, km[K{X: 1}], km[K{X: 99}])
}
`,
		[
			"rhs:multi-alias-nil",
			"multi-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:twoPtr",
			"multi-alias-tuple runtime error: invalid memory address or nil pointer dereference",
			"rhs:sp-alias-nil",
			"sp-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:parr-alias-nil",
			"parr-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:xs-alias-empty",
			"xs-alias-empty runtime error: index out of range [0] with length 0",
			"rhs:psub-inner-nil",
			"psub-inner-nil-stored true",
			"psub-inner-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:psub-3lvl-nil",
			"psub-3lvl-stored false",
			"psub-3lvl-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:pp-alias-nil",
			"pp-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:pp-inner-nil",
			"pp-inner-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:rhs0-only",
			"rhs0-only-call runtime error: invalid memory address or nil pointer dereference",
			"rhs:co-assert",
			"co-assert-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:co-map",
			"co-map-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:for-post",
			"for-post-nil runtime error: invalid memory address or nil pointer dereference",
			"idx:a",
			"idx:b",
			"rhs:lhs-calls",
			"lhs-calls-alias runtime error: index out of range [0] with length 0",
			"getPS:a",
			"getPS:b",
			"rhs:lhs-root",
			"lhs-root-calls runtime error: invalid memory address or nil pointer dereference",
			"rhs:paren-alias",
			"paren-alias runtime error: invalid memory address or nil pointer dereference",
			"rhs:map-alias-nil",
			"map-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:idx-m1",
			"rhs:idx-m2",
			"idx-chain-multi runtime error: invalid memory address or nil pointer dereference",
			"rhs:idx-cmp",
			"idx-chain-cmp runtime error: invalid memory address or nil pointer dereference",
			"rhs:gen-alias",
			"generic-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:triple",
			"triple-alias-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:root-boxed",
			"root-reassign-boxed runtime error: invalid memory address or nil pointer dereference",
			"rhs:root-global",
			"root-reassign-global runtime error: invalid memory address or nil pointer dereference",
			"rhs:def-ps",
			"def-ptr-alias runtime error: invalid memory address or nil pointer dereference",
			"rhs:def-pa",
			"def-parr-alias runtime error: invalid memory address or nil pointer dereference",
			"rhs:def-pp",
			"def-pp-alias runtime error: invalid memory address or nil pointer dereference",
			"rhs:stable-arr",
			"stable-arr-alias runtime error: invalid memory address or nil pointer dereference",
			"rhs:nested-idx",
			"nested-idx-alias runtime error: invalid memory address or nil pointer dereference",
			"rhs:ok-psub",
			"rhs:ok-sp",
			"rhs:ok-parr",
			"rhs:ok-xs",
			"rhs:ok-pp",
			"rhs:ok-map",
			"rhs:ok-co",
			"rhs:ok-kmap",
			"ok 7 20 7 2 7 2 7 20 7 2 7 20 true false 7 0",
			"",
		].join("\n"),
	);
});

test("aliased pointer and embedded writes preserve pre-store targets across all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Sub struct {
	X int
}

type SP struct {
	P *int
}

type SP2 struct {
	P *Sub
}

type Inner struct {
	X    int
	PSub *Sub
	Sub  Sub
}

type OuterPtr struct {
	*Inner
}

type OuterVal struct {
	Inner
}

type S struct {
	P *Sub
}

func fInt(label string) int {
	fmt.Println("rhs:" + label)
	return 7
}

func twoSP2(nw *Sub) (SP2, int) {
	fmt.Println("rhs:twoSP2")
	return SP2{P: nw}, 7
}

func main() {
	// 1. Pointer deref aliasing field / deref / local struct / array.
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		p := &SP2{P: old}
		*p, p.P.X = SP2{P: nw}, fInt("dsa")
		fmt.Println("dsa:", old.X, nw.X)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		p := &SP2{P: old}
		*p, p.P.X = SP2{P: nw}, 7
		fmt.Println("dsa-nc:", old.X, nw.X)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		p := &SP2{P: old}
		*p, p.P.X = twoSP2(nw)
		fmt.Println("twoSP2:", old.X, nw.X)
	}
	{
		a, b := 10, 20
		sp := &SP{P: &a}
		*sp, *sp.P = SP{P: &b}, fInt("dsp")
		fmt.Println("dsp:", a, b)
	}
	{
		a, b := 10, 20
		sp := &SP{P: &a}
		*sp, *sp.P = SP{P: &b}, 7
		fmt.Println("dsp-nc:", a, b)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		s := S{P: old}
		p := &s
		*p, s.P.X = S{P: nw}, fInt("deref-var")
		fmt.Println("deref-var:", old.X, nw.X)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		s := S{P: old}
		p := &s
		s, p.P.X = S{P: nw}, fInt("var-ptr")
		fmt.Println("var-ptr:", old.X, nw.X)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		arr := [2]*Sub{old, nil}
		p := &arr
		arr, p[0].X = [2]*Sub{nw, nil}, fInt("arr-ptr")
		fmt.Println("arr-ptr:", old.X, nw.X)
	}

	// 2. Promoted embedded fields (*Inner and Inner).
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		o := &OuterPtr{Inner: &Inner{PSub: old}}
		o.Inner, o.PSub.X = &Inner{PSub: nw}, fInt("embi")
		fmt.Println("embi:", old.X, nw.X)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		o := &OuterVal{Inner: Inner{PSub: old}}
		o.Inner, o.PSub.X = Inner{PSub: nw}, fInt("emb")
		fmt.Println("emb:", old.X, nw.X)
	}
	{
		old, nw := &Sub{X: 10}, &Sub{X: 20}
		o := &OuterPtr{Inner: &Inner{PSub: old}}
		o.Inner, o.PSub.X = &Inner{PSub: nw}, 7
		fmt.Println("embi-nc:", old.X, nw.X)
	}
	{
		oldIn, nwIn := &Inner{X: 10}, &Inner{X: 20}
		o := &OuterPtr{Inner: oldIn}
		o.Inner, o.X = nwIn, fInt("embx")
		fmt.Println("embx:", oldIn.X, nwIn.X)
	}
	{
		o := &OuterVal{Inner: Inner{X: 10}}
		o.Inner, o.X = Inner{X: 20}, 7
		fmt.Println("embval-x:", o.X, o.Inner.X)
	}
	{
		oldIn, nwIn := &Inner{Sub: Sub{X: 10}}, &Inner{Sub: Sub{X: 20}}
		o := &OuterPtr{Inner: oldIn}
		o.Inner, o.Sub.X = nwIn, 7
		fmt.Println("embsub:", oldIn.Sub.X, nwIn.Sub.X)
	}
}
`,
		[
			"rhs:dsa",
			"dsa: 7 20",
			"dsa-nc: 7 20",
			"rhs:twoSP2",
			"twoSP2: 7 20",
			"rhs:dsp",
			"dsp: 7 20",
			"dsp-nc: 7 20",
			"rhs:deref-var",
			"deref-var: 7 20",
			"rhs:var-ptr",
			"var-ptr: 7 20",
			"rhs:arr-ptr",
			"arr-ptr: 7 20",
			"rhs:embi",
			"embi: 7 20",
			"rhs:emb",
			"emb: 7 20",
			"embi-nc: 7 20",
			"rhs:embx",
			"embx: 7 20",
			"embval-x: 7 7",
			"embsub: 7 20",
			"",
		].join("\n"),
	);
});

test("deferred embedded nil checks and nested index chains panic in left-to-right order after RHS", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type Sub struct {
	X int
}

type Elem struct {
	X int
}

type Inner struct {
	X    int
	PSub *Sub
}

type OuterPtr struct {
	*Inner
}

type PA struct {
	Arr *[2]int
}

type S struct {
	A      int
	Xs     []int
	Arr    [2]int
	P      *Sub
	PElems []Elem
	M      map[int]int
}

func fInt(label string) int {
	fmt.Println("rhs:" + label)
	return 7
}

func try(name string, f func()) {
	defer func() {
		fmt.Println(name, recover())
	}()
	f()
}

func main() {
	try("emb-inner-nil", func() {
		o := &OuterPtr{}
		defer func() { fmt.Println("emb-inner-nil-stored:", o.Inner != nil) }()
		o.Inner, o.PSub.X = &Inner{PSub: &Sub{X: 1}}, fInt("emb-inner-nil")
	})
	try("emb-x-nil", func() {
		o := &OuterPtr{}
		defer func() { fmt.Println("emb-x-nil-stored:", o.Inner != nil) }()
		o.Inner, o.X = &Inner{X: 1}, fInt("emb-x-nil")
	})
	try("otn", func() {
		var ps *S
		var xs [][]int
		var x int
		xs[0][ps.A], x = fInt("otn"), 1
		_ = x
	})
	try("otnc", func() {
		var ps *S
		var xs [][]int
		xs[0][ps.A] += fInt("otnc")
	})
	try("nbo", func() {
		var ps *S
		var xs2 []int
		var x int
		ps.Xs[xs2[0]], x = fInt("nbo"), 1
		_ = x
	})
	try("nboc", func() {
		var ps *S
		var xs2 []int
		ps.Xs[xs2[0]] += fInt("nboc")
	})
	try("parr-nbo", func() {
		var pArr *[2]int
		var xs2 []int
		var x int
		pArr[xs2[0]], x = fInt("parr-nbo"), 1
		_ = x
	})
	try("pa-arr-nbo", func() {
		pa := &PA{}
		var xs2 []int
		var x int
		pa.Arr[xs2[0]], x = fInt("pa-arr-nbo"), 1
		_ = x
	})
	try("ps-arr-nbo", func() {
		var ps *S
		var xs2 []int
		var x int
		ps.Arr[xs2[0]], x = fInt("ps-arr-nbo"), 1
		_ = x
	})
	try("single-otn", func() {
		var ps *S
		var xs [][]int
		xs[0][ps.A] = fInt("s-otn")
	})
	try("single-nbo", func() {
		var ps *S
		var xs2 []int
		ps.Xs[xs2[0]] = fInt("s-nbo")
	})
	try("single-field-otn", func() {
		var ps *S
		var xs [][]Elem
		xs[0][ps.A].X = fInt("sf-otn")
	})
	try("single-field-nbo", func() {
		var ps *S
		var xs2 []int
		ps.PElems[xs2[0]].X = fInt("sf-nbo")
	})
	try("single-parr-nbo", func() {
		var pArr *[2]int
		var xs2 []int
		pArr[xs2[0]] = fInt("sp-nbo")
	})
	try("single-map-nbo", func() {
		var ps *S
		var xs2 []int
		ps.M[xs2[0]] = fInt("sm-nbo")
	})
	try("cross-target-order", func() {
		var ps *S
		var xs []*Sub
		ps.P.X, xs[0], xs[0].X = fInt("cross"), &Sub{}, 1
	})
	try("otn-inner-nil", func() {
		xs := [][]int{nil}
		var ps *S
		var x int
		xs[0][ps.A], x = fInt("otn-in"), 1
		_ = x
	})
	try("nbo-inner-empty", func() {
		ps := &S{}
		var xs2 []int
		var x int
		ps.Xs[xs2[0]], x = fInt("nbo-ie"), 1
		_ = x
	})
}
`,
		[
			"rhs:emb-inner-nil",
			"emb-inner-nil-stored: false",
			"emb-inner-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:emb-x-nil",
			"emb-x-nil-stored: true",
			"emb-x-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:otn",
			"otn runtime error: index out of range [0] with length 0",
			"rhs:otnc",
			"otnc runtime error: index out of range [0] with length 0",
			"rhs:nbo",
			"nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:nboc",
			"nboc runtime error: invalid memory address or nil pointer dereference",
			"rhs:parr-nbo",
			"parr-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:pa-arr-nbo",
			"pa-arr-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:ps-arr-nbo",
			"ps-arr-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:s-otn",
			"single-otn runtime error: index out of range [0] with length 0",
			"rhs:s-nbo",
			"single-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:sf-otn",
			"single-field-otn runtime error: index out of range [0] with length 0",
			"rhs:sf-nbo",
			"single-field-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:sp-nbo",
			"single-parr-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:sm-nbo",
			"single-map-nbo runtime error: invalid memory address or nil pointer dereference",
			"rhs:cross",
			"cross-target-order runtime error: invalid memory address or nil pointer dereference",
			"rhs:otn-in",
			"otn-inner-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:nbo-ie",
			"nbo-inner-empty runtime error: index out of range [0] with length 0",
			"",
		].join("\n"),
	);
});

test("descended aggregate bases and compound LHS index expressions defer panics after RHS in base-before-index order", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type K struct {
	X int
}

type Sub struct {
	X      int
	PElems []Elem
	Mat    [2][2]int
}

type Elem struct {
	X   int
	Arr [2]int
}

type Inner struct {
	X   int
	Arr [2]int
}

type OuterPtr struct {
	*Inner
}

type S struct {
	A       int
	Xs      []int
	P       *Sub
	Mat     [2][2]int
	Cube    [2][2][2]int
	ArrElem [2]Elem
	PElems  []Elem
	M       map[int]int
	mk      map[K]int
	Cs      []complex128
	PInts   []*int
}

type GMat[T any] struct {
	Mat [2][2]T
	Xs  []T
}

var gPS2 *S
var gXS2 []int

func fInt(label string) int {
	fmt.Println("rhs:" + label)
	return 7
}

func twoInt(label string) (int, int) {
	fmt.Println("rhs:" + label)
	return 7, 1
}

func fAny(label string) any {
	fmt.Println("rhs:" + label)
	return 7
}

func fComplex(label string) complex128 {
	fmt.Println("rhs:" + label)
	return 3 + 4i
}

func setGenMat[T any](gm *GMat[T], ps2 *S, xs2 []int, f func() T) {
	var x int
	gm.Mat[ps2.A][xs2[0]], x = f(), 1
	_ = x
}

func setGenBin[T any](gm *GMat[T], xs2 []int, f func() T) {
	gm.Xs[xs2[0]+1] = f()
}

func try(name string, f func()) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(name, r)
		} else {
			fmt.Println(name, "ok")
		}
	}()
	f()
}

func main() {
	// 1. Descended aggregate bases with deferred outer temps.
	try("mat-m", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		ps.Mat[ps2.A][xs2[0]], x = fInt("mat-m"), 1
		_ = x
	})
	try("mat-c", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		ps.Mat[ps2.A][xs2[0]] += fInt("mat-c")
	})
	try("aea-oob", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		ps.ArrElem[ps2.A].Arr[xs2[0]], x = fInt("aea-oob"), 1
		_ = x
	})
	try("sa-oob", func() {
		xs := [][2]int{{1, 2}, {3, 4}}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		xs[ps2.A][xs2[0]], x = fInt("sa-oob"), 1
		_ = x
	})
	try("mat-tuple", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		ps.Mat[ps2.A][xs2[0]], x = twoInt("mat-tuple")
		_ = x
	})
	try("p-mat-ok", func() {
		ps := &S{P: &Sub{}}
		xs2 := []int{0}
		var x int
		ps.P.Mat[0][xs2[0]], x = fInt("p-mat-ok"), 1
		fmt.Println("p-mat-val:", ps.P.Mat[0][0], x)
	})
	try("p-mat-nil", func() {
		ps := &S{}
		var xs2 []int
		var x int
		ps.P.Mat[0][xs2[0]], x = fInt("p-mat-nil"), 1
		_ = x
	})
	try("o-arr-ok", func() {
		o := &OuterPtr{Inner: &Inner{}}
		xs2 := []int{1}
		var x int
		o.Arr[xs2[0]], x = fInt("o-arr-ok"), 1
		fmt.Println("o-arr-val:", o.Arr[1], x)
	})
	try("o-arr-nil", func() {
		o := &OuterPtr{}
		var xs2 []int
		var x int
		o.Arr[xs2[0]], x = fInt("o-arr-nil"), 1
		_ = x
	})
	try("pmat-oob", func() {
		var m [2][2]int
		pMat := &m
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		(*pMat)[ps2.A][xs2[0]], x = fInt("pmat-oob"), 1
		_ = x
	})
	try("mat-bin-inner", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		ps.Mat[ps2.A][xs2[0]+1], x = fInt("mat-bin-inner"), 1
		_ = x
	})
	try("mat-bin-outer", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		ps.Mat[ps2.A+0][xs2[0]], x = fInt("mat-bin-outer"), 1
		_ = x
	})

	// 2. Non-chain compound index expressions and panicky bases.
	try("bin-m", func() {
		var ps *S
		var xs2 []int
		var x int
		ps.Xs[xs2[0]+1], x = fInt("bin-m"), 1
		_ = x
	})
	try("bin-s", func() {
		var ps *S
		var xs2 []int
		ps.Xs[xs2[0]+1] = fInt("bin-s")
	})
	try("bin-s-nn", func() {
		ps := &S{Xs: []int{1, 2}}
		var xs2 []int
		ps.Xs[xs2[0]+1] = fInt("bin-s-nn")
	})
	try("bin-m-nn", func() {
		ps := &S{Xs: []int{1, 2}}
		var xs2 []int
		var x int
		ps.Xs[xs2[0]+1], x = fInt("bin-m-nn"), 1
		_ = x
	})
	try("bin-c", func() {
		var ps *S
		var xs2 []int
		ps.Xs[xs2[0]+1] += fInt("bin-c")
	})
	try("unary-s", func() {
		var ps *S
		var xs2 []int
		ps.Xs[-xs2[0]] = fInt("unary-s")
	})
	try("conv-s", func() {
		var ps *S
		var xs32 []int32
		ps.Xs[int(xs32[0])] = fInt("conv-s")
	})
	try("deref-bin-s", func() {
		var ps *S
		var pi *int
		ps.Xs[*pi+1] = fInt("deref-bin-s")
	})
	try("div-s", func() {
		ps := &S{Xs: []int{1, 2}}
		z := 0
		ps.Xs[1/z] = fInt("div-s")
	})
	try("map-bin-s", func() {
		var ps *S
		var xs2 []int
		ps.M[xs2[0]+1] = fInt("map-bin-s")
	})
	try("i32-bin-s", func() {
		var ps *S
		var xs32 []int32
		ps.Xs[xs32[0]+1] = fInt("i32-bin-s")
	})
	try("parr-bin-s", func() {
		var pArr *[2]int
		var xs2 []int
		pArr[xs2[0]+1] = fInt("parr-bin-s")
	})
	try("step-bin-s", func() {
		var ps *S
		var xs2 []int
		ps.PElems[xs2[0]+1].X = fInt("step-bin-s")
	})
	try("step-bin-ok", func() {
		ps := &S{PElems: []Elem{{X: 1}, {X: 2}}}
		xs2 := []int{0}
		ps.PElems[xs2[0]+1].X = fInt("step-bin-ok")
		fmt.Println("step-bin-val:", ps.PElems[1].X)
	})
	try("plain-bin-s", func() {
		xs := []int{1, 2}
		var xs2 []int
		xs[xs2[0]+1] = fInt("plain-bin-s")
	})
	try("lhs-call-bin", func() {
		var ps *S
		var xs2 []int
		ps.Xs[fInt("lhs-call")+xs2[0]] = fInt("rhs-call")
	})
	try("lhs-idx-call-bin", func() {
		ps := &S{Xs: []int{1, 2}}
		var xs2 []int
		ps.Xs[xs2[fInt("lhs-idx")]+1] = fInt("rhs-idx")
	})
	try("emb-val-bin", func() {
		var o OuterPtr
		ps := &S{Xs: []int{1, 2}}
		ps.Xs[o.X+1] = fInt("emb-val-bin")
	})
	try("ta-field", func() {
		var v any
		v.(*S).A = fInt("ta-field")
	})
	try("aliased-bin-ok", func() {
		xs := []int{10, 20, 30}
		i := 0
		i, xs[xs[i]-9] = 99, 77
		fmt.Println("aliased-bin-val:", i, xs[0], xs[1], xs[2])
	})
	// 3. Siblings: 3D cube, composite-lit map keys, aliased skipSpeculative,
	// comma-ok, for-post, generics, globals, boxed, parens, complex, deref, multi-call.
	try("cube-lvl1", func() {
		ps := &S{}
		ps2 := &S{A: 0}
		ps3 := &S{A: 9}
		var xs2 []int
		var x int
		ps.Cube[ps2.A][ps3.A][xs2[0]], x = fInt("cube-lvl1"), 1
		_ = x
	})
	try("klit-nil", func() {
		var ps *S
		var xs2 []int
		ps.mk[K{X: xs2[0]}] = fInt("klit-nil")
	})
	try("klit-call", func() {
		ps := &S{mk: map[K]int{}}
		var xs2 []int
		ps.mk[K{X: fInt("kcall") + xs2[0]}] = fInt("krhs")
	})
	try("alias-step-bin-ok", func() {
		oldSub := &Sub{PElems: []Elem{{X: 10}, {X: 20}}}
		nwSub := &Sub{PElems: []Elem{{X: 30}, {X: 40}}}
		ps := &S{P: oldSub}
		xs2 := []int{0}
		ps.P, ps.P.PElems[xs2[0]+1].X = nwSub, fInt("alias-step-bin")
		fmt.Println("alias-step-bin-val:", oldSub.PElems[1].X, nwSub.PElems[1].X)
	})
	try("co-ta-bin", func() {
		var ps *S
		var xs2 []int
		var ok bool
		ps.Xs[xs2[0]+1], ok = fAny("co-ta-bin").(int)
		_ = ok
	})
	try("fp-mat", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		for k := 0; k < 1; ps.Mat[ps2.A][xs2[0]], k = fInt("fp-mat"), k+1 {
		}
	})
	try("gen-mat", func() {
		gm := &GMat[int]{}
		ps2 := &S{A: 9}
		var xs2 []int
		setGenMat(gm, ps2, xs2, func() int { return fInt("gen-mat") })
	})
	try("gen-bin", func() {
		var gm *GMat[int]
		var xs2 []int
		setGenBin(gm, xs2, func() int { return fInt("gen-bin") })
	})
	try("global-mat", func() {
		gPS2 = &S{}
		gXS2 = nil
		ps2 := &S{A: 9}
		var x int
		gPS2.Mat[ps2.A][gXS2[0]], x = fInt("global-mat"), 1
		_ = x
	})
	try("boxed-bin", func() {
		var ps *S
		var xs2 []int
		_ = &ps
		_ = &xs2
		ps.Xs[xs2[0]+1] = fInt("boxed-bin")
	})
	try("paren-mat", func() {
		ps := &S{}
		ps2 := &S{A: 9}
		var xs2 []int
		var x int
		(ps.Mat[ps2.A])[xs2[0]], x = fInt("paren-mat"), 1
		_ = x
	})
	try("complex-bin", func() {
		ps := &S{Cs: []complex128{1 + 2i}}
		var xs2 []int
		ps.Cs[xs2[0]+1] += fComplex("complex-bin")
	})
	try("deref-idx-bin", func() {
		var ps *S
		var xs2 []int
		*ps.PInts[xs2[0]+1] = fInt("deref-idx-bin")
	})
	try("multi-call-bin", func() {
		ps := &S{Xs: []int{1, 2}}
		var xs2 []int
		ps.Xs[fInt("mc1")+xs2[fInt("mc2")]] = fInt("mc3")
	})
}
`,
		[
			"rhs:mat-m",
			"mat-m runtime error: index out of range [9] with length 2",
			"rhs:mat-c",
			"mat-c runtime error: index out of range [9] with length 2",
			"rhs:aea-oob",
			"aea-oob runtime error: index out of range [9] with length 2",
			"rhs:sa-oob",
			"sa-oob runtime error: index out of range [9] with length 2",
			"rhs:mat-tuple",
			"mat-tuple runtime error: index out of range [9] with length 2",
			"rhs:p-mat-ok",
			"p-mat-val: 7 1",
			"p-mat-ok ok",
			"rhs:p-mat-nil",
			"p-mat-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:o-arr-ok",
			"o-arr-val: 7 1",
			"o-arr-ok ok",
			"rhs:o-arr-nil",
			"o-arr-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:pmat-oob",
			"pmat-oob runtime error: index out of range [9] with length 2",
			"rhs:mat-bin-inner",
			"mat-bin-inner runtime error: index out of range [9] with length 2",
			"rhs:mat-bin-outer",
			"mat-bin-outer runtime error: index out of range [9] with length 2",
			"rhs:bin-m",
			"bin-m runtime error: invalid memory address or nil pointer dereference",
			"rhs:bin-s",
			"bin-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:bin-s-nn",
			"bin-s-nn runtime error: index out of range [0] with length 0",
			"rhs:bin-m-nn",
			"bin-m-nn runtime error: index out of range [0] with length 0",
			"rhs:bin-c",
			"bin-c runtime error: invalid memory address or nil pointer dereference",
			"rhs:unary-s",
			"unary-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:conv-s",
			"conv-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:deref-bin-s",
			"deref-bin-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:div-s",
			"div-s runtime error: integer divide by zero",
			"rhs:map-bin-s",
			"map-bin-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:i32-bin-s",
			"i32-bin-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:parr-bin-s",
			"parr-bin-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:step-bin-s",
			"step-bin-s runtime error: invalid memory address or nil pointer dereference",
			"rhs:step-bin-ok",
			"step-bin-val: 7",
			"step-bin-ok ok",
			"rhs:plain-bin-s",
			"plain-bin-s runtime error: index out of range [0] with length 0",
			"rhs:lhs-call",
			"rhs:rhs-call",
			"lhs-call-bin runtime error: invalid memory address or nil pointer dereference",
			"rhs:lhs-idx",
			"rhs:rhs-idx",
			"lhs-idx-call-bin runtime error: index out of range [7] with length 0",
			"rhs:emb-val-bin",
			"emb-val-bin runtime error: invalid memory address or nil pointer dereference",
			"rhs:ta-field",
			"ta-field interface conversion: interface {} is nil, not *main.S",
			"aliased-bin-val: 99 10 77 30",
			"aliased-bin-ok ok",
			"rhs:cube-lvl1",
			"cube-lvl1 runtime error: index out of range [9] with length 2",
			"rhs:klit-nil",
			"klit-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:kcall",
			"rhs:krhs",
			"klit-call runtime error: index out of range [0] with length 0",
			"rhs:alias-step-bin",
			"alias-step-bin-val: 7 40",
			"alias-step-bin-ok ok",
			"rhs:co-ta-bin",
			"co-ta-bin runtime error: invalid memory address or nil pointer dereference",
			"rhs:fp-mat",
			"fp-mat runtime error: index out of range [9] with length 2",
			"rhs:gen-mat",
			"gen-mat runtime error: index out of range [9] with length 2",
			"rhs:gen-bin",
			"gen-bin runtime error: invalid memory address or nil pointer dereference",
			"rhs:global-mat",
			"global-mat runtime error: index out of range [9] with length 2",
			"rhs:boxed-bin",
			"boxed-bin runtime error: invalid memory address or nil pointer dereference",
			"rhs:paren-mat",
			"paren-mat runtime error: index out of range [9] with length 2",
			"rhs:complex-bin",
			"complex-bin runtime error: index out of range [0] with length 0",
			"rhs:deref-idx-bin",
			"deref-idx-bin runtime error: invalid memory address or nil pointer dereference",
			"rhs:mc1",
			"rhs:mc2",
			"rhs:mc3",
			"multi-call-bin runtime error: index out of range [7] with length 0",
			"",
		].join("\n"),
	);
});

test("short-circuit logical ops in LHS indices follow Go left-to-right evaluation and panic order", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type K2 struct {
	B bool
	X int
}

type S struct {
	mb  map[bool]int
	mk2 map[K2]int
	Xs  []int
}

func fInt(label string) int {
	fmt.Println("rhs:" + label)
	return 7
}

func twoInt(label string) (int, int) {
	fmt.Println("rhs:" + label)
	return 7, 1
}

func fBool(label string, v bool) bool {
	fmt.Println("bool:" + label)
	return v
}

func fAny(label string) any {
	fmt.Println("rhs:" + label)
	return 7
}

func fMap(label string) map[int]int {
	fmt.Println("rhs:" + label)
	return map[int]int{0: 7}
}

func try(name string, f func()) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(name, r)
		} else {
			fmt.Println(name, "ok")
		}
	}()
	f()
}

func main() {
	// 1. Short-circuit && / || are binary logical operations ordered before RHS calls (Go spec).
	try("sc-s", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[cond && xs2[0] > 0] = fInt("sc-s")
	})
	try("sc-m", func() {
		var ps *S
		var xs2 []int
		cond := true
		var x int
		ps.mb[cond && xs2[0] > 0], x = fInt("sc-m"), 1
		_ = x
	})
	try("sc-or-s", func() {
		var ps *S
		var xs2 []int
		cond := false
		ps.mb[cond || xs2[0] > 0] = fInt("sc-or-s")
	})
	try("sc-eq", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[(cond && xs2[0] > 0) == true] = fInt("sc-eq")
	})
	try("sc-left", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[xs2[0] > 0 && cond] = fInt("sc-left")
	})
	try("sc-klit", func() {
		var ps *S
		var xs2 []int
		ys := []int{0}
		cond := true
		ps.mk2[K2{B: cond && xs2[0] > 0, X: ys[0]}] = fInt("sc-klit")
	})

	// 2. When && / || short-circuits without panicking, RHS runs before ps nil check.
	try("sc-false-nil", func() {
		var ps *S
		var xs2 []int
		cond := false
		ps.mb[cond && xs2[0] > 0] = fInt("sc-false-nil")
	})
	try("sc-or-true-nil", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[cond || xs2[0] > 0] = fInt("sc-or-true-nil")
	})
	try("sc-const-nil", func() {
		var ps *S
		ps.mb[true && false] = fInt("sc-const-nil")
	})

	// 3. Mixed calls + panicking branches and nested && / ||.
	try("sc-call-t-panic", func() {
		var ps *S
		var xs2 []int
		ps.mb[fBool("L1", true) && xs2[0] > 0] = fInt("R1")
	})
	try("sc-call-f-nil", func() {
		var ps *S
		var xs2 []int
		ps.mb[fBool("L2", false) && xs2[0] > 0] = fInt("R2")
	})
	try("sc-or-call-t-nil", func() {
		var ps *S
		var xs2 []int
		ps.mb[fBool("L3", true) || xs2[0] > 0] = fInt("R3")
	})
	try("sc-or-call-f-panic", func() {
		var ps *S
		var xs2 []int
		ps.mb[fBool("L4", false) || xs2[0] > 0] = fInt("R4")
	})
	try("sc-panic-call", func() {
		var ps *S
		var xs2 []int
		ps.mb[xs2[0] > 0 && fBool("L5", true)] = fInt("R5")
	})
	try("sc-nested-short", func() {
		var ps *S
		var xs2 []int
		ps.mb[fBool("L6a", false) && (fBool("L6b", true) && xs2[0] > 0)] = fInt("R6")
	})
	try("sc-nested-panic", func() {
		var ps *S
		var xs2 []int
		ps.mb[fBool("L7a", true) && (fBool("L7b", true) && xs2[0] > 0)] = fInt("R7")
	})
	try("sc-nested-or-short", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[(cond && true) || (xs2[0] > 0)] = fInt("R8")
	})
	try("sc-nested-or-panic", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[(cond && false) || (xs2[0] > 0)] = fInt("R9")
	})
	try("sc-not", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[!(cond && xs2[0] > 0)] = fInt("R10")
	})

	// 4. Compound, tuple, for-post, comma-ok, and RHS integer div-by-zero in multi-assign.
	try("sc-compound", func() {
		var ps *S
		var xs2 []int
		cond := true
		ps.mb[cond && xs2[0] > 0] += fInt("R11")
	})
	try("sc-tuple", func() {
		var ps *S
		var xs2 []int
		cond := true
		var x int
		ps.mb[cond && xs2[0] > 0], x = twoInt("R12")
		_ = x
	})
	try("sc-forpost-nil", func() {
		var ps *S
		var xs2 []int
		cond := true
		for k := 0; k < 1; ps.mb[cond && xs2[0] > 0], k = fInt("R13"), k+1 {
		}
	})
	try("sc-cota-nil", func() {
		var ps *S
		var xs2 []int
		cond := true
		var ok bool
		ps.mb[cond && xs2[0] > 0], ok = fAny("R14").(int)
		_ = ok
	})
	try("sc-comap-nil", func() {
		var ps *S
		var xs2 []int
		cond := true
		var ok bool
		ps.mb[cond && xs2[0] > 0], ok = fMap("R15")[0]
		_ = ok
	})
	try("sc-rhs-divzero", func() {
		var ps *S
		var xs2 []int
		cond, cond2, z := false, true, 0
		var b bool
		ps.mb[cond && xs2[0] > 0], b = 1, cond2 && (1/z > 0)
		_ = b
	})
}
`,
		[
			"sc-s runtime error: index out of range [0] with length 0",
			"sc-m runtime error: index out of range [0] with length 0",
			"sc-or-s runtime error: index out of range [0] with length 0",
			"sc-eq runtime error: index out of range [0] with length 0",
			"sc-left runtime error: index out of range [0] with length 0",
			"sc-klit runtime error: index out of range [0] with length 0",
			"rhs:sc-false-nil",
			"sc-false-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:sc-or-true-nil",
			"sc-or-true-nil runtime error: invalid memory address or nil pointer dereference",
			"rhs:sc-const-nil",
			"sc-const-nil runtime error: invalid memory address or nil pointer dereference",
			"bool:L1",
			"sc-call-t-panic runtime error: index out of range [0] with length 0",
			"bool:L2",
			"rhs:R2",
			"sc-call-f-nil runtime error: invalid memory address or nil pointer dereference",
			"bool:L3",
			"rhs:R3",
			"sc-or-call-t-nil runtime error: invalid memory address or nil pointer dereference",
			"bool:L4",
			"sc-or-call-f-panic runtime error: index out of range [0] with length 0",
			"sc-panic-call runtime error: index out of range [0] with length 0",
			"bool:L6a",
			"rhs:R6",
			"sc-nested-short runtime error: invalid memory address or nil pointer dereference",
			"bool:L7a",
			"bool:L7b",
			"sc-nested-panic runtime error: index out of range [0] with length 0",
			"rhs:R8",
			"sc-nested-or-short runtime error: invalid memory address or nil pointer dereference",
			"sc-nested-or-panic runtime error: index out of range [0] with length 0",
			"sc-not runtime error: index out of range [0] with length 0",
			"sc-compound runtime error: index out of range [0] with length 0",
			"sc-tuple runtime error: index out of range [0] with length 0",
			"sc-forpost-nil runtime error: index out of range [0] with length 0",
			"sc-cota-nil runtime error: index out of range [0] with length 0",
			"sc-comap-nil runtime error: index out of range [0] with length 0",
			"sc-rhs-divzero runtime error: integer divide by zero",
			"",
		].join("\n"),
	);
});

test("short-circuit logical ops in LHS indices evaluate before RHS across all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type K2 struct {
	B bool
	X int
}

type S struct {
	mb  map[bool]int
	mk2 map[K2]int
}

func main() {
	// 1. Single assign: && / || evaluates before RHS call that mutates cond.
	{
		ps := &S{mb: map[bool]int{}}
		var xs2 []int
		cond := false
		ps.mb[cond && xs2[0] > 0] = func() int {
			cond = true
			fmt.Println("rhs:s-and")
			return 7
		}()
		fmt.Println("s-and:", ps.mb[false], ps.mb[true])
	}
	{
		ps := &S{mb: map[bool]int{}}
		var xs2 []int
		cond := true
		ps.mb[cond || xs2[0] > 0] = func() int {
			cond = false
			fmt.Println("rhs:s-or")
			return 8
		}()
		fmt.Println("s-or:", ps.mb[false], ps.mb[true])
	}
	// 2. Multi-assign and CompositeLit index with && before RHS call.
	{
		ps := &S{mb: map[bool]int{}}
		cond := true
		var x int
		ps.mb[cond && true], x = func() int {
			cond = false
			fmt.Println("rhs:m-and")
			return 9
		}(), 1
		fmt.Println("m-and:", ps.mb[false], ps.mb[true], x)
	}
	{
		ps := &S{mk2: map[K2]int{}}
		ys := []int{5}
		cond := false
		var xs2 []int
		ps.mk2[K2{B: cond && xs2[0] > 0, X: ys[0]}] = func() int {
			cond = true
			fmt.Println("rhs:klit")
			return 11
		}()
		fmt.Println("klit:", ps.mk2[K2{B: false, X: 5}], ps.mk2[K2{B: true, X: 5}])
	}
	// 3. for-post (callOnly): && / || evaluates before RHS call.
	{
		ps := &S{mb: map[bool]int{}}
		var xs2 []int
		cond := false
		for k := 0; k < 1; ps.mb[cond && xs2[0] > 0], k = func() int {
			cond = true
			fmt.Println("rhs:fp-and")
			return 12
		}(), k+1 {
		}
		fmt.Println("fp-and:", ps.mb[false], ps.mb[true])
	}
	{
		ps := &S{mb: map[bool]int{}}
		var xs2 []int
		cond := true
		for k := 0; k < 1; ps.mb[cond || xs2[0] > 0], k = func() int {
			cond = false
			fmt.Println("rhs:fp-or")
			return 13
		}(), k+1 {
		}
		fmt.Println("fp-or:", ps.mb[false], ps.mb[true])
	}
	// 4. Comma-ok map index and type assertion (callOnly): && evaluates before RHS call.
	{
		ps := &S{mb: map[bool]int{}}
		var xs2 []int
		cond := false
		var ok bool
		ps.mb[cond && xs2[0] > 0], ok = func() map[int]int {
			cond = true
			fmt.Println("rhs:comap")
			return map[int]int{0: 14}
		}()[0]
		fmt.Println("comap:", ps.mb[false], ps.mb[true], ok)
	}
	{
		ps := &S{mb: map[bool]int{}}
		var xs2 []int
		cond := false
		var ok bool
		ps.mb[cond && xs2[0] > 0], ok = func() any {
			cond = true
			fmt.Println("rhs:cota")
			return 15
		}().(int)
		fmt.Println("cota:", ps.mb[false], ps.mb[true], ok)
	}
}
`,
		[
			"rhs:s-and",
			"s-and: 7 0",
			"rhs:s-or",
			"s-or: 0 8",
			"rhs:m-and",
			"m-and: 0 9 1",
			"rhs:klit",
			"klit: 11 0",
			"rhs:fp-and",
			"fp-and: 12 0",
			"rhs:fp-or",
			"fp-or: 0 13",
			"rhs:comap",
			"comap: 14 0 true",
			"rhs:cota",
			"cota: 15 0 true",
			"",
		].join("\n"),
	);
});
