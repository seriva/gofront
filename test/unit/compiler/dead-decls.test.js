// GoFront test suite — the dead-declaration sweep in the JS bundle assembly
// drops top-level declarations that nothing references.  This file re-implements
// the sweep's analysis over a bundle's text (an independent checker built on the
// shared tokenizer) and asserts the four example release builds keep no
// unreferenced top-level declaration, plus the strconv-native boundary case.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { tokenize } from "../../../src/backend/shared/js-tokens.js";
import { compileDir, compileFiles } from "../../../src/compiler.js";
import { assert, assertEqual, ROOT, section, test } from "../helpers.js";

section("JS output — dead-declaration sweep");

// ── Independent checker ──────────────────────────────────────
// Re-derives which top-level declarations a bundle leaves unreferenced, using
// the shared tokenizer.  It mirrors the sweep's rules but is written from the
// plan's description so it can catch a sweep that drifts.

function isHelperName(name) {
	return /^__[^$]/.test(name);
}

function isDeclKw(value) {
	return value === "const" || value === "let" || value === "var";
}

// ── Token predicates ────────────────────────────────────────

function isStatementModifier(t) {
	return t.type === "kw" && (t.value === "export" || t.value === "async");
}

function isOpenBracket(t) {
	return (
		t.type === "op" && (t.value === "{" || t.value === "(" || t.value === "[")
	);
}

function isCloseBracket(t) {
	return (
		t.type === "op" && (t.value === "}" || t.value === ")" || t.value === "]")
	);
}

// Whether the `(` at `mt[i]` opens a call: the token before it is the callee.
function isCallParen(mt, i) {
	const t = mt[i];
	if (t.type !== "op" || t.value !== "(") return false;
	const prev = mt[i - 1];
	if (!prev) return false;
	if (prev.type === "ident") return true;
	if (prev.type === "kw")
		return (
			prev.value === "super" || prev.value === "this" || prev.value === "import"
		);
	return prev.type === "op" && (prev.value === ")" || prev.value === "]");
}

// Whether the template at `mt[i]` is tagged by the identifier before it.
function isTaggedTemplate(mt, i) {
	if (mt[i].type !== "template") return false;
	const prev = mt[i - 1];
	return Boolean(prev && prev.type === "ident");
}

// The index of the `{` that opens the body of the `class`/`function` expression
// at `mt[i]` — its heritage clause ends there — else `to`.
function expressionBodyIndex(mt, i, to) {
	let d = 0;
	for (let j = i + 1; j < to; j++) {
		const h = mt[j];
		if (h.type !== "op") continue;
		if (h.value === "(" || h.value === "[") d++;
		else if (h.value === ")" || h.value === "]") d--;
		else if (h.value === "{" && d === 0) return j;
	}
	return to;
}

// Whether tokens in [from, to) run code as a binding: a `new`, a call, or a
// tagged template.  A `function` body runs only when called (skipped); a
// `class` heritage clause evaluates when the class binds (scanned first).
function runsCode(mt, from, to) {
	let i = from;
	while (i < to) {
		const t = mt[i];
		if (t.type === "kw") {
			if (t.value === "new") return true;
			if (t.value === "function" || t.value === "class") {
				if (
					t.value === "class" &&
					runsCode(mt, i + 1, expressionBodyIndex(mt, i, to))
				)
					return true;
				i = skipBraced(mt, i, to);
				continue;
			}
		}
		if (isCallParen(mt, i) || isTaggedTemplate(mt, i)) return true;
		i++;
	}
	return false;
}

// Index just past the `}` closing the `function`/`class` expression at `mt[i]`.
function skipBraced(mt, i, to) {
	let d = 0;
	let sawBrace = false;
	for (; i < to; i++) {
		const t = mt[i];
		if (t.type !== "op") continue;
		if (isOpenBracket(t)) {
			d++;
			if (t.value === "{") sawBrace = true;
		} else if (isCloseBracket(t)) {
			d--;
			if (d === 0 && sawBrace) return i + 1;
		}
	}
	return to;
}

// Whether the `}` at `tokens[i]` closes a statement: the next meaningful token
// does not continue the expression and is not a `;` the statement still owns.
function braceEndsStatement(tokens, i) {
	let j = i + 1;
	while (
		j < tokens.length &&
		(tokens[j].type === "ws" || tokens[j].type === "comment")
	)
		j++;
	const next = j < tokens.length ? tokens[j] : null;
	if (!next) return true;
	if (next.type === "template") return false;
	if (next.type !== "op") return true;
	return (
		next.value !== "." &&
		next.value !== "?." &&
		next.value !== "(" &&
		next.value !== "[" &&
		next.value !== ";"
	);
}

// Whether the top-level statement that started at `a` ends at token `i`.
function statementEnds(tokens, i, depth, header) {
	const t = tokens[i];
	if (t.type !== "op") return false;
	if (t.value === ";") return depth === 0;
	if (t.value === "}")
		return depth === 1 && !header && braceEndsStatement(tokens, i);
	return false;
}

// Whether the token ends the const/let/var header: its first top-level `=`.
function endsVarHeader(t, depth, header) {
	return t.type === "op" && t.value === "=" && depth === 0 && header;
}

// Splits tokens into top-level statement ranges `{ a, b }` (inclusive indices),
// tracking brace/paren/bracket depth so a statement ends only at a top-level
// `;` or closing `}` that the next token does not continue.
function splitStatements(tokens) {
	const out = [];
	let a = 0;
	let depth = 0;
	let head = null;
	let header = false;
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.type === "ws" || t.type === "comment") continue;
		if (head === null) {
			if (isStatementModifier(t)) continue;
			head = t;
			header = t.type === "kw" && isDeclKw(t.value);
		}
		if (t.type === "op" && statementEnds(tokens, i, depth, header)) {
			out.push({ a, b: i });
			a = i + 1;
			head = null;
			header = false;
		} else if (endsVarHeader(t, depth, header)) {
			header = false;
		}
		if (isOpenBracket(t)) depth++;
		else if (isCloseBracket(t)) depth--;
	}
	if (a < tokens.length) out.push({ a, b: tokens.length - 1 });
	return out;
}

function classifyFunction(mt, i, exported) {
	let n = i + 1;
	if (mt[n] && mt[n].type === "op" && mt[n].value === "*") n++;
	const name = mt[n] && mt[n].type === "ident" ? mt[n].value : null;
	return name ? { kind: "function", names: [name], exported } : { kind: null };
}

function classifyClass(mt, i, exported) {
	const name = mt[i + 1] && mt[i + 1].type === "ident" ? mt[i + 1].value : null;
	if (!name) return { kind: null };
	return {
		kind: "class",
		names: [name],
		exported,
		runsInit: runsCode(mt, i + 1, expressionBodyIndex(mt, i + 1, mt.length)),
	};
}

// Scans a const/let/var declarator list: the bound names, the first `=`, and
// whether several declarators follow it.
function scanDeclarators(mt, i) {
	const names = [];
	let d = 0;
	let seenEq = false;
	let multi = false;
	let eq = -1;
	for (let j = i + 1; j < mt.length; j++) {
		const t = mt[j];
		if (t.type === "op") {
			if (t.value === "=" && d === 0 && !seenEq) {
				seenEq = true;
				eq = j;
			} else if (isOpenBracket(t)) d++;
			else if (isCloseBracket(t)) d--;
			else if (t.value === "," && d === 0 && seenEq) multi = true;
			continue;
		}
		if (!seenEq && d === 0 && t.type === "ident") names.push(t.value);
	}
	return { names, eq, multi };
}

function classifyVar(mt, i, exported) {
	const { names, eq, multi } = scanDeclarators(mt, i);
	if (names.length === 0) return { kind: null };
	return {
		kind: mt[i].value,
		names,
		exported,
		multi,
		runsInit: eq >= 0 ? runsCode(mt, eq + 1, mt.length) : false,
	};
}

// The declaration a statement heads: kind, bound names, exported, multi, and
// whether its initializer/heritage runs code at load.
function classify(mt) {
	let i = 0;
	let exported = false;
	while (
		mt[i] &&
		mt[i].type === "kw" &&
		(mt[i].value === "export" || mt[i].value === "async")
	) {
		if (mt[i].value === "export") exported = true;
		i++;
	}
	const head = mt[i];
	if (!head) return { kind: null };
	if (head.type === "kw" && head.value === "function")
		return classifyFunction(mt, i, exported);
	if (head.type === "kw" && head.value === "class")
		return classifyClass(mt, i, exported);
	if (head.type === "kw" && isDeclKw(head.value))
		return classifyVar(mt, i, exported);
	return { kind: null };
}

// The identifiers a statement reads.  A `.prop`/`?.prop` access and an
// object-literal key (`{ k:` / `, k:`) name a property, not a binding.
function refsOf(mt) {
	const refs = new Set();
	for (let i = 0; i < mt.length; i++) {
		const t = mt[i];
		if (t.type !== "ident") continue;
		const prev = mt[i - 1];
		const next = mt[i + 1];
		if (
			prev &&
			prev.type === "op" &&
			(prev.value === "." || prev.value === "?.")
		)
			continue;
		if (
			next &&
			next.type === "op" &&
			next.value === ":" &&
			prev &&
			prev.type === "op" &&
			(prev.value === "{" || prev.value === ",")
		)
			continue;
		refs.add(t.value);
	}
	return refs;
}

// Seeds the live set: the names non-declaration statements read, the names
// running initializers read, and exported declaration names.  A runtime helper
// declaration does not seed its initializer's names: the sweep drops an
// unreferenced one whatever its initializer, and a kept helper seeds its names
// through the fixpoint.
function seedLive(stmts) {
	const live = new Set();
	for (const s of stmts) {
		if (!s.decl.kind) for (const r of s.refs) live.add(r);
	}
	for (const s of stmts) {
		if (s.decl.kind && s.decl.runsInit && !s.decl.names.some(isHelperName))
			for (const r of s.refs) live.add(r);
		if (s.decl.kind && s.decl.exported)
			for (const n of s.decl.names) live.add(n);
	}
	return live;
}

// Runs the liveness fixpoint over the statements.
function runFixpoint(stmts, live) {
	let changed = true;
	while (changed) {
		changed = false;
		for (const s of stmts) {
			if (!s.decl.kind || s.keep) continue;
			if (s.decl.names.some((n) => live.has(n))) {
				s.keep = true;
				for (const r of s.refs) {
					if (!live.has(r)) {
						live.add(r);
						changed = true;
					}
				}
			}
		}
	}
}

// The names of declarations the sweep may remove: a function, or a
// const/let/var/class whose initializer runs no code, that nothing references.
// A runtime helper declaration is removable whatever its initializer: the
// compiler writes it, so an unreferenced one runs nothing for anyone.
function removableNames(stmts) {
	const out = [];
	for (const s of stmts) {
		const d = s.decl;
		if (!d.kind || d.exported || d.multi || s.keep) continue;
		if (!d.names.some(isHelperName) && d.runsInit) continue;
		for (const n of d.names) out.push(n);
	}
	return out;
}

// Returns the names of top-level declarations that are removable (a function,
// a const/let/var/class whose initializer runs no code, or a runtime helper
// whatever its initializer) and that nothing references.  Exported names,
// multi-declarator declarations and non-declaration statements are kept.
function unreferencedDeclarations(js) {
	const tokens = tokenize(js);
	const stmts = [];
	for (const { a, b } of splitStatements(tokens)) {
		const meaningful = tokens
			.slice(a, b + 1)
			.filter((t) => t.type !== "ws" && t.type !== "comment");
		if (meaningful.length === 0) continue;
		stmts.push({ decl: classify(meaningful), refs: refsOf(meaningful) });
	}
	const live = seedLive(stmts);
	runFixpoint(stmts, live);
	return removableNames(stmts);
}

// ── Checker self-tests ───────────────────────────────────────

test("the checker finds dead functions and constants but keeps live ones", () => {
	const js = [
		"function alpha() { return 1; }",
		"function beta() { return 2; }",
		"const gamma = alpha();",
		"const delta = 5;",
		"let eps = 1;",
		"eps;",
	].join("\n");
	assertEqual(unreferencedDeclarations(js).join(","), "beta,delta");
});

test("the checker ignores property accesses and object-literal keys", () => {
	const js = [
		"function dead() { return 1; }",
		"const config = { dead: 1 };",
		"config.dead;",
	].join("\n");
	// `dead` is only ever named as an object key and a `.dead` property, so the
	// function is still unreferenced.  `config` is read by `config.dead;`.
	assertEqual(unreferencedDeclarations(js).join(","), "dead");
});

test("the checker keeps a declaration whose initializer runs code", () => {
	const js = ["function side() { return 1; }", "const eager = side();"].join(
		"\n",
	);
	// `eager`'s initializer calls `side()`, so it runs at load and `side` is live.
	assertEqual(unreferencedDeclarations(js).join(","), "");
});

// ── Example release builds ───────────────────────────────────

const EXAMPLES = ["simple", "gom", "preact", "templ"];

for (const name of EXAMPLES) {
	test(`example/${name} release bundle keeps no unreferenced declaration`, () => {
		const res = compileDir(resolve(ROOT, "example", name, "src"));
		assert(res.js !== null, `example/${name} failed to compile`);
		const dead = unreferencedDeclarations(res.js);
		assertEqual(
			dead.join(","),
			"",
			`example/${name} leaves unreferenced declarations: ${dead.join(", ")}`,
		);
	});
}

test('fmt.Println("x") keeps no unreferenced declaration', () => {
	const dir = mkdtempSync(resolve(tmpdir(), "gofront-dead-"));
	try {
		const goPath = resolve(dir, "main.go");
		writeFileSync(
			goPath,
			`package main

import "fmt"

func main() {
	fmt.Println("x")
}
`,
		);
		const res = compileFiles([goPath]);
		assert(res.js !== null, 'fmt.Println("x") failed to compile');
		const dead = unreferencedDeclarations(res.js);
		assertEqual(dead.join(","), "", `unreferenced: ${dead.join(", ")}`);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ── Native boundary ──────────────────────────────────────────

test("a native that replaces every call drops the Go body", () => {
	const dir = mkdtempSync(resolve(tmpdir(), "gofront-native-"));
	try {
		const goPath = resolve(dir, "main.go");
		writeFileSync(
			goPath,
			`package main

import "fmt"

func main() {
	fmt.Println(1.5)
}
`,
		);
		const on = compileFiles([goPath], { natives: true });
		const off = compileFiles([goPath], { natives: false });
		assert(
			!on.js.includes("shortest$$strconv"),
			"natives on should drop the unreferenced strconv body",
		);
		assert(
			off.js.includes("shortest$$strconv"),
			"natives off should keep the strconv body the call needs",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("capitalized unreferenced stdlib native bodies are dropped while entry exports survive", () => {
	const dir = mkdtempSync(resolve(tmpdir(), "gofront-cap-"));
	try {
		const mainPath = resolve(dir, "main.go");
		writeFileSync(
			mainPath,
			`package main

import "fmt"

func main() {
	fmt.Println("x")
}
`,
		);
		const res = compileFiles([mainPath], { natives: true });
		assert(res.js !== null, "main.go failed to compile");
		for (const fn of [
			"Itoa$$strconv",
			"FormatInt$$strconv",
			"RuneCountInString$$unicode$utf8",
		]) {
			assert(
				!res.js.includes(`function ${fn}(`),
				`expected ${fn} to be swept from fmt.Println("x")`,
			);
		}

		const libPath = resolve(dir, "lib.go");
		writeFileSync(
			libPath,
			`package mylib

import "strconv"

func Public(n int) string {
	return strconv.Itoa(n)
}
`,
		);
		const lib = compileFiles([libPath], { natives: true });
		assert(lib.js !== null, "lib.go failed to compile");
		assert(
			lib.js.includes("function Public("),
			"entry package exported function should survive",
		);
		assert(
			!lib.js.includes("function Itoa$$strconv("),
			"unreferenced capitalized stdlib body should be swept",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
