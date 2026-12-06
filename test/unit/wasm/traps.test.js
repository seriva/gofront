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
