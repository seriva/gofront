// test/unit/types/array-length.test.js
// Constant array lengths must be non-negative, and a package used only in a
// constant array length counts as used on every compile of a cached file.

import { join } from "node:path";
import { compileFiles, evictParseCache } from "../../../src/compiler.js";
import {
	assertAllTargetsOutput,
	assertErrorContains,
	assertProgramOutput,
	compile,
	compileWasm,
	section,
	test,
	withTempDir,
} from "../helpers.js";

section("Array length checks");

function errorsOn(target, src) {
	if (target === "wasm") return compileWasm(src).errors ?? [];
	return compile(src, { target }).errors ?? [];
}

const NEGATIVE = [
	[
		"literal [-1]int",
		"package main\nfunc main() {\n\tvar a [-1]int\n\t_ = a\n}",
	],
	[
		"named constant -1",
		"package main\nconst n = -1\nfunc main() {\n\tvar a [n]int\n\t_ = a\n}",
	],
	[
		"math.MinInt8",
		'package main\nimport "math"\nfunc main() {\n\tvar a [math.MinInt8]int\n\t_ = a\n}',
	],
];

for (const [name, src] of NEGATIVE) {
	for (const target of ["js", "both", "wasm"]) {
		test(`${name} is rejected (${target})`, () => {
			assertErrorContains(errorsOn(target, src), "invalid array length");
		});
	}
}

test("[math.MaxInt8]int and [0]int stay valid", async () => {
	await assertAllTargetsOutput(
		`package main

import (
	"fmt"
	"math"
)

func main() {
	var a [math.MaxInt8]int
	var b [0]int
	fmt.Println(len(a), len(b), math.MaxInt8)
}
`,
		"127 0 127\n",
	);
});

const ARRAY_LEN_ONLY_IMPORT = `package main

import (
	"fmt"
	"math"
)

func main() {
	var a [math.MaxInt8]int
	fmt.Println(len(a))
}
`;

test("a package used only in an array length stays used on recompiles", () => {
	withTempDir({ "main.go": ARRAY_LEN_ONLY_IMPORT }, (dir) => {
		const goPath = join(dir, "main.go");
		try {
			for (const target of ["js", "wasm", "both"])
				compileFiles([goPath], { forceTarget: target });
		} finally {
			evictParseCache(goPath);
		}
	});
});

test("a package used only in an array length runs on both targets", async () => {
	await assertProgramOutput(ARRAY_LEN_ONLY_IMPORT, "127\n");
});

test("a negative array length is reported on recompiles", () => {
	const src =
		'package main\nimport "math"\nfunc main() {\n\tvar a [math.MinInt8]int\n\t_ = a\n}\n';
	withTempDir({ "main.go": src }, (dir) => {
		const goPath = join(dir, "main.go");
		try {
			for (const target of ["js", "wasm"]) {
				let msg = "";
				try {
					compileFiles([goPath], { forceTarget: target });
				} catch (e) {
					msg = e.message;
				}
				assertErrorContains([{ message: msg }], "invalid array length");
			}
		} finally {
			evictParseCache(goPath);
		}
	});
});

test("typed integer constants fold as array lengths", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type MyInt int

const N = MyInt(3)

func main() {
	var b [MyInt(3)]int
	var c [N]int
	fmt.Println(len(b), len(c))
}
`,
		"3 3\n",
	);
});

test("an unsigned typed constant is still a valid array length", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const N uint8 = 3

func main() {
	var c [N]int
	d := [N]string{}
	fmt.Println(len(c), len(d))
}
`,
		"3 3\n",
	);
});

test("a typed complex128 constant folds in an array length", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c complex128 = 3 + 4i

func main() {
	var a [int(real(c))]int
	fmt.Println(len(a))
}
`,
		"3\n",
	);
});

test("typed complex64 constants fold through real and imag", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c complex64 = 3 + 4i
const r = real(c)

func main() {
	var a [int(imag(c))]int
	var b [int(r)]int
	fmt.Println(len(a), len(b))
}
`,
		"4 3\n",
	);
});

for (const [name, body, want] of [
	[
		"an array length",
		"var a [c]int\n\t_ = a",
		"invalid array length c (complex128 constant): must be integer",
	],
	[
		"a slice literal index",
		"_ = []int{c: 1}",
		"index c must be integer constant",
	],
	[
		"an array literal index",
		"_ = [4]int{c: 1}",
		"index c must be integer constant",
	],
	[
		"a make size",
		"_ = make([]int, c)",
		"invalid argument: size c (complex128 constant) must be integer",
	],
]) {
	test(`a typed complex constant is not an integer: ${name}`, () => {
		const { errors } = compile(
			`package main\n\nconst c complex128 = 3 + 0i\n\nfunc main() {\n\t${body}\n}\n`,
		);
		assertErrorContains(errors, want);
	});
}

test("a complex64 constant is not an array length", () => {
	const { errors } = compile(
		"package main\n\nconst c complex64 = 3 + 0i\n\nvar a [c]int\n\nfunc main() { _ = a }\n",
	);
	assertErrorContains(
		errors,
		"invalid array length c (complex64 constant): must be integer",
	);
});

for (const [name, decls, body, want] of [
	[
		"an array length",
		"",
		"var a [-c]int\n\t_ = a",
		"invalid array length -c (complex128 constant): must be integer",
	],
	[
		"a slice literal index",
		"",
		"_ = []int{-c: 1}",
		"index -c must be integer constant",
	],
	[
		"a make size",
		"",
		"_ = make([]int, -c)",
		"invalid argument: size -c (complex128 constant) must be integer",
	],
	[
		"real of a negated complex64",
		"const d complex64 = -3 + 0i\n",
		"var a [real(-d)]int\n\t_ = a",
		"invalid array length real(-d) (float32 constant): must be integer",
	],
]) {
	test(`a negated typed complex constant keeps its type: ${name}`, () => {
		const { errors } = compile(
			`package main\n\nconst c complex128 = -3 + 0i\n${decls}\nfunc main() {\n\t${body}\n}\n`,
		);
		assertErrorContains(errors, want);
	});
}

test("a negated typed complex constant keeps its value and type", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

const c complex64 = -3.1 + 2.7i
const d = -c

func main() {
	y := -c
	fmt.Println(-c, d, -(-c) == c, real(-c), imag(d))
	fmt.Printf("%T %T\\n", y, real(-c))
}
`,
		"(3.1-2.7i) (3.1-2.7i) true 3.1 -2.7\ncomplex64 float32\n",
	);
});

test("complex conversions fold in an array length", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

var a [int(real(complex128(3 + 4i)))]int
var b [int(imag(complex64(3 + 4i)))]int

func main() {
	fmt.Println(len(a), len(b))
}
`,
		"3 4\n",
	);
});

// A package func named like a conversion is no conversion in an array length.
for (const target of ["js", "both", "wasm"]) {
	test(`a package func named int in an array length is not constant (${target})`, () => {
		assertErrorContains(
			errorsOn(
				target,
				`package main

func int(x float64) float64 { return x }

type A [int(5)]float64

func main() {
	var a A
	_ = a
}
`,
			),
			"array length int(5) (value of type float64): must be constant",
		);
	});
}

test("an array length conversion not shadowed by a package func stays constant", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func helper(x float64) float64 { return x }

type A [int(5)]float64

func main() {
	var a A
	fmt.Println(len(a), helper(1))
}
`,
		"5 1\n",
	);
});

// A package-level var or const named like a conversion or builtin is no
// conversion or builtin in an array length, though types are resolved before
// the package's values are declared.
const VALUE_CALL_LENGTHS = [
	[
		"const int",
		"const int = 1\n\ntype A [int(5)]float64",
		"invalid operation: cannot call int (untyped int constant 1): untyped int is not a function",
	],
	[
		"var int of func type",
		"var int = func(x float64) float64 { return x }\n\ntype A [int(5)]float64",
		"invalid array length int(5) (value of type float64): must be constant",
	],
	[
		"var int of int type",
		"var int = 3\n\ntype A [int(5)]float64",
		"invalid operation: cannot call int (variable of type int): int is not a function",
	],
	[
		"const len",
		'const len = 1\n\ntype A [len("abc")]float64',
		"invalid operation: cannot call len (untyped int constant 1): untyped int is not a function",
	],
	[
		"typed const len",
		'const len int8 = 1\n\ntype A [len("abc")]float64',
		"invalid operation: cannot call len (constant 1 of type int8): int8 is not a function",
	],
	[
		"var len",
		'var len = func(s string) int { return 99 }\n\ntype A [len("abc")]float64',
		'invalid array length len("abc") (value of type int): must be constant',
	],
	[
		"generic func int",
		"func int[T any](x T) T { return x }\n\ntype A [int(5)]float64",
		"invalid array length int(5): must be constant",
	],
	[
		"var len inside a conversion",
		'var len = func(s string) int { return 99 }\n\ntype A [int(len("abc"))]float64',
		'invalid array length int(len("abc")): must be constant',
	],
];

for (const [name, decls, want] of VALUE_CALL_LENGTHS) {
	for (const target of ["js", "both", "wasm"]) {
		test(`a package ${name} in an array length is no conversion or builtin (${target})`, () => {
			const errors = errorsOn(
				target,
				`package main\n\n${decls}\n\nfunc main() {\n\tvar a A\n\t_ = a\n}\n`,
			);
			assertErrorContains(errors, want);
		});
	}
}

test("a local func named len in an array length is not constant", () => {
	assertErrorContains(
		errorsOn(
			"js",
			'package main\n\nfunc main() {\n\tlen := func(s string) int { return 99 }\n\tvar a [len("abc")]int\n\t_ = a\n}\n',
		),
		'invalid array length len("abc") (value of type int): must be constant',
	);
});

test("an array length conversion or len shadowed only in another scope stays constant", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func f() {
	len := 1
	_ = len
}

func g(int int) int { return int }

type A [int(5) + len("ab")]int

func main() {
	var a A
	f()
	type int = float64
	var b [len("abc")]int
	fmt.Println(len(a), len(b), g(1))
}
`,
		"7 3 1\n",
	);
});
