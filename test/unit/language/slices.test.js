// GoFront test suite — zero values of slice-typed array and make elements

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertOutput,
	assertProgramOutput,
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

test("append growth zero-fills array elements", async () => {
	await assertAllTargetsOutput(
		prog(
			`	s := make([][2]int, 3)
	s = append(s, [2]int{})
	s2 := s[:cap(s)]
	fmt.Println(s2[len(s2)-1][1])`,
		),
		"0\n",
	);
});

test("append growth zero-fills string array elements", async () => {
	await assertAllTargetsOutput(
		prog(
			`	s := make([][1]string, 3)
	s = append(s, [1]string{})
	s2 := s[:cap(s)]
	fmt.Println(s2[len(s2)-1][0] == "")`,
		),
		"true\n",
	);
});

test("append growth zero-fills nested array and slice elements", async () => {
	await assertAllTargetsOutput(
		prog(
			`	s := make([][1][]int, 3)
	s = append(s, [1][]int{})
	s2 := s[:cap(s)]
	fmt.Println(len(s2[len(s2)-1][0]))
	s3 := make([][2][2]int, 3)
	s3 = append(s3, [2][2]int{})
	s4 := s3[:cap(s3)]
	fmt.Println(s4[len(s4)-1][1][1])`,
		),
		"0\n0\n",
	);
});

test("append growth zero-fills struct, complex and named array elements", async () => {
	await assertAllTargetsOutput(
		prog(
			`	s := make([]P, 3)
	s = append(s, P{})
	s2 := s[:cap(s)]
	fmt.Println(s2[len(s2)-1].X, s2[len(s2)-1].A[1])
	c := make([]complex128, 3)
	c = append(c, 0)
	c2 := c[:cap(c)]
	fmt.Println(c2[len(c2)-1], real(c2[len(c2)-1]))
	n := make([]N, 3)
	n = append(n, N{})
	n2 := n[:cap(n)]
	fmt.Println(n2[len(n2)-1][1])`,
			`type P struct{ X int; A [2]int }
type N [2]int
`,
		),
		"0 0\n(0+0i) 0\n0\n",
	);
});

test("append growth gives each spare element its own value", async () => {
	await assertAllTargetsOutput(
		prog(
			`	s := make([][2]int, 3)
	s = append(s, [2]int{})
	t := s[:cap(s)]
	t[len(t)-1][0] = 7
	fmt.Println(t[len(t)-2][0], t[len(t)-1][0])
	u := make([]P, 3)
	u = append(u, P{})
	v := u[:cap(u)]
	v[len(v)-1].A[0] = 5
	fmt.Println(v[len(v)-2].A[0], v[len(v)-1].A[0])`,
			`type P struct{ A [2]int }
`,
		),
		"0 7\n0 5\n",
	);
});

test("package-level arrays of arrays, structs and complex read as zero", async () => {
	await assertAllTargetsOutput(
		prog(
			`	fmt.Println(a[1][1][0], b[1][1], c[1].A[1], d[1][1].A[1], len(e[1][1][0]), f[69][1], g[2][1])`,
			`type N [2]int
type P struct{ A [2]int }
var a [2][2]N
var b [2]N
var c [2]P
var d [2][2]P
var e [2][2][1][]string
var f [70][2]int
var g [3][2]complex64
`,
		),
		"0 0 0 0 0 0 (0+0i)\n",
	);
});

section("Keyed literals of named slice types");

test("a keyed named string slice literal is a dense slice", async () => {
	await assertAllTargetsOutput(
		prog(
			`	v := Vec{2: "ok"}
	fmt.Println(len(v), v[2], v[0] == "")`,
			"type Vec []string",
		),
		"3 ok true\n",
	);
});

test("keyed byte and out-of-order int slice literals", async () => {
	await assertAllTargetsOutput(
		prog(
			`	b := Bytes{2: 65}
	v := Ints{3: 9, 1: 4}
	fmt.Println(len(b), b[2], len(v), v[0], v[1], v[3])`,
			"type Bytes []byte\ntype Ints []int",
		),
		"3 65 4 0 4 9\n",
	);
});

test("unkeyed named slice, named array and plain slice literals are unchanged", async () => {
	await assertAllTargetsOutput(
		prog(
			`	fmt.Println(Vec{"a", "b"}, A{2: "ok"}, []string{2: "ok"}, len(Vec{}))`,
			"type Vec []string\ntype A [3]string",
		),
		"[a b] [  ok] [  ok] 0\n",
	);
});

section("make and clear — each element owns its zero value");

test("make of anonymous structs gives each element its own value", async () => {
	await assertProgramOutput(
		prog(`	s := make([]struct{ X int }, 2)
	s[0].X = 9
	fmt.Println(s[0].X, s[1].X)`),
		"9 0\n",
	);
});

test("make with capacity then reslice gives each element its own value", async () => {
	await assertProgramOutput(
		prog(`	s := make([]struct{ X int }, 1, 3)
	s = s[:3]
	s[1].X = 9
	fmt.Println(s[0].X, s[1].X, s[2].X)`),
		"0 9 0\n",
	);
});

test("make of struct arrays gives each element its own value", async () => {
	await assertProgramOutput(
		prog(`	s := make([][2]struct{ X int }, 2)
	s[0][0].X = 9
	fmt.Println(s[0][0].X, s[1][0].X)`),
		"9 0\n",
	);
});

test("make of structs holding arrays gives each element its own array", async () => {
	await assertProgramOutput(
		prog(`	s := make([]struct {
		P *int
		A [1]int
	}, 2)
	s[0].A[0] = 9
	fmt.Println(s[0].A[0], s[1].A[0])`),
		"9 0\n",
	);
});

test("make of nil maps in a js package gives each element its own map", async () => {
	await assertOutput(
		prog(`	s := make([]map[string]int, 2)
	s[0]["a"] = 1
	fmt.Println(len(s[0]), len(s[1]))`),
		"1 0\n",
		{ targets: ["js"] },
	);
});

test("make, clear and array zeros of already-fresh types still work", async () => {
	await assertAllTargetsOutput(
		prog(
			`	a := make([][2]int, 2)
	a[0][0] = 5
	p := make([]P, 2)
	p[0].V = 5
	c := []struct{ X int }{{1}, {2}}
	clear(c)
	c[0].X = 7
	var g [2][2]struct{ X int }
	g[0][0].X = 3
	n := new([2]struct{ X int })
	n[0].X = 4
	fmt.Println(a[0][0], a[1][0], p[0].V, p[1].V, c[0].X, c[1].X, g[0][0].X, g[1][0].X, n[0].X, n[1].X)`,
			"type P struct{ V int }",
		),
		"5 0 5 0 7 0 3 0 4 0\n",
	);
});

section("Held element addresses survive append");

test("append over a resliced slice writes through &a[1]", async () => {
	await assertOutput(
		prog(
			`a := []S{{1}, {2}, {3}}
	p := &a[1]
	a = append(a[:1], a[2:]...)
	fmt.Println(*p)`,
			"type S struct{ A int }",
		),
		"{3}\n",
		{ targets: ["js", "both"] },
	);
});

test("append onto a reslice copy writes through &a[1]", async () => {
	await assertOutput(
		prog(
			`a := []S{{1}, {2}, {3}}
	p := &a[1]
	a = a[:1]
	a = append(a, S{9})
	fmt.Println(*p, a)`,
			"type S struct{ A int }",
		),
		"{9} [{1} {9}]\n",
		{ targets: ["js", "both"] },
	);
});

test("append into make spare capacity writes through &a[1]", async () => {
	await assertOutput(
		prog(
			`a := make([]S, 2, 4)
	p := &a[1]
	a = append(a[:1], S{9})
	fmt.Println(*p, a[0], a[1], len(a))`,
			"type S struct{ A int }",
		),
		"{9} {0} {9} 2\n",
		{ targets: ["js", "both"] },
	);
});

test("a grown append leaves the old backing array's element alone", async () => {
	await assertOutput(
		prog(
			`a := []S{{1}, {2}, {3}}
	p := &a[1]
	a = append(a, S{4})
	fmt.Println(*p, len(a), a[1])`,
			"type S struct{ A int }",
		),
		"{2} 4 {2}\n",
		{ targets: ["js", "both"] },
	);
});

test("copy into a slice writes through &d[0]", async () => {
	await assertOutput(
		prog(
			`d := []S{{1}, {2}}
	dp := &d[0]
	copy(d, []S{{4}, {5}})
	fmt.Println(*dp, d)`,
			"type S struct{ A int }",
		),
		"{4} [{4} {5}]\n",
		{ targets: ["js", "both"] },
	);
});

test("copy into a slice of anonymous structs writes through &d[0]", async () => {
	await assertOutput(
		prog(
			`d := []struct{ A int; B int }{{1, 2}}
	dp := &d[0]
	copy(d, []struct{ A int; B int }{{4, 5}})
	fmt.Println(d[0].A, dp.A)`,
		),
		"4 4\n",
		{ targets: ["js", "both"] },
	);
});

section("Grown appends copy element values");

test("append growth copies struct elements into the new backing array", async () => {
	await assertOutput(
		prog(
			`s := []St{{1}, {2}}
	u := append(s[:1:1], St{5})
	s[0].A = 7
	fmt.Println(u)`,
			"type St struct{ A int }",
		),
		"[{1} {5}]\n",
		{ targets: ["js", "both"] },
	);
});

test("append growth copies array elements into the new backing array", async () => {
	await assertOutput(
		prog(
			`s := [][2]int{{1, 2}}
	u := append(s[:1:1], [2]int{3, 4})
	s[0][0] = 7
	fmt.Println(u)`,
		),
		"[[1 2] [3 4]]\n",
		{ targets: ["js", "both"] },
	);
});

test("slices.Insert growth keeps the old elements independent", async () => {
	await assertOutput(
		prog(
			`s := []St{{1}, {2}}
	u := slices.Insert(s[:1:1], 1, St{5})
	s[0].A = 7
	fmt.Println(u)`,
			'import "slices"\n\ntype St struct{ A int }',
		),
		"[{1} {5}]\n",
		{ targets: ["js", "both"] },
	);
});

section("Owned appends keep aliases and range stable");

// A local slice nothing else holds grows in place on `append` (the ownership
// flag, see src/lower/ownership.js).  Every form that may alias the slice
// clears the flag first, so an alias never sees a later append.

test("a slice alias made before an append does not see it", async () => {
	await assertAllTargetsOutput(
		prog(`	a := []int{1, 2}
	b := a
	a = append(a, 9)
	fmt.Println(len(b), len(a), b[0], b[1])`),
		"2 3 1 2\n",
	);
});

test("passing a slice to a call before an append keeps the callee's view", async () => {
	await assertAllTargetsOutput(
		prog(
			`a := []int{1}
	n := take(a)
	a = append(a, 2)
	fmt.Println(n, len(a))`,
			"func take(xs []int) int { return len(xs) }\n",
		),
		"1 2\n",
	);
});

test("a reslice alias made before an append keeps its length", async () => {
	await assertAllTargetsOutput(
		prog(`	a := []int{1, 2, 3}
	b := a[1:]
	a = append(a, 4)
	fmt.Println(len(b), b[0], len(a))`),
		"2 2 4\n",
	);
});

test("a struct field holding a slice before an append keeps its length", async () => {
	await assertAllTargetsOutput(
		prog(
			`var s S
	a := []int{1}
	s.xs = a
	a = append(a, 2)
	fmt.Println(len(s.xs), len(a))`,
			"type S struct{ xs []int }\n",
		),
		"1 2\n",
	);
});

test("a map value holding a slice before an append keeps its length", async () => {
	await assertAllTargetsOutput(
		prog(`	m := map[string][]int{}
	a := []int{1}
	m["k"] = a
	a = append(a, 2)
	fmt.Println(len(m["k"]), len(a))`),
		"1 2\n",
	);
});

test("a slice boxed into an interface before an append keeps its length", async () => {
	await assertAllTargetsOutput(
		prog(`	a := []int{1}
	var v any = a
	a = append(a, 2)
	fmt.Println(len(v.([]int)), len(a))`),
		"1 2\n",
	);
});

test("a returned slice keeps its length after the caller appends", async () => {
	await assertAllTargetsOutput(
		prog(
			`a := []int{1, 2}
	b := first(a)
	a = append(a, 3)
	fmt.Println(len(b), len(a))`,
			"func first(xs []int) []int { return xs }\n",
		),
		"2 3\n",
	);
});

test("range holds the array: an in-loop append and store see the original elements", async () => {
	await assertAllTargetsOutput(
		prog(`	a := []int{1, 2, 3}
	for _, v := range a {
		fmt.Println(v)
		a = append(a, v)
		a[2] = 100
	}
	fmt.Println(len(a), a[0], a[1], a[2])`),
		"1\n2\n3\n6 1 2 100\n",
	);
});

test("make with spare capacity appends through the view without losing elements", async () => {
	await assertAllTargetsOutput(
		prog(`	a := make([]int, 0, 8)
	a = append(a, 1)
	a = append(a, 2)
	fmt.Println(len(a), a[0], a[1])`),
		"2 1 2\n",
	);
});

test("an alias of a spare-capacity slice keeps the length made before an append", async () => {
	await assertAllTargetsOutput(
		prog(`	a := make([]int, 1, 4)
	a[0] = 5
	b := a
	a = append(a, 6)
	fmt.Println(len(a), len(b), a[0], a[1], b[0])`),
		"2 1 5 6 5\n",
	);
});

test("an owned multi-element append copies each element", async () => {
	await assertAllTargetsOutput(
		prog(`	a := []int{1}
	a = append(a, 2, 3)
	fmt.Println(len(a), a[0], a[1], a[2])`),
		"3 1 2 3\n",
	);
});

test("an owned spread append copies each element", async () => {
	await assertAllTargetsOutput(
		prog(`	a := []int{1}
	b := []int{2, 3}
	a = append(a, b...)
	fmt.Println(len(a), a[0], a[1], a[2])`),
		"3 1 2 3\n",
	);
});

test("an owned struct-element append stores a copy of the value", async () => {
	await assertAllTargetsOutput(
		prog(
			`var s []St
	p := St{1}
	s = append(s, p)
	p.A = 2
	fmt.Println(s[0].A, len(s))`,
			"type St struct{ A int }\n",
		),
		"1 1\n",
	);
});

test("slice ownership is cleared when aliased after if/switch/type-switch init, else-if cond, or multi-spec var", async () => {
	await assertAllTargetsOutput(
		prog(
			`var a, b []int
	if a = []int{1}; true {
		b = a
	}
	a = append(a, 99)
	fmt.Println(len(b), len(a))

	var c, d []int
	switch c = []int{1}; true {
	case true:
		d = c
	}
	c = append(c, 99)
	fmt.Println(len(d), len(c))

	var e, f []int
	var x any = 1
	switch e = []int{1}; x.(type) {
	case int:
		f = e
	}
	e = append(e, 99)
	fmt.Println(len(f), len(e))

	var saved []int
	var g []int
	if g = []int{1}; saveSlice(&saved, g) {
	}
	g = append(g, 99)
	fmt.Println(len(saved), len(g))

	saved = nil
	h := []int{1}
	if false {
	} else if saveSlice(&saved, h) {
	}
	h = append(h, 99)
	fmt.Println(len(saved), len(h))

	saved = nil
	k := []int{1}
	if false {
	} else if false {
	} else if saveSlice(&saved, k) {
	}
	k = append(k, 99)
	fmt.Println(len(saved), len(k))

	saved = nil
	var m []int
	if false {
	} else if m = []int{1}; saveSlice(&saved, m) {
	}
	m = append(m, 99)
	fmt.Println(len(saved), len(m))

	saved = nil
	var n []int
	switch n = []int{1}; true {
	case saveSlice(&saved, n):
	}
	n = append(n, 99)
	fmt.Println(len(saved), len(n))

	var (
		p = []int{1}
		q = p
	)
	p = append(p, 99)
	fmt.Println(len(q), len(p))`,
			"func saveSlice(dst *[]int, s []int) bool { *dst = s; return true }\n",
		),
		"1 2\n1 2\n1 2\n1 2\n1 2\n1 2\n1 2\n1 2\n1 2\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
