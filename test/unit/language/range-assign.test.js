// GoFront test suite — range assignment into address-taken variables

import { fileURLToPath } from "node:url";
import {
	assertEqual,
	assertErrorContains,
	assertValidWasm,
	assertWasmProgramOutput,
	compile,
	compileWasm,
	lazyAllTargetsSuite,
	lazyProgramSuite,
	section,
	summarize,
	test,
} from "../helpers.js";

section("Range assignment: address-taken map range variables");

const runRangeAssignProgramSuite = lazyProgramSuite(`package main

func CaseMapBoxV() {
	m := map[string]int{"a": 1}
	var v int
	p := &v
	for _, v = range m {
	}
	println(*p)
}

func CaseMapBoxK() {
	m := map[string]int{"a": 1}
	var k string
	p := &k
	for k = range m {
	}
	println(*p)
}

func CaseMapBoxKV() {
	m := map[int]int{7: 9}
	var k, v int
	pk, pv := &k, &v
	for k, v = range m {
	}
	println(*pk, *pv)
}

func CaseMapBoxVKeepK() {
	m := map[string]int{"a": 1}
	var k string
	var v int
	p := &v
	for k, v = range m {
	}
	println(k, *p)
}

func CaseMapBoxKKeepV() {
	m := map[string]int{"a": 1}
	var k string
	var v int
	p := &k
	for k, v = range m {
	}
	println(*p, v)
}

func CaseSliceBoxV() {
	s := []int{10, 20}
	var v int
	p := &v
	for _, v = range s {
	}
	println(*p)
}

func CaseStrBoxR() {
	var r rune
	p := &r
	for _, r = range "ab" {
	}
	println(*p)
}

func CaseSliceBoxI() {
	s := []int{10, 20}
	var i int
	p := &i
	for i = range s {
	}
	println(*p)
}

func CaseStrBoxIR() {
	var i int
	var r rune
	pi, pr := &i, &r
	for i, r = range "xé" {
	}
	println(*pi, *pr)
}

func CaseArrBoxIV() {
	a := [3]int{1, 2, 3}
	var i, v int
	pi, pv := &i, &v
	for i, v = range a {
	}
	println(*pi, *pv)
}

func CaseIntBoxI() {
	var i int
	p := &i
	for i = range 3 {
	}
	println(*p)
}

func CaseRange3AndStringAndMap() {
	var i int32
	for i = range 3 {
	}
	println(i)
	var j int
	for j = range "abc" {
	}
	println(j)
	var k string
	for k = range map[string]int{"a": 1} {
	}
	println(k)
}

func main() {}
`);

test("for _, v = range m with &v taken stores through the box", async () => {
	await runRangeAssignProgramSuite("CaseMapBoxV", "1\n");
});

test("for k = range m with &k taken stores the key through the box", async () => {
	await runRangeAssignProgramSuite("CaseMapBoxK", "a\n");
});

test("key and value both assigned into address-taken variables", async () => {
	await runRangeAssignProgramSuite("CaseMapBoxKV", "7 9\n");
});

test("for k, v = range m with only &v taken still assigns k", async () => {
	await runRangeAssignProgramSuite("CaseMapBoxVKeepK", "a 1\n");
});

test("for k, v = range m with only &k taken still assigns v", async () => {
	await runRangeAssignProgramSuite("CaseMapBoxKKeepV", "a 1\n");
});

section("Range assignment: address-taken slice and string range variables");

test("for _, v = range s with &v taken stores through the box", async () => {
	await runRangeAssignProgramSuite("CaseSliceBoxV", "20\n");
});

test("for _, r = range str with &r taken stores through the box", async () => {
	await runRangeAssignProgramSuite("CaseStrBoxR", "98\n");
});

test("for i = range s with &i taken stores through the box", async () => {
	await runRangeAssignProgramSuite("CaseSliceBoxI", "1\n");
});

test("for i, v = range str with &i and &v taken stores both", async () => {
	await runRangeAssignProgramSuite("CaseStrBoxIR", "1 233\n");
});

test("for i, v = range array with &v taken stores through the box", async () => {
	await runRangeAssignProgramSuite("CaseArrBoxIV", "2 3\n");
});

test("for i = range n with &i taken stores through the box", async () => {
	await runRangeAssignProgramSuite("CaseIntBoxI", "2\n");
});

section("Range assignment: the index of a string, slice or array range is int");

function rangeErrorsOn(target, src) {
	if (target === "wasm") return compileWasm(src).errors ?? [];
	return compile(src, { target }).errors ?? [];
}

for (const [name, src, want] of [
	[
		"for i = range s with i int32 and s a string",
		'package main\nfunc main() {\n\tvar i int32\n\tfor i = range "abc" {\n\t\t_ = i\n\t}\n}',
		"cannot use i (value of type int) as int32 value in assignment",
	],
	[
		"for i = range s with i int32 and s a slice",
		"package main\nfunc main() {\n\tvar i int32\n\tfor i = range []int{1, 2} {\n\t\t_ = i\n\t}\n}",
		"cannot use i (value of type int) as int32 value in assignment",
	],
	[
		"for i = range a with i int32 and a an array pointer",
		"package main\nfunc main() {\n\ta := [2]int{1, 2}\n\tvar i int32\n\tfor i = range &a {\n\t\t_ = i\n\t}\n}",
		"cannot use i (value of type int) as int32 value in assignment",
	],
	[
		"for i, _ = range s with i a defined int type",
		'package main\ntype MyInt int\nfunc main() {\n\tvar i MyInt\n\tfor i, _ = range []string{"a"} {\n\t\t_ = i\n\t}\n}',
		"cannot use i (value of type int) as MyInt value in assignment",
	],
]) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} is rejected (${target})`, () => {
			assertErrorContains(rangeErrorsOn(target, src), want);
		});
	}
}

test("range 3 into int32, a string range into int and map keys still assign", async () => {
	await runRangeAssignProgramSuite("CaseRange3AndStringAndMap", "2\n2\na\n");
});

section("Range assignment: targets of interface type");

const RANGE_BOX_PRELUDE = `package main

import "fmt"

type N int

func (n N) String() string { return fmt.Sprintf("N%d", int(n)) }

type S string

func (s S) String() string { return "S" + string(s) }

type P struct{ X int }

func (p P) String() string { return fmt.Sprintf("P%d", p.X) }
`;

const stringerCases = [
	[
		"slice element",
		"CaseStringerSliceElem",
		"for _, s = range []N{3, 4} {\n\t}\n\tfmt.Println(s)",
		"N4\n",
	],
	[
		"map value",
		"CaseStringerMapValue",
		'for _, s = range map[string]N{"a": 3} {\n\t}\n\tfmt.Println(s)',
		"N3\n",
	],
	[
		"map key",
		"CaseStringerMapKey",
		"for s = range map[N]bool{5: true} {\n\t}\n\tfmt.Println(s)",
		"N5\n",
	],
	[
		"defined string element",
		"CaseStringerDefinedString",
		'for _, s = range []S{"a", "b"} {\n\t}\n\tfmt.Println(s)',
		"Sb\n",
	],
	[
		"struct element",
		"CaseStringerStructElem",
		"for _, s = range []P{{1}, {2}} {\n\t}\n\tfmt.Println(s)",
		"P2\n",
	],
	[
		"pointer element",
		"CaseStringerPtrElem",
		"for _, s = range []*P{{1}, {2}} {\n\t}\n\tfmt.Println(s)",
		"P2\n",
	],
	[
		"define form stored afterwards",
		"CaseStringerDefineForm",
		"for _, v := range []N{3, 4} {\n\t\ts = v\n\t}\n\tfmt.Println(s)",
		"N4\n",
	],
];

const nonIdentRangeCases = [
	[
		"map entry",
		"CaseNonIdMapEntry",
		"m := map[string]N{}",
		'for _, m["a"] = range []N{3, 4} {\n\t}\n\tfmt.Println(m["a"])',
		"N4\n",
	],
	[
		"struct field",
		"CaseNonIdStructField",
		"var s struct{ v int }",
		"for _, s.v = range []int{3, 4} {\n\t}\n\tfmt.Println(s.v)",
		"4\n",
	],
	[
		"pointer deref",
		"CaseNonIdPtrDeref",
		"x := 0\n\tp := &x",
		"for _, *p = range []int{3, 4} {\n\t}\n\tfmt.Println(x)",
		"4\n",
	],
	[
		"any slice element from ints",
		"CaseNonIdAnySlice",
		"out := make([]any, 1)",
		"for _, out[0] = range []int{3, 4} {\n\t}\n\tfmt.Println(out[0])",
		"4\n",
	],
	[
		"int slice element",
		"CaseNonIdIntSlice",
		"out := make([]int, 1)",
		"for _, out[0] = range []int{3, 4} {\n\t}\n\tfmt.Println(out[0])",
		"4\n",
	],
	[
		"key into a slice element",
		"CaseNonIdKeySlice",
		"out := make([]int, 1)",
		"for out[0] = range []int{3, 4} {\n\t}\n\tfmt.Println(out[0])",
		"1\n",
	],
	[
		"key and value into elements",
		"CaseNonIdKVSlice",
		"ks := make([]int, 1)\n\tvs := make([]string, 1)",
		'for ks[0], vs[0] = range []string{"a", "b"} {\n\t}\n\tfmt.Println(ks[0], vs[0])',
		"1 b\n",
	],
	[
		"stringer slice element from a map",
		"CaseNonIdStringerSlice",
		"out := make([]fmt.Stringer, 1)",
		'for _, out[0] = range map[string]N{"a": 3} {\n\t}\n\tfmt.Println(out[0])',
		"N3\n",
	],
	[
		"aliased deref key and ident value (slice)",
		"CaseNonIdAliasedDerefSlice",
		"a := 5\n\tp := &a",
		"for *p, a = range []int{8, 9} {\n\t}\n\tfmt.Println(a, *p)",
		"9 9\n",
	],
	[
		"aliased deref key and ident value (array)",
		"CaseNonIdAliasedDerefArray",
		"a := 5\n\tp := &a",
		"for *p, a = range [2]int{8, 9} {\n\t}\n\tfmt.Println(a, *p)",
		"9 9\n",
	],
	[
		"aliased deref key and ident value (map)",
		"CaseNonIdAliasedDerefMap",
		"a := 5\n\tp := &a",
		"for *p, a = range map[int]int{1: 9} {\n\t}\n\tfmt.Println(a, *p)",
		"9 9\n",
	],
	[
		"struct field key and whole struct value (slice)",
		"CaseNonIdFieldAndStructSlice",
		"s := P{X: 5}\n\tps := &s",
		"for s.X, s = range []P{{X: 8}, {X: -3}} {\n\t}\n\tfmt.Println(s.X, ps.X)",
		"-3 -3\n",
	],
	[
		"struct field key and whole struct value (map)",
		"CaseNonIdFieldAndStructMap",
		"s := P{X: 5}\n\tps := &s",
		"for s.X, s = range map[int]P{1: {X: -3}} {\n\t}\n\tfmt.Println(s.X, ps.X)",
		"-3 -3\n",
	],
	[
		"array element key and whole array value (slice)",
		"CaseNonIdElemAndArraySlice",
		"arr := [2]int{1, 2}\n\tpa := &arr",
		"for arr[0], arr = range [][2]int{{10, 20}, {30, 40}} {\n\t}\n\tfmt.Println(arr, *pa)",
		"[30 40] [30 40]\n",
	],
];

const runRangeIfaceSuite =
	lazyAllTargetsSuite(`${RANGE_BOX_PRELUDE.replace('import "fmt"', 'import (\n\t"errors"\n\t"fmt"\n)')}
func CaseAnyBoxed() {
	var a any
	for a = range []int{5, 6} {
	}
	fmt.Println(a)
	for _, a = range []int{5, 6} {
	}
	fmt.Println(a)
	for a = range 3 {
	}
	fmt.Println(a)
	for _, a = range [2]string{"x", "y"} {
	}
	fmt.Println(a)
}

func CaseStrAndMapAny() {
	var a, b any
	for a, b = range "hi" {
	}
	fmt.Println(a, b)
	for a, b = range map[string]int{"k": 3} {
	}
	fmt.Println(a, b)
	var s any
	for s = range map[string]int{"k": 3} {
	}
	_, isStr := s.(string)
	fmt.Println(s, isStr)
}

func CaseRangeStringerError() {
	var s fmt.Stringer
	for _, s = range []fmt.Stringer{N(1), N(2)} {
	}
	fmt.Println(s)
	var e error
	for _, e = range []error{errors.New("a"), errors.New("b")} {
	}
	fmt.Println(e)
}

func CaseCapturedAnyBox() {
	var a any
	f := func() { fmt.Println(a) }
	for _, a = range []int{7, 8} {
	}
	f()
	p := &a
	for a = range 4 {
	}
	fmt.Println(*p)
}

${stringerCases
	.map(
		([, fnName, body]) => `func ${fnName}() {
	var s fmt.Stringer
	${body}
}`,
	)
	.join("\n\n")}

func CaseRangeAnyKeepsDefined() {
	var a any
	for _, a = range []N{3, 4} {
	}
	_, ok := a.(N)
	fmt.Println(ok, a)
	for a = range map[S]bool{"k": true} {
	}
	_, ok = a.(S)
	fmt.Println(ok)
}

func CaseRangeStringerSliceElem() {
	out := make([]fmt.Stringer, 1)
	for _, out[0] = range []N{3, 4} {
	}
	fmt.Println(out[0])
}

${nonIdentRangeCases
	.map(
		([, fnName, decls, body]) => `func ${fnName}() {
	${decls}
	${body}
}`,
	)
	.join("\n\n")}

func main() {}
`);

test("an index or value assigned into a declared any is boxed", async () => {
	await runRangeIfaceSuite("CaseAnyBoxed", "1\n6\n2\ny\n");
});

test("string and map ranges assign into any targets", async () => {
	await runRangeIfaceSuite("CaseStrAndMapAny", "1 105\nk 3\nk true\n");
});

test("range assigns into fmt.Stringer and error targets", async () => {
	await runRangeIfaceSuite("CaseRangeStringerError", "N2\nb\n");
});

test("a range over a slice of a defined type assigns into fmt.Stringer on WebAssembly", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type N int

func (n N) String() string { return fmt.Sprintf("N%d", int(n)) }

func main() {
	var s fmt.Stringer
	for _, s = range []N{3, 4} {
	}
	fmt.Println(s)
}
`,
		"N4\n",
	);
});

test("a captured any target and a ranged any keep boxing", async () => {
	await runRangeIfaceSuite("CaseCapturedAnyBox", "8\n3\n");
});

section("Range assignment: into interface-typed variables");

for (const [name, fnName, , want] of stringerCases) {
	test(`range assignment of a ${name} into a fmt.Stringer`, async () => {
		await runRangeIfaceSuite(fnName, want);
	});
}

test("range assignment into an any keeps the defined type", async () => {
	await runRangeIfaceSuite("CaseRangeAnyKeepsDefined", "true N4\ntrue\n");
});

test("range assignment into an element of an interface slice boxes the value", async () => {
	await runRangeIfaceSuite("CaseRangeStringerSliceElem", "N4\n");
});

section("Range assignment: non-identifier targets");

for (const [name, fnName, , , want] of nonIdentRangeCases) {
	test(`range assignment into a ${name}`, async () => {
		await runRangeIfaceSuite(fnName, want);
	});
}

test("range assignment into an element builds a valid WASM module", () => {
	const { wasm, errors } = compileWasm(`package main

func main() {
	out := make([]int, 1)
	for _, out[0] = range []int{3, 4} {
	}
	_ = out
}
`);
	if (errors.length > 0) throw new Error(errors[0].message);
	assertValidWasm(wasm);
});

test("range assignment evaluates LHS operands before storing on WASM", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	i := 2
	arr := [3]int{0, 0, 0}
	for i, arr[i] = range []int{10, 20} {
	}
	fmt.Println(i, arr)
}
`,
		"1 [20 0 10]\n",
	);
});

section("Range assignment: range-over-func into interface variables");

const ITER_PRELUDE = `${RANGE_BOX_PRELUDE}
func seq(yield func(N) bool) {
	yield(N(10))
}

func seq2(yield func(int, N) bool) {
	yield(1, N(10))
}

func seqP(yield func(P) bool) {
	yield(P{7})
}

func seqInt(yield func(int) bool) {
	yield(5)
}

type NY int

func (n NY) String() string { return "N" }

func seqI(yield func(int) bool)        { yield(1) }
func seqN(yield func(NY) bool)         { yield(1) }
func seqII(yield func(int, int) bool)  { yield(1, 2) }
`;

const iterNonIdentCases = [
	[
		"a slice element of an interface",
		"CaseIterSliceElem",
		"out := make([]fmt.Stringer, 1)",
		"for out[0] = range seq {\n\t}\n\tfmt.Println(out[0].String())",
		"N10\n",
	],
	[
		"a struct field of an interface",
		"CaseIterStructField",
		"var s struct{ v fmt.Stringer }",
		"for s.v = range seq {\n\t}\n\tfmt.Println(s.v)",
		"N10\n",
	],
	[
		"a map entry of an interface",
		"CaseIterMapEntry",
		"m := map[string]fmt.Stringer{}",
		'for m["a"] = range seq {\n\t}\n\tfmt.Println(m["a"])',
		"N10\n",
	],
	[
		"a pointer deref of an interface",
		"CaseIterPtrDeref",
		"var v fmt.Stringer\n\tp := &v",
		"for *p = range seq {\n\t}\n\tfmt.Println(v, *p == v)",
		"N10 true\n",
	],
	[
		"an any slice element keeping the defined type",
		"CaseIterAnySliceElem",
		"a := make([]any, 1)",
		"for a[0] = range seq {\n\t}\n\t_, ok := a[0].(N)\n\tfmt.Println(ok)",
		"true\n",
	],
	[
		"an index and an interface element (two values)",
		"CaseIterTwoValues",
		"ks := make([]int, 1)\n\tout := make([]fmt.Stringer, 1)",
		"for ks[0], out[0] = range seq2 {\n\t}\n\tfmt.Println(ks[0], out[0])",
		"1 N10\n",
	],
	[
		"an interface element from a struct yield value",
		"CaseIterStructYield",
		"out := make([]fmt.Stringer, 1)",
		"for out[0] = range seqP {\n\t}\n\tfmt.Println(out[0])",
		"P7\n",
	],
	[
		"a non-interface slice element",
		"CaseIterNonIfaceSlice",
		"ks := make([]int, 1)",
		"for ks[0] = range seqInt {\n\t}\n\tfmt.Println(ks[0])",
		"5\n",
	],
];

const yieldFitCases = [
	[
		"any",
		"CaseYieldAny",
		"var s any\n\tfor s = range seqI {\n\t}\n\tfmt.Println(s)",
		"1\n",
	],
	[
		"an implementing fmt.Stringer",
		"CaseYieldStringer",
		"var s fmt.Stringer\n\tfor s = range seqN {\n\t}\n\tfmt.Println(s)",
		"N\n",
	],
	[
		"a matching int",
		"CaseYieldInt",
		"var s int\n\tfor s = range seqI {\n\t}\n\tfmt.Println(s)",
		"1\n",
	],
	[
		"the two-value form of matching ints",
		"CaseYieldTwoInts",
		"var s, v int\n\tfor s, v = range seqII {\n\t}\n\tfmt.Println(s, v)",
		"1 2\n",
	],
];

const runRangeIterSuite = lazyAllTargetsSuite(`${ITER_PRELUDE}
func CaseIterStringer() {
	var s fmt.Stringer
	for s = range seq {
	}
	fmt.Println(s)
}

func CaseIterTwoValueStringer() {
	var k int
	var s fmt.Stringer
	for k, s = range seq2 {
	}
	fmt.Println(k, s)
}

func CaseIterAny() {
	var a any
	for a = range seq {
	}
	_, ok := a.(N)
	fmt.Println(ok)
	var k any
	var v any
	for k, v = range seq2 {
	}
	_, okv := v.(N)
	fmt.Println(k, okv)
}

func CaseIterDefineForm() {
	for s := range seq {
		var x fmt.Stringer = s
		fmt.Println(x)
	}
}

${iterNonIdentCases
	.map(
		([, fnName, decls, body]) => `func ${fnName}() {
	${decls}
	${body}
}`,
	)
	.join("\n\n")}

func CaseIterDerefStringer() {
	var v fmt.Stringer
	p := &v
	for *p = range seq {
	}
	fmt.Println(v)
}

func CaseIterDerefInt() {
	var v int
	p := &v
	for *p = range seqInt {
	}
	println(v)
}

${yieldFitCases
	.map(
		([, fnName, body]) => `func ${fnName}() {
	${body}
}`,
	)
	.join("\n\n")}

func main() {}
`);

test("range-over-func assignment into a Stringer boxes the value", async () => {
	await runRangeIterSuite("CaseIterStringer", "N10\n");
});

test("two-value range-over-func assignment boxes the second value", async () => {
	await runRangeIterSuite("CaseIterTwoValueStringer", "1 N10\n");
});

test("range-over-func assignment into an any keeps the defined type", async () => {
	await runRangeIterSuite("CaseIterAny", "true\n1 true\n");
});

test("range-over-func define form is unchanged", async () => {
	await runRangeIterSuite("CaseIterDefineForm", "N10\n");
});

section("Range assignment: range-over-func into non-identifier targets");

for (const [name, fnName, , , want] of iterNonIdentCases) {
	test(`range-over-func assignment into ${name}`, async () => {
		await runRangeIterSuite(fnName, want);
	});
}

section("Range assignment: a deref target counts as a use");

test("range-over-func assignment through a pointer used nowhere else compiles", async () => {
	await runRangeIterSuite("CaseIterDerefStringer", "N10\n");
});

test("range-over-func assignment through an int pointer used nowhere else compiles", async () => {
	await runRangeIterSuite("CaseIterDerefInt", "5\n");
});

for (const target of ["js", "both", "wasm"]) {
	test(`an unused pointer without a range loop still reports declared and not used (${target})`, () => {
		const src = `package main

func main() {
	var v int
	p := &v
}
`;
		const errors =
			target === "wasm"
				? compileWasm(src).errors
				: compile(src, { target }).errors;
		assertErrorContains(errors, "'p' declared and not used");
	});

	test(`an unused pointer next to a range-over-func loop on another target still reports it (${target})`, () => {
		const src = `package main

func seq(yield func(int) bool) {
	yield(5)
}

func main() {
	var v, w int
	p := &v
	q := &w
	for *p = range seq {
	}
}
`;
		const errors =
			target === "wasm"
				? compileWasm(src).errors
				: compile(src, { target }).errors;
		assertErrorContains(errors, "'q' declared and not used");
	});
}

section("Range-over-func assignment: the yielded value must fit the target");

const YIELD_PRELUDE = `package main

import "fmt"

type N int

func (n N) String() string { return "N" }

func seqI(yield func(int) bool) { yield(1) }
func seqN(yield func(N) bool) { yield(1) }
func seqII(yield func(int, int) bool) { yield(1, 2) }

`;

function iterErrors(target, body) {
	const src = `${YIELD_PRELUDE}func main() {\n\t${body}\n}\n`;
	return target === "wasm"
		? compileWasm(src).errors
		: compile(src, { target }).errors;
}

for (const [name, body, want] of [
	[
		"string",
		"var s string\n\tfor s = range seqI {\n\t}\n\t_ = s",
		"cannot use s (value of type int) as string value in assignment",
	],
	[
		"float64",
		"var s float64\n\tfor s = range seqI {\n\t}\n\t_ = s",
		"cannot use s (value of type int) as float64 value in assignment",
	],
	[
		"int64",
		"var s int64\n\tfor s = range seqI {\n\t}\n\t_ = s",
		"cannot use s (value of type int) as int64 value in assignment",
	],
	[
		"fmt.Stringer",
		"var s fmt.Stringer\n\tfor s = range seqI {\n\t}\n\t_ = s",
		"int does not implement fmt.Stringer",
	],
	[
		"a string slice element",
		'out := []string{""}\n\tfor out[0] = range seqI {\n\t}\n\t_ = out',
		"cannot use out[0] (value of type int) as string value in assignment",
	],
	[
		"the two-value form",
		"var s string\n\tvar v int\n\tfor s, v = range seqII {\n\t}\n\t_, _ = s, v",
		"cannot use s (value of type int) as string value in assignment",
	],
]) {
	for (const target of ["js", "both", "wasm"]) {
		test(`assigning an int yield to ${name} is rejected (${target})`, () => {
			assertErrorContains(iterErrors(target, body), want);
		});
	}
}

for (const [name, fnName, , want] of yieldFitCases) {
	test(`assigning a yield into ${name} runs (js, both, wasm)`, async () => {
		await runRangeIterSuite(fnName, want);
	});
}

test("ranging into a type-parameter target reports at the target", () => {
	const { errors } = compile(`package main
func f[T any](xs []string) {
	var t T
	for _, t = range xs {
	}
	_ = t
}
func main() { f[string](nil) }
`);
	assertErrorContains(
		errors,
		"cannot use t (value of type string) as T value in assignment",
	);
	const e = errors.find((x) => x.message.includes("as T value"));
	assertEqual(e.line, 4);
	assertEqual(e.col, 9);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
