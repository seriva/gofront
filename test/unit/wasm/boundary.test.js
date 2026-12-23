// test/unit/wasm/boundary.test.js
// Phase 5a/5b: JS <-> WASM boundary (values, slices, handles) and
// Phase 5c: single app.wasm linking through the compiler pipeline.

import * as boundaryModule from "../../../src/backend/wasm/boundary.js";
import { CompileError, InternalCompilerError } from "../../../src/compiler.js";
import {
	assert,
	assertEqual,
	assertProgramOutput,
	assertThrows,
	assertWasmProgramOutput,
	compileHybridProject,
	lazyHybridProjectSuite,
	section,
	test,
} from "../helpers.js";

const MATHX_BOTH = `//gofront:target both
package mathx

type Vec3 struct {
	X float64
	Y float64
	Z float64
}

func (v Vec3) Add(o Vec3) Vec3 {
	return Vec3{v.X + o.X, v.Y + o.Y, v.Z + o.Z}
}

func Dot(a, b Vec3) float64 {
	return a.X*b.X + a.Y*b.Y + a.Z*b.Z
}
`;

const PHYSICS_WASM = `//gofront:target wasm
package physics

import "../mathx"

const Gravity = 9.81
const MaxBodies = 64

type Body struct {
	Pos  mathx.Vec3
	Vel  mathx.Vec3
	Mass float64
}

func NewBody(pos mathx.Vec3, mass float64) *Body {
	return &Body{Pos: pos, Mass: mass}
}

func (b *Body) Step(dt float64) {
	b.Pos.X += b.Vel.X * dt
	b.Pos.Y += b.Vel.Y * dt
	b.Pos.Z += b.Vel.Z * dt
}

func (b *Body) Kick(v mathx.Vec3) {
	b.Vel = b.Vel.Add(v)
}

func (b Body) Speed2() float64 {
	return mathx.Dot(b.Vel, b.Vel)
}

func Energy(b *Body) float64 {
	return 0.5 * b.Mass * mathx.Dot(b.Vel, b.Vel)
}

func Translate(v *mathx.Vec3, d mathx.Vec3) {
	v.X += d.X
	v.Y += d.Y
	v.Z += d.Z
}

func Same(a, b *Body) bool {
	return a == b
}
`;

section("WASM Boundary — hybrid project linking (5c)");

const runPhysicsSuite = lazyHybridProjectSuite(
	{
		"mathx/vec.go": MATHX_BOTH,
		"physics/body.go": PHYSICS_WASM,
		"bag/bag.go": `//gofront:target wasm
package bag

type Bag struct {
	Tags []int
	Grid [2]int
}

func NewBag() *Bag { return &Bag{Tags: []int{1, 2}, Grid: [2]int{3, 4}} }
func (b *Bag) Sum() int { return b.Tags[0] + b.Tags[1] + b.Grid[0] + b.Grid[1] }
`,
		"main.go": `package main

import (
	"./bag"
	"./mathx"
	"./physics"
)

var World = physics.NewBody(mathx.Vec3{}, 1)

func CaseLink() {
	b := physics.NewBody(mathx.Vec3{X: 1}, 2)
	b.Kick(mathx.Vec3{X: 3, Y: 4, Z: 0})
	b.Step(0.5)
	println(b.Pos.X, b.Pos.Y, physics.Energy(b))
	v := mathx.Vec3{X: 1, Y: 1, Z: 1}
	physics.Translate(&v, mathx.Vec3{X: 1, Y: 2, Z: 3})
	println(v.X, v.Y, v.Z)
}

func CaseBothStruct() {
	v := mathx.Vec3{X: 1, Y: 1, Z: 1}
	physics.Translate(&v, mathx.Vec3{X: 1, Y: 2, Z: 3})
	println(v.X, v.Y, v.Z)
}

func CaseHandles() {
	w := World
	println(w == World, physics.Same(w, World))
}

func CaseAggregateViews() {
	b := physics.NewBody(mathx.Vec3{}, 1)
	b.Pos.X = 5
	b.Pos.X += 1
	println(b.Pos.X)
	g := bag.NewBag()
	g.Tags[0] = 9
	g.Grid[1] = 40
	println(g.Sum())
}

func CaseConsts() {
	println(physics.Gravity, physics.MaxBodies)
}

func main() {}
`,
	},
	{
		exports: [
			"Vec3",
			"Translate",
			"Dot",
			"Body",
			"NewBody",
			"Same",
			"Energy",
			"Gravity",
			"MaxBodies",
			"NewBag",
			"CaseLink",
			"CaseBothStruct",
			"CaseHandles",
			"CaseAggregateViews",
			"CaseConsts",
		],
	},
);

test("hybrid project links one app.wasm and splices the facade into app.js", async () => {
	const res = await runPhysicsSuite("CaseLink");
	assert(res.wasm instanceof Uint8Array, "expected linked wasm bytes");
	assert(res.wasm.length > 0, "wasm should not be empty");
	assert(!res.js.includes("__GOFRONT_WASM_UNIT"), "marker must be replaced");
	assert(res.js.includes("await __gfw_load("), "facade must load app.wasm");
	assertEqual(res.lines.join("\n"), "2.5 2 25\n2 3 4");
});

test("JS-only project emits no wasm", async () => {
	const res = await compileHybridProject({
		"main.go": `package main

func main() { println("plain") }
`,
	});
	assertEqual(res.wasm, null);
	assertEqual(res.lines.join("\n"), "plain");
});

test("both-only project emits no wasm (JS copy is used)", async () => {
	const res = await compileHybridProject({
		"mathx/vec.go": MATHX_BOTH,
		"main.go": `package main

import "./mathx"

func main() { println(mathx.Dot(mathx.Vec3{X: 1, Y: 2}, mathx.Vec3{X: 3, Y: 4})) }
`,
	});
	assertEqual(res.wasm, null);
	assertEqual(res.lines.join("\n"), "11");
});

section("WASM Boundary v1 — primitives (5a)");

const PRIMS_WASM = `//gofront:target wasm
package prims

func AddInt(a, b int) int { return a + b }
func AddI32(a, b int32) int32 { return a + b }
func Negate(b bool) bool { return !b }
func Half(f float64) float64 { return f / 2 }
func HalfF32(f float32) float32 { return f / 2 }
func Greet(name string) string { return "hi " + name }
func Byte(b byte) byte { return b + 1 }
func Big() int64 { return 1 << 53 }
func Divmod(a, b int) (int, int) { return a / b, a % b }
func Fail() { panic("kaboom") }
func Echo(v any) any { return v }
`;

const runPrimsSuite = lazyHybridProjectSuite(
	{
		"prims/prims.go": PRIMS_WASM,
		"inc/inc.go": `//gofront:target wasm
package inc

func Inc(x int64) int64 { return x + 1 }
`,
		"counter/counter.go": `//gofront:target wasm
package counter

type Counter struct{ N int }

func New(n int) *Counter { return &Counter{N: n} }
func (c *Counter) Add(d int) int { c.N += d; return c.N }
func (c *Counter) Set(i int, v float32) float32 { c.N = i; return v * 2 }
`,
		"main.go": `package main

import (
	"fmt"
	"./counter"
	"./inc"
	"./prims"
)

func CasePrimitives() {
	println(prims.AddInt(2, 3), prims.Negate(true), prims.Half(5), prims.Greet("bob"))
	println(prims.AddI32(2147483647, 1), prims.Byte(255), prims.HalfF32(1))
	q, r := prims.Divmod(7, 2)
	println(q, r)
}

func CaseInc() {
	var v int64 = 1 << 60
	fmt.Println(inc.Inc(v))
}

func CaseCounter() {
	println(counter.New(1).Add(2))
}

func main() {}
`,
	},
	{
		exports: [
			"AddInt",
			"Negate",
			"Half",
			"Greet",
			"Byte",
			"Divmod",
			"Echo",
			"Big",
			"Fail",
			"Inc",
			"New",
			"CasePrimitives",
			"CaseInc",
			"CaseCounter",
		],
	},
);

test("primitives round-trip and match JS semantics", async () => {
	const res = await runPrimsSuite("CasePrimitives");
	assertEqual(res.lines[0], "5 false 2.5 hi bob");
	assertEqual(res.lines[1], "-2147483648 0 0.5");
	assertEqual(res.lines[2], "3 1");
	// Direct facade calls: Numbers in, Numbers out (no BigInt leaks).
	assertEqual(res.mod.AddInt(40, 2), 42);
	assertEqual(typeof res.mod.AddInt(1, 1), "number");
	assertEqual(res.mod.Negate(false), true);
	assertEqual(res.mod.Greet("x"), "hi x");
	assertEqual(res.mod.Byte(1), 2);
	const [q, r] = res.mod.Divmod(9, 4);
	assertEqual(q, 2);
	assertEqual(r, 1);
	assertEqual(res.mod.Echo("same"), "same");
});

test("int64 beyond the safe JS range crosses boundary as BigInt", async () => {
	const res = await runPrimsSuite();
	assertEqual(res.mod.Big(), 1n << 53n);
});

test("wasm package exporting func Inc(x int64) int64 crosses 64-bit BigInt", async () => {
	const res = await runPrimsSuite("CaseInc");
	assertEqual(res.lines.join("\n"), "1152921504606846977");
	assertEqual(res.mod.Inc(1n << 60n), 1152921504606846977n);
});

test("wasm panic surfaces as a JS Error with the Go message", async () => {
	const res = await runPrimsSuite();
	let caught = null;
	try {
		res.mod.Fail();
	} catch (e) {
		caught = e;
	}
	assert(caught instanceof Error, "expected a plain Error");
	assertEqual(caught.message, "kaboom");
});

test("handle methods with int params/results take Numbers, not BigInts", async () => {
	const res = await runPrimsSuite("CaseCounter");
	assertEqual(res.lines[0], "3");
	const c = res.mod.New(5);
	assertEqual(c.Add(7), 12);
	assertEqual(typeof c.Add(0), "number");
	assertEqual(c.Set(3, 1.5), 3);
	assertEqual(c.N, 3);
});

section("JS <-> WASM boundary — `any` scalars cross both ways (Phase 5)");

// The crossing table (Task 5.1/5.2): a value of type `any` crossing the
// `wasm` facade keeps its Go type.  JS-side dynamic-type rule: an
// integer-valued `number` is `int`, any other `number` is `float64`, a
// `boolean` is `bool`, a `bigint` is `int64`, a `string` is `string`, and
// `null`/`undefined` is nil.
const ANY_SCALARS_WASM = `//gofront:target wasm
package w

func Kind(a any) string {
	switch a.(type) {
	case int:
		return "int"
	case float64:
		return "float64"
	case string:
		return "string"
	case bool:
		return "bool"
	case int64:
		return "int64"
	case nil:
		return "nil"
	}
	return "other"
}

func FromI(a any) int { return a.(int) }

func Out(i int) any {
	switch i {
	case 0:
		return 7
	case 1:
		return "s"
	}
	return 2.5
}

func Echo(x any) any { return x }
`;

const runAnyScalarsSuite = lazyHybridProjectSuite(
	{
		"w/w.go": ANY_SCALARS_WASM,
		"main.go": `package main

import (
	"./w"
	"fmt"
)

func KindAll() {
	println(w.Kind(5), w.Kind(2.5), w.Kind(true), w.Kind(int64(7)), w.Kind("x"), w.Kind(nil))
}

func FromAll() {
	println(w.FromI(5))
}

func OutAll() {
	a := w.Out(0)
	b := w.Out(1)
	c := w.Out(2)
	fmt.Println(a, b, c)
	_, ok := a.(int)
	fmt.Println(ok)
}

func EchoAll() {
	fmt.Println(w.Echo(5), w.Echo(2.5), w.Echo(true), w.Echo("q"))
	fmt.Println(
		fmt.Sprintf("%T", w.Echo(5)),
		fmt.Sprintf("%T", w.Echo(2.5)),
		fmt.Sprintf("%T", w.Echo(true)),
		fmt.Sprintf("%T", w.Echo("q")),
	)
}
`,
	},
	{ exports: ["KindAll", "FromAll", "OutAll", "EchoAll"] },
);

test("JS scalars cross into wasm with their Go dynamic types", async () => {
	const res = await runAnyScalarsSuite("KindAll");
	assertEqual(res.lines[0], "int float64 bool int64 string nil");
});

test("a JS int crossing as any asserts back as int", async () => {
	const res = await runAnyScalarsSuite("FromAll");
	assertEqual(res.lines[0], "5");
});

test("wasm scalars cross back to JS as the values they hold", async () => {
	const res = await runAnyScalarsSuite("OutAll");
	assertEqual(res.lines[0], "7 s 2.5");
	assertEqual(res.lines[1], "true");
});

test("Echo round-trips int, float64, bool and string", async () => {
	const res = await runAnyScalarsSuite("EchoAll");
	assertEqual(res.lines[0], "5 2.5 true q");
	assertEqual(res.lines[1], "int float64 bool string");
});

section("WASM Boundary v1 — struct values from both packages (5a)");

test("both-struct values cross by copy; *T params write back", async () => {
	const res = await runPhysicsSuite("CaseBothStruct");
	assertEqual(res.lines[0], "2 3 4");
	// The both-struct JS class is the plain JS copy, not a handle.
	const a = new res.mod.Vec3(1, 2, 3);
	assertEqual(a.__ref, undefined);
	res.mod.Translate(a, new res.mod.Vec3(10, 20, 30));
	assertEqual(a.X, 11);
	assertEqual(a.Y, 22);
	assertEqual(a.Z, 33);
	// Dot is a both function: JS copy answers directly.
	assertEqual(res.mod.Dot(a, new res.mod.Vec3(1, 0, 0)), 11);
});

test("struct passing across the boundary matches JS-only results", async () => {
	const files = {
		"mathx/vec.go": MATHX_BOTH,
		"main.go": `package main

import (
	"./mathx"
	"./geo"
)

func main() {
	a := mathx.Vec3{X: 1, Y: 2, Z: 3}
	b := mathx.Vec3{X: -4, Y: 0.5, Z: 2}
	c := geo.Mix(a, b, 0.25)
	println(c.X, c.Y, c.Z, geo.Len2(c))
}
`,
	};
	const GEO = `package geo

import "../mathx"

func Mix(a, b mathx.Vec3, t float64) mathx.Vec3 {
	return mathx.Vec3{a.X + (b.X-a.X)*t, a.Y + (b.Y-a.Y)*t, a.Z + (b.Z-a.Z)*t}
}

func Len2(v mathx.Vec3) float64 { return mathx.Dot(v, v) }
`;
	const jsOnly = await compileHybridProject({ ...files, "geo/geo.go": GEO });
	const hybrid = await compileHybridProject({
		...files,
		"geo/geo.go": `//gofront:target wasm\n${GEO}`,
	});
	assertEqual(jsOnly.wasm, null);
	assert(hybrid.wasm, "hybrid build must link wasm");
	assertEqual(hybrid.lines.join("\n"), jsOnly.lines.join("\n"));
});

section("WASM Boundary v1 — opaque handles (5b)");

test("wasm-package structs are opaque handles with stable identity", async () => {
	const res = await runPhysicsSuite("CaseHandles");
	assertEqual(res.lines[0], "true true");
	const b = res.mod.NewBody(new res.mod.Vec3(1, 2, 3), 4);
	assert(b instanceof res.mod.Body, "NewBody returns a Body handle");
	assert(b.__ref !== undefined, "handle wraps a wasm ref");
	// Same wasm ref returned again resolves to the same JS wrapper.
	assertEqual(res.mod.Body.__wrap(b.__ref), b);
	assertEqual(res.mod.Same(b, b), true);
	assertEqual(res.mod.Same(b, res.mod.NewBody(new res.mod.Vec3(), 1)), false);
	// Field access goes through accessors; nested both-struct copies out.
	assertEqual(b.Mass, 4);
	assertEqual(b.Pos.Z, 3);
	b.Mass = 10;
	b.Kick(new res.mod.Vec3(1, 0, 0));
	assertEqual(res.mod.Energy(b), 5);
	assertEqual(b.Speed2(), 1);
	// `new Body(...)` from JS constructs inside wasm.
	const c = new res.mod.Body(new res.mod.Vec3(0, 0, 1), new res.mod.Vec3(), 2);
	assertEqual(c.Pos.Z, 1);
	assertEqual(c.Mass, 2);
	// Constructor also accepts the positional defaults.
	const d = new res.mod.Body();
	assertEqual(d.Mass, 0);
});

test("aggregate fields read through a handle are live views into wasm", async () => {
	const res = await runPhysicsSuite("CaseAggregateViews");
	// Go code inside wasm packages already behaves like Go.
	assertEqual(res.lines.join("\n"), "6\n54");
	// The JS side must observe the same semantics through a handle.
	const b = res.mod.NewBody(new res.mod.Vec3(), 1);
	b.Pos.X = 5;
	b.Pos.X += 1;
	assertEqual(b.Pos.X, 6);
	assert(b.Pos instanceof res.mod.Vec3, "nested view keeps the JS class");
	const g = res.mod.NewBag();
	g.Tags[0] = 9;
	g.Grid[1] = 40;
	assertEqual(g.Sum(), 54);
	assertEqual(g.Tags.length, 2);
	assertEqual(JSON.stringify([...g.Tags]), "[9,2]");
	assertEqual(JSON.stringify(Array.from(g.Grid)), "[3,40]");
});

test("wasm-package consts are exposed to JS", async () => {
	const res = await runPhysicsSuite("CaseConsts");
	assertEqual(res.lines[0], "9.81 64");
	assertEqual(res.mod.Gravity, 9.81);
	assertEqual(res.mod.MaxBodies, 64);
});

section("WASM Boundary v1 — slices, arrays and callbacks (5b)");

const COLL_WASM = `//gofront:target wasm
package coll

type Pt struct {
	X int
	Y int
}

func Sum(xs []int) int {
	t := 0
	for _, x := range xs {
		t += x
	}
	return t
}

func Doubled(xs []float64) []float64 {
	out := make([]float64, len(xs))
	for i, x := range xs {
		out[i] = x * 2
	}
	return out
}

func Join(parts []string) string {
	s := ""
	for _, p := range parts {
		s += p
	}
	return s
}

func Flags() []bool { return []bool{true, false, true} }

func Centroid(pts []*Pt) Pt {
	c := Pt{}
	for _, p := range pts {
		c.X += p.X
		c.Y += p.Y
	}
	return c
}

func Fill(n int) [3]int { return [3]int{n, n, n} }

func Apply(f func(int) int, x int) int { return f(x) }

func Each(xs []int, f func(int)) {
	for _, x := range xs {
		f(x)
	}
}

func Adder(n int) func(int) int {
	return func(x int) int { return x + n }
}
`;

const runCollSuite = lazyHybridProjectSuite(
	{
		"coll/coll.go": COLL_WASM,
		"main.go": `package main

import "./coll"

func CaseSlices() {
	println(coll.Sum([]int{1, 2, 3}), coll.Join([]string{"a", "b"}))
	d := coll.Doubled([]float64{1.5, 2})
	println(len(d), d[0], d[1])
	f := coll.Flags()
	println(f[0], f[1], f[2])
}

func CaseSliceViews() {
	xs := []int{1, 2, 3, 4}
	fs := []float64{1, 2, 3}
	ss := []string{"a", "b", "c"}
	d := coll.Doubled(fs[1:])
	println(coll.Sum(xs[1:3]), coll.Sum(xs[:0]), len(d), d[0], d[1], coll.Join(ss[1:]))
}

func CaseCallbacks() {
	println(coll.Apply(func(x int) int { return x * 10 }, 4))
	add := coll.Adder(5)
	println(add(1), add(2))
	coll.Each([]int{1, 2}, func(x int) { println("got", x) })
}

func main() {}
`,
	},
	{
		exports: [
			"Sum",
			"Doubled",
			"Join",
			"Flags",
			"Fill",
			"Centroid",
			"Pt",
			"Apply",
			"Adder",
			"Each",
			"CaseSlices",
			"CaseSliceViews",
			"CaseCallbacks",
		],
	},
);

test("slices copy element-wise in both directions", async () => {
	const res = await runCollSuite("CaseSlices");
	assertEqual(res.lines.join("\n"), "6 ab\n2 3 4\ntrue false true");
	assertEqual(res.mod.Sum([10, 20, 12]), 42);
	assertEqual(res.mod.Sum(new Int32Array([1, 2, 3])), 6);
	assertEqual(res.mod.Sum(null), 0);
	assertEqual(
		JSON.stringify(res.mod.Doubled(new Float64Array([1, 2]))),
		"[2,4]",
	);
	assertEqual(JSON.stringify(res.mod.Fill(7)), "[7,7,7]");
	const c = res.mod.Centroid([new res.mod.Pt(1, 2), new res.mod.Pt(3, 4)]);
	assertEqual(c.X, 4);
	assertEqual(c.Y, 6);
});

test("JS slice views cross into wasm element-wise (Task 0.20)", async () => {
	const res = await runCollSuite("CaseSliceViews");
	assertEqual(res.lines.join("\n"), "5 0 2 4 6 bc");
});

test("func values cross as callbacks in both directions", async () => {
	const res = await runCollSuite("CaseCallbacks");
	assertEqual(res.lines.join("\n"), "40\n6 7\ngot 1\ngot 2");
	assertEqual(
		res.mod.Apply((x) => x + 1, 41),
		42,
	);
	const seen = [];
	res.mod.Each([3, 4], (x) => seen.push(x));
	assertEqual(seen.join(","), "3,4");
	const add = res.mod.Adder(100);
	assertEqual(add(1), 101);
});

section("WASM Boundary v1 — unsupported types are rejected (planned)");

async function expectBoundaryError(wasmSrc, what) {
	await expectCompileError(
		{
			"pkg/pkg.go": `//gofront:target wasm\npackage pkg\n${wasmSrc}`,
			"main.go": `package main

import "./pkg"

func main() { pkg.Touch() }
`,
		},
		`${what} is not yet supported across the wasm boundary (planned)`,
	);
}

async function expectCompileError(files, expected) {
	let msg = "";
	let err = null;
	try {
		await compileHybridProject(files);
	} catch (e) {
		err = e;
		msg = e.message;
	}
	assert(
		err instanceof CompileError && !(err instanceof InternalCompilerError),
		`expected a user CompileError, got ${err?.name}: ${msg}`,
	);
	assert(
		!msg.includes("internal compiler error"),
		`a user diagnostic must not be reported as an internal error: ${msg}`,
	);
	assert(
		msg.includes(expected),
		`expected error containing ${JSON.stringify(expected)}\ngot: ${JSON.stringify(msg)}`,
	);
}

test("maps with unsupported keys are rejected at the boundary", () =>
	expectBoundaryError(
		`func Touch() {}
func Lookup(m map[struct{ X int }]int) {}`,
		"map with unsupported key type 'anon_struct'",
	));

test("interface methods with unsupported signatures are rejected at the boundary", () =>
	expectBoundaryError(
		`type BadIface interface { Bad() map[struct{ X int }]int }
func Touch() {}
func Use(b BadIface) {}`,
		"map with unsupported key type 'anon_struct' (in method BadIface.Bad)",
	));

test("exported struct fields with unsupported types are rejected at the boundary", () =>
	expectBoundaryError(
		`type Cfg struct { Bad map[struct{ X int }]int }
func Touch() {}`,
		"map with unsupported key type 'anon_struct'",
	));

section("WASM Boundary v2 — Phase 2 types (Task H6.2)");

const runPhase2ASuite = lazyHybridProjectSuite(
	{
		"errpkg/errpkg.go": `//gofront:target wasm
package errpkg
import "errors"

var ErrStatic = errors.New("static error")

func MakeErr(msg string) error {
	if msg == "" { return nil }
	return errors.New(msg)
}

func GetStatic() error { return ErrStatic }

func CheckStatic(err error) bool {
	return errors.Is(err, ErrStatic)
}
`,
		"mappkg/mappkg.go": `//gofront:target wasm
package mappkg

var Storage = make(map[string]int)

func SetVal(k string, v int) {
	Storage[k] = v
}

func GetStorage() map[string]int {
	return Storage
}

func OrderedMap() map[string]int {
	m := make(map[string]int)
	m["alpha"] = 1
	m["beta"] = 2
	m["gamma"] = 3
	return m
}

func SumMap(m map[string]int) int {
	total := 0
	for _, v := range m {
		total += v
	}
	return total
}
`,
		"mapproj/mapproj.go": `//gofront:target wasm
package mapproj

func Strs() map[string]int {
	return map[string]int{"a": 1, "b": 2, "c": 3}
}

func Ints() map[int64]string {
	return map[int64]string{10: "x", 20: "y"}
}

func Empty() map[string]int {
	return map[string]int{}
}

func Nil() map[string]int {
	return nil
}
`,
		"ptrpkg/ptrpkg.go": `//gofront:target wasm
package ptrpkg

func Inc(p *int) {
	*p++
}

func Scale(p *float64, f float64) {
	*p *= f
}

func Trap(p *int, shouldTrap bool) {
	if shouldTrap {
		panic("kaboom")
	}
	*p += 50
}
`,
		"constpkg/constpkg.go": `//gofront:target wasm
package constpkg

const (
	Base = 10
	Multiplier = 3
	Derived = Base * Multiplier
	Str = "hello" + " " + "world"
)
func Touch() {}
`,
		"main.go": `package main
import "./errpkg"
import "./mappkg"
import "./mapproj"
import "./ptrpkg"
import "./constpkg"
func main() {
	_ = errpkg.MakeErr
	_ = mappkg.OrderedMap
	_ = mapproj.Strs
	_ = ptrpkg.Inc
	constpkg.Touch()
}
`,
	},
	{
		exports: [
			"MakeErr",
			"GetStatic",
			"CheckStatic",
			"SetVal",
			"GetStorage",
			"OrderedMap",
			"SumMap",
			"Strs",
			"Ints",
			"Empty",
			"Nil",
			"Inc",
			"Scale",
			"Trap",
			"Base",
			"Multiplier",
			"Derived",
			"Str",
		],
	},
);

const runPhase2BSuite = lazyHybridProjectSuite(
	{
		"anonpkg/anonpkg.go": `//gofront:target wasm
package anonpkg

func Swap(p struct{ A int; B string }) struct{ A int; B string } {
	return struct{ A int; B string }{ A: p.A * 2, B: p.B + "!" }
}

func Mutate(p *struct{ Count int }) {
	p.Count += 10
}
`,
		"embpkg/embpkg.go": `//gofront:target wasm
package embpkg

type P struct{ N int }

func Make() struct {
	P
	M int
} {
	return struct {
		P
		M int
	}{P: P{5}, M: 6}
}
`,
		"pkg1/pkg1.go": `//gofront:target wasm
package pkg1

type item1 struct { V float64 }
func (i *item1) Val() float64 { return i.V }
func GetIface1(v float64) interface{ Val() float64 } { return &item1{V: v} }
func ConsumeVal(s interface{ Val() float64 }) float64 { return s.Val() }
`,
		"pkg2/pkg2.go": `//gofront:target wasm
package pkg2

type item2 struct { V float64 }
func (i *item2) Val() float64 { return i.V }
func GetIface2(v float64) interface{ Val() float64 } { return &item2{V: v} }
`,
		"anonpkg2/anonpkg2.go": `//gofront:target wasm
package anonpkg2

func UseInt(p struct{ Val int32 }) int32 {
	return p.Val + 1
}

func UseBool(p struct{ Val bool }) bool {
	return !p.Val
}
`,
		"constpkg2/constpkg2.go": `//gofront:target wasm
package constpkg2

const (
	BigLit = 9007199254740993
	BigFolded = 1 << 62
)
func Touch2() {}
`,
		"main.go": `package main
import "./anonpkg"
import "./embpkg"
import "./pkg1"
import "./pkg2"
import "./anonpkg2"
import "./constpkg2"
func main() {
	_ = anonpkg.Swap
	_ = embpkg.Make
	_ = pkg1.GetIface1
	_ = pkg2.GetIface2
	_ = anonpkg2.UseInt
	_ = anonpkg2.UseBool
	constpkg2.Touch2()
}
`,
	},
	{
		exports: [
			"Swap",
			"Mutate",
			"Make",
			"GetIface1",
			"GetIface2",
			"ConsumeVal",
			"UseInt",
			"UseBool",
			"BigLit",
			"BigFolded",
		],
	},
);

test("error crossing the boundary preserves identity and message", async () => {
	const res = await runPhase2ASuite();

	assertEqual(res.mod.MakeErr(""), null);
	const err = res.mod.MakeErr("boom");
	assert(err instanceof Error, "must be Error instance");
	assertEqual(err.message, "boom");
	assert(err.__ref !== undefined, "must have __ref");

	const stat = res.mod.GetStatic();
	assertEqual(stat.message, "static error");
	assertEqual(res.mod.CheckStatic(stat), true);
	assertEqual(res.mod.CheckStatic(err), false);
	assertEqual(res.mod.CheckStatic(null), false);

	assertThrows(
		() => res.mod.CheckStatic(new Error("static error")),
		"GoFront: expected a WASM-owned error",
	);
});

test("map crosses the boundary with insertion order and mutation isolation", async () => {
	const res = await runPhase2ASuite();

	const m = res.mod.OrderedMap();
	assert(m instanceof Map, "must be JS Map");
	assertEqual(m.size, 3);
	assertEqual([...m.keys()].join(","), "alpha,beta,gamma");
	assertEqual([...m.values()].join(","), "1,2,3");

	// Mutation isolation
	res.mod.SetVal("key", 100);
	const s = res.mod.GetStorage();
	assertEqual(s.get("key"), 100);
	s.set("key", 999);
	s.set("newKey", 555);
	const s2 = res.mod.GetStorage();
	assertEqual(s2.get("key"), 100);
	assertEqual(s2.has("newKey"), false);

	// Copy-in: plain object
	assertEqual(res.mod.SumMap({ a: 10, b: 20 }), 30);
	// Copy-in: Map
	const inMap = new Map([
		["x", 1],
		["y", 2],
		["z", 3],
	]);
	assertEqual(res.mod.SumMap(inMap), 6);
});

test("exported maps keep keys and values paired for string, int64, empty and nil maps", async () => {
	const res = await runPhase2ASuite();

	const strs = res.mod.Strs();
	assertEqual(
		[...strs.entries()].map(([k, v]) => `${k}=${v}`).join(","),
		"a=1,b=2,c=3",
	);
	const ints = res.mod.Ints();
	assertEqual(
		[...ints.entries()].map(([k, v]) => `${k}=${v}`).join(","),
		"10=x,20=y",
	);
	assertEqual(res.mod.Empty().size, 0);
	assertEqual(res.mod.Nil() === null || res.mod.Nil().size === 0, true);
});

test("pointers to non-structs use copy-in/copy-out boxes with panic propagation", async () => {
	const res = await runPhase2ASuite();

	const ibox = { value: 10 };
	res.mod.Inc(ibox);
	assertEqual(ibox.value, 11);

	const fbox = { value: 3.5 };
	res.mod.Scale(fbox, 2);
	assertEqual(fbox.value, 7);

	const tbox = { value: 20 };
	assertThrows(() => res.mod.Trap(tbox, true), "kaboom");
	assertEqual(tbox.value, 20); // write-back skipped on panic!

	res.mod.Trap(tbox, false);
	assertEqual(tbox.value, 70); // write-back succeeded
});

test("anonymous structs cross as plain JS objects with write-back for pointers", async () => {
	const res = await runPhase2BSuite();

	const out = res.mod.Swap({ A: 21, B: "hello" });
	assertEqual(out.A, 42);
	assertEqual(out.B, "hello!");

	const pAnon = { Count: 5 };
	res.mod.Mutate(pAnon);
	assertEqual(pAnon.Count, 15);
});

test("an exported function returns an anonymous struct with an embedded field", async () => {
	const res = await runPhase2BSuite();

	const out = res.mod.Make();
	assertEqual(out.P.N, 5);
	assertEqual(out.M, 6);
});

test("anonymous interfaces share facade class and enforce WASM-owned values", async () => {
	const res = await runPhase2BSuite();

	const if1 = res.mod.GetIface1(10);
	const if2 = res.mod.GetIface2(20);
	assertEqual(if1.constructor, if2.constructor);
	assertEqual(if1.Val(), 10);
	assertEqual(if2.Val(), 20);
	assertEqual(res.mod.ConsumeVal(if1), 10);
	assertEqual(res.mod.ConsumeVal(if2), 20);

	assertThrows(
		() => res.mod.ConsumeVal({ Val: () => 99 }),
		"a JS-implemented value cannot cross into wasm",
	);
});

test("exported non-literal constants are available on facade", async () => {
	const res = await runPhase2ASuite();

	assertEqual(res.mod.Base, 10);
	assertEqual(res.mod.Multiplier, 3);
	assertEqual(res.mod.Derived, 30);
	assertEqual(res.mod.Str, "hello world");
});

test("anonymous structs with int32 vs bool fields do not collide across boundary", async () => {
	const res = await runPhase2BSuite();

	assertEqual(res.mod.UseInt({ Val: 41 }), 42);
	assertEqual(res.mod.UseBool({ Val: true }), false);
	assertEqual(res.mod.UseBool({ Val: false }), true);
});

test("large integer constants exceeding MAX_SAFE_INTEGER export as BigInt without precision loss", async () => {
	const res = await runPhase2BSuite();

	assertEqual(res.mod.BigLit, 9007199254740993n);
	assertEqual(res.mod.BigFolded, 4611686018427387904n);
});

section("WASM Boundary v1 — linking diagnostics (5c)");

test("linked wasm packages may declare the same top-level names", async () => {
	const { lines } = await compileHybridProject({
		"a/a.go": `//gofront:target wasm
package a

var calls int

func helper() int { return 1 }
func Make() int { calls++; return helper() }
func Calls() int { return calls }
`,
		"b/b.go": `//gofront:target wasm
package b

var calls int

func helper() int { return 2 }
func Make() int { calls += 10; return helper() }
func Calls() int { return calls }
`,
		"main.go": `package main

import (
	"fmt"
	"./a"
	"./b"
)

func main() { fmt.Println(a.Make(), b.Make(), a.Make(), a.Calls(), b.Calls()) }
`,
	});
	assertEqual(lines.join("|"), "1 2 1 2 10");
});

test("js main calls the same function of two wasm packages and takes it as a value", async () => {
	const { lines } = await compileHybridProject({
		"a/a.go": `//gofront:target wasm
package a

func Make() int { return 1 }
`,
		"b/b.go": `//gofront:target wasm
package b

func Make() int { return 2 }
`,
		"main.go": `package main

import (
	"fmt"
	"./a"
	"./b"
)

func main() {
	f := b.Make
	fmt.Println(a.Make(), b.Make(), f())
}
`,
	});
	assertEqual(lines.join("|"), "1 2 2");
});

test("two wasm packages of one name in different directories link side by side", async () => {
	const { lines } = await compileHybridProject({
		"p1/util/u.go": `//gofront:target wasm
package util

type Box struct{ V int }

var x = 1

func Make() Box { return Box{V: x} }
`,
		"p2/util/u.go": `//gofront:target wasm
package util

type Box struct{ S string }

var x = 2

func Make() Box { return Box{S: "two"} }
func X() int { return x }
`,
		"main.go": `package main

import (
	"fmt"
	u1 "./p1/util"
	u2 "./p2/util"
)

func main() {
	a, b := u1.Make(), u2.Make()
	fmt.Println(a.V, b.S, u2.X())
}
`,
	});
	assertEqual(lines.join("|"), "1 two 2");
});

section(
	"WASM Boundary v2 — WASM to JS closures & cached trampolines (Task H5.1)",
);

const CLOSURE_PKG_WASM = `//gofront:target wasm
package clospkg

import "../mathx"

var savedHook func(int) int

func MakeCounter() func() int {
	c := 0
	return func() int {
		c++
		return c
	}
}

func SetHook(f func(int) int) {
	savedHook = f
}

func GetHook() func(int) int {
	return savedHook
}

func ApplyHook(x int) int {
	if savedHook != nil {
		return savedHook(x)
	}
	return 0
}

func CurriedAdd(a int) func(int) func(int) int {
	return func(b int) func(int) int {
		return func(c int) int {
			return a + b + c
		}
	}
}

func DivModClosure(divisor int) func(int) (int, int) {
	return func(n int) (int, int) {
		return n / divisor, n % divisor
	}
}

func FailingClosure() func(int) int {
	return func(x int) int {
		if x < 0 {
			panic("closure negative")
		}
		return x * 2
	}
}

func GetOps() []func(int) int {
	return []func(int) int{
		func(x int) int { return x + 10 },
		func(x int) int { return x * 5 },
	}
}

type DynamicBody struct {
	Pos      mathx.Vec3
	Mass     float64
	OnBounce func(hp, hn *mathx.Vec3, speed float32)
}

func NewDynamicBody(pos mathx.Vec3, mass float64) *DynamicBody {
	return &DynamicBody{Pos: pos, Mass: mass}
}

func (b *DynamicBody) Bounce(hp, hn *mathx.Vec3, speed float32) {
	if b.OnBounce != nil {
		b.OnBounce(hp, hn, speed)
	}
}

func (b *DynamicBody) SetDefaultBounce() {
	b.OnBounce = func(hp, hn *mathx.Vec3, speed float32) {
		hp.X += float64(speed * 2)
		hn.Y += float64(speed)
	}
}
`;

const runClosureSuite = lazyHybridProjectSuite(
	{
		"mathx/vec.go": MATHX_BOTH,
		"clospkg/clospkg.go": CLOSURE_PKG_WASM,
		"boxpkg/box.go": `//gofront:target wasm
package boxpkg

type Box struct {
	Val any
	N   int
}

func GetVal(b *Box) any { return b.Val }
func Bump(b *Box) { b.N++ }
func Sum(b Box) int { return b.N + 1 }
`,
		"main.go": `package main

import (
	"./boxpkg"
	"./clospkg"
)

func CaseMakeCounter() {
	c := clospkg.MakeCounter()
	println(c(), c())
}

func main() {
	_ = clospkg.SetHook
	_ = boxpkg.GetVal
}
`,
	},
	{
		exports: [
			"MakeCounter",
			"SetHook",
			"GetHook",
			"ApplyHook",
			"CurriedAdd",
			"DivModClosure",
			"FailingClosure",
			"GetOps",
			"DynamicBody",
			"NewDynamicBody",
			"Vec3",
			"Box",
			"GetVal",
			"Bump",
			"Sum",
			"CaseMakeCounter",
		],
	},
);

test("WASM closure returned to JS is wrapped in a cached trampoline with stable identity", async () => {
	const res = await runClosureSuite("CaseMakeCounter");
	assertEqual(res.lines.join("\n"), "1 2");

	// 1. Calling MakeCounter from JS returns a function with __ref
	const c = res.mod.MakeCounter();
	assertEqual(typeof c, "function");
	assert(c.__ref !== undefined, "trampoline carries wasm reference");
	assertEqual(c(), 1);
	assertEqual(c(), 2);
	assertEqual(c(), 3);

	// 2. Roundtripping through WASM preserves stable function identity
	res.mod.SetHook(c);
	const retrieved = res.mod.GetHook();
	assertEqual(retrieved, c);
	assertEqual(retrieved(), 4);

	// 3. Applying the hook from WASM executes the closure
	assertEqual(res.mod.ApplyHook(100), 5); // counter advances to 5
});

test("JS callbacks passed to WASM roundtrip with stable identity", async () => {
	const res = await runClosureSuite();

	const myJsCb = (x) => x * 10;
	res.mod.SetHook(myJsCb);

	// Reading back the hook returns the exact same JS function reference
	const got = res.mod.GetHook();
	assertEqual(got, myJsCb);

	// WASM calling the hook runs the JS callback
	assertEqual(res.mod.ApplyHook(7), 70);
});

test("WASM struct field closures (DynamicBody.OnBounce style) with live calls & copy-in/copy-out writeback", async () => {
	const res = await runClosureSuite();

	const b = res.mod.NewDynamicBody(new res.mod.Vec3(0, 0, 0), 1);
	assertEqual(b.OnBounce, null);

	// Assign JS callback to struct field
	const log = [];
	b.OnBounce = (hp, _hn, speed) => {
		log.push({ x: hp.X, speed });
		hp.X += speed * 3;
	};

	// Identity preserved on reading back
	assertEqual(typeof b.OnBounce, "function");

	// WASM invokes Bounce, callback runs and mutates *mathx.Vec3
	const hp = new res.mod.Vec3(10, 0, 0);
	const hn = new res.mod.Vec3(0, 1, 0);
	b.Bounce(hp, hn, 2);

	assertEqual(log.length, 1);
	assertEqual(log[0].x, 10);
	assertEqual(log[0].speed, 2);
	// copy-in / copy-out writeback verified
	assertEqual(hp.X, 16);

	// WASM assigns its own closure to OnBounce
	b.SetDefaultBounce();
	const bounceTramp1 = b.OnBounce;
	const bounceTramp2 = b.OnBounce;
	assertEqual(bounceTramp1, bounceTramp2); // cached trampoline stable identity
	assertEqual(typeof bounceTramp1, "function");
	assert(bounceTramp1.__ref !== undefined, "has underlying wasm ref");

	// Calling the WASM closure trampoline directly from JS
	bounceTramp1(hp, hn, 5);
	assertEqual(hp.X, 26); // 16 + 5*2 = 26
	assertEqual(hn.Y, 6); // 1 + 5 = 6

	// Transfer closure from b to b2 without double wrapping
	const b2 = res.mod.NewDynamicBody(new res.mod.Vec3(), 2);
	b2.OnBounce = bounceTramp1;
	assertEqual(b2.OnBounce, bounceTramp1); // stable identity across bodies
	b2.Bounce(hp, hn, 1);
	assertEqual(hp.X, 28); // 26 + 1*2 = 28

	// Clear callback sets to nil
	b.OnBounce = null;
	assertEqual(b.OnBounce, null);
	b.Bounce(hp, hn, 10);
	assertEqual(hp.X, 28); // unchanged since OnBounce was nil
});

test("Panic inside WASM closure called from JS propagates as Error", async () => {
	const res = await runClosureSuite();

	const f = res.mod.FailingClosure();
	assertEqual(f(5), 10);

	let err = null;
	try {
		f(-1);
	} catch (e) {
		err = e;
	}
	assert(err instanceof Error, "expected Error from closure panic");
	assertEqual(err.message, "closure negative");
});

test("Higher-order WASM closures across boundary", async () => {
	const res = await runClosureSuite();

	const add10 = res.mod.CurriedAdd(10);
	const add10_20 = add10(20);
	assertEqual(add10_20(30), 60);

	// Boundary identity preservation & round-trip of higher-order closures
	res.mod.SetHook(add10_20);
	assertEqual(res.mod.GetHook(), add10_20);
	assertEqual(res.mod.GetHook(), res.mod.GetHook());
	assertEqual(res.mod.ApplyHook(30), 60);
});

test("WASM closure returning multiple values across boundary", async () => {
	const res = await runClosureSuite();

	const dm = res.mod.DivModClosure(10);
	const [q, r] = dm(42);
	assertEqual(q, 4);
	assertEqual(r, 2);
});

test("Slice of WASM closures crosses boundary with cached trampolines", async () => {
	const res = await runClosureSuite();

	const ops = res.mod.GetOps();
	assertEqual(ops.length, 2);
	assertEqual(ops[0](5), 15);
	assertEqual(ops[1](5), 25);
});

test("WASM struct `from` factory builds a handle from a plain JS object with closure", async () => {
	const res = await runClosureSuite();

	const b = res.mod.DynamicBody.from({
		Pos: new res.mod.Vec3(1, 2, 3),
		Mass: 5,
		OnBounce: (hp, _hn, s) => {
			hp.X += s;
		},
	});
	assertEqual(b.Mass, 5);
	assertEqual(b.Pos.X, 1);
	assertEqual(typeof b.OnBounce, "function");

	const hp = new res.mod.Vec3(10, 0, 0);
	const hn = new res.mod.Vec3(0, 1, 0);
	b.Bounce(hp, hn, 4);
	assertEqual(hp.X, 14);
});

test("WASM struct constructor is positional; plain objects are rejected for *T and copied for T", async () => {
	const res = await runClosureSuite();

	// A plain object as the first positional argument is the field value, never
	// a keyed initialiser.
	const payload = { Val: 42 };
	const b = new res.mod.Box(payload);
	assertEqual(b.Val, payload);
	assertEqual(res.mod.GetVal(b), payload);
	assertEqual(res.mod.Box.from({ Val: 42, N: 2 }).N, 2);

	// *T parameters require a handle: a plain object would be a silent copy.
	assertThrows(
		() => res.mod.Bump({ N: 1 }),
		"expected a Box handle for a *Box parameter",
	);
	// T (value) parameters copy a plain object field-wise.
	assertEqual(res.mod.Sum({ N: 4 }), 5);
});

section("WASM Boundary v2 — interface resolution (Task H5.2)");

const SHAPES_WASM = `//gofront:target wasm
package shapes

type Shape interface {
	Area() float64
	Scale(f float64) Shape
}

type Circle struct {
	R float64
}

func (c *Circle) Area() float64 { return 3 * c.R * c.R }
func (c *Circle) Scale(f float64) Shape { return &Circle{R: c.R * f} }

type square struct {
	s float64
}

func (q *square) Area() float64 { return q.s * q.s }
func (q *square) Scale(f float64) Shape { return &square{s: q.s * f} }

type rect struct {
	w, h float64
}

func (r rect) Area() float64          { return r.w * r.h }
func (r rect) Scale(f float64) Shape { return rect{w: r.w * f, h: r.h * f} }

type Scene struct {
	Main Shape
}

var kept Shape

func NewCircle(r float64) Shape { return &Circle{R: r} }
func NewSquare(s float64) Shape { return &square{s: s} }
func NewRect(w, h float64) Shape { return rect{w: w, h: h} }

func Keep(s Shape) { kept = s }
func Kept() Shape  { return kept }

func Measure(s Shape) float64 {
	if s == nil {
		return -1
	}
	return s.Area()
}

func All() []Shape {
	return []Shape{&Circle{R: 1}, &square{s: 2}, rect{w: 1, h: 5}}
}

func Visit(f func(s Shape) float64) float64 {
	return f(&square{s: 4})
}

func Broken() Shape { return &broken{} }

type broken struct{}

func (b *broken) Area() float64      { panic("no area") }
func (b *broken) Scale(f float64) Shape { return b }
`;

const SHAPES_EXPORTS = [
	"Circle",
	"Scene",
	"NewCircle",
	"NewSquare",
	"NewRect",
	"Keep",
	"Kept",
	"Measure",
	"All",
	"Visit",
	"Broken",
];

async function compileShapes(main = "func main() { _ = shapes.Measure }") {
	return compileHybridProject(
		{
			"shapes/shapes.go": SHAPES_WASM,
			"main.go": `package main

import "./shapes"

${main}
`,
		},
		{ exports: SHAPES_EXPORTS },
	);
}

test("exported *T held in an interface reaches JS as its handle class", async () => {
	const res = await compileShapes();
	const c = res.mod.NewCircle(2);
	assert(c instanceof res.mod.Circle, "expected Circle handle");
	assertEqual(c.R, 2);
	assertEqual(c.Area(), 12);
	assertEqual(c.__p, true);
	const big = c.Scale(2);
	assert(big instanceof res.mod.Circle, "Scale returns a Circle handle");
	assertEqual(big.Area(), 48);
	// The handle goes back in as the same wasm object.
	res.mod.Keep(c);
	assertEqual(res.mod.Kept(), c);
	c.R = 3;
	assertEqual(res.mod.Measure(c), 27);
});

test("unexported and boxed dynamic types reach JS as an interface facade", async () => {
	const res = await compileShapes();
	const q = res.mod.NewSquare(3);
	assert(!(q instanceof res.mod.Circle), "square is not a Circle");
	assertEqual(q.Area(), 9);
	assertEqual(q.Scale(2).Area(), 36);
	res.mod.Keep(q);
	assertEqual(res.mod.Kept(), q, "facade identity is stable per wasm object");
	assertEqual(res.mod.Measure(q), 9);

	const r = res.mod.NewRect(2, 3);
	assertEqual(r.Area(), 6);
	assertEqual(r.Scale(2).Area(), 24);
	assertEqual(res.mod.Measure(r), 6);
	assertEqual(res.mod.Measure(null), -1);
});

test("interfaces cross inside slices, struct fields and callbacks", async () => {
	const res = await compileShapes();
	const all = res.mod.All();
	assertEqual(all.map((s) => s.Area()).join(","), "3,4,5");
	assert(all[0] instanceof res.mod.Circle, "slice element keeps handle class");

	const scene = new res.mod.Scene();
	assertEqual(scene.Main, null);
	scene.Main = res.mod.NewSquare(5);
	assertEqual(scene.Main.Area(), 25);

	assertEqual(
		res.mod.Visit((s) => s.Area() + 1),
		17,
	);
});

test("a panic in a wasm method called through the facade is a JS Error", async () => {
	const res = await compileShapes();
	const b = res.mod.Broken();
	assertThrows(() => b.Area(), "no area");
});

test("JS-implemented values are rejected when crossing into wasm", async () => {
	const res = await compileShapes();
	assertThrows(
		() => res.mod.Measure({ Area: () => 1, Scale: () => null }),
		"a JS-implemented value cannot cross into wasm as interface 'Shape'",
	);
	// A wasm handle of an unrelated type is rejected too, instead of trapping
	// inside the dispatcher.
	assertThrows(
		() => res.mod.Measure(new res.mod.Scene()),
		"wasm value does not implement interface 'Shape'",
	);
	// Unexported implementers (facade values) still pass.
	assertEqual(res.mod.Measure(res.mod.NewSquare(3)), 9);
});

test("GoFront JS code uses wasm interfaces (calls, round-trip)", async () => {
	const res = await compileShapes(`func main() {
	var s shapes.Shape = &shapes.Circle{R: 1}
	println(s.Area(), shapes.Measure(s))
	q := shapes.NewSquare(2)
	println(q.Area(), shapes.Measure(q.Scale(2)))
}`);
	assertEqual(res.lines.join("\n"), "3 3\n4 16");
});

test("a JS type implementing a wasm interface is a compile error", () =>
	expectCompileError(
		{
			"shapes/shapes.go": SHAPES_WASM,
			"main.go": `package main

import "./shapes"

type tri struct{}

func (t *tri) Area() float64              { return 1 }
func (t *tri) Scale(f float64) shapes.Shape { return t }

func main() { println(shapes.Measure(&tri{})) }
`,
		},
		"type '*tri' (js) cannot implement wasm interface 'Shape' across the boundary; implement it in a wasm package or pass a func callback",
	));

const runTimeStoreCfgSuite = lazyHybridProjectSuite(
	{
		"clock/clock.go": `//gofront:target wasm
package clock

import "time"

func AddDuration(t time.Time, d time.Duration) time.Time {
	return t.Add(d)
}

func Diff(a, b time.Time) time.Duration {
	return a.Sub(b)
}

func AddMinutes(t time.Time, m int64) time.Time {
	return t.Add(time.Duration(m) * time.Minute)
}

func GetUnixMilli(t time.Time) int64 {
	return t.UnixMilli()
}
`,
		"store/store.go": `//gofront:target wasm
package store

type Item struct {
	Price float64
}

func newPrice() *float64 {
	v := 10.5
	return &v
}

var price = newPrice()

func GetPricePtr() *float64 {
	return price
}

func ReadPrice() float64 {
	return *price
}

func UpdateWithCallback(cb func(p *float64)) float64 {
	cb(price)
	return *price
}

func MutateViaPtr(p *float64, v float64) {
	*p = v
}
`,
		"cfg/cfg.go": `//gofront:target wasm
package cfg

type Item struct {
	Price float64
}

var Limit = 40
var Name = "gofront"
var Ratio float64
var Default = Item{Price: 2.5}
var hidden = 2

func init() { Ratio = 0.5 }

func Get() int { return Limit + hidden }
`,
		"main.go": `package main

import (
	"time"
	"./cfg"
	"./clock"
	"./store"
)

func CaseTime() {
	t1 := time.Date(2024, time.January, 1, 12, 0, 0, 0, time.UTC)
	t2 := clock.AddDuration(t1, 30*time.Minute)
	diff := clock.Diff(t2, t1)
	println(t2.Format(time.TimeOnly), diff == 30*time.Minute)
}

func CaseCfg() {
	println(cfg.Limit, cfg.Name, cfg.Ratio, cfg.Default.Price, cfg.Get())
}

func main() {
	_ = store.GetPricePtr
}
`,
	},
	{
		exports: [
			"AddMinutes",
			"GetUnixMilli",
			"GetPricePtr",
			"ReadPrice",
			"UpdateWithCallback",
			"MutateViaPtr",
			"Limit",
			"Name",
			"Ratio",
			"Default",
			"CaseTime",
			"CaseCfg",
		],
	},
);

test("time.Time and time.Duration cross boundary with parity", async () => {
	const res = await runTimeStoreCfgSuite("CaseTime");
	assertEqual(res.lines.join("\n"), "12:30:00 true");
});

test("time boundary facade marshals Date objects and int64 durations directly from JS", async () => {
	const res = await runTimeStoreCfgSuite();
	const d = new Date(1704067200000); // 2024-01-01 00:00:00 UTC
	const resT = res.mod.AddMinutes({ _d: d }, 15);
	assertEqual(resT._d instanceof Date, true);
	assertEqual(resT._d.getTime(), 1704067200000 + 15 * 60 * 1000);
	const milli = res.mod.GetUnixMilli(resT);
	assertEqual(milli, BigInt(1704067200000 + 15 * 60 * 1000));
});

test("exported WASM function or callback receives or takes a boxed *float64; JS mutates box.value", async () => {
	const res = await runTimeStoreCfgSuite();

	// 1. Exported function returns accessor ref to struct field. JS reads and mutates it.
	const p = res.mod.GetPricePtr();
	assertEqual(p.value, 10.5);
	p.value = 42.0;
	assertEqual(res.mod.ReadPrice(), 42.0);

	// 2. Exported function takes accessor ref passed back in from JS and mutates it in WASM.
	res.mod.MutateViaPtr(p, 77.5);
	assertEqual(res.mod.ReadPrice(), 77.5);
	assertEqual(p.value, 77.5);

	// 3. Exported function invokes JS callback with *float64 accessor ref; JS mutates box.value.
	const finalPrice = res.mod.UpdateWithCallback((box) => {
		assertEqual(box.value, 77.5);
		box.value = 99.25;
	});
	assertEqual(finalPrice, 99.25);
	assertEqual(res.mod.ReadPrice(), 99.25);
});

test("exported non-shared vars of a wasm package appear in the facade (Task 0.19d)", async () => {
	const res = await runTimeStoreCfgSuite("CaseCfg");
	assertEqual(res.lines[0], "40 gofront 0.5 2.5 42");
	assertEqual(res.mod.Limit, 40);
	assertEqual(res.mod.Name, "gofront");
	assertEqual(res.mod.Ratio, 0.5);
	assertEqual(res.mod.Default.Price, 2.5);
});

section("JS <-> WASM boundary — SIMD vectors");

const SIMD_BOUNDARY = (target) => `//gofront:target ${target}
package sim

import "gofront/simd"

type Body struct {
	Pos simd.F32x4
	Hit simd.Mask32x4
	N   int
}

func Scale(v simd.F32x4, k float32) simd.F32x4 { return v.Mul(simd.Splat(k)) }

func Less(a, b simd.F32x4) simd.Mask32x4 { return a.Less(b) }

func NewBody() *Body { return &Body{Pos: simd.F32x4{1, 2, 3, 4}} }

func (b *Body) Move(d simd.F32x4) { b.Pos = b.Pos.Add(d) }

func Pair(a simd.F32x4) (simd.F32x4, simd.Mask32x4) {
	return a, a.Greater(simd.Splat(2))
}
`;

const runSimdWasmSuite = lazyHybridProjectSuite(
	{
		"sim/sim.go": `${SIMD_BOUNDARY("wasm")}

type Cloud struct {
	Pts []simd.F32x4
}

func Double(vs []simd.F32x4) []simd.F32x4 {
	out := make([]simd.F32x4, len(vs))
	for i, v := range vs {
		out[i] = v.Add(v)
	}
	return out
}

func Count(vs []simd.F32x4) int { return len(vs) }

func NewCloud() *Cloud {
	return &Cloud{Pts: []simd.F32x4{{1, 2, 3, 4}, {5, 6, 7, 8}}}
}

func Nil() []simd.F32x4 { return nil }

func Poke(vs []simd.F32x4) float32 {
	vs[0] = simd.Splat(9)
	return vs[0].Lane(0)
}

func Vecs(vs []simd.F32x4) int { return len(vs) }
func Mask(vs []simd.Mask32x4) int { return len(vs) }
func MaskAny(vs []simd.Mask32x4) bool { return vs[1].All() }
`,
		"main.go": `package main

import "./sim"

func main() { _ = sim.Scale }
`,
	},
	{
		exports: [
			"Scale",
			"Less",
			"NewBody",
			"Pair",
			"Double",
			"Count",
			"NewCloud",
			"Nil",
			"Poke",
			"Vecs",
			"Mask",
			"MaskAny",
		],
	},
);

for (const target of ["wasm", "both"]) {
	test(`F32x4 and Mask32x4 cross the boundary by value in a ${target} package`, async () => {
		const res =
			target === "wasm"
				? await runSimdWasmSuite()
				: await compileHybridProject(
						{
							"sim/sim.go": SIMD_BOUNDARY(target),
							"main.go": `package main

import "./sim"

func main() { _ = sim.Scale }
`,
						},
						{ exports: ["Scale", "Less", "NewBody", "Pair"] },
					);
		const m = res.mod;
		const arr = (v) => Array.from(v);
		assertEqual(
			JSON.stringify(arr(m.Scale(new Float32Array([1, 2, 3, 4]), 2))),
			"[2,4,6,8]",
		);
		assertEqual(
			JSON.stringify(arr(m.Less([1, 5, 3, 9], [2, 4, 3, 10]))),
			"[true,false,false,true]",
		);
		const input = new Float32Array([1, 2, 3, 4]);
		const [back, mask] = m.Pair(input);
		input[0] = 99;
		// A wasm package gets a copy; a both package runs as plain JS.
		if (target === "wasm") assertEqual(back[0], 1);
		assertEqual(JSON.stringify(arr(mask)), "[false,false,true,true]");
		const body = m.NewBody();
		assertEqual(JSON.stringify(arr(body.Pos)), "[1,2,3,4]");
		assertEqual(JSON.stringify(arr(body.Hit)), "[false,false,false,false]");
		body.Move(new Float32Array([1, 1, 1, 1]));
		assertEqual(JSON.stringify(arr(body.Pos)), "[2,3,4,5]");
		body.Pos = new Float32Array([9, 8, 7, 6]);
		assertEqual(JSON.stringify(arr(body.Pos)), "[9,8,7,6]");
	});
}

test("F32x4 crossing the boundary keeps NaN and signed zero", async () => {
	const res = await runSimdWasmSuite();
	const out = res.mod.Scale(new Float32Array([Number.NaN, -0, 1, 2]), 1);
	assert(Number.isNaN(out[0]), "NaN survives");
	assert(Object.is(out[1], -0), "-0 survives");
});

test("v128 boundary state does not leak between sequential compiles", async () => {
	const main = `package main

import "./sim"

func main() { _ = sim.Scale }
`;
	const plain = `//gofront:target wasm
package sim

func Scale(a int32, k int32) int32 { return a * k }
`;
	const simdWithImports = `//gofront:target wasm
package sim

import "gofront/simd"

func Scale(v simd.F32x4, k float32) simd.F32x4 { return v.Mul(simd.Splat(k)) }
`;
	const run = async (src, call) => {
		const res = await compileHybridProject(
			{ "sim/sim.go": src, "main.go": main },
			{ exports: ["Scale"] },
		);
		call(res.mod);
	};
	const simdCall = (m) =>
		assertEqual(
			JSON.stringify(Array.from(m.Scale(new Float32Array([1, 2, 3, 4]), 2))),
			"[2,4,6,8]",
		);
	await run(SIMD_BOUNDARY("wasm"), simdCall);
	await run(plain, (m) => assertEqual(m.Scale(3, 4), 12));
	await run(simdWithImports, simdCall);
	await run(SIMD_BOUNDARY("wasm"), simdCall);
});

section("JS <-> WASM boundary — []simd.F32x4");

for (const target of ["wasm"]) {
	test(`[]F32x4 crosses the boundary as one Float32Array in a ${target} package`, async () => {
		const res = await runSimdWasmSuite();
		const m = res.mod;
		const out = m.Double(new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]));
		assert(out instanceof Float32Array, "result is a Float32Array");
		assertEqual(JSON.stringify(Array.from(out)), "[2,4,6,8,10,12,14,16]");
		assertEqual(m.Count(new Float32Array(12)), 3);
		assertEqual(m.Count(new Float32Array(0)), 0);
		const cloud = m.NewCloud();
		assertEqual(JSON.stringify(Array.from(cloud.Pts)), "[1,2,3,4,5,6,7,8]");
		assertEqual(m.Nil() == null || m.Nil().length === 0, true);
	});
}

test("[]F32x4 argument is copied, not shared with the caller", async () => {
	const res = await runSimdWasmSuite();
	const input = new Float32Array([1, 2, 3, 4]);
	assertEqual(res.mod.Poke(input), 9);
	assertEqual(input[0], 1);
});

test("[]Mask32x4 and []F32x4 in one module keep their own transport", async () => {
	const res = await runSimdWasmSuite();
	const m = res.mod;
	const masks = [
		[true, false, true, false],
		[true, true, true, true],
	];
	assertEqual(m.Vecs(new Float32Array(8)), 2);
	assertEqual(m.Mask(masks), 2);
	assertEqual(m.MaskAny(masks), true);
});

section("WASM Boundary — facade identifiers");

test("a generic type instantiated with a qualified type gets a valid facade", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

import "time"

type G[T any] struct{ v T }

func (g G[T]) Get() T { return g.v }

type Box[T any] struct{ V T }

func Make() G[time.Duration] { return G[time.Duration]{v: time.Second} }
func Nested() G[Box[time.Month]] { return G[Box[time.Month]]{v: Box[time.Month]{V: time.March}} }
`,
		"main.go": `package main

import "./g"

func main() { println(g.Make().Get(), g.Nested().Get().V) }
`,
	});
	assertEqual(res.lines.join("\n"), "1000000000 3");
});

test("a wasm main that returns a qualified interface builds and runs", async () => {
	const res = await compileHybridProject({
		"main.go": `//gofront:target wasm
package main

import "fmt"

type Named struct{ s string }

func (n Named) String() string { return n.s }

func Mk(n Named) fmt.Stringer { return n }

func main() { fmt.Println(Mk(Named{"x"})) }
`,
	});
	assertEqual(res.lines.join("\n"), "x");
});

test("exported names that are JS reserved words get a valid facade", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Class struct{ Delete int }

func (c Class) This() int { return c.Delete }
func (c *Class) Typeof(void int) int { return void + c.Delete }
func Default(class int, var_ int) int { return class + var_ }
func MakeClass() Class { return Class{Delete: 4} }
`,
		"main.go": `package main

import "./g"

func main() {
	c := g.MakeClass()
	println(c.This(), c.Typeof(2), g.Default(1, 2))
}
`,
	});
	assertEqual(res.lines.join("\n"), "4 6 3");
});

test("an exported struct with strings.Builder and *strings.Reader fields gets a valid facade", async () => {
	const res = await compileHybridProject({
		"s/s.go": `//gofront:target wasm
package s

import "strings"

type S struct {
	sb strings.Builder
	rd *strings.Reader
}

func New() *S {
	s := &S{rd: strings.NewReader("ab")}
	s.sb.WriteString("xy")
	return s
}

func (s *S) N() int { return s.sb.Len() }
`,
		"main.go": `package main

import "./s"

func main() { println(s.New().N()) }
`,
	});
	assertEqual(res.lines.join("\n"), "2");
});

test("a js main uses an exported generic struct and function instantiation", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Box[T any] struct{ V T }

func Take(b Box[int]) int { return b.V }
`,
		"main.go": `package main

import "./g"

func main() { println(g.Take(g.Box[int]{V: 4})) }
`,
	});
	assertEqual(res.lines.join("\n"), "4");
});

test("an exported func returning map[string]G[T] works from a js main", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type G[T any] struct{ v T }

type TB struct{ n int }

func Mp() map[string]G[TB] {
	return map[string]G[TB]{"a": {v: TB{1}}, "b": {v: TB{2}}}
}
`,
		"main.go": `package main

import "./g"

func main() { println(len(g.Mp())) }
`,
	});
	assertEqual(res.lines.join("\n"), "2");
});

test("a struct embedding a generic instance exposes the promoted methods", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type G[T any] struct{ v T }

func (g G[T]) Get() T { return g.v }

type Emb struct{ G[int] }

func MkEmb() Emb { return Emb{G[int]{v: 5}} }
`,
		"main.go": `package main

import "./g"

func main() {
	e := g.MkEmb()
	println(e.Get())
}
`,
	});
	assertEqual(res.lines.join("\n"), "5");
});

test("embedded structs forward value and pointer methods through the facade", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Base struct{ v int }

func (b Base) Get() int { return b.v }
func (b *Base) Add(n int, more ...int) {
	b.v += n
	for _, m := range more {
		b.v += m
	}
}

type Mid struct{ Base }

func (m Mid) Get() int { return -1 }

type Top struct{ *Mid }

func MkTop() Top { return Top{&Mid{Base{5}}} }
`,
		"main.go": `package main

import "./g"

func main() {
	t := g.MkTop()
	t.Add(1, 2, 3)
	println(t.Get(), t.Mid.Base.Get())
}
`,
	});
	assertEqual(res.lines.join("\n"), "-1 11");
});

test("exported methods promoted from an unexported embedded struct reach a js main", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type hidden struct{ v int }

func (h hidden) Public() int { return h.v }

type Outer struct{ hidden }

func MkOuter() Outer { return Outer{hidden{7}} }
`,
		"main.go": `package main

import "./g"

func main() {
	o := g.MkOuter()
	println(o.Public())
}
`,
	});
	assertEqual(res.lines.join("\n"), "7");
});

test("a js main does not see a promoted method a field of the wasm struct hides", async () => {
	const res = await compileHybridProject({
		"lib/lib.go": `//gofront:target wasm
package lib

type Inner struct{ N int }

func (i *Inner) Get() int { return i.N }

func (i *Inner) Name() string { return "inner" }

type MidS struct {
	Get string
	*Inner
}

type OuterS struct{ MidS }

type Mid2 struct{ Get string }

type Other struct{}

func (Other) Get() int { return 0 }

type Tie struct {
	Mid2
	Other
}

func MakeOuter() *OuterS { return &OuterS{MidS{"not-a-func", &Inner{42}}} }

func MakeTie() *Tie { return &Tie{} }
`,
		"main.go": `package main

import "./lib"

type G = interface{ Get() int }

func main() {
	o := lib.MakeOuter()
	_, ok := any(o).(G)
	_, okTie := any(lib.MakeTie()).(G)
	println(ok, okTie, o.Name(), o.Get, o.Inner.Get())
}
`,
	});
	assertEqual(res.lines.join("\n"), "false false inner not-a-func 42");
});

test("generic instances with several type arguments and map values read from a js main", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Box[T any] struct{ V T }

type P[K comparable, V any] struct {
	K K
	V V
}

func (p P[K, V]) Val() V { return p.V }

type G[T any] struct{ v T }

func (g G[T]) Get() T { return g.v }

func Mp() map[string]G[int] { return map[string]G[int]{"a": {v: 7}, "b": {v: 8}} }
func Sum(p P[string, Box[int]]) int { return p.V.V }
`,
		"main.go": `package main

import "./g"

func main() {
	p := g.P[string, g.Box[int]]{K: "k", V: g.Box[int]{V: 9}}
	println(g.Sum(p), p.Val().V)
	m := g.Mp()
	println(len(m), m["b"].Get())
}
`,
	});
	assertEqual(res.lines.join("\n"), "9 9\n2 8");
});

test("several instances of a generic struct with a local type argument resolve from a js main", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Box[T any] struct{ V T }

type P[K comparable, V any] struct {
	K K
	V V
}

func Sum(p P[string, Box[int]]) int { return p.V.V }
func Pair(p P[int, int]) int { return p.K + p.V }
`,
		"main.go": `package main

import "./g"

func main() {
	p := g.P[string, g.Box[int]]{K: "k", V: g.Box[int]{V: 9}}
	q := g.P[int, int]{K: 1, V: 2}
	println(g.Sum(p), g.Pair(q))
}
`,
	});
	assertEqual(res.lines.join("\n"), "9 3");
});

test("a generic instance with a control character in a field tag resolves from a js main", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Box[T any] struct{ V T }

func Get(b Box[struct{ X int "a\\vb" }]) int { return b.V.X }
func Get2(b Box[int]) int { return b.V }
`,
		"main.go": `package main

import "./g"

func main() {
	b := g.Box[struct{ X int "a\\vb" }]{V: struct{ X int "a\\vb" }{X: 7}}
	println(g.Get(b))
}
`,
	});
	assertEqual(res.lines.join("\n"), "7");
});

test("a generic instance made inside a generic function from an interface literal resolves from a js main", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Box[T any] struct{ V T }

func G[T any]() bool { var b Box[T]; _ = b; return true }

func Use() bool { return G[interface{ L(x int, y ...string) (int, error); error }]() }
func Get2(b Box[int]) int { return b.V }
`,
		"main.go": `package main

import "./g"

func main() {
	b := g.Box[interface{ Error() string; L(int, ...string) (int, error) }]{}
	println(b.V == nil, g.Use())
}
`,
	});
	assertEqual(res.lines.join("\n"), "true true");
});

test("an explicit unmatched generic instance throws instead of using the sole instance", async () => {
	const res = await compileHybridProject({
		"g/g.go": `//gofront:target wasm
package g

type Box[T any] struct{ V T }

func Take(b Box[int]) int { return b.V }
`,
		"main.go": `package main

import "./g"

func main() {
	b := g.Box[string]{V: "hello"}
	println(b.V)
}
`,
	}).catch((e) => ({ error: e }));
	const msg = String(res.error?.message ?? res.lines?.join("\n") ?? "");
	assert(
		msg.includes("no Box instance for the type arguments string"),
		`expected unmatched-instance error, got: ${msg}`,
	);
});

section("WASM Boundary — fmt needs no host machinery");

test("a wasm package that uses fmt imports no fmt_ function and ships no __sprintf", async () => {
	const res = await compileHybridProject({
		"report/report.go": `//gofront:target wasm
package report

import (
	"errors"
	"fmt"
)

type Item struct {
	Name string
	Qty  int
}

func Line(it Item) string {
	var extra any = 4.5
	err := fmt.Errorf("wrap: %w", errors.New("inner"))
	return fmt.Sprintf("%s x%d %v %+v | %v", it.Name, it.Qty, extra, it, err)
}
`,
		"main.go": `package main

import "./report"

func main() {
	println(report.Line(report.Item{Name: "nut", Qty: 3}))
}
`,
	});
	assertEqual(
		res.lines.join("\n"),
		"nut x3 4.5 {Name:nut Qty:3} | wrap: inner",
	);
	const imports = WebAssembly.Module.imports(new WebAssembly.Module(res.wasm));
	const fmtImports = imports.filter((i) =>
		/^(fmt_(?!ptr_id)|testing_)/.test(i.name),
	);
	assertEqual(
		fmtImports.map((i) => i.name).join(","),
		"",
		"the module must not import fmt_* helpers",
	);
	assert(!res.js.includes("__sprintf"), "facade must not ship __sprintf");
	assert(!res.js.includes("fmt_sprintf"), "facade must not define fmt_sprintf");
});

section("Facade names that are JS reserved words");

test("a wasm struct named after a strict-mode reserved word embeds and reports nil", async () => {
	const res = await compileHybridProject({
		"util/u.go": `//gofront:target wasm
package util

type yield struct{ X int }

func (y *yield) IsNil() bool { return y == nil }

type Outer struct{ *yield }

func Check() bool {
	var o Outer
	return o.IsNil()
}
`,
		"main.go": `package main

import (
	"fmt"
	"./util"
)

func main() {
	fmt.Println(util.Check())
}
`,
	});
	assertEqual(res.lines.join("\n"), "true");
});

test("a wasm struct named let returned by an export keeps its methods", async () => {
	const res = await compileHybridProject({
		"util/u.go": `//gofront:target wasm
package util

type let struct{ N int }

func (l *let) Double() int { return l.N * 2 }

func Make(n int) *let { return &let{n} }
`,
		"main.go": `package main

import (
	"fmt"
	"./util"
)

func main() {
	l := util.Make(4)
	fmt.Println(l.N, l.Double())
}
`,
	});
	assertEqual(res.lines.join("\n"), "4 8");
});

test("a wasm struct named static with a method named static stays usable", async () => {
	const res = await compileHybridProject({
		"util/u.go": `//gofront:target wasm
package util

type Box struct{ N int }

func (b *Box) static() int { return b.N }

func (b *Box) Get() int { return b.static() }

func Make(n int) *Box { return &Box{n} }
`,
		"main.go": `package main

import (
	"fmt"
	"./util"
)

func main() {
	fmt.Println(util.Make(5).Get())
}
`,
	});
	assertEqual(res.lines.join("\n"), "5");
});

section("WASM Boundary — anonymous interfaces inside exported types");

// Exported declarations reach JS, so every anonymous interface they hold
// needs dispatchers even when no Go code calls its methods.
const anonIfaceProgram = (decls, body) => `package main

import "fmt"

type A struct{}

func (A) M() int { return 9 }

${decls}

func main() {
${body}
}
`;

const anonIfaceCases = [
	[
		"an exported struct with an unexported interface field",
		"type Box struct{ v interface{ M() int } }",
		'\tfmt.Printf("%T\\n", Box{A{}})',
		"main.Box\n",
	],
	[
		"a generic struct instantiated with an anonymous interface",
		"type Box[T any] struct{ V T }\n\nvar b Box[interface{ M() struct{ X int } }]",
		"\tfmt.Println(b.V == nil)",
		"true\n",
	],
	[
		"a slice parameter",
		"func F(xs []interface{ M() int }) int { return len(xs) }",
		"\tfmt.Println(F([]interface{ M() int }{A{}}))",
		"1\n",
	],
	[
		"a map parameter",
		"func F(m map[string]interface{ M() int }) int { return len(m) }",
		'\tfmt.Println(F(map[string]interface{ M() int }{"a": A{}}))',
		"1\n",
	],
	[
		"a pointer parameter",
		"func F(p *interface{ M() int }) bool { return *p != nil }",
		"\tvar x interface{ M() int } = A{}\n\tfmt.Println(F(&x))",
		"true\n",
	],
	[
		"an array parameter",
		"func F(a [1]interface{ M() int }) bool { return a[0] != nil }",
		"\tfmt.Println(F([1]interface{ M() int }{A{}}))",
		"true\n",
	],
	[
		"a struct parameter",
		"func F(s struct{ V interface{ M() int } }) bool { return s.V != nil }",
		"\tfmt.Println(F(struct{ V interface{ M() int } }{A{}}))",
		"true\n",
	],
	[
		"a func parameter",
		"func F(f func(interface{ M() int }) bool) bool { return f(A{}) }",
		"\tfmt.Println(F(func(x interface{ M() int }) bool { return x != nil }))",
		"true\n",
	],
	[
		"a slice result",
		"func F() []interface{ M() int } { return []interface{ M() int }{A{}} }",
		"\tfmt.Println(len(F()))",
		"1\n",
	],
	[
		"an exported interface var",
		"var G interface{ M() int } = A{}",
		"\tfmt.Println(G != nil)",
		"true\n",
	],
	[
		"an exported slice var",
		"var G = []interface{ M() int }{A{}}",
		"\tfmt.Println(len(G))",
		"1\n",
	],
	[
		"an exported struct with an exported interface field",
		"type Box struct{ V interface{ M() int } }",
		"\tfmt.Println(Box{A{}}.V != nil)",
		"true\n",
	],
	[
		"control: an unexported struct with an interface field",
		"type box struct{ v interface{ M() int } }",
		"\tfmt.Println(box{A{}}.v != nil)",
		"true\n",
	],
];

for (const [name, decls, body, want] of anonIfaceCases) {
	test(`anonymous interface in ${name}`, async () => {
		await assertProgramOutput(anonIfaceProgram(decls, body), want);
	});
}

// `both` packages may not mutate package vars, so these run on wasm only.
test("anonymous interface in mutated exported vars", async () => {
	await assertWasmProgramOutput(
		anonIfaceProgram(
			"var G interface{ M() int }\n\nvar H []interface{ M() int }",
			"\tG = A{}\n\tH = append(H, A{})\n\tfmt.Println(G != nil, len(H))",
		),
		"true 1\n",
	);
});

// An interface on the boundary exposes its methods' signatures too, so the
// anonymous interfaces they hold need dispatchers as well, at any depth.
const nestedIfaceCases = [
	[
		"a method parameter of an anonymous interface",
		"func F(x interface{ M(interface{ N() int }) int }) bool { return x == nil }",
		"\tfmt.Println(F(nil))",
	],
	[
		"a method result of an anonymous interface",
		"func F(x interface{ M() interface{ N() int } }) bool { return x == nil }",
		"\tfmt.Println(F(nil))",
	],
	[
		"a method result of a named interface",
		"type I interface{ M() interface{ N() int } }\n\nfunc F(x I) bool { return x == nil }",
		"\tfmt.Println(F(nil))",
	],
	[
		"a method of an unexported named interface",
		"type i interface{ M() interface{ N() int } }\n\nfunc F(x i) bool { return x == nil }",
		"\tfmt.Println(F(nil))",
	],
	[
		"a struct field of a method parameter",
		"func F(x interface{ M(struct{ V interface{ N() int } }) }) bool { return x == nil }",
		"\tfmt.Println(F(nil))",
	],
	[
		"a doubly nested method result",
		"func F(x interface {\n\tM() interface{ N() []interface{ O() int } }\n}) bool {\n\treturn x == nil\n}",
		"\tfmt.Println(F(nil))",
	],
];

for (const [name, decls, body] of nestedIfaceCases) {
	test(`anonymous interface in ${name}`, async () => {
		await assertProgramOutput(anonIfaceProgram(decls, body), "true\n");
	});
}

// Exported vars initialized from a multi-value expression take their type
// from the declaration's resolved global, not from the initializer node.
const multiValueVarCases = [
	[
		"a comma-ok map lookup",
		"var m = map[int]interface{ M() int }{}\n\nvar B, _ = m[0]",
	],
	[
		"a call to a func literal's second result",
		"var _, B = func() (int, interface{ M() int }) { return 0, nil }()",
	],
	[
		"a multi-result call",
		"func f() (int, interface{ M() int }) { return 0, nil }\n\nvar _, B = f()",
	],
	[
		"a comma-ok type assertion",
		"var y any\n\nvar B, _ = y.(interface{ M() int })",
	],
];

for (const [name, decls] of multiValueVarCases) {
	test(`anonymous interface in an exported var from ${name}`, async () => {
		await assertWasmProgramOutput(
			anonIfaceProgram(decls, "\tfmt.Println(B == nil)"),
			"true\n",
		);
	});
}

section("WASM Boundary — generic functions cannot be called from js");

const WASM_GENERIC_ID = `//gofront:target wasm
package util

func Id[T any](s T) T { return s }

func Twice(n int) int { return Id(n) * 2 }
`;

const GENERIC_FROM_JS_HINT =
	"generic function util.Id is declared in a wasm package";

async function expectGenericCallError(mainBody, extraImport = "") {
	await expectCompileError(
		{
			"util/util.go": WASM_GENERIC_ID,
			"main.go": `package main

import ${extraImport}"./util"

func main() {
${mainBody}
}
`,
		},
		GENERIC_FROM_JS_HINT,
	);
}

test("a js package cannot call a wasm generic function with inferred type arguments", () =>
	expectGenericCallError("\tprintln(util.Id(3))"));

test("a js package cannot call a wasm generic function with explicit type arguments", () =>
	expectGenericCallError("\tprintln(util.Id[int](3))"));

test("a js package cannot take a wasm generic function instance as a value", () =>
	expectGenericCallError("\tf := util.Id[int]\n\tprintln(f(3))"));

test("a js package cannot call a dot-imported wasm generic function", async () => {
	await expectCompileError(
		{
			"util/util.go": WASM_GENERIC_ID,
			"main.go": `package main

import . "./util"

func main() { println(Id(3)) }
`,
		},
		GENERIC_FROM_JS_HINT,
	);
});

test("the wasm generic function error names the wrapper and both-package fixes", async () => {
	await expectCompileError(
		{
			"util/util.go": WASM_GENERIC_ID,
			"main.go": `package main

import "./util"

func main() { println(util.Id(3)) }
`,
		},
		"wrap it in a non-generic function",
	);
});

test("a wasm package may use its own generic function and js may call the wrapper", async () => {
	const res = await compileHybridProject({
		"util/util.go": WASM_GENERIC_ID,
		"main.go": `package main

import "./util"

func main() { println(util.Twice(3)) }
`,
	});
	assertEqual(res.lines.join("\n"), "6");
});

test("a js package may call a generic function from a both package", async () => {
	const res = await compileHybridProject({
		"util/util.go": WASM_GENERIC_ID.replace("target wasm", "target both"),
		"main.go": `package main

import "./util"

func main() { println(util.Id(3), util.Id[string]("a")) }
`,
	});
	assertEqual(res.lines.join("\n"), "3 a");
});

test("a wasm package may call a generic function from another wasm package", async () => {
	const res = await compileHybridProject({
		"util/util.go": WASM_GENERIC_ID,
		"calc/calc.go": `//gofront:target wasm
package calc

import "../util"

func Run(n int) int { return util.Id(n) + util.Id[int](1) }
`,
		"main.go": `package main

import "./calc"

func main() { println(calc.Run(4)) }
`,
	});
	assertEqual(res.lines.join("\n"), "5");
});

test("a js package that is not main cannot call a wasm generic function either", async () => {
	await expectCompileError(
		{
			"util/util.go": WASM_GENERIC_ID,
			"mid/mid.go": `package mid

import "../util"

func F() int { return util.Id(3) }
`,
			"main.go": `package main

import "./mid"

func main() { println(mid.F()) }
`,
		},
		GENERIC_FROM_JS_HINT,
	);
});

section("WASM Boundary — generic structs with no wasm instance");

const WASM_BOX_UNUSED = `//gofront:target wasm
package util

type Box[T any] struct{ V T }

func Plain() int { return 1 }
`;

async function expectNoBoxInstance(mainSrc, name = "Box") {
	const res = await compileHybridProject(
		{ "util/util.go": WASM_BOX_UNUSED, "main.go": mainSrc },
		{ exports: ["run"] },
	);
	let err = null;
	try {
		res.mod.run();
	} catch (e) {
		err = e;
	}
	assert(
		err instanceof TypeError &&
			err.message.includes(`GoFront: no ${name} instance`),
		`expected the no-instance TypeError, got ${err?.name}: ${err?.message}`,
	);
}

test("a js literal of a wasm generic struct with no instance throws the documented TypeError", () =>
	expectNoBoxInstance(`package main

import "./util"

func run() int {
	b := util.Box[int]{V: 5}
	return b.V
}

func main() {}
`));

test("a js var of a wasm generic struct with no instance throws the documented TypeError", () =>
	expectNoBoxInstance(`package main

import "./util"

func run() int {
	var b util.Box[int]
	return b.V
}

func main() {}
`));

test("a js func taking a wasm generic struct with no instance throws the documented TypeError", () =>
	expectNoBoxInstance(`package main

import "./util"

func f(b util.Box[int]) int { return b.V }

func run() int {
	return f(util.Box[int]{})
}

func main() {}
`));

test("a wasm generic struct with an instance keeps resolving from js", async () => {
	const res = await compileHybridProject({
		"util/util.go": `//gofront:target wasm
package util

type Box[T any] struct{ V T }

func Take(b Box[int]) int { return b.V }
`,
		"main.go": `package main

import "./util"

func main() { println(util.Take(util.Box[int]{V: 7})) }
`,
	});
	assertEqual(res.lines.join("\n"), "7");
});

test("a wasm generic struct with no instance still throws the TypeError when js declares the same name", () =>
	expectNoBoxInstance(
		`package main

import "./util"

type Box struct{ Z int }

func run() int {
	b := util.Box[int]{V: 5}
	return b.V + Box{Z: 1}.Z
}

func main() {}
`,
	));

test("the no-instance TypeError names a renamed wasm generic struct as declared", async () => {
	const box = (pkg, extra = "") => `//gofront:target wasm
package ${pkg}

type Box[T any] struct{ V T }
${extra}`;
	const cases = [
		[
			{
				"a/a.go": box("a", "\nfunc Take(b Box[int]) int { return b.V }\n"),
				"b/b.go": box("b"),
			},
			"./a",
			"./b",
		],
		[
			{ "p1/util/u.go": box("util"), "p2/util/u.go": box("util") },
			"./p1/util",
			"./p2/util",
		],
	];
	for (const [files, first, second] of cases) {
		const res = await compileHybridProject(
			{
				...files,
				"main.go": `package main

import (
	x "${first}"
	y "${second}"
)

var _ x.Box[string]

func run() int {
	b := y.Box[int]{V: 5}
	return b.V
}

func main() {}
`,
			},
			{ exports: ["run"] },
		);
		let err = null;
		try {
			res.mod.run();
		} catch (e) {
			err = e;
		}
		assert(
			err instanceof TypeError &&
				err.message.includes("GoFront: no Box instance") &&
				!err.message.includes("$$"),
			`expected the no-instance TypeError, got ${err?.name}: ${err?.message}`,
		);
	}
});

test("a wasm generic struct with no instance throws the TypeError next to an instantiated one", async () => {
	const res = await compileHybridProject(
		{
			"util/util.go": `//gofront:target wasm
package util

type Box[T any] struct{ V T }

type Pair[T any] struct{ A, B T }

func Take(b Box[int]) int { return b.V }
`,
			"main.go": `package main

import "./util"

func run() int {
	p := util.Pair[int]{A: 1}
	return p.A
}

func main() {}
`,
		},
		{ exports: ["run"] },
	);
	let err = null;
	try {
		res.mod.run();
	} catch (e) {
		err = e;
	}
	assert(
		err instanceof TypeError &&
			err.message.includes("GoFront: no Pair instance"),
		`expected the no-instance TypeError, got ${err?.name}: ${err?.message}`,
	);
});

section("Boundary — Hidden unexported struct fields");

test("wasm struct literal and static from align fields past hidden unexported fields", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

type Box struct {
	hidden map[[2]int]string
	Name   string
	Count  int
}

type Mid struct {
	First  string
	hidden map[[2]int]string
	Second int
}

type Multi struct {
	h1    map[[2]int]string
	A     string
	h2    map[[2]int]int
	B     int
	h3    map[[2]int]bool
}

type Blanks struct {
	_    map[[2]int]string
	_    map[[2]int]int
	Name string
}

func ReadBox(b Box) (string, int) { return b.Name, b.Count }
func ReadMid(m Mid) (string, int) { return m.First, m.Second }
func ReadMulti(m Multi) (string, int) { return m.A, m.B }
func ReadBlanks(b Blanks) string { return b.Name }
func (b *Box) Put(k [2]int, v string) {
	if b.hidden == nil {
		b.hidden = map[[2]int]string{}
	}
	b.hidden[k] = v
}
func (b *Box) Get(k [2]int) string { return b.hidden[k] }
`,
			"main.go": `package main

import (
	"fmt"
	"./w"
)

func main() {
	b := w.Box{Name: "b", Count: 5}
	b.Put([2]int{1, 2}, "ok")
	n, c := w.ReadBox(b)
	fmt.Println(b.Name, b.Count, n, c, b.Get([2]int{1, 2}))

	b2 := w.Box{Count: 9}
	b3 := w.Box{}
	fmt.Println(b2.Name, b2.Count, b3.Name, b3.Count)

	m := w.Mid{First: "f", Second: 7}
	mf, ms := w.ReadMid(m)
	fmt.Println(m.First, m.Second, mf, ms)

	u := w.Multi{A: "a", B: 3}
	ua, ub := w.ReadMulti(u)
	fmt.Println(u.A, u.B, ua, ub)

	bl := w.Blanks{Name: "blank-ok"}
	fmt.Println(bl.Name, w.ReadBlanks(bl))
}
`,
		},
		{ exports: ["Box", "Mid", "Multi", "Blanks", "ReadBox", "ReadMid"] },
	);
	assertEqual(
		res.lines.join("\n"),
		["b 5 b 5 ok", " 9  0", "f 7 f 7", "a 3 a 3", "blank-ok blank-ok"].join(
			"\n",
		),
	);
	// Direct JS Box.from(o) and passing a plain object to a value param.
	const h = res.mod.Box.from({ Name: "from-js", Count: 11 });
	assertEqual(h.Name, "from-js");
	assertEqual(h.Count, 11);
	const [rn, rc] = res.mod.ReadBox({ Name: "plain", Count: 42 });
	assertEqual(rn, "plain");
	assertEqual(rc, 42);
	const [mf, ms] = res.mod.ReadMid({ First: "x", Second: 8 });
	assertEqual(mf, "x");
	assertEqual(ms, 8);
});

test("a struct built from JS gets full-length hidden array fields", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

const N = 3

type Box struct {
	grid [2]int
	rows [N]int
	Name string
}

func ReadBox(b Box) int {
	b.grid[1] = 5
	b.rows[2] = 7
	return b.grid[1] + b.rows[2] + len(b.Name)
}
`,
			"main.go": `package main

import (
	"fmt"
	"./w"
)

func main() { fmt.Println(w.ReadBox(w.Box{Name: "ab"})) }
`,
		},
		{ exports: ["Box", "ReadBox"] },
	);
	assertEqual(res.lines.join("\n"), "14");
	assertEqual(res.mod.ReadBox({ Name: "xyz" }), 15);
	// A nil value param is the zero Box, whose arrays keep their length.
	assertEqual(res.mod.ReadBox(null), 12);
});

test("a both struct passed to a wasm `any` parameter converts back to its type", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct { X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func FromAny(a any) int { return a.(sh.P).X }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	var a any = sh.P{3}
	println(w.FromAny(a))
}
`,
		},
		{ exports: ["FromAny", "P"] },
	);
	assertEqual(res.lines.join("\n"), "3");
});

test("a both struct echoed back through `any` still asserts on the js side", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

func Echo(a any) any { return a }
`,
			"sh/p.go": `//gofront:target both
package sh

type P struct { X int }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	d := w.Echo(sh.P{6})
	println(d.(sh.P).X)
}
`,
		},
		{ exports: ["Echo", "P"] },
	);
	assertEqual(res.lines.join("\n"), "6");
});

test("a both struct pointer passed to a wasm `any` parameter asserts as its type", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func FromPtr(a any) int { return a.(*sh.P).X }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{5}
	println(w.FromPtr(&p))
}
`,
		},
		{ exports: ["FromPtr", "P"] },
	);
	assertEqual(res.lines.join("\n"), "5");
});

test("a type switch on a js-side struct pointer sees the pointer case", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func Sw(a any) int {
	switch a.(type) {
	case *sh.P:
		return 1
	default:
		return 0
	}
}
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{7}
	println(w.Sw(&p))
}
`,
		},
		{ exports: ["Sw", "P"] },
	);
	assertEqual(res.lines.join("\n"), "1");
});

test("a typed nil struct pointer crosses `any` as its type", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func IsNil(a any) bool { _, ok := a.(*sh.P); return ok }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	var p *sh.P = nil
	var a any = p
	println(w.IsNil(a))
}
`,
		},
		{ exports: ["IsNil", "P"] },
	);
	assertEqual(res.lines.join("\n"), "true");
});

test("a typed nil struct pointer built in wasm echoes back as a js pointer", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func MakeNil() any { var p *sh.P = nil; return p }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	d := w.MakeNil()
	_, ok := d.(*sh.P)
	println(ok)
}
`,
		},
		{ exports: ["MakeNil", "P"] },
	);
	assertEqual(res.lines.join("\n"), "true");
});

test("a wasm-built struct pointer returned through `any` asserts on the js side", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func Get() any { p := &sh.P{4}; return p }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	d := w.Get()
	println(d.(*sh.P).X)
}
`,
		},
		{ exports: ["Get", "P"] },
	);
	assertEqual(res.lines.join("\n"), "4");
});

test("a both struct pointer echoed back through `any` still asserts on the js side", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

func Echo(a any) any { return a }
`,
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{6}
	d := w.Echo(&p)
	println(d.(*sh.P).X)
}
`,
		},
		{ exports: ["Echo", "P"] },
	);
	assertEqual(res.lines.join("\n"), "6");
});

test("mutating through a struct pointer parameter reaches the caller's value", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func Set(a any) { a.(*sh.P).X = 9 }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{5}
	w.Set(&p)
	println(p.X)
}
`,
		},
		{ exports: ["Set", "P"] },
	);
	assertEqual(res.lines.join("\n"), "9");
});

test("a both struct already on the boundary surface crosses `any` converted (pointer form)", async () => {
	// P joins the struct surface through the sibling *T parameter, so the
	// any conversion must cooperate with the surface, not skip it.
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func F(p *sh.P) int { return p.X }
func G(a any) int { return a.(*sh.P).X }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{5}
	println(w.G(&p))
}
`,
		},
		{ exports: ["F", "G", "P"] },
	);
	assertEqual(res.lines.join("\n"), "5");
});

test("a both struct already on the boundary surface crosses `any` converted (value form)", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func F(p *sh.P) int { return p.X }
func Hv(a any) int { return a.(sh.P).X }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{5}
	println(w.Hv(p))
}
`,
		},
		{ exports: ["F", "Hv", "P"] },
	);
	assertEqual(res.lines.join("\n"), "5");
});

test("a both struct on the boundary surface via a `*T` return crosses `any` converted", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

func Make() *sh.P { return &sh.P{1} }
func G(a any) int { return a.(*sh.P).X }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{5}
	println(w.G(&p))
}
`,
		},
		{ exports: ["Make", "G", "P"] },
	);
	assertEqual(res.lines.join("\n"), "5");
});

test("a both struct on the boundary surface as a wasm struct field crosses `any` converted", async () => {
	const res = await compileHybridProject(
		{
			"sh/p.go": `//gofront:target both
package sh

type P struct{ X int }
`,
			"w/w.go": `//gofront:target wasm
package w

import "../sh"

type Q struct { P sh.P }

func SetQ(q Q) int { return q.P.X }
func G(a any) int { return a.(*sh.P).X }
`,
			"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := sh.P{5}
	println(w.G(&p))
}
`,
		},
		{ exports: ["SetQ", "G", "P", "Q"] },
	);
	assertEqual(res.lines.join("\n"), "5");
});

test("a null struct parameter gets per-element zeros in aggregate array fields", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

type P struct { X int }
type Box struct { ps [2]P }
type Grid struct { g [2][3]int }

func F(b Box) int { b.ps[1].X = 4; return b.ps[1].X }
func G(b Grid) int { b.g[1][2] = 7; return b.g[1][2] }
`,
			"main.go": `package main

import "./w"

func main() { _ = w.F(w.Box{}) }
`,
		},
		{ exports: ["Box", "Grid", "F", "G"] },
	);
	assertEqual(res.mod.F(null), 4);
	assertEqual(res.mod.G(null), 7);
	// The ledger's control `mod.F({})` reads the zero Box here, not a
	// transform error.
	assertEqual(res.mod.F({}), 4);
});

test("a null struct parameter with a large aggregate array field zeroes per element", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

type P struct { X int }
type Big struct { ps [10001]P }

func F(b Big) int { b.ps[10000].X = 4; return b.ps[10000].X }
`,
			"main.go": `package main

import "./w"

func main() { _ = w.F(w.Big{}) }
`,
		},
		{ exports: ["Big", "F"] },
	);
	assertEqual(res.mod.F(null), 4);
	assertEqual(res.mod.F({}), 4);
});

test("null struct parameters with distinct large array lengths share typeIndex safely", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

type P struct { X int }
type Big1 struct { ps [10001]P }
type Big2 struct { ps [10002]P }

func F1(b Big1) int { b.ps[10000].X = 4; return b.ps[10000].X }
func F2(b Big2) int { b.ps[10001].X = 7; return b.ps[10001].X }
`,
			"main.go": `package main

import "./w"

func main() {
	_ = w.F1(w.Big1{})
	_ = w.F2(w.Big2{})
}
`,
		},
		{ exports: ["Big1", "Big2", "F1", "F2"] },
	);
	assertEqual(res.mod.F1(null), 4);
	assertEqual(res.mod.F2(null), 7);
});

test("null struct parameters with complex and complex-array fields zero per element", async () => {
	const res = await compileHybridProject(
		{
			"w/w.go": `//gofront:target wasm
package w

type CBox struct {
	c128 complex128
	c64  complex64
	cs128 [2]complex128
	cs64  [2]complex64
}

func F(b CBox) float64 {
	return real(b.c128) + float64(real(b.c64)) + real(b.cs128[1]) + float64(real(b.cs64[1]))
}
`,
			"main.go": `package main

import "./w"

func main() { _ = w.F(w.CBox{}) }
`,
		},
		{ exports: ["CBox", "F"] },
	);
	assertEqual(res.mod.F(null), 0);
});

test("exported generic wasm struct literal aligns fields past hidden unexported fields", async () => {
	const res = await compileHybridProject({
		"c/c.go": `//gofront:target wasm
package c

type Cache[K comparable, V any] struct {
	m    map[K]V
	Name string
}

type Split[K comparable, V any] struct {
	Tag  int
	m    map[K]V
	Name string
}

func (x *Cache[K, V]) Put(k K, v V) {
	if x.m == nil {
		x.m = map[K]V{}
	}
	x.m[k] = v
}
func (x *Cache[K, V]) Get(k K) V { return x.m[k] }
func Touch(x *Cache[[2]int, string]) string { return x.Name }
func TouchSplit(s *Split[[2]int, string]) (int, string) { return s.Tag, s.Name }
`,
		"main.go": `package main

import (
	"fmt"
	"./c"
)

func main() {
	x := c.Cache[[2]int, string]{Name: "hi"}
	x.Put([2]int{3, 4}, "val")
	fmt.Println(x.Name, c.Touch(&x), x.Get([2]int{3, 4}))

	s := c.Split[[2]int, string]{Tag: 4, Name: "mid"}
	t, n := c.TouchSplit(&s)
	fmt.Println(s.Tag, s.Name, t, n)
}
`,
	});
	assertEqual(res.lines.join("\n"), "hi hi val\n4 mid 4 mid");
});

test("both-target struct with hidden unexported fields aligns constructor args on return to JS", async () => {
	const res = await compileHybridProject({
		"shared/shared.go": `//gofront:target both
package shared

type Pair struct {
	m map[[2]int]string
	A int
	B string
}

type MidPair struct {
	A int
	m map[[2]int]string
	B string
}

type TailPair struct {
	A int
	B string
	m map[[2]int]string
}

type BlankPair struct {
	_ map[[2]int]string
	_ map[[2]int]int
	A int
	B string
}

type Outer struct {
	h  map[[2]int]int
	In Pair
	Y  string
}
`,
		"w/w.go": `//gofront:target wasm
package w

import "../shared"

func RoundTrip(p shared.Pair) shared.Pair {
	p.A += 10
	p.B += "!"
	return p
}

func RoundTripPtr(p *shared.Pair) *shared.Pair {
	p.A += 1
	p.B += "?"
	return p
}

func RoundTripMid(p shared.MidPair) shared.MidPair {
	p.A += 10
	p.B += "!"
	return p
}

func RoundTripTail(p shared.TailPair) shared.TailPair {
	p.A += 10
	p.B += "!"
	return p
}

func RoundTripBlank(p shared.BlankPair) shared.BlankPair {
	p.A += 10
	p.B += "!"
	return p
}

func RoundTripOuter(o shared.Outer) shared.Outer {
	o.In.A += 2
	o.In.B += "+"
	o.Y += "*"
	return o
}

func RoundTripSlice(ps []shared.Pair) []shared.Pair {
	for i := range ps {
		ps[i].A += 1
	}
	return ps
}
`,
		"main.go": `package main

import (
	"fmt"
	"./shared"
	"./w"
)

func main() {
	out := w.RoundTrip(shared.Pair{A: 5, B: "hi"})
	fmt.Println(out.A, out.B)

	p := shared.Pair{A: 5, B: "hi"}
	rp := w.RoundTripPtr(&p)
	fmt.Println(p.A, p.B, rp.A, rp.B)

	mid := w.RoundTripMid(shared.MidPair{A: 5, B: "hi"})
	fmt.Println(mid.A, mid.B)

	tail := w.RoundTripTail(shared.TailPair{A: 5, B: "hi"})
	fmt.Println(tail.A, tail.B)

	bl := w.RoundTripBlank(shared.BlankPair{A: 5, B: "hi"})
	fmt.Println(bl.A, bl.B)

	o := w.RoundTripOuter(shared.Outer{In: shared.Pair{A: 3, B: "in"}, Y: "y"})
	fmt.Println(o.In.A, o.In.B, o.Y)

	sl := w.RoundTripSlice([]shared.Pair{{A: 1, B: "x"}, {A: 2, B: "y"}})
	fmt.Println(sl[0].A, sl[0].B, sl[1].A, sl[1].B)
}
`,
	});
	assertEqual(
		res.lines.join("\n"),
		[
			"15 hi!",
			"6 hi? 6 hi?",
			"15 hi!",
			"15 hi!",
			"15 hi!",
			"5 in+ y*",
			"2 x 3 y",
		].join("\n"),
	);
});

test("mixed hidden and visible blank struct fields align on wasm and both targets", async () => {
	const res = await compileHybridProject(
		{
			"shared/shared.go": `//gofront:target both
package shared

type Inner struct {
	V int
}

type HiddenFirst struct {
	_    map[[2]int]string
	_    int
	Name string
}

type HiddenSplit struct {
	_    map[[2]int]string
	A    int
	_    int
	Name string
}

type VisibleFirst struct {
	_    int64
	_    map[[2]int]string
	Name string
}

type VisibleStructFirst struct {
	_    Inner
	_    map[[2]int]string
	Name string
}

type Sandwich struct {
	_    map[[2]int]string
	_    int64
	_    map[[2]int]int
	Name string
}
`,
			"w/w.go": `//gofront:target wasm
package w

import "../shared"

type LocalInner struct {
	V int
}

type WasmHiddenFirst struct {
	_    map[[2]int]string
	_    int
	Name string
}

type WasmHiddenSplit struct {
	_    map[[2]int]string
	A    int
	_    int
	Name string
}

type WasmVisibleFirst struct {
	_    int64
	_    map[[2]int]string
	Name string
}

type WasmVisibleStructFirst struct {
	_    LocalInner
	_    map[[2]int]string
	Name string
}

type WasmSandwich struct {
	_    map[[2]int]string
	_    int64
	_    map[[2]int]int
	Name string
}

type GenHiddenFirst[K comparable, V any] struct {
	_    map[K]V
	_    int
	Name string
}

type GenVisibleFirst[K comparable, V any] struct {
	_    int64
	_    map[K]V
	Name string
}

type ViewHolder struct {
	VF shared.VisibleFirst
	HF shared.HiddenFirst
}

func ReadHF(s WasmHiddenFirst) string { return s.Name }
func ReadHS(s WasmHiddenSplit) (int, string) { return s.A, s.Name }
func ReadVF(s WasmVisibleFirst) string { return s.Name }
func ReadVSF(s WasmVisibleStructFirst) string { return s.Name }
func ReadSW(s WasmSandwich) string { return s.Name }
func TouchGHF(g *GenHiddenFirst[[2]int, string]) string { return g.Name }
func TouchGVF(g *GenVisibleFirst[[2]int, string]) string { return g.Name }

func RTHF(s shared.HiddenFirst) shared.HiddenFirst {
	s.Name += "!"
	return s
}
func RTHS(s shared.HiddenSplit) shared.HiddenSplit {
	s.A += 1
	s.Name += "!"
	return s
}
func RTVF(s shared.VisibleFirst) shared.VisibleFirst {
	s.Name += "!"
	return s
}
func RTVFPtr(s *shared.VisibleFirst) *shared.VisibleFirst {
	s.Name += "?"
	return s
}
func RTVSF(s shared.VisibleStructFirst) shared.VisibleStructFirst {
	s.Name += "!"
	return s
}
func RTSW(s shared.Sandwich) shared.Sandwich {
	s.Name += "!"
	return s
}
`,
			"main.go": `package main

import (
	"fmt"
	"./shared"
	"./w"
)

func main() {
	hf := w.WasmHiddenFirst{Name: "ok"}
	fmt.Println(hf.Name, w.ReadHF(hf))

	hs := w.WasmHiddenSplit{A: 7, Name: "ok"}
	ha, hn := w.ReadHS(hs)
	fmt.Println(hs.A, hs.Name, ha, hn)

	vf := w.WasmVisibleFirst{Name: "vf"}
	fmt.Println(vf.Name, w.ReadVF(vf))

	vsf := w.WasmVisibleStructFirst{Name: "vsf"}
	fmt.Println(vsf.Name, w.ReadVSF(vsf))

	sw := w.WasmSandwich{Name: "sw"}
	fmt.Println(sw.Name, w.ReadSW(sw))

	ghf := w.GenHiddenFirst[[2]int, string]{Name: "ghf"}
	gvf := w.GenVisibleFirst[[2]int, string]{Name: "gvf"}
	fmt.Println(ghf.Name, w.TouchGHF(&ghf), gvf.Name, w.TouchGVF(&gvf))

	bhf := w.RTHF(shared.HiddenFirst{Name: "ok"})
	bhs := w.RTHS(shared.HiddenSplit{A: 7, Name: "ok"})
	bvf := w.RTVF(shared.VisibleFirst{Name: "vf"})
	bvfp := shared.VisibleFirst{Name: "ptr"}
	rvfp := w.RTVFPtr(&bvfp)
	bvsf := w.RTVSF(shared.VisibleStructFirst{Name: "vsf"})
	bsw := w.RTSW(shared.Sandwich{Name: "sw"})
	fmt.Println(bhf.Name, bhs.A, bhs.Name, bvf.Name, bvfp.Name, rvfp.Name, bvsf.Name, bsw.Name)

	vh := w.ViewHolder{VF: shared.VisibleFirst{Name: "v1"}, HF: shared.HiddenFirst{Name: "h1"}}
	vh.VF.Name = "v2"
	vh.HF.Name = "h2"
	fmt.Println(vh.VF.Name, vh.HF.Name)
}
`,
		},
		{
			exports: ["WasmHiddenFirst", "WasmVisibleFirst", "ReadHF", "ReadVF"],
		},
	);
	assertEqual(
		res.lines.join("\n"),
		[
			"ok ok",
			"7 ok 7 ok",
			"vf vf",
			"vsf vsf",
			"sw sw",
			"ghf ghf gvf gvf",
			"ok! 8 ok! vf! ptr? ptr? vsf! sw!",
			"v2 h2",
		].join("\n"),
	);
	assertEqual(
		res.mod.WasmHiddenFirst.from({ Name: "from-hf" }).Name,
		"from-hf",
	);
	assertEqual(
		res.mod.WasmVisibleFirst.from({ Name: "from-vf" }).Name,
		"from-vf",
	);
	assertEqual(res.mod.ReadHF({ Name: "plain-hf" }), "plain-hf");
	assertEqual(res.mod.ReadVF({ Name: "plain-vf" }), "plain-vf");
});

section("WASM Boundary — Diagnostic Type Names");

test("boundary interface error strips internal $$pkg suffixes (F92)", async () => {
	let caught = null;
	try {
		await compileHybridProject({
			"a/shape/shape.go": `//gofront:target wasm
package shape

type Shape interface {
	Area() float64
}

func Measure(s Shape) float64 {
	return s.Area()
}
`,
			"b/shape/shape.go": `//gofront:target js
package shape

type Shape struct {
	R float64
}

func (s *Shape) Area() float64 {
	return s.R * s.R
}
`,
			"main.go": `package main

import (
	wshape "./a/shape"
	jshape "./b/shape"
)

func main() {
	_ = wshape.Measure(&jshape.Shape{R: 2})
}
`,
		});
	} catch (err) {
		caught = err;
	}
	assert(caught instanceof CompileError, "expected CompileError");
	assert(
		caught.message.includes(
			"type '*shape.Shape' (js) cannot implement wasm interface 'Shape' across the boundary",
		),
		`unexpected message: ${caught.message}`,
	);
	assert(!caught.message.includes("$$"), `leaked $$ in: ${caught.message}`);
});

test("boundary interface error strips $$pkg suffix on target interface too (F92)", async () => {
	let caught = null;
	try {
		await compileHybridProject({
			"a/shape/shape.go": `//gofront:target js
package shape

type Shape struct {
	R float64
}

func (s *Shape) Area() float64 {
	return s.R * s.R
}
`,
			"b/shape/shape.go": `//gofront:target wasm
package shape

type Shape interface {
	Area() float64
}

func Measure(s Shape) float64 {
	return s.Area()
}
`,
			"main.go": `package main

import (
	jshape "./a/shape"
	wshape "./b/shape"
)

func main() {
	_ = wshape.Measure(&jshape.Shape{R: 2})
}
`,
		});
	} catch (err) {
		caught = err;
	}
	assert(caught instanceof CompileError, "expected CompileError");
	assert(
		caught.message.includes(
			"type '*Shape' (js) cannot implement wasm interface 'shape.Shape' across the boundary",
		),
		`unexpected message: ${caught.message}`,
	);
	assert(!caught.message.includes("$$"), `leaked $$ in: ${caught.message}`);
});

section("WASM Boundary — Unicode exported names");

test("wasm package exports Unicode-capitalised names like Go does", async () => {
	const res = await compileHybridProject({
		"p/p.go": `//gofront:target wasm
package p

type C struct{ n int }

func (c *C) Über() int { return c.n * 2 }

type Ära struct{ N int }

type Box struct {
	Ö int
}

var Größe = 3

const Ñ = 4

func Über() int { return 7 }

func Ascii() int { return 1 }

func NewC(n int) *C { return &C{n: n} }
`,
		"main.go": `package main

import "./p"

func main() {
	c := p.NewC(5)
	a := p.Ära{N: 9}
	b := p.Box{Ö: 6}
	println(p.Über(), c.Über(), a.N, b.Ö, p.Größe, p.Ñ, p.Ascii())
}
`,
	});
	assertEqual(res.lines.join("\n"), "7 10 9 6 3 4 1");
});

section("WASM Boundary — embedded structs and promoted methods");

test("wasm struct keeps fields declared after an embedded struct", async () => {
	const res = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

type Base struct{ X int }

type Box struct {
	Base
	Name string
}
`,
		"main.go": `package main

import "./w"

func main() {
	b := w.Box{Base: w.Base{X: 7}, Name: "b"}
	println(b.X, b.Name)
}
`,
	});
	assertEqual(res.lines.join("\n"), "7 b");
});

test("both struct keeps fields declared after an embedded struct", async () => {
	const res = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

import "../sh"

func Echo(p sh.Pair) sh.Pair { return p }
`,
		"sh/sh.go": `//gofront:target both
package sh

type Base struct{ X, Y int }

type Pair struct {
	Base
	B string
}
`,
		"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	p := w.Echo(sh.Pair{Base: sh.Base{X: 7, Y: 8}, B: "hi!"})
	println(p.X+p.Y, p.B)
}
`,
	});
	assertEqual(res.lines.join("\n"), "15 hi!");
});

test("both struct with an embedded struct equals the original after crossing wasm", async () => {
	const res = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

import "../sh"

func Echo(p sh.Pair) sh.Pair { return p }

func EchoDeep(d sh.Deep) sh.Deep { return d }

func Mut(p *sh.Pair) { p.X = 99 }
`,
		"sh/sh.go": `//gofront:target both
package sh

type Base struct{ X, Y int }

type Pair struct {
	Base
	B string
}

type Mid struct {
	Base
	M int
}

type Deep struct {
	A int
	Mid
	B string
}
`,
		"main.go": `package main

import (
	"./sh"
	"./w"
)

func main() {
	a := sh.Pair{Base: sh.Base{X: 7, Y: 8}, B: "hi!"}
	p := w.Echo(a)
	println(p == a, p.Base == a.Base)
	m := map[sh.Pair]int{a: 1}
	println(m[p])
	d := sh.Deep{A: 1, Mid: sh.Mid{Base: sh.Base{X: 2, Y: 3}, M: 4}, B: "d"}
	println(w.EchoDeep(d) == d)
	w.Mut(&a)
	println(a == sh.Pair{Base: sh.Base{X: 99, Y: 8}, B: "hi!"}, a.X)
}
`,
	});
	assertEqual(res.lines.join("\n"), "true true\n1\ntrue\ntrue 99");
});

test("JS interface assertion sees methods promoted from embedded wasm types", async () => {
	const res = await compileHybridProject({
		"lib/lib.go": `//gofront:target wasm
package lib

type Namer interface{ Name() string }

type Inner struct{ N int }

func (i *Inner) Name() string { return "inner" }

type OuterS struct{ *Inner }

func Make() Namer { return &OuterS{&Inner{42}} }
`,
		"main.go": `package main

import "./lib"

func main() {
	n := lib.Make()
	_, ok := n.(interface{ Name() string })
	o, isOuter := n.(*lib.OuterS)
	println(ok, isOuter, n.Name())
	if isOuter {
		println(o.Name(), o.N)
	}
}
`,
	});
	assertEqual(res.lines.join("\n"), "true true inner\ninner 42");
});

section("WASM Boundary — canonical type keys");

test("boundary.js has no private wTypeKey and facade identifiers are stable", async () => {
	assertEqual("wTypeKey" in boundaryModule, false);
	const res = await compileHybridProject({
		"shapes/shapes.go": `//gofront:target wasm
package shapes

type Point struct { X, Y float64 }

func Pts(ps []Point) float64 { return ps[0].X }
func Arr(ps [3]Point) float64 { return ps[0].X }
func M(m map[string]Point) float64 { return m["a"].X }
func N(m map[int][]float32) int { return len(m[1]) }
func Mk() []Point { return []Point{{1, 2}} }
func MkM() map[string]Point { return map[string]Point{"a": {1, 2}} }
func MkN() map[int][]float32 { return map[int][]float32{1: {1}} }
`,
		"main.go": `package main

import "./shapes"

func main() {
	println(shapes.Pts([]shapes.Point{{1, 2}}), shapes.Arr([3]shapes.Point{}), shapes.M(map[string]shapes.Point{"a": {3, 4}}), shapes.N(map[int][]float32{1: {2}}))
	_ = shapes.Mk()
	_ = shapes.MkM()
	_ = shapes.MkN()
}
`,
	});
	assertEqual(res.lines.join("\n"), "1 0 3 1");
	for (const name of [
		"__gfw_arrin_r0",
		"__gfw_arrout_r0",
		"__gfw_arrview_r0",
		"__gfw_arrzero_r0",
		"__gfw_mapin_m_externref_r0",
		"__gfw_mapin_m_i64_r24",
		"__gfw_mapout_m_externref_r0",
		"__gfw_mapout_m_i64_r24",
		"__gfw_slin_externref",
		"__gfw_slin_f32",
		"__gfw_slin_i64",
		"__gfw_slin_r0",
		"__gfw_slin_r24",
		"__map_keys_m_externref_r0",
		"__map_new_m_i64_r24",
		"__array_get_r0",
		"__slice_get_r24",
		"__slice_new_f32",
	]) {
		assert(res.js.includes(name), `missing facade identifier ${name}`);
	}
});

section("WASM Boundary — lone surrogate bytes from \\xNN escapes");

test("a string with lone \\xNN bytes encodes to those single bytes across the boundary", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	s := "\\x80\\x81A\\xff"
	b := []byte(s)
	fmt.Println(len(b))
	for i := 0; i < len(b); i++ {
		fmt.Println(int(b[i]))
	}
}`,
		"4\n128\n129\n65\n255\n",
	);
});

section(
	"JS <-> WASM boundary — structs, pointers, slices and maps cross in `any` (Phase 6)",
);

// Tasks 6.1/6.2: a value of type `any` crossing the `wasm` facade in either
// direction keeps its Go dynamic type — wasm structs, pointers to them, and
// slices and maps (including their nil sentinels) — so a type switch or type
// assertion on the far side sees the real type.  A failed type assertion
// recovers naming the dynamic type (`interface {} is sh.P, not *sh.P`), not
// the static one.
const PHASE6_WASM = `//gofront:target wasm
package w

import "../sh"

type Q struct{ X int }

func Kind(a any) string {
	switch a.(type) {
	case Q:
		return "Q"
	case *Q:
		return "*Q"
	case sh.P:
		return "sh.P"
	case *sh.P:
		return "*sh.P"
	case []int:
		return "[]int"
	case []string:
		return "[]string"
	case map[string]int:
		return "map[string]int"
	case nil:
		return "nil"
	}
	return "other"
}

func MkQ() Q { return Q{X: 5} }
func MkQP() *Q { return &Q{X: 6} }
func NilQ() *Q { return nil }

func FromPtr(a any) int { return a.(*sh.P).X }
func FromM(a any) bool { _, ok := a.(map[string]int); return ok }

func OutSlice() any { return []string{"a", "b", "c"} }
func OutMap() any { m := map[string]int{"k": 1}; return m }
`;

const PHASE6_SH = `//gofront:target wasm
package sh

type P struct{ X int }
`;

const PHASE6_MAIN = `package main

import (
	"./w"
	"./sh"
	"fmt"
)

func KindQValue() { println(w.Kind(w.MkQ())) }
func KindQPtr() { println(w.Kind(w.MkQP())) }
func KindQNil() { println(w.Kind(w.NilQ())) }
func KindCrossed() { println(w.Kind(sh.P{X: 5})) }

func FromPtrText() {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(r)
		}
	}()
	fmt.Println(w.FromPtr(sh.P{X: 5}))
}

func KindSlice() { println(w.Kind([]int{1})) }

func FromNilMap() {
	var m map[string]int
	fmt.Println(w.FromM(m))
}

func FromMap() {
	m := map[string]int{"k": 1}
	fmt.Println(w.FromM(m))
}

func OutSliceBack() {
	a := w.OutSlice()
	s := a.([]string)
	fmt.Println(len(s))
	fmt.Println(s[0], s[2])
}

func OutMapBack() {
	a := w.OutMap()
	m := a.(map[string]int)
	fmt.Println(m["k"])
}
`;

const runPhase6Suite = lazyHybridProjectSuite(
	{ "w/w.go": PHASE6_WASM, "sh/sh.go": PHASE6_SH, "main.go": PHASE6_MAIN },
	{
		exports: [
			"KindQValue",
			"KindQPtr",
			"KindQNil",
			"KindCrossed",
			"FromPtrText",
			"KindSlice",
			"FromNilMap",
			"FromMap",
			"OutSliceBack",
			"OutMapBack",
		],
	},
);

test("a wasm struct crossing in any keeps its type (Task 6.1)", async () => {
	const res = await runPhase6Suite("KindQValue");
	assertEqual(res.lines[0], "Q");
});

test("a pointer to a wasm struct crossing in any keeps its type (Task 6.1)", async () => {
	const res = await runPhase6Suite("KindQPtr");
	assertEqual(res.lines[0], "*Q");
});

test("a typed nil wasm struct pointer crossing in any keeps its type (Task 6.1)", async () => {
	const res = await runPhase6Suite("KindQNil");
	assertEqual(res.lines[0], "*Q");
});

test("a wasm struct built on the js side crosses with its dynamic type (Task 6.1)", async () => {
	const res = await runPhase6Suite("KindCrossed");
	assertEqual(res.lines[0], "sh.P");
});

test("a failed type assertion on a crossed struct names the dynamic type (Task 6.1)", async () => {
	const res = await runPhase6Suite("FromPtrText");
	assertEqual(
		res.lines[0],
		"interface conversion: interface {} is sh.P, not *sh.P",
	);
});

test("a slice crossing in any keeps its type (Task 6.2)", async () => {
	const res = await runPhase6Suite("KindSlice");
	assertEqual(res.lines[0], "[]int");
});

test("a nil map crossing in any asserts as its map type (Task 6.2)", async () => {
	const res = await runPhase6Suite("FromNilMap");
	assertEqual(res.lines[0], "true");
});

test("a non-nil map crossing in any asserts as its map type (Task 6.2)", async () => {
	const res = await runPhase6Suite("FromMap");
	assertEqual(res.lines[0], "true");
});

test("a returned slice in any reads back with length and elements (Task 6.2)", async () => {
	const res = await runPhase6Suite("OutSliceBack");
	assertEqual(res.lines[0], "3");
	assertEqual(res.lines[1], "a c");
});

test("a returned map in any reads back by key (Task 6.2)", async () => {
	const res = await runPhase6Suite("OutMapBack");
	assertEqual(res.lines[0], "1");
});

// Narrow slices and map forms that share a wasm key type cross `any` too.  The
// js backend represents a narrow slice (`[]uint8`, `[]int8`, `[]float32`, …) as
// a TypedArray, and `mod.mapTypes` merges Go map forms by wasm key type
// (`map[int]int` and `map[int64]int` are one `i64:i64` entry), so both once lost
// their crossing: the TypedArray was not routed through the slice table, and the
// merged registry named only the first-registered map form.
const PHASE6_NARROW_WASM = `//gofront:target wasm
package w

func Kind(a any) string {
	switch a.(type) {
	case []uint8:
		return "[]uint8"
	case []int8:
		return "[]int8"
	case []float32:
		return "[]float32"
	case []int:
		return "[]int"
	case map[int]int:
		return "map[int]int"
	case map[int64]int:
		return "map[int64]int"
	case map[uint]int:
		return "map[uint]int"
	case map[string]int:
		return "map[string]int"
	case nil:
		return "nil"
	}
	return "other"
}
`;

const PHASE6_NARROW_MAIN = `package main

import "./w"

func KindU8() { println(w.Kind([]uint8{3})) }
func KindI8() { println(w.Kind([]int8{3})) }
func KindF32() { println(w.Kind([]float32{1.5})) }
func KindI() { println(w.Kind([]int{1})) }
func KindMI() { println(w.Kind(map[int]int{1: 2})) }
func KindMI64() { println(w.Kind(map[int64]int{1: 2})) }
func KindMU() { println(w.Kind(map[uint]int{1: 2})) }
func KindMS() { println(w.Kind(map[string]int{"a": 1})) }
`;

const runPhase6NarrowSuite = lazyHybridProjectSuite(
	{ "w/w.go": PHASE6_NARROW_WASM, "main.go": PHASE6_NARROW_MAIN },
	{
		exports: [
			"KindU8",
			"KindI8",
			"KindF32",
			"KindI",
			"KindMI",
			"KindMI64",
			"KindMU",
			"KindMS",
		],
	},
);

test("a narrow slice crossing in any keeps its type (Task 6.2)", async () => {
	assertEqual((await runPhase6NarrowSuite("KindU8")).lines[0], "[]uint8");
	assertEqual((await runPhase6NarrowSuite("KindI8")).lines[0], "[]int8");
	assertEqual((await runPhase6NarrowSuite("KindF32")).lines[0], "[]float32");
	// Control: a plain-array slice still crosses.
	assertEqual((await runPhase6NarrowSuite("KindI")).lines[0], "[]int");
});

test("map forms sharing a wasm key type each cross in any with their own type (Task 6.2)", async () => {
	// `map[int]int`, `map[int64]int` and `map[uint]int` all merge to one wasm
	// `i64:i64` entry; each Go form must still cross with its own dynamic type.
	assertEqual((await runPhase6NarrowSuite("KindMI")).lines[0], "map[int]int");
	assertEqual(
		(await runPhase6NarrowSuite("KindMI64")).lines[0],
		"map[int64]int",
	);
	assertEqual((await runPhase6NarrowSuite("KindMU")).lines[0], "map[uint]int");
	// Control: a string-keyed map (its own wasm entry) still crosses.
	assertEqual(
		(await runPhase6NarrowSuite("KindMS")).lines[0],
		"map[string]int",
	);
});

test("any facade with only maps or only slices does not reference missing tables", async () => {
	const mapOnly = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w
func Take(a any) string {
	_ = map[string]int{"x": 1}
	if _, ok := a.(map[string]int); ok {
		return "map"
	}
	return "other"
}`,
		"main.go": `package main
import "./w"
func main() { println(w.Take([]int{1, 2})) }`,
	});
	assertEqual(mapOnly.lines[0], "other");

	const sliceOnly = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w
func Take(a any) string {
	if _, ok := a.([]int); ok {
		return "slice"
	}
	return "other"
}`,
		"main.go": `package main
import "./w"
func main() { println(w.Take(map[string]int{"a": 1})) }`,
	});
	assertEqual(sliceOnly.lines[0], "other");
});

test("integer-valued float64 outside safe integer range crosses as float64", async () => {
	const res = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w
func Kind(a any) string {
	switch a.(type) {
	case int:
		return "int"
	case float64:
		return "float64"
	default:
		return "other"
	}
}
func Echo(a any) any { return a }`,
		"main.go": `package main
import (
	"fmt"
	"./w"
)
func main() {
	f1 := 1e20
	f2 := float64(9007199254740994)
	fmt.Println(w.Kind(f1), w.Echo(f1), w.Kind(f2), w.Echo(f2))
}`,
	});
	assertEqual(res.lines[0], "float64 1e+20 float64 9.007199254740994e+15");
});

test("WASM any unboxes sized integer and float32 scalars back to JS", async () => {
	const res = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w
func Out(k int) any {
	switch k {
	case 0: return int8(-3)
	case 1: return int16(-12)
	case 2: return int32(42)
	case 3: return uint8(200)
	case 4: return uint16(60000)
	case 5: return uint32(4000000000)
	case 6: return uint(7)
	case 7: return uint64(9)
	case 8: return float32(1.5)
	case 9: return byte('A')
	case 10: return rune('B')
	}
	return nil
}`,
		"main.go": `package main
import (
	"fmt"
	"./w"
)
func main() {
	fmt.Println(w.Out(0), w.Out(1), w.Out(2), w.Out(3), w.Out(4), w.Out(5), w.Out(6), w.Out(7), w.Out(8), w.Out(9), w.Out(10))
}`,
	});
	assertEqual(res.lines[0], "-3 -12 42 200 60000 4000000000 7 9 1.5 65 66");
});

test("map[bool]V and nil slice keep their values and nil-ness across any", async () => {
	const res = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w
func CheckMap(a any) {
	_ = map[bool]int{false: 10, true: 20}
	m := a.(map[bool]int)
	println(len(m), m[false], m[true])
}
func RetNilSlice() any {
	var s []int
	return s
}
func IsNilSlice(a any) bool {
	s, ok := a.([]int)
	return ok && s == nil
}`,
		"main.go": `package main
import "./w"
func main() {
	w.CheckMap(map[bool]int{false: 1, true: 2})
	a := w.RetNilSlice()
	s, ok := a.([]int)
	println(ok, s == nil, w.IsNilSlice(a))
}`,
	});
	assertEqual(res.lines[0], "2 1 2");
	assertEqual(res.lines[1], "true true true");
});

// ── Hardening 2 phase 6: live package variables across the facade ──
//
// Exported vars of a `wasm` package stay current for the JS side: reads call
// the module's getter, writes its setter, so `w.Inc(); w.Count` sees the new
// value and `w.Count = 5` reaches the module.  Handwritten JS gets
// `getX()`/`setX()`; the load-time `X` binding stays a snapshot.  `gofront/shared`
// buffers keep their zero-copy view.

const PKGVARS_W = `//gofront:target wasm
package w

import "gofront/shared"

var Count int
var S string
var Ls []int
var Buf = shared.NewFloat32(8)

func Inc() { Count++ }
func Get() int { return Count }
func SetBuf(i int, v float32) { Buf[i] = v }
func BufAt(i int) float32 { return Buf[i] }
`;

const PKGVARS_MAIN = `package main

import (
	"fmt"
	"./w"
)

func CaseVarRead() {
	w.Inc()
	fmt.Println(w.Count)
}

func CaseVarWrite() {
	w.Count = 5
	fmt.Println(w.Get())
}

func CaseVarInc() {
	w.Count++
	fmt.Println(w.Count)
}

func CaseVarStr() {
	w.S += "x"
	fmt.Println(w.S)
}

func CaseVarPtr() {
	p := &w.Count
	*p = 7
	fmt.Println(w.Count)
}

func CaseVarSlice() {
	w.Ls = []int{1, 2}
	fmt.Println(len(w.Ls), w.Ls[0])
}

func CaseVarShared() {
	w.SetBuf(0, 3)
	w.Buf[1] = 4
	fmt.Println(w.BufAt(0), w.Buf[1])
}

func main() {}
`;

const runPkgVarsSuite = lazyHybridProjectSuite(
	{ "w/w.go": PKGVARS_W, "main.go": PKGVARS_MAIN },
	{
		exports: [
			"CaseVarRead",
			"CaseVarWrite",
			"CaseVarInc",
			"CaseVarStr",
			"CaseVarPtr",
			"CaseVarSlice",
			"CaseVarShared",
		],
	},
);

test("package var read is live after a wasm-side write", async () => {
	const res = await runPkgVarsSuite("CaseVarRead");
	assertEqual(res.lines.join("\n"), "1");
});

test("package var write from JS reaches the module", async () => {
	const res = await runPkgVarsSuite("CaseVarWrite");
	assertEqual(res.lines.join("\n"), "5");
});

test("package var ++ and string += stay live", async () => {
	const inc = await runPkgVarsSuite("CaseVarInc");
	assertEqual(inc.lines.join("\n"), "1");
	const str = await runPkgVarsSuite("CaseVarStr");
	assertEqual(str.lines.join("\n"), "x");
});

test("&w.Count gives a pointer whose store reaches the module", async () => {
	const res = await runPkgVarsSuite("CaseVarPtr");
	assertEqual(res.lines.join("\n"), "7");
});

test("a []int package var assigns and reads live", async () => {
	const res = await runPkgVarsSuite("CaseVarSlice");
	assertEqual(res.lines.join("\n"), "2 1");
});

test("shared package vars keep their zero-copy view", async () => {
	const res = await runPkgVarsSuite("CaseVarShared");
	assertEqual(res.lines.join("\n"), "3 4");
});

test("handwritten JS getCount/setCount cross the boundary", async () => {
	const res = await compileHybridProject(
		{ "w/w.go": PKGVARS_W, "main.go": PKGVARS_MAIN },
		{ exports: ["getCount", "setCount", "Get"] },
	);
	res.mod.setCount(5);
	assertEqual(res.mod.getCount(), 5);
	assertEqual(res.mod.Get(), 5);
});

// ── Hardening 2 phase 6: handle identity inside compared values ──
//
// A wasm handle stored in a compared value equates by the wasm object it holds,
// not by its fields: two handles are equal only when they hold the same object.
// This reaches struct fields, array elements and an `any`-held struct alike,
// while direct `==` on handles, nil handles and map keys keep identity.

const HANDLE_W = `//gofront:target wasm
package w

type T struct{ X int }

func New() *T { return &T{} }
func NewN(n int) *T { return &T{X: n} }
`;

const HANDLE_MAIN = `package main

import (
	"fmt"
	"./w"
)

type H struct{ P *w.T }

func CaseStructDiff() { fmt.Println(H{w.NewN(1)} == H{w.NewN(2)}) }
func CaseStructZeroDiff() { fmt.Println(H{w.New()} == H{w.New()}) }
func CaseStructSame() {
	p := w.New()
	fmt.Println(H{p} == H{p})
}
func CaseArrayDiff() { fmt.Println([1]*w.T{w.New()} == [1]*w.T{w.New()}) }
func CaseArraySame() {
	p := w.New()
	fmt.Println([1]*w.T{p} == [1]*w.T{p})
}
func CaseAnyDiff() {
	var a any = H{w.NewN(1)}
	var b any = H{w.NewN(2)}
	fmt.Println(a == b)
}
func CaseAnySame() {
	p := w.New()
	var a any = H{p}
	var b any = H{p}
	fmt.Println(a == b)
}
func CaseDirectDiff() { fmt.Println(w.New() == w.New()) }
func CaseDirectSame() {
	p := w.New()
	fmt.Println(p == p)
}
func CaseNilEqual() {
	var a *w.T
	var b *w.T
	fmt.Println(a == b)
}
func CaseMapLen() {
	m := map[*w.T]int{}
	m[w.New()] = 1
	m[w.New()] = 2
	fmt.Println(len(m))
}
func CaseMapLookup() {
	p := w.New()
	m := map[*w.T]int{p: 5}
	fmt.Println(m[p])
}

func main() {}
`;

const HANDLE_EXPORTS = [
	"CaseStructDiff",
	"CaseStructZeroDiff",
	"CaseStructSame",
	"CaseArrayDiff",
	"CaseArraySame",
	"CaseAnyDiff",
	"CaseAnySame",
	"CaseDirectDiff",
	"CaseDirectSame",
	"CaseNilEqual",
	"CaseMapLen",
	"CaseMapLookup",
];

const runHandleSuite = lazyHybridProjectSuite(
	{ "w/w.go": HANDLE_W, "main.go": HANDLE_MAIN },
	{ exports: HANDLE_EXPORTS },
);

test("struct fields holding different wasm handles are not equal", async () => {
	const diff = await runHandleSuite("CaseStructDiff");
	assertEqual(diff.lines.join("\n"), "false");
	const zero = await runHandleSuite("CaseStructZeroDiff");
	assertEqual(zero.lines.join("\n"), "false");
});

test("struct fields holding the same wasm handle are equal", async () => {
	const res = await runHandleSuite("CaseStructSame");
	assertEqual(res.lines.join("\n"), "true");
});

test("array elements holding wasm handles compare by identity", async () => {
	const diff = await runHandleSuite("CaseArrayDiff");
	assertEqual(diff.lines.join("\n"), "false");
	const same = await runHandleSuite("CaseArraySame");
	assertEqual(same.lines.join("\n"), "true");
});

test("any-held structs compare their handle fields by identity", async () => {
	const diff = await runHandleSuite("CaseAnyDiff");
	assertEqual(diff.lines.join("\n"), "false");
	const same = await runHandleSuite("CaseAnySame");
	assertEqual(same.lines.join("\n"), "true");
});

test("direct handle equality keeps identity semantics", async () => {
	const diff = await runHandleSuite("CaseDirectDiff");
	assertEqual(diff.lines.join("\n"), "false");
	const same = await runHandleSuite("CaseDirectSame");
	assertEqual(same.lines.join("\n"), "true");
	const nil = await runHandleSuite("CaseNilEqual");
	assertEqual(nil.lines.join("\n"), "true");
});

test("map keyed by wasm handles keeps distinct entries and lookups", async () => {
	const len = await runHandleSuite("CaseMapLen");
	assertEqual(len.lines.join("\n"), "2");
	const lookup = await runHandleSuite("CaseMapLookup");
	assertEqual(lookup.lines.join("\n"), "5");
});

// ── Hardening 2 phase 6: method owners for named non-struct types ──
//
// A method on a named non-struct type (int, []int, string, func) reaches a JS
// consumer: the facade emits the type's box class so `T.$M(recv, …)` dispatches
// into the module.  A `both`-target type keeps working through its JS class.

const NAMED_W = `//gofront:target wasm
package w

type C int
type S []int
type Str string
type F func() int

func (c C) Double() C { return c * 2 }
func (s S) Total() int {
	n := 0
	for _, v := range s {
		n += v
	}
	return n
}
func (st Str) Exclaim() Str { return st + "!" }
func (f F) Call() int { return f() }

func NewC(n int) C { return C(n) }
func NewS(a []int) S { return S(a) }
func NewStr(s string) Str { return Str(s) }
func NewF(fn func() int) F { return F(fn) }
`;

const NAMED_MAIN = `package main

import (
	"fmt"
	"./w"
)

func CaseInt() {
	c := w.NewC(5)
	fmt.Println(c.Double())
}

func CaseSlice() {
	s := w.NewS([]int{1, 2, 3})
	fmt.Println(s.Total())
}

func CaseStr() {
	st := w.NewStr("hi")
	fmt.Println(st.Exclaim())
}

func CaseFunc() {
	f := w.NewF(func() int { return 7 })
	fmt.Println(f.Call())
}

func main() {}
`;

const NAMED_EXPORTS = ["CaseInt", "CaseSlice", "CaseStr", "CaseFunc"];

const runNamedSuite = lazyHybridProjectSuite(
	{ "w/w.go": NAMED_W, "main.go": NAMED_MAIN },
	{ exports: NAMED_EXPORTS },
);

test("a method on a named int type reaches a JS consumer", async () => {
	const res = await runNamedSuite("CaseInt");
	assertEqual(res.lines.join("\n"), "10");
});

test("a method on a named []int type reaches a JS consumer", async () => {
	const res = await runNamedSuite("CaseSlice");
	assertEqual(res.lines.join("\n"), "6");
});

test("a method on a named string type reaches a JS consumer", async () => {
	const res = await runNamedSuite("CaseStr");
	assertEqual(res.lines.join("\n"), "hi!");
});

test("a method on a named func type reaches a JS consumer", async () => {
	const res = await runNamedSuite("CaseFunc");
	assertEqual(res.lines.join("\n"), "7");
});

test("the both-target control calls the same methods through their JS class", async () => {
	const runBoth = lazyHybridProjectSuite(
		{
			"w/w.go": NAMED_W.replace("target wasm", "target both"),
			"main.go": NAMED_MAIN,
		},
		{ exports: NAMED_EXPORTS },
	);
	const int = await runBoth("CaseInt");
	assertEqual(int.lines.join("\n"), "10");
	const slice = await runBoth("CaseSlice");
	assertEqual(slice.lines.join("\n"), "6");
	const str = await runBoth("CaseStr");
	assertEqual(str.lines.join("\n"), "hi!");
	const fn = await runBoth("CaseFunc");
	assertEqual(fn.lines.join("\n"), "7");
});

// ── Hardening 2 phase 7: errors keep Unwrap and their dynamic type ──
//
// A wasm error crossing the facade keeps its chain and its dynamic type: the
// facade error carries a bound `Unwrap` (single and joined forms), so
// `errors.Is`/`Unwrap` walk it, and the error is wrapped in the handle class
// of its dynamic type, so `errors.As` and type assertions match.  An unwrapped
// error's message and nil Unwrap stay correct.

const ERRORS_W = `//gofront:target wasm
package w

import (
	"errors"
	"fmt"
)

var ErrNotFound = errors.New("not found")

type PathError struct {
	Path string
	Err  error
}

func (e *PathError) Error() string { return fmt.Sprintf("open %s: %v", e.Path, e.Err) }

type ValueErr struct{}

func (e ValueErr) Error() string { return "value error" }

func Wrap() error { return fmt.Errorf("x: %w", ErrNotFound) }
func WrapPath() error { return &PathError{Path: "/a", Err: ErrNotFound} }
func WrapValue() error { return ValueErr{} }
func WrapPtr() error { return &ValueErr{} }
func Joined() error { return errors.Join(ErrNotFound, errors.New("second")) }
func Plain() error { return errors.New("plain") }

func IsValueErr(e error) bool {
	_, ok := e.(ValueErr)
	return ok
}
`;

const ERRORS_MAIN = `package main

import (
	"errors"
	"fmt"

	"./w"
)

func CaseIsWrapped() {
	fmt.Println(errors.Is(w.Wrap(), w.ErrNotFound))
}

func CaseUnwrap() {
	fmt.Println(errors.Unwrap(w.Wrap()))
}

func CaseUnwrapPlain() {
	fmt.Println(errors.Unwrap(w.Plain()))
}

func CaseJoinIs() {
	fmt.Println(errors.Is(w.Joined(), w.ErrNotFound))
}

func CaseJoinUnwrap() {
	fmt.Println(errors.Unwrap(w.Joined()))
}

func CaseAsPtr() {
	var pe *w.PathError
	fmt.Println(errors.As(w.WrapPath(), &pe), pe)
}

func CaseAsMiss() {
	var pe *w.PathError
	fmt.Println(errors.As(w.Wrap(), &pe))
}

func CaseAsValue() {
	var v w.ValueErr
	fmt.Println(errors.As(w.WrapValue(), &v))
}

func CaseRoundTripValue() {
	fmt.Println(w.IsValueErr(w.WrapValue()))
}

func CaseRoundTripPtr() {
	fmt.Println(w.IsValueErr(w.WrapPtr()))
}

func CasePlainError() {
	fmt.Println(w.Plain().Error())
}

func main() {}
`;

const runErrorsSuite = lazyHybridProjectSuite(
	{ "w/w.go": ERRORS_W, "main.go": ERRORS_MAIN },
	{
		exports: [
			"CaseIsWrapped",
			"CaseUnwrap",
			"CaseUnwrapPlain",
			"CaseJoinIs",
			"CaseJoinUnwrap",
			"CaseAsPtr",
			"CaseAsMiss",
			"CaseAsValue",
			"CaseRoundTripValue",
			"CaseRoundTripPtr",
			"CasePlainError",
		],
	},
);

test("errors.Is sees through %w wrapping across the facade", async () => {
	const res = await runErrorsSuite("CaseIsWrapped");
	assertEqual(res.lines.join("\n"), "true");
});

test("errors.Unwrap returns the wrapped error across the facade", async () => {
	const res = await runErrorsSuite("CaseUnwrap");
	assertEqual(res.lines.join("\n"), "not found");
});

test("errors.Unwrap of an unwrapped error is nil", async () => {
	const res = await runErrorsSuite("CaseUnwrapPlain");
	assertEqual(res.lines.join("\n"), "<nil>");
});

test("errors.Is walks errors.Join across the facade", async () => {
	const res = await runErrorsSuite("CaseJoinIs");
	assertEqual(res.lines.join("\n"), "true");
});

test("errors.Unwrap of a joined error is nil (only the single form unwraps)", async () => {
	const res = await runErrorsSuite("CaseJoinUnwrap");
	assertEqual(res.lines.join("\n"), "<nil>");
});

test("errors.As matches *PathError across the facade", async () => {
	const res = await runErrorsSuite("CaseAsPtr");
	assertEqual(res.lines.join("\n"), "true open /a: not found");
});

test("errors.As does not match a chain without the target type", async () => {
	const res = await runErrorsSuite("CaseAsMiss");
	assertEqual(res.lines.join("\n"), "false");
});

test("errors.As matches a value-receiver type across the facade", async () => {
	const res = await runErrorsSuite("CaseAsValue");
	assertEqual(res.lines.join("\n"), "true");
});

test("a value-form error sent back to wasm keeps its form", async () => {
	const res = await runErrorsSuite("CaseRoundTripValue");
	assertEqual(res.lines.join("\n"), "true");
});

test("a pointer-form error sent back does not match the value type", async () => {
	const res = await runErrorsSuite("CaseRoundTripPtr");
	assertEqual(res.lines.join("\n"), "false");
});

test("an unwrapped error still reports its message", async () => {
	const res = await runErrorsSuite("CasePlainError");
	assertEqual(res.lines.join("\n"), "plain");
});

// ── Hardening 2 phase 7 review fixes: value-form errors keep Unwrap and form ──
//
// A value-form error crosses the facade as its iface box. The unwrap helpers
// deref the box before calling the method (a bare struct-ref cast trapped on
// it), and errout marks the handle value/pointer so `err.(T)` and `err.(*T)`
// reject the form Go rejects.

const ERRFORM_W = `//gofront:target wasm
package w

import (
	"errors"
	"fmt"
)

var ErrA = errors.New("a")
var ErrB = errors.New("b")

type Pee struct{}

func (e Pee) Error() string   { return "pee" }
func (e Pee) Unwrap() error   { return ErrA }

type Multi struct{}

func (e Multi) Error() string   { return "multi" }
func (e Multi) Unwrap() []error { return []error{ErrA, ErrB} }

type ValueErr struct{}

func (e ValueErr) Error() string { return "value error" }

func Val() error          { return Pee{} }
func WrappedValue() error { return fmt.Errorf("w: %w", Pee{}) }
func MultiVal() error     { return Multi{} }
func WrapValue() error    { return ValueErr{} }
func WrapPtr() error      { return &ValueErr{} }
`;

const ERRFORM_MAIN = `package main

import (
	"errors"
	"fmt"

	"./w"
)

func CaseIsValue() {
	fmt.Println(errors.Is(w.Val(), w.ErrA))
}
func CaseIsWrappedValue() {
	fmt.Println(errors.Is(w.WrappedValue(), w.ErrA))
}
func CaseIsMultiValue() {
	fmt.Println(errors.Is(w.MultiVal(), w.ErrA))
}
func CaseAssertValueOnPtr() {
	e := w.WrapPtr()
	_, ok := e.(w.ValueErr)
	fmt.Println(ok)
}
func CaseAssertPtrOnValue() {
	e := w.WrapValue()
	_, ok := e.(*w.ValueErr)
	fmt.Println(ok)
}
func CaseAsPtrAsValue() {
	var v w.ValueErr
	fmt.Println(errors.As(w.WrapPtr(), &v))
}
func CaseAsValueAsPtr() {
	var p *w.ValueErr
	fmt.Println(errors.As(w.WrapValue(), &p))
}

func main() {}
`;

const runErrFormSuite = lazyHybridProjectSuite(
	{ "w/w.go": ERRFORM_W, "main.go": ERRFORM_MAIN },
	{
		exports: [
			"CaseIsValue",
			"CaseIsWrappedValue",
			"CaseIsMultiValue",
			"CaseAssertValueOnPtr",
			"CaseAssertPtrOnValue",
			"CaseAsPtrAsValue",
			"CaseAsValueAsPtr",
		],
	},
);

test("errors.Is unwraps a value-form error across the facade", async () => {
	const res = await runErrFormSuite("CaseIsValue");
	assertEqual(res.lines.join("\n"), "true");
});

test("errors.Is unwraps a value-form error wrapped with %w", async () => {
	const res = await runErrFormSuite("CaseIsWrappedValue");
	assertEqual(res.lines.join("\n"), "true");
});

test("errors.Is unwraps a value-form error with a multi Unwrap", async () => {
	const res = await runErrFormSuite("CaseIsMultiValue");
	assertEqual(res.lines.join("\n"), "true");
});

test("a pointer-form error does not match the value type assertion", async () => {
	const res = await runErrFormSuite("CaseAssertValueOnPtr");
	assertEqual(res.lines.join("\n"), "false");
});

test("a value-form error does not match the pointer type assertion", async () => {
	const res = await runErrFormSuite("CaseAssertPtrOnValue");
	assertEqual(res.lines.join("\n"), "false");
});

test("errors.As does not match a pointer-form error against a value target", async () => {
	const res = await runErrFormSuite("CaseAsPtrAsValue");
	assertEqual(res.lines.join("\n"), "false");
});

test("errors.As does not match a value-form error against a pointer target", async () => {
	const res = await runErrFormSuite("CaseAsValueAsPtr");
	assertEqual(res.lines.join("\n"), "false");
});

// ── Hardening 2 phase 7: typed panic values ──
//
// A panic value crossing the facade keeps its Go type: the consumer's
// recover() gets the value, not its message.  An error keeps its chain
// (`errors.Is` holds against the wrapped sentinel), a scalar keeps its type
// (`r.(int)` is 42), a struct keeps its dynamic type (`r.(w.T)` sees the
// fields), and a plain string is recovered as the string it is.  An
// unrecovered panic still reports its value's text.

const PANIC_W = `//gofront:target wasm
package w

import (
	"errors"
	"fmt"
)

var ErrNotFound = errors.New("not found")

type T struct{ X int }

func Wrap() error { return fmt.Errorf("x: %w", ErrNotFound) }

func BoomErr() { panic(Wrap()) }
func BoomInt() { panic(42) }
func BoomT() { panic(T{X: 7}) }
func BoomStr() { panic("s") }
func BoomUnrec() { panic(42) }
`;

const PANIC_MAIN = `package main

import (
	"./w"
	"errors"
	"fmt"
)

func CaseErr() {
	defer func() {
		if r := recover(); r != nil {
			err, ok := r.(error)
			fmt.Println(ok)
			if ok {
				fmt.Println(err.Error())
				fmt.Println(errors.Is(err, w.ErrNotFound))
			}
		}
	}()
	w.BoomErr()
}

func CaseInt() {
	defer func() {
		if r := recover(); r != nil {
			v, ok := r.(int)
			fmt.Println(ok, v)
		}
	}()
	w.BoomInt()
}

func CaseT() {
	defer func() {
		if r := recover(); r != nil {
			v, ok := r.(w.T)
			fmt.Println(ok)
			if ok {
				fmt.Println(v.X)
			}
		}
	}()
	w.BoomT()
}

func CaseStr() {
	defer func() {
		if r := recover(); r != nil {
			v, ok := r.(string)
			fmt.Println(ok, v)
		}
	}()
	w.BoomStr()
}

func CaseUnrec() { w.BoomUnrec() }

func main() {}
`;

const runPanicSuite = lazyHybridProjectSuite(
	{ "w/w.go": PANIC_W, "main.go": PANIC_MAIN },
	{
		exports: ["CaseErr", "CaseInt", "CaseT", "CaseStr", "CaseUnrec"],
	},
);

test("a panic error recovered across the facade keeps its type and chain (Task 7.2)", async () => {
	const res = await runPanicSuite("CaseErr");
	assertEqual(res.lines.join("\n"), "true\nx: not found\ntrue");
});

test("panic(42) recovered across the facade asserts as int (Task 7.2)", async () => {
	const res = await runPanicSuite("CaseInt");
	assertEqual(res.lines.join("\n"), "true 42");
});

test("a panicked wasm struct recovered across the facade keeps its type (Task 7.2)", async () => {
	const res = await runPanicSuite("CaseT");
	assertEqual(res.lines.join("\n"), "true\n7");
});

test('panic("s") is recovered as the string it is (Task 7.2)', async () => {
	const res = await runPanicSuite("CaseStr");
	assertEqual(res.lines.join("\n"), "true s");
});

test("an unrecovered panic still reports its value", async () => {
	let caught = null;
	try {
		await runPanicSuite("CaseUnrec");
	} catch (e) {
		caught = e;
	}
	assert(caught !== null, "expected the panic to surface");
	assertEqual(caught.message, "42");
});

// A type switch can build a value's iface box before the value itself is
// boxed, so the box carries the case's bare type expression.  An unrecovered
// panic whose value lives in such a box must still report the value, not
// `[panic object]`.

const PANIC_TSBOX_W = `//gofront:target wasm
package w

func BoomTyped(v any) {
	switch v.(type) {
	case int:
	}
	panic(v)
}
`;

const PANIC_TSBOX_MAIN = `package main

import (
	"./w"
)

func CaseTsBox() { w.BoomTyped(42) }

func main() {}
`;

const runPanicTsBoxSuite = lazyHybridProjectSuite(
	{ "w/w.go": PANIC_TSBOX_W, "main.go": PANIC_TSBOX_MAIN },
	{ exports: ["CaseTsBox"] },
);

test("an unrecovered panic reports its value when a type switch built its box (Task 7.2)", async () => {
	let caught = null;
	try {
		await runPanicTsBoxSuite("CaseTsBox");
	} catch (e) {
		caught = e;
	}
	assert(caught !== null, "expected the panic to surface");
	assertEqual(caught.message, "42");
});

// Comparing two `any` values whose dynamic type is uncomparable (a struct
// with a slice field) panics in Go.  A struct that crosses the surface only
// through an `any` parameter gets its iface box from the crossing table with
// no underlying type attached, and that box must still be seen as
// uncomparable.

const UNCOMPARABLE_W = `//gofront:target wasm
package w

type S struct{ Items []int }

func Take(v any) {}

func Cmp() bool {
	var a any = S{Items: []int{1}}
	var b any = S{Items: []int{2}}
	return a == b
}
`;

const UNCOMPARABLE_MAIN = `package main

import (
	"./w"
	"fmt"
)

func CaseTake() { w.Take(w.S{Items: []int{1}}) }

func CaseCmp() {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println(r)
		}
	}()
	fmt.Println(w.Cmp())
}

func main() {}
`;

const runUncomparableSuite = lazyHybridProjectSuite(
	{ "w/w.go": UNCOMPARABLE_W, "main.go": UNCOMPARABLE_MAIN },
	{ exports: ["CaseTake", "CaseCmp"] },
);

test("comparing any values holding an uncomparable wasm struct panics as Go does (Task 7.2)", async () => {
	const res = await runUncomparableSuite("CaseCmp");
	assertEqual(
		res.lines.join("\n"),
		"runtime error: comparing uncomparable type",
	);
});

test("wasm named non-struct types box into JS interfaces and fmt.Stringer/error", async () => {
	const built = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

type C int
func (c C) Double() C { return c * 2 }

type Label string
func (l Label) String() string { return "[" + string(l) + "]" }

type Meter int
func (m Meter) String() string { return "M" }

type Acc int
func (a *Acc) Inc() { *a++ }

type NamedErr string
func (e NamedErr) Error() string { return "E:" + string(e) }
`,
		"main.go": `package main

import (
	"fmt"
	"./w"
)

type Doubler interface { Double() w.C }
type Incer interface { Inc() }

func main() {
	var d Doubler = w.C(3)
	a := w.Acc(10)
	var inc Incer = &a
	inc.Inc()
	var me w.NamedErr
	fmt.Println(d.Double(), w.Label("hi"), w.Meter(5), a, me)
}
`,
	});
	assertEqual(built.lines.join("\n"), "6 [hi] M 11 E:");
});

test("init-only wasm package with no exports loads cleanly", async () => {
	const built = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

func init() { println("w-init") }
`,
		"main.go": `package main

import _ "./w"

func main() { println("main") }
`,
	});
	assertEqual(built.lines.join("\n"), "w-init\nmain");
});

test("wasm named non-struct type with pointer-receiver Unwrap() []error works in errors.Is", async () => {
	const built = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

import "errors"

var ErrA = errors.New("a")
var ErrB = errors.New("b")

type MultiErr string
func (e *MultiErr) Error() string { return string(*e) }
func (e *MultiErr) Unwrap() []error { return []error{ErrA, ErrB} }
`,
		"main.go": `package main

import (
	"errors"
	"fmt"
	"./w"
)

func main() {
	m := w.MultiErr("both")
	var e error = &m
	fmt.Println(e.Error(), errors.Is(e, w.ErrA), errors.Is(e, w.ErrB))
}
`,
	});
	assertEqual(built.lines.join("\n"), "both true true");
});

test("wasm panic(errors.New) crosses as error even without error on exported signatures", async () => {
	const built = await compileHybridProject({
		"w/w.go": `//gofront:target wasm
package w

import "errors"

func Boom() { panic(errors.New("kaboom")) }
`,
		"main.go": `package main

import (
	"fmt"
	"./w"
)

func main() {
	defer func() {
		r := recover()
		e, ok := r.(error)
		fmt.Println("ok:", ok, "err:", e)
	}()
	w.Boom()
}
`,
	});
	assertEqual(built.lines.join("\n"), "ok: true err: kaboom");
});
