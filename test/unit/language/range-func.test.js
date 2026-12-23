// GoFront test suite — labeled break/continue on range-over-func loops

import { fileURLToPath } from "node:url";
import {
	assertAllTargetsOutput,
	assertProgramOutput,
	section,
	summarize,
	test,
} from "../helpers.js";

section("Range-over-func: labeled break and continue");

test("break to the label of the range-over-func loop", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	_ = yield(0) && yield(1)
}

func main() {
outer:
	for x := range seq {
		fmt.Println(x)
		break outer
	}
	fmt.Println("done")
}
`,
		"0\ndone\n",
	);
});

test("continue to the label of the range-over-func loop", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	_ = yield(0) && yield(1)
}

func main() {
outer:
	for x := range seq {
		fmt.Println(x)
		continue outer
	}
	fmt.Println("done")
}
`,
		"0\n1\ndone\n",
	);
});

test("continue to the range-over-func label from a nested for", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	_ = yield(0) && yield(1)
}

func main() {
outer:
	for x := range seq {
		for y := 0; y < 2; y++ {
			fmt.Println(x, y)
			continue outer
		}
	}
	fmt.Println("done")
}
`,
		"0 0\n1 0\ndone\n",
	);
});

section("Range-over-func: labels of enclosing loops");

test("continue to an enclosing range-over-func label from a nested one", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	for i := 0; i < 2; i++ {
		if !yield(i) {
			return
		}
	}
}

func main() {
outer:
	for x := range seq {
		for y := range seq {
			fmt.Println(x, y)
			continue outer
		}
	}
	fmt.Println("done")
}
`,
		"0 0\n1 0\ndone\n",
	);
});

test("break to an enclosing range-over-func label from a nested one", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	for i := 0; i < 2; i++ {
		if !yield(i) {
			return
		}
	}
}

func main() {
outer:
	for x := range seq {
		for y := range seq {
			fmt.Println(x, y)
			break outer
		}
	}
	fmt.Println("done")
}
`,
		"0 0\ndone\n",
	);
});

test("labels across three nested loops and plain loops in callbacks", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	for i := 0; i < 2; i++ {
		if !yield(i) {
			return
		}
	}
}

func main() {
outer:
	for x := range seq {
		for y := range seq {
			for z := range seq {
				fmt.Println(x, y, z)
				continue outer
			}
		}
	}
	fmt.Println("a")
	for x := range seq {
	mid:
		for k := 0; k < 2; k++ {
			for y := range seq {
				fmt.Println(x, k, y)
				continue mid
			}
		}
	}
	fmt.Println("b")
	for x := range seq {
	mid2:
		for k := 0; k < 2; k++ {
			for y := range seq {
				for z := range seq {
					fmt.Println(x, k, y, z)
					break mid2
				}
			}
		}
	}
	fmt.Println("done")
}
`,
		"0 0 0\n1 0 0\na\n0 0 0\n0 1 0\n1 0 0\n1 1 0\nb\n0 0 0 0\n1 0 0 0\ndone\n",
	);
});

test("range-over-func in a closure inside a labeled loop", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	for i := 0; i < 2; i++ {
		if !yield(i) {
			return
		}
	}
}

func main() {
outer:
	for i := 0; i < 1; i++ {
		f := func() {
			for x := range seq {
				fmt.Println(x)
			}
		}
		f()
		switch i {
		case 0:
			break outer
		}
	}
	fmt.Println("done")
}
`,
		"0\n1\ndone\n",
	);
});

test("break to a labeled switch from a range-over-func loop", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	for i := 0; i < 3; i++ {
		if !yield(i) {
			return
		}
	}
}

func main() {
L:
	switch {
	default:
		for x := range seq {
			if x == 1 {
				break L
			}
			fmt.Println(x)
		}
		fmt.Println("not reached")
	}
	fmt.Println("done")
}
`,
		"0\ndone\n",
	);
});

section("Range-over-func: forwarded multi-value returns");

test("return f() inside a range-over-func body boxes a forwarded struct into any", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }

func seq(yield func(int) bool) {
	_ = yield(0) && yield(1)
}

func get() (any, int) {
	for range seq {
		return makePair()
	}
	return nil, 0
}

func main() {
	v, n := get()
	_, ok := v.(T)
	fmt.Println(v, n, ok)
}
`,
		"{1} 1 true\n",
	);
});

test("a defer sees the named result forwarded from inside a range-over-func body", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }

func seq(yield func(int) bool) {
	_ = yield(0) && yield(1)
}

func get() (v any, n int) {
	defer func() {
		_, ok := v.(T)
		fmt.Println("defer", v, n, ok)
	}()
	for range seq {
		return makePair()
	}
	return nil, 0
}

func main() {
	v, n := get()
	_, ok := v.(T)
	fmt.Println(v, n, ok)
}
`,
		"defer {1} 1 true\n{1} 1 true\n",
	);
});

test("a defer sees named results returned from inside a range-over-func body", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ A int }

func makePair() (T, int) { return T{1}, 1 }

func seq(yield func(int) bool) {
	_ = yield(0) && yield(1)
}

func get() (v T, n int) {
	defer func() { fmt.Println("defer", v, n) }()
	for range seq {
		return makePair()
	}
	return T{}, 0
}

func one() (s string) {
	defer func() { fmt.Println("defer", s) }()
	for range seq {
		return "x"
	}
	return ""
}

func main() {
	v, n := get()
	fmt.Println(v, n)
	fmt.Println(one())
}
`,
		"defer {1} 1\n{1} 1\ndefer x\nx\n",
	);
});

test("a label names the range-over-func loop it precedes", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	for i := 1; i <= 3; i++ {
		if !yield(i) {
			return
		}
	}
}

func once(yield func(int) bool) { yield(1) }

func main() {
LA:
	for x := range once {
		_ = x
		if x == 2 {
			continue LA
		}
		continue LA
	}
	fmt.Println("done")
	n := 0
L2:
	for x := range seq {
		n += x
		if x == 2 {
			continue L2
		}
		continue L2
	}
	fmt.Println(n)
L4:
	for x := range seq {
		fmt.Println(x)
		if x == 2 {
			continue L4
		}
		break L4
	}
	fmt.Println("done")
L6:
	for x := range seq {
		for y := range seq {
			if y == 2 {
				continue L6
			}
			if y == 9 {
				break L6
			}
			fmt.Println(x, y)
		}
	}
	for x := range seq {
	L8:
		for i := 0; i < 3; i++ {
			if i == 1 {
				continue L8
			}
			if i == 9 {
				continue L8
			}
			fmt.Println("in", x, i)
		}
		break
	}
}
`,
		"done\n6\n1\ndone\n1 1\n2 1\n3 1\nin 1 0\nin 1 2\n",
	);
});

section("Range-over-func: enclosing range indexes captured by the body");

const SEQ = `func seq(y func(int) bool) {
	for _, v := range []int{1, 2, 3} {
		if !y(v) {
			return
		}
	}
}
`;

test("continue to the label of an enclosing range n loop", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${SEQ}
func main() {
L5:
	for i := range 2 {
		for x := range seq {
			if x == 2 {
				continue L5
			}
			fmt.Println(i, x)
		}
	}
}
`,
		"0 1\n1 1\n",
	);
});

test("unlabeled break and break to the outer label with an enclosing range n", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${SEQ}
func main() {
	for i := range 2 {
		for x := range seq {
			if x == 2 {
				break
			}
			fmt.Println(i, x)
		}
	}
L5:
	for i := range 2 {
		for x := range seq {
			if x == 2 {
				break L5
			}
			fmt.Println(i, x)
		}
	}
}
`,
		"0 1\n1 1\n0 1\n",
	);
});

test("an enclosing range over a slice, and int32 and uint8 indexes", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

${SEQ}
func main() {
	for i := range []int{0, 1} {
		for x := range seq {
			if x == 2 {
				break
			}
			fmt.Println(i, x)
		}
	}
	for _, v := range []string{"a", "b"} {
		for x := range seq {
			fmt.Println(v, x)
			break
		}
	}
	for i := range int32(2) {
		for x := range seq {
			fmt.Println(i, x)
			break
		}
	}
	for i := range uint8(2) {
		for x := range seq {
			fmt.Println(i, x)
			break
		}
	}
}
`,
		"0 1\n1 1\na 1\nb 1\n0 1\n1 1\n0 1\n1 1\n",
	);
});

test("a closure in a range-over-func body returns from itself", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func nums(yield func(int) bool) {
	for i := 1; i <= 3; i++ {
		if !yield(i) {
			return
		}
	}
}

func main() {
	for v := range nums {
		g := func() int { return v * 10 }
		f := func() (s string) {
			defer func() { s += "!" }()
		L:
			for w := range nums {
				switch {
				case w == v:
					break L
				}
				s += fmt.Sprint(w)
			}
			switch v {
			case 3:
				return "three"
			}
			return
		}
		fmt.Println(g(), f())
		if v == 2 {
			func() {
				for range nums {
					return
				}
			}()
			continue
		}
	}
	fmt.Println("done")
}
`,
		"10 !\n20 1!\n30 three!\ndone\n",
	);
});

section("Range-over-func: yielded arrays are copies");

test("a yielded array is a copy", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	arr := [2]int{1, 2}
	seq := func(yield func([2]int) bool) { yield(arr) }
	for v := range seq {
		v[0] = 9
	}
	fmt.Println(arr)
}
`,
		"[1 2]\n",
	);
});

test("the assign form copies a yielded array", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	arr := [2]int{1, 2}
	seq := func(yield func([2]int) bool) { yield(arr) }
	var v [2]int
	for v = range seq {
		v[0] = 9
	}
	fmt.Println(arr, v)
}
`,
		"[1 2] [9 2]\n",
	);
});

test("a yielded nested array is a deep copy", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	arr := [2][2]int{{1, 2}, {3, 4}}
	seq := func(yield func([2][2]int) bool) { yield(arr) }
	for v := range seq {
		v[1][0] = 9
	}
	fmt.Println(arr)
}
`,
		"[[1 2] [3 4]]\n",
	);
});

section("Range-over-func: assignment targets");

const assignCase = (name, body, want) =>
	test(name, async () => {
		await assertAllTargetsOutput(
			`package main

import "fmt"

type S struct{ N int }

func main() {
${body}
}
`,
			want,
		);
	});

assignCase(
	"a range-over-func *p target stores into the pointee",
	`	s := S{1}
	p := &s
	seq := func(yield func(S) bool) { yield(S{5}) }
	for *p = range seq {
	}
	fmt.Println(s)`,
	"{5}\n",
);

assignCase(
	"a range-over-func target that is address-taken is updated in place",
	`	s := S{1}
	ps := &s
	seq := func(yield func(S) bool) { yield(S{2}) }
	for s = range seq {
	}
	fmt.Println(*ps, ps == &s)`,
	"{2} true\n",
);

assignCase(
	"a range-over-func array target keeps the slice view of the array",
	`	var arr [2]int
	sl := arr[:]
	seq := func(yield func([2]int) bool) { yield([2]int{7, 8}) }
	for arr = range seq {
	}
	fmt.Println(sl)`,
	"[7 8]\n",
);

assignCase(
	"a two-value range-over-func stores a *p value target",
	`	s := S{1}
	p := &s
	seq := func(yield func(int, S) bool) { yield(3, S{4}) }
	var k int
	for k, *p = range seq {
	}
	fmt.Println(k, s)`,
	"3 {4}\n",
);

section("Range-over-func: defers in the body defer on the owner function");

test("a yield loop inside a closure defers on the closure", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func main() {
	g := func() {
		for x := range seq {
			defer fmt.Println("d", x)
		}
		fmt.Println("end")
	}
	g()
	fmt.Println("after")
}`,
		"end\nd 3\nd 2\nd 1\nafter\n",
	);
});

test("a method with a range-over-func defer defers on the method", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct{ N int }

func (t T) run() {
	for x := range seqN {
		defer fmt.Println("d", x, t.N)
	}
	fmt.Println("end")
}

func seqN(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func main() {
	T{7}.run()
	fmt.Println("after")
}`,
		"end\nd 3 7\nd 2 7\nd 1 7\nafter\n",
	);
});

test("a generic function with a range-over-func defer defers on the function", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seqN(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func run[T any](v T) {
	_ = v
	for x := range seqN {
		defer fmt.Println("d", x)
	}
	fmt.Println("end")
}

func main() {
	run(0)
	fmt.Println("after")
}`,
		"end\nd 3\nd 2\nd 1\nafter\n",
	);
});

test("nested range-over-func loops defer on the enclosing function", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seqN(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func nested() {
	for x := range seqN {
		for y := range seqN {
			defer fmt.Println("d", x, y)
		}
	}
	fmt.Println("end")
}

func main() {
	nested()
	fmt.Println("after")
}`,
		"end\n" +
			"d 3 3\nd 3 2\nd 3 1\nd 2 3\nd 2 2\nd 2 1\nd 1 3\nd 1 2\nd 1 1\nafter\n",
	);
});

test("a deferred recover in a range-over-func body catches a panic past the loop", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seqN(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func rec() {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println("rec", r)
		}
	}()
	for x := range seqN {
		defer fmt.Println("d", x)
	}
	panic("boom")
}

func main() {
	rec()
	fmt.Println("after")
}`,
		// Unwinding the panic runs the defers LIFO: the body defers first
		// (registered after the recover defer), then the recover defer catches.
		"d 3\nd 2\nd 1\nrec boom\nafter\n",
	);
});

test("a plain closure with a defer still defers on the closure", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	g := func() bool {
		defer fmt.Println("d")
		return true
	}
	fmt.Println(g())
}`,
		"d\ntrue\n",
	);
});

test("the owner's own defers interleave with the body defers in LIFO order", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seqN(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func f() {
	defer fmt.Println("outer")
	for x := range seqN {
		defer fmt.Println("d", x)
	}
	defer fmt.Println("after-loop")
	fmt.Println("end")
}

func main() {
	f()
	fmt.Println("after")
}`,
		"end\nafter-loop\nd 3\nd 2\nd 1\nouter\nafter\n",
	);
});

test("a panic inside the iterator unwinds through the owner's defers", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seqPanic(yield func(int) bool) {
	yield(1)
	panic("boom")
}

func rec() {
	defer func() {
		if r := recover(); r != nil {
			fmt.Println("rec", r)
		}
	}()
	for x := range seqPanic {
		defer fmt.Println("d", x)
	}
	fmt.Println("end")
}

func main() {
	rec()
	fmt.Println("after")
}`,
		"d 1\nrec boom\nafter\n",
	);
});

test("a defer in a plain closure inside a range-over-func body stays with the closure", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func seqN(yield func(int) bool) {
	yield(1)
	yield(2)
	yield(3)
}

func main() {
	g := func() {
		for x := range seqN {
			f := func() {
				defer fmt.Println("inner", x)
			}
			f()
		}
		fmt.Println("end")
	}
	g()
}`,
		"inner 1\ninner 2\ninner 3\nend\n",
	);
});

test("a defer in a range-over-func loop over a stdlib iterator defers on the owner", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"slices"
)

func main() {
	s := []int{1, 2, 3}
	for x := range slices.Values(s) {
		defer fmt.Println("d", x)
	}
	fmt.Println("end")
}`,
		"end\nd 3\nd 2\nd 1\n",
	);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
