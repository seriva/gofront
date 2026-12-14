// test/unit/types/dynamic-types.test.js
// Dynamic types of func, slice and map values boxed into `any`.

import {
	assert,
	assertEqual,
	assertErrorContains,
	assertOutput,
	assertWasmProgramOutput,
	compile,
	compileDts,
	compileWasm,
	lazyAllTargetsSuite,
	lazyOutputSuite,
	lazyProgramSuite,
	runJs,
	section,
	test,
} from "../helpers.js";

const lazyJsTargetsSuite = (source) =>
	lazyOutputSuite(source, { targets: ["js", "both"] });

section("Dynamic func and slice types");

const runDynSuiteA = lazyAllTargetsSuite(`package main

import "fmt"

type FwdG func(s string) string
type FwdS []int

func fwdId(s string) string { return s }

func CaseDefFuncNilSlice() {
	_, ok := any(func(s string) string { return s }).(FwdG)
	_, ok2 := any(FwdS(nil)).(FwdS)
	println(ok, ok2)
}

func CaseConvFuncNoTag() {
	var a any = FwdG(fwdId)
	var b any = fwdId
	_, ok1 := a.(FwdG)
	_, ok2 := b.(FwdG)
	println(ok1, ok2)
}

type T struct{ A int }

func makePair() (T, int)       { return T{1}, 1 }
func getPair() (any, int)      { return makePair() }
func getPairNamed() (v any, n int) { return makePair() }
func sameTuple() (T, int)      { return makePair() }

func CaseReturnFwdStructAny() {
	v, n := getPair()
	_, ok := v.(T)
	fmt.Printf("%v %T %v %d\\n", v, v, ok, n)
}

func CaseReturnFwdNamedAny() {
	v, n := getPairNamed()
	_, ok := v.(T)
	fmt.Printf("%v %T %v %d\\n", v, v, ok, n)
}

func CaseReturnFwdLitAny() {
	gp := func() (any, int) { return makePair() }
	v, n := gp()
	_, ok := v.(T)
	fmt.Printf("%v %T %v %d\\n", v, v, ok, n)
}

func mkIntStr() (int, string)    { return 7, "s" }
func getIntAny() (any, string)   { return mkIntStr() }

func CaseReturnFwdIntAny() {
	v, s := getIntAny()
	_, ok := v.(int)
	fmt.Println(v, s, ok)
}

func CaseReturnSameTuple() {
	v, n := sameTuple()
	fmt.Println(v, n)
}

type FwdM int

func (m FwdM) String() string      { return fmt.Sprint("m", int(m)) }
func mkM() (FwdM, int)             { return 3, 1 }
func getM() (fmt.Stringer, int)    { return mkM() }

func CaseReturnFwdStringer() {
	s, n := getM()
	fmt.Println(s.String(), n)
}

func showFwd(v any, n int) {
	_, ok := v.(T)
	fmt.Println(v, n, ok)
}

func CaseParamFwdStructAny() { showFwd(makePair()) }

type FwdO struct{}

func (FwdO) show(v any, n int) {
	_, ok := v.(T)
	fmt.Println(v, n, ok)
}

func CaseMethodParamFwdStruct() { FwdO{}.show(makePair()) }

func CaseDeferAndPrintlnFwd() {
	defer showFwd(makePair())
	fmt.Println(makePair())
}

func boxFwd(v any, n int) any {
	_, ok := v.(T)
	return fmt.Sprint(v, n, ok)
}

func passFwd() any { return boxFwd(makePair()) }

func CaseParamFwdAssignReturn() {
	s := boxFwd(makePair())
	var t any = boxFwd(makePair())
	s = boxFwd(makePair())
	fmt.Println(s, t, passFwd())
}

type IfaceC interface{ check(v any, n int) bool }
type IfaceO struct{}

func (*IfaceO) check(v any, n int) bool {
	_, ok := v.(T)
	return ok && n == 1
}

func wrapBool(b bool) bool { return b }

func CaseIfaceMethodFwd() {
	var c IfaceC = &IfaceO{}
	fmt.Println(wrapBool(c.check(makePair())))
	x := c.check(makePair())
	fmt.Println(x)
}

func CaseNilIfaceMethodFwd() {
	defer func() { fmt.Println(recover()) }()
	var c IfaceC
	fmt.Println(wrapBool(c.check(makePair())))
}

func main() {}
`);

const SWITCH_GO = `
func kind(v any) string {
	switch v.(type) {
	case map[int]int:
		return "ii"
	case map[int][]int:
		return "ia"
	case map[string]int:
		return "si"
	}
	return "?"
}
`;

const runDynProgCases = lazyProgramSuite(`package main

import "fmt"

func pair[K comparable, V any](k K, v V) any { return map[K]V{k: v} }
func mkMap[K comparable, V any]() any       { return make(map[K]V) }
${SWITCH_GO}

func CaseGenericMapLit() {
	fmt.Println(kind(pair(1, 2)), kind(pair(1, []int{2})), kind(pair("s", 5)))
	_, ok := pair("s", 5).(map[string]int)
	_, bad := pair("s", 5).(map[int]int)
	fmt.Println(ok, bad)
}

func CaseGenericMakeMap() {
	fmt.Println(kind(mkMap[string, int]()), kind(mkMap[int, int]()), kind(mkMap[int, []int]()))
}

type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }

func check(v any, n int) bool {
	t, ok := v.(T)
	return ok && t.A == 1 && n == 1
}

func wrap(b bool) bool { return b }

func pairSide() (T, int) {
	fmt.Println("pair")
	return makePair()
}

func side() bool {
	fmt.Println("side")
	return true
}

type O struct{}

func (O) check(v any, n int) bool {
	_, ok := v.(T)
	return ok && n == 1
}

var g = check(makePair())

func CaseNestedFwdExpr() {
	if check(makePair()) {
		fmt.Println("ok")
	} else {
		fmt.Println("fail")
	}
	fmt.Println(g, wrap(check(makePair())))
	fmt.Println(check(pairSide()) && side())
	fmt.Println(wrap(O{}.check(makePair())))
}

func main() {}
`);

test("defined func type is not an unnamed func; nil defined slice keeps its type", async () => {
	await runDynSuiteA("CaseDefFuncNilSlice", "false true\n");
});

test("converting a func to a defined type does not tag the shared func", async () => {
	await runDynSuiteA("CaseConvFuncNoTag", "true false\n");
});

section("Dynamic types of maps built in generic code");

test("a map literal built in a generic function keeps its instantiated type in an any", async () => {
	await runDynProgCases("CaseGenericMapLit", "ii ia si\ntrue false\n");
});

test("make(map[K]V) in a generic function keeps its instantiated type in an any", async () => {
	await runDynProgCases("CaseGenericMakeMap", "si ii ia\n");
});

section("Multi-value calls forwarded into interface results");

const FWD_PRELUDE = `type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }
`;

test("return f() boxes a forwarded struct into an any result by value", async () => {
	await runDynSuiteA("CaseReturnFwdStructAny", "{1} main.T true 1\n");
});

test("return f() into named any results keeps the forwarded values", async () => {
	await runDynSuiteA("CaseReturnFwdNamedAny", "{1} main.T true 1\n");
});

test("return f() in a func literal boxes the forwarded struct", async () => {
	await runDynSuiteA("CaseReturnFwdLitAny", "{1} main.T true 1\n");
});

test("return f() forwards an int into an any result", async () => {
	await runDynSuiteA("CaseReturnFwdIntAny", "7 s true\n");
});

test("return f() without interface results keeps the direct tuple", async () => {
	await runDynSuiteA("CaseReturnSameTuple", "{1} 1\n");
	const { js } = compile(`package main

${FWD_PRELUDE}
func same() (T, int) { return makePair() }

func main() {
	v, n := same()
	println(v.A, n)
}
`);
	const start = js.indexOf("function same(");
	const body = js.slice(start, js.indexOf("\n}", start));
	assert(start >= 0 && !body.includes("__fwd$"), `unexpected temps: ${body}`);
});

test("return f() boxes a forwarded named non-struct type into a method interface", async () => {
	await runDynSuiteA("CaseReturnFwdStringer", "m3 1\n");
});

section("Multi-value calls forwarded into interface parameters");

test("g(f()) boxes a forwarded struct into an any parameter by value", async () => {
	await runDynSuiteA("CaseParamFwdStructAny", "{1} 1 true\n");
});

test("a method call forwarding f() boxes the struct into an any parameter", async () => {
	await runDynSuiteA("CaseMethodParamFwdStruct", "{1} 1 true\n");
});

test("fmt.Println and defer keep forwarding multi-value calls", async () => {
	await runDynSuiteA("CaseDeferAndPrintlnFwd", "{1} 1\n{1} 1 true\n");
});

test("g(f()) forwards into an any parameter from assignments and returns", async () => {
	await runDynSuiteA(
		"CaseParamFwdAssignReturn",
		"{1} 1 true {1} 1 true {1} 1 true\n",
	);
});

test("g(f()) nested in a larger expression boxes the forwarded struct", async () => {
	await runDynProgCases(
		"CaseNestedFwdExpr",
		"ok\ntrue true\npair\nside\ntrue\ntrue\n",
	);
});

const runDynSuiteB = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"errors"
	"fmt"
)

type ArrP struct{ X, Y int }

func CaseArraysCompareElementwise() {
	var k, k2 any = [2]int{1, 2}, [2]int{1, 2}
	println(k == k2)
	var a, b any = [1]ArrP{{1, 2}}, [1]ArrP{{1, 2}}
	println(a == b)
	var c, d any = [2]int{1, 2}, [2]int{1, 3}
	println(c == d, c != d)
	var e, f any = [2]int{1, 2}, [2]int32{1, 2}
	println(e == f)
	var s, t any = [2]string{"a", "b"}, [2]string{"a", "b"}
	var u, v any = [3]int{1, 2, 3}, [2]int{1, 2}
	println(s == t, u == v, k == s)
}

type A [2]int
type S []int
type M map[string]int

func CaseNamedArrNotUnnamed() {
	var k any = A{1, 2}
	_, ok := k.([2]int)
	var j any = [2]int{1, 2}
	println(ok, k == j)
	_, ok2 := k.(A)
	println(ok2, k == any(A{1, 2}), k == any(A{1, 3}))
	_, ok3 := j.(A)
	println(ok3)
}

func namedArrKind(v any) string {
	switch v.(type) {
	case [2]int:
		return "unnamed"
	case A:
		return "A"
	}
	return "other"
}

func CaseNamedArrSwitch() {
	println(namedArrKind(A{1, 2}), namedArrKind([2]int{1, 2}), namedArrKind(1))
}

func CaseNamedSliceNotUnnamed() {
	var k any = S{1}
	_, ok := k.([]int)
	_, ok2 := k.(S)
	var j any = []int{1}
	_, ok3 := j.(S)
	println(ok, ok2, ok3)
}

func CaseNamedArrPrintCopyCmp() {
	var k any = A{1, 2}
	fmt.Printf("%v %T\\n", k, k)
	arr := A{3, 4}
	var j any = arr
	arr[0] = 0
	fmt.Println(j, arr)
	b := k.(A)
	b[0] = 9
	fmt.Println(k, b, k == any(A{1, 2}))
}

func swSliceA(v any) string {
	switch v.(type) {
	case []int:
		return "[]int"
	case S:
		return "S"
	}
	return "other"
}

func swSliceB(v any) string {
	switch v.(type) {
	case S:
		return "S"
	case []int:
		return "[]int"
	}
	return "other"
}

func CaseNamedSliceSwitchOrders() {
	println(swSliceA(S{1}), swSliceA([]int{1}), swSliceB(S{1}), swSliceB([]int{1}), swSliceA(nil))
}

func mkMapV[V any](v V) any  { return map[string]V{} }
func mksSliceV[V any](v V) any { return []V{v} }

func CaseGenMapSliceFuncs() {
	w := mkMapV(func() {})
	_, ok := w.(map[string]func())
	fmt.Printf("%T %v\\n", w, ok)
	s := mksSliceV(func() {})
	_, ok2 := s.([]func())
	fmt.Printf("%T %v\\n", s, ok2)
	n := mkMapV(1)
	_, ok3 := n.(map[string]int)
	fmt.Printf("%T %v\\n", n, ok3)
}

func tryAssertInt(w any) {
	defer func() { fmt.Println(recover()) }()
	_ = w.(int)
}

func CaseFailAssertArrSliceFuncs() {
	tryAssertInt([2]int{})
	tryAssertInt([]func(){})
	var w any = []func(){}
	_, ok := w.([]any)
	fmt.Println(ok)
}

func CaseSliceMethodIfaceNotAny() {
	var a any = []error{errors.New("x")}
	_, ok := a.([]any)
	_, ok2 := a.([]error)
	_, ok3 := a.([]fmt.Stringer)
	var b any = []any{1}
	_, ok4 := b.([]any)
	_, ok5 := b.([]error)
	fmt.Println(ok, ok2, ok3, ok4, ok5)
	fmt.Println(a.([]error)[0])
}

func CaseSliceAnySameAsIface() {
	var a any = []any{1}
	_, ok1 := a.([]any)
	_, ok2 := a.([]interface{})
	var b any = []interface{}{1}
	_, ok3 := b.([]any)
	_, ok4 := b.([]interface{})
	fmt.Println(ok1, ok2, ok3, ok4)
	var c any = []error{errors.New("x")}
	_, ok5 := c.([]any)
	_, ok6 := c.([]interface{})
	_, ok7 := c.([]error)
	fmt.Println(ok5, ok6, ok7)
}

func CaseFailAssertArrLens() {
	tryAssertInt([3]int{})
	tryAssertInt([2]string{})
	tryAssertInt([][2]int{})
	tryAssertInt([]func(int) (string, error){})
}

func CaseArrShareWasmDistinct() {
	var a any = [2]int64{1, 2}
	_, ok1 := a.([2]int)
	_, ok2 := a.([2]int64)
	var b any = [2]int32{1, 2}
	_, ok3 := b.([2]uint8)
	_, ok4 := b.([2]int32)
	var c any = [2]A{}
	_, ok5 := c.([2][2]int)
	_, ok6 := c.([2]A)
	var d any = [2]int{1, 2}
	_, ok7 := d.([2]int)
	_, ok8 := d.([3]int)
	println(ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8)
}

func arrIntKind(v any) string {
	switch x := v.(type) {
	case [2]int:
		return fmt.Sprint("int ", x[0])
	case [2]int64:
		return fmt.Sprint("int64 ", x[1])
	}
	return "other"
}

func CaseArrTypeSwitchByGoType() {
	fmt.Println(arrIntKind([2]int64{1, 2}), arrIntKind([2]int{3, 4}), arrIntKind([2]uint{}))
}

func CaseArrAnyPrintCopyCmpPanic() {
	arr := [2]int64{3, 4}
	var j any = arr
	arr[0] = 0
	fmt.Printf("%v %T %v\\n", j, j, arr)
	b := j.([2]int64)
	b[1] = 9
	fmt.Println(j, b, j == any([2]int64{3, 4}), j == any([2]int{3, 4}))
	tryAssertInt([2]int32{})
	tryAssertInt([3]uint8{})
}

func CaseInt64SliceDistinct() {
	var a any = []int64{1}
	_, ok1 := a.([]int)
	_, ok2 := a.([]uint64)
	_, ok3 := a.([]int64)
	var b any = []uint{1}
	_, ok4 := b.([]uint64)
	_, ok5 := b.([]uint)
	var c any = []int{1}
	_, ok6 := c.([]int)
	_, ok7 := c.([]int64)
	var d any = []float32{1}
	_, ok8 := d.([]float64)
	println(ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8)
	println(c.([]int)[0], a.([]int64)[0])
}

func slice64Kind(v any) string {
	switch v.(type) {
	case []int:
		return "int"
	case []int64:
		return "int64"
	case []uint64:
		return "uint64"
	}
	return "other"
}

func CaseSlice64Switch() {
	println(slice64Kind([]int64{1}), slice64Kind([]int{1}), slice64Kind([]uint64{1}), slice64Kind([]uint{1}))
}

func CaseSlice64FailAssert() {
	defer func() { fmt.Println(recover()) }()
	var a any = []int64{1}
	_ = a.([]int)
}

func CaseMapKeyValDistinct() {
	var a any = map[string]int64{"a": 1}
	_, ok1 := a.(map[string]int)
	_, ok2 := a.(map[string]int64)
	var b any = map[int]string{1: "x"}
	_, ok3 := b.(map[int64]string)
	_, ok4 := b.(map[int]string)
	var c any = map[string]int{"a": 1}
	_, ok5 := c.(map[string]int)
	_, ok6 := c.(map[string]uint)
	println(ok1, ok2, ok3, ok4, ok5, ok6)
	println(a.(map[string]int64)["a"], b.(map[int]string)[1], c.(map[string]int)["a"])
}

func mapKindName(v any) string {
	switch v.(type) {
	case map[string]int:
		return "int"
	case map[string]int64:
		return "int64"
	}
	return "other"
}

func CaseMapTypeSwitchAndTypeof() {
	var a any = map[string]int64{}
	var b any = map[int]string{}
	var c any = map[string]int{}
	fmt.Printf("%T %T %T\\n", a, b, c)
	fmt.Println(mapKindName(a), mapKindName(c), mapKindName(b))
}

func CaseNilMapKeepsType() {
	var m map[string]int64
	var a any = m
	_, ok1 := a.(map[string]int)
	got, ok2 := a.(map[string]int64)
	println(a == nil, ok1, ok2, got == nil)
}

func showJsonAny(v any) {
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
}

func CaseJsonEncodesArrMapAny() {
	showJsonAny([2]byte{1, 2})
	showJsonAny([2]bool{true, false})
	showJsonAny(map[string]int8{"a": 1})
	showJsonAny(map[string]bool{"a": true})
}

type T struct{ A int }

func mkSliceGen[V any](v V) any { return []V{v} }
func mkMapGen[V any](v V) any   { return map[string]V{"a": v} }

func CaseGenSlicePrintName() {
	w := mkSliceGen(3)
	fmt.Println(w)
	fmt.Printf("%T\\n", w)
	s := mkSliceGen("x")
	fmt.Println(s)
	fmt.Printf("%T\\n", s)
	f := mkSliceGen(func(a int, b ...string) (int, error) { return 0, nil })
	fmt.Printf("%T\\n", f)
	t := mkSliceGen(T{1})
	fmt.Printf("%T %v\\n", t, t)
	m := mkMapGen(3)
	fmt.Printf("%T %v\\n", m, m)
}

func genSliceSw(v any) string {
	switch v.(type) {
	case []int:
		return "int"
	case []string:
		return "string"
	}
	return "other"
}

func CaseGenSliceSwitch() {
	println(genSliceSw(mkSliceGen(1)), genSliceSw(mkSliceGen("a")), genSliceSw(mkSliceGen(1.5)), genSliceSw([]int{1}))
}

func CaseNilDefSliceAssert() {
	var s S
	var a any = s
	ns, _ := a.(S)
	println(ns == nil, len(ns))
	ns2 := a.(S)
	println(ns2 == nil, len(ns2))
	switch v := a.(type) {
	case S:
		println(v == nil, len(v))
	}
	var m M
	var b any = m
	nm, _ := b.(M)
	println(nm == nil, len(nm))
}

func CaseNonNilDefSliceAssert() {
	var a any = S{1}
	ns, _ := a.(S)
	println(ns == nil, len(ns))
	var e any = S{}
	es := e.(S)
	println(es == nil, len(es))
}

func mkArrGen[V any](v V) any { return [2]V{v, v} }
func mkVarGen[V any](v V) any {
	var x [2]V
	x[0] = v
	return x
}

func CaseGenArrayBoxPrintName() {
	fmt.Printf("%T %v\\n", mkArrGen(5), mkArrGen(5))
	fmt.Printf("%T %v\\n", mkArrGen("a"), mkArrGen("a"))
	fmt.Printf("%T %v\\n", mkArrGen(T{1}), mkArrGen(T{1}))
	fmt.Printf("%T %v\\n", mkVarGen(5), mkVarGen(5))
	fmt.Println(mkVarGen("z"))
	_, ok := mkArrGen(5).([2]int)
	_, bad := mkArrGen(5).([2]string)
	fmt.Println(ok, bad)
	var plain any = [2]int{1, 2}
	fmt.Printf("%T %v\\n", plain, plain)
}

func main() {}
`);

section("Array values in an interface");

test("arrays in an any compare element by element", async () => {
	await runDynSuiteB(
		"CaseArraysCompareElementwise",
		"true\ntrue\nfalse true\nfalse\ntrue false false\n",
	);
});

section("Named array and slice identity in an interface");

test("a named array in an any is not the unnamed array", async () => {
	await runDynSuiteB(
		"CaseNamedArrNotUnnamed",
		"false false\ntrue true false\nfalse\n",
	);
});

test("type switch tells a named array from its unnamed type", async () => {
	await runDynSuiteB("CaseNamedArrSwitch", "A unnamed other\n");
});

test("a named slice in an any is not the unnamed slice", async () => {
	await runDynSuiteB("CaseNamedSliceNotUnnamed", "false true false\n");
});

test("a named array in an any prints, copies and compares like an array", async () => {
	await runDynSuiteB(
		"CaseNamedArrPrintCopyCmp",
		"[1 2] main.A\n[3 4] [0 4]\n[1 2] [9 2] true\n",
	);
});

test("a type switch tells a named slice from its unnamed type in either order", async () => {
	await runDynSuiteB("CaseNamedSliceSwitchOrders", "S []int S []int other\n");
});

// The `js` target keeps its documented map-key stringification, so the two
// keys share a slot there.
test("named and unnamed arrays are distinct map[any] keys", async () => {
	await assertWasmProgramOutput(
		`package main


type A [2]int

func main() {
	m := map[any]int{A{1, 2}: 1}
	println(m[[2]int{1, 2}], m[A{1, 2}])
}
`,
		"0 1\n",
	);
});

section("Generic maps and slices of funcs in an interface");

test("a generic map or slice of funcs matches its type in an any", async () => {
	await runDynSuiteB(
		"CaseGenMapSliceFuncs",
		"map[string]func() true\n[]func() true\nmap[string]int true\n",
	);
});

section("Assertion panic names for arrays and slices of funcs");

test("failed assertions name arrays and slices of funcs", async () => {
	await runDynSuiteB(
		"CaseFailAssertArrSliceFuncs",
		"interface conversion: interface {} is [2]int, not int\ninterface conversion: interface {} is []func(), not int\nfalse\n",
	);
});

test("a slice of a method interface is not a slice of any", async () => {
	await runDynSuiteB(
		"CaseSliceMethodIfaceNotAny",
		"false true false true false\nx\n",
	);
});

test("[]any and []interface{} are the same dynamic type", async () => {
	await runDynSuiteB(
		"CaseSliceAnySameAsIface",
		"true true true true\nfalse false true\n",
	);
});

test("failed assertions name array lengths and element types", async () => {
	await runDynSuiteB(
		"CaseFailAssertArrLens",
		"interface conversion: interface {} is [3]int, not int\ninterface conversion: interface {} is [2]string, not int\ninterface conversion: interface {} is [][2]int, not int\ninterface conversion: interface {} is []func(int) (string, error), not int\n",
	);
});

section("Multi-value calls forwarded into interface methods");

test("a forwarded call spreads into an interface method call", async () => {
	await runDynSuiteA("CaseIfaceMethodFwd", "true\ntrue\n");
});

test("a forwarded call into a nil interface method reports the nil dereference", async () => {
	await runDynSuiteA(
		"CaseNilIfaceMethodFwd",
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

section("Array identity by Go type in an interface");

test("arrays that share a wasm type are distinct types in an any", async () => {
	await runDynSuiteB(
		"CaseArrShareWasmDistinct",
		"false true false true false true true false\n",
	);
});

test("a type switch picks the array by Go type", async () => {
	await runDynSuiteB("CaseArrTypeSwitchByGoType", "int64 2 int 3 other\n");
});

test("arrays of different element types are distinct map[any] keys", async () => {
	await assertWasmProgramOutput(
		`package main


func main() {
	m := map[any]int{[2]int{1, 2}: 1}
	println(m[[2]int{1, 2}], m[[2]int64{1, 2}], m[[2]int{1, 3}])
}
`,
		"1 0 0\n",
	);
});

test("arrays in an any still print, copy, compare and name themselves", async () => {
	await runDynSuiteB(
		"CaseArrAnyPrintCopyCmpPanic",
		"[3 4] [2]int64 [0 4]\n[3 4] [3 9] true false\ninterface conversion: interface {} is [2]int32, not int\ninterface conversion: interface {} is [3]uint8, not int\n",
	);
});

section("Slices of 64-bit integers in an interface");

test("slices of 64-bit integers are tagged per Go type in an any", async () => {
	await runDynSuiteB(
		"CaseInt64SliceDistinct",
		"false false true false true true false false\n1 1\n",
	);
});

test("a type switch picks the slice of 64-bit integers by Go type", async () => {
	await runDynSuiteB("CaseSlice64Switch", "int64 int uint64 other\n");
});

test("a failed assertion names a slice of 64-bit integers", async () => {
	await runDynSuiteB(
		"CaseSlice64FailAssert",
		"interface conversion: interface {} is []int64, not []int\n",
	);
});

section("Map identity by Go type in an interface");

test("maps with key or value types that share a wasm type are distinct in an any", async () => {
	await runDynSuiteB(
		"CaseMapKeyValDistinct",
		"false true false true true false\n1 x 1\n",
	);
});

test("%T and a type switch name each map by its Go type", async () => {
	await runDynSuiteB(
		"CaseMapTypeSwitchAndTypeof",
		"map[string]int64 map[int]string map[string]int\nint64 int other\n",
	);
});

test("a nil map in an any keeps its type", async () => {
	await runDynSuiteB("CaseNilMapKeepsType", "false false true true\n");
});

test("json encodes arrays and maps in an any as their own types", async () => {
	await runDynSuiteB(
		"CaseJsonEncodesArrMapAny",
		'[1,2] <nil>\n[true,false] <nil>\n{"a":1} <nil>\n{"a":true} <nil>\n',
	);
});

section("Slices that generic code boxes into an interface");

test("fmt prints and names a slice built in a generic function", async () => {
	await runDynSuiteB(
		"CaseGenSlicePrintName",
		"[3]\n[]int\n[x]\n[]string\n[]func(int, ...string) (int, error)\n[]main.T [{1}]\nmap[string]int map[a:3]\n",
	);
});

test("a slice built in a generic function matches its type in a type switch", async () => {
	await runDynSuiteB("CaseGenSliceSwitch", "int string other int\n");
});

section("Nil defined slices asserted out of an any");

test("a nil defined slice asserted out of an any is nil", async () => {
	await runDynSuiteB(
		"CaseNilDefSliceAssert",
		"true 0\ntrue 0\ntrue 0\ntrue 0\n",
	);
});

test("a non-nil defined slice asserted out of an any is not nil", async () => {
	await runDynSuiteB("CaseNonNilDefSliceAssert", "false 1\nfalse 0\n");
});

section("Arrays built in generic code and boxed into an any");

test("an array literal built in a generic function prints and names its type", async () => {
	await runDynSuiteB(
		"CaseGenArrayBoxPrintName",
		"[2]int [5 5]\n[2]string [a a]\n[2]main.T [{1} {1}]\n[2]int [5 0]\n[z ]\ntrue false\n[2]int [1 2]\n",
	);
});

section("An untyped rune constant has type rune");

const runDynJsSuite1 = lazyJsTargetsSuite(`package main

import "fmt"

func runeKindT(x any) { fmt.Printf("%T\\n", x) }

func CaseRuneInJs() {
	runeKindT('a')
}

type SwN struct{ A int }
type SwStr string

func swKind[T any](x any) string {
	switch x.(type) {
	case []T:
		return "[]T"
	case map[string]T:
		return "map[string]T"
	case *T:
		return "*T"
	case [2]T:
		return "[2]T"
	case func(T) T:
		return "func(T)T"
	case struct{ a T }:
		return "struct{a T}"
	}
	return "other"
}

func CaseSwitchCompTypeParam() {
	n := SwN{1}
	var by byte = 1
	var r rune = 1
	var e error
	var a any
	xs := []any{
		[]byte{1}, []rune{1}, []any{1}, []error{e}, []SwN{n}, []SwStr{"x"}, []int{1}, [][]int{{1}},
		map[string]byte{}, map[string]any{}, map[string]SwN{}, map[string]*SwN{},
		&by, &r, &a, &e, &n, new(SwStr), new([]int),
		[2]byte{}, [2]any{}, [2]SwN{}, [2]*int{},
		func(byte) byte { return 0 }, func(any) any { return nil }, func(SwN) SwN { return n },
		struct{ a byte }{}, struct{ a any }{}, struct{ a SwN }{}, struct{ a []int }{},
	}
	for i, x := range xs {
		println(i, swKind[byte](x), swKind[rune](x), swKind[any](x), swKind[error](x), swKind[SwN](x), swKind[SwStr](x), swKind[int](x), swKind[[]int](x), swKind[*SwN](x), swKind[*int](x))
	}
}

type S struct{ X int }
type GPtr[T any] *T
type SP *S
type W struct {
	P SP
	Q *S
}

func gptrKind(x any) string {
	switch x.(type) {
	case SP:
		return "SP"
	case *S:
		return "*S"
	case GPtr[S]:
		return "GPtr[S]"
	}
	return "other"
}

func CaseDefPtrStructPtr() {
	s := S{1}
	_, a := any(GPtr[S](&s)).(GPtr[S])
	_, b := any(GPtr[S](&s)).(*S)
	fmt.Println(a, b, any(GPtr[S](&s)) == any(&s))
	fmt.Printf("%T\\n", any(GPtr[S](&s)))
	var spnil SP
	var sp SP = &s
	_, c := any(sp).(*S)
	_, d := any(&s).(SP)
	_, e := any(sp).(SP)
	fmt.Println(any(spnil) == nil, c, d, e, any(sp) == any(&s), any(sp) == any(sp))
	fmt.Println(gptrKind(sp), gptrKind(spnil), gptrKind(&s), gptrKind(GPtr[S](&s)))
	v := any(sp).(SP)
	v.X = 5
	fmt.Println(s.X, any(sp))
	w := W{sp, &s}
	fmt.Println(fmt.Sprintf("%v", w.P) == fmt.Sprintf("%v", w.Q), fmt.Sprintf("%p", sp) == fmt.Sprintf("%p", &s))
}

type G[T any] struct{ V T }

func asVal[V any](x any) bool { _, ok := x.(V); return ok }

func CaseFieldNamesTagsByteRuneAny() {
	var y any = G[struct{ byte int }]{}
	_, ok := y.(G[struct{ uint8 int }])
	_, ok2 := y.(G[struct{ byte int }])
	var z any = G[struct{ X int \`json:"any"\` }]{}
	_, ok3 := z.(G[struct{ X int \`json:"interface {}"\` }])
	println(ok, ok2, ok3)
	println(asVal[struct{ rune rune }](struct{ rune int32 }{}), asVal[struct{ uint8 int }](struct{ byte int }{}), asVal[G[uint8]](G[byte]{}), asVal[G[interface{}]](G[any]{}))
}

type GS[T any] []T
type GM[T any] map[string]T
type GA[T any] [2]T
type GF[T any] func(T) T
type MySlice []int
type MyFunc func(int) int
type MyMap map[string]int
type MyArr [2]int
type MyInt int

func (MyInt) M() {}

func wrapPtr[T any](x any) bool     { return asVal[*T](x) }
func wrapPtrPtr[T any](x any) bool  { return asVal[**T](x) }
func wrapAnon[T any](x any) bool    { return asVal[struct{ a T }](x) }
func wrapAnonPtr[T any](x any) bool { return asVal[*struct{ a T }](x) }
func wrapSlice[T any](x any) bool   { return asVal[[]*T](x) }
func wrapMap[T any](x any) bool     { return asVal[map[string]*T](x) }
func wrapFunc[T any](x any) bool    { return asVal[func(T) *T](x) }
func wrapArr[T any](x any) bool     { return asVal[[2]*T](x) }
func wrapGS[T any](x any) bool      { return asVal[*GS[T]](x) }
func wrapGSv[T any](x any) bool     { return asVal[GS[T]](x) }
func wrapG[T any](x any) bool       { return asVal[*G[T]](x) }
func wrapIface[T any](x any) bool   { return asVal[interface{ M() }](x) }

func CaseAssertTypeArgComposite() {
	println(wrapPtr[string](any(new(int))), wrapPtr[int](any(new(int))), wrapPtr[S](any(&S{})), wrapPtr[S](any(new(int))), wrapPtr[MyInt](any(new(int))), wrapPtr[MyInt](any(new(MyInt))), wrapPtr[G[int]](any(&G[string]{})), wrapPtr[G[int]](any(&G[int]{})))
	println(wrapPtrPtr[int](any(new(*int))), wrapPtrPtr[string](any(new(*int))))
	println(asVal[struct{ byte }](struct{ uint8 }{}), asVal[G[struct{ byte }]](G[struct{ uint8 }]{}), asVal[struct{ byte }](struct{ byte }{}), asVal[*struct{ byte }](&struct{ uint8 }{}))
	println(asVal[*GS[int]](any(new(GS[string]))), asVal[*GM[int]](any(new(GM[string]))), asVal[*GA[int]](any(new(GA[string]))), asVal[*GF[int]](any(new(GF[string]))), asVal[*MySlice](any(new([]int))), asVal[*MyFunc](any(new(func(int) int))), asVal[*MyMap](any(new(map[string]int))), asVal[*MyArr](any(new([2]int))))
	println(asVal[*GS[int]](any(new(GS[int]))), asVal[*GM[int]](any(new(GM[int]))), asVal[*GA[int]](any(new(GA[int]))), asVal[*GF[int]](any(new(GF[int]))), asVal[*MySlice](any(new(MySlice))), asVal[*MyFunc](any(new(MyFunc))), asVal[*MyMap](any(new(MyMap))), asVal[*MyArr](any(new(MyArr))))
	println(wrapAnon[int](any(struct{ a int }{1})), wrapAnon[string](any(struct{ a int }{1})), wrapAnonPtr[int](any(&struct{ a int }{1})), wrapAnonPtr[string](any(&struct{ a int }{1})))
	println(wrapSlice[int](any([]*int{})), wrapSlice[string](any([]*int{})), wrapMap[int](any(map[string]*int{})), wrapMap[string](any(map[string]*int{})), wrapFunc[int](any(func(int) *int { return nil })), wrapFunc[string](any(func(int) *int { return nil })), wrapArr[int](any([2]*int{})), wrapArr[string](any([2]*int{})))
	println(wrapGS[int](any(new(GS[int]))), wrapGS[string](any(new(GS[int]))), wrapGSv[int](any(GS[int]{})), wrapGSv[string](any(GS[int]{})), wrapG[int](any(&G[int]{})), wrapG[string](any(&G[int]{})))
	println(wrapIface[int](any(MyInt(1))), wrapIface[int](any(1)))
	println(asVal[*MyInt](any(new(MyInt))), asVal[*MyInt](any(new(int))), asVal[*S](any(&S{})), asVal[*S](any(&G[int]{})), asVal[*G[int]](any(&G[int]{})), asVal[*G[int]](any(&G[string]{})), asVal[**int](any(new(*int))), asVal[**int](any(new(*string))))
}

func main() {}
`);

const runDynJsSuite2 = lazyJsTargetsSuite(`package main

import (
	"fmt"
	"math"
)

type F func()
type GF[T any] func(T)
type S struct{ X []int }

func tryRun(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func CaseUncomparablePanicText() {
	var f1, f2 any = GF[int](nil), GF[int](nil)
	tryRun(func() { fmt.Println(f1 == f2) })
	tryRun(func() { fmt.Println(f1 == f1) })
	s := any([]int{1})
	m := any(map[int]int{})
	st := any(S{})
	tryRun(func() { fmt.Println(s == s) })
	tryRun(func() { fmt.Println(m == m) })
	tryRun(func() { fmt.Println(st == st) })
	tryRun(func() { fmt.Println(s == any(1)) })
	tryRun(func() { fmt.Println(st != st) })
	tryRun(func() { fmt.Println(any([]int{1}) == any(2)) })
}

func CaseHashFuncKeyPanics() {
	m := map[any]int{}
	var af any = F(nil)
	var gf any = GF[int](nil)
	tryRun(func() { m[af] = 1 })
	tryRun(func() { m[gf] = 1 })
	fmt.Println(len(m))
}

type SAny struct{ X any }
type GB[T any] struct{ s []T }
type G[T any] struct{ x T }
type GA[T any] [2][]T
type GA2[T any] [2]T
type MS []int
type MM map[int]int
type MF func()
type US struct{ X []int }

func (MS) M() {}
func (MM) M() {}
func (MF) M() {}

type GS[T any] []T
type GM[T any] map[string]T
type SwP struct{ x float64 }

func eqAny[T comparable](a, b T) bool { return a == b }
func genAny[T any](v T) any           { return G[T]{v} }

func CaseIfaceEqSiblings() {
	fn := func() {}
	fn2 := func() {}
	tryRun(func() { fmt.Println(any(fn) == any(fn2)) })
	tryRun(func() { fmt.Println(any(SAny{[]int{1}}) == any(SAny{[]int{1}})) })
	tryRun(func() { fmt.Println(any(SAny{1}) == any(SAny{1}), any(SAny{1}) == any(SAny{2}), any(SAny{"a"}) == any(SAny{1})) })
	tryRun(func() { fmt.Println(any(G[int]{1}) == any(G[string]{"a"}), any(G[int]{1}) == any(G[int]{1}), any(G[int]{1}) == any(G[int]{2})) })
	tryRun(func() { fmt.Println(any(GS[int]{1}) == any(GS[int]{1})) })
	tryRun(func() { fmt.Println(any(GM[int]{}) == any(GM[int]{})) })
	tryRun(func() { fmt.Println(any(GS[int]{1}) == any(GS[string]{"a"})) })
	x := [2]float64{1, 2}
	y := [2]float64{1, 2}
	tryRun(func() { fmt.Println(any(&x) == any(&x), any(&x) == any(&y), any(x) == any(y)) })
	p := &SwP{1}
	tryRun(func() { fmt.Println(any(p) == any(p), any(p) == any(&SwP{1}), any(*p) == any(SwP{1})) })
	n := any([2]SwP{{math.NaN()}, {1}})
	tryRun(func() { fmt.Println(n == n) })
	sn := any(SAny{math.NaN()})
	tryRun(func() { fmt.Println(eqAny[any](sn, sn)) })
	tryRun(func() { fmt.Println(eqAny[any](any(1), any(1)), eqAny[any](any([]int{1}), any([]int{1}))) })
	var e1, e2 error
	fmt.Println(e1 == e2)
	switch sn {
	case sn:
		fmt.Println("matched")
	default:
		fmt.Println("nomatch")
	}
	tryRun(func() { fmt.Println(any(map[int]int{}) == any(map[string]int{})) })
}

type FloatS struct{ X float64 }

func CaseAnonStructFieldsTags() {
	println(any(struct{ X int }{1}) == any(struct{ X any }{1}), any(struct{ X int }{1}) == any(struct{ X float64 }{1}))
	println(any(struct {
		X int \`json:"a"\`
	}{1}) == any(struct {
		X int \`json:"b"\`
	}{1}), any(struct{ X int }{1}) == any(struct{ X int }{1}), any(struct{ X int }{1}) != any(struct{ X int }{2}))
	println(any(struct{ X []int }{}) == any(struct{ X any }{}), any(FloatS{1}) == any(struct{ X float64 }{1}))
}

func CaseEveryUncomparableInEq() {
	fn1, fn2 := func() {}, func() {}
	tryRun(func() { fmt.Println(any(fn1) == any(fn1)) })
	tryRun(func() { fmt.Println(any(F(fn1)) == any(F(fn1))) })
	tryRun(func() { fmt.Println(any(GF[int](func(int) {})) != any(GF[int](nil))) })
	tryRun(func() { fmt.Println(any(SAny{fn1}) == any(SAny{fn2})) })
	tryRun(func() { fmt.Println(any(SAny{fn1}) == any(SAny{fn1})) })
	tryRun(func() { fmt.Println(eqAny[any](any(fn1), any(fn1))) })
	tryRun(func() { fmt.Println(any(GB[int]{}) == any(GB[int]{})) })
	tryRun(func() { fmt.Println(any(G[[]int]{}) == any(G[[]int]{})) })
	tryRun(func() { fmt.Println(any(G[US]{}) == any(G[US]{})) })
	tryRun(func() { fmt.Println(genAny([]int{}) == genAny([]int{})) })
	tryRun(func() { fmt.Println(any(G[int]{1}) == any(G[int]{1}), genAny(1) == genAny(2)) })
	tryRun(func() { fmt.Println(any(GA[int]{}) == any(GA[int]{})) })
	tryRun(func() { fmt.Println(any(GA2[[]int]{}) == any(GA2[[]int]{})) })
	tryRun(func() { fmt.Println(any(GA2[int]{}) == any(GA2[int]{})) })
	tryRun(func() { fmt.Println(any(MS(nil)) == any(MS(nil))) })
	tryRun(func() { fmt.Println(any(MM(nil)) == any(MM(nil))) })
	tryRun(func() { fmt.Println(any(MF(nil)) == any(MF(nil))) })
	tryRun(func() { fmt.Println(any([2][]int{}) == any([2][]int{})) })
	tryRun(func() { fmt.Println(any([2]func(){}) == any([2]func(){})) })
	tryRun(func() { fmt.Println(any([2]map[int]int{}) == any([2]map[int]int{})) })
	tryRun(func() { fmt.Println(any([2]US{}) == any([2]US{})) })
	tryRun(func() { fmt.Println(any(struct{ X []int }{}) == any(struct{ X []int }{})) })
	tryRun(func() { fmt.Println(any(struct{ F func() }{}) == any(struct{ F func() }{})) })
	u := &US{}
	tryRun(func() { fmt.Println(any(u) == any(u), any(u) == any(&US{}), any(US{}) == any(u)) })
	s1, s2 := SAny{[]int{1}}, SAny{[]int{1}}
	tryRun(func() { fmt.Println(s1 == s2) })
	tryRun(func() { fmt.Println(s1 == s1) })
	tryRun(func() { fmt.Println(s1 != SAny{1}) })
	tryRun(func() {
		switch s1 {
		case s1:
			fmt.Println("matched")
		}
	})
}

func CaseEveryUnhashableKey() {
	m := map[any]int{}
	tryRun(func() { m[any(F(func() {}))] = 1 })
	tryRun(func() { m[any(GF[int](func(int) {}))] = 1 })
	tryRun(func() { m[any(func() {})] = 1 })
	tryRun(func() { m[any(MS(nil))] = 1 })
	tryRun(func() { m[any(GB[int]{})] = 1 })
	tryRun(func() { m[any(G[[]int]{})] = 1 })
	tryRun(func() { m[any(GA[int]{})] = 1 })
	tryRun(func() { m[any([2][]int{})] = 1 })
	tryRun(func() { m[any(struct{ X []int }{})] = 1 })
	tryRun(func() { m[any(SAny{[]int{}})] = 1 })
	tryRun(func() { m[any([1]any{map[int]int{}})] = 1 })
	u := &US{}
	m[any(u)] = 1
	m[any(G[int]{1})] = 2
	m[any([2]int{})] = 3
	m[any(struct{ X int }{})] = 4
	m[any(SAny{1})] = 5
	fmt.Println(len(m), m[any(u)], m[any(G[int]{1})], m[any(SAny{1})])
}

type SN struct{ X float64 }
type GBox[T any] struct{ V T }

func eqBox[T comparable](x T) bool { a := GBox[T]{x}; return a == a }
func neBox[T comparable](x T) bool { a := GBox[T]{x}; return a != a }
func eqArr[T comparable](x T) bool { a := [1][1]T{{x}}; return a == a }
func eqPtr[T comparable](x T) bool { a := GBox[*T]{&x}; return a == a }
func swBox[T comparable](x T) bool {
	a := GBox[T]{x}
	switch a {
	case a:
		return true
	}
	return false
}

func tryBool(f func() bool) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(r)
		}
	}()
	fmt.Println(f())
}

func CaseTypeParamEqNanPanic() {
	nan := math.NaN()
	tryBool(func() bool { return eqBox(nan) })
	tryBool(func() bool { return neBox(nan) })
	tryBool(func() bool { return eqBox(SN{nan}) })
	tryBool(func() bool { return eqArr(SN{nan}) })
	tryBool(func() bool { return swBox(nan) })
	tryBool(func() bool { return eqBox(1) && eqArr(SN{1}) && swBox("a") })
	tryBool(func() bool { return eqPtr(nan) && eqPtr(FloatS{nan}) })
	tryBool(func() bool { return eqBox[any]([]int{1}) })
	tryBool(func() bool { return swBox[any]([]int{1}) })
	tryBool(func() bool { return eqArr[any](map[int]int{}) })
}

type Outer struct{ In SN }
type Outer2 struct{ O Outer }
type NanW struct{ P *FloatS }
type MF64 float64
type MC128 complex128
type MA [1]float64

func (MF64) M()  {}
func (MC128) M() {}
func (MA) M()    {}

func CaseNestedIfaceFieldEq() {
	nan := math.NaN()
	smf := SAny{MF64(nan)}
	smc := SAny{MC128(complex(nan, 0))}
	sma := SAny{MA{nan}}
	fmt.Println(smf == smf, smf != smf, smc == smc, sma == sma)
	so2 := SAny{Outer2{Outer{SN{nan}}}}
	ao2 := [1]any{Outer2{Outer{SN{nan}}}}
	fmt.Println(so2 == so2, any(so2) == any(so2), ao2 == ao2, any(ao2) == any(ao2), eqAny(so2, so2))
	var anon struct{ A struct{ B struct{ X float64 } } }
	anon.A.B.X = nan
	sanon := SAny{anon}
	sarr := SAny{[1][1]SN{{{nan}}}}
	aarr := [1][1]any{{SN{nan}}}
	fmt.Println(sanon == sanon, sarr == sarr, aarr == aarr)
	switch so2 {
	case so2:
		fmt.Println("matched")
	default:
		fmt.Println("no match")
	}
	w := NanW{&FloatS{nan}}
	sw := SAny{w}
	pf := MF64(nan)
	sp := SAny{&pf}
	fmt.Println(sw == sw, [1]any{w} == [1]any{w}, any([1]NanW{w}) == any([1]NanW{w}), sp == sp)
	fmt.Println(SAny{Outer2{Outer{SN{1}}}} == SAny{Outer2{Outer{SN{1}}}}, SAny{Outer2{Outer{SN{1}}}} == SAny{Outer2{Outer{SN{2}}}}, SAny{MF64(1)} == SAny{MF64(1)})
}

type MA2 [1]SN

func (MA2) M() {}

type MA3 [1][1]float64

func (MA3) M() {}

type MAP [1]*FloatS

func (MAP) M() {}

type ArrGA[T any] [1]T

func (g ArrGA[T]) M() {}

type MStr string

func (MStr) M() {}

type MFVal float64

func (MFVal) M()  {}
func (*MFVal) N() {}

type MCVal complex128

func (MCVal) M() {}

func CaseBoxedDefinedArrStructEq() {
	nan := math.NaN()
	x := any(MA2{{nan}})
	y := SAny{MA2{{nan}}}
	z := any(MA3{{nan}})
	p := any(MAP{&FloatS{nan}})
	fmt.Println(x == x, y == y, z == z, p == p)
	g := any(ArrGA[SN]{{nan}})
	g1 := any(ArrGA[SN]{{1}})
	fmt.Println(g == g, g1 == g1, g1 == any(ArrGA[SN]{{1}}), g1 == any(ArrGA[SN]{{2}}), any(ArrGA[int]{1}) == any(ArrGA[int]{1}))
	fmt.Println(any(MStr("a")) == any(MStr("a")), any(MStr("a")) == any(MStr("b")), any(MFVal(1)) == any(MFVal(1)), any(MFVal(nan)) == any(MFVal(nan)))
	m := MFVal(nan)
	pm := &m
	fmt.Println(any(pm) == any(pm), any(MCVal(complex(1, 2))) == any(MCVal(complex(1, 2))), any(MA2{{1}}) == any(MA2{{1}}), any(MA2{{1}}) == any(MA2{{2}}))
}

type OuterAny struct{ S SAny }
type O2 struct{ O OuterAny }

func tryKey(k any) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(r)
		}
	}()
	m := map[any]int{}
	m[k] = 1
	m[k] = 2
	fmt.Println(len(m), m[k])
}

func CaseNestedUnhashableKeyPanic() {
	tryKey(any([1]SAny{{[]int{}}}))
	tryKey(any(O2{OuterAny{SAny{[]int{}}}}))
	tryKey(any([1]struct{ X any }{{[]int{}}}))
	tryKey(any([1][1]SAny{{{map[int]int{}}}}))
	tryKey(any(SAny{SAny{[]int{}}}))
	var a struct{ A struct{ B struct{ X any } } }
	a.A.B.X = []int{}
	tryKey(any(a))
	tryKey(any(GBox[any]{[]int{}}))
	tryKey(any(&SAny{[]int{}}))
	tryKey(any([1]*SAny{{[]int{}}}))
	tryKey(any(struct{ P *SAny }{&SAny{[]int{}}}))
	tryKey(any(O2{OuterAny{SAny{1}}}))
	tryKey(any([2]SAny{{1}, {"a"}}))
}

func main() {}
`);

const runDynSuiteC = lazyAllTargetsSuite(`package main

import "fmt"

const runeK = 'x'

func CaseRuneConstantsArith() {
	r := 'x'
	var i int32 = r
	fmt.Println(i, runeK, 'a'+'b', runeK+1, r+1, r*2, -r)
	fmt.Println(string(r), string(runeK))
	fmt.Printf("%c %q %U %d\\n", r, r, r, r)
	var f float64 = 'a'
	var by byte = 'a'
	var u uint = 'b'
	fmt.Println(f, by, u)
	m := map[rune]int{'a': 1}
	fmt.Println(m['a'])
	for _, c := range "hé" {
		fmt.Println(c == 'é', c-'a')
	}
	s := "abc"
	fmt.Println(s[0] == 'a', s[1]-'a'+'A')
	switch r {
	case 'x':
		fmt.Println("sw")
	}
}

func CaseSmallElemMapsArraysTypeof() {
	var a any = map[string]bool{"a": true}
	fmt.Printf("%T|%v\\n", a, a)
	var b any = [2]bool{true, false}
	fmt.Printf("%T|%v\\n", b, b)
	var c any = map[rune]string{'a': "x"}
	fmt.Printf("%T|%v\\n", c, c)
	var d any = map[int32]bool{1: true}
	fmt.Printf("%T|%v\\n", d, d)
	var e any = map[int8]int{1: 2}
	fmt.Printf("%T|%v\\n", e, e)
	var f any = map[bool]int{true: 2}
	fmt.Printf("%T|%v\\n", f, f)
	var g any = [2]int32{1, 2}
	fmt.Printf("%T|%v\\n", g, g)
	var h any = [2]uint8{1, 2}
	fmt.Printf("%T|%v\\n", h, h)
	m := make(map[string]bool)
	m["z"] = true
	var i any = m
	fmt.Printf("%T|%v\\n", i, i)
	var arr [2]bool
	var j any = arr
	fmt.Printf("%T|%v\\n", j, j)
	var k any = make(map[int8]bool)
	fmt.Printf("%T|%v\\n", k, k)
}

func showSmall(a any) {
	switch x := a.(type) {
	case [2]bool:
		fmt.Println("bool", x)
	case [2]uint8:
		fmt.Println("u8", x)
	case [2]int32:
		fmt.Println("i32", x)
	case map[string]bool:
		fmt.Println("mb", x)
	case map[string]int8:
		fmt.Println("mi8", x)
	case map[string]int:
		fmt.Println("mi", x)
	}
}

func CaseSmallElemAssertSwitch() {
	showSmall([2]bool{true, false})
	showSmall([2]uint8{1, 2})
	showSmall([2]int32{1, 2})
	showSmall(map[string]bool{"a": true})
	showSmall(map[string]int8{"a": 3})
	showSmall(map[string]int{"a": 3})
	var a any = map[string]bool{"a": true}
	_, ok := a.(map[string]int)
	_, ok2 := a.(map[string]bool)
	fmt.Println(ok, ok2)
	var b any = [2]uint8{}
	_, ok = b.([2]int32)
	fmt.Println(ok)
}

func CaseFuncMapBoolSmallIntKeys() {
	var a any = map[bool]func(){}
	fmt.Printf("%T\\n", a)
	var b any = map[int32]func(int) string{}
	fmt.Printf("%T\\n", b)
	var c any = map[uint8]func(){}
	fmt.Printf("%T\\n", c)
	var d any = map[rune]func(){}
	fmt.Printf("%T\\n", d)
	var e any = map[bool][]func(){}
	fmt.Printf("%T\\n", e)
	var f any = map[bool]map[bool]func(){}
	fmt.Printf("%T\\n", f)
	var g any = map[string]map[bool]func(){}
	fmt.Printf("%T\\n", g)
	var h any = map[bool]func(int){}
	fmt.Printf("%T\\n", h)
}

func CaseFuncMapBoolAssert() {
	var a any = map[bool]func(){}
	_, ok := a.(map[bool]func())
	_, ok2 := a.(map[bool]func(int))
	_, ok3 := a.(map[string]func())
	println(ok, ok2, ok3)
}

func CaseFuncMapStringAndPtrBool() {
	var a any = map[string]func(){}
	var b any = map[bool]*int{}
	fmt.Printf("%T %T\\n", a, b)
}

func genBox[T any](v T) any { return v }
func showBox(a any)        { fmt.Printf("%T|%v\\n", a, a) }

type S struct{ n int }
type T struct{ n int }

func CaseGenBox0() { showBox(genBox(map[string]bool{"a": true})); showBox(genBox(map[string]int{"a": 1})) }
func CaseGenBox1() { showBox(genBox(map[string]int{"a": 1})); showBox(genBox(map[string]bool{"a": true})) }
func CaseGenBox2() { showBox(genBox(map[string]int{"a": 1})); showBox(genBox(map[int]string{1: "x"})) }
func CaseGenBox3() { showBox(genBox([2]int{1, 2})); showBox(genBox([2]string{"a", "b"})) }
func CaseGenBox4() { showBox(genBox(map[string]int{"a": 1})); showBox(genBox(map[string]int{"b": 2})) }
func CaseGenBox5() { showBox(genBox([]int{1})); showBox(genBox([]string{"a"})); showBox(genBox(&S{4})) }
func CaseGenBox6() {
	var m map[string]int
	n := genBox(m)
	_, ok := n.(map[string]int)
	fmt.Println(ok)
	showBox(n)
}

func CaseGenBoxAssert() {
	a := genBox(map[string]bool{"a": true})
	b := genBox([2]string{"p", "q"})
	_, ok1 := a.(map[string]int)
	_, ok2 := a.(map[string]bool)
	_, ok3 := b.([2]int)
	_, ok4 := b.([2]string)
	fmt.Println(ok1, ok2, ok3, ok4)
}

func mkArrBool[V any](v V) any { return [2]V{v, v} }

func CaseIntStringFloat32Unchanged() {
	var a any = map[string]int{"a": 1}
	fmt.Printf("%T|%v\\n", a, a)
	var b any = [2]string{"a", "b"}
	fmt.Printf("%T|%v\\n", b, b)
	var c any = [2]float32{1, 2}
	fmt.Printf("%T|%v\\n", c, c)
	var d any = []bool{true}
	fmt.Printf("%T|%v\\n", d, d)
	var e any = []int32{1}
	fmt.Printf("%T|%v\\n", e, e)
	g := mkArrBool(true)
	fmt.Printf("%T|%v\\n", g, g)
}

func showStructBox(label string, x any) {
	_, isV := x.(S)
	_, isP := x.(*S)
	fmt.Printf("%s %T|%v %v %v\\n", label, x, x, isV, isP)
}

func CaseGenPtrFirstThenStruct() {
	showStructBox("p", genBox(&S{4}))
	showStructBox("v", genBox(S{5}))
}

func CaseGenStructFirstThenPtr() {
	showStructBox("v", genBox(S{5}))
	showStructBox("p", genBox(&S{4}))
}

func CaseGenStructAlternating() {
	showStructBox("a", genBox(&S{1}))
	showStructBox("b", genBox(S{2}))
	showStructBox("c", genBox(&S{3}))
	showStructBox("d", genBox(S{4}))
	fmt.Printf("%T|%v\\n", genBox(T{6}), genBox(T{6}))
	fmt.Printf("%T|%v\\n", genBox(&T{7}), genBox(&T{7}))
}

func CaseNonGenStructPtrBoxes() {
	var p any = &S{4}
	var v any = S{5}
	showStructBox("p", p)
	showStructBox("v", v)
}

type MyAny any
type IfaceB interface{}
type BoxEmpty[T any] any

func CaseDefEmptyIface() {
	var v MyAny = 2
	var w MyAny = "s"
	fmt.Println(v, w)
}

func CaseDefEmptyIfaceConv() {
	var b IfaceB = 3
	var a any = b
	var p *IfaceB = &b
	fmt.Println(a, *p)
}

func CaseGenDefEmptyIface() {
	var b BoxEmpty[int] = 2
	fmt.Println(b)
}

func main() {}
`);

test("a rune literal, constant and sum box as int32 in an any on wasm", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

const k = 'x'

func f(x any) { fmt.Printf("%T\\n", x) }

func main() {
	f('a')
	f(k)
	f('a' + 'b')
	r := 'x'
	f(r)
	xs := []any{'a'}
	fmt.Printf("%T\\n", xs[0])
	var a any = 'a'
	_, ok := a.(rune)
	_, notInt := a.(int)
	fmt.Println(ok, notInt)
	switch a.(type) {
	case int:
		fmt.Println("int")
	case rune:
		fmt.Println("rune")
	}
}
`,
		"int32\nint32\nint32\nint32\nint32\ntrue false\nrune\n",
	);
});

test("a rune literal in an any reports int in JavaScript, as documented", async () => {
	await runDynJsSuite1("CaseRuneInJs", "int\n");
});

test("rune constants and arithmetic behave as before on every target", async () => {
	await runDynSuiteC(
		"CaseRuneConstantsArith",
		"120 120 195 121 121 240 -120\nx x\nx 'x' U+0078 120\n97 97 98\n1\nfalse 7\ntrue 136\ntrue 66\nsw\n",
	);
});

for (const target of ["js", "both", "wasm"]) {
	for (const [name, body, want] of [
		[
			"a rune variable into an int",
			"r := 'x'\n\tvar i int = r\n\t_ = i",
			"cannot use r (variable of type int32) as int value in variable declaration",
		],
		[
			"an int variable into a rune",
			"n := 1\n\tvar r rune = n\n\t_ = r",
			"cannot use n (variable of type int) as int32 value in variable declaration",
		],
		[
			"a rune constant sum into an int variable",
			"const r = 'a'\n\tn := r\n\tvar i int = n\n\t_ = i",
			"cannot use n (variable of type int32) as int value in variable declaration",
		],
	]) {
		test(`${name} is rejected (${target})`, () => {
			const src = `package main\n\nfunc main() {\n\t${body}\n}\n`;
			const errors =
				target === "wasm"
					? compileWasm(src).errors
					: compile(src, { target }).errors;
			assertErrorContains(errors, want);
		});
	}
}

test("maps and arrays of booleans and small integers print and name their type in an any", async () => {
	await runDynSuiteC(
		"CaseSmallElemMapsArraysTypeof",
		"map[string]bool|map[a:true]\n[2]bool|[true false]\nmap[int32]string|map[97:x]\nmap[int32]bool|map[1:true]\nmap[int8]int|map[1:2]\nmap[bool]int|map[true:2]\n[2]int32|[1 2]\n[2]uint8|[1 2]\nmap[string]bool|map[z:true]\n[2]bool|[false false]\nmap[int8]bool|map[]\n",
	);
});

test("small-element maps and arrays keep their identity in assertions and type switches", async () => {
	await runDynSuiteC(
		"CaseSmallElemAssertSwitch",
		"bool [true false]\nu8 [1 2]\ni32 [1 2]\nmb map[a:true]\nmi8 map[a:3]\nmi map[a:3]\nfalse true\nfalse\n",
	);
});

test("maps of funcs with bool or small-integer keys are named in an any", async () => {
	await runDynSuiteC(
		"CaseFuncMapBoolSmallIntKeys",
		"map[bool]func()\nmap[int32]func(int) string\nmap[uint8]func()\nmap[int32]func()\nmap[bool][]func()\nmap[bool]map[bool]func()\nmap[string]map[bool]func()\nmap[bool]func(int)\n",
	);
});

test("a map of funcs with a bool key keeps its exact type in assertions", async () => {
	await runDynSuiteC("CaseFuncMapBoolAssert", "true false false\n");
});

test("maps of funcs with string keys and maps of pointers with bool keys are unchanged", async () => {
	await runDynSuiteC(
		"CaseFuncMapStringAndPtrBool",
		"map[string]func() map[bool]*int\n",
	);
});

for (const [name, fn, want] of [
	[
		"a bool map then an int map",
		"CaseGenBox0",
		"map[string]bool|map[a:true]\nmap[string]int|map[a:1]\n",
	],
	[
		"an int map then a bool map",
		"CaseGenBox1",
		"map[string]int|map[a:1]\nmap[string]bool|map[a:true]\n",
	],
	[
		"a string-keyed map then an int-keyed map",
		"CaseGenBox2",
		"map[string]int|map[a:1]\nmap[int]string|map[1:x]\n",
	],
	[
		"an int array then a string array",
		"CaseGenBox3",
		"[2]int|[1 2]\n[2]string|[a b]\n",
	],
	[
		"two maps of one type",
		"CaseGenBox4",
		"map[string]int|map[a:1]\nmap[string]int|map[b:2]\n",
	],
	[
		"slices and struct pointers",
		"CaseGenBox5",
		"[]int|[1]\n[]string|[a]\n*main.S|&{4}\n",
	],
	["a nil map stays nil", "CaseGenBox6", "true\nmap[string]int|map[]\n"],
]) {
	test(`generic code boxes ${name} with each call's own type`, async () => {
		await runDynSuiteC(fn, want);
	});
}

test("generic boxing keeps the exact type in assertions", async () => {
	await runDynSuiteC("CaseGenBoxAssert", "false true false true\n");
});

test("int, string and float32 element composites and slices in an any are unchanged", async () => {
	await runDynSuiteC(
		"CaseIntStringFloat32Unchanged",
		"map[string]int|map[a:1]\n[2]string|[a b]\n[2]float32|[1 2]\n[]bool|[true]\n[]int32|[1]\n[2]bool|[true true]\n",
	);
});

section("Struct values and pointers boxed by generic code");

test("a pointer boxed first does not make a later struct value a pointer", async () => {
	await runDynSuiteC(
		"CaseGenPtrFirstThenStruct",
		"p *main.S|&{4} false true\nv main.S|{5} true false\n",
	);
});

test("a struct value boxed first keeps its type before a pointer", async () => {
	await runDynSuiteC(
		"CaseGenStructFirstThenPtr",
		"v main.S|{5} true false\np *main.S|&{4} false true\n",
	);
});

test("alternating generic struct and pointer boxes keep their own types", async () => {
	await runDynSuiteC(
		"CaseGenStructAlternating",
		"a *main.S|&{1} false true\nb main.S|{2} true false\nc *main.S|&{3} false true\nd main.S|{4} true false\nmain.T|{6}\n*main.T|&{7}\n",
	);
});

test("non-generic struct and pointer boxes are unchanged", async () => {
	await runDynSuiteC(
		"CaseNonGenStructPtrBoxes",
		"p *main.S|&{4} false true\nv main.S|{5} true false\n",
	);
});

section("Empty interface kinds");

test("a defined empty interface (type MyAny any) takes any value", async () => {
	await runDynSuiteC("CaseDefEmptyIface", "2 s\n");
});

test("a defined empty interface and any convert to each other", async () => {
	await runDynSuiteC("CaseDefEmptyIfaceConv", "3 3\n");
});

test("a generic defined empty interface takes any value", async () => {
	await runDynSuiteC("CaseGenDefEmptyIface", "2\n");
});

test("a JS-dynamic operand with a defined empty interface rejects the operator on js", () => {
	const { errors } = compile(
		`package main

type MyAny any

func main() {
	var v MyAny = 2
	_ = JSON.x + v
}
`,
		{ target: "js" },
	);
	assertErrorContains(errors, "operator + not defined on v");
});

test("a JS-dynamic value indexes a slice on js", () => {
	const { errors } = compile(
		`package main

func main() {
	xs := []int{1, 2}
	_ = xs[JSON.i]
}
`,
		{ target: "js" },
	);
	assertEqual(errors.length, 0);
});

section("Dynamic type keys");

const runDynSuiteD1 = lazyAllTargetsSuite(`package main

import "fmt"

type GS[T any] []T
type GF[T any] func(T)

func CaseGenDefSliceArgs() {
	var gs GS[int]
	var ags any = gs
	_, ok := ags.(GS[string])
	_, ok2 := ags.(GS[int])
	println(ok, ok2)
}

func makeAnonS[T any]() any {
	var g GF[struct{ a T }]
	return g
}

func checkAnonS[T any](v any) bool {
	_, ok := v.(GF[struct{ a T }])
	return ok
}

func CaseAnonStructArgsSubst() {
	v := makeAnonS[int]()
	_, okC := v.(GF[struct{ a int }])
	_, okW := v.(GF[struct{ a string }])
	println(okC, okW, checkAnonS[int](v), checkAnonS[string](v))
}

func boxGF[T any](f GF[T]) any { return f }
func assertGFT[T any](v any) bool {
	_, ok := v.(GF[T])
	return ok
}

func CaseAnonIfaceArgsGenFunc() {
	var g1 GF[interface{ Foo() int }]
	b1 := boxGF(g1)
	_, ok1 := b1.(GF[interface{ Foo() int }])
	_, ok2 := b1.(GF[interface{ Bar() string }])
	println(ok1, assertGFT[interface{ Foo() int }](b1), ok2, assertGFT[interface{ Bar() string }](b1))
}

type Box struct{ N int }

func boxSlicePtrAny[T any](x T) any {
	var ps *[]T
	return any(ps)
}

func assertSlicePtr[T any](a any) bool {
	_, ok := a.(*[]T)
	return ok
}

func CasePtrToGenSliceAssert() {
	println(assertSlicePtr[Box](boxSlicePtrAny(Box{1})), assertSlicePtr[int](boxSlicePtrAny(Box{1})))
}

func CaseUnnamedIfaceElemsDistinct() {
	var x any = []interface{ Foo() }{}
	_, ok1 := x.([]interface{ Bar() })
	_, ok2 := x.([]interface{ Foo() })
	var y any = GS[interface{ Foo() }]{}
	_, ok3 := y.(GS[interface{ Bar() }])
	_, ok4 := y.(GS[interface{ Foo() }])
	println(ok1, ok2, ok3, ok4)
}

type FuncG[T any] struct{ F func(T) }

func checkFuncG[T any](x any) bool {
	_, ok := x.(FuncG[func(T)])
	return ok
}

func CaseFuncTypeArgSubst() {
	var x any = FuncG[func(int)]{}
	println(checkFuncG[int](x), checkFuncG[string](x))
}

type IntM[T any] int
type IP *int

func CaseSameTypeComplexIntMIP() {
	var c complex64 = 1 + 2i
	x := 3
	println(any(c) == any(c), any(IntM[int](7)) == any(IntM[int](7)), any(IP(&x)) == any(IP(&x)))
}

func c64Kind(x any) string {
	switch x.(type) {
	case complex64:
		return "c64"
	case complex128:
		return "c128"
	}
	return "other"
}

func CaseBoxedComplex64CmpSwitch() {
	var a complex64 = 1 + 2i
	var b any = complex128(1 + 2i)
	fmt.Println(a == b, b == a, any(a) == any(a), any(a) != b)
	fmt.Printf("%T %T\\n", any(a), b)
	fmt.Println(c64Kind(a), c64Kind(b))
	_, ok1 := any(a).(complex128)
	_, ok2 := b.(complex64)
	_, ok3 := any(a).(complex64)
	fmt.Println(ok1, ok2, ok3)
	c := a
	var d any = complex128(c)
	var e any = c
	fmt.Println(c64Kind(d), c64Kind(e), d == e)
}

func CaseComplex64AssertedNoTag() {
	var a complex64 = 1 + 2i
	x := any(a)
	v := x.(complex64)
	var d any = complex128(v)
	var e any = v
	_, ok := d.(complex128)
	_, ok2 := d.(complex64)
	_, ok3 := e.(complex64)
	fmt.Println(ok, ok2, ok3, d == e, x == e)
	switch w := x.(type) {
	case complex64:
		var f any = complex128(w)
		_, k := f.(complex128)
		fmt.Println(k)
	}
	var g any = a
	fmt.Printf("%T %v %T %v\\n", g, g, d, d)
	h := []any{a, complex128(a)}
	fmt.Println(h...)
	fmt.Printf("%T %T\\n", h[0], h[1])
}

func main() {}
`);

const runDynSuiteD2 = lazyAllTargetsSuite(`package main

import "fmt"

type Box struct{ N int }
type IntM[T any] int
type FloatM[T any] float64

func intMKind(x any) string {
	switch x.(type) {
	case IntM[int]:
		return "IntM[int]"
	case IntM[string]:
		return "IntM[string]"
	case FloatM[int]:
		return "FloatM[int]"
	case int:
		return "int"
	}
	return "other"
}

func boxIntM[T any](v T) any { return IntM[T](7) }

func CaseGenNamedNonStructTypeArgs() {
	var a any = IntM[int](7)
	var b any = IntM[string](7)
	fmt.Println(intMKind(a), intMKind(b), intMKind(FloatM[int](1)), intMKind(7))
	fmt.Printf("%T %T %v\\n", a, b, a)
	_, ok1 := a.(IntM[string])
	_, ok2 := a.(IntM[int])
	_, ok3 := a.(int)
	v, ok4 := b.(IntM[string])
	fmt.Println(ok1, ok2, ok3, ok4, v+1)
	fmt.Println(intMKind(boxIntM(1)), intMKind(boxIntM("s")))
	fmt.Println(a == any(IntM[int](7)), a == any(7))
}

type Wrap[T any] struct{ V T }

func (w *Wrap[T]) Name() string {
	if w == nil {
		return "nil wrap"
	}
	return "wrap"
}

type Namer interface{ Name() string }
type MyErr[T any] struct{ V T }

func (e *MyErr[T]) Error() string {
	if e == nil {
		return "nil err"
	}
	return "err"
}

func findMyErr[T any]() error {
	var e *MyErr[T]
	return e
}

func nilWrapOf[T any]() any { return (*Wrap[T])(nil) }

func wrapKind(x any) string {
	switch x.(type) {
	case *Wrap[int]:
		return "*Wrap[int]"
	case *Wrap[string]:
		return "*Wrap[string]"
	}
	return "other"
}

func CaseNilPtrsGenStructInst() {
	w1 := (*Wrap[int])(nil)
	w2 := (*Wrap[string])(nil)
	fmt.Println(wrapKind(w1), wrapKind(w2), any(w1) == any(w2), any(w1) == any(w1), any(w1) == nil)
	_, ok3 := any(w1).(*Wrap[string])
	_, ok4 := any(w1).(*Wrap[int])
	fmt.Printf("%T %T\\n", w1, w2)
	fmt.Println(ok3, ok4)
	live := &Wrap[int]{1}
	fmt.Println(wrapKind(live), any(live) == any(w1), any(live) == any(live))
}

type IntPtr *int

func ptrKind(x any) string {
	switch x.(type) {
	case IntPtr:
		return "IntPtr"
	case *int:
		return "*int"
	}
	return "other"
}

func CaseDefPtrTypedNilNotPtrT() {
	n := 5
	var np IntPtr = &n
	var nilp IntPtr
	fmt.Println(any(nilp) == nil, any(np) == nil, any(np) == any(np), any(nilp) == any(nilp))
	fmt.Println(ptrKind(np), ptrKind(nilp), ptrKind(&n), ptrKind((*int)(nil)))
	_, okp := any(nilp).(*int)
	_, okq := any(nilp).(IntPtr)
	_, okr := any(np).(IntPtr)
	_, oks := any(&n).(IntPtr)
	fmt.Println(okp, okq, okr, oks)
	fmt.Printf("%T %T\\n", np, nilp)
	fmt.Println(any(np) == any(&n), any(nilp) == any((*int)(nil)))
}

func setAssertVal[V any](p *V, x any) bool {
	var ok bool
	*p, ok = x.(V)
	return ok
}

func CaseGenArrAssertDyn() {
	var a [2]int
	fmt.Println(setAssertVal(&a, "nope"), setAssertVal(&a, 123), setAssertVal(&a, [3]int{1, 2, 3}))
	fmt.Println(setAssertVal(&a, [2]int{4, 5}), a)
	var b [2]string
	fmt.Println(setAssertVal(&b, [2]int{4, 5}), setAssertVal(&b, [2]string{"x", "y"}), b)
}

func cReImKind(a any) string {
	switch a.(type) {
	case complex128:
		return "c128"
	case complex64:
		return "c64"
	case struct{ re, im float64 }:
		return "reim"
	default:
		return "other"
	}
}

func CaseSwitchComplexVsReIm() {
	var c128 complex128
	var c64 complex64
	var ri struct{ re, im float64 }
	println(cReImKind(c128), cReImKind(c64), cReImKind(ri), cReImKind(struct{ x, y float64 }{}))
	_, ok := any(ri).(complex128)
	_, ok2 := any(c128).(struct{ re, im float64 })
	println(ok, ok2)
}

type GAlias[T any] = struct{ X T }

func CaseGenAliasAnonStructAssert() {
	orig := any(GAlias[int]{X: 10})
	v, ok := orig.(GAlias[int])
	w, ok2 := orig.(GAlias[string])
	fmt.Println(v, ok, w, ok2)
}

func assertPtrT[T any](x any) bool {
	_, ok := x.(*T)
	return ok
}

func CaseAssertPtrTypeParam() {
	println(assertPtrT[Box](any(&Box{1})), assertPtrT[Box](any(Box{1})), assertPtrT[int](any(new(int))), assertPtrT[int](any(new(string))), assertPtrT[Box](any(new(int))))
}

func asDyn[V any](x any) bool {
	_, ok := x.(V)
	return ok
}

type PS = *[]int
type PA = *[2]int
type Vec [2]int
type SSlice []int
type MapM map[string]int

func CaseGenAssertsAllKinds() {
	println(asDyn[[]int]([]int{1}), asDyn[[]int]("s"), asDyn[[]int]([]string{"a"}), asDyn[[]int](5), asDyn[[]int](nil))
	println(asDyn[map[string]int](map[string]int{}), asDyn[map[string]int](map[string]string{}), asDyn[map[string]int](3), asDyn[map[string]int]([]int{}))
	println(asDyn[[2]int]([2]int{1, 2}), asDyn[[2]int]([3]int{}), asDyn[[2]int]([2]string{}), asDyn[[2]int]("s"))
	println(asDyn[Vec](Vec{}), asDyn[Vec]([2]int{}), asDyn[SSlice](SSlice{}), asDyn[SSlice]([]int{}), asDyn[MapM](MapM{}), asDyn[MapM](map[string]int{}))
	println(asDyn[func()](func() {}), asDyn[func()](3), asDyn[func(int)](func() {}))
	println(asDyn[struct{ X int }](struct{ X int }{}), asDyn[struct{ X int }](struct{ Y int }{}), asDyn[struct{ X int }](3))
	ps := &[]int{}
	pa := &[2]int{}
	pb := &[3]int{}
	println(asDyn[*int](new(int)), asDyn[*string](new(int)), asDyn[PS](ps), asDyn[PS](new(int)), asDyn[PA](pa), asDyn[PA](pb))
}

func main() {}
`);

const runDynSuiteD3 = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
)

type GS[T any] []T
type GM[T any] map[string]T
type GA[T any] [2]T
type IntM[T any] int
type IntPtr *int

func asDyn[V any](x any) bool {
	_, ok := x.(V)
	return ok
}

type Wrap[T any] struct{ V T }

func (w *Wrap[T]) Name() string {
	if w == nil {
		return "nil wrap"
	}
	return "wrap"
}

type Namer interface{ Name() string }
type MyErr[T any] struct{ V T }

func (e *MyErr[T]) Error() string {
	if e == nil {
		return "nil err"
	}
	return "err"
}

func findMyErr[T any]() error {
	var e *MyErr[T]
	return e
}

func nilWrapOf[T any]() any { return (*Wrap[T])(nil) }

func assertPtrT[T any](x any) bool {
	_, ok := x.(*T)
	return ok
}

type StrM[T any] string
type Cnt[T any] int

func (c Cnt[T]) Double() Cnt[T] { return c * 2 }

type NumI interface{ ~int | ~string }

func showNum[T NumI](v T) any { return v }
func genAny[T any](v T) any   { return v }

func CaseGenDefBasicPtrFmtJsonSort() {
	var a any = IntM[int](7)
	var s any = StrM[int]("hi")
	fmt.Println(a, s)
	fmt.Printf("%v %d %T|%v %s %q\\n", a, a, a, s, s, s)
	fmt.Println(fmt.Sprint(a), fmt.Sprintf("%5d|%-5v|", a, a))
	bs, err := json.Marshal([]any{a, s})
	fmt.Println(string(bs), err)
	var xs []any = []any{IntM[int](3), IntM[int](1)}
	sort.Slice(xs, func(i, j int) bool { return int(xs[i].(IntM[int])) < int(xs[j].(IntM[int])) })
	fmt.Println(xs)
	fmt.Println(showNum(IntM[int](5)), showNum(StrM[int]("x")), genAny(IntM[int](5)))
	switch v := genAny(IntM[int](5)).(type) {
	case IntM[int]:
		fmt.Println("IntM[int]", v+1)
	}
	var c any = Cnt[int](4)
	fmt.Println(c.(Cnt[int]).Double(), c)
	n := 3
	var np IntPtr = &n
	var x any = np
	fmt.Println(x.(IntPtr) == np, *x.(IntPtr))
	p2 := x.(IntPtr)
	*p2 = 9
	fmt.Println(n, strings.Contains(fmt.Sprintf("%T", x), "IntPtr"))
	var arr []any = []any{np, &n}
	fmt.Println(len(arr))
}

type BoxW struct{ V any }

func idVal[T any](v T) T { return v }

func CaseBoxedC64Flow() {
	var c complex64 = 1 + 2i
	w := BoxW{c}
	fmt.Printf("%v %T %.1f\\n", w, w.V, w.V)
	switch w.V {
	case complex64(1 + 2i):
		fmt.Println("case c64")
	case complex128(1 + 2i):
		fmt.Println("case c128")
	}
	fmt.Println(genAny(c) == any(c), genAny(complex128(c)) == any(c), genAny(c) == genAny(complex128(c)))
	var g any = idVal(c)
	_, ok := g.(complex64)
	fmt.Println(ok)
	got := any(c)
	_, ok = got.(complex64)
	fmt.Println(ok, got == any(c))
	fn := func(vs ...any) int { return len(vs) }
	fmt.Println(fn(c, c), fn([]any{c}...))
	arr := [2]any{c, complex128(c)}
	fmt.Println(arr[0] == arr[1], arr[0] == any(c), arr == [2]any{c, complex128(c)})
	var e any = c
	e2 := e
	fmt.Println(e2 == e, e2.(complex64) == c)
}

func CaseNilPtrGenMethodsErrorsEq() {
	var n Namer = (*Wrap[int])(nil)
	var m Namer = (*Wrap[string])(nil)
	fmt.Println(n.Name(), m.Name(), n == m, n == Namer((*Wrap[int])(nil)), n != nil)
	err := findMyErr[int]()
	fmt.Println(err == nil, err.Error())
	var target *MyErr[int]
	fmt.Println(errors.As(err, &target), target == nil)
	var t2 *MyErr[string]
	fmt.Println(errors.As(err, &t2))
	a, b := nilWrapOf[int](), nilWrapOf[string]()
	fmt.Println(a == b, a == nilWrapOf[int](), a == (any)((*Wrap[int])(nil)))
	_, ok := a.(*Wrap[int])
	_, ok2 := a.(*Wrap[string])
	_, ok3 := b.(*Wrap[string])
	fmt.Println(ok, ok2, ok3)
	fmt.Printf("%v %T %v\\n", a, a, n)
	var np *Wrap[int]
	fmt.Println(np == nil, any(np) == nil, any(np) == any((*Wrap[int])(nil)))
	var live Namer = &Wrap[int]{1}
	_, isW := live.(*Wrap[int])
	fmt.Println(live.Name(), isW)
}

type CompG[T any] struct{ V T }
type CompH[K comparable, V any] struct{ M map[K]V }

func isComp[T any](x any) []bool {
	_, a := x.(CompG[[]T])
	_, b := x.(CompG[map[string]T])
	_, c := x.(CompG[*T])
	_, d := x.(CompG[struct{ a T }])
	_, e := x.(CompG[func(T) T])
	_, f := x.(CompG[[2]T])
	_, g := x.(*CompG[[]T])
	_, h := x.(CompG[T])
	_, i := x.(CompG[interface{ M() T }])
	return []bool{a, b, c, d, e, f, g, h, i}
}

func CaseGenCompTypeArgs() {
	xs := []any{
		CompG[[]int]{}, CompG[map[string]int]{}, CompG[*int]{}, CompG[struct{ a int }]{},
		CompG[func(int) int]{}, CompG[[2]int]{}, &CompG[[]int]{}, CompG[int]{}, CompG[interface{ M() int }]{},
		CompG[[]string]{}, CompG[map[string]string]{}, CompG[struct{ a string }]{},
	}
	for _, x := range xs {
		fmt.Println(isComp[int](x), isComp[string](x))
	}
	var h any = CompH[string, []int]{}
	_, ok := h.(CompH[string, []int])
	_, ok2 := h.(CompH[string, []string])
	fmt.Println(ok, ok2)
}

type Pair[K comparable, V any] struct {
	K K
	V V
}

func nilPtrOf[T any]() any { var p *T; return p }
func mkWrap[T any]() any   { return &Wrap[T]{} }

func CaseAssertPtrToTypeParamGenT() {
	println(assertPtrT[Wrap[int]](any(&Wrap[string]{"a"})), assertPtrT[Wrap[string]](nilPtrOf[Wrap[int]]()), assertPtrT[IntM[int]](any(new(IntM[string]))), assertPtrT[IntM[string]](nilPtrOf[IntM[int]]()))
	println(assertPtrT[Wrap[int]](any(&Wrap[int]{1})), assertPtrT[Wrap[int]](nilPtrOf[Wrap[int]]()), assertPtrT[IntM[int]](any(new(IntM[int]))), assertPtrT[IntM[string]](nilPtrOf[IntM[string]]()))
	println(assertPtrT[Pair[int, string]](any(&Pair[int, string]{})), assertPtrT[Pair[int, string]](any(&Pair[int, int]{})), assertPtrT[Wrap[int]](mkWrap[int]()), assertPtrT[Wrap[int]](mkWrap[string]()))
}

func bsGen[T any](v T) any  { return GS[T]{v} }
func bmGen[T any](v T) any  { return GM[T]{"k": v} }
func baGen[T any](v T) any  { return GA[T]{v} }
func bstGen[T any](v T) any { return struct{ a T }{v} }

func CaseGenDefCompositesKeepType() {
	_, a := bsGen(1).(GS[int])
	_, b := bmGen(1).(GM[int])
	_, c := baGen(1).(GA[int])
	_, d := bstGen(1).(struct{ a int })
	_, a2 := bsGen(1).(GS[string])
	_, b2 := bmGen(1).(GM[string])
	_, c2 := baGen(1).(GA[string])
	_, d2 := bstGen(1).(struct{ a string })
	fmt.Println(a, b, c, d, a2, b2, c2, d2)
	fmt.Printf("%T %T %T %T %v\\n", bsGen(1), bmGen(1), baGen(1), bstGen(1), baGen(2))
	fmt.Println(asDyn[GS[int]](GS[int]{}), asDyn[GS[int]](GS[string]{}), asDyn[GS[int]](bsGen(1)), asDyn[GS[int]](bsGen("s")), asDyn[GA[int]](GA[int]{}), asDyn[GA[int]](GA[string]{}))
}

type PtrS struct{ X int }
type SP *PtrS
type PtrW struct {
	P SP
	Q *PtrS
}
type PtrV struct {
	P IntPtr
	Q *int
}

func samePtrFields(s string) bool {
	f := strings.Fields(strings.Trim(s, "{}"))
	return f[0] == f[1]
}

func CaseDefPtrPrintsAddress() {
	s := &PtrS{1}
	n := 3
	fmt.Println(samePtrFields(fmt.Sprintf("%v", PtrW{s, s})), samePtrFields(fmt.Sprintf("%v", PtrV{&n, &n})))
	fmt.Println(fmt.Sprintf("%p", SP(s)) == fmt.Sprintf("%p", s), fmt.Sprintf("%v", IntPtr(&n)) == fmt.Sprintf("%v", &n))
}

func main() {}
`);

test("generic defined slice type arguments are part of its dynamic type (F110)", async () => {
	await runDynSuiteD1("CaseGenDefSliceArgs", "false true\n");
});

test("anonymous struct type arguments are substituted in generic assertions (F116)", async () => {
	await runDynSuiteD1("CaseAnonStructArgsSubst", "true false true false\n");
});

test("anonymous interface type arguments tell generic func instances apart (F117)", async () => {
	await runDynSuiteD1("CaseAnonIfaceArgsGenFunc", "true true false false\n");
});

test("a pointer to a generic slice asserts with its substituted element type (F136)", async () => {
	await runDynSuiteD1("CasePtrToGenSliceAssert", "true false\n");
});

test("unnamed interface element types with different method sets are different types (S-dyn6)", async () => {
	await runDynSuiteD1(
		"CaseUnnamedIfaceElemsDistinct",
		"false true false true\n",
	);
});

test("a func type argument mentioning a type parameter is substituted (S-dyn7)", async () => {
	await runDynSuiteD1("CaseFuncTypeArgSubst", "true false\n");
});

test("same-type comparisons of boxed complex64, generic named and named pointer values stay equal (C-eq)", async () => {
	await runDynSuiteD1("CaseSameTypeComplexIntMIP", "true true true\n");
});

test("a boxed complex64 keeps its type in comparisons, assertions and switches (F48)", async () => {
	await runDynSuiteD1(
		"CaseBoxedComplex64CmpSwitch",
		"false false true true\ncomplex64 complex128\nc64 c128\nfalse false true\nc128 c64 false\n",
	);
});

test("a complex64 asserted out of an any leaves its box tag behind (F48)", async () => {
	await runDynSuiteD1(
		"CaseComplex64AssertedNoTag",
		"true false true false true\ntrue\ncomplex64 (1+2i) complex128 (1+2i)\n(1+2i) (1+2i)\ncomplex64 complex128\n",
	);
});

test("generic named non-struct types box with their type arguments (F133)", async () => {
	await runDynSuiteD2(
		"CaseGenNamedNonStructTypeArgs",
		"IntM[int] IntM[string] FloatM[int] int\nmain.IntM[int] main.IntM[string] 7\nfalse true false true 8\nIntM[int] IntM[string]\ntrue false\n",
	);
});

test("nil pointers to different generic struct instantiations differ (F134)", async () => {
	await runDynSuiteD2(
		"CaseNilPtrsGenStructInst",
		"*Wrap[int] *Wrap[string] false true false\n*main.Wrap[int] *main.Wrap[string]\nfalse true\n*Wrap[int] false true\n",
	);
});

test("a defined pointer type, typed nil included, is not nil and not *T (F135)", async () => {
	await runDynSuiteD2(
		"CaseDefPtrTypedNilNotPtrT",
		"false false true true\nIntPtr IntPtr *int *int\nfalse true true false\nmain.IntPtr main.IntPtr\nfalse false\n",
	);
});

test("a generic array assertion checks the dynamic type (F106)", async () => {
	await runDynSuiteD2(
		"CaseGenArrAssertDyn",
		"false false false\ntrue [4 5]\nfalse true [x y]\n",
	);
});

test("a type switch tells complex128, complex64 and an re/im struct apart (F108)", async () => {
	await runDynSuiteD2(
		"CaseSwitchComplexVsReIm",
		"c128 c64 reim other\nfalse false\n",
	);
});

test("a generic alias of an anonymous struct asserts and zeroes as that struct (F131)", async () => {
	await runDynSuiteD2("CaseGenAliasAnonStructAssert", "{10} true {} false\n");
});

test("an assertion to a pointer to a type parameter checks the instantiated pointer (F132)", async () => {
	await runDynSuiteD2(
		"CaseAssertPtrTypeParam",
		"true false true false false\n",
	);
});

test("generic assertions to slice, map, array, func, struct and pointer types check the dynamic type", async () => {
	await runDynSuiteD2(
		"CaseGenAssertsAllKinds",
		"true false false false false\ntrue false false false\ntrue false false false\ntrue false true false true false\ntrue false false\ntrue false false\ntrue false true false true false\n",
	);
});

test("generic defined basic types and defined pointers keep working in fmt, JSON, sorting, generics and methods once boxed", async () => {
	await runDynSuiteD3(
		"CaseGenDefBasicPtrFmtJsonSort",
		'7 hi\n7 7 main.IntM[int]|hi hi "hi"\n7     7|7    |\n[7,"hi"] <nil>\n[1 3]\n5 x 5\nIntM[int] 6\n8 4\ntrue 3\n9 true\n2\n',
	);
});

test("boxed complex64 values flow through fields, switches, generics and variadics", async () => {
	await runDynSuiteD3(
		"CaseBoxedC64Flow",
		"{(1+2i)} complex64 (1.0+2.0i)\ncase c64\ntrue false false\ntrue\ntrue true\n2 1\nfalse true true\ntrue true\n",
	);
});

test("nil pointers to generic structs keep their methods, errors.As targets and equality", async () => {
	await runDynSuiteD3(
		"CaseNilPtrGenMethodsErrorsEq",
		"nil wrap nil wrap false true true\nfalse nil err\ntrue true\nfalse\nfalse true true\ntrue false true\n<nil> *main.Wrap[int] <nil>\ntrue false true\nwrap true\n",
	);
});

test("generic struct instances are told apart by composite type arguments that mention type parameters", async () => {
	await runDynSuiteD3(
		"CaseGenCompTypeArgs",
		"[true false false false false false false false false] [false false false false false false false false false]\n[false true false false false false false false false] [false false false false false false false false false]\n[false false true false false false false false false] [false false false false false false false false false]\n[false false false true false false false false false] [false false false false false false false false false]\n[false false false false true false false false false] [false false false false false false false false false]\n[false false false false false true false false false] [false false false false false false false false false]\n[false false false false false false true false false] [false false false false false false false false false]\n[false false false false false false false true false] [false false false false false false false false false]\n[false false false false false false false false true] [false false false false false false false false false]\n[false false false false false false false false false] [true false false false false false false false false]\n[false false false false false false false false false] [false true false false false false false false false]\n[false false false false false false false false false] [false false false true false false false false false]\ntrue false\n",
	);
});

test("type switches on composite types of a type parameter match the instantiated type", async () => {
	await runDynJsSuite1(
		"CaseSwitchCompTypeParam",
		"0 []T other other other other other other other other other\n1 other []T other other other other other other other other\n2 other other []T other other other other other other other\n3 other other other []T other other other other other other\n4 other other other other []T other other other other other\n5 other other other other other []T other other other other\n6 other other other other other other []T other other other\n7 other other other other other other other []T other other\n8 map[string]T other other other other other other other other other\n9 other other map[string]T other other other other other other other\n10 other other other other map[string]T other other other other other\n11 other other other other other other other other map[string]T other\n12 *T other other other other other other other other other\n13 other *T other other other other other other other other\n14 other other *T other other other other other other other\n15 other other other *T other other other other other other\n16 other other other other *T other other other other other\n17 other other other other other *T other other other other\n18 other other other other other other other *T other other\n19 [2]T other other other other other other other other other\n20 other other [2]T other other other other other other other\n21 other other other other [2]T other other other other other\n22 other other other other other other other other other [2]T\n23 func(T)T other other other other other other other other other\n24 other other func(T)T other other other other other other other\n25 other other other other func(T)T other other other other other\n26 struct{a T} other other other other other other other other other\n27 other other struct{a T} other other other other other other other\n28 other other other other struct{a T} other other other other other\n29 other other other other other other other struct{a T} other other\n",
	);
});

test("an assertion to *T for a type parameter checks the type arguments of a generic T", async () => {
	await runDynSuiteD3(
		"CaseAssertPtrToTypeParamGenT",
		"false false false false\ntrue true true true\ntrue false true false\n",
	);
});

test("generic defined slices, maps, arrays and anonymous structs boxed in generic code keep their type", async () => {
	await runDynSuiteD3(
		"CaseGenDefCompositesKeepType",
		"true true true true false false false false\nmain.GS[int] main.GM[int] main.GA[int] struct { a int } [2 0]\ntrue false true false true false\n",
	);
});

test("a defined pointer type over a struct pointer keeps its type in an any", async () => {
	await runDynJsSuite1(
		"CaseDefPtrStructPtr",
		"true false false\nmain.GPtr[main.S]\nfalse false false true false true\nSP SP *S GPtr[S]\n5 &{5}\ntrue true\n",
	);
});

test("struct field names and tags spelled like byte, rune or any are not type names", async () => {
	await runDynJsSuite1(
		"CaseFieldNamesTagsByteRuneAny",
		"false true false\ntrue false true true\n",
	);
});

test("a defined pointer type prints the address of the pointer it holds", async () => {
	await runDynSuiteD3("CaseDefPtrPrintsAddress", "true true\ntrue true\n");
});

test("an assertion to a type argument checks pointers, anonymous structs and defined composites like a direct assertion", async () => {
	await runDynJsSuite1(
		"CaseAssertTypeArgComposite",
		"false true true false false true false true\ntrue false\nfalse false true false\nfalse false false false false false false false\ntrue true true true true true true true\ntrue false true false\ntrue false true false true false true false\ntrue false true false true false\ntrue false\ntrue false true false true false true false\n",
	);
});

section("Interface equality by type key");

const runDynSuiteE = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"math"
)

func CaseNaNComplexNotEqual() {
	c := complex(math.NaN(), 0)
	na := any(c)
	nan := any(complex(math.NaN(), 1))
	one := any(complex(1, 2))
	fmt.Println(na == na, na == nan, nan == na, na != na, one == one, one != one)
}

type EqC struct{ re, im float64 }
type SA struct{ X any }

func eqCmp[T comparable](a, b T) bool { return a == b }

func CasePtrToReImStructEq() {
	p := &struct{ re, im float64 }{math.NaN(), 0}
	p32 := &struct{ re, im float32 }{float32(math.NaN()), 0}
	pc := &EqC{math.NaN(), 0}
	fmt.Println(any(p) == any(p), any(p) != any(p), any(p32) == any(p32), any(pc) == any(pc))
	fmt.Println(eqCmp[any](p, p), eqCmp(p, p), any(SA{p}) == any(SA{p}), any([1]any{p}) == any([1]any{p}))
	var i any = p
	switch i {
	case p:
		fmt.Println("matched")
	default:
		fmt.Println("no match")
	}
	c := any(complex(math.NaN(), 0))
	fmt.Println(c == c, any(complex(1, 2)) == any(complex(1, 2)))
}

type EqS struct{ A [1]*struct{ re, im float64 } }
type EqSP struct{ P *struct{ re, im float64 } }

func addrPtr[T any](v T) *T { return &v }

func CasePtrToAnonStructEqInArrStructTP() {
	p := &struct{ re, im float64 }{math.NaN(), 0}
	a := [1]*struct{ re, im float64 }{p}
	var ia any = a
	fmt.Println(a == a, a != a, ia == ia, any(a) == any(a), eqCmp(a, a))
	s := EqS{A: a}
	var is any = s
	fmt.Println(s == s, is == is, eqCmp(s, s))
	aa := [1][1]*struct{ re, im float64 }{{p}}
	as := [1]EqSP{{P: p}}
	fmt.Println(aa == aa, any(aa) == any(aa), as == as, any(as) == any(as))
	p32 := &struct{ re, im float32 }{float32(math.NaN()), 0}
	pa := &struct{ re, im any }{math.NaN(), 0}
	pm := &struct {
		re   float64
		name string
	}{math.NaN(), "n"}
	am := [1]*struct {
		re   float64
		name string
	}{pm}
	fmt.Println([1]*struct{ re, im float32 }{p32} == [1]*struct{ re, im float32 }{p32}, any([1]*struct{ re, im any }{pa}) == any([1]*struct{ re, im any }{pa}), eqCmp(am, am))
	switch a {
	case a:
		fmt.Println("matched")
	}
	m := map[string]any{"a": a}
	fmt.Println(m["a"] == m["a"])
	q := new(struct{ re, im float64 })
	q.re = math.NaN()
	v := struct{ re, im float64 }{math.NaN(), 0}
	ps := []*struct{ re, im float64 }{{math.NaN(), 0}}
	g := addrPtr(struct{ re, im float64 }{math.NaN(), 0})
	fmt.Println([1]*struct{ re, im float64 }{q} == [1]*struct{ re, im float64 }{q}, [1]*struct{ re, im float64 }{&v} == [1]*struct{ re, im float64 }{&v}, [1]*struct{ re, im float64 }{ps[0]} == [1]*struct{ re, im float64 }{ps[0]}, [1]*struct{ re, im float64 }{g} == [1]*struct{ re, im float64 }{g})
}

type DefT struct{ X float64 }
type DefP *struct{ re, im float64 }
type DefPX *struct{ x float64 }
type DefPT *DefT
type DefPA *[2]float64
type DefPC *complex128
type DefM int

func (m *DefM) F() {}

func CaseDefPtrByAddress() {
	var p DefP = &struct{ re, im float64 }{math.NaN(), 0}
	var ip any = p
	a := [1]DefP{p}
	var ia any = a
	fmt.Println(p == p, ip == ip, ip != ip, a == a, ia == ia)
	var x DefPX = &struct{ x float64 }{math.NaN()}
	var t DefPT = &DefT{math.NaN()}
	var pa DefPA = &[2]float64{math.NaN(), 0}
	c := complex(math.NaN(), 0)
	var pc DefPC = &c
	fmt.Println(any(x) == any(x), any([1]DefPT{t}) == any([1]DefPT{t}), any(pa) == any(pa), any([1]DefPA{pa}) == any([1]DefPA{pa}), any(pc) == any(pc), any(struct{ I any }{x}) == any(struct{ I any }{x}))
	var p1 DefP = &struct{ re, im float64 }{1, 2}
	var p2 DefP = &struct{ re, im float64 }{1, 2}
	var t1 DefPT = &DefT{1}
	var t2 DefPT = &DefT{1}
	m1, m2 := DefM(1), DefM(1)
	fmt.Println(any(p1) == any(p2), any(t1) == any(t2), any(&m1) == any(&m2), any(&m1) == any(&m1), eqCmp(any(p1), any(p2)))
}

type MyC complex128
type OtherC complex128

func CaseBoxedDefComplexEq() {
	println(any(MyC(1+2i)) == any(MyC(1+2i)), any(MyC(1+2i)) == any(MyC(2+2i)), any(MyC(1+2i)) == any(OtherC(1+2i)), any(MyC(1+2i)) == any(1+2i))
}

type NanS struct{ X float64 }
type NanZ struct{ X float64 }

func CaseNaNInsideBoxedStructArr() {
	s := any(NanS{math.NaN()})
	a := any([1]float64{math.NaN()})
	ok := any(NanS{1})
	fmt.Println(s == s, a == a, s != s, ok == ok, ok == any(NanS{1}), ok == any(NanZ{1}), any([1]float64{2}) == any([1]float64{2}))
}

type IntM[T any] int
type Wrap[T any] struct{ v T }
type IntPtr *int

func CaseGenNamedTypedNilPtrEq() {
	var np IntPtr
	println(any(IntM[int](7)) == any(IntM[string](7)), any(IntM[int](7)) != any(IntM[string](7)), any(IntM[int](7)) == any(IntM[int](7)))
	println(any((*Wrap[int])(nil)) == any((*Wrap[string])(nil)), any((*Wrap[int])(nil)) == any((*Wrap[int])(nil)))
	println(any(np) == nil, any(np) != nil, any(np) == any(IntPtr(nil)), any(np) == any((*int)(nil)))
}

type SAny struct{ X any }
type SN struct{ X float64 }
type MyCArr [1]complex128
type P struct{ x float64 }
type SP struct{ P *P }

func CaseNaNNestedValueVsPtrEq() {
	c := complex(math.NaN(), 0)
	ac := any([1]complex128{c})
	sa := any(SAny{c})
	aa := any([1]any{c})
	as := any([1]struct{ X float64 }{{math.NaN()}})
	mc := any(MyCArr{c})
	fmt.Println(ac == ac, sa == sa, aa == aa, as == as, mc == mc, ac != ac)
	sn := SN{math.NaN()}
	arr := [1]SN{sn}
	fmt.Println(sn == sn, sn != sn, arr == arr, eqCmp(sn, sn), eqCmp(arr, arr), eqCmp(SN{1}, SN{1}))
	switch sn {
	case sn:
		fmt.Println("matched")
	default:
		fmt.Println("no match")
	}
	p := &P{math.NaN()}
	sp := SP{p}
	fmt.Println(sp == sp, any(sp) == any(sp), [1]*P{p} == [1]*P{p}, any([1]*P{p}) == any([1]*P{p}))
}

func ptrSlice[T any](s []T) *T      { return &s[0] }
func ptrSliceParen[T any](s []T) *T { return &(s[0]) }

func CaseGenSlicePtrNaNEq() {
	s := []struct{ re, im float64 }{{math.NaN(), 0}}
	a := [1]*struct{ re, im float64 }{ptrSlice(s)}
	b := [1]*struct{ re, im float64 }{ptrSliceParen(s)}
	fmt.Println(a == a, any(a) == any(a), b == b, any(b) == any(b))
}

type MFlt float64
type PM *MFlt
type GA[T comparable] [1]T

func checkGenGA[T comparable](x T) {
	a := [1]T{x}
	var ia any = a
	ga := GA[T]{x}
	fmt.Println(ia == ia, any(ga) == any(ga))
}

func CaseGenArrDefPtrNaNIdent() {
	m := MFlt(math.NaN())
	checkGenGA[PM](PM(&m))
}

func checkGenStructPtr[T comparable](x T) bool {
	var i any = [1]struct{ X T }{{x}}
	return i == i
}

func CaseArrAnonStructUnmarkedPtrNaN() {
	f := math.NaN()
	arr := [2]float64{math.NaN(), 0}
	c := complex(math.NaN(), 0)
	m := MFlt(math.NaN())
	var i1 any = [1]struct{ X *float64 }{{&f}}
	var i2 any = [1]struct{ X *[2]float64 }{{&arr}}
	var i3 any = [1]struct{ X *complex128 }{{&c}}
	var i4 any = [1]struct{ X *MFlt }{{&m}}
	var i5 any = [1]struct{ X PM }{{PM(&m)}}
	var iVal any = [1]struct{ X struct{ value float64 } }{{struct{ value float64 }{math.NaN()}}}
	fmt.Println(i1 == i1, i2 == i2, i3 == i3, i4 == i4, i5 == i5, checkGenStructPtr(&f), checkGenStructPtr(PM(&m)), iVal == iVal)
}

func CaseMapKeyPrefixCollision() {
	m := map[any]int{1: 2, "\x01number:1": 7, "\x01nil": 9, "\x01\x01x": 11}
	println(len(m), m[1], m["\x01number:1"], m["\x01nil"], m["\x01\x01x"])
	found := 0
	for k, v := range m {
		if s, ok := k.(string); ok && s == "\x01number:1" {
			found = v
		}
	}
	println(found)
}

type BKey[T any] int

func (b *BKey[T]) Inc() { *b++ }

func CasePtrBoxedDefNonStructKey() {
	x := BKey[int](5)
	y := BKey[int](5)
	var a, b, c any = &x, &x, &y
	m := map[any]int{a: 1}
	println(m[b], m[c])
}

func main() {}
`);

test("NaN complex values in an any are never equal, even to themselves (F49)", async () => {
	await runDynSuiteE(
		"CaseNaNComplexNotEqual",
		"false false false true true false\n",
	);
});

test("a pointer to a {re, im} struct in an any equals itself, a NaN in it too", async () => {
	await runDynSuiteE(
		"CasePtrToReImStructEq",
		"true false true true\ntrue true true true\nmatched\nfalse true\n",
	);
});

test("a pointer to an anonymous struct compares by address inside arrays, structs and type parameters", async () => {
	await runDynSuiteE(
		"CasePtrToAnonStructEqInArrStructTP",
		"true false true true true\ntrue true true\ntrue true true true\ntrue true true\nmatched\ntrue\ntrue true true true\n",
	);
});

test("a defined pointer type compares by address, held in an any or an array too", async () => {
	await runDynSuiteE(
		"CaseDefPtrByAddress",
		"true true false true true\ntrue true true true true true\nfalse false false true false\n",
	);
});

test("a boxed defined complex type compares by value (F129)", async () => {
	await runDynSuiteE("CaseBoxedDefComplexEq", "true false false false\n");
});

test("NaN inside a boxed struct or array value is unequal to itself (S-eq1)", async () => {
	await runDynSuiteE(
		"CaseNaNInsideBoxedStructArr",
		"false false true true true false true\n",
	);
});

test("generic named, typed nil and named pointer boxes compare through == and != (F133, F134, F135)", async () => {
	await runDynSuiteE(
		"CaseGenNamedTypedNilPtrEq",
		"false true true\nfalse true\nfalse true true false\n",
	);
});

test("comparing uncomparable dynamic types in an any panics with Go's text (F114, S-eq2)", async () => {
	await runDynJsSuite2(
		"CaseUncomparablePanicText",
		"runtime error: comparing uncomparable type main.GF[int]\nruntime error: comparing uncomparable type main.GF[int]\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type map[int]int\nruntime error: comparing uncomparable type main.S\nfalse\n<nil>\nruntime error: comparing uncomparable type main.S\nfalse\n<nil>\n",
	);
});

test("hashing a defined func type in an any map panics (F111)", async () => {
	await runDynJsSuite2(
		"CaseHashFuncKeyPanics",
		"runtime error: hash of unhashable type main.F\nruntime error: hash of unhashable type main.GF[int]\n0\n",
	);
});

test("interface equality siblings: nested iface fields, generic values, pointers, type-parameter ==", async () => {
	await runDynJsSuite2(
		"CaseIfaceEqSiblings",
		"runtime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type []int\ntrue false false\n<nil>\nfalse true false\n<nil>\nruntime error: comparing uncomparable type main.GS[int]\nruntime error: comparing uncomparable type main.GM[int]\nfalse\n<nil>\ntrue false true\n<nil>\ntrue false true\n<nil>\nfalse\n<nil>\nfalse\n<nil>\nruntime error: comparing uncomparable type []int\ntrue\nnomatch\nfalse\n<nil>\n",
	);
});

test("NaN nested in a struct, array or interface value is unequal to itself, behind a pointer it is not (S-eq1)", async () => {
	await runDynSuiteE(
		"CaseNaNNestedValueVsPtrEq",
		"false false false false false true\nfalse true false false false true\nno match\ntrue true true true\n",
	);
});

test("anonymous struct types in an any differ by field types and tags", async () => {
	await runDynJsSuite2(
		"CaseAnonStructFieldsTags",
		"false false\nfalse true true\nfalse false\n",
	);
});

test("every uncomparable dynamic type panics in ==, a func held in an any or an interface field too (F114, S-eq2)", async () => {
	await runDynJsSuite2(
		"CaseEveryUncomparableInEq",
		"runtime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type main.F\nruntime error: comparing uncomparable type main.GF[int]\nruntime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type main.GB[int]\nruntime error: comparing uncomparable type main.G[[]int]\nruntime error: comparing uncomparable type main.G[main.US]\nruntime error: comparing uncomparable type main.G[[]int]\ntrue false\n<nil>\nruntime error: comparing uncomparable type main.GA[int]\nruntime error: comparing uncomparable type main.GA2[[]int]\ntrue\n<nil>\nruntime error: comparing uncomparable type main.MS\nruntime error: comparing uncomparable type main.MM\nruntime error: comparing uncomparable type main.MF\nruntime error: comparing uncomparable type [2][]int\nruntime error: comparing uncomparable type [2]func()\nruntime error: comparing uncomparable type [2]map[int]int\nruntime error: comparing uncomparable type [2]main.US\nruntime error: comparing uncomparable type struct { X []int }\nruntime error: comparing uncomparable type struct { F func() }\ntrue false false\n<nil>\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type []int\ntrue\n<nil>\nruntime error: comparing uncomparable type []int\n",
	);
});

test("every unhashable dynamic type panics as an any map key; a pointer to one is a key (F111)", async () => {
	await runDynJsSuite2(
		"CaseEveryUnhashableKey",
		"runtime error: hash of unhashable type main.F\nruntime error: hash of unhashable type main.GF[int]\nruntime error: hash of unhashable type func()\nruntime error: hash of unhashable type main.MS\nruntime error: hash of unhashable type main.GB[int]\nruntime error: hash of unhashable type main.G[[]int]\nruntime error: hash of unhashable type main.GA[int]\nruntime error: hash of unhashable type [2][]int\nruntime error: hash of unhashable type struct { X []int }\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type map[int]int\n5 1 2 5\n",
	);
});

test("NaN or an uncomparable value reached through a type parameter makes a struct or array unequal to itself, or panics", async () => {
	await runDynJsSuite2(
		"CaseTypeParamEqNanPanic",
		"false\ntrue\nfalse\nfalse\nfalse\ntrue\ntrue\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type map[int]int\n",
	);
});

test("a boxed defined type with methods or a struct nested at any depth inside an interface field compares by value", async () => {
	await runDynJsSuite2(
		"CaseNestedIfaceFieldEq",
		"false true false false\nfalse false false false false\nfalse false false\nno match\ntrue true true true\ntrue false true\n",
	);
});

test("a boxed defined array type with methods holding structs compares by value, also with itself", async () => {
	await runDynJsSuite2(
		"CaseBoxedDefinedArrStructEq",
		"false false false true\nfalse true true false true\ntrue false true false\ntrue true true false\n",
	);
});

test("an uncomparable value nested inside an interface map key panics at any depth", async () => {
	await runDynJsSuite2(
		"CaseNestedUnhashableKeyPanic",
		"runtime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type map[int]int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\n1 2\n1 2\n1 2\n1 2\n1 2\n",
	);
});

test("the panic of an uncomparable or unhashable type spells its Go type name", async () => {
	await runJsUncomparableSpellSuite();
});

test("the panic of an uncomparable type names types of another package by their package", async () => {
	await assertOutput(
		`package main

import (
	"fmt"
	"./util"
)

type T struct{ B int }

func mk[X any]() any { return struct{ F X }{} }

func try(a any) {
	defer func() { fmt.Println(recover()) }()
	fmt.Println(a == a)
}

func main() {
	try(util.MakeT())
	try(util.MakeU())
	try(any([]T{}))
	try(mk[util.L]())
	try(mk[[]util.U]())
}
`,
		"runtime error: comparing uncomparable type []util.T\nruntime error: comparing uncomparable type map[string]util.U\nruntime error: comparing uncomparable type []main.T\nruntime error: comparing uncomparable type struct { F util.L }\nruntime error: comparing uncomparable type struct { F []util.U }\n",
		{
			targets: ["js", "both"],
			files: {
				"util/util.go": `package util

type T struct{ A int }
type U struct{ C int }
type L []int

func MakeT() any { return []T{} }
func MakeU() any { return map[string]U{} }
`,
			},
		},
	);
});

test("a JavaScript function compared with a Go function in an interface gives one answer either way", () => {
	const r = compileDts(
		"declare function onEv(...a: any[]): void;\ndeclare var dyn: any;",
		`package main

import (
	"fmt"
	"js:./types.d.ts"
)

type SAny struct{ X any }

func try(f func() bool) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(r)
		}
	}()
	fmt.Println(f())
}

func main() {
	goFn := func(a ...any) {}
	try(func() bool { return any(onEv) == any(goFn) || any(goFn) == any(onEv) })
	try(func() bool { return any(onEv) != any(goFn) && any(goFn) != any(onEv) })
	try(func() bool { return SAny{onEv} == SAny{goFn} || SAny{goFn} == SAny{onEv} })
	try(func() bool { return any(onEv) == any(onEv) && SAny{onEv} == SAny{onEv} })
	dyn.f = onEv
	try(func() bool { return dyn.f == any(onEv) && any(goFn) != dyn.f })
	try(func() bool { return any(goFn) == any(goFn) })
}
`,
	);
	assertEqual((r.errors ?? []).map((e) => e.message).join(), "");
	assertEqual(
		runJs(r.js, { onEv() {}, dyn: {} }),
		[
			...Array(4).fill(
				"runtime error: comparing uncomparable type func(...interface {})",
			),
			"true",
			"runtime error: comparing uncomparable type func(...interface {})",
		].join("\n"),
	);
});

section("Bucket A regressions and map-key fixes");

test("generic &s[0] returns a marked struct pointer for NaN self-equality", async () => {
	await runDynSuiteE("CaseGenSlicePtrNaNEq", "true true true true\n");
});

test("generic array of defined pointer type keeps pointer identity with NaN in any", async () => {
	await runDynSuiteE("CaseGenArrDefPtrNaNIdent", "true true\n");
});

test("array of anonymous structs holding unmarked pointers to NaN is equal to itself in any", async () => {
	await runDynSuiteE(
		"CaseArrAnonStructUnmarkedPtrNaN",
		"true true true true true true true false\n",
	);
});

test("string starting with key-encoding prefix does not collide in map[any]", async () => {
	await runDynSuiteE("CaseMapKeyPrefixCollision", "4 2 7 9 11\n7\n");
});

test("pointer to boxed defined non-struct keys by target in map[any]", async () => {
	await runDynSuiteE("CasePtrBoxedDefNonStructKey", "1 0\n");
});

const runJsUncomparableSpellSuite = (() => {
	const fn = lazyJsTargetsSuite(`package main

import "fmt"

type MS []int
type MP map[string]int
type US struct{ A int }
type SInt int

func (SInt) M() {}

type GF[T any] func(T)

func makeStruct[T any]() any  { return struct{ X T }{} }
func makeStruct3[T any]() any { return struct{ X struct{ Y T } }{} }

func try(a any) {
	defer func() { fmt.Println(recover()) }()
	fmt.Println(a == a)
}

func hash(k any) {
	defer func() { fmt.Println(recover()) }()
	m := map[any]int{}
	m[k] = 1
}

func CaseSpell() {
	try(makeStruct[MS]())
	try(makeStruct3[[]int]())
	try(any(SInt.M))
	try(any([]US{}))
	try(any(map[US]MS{}))
	try(any(func(u US, s ...SInt) (MS, error) { return nil, nil }))
	try(makeStruct[MP]())
	try(makeStruct[func(US)]())
	try(makeStruct[[]map[string][]*US]())
	try(any(GF[US](nil)))
	try(any(struct {
		US
		X []int \`json:"x"\`
	}{}))
	hash(makeStruct3[[]int]())
	hash(any([]US{}))
}

func main() {}
`);
	return () =>
		fn(
			"CaseSpell",
			'runtime error: comparing uncomparable type struct { X main.MS }\nruntime error: comparing uncomparable type struct { X struct { Y []int } }\nruntime error: comparing uncomparable type func(main.SInt)\nruntime error: comparing uncomparable type []main.US\nruntime error: comparing uncomparable type map[main.US]main.MS\nruntime error: comparing uncomparable type func(main.US, ...main.SInt) (main.MS, error)\nruntime error: comparing uncomparable type struct { X main.MP }\nruntime error: comparing uncomparable type struct { X func(main.US) }\nruntime error: comparing uncomparable type struct { X []map[string][]*main.US }\nruntime error: comparing uncomparable type main.GF[main.US]\nruntime error: comparing uncomparable type struct { main.US; X []int "json:\\"x\\"" }\nruntime error: hash of unhashable type struct { X struct { Y []int } }\nruntime error: hash of unhashable type []main.US\n',
		);
})();
