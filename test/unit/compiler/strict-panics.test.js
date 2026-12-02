// GoFront test suite — strict-mode runtime panics (Task 0.16a)
//
// `both` packages panic in JS exactly where WASM does: out-of-range slice,
// array and string indexing, writes to a nil map, and field access through a
// nil struct pointer.  `js` packages keep JavaScript's behaviour.

import { fileURLToPath } from "node:url";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertJsTargetsOutput,
	assertProgramOutput,
	assertWasmProgramOutput,
	compile,
	compileHybrid,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

// A `both` package whose Main recovers and returns the panic message.
function recovered(body, decls = "") {
	return `package main
import "fmt"
type P struct{ X int }
func three() int { return 3 }
${decls}
func Main() (res string) {
	defer func() {
		if r := recover(); r != nil { res = fmt.Sprintf("%v", r) }
	}()
	${body}
	return "nopanic"
}`;
}

function panicMessage(body, decls) {
	const res = compileHybrid(recovered(body, decls)).run("Main");
	assertEqual(res.jsRes, res.wasmRes, "JS and WASM disagree");
	return res.jsRes;
}

section("Strict panics — index out of range");

test("xs[5] on a 3-element slice", () => {
	assertEqual(
		panicMessage("xs := []int{1, 2, 3}; i := 5; _ = xs[i]"),
		"runtime error: index out of range [5] with length 3",
	);
});

test("xs[-1]", () => {
	assertEqual(
		panicMessage("xs := []int{1, 2, 3}; i := -1; _ = xs[i]"),
		"runtime error: index out of range [-1]",
	);
});

test("s[len(s)] on a string", () => {
	assertEqual(
		panicMessage(`s := "abc"; _ = s[len(s)]`),
		"runtime error: index out of range [3] with length 3",
	);
});

test("arr[i] with a runtime i out of range (read and write)", () => {
	assertEqual(
		panicMessage("var a [3]int; i := 4; _ = a[i]"),
		"runtime error: index out of range [4] with length 3",
	);
	assertEqual(
		panicMessage("var a [3]int; a[three()] = 1"),
		"runtime error: index out of range [3] with length 3",
	);
});

test("writes, compound assignments and ++ out of range", () => {
	assertEqual(
		panicMessage("xs := []int{1, 2, 3}; xs[three()] = 1"),
		"runtime error: index out of range [3] with length 3",
	);
	assertEqual(
		panicMessage("xs := []int{1, 2, 3}; xs[three()] += 1"),
		"runtime error: index out of range [3] with length 3",
	);
	assertEqual(
		panicMessage("xs := []float64{1}; i := 1; xs[i]++"),
		"runtime error: index out of range [1] with length 1",
	);
});

test("index into a resliced slice and a nil slice", () => {
	assertEqual(
		panicMessage("xs := []int{1, 2, 3}; ys := xs[1:]; _ = ys[2]"),
		"runtime error: index out of range [2] with length 2",
	);
	assertEqual(
		panicMessage("var xs []int; _ = xs[0]"),
		"runtime error: index out of range [0] with length 0",
	);
});

test("in-range reads and writes are unchanged", () => {
	assertEqual(
		panicMessage(`xs := []int{1, 2, 3}
	xs[1] += 10
	xs[2]++
	s := "abc"
	var a [2]int
	a[1] = 7
	if xs[1] + xs[2] + int(s[2]) + a[1] != 12 + 4 + 99 + 7 { return "bad" }`),
		"nopanic",
	);
});

test("an unrecovered index panic has the same message on both backends", () => {
	const h = compileHybrid(`package main
func Main() int { xs := []int{1}; i := 2; return xs[i] }`);
	let err = null;
	try {
		h.run("Main");
	} catch (e) {
		err = e;
	}
	assertEqual(err, null, "compileHybrid compares both messages");
});

section("Strict panics — nil maps and nil pointers");

test("a write to a nil map panics", () => {
	assertEqual(
		panicMessage(`var m map[string]int; m["k"] = 1`),
		"assignment to entry in nil map",
	);
	assertEqual(
		panicMessage(`var m map[string]int; m["k"] += 1`),
		"assignment to entry in nil map",
	);
	assertEqual(
		panicMessage(`var m map[string]int; m["k"]++`),
		"assignment to entry in nil map",
	);
});

test("a nil map field and a missing inner map panic on write", () => {
	assertEqual(
		panicMessage(`var h H; h.M["k"] = 1`, "type H struct{ M map[string]int }"),
		"assignment to entry in nil map",
	);
	assertEqual(
		panicMessage(`mm := map[string]map[string]int{}; mm["a"]["b"] = 1`),
		"assignment to entry in nil map",
	);
});

test("reads, comma-ok, len, range and delete on a nil map do not panic", () => {
	assertEqual(
		panicMessage(`var m map[string]int
	v, ok := m["k"]
	n := 0
	for range m { n++ }
	delete(m, "k")
	if v != 0 || ok || m["x"] != 0 || len(m) != 0 || n != 0 { return "bad" }`),
		"nopanic",
	);
});

test("writes to a made map still work", () => {
	assertEqual(
		panicMessage(`m := map[string]int{}
	m["a"] = 1
	m["a"] += 2
	m["a"]++
	if m["a"] != 4 { return "bad" }`),
		"nopanic",
	);
});

test("p.X through a nil pointer panics with Go's message (recovered)", () => {
	for (const body of [
		"var p *P; _ = p.X",
		"var p *P; p.X = 1",
		"var p *P; p.X += 1",
		"var p *P; p.X++",
		"var p *P; _ = readX(p)",
	]) {
		assertEqual(
			panicMessage(body, "func readX(p *P) int { return p.X }"),
			"runtime error: invalid memory address or nil pointer dereference",
			body,
		);
	}
});

test("p.X through a non-nil pointer is unchanged", () => {
	assertEqual(
		panicMessage(`p := &P{X: 2}
	p.X = 3
	p.X += 1
	p.X++
	if p.X != 5 { return "bad" }`),
		"nopanic",
	);
});

test("an unrecovered nil dereference has the same message on both backends", () => {
	const h = compileHybrid(`package main
type P struct{ X int }
func Main() int { var p *P; p.X = 3; return p.X }`);
	let err = null;
	try {
		h.run("Main");
	} catch (e) {
		err = e;
	}
	assertEqual(err, null, "compileHybrid compares both messages");
});

section("Strict panics — index-check elision (Task 0.16b)");

// JS for a `both` package whose Main is `body`, and its bounds helper calls.
function boundsChecks(body, params = "xs []int") {
	const { js, errors } = compile(
		`package main
func three() int { return 3 }
func Main(${params}) int {
	s := 0
	${body}
	return s
}`,
		{ target: "both" },
	);
	assertEqual(errors.map((e) => e.message).join("\n"), "");
	const main = js.slice(js.indexOf("function Main("));
	return (main.match(/__at\(|__ix\(/g) ?? []).length;
}

test("for i := range xs { xs[i] = 0 } emits no check", () => {
	assertEqual(boundsChecks("for i := range xs { xs[i] = 0 }"), 0);
	assertEqual(
		boundsChecks("for i, v := range xs { xs[i] += v; s += xs[i] }"),
		0,
	);
});

test("for i := 0; i < len(xs); i++ { s += xs[i] } emits no check", () => {
	assertEqual(boundsChecks("for i := 0; i < len(xs); i++ { s += xs[i] }"), 0);
	assertEqual(boundsChecks("for i := 1; i < len(xs); i++ { xs[i]++ }"), 0);
});

test("constant in-range indexes into arrays emit no check", () => {
	assertEqual(
		boundsChecks("var a [3]int; a[0] = 1; a[2] = a[0] + a[1]; s = a[2]", ""),
		0,
	);
});

test("a body that reassigns xs or i keeps the checks", () => {
	assert(boundsChecks("for i := range xs { xs = xs[1:]; s += xs[i] }") > 0);
	assert(boundsChecks("for i := range xs { i += 1; s += xs[i] }") > 0);
	assert(
		boundsChecks("for i := 0; i < len(xs); i++ { xs = nil; s += xs[i] }") > 0,
	);
	assert(boundsChecks("for i := 0; i < len(xs); i++ { i++; s += xs[i] }") > 0);
});

test("other indexes keep their checks", () => {
	// A different slice, an offset index, a shadowing declaration, a slice
	// written by a closure, an address-taken slice, and a slice index.
	assert(boundsChecks("for i := range xs { s += ys[i] }", "xs, ys []int") > 0);
	assert(boundsChecks("for i := range xs { s += xs[i+1] }") > 0);
	assert(boundsChecks("for i := range xs { xs := xs[:1]; s += xs[i] }") > 0);
	assert(
		boundsChecks(
			"f := func() { xs = nil }; for i := range xs { f(); s += xs[i] }",
		) > 0,
	);
	assert(
		boundsChecks("p := &xs; for i := range xs { *p = nil; s += xs[i] }") > 0,
	);
	assert(boundsChecks("for i := 0; i <= len(xs); i++ { s += xs[i] }") > 0);
	assert(boundsChecks("for i := -1; i < len(xs); i++ { s += xs[i] }") > 0);
	assert(boundsChecks("s = xs[0]") > 0);
});

test("a range value variable or type-switch binding that shadows keeps the checks", () => {
	// Each body indexes a shadowing xs or i, so the loop proves nothing.
	const a =
		"xs := [][]int{{1}, {2}, {3}}; for i, xs := range xs { s += xs[i] }";
	const b =
		"for i := range xs { switch xs := other.(type) { case []int: s += xs[i] } }";
	const c =
		"for i := range xs { _ = i; switch i := other.(type) { case int: s += xs[i] } }";
	assert(boundsChecks(a, "") > 0);
	assert(boundsChecks(b, "xs []int, other any") > 0);
	assert(boundsChecks(c, "xs []int, other any") > 0);
	assertEqual(
		panicMessage(`s := 0; ${a}; _ = s`),
		"runtime error: index out of range [1] with length 1",
	);
	assertEqual(
		panicMessage(
			`s := 0; xs := []int{1, 2, 3}; var other any = []int{7}; ${b}; _ = s`,
		),
		"runtime error: index out of range [1] with length 1",
	);
	assertEqual(
		panicMessage(
			`s := 0; xs := []int{1, 2, 3}; var other any = 9; ${c}; _ = s`,
		),
		"runtime error: index out of range [9] with length 3",
	);
});

test("a package-level slice keeps its checks (only locals are analysed)", () => {
	const { js, errors } = compile(
		`package main
var xs = []int{1, 2, 3}
func Main() int {
	s := 0
	for i := range xs { s += xs[i] }
	return s
}`,
		{ target: "both" },
	);
	assertEqual(errors.length, 0);
	assert(js.slice(js.indexOf("function Main(")).includes("__at("));
});

test("elided loops still compute the same results (parity)", () => {
	const h = compileHybrid(`package main
func Main() int {
	xs := []int{1, 2, 3, 4}
	s := 0
	for i := range xs { xs[i] *= 2 }
	for i := 0; i < len(xs); i++ { s += xs[i] }
	var a [3]int
	a[0] = s
	a[2] = a[0] + 1
	return a[2]
}`);
	assertEqual(Number(h.run("Main").wasmRes), 21);
});

section("Strict panics — js packages are unchanged");

test("a js package emits no bounds, nil-map or nil-pointer helpers", () => {
	const { js, errors } = compile(
		`package main
type P struct{ X int }
func main() {
	xs := []int{1, 2, 3}
	i := 1
	xs[i] = xs[i] + 1
	s := "abc"
	var m map[string]int
	m = map[string]int{}
	m["k"] = 1
	p := &P{}
	p.X = int(s[i])
	console.log(xs[i], p.X, m["k"])
}`,
		{ target: "js" },
	);
	assertEqual(errors.length, 0);
	for (const helper of ["__at(", "__ix(", "__nilmap", "__mw(", "__nilcall("])
		assert(!js.includes(helper), `unexpected ${helper} in js output`);
});

section("Nil dereference panics with Go's message");

const NIL_DEREF =
	"runtime error: invalid memory address or nil pointer dereference";

function recoveredNilDeref(body, decls = "") {
	const src = `package main
import "fmt"
type S struct{ A int }
type T struct{ A int }
${decls}
func main() {
	defer func() { fmt.Println(recover()) }()
	${body}
}`;
	const outs = [];
	for (const target of ["js", "both"]) {
		const { js, errors } = compile(src, { target });
		assertEqual(errors.map((e) => e.message).join("\n"), "");
		outs.push(runJs(js));
	}
	assertEqual(outs[0], outs[1], "js and both disagree");
	return outs[0];
}

for (const [name, body] of [
	["a field read through a nil struct pointer", "var p *S; _ = p.A"],
	["assigning through a nil struct pointer", "var p *T; *p = T{1}"],
	[
		"dereferencing a nil pointer held in an any",
		"var e any = (*T)(nil); x := *e.(*T); fmt.Println(x)",
	],
	["assigning through a nil int pointer", "var p *int; *p = 3"],
	["indexing a nil array pointer", "var ap *[3]int; fmt.Println(ap[1])"],
	["copying a nil array pointer", "var ap *[3]int; a := *ap; fmt.Println(a)"],
]) {
	test(`${name} recovers Go's nil dereference message`, () => {
		assertEqual(recoveredNilDeref(body), NIL_DEREF);
	});
}

test("a TypeError that is not a null access keeps its own message", () => {
	assertEqual(
		recoveredNilDeref(`var f func(); f()`).includes("nil pointer dereference"),
		false,
	);
});

section("Strict panics — make with a negative length or capacity");

test("make([]T, n) with negative n panics with Go's message", () => {
	assertEqual(
		panicMessage("n := -1; _ = make([]int, n)"),
		"runtime error: makeslice: len out of range",
	);
	assertEqual(
		panicMessage("n := -1; _ = make([]P, n)"),
		"runtime error: makeslice: len out of range",
	);
});

test("make([]T, 0, n) with negative n panics with Go's cap message", () => {
	assertEqual(
		panicMessage("n := -1; _ = make([]int, 0, n)"),
		"runtime error: makeslice: cap out of range",
	);
	assertEqual(
		panicMessage("n := 3; c := 1; _ = make([]int, n, c)"),
		"runtime error: makeslice: cap out of range",
	);
});

test("make with valid lengths is unchanged", () => {
	assertEqual(
		panicMessage(
			'n := 2; xs := make([]int, n, n+1); if len(xs) != 2 || cap(xs) != 3 { return "bad" }',
		),
		"nopanic",
	);
});

section("Slice-bounds panics carry Go's bounds text");

// Runs each closure and prints the panic it recovers.
const TRY = `func try(name string, f func()) {
	defer func() { fmt.Println(name, recover()) }()
	f()
}
`;

const SLICE_PRELUDE = `package main

import "fmt"

${TRY}`;

test("a slice with low above high names both bounds", async () => {
	await assertAllTargetsOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := []int{1, 2, 3}
	lo, hi := 2, 1
	try("p06", func() { _ = xs[lo:hi] })
	try("ok", func() { _ = xs[1:2] })
}
`,
		"p06 runtime error: slice bounds out of range [2:1]\nok <nil>\n",
	);
});

test("a slice high above the capacity names the capacity", async () => {
	await assertAllTargetsOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := []int{1, 2, 3}
	n := 5
	try("p07", func() { _ = xs[:n] })
}
`,
		"p07 runtime error: slice bounds out of range [:5] with capacity 3\n",
	);
});

test("two- and three-index slices of a slice with capacity", async () => {
	await assertAllTargetsOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := make([]int, 3, 5)
	a, b, c, neg, nine := 4, 2, 1, -1, 9
	try("lo above len", func() { _ = xs[a:] })
	try("max above cap", func() { _ = xs[:b:nine] })
	try("high above max", func() { _ = xs[:b:c] })
	try("low above high", func() { _ = xs[a:b:a] })
	try("negative low", func() { _ = xs[neg:] })
	try("negative high", func() { _ = xs[:neg] })
	try("negative max", func() { _ = xs[:b:neg] })
	try("negative 3-index high", func() { _ = xs[:neg:a] })
	try("negative 3-index low", func() { _ = xs[neg:b:a] })
	try("high above cap", func() { _ = xs[:6+c-c] })
	try("ok", func() { _ = xs[:5] })
}
`,
		`lo above len runtime error: slice bounds out of range [4:3]
max above cap runtime error: slice bounds out of range [::9] with capacity 5
high above max runtime error: slice bounds out of range [:2:1]
low above high runtime error: slice bounds out of range [4:2:]
negative low runtime error: slice bounds out of range [-1:]
negative high runtime error: slice bounds out of range [:-1]
negative max runtime error: slice bounds out of range [::-1]
negative 3-index high runtime error: slice bounds out of range [:-1:]
negative 3-index low runtime error: slice bounds out of range [-1::]
high above cap runtime error: slice bounds out of range [:6] with capacity 5
ok <nil>
`,
	);
});

test("slicing an array or an array pointer names the length", async () => {
	await assertAllTargetsOutput(
		`${SLICE_PRELUDE}
func main() {
	var arr [3]int
	p := &arr
	lo, hi, n := 2, 1, 7
	try("arr low above high", func() { _ = arr[lo:hi] })
	try("arr high", func() { _ = arr[:n] })
	try("arr max", func() { _ = arr[:lo:n] })
	try("ptr high", func() { _ = p[:n] })
	try("ok", func() { _ = arr[1:3] })
}
`,
		`arr low above high runtime error: slice bounds out of range [2:1]
arr high runtime error: slice bounds out of range [:7] with length 3
arr max runtime error: slice bounds out of range [::7] with length 3
ptr high runtime error: slice bounds out of range [:7] with length 3
ok <nil>
`,
	);
});

test("slice calls on slices keep the same emitted call", () => {
	const { js } = compile(`package main
func main() {
	xs := []int{1, 2, 3}
	lo, hi := 1, 2
	ys := xs[lo:hi]
	zs := xs[:hi:3]
	_, _ = ys, zs
}
`);
	assert(js.includes("__slice(xs, lo, hi)"), "2-index slice call changed");
	assert(js.includes("__slice(xs, 0, hi, 3)"), "3-index slice call changed");
});

section("String slicing in both packages checks its bounds");

test("a string slice out of range panics with Go's text in a both package", async () => {
	await assertProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	s := "abc"
	lo, hi, n, neg := 2, 1, 7, -1
	try("low above high", func() { _ = s[lo:hi] })
	try("high above length", func() { _ = s[:n] })
	try("low above length", func() { _ = s[n:] })
	try("negative low", func() { _ = s[neg:] })
	try("negative high", func() { _ = s[:neg] })
	try("ok", func() { fmt.Println(s[1:], s[:2], s[1:2], s[:], s[3:]) })
}
`,
		`low above high runtime error: slice bounds out of range [2:1]
high above length runtime error: slice bounds out of range [:7] with length 3
low above length runtime error: slice bounds out of range [7:3]
negative low runtime error: slice bounds out of range [-1:]
negative high runtime error: slice bounds out of range [:-1]
bc ab b abc 
ok <nil>
`,
	);
});

test("an in-range string slice in a js package emits the same s.slice call", () => {
	const src = `package main
func main() {
	s := "abc"
	lo, hi := 1, 2
	a, b := s[lo:hi], s[lo:]
	_, _ = a, b
}
`;
	const { js } = compile(src);
	assert(js.includes("s.slice(lo, hi)"), "2-index string slice changed");
	assert(js.includes("s.slice(lo)"), "1-index string slice changed");
	assert(!js.includes("__sslice"), "js package must not use the checked form");
	const strict = compile(src, { strict: true }).js;
	assert(strict.includes("__sslice(s, lo, hi)"), "both package is unchecked");
});

section("wasm slice bounds, indexes and make sizes keep their Go width");

test("a 64-bit slice bound of 2^32 or more panics with its full value", async () => {
	await assertProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := []int{1, 2, 3}
	var a [3]int
	s := "abc"
	n := 1 << 32
	try("F19", func() { _ = xs[:n] })
	try("F19a", func() { _ = a[:n] })
	try("F19lo", func() { _ = xs[(1<<32)+1:] })
	try("F19lo-var", func() { lo := (1 << 32) + 1; _ = xs[lo:2] })
	try("F19s", func() { _ = s[:n] })
	try("F19max", func() { _ = xs[:2:n] })
	try("F19neg", func() { m := -(1 << 32); _ = xs[m:] })
	try("index", func() { _ = xs[n] })
	try("ok", func() { _ = xs[1:3]; _ = s[1:] })
}
`,
		`F19 runtime error: slice bounds out of range [:4294967296] with capacity 3
F19a runtime error: slice bounds out of range [:4294967296] with length 3
F19lo runtime error: slice bounds out of range [4294967297:3]
F19lo-var runtime error: slice bounds out of range [4294967297:2]
F19s runtime error: slice bounds out of range [:4294967296] with length 3
F19max runtime error: slice bounds out of range [::4294967296] with capacity 3
F19neg runtime error: slice bounds out of range [-4294967296:]
index runtime error: index out of range [4294967296] with length 3
ok <nil>
`,
	);
});

test("a uint64 slice bound above 2^32 panics, and one above 2^63 prints unsigned", async () => {
	await assertProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := []int{1, 2, 3}
	var u uint64 = 1 << 40
	try("u64", func() { _ = xs[:u] })
}
`,
		"u64 runtime error: slice bounds out of range [:1099511627776] with capacity 3\n",
	);
	await assertWasmProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := make([]int, 3, 5)
	u := uint64(1) << 63
	try("hi", func() { _ = xs[:u] })
	try("lo", func() { _ = xs[u:] })
	try("max", func() { _ = xs[:1:u] })
	try("index", func() { _ = xs[u] })
	try("uint", func() { v := uint(1) << 63; _ = xs[v] })
	try("neg", func() { i := -5; _ = xs[i] })
}
`,
		`hi runtime error: slice bounds out of range [:9223372036854775808] with capacity 5
lo runtime error: slice bounds out of range [9223372036854775808:3]
max runtime error: slice bounds out of range [::9223372036854775808] with capacity 5
index runtime error: index out of range [9223372036854775808] with length 3
uint runtime error: index out of range [9223372036854775808] with length 3
neg runtime error: index out of range [-5]
`,
	);
});

test("a uint32 index or bound of 2^31 or more prints unsigned", async () => {
	await assertProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	xs := make([]int, 3, 5)
	s := "abc"
	var u32 uint32 = 1 << 31
	try("F22a", func() { _ = xs[:u32] })
	try("F22b", func() { _ = xs[u32] })
	try("F22s", func() { _ = s[u32] })
	try("F22lo", func() { _ = s[u32:] })
	try("F22max", func() { _ = xs[:1:u32] })
	var arr [3]int
	try("F22arr", func() { _ = arr[u32] })
	try("F22set", func() { xs[u32] = 1 })
	var u8 uint8 = 200
	try("u8", func() { _ = xs[u8] })
	try("ok", func() { var i uint32 = 2; _ = xs[i]; _ = xs[i:]; _ = s[i] })
}
`,
		`F22a runtime error: slice bounds out of range [:2147483648] with capacity 5
F22b runtime error: index out of range [2147483648] with length 3
F22s runtime error: index out of range [2147483648] with length 3
F22lo runtime error: slice bounds out of range [2147483648:3]
F22max runtime error: slice bounds out of range [::2147483648] with capacity 5
F22arr runtime error: index out of range [2147483648] with length 3
F22set runtime error: index out of range [2147483648] with length 3
u8 runtime error: index out of range [200] with length 3
ok <nil>
`,
	);
});

test("make with a 64-bit size beyond 2^31 panics with Go's make text on wasm", async () => {
	await assertWasmProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	n := 1 << 32
	try("len", func() { xs := make([]int, n); fmt.Println(len(xs)) })
	try("len-cap", func() { xs := make([]int, 0, n+1); fmt.Println(len(xs)) })
	try("len-big", func() { xs := make([]int, n, 3); fmt.Println(len(xs)) })
	try("neg", func() { m := -n; xs := make([]int, m); fmt.Println(len(xs)) })
	try("map", func() { m := make(map[int]int, n); fmt.Println(len(m)) })
	try("ok", func() { k := 3; xs := make([]int, k, k+1); fmt.Println(len(xs), cap(xs)) })
}
`,
		`len runtime error: makeslice: len out of range
len-cap runtime error: makeslice: cap out of range
len-big runtime error: makeslice: cap out of range
neg runtime error: makeslice: len out of range
0
map <nil>
3 4
ok <nil>
`,
	);
});

section("Strict panics — allocatable literal length");

test("a slice literal with a huge key compiles, and panics only when executed (js)", async () => {
	await assertJsTargetsOutput(
		`${SLICE_PRELUDE}
func main() {
	if false {
		_ = []int{1<<40: 1}
	}
	try("lit", func() { _ = []int{1<<40: 1} })
	try("lit32", func() { _ = []int{1<<32 + 2: 1} })
	n := 40
	try("make", func() { _ = make([]int, 1<<n) })
	try("makecap", func() { _ = make([]int, 0, 1<<n) })
	xs := []int{1<<20: 1}
	fmt.Println(len(xs), xs[1<<20], xs[0])
	fmt.Println("ok")
}
`,
		`lit runtime error: makeslice: len out of range
lit32 runtime error: makeslice: len out of range
make runtime error: makeslice: len out of range
makecap runtime error: makeslice: cap out of range
1048577 1 0
ok
`,
	);
});

test("a huge-key slice literal of structs and strings panics the same way (js)", async () => {
	await assertJsTargetsOutput(
		`${SLICE_PRELUDE}
type P struct{ X int }
type IntSlice []int
func (s IntSlice) Sum() (t int) { for _, v := range s { t += v }; return }
func main() {
	try("p", func() { _ = []P{1<<40: {X: 1}} })
	try("s", func() { _ = []string{1<<40: "a"} })
	try("named", func() { _ = IntSlice{1<<40: 1} })
	try("nested", func() { _ = [][]int{{1<<40: 1}} })
	try("makelit", func() { _ = make([]int, 5000000000) })
	ns := IntSlice{100: 5}
	fmt.Println(len(ns), ns[100], ns.Sum())
	ps := []P{100: {X: 7}}
	ss := []string{100: "z"}
	fmt.Println(len(ps), ps[100].X, ps[3].X, len(ss), ss[100], ss[3] == "")
}
`,
		`p runtime error: makeslice: len out of range
s runtime error: makeslice: len out of range
named runtime error: makeslice: len out of range
nested runtime error: makeslice: len out of range
makelit runtime error: makeslice: len out of range
101 5 5
101 7 0 101 z true
`,
	);
});

test("a slice literal past the allocatable length panics instead of wrapping on wasm", async () => {
	await assertWasmProgramOutput(
		`${SLICE_PRELUDE}
type IntSlice []int
func main() {
	if false {
		_ = []int{1<<40: 1}
	}
	try("lit", func() { _ = []int{1<<40: 1} })
	try("lit32", func() { _ = []int{1<<32 + 2: 1} })
	try("named", func() { _ = IntSlice{1<<40: 1} })
	try("str", func() { _ = []string{1<<40: "a"} })
	xs := []int{1<<20: 1}
	fmt.Println(len(xs), xs[1<<20], xs[0])
	fmt.Println("ok")
}
`,
		`lit runtime error: makeslice: len out of range
lit32 runtime error: makeslice: len out of range
named runtime error: makeslice: len out of range
str runtime error: makeslice: len out of range
1048577 1 0
ok
`,
	);
});

test("an elided &T slice literal past the allocatable length panics on every target", async () => {
	await assertAllTargetsOutput(
		`${SLICE_PRELUDE}
type IP *[]int
func main() {
	if false {
		_ = []*[]int{{1<<40: 1}}
	}
	try("elem", func() { _ = []*[]int{{1<<40: 1}} })
	try("map", func() { _ = map[string]*[]int{"a": {1<<40: 1}} })
	try("array", func() { _ = [2]*[]int{{4: 1}, {1<<40: 1}} })
	try("nested", func() { _ = [][]*[]int{{{1<<40: 1}}} })
	try("named", func() { _ = []IP{{1<<40: 1}} })
	try("addr", func() { _ = &[]int{1<<40: 1} })
	xs := []*[]int{{1<<20: 1}}
	fmt.Println(len(*xs[0]), (*xs[0])[1<<20])
}
`,
		`elem runtime error: makeslice: len out of range
map runtime error: makeslice: len out of range
array runtime error: makeslice: len out of range
nested runtime error: makeslice: len out of range
named runtime error: makeslice: len out of range
addr runtime error: makeslice: len out of range
1048577 1
`,
	);
});

// Go rejects or cannot allocate these arrays; GoFront compiles them and
// panics when one is built.
test("an array literal past the allocatable length panics on every target", async () => {
	await assertAllTargetsOutput(
		`${SLICE_PRELUDE}
type A [1 << 40]int
func main() {
	if false {
		_ = [...]int{1<<40: 1}
		_ = [1 << 40]int{}
		_ = A{}
	}
	try("ell", func() { a := [...]int{1<<32 + 2: 7}; fmt.Println(len(a), a[2]) })
	try("ell31", func() { a := [...]int{1<<31 - 1: 7}; fmt.Println(len(a)) })
	try("n31", func() { a := [1 << 31]int{1: 2}; fmt.Println(len(a)) })
	try("empty", func() { a := [1 << 40]int{}; fmt.Println(len(a)) })
	try("named", func() { a := A{3: 1}; fmt.Println(len(a)) })
	try("str", func() { a := [1 << 40]string{}; fmt.Println(len(a)) })
	try("elided", func() { a := [][1 << 40]int{{}}; fmt.Println(len(a)) })
	try("ptr", func() { a := []*[1 << 40]int{{}}; fmt.Println(len(a)) })
	a := [1 << 20]int{5: 1}
	fmt.Println(len(a), a[5])
}
`,
		`ell runtime: out of memory
ell31 runtime: out of memory
n31 runtime: out of memory
empty runtime: out of memory
named runtime: out of memory
str runtime: out of memory
elided runtime: out of memory
ptr runtime: out of memory
1048576 1
`,
	);
});

test("an int product or sum that overflows 32 bits is checked at its full value on wasm", async () => {
	await assertWasmProgramOutput(
		`${SLICE_PRELUDE}
func main() {
	a := make([]int, 70000)
	b := make([]int, 10)
	xs := []int{1, 2, 3}
	try("make", func() { _ = make([]int, len(a)*len(a)) })
	try("slice-hi", func() { _ = xs[:len(a)*len(a)] })
	try("index", func() { _ = xs[len(a)*len(a)] })
	try("slice-hi-sum", func() { _ = xs[:len(b)+2147483640] })
	try("index-sum", func() { _ = xs[len(b)+2147483640] })
	try("cmp", func() { fmt.Println(len(a)*len(a) > 5) })
	try("small", func() { _ = xs[len(xs)-1]; _ = xs[len(b)-9]; _ = xs[1+1] })
}
`,
		`make runtime error: makeslice: len out of range
slice-hi runtime error: slice bounds out of range [:4900000000] with capacity 3
index runtime error: index out of range [4900000000] with length 3
slice-hi-sum runtime error: slice bounds out of range [:2147483650] with capacity 3
index-sum runtime error: index out of range [2147483650] with length 3
true
cmp <nil>
small <nil>
`,
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
