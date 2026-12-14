// GoFront test suite — encoding/json JS-interop, generics, collisions, F120

import { fileURLToPath } from "node:url";
import { compileDir } from "../../../src/compiler.js";
import {
	assert,
	assertAllTargetsOutput,
	assertContains,
	assertEqual,
	assertErrorContains,
	assertJsTargetsOutput,
	assertOutput,
	compile,
	compileHybridProject,
	lazyAllTargetsSuite,
	lazyOutputSuite,
	lazyProgramSuite,
	runJs,
	runProgram,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

const runJsonAdvProgramCases = lazyProgramSuite(`package main

import (
	"encoding/json"
	"math"
)

type Int64S struct{ N int64 }

func CaseInt64Max() {
	b, _ := json.Marshal(Int64S{N: math.MaxInt64})
	println(string(b))
	var out Int64S
	_ = json.Unmarshal(b, &out)
	println(out.N == math.MaxInt64)
}

func sameF1() {
	type Config struct{ A int \`json:"a"\` }
	b, _ := json.Marshal(Config{1})
	println(string(b))
}

func sameF2() {
	type Config struct{ B string }
	b, _ := json.Marshal(Config{"x"})
	println(string(b))
}

func CaseSameNamedLocals() {
	sameF1()
	sameF2()
}

func main() {}
`);

section("encoding/json — JS-interop struct fields");

const GPU_DTS =
	"declare interface GPUBuffer { label: string; destroy(): void; }\n";

// Compiles `main.go` next to a `go.d.ts` declaring GPUBuffer; returns the run
// output, or the compile error message.
function runWithGpu(body, globals = {}) {
	return withTempDir(
		{
			"go.d.ts": `${GPU_DTS}declare function makeBuf(): GPUBuffer;\n`,
			"main.go": `package main
import "encoding/json"
import "js:go.d.ts"
${body}`,
		},
		(dir) => {
			try {
				return { out: runJs(compileDir(dir).js, globals), error: "" };
			} catch (e) {
				return { out: "", error: e.message };
			}
		},
	);
}

test("dynamic json.Marshal site with an interop-field struct compiles", () => {
	const { out, error } = runWithGpu(`
type Holder struct {
	Name string
	Buf  GPUBuffer
}
type Plain struct{ A int }
func main() {
	var v any = Plain{7}
	b, err := json.Marshal(v)
	console.log(string(b), err == nil)
	_ = Holder{}
}`);
	assertEqual(error, "");
	assertEqual(out, '{"A":7} true');
});

test("typed json.Marshal writes a nil interop field as null", () => {
	const { out, error } = runWithGpu(`
type Holder struct {
	Name string
	Buf  GPUBuffer
}
func main() {
	b, err := json.Marshal(Holder{Name: "x"})
	console.log(string(b), err == nil)
}`);
	assertEqual(error, "");
	assertEqual(out, '{"Name":"x","Buf":null} true');
});

test("typed json.Marshal rejects a non-nil interop field by name", () => {
	const { out, error } = runWithGpu(
		`
type Holder struct {
	Name string
	Buf  GPUBuffer
}
func main() {
	_, err := json.Marshal(Holder{Name: "x", Buf: makeBuf()})
	console.log(err.Error())
}`,
		{ makeBuf: () => ({ label: "b" }) },
	);
	assertEqual(error, "");
	assertEqual(out, "json: unsupported type: GPUBuffer");
});

test("interop pointer, slice and map fields compile and encode nil as null", () => {
	const { out, error } = runWithGpu(`
type Holder struct {
	P *GPUBuffer
	S []GPUBuffer
	M map[string]GPUBuffer
	N int \`json:"n,omitempty"\`
}
func main() {
	b, err := json.Marshal(Holder{})
	console.log(string(b), err == nil)
}`);
	assertEqual(error, "");
	assertEqual(out, '{"P":null,"S":null,"M":null} true');
});

test("json.Unmarshal into a struct with an interop field is a compile error", () => {
	const { error } = runWithGpu(`
type Holder struct {
	Name string
	Buf  GPUBuffer
}
func main() {
	var h Holder
	err := json.Unmarshal([]byte("{}"), &h)
	console.log(err == nil)
}`);
	assertContains(error, "cannot unmarshal into GPUBuffer");
});

test("json.Unmarshal into a map keyed by an interop type is a compile error", () => {
	const { error } = runWithGpu(`
type Holder struct {
	M map[GPUBuffer]int
}
func main() {
	var h Holder
	err := json.Unmarshal([]byte("{}"), &h)
	console.log(err == nil)
}`);
	assertContains(error, "cannot unmarshal into GPUBuffer");
});

test("json.Marshal of a map keyed by an interop type names the key type", () => {
	const { out, error } = runWithGpu(
		`
type Holder struct {
	M map[GPUBuffer]int
}
func main() {
	b, err := json.Marshal(Holder{})
	console.log(string(b), err == nil)
	_, err = json.Marshal(Holder{M: map[GPUBuffer]int{makeBuf(): 1}})
	console.log(err.Error())
}`,
		{ makeBuf: () => ({ label: "b" }) },
	);
	assertEqual(error, "");
	assertEqual(out, '{"M":null} true\njson: unsupported type: GPUBuffer');
});

// ── Entry point ───────────────────────────────────────────────
test("json.Marshal and Unmarshal with int64 Math.MaxInt64 (Task 1.3)", async () => {
	await runJsonAdvProgramCases(
		"CaseInt64Max",
		'{"N":9223372036854775807}\ntrue\n',
	);
});

section("encoding/json — decoding on the JS backend");

const runJsonAllTargetsCases = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	myjson "encoding/json"
	"fmt"
	"strings"
)

type DecR struct {
	F  float64
	B  bool
	Sl []int
}

func CaseDecodeAfterErr() {
	var r DecR
	err := json.Unmarshal([]byte(\`{"F":"x","B":true,"Sl":[1,"y"]}\`), &r)
	fmt.Println(err, r.B, r.Sl)
}

func CaseMapKeyRange() {
	var m map[int]string
	err := json.Unmarshal([]byte(\`{"x":"a"}\`), &m)
	fmt.Println(err, len(m))
	var ok map[int]string
	fmt.Println(json.Unmarshal([]byte(\`{"7":"a"}\`), &ok), ok)
}

type ExistingH struct{ M map[string]int }

func CaseExistingMap() {
	m := map[string]int{"keep": 1}
	fmt.Println(json.Unmarshal([]byte(\`{"a":1}\`), &m), m)
	h := ExistingH{M: map[string]int{"keep": 2}}
	fmt.Println(json.Unmarshal([]byte(\`{"M":{"b":3}}\`), &h), h.M)
}

func CaseRawTrim() {
	var rm json.RawMessage
	fmt.Println(json.Unmarshal([]byte(" 1 "), &rm))
	fmt.Printf("%q\\n", string(rm))
}

type MT string

func (t MT) MarshalText() ([]byte, error) { return []byte("t-" + string(t)), nil }

type MP struct{ N int }

func (p *MP) MarshalText() ([]byte, error) { return []byte(fmt.Sprint("p", p.N)), nil }

type MRec struct {
	A MT
	B []MT
	C MP
	D *MP
}

func CaseMarshalText() {
	var v any = MT("x")
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
	b, err = json.Marshal(MT("y"))
	fmt.Println(string(b), err)
	b, err = json.Marshal(MRec{"a", []MT{"b", "c"}, MP{1}, &MP{2}})
	fmt.Println(string(b), err)
	b, err = json.Marshal(&MRec{"a", nil, MP{1}, nil})
	fmt.Println(string(b), err)
	b, err = json.Marshal(map[string]MT{"k": "v"})
	fmt.Println(string(b), err)
}

func CaseFuncArrayAny() {
	var a [2]func()
	var v any = a
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
	var s []func()
	var w any = s
	b, err = json.Marshal(w)
	fmt.Println(string(b), err)
}

type AnonT struct {
	Nest struct{ X int }
}

type AnonOuter struct {
	In   struct{ A, B int }
	List []struct{ N string }
	M    map[string]struct{ V float64 }
}

func CaseAnonStructs() {
	var t AnonT
	fmt.Println(json.Unmarshal([]byte(\`{"Nest":{"X":"s"}}\`), &t))
	b, _ := json.Marshal(struct {
		A int \`json:"a"\`
	}{1})
	fmt.Println(string(b))
	var t2 struct{ Nest struct{ X int } }
	fmt.Println(json.Unmarshal([]byte(\`{"Nest":{"X":3}}\`), &t2), t2)
	var t3 struct{ Nest struct{ X int } }
	fmt.Println(json.Unmarshal([]byte(\`{"Nest":{"X":"q"}}\`), &t3), t3)
	var v any = struct {
		A int \`json:"a"\`
		B []struct{ Z bool }
	}{2, []struct{ Z bool }{{true}}}
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
	x1, _ := json.Marshal(struct{ A *int }{})
	x2, _ := json.Marshal(struct{ S int }{1})
	fmt.Println(string(x1), string(x2))
	var o AnonOuter
	err = json.Unmarshal([]byte(\`{"In":{"A":1,"B":2},"List":[{"N":"a"},{"N":"b"}],"M":{"k":{"V":1.5}}}\`), &o)
	fmt.Println(err, o)
	b, _ = json.Marshal(o)
	fmt.Println(string(b))
	var s []struct{ K int }
	fmt.Println(json.Unmarshal([]byte(\`[{"K":1},{"K":"x"}]\`), &s), s)
}

func ptrG(q *struct{ X int }) { q.X = 5 }

func ptrF(p *struct{ Nest struct{ X int } }) { ptrG(&p.Nest) }

func CasePtrAnonField() {
	var t struct{ Nest struct{ X int } }
	ptrF(&t)
	fmt.Println(t)
}

type Item struct{ A int }

func viaParam(b []byte, v any) error { return json.Unmarshal(b, v) }
func errStr(err error) string {
	if err == nil {
		return "<nil>"
	}
	return err.Error()
}

func CaseErrorMessages() {
	var n json.Number
	println(errStr(json.Unmarshal([]byte(\`"x"\`), &n)))
	var rs struct{ N json.Number }
	println(errStr(json.Unmarshal([]byte(\`{"N":"x"}\`), &rs)))
	println(errStr(json.Unmarshal([]byte(\`1\`), any(5))))
	println(errStr(json.Unmarshal([]byte(\`1\`), any("s"))))
	println(errStr(json.Unmarshal([]byte(\`1\`), any(2.5))))
	var ip *Item
	println(errStr(json.Unmarshal([]byte(\`{}\`), any(ip))))
	println(errStr(json.Unmarshal([]byte(\`{}\`), ip)))
	println(errStr(viaParam([]byte(\`{}\`), ip)))
	println(errStr(viaParam([]byte(\`1\`), 7)))
	println(errStr(viaParam([]byte(\`1\`), "s")))
	println(errStr(viaParam([]byte(\`1\`), []int{1})))
	println(errStr(viaParam([]byte(\`1\`), nil)))
	println(errStr(json.NewDecoder(strings.NewReader(\`1\`)).Decode(any(5))))
	println(errStr(json.NewDecoder(strings.NewReader(\`{}\`)).Decode(any(ip))))
}

type GenBox[T any] struct {
	V T
	L []T
}

func GenDec[P any](p P) error {
	return json.NewDecoder(strings.NewReader("1")).Decode(p)
}

func GenEnc[T any](v T) string {
	b, err := json.Marshal(v)
	return fmt.Sprint(string(b), err)
}

func GenLoad[T any](s string) (T, error) {
	var v T
	err := json.Unmarshal([]byte(s), &v)
	return v, err
}

func CaseGenericEncodeDecode() {
	b, err := json.Marshal(GenBox[int]{2, []int{1}})
	fmt.Println(string(b), err)
	var x int
	fmt.Println(GenDec(&x), x)
	fmt.Println(GenEnc(3), GenEnc("s"), GenEnc([]bool{true}))
	n, e1 := GenLoad[int]("5")
	bx, e2 := GenLoad[GenBox[string]](\`{"V":"x","L":["a","b"]}\`)
	fmt.Println(n, e1, bx, e2)
}

type PtrIn struct{ N int }

type S struct {
	P  **int
	Q  ***string
	R  **PtrIn
	Z  **int
	Pp *int
}

func CasePtrToPtrFields() {
	var s S
	err := json.Unmarshal([]byte(\`{"P":1,"Q":"x","R":{"N":4},"Z":null,"Pp":3}\`), &s)
	fmt.Println(err, **s.P, ***s.Q, (**s.R).N, s.Z == nil, *s.Pp)
	var t S
	err = json.Unmarshal([]byte(\`{"P":"bad"}\`), &t)
	fmt.Println(err)
	b, err := json.Marshal(s)
	fmt.Println(string(b), err)
}

type RawW struct {
	R json.RawMessage
}

func CaseRawMessageMethods() {
	b, err := json.RawMessage("true").MarshalJSON()
	fmt.Println(string(b), err)
	b, err = json.RawMessage(nil).MarshalJSON()
	fmt.Println(string(b), err)
	var rm json.RawMessage
	src := []byte("[1,2]")
	err = (&rm).UnmarshalJSON(src)
	src[1] = '9'
	fmt.Println(string(rm), err)
	err = (*json.RawMessage)(nil).UnmarshalJSON(src)
	fmt.Println(err)
	var w RawW
	err = json.Unmarshal([]byte(\`{"R":{"a": 1}}\`), &w)
	fmt.Println(string(w.R), err)
	out, err := json.Marshal(w)
	fmt.Println(string(out), err)
}

func CaseImportAlias() {
	b, err := myjson.Marshal(map[string]int{"a": 1})
	fmt.Println(string(b), err)
	var m map[string]int
	err = myjson.Unmarshal(b, &m)
	fmt.Println(m["a"], err)
	fmt.Println(myjson.Valid(b), myjson.Valid([]byte("{")))
	r := myjson.RawMessage("1")
	fmt.Println(string(r))
}

type ShadowJsonS struct{}

func (ShadowJsonS) Marshal() int { return 7 }

func CaseLocalVarJson() {
	println(json.Valid(nil))
	var json ShadowJsonS
	println(json.Marshal())
}

func CaseJsonValidValue() {
	f := json.Valid
	println(f([]byte("1")), f([]byte("{")))
}

type FwdT struct{ A int }

func fwdMakePair() (FwdT, int) { return FwdT{1}, 1 }
func fwdGetPair() (any, int)  { return fwdMakePair() }

func CaseFwdReturnAny() {
	v, _ := fwdGetPair()
	b, err := json.Marshal(v)
	println(string(b), errStr(err))
}

func fwdShow2(v any, _ int) {
	b, err := json.Marshal(v)
	println(string(b), errStr(err))
}

func CaseFwdParamAny() {
	fwdShow2(fwdMakePair())
}

func fwdMakePairVar() (FwdT, int) {
	var t FwdT
	t.A = 1
	return t, 1
}

func fwdGetPairVar() (any, int) { return fwdMakePairVar() }

func CaseFwdVarAny() {
	v, _ := fwdGetPairVar()
	b, err := json.Marshal(v)
	println(string(b), errStr(err))
	fwdShow2(fwdMakePairVar())
}

type Box[T any] struct{ V T }

func CaseAnonErrName() {
	var v struct{ X, Y int }
	println(json.Unmarshal([]byte(\`"s"\`), &v).Error())
	var b Box[struct{ X, Y int }]
	println(json.Unmarshal([]byte(\`"s"\`), &b).Error())
}

func CaseAnonTagQuote() {
	var v struct{ X int "a\\vb\\x01" }
	println(json.Unmarshal([]byte(\`"s"\`), &v).Error())
	var b Box[struct{ X int "a\\tb\\x02" }]
	println(json.Unmarshal([]byte(\`"s"\`), &b).Error())
}

func CaseAnonTagDisambig() {
	var a struct{ X int "a:0;Y:int:" }
	var b struct{ X int "a"; Y int }
	fmt.Println(json.Unmarshal([]byte(\`"s"\`), &a))
	fmt.Println(json.Unmarshal([]byte(\`"s"\`), &b))
	fmt.Println(json.Unmarshal([]byte(\`{"X":1,"Y":2}\`), &b), b.X, b.Y)
	ja, _ := json.Marshal(a)
	jb, _ := json.Marshal(b)
	fmt.Println(string(ja), string(jb))
}

func main() {}
`);

test("Unmarshal keeps decoding after a type error and reports the first (js)", async () => {
	await runJsonAllTargetsCases(
		"CaseDecodeAfterErr",
		`json: cannot unmarshal string into Go struct field DecR.F of type float64 true [1 0]
`,
	);
});

test("Unmarshal rejects map keys that do not fit the key type (js)", async () => {
	await runJsonAllTargetsCases(
		"CaseMapKeyRange",
		`json: cannot unmarshal number x into Go value of type int 0
<nil> map[7:a]
`,
	);
});

test("Unmarshal into an existing map adds to it (js)", async () => {
	await runJsonAllTargetsCases(
		"CaseExistingMap",
		`<nil> map[a:1 keep:1]
<nil> map[b:3 keep:2]
`,
	);
});

test("Unmarshal into RawMessage trims surrounding whitespace (js)", async () => {
	await runJsonAllTargetsCases(
		"CaseRawTrim",
		`<nil>
"1"
`,
	);
});

section("encoding/json — values in interfaces (js)");

test("values in an interface encode from their static type (js)", async () => {
	await assertJsTargetsOutput(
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
	show([3]byte{1, 2, 3})
	n := 5
	show(&n)
	show(float32(0.1))
	show(json.Number("12"))
	rm := json.RawMessage("[1]")
	show(&rm)
	show([][2]byte{{1, 2}})
	show(map[string]*int{"a": &n})
	show(map[string]any{"k": [2]byte{3, 4}, "f": float32(0.3), "n": json.Number("7")})
	show([]any{&n, float32(2.5), [1]byte{9}})
}
`,
		`[1,2,3] <nil>
5 <nil>
0.1 <nil>
12 <nil>
[1] <nil>
[[1,2]] <nil>
{"a":5} <nil>
{"f":0.3,"k":[3,4],"n":7} <nil>
[5,2.5,[9]] <nil>
`,
	);
});

test("MarshalText encodes values, fields and elements (every target)", async () => {
	await runJsonAllTargetsCases(
		"CaseMarshalText",
		`"t-x" <nil>
"t-y" <nil>
{"A":"t-a","B":["t-b","t-c"],"C":{"N":1},"D":"p2"} <nil>
{"A":"t-a","B":null,"C":"p1","D":null} <nil>
{"k":"t-v"} <nil>
`,
	);
});

test("func, chan, complex and unsupported map keys report an unsupported type (js)", async () => {
	await assertJsTargetsOutput(
		`package main

import (
	"encoding/json"
	"fmt"
)

type Holder struct {
	Name string
	F    func()
}

func show(v any) {
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
}

func main() {
	show(func() {})
	fs := []func(){nil}
	show(fs)
	empty := []func(){}
	show(empty)
	var nilFns []func()
	show(nilFns)
	show(map[bool]int{true: 1})
	fm := map[string]func(){"a": nil}
	show(fm)
	show(Holder{Name: "h"})
	show(&Holder{Name: "h"})
	show(struct{ M map[bool]int }{})
	show(func(a int, b ...string) (int, error) { return 0, nil })
	b, err := json.Marshal(func() {})
	fmt.Println(string(b), err)
	var c complex128 = complex(1, 2)
	b, err = json.Marshal(c)
	fmt.Println(string(b), err)
	show(c)
	b, err = json.MarshalIndent(map[int8]bool{3: true}, "", " ")
	fmt.Println(string(b), err)
}
`,
		` json: unsupported type: func()
 json: unsupported type: func()
[] <nil>
null <nil>
 json: unsupported type: map[bool]int
 json: unsupported type: func()
 json: unsupported type: func()
 json: unsupported type: func()
 json: unsupported type: map[bool]int
 json: unsupported type: func(int, ...string) (int, error)
 json: unsupported type: func()
 json: unsupported type: complex128
 json: unsupported type: complex128
{
 "3": true
} <nil>
`,
	);
});

test("a func array in an interface reports an unsupported type", async () => {
	await runJsonAllTargetsCases(
		"CaseFuncArrayAny",
		" json: unsupported type: func()\nnull <nil>\n",
	);
});

section("encoding/json — anonymous struct types");

test("anonymous struct types encode, decode and report errors like Go", async () => {
	await runJsonAllTargetsCases(
		"CaseAnonStructs",
		`json: cannot unmarshal string into Go struct field .Nest.X of type int
{"a":1}
<nil> {{3}}
json: cannot unmarshal string into Go struct field .Nest.X of type int {{0}}
{"a":2,"B":[{"Z":true}]} <nil>
{"A":null} {"S":1}
<nil> {{1 2} [{a} {b}] map[k:{1.5}]}
{"In":{"A":1,"B":2},"List":[{"N":"a"},{"N":"b"}],"M":{"k":{"V":1.5}}}
json: cannot unmarshal string into Go struct field .K of type int [{1} {0}]
`,
	);
});

test("a field of a pointer to an anonymous struct keeps its type", async () => {
	await runJsonAllTargetsCases("CasePtrAnonField", "{{5}}\n");
});

section("encoding/json — error messages");

test("invalid Number literal and Unmarshal argument errors match Go on every target", async () => {
	await runJsonAllTargetsCases(
		"CaseErrorMessages",
		`json: invalid number literal, trying to unmarshal "\\"x\\"" into Number
json: invalid number literal, trying to unmarshal "\\"x\\"" into Number
json: Unmarshal(non-pointer int)
json: Unmarshal(non-pointer string)
json: Unmarshal(non-pointer float64)
json: Unmarshal(nil *main.Item)
json: Unmarshal(nil *main.Item)
json: Unmarshal(nil *main.Item)
json: Unmarshal(non-pointer int)
json: Unmarshal(non-pointer string)
json: Unmarshal(non-pointer []int)
json: Unmarshal(nil)
json: Unmarshal(non-pointer int)
json: Unmarshal(nil *main.Item)
`,
	);
});

section("encoding/json — generics and nested pointers");

test("generic struct instances and generic decode targets encode and decode on every target", async () => {
	await runJsonAllTargetsCases(
		"CaseGenericEncodeDecode",
		`{"V":2,"L":[1]} <nil>
<nil> 1
3<nil> "s"<nil> [true]<nil>
5 <nil> {x [a b]} <nil>
`,
	);
});

test("pointer-to-pointer struct fields decode on every target", async () => {
	await runJsonAllTargetsCases(
		"CasePtrToPtrFields",
		`<nil> 1 x 4 true 3
json: cannot unmarshal string into Go struct field S.P of type int
{"P":1,"Q":"x","R":{"N":4},"Z":null,"Pp":3} <nil>
`,
	);
});

section("encoding/json — RawMessage methods and import alias");

test("json.RawMessage MarshalJSON / UnmarshalJSON", async () => {
	await runJsonAllTargetsCases(
		"CaseRawMessageMethods",
		`true <nil>
null <nil>
[1,2] <nil>
json.RawMessage: UnmarshalJSON on nil pointer
{"a": 1} <nil>
{"R":{"a":1}} <nil>
`,
	);
});

test("json import alias", async () => {
	await runJsonAllTargetsCases(
		"CaseImportAlias",
		`{"a":1} <nil>
1 <nil>
true false
1
`,
	);
});

section("encoding/json — call-site matching");

test("a local variable named json is not a json call", async () => {
	await runJsonAllTargetsCases("CaseLocalVarJson", "false\n7\n");
});

test("json.Valid works as a value", async () => {
	await runJsonAllTargetsCases("CaseJsonValidValue", "true false\n");
});

test("json.Marshal and json.Unmarshal cannot be used as values", () => {
	for (const [fn, expr] of [
		["Marshal", "json.Marshal"],
		["MarshalIndent", "json.MarshalIndent"],
		["Unmarshal", "json.Unmarshal"],
	]) {
		const { errors } = compile(`package main
import "encoding/json"
func main() {
	f := ${expr}
	_ = f
}`);
		assertErrorContains(errors, `json.${fn} cannot be used as a value`);
	}
});

section("encoding/json — types named through another file's import alias");

// `a.go` names time.Time as `t.Time`; `b.go` marshals it without importing time.
async function marshalAcrossFiles(target, dyn, extraFiles = {}) {
	const res = await compileHybridProject({
		"lib/a.go": `//gofront:target ${target}
package lib

import t "time"

func Make() t.Time { return t.Date(2020, 1, 2, 3, 4, 5, 0, t.UTC) }

type W struct{ D t.Time }

func MakeW() W { return W{D: Make()} }
`,
		...extraFiles,
		"lib/b.go": `package lib

import "encoding/json"

func Run() string {
	b, _ := json.Marshal(${dyn ? "any(Make())" : "Make()"})
	c, _ := json.Marshal(${dyn ? "any(MakeW())" : "MakeW()"})
	return string(b) + " " + string(c)
}
`,
		"main.go": `package main

import "./lib"

func main() { println(lib.Run()) }
`,
	});
	return res.lines.join("\n");
}

const TIME_JSON = '"2020-01-02T03:04:05Z" {"D":"2020-01-02T03:04:05Z"}';

for (const target of ["both", "wasm"]) {
	for (const dyn of [false, true]) {
		const kind = dyn ? "dynamic" : "static";
		test(`json.Marshal of an aliased time.Time in another file (${kind}, ${target})`, async () => {
			assertEqual(await marshalAcrossFiles(target, dyn), TIME_JSON);
		});
		test(`json.Marshal of time.Time beside a package-level 'time' (${kind}, ${target})`, async () => {
			assertEqual(
				await marshalAcrossFiles(target, dyn, {
					"lib/c.go": "package lib\n\nvar time = 5\n",
				}),
				TIME_JSON,
			);
		});
	}
}

section("encoding/json — dynamic values and typed nils");

async function runProject(files) {
	return (await compileHybridProject(files)).lines.join("\n");
}

for (const target of ["js", "both", "wasm"]) {
	test(`json.Marshal of a nil unsupported map in any reports its type (${target})`, async () => {
		assertEqual(
			await runProject({
				"main.go": `//gofront:target ${target}
package main

import (
	"encoding/json"
	"fmt"
)

func main() {
	var m map[float64]int
	var v any = m
	_, err := json.Marshal(v)
	fmt.Println(err)
	var ok map[string]int
	v = ok
	b, err := json.Marshal(v)
	fmt.Println(string(b), err)
}
`,
			}),
			"json: unsupported type: map[float64]int\nnull <nil>",
		);
	});

	test(`json.Unmarshal into a typed nil pointer names the declaring package (${target})`, async () => {
		assertEqual(
			await runProject({
				"main.go": `//gofront:target ${target}
package main

import (
	"encoding/json"
	"fmt"
	"./sub"
)

func main() {
	var v any = sub.NewNil()
	fmt.Println(json.Unmarshal([]byte("{}"), v))
	fmt.Printf("%T\\n", v)
}
`,
				"sub/s.go": `//gofront:target ${target}
package sub

type OtherItem struct{ A int }

func NewNil() *OtherItem { return nil }
`,
			}),
			"json: Unmarshal(nil *sub.OtherItem)\n*sub.OtherItem",
		);
	});

	test(`json.Marshal of a type from a package that does not import encoding/json (${target})`, async () => {
		assertEqual(
			await runProject({
				"main.go": `//gofront:target ${target}
package main

import (
	"fmt"
	"./pkg"
)

type TextVal struct{ S string }

func (t TextVal) MarshalJSON() ([]byte, error) { return []byte("\\"text-" + t.S + "\\""), nil }

type Plain struct {
	A int    \`json:"a"\`
	B string \`json:"b"\`
}

func main() {
	fmt.Println(pkg.Encode(any(TextVal{"hello"})))
	fmt.Println(pkg.Encode(Plain{1, "x"}))
	fmt.Println(pkg.Encode(&Plain{2, "y"}))
}
`,
				"pkg/p.go": `//gofront:target ${target}
package pkg

import "encoding/json"

func Encode(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return err.Error()
	}
	return string(b)
}
`,
			}),
			'"text-hello"\n{"a":1,"b":"x"}\n{"a":2,"b":"y"}',
		);
	});
}

section("encoding/json — reachability");

test("json use in a WASM package does not leak codecs into JS output", async () => {
	const { js } = await compileHybridProject({
		"main.go": `//gofront:target js
package main

import "./sim"

func main() { println(sim.Enc(1)) }
`,
		"sim/sim.go": `//gofront:target wasm
package sim

import "encoding/json"

func Enc(v int) string {
	b, _ := json.Marshal(v)
	return string(b)
}
`,
	});
	assert(!js.includes("RegisterEncoder"), "RegisterEncoder in JS output");
});

test("json.Valid alone keeps the codec runtime out of the output", () => {
	const { js, errors } = compile(`package main
import "encoding/json"
func main() {
	_ = json.Valid(nil)
}`);
	assertEqual(errors.length, 0);
	assert(!js.includes("UnmarshalTypeError"), "UnmarshalTypeError in output");
	assert(!js.includes("EncodeBytes"), "EncodeBytes in output");
});

test("same-named local types marshal with their own fields and tags", async () => {
	await runJsonAdvProgramCases("CaseSameNamedLocals", '{"a":1}\n{"B":"x"}\n');
});

section("encoding/json: values boxed through forwarded multi-value calls");

test("a struct returned through a forwarded call into any encodes", async () => {
	await runJsonAllTargetsCases("CaseFwdReturnAny", '{"A":1} <nil>\n');
});

test("a struct passed through a forwarded call into an any parameter encodes", async () => {
	await runJsonAllTargetsCases("CaseFwdParamAny", '{"A":1} <nil>\n');
});

test("a struct built only by a var reaches any through forwarded calls and encodes", async () => {
	await runJsonAllTargetsCases(
		"CaseFwdVarAny",
		'{"A":1} <nil>\n{"A":1} <nil>\n',
	);
});

section("encoding/json — error names of anonymous structs");

test("a JSON type error names an anonymous struct as Go does", async () => {
	await runJsonAllTargetsCases(
		"CaseAnonErrName",
		"json: cannot unmarshal string into Go value of type struct { X int; Y int }\njson: cannot unmarshal string into Go value of type main.Box[struct { X int; Y int }]\n",
	);
});

test("a JSON type error quotes a field tag like strconv.Quote", async () => {
	await runJsonAllTargetsCases(
		"CaseAnonTagQuote",
		'json: cannot unmarshal string into Go value of type struct { X int "a\\vb\\x01" }\njson: cannot unmarshal string into Go value of type main.Box[struct { X int "a\\tb\\x02" }]\n',
	);
});

test("JSON codecs tell apart anonymous structs whose tag spells another field list", async () => {
	await runJsonAllTargetsCases(
		"CaseAnonTagDisambig",
		'json: cannot unmarshal string into Go value of type struct { X int "a:0;Y:int:" }\njson: cannot unmarshal string into Go value of type struct { X int "a"; Y int }\n<nil> 1 2\n{"X":0} {"X":1,"Y":2}\n',
	);
});

section("encoding/json — types reached through a collision rename");

const BOX_FILES = {
	"a/a.go": `package a

type Box struct{ V int }
`,
	"b/b.go": `package b

type Box struct{ V int }
`,
};

for (const target of ["js", "both", "wasm"]) {
	test(`json.Marshal of a collision-renamed type held in an any (F89, ${target})`, async () => {
		const res = await compileHybridProject(
			{
				"main.go": `package main

import (
	"encoding/json"
	"fmt"
	"./a"
	"./b"
)

func main() {
	x, e1 := json.Marshal(any(a.Box{V: 3}))
	y, e2 := json.Marshal(any(b.Box{V: 4}))
	fmt.Println(string(x), e1)
	fmt.Println(string(y), e2)
	fmt.Printf("%T %v %T\\n", b.Box{V: 4}, any(b.Box{V: 4}), a.Box{})
}
`,
				...BOX_FILES,
			},
			{ target },
		);
		assertEqual(
			res.lines.join("|"),
			'{"V":3} <nil>|{"V":4} <nil>|b.Box {4} a.Box',
		);
	});

	test(`json.Marshal of a dependency's unexported type beside a dot import and a same-named local type (F59, ${target})`, async () => {
		const res = await compileHybridProject(
			{
				"main.go": `package main

import (
	"encoding/json"
	"fmt"
	. "./util"
)

type box struct{ M string }

func main() {
	b, err := json.Marshal(NewBox())
	fmt.Println(string(b), err)
	b, err = json.Marshal(box{"m"})
	fmt.Println(string(b), err)
}
`,
				"util/util.go": `package util

type box struct{ N int }

func NewBox() box { return box{1} }
`,
			},
			{ target },
		);
		assertEqual(res.lines.join("|"), '{"N":1} <nil>|{"M":"m"} <nil>');
	});
}

const runJsonEmbeddedCases = lazyAllTargetsSuite(`package main

import (
	"encoding/json"
	"fmt"
	"time"
)

type D = time.Duration

func CaseAnonByteRuneAlias() {
	b, err := json.Marshal(struct {
		byte
		X int
	}{1, 2})
	fmt.Println(string(b), err)
	var r struct {
		rune
		Y int
	}
	err = json.Unmarshal([]byte(\`{"Y":3}\`), &r)
	fmt.Println(r, err)
	var d struct {
		D
		Y int
	}
	err = json.Unmarshal([]byte(\`{"Y":4}\`), &d)
	fmt.Println(d.Y, err)
}

type N2 int
type S2 []int
type n3 int
type O3 struct{ N2 }
type O5 struct{ S2 }
type O6 struct {
	n3
	A int
}
type EmbB = int
type EmbNum int

func (n *EmbNum) MarshalJSON() ([]byte, error) { return []byte("7"), nil }

type O4 struct{ EmbNum }

func CaseEmbUntaggedNonStruct() {
	b, _ := json.Marshal(O3{5})
	fmt.Println(string(b))
	b, _ = json.Marshal(O5{S2{1}})
	fmt.Println(string(b))
	b, _ = json.Marshal(O6{1, 2})
	fmt.Println(string(b))
	b, _ = json.Marshal(O4{})
	fmt.Println(string(b))
	var a any = O3{6}
	b, _ = json.Marshal(a)
	fmt.Println(string(b))
	var o O3
	err := json.Unmarshal([]byte(\`{"N2":9}\`), &o)
	fmt.Println(err, o.N2)
	var o5 O5
	err = json.Unmarshal([]byte(\`{"S2":[3,4]}\`), &o5)
	fmt.Println(err, o5.S2)
	b, _ = json.Marshal(struct{ time.Duration }{1})
	fmt.Println(string(b))
	b, _ = json.Marshal(struct{ X struct{ EmbB } }{struct{ EmbB }{3}})
	fmt.Println(string(b))
}

type EmbStr string
type EmbBool bool
type EmbS struct {
	N2 \`json:",string"\`
}
type EmbT struct {
	N2 \`json:"n,string"\`
}
type EmbP struct {
	*N2 \`json:",string"\`
}
type EmbQ struct {
	EmbStr \`json:",string"\`
}
type EmbU struct {
	EmbBool \`json:",string,omitempty"\`
	N2      \`json:",omitempty,string"\`
}

func CaseEmbStringTag() {
	b, err := json.Marshal(EmbS{5})
	fmt.Println(string(b), err)
	var s EmbS
	err = json.Unmarshal([]byte(\`{"N2":"9"}\`), &s)
	fmt.Println(err, s.N2)
	b, err = json.Marshal(EmbT{5})
	fmt.Println(string(b), err)
	var t EmbT
	err = json.Unmarshal([]byte(\`{"n":"9"}\`), &t)
	fmt.Println(err, t.N2)
	n := N2(4)
	b, err = json.Marshal(EmbP{&n})
	fmt.Println(string(b), err)
	var p EmbP
	err = json.Unmarshal([]byte(\`{"N2":"6"}\`), &p)
	fmt.Println(err, *p.N2)
	b, err = json.Marshal(EmbQ{"x"})
	fmt.Println(string(b), err)
	var q EmbQ
	err = json.Unmarshal([]byte(\`{"EmbStr":"\\"y\\""}\`), &q)
	fmt.Println(err, q.EmbStr)
	var a any = EmbU{true, 3}
	b, err = json.Marshal(a)
	fmt.Println(string(b), err)
}

type VNum int

func (n VNum) MarshalJSON() ([]byte, error) { return []byte("8"), nil }

type Inner struct{ A int }

func (Inner) MarshalJSON() ([]byte, error) { return []byte("9"), nil }

type I2 struct{ B int }

func (I2) MarshalJSON() ([]byte, error) { return []byte("10"), nil }

type In struct{ A int }

func (i *In) UnmarshalJSON(b []byte) error { i.A = 3; return nil }

type M interface{ MarshalJSON() ([]byte, error) }

func CaseAnonPromotedCodec() {
	b, err := json.Marshal(struct{ VNum }{})
	fmt.Println(string(b), err)
	b, err = json.Marshal(any(&struct{ VNum }{}))
	fmt.Println(string(b), err)
	b, err = json.Marshal(struct{ X struct{ VNum } }{})
	fmt.Println(string(b), err)
	b, err = json.Marshal(struct{ Inner }{})
	fmt.Println(string(b), err)
	b, err = json.Marshal(struct {
		Inner
		I2
	}{})
	fmt.Println(string(b), err)
	b, err = json.Marshal(struct{ M }{Inner{}})
	fmt.Println(string(b), err)
	var o struct{ In }
	err = json.Unmarshal([]byte("5"), &o)
	fmt.Println(err, o.A)
	t := time.Date(2020, 1, 2, 3, 4, 5, 0, time.UTC)
	b, err = json.Marshal(any(struct{ time.Time }{t}))
	fmt.Println(string(b), err)
	var x struct{ time.Time }
	err = json.Unmarshal([]byte(\`"2021-01-02T03:04:05Z"\`), &x)
	fmt.Println(err, x.Year())
}

func main() {}
`);

test("anonymous structs embedding byte, rune and a foreign alias encode and decode", async () => {
	await runJsonEmbeddedCases(
		"CaseAnonByteRuneAlias",
		'{"X":2} <nil>\n{0 3} <nil>\n4 <nil>\n',
	);
});

test("anonymous structs embedding a local or shadowed alias encode and decode", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"encoding/json"
	"fmt"
)

type L struct{ X int }

type byte = L

type N struct{ byte }

func main() {
	type B = L
	b, err := json.Marshal(struct{ B }{L{1}})
	fmt.Println(string(b), err)
	b, err = json.Marshal(struct{ *B }{&L{2}})
	fmt.Println(string(b), err)
	b, err = json.Marshal(struct{ byte }{L{3}})
	fmt.Println(string(b), err)
	b, err = json.Marshal(N{L{4}})
	fmt.Println(string(b), err)
	var v struct{ B }
	err = json.Unmarshal([]uint8(\`{"X":5}\`), &v)
	fmt.Println(v.B.X, err)
	var p struct{ P *struct{ *B } }
	err = json.Unmarshal([]uint8(\`{"P":{"X":6}}\`), &p)
	fmt.Println(p.P.X, err)
	var s []struct{ B }
	err = json.Unmarshal([]uint8(\`[{"X":7},{}]\`), &s)
	fmt.Println(len(s), s[0].X, s[1].X, err)
	var m map[string]struct{ byte }
	err = json.Unmarshal([]uint8(\`{"a":{"X":8}}\`), &m)
	fmt.Println(m["a"].X, err)
}
`,
		'{"X":1} <nil>\n{"X":2} <nil>\n{"X":3} <nil>\n{"X":4} <nil>\n5 <nil>\n6 <nil>\n2 7 0 <nil>\n8 <nil>\n',
	);
});

section("encoding/json — embedded non-struct fields");

test("json encodes and decodes untagged embedded non-struct fields (S-j1, S-j2)", async () => {
	await runJsonEmbeddedCases(
		"CaseEmbUntaggedNonStruct",
		`{"N2":5}
{"S2":[1]}
{"A":2}
{"EmbNum":0}
{"N2":6}
<nil> 9
<nil> [3 4]
{"Duration":1}
{"X":{"EmbB":3}}
`,
	);
});

test("json honours ,string on an embedded non-struct field", async () => {
	await runJsonEmbeddedCases(
		"CaseEmbStringTag",
		`{"N2":"5"} <nil>
<nil> 9
{"n":"5"} <nil>
<nil> 9
{"N2":"4"} <nil>
<nil> 6
{"EmbStr":"\\"x\\""} <nil>
<nil> y
{"EmbBool":"true","N2":"3"} <nil>
`,
	);
});

test("json calls the MarshalJSON and UnmarshalJSON an anonymous struct promotes", async () => {
	await runJsonEmbeddedCases(
		"CaseAnonPromotedCodec",
		`8 <nil>
8 <nil>
{"X":8} <nil>
9 <nil>
{"A":0,"B":0} <nil>
9 <nil>
<nil> 3
"2020-01-02T03:04:05Z" <nil>
<nil> 2021
`,
	);
});

section("encoding/json — promoted pointer methods of embedded scalars (F120)");

const F120_DECLS = `package main

import (
	"encoding/json"
	"fmt"
)

type Num int

func (n *Num) MarshalJSON() ([]byte, error) { return []byte("7"), nil }
func (n *Num) UnmarshalJSON(b []byte) error { *n = 1; return nil }

type Outer struct{ Num }
type Outer2 struct{ N Num }
`;

test("F120: js keeps Go's output for a promoted pointer MarshalJSON", async () => {
	await assertOutput(
		`${F120_DECLS}
func main() {
	o := Outer{}
	b, _ := json.Marshal(&o)
	fmt.Println(string(b))
	o2 := Outer2{}
	b, _ = json.Marshal(&o2)
	fmt.Println(string(b))
	b, _ = json.Marshal([]Outer{{}})
	fmt.Println(string(b))
	fmt.Println(json.Unmarshal([]byte("5"), &o), o.Num)
	o3 := struct{ Num }{}
	b, _ = json.Marshal(&o3)
	fmt.Println(string(b))
	var o4 struct{ Num }
	fmt.Println(json.Unmarshal([]byte("5"), &o4), o4.Num)
}
`,
		`7
{"N":7}
[7]
<nil> 1
7
<nil> 1
`,
		{ targets: ["js"] },
	);
});

test("F120: wasm and both report the call, not an internal error", () => {
	for (const target of ["both", "wasm"]) {
		for (const body of [
			"o := Outer{}\n\tjson.Marshal(&o)",
			"json.Marshal([]Outer{{}})",
			"var o Outer\n\tjson.Unmarshal([]byte(`5`), &o)",
			"o := struct{ Num }{}\n\tjson.Marshal(&o)",
			"var o struct{ Num }\n\tjson.Unmarshal([]byte(`5`), &o)",
		]) {
			let errors;
			try {
				({ errors } = compile(
					`${F120_DECLS}\nfunc main() {\n\t${body}\n\tfmt.Println()\n}\n`,
					{ target },
				));
			} catch (e) {
				throw new Error(`${target}: ${body}: ${e.message}`);
			}
			assertErrorContains(errors, "promoted from a value-embedded scalar");
			assert(
				!errors.some((e) => String(e.message ?? e).includes("internal error")),
				`${target}: ${body}: internal error`,
			);
		}
	}
});

// The stream and indent calls, whose codec argument sits at a different
// position from json.Unmarshal's.
const F120_STREAM_DECLS = `${F120_DECLS.replace(
	'import (\n\t"encoding/json"',
	'import (\n\t"bytes"\n\t"encoding/json"\n\t"strings"',
)}
var _ = strings.NewReader
var _ bytes.Buffer

// Its own MarshalJSON needs an address, so a plain PW value visits O.
type PW struct{ O *Outer }

func (*PW) MarshalJSON() ([]byte, error) { return []byte("8"), nil }
`;

const runJsonF120Cases = lazyAllTargetsSuite(`${F120_STREAM_DECLS}
type OS []Outer
type TNum int

func (n *TNum) MarshalText() ([]byte, error) { return []byte("t"), nil }

type WV struct{ O Outer }

func (WV) MarshalJSON() ([]byte, error) { return []byte("9"), nil }

type WP struct{ O *Outer }

func (*WP) MarshalJSON() ([]byte, error) { return []byte("8"), nil }
func (*WP) UnmarshalJSON(b []byte) error { return nil }

type WT struct{ O Outer }

func (WT) MarshalText() ([]byte, error) { return []byte("x"), nil }

type WPT struct{ O Outer }

func (*WPT) MarshalText() ([]byte, error) { return []byte("y"), nil }

type DV struct{ O Outer }

func (DV) UnmarshalJSON(b []byte) error { return nil }

type Own struct{ TNum }

func (Own) MarshalJSON() ([]byte, error) { return []byte("6"), nil }

type OwnD struct{ Num }

func (*OwnD) UnmarshalJSON(b []byte) error { return nil }

type Wrap struct{ O *Outer }

func (Wrap) MarshalJSON() ([]byte, error) { return []byte("9"), nil }
func (w *Wrap) UnmarshalJSON(b []byte) error { return nil }

func CaseF120ValueAndScalar() {
	b, _ := json.Marshal(Outer{})
	fmt.Println(string(b))
	var a any = Outer{}
	b, _ = json.Marshal(a)
	fmt.Println(string(b))
	b, _ = json.Marshal(map[string]Outer{"k": {}})
	fmt.Println(string(b))
}

func CaseF120UnrelatedDynamic() {
	o := Outer{}
	fmt.Println(&o)
	var a any = &o
	_ = a
	_ = &Outer{}
	var x any = 1
	b, err := json.Marshal(x)
	fmt.Println(string(b), err)
	b, err = json.Marshal(any("ok"))
	fmt.Println(string(b), err)
	var n int
	var p any = &n
	err = json.Unmarshal([]byte("5"), p)
	fmt.Println(err, n)
}

func CaseF120NonPointerDecode() {
	var o Outer
	fmt.Println(json.NewDecoder(strings.NewReader("5")).Decode(o))
	fmt.Println(json.Unmarshal([]byte("5"), o))
	var s []Outer
	fmt.Println(json.Unmarshal([]byte("[5]"), s))
	fmt.Println(json.NewDecoder(strings.NewReader("[5]")).Decode(s))
	var m map[string]Outer
	fmt.Println(json.Unmarshal([]byte("{}"), m))
	fmt.Println(json.NewDecoder(strings.NewReader("{}")).Decode(m))
	var r [1]Outer
	fmt.Println(json.Unmarshal([]byte("[5]"), r))
	var os OS
	fmt.Println(json.NewDecoder(strings.NewReader("[5]")).Decode(os))
	var a any = o
	fmt.Println(json.Unmarshal([]byte("5"), a))
	fmt.Println(json.Unmarshal([]byte("5"), nil))
	b, err := json.Marshal(o)
	fmt.Println(string(b), err)
	b, err = json.MarshalIndent(m, "", "")
	fmt.Println(string(b), err)
	var buf bytes.Buffer
	fmt.Println(json.NewEncoder(&buf).Encode(r), strings.TrimSpace(buf.String()))
}

func CaseF120OwnCodecHides() {
	p := func(b []byte, err error) { fmt.Println(string(b), err) }
	p(json.Marshal(Wrap{&Outer{}}))
	var w Wrap
	fmt.Println(json.Unmarshal([]byte("5"), &w))
	var aw any = Wrap{&Outer{}}
	p(json.Marshal(aw))
	aw = &w
	fmt.Println(json.Unmarshal([]byte("5"), aw))
	p(json.Marshal(WV{}))
	p(json.Marshal(&WV{}))
	p(json.Marshal([]WV{{}}))
	p(json.Marshal(&WP{&Outer{}}))
	p(json.Marshal([]WP{{}}))
	p(json.Marshal(WT{}))
	p(json.Marshal(&WPT{}))
	p(json.Marshal([]WPT{{}}))
	p(json.MarshalIndent(&WV{}, "", " "))
	p(json.Marshal(&Own{}))
	var buf bytes.Buffer
	fmt.Println(json.NewEncoder(&buf).Encode(&WV{}), strings.TrimSpace(buf.String()))
	var wp WP
	fmt.Println(json.Unmarshal([]byte("5"), &wp))
	var ws []WP
	fmt.Println(json.Unmarshal([]byte("[5]"), &ws), len(ws))
	var m map[string]WP
	fmt.Println(json.Unmarshal([]byte(\`{"k":5}\`), &m), len(m))
	var dv DV
	fmt.Println(json.Unmarshal([]byte("5"), &dv))
	var od OwnD
	fmt.Println(json.Unmarshal([]byte("5"), &od), od.Num)
	fmt.Println(json.NewDecoder(strings.NewReader("5")).Decode(&wp))
	var b any = &wp
	fmt.Println(json.NewDecoder(strings.NewReader("5")).Decode(b))
	p(json.Marshal(struct{ W WPT }{}))
}

func main() {}
`);

test("F120: encoding the value, or a scalar field, still works everywhere", async () => {
	await runJsonF120Cases(
		"CaseF120ValueAndScalar",
		`{"Num":0}
{"Num":0}
{"k":{"Num":0}}
`,
	);
});

test("F120: an unrelated dynamic encode or decode still works beside an affected type", async () => {
	await runJsonF120Cases(
		"CaseF120UnrelatedDynamic",
		`&{0}
1 <nil>
"ok" <nil>
<nil> 5
`,
	);
});

// Each body reaches the promoted method through an interface, which no
// compile-time check can follow: js prints Go's output, wasm and both fail at
// run time naming the rule.
const F120_DYNAMIC = [
	[
		"var a any = &Outer{}\n\tb, err := json.Marshal(a)\n\tfmt.Println(string(b), err)",
		"7 <nil>",
	],
	["b, err := enc(&Outer{})\n\tfmt.Println(string(b), err)", "7 <nil>"],
	[
		'b, err := json.Marshal(map[string]any{"k": &Outer{}})\n\tfmt.Println(string(b), err)',
		'{"k":7} <nil>',
	],
	[
		"b, err := json.Marshal(struct{ A any }{&Outer{}})\n\tfmt.Println(string(b), err)",
		'{"A":7} <nil>',
	],
	[
		"b, err := json.Marshal(any([]Outer{{}}))\n\tfmt.Println(string(b), err)",
		"[7] <nil>",
	],
	[
		"var o Outer\n\tvar a any = &o\n\tfmt.Println(json.Unmarshal([]byte(`5`), a), o.Num)",
		"<nil> 1",
	],
	["var o Outer\n\tfmt.Println(dec([]byte(`5`), &o), o.Num)", "<nil> 1"],
	[
		"var s []Outer\n\tvar a any = &s\n\tfmt.Println(json.Unmarshal([]byte(`[5]`), a), s)",
		"<nil> [{1}]",
	],
];

const f120DynSource = `${F120_DECLS}
func enc[T any](v T) ([]byte, error) { return json.Marshal(v) }
func dec[T any](b []byte, v T) error { return json.Unmarshal(b, v) }

${F120_DYNAMIC.map(
	([body], i) => `func CaseF120Dyn${i}() {
	${body}
}`,
).join("\n\n")}

func main() {}
`;

const runF120DynJs = lazyOutputSuite(f120DynSource, { targets: ["js"] });
const runF120DynWasmBoth = lazyOutputSuite(f120DynSource, {
	targets: ["both", "wasm"],
});

test("F120: a value reaching json through an interface keeps Go's output on js", async () => {
	for (let i = 0; i < F120_DYNAMIC.length; i++) {
		await runF120DynJs(`CaseF120Dyn${i}`, `${F120_DYNAMIC[i][1]}\n`);
	}
});

test("F120: wasm and both report a value reaching json through an interface at run time", async () => {
	for (let i = 0; i < F120_DYNAMIC.length; i++) {
		const [body] = F120_DYNAMIC[i];
		await runF120DynWasmBoth(`CaseF120Dyn${i}`, (got, { target }) => {
			assert(
				got.includes(
					"would call a pointer-receiver method promoted from a value-embedded scalar (Num)",
				) && got.includes(`which a ${target} package cannot address`),
				`${target}: ${body}: got ${JSON.stringify(got)}`,
			);
		});
	}
});

test("F120: js keeps Go's output for json.Decoder, json.Encoder and MarshalIndent", async () => {
	await assertOutput(
		`${F120_STREAM_DECLS}
func main() {
	var o Outer
	fmt.Println(json.NewDecoder(strings.NewReader("5")).Decode(&o), o.Num)
	var s []Outer
	fmt.Println(json.NewDecoder(strings.NewReader("[5]")).Decode(&s), s)
	var buf bytes.Buffer
	fmt.Println(json.NewEncoder(&buf).Encode(&Outer{}), strings.TrimSpace(buf.String()))
	b, err := json.MarshalIndent(&Outer{}, "", " ")
	fmt.Println(string(b), err)
}
`,
		`<nil> 1
<nil> [{1}]
<nil> 7
7 <nil>
`,
		{ targets: ["js"] },
	);
});

test("F120: wasm and both report json.Decoder, json.Encoder and MarshalIndent calls", () => {
	for (const target of ["both", "wasm"]) {
		for (const [fn, body] of [
			[
				"Decode",
				"var o Outer\n\tjson.NewDecoder(strings.NewReader(`5`)).Decode(&o)",
			],
			[
				"Decode",
				"var o struct{ Num }\n\tjson.NewDecoder(strings.NewReader(`5`)).Decode(&o)",
			],
			[
				"Decode",
				"var m map[string]Outer\n\tjson.NewDecoder(strings.NewReader(`{}`)).Decode(&m)",
			],
			[
				"Encode",
				"var buf bytes.Buffer\n\tjson.NewEncoder(&buf).Encode(&Outer{})",
			],
			[
				"Encode",
				"var buf bytes.Buffer\n\tjson.NewEncoder(&buf).Encode([]Outer{{}})",
			],
			["MarshalIndent", "json.MarshalIndent(&Outer{}, ``, ``)"],
			["Marshal", "json.Marshal(PW{})"],
			[
				"Decode",
				"var o Outer\n\tq := &o\n\tjson.NewDecoder(strings.NewReader(`5`)).Decode(&q)",
			],
			[
				"Decode",
				"json.NewDecoder(strings.NewReader(`5`)).Decode((*Outer)(nil))",
			],
			["Unmarshal", "var s []Outer\n\tjson.Unmarshal([]byte(`[5]`), &s)"],
			[
				"Unmarshal",
				"var m map[string]Outer\n\tjson.Unmarshal([]byte(`{}`), &m)",
			],
			["Unmarshal", "var r [1]Outer\n\tjson.Unmarshal([]byte(`[5]`), &r)"],
		]) {
			let errors;
			try {
				({ errors } = compile(
					`${F120_STREAM_DECLS}\nfunc main() {\n\t${body}\n\tfmt.Println()\n}\n`,
					{ target },
				));
			} catch (e) {
				throw new Error(`${target}: ${body}: ${e.message}`);
			}
			assertErrorContains(
				errors,
				`json.${fn} would call a pointer-receiver method promoted from a value-embedded scalar (Num) in a ${target} package`,
			);
		}
	}
});

test("F120: wasm and both report json.Decoder and json.Encoder through an interface at run time", async () => {
	const src = `${F120_STREAM_DECLS}
func dec[T any](v T) error { return json.NewDecoder(strings.NewReader("5")).Decode(v) }

func main() {
	var o Outer
	var a any = &o
	fmt.Println(json.NewDecoder(strings.NewReader("5")).Decode(a), o.Num)
	var o2 Outer
	fmt.Println(dec(&o2), o2.Num)
	var buf bytes.Buffer
	fmt.Println(json.NewEncoder(&buf).Encode(a), strings.TrimSpace(buf.String()))
}
`;
	await assertOutput(src, "<nil> 1\n<nil> 1\n<nil> 7\n", { targets: ["js"] });
	for (const target of ["both", "wasm"]) {
		const got = await runProgram(src, { target });
		const msg = (op) =>
			`json: ${op} *main.Outer would call a pointer-receiver method promoted from a value-embedded scalar (Num), which a ${target} package cannot address; embed *Num instead`;
		assertEqual(
			got,
			`${msg("decoding into")} 0\n${msg("decoding into")} 0\n${msg("encoding")} \n`,
		);
	}
});

// A decode target that is not a pointer gets no decoder: the call fails with
// Go's InvalidUnmarshalError, so the affected type is never reached.
test("F120: decoding into a non-pointer affected type fails as in Go", async () => {
	await runJsonF120Cases(
		"CaseF120NonPointerDecode",
		`json: Unmarshal(non-pointer main.Outer)
json: Unmarshal(non-pointer main.Outer)
json: Unmarshal(non-pointer []main.Outer)
json: Unmarshal(non-pointer []main.Outer)
json: Unmarshal(non-pointer map[string]main.Outer)
json: Unmarshal(non-pointer map[string]main.Outer)
json: Unmarshal(non-pointer [1]main.Outer)
json: Unmarshal(non-pointer main.OS)
json: Unmarshal(non-pointer main.Outer)
json: Unmarshal(nil)
{"Num":0} <nil>
null <nil>
<nil> [{"Num":0}]
`,
	);
});

// A type whose codec calls its own marshaler or unmarshaler never visits its
// fields, so an affected type inside it is never reached.
test("F120: a type's own MarshalJSON, MarshalText or UnmarshalJSON hides an affected field", async () => {
	await runJsonF120Cases(
		"CaseF120OwnCodecHides",
		`9 <nil>
<nil>
9 <nil>
<nil>
9 <nil>
9 <nil>
[9] <nil>
8 <nil>
[8] <nil>
"x" <nil>
"y" <nil>
["y"] <nil>
9 <nil>
6 <nil>
<nil> 9
<nil>
<nil> 1
<nil> 1
<nil>
<nil> 0
<nil>
<nil>
{"W":{"O":{"Num":0}}} <nil>
`,
	);
});

for (const target of ["js", "both", "wasm"]) {
	test(`F120: another package's json.Marshal of an any (${target})`, async () => {
		const res = await compileHybridProject(
			{
				"main.go": `package main

import (
	"fmt"
	"./pkg"
)

type Num int

func (n *Num) MarshalJSON() ([]byte, error) { return []byte("7"), nil }

type Outer struct{ Num }

func main() {
	b, err := pkg.Encode(&Outer{})
	fmt.Println(string(b), err)
	b, err = pkg.Encode(Outer{})
	fmt.Println(string(b), err)
}
`,
				"pkg/pkg.go": `package pkg

import "encoding/json"

func Encode(v any) ([]byte, error) { return json.Marshal(v) }
`,
			},
			{ target },
		);
		const out = res.lines.join("|");
		if (target === "js") assertEqual(out, '7 <nil>|{"Num":0} <nil>');
		else
			assertContains(
				out,
				` json: encoding *main.Outer would call a pointer-receiver method promoted from a value-embedded scalar (Num), which a ${target} package cannot address; embed *Num instead|{"Num":0} <nil>`,
			);
	});
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
