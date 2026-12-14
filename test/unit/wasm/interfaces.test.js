// test/unit/wasm/interfaces.test.js
// Tests for Phase H4 Task H4.1: Non-empty interfaces in WASM and JS-strict parity.

import {
	isInterfaceType,
	isNonEmptyInterface,
} from "../../../src/backend/wasm/types.js";
import {
	assertAllTargetsOutput,
	assertEqual,
	assertProgramOutput,
	assertWasmProgramOutput,
	compile,
	compileHybrid,
	lazyAllTargetsSuite,
	lazyProgramSuite,
	runJs,
	runWasm,
	section,
	test,
} from "../helpers.js";

section("WASM Non-Empty Interfaces — Method Dispatch & Parity");

test("Interface method dispatch with value receiver and pointer receiver", () => {
	const src = `
package main

type Animal interface {
	Sound() string
}

type Dog struct {
	Name string
}

func (d Dog) Sound() string {
	return "woof:" + d.Name
}

type Cat struct {
	Name string
}

func (c *Cat) Sound() string {
	return "meow:" + c.Name
}

func Speak(a Animal) string {
	return a.Sound()
}

func Main() string {
	d := Dog{Name: "Rex"}
	c := &Cat{Name: "Whiskers"}
	dPtr := &Dog{Name: "Buddy"}
	return Speak(d) + " | " + Speak(c) + " | " + Speak(dPtr)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "woof:Rex | meow:Whiskers | woof:Buddy");
	assertEqual(wasmRes, jsRes);
});

test("Interface with multiple methods and arguments", () => {
	const src = `
package main

type Calculator interface {
	Add(a, b int64) int64
	Scale(val float32, factor float32) float32
}

type Engine struct {
	Offset int64
}

func (e *Engine) Add(a, b int64) int64 {
	return a + b + e.Offset
}

func (e *Engine) Scale(val float32, factor float32) float32 {
	return val * factor
}

func Compute(c Calculator) int64 {
	sum := c.Add(10, 20)
	scaled := c.Scale(5.0, 2.0)
	return sum + int64(scaled)
}

func Main() int64 {
	eng := &Engine{Offset: 5}
	return Compute(eng)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 45n);
	assertEqual(wasmRes, jsRes);
});

test("Interface method returning multiple values", () => {
	const src = `
package main

type Divider interface {
	DivMod(a, b int64) (int64, int64)
}

type IntMath struct{}

func (m *IntMath) DivMod(a, b int64) (int64, int64) {
	return a / b, a % b
}

func Main() int64 {
	var d Divider = &IntMath{}
	q, r := d.DivMod(27, 4)
	return q*100 + r
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 603n);
	assertEqual(wasmRes, jsRes);
});

test("Embedded struct promoted methods satisfy interface", () => {
	const src = `
package main

type Speaker interface {
	Speak() string
}

type BaseSpeaker struct {
	Prefix string
}

func (b *BaseSpeaker) Speak() string {
	return b.Prefix + " speaks"
}

type Robot struct {
	BaseSpeaker
	Model int64
}

func Announce(s Speaker) string {
	return s.Speak()
}

func Main() string {
	r := &Robot{
		BaseSpeaker: BaseSpeaker{Prefix: "Unit42"},
		Model:       9000,
	}
	return Announce(r)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "Unit42 speaks");
	assertEqual(wasmRes, jsRes);
});

section("WASM Non-Empty Interfaces — Nil Semantics & Trapping");

test("Nil interface check == nil and != nil", () => {
	const src = `
package main

type Animal interface {
	Sound() string
}

type Dog struct{}

func (d *Dog) Sound() string {
	return "bark"
}

func Main() int64 {
	var a Animal
	var score int64
	if a == nil {
		score += 10
	}
	if a != nil {
		score += 100
	}

	a = &Dog{}
	if a != nil {
		score += 1000
	}
	if a == nil {
		score += 10000
	}
	return score
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 1010n);
	assertEqual(wasmRes, jsRes);
});

test("Calling method on nil interface traps with runtime panic", () => {
	const src = `
package main

type Animal interface {
	Sound() string
}

func Main() string {
	var a Animal
	return a.Sound()
}
`;
	const h = compileHybrid(src);
	let caught = false;
	try {
		const { exports } = runWasm(h.wasm, { stringTable: h.stringTable });
		exports.Main();
	} catch (e) {
		caught = true;
		assertEqual(
			e.message.includes("nil pointer dereference") ||
				e.message.includes("invalid memory address"),
			true,
		);
	}
	assertEqual(caught, true);
});

section("WASM Non-Empty Interfaces — Type Assertions & Switches");

test("Concrete type assertion on non-empty interface (comma-ok and direct)", () => {
	const src = `
package main

type Animal interface {
	Sound() string
}

type Dog struct {
	Name string
}

func (d *Dog) Sound() string {
	return "bark"
}

type Cat struct {
	Name string
}

func (c *Cat) Sound() string {
	return "meow"
}

func Main() int64 {
	var a Animal = &Dog{Name: "Spike"}
	d := a.(*Dog)
	var score int64
	if d.Name == "Spike" {
		score += 10
	}

	d2, ok1 := a.(*Dog)
	if ok1 && d2.Name == "Spike" {
		score += 100
	}

	c, ok2 := a.(*Cat)
	if !ok2 && c == nil {
		score += 1000
	}

	return score
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 1110n);
	assertEqual(wasmRes, jsRes);
});

test("Failed single-value concrete type assertion on interface traps with panic", () => {
	const src = `
package main

type Animal interface {
	Sound() string
}

type Dog struct{}
func (d *Dog) Sound() string { return "bark" }

type Cat struct{}
func (c *Cat) Sound() string { return "meow" }

func Main() string {
	var a Animal = &Dog{}
	c := a.(*Cat)
	return c.Sound()
}
`;
	const h = compileHybrid(src);
	let caught = false;
	try {
		const { exports } = runWasm(h.wasm, { stringTable: h.stringTable });
		exports.Main();
	} catch (e) {
		caught = true;
		assertEqual(
			e.message.includes(
				"interface conversion: main.Animal is *main.Dog, not *main.Cat",
			),
			true,
		);
	}
	assertEqual(caught, true);
});

test("Interface-to-interface type assertion (interface narrowing/conversion)", () => {
	const src = `
package main

type Reader interface {
	Read() string
}

type Closer interface {
	Close() int64
}

type ReadCloser interface {
	Read() string
	Close() int64
}

type MyFile struct {
	Content string
}

func (f *MyFile) Read() string {
	return f.Content
}

func (f *MyFile) Close() int64 {
	return 1
}

func Main() int64 {
	var rc ReadCloser = &MyFile{Content: "data"}
	r, ok1 := rc.(Reader)
	c, ok2 := rc.(Closer)

	var score int64
	if ok1 && r.Read() == "data" {
		score += 100
	}
	if ok2 && c.Close() == 1 {
		score += 20
	}
	return score
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 120n);
	assertEqual(wasmRes, jsRes);
});

test("Type switch on non-empty interface", () => {
	const src = `
package main

type Shape interface {
	Area() int64
}

type Square struct {
	Side int64
}

func (s *Square) Area() int64 {
	return s.Side * s.Side
}

type Circle struct {
	Radius int64
}

func (c *Circle) Area() int64 {
	return 3 * c.Radius * c.Radius
}

func Describe(s Shape) int64 {
	switch v := s.(type) {
	case *Square:
		return 1000 + v.Side
	case *Circle:
		return 2000 + v.Radius
	default:
		return 0
	}
}

func Main() int64 {
	s := &Square{Side: 5}
	c := &Circle{Radius: 10}
	return Describe(s) + Describe(c)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 3015n);
	assertEqual(wasmRes, jsRes);
});

section("WASM Non-Empty Interfaces — Aggregates: Struct Fields & Slices");

test("Interface stored in struct field (like physics.RaycastProvider)", () => {
	const src = `
package main

type RaycastProvider interface {
	Raycast(from, to float32) float32
}

type FlatFloor struct {
	FloorY float32
}

func (f *FlatFloor) Raycast(from, to float32) float32 {
	return f.FloorY
}

type DynamicBody struct {
	Raycast RaycastProvider
	Height  float32
}

func (b *DynamicBody) Step() float32 {
	if b.Raycast != nil {
		return b.Raycast.Raycast(10.0, 0.0) + b.Height
	}
	return 0.0
}

func Main() float32 {
	floor := &FlatFloor{FloorY: 1.5}
	body := &DynamicBody{
		Raycast: floor,
		Height:  2.0,
	}
	return body.Step()
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 3.5);
	assertEqual(wasmRes, jsRes);
});

test("Slice of interfaces iterating and dispatching dynamically", () => {
	const src = `
package main

type Greeter interface {
	Greet() string
}

type Person struct {
	Name string
}

func (p *Person) Greet() string {
	return "Hi " + p.Name
}

type Alien struct {
	Planet string
}

func (a *Alien) Greet() string {
	return "Greetings from " + a.Planet
}

func Main() string {
	list := []Greeter{
		&Person{Name: "Alice"},
		&Alien{Planet: "Mars"},
		&Person{Name: "Bob"},
	}

	var res string
	for i := 0; i < len(list); i++ {
		if i > 0 {
			res = res + ", "
		}
		res = res + list[i].Greet()
	}
	return res
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "Hi Alice, Greetings from Mars, Hi Bob");
	assertEqual(wasmRes, jsRes);
});

test("Interface dispatch skips same-named methods with a different arity", () => {
	const src = `
package main

type Resetter interface {
	Reset()
}

type Counter struct{ n int }

func (c *Counter) Reset() { c.n = 0 }

type Reader struct{ s string }

func (r *Reader) Reset(s string) { r.s = s }

func Main() int {
	c := &Counter{n: 5}
	var r Resetter = c
	r.Reset()
	rd := &Reader{}
	rd.Reset("x")
	return c.n + len(rd.s)
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, 1);
	assertEqual(wasmRes, jsRes);
});

test("type assertions to a named string, a map and a pointer to an anonymous struct", () => {
	const src = `
package main

type Label string

func Main() string {
	var a any = Label("x")
	l, ok := a.(Label)
	_, isStr := a.(string)
	var s any = "plain"
	_, isLabel := s.(Label)
	var m any = map[string]int{"k": 2}
	mm, isMap := m.(map[string]int)
	anon := &struct{ N int }{5}
	var p any = anon
	pp, isPtr := p.(*struct{ N int })
	if !isPtr {
		return "no pointer"
	}
	return string(l) + " " + boolStr(ok) + boolStr(isStr) + boolStr(isLabel) + boolStr(isMap) + " " + itoa(mm["k"]+pp.N)
}

func boolStr(b bool) string {
	if b {
		return "T"
	}
	return "F"
}

func itoa(n int) string {
	if n == 7 {
		return "7"
	}
	return "?"
}
`;
	// Go's answer: a named string is not a string in an interface.
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "x TFFT 7");
	assertEqual(jsRes, "x TFFT 7");
});

const runIfaceProgramSuiteA = lazyProgramSuite(`package main

import (
	"errors"
	"fmt"
	"io"
	"iter"
)

type one struct{}

func (one) Error() string { return "one" }
func (one) Unwrap() error { return nil }

type many struct{}

func (many) Error() string   { return "many" }
func (many) Unwrap() []error { return nil }

type plain struct{}

func (plain) Error() string { return "plain" }

func kindUnwrap(e error) string {
	switch e.(type) {
	case interface{ Unwrap() error }:
		return "single"
	case interface{ Unwrap() []error }:
		return "multi"
	}
	return "none"
}

type Unwrapper interface{ Unwrap() []error }

func namedUnwrap(e error) string {
	switch e.(type) {
	case Unwrapper:
		return "named multi"
	}
	return "named none"
}

func CaseTypeSwitchUnwrap() {
	println(kindUnwrap(one{}), kindUnwrap(many{}), kindUnwrap(plain{}), kindUnwrap(&many{}), kindUnwrap(&one{}))
	println(namedUnwrap(one{}), namedUnwrap(many{}), namedUnwrap(plain{}))
	var em error = many{}
	_, ok := em.(interface{ Unwrap() []error })
	_, ok2 := em.(interface{ Unwrap() error })
	println(ok, ok2)
	var e error = one{}
	switch x := e.(type) {
	case interface{ Unwrap() []error }:
		println("multi", x.Unwrap() == nil)
	case interface{ Unwrap() error }:
		println("single", x.Unwrap() == nil)
	}
}

type Getter interface{ Get() int }
type MyInt int

func (m MyInt) Get() int { return int(m) }

type Str string

func (s Str) Name() string { return string(s) }

type Namer interface{ Name() string }

type F float64

func (f F) Size() int { return int(f) }

type Sizer interface{ Size() int }

type W struct{ n int }

func (w *W) Write(p []byte) (int, error) { w.n += len(p); return len(p), nil }

type TScalar struct{ n int }

func (t TScalar) Name() string { return fmt.Sprint("T", t.n) }

func CasePtrToNamedScalars() {
	var w io.Writer = &W{}
	fmt.Println(w.Write([]byte("xy")))
	var mi MyInt = 42
	var g Getter = &mi
	fmt.Println(g.Get())
	g = mi
	fmt.Println(g.Get())
	s := Str("hello")
	var n Namer = &s
	fmt.Println(n.Name())
	f := F(7.9)
	var sz Sizer = &f
	fmt.Println(sz.Size())
	t := TScalar{4}
	for _, v := range []any{s, &s, 3, &t, t, nil, f, &f} {
		switch x := v.(type) {
		case Namer:
			fmt.Println("namer", x.Name())
		case Sizer:
			fmt.Println("sizer", x.Size())
		case nil:
			fmt.Println("nil")
		default:
			fmt.Println("other")
		}
	}
	vs := []any{t, &t}
	fmt.Println(len(vs))
}

func checkInt64(x any) string {
	switch x.(type) {
	case int:
		return "int"
	case int64:
		return "int64"
	default:
		return "other"
	}
}

func CaseInt64BeforeInt() {
	println(checkInt64(any(int64(1))))
	println(checkInt64(any(int(1))))
}

func fErrSwitch(err error) string {
	switch err.(type) {
	case nil:
		return "nil"
	case error:
		return "error"
	}
	return "other"
}

func CaseSwitchNilAndError() {
	fmt.Println(fErrSwitch(nil))
	fmt.Println(fErrSwitch(fmt.Errorf("x")))
}

func fAnyError(v any) string {
	switch v.(type) {
	case error:
		return "d"
	}
	return "other"
}

func CaseAnyCaseError() {
	fmt.Println(fAnyError(errors.New("x")), fAnyError(3), fAnyError(nil))
}

type L string

func descL(v any) string {
	switch v.(type) {
	case L:
		return "L"
	case string:
		return "string"
	}
	return "other"
}

func CaseDefinedStrSwitch() {
	println(descL(L("a")), descL("a"), descL(3))
}

func CaseDefinedStrAssert() {
	println(descL(L("a")), descL("a"))
	var x any = L("q")
	_, ok := x.(string)
	l, ok2 := x.(L)
	println(ok, ok2, l)
}

type Small int8

func conv[T ~int8 | ~int16 | ~int](n int) T { return T(n) }

func CaseDefinedInt8Conv() {
	println(conv[Small](130), conv[int16](130))
}

func seq(yield func(int) bool) { yield(1) }

func CaseQualifiedGenericSeq() {
	var a any = iter.Seq[int](seq)
	_, ok := a.(iter.Seq[int])
	fmt.Println(ok)
}

func CaseIterSeqAssert() {
	var s iter.Seq[int] = seq
	var a any = s
	_, ok := a.(iter.Seq[int])
	fmt.Println(ok)
	var n any
	_, ok = n.(iter.Seq[int])
	fmt.Println(ok)
}

type E struct{}

func (e *E) Error() string { return "e" }

func CaseTypedNilErrAssert() {
	var err error = (*E)(nil)
	_, ok := any(err).(error)
	println(ok, err.Error())
}

type TNil struct{ v int }

func (t *TNil) PGet() int {
	if t == nil {
		return -1
	}
	return t.v
}

type GNil interface{ PGet() int }

func CaseNilPtrRecvIface() {
	var p *TNil
	var g GNil = p
	println(g.PGet())
}

type SNil struct{ v int }

func (s SNil) Val() int { return s.v }

type VNil interface{ Val() int }

func CaseValMethodNilPtrPanic() {
	defer func() { fmt.Println(recover()) }()
	var p *SNil
	var v VNil = p
	fmt.Println(v.Val())
}

type LNil struct{}

func (l *LNil) Len() int {
	if l == nil {
		return 0
	}
	return 1
}

type Lener interface{ Len() int }

func CaseNilRecvValueExpr() {
	var nl *LNil
	var li Lener = nl
	f := nl.Len
	g := (*LNil).Len
	println(li.Len(), f(), g(nl))
}

type MyFn func() int

func (f MyFn) Get() int { return f() }

type MyMap map[string]int

func (m MyMap) Get() int { return len(m) }

func CaseDefinedFuncMapDispatch() {
	f := func() int { return 3 }
	var g Getter = MyFn(f)
	var h Getter = MyMap{"a": 1}
	println(g.Get(), h.Get())
}

func main() {}
`);

test("type switch tells interfaces with the same method name apart", async () => {
	await runIfaceProgramSuiteA(
		"CaseTypeSwitchUnwrap",
		"single multi none multi single\nnamed none named multi named none\ntrue false\nsingle true\n",
	);
});

test("errors.Join matches the multi-error Unwrap interface in JS", () => {
	const src = `package main

import (
	"errors"
	"fmt"
)

func kind(e error) string {
	switch e.(type) {
	case interface{ Unwrap() error }:
		return "single"
	case interface{ Unwrap() []error }:
		return "multi"
	}
	return "none"
}

func main() {
	a, b := errors.New("a"), errors.New("b")
	j := errors.Join(a, b)
	fmt.Println(kind(j), kind(a))
	_, one := j.(interface{ Unwrap() error })
	_, many := j.(interface{ Unwrap() []error })
	fmt.Println(one, many, errors.Is(j, b))
}
`;
	const { js, errors } = compile(src, { target: "both" });
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "multi none\nfalse true true");
});

section("Interfaces — pointers to named scalars and values stored in any");

test("interface dispatch through pointers to named scalars, type switches and any elements", async () => {
	await runIfaceProgramSuiteA(
		"CasePtrToNamedScalars",
		`2 <nil>
42
42
hello
7
namer hello
namer hello
other
namer T4
namer T4
nil
sizer 7
sizer 7
2
`,
	);
});

test("type switch on any(int64(1)) with case int before case int64 (Task 1.3)", async () => {
	await runIfaceProgramSuiteA("CaseInt64BeforeInt", "int64\nint\n");
});

section("WASM interfaces: type switches, identity, typed nil and dispatch");

test("a type switch with case nil and an interface case compiles and matches Go", async () => {
	await runIfaceProgramSuiteA("CaseSwitchNilAndError", "nil\nerror\n");
});

test("case error on an any value matches only errors", async () => {
	await runIfaceProgramSuiteA("CaseAnyCaseError", "d other other\n");
});

test("a defined string type is distinct from string in a type switch", async () => {
	await runIfaceProgramSuiteA("CaseDefinedStrSwitch", "L string other\n");
});

test("a defined string type asserts to itself and not to string", async () => {
	await runIfaceProgramSuiteA(
		"CaseDefinedStrAssert",
		"L string\nfalse true q\n",
	);
});

test("a type parameter case matches the defined type it is instantiated with", async () => {
	await assertWasmProgramOutput(
		`package main


type Name string

func Kind[T any](v T) string {
	switch any(v).(type) {
	case string:
		return "str"
	case T:
		return "T"
	}
	return "other"
}

func Kind2[T any](v T) string {
	switch any(v).(type) {
	case T:
		return "T"
	case string:
		return "str"
	}
	return "other"
}

func main() {
	println(Kind[Name](Name("a")), Kind2[Name](Name("a")), Kind("a"))
}
`,
		"T T str\n",
	);
});

test("converting to a defined int8 type parameter wraps like Go", async () => {
	await runIfaceProgramSuiteA("CaseDefinedInt8Conv", "-126 130\n");
});

test("a qualified generic type converts and asserts in a wasm package", async () => {
	await runIfaceProgramSuiteA("CaseQualifiedGenericSeq", "true\n");
});

test("iter.Seq[int] assertion matches an iter.Seq[int] value only", async () => {
	await runIfaceProgramSuiteA("CaseIterSeqAssert", "true\nfalse\n");
});

test("a typed nil pointer in an error interface asserts to error and calls its method", async () => {
	await runIfaceProgramSuiteA("CaseTypedNilErrAssert", "true e\n");
});

test("a pointer-receiver method handles a nil receiver through an interface", async () => {
	await runIfaceProgramSuiteA("CaseNilPtrRecvIface", "-1\n");
});

test("a value method on a nil pointer through an interface panics catchably", async () => {
	await runIfaceProgramSuiteA(
		"CaseValMethodNilPtrPanic",
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

test("nil receivers work through an interface, a method value and a method expression", async () => {
	await runIfaceProgramSuiteA("CaseNilRecvValueExpr", "0 0 0\n");
});

const runIfaceAllSuiteA = lazyAllTargetsSuite(`package main

import (
	"errors"
	"fmt"
	"iter"
	"sort"
)

type MyErr struct{}

func (e *MyErr) Error() string { return "my" }

func retTyped() error { return (*MyErr)(nil) }

func CaseErrorsAsTypedNil() {
	var me *MyErr
	fmt.Println(errors.As(retTyped(), &me))
}

type NName interface{ Name() string }
type AName struct{ s string }

func (a *AName) Name() string { return a.s }

func CaseIfaceMethodValue() {
	var n NName = &AName{"a"}
	f := n.Name
	println(f())
}

func CaseNilPtrSliceInAny() {
	var p1, p2 *int
	var a1, a2 any = p1, p2
	println(a1 == a2)
	var q *string
	var a3 any = q
	println(a1 == a3)
	var s []int
	var a any = s
	_, ok := a.([]int)
	println(ok)
	_, ok = a.([]string)
	println(ok)
	v, _ := a.([]int)
	println(v == nil, len(v))
	switch a.(type) {
	case nil:
		println("nil")
	case []int:
		println("[]int")
	}
	var empty any
	_, ok = empty.([]int)
	println(ok)
}

type Name string

func (n Name) Hi() string { return "hi " + string(n) }

type Counter int

func (c *Counter) Inc() { *c++ }

type Incer interface{ Inc() }

func IsNil[T any](v T) bool { return any(v) == nil }

func Kind[T any](v T) string {
	switch any(v).(type) {
	case Name:
		return "Name"
	case *int:
		return "*int"
	case int:
		return "int"
	}
	return "other"
}

func Step[T Incer](p T) { p.Inc() }

func CaseAnyGenericBox() {
	var p *int
	println(IsNil(p), IsNil(Name("a")), IsNil(1))
	println(Kind(Name("a")), Kind(p), Kind(2), Kind("s"))
	c := Counter(5)
	Step(&c)
	println(c)
}

type Mer interface{ M() }
type Ver interface{ V() }
type Inner struct{}

func (*Inner) M() {}
func (Inner) V()  {}

type Mid struct{ Inner }
type Outer struct{ Mid }
type SSort struct{}

func (SSort) String() string { return "S" }

func kindSort(v any) string {
	switch v.(type) {
	case error:
		return "error"
	case fmt.Stringer:
		return "stringer"
	case sort.Interface:
		return "sorter"
	}
	return "other"
}

func CasePromotedPtrMethodSet() {
	var v any = Outer{}
	_, ok := v.(Mer)
	fmt.Println(ok)
	_, ok = v.(Ver)
	fmt.Println(ok)
	v = &Outer{}
	_, ok = v.(Mer)
	fmt.Println(ok)
	v = Mid{}
	_, ok = v.(Mer)
	fmt.Println(ok)
	v = Inner{}
	_, ok = v.(Mer)
	fmt.Println(ok)
	fmt.Println(kindSort(3), kindSort("s"), kindSort(SSort{}), kindSort(errors.New("e")), kindSort(nil))
}

type SSlice []int
type TSlice []string
type BSlice []byte

func kindSlice(v any) string {
	switch x := v.(type) {
	case SSlice:
		return fmt.Sprint("S", len(x))
	case TSlice:
		return "T"
	case BSlice:
		return "B"
	case []int:
		return fmt.Sprint("slice", len(x))
	case []byte:
		return "bytes"
	}
	return "other"
}

func CaseIterAndDefinedSliceAssert() {
	seq := func(yield func(int) bool) { yield(1) }
	var a any = seq
	_, ok := a.(iter.Seq[int])
	fmt.Println(ok)
	fmt.Println(kindSlice(SSlice{1}), kindSlice([]int{1, 2}), kindSlice(TSlice{"a"}), kindSlice(BSlice{1}), kindSlice([]byte{1}))
	switch any([]int{1}).(type) {
	case SSlice:
		fmt.Println("S")
	case []int:
		fmt.Println("slice")
	}
}

type IA interface{ M() }
type AA struct{}
type BB struct{}

func (*BB) M() {}

type CC struct{}

func (*CC) M() {}

type NN int

func tryPanic(f func()) {
	defer func() { fmt.Println(recover().(error).Error()) }()
	f()
}

func CaseAssertPanicMsg() {
	var a any = "s"
	tryPanic(func() { _ = a.(int) })
	a = nil
	tryPanic(func() { _ = a.(int) })
	tryPanic(func() { _ = a.(IA) })
	a = AA{}
	tryPanic(func() { _ = a.(BB) })
	tryPanic(func() { _ = a.(*AA) })
	tryPanic(func() { _ = a.(IA) })
	a = &AA{}
	tryPanic(func() { _ = a.(AA) })
	a = NN(3)
	tryPanic(func() { _ = a.(int) })
	a = 3.5
	tryPanic(func() { _ = a.(int) })
	a = []int{1}
	tryPanic(func() { _ = a.([]string) })
	var e error = errors.New("x")
	tryPanic(func() { _ = e.(IA) })
	var i IA = &BB{}
	tryPanic(func() { _ = i.(*CC) })
}

type AAmb struct{}

func (AAmb) M() {}

type BAmb struct{}

func (BAmb) M() {}

type CAmb struct {
	AAmb
	BAmb
}

func CaseAmbiguousPromotedMethod() {
	var v any = CAmb{}
	_, ok := v.(Mer)
	println(ok)
}

type InnerPtr struct{}

func (i *InnerPtr) M() { fmt.Println("inner") }

type POPtr struct{ *InnerPtr }

type InnerVal struct{}

func (i InnerVal) M() { fmt.Println("inner") }

type POVal struct{ InnerVal }

func CasePromotedNilPtrEmbed() {
	defer func() { fmt.Println(recover()) }()
	var v any = (*POPtr)(nil)
	v.(Mer).M()
}

func CasePromotedNilValEmbed() {
	defer func() { fmt.Println(recover()) }()
	var v any = (*POVal)(nil)
	v.(Mer).M()
}

func main() {}
`);

test("errors.As finds a typed nil pointer error", async () => {
	await runIfaceAllSuiteA("CaseErrorsAsTypedNil", "true\n");
});

test("interface dispatch on defined func and map types", async () => {
	await runIfaceProgramSuiteA("CaseDefinedFuncMapDispatch", "3 1\n");
});

test("a method value taken from an interface value binds its dynamic method", async () => {
	await runIfaceAllSuiteA("CaseIfaceMethodValue", "a\n");
});

test("Type switches tell apart slices of small integers, arrays of different lengths and a named string", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type Name string

func kind(v any) string {
	switch x := v.(type) {
	case []byte:
		return fmt.Sprint("bytes", len(x))
	case []bool:
		return fmt.Sprint("bools", len(x))
	case []rune:
		return fmt.Sprint("runes", len(x))
	case []uint32:
		return fmt.Sprint("u32s", len(x))
	case [3]int:
		return fmt.Sprint("a3", x[2])
	case [2]int:
		return fmt.Sprint("a2", x[1])
	case Name:
		return "name:" + string(x)
	}
	return "other"
}

func main() {
	var a any = []bool{true, false}
	_, isBytes := a.([]byte)
	b, isBools := a.([]bool)
	fmt.Println(kind([]byte("hi")), kind(a), kind([]rune("héé")), kind([]uint32{7}))
	fmt.Println(kind([3]int{1, 2, 3}), kind([2]int{4, 5}), kind(Name("n")), kind(1))
	fmt.Println(isBytes, isBools, len(b))
}
`,
		`bytes2 bools2 runes3 u32s1
a33 a25 name:n other
false true 2
`,
	);
});

section(
	"Dynamic types in any: typed nils, generics, promoted methods, defined types, panics",
);

test("a nil pointer or slice stored in any keeps its dynamic type", async () => {
	await runIfaceAllSuiteA(
		"CaseNilPtrSliceInAny",
		"true\nfalse\ntrue\nfalse\ntrue 0\n[]int\nfalse\n",
	);
});

test("any(v) inside a generic function boxes by the type argument", async () => {
	await runIfaceAllSuiteA(
		"CaseAnyGenericBox",
		"false false false\nName *int int other\n6\n",
	);
});

test("promoted pointer-receiver methods stay out of a struct value's method set and case fmt.Stringer checks String", async () => {
	await runIfaceAllSuiteA(
		"CasePromotedPtrMethodSet",
		"false\ntrue\ntrue\nfalse\nfalse\nother other stringer error other\n",
	);
});

test("iter.Seq and defined slice types differ from their unnamed forms in assertions", async () => {
	await runIfaceAllSuiteA(
		"CaseIterAndDefinedSliceAssert",
		"false\nS1 slice2 T B bytes\nslice\n",
	);
});

test("a defined func or slice type in any is not its unnamed form (wasm)", async () => {
	await assertWasmProgramOutput(
		`package main

import (
	"fmt"
	"iter"
)

type S []int

func main() {
	seq := func(yield func(int) bool) { yield(1) }
	var s iter.Seq[int] = seq
	var a any = s
	_, ok := a.(iter.Seq[int])
	fmt.Println(ok)
	_, ok = a.(func(func(int) bool))
	fmt.Println(ok)
	a = S(nil)
	_, ok = a.(S)
	fmt.Println(ok)
}
`,
		"true\nfalse\ntrue\n",
	);
});

test("a failed type assertion panics with Go's interface conversion message", async () => {
	await runIfaceAllSuiteA(
		"CaseAssertPanicMsg",
		"interface conversion: interface {} is string, not int\ninterface conversion: interface {} is nil, not int\ninterface conversion: interface is nil, not main.IA\ninterface conversion: interface {} is main.AA, not main.BB\ninterface conversion: interface {} is main.AA, not *main.AA\ninterface conversion: main.AA is not main.IA: missing method M\ninterface conversion: interface {} is *main.AA, not main.AA\ninterface conversion: interface {} is main.NN, not int\ninterface conversion: interface {} is float64, not int\ninterface conversion: interface {} is []int, not []string\ninterface conversion: *errors.errorString is not main.IA: missing method M\ninterface conversion: main.IA is *main.BB, not *main.CC\n",
	);
});

test("JS: a nil slice in any or interface{} compares equal to nil, a nil map, pointer or func does not", () => {
	const src = `
package main


type S struct{}

func main() {
	var s []int
	var m map[string]int
	var p *int
	var f func()
	var a1, a2, a3, a4 any = s, m, p, f
	var b1, b2, b3, b4 interface{} = s, m, p, f
	println(a1 == nil, a2 == nil, a3 == nil, a4 == nil)
	println(b1 == nil, b2 == nil, b3 == nil, b4 == nil)
	println(b1 != nil)
}
`;
	const { js, errors } = compile(src, { target: "js" });
	assertEqual(errors.length, 0);
	assertEqual(
		runJs(js),
		"true false false false\ntrue false false false\nfalse",
	);
});

section("Promoted methods in interface dispatch");

test("an ambiguous promoted method fails the assertion on every target", async () => {
	await runIfaceAllSuiteA("CaseAmbiguousPromotedMethod", "false\n");
});

for (const [name, fnName] of [
	["a pointer embed", "CasePromotedNilPtrEmbed"],
	["a value embed", "CasePromotedNilValEmbed"],
]) {
	test(`a promoted method call on a nil outer pointer through ${name} is a nil dereference`, async () => {
		await runIfaceAllSuiteA(
			fnName,
			"runtime error: invalid memory address or nil pointer dereference\n",
		);
	});
}

section("Methods promoted from embedded interfaces");

const runIfaceAllSuiteB = lazyAllTargetsSuite(`package main

import (
	"errors"
	"fmt"
)

type Mer interface{ M() }
type T struct{}

func (T) M() { println("T.M") }

type S struct{ Mer }

func CaseEmbedIfaceDirect() {
	var m Mer = S{T{}}
	m.M()
	S{T{}}.M()
	p := &S{T{}}
	p.M()
	var v any = S{T{}}
	_, ok := v.(Mer)
	println(ok)
	v.(Mer).M()
	v = &S{T{}}
	_, ok = v.(Mer)
	println(ok)
}

type W struct{ error }

func CaseEmbedErrorIface() {
	var e error = W{errors.New("x")}
	fmt.Println(e.Error())
	fmt.Println(W{errors.New("y")}.Error())
	fmt.Println(e)
}

type Adder interface {
	Add(a, b int) int
	Name() string
}

type Calc struct{ base int }

func (c Calc) Add(a, b int) int { return c.base + a + b }
func (c Calc) Name() string      { return "calc" }

type Wrapped struct{ Adder }
type Outer struct{ Wrapped }

func useAdder(a Adder) { println(a.Name(), a.Add(1, 2)) }

func CaseEmbedIfaceArgsResults() {
	w := Wrapped{Calc{10}}
	useAdder(w)
	println(w.Add(3, 4), w.Name())
	o := Outer{w}
	useAdder(o)
	println(o.Add(5, 6), o.Name())
}

func CaseNilEmbedIfaceMethod() {
	defer func() { fmt.Println(recover()) }()
	var m Mer = S{}
	m.M()
}

func CaseNilEmbedIfaceDirect() {
	defer func() { fmt.Println(recover()) }()
	S{}.M()
}

type VMer interface{ VM() }
type InnerE struct{}

func (i InnerE) VM() { fmt.Println("inner") }

type POE struct{ *InnerE }

type InnerF struct{ n int }

func (i InnerF) VM() { fmt.Println("inner") }

type POF struct{ *InnerF }
type PO2 struct{ POF }

func CaseNilEmbedPtrEmpty() {
	defer func() { fmt.Println(recover()) }()
	var v any = POE{}
	v.(VMer).VM()
}

func CaseNilEmbedPtrField() {
	defer func() { fmt.Println(recover()) }()
	var v any = POF{}
	v.(VMer).VM()
}

func CaseNilEmbedPtrTwoDown() {
	defer func() { fmt.Println(recover()) }()
	var v any = PO2{POF{}}
	v.(VMer).VM()
}

func CaseNonNilEmbedPtr() {
	var v any = POF{&InnerF{}}
	v.(VMer).VM()
	var w VMer = &POF{&InnerF{}}
	w.VM()
}

func main() {}
`);

test("an embedded interface's methods are called directly and through the interface", async () => {
	await runIfaceAllSuiteB(
		"CaseEmbedIfaceDirect",
		"T.M\nT.M\nT.M\ntrue\nT.M\ntrue\n",
	);
});

test("an embedded error interface gives the struct an Error method", async () => {
	await runIfaceAllSuiteB("CaseEmbedErrorIface", "x\ny\nx\n");
});

test("embedded interface methods keep their arguments and results", async () => {
	await runIfaceAllSuiteB(
		"CaseEmbedIfaceArgsResults",
		"calc 13\n17 calc\ncalc 13\n21 calc\n",
	);
});

test("a method promoted from a nil embedded interface is a nil dereference", async () => {
	await runIfaceAllSuiteB(
		"CaseNilEmbedIfaceMethod",
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

test("a method promoted through a nil embedded interface in a direct call is a nil dereference", async () => {
	await runIfaceAllSuiteB(
		"CaseNilEmbedIfaceDirect",
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

section("Value methods promoted through a nil embedded pointer");

for (const [name, fnName] of [
	["an empty Inner", "CaseNilEmbedPtrEmpty"],
	["an Inner with a field", "CaseNilEmbedPtrField"],
]) {
	test(`a value method through a nil embedded pointer to ${name} panics`, async () => {
		await runIfaceAllSuiteB(
			fnName,
			"runtime error: invalid memory address or nil pointer dereference\n",
		);
	});
}

test("a value method through a nil pointer two embeds down panics", async () => {
	await runIfaceAllSuiteB(
		"CaseNilEmbedPtrTwoDown",
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

test("a value method through a non-nil embedded pointer runs", async () => {
	await runIfaceAllSuiteB("CaseNonNilEmbedPtr", "inner\ninner\n");
});

test("Interface predicates terminate on a named placeholder registered in the type table", () => {
	const placeholder = { kind: "named", name: "L", underlying: null };
	const checker = { types: new Map([["L", placeholder]]) };
	assertEqual(isInterfaceType(placeholder, checker), false);
	assertEqual(isNonEmptyInterface(placeholder, checker), false);
});

section("Comparing a concrete value with an interface");

const runIfaceAllSuiteC = lazyAllTargetsSuite(`package main

func CaseConcreteIntEqAny() {
	var a int
	var b any
	println(a == b)
}

func CaseEqNeqBoxConcrete() {
	a := "x"
	var b any = "x"
	println(a == b)
	println(a != b)
	var arr any = [2]int{1, 2}
	println([2]int{1, 2} == arr)
	x := 1
	var p any = &x
	println(&x == p)
}

func CaseComplexEqIface() {
	var c complex64 = 1 + 2i
	var b any = c
	println(c == b, b == c, c != b, b != c)
	var d complex128 = 1 + 2i
	var e any = d
	println(d == e, e == d, d != e, e != d)
}

func CaseComplexDiffIface() {
	var d complex128 = 1 + 2i
	var e any = complex128(3 + 4i)
	println(d == e, e == d, d != e, e != d)
	var re any = complex128(1 + 3i)
	println(d == re, re != d)
	var n any = 1
	println(d == n, n == d, d != n)
	var s any = "x"
	println(d == s, s != d)
	var z any = complex64(1 + 2i)
	var c complex64 = 1 + 2i
	println(c == z, z != c)
}

func CaseComplexSwitchIface() {
	var d complex128 = 1 + 2i
	var e any = d
	switch d {
	case e:
		println("hit")
	default:
		println("miss")
	}
	e = complex128(5)
	switch d {
	case e:
		println("hit")
	default:
		println("miss")
	}
	e = 1
	switch d {
	case e:
		println("hit")
	default:
		println("miss")
	}
}

type ICmp interface{ M() int }
type TCmp int

func (t TCmp) M() int { return int(t) }

func CaseConcreteCmpNonEmpty() {
	var i ICmp = TCmp(3)
	t := TCmp(3)
	u := TCmp(4)
	println(t == i, i == t, u == i, i != u)
}

func CaseIfaceNilCmp() {
	var a any = 1
	var b any = 1
	var n any
	println(a == b, a == 1, 1 == a, a == nil, n == nil, n != nil)
}

func CaseSwitchIfaceCaseConcreteTag() {
	var b any = 2
	switch 2 {
	case b:
		println("hit")
	default:
		println("miss")
	}
	s := "x"
	var c any = "y"
	switch s {
	case c:
		println("hit")
	default:
		println("miss")
	}
}

func CaseSwitchIfaceFallthrough() {
	var b any = 2
	switch 2 {
	case b:
		println("hit")
		fallthrough
	case 3:
		println("next")
	}
}

func CaseSwitchIfaceTagConcreteCase() {
	var b any = 2
	switch b {
	case 2:
		println("hit")
	}
}

func main() {}
`);

test("a concrete int on the left of == with an interface is a valid comparison", async () => {
	await runIfaceAllSuiteC("CaseConcreteIntEqAny", "false\n");
});

test("== and != box the concrete side for strings, arrays, pointers and complex values", async () => {
	await runIfaceAllSuiteC("CaseEqNeqBoxConcrete", "true\nfalse\ntrue\ntrue\n");
});

test("a complex value compares with an interface holding it", async () => {
	await runIfaceAllSuiteC(
		"CaseComplexEqIface",
		"true true false false\ntrue true false false\n",
	);
});

test("a complex value differs from an interface holding another value", async () => {
	await runIfaceAllSuiteC(
		"CaseComplexDiffIface",
		"false false true true\nfalse true\nfalse false true\nfalse true\ntrue false\n",
	);
});

test("a complex switch tag matches an interface case by type and value", async () => {
	await runIfaceAllSuiteC("CaseComplexSwitchIface", "hit\nmiss\nmiss\n");
});

test("a complex64 and a complex128 holding the same parts differ in an interface on wasm", async () => {
	await assertWasmProgramOutput(
		`package main


func main() {
	var a complex64 = 1 + 2i
	var b any = complex128(1 + 2i)
	println(a == b, b == a, a != b)
	var c complex128 = 1 + 2i
	var d any = complex64(1 + 2i)
	println(c == d, d == c, c != d)
}
`,
		"false false true\nfalse false true\n",
	);
});

test("a concrete value compares with a non-empty interface on either side", async () => {
	await runIfaceAllSuiteC("CaseConcreteCmpNonEmpty", "true true false true\n");
});

test("a struct compares with an interface holding it on wasm", async () => {
	await assertWasmProgramOutput(
		`package main


type S struct{ A int }

type I interface{}

func main() {
	s := S{1}
	var i I = S{1}
	var e any = S{2}
	println(s == i, s == e, i == s, s != e)
}
`,
		"true false true true\n",
	);
});

test("comparisons between interfaces and with nil are unchanged", async () => {
	await runIfaceAllSuiteC(
		"CaseIfaceNilCmp",
		"true true true false true false\n",
	);
});

section("Switch case values that are interfaces");

test("a switch case of interface type matches a concrete tag", async () => {
	await runIfaceAllSuiteC("CaseSwitchIfaceCaseConcreteTag", "hit\nmiss\n");
});

test("a switch case of interface type matches through fallthrough", async () => {
	await runIfaceAllSuiteC("CaseSwitchIfaceFallthrough", "hit\nnext\n");
});

test("a switch case of interface type works without fmt", async () => {
	await assertAllTargetsOutput(
		`package main

func main() {
	var b any = 2
	switch 2 {
	case b:
	default:
		panic("miss")
	}
}
`,
		"",
	);
});

test("a switch case of a non-empty interface type matches a struct tag on wasm", async () => {
	await assertWasmProgramOutput(
		`package main


type I interface{}

type S struct{ A int }

func main() {
	s := S{1}
	var i I = S{1}
	switch s {
	case i:
		println("hit")
	}
}
`,
		"hit\n",
	);
});

test("a switch with an interface tag and concrete cases is unchanged", async () => {
	await runIfaceAllSuiteC("CaseSwitchIfaceTagConcreteCase", "hit\n");
});

section("Method calls on anonymous-interface fields");

const fieldCallCases = [
	[
		"a field of an anonymous struct",
		"CaseFieldAnonStruct",
		"\tv := struct{ X interface{ M() int } }{A{}}\n\tfmt.Println(v.X.M())",
	],
	[
		"a field of a named struct",
		"CaseFieldNamedStruct",
		"\tb := BoxNamed{X: A{}}\n\tfmt.Println(b.X.M())",
	],
	[
		"a field through a pointer",
		"CaseFieldPtr",
		"\tp := &boxPtr{A{}}\n\tfmt.Println(p.X.M())",
	],
	[
		"a field of a package var",
		"CaseFieldPkgVar",
		"\tfmt.Println(pkgFieldV.X.M())",
	],
	[
		"a field of a generic struct",
		"CaseFieldGenericStruct",
		"\tb := BoxGen[interface{ M() int }]{A{}}\n\tfmt.Println(b.V.M())",
	],
	[
		"a field of a composite literal (control)",
		"CaseFieldCompLit",
		"\tfmt.Println(BoxNamed{X: A{}}.X.M())",
	],
	[
		"a chained field (control)",
		"CaseFieldChained",
		"\to := OutChain{InChain{A{}}}\n\tfmt.Println(o.I.X.M())",
	],
	[
		"an indexed element (control)",
		"CaseFieldIndexed",
		"\txs := []interface{ M() int }{A{}}\n\tfmt.Println(xs[0].M())",
	],
	[
		"a method value (control)",
		"CaseFieldMethodVal",
		"\tv := struct{ X interface{ M() int } }{A{}}\n\tf := v.X.M\n\tfmt.Println(f())",
	],
	[
		"a named interface field (control)",
		"CaseFieldNamedIface",
		"\tv := struct{ X INamed }{A{}}\n\tfmt.Println(v.X.M())",
	],
];

const runFieldCallSuite = lazyProgramSuite(`package main

import "fmt"

type A struct{}

func (A) M() int { return 9 }

type BoxNamed struct{ X interface{ M() int } }
type boxPtr struct{ X interface{ M() int } }

var pkgFieldV = struct{ X interface{ M() int } }{A{}}

type BoxGen[T any] struct{ V T }
type InChain struct{ X interface{ M() int } }
type OutChain struct{ I InChain }
type INamed interface{ M() int }

${fieldCallCases
	.map(
		([, fnName, body]) => `func ${fnName}() {
${body}
}`,
	)
	.join("\n\n")}

func main() {}
`);

for (const [name, fnName] of fieldCallCases) {
	test(`method call on ${name}`, async () => {
		await runFieldCallSuite(fnName, "9\n");
	});
}

test("method call on a field of a local named fmt (control)", async () => {
	await assertProgramOutput(
		`package main

type A struct{}

func (A) M() int { return 9 }

func main() {
	fmt := struct{ X interface{ M() int } }{A{}}
	println(fmt.X.M())
}
`,
		"9\n",
	);
});
