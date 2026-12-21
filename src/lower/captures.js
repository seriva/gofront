// src/lower/captures.js
// Identifies free variables captured by closures and determines which ones
// are mutated and thus require heap-allocated environment cells for WASM closures.

import { DEFER_CELL_NAME } from "./functions.js";
import { collectMutatedVars } from "./ownership.js";
import { getOrCreateIteratorFuncLit, isIteratorRangeFor } from "./range.js";
import { forEachChild } from "./walk.js";

/**
 * Result of capture analysis on a function or closure.
 */
export class CaptureAnalysis {
	constructor() {
		// Map<FuncLit, Set<string>>: free variables captured by each closure
		this.capturesByClosure = new Map();
		// Map<FuncLit, Map<string, Type>>: the type of each captured variable,
		// read off the closure's first reference to it.
		this.captureTypes = new Map();
		// Set<string>: variables in the enclosing scope that are captured AND mutated
		this.mutatedCaptures = new Set();
	}
}

/**
 * Finds all variable declarations in a block or list of statements.
 */
export function collectDeclaredNames(node, names = new Set()) {
	if (!node || typeof node !== "object") return names;
	if (Array.isArray(node)) {
		for (const item of node) collectDeclaredNames(item, names);
		return names;
	}

	if (node.kind === "VarDecl" || node.kind === "ConstDecl") {
		for (const spec of node.decls ?? []) {
			for (const name of spec.names ?? []) names.add(name);
		}
	} else if (node.kind === "DefineStmt") {
		for (const lhs of node.lhs ?? []) {
			if (lhs.kind === "Ident") names.add(lhs.name);
		}
	} else if (node.kind === "TypeSwitchStmt" && node.assign) {
		names.add(node.assign);
	}

	// Do not descend into nested functions when collecting local declarations
	if (node.kind === "FuncLit" || isIteratorRangeFor(node)) return names;

	forEachChild(node, (child) => collectDeclaredNames(child, names));
	return names;
}

/**
 * Finds the identifiers a function literal body reads from outside itself.  A
 * name is local only from its declaration onwards and only inside its block,
 * so `m := f(m)` reads the enclosing `m`, and `{ m := 1 }; use(m)` reads it
 * too.  `scopes` is the stack of name sets visible inside the literal;
 * `types` receives the type of the first reference to each free name.
 */
function collectReferencedNames(node, scopes, refs = new Set(), types) {
	if (!node || typeof node !== "object") return refs;
	if (Array.isArray(node)) {
		for (const item of node) collectReferencedNames(item, scopes, refs, types);
		return refs;
	}
	const walk = (child) => collectReferencedNames(child, scopes, refs, types);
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
			const t = node._type?.underlying ?? node._type;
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
		case "CallExpr":
			if (node._isTypeConversion) {
				walk(node.args);
				return refs;
			}
			if (node._builtinName) {
				walk(
					node._builtinName === "make" || node._builtinName === "new"
						? node.args?.slice(1)
						: node.args,
				);
				return refs;
			}
			break;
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
				if (node._type && types && !types.has(node.name))
					types.set(node.name, node._type);
			}
			return refs;
	}

	// For nested closures, free variables are also referenced
	forEachChild(node, walk);
	return refs;
}

function hasReturnInNode(n) {
	let found = false;
	const check = (x) => {
		if (!x || typeof x !== "object" || found) return;
		if (Array.isArray(x)) {
			for (const elem of x) check(elem);
			return;
		}
		if (x.kind === "ReturnStmt") {
			found = true;
			return;
		}
		if (x.kind === "FuncLit" && !x._isYieldClosure) return;
		forEachChild(x, check);
	};
	check(n);
	return found;
}

function hasIteratorWithReturn(body, ctx) {
	let found = false;
	const check = (x) => {
		if (!x || typeof x !== "object" || found) return;
		if (Array.isArray(x)) {
			for (const elem of x) check(elem);
			return;
		}
		if (x.kind === "FuncLit") return;
		if (isIteratorRangeFor(x)) {
			const lit = getOrCreateIteratorFuncLit(x, ctx);
			if (hasReturnInNode(lit?.body)) {
				found = true;
				return;
			}
		}
		forEachChild(x, check);
	};
	check(body);
	return found;
}

function synthesizeNamedReturns(fn, ctx) {
	if (
		fn.returnType &&
		!fn.returnType._namedReturns &&
		hasIteratorWithReturn(fn.body, ctx)
	) {
		const ret = fn.returnType;
		if (ret.name !== "void") {
			const types =
				ret.kind === "TupleType" || ret.kind === "tuple" ? ret.types : [ret];
			if (types && types.length > 0) {
				fn.returnType._namedReturns = types.map((t, i) => ({
					name: `__retVal$${i}`,
					type: { ...t, _namedReturns: undefined },
					_synthesized: true,
				}));
			}
		}
	}
}

/**
 * Local slot name for a named return entry: blank (`_`) results cannot be
 * referenced in source, so both capture analysis and WASM emission key them
 * by their synthetic slot name.
 */
export function namedReturnSlotName(r, index) {
	return !r?.name || r.name === "_" ? `__ret_blank$${index}` : r.name;
}

/**
 * Analyzes a function or method declaration for closures and their captured variables.
 * @param {Object} fnDecl AST FuncDecl or FuncLit node
 * @param {{ iterStateCounter: number }} [ctx] the owning lower() call's counter
 * @returns {CaptureAnalysis}
 */
export function analyzeCaptures(fnDecl, ctx = { iterStateCounter: 0 }) {
	const result = new CaptureAnalysis();
	if (!fnDecl?.body) return result;

	// Synthesize named returns if not already present, so iterator returns can share boxed slots
	synthesizeNamedReturns(fnDecl, ctx);

	// Collect parameters, receiver and named returns of the root function.
	// Block-local declarations are added lexically as walkClosures traverses.
	const rootScope = new Set();
	if (fnDecl.recvName && fnDecl.recvName !== "_") {
		rootScope.add(fnDecl.recvName);
	}
	for (const p of fnDecl.params ?? []) {
		if (p.name && p.name !== "_") rootScope.add(p.name);
	}
	for (const r of fnDecl.returnType?._namedReturns ?? []) {
		if (r.name && r.name !== "_") rootScope.add(r.name);
	}

	// Fast pre-collected set of all mutated variables in the entire function
	const mutatedVars = collectMutatedVars(fnDecl.body);

	const handleIteratorRange = (node, scopeStack, enclosingFn) => {
		const funcLit = getOrCreateIteratorFuncLit(node, ctx);
		if (node._iterStateName) {
			scopeStack[scopeStack.length - 1].add(node._iterStateName);
			result.mutatedCaptures.add(node._iterStateName);
		}
		const enclosingNamed = enclosingFn.returnType?._namedReturns ?? [];
		const hasRet = hasReturnInNode(funcLit.body);
		if (hasRet && enclosingNamed.length > 0) {
			for (let i = 0; i < enclosingNamed.length; i++) {
				result.mutatedCaptures.add(namedReturnSlotName(enclosingNamed[i], i));
			}
		}
		walkClosures(funcLit, scopeStack, enclosingFn);
		// A func literal ranged over directly is a closure of its own.
		walkClosures(
			node.cond?.expr ?? node.init?.rhs?.[0]?.expr,
			scopeStack,
			enclosingFn,
		);
		const captured = result.capturesByClosure.get(funcLit) ?? new Set();
		const capturedTypes = result.captureTypes.get(funcLit) ?? new Map();
		if (node._iterStateName) {
			captured.add(node._iterStateName);
		}
		if (hasRet && enclosingNamed.length > 0) {
			for (let i = 0; i < enclosingNamed.length; i++) {
				const r = enclosingNamed[i];
				const slotName = namedReturnSlotName(r, i);
				captured.add(slotName);
				if (r.type && !capturedTypes.has(slotName)) {
					capturedTypes.set(slotName, r.type);
				}
			}
		}
		if (funcLit._deferOwner?._ownsYieldDefer) {
			// The loop body defers on the owner: the yield closure carries the
			// owner's defer cell so its defers land on the owner's list.
			captured.add(DEFER_CELL_NAME);
		}
		result.capturesByClosure.set(funcLit, captured);
		result.captureTypes.set(funcLit, capturedTypes);
	};

	const handleFuncLit = (node, scopeStack, enclosingFn) => {
		if (!node._isYieldClosure) {
			synthesizeNamedReturns(node, ctx);
		}
		const paramScope = new Set();
		for (const p of node.params ?? []) {
			if (p.name && p.name !== "_") paramScope.add(p.name);
		}
		for (const r of node.returnType?._namedReturns ?? []) {
			if (r.name && r.name !== "_") paramScope.add(r.name);
		}

		const allOuterScope = new Set();
		for (const scope of scopeStack) {
			for (const name of scope) allOuterScope.add(name);
		}

		const refTypes = new Map();
		const allRefs = collectReferencedNames(
			node.body,
			[paramScope],
			new Set(),
			refTypes,
		);
		const captured = new Set();
		const capturedTypes = new Map();
		for (const ref of allRefs) {
			if (allOuterScope.has(ref)) {
				captured.add(ref);
				if (refTypes.has(ref)) capturedTypes.set(ref, refTypes.get(ref));
			}
		}
		result.capturesByClosure.set(node, captured);
		result.captureTypes.set(node, capturedTypes);

		for (const varName of captured) {
			if (mutatedVars.has(varName)) {
				result.mutatedCaptures.add(varName);
			}
		}

		const nextEnclosing = node._isYieldClosure ? enclosingFn : node;
		walkClosures(node.body, [...scopeStack, paramScope], nextEnclosing);
	};

	// Traverse closures with lexical scope stack to properly handle arbitrary nesting
	const walkClosures = (node, scopeStack, enclosingFn) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const item of node) walkClosures(item, scopeStack, enclosingFn);
			return;
		}

		const declareInCurrent = (name) => {
			if (name && name !== "_") scopeStack[scopeStack.length - 1].add(name);
		};
		const scoped = (fn) => {
			scopeStack.push(new Set());
			try {
				fn();
			} finally {
				scopeStack.pop();
			}
		};

		if (isIteratorRangeFor(node)) {
			handleIteratorRange(node, scopeStack, enclosingFn);
			return;
		}

		switch (node.kind) {
			case "FuncLit":
				handleFuncLit(node, scopeStack, enclosingFn);
				return;
			case "Block":
			case "CaseClause":
			case "IfStmt":
			case "ForStmt":
			case "SwitchStmt":
				scoped(() =>
					forEachChild(node, (child) =>
						walkClosures(child, scopeStack, enclosingFn),
					),
				);
				return;
			case "TypeSwitchStmt":
				scoped(() => {
					walkClosures(node.init, scopeStack, enclosingFn);
					walkClosures(node.expr, scopeStack, enclosingFn);
					for (const c of node.cases ?? []) {
						scoped(() => {
							declareInCurrent(node.assign);
							walkClosures(c.stmts, scopeStack, enclosingFn);
						});
					}
				});
				return;
			case "DefineStmt":
				walkClosures(node.rhs, scopeStack, enclosingFn);
				for (const l of node.lhs ?? []) {
					if (l.kind === "Ident") declareInCurrent(l.name);
					else walkClosures(l, scopeStack, enclosingFn);
				}
				return;
			case "VarDecl":
			case "ConstDecl":
				for (const spec of node.decls ?? []) {
					walkClosures(spec.value ?? spec.init, scopeStack, enclosingFn);
					for (const name of spec.names ?? []) declareInCurrent(name);
				}
				return;
		}

		forEachChild(node, (child) => walkClosures(child, scopeStack, enclosingFn));
	};

	walkClosures(fnDecl.body, [rootScope], fnDecl);
	return result;
}

/**
 * Go 1.22 per-iteration loop variables: the names declared by a three-clause
 * `for` init (`for i := …`) that a closure inside the loop (body, cond or
 * post) refers to, or whose address is taken there (`&i`, `&p.X`): a pointer
 * from one iteration must keep pointing at that iteration's variable.
 * Conservative by name.  Only these need a fresh copy per iteration; the
 * others stay plain locals.
 */
export function loopVarsCapturedInLoop(stmt) {
	const out = new Set();
	if (stmt?.init?.kind !== "DefineStmt") return out;
	const names = new Set(
		(stmt.init.lhs ?? [])
			.filter((l) => l.kind === "Ident" && l.name !== "_")
			.map((l) => l.name),
	);
	if (names.size === 0) return out;
	const walk = (node, inClosure) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const n of node) walk(n, inClosure);
			return;
		}
		if (
			inClosure &&
			node.kind === "Ident" &&
			!node._pkgMember &&
			names.has(node.name)
		)
			out.add(node.name);
		const nowIn = inClosure || node.kind === "FuncLit";
		forEachChild(node, (child) => walk(child, nowIn));
	};
	const loop = [stmt.cond, stmt.post, stmt.body];
	walk(loop, false);
	for (const name of collectMutatedVars(loop, new Set(), true))
		if (names.has(name)) out.add(name);
	return out;
}
