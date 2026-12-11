// test/unit/types/dynamic-types.test.js
// Dynamic types of func, slice and map values boxed into `any`.

import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertJsTargetsOutput,
	assertOutput,
	assertProgramOutput,
	assertWasmProgramOutput,
	compile,
	compileDts,
	compileWasm,
	runJs,
	section,
	test,
} from "../helpers.js";

section("Dynamic func and slice types");

test("defined func type is not an unnamed func; nil defined slice keeps its type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type G func(s string) string
type S []int

func main() {
	_, ok := any(func(s string) string { return s }).(G)
	_, ok2 := any(S(nil)).(S)
	fmt.Println(ok, ok2)
}
`,
		"false true\n",
	);
});

test("converting a func to a defined type does not tag the shared func", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type G func(s string) string

func id(s string) string { return s }

func main() {
	var a any = G(id)
	var b any = id
	_, ok1 := a.(G)
	_, ok2 := b.(G)
	fmt.Println(ok1, ok2)
}
`,
		"true false\n",
	);
});

section("Dynamic types of maps built in generic code");

const SWITCH = `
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

test("a map literal built in a generic function keeps its instantiated type in an any", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func pair[K comparable, V any](k K, v V) any { return map[K]V{k: v} }
${SWITCH}
func main() {
	fmt.Println(kind(pair(1, 2)), kind(pair(1, []int{2})), kind(pair("s", 5)))
	_, ok := pair("s", 5).(map[string]int)
	_, bad := pair("s", 5).(map[int]int)
	fmt.Println(ok, bad)
}
`,
		"ii ia si\ntrue false\n",
	);
});

test("make(map[K]V) in a generic function keeps its instantiated type in an any", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func mk[K comparable, V any]() any { return make(map[K]V) }
${SWITCH}
func main() {
	fmt.Println(kind(mk[string, int]()), kind(mk[int, int]()), kind(mk[int, []int]()))
}
`,
		"si ii ia\n",
	);
});

section("Multi-value calls forwarded into interface results");

const FWD_PRELUDE = `type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }
`;

test("return f() boxes a forwarded struct into an any result by value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
func getPair() (any, int) { return makePair() }

func main() {
	v, n := getPair()
	_, ok := v.(T)
	fmt.Printf("%v %T %v %d\\n", v, v, ok, n)
}
`,
		"{1} main.T true 1\n",
	);
});

test("return f() into named any results keeps the forwarded values", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
func getPair() (v any, n int) { return makePair() }

func main() {
	v, n := getPair()
	_, ok := v.(T)
	fmt.Printf("%v %T %v %d\\n", v, v, ok, n)
}
`,
		"{1} main.T true 1\n",
	);
});

test("return f() in a func literal boxes the forwarded struct", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
func main() {
	getPair := func() (any, int) { return makePair() }
	v, n := getPair()
	_, ok := v.(T)
	fmt.Printf("%v %T %v %d\\n", v, v, ok, n)
}
`,
		"{1} main.T true 1\n",
	);
});

test("return f() forwards an int into an any result", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func mk() (int, string) { return 7, "s" }

func get() (any, string) { return mk() }

func main() {
	v, s := get()
	_, ok := v.(int)
	fmt.Println(v, s, ok)
}
`,
		"7 s true\n",
	);
});

test("return f() without interface results keeps the direct tuple", async () => {
	const src = `package main

import "fmt"

${FWD_PRELUDE}
func same() (T, int) { return makePair() }

func main() {
	v, n := same()
	fmt.Println(v, n)
}
`;
	await assertAllTargetsOutput(src, "{1} 1\n");
	const { js } = compile(src);
	const start = js.indexOf("function same(");
	const body = js.slice(start, js.indexOf("\n}", start));
	assert(start >= 0 && !body.includes("__fwd$"), `unexpected temps: ${body}`);
});

test("return f() boxes a forwarded named non-struct type into a method interface", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type M int

func (m M) String() string { return fmt.Sprint("m", int(m)) }

func mk() (M, int) { return 3, 1 }

func get() (fmt.Stringer, int) { return mk() }

func main() {
	s, n := get()
	fmt.Println(s.String(), n)
}
`,
		"m3 1\n",
	);
});

section("Multi-value calls forwarded into interface parameters");

const SHOW = `func show(v any, n int) {
	_, ok := v.(T)
	fmt.Println(v, n, ok)
}
`;

test("g(f()) boxes a forwarded struct into an any parameter by value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
${SHOW}
func main() {
	show(makePair())
}
`,
		"{1} 1 true\n",
	);
});

test("a method call forwarding f() boxes the struct into an any parameter", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
type O struct{}

func (O) show(v any, n int) {
	_, ok := v.(T)
	fmt.Println(v, n, ok)
}

func main() {
	O{}.show(makePair())
}
`,
		"{1} 1 true\n",
	);
});

test("fmt.Println and defer keep forwarding multi-value calls", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
${SHOW}
func main() {
	defer show(makePair())
	fmt.Println(makePair())
}
`,
		"{1} 1\n{1} 1 true\n",
	);
});

test("g(f()) forwards into an any parameter from assignments and returns", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
func box(v any, n int) any {
	_, ok := v.(T)
	return fmt.Sprint(v, n, ok)
}

func pass() any { return box(makePair()) }

func main() {
	s := box(makePair())
	var t any = box(makePair())
	s = box(makePair())
	fmt.Println(s, t, pass())
}
`,
		"{1} 1 true {1} 1 true {1} 1 true\n",
	);
});

test("g(f()) nested in a larger expression boxes the forwarded struct", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

${FWD_PRELUDE}
func check(v any, n int) bool {
	t, ok := v.(T)
	return ok && t.A == 1 && n == 1
}

func wrap(b bool) bool { return b }

func pair() (T, int) {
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

func main() {
	if check(makePair()) {
		fmt.Println("ok")
	} else {
		fmt.Println("fail")
	}
	fmt.Println(g, wrap(check(makePair())))
	fmt.Println(check(pair()) && side())
	fmt.Println(wrap(O{}.check(makePair())))
}
`,
		"ok\ntrue true\npair\nside\ntrue\ntrue\n",
	);
});

section("Array values in an interface");

test("arrays in an any compare element by element", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P struct{ X, Y int }

func main() {
	var k, k2 any = [2]int{1, 2}, [2]int{1, 2}
	fmt.Println(k == k2)
	var a, b any = [1]P{{1, 2}}, [1]P{{1, 2}}
	fmt.Println(a == b)
	var c, d any = [2]int{1, 2}, [2]int{1, 3}
	fmt.Println(c == d, c != d)
	var e, f any = [2]int{1, 2}, [2]int32{1, 2}
	fmt.Println(e == f)
	var s, t any = [2]string{"a", "b"}, [2]string{"a", "b"}
	var u, v any = [3]int{1, 2, 3}, [2]int{1, 2}
	fmt.Println(s == t, u == v, k == s)
}
`,
		"true\ntrue\nfalse true\nfalse\ntrue false false\n",
	);
});

section("Named array and slice identity in an interface");

test("a named array in an any is not the unnamed array", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type A [2]int

func main() {
	var k any = A{1, 2}
	_, ok := k.([2]int)
	var j any = [2]int{1, 2}
	fmt.Println(ok, k == j)
	_, ok2 := k.(A)
	fmt.Println(ok2, k == any(A{1, 2}), k == any(A{1, 3}))
	_, ok3 := j.(A)
	fmt.Println(ok3)
}
`,
		"false false\ntrue true false\nfalse\n",
	);
});

test("type switch tells a named array from its unnamed type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type A [2]int

func name(v any) string {
	switch v.(type) {
	case [2]int:
		return "unnamed"
	case A:
		return "A"
	}
	return "other"
}

func main() {
	fmt.Println(name(A{1, 2}), name([2]int{1, 2}), name(1))
}
`,
		"A unnamed other\n",
	);
});

test("a named slice in an any is not the unnamed slice", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S []int

func main() {
	var k any = S{1}
	_, ok := k.([]int)
	_, ok2 := k.(S)
	var j any = []int{1}
	_, ok3 := j.(S)
	fmt.Println(ok, ok2, ok3)
}
`,
		"false true false\n",
	);
});

test("a named array in an any prints, copies and compares like an array", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type A [2]int

func main() {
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
`,
		"[1 2] main.A\n[3 4] [0 4]\n[1 2] [9 2] true\n",
	);
});

test("a type switch tells a named slice from its unnamed type in either order", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S []int

func a(v any) string {
	switch v.(type) {
	case []int:
		return "[]int"
	case S:
		return "S"
	}
	return "other"
}

func b(v any) string {
	switch v.(type) {
	case S:
		return "S"
	case []int:
		return "[]int"
	}
	return "other"
}

func main() {
	fmt.Println(a(S{1}), a([]int{1}), b(S{1}), b([]int{1}), a(nil))
}
`,
		"S []int S []int other\n",
	);
});

// The `js` target keeps its documented map-key stringification, so the two
// keys share a slot there.
test("named and unnamed arrays are distinct map[any] keys", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type A [2]int

func main() {
	m := map[any]int{A{1, 2}: 1}
	fmt.Println(m[[2]int{1, 2}], m[A{1, 2}])
}
`,
		"0 1\n",
	);
});

section("Generic maps and slices of funcs in an interface");

test("a generic map or slice of funcs matches its type in an any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func mk[V any](v V) any { return map[string]V{} }
func mks[V any](v V) any { return []V{v} }

func main() {
	w := mk(func() {})
	_, ok := w.(map[string]func())
	fmt.Printf("%T %v\\n", w, ok)
	s := mks(func() {})
	_, ok2 := s.([]func())
	fmt.Printf("%T %v\\n", s, ok2)
	n := mk(1)
	_, ok3 := n.(map[string]int)
	fmt.Printf("%T %v\\n", n, ok3)
}
`,
		"map[string]func() true\n[]func() true\nmap[string]int true\n",
	);
});

section("Assertion panic names for arrays and slices of funcs");

test("failed assertions name arrays and slices of funcs", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func try(w any) {
	defer func() { fmt.Println(recover()) }()
	_ = w.(int)
}

func main() {
	try([2]int{})
	try([]func(){})
	var w any = []func(){}
	_, ok := w.([]any)
	fmt.Println(ok)
}
`,
		"interface conversion: interface {} is [2]int, not int\ninterface conversion: interface {} is []func(), not int\nfalse\n",
	);
});

test("a slice of a method interface is not a slice of any", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"errors"
	"fmt"
)

func main() {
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
`,
		"false true false true false\nx\n",
	);
});

test("[]any and []interface{} are the same dynamic type", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"errors"
	"fmt"
)

func main() {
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
`,
		"true true true true\nfalse false true\n",
	);
});

test("failed assertions name array lengths and element types", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func try(w any) {
	defer func() { fmt.Println(recover()) }()
	_ = w.(int)
}

func main() {
	try([3]int{})
	try([2]string{})
	try([][2]int{})
	try([]func(int) (string, error){})
}
`,
		"interface conversion: interface {} is [3]int, not int\ninterface conversion: interface {} is [2]string, not int\ninterface conversion: interface {} is [][2]int, not int\ninterface conversion: interface {} is []func(int) (string, error), not int\n",
	);
});

section("Multi-value calls forwarded into interface methods");

const IFACE_FWD = `type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }

type C interface{ check(v any, n int) bool }

type O struct{}

func (*O) check(v any, n int) bool {
	_, ok := v.(T)
	return ok && n == 1
}

func wrap(b bool) bool { return b }
`;

test("a forwarded call spreads into an interface method call", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${IFACE_FWD}
func main() {
	var c C = &O{}
	fmt.Println(wrap(c.check(makePair())))
	x := c.check(makePair())
	fmt.Println(x)
}
`,
		"true\ntrue\n",
	);
});

test("a forwarded call into a nil interface method reports the nil dereference", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${IFACE_FWD}
func main() {
	defer func() { fmt.Println(recover()) }()
	var c C
	fmt.Println(wrap(c.check(makePair())))
}
`,
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

section("Array identity by Go type in an interface");

test("arrays that share a wasm type are distinct types in an any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type A [2]int

func main() {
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
	fmt.Println(ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8)
}
`,
		"false true false true false true true false\n",
	);
});

test("a type switch picks the array by Go type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func name(v any) string {
	switch x := v.(type) {
	case [2]int:
		return fmt.Sprint("int ", x[0])
	case [2]int64:
		return fmt.Sprint("int64 ", x[1])
	}
	return "other"
}

func main() {
	fmt.Println(name([2]int64{1, 2}), name([2]int{3, 4}), name([2]uint{}))
}
`,
		"int64 2 int 3 other\n",
	);
});

test("arrays of different element types are distinct map[any] keys", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	m := map[any]int{[2]int{1, 2}: 1}
	fmt.Println(m[[2]int{1, 2}], m[[2]int64{1, 2}], m[[2]int{1, 3}])
}
`,
		"1 0 0\n",
	);
});

test("arrays in an any still print, copy, compare and name themselves", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func try(w any) {
	defer func() { fmt.Println(recover()) }()
	_ = w.(int)
}

func main() {
	arr := [2]int64{3, 4}
	var j any = arr
	arr[0] = 0
	fmt.Printf("%v %T %v\\n", j, j, arr)
	b := j.([2]int64)
	b[1] = 9
	fmt.Println(j, b, j == any([2]int64{3, 4}), j == any([2]int{3, 4}))
	try([2]int32{})
	try([3]uint8{})
}
`,
		"[3 4] [2]int64 [0 4]\n[3 4] [3 9] true false\ninterface conversion: interface {} is [2]int32, not int\ninterface conversion: interface {} is [3]uint8, not int\n",
	);
});

section("Slices of 64-bit integers in an interface");

test("slices of 64-bit integers are tagged per Go type in an any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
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
	fmt.Println(ok1, ok2, ok3, ok4, ok5, ok6, ok7, ok8)
	fmt.Println(c.([]int)[0], a.([]int64)[0])
}
`,
		"false false true false true true false false\n1 1\n",
	);
});

test("a type switch picks the slice of 64-bit integers by Go type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func name(v any) string {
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

func main() {
	fmt.Println(name([]int64{1}), name([]int{1}), name([]uint64{1}), name([]uint{1}))
}
`,
		"int64 int uint64 other\n",
	);
});

test("a failed assertion names a slice of 64-bit integers", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	defer func() { fmt.Println(recover()) }()
	var a any = []int64{1}
	_ = a.([]int)
}
`,
		"interface conversion: interface {} is []int64, not []int\n",
	);
});

section("Map identity by Go type in an interface");

test("maps with key or value types that share a wasm type are distinct in an any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var a any = map[string]int64{"a": 1}
	_, ok1 := a.(map[string]int)
	_, ok2 := a.(map[string]int64)
	var b any = map[int]string{1: "x"}
	_, ok3 := b.(map[int64]string)
	_, ok4 := b.(map[int]string)
	var c any = map[string]int{"a": 1}
	_, ok5 := c.(map[string]int)
	_, ok6 := c.(map[string]uint)
	fmt.Println(ok1, ok2, ok3, ok4, ok5, ok6)
	fmt.Println(a.(map[string]int64)["a"], b.(map[int]string)[1], c.(map[string]int)["a"])
}
`,
		"false true false true true false\n1 x 1\n",
	);
});

test("%T and a type switch name each map by its Go type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func name(v any) string {
	switch v.(type) {
	case map[string]int:
		return "int"
	case map[string]int64:
		return "int64"
	}
	return "other"
}

func main() {
	var a any = map[string]int64{}
	var b any = map[int]string{}
	var c any = map[string]int{}
	fmt.Printf("%T %T %T\\n", a, b, c)
	fmt.Println(name(a), name(c), name(b))
}
`,
		"map[string]int64 map[int]string map[string]int\nint64 int other\n",
	);
});

test("a nil map in an any keeps its type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var m map[string]int64
	var a any = m
	_, ok1 := a.(map[string]int)
	got, ok2 := a.(map[string]int64)
	fmt.Println(a == nil, ok1, ok2, got == nil)
}
`,
		"false false true true\n",
	);
});

test("json encodes arrays and maps in an any as their own types", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"encoding/json"
	"fmt"
)

func show(v any) {
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
}

func main() {
	show([2]byte{1, 2})
	show([2]bool{true, false})
	show(map[string]int8{"a": 1})
	show(map[string]bool{"a": true})
}
`,
		'[1,2] <nil>\n[true,false] <nil>\n{"a":1} <nil>\n{"a":true} <nil>\n',
	);
});

section("Slices that generic code boxes into an interface");

test("fmt prints and names a slice built in a generic function", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ A int }

func mk[V any](v V) any { return []V{v} }
func mkm[V any](v V) any { return map[string]V{"a": v} }

func main() {
	w := mk(3)
	fmt.Println(w)
	fmt.Printf("%T\\n", w)
	s := mk("x")
	fmt.Println(s)
	fmt.Printf("%T\\n", s)
	f := mk(func(a int, b ...string) (int, error) { return 0, nil })
	fmt.Printf("%T\\n", f)
	t := mk(T{1})
	fmt.Printf("%T %v\\n", t, t)
	m := mkm(3)
	fmt.Printf("%T %v\\n", m, m)
}
`,
		"[3]\n[]int\n[x]\n[]string\n[]func(int, ...string) (int, error)\n[]main.T [{1}]\nmap[string]int map[a:3]\n",
	);
});

test("a slice built in a generic function matches its type in a type switch", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func mk[V any](v V) any { return []V{v} }

func name(v any) string {
	switch v.(type) {
	case []int:
		return "int"
	case []string:
		return "string"
	}
	return "other"
}

func main() {
	fmt.Println(name(mk(1)), name(mk("a")), name(mk(1.5)), name([]int{1}))
}
`,
		"int string other int\n",
	);
});

section("Nil defined slices asserted out of an any");

test("a nil defined slice asserted out of an any is nil", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S []int
type M map[string]int

func main() {
	var s S
	var a any = s
	ns, _ := a.(S)
	fmt.Println(ns == nil, len(ns))
	ns2 := a.(S)
	fmt.Println(ns2 == nil, len(ns2))
	switch v := a.(type) {
	case S:
		fmt.Println(v == nil, len(v))
	}
	var m M
	var b any = m
	nm, _ := b.(M)
	fmt.Println(nm == nil, len(nm))
}
`,
		"true 0\ntrue 0\ntrue 0\ntrue 0\n",
	);
});

test("a non-nil defined slice asserted out of an any is not nil", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S []int

func main() {
	var a any = S{1}
	ns, _ := a.(S)
	fmt.Println(ns == nil, len(ns))
	var e any = S{}
	es := e.(S)
	fmt.Println(es == nil, len(es))
}
`,
		"false 1\nfalse 0\n",
	);
});

section("Arrays built in generic code and boxed into an any");

test("an array literal built in a generic function prints and names its type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ A int }

func mkArr[V any](v V) any { return [2]V{v, v} }
func mkVar[V any](v V) any {
	var x [2]V
	x[0] = v
	return x
}

func main() {
	fmt.Printf("%T %v\\n", mkArr(5), mkArr(5))
	fmt.Printf("%T %v\\n", mkArr("a"), mkArr("a"))
	fmt.Printf("%T %v\\n", mkArr(T{1}), mkArr(T{1}))
	fmt.Printf("%T %v\\n", mkVar(5), mkVar(5))
	fmt.Println(mkVar("z"))
	_, ok := mkArr(5).([2]int)
	_, bad := mkArr(5).([2]string)
	fmt.Println(ok, bad)
	var plain any = [2]int{1, 2}
	fmt.Printf("%T %v\\n", plain, plain)
}
`,
		"[2]int [5 5]\n[2]string [a a]\n[2]main.T [{1} {1}]\n[2]int [5 0]\n[z ]\ntrue false\n[2]int [1 2]\n",
	);
});

section("An untyped rune constant has type rune");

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
	await assertJsTargetsOutput(
		`package main

import "fmt"

func f(x any) { fmt.Printf("%T\\n", x) }

func main() {
	f('a')
}
`,
		"int\n",
	);
});

test("rune constants and arithmetic behave as before on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const k = 'x'

func main() {
	r := 'x'
	var i int32 = r
	fmt.Println(i, k, 'a'+'b', k+1, r+1, r*2, -r)
	fmt.Println(string(r), string(k))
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
`,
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
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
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
`,
		"map[string]bool|map[a:true]\n[2]bool|[true false]\nmap[int32]string|map[97:x]\nmap[int32]bool|map[1:true]\nmap[int8]int|map[1:2]\nmap[bool]int|map[true:2]\n[2]int32|[1 2]\n[2]uint8|[1 2]\nmap[string]bool|map[z:true]\n[2]bool|[false false]\nmap[int8]bool|map[]\n",
	);
});

test("small-element maps and arrays keep their identity in assertions and type switches", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func show(a any) {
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

func main() {
	show([2]bool{true, false})
	show([2]uint8{1, 2})
	show([2]int32{1, 2})
	show(map[string]bool{"a": true})
	show(map[string]int8{"a": 3})
	show(map[string]int{"a": 3})
	var a any = map[string]bool{"a": true}
	_, ok := a.(map[string]int)
	_, ok2 := a.(map[string]bool)
	fmt.Println(ok, ok2)
	var b any = [2]uint8{}
	_, ok = b.([2]int32)
	fmt.Println(ok)
}
`,
		"bool [true false]\nu8 [1 2]\ni32 [1 2]\nmb map[a:true]\nmi8 map[a:3]\nmi map[a:3]\nfalse true\nfalse\n",
	);
});

test("maps of funcs with bool or small-integer keys are named in an any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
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
`,
		"map[bool]func()\nmap[int32]func(int) string\nmap[uint8]func()\nmap[int32]func()\nmap[bool][]func()\nmap[bool]map[bool]func()\nmap[string]map[bool]func()\nmap[bool]func(int)\n",
	);
});

test("a map of funcs with a bool key keeps its exact type in assertions", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var a any = map[bool]func(){}
	_, ok := a.(map[bool]func())
	_, ok2 := a.(map[bool]func(int))
	_, ok3 := a.(map[string]func())
	fmt.Println(ok, ok2, ok3)
}
`,
		"true false false\n",
	);
});

test("maps of funcs with string keys and maps of pointers with bool keys are unchanged", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var a any = map[string]func(){}
	var b any = map[bool]*int{}
	fmt.Printf("%T %T\\n", a, b)
}
`,
		"map[string]func() map[bool]*int\n",
	);
});

const GEN_BOX = `package main

import "fmt"

func gen[T any](v T) any { return v }

func show(a any) { fmt.Printf("%T|%v\\n", a, a) }

type S struct{ A int }
`;

for (const [name, body, want] of [
	[
		"a bool map then an int map",
		'show(gen(map[string]bool{"a": true}))\n\tshow(gen(map[string]int{"a": 1}))',
		"map[string]bool|map[a:true]\nmap[string]int|map[a:1]\n",
	],
	[
		"an int map then a bool map",
		'show(gen(map[string]int{"a": 1}))\n\tshow(gen(map[string]bool{"a": true}))',
		"map[string]int|map[a:1]\nmap[string]bool|map[a:true]\n",
	],
	[
		"a string-keyed map then an int-keyed map",
		'show(gen(map[string]int{"a": 1}))\n\tshow(gen(map[int]string{1: "x"}))',
		"map[string]int|map[a:1]\nmap[int]string|map[1:x]\n",
	],
	[
		"an int array then a string array",
		'show(gen([2]int{1, 2}))\n\tshow(gen([2]string{"a", "b"}))',
		"[2]int|[1 2]\n[2]string|[a b]\n",
	],
	[
		"two maps of one type",
		'show(gen(map[string]int{"a": 1}))\n\tshow(gen(map[string]int{"b": 2}))',
		"map[string]int|map[a:1]\nmap[string]int|map[b:2]\n",
	],
	[
		"slices and struct pointers",
		'show(gen([]int{1}))\n\tshow(gen([]string{"a"}))\n\tshow(gen(&S{4}))',
		"[]int|[1]\n[]string|[a]\n*main.S|&{4}\n",
	],
	[
		"a nil map stays nil",
		"var m map[string]int\n\tn := gen(m)\n\t_, ok := n.(map[string]int)\n\tfmt.Println(ok)\n\tshow(n)",
		"true\nmap[string]int|map[]\n",
	],
]) {
	test(`generic code boxes ${name} with each call's own type`, async () => {
		await assertAllTargetsOutput(
			`${GEN_BOX}\nfunc main() {\n\t${body}\n}\n`,
			want,
		);
	});
}

test("generic boxing keeps the exact type in assertions", async () => {
	await assertAllTargetsOutput(
		`${GEN_BOX}
func main() {
	a := gen(map[string]bool{"a": true})
	b := gen([2]string{"p", "q"})
	_, ok1 := a.(map[string]int)
	_, ok2 := a.(map[string]bool)
	_, ok3 := b.([2]int)
	_, ok4 := b.([2]string)
	fmt.Println(ok1, ok2, ok3, ok4)
}
`,
		"false true false true\n",
	);
});

test("int, string and float32 element composites and slices in an any are unchanged", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func mk[V any](v V) any { return [2]V{v, v} }

func main() {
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
	g := mk(true)
	fmt.Printf("%T|%v\\n", g, g)
}
`,
		"map[string]int|map[a:1]\n[2]string|[a b]\n[2]float32|[1 2]\n[]bool|[true]\n[]int32|[1]\n[2]bool|[true true]\n",
	);
});

section("Struct values and pointers boxed by generic code");

const GEN_STRUCT_PRELUDE = `package main

import "fmt"

type S struct{ n int }
type T struct{ n int }

func gen[V any](v V) any { return v }

func show(label string, x any) {
	_, isV := x.(S)
	_, isP := x.(*S)
	fmt.Printf("%s %T|%v %v %v\\n", label, x, x, isV, isP)
}
`;

test("a pointer boxed first does not make a later struct value a pointer", async () => {
	await assertAllTargetsOutput(
		`${GEN_STRUCT_PRELUDE}
func main() {
	show("p", gen(&S{4}))
	show("v", gen(S{5}))
}
`,
		"p *main.S|&{4} false true\nv main.S|{5} true false\n",
	);
});

test("a struct value boxed first keeps its type before a pointer", async () => {
	await assertAllTargetsOutput(
		`${GEN_STRUCT_PRELUDE}
func main() {
	show("v", gen(S{5}))
	show("p", gen(&S{4}))
}
`,
		"v main.S|{5} true false\np *main.S|&{4} false true\n",
	);
});

test("alternating generic struct and pointer boxes keep their own types", async () => {
	await assertAllTargetsOutput(
		`${GEN_STRUCT_PRELUDE}
func main() {
	show("a", gen(&S{1}))
	show("b", gen(S{2}))
	show("c", gen(&S{3}))
	show("d", gen(S{4}))
	fmt.Printf("%T|%v\\n", gen(T{6}), gen(T{6}))
	fmt.Printf("%T|%v\\n", gen(&T{7}), gen(&T{7}))
}
`,
		"a *main.S|&{1} false true\nb main.S|{2} true false\nc *main.S|&{3} false true\nd main.S|{4} true false\nmain.T|{6}\n*main.T|&{7}\n",
	);
});

test("non-generic struct and pointer boxes are unchanged", async () => {
	await assertAllTargetsOutput(
		`${GEN_STRUCT_PRELUDE}
func main() {
	var p any = &S{4}
	var v any = S{5}
	show("p", p)
	show("v", v)
}
`,
		"p *main.S|&{4} false true\nv main.S|{5} true false\n",
	);
});

section("Empty interface kinds");

test("a defined empty interface (type MyAny any) takes any value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MyAny any

func main() {
	var v MyAny = 2
	var w MyAny = "s"
	fmt.Println(v, w)
}
`,
		"2 s\n",
	);
});

test("a defined empty interface and any convert to each other", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B interface{}

func main() {
	var b B = 3
	var a any = b
	var p *B = &b
	fmt.Println(a, *p)
}
`,
		"3 3\n",
	);
});

test("a generic defined empty interface takes any value", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Box[T any] any

func main() {
	var b Box[int] = 2
	fmt.Println(b)
}
`,
		"2\n",
	);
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

test("generic defined slice type arguments are part of its dynamic type (F110)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type GS[T any] []T

func main() {
	var gs GS[int]
	var ags any = gs
	_, ok := ags.(GS[string])
	_, ok2 := ags.(GS[int])
	fmt.Println(ok, ok2)
}
`,
		"false true\n",
	);
});

test("anonymous struct type arguments are substituted in generic assertions (F116)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type GF[T any] func(T)

func makeS[T any]() any {
	var g GF[struct{ a T }]
	return g
}

func checkS[T any](v any) bool {
	_, ok := v.(GF[struct{ a T }])
	return ok
}

func main() {
	v := makeS[int]()
	_, okC := v.(GF[struct{ a int }])
	_, okW := v.(GF[struct{ a string }])
	fmt.Println(okC, okW, checkS[int](v), checkS[string](v))
}
`,
		"true false true false\n",
	);
});

test("anonymous interface type arguments tell generic func instances apart (F117)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type GF[T any] func(T)

func boxGF[T any](f GF[T]) any { return f }
func assertGFT[T any](v any) bool {
	_, ok := v.(GF[T])
	return ok
}

func main() {
	var g1 GF[interface{ Foo() int }]
	b1 := boxGF(g1)
	_, ok1 := b1.(GF[interface{ Foo() int }])
	_, ok2 := b1.(GF[interface{ Bar() string }])
	fmt.Println(ok1, assertGFT[interface{ Foo() int }](b1), ok2, assertGFT[interface{ Bar() string }](b1))
}
`,
		"true true false false\n",
	);
});

test("a pointer to a generic slice asserts with its substituted element type (F136)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Box struct{ N int }

func boxAny[T any](x T) any {
	var ps *[]T
	return any(ps)
}

func assertSlicePtr[T any](a any) bool {
	_, ok := a.(*[]T)
	return ok
}

func main() {
	fmt.Println(assertSlicePtr[Box](boxAny(Box{1})), assertSlicePtr[int](boxAny(Box{1})))
}
`,
		"true false\n",
	);
});

test("unnamed interface element types with different method sets are different types (S-dyn6)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type G[T any] []T

func main() {
	var x any = []interface{ Foo() }{}
	_, ok1 := x.([]interface{ Bar() })
	_, ok2 := x.([]interface{ Foo() })
	var y any = G[interface{ Foo() }]{}
	_, ok3 := y.(G[interface{ Bar() }])
	_, ok4 := y.(G[interface{ Foo() }])
	fmt.Println(ok1, ok2, ok3, ok4)
}
`,
		"false true false true\n",
	);
});

test("a func type argument mentioning a type parameter is substituted (S-dyn7)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type G[T any] struct{ F func(T) }

func check[T any](x any) bool {
	_, ok := x.(G[func(T)])
	return ok
}

func main() {
	var x any = G[func(int)]{}
	fmt.Println(check[int](x), check[string](x))
}
`,
		"true false\n",
	);
});

test("same-type comparisons of boxed complex64, generic named and named pointer values stay equal (C-eq)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type IntM[T any] int
type IP *int

func main() {
	var c complex64 = 1 + 2i
	x := 3
	fmt.Println(any(c) == any(c), any(IntM[int](7)) == any(IntM[int](7)), any(IP(&x)) == any(IP(&x)))
}
`,
		"true true true\n",
	);
});

test("a boxed complex64 keeps its type in comparisons, assertions and switches (F48)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func kind(x any) string {
	switch x.(type) {
	case complex64:
		return "c64"
	case complex128:
		return "c128"
	}
	return "other"
}

func main() {
	var a complex64 = 1 + 2i
	var b any = complex128(1 + 2i)
	fmt.Println(a == b, b == a, any(a) == any(a), any(a) != b)
	fmt.Printf("%T %T\\n", any(a), b)
	fmt.Println(kind(a), kind(b))
	_, ok1 := any(a).(complex128)
	_, ok2 := b.(complex64)
	_, ok3 := any(a).(complex64)
	fmt.Println(ok1, ok2, ok3)
	c := a
	var d any = complex128(c)
	var e any = c
	fmt.Println(kind(d), kind(e), d == e)
}
`,
		"false false true true\ncomplex64 complex128\nc64 c128\nfalse false true\nc128 c64 false\n",
	);
});

test("a complex64 asserted out of an any leaves its box tag behind (F48)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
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
`,
		"true false true false true\ntrue\ncomplex64 (1+2i) complex128 (1+2i)\n(1+2i) (1+2i)\ncomplex64 complex128\n",
	);
});

test("generic named non-struct types box with their type arguments (F133)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type IntM[T any] int
type FloatM[T any] float64

func kind(x any) string {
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

func box[T any](v T) any { return IntM[T](7) }

func main() {
	var a any = IntM[int](7)
	var b any = IntM[string](7)
	fmt.Println(kind(a), kind(b), kind(FloatM[int](1)), kind(7))
	fmt.Printf("%T %T %v\\n", a, b, a)
	_, ok1 := a.(IntM[string])
	_, ok2 := a.(IntM[int])
	_, ok3 := a.(int)
	v, ok4 := b.(IntM[string])
	fmt.Println(ok1, ok2, ok3, ok4, v+1)
	fmt.Println(kind(box(1)), kind(box("s")))
	fmt.Println(a == any(IntM[int](7)), a == any(7))
}
`,
		"IntM[int] IntM[string] FloatM[int] int\nmain.IntM[int] main.IntM[string] 7\nfalse true false true 8\nIntM[int] IntM[string]\ntrue false\n",
	);
});

test("nil pointers to different generic struct instantiations differ (F134)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Wrap[T any] struct{ V T }

func kind(x any) string {
	switch x.(type) {
	case *Wrap[int]:
		return "*Wrap[int]"
	case *Wrap[string]:
		return "*Wrap[string]"
	}
	return "other"
}

func main() {
	w1 := (*Wrap[int])(nil)
	w2 := (*Wrap[string])(nil)
	fmt.Println(kind(w1), kind(w2), any(w1) == any(w2), any(w1) == any(w1), any(w1) == nil)
	_, ok3 := any(w1).(*Wrap[string])
	_, ok4 := any(w1).(*Wrap[int])
	fmt.Printf("%T %T\\n", w1, w2)
	fmt.Println(ok3, ok4)
	live := &Wrap[int]{1}
	fmt.Println(kind(live), any(live) == any(w1), any(live) == any(live))
}
`,
		"*Wrap[int] *Wrap[string] false true false\n*main.Wrap[int] *main.Wrap[string]\nfalse true\n*Wrap[int] false true\n",
	);
});

test("a defined pointer type, typed nil included, is not nil and not *T (F135)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type IntPtr *int

func kind(x any) string {
	switch x.(type) {
	case IntPtr:
		return "IntPtr"
	case *int:
		return "*int"
	}
	return "other"
}

func main() {
	n := 5
	var np IntPtr = &n
	var nilp IntPtr
	fmt.Println(any(nilp) == nil, any(np) == nil, any(np) == any(np), any(nilp) == any(nilp))
	fmt.Println(kind(np), kind(nilp), kind(&n), kind((*int)(nil)))
	_, okp := any(nilp).(*int)
	_, okq := any(nilp).(IntPtr)
	_, okr := any(np).(IntPtr)
	_, oks := any(&n).(IntPtr)
	fmt.Println(okp, okq, okr, oks)
	fmt.Printf("%T %T\\n", np, nilp)
	fmt.Println(any(np) == any(&n), any(nilp) == any((*int)(nil)))
}
`,
		"false false true true\nIntPtr IntPtr *int *int\nfalse true true false\nmain.IntPtr main.IntPtr\nfalse false\n",
	);
});

test("a generic array assertion checks the dynamic type (F106)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func setAssert[V any](p *V, x any) bool {
	var ok bool
	*p, ok = x.(V)
	return ok
}

func main() {
	var a [2]int
	fmt.Println(setAssert(&a, "nope"), setAssert(&a, 123), setAssert(&a, [3]int{1, 2, 3}))
	fmt.Println(setAssert(&a, [2]int{4, 5}), a)
	var b [2]string
	fmt.Println(setAssert(&b, [2]int{4, 5}), setAssert(&b, [2]string{"x", "y"}), b)
}
`,
		"false false false\ntrue [4 5]\nfalse true [x y]\n",
	);
});

test("a type switch tells complex128, complex64 and an re/im struct apart (F108)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func kind(a any) string {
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

func main() {
	var c128 complex128
	var c64 complex64
	var ri struct{ re, im float64 }
	fmt.Println(kind(c128), kind(c64), kind(ri), kind(struct{ x, y float64 }{}))
	_, ok := any(ri).(complex128)
	_, ok2 := any(c128).(struct{ re, im float64 })
	fmt.Println(ok, ok2)
}
`,
		"c128 c64 reim other\nfalse false\n",
	);
});

test("a generic alias of an anonymous struct asserts and zeroes as that struct (F131)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type GAlias[T any] = struct{ X T }

func main() {
	orig := any(GAlias[int]{X: 10})
	v, ok := orig.(GAlias[int])
	w, ok2 := orig.(GAlias[string])
	fmt.Println(v, ok, w, ok2)
}
`,
		"{10} true {} false\n",
	);
});

test("an assertion to a pointer to a type parameter checks the instantiated pointer (F132)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Box struct{ N int }

func assertPtrT[T any](x any) bool {
	_, ok := x.(*T)
	return ok
}

func main() {
	fmt.Println(assertPtrT[Box](any(&Box{1})), assertPtrT[Box](any(Box{1})), assertPtrT[int](any(new(int))), assertPtrT[int](any(new(string))), assertPtrT[Box](any(new(int))))
}
`,
		"true false true false false\n",
	);
});

test("generic assertions to slice, map, array, func, struct and pointer types check the dynamic type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func as[V any](x any) bool {
	_, ok := x.(V)
	return ok
}

type PS = *[]int
type PA = *[2]int
type Vec [2]int
type S []int
type M map[string]int

func main() {
	fmt.Println(as[[]int]([]int{1}), as[[]int]("s"), as[[]int]([]string{"a"}), as[[]int](5), as[[]int](nil))
	fmt.Println(as[map[string]int](map[string]int{}), as[map[string]int](map[string]string{}), as[map[string]int](3), as[map[string]int]([]int{}))
	fmt.Println(as[[2]int]([2]int{1, 2}), as[[2]int]([3]int{}), as[[2]int]([2]string{}), as[[2]int]("s"))
	fmt.Println(as[Vec](Vec{}), as[Vec]([2]int{}), as[S](S{}), as[S]([]int{}), as[M](M{}), as[M](map[string]int{}))
	fmt.Println(as[func()](func() {}), as[func()](3), as[func(int)](func() {}))
	fmt.Println(as[struct{ X int }](struct{ X int }{}), as[struct{ X int }](struct{ Y int }{}), as[struct{ X int }](3))
	ps := &[]int{}
	pa := &[2]int{}
	pb := &[3]int{}
	fmt.Println(as[*int](new(int)), as[*string](new(int)), as[PS](ps), as[PS](new(int)), as[PA](pa), as[PA](pb))
}
`,
		"true false false false false\ntrue false false false\ntrue false false false\ntrue false true false true false\ntrue false false\ntrue false false\ntrue false true false true false\n",
	);
});

test("generic defined basic types and defined pointers keep working in fmt, JSON, sorting, generics and methods once boxed", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

type IntM[T any] int
type StrM[T any] string
type IntPtr *int
type Cnt[T any] int

func (c Cnt[T]) Double() Cnt[T] { return c * 2 }

type Num interface{ ~int | ~string }

func show[T Num](v T) any { return v }

func gen[T any](v T) any { return v }

func main() {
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
	fmt.Println(show(IntM[int](5)), show(StrM[int]("x")), gen(IntM[int](5)))
	switch v := gen(IntM[int](5)).(type) {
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
`,
		'7 hi\n7 7 main.IntM[int]|hi hi "hi"\n7     7|7    |\n[7,"hi"] <nil>\n[1 3]\n5 x 5\nIntM[int] 6\n8 4\ntrue 3\n9 true\n2\n',
	);
});

test("boxed complex64 values flow through fields, switches, generics and variadics", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type W struct{ V any }

func id[T any](v T) T { return v }

func tp[T any](v T) any { return v }

func main() {
	var c complex64 = 1 + 2i
	w := W{c}
	fmt.Printf("%v %T %.1f\\n", w, w.V, w.V)
	switch w.V {
	case complex64(1 + 2i):
		fmt.Println("case c64")
	case complex128(1 + 2i):
		fmt.Println("case c128")
	}
	fmt.Println(tp(c) == any(c), tp(complex128(c)) == any(c), tp(c) == tp(complex128(c)))
	var g any = id(c)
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
`,
		"{(1+2i)} complex64 (1.0+2.0i)\ncase c64\ntrue false false\ntrue\ntrue true\n2 1\nfalse true true\ntrue true\n",
	);
});

test("nil pointers to generic structs keep their methods, errors.As targets and equality", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"errors"
	"fmt"
)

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

func find[T any]() error {
	var e *MyErr[T]
	return e
}

func nilOf[T any]() any { return (*Wrap[T])(nil) }

func main() {
	var n Namer = (*Wrap[int])(nil)
	var m Namer = (*Wrap[string])(nil)
	fmt.Println(n.Name(), m.Name(), n == m, n == Namer((*Wrap[int])(nil)), n != nil)
	err := find[int]()
	fmt.Println(err == nil, err.Error())
	var target *MyErr[int]
	fmt.Println(errors.As(err, &target), target == nil)
	var t2 *MyErr[string]
	fmt.Println(errors.As(err, &t2))
	a, b := nilOf[int](), nilOf[string]()
	fmt.Println(a == b, a == nilOf[int](), a == (any)((*Wrap[int])(nil)))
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
`,
		"nil wrap nil wrap false true true\nfalse nil err\ntrue true\nfalse\nfalse true true\ntrue false true\n<nil> *main.Wrap[int] <nil>\ntrue false true\nwrap true\n",
	);
});

test("generic struct instances are told apart by composite type arguments that mention type parameters", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type G[T any] struct{ V T }
type H[K comparable, V any] struct{ M map[K]V }

func is[T any](x any) []bool {
	_, a := x.(G[[]T])
	_, b := x.(G[map[string]T])
	_, c := x.(G[*T])
	_, d := x.(G[struct{ a T }])
	_, e := x.(G[func(T) T])
	_, f := x.(G[[2]T])
	_, g := x.(*G[[]T])
	_, h := x.(G[T])
	_, i := x.(G[interface{ M() T }])
	return []bool{a, b, c, d, e, f, g, h, i}
}

type Mi[T any] interface{ M() T }

func main() {
	xs := []any{
		G[[]int]{}, G[map[string]int]{}, G[*int]{}, G[struct{ a int }]{},
		G[func(int) int]{}, G[[2]int]{}, &G[[]int]{}, G[int]{}, G[interface{ M() int }]{},
		G[[]string]{}, G[map[string]string]{}, G[struct{ a string }]{},
	}
	for _, x := range xs {
		fmt.Println(is[int](x), is[string](x))
	}
	var h any = H[string, []int]{}
	_, ok := h.(H[string, []int])
	_, ok2 := h.(H[string, []string])
	fmt.Println(ok, ok2)
}
`,
		"[true false false false false false false false false] [false false false false false false false false false]\n[false true false false false false false false false] [false false false false false false false false false]\n[false false true false false false false false false] [false false false false false false false false false]\n[false false false true false false false false false] [false false false false false false false false false]\n[false false false false true false false false false] [false false false false false false false false false]\n[false false false false false true false false false] [false false false false false false false false false]\n[false false false false false false true false false] [false false false false false false false false false]\n[false false false false false false false true false] [false false false false false false false false false]\n[false false false false false false false false true] [false false false false false false false false false]\n[false false false false false false false false false] [true false false false false false false false false]\n[false false false false false false false false false] [false true false false false false false false false]\n[false false false false false false false false false] [false false false true false false false false false]\ntrue false\n",
	);
});

test("type switches on composite types of a type parameter match the instantiated type", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type N struct{ A int }
type Str string

func kind[T any](x any) string {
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

func main() {
	n := N{1}
	var by byte = 1
	var r rune = 1
	var e error
	var a any
	xs := []any{
		[]byte{1}, []rune{1}, []any{1}, []error{e}, []N{n}, []Str{"x"}, []int{1}, [][]int{{1}},
		map[string]byte{}, map[string]any{}, map[string]N{}, map[string]*N{},
		&by, &r, &a, &e, &n, new(Str), new([]int),
		[2]byte{}, [2]any{}, [2]N{}, [2]*int{},
		func(byte) byte { return 0 }, func(any) any { return nil }, func(N) N { return n },
		struct{ a byte }{}, struct{ a any }{}, struct{ a N }{}, struct{ a []int }{},
	}
	for i, x := range xs {
		fmt.Println(i, kind[byte](x), kind[rune](x), kind[any](x), kind[error](x), kind[N](x), kind[Str](x), kind[int](x), kind[[]int](x), kind[*N](x), kind[*int](x))
	}
}
`,
		"0 []T other other other other other other other other other\n1 other []T other other other other other other other other\n2 other other []T other other other other other other other\n3 other other other []T other other other other other other\n4 other other other other []T other other other other other\n5 other other other other other []T other other other other\n6 other other other other other other []T other other other\n7 other other other other other other other []T other other\n8 map[string]T other other other other other other other other other\n9 other other map[string]T other other other other other other other\n10 other other other other map[string]T other other other other other\n11 other other other other other other other other map[string]T other\n12 *T other other other other other other other other other\n13 other *T other other other other other other other other\n14 other other *T other other other other other other other\n15 other other other *T other other other other other other\n16 other other other other *T other other other other other\n17 other other other other other *T other other other other\n18 other other other other other other other *T other other\n19 [2]T other other other other other other other other other\n20 other other [2]T other other other other other other other\n21 other other other other [2]T other other other other other\n22 other other other other other other other other other [2]T\n23 func(T)T other other other other other other other other other\n24 other other func(T)T other other other other other other other\n25 other other other other func(T)T other other other other other\n26 struct{a T} other other other other other other other other other\n27 other other struct{a T} other other other other other other other\n28 other other other other struct{a T} other other other other other\n29 other other other other other other other struct{a T} other other\n",
	);
});

test("an assertion to *T for a type parameter checks the type arguments of a generic T", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Wrap[T any] struct{ V T }
type Pair[K comparable, V any] struct {
	K K
	V V
}
type IntM[T any] int

func assertPtrT[T any](x any) bool {
	_, ok := x.(*T)
	return ok
}

func nilPtrOf[T any]() any { var p *T; return p }

func mk[T any]() any { return &Wrap[T]{} }

func main() {
	fmt.Println(assertPtrT[Wrap[int]](any(&Wrap[string]{"a"})), assertPtrT[Wrap[string]](nilPtrOf[Wrap[int]]()), assertPtrT[IntM[int]](any(new(IntM[string]))), assertPtrT[IntM[string]](nilPtrOf[IntM[int]]()))
	fmt.Println(assertPtrT[Wrap[int]](any(&Wrap[int]{1})), assertPtrT[Wrap[int]](nilPtrOf[Wrap[int]]()), assertPtrT[IntM[int]](any(new(IntM[int]))), assertPtrT[IntM[string]](nilPtrOf[IntM[string]]()))
	fmt.Println(assertPtrT[Pair[int, string]](any(&Pair[int, string]{})), assertPtrT[Pair[int, string]](any(&Pair[int, int]{})), assertPtrT[Wrap[int]](mk[int]()), assertPtrT[Wrap[int]](mk[string]()))
}
`,
		"false false false false\ntrue true true true\ntrue false true false\n",
	);
});

test("generic defined slices, maps, arrays and anonymous structs boxed in generic code keep their type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type GS[T any] []T
type GM[T any] map[string]T
type GA[T any] [2]T

func bs[T any](v T) any  { return GS[T]{v} }
func bm[T any](v T) any  { return GM[T]{"k": v} }
func ba[T any](v T) any  { return GA[T]{v} }
func bst[T any](v T) any { return struct{ a T }{v} }

func as[V any](x any) bool { _, ok := x.(V); return ok }

func main() {
	_, a := bs(1).(GS[int])
	_, b := bm(1).(GM[int])
	_, c := ba(1).(GA[int])
	_, d := bst(1).(struct{ a int })
	_, a2 := bs(1).(GS[string])
	_, b2 := bm(1).(GM[string])
	_, c2 := ba(1).(GA[string])
	_, d2 := bst(1).(struct{ a string })
	fmt.Println(a, b, c, d, a2, b2, c2, d2)
	fmt.Printf("%T %T %T %T %v\\n", bs(1), bm(1), ba(1), bst(1), ba(2))
	fmt.Println(as[GS[int]](GS[int]{}), as[GS[int]](GS[string]{}), as[GS[int]](bs(1)), as[GS[int]](bs("s")), as[GA[int]](GA[int]{}), as[GA[int]](GA[string]{}))
}
`,
		"true true true true false false false false\nmain.GS[int] main.GM[int] main.GA[int] struct { a int } [2 0]\ntrue false true false true false\n",
	);
});

test("a defined pointer type over a struct pointer keeps its type in an any", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ X int }
type GPtr[T any] *T
type SP *S
type W struct {
	P SP
	Q *S
}

func kind(x any) string {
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

func main() {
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
	fmt.Println(kind(sp), kind(spnil), kind(&s), kind(GPtr[S](&s)))
	v := any(sp).(SP)
	v.X = 5
	fmt.Println(s.X, any(sp))
	w := W{sp, &s}
	fmt.Println(fmt.Sprintf("%v", w.P) == fmt.Sprintf("%v", w.Q), fmt.Sprintf("%p", sp) == fmt.Sprintf("%p", &s))
}
`,
		"true false false\nmain.GPtr[main.S]\nfalse false false true false true\nSP SP *S GPtr[S]\n5 &{5}\ntrue true\n",
	);
});

test("struct field names and tags spelled like byte, rune or any are not type names", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type G[T any] struct{ V T }

func as[V any](x any) bool { _, ok := x.(V); return ok }

func main() {
	var y any = G[struct{ byte int }]{}
	_, ok := y.(G[struct{ uint8 int }])
	_, ok2 := y.(G[struct{ byte int }])
	var z any = G[struct{ X int \`json:"any"\` }]{}
	_, ok3 := z.(G[struct{ X int \`json:"interface {}"\` }])
	fmt.Println(ok, ok2, ok3)
	fmt.Println(as[struct{ rune rune }](struct{ rune int32 }{}), as[struct{ uint8 int }](struct{ byte int }{}), as[G[uint8]](G[byte]{}), as[G[interface{}]](G[any]{}))
}
`,
		"false true false\ntrue false true true\n",
	);
});

test("a defined pointer type prints the address of the pointer it holds", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"strings"
)

type S struct{ X int }
type SP *S
type IntPtr *int
type W struct {
	P SP
	Q *S
}
type V struct {
	P IntPtr
	Q *int
}

func same(s string) bool {
	f := strings.Fields(strings.Trim(s, "{}"))
	return f[0] == f[1]
}

func main() {
	s := &S{1}
	n := 3
	fmt.Println(same(fmt.Sprintf("%v", W{s, s})), same(fmt.Sprintf("%v", V{&n, &n})))
	fmt.Println(fmt.Sprintf("%p", SP(s)) == fmt.Sprintf("%p", s), fmt.Sprintf("%v", IntPtr(&n)) == fmt.Sprintf("%v", &n))
}
`,
		"true true\ntrue true\n",
	);
});

test("an assertion to a type argument checks pointers, anonymous structs and defined composites like a direct assertion", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type GS[T any] []T
type GM[T any] map[string]T
type GA[T any] [2]T
type GF[T any] func(T) T
type MySlice []int
type MyFunc func(int) int
type MyMap map[string]int
type MyArr [2]int
type MyInt int
type G[T any] struct{ V T }
type S struct{ X int }

func (MyInt) M() {}

func as[V any](x any) bool { _, ok := x.(V); return ok }

func wrapPtr[T any](x any) bool     { return as[*T](x) }
func wrapPtrPtr[T any](x any) bool  { return as[**T](x) }
func wrapAnon[T any](x any) bool    { return as[struct{ a T }](x) }
func wrapAnonPtr[T any](x any) bool { return as[*struct{ a T }](x) }
func wrapSlice[T any](x any) bool   { return as[[]*T](x) }
func wrapMap[T any](x any) bool     { return as[map[string]*T](x) }
func wrapFunc[T any](x any) bool    { return as[func(T) *T](x) }
func wrapArr[T any](x any) bool     { return as[[2]*T](x) }
func wrapGS[T any](x any) bool      { return as[*GS[T]](x) }
func wrapGSv[T any](x any) bool     { return as[GS[T]](x) }
func wrapG[T any](x any) bool       { return as[*G[T]](x) }
func wrapIface[T any](x any) bool   { return as[interface{ M() }](x) }

func main() {
	fmt.Println(wrapPtr[string](any(new(int))), wrapPtr[int](any(new(int))), wrapPtr[S](any(&S{})), wrapPtr[S](any(new(int))), wrapPtr[MyInt](any(new(int))), wrapPtr[MyInt](any(new(MyInt))), wrapPtr[G[int]](any(&G[string]{})), wrapPtr[G[int]](any(&G[int]{})))
	fmt.Println(wrapPtrPtr[int](any(new(*int))), wrapPtrPtr[string](any(new(*int))))
	fmt.Println(as[struct{ byte }](struct{ uint8 }{}), as[G[struct{ byte }]](G[struct{ uint8 }]{}), as[struct{ byte }](struct{ byte }{}), as[*struct{ byte }](&struct{ uint8 }{}))
	fmt.Println(as[*GS[int]](any(new(GS[string]))), as[*GM[int]](any(new(GM[string]))), as[*GA[int]](any(new(GA[string]))), as[*GF[int]](any(new(GF[string]))), as[*MySlice](any(new([]int))), as[*MyFunc](any(new(func(int) int))), as[*MyMap](any(new(map[string]int))), as[*MyArr](any(new([2]int))))
	fmt.Println(as[*GS[int]](any(new(GS[int]))), as[*GM[int]](any(new(GM[int]))), as[*GA[int]](any(new(GA[int]))), as[*GF[int]](any(new(GF[int]))), as[*MySlice](any(new(MySlice))), as[*MyFunc](any(new(MyFunc))), as[*MyMap](any(new(MyMap))), as[*MyArr](any(new(MyArr))))
	fmt.Println(wrapAnon[int](any(struct{ a int }{1})), wrapAnon[string](any(struct{ a int }{1})), wrapAnonPtr[int](any(&struct{ a int }{1})), wrapAnonPtr[string](any(&struct{ a int }{1})))
	fmt.Println(wrapSlice[int](any([]*int{})), wrapSlice[string](any([]*int{})), wrapMap[int](any(map[string]*int{})), wrapMap[string](any(map[string]*int{})), wrapFunc[int](any(func(int) *int { return nil })), wrapFunc[string](any(func(int) *int { return nil })), wrapArr[int](any([2]*int{})), wrapArr[string](any([2]*int{})))
	fmt.Println(wrapGS[int](any(new(GS[int]))), wrapGS[string](any(new(GS[int]))), wrapGSv[int](any(GS[int]{})), wrapGSv[string](any(GS[int]{})), wrapG[int](any(&G[int]{})), wrapG[string](any(&G[int]{})))
	fmt.Println(wrapIface[int](any(MyInt(1))), wrapIface[int](any(1)))
	fmt.Println(as[*MyInt](any(new(MyInt))), as[*MyInt](any(new(int))), as[*S](any(&S{})), as[*S](any(&G[int]{})), as[*G[int]](any(&G[int]{})), as[*G[int]](any(&G[string]{})), as[**int](any(new(*int))), as[**int](any(new(*string))))
}
`,
		"false true true false false true false true\ntrue false\nfalse false true false\nfalse false false false false false false false\ntrue true true true true true true true\ntrue false true false\ntrue false true false true false true false\ntrue false true false true false\ntrue false\ntrue false true false true false true false\n",
	);
});

section("Interface equality by type key");

test("NaN complex values in an any are never equal, even to themselves (F49)", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

func main() {
	c := complex(math.NaN(), 0)
	na := any(c)
	nan := any(complex(math.NaN(), 1))
	one := any(complex(1, 2))
	fmt.Println(na == na, na == nan, nan == na, na != na, one == one, one != one)
}
`,
		"false false false true true false\n",
	);
});

test("a pointer to a {re, im} struct in an any equals itself, a NaN in it too", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type C struct{ re, im float64 }
type SA struct{ X any }

func eq[T comparable](a, b T) bool { return a == b }

func main() {
	p := &struct{ re, im float64 }{math.NaN(), 0}
	p32 := &struct{ re, im float32 }{float32(math.NaN()), 0}
	pc := &C{math.NaN(), 0}
	fmt.Println(any(p) == any(p), any(p) != any(p), any(p32) == any(p32), any(pc) == any(pc))
	fmt.Println(eq[any](p, p), eq(p, p), any(SA{p}) == any(SA{p}), any([1]any{p}) == any([1]any{p}))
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
`,
		"true false true true\ntrue true true true\nmatched\nfalse true\n",
	);
});

test("a pointer to an anonymous struct compares by address inside arrays, structs and type parameters", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type S struct{ A [1]*struct{ re, im float64 } }
type SP struct{ P *struct{ re, im float64 } }

func eq[T comparable](a, b T) bool { return a == b }

func addr[T any](v T) *T { return &v }

func main() {
	p := &struct{ re, im float64 }{math.NaN(), 0}
	a := [1]*struct{ re, im float64 }{p}
	var ia any = a
	fmt.Println(a == a, a != a, ia == ia, any(a) == any(a), eq(a, a))
	s := S{A: a}
	var is any = s
	fmt.Println(s == s, is == is, eq(s, s))
	aa := [1][1]*struct{ re, im float64 }{{p}}
	as := [1]SP{{P: p}}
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
	fmt.Println([1]*struct{ re, im float32 }{p32} == [1]*struct{ re, im float32 }{p32}, any([1]*struct{ re, im any }{pa}) == any([1]*struct{ re, im any }{pa}), eq(am, am))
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
	g := addr(struct{ re, im float64 }{math.NaN(), 0})
	fmt.Println([1]*struct{ re, im float64 }{q} == [1]*struct{ re, im float64 }{q}, [1]*struct{ re, im float64 }{&v} == [1]*struct{ re, im float64 }{&v}, [1]*struct{ re, im float64 }{ps[0]} == [1]*struct{ re, im float64 }{ps[0]}, [1]*struct{ re, im float64 }{g} == [1]*struct{ re, im float64 }{g})
}
`,
		"true false true true true\ntrue true true\ntrue true true true\ntrue true true\nmatched\ntrue\ntrue true true true\n",
	);
});

test("a defined pointer type compares by address, held in an any or an array too", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type T struct{ X float64 }
type P *struct{ re, im float64 }
type PX *struct{ x float64 }
type PT *T
type PA *[2]float64
type PC *complex128
type M int

func (m *M) F() {}

func eq[V comparable](a, b V) bool { return a == b }

func main() {
	var p P = &struct{ re, im float64 }{math.NaN(), 0}
	var ip any = p
	a := [1]P{p}
	var ia any = a
	fmt.Println(p == p, ip == ip, ip != ip, a == a, ia == ia)
	var x PX = &struct{ x float64 }{math.NaN()}
	var t PT = &T{math.NaN()}
	var pa PA = &[2]float64{math.NaN(), 0}
	c := complex(math.NaN(), 0)
	var pc PC = &c
	fmt.Println(any(x) == any(x), any([1]PT{t}) == any([1]PT{t}), any(pa) == any(pa), any([1]PA{pa}) == any([1]PA{pa}), any(pc) == any(pc), any(struct{ I any }{x}) == any(struct{ I any }{x}))
	var p1 P = &struct{ re, im float64 }{1, 2}
	var p2 P = &struct{ re, im float64 }{1, 2}
	var t1 PT = &T{1}
	var t2 PT = &T{1}
	m1, m2 := M(1), M(1)
	fmt.Println(any(p1) == any(p2), any(t1) == any(t2), any(&m1) == any(&m2), any(&m1) == any(&m1), eq(any(p1), any(p2)))
}
`,
		"true true false true true\ntrue true true true true true\nfalse false false true false\n",
	);
});

test("a boxed defined complex type compares by value (F129)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MyC complex128
type OtherC complex128

func main() {
	fmt.Println(any(MyC(1+2i)) == any(MyC(1+2i)), any(MyC(1+2i)) == any(MyC(2+2i)), any(MyC(1+2i)) == any(OtherC(1+2i)), any(MyC(1+2i)) == any(1+2i))
}
`,
		"true false false false\n",
	);
});

test("NaN inside a boxed struct or array value is unequal to itself (S-eq1)", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type S struct{ X float64 }
type Z struct{ X float64 }

func main() {
	s := any(S{math.NaN()})
	a := any([1]float64{math.NaN()})
	ok := any(S{1})
	fmt.Println(s == s, a == a, s != s, ok == ok, ok == any(S{1}), ok == any(Z{1}), any([1]float64{2}) == any([1]float64{2}))
}
`,
		"false false true true true false true\n",
	);
});

test("generic named, typed nil and named pointer boxes compare through == and != (F133, F134, F135)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type IntM[T any] int
type Wrap[T any] struct{ v T }
type IntPtr *int

func main() {
	var np IntPtr
	fmt.Println(any(IntM[int](7)) == any(IntM[string](7)), any(IntM[int](7)) != any(IntM[string](7)), any(IntM[int](7)) == any(IntM[int](7)))
	fmt.Println(any((*Wrap[int])(nil)) == any((*Wrap[string])(nil)), any((*Wrap[int])(nil)) == any((*Wrap[int])(nil)))
	fmt.Println(any(np) == nil, any(np) != nil, any(np) == any(IntPtr(nil)), any(np) == any((*int)(nil)))
}
`,
		"false true true\nfalse true\nfalse true true false\n",
	);
});

test("comparing uncomparable dynamic types in an any panics with Go's text (F114, S-eq2)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type GF[T any] func(T)
type S struct{ X []int }

func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func main() {
	var f1, f2 any = GF[int](nil), GF[int](nil)
	try(func() { fmt.Println(f1 == f2) })
	try(func() { fmt.Println(f1 == f1) })
	s := any([]int{1})
	m := any(map[int]int{})
	st := any(S{})
	try(func() { fmt.Println(s == s) })
	try(func() { fmt.Println(m == m) })
	try(func() { fmt.Println(st == st) })
	try(func() { fmt.Println(s == any(1)) })
	try(func() { fmt.Println(st != st) })
	try(func() { fmt.Println(any([]int{1}) == any(2)) })
}
`,
		"runtime error: comparing uncomparable type main.GF[int]\nruntime error: comparing uncomparable type main.GF[int]\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type map[int]int\nruntime error: comparing uncomparable type main.S\nfalse\n<nil>\nruntime error: comparing uncomparable type main.S\nfalse\n<nil>\n",
	);
});

test("hashing a defined func type in an any map panics (F111)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type F func()
type GF[T any] func(T)

func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func main() {
	m := map[any]int{}
	var af any = F(nil)
	var gf any = GF[int](nil)
	try(func() { m[af] = 1 })
	try(func() { m[gf] = 1 })
	fmt.Println(len(m))
}
`,
		"runtime error: hash of unhashable type main.F\nruntime error: hash of unhashable type main.GF[int]\n0\n",
	);
});

test("interface equality siblings: nested iface fields, generic values, pointers, type-parameter ==", async () => {
	await assertJsTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type G[T any] struct{ v T }
type GS[T any] []T
type GM[T any] map[string]T
type S struct{ X any }
type P struct{ x float64 }

func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func eq[T comparable](a, b T) bool { return a == b }

func main() {
	fn := func() {}
	fn2 := func() {}
	try(func() { fmt.Println(any(fn) == any(fn2)) })
	try(func() { fmt.Println(any(S{[]int{1}}) == any(S{[]int{1}})) })
	try(func() { fmt.Println(any(S{1}) == any(S{1}), any(S{1}) == any(S{2}), any(S{"a"}) == any(S{1})) })
	try(func() { fmt.Println(any(G[int]{1}) == any(G[string]{"a"}), any(G[int]{1}) == any(G[int]{1}), any(G[int]{1}) == any(G[int]{2})) })
	try(func() { fmt.Println(any(GS[int]{1}) == any(GS[int]{1})) })
	try(func() { fmt.Println(any(GM[int]{}) == any(GM[int]{})) })
	try(func() { fmt.Println(any(GS[int]{1}) == any(GS[string]{"a"})) })
	x := [2]float64{1, 2}
	y := [2]float64{1, 2}
	try(func() { fmt.Println(any(&x) == any(&x), any(&x) == any(&y), any(x) == any(y)) })
	p := &P{1}
	try(func() { fmt.Println(any(p) == any(p), any(p) == any(&P{1}), any(*p) == any(P{1})) })
	n := any([2]P{{math.NaN()}, {1}})
	try(func() { fmt.Println(n == n) })
	sn := any(S{math.NaN()})
	try(func() { fmt.Println(eq[any](sn, sn)) })
	try(func() { fmt.Println(eq[any](any(1), any(1)), eq[any](any([]int{1}), any([]int{1}))) })
	var e1, e2 error
	fmt.Println(e1 == e2)
	switch sn {
	case sn:
		fmt.Println("matched")
	default:
		fmt.Println("nomatch")
	}
	try(func() { fmt.Println(any(map[int]int{}) == any(map[string]int{})) })
}
`,
		"runtime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type []int\ntrue false false\n<nil>\nfalse true false\n<nil>\nruntime error: comparing uncomparable type main.GS[int]\nruntime error: comparing uncomparable type main.GM[int]\nfalse\n<nil>\ntrue false true\n<nil>\ntrue false true\n<nil>\nfalse\n<nil>\nfalse\n<nil>\nruntime error: comparing uncomparable type []int\ntrue\nnomatch\nfalse\n<nil>\n",
	);
});

test("NaN nested in a struct, array or interface value is unequal to itself, behind a pointer it is not (S-eq1)", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type SAny struct{ X any }
type SN struct{ X float64 }
type MyCArr [1]complex128
type P struct{ x float64 }
type SP struct{ P *P }

func eq[T comparable](a, b T) bool { return a == b }

func main() {
	c := complex(math.NaN(), 0)
	ac := any([1]complex128{c})
	sa := any(SAny{c})
	aa := any([1]any{c})
	as := any([1]struct{ X float64 }{{math.NaN()}})
	mc := any(MyCArr{c})
	fmt.Println(ac == ac, sa == sa, aa == aa, as == as, mc == mc, ac != ac)
	sn := SN{math.NaN()}
	arr := [1]SN{sn}
	fmt.Println(sn == sn, sn != sn, arr == arr, eq(sn, sn), eq(arr, arr), eq(SN{1}, SN{1}))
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
`,
		"false false false false false true\nfalse true false false false true\nno match\ntrue true true true\n",
	);
});

test("anonymous struct types in an any differ by field types and tags", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type S struct{ X float64 }

func main() {
	fmt.Println(any(struct{ X int }{1}) == any(struct{ X any }{1}), any(struct{ X int }{1}) == any(struct{ X float64 }{1}))
	fmt.Println(any(struct {
		X int \`json:"a"\`
	}{1}) == any(struct {
		X int \`json:"b"\`
	}{1}), any(struct{ X int }{1}) == any(struct{ X int }{1}), any(struct{ X int }{1}) != any(struct{ X int }{2}))
	fmt.Println(any(struct{ X []int }{}) == any(struct{ X any }{}), any(S{1}) == any(struct{ X float64 }{1}))
}
`,
		"false false\nfalse true true\nfalse false\n",
	);
});

test("every uncomparable dynamic type panics in ==, a func held in an any or an interface field too (F114, S-eq2)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type F func()
type GF[T any] func(T)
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

func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func eq[T comparable](a, b T) bool { return a == b }
func gen[T any](v T) any         { return G[T]{v} }

func main() {
	fn1, fn2 := func() {}, func() {}
	try(func() { fmt.Println(any(fn1) == any(fn1)) })
	try(func() { fmt.Println(any(F(fn1)) == any(F(fn1))) })
	try(func() { fmt.Println(any(GF[int](func(int) {})) != any(GF[int](nil))) })
	try(func() { fmt.Println(any(SAny{fn1}) == any(SAny{fn2})) })
	try(func() { fmt.Println(any(SAny{fn1}) == any(SAny{fn1})) })
	try(func() { fmt.Println(eq[any](any(fn1), any(fn1))) })
	try(func() { fmt.Println(any(GB[int]{}) == any(GB[int]{})) })
	try(func() { fmt.Println(any(G[[]int]{}) == any(G[[]int]{})) })
	try(func() { fmt.Println(any(G[US]{}) == any(G[US]{})) })
	try(func() { fmt.Println(gen([]int{}) == gen([]int{})) })
	try(func() { fmt.Println(any(G[int]{1}) == any(G[int]{1}), gen(1) == gen(2)) })
	try(func() { fmt.Println(any(GA[int]{}) == any(GA[int]{})) })
	try(func() { fmt.Println(any(GA2[[]int]{}) == any(GA2[[]int]{})) })
	try(func() { fmt.Println(any(GA2[int]{}) == any(GA2[int]{})) })
	try(func() { fmt.Println(any(MS(nil)) == any(MS(nil))) })
	try(func() { fmt.Println(any(MM(nil)) == any(MM(nil))) })
	try(func() { fmt.Println(any(MF(nil)) == any(MF(nil))) })
	try(func() { fmt.Println(any([2][]int{}) == any([2][]int{})) })
	try(func() { fmt.Println(any([2]func(){}) == any([2]func(){})) })
	try(func() { fmt.Println(any([2]map[int]int{}) == any([2]map[int]int{})) })
	try(func() { fmt.Println(any([2]US{}) == any([2]US{})) })
	try(func() { fmt.Println(any(struct{ X []int }{}) == any(struct{ X []int }{})) })
	try(func() { fmt.Println(any(struct{ F func() }{}) == any(struct{ F func() }{})) })
	u := &US{}
	try(func() { fmt.Println(any(u) == any(u), any(u) == any(&US{}), any(US{}) == any(u)) })
	s1, s2 := SAny{[]int{1}}, SAny{[]int{1}}
	try(func() { fmt.Println(s1 == s2) })
	try(func() { fmt.Println(s1 == s1) })
	try(func() { fmt.Println(s1 != SAny{1}) })
	try(func() {
		switch s1 {
		case s1:
			fmt.Println("matched")
		}
	})
}
`,
		"runtime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type main.F\nruntime error: comparing uncomparable type main.GF[int]\nruntime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type func()\nruntime error: comparing uncomparable type main.GB[int]\nruntime error: comparing uncomparable type main.G[[]int]\nruntime error: comparing uncomparable type main.G[main.US]\nruntime error: comparing uncomparable type main.G[[]int]\ntrue false\n<nil>\nruntime error: comparing uncomparable type main.GA[int]\nruntime error: comparing uncomparable type main.GA2[[]int]\ntrue\n<nil>\nruntime error: comparing uncomparable type main.MS\nruntime error: comparing uncomparable type main.MM\nruntime error: comparing uncomparable type main.MF\nruntime error: comparing uncomparable type [2][]int\nruntime error: comparing uncomparable type [2]func()\nruntime error: comparing uncomparable type [2]map[int]int\nruntime error: comparing uncomparable type [2]main.US\nruntime error: comparing uncomparable type struct { X []int }\nruntime error: comparing uncomparable type struct { F func() }\ntrue false false\n<nil>\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type []int\ntrue\n<nil>\nruntime error: comparing uncomparable type []int\n",
	);
});

test("every unhashable dynamic type panics as an any map key; a pointer to one is a key (F111)", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type F func()
type GF[T any] func(T)
type SAny struct{ X any }
type GB[T any] struct{ s []T }
type G[T any] struct{ x T }
type GA[T any] [2][]T
type MS []int
type US struct{ X []int }

func (MS) M() {}

func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func main() {
	m := map[any]int{}
	try(func() { m[any(F(func() {}))] = 1 })
	try(func() { m[any(GF[int](func(int) {}))] = 1 })
	try(func() { m[any(func() {})] = 1 })
	try(func() { m[any(MS(nil))] = 1 })
	try(func() { m[any(GB[int]{})] = 1 })
	try(func() { m[any(G[[]int]{})] = 1 })
	try(func() { m[any(GA[int]{})] = 1 })
	try(func() { m[any([2][]int{})] = 1 })
	try(func() { m[any(struct{ X []int }{})] = 1 })
	try(func() { m[any(SAny{[]int{}})] = 1 })
	try(func() { m[any([1]any{map[int]int{}})] = 1 })
	u := &US{}
	m[any(u)] = 1
	m[any(G[int]{1})] = 2
	m[any([2]int{})] = 3
	m[any(struct{ X int }{})] = 4
	m[any(SAny{1})] = 5
	fmt.Println(len(m), m[any(u)], m[any(G[int]{1})], m[any(SAny{1})])
}
`,
		"runtime error: hash of unhashable type main.F\nruntime error: hash of unhashable type main.GF[int]\nruntime error: hash of unhashable type func()\nruntime error: hash of unhashable type main.MS\nruntime error: hash of unhashable type main.GB[int]\nruntime error: hash of unhashable type main.G[[]int]\nruntime error: hash of unhashable type main.GA[int]\nruntime error: hash of unhashable type [2][]int\nruntime error: hash of unhashable type struct { X []int }\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type map[int]int\n5 1 2 5\n",
	);
});

test("NaN or an uncomparable value reached through a type parameter makes a struct or array unequal to itself, or panics", async () => {
	await assertJsTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type SN struct{ X float64 }
type G[T any] struct{ V T }
type P struct{ X float64 }

func eqBox[T comparable](x T) bool { a := G[T]{x}; return a == a }
func neBox[T comparable](x T) bool { a := G[T]{x}; return a != a }
func eqArr[T comparable](x T) bool { a := [1][1]T{{x}}; return a == a }
func eqPtr[T comparable](x T) bool { a := G[*T]{&x}; return a == a }
func swBox[T comparable](x T) bool {
	a := G[T]{x}
	switch a {
	case a:
		return true
	}
	return false
}

func try(f func() bool) {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(r)
		}
	}()
	fmt.Println(f())
}

func main() {
	nan := math.NaN()
	try(func() bool { return eqBox(nan) })
	try(func() bool { return neBox(nan) })
	try(func() bool { return eqBox(SN{nan}) })
	try(func() bool { return eqArr(SN{nan}) })
	try(func() bool { return swBox(nan) })
	try(func() bool { return eqBox(1) && eqArr(SN{1}) && swBox("a") })
	try(func() bool { return eqPtr(nan) && eqPtr(P{nan}) })
	try(func() bool { return eqBox[any]([]int{1}) })
	try(func() bool { return swBox[any]([]int{1}) })
	try(func() bool { return eqArr[any](map[int]int{}) })
}
`,
		"false\ntrue\nfalse\nfalse\nfalse\ntrue\ntrue\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type []int\nruntime error: comparing uncomparable type map[int]int\n",
	);
});

test("a boxed defined type with methods or a struct nested at any depth inside an interface field compares by value", async () => {
	await assertJsTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type SN struct{ X float64 }
type SAny struct{ X any }
type Outer struct{ In SN }
type Outer2 struct{ O Outer }
type P struct{ X float64 }
type W struct{ P *P }
type MF64 float64
type MC128 complex128
type MA [1]float64

func (MF64) M()  {}
func (MC128) M() {}
func (MA) M()    {}

func eq[T comparable](a, b T) bool { return a == b }

func main() {
	nan := math.NaN()
	smf := SAny{MF64(nan)}
	smc := SAny{MC128(complex(nan, 0))}
	sma := SAny{MA{nan}}
	fmt.Println(smf == smf, smf != smf, smc == smc, sma == sma)
	so2 := SAny{Outer2{Outer{SN{nan}}}}
	ao2 := [1]any{Outer2{Outer{SN{nan}}}}
	fmt.Println(so2 == so2, any(so2) == any(so2), ao2 == ao2, any(ao2) == any(ao2), eq(so2, so2))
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
	// Pointers stay compared by identity, equal values stay equal.
	w := W{&P{nan}}
	sw := SAny{w}
	pf := MF64(nan)
	sp := SAny{&pf}
	fmt.Println(sw == sw, [1]any{w} == [1]any{w}, any([1]W{w}) == any([1]W{w}), sp == sp)
	fmt.Println(SAny{Outer2{Outer{SN{1}}}} == SAny{Outer2{Outer{SN{1}}}}, SAny{Outer2{Outer{SN{1}}}} == SAny{Outer2{Outer{SN{2}}}}, SAny{MF64(1)} == SAny{MF64(1)})
}
`,
		"false true false false\nfalse false false false false\nfalse false false\nno match\ntrue true true true\ntrue false true\n",
	);
});

test("a boxed defined array type with methods holding structs compares by value, also with itself", async () => {
	await assertJsTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type SN struct{ X float64 }
type MA2 [1]SN

func (MA2) M() {}

type MA3 [1][1]float64

func (MA3) M() {}

type P struct{ X float64 }
type MAP [1]*P

func (MAP) M() {}

type GA[T any] [1]T

func (g GA[T]) M() {}

type MS string

func (MS) M() {}

type MF float64

func (MF) M()  {}
func (*MF) N() {}

type MC complex128

func (MC) M() {}

type SAny struct{ X any }

func main() {
	nan := math.NaN()
	x := any(MA2{{nan}})
	y := SAny{MA2{{nan}}}
	z := any(MA3{{nan}})
	p := any(MAP{&P{nan}})
	fmt.Println(x == x, y == y, z == z, p == p)
	g := any(GA[SN]{{nan}})
	g1 := any(GA[SN]{{1}})
	fmt.Println(g == g, g1 == g1, g1 == any(GA[SN]{{1}}), g1 == any(GA[SN]{{2}}), any(GA[int]{1}) == any(GA[int]{1}))
	fmt.Println(any(MS("a")) == any(MS("a")), any(MS("a")) == any(MS("b")), any(MF(1)) == any(MF(1)), any(MF(nan)) == any(MF(nan)))
	m := MF(nan)
	pm := &m
	fmt.Println(any(pm) == any(pm), any(MC(complex(1, 2))) == any(MC(complex(1, 2))), any(MA2{{1}}) == any(MA2{{1}}), any(MA2{{1}}) == any(MA2{{2}}))
}
`,
		"false false false true\nfalse true true false true\ntrue false true false\ntrue true true false\n",
	);
});

test("an uncomparable value nested inside an interface map key panics at any depth", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type SAny struct{ X any }
type OuterAny struct{ S SAny }
type O2 struct{ O OuterAny }
type G[T any] struct{ V T }

func try(k any) {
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

func main() {
	try(any([1]SAny{{[]int{}}}))
	try(any(O2{OuterAny{SAny{[]int{}}}}))
	try(any([1]struct{ X any }{{[]int{}}}))
	try(any([1][1]SAny{{{map[int]int{}}}}))
	try(any(SAny{SAny{[]int{}}}))
	var a struct{ A struct{ B struct{ X any } } }
	a.A.B.X = []int{}
	try(any(a))
	try(any(G[any]{[]int{}}))
	// A pointer to an unhashable value is a key; hashable nested values are keys.
	try(any(&SAny{[]int{}}))
	try(any([1]*SAny{{[]int{}}}))
	try(any(struct{ P *SAny }{&SAny{[]int{}}}))
	try(any(O2{OuterAny{SAny{1}}}))
	try(any([2]SAny{{1}, {"a"}}))
}
`,
		"runtime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type map[int]int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\n1 2\n1 2\n1 2\n1 2\n1 2\n",
	);
});

test("the panic of an uncomparable or unhashable type spells its Go type name", async () => {
	await assertJsTargetsOutput(
		`package main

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

func main() {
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
`,
		'runtime error: comparing uncomparable type struct { X main.MS }\nruntime error: comparing uncomparable type struct { X struct { Y []int } }\nruntime error: comparing uncomparable type func(main.SInt)\nruntime error: comparing uncomparable type []main.US\nruntime error: comparing uncomparable type map[main.US]main.MS\nruntime error: comparing uncomparable type func(main.US, ...main.SInt) (main.MS, error)\nruntime error: comparing uncomparable type struct { X main.MP }\nruntime error: comparing uncomparable type struct { X func(main.US) }\nruntime error: comparing uncomparable type struct { X []map[string][]*main.US }\nruntime error: comparing uncomparable type main.GF[main.US]\nruntime error: comparing uncomparable type struct { main.US; X []int "json:\\"x\\"" }\nruntime error: hash of unhashable type struct { X struct { Y []int } }\nruntime error: hash of unhashable type []main.US\n',
	);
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
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

func ptrSlice[T any](s []T) *T { return &s[0] }
func ptrSliceParen[T any](s []T) *T { return &(s[0]) }

func main() {
	s := []struct{ re, im float64 }{{math.NaN(), 0}}
	a := [1]*struct{ re, im float64 }{ptrSlice(s)}
	b := [1]*struct{ re, im float64 }{ptrSliceParen(s)}
	fmt.Println(a == a, any(a) == any(a), b == b, any(b) == any(b))
}
`,
		"true true true true\n",
	);
});

test("generic array of defined pointer type keeps pointer identity with NaN in any", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type M float64
type PM *M
type GA[T comparable] [1]T

func check[T comparable](x T) {
	a := [1]T{x}
	var ia any = a
	ga := GA[T]{x}
	fmt.Println(ia == ia, any(ga) == any(ga))
}

func main() {
	m := M(math.NaN())
	check[PM](PM(&m))
}
`,
		"true true\n",
	);
});

test("array of anonymous structs holding unmarked pointers to NaN is equal to itself in any", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

type M float64
type PM *M

func checkGen[T comparable](x T) bool {
	var i any = [1]struct{ X T }{{x}}
	return i == i
}

func main() {
	f := math.NaN()
	arr := [2]float64{math.NaN(), 0}
	c := complex(math.NaN(), 0)
	m := M(math.NaN())
	var i1 any = [1]struct{ X *float64 }{{&f}}
	var i2 any = [1]struct{ X *[2]float64 }{{&arr}}
	var i3 any = [1]struct{ X *complex128 }{{&c}}
	var i4 any = [1]struct{ X *M }{{&m}}
	var i5 any = [1]struct{ X PM }{{PM(&m)}}
	var iVal any = [1]struct{ X struct{ value float64 } }{{struct{ value float64 }{math.NaN()}}}
	fmt.Println(i1 == i1, i2 == i2, i3 == i3, i4 == i4, i5 == i5, checkGen(&f), checkGen(PM(&m)), iVal == iVal)
}
`,
		"true true true true true true true false\n",
	);
});

test("string starting with key-encoding prefix does not collide in map[any]", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	m := map[any]int{1: 2, "\x01number:1": 7, "\x01nil": 9, "\x01\x01x": 11}
	fmt.Println(len(m), m[1], m["\x01number:1"], m["\x01nil"], m["\x01\x01x"])
	found := 0
	for k, v := range m {
		if s, ok := k.(string); ok && s == "\x01number:1" {
			found = v
		}
	}
	fmt.Println(found)
}
`,
		"4 2 7 9 11\n7\n",
	);
});

test("pointer to boxed defined non-struct keys by target in map[any]", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type B[T any] int

func (b *B[T]) Inc() { *b++ }

func main() {
	x := B[int](5)
	y := B[int](5)
	var a, b, c any = &x, &x, &y
	m := map[any]int{a: 1}
	fmt.Println(m[b], m[c])
}
`,
		"1 0\n",
	);
});
