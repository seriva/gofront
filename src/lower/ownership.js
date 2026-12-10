// src/lower/ownership.js
// Tracks variable ownership, mutation and clone elision for Go value semantics.

import { mentionsTypeParam, typeStr } from "../typechecker/types.js";
import { forEachChild, someChild } from "./walk.js";

export function rootIdentName(e) {
	while (e) {
		if (e.kind === "Ident") return e.name;
		if (e.kind === "SelectorExpr" || e.kind === "IndexExpr") e = e.expr;
		else if (e.kind === "UnaryExpr" && e.op === "*") e = e.operand;
		else return null;
	}
	return null;
}

// True when `e` names an element of a slice or array, possibly through
// fields (`xs[i]`, `xs[i].f.g`).
function isElementPath(e) {
	while (e) {
		if (e.kind === "IndexExpr") return !e._mapValueType;
		if (e.kind !== "SelectorExpr" && e.kind !== "ParenExpr") return false;
		e = e.expr;
	}
	return false;
}

// True when `node` contains `&xs[i]` (or `&xs[i].f`), or slices an array
// element (`xs[i][:]`): some code may then hold a pointer to an element, so a
// whole-element store must write into it.
export function takesElementAddress(node) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node)) return node.some(takesElementAddress);
	if (
		node.kind === "UnaryExpr" &&
		node.op === "&" &&
		isElementPath(node.operand)
	)
		return true;
	if (
		node.kind === "SliceExpr" &&
		isArrayTyped(node.expr?._type) &&
		isElementPath(node.expr)
	)
		return true;
	return someChild(node, takesElementAddress);
}

// The key `elementAddressTypes` records for element type `t`: its printed
// form without package qualifiers (two types that print alike share a key,
// which only makes more stores write in place), or "*" for a type built from
// a type parameter, which may stand for any element type.
export function elementTypeKey(t) {
	if (mentionsTypeParam(t, { followUnderlying: true })) return "*";
	return typeStr(t).replace(/[\w$]+\./g, "");
}

// The element types (`elementTypeKey`) of the slice and array elements whose
// address `node` takes or whose array it slices (`takesElementAddress`), each
// element on the way included (`&xs[i][j]` records the types of `xs[i]` and
// `xs[i][j]`), added to `out`: a whole-value store into an element of such a
// type must write into it.
export function elementAddressTypes(node, out = new Set()) {
	if (!node || typeof node !== "object") return out;
	if (Array.isArray(node)) {
		for (const n of node) elementAddressTypes(n, out);
		return out;
	}
	const path =
		node.kind === "UnaryExpr" && node.op === "&"
			? node.operand
			: node.kind === "SliceExpr" && isArrayTyped(node.expr?._type)
				? node.expr
				: null;
	if (path && isElementPath(path))
		for (let e = path; e; e = e.expr) {
			if (e.kind === "IndexExpr") out.add(elementTypeKey(e._type));
			else if (e.kind !== "SelectorExpr" && e.kind !== "ParenExpr") break;
		}
	forEachChild(node, (c) => elementAddressTypes(c, out));
	return out;
}

// True when `node` itself (not its children) writes to variable `name`.
export function nodeWritesVar(node, name) {
	const root = (e) => rootIdentName(e) === name;
	switch (node.kind) {
		case "AssignStmt":
			return node.lhs.some(root);
		case "DefineStmt":
			return node.lhs.some((e) => e._redecl && e.name === name);
		case "IncDecStmt":
			return root(node.expr);
		case "SelectorExpr":
			return Boolean(
				node._isMethodValue && node._type?._ptrRecv && root(node.expr),
			);
		default:
			return false;
	}
}

// The variable whose address `node` takes without an explicit `&`, or null:
// a pointer-receiver method call or method value (`v.M()`, `v.M` with
// `func (*T) M`) takes `&v`, and slicing an array (`a[:]`) aliases it.
export function implicitAddrRoot(node) {
	if (node.kind === "SelectorExpr" && node._type?._ptrRecv === true)
		return rootIdentName(node.expr);
	if (node.kind === "SliceExpr" && isArrayTyped(node.expr?._type))
		return rootIdentName(node.expr);
	return null;
}

function isArrayTyped(t) {
	while (t?.kind === "named") t = t.underlying;
	return t?.kind === "array";
}

// True when `node` may modify (or take the address of) the value held by variable `name`.
export function nodeMutatesVar(node, name, addrOnly = false) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node))
		return node.some((n) => nodeMutatesVar(n, name, addrOnly));
	if (
		node.kind === "UnaryExpr" &&
		node.op === "&" &&
		rootIdentName(node.operand) === name
	)
		return true;
	if (addrOnly && implicitAddrRoot(node) === name) return true;
	if (!addrOnly && nodeWritesVar(node, name)) return true;
	return someChild(node, (child) => nodeMutatesVar(child, name, addrOnly));
}

// Single-pass collector of all mutated or address-taken variables in an AST node.
// With `addrOnly`, only address-taken ones, implicit address-taking included.
export function collectMutatedVars(
	node,
	mutated = new Set(),
	addrOnly = false,
) {
	if (!node || typeof node !== "object") return mutated;
	if (Array.isArray(node)) {
		for (const item of node) collectMutatedVars(item, mutated, addrOnly);
		return mutated;
	}

	if (node.kind === "UnaryExpr" && node.op === "&") {
		const root = rootIdentName(node.operand);
		if (root) mutated.add(root);
	} else if (addrOnly) {
		const root = implicitAddrRoot(node);
		if (root) mutated.add(root);
	} else {
		if (node.kind === "AssignStmt") {
			for (const e of node.lhs) {
				const root = rootIdentName(e);
				if (root) mutated.add(root);
			}
		} else if (node.kind === "DefineStmt") {
			for (const e of node.lhs) {
				if (e._redecl && e.name) mutated.add(e.name);
			}
		} else if (node.kind === "IncDecStmt") {
			const root = rootIdentName(node.expr);
			if (root) mutated.add(root);
		} else if (node.kind === "SelectorExpr") {
			if (node._isMethodValue && node._type?._ptrRecv) {
				const root = rootIdentName(node.expr);
				if (root) mutated.add(root);
			}
		}
	}

	forEachChild(node, (child) => collectMutatedVars(child, mutated, addrOnly));
	return mutated;
}

export function fnMutates(body, name, addrOnly = false, cache = null) {
	if (!body) return true;
	if (cache) {
		const setKey = addrOnly ? "&*" : "*";
		let set = cache.get(setKey);
		if (!set) {
			set = collectMutatedVars(body, new Set(), addrOnly);
			cache.set(setKey, set);
		}
		return set.has(name);
	}
	return nodeMutatesVar(body, name, addrOnly);
}

// True when `body` declares a variable `name` with `:=` or `var` at its top
// level, so it shadows any outer `name` for the whole body. Declarations in
// nested blocks only shadow within that block and do not count.
export function declaresVar(body, name) {
	for (const s of body?.stmts ?? []) {
		if (
			s.kind === "DefineStmt" &&
			s.lhs.some((e) => e.kind === "Ident" && !e._redecl && e.name === name)
		)
			return true;
		if (s.kind === "VarDecl" && s.decls.some((d) => d.names?.includes(name)))
			return true;
	}
	return false;
}

function collectClosureMutatedVars(node, mutated = new Set()) {
	if (!node || typeof node !== "object") return mutated;
	if (Array.isArray(node)) {
		for (const item of node) collectClosureMutatedVars(item, mutated);
		return mutated;
	}
	if (node.kind === "FuncLit") {
		collectMutatedVars(node.body, mutated, false);
		return mutated;
	}
	forEachChild(node, (child) => collectClosureMutatedVars(child, mutated));
	return mutated;
}

export function closureMutates(body, name, cache = null) {
	if (!body) return false;
	if (cache) {
		let set = cache.get("λ*");
		if (!set) {
			set = collectClosureMutatedVars(body, new Set());
			cache.set("λ*", set);
		}
		return set.has(name);
	}

	const walk = (node) => {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node)) return node.some(walk);
		if (node.kind === "FuncLit") return nodeMutatesVar(node.body, name);
		return someChild(node, walk);
	};
	return walk(body);
}

export class OwnershipContext {
	constructor(body) {
		this.body = body;
		this.mut = new Map();
	}

	fnMutates(name, addrOnly = false) {
		return fnMutates(this.body, name, addrOnly, this.mut);
	}
}
