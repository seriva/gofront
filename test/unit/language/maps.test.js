// GoFront test suite — map literals, make and nil-map reads with keys that
// name JavaScript object properties or the runtime's internal map tags.
//
// A Go map is a null-prototype object whose only string-keyed own properties
// are its keys: `__proto__`, `constructor`, `toString`, `hasOwnProperty`,
// `valueOf` and the internal tag names (`__nm`, `__nilm`, `__map`) are ordinary
// keys, and reading a missing key gives the zero value, never an inherited
// property.

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertEqual,
	assertJsTargetsOutput,
	assertOutput,
	compileDts,
	compileHybrid,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

const prog = (body, decls = "") => `package main

import "fmt"

${decls}
func main() {
${body}
}
`;

const SPECIAL_KEYS = [
	"__proto__",
	"constructor",
	"toString",
	"__nm",
	"__nilm",
	"__map",
];

section("Map literals with special keys");

test("a literal holds every special key", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{
		"__proto__": 1,
		"constructor": 2,
		"toString": 3,
		"__nm": 4,
		"__nilm": 5,
		"__map": 6,
	}
	fmt.Println(len(m), m["__proto__"], m["constructor"], m["toString"], m["__nm"], m["__nilm"], m["__map"])`),
		"6 1 2 3 4 5 6\n",
	);
});

test("a named map type literal holds every special key", async () => {
	await assertAllTargetsOutput(
		prog(
			`	m := M{
		"__proto__": 1,
		"constructor": 2,
		"toString": 3,
		"__nm": 4,
		"__nilm": 5,
		"__map": 6,
	}
	fmt.Println(len(m), m["__proto__"], m["constructor"], m["toString"], m["__nm"], m["__nilm"], m["__map"])`,
			"type M map[string]int\n",
		),
		"6 1 2 3 4 5 6\n",
	);
});

test("len of literals counts every entry", async () => {
	await assertAllTargetsOutput(
		prog(
			`	fmt.Println(len(map[string]int{}), len(map[string]int{"a": 1, "b": 2}), len(map[string]int{"__proto__": 1}))`,
		),
		"0 2 1\n",
	);
});

test("literal keys that collide at run time count one entry", async () => {
	await assertAllTargetsOutput(
		prog(`	k1, k2 := "x", "x"
	m := map[string]int{k1: 1, k2: 2}
	fmt.Println(len(m), m["x"])`),
		"1 2\n",
	);
});

section("make maps with special keys");

test("a make map holds every special key", async () => {
	await assertAllTargetsOutput(
		prog(`	m := make(map[string]int)
	m["__proto__"] = 1
	m["constructor"] = 2
	m["toString"] = 3
	m["__nm"] = 4
	m["__nilm"] = 5
	m["__map"] = 6
	fmt.Println(len(m), m["__proto__"], m["constructor"], m["toString"], m["__nm"], m["__nilm"], m["__map"])`),
		"6 1 2 3 4 5 6\n",
	);
});

test("a missing special key reads as the zero value", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{"a": 1}
	fmt.Println(m["constructor"], m["toString"], m["hasOwnProperty"], m["valueOf"])`),
		"0 0 0 0\n",
	);
});

section("Nil map reads");

test("reading a nil map by an internal tag name gives the zero value", async () => {
	await assertAllTargetsOutput(
		prog(`	var m map[string]int
	v, ok := m["__nm"]
	fmt.Println(v, ok, m["__proto__"], m["__nilm"], len(m))`),
		"0 false 0 0 0\n",
	);
});

test("reading a nil map by every special key gives the zero value", async () => {
	await assertAllTargetsOutput(
		prog(`	var m map[string]int
	for _, k := range []string{"__proto__", "constructor", "toString", "__nm", "__nilm", "__map"} {
		v, ok := m[k]
		fmt.Println(v, ok)
	}`),
		SPECIAL_KEYS.map(() => "0 false\n").join(""),
	);
});

section("Writes, deletes, clear and len keep the size counter");

test("insert and delete churn keeps len exact", async () => {
	await assertAllTargetsOutput(
		prog(`	m := make(map[int]int)
	for i := 0; i < 100; i++ {
		m[i] = i
	}
	for i := 0; i < 100; i += 2 {
		delete(m, i)
	}
	fmt.Println(len(m))
	for i := 1; i < 100; i += 2 {
		m[i] = i * 2
	}
	delete(m, 50)
	fmt.Println(len(m), m[49], m[51])`),
		"50\n50 98 102\n",
	);
});

test("special-key writes and deletes keep len exact", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{}
	m["__proto__"] = 1
	m["constructor"] = 2
	delete(m, "__proto__")
	m["toString"] = 3
	fmt.Println(len(m), m["__proto__"], m["constructor"], m["toString"])`),
		"2 0 2 3\n",
	);
});

test("comma-ok on special keys", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{"constructor": 1, "__proto__": 2}
	v, ok := m["constructor"]
	fmt.Println(v, ok)
	v, ok = m["toString"]
	fmt.Println(v, ok)
	v, ok = m["__proto__"]
	fmt.Println(v, ok)
	m["hasOwnProperty"] = 3
	v, ok = m["hasOwnProperty"]
	fmt.Println(v, ok)
	delete(m, "constructor")
	v, ok = m["constructor"]
	fmt.Println(v, ok)`),
		"1 true\n0 false\n2 true\n3 true\n0 false\n",
	);
});

test("m[k] op= v updates the entry and the counter", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{"a": 1}
	m["a"] += 5
	m["b"] *= 3
	m["c"] -= 2
	fmt.Println(m["a"], m["b"], m["c"], len(m))`),
		"6 0 -2 3\n",
	);
});

test("m[k]++ and m[k]-- update the entry and the counter", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{}
	m["x"]++
	m["x"]++
	m["y"]--
	fmt.Println(m["x"], m["y"], len(m))`),
		"2 -1 2\n",
	);
});

test("compound and inc-dec on int64 map values", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int64{}
	m["x"] = 5
	m["x"] += 3
	m["y"]++
	fmt.Println(m["x"], m["y"], len(m))`),
		"8 1 2\n",
	);
});

test("a multi-value assignment writes each map entry", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{}
	m["a"], m["b"] = 1, 2
	fmt.Println(m["a"], m["b"], len(m))
	m["c"], m["a"] = 3, 4
	fmt.Println(m["c"], m["a"], len(m))
	_, m["d"] = 9, 5
	fmt.Println(m["d"], len(m))`),
		"1 2 2\n3 4 3\n5 4\n",
	);
});

test("clear empties a map and later writes count", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{"a": 1, "b": 2, "__proto__": 3}
	clear(m)
	fmt.Println(len(m))
	m["c"] = 4
	fmt.Println(len(m), m["c"], m["a"])
	delete(m, "c")
	clear(m)
	fmt.Println(len(m))`),
		"0\n1 4 0\n0\n",
	);
});

test("clear and delete on a nil map do nothing", async () => {
	await assertAllTargetsOutput(
		prog(`	var m map[string]int
	clear(m)
	delete(m, "k")
	fmt.Println(len(m))`),
		"0\n",
	);
});

test("a write to a nil map panics with Go's message on strict targets", () => {
	const res = compileHybrid(
		`package main
import "fmt"
func Main() (res string) {
	defer func() {
		if r := recover(); r != nil { res = fmt.Sprintf("%v", r) }
	}()
	var m map[string]int
	m["a"] = 1
	return "nopanic"
}`,
	).run("Main");
	assertEqual(res.jsRes, "assignment to entry in nil map");
	assertEqual(res.wasmRes, "assignment to entry in nil map");
});

test("a write to a nil map succeeds in a js package", async () => {
	await assertOutput(
		prog(`	var m map[string]int
	m["a"] = 1
	fmt.Println(len(m))`),
		"1\n",
		{ targets: ["js"] },
	);
});

test("a nil js map compares equal to nil only while it stays empty", async () => {
	await assertOutput(
		prog(`	var m map[string]int
	fmt.Println(m == nil)
	m["a"] = 1
	fmt.Println(m == nil, len(m))`),
		"true\nfalse 1\n",
		{ targets: ["js"] },
	);
});

section("Range over a map matches Go when the map changes");

test("range skips an entry deleted before it is reached", async () => {
	await assertJsTargetsOutput(
		prog(`	m := map[int]int{1: 1, 2: 2}
	for k, v := range m {
		fmt.Println(k, v)
		delete(m, 3-k)
	}`),
		"1 1\n",
	);
});

test("range reads a value written before its entry is reached", async () => {
	await assertJsTargetsOutput(
		prog(`	m := map[int]int{1: 1, 2: 2}
	seen := 0
	for k, v := range m {
		if v == 100 {
			seen++
		}
		m[3-k] = 100
	}
	fmt.Println(seen)`),
		"1\n",
	);
});

test("deleting the entry being visited is the control", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[int]int{1: 1, 2: 2}
	for k := range m {
		delete(m, k)
	}
	fmt.Println(len(m))`),
		"0\n",
	);
});

test("a key-only range skips a deleted entry", async () => {
	await assertJsTargetsOutput(
		prog(`	m := map[int]int{1: 1, 2: 2}
	n := 0
	for k := range m {
		n++
		delete(m, 3-k)
	}
	fmt.Println(n)`),
		"1\n",
	);
});

test("for range m visits every entry", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string]int{"a": 1, "b": 2}
	n := 0
	for range m {
		n++
	}
	fmt.Println(n)`),
		"2\n",
	);
});

section("Maps created by JavaScript code");

test("a map returned by a JS function reads with len, range and comma-ok", () => {
	const { js, errors } = compileDts(
		`declare function jsMap(): any;`,
		`package main

import "fmt"
import "js:./types.d.ts"

func main() {
	m := jsMap().(map[string]any)
	fmt.Println(len(m))
	for k, v := range m {
		fmt.Println(k, v)
	}
	v, ok := m["a"]
	fmt.Println(v, ok)
	m["c"] = 3
	delete(m, "a")
	fmt.Println(len(m), m["b"], m["c"])
}`,
	);
	assertEqual(errors.length, 0);
	assertEqual(
		runJs(js, { jsMap: () => ({ a: 1, b: 2 }) }),
		"2\na 1\nb 2\n1 true\n2 2 3",
	);
});

section("The size counter is hidden from JavaScript enumeration");

// What JavaScript code sees on a Go map: the counter and the tags are
// non-enumerable symbols, so spread, `Object.keys` and `for…in` see only the
// Go keys (the plan invariant "Maps stay plain objects").
const inspectMap = (m) => {
	const d = Object.getOwnPropertyDescriptor(m, Symbol.for("gofront.mapSize"));
	return `${d?.enumerable} ${Object.getOwnPropertySymbols({ ...m }).length}`;
};

test("every map form hides its size counter from JavaScript enumeration", () => {
	const { js, errors } = compileDts(
		`declare function inspect(m any): string;`,
		`package main

import "fmt"
import "js:./types.d.ts"

func main() {
	a := map[string]int{"x": 1}
	b := make(map[string]int)
	k := "y"
	c := map[string]int{k: 2}
	fmt.Println(inspect(a), inspect(b), inspect(c))
}`,
	);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js, { inspect: inspectMap }), "false 0 false 0 false 0");
});

section(
	"Map element writes through comma-ok, range, for clauses, and nil maps",
);

test("comma-ok map index, type assert, range, and for-clause writes update len(m)", async () => {
	await assertAllTargetsOutput(
		prog(
			`src := map[string]int{"x": 42}
	dst1 := map[string]int{}
	var ok bool
	dst1["v"], ok = src["x"]
	fmt.Println(len(dst1), dst1["v"], ok)

	dst2 := map[string]int{}
	var a any = 42
	dst2["v"], ok = a.(int)
	fmt.Println(len(dst2), dst2["v"], ok)

	dst3 := map[string]int{}
	for dst3["i"], dst3["v"] = range []int{10, 20} {
	}
	fmt.Println(len(dst3), dst3["i"], dst3["v"])

	dst4k := map[string]string{}
	dst4v := map[string]int{}
	for dst4k["k"], dst4v["v"] = range map[string]int{"a": 7} {
	}
	fmt.Println(len(dst4k), dst4k["k"], len(dst4v), dst4v["v"])

	dst5 := map[string]int{}
	for dst5["i"] = range 3 {
	}
	fmt.Println(len(dst5), dst5["i"])

	dst6i := map[string]int{}
	dst6r := map[string]rune{}
	for dst6i["i"], dst6r["r"] = range "ab" {
	}
	fmt.Println(len(dst6i), dst6i["i"], len(dst6r), dst6r["r"])

	dst7 := map[string]int{}
	for dst7["a"] = 1; dst7["a"] < 2; dst7["a"], dst7["b"] = 2, 3 {
	}
	fmt.Println(len(dst7), dst7["a"], dst7["b"])

	dst8 := NamedMap{}
	dst8["a"], dst8["b"] = 5, 6
	fmt.Println(dst8.Count(), dst8["a"], dst8["b"])`,
			`type NamedMap map[string]int
func (m NamedMap) Count() int { return len(m) }
`,
		),
		"1 42 true\n1 42 true\n2 1 20\n1 a 1 7\n1 2\n1 1 1 98\n2 2 3\n2 5 6\n",
	);
});

test("strict both packages panic with Go's nil-map message on comma-ok, range, for-clause, compound assign, and inc/dec", async () => {
	await assertOutput(
		`//gofront:target both
package main

import "fmt"

func nilMap() map[string]int { return nil }
func nilStrMap() map[string]string { return nil }
func nilI64Map() map[string]int64 { return nil }

func catch(fn func()) {
	defer func() {
		fmt.Println(recover())
	}()
	fn()
}

func main() {
	src := map[string]int{"x": 42}
	var a any = 42
	catch(func() {
		var dst map[string]int
		var ok bool
		dst["v"], ok = src["x"]
		_ = ok
	})
	catch(func() {
		var dst map[string]int
		var ok bool
		dst["v"], ok = a.(int)
		_ = ok
	})
	catch(func() {
		var dst map[string]int
		for dst["i"] = range []int{10} {
		}
	})
	catch(func() {
		var dst map[string]int
		for dst["i"] = 1; false; {
		}
	})
	catch(func() {
		m := nilMap()
		m["a"] += 1
	})
	catch(func() {
		m := nilMap()
		m["a"]++
	})
	catch(func() {
		nilMap()["a"] += 1
	})
	catch(func() {
		nilMap()["a"]++
	})
	catch(func() {
		m := nilStrMap()
		m["a"] += "x"
	})
	catch(func() {
		m := nilI64Map()
		m["a"] += 1
	})
}
`,
		`${Array(10).fill("assignment to entry in nil map").join("\n")}\n`,
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
