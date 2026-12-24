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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
