// src/lower/boxing.js
// Identifies address-taken scalar variables that require heap boxing ({ value: x }).

import { forEachChild, forEachTemplGo } from "./walk.js";

export function isReferenceType(t) {
	if (!t) return false;
	const base = t.kind === "named" ? t.underlying : t;
	return base?.kind === "struct";
}

// What the boxed set holds for the variable `ident` names: the declaration the
// checker bound it to (two variables of one name in one function box
// independently), or its name where it has no binding (an identifier lowering
// synthesised, a package-level variable).
export function boxKey(ident, info = null) {
	return info?.declOf(ident) ?? ident.name;
}

// Scan AST node for _addressTaken idents on scalars and populate a Set of
// boxed variables, each as `key(ident)`: its name by default, `boxKey` for the
// JS backend, which boxes per declaration.  `visit`, when given, is called for
// every visited node before its children, so a caller's extra per-node checks
// ride the one walk instead of a second one (the JS backend's type-parameter
// and pointer-method boxing).
export function scanAddressTaken(
	node,
	boxedVars = new Set(),
	key = (ident) => ident.name,
	visit = null,
	info = null,
) {
	if (!node || typeof node !== "object") return boxedVars;
	if (Array.isArray(node)) {
		for (const child of node)
			scanAddressTaken(child, boxedVars, key, visit, info);
		return boxedVars;
	}
	if (visit) visit(node);
	// &x — the operand ident will have _addressTaken set by typechecker
	if (node.kind === "Ident" && node._addressTaken) {
		const t = info?.typeOf(node);
		if (t && !isReferenceType(t)) {
			boxedVars.add(key(node));
		}
	}
	// Recurse into FuncLit too — closures may take address of outer vars
	forEachChild(node, (child) =>
		scanAddressTaken(child, boxedVars, key, visit, info),
	);
	return boxedVars;
}

// Scan a `.templ` body for `_addressTaken` idents on scalars, like
// `scanAddressTaken` does for a function body: the parsed Go a templ node
// keeps in non-enumerable props (`expr`, `exprs`, `forStmt`; see
// parser/templ.js) is visited too, so a handler's `&x` on a parameter or a
// `for` variable boxes it.
function scanTemplAddressTaken(
	node,
	boxedVars = new Set(),
	key = (ident) => ident.name,
	info = null,
) {
	if (!node || typeof node !== "object") return boxedVars;
	if (Array.isArray(node)) {
		for (const child of node)
			scanTemplAddressTaken(child, boxedVars, key, info);
		return boxedVars;
	}
	// &x — the operand ident will have _addressTaken set by typechecker
	if (node.kind === "Ident" && node._addressTaken) {
		const t = info?.typeOf(node);
		if (t && !isReferenceType(t)) {
			boxedVars.add(key(node));
		}
	}
	forEachChild(node, (child) =>
		scanTemplAddressTaken(child, boxedVars, key, info),
	);
	forEachTemplGo(node, (child) =>
		scanTemplAddressTaken(child, boxedVars, key, info),
	);
	return boxedVars;
}

// Whether `recv.method()` on a variable of defined non-struct type `type` takes
// the variable's address (a pointer-receiver method of a named scalar, slice,
// map or array type).
export function ptrRecvMethod(type, method) {
	if (type?.kind !== "named") return false;
	const u = type.underlying;
	if (!u || u.kind === "struct" || u.kind === "interface") return false;
	const methods = type.methods ?? type._generic?.methods;
	return Boolean(methods?.get(method)?._ptrRecv);
}

// The variable `n` takes the address of by calling a pointer-receiver method
// of its defined non-struct type (`x.M()`), or null.  A variable of another
// package (`_importedVar`) is addressed through its own binding.
function ptrRecvTarget(n, info = null) {
	if (n.kind !== "CallExpr" || n.func?.kind !== "SelectorExpr") return null;
	const recv = n.func.expr;
	if (recv?.kind !== "Ident" || info?.isImportedVar(recv)) return null;
	return ptrRecvMethod(info?.typeOf(recv), n.func.field)
		? boxKey(recv, info)
		: null;
}

// Keys (see `boxKey`) of the variables `node` takes the address of, `x.M()` on a pointer
// receiver method of a defined non-struct type included.  The parsed Go a
// `.templ` node keeps in non-enumerable props is visited too
// (`scanTemplAddressTaken`'s reach), so a handler's `&x` or `x.M()` addresses
// the variable like in a function body — a global a handler boxes is declared
// boxed (`{ value: … }`) wherever `boxedGlobalNames` reads it.
export function scanAddressedNames(node, into = new Set(), info = null) {
	scanTemplAddressTaken(node, into, (id) => boxKey(id, info), info);
	const visit = (n) => {
		if (!n || typeof n !== "object") return;
		if (Array.isArray(n)) return n.forEach(visit);
		const name = ptrRecvTarget(n, info);
		if (name) into.add(name);
		forEachChild(n, visit);
		forEachTemplGo(n, visit);
	};
	visit(node);
	return into;
}

// The package-level variables of `decls` whose address is taken anywhere in
// `scope` (default `decls`): they are declared boxed (`let X = { value: 1 }`),
// so every reader, importers included, goes through `.value`.
export function boxedGlobalNames(decls, scope = decls, info = null) {
	const names = new Set();
	for (const d of decls)
		if (d.kind === "VarDecl")
			for (const spec of d.decls) for (const n of spec.names) names.add(n);
	const boxed = new Set();
	if (names.size === 0) return boxed;
	for (const n of scanAddressedNames(scope, undefined, info))
		if (names.has(n)) boxed.add(n);
	return boxed;
}
