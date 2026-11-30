// GoFront test suite — slice-to-array and slice-to-array-pointer conversions

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertOutput,
	section,
	summarize,
	test,
} from "../helpers.js";

const prog = (body, decls = "") => `package main

import "fmt"

${decls}
func try(f func()) {
	defer func() { fmt.Println(recover()) }()
	f()
}

func main() {
${body}
}
`;

const jsOnly = (src, want) => assertOutput(src, want, { targets: ["js"] });

section("Slice-to-array value conversions");

test("[N]T(s) deep-copies struct and array elements", async () => {
	await assertAllTargetsOutput(
		prog(
			`	s := []S{{1}, {2}}
	a := [2]S(s)
	s[0].X = 9
	t := [][2]int{{1, 2}, {3, 4}}
	b := [2][2]int(t)
	t[0][0] = 9
	fmt.Println(a, b)`,
			"type S struct{ X int }",
		),
		"[{1} {2}] [[1 2] [3 4]]\n",
	);
});

test("a short slice panics with Go's text, also for named arrays", async () => {
	const msg =
		"runtime error: cannot convert slice with length 1 to array or pointer to array with length 2\n";
	await assertAllTargetsOutput(
		prog(
			`	try(func() { _ = [2]int([]int{1}) })
	try(func() { _ = A2([]int{1}) })`,
			"type A2 [2]int",
		),
		`${msg}${msg}`,
	);
});

test("a nil slice converts to [0]T", async () => {
	await assertAllTargetsOutput(
		prog(`	var s []int
	fmt.Println([0]int(s))`),
		"[]\n",
	);
});

section("Slice-to-array-pointer conversions (js)");

test("(*[N]T)(s) aliases the slice storage", async () => {
	await jsOnly(
		prog(`	s := []int{1, 2}
	p := (*[2]int)(s)
	p[0] = 7
	s[1] = 5
	fmt.Println(s[0], *p, len(p))
	s32 := []int32{1, 2}
	q := (*[2]int32)(s32)
	q[1] = 9
	fmt.Println(s32)
	s3 := []int{1, 2, 3}
	r := (*[2]int)(s3)
	r[1] = 8
	fmt.Println(s3, *r)`),
		"7 [7 5] 2\n[1 9]\n[1 8 3] [1 8]\n",
	);
});

test("a named array or pointer type converts a slice the same way", async () => {
	await jsOnly(
		prog(
			`	s := []int{1, 2, 3}
	p := P(s)
	p[0] = 4
	q := (*A)(s)
	q[1] = 6
	fmt.Println(s, *p, *q)`,
			"type A [2]int\ntype P *[2]int",
		),
		"[4 6 3] [4 6] [4 6]\n",
	);
});

test("(*[N]T)(s) is nil for a nil slice and panics on a short slice", async () => {
	await jsOnly(
		prog(`	var s []int
	fmt.Println((*[0]int)(s) == nil)
	try(func() { _ = (*[2]int)([]int{1}) })`),
		"true\nruntime error: cannot convert slice with length 1 to array or pointer to array with length 2\n",
	);
});

test("(*[N]T)(s) of one slice gives equal pointers, also as map keys", async () => {
	await jsOnly(
		prog(`	s := []int{1, 2, 3, 4}
	p := (*[2]int)(s)
	q := (*[2]int)(s)
	fmt.Println(p == q)
	m := map[*[2]int]bool{}
	m[p] = true
	fmt.Println(m[q], len(m))
	t := (*[2]int)(s[1:])
	fmt.Println(p == t, t == (*[2]int)(s[1:3]), p == (*[2]int)(s[:2]), *t)
	by := []byte{1, 2, 3}
	x, y := (*[2]byte)(by), (*[2]byte)(by)
	fmt.Println(x == y, x[1])`),
		"true\ntrue 1\nfalse true true [2 3]\ntrue 2\n",
	);
});

test("(*[N]T)(s) caps the array at N", async () => {
	await jsOnly(
		prog(`	s := []int{1, 2, 3, 4}
	p := (*[2]int)(s)
	q := p[:]
	fmt.Println(cap(q), len(q))
	b := make([]int, 2, 6)
	fmt.Println(cap((*[2]int)(b)[:]))
	try(func() { q = q[:3] })`),
		"2 2\n2\nruntime error: slice bounds out of range [:3] with capacity 2\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
