// GoFront test suite — cached ASTs survive consecutive builds untouched

import { join, resolve } from "node:path";
import { CodeGen } from "../../../src/backend/js/index.js";
import { compileWasmModule } from "../../../src/backend/wasm/index.js";
import {
	clearParseCache,
	compileDir,
	compileFiles,
	freezePackageCache,
	freezeParseCache,
	PackageCache,
	resetPackageCache,
} from "../../../src/compiler.js";
import {
	LowerResult,
	lower,
	prepareLoweredPrograms,
} from "../../../src/lower/index.js";
import { cloneAst } from "../../../src/lower/walk.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { Info } from "../../../src/typechecker/info.js";
import * as typeTable from "../../../src/typechecker/types.js";
import {
	assert,
	assertEqual,
	Lexer,
	Parser,
	runJs,
	section,
	test,
	withTempDir,
} from "../helpers.js";

section("compiler.js — parse cache ASTs are never mutated");

// Runs `fn` with every AST the parse cache stores deep-frozen, so a write to a
// cached baseline throws instead of leaking into the next build.
function withFrozenParseCache(fn) {
	clearParseCache();
	freezeParseCache(true);
	try {
		return fn();
	} finally {
		freezeParseCache(false);
		clearParseCache();
	}
}

// Compiles `dir` twice on a frozen parse cache. Returns both results.
function compileTwice(dir, options = {}) {
	return withFrozenParseCache(() => [
		compileDir(dir, options),
		compileDir(dir, options),
	]);
}

test("function-local types compile twice on frozen cached ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
type Box struct{ n int }
func make1() int {
	type local struct{ a int }
	v := local{a: 1}
	return v.a
}
func make2() int {
	type local struct{ b string }
	v := local{b: "x"}
	return len(v.b)
}
func main() { println(make1(), make2(), Box{n: 1}.n) }
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assert(a.js.includes("make1"), "compiled");
			assertEqual(b.js, a.js);
			assert(/class local__L1\b/.test(a.js), "the first local type is __L1");
		},
	);
});

test("local type names are unique across packages and repeat across builds", () => {
	withTempDir(
		{
			"main.go": `package main
import "./u"
func f1() int { type local struct{ a int }; v := local{a: 1}; return v.a }
func f2() int { type local struct{ b int }; v := local{b: 1}; return v.b }
func main() { println(f1(), f2(), u.G()) }
`,
			"u/u.go": `package u
func g1() int { type local struct{ a int }; v := local{a: 1}; return v.a }
func g2() int { type local struct{ b int }; v := local{b: 1}; return v.b }
func G() int { return g1() + g2() }
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
			const classes = [...a.js.matchAll(/class (local__L\d+)\b/g)].map(
				(m) => m[1],
			);
			assertEqual(classes.length, 4);
			assertEqual(new Set(classes).size, 4);
		},
	);
});

test("a type named like a predeclared type gets a stable name", () => {
	withTempDir(
		{
			"main.go": `package main
type int32 struct{ n int }
func main() { println(int32{n: 1}.n) }
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
			assert(/\bint32__L1\b/.test(a.js), "renamed from 1");
		},
	);
});

test("colliding type names across packages compile twice on frozen ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
import "./util"
type Pt struct{ X int }
func main() { p := Pt{X: 1}; q := util.NewPt(); println(p.X, q.X) }
`,
			"util/util.go": `package util
type Pt struct{ X int }
func NewPt() Pt { return Pt{X: 2} }
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
			assert(a.js.includes("Pt$$"), "the colliding type is renamed");
		},
	);
});

test("folded array lengths and reserved identifiers on frozen ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
const N = 2 + 1
func main() {
	var arr [N]int
	class := 1
	arr[0] = class
	println(arr[0], len(arr))
}
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
			assert(!/\bclass\b\s*=/.test(a.js), "reserved identifier is renamed");
		},
	);
});

test("defer and forwarded multi-value calls on frozen ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
func f() (int, int) { return 1, 2 }
func g(a, b int) int { return a + b }
func run() int {
	defer func() { recover() }()
	return g(f())
}
func main() { println(run()) }
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
		},
	);
});

test("strict-mode slice indexing on frozen ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
func sum(xs []int) int {
	t := 0
	for i := 0; i < len(xs); i++ { t += xs[i] }
	return t
}
func main() { println(sum([]int{1, 2, 3})) }
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir, { strict: true });
			assertEqual(b.js, a.js);
		},
	);
});

test("go:embed directives compile twice on frozen ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
import _ "embed"
//go:embed note.txt
var note string
func main() { println(note) }
`,
			"note.txt": "hello embed",
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assert(a.js.includes("hello embed"), "embedded text");
			assertEqual(b.js, a.js);
		},
	);
});

test("templ components compile twice on frozen ASTs", () => {
	withTempDir(
		{
			"main.go": `package main
func main() { gom.Mount("#app", Row([]string{"a", "b"})) }
`,
			"row.templ": `package main

templ Row(items []string) {
	<ul class={ "list" }>
		for _, it := range items {
			<li class={ it }>{ it }</li>
		}
	</ul>
}
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assert(a.js.includes("Row"), "templ compiled");
			assertEqual(b.js, a.js);
		},
	);
});

test("a cached build equals a build from a cold cache", () => {
	withTempDir(
		{
			"main.go": `package main
import "./util"
type Pt struct{ X int }
const N = 2
func main() { var a [N]int; class := 1; a[0] = class; println(a[0], util.NewPt().X, Pt{}.X) }
`,
			"util/util.go": `package util
type Pt struct{ X int }
func NewPt() Pt { return Pt{X: 2} }
`,
		},
		(dir) => {
			clearParseCache();
			const cold = compileDir(dir);
			const warm = compileDir(dir);
			clearParseCache();
			assertEqual(warm.js, cold.js);
		},
	);
});

section("lower/walk.js — cloneAst");

test("cloneAst copies nodes, shares side references and keeps identity", () => {
	const shared = { kind: "int" };
	const leaf = { kind: "Ident", name: "x", _type: shared };
	const ast = { kind: "Block", stmts: [leaf, leaf], _type: shared };
	const copy = cloneAst(ast);
	assert(copy !== ast && copy.stmts !== ast.stmts, "fresh shells");
	assert(copy.stmts[0] !== leaf, "children are cloned");
	assert(copy.stmts[0] === copy.stmts[1], "shared children stay shared");
	assert(copy._type === shared && copy.stmts[0]._type === shared, "side refs");
	copy.stmts[0].name = "y";
	assertEqual(leaf.name, "x");
});

test("cloneAst can copy parse-time side structures too", () => {
	const directive = { patterns: ["a"], _embedFiles: undefined };
	const ast = { kind: "Spec", _embeds: [directive], _line: 3 };
	const copy = cloneAst(ast, { cloneSide: true });
	assert(copy._embeds[0] !== directive, "side structure is cloned");
	assertEqual(copy._line, 3);
	copy._embeds[0]._embedFiles = [];
	assertEqual(directive._embedFiles, undefined);
});

test("cloneAst copies class instances and shares opaque built-ins", () => {
	class Tok {
		constructor(v) {
			this.v = v;
		}
	}
	const err = new Error("x");
	const ast = { kind: "N", tokens: [new Tok(1)], err };
	const copy = cloneAst(ast);
	assert(copy.tokens[0] !== ast.tokens[0], "token is a fresh object");
	assert(copy.tokens[0] instanceof Tok, "prototype is kept");
	assert(copy.err === err, "errors are shared");
});

test("cloneAst keeps non-enumerable properties hidden", () => {
	const ast = { kind: "TemplFor" };
	Object.defineProperty(ast, "forStmt", {
		value: { kind: "ForStmt" },
		enumerable: false,
		writable: true,
		configurable: true,
	});
	const copy = cloneAst(ast);
	assertEqual(Object.keys(copy).join(), "kind");
	assertEqual(copy.forStmt.kind, "ForStmt");
	assert(copy.forStmt !== ast.forStmt, "hidden child is cloned");
});

section("lowering and the checker leave shared state alone");

// The `_iterStateName` of every range-over-func loop after lowering `source`.
function iterStateNames(source) {
	const ast = new Parser(
		new Lexer(source, "main.go").tokenize(),
		"main.go",
		source,
	).parse();
	const checker = new TypeChecker();
	checker.target = "wasm";
	checker.pkgName = "main";
	checker.check(ast);
	lower([ast], checker);
	const names = [];
	const walk = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(walk);
		if (n._iterStateName) names.push(n._iterStateName);
		for (const k of Object.keys(n)) if (k[0] !== "_") walk(n[k]);
	};
	walk(ast);
	return names;
}

test("range-over-func state variables are numbered from 1 per lowering", () => {
	const src = `package main
func seq(n int) func(yield func(int) bool) {
	return func(yield func(int) bool) { for i := 0; i < n; i++ { if !yield(i) { return } } }
}
func sum() int {
	t := 0
	for v := range seq(3) { t += v }
	for v := range seq(2) { t += v }
	return t
}
func main() { println(sum()) }
`;
	const first = iterStateNames(src);
	assertEqual(first.join(), "__iterState$1,__iterState$2");
	assertEqual(iterStateNames(src).join(), first.join());
});

function deepFreeze(node, seen = new Set()) {
	if (!node || typeof node !== "object" || seen.has(node)) return;
	seen.add(node);
	Object.freeze(node);
	for (const k of Object.getOwnPropertyNames(node)) deepFreeze(node[k], seen);
}

test("a frozen exported generic type is instantiated by two checkers", () => {
	withTempDir(
		{
			"a/a.go": `package a
type Box[T any] struct{ V T }
func New[T any](v T) Box[T] { return Box[T]{V: v} }
func (b Box[T]) Get() T { return b.V }
`,
		},
		(dir) => {
			const dep = compileDir(resolve(dir, "a"), { isDependency: true });
			const box = dep.exportedTypes.get("Box");
			deepFreeze(box._generic);
			const main = `package main
import "./a"
func main() {
	var b a.Box[int] = a.New(1)
	var s a.Box[string] = a.Box[string]{V: "x"}
	println(b.Get(), s.Get())
}
`;
			for (let round = 0; round < 2; round++) {
				const ast = new Parser(
					new Lexer(main, "main.go").tokenize(),
					"main.go",
					main,
				).parse();
				const checker = new TypeChecker();
				checker.target = "js";
				checker.pkgName = "main";
				checker.addPackageNamespace(
					"a",
					dep.exportedSymbols,
					dep.exportedTypes,
					dep.target,
					dep.exportedConsts,
					dep.exportedKinds,
					"main.go",
					dep.reachedTypes,
				);
				checker.trackImport("a", { _line: 2 }, "main.go", main);
				assertEqual(checker.check(ast).length, 0);
			}
			const keys = Object.keys(box._generic);
			for (const k of ["_instances", "_building", "_buildSizes"])
				assert(!keys.includes(k), `${k} stays off the descriptor`);
			assert(!("_cycleReported" in box._generic), "no cycle flag");
			assert(!("_syncDepth" in box._generic), "no sync depth");
		},
	);
});

test("an instantiation cycle is still reported once", () => {
	withTempDir(
		{
			"main.go": `package main
type T[X any] struct{ n *T[[]X] }
func main() { var t T[int]; _ = t }
`,
		},
		(dir) => {
			let message = "";
			try {
				compileDir(dir);
			} catch (e) {
				message = e.message;
			}
			assert(message.includes("instantiation cycle"), message);
			assertEqual(message.split("instantiation cycle").length - 1, 1);
		},
	);
});

section("stdlib units — frozen after their build");

// Everything the type table exports (`error`, `any`, the untyped kinds, …):
// objects every compile in the process shares, so a freeze must leave them.
function sharedTypeObjects() {
	const shared = new Set();
	const visit = (v) => {
		if (!v || typeof v !== "object" || shared.has(v)) return;
		shared.add(v);
		if (v instanceof Map) for (const e of v.values()) visit(e);
		else if (v instanceof Set) for (const e of v) visit(e);
		else for (const k of Object.keys(v)) visit(v[k]);
	};
	for (const v of Object.values(typeTable)) visit(v);
	return shared;
}

const SHARED_TYPE_OBJECTS = sharedTypeObjects();

// Freezes `value` and everything it holds, entries of maps and sets included.
// Class instances (a checker's `Scope`, built-in classes) are live checker
// state and stay as they are, like the shared type objects.
function deepFreezeAll(value, seen = new Set(SHARED_TYPE_OBJECTS)) {
	if (!value || typeof value !== "object" || seen.has(value)) return;
	seen.add(value);
	const proto = Object.getPrototypeOf(value);
	const plain =
		proto === Object.prototype ||
		proto === Array.prototype ||
		proto === Map.prototype ||
		proto === Set.prototype ||
		proto === null;
	if (!plain) return;
	Object.freeze(value);
	if (value instanceof Map)
		for (const [k, v] of value) {
			deepFreezeAll(k, seen);
			deepFreezeAll(v, seen);
		}
	else if (value instanceof Set) for (const v of value) deepFreezeAll(v, seen);
	for (const k of Object.getOwnPropertyNames(value))
		deepFreezeAll(Object.getOwnPropertyDescriptor(value, k).value, seen);
}

// Freezes what a stored Go-source stdlib unit hands to its importers.
function freezeStdlibUnits(stdlibCache) {
	for (const pkg of stdlibCache.values()) {
		if (!pkg || pkg instanceof Error) continue;
		deepFreezeAll(pkg.unit.programs);
		deepFreezeAll(pkg.exportedTypes);
		deepFreezeAll(pkg.namespace);
	}
}

const STD_FIRST = `
import (
	"fmt"
	"sort"
	"sync"
)
func main() {
	var mu sync.Mutex
	mu.Lock()
	mu.Unlock()
	xs := []int{3, 1, 2}
	sort.Ints(xs)
	fmt.Println(xs)
}
`;

const STD_SECOND = `
import (
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"sync"
)
type Doc struct{ N int }
func main() {
	var mu sync.RWMutex
	mu.RLock()
	mu.RUnlock()
	ss := []string{"b", "a"}
	sort.Strings(ss)
	slices.Sort(ss)
	b, _ := json.Marshal(Doc{N: 1})
	fmt.Println(ss, string(b))
}
`;

// Builds `source` as package main of `target`; the wasm bytes are returned as
// hex so two builds compare with assertEqual.
function buildStd(source, target, options) {
	return withTempDir(
		{ "main.go": `//gofront:target ${target}\npackage main\n${source}` },
		(dir) => {
			const res = compileDir(dir, options);
			return {
				js: res.js,
				wasm: res.wasm ? Buffer.from(res.wasm).toString("hex") : "",
			};
		},
	);
}

for (const target of ["js", "both"]) {
	test(`frozen stdlib units serve later builds (${target})`, () => {
		const stdlibCache = new Map();
		buildStd(STD_FIRST, target, { stdlibCache });
		freezeStdlibUnits(stdlibCache);
		const warm = buildStd(STD_SECOND, target, { stdlibCache });
		freezeStdlibUnits(stdlibCache);
		const again = buildStd(STD_SECOND, target, { stdlibCache });
		assertEqual(again.js, warm.js);
		assertEqual(again.wasm, warm.wasm);
		const cold = buildStd(STD_SECOND, target, { stdlibCache: new Map() });
		assertEqual(warm.js, cold.js);
		assertEqual(warm.wasm, cold.wasm);
		assert(warm.js.includes("RLock"), "the RWMutex code is emitted");
	});
}

test("wasm stdlib units are never mutated by a later link", () => {
	const stdlibCache = new Map();
	buildStd(STD_FIRST, "wasm", { stdlibCache });
	freezeStdlibUnits(stdlibCache);
	const warm = buildStd(STD_SECOND, "wasm", { stdlibCache });
	const cold = buildStd(STD_SECOND, "wasm", { stdlibCache: new Map() });
	assertEqual(warm.wasm, cold.wasm);
	assert(warm.wasm.length > 0, "a module was linked");
});

test("stdlib JS is memoized for an unchanged reached set", () => {
	const stdlibCache = new Map();
	const cacheStats = {};
	const first = buildStd(STD_FIRST, "js", { stdlibCache, cacheStats });
	assert((cacheStats.stdlibJsMisses ?? 0) > 0, "the first build emits");
	assertEqual(cacheStats.stdlibJsHits ?? 0, 0);
	const misses = cacheStats.stdlibJsMisses;
	const second = buildStd(STD_FIRST, "js", { stdlibCache, cacheStats });
	assertEqual(second.js, first.js);
	assertEqual(cacheStats.stdlibJsMisses, misses);
	assertEqual(cacheStats.stdlibJsHits, misses);
	buildStd(STD_SECOND, "js", { stdlibCache, cacheStats });
	assert(cacheStats.stdlibJsMisses > misses, "a larger reached set emits");
});

section("default package cache — stored units are never written again");

// Runs `fn` on an empty default cache whose stored units are deep-frozen, so
// a pass that writes to one throws instead of leaking into the next build.
function withFrozenDefaultCache(fn) {
	resetPackageCache();
	freezePackageCache(true);
	try {
		return fn();
	} finally {
		freezePackageCache(false);
		resetPackageCache();
	}
}

const SHARED_APP = {
	"main.go": `package main
import (
	"encoding/json"
	"fmt"
	"slices"
	"sort"
	"sync"
	"./shape"
)
type Doc struct{ N int }
func main() {
	var mu sync.RWMutex
	mu.RLock()
	mu.RUnlock()
	xs := []int{3, 1, 2}
	sort.Ints(xs)
	slices.Sort(xs)
	b, _ := json.Marshal(Doc{N: len(xs)})
	box := shape.Wrap(shape.Pt{X: 1, Y: 2})
	fmt.Println(xs, string(b), box.Get().X, shape.Sum(xs))
}
`,
	"shape/shape.go": `package shape
type Pt struct{ X, Y int }
type Box[T any] struct{ v T }
func Wrap[T any](v T) Box[T] { return Box[T]{v: v} }
func (b Box[T]) Get() T { return b.v }
func Sum(xs []int) int {
	type acc struct{ n int }
	a := acc{}
	for _, x := range xs { a.n += x }
	return a.n
}
`,
};

for (const target of ["js", "both", "wasm"]) {
	test(`frozen default-cache units serve later builds (${target})`, () => {
		withTempDir(
			{
				...SHARED_APP,
				"main.go": `//gofront:target ${target}\n${SHARED_APP["main.go"]}`,
				"shape/shape.go": `//gofront:target ${target === "js" ? "js" : "both"}\n${SHARED_APP["shape/shape.go"]}`,
			},
			(dir) => {
				const build = (options = {}) => {
					const res = compileDir(dir, options);
					return {
						js: res.js,
						wasm: res.wasm ? Buffer.from(res.wasm).toString("hex") : "",
					};
				};
				withFrozenDefaultCache(() => {
					const first = build();
					const again = build();
					assertEqual(again.js, first.js);
					assertEqual(again.wasm, first.wasm);
					const cold = build({ packageCache: new PackageCache() });
					assertEqual(cold.js, first.js);
					assertEqual(cold.wasm, first.wasm);
				});
			},
		);
	});
}

section("typechecker — write-only checker tags are not left on the AST");

test("shared indexing, generic type refs, comma-ok and multi-value assignments leave no dead tags", () => {
	const source = `//gofront:target wasm
package main

import "gofront/shared"

type Box[T any] struct{ v T }

var Buf = shared.NewInt32(4)

func pair() (int, string) { return 1, "a" }

func main() {
	Buf[1] = 2
	x := Buf[1]
	var b Box[int]
	m := map[string]int{"a": 1}
	v, ok := m["a"]
	var a any = 1
	n, ok2 := a.(int)
	i, s := pair()
	var j int
	var t string
	j, t = pair()
	println(x, b.v, v, ok, n, ok2, i, s, j, t)
}
`;
	const ast = new Parser(
		new Lexer(source, "main.go").tokenize(),
		"main.go",
		source,
	).parse();
	const checker = new TypeChecker();
	checker.check(ast);
	assertEqual(checker.errors.length, 0, JSON.stringify(checker.errors));
	const dead = new Set(["_sharedElem", "_genericType", "_rhsTypes"]);
	const found = new Set();
	const seen = new Set();
	const walk = (n) => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		for (const k of Object.keys(n)) {
			if (dead.has(k)) found.add(k);
			if (!k.startsWith("_")) walk(n[k]);
		}
	};
	walk(ast);
	assertEqual([...found].join(","), "", "dead tags present");
});

section("code generation reads prepared, frozen programs");

// Parses and checks `files` ({ name: source }) as one package, prepares the
// programs the way a compile does, freezes them and generates JS from them.
function generateFrozen(
	files,
	{ strict = false, target = "js", freeze = true } = {},
) {
	const programs = Object.entries(files).map(([name, source]) => {
		const ast = new Parser(
			new Lexer(source, name).tokenize(),
			name,
			source,
		).parse();
		ast._filename = name;
		return ast;
	});
	const checker = new TypeChecker();
	const errors = checker.checkAll(programs);
	assertEqual(errors.map((e) => e.message).join("; "), "");
	prepareLoweredPrograms(programs, { strict });
	if (freeze) deepFreezeAll(programs);
	const gen = () => {
		const codegen = new CodeGen(checker, new Map(), new Set(), {
			target,
			strict,
		});
		return codegen.generateAll(programs, { isTest: false });
	};
	return { programs, first: gen(), second: gen() };
}

function declMarks(programs) {
	const marks = [];
	for (const p of programs)
		for (const d of p.decls)
			for (const k of ["_srcFileIdx", "_pkgName"])
				if (k in d) marks.push(`${d.name ?? d.kind}.${k}`);
	return marks;
}

test("generating from frozen programs leaves file index and package name off the decls", () => {
	const { programs, first, second } = generateFrozen({
		"a.go": `package main
var total = 1
const k = 2
type T struct{ n int }
func (t T) Get() int { return t.n + total + k }
func main() { println(T{n: 1}.Get()) }
`,
		"b.go": `package main
func helper() int { return 3 }
`,
	});
	assertEqual(declMarks(programs).join(","), "");
	assertEqual(second, first);
});

test("generating a frozen //go:embed var and a func-literal var with defer is repeatable", () => {
	const { first, second } = generateFrozen(
		{
			"a.go": `package main
func g() {}
var f = func() int {
	defer g()
	s := []int{1, 2}
	for i := range s { _ = s[i] }
	return len(s)
}
func main() { println(f()) }
`,
		},
		{ strict: true },
	);
	assertEqual(second, first);
});

const TRANSIENT_FLAGS = [
	"_complexWrapping",
	"_ifaceKeying",
	"_mapKeying",
	"_anonmWrapping",
	"_pbsWrapping",
	"_tpBoxing",
	"_gmapTagging",
	"_ityTagging",
	"_ifaceBoxing",
	"_hvaWrapping",
	"_tfnTagging",
	"_isAddressOf",
	"_callee",
	"_noNamedBox",
	"_lvalue",
	"_derefOpTarget",
	"_selfReslice",
	"_initPre",
	"_breakLabel",
	"labels",
];

// The transient `_flag` properties left on the nodes under `root`.
function transientFlagsOn(root) {
	const found = new Set();
	const seen = new Set();
	const walk = (n) => {
		if (!n || typeof n !== "object" || seen.has(n)) return;
		seen.add(n);
		for (const k of Object.keys(n)) {
			if (TRANSIENT_FLAGS.includes(k) && n[k] !== undefined) found.add(k);
			if (!k.startsWith("_")) walk(n[k]);
		}
	};
	walk(root);
	return [...found];
}

test("code generation keeps its transient wrapper flags off the AST", () => {
	const { programs, first, second } = generateFrozen({
		"a.go": `package main

type Named int
type S struct{ a int }

func (s S) Get() int { return s.a }

func show[T any](v T) {
	var a any = v
	println(a)
}

func pick(a any) int {
	switch v := a.(type) {
	case int:
		for i := 0; i < 3; i++ {
			if i == v {
				break
			}
		}
		return v
	case string:
		return len(v)
	}
	return 0
}

func main() {
	var c complex128 = 1
	m := map[any]int{}
	m[1] = 2
	m[Named(3)] += 1
	arr := map[[2]int]int{}
	arr[[2]int{1, 2}] = 1
	xs := []int{1, 2, 3}
	xs[0] = 5
	xs = xs[1:]
	n := 0
	for n := n; n < 3; n++ {
	}
outer:
	for i := 0; i < 2; i++ {
	inner:
		for j := 0; j < 2; j++ {
			if j == 1 {
				continue outer
			}
			break inner
		}
	}
second:
	for k := range xs {
		if k == 1 {
			break second
		}
		continue second
	}
	x := S{1}
	switch x {
	case S{1}:
		println("one")
	}
	f := x.Get
	g := func(s string) string { return s }
	p := &n
	q := &xs[0]
	*p = 2
	var nm Named = 4
	println(c, f(), g("a"), *q, pick(1), nm, len(m), len(arr))
	show(1)
	show("s")
}
`,
	});
	assertEqual(transientFlagsOn(programs).join(","), "");
	assertEqual(second, first);
	assert(first.includes("main"), "generated");
});

test("stdlib namespace calls and named values generate repeatably from frozen caches", () => {
	withTempDir(
		{
			"main.go": `package main
import (
	"fmt"
	"strings"
)
type Named int
type Pair struct{ a, b int }
func main() {
	var n Named = 4
	var p Pair
	fmt.Println(n, p, strings.ToUpper("a"))
	fmt.Printf("%v %d\\n", n, n)
	var a any = n
	switch a {
	case Named(4):
		fmt.Println("four")
	}
}
`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
			assert(a.js.includes("ToUpperCase") || a.js.includes("toUpperCase"));
		},
	);
});

section("code generation renames reserved names without writing to the AST");

test("reserved names, struct keys and shadowing locals generate from frozen programs", () => {
	const { first, second } = generateFrozen({
		"a.go": `package main

type S struct{ eval int }
type Box struct{ class int }

func (b Box) Get() int { return b.class }

func yield(class int) int { return class + 1 }

func main() {
	s := S{eval: 1}
	document := 2
	var Box2 Box
	class := 3
	Box2.class = class
	f := func(eval int) int { return eval + document }
	println(s.eval, f(yield(1)), Box2.Get())
	x, document := 4, 5
	println(x, document)
	switch v := any(x).(type) {
	case int:
		println(v)
	}
}
`,
	});
	assertEqual(second, first);
	assert(/\bclass\$/.test(first) || /\bclass_/.test(first), "class renamed");
	assert(/\.eval\b/.test(first), "struct key kept");
});

test("a program with nothing to rename keeps its declarations as they are", () => {
	const { programs } = generateFrozen({
		"a.go": `package main
func add(a, b int) int { return a + b }
func main() { println(add(1, 2)) }
`,
	});
	const codegen = new CodeGen(new TypeChecker(), new Map(), new Set(), {});
	codegen._classBindings = new Set();
	const decls = programs[0].decls;
	const renamed = codegen._renameReservedIdents(decls);
	assert(renamed === decls, "the declaration list is the original");
	for (let i = 0; i < decls.length; i++)
		assert(renamed[i] === decls[i], "declaration is the original node");
});

test("templ and css components with reserved names generate from frozen caches", () => {
	withTempDir(
		{
			"main.go": `package main
func main() {
	gom.Mount("#app", Card("x"))
}`,
			"card.templ": `package main

css cardStyle() {
	color: red;
}

templ Card(class string) {
	<div class={ cardStyle() } id={ class }>{ class }</div>
}`,
		},
		(dir) => {
			const [a, b] = compileTwice(dir);
			assertEqual(b.js, a.js);
		},
	);
});

section("generated JS never copies the AST");

for (const target of ["js", "both", "wasm"]) {
	test(`warm rebuilds on frozen caches match a cold build: embed, defer, reserved names, stdlib vars (${target})`, () => {
		withTempDir(
			{
				"a.txt": "hello",
				"main.go": `//gofront:target ${target}
package main
import "./lib"
func main() { println(lib.Run(), lib.Text(), lib.Fail()) }
`,
				"lib/lib.go": `//gofront:target ${target}
package lib

import (
	_ "embed"
	"errors"
	"io"
)

//go:embed t.txt
var text string

func g() {}

var f = func() int {
	${target === "wasm" ? "" : "defer g()"}
	s := []int{1, 2, 3}
	n := 0
	for i := range s {
		n += s[i]
	}
	return n
}

var bad = errors.New("bad")

func Run() int {
	class := f()
	document := class + 1
	return document
}

func Text() string { return text }

func Fail() bool { return bad != nil && io.EOF != nil }
`,
				"lib/t.txt": "hello",
			},
			(dir) => {
				const build = (options = {}) => {
					const res = compileDir(dir, options);
					return {
						js: res.js,
						wasm: res.wasm ? Buffer.from(res.wasm).toString("hex") : "",
					};
				};
				withFrozenDefaultCache(() =>
					withFrozenParseCache(() => {
						const first = build();
						const again = build();
						assertEqual(again.js, first.js);
						assertEqual(again.wasm, first.wasm);
						const cold = build({ packageCache: new PackageCache() });
						assertEqual(cold.js, first.js);
						assertEqual(cold.wasm, first.wasm);
					}),
				);
			},
		);
	});
}

section("code generation binds target operands without writing to the AST");

// Each function assigns to targets whose operands code generation binds to
// temporaries first (an index the statement reassigns, a call in a
// compound target, a field promoted through an embedded pointer, a
// resliced slice).
const BOUND_TARGETS = `package main

type In struct{ X, Y int }
type O struct{ *In }

var n int

func idx() int { n++; return 1 }
func val() int { return 10 }

func reassignedIndex() {
	xs := []int{0, 0, 0}
	k := 1
	xs[k], k = 5, 2
	println(xs[0], xs[1], xs[2], k)
}

func compoundCall() {
	xs := []int{1, 2, 3}
	xs[idx()] += val()
	println(xs[0], xs[1], xs[2])
}

func promoted() {
	o := O{&In{}}
	p := &o
	o.X, p.Y = 1, 2
	println(o.X, o.Y)
}

func resliced() {
	xs := []int{1, 2, 3}
	ys := []int{0, 0}
	ys = ys[1:]
	xs, ys[0] = xs[1:], 9
	i := 0
	xs[i], i = 7, 1
	xs[idx()]++
	println(len(xs), xs[0], xs[1], ys[0], i)
}

func commaOk() {
	m := map[int]int{1: 2}
	var a any = 3
	xs := []int{0, 0}
	var ok bool
	xs[idx()], ok = m[1]
	println(xs[1], ok)
	xs[idx()], ok = a.(int)
	println(xs[1], ok)
}

func main() {
	reassignedIndex()
	compoundCall()
	promoted()
	resliced()
	commaOk()
}
`;

test("bound assignment targets compile on frozen caches like a cold build", () => {
	withTempDir({ "main.go": BOUND_TARGETS }, (dir) => {
		const cold = compileDir(dir, { packageCache: new PackageCache() });
		assertEqual(cold.errors?.length ?? 0, 0);
		withFrozenDefaultCache(() =>
			withFrozenParseCache(() => {
				const first = compileDir(dir);
				const again = compileDir(dir);
				assertEqual(first.js, cold.js);
				assertEqual(again.js, cold.js);
			}),
		);
		assertEqual(
			runJs(cold.js),
			"0 5 0 2\n1 12 3\n1 2\n2 7 4 9 1\n2 true\n3 true",
		);
	});
});

section("side-table seams — info and lowerResult thread into the backends");

test("CodeGen carries the side-table shells it is given", () => {
	const checker = new TypeChecker();
	// Omitted: the checker's own Info, no LowerResult.
	const plain = new CodeGen(checker, new Map(), new Set(), {});
	assert(plain.info === checker.info, "defaults to the checker's Info");
	assertEqual(plain.lowerResult, null);
	// No checker at all: both shells stay null.
	const bare = new CodeGen();
	assertEqual(bare.info, null);
	assertEqual(bare.lowerResult, null);
	// Passed: the shells are carried exactly as given.
	const info = new Info();
	const lowerResult = new LowerResult();
	const given = new CodeGen(checker, new Map(), new Set(), {
		info,
		lowerResult,
	});
	assert(given.info === info, "the given Info is carried");
	assert(given.lowerResult === lowerResult, "the given LowerResult is carried");
});

test("compileWasmModule carries the side-table shells it is given", () => {
	const source = "package main\nfunc main() { println(1) }\n";
	// A fresh parse-and-check pair per call: emission rewrites the AST in place.
	function checkedModule() {
		const ast = new Parser(
			new Lexer(source, "main.go").tokenize(),
			"main.go",
			source,
		).parse();
		const checker = new TypeChecker();
		checker.target = "wasm";
		checker.pkgName = "main";
		assertEqual(checker.check(ast).length, 0, "the program type-checks");
		return { ast, checker };
	}
	const info = new Info();
	const lowerResult = new LowerResult();
	const given = checkedModule();
	const res = compileWasmModule([given.ast], given.checker, {
		boundary: true,
		info,
		lowerResult,
	});
	assert(res.wasm instanceof Uint8Array, "the module compiled");
	assert(WebAssembly.validate(res.wasm), "the module validates");
	assert(res.info === info, "the given Info is carried");
	assert(res.lowerResult === lowerResult, "the given LowerResult is carried");

	// Omitted: the checker's own Info and no LowerResult — and the same bytes.
	const plain = checkedModule();
	const base = compileWasmModule([plain.ast], plain.checker, {
		boundary: true,
	});
	assert(base.info === plain.checker.info, "defaults to the checker's Info");
	assertEqual(base.lowerResult, null);
	assert(
		Buffer.from(base.wasm).toString("hex") ===
			Buffer.from(res.wasm).toString("hex"),
		"the shells change no output",
	);
});

test("the synthetic merged checker threads its Info through the WASM seam", () => {
	// The shape src/link/wasm.js builds for a linked module: a fresh
	// TypeChecker carrying the merged types and an error sink.
	const source = "package main\nfunc main() { println(1) }\n";
	const ast = new Parser(
		new Lexer(source, "main.go").tokenize(),
		"main.go",
		source,
	).parse();
	const checker = Object.assign(new TypeChecker(), {
		target: "wasm",
		types: new Map(),
		errors: [],
	});
	assertEqual(checker.check(ast).length, 0, "the program type-checks");
	const res = compileWasmModule([ast], checker, { boundary: true });
	assert(res.wasm instanceof Uint8Array, "the module compiled");
	assert(res.info === checker.info, "the merged checker's Info is threaded");
	assert(res.info instanceof Info, "it is an Info shell");
});

test("finishStdlibJs forwards each unit's info and lowerResult into CodeGen", () => {
	withTempDir(
		{
			"main.go": `package main

import "./sub"

func Answer() int { return sub.Answer() }
`,
			"sub/sub.go": `package sub

func Answer() int { return 42 }
`,
		},
		(dir) => {
			const seen = [];
			const origGenerateAll = CodeGen.prototype.generateAll;
			CodeGen.prototype.generateAll = function (...args) {
				seen.push({
					pkgName: this.checker?.pkgName ?? null,
					info: this.info,
					lowerResult: this.lowerResult,
				});
				return origGenerateAll.apply(this, args);
			};
			let res;
			try {
				res = compileFiles([join(dir, "main.go")], {
					outputDir: dir,
					keepSideTables: true,
					packageCache: new PackageCache(),
				});
			} finally {
				CodeGen.prototype.generateAll = origGenerateAll;
			}
			const byPkg = new Map(res.sideTables.map((e) => [e.pkgName, e]));
			assertEqual(seen.length, 2, "both dependency and entry ran CodeGen");
			for (const call of seen) {
				const unit = byPkg.get(call.pkgName);
				assert(unit !== undefined, `unexpected package ${call.pkgName}`);
				assert(
					call.info === unit.info && call.info instanceof Info,
					`${call.pkgName}: CodeGen receives the unit's Info`,
				);
				assert(
					call.lowerResult === unit.lowerResult &&
						call.lowerResult instanceof LowerResult,
					`${call.pkgName}: CodeGen receives the unit's LowerResult`,
				);
			}
		},
	);
});
