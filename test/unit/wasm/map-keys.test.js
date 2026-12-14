// GoFront test suite — WASM unhashable map key panics name the dynamic type

import { fileURLToPath } from "node:url";
import { FunctionEmitter } from "../../../src/backend/wasm/emit.js";
import { CompileError, InternalCompilerError } from "../../../src/compiler.js";
import {
	assert,
	assertWasmProgramOutput,
	compileWasm,
	lazyAllTargetsSuite,
	lazyOutputSuite,
	lazyProgramSuite,
	section,
	summarize,
	test,
} from "../helpers.js";

section("WASM unhashable map keys");

const keyPanic = (decls, key) => `package main

import "fmt"

${decls}

func try(k any) {
	defer func() { fmt.Println(recover()) }()
	m := map[any]int{}
	m[k] = 1
	fmt.Println("no panic")
}

func main() {
	try(${key})
}
`;

test("a func key names func()", async () => {
	await assertWasmProgramOutput(
		keyPanic("", "func() {}"),
		"runtime error: hash of unhashable type func()\n",
	);
});

test("a func key names its parameters and results", async () => {
	await assertWasmProgramOutput(
		keyPanic("", 'func(i int) (string, error) { return "", nil }'),
		"runtime error: hash of unhashable type func(int) (string, error)\n",
	);
});

const runMapKeysSuiteA = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"fmt"
)

type SSlice struct{ s []int }
type SA struct{ a int }
type L []int
type M map[string]int

func tryKeyPanic(k any) {
	defer func() { fmt.Println(recover()) }()
	m := map[any]int{}
	m[k] = 1
	fmt.Println("no panic")
}

func CasePanicStructSlice()  { tryKeyPanic(SSlice{}) }
func CasePanicDefinedSlice() { tryKeyPanic(L{1}) }
func CasePanicDefinedMap()   { tryKeyPanic(M{}) }
func CasePanicUnnamedMap()   { tryKeyPanic(map[string]int{}) }

func showM(v any) {
	switch x := v.(type) {
	case map[string]int:
		fmt.Println("plain", len(x))
	case M:
		fmt.Println("M", len(x), x["a"])
	}
}

func CaseDefinedMapInIface() {
	var v any = M{"a": 1}
	fmt.Printf("%v %T\\n", v, v)
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
	showM(v)
	showM(map[string]int{"b": 2})
	m := v.(M)
	m["c"] = 3
	fmt.Println(len(v.(M)))
	var n M
	var w any = n
	fmt.Println(w == nil, w.(M) == nil)
	fmt.Println(fmt.Sprintf("%p", v) == fmt.Sprintf("%p", m), fmt.Sprintf("%p", v) == fmt.Sprintf("%p", M{}))
}

func CaseHashableStructKey() {
	m := map[any]int{}
	m[SA{1}] = 7
	println(m[SA{1}], len(m))
}

func tryFnPanic(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func CaseDefinedSliceLitPanic() {
	m := map[any]int{}
	tryFnPanic(func() { m[L{1}] = 1 })
	tryFnPanic(func() { m[M{}] = 1 })
	var l L
	tryFnPanic(func() { m[l] = 1 })
	tryFnPanic(func() { m[[2]int{1, 2}] = 1 })
	tryFnPanic(func() { m["s"] = 2 })
	fmt.Println(len(m), m["s"])
}

type PChain struct{ X int }
type KChain [2]PChain
type KChain2 KChain

func CaseDefinedKeyChains() {
	m := map[KChain2]string{}
	m[KChain2{{1}, {2}}] = "a"
	m[KChain2{{1}, {2}}] += "b"
	m[KChain2{{2}, {1}}] = "c"
	println(len(m), m[KChain2{{1}, {2}}], m[KChain2{{2}, {1}}])
}

func CaseAnonStructArrayField() {
	a := struct {
		X int
		S string
		A [2]int
	}{1, "s", [2]int{3, 4}}
	m := map[struct {
		X int
		S string
		A [2]int
	}]int{a: 10}
	println(m[a])
	b := a
	b.A[1] = 5
	v, ok := m[b]
	println(v, ok, len(m))
	m[b] = 20
	println(m[a], m[b], len(m))
}

func CaseAnonStructVar() {
	m := map[struct{ X int }]int{}
	u := struct{ X int }{1}
	m[u] = 10
	println(m[u], m[struct{ X int }{1}], m[struct{ X int }{2}])
	delete(m, u)
	println(len(m))
}

type PEmb struct{ N int }

func CaseAnonStructEmbedded() {
	k := struct {
		PEmb
		M int
	}{PEmb{1}, 2}
	m := map[struct {
		PEmb
		M int
	}]int{k: 3}
	println(m[k], m[struct {
		PEmb
		M int
	}{PEmb{1}, 2}])
	k.N = 9
	_, ok := m[k]
	println(ok)
}

type PPtr struct{ S []int }

func CaseAnonStructPtrIdentity() {
	p := &PPtr{[]int{1}}
	k := struct{ *PPtr }{p}
	m := map[any]int{k: 7}
	println(m[k])
}

func main() {}
`);

const runMapKeysProgramSuite = lazyProgramSuite(`package main

type PArr struct{ X, Y int }

func CaseArrayKeysByValue() {
	m := map[any]int{}
	m[[2]int{1, 2}] = 1
	println(len(m), m[[2]int{1, 2}])
	a, b := 1, 2
	m[[2]int{a, b}]++
	k := [2]int{a, b}
	_, ok := m[[2]int{2, 1}]
	println(len(m), m[k], ok)
	n := map[any]int{}
	n[[2]string{"a", "b"}] = 3
	n[[1]int{5}] = 2
	n[5] = 3
	println(len(n), n[[1]int{5}], n[[2]string{"a", "b"}])
	delete(n, [1]int{5})
	println(len(n), n[5])
}

func CaseManyArrayKeys() {
	m := map[any]int{}
	for i := 0; i < 200; i++ {
		m[[2]int{i, i * 2}] = i
	}
	m[[1]PArr{{1, 2}}] = 7
	m[[2]float64{0, 1}] = 8
	m[[1]any{"x"}] = 9
	println(len(m), m[[2]int{150, 300}], m[[1]PArr{{1, 2}}], m[[2]float64{0, 1}], m[[1]any{"x"}])
}

func main() {}
`);

test("a struct key with a slice field names the struct", async () => {
	await runMapKeysSuiteA(
		"CasePanicStructSlice",
		"runtime error: hash of unhashable type main.SSlice\n",
	);
});

test("a defined slice key names the defined type", async () => {
	await runMapKeysSuiteA(
		"CasePanicDefinedSlice",
		"runtime error: hash of unhashable type main.L\n",
	);
});

test("a defined map key names the defined type", async () => {
	await runMapKeysSuiteA(
		"CasePanicDefinedMap",
		"runtime error: hash of unhashable type main.M\n",
	);
});

test("an unnamed map key names the map type", async () => {
	await runMapKeysSuiteA(
		"CasePanicUnnamedMap",
		"runtime error: hash of unhashable type map[string]int\n",
	);
});

test("a defined map in an interface keeps its type", async () => {
	await runMapKeysSuiteA(
		"CaseDefinedMapInIface",
		'map[a:1] main.M\n{"a":1} <nil>\nM 1 1\nplain 1\n2\nfalse true\ntrue false\n',
	);
});

test("a hashable struct key still works", async () => {
	await runMapKeysSuiteA("CaseHashableStructKey", "7 1\n");
});

test("a defined slice literal used directly as a key panics", async () => {
	await runMapKeysSuiteA(
		"CaseDefinedSliceLitPanic",
		"runtime error: hash of unhashable type main.L\nruntime error: hash of unhashable type main.M\nruntime error: hash of unhashable type main.L\n<nil>\n<nil>\n2 2\n",
	);
});

test("array keys of a map[any] are found again by value", async () => {
	await runMapKeysProgramSuite(
		"CaseArrayKeysByValue",
		"1 1\n1 2 false\n3 2 3\n2 3\n",
	);
});

test("many array keys of a map[any] hash by their elements", async () => {
	await runMapKeysProgramSuite("CaseManyArrayKeys", "203 150 7 8 9\n");
});

section("WASM map keys the backend cannot hash are user errors");

test("an unsupported map key type is a CompileError, not an internal error", () => {
	const original = FunctionEmitter.prototype._unsupportedMapKey;
	FunctionEmitter.prototype._unsupportedMapKey = () =>
		"map key type 'chan' is not supported on wasm";
	let err = null;
	try {
		compileWasm(`package main

func main() {
	var x int
	m := map[*int]int{}
	m[&x] = 1
}
`);
	} catch (e) {
		err = e;
	} finally {
		FunctionEmitter.prototype._unsupportedMapKey = original;
	}
	assert(
		err instanceof CompileError && !(err instanceof InternalCompilerError),
		`expected a user CompileError, got ${err?.name}: ${err?.message}`,
	);
	assert(
		!err.message.includes("internal compiler error"),
		`message: ${err.message}`,
	);
	assert(
		err.message.includes("map key type 'chan' is not supported on wasm"),
		`message: ${err.message}`,
	);
});

section("WASM map keys — defined key chains");

test("defined array and struct key chains behave like Go", async () => {
	await runMapKeysSuiteA("CaseDefinedKeyChains", "2 ab c\n");
});

section("WASM anonymous struct map keys");

test("an anonymous struct with an array field is a map key", async () => {
	await runMapKeysSuiteA(
		"CaseAnonStructArrayField",
		"10\n0 false 1\n10 20 2\n",
	);
});

test("an anonymous struct key set and read through a variable", async () => {
	await runMapKeysSuiteA("CaseAnonStructVar", "10 10 0\n0\n");
});

test("an anonymous struct with an embedded field is a map key", async () => {
	await runMapKeysSuiteA("CaseAnonStructEmbedded", "3 3\nfalse\n");
});

test("an anonymous struct key keeps its identity inside map[any]", async () => {
	await runMapKeysSuiteA("CaseAnonStructPtrIdentity", "7\n");
});

section("WASM map keys that hold interfaces");

const runIfaceKeysNoFmtSuite = lazyProgramSuite(`package main

type I interface{ M() int }
type AI struct{ v int }

func (a AI) M() int { return a.v }

type KI struct{ A any }

func putIface[K comparable](m map[K]int, k K, v int) { m[k] = v }

func CaseMap2Any() {
	m := map[[2]any]int{}
	m[[2]any{1, "a"}] = 3
	m[[2]any{1, "a"}] += 4
	println(m[[2]any{1, "a"}], len(m))
}

func CaseMap1x2Any() {
	m := map[[1][2]any]int{}
	m[[1][2]any{{1, 2}}] = 5
	println(m[[1][2]any{{1, 2}}], m[[1][2]any{{2, 1}}])
}

func CaseMap1I() {
	m := map[[1]I]int{}
	m[[1]I{AI{1}}] = 6
	println(m[[1]I{AI{1}}], m[[1]I{AI{2}}])
}

func CaseMapStructA() {
	m := map[struct{ A any }]int{}
	m[struct{ A any }{1}] = 8
	println(m[struct{ A any }{1}], m[struct{ A any }{2}])
}

func CaseMapKI() {
	m := map[KI]int{}
	m[KI{"x"}] = 9
	println(m[KI{"x"}], m[KI{"y"}])
}

func CasePut2Any() {
	m := map[[2]any]int{}
	putIface(m, [2]any{1, 2}, 4)
	println(m[[2]any{1, 2}])
}

func CaseControlAny() {
	m := map[any]int{}
	m[1] = 2
	println(m[1])
}

func main() {}
`);

const runIfaceKeysWithFmtSuite = lazyProgramSuite(`package main

import "fmt"

var _ = fmt.Sprint

type I interface{ M() int }
type AI struct{ v int }

func (a AI) M() int { return a.v }

type KI struct{ A any }

func putIface[K comparable](m map[K]int, k K, v int) { m[k] = v }

func CaseMap2Any() {
	m := map[[2]any]int{}
	m[[2]any{1, "a"}] = 3
	m[[2]any{1, "a"}] += 4
	println(m[[2]any{1, "a"}], len(m))
}

func CaseMap1x2Any() {
	m := map[[1][2]any]int{}
	m[[1][2]any{{1, 2}}] = 5
	println(m[[1][2]any{{1, 2}}], m[[1][2]any{{2, 1}}])
}

func CaseMap1I() {
	m := map[[1]I]int{}
	m[[1]I{AI{1}}] = 6
	println(m[[1]I{AI{1}}], m[[1]I{AI{2}}])
}

func CaseMapStructA() {
	m := map[struct{ A any }]int{}
	m[struct{ A any }{1}] = 8
	println(m[struct{ A any }{1}], m[struct{ A any }{2}])
}

func CaseMapKI() {
	m := map[KI]int{}
	m[KI{"x"}] = 9
	println(m[KI{"x"}], m[KI{"y"}])
}

func CasePut2Any() {
	m := map[[2]any]int{}
	putIface(m, [2]any{1, 2}, 4)
	println(m[[2]any{1, 2}])
}

func CaseControlAny() {
	m := map[any]int{}
	m[1] = 2
	println(m[1])
}

func main() {}
`);

const interfaceKeyCases = [
	["map[[2]any]int", "CaseMap2Any", "7 1\n"],
	["map[[1][2]any]int", "CaseMap1x2Any", "5 0\n"],
	["map[[1]I]int", "CaseMap1I", "6 0\n"],
	["map[struct{ A any }]int", "CaseMapStructA", "8 0\n"],
	["map[K]int with K struct{ A any }", "CaseMapKI", "9 0\n"],
	["generic put with a [2]any key", "CasePut2Any", "4\n"],
	["control: map[any]int", "CaseControlAny", "2\n"],
];

for (const [name, fnName, want] of interfaceKeyCases) {
	test(`${name} without fmt`, async () => {
		await runIfaceKeysNoFmtSuite(fnName, want);
	});
	test(`${name} with fmt`, async () => {
		await runIfaceKeysWithFmtSuite(fnName, want);
	});
}

section("Map keys encode their type and value");

const runMapKeysSuiteB = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"math"
	"sort"
)

type P struct{ A int }
type E struct{ P }
type N struct{ P P }

func CaseF25() {
	m := map[any]int{}
	m[struct{ P }{P{1}}] = 10
	m[struct{ P P }{P{1}}] = 20
	m[struct{ P }{P{1}}] += 0
	println(len(m))
	a, b := struct{ P }{P{1}}, struct{ P P }{P{1}}
	m[a] = 10
	m[b] = 20
	println(m[a], m[b], len(m))
}

func CaseArrayDiffTypes() {
	m := map[any]int{}
	m[[2]int{1, 2}] = 1
	m["1,2"] = 2
	println(len(m))
	m2 := map[any]int{}
	m2[[2]any{1, "1"}] = 1
	m2[[2]any{"1", 1}] = 2
	println(len(m2))
	m3 := map[any]int{}
	m3[[1]string{"a"}] = 1
	m3["a"] = 2
	m3[[1]any{"a"}] = 3
	println(len(m3))
	m4 := map[any]int{}
	m4[[2]int{1, 2}] = 1
	m4[[2]int8{1, 2}] = 1
	m4[[2]float64{1, 2}] = 1
	println(len(m4))
}

type A struct{ X int }
type B struct{ X int }

func CaseDistinctStructs() {
	m := map[any]int{}
	m[A{1}] = 1
	m[B{1}] = 2
	m[struct{ X int }{1}] = 3
	println(len(m), m[A{1}], m[B{1}], m[struct{ X int }{1}])
	n := map[any]int{}
	n[struct{ X int }{1}] = 1
	n[struct{ Y int }{1}] = 2
	n[struct{ X string }{"1"}] = 3
	println(len(n))
}

func CaseNaNKey() {
	m := map[any]int{}
	m[math.NaN()] = 1
	m[math.NaN()] = 2
	fmt.Println(len(m))
	n := map[[1]float64]int{}
	n[[1]float64{math.NaN()}] = 1
	n[[1]float64{math.NaN()}] = 2
	fmt.Println(len(n))
	z := map[any]int{}
	z[0.0] = 1
	z[math.Copysign(0, -1)] = 2
	fmt.Println(len(z))
	f := math.NaN()
	k := [1]float64{f}
	n[k] = 5
	fmt.Println(n[k], len(n))
}

type SelfN struct {
	P *SelfN
	V int
}

func CaseSelfPtrKey() {
	n := &SelfN{V: 1}
	n.P = n
	v := *n
	m := map[SelfN]int{}
	m[v] = 1
	println(len(m), m[v])
	a := map[any]int{}
	a[v] = 2
	println(len(a), a[v])
}

type C complex128

func CaseComplexKeysPrintRange() {
	m := map[C]int{3: 1}
	fmt.Println(m)
	n := map[C]int{}
	n[3] = 1
	n[C(3)] = 2
	fmt.Println(len(n), n)
}

type S struct{ X int }

func CaseStructPtrAnyKey() {
	s := &S{1}
	m := map[any]int{}
	m[any(s)] = 2
	println(m[s], m[any(s)], len(m))
	m[s] = 3
	println(len(m), m[s])
	v := *s
	t := &S{1}
	m[t] = 4
	println(len(m), m[s], m[t], m[v])
	m[v] = 9
	println(len(m), m[v])
}

type L struct{ N int }
type MA2 [1][1]int
type SN [1]int
type GA[T any] [1]T

func CaseAnonAndDefinedArrayKeys() {
	m := map[any]int{}
	m[struct{ L }{}] = 1
	m[struct{ L }{L{N: 1}}] = 2
	println(len(m))
	k := map[any]int{}
	k[any(MA2{{1}})] = 1
	k[any(GA[SN]{{1}})] = 3
	k[any([1][1]int{{1}})] = 4
	println(len(k), k[MA2{{1}}], k[GA[SN]{{1}}])
}

type SAny struct{ X any }

func tryStatic(f func()) { defer func() { fmt.Println(recover()) }(); f() }

func CaseStaticUnhashableKey() {
	tryStatic(func() { m := map[SAny]int{}; m[SAny{[]int{}}] = 1; fmt.Println("no") })
	tryStatic(func() { m := map[[1]any]int{}; m[[1]any{[]int{}}] = 1; fmt.Println("no") })
	tryStatic(func() { m := map[struct{ X any }]int{}; m[struct{ X any }{map[int]int{}}] = 1; fmt.Println("no") })
	tryStatic(func() { m := map[SAny]int{}; m[SAny{1}] = 1; fmt.Println(m[SAny{1}], len(m)) })
}

type PA [2]*S
type W struct {
	P *S
	N int
}
type WA struct{ A any }
type Pair[K any] struct{ A, B K }

func CasePtrIfaceKeys() {
	s1, s2 := &S{1}, &S{1}
	m := map[[2]*S]int{}
	m[[2]*S{s1, s2}] = 1
	m[[2]*S{s2, s1}] = 2
	m[[2]*S{s1, s2}] += 10
	fmt.Println(len(m), m[[2]*S{s1, s2}], m[[2]*S{s2, s1}])
	a := map[any]int{}
	a[[2]*S{s1, s2}] = 1
	a[[2]*S{s2, s1}] = 2
	a[PA{s1, s2}] = 3
	a[[2]S{{1}, {1}}] = 4
	fmt.Println(len(a), a[[2]*S{s1, s2}], a[PA{s1, s2}], a[[2]S{{1}, {1}}])
	w := map[W]int{}
	w[W{s1, 1}] = 1
	w[W{s2, 1}] = 2
	w[W{s1, 1}]++
	fmt.Println(len(w), w[W{s1, 1}], w[W{s2, 1}])
	wa := map[any]int{}
	wa[W{s1, 1}] = 1
	wa[W{s2, 1}] = 2
	wa[WA{s1}] = 3
	wa[WA{*s1}] = 4
	wa[WA{*s2}] = 5
	wa[WA{1}] = 6
	fmt.Println(len(wa), wa[W{s1, 1}], wa[WA{s1}], wa[WA{*s1}], wa[WA{1}])
	pp := map[Pair[*S]]int{}
	pp[Pair[*S]{s1, s2}] = 1
	pp[Pair[*S]{s2, s1}] = 2
	pp[Pair[*S]{s1, s2}]++
	fmt.Println(len(pp), pp[Pair[*S]{s1, s2}])
	pa := map[Pair[any]]int{}
	pa[Pair[any]{1, "1"}] = 1
	pa[Pair[any]{"1", 1}] = 2
	pa[Pair[any]{s1, *s1}] = 3
	pa[Pair[any]{s2, *s1}] = 4
	fmt.Println(len(pa), pa[Pair[any]{1, "1"}], pa[Pair[any]{s1, *s1}])
	var keys []string
	for k := range a {
		switch v := k.(type) {
		case [2]*S:
			keys = append(keys, fmt.Sprint("arrp ", v[0] == s1))
		case PA:
			keys = append(keys, fmt.Sprint("PA ", v[0] == s1))
		case [2]S:
			keys = append(keys, fmt.Sprint("arrS ", v[0].X))
		}
	}
	sort.Strings(keys)
	fmt.Println(keys)
	delete(a, PA{s1, s2})
	_, ok := a[PA{s1, s2}]
	fmt.Println(len(a), ok)
}

type K struct{ F float64 }

func CaseNaNStructComplexRange() {
	m := map[K]int{}
	m[K{math.NaN()}] = 1
	m[K{math.NaN()}] = 2
	m[K{0}] = 3
	m[K{math.Copysign(0, -1)}] = 4
	fmt.Println(len(m), m[K{0}])
	cm := map[complex128]int{}
	cm[1+2i] = 1
	cm[1+2i]++
	cm[2+1i] = 5
	fmt.Println(len(cm), cm[1+2i], cm[2+1i])
	var ks []string
	for k, v := range cm {
		ks = append(ks, fmt.Sprint(k, v))
	}
	sort.Strings(ks)
	fmt.Println(ks)
	ca := map[any]int{}
	ca[C(1)] = 1
	ca[complex128(1)] = 2
	ca[complex64(1)] = 3
	ca[struct{ re, im float64 }{1, 0}] = 4
	fmt.Println(len(ca), ca[C(1)], ca[complex128(1)], ca[complex64(1)])
	for k := range ca {
		switch k.(type) {
		case C, complex128, complex64:
		}
	}
	an := map[struct{ A [2]int }]string{}
	an[struct{ A [2]int }{[2]int{1, 2}}] = "x"
	for k, v := range an {
		k.A[0] = 9
		fmt.Println(k, v)
	}
	for k := range an {
		fmt.Println(k)
	}
	type LL struct{ N int }
	lm := map[any]string{}
	lm[LL{1}] = "a"
	lm[[1]LL{{1}}] = "b"
	for k, v := range lm {
		if _, ok := k.(LL); ok {
			fmt.Println("L", v)
		}
		if a, ok := k.([1]LL); ok {
			fmt.Println("[1]L", v, a[0].N)
		}
	}
}

func main() {}
`);

const runMapKeysJsSuite = lazyOutputSuite(
	`package main

import (
	"fmt"
	"maps"
	"sort"
)

type S struct{ X int }
type Pair[K any] struct{ A, B K }
type MyInt int

func (m MyInt) Get() int { return int(m) }

type Str string
type Getter interface{ Get() int }
type A2 [2]int

func put[K comparable](m map[K]int, k K, v int) { m[k] = v }
func get[K comparable](m map[K]int, k K) int    { return m[k] }
func keys[K comparable](m map[K]int) []K {
	var r []K
	for k := range m {
		r = append(r, k)
	}
	return r
}

func CaseTpMaps() {
	s1, s2 := &S{1}, &S{1}
	mp := map[*S]int{}
	put(mp, s1, 1)
	put(mp, s2, 2)
	put(mp, nil, 3)
	fmt.Println(len(mp), get(mp, s1), get(mp, s2), get(mp, nil))
	ks := keys(mp)
	n := 0
	for _, k := range ks {
		if k == s1 || k == s2 || k == nil {
			n++
		}
	}
	fmt.Println(len(ks), n)
	ms := map[S]int{}
	put(ms, S{1}, 1)
	put(ms, S{1}, 2)
	fmt.Println(len(ms), get(ms, S{1}), keys(ms)[0].X)
	ma := map[any]int{}
	put[any](ma, s1, 1)
	put[any](ma, *s1, 2)
	put[any](ma, [2]int{1, 2}, 3)
	put[any](ma, "x", 4)
	put[any](ma, MyInt(1), 5)
	put[any](ma, 1, 6)
	put[any](ma, Str("x"), 7)
	fmt.Println(len(ma), get[any](ma, s1), get[any](ma, *s1), get[any](ma, [2]int{1, 2}), get[any](ma, MyInt(1)), get[any](ma, 1), get[any](ma, Str("x")), get[any](ma, "x"))
	ma2 := map[A2]int{}
	put(ma2, A2{1, 2}, 1)
	put(ma2, [2]int{1, 2}, 2)
	fmt.Println(len(ma2), get(ma2, A2{1, 2}), keys(ma2)[0])
	mc := map[complex128]int{}
	put(mc, 1+2i, 1)
	put(mc, 1+2i, 2)
	fmt.Println(len(mc), keys(mc)[0])
	mi := map[Getter]int{}
	mi[MyInt(1)] = 1
	mi[MyInt(1)]++
	fmt.Println(len(mi), mi[MyInt(1)])
	var kk any = [2]int{1, 2}
	dm := map[any]int{}
	dm[kk] = 1
	dm[[2]int{1, 2}]++
	var k2 any = S{1}
	dm[k2] = 5
	dm[S{1}]++
	var k3 any = s1
	dm[k3] = 7
	dm[s1]++
	fmt.Println(len(dm), dm[kk], dm[k2], dm[k3])
	by := map[[4]byte]int{}
	by[[4]byte{1, 2, 3, 4}] = 1
	by[[4]byte{1, 2, 3, 4}]++
	ba := map[any]int{}
	ba[[4]byte{1, 2, 3, 4}] = 1
	ba[[4]byte{1, 2, 3, 4}]++
	ba[[4]uint8{1, 2, 3, 5}] = 9
	ba[[4]int8{1, 2, 3, 4}] = 3
	fmt.Println(len(by), by[[4]byte{1, 2, 3, 4}], len(ba), ba[[4]byte{1, 2, 3, 4}])
	var out []string
	for k := range ba {
		out = append(out, fmt.Sprintf("%T", k))
	}
	sort.Strings(out)
	fmt.Println(out)
	pm := map[Pair[any]]int{}
	put(pm, Pair[any]{1, "a"}, 1)
	put(pm, Pair[any]{"a", 1}, 2)
	fmt.Println(len(pm), get(pm, Pair[any]{1, "a"}))
}

type Set[K comparable] map[K]struct{}

func (s Set[K]) Add(k K)      { s[k] = struct{}{} }
func (s Set[K]) Has(k K) bool { _, ok := s[k]; return ok }
func (s Set[K]) Len() int     { return len(s) }

type Cache[K comparable, V any] struct{ m map[K]V }

func NewCache[K comparable, V any]() *Cache[K, V] { return &Cache[K, V]{m: map[K]V{}} }
func (c *Cache[K, V]) Put(k K, v V)               { c.m[k] = v }
func (c *Cache[K, V]) Get(k K) (V, bool)          { v, ok := c.m[k]; return v, ok }

func CaseGenericKeyTypes() {
	s1, s2 := &S{1}, &S{1}
	sp := Set[*S]{}
	sp.Add(s1)
	sp.Add(s2)
	sp.Add(s1)
	fmt.Println(sp.Len(), sp.Has(s1), sp.Has(&S{1}))
	sa := Set[[2]int]{}
	sa.Add([2]int{1, 2})
	sa.Add([2]int{1, 2})
	fmt.Println(sa.Len(), sa.Has([2]int{1, 2}), sa.Has([2]int{2, 1}))
	sy := Set[any]{}
	sy.Add(1)
	sy.Add("1")
	sy.Add([2]int{1, 2})
	sy.Add(s1)
	sy.Add(*s1)
	sy.Add(s2)
	fmt.Println(sy.Len(), sy.Has([2]int{1, 2}), sy.Has(s1), sy.Has(*s2))
	c := NewCache[[2]int, string]()
	c.Put([2]int{1, 2}, "a")
	v, ok := c.Get([2]int{1, 2})
	fmt.Println(v, ok)
	c2 := NewCache[*S, int]()
	c2.Put(s1, 1)
	c2.Put(s2, 2)
	v2, _ := c2.Get(s1)
	fmt.Println(len(c2.m), v2)
	c3 := NewCache[S, int]()
	c3.Put(S{1}, 1)
	c3.Put(S{1}, 2)
	fmt.Println(len(c3.m), len(maps.Clone(c3.m)))
}

func main() {}
`,
	{ targets: ["js", "both"] },
);

const runMapKeysSuiteC = lazyAllTargetsSuite(`package main

import (
	"errors"
	"fmt"
	"maps"
	"math"
	"slices"
)

type SStr struct{ X int }

func (s SStr) String() string { return fmt.Sprint("S", s.X) }

type T struct{ X int }
type EStr struct {
	SStr
	Y int
}

func CaseTypedNilPtrEmbedded() {
	mi := map[fmt.Stringer]int{}
	s := &SStr{1}
	mi[SStr{1}] = 1
	mi[s] = 2
	mi[SStr{1}]++
	mi[&SStr{1}] = 3
	fmt.Println(len(mi), mi[SStr{1}], mi[s])
	var np *SStr
	var nt *T
	ma := map[any]int{}
	ma[nil] = 1
	ma[np] = 2
	ma[nt] = 3
	ma[(*SStr)(nil)]++
	fmt.Println(len(ma), ma[nil], ma[np], ma[nt])
	mp := map[*SStr]int{}
	mp[nil] = 1
	mp[s] = 2
	mp[nil]++
	fmt.Println(len(mp), mp[nil], mp[s])
	x, y := 1, 1
	mx := map[any]int{}
	mx[&x] = 1
	mx[&y] = 2
	mx[&x]++
	fmt.Println(len(mx), mx[&x], mx[&y])
	me := map[any]int{}
	me[EStr{SStr{1}, 2}] = 1
	me[EStr{SStr{1}, 3}] = 2
	me[EStr{SStr{1}, 2}]++
	fmt.Println(len(me), me[EStr{SStr{1}, 2}])
	var pp **SStr = &s
	mpp := map[any]int{}
	mpp[pp] = 1
	mpp[&s] = 2
	fmt.Println(len(mpp), mpp[pp])
	arr := [2]int{1, 2}
	ap, aq := &arr, &arr
	mar := map[any]int{}
	mar[ap] = 1
	mar[aq]++
	mar[[2]int{1, 2}] = 5
	fmt.Println(len(mar), mar[ap])
	f := func() {}
	func() {
		defer func() { fmt.Println(recover()) }()
		ma[f] = 1
	}()
	func() {
		defer func() { fmt.Println(recover()) }()
		mf := map[any]int{}
		mf[[1]any{f}] = 1
	}()
	func() {
		defer func() { fmt.Println(recover()) }()
		var mf map[int]int
		_ = mf
		fmt.Println("ok")
	}()
}

type S struct{ X int }
type MyInt int

func (m MyInt) Get() int { return int(m) }

type A2 [2]int
type K struct{ F float64 }

func putAny[T any](m map[any]int, k T, v int) { m[k] = v }
func getAny[T any](m map[any]int, k T) int    { return m[k] }

func CaseGenericDynamicAnyKey() {
	m := map[any]int{}
	s1, s2 := &S{1}, &S{1}
	putAny(m, S{1}, 1)
	putAny(m, S{1}, 2)
	putAny(m, s1, 3)
	putAny(m, s2, 4)
	putAny(m, [2]int{1, 2}, 5)
	putAny(m, A2{1, 2}, 6)
	putAny(m, MyInt(1), 7)
	putAny(m, 1, 8)
	putAny(m, "1", 9)
	putAny(m, 1.5, 10)
	putAny[any](m, S{2}, 11)
	putAny(m, struct{ Y int }{3}, 12)
	putAny(m, 2+1i, 13)
	println(len(m), getAny(m, S{1}), getAny(m, s1), getAny(m, s2), getAny(m, [2]int{1, 2}), getAny(m, A2{1, 2}), getAny(m, MyInt(1)), getAny(m, 1), getAny(m, "1"), getAny(m, 1.5), getAny(m, S{2}), getAny(m, struct{ Y int }{3}), getAny(m, 2+1i))
	println(m[S{1}], m[s1], m[[2]int{1, 2}], m[A2{1, 2}], m[MyInt(1)], m[S{2}], m[struct{ Y int }{3}], m[2+1i])
}

func CaseSizedNumbersAndNegZero() {
	m := map[any]int{}
	m[1] = 1
	m[MyInt(1)] = 2
	m[int8(1)] = 3
	m[uint(1)] = 4
	fmt.Println(len(m), m[1], m[MyInt(1)], m[int8(1)], m[uint(1)])
	k := map[K]int{}
	k[K{0}] = 1
	k[K{math.Copysign(0, -1)}] = 2
	fmt.Println(len(k), k[K{0}])
}

func CaseErrorIdentityKey() {
	s1, s2 := &S{1}, &S{1}
	_, _ = s1, s2
	e1, e2 := errors.New("a"), errors.New("a")
	me := map[error]int{e1: 1, e2: 2}
	fmt.Println(len(me), me[e1], me[e2], me[errors.New("a")])
}

func CaseMapsStdlibComposite() {
	a := map[[2]int]string{{1, 2}: "a", {3, 4}: "b"}
	b := maps.Clone(a)
	b[[2]int{1, 2}] = "z"
	fmt.Println(len(b), b[[2]int{1, 2}], a[[2]int{1, 2}], maps.Equal(a, b))
	maps.Copy(b, a)
	fmt.Println(b[[2]int{1, 2}], maps.Equal(a, b))
	ks := slices.Collect(maps.Keys(a))
	slices.SortFunc(ks, func(x, y [2]int) int { return x[0] - y[0] })
	fmt.Println(ks)
	s := map[S]int{{1}: 1, {2}: 2}
	t := maps.Clone(s)
	t[S{1}] = 5
	maps.DeleteFunc(t, func(k S, v int) bool { return k.X == 2 })
	fmt.Println(len(t), t[S{1}], len(s), s[S{1}])
	c := map[any]int{1: 1, "a": 2, [1]int{1}: 3, S{1}: 4}
	d := maps.Clone(c)
	d[[1]int{1}] = 9
	d[S{1}]++
	fmt.Println(len(d), d[1], d["a"], d[[1]int{1}], d[S{1}], c[[1]int{1}], c[S{1}])
	e := map[complex128]int{1i: 1}
	f := maps.Clone(e)
	f[1i]++
	fmt.Println(f[1i], e[1i])
}

func putComp[K comparable, V any](m map[K]V, k K, v V) { m[k] = v }

func CaseTpMapsClone() {
	m := map[[2]int]int{}
	putComp(m, [2]int{1, 2}, 4)
	fmt.Println(m[[2]int{1, 2}], len(m))
	a := map[any]int{1: 1, "1": 2}
	b := maps.Clone(a)
	fmt.Println(len(b), b[1], b["1"])
	n := map[any]int{}
	putComp[any, int](n, [2]int{1, 2}, 7)
	fmt.Println(n[[2]int{1, 2}], len(n))
	putComp[any, int](n, "1,2", 8)
	fmt.Println(len(n))
}

type G10[T0, T1, T2, T3, T4, T5, T6, T7, T8, T9, T10 comparable] struct{ K T10 }
type H11[T0, T1, T2, T3, T4, T5, T6, T7, T8, T9, T10, T11 comparable] struct {
	A [2]T11
	S struct{ X T10 }
}
type GA10 = G10[int, int, int, int, int, int, int, int, int, int, any]
type HA11 = H11[int, int, int, int, int, int, int, int, int, int, any, any]

func CaseTenthTypeParam() {
	m := map[GA10]int{}
	m[GA10{K: 1}] = 1
	m[GA10{K: "1"}] = 2
	println(len(m), m[GA10{K: 1}], m[GA10{K: "1"}])
	n := map[HA11]int{}
	n[HA11{}] = 1
	n[HA11{A: [2]any{1, 2}}] = 2
	n[HA11{A: [2]any{"1", 2}}] = 3
	n[HA11{A: [2]any{"1", 2}}] = 4
	n[HA11{S: struct{ X any }{1}}] = 5
	n[HA11{S: struct{ X any }{"1"}}] = 6
	println(len(n), n[HA11{A: [2]any{"1", 2}}], n[HA11{S: struct{ X any }{"1"}}])
}

type PairG[T any] struct{ V T }
type Pairint struct{ V int }
type BG[T any] int
type Bint int

func CaseGenericInstanceVsNamedLikeIt() {
	m := map[any]int{PairG[int]{1}: 1, Pairint{1}: 2}
	println(len(m), m[PairG[int]{1}], m[Pairint{1}])
	n := map[any]int{BG[int](1): 1, Bint(1): 2}
	println(len(n), n[BG[int](1)], n[Bint(1)])
	var p *PairG[int]
	var q *PairG[string]
	var r *Pairint
	o := map[any]int{p: 1, q: 2, r: 3}
	println(len(o), o[p], o[q], o[r])
	s := map[any]int{PairG[PairG[int]]{}: 1, PairG[Pairint]{}: 2}
	println(len(s), s[PairG[PairG[int]]{}], s[PairG[Pairint]{}])
}

func main() {}
`);

test("an embedded struct field and a field of the same name are different key types (F25)", async () => {
	await runMapKeysSuiteB("CaseF25", "2\n10 20 2\n");
});

test("an array key in a map[any] differs from other types holding the same elements (F153, S-key2, S-key4, S-key6)", async () => {
	await runMapKeysSuiteB("CaseArrayDiffTypes", "2\n2\n3\n3\n");
});

test("distinct struct types holding equal values are distinct map[any] keys (S-key5, S-key7)", async () => {
	await runMapKeysSuiteB("CaseDistinctStructs", "3 1 2 3\n3\n");
});

test("a NaN in an encoded key is unequal to itself (S-key8)", async () => {
	await runMapKeysSuiteB("CaseNaNKey", "2\n2\n1\n0 3\n");
});

test("a struct key holding a pointer to itself is a key (F154)", async () => {
	await runMapKeysSuiteB("CaseSelfPtrKey", "1 1\n1 2\n");
});

test("complex keys print and range as themselves (F73)", async () => {
	await runMapKeysSuiteB(
		"CaseComplexKeysPrintRange",
		"map[(3+0i):1]\n1 map[(3+0i):2]\n",
	);
});

test("a struct pointer is one map[any] key with and without any(...)", async () => {
	await runMapKeysSuiteB("CaseStructPtrAnyKey", "2 2 1\n1 3\n2 3 4 0\n3 9\n");
});

test("anonymous struct keys holding a struct value and defined array types stay distinct", async () => {
	await runMapKeysSuiteB("CaseAnonAndDefinedArrayKeys", "2\n3 1 3\n");
});

test("a statically keyed map panics on an unhashable interface value in its key", async () => {
	await runMapKeysSuiteB(
		"CaseStaticUnhashableKey",
		"runtime error: hash of unhashable type []int\nruntime error: hash of unhashable type []int\nruntime error: hash of unhashable type map[int]int\n1 1\n<nil>\n",
	);
});

test("pointers and interface values inside array, struct and generic struct keys", async () => {
	await runMapKeysSuiteB(
		"CasePtrIfaceKeys",
		"2 11 2\n4 1 3 4\n2 2 2\n5 1 3 5 6\n2 2\n4 1 3\n[PA true arrS 1 arrp false arrp true]\n3 false\n",
	);
});

test("NaN struct keys, complex keys and their ranges", async () => {
	await runMapKeysSuiteB(
		"CaseNaNStructComplexRange",
		"3 4\n2 2 5\n[(1+2i) 2 (2+1i) 5]\n4 1 2 3\n{[9 2]} x\n{[1 2]}\nL a\n[1]L b 1\n",
	);
});

test("type-parameter maps encode pointer, struct, array, complex and interface keys", async () => {
	await runMapKeysJsSuite(
		"CaseTpMaps",
		"3 1 2 3\n3 3\n1 2 1\n7 1 2 3 5 6 7 4\n1 2 [1 2]\n1 (1+2i)\n1 2\n3 2 6 8\n1 2 3 2\n[[4]int8 [4]uint8 [4]uint8]\n2 1\n",
	);
});

test("typed nil pointers, pointers to pointers and embedded structs as keys", async () => {
	await runMapKeysSuiteC(
		"CaseTypedNilPtrEmbedded",
		"3 2 2\n3 1 3 3\n2 2 2\n2 2 2\n2 2\n1 2\n2 2\nruntime error: hash of unhashable type func()\nruntime error: hash of unhashable type func()\nok\n<nil>\n",
	);
});

test("generic code keys a map[any] by the dynamic type of its type-parameter value", async () => {
	await runMapKeysSuiteC(
		"CaseGenericDynamicAnyKey",
		"12 2 3 4 5 6 7 8 9 10 11 12 13\n2 3 5 6 7 11 12 13\n",
	);
});

test("a number, a defined number and sized numbers stay distinct keys; -0 is 0 (S-key1, S-key3)", async () => {
	await runMapKeysSuiteC("CaseSizedNumbersAndNegZero", "4 1 2 3 4\n1 2\n");
});

test("an error value keys a map by identity", async () => {
	await runMapKeysSuiteC("CaseErrorIdentityKey", "2 1 2 0\n");
});

test("maps.Clone, Copy, DeleteFunc and Keys keep composite keys", async () => {
	await runMapKeysSuiteC(
		"CaseMapsStdlibComposite",
		"2 z a false\na true\n[[1 2] [3 4]]\n1 5 2 1\n4 1 2 9 5 3 4\n2 1\n",
	);
});

test("generic types keyed by pointers, arrays, structs and interface values", async () => {
	await runMapKeysJsSuite(
		"CaseGenericKeyTypes",
		"2 true false\n1 true false\n6 true true true\na true\n2 1\n1 1\n",
	);
});

test("type-parameter maps key arrays by value and maps.Clone keeps any keys (F83, F151)", async () => {
	await runMapKeysSuiteC("CaseTpMapsClone", "4 1\n2 1 2\n7 1\n2\n");
});

test("a type parameter past the tenth keys its interface values by dynamic type", async () => {
	await runMapKeysSuiteC("CaseTenthTypeParam", "2 1 2\n5 4 6\n");
});

test("a generic instance is a different map[any] key type from a type named like it", async () => {
	await runMapKeysSuiteC(
		"CaseGenericInstanceVsNamedLikeIt",
		"2 1 2\n2 1 2\n3 1 2 3\n2 1 2\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
