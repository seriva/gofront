// test/unit/wasm/closures.test.js
// Tests for Phase 4d: Closures, Function Values, and Trampolines in WASM.

import {
	assert,
	assertEqual,
	assertErrorContains,
	assertOutput,
	assertProgramOutput,
	compile,
	compileHybrid,
	compileWasm,
	runJs,
	runWasm,
	section,
	test,
} from "../helpers.js";

section("WASM Closures — Basic Function Literals");

test("Anonymous function literal without captures", () => {
	const src = `
package main

func Main() int {
	f := func(x int, y int) int {
		return x + y
	}
	return f(20, 22)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 42n);
	assertEqual(res.jsRes, 42);
});

test("Immediately invoked function literal", () => {
	const src = `
package main

func Main() int {
	return func(a int) int {
		return a * 3
	}(14)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 42n);
	assertEqual(res.jsRes, 42);
});

section("WASM Closures — Read-Only Captures");

test("Closure capturing read-only variables", () => {
	const src = `
package main

func Main() int {
	multiplier := 10
	offset := 5
	f := func(x int) int {
		return x*multiplier + offset
	}
	return f(3)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 35n);
	assertEqual(res.jsRes, 35);
});

test("Closure capturing multiple types (int, string, bool)", () => {
	const src = `
package main

func Main() string {
	prefix := "Result: "
	count := 42
	flag := true

	f := func() string {
		if flag && count > 0 {
			return prefix + "active"
		}
		return prefix + "inactive"
	}
	return f()
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, "Result: active");
	assertEqual(res.jsRes, "Result: active");
});

section("WASM Closures — Mutated Captures & Shared State");

test("Closure mutating captured variable (Counter)", () => {
	const src = `
package main

func Main() int {
	count := 0
	inc := func() int {
		count++
		return count
	}

	a := inc()
	b := inc()
	c := inc()
	return a*100 + b*10 + c
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 123n);
	assertEqual(res.jsRes, 123);
});

test("Outer function mutates variable after closure creation", () => {
	const src = `
package main

func Main() int {
	x := 10
	read := func() int {
		return x
	}
	x = 50
	return read()
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 50n);
	assertEqual(res.jsRes, 50);
});

test("Multiple closures sharing the same mutated variable", () => {
	const src = `
package main

func Main() int {
	val := 100
	add := func(delta int) {
		val += delta
	}
	sub := func(delta int) {
		val -= delta
	}
	get := func() int {
		return val
	}

	add(50)
	sub(20)
	add(10)
	return get()
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 140n);
	assertEqual(res.jsRes, 140);
});

section("WASM Closures — Higher-Order Functions");

test("Function returning a closure (Adder generator)", () => {
	const src = `
package main

func MakeAdder(base int) func(int) int {
	return func(x int) int {
		return base + x
	}
}

func Main() int {
	add10 := MakeAdder(10)
	add25 := MakeAdder(25)

	return add10(5) + add25(5)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 45n);
	assertEqual(res.jsRes, 45);
});

test("Independent closure instances maintain distinct heap state", () => {
	const src = `
package main

func MakeCounter(start int) func() int {
	c := start
	return func() int {
		c++
		return c
	}
}

func Main() int {
	c1 := MakeCounter(10)
	c2 := MakeCounter(100)

	v1 := c1() // 11
	v2 := c1() // 12
	v3 := c2() // 101
	v4 := c1() // 13

	return v1 + v2 + v3 + v4
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 137n);
	assertEqual(res.jsRes, 137);
});

test("Passing closures as arguments (Callbacks)", () => {
	const src = `
package main

func Apply(val int, f func(int) int) int {
	return f(val)
}

func Main() int {
	double := func(x int) int {
		return x * 2
	}
	triple := func(x int) int {
		return x * 3
	}
	return Apply(5, double) + Apply(5, triple)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 25n);
	assertEqual(res.jsRes, 25);
});

test("Higher-order filter function on slices", () => {
	const src = `
package main

func Filter(s []int, pred func(int) bool) []int {
	res := make([]int, 0)
	for _, v := range s {
		if pred(v) {
			res = append(res, v)
		}
	}
	return res
}

func Main() int {
	nums := []int{1, 2, 3, 4, 5, 6, 7, 8, 9, 10}
	evens := Filter(nums, func(x int) bool {
		return x%2 == 0
	})

	sum := 0
	for _, v := range evens {
		sum += v
	}
	return sum
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 30n);
	assertEqual(res.jsRes, 30);
});

section("WASM Closures — Named Functions as Values");

test("Top-level named function passed as function value", () => {
	const src = `
package main

func Add(a, b int) int {
	return a + b
}

func Multiply(a, b int) int {
	return a * b
}

func Compute(a, b int, op func(int, int) int) int {
	return op(a, b)
}

func Main() int {
	res1 := Compute(6, 7, Add)
	res2 := Compute(6, 7, Multiply)
	return res1 + res2
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 55n);
	assertEqual(res.jsRes, 55);
});

test("Top-level named function assigned to local variable", () => {
	const src = `
package main

func Cube(x int) int {
	return x * x * x
}

func Main() int {
	f := Cube
	return f(4)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 64n);
	assertEqual(res.jsRes, 64);
});

test("main used as a function value compiles on wasm and js", () => {
	const src = `package main

func main() {
	g := main
	_ = g
}`;
	const w = compileWasm(src);
	assertEqual(w.errors.length, 0);
	const j = compile(src);
	assertEqual(j.errors.length, 0);
});

test("an underscore-named top-level function used as a value prints 7 on wasm and js", async () => {
	await assertOutput(
		`package main

func _h() int {
	return 7
}

func main() {
	f := _h
	println(f())
}
`,
		"7\n",
		{ targets: ["js", "wasm"] },
	);
});

section("WASM closures — user-declared intrinsic held as a value");

test("an //gofront:intrinsic declaration used as a value compiles on wasm and js", async () => {
	// An intrinsic declaration is a native body, not a compiler-internal
	// function: the trampoline filter excludes internal markers, so a user
	// package that holds one as a value keeps working.
	await assertOutput(
		`package main

//gofront:intrinsic rand_source
func myRand() float64

func main() {
	f := myRand
	v := f()
	println(v >= 0 && v < 1)
}
`,
		"true\n",
		{ targets: ["js", "wasm"] },
	);
});

section("WASM Closures — Multi-Value Returns");

test("Closure returning multiple values", () => {
	const src = `
package main

func Main() int {
	divMod := func(n, d int) (int, int) {
		return n / d, n % d
	}

	q, r := divMod(17, 5)
	return q*10 + r
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 32n);
	assertEqual(res.jsRes, 32);
});

section("WASM Closures — Any Interface & Type Assertions");

test("Closure boxed into any and type asserted back", () => {
	const src = `
package main

func Main() int {
	var a any = func(x int) int {
		return x * 11
	}

	f, ok := a.(func(int) int)
	if !ok {
		return -1
	}
	return f(4)
}
`;
	const hybrid = compileHybrid(src);
	const res = hybrid.run("Main");
	assertEqual(res.wasmRes, 44n);
	assertEqual(res.jsRes, 44);
});

section("WASM Closures — Closures Inside Methods");

test("Closure in a method captures receiver and mutated local", () => {
	const src = `
package main

type Counter struct{ n int32 }

func (c *Counter) Run() int32 {
	step := int32(2)
	add := func() { c.n += step; step++ }
	add()
	add()
	return c.n + step
}

func Main() int32 {
	c := &Counter{}
	return c.Run()
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.wasmRes, 9);
	assertEqual(res.jsRes, 9);
});

section("WASM Closures — Nil Closure Trapping");

test("Calling nil function pointer traps with runtime panic", () => {
	const src = `
package main

func Main() int {
	var f func() int
	return f()
}
`;
	let threwWasm = false;
	try {
		const { wasm, stringTable } = compileWasm(src);
		const { exports } = runWasm(wasm, { stringTable });
		exports.Main();
	} catch (err) {
		threwWasm = true;
		assertEqual(
			err.message.includes("nil pointer dereference") ||
				err.message.includes("null"),
			true,
		);
	}
	assertEqual(threwWasm, true);
});

section("WASM Closures — Per-iteration loop variables (Go 1.22)");

test("closures in a three-clause for capture a distinct i per iteration", () => {
	const src = `
package main

func Main() int {
	var fs []func() int
	for i := 0; i < 3; i++ {
		fs = append(fs, func() int { return i })
	}
	return fs[0]()*100 + fs[1]()*10 + fs[2]()
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 12);
});

test("a closure writing i affects its own iteration and the post statement sees it", () => {
	const src = `
package main

func Main() int {
	s := 0
	for i := 0; i < 10; i++ {
		inc := func() { i += 2 }
		inc()
		s = s*10 + i
	}
	return s
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 2591);
});

test("a later write through one iteration's closure leaves the others alone", () => {
	const src = `
package main

func Main() int {
	var gets []func() int
	var sets []func()
	for i := 0; i < 3; i++ {
		gets = append(gets, func() int { return i })
		sets = append(sets, func() { i = 100 })
	}
	sets[0]()
	return gets[0]()*100 + gets[1]()*10 + gets[2]()
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 10012);
});

test("continue still gets a fresh per-iteration variable", () => {
	const src = `
package main

func Main() int {
	var fs []func() int
	for i := 0; i < 4; i++ {
		if i%2 == 1 {
			continue
		}
		fs = append(fs, func() int { return i })
	}
	return fs[0]()*10 + fs[1]()
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 2);
});

test("an uncaptured loop variable stays a plain local (no struct.new in the loop)", () => {
	const src = `
package main

func Main() int {
	s := 0
	for i := 0; i < 10; i++ {
		s += i
	}
	return s
}
`;
	const res = compileHybrid(src, { emitWat: true });
	assertEqual(res.run("Main").jsRes, 45);
	const start = res.wat.indexOf('(export "Main")');
	const main = res.wat.slice(start, res.wat.indexOf("\n  (func", start));
	assert(
		!main.includes("struct.new"),
		`unexpected struct.new in Main:\n${main}`,
	);
});

test("a hot uncaptured loop does not allocate when another loop captures the same name", () => {
	const src = `
package main

func Main() int {
	s := 0
	for i := 0; i < 1000; i++ {
		s += i * 2
	}
	f := func() int { return 0 }
	for i := 0; i < 2; i++ {
		f = func() int { return i }
	}
	return s + f()
}
`;
	const res = compileHybrid(src, { emitWat: true });
	assertEqual(res.run("Main").jsRes, 999001);
	const start = res.wat.indexOf('(export "Main")');
	const main = res.wat.slice(start, res.wat.indexOf("\n  (func", start));
	const at = main.indexOf("loop");
	const firstLoop = main.slice(at, main.indexOf("br 0", at));
	assert(
		!firstLoop.includes("struct.new"),
		`first loop allocates:\n${firstLoop}`,
	);
});

test("captured struct and array loop variables get a per-iteration copy", () => {
	const src = `
package main

type Pt struct{ X int }

func Main() int {
	var fs []func() int
	for p := (Pt{0}); p.X < 3; p.X++ {
		fs = append(fs, func() int { return p.X })
	}
	var gs []func() int
	for a := [1]int{0}; a[0] < 3; a[0]++ {
		gs = append(gs, func() int { return a[0] })
	}
	return (fs[0]()*100+fs[1]()*10+fs[2]())*1000 + gs[0]()*100 + gs[1]()*10 + gs[2]()
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 12012);
});

section("Per-iteration loop variables — address-of (Go 1.22)");

test("&i in a three-clause for points at a distinct i per iteration", () => {
	const src = `
package main

func Main() int {
	var ps []*int
	for i := 0; i < 3; i++ {
		ps = append(ps, &i)
	}
	return *ps[0]*100 + *ps[1]*10 + *ps[2]
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 12);
});

test("a write through &i is seen by the post statement", () => {
	const src = `
package main

func Main() int {
	s := 0
	for i := 0; i < 10; i++ {
		p := &i
		*p += 2
		s = s*10 + i
	}
	return s
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 2591);
});

test("&p of a struct loop variable points at a distinct struct per iteration", () => {
	const src = `
package main

type P struct{ X int }

func Main() int {
	var ps []*P
	for p := (P{0}); p.X < 3; p.X++ {
		ps = append(ps, &p)
	}
	return ps[0].X*100 + ps[1].X*10 + ps[2].X
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 12);
});

test("&p.X of a struct loop variable is rejected in wasm", () => {
	const src = `
package main

type P struct{ X int }

func Main() int {
	var ps []*int
	for p := (P{0}); p.X < 3; p.X++ {
		ps = append(ps, &p.X)
	}
	return *ps[0]*100 + *ps[1]*10 + *ps[2]
}
`;
	const { errors } = compileWasm(src);
	assertErrorContains(
		errors,
		"cannot take the address of a field, element or package-level variable of type",
	);
});

test("pointer-receiver method call on a loop var sees a distinct var per iteration", () => {
	const src = `
package main

type P struct{ X int }

func (p *P) Self() *P { return p }

func Main() int {
	var ps []*P
	for p := (P{}); p.X < 3; p.X++ {
		ps = append(ps, p.Self())
	}
	return ps[0].X*100 + ps[1].X*10 + ps[2].X
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 12);
});

// JS only: method values do not compile in WASM yet.
test("pointer-receiver method value on a loop var binds that iteration's var (js)", () => {
	const { js, errors } = compile(`
package main

type P struct{ X int }

func (p *P) Get() int { return p.X }

func main() {
	var fs []func() int
	for p := (P{}); p.X < 3; p.X++ {
		fs = append(fs, p.Get)
	}
	println(fs[0]()*100 + fs[1]()*10 + fs[2]())
}
`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "12");
});

test("slicing an array loop var aliases that iteration's array", () => {
	const src = `
package main

func Main() int {
	var ss [][]int
	for a := [2]int{}; a[0] < 3; a[0]++ {
		ss = append(ss, a[:])
	}
	return ss[0][0]*100 + ss[1][0]*10 + ss[2][0]
}
`;
	const res = compileHybrid(src).run("Main");
	assertEqual(res.jsRes, 12);
	assertEqual(res.wasmRes, 12n);
});

test("value-receiver method call keeps the loop var a plain local", () => {
	const src = `
package main

type P struct{ X int }

func (p P) Val() int { return p.X }

func Main() int {
	s := 0
	for p := (P{}); p.X < 3; p.X++ {
		s = s*10 + p.Val()
	}
	return s
}
`;
	const hybrid = compileHybrid(src);
	assertEqual(hybrid.run("Main").jsRes, 12);
	assert(
		hybrid.js.includes("for (let p = new P(); p.X < 3; p.X++)"),
		"no per-iteration copy",
	);
});

section("WASM scoping and method values (Task 0.19c)");

function parity(name, body, expected, prelude = "") {
	test(name, () => {
		const src = `
package main
${prelude}
func Main() int {
${body}
}
`;
		const res = compileHybrid(src).run("Main");
		assertEqual(res.jsRes, expected);
		assertEqual(res.wasmRes, BigInt(expected));
	});
}

parity(
	"inner x := 5 does not write the outer x",
	`	x := 1
	if true {
		x := 5
		x++
	}
	return x`,
	1,
);

parity(
	"inner redeclaration with a different type",
	`	x := 2
	{
		x := "abc"
		_ = x
	}
	for i := 0; i < 2; i++ {
		x := 10
		x += i
	}
	return x`,
	2,
);

test("inner x := x reads the outer x (wasm)", () => {
	const { wasm, errors } = compileWasm(`
package main

func Main() int {
	x := 3
	y := 0
	{
		x := x * 2
		y = x
	}
	return x*100 + y
}
`);
	assertEqual(errors.length, 0);
	assertEqual(runWasm(wasm).exports.Main(), 306n);
});

parity(
	"closure capturing and mutating a range value variable",
	`	s := 0
	for _, v := range []int{1, 2, 3} {
		f := func() { v *= 10 }
		f()
		s += v
	}
	return s`,
	60,
);

parity(
	"closure capturing and mutating a range key variable",
	`	s := 0
	for i := range 3 {
		inc := func() { i += 100 }
		inc()
		s += i
	}
	return s`,
	303,
);

parity(
	"method value on a pointer receiver",
	`	c := &C{1}
	f := c.Inc
	f()
	f()
	g := c.Get
	return g()`,
	3,
	"type C struct{ N int }\n\nfunc (c *C) Inc() { c.N++ }\n\nfunc (c *C) Get() int { return c.N }",
);

parity(
	"method value on an addressable value with a pointer receiver",
	`	var c C
	f := c.Inc
	f()
	return c.N`,
	1,
	"type C struct{ N int }\n\nfunc (c *C) Inc() { c.N++ }",
);

parity(
	"method value on a value receiver copies the receiver",
	`	c := C{4}
	g := c.Get
	c.N = 9
	return g()`,
	4,
	"type C struct{ N int }\n\nfunc (c C) Get() int { return c.N }",
);

parity(
	"promoted pointer-receiver method on a loop variable",
	`	var os []Outer
	for k := 1; k <= 2; k++ {
		var o Outer
		o.N = k
		os = append(os, o)
	}
	s := 0
	for _, o := range os {
		o.Bump()
		s = s*10 + o.N
	}
	return s*100 + os[0].N*10 + os[1].N`,
	2312,
	"type Inner struct{ N int }\n\nfunc (in *Inner) Bump() { in.N++ }\n\ntype Outer struct{ Inner }",
);

parity(
	"promoted pointer-receiver method value on a three-clause loop variable",
	`	s := 0
	var fs []func()
	for o := (Outer{}); o.N < 2; o.N++ {
		fs = append(fs, o.Bump)
		s += o.N
	}
	for _, f := range fs {
		f()
	}
	return s`,
	1,
	"type Inner struct{ N int }\n\nfunc (in *Inner) Bump() { in.N++ }\n\ntype Outer struct{ Inner }",
);

parity(
	"++ and += on a promoted field",
	`	var o Outer
	o.N++
	o.N += 2
	return o.N`,
	3,
	"type Inner struct{ N int }\n\ntype Outer struct{ Inner }",
);

section("WASM method values (review fixes)");

parity(
	"two method values with different receiver types",
	`	a := A{1}
	b := &B{"hey"}
	f := a.Get
	g := b.Len
	return f()*10 + g()`,
	13,
	"type A struct{ n int }\n\nfunc (a A) Get() int { return a.n }\n\ntype B struct{ s string }\n\nfunc (b *B) Len() int { return len(b.s) }",
);

parity(
	"method values on a named array and a named int",
	`	v := V{1, 2, 3}
	n := N(4)
	f := v.Sum
	g := n.Twice
	return f()*100 + g()`,
	608,
	"type V [3]int\n\nfunc (v V) Sum() int {\n\ts := 0\n\tfor _, x := range v {\n\t\ts += x\n\t}\n\treturn s\n}\n\ntype N int\n\nfunc (n N) Twice() int { return int(n) * 2 }",
);

parity(
	"value-receiver method value copies even when &c was taken by another method value",
	`	c := C{1}
	inc := c.Inc
	get := c.Get
	inc()
	return get()`,
	1,
	"type C struct{ n int }\n\nfunc (c *C) Inc() { c.n++ }\n\nfunc (c C) Get() int { return c.n }",
);

parity(
	"method value through a pointer to a value-receiver method copies *p",
	`	p := &C{10}
	pg := p.Get
	p.n = 50
	return pg()`,
	10,
	"type C struct{ n int }\n\nfunc (c C) Get() int { return c.n }",
);

parity(
	"method value on a named-array value receiver copies the array",
	`	v := V{1, 2, 3}
	f := v.Sum
	v[0] = 100
	return f()`,
	6,
	"type V [3]int\n\nfunc (v V) Sum() int {\n\ts := 0\n\tfor _, x := range v {\n\t\ts += x\n\t}\n\treturn s\n}",
);

parity(
	"pointer-receiver method value on a named int writes through to x",
	`	x := N(1)
	g := x.Inc
	g()
	g()
	return int(x)`,
	3,
	"type N int\n\nfunc (n *N) Inc() { *n++ }",
);

parity(
	"pointer-receiver method value on a named float64 writes through to x",
	`	x := F(1)
	g := x.Inc
	g()
	g()
	return int(x)`,
	4,
	"type F float64\n\nfunc (f *F) Inc() { *f += 1.5 }",
);

parity(
	"direct pointer-receiver call on a named int local",
	`	x := N(1)
	x.Inc()
	x.Inc()
	return int(x)`,
	3,
	"type N int\n\nfunc (n *N) Inc() { *n++ }",
);

parity(
	"direct pointer-receiver call on a named float64 local",
	`	x := F(1)
	x.Inc()
	x.Inc()
	return int(x)`,
	4,
	"type F float64\n\nfunc (f *F) Inc() { *f += 1.5 }",
);

section("WASM Closures — Shadowing and Captured Locals");

test("closure local shadowing a captured name reads the outer value first", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func f(x int) int { return x + 1 }

func main() {
	m := 7
	func() {
		m := f(m)
		m++
		fmt.Print(m, " ")
	}()
	fmt.Println(m)
}
`,
		"9 7\n",
	);
});

test("package var initializer closure captures a local of the same name", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

var cl = func() func() int {
	cl := 9
	return func() int { return cl }
}()

func main() { fmt.Println(cl()) }
`,
		"9\n",
	);
});

test("closure captures a multi-value define target", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func add(a, b int) (int, error) { return a + b, nil }

func main() {
	k, e := add(1, 1)
	g := func() int { return k }
	if e != nil {
		return
	}
	fmt.Println(g(), 0)
}
`,
		"2 0\n",
	);
});

test("type switch binding shadows an outer variable", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type MyInt int

func main() {
	var x MyInt = 3
	var v any = 3
	switch x := v.(type) {
	case int:
		fmt.Println(x + 1)
	}
	switch x := any(x).(type) {
	case MyInt:
		fmt.Println(x + 1)
	}
	fmt.Println(x)
}
`,
		"4\n4\n3\n",
	);
});

test("type switch binding shadows a captured and address-taken variable", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type MyInt int

func main() {
	var x MyInt = 3
	inc := func() { x++ }
	inc()
	p := &x
	*p += 1
	var v any = 3
	switch x := v.(type) {
	case int:
		fmt.Println(x + 1)
	}
	fmt.Println(x)
}
`,
		"4\n5\n",
	);
});

test("type switch binding reassigned and captured", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	var v any = 1
	switch x := v.(type) {
	case int:
		x += 2
		g := func() int { return x }
		fmt.Println(g())
	}
}
`,
		"3\n",
	);
});

test("type switch binding whose address is taken", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	x := 3
	p := &x
	*p = 5
	var v any = 3
	switch x := v.(type) {
	case int:
		x++
		g := &x
		*g += 1
		fmt.Println(x + 1)
	}
	fmt.Println(x)
}
`,
		"6\n5\n",
	);
});

section("WASM Closures — Type Names and Scope Chain (F80)");

test("type name in composite literal inside closure not captured when shadowed by local Q (F80)", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Q struct{ X int }

func main() {
	Q := func() int { return Q{2}.X }()
	fmt.Println(Q)
}
`,
		"2\n",
	);
});

test("type name in closure controls: var Q, later local Q, and local type", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

type Q struct{ X int }

var pkgQ = func() int { return Q{5}.X }()

func main() {
	f := func() int {
		var v Q
		s := []Q{{1}}
		return v.X + s[0].X
	}
	Q := 5
	g := func() int {
		type L struct{ Y int }
		return L{3}.Y
	}
	fmt.Println(pkgQ, f(), Q, g())
}
`,
		"5 1 5 3\n",
	);
});

test("shadowed make and new locals in outer scope captured by closure", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	x := 10
	make := func(v int) int { return v + 1 }
	new := func(v int) int { return v + 2 }
	f := func() int { return make(x) + new(x) }
	fmt.Println(f())
}
`,
		"23\n",
	);
});

test("package-level func make and new called from closure with captured arg", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func make(v int) int { return v + 1 }
func new(v int) int { return v + 2 }

func main() {
	x := 10
	f := func() int { return make(x) + new(x) }
	fmt.Println(f())
}
`,
		"23\n",
	);
});

test("shadowed make in outer param, nested closure, mutated local, and pkg var", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

var pkgMake = func(v int) int { return v + 5 }

func applyMake(make func(int) int, x int) int {
	return func() int { return make(x) }()
}

func main() {
	x := 10
	make := func(v int) int { return v + 1 }
	nested := func() func() int {
		return func() int { return make(x) }
	}
	make = func(v int) int { return v + 100 }
	p := applyMake(pkgMake, x)
	fmt.Println(nested()(), p)
}
`,
		"110 15\n",
	);
});

test("builtin make and new inside closure with local type shadowing outer var", async () => {
	await assertProgramOutput(
		`package main

import "fmt"

func main() {
	T := 99
	S := 77
	n := 3
	f := func() int {
		type T struct{ X int }
		type S []int
		p := new(T)
		p.X = 40
		s := make(S, n)
		s[0] = 2
		return p.X + s[0] + len(s)
	}
	fmt.Println(T, S, f())
}
`,
		"99 77 45\n",
	);
});

section("WASM method-expression desugar state is per call");

test("method-value desugar keeps no state between compiles", () => {
	const src = `package main

import "fmt"

type A struct{ n int }

func (a A) Get() int { return a.n }

type B struct{ s string }

func (b *B) Len() int { return len(b.s) }

func main() {
	f := A{1}.Get
	g := (&B{"hey"}).Len
	fmt.Println(f(), g())
}
`;
	const first = compileWasm(src);
	const second = compileWasm(src);
	assertEqual(first.errors.length, 0);
	assertEqual(second.errors.length, 0);
	assertEqual(first.wat ?? "", second.wat ?? "");
	assertEqual(
		Buffer.from(first.wasm).toString("base64"),
		Buffer.from(second.wasm).toString("base64"),
	);
});
