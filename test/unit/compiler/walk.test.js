// test/unit/compiler/walk.test.js
// Unit tests for the shared AST traversal in src/lower/walk.js: fast child
// iteration (forEachChild/someChild), slot rewriting (mapChildren), and the
// cloneAst plain-object fast path.  The fast path is checked against
// `refCloneAst` below — a reference implementation of the descriptor-based
// algorithm the plain-object fast path replaces, kept here so a change to the
// fast path is caught by deep-equality, not just by the suite passing.

import assert from "node:assert";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Lexer } from "../../../src/lexer/lexer.js";
import { TemplLexer } from "../../../src/lexer/templ-lexer.js";
import { T, Token } from "../../../src/lexer/tokens.js";
import {
	cloneAst,
	forEachChild,
	mapChildren,
	someChild,
} from "../../../src/lower/walk.js";
import { Parser } from "../../../src/parser/index.js";
import { TemplParser } from "../../../src/parser/templ.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { ROOT, section, test } from "../helpers.js";

// ── Helpers ──────────────────────────────────────────────────

function parseGoSource(source, file) {
	return new Parser(new Lexer(source, file).tokenize(), file, source).parse();
}

function parseChecked(source) {
	const ast = parseGoSource(`package main\n${source}`, "test.go");
	new TypeChecker().check(ast);
	return ast;
}

// Every object in the tree (nodes and lists), in traversal order.  Cycle-
// safe: a node already on the current path is not revisited (the parser makes
// a single named return's `_namedReturns[0].type` point back at the return
// type itself).
function collectObjects(root, out = [], onPath = new Set()) {
	if (!root || typeof root !== "object" || onPath.has(root)) return out;
	onPath.add(root);
	if (Array.isArray(root)) {
		for (const n of root) collectObjects(n, out, onPath);
		onPath.delete(root);
		return out;
	}
	out.push(root);
	for (const k of Object.keys(root)) collectObjects(root[k], out, onPath);
	onPath.delete(root);
	return out;
}

// Walks `orig` and `copy` in lockstep, calling `fn(origNode, copyNode)` for
// every node pair.  Assumes the two trees have the same shape; cycle-safe.
function zipNodes(a, b, fn, onPath = new Set()) {
	if (!a || typeof a !== "object" || onPath.has(a)) return;
	onPath.add(a);
	if (Array.isArray(a)) {
		a.forEach((n, i) => {
			zipNodes(n, b[i], fn, onPath);
		});
		onPath.delete(a);
		return;
	}
	fn(a, b);
	for (const k of Object.keys(a)) zipNodes(a[k], b[k], fn, onPath);
	onPath.delete(a);
}

// ── Reference cloneAst (the algorithm the fast path replaces) ──

// Built-in objects with internal state that a property copy would lose.
const REF_OPAQUE = [
	Error,
	Map,
	Set,
	WeakMap,
	WeakSet,
	RegExp,
	Date,
	ArrayBuffer,
];
const REF_STRUCTURAL_SIDE_KEYS = new Set([
	"_namedReturns",
	"_complexInit",
	"_complexIncDec",
]);

function refIsOpaque(value) {
	return (
		ArrayBuffer.isView(value) || REF_OPAQUE.some((c) => value instanceof c)
	);
}

function refCloneAst(node, { cloneSide = false } = {}, seen = new Map()) {
	if (!node || typeof node !== "object") return node;
	const prev = seen.get(node);
	if (prev) return prev;
	const isArray = Array.isArray(node);
	if (!isArray && refIsOpaque(node)) return node;
	const copy = isArray ? [] : Object.create(Object.getPrototypeOf(node));
	seen.set(node, copy);
	if (isArray) {
		for (const n of node) copy.push(refCloneAst(n, { cloneSide }, seen));
		return copy;
	}
	for (const k of Object.getOwnPropertyNames(node)) {
		const d = Object.getOwnPropertyDescriptor(node, k);
		const v =
			k.charCodeAt(0) === 95 && !cloneSide && !REF_STRUCTURAL_SIDE_KEYS.has(k)
				? d.value
				: refCloneAst(d.value, { cloneSide }, seen);
		if (d.enumerable) copy[k] = v;
		else
			Object.defineProperty(copy, k, {
				value: v,
				enumerable: false,
				writable: true,
				configurable: true,
			});
	}
	return copy;
}

// ── forEachChild / someChild ─────────────────────────────────

section("walk — child iteration matches Object.keys minus `_` keys");

test("walk/forEachChild: same children in the same order as Object.keys minus `_` keys on parsed stdlib ASTs", () => {
	for (const rel of [
		"stdlib/strings/strings.go",
		"stdlib/slices/slices.go",
		"stdlib/fmt/print.go",
	]) {
		const source = readFileSync(join(ROOT, rel), "utf8");
		const ast = parseGoSource(source, rel);
		for (const node of collectObjects(ast)) {
			const keys = Object.keys(node).filter((k) => k.charCodeAt(0) !== 95);
			const seen = [];
			forEachChild(node, (child) => seen.push(child));
			assert.deepStrictEqual(
				seen,
				keys.map((k) => node[k]),
				`${rel}: children of ${node.kind ?? "node"}`,
			);
			// someChild decides over the same key set.
			const pred = (child) => child?.kind === "FuncDecl";
			assert.strictEqual(
				someChild(node, pred),
				keys.some((k) => pred(node[k])),
				`${rel}: someChild of ${node.kind ?? "node"}`,
			);
		}
	}
});

// ── mapChildren ──────────────────────────────────────────────

section("walk — mapChildren");

test("walk/mapChildren: replaces only changed slots and skips `_` keys", () => {
	const side = { kind: "TypeRef" };
	const node = {
		kind: "BinExpr",
		op: "+",
		left: { kind: "Ident", name: "a" },
		right: { kind: "Ident", name: "b" },
		_type: side,
	};
	const left = node.left;
	const right = node.right;

	// An unchanged visit assigns nothing and keeps slot identity.  `kind` and
	// `op` are ordinary (non-`_`) properties, so they are visited too.
	const visited = [];
	mapChildren(node, (child) => {
		visited.push(child);
		return child;
	});
	assert.deepStrictEqual(visited, [node.kind, node.op, left, right]); // `_type` never visited
	assert.strictEqual(node.left, left);
	assert.strictEqual(node.right, right);
	assert.strictEqual(node._type, side);

	// A replacement is assigned in its parent's slot; untouched slots keep
	// their value and `_` keys stay out of the visit entirely.
	const repl = { kind: "Ident", name: "z" };
	const touched = [];
	mapChildren(node, (child) => {
		touched.push(child);
		return child?.name === "a" ? repl : child;
	});
	assert.deepStrictEqual(touched, [node.kind, node.op, left, right]);
	assert.strictEqual(node.left, repl);
	assert.strictEqual(node.right, right);
	assert.strictEqual(node._type, side);
});

// ── cloneAst ─────────────────────────────────────────────────

section("walk — cloneAst");

test("walk/cloneAst: deep-equals the reference clone on parsed + checked ASTs", () => {
	const ast = parseChecked(`
type Point struct{ X, Y int }
func (p Point) sum() int { return p.X + p.Y }
func two() (a int, b int) { return 1, 2 }
func main() {
	p := Point{X: 1, Y: 2}
	x, y := two()
	_ = p.sum() + x + y
	m := map[string]int{"a": 1}
	for k, v := range m { _ = k + v }
	s := "hi" + s
	_ = s
}`);
	const copy = cloneAst(ast);
	assert.notStrictEqual(copy, ast);
	assert.deepStrictEqual(copy, refCloneAst(ast));
});

test("walk/cloneAst: preserves shared-node identity", () => {
	const shared = { kind: "Ident", name: "x" };
	const root = { kind: "BinExpr", left: shared, right: shared };
	const copy = cloneAst(root);
	assert.strictEqual(copy.left, copy.right);
	assert.notStrictEqual(copy.left, shared);
});

test("walk/cloneAst: shares `_type` by reference and clones `_namedReturns`", () => {
	const ast = parseChecked(`
func two() (a int, b int) { return 1, 2 }
func main() { x := "hi"; _ = x }
`);
	// The checker keeps its types in `Info`, not on nodes; side-table `_type`
	// keys on nodes come from lowering synthetics (receiver and function
	// idents).  Annotate two nodes the way they do, then verify every
	// annotated `_type` is shared by reference through the clone.
	const shared = { kind: "named", name: "int" };
	let annotated = 0;
	zipNodes(ast, ast, (node) => {
		if (node.kind === "FuncDecl" || node.kind === "BasicLit") {
			node._type = shared;
			annotated++;
		}
	});
	assert.ok(annotated >= 2, `expected nodes to annotate, saw ${annotated}`);

	const copy = cloneAst(ast);

	// Every side-table `_type` is shared by reference.
	let typed = 0;
	zipNodes(ast, copy, (orig, cloned) => {
		if ("_type" in orig) {
			typed++;
			assert.strictEqual(cloned._type, orig._type);
		}
	});
	assert.strictEqual(
		typed,
		annotated,
		`expected ${annotated} nodes with _type, saw ${typed}`,
	);

	// `_namedReturns` is structural: cloned, deep-equal, not shared — and the
	// type nodes it references are cloned too.
	const decl = ast.decls.find((d) => d.kind === "FuncDecl" && d.name === "two");
	const clonedDecl = copy.decls.find(
		(d) => d.kind === "FuncDecl" && d.name === "two",
	);
	assert.notStrictEqual(
		clonedDecl.returnType._namedReturns,
		decl.returnType._namedReturns,
	);
	assert.deepStrictEqual(
		clonedDecl.returnType._namedReturns,
		decl.returnType._namedReturns,
	);
	assert.notStrictEqual(
		clonedDecl.returnType._namedReturns[0].type,
		decl.returnType._namedReturns[0].type,
	);
});

test("walk/cloneAst: clones `_complexInit` and `_complexIncDec` structurally", () => {
	const ast = parseChecked(`
const k = 1 + 0.01i
func main() {
	var c complex64 = k
	_ = c
	var d complex128 = 1i
	d++
	_ = d
}
`);
	const copy = cloneAst(ast);

	// A named complex constant's initializer hangs off its use Ident as a
	// side key holding AST, so the copy owns a clone of it: the remapped
	// Info tables (mergeFrom / cloneWithRemap) key every cloned node, and a
	// shared pointer would leave the clone answering nothing.
	let initUses = 0;
	zipNodes(ast, copy, (orig, cloned) => {
		if (orig._complexInit) {
			initUses++;
			assert.notStrictEqual(cloned._complexInit, orig._complexInit);
			assert.deepStrictEqual(cloned._complexInit, orig._complexInit);
		}
	});
	assert.ok(initUses >= 1, `expected a _complexInit use, saw ${initUses}`);

	// Complex `x++` carries the synthetic AssignStmt it runs as; the copy owns
	// clones of its LHS ident and `1` literal too.
	let incDecs = 0;
	zipNodes(ast, copy, (orig, cloned) => {
		if (orig._complexIncDec) {
			incDecs++;
			assert.notStrictEqual(cloned._complexIncDec, orig._complexIncDec);
			assert.deepStrictEqual(cloned._complexIncDec, orig._complexIncDec);
			assert.notStrictEqual(
				cloned._complexIncDec.lhs[0],
				orig._complexIncDec.lhs[0],
			);
			assert.notStrictEqual(
				cloned._complexIncDec.rhs[0],
				orig._complexIncDec.rhs[0],
			);
		}
	});
	assert.ok(incDecs >= 1, `expected a _complexIncDec, saw ${incDecs}`);
});

test("walk/cloneAst: copies token and templ nodes with prototype and hidden keys", () => {
	// A class instance keeps its prototype and its own enumerable keys.
	const tok = new Token(T.IDENT, "hello", 3, 7);
	const copyTok = cloneAst(tok);
	assert.ok(copyTok instanceof Token);
	assert.notStrictEqual(copyTok, tok);
	assert.deepStrictEqual({ ...copyTok }, { ...tok });

	// A parsed .templ node keeps parsed Go on non-enumerable keys (`expr`).
	const source = `package main
templ Hello(name string) {
	<div>{ name }</div>
}`;
	const templAst = new TemplParser(
		new TemplLexer(source).tokenize(),
		"hello.templ",
		source,
	).parse();
	const copy = cloneAst(templAst);
	assert.deepStrictEqual(copy, refCloneAst(templAst));

	// Hidden keys survive, stay hidden, and hold a clone (for AST values).
	let hidden = 0;
	zipNodes(templAst, copy, (orig, cloned) => {
		for (const k of Object.getOwnPropertyNames(orig)) {
			const d = Object.getOwnPropertyDescriptor(orig, k);
			if (d.enumerable) continue;
			hidden++;
			const cd = Object.getOwnPropertyDescriptor(cloned, k);
			assert.ok(cd, `hidden key "${k}" missing on the copy`);
			assert.strictEqual(cd.enumerable, false);
			if (d.value && typeof d.value === "object" && d.value.kind)
				assert.notStrictEqual(cd.value, d.value);
		}
	});
	assert.ok(hidden >= 1, `expected hidden templ keys, saw ${hidden}`);
});
