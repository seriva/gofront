// src/lower/ownership.js
// Tracks variable ownership, mutation and clone elision for Go value semantics.

import { mentionsTypeParam, typeStr } from "../typechecker/types.js";
import { scanAddressTaken } from "./boxing.js";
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
export function takesElementAddress(node, info = null) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node))
		return node.some((n) => takesElementAddress(n, info));
	if (
		node.kind === "UnaryExpr" &&
		node.op === "&" &&
		isElementPath(node.operand)
	)
		return true;
	if (
		node.kind === "SliceExpr" &&
		isArrayTyped(info?.typeOf(node.expr)) &&
		isElementPath(node.expr)
	)
		return true;
	return someChild(node, (c) => takesElementAddress(c, info));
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
export function elementAddressTypes(node, out = new Set(), info = null) {
	if (!node || typeof node !== "object") return out;
	if (Array.isArray(node)) {
		for (const n of node) elementAddressTypes(n, out, info);
		return out;
	}
	const path =
		node.kind === "UnaryExpr" && node.op === "&"
			? node.operand
			: node.kind === "SliceExpr" && isArrayTyped(info?.typeOf(node.expr))
				? node.expr
				: null;
	if (path && isElementPath(path))
		for (let e = path; e; e = e.expr) {
			if (e.kind === "IndexExpr") out.add(elementTypeKey(info?.typeOf(e)));
			else if (e.kind !== "SelectorExpr" && e.kind !== "ParenExpr") break;
		}
	forEachChild(node, (c) => elementAddressTypes(c, out, info));
	return out;
}

// True when `node` itself (not its children) writes to variable `name`.
function nodeWritesVar(node, name, info = null) {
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
				info?.isMethodValue(node) &&
					info?.typeOf(node)?._ptrRecv &&
					root(node.expr),
			);
		default:
			return false;
	}
}

// The variable whose address `node` takes without an explicit `&`, or null:
// a pointer-receiver method call or method value (`v.M()`, `v.M` with
// `func (*T) M`) takes `&v`, and slicing an array (`a[:]`) aliases it.
function implicitAddrRoot(node, info = null) {
	if (node.kind === "SelectorExpr" && info?.typeOf(node)?._ptrRecv === true)
		return rootIdentName(node.expr);
	if (node.kind === "SliceExpr" && isArrayTyped(info?.typeOf(node.expr)))
		return rootIdentName(node.expr);
	return null;
}

function isArrayTyped(t) {
	while (t?.kind === "named") t = t.underlying;
	return t?.kind === "array";
}

// True when `node` may modify (or take the address of) the value held by variable `name`.
export function nodeMutatesVar(node, name, addrOnly = false, info = null) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node))
		return node.some((n) => nodeMutatesVar(n, name, addrOnly, info));
	if (
		node.kind === "UnaryExpr" &&
		node.op === "&" &&
		rootIdentName(node.operand) === name
	)
		return true;
	if (addrOnly && implicitAddrRoot(node, info) === name) return true;
	if (!addrOnly && nodeWritesVar(node, name, info)) return true;
	return someChild(node, (child) =>
		nodeMutatesVar(child, name, addrOnly, info),
	);
}

// Single-pass collector of all mutated or address-taken variables in an AST node.
// With `addrOnly`, only address-taken ones, implicit address-taking included.
export function collectMutatedVars(
	node,
	mutated = new Set(),
	addrOnly = false,
	info = null,
) {
	if (!node || typeof node !== "object") return mutated;
	if (Array.isArray(node)) {
		for (const item of node) collectMutatedVars(item, mutated, addrOnly, info);
		return mutated;
	}

	if (node.kind === "UnaryExpr" && node.op === "&") {
		const root = rootIdentName(node.operand);
		if (root) mutated.add(root);
	} else if (addrOnly) {
		const root = implicitAddrRoot(node, info);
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
			if (info?.isMethodValue(node) && info?.typeOf(node)?._ptrRecv) {
				const root = rootIdentName(node.expr);
				if (root) mutated.add(root);
			}
		}
	}

	forEachChild(node, (child) =>
		collectMutatedVars(child, mutated, addrOnly, info),
	);
	return mutated;
}

export function fnMutates(
	body,
	name,
	addrOnly = false,
	cache = null,
	info = null,
) {
	if (!body) return true;
	if (cache) {
		const setKey = addrOnly ? "&*" : "*";
		let set = cache.get(setKey);
		if (!set) {
			set = collectMutatedVars(body, new Set(), addrOnly, info);
			cache.set(setKey, set);
		}
		return set.has(name);
	}
	return nodeMutatesVar(body, name, addrOnly, info);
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

function collectClosureMutatedVars(node, mutated = new Set(), info = null) {
	if (!node || typeof node !== "object") return mutated;
	if (Array.isArray(node)) {
		for (const item of node) collectClosureMutatedVars(item, mutated, info);
		return mutated;
	}
	if (node.kind === "FuncLit") {
		collectMutatedVars(node.body, mutated, false, info);
		return mutated;
	}
	forEachChild(node, (child) =>
		collectClosureMutatedVars(child, mutated, info),
	);
	return mutated;
}

export function closureMutates(body, name, cache = null, info = null) {
	if (!body) return false;
	if (cache) {
		let set = cache.get("λ*");
		if (!set) {
			set = collectClosureMutatedVars(body, new Set(), info);
			cache.set("λ*", set);
		}
		return set.has(name);
	}

	const walk = (node) => {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node)) return node.some(walk);
		if (node.kind === "FuncLit")
			return nodeMutatesVar(node.body, name, false, info);
		return someChild(node, walk);
	};
	return walk(body);
}

export class OwnershipContext {
	constructor(body, info = null) {
		this.body = body;
		this.info = info;
		this.mut = new Map();
	}

	fnMutates(name, addrOnly = false) {
		return fnMutates(this.body, name, addrOnly, this.mut, this.info);
	}
}
/**
 * Finds the identifiers a function literal body reads from outside itself.  A
 * name is local only from its declaration onwards and only inside its block,
 * so `m := f(m)` reads the enclosing `m`, and `{ m := 1 }; use(m)` reads it
 * too.  `scopes` is the stack of name sets visible inside the literal;
 * `types` receives the type of the first reference to each free name.
 */
export function collectReferencedNames(
	node,
	scopes,
	refs = new Set(),
	types,
	info = null,
) {
	if (!node || typeof node !== "object") return refs;
	if (Array.isArray(node)) {
		for (const item of node)
			collectReferencedNames(item, scopes, refs, types, info);
		return refs;
	}
	const walk = (child) =>
		collectReferencedNames(child, scopes, refs, types, info);
	const scoped = (fn) => {
		scopes.push(new Set());
		fn();
		scopes.pop();
	};
	const declare = (name) => {
		if (name && name !== "_") scopes[scopes.length - 1].add(name);
	};

	switch (node.kind) {
		// In struct literals, field names in KeyValueExpr are not variable references
		case "KeyValueExpr":
			walk(node.value);
			return refs;
		// Map keys are expressions that may read captured variables; struct
		// field names and the composite literal's typeExpr are not references.
		case "CompositeLit": {
			const ty = info?.typeOf(node);
			const t = ty?.underlying ?? ty;
			if (t && t.kind !== "struct") {
				for (const el of node.elems ?? []) {
					if (el?.kind === "KeyValueExpr") walk(el.key);
				}
			}
			walk(node.elems);
			return refs;
		}
		case "TypeDecl":
			return refs;
		case "TypeAssertExpr":
			walk(node.expr);
			return refs;
		case "CallExpr": {
			if (info?.isTypeConversion(node)) {
				walk(node.args);
				return refs;
			}
			const builtin = info?.builtinNameOf(node);
			if (builtin) {
				walk(
					builtin === "make" || builtin === "new"
						? node.args?.slice(1)
						: node.args,
				);
				return refs;
			}
			break;
		}
		case "FuncLit":
			scoped(() => {
				for (const p of node.params ?? []) declare(p.name);
				for (const r of node.returnType?._namedReturns ?? []) declare(r.name);
				walk(node.body);
			});
			return refs;
		case "DefineStmt":
			walk(node.rhs);
			for (const l of node.lhs ?? []) {
				if (l.kind === "Ident") declare(l.name);
				else walk(l);
			}
			return refs;
		case "VarDecl":
		case "ConstDecl":
			for (const spec of node.decls ?? []) {
				walk(spec.value ?? spec.init);
				for (const name of spec.names ?? []) declare(name);
			}
			return refs;
		case "TypeSwitchStmt":
			scoped(() => {
				walk(node.init);
				walk(node.expr);
				for (const c of node.cases ?? []) {
					scoped(() => {
						declare(node.assign);
						walk(c.stmts);
					});
				}
			});
			return refs;
		case "Block":
		case "CaseClause":
		case "IfStmt":
		case "ForStmt":
		case "SwitchStmt":
			scoped(() => forEachChild(node, walk));
			return refs;
		case "Ident":
			// Another package's member (`a.X` dequalified by the link) is never
			// one of the enclosing function's variables.
			if (node._pkgMember) return refs;
			if (node.name !== "_" && !scopes.some((sc) => sc.has(node.name))) {
				refs.add(node.name);
				const t = info?.typeOf(node);
				if (t && types && !types.has(node.name)) types.set(node.name, t);
			}
			return refs;
	}

	// For nested closures, free variables are also referenced
	forEachChild(node, walk);
	return refs;
}
// True when a closure in `body` refers to `name` from outside it, at any
// nesting depth.  A closure holds the variables it captures for its whole
// run, so a variable no closure refers to may be owned: an in-place append
// to it is then unobservable.  Each literal's free names come from
// `collectReferencedNames` over the literal itself, so a name the literal
// declares (a parameter or a local) shadows and does not count; a nested
// literal's free names are also free names of its enclosing literal, so the
// literals directly in the body cover every closure in it.
export function closureRefers(body, name, info = null) {
	if (!body || !name || name === "_") return false;
	let found = false;
	const walk = (node) => {
		if (found || !node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const item of node) walk(item);
			return;
		}
		if (node.kind === "FuncLit") {
			if (
				collectReferencedNames(
					node,
					[new Set()],
					undefined,
					undefined,
					info,
				).has(name)
			)
				found = true;
			return;
		}
		forEachChild(node, walk);
	};
	walk(body);
	return found;
}

// ── Slice ownership marking ──────────────────────────────────
//
// A slice variable may be marked owned when exactly one reference can ever
// hold the slice array it points at: then an `append` that would grow the
// array may push into it in place instead of allocating a new one, which the
// backend emits behind the hidden ownership flag `ownFlagName(name)`.  The
// marking pass below decides which variables qualify and on which statements
// the flag is set (a fresh store: `make`, a composite literal, or the owning
// `append`) and cleared (any other store, or a use that aliases the slice).
// Every mark is a side-table annotation, so nothing in the emitted output
// changes until the backend reads the marks.

// The hidden flag local for a variable `name`: true while `name` is the only
// reference to the slice array it holds.  The backend names it the same way so
// both sides agree on one name.
export function ownFlagName(name) {
	return `${name}$own`;
}

// Statement kinds whose content the marking walk visits on its own.  A use
// scan stops at them so a statement is never marked twice over: a use inside a
// nested block belongs to that block's statement, not this one's.
const OWN_STATEMENT_KINDS = new Set([
	"Block",
	"CaseClause",
	"IfStmt",
	"ForStmt",
	"SwitchStmt",
	"TypeSwitchStmt",
	"LabeledStmt",
	"DeferStmt",
	"BranchStmt",
	"IncDecStmt",
	"ExprStmt",
	"AssignStmt",
	"DefineStmt",
	"VarDecl",
	"ConstDecl",
	"ReturnStmt",
]);

// True when `t` is a slice type.  `t` is a resolved type (`_type`) or a parser
// type node (parameter, `var`, and named-result declarations); a defined type
// resolves through the checker's table when one is available.  Arrays and
// typed-array slices are not slices, and a type parameter's core type is not
// tracked here.
function isSliceType(t, checker) {
	if (!t) return false;
	if (t.kind === "SliceType") return true;
	if (t.kind === "TypeName") {
		const resolved = checker?.types?.get(t.name);
		return resolved ? isSliceType(resolved, checker) : false;
	}
	const base = t.kind === "named" ? t.underlying : t;
	return base?.kind === "slice";
}

// The declared type at pair position `i` of a `:=` or `for` define statement:
// one rhs per lhs, or a single tuple rhs whose `.types` carries the pair.
function declTypeAt(stmt, i, info = null) {
	const rhs = stmt.rhs ?? [];
	if (rhs.length === stmt.lhs?.length) {
		const t = info?.typeOf(rhs[i]);
		return t?.kind === "tuple" ? (t.types?.[i] ?? null) : (t ?? null);
	}
	if (rhs.length === 1) {
		const t = info?.typeOf(rhs[0]);
		if (t?.kind === "tuple") return t.types?.[i] ?? null;
	}
	return null;
}

function recordDefineDecls(stmt, addDecl, info = null) {
	const lhs = stmt.lhs ?? [];
	for (let i = 0; i < lhs.length; i++) {
		if (lhs[i]?.kind === "Ident" && !lhs[i]._redecl)
			addDecl(lhs[i].name, declTypeAt(stmt, i, info));
	}
}

function recordForInitDecls(node, addDecl, forInit, info = null) {
	const init = node.init;
	if (init?.kind === "DefineStmt") recordDefineDecls(init, addDecl, info);
	for (const lhs of init?.lhs ?? []) {
		if (lhs?.kind === "Ident" && lhs.name && lhs.name !== "_")
			forInit.add(lhs.name);
	}
}

// Collects every local declaration in `body`, excluding closure bodies (their
// locals belong to the closure).  `addDecl(name, type)` records how often a
// name is declared and its first type; `forInit` gathers the names a `for`
// statement declares in its init, which rebind per iteration.
function collectBodyDecls(body, addDecl, forInit, info = null) {
	const walk = (node) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const item of node) walk(item);
			return;
		}
		if (node.kind === "FuncLit") return;
		if (node.kind === "ForStmt") {
			recordForInitDecls(node, addDecl, forInit, info);
			walk(node.cond);
			walk(node.post);
			walk(node.body);
			return;
		}
		if (node.kind === "DefineStmt") recordDefineDecls(node, addDecl, info);
		else if (node.kind === "VarDecl") {
			for (const spec of node.decls ?? []) {
				const type = spec.type ?? info?.typeOf(spec.value?.[0]);
				for (const name of spec.names ?? []) addDecl(name, type);
			}
		} else if (node.kind === "TypeSwitchStmt" && node.assign) {
			// `switch a := x.(type)` declares `a` per case; counting it forces
			// a collision with an outer `a` so case-body stores never mark it.
			addDecl(node.assign);
		}
		forEachChild(node, walk);
	};
	walk(body);
}

// The store form of `value` for variable `name`: "append" when the value is
// `append(name, ...)` (the owning append, which grows the array `name` already
// holds), "make" or "literal" when the value is a fresh array, and null
// otherwise (an aliasing store).  A parenthesised value is unwrapped so the
// annotation lands on the call the backend emits.
function storeForm(value, name, info = null) {
	const v = unwrapParen(value);
	if (!v) return null;
	const builtin = info?.builtinNameOf(v);
	if (v.kind === "CallExpr" && builtin === "make")
		return { form: "make", call: v };
	if (v.kind === "CompositeLit") return { form: "literal", call: v };
	if (
		v.kind === "CallExpr" &&
		builtin === "append" &&
		v.args?.[0]?.kind === "Ident" &&
		v.args[0].name === name &&
		(v.args?.length ?? 0) >= 2
	) {
		return { form: "append", call: v };
	}
	return null;
}

function unwrapParen(e) {
	while (e?.kind === "ParenExpr") e = e.expr;
	return e;
}

// Scans the uses of variables in an expression subtree and calls `onUse(name)`
// for every identifier that may alias a variable: a read that hands the slice
// out, a conversion or type assertion that erases its type, an operand of `&`.
// Reads that cannot alias are skipped: `len(x)` and `cap(x)` read only the
// length, and `x[i]` reads or writes one element.  Closure bodies are skipped
// (the closure check covers them) and statement subtrees are skipped unless
// `opts.deep` (a use inside a nested statement belongs to that statement's own
// scan).  `opts.skip` names a node to skip (the slice argument of the owning
// append); `opts.asObject` marks an object position; `opts.underAddr` marks an
// operand of `&`.
function scanCallUses(node, onUse, opts, info = null) {
	const args = node.args ?? [];
	const builtin = info?.builtinNameOf(node);
	const isLenCap = builtin === "len" || builtin === "cap";
	if (isLenCap && args.length > 0) {
		scanUses(args[0], onUse, { ...opts, asObject: true }, info);
		for (let i = 1; i < args.length; i++) scanUses(args[i], onUse, opts, info);
	} else {
		for (const a of args) scanUses(a, onUse, opts, info);
	}
	scanUses(node.func, onUse, opts, info);
}

function scanCompositeUses(node, onUse, opts, info = null) {
	const ty = info?.typeOf(node);
	const t = ty?.underlying ?? ty;
	const struct = t?.kind === "struct";
	for (const el of node.elems ?? []) {
		if (el?.kind === "KeyValueExpr") {
			if (!struct) scanUses(el.key, onUse, opts, info);
			scanUses(el.value, onUse, opts, info);
		} else {
			scanUses(el, onUse, opts, info);
		}
	}
}

function scanUses(node, onUse, opts = {}, info = null) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) scanUses(item, onUse, opts, info);
		return;
	}
	if (node === opts.skip || node.kind === "FuncLit") return;
	if (!opts.deep && OWN_STATEMENT_KINDS.has(node.kind)) return;
	switch (node.kind) {
		case "Ident":
			if (!opts.asObject || opts.underAddr) onUse(node.name);
			return;
		case "IndexExpr":
			scanUses(node.expr, onUse, { ...opts, asObject: true }, info);
			scanUses(node.index, onUse, opts, info);
			return;
		case "CallExpr":
			scanCallUses(node, onUse, opts, info);
			return;
		case "UnaryExpr":
			scanUses(
				node.operand,
				onUse,
				node.op === "&" ? { ...opts, underAddr: true } : opts,
				info,
			);
			return;
		case "CompositeLit":
			scanCompositeUses(node, onUse, opts, info);
			return;
		case "KeyValueExpr":
			scanUses(node.value, onUse, opts, info);
			return;
		default:
			forEachChild(node, (c) => scanUses(c, onUse, opts, info));
	}
}

function markIdentTarget(target, value, isDefine, ctx) {
	const name = target.name;
	if (!ctx.ownable.has(name)) {
		ctx.scan(value);
		return;
	}
	const store = storeForm(value, name, ctx.info);
	if (store?.form === "append") {
		ctx.addSet(name);
		store.call._ownFlag = name;
		ctx.scan(value, { skip: store.call.args[0] });
	} else if (store) {
		ctx.addSet(name);
		ctx.scan(value);
	} else if (isDefine && !target._redecl) {
		// A declaration starts unowned; the value's uses still scan.
		ctx.scan(value);
	} else {
		ctx.addClear(name);
		ctx.scan(value);
	}
}

// Marks the targets of an assignment or define statement against their values:
// an owning append (`x = append(x, ...)`) or a fresh array (`make`, composite
// literal) sets the flag, any other store clears it, and a `:=` declaration
// starts unowned.  The value's own uses always scan (skipping the slice
// argument of an owning append).  A non-identifier target (field, element)
// aliases through its sub-expressions and scans as uses.  Statement
// assignments and `if`/`for`/`switch` init clauses go through this one path,
// so every store position is treated the same way.
function markTargets(lhs, rhs, isDefine, ctx) {
	const paired = lhs.length > 1 && rhs.length === lhs.length;
	for (let i = 0; i < lhs.length; i++) {
		const target = lhs[i];
		const value = paired ? rhs[i] : rhs[0];
		if (target?.kind === "Ident") markIdentTarget(target, value, isDefine, ctx);
		else {
			ctx.scan(target);
			ctx.scan(value);
		}
	}
}

// Scans a statement's init clause — the `for`, `if`, `switch`, or type-switch
// init — as part of the statement itself: the lhs and rhs of a define or
// assign are stores marked like any assignment (the init runs before the
// body), or the expression of an expression statement is a use.
function scanStatementInit(stmt, ctx) {
	const init = stmt.init;
	if (init?.kind === "DefineStmt" || init?.kind === "AssignStmt") {
		markTargets(
			init.lhs ?? [],
			init.rhs ?? [],
			init.kind === "DefineStmt",
			ctx,
		);
	} else if (init?.kind === "ExprStmt") {
		ctx.scan(init.expr);
	}
}

// Marks which variables of `fnDecl` may own the slice array they hold, and on
// which statements the hidden ownership flag is set and cleared:
//
//   - `marks.ownable` holds the names a single declaration of a slice type
//     owns: a local declared once (`:=`, `var`), a parameter, a named result.
//     A name declared more than once (a redeclaration, a `for` init that
//     rebinds per iteration), one whose address is taken, one a closure in the
//     body refers to, and a struct field or global never qualify: a second
//     reference, a closure holding it, or an escaping address can observe an
//     in-place append.
//   - `marks.setSites` holds the statements after which the flag is true: an
//     assignment whose value is `make`, a composite literal, or an owning
//     `append(x, ...)`.  The owning append also carries `_ownFlag = name` so
//     the backend pushes into the array in place and sets the flag.
//   - `marks.clearSites` holds the statements before which the flag is false:
//     any other assignment to the variable, any use that aliases it (`b := a`,
//     a call, a slice expression, a field or map store, a conversion, a type
//     assertion, a `&`, a range source), a return that carries it, and a bare
//     return of named results.
//
// The marks are side-table annotations (`_ownSet`, `_ownClear`, `_ownFlag`)
// plus the returned `marks`; nothing in the emitted output depends on them.
// The marks object is not attached to the declaration: the AST is frozen and
// hashed by the package cache, and a `Set` of statement nodes on it would send
// the cache's token serializer into a cyclic graph.  Code generation reads the
// node annotations only.
// Attaches `_ownClear` / `_ownSet` marks to `node` when non-empty and records
// it in `marks`.
function recordOwnMarks(node, clear, set, marks) {
	if (clear.length > 0) {
		node._ownClear = clear;
		marks.clearSites.add(node);
	}
	if (set.length > 0) {
		node._ownSet = set;
		marks.setSites.add(node);
	}
}

// Marks each spec of a `var` declaration independently on its spec node, so a
// multi-spec `var ( a = []int{1}; b = a )` sets `a` on the first spec and
// clears it on the second instead of re-setting it after the block.
function markVarDeclSpecs(stmt, marks, info = null) {
	for (const spec of stmt.decls ?? []) {
		const clear = [];
		const set = [];
		const addClear = (name) => {
			if (marks.ownable.has(name) && !clear.includes(name)) clear.push(name);
		};
		const v = unwrapParen(spec.value?.[0]);
		if (
			(spec.names?.length ?? 0) === 1 &&
			marks.ownable.has(spec.names[0]) &&
			(v?.kind === "CompositeLit" ||
				(v?.kind === "CallExpr" && info?.builtinNameOf(v) === "make"))
		) {
			set.push(spec.names[0]);
		}
		scanUses(spec.value, addClear, {}, info);
		recordOwnMarks(spec, clear, set, marks);
	}
}

function scanReturnOwnStmt(stmt, ctx, namedResults) {
	const values = stmt.values ?? stmt.results ?? [];
	if (values.length === 0) {
		for (const r of namedResults) ctx.addClear(r.name);
	} else {
		for (const v of values) ctx.scan(v);
	}
}

function scanCompoundOwnStmt(stmt, ctx, marks, namedResults, info = null) {
	if (stmt.kind === "ForStmt") {
		scanStatementInit(stmt, ctx);
		if (stmt.cond?.kind === "RangeExpr") ctx.scan(stmt.cond.expr);
		return true;
	}
	if (stmt.kind === "IfStmt") {
		if (stmt.init) analyzeOwnStmt(stmt.init, marks, namedResults, info);
		ctx.scan(stmt.cond);
		return true;
	}
	if (stmt.kind === "SwitchStmt") {
		if (stmt.init) analyzeOwnStmt(stmt.init, marks, namedResults, info);
		ctx.scan(stmt.tag);
		for (const c of stmt.cases ?? []) for (const l of c.list ?? []) ctx.scan(l);
		return true;
	}
	if (stmt.kind === "TypeSwitchStmt") {
		if (stmt.init) analyzeOwnStmt(stmt.init, marks, namedResults, info);
		ctx.scan(stmt.expr);
		return true;
	}
	return false;
}

// Marks a single statement `stmt` (and, for `if`/`switch`/`type-switch`, its
// `init` clause as its own statement so init sets land right after the init,
// before the condition/tag/body can alias the slice).
function analyzeOwnStmt(stmt, marks, namedResults, info = null) {
	if (stmt.kind === "VarDecl") {
		markVarDeclSpecs(stmt, marks, info);
		return;
	}
	const clear = [];
	const set = [];
	const addClear = (name) => {
		if (marks.ownable.has(name) && !clear.includes(name)) clear.push(name);
	};
	const addSet = (name) => {
		if (marks.ownable.has(name) && !set.includes(name)) set.push(name);
	};
	const scan = (node, opts) => scanUses(node, addClear, opts, info);
	const ctx = { ownable: marks.ownable, addSet, addClear, scan, info };

	if (stmt.kind === "AssignStmt" || stmt.kind === "DefineStmt") {
		markTargets(
			stmt.lhs ?? [],
			stmt.rhs ?? [],
			stmt.kind === "DefineStmt",
			ctx,
		);
	} else if (scanCompoundOwnStmt(stmt, ctx, marks, namedResults, info)) {
		// handled above
	} else if (stmt.kind === "ReturnStmt") {
		scanReturnOwnStmt(stmt, ctx, namedResults);
	} else if (stmt.kind === "DeferStmt") {
		scan(stmt.call);
	} else if (stmt.kind === "ExprStmt" || stmt.kind === "IncDecStmt") {
		scan(stmt.expr);
	} else if (stmt.kind !== "BranchStmt") {
		forEachChild(stmt, (c) => scan(c));
	}
	recordOwnMarks(stmt, clear, set, marks);
}

function markOwnList(stmts, marks, namedResults, info = null) {
	for (const s of stmts ?? []) {
		analyzeOwnStmt(s, marks, namedResults, info);
		walkOwnChildren(s, marks, namedResults, info);
	}
}

function descendOwnNode(node, marks, namedResults, info = null) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) descendOwnNode(item, marks, namedResults, info);
		return;
	}
	if (node.kind === "Block") markOwnList(node.stmts, marks, namedResults, info);
	else if (OWN_STATEMENT_KINDS.has(node.kind)) {
		analyzeOwnStmt(node, marks, namedResults, info);
		walkOwnChildren(node, marks, namedResults, info);
	}
}

// Walks child blocks/clauses of `stmt`, marking every nested statement.
function walkOwnChildren(stmt, marks, namedResults, info = null) {
	if (stmt.kind === "Block" || stmt.kind === "CaseClause") {
		markOwnList(stmt.stmts, marks, namedResults, info);
	} else if (stmt.kind === "IfStmt") {
		descendOwnNode(stmt.body, marks, namedResults, info);
		descendOwnNode(stmt.elseBody, marks, namedResults, info);
	} else if (stmt.kind === "ForStmt" || stmt.kind === "LabeledStmt") {
		descendOwnNode(stmt.body, marks, namedResults, info);
	} else if (stmt.kind === "SwitchStmt") {
		for (const c of stmt.cases ?? [])
			if (c?.kind === "CaseClause")
				markOwnList(c.stmts, marks, namedResults, info);
	} else if (stmt.kind === "TypeSwitchStmt") {
		for (const c of stmt.cases ?? [])
			markOwnList(c?.stmts, marks, namedResults, info);
	}
}

function collectFuncDecls(fnDecl, info = null) {
	const counts = new Map();
	const types = new Map();
	const addDecl = (name, type) => {
		if (!name || name === "_") return;
		counts.set(name, (counts.get(name) ?? 0) + 1);
		if (type && !types.has(name)) types.set(name, type);
	};
	for (const p of fnDecl.params ?? []) addDecl(p.name, p.type);
	if (fnDecl.recvName) addDecl(fnDecl.recvName, fnDecl.recvType);
	const namedResults = (fnDecl.returnType?._namedReturns ?? []).filter(
		(r) => r.name && r.name !== "_",
	);
	for (const r of namedResults) addDecl(r.name, r.type);
	const forInit = new Set();
	collectBodyDecls(fnDecl.body, addDecl, forInit, info);
	return { counts, types, namedResults, forInit };
}

// Names used in a `for` condition or post step: those re-evaluate every
// iteration, so a flag on them is not stable across iterations.
function collectForPerIterUses(body, counts, info = null) {
	const perIter = new Set();
	const exclude = (name) => {
		if (counts.has(name)) perIter.add(name);
	};
	const walk = (node) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const item of node) walk(item);
			return;
		}
		if (node.kind === "FuncLit") return;
		if (node.kind === "ForStmt") {
			if (node.cond && node.cond.kind !== "RangeExpr")
				scanUses(node.cond, exclude, { deep: true }, info);
			if (node.post) scanUses(node.post, exclude, { deep: true }, info);
		}
		forEachChild(node, walk);
	};
	walk(body);
	return perIter;
}

export function markSliceOwnership(
	fnDecl,
	checker = null,
	info = checker?.info ?? null,
) {
	const marks = {
		ownable: new Set(),
		setSites: new Set(),
		clearSites: new Set(),
	};
	if (!fnDecl?.body) return marks;

	const { counts, types, namedResults, forInit } = collectFuncDecls(
		fnDecl,
		info,
	);
	const addrTaken = scanAddressTaken(
		fnDecl.body,
		undefined,
		undefined,
		undefined,
		info,
	);
	const perIter = collectForPerIterUses(fnDecl.body, counts, info);

	for (const [name, count] of counts) {
		if (
			count === 1 &&
			!forInit.has(name) &&
			!addrTaken.has(name) &&
			!perIter.has(name) &&
			!closureRefers(fnDecl.body, name, info) &&
			isSliceType(types.get(name), checker)
		) {
			marks.ownable.add(name);
		}
	}
	if (marks.ownable.size === 0) return marks;

	walkOwnChildren(fnDecl.body, marks, namedResults, info);
	return marks;
}
