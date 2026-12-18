// test/unit/wasm/maps.test.js
// Tests for Phase H4 Task H4.3: Maps & stdlib in WASM and JS-strict parity.

import {
	ENTRY_FIELD,
	MAP_FIELD,
	ModuleEmitter,
} from "../../../src/backend/wasm/module-emitter.js";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertJsProgramOutput,
	assertProgramOutput,
	assertWasmProgramOutput,
	compile,
	compileHybrid,
	compileHybridProject,
	compileWasm,
	runJs,
	section,
	test,
} from "../helpers.js";

// maps.Keys/Values are Go-source (iter.Seq), which the single-file
// `compileHybrid` helper does not load: build `src` (a package with
// `Main() string`) as a project's lib, once as wasm and once as both.
async function runMapsProject(src) {
	const run = async (target) => {
		const res = await compileHybridProject({
			"lib/lib.go": `//gofront:target ${target}\n${src.replace("package main", "package lib")}`,
			"main.go": `package main\n\nimport "./lib"\n\nfunc main() { println(lib.Main()) }\n`,
		});
		return res.lines.join("\n");
	};
	return { wasmRes: await run("wasm"), jsRes: await run("both") };
}

section("WASM Maps — Basics & CRUD");

test("make(map[string]int) with index write, read, len and mutation", () => {
	const src = `
package main

func Main() string {
	m := make(map[string]int)
	if len(m) != 0 {
		return "fail len 0"
	}
	m["apple"] = 5
	m["banana"] = 12
	if len(m) != 2 {
		return "fail len 2"
	}
	if m["apple"] != 5 || m["banana"] != 12 {
		return "fail lookup"
	}
	if m["cherry"] != 0 {
		return "fail missing key zero"
	}
	m["apple"] = 42
	if m["apple"] != 42 || len(m) != 2 {
		return "fail update"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("make(map[int]string, hint) with integer keys", () => {
	const src = `
package main

func Main() string {
	m := make(map[int]string, 16)
	m[10] = "ten"
	m[20] = "twenty"
	m[-5] = "minus five"
	if m[10] != "ten" || m[20] != "twenty" || m[-5] != "minus five" {
		return "fail lookup"
	}
	if m[99] != "" {
		return "fail missing"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("Map composite literal map[string]int{...} and empty literal", () => {
	const src = `
package main

func Main() string {
	m1 := map[string]int{
		"alpha": 100,
		"beta":  200,
		"gamma": 300,
	}
	if len(m1) != 3 || m1["alpha"] != 100 || m1["gamma"] != 300 {
		return "fail m1"
	}
	m2 := map[string]int{}
	if len(m2) != 0 || m2["any"] != 0 {
		return "fail m2"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("Map compound assignment and inc/dec", () => {
	const src = `
package main

func Main() string {
	counts := make(map[string]int)
	counts["visits"]++
	counts["visits"]++
	counts["visits"] += 8
	counts["visits"]--
	if counts["visits"] != 9 {
		return "fail visits"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

section("WASM Maps — Comma-ok Lookups");

test("Comma-ok define and assign: v, ok := m[k]", () => {
	const src = `
package main

func Main() string {
	m := map[string]int{"x": 10}
	vx, okx := m["x"]
	if !okx || vx != 10 {
		return "fail present"
	}
	vy, oky := m["y"]
	if oky || vy != 0 {
		return "fail missing"
	}

	var v int
	var ok bool
	v, ok = m["x"]
	if !ok || v != 10 {
		return "fail assign present"
	}
	v, ok = m["y"]
	if ok || v != 0 {
		return "fail assign missing"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

section("WASM Maps — Deletion, Clear & Freelist");

test("delete(m, k) and clear(m)", () => {
	const src = `
package main

func Main() string {
	m := map[string]int{"a": 1, "b": 2, "c": 3}
	delete(m, "b")
	if len(m) != 2 || m["b"] != 0 {
		return "fail delete b"
	}
	delete(m, "nonexistent")
	if len(m) != 2 {
		return "fail delete missing"
	}
	// Slot reuse: insert new key into freed slot
	m["d"] = 4
	if len(m) != 3 || m["d"] != 4 || m["a"] != 1 || m["c"] != 3 {
		return "fail reuse"
	}
	clear(m)
	if len(m) != 0 || m["a"] != 0 || m["d"] != 0 {
		return "fail clear"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

section("WASM Maps — Nil Map Semantics");

test("Reading, len, delete, clear, and comma-ok on nil map", () => {
	const src = `
package main

func Main() string {
	var m map[string]int
	if len(m) != 0 {
		return "fail len nil"
	}
	if m["test"] != 0 {
		return "fail get nil"
	}
	v, ok := m["test"]
	if ok || v != 0 {
		return "fail comma-ok nil"
	}
	delete(m, "test")
	clear(m)
	count := 0
	for range m {
		count++
	}
	if count != 0 {
		return "fail range nil"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("Assignment to entry in nil map traps with runtime panic", () => {
	const src = `
package main

func Main() (res string) {
	defer func() {
		if r := recover(); r != nil { res = r.(error).Error() }
	}()
	var m map[string]int
	m["key"] = 123
	return "nopanic"
}
`;
	// Both backends panic (strict mode in JS) with the same message.
	const res = compileHybrid(src).run("Main");
	assertEqual(res.wasmRes, "assignment to entry in nil map");
});

section("WASM Maps — Growth & Rehashing");

test("Large map insertions trigger bucket growth and preserve all entries", () => {
	const src = `
package main

func Main() string {
	m := make(map[int]int)
	for i := 0; i < 60; i++ {
		m[i] = i * 10
	}
	if len(m) != 60 {
		return "fail len 60"
	}
	for i := 0; i < 60; i++ {
		if m[i] != i*10 {
			return "fail entry lookup"
		}
	}
	// Delete even numbers
	for i := 0; i < 60; i += 2 {
		delete(m, i)
	}
	if len(m) != 30 {
		return "fail len 30"
	}
	for i := 0; i < 60; i++ {
		if i%2 == 0 {
			if m[i] != 0 {
				return "fail deleted key"
			}
		} else {
			if m[i] != i*10 {
				return "fail surviving key"
			}
		}
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

section("WASM Maps — Insertion-Order Iteration & Hybrid Parity");

test("for-range preserves exact insertion order matching JS Map", () => {
	const src = `
package main

func Main() string {
	m := make(map[string]int)
	m["first"] = 1
	m["second"] = 2
	m["third"] = 3
	m["fourth"] = 4

	res := ""
	for k, v := range m {
		if v > 0 {
			res += k + ":"
		}
	}
	return res
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "first:second:third:fourth:");
	assertEqual(jsRes, wasmRes);
});

test("Key mutation preserves insertion order; delete-reinsert moves key to end", () => {
	const src = `
package main

func Main() string {
	m := make(map[string]int)
	m["a"] = 1
	m["b"] = 2
	m["c"] = 3
	// Update "b" in place
	m["b"] = 20
	// Delete "a" and re-insert "a" -> moves "a" to end
	delete(m, "a")
	m["a"] = 100

	res := ""
	for k := range m {
		res += k + ","
	}
	return res
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "b,c,a,");
	assertEqual(jsRes, wasmRes);
});

test("Deleting current key during range loop iteration does not abort traversal", () => {
	const src = `
package main

func Main() string {
	m := make(map[string]int)
	m["one"] = 1
	m["two"] = 2
	m["three"] = 3

	res := ""
	for k := range m {
		res += k + " "
		delete(m, k)
	}
	if len(m) != 0 {
		return "fail len"
	}
	return res
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "one two three ");
	assertEqual(jsRes, wasmRes);
});

section("WASM Stdlib — maps Package");

test("maps.Keys and maps.Values in insertion order", async () => {
	const src = `
package main

import (
	"maps"
	"slices"
)

func Main() string {
	m := map[string]int{"x": 10, "y": 20, "z": 30}
	keys := slices.Collect(maps.Keys(m))
	vals := slices.Collect(maps.Values(m))
	if len(keys) != 3 || len(vals) != 3 {
		return "fail len"
	}
	if keys[0] != "x" || keys[1] != "y" || keys[2] != "z" {
		return "fail keys order"
	}
	if vals[0] != 10 || vals[1] != 20 || vals[2] != 30 {
		return "fail vals order"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = await runMapsProject(src);
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("maps.Clone and maps.Copy", () => {
	const src = `
package main

import "maps"

func Main() string {
	src := map[string]int{"a": 1, "b": 2}
	c := maps.Clone(src)
	if c["a"] != 1 || c["b"] != 2 || len(c) != 2 {
		return "fail clone"
	}
	c["a"] = 99
	if src["a"] != 1 {
		return "fail clone isolation"
	}

	dst := map[string]int{"existing": 0}
	maps.Copy(dst, src)
	if dst["existing"] != 0 || dst["a"] != 1 || dst["b"] != 2 || len(dst) != 3 {
		return "fail copy"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("maps.Equal and maps.EqualFunc", () => {
	const src = `
package main

import "maps"

func Main() string {
	m1 := map[string]int{"a": 1, "b": 2}
	m2 := map[string]int{"b": 2, "a": 1}
	m3 := map[string]int{"a": 1, "b": 3}
	m4 := map[string]int{"a": 1}

	if !maps.Equal(m1, m2) {
		return "fail m1==m2"
	}
	if maps.Equal(m1, m3) {
		return "fail m1!=m3"
	}
	if maps.Equal(m1, m4) {
		return "fail m1!=m4"
	}

	// EqualFunc with absolute difference
	eq := func(v1 int, v2 int) bool {
		return v1 == v2 || v1+1 == v2
	}
	if !maps.EqualFunc(m1, m3, eq) {
		return "fail equalfunc"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("maps.DeleteFunc", () => {
	const src = `
package main

import "maps"

func Main() string {
	m := map[string]int{"a": 1, "b": 2, "c": 3, "d": 4}
	maps.DeleteFunc(m, func(k string, v int) bool {
		return v%2 == 0
	})
	if len(m) != 2 || m["a"] != 1 || m["c"] != 3 || m["b"] != 0 || m["d"] != 0 {
		return "fail deletefunc"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

section("WASM Stdlib — slices Package");

test("slices.Sort and slices.Reverse on integer slice", () => {
	const src = `
package main

import "slices"

func Main() string {
	nums := []int{5, 2, 9, 1, 5, 6}
	slices.Sort(nums)
	if nums[0] != 1 || nums[1] != 2 || nums[2] != 5 || nums[3] != 5 || nums[4] != 6 || nums[5] != 9 {
		return "fail sort"
	}
	slices.Reverse(nums)
	if nums[0] != 9 || nums[1] != 6 || nums[2] != 5 || nums[3] != 5 || nums[4] != 2 || nums[5] != 1 {
		return "fail reverse"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("slices.Sort on map keys", async () => {
	const src = `
package main

import (
	"maps"
	"slices"
)

func Main() string {
	m := map[string]int{"zebra": 1, "apple": 2, "monkey": 3}
	keys := slices.Collect(maps.Keys(m))
	slices.Sort(keys)
	if keys[0] != "apple" || keys[1] != "monkey" || keys[2] != "zebra" {
		return "fail sorted keys"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = await runMapsProject(src);
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("slices.Contains, Index, Equal, Clone", () => {
	const src = `
package main

import "slices"

func Main() string {
	s := []string{"red", "green", "blue"}
	if !slices.Contains(s, "green") || slices.Contains(s, "yellow") {
		return "fail contains"
	}
	if slices.Index(s, "blue") != 2 || slices.Index(s, "missing") != -1 {
		return "fail index"
	}
	c := slices.Clone(s)
	if !slices.Equal(s, c) {
		return "fail equal"
	}
	c[0] = "cyan"
	if s[0] != "red" || slices.Equal(s, c) {
		return "fail clone isolation"
	}
	return "ok"
}
`;
	const { wasmRes, jsRes } = compileHybrid(src).run("Main");
	assertEqual(wasmRes, "ok");
	assertEqual(jsRes, wasmRes);
});

test("m == nil is true for a nil map, false for an empty one (P60)", () => {
	const res = compileHybrid(`package main

import "fmt"

func Main() string {
	var m map[string]int
	n := map[string]int{}
	k := make(map[string]int)
	return fmt.Sprint(m == nil, n == nil, k == nil, m != nil, len(m))
}
`).run("Main");
	assertEqual(res.jsRes, "true false false false 0");
	assertEqual(res.wasmRes, res.jsRes);
});

test("m == nil in a non-strict js package", () => {
	const { js, errors } = compile(`package main

type S struct{ m map[string]int }

func main() {
	var m map[string]int
	n := map[string]int{}
	var s S
	println(m == nil, n == nil, s.m == nil)
	m["a"] = 1
	println(m == nil)
}
`);
	assertEqual(errors.length, 0, errors.join("\n"));
	assertEqual(runJs(js), "true false true\nfalse");
});

test("struct map keys never collide and range yields struct keys", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type T struct{ A, B string }
type K struct {
	S string
	N int
}
type P struct{ X, Y int }

func main() {
	m := map[T]int{T{"x y", "z"}: 1, T{"x", "y z"}: 2}
	fmt.Println(len(m), m[T{"x y", "z"}], m[T{"x", "y z"}], m[T{"x y z", ""}])
	m2 := map[K]int{K{"a", 5}: 1, K{"a 1", 0}: 2}
	fmt.Println(m2)
	n := 0
	for k := range m {
		n += len(k.A) + len(k.B)
	}
	fmt.Println(n)
	sum := 0
	for k, v := range m2 {
		sum += len(k.S) + k.N + v
	}
	fmt.Println(sum)
	fmt.Println(m2[K{"a", 5}], m2[K{"a 1", 0}], m2[K{"a", 6}])
	delete(m2, K{"a", 5})
	fmt.Println(len(m2), m2)
	m4 := map[P][]int{}
	m4[P{1, 2}] = append(m4[P{1, 2}], 5)
	m4[P{1, 2}] = append(m4[P{1, 2}], 6)
	fmt.Println(m4, len(m4))
	m6 := map[T]int{{"a", "b"}: 1}
	m6[T{"a", "b"}]++
	v, ok := m6[T{"a", "b"}]
	_, ok2 := m6[T{"b", "a"}]
	fmt.Println(m6, v, ok, ok2)
	var k2 K
	for k2 = range m2 {
	}
	fmt.Println(k2)
}
`,
		"2 1 2 0\nmap[{a 5}:1 {a 1 0}:2]\n8\n12\n1 2 0\n1 map[{a 1 0}:2]\nmap[{1 2}:[5 6]] 1\nmap[{a b}:2] 2 true false\n{a 1 0}\n",
	);
});

test("struct map keys print in Go order and decode in range (JS)", () => {
	const src = `package main

import (
	"fmt"
	"sort"
)

type K struct {
	S string
	N int
}
type In struct{ A, B int }
type Nest struct {
	I In
	T string
}
type G[T comparable] struct{ V T }


func main() {
	m := map[K]int{{"b", 1}: 1, {"a", 2}: 2, {"a", 10}: 3}
	fmt.Println(m)
	fmt.Println(fmt.Sprintf("%v|%+v|%#v", m, m, m))
	fmt.Println(fmt.Sprint(m), len(m))
	n := map[Nest]bool{{In{1, 2}, "x y"}: true, {In{1, 2}, "x"}: false, {In{0, 5}, "z"}: true}
	fmt.Println(n)
	total := 0
	for k, v := range n {
		total += k.I.A + len(k.T)
		if v {
			total += 100
		}
	}
	fmt.Println(total)
	g := map[G[string]]int{{"a b"}: 1, {"a"}: 2}
	fmt.Println(g, len(g))
	var a any = m
	fmt.Println(a)
	keys := []K{}
	for k := range m {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i].N < keys[j].N })
	fmt.Println(keys)
	for k := range m {
		k.N = 99
	}
	fmt.Println(m)
	var k2 K
	for k2 = range m {
	}
	fmt.Println(k2.S != "")
	two := map[In]string{{1, 2}: "x", {2, 1}: "y"}
	cnt := 0
	for k, v := range two {
		if (k == In{1, 2} && v == "x") || (k == In{2, 1} && v == "y") {
			cnt++
		}
	}
	fmt.Println(cnt, len(two))
	m[K{"z", 0}]++
	m[K{"z", 0}] += 4
	v, ok := m[K{"z", 0}]
	fmt.Println(v, ok)
	clear(m)
	fmt.Println(len(m), m)
}
`;
	for (const target of ["js", "both"]) {
		const { js, errors } = compile(src, { target });
		assertEqual(errors.length, 0);
		assertEqual(
			runJs(js),
			'map[{a 2}:2 {a 10}:3 {b 1}:1]\nmap[{a 2}:2 {a 10}:3 {b 1}:1]|map[{S:a N:2}:2 {S:a N:10}:3 {S:b N:1}:1]|map[main.K]int{main.K{S:"a", N:2}:2, main.K{S:"a", N:10}:3, main.K{S:"b", N:1}:1}\nmap[{a 2}:2 {a 10}:3 {b 1}:1] 3\nmap[{{0 5} z}:true {{1 2} x}:false {{1 2} x y}:true]\n207\nmap[{a}:2 {a b}:1] 2\nmap[{a 2}:2 {a 10}:3 {b 1}:1]\n[{b 1} {a 2} {a 10}]\nmap[{a 2}:2 {a 10}:3 {b 1}:1]\ntrue\n2 2\n5 true\n0 map[]',
		);
	}
});

test("64-bit int and struct with 64-bit int field as map keys (Task 1.3)", () => {
	const src = `package main

import "fmt"

type Key struct{ A int64 }

func main() {
	m := map[int64]string{1 << 60: "a"}
	for k := range m {
		fmt.Println(k + 1)
	}

	m2 := map[Key]int{{A: 1}: 1, {A: 2}: 2}
	fmt.Println(len(m2))
}
`;
	for (const target of ["js", "both"]) {
		const { js, errors } = compile(src, { target });
		assertEqual(errors.length, 0);
		assertEqual(runJs(js), "1152921504606846977\n2");
	}
});

section("Map keys: typed range, composite and interface keys");

const mapKeyProg = (decls, body) => `package main

import (
	"fmt"
	"math"
)

var _ = math.Inf
${decls}
func main() {
${body}
}
`;

test("range over int, float and named numeric keys yields numbers", async () => {
	await assertAllTargetsOutput(
		mapKeyProg(
			"type N int",
			`	for k := range map[int]string{1: "a"} {
		fmt.Println(k + 1)
	}
	for k := range map[float64]string{1.5: "a"} {
		fmt.Println(k + 1)
	}
	for k, v := range map[N]string{3: "a"} {
		fmt.Println(k+1, v)
	}
	for k := range map[bool]int{true: 1} {
		fmt.Println(!k)
	}`,
		),
		"2\n2.5\n4 a\nfalse\n",
	);
});

test("array, anonymous struct and non-finite float keys encode injectively", async () => {
	await assertAllTargetsOutput(
		mapKeyProg(
			"type P struct{ X float64 }",
			`	fmt.Println(map[[2]int]string{{1, 2}: "a"})
	fmt.Println(len(map[P]int{{math.Inf(1)}: 1, {math.Inf(-1)}: 2}))
	fmt.Println(map[struct{ A int8 }]int{{-1}: 1, {5}: 2})
`,
		),
		"map[[1 2]:a]\n2\nmap[{-1}:1 {5}:2]\n",
	);
});

test("a ranged array key is a copy of the stored key", async () => {
	await assertJsProgramOutput(
		mapKeyProg(
			"",
			`	ar := map[[2]int]int{{1, 2}: 1}
	for k := range ar {
		k[0]++
	}
	for k := range ar {
		fmt.Println(k)
	}`,
		),
		"[1 2]\n",
	);
});

test("pointer keys compare by identity", async () => {
	await assertAllTargetsOutput(
		mapKeyProg(
			"type K struct{ A int }",
			`	a, b := &K{1}, &K{1}
	m := map[*K]int{a: 1}
	m[b] = 2
	_, ok := m[a]
	fmt.Println(len(m), ok)
	delete(m, a)
	for k, v := range m {
		fmt.Println(k == b, v)
	}
	x := 5
	mp := map[*int]string{&x: "x"}
	fmt.Println(mp[&x], len(mp))`,
		),
		"2 true\ntrue 2\nx 1\n",
	);
});

test("interface keys keep nil and the dynamic numeric type", async () => {
	await assertAllTargetsOutput(
		mapKeyProg(
			"",
			`	m := map[any]int{}
	v, ok := m[1]
	fmt.Println(v, ok)
	for k := range map[any]int{nil: 1} {
		fmt.Println(k == nil)
	}
	fmt.Println(len(map[any]int{int8(3): 1, uint(3): 2}))
	fmt.Println(len(map[any]int{uint64(1): 1, int64(1): 2}))`,
		),
		"0 false\ntrue\n2\n2\n",
	);
});

test("an unhashable interface key panics with its type", async () => {
	await assertAllTargetsOutput(
		mapKeyProg(
			"",
			`	defer func() { fmt.Println(recover()) }()
	m := map[any]int{}
	m[[]int{1}] = 1`,
		),
		"runtime error: hash of unhashable type []int\n",
	);
});

test("maps print in Go's key order", async () => {
	await assertAllTargetsOutput(
		mapKeyProg(
			"type L string",
			`	fmt.Println(map[any]int{1: 1, "1": 2, L("1"): 3})
	fmt.Println(map[string]int{"b": 1, "a": 2, "B": 3})
	fmt.Println(map[string]int{"b": 1, "10": 2, "9": 3})`,
		),
		"map[1:3 1:2 1:1]\nmap[B:3 a:2 b:1]\nmap[10:2 9:3 b:1]\n",
	);
});

section("64-bit untyped constant map keys");

test("1 << 60 and 1 << 63 work as map keys on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	m := map[int64]string{1 << 60: "hello"}
	fmt.Println(m[1<<60])
	u := map[uint64]int{1 << 63: 9}
	fmt.Println(u[1<<63])
}
`,
		"hello\n9\n",
	);
});

section("WASM Maps — Helper Pruning");

test("exportAll build of a basic map program emits no unused map helpers", () => {
	const res = compileWasm(
		`
package main

func main() {
	m := map[string]int{"a": 1}
	println(m["a"])
}
`,
		{ emitWat: true },
	);
	assertEqual(res.errors?.length ?? 0, 0);
	for (const name of [
		"__map_clone_",
		"__map_clear_",
		"__map_keys_",
		"__map_values_",
		"__map_delete_",
	]) {
		assertEqual(res.wat.includes(`$${name}`), false);
	}
});

test("map lookup with and without ok on nil, empty and populated maps", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P struct{ X, Y int }

func main() {
	var nm map[string]int
	em := map[int64]string{}
	pm := map[P]int{{1, 2}: 7}
	am := map[any]string{1: "one", "k": "str"}
	v, ok := nm["a"]
	fmt.Println(nm["a"], v, ok)
	s, ok := em[3]
	fmt.Println(em[3] == "", s == "", ok)
	fmt.Println(pm[P{1, 2}], pm[P{2, 1}])
	p, ok := pm[P{1, 2}]
	fmt.Println(p, ok)
	a, ok := am["k"]
	fmt.Println(am[1], a, ok)
	_, ok = am[2.5]
	fmt.Println(ok)
}
`,
		"0 0 false\ntrue true false\n7 0\n7 true\none str true\nfalse\n",
	);
});

test("an unhashable slice or map in an any key panics like Go", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func main() {
	m := map[any]int{}
	var s any = []int{1}
	var mm any = map[string]int{}
	var arr any = [1]int{1}
	try(func() { m[s] = 1 })
	try(func() { _ = m[mm] })
	m[arr] = 2
	fmt.Println(len(m), m[arr])
}
`,
		"runtime error: hash of unhashable type []int\nruntime error: hash of unhashable type map[string]int\n1 2\n",
	);
});

test("array map keys are copied on insert and range", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	ar := map[[2]int]int{}
	key := [2]int{1, 2}
	ar[key] = 5
	key[0] = 9
	for k := range ar {
		k[0]++
	}
	fmt.Println(len(ar), ar[[2]int{1, 2}], ar[[2]int{9, 2}], ar[key])
	for k := range ar {
		fmt.Println(k)
	}
}
`,
		"1 5 0 0\n[1 2]\n",
	);
});

test("comma-ok assignment stores into an any variable", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	mi := map[string]int{"k": 5}
	var x any
	var ok bool
	x, ok = mi["k"]
	fmt.Println(x, ok)
	f := func() { x = "s" }
	f()
	x, ok = mi["zz"]
	fmt.Println(x, ok)
	var y any = "s"
	y, ok = y.(string)
	fmt.Println(y, ok)
	var z any
	z, ok = any(7).(int)
	fmt.Println(z, ok)
}
`,
		"5 true\n0 false\ns true\n7 true\n",
	);
});

test("a map literal key may be a captured variable", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	k := "hello"
	f := func() {
		m := map[string]int{k: 42}
		fmt.Println(len(m), m["hello"])
	}
	f()
}
`,
		"1 42\n",
	);
});

section("WASM Maps — Generic struct and array keys");

test("generic struct-keyed and array-keyed maps hash by value without boundary error (Task 4.4)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ X int }

func put[K comparable, V any](m map[K]V, k K, v V) { m[k] = v }

type Cache[K comparable, V any] struct{ m map[K]V }

func NewCache[K comparable, V any]() *Cache[K, V] { return &Cache[K, V]{m: map[K]V{}} }
func (c *Cache[K, V]) Put(k K, v V)               { c.m[k] = v }
func (c *Cache[K, V]) Get(k K) (V, bool)          { v, ok := c.m[k]; return v, ok }

func main() {
	mp := map[*S]int{}
	put(mp, &S{1}, 1)
	ms := map[S]int{}
	put(ms, S{1}, 1)
	put(ms, S{1}, 2)
	fmt.Println(len(ms), ms[S{1}], len(mp))

	c := NewCache[[2]int, string]()
	c.Put([2]int{1, 2}, "a")
	c.Put([2]int{1, 2}, "b")
	v, ok := c.Get([2]int{1, 2})
	fmt.Println(len(c.m), v, ok)
}
`,
		"1 2 1\n1 b true\n",
	);
});

test("distinct pointer, struct, and array map key types do not collide on wasm", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ X int }
type SP *S

func main() {
	a1 := [1]int{1}
	a2 := [2]int{1, 2}
	m1 := map[[1]int]int{a1: 10}
	m2 := map[[2]int]int{a2: 20}
	fmt.Println(m1[[1]int{1}], m2[[2]int{1, 2}])

	s1, s2 := &S{1}, &S{1}
	ma := map[[1]*S]int{{s1}: 1, {s2}: 2}
	mb := map[[1]S]int{{S{1}}: 1, {S{1}}: 2}
	fmt.Println(len(ma), len(mb))

	msp := map[SP]int{SP(s1): 1, SP(s2): 2}
	ms := map[S]int{S{1}: 1, S{1}: 2}
	fmt.Println(len(msp), len(ms))

	pa := &[2]int{3, 4}
	pb := &[2]int{3, 4}
	mpa := map[*[2]int]int{pa: 1, pb: 2}
	ma2 := map[[2]int]int{{3, 4}: 1, {3, 4}: 2}
	fmt.Println(len(mpa), len(ma2))
}
`,
		"10 20\n2 1\n2 1\n2 1\n",
	);
});

section("WASM Maps — map types from non-function decls and lifted bodies");

test("a map type only in a package-level var without initializer registers", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

var m map[string]int

func main() {
	fmt.Println(len(m), m["missing"])
}
`,
		"0 0\n",
	);
});

test("a map type only in a method signature registers", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

type T struct{}

func (t T) Keys() map[string]int {
	return nil
}

func main() {
	var t T
	fmt.Println(len(t.Keys()))
}
`,
		"0\n",
	);
});

test("a map type only in a closure registers", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func main() {
	f := func() map[string]int {
		m := make(map[string]int)
		m["x"] = 1
		return m
	}
	m := f()
	fmt.Println(len(m), m["x"])
}
`,
		"1 1\n",
	);
});

test("a map type only in a generic instance registers", async () => {
	await assertWasmProgramOutput(
		`package main

import "fmt"

func NewMap[V any](n int) map[string]V {
	m := make(map[string]V)
	return m
}

func main() {
	fmt.Println(len(NewMap[int](3)))
}
`,
		"0\n",
	);
});

section("WASM Maps — named struct layout");

test("getMapType builds the map and entry structs from MAP_FIELD/ENTRY_FIELD", () => {
	const mod = new ModuleEmitter(null);
	const mapInfo = mod.getMapType("externref", "i32");
	const mapFields = mod.types[mapInfo.typeIndex].fields;
	const entryFields = mod.types[mapInfo.entryTypeIndex].fields;

	// The constants number every layout slot once each, in layout order.
	assertEqual(Object.values(MAP_FIELD).join(","), "0,1,2,3,4,5,6,7,8");
	assertEqual(Object.values(ENTRY_FIELD).join(","), "0,1,2,3,4,5");

	// Both structs carry exactly those slots, in that order.
	assertEqual(mapFields.length, Object.keys(MAP_FIELD).length);
	assertEqual(entryFields.length, Object.keys(ENTRY_FIELD).length);

	// The dynamic key/val and the two array refs sit at their named slots.
	assertEqual(entryFields[ENTRY_FIELD.KEY].type, "externref");
	assertEqual(entryFields[ENTRY_FIELD.VAL].type, "i32");
	assertEqual(
		mapFields[MAP_FIELD.BUCKETS].type.typeIndex,
		mod.mapBucketsType.typeIndex,
	);
	assertEqual(
		mapFields[MAP_FIELD.ENTRIES].type.typeIndex,
		mapInfo.entriesTypeIndex,
	);

	// The remaining slots are the mutable i32 bookkeeping fields.
	for (const name of ["NEXT", "ORDER_PREV", "ORDER_NEXT", "ACTIVE"]) {
		assertEqual(entryFields[ENTRY_FIELD[name]].type, "i32");
	}
	for (const name of [
		"LEN",
		"CAP",
		"COUNT",
		"HEAD",
		"TAIL",
		"FREE_HEAD",
		"NUM_BUCKETS",
	]) {
		assertEqual(mapFields[MAP_FIELD[name]].type, "i32");
	}
	for (const f of [...mapFields, ...entryFields]) {
		assert(f.mutable, "map and entry fields are mutable");
	}
});
