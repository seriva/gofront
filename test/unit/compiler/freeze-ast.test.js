// GoFront test suite — GOFRONT_FREEZE_AST=1 deep-freeze guard: parsed nodes,
// non-enumerable templ keys and Tokens freeze; cycles, embed bytes and opaque
// built-ins survive; the flag makes compileFiles/compileWasm throw on checker
// AST mutation, and unset leaves ASTs unfrozen.

import { join } from "node:path";
import { compileFiles, compileWasm, freezeAst } from "../../../src/compiler.js";
import { TemplLexer } from "../../../src/lexer/templ-lexer.js";
import { T, Token } from "../../../src/lexer/tokens.js";
import { TemplParser } from "../../../src/parser/templ.js";
import {
	assert,
	assertEqual,
	Lexer,
	Parser,
	section,
	test,
	withTempDir,
} from "../helpers.js";

function parseGo(source, file = "main.go") {
	return new Parser(new Lexer(source, file).tokenize(), file, source).parse();
}

// A program the checker annotates (`._decl`, `._type`, …) on every compile.
const PROGRAM = `package main

func add(a int, b int) int { return a + b }

func main() { add(1, 2) }
`;

// Runs `fn` and asserts it threw a TypeError (a frozen-object write), naming
// `what` in the failure.
function expectFreezeThrow(fn, what) {
	let err = null;
	try {
		fn();
	} catch (e) {
		err = e;
	}
	assert(err, `${what}: expected a throw, got none`);
	assert(err instanceof TypeError, `${what}: expected TypeError, got ${err}`);
}

// ── freezeAst ────────────────────────────────────────────────

section("freezeAst — parsed nodes, arrays and Tokens");

test("freezes parsed nodes and child arrays; writes throw", () => {
	const program = parseGo(PROGRAM);
	freezeAst(program);
	assert(Object.isFrozen(program), "the program is frozen");
	assert(Object.isFrozen(program.decls), "the decls array is frozen");
	const fn = program.decls.find((d) => d.kind === "FuncDecl");
	assert(fn, "the program has a FuncDecl");
	assert(Object.isFrozen(fn), "the FuncDecl is frozen");
	expectFreezeThrow(() => {
		fn.name = "sub";
	}, "writing a frozen node property");
	expectFreezeThrow(() => {
		program.decls.push(fn);
	}, "pushing onto a frozen array");
});

test("freezes Token instances; writes throw", () => {
	const tok = new Token(T.IDENT, "x", 1, 2);
	freezeAst(tok);
	assert(Object.isFrozen(tok), "the Token is frozen");
	expectFreezeThrow(() => {
		tok.value = "y";
	}, "writing a frozen Token");
});

section("freezeAst — templ hidden keys");

test("freezes non-enumerable templ keys; writes throw", () => {
	const source = `package main

templ Page(name string) {
	<p>Hello, { name }!</p>
	@templ.Raw(name)
}
`;
	const ast = new TemplParser(
		new TemplLexer(source, "page.templ").tokenize(),
		"page.templ",
		source,
	).parse();
	freezeAst(ast);

	let component = null;
	const walk = (node) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const child of node) walk(child);
			return;
		}
		if (node.kind === "TemplComponent" && "raw" in node) component = node;
		for (const key of Object.getOwnPropertyNames(node)) {
			if (!key.startsWith("_")) walk(node[key]);
		}
	};
	walk(ast);
	assert(component, "the AST has a @templ.Raw component");
	assert(Object.isFrozen(component), "the TemplComponent is frozen");
	assert(Object.isFrozen(component.tokens), "its token array is frozen");
	// `raw` and `expr` are non-enumerable; freezing the node blocks both.
	const exprDesc = Object.getOwnPropertyDescriptor(component, "expr");
	assert(exprDesc && !exprDesc.enumerable, "`expr` stays non-enumerable");
	expectFreezeThrow(() => {
		component.raw = false;
	}, "writing the hidden `raw` key");
	expectFreezeThrow(() => {
		component.expr = null;
	}, "writing the hidden `expr` key");
});

section("freezeAst — hazards");

test("cycles do not crash", () => {
	const node = { kind: "Cycle" };
	node.self = node;
	node.list = [node];
	freezeAst(node);
	assert(Object.isFrozen(node), "the cyclic node is frozen");
	assert(Object.isFrozen(node.list), "its array is frozen");
});

test("Uint8Array embed bytes and opaque built-ins do not crash", () => {
	const directive = {
		patterns: ["f.txt"],
		_embedFiles: [{ path: "f.txt", bytes: new Uint8Array([1, 2, 3, 4]) }],
	};
	const node = {
		kind: "VarDecl",
		decls: [{ _embeds: [directive] }],
		view: new Uint8Array(4),
		map: new Map(),
		set: new Set(),
		re: /x/g,
		date: new Date(0),
		err: new Error("boom"),
	};
	freezeAst(node);
	assert(Object.isFrozen(node), "the node itself is frozen");
	assert(!Object.isFrozen(node.view), "a Uint8Array view is left alone");
	assert(!Object.isFrozen(node.map), "a Map is left alone");
	assert(!Object.isFrozen(node.set), "a Set is left alone");
	assert(!Object.isFrozen(node.re), "a RegExp is left alone");
	assert(!Object.isFrozen(node.date), "a Date is left alone");
	assert(!Object.isFrozen(node.err), "an Error is left alone");
	node.map.set("k", 1);
	assertEqual(node.map.get("k"), 1);
});

test("_-prefixed side-table values stay mutable (shared type singletons)", () => {
	const shared = { kind: "named", name: "int" };
	const node = { kind: "Ident", _type: shared };
	freezeAst(node);
	assert(Object.isFrozen(node), "the node itself is frozen");
	assert(!Object.isFrozen(shared), "the side-table value stays mutable");
	expectFreezeThrow(() => {
		node._type = shared;
	}, "writing a `_` key on a frozen node");
});

// ── GOFRONT_FREEZE_AST=1 integration ─────────────────────────

section("GOFRONT_FREEZE_AST=1 — compileFiles and compileWasm");

test("compileFiles throws on checker AST mutation when the flag is set", () => {
	withTempDir({ "main.go": PROGRAM }, (dir) => {
		process.env.GOFRONT_FREEZE_AST = "1";
		try {
			expectFreezeThrow(
				() => compileFiles([join(dir, "main.go")]),
				"compileFiles under GOFRONT_FREEZE_AST=1",
			);
		} finally {
			delete process.env.GOFRONT_FREEZE_AST;
		}
	});
});

test("compileWasm throws on checker AST mutation when the flag is set", () => {
	process.env.GOFRONT_FREEZE_AST = "1";
	try {
		expectFreezeThrow(
			() => compileWasm(PROGRAM),
			"compileWasm under GOFRONT_FREEZE_AST=1",
		);
	} finally {
		delete process.env.GOFRONT_FREEZE_AST;
	}
});

test("flag unset leaves ASTs unfrozen", () => {
	// The same source that throws under `=1` compiles cleanly with the flag
	// unset: had the guard run, the checker's annotation writes would have
	// thrown instead.
	withTempDir({ "main.go": PROGRAM }, (dir) => {
		delete process.env.GOFRONT_FREEZE_AST;
		const res = compileFiles([join(dir, "main.go")]);
		assert(res.js, "the program compiles with the flag unset");
	});
});
