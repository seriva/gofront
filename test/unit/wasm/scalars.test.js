// test/unit/wasm/scalars.test.js
// Tests for Phase 3b: scalar types, arithmetic, shifts, and control flow in WASM vs JS-strict.

import {
	assert,
	assertEqual,
	assertProgramOutput,
	assertWasmProgramOutput,
	compileHybrid,
	compileWasm,
	instantiateWasm,
	runProgram,
	runWasm,
	section,
	test,
} from "../helpers.js";

section("WASM Scalars — Arithmetic & Parity");

test("i32 and i64 arithmetic parity (WASM == JS-strict)", () => {
	const src = `
package main

func Add32(a, b int32) int32 { return a + b }
func Sub32(a, b int32) int32 { return a - b }
func Mul32(a, b int32) int32 { return a * b }

func Add64(a, b int64) int64 { return a + b }
func Sub64(a, b int64) int64 { return a - b }
func Mul64(a, b int64) int64 { return a * b }

func Main() {
    println("add32:", Add32(100, 200))
    println("sub32:", Sub32(50, 100))
    println("mul32:", Mul32(12, 12))
    println("add64:", Add64(1000, 2000))
}
`;

	const hybrid = compileHybrid(src);
	hybrid.run("Main");
});

test("Narrow integer wrap: int8(127) + 1 == -128 and uint8 wrap", () => {
	const src = `
package main

func WrapInt8(a int8) int8 {
    return a + 1
}

func WrapUint8(a uint8) uint8 {
    return a + 1
}

func WrapInt16(a int16) int16 {
    return a + 1
}

func Main() {
    println("int8:", WrapInt8(127))
    println("uint8:", WrapUint8(255))
    println("int16:", WrapInt16(32767))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "int8: -128\nuint8: 0\nint16: -32768");
});

test("Float32 and Float64 arithmetic parity", () => {
	const src = `
package main

func FloatOps(a, b float64) float64 {
    return (a * b) - (a / b) + 0.5
}

func Main() {
    println("float:", FloatOps(10.0, 4.0))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "float: 38");
});

section("WASM Scalars — Go Shift Semantics");

test("Shifts >= operand width yield 0 or -1", () => {
	const src = `
package main

func Shl32(a, s int32) int32 { return a << s }
func Shr32Pos(a, s int32) int32 { return a >> s }
func Shr32Neg(a, s int32) int32 { return a >> s }
func Shr32Unsigned(a, s uint32) uint32 { return a >> s }

func Main() {
    println("shl32 >= 32:", Shl32(1, 35))
    println("shr32 pos >= 32:", Shr32Pos(100, 32))
    println("shr32 neg >= 32:", Shr32Neg(-100, 40))
    println("shr32 unsigned >= 32:", Shr32Unsigned(100, 32))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(
		res.output,
		"shl32 >= 32: 0\nshr32 pos >= 32: 0\nshr32 neg >= 32: -1\nshr32 unsigned >= 32: 0",
	);
});

section("WASM Scalars — Control Flow & Loops");

test("For loop with break, continue and accumulator", () => {
	const src = `
package main

func SumEvens(n int32) int32 {
    var sum int32 = 0
    for i := int32(1); i <= n; i++ {
        if i % 2 != 0 {
            continue
        }
        if i > 20 {
            break
        }
        sum += i
    }
    return sum
}

func Main() {
    println("sumEvens(10):", SumEvens(10))
    println("sumEvens(30):", SumEvens(30))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "sumEvens(10): 30\nsumEvens(30): 110");
});

test("Short-circuiting boolean logical operators (&&, ||, !)", () => {
	const src = `
package main

func Logic(a, b bool) bool {
    return (a && b) || (!a && !b)
}

func Main() {
    println("tt:", Logic(true, true))
    println("tf:", Logic(true, false))
    println("ff:", Logic(false, false))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "tt: true\ntf: false\nff: true");
});

section("WASM Scalars — Compound Operations & Branch Conditions");

test("Compound operators /=, %=, <<=, >>= and 0x0B return", () => {
	const src = `
package main

func Compound(x int32) int32 {
    x += 10
    x *= 2
    x /= 3
    x %= 5
    x <<= 2
    x >>= 1
    return x
}

func Return11() int32 {
    return 11
}

func Main() {
    println("compound:", Compound(5))
    println("ret11:", Return11())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "compound: 0\nret11: 11");
});

test("Float64 and Int64 comparison in if condition", () => {
	const src = `
package main

func CmpFloat(x float64) bool {
    if x > 10.5 {
        return true
    }
    return false
}

func CmpInt64(x int64) bool {
    if x > 1000 {
        return true
    }
    return false
}

func Main() {
    println("f_true:", CmpFloat(20.0))
    println("f_false:", CmpFloat(5.0))
    println("i64_true:", CmpInt64(2000))
    println("i64_false:", CmpInt64(500))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(
		res.output,
		"f_true: true\nf_false: false\ni64_true: true\ni64_false: false",
	);
});

test("Multi-value return unpacking and package globals", () => {
	const src = `
package main

var counter int32 = 10

func Next(step int32) (int64, int8) {
    counter += step
    return int64(counter), int8(counter)
}

func Main() {
    a, b := Next(6)
    println("multi:", a, b)
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "multi: 16 16");
});

test("Unary negation stack balance in if-else and loop", () => {
	const src = `
package main

func DiffStack(cond bool, x int32) int32 {
    var res int32 = 0
    if cond {
        res = -x
    } else {
        res = x
    }
    return res
}

func LoopNeg(n int32) int32 {
    var res int32 = 0
    for i := int32(0); i < n; i++ {
        res = -i
    }
    return res
}

func Main() {
    println("neg_t:", DiffStack(true, 42))
    println("neg_f:", DiffStack(false, 42))
    println("loop_neg:", LoopNeg(5))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "neg_t: -42\nneg_f: 42\nloop_neg: -4");
});

test("Unary negation evaluates operand side-effects exactly once", () => {
	const src = `
package main

var count int32 = 0

func Inc() int32 {
    count++
    return 10
}

func TestNeg() int32 {
    _ = -Inc()
    return count
}

func Main() {
    println("count:", TestNeg())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "count: 1");
});

test("Function with returns only inside if-else branches", () => {
	const src = `
package main

func BranchReturn(cond bool) int32 {
    if cond {
        return 100
    } else {
        return 200
    }
}

func Main() {
    println("br1:", BranchReturn(true))
    println("br2:", BranchReturn(false))
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "br1: 100\nbr2: 200");
});

test("Labeled loop break terminates outer loop", () => {
	const src = `
package main

func LabeledBreak() int32 {
    var c int32 = 0
Outer:
    for i := int32(0); i < 5; i++ {
        for j := int32(0); j < 5; j++ {
            c++
            if j == 2 {
                break Outer
            }
        }
    }
    return c
}

func Main() {
    println("labeled:", LabeledBreak())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "labeled: 3");
});

test("Package globals initialized with negative numbers", () => {
	const src = `
package main

var NegInt int32 = -42
var NegFloat float64 = -3.5

func Main() {
    println("neg_int:", NegInt)
    println("neg_float:", NegFloat)
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "neg_int: -42\nneg_float: -3.5");
});

section("WASM Globals — Caching & Init Order (v1.5.1 Task 5)");

test("Global reassigned in a callee is not cached: caller observes mutation across callee call", () => {
	const src = `
package main

var counter int32 = 10

func Increment() {
    counter++
}

func TestCaller() int32 {
    a := counter
    Increment()
    b := counter
    return a + b
}

func Main() {
    println("sum:", TestCaller())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "sum: 21");
});

test("Never-assigned global is cached in local at function entry", () => {
	const src = `
package main

var scratch int32 = 42

func UseScratch() int32 {
    a := scratch
    b := scratch
    return a + b
}

func Main() {
    println("cached:", UseScratch())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "cached: 84");
});

test("Init-order case: function called from package var initializer reads globals without stale cache", () => {
	const src = `
package main

var seed int32 = 100
var computed int32 = initCompute()

func initCompute() int32 {
    return seed + 23
}

func Main() {
    println("computed:", computed)
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "computed: 123");
});

test("Init-order case: helper called from func init() reads updated global", () => {
	const src = `
package main

var config int32 = 0
var result int32 = 0

func init() {
    config = 50
    setup()
}

func setup() {
    result = config
}

func Main() {
    println("result:", result)
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "result: 50");
});

test("Scratch struct global: field mutation preserves cached reference", () => {
	const src = `
package main

type Vec struct {
    X float32
    Y float32
}

func (v *Vec) Set(x, y float32) {
    v.X = x
    v.Y = y
}

func (v *Vec) Sum() float32 {
    return v.X + v.Y
}

var scratch Vec

func Compute() float32 {
    scratch.Set(3.0, 4.0)
    return scratch.Sum()
}

func Main() {
    println("sum:", Compute())
}
`;

	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.output, "sum: 7");
});

test("Closures and trampolines cache only the globals their own body reads", () => {
	const src = `
package main

type V struct{ X float64 }

var inClosure = &V{X: 2}
var inRoot = &V{X: 3}
var alsoRoot = &V{X: 4}

func Main() float64 {
    f := func() float64 { return inClosure.X }
    return f() + inRoot.X + alsoRoot.X
}
`;
	const { wat } = compileWasm(src, { emitWat: true });
	const funcBody = (name) => {
		const re = new RegExp(
			`\\(func \\$f\\d+ \\(export "${name.replace(/\$/g, "\\$")}"\\)[\\s\\S]*?\\n  \\)`,
		);
		return wat.match(re)?.[0] ?? "";
	};
	const count = (body) => (body.match(/global\.get/g) ?? []).length;
	assertEqual(count(funcBody("Main")), 2);
	assertEqual(count(funcBody("_closure$1")), 1);
	assertEqual(count(funcBody("_tramp$Main")), 0);

	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 9);
	assertEqual(wasmRes, jsRes);
});

section("WASM Scalars — min/max builtins (Task 0.11)");

test("min/max over ints fold left and pick the extreme", () => {
	const src = `
package main

func Main() {
    a, b, c := 3, 1, 2
    println(min(a, b, c), max(a, b, c))
    var x int32 = -7
    println(min(x, 4), max(x, 4))
    var u uint8 = 200
    println(min(u, 10), max(u, 10))
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.output, "1 3\n-7 4\n10 200");
});

test("min/max over int64 extremes compare signed and unsigned correctly", () => {
	const src = `
package main

import "math"

func Main() {
    var lo int64 = math.MinInt64
    var hi int64 = math.MaxInt64
    println(min(lo, hi) == lo, max(lo, hi) == hi, min(hi, lo, 0) == lo)
    var big uint64 = 9223372036854775808
    var one uint64 = 1
    println(max(one, big) == big, min(one, big) == one)
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.output, "true true true\ntrue true");
	const { wasm, stringTable } = compileWasm(`
package main

import "math"

func Main() {
    var lo int64 = math.MinInt64
    var hi int64 = math.MaxInt64
    println(min(lo, hi), max(lo, hi))
}
`);
	const { exports, lines } = runWasm(wasm, { stringTable });
	exports.Main();
	assertEqual(lines.join("\n"), "-9223372036854775808 9223372036854775807");
});

test("min/max over floats: NaN wins, min(-0, 0) is -0", () => {
	const src = `
package main

func Main() {
    var z32 float32
    nan := z32 / z32
    println(min(nan, 1) != min(nan, 1), max(float32(2), nan) != max(float32(2), nan))
    var z float64
    nz := -z
    println(1/min(nz, z) < 0, 1/min(z, nz) < 0, 1/max(nz, z) > 0)
    var f float32 = 1.5
    println(min(f, 2.5, 0.5), max(f, 2))
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.output, "true true\ntrue true true\n0.5 2");
});

test("min/max over strings, one argument and mixed untyped constants", () => {
	const src = `
package main

func Main() {
    s, t := "b", "a"
    println(min(s, t), max(s, t), min("b", "a"), max(s, t, "c"))
    n := 42
    println(min(n), max(n))
    var f float64 = 2.5
    println(min(f, 3), max(1, f, 2), min(1, 2.5, f))
    var i int64 = 5
    println(min(9, i), max(9, i))
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.output, "a b a c\n42 42\n2.5 2.5 1\n5 9");
});

test("min/max on a type parameter that includes strings (review M1)", () => {
	const src = `
package main

type Ordered interface{ ~int | ~float64 | ~string }

func Mn[T Ordered](a, b T) T { return min(a, b) }
func Mx[T Ordered](a, b T) T { return max(a, b) }
func Mn1[T Ordered](a T) T { return min(a) }

func Main() {
    println(Mn("b", "a"), Mx("b", "a"), Mn(3, 2), Mx(1.5, 2.5))
    z := 0.0
    n := z / z
    println(Mn(n, 1.0) != Mn(n, 1.0), Mx(1.0, n) != Mx(1.0, n))
    println(Mn1("z"), Mn1(7))
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.output, "a b 2 2.5\ntrue true\nz 7");
});

test("min/max mixing a typed integer with an untyped float constant (review M5)", () => {
	const src = `
package main

func Main() {
    x := 3
    println(min(x, 2.0))
    var y int64 = 3
    println(max(y, 1e3))
    var z int32
    println(min(2.0, z))
    var w int = 2.0
    a := []int{1, 2, 3}
    println(w, a[2.0])
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.output, "2\n1000\n0\n2 3");
});

test("integral float constant inside a conversion stays exact in WASM (review M4)", () => {
	const src = `
package main

func Main() {
    x := int64(1e18 + 1)
    println(x)
}
`;
	const { wasm, stringTable } = compileWasm(src);
	const { exports, lines } = runWasm(wasm, { stringTable });
	exports.Main();
	assertEqual(lines.join("\n"), "1000000000000000001");
});

test("constant conversions to float and complex types keep the folded value", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F float64

func emit(x float64) { fmt.Println(x) }

func main() {
	fmt.Println(float64(1 << 64))
	fmt.Println(float64(1 << 63))
	fmt.Println(float64(1e20))
	fmt.Println(float64(100000000000000000000))
	fmt.Println(float32(1 << 40))
	fmt.Println(complex128(1 << 64))
	fmt.Println(F(1 << 64))
	const c = 1 << 64
	fmt.Println(float64(c))
	var f float64 = 1 << 64
	fmt.Println(f)
	emit(1 << 64)
	fmt.Println(complex64(1 << 40))
	fmt.Println(int64(1 << 62), int64(1e18 + 1))
}
`,
		`1.8446744073709552e+19
9.223372036854776e+18
1e+20
1e+20
1.0995116e+12
(1.8446744073709552e+19+0i)
1.8446744073709552e+19
1.8446744073709552e+19
1.8446744073709552e+19
1.8446744073709552e+19
(1.0995116e+12+0i)
4611686018427387904 1000000000000000001
`,
	);
});

section(
	"WASM Constants — local constants, mixed-width compares, complex results",
);

test("local constants, untyped constant operands and bool constants match Go", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Color int
type Name string

const (
	pa = iota * 10
	pb
)
const pk = 5
const pb2 = true

func main() {
	s := "\xe0\xa0\x80z"
	i := 0
	var c rune = 0xd000
	fmt.Println(c <= rune(s[i+1]) && rune(s[i+1]) < 0xe000)
	var b byte = 200
	var r rune = 200
	var u16 uint16 = 65535
	var i8 int8 = -1
	var u32 uint32 = 1 << 31
	var i64 int64 = -5
	var u64 uint64 = 5
	fmt.Println(b == 200, int(b) == int(r), rune(b) == r, uint32(u16) < u32, int64(i8) < i64, u64 > 4, r >= 128 && r < 256, b > 127)
	fmt.Println(rune(s[i]) >= 0xe0, s[i] == 0xe0, s[1] < 0xc0, 'a' < rune(s[3]), rune(s[3]) == 'z', s[3] == 'z', 'z' >= rune(s[3]), 0x7f < s[2])
	fmt.Println(i8 < 0, u16 > 60000, u32 > 1<<30, i64 < 0, uint8(i8) == 255, uint16(i8) == 65535)
	const (
		pa = iota + 1
		pb
		pc
	)
	fmt.Println(pa, pb, pc)
	{
		const pk = "shadow"
		fmt.Println(pk)
	}
	fmt.Println(pk, pb2)
	{
		pk := 9
		fmt.Println(pk)
	}
	const f32 float32 = 1.5
	const cr rune = 'x'
	const bb = true
	const col Color = 3
	const nm Name = "nm"
	const big = 1 << 40
	const fl = 2.5
	const ratio = fl * 2
	var f float64 = 3
	fmt.Println(f32, cr, bb, !bb, col, nm, big, fl, ratio, f*fl, f/2, f*big, float32(f)*f32, string(cr), col+1, nm+"x")
	fn := func() float64 { return fl * 2 }
	fmt.Println(fn(), func() int { return big >> 38 }(), func() bool { return bb }())
	var x8 uint8 = 250
	const inc = 10
	x8 += inc
	fmt.Println(x8, x8+inc, x8*2)
	for i := 0; i < 3; i++ {
		const lc = 100
		fmt.Println(lc + i)
	}
	const th float64 = 1 << 30
	fmt.Println(th/(1<<30), th)
	const e = 'a' + 1
	fmt.Println(e, string(rune(e)))
	const str = "hello"
	const L = len(str)
	var arr [L]int
	fmt.Println(len(arr), L, str[1], str+"!")
}
`,
		`false
true true true true false true true true
true true true true true true true true
true true true true true true
1 2 3
shadow
5 true
9
1.5 120 true false 3 nm 1099511627776 2.5 5 7.5 1.5 3.298534883328e+12 4.5 x 4 nmx
5 4 true
4 14 8
100
101
102
1 1.073741824e+09
98 b
5 5 101 hello!
`,
	);
});

test("an untyped constant converts to a complex result", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func f() complex128 { return 1 }
func g() complex64  { return 2.5 }
func h() (complex128, int) { return 3, 4 }

func main() {
	fmt.Println(f(), g())
	fmt.Println(h())
}
`,
		`(1+0i) (2.5+0i)
(3+0i) 4
`,
	);
});

section("WASM Scalars — builtin print and println");

test("println prints a uint32 above the int32 range unsigned", () => {
	const o = compileHybrid(`package main
func Main() { println(uint32(4000000000)) }`).run("Main").output;
	assertEqual(o, "4000000000");
});

test("println prints narrow unsigned operands and mixed operands with spaces", () => {
	const o = compileHybrid(`package main
func Main() {
	var b uint8 = 200
	var s uint16 = 65535
	println(b, s, uint32(4294967295), "x", true)
}`).run("Main").output;
	assertEqual(o, "200 65535 4294967295 x true");
});

test("println prints a uint64 above the int64 range unsigned", () => {
	const src = `package main
func Main() { println(uint64(18446744073709551615)) }`;
	const { wasm, stringTable } = compileWasm(src);
	const lines = [];
	const { exports } = instantiateWasm(wasm, {
		stringTable,
		stdout: (m) => lines.push(m),
	});
	exports.Main();
	assertEqual(lines.join("\n"), "18446744073709551615");
});

test("print writes its operands without separators", () => {
	const o = compileHybrid(`package main
func Main() {
	print("a", "b", 1, 2)
	println()
}`).run("Main").output;
	assertEqual(o, "ab12");
});

test("print followed by println keeps the println spacing", () => {
	const o = compileHybrid(`package main
func Main() {
	print("a", "b")
	println("c", 1)
	println("d", "e")
}`).run("Main").output;
	assertEqual(o, "abc 1\nd e");
});

test("wasm println of a nil slice, a nil error and a complex print Go shapes", async () => {
	await assertWasmProgramOutput(
		`package main
func main() {
	var ns []int
	var e error
	println(ns)
	println(e)
	println(complex(1, 2))
	println(complex(1, -2))
}`,
		"[0/0]0x0\n(0x0,0x0)\n(1+2i)\n(1-2i)\n",
	);
});

test("wasm println of a pointer prints its id, the same pointer the same id", async () => {
	const src = `package main
type P struct { X int }
func main() {
	p := new(P)
	q := new(P)
	println(p)
	println(p)
	println(q)
}`;
	const lines = (await runProgram(src, { target: "wasm" })).trim().split("\n");
	assert(
		/^0x[0-9a-f]+$/.test(lines[0]),
		`pointer line ${JSON.stringify(lines[0])}`,
	);
	assertEqual(lines[0], lines[1], "same pointer twice");
	assert(lines[0] !== lines[2], "different pointers differ");
});

test("wasm println of a slice, a map, a func and an any print ids", async () => {
	const src = `package main
func main() {
	s := []int{1}
	m := map[int]int{1: 2}
	f := func() {}
	var a any = "x"
	println(s)
	println(m)
	println(f)
	println(a)
}`;
	const lines = (await runProgram(src, { target: "wasm" })).trim().split("\n");
	assert(
		/^\[1\/1\]0x[0-9a-f]+$/.test(lines[0]),
		`slice line ${JSON.stringify(lines[0])}`,
	);
	assert(
		/^0x[0-9a-f]+$/.test(lines[1]),
		`map line ${JSON.stringify(lines[1])}`,
	);
	assert(
		/^0x[0-9a-f]+$/.test(lines[2]),
		`func line ${JSON.stringify(lines[2])}`,
	);
	assert(
		/^\(0x[0-9a-f]+,0x[0-9a-f]+\)$/.test(lines[3]),
		`any line ${JSON.stringify(lines[3])}`,
	);
});

test("wasm print of a number and a pointer has no separators", async () => {
	const src = `package main
type P struct { X int }
func main() {
	p := new(P)
	print(1, p)
	println()
}`;
	const out = await runProgram(src, { target: "wasm" });
	assert(/^10x[0-9a-f]+\n$/.test(out), `print line ${JSON.stringify(out)}`);
});

test("wasm println of interface values prints non-zero type ids and 0x0 value word for typed nils", async () => {
	const src = `package main
type S struct { X int }
func main() {
	var nilAny any
	var p *int
	var aNilPtr any = p
	n := 5
	var aPtr any = &n
	var aInt any = 42
	var aStr any = "hi"
	var aStruct any = S{1}
	var ns []int
	var aNilSlice any = ns
	println(nilAny)
	println(aNilPtr)
	println(aPtr)
	println(aInt)
	println(aStr)
	println(aStruct)
	println(aNilSlice)
}`;
	const lines = (await runProgram(src, { target: "wasm" })).trim().split("\n");
	assertEqual(lines[0], "(0x0,0x0)");
	// Typed nil *int: non-zero type id, zero value word; non-nil *int shares type id.
	const mNilPtr = /^\((0x[1-9a-f][0-9a-f]*),0x0\)$/.exec(lines[1]);
	assert(mNilPtr, `typed nil *int: ${JSON.stringify(lines[1])}`);
	const mPtr = /^\((0x[1-9a-f][0-9a-f]*),0x[1-9a-f][0-9a-f]*\)$/.exec(lines[2]);
	assert(mPtr, `non-nil *int: ${JSON.stringify(lines[2])}`);
	assertEqual(mNilPtr[1], mPtr[1]);
	// Boxed int, string, struct all carry non-zero type ids.
	assert(
		/^\(0x[1-9a-f][0-9a-f]*,0x[1-9a-f][0-9a-f]*\)$/.test(lines[3]),
		`int in any: ${JSON.stringify(lines[3])}`,
	);
	assert(
		/^\(0x[1-9a-f][0-9a-f]*,0x0\)$/.test(lines[4]),
		`string in any: ${JSON.stringify(lines[4])}`,
	);
	assert(
		/^\(0x[1-9a-f][0-9a-f]*,0x[1-9a-f][0-9a-f]*\)$/.test(lines[5]),
		`struct in any: ${JSON.stringify(lines[5])}`,
	);
	// Nil slice in any: non-zero type id, zero value word.
	assert(
		/^\(0x[1-9a-f][0-9a-f]*,0x0\)$/.test(lines[6]),
		`nil slice in any: ${JSON.stringify(lines[6])}`,
	);
});

test("untyped constant / and % with an unsigned right operand divide unsigned", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	n := int32(10)
	fmt.Println((1<<31)%uint32(n), (1<<31)/uint32(n))
	m := int64(10)
	fmt.Println((1<<63)%uint64(m), (1<<63)/uint64(m))
}
`,
		"8 214748364\n8 922337203685477580\n",
	);
});

section("WASM Scalars — package-level float globals with integer literals");

test("package-level float variables take int, rune, parenthesised and defined-type literals", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type F float64

var f float64 = 1
var g float64 = -1
var h float64 = 'a'
var p float64 = (1)
var q float32 = 1
var x F = 1
var y float64 = 2.5
var z float32 = -2.5
var r F = (3)

func main() { fmt.Println(f, g, h, p, q, x, y, z, r) }
`,
		"1 -1 97 1 1 1 2.5 -2.5 3\n",
	);
});

test("package-level initializers that are not literals keep their declared type", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func foo() int { return 4 }

var a any = foo()
var b any = 2 + 3
var c complex128 = 1 + 2
var d float64 = 1 << 3
var e int = 1_000

func main() { fmt.Println(a, b, c, d, e) }
`,
		"4 5 (3+0i) 8 1000\n",
	);
});

section("WASM Scalars — string(int64) out-of-range conversion");

test("string(int64/int/uint64/uintptr) maps out-of-range values to U+FFFD (F128, S-wb17)", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	var i64 int64 = 0x100000041
	var i int = 0x100000041
	var u64 uint64 = 0x100000041
	var up uintptr = 0x100000041
	var zeroWrap int64 = 0x100000000
	var neg int64 = -1
	var u32 uint32 = 0xffffffff
	var ok int64 = 0x41

	fmt.Println(string(i64), string(i), string(u64), string(up))
	fmt.Println(string(zeroWrap), string(neg), string(u32))
	fmt.Println(string(rune(i64)), string(ok))
}
`,
		"\uFFFD \uFFFD \uFFFD \uFFFD\n\uFFFD \uFFFD \uFFFD\nA A\n",
	);
});

section("WASM Scalars — compound and inc/dec assignment targets");

test("++/--/+= on local, package var over int8, uint16, int64, float32", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

var g int8 = 126

func main() {
	a := int8(126)
	a++
	fmt.Println("a++:", a)
	a++
	fmt.Println("a++wrap:", a)
	a--
	fmt.Println("a--:", a)
	a += 1
	fmt.Println("a+=1:", a)

	g++
	fmt.Println("g++:", g)
	g--
	fmt.Println("g--:", g)

	u := uint16(65535)
	u++
	fmt.Println("u++:", u)
	u--
	fmt.Println("u--:", u)

	i := int64(5)
	i++
	i += 10
	i--
	fmt.Println("i:", i)

	f := float32(1.5)
	f++
	f += 0.5
	f--
	fmt.Println("f:", f)
}
`,
		"a++: 127\na++wrap: -128\na--: 127\na+=1: -128\ng++: 127\ng--: 126\nu++: 0\nu--: 65535\ni: 15\nf: 2\n",
	);
});

test("++ on a boxed (closure-captured, mutated) local", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	b := int8(126)
	f := func() int8 { b++; return b }
	fmt.Println("f():", f())
	b++
	fmt.Println("b++:", b)
}
`,
		"f(): 127\nb++: -128\n",
	);
});

test("++/--/+= on struct field, field through pointer, map/slice/array element and *p scalar", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type S struct {
	F int8
}

func main() {
	var s S
	s.F = 126
	s.F++
	fmt.Println("s.F++:", s.F)
	s.F++
	fmt.Println("s.F++wrap:", s.F)

	p := &s
	p.F--
	fmt.Println("p.F--:", p.F)

	m := make(map[string]int8)
	m["x"] = 126
	m["x"]++
	fmt.Println("m++:", m["x"])

	sl := make([]int8, 1)
	sl[0] = 126
	sl[0]++
	fmt.Println("sl++:", sl[0])

	var arr [2]uint16
	arr[0] = 65535
	arr[0]++
	fmt.Println("arr++:", arr[0])

	x := int8(5)
	q := &x
	*q++
	fmt.Println("*q++:", x)
}
`,
		"s.F++: 127\ns.F++wrap: -128\np.F--: 127\nm++: 127\nsl++: 127\narr++: 0\n*q++: 6\n",
	);
});

test("++ on shared.Int8 and shared.Float32 elements", async () => {
	await assertWasmProgramOutput(
		`//gofront:target wasm
package main

import (
	"fmt"

	"gofront/shared"
)

var ib = shared.NewInt8(4)
var fb = shared.NewFloat32(4)

func main() {
	ib[0] = 126
	ib[0]++
	fmt.Println("ib++:", ib[0])
	ib[0]++
	fmt.Println("ib++wrap:", ib[0])

	fb[0] = 1.5
	fb[0]++
	fmt.Println("fb++:", fb[0])
}
`,
		"ib++: 127\nib++wrap: -128\nfb++: 2.5\n",
	);
});

test("/= and <<= and >>= and %= on local and boxed local", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	x := 10
	x /= 3
	fmt.Println("x/=", x)
	x <<= 2
	fmt.Println("x<<=", x)
	x >>= 1
	fmt.Println("x>>=", x)
	x %= 4
	fmt.Println("x%=", x)

	b := 10
	f := func() int { b /= 3; return b }
	fmt.Println("f():", f())
	b <<= 2
	fmt.Println("b<<=", b)
}
`,
		"x/= 3\nx<<= 12\nx>>= 6\nx%= 2\nf(): 3\nb<<= 12\n",
	);
});
