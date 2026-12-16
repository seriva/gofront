// GoFront test suite — TypedArray and sized numeric types (Phase 1)

import {
	BASIC_TYPES,
	BYTE,
	FLOAT32,
	FLOAT64,
	INT,
	INT8,
	INT16,
	INT32,
	isTypedArraySlice,
	STRING,
	typedArrayConstructorForElem,
	UINT,
	UINT8,
	UINT16,
	UINT32,
} from "../../../src/typechecker/types.js";
import {
	assert,
	assertEqual,
	assertErrorContains,
	compile,
	runJs,
	section,
	test,
} from "../helpers.js";

section("TypedArrays & Sized Numeric Types (Phase 1)");

test("BASIC_TYPES maps sized types to distinct singletons", () => {
	assertEqual(BASIC_TYPES.float32, FLOAT32);
	assertEqual(BASIC_TYPES.float64, FLOAT64);
	assertEqual(BASIC_TYPES.uint8, UINT8);
	assertEqual(BASIC_TYPES.byte, UINT8);
	assertEqual(BASIC_TYPES.int8, INT8);
	assertEqual(BASIC_TYPES.int16, INT16);
	assertEqual(BASIC_TYPES.uint16, UINT16);
	assertEqual(BASIC_TYPES.int32, INT32);
	assertEqual(BASIC_TYPES.uint32, UINT32);
});

test("typedArrayConstructorForElem maps all sized numeric types", () => {
	assertEqual(typedArrayConstructorForElem(FLOAT32), "Float32Array");
	assertEqual(typedArrayConstructorForElem(FLOAT64), null);
	assertEqual(typedArrayConstructorForElem(UINT8), "Uint8Array");
	assertEqual(typedArrayConstructorForElem(BYTE), "Uint8Array");
	assertEqual(typedArrayConstructorForElem(INT8), "Int8Array");
	assertEqual(typedArrayConstructorForElem(UINT16), "Uint16Array");
	assertEqual(typedArrayConstructorForElem(INT16), "Int16Array");
	assertEqual(typedArrayConstructorForElem(UINT32), "Uint32Array");
	assertEqual(typedArrayConstructorForElem(INT32), "Int32Array");

	// Non-TypedArray types return null
	assertEqual(typedArrayConstructorForElem(INT), null);
	assertEqual(typedArrayConstructorForElem(UINT), null);
	assertEqual(typedArrayConstructorForElem(STRING), null);
	assertEqual(typedArrayConstructorForElem(null), null);
});

test("isTypedArraySlice recognizes only sized numeric slice types", () => {
	const makeSlice = (elem) => ({ kind: "slice", elem });

	assert(isTypedArraySlice(makeSlice(FLOAT32)));
	assert(!isTypedArraySlice(makeSlice(FLOAT64)));
	assert(isTypedArraySlice(makeSlice(UINT8)));
	assert(isTypedArraySlice(makeSlice(BYTE)));
	assert(isTypedArraySlice(makeSlice(INT8)));
	assert(isTypedArraySlice(makeSlice(UINT16)));
	assert(isTypedArraySlice(makeSlice(INT16)));
	assert(isTypedArraySlice(makeSlice(UINT32)));
	assert(isTypedArraySlice(makeSlice(INT32)));

	// Non-TypedArray slices return false
	assert(!isTypedArraySlice(makeSlice(INT)));
	assert(!isTypedArraySlice(makeSlice(UINT)));
	assert(!isTypedArraySlice(makeSlice(STRING)));
	assert(!isTypedArraySlice(FLOAT32));
	assert(!isTypedArraySlice(null));
});

test("type error when assigning []float32 to []float64", () => {
	const { errors } = compile(`package main
func main() {
	var a []float32
	var b []float64 = a
	_ = b
}`);
	assertErrorContains(
		errors,
		"(variable of type []float32) as []float64 value",
	);
});

test("type error when assigning []float64 to []float32", () => {
	const { errors } = compile(`package main
func main() {
	var a []float64
	var b []float32 = a
	_ = b
}`);
	assertErrorContains(
		errors,
		"(variable of type []float64) as []float32 value",
	);
});

test("type error when assigning []uint8 to []int32", () => {
	const { errors } = compile(`package main
func main() {
	var a []uint8
	var b []int32 = a
	_ = b
}`);
	assertErrorContains(errors, "(variable of type []uint8) as []int32 value");
});

test("type error when assigning []int to []int32", () => {
	const { errors } = compile(`package main
func main() {
	var a []int
	var b []int32 = a
	_ = b
}`);
	assertErrorContains(errors, "(variable of type []int) as []int32 value");
});

test("[]byte and []uint8 are interchangeable", () => {
	const { errors } = compile(`package main
func main() {
	var a []byte
	var b []uint8 = a
	var c []byte = b
	_ = c
}`);
	assertEqual(errors.length, 0);
});

test("untyped constants assign cleanly to sized numeric types", () => {
	const { errors } = compile(`package main
func main() {
	var f32 float32 = 1.25
	var f64 float64 = 3.14159
	var u8 uint8 = 255
	var b byte = 128
	var i8 int8 = -12
	var u16 uint16 = 50000
	var i16 int16 = -30000
	var u32 uint32 = 4000000
	var i32 int32 = -2000000
	_ = f32
	_ = f64
	_ = u8
	_ = b
	_ = i8
	_ = u16
	_ = i16
	_ = u32
	_ = i32
}`);
	assertEqual(errors.length, 0);
});

section("First-Class TypedArray Slices & Sub-slicing (Phase 3)");

test("make([]float32, n) emits new Float32Array(n)", () => {
	const { js, errors } = compile(`package main
func main() {
	buf := make([]float32, 16)
	println(len(buf))
}`);
	assertEqual(errors.length, 0);
	assert(
		js.includes("new Float32Array(16)"),
		"should emit new Float32Array(16)",
	);
	assertEqual(runJs(js), "16");
});

test("make([]uint8, n) and make([]byte, n) emit new Uint8Array(n)", () => {
	const { js, errors } = compile(`package main
func main() {
	b1 := make([]uint8, 8)
	b2 := make([]byte, 4)
	println(len(b1), len(b2))
}`);
	assertEqual(errors.length, 0);
	assert(js.includes("new Uint8Array(8)"));
	assert(js.includes("new Uint8Array(4)"));
	assertEqual(runJs(js), "8 4");
});

test("composite literals emit typed array constructors", () => {
	const { js, errors } = compile(`package main
func main() {
	v := []float32{1.5, 2.5, 3.5}
	println(len(v), v[0], v[1], v[2])
}`);
	assertEqual(errors.length, 0);
	assert(js.includes("new Float32Array([1.5, 2.5, 3.5])"));
	assertEqual(runJs(js), "3 1.5 2.5 3.5");
});

test("sub-slicing TypedArray creates a zero-copy mutable subarray view", () => {
	const { js, errors } = compile(`package main
func main() {
	arr := []float32{10, 20, 30, 40}
	sub := arr[1:3]
	println(sub[0], sub[1])
	sub[0] = 99
	println(arr[1])
}`);
	assertEqual(errors.length, 0);
	// __slice keeps typed arrays typed: the view is `arr.subarray(1, 3)`.
	assert(js.includes("__slice(arr, 1, 3)"), "should emit __slice(arr, 1, 3)");
	assert(js.includes("a.subarray(lo, hi)"), "typed views use subarray");
	assertEqual(runJs(js), "20 30\n99");
});

test("copy(dst, src) works correctly on TypedArrays", () => {
	const { js, errors } = compile(`package main
func main() {
	dst := make([]float32, 2)
	src := []float32{100, 200, 300}
	n := copy(dst, src)
	println(n, dst[0], dst[1])
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "2 100 200");
});

test("append on TypedArrays preserves TypedArray type and contents", () => {
	const { js, errors } = compile(`package main
func main() {
	a := []float32{1.5, 2.5}
	a = append(a, 3.5, 4.5)
	sub := a[1:3]
	println(len(a), a[0], a[1], a[2], a[3], len(sub), sub[0], sub[1])
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "4 1.5 2.5 3.5 4.5 2 2.5 3.5");
});

test("__equal compares TypedArrays element-by-element via slices.Equal", () => {
	const { js, errors } = compile(`package main
import "slices"
func main() {
	a := []float32{1.5, 2.5}
	b := []float32{1.5, 2.5}
	c := []float32{1.5, 3.0}
	println(slices.Equal(a, b))
	println(slices.Equal(a, c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true\nfalse");
});

section("Typed-array element kinds for defined, generic and literal paths");

test("defined-int slice elements wrap as their underlying type", () => {
	const { js, errors } = compile(`package main
import "fmt"
type MyI int32
func main() {
	var d []MyI
	d = append(d, 2147483647)
	d[0]++
	fmt.Println(d)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[-2147483648]");
});

test("defined-int slice literals and make wrap elements too", () => {
	const { js, errors } = compile(`package main
import "fmt"
type MyU uint8
func main() {
	d := []MyU{255}
	d[0]++
	e := make([]MyU, 1)
	e[0] = 255
	e[0]++
	fmt.Println(d, e)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[0] [0]");
});

test("[N]E array zeros wrap for the instantiated element type", () => {
	const { js, errors } = compile(`package main
import "fmt"
func zarr[E any]() [2]E {
	var x [2]E
	return x
}
func main() {
	y := zarr[int16]()
	y[0]--
	y[0] -= 32767
	y[0]--
	fmt.Println(y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[32767 0]");
});

test("make([][N]E, n) elements wrap for the instantiated element type", () => {
	const { js, errors } = compile(`package main
import "fmt"
func zarr[E any]() [][2]E {
	return make([][2]E, 1)
}
func main() {
	y := zarr[int16]()
	y[0][0]--
	y[0][0] -= 32767
	y[0][0]--
	fmt.Println(y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[[32767 0]]");
});

test("array literals of typed elements wrap their elements", () => {
	const { js, errors } = compile(`package main
import "fmt"
type A3 [3]uint8
func (a A3) M() {}
func main() {
	a := A3{255}
	a[0]++
	aa := [][2]uint8{{255, 0}}
	aa[0][0]++
	fmt.Println(a, aa)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[0 0 0] [[0 0]]");
});

test("[N]E literals in generic code wrap for the instantiated type", () => {
	const { js, errors } = compile(`package main
import "fmt"
func fromArr[E any](a E) []E {
	x := [1]E{a}
	return x[:]
}
func main() {
	s := fromArr[uint8](255)
	s[0]++
	fmt.Println(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[0]");
});

test("type-parameter map elements wrap for the instantiated type", () => {
	const { js, errors } = compile(`package main
import "fmt"
func bump[E ~uint8](mm map[int]map[string]E) {
	mm[0]["k"]++
}
func main() {
	mm := map[int]map[string]uint8{0: {"k": 255}}
	bump(mm)
	fmt.Println(mm[0]["k"])
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0");
});

test("defined-int arrays and struct array fields wrap elements", () => {
	const { js, errors } = compile(`package main
import "fmt"
type MyI int32
type Holder struct { a [3]MyI }
func main() {
	var a [3]MyI
	a[0] = 2147483647
	a[0]++
	var h Holder
	h.a[1] = 2147483647
	h.a[1]++
	fmt.Println(a, h.a)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "[-2147483648 0 0] [0 -2147483648 0]");
});

test("direct type-parameter map increment and decrement wrap", () => {
	const { js, errors } = compile(`package main
import "fmt"
func inc[E ~uint8](mm map[int]E) {
	mm[0]++
	mm[0]--
	mm[0]--
	fmt.Println(mm[0])
}
func main() {
	mm := map[int]uint8{0: 255}
	inc(mm)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "254");
});
