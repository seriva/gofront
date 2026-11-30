// GoFront test suite — zero values of slice-typed array and make elements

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

section("Slice-typed element zero values");

test("local array of slices reads as empty", async () => {
	await assertAllTargetsOutput(
		prog(`	var a [1][]int
	fmt.Println(len(a[0]), [0]int(a[0]))`),
		"0 []\n",
	);
});

test("make of slices appends to empty elements", async () => {
	await assertAllTargetsOutput(
		prog(`	m := make([][]int, 1)
	m[0] = append(m[0], 7)
	fmt.Println(m[0][0], len(m))`),
		"7 1\n",
	);
});

test("nested array of slices reads as empty", async () => {
	await assertAllTargetsOutput(
		prog(`	var a [2][2][]int
	fmt.Println(len(a[1][1]))`),
		"0\n",
	);
});

test("make of named slices appends to empty elements", async () => {
	await assertAllTargetsOutput(
		prog(
			`	m := make([]Ints, 1)
	m[0] = append(m[0], 5)
	fmt.Println(m[0][0])
	var a [2]Ints
	fmt.Println(len(a[1]))`,
			"type Ints []int\n",
		),
		"5\n0\n",
	);
});

test("make with spare capacity keeps empty slices", async () => {
	await assertAllTargetsOutput(
		prog(`	m := make([][]int, 1, 3)
	m = m[:3]
	fmt.Println(len(m[0]), len(m[2]))`),
		"0 0\n",
	);
});

test("package-level array of slices reads as empty", async () => {
	await assertAllTargetsOutput(
		prog(
			"	fmt.Println(len(a[0]), len(a[1]), len(big[69]), len(n[1][1]))",
			"var a [2][]int\nvar big [70][]int\nvar n [2][2][]int\n",
		),
		"0 0 0 0\n",
	);
});

test("package-level named-slice array and struct field array", async () => {
	await assertAllTargetsOutput(
		prog(
			"	fmt.Println(len(g[0]), len(append(g[1], 4)), len(s.a[1]))",
			"type Ints []int\nvar g [2]Ints\ntype S struct{ a [2][]int }\nvar s S\n",
		),
		"0 1 0\n",
	);
});

test("controls: struct, literal, string elements still work", async () => {
	await assertAllTargetsOutput(
		prog(
			`	var a [1]struct{ xs []int }
	b := [3][]int{2: {9}}
	c := make([]string, 2)
	fmt.Println(len(a[0].xs), len(b[0]), len(b[2]), c[0] == "", g[1] == "")`,
			"var g [2]string\n",
		),
		"0 0 1 true true\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
