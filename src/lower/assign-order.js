// src/lower/assign-order.js
// The left-hand operand rule shared by both backends.  Go evaluates the
// operands of every index, field and pointer-dereference target before any
// store of the same statement; a backend that stores target by target must
// bind those operands to temporaries first.  This module decides which
// operand slots to bind; the backends own the emission and the slot swap.

import { hasCallOrReceive, someChild } from "./walk.js";

/**
 * Returns, in source order, the `{ node, key }` operand slots of `lhs` to
 * evaluate into temporaries before the right-hand side.  `node[key]` is the
 * operand expression.  Never mutates the AST.  An operand is bound when it
 * mentions a variable the statement assigns, or reads a field, element or
 * dereference that an earlier target stores.
 *
 * - `single`: a one-target statement is still considered (default needs two).
 * - `callOnly`: plain-variable operands are read after the right-hand side;
 *   only operands with a call or receive (or one that mentions a variable
 *   the statement assigns) are bound.
 * - `isConst(node)`: the operand needs no binding when a call forces order.
 * - `isAggregate(node)`: the operand is a struct or array value naming
 *   storage; the operands inside it are considered instead.
 */
function unwrapParen(n) {
	let cur = n;
	while (cur?.kind === "ParenExpr") cur = cur.expr;
	return cur;
}

function isDerefNode(n) {
	return (n?.kind === "UnaryExpr" && n.op === "*") || n?.kind === "StarExpr";
}

function isLhsChainBase(n) {
	const cur = unwrapParen(n);
	if (!cur) return false;
	if (cur.kind === "IndexExpr") return true;
	if (cur.kind === "SelectorExpr")
		return (
			!cur._isMethodExpr &&
			cur.expr?._type?.kind !== "namespace" &&
			!cur.expr?._isNamespace
		);
	return isDerefNode(cur);
}

function lhsTargetKeys(cur) {
	if (cur.kind === "IndexExpr") return ["expr", "index"];
	if (cur.kind === "SelectorExpr" && !cur._isMethodExpr) return ["expr"];
	if (cur.kind === "UnaryExpr" && cur.op === "*") return ["operand"];
	if (cur.kind === "StarExpr") return ["expr"];
	return null;
}

export function lhsOperandBinds(
	lhs,
	rhs,
	{
		single = false,
		callOnly = false,
		descendChains = false,
		isConst,
		isAggregate,
	},
) {
	if (lhs.length < 2 && !single) return [];
	const ordered = hasCallOrReceive(rhs) || hasCallOrReceive(lhs);
	const assigned = new Set(
		lhs
			.map(unwrapParen)
			.filter((l) => l?.kind === "Ident" && l.name !== "_")
			.map((l) => l.name),
	);
	// Fields, elements and dereferences stored by the targets already visited:
	// a later operand that reads one of them sees the new value in JS.
	const fields = new Set();
	let element = false;
	let deref = false;
	const mentions = (n) =>
		!!n &&
		typeof n === "object" &&
		((n.kind === "Ident" && assigned.has(n.name)) ||
			(n.kind === "SelectorExpr" && fields.has(n.field)) ||
			(n.kind === "IndexExpr" && element) ||
			(isDerefNode(n) && deref) ||
			someChild(n, mentions));
	const needsTemp = (n) => {
		if (!ordered) return mentions(n);
		if (callOnly) return hasCallOrReceive(n) || mentions(n);
		return !isConst(n);
	};
	const shouldDescend = (key, operand) =>
		(key === "expr" && isAggregate(operand)) ||
		(descendChains &&
			(key === "expr" || key === "operand") &&
			!mentions(operand) &&
			isLhsChainBase(operand));
	const binds = [];
	const visit = (l) => {
		const cur = unwrapParen(l);
		const keys = cur ? lhsTargetKeys(cur) : null;
		if (!keys) return;
		for (const key of keys) {
			const operand = cur[key];
			if (!needsTemp(operand)) continue;
			if (shouldDescend(key, operand)) visit(operand);
			else binds.push({ node: cur, key });
		}
	};
	for (const l of lhs) {
		visit(l);
		const cur = unwrapParen(l);
		if (cur?.kind === "SelectorExpr" && !cur._isMethodExpr)
			fields.add(cur.field);
		else if (cur?.kind === "IndexExpr") element = true;
		else if (isDerefNode(cur)) deref = true;
	}
	return binds;
}
