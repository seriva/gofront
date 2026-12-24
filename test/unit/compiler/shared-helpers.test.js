// GoFront test suite — each runtime helper is defined once per JS bundle, and
// the dead-declaration sweep drops a helper declaration nothing references.

import { join } from "node:path";
import vm from "node:vm";
import { CodeGen } from "../../../src/backend/js/index.js";
import * as runtime from "../../../src/backend/js/runtime.js";
import { tokenize } from "../../../src/backend/shared/js-tokens.js";
import { compileDir } from "../../../src/compiler.js";
import { Lexer } from "../../../src/lexer/lexer.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import {
	assert,
	assertEqual,
	runJs,
	section,
	test,
	withTempDir,
} from "../helpers.js";

section("JS output — runtime helpers are defined once per bundle");

// How often each runtime helper (`var __name = ...` at the top level) is
// defined in `js`.
function helperDefinitions(js) {
	const counts = new Map();
	for (const line of js.split("\n")) {
		const m = line.match(/^var (__\w+) = /);
		if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1);
	}
	return counts;
}

function assertEachOnce(js, what) {
	const counts = helperDefinitions(js);
	assert(counts.size > 0, `${what}: the bundle defines helpers`);
	for (const [name, n] of counts)
		assertEqual(n, 1, `${what}: ${name} is defined ${n} times`);
}

function build(files, options = {}) {
	return withTempDir(files, (dir) => compileDir(dir, options));
}

test("a fmt hello world defines every helper once", () => {
	const res = build({
		"main.go": `package main
import "fmt"
func main() { fmt.Println("hello") }
`,
	});
	assertEachOnce(res.js, "fmt hello");
	assertEqual(runJs(res.js), "hello");
});

const MULTI = {
	"main.go": `package main
import (
	"fmt"
	"./a"
	"./b"
)
func main() {
	s := []int{1}
	s = append(s, 2)
	fmt.Println(len(s), a.Sum([]int{1, 2, 3}), b.Join("x", "y"))
}
`,
	"a/a.go": `package a
func Sum(xs []int) int {
	t := 0
	xs = append(xs, 0)
	for _, x := range xs {
		t += x
	}
	return t
}
`,
	"b/b.go": `package b
import "strings"
func Join(a, b string) string {
	parts := []string{a}
	parts = append(parts, b)
	return strings.Join(parts, "-")
}
`,
};

test("a multi-package program defines every helper once", () => {
	const res = build(MULTI);
	assertEachOnce(res.js, "multi-package");
	assertEqual(runJs(res.js), "2 6 x-y");
});

test("a helper only a dependency or only the stdlib needs is still emitted", () => {
	const dep = build({
		"main.go": `package main
import "./a"
func main() { println(a.Grow()) }
`,
		"a/a.go": `package a
func Grow() int {
	s := []int{}
	s = append(s, 1, 2, 3)
	return len(s)
}
`,
	});
	// The dependency's local-slice append grows in place through `__apo` (the
	// ownership flag), so the dep-only helper is `__apo`, not `__append`; its
	// copy fallback `__apw` rides along in the append helper.
	assert(helperDefinitions(dep.js).has("__apo"), "apo helper present");
	assertEachOnce(dep.js, "dependency-only helper");
	assertEqual(runJs(dep.js), "3");

	const std = build({
		"main.go": `package main
import "strings"
func main() { println(strings.Join(strings.Split("a,b,c", ","), "+")) }
`,
	});
	assertEachOnce(std.js, "stdlib-only helper");
	assertEqual(runJs(std.js), "a+b+c");
});

test("a helper that nothing uses is not emitted", () => {
	const res = build({
		"main.go": `package main\nfunc main() { println(1) }\n`,
	});
	assertEqual(helperDefinitions(res.js).size, 0);
});

test("styles are injected by one helper definition", () => {
	const res = build({
		"main.go": `package main
func main() { println(1) }
`,
		"ui.templ": `package main

css boxStyle() {
	color: red;
}

templ Box() {
	<div class={ boxStyle() }>x</div>
}
`,
		"use.go": `package main
func init() { _ = Box }
`,
	});
	assert(res.css.includes("color: red"), "the css is collected");
	assertEqual((res.js.match(/^var __injectStyles = /gm) ?? []).length, 1);
});

test("the preact example builds with one set of helpers", () => {
	const dir = join(import.meta.dirname, "../../../example/preact/src");
	const res = compileDir(dir, { sourceMap: true });
	assertEachOnce(res.js, "example/preact");
});

test("source maps of every chunk still point at their lines", () => {
	const res = build(
		{
			"main.go": `package main
import (
	"fmt"
	"./a"
)
func main() {
	fmt.Println(a.Say())
	println("from main")
}
`,
			"a/a.go": `package a
func Say() string {
	println("from a")
	return "said"
}
`,
		},
		{ sourceMap: true },
	);
	const lines = res.js.split("\n");
	const sources = res.sourcesContent.map((c) => c.split("\n"));
	let checked = 0;
	for (const m of res.mappings) {
		const js = lines[m.genLine];
		if (!js?.includes("console.log(")) continue;
		const src = sources[m.srcFileIdx][m.srcLine] ?? "";
		if (!src.includes("println")) continue;
		checked++;
		assert(
			js.includes(src.includes("from a") ? '"from a"' : '"from main"'),
			`line ${m.genLine} (${js}) maps to ${src}`,
		);
	}
	assertEqual(checked, 2);
});

test("a warm rebuild of the bundle equals a cold build", async () => {
	const { PackageCache } = await import("../../../src/link/package-cache.js");
	withTempDir(MULTI, (dir) => {
		const cache = new PackageCache();
		compileDir(dir, { sourceMap: true, packageCache: cache });
		const warm = compileDir(dir, { sourceMap: true, packageCache: cache });
		const cold = compileDir(dir, {
			sourceMap: true,
			packageCache: new PackageCache(),
		});
		assertEqual(warm.js, cold.js);
		assertEqual(JSON.stringify(warm.mappings), JSON.stringify(cold.mappings));
	});
});

test("a direct code generator call still carries its own helpers", () => {
	const source = `package main
func main() {
	s := []int{}
	s = append(s, 1)
	println(len(s))
}
`;
	const ast = new Parser(
		new Lexer(source, "main.go").tokenize(),
		"main.go",
		source,
	).parse();
	const checker = new TypeChecker();
	checker.checkAll([ast]);
	const js = new CodeGen(checker, new Map(), new Set(), {}).generate(ast);
	assert(helperDefinitions(js).has("__append"), "helpers are prepended");
});

test("every embedded runtime helper string is syntactically valid JS", () => {
	const helpers = Object.entries(runtime).filter(([name]) =>
		name.startsWith("HELPER_"),
	);
	assert(helpers.length > 0, "runtime.js exports HELPER_* strings");
	const bad = [];
	for (const [name, src] of helpers) {
		try {
			new vm.Script(src, { filename: name });
		} catch (e) {
			bad.push(`${name}: ${e.message}`);
		}
	}
	assertEqual(bad.join("\n"), "");
});

section("JS output — runtime helper declarations are removable");

// The two exceptions to `var X = X || …`, named by the plan: `HELPER_BOUNDS`
// declares a bare `var` that an index evaluated twice is assigned to, and
// `HELPER_IFACE_BOX_HOST` seeds the host type table from `globalThis`.
const FORM_EXCEPTIONS = [
	"var __lv;",
	"var __gfHostT = globalThis.__gfHostT ??= new WeakMap();",
];

// The top-level statements of a helper source.  A comment does not belong to
// the statement it precedes, so comments are left out of the text; a statement
// ends at a top-level `;` (every helper statement ends with one).
function topStatements(src) {
	const tokens = tokenize(src);
	const out = [];
	let depth = 0;
	let text = "";
	for (const t of tokens) {
		if (t.type === "comment") continue;
		text += t.value;
		if (t.type === "op") {
			if (t.value === "{" || t.value === "(" || t.value === "[") depth++;
			else if (t.value === "}" || t.value === ")" || t.value === "]") depth--;
			else if (t.value === ";" && depth === 0) {
				out.push(text.trim());
				text = "";
			}
		}
	}
	if (text.trim()) out.push(text.trim());
	return out;
}

test("every HELPER_* statement is `var X = X || …` or a named exception", () => {
	let checked = 0;
	for (const [name, src] of Object.entries(runtime)) {
		if (!name.startsWith("HELPER_") || typeof src !== "string") continue;
		for (const stmt of topStatements(src)) {
			checked++;
			const form = /^var\s+(__[A-Za-z0-9_]+)\s*=\s*\1\s*\|\|/.test(stmt);
			assert(
				form || FORM_EXCEPTIONS.includes(stmt),
				`${name} has a statement outside the helper form: ${stmt.slice(0, 100)}`,
			);
		}
	}
	assert(checked > 200, `only ${checked} helper statements checked`);
});

// The member names a `HELPER_*` source declares (`var __X` declarations).
function memberNames(src) {
	return [...src.matchAll(/^var (__[A-Za-z0-9_]+)/gm)].map((m) => m[1]);
}

// The names of the top-level `var`/`let`/`const`/`function`/`class`
// declarations of a bundle.
const DECL_KW = new Set(["var", "let", "const", "function", "class"]);
const OPEN_BRACKET = new Set(["{", "(", "["]);
const CLOSE_BRACKET = new Set(["}", ")", "]"]);

function topDeclNames(js) {
	const tokens = tokenize(js).filter(
		(t) => t.type !== "ws" && t.type !== "comment",
	);
	const names = new Set();
	let depth = 0;
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.type === "op") {
			if (OPEN_BRACKET.has(t.value)) depth++;
			else if (CLOSE_BRACKET.has(t.value)) depth--;
			continue;
		}
		if (depth !== 0 || t.type !== "kw" || !DECL_KW.has(t.value)) continue;
		const name = tokens[i + 1];
		if (name && name.type === "ident") names.add(name.value);
	}
	return names;
}

test("a program that needs only __tz keeps no other HELPER_GENERICS member", () => {
	const res = build({
		"main.go": `package main

type Celsius[T any] float64

func main() {
	var c Celsius[int] = 3.5
	println(float64(c))
}
`,
	});
	assert(res.js !== null, "the generics program failed to compile");
	const present = topDeclNames(res.js);
	const kept = memberNames(runtime.HELPER_GENERICS).filter((n) =>
		present.has(n),
	);
	assertEqual(
		kept.join(","),
		"__tz",
		`the generics group kept: ${kept.join(", ")}`,
	);
});

test("a SIMD program keeps the helpers it calls", () => {
	const res = build({
		"main.go": `package main

import (
	"fmt"

	"gofront/simd"
)

func main() {
	a := simd.NewF32x4(1, 2, 3, 4)
	b := simd.Splat(2)
	c := a.Add(b)
	fmt.Println(c.Lane(0), c.Lane(3))
}
`,
	});
	assert(res.js !== null, "the SIMD program failed to compile");
	const present = topDeclNames(res.js);
	for (const n of ["__simd_f32x4", "__simd_splat", "__simd_add"]) {
		assert(
			present.has(n),
			`the SIMD program dropped the helper it calls: ${n}`,
		);
	}
	for (const n of ["__simd_div", "__simd_mask_bits", "__simd_load_slice"]) {
		assert(!present.has(n), `the SIMD program kept an uncalled helper: ${n}`);
	}
});
