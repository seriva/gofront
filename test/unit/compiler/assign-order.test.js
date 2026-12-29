// test/unit/compiler/assign-order.test.js
// Unit tests for the shared left-hand operand rule.

import assert from "node:assert";
import { Lexer } from "../../../src/lexer/lexer.js";
import { lhsOperandBinds } from "../../../src/lower/index.js";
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

const isConst = (n) => n.kind === "BasicLit" || n._type?.kind === "untyped";
const isAggregate = (n) =>
	n._type?.kind === "struct" ||
	n._type?.kind === "array" ||
	n._type?.underlying?.kind === "struct";

function binds(body, opts = {}) {
	const { stmt, checker } = firstAssign(body);
	return lhsOperandBinds(
		stmt.lhs,
		stmt.rhs,
		{ isConst, isAggregate, ...opts },
		checker.info,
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
