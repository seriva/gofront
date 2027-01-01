// test/unit/lower.test.js
// Unit tests for lowering analyses: captures, escape analysis, boxing, and side-tables.

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { CodeGen } from "../../../src/backend/js/index.js";
import { Lexer } from "../../../src/lexer/lexer.js";
import * as boundsMod from "../../../src/lower/bounds.js";
import {
	normalizeDefers,
	splitForwardedTuples,
} from "../../../src/lower/functions.js";
import * as genTypes from "../../../src/lower/gen-types.js";
import {
	analyzeCaptures,
	boxKey,
	comparesToNil,
	hasDefer,
	LowerResult,
	lower,
	markSliceOwnership,
	paramEscapes,
	prepareLoweredPrograms,
	scanAddressTaken,
} from "../../../src/lower/index.js";
import * as rangeMod from "../../../src/lower/range.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { Info } from "../../../src/typechecker/info.js";
import { test } from "../helpers.js";

function parseSnippet(code) {
	const source = `package main\n${code}`;
	const tokens = new Lexer(source, "test.go").tokenize();
	const ast = new Parser(tokens, "test.go", source).parse();
	const checker = new TypeChecker();
	checker.check(ast);
	return { ast, checker };
}

// ── Captures Analysis ────────────────────────────────────────

test("lower/captures: detects read-only variable capture", () => {
	const { ast, checker } = parseSnippet(`
func main() {
	x := 42
	f := func() int {
		return x
	}
	_ = f
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const analysis = analyzeCaptures(fn, undefined, checker.info);
	assert.strictEqual(analysis.capturesByClosure.size, 1);
	const captured = [...analysis.capturesByClosure.values()][0];
	assert.ok(captured.has("x"));
	assert.strictEqual(analysis.mutatedCaptures.has("x"), false);
});

test("lower/captures: detects mutated variable captured in closure", () => {
	const { ast, checker } = parseSnippet(`
func main() {
	count := 0
	inc := func() {
		count++
	}
	inc()
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const analysis = analyzeCaptures(fn, undefined, checker.info);
	assert.strictEqual(analysis.capturesByClosure.size, 1);
	const captured = [...analysis.capturesByClosure.values()][0];
	assert.ok(captured.has("count"));
	assert.ok(analysis.mutatedCaptures.has("count"));
});

test("lower/captures: detects variable mutated in outer scope after closure creation", () => {
	const { ast, checker } = parseSnippet(`
func main() {
	x := 10
	f := func() int { return x }
	x = 20
	_ = f
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const analysis = analyzeCaptures(fn, undefined, checker.info);
	assert.ok(analysis.mutatedCaptures.has("x"));
});

test("lower/captures: detects iterator range via info when _isIterator/_yieldParams are absent", () => {
	const { ast, checker } = parseSnippet(`
func iter(yield func(int) bool) { yield(1) }
func main() int {
	sum := 0
	for v := range iter {
		sum += v
	}
	return sum
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const forStmt = fn.body.stmts.find((s) => s.kind === "ForStmt");
	const rangeExpr = forStmt.init.rhs[0];
	delete rangeExpr._isIterator;
	delete rangeExpr._yieldParams;
	const analysis = analyzeCaptures(fn, { iterStateCounter: 0 }, checker.info);
	assert.strictEqual(analysis.capturesByClosure.size, 1);
	const captured = [...analysis.capturesByClosure.values()][0];
	assert.ok(captured.has("sum"));
	assert.ok(analysis.mutatedCaptures.has("sum"));
});

test("lower/captures: registers memoized yield closure and assign ident in info when iterator has return", () => {
	const { ast, checker } = parseSnippet(`
func iter(yield func(int) bool) { yield(1) }
func find() int {
	var v int
	for v = range iter {
		return v
	}
	return 0
}
func nested() func() int {
	return func() int {
		var v int
		for v = range iter {
			return v
		}
		return 0
	}
}
`);
	for (const fnName of ["find", "nested"]) {
		const fn = ast.decls.find((d) => d.name === fnName);
		const forStmt = findNodes(fn.body, (n) => n.kind === "ForStmt")[0];
		const rangeExpr = forStmt.init.rhs[0];
		delete rangeExpr._isIterator;
		delete rangeExpr._yieldParams;
		analyzeCaptures(fn, { iterStateCounter: 0 }, checker.info);
		assert.ok(forStmt._yieldFuncLit, `${fnName}: yield FuncLit created`);
		assert.ok(
			checker.info.typeOf(forStmt._yieldFuncLit),
			`${fnName}: yield FuncLit registered in info`,
		);
		const assignStmt = forStmt._yieldFuncLit.body.stmts[0];
		assert.strictEqual(assignStmt.kind, "AssignStmt");
		const assignIdent = assignStmt.rhs[0];
		assert.deepStrictEqual(
			checker.info.typeOf(assignIdent),
			{ kind: "basic", name: "int" },
			`${fnName}: yield assign ident registered in info`,
		);
	}
});

test("lower/functions: normalizeDefers registers spread-copied innerCall in info", () => {
	const { ast, checker } = parseSnippet(`
func work(x int) int { return x }
func main() {
	defer work(1)
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const origCall = fn.body.stmts[0].call;
	const origType = checker.info.typeOf(origCall);
	assert.ok(origType, "original call has type in info");
	normalizeDefers([ast], null, checker.info);
	const deferStmt = fn.body.stmts.find((s) => s.kind === "DeferStmt");
	const innerCall = deferStmt.call.func.body.stmts[0].expr;
	assert.notStrictEqual(innerCall, origCall, "innerCall is a spread copy");
	assert.strictEqual(
		checker.info.typeOf(innerCall),
		origType,
		"innerCall is registered in info with original call type",
	);
});

// ── Escape Analysis (Boundary Rules) ────────────────────────

test("lower/escape: in-place mutations do not escape", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func Update(v *Vec) {
	v.X = 10
	v.Y = 20
}
`);
	const fn = ast.decls.find((d) => d.name === "Update");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, false);
});

test("lower/escape: returning pointer is flagged as escaping", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func PassThrough(v *Vec) *Vec {
	return v
}
`);
	const fn = ast.decls.find((d) => d.name === "PassThrough");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

test("lower/escape: storing pointer into struct field escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
type Holder struct { P *Vec }
func Store(h *Holder, v *Vec) {
	h.P = v
}
`);
	const fn = ast.decls.find((d) => d.name === "Store");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

test("lower/escape: appending pointer to slice escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func Collect(list []*Vec, v *Vec) {
	list = append(list, v)
}
`);
	const fn = ast.decls.find((d) => d.name === "Collect");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

test("lower/escape: capturing pointer in escaping closure escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func DeferUse(v *Vec) func() {
	return func() {
		v.X = 99
	}
}
`);
	const fn = ast.decls.find((d) => d.name === "DeferUse");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

// ── Boxing Analysis ──────────────────────────────────────────

test("lower/boxing: scalar address taken is marked for boxing", () => {
	const { ast, checker } = parseSnippet(`
func main() {
	a := 10
	p := &a
	_ = p
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const boxed = scanAddressTaken(
		fn.body,
		new Set(),
		undefined,
		undefined,
		checker.info,
	);
	assert.ok(boxed.has("a"));
});

test("lower/boxing: struct pointer does not box the struct variable itself", () => {
	const { ast, checker } = parseSnippet(`
type Point struct { X, Y int }
func main() {
	pt := Point{X: 1, Y: 2}
	p := &pt
	_ = p
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	const boxed = scanAddressTaken(
		fn.body,
		new Set(),
		undefined,
		undefined,
		checker.info,
	);
	assert.strictEqual(boxed.has("pt"), false);
});

// Walks the body with its own traversal (Object.keys, no forEachChild) and
// collects every node matching `pred`, so a test can name the nodes a scan
// must reach without reusing the scan's own walker.
function findNodes(body, pred) {
	const found = [];
	const visit = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) {
			for (const item of n) visit(item);
			return;
		}
		if (pred(n)) found.push(n);
		for (const key of Object.keys(n)) {
			if (key.startsWith("_") || key === "kind") continue;
			visit(n[key]);
		}
	};
	visit(body);
	return found;
}

test("lower/boxing: a hooked scanAddressTaken visits every node once", () => {
	const { ast, checker } = parseSnippet(`
func main() {
	x := 1
	arr := []int{1, 2, 3}
	m := map[string]int{"a": 1}
	f := func() int {
		g := func() { x = 2 }
		g()
		return x
	}
	_ = arr
	_ = m
	_ = f
}
`);
	const fn = ast.decls.find((d) => d.name === "main");
	let visits = 0;
	const hooked = scanAddressTaken(
		fn.body,
		new Set(),
		undefined,
		() => visits++,
		checker.info,
	);
	let expected = 0;
	findNodes(fn.body, () => {
		expected++;
		return true;
	});
	assert.strictEqual(visits, expected);
	// The hook changes nothing about the boxed set.
	const plain = scanAddressTaken(
		fn.body,
		new Set(),
		undefined,
		undefined,
		checker.info,
	);
	assert.deepStrictEqual([...hooked], [...plain]);
});

test("lower/boxing: _scanAddressTaken boxes type parameters and pointer-receiver receivers", () => {
	// A type parameter's variable boxes, and its type-parameter name is recorded.
	const tp = parseSnippet(`
func take[T any](t T) {
	p := &t
	_ = p
}
`);
	const fn = tp.ast.decls.find((d) => d.name === "take");
	// A real CodeGen wires `info` and `_typeInfo` (with `declOf`) the way the
	// boxing scan reads them.
	const gen = new CodeGen(tp.checker, new Map(), new Set(), {});
	const into = new Set();
	const tpInto = new Map();
	gen._scanAddressTaken(fn.body, into, tpInto);
	const tIdents = findNodes(
		fn.body,
		(n) => n.kind === "Ident" && n.name === "t" && n._addressTaken,
	);
	assert.strictEqual(tIdents.length, 1);
	assert.strictEqual(into.size, 1);
	assert.ok(into.has(boxKey(tIdents[0], tp.checker.info)));
	assert.strictEqual(tpInto.size, 1);
	assert.strictEqual(tpInto.get(boxKey(tIdents[0], tp.checker.info)), "T");
	// A pointer-receiver method call on a named scalar boxes its receiver.
	const ptr = parseSnippet(`
type Counter int

func (c *Counter) Inc() { *c++ }

func main() {
	var c Counter
	c.Inc()
	_ = c
}
`);
	const mainFn = ptr.ast.decls.find((d) => d.name === "main");
	const gen2 = new CodeGen(ptr.checker, new Map(), new Set(), {});
	const recvInto = new Set();
	gen2._scanAddressTaken(mainFn.body, recvInto, new Map());
	const calls = findNodes(
		mainFn.body,
		(n) =>
			n.kind === "CallExpr" &&
			n.func?.kind === "SelectorExpr" &&
			n.func.field === "Inc",
	);
	assert.strictEqual(calls.length, 1);
	assert.strictEqual(recvInto.size, 1);
	assert.ok(recvInto.has(boxKey(calls[0].func.expr, ptr.checker.info)));
});

test("lower/escape: returning scalar field does not escape", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func GetX(v *Vec) float64 {
	return v.X
}
`);
	const fn = ast.decls.find((d) => d.name === "GetX");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, false);
});

test("lower/escape: copying struct field does not escape", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func CopyField(v *Vec, other *Vec) {
	other.X = v.X
}
`);
	const fn = ast.decls.find((d) => d.name === "CopyField");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, false);
});

test("lower/escape: returning interior pointer &v.X escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func GetPtr(v *Vec) *float64 {
	return &v.X
}
`);
	const fn = ast.decls.find((d) => d.name === "GetPtr");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

test("lower/escape: assigning to package global escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
var GlobalVec *Vec
func Retain(v *Vec) {
	GlobalVec = v
}
`);
	const fn = ast.decls.find((d) => d.name === "Retain");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

test("lower/escape: returning via local alias escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
func Alias(v *Vec) *Vec {
	tmp := v
	return tmp
}
`);
	const fn = ast.decls.find((d) => d.name === "Alias");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

test("lower/escape: returning via composite literal escapes", () => {
	const { ast, checker } = parseSnippet(`
type Vec struct { X, Y float64 }
type Holder struct { P *Vec }
func Wrap(v *Vec) *Holder {
	return &Holder{ P: v }
}
`);
	const fn = ast.decls.find((d) => d.name === "Wrap");
	const escapes = paramEscapes(fn.body, "v", checker.info);
	assert.strictEqual(escapes, true);
});

// ── Captures Scoping Edge Cases ──────────────────────────────

test("lower/captures: nested closure captures from intermediate scope", () => {
	const { ast, checker } = parseSnippet(`
func outer() {
	a := 1
	_ = func() {
		b := 2
		f := func() int {
			return a + b
		}
		_ = f
	}
}
`);
	const fn = ast.decls.find((d) => d.name === "outer");
	const analysis = analyzeCaptures(fn, undefined, checker.info);
	assert.strictEqual(analysis.capturesByClosure.size, 2);

	// Find the innermost closure
	const innermost = [...analysis.capturesByClosure.entries()].find(([_, set]) =>
		set.has("b"),
	);
	assert.ok(innermost);
	assert.ok(innermost[1].has("a"));
	assert.ok(innermost[1].has("b"));
});

test("lower/captures: method receiver is captured and tracked for mutation", () => {
	const { ast, checker } = parseSnippet(`
type Counter struct { val int }
func (c *Counter) Step() func() {
	return func() {
		c.val++
	}
}
`);
	const fn = ast.decls.find((d) => d.name === "Step");
	const analysis = analyzeCaptures(fn, undefined, checker.info);
	assert.strictEqual(analysis.capturesByClosure.size, 1);
	const captured = [...analysis.capturesByClosure.values()][0];
	assert.ok(captured.has("c"));
	assert.ok(analysis.mutatedCaptures.has("c"));
});

test("lower/captures: struct literal field does not trigger false capture", () => {
	const { ast, checker } = parseSnippet(`
type Point struct { X, Y int }
func check() {
	X := 100
	f := func() Point {
		return Point{ X: 1, Y: 2 }
	}
	X = 200
	_ = f
}
`);
	const fn = ast.decls.find((d) => d.name === "check");
	const analysis = analyzeCaptures(fn, undefined, checker.info);
	const captured = [...analysis.capturesByClosure.values()][0];
	assert.strictEqual(captured.has("X"), false);
	assert.strictEqual(analysis.mutatedCaptures.has("X"), false);
});

// ── Full Lower Integration ───────────────────────────────────

test("lower: produces valid side-tables for programs", () => {
	const { ast, checker } = parseSnippet(`
type Inner struct{}
func (i Inner) Method() int { return 1 }

type Outer struct {
	Inner
}

func Compute(x int) (res int) {
	defer func() {}()
	res = x * 2
	return
}
`);
	const res = lower(ast, checker);
	assert.ok(res.embeddedStubs.has("Outer"));
	const outerStubs = res.embeddedStubs.get("Outer");
	assert.strictEqual(outerStubs.length, 1);
	assert.strictEqual(outerStubs[0].methodName, "Method");

	const computeFn = ast.decls.find((d) => d.name === "Compute");
	const fnMeta = res.functions.get(computeFn);
	assert.ok(fnMeta.hasDefer);
	assert.deepStrictEqual(fnMeta.namedReturns.names, ["res"]);
	assert.ok(res.captures.has(computeFn));
	assert.ok(res.escapes.has(computeFn));
});

test("lower: aggregates methods across multiple files in a package for embedded stubs", () => {
	const source1 = `package main
type Inner struct{}
type Outer struct {
	Inner
}
`;
	const source2 = `package main
func (i Inner) SharedMethod() int { return 42 }
`;
	const t1 = new Lexer(source1, "f1.go").tokenize();
	const ast1 = new Parser(t1, "f1.go", source1).parse();
	const t2 = new Lexer(source2, "f2.go").tokenize();
	const ast2 = new Parser(t2, "f2.go", source2).parse();

	const checker = new TypeChecker();
	checker.checkAll([ast1, ast2]);

	const res = lower([ast1, ast2], checker);
	assert.ok(res.embeddedStubs.has("Outer"));
	const outerStubs = res.embeddedStubs.get("Outer");
	assert.strictEqual(outerStubs.length, 1);
	assert.strictEqual(outerStubs[0].methodName, "SharedMethod");
});

test("lower: analyzes MethodDecl bodies and excludes declared methods from embedded stubs", () => {
	const { ast, checker } = parseSnippet(`
type Inner struct{}
func (i Inner) Method() int { return 1 }

type Outer struct { Inner }
func (o Outer) Method() int { return 2 }

type Counter struct{ n int }
func (c *Counter) Run() {
	step := 1
	f := func() { c.n += step; step++ }
	f()
}
`);
	const res = lower(ast, checker);
	assert.strictEqual(res.embeddedStubs.get("Outer").length, 0);

	const run = ast.decls.find(
		(d) => d.kind === "MethodDecl" && d.name === "Run",
	);
	const caps = res.captures.get(run);
	assert.ok(caps, "MethodDecl must have a captures entry");
	assert.ok(caps.mutatedCaptures.has("step"));
	assert.ok(res.ownership.has(run));
	assert.ok(res.functions.has(run));
});

test("lower/walk: emit.js and captures.js iterate children via walk.js", () => {
	for (const file of [
		"../../../src/backend/wasm/emit.js",
		"../../../src/lower/captures.js",
	]) {
		const src = readFileSync(new URL(file, import.meta.url), "utf8");
		assert(
			!/(^|[^.\w])Object\.keys\(\s*(x|node)\s*\)/.test(src),
			`${file} must not iterate children with an Object.keys(x/node) loop`,
		);
		assert(
			/from\s+"[^"]*walk\.js"/.test(src),
			`${file} must route child iteration through walk.js`,
		);
	}
});

test("lower/gen-types: fmt and json generators share helpers from gen-types", () => {
	for (const name of [
		"methodOf",
		"holdsFunc",
		"INT_KINDS",
		"UINT_KINDS",
		"ALIAS",
		"unalias",
		"q",
	]) {
		assert.ok(name in genTypes, `gen-types exports ${name}`);
	}
	const fmt = readFileSync(
		new URL("../../../src/lower/fmt-formatters.js", import.meta.url),
		"utf8",
	);
	assert.ok(!fmt.includes("./json-codecs.js"), "no sibling import");
	for (const f of ["fmt-formatters.js", "json-codecs.js"]) {
		const src = readFileSync(
			new URL(`../../../src/lower/${f}`, import.meta.url),
			"utf8",
		);
		assert.ok(
			!/^(const|function) (ALIAS|unalias|q|INT_KINDS|UINT_KINDS|methodOf)\b/m.test(
				src,
			),
			`${f} has no local copy`,
		);
	}
});

// ── Per-call lowering counters ───────────────────────────────

const COUNTER_SRC = `
type R struct{ n int }
func (r *R) Close() {}
func (r R) Val(a int) {}
func f(a int, b string) {}
func pair() (int, error) { return 1, nil }
func take(a int, e error) {}
func fwd() (int, error) { return pair() }
func main() {
	x := 1
	r := &R{}
	defer f(x, "a")
	defer r.Close()
	defer R{}.Val(x)
	g := f
	defer g(x, "b")
	take(pair())
}
`;

function lowerTempNames(ast) {
	const names = [];
	const walk = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(walk);
		if (n.kind === "Ident" && /^__(defarg|defrecv|deffn|fwd)\$/.test(n.name))
			names.push(n.name);
		for (const k of Object.keys(n)) if (k[0] !== "_") walk(n[k]);
	};
	walk(ast);
	return names;
}

function runDeferAndForward() {
	const { ast, checker } = parseSnippet(COUNTER_SRC);
	normalizeDefers(ast, null, checker.info);
	splitForwardedTuples(ast, checker.info);
	return lowerTempNames(ast);
}

test("lower: defer and forward temp names are identical across fresh runs, also after a throw", () => {
	const first = runDeferAndForward();
	assert.ok(first.some((n) => n.startsWith("__defarg$")));
	assert.ok(first.some((n) => n.startsWith("__defrecv$")));
	assert.ok(first.some((n) => n.startsWith("__deffn$")));
	assert.ok(first.some((n) => n.startsWith("__fwd$")));
	const bad = {
		kind: "Program",
		decls: [
			{
				kind: "FuncDecl",
				name: "bad",
				body: {
					kind: "Block",
					stmts: [
						{
							kind: "DeferStmt",
							call: { kind: "CallExpr", func: null, args: [{ _type: null }] },
						},
					],
				},
			},
		],
	};
	assert.throws(() => normalizeDefers(bad, null, new Info()));
	assert.deepStrictEqual(runDeferAndForward(), first);
	assert.deepStrictEqual(runDeferAndForward(), first);
});

const ITER_SRC = `
func seq(yield func(int) bool) { yield(1) }
func Sum[T any](x T) int {
	t := 0
	for v := range seq { t += v }
	return t
}
func main() {
	t := 0
	for v := range seq { t += v }
	f := func() {
		for v := range seq { t += v }
	}
	f()
	_ = Sum(1)
}
`;

function iterStateNames(ast) {
	const names = [];
	const walk = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(walk);
		if (n.kind === "ForStmt" && n._iterStateName) names.push(n._iterStateName);
		for (const k of Object.keys(n)) if (k[0] !== "_") walk(n[k]);
	};
	walk(ast);
	return names;
}

function lowerIter() {
	const { ast, checker } = parseSnippet(ITER_SRC);
	lower(ast, checker);
	return iterStateNames(ast);
}

test("lower/range: iterator state names come from the lower() call, not module state", () => {
	assert.strictEqual("resetIterStateCounter" in rangeMod, false);
	const first = lowerIter();
	assert.deepStrictEqual(first, [
		"__iterState$1",
		"__iterState$2",
		"__iterState$3",
	]);
	assert.deepStrictEqual(lowerIter(), first);
});

test("lower/range: getOrCreateIteratorFuncLit without a context only serves memoized loops", () => {
	const { ast, checker } = parseSnippet(ITER_SRC);
	const main = ast.decls.find((d) => d.name === "main");
	const loop = main.body.stmts.find((s) => s.kind === "ForStmt");
	assert.throws(
		() => rangeMod.getOrCreateIteratorFuncLit(loop, undefined, checker.info),
		/internal compiler error: iterator state counter/,
	);
	const ctx = { iterStateCounter: 0 };
	const lit = rangeMod.getOrCreateIteratorFuncLit(loop, ctx, checker.info);
	assert.strictEqual(loop._iterStateName, "__iterState$1");
	assert.strictEqual(
		rangeMod.getOrCreateIteratorFuncLit(loop, undefined, checker.info),
		lit,
	);
});

test("lower/range: a func literal in a package initializer gets its own iterator state name", async () => {
	const { assertWasmProgramOutput } = await import("../helpers.js");
	await assertWasmProgramOutput(
		`package main

import "fmt"

func seq(yield func(int) bool) {
	yield(1)
	yield(2)
}

var total = func() int {
	t := 0
	for v := range seq {
		t += v
	}
	return t
}()

func main() {
	t := 0
	for v := range seq {
		t += v * 10
	}
	fmt.Println(total, t)
}
`,
		"3 30\n",
	);
});

// ── Range-over-func defer owner ─────────────────────────────

test("lower: a yield closure defers into its owner", () => {
	const { ast, checker } = parseSnippet(`
func seq(yield func(int) bool) {
	if !yield(1) {
		return
	}
	yield(2)
}
func log(x int) {}
func f() {
	for x := range seq {
		defer log(x)
	}
}
`);
	const res = lower(ast, checker);
	const fn = ast.decls.find((d) => d.name === "f");
	// Only the loop body defers, and the defers register on the enclosing
	// function, so the owner defers.
	assert.ok(res.functions.get(fn).hasDefer);
	const loop = fn.body.stmts.find((s) => s.kind === "ForStmt");
	const lit = loop._yieldFuncLit;
	assert.ok(lit?._isYieldClosure);
	assert.strictEqual(lit._deferOwner, fn);
	// The yield closure itself defers nothing.
	assert.strictEqual(hasDefer(lit.body, lit, checker.info), false);
});

test("lower: a yield loop inside a closure defers into the closure", () => {
	const { ast, checker } = parseSnippet(`
func seq(yield func(int) bool) {
	yield(1)
	yield(2)
}
func log(x int) {}
func main() {
	f := func() {
		for x := range seq {
			defer log(x)
		}
	}
	f()
}
`);
	lower(ast, checker);
	const fn = ast.decls.find((d) => d.name === "main");
	const fLit = fn.body.stmts.find(
		(s) => s.kind === "DefineStmt" && s.lhs[0].name === "f",
	).rhs[0];
	assert.strictEqual(fLit.kind, "FuncLit");
	const loop = fLit.body.stmts.find((s) => s.kind === "ForStmt");
	const lit = loop._yieldFuncLit;
	assert.ok(lit?._isYieldClosure);
	assert.strictEqual(lit._deferOwner, fLit);
	assert.strictEqual(hasDefer(fLit.body, fLit, checker.info), true);
	assert.strictEqual(hasDefer(lit.body, lit, checker.info), false);
});

test("lower: a defer in a closure inside a range body stays with that closure", () => {
	const { ast, checker } = parseSnippet(`
func seq(yield func(int) bool) {
	yield(1)
	yield(2)
}
func log(x int) {}
func main() {
	f := func() {
		for x := range seq {
			g := func() {
				defer log(x)
			}
			g()
		}
	}
	f()
}
`);
	const res = lower(ast, checker);
	const fn = ast.decls.find((d) => d.name === "main");
	const fLit = fn.body.stmts.find(
		(s) => s.kind === "DefineStmt" && s.lhs[0].name === "f",
	).rhs[0];
	const loop = fLit.body.stmts.find((s) => s.kind === "ForStmt");
	const lit = loop._yieldFuncLit;
	assert.strictEqual(lit._deferOwner, fLit);
	// f owns no defer of its own: the only defer is g's.
	assert.strictEqual(res.functions.get(fn).hasDefer, false);
	assert.strictEqual(hasDefer(fLit.body, fLit, checker.info), false);
	const gLit = loop.body.stmts.find(
		(s) => s.kind === "DefineStmt" && s.lhs[0].name === "g",
	).rhs[0];
	assert.strictEqual(hasDefer(gLit.body, gLit, checker.info), true);
});

// ── prepareLoweredPrograms ───────────────────────────────────

function deepFreeze(node) {
	if (!node || typeof node !== "object" || Object.isFrozen(node)) return;
	Object.freeze(node);
	for (const k of Object.getOwnPropertyNames(node))
		deepFreeze(Object.getOwnPropertyDescriptor(node, k).value);
}

test("lower/prepare: runs once per unit and is a no-op on frozen and wrapped units", () => {
	const { ast } = parseSnippet(`
func g() {}
var f = func() {
	defer g()
}
var s string
func main() { _ = f; _ = s }
`);
	const embedDecl = ast.decls.find(
		(d) => d.kind === "VarDecl" && d.decls[0].names?.[0] === "s",
	);
	const embedSpec = embedDecl.decls[0];
	embedSpec._embeds = [{ _embedFiles: [{ path: "a.txt" }] }];
	embedSpec._embedKind = "string";
	const programs = [ast];
	prepareLoweredPrograms(programs, { strict: true });
	const data = embedSpec._embedData;
	assert.ok(data, "embed data prepared");
	deepFreeze(programs);
	assert.doesNotThrow(() => prepareLoweredPrograms(programs, { strict: true }));
	const fDecl = ast.decls.find((d) => d.kind === "VarDecl" && d !== embedDecl);
	const wrapped = programs.map((p) => ({
		...p,
		decls: p.decls.map((d) =>
			d.kind === "VarDecl" ? { ...d, decls: [d.decls[0]] } : d,
		),
	}));
	assert.doesNotThrow(() => prepareLoweredPrograms(wrapped, { strict: true }));
	assert.strictEqual(embedSpec._embedData, data, "embed data not reallocated");
	assert.ok(fDecl);
});

test("lower/prepare: a unit prepared without strict is still prepared strictly later", () => {
	const { ast, checker } = parseSnippet(`
func main() {
	xs := []int{1, 2}
	for i := range xs { _ = xs[i] }
}
`);
	const find = (n, out = []) => {
		if (!n || typeof n !== "object") return out;
		if (n.kind === "IndexExpr") out.push(n);
		for (const v of Object.values(n))
			if (v && typeof v === "object") find(v, out);
		return out;
	};
	prepareLoweredPrograms([ast], { strict: false, checker });
	assert.ok(
		find(ast).every((e) => !e._inBounds),
		"no strict marks yet",
	);
	prepareLoweredPrograms([ast], { strict: true, checker });
	assert.ok(
		find(ast).some((e) => e._inBounds),
		"strict marks added",
	);
});

test("lower/bounds: comparesToNil lives with the nil-check passes", () => {
	assert.strictEqual(typeof boundsMod.comparesToNil, "function");
	assert.strictEqual(comparesToNil, boundsMod.comparesToNil);
});

// ── Slice ownership marking ──────────────────────────────────

// Runs the ownership-marking pass on `func f` of a snippet and returns the
// marks, the declaration and the checker, so a test can name the nodes a mark
// must land on and read their annotations from the side tables.
function ownMarks(code) {
	const { ast, checker } = parseSnippet(code);
	const fn = ast.decls.find((d) => d.kind === "FuncDecl" && d.name === "f");
	assert.ok(fn, "func f declared");
	return { fn, marks: markSliceOwnership(fn, checker), checker };
}

// Walks `body` with its own traversal and returns the first statement matching
// `pred`, so a test names the node a mark must land on without reusing the
// pass's own walker.
function findStmt(body, pred) {
	const found = [];
	const visit = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) {
			for (const item of n) visit(item);
			return;
		}
		if (pred(n)) found.push(n);
		for (const key of Object.keys(n)) {
			if (key.startsWith("_") || key === "kind") continue;
			visit(n[key]);
		}
	};
	visit(body);
	return found[0];
}

// Collects every `append` call in `body`, so a test can assert none of them
// carries the ownership flag.
function allAppendCalls(body, checker) {
	const found = [];
	const visit = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) {
			for (const item of n) visit(item);
			return;
		}
		if (n.kind === "CallExpr" && checker.info.builtinNameOf(n) === "append")
			found.push(n);
		for (const key of Object.keys(n)) {
			if (key.startsWith("_") || key === "kind") continue;
			visit(n[key]);
		}
	};
	visit(body);
	return found;
}

test("lower/ownership: append to a local slice marks it owned", () => {
	const { fn, marks, checker } = ownMarks(`
func f(n int) []int {
	a := make([]int, 0, n)
	for i := 0; i < n; i++ {
		a = append(a, i)
	}
	return a
}
`);
	assert.ok(marks.ownable.has("a"));
	const append = findStmt(
		fn.body,
		(n) =>
			n.kind === "AssignStmt" &&
			n.rhs[0]?.kind === "CallExpr" &&
			checker.info.builtinNameOf(n.rhs[0]) === "append",
	);
	assert.ok(append, "append assignment found");
	assert.ok(marks.setSites.has(append), "append assignment is a set site");
	assert.ok(append._ownSet?.includes("a"), "the statement sets a's flag");
	assert.strictEqual(
		append.rhs[0]._ownFlag,
		"a",
		"the append carries the flag",
	);
	// The make is a set site too; the loop variable and `n` are not ownable.
	assert.strictEqual(marks.ownable.has("i"), false);
	assert.strictEqual(marks.ownable.has("n"), false);
});

test("lower/ownership: a parameter is ownable and starts unowned", () => {
	const { marks } = ownMarks(`
func f(a []int) []int {
	a = append(a, 1)
	return a
}
`);
	assert.ok(marks.ownable.has("a"));
	// Nothing marks the parameter owned before the append: it starts unowned,
	// so the append is the only set site.
	assert.strictEqual(marks.setSites.size, 1);
});

test("lower/ownership: a named result is ownable and a bare return clears it", () => {
	const { fn, marks } = ownMarks(`
func f() (a []int) {
	a = make([]int, 0, 4)
	a = append(a, 1)
	return
}
`);
	assert.ok(marks.ownable.has("a"));
	const ret = findStmt(fn.body, (n) => n.kind === "ReturnStmt");
	assert.ok(ret, "return found");
	assert.ok(marks.clearSites.has(ret), "bare return clears the named result");
	assert.ok(ret._ownClear?.includes("a"));
});

test("lower/ownership: every aliasing form clears the flag", () => {
	const cases = [
		["b := a; _ = b", (n) => n.kind === "DefineStmt" && n.lhs[0]?.name === "b"],
		["g(a)", (n) => n.kind === "ExprStmt"],
		[
			"b := a[1:]; _ = b",
			(n) => n.kind === "DefineStmt" && n.lhs[0]?.name === "b",
		],
		[
			"s.f = a",
			(n) => n.kind === "AssignStmt" && n.lhs[0]?.kind === "SelectorExpr",
		],
		[
			'm["k"] = a',
			(n) => n.kind === "AssignStmt" && n.lhs[0]?.kind === "IndexExpr",
		],
		["return a", (n) => n.kind === "ReturnStmt"],
		[
			"p := &a[0]; _ = p",
			(n) => n.kind === "DefineStmt" && n.lhs[0]?.name === "p",
		],
		[
			"b := any(a); _ = b",
			(n) => n.kind === "DefineStmt" && n.lhs[0]?.name === "b",
		],
		["for range a { _ = 1 }", (n) => n.kind === "ForStmt"],
		["for _, v := range a { _ = v }", (n) => n.kind === "ForStmt"],
	];
	const prelude = "type S struct { f []int }\nfunc g(p []int) {}\n";
	for (const [form, pred] of cases) {
		const { fn, marks } = ownMarks(
			`${prelude}func f(a []int) []int { ${form}; return nil }`,
		);
		assert.ok(marks.ownable.has("a"), `a ownable for: ${form}`);
		const stmt = findStmt(fn.body, pred);
		assert.ok(stmt, `statement found for: ${form}`);
		assert.ok(marks.clearSites.has(stmt), `statement clears for: ${form}`);
		assert.ok(stmt._ownClear?.includes("a"), `_ownClear for: ${form}`);
	}
});

test("lower/ownership: a closure that only reads a slice makes it not ownable", () => {
	const { marks } = ownMarks(`
func f(a []int) {
	g := func() []int { return a }
	_ = g
}
`);
	assert.strictEqual(marks.ownable.has("a"), false);
	assert.strictEqual(marks.clearSites.size, 0);
});

test("lower/ownership: struct fields and globals are never marked", () => {
	const { marks } = ownMarks(`
type S struct { f []int }
var G []int
func f(s S) {
	s.f = append(s.f, 1)
	G = append(G, 1)
}
`);
	assert.strictEqual(marks.ownable.size, 0);
	assert.strictEqual(marks.setSites.size, 0);
	assert.strictEqual(marks.clearSites.size, 0);
});

test("lower/ownership: len, cap and element access do not clear", () => {
	const { marks } = ownMarks(`
func f(a []int) int {
	n := len(a)
	a[0] = 1
	return n + cap(a)
}
`);
	assert.ok(marks.ownable.has("a"));
	assert.strictEqual(marks.clearSites.size, 0);
});

test("lower/ownership: range clears the source; the body append sets it", () => {
	const { fn, marks, checker } = ownMarks(`
func f(a []int) []int {
	for _, v := range a {
		a = append(a, v)
	}
	return a
}
`);
	assert.ok(marks.ownable.has("a"));
	const loop = fn.body.stmts[0];
	assert.strictEqual(loop.kind, "ForStmt");
	assert.ok(
		marks.clearSites.has(loop),
		"the range source clears before the loop",
	);
	const append = findStmt(
		loop.body,
		(n) =>
			n.kind === "AssignStmt" &&
			checker.info.builtinNameOf(n.rhs[0]) === "append",
	);
	assert.ok(append, "body append found");
	assert.ok(marks.setSites.has(append), "the body append sets after");
});

test("lower/ownership: a switch case-tag use clears the flag", () => {
	const { fn, marks } = ownMarks(`
func h(p []int) int { return len(p) }
func f() {
	a := make([]int, 0, 4)
	switch 1 {
	case h(a):
		_ = 1
	}
	a = append(a, 1)
}`);
	assert.ok(marks.ownable.has("a"));
	const sw = findStmt(fn.body, (n) => n.kind === "SwitchStmt");
	assert.ok(sw, "switch found");
	assert.ok(
		marks.clearSites.has(sw),
		"the case-tag call clears before the switch",
	);
	assert.ok(sw._ownClear?.includes("a"), "_ownClear includes a");
});

test("lower/ownership: case-tag aliasing uses clear the flag", () => {
	const { fn, marks } = ownMarks(`
func h(p []int) int { return len(p) }
func f() {
	a := make([]int, 0, 4)
	switch any(1) {
	case any(a):
		_ = 1
	case h(a[1:]):
		_ = 2
	default:
		_ = 3
	}
}`);
	assert.ok(marks.ownable.has("a"));
	const sw = findStmt(fn.body, (n) => n.kind === "SwitchStmt");
	assert.ok(sw, "switch found");
	assert.ok(marks.clearSites.has(sw), "case-tag uses clear before the switch");
	assert.ok(sw._ownClear?.includes("a"), "_ownClear includes a");
});

test("lower/ownership: len and element reads in a case tag do not clear", () => {
	const { marks } = ownMarks(`
func f(a []int) int {
	switch any(1) {
	case len(a):
		return 1
	case a[0]:
		return 2
	default:
		return 3
	}
}`);
	assert.ok(marks.ownable.has("a"));
	assert.strictEqual(marks.clearSites.size, 0);
});

test("lower/ownership: an init-clause assignment clears its target", () => {
	const cases = [
		["if b = a; len(b) >= 0 { b = append(b, 1) }", (n) => n.kind === "IfStmt"],
		["switch b = a; len(b) { case 1: _ = 1 }", (n) => n.kind === "SwitchStmt"],
		[
			"switch b = a; x.(type) { case int: _ = b }",
			(n) => n.kind === "TypeSwitchStmt",
		],
	];
	const prelude = "func f(a []int, x any) {\n\tb := make([]int, 0, 4)\n\t";
	for (const [form, pred] of cases) {
		const { fn, marks } = ownMarks(`${prelude}${form}\n}`);
		assert.ok(
			marks.ownable.has("a") && marks.ownable.has("b"),
			`a and b ownable for: ${form}`,
		);
		const stmt = findStmt(fn.body, pred);
		assert.ok(stmt?.init, `statement init found for: ${form}`);
		assert.ok(marks.clearSites.has(stmt.init), `init clears for: ${form}`);
		assert.ok(
			stmt.init._ownClear?.includes("a"),
			`init._ownClear has a for: ${form}`,
		);
		assert.ok(
			stmt.init._ownClear?.includes("b"),
			`init._ownClear has b for: ${form}`,
		);
	}
});

test("lower/ownership: a multi-assign init clause clears every target", () => {
	const { fn, marks } = ownMarks(`
func f(a []int) {
	b := make([]int, 0, 4)
	c := make([]int, 0, 4)
	if b, c = a, a; len(b) >= 0 {
		_ = b
		_ = c
	}
}`);
	assert.ok(
		marks.ownable.has("a") && marks.ownable.has("b") && marks.ownable.has("c"),
	);
	const ifs = findStmt(fn.body, (n) => n.kind === "IfStmt");
	assert.ok(ifs?.init, "if init found");
	assert.ok(marks.clearSites.has(ifs.init), "the init multi-assign clears");
	for (const name of ["a", "b", "c"]) {
		assert.ok(ifs.init._ownClear?.includes(name), `init._ownClear has ${name}`);
	}
});

test("lower/ownership: an init-clause make sets the flag on the init, not after the if", () => {
	const { fn, marks } = ownMarks(`
func f() {
	if b := make([]int, 0, 4); len(b) >= 0 {
		b = append(b, 1)
	}
}`);
	assert.ok(marks.ownable.has("b"));
	const ifs = findStmt(fn.body, (n) => n.kind === "IfStmt");
	assert.ok(ifs?.init, "if init found");
	assert.ok(marks.setSites.has(ifs.init), "the init make is a set site");
	assert.ok(ifs.init._ownSet?.includes("b"), "init._ownSet has b");
	assert.strictEqual(
		ifs._ownSet,
		undefined,
		"outer if must not re-set after exit",
	);
});

test("lower/ownership: a multi-spec var block marks each spec independently", () => {
	const { fn, marks } = ownMarks(`
func f() {
	var (
		a = []int{1}
		b = a
	)
	a = append(a, 2)
	_ = b
}`);
	assert.ok(marks.ownable.has("a"));
	const vd = findStmt(fn.body, (n) => n.kind === "VarDecl");
	assert.ok(vd && vd.decls.length === 2, "multi-spec VarDecl found");
	assert.strictEqual(vd._ownSet, undefined, "outer VarDecl has no _ownSet");
	assert.strictEqual(vd._ownClear, undefined, "outer VarDecl has no _ownClear");
	assert.ok(vd.decls[0]._ownSet?.includes("a"), "first spec sets a");
	assert.strictEqual(
		vd.decls[1]._ownSet,
		undefined,
		"second spec does not set",
	);
	assert.ok(vd.decls[1]._ownClear?.includes("a"), "second spec clears a");
});

test("lower/ownership: a for-init assignment target stays unownable", () => {
	const { fn, marks } = ownMarks(`
func f(a []int) {
	b := make([]int, 0, 4)
	for b = a; len(b) > 0; b = b[:len(b)-1] {
		_ = 1
	}
}`);
	assert.strictEqual(marks.ownable.has("b"), false);
	const loop = findStmt(fn.body, (n) => n.kind === "ForStmt");
	assert.ok(loop, "for found");
	assert.ok(loop._ownClear?.includes("a"), "the init rhs clears a");
});

test("lower/ownership: a closure in a case tag makes the slice not ownable", () => {
	const { marks } = ownMarks(`
func f() {
	a := make([]int, 0, 4)
	switch 1 {
	case func() int { return len(a) }():
		_ = 1
	}
}`);
	assert.strictEqual(marks.ownable.has("a"), false);
});

test("lower/ownership: a type-switch assign shadowing an ownable slice is not marked by the case body", () => {
	const { fn, marks, checker } = ownMarks(`
func f(x any) {
	a := make([]int, 0, 4)
	b := a
	_ = b
	switch a := x.(type) {
	case []int:
		a = append(a, 1)
	}
	a = append(a, 2)
}
`);
	// The type-switch assign name `a` shadows the local `a`, so `a` is declared
	// twice and not ownable.  The case-body append targets the inner shadow, so
	// it must not set the outer `a`'s flag while `b` aliases its array.
	assert.strictEqual(marks.ownable.has("a"), false);
	const appends = allAppendCalls(fn.body, checker);
	assert.ok(appends.length > 0, "append calls found");
	for (const ap of appends) {
		assert.strictEqual(ap._ownFlag, undefined, "no append carries the flag");
	}
});

test("lower/ownership: a type-switch assign shadowing an ownable parameter is not marked by the case body", () => {
	const { fn, marks, checker } = ownMarks(`
func f(a []int, x any) {
	switch a := x.(type) {
	case []int:
		a = append(a, 1)
	}
}
`);
	// The type-switch assign name `a` shadows the parameter `a`, so `a` is
	// declared twice and not ownable; the case-body append must not set the
	// parameter's flag.
	assert.strictEqual(marks.ownable.has("a"), false);
	const appends = allAppendCalls(fn.body, checker);
	assert.ok(appends.length > 0, "append calls found");
	for (const ap of appends) {
		assert.strictEqual(ap._ownFlag, undefined, "no append carries the flag");
	}
});

// ── Side-table shells (v3.0.0 01-prep/01 Task 4) ────────────

test("side-tables: every TypeChecker carries an Info shell", () => {
	const checker = new TypeChecker();
	assert.ok(checker.info instanceof Info);
	// Each checker owns its shell: two packages never share one.
	assert.notStrictEqual(new TypeChecker().info, checker.info);
});

test("side-tables: lower() returns the LowerResult re-exported from src/lower/index.js", () => {
	const { ast, checker } = parseSnippet(`func main() {}`);
	const res = lower(ast, checker);
	assert.ok(res instanceof LowerResult);
});

test("side-tables: the exported LowerResult keeps all 11 fields", () => {
	const res = new LowerResult();
	assert.ok(res.boxedVars instanceof Map);
	assert.ok(res.ownership instanceof Map);
	assert.ok(res.functions instanceof Map);
	assert.ok(res.embeddedStubs instanceof Map);
	assert.ok(res.captures instanceof Map);
	assert.ok(res.escapes instanceof Map);
	assert.ok(res.neverAssignedGlobals instanceof Set);
	assert.ok(res.initPathFunctions instanceof Set);
	assert.ok(res.cachedGlobalsByFunc instanceof Map);
	assert.strictEqual(res.elemAddrTaken, false);
	assert.deepStrictEqual(res.iterCtx, { iterStateCounter: 0 });
});
