// GoFront test suite — WASM dynamic interface assertions from `any`

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertProgramOutput,
	assertWasmProgramOutput,
	section,
	summarize,
	test,
} from "../helpers.js";

section("WASM interface assertions: promoted methods");

test("a method promoted through an embedded pointer satisfies the interface", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Mer interface{ M() }

type Inner struct{}

func (i *Inner) M() {}

type PO struct{ *Inner }

func main() {
	var v any = PO{}
	_, ok := v.(Mer)
	fmt.Println(ok)
	var w any = &PO{}
	_, ok = w.(Mer)
	fmt.Println(ok)
}
`,
		"true\ntrue\n",
	);
});

test("a pointer-receiver method of a value-embedded struct is not in the value's method set", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Mer interface{ M() }

type Inner struct{}

func (i *Inner) M() {}

type PO struct{ Inner }

func main() {
	var v any = PO{}
	_, ok := v.(Mer)
	fmt.Println(ok)
	var w any = &PO{}
	_, ok = w.(Mer)
	fmt.Println(ok)
}
`,
		"false\ntrue\n",
	);
});

section("WASM interface assertions: Go-source stdlib named slices");

test("sort.IntSlice and sort.StringSlice satisfy sort.Interface from any", async () => {
	await assertProgramOutput(
		`package main

import (
	"fmt"
	"sort"
)

func main() {
	var v any = sort.IntSlice{1}
	_, ok := v.(sort.Interface)
	fmt.Println(ok)
	var w any = sort.StringSlice{"a"}
	_, ok = w.(sort.Interface)
	fmt.Println(ok)
}
`,
		"true\ntrue\n",
	);
});

test("a user-defined slice type with methods satisfies an interface from any", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type I interface{ Len() int }

type S []int

func (s S) Len() int { return len(s) }

func main() {
	var v any = S{1}
	_, ok := v.(I)
	fmt.Println(ok)
	var w any = []int{1}
	_, ok = w.(I)
	fmt.Println(ok)
}
`,
		"true\nfalse\n",
	);
});

section(
	"WASM interface dispatch: methods promoted through an embedded pointer",
);

test("calls a method promoted through an embedded pointer of a struct value", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Mer interface{ M() }

type Inner struct{}

func (i *Inner) M() { fmt.Println("inner") }

type PO struct{ *Inner }

func main() {
	var v any = PO{&Inner{}}
	m, ok := v.(Mer)
	fmt.Println(ok)
	m.M()
}
`,
		"true\ninner\n",
	);
});

// The JS backend still treats a pointer method promoted through two levels
// as outside the value's method set (plans/follow-ups.md).
test("calls a method promoted through two levels of embedding", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type Mer interface{ M() }

type Inner struct{ name string }

func (i *Inner) M() { fmt.Println(i.name) }

type PO struct{ *Inner }

type PO2 struct{ PO }

func main() {
	var v any = PO2{PO{&Inner{"inner"}}}
	m, ok := v.(Mer)
	fmt.Println(ok)
	m.M()
	var p any = &PO2{PO{&Inner{"ptr"}}}
	p.(Mer).M()
}
`,
		"true\ninner\nptr\n",
	);
});

test("calls a promoted method with a nil embedded pointer", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Mer interface{ M() }

type Inner struct{}

func (i *Inner) M() {
	if i == nil {
		fmt.Println("nil inner")
		return
	}
	fmt.Println("inner")
}

type PO struct{ *Inner }

func main() {
	var v any = PO{}
	v.(Mer).M()
}
`,
		"nil inner\n",
	);
});

section("WASM type tests against empty interfaces");

test("a type switch case naming a defined empty interface matches a non-nil value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B interface{}

func main() {
	var x any = B(1)
	switch v := x.(type) {
	case B:
		fmt.Println(v)
	}
}
`,
		"1\n",
	);
});

test("a type switch case naming interface{} or a chained empty interface matches a non-nil value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B interface{}
type C B

func main() {
	var x any = 1
	switch v := x.(type) {
	case interface{}:
		fmt.Println(v)
	}
	switch v := x.(type) {
	case C:
		fmt.Println(v)
	}
}
`,
		"1\n1\n",
	);
});

test("an empty-interface type switch still routes nil and multi-type cases", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B interface{}

func main() {
	var n any
	switch n.(type) {
	case B:
		fmt.Println("B")
	case nil:
		fmt.Println("nil")
	}
	var x any = 1
	switch v := x.(type) {
	case B, string:
		fmt.Printf("%v %T\\n", v, v)
	}
}
`,
		"nil\n1 int\n",
	);
});

test("comma-ok assertions to empty interfaces succeed for non-nil values", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B interface{}

func main() {
	var x any = 1
	v, ok := x.(B)
	fmt.Println(v, ok)
	w, ok2 := x.(interface{})
	fmt.Println(w, ok2)
	var n any
	_, ok3 := n.(B)
	_, ok4 := n.(interface{})
	fmt.Println(ok3, ok4)
}
`,
		"1 true\n1 true\nfalse false\n",
	);
});

test("single-value assertions to empty interfaces succeed for non-nil values and panic on nil", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B interface{}

func main() {
	var x any = 1
	v := x.(B)
	w := x.(interface{})
	fmt.Println(v, w)
	var n any
	defer func() { fmt.Println(recover() != nil) }()
	_ = n.(B)
}
`,
		"1 1\ntrue\n",
	);
});

section("WASM interface assertions: canonical type keys");

test("assertion on generic type with interface-literal arg matches Go (F115 form 1)", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type GF[T any] struct{ V T }

func mk[T any]() any {
	return GF[interface{ M(T) }]{}
}

func main() {
	v := mk[int]()
	_, ok := v.(GF[interface{ M(int) }])
	fmt.Println(ok)
}
`,
		"true\n",
	);
});

test("assertion on generic type with func(...byte) (rune, T) arg (S-wb11)", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type GF[T any] struct{}

func mk[T any]() any {
	return GF[func(...byte) (rune, T)]{}
}

func main() {
	v := mk[any]()
	_, ok := v.(GF[func(...uint8) (int32, interface{})])
	fmt.Println(ok)
}
`,
		"true\n",
	);
});

test("assertion on generic struct with interface-literal arg and controls (S-wb12)", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type Box[T any] struct{ V T }
type GF[T any] struct{ V T }

func mkIface[T any]() any  { return Box[interface{ M(T) }]{} }
func mkFunc[T any]() any   { return Box[func(T)]{} }
func mkSlice[T any]() any  { return Box[[]T]{} }
func mkMap[T any]() any    { return Box[map[string]T]{} }
func mkStruct[T any]() any { return GF[struct{ X T }]{} }

func main() {
	_, ok1 := mkIface[int]().(Box[interface{ M(int) }])
	_, ok2 := mkFunc[int]().(Box[func(int)])
	_, ok3 := mkSlice[int]().(Box[[]int])
	_, ok4 := mkMap[int]().(Box[map[string]int])
	_, ok5 := mkStruct[int]().(GF[struct{ X int }])
	fmt.Println(ok1, ok2, ok3, ok4, ok5)
}
`,
		"true true true true true\n",
	);
});

test("slices of distinct pointer types []*N and []*int stay distinct in any", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type N int

func mk[T any]() any { return []T{} }

func main() {
	var v1 any = mk[*N]()
	_, ok1 := v1.([]*N)
	_, ok2 := v1.([]*int)
	var v2 any = mk[*int]()
	_, ok3 := v2.([]*int)
	_, ok4 := v2.([]*N)
	fmt.Println(ok1, ok2, ok3, ok4)
}
`,
		"true false true false\n",
	);
});

test("defined pointer type SP and *S stay distinct in any", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type S struct{ X int }
type SP *S

func main() {
	var v any = SP(&S{1})
	_, ok1 := v.(SP)
	_, ok2 := v.(*S)
	var w any = &S{1}
	_, ok3 := w.(*S)
	_, ok4 := w.(SP)
	fmt.Println(ok1, ok2, ok3, ok4)
}
`,
		"true false true false\n",
	);
});

test("struct tags distinguish anonymous struct type arguments", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type G[T any] struct{ V T }

func main() {
	var v any = G[struct {
		X int \`json:"x"\`
	}]{}
	_, ok1 := v.(G[struct {
		X int \`json:"x"\`
	}])
	_, ok2 := v.(G[struct {
		X int \`json:"y"\`
	}])
	_, ok3 := v.(G[struct{ X int }])
	fmt.Println(ok1, ok2, ok3)
}
`,
		"true false false\n",
	);
});

test("struct{ byte } vs struct{ uint8 } and named byte vs uint8 fields match Go", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	var v1 any = struct{ byte }{1}
	_, ok1 := v1.(struct{ uint8 })
	_, ok2 := v1.(struct{ byte })
	var v2 any = struct{ X byte }{1}
	_, ok3 := v2.(struct{ X uint8 })
	_, ok4 := v2.(struct{ X byte })
	fmt.Println(ok1, ok2, ok3, ok4)
}
`,
		"false true true true\n",
	);
});

test("generic assertions with tuple-returning and variadic interface-literal args match Go", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type GF[T any] struct{ V T }

func mk[T any]() any       { return GF[T]{} }
func mkRet[T any]() any    { return GF[interface{ M() (int, T) }]{} }
func mkVar[T any]() any    { return GF[interface{ M(...T) (byte, T) }]{} }

func main() {
	_, ok1 := mk[interface{ M() (int, string) }]().(GF[interface{ M() (int, string) }])
	_, ok2 := mkRet[string]().(GF[interface{ M() (int, string) }])
	_, ok3 := mk[interface{ M() (a byte, b rune) }]().(GF[interface{ M() (uint8, int32) }])
	_, ok4 := mk[interface{ M(...int) }]().(GF[interface{ M(...int) }])
	_, ok5 := mk[interface{ M(...int) }]().(GF[interface{ M([]int) }])
	_, ok6 := mkVar[rune]().(GF[interface{ M(...int32) (uint8, int32) }])
	_, ok7 := mkVar[rune]().(GF[interface{ M([]int32) (uint8, int32) }])
	fmt.Println(ok1, ok2, ok3, ok4, ok5, ok6, ok7)
}
`,
		"true true true true false true false\n",
	);
});

test("slices of anonymous structs, pointers to tagged slices, and composite slices stay distinct in any", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type S struct{ X int }

func main() {
	var sTag any = []struct{ X int \`json:"x"\` }{}
	_, ok1 := sTag.([]struct{ X int \`json:"x"\` })
	_, ok2 := sTag.([]struct{ X int \`json:"y"\` })
	var spTag any = []*struct{ X int \`json:"x"\` }{}
	_, ok3 := spTag.([]*struct{ X int \`json:"x"\` })
	_, ok4 := spTag.([]*struct{ X int \`json:"y"\` })
	var sField any = []struct{ X int }{}
	_, ok5 := sField.([]struct{ Y int })
	var sByte any = []struct{ byte }{}
	_, ok6 := sByte.([]struct{ uint8 })
	var sNamedByte any = []struct{ X byte }{}
	_, ok7 := sNamedByte.([]struct{ X uint8 })
	var spSlice any = []*[]byte{}
	_, ok8 := spSlice.([]*[]byte)
	_, ok9 := spSlice.([]*[]bool)
	fmt.Println(ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8, ok9)

	var sStruct any = []S{}
	_, a1 := sStruct.([]S)
	_, a2 := sStruct.([]*S)
	var spStruct any = []*S{}
	_, a3 := spStruct.([]*S)
	_, a4 := spStruct.([]S)
	var spStr any = []*string{}
	_, a5 := spStr.([]*string)
	_, a6 := spStr.([]*float64)
	var sNest any = [][]byte{}
	_, a7 := sNest.([][]byte)
	_, a8 := sNest.([][]bool)
	var sArr any = [][2]int{}
	_, a9 := sArr.([][2]int)
	_, a10 := sArr.([][3]int)
	var sMap any = []map[int]int{}
	_, a11 := sMap.([]map[int]int)
	_, a12 := sMap.([]map[int64]int)
	var sFn any = []func(int){}
	_, a13 := sFn.([]func(int))
	_, a14 := sFn.([]func(int64))
	fmt.Println(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10, a11, a12, a13, a14)
}
`,
		"true false true false false false true true false\ntrue false true false true false true false true false true false true false\n",
	);
});

test("pointers to distinct anonymous structs stay distinct in any and compare by identity", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	p1 := &struct{ X int }{1}
	p2 := &struct{ X int }{1}
	var v1 any = p1
	var v2 any = p1
	var v3 any = p2
	_, ok1 := v1.(*struct{ X int })
	_, ok2 := v1.(*struct{ Y int })
	var vt any = &struct{ X int \`json:"x"\` }{1}
	_, ok3 := vt.(*struct{ X int \`json:"x"\` })
	_, ok4 := vt.(*struct{ X int \`json:"y"\` })
	var vb any = &struct{ byte }{1}
	_, ok5 := vb.(*struct{ byte })
	_, ok6 := vb.(*struct{ uint8 })
	var vn any = (*struct{ X int })(nil)
	gotNil, okNil := vn.(*struct{ X int })
	_, okNilWrong := vn.(*struct{ Y int })
	fmt.Println(ok1, ok2, ok3, ok4, ok5, ok6, v1 == v2, v1 == v3, vn == nil, okNil, gotNil == nil, okNilWrong)
}
`,
		"true false true false true false true false false true true false\n",
	);
});

test("generic interface-literal args with embedded interfaces match Go", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type I interface { M() }
type J interface { I; K() }
type Empty interface{}
type IA = I
type GF[T any] struct{ V T }

func helper[U any]() any    { return GF[U]{} }
func mkEmbed[T any]() any   { return GF[interface{ I; N(T) }]{} }
func mkTrans[T any]() any   { return GF[interface{ J; N(T) }]{} }
func mkEmpty[T any]() any   { return GF[interface{ Empty }]{} }
func mkNamed[T any]() any   { return GF[I]{} }
func mkAlias[T any]() any   { return GF[IA]{} }
func mkLit[T any]() any     { return GF[interface{ I }]{} }
func mkHelper[T any]() any  { return helper[interface{ I; N(T) }]() }
func checkEmbed[T any](v any) bool {
	_, ok := v.(GF[interface{ I; N(T) }])
	return ok
}

type Outer[T any] struct{ Inner GF[interface{ I; N(T) }] }

func main() {
	_, o1 := mkEmbed[int]().(GF[interface{ I; N(int) }])
	_, o2 := mkEmbed[int]().(GF[interface{ M(); N(int) }])
	_, o3 := mkTrans[int]().(GF[interface{ M(); K(); N(int) }])
	_, o4 := mkEmpty[int]().(GF[any])
	_, o5 := mkNamed[int]().(GF[I])
	_, o6 := mkNamed[int]().(GF[interface{ M() }])
	_, o7 := mkAlias[int]().(GF[I])
	_, o8 := mkLit[int]().(GF[interface{ M() }])
	_, o9 := mkLit[int]().(GF[I])
	_, o10 := mkHelper[int]().(GF[interface{ M(); N(int) }])
	o11 := checkEmbed[int](any(GF[interface{ M(); N(int) }]{}))
	var outer Outer[int]
	_, o12 := any(outer.Inner).(GF[interface{ M(); N(int) }])
	fmt.Println(o1, o2, o3, o4, o5, o6, o7, o8, o9, o10, o11, o12)
}
`,
		"true true true true true false true true false true true true\n",
	);
});

test("generic type args with user-defined aliases match Go across func, interface, and composite forms", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type MyInt = int
type Chained = MyInt
type Box[X any] struct{ V X }
type AliasSlice[X any] = []X
type AliasBox[X any] = Box[X]
type GF[T any] struct{ V T }

func helper[U any]() any       { return GF[U]{} }
func mkFn[T any]() any         { return GF[func(MyInt, T)]{} }
func mkIf[T any]() any         { return GF[interface{ M(...T) (MyInt, T) }]{} }
func mkDirect[T any]() any     { return GF[MyInt]{} }
func mkSlice[T any]() any      { return GF[[]MyInt]{} }
func mkStruct[T any]() any     { return GF[struct{ X MyInt; Y T }]{} }
func mkEmbedStruct[T any]() any { return GF[struct{ MyInt; Y T }]{} }
func mkMap[T any]() any        { return GF[map[Chained]T]{} }
func mkArr[T any]() any        { return GF[[2]MyInt]{} }
func mkPtr[T any]() any        { return GF[*MyInt]{} }
func mkGA[T any]() any         { return GF[AliasSlice[T]]{} }
func mkGB[T any]() any         { return GF[AliasBox[T]]{} }
func mkNested[T any]() any     { return GF[GF[func(MyInt, T)]]{} }
func mkHelperFn[T any]() any   { return helper[func(MyInt, T)]() }
func mkLocal[T any]() any {
	type L = int
	type LT = T
	return GF[func(L, LT)]{}
}
func switchFn[T any](v any) bool {
	switch v.(type) {
	case GF[func(MyInt, T)]:
		return true
	}
	return false
}

func main() {
	_, a1 := mkFn[byte]().(GF[func(int, uint8)])
	_, a2 := mkFn[byte]().(GF[func(MyInt, byte)])
	_, a3 := mkIf[byte]().(GF[interface{ M(...uint8) (int, uint8) }])
	_, a4 := mkIf[byte]().(GF[interface{ M(...byte) (MyInt, byte) }])
	_, a5 := mkDirect[int]().(GF[int])
	_, a6 := mkDirect[int]().(GF[MyInt])
	_, a7 := mkSlice[int]().(GF[[]int])
	_, a8 := mkStruct[int]().(GF[struct{ X int; Y int }])
	_, a9 := mkEmbedStruct[int]().(GF[struct{ MyInt; Y int }])
	_, a10 := mkEmbedStruct[int]().(GF[struct{ int; Y int }])
	fmt.Println(a1, a2, a3, a4, a5, a6, a7, a8, a9, a10)

	_, b1 := mkMap[byte]().(GF[map[int]uint8])
	_, b2 := mkArr[int]().(GF[[2]int])
	_, b3 := mkPtr[int]().(GF[*int])
	_, b4 := mkGA[int]().(GF[[]int])
	_, b5 := mkGB[int]().(GF[Box[int]])
	_, b6 := mkNested[byte]().(GF[GF[func(int, uint8)]])
	_, b7 := mkHelperFn[byte]().(GF[func(int, uint8)])
	_, b8 := mkLocal[byte]().(GF[func(int, uint8)])
	b9 := switchFn[byte](any(GF[func(int, uint8)]{}))
	fmt.Println(b1, b2, b3, b4, b5, b6, b7, b8, b9)
	fmt.Printf("%T\\n", mkFn[byte]())
}
`,
		"true true true true true true true true true false\ntrue true true true true true true true true\nmain.GF[func(int, uint8)]\n",
	);
});

test("generic alias multi-instantiation, embedded-alias struct boxing, and shadowed type param name match Go", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MyInt = int
type T struct{ X int }
type AliasT = T
type Box[X any] struct{ V X }
type A1[X any] = Box[X]
type A2[Y any] = A1[Y]
type GF[U any] struct{ V U }

func wrap[U any](u U) any      { return GF[U]{V: u} }
func outerT[T any](x AliasT) any { return wrap(x) }
func mkA2[U any]() any         { return GF[A2[U]]{} }
func inner[U any]() any        { return GF[U]{} }
func outerEmb[U any]() any     { return inner[struct{ MyInt; Y U }]() }

func main() {
	var a A2[int]
	var b A2[string]
	_, _ = a, b
	_, o1 := mkA2[int]().(GF[Box[int]])
	_, o2 := mkA2[string]().(GF[Box[string]])
	gt, o3 := outerT[string](T{X: 42}).(GF[T])
	v := outerEmb[int]()
	ge, o4 := v.(GF[struct{ MyInt; Y int }])
	_, o5 := v.(GF[struct{ int; Y int }])
	var fv any = ge.V
	_, o6 := fv.(struct{ MyInt; Y int })
	_, o7 := fv.(struct{ int; Y int })
	fmt.Println(o1, o2, o3, gt.V.X, o4, o5, o6, o7)
}
`,
		"true true true 42 true false true false\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
