// GoFront test suite — function-local types that share a name with a local value

import { fileURLToPath } from "node:url";
import { lazyAllTargetsSuite, section, summarize, test } from "../helpers.js";

section("Local types — name shared with a local value");

const runLocalBasicCases = lazyAllTargetsSuite(`package main

import (
	"fmt"
	"strings"
)

func CaseDupShadowVar() {
	type Dup struct{ X int }
	Dup := 1
	fmt.Println(Dup)
}

func CaseDupTypeof() {
	a := func() {
		type Dup struct{ X int }
		d := Dup{}
		fmt.Println(fmt.Sprintf("%T", d))
		Dup := 1
		fmt.Println(Dup)
	}
	b := func() {
		type Dup struct{ X int }
		fmt.Println(fmt.Sprintf("%T", Dup{}))
	}
	a()
	b()
}

func CaseValueBeforeType() {
	Dup := 1
	fmt.Println(Dup)
	{
		type Dup struct{ X int }
		fmt.Println(fmt.Sprintf("%T", Dup{}))
	}
}

func CaseInitFromShadowed() {
	type Dup struct{ X int }
	Dup := Dup{X: 42}
	fmt.Println(Dup.X)
}

func CaseNewShadowed() {
	type Dup struct{ X int }
	Dup := new(Dup)
	fmt.Println(Dup.X)
}

func CaseConvShadowed() {
	type Dup int
	Dup := Dup(42)
	fmt.Println(Dup)
}

func otherStringsAlias() int {
	type strings = int
	var x strings = 3
	return int(x)
}

func otherStringsDefined() int {
	type strings int
	var x strings = 3
	return int(x)
}

func otherStringsStruct() string {
	type strings struct{ S string }
	v := strings{S: "q"}
	return v.S
}

func CaseStringsAlias()   { fmt.Println(otherStringsAlias(), strings.ToUpper("ab")) }
func CaseStringsDefined() { fmt.Println(otherStringsDefined(), strings.ToUpper("ab")) }
func CaseStringsStruct()  { fmt.Println(otherStringsStruct(), strings.ToUpper("ab")) }

func CaseNestedLocalAlias() {
	type T = string
	var a T = "hi"
	{
		type T = bool
		var b T = true
		_ = b
	}
	var c T = a
	fmt.Println(c)
}

func CaseNestedLocalDefined() {
	type T int
	var a T = 1
	if true {
		type T string
		var b T = "x"
		print(b, " ")
	}
	println(a)
}

func shareTypeParamG[Q any](x Q) {
	{
		type Q struct{ Y int }
		fmt.Println(Q{1}.Y)
	}
	fmt.Println(x)
}

func CaseShareGenericParam() { shareTypeParamG("hi") }

type AliasInt32[int32 any] = []int32
type AnyCmp[any comparable] = []any

func CasePredeclaredAliasParam() {
	a := AliasInt32[string]{"hi"}
	var s string = AnyCmp[string]{"there"}[0]
	println(a[0], s)
}

func CmpF[comparable any](x comparable) comparable { return x }

type CmpBox[comparable any] struct{ v comparable }
type CmpAlias[comparable any] = []comparable

func CaseComparableParamName() {
	println(CmpF[int](7), CmpBox[string]{"b"}.v, CmpAlias[bool]{true}[0])
}

func main() {}
`);

test("a local value named like a local type is its own variable", async () => {
	await runLocalBasicCases("CaseDupShadowVar", "1\n");
});

test("%T of a local type value keeps the Go name", async () => {
	await runLocalBasicCases("CaseDupTypeof", "main.Dup\n1\nmain.Dup\n");
});

test("value declared before the local type keeps both meanings", async () => {
	await runLocalBasicCases("CaseValueBeforeType", "1\nmain.Dup\n");
});

test("a local value can be initialised from the type it shadows", async () => {
	await runLocalBasicCases("CaseInitFromShadowed", "42\n");
});

test("new of the shadowed local type in the shadowing declaration", async () => {
	await runLocalBasicCases("CaseNewShadowed", "0\n");
});

test("conversion to the shadowed local type in the shadowing declaration", async () => {
	await runLocalBasicCases("CaseConvShadowed", "42\n");
});

for (const [decl, caseFn] of [
	["type strings = int", "CaseStringsAlias"],
	["type strings int", "CaseStringsDefined"],
]) {
	test(`a local \`${decl}\` does not hide the strings import`, async () => {
		await runLocalBasicCases(caseFn, "3 AB\n");
	});
}

test("a local type named like an import works inside its own function", async () => {
	await runLocalBasicCases("CaseStringsStruct", "q AB\n");
});

test("a nested local alias of the same name keeps the outer one", async () => {
	await runLocalBasicCases("CaseNestedLocalAlias", "hi\n");
});

test("a nested local defined type of the same name keeps the outer one", async () => {
	await runLocalBasicCases("CaseNestedLocalDefined", "x 1\n");
});

const runLocalQCollisionCases = lazyAllTargetsSuite(`package main

import "fmt"

type QFieldT struct{ Q int }
type Pair[A any, B any] struct {
	a A
	b B
}
type BoxUsed[Q__L1 any] struct{ v Q__L1 }

func (b BoxUsed[Q__L1]) M() Q__L1 {
	type Q struct{ Y Q__L1 }
	return Q{b.v}.Y
}

type BoxUnused[Q__L1 any] struct{ v int }

func (b BoxUnused[_]) M() int {
	type Q struct{ Y int }
	return Q{b.v}.Y
}

type MethodS struct{}

func (MethodS) g() (Q__L1 int) {
	type Q struct{ Y string }
	println(Q{"a"}.Y)
	return
}

func qBaseline() {
	type Q struct{ X int }
	println(Q{1}.X)
}

func CaseQSiblingLocal() {
	func() {
		type Q struct{ Y string }
		Q__L1 := 42
		println(Q{"a"}.Y, Q__L1)
	}()
	qBaseline()
}

func CaseQNamedResult() {
	g := func() (Q__L1 int) {
		type Q struct{ Y string }
		println(Q{"a"}.Y)
		return
	}
	println(g())
	qBaseline()
}

func qGenResult[T any](v T) (Q__L1 int) {
	type Q struct{ X T }
	fmt.Println(Q{v}.X)
	return
}

func CaseQGenericNamedResult() {
	fmt.Println(qGenResult(5), qGenResult("hi"))
	qBaseline()
}

func CaseQMethodNamedResult() {
	println(MethodS{}.g())
	qBaseline()
}

func CaseQFuncLitNamedResult() {
	g := func() int {
		h := func() (Q__L1 int) {
			type Q struct{ Y string }
			println(Q{"a"}.Y)
			return
		}
		return h()
	}
	println(g())
	qBaseline()
}

func qGenFuncLit[T any](v T) int {
	h := func() (Q__L1 int) {
		type Q struct{ Y T }
		fmt.Println(Q{v}.Y)
		return
	}
	return h()
}

func CaseQGenericFuncLitResult() {
	fmt.Println(qGenFuncLit(1), qGenFuncLit("s"))
	qBaseline()
}

func qUsedParam[Q__L1 any](x Q__L1) Q__L1 {
	type Q struct{ Y Q__L1 }
	_ = Q{x}
	return x
}

func CaseQUsedTypeParam() {
	println(qUsedParam(42))
	qBaseline()
}

func qBesideParam[T any, Q__L1 any](v T, x Q__L1) {
	type Q struct{ Y T }
	fmt.Println(Q{v}.Y, x)
}

func CaseQBesideTypeParam() {
	qBesideParam(42, "ok")
	qBaseline()
}

func qUnusedParam[Q__L1 any]() {
	type Q struct{ Y int }
	println(Q{3}.Y)
}

func CaseQUnusedTypeParam() {
	qUnusedParam[int]()
	qBaseline()
}

func CaseQMethodUsedParam() {
	println(BoxUsed[int]{3}.M())
	qBaseline()
}

func CaseQMethodUnusedParam() {
	println(BoxUnused[string]{3}.M())
	qBaseline()
}

func qTypeArg[Q__L1 any](x Q__L1) {
	type Q struct{ Y int }
	p := Pair[Q__L1, int]{x, 1}
	fmt.Println(Q{3}.Y, p.a)
}

func CaseQTypeArg() {
	qTypeArg("s")
	qBaseline()
}

func CaseQCompositeKey() {
	g := func() {
		type Q struct{ X int }
		m := map[Q]int{Q{1}: 2}
		println(m[Q{1}])
	}
	f := func() {
		type Q struct{ Y string }
		m := map[Q]int{Q{"a"}: 3}
		println(m[Q{"a"}])
	}
	g()
	f()
}

func CaseQConversionKey() {
	g := func() {
		type Q int
		m := map[Q]int{Q(1): 2}
		println(m[Q(1)])
	}
	f := func() {
		type Q string
		m := map[Q]int{Q("a"): 3}
		println(m[Q("a")])
	}
	g()
	f()
}

func CaseQStructLitField() {
	g := func() {
		type Q struct{ X int }
		println(QFieldT{Q: 5}.Q, Q{1}.X)
	}
	f := func() {
		type Q struct{ Y string }
		println(Q{"a"}.Y)
	}
	g()
	f()
}

func CaseQClosureBeforeVar() {
	g := func() {
		type Q struct{ X int }
		fn := func() {
			p := new(Q)
			p.X = 7
			Q := 1
			println(p.X, Q)
		}
		fn()
	}
	f := func() {
		type Q struct{ Y string }
		println(Q{"hi"}.Y)
	}
	g()
	f()
}

func CaseQAfterNestedShadow() {
	g := func() {
		type Q struct{ X int }
		fn := func() {
			q := Q{1}
			{
				Q := 2
				fmt.Println(Q)
			}
			r := Q{3}
			fmt.Println(q.X, r.X)
		}
		fn()
		Q := 4
		fmt.Println(Q)
	}
	f := func() {
		type Q struct{ Y string }
		fmt.Println(Q{"hi"}.Y)
	}
	g()
	f()
}

func main() {}
`);

test("a local type is not renamed onto a sibling local value", async () => {
	await runLocalQCollisionCases("CaseQSiblingLocal", "a 42\n1\n");
});

test("a local type is not renamed onto a named result", async () => {
	await runLocalQCollisionCases("CaseQNamedResult", "a\n0\n1\n");
});

test("a generic local type is not renamed onto a named result", async () => {
	await runLocalQCollisionCases("CaseQGenericNamedResult", "5\nhi\n0 0\n1\n");
});

test("a local type is not renamed onto a method's named result", async () => {
	await runLocalQCollisionCases("CaseQMethodNamedResult", "a\n0\n1\n");
});

test("a local type is not renamed onto a func literal's named result", async () => {
	await runLocalQCollisionCases("CaseQFuncLitNamedResult", "a\n0\n1\n");
});

test("a generic func literal's local type is not renamed onto its named result", async () => {
	await runLocalQCollisionCases("CaseQGenericFuncLitResult", "1\ns\n0 0\n1\n");
});

test("a local type is not renamed onto a used type parameter", async () => {
	await runLocalQCollisionCases("CaseQUsedTypeParam", "42\n1\n");
});

test("a local type is not renamed onto a type parameter beside another", async () => {
	await runLocalQCollisionCases("CaseQBesideTypeParam", "42 ok\n1\n");
});

test("a local type is not renamed onto an unused type parameter", async () => {
	await runLocalQCollisionCases("CaseQUnusedTypeParam", "3\n1\n");
});

test("a method's local type is not renamed onto its generic type's parameter", async () => {
	await runLocalQCollisionCases("CaseQMethodUsedParam", "3\n1\n");
});

test("a method's local type is not renamed onto an unused generic type parameter", async () => {
	await runLocalQCollisionCases("CaseQMethodUnusedParam", "3\n1\n");
});

test("a local type is not renamed onto a type parameter used as a type argument", async () => {
	await runLocalQCollisionCases("CaseQTypeArg", "3 s\n1\n");
});

const runInt32ShadowCases = lazyAllTargetsSuite(`package main

import "fmt"

type int32 string

func int32Param(int32__L1 int) int32 { return int32("p") }

func CaseInt32Param() { fmt.Println(int32Param(1)) }

func int32__L1() int { return 4 }

func CaseInt32Func() {
	var s int32 = "a"
	fmt.Println(s, int32__L1())
}

type Int32Box[int32 any] struct{ v int32 }

func (b Int32Box[int32]) M() int32 { return b.v }

func CaseInt32GenericReceiver() {
	var s int32 = "hi"
	fmt.Println(s, Int32Box[int]{3}.M())
}

func CaseInt32BeforeVar() {
	p := new(int32)
	*p = "hi"
	int32 := 1
	fmt.Println(*p, int32)
}

func CaseBlockScopedShadow() {
	g := func() {
		type Q struct{ X int }
		{
			Q := 1
			fmt.Println(Q)
		}
		p := new(Q)
		p.X = 2
		fmt.Println(p.X)
		if Q := 3; Q > 0 {
			fmt.Println(Q)
		} else {
			fmt.Println(Q)
		}
		for Q := 0; Q < 1; Q++ {
			fmt.Println("for", Q)
		}
		for _, Q := range []int{9} {
			fmt.Println("range", Q)
		}
		switch Q := 4; Q {
		case 4:
			fmt.Println("sw", Q)
		}
		var i any = Q{5}
		switch Q := i.(type) {
		case Q:
			fmt.Println("ts", Q.X)
		}
		fn := func(Q int) int { return Q }
		fmt.Println(fn(6), Q{7}.X)
	}
	h := func() {
		{
			var int32 = 1
			fmt.Println(int32)
		}
		{
			const int32 = 2
			fmt.Println(int32)
		}
		var s int32 = "x"
		if int32 := 3; int32 > 0 {
			fmt.Println(int32, s)
		}
		fmt.Println(int32("y"))
	}
	f := func() {
		type Q struct{ Y string }
		fmt.Println(Q{"hi"}.Y)
	}
	g()
	h()
	f()
}

func int32VarSpecH() {
	var (
		a = int32("a")
		int32 = 5
		b = int32
	)
	fmt.Println(a, int32, b)
}

func int32ParamK(int32 int32) int32 { return int32 + "!" }

func CaseInt32VarSpecAndParam() {
	int32VarSpecH()
	fmt.Println(int32ParamK("z"))
}

func main() {}
`);

test("a package type named after a predeclared type is not renamed onto a parameter", async () => {
	await runInt32ShadowCases("CaseInt32Param", "p\n");
});

test("a package type named after a predeclared type is not renamed onto a func", async () => {
	await runInt32ShadowCases("CaseInt32Func", "a 4\n");
});

test("a renamed local type is renamed in composite literal keys", async () => {
	await runLocalQCollisionCases("CaseQCompositeKey", "2\n3\n");
});

test("a renamed local type is renamed in conversion keys", async () => {
	await runLocalQCollisionCases("CaseQConversionKey", "2\n3\n");
});

test("a struct literal field named like a renamed local type keeps its name", async () => {
	await runLocalQCollisionCases("CaseQStructLitField", "5 1\na\n");
});

test("a package type named after a predeclared type is not renamed onto a generic receiver's type parameter", async () => {
	await runInt32ShadowCases("CaseInt32GenericReceiver", "hi 3\n");
});

test("a nested local type may share a generic function's type parameter name", async () => {
	await runLocalBasicCases("CaseShareGenericParam", "1\nhi\n");
});

test("a generic alias parameter may be spelled like a predeclared type", async () => {
	await runLocalBasicCases("CasePredeclaredAliasParam", "hi there\n");
});

test("a type parameter or generic alias parameter may be spelled comparable", async () => {
	await runLocalBasicCases("CaseComparableParamName", "7 b true\n");
});

test("a local type used in a closure before a variable of its name is renamed", async () => {
	await runLocalQCollisionCases("CaseQClosureBeforeVar", "7 1\nhi\n");
});

test("a package type named like a predeclared type is renamed before a variable of its name", async () => {
	await runInt32ShadowCases("CaseInt32BeforeVar", "hi 1\n");
});

test("a variable shadows a renamed type only within its block, after its declaration", async () => {
	await runInt32ShadowCases(
		"CaseBlockScopedShadow",
		"1\n2\n3\nfor 0\nrange 9\nsw 4\nts 5\n6 7\n1\n2\n3 x\ny\nhi\n",
	);
});

test("var specs and parameters shadow a renamed type from their declaration on", async () => {
	await runInt32ShadowCases("CaseInt32VarSpecAndParam", "a 5 5\nz!\n");
});

test("a renamed type used after a nested block's shadowing variable keeps its new name", async () => {
	await runLocalQCollisionCases("CaseQAfterNestedShadow", "2\n1 3\n4\nhi\n");
});

// A value an `if`/`for`/`switch` header, a type switch, an enclosing block or
// a function literal declares is in scope in the nested body, so a local type
// of the same name there is renamed apart from it. A type switch clause and a
// function literal's body share their block with the binding, so the type
// goes in a block of its own (declaring it in that block redeclares the name).
const HEADER_SHADOW_CASES = [
	[
		"an if header variable",
		`if Q := 1; Q > 0 { type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"an if header variable in the else branch",
		`if Q := 1; Q < 0 { } else { type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"a for header variable",
		`for Q := 0; Q < 1; Q++ { type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"a range variable",
		`for _, Q := range []int{1} { _ = Q; type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"a switch header variable",
		`switch Q := 1; Q { case 1: type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"a type switch variable",
		`var i any = 1
	switch Q := i.(type) { case int: _ = Q; { type Q struct{ X int }; fmt.Println(Q{2}.X) } }`,
	],
	[
		"a var of an enclosing block",
		`var Q = 1
	_ = Q
	{ type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"a const of an enclosing block",
		`const Q = 1
	{ type Q struct{ X int }; fmt.Println(Q{2}.X) }`,
	],
	[
		"a func literal parameter",
		`func(Q int) { { type Q struct{ X int }; fmt.Println(Q{2}.X) } }(1)`,
	],
	[
		"a func literal named result",
		`_ = func() (Q int) { { type Q struct{ X int }; fmt.Println(Q{2}.X) }; return }()`,
	],
];

// Each case uses its own distinct identifier `Hq<i>`, so each local type is
// the only one of its name in the program and only the shadowed value can
// trigger a rename.
const headerShadowFns = [];
const headerShadowCalls = [];
HEADER_SHADOW_CASES.forEach(([what, body], i) => {
	const name = `Hq${i}`;
	const uniqueBody = body.replaceAll("Q", name);
	headerShadowFns.push(`func hdr${i}() {\n\t${uniqueBody}\n}`);
	headerShadowCalls.push([
		`a local type shadowing ${what} is renamed apart`,
		`CaseHdr${i}`,
		`func CaseHdr${i}() { hdr${i}() }`,
	]);
	headerShadowFns.push(`func hdrGen${i}[T any](t T) {\n\t${uniqueBody}\n}`);
	headerShadowCalls.push([
		`a local type shadowing ${what} in a generic body is renamed apart`,
		`CaseHdrGen${i}`,
		`func CaseHdrGen${i}() { hdrGen${i}(0) }`,
	]);
});

const runHeaderShadowCases = lazyAllTargetsSuite(`package main

import "fmt"

${headerShadowFns.join("\n\n")}

${headerShadowCalls.map(([, , fn]) => fn).join("\n")}

func main() {}
`);

for (const [title, caseFn] of headerShadowCalls) {
	test(title, async () => {
		await runHeaderShadowCases(caseFn, "2\n");
	});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
