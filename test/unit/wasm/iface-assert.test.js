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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
