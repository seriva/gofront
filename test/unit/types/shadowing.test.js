// test/unit/types/shadowing.test.js
// Task 0.9: browser globals and other predeclared names live in a universe
// scope below the package scope, so package and local declarations shadow
// them as in Go, in every target.

import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertJsTargetsOutput,
	assertOutput,
	compile,
	compileDir,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	lazyAllTargetsSuite,
	lazyHybridProjectSuite,
	lazyOutputSuite,
	lazyProgramSuite,
	runInDom,
	runWasm,
	section,
	test,
	toCompileResult,
	withTempDir,
} from "../helpers.js";

section("Predeclared-name shadowing");

const SHADOW_SRC = `
func Array() int { return 40 }

var document int = 2

func Main() int {
	len := 3
	return Array() + document*len - 6
}
`;

function noRedeclared(errors) {
	const msgs = (errors ?? []).map((e) => e.message).join("\n");
	assert(!msgs.includes("redeclared"), `unexpected redeclaration:\n${msgs}`);
	assertEqual(msgs, "");
}

test("js package: func Array, var document and local len shadow predeclared names", () => {
	const src = `package main\n${SHADOW_SRC}`;
	const { js, errors } = compile(src, { target: "js" });
	noRedeclared(errors);
	assert(
		js.includes("function Array$("),
		"package func Array is emitted as Array$",
	);
});

test("wasm package: shadowing compiles and runs", () => {
	const src = `//gofront:target wasm\npackage main\n${SHADOW_SRC}`;
	const { wasm, stringTable, errors } = compileWasm(src);
	noRedeclared(errors);
	const { exports } = runWasm(wasm, { stringTable });
	assertEqual(exports.Main(), 40n);
});

test("both package: shadowing gives the same result on both backends", () => {
	const res = compileHybrid(`package main\n${SHADOW_SRC}`).run("Main");
	assertEqual(res.jsRes, 40);
});

test("shadowed global is used in place of the browser global", () => {
	const src = `package main

var console int = 7

func Main() int { return console + 1 }
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 8);
});

test("redeclaring a package-level name is still an error", () => {
	const src = `package main
func Array() int { return 1 }
func Array() int { return 2 }
`;
	const { errors } = compile(src);
	assertErrorContains(errors, "Array redeclared in this block");
});

test("generated JS keeps reaching the real globals a package shadows", () => {
	const src = `package main

import "strings"

func Array() int { return 40 }

var Object = 1

func Main() int {
	n := 0
	for _, r := range "héllo" {
		n += int(r) % 2
	}
	m := map[string]int{"ab": 1}
	for k := range m {
		n += len(k)
	}
	return Array() + n + len(strings.Split("a,b", ",")) + Object
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 47);
});

for (const target of ["both", "wasm"]) {
	test(`importing a ${target} package that shadows browser globals`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

func Array() int { return 40 }

const Object = 2
`,
				"main.go": `package main

import "./util"

func Main() int {
	n := 0
	for _, r := range "ab" {
		n += int(r)
	}
	return util.Array() + util.Object + n
}
`,
			},
			{ exports: ["Main"] },
		);
		assertEqual(mod.Main(), 237);
	});
}

for (const target of ["js", "wasm"]) {
	test(`dot-importing a ${target} package that shadows browser globals`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

func Array() int { return 7 }
`,
				"main.go": `package main

import . "./util"

func Main() int { return Array() }
`,
			},
			{ exports: ["Main"] },
		);
		assertEqual(mod.Main(), 7);
	});
}

test("an import alias named after a browser global keeps reaching the package", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target both
package util

func Answer() int { return 42 }
`,
			"main.go": `package main

import console "./util"

func Main() int { return console.Answer() }
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), 42);
});

test("a package directory named after a browser global keeps reaching the package", async () => {
	const { mod } = await compileHybridProject(
		{
			"document/d.go": `//gofront:target both
package document

func Answer() int { return 42 }
`,
			"main.go": `package main

import "./document"

func Main() int { return document.Answer() }
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), 42);
});

test("a := redeclaration of a browser-global name assigns the local", () => {
	const src = `package main

func Main() int {
	document := 1
	x, document := 2, 3
	return x + document
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 5);
});

section("Type declarations named after browser globals (Task 0.19d)");

test("js package: type Array struct{} is rejected", () => {
	const { errors } = compile(
		"package main\n\ntype Array struct{ N int }\n\nfunc main() { _ = Array{} }\n",
		{ target: "js" },
	);
	assertErrorContains(
		errors,
		"type Array shadows the JavaScript global Array; rename the type",
	);
});

test("both package: type Error struct{} is rejected", () => {
	const { errors } = compile(
		"//gofront:target both\npackage main\n\ntype Error struct{ Msg string }\n\nfunc Main() int { return len(Error{}.Msg) }\n",
	);
	assertErrorContains(
		errors,
		"type Error shadows the JavaScript global Error; rename the type",
	);
});

test("wasm package: type Array struct{} compiles (no JS class is emitted)", () => {
	const { wasm, errors } = compileWasm(`
package main

type Array struct{ N int }

func Main() int { return Array{N: 3}.N }
`);
	assertEqual(errors.length, 0);
	assertEqual(runWasm(wasm).exports.Main(), 3n);
});

test("type alias named after a browser global is allowed", () => {
	const { errors } = compile(
		"package main\n\ntype Object = map[string]int\n\nfunc main() { _ = Object{} }\n",
		{ target: "js" },
	);
	assertEqual(errors.length, 0);
});

test("named type with methods named after a JS built-in is rejected", () => {
	const { errors } = compile(
		'package main\n\ntype Set map[string]bool\n\nfunc (s Set) Has(k string) bool { return s[k] }\n\nfunc main() { _ = Set{}.Has("a") }\n',
		{ target: "js" },
	);
	assertErrorContains(
		errors,
		"type Set shadows the JavaScript global Set; rename the type",
	);
});

test("interfaces, method-less named types and DOM names are allowed", () => {
	const { js, errors } = compile(
		'package main\n\ntype Number interface{ ~int | ~float64 }\n\ntype Error interface{ Error() string }\n\ntype String string\n\ntype Element struct{ Tag string }\n\nfunc Twice[T Number](x T) T { return x + x }\n\nfunc main() { println(Twice(2), String("s"), Element{Tag: "p"}.Tag) }\n',
		{ target: "js" },
	);
	assertEqual(errors.map((e) => e.message).join("\n"), "");
	assert(js.includes("class Element"), "Element struct emitted");
});

section("Declarations that read the name they shadow");

const runShadowProgSuite = lazyProgramSuite(`package main

import "fmt"

func fOuter(x int) int { return x * 3 }

func CaseCommaOkSwitchFor() {
	m := map[int]int{4: 7}
	k := 4
	{
		k, ok := m[k]
		println(k, ok)
	}
	x := 1
	switch x := x + 1; x {
	case 1:
		println("one")
	case 2:
		println("two")
	}
	n := 2
	for n := n; n < 4; n++ {
		println("n", n)
	}
	switch y := 5; y {
	case 5:
		x := fOuter(x)
		println(x)
	}
}

type L struct{}
type N int
type TP struct{}

func CaseCommaOkReusedName() {
	var a, b any = 1, N(0)
	_, ok2 := a.(L)
	n, ok2 := b.(N)
	println(n, ok2)
	var x any = 1
	var y any = &TP{}
	p, ok := x.(int)
	q, ok := y.(*TP)
	println(p, ok, q != nil)
	var z any = "s"
	r, ok := z.(int)
	println(r, ok)
}

func CaseMapCommaOkReused() {
	m := map[string]int{"a": 1}
	_, ok := m["z"]
	v, ok := m["a"]
	println(v, ok)
}

func CaseLabeledForInitReadsOuter() {
	n := 1
outer:
	for n := n + 1; n < 5; n++ {
		for j := 0; j < 2; j++ {
			if j == 1 {
				continue outer
			}
			println(n, j)
		}
	}
	println(n)
}

func aDup() { type Dup struct{ X int }; fmt.Println(Dup{1}) }
func bDup() { type Dup struct{ Y string }; fmt.Println(Dup{"y"}) }

func CaseSameNamedLocalTypes() {
	aDup()
	bDup()
	type Dup struct{ Z bool }
	fmt.Printf("%T\\n", Dup{})
}

type T struct{ A int }

func CaseLocalTypeShadowsPkg() {
	type T struct{ B string }
	fmt.Println(T{"x"})
}

func main() {}
`);

test("comma-ok map lookup, switch init, for init and case body read the outer name", async () => {
	await runShadowProgSuite(
		"CaseCommaOkSwitchFor",
		"7 true\ntwo\nn 2\nn 3\n3\n",
	);
});

section("Comma-ok := that reuses a name");

test("type assertion comma-ok with a reused name", async () => {
	await runShadowProgSuite(
		"CaseCommaOkReusedName",
		"0 true\n1 true true\n0 false\n",
	);
});

test("map comma-ok with a reused ok", async () => {
	await runShadowProgSuite("CaseMapCommaOkReused", "1 true\n");
});

test("a labeled for whose init reads the outer name still continues the label", async () => {
	await runShadowProgSuite(
		"CaseLabeledForInitReadsOuter",
		"2 0\n3 0\n4 0\n1\n",
	);
});

section("Function-local types sharing a name");

test("same-named local types in two functions keep their own layout", async () => {
	await runShadowProgSuite("CaseSameNamedLocalTypes", "{1}\n{y}\nmain.Dup\n");
});

test("a local type shadows a package-level type of the same name", async () => {
	await runShadowProgSuite("CaseLocalTypeShadowsPkg", "{x}\n");
});

section("Top-level names that shadow JS globals the output reads");

const runShadowJsPkgGlobalsSuite = lazyOutputSuite(
	`package main

import (
	"fmt"
	"math"
)

func Map(xs []int, f func(int) int) []int {
	out := make([]int, 0, len(xs))
	for _, x := range xs {
		out = append(out, f(x))
	}
	return out
}

func CaseFuncMap() {
	fmt.Println(Map([]int{1, 2, 3}, func(x int) int { return x * 2 }))
}

func BigInt(s string) int64 {
	var n int64
	for _, c := range s {
		n = n*10 + int64(c-'0')
	}
	return n
}

func CaseFuncBigInt() {
	var x int64 = 1 << 40
	println(BigInt("123"), x*3)
}

var Reflect = 3

func CaseVarReflect() {
	xs := []int{1, 2, 3, 4, 5}
	v := xs[1:3]
	v[0] = 9
	fmt.Println(Reflect, xs, v, cap(v))
}

func Proxy() int { return 5 }

func CaseFuncProxy() {
	xs := []int{1, 2, 3, 4, 5}
	v := xs[1:3]
	for i, y := range v {
		fmt.Println(i, y)
	}
	w := append([]int(nil), v...)
	fmt.Println(Proxy(), w, len(v))
}

const NaN = 2.0

var Infinity = 3.0

func CaseConstNaNInfinity() {
	fmt.Println(math.IsNaN(math.NaN()), math.Inf(1), NaN, Infinity)
}

var globalThis = 5

func CaseVarGlobalThis() {
	println(globalThis)
}

func Int32Array() int   { return 1 }
func Float64Array() int { return 2 }

func CaseFuncTypedArrays() {
	xs := make([]int32, 2)
	ys := make([]float64, 2)
	fmt.Println(Int32Array(), Float64Array(), xs, ys)
}

func ArrayBuffer() int { return 8 }
func DataView() int    { return 9 }

func CaseFuncBuffers() {
	xs := []byte{1, 2}
	fmt.Println(ArrayBuffer(), DataView(), xs)
}

func Set(xs []int) int { return len(xs) }

func String() string  { return "s" }
func Number() int     { return 1 }
func Boolean() bool   { return true }
func Object() int     { return 2 }
func Array() int      { return 3 }
func TypeError() int  { return 4 }
func RangeError() int { return 5 }

type K struct{ A, B int }

func CaseSetStringObject() {
	seen := map[K]bool{{1, 2}: true}
	println(Set([]int{1, 2}), String(), Number(), Boolean(), Object(), Array(), TypeError(), RangeError(), len(seen))
}

var __append = 7

func CaseVarAppend() {
	xs := []int{1}
	xs = append(xs, __append)
	fmt.Println(xs, __append)
}

func __len(x []int) int { return len(x) * 10 }

func CaseFuncLen() {
	println(__len([]int{1, 2}), len("ab"))
}

func main() {}
`,
	{ targets: ["js", "both"] },
);

const runShadowJsLocalSuite = lazyOutputSuite(
	`package main

import (
	"fmt"
	"iter"
	"math"
)

func CaseLocalNaN() {
	NaN := 2.0
	fmt.Println(math.IsNaN(math.NaN()), NaN)
}

func CaseLocalInfinity() {
	Infinity := 3.0
	fmt.Println(math.Inf(1), math.IsInf(Infinity, 0))
}

func CaseLocalBigInt() {
	var x int64 = 1 << 40
	BigInt := 2
	y := x * int64(BigInt)
	println(y)
}

func fUint8Array(Uint8Array int) []byte {
	return make([]byte, Uint8Array)
}

func CaseParamUint8Array() {
	fmt.Println(fUint8Array(3))
}

func fNaNInf() (NaN, Infinity float64) {
	NaN = 1.5
	Infinity = 2.5
	fmt.Println(math.IsNaN(math.NaN()), math.Inf(1))
	return
}

func gNaN(NaN float64) float64 {
	fmt.Println(math.IsNaN(math.NaN()))
	return NaN * 2
}

func CaseNamedResultsNaN() {
	a, b := fNaNInf()
	fmt.Println(a, b, gNaN(4))
}

func CaseLoopBindingsGlobals() {
	for NaN, BigInt := range []float64{1, 2} {
		fmt.Println(NaN, BigInt)
	}
	var v any = 3
	switch Infinity := v.(type) {
	case int:
		fmt.Println(Infinity + 1)
	}
	f := func(Uint8Array int) []byte { return make([]byte, Uint8Array) }
	fmt.Println(f(2), math.IsNaN(math.NaN()), math.Inf(1))
	for Map := 0; Map < 2; Map++ {
		fmt.Println(Map)
	}
	var x int64 = 1 << 40
	for BigInt := int64(2); BigInt < 3; BigInt++ {
		fmt.Println(x * BigInt)
	}
}

type BoxField struct {
	Map []int
	Set map[string]int
}

func (b BoxField) Size() int    { return len(b.Map) + len(b.Set) }
func (b BoxField) Reflect() int { return 7 }

func CaseFieldsMapSetReflect() {
	b := BoxField{Map: []int{1, 2}, Set: map[string]int{"a": 1}}
	fmt.Println(b.Size(), b.Reflect(), b.Map, b.Set)
}

func Keys[Map comparable](xs ...Map) int {
	m := map[Map]bool{}
	for _, x := range xs {
		m[x] = true
	}
	return len(m)
}

func CaseTypeParamLabel() {
Set:
	for i := 0; i < 3; i++ {
		for j := 0; j < 3; j++ {
			if j == 1 {
				continue Set
			}
			println(i, j)
		}
	}
	println(Keys(1, 2, 2))
}

func CaseLocalsBuiltins() {
	Map := 1
	Object := 2
	Array := []int{3}
	String := "s"
	Number := 4
	Math := 5
	Error := 6
	Promise := 7
	undefined := 8
	x := make([]byte, 2)
	fmt.Println(Map, Object, Array, String, Number, Math, Error, Promise, undefined, x)
}

func CaseLocalAppend() {
	__append := 7
	xs := append([]int{1}, __append)
	fmt.Println(xs, __append)
}

func seq(yield func(int) bool) {
	for i := 0; i < 3; i++ {
		if !yield(i) {
			return
		}
	}
}

var _ iter.Seq[int] = seq

func CaseRangeOverFuncYield() {
	var k int
	for k = range seq {
		fmt.Println(k)
	}
	fmt.Println("last", k)
}

func otherQ() int {
	type __q struct{ A int }
	return __q{2}.A
}

func CaseLocalTypeVar() {
	__q := 7
	println(__q, otherQ())
}

func main() {}
`,
	{ targets: ["js", "both"] },
);

const runShadowTypeValueSuite = lazyOutputSuite(
	`package main

import "fmt"

type Proxy struct{ X int }
type __q struct{ A int }
type __n int

func (__q __q) Get() int { return __q.A }

func gQ() (__q __q) {
	__q.A = 5
	return
}

func fProxy(Proxy Proxy) int { return Proxy.X }
func fQ(__q __q) int         { return __q.A }

func CaseLocalProxyVar() {
	Proxy := 5
	println(Proxy)
}

func CaseLocalQVar() {
	__q := 7
	println(__q)
}

func CaseShadowProxyRead() {
	Proxy := Proxy{99}
	fmt.Println(Proxy.X)
	Proxy.X = 3
	fmt.Println(Proxy.X, Proxy)
}

func CaseShadowQRead() {
	__q := __q{42}
	fmt.Println(__q.A)
	__q.A = 3
	fmt.Println(__q.A, __q)
}

func CaseParamProxy() { fmt.Println(fProxy(Proxy{99})) }
func CaseParamQ()     { fmt.Println(fQ(__q{42})) }

func CaseVarN() {
	var __n __n = 7
	println(__n + 1)
}

func CaseTypeSwitchRecvResult() {
	var a any = __q{3}
	switch __q := a.(type) {
	case __q:
		fmt.Println(__q.A)
	}
	fmt.Println(__q{4}.Get(), gQ().A, __q{A: 1})
}

func main() {}
`,
	{ targets: ["js", "both"] },
);

test("func Map keeps the runtime's Map (g01)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseFuncMap", "[2 4 6]\n");
});

test("func BigInt keeps the runtime's BigInt (g03)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseFuncBigInt", "123 3298534883328\n");
});

const runShadowStrictAndJsGlobalSuite = lazyAllTargetsSuite(`package main

import "fmt"

func Uint8Array(n int) []byte {
	return make([]byte, n)
}

func CaseUint8ArrayFunc() {
	b := Uint8Array(3)
	b[1] = 7
	fmt.Println(b, len(b))
}

func WeakMap() int { return 4 }

func CaseWeakMapFunc() {
	b := make([]byte, 6)
	c := b[1:3]
	println(WeakMap(), len(c), cap(c))
}

type yield struct{ X int }

func CaseYieldStruct() {
	y := yield{7}
	var a any = y
	_, ok := a.(yield)
	fmt.Println(y.X, ok)
	fmt.Printf("%T\\n", yield{})
}

type arguments struct{ X int }

func CaseArgumentsStruct() {
	a := arguments{3}
	b := a
	b.X++
	println(a.X, b.X)
}

type undefined struct{ X int }

func CaseUndefinedStruct() {
	var a any = undefined{1}
	_, ok := a.(undefined)
	println(ok)
}

func main() {}
`);

test("func Uint8Array keeps the typed array constructor (g04)", async () => {
	await runShadowStrictAndJsGlobalSuite("CaseUint8ArrayFunc", "[0 7 0] 3\n");
});

test("var Reflect keeps slice views writable (n01)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseVarReflect", "3 [1 9 3 4 5] [9 3] 4\n");
});

test("func Proxy keeps slice views iterable (n02)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseFuncProxy", "0 2\n1 3\n5 [2 3] 2\n");
});

test("func WeakMap keeps typed slice capacity (n05)", async () => {
	await runShadowStrictAndJsGlobalSuite("CaseWeakMapFunc", "4 2 5\n");
});

test("const NaN and var Infinity do not replace math.NaN and math.Inf (n06)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseConstNaNInfinity", "true +Inf 2 3\n");
});

test("var globalThis is a plain variable (n07)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseVarGlobalThis", "5\n");
});

test("func Int32Array and Float64Array keep typed slices (n15)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseFuncTypedArrays", "1 2 [0 0] [0 0]\n");
});

test("func ArrayBuffer and DataView keep byte slices (n21)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseFuncBuffers", "8 9 [1 2]\n");
});

section("Locals that shadow JS globals the output reads");

test("local NaN does not replace math.NaN (g10)", async () => {
	await runShadowJsLocalSuite("CaseLocalNaN", "true 2\n");
});

test("local Infinity does not replace math.Inf (g11)", async () => {
	await runShadowJsLocalSuite("CaseLocalInfinity", "+Inf false\n");
});

test("local BigInt keeps int64 multiplication (n09)", async () => {
	await runShadowJsLocalSuite("CaseLocalBigInt", "2199023255552\n");
});

test("parameter Uint8Array keeps make([]byte, n) (n10)", async () => {
	await runShadowJsLocalSuite("CaseParamUint8Array", "[0 0 0]\n");
});

test("named results and parameters NaN and Infinity (n13)", async () => {
	await runShadowJsLocalSuite(
		"CaseNamedResultsNaN",
		"true +Inf\ntrue\n1.5 2.5 8\n",
	);
});

test("range, type-switch, closure-parameter and for bindings named after globals", async () => {
	await runShadowJsLocalSuite(
		"CaseLoopBindingsGlobals",
		"0 1\n1 2\n4\n[0 0] true +Inf\n0\n1\n2199023255552\n",
	);
});

section("Variadic user functions named after JS globals");

test("func Map(xs ...int) called with ys... passes the slice", async () => {
	await assertJsTargetsOutput(
		`package main


func Map(xs ...int) int { return len(xs) }

func main() {
	ys := []int{1, 2, 3}
	println(Map(ys...), Map(1, 2), Map())
}
`,
		"3 2 0\n",
	);
});

section("templ and css components named after JS globals");

function templDom(files) {
	const { js } = withTempDir(files, (dir) => compileDir(dir));
	return runInDom(js, '<div id="app"></div>').document;
}

test("templ Map keeps the runtime's Map (t02)", () => {
	const document = templDom({
		"main.go": `package main
type K struct{ A, B int }
func main() {
	seen := map[K]bool{{1, 2}: true}
	if seen[K{1, 2}] {
		gom.Mount("#app", Page())
	}
}`,
		"page.templ": `package main
templ Map(msg string) {
	<p>{ msg }</p>
}
templ Page() {
	<div>
		@Map("a")
		@Map("b")
	</div>
}`,
	});
	const ps = document.querySelectorAll("#app p");
	assertEqual(ps.length, 2);
	assertEqual(ps[0].textContent, "a");
	assertEqual(ps[1].textContent, "b");
});

test("templ Array and css Object() keep Object.defineProperty (t01)", () => {
	const document = templDom({
		"main.go": `package main
func main() {
	gom.Mount("#app", Array("hi"))
}`,
		"page.templ": `package main

css Object() {
	color: red;
}

templ Array(msg string) {
	<span class={ Object() }>{ msg }</span>
}`,
	});
	const el = document.querySelector("#app span");
	assertEqual(el.textContent, "hi");
	assert(el.className.startsWith("gfc_Object_"), el.className);
});

section("Names that need no rename keep working");

test("func Set, String, Object, Array and TypeError coexist with struct-key maps (n04, n16, n20)", async () => {
	await runShadowJsPkgGlobalsSuite(
		"CaseSetStringObject",
		"2 s 1 true 2 3 4 5 1\n",
	);
});

test("methods and fields named Map, Set and Reflect stay properties (n22)", async () => {
	await runShadowJsLocalSuite(
		"CaseFieldsMapSetReflect",
		"3 7 [1 2] map[a:1]\n",
	);
});

test("a type parameter Map and a label Set are not renamed (n23)", async () => {
	await runShadowJsLocalSuite("CaseTypeParamLabel", "0 0\n1 0\n2 0\n2\n");
});

test("locals named Map, Object, Array, String, Number, Math, Error, Promise, undefined (n08, n11, n12, n14, g12)", async () => {
	await runShadowJsLocalSuite(
		"CaseLocalsBuiltins",
		"1 2 [3] s 4 5 6 7 8 [0 0]\n",
	);
});

section("Packages that export names shadowing JS globals");

const GLOBALS_UTIL = (target) => `//gofront:target ${target}
package util

func Map(n int) int { return n * 2 }

func Set(n int) int { return n + 1 }

func BigInt(n int) int64 { return int64(n) << 40 }

const NaN = 2.5

const Infinity = 7
`;

for (const target of ["js", "both", "wasm"]) {
	const runGlobalsUtilSuite = lazyHybridProjectSuite(
		{
			"util/u.go": GLOBALS_UTIL(target),
			"main.go": `package main

import (
	"fmt"
	"math"
	"./util"
)

func MainQualified() string {
	return fmt.Sprint(util.Map(3), util.Set(3), util.BigInt(3), util.NaN, util.Infinity,
		math.IsNaN(math.NaN()), math.Inf(1))
}

func main() {}
`,
			"dot.go": `package main

import (
	"fmt"
	"math"
	. "./util"
)

func MainDot() string {
	return fmt.Sprint(Map(3), Set(3), BigInt(3), NaN, Infinity,
		math.IsNaN(math.NaN()), math.Inf(1))
}
`,
		},
		{ exports: ["MainQualified", "MainDot"] },
	);

	test(`qualified use of a ${target} package exporting Map, Set, BigInt, NaN and Infinity`, async () => {
		const { mod, js } = await runGlobalsUtilSuite();
		assertEqual(mod.MainQualified(), "6 4 3298534883328 2.5 7 true +Inf");
		assert(js.includes("Map$"), "the exported Map is bound as Map$");
	});

	test(`dot-importing a ${target} package exporting Map, Set, BigInt, NaN and Infinity`, async () => {
		const { mod } = await runGlobalsUtilSuite();
		assertEqual(mod.MainDot(), "6 4 3298534883328 2.5 7 true +Inf");
	});
}

for (const target of ["js"]) {
	test(`a ${target} package var named after a global is readable and writable from main`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

var Set = 3

var Proxy = []int{1, 2}

func Bump() { Set++ }
`,
				"main.go": `package main

import (
	"fmt"
	"./util"
)

func Main() string {
	util.Bump()
	util.Set += 10
	return fmt.Sprint(util.Set, util.Proxy, len(util.Proxy[:1]))
}
`,
			},
			{ exports: ["Main"] },
		);
		assertEqual(mod.Main(), "14 [1 2] 1");
	});
}

section("User names that start with __");

test("var __append does not clash with the append helper (g09)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseVarAppend", "[1 7] 7\n");
});

test("func __len does not clash with the len helper (n17)", async () => {
	await runShadowJsPkgGlobalsSuite("CaseFuncLen", "20 2\n");
});

test("local __append does not replace the append helper (n18)", async () => {
	await runShadowJsLocalSuite("CaseLocalAppend", "[1 7] 7\n");
});

test("range-over-func with an assigned loop variable still works (synthesised yield names)", async () => {
	await runShadowJsLocalSuite("CaseRangeOverFuncYield", "0\n1\n2\nlast 2\n");
});

test("locals named __r, recv and args keep working (n19)", async () => {
	await runShadowLocalSuiteA("CaseLocalsRRecvArgs", "1 2 [3 3]\n");
});

for (const target of ["both", "wasm"]) {
	test(`a ${target} package with func __len, __gfw_i64in and __w works from a js main (h07, h08)`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

func __len(x []int) int { return len(x) * 10 }

func __gfw_i64in(n int) int { return n + 1 }

func __w(n int) int { return n * 2 }

func Size(xs []int) int { return __len(xs) + __gfw_i64in(1) + __w(3) }
`,
				"main.go": `package main

import (
	"fmt"
	"./util"
)

func Main() string {
	return fmt.Sprint(util.Size([]int{1, 2}), len([]int{1}), len("abc"))
}
`,
			},
			{ exports: ["Main"] },
		);
		assertEqual(mod.Main(), "28 1 3");
	});
}

test("types named with a __ prefix keep their class name in every use", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type __q struct{ A int }

func (q __q) Get() int { return q.A }
func (q *__q) Set(n int) { q.A = n }

type __n int

type __i interface{ Get() int }

type __g[T any] struct{ V T }

func conv(x int) __n { return __n(x) }

func main() {
	x := __q{1}
	y := x
	y.Set(5)
	var i __i = y
	var p *__q = &x
	n := conv(3)
	g := __g[int]{V: 4}
	var a any = x
	_, ok := a.(__q)
	switch v := a.(type) {
	case __q:
		fmt.Println("q", v.A)
	}
	m := map[__q]int{x: 1}
	s := []__q{{2}, {3}}
	fmt.Println(x, y == x, i.Get(), p.A, n, g, ok, m[x], s, new(__q).A, make([]__n, 2))
	fmt.Printf("%T %T\\n", x, n)
}
`,
		"q 1\n{1} false 5 1 3 {4} true 1 [{2} {3}] 0 [0 0]\nmain.__q main.__n\n",
	);
});

test("a local variable named after a declared type is not treated as the type", async () => {
	await runShadowTypeValueSuite("CaseLocalProxyVar", "5\n");
	await runShadowTypeValueSuite("CaseLocalQVar", "7\n");
});

test("a local type does not stop another function's variable of that name being renamed", async () => {
	await runShadowJsLocalSuite("CaseLocalTypeVar", "7 2\n");
});

test("a package named with a __ prefix keeps its namespace name", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `package util

func Answer() int { return 42 }
`,
			"main.go": `package main

import __u "./util"

func Main() int { return __u.Answer() }
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), 42);
});

for (const [comp, param] of [
	["Page", "__x"],
	["Page", "BigInt"],
]) {
	test(`templ case expressions after the first are renamed too (${param})`, () => {
		const document = templDom({
			"main.go": `package main
func main() {
	gom.Mount("#app", ${comp}("b"))
}`,
			"page.templ": `package main

templ ${comp}(${param} string) {
	switch "b" {
	case "a", ${param}:
		<p>hit</p>
	default:
		<p>miss</p>
	}
}`,
		});
		assertEqual(document.querySelector("#app p").textContent, "hit");
	});
}

section("Value bindings named after a type");

for (const [name, readCase, paramCase] of [
	["Proxy", "CaseShadowProxyRead", "CaseParamProxy"],
	["__q", "CaseShadowQRead", "CaseParamQ"],
]) {
	test(`${name} := ${name}{...} reads the value after its declaration`, async () => {
		await runShadowTypeValueSuite(
			readCase,
			`${name === "Proxy" ? 99 : 42}\n3 {3}\n`,
		);
	});

	test(`func f(${name} ${name}) reads the parameter in its body`, async () => {
		await runShadowTypeValueSuite(paramCase, `${name === "Proxy" ? 99 : 42}\n`);
	});
}

test("var __n __n = 7 reads the variable after its declaration", async () => {
	await runShadowTypeValueSuite("CaseVarN", "8\n");
});

test("type switch binding, receiver and result named after a type are values", async () => {
	await runShadowTypeValueSuite("CaseTypeSwitchRecvResult", "3\n4 5 {1}\n");
});

section("Packages named with a __ prefix");

const UNDERSCORE_PKG = `package __u

type T struct{ A int }

func (t T) Get() int { return t.A }

type S struct{ B int }

type G[X any] struct{ V X }

func (g G[X]) Pick() X { return g.V }

func N(n int) int { return n * 2 }

func Answer() int { return 42 }
`;

for (const [label, pkgFile, importLine] of [
	["package __u", UNDERSCORE_PKG, 'import "./util"'],
	[
		"import __u",
		UNDERSCORE_PKG.replace("package __u", "package util"),
		'import __u "./util"',
	],
]) {
	test(`types of a __ prefixed package keep working (${label})`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": pkgFile,
				"main.go": `package main

${importLine}

func Main() int {
	v := __u.T{A: 10}
	s := __u.S{B: 5}
	var a any = v
	_, ok := a.(__u.T)
	p := new(__u.T)
	g := __u.G[int]{V: 4}
	if !ok {
		return -1
	}
	return v.Get() + s.B + __u.Answer() + __u.N(5) + p.A + g.Pick()
}
`,
			},
			{ exports: ["Main"] },
		);
		assertEqual(mod.Main(), 71);
	});
}

test("members of a __ prefixed package keep working", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `package __u

func Answer() int { return 42 }

var V = 8
`,
			"main.go": `package main

import "./util"

func Main() int { return __u.Answer() + __u.V }
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), 50);
});

section("Dot-imported exported types");

const DOT_TYPES_UTIL = `package __u

type S struct{ B int }

type G[X any] struct{ V X }

func (g G[X]) Pick() X { return g.V }

func Answer() int { return 42 }

var V = 8
`;

const runDotTypesSuite = lazyHybridProjectSuite(
	{
		"util/u.go": DOT_TYPES_UTIL,
		"main.go": `package main

import . "./util"

func CaseComposite() int {
	s := S{B: 5}
	var a any = s
	_, ok := a.(S)
	p := new(S)
	if !ok {
		return -1
	}
	return s.B + p.B + Answer() + V
}

func CaseShadowVar() int {
	S := S{42}
	return S.B
}

func CaseGeneric() int {
	g := G[int]{V: 9}
	return g.Pick()
}

func CaseTypeSwitch() int {
	var a any = S{B: 3}
	switch v := a.(type) {
	case S:
		return v.B
	}
	return -1
}

func main() {}
`,
	},
	{
		exports: [
			"CaseComposite",
			"CaseShadowVar",
			"CaseGeneric",
			"CaseTypeSwitch",
		],
	},
);

for (const [label, caseName, want] of [
	[
		"composite literal, assertion and new of an exported type",
		"CaseComposite",
		55,
	],
	[
		"a variable that shares its name with the dot-imported type",
		"CaseShadowVar",
		42,
	],
	["a generic exported type", "CaseGeneric", 9],
	[
		"type switch case and conversion of dot-imported types",
		"CaseTypeSwitch",
		3,
	],
]) {
	test(`dot-imported package: ${label}`, async () => {
		const { mod } = await runDotTypesSuite();
		assertEqual(mod[caseName](), want);
	});
}

section("Renames follow the binding a name resolves to");

const runImportedTypeVarsSuite = lazyHybridProjectSuite(
	{
		"util/u.go": `package util

type Array int
type Map int
type Proxy int
type N int
`,
		"main.go": `package main

import "./util"

var Array util.Array = 5
var Map util.Map = 5
var Proxy util.Proxy = 5
var __n util.N = 5

func MainArray() int { return int(Array) }
func MainMap() int   { return int(Map) }
func MainProxy() int { return int(Proxy) }
func MainN() int     { return int(__n) }

func main() {}
`,
	},
	{ exports: ["MainArray", "MainMap", "MainProxy", "MainN"] },
);

const runImportedStructVarsSuite = lazyHybridProjectSuite(
	{
		"util/u.go": `package util

type A struct{ X int }
type Proxy struct{ X int }
`,
		"main.go": `package main

import "./util"

var __A = util.A{X: 5}
var Proxy = util.Proxy{X: 5}

func MainA() int     { return __A.X }
func MainProxy() int { return Proxy.X }

func main() {}
`,
	},
	{ exports: ["MainA", "MainProxy"] },
);

const runLocalTypeVsPkgVarSuite = lazyHybridProjectSuite(
	{
		"main.go": `package main

func other__A() int {
	type __A = int
	var x __A = 3
	return x
}

var __A = 7

func Main__A() int { return __A + other__A() }

func otherMap() int {
	type Map = int
	var x Map = 1
	return x
}

var Map = 7

func MainMap() int { return Map + otherMap() }

func otherProxy() int {
	type Proxy = int
	var x Proxy = 1
	return x
}

var Proxy = 7

func MainProxy() int { return Proxy + otherProxy() }

func main() {}
`,
	},
	{ exports: ["Main__A", "MainMap", "MainProxy"] },
);

// `typeName` is the imported type's name: another package can name only what
// it exports, so a `__` name is read through an exported type.
for (const [name, typeName, fnName] of [
	["Array", "Array", "MainArray"],
	["Map", "Map", "MainMap"],
	["Proxy", "Proxy", "MainProxy"],
	["__n", "N", "MainN"],
]) {
	test(`package var ${name} of an imported type ${name === typeName ? "of the same name" : "named differently"}`, async () => {
		const { mod } = await runImportedTypeVarsSuite();
		assertEqual(mod[fnName](), 5);
	});
}

for (const [name, typeName, fnName] of [
	["__A", "A", "MainA"],
	["Proxy", "Proxy", "MainProxy"],
]) {
	test(`package var ${name} of an imported struct type ${name === typeName ? "of the same name" : "named differently"}`, async () => {
		const { mod } = await runImportedStructVarsSuite();
		assertEqual(mod[fnName](), 5);
	});
}

for (const [name, fnName, want] of [
	["__A", "Main__A", 10],
	["Map", "MainMap", 8],
	["Proxy", "MainProxy", 8],
]) {
	test(`package var ${name} next to a local type of the same name in another function`, async () => {
		const { mod } = await runLocalTypeVsPkgVarSuite();
		assertEqual(mod[fnName](), want);
	});
}

section("Type parameters named like runtime helpers or JS globals");

const TYPE_PARAM_NAMES = ["__T", "Proxy", "Map", "BigInt", "delete"];

const runTpNewSuite = lazyHybridProjectSuite(
	{
		"main.go": `package main

${TYPE_PARAM_NAMES.map(
	(tp) => `func f_${tp}[${tp} any]() *${tp} { return new(${tp}) }

type Box_${tp}[${tp} any] struct{ V ${tp} }

func (b Box_${tp}[${tp}]) ZeroPtr() *${tp} { return new(${tp}) }

func Main_${tp}() int {
	a := *f_${tp}[string]() + "!"
	b := *(&Box_${tp}[string]{V: "x"}).ZeroPtr() + "!"
	return len(a) + len(b) + *f_${tp}[int]() - 2
}
`,
).join("\n")}

func main() {}
`,
	},
	{ exports: TYPE_PARAM_NAMES.map((tp) => `Main_${tp}`) },
);

const runTpAssertSuite = lazyHybridProjectSuite(
	{
		"main.go": `package main

${TYPE_PARAM_NAMES.map(
	(tp) => `func g_${tp}[${tp} comparable](x ${tp}) int {
	m := map[${tp}]int{x: 3}
	s := []${tp}{x, x}
	a := new([2]${tp})
	var i any = &x
	_, ok := i.(*${tp})
	var j any = s
	_, ok2 := j.([]${tp})
	p := (*${tp})(nil)
	n := 0
	if ok && ok2 && p == nil {
		n = 1
	}
	return m[x] + len(s) + len(a) + n
}

func Assert_${tp}() int { return g_${tp}[int](4) }
`,
).join("\n")}

func main() {}
`,
	},
	{ exports: TYPE_PARAM_NAMES.map((tp) => `Assert_${tp}`) },
);

for (const tp of TYPE_PARAM_NAMES) {
	test(`new(${tp}) of a type parameter`, async () => {
		const { mod } = await runTpNewSuite();
		assertEqual(mod[`Main_${tp}`](), 0);
	});

	test(`composite and assertion forms of type parameter ${tp}`, async () => {
		const { mod } = await runTpAssertSuite();
		assertEqual(mod[`Assert_${tp}`](), 8);
	});
}

section("__ members of wasm package structs");

test("a __ field and interface method of a wasm struct are used through exported members from a js main", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target wasm
package util

type Rec struct {
	__t int
	N   int
}

func (r Rec) __twice() int { return r.__t * 2 }

func (r Rec) Twice() int { return r.__twice() }

type Sizer interface {
	__twice() int
	Twice() int
}

func New(t, n int) *Rec { return &Rec{__t: t, N: n} }

func AsSizer(r *Rec) Sizer { return r }

func (r *Rec) Set(t int) { r.__t = t }
`,
			"main.go": `package main

import (
	"fmt"
	"./util"
)

func Main() string {
	r := util.New(7, 8)
	r.Set(9)
	s := util.AsSizer(r)
	return fmt.Sprintf("%d %d %d", r.Twice(), r.N, s.Twice())
}
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), "18 8 18");
});

section("Class names that are JS strict-mode words");

test("type named yield keeps its class declaration valid", async () => {
	await runShadowStrictAndJsGlobalSuite(
		"CaseYieldStruct",
		"7 true\nmain.yield\n",
	);
});

test("type named arguments keeps its class declaration valid", async () => {
	await runShadowStrictAndJsGlobalSuite("CaseArgumentsStruct", "3 4\n");
});

test("type named undefined works with type assertions", async () => {
	await runShadowStrictAndJsGlobalSuite("CaseUndefinedStruct", "true\n");
});

test("named non-struct type named yield with methods", async () => {
	await assertAllTargetsOutput(
		`package main


type yield int

func (y yield) Dbl() yield { return y * 2 }

func main() {
	var a any = yield(4).Dbl()
	v, ok := a.(yield)
	println(v, ok)
	p := new(yield)
	*p = 3
	println(*p)
}
`,
		"8 true\n3\n",
	);
});

section("Locals named after their own type");

const runShadowLocalSuiteA = lazyAllTargetsSuite(`package main

import "fmt"

func CaseLocalsRRecvArgs() {
	__r := 1
	recv := 2
	args := []int{3}
	args = append(args, __r+recv)
	fmt.Println(__r, recv, args)
}

type T int

func (t T) Dbl() T { return t * 2 }

func CaseLocalNamedTypeMethod() {
	var T T = 4
	println(T.Dbl())
}

func gParamT(T T) int { return int(T.Dbl()) }

func CaseParamNamedTypeMethod() {
	println(gParamT(5))
}

type R struct{ N int }

func (r R) M() int { return r.N + 1 }

func CaseLocalStructNamedType() {
	var R R
	R.N = 4
	println(R.M())
	var a any = R
	_, ok := a.(struct{ N int })
	println(ok)
}

func fSwitchT(x any) T {
	switch T := x.(type) {
	case T:
		return T.Dbl()
	}
	return 0
}

func hNamedT() (T T) {
	T = 6
	return T.Dbl()
}

func CaseSwitchAndNamedResultT() {
	println(fSwitchT(T(4)), hNamedT())
}

type Base struct{ X int }
type Sub Base

func CaseVarNamedSub() {
	var Sub Sub
	Sub.X = 7
	println(Sub.X)
}

type MyErr struct{ Msg string }

func (MyErr) Error() string { return "e" }

func f1Err() {
	type error struct{ Msg string }
	_ = error{}
}

func f2Err() error { return MyErr{} }

func CaseLocalErrorNoLeak() {
	f1Err()
	fmt.Println(f2Err())
}

func CaseLocalAnyInt() {
	type any = int
	var x any = 3
	fmt.Println(x + 1)
}

func CaseLocalLenClosure() {
	len := func() int { return 1 }
	fmt.Println(len())
}

func fLenParam(len int) int { return len + 1 }

func CaseParamLenCopyNew() {
	copy := 5
	new := 2
	fmt.Println(fLenParam(1), copy, new)
}

func CaseLocalComparableAlias() {
	type comparable = int
	var x comparable = 7
	fmt.Println(x + 1)
}

func CaseDeferBuiltinMapLen() {
	m := map[string]int{"a": 1}
	defer fmt.Println(len(m))
	defer delete(m, "a")
}

func fPanicRecover() (s string) {
	defer func() { s = fmt.Sprint(recover()) }()
	defer panic("boom")
	return "no"
}

func CaseDeferBuiltinPanicRecover() {
	fmt.Println(fPanicRecover())
}

func CaseLocalsTrueFalseNil() {
	true := 1
	fmt.Println(true)
	nil := 2
	fmt.Println(nil)
	false := "f"
	fmt.Println(false)
}

func CaseUnshadowedTrueFalseNil() {
	x := true
	var y error = nil
	var z *int = nil
	fmt.Println(x, false, y == nil, z == nil)
	switch v := any(1).(type) {
	case nil:
		fmt.Println("nil", v)
	default:
		fmt.Println("other")
	}
}

func fLocalTrue() int {
	true := 5
	return true
}

func CaseLocalTrueNoLeak() {
	fmt.Println(fLocalTrue(), true)
}

func main() {}
`);

const runShadowLocalSuiteB = lazyAllTargetsSuite(`package main

import "fmt"

func fLocalTypeTrue() int {
	type true int
	var x true = 7
	{
		type true string
		var y true = "s"
		_ = y
	}
	return int(x)
}

func CaseLocalTypeTrue() { fmt.Println(fLocalTypeTrue(), true) }

func fLocalTypeFalse() int {
	type false int
	var x false = 7
	{
		type false string
		var y false = "s"
		_ = y
	}
	return int(x)
}

func CaseLocalTypeFalse() { fmt.Println(fLocalTypeFalse(), false) }

func fLocalTypeNil() int {
	type nil int
	var x nil = 1
	return int(x)
}

func CaseLocalTypeNil() {
	var p *int = nil
	fmt.Println(fLocalTypeNil(), p == nil)
}

func fLocalTypeNilAlias() int {
	type nil = int
	var x nil = 1
	return int(x)
}

func CaseLocalTypeNilAlias() {
	var p *int = nil
	fmt.Println(fLocalTypeNilAlias(), p == nil)
}

func CaseLabelsTrueFalse() {
true:
	for {
		break true
	}
false:
	for i := 0; i < 2; i++ {
		continue false
	}
	fmt.Println("ok")
}

type Q string

func aBlockQ() {
	type Q struct{ X int }
	fmt.Println(Q{1})
}

func CaseBlockFuncOwnQ() {
	aBlockQ()
	{
		type Q float64
		fmt.Println(Q(2.5))
	}
	var q Q = "pkg"
	fmt.Println(q)
}

func CaseLocalTypeMap() {
	type Map struct{ N int }
	fmt.Printf("%v %T\\n", Map{2}, Map{2})
}

func CaseUnshadowedTypeConvs() {
	f := 1.5
	println(int(f), string(rune(65)), len([]byte("a")))
}

func CaseShadowedIntOneArg() {
	int := func(x float64) float64 { return x * 2 }
	fmt.Println(int(1.5))
}

func CaseDeferShadowedInt() {
	int := func(x int64) { println(x) }
	defer int(7)
}

var arrLenA [len([2][3]int{}[int(0)])]int
var arrLenB [len([3]int{int(1)})]int

func CaseConstLenTypeConv() {
	println(len(arrLenA), len(arrLenB))
}

func half[int32 any](x float64, _ int32) float64 { return x / 2 }

func CaseTypeParamInt32() {
	fmt.Println(half(5, "a"))
}

type T int

func CaseLocalFuncNamedT() {
	T := func(x int) int { return x }
	println(T(2))
}

func fBindT(T T, x T) T    { return T + x }
func gBindT(a int) (r T) { r = T(a); return }

func CaseParamTypesBeforeBind() {
	println(fBindT(1, 2), gBindT(4))
}

func CaseNestedLocalTypeShadowsValue() {
	x := 1
	{
		type x int
		var y x = 7
		println(y)
	}
	println(x)
}

func CaseVarInnerBlockClause() {
	var a any = 1
	switch v := a.(type) {
	case int:
		{
			var v = v * 2
			println(v)
		}
	case string:
		var w = 1
		println(v, w)
	}
	x := 1
	{
		var x = 2
		println(x)
	}
	println(x)
}

func main() {}
`);

test("local named after its type calls static methods (F3)", async () => {
	await runShadowLocalSuiteA("CaseLocalNamedTypeMethod", "8\n");
});

test("parameter named after its type calls static methods", async () => {
	await runShadowLocalSuiteA("CaseParamNamedTypeMethod", "10\n");
});

test("local struct named after its struct type", async () => {
	await runShadowLocalSuiteA("CaseLocalStructNamedType", "5\nfalse\n");
});

test("type switch binding and named result named after a type", async () => {
	await runShadowLocalSuiteA("CaseSwitchAndNamedResultT", "8 12\n");
});

test("a variable named after a defined struct type without methods", async () => {
	await runShadowLocalSuiteA("CaseVarNamedSub", "7\n");
});

// ── Predeclared names shadowed by user declarations ──────────

const prog = (body) => `package main\n\nimport "fmt"\n\n${body}\n`;

const runShadowInt32AliasSuite = lazyAllTargetsSuite(`package main

import "fmt"

type int32 = string

func CaseNestedLocalInt32Alias() {
	var a int32 = "hi"
	{
		type int32 = bool
		var b int32 = true
		_ = b
	}
	var c int32 = a
	fmt.Println(c)
}

func CasePkgInt32Alias() {
	var x int32 = "a"
	fmt.Println(x)
}

func main() {}
`);

const runShadowErrorTypeSuite = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"strconv"
)

type error int

func CasePkgErrorPrintln() {
	var e error = 3
	fmt.Println(e)
}

func CasePkgErrorPrintCompiles() {
	var e error = 3
	_ = e
	fmt.Print("")
}

func CasePkgErrorWithStdlib() {
	var e error = 3
	_, err := strconv.Atoi("x")
	fmt.Println(e, err != nil)
	if err != nil {
		fmt.Println(err.Error())
	}
}

func main() {}
`);

test("a local type named error does not leak to other functions", async () => {
	await runShadowLocalSuiteA("CaseLocalErrorNoLeak", "e\n");
});

test("nested local types of one name keep their own scope", async () => {
	await runShadowInt32AliasSuite("CaseNestedLocalInt32Alias", "hi\n");
});

test("a package-level type int32 shadows the predeclared type", async () => {
	await runShadowInt32AliasSuite("CasePkgInt32Alias", "a\n");
});

const runShadowPkgMiscSuite = lazyAllTargetsSuite(`package main

import "fmt"

type any = int
type comparable = int

func max(a, b int) int { return a }
func append(x int) int { return x + 1 }
func println(s string) {}
func panic(s string)   { fmt.Println("p", s) }
func make(x int) int   { return x + 1 }

func CaseAnyAlias() {
	var x any = 3
	fmt.Println(x + 1)
}

func CaseMaxFunc() { fmt.Println(max(1, 2)) }

func CaseAppendFunc() { fmt.Println(append(1)) }

func CasePrintlnFunc() { println("x") }

func CaseComparableAlias() {
	var x comparable = 7
	fmt.Println(x + 1)
}

func CasePanicFunc() {
	xs := []int{1}
	i := 0
	panic("a")
	fmt.Println(xs[i])
}

func CaseMakeMap() {
	fmt.Println(map[string]int{"a": 1}, make(1))
}

func CaseAppendMapSlice() {
	fmt.Println(map[string]int{"a": 1}, []int{1}, append(2))
}

func main() {}
`);

test("a package-level type any shadows the predeclared alias", async () => {
	await runShadowPkgMiscSuite("CaseAnyAlias", "4\n");
});

test("a package-level type error prints through fmt.Println", async () => {
	await runShadowErrorTypeSuite("CasePkgErrorPrintln", "3\n");
});

test("a package-level type error with fmt.Print compiles on every target", async () => {
	await runShadowErrorTypeSuite("CasePkgErrorPrintCompiles", "");
});

test("an error-returning stdlib call still works next to a package-level type error", async () => {
	await runShadowErrorTypeSuite(
		"CasePkgErrorWithStdlib",
		'3 true\nstrconv.Atoi: parsing "x": invalid syntax\n',
	);
});

test("a local type any = int still works", async () => {
	await runShadowLocalSuiteA("CaseLocalAnyInt", "4\n");
});

test("func len shadows the builtin", async () => {
	await assertAllTargetsOutput(
		prog(`func len() int { return 1 }

func main() { fmt.Println(len()) }`),
		"1\n",
	);
});

test("a local len closure shadows the builtin", async () => {
	await runShadowLocalSuiteA("CaseLocalLenClosure", "1\n");
});

test("func max shadows the builtin", async () => {
	await runShadowPkgMiscSuite("CaseMaxFunc", "1\n");
});

test("func append shadows the builtin", async () => {
	await runShadowPkgMiscSuite("CaseAppendFunc", "2\n");
});

test("func println shadows the builtin", async () => {
	await runShadowPkgMiscSuite("CasePrintlnFunc", "");
});

test("parameter len and locals named copy and new are plain values", async () => {
	await runShadowLocalSuiteA("CaseParamLenCopyNew", "2 5 2\n");
});

// ── Defined package-level types named after predeclared types ──

const runShadowInt32StrSuite = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"fmt"
)

type int32 string

func CaseDefInt32StrPrint() {
	var x int32 = "hi"
	fmt.Printf("%T %v\\n", x, x)
}

type S struct{ X int32 }

func CaseDefInt32StrJson() {
	b, _ := json.Marshal(S{X: "hi"})
	fmt.Println(string(b))
}

func fInt32() int32 { return "ok" }

func CaseDefInt32StrResult() { fmt.Println(fInt32()) }

func main() {}
`);

test("a defined type int32 string prints with %T and %v", async () => {
	await runShadowInt32StrSuite("CaseDefInt32StrPrint", "main.int32 hi\n");
});

test("a defined type int32 int supports arithmetic and printing", async () => {
	await assertAllTargetsOutput(
		prog(`type int32 int

func main() {
	var v int32 = 7
	fmt.Println(v + 1)
}`),
		"8\n",
	);
});

test("a defined struct type any prints its fields", async () => {
	await assertAllTargetsOutput(
		prog(`type any struct{ X int }

func main() {
	v := any{X: 7}
	fmt.Println(v)
}`),
		"{7}\n",
	);
});

test("a defined type int32 works as a struct field under json.Marshal", async () => {
	await runShadowInt32StrSuite("CaseDefInt32StrJson", '{"X":"hi"}\n');
});

test("a defined type int32 as a function result", async () => {
	await runShadowInt32StrSuite("CaseDefInt32StrResult", "ok\n");
});

test("a package-level type comparable shadows the predeclared constraint", async () => {
	await runShadowPkgMiscSuite("CaseComparableAlias", "8\n");
});

test("a local type comparable shadows the predeclared constraint", async () => {
	await runShadowLocalSuiteA("CaseLocalComparableAlias", "8\n");
});

// ── Calls to user declarations spelled like builtins ─────────

test("a user len in an index expression is an ordinary call", async () => {
	await assertAllTargetsOutput(
		prog(`func len() int { return 1 }

func main() {
	xs := []int{10, 20, 30}
	fmt.Println(xs[len()])
}`),
		"20\n",
	);
});

test("a user len as a loop bound is an ordinary call", async () => {
	await assertAllTargetsOutput(
		prog(`func len() int { return 3 }

func main() {
	xs := []int{1, 2, 3, 4, 5}
	s := 0
	for i := 0; i < len(); i++ {
		s += xs[i]
	}
	fmt.Println(s)
}`),
		"6\n",
	);
});

test("a user panic does not terminate a function", () => {
	const { errors } = compile(
		prog(`func panic() {}

func f() int { panic() }

func main() { fmt.Println(f()) }`),
	);
	assertErrorContains(errors, "missing return");
});

test("a user println that recovers catches a deferred panic", async () => {
	await assertAllTargetsOutput(
		prog(`func println() { _ = recover() }

func f() {
	defer println()
	panic("boom")
}

func main() {
	f()
	fmt.Println("done")
}`),
		"done\n",
	);
});

test("a user panic statement is not a terminating builtin in JS output", async () => {
	await runShadowPkgMiscSuite("CasePanicFunc", "p a\n1\n");
});

test("deferred builtins are called directly, not hoisted into a variable", async () => {
	await runShadowLocalSuiteA("CaseDeferBuiltinMapLen", "1\n");
	await runShadowLocalSuiteA("CaseDeferBuiltinPanicRecover", "boom\n");
});

test("true, false and nil can be declared as locals", async () => {
	await runShadowLocalSuiteA("CaseLocalsTrueFalseNil", "1\n2\nf\n");
});

test("true, false and nil keep their universe meaning without a declaration", async () => {
	await runShadowLocalSuiteA(
		"CaseUnshadowedTrueFalseNil",
		"true false true true\nother\n",
	);
});

test("a local true does not leak to the next function", async () => {
	await runShadowLocalSuiteA("CaseLocalTrueNoLeak", "5 true\n");
});

test("every declaration form accepts true, false and nil", async () => {
	await assertAllTargetsOutput(
		prog(`type S struct{ nil int }

func f(false int) int { return false }

var true = 5

const nil = 7

func main() {
	s := S{nil: 3}
	fmt.Println(f(4), true, nil, s.nil)
	n := 0
	for nil := range 2 {
		n += nil + 10
	}
	fmt.Println(n)
}`),
		"4 5 7 3\n21\n",
	);
});

test("a local type named true or false is mangled and does not leak", async () => {
	await runShadowLocalSuiteB("CaseLocalTypeTrue", "7 true\n");
	await runShadowLocalSuiteB("CaseLocalTypeFalse", "7 false\n");
});

test("a local type named nil does not break nil", async () => {
	await runShadowLocalSuiteB("CaseLocalTypeNil", "1 true\n");
	await runShadowLocalSuiteB("CaseLocalTypeNilAlias", "1 true\n");
});

test("a package-level type named nil keeps generated code working", async () => {
	await assertAllTargetsOutput(
		prog(`type nil struct{ X int }

func main() {
	v := nil{X: 7}
	fmt.Println(v, []int{1, 2})
}`),
		"{7} [1 2]\n",
	);
});

test("array lengths of unshadowed true, false and nil are non-integer constants", () => {
	const cases = [
		[
			"const a = true\ntype A [a]int",
			"invalid array length a (bool constant): must be integer",
		],
		[
			"type A [true]int",
			"invalid array length true (bool constant): must be integer",
		],
		["type A [true == true]int", "(bool constant): must be integer"],
		[
			"type A [nil]int",
			"invalid array length nil (untyped nil): must be integer",
		],
	];
	for (const [decl, msg] of cases) {
		const { errors } = compile(`package main\n${decl}\nfunc main() {}\n`, {
			target: "js",
		});
		assertErrorContains(errors, msg);
	}
});

const runShadowNilIntSuite = lazyAllTargetsSuite(`package main

import "fmt"

type nil int

func CaseNilTypeAssert() {
	var v any = nil(5)
	x, ok := v.(nil)
	fmt.Println(x, ok)
}

func CaseNilTypeSwitch() {
	switch x := any(nil(3)).(type) {
	case nil:
		fmt.Println("matched nil type:", x)
	}
}

func main() {}
`);

test("nil in a type assertion or type switch honours a declared nil", async () => {
	await runShadowNilIntSuite("CaseNilTypeAssert", "5 true\n");
	await runShadowNilIntSuite("CaseNilTypeSwitch", "matched nil type: 3\n");
	await assertAllTargetsOutput(
		prog(`type nil interface{ M() }
type S struct{}

func (S) M() {}

func main() {
	switch x := any(S{}).(type) {
	case nil:
		x.M()
		fmt.Println("matched")
	}
}`),
		"matched\n",
	);
	const { errors } = compile(
		prog(`func main() {
	nil := 1
	fmt.Println(nil)
	switch any(1).(type) {
	case nil:
	}
}`),
		{ target: "js" },
	);
	assertErrorContains(errors, "nil (local variable) is not a type");
});

test("labels and branches named true or false compile", async () => {
	await runShadowLocalSuiteB("CaseLabelsTrueFalse", "ok\n");
});

for (const target of ["js", "wasm"]) {
	test(`a local type does not change a dot-imported variable of the same name (${target})`, async () => {
		const { mod } = await compileHybridProject(
			{
				"dot/d.go": `//gofront:target ${target}
package dot

var Q int = 4
`,
				"main.go": `package main

import . "./dot"

func Main() int {
	type Q struct{ X int }
	q := Q{X: 3}
	return q.X
}

func Outer() int { return Q + 1 }
`,
			},
			{ exports: ["Main", "Outer"] },
		);
		assertEqual(mod.Main(), 3);
		assertEqual(mod.Outer(), 5);
	});
}

test("a block-scoped type is unknown outside its block, a function-local one outside its function", () => {
	for (const body of [
		"func f() { type Q struct{ X int }; _ = Q{} }\nfunc main() { var q Q; _ = q }",
		"func main() { { type Q int; _ = Q(1) }; var q Q; _ = q }",
	]) {
		const { errors } = compile(`package main\n${body}\n`, { target: "js" });
		assertErrorContains(errors, "Unknown type 'Q'");
	}
});

test("each block and function keeps its own type of the same name", async () => {
	await runShadowLocalSuiteB("CaseBlockFuncOwnQ", "{1}\n2.5\npkg\n");
});

test("a generic use of an out-of-scope local type is an unknown type", () => {
	for (const body of [
		"func f() { type Q int; _ = Q(1) }\nfunc main() { var q Q[int]; _ = q }",
		"func f() { type Q int; _ = Q(1) }\nfunc main() { _ = Q[int]{} }",
	]) {
		const { errors } = compile(`package main\n${body}\n`, { target: "js" });
		assertErrorContains(errors, "Unknown type 'Q'");
	}
});

test("a local type named like a browser type leaves that type alone elsewhere", () => {
	const { errors } = compile(
		`package main
func f() { type WebGL2RenderingContext struct{ X int }; _ = WebGL2RenderingContext{X: 1} }
func main() { var d WebGL2RenderingContext; _ = d.getExtension("x") }
`,
		{ target: "js" },
	);
	assertEqual((errors ?? []).map((e) => e.message).join("\n"), "");
});

const runShadowFuncLenSuite = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"slices"
)

func len(x string) int { return 9 }

func CaseLenSlicesSort() {
	s := []int{3, 1}
	slices.Sort(s)
	fmt.Println(len("a"), s)
}

func CaseLenMapLiteral() {
	fmt.Println(map[string]int{"a": 1}, len("a"))
}

func main() {}
`);

test("a package function named len leaves the generated Go's len alone (R8.12, R8.13)", async () => {
	await runShadowFuncLenSuite("CaseLenSlicesSort", "9 [1 3]\n");
	await runShadowFuncLenSuite("CaseLenMapLiteral", "map[a:1] 9\n");
	await runShadowPkgMiscSuite("CaseMakeMap", "map[a:1] 2\n");
});

test("a package function named append leaves the generated Go's append alone", async () => {
	await runShadowPkgMiscSuite("CaseAppendMapSlice", "map[a:1] [1] 3\n");
});

const runShadowJsonCodecsSuite = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"fmt"
)

type T struct{ A []int }

func len(x int) int    { return 9 }
func append(x int) int { return x + 2 }

func CaseLenJson() {
	b, _ := json.Marshal(T{[]int{1}})
	fmt.Println(string(b), len(1))
}

func CaseAppendJson() {
	var t T
	_ = json.Unmarshal([]byte(\`{"A":[1,2]}\`), &t)
	fmt.Println(t.A, append(1))
}

func main() {}
`);

test("builtin-named package functions leave the json codecs alone (R8.14)", async () => {
	await runShadowJsonCodecsSuite("CaseLenJson", '{"A":[1]} 9\n');
	await runShadowJsonCodecsSuite("CaseAppendJson", "[1 2] 3\n");
});

const BUILTIN_VARARG_NAMES = ["len", "cap", "append", "make", "copy", "new"];

const runShadowBuiltinJsonSuite = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"fmt"
)

type T struct {
	A []int
	M map[string]int
}

${BUILTIN_VARARG_NAMES.map((name) => `func ${name}(x ...int) int { return 7 }`).join("\n")}

${BUILTIN_VARARG_NAMES.map(
	(name) => `func Case_${name}() {
	t := T{[]int{1, 2}, map[string]int{"a": 1}}
	b, _ := json.Marshal(t)
	var u T
	_ = json.Unmarshal(b, &u)
	fmt.Println(t, string(b), u, ${name}(1))
}`,
).join("\n")}

func main() {}
`);

for (const name of BUILTIN_VARARG_NAMES) {
	test(`a package function named ${name} leaves fmt and json alone`, async () => {
		await runShadowBuiltinJsonSuite(
			`Case_${name}`,
			'{[1 2] map[a:1]} {"A":[1,2],"M":{"a":1}} {[1 2] map[a:1]} 7\n',
		);
	});
}

const runShadowBuiltinTypesSuite = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"slices"
)

type copy int
type panic int

func CaseType_copy() {
	s := []int{2, 1}
	slices.Sort(s)
	fmt.Println(s, copy(3))
}

func CaseType_panic() {
	s := []int{2, 1}
	slices.Sort(s)
	fmt.Println(s, panic(3))
}

func main() {}
`);

for (const name of ["copy", "panic"]) {
	test(`a package type named ${name} leaves stdlib Go alone`, async () => {
		await runShadowBuiltinTypesSuite(`CaseType_${name}`, "[1 2] 3\n");
	});
}

section("Types named after JS built-ins and colliding type names");

// A type another package also declares is renamed `Name$$pkg`; generated Go
// and `%T` still spell it `pkg.Name`.
for (const target of ["both", "wasm"]) {
	test(`%T of a ${target} package type that collides with a main type is util.Box`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

type Box struct{ N int }

func Make(n int) Box { return Box{n} }
`,
				"main.go": `package main

import (
	"fmt"
	u "./util"
)

type Box struct{ M int }

func main() {
	fmt.Printf("%T %T\\n", u.Make(5), Box{1})
}
`,
			},
			{},
		);
		assertEqual(mod.__lines.join("\n"), "util.Box main.Box");
	});
}

test("%T of a renamed type reaches through a re-exporting package", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target both
package util

type Box struct{ N int }

func Make(n int) Box { return Box{n} }
`,
			"mid/m.go": `//gofront:target both
package mid

import "../util"

func Wrap(n int) util.Box { return util.Make(n) }
`,
			"main.go": `package main

import (
	"fmt"
	"./mid"
)

type Box struct{ M int }

func main() {
	fmt.Printf("%T %T\\n", mid.Wrap(5), Box{1})
}
`,
		},
		{},
	);
	assertEqual(mod.__lines.join("\n"), "util.Box main.Box");
});

test("a wasm package keeps a renamed type through stdlib pruning", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target wasm
package util

import (
	"errors"
	"fmt"
)

type Base struct{ ID int }

func (b *Base) Get() int { return b.ID }

type Box struct {
	Base
	N int
}

type BoxErr struct{ Code int }

func (e *BoxErr) Error() string { return fmt.Sprint("box ", e.Code) }

func Run() string {
	var m Box
	m.N = 42
	m.ID = 7
	var err error = &BoxErr{3}
	var target *BoxErr
	ok := errors.As(fmt.Errorf("wrap: %w", err), &target)
	return fmt.Sprint(m.N, m.Get(), ok, target.Code)
}
`,
			"main.go": `package main

import (
	"fmt"
	"./util"
)

type Box struct{ M int }

func main() {
	var b Box
	b.M = 1
	fmt.Println(util.Run(), b.M)
}
`,
		},
		{},
	);
	assertEqual(mod.__lines.join("\n"), "42 7 true 3 1");
});

const runShadowBuiltinNamedTypesSuite = lazyAllTargetsSuite(`package main

import "fmt"

type Map int
type Promise []int
type Symbol string

func CaseMapType() {
	var x Map = 5
	fmt.Printf("%v %T\\n", x, x)
}

func CasePromiseSymbolTypes() {
	p := Promise{1}
	s := Symbol("a")
	fmt.Println(p, s)
}

func main() {}
`);

test("F2: a method-less named type after a JS built-in runs on every target", async () => {
	await runShadowBuiltinNamedTypesSuite("CaseMapType", "5 main.Map\n");
});

test("F2b: Promise and Symbol named types run on every target", async () => {
	await runShadowBuiltinNamedTypesSuite("CasePromiseSymbolTypes", "[1] a\n");
});

test("F30: a wasm struct named WeakMap is usable from js main", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target wasm
package util

type WeakMap struct{ N int }

func Make(n int) WeakMap { return WeakMap{n} }
`,
			"main.go": `package main

import (
	"fmt"
	"./util"
)

func main() {
	var z util.WeakMap
	z.N = 2
	fmt.Println(util.Make(3).N, z.N)
	fmt.Printf("%T\\n", z)
}
`,
		},
		{},
	);
	assertEqual(mod.__lines.join("\n"), "3 2\nutil.WeakMap");
});

test("F30: a both package with type Map int is usable from js main", async () => {
	const { mod } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target both
package util

type Map int

func Make(n int) Map { return Map(n) }
`,
			"main.go": `package main

import (
	"fmt"
	"./util"
)

func main() {
	fmt.Println(util.Make(3))
}
`,
		},
		{},
	);
	assertEqual(mod.__lines.join("\n"), "3");
});

test("a type named after a built-in in two packages gets one suffix", async () => {
	const { mod, js } = await compileHybridProject(
		{
			"util/u.go": `//gofront:target wasm
package util

type WeakMap struct{ N int }

func Make(n int) WeakMap { return WeakMap{n} }
`,
			"other/o.go": `//gofront:target both
package other

type WeakMap int

func MakeOther(n int) WeakMap { return WeakMap(n) }
`,
			"main.go": `package main

import (
	"fmt"
	"./other"
	"./util"
)

func main() {
	fmt.Printf("%T %T\\n", util.Make(1), other.MakeOther(2))
}
`,
		},
		{},
	);
	assertEqual(mod.__lines.join("\n"), "util.WeakMap other.WeakMap");
	assert(!js.includes("$$util$$"), "type renamed twice");
	assert(!js.includes("$$other$$"), "type renamed twice");
});

test("a function-local type named Map keeps a local name", async () => {
	await runShadowLocalSuiteB("CaseLocalTypeMap", "{2} main.Map\n");
});

for (const target of ["both", "wasm"]) {
	test(`%T of a type parameter instantiated with a renamed ${target} type names its package`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

import "fmt"

type Box struct{ N int }
type Map int

func Show[T any](v T) string { return fmt.Sprintf("%T", v) }

func Name() string {
	return Show(Box{1}) + " " + Show(Map(2)) + " " + Show([]Box{})
}
`,
				"main.go": `package main

import (
	"fmt"
	"./util"
)

type Box struct{ M int }

func main() {
	fmt.Println(util.Name())
}
`,
			},
			{},
		);
		assertEqual(mod.__lines.join("\n"), "util.Box util.Map []util.Box");
	});
}

section("Shadowed type keywords as callees (Phase 5)");

const runShadowTypeKeywordCallsSuite = lazyAllTargetsSuite(`package main

func bool() int             { return 20 }
func error() int            { return 1 }
func float64(a, b int) int  { return a + b }

func CaseZeroArgKeywords() {
	string := func() int { return 3 }
	println(bool(), string(), error())
}

func CaseMultiArgFloat64() {
	println(float64(2, 5))
}

func main() {}
`);

test("zero-arg calls to shadowed type keywords (bool, string, error)", async () => {
	await runShadowTypeKeywordCallsSuite("CaseZeroArgKeywords", "20 3 1\n");
});

test("multi-arg call to a shadowed type keyword", async () => {
	await runShadowTypeKeywordCallsSuite("CaseMultiArgFloat64", "7\n");
});

test("unshadowed type keyword conversions still work", async () => {
	await runShadowLocalSuiteB("CaseUnshadowedTypeConvs", "1 A 1\n");
	const { errors } = compile(`package main
func main() { _ = int(1.5) }
`);
	assertErrorContains(errors, "truncated");
});

test("1-arg call to a shadowed type keyword resolves to the value in scope (L15i)", async () => {
	await runShadowLocalSuiteB("CaseShadowedIntOneArg", "3\n");
});

test("1-arg calls to shadowed string, error, bool and any call the values", async () => {
	await assertAllTargetsOutput(
		`package main


func string(x int) int { return x + 1 }
func error(x int) int { return x + 2 }

func main() {
	bool := func(x int) int { return x + 3 }
	any := func(x int) int { return x + 4 }
	println(string(10), error(10), bool(10), any(10))
}
`,
		"11 12 13 14\n",
	);
});

for (const target of ["both", "wasm"]) {
	test(`package-level func string() in ${target} util leaves string(b) conversion in main`, async () => {
		const { mod } = await compileHybridProject(
			{
				"util/u.go": `//gofront:target ${target}
package util

func string() int { return 9 }

func Call() int { return string() }
`,
				"main.go": `package main

import (
	"fmt"
	"./util"
)

func main() {
	b := []byte("hi")
	fmt.Println(util.Call(), string(b))
}
`,
			},
			{},
		);
		assertEqual(mod.__lines.join("\n"), "9 hi");
	});
}

test("unshadowed type keyword with wrong arg count and shadowed non-func report errors", () => {
	const r0 = compile(`package main
func main() { _ = int() }
`);
	assertErrorContains(r0.errors, "cannot convert 0 arguments to type int");

	const r2 = compile(`package main
func main() { _ = int(1, 2) }
`);
	assertErrorContains(r2.errors, "cannot convert 2 arguments to type int");

	const re = compile(`package main
func main() { _ = error() }
`);
	assertErrorContains(re.errors, "cannot convert 0 arguments to type error");

	const rnf = compile(`package main
func main() {
	int := 42
	_ = int(1)
}
`);
	assertErrorContains(rnf.errors, "Cannot call non-function type int");
});

test("defer rejects predeclared, parenthesised and named type conversions", () => {
	const cases = [
		[
			"predeclared int(x)",
			"package main\nfunc main() { x := 1; defer int(x) }\n",
		],
		[
			"parenthesised (int)(x)",
			"package main\nfunc main() { x := 1; defer (int)(x) }\n",
		],
		[
			"named type T(x)",
			"package main\ntype T int\nfunc main() { x := 1; defer T(x) }\n",
		],
	];
	for (const [label, src] of cases) {
		for (const target of ["js", "both", "wasm"]) {
			const res =
				target === "wasm" ? compileWasm(src) : compile(src, { target });
			assertErrorContains(
				res.errors,
				"defer requires a function call",
				`${label} (${target})`,
			);
		}
	}
});

test("defer allows calling a shadowed predeclared type name", async () => {
	await runShadowLocalSuiteB("CaseDeferShadowedInt", "7\n");
});

test("constant len() of array expressions with predeclared type conversions", async () => {
	await runShadowLocalSuiteB("CaseConstLenTypeConv", "3 3\n");
	const bad = compile(`package main
func idx() int { return 0 }
var a [len([2][3]int{}[idx()])]int
func main() { _ = a }
`);
	assertErrorContains(bad.errors, "invalid array length");
});

section("Package visibility: another package's unexported names");

// Compiles `main.go` (a js package importing `./util`) with `util` declared as
// `utilSrc` for the given target; returns the compile errors.
function foreignErrors(utilSrc, mainSrc, target) {
	return withTempDir(
		{
			"util/util.go": `//gofront:target ${target}\npackage util\n\n${utilSrc}`,
			"main.go": `package main\n\nimport "./util"\n\n${mainSrc}`,
		},
		(dir) => toCompileResult(() => compileDir(dir)).errors,
	);
}

const FOREIGN_NAMES_UTIL = `
func __Answer() int { return 42 }

func Answer() int { return 42 }

func Ä() int { return 1 }

type secret struct{ N int }

type box[T any] struct{ v T }

func Make() secret { return secret{1} }
`;

for (const target of ["js", "both", "wasm"]) {
	for (const [what, body] of [
		["a function named with a double underscore", "_ = util.__Answer()"],
		["a variable of an unexported type", "var x util.secret\n\t_ = x"],
		["a composite literal of an unexported type", "_ = util.secret{}"],
		[
			"a variable of an unexported generic type",
			"var g util.box[int]\n\t_ = g",
		],
	]) {
		test(`${what} of a ${target} package is not exported (E1, E3, E6)`, () => {
			const errors = foreignErrors(
				FOREIGN_NAMES_UTIL,
				`func main() {\n\t${body}\n}\n`,
				target,
			);
			assertErrorContains(errors, "not exported by package util");
		});
	}

	test(`a non-ASCII uppercase name of a ${target} package stays exported`, () => {
		const errors = foreignErrors(
			FOREIGN_NAMES_UTIL,
			"func main() {\n\t_ = util.Ä()\n\t_ = util.Answer()\n}\n",
			target,
		);
		assertEqual(errors.length, 0);
	});
}

section("Package visibility: dot imports bind exported names only");

// Compiles `main.go` (importing `./util` with `.`) with `util` declared as
// `utilSrc` for the given target; returns the compile errors.
function dotErrors(utilSrc, mainBody, target) {
	return withTempDir(
		{
			"util/util.go": `//gofront:target ${target}\npackage util\n\n${utilSrc}`,
			"main.go": `package main\n\nimport . "./util"\n\n${mainBody}`,
		},
		(dir) => toCompileResult(() => compileDir(dir)).errors,
	);
}

const DOT_UTIL = `
const hiddenC = 1

const Shown = 2

type box struct{ N int }

type Boxed[T any] struct{ V T }

type hiddenG[T any] struct{ v T }

func secret() int { return 1 }

func Pub() int { return Shown }
`;

for (const target of ["js", "both", "wasm"]) {
	for (const [what, body, want] of [
		["function", "_ = secret()", "Undefined: 'secret'"],
		["type", "var b box\n\t_ = b", "Unknown type 'box'"],
		["constant", "_ = hiddenC", "Undefined: 'hiddenC'"],
		["generic type", "var g hiddenG[int]\n\t_ = g", "Unknown type 'hiddenG'"],
	]) {
		test(`a dot import of a ${target} package does not bind its unexported ${what}`, () => {
			const errors = dotErrors(
				DOT_UTIL,
				`func main() {\n\t${body}\n}\n`,
				target,
			);
			assertErrorContains(errors, want);
		});
	}

	test(`a dot import of a ${target} package binds its exported names`, () => {
		const errors = dotErrors(
			DOT_UTIL,
			"func main() {\n\tvar g Boxed[int]\n\t_ = g\n\tprintln(Pub(), Shown)\n}\n",
			target,
		);
		assertEqual(errors.length, 0);
	});
}

// A value of an unexported type an exported function returns reaches the
// codecs (json, fmt) of the importing file, which the generated Go names
// unqualified: it must resolve there, though user code cannot name it.
const DOT_CODEC_UTIL = `package util

type box struct{ N int }

type pair[T any] struct{ A, B T }

func NewBox() box { return box{1} }

func NewPair() pair[int] { return pair[int]{2, 3} }
`;

for (const target of ["js", "both", "wasm"]) {
	for (const [what, body, want] of [
		[
			"json.Marshal",
			"b, _ := json.Marshal(NewBox())\n\tfmt.Println(string(b))",
			'{"N":1}\n',
		],
		[
			"json.Unmarshal",
			'x := NewBox()\n\t_ = json.Unmarshal([]byte(`{"N":5}`), &x)\n\tfmt.Println(x)',
			"{5}\n",
		],
		["fmt %v", 'fmt.Println(fmt.Sprintf("%v", NewBox()))', "{1}\n"],
		["fmt %+v", 'fmt.Println(fmt.Sprintf("%+v", NewBox()))', "{N:1}\n"],
		[
			"json.Marshal of a generic type",
			"b, _ := json.Marshal(NewPair())\n\tfmt.Println(string(b))",
			'{"A":2,"B":3}\n',
		],
	]) {
		test(`a dot import of a ${target} package passes an unexported type to ${what}`, async () => {
			await assertOutput(
				`package main

import (
	"encoding/json"
	"fmt"
	. "./util"
)

var _ = fmt.Sprint(1)

var _, _ = json.Marshal(1)

func main() {
	${body}
}
`,
				want,
				{
					targets: [target],
					files: { "util/util.go": DOT_CODEC_UTIL },
				},
			);
		});
	}

	test(`a dot import of a ${target} package still hides an unexported type from user code`, () => {
		const errors = dotErrors(
			DOT_CODEC_UTIL.replace("package util\n", ""),
			'import "encoding/json"\n\nfunc main() {\n\tb, _ := json.Marshal(NewBox())\n\t_ = b\n\tvar x box\n\t_ = x\n}\n',
			target,
		);
		assertErrorContains(errors, "Unknown type 'box'");
	});
}

section("Package visibility: fields, methods and method expressions");

const FOREIGN_MEMBERS_UTIL = `
type Rec struct {
	m int
	X int
}

func New(n int) Rec { return Rec{m: n, X: n} }

func (r Rec) twice() int { return r.m * 2 }

func (r Rec) Twice() int { return r.twice() }

type N int

func (n N) twice() int { return int(n) * 2 }

type I interface {
	secret() int
	Pub() int
}

type Impl struct{}

func (Impl) secret() int { return 1 }

func (Impl) Pub() int { return 2 }

func NewI() I { return Impl{} }

func Make() struct{ a int } { return struct{ a int }{1} }

type hidden struct{ X int }

type Pub struct{ hidden }

func NewPub() Pub { return Pub{hidden{3}} }

type Box[T any] struct {
	v T
	V T
}

func (b Box[T]) get() T { return b.v }
`;

// [what, package-level declarations of main.go, body of main, member]
const FOREIGN_MEMBER_USES = [
	["an unexported method", "", "_ = util.New(7).twice()", "method twice"],
	["an unexported field", "", "_ = util.New(7).m", "field m"],
	[
		"an unexported method of a named non-struct",
		"",
		"var n util.N = 1\n\t_ = n.twice()",
		"method twice",
	],
	[
		"an unexported method expression of a named non-struct",
		"",
		"_ = util.N.twice",
		"method twice",
	],
	[
		"an unexported interface method",
		"",
		"x := util.NewI()\n\t_ = x.secret()",
		"method secret",
	],
	[
		"an unexported method of an embedded foreign interface in a local interface",
		"type LocalI interface{ util.I }",
		"var x LocalI\n\t_ = x.secret()",
		"method secret",
	],
	[
		"an unexported method of an embedded foreign interface in a local struct",
		"type LocalS struct{ util.I }",
		"var x LocalS\n\t_ = x.secret()",
		"method secret",
	],
	["a field of a foreign anonymous struct", "", "_ = util.Make().a", "field a"],
	[
		"an unexported field promoted from an embedded foreign struct",
		"type Local struct{ util.Rec }",
		"var l Local\n\t_ = l.m",
		"field m",
	],
	[
		"an unexported method promoted from an embedded foreign struct",
		"type Local struct{ util.Rec }",
		"var l Local\n\t_ = l.twice()",
		"method twice",
	],
	[
		"an unexported embedded field",
		"",
		"_ = util.NewPub().hidden",
		"field hidden",
	],
	["an unexported method expression", "", "_ = util.Rec.twice", "method twice"],
	[
		"an unexported field of an instantiated generic type",
		"",
		"var b util.Box[int]\n\t_ = b.v",
		"field v",
	],
	[
		"an unexported method of an instantiated generic type",
		"",
		"var b util.Box[int]\n\t_ = b.get()",
		"method get",
	],
];

for (const target of ["js", "both", "wasm"]) {
	for (const [what, decls, body, member] of FOREIGN_MEMBER_USES) {
		test(`${what} of a ${target} package cannot be used (E2, E3, E4, E7)`, () => {
			const errors = foreignErrors(
				FOREIGN_MEMBERS_UTIL,
				`${decls}\n\nfunc main() {\n\t${body}\n}\n`,
				target,
			);
			assertErrorContains(errors, `cannot refer to unexported ${member}`);
		});
	}

	test(`exported members of a ${target} package, also promoted through an unexported embed, still work`, () => {
		const errors = foreignErrors(
			FOREIGN_MEMBERS_UTIL,
			`type Local struct{ util.Rec }

func main() {
	l := Local{util.New(2)}
	_ = l.X
	_ = l.Twice()
	_ = util.New(7).Twice()
	_ = util.NewPub().X
	_ = util.Rec.Twice
	x := util.NewI()
	_ = x.Pub()
	var b util.Box[int]
	_ = b.V
}
`,
			target,
		);
		assertEqual(errors.length, 0);
	});
}

// ── A nearer value binding is not a type ─────────────────────

section("Type names resolve through scope");

const NOT_A_TYPE = [
	[
		"type switch case (local int)",
		"func main() {\n\tint := 1\n\tswitch any(1).(type) {\n\tcase int:\n\t}\n\t_ = int\n}",
		"int (local variable) is not a type",
	],
	[
		"var decl (local int32)",
		"func main() {\n\tint32 := 1\n\tvar x int32 = 2\n\t_, _ = x, int32\n}",
		"int32 (local variable) is not a type",
	],
	[
		"constant shadows a predeclared type",
		"const int32 = 1\n\nfunc main() {\n\tvar x int32\n\t_ = x\n}",
		"int32 (constant) is not a type",
	],
	[
		"local variable shadows a named type",
		"type T struct{}\n\nfunc main() {\n\tT := 1\n\tvar x T\n\t_, _ = x, T\n}",
		"T (local variable) is not a type",
	],
	[
		"local string used in a slice type",
		'func main() {\n\tstring := "a"\n\t_ = []string{}\n\t_ = string\n}',
		"string (local variable) is not a type",
	],
	[
		"parameter shadows a named type",
		"type T struct{}\n\nfunc f(T int) {\n\tvar x T\n\t_ = x\n}\n\nfunc main() { f(1) }",
		"T (parameter) is not a type",
	],
	[
		"result variable shadows a named type",
		"type T struct{}\n\nfunc f() (T int) {\n\tvar x T\n\t_ = x\n\treturn\n}\n\nfunc main() { f() }",
		"T (result variable) is not a type",
	],
	[
		"package-level variable shadows int",
		"var int = 3\n\nfunc main() {\n\tvar x int\n\t_ = x\n}",
		"int (package-level variable) is not a type",
	],
	[
		"composite literal of a local variable",
		"type T struct{ A int }\n\nfunc main() {\n\tT := 1\n\t_ = T{A: 1}\n}",
		"T (local variable) is not a type",
	],
	[
		"func signature type",
		"type T struct{}\n\nfunc main() {\n\tT := 1\n\tvar f func(T)\n\t_, _ = f, T\n}",
		"T (local variable) is not a type",
	],
	[
		"explicit type argument",
		"func id[T any](x T) T { return x }\n\nfunc main() {\n\tint := 2\n\t_ = id[int](3)\n\t_ = int\n}",
		"int (local variable) is not a type",
	],
	[
		"make element type",
		"func main() {\n\tint := 2\n\t_ = make([]int, 1)\n\t_ = int\n}",
		"int (local variable) is not a type",
	],
	[
		"local constant named like a type",
		"type T struct{}\n\nfunc main() {\n\tconst T = 1\n\tvar x T\n\t_ = x\n}",
		"T (constant) is not a type",
	],
	[
		"package-level function named like a type",
		"func T() {}\n\nfunc main() {\n\tvar x T\n\t_ = x\n}",
		"T (function) is not a type",
	],
	[
		"struct field typed by a package-level function name",
		"func int() {}\n\ntype S struct{ a int }\n\nfunc main() { _ = S{} }",
		"int (function) is not a type",
	],
	[
		"struct field typed by a package-level constant name",
		"const T = 1\n\ntype S struct{ a T }\n\nfunc main() { _ = S{} }",
		"T (constant) is not a type",
	],
	[
		"function literal parameter",
		"type T struct{}\n\nfunc main() {\n\t_ = func(T int) {\n\t\tvar x T\n\t\t_ = x\n\t}\n}",
		"T (parameter) is not a type",
	],
];

for (const target of ["js", "both", "wasm"]) {
	for (const [what, src, want] of NOT_A_TYPE) {
		test(`${what} is not a type (${target})`, () => {
			const full = `package main\n\n${src}\n`;
			const errors =
				target === "wasm"
					? (compileWasm(full).errors ?? [])
					: (compile(full, { target }).errors ?? []);
			assertErrorContains(errors, want);
		});
	}
}

test("a type parameter spelled int32 still shadows the type (F57)", async () => {
	await runShadowLocalSuiteB("CaseTypeParamInt32", "2.5\n");
});

test("a local function value named like a type is still called (sn5)", async () => {
	await runShadowLocalSuiteB("CaseLocalFuncNamedT", "2\n");
});

test("parameter types and results resolve before the parameters bind", async () => {
	await runShadowLocalSuiteB("CaseParamTypesBeforeBind", "3 4\n");
});

const LOCAL_TYPE_SHADOW = [
	[
		"switch-init value shadows a local type of another function (F93)",
		`func a() {
	type P int
	var v P = 1
	_ = v
}

func b() {
	type P int
	var v any = 1
	switch P := 5; v.(type) {
	case P:
		_ = P
	}
}

func main() { a(); b() }`,
	],
	[
		"if-init value shadows a local type",
		`func b() {
	type P int
	if P := 5; P > 1 {
		var x P
		_ = x
	}
}

func main() { b() }`,
	],
	[
		"if-init value shadows a local type of another function",
		`func a() {
	type P int
	var v P = 1
	_ = v
}

func b() {
	type P int
	if P := 5; P > 1 {
		var x P
		_ = x
	}
}

func main() { a(); b() }`,
	],
];

for (const target of ["js", "both", "wasm"]) {
	for (const [what, src] of LOCAL_TYPE_SHADOW) {
		test(`${what} reports P as a local variable (${target})`, () => {
			const full = `package main\n\n${src}\n`;
			const errors =
				target === "wasm"
					? (compileWasm(full).errors ?? [])
					: (compile(full, { target }).errors ?? []);
			assertErrorContains(errors, "P (local variable) is not a type");
		});
	}
}

test("a nested local type shadows the value again", async () => {
	await runShadowLocalSuiteB("CaseNestedLocalTypeShadowsValue", "7\n1\n");
});

// ── A var cannot redeclare a name of its own block ───────────

section("Redeclared variables in one block");

const REDECLARED = [
	[
		"type switch clause binding",
		"v",
		"func main() {\n\tvar a any = 1\n\tswitch v := a.(type) {\n\tcase int:\n\t\tvar v = v * 2\n\t\t_ = v\n\t}\n}",
	],
	["local variable", "x", "func main() {\n\tx := 1\n\tvar x = 2\n\t_ = x\n}"],
	[
		"parameter",
		"x",
		"func f(x int) {\n\tvar x = 2\n\t_ = x\n}\n\nfunc main() { f(1) }",
	],
];

for (const target of ["js", "both", "wasm"]) {
	for (const [what, name, src] of REDECLARED) {
		test(`var redeclaring a ${what} is rejected (${target})`, () => {
			const full = `package main\n\n${src}\n`;
			const errors =
				target === "wasm"
					? (compileWasm(full).errors ?? [])
					: (compile(full, { target }).errors ?? []);
			assertErrorContains(errors, `${name} redeclared in this block`);
		});
	}
}

test("a var in an inner block or another clause may reuse the name", async () => {
	await runShadowLocalSuiteB("CaseVarInnerBlockClause", "2\n2\n1\n");
});
