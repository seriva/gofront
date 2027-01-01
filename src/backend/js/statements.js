import {
	bindLhsOperands,
	bodyRedeclares,
	expandPromotedLhs,
	forEachChild,
	hasCallOrReceive,
	hasOrderedOp,
	isIntRangeType,
	isMapRangeType,
	isRangeFor,
	isStringRangeType,
	lhsOperandBinds,
	loopVarsCapturedInLoop,
	ownFlagName,
	someChild,
} from "../../lower/index.js";
import {
	anyKind,
	is64BitInt,
	isComplex,
	isComplex64,
	isTypedArraySlice,
	ownStructFields,
} from "../../typechecker/types.js";
import { jsMemberName, jsSafeName } from "./names.js";

/** @typedef {import('./index.js').CodeGen} CodeGen */

// Nodes an unlabeled `break` inside them belongs to, not to an enclosing
// type switch.
const BREAK_SCOPES = new Set([
	"ForStmt",
	"SwitchStmt",
	"TypeSwitchStmt",
	"FuncLit",
]);

// The same variable or field chain (`x`, `n.Children`) on both sides.
const sameChain = (a, b) =>
	a.kind === b.kind &&
	(a.kind === "Ident"
		? a.name === b.name && a.name !== "_"
		: a.kind === "SelectorExpr" &&
			a.field === b.field &&
			sameChain(a.expr, b.expr));

// `x = x[lo:hi]` (no max) with the same chain on both sides.
const isSelfResliceShape = (stmt) =>
	stmt.op === "=" &&
	stmt.lhs.length === 1 &&
	stmt.rhs.length === 1 &&
	stmt.rhs[0].kind === "SliceExpr" &&
	!stmt.rhs[0].max &&
	sameChain(stmt.lhs[0], stmt.rhs[0].expr);

// Pure expressions (the slice chain of a `__rcs` sync) that read the same
// value after the write as before it: literals, variables and fields not
// assigned by the statement, `len` and `cap`, and arithmetic over those.
const isStableIndex = (e, assigned, info = null) => {
	switch (e?.kind) {
		case "BasicLit":
			return true;
		case "Ident":
			return !assigned.has(e.name);
		case "SelectorExpr":
			return !info?.isMethodValue(e) && isStableIndex(e.expr, assigned, info);
		case "ParenExpr":
			return isStableIndex(e.expr, assigned, info);
		case "UnaryExpr":
			return e.op !== "<-" && isStableIndex(e.operand, assigned, info);
		case "BinaryExpr":
			return (
				isStableIndex(e.left, assigned, info) &&
				isStableIndex(e.right, assigned, info)
			);
		case "CallExpr": {
			const bn = info?.builtinNameOf(e);
			return (
				(bn === "len" || bn === "cap") &&
				e.args.every((a) => isStableIndex(a, assigned, info))
			);
		}
		default:
			return false;
	}
};

const isLenCap = (e, info = null) => {
	const bn = info?.builtinNameOf(e);
	return e.kind === "CallExpr" && (bn === "len" || bn === "cap");
};

// A call (other than `len`/`cap`), receive or await in `n` (not inside a
// function literal): it may change variables and fields.
const hasCall = (n, info = null) => {
	if (Array.isArray(n)) return n.some((c) => hasCall(c, info));
	if (!n || typeof n !== "object" || typeof n.kind !== "string") return false;
	if (n.kind === "FuncLit") return false;
	if (n.kind === "AwaitExpr" || (n.kind === "CallExpr" && !isLenCap(n, info)))
		return true;
	if (n.kind === "UnaryExpr" && n.op === "<-") return true;
	return someChild(n, (c) => hasCall(c, info));
};

// An `await` in `n` (not inside a function literal).
const hasAwait = (n) => {
	if (Array.isArray(n)) return n.some(hasAwait);
	if (!n || typeof n !== "object" || typeof n.kind !== "string") return false;
	if (n.kind === "FuncLit") return false;
	if (n.kind === "AwaitExpr") return true;
	return someChild(n, hasAwait);
};

// A call in a left-hand index or on the right-hand side of the statement.
const stmtHasCall = (lhs, stmt, info = null) =>
	lhs.some((e) => hasCall(e.index, info)) ||
	(stmt.kind === "AssignStmt" && hasCall(stmt.rhs, info));

// A multi-assign with a field or `*p` left-hand side: it may reassign the
// slice chain of an index write, whose sync must then use the old slice.
const reassignsChains = (lhs, stmt) =>
	stmt.kind === "AssignStmt" &&
	lhs.length > 1 &&
	lhs.some(
		(e) =>
			e.kind === "SelectorExpr" || (e.kind === "UnaryExpr" && e.op === "*"),
	);

// Index of a `__rcs` sync that can be evaluated again after the write:
// constants, and, when `vars` (a single-LHS statement without calls), unboxed
// variables, with `len`/`cap` and arithmetic over those.  Any other index
// is bound to a temporary first, so the write and the sync use one value.
const isReusableIndex = (e, vars, isBoxed, isConst, info = null) => {
	if (isConst(e) || e?.kind === "BasicLit") return true;
	switch (e?.kind) {
		case "Ident":
			return vars && !isBoxed(e);
		case "ParenExpr":
			return isReusableIndex(e.expr, vars, isBoxed, isConst, info);
		case "UnaryExpr":
			return (
				(e.op === "-" || e.op === "+" || e.op === "^") &&
				isReusableIndex(e.operand, vars, isBoxed, isConst, info)
			);
		case "BinaryExpr":
			return (
				isReusableIndex(e.left, vars, isBoxed, isConst, info) &&
				isReusableIndex(e.right, vars, isBoxed, isConst, info)
			);
		case "CallExpr":
			return (
				isLenCap(e, info) &&
				e.args.every((a) => isReusableIndex(a, vars, isBoxed, isConst, info))
			);
		default:
			return false;
	}
};

// Adds the name of every identifier under `n` to `into`.
const collectIdentNames = (n, into) => {
	if (Array.isArray(n)) {
		for (const c of n) collectIdentNames(c, into);
		return;
	}
	if (!n || typeof n !== "object") return;
	if (n.kind === "Ident") into.add(n.name);
	someChild(n, (c) => {
		collectIdentNames(c, into);
		return false;
	});
};

// Method-name dispatch for genStmt — string values add no static call edges.
const STMT_GEN_DELEGATE = {
	VarDecl: "genVarDecl",
	ConstDecl: "genConstDecl",
	DefineStmt: "_genDefineStmt",
	AssignStmt: "_genAssignStmt",
	ReturnStmt: "_genReturnStmt",
	ForStmt: "genFor",
	SwitchStmt: "genSwitch",
	TypeSwitchStmt: "genTypeSwitch",
	BranchStmt: "_genBranchStmt",
	TemplMount: "_genTemplMountStmt",
};

// True when `n` reads an identifier named in `names`.
const readsAny = (n, names) => {
	if (Array.isArray(n)) return n.some((c) => readsAny(c, names));
	if (!n || typeof n !== "object") return false;
	if (n.kind === "Ident" && names.has(n.name)) return true;
	return someChild(n, (c) => readsAny(c, names));
};

// A `var` or `const` group of several specs, as one declaration per spec: a
// spec's scope starts after it, so each one may shadow on its own.
const splitDecl = (stmt) =>
	(stmt.kind === "VarDecl" || stmt.kind === "ConstDecl") &&
	stmt.decls.length > 1
		? stmt.decls.map((d) => ({ ...stmt, decls: [d] }))
		: [stmt];

/** @type {ThisType<CodeGen>} */
export const statementGenMethods = {
	genBlock(block) {
		let nested = 0;
		const earlier = new Set();
		for (const stmt of block.stmts.flatMap(splitDecl)) {
			if (this._definesShadowedRead(stmt)) {
				const srcLine = stmt._line ?? null;
				this._emitOwnClears(stmt, srcLine);
				this._genShadowingDefine(stmt);
				this._emitOwnSets(stmt, srcLine);
				nested++;
			} else if (this._definesAfterOuterUse(stmt, earlier)) {
				this.line("{");
				this.indent++;
				nested++;
				this.genStmt(stmt);
			} else {
				this.genStmt(stmt);
			}
			collectIdentNames(stmt, earlier);
		}
		for (; nested > 0; nested--) {
			this.indent--;
			this.line("}");
		}
	},

	// `err = nil; _, err := g()` where `err` is an outer variable used earlier
	// in this block: JS `let` would put those uses in its temporal dead zone,
	// so the rest of the block moves into a nested block.
	_definesAfterOuterUse(stmt, earlier) {
		if (earlier.size === 0) return false;
		return this._declaredNames(stmt).some((n) => earlier.has(n));
	},

	// The names a `:=`, `var` or `const` statement newly declares.
	_declaredNames(stmt) {
		if (stmt.kind === "DefineStmt")
			return stmt.lhs
				.filter((l) => !l._redecl && l.name !== "_")
				.map((l) => l.name);
		if (stmt.kind === "VarDecl" || stmt.kind === "ConstDecl")
			return stmt.decls.flatMap((d) => d.names).filter((n) => n !== "_");
		return [];
	},

	// `x := f(x)` declaring a new `x` that its own right-hand side reads (the
	// outer `x`): JS `let` would put the read in its temporal dead zone.
	_definesShadowedRead(stmt) {
		const names = new Set(this._declaredNames(stmt));
		if (names.size === 0) return false;
		if (stmt.kind === "DefineStmt") return readsAny(stmt.rhs, names);
		return stmt.decls.some((d) => !d._embedData && readsAny(d.value, names));
	},

	// Emits an `if`/`switch` init statement, then `body`; an init that reads the
	// name it declares goes through `_genShadowingDefine`.
	_genScopedInit(init, body) {
		const shadowing = this._definesShadowedRead(init);
		if (shadowing) {
			const srcLine = init._line ?? null;
			this._emitOwnClears(init, srcLine);
			this._genShadowingDefine(init);
			this._emitOwnSets(init, srcLine);
		} else this.genStmt(init);
		body();
		if (shadowing) {
			this.indent--;
			this.line("}");
		}
	},

	// Evaluates the right-hand side in the enclosing scope, then opens a nested
	// block (closed at the end of the enclosing block) that declares the names.
	_genShadowingDefine(stmt) {
		if (stmt.kind !== "DefineStmt") return this._genShadowingDecl(stmt);
		if (this._isCommaOkMapExpr(stmt, stmt.rhs[0])) {
			const node = stmt.rhs[0];
			this._tmpCounter = (this._tmpCounter ?? 0) + 1;
			const m = `__sm${this._tmpCounter}`;
			const k = `__sk${this._tmpCounter}`;
			this.line(
				`const ${m} = ${this.genExpr(node.expr)}, ${k} = ${this.genExpr(node.index)};`,
			);
			this.line("{");
			this.indent++;
			this._genCommaOkMapIndex(stmt, node, true, { map: m, key: k });
			return;
		}
		const rhs = this._defineRhs(stmt);
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const tmp = `__t${this._tmpCounter}`;
		const all = rhs.length === 1 ? rhs[0] : `[${rhs.join(", ")}]`;
		this.line(`const ${tmp} = ${all};`);
		this.line("{");
		this.indent++;
		this._genDefineStmt(
			stmt,
			rhs.length === 1 ? [tmp] : rhs.map((_, i) => `${tmp}[${i}]`),
		);
	},

	// `var y = y + 1` / `const y = y * 2`: the same, for a one-spec declaration.
	_genShadowingDecl(stmt) {
		const spec = stmt.decls[0];
		const srcLine = spec._line ?? stmt._line ?? null;
		this._emitOwnClears(spec, srcLine);
		if (spec._commaOk) {
			this._genShadowingDefine(this._varSpecAsDefine(spec));
			this._emitOwnSets(spec, srcLine);
			return;
		}
		const isVar = stmt.kind === "VarDecl";
		const { vals, paired } = isVar
			? this._varSpecValues(spec)
			: { vals: spec.value.map((v) => this.genExpr(v)), paired: true };
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const tmp = `__t${this._tmpCounter}`;
		this.line(
			`const ${tmp} = ${vals.length === 1 ? vals[0] : `[${vals.join(", ")}]`};`,
		);
		this.line("{");
		this.indent++;
		const refs = vals.length === 1 ? [tmp] : vals.map((_, i) => `${tmp}[${i}]`);
		if (isVar)
			this._emitVarBindings(spec.names, refs, paired, this._specDecls(spec));
		else this._emitConstBindings(spec.names, refs);
		this._emitOwnSets(spec, srcLine);
	},

	// `m[k]` of a non-strict comma-ok: a missing key reads as the scalar zero
	// value, not `undefined`.
	_nonStrictMapRead(mapExpr, keyExpr, valType, copyVal) {
		const zero = valType ? this.zeroValueForType(valType) : "";
		const read = `${mapExpr}[${keyExpr}]`;
		if (/^(0n?|""|false)$/.test(zero)) return `(${read} ?? ${zero})`;
		return copyVal(
			this._aggregateBase(valType) ? `(${read} ?? ${zero})` : read,
		);
	},

	// Shared helper for comma-ok map index in both DefineStmt and AssignStmt.
	// `pre` carries the map and key already evaluated (a shadowing declaration
	// reads them before its names exist).
	// With `collect`, the `[index, value JS]` of each binding is pushed there
	// instead of being emitted (a `for` initializer declares them itself).
	_genCommaOkMapIndex(stmt, rhsNode, isDefine, pre = null, collect = null) {
		// `__mhas` is an own-property check: a map JS code created keeps its
		// prototype, and inherited properties are not Go keys.
		this.useHelper("maprt");
		// Go evaluates the target operands before the map and key.
		const hoisted = isDefine ? null : this._hoistLhsOperands(stmt, true);
		for (const l of hoisted?.lines ?? []) this.line(l);
		const mapExpr = pre?.map ?? this.genExpr(rhsNode.expr);
		const keyExpr = pre?.key ?? this.genExpr(rhsNode.index);
		const targets = (hoisted?.lhs ?? stmt.lhs).map((l) => this._storeTarget(l));
		// A name `:=` reuses is stored into, not declared again; an
		// address-taken variable lives in a `{ value }` box.
		const bind = (i, js) => {
			const l = stmt.lhs[i];
			if (collect) return collect.push([i, js]);
			if (!isDefine || l._redecl) return this._storeInto(targets[i], js);
			const boxed = this._isBoxed(l);
			this.line(`let ${l.name} = ${boxed ? this._boxInitJs(l, js) : js};`);
		};
		const [vL, okL] = stmt.lhs;
		// A struct or array map value is a copy, not the stored value.
		const valType = rhsNode._mapValueType;
		const copyVal = (js) => this._copyValueJs(valType, js);
		if (isDefine && !this.strict) {
			// Both reads use the map and key: a call in either runs once.
			let m = mapExpr;
			let k = keyExpr;
			if (hasCallOrReceive([rhsNode.expr, rhsNode.index], this._typeInfo)) {
				this._tmpCounter = (this._tmpCounter ?? 0) + 1;
				m = `__m${this._tmpCounter}`;
				k = `__k${this._tmpCounter}`;
				this.line(`const ${m} = ${mapExpr}, ${k} = ${keyExpr};`);
			}
			if (vL.name !== "_")
				bind(0, this._nonStrictMapRead(m, k, valType, copyVal));
			if (okL.name !== "_") bind(1, `__mhas(${m}, ${k})`);
			return;
		}
		const zero = rhsNode._mapValueType
			? this.zeroValueForType(rhsNode._mapValueType)
			: "undefined";
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const mTmp = `__m${this._tmpCounter}`;
		const kTmp = `__k${this._tmpCounter}`;
		this.line(`const ${mTmp} = ${mapExpr}, ${kTmp} = ${keyExpr};`);
		if (vL.name !== "_")
			bind(
				0,
				`__mhas(${mTmp}, ${kTmp}) ? ${copyVal(`${mTmp}[${kTmp}]`)} : ${zero}`,
			);
		if (okL.name !== "_") bind(1, `__mhas(${mTmp}, ${kTmp})`);
	},

	// A copy of the value `js` of `type`: a struct or array (also one held by
	// a type parameter) is a reference in JS.
	_copyValueJs(type, js) {
		return this._aggregateBase(type) || type?.kind === "typeParam"
			? this._cloneJs(type, js)
			: js;
	},

	genStmt(stmt) {
		// Record source mapping for the first line this statement produces
		const srcLine = stmt._line ?? null;
		const _line0 = this.out.length;
		// A use that aliases an owned slice clears its flag before the statement
		// runs, so the statement's own `__apo` copies instead of pushing in place.
		// `if`/`switch`/`type-switch` with an init clause run their init first
		// (emitting its own clears and sets) and clear for their condition/tag
		// right after the init.
		const deferOwnClears =
			Boolean(stmt.init) &&
			(stmt.kind === "IfStmt" ||
				stmt.kind === "SwitchStmt" ||
				stmt.kind === "TypeSwitchStmt");
		if (!deferOwnClears) this._emitOwnClears(stmt, srcLine);
		const bound = new Map();
		const syncs =
			stmt.kind === "AssignStmt"
				? this._resliceSyncs(stmt.lhs, stmt, false, bound)
				: stmt.kind === "IncDecStmt"
					? this._resliceSyncs([stmt.expr], stmt, false, bound)
					: null;
		// The statement is generated with the targets whose operands
		// `_resliceSyncs` bound to temporaries.
		if (bound.size) stmt = this._withBoundTargets(stmt, bound);
		switch (stmt.kind) {
			case "TypeDecl":
				{
					const start = this.out.length;
					this.genTypeDeclWithMethods(stmt, []);
					this._hoistLocalClass(stmt, start);
				}
				break;
			case "IncDecStmt": {
				const complexIncDec = this._complexIncDecOf(stmt);
				if (complexIncDec) {
					this._genAssignStmt(complexIncDec);
					break;
				}
				if (this._genNilFaultIncDec(stmt)) break;
				this._markIndexLvalues([stmt.expr]);
				this._markDerefOpTarget(stmt.expr);
				if (stmt.expr.kind === "IndexExpr" && stmt.expr._mapValueType) {
					this._genMapIncDec(stmt, srcLine);
					break;
				}
				const is64 = is64BitInt(this._typeOf(stmt.expr));
				if (
					(this.strict || is64 || this._isFloat32(this._typeOf(stmt.expr))) &&
					this._genStrictCompound(
						stmt.expr,
						stmt.op === "++" ? "+" : "-",
						is64 ? "1n" : "1",
						srcLine,
					)
				)
					break;
				this.line(`${this.genExpr(stmt.expr)}${stmt.op};`, srcLine);
				break;
			}
			case "ExprStmt":
				this.line(this._exprStatement(this.genExpr(stmt.expr)));
				break;
			case "IfStmt":
				if (stmt.init) {
					this.line("{");
					this.indented(() => {
						this._genScopedInit(stmt.init, () => {
							this._emitOwnClears(stmt, srcLine);
							this._genIf(stmt);
						});
					});
					this.line("}");
				} else {
					this._genIf(stmt);
				}
				break;
			case "DeferStmt":
				// A deferred native call runs the Go body.
				this._withoutNatives(() =>
					this.line(`__defers.push(() => { ${this.genExpr(stmt.call)}; });`),
				);
				break;
			case "LabeledStmt": {
				// Stacked labels (`a: b: for ...`) all stay attached to the loop.
				const labels = [stmt.label];
				let body = stmt.body;
				while (body?.kind === "LabeledStmt") {
					labels.push(body.label);
					body = body.body;
				}
				if (body?.kind === "ForStmt") this._forLabels.set(body, labels);
				const hoisted = this._hoistForInit(body);
				for (const label of labels) this.line(`${jsSafeName(label)}:`);
				// Labels in scope of the JS function being emitted (see
				// `_emitIterTargetDispatch`).
				const prevLabels = this._jsLabels ?? [];
				const loop = body?.kind === "ForStmt";
				this._jsLabels = [
					...prevLabels,
					...labels.map((name) => ({ name, loop })),
				];
				try {
					this.genStmt(body);
				} finally {
					this._jsLabels = prevLabels;
				}
				if (hoisted) this._closeHoistedForInit();
				break;
			}
			case "Block":
				this.line("{");
				this.indented(() => this.genBlock(stmt));
				this.line("}");
				break;
			default: {
				const m = STMT_GEN_DELEGATE[stmt.kind];
				if (m) {
					this[m](stmt);
					break;
				}
				throw new Error(`CodeGen: unhandled statement kind '${stmt.kind}'`);
			}
		}
		// A store of a fresh array or an owning append sets the flag after the
		// statement, once its own `__apo` has read the flag it started with.
		this._emitOwnSets(stmt, srcLine);
		this._emitResliceSyncs(syncs);
		// Record source mapping: first output line this statement produced
		if (srcLine != null && this.out.length > _line0) {
			this._srcMappings.push({
				genLine: _line0,
				srcLine: srcLine - 1,
				srcFileIdx: this._currentSrcFileIdx,
			});
		}
	},

	_isCommaOkMapExpr(stmt, rhsNode) {
		if (stmt._commaOkMap) return true;
		const t = this._typeOf(rhsNode?.expr);
		const underlying = t?.kind === "named" ? t.underlying : t;
		return (
			stmt.rhs.length === 1 &&
			stmt.lhs.length === 2 &&
			rhsNode?.kind === "IndexExpr" &&
			underlying?.kind === "map"
		);
	},

	_genDefineSingleVar(lhs, rhs, redecls, nodes) {
		const ref = this._varRef(nodes?.[0], lhs[0]);
		const isBoxed = this._isBoxed(ref);
		if (redecls[0]) {
			if (isBoxed)
				this._storeInto(this._storeTarget({ kind: "Ident", ...ref }), rhs[0]);
			else this.line(`${lhs[0]} = ${rhs[0]};`);
		} else {
			const val = isBoxed ? this._boxInitJs(ref, rhs[0]) : rhs[0];
			this.line(`let ${lhs[0]} = ${val};`);
		}
	},

	_genDefineMixedRedecl(lhs, rhs, redecls, nodes) {
		// `x, y := 2, x` reads the old `x`: evaluate every value first.
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const tmp = `__t${this._tmpCounter}`;
		const all = rhs.length === 1 ? rhs[0] : `[${rhs.join(", ")}]`;
		this.line(`const ${tmp} = ${all};`);
		for (let i = 0; i < lhs.length; i++) {
			if (lhs[i] === "_") continue;
			this._genDefineSingleVar(
				[lhs[i]],
				[`${tmp}[${i}]`],
				[redecls[i]],
				[nodes[i]],
			);
		}
	},

	// Address-taken variables introduced by a destructuring declaration are
	// re-bound to their { value } box.
	_boxDeclaredNames(names, nodes = []) {
		for (const [i, n] of names.entries()) {
			if (!n || n === "_") continue;
			const ref = this._varRef(nodes[i], n);
			if (this._isBoxed(ref)) this.line(`${n} = ${this._boxInitJs(ref, n)};`);
		}
	},

	_defineRhs(stmt) {
		const paired = stmt.rhs.length === stmt.lhs.length;
		return stmt.rhs.map((e, i) => {
			const l = paired ? stmt.lhs[i] : null;
			if (!l || l.name === "_") return this.genExpr(e);
			if (l._redecl) return this.genValueExpr(e);
			return this._genDeclValue(l.name, e);
		});
	},

	_genDefineStmt(stmt, preEvaluated = null) {
		const rhsNode = stmt.rhs[0];
		if (this._isCommaOkMapExpr(stmt, rhsNode)) {
			this._genCommaOkMapIndex(stmt, rhsNode, true);
			return;
		}
		const rhs = preEvaluated ?? this._defineRhs(stmt);
		const lhs = stmt.lhs.map((e) => e.name ?? this.genExpr(e));
		const redecls = stmt.lhs.map((e) => !!e._redecl);
		const anyRedecl = redecls.some((r) => r);
		if (lhs.length === 1) {
			this._genDefineSingleVar(lhs, rhs, redecls, stmt.lhs);
		} else if (!anyRedecl) {
			const rhsStr = rhs.length === 1 ? rhs[0] : `[${rhs.join(", ")}]`;
			const names = lhs.map((n) => (n === "_" ? "" : n));
			this.line(`let [${names.join(", ")}] = ${rhsStr};`);
			this._boxDeclaredNames(names, stmt.lhs);
		} else {
			this._genDefineMixedRedecl(lhs, rhs, redecls, stmt.lhs);
		}
	},

	_isComplexCompoundAssign(stmt) {
		return (
			stmt.op !== "=" &&
			stmt.lhs.length === 1 &&
			stmt.rhs.length === 1 &&
			isComplex(this._typeOf(stmt.lhs[0]))
		);
	},

	_isCommaOkAssertStmt(stmt) {
		return (
			stmt.lhs.length === 2 && stmt.rhs.length === 1 && stmt.rhs[0]._commaOk
		);
	},

	// `*p = v` (or `v = w` on an address-taken type-parameter variable): erased,
	// so the storage is either a struct (copy into it) or a `{ value }` box.
	_isTypeParamBoxedTarget(l) {
		return (
			l.kind === "Ident" &&
			this._isBoxed(l) &&
			Boolean(this._boxedTypeParamCond(l))
		);
	},

	_isTypeParamStoreTarget(l) {
		return this._isTypeParamDerefTarget(l) || this._isTypeParamBoxedTarget(l);
	},

	_isTypeParamDerefAssign(stmt) {
		if (stmt.lhs.length !== 1 || stmt.rhs.length !== 1 || stmt.op !== "=")
			return false;
		return this._isTypeParamStoreTarget(stmt.lhs[0]);
	},

	_isTypeParamDerefTarget(l) {
		return (
			l.kind === "UnaryExpr" &&
			l.op === "*" &&
			this._typeOf(l.operand)?.base?.kind === "typeParam"
		);
	},

	// `*a, *b = *b, *a` or `a, b = b, a` with type-parameter pointers or boxed
	// type-parameter vars: not a settable JS destructuring target, so evaluate
	// the right-hand side into temporaries and assign each target via `_storeInto`.
	_hasTypeParamDerefTarget(stmt) {
		return (
			stmt.op === "=" &&
			stmt.lhs.length > 1 &&
			stmt.lhs.some((l) => this._isTypeParamStoreTarget(l))
		);
	},

	_genTypeParamDerefMultiAssign(stmt) {
		const n = stmt.lhs.length;
		const names = stmt.lhs.map((_, i) => `__t${i}`);
		this.line("{");
		const hoisted = this._hoistLhsOperands(stmt);
		const targets = hoisted?.lhs ?? stmt.lhs;
		this.indented(() => {
			for (const l of hoisted?.lines ?? []) this.line(l);
			if (stmt.rhs.length === n) {
				const vals = stmt.rhs.map((e, i) =>
					stmt.lhs[i].name !== "_" ? this.genValueExpr(e) : this.genExpr(e),
				);
				this.line(`const [${names.join(", ")}] = [${vals.join(", ")}];`);
			} else {
				this.line(
					`const [${names.join(", ")}] = ${this.genExpr(stmt.rhs[0])};`,
				);
			}
			targets.forEach((l, i) => {
				this._storeInto(this._storeTarget(l), names[i]);
			});
		});
		this.line("}");
	},

	_isStructDerefAssign(stmt) {
		if (stmt.lhs.length !== 1 || stmt.rhs.length !== 1 || stmt.op !== "=")
			return false;
		const l = stmt.lhs[0];
		return (
			l.kind === "UnaryExpr" &&
			l.op === "*" &&
			this._isStructPointerType(this._typeOf(l.operand))
		);
	},

	_genAssignLhsExpr(e) {
		if (e.kind === "Ident" && e.name !== "_" && this._isBoxed(e))
			return `${e.name}.value`;
		// A member a `.d.ts` declares as a method is stored to as the property it
		// is, not read as a bound method value.
		if (e.kind === "SelectorExpr")
			return this._withNodeFlag("assignTarget", e, () => this.genExpr(e));
		return e.name ?? this.genExpr(e);
	},

	_markIndexLvalues(exprs) {
		for (const e of exprs) if (e.kind === "IndexExpr") this._lvalues.add(e);
	},

	// Op-assign / inc-dec through a type-parameter pointer needs a settable
	// target: the erased pointer is a get/set wrapper (struct instantiations
	// cannot be op-assigned), so target `.value` directly.
	_markDerefOpTarget(e) {
		if (this._isTypeParamDerefTarget(e)) this._derefOpTargets.add(e);
	},

	_isStructDerefTarget(l) {
		return (
			l.kind === "UnaryExpr" &&
			l.op === "*" &&
			this._isStructPointerType(this._typeOf(l.operand))
		);
	},

	_genAssignMulti(
		stmt,
		lhs,
		rhs,
		active,
		pairs,
		derefs = null,
		mapTargets = null,
	) {
		const rhsStr = rhs.length === 1 ? rhs[0] : `[${rhs.join(", ")}]`;
		if (derefs?.some(Boolean) || mapTargets?.some(Boolean)) {
			this._genMultiAssignViaTemps(stmt, lhs, rhsStr, derefs, mapTargets);
		} else if (active.length === pairs.length) {
			this.line(`[${lhs.join(", ")}] = ${rhsStr};`);
		} else {
			this._genMultiAssignWithBlanks(stmt, lhs, rhsStr);
		}
	},

	// `x = x[lo:hi]` with the same variable or field chain on both sides:
	// the old value of `x` is replaced, so `_genSliceExpr` may copy instead
	// of building a slice view (`__reslice`).
	_markSelfReslice(stmt) {
		if (stmt.op !== "=" || stmt.lhs.length !== 1 || stmt.rhs.length !== 1)
			return;
		const r = stmt.rhs[0];
		if (r.kind !== "SliceExpr" || r.max) return;
		// A parameter or named result may alias the caller's slice: keep the
		// view.  Field chains (`n.Children = n.Children[:k]`) still copy.
		const lhs = stmt.lhs[0];
		if (lhs.kind === "Ident" && this._fnCtx?.params.has(lhs.name)) return;
		if (sameChain(stmt.lhs[0], r.expr)) this._selfReslices.add(r);
	},

	// Names of the variables and fields (`.F`) that some `x = x[lo:hi]` in the
	// program may turn into a `__reslice` copy (`_resliceSyncs`).
	_collectResliceNames(program) {
		const names = new Set();
		const visit = (n) => {
			if (Array.isArray(n)) {
				for (const c of n) visit(c);
				return;
			}
			if (!n || typeof n !== "object" || typeof n.kind !== "string") return;
			if (n.kind === "AssignStmt" && isSelfResliceShape(n)) {
				const l = n.lhs[0];
				names.add(l.kind === "Ident" ? l.name : `.${l.field}`);
			}
			forEachChild(n, visit);
		};
		visit(program.decls);
		this._resliceNames = names;
	},

	// Index writes in `lhs` whose slice may be a `__reslice` copy: each is
	// followed by `__rcs(x, i)` (`_emitResliceSyncs`), which writes the element
	// through to the copy's old array, so writes through the copy and through
	// other slices of that array keep Go's order.  An index that the statement
	// could change (`isReusableIndex`) is first bound to a temporary (not in
	// `inline` for-clause statements, which skip the sync: the write-back on
	// extension still applies).  Not covered: writes through other references to the copy.
	// Once one index is bound, every left-hand index with a call is bound too,
	// in source order and each after its operand, and so is the slice operand
	// of a synced write in a statement with a call or one that may reassign
	// the chain through a field or `*p` (`reassignsChains`; inline statements
	// skip that sync) — Go evaluates both before the right-hand side.
	// `bound` maps each target whose operands are bound to its copy with the
	// temporaries, for the caller to generate the statement with.
	_resliceSyncs(lhs, stmt, inline = false, bound = new Map()) {
		if (!this._resliceNames?.size) return null;
		const targets = this._resliceTargets(lhs, stmt);
		if (targets.size === 0) return null;
		const called = stmtHasCall(lhs, stmt, this._typeInfo);
		const moved = reassignsChains(lhs, stmt);
		const vars = lhs.length === 1 && !called;
		const reusable = (e) =>
			isReusableIndex(
				e.index,
				vars,
				(id) => this._isBoxed(id),
				(n) => Boolean(this.info?.constOf(this._infoNode(n))),
				this._typeInfo,
			);
		const out = [...targets].filter((e) => !inline || (!moved && reusable(e)));
		const operands = called || moved;
		if (!inline && (operands || out.some((e) => !reusable(e))))
			this._bindResliceOperands(lhs, targets, operands, reusable, bound);
		if (out.length === 0) return null;
		this.useHelper("slice");
		return out.map((target) => {
			const e = bound.get(target) ?? target;
			const wrapField = this._namedWrapperField(this._typeOf(e.expr), e.expr);
			const base = wrapField
				? `${this.genExpr(e.expr)}.${wrapField}`
				: this.genExpr(e.expr);
			return `__rcs(${base}, ${this.genExpr(e.index)})`;
		});
	},

	// The `_isResliceSyncTarget` writes in `lhs`.
	_resliceTargets(lhs, stmt) {
		const assigned = new Set();
		if (stmt.kind === "AssignStmt" && stmt.lhs.length > 1)
			for (const e of stmt.lhs) if (e.kind === "Ident") assigned.add(e.name);
		return new Set(lhs.filter((e) => this._isResliceSyncTarget(e, assigned)));
	},

	// Binds the left-hand operands that `_resliceSyncs` must not evaluate
	// twice to temporaries, in source order: an index after its operand, and
	// the operand of every synced write when `operands`.  Each such target
	// goes into `bound`, mapped to its copy that reads the temporaries.
	_bindResliceOperands(lhs, targets, operands, reusable, bound) {
		for (const e of lhs) {
			if (e.kind !== "IndexExpr") continue;
			const props = {};
			const bind = (key) => {
				this._tmpCounter = (this._tmpCounter ?? 0) + 1;
				const tmp = `__rci${this._tmpCounter}`;
				this.line(`const ${tmp} = ${this.genExpr(e[key])};`);
				props[key] = this._setLocalType(
					{ kind: "Ident", name: tmp },
					this._typeOf(e[key]),
				);
			};
			const t = targets.has(e);
			const index = (t && !reusable(e)) || hasCall(e.index, this._typeInfo);
			if ((t && operands) || index) bind("expr");
			if (index) bind("index");
			if (props.expr || props.index) bound.set(e, this._derive(e, props));
		}
	},

	// `stmt` (an assignment or `x++`) with the targets in `bound` replaced by
	// their copies.
	_withBoundTargets(stmt, bound) {
		const swap = (l) => bound.get(l) ?? l;
		if (stmt.kind === "AssignStmt")
			return this._derive(stmt, { lhs: stmt.lhs.map(swap) });
		const c = this._complexIncDecOf(stmt);
		const derived = this._derive(stmt, { expr: swap(stmt.expr) });
		// The swapped compound assign rides on the derived node through the
		// local overlay, so `_complexIncDecOf` answers the derived pair rather
		// than the checker's original (the spread copy would carry it).
		if (c)
			this._localComplexIncDec.set(
				derived,
				this._derive(c, { lhs: c.lhs.map(swap) }),
			);
		return derived;
	},

	// `x[i]` on a plain slice held by a chain in `_resliceNames` whose root
	// variable the statement does not reassign.
	_isResliceSyncTarget(e, assigned) {
		if (e.kind !== "IndexExpr" || e._mapValueType) return false;
		const c = e.expr;
		if (c.kind !== "Ident" && c.kind !== "SelectorExpr") return false;
		if (!this._resliceNames.has(c.kind === "Ident" ? c.name : `.${c.field}`))
			return false;
		const u =
			this._typeOf(c)?.kind === "named"
				? this._typeOf(c).underlying
				: this._typeOf(c);
		if (u?.kind !== "slice" || isTypedArraySlice(this._typeOf(c))) return false;
		let root = c;
		while (root.kind === "SelectorExpr") root = root.expr;
		return (
			root.kind === "Ident" &&
			!assigned.has(root.name) &&
			isStableIndex(c, assigned, this._typeInfo)
		);
	},

	_emitResliceSyncs(syncs) {
		if (syncs) for (const s of syncs) this.line(`${s};`);
	},

	// Writes `x$own = false` before a statement whose uses alias an owned slice
	// `x` (the ownership pass marked it, see src/lower/ownership.js): the
	// statement's own `__apo` then copies instead of pushing in place.  Only
	// names with a flag local in this function are written (see _withOwnFlags).
	_emitOwnClears(stmt, srcLine) {
		if (!this._ownFlagNames || !stmt._ownClear) return;
		for (const name of stmt._ownClear) {
			if (this._ownFlagNames.has(name))
				this.line(`${ownFlagName(name)} = false;`, srcLine);
		}
	},

	// Writes `x$own = true` after a statement that stores a fresh array or an
	// owning append into an owned slice `x`.
	_emitOwnSets(stmt, srcLine) {
		if (!this._ownFlagNames || !stmt._ownSet) return;
		for (const name of stmt._ownSet) {
			if (this._ownFlagNames.has(name))
				this.line(`${ownFlagName(name)} = true;`, srcLine);
		}
	},

	// True when `stmt` has any ownership flag update for a variable tracked in
	// this function.
	_hasOwnFlags(stmt) {
		if (!this._ownFlagNames) return false;
		return Boolean(
			stmt._ownClear?.some((n) => this._ownFlagNames.has(n)) ||
				stmt._ownSet?.some((n) => this._ownFlagNames.has(n)),
		);
	},

	// Generated `{ base, idx }` for a map element lvalue `expr`, unwrapping a
	// named map's method wrapper when present.
	_mapTargetBaseIdx(expr) {
		const wrapField = this._namedWrapperField(
			this._typeOf(expr.expr),
			expr.expr,
		);
		const base = wrapField
			? `${this.genExpr(expr.expr)}.${wrapField}`
			: this.genExpr(expr.expr);
		const idx = this.genExpr(expr.index);
		return { base, idx };
	},

	// `m[k]++` / `m[k]--`: reads with optional chaining so a `null` nil map
	// reaches `__mset` and panics with Go's nil-map message instead of TypeError.
	_genMapIncDec(stmt, srcLine) {
		this.useHelper("maprt");
		const zero = this.zeroValueForType(stmt.expr._mapValueType);
		const { base, idx } = this._mapTargetBaseIdx(stmt.expr);
		const op = stmt.op === "++" ? "+" : "-";
		const is64Val = is64BitInt(stmt.expr._mapValueType);
		const delta = is64Val ? "1n" : "1";
		const valueJs = (read) =>
			is64Val
				? this._gen64BitBinary(op, read, delta, stmt.expr._mapValueType)
				: this._mapIncDecValue(op, read, stmt.expr);
		if (
			this._hasCallExpr(stmt.expr.expr) ||
			this._hasCallExpr(stmt.expr.index)
		) {
			const rhs = valueJs(`(__m?.[__k] ?? ${zero})`);
			this.line(
				`((__m, __k) => __mset(__m, __k, ${rhs}))(${base}, ${idx});`,
				srcLine,
			);
		} else {
			const rhs = valueJs(`(${base}?.[${idx}] ?? ${zero})`);
			this.line(`__mset(${base}, ${idx}, ${rhs});`, srcLine);
		}
	},

	// Single-target `m[k] = v` or `m[k] op= v`: routes through `__mset` and
	// reads with optional chaining so a `null` nil map panics in `__mset`.
	_genMapSingleAssign(stmt, rhsJs, complexOp) {
		this.useHelper("maprt");
		const l = stmt.lhs[0];
		const valType = l._mapValueType;
		const zero = this.zeroValueForType(valType);
		const { base, idx } = this._mapTargetBaseIdx(l);
		const is64Val = is64BitInt(valType);
		const rhsVal = is64Val ? this._untypedTo64(rhsJs, stmt.rhs[0]) : rhsJs;
		if (stmt.op === "=") {
			// The operands run as arguments in order: base, key, value.
			this.line(`__mset(${base}, ${idx}, ${rhsVal});`);
			return;
		}
		const binOp = stmt.op.slice(0, -1);
		const useStrict =
			!complexOp && this._needsStrictCompoundStmt(stmt, is64Val);
		const mapCompound = (read) =>
			complexOp
				? this._genComplexArith(
						binOp,
						read,
						rhsVal,
						isComplex64(this._typeOf(l)),
					)
				: useStrict
					? this._genStrictBinary(
							binOp,
							read,
							rhsVal,
							valType,
							this._typeOf(stmt.rhs[0]),
						)
					: `${read} ${binOp === "&^" ? "& ~" : binOp} (${this._compoundShiftCount(stmt, rhsVal)})`;
		if (this._hasCallExpr(l.expr) || this._hasCallExpr(l.index)) {
			// The read and the write share one map and key: bind them.
			this.line(
				`((__m, __k) => __mset(__m, __k, ${mapCompound(`(__m?.[__k] ?? ${zero})`)}))(${base}, ${idx});`,
			);
		} else {
			this.line(
				`__mset(${base}, ${idx}, ${mapCompound(`(${base}?.[${idx}] ?? ${zero})`)});`,
			);
		}
	},

	// An untyped constant operand of a 64-bit compound assignment is a Number
	// in the output; the operator needs it as a BigInt.
	_untypedTo64(rhsVal, rhsNode) {
		if (this._typeOf(rhsNode)?.kind !== "untyped") return rhsVal;
		return this._const64Js(rhsNode, rhsVal, { fallbackBigInt: true });
	},

	_genAssignStmt(stmt) {
		this._markIndexLvalues(stmt.lhs);
		if (stmt.op !== "=") for (const l of stmt.lhs) this._markDerefOpTarget(l);
		this._markSelfReslice(stmt);
		if (this._genNilFaultStore(stmt)) return;
		// A right-hand call is bound first, so the complex path sees a temp.
		if (this._isCompoundWithCall(stmt)) {
			this._genCompoundWithCall(stmt);
			return;
		}
		if (stmt._commaOkMap) {
			this._genCommaOkMapIndex(stmt, stmt.rhs[0], false);
			return;
		}
		if (this._isCommaOkAssertStmt(stmt)) {
			this._genCommaOkTypeAssert(stmt);
			return;
		}
		if (this._isTypeParamDerefAssign(stmt)) {
			const target = this._storeTarget(stmt.lhs[0]);
			this._storeInto(target, this.genValueExpr(stmt.rhs[0]));
			return;
		}
		if (this._hasTypeParamDerefTarget(stmt)) {
			this._genTypeParamDerefMultiAssign(stmt);
			return;
		}
		if (this._isStructDerefAssign(stmt)) {
			this._genStructDerefAssign(stmt);
			return;
		}
		if (this._isStableWholeAssign(stmt)) {
			this._genStableWholeAssign(stmt);
			return;
		}
		if (this._isStableTupleAssign(stmt)) {
			this._genStableTupleAssign(stmt);
			return;
		}
		const paired = stmt.rhs.length === stmt.lhs.length && stmt.op === "=";
		const complexOp = this._isComplexCompoundAssign(stmt);
		const rhs = stmt.rhs.map((e, i) =>
			paired && stmt.lhs[i].name !== "_"
				? this.genValueExpr(e)
				: complexOp
					? this._genComplexOperand(e)
					: this.genExpr(e),
		);
		const hoisted = this._hoistLhsOperands(stmt, this._inForPost);
		const targets = hoisted?.lhs ?? stmt.lhs;
		const lhs = targets.map((e) => this._genAssignLhsExpr(e));
		// A struct pointer target is the struct itself: `_storeInto` writes
		// into the pointee's storage, which a destructuring target cannot
		// express.
		const derefs =
			lhs.length > 1
				? targets.map((l) =>
						this._isStructDerefTarget(l)
							? { ptr: this.genExpr(l.operand), type: this._typeOf(l) }
							: null,
					)
				: null;
		// A map element target is stored through `__mset` (which keeps the
		// size counter), which a destructuring target cannot express.
		const mapTargets =
			lhs.length > 1 &&
			targets.some((l) => l.kind === "IndexExpr" && l._mapValueType)
				? targets.map((l) =>
						l.kind === "IndexExpr" && l._mapValueType
							? this._mapTargetBaseIdx(l)
							: null,
					)
				: null;
		const pairs = lhs.map((l, i) => ({ l, r: rhs[i] ?? rhs[0] }));
		const active = pairs.filter((p) => p.l !== "_");
		if (active.length === 0) {
			// Every right-hand side still runs, in order.
			if (rhs.length === lhs.length)
				for (const r of rhs) this.line(this._exprStatement(r));
			else if (rhs.length > 0) this.line(this._exprStatement(rhs[0]));
		} else if (lhs.length === 1) {
			if (stmt.lhs[0].kind === "IndexExpr" && stmt.lhs[0]._mapValueType) {
				this._genMapSingleAssign(stmt, active[0].r, complexOp);
				return;
			}
			if (complexOp) {
				this._genComplexCompoundStore(stmt, active[0]);
				return;
			}
			const is64 = is64BitInt(this._typeOf(stmt.lhs[0]));
			let rhsVal = active[0].r;
			if (is64) rhsVal = this._untypedTo64(rhsVal, stmt.rhs[0]);
			if (
				this._needsStrictCompoundStmt(stmt, is64) &&
				this._genStrictCompound(
					stmt.lhs[0],
					stmt.op.slice(0, -1),
					rhsVal,
					null,
					active[0].l,
					this._typeOf(stmt.rhs[0]),
					stmt.rhs[0],
				)
			) {
				return;
			}
			const targetL =
				active[0].l.startsWith("{") && !active[0].l.startsWith("({")
					? `(${active[0].l})`
					: active[0].l;
			rhsVal = this._compoundShiftCount(stmt, rhsVal);
			if (stmt.op === "&^=") this.line(`${targetL} &= ~(${rhsVal});`);
			else this.line(`${targetL} ${stmt.op} ${rhsVal};`);
		} else if (hoisted) {
			this.line("{");
			this.indented(() => {
				for (const l of hoisted.lines) this.line(l);
				this._genAssignMulti(stmt, lhs, rhs, active, pairs, derefs, mapTargets);
			});
			this.line("}");
		} else {
			this._genAssignMulti(stmt, lhs, rhs, active, pairs, derefs, mapTargets);
		}
	},

	// Complex `target op= rhs`: the operator is `_genComplexArith`, the read
	// and the store use the same generated target.
	_genComplexCompoundStore(stmt, { l, r }) {
		const baseOp = stmt.op.slice(0, -1);
		if (!["+", "-", "*", "/"].includes(baseOp))
			throw new Error(
				`unsupported complex compound assignment operator: ${stmt.op}`,
			);
		const result = this._genComplexArith(
			baseOp,
			l,
			r,
			isComplex64(this._typeOf(stmt.lhs[0])),
		);
		this.line(`${l} = ${result};`);
	},

	// The operand of the pointer a store `l = …` writes through whose nil
	// check JS performs before the right-hand side: the pointer of `*p` /
	// `p[i]` on a pointer to a non-struct, or of a field of a struct pointer
	// (`(*p).f` included).  A plain `p.f = v` store in a `js` package needs
	// no binding: JS reads `p`, then `v`, and faults on the write, as Go
	// does; a store reading the destination (an in-place array or struct
	// store, `p.f.g`, `p.f[i]`, `p.m[k]`) faults first.  Innermost first:
	// Go evaluates it first.
	_nilFaultOperand(l) {
		let found = null;
		let outer = l;
		while (outer.kind === "ParenExpr") outer = outer.expr;
		const plainField = !this.strict && !this._aggregateBase(this._typeOf(l));
		for (let e = l; e; ) {
			if (e.kind === "ParenExpr") e = e.expr;
			else if (e.kind === "IndexExpr") e = e.expr;
			else if (e.kind === "SelectorExpr") {
				found = this._faultingPointer(e, outer, plainField) ?? found;
				e = e.expr;
			} else if (e.kind === "UnaryExpr" && e.op === "*") {
				found = this._faultingPointer(e, outer, plainField) ?? found;
				e = e.operand;
			} else break;
		}
		return found;
	},

	// The pointer of the field selector or `*p` step `e` of a store's lvalue
	// (`outer`, parentheses stripped) that `_nilFaultOperand` binds, or null.
	_faultingPointer(e, outer, plainField) {
		if (e.kind === "SelectorExpr")
			return this._isStructPointerType(this._typeOf(e.expr)) &&
				!(plainField && e === outer)
				? e.expr
				: null;
		const t = this._typeOf(e.operand);
		return e !== outer ||
			(!this._isStructPointerType(t) && t?.base?.kind !== "typeParam")
			? e.operand
			: null;
	},

	// Replaces `target` in the lvalue path `l` by `repl`, and the index of
	// each IndexExpr on the way that `indexes` maps by its bound operand
	// (copies; the AST is never written).
	_replaceLvalueOperand(l, target, repl, indexes = new Map()) {
		if (l === target) return repl;
		const key = l.kind === "UnaryExpr" ? "operand" : "expr";
		const props = {
			[key]: this._replaceLvalueOperand(l[key], target, repl, indexes),
		};
		if (indexes.has(l)) props.index = indexes.get(l);
		return this._derive(l, props);
	},

	// The operands a store into `l` (with right-hand side `rhs`, null for
	// `l++`) binds so that a nil pointer on the way faults at the store, as
	// in Go, instead of when JS reads through it: the pointer
	// (`_nilFaultOperand`) and the indexes applied after it that contain a
	// call, receive, `&&` or `||` (Go orders those with the right-hand
	// side's calls), innermost first (a variable index is read at the
	// store, as Go's compiler reads it).  Null when nothing with an effect
	// (such an index or a right-hand call) runs after that read.
	_nilFaultBinds(l, rhs) {
		const ptr = this._nilFaultOperand(l);
		if (!ptr || ptr.kind === "UnaryExpr") return null;
		const indexes = [];
		for (
			let e = l;
			e && e !== ptr;
			e = e.kind === "UnaryExpr" ? e.operand : e.expr
		)
			if (e.kind === "IndexExpr" && hasOrderedOp(e.index, this._typeInfo))
				indexes.unshift(e);
		if (!(rhs && hasCallOrReceive(rhs, this._typeInfo)) && indexes.length === 0)
			return null;
		return { ptr, indexes };
	},

	// Emits the bindings of `binds` (`_nilFaultBinds`) and returns the
	// lvalue `l` reading them.
	_emitNilFaultBinds(l, { ptr, indexes }) {
		const bind = (node) => {
			this._tmpCounter = (this._tmpCounter ?? 0) + 1;
			const name = `__np${this._tmpCounter}`;
			this.line(`const ${name} = ${this.genExpr(node)};`);
			return this._setLocalType({ kind: "Ident", name }, this._typeOf(node));
		};
		const ref = bind(ptr);
		const bound = new Map(indexes.map((e) => [e, bind(e.index)]));
		return this._replaceLvalueOperand(l, ptr, ref, bound);
	},

	// The bindings (`_nilFaultBinds`) the single store `stmt` needs, or null.
	_nilFaultStmtBinds(stmt) {
		if (
			stmt.op === ":=" ||
			stmt.lhs.length !== 1 ||
			stmt.rhs.length !== 1 ||
			stmt._nilBound
		)
			return null;
		return this._nilFaultBinds(stmt.lhs[0], stmt.rhs[0]);
	},

	// `p.A = f()` / `p[i] = f()` / `g().Arr[h()] op= v` through a nil
	// pointer: Go evaluates the pointer, the indexes and the right-hand side,
	// and only then panics on the store, while the generated target faults
	// reading through the pointer first.  The pointer, the indexes and a
	// right-hand call are bound before the store.
	_genNilFaultStore(stmt) {
		const binds = this._nilFaultStmtBinds(stmt);
		if (!binds) return false;
		const r = stmt.rhs[0];
		this.line("{");
		this.indented(() => {
			const lhs = this._emitNilFaultBinds(stmt.lhs[0], binds);
			let rhs = r;
			if (hasCallOrReceive(r, this._typeInfo)) {
				this._tmpCounter = (this._tmpCounter ?? 0) + 1;
				const val = `__nv${this._tmpCounter}`;
				this.line(`const ${val} = ${this.genExpr(r)};`);
				rhs = this._setLocalType({ kind: "Ident", name: val }, this._typeOf(r));
			}
			this._genAssignStmt(
				this._derive(stmt, { _nilBound: true, lhs: [lhs], rhs: [rhs] }),
			);
		});
		this.line("}");
		return true;
	},

	// The range assignment `for k, v = range x` storing `valueJs` of each
	// `[target, valueJs]` pair, as the assignment `k, v = …`: the operands
	// a store through a nil pointer binds (`_nilFaultBinds`) are evaluated
	// for every target before the first store.
	_emitRangeAssigns(pairs) {
		const bound = pairs.map(([e, js]) => {
			const binds = e ? this._nilFaultBinds(e, null) : null;
			return [binds ? this._emitNilFaultBinds(e, binds) : e, js];
		});
		for (const [e, js] of bound) this._emitRangeVar(e, js, true);
	},

	// `g().Arr[h()]++` through a nil pointer: as `_genNilFaultStore`.
	_genNilFaultIncDec(stmt) {
		if (stmt._nilBound) return false;
		const binds = this._nilFaultBinds(stmt.expr, null);
		if (!binds) return false;
		this.line("{");
		this.indented(() => {
			const expr = this._emitNilFaultBinds(stmt.expr, binds);
			this.genStmt(this._derive(stmt, { _nilBound: true, expr }));
		});
		this.line("}");
		return true;
	},

	// `x op= f()` where `f` may change `x`: Go runs the call before it reads
	// the target (`x = x op f()`), so the call's value is bound first.  A
	// complex target that contains a call is bound the same way: the complex
	// operator reads the target as well as storing to it.
	_isCompoundWithCall(stmt) {
		return (
			stmt.op !== "=" &&
			stmt.op !== ":=" &&
			stmt.lhs.length === 1 &&
			stmt.rhs.length === 1 &&
			(hasCallOrReceive(stmt.rhs, this._typeInfo) ||
				(isComplex(this._typeOf(stmt.lhs[0])) &&
					hasCallOrReceive(stmt.lhs, this._typeInfo)))
		);
	},

	// Target operands that contain a call run first, in source order, then the
	// right-hand call, then the read and the store.
	_genCompoundWithCall(stmt) {
		this.line("{");
		this.indented(() => {
			const l = stmt.lhs[0];
			const props = {};
			const bind = (key) => {
				const operand = l[key];
				if (!hasCallOrReceive(operand, this._typeInfo)) return;
				this._tmpCounter = (this._tmpCounter ?? 0) + 1;
				const name = `__h${this._tmpCounter}`;
				this.line(`const ${name} = ${this.genExpr(operand)};`);
				props[key] = this._setLocalType(
					{ kind: "Ident", name },
					this._typeOf(operand),
				);
			};
			if (l.kind === "IndexExpr") {
				bind("expr");
				bind("index");
			} else if (
				l.kind === "SelectorExpr" &&
				!this.info?.isMethodExpr(this._infoNode(l))
			) {
				bind("expr");
			} else if (l.kind === "UnaryExpr" && l.op === "*") {
				bind("operand");
			}
			const r = stmt.rhs[0];
			this._tmpCounter = (this._tmpCounter ?? 0) + 1;
			const name = `__r${this._tmpCounter}`;
			this.line(`const ${name} = ${this.genExpr(r)};`);
			const synth = this._setLocalType(
				{ kind: "Ident", name },
				this._typeOf(r),
			);
			this._genAssignStmt(
				this._derive(stmt, {
					lhs: Object.keys(props).length ? [this._derive(l, props)] : stmt.lhs,
					rhs: [synth],
				}),
			);
		});
		this.line("}");
	},

	// `k, xs[k] = 1, 5`: Go evaluates the operands of every index and field
	// target before any assignment, but a JS destructuring target reads its
	// operands after the earlier ones are stored.  Operands that mention a
	// variable assigned by the same statement are bound to temporaries first.
	// When a call appears anywhere in the statement, Go also runs the target
	// operands before the right-hand sides, which JS runs first: then every
	// non-constant operand is bound, in source order.  With `callOnly`, only
	// operands that contain a call or receive (or mention an assigned
	// variable) are bound: plain variables are read after the right-hand side.
	// Returns the lines that bind them and `lhs`: the targets reading the
	// temporaries (copies; the AST is never written), or null.
	_hoistLhsOperands(stmt, callOnly = false) {
		if (stmt.op !== "=" || stmt.lhs.length < 2) return null;
		const derive = (n, props) => this._derive(n, props);
		const expanded = expandPromotedLhs(stmt.lhs, derive, this._typeInfo);
		const binds = lhsOperandBinds(
			expanded,
			stmt.rhs,
			{
				callOnly,
				// A field read through a struct pointer (`p.m` of `p.m[k]`) binds
				// the pointer: a nil one faults at the store, after the
				// right-hand side, as in Go.
				descendChains: (n) => {
					while (n.kind === "ParenExpr") n = n.expr;
					return (
						n.kind === "SelectorExpr" &&
						this._isStructPointerType(this._typeOf(n.expr))
					);
				},
				isConst: (n) =>
					n.kind === "BasicLit" ||
					this._typeOf(n)?.kind === "untyped" ||
					this._typeOf(n)?.kind === "namespace",
				isAggregate: (n) => !!this._aggregateBase(this._typeOf(n)),
			},
			this._typeInfo,
		);
		if (binds.length === 0) return null;
		const lines = [];
		const bound = new Map();
		for (const { node, key } of binds) {
			this._tmpCounter = (this._tmpCounter ?? 0) + 1;
			if (!bound.has(node)) bound.set(node, new Map());
			bound
				.get(node)
				.set(
					key,
					this._bindStoreOperand(node[key], `__h${this._tmpCounter}`, lines),
				);
		}
		return {
			lines,
			lhs: bindLhsOperands(expanded, bound, derive, this._typeInfo),
		};
	},

	// Binds the operand `node` of a store target to the temporary `name`
	// (its declaration is pushed onto `lines`) and returns the operand that
	// reads it.  A dereference of an array or struct pointer (`p[i]`,
	// `(*p).f`) binds the pointer: its nil check runs at the store, after
	// the right-hand side, as in Go.
	_bindStoreOperand(node, name, lines) {
		const derefs = [];
		let operand = node;
		for (
			let o = operand;
			o?.kind === "ParenExpr" ||
			(o?.kind === "UnaryExpr" &&
				o.op === "*" &&
				this._aggregateBase(this._typeOf(o)));
			o = o.kind === "ParenExpr" ? o.expr : o.operand
		)
			if (o.kind === "UnaryExpr") {
				derefs.push(o);
				operand = o.operand;
			}
		lines.push(`const ${name} = ${this.genExpr(operand)};`);
		let repl = this._setLocalType(
			{ kind: "Ident", name },
			this._typeOf(operand),
		);
		for (const d of derefs.reverse()) repl = this._derive(d, { operand: repl });
		return repl;
	},

	_genCommaOkTypeAssert(stmt) {
		// Go evaluates the target operands before the asserted expression.
		const hoisted = this._hoistLhsOperands(stmt, true);
		for (const l of hoisted?.lines ?? []) this.line(l);
		const val = this.genExpr(stmt.rhs[0]);
		const targets = (hoisted?.lhs ?? stmt.lhs).map((l) => this._storeTarget(l));
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const tmp = `__ta${this._tmpCounter}`;
		this.line(`const ${tmp} = ${val};`);
		for (const [i, t] of targets.entries()) this._storeInto(t, `${tmp}[${i}]`);
	},

	// The new value of `m[k]++` / `m[k]--` for an element read `cur` of a
	// non-64-bit type: wrapped to the element type where the package wraps
	// (as `x++`).  A `uint` / `uintptr` below zero stays negative: the number
	// form prints and converts it as the wrapped value.
	_mapIncDecValue(op, cur, expr) {
		const type = expr._mapValueType;
		// A type-parameter element wraps for its instantiation wherever a
		// direct `x++` on one does (`__tar`), not only under strict mode.
		const tpWrap =
			type?.kind === "typeParam" &&
			this._typeParamZeroFactory(type.name) != null;
		return (this.strict || tpWrap) &&
			!this._isUintWord(type) &&
			this._needsStrictOp(op, type)
			? this._genStrictBinary(op, cur, "1", type)
			: `${cur} ${op} 1`;
	},

	// `a = [3]int{...}` / `s = S{...}` on a variable whose address (or an
	// element's or field's address) is taken must write into the existing
	// storage so those pointers see the new value (Task 0.33).
	_isStableWholeAssign(stmt) {
		if (stmt.op !== "=" || stmt.lhs.length !== 1 || stmt.rhs.length !== 1)
			return false;
		return this._isStableTarget(stmt.lhs[0], stmt.rhs[0]);
	},

	// `l = rhs` writes into the existing storage of `l` (see above).  When the
	// build takes `&xs[i]` of an element of its type anywhere, an element of a
	// slice does too: any callee may hold the pointer.
	_isStableTarget(l, rhs) {
		return (
			this._isStableStore(l) &&
			(!!this._aggregateBase(this._typeOf(rhs)) || this._isTypeParamPlace(l))
		);
	},

	// A field or element of a type-parameter type in a generic body whose
	// constraint admits a struct or array (stored in place) type argument.
	_isTypeParamPlace(l) {
		const t = this._typeOf(l);
		if (
			l.kind === "Ident" ||
			t?.kind !== "typeParam" ||
			this._typeParamZeroFactory(t.name) == null
		)
			return false;
		const terms = this.checker?._constraintTerms(t, new Set());
		return (
			!terms ||
			terms.some((u) => {
				const k = this._underlyingOf(u)?.kind;
				return k === "struct" || k === "array" || k === "typeParam";
			})
		);
	},

	// A struct or array target whose storage must keep its identity: a pointer
	// or slice taken from it sees the stored value.
	_isStableStore(l) {
		// `*p` of an array pointer: the pointee array keeps its identity, so
		// every slice view of it sees the stored elements.
		if (l.kind === "UnaryExpr" && l.op === "*")
			return this._aggregateBase(this._typeOf(l))?.kind === "array";
		if (l.kind === "IndexExpr" && l._mapValueType) return false;
		if (
			l.kind !== "Ident" &&
			l.kind !== "SelectorExpr" &&
			l.kind !== "IndexExpr"
		)
			return false;
		if (l.kind === "Ident" && l.name === "_") return false;
		if (!this._aggregateBase(this._typeOf(l)) && !this._isTypeParamPlace(l))
			return false;
		// An array or struct behind a pointer or slice: any holder of a slice
		// or pointer to it (in another function or package) must see the store.
		return this._reachedThroughRef(l) || this._rootMayBeShared(l);
	},

	// Whether the variable at the root of the lvalue path `l` may be reached
	// from elsewhere: a package-level variable (any code may hold its
	// address) or a local whose address the function takes.
	_rootMayBeShared(l) {
		let root = l;
		while (root && root.kind !== "Ident")
			root = root.kind === "UnaryExpr" ? root.operand : root.expr;
		if (!root) return false;
		if (
			!this.info?.isBoundLocal(this._infoNode(root)) &&
			this._pkgVarNames?.has(root.name)
		)
			return true;
		return this._fnMutates(root.name, true);
	},

	// Whether the lvalue path goes through a pointer or slice, so its storage
	// is shared with other holders instead of owned by a local variable.
	_reachedThroughRef(l) {
		const ptr = (t) => this._refKind(t) === "pointer";
		const slice = (t) => this._refKind(t) === "slice";
		for (let e = l; e; ) {
			if (e.kind === "ParenExpr") e = e.expr;
			else if (e.kind === "SelectorExpr") {
				// A promoted field reached through an embedded pointer.
				e = this._explicitSelector(e);
				if (ptr(this._typeOf(e.expr))) return true;
				e = e.expr;
			} else if (e.kind === "IndexExpr") {
				if (e._mapValueType) return false;
				if (ptr(this._typeOf(e.expr))) return true;
				// A slice element is shared only where some package of the
				// build slices or points into an element of its type
				// (`_elemTypeShared`): otherwise a whole-element store replaces
				// the element.
				if (
					slice(this._typeOf(e.expr)) &&
					this._elemTypeShared(this._typeOf(e))
				)
					return true;
				e = e.expr;
			} else if (e.kind === "UnaryExpr" && e.op === "*") return true;
			else return false;
		}
		return false;
	},

	// `a, b = x, y` (or `a, b = f()`) where a target is stored in place: every
	// right-hand value is evaluated (and copied) first, then each target is
	// assigned in order.
	_isStableTupleAssign(stmt) {
		if (stmt.op !== "=" || stmt.lhs.length < 2) return false;
		if (stmt.rhs.length === 1)
			return stmt.lhs.some((l) => this._isStableStore(l));
		return (
			stmt.rhs.length === stmt.lhs.length &&
			stmt.lhs.some((l, i) => this._isStableTarget(l, stmt.rhs[i]))
		);
	},

	_genStableTupleAssign(stmt) {
		const hoisted = this._hoistLhsOperands(stmt);
		const lhs = hoisted?.lhs ?? stmt.lhs;
		const targets = lhs.map((l) => this._storeTarget(l));
		this.line("{");
		this.indented(() => {
			for (const l of hoisted?.lines ?? []) this.line(l);
			const base = (this._tmpCounter ?? 0) + 1;
			this._tmpCounter = base + stmt.lhs.length;
			const dst = (i) => `__d${base + i}`;
			let val = (i) => `__s${base + i}`;
			if (stmt.rhs.length === 1) {
				// One multi-value right-hand side: bind its tuple once.
				const tuple = `__s${base}`;
				this.line(`const ${tuple} = ${this.genExpr(stmt.rhs[0])};`);
				val = (i) => `${tuple}[${i}]`;
			} else {
				stmt.rhs.forEach((r, i) => {
					this.line(`const ${val(i)} = ${this.genValueExpr(r)};`);
				});
			}
			// Every target operand is evaluated before the first store.
			targets.forEach((t, i) => {
				if (t.kind !== "stable") return;
				if (this._bindStableTupleTarget(t, lhs[i], dst(i), `__dk${base + i}`))
					return;
				this.line(`const ${dst(i)} = ${t.js};`);
				t.js = dst(i);
			});
			targets.forEach((t, i) => {
				this._storeInto(t, val(i));
			});
		});
		this.line("}");
	},

	// Binds the operands of the field or element target `t` (lvalue `l`) of
	// a tuple store to `name` and `keyName`, not its value: a nil pointer on
	// the way faults at this target's store, after the earlier targets are
	// assigned, and a type-parameter place may be assigned instead of copied
	// into.  False for another target.
	_bindStableTupleTarget(t, l, name, keyName) {
		if (t.deref || (l.kind !== "SelectorExpr" && l.kind !== "IndexExpr"))
			return false;
		const lines = [];
		const props = { expr: this._bindStoreOperand(l.expr, name, lines) };
		if (l.kind === "IndexExpr")
			props.index = this._bindStoreOperand(l.index, keyName, lines);
		for (const line of lines) this.line(line);
		t.js = this._genAssignLhsExpr(this._derive(l, props));
		return true;
	},

	_genStableWholeAssign(stmt) {
		const target = this._storeTarget(stmt.lhs[0]);
		this.line("{");
		this._storeInto(target, this.genExpr(stmt.rhs[0]));
		this.line("}");
	},

	// How a whole-value store writes into the lvalue `l`, with the operand
	// expressions generated now (after `_hoistLhsOperands` bound them), so the
	// store itself can be emitted later by `_storeInto`.
	_storeTarget(l) {
		if (l.kind === "Ident" && l.name === "_") return { kind: "blank" };
		if (l.kind === "IndexExpr" && l._mapValueType) {
			const { base, idx } = this._mapTargetBaseIdx(l);
			return { kind: "mapElem", map: base, key: idx };
		}
		if (l.kind === "Ident" && this._isBoxed(l)) {
			const cond = this._boxedTypeParamCond(l);
			if (cond) {
				return { kind: "typeParamPtr", ptr: l.name, isStruct: cond };
			}
		}
		if (l.kind === "UnaryExpr" && l.op === "*") {
			if (this._typeOf(l.operand)?.base?.kind === "typeParam")
				return {
					kind: "typeParamPtr",
					ptr: this.genExpr(l.operand),
					isStruct: this._typeParamIsStructJs(
						this._typeOf(l.operand).base.name,
					),
					isArray: this._typeParamIsArrayJs(this._typeOf(l.operand).base.name),
					zero:
						this._typeParamZeroFactory(this._typeOf(l.operand).base.name) ??
						"undefined",
				};
			if (this._isStructPointerType(this._typeOf(l.operand)))
				return {
					kind: "structPtr",
					ptr: this.genExpr(l.operand),
					type: this._typeOf(l),
				};
			// An array pointee: the pointer is evaluated now, its `.value`
			// only at the store (a nil pointer panics after the right-hand
			// side has run, as in Go).
			if (this._isStableStore(l))
				return {
					kind: "stable",
					js: this.genExpr(l.operand),
					deref: true,
					type: this._typeOf(l),
				};
		}
		return {
			kind: this._isStableStore(l) ? "stable" : "plain",
			js: this._genAssignLhsExpr(l),
			type: this._typeOf(l),
		};
	},

	// The one JS store primitive: writes `src`, a JS expression for a value
	// of the target's type that is evaluated once, into a target from
	// `_storeTarget`.  A
	// blank target stores nothing; a `*p` of a struct (or of a type parameter
	// that is one) copies into the pointee; an address-taken or sliced struct
	// or array (and the array behind a `*p`, a type parameter's included) is
	// copied element by element into its existing storage; any
	// other target is assigned.  A plain store keeps `src` itself, so the
	// caller passes a fresh copy of an aggregate there.  The target's
	// operands are evaluated before `src`, as Go evaluates them first.
	_storeInto(target, src) {
		switch (target.kind) {
			case "blank":
				return;
			case "mapElem":
				this.useHelper("maprt");
				this.line(`__mset(${target.map}, ${target.key}, ${src});`);
				return;
			case "structPtr":
				// A struct with array or nested struct fields keeps their
				// storage, which slices and pointers into it still see.
				if (this._hasAggregateField(target.type))
					this._copyIntoStorage(target.ptr, src, target.type);
				else this.line(`Object.assign(${target.ptr}, ${src});`);
				return;
			case "typeParamPtr":
				this.useHelper("copyInto");
				this.line(
					`((__p, __v) => { if (${target.isStruct}) __copyInto(${target.zero}, __p, __v); else if (${target.isArray}) __copyInto(${target.zero}, __p.value, __v); else __p.value = __v; })(${target.ptr}, ${src});`,
				);
				return;
			case "stable":
				this._copyIntoStorage(target.js, src, target.type, target.deref);
				return;
			default:
				this.line(`${target.js} = ${src};`);
		}
	},

	// Whether a struct type has an array or struct field.
	_hasAggregateField(type) {
		const fields = this._aggregateBase(type)?.fields;
		return (
			fields instanceof Map &&
			[...fields.values()].some((t) => this._aggregateBase(t))
		);
	},

	// `_emitCopyInto` with `dst` and `src` bound to temporaries first unless
	// they are plain paths, so each expression runs once.  `dst` is bound
	// before `src` runs (even a plain path, which `src` could reassign): Go
	// evaluates the pointer or index operands of a target (`*getP()`,
	// `xs[i()]`) before the right-hand side.  With `deref`, `dstJs` is a
	// pointer and the storage is its `.value`.
	_copyIntoStorage(dstJs, srcJs, type, deref = false) {
		const bind = (prefix, js) => {
			this._tmpCounter = (this._tmpCounter ?? 0) + 1;
			const name = `${prefix}${this._tmpCounter}`;
			this.line(`const ${name} = ${js};`);
			return name;
		};
		if (type?.kind === "typeParam") {
			this._copyIntoTypeParamPlace(dstJs, srcJs, type.name);
			return;
		}
		const srcIsPath = /^[\w$.[\]]+$/.test(srcJs);
		const dst =
			srcIsPath && /^[\w$.]+$/.test(dstJs) ? dstJs : bind("__d", dstJs);
		const from = srcIsPath ? srcJs : bind("__s", srcJs);
		this._emitCopyInto(deref ? `${dst}.value` : dst, from, type);
	},

	// A store into the field or element `dstJs` of type parameter `name`:
	// copied into the existing value when the type argument is a struct or
	// array, else assigned (`__storeAt`).  The place's operands are evaluated
	// before `srcJs`, as arguments in order.
	_copyIntoTypeParamPlace(dstJs, srcJs, name) {
		const split = this._splitLastAccess(dstJs);
		if (!split) throw new Error(`cannot store in place into ${dstJs}`);
		const key = split.key ?? JSON.stringify(split.prop);
		this.useHelper("copyInto");
		this.useHelper("storeAt");
		this.line(
			`__storeAt(${this._typeParamZeroFactory(name)}, ${split.obj}, ${key}, ${srcJs});`,
		);
	},

	// Copies aggregate `src` into the storage `dst` element by element, going
	// into nested arrays and structs so pointers to inner parts stay valid.
	_emitCopyInto(dst, src, type) {
		const base = this._aggregateBase(type);
		// A struct of plain fields is copied in one step, as a `*p = v` store.
		if (base.kind === "struct" && !this._hasAggregateField(type)) {
			this.line(`Object.assign(${dst}, ${src});`);
			return;
		}
		if (base.kind === "struct") {
			// A promoted field is copied with the embedded value that holds it.
			for (const [name, ft] of ownStructFields(base)) {
				if (name === "_") continue;
				const f = `.${jsMemberName(name)}`;
				if (this._aggregateBase(ft))
					this._emitCopyInto(`${dst}${f}`, `${src}${f}`, ft);
				else this.line(`${dst}${f} = ${src}${f};`);
			}
			return;
		}
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const k = `__k${this._tmpCounter}`;
		this.line(`for (let ${k} = 0; ${k} < ${src}.length; ${k}++) {`);
		if (this._aggregateBase(base.elem))
			this._emitCopyInto(`${dst}[${k}]`, `${src}[${k}]`, base.elem);
		else this.line(`${dst}[${k}] = ${src}[${k}];`);
		this.line("}");
	},

	_genStructDerefAssign(stmt) {
		const target = this._storeTarget(stmt.lhs[0]);
		const rhsNode = stmt.rhs[0];
		const fields = this._aggregateBase(this._typeOf(rhsNode))?.fields;
		const shallowOk =
			fields instanceof Map &&
			![...fields.values()].some((t) => this._aggregateBase(t));
		const source = shallowOk
			? this.genExpr(rhsNode)
			: this.genValueExpr(rhsNode);
		this._storeInto(target, source);
	},

	_genMultiAssignWithBlanks(stmt, lhs, rhsStr) {
		this._genMultiAssignViaTemps(stmt, lhs, rhsStr, null);
	},

	// Evaluates every right-hand side once into a temporary, then stores each
	// non-blank target in order.  `derefs[i]` is the pointer and struct type
	// of a `*p` target; `mapTargets[i]` the base and key of a map element
	// target, stored through `__mset`.
	_genMultiAssignViaTemps(stmt, lhs, rhsStr, derefs = null, mapTargets = null) {
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const tmp = `__t${this._tmpCounter}`;
		this.line(`const ${tmp} = ${rhsStr};`);
		for (let i = 0; i < lhs.length; i++) {
			if (lhs[i] === "_") continue;
			const src = `${tmp}[${i}]`;
			if (mapTargets?.[i]) {
				this.useHelper("maprt");
				this.line(
					`__mset(${mapTargets[i].base}, ${mapTargets[i].idx}, ${src});`,
				);
			} else if (derefs?.[i]) {
				this._storeInto({ kind: "structPtr", ...derefs[i] }, src);
			} else this.line(`${lhs[i]} ${stmt.op} ${src};`);
		}
	},

	_genIteratorReturn(stmt) {
		if (stmt.values.length === 0 && !this.namedReturnVars?.length) {
			this.line(`${this._iterReturnFlag} = true; return false;`);
			return;
		}
		let vals =
			stmt.values.length > 0
				? stmt.values.map((v) => this._genReturnValue(v))
				: (this.namedReturnVars ?? []);
		const named = this.namedReturnVars ?? [];
		if (stmt.values.length > 0 && named.length > 0) {
			// Deferred calls read the named results after the loop returns.
			const rhs =
				vals.length === named.length && named.length > 1
					? `[${vals.join(", ")}]`
					: vals[0];
			const lhs = named.length === 1 ? named[0] : `[${named.join(", ")}]`;
			this.line(`${lhs} = ${rhs};`);
			vals = named;
		}
		const stored = vals.length === 1 ? vals[0] : `[${vals.join(", ")}]`;
		this.line(
			`${this._iterReturnFlag} = true; ${this._iterReturnVar} = ${stored}; return false;`,
		);
	},

	_genReturnStmt(stmt) {
		if (this._inIteratorBody) {
			this._genIteratorReturn(stmt);
			return;
		}
		if (stmt.values.length === 0) {
			if (this.namedReturnVars?.length > 0) {
				this.line(this._namedReturnExpr());
			} else {
				this.line("return;");
			}
		} else if (this.namedReturnVars?.length > 0) {
			const vars = this.namedReturnVars;
			if (stmt.values.length === 1 && vars.length === 1) {
				this.line(`${vars[0]} = ${this._genReturnValue(stmt.values[0])};`);
			} else if (stmt.values.length === 1 && vars.length > 1) {
				const val = this._genReturnValue(stmt.values[0]);
				this.line(`[${vars.join(", ")}] = ${val};`);
			} else if (stmt.values.length > 1 && stmt.values.length === vars.length) {
				const temps = stmt.values.map((v) => this._genReturnValue(v));
				this.line(`[${vars.join(", ")}] = [${temps.join(", ")}];`);
			}
			this.line(this._namedReturnExpr());
		} else if (stmt.values.length === 1) {
			this.line(`return ${this._genReturnValue(stmt.values[0])};`);
		} else {
			this.line(
				`return [${stmt.values.map((v) => this._genReturnValue(v)).join(", ")}];`,
			);
		}
	},

	_genIteratorBranchStmt(stmt) {
		if (!stmt.label) {
			// A `break` ends the innermost loop or value switch of the callback
			// (a type switch's own `break` is labeled, see
			// `_typeSwitchBreakLabel`); a `continue` the innermost loop.
			const jsTargets =
				this._iterLoopDepth +
				(stmt.keyword === "break" ? this._iterSwitchDepth : 0);
			if (jsTargets > 0) {
				if (stmt.keyword !== "fallthrough") this.line(`${stmt.keyword};`);
				return;
			}
			if (stmt.keyword === "break") {
				this.line(`${this._iterBreakFlag} = true; return false;`);
				return;
			}
			if (stmt.keyword === "continue") {
				this.line("return true;");
				return;
			}
			return;
		}
		// A label of a loop or switch inside the callback is a JS label in it.
		if (this._jsLabels?.some((l) => l.name === stmt.label)) {
			if (stmt.keyword !== "fallthrough")
				this.line(`${stmt.keyword} ${jsSafeName(stmt.label)};`);
			return;
		}
		if (this._currentIterLoopLabels?.includes(stmt.label)) {
			if (stmt.keyword === "continue") this.line("return true;");
			else if (stmt.keyword === "break")
				this.line(`${this._iterBreakFlag} = true; return false;`);
			return;
		}
		this.line(
			`${this._iterTargetFlag} = "${stmt.keyword}$${stmt.label}"; return false;`,
		);
	},

	_genBranchStmt(stmt) {
		if (this._breakLabels.has(stmt)) {
			this.line(`break ${this._breakLabels.get(stmt)};`);
			return;
		}
		if (this._inIteratorBody) {
			this._genIteratorBranchStmt(stmt);
			return;
		}
		if (stmt.keyword !== "fallthrough")
			this.line(
				stmt.label
					? `${stmt.keyword} ${jsSafeName(stmt.label)};`
					: `${stmt.keyword};`,
			);
		// fallthrough: omit — JS switch falls through naturally without a break
	},

	_genIf(stmt) {
		this.line(`if (${this.genExpr(stmt.cond)}) {`);
		this.indented(() => this.genBlock(stmt.body));
		this._genElse(stmt.elseBody);
	},

	_genElse(elseBody) {
		if (!elseBody) {
			this.line("}");
			return;
		}
		if (
			elseBody.kind === "IfStmt" &&
			(elseBody.init || this._hasOwnFlags(elseBody))
		) {
			// `else if init; cond` (or a condition that clears an ownership
			// flag): runs only when this branch is taken.
			this.line("} else {");
			this.indented(() => this.genStmt(elseBody));
			this.line("}");
		} else if (elseBody.kind === "IfStmt") {
			this.line(`} else if (${this.genExpr(elseBody.cond)}) {`);
			this.indented(() => this.genBlock(elseBody.body));
			this._genElse(elseBody.elseBody);
		} else {
			this.line("} else {");
			this.indented(() => this.genBlock(elseBody));
			this.line("}");
		}
	},

	// An expression statement that opens with `{` (an object literal, which is
	// how a Go map literal is emitted) would parse as a block, and one that
	// opens with `function` (a func literal, `_ = func() {}`) as a function
	// declaration: parenthesise it.
	_exprStatement(code) {
		return /^(\{|(async\s+)?function\b)/.test(code) ? `(${code});` : `${code};`;
	},

	_rangeExprLimit(iterType, iteree) {
		if (this._isIntRangeType(iterType)) return iteree;
		if (this._isMapRangeType(iterType))
			return `Object.keys(${iteree} ?? {}).length`;
		return `(${iteree}?.length ?? 0)`;
	},

	_genRangeExprFor(stmt) {
		if (stmt.cond._isIterator) {
			this.genIteratorForCond(stmt);
			return;
		}
		const iterType =
			this.info?.coreTypeOf(this._infoNode(stmt.cond.expr)) ??
			this._typeOf(stmt.cond.expr);
		const count = this._arrayRangeCount(stmt.cond.expr, iterType);
		const wrapField =
			count === null && this._namedWrapperField(iterType, stmt.cond.expr);
		const iteree =
			count !== null
				? null
				: wrapField
					? `${this.genExpr(stmt.cond.expr)}.${wrapField}`
					: this.genExpr(stmt.cond.expr);
		if (this._isStringRangeType(iterType)) {
			// One iteration per code point, as the one- and two-variable forms.
			this.line(`for (const _$ of ${iteree} ?? "") {`);
			this.indented(() => this.genBlock(stmt.body));
			this.line("}");
			return;
		}
		this._loopDepth = this._loopDepth ?? 0;
		const d = this._loopDepth++;
		const i = `__i${d}`;
		const n = `__n${d}`;
		const limit = count ?? this._rangeExprLimit(iterType, iteree);
		const isBig = is64BitInt(iterType);
		const isTypeParam = this._typeOf(stmt.cond.expr)?.kind === "typeParam";
		const start = isBig
			? "0n"
			: isTypeParam && this._isIntRangeType(iterType)
				? `typeof ${n} === "bigint" ? 0n : 0`
				: "0";
		this.line(
			`for (let ${n} = ${limit}, ${i} = ${start}; ${i} < ${n}; ${i}++) {`,
		);
		this.indented(() => this.genBlock(stmt.body));
		this.line("}");
		this._loopDepth--;
	},

	_genSimpleWhileFor(stmt) {
		if (!stmt.cond) {
			this.line("while (true) {");
		} else {
			this.line(`while (${this.genExpr(stmt.cond)}) {`);
		}
		this.indented(() => this.genBlock(stmt.body));
		this.line("}");
	},

	// `for n := n; ...` declares a loop variable its own initialiser reads: the
	// initialiser values are evaluated into temporaries ahead of the loop.
	_hoistForInit(stmt) {
		const init = stmt.kind === "ForStmt" && stmt.init;
		if (
			!init ||
			this._initPre.has(stmt) ||
			init.kind !== "DefineStmt" ||
			this.isRangeFor(stmt) ||
			stmt.cond?.kind === "RangeExpr" ||
			!this._definesShadowedRead(init)
		)
			return false;
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const values = this._defineRhs(init);
		const names = values.map((_, i) => `__fi${this._tmpCounter}_${i}`);
		this.line("{");
		this.indent++;
		this.line(
			`const ${values.map((v, i) => `${names[i]} = ${v}`).join(", ")};`,
		);
		this._initPre.set(stmt, names);
		return true;
	},

	_closeHoistedForInit() {
		this.indent--;
		this.line("}");
	},

	genFor(stmt) {
		const hoisted = this._hoistForInit(stmt);
		try {
			this._genForLoop(stmt);
		} finally {
			this._initPre.delete(stmt);
		}
		if (hoisted) this._closeHoistedForInit();
	},

	_genForLoop(stmt) {
		const isInner = this._inIteratorBody;
		if (isInner) this._iterLoopDepth++;
		try {
			if (this.isRangeFor(stmt)) {
				if (stmt.init.rhs[0]._isIterator) this.genIteratorFor(stmt);
				else this.genRangeFor(stmt);
				return;
			}
			if (stmt.cond?.kind === "RangeExpr") {
				this._genRangeExprFor(stmt);
				return;
			}
			if (!stmt.init && !stmt.post) {
				this._genSimpleWhileFor(stmt);
				return;
			}
			const init = stmt.init
				? this.stmtInline(stmt.init, this._initPre.get(stmt))
				: "";
			const cond = stmt.cond ? this.genExpr(stmt.cond) : "";
			const post = this._perIterationClones(
				stmt,
				stmt.post ? this.stmtInline(stmt.post) : "",
			);
			this.line(`for (${init}; ${cond}; ${post}) {`);
			this.indented(() => this.genBlock(stmt.body));
			this.line("}");
		} finally {
			if (isInner) this._iterLoopDepth--;
		}
	},

	isRangeFor(stmt) {
		return isRangeFor(stmt);
	},

	// Go 1.22 per-iteration loop variables.  `let` gives each iteration its
	// own binding, but a struct or array variable is a reference and an
	// address-taken scalar is a `{ value }` box: replace it at the start of
	// the post step (which runs in the next iteration's binding), so closures
	// and pointers from the finished iteration keep their own variable.
	_perIterationClones(stmt, post) {
		const clones = [];
		for (const name of loopVarsCapturedInLoop(stmt, this._typeInfo)) {
			const i = stmt.init.lhs.findIndex((e) => e.name === name);
			const t =
				this._typeOf(stmt.init.lhs[i]) ?? this._typeOf(stmt.init.rhs?.[i]);
			const ref = this._varRef(stmt.init.lhs[i], name);
			if (this._boxedVars && this._isBoxed(ref)) {
				const v = this._boxedReadJs(ref);
				const copy = this._copyValueJs(t, v);
				clones.push(`${name} = ${this._boxInitJs(ref, copy)}`);
				continue;
			}
			if (!this._aggregateBase(t)) continue;
			clones.push(`${name} = ${this._cloneJs(t, name)}`);
		}
		if (clones.length === 0) return post;
		const tail = post.replace(/;\s*$/, "");
		return tail ? `${clones.join(", ")}, ${tail}` : clones.join(", ");
	},

	_isIntRangeType(iterType) {
		return isIntRangeType(iterType);
	},

	_isMapRangeType(iterType) {
		return isMapRangeType(iterType);
	},

	_isStringRangeType(iterType) {
		return isStringRangeType(iterType);
	},

	// The `let` binding a range declaration makes for `e`, or null for a blank.
	_rangeVarTarget(e) {
		if (e.name === "_") return null;
		const boxed = this._isBoxed(e);
		return boxed ? { name: e.name, boxed, ref: e } : { name: e.name };
	},

	// The value a range assignment stores into an interface-typed variable,
	// boxed as in any conversion to an interface.
	_boxRangeAssigned(e, valueJs) {
		const box = e._rangeBox;
		if (!box) return valueJs;
		if (this._isNamedBoxKind(box))
			return this._genNamedIfaceBox(
				valueJs,
				box._ifaceNamedType,
				box._ifaceBox === "named_ptr",
			);
		this.useHelper("ifaceBox");
		return this._ifaceBoxWrap(valueJs, box._ifaceBox, box._ifacePtrFields);
	},

	// `_emitRangeVar` for each `[target, valueJs]` pair; a range assignment
	// as `_emitRangeAssigns`.
	_emitRangeVars(pairs, isAssign) {
		if (isAssign) this._emitRangeAssigns(pairs);
		else for (const [e, js] of pairs) this._emitRangeVar(e, js, false);
	},

	_emitRangeVar(e, valueJs, isAssign) {
		if (!e) return;
		if (isAssign) {
			this._markIndexLvalues([e]);
			this._storeInto(this._storeTarget(e), this._boxRangeAssigned(e, valueJs));
			return;
		}
		const target = this._rangeVarTarget(e);
		if (target === null) return;
		const v = target.boxed ? this._boxInitJs(target.ref, valueJs) : valueJs;
		this.line(`let ${target.name} = ${v};`);
	},

	// True when the body re-declares one of `names` at its top level (legal Go shadowing).
	_bodyRedeclares(body, names) {
		return bodyRedeclares(body, names);
	},

	// Range value variable: aliases the element unless the body writes the variable or the collection.
	_rangeElemValue(stmt, valNode, js, isAssign) {
		const iterNode = stmt.init.rhs[0].expr;
		const iterType = this._typeOf(iterNode);
		const base = iterType?.kind === "named" ? iterType.underlying : iterType;
		const elemType = base?.elem;
		if (
			!valNode ||
			(!this._aggregateBase(elemType) && !this._typeParamClone(elemType, js))
		)
			return js;
		if (valNode.kind === "Ident" && valNode.name === "_") return js;
		if (isAssign || valNode.kind !== "Ident" || elemType?.kind === "typeParam")
			return this._cloneJs(elemType, js);
		const root = this._rootIdentName(iterNode);
		const mutated =
			this._fnMutates(valNode.name) ||
			(root !== null && this._nodeMutatesVar(stmt.body, root));
		this._markOwnership(valNode.name, mutated);
		return mutated ? this._cloneJs(elemType, js) : js;
	},

	_genSliceRangeFor(stmt, iteree, isAssign, unwrapView = false) {
		this._loopDepth = this._loopDepth ?? 0;
		const d = this._loopDepth++;
		const [idxNode, valNode] = stmt.init.lhs;
		const i = `__i${d}`;
		const arr = `__arr${d}`;
		const len = `__len${d}`;
		let elem = `${arr}[${i}]`;
		if (unwrapView) {
			// A partial view of a plain array is a Proxy (`__slice`): read the
			// elements from its backing array `b` at offset `o` instead.
			this.useHelper("sv");
			const [v, b, o] = [`__v${d}`, `__b${d}`, `__o${d}`];
			this.line(
				`for (let ${i} = 0, ${arr} = ${iteree}, ${v} = ${arr}?.[__sv], ${b} = ${v} === undefined ? ${arr} : ${v}.b, ${o} = ${v} === undefined ? 0 : ${v}.o, ${len} = ${v} !== undefined ? ${v}.n : ${arr} ? ${arr}.length : 0; ${i} < ${len}; ${i}++) {`,
			);
			elem = `${b}[${o} + ${i}]`;
		} else {
			this.line(
				`for (let ${i} = 0, ${arr} = ${iteree}, ${len} = ${arr} ? ${arr}.length : 0; ${i} < ${len}; ${i}++) {`,
			);
		}
		this.indented(() => {
			this._emitRangeVars(
				[
					[idxNode, i],
					[valNode, this._rangeElemValue(stmt, valNode, elem, isAssign)],
				],
				isAssign,
			);
			const declared = isAssign
				? []
				: [idxNode, valNode]
						.filter((e) => e?.kind === "Ident" && e.name !== "_")
						.map((e) => e.name);
			if (this._bodyRedeclares(stmt.body, declared)) {
				this.line("{");
				this.indented(() => this.genBlock(stmt.body));
				this.line("}");
			} else {
				this.genBlock(stmt.body);
			}
		});
		this.line("}");
		this._loopDepth--;
	},

	_genIntRangeBody(stmt, name, isAssign) {
		const wrap = !isAssign && name && this._bodyRedeclares(stmt.body, [name]);
		if (!wrap) return this.genBlock(stmt.body);
		this.line("{");
		this.indented(() => this.genBlock(stmt.body));
		this.line("}");
	},

	_genIntRangeFor(stmt, iteree, isAssign) {
		const varNode = stmt.init.lhs[0];
		const name = varNode?.kind === "Ident" ? varNode.name : null;
		const rangeExpr = stmt.init.rhs[0].expr;
		const iterType =
			this.info?.coreTypeOf(this._infoNode(rangeExpr)) ??
			this._typeOf(rangeExpr);
		const isBig = is64BitInt(iterType);
		const isTypeParam = this._typeOf(rangeExpr)?.kind === "typeParam";
		this._loopDepth = this._loopDepth ?? 0;
		const d = this._loopDepth++;
		const i = `__i${d}`;
		const n = `__n${d}`;
		const start = isBig
			? "0n"
			: isTypeParam
				? `typeof ${n} === "bigint" ? 0n : 0`
				: "0";
		this.line(
			`for (let ${n} = ${iteree}, ${i} = ${start}; ${i} < ${n}; ${i}++) {`,
		);
		this.indented(() => {
			this._emitRangeVars([[varNode, i]], isAssign);
			this._genIntRangeBody(stmt, name, isAssign);
		});
		this.line("}");
		this._loopDepth--;
	},

	_genStringRangeFor(stmt, iteree, isAssign) {
		this._loopDepth = this._loopDepth ?? 0;
		const d = this._loopDepth++;
		const [idxNode, valNode] = stmt.init.lhs;
		const s = `__s${d}`;
		const i = `__i${d}`;
		const cp = `__cp${d}`;
		const w = `__w${d}`;
		// The index is a UTF-16 offset (an astral rune is two units) so `s[i:]`
		// agrees with the WebAssembly string layout.
		this.line(
			`for (let ${i} = 0, ${s} = ${iteree} ?? "", ${w} = 0; ${i} < ${s}.length; ${i} += ${w}) {`,
		);
		this.indented(() => {
			this.line(`const ${cp} = ${s}.codePointAt(${i});`);
			this.line(`${w} = ${cp} > 0xffff ? 2 : 1;`);
			this._emitRangeVars(
				valNode && valNode.name !== "_"
					? [
							[idxNode, i],
							[valNode, cp],
						]
					: [[idxNode, i]],
				isAssign,
			);
			const declared = isAssign
				? []
				: [idxNode, valNode]
						.filter((e) => e?.kind === "Ident" && e.name !== "_")
						.map((e) => e.name);
			if (this._bodyRedeclares(stmt.body, declared)) {
				this.line("{");
				this.indented(() => this.genBlock(stmt.body));
				this.line("}");
			} else {
				this.genBlock(stmt.body);
			}
		});
		this.line("}");
		this._loopDepth--;
	},

	// `for _, v = range m` into an address-taken variable (or an element,
	// field or `*p`) cannot destructure into the target: bind temporaries and
	// store through `_storeInto` after decoding.  Fills `stores` with the
	// [target, temporary] pairs and returns the names to bind.
	_rangeAssignTemps(init, names, stores) {
		if (init.kind !== "AssignStmt") return names;
		// `let [..]` declares every name, so once one target needs a temporary
		// all the others go through temporaries too.
		const needs = (n, i) => {
			const e = init.lhs[i];
			const plain =
				e.kind === "Ident" && !this._isBoxed(e) && !this._isStableStore(e);
			return n !== "_" && (e._rangeBox || !plain);
		};
		const any = names.some(needs);
		return names.map((n, i) => {
			if (n === "_" || !any) return n;
			stores.push([init.lhs[i], `__r${i}$`]);
			return `__r${i}$`;
		});
	},

	// A short-declared, address-taken range variable binds a temporary and
	// gets a fresh { value } box per iteration.
	_boxRangeNames(names, nodes) {
		const boxes = [];
		const renamed = names.map((n, i) => {
			const ref = this._varRef(nodes?.[i], n);
			if (n === "_" || !this._isBoxed(ref)) return n;
			boxes.push([ref, `__rv${i}$`]);
			return `__rv${i}$`;
		});
		// Declared names, for checks that must not see the temporaries.
		return { names: renamed, boxes, declared: names };
	},

	_emitRangeBoxes(boxes) {
		for (const [ref, tmp] of boxes)
			this.line(`let ${ref.name} = ${this._boxInitJs(ref, tmp)};`);
	},

	_genIterFor(init, iterType, iteree, lhsNames, body) {
		const isAssign = init.kind === "AssignStmt";
		const stores = [];
		const assigned = this._rangeAssignTemps(init, lhsNames, stores);
		const {
			names: lhs,
			boxes,
			declared,
		} = isAssign
			? { names: assigned, boxes: [], declared: assigned }
			: this._boxRangeNames(assigned, init.lhs);
		const iterExpr = this._genRangeIterExpr(iterType, iteree, lhs);
		const keyDecode = this._structKeyRange(iterType);
		const paramKey = this._typeParamKeyRange(iterType);
		const is64Key = this._is64BitMapRange(iterType);
		const scalarKey = this._scalarKeyRange(iterType);
		// `for _, v = range m` assigns existing variables, where a blank is a
		// hole in the destructuring pattern; a lone blank still needs a binding.
		const blank = isAssign && lhs.length > 1 ? "" : "_$";
		const binding =
			lhs.length === 1
				? lhs[0] === "_"
					? "_$"
					: lhs[0]
				: `[${lhs.map((n) => (n === "_" ? blank : n)).join(", ")}]`;
		const kw = !isAssign || binding === "_$" || stores.length > 0 ? "let " : "";
		this.line(`for (${kw}${binding} of ${iterExpr}) {`);
		this.indented(() => {
			if (paramKey && lhs[0] !== "_")
				this.line(`${lhs[0]} = __kdt(${paramKey}, ${lhs[0]});`);
			else if (keyDecode && lhs[0] !== "_")
				this.line(`${lhs[0]} = __kd(${lhs[0]}, true);`);
			else if (is64Key && lhs[0] !== "_")
				this.line(`${lhs[0]} = BigInt(${lhs[0]});`);
			else if (scalarKey && lhs[0] !== "_")
				this.line(
					scalarKey === "bool"
						? `${lhs[0]} = ${lhs[0]} === "true";`
						: `${lhs[0]} = Number(${lhs[0]});`,
				);
			this._cloneMapRangeValue(init, iterType, lhs[1], declared[1]);
			this._emitRangeAssigns(stores);
			this._emitRangeBoxes(boxes);
			this.genBlock(body);
		});
		this.line("}");
	},

	_is64BitMapRange(iterType) {
		if (!this._isMapRangeType(iterType)) return false;
		const base = iterType?.kind === "named" ? iterType.underlying : iterType;
		const key = base?.kind === "map" ? base.key : null;
		return is64BitInt(key);
	},

	// Ranging over a map with plain int, float or bool keys: object property
	// names are strings, so the key variable is converted back.
	_scalarKeyRange(iterType) {
		if (!this._isMapRangeType(iterType)) return null;
		const base = iterType?.kind === "named" ? iterType.underlying : iterType;
		const key = base?.kind === "map" ? base.key : null;
		if (!key || key.kind === "typeParam") return null;
		const u = this._underlyingOf(key);
		if (u?.kind !== "basic" || this._is64BitInt(key)) return null;
		if (u.name === "bool") return "bool";
		return /^(u?int\d*|uintptr|float(32|64))$/.test(u.name) ? "num" : null;
	},

	// Ranging over a map whose key type is a type parameter: the key is decoded
	// from its property string by the instantiated key type's zero factory.
	_typeParamKeyRange(iterType) {
		if (!this._isMapRangeType(iterType)) return null;
		const base = iterType?.kind === "named" ? iterType.underlying : iterType;
		const key = base?.kind === "map" ? base.key : null;
		if (key?.kind !== "typeParam") return null;
		const factory = this._typeParamZeroFactory(key.name);
		if (!factory) return null;
		this.useHelper("structKey");
		return factory;
	},

	// Ranging over a map whose keys are structs: the key variable is decoded
	// from its encoded string (see HELPER_STRUCT_KEY).
	_structKeyRange(iterType) {
		if (!this._isMapRangeType(iterType)) return false;
		const base = iterType?.kind === "named" ? iterType.underlying : iterType;
		const key = base?.kind === "map" ? base.key : null;
		const keyBase = key?.kind === "named" ? key.underlying : key;
		if (
			keyBase?.kind !== "struct" &&
			keyBase?.kind !== "array" &&
			keyBase?.kind !== "pointer" &&
			!(keyBase?.kind === "namespace" && keyBase._dtsType) &&
			!isComplex(keyBase) &&
			!this._isIfaceType(key)
		)
			return false;
		this.useHelper("structKey");
		return true;
	},

	// A map range value of array or struct type is a copy: clone it when the
	// body may mutate it (it otherwise aliases the stored value).
	_cloneMapRangeValue(init, iterType, name, declaredName = name) {
		if (!name || name === "_" || !this._isMapRangeType(iterType)) return;
		const base = iterType?.kind === "named" ? iterType.underlying : iterType;
		const valType = base?.value ?? base?.elem;
		const copy = this._copyValueJs(valType, name);
		if (copy === name) return;
		if (init.kind !== "AssignStmt" && !this._fnMutates(declaredName)) return;
		this.line(`${name} = ${copy};`);
	},

	genRangeFor(stmt) {
		const init = stmt.init;
		const range = init.rhs[0];
		const lhs = init.lhs.map((e) => e.name ?? this.genExpr(e));
		const iterType =
			this.info?.coreTypeOf(this._infoNode(range.expr)) ??
			this._typeOf(range.expr);
		// Ranging over an array for its indexes only reads no element: the
		// length is the type's.
		const valNode = init.lhs[1];
		const indexCount =
			!valNode || valNode.name === "_"
				? this._arrayRangeCount(range.expr, iterType)
				: null;
		if (indexCount !== null) {
			this._genSliceRangeFor(
				stmt,
				`({ length: ${indexCount} })`,
				init.kind === "AssignStmt",
				false,
			);
			return;
		}
		const wrapField = this._namedWrapperField(iterType, range.expr);
		const iteree = wrapField
			? `${this.genExpr(range.expr)}.${wrapField}`
			: this.genExpr(range.expr);

		if (lhs.length <= 1 && this._isIntRangeType(iterType)) {
			this._genIntRangeFor(stmt, iteree, init.kind === "AssignStmt");
			return;
		}

		if (this._isStringRangeType(iterType)) {
			this._genStringRangeFor(stmt, iteree, init.kind === "AssignStmt");
			return;
		}

		if (this._isMapRangeType(iterType)) {
			this._genIterFor(init, iterType, iteree, lhs, stmt.body);
			return;
		}

		// Go ranges over a copy of an array: the range expression is evaluated
		// once, so writes to the array inside the body do not reach `v`.
		// Through a pointer the array is the pointee itself: it is read live,
		// and only the pointer is evaluated once.
		const rangesArrayValue =
			valNode &&
			valNode.name !== "_" &&
			this._aggregateBase(iterType)?.kind === "array" &&
			!range.expr._implicitDeref;
		const iterBase =
			iterType?.kind === "named" ? iterType.underlying : iterType;
		const unwrapView =
			valNode?.name !== "_" &&
			!!valNode &&
			iterBase?.kind === "slice" &&
			!isTypedArraySlice(iterType);
		this._genSliceRangeFor(
			stmt,
			rangesArrayValue ? this._cloneJs(iterType, iteree) : iteree,
			init.kind === "AssignStmt",
			unwrapView,
		);
	},

	// The iteration count of a range over an array (or array pointer) that
	// reads no element, or null.  Go does not evaluate the operand unless it
	// has a call, and through a pointer then evaluates only the pointer, so a
	// nil `*[N]T` ranges N times (`range p`, `range f()`).
	_arrayRangeCount(expr, iterType) {
		const arr = this._aggregateBase(iterType);
		if (arr?.kind !== "array" || typeof arr.size !== "number") return null;
		if (!hasCallOrReceive(expr, this._typeInfo)) return `${arr.size}`;
		if (expr._implicitDeref)
			return `(${this.genExpr(expr.operand)}, ${arr.size})`;
		return null;
	},

	_genRangeIterExpr(iterType, iteree, lhs) {
		if (this._isMapRangeType(iterType)) {
			// Go's map range: a snapshot of the keys, skipping a key deleted
			// before its entry is reached, and each value read when its entry is
			// reached.  A nil map is `null`; ranging over it runs zero iterations.
			this.useHelper("maprt");
			if (lhs.length === 1) return `__mkeys(${iteree})`;
			return `__mrange(${iteree})`;
		}
		this.useHelper("sliceGuard");
		if (lhs.length === 1) return `__s(${iteree}).keys()`;
		return `__s(${iteree}).entries()`;
	},

	// Every label of a loop: stacked labels (`a: b: for ...`) all name it.
	_loopLabels(stmt) {
		return this._forLabels.get(stmt) ?? (stmt.label ? [stmt.label] : []);
	},

	_emitIterTargetDispatch(targetFlag, ownLabels = []) {
		// The loop's own label is handled inside the callback (`break` and
		// `continue` of the range-over-func loop), and a JS `continue` cannot
		// name the labeled block that wraps it.  Only the labels of statements
		// enclosing this loop in the same JS function are in scope (`_jsLabels`):
		// inside another iterator's callback, the enclosing iterator loop's
		// label is handled like a branch in its body, and any other label is
		// passed on to the next dispatcher.
		const inIter = this._inIteratorBody;
		const labels = (this._jsLabels ?? []).filter(
			(l) => !ownLabels.includes(l.name),
		);
		this.line(`if (${targetFlag}) {`);
		this.indented(() => {
			for (const { name, loop } of labels) {
				this.line(
					`if (${targetFlag} === "break$${name}") break ${jsSafeName(name)};`,
				);
				if (loop)
					this.line(
						`if (${targetFlag} === "continue$${name}") continue ${jsSafeName(name)};`,
					);
			}
			if (!inIter) return;
			for (const encl of this._currentIterLoopLabels ?? []) {
				this.line(`if (${targetFlag} === "continue$${encl}") return true;`);
				this.line(
					`if (${targetFlag} === "break$${encl}") { ${this._iterBreakFlag} = true; return false; }`,
				);
			}
			this.line(`${this._iterTargetFlag} = ${targetFlag}; return false;`);
		});
		this.line("}");
	},

	_genIteratorLoop(
		itereeExpr,
		paramsStr,
		body,
		assignPreamble = null,
		loopLabels = [],
	) {
		let iteree = this.genExpr(itereeExpr);
		if (itereeExpr.kind === "FuncLit") {
			iteree = `(${iteree})`;
		}

		const d = this._iterDepth++;
		const breakFlag = `__broke${d}`;
		const retFlag = `__returned${d}`;
		const retVar = `__retVal${d}`;
		const targetFlag = `__target${d}`;

		this.line("{");
		this.indented(() => {
			this.line(`let ${breakFlag} = false;`);
			this.line(`let ${retFlag} = false;`);
			this.line(`let ${retVar};`);
			this.line(`let ${targetFlag} = null;`);

			this.line(`${iteree}(function(${paramsStr}) {`);
			this.indented(() => {
				this.line(`if (${breakFlag} || ${retFlag} || ${targetFlag}) {`);
				this.indented(() => {
					if (this.strict) {
						this.line(
							`throw new Error("range function continued iteration after function for loop body returned false");`,
						);
					} else {
						this.line("return false;");
					}
				});
				this.line("}");
				const prev = {
					in: this._inIteratorBody,
					break: this._iterBreakFlag,
					ret: this._iterReturnFlag,
					retVar: this._iterReturnVar,
					target: this._iterTargetFlag,
					loopLabels: this._currentIterLoopLabels,
					loopDepth: this._iterLoopDepth,
					switchDepth: this._iterSwitchDepth,
					jsLabels: this._jsLabels,
				};
				this._inIteratorBody = true;
				this._iterBreakFlag = breakFlag;
				this._iterReturnFlag = retFlag;
				this._iterReturnVar = retVar;
				this._iterTargetFlag = targetFlag;
				this._currentIterLoopLabels = loopLabels;
				this._iterLoopDepth = 0;
				this._iterSwitchDepth = 0;
				// Labels of an enclosing callback are not JS labels in this one.
				this._jsLabels = [];

				if (assignPreamble) assignPreamble();
				this.genBlock(body);

				this._inIteratorBody = prev.in;
				this._iterBreakFlag = prev.break;
				this._iterReturnFlag = prev.ret;
				this._iterReturnVar = prev.retVar;
				this._iterTargetFlag = prev.target;
				this._currentIterLoopLabels = prev.loopLabels;
				this._iterLoopDepth = prev.loopDepth;
				this._iterSwitchDepth = prev.switchDepth;
				this._jsLabels = prev.jsLabels;

				this.line("return true;");
			});
			this.line("});");
			this.line(`if (${retFlag}) return ${retVar};`);
			this._emitIterTargetDispatch(targetFlag, loopLabels);
		});
		this.line("}");
		this._iterDepth--;
	},

	// Copy of a yielded struct value, typed by the yield parameter or the loop variable.
	_yieldClone(yType, varType, js) {
		return this._cloneJs(this._aggregateBase(yType) ? yType : varType, js);
	},

	genIteratorFor(stmt) {
		const range = stmt.init.rhs[0];
		const isAssign = stmt.init.kind === "AssignStmt";
		// A non-identifier target is stored through _emitRangeVar, not by name.
		const lhs = stmt.init.lhs.map((e) => e.name ?? "_$target");
		const yieldTypes = range._yieldParams ?? [];
		if (isAssign) {
			const cbParams = lhs.map((_, i) => `__p${i}`);
			const params = yieldTypes.length === 0 ? "" : cbParams.join(", ");
			const assignPreamble = () => {
				const pairs = [];
				for (let i = 0; i < lhs.length; i++) {
					if (lhs[i] !== "_") {
						const yType = yieldTypes[i];
						const isStruct =
							this._aggregateBase(yType) ||
							this._aggregateBase(this._typeOf(stmt.init.lhs[i]));
						const value = isStruct
							? this._yieldClone(
									yType,
									this._typeOf(stmt.init.lhs[i]),
									cbParams[i],
								)
							: cbParams[i];
						pairs.push([stmt.init.lhs[i], value]);
					}
				}
				this._emitRangeAssigns(pairs);
			};
			this._genIteratorLoop(
				range.expr,
				params,
				stmt.body,
				assignPreamble,
				this._loopLabels(stmt),
			);
			return;
		}
		const { names: bound, boxes } = this._boxRangeNames(lhs, stmt.init.lhs);
		const cbParams = bound.map((n, i) => (n === "_" ? `_$${i}` : n));
		const params = yieldTypes.length === 0 ? "" : cbParams.join(", ");
		const clonePreamble = () => {
			for (let i = 0; i < lhs.length; i++) {
				if (lhs[i] !== "_") {
					const yType = yieldTypes[i];
					const isStruct =
						this._aggregateBase(yType) ||
						this._aggregateBase(this._typeOf(stmt.init.lhs[i]));
					if (isStruct) {
						this.line(
							`${cbParams[i]} = ${this._yieldClone(yType, this._typeOf(stmt.init.lhs[i]), cbParams[i])};`,
						);
					}
				}
			}
			this._emitRangeBoxes(boxes);
		};
		this._genIteratorLoop(
			range.expr,
			params,
			stmt.body,
			clonePreamble,
			this._loopLabels(stmt),
		);
	},

	// 0-param iterator: for range iter { body }
	genIteratorForCond(stmt) {
		this._genIteratorLoop(
			stmt.cond.expr,
			"",
			stmt.body,
			null,
			this._loopLabels(stmt),
		);
	},

	// Inline a statement as a for-init/post string (no semicolon)
	stmtInline(stmt, pre = null) {
		switch (stmt.kind) {
			case "DefineStmt":
				return this._inlineDefine(stmt, pre);
			case "AssignStmt":
				return this._withInlineSyncs(
					this._resliceSyncs(stmt.lhs, stmt, true),
					this._inlineAssign(stmt),
				);
			case "IncDecStmt": {
				const complexIncDec = this._complexIncDecOf(stmt);
				if (complexIncDec) return this.stmtInline(complexIncDec, pre);
				if (this._nilFaultBinds(stmt.expr, null))
					return this._inlineStmtsJs(stmt, () => this.genStmt(stmt));
				const syncs = this._resliceSyncs([stmt.expr], stmt, true);
				this._markIndexLvalues([stmt.expr]);
				this._markDerefOpTarget(stmt.expr);
				if (stmt.expr.kind === "IndexExpr" && stmt.expr._mapValueType)
					return this._inlineStmtsJs(stmt, () => this.genStmt(stmt));
				if (is64BitInt(this._typeOf(stmt.expr))) {
					const l = this.genExpr(stmt.expr);
					const binOp = stmt.op === "++" ? "+" : "-";
					return this._withInlineSyncs(
						syncs,
						`${l} = ${this._gen64BitBinary(binOp, l, "1n", this._typeOf(stmt.expr))}`,
					);
				}
				return this._withInlineSyncs(
					syncs,
					`${this.genExpr(stmt.expr)}${stmt.op}`,
				);
			}
			case "ExprStmt":
				return this.genExpr(stmt.expr);
			default:
				return "";
		}
	},

	_withInlineSyncs(syncs, js) {
		return syncs ? `${js}, ${syncs.join(", ")}` : js;
	},

	// `for v, ok := m[k]; ...`: the reads (and the temporaries they need, run
	// in an arrow) become declarators of the `for` initializer.
	_inlineCommaOkMapDefine(stmt) {
		const mark = this.out.length;
		const reads = [];
		this._genCommaOkMapIndex(stmt, stmt.rhs[0], true, null, reads);
		const temps = this.out.splice(mark).map((l) => l.trim());
		// An `in` test must be parenthesised in a `for` initializer.
		const decl = (i, js) => {
			const ref = stmt.lhs[i];
			return `${ref.name} = ${this._isBoxed(ref) ? this._boxInitJs(ref, js) : `(${js})`}`;
		};
		if (temps.length === 0)
			return `let ${reads.map(([i, js]) => decl(i, js)).join(", ")}`;
		this._tmpCounter = (this._tmpCounter ?? 0) + 1;
		const all = `__c${this._tmpCounter}`;
		const values = [0, 1].map(
			(i) => reads.find(([j]) => j === i)?.[1] ?? "undefined",
		);
		return `let ${[
			`${all} = (() => { ${temps.join(" ")} return [${values.join(", ")}]; })()`,
			...reads.map(([i]) => decl(i, `${all}[${i}]`)),
		].join(", ")}`;
	},

	_inlineDefine(stmt, pre = null) {
		if (!pre && this._isCommaOkMapExpr(stmt, stmt.rhs[0]))
			return this._inlineCommaOkMapDefine(stmt);
		const boxed =
			stmt.lhs.length === 1 &&
			stmt.rhs.length === 1 &&
			this._isBoxed(stmt.lhs[0]);
		if (boxed)
			return `let ${stmt.lhs[0].name} = ${this._boxInitJs(stmt.lhs[0], pre ? pre[0] : this.genValueExpr(stmt.rhs[0]))}`;
		const paired = stmt.rhs.length === stmt.lhs.length;
		const rhs =
			pre ??
			stmt.rhs.map((e, i) =>
				paired && stmt.lhs[i].name !== "_"
					? this.genValueExpr(e)
					: this.genExpr(e),
			);
		const lhs = stmt.lhs.map((e) => e.name ?? this.genExpr(e));
		if (lhs.length === 1) return `let ${lhs[0]} = ${rhs[0]}`;
		// `for i, j := 0, 10`: one declarator per variable.
		if (rhs.length === lhs.length) {
			const decls = lhs.map((n, i) =>
				this._isBoxed(stmt.lhs[i], n)
					? `${n} = ${this._boxInitJs(stmt.lhs[i], rhs[i])}`
					: `${n} = ${rhs[i]}`,
			);
			return `let ${decls.join(", ")}`;
		}
		if (lhs.some((n, i) => n !== "_" && this._isBoxed(stmt.lhs[i], n))) {
			this._tmpCounter = (this._tmpCounter ?? 0) + 1;
			const tmp = `__c${this._tmpCounter}`;
			const decls = lhs
				.map((n, i) =>
					n === "_"
						? null
						: `${n} = ${this._isBoxed(stmt.lhs[i], n) ? this._boxInitJs(stmt.lhs[i], `${tmp}[${i}]`) : `${tmp}[${i}]`}`,
				)
				.filter(Boolean);
			return `let ${tmp} = ${rhs[0]}, ${decls.join(", ")}`;
		}
		return `let [${lhs.map((n) => (n === "_" ? "" : n)).join(", ")}] = ${rhs[0]}`;
	},

	// Compound assignments that need more than the JS operator: strict
	// numeric wrapping, 64-bit and float32 arithmetic, wide-int shifts/bitwise,
	// and integer `/=`.
	_needsStrictCompoundStmt(stmt, is64) {
		if (stmt.op === "=") return false;
		const t = this._typeOf(stmt.lhs[0]);
		return (
			this.strict ||
			is64 ||
			this._isFloat32(t) ||
			this._isWideNumberBitOp(stmt.op.slice(0, -1), t) ||
			(stmt.op === "/=" && this.isIntType(t))
		);
	},

	// The right operand of a compound assignment emitted as the JS operator:
	// the count of `<<=` / `>>=` as a JS number (`_looseShiftCount`).
	_compoundShiftCount(stmt, rhsJs) {
		if (stmt.op !== "<<=" && stmt.op !== ">>=") return rhsJs;
		return this._looseShiftCount(rhsJs, this._typeOf(stmt.rhs[0]));
	},

	// The single-expression form of `_genStrictCompound` for `for` post
	// statements: the emitted statement is lifted back out of the output.
	_inlineStrictCompound(stmt, rhsJs) {
		const mark = this.out.length;
		const handled = this._genStrictCompound(
			stmt.lhs[0],
			stmt.op.slice(0, -1),
			rhsJs,
			null,
			null,
			this._typeOf(stmt.rhs[0]),
			stmt.rhs[0],
		);
		const emitted = this.out.splice(mark).map((l) => l.trim());
		if (!handled) return null;
		const js = emitted.join(" ").replace(/;$/, "");
		return js.startsWith("{") ? `(() => ${js})()` : js;
	},

	// A store that needs statements (temporaries, a copy into existing
	// storage) rather than a JS assignment expression.
	_needsStatementStore(stmt) {
		if (stmt.op !== "=") return false;
		return (
			!!stmt._commaOkMap ||
			this._isCommaOkAssertStmt(stmt) ||
			this._isTypeParamDerefAssign(stmt) ||
			this._hasTypeParamDerefTarget(stmt) ||
			this._isStructDerefAssign(stmt) ||
			this._isStableWholeAssign(stmt) ||
			this._isStableTupleAssign(stmt) ||
			stmt.lhs.some(
				(l) =>
					this._isStructDerefTarget(l) ||
					(l.kind === "IndexExpr" && Boolean(l._mapValueType)),
			)
		);
	},

	// `_genAssignStmt` lifted into an immediately-invoked arrow, as
	// `_inlineStrictCompound` does for a `for` post statement.
	_inlineStatementAssign(stmt) {
		return this._inlineStmtsJs(stmt, () => {
			const prev = this._inForPost;
			this._inForPost = true;
			try {
				this._genAssignStmt(stmt);
			} finally {
				this._inForPost = prev;
			}
		});
	},

	// The statements `gen` emits for `stmt`, as one expression: an
	// immediately-invoked arrow, awaited when `stmt` contains an `await` (so
	// it stays in the enclosing async function).
	_inlineStmtsJs(stmt, gen) {
		const mark = this.out.length;
		gen();
		const body = this.out.splice(mark).map((l) => l.trim());
		return hasAwait(stmt)
			? `(await (async () => { ${body.join(" ")} })())`
			: `(() => { ${body.join(" ")} })()`;
	},

	_isMapCompoundAssign(stmt) {
		return (
			stmt.op !== "=" &&
			stmt.lhs.length === 1 &&
			stmt.lhs[0].kind === "IndexExpr" &&
			Boolean(stmt.lhs[0]._mapValueType)
		);
	},

	_inlineAssign(stmt) {
		this._markIndexLvalues(stmt.lhs);
		if (
			this._needsStatementStore(stmt) ||
			this._nilFaultStmtBinds(stmt) ||
			this._isMapCompoundAssign(stmt) ||
			this._isCompoundWithCall(stmt) ||
			this._isComplexCompoundAssign(stmt)
		)
			return this._inlineStatementAssign(stmt);
		const rhs = stmt.rhs.map((e) => this.genExpr(e));
		if (stmt.lhs.length === 1) {
			// `_ = x`: only the right-hand side runs, as in `_genAssignStmt`.
			if (stmt.lhs[0].name === "_" && stmt.op === "=") return rhs[0];
			if (stmt.op !== "=" && is64BitInt(this._typeOf(stmt.lhs[0]))) {
				const binOp = stmt.op.slice(0, -1);
				// Same operand coercion as the statement path (`_genAssignStmt`).
				const r = this._untypedTo64(rhs[0], stmt.rhs[0]);
				const l = this.genExpr(stmt.lhs[0]);
				return `${l} = ${this._gen64BitBinary(binOp, l, r, this._typeOf(stmt.lhs[0]))}`;
			}
			if (
				this._needsStrictCompoundStmt(
					stmt,
					is64BitInt(this._typeOf(stmt.lhs[0])),
				)
			) {
				const strict = this._inlineStrictCompound(stmt, rhs[0]);
				if (strict) return strict;
			}
			if (stmt.op === "&^=")
				return `${this.genExpr(stmt.lhs[0])} &= ~(${rhs[0]})`;
			return `${this.genExpr(stmt.lhs[0])} ${stmt.op} ${this._compoundShiftCount(stmt, rhs[0])}`;
		}
		// Target operands that must run first (calls, or a variable the
		// statement assigns) and `*p` struct targets need statements: lift them
		// into an immediately-invoked arrow, as `_inlineStrictCompound` does.
		const hoisted = this._hoistLhsOperands(stmt, true);
		if (hoisted) return this._inlineStatementAssign(stmt);
		// `i, j = i+1, j-1`: every right-hand side is evaluated first.
		const lhs = stmt.lhs.map((e) =>
			e.name === "_" ? "" : this._genAssignLhsExpr(e),
		);
		const r = rhs.length === 1 ? rhs[0] : `[${rhs.join(", ")}]`;
		return `[${lhs.join(", ")}] = ${r}`;
	},

	_isMapTag(tag) {
		const t =
			this._typeOf(tag)?.kind === "named"
				? this._typeOf(tag).underlying
				: this._typeOf(tag);
		return (
			t?.kind === "map" ||
			this.info?.coreTypeOf(this._infoNode(tag))?.kind === "map"
		);
	},

	// A type parameter whose whole type set is nilable but has no single core
	// type (a union like `~map | ~[]`): the checker marks the tag so `case nil`
	// is judged per instantiation, as a map tag is.
	_isNilableUnionTag(tag) {
		return (
			this._typeOf(tag)?.kind === "typeParam" &&
			this.info?.isNilableUnion(this._infoNode(tag))
		);
	},

	// A fresh `__swN` name for a switch's tag temporary.
	_allocSwitchTemp() {
		this._swCounter = (this._swCounter ?? 0) + 1;
		return `__sw${this._swCounter}`;
	},

	// The `return` statement that yields the current function's named results.
	_namedReturnExpr() {
		const vars = this.namedReturnVars;
		return vars.length === 1
			? `return ${vars[0]};`
			: `return [${vars.join(", ")}];`;
	},

	_complexSwitchCases(tag) {
		// A complex tag is an object: cases compare its parts.
		const tmp = this._allocSwitchTemp();
		this.line(`const ${tmp} = ${tag};`);
		return {
			tag: "true",
			caseExpr: (e) => {
				if (this._isIfaceType(this._typeOf(e))) {
					// An interface case compares by dynamic type and value.
					this.useHelper("ifeq");
					return `__ifeq(${tmp}, ${this._genIfaceOperand(e)})`;
				}
				return this._genComplexEquality(
					"===",
					"&&",
					tmp,
					this._genComplexOperand(e),
				);
			},
		};
	},

	_typeParamSwitchCases(stmt, tag) {
		if (this._typeOf(stmt.tag)?.kind !== "typeParam") return null;
		const factory = this._typeParamZeroFactory(this._typeOf(stmt.tag).name);
		if (!factory) return null;
		// Type-parameter tags may be structs, arrays, or interfaces at run time.
		this.useHelper("equal");
		this.useHelper("geq");
		const tmp = this._allocSwitchTemp();
		this.line(`const ${tmp} = ${tag};`);
		return {
			tag: "true",
			caseExpr: (e) => {
				if (this._isIfaceType(this._typeOf(e))) {
					this.useHelper("ifeq");
					return `__ifeq(${this._boxForIface(tmp, this._typeOf(stmt.tag))}, ${this._genIfaceOperand(e)})`;
				}
				return `__geq(${factory}, ${tmp}, ${this.genExpr(e)})`;
			},
		};
	},

	_hasIfaceSwitchCase(stmt) {
		return stmt.cases.some((c) =>
			c.list?.some((e) => this._isIfaceType(this._typeOf(e))),
		);
	},

	_needsPointerOrIfaceCaseSwitch(stmt) {
		const t = this._typeOf(stmt.tag);
		if (!t) return false;
		return (
			(t.kind === "pointer" && t.base?.kind === "typeParam") ||
			this._isScalarPointerType(t) ||
			this._hasIfaceSwitchCase(stmt)
		);
	},

	_pointerOrIfaceSwitchCases(stmt, tag) {
		if (!this._needsPointerOrIfaceCaseSwitch(stmt)) return null;
		const tagType = this._typeOf(stmt.tag);
		const scalarPtr = this._isScalarPointerType(tagType);
		const tmp = this._allocSwitchTemp();
		this.line(`const ${tmp} = ${tag};`);
		return {
			tag: "true",
			caseExpr: (e) => {
				if (this._isIfaceType(this._typeOf(e))) {
					this.useHelper("ifeq");
					return `__ifeq(${this._boxForIface(tmp, tagType)}, ${this._genIfaceOperand(e)})`;
				}
				if (this._isNilLiteral(e)) return `${tmp} === null`;
				if (scalarPtr) {
					this.useHelper("ptreq");
					return `__ptreq(${tmp}, ${this.genExpr(e)})`;
				}
				return `${tmp} === ${this.genExpr(e)}`;
			},
		};
	},

	_structSwitchCases(stmt, tag, namedTag) {
		// Struct and array tags compare by value, not by reference.
		this.useHelper("equal");
		const tmp = this._allocSwitchTemp();
		this.line(`const ${tmp} = ${tag};`);
		return {
			tag: "true",
			caseExpr: (e) => {
				if (!this._isIfaceType(this._typeOf(e)))
					return this._genValueEqual(
						this._typeOf(stmt.tag),
						tmp,
						this.genExpr(e),
					);
				// An interface case compares by dynamic type, not structure.
				this.useHelper("ifeq");
				const boxed = namedTag
					? this._genNamedIfaceBox(tmp, stmt.tag._ifaceNamedType, false)
					: tmp;
				return `__ifeq(${boxed}, ${this._genIfaceOperand(e)})`;
			},
		};
	},

	_mapSwitchCases(tag) {
		// A nil map is a sentinel object in JS, not `null`: `case nil`
		// goes through `__isnm`, as `m == nil` does. A nilable-union type
		// parameter holds `null` for a nil slice or func and the sentinel for
		// a nil map, so `__isnm` judges both.
		this.useHelper(this.strict ? "nilMap" : "nm");
		const tmp = this._allocSwitchTemp();
		this.line(`const ${tmp} = ${tag};`);
		return {
			tag: "true",
			caseExpr: (e) =>
				this._isNilLiteral(e)
					? `__isnm(${tmp})`
					: `${tmp} === ${this.genExpr(e)}`,
		};
	},

	_ifaceSwitchCases(stmt, tag) {
		this.useHelper("ifeq");
		const tmp = this._allocSwitchTemp();
		this.line(`const ${tmp} = ${tag};`);
		return {
			tag: "true",
			// A JS-dynamic operand holds a JavaScript value: functions compare
			// by identity there.
			caseExpr: (e) =>
				`__ifeq(${tmp}, ${this._genIfaceOperand(e)}${
					anyKind(this._typeOf(stmt.tag)) === "dynamic" ||
					anyKind(this._typeOf(e)) === "dynamic"
						? ", true"
						: ""
				})`,
		};
	},

	// Interface-typed tags may hold boxed named values; cases compare with __ifeq.
	_switchTagAndCases(stmt) {
		const namedTag =
			stmt.tag &&
			this._isStructOrArrayType(this._typeOf(stmt.tag)) &&
			this._isNamedBoxKind(stmt.tag);
		// A struct or array tag stays unboxed: concrete cases compare it by
		// value, and interface cases box the saved copy.
		const genTag = () => (stmt.tag ? this.genExpr(stmt.tag) : "true");
		const tag = namedTag
			? this._withNodeFlag("noNamedBox", stmt.tag, genTag)
			: genTag();
		if (!stmt.tag) return { tag, caseExpr: (e) => this.genExpr(e) };
		const t = this._typeOf(stmt.tag);
		if (this._isStructOrArrayType(t))
			return this._structSwitchCases(stmt, tag, namedTag);
		if (isComplex(t)) return this._complexSwitchCases(tag);
		if (this._isMapTag(stmt.tag) || this._isNilableUnionTag(stmt.tag))
			return this._mapSwitchCases(tag);
		return (
			this._typeParamSwitchCases(stmt, tag) ??
			(this._isIfaceType(t) ? this._ifaceSwitchCases(stmt, tag) : null) ??
			this._pointerOrIfaceSwitchCases(stmt, tag) ?? {
				tag,
				caseExpr: (e) => this.genExpr(e),
			}
		);
	},

	_switchNeedsBlock(stmt) {
		return (
			stmt.tag &&
			(this._isStructOrArrayType(this._typeOf(stmt.tag)) ||
				this._isIfaceType(this._typeOf(stmt.tag)) ||
				isComplex(this._typeOf(stmt.tag)) ||
				this._isMapTag(stmt.tag) ||
				this._isNilableUnionTag(stmt.tag) ||
				(this._typeOf(stmt.tag)?.kind === "typeParam" &&
					Boolean(this._typeParamZeroFactory(this._typeOf(stmt.tag).name))) ||
				this._needsPointerOrIfaceCaseSwitch(stmt))
		);
	},

	genSwitch(stmt) {
		const genBody = () => {
			const { tag, caseExpr } = this._switchTagAndCases(stmt);
			this.line(`switch (${tag}) {`);
			// An unlabeled `break` in a range-over-func body ends this JS switch.
			const inIter = this._inIteratorBody;
			if (inIter) this._iterSwitchDepth++;
			this.indented(() => {
				for (const c of stmt.cases) {
					if (c.list) {
						for (const e of c.list) this.line(`case ${caseExpr(e)}:`);
					} else {
						this.line("default:");
					}
					// Wrap each case body in {} so `let` declarations don't bleed
					// across sibling cases (JS switch shares one block scope).
					this.line("{");
					this.indented(() => {
						this.genBlock(c);
						// Go doesn't fall through by default — add break unless last stmt is return/break
						const last = c.stmts[c.stmts.length - 1];
						if (
							!last ||
							(last.kind !== "ReturnStmt" && last.kind !== "BranchStmt")
						) {
							this.line("break;");
						}
					});
					this.line("}");
				}
			});
			if (inIter) this._iterSwitchDepth--;
			this.line("}");
		};

		if (stmt.init) {
			this.line("{");
			this.indented(() => {
				this._genScopedInit(stmt.init, () => {
					this._emitOwnClears(stmt, stmt._line ?? null);
					genBody();
				});
			});
			this.line("}");
		} else if (this._switchNeedsBlock(stmt)) {
			// The tag temporary is a `const`, which cannot directly follow a label.
			this.line("{");
			this.indented(genBody);
			this.line("}");
		} else {
			genBody();
		}
	},

	// The value a single-type clause binds: the unboxed value of a named
	// non-struct case, a copy of an array, struct or type-parameter case, else
	// the boxed value.
	_typeSwitchBinding(only) {
		if (!only) return "__tsw";
		const unboxed = this._assertedValueJs(only, "__tsw");
		return this._copyValueJs(this._typeFromNode(only), unboxed);
	},

	_genTypeSwitchClause(stmt, clause, valueJs) {
		if (!stmt.assign) {
			this.genBlock(clause);
			return;
		}
		const name = stmt.assign;
		// The clause's own variable: boxed when the function scan found its
		// address taken (`_boxedVars` and `_boxedTypeParams` hold every
		// declaration, each clause's included).
		const ref = this._varRef(clause, name);
		const init = this._isBoxed(ref) ? this._boxInitJs(ref, valueJs) : valueJs;
		this.line(`let ${name} = ${init};`);
		this.genBlock(clause);
	},

	// Labels the type switch's `{ … }` when a clause has an unlabeled `break`:
	// JS would end the enclosing loop (or reject the `break`), as the clauses
	// are not a JS `switch`. Each such `break` is marked with the label.
	_typeSwitchBreakLabel(stmt) {
		let label = null;
		const visit = (node) => {
			if (!node || typeof node !== "object") return;
			if (Array.isArray(node)) return node.forEach(visit);
			if (BREAK_SCOPES.has(node.kind)) return;
			if (
				node.kind === "BranchStmt" &&
				node.keyword === "break" &&
				!node.label
			) {
				this._tswBreakCounter = (this._tswBreakCounter ?? 0) + 1;
				label ??= `__tswb${this._tswBreakCounter}`;
				this._breakLabels.set(node, label);
				return;
			}
			forEachChild(node, visit);
		};
		for (const c of stmt.cases) visit(c.stmts);
		return label;
	},

	genTypeSwitch(stmt) {
		const breakLabel = this._typeSwitchBreakLabel(stmt);
		if (breakLabel) this.line(`${breakLabel}:`);
		this.line("{");
		this.indented(() => {
			if (stmt.init) {
				this._genScopedInit(stmt.init, () => {
					this._emitOwnClears(stmt, stmt._line ?? null);
					this._genTypeSwitchBody(stmt);
				});
			} else {
				this._genTypeSwitchBody(stmt);
			}
		});
		this.line("}");
	},

	_genTypeSwitchBody(stmt) {
		const val = this.genExpr(stmt.expr);
		this.line(`const __tsw = ${val};`);
		// The binding is declared per clause, after the switch expression
		// was evaluated (`switch x := any(x).(type)` reads the outer `x`).
		let first = true;
		let hasDefault = false;
		for (const c of stmt.cases) {
			if (!c.types) {
				// default case — emit last
				hasDefault = c;
				continue;
			}
			const cond = c.types
				.map((t) => this._typeCheckExpr(t, "__tsw"))
				.join(" || ");
			this.line(`${first ? "if" : "else if"} (${cond}) {`);
			this.indented(() => {
				const only = c.types.length === 1 ? c.types[0] : null;
				this._genTypeSwitchClause(stmt, c, this._typeSwitchBinding(only));
			});
			this.line("}");
			first = false;
		}
		if (hasDefault) {
			this.line(first ? "{" : "else {");
			this.indented(() => {
				this._genTypeSwitchClause(stmt, hasDefault, "__tsw");
			});
			this.line("}");
		}
	},
};
