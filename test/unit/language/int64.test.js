// GoFront test suite — 64-bit compound assignments with untyped constants

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertProgramOutput,
	section,
	summarize,
	test,
} from "../helpers.js";

section("int64 — untyped constant operands of compound assignments");

test("uint64 += untyped constant above 2^32", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

const half = 1 << 51

func main() {
	var b uint64 = 1
	b += half
	fmt.Println(b)
}
`,
		"2251799813685249\n",
	);
});

test("int64 -= untyped constant", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

const half = 1 << 51

func main() {
	var c int64 = 1
	c -= half
	fmt.Println(c)
}
`,
		"-2251799813685247\n",
	);
});

test("uint64 |= and *= with untyped constants", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

const half = 1 << 51
const three = 1 + 2

func main() {
	var b uint64 = 1
	b |= half
	fmt.Println(b)
	b *= three
	fmt.Println(b)
}
`,
		"2251799813685249\n6755399441055747\n",
	);
});

test("map element of 64-bit type with a constant operand", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

const half = 1 << 51

func main() {
	m := map[string]uint64{"a": 1}
	m["a"] += half
	fmt.Println(m["a"])
}
`,
		"2251799813685249\n",
	);
});

section("int64 — compound assignments in for post statements");

test("uint64 += untyped constant in a for post statement", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const half = 1 << 51

func main() {
	var b uint64 = 1
	for i := 0; i < 1; b += half {
		i++
	}
	fmt.Println(b)
}
`,
		"2251799813685249\n",
	);
});

test("int64 -= untyped constant in a for post statement", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const half = 1 << 51

func main() {
	var n int64 = 0
	for i := 0; i < 2; n -= half {
		i++
	}
	fmt.Println(n)
}
`,
		"-4503599627370496\n",
	);
});

section("int64 — float-spelled integral constants in 64-bit slots");

test("var x int64 = 1e3 mixes with an int64", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var y int64 = 1
	var x int64 = 1e3
	fmt.Println(x + y)
}
`,
		"1001\n",
	);
});

test("append of 1.0 mixes with an int64", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var y int64 = 1
	fmt.Println(append([]int64{}, 1.0)[0] + y)
}
`,
		"2\n",
	);
});

test("append of 1e3 to a slice variable", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var y int64 = 1
	a := []int64{}
	a = append(a, 1e3)
	fmt.Println(a[0] + y)
}
`,
		"1001\n",
	);
});

test("defined 64-bit type from 1.0", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type MyI64 int64
func main() {
	var x MyI64 = 1.0
	fmt.Println(x + 2)
}
`,
		"3\n",
	);
});

test("min with 1.0 mixes with an int64", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var y int64 = 1
	fmt.Println(min(int64(10), 1.0) + y)
}
`,
		"2\n",
	);
});

test("uint64 from 1e3", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var y uint64 = 1
	var x uint64 = 1e3
	fmt.Println(x + y)
}
`,
		"1001\n",
	);
});

test("call argument 2.0", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func f(v int64) int64 { return v + 1 }
func main() {
	fmt.Println(f(2.0))
}
`,
		"3\n",
	);
});

test("return 5.0 from an int64 function", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func g() int64 { return 5.0 }
func main() {
	fmt.Println(g() + 1)
}
`,
		"6\n",
	);
});

test("struct field value 2.0", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type S struct{ V int64 }
func main() {
	fmt.Println(S{V: 2.0}.V + 1)
}
`,
		"3\n",
	);
});

test("slice and array literals of float-spelled ints", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	a := []int64{1.0, 2e1}
	b := [2]int64{1.0, 2e1}
	fmt.Println(a[0]+a[1], b[0]+b[1])
}
`,
		"21 21\n",
	);
});

test("multi-result return of float-spelled ints", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func h() (int64, int64) { return 1.0, 2e0 }
func main() {
	a, b := h()
	fmt.Println(a + b)
}
`,
		"3\n",
	);
});

test("multi-value var declaration", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var a, b int64 = 1.0, 2
	fmt.Println(a + b)
}
`,
		"3\n",
	);
});

test("generic argument 2.0", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func id[T any](v T) T { return v }
func main() {
	fmt.Println(id[int64](2.0) + 1)
}
`,
		"3\n",
	);
});

test("typed constant 1e3", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var y int64 = 1
	const c int64 = 1e3
	fmt.Println(c + y)
}
`,
		"1001\n",
	);
});

test("package variable 1e3", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

var pv int64 = 1e3
func main() {
	fmt.Println(pv + 1)
}
`,
		"1001\n",
	);
});

test("negative float-spelled ints", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func f(v int64) int64 { return v + 1 }
func main() {
	var x int64 = -1.0
	var y int64 = 1
	fmt.Println(x+y, f(-2.0), append([]int64{}, -1.0)[0]+y)
}
`,
		"0 -1 0\n",
	);
});

test("time.Duration from 1e9", async () => {
	await assertProgramOutput(
		`package main

import "fmt"
import "time"


func main() {
	var d time.Duration = 1e9
	fmt.Println(d + time.Second)
}
`,
		"2s\n",
	);
});

test("closure multi-result 3.0", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	fn := func() (int64, error) { return 3.0, nil }
	v, _ := fn()
	fmt.Println(v + 1)
}
`,
		"4\n",
	);
});

test("switch case 1.0 on an int64", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var x int64 = 1
	switch x {
	case 1.0:
		fmt.Println("one")
	default:
		fmt.Println("other")
	}
}
`,
		"one\n",
	);
});

test("float-spelled constant controls", async () => {
	await assertProgramOutput(
		`package main

import "fmt"


func main() {
	var x int64 = 5
	x += 1.0
	fmt.Println(x, int64(2.0), 'a'+1, x<<2.0, map[int64]int{1.0: 5}[1])
}
`,
		"6 2 98 24 5\n",
	);
});

test("named untyped constants in 64-bit slots", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type MyI64 int64
const k = 3
const x2 int64 = 3
func f(v int64) int64 { return v + 1 }
func main() {
	var x MyI64 = k
	var a, b int64 = 1, k
	var c, d MyI64 = 1, k
	fmt.Println(x+1, a+b, c+d, f(k), append([]int64{}, k)[0]+1, -k+x2)
}
`,
		"4 4 4 4 4 0\n",
	);
});

test("named untyped constants spelled as floats", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type MyI64 int64
const k2 = 3.0
const k3 = 2e0
func f(v int64) int64 { return v + 1 }
func main() {
	var y int64 = 1
	var x MyI64 = k2
	fmt.Println(x+1, y+k3, f(k2))
}
`,
		"4 3 4\n",
	);
});

test("constant whose name ends in n beside an int64", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

const horizon = 3
func main() {
	var x int64 = 1
	x += horizon
	fmt.Println(x+horizon, min(x, horizon), append([]int64{}, horizon)[0])
}
`,
		"7 3 3\n",
	);
});

test("map element -- below zero on uint, uintptr and uint64 wraps to the maximum (all targets)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	mu := map[int]uint{1: 0}
	mu[1]--
	mp := map[int]uintptr{1: 0}
	mp[1]--
	m64 := map[int]uint64{1: 0}
	m64[1]--
	mi := map[int]int{1: 0}
	mi[1]--
	fmt.Println(mu, mp, m64, mi)
}
`,
		"map[1:18446744073709551615] map[1:18446744073709551615] map[1:18446744073709551615] map[1:-1]\n",
	);
});

test("map element ++ and -- wrap to the element type", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	mu8 := map[string]uint8{"a": 255}
	mu8["a"]++
	mi8 := map[string]int8{"a": -128}
	mi8["a"]--
	mi := map[int]uint8{1: 255}
	mi[1] += 1
	s := []uint8{255}
	s[0]++
	fmt.Println(mu8["a"], mi8["a"], mi[1], s[0])
}
`,
		"0 127 0 0\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
