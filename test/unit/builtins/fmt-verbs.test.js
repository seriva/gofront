// GoFront test suite — fmt verbs: %T, %U, %q on runes, %#v, flags, %[n] and
// %*d, 64-bit integers and the MISSING/EXTRA forms (both backends)

import {
	HELPER_IK,
	HELPER_STRUCT_KEY,
	HELPER_UHN,
	HELPER_UHX,
} from "../../../src/backend/js/runtime.js";
import {
	assertEqual,
	assertJsTargetsOutput,
	assertOutput,
	assertProgramOutput,
	assertWasmProgramOutput,
	compile,
	compileHybrid,
	compileHybridProject,
	lazyAllTargetsSuite,
	lazyHybridSuite,
	lazyProgramSuite,
	runJs,
	section,
	test,
} from "../helpers.js";

function runJsBody(body, decls = "") {
	const { js, errors } = compile(`package main
import "fmt"
${decls}
func main() {
${body}
}`);
	assertEqual(errors.length, 0, errors.join("\n"));
	return runJs(js);
}

// Runs `body` (which returns a string) on the JS and the WASM backend and
// returns the shared result.
function parity(body, decls = "", imports = []) {
	const extra = imports.map((i) => `import "${i}"`).join("\n");
	const src = `package main
import "fmt"
${extra}
${decls}
func Main() string {
${body}
}`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, jsRes);
	return jsRes;
}

const runParitySuite = lazyHybridSuite(`package main
import (
	"fmt"
	"math"
	"strings"
)

type P_p struct{ X int }
type P_dyn struct{ X int }
type P_sharp struct {
	X int
	Y string
}
type T_width struct{ A, B int }
type C_nil struct{ X int }
type N_any int
type Color_any int
type P_any struct{ X int }
type S_mv struct{ A int }
type M_any struct{ M map[string]int }

func T_generic[V any](x V) string { return fmt.Sprintf("%T", x) }
func fa_mv() (string, int) { return "v=%d", 5 }
func fw_mv(sb *strings.Builder) (*strings.Builder, string) { return sb, "hello" }
func c_mv() (any, int) { return S_mv{1}, 1 }

func CaseP_invalid() string { return fmt.Sprintf("%p|%p", 5, "s") }
func CaseP_ids() string {
	a := &P_p{1}
	b := &P_p{1}
	pa, pb := fmt.Sprintf("%p", a), fmt.Sprintf("%p", b)
	return fmt.Sprint(strings.HasPrefix(pa, "0x"), pa == fmt.Sprintf("%p", a), pa == pb, fmt.Sprintf("%p", a) == fmt.Sprintf("%p", &P_p{1}))
}
func CaseP_boxed_nil() string {
	x := 5
	s := &P_p{1}
	var nilPtr *int
	return fmt.Sprintf("%p|%p|%p", &x, s, nilPtr)
}
func CaseP_any_func() string {
	b := 1
	var x any = &b
	f := func() {}
	return fmt.Sprintf("%p|%p|%p", x, f, f)
}
func CaseD_ptr() string {
	x := 1
	return fmt.Sprintf("%d|%d", &x, &x)
}
func CaseFunc_id_sig() string {
	f := func() {}
	g := func(a int) string { return "" }
	return fmt.Sprintf("%v|%T|%T|", f, f, g) + fmt.Sprint(f, 1)
}
func CaseT_static() string {
	var r rune = 'x'
	var b byte = 1
	return fmt.Sprintf("%T %T %T %T %T", r, b, 1.5, []string{}, map[string]int{})
}
func CaseT_dyn() string {
	var a any = P_dyn{1}
	var b any = &P_dyn{2}
	var c any = "s"
	return fmt.Sprintf("%T %T %T %T", a, b, c, nil)
}
func CaseSharpV() string {
	var nilS []int
	return fmt.Sprintf("%#v %#v %#v %#v", P_sharp{1, "a"}, []int{1, 2}, map[string]int{"a": 1}, nilS)
}
func CaseFlags_indexes() string {
	return fmt.Sprintf("%[2]d %[1]d|%[3]*d|%.*f", 1, 2, 5, 42, 2, 3.14159)
}
func CaseFlags_runes() string {
	return fmt.Sprintf("%+d|% d|%#x|%U|%q", 5, 5, 255, 'A', 'x')
}
func CaseFlags_zeropad() string {
	return fmt.Sprintf("%#08x|%#06o", 255, 10)
}
func CasePtr_println_p() string {
	x := 5
	p := &x
	return fmt.Sprintln(p) + fmt.Sprintf("%p|%v", p, p)
}
func CaseUint64() string {
	var u uint64 = 1<<63 + 5
	return fmt.Sprintf("%d %x %o", u, u, u)
}
func CaseNegInt64() string {
	var n int64 = -255
	return fmt.Sprintf("%d %x %b", n, n, n)
}
func CaseMissingExtra() string {
	return fmt.Sprintf("%d %s", 1) + "|" + fmt.Sprintf("%d", 1, "a", 2.5) + "|" + fmt.Sprintf("%[3]d", 1) + "|" + fmt.Sprintf("%")
}
func CaseUnknownVerb() string {
	return fmt.Sprintf("%z", 3)
}
func CaseFloatRound() string {
	return fmt.Sprintf("%.0f|%.1f|%.1v|%.0f|%.2f|%.1e|%.2g", 2.5, 0.25, 2.5, 3.5, 1.005, 12500.0, 0.125)
}
func CaseFloatInf() string {
	return fmt.Sprintf("%d|%d|%d", 1e-7, math.Inf(1), math.Inf(-1))
}
func CaseWidthContainers() string {
	return fmt.Sprintf("%5v|%-5v|%3v|%3v", []int{1}, []int{1}, map[string]int{"a": 1}, T_width{1, 2})
}
func CaseNils() string {
	var c *C_nil
	var e error
	var m map[string]int
	return fmt.Sprintf("%d|%s|%.2v|%d|%#v", c, e, e, e, m)
}
func CaseT_namedScalar() string {
	return fmt.Sprintf("%T %T", any(N_any(1)), any(1))
}
func CaseT_sizedNamed() string {
	return fmt.Sprintf("%T %T %T", any(uint64(1)), any(Color_any(2)), any((*P_any)(nil)))
}
func CaseT_genericNil() string {
	return T_generic([]int(nil)) + " " + T_generic(map[string]int{})
}
func CaseFloat32Any() string {
	return fmt.Sprint(any(float32(0.1))) + " " + fmt.Sprintf("%v", any(float32(0.1)))
}
func CaseNilPtrT() string {
	var p *Color_any
	return fmt.Sprintf("%T %q", any(p), p)
}
func CasePrintfMv() string {
	return fmt.Sprintf(fa_mv())
}
func CaseFprintMv() string {
	var sb strings.Builder
	fmt.Fprint(fw_mv(&sb))
	return sb.String()
}
func CaseSprintlnMv() string {
	return fmt.Sprintln(c_mv())
}
func CaseSharpVMapAny() string {
	var x any = M_any{map[string]int{"k": 1}}
	return fmt.Sprintf("%#v", x)
}
func CaseNumIntVerbs() string {
	i := 65
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%c|%q|%U|%v", i, i, i, i, i, i, i, i, i, i, i, i)
}
func CaseNumIntVerbsNeg() string {
	i := -65
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%v", i, i, i, i, i, i, i, i, i)
}
func CaseNumInt8Verbs() string {
	i := int8(-128)
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%v", i, i, i, i, i, i, i, i, i) +
		"|" + fmt.Sprintf("%d|%x|%v", int8(127), int8(127), int8(127)) +
		"|" + fmt.Sprintf("%U", int8(-1))
}
func CaseNumUint16Verbs() string {
	i := uint16(65)
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%c|%q|%U|%v", i, i, i, i, i, i, i, i, i, i, i, i) +
		"|" + fmt.Sprintf("%d|%x|%v", uint16(65535), uint16(65535), uint16(65535))
}
func CaseNumInt32Verbs() string {
	i := int32(65)
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%c|%q|%U|%v", i, i, i, i, i, i, i, i, i, i, i, i) +
		"|" + fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%v", int32(-2147483648), int32(-2147483648), int32(-2147483648), int32(-2147483648), int32(-2147483648), int32(-2147483648), int32(-2147483648), int32(-2147483648), int32(-2147483648))
}
func CaseNumUintVerbs() string {
	i := uint(65)
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%c|%q|%U|%v", i, i, i, i, i, i, i, i, i, i, i, i) +
		"|" + fmt.Sprintf("%d|%x|%v", uint(4294967295), uint(4294967295), uint(4294967295))
}
func CaseNumInt64Verbs() string {
	var mn int64 = -1 << 63
	i := int64(65)
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%c|%q|%U|%v", i, i, i, i, i, i, i, i, i, i, i, i) +
		"|" + fmt.Sprintf("%d|%x|%v", mn, mn, mn)
}
func CaseNumUint64Verbs() string {
	var mx uint64 = ^uint64(0)
	i := uint64(65)
	return fmt.Sprintf("%d|%5d|%-5d|%05d|%x|%X|%o|%b|%c|%q|%U|%v", i, i, i, i, i, i, i, i, i, i, i, i) +
		"|" + fmt.Sprintf("%d|%x|%v", mx, mx, mx)
}
func CaseNumIntContainers() string {
	return fmt.Sprint([]int{1, 2, -3}) + "|" + fmt.Sprintf("%v", map[int]string{3: "c", 1: "a", 2: "b"}) + "|" + fmt.Sprintf("%v", P_p{7}) + "|" + fmt.Sprintf("%v", [3]int{4, 5, -6})
}
func CaseNumIntStar() string {
	w := 5
	return fmt.Sprintf("%*d|%*d", w, 42, w, -42)
}
`);

function parityCase(fnName) {
	const { wasmRes, jsRes } = runParitySuite(fnName);
	assertEqual(wasmRes, jsRes);
	return jsRes;
}

section("fmt %p");

test("%p prints %!p(T=value): there are no addresses", () => {
	assertEqual(parityCase("CaseP_invalid"), "%!p(int=5)|%!p(string=s)");
});

test("%p of a pointer prints the same id for the same pointer and a new one per object", () => {
	assertEqual(parityCase("CaseP_ids"), "true true false false");
});

test("%p of boxed scalar pointers, struct pointers and nil", () => {
	assertEqual(parityCase("CaseP_boxed_nil"), "0x1|0x2|0x0");
});

test("%p of a pointer held in an any and of a func", () => {
	assertEqual(parityCase("CaseP_any_func"), "0x1|0x2|0x2");
});

test("%d of a pointer to a scalar prints decimal digits", () => {
	assertEqual(parityCase("CaseD_ptr"), "1|1");
});

test("a func prints an id with %v and its signature with %T, and Sprint spaces it", () => {
	assertEqual(
		parityCase("CaseFunc_id_sig"),
		"0x1|func()|func(int) string|0x1 1",
	);
});

section("fmt %T and %#v");

test("%T uses the static type of each operand", () => {
	assertEqual(
		parityCase("CaseT_static"),
		"int32 uint8 float64 []string map[string]int",
	);
});

test("%T of an any operand uses the dynamic type", () => {
	assertEqual(parityCase("CaseT_dyn"), "main.P_dyn *main.P_dyn string <nil>");
});

test("%#v prints Go syntax", () => {
	assertEqual(
		parityCase("CaseSharpV"),
		'main.P_sharp{X:1, Y:"a"} []int{1, 2} map[string]int{"a":1} []int(nil)',
	);
});

section("fmt flags, indexes and widths");

test("%[n] indexes, %*d and %.*f", () => {
	assertEqual(parityCase("CaseFlags_indexes"), "2 1|   42|3.14");
});

test("%+d, % d, %#x, %U and %q on runes", () => {
	assertEqual(parityCase("CaseFlags_runes"), "+5| 5|0xff|U+0041|'x'");
});

test("%#08x and %#06o zero-pad the digits, then add the prefix, like Go", () => {
	assertEqual(parityCase("CaseFlags_zeropad"), "0x000000ff|000012");
});

test("a scalar pointer printed by Println and by %p gets one id on both targets", () => {
	assertEqual(parityCase("CasePtr_println_p"), "0x1\n0x1|0x1");
});

section("fmt 64-bit integers and operand errors");

test("uint64 above 2^63 formats exactly in WASM", () => {
	assertEqual(
		parityCase("CaseUint64"),
		"9223372036854775813 8000000000000005 1000000000000000000005",
	);
});

test("negative int64 prints a sign, not two's complement, under %x", () => {
	assertEqual(parityCase("CaseNegInt64"), "-255 -ff -11111111");
});

test("MISSING, EXTRA, BADINDEX and NOVERB forms match Go", () => {
	assertEqual(
		parityCase("CaseMissingExtra"),
		"1 %!s(MISSING)|1%!(EXTRA string=a, float64=2.5)|%!d(BADINDEX)|%!(NOVERB)",
	);
});

test("an unknown verb prints the bad-verb form", () => {
	assertEqual(parityCase("CaseUnknownVerb"), "%!z(int=3)");
});

test("JS: Printf with a wrong-type operand prints the bad-verb form", () => {
	assertEqual(
		runJsBody(`fmt.Printf("%d|%s\\n", "x", 5)`),
		"%!d(string=x)|%!s(int=5)",
	);
});

section("fmt number-backed integer arguments");

test("every verb of an int prints as Go does, flagged verbs through the full path", () => {
	assertEqual(
		parityCase("CaseNumIntVerbs"),
		"65|   65|65   |00065|41|41|101|1000001|A|'A'|U+0041|65",
	);
	assertEqual(
		parityCase("CaseNumIntVerbsNeg"),
		"-65|  -65|-65  |-0065|-41|-41|-101|-1000001|-65",
	);
});

test("int8 prints its extremes, and %U of a negative value wraps as 64-bit", () => {
	assertEqual(
		parityCase("CaseNumInt8Verbs"),
		"-128| -128|-128 |-0128|-80|-80|-200|-10000000|-128|127|7f|127|U+FFFFFFFFFFFFFFFF",
	);
});

test("uint16 prints its verbs and its maximum", () => {
	assertEqual(
		parityCase("CaseNumUint16Verbs"),
		"65|   65|65   |00065|41|41|101|1000001|A|'A'|U+0041|65|65535|ffff|65535",
	);
});

test("int32 prints its verbs and MinInt32", () => {
	assertEqual(
		parityCase("CaseNumInt32Verbs"),
		"65|   65|65   |00065|41|41|101|1000001|A|'A'|U+0041|65|-2147483648|-2147483648|-2147483648|-2147483648|-80000000|-80000000|-20000000000|-10000000000000000000000000000000|-2147483648",
	);
});

test("uint prints its verbs and its maximum", () => {
	assertEqual(
		parityCase("CaseNumUintVerbs"),
		"65|   65|65   |00065|41|41|101|1000001|A|'A'|U+0041|65|4294967295|ffffffff|4294967295",
	);
});

test("the int64 control still prints exactly as a 64-bit value", () => {
	assertEqual(
		parityCase("CaseNumInt64Verbs"),
		"65|   65|65   |00065|41|41|101|1000001|A|'A'|U+0041|65|-9223372036854775808|-8000000000000000|-9223372036854775808",
	);
});

test("the uint64 control still prints exactly as a 64-bit value", () => {
	assertEqual(
		parityCase("CaseNumUint64Verbs"),
		"65|   65|65   |00065|41|41|101|1000001|A|'A'|U+0041|65|18446744073709551615|ffffffffffffffff|18446744073709551615",
	);
});

test("ints in slices, maps, structs and arrays print, and map keys sort", () => {
	assertEqual(
		parityCase("CaseNumIntContainers"),
		"[1 2 -3]|map[1:a 2:b 3:c]|{7}|[4 5 -6]",
	);
});

test("an int operand gives the width of %*d", () => {
	assertEqual(parityCase("CaseNumIntStar"), "   42|  -42");
});

// ── Real-Go conformance (expected output captured from go run) ──

test("real Go output: fmt/any on JS and WASM", async () => {
	await assertProgramOutput(
		`package main

import (
	"errors"
	"fmt"
)

type P struct{ A int }

type Color int

func (c Color) String() string { return "color" }

type Named string

func show(v any) {
	fmt.Println(v)
	fmt.Println(fmt.Sprint(v))
	fmt.Printf("%v\\n", v)
}

func main() {
	show(5)
	show("hi")
	show(2.5)
	show(true)
	show(int8(-3))
	show(uint64(1 << 40))
	show(float32(1.5))
	show('x')
	show([]int{1, 2})
	show(P{3})
	show(&P{4})
	show([]string{"a", "b"})
	show(map[string]int{"a": 1})
	show(errors.New("boom"))
	show(Color(1))
	show(Named("n"))
	show([]P{{1}, {2}})
	show([]any{1, "a", nil})
	var n any
	show(n)
	fmt.Println("a", n, 3)

	var a any = 7
	fmt.Printf("%d|%v|%5d|%x\\n", a, a, a, a)
	var c any = Color(1)
	fmt.Printf("%d|%v|%s\\n", c, c, c)

	fmt.Println(fmt.Sprintf("%v", nil))
	fmt.Println(fmt.Sprint(nil), fmt.Sprintln(nil) == "<nil>\\n")
	fmt.Printf("%v %v\\n", nil, a)

	xs := []any{1, "a", 2.5}
	fmt.Println(fmt.Sprintf("%d %s %.1f", xs...))
	fmt.Println(xs...)
	fmt.Print(xs...)
	fmt.Println()
	fmt.Println(fmt.Sprint(xs...), fmt.Sprintln(xs...) == "1 a 2.5\\n")
	args := []any{"x", 4}
	fmt.Printf("%s=%d\\n", args...)
	fmt.Println("pre", xs)

	var e error = errors.New("err")
	var ea any = e
	fmt.Println(ea, e)
	var s fmt.Stringer = Color(0)
	fmt.Println(s)
}
`,
		`5
5
5
hi
hi
hi
2.5
2.5
2.5
true
true
true
-3
-3
-3
1099511627776
1099511627776
1099511627776
1.5
1.5
1.5
120
120
120
[1 2]
[1 2]
[1 2]
{3}
{3}
{3}
&{4}
&{4}
&{4}
[a b]
[a b]
[a b]
map[a:1]
map[a:1]
map[a:1]
boom
boom
boom
color
color
color
n
n
n
[{1} {2}]
[{1} {2}]
[{1} {2}]
[1 a <nil>]
[1 a <nil>]
[1 a <nil>]
<nil>
<nil>
<nil>
a <nil> 3
7|7|    7|7
1|color|color
<nil>
<nil> true
<nil> 7
1 a 2.5
1 a 2.5
1a2.5
1a2.5 true
x=4
pre [1 a 2.5]
err err
color
`,
	);
});

test("real Go output: fmt/basic on JS and WASM", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type point struct {
	X, Y int
}

func main() {
	fmt.Println("hello", 42, true, 2.5)
	fmt.Printf("%d|%5d|%-5d|%05d\\n", 7, 7, 7, 7)
	fmt.Printf("%s|%q|%v\\n", "go", "go", "go")
	fmt.Printf("%x|%X|%o|%b\\n", 255, 255, 8, 5)
	fmt.Printf("%.2f|%8.3f|%.1f\\n", 3.14159, 2.5, 1234.5678)
	fmt.Printf("%t|%c\\n", false, 'A')
	fmt.Printf("%v|%+v\\n", point{1, 2}, point{1, 2})
	fmt.Printf("%v|%v\\n", []int{1, 2, 3}, []string{"a", "b"})
	fmt.Printf("%%|%v%%\\n", 50)
	s := fmt.Sprintf("%03d-%s", 9, "x")
	fmt.Println(s, len(s))
	fmt.Print("no newline yet, ")
	fmt.Print("then one")
	fmt.Println()
	fmt.Println(fmt.Sprintf("%v|%6.2f|%-6s|", true, -1.5, "ab"))
}
`,
		`hello 42 true 2.5
7|    7|7    |00007
go|"go"|go
ff|FF|10|101
3.14|   2.500|1234.6
false|A
{1 2}|{X:1 Y:2}
[1 2 3]|[a b]
%|50%
009-x 5
no newline yet, then one
true| -1.50|ab    |
`,
	);
});

test("real Go output: fmt/errors on JS and WASM", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	// Missing arguments
	fmt.Println(fmt.Sprintf("%d %s", 1))
	fmt.Println(fmt.Sprintf("%d"))

	// Extra arguments
	fmt.Println(fmt.Sprintf("%d", 1, "a", 2.5))

	// Explicit argument index out of range
	fmt.Println(fmt.Sprintf("%[3]d", 1))
	fmt.Println(fmt.Sprintf("%[0]d", 1))

	// Incomplete format
	fmt.Println(fmt.Sprintf("%"))

	// Unknown verb
	fmt.Println(fmt.Sprintf("%z", 3))
	fmt.Println(fmt.Sprintf("%Y", "str"))
}
`,
		`1 %!s(MISSING)
%!d(MISSING)
1%!(EXTRA string=a, float64=2.5)
%!d(BADINDEX)
%!d(BADINDEX)
%!(NOVERB)
%!z(int=3)
%!Y(string=str)
`,
	);
});

test("real Go output: fmt/print on JS and WASM", async () => {
	await assertProgramOutput(
		`package main

import (
	"errors"
	"fmt"
	"strings"
)

type name string

func main() {
	// Print adds a space only between two operands when neither is a string.
	fmt.Print("a", "b", 1, 2, "c")
	fmt.Println()
	fmt.Print(1, 2, 3)
	fmt.Println()
	fmt.Print("x", 1, "y", 2.5, true, false, 'a')
	fmt.Println()
	var v any = "s"
	var n any
	fmt.Print(v, 1, v, n, n)
	fmt.Println()
	fmt.Print(name("p"), name("q"), 7)
	fmt.Println()

	// Sprint follows the same rule, Sprintln always separates.
	fmt.Println(fmt.Sprint("a", 1, 2, "b", 3.5, true, false) + "|")
	fmt.Println(fmt.Sprint() + "|")
	fmt.Println(fmt.Sprint("only") + "|")
	fmt.Print(fmt.Sprintln("a", 1, "b", 2, 3))
	fmt.Print(fmt.Sprintln())
	fmt.Println(len(fmt.Sprintln()))

	// Append* write into a []byte.
	b := []byte("x=")
	b = fmt.Append(b, 1, 2, "z")
	b = fmt.Appendf(b, "|%03d|%s", 7, "w")
	b = fmt.Appendln(b, "end", 9)
	fmt.Print(string(b))
	fmt.Println(len(b))
	c := fmt.Append(nil, "n", "m")
	fmt.Println(string(c), len(c))

	// error operands are not strings: Sprint/Print/Append space them.
	e1 := errors.New("a")
	e2 := errors.New("b")
	fmt.Println(fmt.Sprint(e1, e2) + "|")
	fmt.Println(fmt.Sprint(e1, 1, "x", e2) + "|")
	fmt.Println(fmt.Sprint("s", e1, "t") + "|")
	fmt.Print(e1, e2, "z")
	fmt.Println()
	fmt.Println(string(fmt.Append(nil, e1, e2)))

	// Append reuses spare capacity of dst, like append.
	sb := make([]byte, 2, 10)
	sc := fmt.Append(sb, "xy")
	sd := fmt.Append(sb, "zw")
	fmt.Println(len(sc), cap(sc) >= 4, string(sc[2:]), string(sd[2:]))
	hs := []byte("hello")
	hs2 := fmt.Append(hs[:2], "Z")
	fmt.Println(string(hs), string(hs2))
	hs3 := fmt.Appendf(hs[:1], "%s", "J")
	hs4 := fmt.Appendln(hs[:3], "K")
	fmt.Println(string(hs), string(hs3), len(hs4))
	// A full destination reallocates and leaves the original alone.
	fb := []byte("ab")
	fb2 := fmt.Append(fb[:2:2], "cd")
	fmt.Println(string(fb), string(fb2))

	// A result that does not fit in the spare capacity reallocates as a
	// whole: the caller's backing array stays untouched, however the
	// encoded bytes are chunked.
	long := strings.Repeat("k", 10000)
	for _, capacity := range []int{9000, 8192, 8193, 20000, 10000, 9999} {
		lb := make([]byte, 0, capacity)
		full := lb[:cap(lb)]
		for _, fn := range []int{0, 1, 2} {
			var out []byte
			switch fn {
			case 0:
				out = fmt.Append(lb, long)
			case 1:
				out = fmt.Appendf(lb, "%s", long)
			default:
				out = fmt.Appendln(lb, long)
			}
			sum := 0
			for _, x := range full {
				sum += int(x)
			}
			fmt.Println(capacity, fn, len(out), sum)
		}
	}
	// Fits exactly: written in place. One byte too long: untouched.
	base := make([]byte, 10, 20)
	fmt.Println(len(fmt.Append(base, "0123456789")), string(base[:cap(base)][10:20]))
	base2 := make([]byte, 10, 20)
	out2 := fmt.Append(base2, "0123456789A")
	tail := 0
	for _, x := range base2[:cap(base2)][10:20] {
		tail += int(x)
	}
	fmt.Println(len(out2), tail)
}
`,
		`ab1 2c
1 2 3
x1y2.5 true false 97
s1s<nil> <nil>
pq7
a1 2b3.5 true false|
|
only|
a 1 b 2 3

1
x=1 2z|007|wend 9
18
nm 2
a b|
a 1xb|
sat|
a bz
a b
4 true zw zw
heZlo heZ
hJZK
 hJ 5
ab abcd
9000 0 10000 0
9000 1 10000 0
9000 2 10001 0
8192 0 10000 0
8192 1 10000 0
8192 2 10001 0
8193 0 10000 0
8193 1 10000 0
8193 2 10001 0
20000 0 10000 1070000
20000 1 10000 1070000
20000 2 10001 1070010
10000 0 10000 1070000
10000 1 10000 1070000
10000 2 10001 1070000
9999 0 10000 0
9999 1 10000 0
9999 2 10001 0
20 0123456789
21 0
`,
	);
});

test("real Go output: fmt/stringer on JS and WASM", async () => {
	await assertProgramOutput(
		`package main

import (
	"errors"
	"fmt"
)

type Celsius float64

func (c Celsius) String() string { return fmt.Sprintf("%.1fC", float64(c)) }

type Color int

const (
	Red Color = iota
	Green
)

func (c Color) String() string {
	if c == Red {
		return "red"
	}
	return "green"
}

type Point struct{ X, Y int }

func (p Point) String() string { return fmt.Sprintf("(%d,%d)", p.X, p.Y) }

type Counter struct{ N int }

func (c *Counter) String() string { return fmt.Sprintf("counter=%d", c.N) }

type MyErr struct{ Code int }

func (e *MyErr) Error() string { return fmt.Sprintf("myerr %d", e.Code) }

type ValErr struct{ Msg string }

func (e ValErr) Error() string { return "valerr " + e.Msg }

type Holder struct {
	P    Point
	C    Color
	Name string
}

type Level string

func (l Level) String() string { return "L:" + string(l) }

type Pair struct {
	A Color
	b Color
	P Point
	q Point
}

type Both struct{ N int }

func (b Both) Error() string  { return "both-error" }
func (b Both) String() string { return "both-string" }

type PtrHolder struct{ C *Counter }

type PS struct{ N int }

func (p *PS) String() string { return "ps" }

type PW struct{ V PS }

type EW struct {
	error
	Code int
}

type NC struct{ N int }

func (c *NC) String() string { return "c" }

type NV struct{ N int }

func (v NV) String() string { return "v" }

type NE struct{ N int }

func (e *NE) Error() string { return "ne" }

func main() {
	fmt.Println(Celsius(36.6), Red, Green)
	fmt.Printf("%v|%s|%d\\n", Green, Green, Green)
	fmt.Println(Point{1, 2})
	p := Point{3, 4}
	fmt.Println(&p)
	fmt.Printf("%v|%s|%+v\\n", p, p, p)

	c := Counter{5}
	fmt.Println(&c)
	fmt.Printf("%v|%s\\n", &c, &c)
	fmt.Println(c)

	var err error = &MyErr{7}
	fmt.Println(err)
	fmt.Printf("%v|%s\\n", err, err)
	fmt.Println(ValErr{"x"}, &ValErr{"y"})
	wrapped := fmt.Errorf("wrap: %w", err)
	fmt.Println(wrapped, errors.Unwrap(wrapped))

	fmt.Println([]Color{Red, Green})
	fmt.Println([]Point{{1, 2}, {3, 4}})
	fmt.Println(map[string]Color{"a": Green, "b": Red})
	fmt.Println(map[Color]int{Green: 1, Red: 2})
	fmt.Println(Holder{Point{5, 6}, Green, "h"})
	fmt.Printf("%+v\\n", Holder{Point{5, 6}, Red, "h"})
	fmt.Println([]error{err, ValErr{"z"}})
	fmt.Println(fmt.Sprint(Red, Green), fmt.Sprintln(Point{0, 0}))
	var a any = Point{9, 9}
	fmt.Println(a)
	var nilErr error
	fmt.Println(nilErr)

	fmt.Printf("[%6v][%-6s][%6s]\\n", Green, Red, Point{1, 2})
	fmt.Println([]Level{"a", "b"}, [2]Color{Red, Green}, [][]Color{{Red}, {Green, Red}})
	fmt.Println(Pair{Red, Green, Point{1, 2}, Point{3, 4}})
	fmt.Printf("%+v\\n", Pair{Green, Red, Point{1, 2}, Point{3, 4}})
	fmt.Println(Both{1}, []Both{{2}})
	fmt.Println([]Counter{{1}, {2}})
	fmt.Println(PtrHolder{&Counter{8}})
	fmt.Println(map[string][]Color{"x": {Green}})
	var s fmt.Stringer = &c
	fmt.Println(s)
	s = Red
	fmt.Println(s, s.String())

	fmt.Printf("%#v|%v\\n", Green, Green)

	ps := []PS{{1}, {2}}
	fmt.Println(&ps[0])
	fmt.Println(ps)
	w := PW{PS{4}}
	pv := &w.V
	fmt.Println(pv)
	fmt.Println(w, &w)
	ws := []PW{{PS{5}}}
	fmt.Println(&ws[0].V, ws)

	fmt.Println(EW{errors.New("x"), 1}, &EW{errors.New("y"), 2})
	fmt.Println([]EW{{errors.New("z"), 3}})
	fmt.Printf("%v|%s\\n", EW{errors.New("v"), 4}, EW{errors.New("s"), 5})

	var nc *NC
	var nv *NV
	var ne *NE
	fmt.Println(nc, nv, ne)
	fmt.Println(fmt.Sprint(nc), fmt.Sprintf("%v|%s", nc, nv))
}
`,
		`36.6C red green
green|green|1
(1,2)
(3,4)
(3,4)|(3,4)|(3,4)
counter=5
counter=5|counter=5
{5}
myerr 7
myerr 7|myerr 7
valerr x valerr y
wrap: myerr 7 myerr 7
[red green]
[(1,2) (3,4)]
map[a:green b:red]
map[red:2 green:1]
{(5,6) green h}
{P:(5,6) C:red Name:h}
[myerr 7 valerr z]
red green (0,0)

(9,9)
<nil>
[ green][red   ][ (1,2)]
[L:a L:b] [red green] [[red] [green red]]
{red 1 (1,2) {3 4}}
{A:green b:0 P:(1,2) q:{X:3 Y:4}}
both-error [both-error]
[{1} {2}]
{counter=8}
map[x:[green]]
counter=5
red red
1|green
ps
[{1} {2}]
ps
{{4}} &{{4}}
ps [{{5}}]
x y
[z]
v|s
c <nil> ne
c c|<nil>
`,
	);
});

test("real Go output: fmt/verbs on JS and WASM", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type P struct {
	X int
	Y string
}

type Color int

func (c Color) String() string { return "color" }

type Celsius float64

type Pair struct {
	A, B int
}

func main() {
	// %T on static types
	var i int = 1
	var i8 int8 = 2
	var u uint = 3
	var u64 uint64 = 4
	var f float64 = 1.5
	var f32 float32 = 2.5
	var r rune = 'x'
	var b byte = 7
	fmt.Printf("%T %T %T %T %T %T %T %T\\n", i, i8, u, u64, f, f32, r, b)
	fmt.Printf("%T %T %T\\n", "s", true, nil)
	fmt.Printf("%T %T %T %T\\n", P{}, &P{}, Color(1), Celsius(2))
	fmt.Printf("%T %T %T\\n", []int{1}, map[string]int{}, []string{})
	fmt.Printf("%T %T\\n", [2]int{}, []P{})
	var a any = 5
	var s any = "s"
	var p any = P{1, "a"}
	var pp any = &P{1, "a"}
	fmt.Printf("%T %T %T %T\\n", a, s, p, pp)

	// %U and %c
	fmt.Printf("%U %U %U\\n", 'A', 0x1F600, r)
	fmt.Printf("%#U\\n", 'A')
	fmt.Printf("%c%c\\n", 72, 'i')

	// %q on runes, strings
	fmt.Printf("%q %q %q\\n", 'x', '\\n', r)
	fmt.Printf("%q %q\\n", "hi", "a\\"b")
	fmt.Printf("%q\\n", i)

	// %#v
	fmt.Printf("%#v %#v %#v %#v\\n", 1, "s", 2.5, true)
	fmt.Printf("%#v\\n", P{1, "a"})
	fmt.Printf("%#v\\n", &P{1, "a"})
	fmt.Printf("%#v %#v\\n", []int{1, 2}, []string{"a", "b"})
	fmt.Printf("%#v\\n", map[string]int{"a": 1})
	fmt.Printf("%#v\\n", [2]int{1, 2})
	fmt.Printf("%#v %#v\\n", Color(3), Celsius(2))
	fmt.Printf("%#v\\n", []P{{1, "a"}})
	fmt.Printf("%#v\\n", Pair{1, 2})

	// %#x %#o %#b and friends
	fmt.Printf("%#x %#X %#o %#b\\n", 255, 255, 8, 5)
	fmt.Printf("%x %X %o %b\\n", 255, 255, 8, 5)
	fmt.Printf("%#x\\n", "hi")
	fmt.Printf("% x|%# x\\n", "hi", "hi")

	// %+d and "% d"
	fmt.Printf("%+d %+d %+d\\n", 5, -5, 0)
	fmt.Printf("% d|% d|% d\\n", 5, -5, 0)
	fmt.Printf("%+5d|%-+5d|%+05d\\n", 5, 5, 5)
	fmt.Printf("%+.2f %+.1f\\n", 1.5, -1.5)

	// %x on byte slices and strings
	bs := []byte("hello")
	fmt.Printf("%x %X\\n", bs, bs)
	fmt.Printf("% x\\n", bs)
	fmt.Printf("%x\\n", "hello")
	fmt.Printf("%s %v\\n", bs, bs)

	// %e %E %G
	fmt.Printf("%e %E\\n", 1234.5678, 1234.5678)
	fmt.Printf("%.2e\\n", 1234.5678)
	fmt.Printf("%g %G\\n", 1e21, 1e-7)

	// explicit argument indexes
	fmt.Printf("%[2]d %[1]d\\n", 1, 2)
	fmt.Printf("%[1]d %[1]x %[1]o\\n", 10)
	fmt.Printf("%[2]s %s\\n", "a", "b")

	// width and precision from arguments
	fmt.Printf("%*d|\\n", 5, 42)
	fmt.Printf("%-*d|\\n", 5, 42)
	fmt.Printf("%.*f|\\n", 2, 3.14159)
	fmt.Printf("%*.*f|\\n", 8, 3, 3.14159)

	// %p text is covered by a unit test (addresses differ per run)
	fmt.Printf("%v %d\\n", true, []int{1, 2})
	fmt.Printf("%5t|%-7t|\\n", true, false)
	fmt.Printf("%6.2f|%-8.3f|%08.3f\\n", 3.14159, 2.5, -2.5)
	fmt.Printf("%5s|%-5s|%.2s\\n", "ab", "ab", "abcdef")
	fmt.Printf("%5c|%-3c|\\n", 'x', 'y')
}
`,
		`int int8 uint uint64 float64 float32 int32 uint8
string bool <nil>
main.P *main.P main.Color main.Celsius
[]int map[string]int []string
[2]int []main.P
int string main.P *main.P
U+0041 U+1F600 U+0078
U+0041 'A'
Hi
'x' '\\n' 'x'
"hi" "a\\"b"
'\\x01'
1 "s" 2.5 true
main.P{X:1, Y:"a"}
&main.P{X:1, Y:"a"}
[]int{1, 2} []string{"a", "b"}
map[string]int{"a":1}
[2]int{1, 2}
3 2
[]main.P{main.P{X:1, Y:"a"}}
main.Pair{A:1, B:2}
0xff 0XFF 010 0b101
ff FF 10 101
0x6869
68 69|0x68 0x69
+5 -5 +0
 5|-5| 0
   +5|+5   |+0005
+1.50 -1.5
68656c6c6f 68656C6C6F
68 65 6c 6c 6f
68656c6c6f
hello [104 101 108 108 111]
1.234568e+03 1.234568E+03
1.23e+03
1e+21 1E-07
2 1
10 a 12
b %!s(MISSING)
   42|
42   |
3.14|
   3.142|
true [1 2]
 true|false  |
  3.14|2.500   |-002.500
   ab|ab   |ab
    x|y  |
`,
	);
});

// Runs `fnName` on the js target, as a `both` package and on WebAssembly,
// compiling each of the two programs lazily once across all section tests.
const ALL_TARGETS_SRC = `package main
import "fmt"

type A_map struct{ M map[string]int }
type A_nested struct {
	M  map[string]int
	MM map[string]map[string]int
	SM []map[string]int
	m  map[int]string
}
type Named_map map[string]int
type N_nested struct {
	Q Named_map
	E struct{ M map[string]bool }
}
type In_emb struct{ X int }
type Out_emb struct {
	In_emb
	Y int
}
type Out2_emb struct {
	*In_emb
	Y int
}
type Deep_emb struct {
	Out_emb
	Z int
}
type In_map struct {
	X int
	M map[string]int
}
type Out_map struct {
	In_map
	Y int
}
type Color_prec int
func (c Color_prec) String() string { return "color" }
type E_prec struct{}
func (E_prec) Error() string { return "errorstring" }
type F_prec struct {
	A float32
	B float64
	C int
}

func CaseMapFieldAny() string {
	var a any = A_map{M: map[string]int{"k": 1}}
	return fmt.Sprint(a) + "|" + fmt.Sprintf("%v|%+v", a, a) + "|" + fmt.Sprint([]any{a})
}
func CaseMapFieldsContainers() string {
	a := A_nested{M: map[string]int{"k": 1}, MM: map[string]map[string]int{"a": {"b": 1}}, SM: []map[string]int{{"x": 1}}, m: map[int]string{1: "z"}}
	n := N_nested{Q: Named_map{"a": 1}}
	n.E.M = map[string]bool{"t": true}
	var x any = a
	return fmt.Sprint(x) + "|" + fmt.Sprintf("%+v|%v|%v", a, &A_nested{M: map[string]int{"k": 1}, MM: map[string]map[string]int{}, SM: []map[string]int{}, m: map[int]string{}}, n) + "|" + fmt.Sprint(map[string]map[string]int{"a": {"b": 1}})
}
func CasePromotedFields() string {
	o := Out_emb{In_emb{3}, 1}
	var b any = o
	d := Deep_emb{o, 2}
	return fmt.Sprint(o) + "|" + fmt.Sprintf("%+v|%#v|%v|%v", o, o, b, []any{b}) + "|" + fmt.Sprintf("%v|%+v|%v", d, d, &Out_emb{In_emb{3}, 1})
}
func CaseEmbeddedMapField() string {
	o := Out_map{In_map{3, map[string]int{"m": 2}}, 1}
	var oi any = o
	return fmt.Sprint(o, oi, &Out_map{In_map{3, map[string]int{"m": 2}}, 1}) + "|" + fmt.Sprintf("%+v|%#v|%v", o, o, []Out_map{o})
}
func CaseNilSliceVerbs() string {
	var s []string
	return fmt.Sprintf("%x|%c|%.3v|%.2v|%U|%q", 3.5, 3.5, 3.14159, "abc", int32(-1), s)
}
func CaseHexFloats() string {
	return fmt.Sprintf("%x|%X|%.2x|%.0x|%x|%x|%x|%x|%x", 1.0, 255.5, 3.14159, 2.5, -0.5, 0.0, 1e300, float32(0.1), []float64{1, 0.5})
}
func CaseBinFloats() string {
	return fmt.Sprintf("%b|%b", float32(3.5), 0.1)
}
func CaseIntVerbsRejectFloat() string {
	return fmt.Sprintf("%c|%c|%q|%U|%d|%d|%o", 65.0, 65, 65.0, 65.0, 3.0, float32(2), 8.5)
}
func CaseCharQuoteUInt() string {
	return fmt.Sprintf("%c|%q|%U|%U|%#U|%08.3U", 65, 'x', 0x1F600, int8(-1), 'x', 65)
}
func CasePrecisionV() string {
	return fmt.Sprintf("%.3v|%.2v|%.2v|%5.1v|%.0v|%.3v|%.2v", 3.14159, "héllo", true, 2.55, 7, 5, []string{"abc", "def"})
}
func CasePrecisionVReach() string {
	return fmt.Sprintf("%.2v|%.3v|%.2v|%.3v|%.3v", Color_prec(1), E_prec{}, map[string]float64{"a": 1.2345}, nil, 2+3i)
}
func CaseNilEmptySliceElem() string {
	var bs []byte
	var ss []string
	var is []int
	return fmt.Sprintf("%q|%q|%s|%s|%x|%x|%s", bs, ss, bs, ss, bs, is, is) + fmt.Sprintf("|%s|%x|%q|%v|%q|%x|%s", []byte("hi"), []byte("hi"), []byte("hi"), []byte("hi"), []string{"a"}, []string{"ab"}, [2]string{"a", "b"})
}
func CaseFloat32Shortest() string {
	var f32 float32 = 0.1
	return fmt.Sprint(float32(0.1), " ", float32(1)/3, " ", []float32{0.1}, " ", float64(9007199254740992), " ", f32) + fmt.Sprintf("|%v|%g|%v", float32(0.1), float32(16777216), float32(1e21))
}
func CaseFloatExponents() string {
	return fmt.Sprint(1e20, " ", 1e21, " ", 123456789.0, " ", float32(123456789), " ", float64(1e6), " ", 100000.0, " ", 1e-5) + fmt.Sprintf("|%v|%v", float64(1e6), map[string]float64{"a": 1e6})
}
func CaseFloat32Containers() string {
	return fmt.Sprint(map[string]float32{"a": 0.1}, struct{ F float32 }{0.1}, F_prec{0.1, 1e6, 7}, &F_prec{0.2, 0.5, 1}, [2]float32{0.1, 0.25}, []F_prec{{0.1, 2, 3}})
}
func CaseMapSpecialKeys() string {
	m := map[string]int{"__proto__": 1, "constructor": 2, "toString": 3, "__nm": 4}
	return fmt.Sprintf("%v|%+v|%#v", m, m, m) + "|" + fmt.Sprint(map[string]any{"a": 1, "__proto__": 2})
}
`;

const runAllTargetsHybrid = lazyHybridSuite(ALL_TARGETS_SRC);
let allTargetsBothJs = null;

function allTargetsCase(fnName) {
	const { wasmRes, jsRes } = runAllTargetsHybrid(fnName);
	assertEqual(wasmRes, jsRes);
	if (!allTargetsBothJs) {
		const both = compile(`//gofront:target both\n${ALL_TARGETS_SRC}`);
		assertEqual(both.errors.length, 0, both.errors.join("\n"));
		allTargetsBothJs = both.js;
	}
	assertEqual(runJs(`${allTargetsBothJs}\nconsole.log(${fnName}());`), jsRes);
	return jsRes;
}

section("fmt parity: composites in any and embedded structs (all targets)");

test("a map field of a struct held in an any prints as a map", () => {
	assertEqual(
		allTargetsCase("CaseMapFieldAny"),
		"{map[k:1]}|{map[k:1]}|{M:map[k:1]}|[{map[k:1]}]",
	);
});

test("map fields print as maps in structs, pointers, nested maps, slices and anonymous structs", () => {
	assertEqual(
		allTargetsCase("CaseMapFieldsContainers"),
		"{map[k:1] map[a:map[b:1]] [map[x:1]] map[1:z]}|{M:map[k:1] MM:map[a:map[b:1]] SM:[map[x:1]] m:map[1:z]}|&{map[k:1] map[] [] map[]}|{map[a:1] {map[t:true]}}|map[a:map[b:1]]",
	);
});

test("%v of a map with keys that name object properties prints sorted like Go", () => {
	assertEqual(
		allTargetsCase("CaseMapSpecialKeys"),
		'map[__nm:4 __proto__:1 constructor:2 toString:3]|map[__nm:4 __proto__:1 constructor:2 toString:3]|map[string]int{"__nm":4, "__proto__":1, "constructor":2, "toString":3}|map[__proto__:2 a:1]',
	);
});

test("promoted fields of an embedded struct print once", () => {
	assertEqual(
		allTargetsCase("CasePromotedFields"),
		"{{3} 1}|{In_emb:{X:3} Y:1}|main.Out_emb{In_emb:main.In_emb{X:3}, Y:1}|{{3} 1}|[{{3} 1}]|{{{3} 1} 2}|{Out_emb:{In_emb:{X:3} Y:1} Z:2}|&{{3} 1}",
	);
});

test("an embedded struct with a map field prints like Go", () => {
	assertEqual(
		allTargetsCase("CaseEmbeddedMapField"),
		'{{3 map[m:2]} 1} {{3 map[m:2]} 1} &{{3 map[m:2]} 1}|{In_map:{X:3 M:map[m:2]} Y:1}|main.Out_map{In_map:main.In_map{X:3, M:map[string]int{"m":2}}, Y:1}|[{{3 map[m:2]} 1}]',
	);
});

test("%x, %c, %.3v, %U and %q of a nil slice follow Go", () => {
	assertEqual(
		allTargetsCase("CaseNilSliceVerbs"),
		"0x1.cp+01|%!c(float64=3.5)|3.14|ab|U+FFFFFFFFFFFFFFFF|[]",
	);
});

test("%x of floats prints hexadecimal floats", () => {
	assertEqual(
		allTargetsCase("CaseHexFloats"),
		"0x1p+00|0X1.FFP+07|0x1.92p+01|0x1p+01|-0x1p-01|0x0p+00|0x1.7e43c8800759cp+996|0x1.99999ap-04|[0x1p+00 0x1p-01]",
	);
});

test("%b of floats prints mantissa and exponent", () => {
	assertEqual(
		allTargetsCase("CaseBinFloats"),
		"14680064p-22|7205759403792794p-56",
	);
});

test("integer verbs reject floats and %c, %q, %U reject them as bad verbs", () => {
	assertEqual(
		allTargetsCase("CaseIntVerbsRejectFloat"),
		"%!c(float64=65)|A|%!q(float64=65)|%!U(float64=65)|%!d(float64=3)|%!d(float32=2)|%!o(float64=8.5)",
	);
});

test("%c, %q and %U on integers, with a negative value as 64-bit", () => {
	assertEqual(
		allTargetsCase("CaseCharQuoteUInt"),
		"A|'x'|U+1F600|U+FFFFFFFFFFFFFFFF|U+0078 'x'|  U+0041",
	);
});

test("a precision on %v applies to numbers and strings", () => {
	assertEqual(
		allTargetsCase("CasePrecisionV"),
		"3.14|h\u00e9|true|    3|7|005|[ab de]",
	);
});

test("a precision on %v reaches Stringer, error, map, nil and complex operands", () => {
	assertEqual(
		allTargetsCase("CasePrecisionVReach"),
		"co|err|map[a:1.2]|<nil>|(2+3i)",
	);
});

test("%s, %q and %x on nil and empty slices read the element type", () => {
	assertEqual(
		allTargetsCase("CaseNilEmptySliceElem"),
		'""|[]||[]||[]|[]|hi|6869|"hi"|[104 105]|["a"]|[6162]|[a b]',
	);
});

test("float32 and float64 print the shortest form that round-trips", () => {
	assertEqual(
		allTargetsCase("CaseFloat32Shortest"),
		"0.1 0.33333334 [0.1] 9.007199254740992e+15 0.1|0.1|1.6777216e+07|1e+21",
	);
});

test("floats use Go's exponent forms in Print and in containers", () => {
	assertEqual(
		allTargetsCase("CaseFloatExponents"),
		"1e+20 1e+21 1.23456789e+08 1.2345679e+08 1e+06 100000 1e-05|1e+06|map[a:1e+06]",
	);
});

test("float32 and float64 fields, elements and values print shortest in containers", () => {
	assertEqual(
		allTargetsCase("CaseFloat32Containers"),
		"map[a:0.1] {0.1} {0.1 1e+06 7} &{0.2 0.5 1} [0.1 0.25] [{0.1 2 3}]",
	);
});

section("fmt: multi-value calls as operands (all targets)");

// Runs Main on the JS and WASM backends and as a `both` package; returns the
// printed text.
function printAllTargets(body, decls = "", imports = '"fmt"') {
	const src = `package main
import (${imports})
${decls}
func Main() {
${body}
}`;
	const { output } = compileHybrid(src).run("Main");
	const both = compile(`//gofront:target both\n${src}\nfunc main() { Main() }`);
	assertEqual(both.errors.length, 0, both.errors.join("\n"));
	assertEqual(runJs(both.js).trimEnd(), output);
	return output;
}

test("Println spreads the results of a multi-value call", () => {
	assertEqual(
		printAllTargets(
			`fmt.Println(strings.Cut("a=b", "="))`,
			"",
			'"fmt"; "strings"',
		),
		"a b true",
	);
	assertEqual(
		printAllTargets(
			`fmt.Println(strconv.ParseFloat("1.5", 64))`,
			"",
			'"fmt"; "strconv"',
		),
		"1.5 <nil>",
	);
	assertEqual(
		printAllTargets(`fmt.Println(strconv.Atoi("zz"))`, "", '"fmt"; "strconv"'),
		'0 strconv.Atoi: parsing "zz": invalid syntax',
	);
});

test("nil slices and maps in a multi-value call print as empty", () => {
	const decls = `
type P struct{ A int }
func f() ([]*P, []int, map[string]int) { return nil, nil, nil }
func three() (uint64, error, []int) { var u uint64 = 1 << 63; return u, nil, nil }`;
	assertEqual(
		printAllTargets(
			`fmt.Println(f())
fmt.Println(three())
fmt.Println(fmt.Sprint(three()))
fmt.Print(fmt.Sprintln(three()))`,
			decls,
		),
		"[] [] map[]\n9223372036854775808 <nil> []\n9223372036854775808 <nil> []\n9223372036854775808 <nil> []",
	);
});

test("Sprint and Sprintln take every result of a multi-value call", () => {
	assertEqual(
		printAllTargets(
			`fmt.Println(fmt.Sprint(two()))
	fmt.Print(fmt.Sprintln(two()))`,
			'func two() (int, string) { return 1, "x" }',
		),
		"1x\n1 x",
	);
});

test("multi-value operands keep pointers, values, floats and unsigned integers", () => {
	assertEqual(
		printAllTargets(
			`fmt.Println(g())`,
			`type T struct{ A int }
func g() (*T, T, float32, uint32, any) { return &T{2}, T{3}, 0.1, 4000000000, uint64(1 << 63) }`,
		),
		"&{2} {3} 0.1 4000000000 9223372036854775808",
	);
});

section("fmt BigInt formatting and key encoding helpers (Task 1.2)");

test("64-bit integers with fmt verbs (%d %x %X %o %O %b %c %q %U %v, width and flags)", () => {
	const cases = [
		["%d", "max", "9223372036854775807"],
		["%d", "min", "-9223372036854775808"],
		["%d", "umax", "18446744073709551615"],
		["%x", "max", "7fffffffffffffff"],
		["%X", "max", "7FFFFFFFFFFFFFFF"],
		["%o", "max", "777777777777777777777"],
		["%O", "max", "0o777777777777777777777"],
		["%b", "int64(15)", "1111"],
		["%b", "int64(-15)", "-1111"],
		["%c", "int64(65)", "A"],
		["%q", "int64(65)", "'A'"],
		["%U", "int64(65)", "U+0041"],
		["%#U", "int64(65)", "U+0041 'A'"],
		["%U", "int64(-1)", "U+FFFFFFFFFFFFFFFF"],
		["%U", "int64(1) << 60", "U+1000000000000000"],
		["%v", "max", "9223372036854775807"],
		["%22d", "max", "   9223372036854775807"],
		["%-22d", "max", "9223372036854775807   "],
		["%022d", "max", "0009223372036854775807"],
		["%+d", "max", "+9223372036854775807"],
		["% d", "max", " 9223372036854775807"],
		["%+d", "min", "-9223372036854775808"],
		["%f", "int64(42)", "%!f(int64=42)"],
	];
	const body = `var max int64 = 9223372036854775807
var min int64 = -9223372036854775808
var umax uint64 = 18446744073709551615
out := ""
${cases.map(([f, v]) => `out += fmt.Sprintf(${JSON.stringify(f)}, ${v}) + "|"`).join("\n")}
return out`;
	assertEqual(parity(body), `${cases.map((c) => c[2]).join("|")}|`);
});

test("BigInt and struct keys encoding helpers", () => {
	const code = `
${HELPER_UHN};
${HELPER_UHX};
${HELPER_STRUCT_KEY};
${HELPER_IK};
const s1 = { A: 1n, toString() { return __sk(this); } };
const s2 = { A: 2n, toString() { return __sk(this); } };
const m = { [s1]: 10, [s2]: 20 };
return {
  keysLen: Object.keys(m).length,
  ik: __ik(123n),
  kd: __kd(__ik(123n)),
};`;
	const res = new Function(code)();
	assertEqual(res.keysLen, 2);
	assertEqual(res.ik, "\u0001bigint:123");
	assertEqual(res.kd, 123n);
});

const runFmtProgramMiscSuite = lazyProgramSuite(`package main

import (
	"fmt"
	"math"
	"os"
)

func Case64BitPrintfAndBoxing() {
	a, b := int64(math.MaxInt64), uint64(math.MaxUint64)
	fmt.Printf("%d|%x|%22d|%v\\n", a, a, b, b)
	fmt.Println(any(uint64(1 << 63)))
}

func fwStdout() (*os.File, string) { return os.Stdout, "hello" }

func CaseFprintReturnedFile() {
	fmt.Fprint(fwStdout())
	fmt.Fprintln(fwStdout())
}

func CaseFprintStdoutStderr() {
	fmt.Fprint(os.Stdout, "a", 1, 2, "b")
	fmt.Fprintln(os.Stdout, " é", 3.5, true)
	fmt.Fprintf(os.Stdout, "%05.1f|%-4s|%x\\n", 3.14159, "ab", 255)
	fmt.Fprint(os.Stderr)
	fmt.Fprintln(os.Stdout)
	n, err := fmt.Fprintf(os.Stdout, "%s\\n", "é")
	fmt.Println(n, err)
}

type Level int8
type Mask uint8
type Ratio float32

func CasePrintStaticTypedNumbers() {
	fmt.Println(3.0, float32(2), int8(-3), uint8(200), uint64(1<<63), 'x', byte('y'), uint16(7))
	fmt.Println(1e6, float32(1e6), 100000.0, float32(16777216), 1e-7, float32(0.1))
	fmt.Println(Level(-2), Mask(255), Ratio(1.5), []Level{1, -1}, [2]Mask{1, 2}, map[Level]Ratio{2: 0.5, -1: 2})
	fmt.Println(int64(1)<<62, uint64(1)<<63, -1<<62)
	fmt.Println(fmt.Sprint(3.0, 3.0), fmt.Sprint(float32(3), "x", 2), fmt.Sprintln(uint8(1), uint8(2)))
	var i8 int8 = -128
	var u32 uint32 = 1 << 31
	fmt.Println(i8, u32, uintptr(9), complex64(1+2i), complex(float32(1), 2))
}

func tryAssertInt(w any) {
	defer func() { fmt.Println(recover()) }()
	_ = w.(int)
}

func CaseFailedAssertionsFuncNames() {
	tryAssertInt(func(int) string { return "" })
	tryAssertInt(func() {})
}

func main() {}
`);

const runFmtTypeAllTargetsSuite = lazyAllTargetsSuite(`package main

import "fmt"

type Box[T any] struct{ V T }

func CaseTFuncContainers() {
	var f [2]func()
	var w any = f
	fmt.Printf("%T\\n", w)
	var s []func()
	w = s
	fmt.Printf("%T\\n", w)
	var g [2]func(int) bool
	w = g
	fmt.Printf("%T\\n", w)
	var mm map[string][2]func()
	w = mm
	fmt.Printf("%T\\n", w)
	w = map[string][2]func(){}
	fmt.Printf("%T\\n", w)
}

func CaseTAnonStructFields() {
	fmt.Printf("%T\\n", struct{ X, Y int }{})
	var a any = struct{ X, Y int }{}
	fmt.Printf("%T\\n", a)
	fmt.Printf("%T\\n", []struct{ X, Y int }{})
	fmt.Printf("%T\\n", Box[struct{ X, Y int }]{})
}

func CaseTAnonStructTags() {
	fmt.Printf("%T\\n", Box[struct{ X int \`json:"x"\` }]{})
}

func CaseTAnonStructQuotedTags() {
	fmt.Printf("%T\\n", struct{ X int "a\\vb\\x01\\u00a0\\U0001f600" }{})
	fmt.Printf("%T\\n", Box[struct{ X int "\\a\\x7f\\\\é" }]{})
	fmt.Printf("%#v\\n", struct{ X int "a\\vb\\x01" }{})
}

func CaseTAnonStructDiffTags() {
	fmt.Printf("%T\\n", struct{ X int "a" }{})
	fmt.Printf("%T\\n", struct{ X int "b" }{})
	var c any = []struct{ X int "c" }{{3}}
	var d any = &struct{ X int "d" }{4}
	fmt.Printf("%T %T %v\\n", c, d, d)
}

func CaseTAnonStructTagSpelling() {
	fmt.Printf("%T\\n", struct{ X int "a:0;Y:int:" }{})
	fmt.Printf("%T\\n", struct{ X int "a"; Y int }{})
	fmt.Printf("%T\\n", struct{ X struct{ A int "p:0}:1;Q:int" } }{})
	fmt.Printf("%T\\n", struct{ X struct{ A int "p"; Q int } }{})
}

func CaseTAnonStructTrailingDollar() {
	var a any = struct{ X int "ptr" }{1}
	var b any = struct{ X int "ptr$" }{2}
	_, ok := b.(struct{ X int "ptr" })
	fmt.Printf("%T %T %v\\n", a, b, ok)
	var c any = Box[struct{ X int "sl$" }]{}
	_, ok = c.(Box[struct{ X int "sl" }])
	fmt.Printf("%T %v\\n", c, ok)
}

func CaseTAnonIfaceSliceMap() {
	fmt.Printf("%T\\n", []interface{ M() int }{})
	fmt.Printf("%T\\n", map[string]interface{ M() int }{})
}

func main() {}
`);

test("64-bit int and uint Printf verbs and any boxing (Task 1.3)", async () => {
	await runFmtProgramMiscSuite(
		"Case64BitPrintfAndBoxing",
		"9223372036854775807|7fffffffffffffff|  18446744073709551615|18446744073709551615\n9223372036854775808\n",
	);
});

section("fmt rounding, width and nil operands");

test("float precision rounds exact ties to even", () => {
	assertEqual(parityCase("CaseFloatRound"), "2|0.2|2|4|1.00|1.2e+04|0.12");
});

test("integer verbs on infinities and small floats print Go's bad-verb text", () => {
	assertEqual(
		parityCase("CaseFloatInf"),
		"%!d(float64=1e-07)|%!d(float64=+Inf)|%!d(float64=-Inf)",
	);
});

test("a width applies to each element of slices, maps and structs", () => {
	assertEqual(
		parityCase("CaseWidthContainers"),
		"[    1]|[1    ]|map[  a:  1]|{  1   2}",
	);
});

test("nil pointers, interfaces and maps follow Go", () => {
	assertEqual(
		parityCase("CaseNils"),
		"0|%!s(<nil>)|<nil>|%!d(<nil>)|map[string]int(nil)",
	);
});

section("fmt typed values through any and type parameters");

test("%T of a named scalar boxed in any keeps its name", () => {
	assertEqual(parityCase("CaseT_namedScalar"), "main.N_any int");
});

test("%T of sized and named values in any, and typed nil pointers", () => {
	assertEqual(
		parityCase("CaseT_sizedNamed"),
		"uint64 main.Color_any *main.P_any",
	);
});

test("%T of nil slices and maps reached through a type parameter", () => {
	assertEqual(parityCase("CaseT_genericNil"), "[]int map[string]int");
});

test("a float32 converted to any prints its shortest float32 form", () => {
	assertEqual(parityCase("CaseFloat32Any"), "0.1 0.1");
});

test("a nil pointer keeps its type for %T and %q", () => {
	assertEqual(
		parityCase("CaseNilPtrT"),
		"*main.Color_any %!q(*main.Color_any=<nil>)",
	);
});

test("a nil pointer stored in a JS any variable keeps its type for %T", () => {
	assertEqual(
		runJsBody(
			`var p *Color
	var a any = p
	fmt.Println(fmt.Sprintf("%T %q", a, p))`,
			"type Color int",
		),
		"*main.Color %!q(*main.Color=<nil>)",
	);
});

section("fmt multi-value calls as the whole argument list");

test("Printf(f()) takes the format and operands from the call", () => {
	assertEqual(parityCase("CasePrintfMv"), "v=5");
});

test("Fprint(f()) takes the writer and operands from the call", () => {
	assertEqual(parityCase("CaseFprintMv"), "hello");
});

test("Fprint(f()) writes to an *os.File returned by the call", async () => {
	await runFmtProgramMiscSuite("CaseFprintReturnedFile", "hellohello\n");
});

test("Fprint* to os.Stdout and os.Stderr write exactly the formatted text", async () => {
	await runFmtProgramMiscSuite(
		"CaseFprintStdoutStderr",
		`a1 2b é 3.5 true
003.1|ab  |ff

é
3 <nil>
`,
	);
});

test("Println(f()) of an any result holding a struct prints the struct", () => {
	assertEqual(parityCase("CaseSprintlnMv"), "{1} 1\n");
});

section("fmt %#v of maps inside any");

test("%#v of a struct holding a map prints the map type", () => {
	assertEqual(
		parityCase("CaseSharpVMapAny"),
		'main.M_any{M:map[string]int{"k":1}}',
	);
});

test("Print family keeps the type of statically typed numbers", async () => {
	await runFmtProgramMiscSuite(
		"CasePrintStaticTypedNumbers",
		`3 2 -3 200 9223372036854775808 120 121 7
1e+06 1e+06 100000 1.6777216e+07 1e-07 0.1
-2 255 1.5 [1 -1] [1 2] map[-1:2 2:0.5]
4611686018427387904 9223372036854775808 -4611686018427387904
3 3 3x2 1 2

-128 2147483648 9 (1+2i) (1+2i)
`,
	);
});

section("fmt %T of func types in an any");

test("%T names arrays, slices and maps of funcs in an any", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTFuncContainers",
		"[2]func()\n[]func()\n[2]func(int) bool\nmap[string][2]func()\nmap[string][2]func()\n",
	);
});

test("a nil func in an any keeps its type in WASM", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	var h func(int) string
	var w any = h
	fmt.Printf("%T %v\\n", w, w == nil)
	switch x := w.(type) {
	case func(int) string:
		fmt.Println("func", x == nil)
	default:
		fmt.Println("default")
	}
}
`,
		"func(int) string false\nfunc true\n",
	);
});

test("failed assertions name func types as Go does", async () => {
	await runFmtProgramMiscSuite(
		"CaseFailedAssertionsFuncNames",
		"interface conversion: interface {} is func(int) string, not int\ninterface conversion: interface {} is func(), not int\n",
	);
	await assertJsTargetsOutput(
		`package main

import "fmt"

func try(w any) {
	defer func() { fmt.Println(recover()) }()
	_ = w.(int)
}

func main() {
	try([2]func(){})
	try([]func(){})
}
`,
		"interface conversion: interface {} is [2]func(), not int\ninterface conversion: interface {} is []func(), not int\n",
	);
});

section("fmt %T spelling of anonymous types (all targets)");

test("%T of an anonymous struct spells one field per name", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonStructFields",
		"struct { X int; Y int }\nstruct { X int; Y int }\n[]struct { X int; Y int }\nmain.Box[struct { X int; Y int }]\n",
	);
});

test("%T of an anonymous struct keeps field tags", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonStructTags",
		'main.Box[struct { X int "json:\\"x\\"" }]\n',
	);
});

test("%T quotes a field tag like strconv.Quote", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonStructQuotedTags",
		'struct { X int "a\\vb\\x01\\u00a0😀" }\nmain.Box[struct { X int "\\a\\x7f\\\\é" }]\nstruct { X int "a\\vb\\x01" }{X:0}\n',
	);
});

test("%T tells anonymous structs that differ only in tags apart", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonStructDiffTags",
		'struct { X int "a" }\nstruct { X int "b" }\n[]struct { X int "c" } *struct { X int "d" } &{4}\n',
	);
});

test("%T tells apart anonymous structs whose tag spells another field list", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonStructTagSpelling",
		'struct { X int "a:0;Y:int:" }\nstruct { X int "a"; Y int }\nstruct { X struct { A int "p:0}:1;Q:int" } }\nstruct { X struct { A int "p"; Q int } }\n',
	);
});

test("anonymous structs whose tags differ only in a trailing $ stay distinct types", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonStructTrailingDollar",
		'struct { X int "ptr" } struct { X int "ptr$" } false\nmain.Box[struct { X int "sl$" }] false\n',
	);
});

test("%T of slices and maps of an anonymous interface spells the method set", async () => {
	await runFmtTypeAllTargetsSuite(
		"CaseTAnonIfaceSliceMap",
		"[]interface { M() int }\nmap[string]interface { M() int }\n",
	);
});
section("fmt: interfaces whose methods are Object.prototype members");

test("an interface with a toString method is described by its type, not method-only", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type I interface{ toString() string }
type E struct{ N int }

func (e E) toString() string { return "" }

func main() {
	var i I = E{}
	fmt.Println(i)
}
`,
		"{0}\n",
	);
});

test("an interface with a valueOf method is described by its type, not method-only", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type I interface{ valueOf() string }
type E struct{ N int }

func (e E) valueOf() string { return "" }

func main() {
	var i I = E{}
	fmt.Println(i)
}
`,
		"{0}\n",
	);
});

test("an interface with a constructor method is described by its type, not method-only", async () => {
	await assertJsTargetsOutput(
		`package main

import "fmt"

type I interface{ constructor() string }
type E struct{ N int }

func (e E) constructor() string { return "" }

func main() {
	var i I = E{}
	fmt.Println(i)
}
`,
		"{0}\n",
	);
});

section("fmt formatter registration for dynamic values");

test("a float boxed into an interface prints as a float on both targets", () => {
	assertEqual(
		parity(`return fmt.Sprint(get())`, `func get() any { return 1.5 }`),
		"1.5",
	);
});

test("a float type parameter boxed into any away from a fmt call prints as a float on both targets", () => {
	// The value is boxed by its type argument and reaches fmt with its dynamic
	// kind at run time, so the kind set must register it even though no
	// description of it is built at the fmt call.
	assertEqual(
		parity(
			`return f(1.5)`,
			`func f[T any](x T) string {
	var v any = x
	return fmt.Sprint(v)
}`,
		),
		"1.5",
	);
});

test("a float type parameter passed to a func taking any prints as a float on both targets", () => {
	assertEqual(
		parity(
			`return f(1.5)`,
			`func g(v any) string { return fmt.Sprint(v) }
func f[T any](x T) string { return g(x) }`,
		),
		"1.5",
	);
});

test("a float type parameter returned as any prints as a float on both targets", () => {
	assertEqual(
		parity(`return fmt.Sprint(h(1.5))`, `func h[T any](x T) any { return x }`),
		"1.5",
	);
});

test("a float type parameter stored in a map[string]any prints as a float on both targets", () => {
	assertEqual(
		parity(
			`return f(1.5)`,
			`func f[T any](x T) string {
	m := map[string]any{}
	m["k"] = x
	return fmt.Sprint(m["k"])
}`,
		),
		"1.5",
	);
});

test("a float type parameter appended to a []any prints as a float on both targets", () => {
	assertEqual(
		parity(
			`return f(1.5)`,
			`func f[T any](x T) string {
	s := []any{}
	s = append(s, x)
	return fmt.Sprint(s[0])
}`,
		),
		"1.5",
	);
});

test("a complex type parameter boxed into any prints as a complex on both targets", () => {
	assertEqual(
		parity(
			`return f(1 + 2i)`,
			`func f[T any](x T) string {
	var v any = x
	return fmt.Sprint(v)
}`,
		),
		"(1+2i)",
	);
});

test("an int type parameter boxed into any prints as an int on both targets", () => {
	// fmt registers the int formatter itself: the kind set only leaves float
	// and complex to the compiler, so this control needs no registration.
	assertEqual(
		parity(
			`return f(5)`,
			`func f[T any](x T) string {
	var v any = x
	return fmt.Sprint(v)
}`,
		),
		"5",
	);
});

// Compiles a two-package program for `target`: package p carries the fmt call
// and package main boxes the value into an interface away from it.  The kind
// set is program-wide, so the boxed kind registers even though p sees no box.
function crossPackageBox(target, mainBody) {
	const tag = `//gofront:target ${target}\n`;
	return compileHybridProject({
		"p/p.go": `${tag}package p

import "fmt"

func Show(v any) { fmt.Println(v) }
`,
		"main.go": `${tag}package main

import "./p"

${mainBody}
`,
	});
}

test("a float boxed into an interface away from the fmt call prints as a float on both targets", async () => {
	// The registry is process-wide at run time, so a basic kind boxed into an
	// interface in a package that carries no fmt call site still registers when
	// the fmt call lives in another package.
	for (const target of ["js", "both", "wasm"]) {
		const { lines } = await crossPackageBox(
			target,
			`func main() { x := 1.5; p.Show(x) }`,
		);
		assertEqual(lines.join("\n"), "1.5");
	}
});

test("a float type parameter boxed into an interface away from the fmt call prints as a float on both targets", async () => {
	for (const target of ["js", "both", "wasm"]) {
		const { lines } = await crossPackageBox(
			target,
			`func f[T any](x T) { p.Show(x) }

func main() { f(1.5) }`,
		);
		assertEqual(lines.join("\n"), "1.5");
	}
});

test("a complex boxed into an interface away from the fmt call prints as a complex on both targets", async () => {
	for (const target of ["js", "both", "wasm"]) {
		const { lines } = await crossPackageBox(
			target,
			`func main() { x := 1 + 2i; p.Show(x) }`,
		);
		assertEqual(lines.join("\n"), "(1+2i)");
	}
});

test("a float decoded by json.Unmarshal into any prints as a float on both targets", () => {
	assertEqual(
		parity(
			`var v any
if err := json.Unmarshal([]byte("1.5"), &v); err != nil {
	return err.Error()
}
return fmt.Sprint(v)`,
			"",
			["encoding/json"],
		),
		"1.5",
	);
});

test("fmt used without an import formats through the stdlib fmt", () => {
	// `fmt` is an implicit package on JavaScript: a `fmt.X` reference with no
	// import spec still counts as a fmt site, so the float formatter registers.
	const { js, errors } = compile(`package main

func main() {
	fmt.Println(1.5)
}
`);
	assertEqual(errors.length, 0, errors.join("\n"));
	assertEqual(runJs(js), "1.5");
});

test("a package-level initialiser that formats a float prints it on both targets", async () => {
	// The generated file's top-level registration statements come after the
	// package's own code in the bundle, so the kind registrations ride on the
	// wrapper's ensure() as well: the initialiser's wrapper registers the
	// float formatter before it formats.
	await assertProgramOutput(
		`package main

import "fmt"

var s = fmt.Sprint(1.5)

func main() {
	fmt.Print(s)
}
`,
		"1.5",
	);
});

test("a package-level initialiser that formats a value boxed into another package's interface prints it on both targets", async () => {
	// The boxing package has no fmt call site, so its kind registration is a
	// top-level `var _ = fmt.RegisterFloat()` in its generated file. Package
	// init ordering runs generated registration vars ahead of the package's
	// user vars on both targets, so the formatter is installed before `box()`
	// calls into `p`.
	await assertOutput(
		`package main

import "./p"

func box() int {
	x := 1.5
	p.Show(x)
	return 0
}

var _ = box()

func main() {}
`,
		"1.5\n",
		{
			files: {
				"p/p.go": `package p

import "fmt"

func Show(v any) { fmt.Println(v) }
`,
			},
		},
	);
});

test("a package-level initialiser formatting complex, type-param, json-any or unwrapped fmt calls prints on all targets", async () => {
	// Generated registration vars run before their package's user vars on every
	// target, covering paths that do not pass through a wrapper's ensure():
	// cross-package boxing (complex, type parameter, json.Unmarshal into any),
	// spread calls (`fmt.Println(args...)`) and fmt function values.
	const cases = [
		[
			"cross-package complex in var init",
			(tag) => ({
				"p/p.go": `${tag}package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `${tag}package main
import "./p"
func box() int { x := 1 + 2i; p.Show(x); return 0 }
var _ = box()
func main() {}
`,
			}),
			"(1+2i)",
		],
		[
			"cross-package type parameter in var init",
			(tag) => ({
				"p/p.go": `${tag}package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `${tag}package main
import "./p"
func f[T any](x T) int { p.Show(x); return 0 }
var _ = f(1.5)
func main() {}
`,
			}),
			"1.5",
		],
		[
			"cross-package json.Unmarshal into any in var init",
			(tag) => ({
				"p/p.go": `${tag}package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `${tag}package main
import (
	"encoding/json"
	"./p"
)
func run() int {
	var v any
	_ = json.Unmarshal([]byte("1.5"), &v)
	p.Show(v)
	return 0
}
var _ = run()
func main() {}
`,
			}),
			"1.5",
		],
		[
			"unwrapped spread fmt call in var init",
			(tag) => ({
				"main.go": `${tag}package main
import "fmt"
func show(args ...any) int { fmt.Println(args...); return 0 }
var _ = show(1.5)
func main() {}
`,
			}),
			"1.5",
		],
		[
			"fmt function value in var init",
			(tag) => ({
				"main.go": `${tag}package main
import "fmt"
var pr = fmt.Println
func run() int { pr(1.5); return 0 }
var _ = run()
func main() {}
`,
			}),
			"1.5",
		],
	];
	for (const [label, makeFiles, want] of cases) {
		for (const target of ["js", "both", "wasm"]) {
			const { lines } = await compileHybridProject(
				makeFiles(`//gofront:target ${target}\n`),
			);
			assertEqual(lines.join("\n"), want, `${label} (${target})`);
		}
	}
});

test("hybrid JS<->WASM cross-boundary fmt registration prints floats in both directions", async () => {
	const cases = [
		[
			"JS boxes float -> WASM fmt.Println",
			{
				"p/p.go": `//gofront:target wasm
package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `//gofront:target js
package main
import "./p"
func main() { p.Show(1.5) }
`,
			},
			"1.5",
		],
		[
			"JS boxes type parameter -> WASM fmt.Println",
			{
				"p/p.go": `//gofront:target wasm
package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `//gofront:target js
package main
import "./p"
func f[T any](x T) { p.Show(x) }
func main() { f(1.5) }
`,
			},
			"1.5",
		],
		[
			"JS json.Unmarshal into any -> WASM fmt.Println",
			{
				"p/p.go": `//gofront:target wasm
package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `//gofront:target js
package main
import (
	"encoding/json"
	"./p"
)
func main() {
	var v any
	_ = json.Unmarshal([]byte("1.5"), &v)
	p.Show(v)
}
`,
			},
			"1.5",
		],
		[
			"WASM boxes float -> JS sibling fmt.Println",
			{
				"p/p.go": `//gofront:target wasm
package p
func Get() any { return 1.5 }
`,
				"q/q.go": `//gofront:target js
package q
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `//gofront:target js
package main
import (
	"./p"
	"./q"
)
func main() { q.Show(p.Get()) }
`,
			},
			"1.5",
		],
		[
			"WASM json.Unmarshal into any -> JS fmt.Println",
			{
				"p/p.go": `//gofront:target wasm
package p
import "encoding/json"
func Get() any {
	var v any
	_ = json.Unmarshal([]byte("1.5"), &v)
	return v
}
`,
				"main.go": `//gofront:target js
package main
import (
	"fmt"
	"./p"
)
func main() { fmt.Println(p.Get()) }
`,
			},
			"1.5",
		],
		[
			"WASM boxes float -> JS package-level var init fmt.Sprint",
			{
				"p/p.go": `//gofront:target wasm
package p
func Get() any { return 1.5 }
`,
				"main.go": `//gofront:target js
package main
import (
	"fmt"
	"./p"
)
var s = fmt.Sprint(p.Get())
func main() { fmt.Println(s) }
`,
			},
			"1.5",
		],
		[
			"JS helper boxes float -> WASM fmt.Println",
			{
				"h/h.go": `//gofront:target js
package h
func Get() any { return 1.5 }
`,
				"p/p.go": `//gofront:target wasm
package p
import "fmt"
func Show(v any) { fmt.Println(v) }
`,
				"main.go": `//gofront:target js
package main
import (
	"./h"
	"./p"
)
func main() { p.Show(h.Get()) }
`,
			},
			"1.5",
		],
	];
	for (const [label, files, want] of cases) {
		const { lines } = await compileHybridProject(files);
		assertEqual(lines.join("\n"), want, label);
	}
});

test("package-level declarations named fmt, fmtrt or io do not collide with gofront_gen.go imports", async () => {
	const cases = [
		[
			"var fmt + boxed float",
			(tag) =>
				`${tag}package main
var fmt = 1
func main() {
	var x any = 1.5
	println(fmt, x != nil)
}
`,
			"1 true",
		],
		[
			"func fmt + boxed float",
			(tag) =>
				`${tag}package main
func fmt() int { return 7 }
func main() {
	var x any = 1.5
	println(fmt(), x != nil)
}
`,
			"7 true",
		],
		[
			"type fmt + boxed float",
			(tag) =>
				`${tag}package main
type fmt struct{ X int }
func main() {
	var x any = 1.5
	v := fmt{X: 3}
	println(v.X, x != nil)
}
`,
			"3 true",
		],
		[
			"const fmt + boxed complex",
			(tag) =>
				`${tag}package main
const fmt = 9
func main() {
	var x any = 1 + 2i
	println(fmt, x != nil)
}
`,
			"9 true",
		],
		[
			"var fmt + boxed type parameter",
			(tag) =>
				`${tag}package main
var fmt = 2
func box[T any](v T) any { return v }
func main() {
	println(fmt, box(1.5) != nil)
}
`,
			"2 true",
		],
		[
			"var fmt + json.Unmarshal into any",
			(tag) =>
				`${tag}package main
import "encoding/json"
var fmt = 4
func main() {
	var v any
	_ = json.Unmarshal([]byte("1.5"), &v)
	println(fmt, v != nil)
}
`,
			"4 true",
		],
		[
			"aliased fmt import + var fmt",
			(tag) =>
				`${tag}package main
import f "fmt"
var fmt = 5
func main() {
	f.Println(fmt, 1.5)
}
`,
			"5 1.5",
		],
		[
			"var fmt + var _gf_fmt + boxed float",
			(tag) =>
				`${tag}package main
var fmt = 1
var _gf_fmt = 2
func main() {
	var x any = 1.5
	println(fmt, _gf_fmt, x != nil)
}
`,
			"1 2 true",
		],
		[
			"var fmtrt + fmt.Println",
			(tag) =>
				`${tag}package main
import "fmt"
var fmtrt = 6
func main() {
	fmt.Println(fmtrt, 1.5)
}
`,
			"6 1.5",
		],
		[
			"var io + fmt.Fprintln",
			(tag) =>
				`${tag}package main
import (
	"bytes"
	"fmt"
)
var io = 8
func main() {
	var buf bytes.Buffer
	fmt.Fprint(&buf, io, " ", 1.5)
	fmt.Println(buf.String())
}
`,
			"8 1.5",
		],
	];
	for (const [label, makeSrc, want] of cases) {
		for (const target of ["js", "both", "wasm"]) {
			const { lines } = await compileHybridProject({
				"main.go": makeSrc(`//gofront:target ${target}\n`),
			});
			assertEqual(lines.join("\n"), want, `${label} (${target})`);
		}
	}
});
