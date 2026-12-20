// GoFront test suite — fmt on WASM: `any` operands and Stringer/error dispatch.
// Every test runs the program on both backends (compileHybrid checks parity);
// the expected text is what go1.26 prints.

import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertOutput,
	assertWasmProgramOutput,
	compile,
	compileHybridProject,
	compileWasm,
	instantiateWasm,
	lazyHybridSuite,
	section,
	test,
} from "../helpers.js";

const runFmtAny = lazyHybridSuite(`package main
import (
	"fmt"
	"time"
)

type P struct{ A int }
type Color int
func (c Color) String() string { return "color" }
type Color2 int
func (c Color2) String() string { return "c" }
type Color3 int
func (c Color3) String() string { return "col" }
type Point struct{ X, Y int }
func (p Point) String() string { return fmt.Sprintf("(%d,%d)", p.X, p.Y) }
type Counter struct{ N int }
func (c *Counter) String() string { return fmt.Sprintf("counter=%d", c.N) }
type Plain struct{ N int }
func (c *Plain) String() string { return "plain" }
type MyErr struct{ Code int }
func (e *MyErr) Error() string { return fmt.Sprintf("myerr %d", e.Code) }

type T_u32 struct{}
func (T_u32) F() uint32 { return ^uint32(0) }
type S_u struct{ A uint32; B uint64 }
func two_mv() (int, string) { return 1, "x" }
type K_map struct{ A int }
type L_map struct{ S string; N int }
type Colors_doc []int
type Pair_doc [2]int
type Doc_struct struct {
	C Colors_doc
	P Pair_doc
}
type A_sl struct{ X int }
type Er_sl struct{ s string }
func (e Er_sl) Error() string { return "er:" + e.s }
type Vs_sl struct{}
func (Vs_sl) String() string { return "vs" }
type A_ptr struct{}
func (*A_ptr) String() string { return "ps" }
type S_any struct{ X any }
type In_any struct{ V any }
type Outer_any struct{ In In_any }
type Wrap_any struct{ O Outer_any }
type S_slice_any struct {
	Xs []any
	U  uint64
	A  any
}

func CaseAnyPrimitives() {
	var a any = 5
	var s any = "hi"
	var f any = 2.5
	var b any = true
	var n any
	fmt.Println(a, s, f, b, n)
	fmt.Println(fmt.Sprint(a), fmt.Sprintf("%v|%d", a, a))
}
func CaseDuration() {
	d := 1500 * time.Millisecond
	fmt.Println(fmt.Sprintf("%d|%5d|%v|%s", d, d, d, d))
}
func CaseAnyContainers() {
	var s any = []int{1, 2}
	var m any = map[string]int{"a": 1}
	var p any = P{3}
	var q any = &P{4}
	fmt.Println(s, m, p, q)
}
func CaseIfaceDynamic() {
	var s fmt.Stringer = Color2(1)
	fmt.Println(s)
}
func CaseSpreadAny() {
	xs := []any{1, "a", 2.5}
	fmt.Println(fmt.Sprintf("%d %s %.1f", xs...))
	fmt.Println(xs...)
	fmt.Print(xs...)
	fmt.Println()
}
func CaseNilSpread() {
	var xs []any
	fmt.Println(xs...)
	fmt.Println(fmt.Sprint(xs...) == "")
}
func CaseSprintfNil() {
	fmt.Println(fmt.Sprintf("%v", nil))
}
func CaseColorVerbs() {
	fmt.Printf("%v|%s|%d\\n", Color(3), Color(3), Color(3))
}
func CaseValString() {
	p := Point{1, 2}
	fmt.Println(p, &p)
}
func CasePtrString() {
	c := Counter{5}
	fmt.Println(c, &c)
}
func CaseContainerString() {
	type H struct {
		C Color
		c Color
	}
	fmt.Println([]Color{1, 2}, map[string]Point{"a": {1, 2}}, H{1, 2})
}
func CaseErrAny() {
	var e any = &MyErr{7}
	fmt.Println(e, fmt.Errorf("w: %w", &MyErr{8}))
}
func CaseNilPtrString() {
	var c *Plain
	var p *Point
	fmt.Println(fmt.Sprint(c), p)
}
func CasePtrScalarString() {
	x := Color3(1)
	p := &x
	fmt.Println(p, fmt.Sprint(p))
}
func CaseSep1() { fmt.Println("", "|") }
func CaseSep2() { fmt.Println(0, "a ", true) }
func CaseSep3() { fmt.Println(2, "", nil) }
func CaseSep4() { fmt.Println("a", "", "b") }
func CaseSep5() { fmt.Println("", "", "") }
func CasePartialPrint() {
	fmt.Print("x")
	fmt.Println("a")
}
func CaseDirect1() { fmt.Println(1, "a", 2) }
func CaseDirect2() { fmt.Println(int32(-5), int64(-5), -5, uint8(250), int8(-3)) }
func CaseUnsigned1() { fmt.Println([1]uint32{3465168386}) }
func CaseUnsigned2() { fmt.Println(T_u32{}.F(), uint32(3304433030)) }
func CaseUnsigned3() { fmt.Println(any(uint64(1 << 63))) }
func CaseUnsigned4() {
	var u uint = 1 << 63
	fmt.Println(u, []uint{u}, map[uint32]uint64{4000000000: 1 << 63})
}
func CaseUnsigned5() {
	s := S_u{4000000000, 1 << 63}
	fmt.Println(s, &s)
	fmt.Printf("%+v %d\\n", s, s.A)
}
func CaseUnsigned6() {
	var a any = uint32(4000000000)
	fmt.Println(a, fmt.Sprint(a), fmt.Sprintf("%v|%d", a, a))
}
func CasePrintMv() {
	fmt.Print(two_mv())
	fmt.Println()
}
func CasePtrId1() {
	x := 1
	y := 2
	fmt.Println(fmt.Sprintf("%p|%p|%p", &x, &x, &y))
}
func CasePtrId2() {
	x := 5
	p := &x
	fmt.Println(p, p)
	fmt.Println(fmt.Sprint(p, &x))
}
func CaseFuncVal1() { fmt.Println(func() {}) }
func CaseFuncVal2() {
	f := func(x int) int { return x }
	var g func()
	fmt.Println(f, g)
	fmt.Println(fmt.Sprint(f))
}
func CaseStructMapKeys() {
	m := map[K_map]int{K_map{2}: 2, K_map{1}: 3}
	fmt.Println(m)
	n := map[L_map]int{L_map{"b", 1}: 2, L_map{"a", 9}: 3, L_map{"a", 2}: 4}
	fmt.Println(n)
}
func CaseDocStruct() string {
	var a any = &Doc_struct{C: Colors_doc{1, 2}, P: Pair_doc{3, 4}}
	return fmt.Sprint(a)
}
func CaseSliceAnyStruct() { fmt.Println([]any{A_sl{1}}) }
func CaseSliceIfaceMethods() {
	fmt.Println([]error{Er_sl{"x"}}, []fmt.Stringer{Vs_sl{}}, []any{Vs_sl{}})
}
func CaseSliceAnyPtrString() {
	a := A_ptr{}
	fmt.Println([]any{&a})
}
func CaseStructAnyField() {
	fmt.Println(S_any{X: 123})
	fmt.Println(struct{ X any }{123})
}
func CaseNestedAnyFields() {
	fmt.Println(Outer_any{In: In_any{V: "a"}})
	fmt.Println(&Outer_any{In: In_any{V: 2.5}})
	fmt.Println(Wrap_any{Outer_any{In: In_any{V: true}}})
	fmt.Println([]Outer_any{{In: In_any{V: 7}}})
	fmt.Println(map[string]In_any{"k": {V: 8}})
	fmt.Println([2]In_any{{V: 1}, {V: "z"}})
}
func CaseSliceAnyUint64Field() {
	fmt.Println(S_slice_any{Xs: []any{1, "b"}, U: 5, A: uint64(9)})
}
type Box_wrap[T any] struct{ V T }
func wrap_box[T any](v T) any { return Box_wrap[T]{v} }
func CaseGenericWrap() {
	fmt.Println(wrap_box(1.5))
	fmt.Printf("%T\\n", wrap_box(2))
}
`);

section("fmt on WASM: any operands");

test("any holding int, string, float, bool and nil", () => {
	assertEqual(
		runFmtAny("CaseAnyPrimitives").output,
		"5 hi 2.5 true <nil>\n5 5|5",
	);
});

test("time.Duration prints as a count for %d and as text for %v and %s", () => {
	assertEqual(
		runFmtAny("CaseDuration").output,
		"1500000000|1500000000|1.5s|1.5s",
	);
});

test("any holding a slice, a map, a struct and a struct pointer", () => {
	assertEqual(runFmtAny("CaseAnyContainers").output, "[1 2] map[a:1] {3} &{4}");
});

test("an interface-typed operand is formatted by its dynamic value", () => {
	assertEqual(runFmtAny("CaseIfaceDynamic").output, "c");
});

test("Sprintf and Println with a spread []any", () => {
	assertEqual(runFmtAny("CaseSpreadAny").output, "1 a 2.5\n1 a 2.5\n1a2.5");
});

test("a nil spread slice has no operands", () => {
	assertEqual(runFmtAny("CaseNilSpread").output, "\ntrue");
});

test("Sprintf with a nil operand prints <nil>", () => {
	assertEqual(runFmtAny("CaseSprintfNil").output, "<nil>");
});

section("fmt on WASM: Stringer and error dispatch");

test("%v and %s call String, %d keeps the number", () => {
	assertEqual(runFmtAny("CaseColorVerbs").output, "color|color|3");
});

test("a value-receiver String applies to values and pointers", () => {
	assertEqual(runFmtAny("CaseValString").output, "(1,2) (1,2)");
});

test("a pointer-receiver String applies to pointers only", () => {
	assertEqual(runFmtAny("CasePtrString").output, "{5} counter=5");
});

test("String is used inside slices, maps and exported fields", () => {
	assertEqual(
		runFmtAny("CaseContainerString").output,
		"[color color] map[a:(1,2)] {color 2}",
	);
});

test("Error is used for an error value held in any", () => {
	assertEqual(runFmtAny("CaseErrAny").output, "myerr 7 w: myerr 8");
});

test("a nil pointer calls a pointer-receiver String", () => {
	assertEqual(runFmtAny("CaseNilPtrString").output, "plain <nil>");
});

test("a pointer to a named scalar with a value-receiver String", () => {
	assertEqual(runFmtAny("CasePtrScalarString").output, "col col");
});

section("fmt on WASM: Println separators, unsigned values, func values");

test("Println separates empty and space-ended strings like Go", () => {
	assertEqual(runFmtAny("CaseSep1").output, " |");
	assertEqual(runFmtAny("CaseSep2").output, "0 a  true");
	assertEqual(runFmtAny("CaseSep3").output, "2  <nil>");
	assertEqual(runFmtAny("CaseSep4").output, "a  b");
	assertEqual(runFmtAny("CaseSep5").output, "  ");
});

test("Println after a partial Print line does not add a space", () => {
	assertEqual(runFmtAny("CasePartialPrint").output, "xa");
});

test("Println keeps plain int and string operands on the direct path", () => {
	assertEqual(runFmtAny("CaseDirect1").output, "1 a 2");
	assertEqual(runFmtAny("CaseDirect2").output, "-5 -5 -5 250 -3");
});

test("unsigned 32 and 64-bit values print unsigned", () => {
	assertEqual(runFmtAny("CaseUnsigned1").output, "[3465168386]");
	assertEqual(runFmtAny("CaseUnsigned2").output, "4294967295 3304433030");
	assertEqual(runFmtAny("CaseUnsigned3").output, "9223372036854775808");
	assertEqual(
		runFmtAny("CaseUnsigned4").output,
		"9223372036854775808 [9223372036854775808] map[4000000000:9223372036854775808]",
	);
	assertEqual(
		runFmtAny("CaseUnsigned5").output,
		"{4000000000 9223372036854775808} &{4000000000 9223372036854775808}\n{A:4000000000 B:9223372036854775808} 4000000000",
	);
	assertEqual(
		runFmtAny("CaseUnsigned6").output,
		"4000000000 4000000000 4000000000|4000000000",
	);
});

test("negating an unsigned 64-bit value wraps on WASM", () => {
	const src = `package main
import "fmt"
func Main() {
	u := uint64(1)
	fmt.Println(-u)
}`;
	const { wasm, stringTable } = compileWasm(src);
	const lines = [];
	const { exports } = instantiateWasm(wasm, {
		stringTable,
		stdout: (m) => lines.push(m),
	});
	exports.Main();
	assertEqual(lines.join("\n"), "18446744073709551615");
});

test("Print takes every result of a multi-value call", () => {
	assertEqual(runFmtAny("CasePrintMv").output, "1x");
});

test("a pointer to a scalar formats with a stable id per target", () => {
	assertEqual(runFmtAny("CasePtrId1").output, "0x1|0x1|0x2");
});

test("the same scalar pointer printed twice has one id", () => {
	assertEqual(runFmtAny("CasePtrId2").output, "0x1 0x1\n0x1 0x1");
});

test("func values print as an address-style value, nil as <nil>", () => {
	assertEqual(runFmtAny("CaseFuncVal1").output, "0x1");
	assertEqual(runFmtAny("CaseFuncVal2").output, "0x1 <nil>\n0x1");
});

test("struct map keys print in Go's key order", () => {
	assertEqual(
		runFmtAny("CaseStructMapKeys").output,
		"map[{1}:3 {2}:2]\nmap[{a 2}:4 {a 9}:3 {b 1}:2]",
	);
});

test("fmt prints a struct whose field has a named slice or array type", () => {
	const { wasmRes, jsRes } = runFmtAny("CaseDocStruct");
	assertEqual(wasmRes, "&{[1 2] [3 4]}");
	assertEqual(wasmRes, jsRes);
});

section("any: wide integers and typed nil values");

test("64-bit and sized integers, named ints and iter.Seq conversions box into any", async () => {
	await assertWasmProgramOutput(
		`package main

import (
	"fmt"
	"iter"
)

type Color int
type U8 uint8

func main() {
	x := any(uint64(1))
	fmt.Println(x)
	var y any = int64(-3)
	var z any = uint32(7)
	var w any = uint64(1) << 63
	var i8 any = int8(-8)
	var u8 any = uint8(8)
	var u16 any = uint16(16)
	var i16 any = int16(-16)
	var i32 any = int32(-32)
	var f32 any = float32(1.5)
	var r any = 'r'
	var by any = byte('b')
	fmt.Println(y, z, w, i8, u8, u16, i16, i32, f32, r, by)
	fmt.Println(any(Color(1)), any(U8(3)), any(Color(1)) == any(Color(1)), any(Color(1)) == any(1), any(Color(1)) == any(Color(2)))
	fmt.Println(any(uint64(1)) == any(uint64(1)), any(uint64(1)) == any(uint32(1)), any(int64(2)) == any(2))
	m := map[any]int{uint64(1): 1, int64(1): 2, Color(1): 3, 1: 4}
	fmt.Println(len(m), m[uint64(1)], m[int64(1)], m[Color(1)], m[1])
	switch v := x.(type) {
	case uint64:
		fmt.Println("u64", v)
	case int:
		fmt.Println("int")
	}
	if v, ok := x.(uint64); ok {
		fmt.Println(v + 1)
	}
	_, ok := x.(int64)
	fmt.Println(ok)
	f := func(yield func(int) bool) { yield(1) }
	n := 0
	for v := range iter.Seq[int](f) {
		n += v
	}
	fmt.Println(n)
}
`,
		`1
-3 7 9223372036854775808 -8 8 16 -16 -32 1.5 114 98
1 3 true false false
true false false
4 1 2 3 4
u64 1
2
false
1
`,
	);
});

test("a nil map, pointer or func in an interface is not a nil interface", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type P struct{ X int }
type MyMap map[string]int

type myErr struct{}

func (*myErr) Error() string { return "e" }

func main() {
	var nilMap map[string]int
	var a any = nilMap
	fmt.Println(a == nil, a != nil)
	var nilSlice []int
	var b any = nilSlice
	fmt.Println(b == nil)
	var np *P
	var c any = np
	fmt.Println(c == nil, np == nil)
	var nf func()
	var d any = nf
	fmt.Println(d == nil)
	var nm MyMap
	var e any = nm
	fmt.Println(e == nil)
	var err error
	var ee any = err
	fmt.Println(ee == nil)
	var ep *myErr
	var e2 error = ep
	fmt.Println(e2 == nil, e2 != nil)
	fmt.Println(a, c, d, e)
	switch v := a.(type) {
	case map[string]int:
		fmt.Println("map", v == nil, len(v))
	}
	switch v := c.(type) {
	case *P:
		fmt.Println("ptr", v == nil)
	}
	if m, ok := e.(MyMap); ok {
		fmt.Println("named map", m == nil)
	}
	_, ok := e.(map[string]int)
	fmt.Println(ok)
	if f, ok := d.(func()); ok {
		fmt.Println("func", f == nil)
	}
	a = map[string]int{"k": 1}
	c = &P{4}
	fmt.Println(a.(map[string]int)["k"], c.(*P).X, a == nil, c == nil)
}
`,
		`false true
false
false true
false
false
true
false true
map[] <nil> <nil> map[]
map true 0
ptr true
named map true
false
func true
1 4 false false
`,
	);
});

section("fmt on WASM: interface values inside containers");

test("a slice of any prints the dynamic struct value", () => {
	assertEqual(runFmtAny("CaseSliceAnyStruct").output, "[{1}]");
});

test("slices of error, Stringer and any call the dynamic String/Error method", () => {
	assertEqual(runFmtAny("CaseSliceIfaceMethods").output, "[er:x] [vs] [vs]");
});

test("a slice of any holding a pointer calls the pointer receiver String", () => {
	assertEqual(runFmtAny("CaseSliceAnyPtrString").output, "[ps]");
});

section("fmt on WASM: interface fields inside structs");

test("a struct with an any field prints the dynamic value", () => {
	assertEqual(runFmtAny("CaseStructAnyField").output, "{123}\n{123}");
});

test("any fields reached through nested structs, pointers and named types print", () => {
	assertEqual(
		runFmtAny("CaseNestedAnyFields").output,
		"{{a}}\n&{{2.5}}\n{{{true}}}\n[{{7}}]\nmap[k:{8}]\n[{1} {z}]",
	);
});

test("a struct with a slice of any or an uint64 field printed with an any field", () => {
	assertEqual(runFmtAny("CaseSliceAnyUint64Field").output, "{[1 b] 5 9}");
});

section("fmt: types of another package held in an any");

for (const target of ["js", "both", "wasm"]) {
	test(`a struct built in a package without fmt prints through an any (${target})`, async () => {
		const { lines } = await compileHybridProject({
			"lib/lib.go": `//gofront:target ${target}
package lib

type Inner struct{ N int }

type T struct {
	A     int
	b     string
	Inner Inner
	P     *Inner
}

func New() T { return T{1, "x", Inner{2}, nil} }
func NewPtr() *T { return &T{3, "y", Inner{4}, nil} }
`,
			"main.go": `//gofront:target ${target}
package main
import ("fmt"; "./lib")
func main() {
	var a any = lib.New()
	fmt.Println(a, any(lib.NewPtr()))
	fmt.Println([]any{lib.New()})
}
`,
		});
		assertEqual(
			lines.join("\n"),
			"{1 x {2} <nil>} &{3 y {4} <nil>}\n[{1 x {2} <nil>}]",
		);
	});
}

section("fmt: generic types of another package");

const UTIL_GENERICS = `package util

type Pair[T any] struct{ A, B T }
type List[T any] struct{ Items []T }
type Plain struct{ X int }
`;

for (const target of ["js", "both", "wasm"]) {
	const onTarget = (src) =>
		target === "js" ? src : `//gofront:target ${target}\n${src}`;
	const runMain = async (decls, body) =>
		(
			await compileHybridProject({
				"util/util.go": onTarget(UTIL_GENERICS),
				"main.go": onTarget(`package main
import (
	"fmt"
	"./util"
)
${decls}
func main() {
${body}
}
`),
			})
		).lines.join("\n");

	test(`an imported generic struct prints and reports its type (${target})`, async () => {
		const o = await runMain(
			"",
			`	p := util.Pair[int]{1, 2}
	fmt.Println(p)
	fmt.Printf("%T %v %+v\\n", p, p, p)
	fmt.Printf("%T %v\\n", util.Pair[string]{"a", "b"}, util.Pair[string]{"a", "b"})`,
		);
		assertEqual(
			o,
			"{1 2}\nutil.Pair[int] {1 2} {A:1 B:2}\nutil.Pair[string] {a b}",
		);
	});

	test(`an imported generic struct in an any, behind a pointer, and as a field (${target})`, async () => {
		const o = await runMain(
			"type Outer struct{ P util.Pair[int] }",
			`	var a any = util.Pair[int]{1, 2}
	fmt.Println(a)
	fmt.Printf("%T %v\\n", a, a)
	p := &util.Pair[int]{1, 2}
	fmt.Println(p)
	fmt.Printf("%T %+v\\n", p, p)
	o := Outer{P: util.Pair[int]{1, 2}}
	fmt.Printf("%v %+v %T\\n", o, o, o)`,
		);
		assertEqual(
			o,
			"{1 2}\nutil.Pair[int] {1 2}\n&{1 2}\n*util.Pair[int] &{A:1 B:2}\n{{1 2}} {P:{A:1 B:2}} main.Outer",
		);
	});

	test(`an imported generic struct holding a slice, and a local generic holding an imported type (${target})`, async () => {
		const o = await runMain(
			"type Box[T any] struct{ V T }",
			`	fmt.Println(util.List[int]{[]int{1, 2}})
	fmt.Printf("%T\\n", util.List[int]{})
	fmt.Printf("%T %v\\n", Box[util.Plain]{util.Plain{1}}, Box[util.Plain]{util.Plain{1}})`,
		);
		assertEqual(o, "{[1 2]}\nutil.List[int]\nmain.Box[util.Plain] {{1}}");
	});
}

test("generic struct instantiations built inside generic functions", () => {
	assertEqual(runFmtAny("CaseGenericWrap").output, "{1.5}\nmain.Box_wrap[int]");
});

test("a wasm package that uses encoding/json and testing.T builds a valid module", () => {
	const { wasm, errors } = compileWasm(
		`package main
import (
	"encoding/json"
	"testing"
)
type C struct{ N int }
func load(s string, t *testing.T) error {
	var c C
	return json.Unmarshal([]byte(s), &c)
}
func Main() int { return 1 }
`,
		{ exportAll: false },
	);
	assertEqual(errors?.length ?? 0, 0);
	assert(WebAssembly.validate(wasm), "invalid wasm module");
});

section("fmt on WASM: defined complex types in an any");

test("a defined complex128 in an any prints and reports its type", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type C complex128

func main() {
	var r any = C(3 + 4i)
	fmt.Println(r)
	fmt.Printf("%T\\n", r)
}
`,
		"(3+4i)\nmain.C\n",
	);
});
test("defined complex64 and a type defined from a complex type in an any", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type C64 complex64
type C complex128
type C2 C

func main() {
	var a any = C64(1 + 2i)
	var b any = C2(5 + 6i)
	fmt.Println(a, b)
	fmt.Printf("%T %T\\n", a, b)
}
`,
		"(1+2i) (5+6i)\nmain.C64 main.C2\n",
	);
});

test("a defined func type, an anonymous interface type argument and tags in an any (F112, F27)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type F func(int) int
type GF[T any] func(T) T
type Box[T any] struct{ V T }
type Shower interface{ Show() string }

func main() {
	var a any = GF[int](nil)
	var b any = F(nil)
	fmt.Printf("%T|%T\\n", a, b)
	var c any = Box[interface{ M() int }]{}
	fmt.Printf("%T\\n", c)
	var d any = []Shower{}
	fmt.Printf("%T\\n", d)
	var e any = struct {
		A int \`json:"uint8"\`
	}{1}
	var f any = struct {
		A int \`json:"byte"\`
	}{2}
	fmt.Printf("%T %T %v %v\\n", e, f, e, f)
}
`,
		'main.GF[int]|main.F\nmain.Box[interface { M() int }]\n[]main.Shower\nstruct { A int "json:\\"uint8\\"" } struct { A int "json:\\"byte\\"" } {1} {2}\n',
	);
});

test("an embedded byte and an alias embedded in an anonymous struct (F112 siblings)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type L struct{ N int }
type LA = L
type NB struct{ byte }
type NA struct {
	LA
	X []int
}

func main() {
	var n any = NB{}
	var m any = NA{}
	fmt.Printf("%+v %+v\\n", n, m)
	fmt.Printf("%T\\n", struct{ byte }{})
	var x any = struct {
		LA
		X []int
	}{}
	fmt.Println(x)
	fmt.Printf("%T\\n", x)
}
`,
		"{byte:0} {LA:{N:0} X:[]}\nstruct { uint8 }\n{{0} []}\nstruct { main.L; X []int }\n",
	);
});

test("an embedded byte, rune and foreign alias in an anonymous struct", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"time"
)

type D = time.Duration
type Box[T any] struct{ V T }

func main() {
	fmt.Printf("%T %v\\n", struct{ byte }{}, any(struct{ byte }{97}))
	fmt.Printf("%T %v\\n", struct{ rune }{}, any(struct{ rune }{97}))
	var a any = struct{ byte }{97}
	var r any = struct {
		rune
		S string
	}{98, "x"}
	fmt.Printf("%T %v|%T %+v\\n", a, a, r, r)
	fmt.Printf("%T %v\\n", any(struct{ D }{1}), any(struct{ D }{1}))
	_ = Box[int]{}
}
`,
		"struct { uint8 } {97}\nstruct { int32 } {97}\nstruct { uint8 } {97}|struct { int32; S string } {rune:98 S:x}\nstruct { time.Duration } 1ns\n",
	);
});

test("an alias embedded in a function or shadowed at package level prints like Go", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"time"
)

var D = 1

type A = int

type byte = int

func main() {
	type D = time.Duration
	type B = int
	type A = string
	x := any(struct{ D }{1})
	fmt.Printf("%T %v\\n", x, x)
	fmt.Printf("%T %+v\\n", struct{ B }{300}, struct{ B }{300})
	fmt.Printf("%T %+v\\n", struct{ D }{300}, struct{ D }{300})
	fmt.Printf("%T %+v\\n", struct{ byte }{300}, struct{ byte }{300})
	b, y, a := any(struct{ B }{300}), any(struct{ byte }{300}), any(struct{ A }{"s"})
	fmt.Printf("%T %+v|%T %+v|%T %+v\\n", b, b, y, y, a, a)
	s := []struct{ B }{{1}, {2}}
	p := &struct{ B }{3}
	fmt.Printf("%T %+v %T %+v\\n", s, any(s), p, any(p))
}
`,
		"struct { time.Duration } 1ns\nstruct { int } {B:300}\nstruct { time.Duration } 300ns\nstruct { int } {byte:300}\nstruct { int } {B:300}|struct { int } {byte:300}|struct { string } {A:s}\n[]struct { int } [{B:1} {B:2}] *struct { int } &{B:3}\n",
	);
});

test("pointer, generic and tagged aliases embedded in an anonymous struct", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type L struct{ X int }
type Pair[T any] struct{ A, B T }
type P = Pair[int]

func main() {
	type B = L
	v := struct{ *B }{&L{1}}
	g := struct{ P }{P{1, 2}}
	t := struct {
		B \`json:"b"\`
	}{L{1}}
	fmt.Printf("%T %+v|%T %v\\n", v, *v.B, any(v), any(g))
	fmt.Printf("%T %+v|%T %+v\\n", g, g, t, any(t))
}
`,
		'struct { *main.L } {X:1}|struct { *main.L } {{1 2}}\nstruct { main.Pair[int] } {P:{A:1 B:2}}|struct { main.L "json:\\"b\\"" } {B:{X:1}}\n',
	);
});

section("fmt: JSON decoded into any");

// Each program mentions only the type it decodes into: a program that names
// []any, map[string]any or json.Number anywhere gives the lookup a case for
// it, which would hide the decoder's own values (the audit's controls).
const jsonAnyPackage = (body) => `package main

import (
	"encoding/json"
	"fmt"
)
${body}
`;

test("a value decoded into any prints as in Go", async () => {
	await assertOutput(
		jsonAnyPackage(`func main() {
	var b any
	json.Unmarshal([]byte("[1,true,null]"), &b)
	fmt.Println(b)
	json.Unmarshal([]byte("[1,true]"), &b)
	fmt.Println(b)
	var m any
	json.Unmarshal([]byte(\`{"k":[1,null]}\`), &m)
	fmt.Println(m)
	json.Unmarshal([]byte("[1]"), &b)
	fmt.Println(fmt.Sprintf("%T %v", b, b))
}`),
		`[1 true <nil>]
[1 true]
map[k:[1 <nil>]]
[]interface {} [1]
`,
	);
});

test("decoded containers under typed targets print as in Go", async () => {
	await assertOutput(
		jsonAnyPackage(`func main() {
	var ma map[string]any
	json.Unmarshal([]byte(\`{"k":[1,2]}\`), &ma)
	fmt.Println(ma)
}`),
		`map[k:[1 2]]
`,
	);
	await assertOutput(
		jsonAnyPackage(`func main() {
	var sl []any
	json.Unmarshal([]byte(\`[{"k":1}]\`), &sl)
	fmt.Println(sl)
}`),
		`[map[k:1]]
`,
	);
	await assertOutput(
		jsonAnyPackage(`type S struct{ V any }

func main() {
	var s S
	json.Unmarshal([]byte(\`{"V":[1]}\`), &s)
	fmt.Println(s)
}`),
		`{[1]}\n`,
	);
});

test("a value decoded in another package prints through any", async () => {
	const { lines } = await compileHybridProject({
		"lib/lib.go": `//gofront:target wasm
package lib

import "encoding/json"

func DecodeAny(data []byte) any {
	var b any
	json.Unmarshal(data, &b)
	return b
}
`,
		"main.go": `//gofront:target wasm
package main

import (
	"fmt"
	"./lib"
)

func main() {
	fmt.Println(lib.DecodeAny([]byte("[1,true,null]")))
}
`,
	});
	assertEqual(lines.join("\n"), "[1 true <nil>]");
});

test("a program that never decodes into any gets no extra lookup case", () => {
	const { js } = compile(
		`package main

import (
	"encoding/json"
	"fmt"
)

type P struct{ N int }

func main() {
	var p P
	json.Unmarshal([]byte(\`{"N":1}\`), &p)
	var a any = p
	fmt.Println(a)
}
`,
		{ target: "both" },
	);
	const start = js.indexOf("function gff_main_value");
	assert(start >= 0, "the package registers a fmt lookup");
	const end = js.indexOf("\nfunction ", start + 1);
	const lookup = js.slice(start, end < 0 ? undefined : end);
	assert(!lookup.includes("[]interface {}"), "no case for a decoded []any");
	assert(
		!lookup.includes("map[string]interface {}"),
		"no case for a decoded map[string]any",
	);
	assert(
		!lookup.includes("Number$$internal$jsonrt"),
		"no case for a decoded json.Number",
	);
});

test("cross-package generic json.Unmarshal instantiated with any prints on wasm", async () => {
	const { lines } = await compileHybridProject({
		"lib/lib.go": `//gofront:target wasm
package lib

import "encoding/json"

func Decode[T any](data []byte) (T, error) {
	var v T
	err := json.Unmarshal(data, &v)
	return v, err
}
`,
		"main.go": `//gofront:target wasm
package main

import (
	"fmt"
	"./lib"
)

func main() {
	v, _ := lib.Decode[any]([]byte("[1,true,null]"))
	fmt.Println(v)
}
`,
	});
	assertEqual(lines.join("\n"), "[1 true <nil>]");
});
