// test/unit/types/switch-cases.test.js
// Switch case checks: an untyped-bool tag still checks its cases, and a
// switch on a non-nilable tag (tagless or not) rejects `case nil`.

import {
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	compile,
	compileWasm,
	section,
	test,
} from "../helpers.js";

section("Switch case checks");

function errorsOn(target, src) {
	if (target === "wasm") return compileWasm(src).errors ?? [];
	return compile(src, { target }).errors ?? [];
}

const NEGATIVE = [
	[
		"switch true { case 5: }",
		"package main\nfunc main() {\n\tswitch true {\n\tcase 5:\n\t}\n}",
		"cannot convert 5 (untyped int constant) to type bool",
	],
	[
		"switch { case nil: }",
		"package main\nfunc main() {\n\tswitch {\n\tcase nil:\n\t}\n}",
		"cannot convert nil to type bool",
	],
	[
		"switch true { case nil: }",
		"package main\nfunc main() {\n\tswitch true {\n\tcase nil:\n\t}\n}",
		"cannot convert nil to type bool",
	],
	[
		"switch n { case nil: } on int",
		"package main\nfunc main() {\n\tn := 1\n\tswitch n {\n\tcase nil:\n\t}\n}",
		"cannot convert nil to type int",
	],
	[
		"switch x { case nil: } on T any",
		"package main\nfunc f[T any](x T) {\n\tswitch x {\n\tcase nil:\n\t}\n}\nfunc main() { f(1) }",
		"cannot switch on x (variable of type T constrained by any) (T is not comparable)",
	],
	[
		"switch x { case nil: } on T comparable",
		"package main\nfunc f[T comparable](x T) {\n\tswitch x {\n\tcase nil:\n\t}\n}\nfunc main() { f(1) }",
		"cannot convert nil to type T",
	],
	[
		"switch on a struct with a slice field",
		"package main\ntype P struct{ S []int }\nfunc main() {\n\tvar p P\n\tswitch p {\n\t}\n}",
		"cannot switch on p (variable of struct type P) (P is not comparable)",
	],
	[
		"switch on an array of slices",
		"package main\nfunc main() {\n\tvar a [2][]int\n\tswitch a {\n\t}\n}",
		"is not comparable",
	],
	[
		"tagless case of a defined bool",
		"package main\ntype MB bool\nfunc main() {\n\tvar b MB\n\tswitch {\n\tcase b:\n\t}\n}",
		"invalid case b in switch on true (mismatched types MB and bool)",
	],
	[
		"tagless case of a type parameter",
		"package main\nfunc f[T any](x T) {\n\tswitch {\n\tcase x:\n\t}\n}\nfunc main() { f(1) }",
		"invalid case x in switch on true (mismatched types T and bool)",
	],
	[
		"tagless case of a non-empty interface",
		"package main\ntype S interface{ M() }\nfunc main() {\n\tvar s S\n\tswitch {\n\tcase s:\n\t}\n}",
		"invalid case s in switch on true (mismatched types S and bool)",
	],
];

for (const [name, src, want] of NEGATIVE) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} is rejected (${target})`, () => {
			assertErrorContains(errorsOn(target, src), want);
		});
	}
}

test("untyped-bool tag and tagless cases stay valid on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	x := 3
	switch true {
	case 1 > 0:
		fmt.Println("a")
	}
	switch false {
	case x > 5:
		fmt.Println("b")
	}
	switch {
	case x > 0:
		fmt.Println("c")
	}
}
`,
		"a\nb\nc\n",
	);
});

test("case nil on nilable tags stays valid on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	var e error
	switch e {
	case nil:
		fmt.Println("e nil")
	}
	var p *int
	switch p {
	case nil:
		fmt.Println("p nil")
	}
	var s []int
	switch s {
	case nil:
		fmt.Println("s nil")
	}
	var f func()
	switch f {
	case nil:
		fmt.Println("f nil")
	}
}
`,
		"e nil\np nil\ns nil\nf nil\n",
	);
});

test("case nil matches a nil map tag on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MM map[string]int

func main() {
	var m map[string]int
	switch m {
	case nil:
		fmt.Println("m nil")
	}
	m2 := map[string]int{}
	switch m2 {
	case nil:
		fmt.Println("m2 nil")
	default:
		fmt.Println("non-nil")
	}
	var mm MM
	switch mm {
	case nil:
		fmt.Println("mm nil")
	default:
		fmt.Println("mm non-nil")
	}
}
`,
		"m nil\nnon-nil\nmm nil\n",
	);
});

// A type parameter whose core type is a nilable non-comparable type (map,
// slice, func) may be switched on: its `nil` cases are valid and the other
// cases are still rejected as not comparable.
const TP_NILABLE_CORE = [
	[
		"map",
		"package main\nfunc f[M ~map[string]int](m M) {\n\tswitch m {\n\tcase nil:\n\t}\n}\nfunc main() { f(map[string]int{}) }",
	],
	[
		"slice",
		"package main\nfunc f[S ~[]int](s S) {\n\tswitch s {\n\tcase nil:\n\t}\n}\nfunc main() { f([]int{}) }",
	],
	[
		"func",
		"package main\nfunc f[F ~func()](fn F) {\n\tswitch fn {\n\tcase nil:\n\t}\n}\nfunc main() { f(func() {}) }",
	],
];

for (const [name, src] of TP_NILABLE_CORE) {
	test(`case nil on a type parameter with a ${name} core type is valid`, () => {
		for (const target of ["js", "both", "wasm"])
			assertEqual(errorsOn(target, src).length, 0);
	});
}

for (const [name, src, want] of [
	[
		"a typed non-nil case on a map core",
		"package main\nfunc f[M ~map[string]int](m M) {\n\tx := map[string]int{}\n\tswitch m {\n\tcase x:\n\t}\n}\nfunc main() { f(map[string]int{}) }",
		"invalid case x in switch on m",
	],
	[
		"a same-type case on a map core",
		"package main\nfunc f[M ~map[string]int](m M) {\n\tswitch m {\n\tcase m:\n\t}\n}\nfunc main() { f(map[string]int{}) }",
		"invalid case m in switch on m",
	],
	[
		"a typed non-nil case on a slice core",
		"package main\nfunc f[S ~[]int](s S) {\n\tx := []int{}\n\tswitch s {\n\tcase x:\n\t}\n}\nfunc main() { f([]int{}) }",
		"invalid case x in switch on s",
	],
	[
		"a same-type case on a slice core",
		"package main\nfunc f[S ~[]int](s S) {\n\tswitch s {\n\tcase s:\n\t}\n}\nfunc main() { f([]int{}) }",
		"invalid case s in switch on s",
	],
	[
		"a same-type case on a func core",
		"package main\nfunc f[F ~func()](fn F) {\n\tswitch fn {\n\tcase fn:\n\t}\n}\nfunc main() { f(func() {}) }",
		"invalid case fn in switch on fn",
	],
]) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} is still rejected (${target})`, () => {
			assertErrorContains(errorsOn(target, src), want);
		});
	}
}

test("case nil on a nilable-core type parameter runs on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func onMap[M ~map[string]int](m M) {
	switch m {
	case nil:
		fmt.Println("map nil")
	default:
		fmt.Println("map set")
	}
}

func onSlice[S ~[]int](s S) {
	switch s {
	case nil:
		fmt.Println("slice nil")
	default:
		fmt.Println("slice set")
	}
}

func onFunc[F ~func()](fn F) {
	switch fn {
	case nil:
		fmt.Println("func nil")
	default:
		fmt.Println("func set")
	}
}

func main() {
	onMap(map[string]int{})
	var m map[string]int
	onMap(m)
	onSlice([]int{})
	var s []int
	onSlice(s)
	onFunc(func() {})
	var fn func()
	onFunc(fn)
}
`,
		"map set\nmap nil\nslice set\nslice nil\nfunc set\nfunc nil\n",
	);
});

// A union of nilable terms (~map | ~[]) has no single core type, but every
// term in the type set admits `nil`, so `case nil` is valid — Go accepts the
// switch and the `== nil` form on the same constraint. A term that admits no
// nil (~int | ~[]) still rejects the tag.

const TP_NILABLE_UNION = [
	[
		"map or slice",
		"package main\nfunc f[T interface{ ~map[string]int | ~[]int }](m T) {\n\tswitch m {\n\tcase nil:\n\t}\n}\nfunc main() { f(map[string]int{}) }",
	],
	[
		"map or func",
		"package main\nfunc f[T interface{ ~map[string]int | ~func() }](m T) {\n\tswitch m {\n\tcase nil:\n\t}\n}\nfunc main() { f(map[string]int{}) }",
	],
];

for (const [name, src] of TP_NILABLE_UNION) {
	test(`case nil on a type parameter constrained by a ${name} union is valid`, () => {
		for (const target of ["js", "both", "wasm"])
			assertEqual(errorsOn(target, src).length, 0);
	});
}

test("a union with a nilless term still rejects the switch tag", () => {
	const src =
		"package main\nfunc f[T interface{ ~int | ~[]int }](m T) {\n\tswitch m {\n\tcase nil:\n\t}\n}\nfunc main() { f([]int{}) }";
	for (const target of ["js", "both", "wasm"])
		assertErrorContains(
			errorsOn(target, src),
			"cannot switch on m (variable of type T constrained by interface{~int | ~[]int}) (T is not comparable)",
		);
});

test("a typed non-nil case on a nilable union is the only error", () => {
	const src =
		"package main\nfunc f[T interface{ ~map[string]int | ~[]int }](m T) {\n\tx := map[string]int{}\n\tswitch m {\n\tcase x:\n\t}\n}\nfunc main() { f(map[string]int{}) }";
	for (const target of ["js", "both", "wasm"]) {
		const errors = errorsOn(target, src);
		assertEqual(errors.length, 1);
		assertErrorContains(errors, "invalid case x in switch on m");
	}
});

test("case nil on a nilable-union type parameter runs on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func onUnion[T interface{ ~map[string]int | ~[]int }](m T) {
	switch m {
	case nil:
		fmt.Println("nil")
	default:
		fmt.Println("set")
	}
}

func onUnionFn[T interface{ ~map[string]int | ~func() }](m T) {
	switch m {
	case nil:
		fmt.Println("nil2")
	default:
		fmt.Println("set2")
	}
}

func main() {
	var m map[string]int
	onUnion(m)
	onUnion(map[string]int{})
	var s []int
	onUnion(s)
	onUnion([]int{})
	var fm map[string]int
	onUnionFn(fm)
	onUnionFn(map[string]int{})
	var fn func()
	onUnionFn(fn)
	onUnionFn(func() {})
}
`,
		"nil\nset\nnil\nset\nnil2\nset2\nnil2\nset2\n",
	);
});

test("a union with any still rejects the switch tag", () => {
	const src =
		"package main\nfunc f[T interface{ any | ~[]int }](m T) {\n\tswitch m {\n\tcase nil:\n\t}\n}\nfunc main() { f([]int{}) }";
	for (const target of ["js", "both", "wasm"])
		assertErrorContains(
			errorsOn(target, src),
			"cannot switch on m (variable of type T constrained by interface{any | ~[]int}) (T is not comparable)",
		);
});

test("comparable union with nilable terms keeps value equality on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ A int }

func f[T interface{ *int | any }](a, b T) {
	switch a {
	case b:
		fmt.Println("eq")
	default:
		fmt.Println("ne")
	}
}

func main() {
	f[any](S{1}, S{1})
}
`,
		"eq\n",
	);
});

// R24: a type-switch binding is used when any clause uses it.
for (const [name, body] of [
	["one clause", "case int:\n\t\t_ = x\n\tcase string:"],
	["default clause", "case int:\n\tdefault:\n\t\t_ = x"],
	["a closure", "case int:\n\t\tfunc() { _ = x }()"],
	[
		"a nested block shadow",
		"case int:\n\t\t{\n\t\t\tx := 2\n\t\t\t_ = x\n\t\t}\n\tcase string:\n\t\t_ = x",
	],
]) {
	test(`R24 type switch binding used in ${name}`, () => {
		const src = `package main\nfunc main() {\n\tvar v any = 1\n\tswitch x := v.(type) {\n\t${body}\n\t}\n}`;
		for (const target of ["js", "both", "wasm"])
			assertEqual(errorsOn(target, src).length, 0);
	});
}

test("R24 unused type switch binding without clauses", () => {
	const src =
		"package main\nfunc main() {\n\tvar v any = 1\n\tswitch x := v.(type) {\n\t}\n}";
	for (const target of ["js", "both", "wasm"])
		assertErrorContains(errorsOn(target, src), "'x' declared and not used");
});

test("switch tags Go accepts stay valid on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type P struct{ X int }

func f[T comparable](x T, y T) {
	switch x {
	case y:
		fmt.Println("same")
	}
}

func main() {
	var s []int
	switch s {
	}
	var m map[string]int
	switch m {
	case nil:
		fmt.Println("nil map")
	}
	switch (P{1}) {
	case P{1}:
		fmt.Println("p")
	}
	f(1, 1)
	var v any = false
	switch {
	case v:
		fmt.Println("no")
	default:
		fmt.Println("default")
	}
}
`,
		"nil map\np\nsame\ndefault\n",
	);
});
