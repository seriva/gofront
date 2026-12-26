// src/lower/index.js
// Lowering step: analyzes AST and types to populate side-tables for backends (JS and WASM).

export * from "./assign-order.js";
export * from "./bounds.js";
export * from "./boxing.js";
export * from "./captures.js";
export * from "./embedding.js";
export * from "./escape.js";
export * from "./functions.js";
export * from "./globals.js";
export * from "./ownership.js";
export * from "./range.js";
export * from "./walk.js";

import {
	comparesToNil,
	markInBoundsIndexes,
	markRedundantNilChecks,
} from "./bounds.js";
import { scanAddressTaken } from "./boxing.js";
import { analyzeCaptures } from "./captures.js";
import { computeEmbeddedStubs } from "./embedding.js";
import { paramEscapes } from "./escape.js";
import {
	extractNamedReturns,
	hasDefer,
	lowerBuiltinValues,
	markDeferOwnersForDecl,
	normalizeDefers,
	splitForwardedTuples,
} from "./functions.js";
import { computeGlobalAnalysis, lowerEmbeds } from "./globals.js";
import {
	elementAddressTypes,
	elementTypeKey,
	markSliceOwnership,
	OwnershipContext,
	takesElementAddress,
} from "./ownership.js";

export { elementAddressTypes, elementTypeKey, takesElementAddress };

class LowerResult {
	constructor() {
		// Map<ASTNode (FuncDecl, MethodDecl, FuncLit), Set<string>>
		this.boxedVars = new Map();
		// Map<ASTNode, OwnershipContext>
		this.ownership = new Map();
		// Map<ASTNode, Object>
		this.functions = new Map();
		// Map<string, Array<{ methodName: string, embedName: string }>>
		this.embeddedStubs = new Map();
		// Map<ASTNode, CaptureAnalysis>
		this.captures = new Map();
		// Map<ASTNode, Set<string>>
		this.escapes = new Map();
		// Set<string>
		this.neverAssignedGlobals = new Set();
		// Set<string>
		this.initPathFunctions = new Set();
		// Map<ASTNode, Array<string>>
		this.cachedGlobalsByFunc = new Map();
		// True when some code takes `&xs[i]` (see takesElementAddress)
		this.elemAddrTaken = false;
		// Numbers this result's iterator state variables from 1. Owned here (not
		// module state) so synthesized functions lowered later share the sequence.
		this.iterCtx = { iterStateCounter: 0 };
	}
}

/**
 * Runs the per-function analyses for `d` and records them in `res`.  Also
 * used for synthesized functions (the package-level initializer).
 */
export function lowerFunction(res, d) {
	if (!d.body) return;
	// Defer ownership first: a defer in a range-over-func loop body registers
	// on the enclosing function, and the yield closures capture the owner's
	// defer cell (see src/lower/functions.js).
	markDeferOwnersForDecl(d, res.iterCtx);
	const boxed = scanAddressTaken(d.body, new Set());
	res.boxedVars.set(d, boxed);
	res.ownership.set(d, new OwnershipContext(d.body));
	res.functions.set(d, {
		hasDefer: hasDefer(d.body, d),
		namedReturns: extractNamedReturns(d),
	});
	res.captures.set(d, analyzeCaptures(d, res.iterCtx));

	const escapingParams = new Set();
	for (const p of d.params ?? []) {
		if (p.name && p.name !== "_" && paramEscapes(d.body, p.name)) {
			escapingParams.add(p.name);
		}
	}
	res.escapes.set(d, escapingParams);
}

/**
 * Runs lowering analyses across an AST or collection of programs, returning side-tables.
 * @param {Object} programOrPrograms
 * @param {Object} checker
 * @returns {LowerResult}
 */
export function lower(programOrPrograms, checker = null) {
	const res = new LowerResult();
	const programs = Array.isArray(programOrPrograms)
		? programOrPrograms
		: [programOrPrograms];

	lowerBuiltinValues(programs);
	splitForwardedTuples(programs);
	normalizeDefers(programs);
	lowerEmbeds(programs);

	res.elemAddrTaken = programs.some((p) => takesElementAddress(p?.decls));

	// 1. Aggregate methods across all files in the package
	const methodMap = new Map();
	for (const program of programs) {
		for (const d of program?.decls ?? []) {
			if (d.kind === "MethodDecl" && d.recvType?.name) {
				const recvTypeName = d.recvType.name;
				if (!methodMap.has(recvTypeName)) methodMap.set(recvTypeName, []);
				methodMap.get(recvTypeName).push(d);
			}
		}
	}

	// 2. Perform lowering passes
	for (const program of programs) {
		if (!program?.decls) continue;

		for (const d of program.decls) {
			if (d.kind === "FuncDecl" || d.kind === "MethodDecl") {
				lowerFunction(res, d);
			}
		}

		// Compute embedded stubs for structs
		if (checker) {
			for (const d of program.decls) {
				if (d.kind === "TypeDecl" && d.type?.kind === "StructType") {
					const methods = methodMap.get(d.name) ?? [];
					const stubs = computeEmbeddedStubs(d.name, methods, checker);
					res.embeddedStubs.set(d.name, stubs);
				}
			}
		}
	}

	// 3. Compute package-level global analysis
	const { neverAssignedGlobals, initPathFunctions, cachedGlobalsByFunc } =
		computeGlobalAnalysis(programs, checker);
	res.neverAssignedGlobals = neverAssignedGlobals;
	res.initPathFunctions = initPathFunctions;
	res.cachedGlobalsByFunc = cachedGlobalsByFunc;

	return res;
}

// Lowering units already prepared: a declaration, or one spec of a `var` /
// `const` block (the shallow wrappers the linker builds around reached specs
// share their specs with the original).  `strictLowered` tracks the strict-mode
// passes separately: a unit prepared without `strict` may be prepared again
// with it.
const lowered = new WeakSet();
const strictLowered = new WeakSet();

const isBlockDecl = (d) => d.kind === "VarDecl" || d.kind === "ConstDecl";

function unitsOf(d) {
	return isBlockDecl(d) ? (d.decls ?? []) : [d];
}

// A copy of `programs` holding only the declarations (and block specs) that
// `done` has not seen.  Null when everything has been.
function pendingPrograms(programs, done) {
	let any = false;
	const pending = programs.map((p) => {
		const decls = [];
		for (const d of p?.decls ?? []) {
			if (!isBlockDecl(d)) {
				if (!done.has(d)) decls.push(d);
				continue;
			}
			const specs = (d.decls ?? []).filter((s) => !done.has(s));
			if (specs.length === 0) continue;
			decls.push(
				specs.length === (d.decls ?? []).length ? d : { ...d, decls: specs },
			);
		}
		if (decls.length > 0) any = true;
		return { ...p, decls };
	});
	return any ? pending : null;
}

function markDone(programs, done) {
	for (const p of programs)
		for (const d of p?.decls ?? []) for (const u of unitsOf(d)) done.add(u);
}

/**
 * Runs the passes that rewrite the AST in place (forwarded-tuple splitting,
 * defer normalisation, embed lowering and, with `strict`, the index and nil
 * check elision marks) once per lowering unit.  Call it before the programs are
 * stored or frozen: later calls, also on shallow wrappers of the same decls and
 * specs, find the units done and touch nothing.  `context` lists the programs
 * whose function names `defer` normalisation resolves callees against, when
 * `programs` holds only some of them.
 */
export function prepareLoweredPrograms(
	programs,
	{ strict = false, context = null, checker = null } = {},
) {
	const shared = pendingPrograms(programs, lowered);
	if (shared) {
		lowerBuiltinValues(shared);
		splitForwardedTuples(shared);
		normalizeDefers(shared, context);
		lowerEmbeds(shared);
		// Slice ownership marks for the JS backend's in-place appends (see
		// src/lower/ownership.js); they ride along with the unit, so code
		// generation only reads them.
		for (const p of shared)
			for (const d of p?.decls ?? [])
				if (d.kind === "FuncDecl" || d.kind === "MethodDecl")
					markSliceOwnership(d, checker);
		markDone(shared, lowered);
	}
	if (!strict) return;
	const marks = pendingPrograms(programs, strictLowered);
	if (!marks) return;
	for (const p of marks) {
		markInBoundsIndexes(p);
		markRedundantNilChecks(p, (d) => comparesToNil(d.body, d.recvName));
	}
	markDone(marks, strictLowered);
}
