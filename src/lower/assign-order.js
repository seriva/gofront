// src/lower/assign-order.js
// The left-hand operand rule shared by both backends.  Go evaluates the
// operands of every index, field and pointer-dereference target before any
// store of the same statement; a backend that stores target by target must
// bind those operands to temporaries first.  This module decides which
// operand slots to bind and rebuilds the targets with them bound; the
// backends own the emission.

import { promotedFieldPath } from "../typechecker/types.js";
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

function isLhsChainBase(n, info = null) {
	const cur = unwrapParen(n);
	if (!cur) return false;
	if (cur.kind === "IndexExpr") return true;
	if (cur.kind === "SelectorExpr")
		return (
			!info?.isMethodExpr(cur) &&
			info?.typeOf(cur.expr)?.kind !== "namespace" &&
			!info?.isNamespace(cur.expr)
		);
	return isDerefNode(cur);
}

function lhsTargetKeys(cur, info = null) {
	if (cur.kind === "IndexExpr") return ["expr", "index"];
	if (cur.kind === "SelectorExpr" && !info?.isMethodExpr(cur)) return ["expr"];
	if (cur.kind === "UnaryExpr" && cur.op === "*") return ["operand"];
	if (cur.kind === "StarExpr") return ["expr"];
	return null;
}

// The chain `sel.expr` of a selector promoted through an embedded pointer
// field, spelled out (`o.X` -> `o.Inner.X` gives `o.Inner`), or null when
// no pointer field is on its path.
function promotedSelectorBase(sel, info = null) {
	const path = promotedFieldPath(info?.typeOf(sel.expr), sel.field);
	if (!path?.slice(0, -1).some((s) => s.isPtr)) return null;
	let base = sel.expr;
	for (let i = 0; i < path.length - 1; i++) {
		const node = {
			kind: "SelectorExpr",
			expr: base,
			field: path[i].name,
			_type: path[i].type,
		};
		info?.setType(node, path[i].type);
		base = node;
	}
	return base;
}

const shallowCopy = (node, props) => ({ ...node, ...props });

function copyWithInfo(copy, info) {
	if (!info) return copy;
	return (node, props) => {
		const out = copy(node, props);
		const t = info.typeOf(node);
		if (out && t !== undefined && info.typeOf(out) === undefined) {
			info.setType(out, t);
		}
		return out;
	};
}

// `lhs` with each target operand slot (`node[key]`, along the `expr` and
// `operand` chains; an index is a leaf) replaced by `slot(node, key,
// operand)`, and each target node by `after(node)`.  Undefined keeps the
// operand as it is, walked further.  A node with a replaced operand is
// copied with `copy(node, props)`; the AST is never written.
function mapLhsTargets(
	lhs,
	{ slot = () => undefined, after = (n) => n, copy },
	info = null,
) {
	const walk = (n) => {
		if (n?.kind === "ParenExpr") {
			const e = walk(n.expr);
			return e === n.expr ? n : copy(n, { expr: e });
		}
		const keys = n ? lhsTargetKeys(n, info) : null;
		if (!keys) return n;
		let props = null;
		for (const key of keys) {
			const operand = n[key];
			let r = slot(n, key, operand);
			if (r === undefined) r = key === "index" ? operand : walk(operand);
			if (r === operand) continue;
			props ??= {};
			props[key] = r;
		}
		return after(props ? copy(n, props) : n, n);
	};
	return lhs.map(walk);
}

/**
 * `lhs` with every target `SelectorExpr` promoted through an embedded pointer
 * field spelled out (e.g. `o.X` -> `(o.Inner).X`), so `lhsOperandBinds` can
 * evaluate and preserve the intermediate pointer before an earlier target
 * overwrites it.  The nodes on the path to an expanded selector are copies
 * (`copy(node, props)`); the AST is never written.
 */
export function expandPromotedLhs(lhs, copy = shallowCopy, info = null) {
	const copyNode = copyWithInfo(copy, info);
	return mapLhsTargets(
		lhs,
		{
			copy: copyNode,
			after: (n) => {
				if (n.kind !== "SelectorExpr" || info?.isMethodExpr(n)) return n;
				const base = promotedSelectorBase(n, info);
				return base ? copyNode(n, { expr: base }) : n;
			},
		},
		info,
	);
}

/**
 * Temporarily expands LHS `SelectorExpr` nodes in place, as
 * `expandPromotedLhs` does, for a backend that works on its own copy of the
 * AST. Returns a restore callback.
 */
export function expandPromotedLhsSelectors(lhs, info = null) {
	const undo = [];
	const walk = (n) => {
		const cur = unwrapParen(n);
		const keys = cur ? lhsTargetKeys(cur, info) : null;
		if (!keys) return;
		for (const key of keys) {
			if (key !== "index") walk(cur[key]);
		}
		if (cur.kind === "SelectorExpr" && !info?.isMethodExpr(cur)) {
			const base = promotedSelectorBase(cur, info);
			if (base) {
				undo.push([cur, "expr", cur.expr]);
				cur.expr = base;
			}
		}
	};
	for (const l of lhs) walk(l);
	return () => {
		for (let i = undo.length - 1; i >= 0; i--) {
			const [node, key, orig] = undo[i];
			node[key] = orig;
		}
	};
}

/**
 * `lhs` with the operand slots in `bound` (target node -> key -> operand)
 * replaced, copying the targets on the path to each (`copy(node, props)`).
 * The AST is never written.
 */
export function bindLhsOperands(lhs, bound, copy = shallowCopy, info = null) {
	return mapLhsTargets(
		lhs,
		{
			copy: copyWithInfo(copy, info),
			slot: (n, key) => bound.get(n)?.get(key),
		},
		info,
	);
}

function recordTargetWrite(cur, state, isAggregate, info = null) {
	if (!cur) return;
	if (cur.kind === "SelectorExpr" && !info?.isMethodExpr(cur)) {
		state.fields.add(cur.field);
		if (isAggregate(cur)) state.aggregateWrite = true;
	} else if (cur.kind === "IndexExpr") {
		state.element = true;
		if (isAggregate(cur)) state.aggregateWrite = true;
	} else if (isDerefNode(cur)) {
		state.deref = true;
	} else if (cur.kind === "Ident" && cur.name !== "_" && isAggregate(cur)) {
		state.aggregateWrite = true;
	}
}

function selectorTouchesFields(n, fields, info = null) {
	if (fields.has(n.field)) return true;
	const path = promotedFieldPath(info?.typeOf(n.expr), n.field);
	return !!path?.some((s) => fields.has(s.name));
}

// Per the Go spec (Order of evaluation), non-constant calls, receives, and
// binary logical operations (&& / ||) are evaluated in lexical left-to-right
// order.
export function hasOrderedOp(n, info = null) {
	if (!n || typeof n !== "object") return false;
	if (Array.isArray(n)) return n.some((c) => hasOrderedOp(c, info));
	if (info?.constOf?.(n)) return false;
	if (n.kind === "CallExpr" && !info?.isTypeConversion(n)) return true;
	if (n.kind === "UnaryExpr" && n.op === "<-") return true;
	if (n.kind === "BinaryExpr" && (n.op === "&&" || n.op === "||")) return true;
	return someChild(n, (c) => hasOrderedOp(c, info));
}

// The operands of the targets `lhs` (with right-hand sides `rhs`) that a
// tuple assignment binds before its first store, as `{ node, key }` slots.
// `descendChains` (true, or a predicate on the operand) binds the operands
// of a selector or index chain base that no earlier target writes instead
// of the base's value.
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
	info = null,
) {
	if (lhs.length < 2 && !single) return [];
	const ordered =
		hasCallOrReceive(rhs, info) ||
		hasCallOrReceive(lhs, info) ||
		(hasOrderedOp(lhs, info) && hasOrderedOp(rhs, info));
	const assigned = new Set(
		lhs
			.map(unwrapParen)
			.filter((l) => l?.kind === "Ident" && l.name !== "_")
			.map((l) => l.name),
	);
	// Fields, elements, dereferences, and aggregate values stored by the
	// targets already visited: a later operand that reads one of them (directly,
	// through a pointer, or through a promoted embedded field) sees the new
	// value if not bound beforehand.
	const state = {
		fields: new Set(),
		element: false,
		deref: false,
		aggregateWrite: false,
	};
	const mentions = (n) => {
		if (!n || typeof n !== "object") return false;
		const aliasAll = state.deref || state.aggregateWrite;
		if (n.kind === "Ident" && assigned.has(n.name)) return true;
		if (n.kind === "SelectorExpr" && !info?.isMethodExpr(n)) {
			if (aliasAll || selectorTouchesFields(n, state.fields, info)) return true;
		}
		if (n.kind === "IndexExpr" && (state.element || aliasAll)) return true;
		if (isDerefNode(n) && aliasAll) return true;
		return someChild(n, mentions);
	};
	const needsTemp = (n) => {
		if (!ordered) return mentions(n);
		if (callOnly) return hasOrderedOp(n, info) || mentions(n);
		return !isConst(n);
	};
	const shouldDescend = (key, operand) =>
		(key === "expr" &&
			!isDerefNode(unwrapParen(operand)) &&
			isAggregate(operand)) ||
		((descendChains === true ||
			(typeof descendChains === "function" && descendChains(operand))) &&
			(key === "expr" || key === "operand") &&
			!mentions(operand) &&
			isLhsChainBase(operand, info));
	const binds = [];
	const visit = (l) => {
		const cur = unwrapParen(l);
		const keys = cur ? lhsTargetKeys(cur, info) : null;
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
		recordTargetWrite(unwrapParen(l), state, isAggregate, info);
	}
	return binds;
}
