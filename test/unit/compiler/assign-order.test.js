// test/unit/compiler/assign-order.test.js
// Unit tests for the shared left-hand operand rule.

import assert from "node:assert";
import { Lexer } from "../../../src/lexer/lexer.js";
import {
	bindLhsOperands,
	expandPromotedLhs,
	lhsOperandBinds,
} from "../../../src/lower/index.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { test } from "../helpers.js";

function firstAssign(body) {
	const source = `package main\n\ntype A struct{ A [2]int }\n\nfunc f() int { return 1 }\n\nfunc main() {\n${body}\n}\n`;
	const tokens = new Lexer(source, "test.go").tokenize();
	const ast = new Parser(tokens, "test.go", source).parse();
	const checker = new TypeChecker();
	checker.check(ast);
	const main = ast.decls.find((d) => d.name === "main");
	const stmts = main.body.stmts ?? main.body.body ?? main.body;
	const stmt = stmts
		.filter((s) => s.kind === "AssignStmt" && s.op === "=")
		.at(-1);
	return { stmt, checker };
}

function binds(body, opts = {}) {
	const { stmt, checker } = firstAssign(body);
	const info = checker.info;
	const isConst = (n) =>
		n.kind === "BasicLit" || info.typeOf(n)?.kind === "untyped";
	const isAggregate = (n) =>
		info.typeOf(n)?.kind === "struct" ||
		info.typeOf(n)?.kind === "array" ||
		info.typeOf(n)?.underlying?.kind === "struct";
	return lhsOperandBinds(
		stmt.lhs,
		stmt.rhs,
		{ isConst, isAggregate, ...opts },
		info,
	);
}

const slotNames = (b) => b.map(({ node, key }) => `${node.kind}.${key}`);

test("assign-order: i, xs[i] = 1, 5 binds the index target's index", () => {
	const b = binds("i := 0\nxs := []int{0, 0}\ni, xs[i] = 1, 5");
	assert.deepStrictEqual(slotNames(b), ["IndexExpr.index"]);
	assert.strictEqual(b[0].node.index.name, "i");
});

test("assign-order: p, *p = &b, 0 binds the dereference operand", () => {
	const b = binds("a, b := 1, 2\np := &a\np, *p = &b, 0");
	assert.deepStrictEqual(slotNames(b), ["UnaryExpr.operand"]);
	assert.strictEqual(b[0].node.operand.name, "p");
});

test("assign-order: a call orders every non-constant operand", () => {
	const b = binds("var arr [3]int\ni, x := 0, 0\narr[i], x = f(), 5");
	assert.deepStrictEqual(slotNames(b), ["IndexExpr.index"]);
});

test("assign-order: callOnly leaves plain variables unbound", () => {
	const b = binds("var arr [3]int\ni, x := 0, 0\narr[i], x = f(), 5", {
		callOnly: true,
	});
	assert.deepStrictEqual(b, []);
});

test("assign-order: a struct base is descended into, not bound", () => {
	const b = binds("ps := []A{{}}\nn, k, x := 0, 0, 0\nps[n].A[k], x = f(), 5");
	const names = b.map(
		({ node, key }) => `${node.kind}.${key}:${node[key].name}`,
	);
	assert.deepStrictEqual(names, [
		"IndexExpr.expr:ps",
		"IndexExpr.index:n",
		"IndexExpr.index:k",
	]);
});

test("assign-order: a dereference of an assigned field binds the field", () => {
	const b = binds(
		"a, c := 1, 2\ntype SP struct{ P *int }\nsp := SP{P: &a}\nsp.P, *sp.P = &c, 99",
	);
	assert.deepStrictEqual(slotNames(b), ["UnaryExpr.operand"]);
});

test("assign-order: a dereference of an assigned element binds the element", () => {
	const b = binds("a, c := 1, 2\nxs := []*int{&a}\nxs[0], *xs[0] = &c, 99");
	assert.deepStrictEqual(slotNames(b), ["UnaryExpr.operand"]);
});

test("assign-order: callOnly still binds an operand that reads an assigned element", () => {
	const b = binds("a, c := 1, 2\nxs := []*int{&a}\nxs[0], *xs[0] = &c, 99", {
		callOnly: true,
	});
	assert.deepStrictEqual(slotNames(b), ["UnaryExpr.operand"]);
});

test("assign-order: swapping elements binds nothing", () => {
	const b = binds(
		"xs := []int{1, 2}\ni, j := 0, 1\nxs[i], xs[j] = xs[j], xs[i]",
	);
	assert.deepStrictEqual(b, []);
});

test("assign-order: a single target binds nothing", () => {
	const b = binds("xs := []int{1, 2}\nxs[xs[0]] = 5", { single: true });
	assert.deepStrictEqual(b, []);
});

test("assign-order: descendChains descends through non-mentioned pointer chains", () => {
	const b = binds(
		"type S struct{ P *S; X int }\nvar ps *S\nvar x int\nps.P.X, x = f(), 5",
		{ descendChains: true },
	);
	assert.deepStrictEqual(
		b.map(({ node, key }) => `${node.kind}.${key}:${node[key].name}`),
		["SelectorExpr.expr:ps"],
	);
	const b2 = binds("var pp **int\nvar x int\n**pp, x = f(), 5", {
		descendChains: true,
	});
	assert.deepStrictEqual(
		b2.map(({ node, key }) => `${node.kind}.${key}:${node[key].name}`),
		["UnaryExpr.operand:pp"],
	);
});

test("assign-order: descendChains still binds an operand that reads an assigned field", () => {
	const b = binds(
		"a, c := 1, 2\ntype SP struct{ P *int }\nsp := SP{P: &a}\nsp.P, *sp.P = &c, f()",
		{ descendChains: true },
	);
	assert.deepStrictEqual(slotNames(b), ["UnaryExpr.operand"]);
});

test("assign-order: parenthesized LHS targets are tracked for aliasing", () => {
	const b = binds(
		"a, c := 1, 2\ntype SP struct{ P *int }\nsp := SP{P: &a}\n(sp.P), *(sp.P) = &c, 99",
		{ descendChains: true },
	);
	assert.deepStrictEqual(slotNames(b), ["UnaryExpr.operand"]);
});

test("assign-order: deref and aggregate writes alias field, index, and promoted operands", () => {
	const dsa = binds(
		"type Sub struct{ X int }\ntype SP2 struct{ P *Sub }\nvar p *SP2\nvar nw *Sub\n*p, p.P.X = SP2{P: nw}, f()",
		{ descendChains: true },
	);
	assert.deepStrictEqual(
		dsa.map(({ node, key }) => `${node.kind}.${key}:${node[key].kind}`),
		["UnaryExpr.operand:Ident", "SelectorExpr.expr:SelectorExpr"],
	);

	const dsaNoCall = binds(
		"type Sub struct{ X int }\ntype SP2 struct{ P *Sub }\nvar p *SP2\nvar nw *Sub\n*p, p.P.X = SP2{P: nw}, 7",
	);
	assert.deepStrictEqual(slotNames(dsaNoCall), ["SelectorExpr.expr"]);

	const dsp = binds(
		"type SP struct{ P *int }\nvar sp *SP\nvar b int\n*sp, *sp.P = SP{P: &b}, 7",
	);
	assert.deepStrictEqual(slotNames(dsp), ["UnaryExpr.operand"]);

	const emb = binds(
		"type Sub struct{ X int }\ntype Inner struct{ PSub *Sub }\ntype Outer struct{ *Inner }\nvar o *Outer\nvar nw *Sub\no.Inner, o.PSub.X = &Inner{PSub: nw}, f()",
		{ descendChains: true },
	);
	assert.deepStrictEqual(
		emb.map(({ node, key }) => `${node.kind}.${key}:${node[key].kind}`),
		["SelectorExpr.expr:Ident", "SelectorExpr.expr:SelectorExpr"],
	);

	const agg = binds(
		"type Sub struct{ X int }\ntype S struct{ P *Sub }\nvar s S\nvar p *S\nvar nw *Sub\ns, p.P.X = S{P: nw}, 7",
	);
	assert.deepStrictEqual(slotNames(agg), ["SelectorExpr.expr"]);

	const parr = binds(
		"var pArr *[2]int\nvar xs []int\nvar x int\npArr[xs[0]], x = f(), 1",
	);
	assert.deepStrictEqual(
		parr.map(({ node, key }) => `${node.kind}.${key}:${node[key].kind}`),
		["IndexExpr.expr:UnaryExpr", "IndexExpr.index:IndexExpr"],
	);
});

test("assign-order: callOnly binds operands with non-const && or ||", () => {
	const sc = binds(
		"m := map[bool]int{}\nvar xs []int\ncond := false\nvar k int\nm[cond && xs[0] > 0], k = f(), 1",
		{ callOnly: true },
	);
	assert.deepStrictEqual(
		sc.map(({ node, key }) => `${node.kind}.${key}:${node[key].kind}`),
		["IndexExpr.index:BinaryExpr"],
	);

	const scOr = binds(
		"m := map[bool]int{}\nvar xs []int\ncond := true\nvar k int\nm[cond || xs[0] > 0], k = f(), 1",
		{ callOnly: true },
	);
	assert.deepStrictEqual(
		scOr.map(({ node, key }) => `${node.kind}.${key}:${node[key].kind}`),
		["IndexExpr.index:BinaryExpr"],
	);

	const constSc = binds(
		"m := map[bool]int{}\nvar k int\nm[true && false], k = f(), 1",
		{ callOnly: true },
	);
	assert.deepStrictEqual(constSc, []);

	const bothSc = binds(
		"m := map[bool]int{}\nvar xs []int\ncond, cond2 := false, false\nvar b bool\nm[cond && xs[0] > 0], b = 1, cond2 && xs[0] > 0",
	);
	assert.deepStrictEqual(
		bothSc.map(({ node, key }) => `${node.kind}.${key}:${node[key].kind}`),
		["IndexExpr.expr:Ident", "IndexExpr.index:BinaryExpr"],
	);
});

function selectorChain(node) {
	const parts = [];
	for (let cur = node; cur; ) {
		if (cur.kind === "SelectorExpr") {
			parts.push(cur.field);
			cur = cur.expr;
		} else if (cur.kind === "IndexExpr") {
			parts.push(`[${cur.index.value ?? cur.index.name}]`);
			cur = cur.expr;
		} else if (cur.kind === "UnaryExpr") {
			parts.push(`(${cur.op})`);
			cur = cur.operand;
		} else if (cur.kind === "ParenExpr") {
			parts.push("()");
			cur = cur.expr;
		} else if (cur.kind === "Ident") {
			parts.push(cur.name);
			break;
		} else {
			parts.push(cur.kind);
			break;
		}
	}
	return parts;
}

function parseProgramAssign(source) {
	const tokens = new Lexer(source, "test.go").tokenize();
	const ast = new Parser(tokens, "test.go", source).parse();
	const checker = new TypeChecker();
	checker.check(ast);
	assert.deepStrictEqual(checker.errors, []);
	const main = ast.decls.find((d) => d.name === "main");
	const stmts = main.body.stmts ?? main.body.body ?? main.body;
	const stmt = stmts
		.filter((s) => s.kind === "AssignStmt" && s.op === "=" && s.lhs.length > 1)
		.at(-1);
	return { stmt, checker };
}

test("assign-order: expandPromotedLhs preserves Info types with default shallowCopy", () => {
	const { stmt, checker } = parseProgramAssign(`package main
type C struct { X int }
type B struct { *C }
type A struct { *B }
type Outer struct { *A }
func main() { var o Outer; o.B.C, o.B.X = nil, 1 }
`);
	const expanded = expandPromotedLhs(stmt.lhs, undefined, checker.info);
	assert.deepStrictEqual(selectorChain(expanded[0]), ["C", "B", "A", "o"]);
	assert.deepStrictEqual(selectorChain(expanded[1]), ["X", "C", "B", "A", "o"]);
	for (let cur = expanded[1]; cur; cur = cur.expr) {
		assert.ok(
			checker.info.typeOf(cur) !== undefined,
			`missing Info type on ${cur.kind} ${cur.field ?? cur.name ?? ""}`,
		);
	}
	const infoBinds = lhsOperandBinds(
		expanded,
		stmt.rhs,
		{
			isConst: (n) => n.kind === "BasicLit",
			isAggregate: () => false,
		},
		checker.info,
	);
	assert.deepStrictEqual(
		infoBinds.map(({ node, key }) => `${node.field}.${key}`),
		["X.expr"],
	);
});

test("assign-order: expandPromotedLhs preserves Info types through index, deref, paren, and plain copy", () => {
	const plainCopy = (n, props) => ({ ...n, ...props });
	const { stmt: idxStmt, checker: idxChecker } =
		parseProgramAssign(`package main
type D struct { Y int }
type C struct { *D }
type B struct { Items []*C }
type A struct { *B }
type Outer struct { *A }
func main() { var o Outer; o.B.Items[0].D, o.B.Items[0].Y = nil, 1 }
`);
	const idxExpanded = expandPromotedLhs(
		idxStmt.lhs,
		plainCopy,
		idxChecker.info,
	);
	assert.deepStrictEqual(selectorChain(idxExpanded[1]), [
		"Y",
		"D",
		"[0]",
		"Items",
		"B",
		"A",
		"o",
	]);
	const idxBinds = lhsOperandBinds(
		idxExpanded,
		idxStmt.rhs,
		{
			isConst: (n) => n.kind === "BasicLit",
			isAggregate: () => false,
		},
		idxChecker.info,
	);
	assert.deepStrictEqual(
		idxBinds.map(({ node, key }) => `${node.field}.${key}`),
		["Y.expr"],
	);

	const { stmt: derefStmt, checker: derefChecker } =
		parseProgramAssign(`package main
type D struct { Y int }
type C struct { *D }
type B struct { P *C }
type A struct { *B }
type Outer struct { *A }
func main() { var o Outer; (*o.B.P).D, (*o.B.P).Y = nil, 1 }
`);
	const derefExpanded = expandPromotedLhs(
		derefStmt.lhs,
		plainCopy,
		derefChecker.info,
	);
	assert.deepStrictEqual(selectorChain(derefExpanded[1]), [
		"Y",
		"D",
		"(*)",
		"P",
		"B",
		"A",
		"o",
	]);
	const derefBinds = lhsOperandBinds(
		derefExpanded,
		derefStmt.rhs,
		{
			isConst: (n) => n.kind === "BasicLit",
			isAggregate: () => false,
		},
		derefChecker.info,
	);
	assert.deepStrictEqual(
		derefBinds.map(({ node, key }) => `${node.field}.${key}`),
		["Y.expr"],
	);

	// Synthetic ParenExpr around a promoted selector preserves its Info type when copied.
	const { stmt: parenStmt, checker: parenChecker } =
		parseProgramAssign(`package main
type C struct { X int }
type B struct { *C }
type A struct { *B }
type Outer struct { *A }
func main() { var o Outer; o.B.C, o.B.X = nil, 1 }
`);
	const wrappedB = { kind: "ParenExpr", expr: parenStmt.lhs[1].expr };
	parenChecker.info.setType(
		wrappedB,
		parenChecker.info.typeOf(parenStmt.lhs[1].expr),
	);
	const wrappedX = { ...parenStmt.lhs[1], expr: wrappedB };
	parenChecker.info.setType(
		wrappedX,
		parenChecker.info.typeOf(parenStmt.lhs[1]),
	);
	const parenExpanded = expandPromotedLhs(
		[parenStmt.lhs[0], wrappedX],
		plainCopy,
		parenChecker.info,
	);
	assert.deepStrictEqual(selectorChain(parenExpanded[1]), [
		"X",
		"C",
		"()",
		"B",
		"A",
		"o",
	]);
	assert.strictEqual(
		parenChecker.info.typeOf(parenExpanded[1].expr.expr),
		parenChecker.info.typeOf(wrappedB),
	);
});

test("assign-order: expandPromotedLhs and bindLhsOperands stay no-op on derived typeInfo adapters", () => {
	const { stmt, checker } = parseProgramAssign(`package main
type C struct { X int }
type B struct { *C }
type A struct { *B }
type Outer struct { *A }
func main() { var o Outer; o.B.C, o.B.X = nil, 1 }
`);
	const initialSize = checker.info.types.size;
	const derivedFrom = new WeakMap();
	const localTypes = new WeakMap();
	const setTypeNodes = [];
	const derive = (n, props) => {
		const copy = { ...n, ...props };
		derivedFrom.set(copy, n);
		return copy;
	};
	const typeInfo = {
		typeOf: (n) => {
			for (let cur = n; cur; cur = derivedFrom.get(cur)) {
				if (localTypes.has(cur)) return localTypes.get(cur);
				const t = checker.info.typeOf(cur);
				if (t !== undefined) return t;
			}
			return undefined;
		},
		setType: (n, t) => {
			setTypeNodes.push(n);
			localTypes.set(n, t);
		},
		// Family 5 marks answer at the chain root, like CodeGen's `_typeInfo`:
		// a derived copy reads the original's annotation.
		isMethodExpr: (n) => {
			let cur = n;
			for (let depth = 0; cur && depth < 16; depth++) {
				const parent = derivedFrom.get(cur);
				if (!parent) break;
				cur = parent;
			}
			return checker.info.isMethodExpr(cur);
		},
	};
	const expanded = expandPromotedLhs(stmt.lhs, derive, typeInfo);
	assert.deepStrictEqual(selectorChain(expanded[1]), ["X", "C", "B", "A", "o"]);
	assert.strictEqual(checker.info.types.size, initialSize);
	// Only the 3 synthetic promoted intermediates (A on lhs[0], A and C on lhs[1]) call setType.
	assert.deepStrictEqual(
		setTypeNodes.map((n) => n.field),
		["A", "A", "C"],
	);
	const infoBinds = lhsOperandBinds(
		expanded,
		stmt.rhs,
		{
			isConst: (n) => n.kind === "BasicLit",
			isAggregate: () => false,
		},
		typeInfo,
	);
	assert.deepStrictEqual(
		infoBinds.map(({ node, key }) => `${node.field}.${key}`),
		["X.expr"],
	);
	const tmp = { kind: "Ident", name: "__h1" };
	const bound = new Map([[infoBinds[0].node, new Map([["expr", tmp]])]]);
	const rebound = bindLhsOperands(expanded, bound, derive, typeInfo);
	assert.strictEqual(rebound[1].expr, tmp);
	assert.strictEqual(typeInfo.typeOf(rebound[1]), typeInfo.typeOf(expanded[1]));
	assert.strictEqual(setTypeNodes.length, 3);
	assert.strictEqual(checker.info.types.size, initialSize);

	// And bindLhsOperands with default shallowCopy + Info registers copied target nodes.
	const plainExpanded = expandPromotedLhs(stmt.lhs, undefined, checker.info);
	const plainBound = new Map([[plainExpanded[1], new Map([["expr", tmp]])]]);
	const plainRebound = bindLhsOperands(
		plainExpanded,
		plainBound,
		undefined,
		checker.info,
	);
	assert.ok(checker.info.typeOf(plainRebound[1]) !== undefined);
	assert.strictEqual(
		checker.info.typeOf(plainRebound[1]),
		checker.info.typeOf(stmt.lhs[1]),
	);
});
