// src/lower/walk.js
// Shared AST child traversal for the lowering passes.  Side-table fields
// (`_type`, `_boxed`, …) start with "_" and are never AST children.

/** True for a side-table key that traversal must skip. */
function isSideTableKey(key) {
	return key.charCodeAt(0) === 95; // "_"
}

/** Calls `fn(child)` for every non-side-table property of `node`. */
export function forEachChild(node, fn) {
	// `for…in` walks the same own enumerable string keys as `Object.keys`
	// without the array allocation; AST nodes are plain objects, so no
	// inherited enumerable keys can sneak in (tokens and other class
	// instances keep their methods on the prototype, which is not enumerable).
	for (const key in node) {
		if (isSideTableKey(key)) continue;
		fn(node[key]);
	}
}

// The non-enumerable properties a `.templ` node keeps its parsed Go on (see
// parser/templ.js): an expression, a `case` list, or a `for` header.
const TEMPL_GO_KEYS = ["expr", "exprs", "forStmt"];

/**
 * Calls `fn(child)` for the parsed Go a `.templ` node (or one of its
 * attributes) holds, which `forEachChild` does not visit.  A `case` list's
 * first expression is also its `expr`, and is visited once.
 */
export function forEachTemplGo(node, fn) {
	const hidden = (key) => {
		const d = Object.getOwnPropertyDescriptor(node, key);
		return d && !d.enumerable ? d.value : undefined;
	};
	const exprs = hidden("exprs");
	for (const key of TEMPL_GO_KEYS) {
		const value = hidden(key);
		if (!value || (key === "expr" && exprs?.includes(value))) continue;
		fn(value);
	}
}

/**
 * The names of every type the programs declare, nested declarations (a type
 * declared in a function) included, in source order.
 */
export function declaredTypeNames(programs) {
	const names = [];
	const visit = (node) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) return node.forEach(visit);
		if (node.kind === "TypeDecl") names.push(node.name);
		forEachChild(node, visit);
		forEachTemplGo(node, visit);
	};
	for (const p of programs) visit(p.decls);
	return names;
}

/** True when `pred(child)` holds for some non-side-table property of `node`. */
export function someChild(node, pred) {
	for (const key in node) {
		if (isSideTableKey(key)) continue;
		if (pred(node[key])) return true;
	}
	return false;
}

/**
 * Rewrites the children of `node` through `visit`, assigning a slot only when
 * the visitor returned a replacement node.  Side-table (`_`) keys are skipped,
 * so a rewrite never touches `_type` and friends.  The visitor is called as
 * `visit(child, key)`; walkers that only need the child ignore `key`.
 */
export function mapChildren(node, visit) {
	for (const key in node) {
		if (isSideTableKey(key)) continue;
		const child = node[key];
		const next = visit(child, key);
		if (next !== child) node[key] = next;
	}
}

/**
 * True when evaluating `node` runs a call or a channel receive (conversions
 * excluded), the only operands Go still evaluates for a constant `len`.
 * `info` (the checker's `Info`) marks conversions; without it the AST
 * annotation is read until every backend caller passes `info`.
 */
export function hasCallOrReceive(node, info = null) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node)) return node.some((c) => hasCallOrReceive(c, info));
	if (
		node.kind === "CallExpr" &&
		!(info ? info.isTypeConversion(node) : Boolean(node._isTypeConversion))
	)
		return true;
	if (node.kind === "UnaryExpr" && node.op === "<-") return true;
	return someChild(node, (c) => hasCallOrReceive(c, info));
}

// Built-in objects with internal state that a property copy would lose.
const OPAQUE = [Error, Map, Set, WeakMap, WeakSet, RegExp, Date, ArrayBuffer];

function isOpaque(value) {
	return ArrayBuffer.isView(value) || OPAQUE.some((c) => value instanceof c);
}

// Side-table keys that hold AST (the parser's named results, the checker's
// complex-constant annotations), so a copy owns them like any child.  A
// shared pointer would leave the clone pointing at an original node the
// remapped Info tables (mergeFrom / cloneWithRemap) do not key — every later
// type read on the clone would miss.
const STRUCTURAL_SIDE_KEYS = new Set([
	"_namedReturns",
	"_complexInit",
	"_complexIncDec",
]);

/**
 * A structural copy of `node`: fresh shells for every node and list, so a
 * pass that rewrites the copy in place never touches the original. A node
 * reached twice stays one node in the copy. Side-table values (`_type`, …)
 * are shared by reference, unless `cloneSide` asks for them to be copied as
 * well (the parse-time structures of a pristine AST, e.g. `_embeds`). Values
 * that hold internal state (an `Error`, a `Map`, …) are shared; other class
 * instances (tokens) are copied with their prototype.
 *
 * Plain objects (the AST nodes the passes rewrite) take a fast path: an
 * object literal copy through `for…in`, falling back to the descriptor-based
 * path below when a node hides own properties (templ nodes keep their parsed
 * Go on non-enumerable keys).
 */
export function cloneAst(node, { cloneSide = false } = {}, seen = new Map()) {
	return cloneValue(node, cloneSide, seen);
}

function cloneValue(node, cloneSide, seen) {
	if (!node || typeof node !== "object") return node;
	const prev = seen.get(node);
	if (prev) return prev;
	const isArray = Array.isArray(node);
	if (!isArray && isOpaque(node)) return node;
	if (!isArray && Object.getPrototypeOf(node) === Object.prototype) {
		const copy = {};
		seen.set(node, copy);
		let enumerated = 0;
		for (const k in node) {
			enumerated++;
			if (isSideTableKey(k) && !cloneSide && !STRUCTURAL_SIDE_KEYS.has(k)) {
				copy[k] = node[k];
			} else {
				copy[k] = cloneValue(node[k], cloneSide, seen);
			}
		}
		// A count mismatch means hidden own properties exist; redo the copy
		// through the descriptor-based path (the partial copy is discarded).
		if (enumerated === Object.getOwnPropertyNames(node).length) return copy;
	}
	const copy = isArray ? [] : Object.create(Object.getPrototypeOf(node));
	seen.set(node, copy);
	if (isArray) {
		for (const n of node) copy.push(cloneValue(n, cloneSide, seen));
		return copy;
	}
	// Own non-enumerable properties (templ nodes keep their parsed Go
	// expressions there) are copied too, and stay hidden.
	for (const k of Object.getOwnPropertyNames(node)) {
		const d = Object.getOwnPropertyDescriptor(node, k);
		const v =
			isSideTableKey(k) && !cloneSide && !STRUCTURAL_SIDE_KEYS.has(k)
				? d.value
				: cloneValue(d.value, cloneSide, seen);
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
