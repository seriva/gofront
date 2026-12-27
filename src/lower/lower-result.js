// src/lower/lower-result.js
// The side-tables one lowering run produces (v3.0.0 side-table migration):
// extracted from src/lower/index.js unchanged, so `lower()` and the WASM
// backend keep building the same record.  01-prep/03 adds the
// lowering-migration maps covering the backend/link/compiler reads on top of
// these fields.

export class LowerResult {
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
