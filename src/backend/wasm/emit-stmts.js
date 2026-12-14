// src/backend/wasm/emit-stmts.js
// FunctionEmitter mixin: statement emission (decls, assignment, control flow, return).

import {
	expandPromotedLhsSelectors,
	lhsOperandBinds,
} from "../../lower/assign-order.js";
import {
	loopVarsCapturedInLoop,
	namedReturnSlotName,
} from "../../lower/captures.js";
import { rootIdentName } from "../../lower/ownership.js";
import {
	getOrCreateIteratorFuncLit,
	isIntRangeType,
	isIteratorRangeFor,
	isRangeFor,
} from "../../lower/range.js";
import { hasCallOrReceive, someChild } from "../../lower/walk.js";
import { BOOL } from "../../typechecker/types.js";
import {
	getMapKeyValTypes,
	isArrayType,
	isBarePointerToStruct,
	isComplex,
	isComplex64,
	isEmptyInterface,
	isFloat,
	isFuncType,
	isInterfaceType,
	isMapType,
	isNonEmptyInterface,
	isPointerToStruct,
	isScalarType,
	isSigned,
	isSliceType,
	isStringType,
	isStructType,
	isTaggedSliceType,
	pointerBase,
	resolvedType,
} from "./types.js";

const ALWAYS_PANIC_EXPR_KINDS = new Set([
	"IndexExpr",
	"SliceExpr",
	"TypeAssertExpr",
	"StarExpr",
]);

const ORDERED_CHILD_KEYS = {
	UnaryExpr: ["operand"],
	StarExpr: ["expr"],
	ParenExpr: ["expr"],
	TypeAssertExpr: ["expr"],
	TypeConversion: ["expr"],
	BinaryExpr: ["left", "right"],
	IndexExpr: ["expr", "index"],
	SliceExpr: ["expr", "low", "high", "max"],
};

function hasReturnInBlock(n) {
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
		for (const k of Object.keys(x)) {
			if (k.startsWith("_")) continue;
			check(x[k]);
		}
	};
	check(n);
	return found;
}

function sameWasmType(a, b) {
	if (a === b) return true;
	if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
	return (
		a.kind === b.kind &&
		a.nullable === b.nullable &&
		a.typeIndex === b.typeIndex &&
		a.heapType === b.heapType
	);
}

// A plain `string`: the one string type that lives in `any` as the bare
// string. A named string type is boxed like any other scalar (see emitExpr).
function isBareStringType(t, checker) {
	return isStringType(t, checker) && t.kind !== "named";
}

export class StmtsEmitter {
	emitVarDecl(stmt) {
		const decls = stmt.decls ?? stmt.specs ?? [stmt];
		for (const spec of decls) {
			const names = spec.names ?? (spec.name ? [spec.name] : []);
			const values = spec.value ?? (spec.init ? [spec.init] : []);

			// `var a, b = f()` / `var v, ok = m[k]` bind like `a, b := ...`.
			if (names.length > 1 && values.length === 1) {
				this.emitDefineStmt({
					lhs: names.map((name) => ({
						kind: "Ident",
						name,
						_declType: spec.type,
					})),
					rhs: values,
				});
				continue;
			}

			const lhsNodes = names.map((name) => ({ kind: "Ident", name }));
			const rhsVals =
				values.length > 0
					? this._parallelAssignValues(lhsNodes, values, true)
					: [];

			for (let i = 0; i < names.length; i++) {
				const name = names[i];
				const r = rhsVals[i];
				const rawType = spec.type ?? r?._type;
				const wType = this.toWasmType(rawType);
				// Evaluate the initializer before allocating the new local slot so
				// shadowing declarations like `var y = y + 1` read the outer `y`.
				if (r) {
					this.emitExpr(r, wType);
					this._emitCopyIfValue(r, rawType, wType);
				} else {
					this.emitZeroValue(rawType, wType);
				}
				const localIdx = this.allocLocal(name, wType, rawType);
				const localInfo = this.locals.get(name);
				if (localInfo?.isBoxed) {
					this.pushInstruction({
						op: "struct.new",
						typeIndex: localInfo.boxInfo.typeIndex,
					});
				}
				this.pushInstruction({ op: "local.set", index: localIdx });
			}

			if (values.length > 0) {
				this._releaseParallelTemps(rhsVals, values);
			}
		}
	}

	emitDefineStmt(stmt) {
		const lhsNodes = Array.isArray(stmt.lhs) ? stmt.lhs : [stmt.lhs];
		const rhsNodes = Array.isArray(stmt.rhs) ? stmt.rhs : [stmt.rhs];

		if (
			rhsNodes.length === 1 &&
			lhsNodes.length === 2 &&
			rhsNodes[0].kind === "TypeAssertExpr"
		) {
			this._emitCommaOkTypeAssert(lhsNodes[0], lhsNodes[1], rhsNodes[0], true);
			return;
		}

		if (
			rhsNodes.length === 1 &&
			lhsNodes.length === 2 &&
			rhsNodes[0].kind === "IndexExpr" &&
			isMapType(
				rhsNodes[0].expr._type ?? this._resolveExprGoType(rhsNodes[0].expr),
				this.mod.checker,
			)
		) {
			this._emitCommaOkMapIndex(lhsNodes[0], lhsNodes[1], rhsNodes[0], true);
			return;
		}

		if (
			rhsNodes.length === 1 &&
			lhsNodes.length > 1 &&
			rhsNodes[0]._type?.kind === "tuple"
		) {
			this._emitTupleDefine(lhsNodes, rhsNodes[0]);
			return;
		}

		const rhsVals = this._parallelAssignValues(lhsNodes, rhsNodes, true);
		for (let i = 0; i < lhsNodes.length; i++) {
			this._emitDefineSingle(lhsNodes[i], rhsVals[i]);
		}
		this._releaseParallelTemps(rhsVals, rhsNodes);
	}

	_emitDefineSingle(l, r) {
		if (!r || l.kind !== "Ident") return;
		if (l.name === "_") {
			this.emitExpr(r);
			this.pushInstruction("drop");
			return;
		}
		if (l._redecl && this.resolveLocal(l)) {
			this._emitAssignSingle(l, r, "=");
			return;
		}
		const goType = l._declType ?? r._type;
		const wType = this.toWasmType(goType);
		// The value is computed before the new name exists: `x := x * 2`
		// in an inner block reads the outer `x`.
		this.emitExpr(r, wType);
		this._emitCopyIfValue(r, goType, wType);
		const idx = this.allocLocal(l.name, wType, goType);
		const localInfo = this.locals.get(l.name);
		if (localInfo?.isBoxed) {
			this.pushInstruction({
				op: "struct.new",
				typeIndex: localInfo.boxInfo.typeIndex,
			});
		}
		this.pushInstruction({ op: "local.set", index: idx });
	}

	// Stores a multi-value call into temporaries (last result first), then
	// assigns each one to its target.  Used when a target is not a plain new
	// local: an index, field or dereference, or a name redeclared by `:=`.
	_emitTupleViaTemps(lhsNodes, rhsNode, assignOne, hoist) {
		const tupleTypes = rhsNode._type.types;
		// The call is a right-hand side: target operands run before it.
		const hoisted = hoist ? this._hoistLhsOperands(lhsNodes, [rhsNode]) : null;
		this.emitExpr(rhsNode);
		const temps = [];
		for (let i = lhsNodes.length - 1; i >= 0; i--) {
			const goType = tupleTypes[i];
			const wType = this.toWasmType(goType);
			const name = `__tup_tmp_${this.tempCounter++}`;
			const idx = this.allocLocal(name, wType, goType, true);
			this.pushInstruction({ op: "local.set", index: idx });
			temps[i] = { kind: "Ident", name, _type: goType, _parTmp: true };
		}
		hoisted?.materialize();
		for (let i = 0; i < lhsNodes.length; i++) assignOne(lhsNodes[i], temps[i]);
		hoisted?.release();
		for (const t of temps) this.locals.delete(t.name);
	}

	_isPlainTupleTarget(l) {
		return l.kind === "Ident";
	}

	_emitTupleDefine(lhsNodes, rhsNode) {
		const tupleTypes = rhsNode._type.types;
		if (
			lhsNodes.some(
				(l, i) =>
					!this._isPlainTupleTarget(l) ||
					l._redecl ||
					(l._declType &&
						!sameWasmType(
							this.toWasmType(l._declType),
							this.toWasmType(tupleTypes[i]),
						)),
			)
		) {
			this._emitTupleViaTemps(lhsNodes, rhsNode, (l, t) =>
				this._emitDefineSingle(l, t),
			);
			return;
		}
		// Evaluate the call before allocating the new locals so shadowing
		// declarations like `var a, b = pair(a)` or `a, b := pair(a)` read
		// the outer variable.
		this.emitExpr(rhsNode);

		for (let i = lhsNodes.length - 1; i >= 0; i--) {
			const l = lhsNodes[i];
			if (l.kind === "Ident" && l.name !== "_") {
				const goType = l._declType ?? tupleTypes[i];
				const wType = this.toWasmType(goType);
				const idx = this.allocLocal(l.name, wType, goType);
				const localInfo = this.locals.get(l.name);
				if (localInfo?.isBoxed) {
					this.pushInstruction({
						op: "struct.new",
						typeIndex: localInfo.boxInfo.typeIndex,
					});
				}
				this.pushInstruction({ op: "local.set", index: idx });
			} else {
				this.pushInstruction("drop");
			}
		}
	}

	emitAssignStmt(stmt) {
		const { lhs, rhs, op } = stmt;
		if (op === ":=" || op === "=") {
			this._emitAssign(lhs, rhs, op);
		} else {
			this._emitCompoundAssign(lhs, rhs, op);
		}
	}

	_emitAssign(lhs, rhs, op) {
		const lhsNodes = Array.isArray(lhs) ? lhs : [lhs];
		const rhsNodes = Array.isArray(rhs) ? rhs : [rhs];

		if (
			rhsNodes.length === 1 &&
			lhsNodes.length === 2 &&
			rhsNodes[0].kind === "TypeAssertExpr"
		) {
			// Target operands run before the asserted expression.
			const hoisted =
				op === "="
					? this._hoistLhsOperands(lhsNodes, rhsNodes, false, true)
					: null;
			this._emitCommaOkTypeAssert(
				lhsNodes[0],
				lhsNodes[1],
				rhsNodes[0],
				op === ":=",
				hoisted ? () => hoisted.materialize() : null,
			);
			hoisted?.release();
			return;
		}

		if (
			rhsNodes.length === 1 &&
			lhsNodes.length === 2 &&
			rhsNodes[0].kind === "IndexExpr" &&
			isMapType(
				rhsNodes[0].expr._type ?? this._resolveExprGoType(rhsNodes[0].expr),
				this.mod.checker,
			)
		) {
			// Target operands run before the map and key.
			const hoisted =
				op === "="
					? this._hoistLhsOperands(lhsNodes, rhsNodes, false, true)
					: null;
			this._emitCommaOkMapIndex(
				lhsNodes[0],
				lhsNodes[1],
				rhsNodes[0],
				op === ":=",
				hoisted ? () => hoisted.materialize() : null,
			);
			hoisted?.release();
			return;
		}

		if (
			rhsNodes.length === 1 &&
			lhsNodes.length > 1 &&
			rhsNodes[0]._type?.kind === "tuple"
		) {
			this._emitTupleAssign(lhsNodes, rhsNodes[0], op);
			return;
		}

		const hoisted =
			op === "="
				? this._hoistLhsOperands(lhsNodes, rhsNodes, false, !!this._inForPost)
				: null;
		const rhsVals = this._parallelAssignValues(
			lhsNodes,
			rhsNodes,
			false,
			!!hoisted?.hasDeferred,
		);
		hoisted?.materialize();
		for (let i = 0; i < lhsNodes.length; i++) {
			this._emitAssignSingle(lhsNodes[i], rhsVals[i], op);
		}
		this._releaseParallelTemps(rhsVals, rhsNodes);
		hoisted?.release();
	}

	// `k, xs[k] = 1, 5`: Go evaluates the operands of every index and field
	// target before any assignment.  An operand that mentions a variable
	// assigned by the same statement is evaluated into a temporary first.
	// When a call appears anywhere in the statement, Go also runs the target
	// operands before the right-hand sides: then every non-constant operand
	// is bound, in source order.
	// Chained operands (such as an aliased `ps.PSub` or `xs[0]`) run their
	// roots, indices, and speculative loads before the right-hand side and
	// replay any failed nil/bounds check in `materialize()` after the
	// right-hand side and before any store.
	// With `callOnly`, plain-variable operands are read after the right-hand
	// side; only operands with a call or receive are bound first.
	_emitHoistCheckIfDescendedBase(node, copyKey, deferred) {
		if (!copyKey || node.kind !== "IndexExpr" || node.expr._parTmp) return;
		if (this._decomposeLhsBase(node.expr).steps.length === 0) return;
		deferred.push({ checkExpr: node.expr });
	}

	_hoistLhsOperands(lhsNodes, rhsNodes, single = false, callOnly = false) {
		const restorePromoted = expandPromotedLhsSelectors(lhsNodes);
		const binds = lhsOperandBinds(lhsNodes, rhsNodes, {
			single,
			callOnly,
			descendChains: false,
			isConst: (n) => this._isConstOperand(n),
			isAggregate: (n) => {
				const t = n._type ?? this._resolveExprGoType(n);
				return this._isValueStruct(t) || this._isValueArray(t);
			},
		});
		if (binds.length === 0) {
			restorePromoted();
			return null;
		}
		const undo = [];
		const names = [];
		const deferred = [];
		for (const { node, key } of binds) {
			const operand = node[key];
			const goType = operand._type ?? this._resolveExprGoType(operand);
			const wType = this.toWasmType(goType);
			const name = `__lhs_tmp_${this.tempCounter++}`;
			const idx = this.allocLocal(name, wType, goType, true);
			const copyKey = key === "index";
			const decomp = this._decomposeLhsBase(operand);
			const deferredBase =
				decomp.steps.length > 0
					? this._prepareLhsBaseFrom(decomp, wType)
					: this._exprMayPanic(operand)
						? this._prepareDeferredExpr(operand, wType)
						: null;
			if (deferredBase) {
				this._emitHoistCheckIfDescendedBase(node, copyKey, deferred);
				deferredBase.emitPreRhs();
				deferred.push({ base: deferredBase, idx, goType, wType, copyKey });
			} else {
				this.emitExpr(operand, wType);
				if (copyKey) this._emitCopyIfValue(operand, goType, wType);
				this.pushInstruction({ op: "local.set", index: idx });
			}
			undo.push([node, key, operand]);
			names.push(name);
			node[key] = { kind: "Ident", name, _type: goType, _parTmp: true };
		}
		return {
			hasDeferred: deferred.length > 0,
			materialize: () => {
				for (const entry of deferred) {
					if (entry.checkExpr) {
						this.emitExpr(entry.checkExpr);
						this.pushInstruction("drop");
						continue;
					}
					entry.base.emitAddr();
					if (entry.copyKey)
						this._emitCopyIfValue(
							{ _type: entry.goType },
							entry.goType,
							entry.wType,
						);
					this.pushInstruction({ op: "local.set", index: entry.idx });
				}
			},
			release: () => {
				for (const [node, key, v] of undo) node[key] = v;
				restorePromoted();
				for (const n of names) this.locals.delete(n);
				for (let i = deferred.length - 1; i >= 0; i--) {
					deferred[i].base?.release();
				}
			},
		};
	}

	// `x, y = y, x`: Go evaluates every right-hand side before assigning.
	// When a later value could see an earlier assignment, every value that
	// is not pure is stored in a temporary first (in source order, so side
	// effects keep their order).  Pure values stay inline, so `i, n = 0,
	// len(xs)` is unchanged.  A definition only exposes its redeclared
	// names: a new name is not visible to the values being assigned to it.
	_parallelAssignValues(lhsNodes, rhsNodes, define = false, forceEval = false) {
		if (lhsNodes.length < 2 || rhsNodes.length !== lhsNodes.length)
			return rhsNodes;
		const roots = new Set(
			lhsNodes.map((l) => rootIdentName(l)).filter((n) => n && n !== "_"),
		);
		const pure = rhsNodes.map((r) => this._independentOf(r, roots));
		const redecl = lhsNodes.some((l) => l._redecl);
		const observes = (r, i) =>
			define ? this._mentions(r, roots) || (redecl && !pure[i]) : !pure[i];
		if (!rhsNodes.some((r, i) => (forceEval || i > 0) && observes(r, i)))
			return rhsNodes;
		const inPlace = lhsNodes.some(
			(l) => this._isInPlaceArrayStore(l) || this._isStableTarget(l),
		);
		return rhsNodes.map((r, i) => {
			if (pure[i]) return r;
			const goType = r._type ?? this._resolveExprGoType(r);
			const wType = this.toWasmType(goType);
			const name = `__par_tmp_${this.tempCounter++}`;
			const idx = this.allocLocal(name, wType, goType, true);
			this.emitExpr(r, wType);
			// An array temp must snapshot the value when a target is stored in
			// place (`a, b = b, a` with `p := &a`): the store would otherwise
			// change what the temp holds.  The snapshot is already a fresh
			// copy, so assigning from the temp does not copy it again.
			const isArr = this._isValueArray(goType);
			const snapshot = inPlace && (isArr || this._isValueStruct(goType));
			if (snapshot) this._emitCopyIfValue(r, goType, wType);
			this.pushInstruction({ op: "local.set", index: idx });
			return {
				kind: "Ident",
				name,
				_type: goType,
				_parTmp: true,
				_freshArray: snapshot && isArr,
			};
		});
	}

	// True when assigning to `l` writes into an existing array object (so an
	// earlier-read array value sharing that object would see the write): a
	// boxed (address-taken) array local, `*p` on an array pointer, or an
	// element of an array.
	_isInPlaceArrayStore(l) {
		if (l.kind === "Ident") {
			const info = this.resolveLocal(l);
			return !!info?.isBoxed && this._isValueArray(info.goType);
		}
		if ((l.kind === "UnaryExpr" && l.op === "*") || l.kind === "StarExpr") {
			const t = (l.operand ?? l.expr)?._type;
			return this._isValueArray(t?.base ?? t);
		}
		if (l.kind === "IndexExpr") {
			const t = l.expr._type ?? this._resolveExprGoType(l.expr);
			return (
				this._isValueArray(t) ||
				(t?.kind === "pointer" && this._isValueArray(t.base))
			);
		}
		return false;
	}

	// True when `l` is an array or struct target that a whole-value
	// assignment writes in place (see `_needsStableStore`).
	_isStableTarget(l) {
		const t = l._type ?? this._resolveExprGoType(l);
		return this._needsStableStore(l, t);
	}

	// A literal, an untyped constant, or a name that is neither a local nor a
	// global (a named constant or an imported package).
	_isConstOperand(n) {
		if (n.kind === "BasicLit" || n._type?.kind === "untyped") return true;
		return (
			n.kind === "Ident" &&
			!this.resolveLocal(n) &&
			!this.mod.resolveGlobal(n.name)
		);
	}

	_mentions(node, names) {
		if (!node || typeof node !== "object") return false;
		if (node.kind === "Ident" && names.has(node.name)) return true;
		return someChild(node, (child) => this._mentions(child, names));
	}

	_releaseParallelTemps(rhsVals, rhsNodes) {
		if (rhsVals === rhsNodes) return;
		for (const r of rhsVals) if (r?._parTmp) this.locals.delete(r.name);
	}

	// True when evaluating `node` cannot observe an assignment to `roots`
	// (or through a pointer) and has no side effects.
	_independentOf(node, roots) {
		if (!node || typeof node !== "object") return true;
		switch (node.kind) {
			case "BasicLit":
				return true;
			case "Ident":
				return this._independentIdent(node, roots);
			case "BinaryExpr":
				if (
					!node._const &&
					(node.op === "/" || node.op === "%") &&
					!isFloat(this._exprGoType(node))
				)
					return false;
				return (
					this._independentOf(node.left, roots) &&
					this._independentOf(node.right, roots)
				);
			case "UnaryExpr":
				return (
					node.op !== "*" &&
					node.op !== "&" &&
					this._independentOf(node.operand, roots)
				);
			case "CallExpr":
				return this._isPureLenCall(node, roots);
			default:
				return false;
		}
	}

	_independentIdent(node, roots) {
		if (node._const) return true;
		if (roots.has(node.name)) return false;
		const local = this.resolveLocal(node);
		return !!local && !local.isBoxed;
	}

	// `len`/`cap` of a pure operand.
	_isPureLenCall(node, roots) {
		const fn = node.func;
		if (fn?.kind !== "Ident" || (fn.name !== "len" && fn.name !== "cap"))
			return false;
		if (this.resolveLocal(fn) || node.args?.length !== 1) return false;
		return this._independentOf(node.args[0], roots);
	}

	// The one store into a variable (a plain local, a boxed local that a
	// closure captures or whose address is taken, or a global).  A struct or
	// array value is copied unless `r` is already a fresh value, and written
	// into the existing storage when the variable's address may be held, so
	// every earlier pointer or slice view sees the new value.  Every
	// statement that assigns to a variable ends here: assignment, tuple,
	// comma-ok and range stores name their value as `r`.
	emitStoreValue(l, r, localInfo, op = "=") {
		if (
			localInfo &&
			op !== ":=" &&
			this._needsStableStore(l, localInfo.goType)
		) {
			this._emitStableStore(localInfo.goType, r, () => {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				if (localInfo.isBoxed)
					this.pushInstruction({
						op: "struct.get",
						typeIndex: localInfo.boxInfo.typeIndex,
						fieldIndex: 0,
					});
			});
			return;
		}
		const globalStable =
			!localInfo && op !== ":=" && this.mod.resolveGlobal(l.name);
		if (globalStable && this._needsStableStore(l, globalStable.goType)) {
			this._emitStableStore(globalStable.goType, r, () => {
				this.pushInstruction({ op: "global.get", index: globalStable.index });
			});
			return;
		}
		if (localInfo) {
			if (localInfo.isBoxed && this._isValueArray(localInfo.goType)) {
				// Pointers to the array (`&a`) hold its reference: write in place.
				this._emitArrayStoreInto(localInfo.goType, r, () => {
					this.pushInstruction({ op: "local.get", index: localInfo.index });
					this.pushInstruction({
						op: "struct.get",
						typeIndex: localInfo.boxInfo.typeIndex,
						fieldIndex: 0,
					});
				});
				return;
			}
			if (localInfo.isBoxed) {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.emitExpr(r, localInfo.boxInfo.wType);
				this._emitCopyIfValue(r, localInfo.goType, localInfo.boxInfo.wType);
				this.pushInstruction({
					op: "struct.set",
					typeIndex: localInfo.boxInfo.typeIndex,
					fieldIndex: 0,
				});
				return;
			}
			this.emitExpr(r, localInfo.type);
			this._emitCopyIfValue(r, localInfo.goType, localInfo.type);
			this.pushInstruction({ op: "local.set", index: localInfo.index });
			return;
		}
		const globalInfo = this.mod.resolveGlobal(l.name);
		if (globalInfo) {
			this.emitExpr(r, globalInfo.type);
			this._emitCopyIfValue(r, globalInfo.goType, globalInfo.type);
			this.pushInstruction({ op: "global.set", index: globalInfo.index });
		}
	}

	_emitAssignSingle(l, r, op) {
		if (!r) return;
		while (l?.kind === "ParenExpr") l = l.expr;
		if (l.kind === "Ident") {
			if (l.name === "_") {
				this.emitExpr(r);
				this.pushInstruction("drop");
				return;
			}
			let localInfo = this.resolveLocal(l);
			if (!localInfo && op === ":=") {
				const wType = this.toWasmType(r._type);
				this.allocLocal(l.name, wType, r._type);
				localInfo = this.locals.get(l.name);
			}
			this.emitStoreValue(l, r, localInfo, op);
			return;
		}

		if (l.kind === "SelectorExpr") {
			const structInfo = this._resolveStructInfo(l.expr);
			if (!structInfo) {
				throw new Error(
					`Cannot resolve struct for selector assignment: ${l.field}`,
				);
			}
			const path = this._resolveFieldPath(structInfo, l.field);
			if (!path) {
				throw new Error(
					`Unknown field '${l.field}' on struct '${structInfo.name}'`,
				);
			}
			const lastStep = path[path.length - 1];
			const baseGoType = this._exprGoType(l.expr);
			const baseWType = this.toWasmType(baseGoType);
			const base = this._prepareLhsBase(l.expr, baseWType);
			const emitBaseAndTraverse = (includeLast) => {
				base.emitAddr();
				this._emitNilCheck(baseGoType);
				const limit = includeLast ? path.length : path.length - 1;
				for (let i = 0; i < limit; i++) {
					const step = path[i];
					this.pushInstruction({
						op: "struct.get",
						typeIndex: step.structInfo.typeIndex,
						fieldIndex: step.fieldIndex,
					});
					if (i < path.length - 1) {
						this._emitNilCheck(step.field.goType);
					}
				}
			};

			if (this._needsStableStore(l, lastStep.field.goType)) {
				this._emitStableStore(
					lastStep.field.goType,
					r,
					() => emitBaseAndTraverse(true),
					() => base.emitPreRhs(),
				);
				base.release();
				return;
			}
			const valTmp = this.acquireTemp(lastStep.field.wType);
			base.emitPreRhs();
			this.emitExpr(r, lastStep.field.wType);
			this._emitCopyIfValue(r, lastStep.field.goType, lastStep.field.wType);
			this.pushInstruction({ op: "local.set", index: valTmp });
			emitBaseAndTraverse(false);
			this.pushInstruction({ op: "local.get", index: valTmp });
			this.pushInstruction({
				op: "struct.set",
				typeIndex: lastStep.structInfo.typeIndex,
				fieldIndex: lastStep.fieldIndex,
			});
			this.releaseTemp(valTmp, lastStep.field.wType);
			base.release();
			return;
		}

		if ((l.kind === "UnaryExpr" && l.op === "*") || l.kind === "StarExpr") {
			this._emitDerefAssign(l, r);
			return;
		}

		if (l.kind === "IndexExpr") {
			const baseNode = l.expr;
			const baseType = this._exprGoType(baseNode);
			if (isMapType(baseType, this.mod.checker)) {
				const { keyType, valType } = getMapKeyValTypes(
					baseType,
					this.mod.checker,
				);
				const mapInfo = this.mod.getMapType(keyType, valType);
				const decomp = this._decomposeLhsBase(baseNode);
				if (
					decomp.steps.length > 0 ||
					this._exprMayPanic(baseNode) ||
					this._exprMayPanic(l.index)
				) {
					this._emitDeferredMapIndexAssign(l, r, mapInfo, valType, decomp);
					return;
				}
				this.emitExpr(baseNode, mapInfo.wType);
				this.emitExpr(l.index, mapInfo.keyWType);
				this.emitExpr(r, mapInfo.valWType);
				this._emitCopyIfValue(r, valType, mapInfo.valWType);
				this.pushInstruction({
					op: "call",
					funcIndex: this.mod.resolveFuncIndex(mapInfo.setFuncName),
				});
				return;
			}

			const sharedInfo = this._sharedInfo(baseType);
			if (sharedInfo) {
				this.emitSharedIndexAssign(l, r, sharedInfo);
				return;
			}

			const isSlice = isSliceType(baseType, this.mod.checker);
			const ptrBase = this._ptrBaseType(baseType);
			const isPtrToArr =
				ptrBase != null && isArrayType(ptrBase, this.mod.checker);

			const elemGoType = this._getArrayElemType(
				isPtrToArr ? ptrBase : baseType,
			);
			const arrInfo = this.mod.getArrayType(elemGoType);
			const sliceInfo = isSlice ? this.mod.getSliceType(elemGoType) : null;

			const decomp = this._decomposeLhsBase(baseNode);
			if (
				isPtrToArr ||
				decomp.steps.length > 0 ||
				this._exprMayPanic(baseNode) ||
				this._exprMayPanic(l.index)
			) {
				this._emitDeferredIndexAssign(
					l,
					r,
					decomp,
					sliceInfo,
					arrInfo,
					baseType,
					elemGoType,
				);
				return;
			}

			// A whole struct or array stored into an element whose address is
			// taken writes into the existing element, so `p := &xs[0]` stays valid.
			if (this._needsStableStore(l, elemGoType)) {
				if (sliceInfo) {
					this._emitSliceElemStableStore(l, elemGoType, r, sliceInfo, arrInfo);
					return;
				}
				this._emitStableStore(elemGoType, r, () => {
					this._emitElemAddr(baseNode, l.index, sliceInfo, arrInfo);
					this.pushInstruction({
						op: "array.get",
						typeIndex: arrInfo.typeIndex,
					});
				});
				return;
			}

			this._emitElemAddr(baseNode, l.index, sliceInfo, arrInfo);

			this.emitExpr(r, arrInfo.elemWType);
			this._emitCopyIfValue(r, elemGoType, arrInfo.elemWType);

			this.pushInstruction({
				op: "array.set",
				typeIndex: arrInfo.typeIndex,
			});
			return;
		}
	}

	// A range variable that a closure captures and mutates lives in a box,
	// but the loop writes the plain value each iteration.  It gets a raw
	// local here, and `_emitRangeBoxes` (at the top of the body) wraps the
	// value in a fresh box per iteration, so each iteration's closures keep
	// their own variable (Go 1.22) and the loop never stores a raw value
	// into a box local.
	_allocRangeVar(name, wType, goType) {
		if (!this.mutatedCaptures.has(name))
			return this.allocLocal(name, wType, goType);
		const idx = this.allocLocal(name, wType, goType, true);
		if (!this._pendingRangeBoxes) this._pendingRangeBoxes = [];
		this._pendingRangeBoxes.push({ name, idx, wType, goType });
		return idx;
	}

	// Stores the value `emitValue` pushes into the variable `name` that a range
	// assignment (`for k, v = range m`) targets: a plain local, a boxed local
	// (its address is taken or a closure mutates it), or a global.  When the
	// target is an interface, `valueGoType` is the Go type of the ranged
	// element and the value is boxed into the interface representation;
	// `emitValue` is then called with the wasm type of `valueGoType`.
	_emitRangeAssignStore(
		target,
		info,
		emitValue,
		valueGoType = null,
		isAssign = false,
	) {
		const name = target.name;
		const local = this.resolveLocal(target);
		const destGoType = (local ?? this.mod.resolveGlobal(name))?.goType;
		if (
			isAssign &&
			this._isAggregateType(valueGoType) &&
			this._isAggregateType(destGoType)
		) {
			// `for _, s = range xs`: the element is already a copy; the store
			// writes it into `s`'s existing storage when its address is held.
			const tmpName = `__rangeval$${this.tempCounter++}`;
			const wType = this.toWasmType(valueGoType);
			const idx = this.allocLocal(tmpName, wType, valueGoType, true);
			emitValue(wType);
			this.pushInstruction({ op: "local.set", index: idx });
			this.emitStoreValue(
				{ ...target, _type: valueGoType },
				{ kind: "Ident", name: tmpName, _type: valueGoType, _fresh: true },
				local,
			);
			this.locals.delete(tmpName);
			return;
		}
		const boxIface =
			valueGoType && this._rangeStoreWType(target, info) === "anyref";
		const pushValue = () => {
			if (boxIface) this._emitRangeValueToAny(emitValue, valueGoType);
			else emitValue();
		};
		if (!local) {
			pushValue();
			this.pushInstruction({ op: "global.set", index: info.index });
			return;
		}
		if (local.isBoxed) {
			this.pushInstruction({ op: "local.get", index: local.index });
			pushValue();
			this.pushInstruction({
				op: "struct.set",
				typeIndex: local.boxInfo.typeIndex,
				fieldIndex: 0,
			});
			return;
		}
		pushValue();
		this.pushInstruction({ op: "local.set", index: info.index });
	}

	// Pushes a ranged element of Go type `goType` as an interface value.
	// `emitValue(wType)` pushes the element in the wasm type of `goType`; an
	// element that is already an interface needs no boxing.
	_emitRangeValueToAny(emitValue, goType) {
		const wType = this.toWasmType(goType);
		if (wType === "anyref") {
			emitValue(wType);
			return;
		}
		const name = `__rangeval$${this.tempCounter++}`;
		const idx = this.allocLocal(name, wType, goType, true);
		emitValue(wType);
		this.pushInstruction({ op: "local.set", index: idx });
		this.emitExpr(
			{ kind: "Ident", name, _type: goType, _parTmp: true },
			"anyref",
		);
		this.locals.delete(name);
	}

	// The wasm type of the value a range assignment stores into `info`: the
	// box's field type when the target local is boxed.
	_rangeStoreWType(target, info) {
		const local = this.resolveLocal(target);
		return local?.isBoxed ? local.boxInfo.wType : info.type;
	}

	// `for _, out[0] = range xs`: an index, selector or dereference target is
	// not a variable the loop can store into directly.  Each such target gets
	// a hidden local that the loop writes (so conversions and interface
	// boxing work as for a variable), and `_emitRangeBoxes` assigns it to the
	// real target at the top of the body.  Returns `lhs` with those targets
	// replaced by identifiers of the hidden locals.
	_bindRangeAssignTargets(lhs) {
		return lhs.map((node) => {
			if (!node || node.kind === "Ident" || !node._type) return node;
			const name = `__rangetarget$${this.tempCounter++}`;
			const wType = this.toWasmType(node._type);
			this.allocLocal(name, wType, node._type, true);
			if (!this._pendingRangeTargets) this._pendingRangeTargets = [];
			this._pendingRangeTargets.push({ node, name, goType: node._type });
			return { kind: "Ident", name, _type: node._type };
		});
	}

	_emitRangeBoxes() {
		const targets = this._pendingRangeTargets ?? [];
		this._pendingRangeTargets = [];
		for (const { node, name, goType } of targets) {
			this._emitAssignSingle(
				node,
				{ kind: "Ident", name, _type: goType, _parTmp: true },
				"=",
			);
			this.locals.delete(name);
		}
		const pending = this._pendingRangeBoxes ?? [];
		this._pendingRangeBoxes = [];
		for (const { name, idx, wType, goType } of pending) {
			const boxIdx = this.allocLocal(name, wType, goType);
			const info = this.locals.get(name);
			this.pushInstruction({ op: "local.get", index: idx });
			this.pushInstruction({
				op: "struct.new",
				typeIndex: info.boxInfo.typeIndex,
			});
			this.pushInstruction({ op: "local.set", index: boxIdx });
		}
	}

	// The struct that holds the last field of `path`: a promoted field
	// (`o.N` on an embedded `Inner`) lives on the embedded struct.
	_fieldHolderWType(path, baseWType) {
		if (path.length <= 1) return baseWType;
		const holder = path[path.length - 1].structInfo;
		return { kind: "ref", nullable: true, typeIndex: holder.typeIndex };
	}

	// Copy the array value `r` into the existing array that `emitDst` pushes,
	// so every pointer to that array sees the new elements.
	_emitArrayStoreInto(goType, r, emitDst, emitPreRhs = null) {
		const elemGoType = this._getArrayElemType(goType);
		const arrInfo = this.mod.getArrayType(elemGoType);
		const wType = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const dst = this.acquireTemp(wType);
		const src = this.acquireTemp(wType);
		if (emitPreRhs) {
			emitPreRhs();
		} else {
			emitDst();
			this.pushInstruction({ op: "local.set", index: dst });
		}
		this.emitExpr(r, wType);
		// An element that is an array may be a never-written (null) slot, and
		// the copy keeps the source from aliasing what the store writes.
		if (!this._isValueStruct(elemGoType))
			this._emitCopyIfValue(r, goType, wType);
		this.pushInstruction({ op: "local.set", index: src });
		if (emitPreRhs) {
			emitDst();
			this.pushInstruction({ op: "local.set", index: dst });
		}
		this._emitArrayElemsInto(goType, dst, src);
		this.releaseTemp(src, wType);
		this.releaseTemp(dst, wType);
	}

	_exprGoType(node) {
		return (
			node?._type ??
			(node?.kind === "Ident" ? this.resolveLocal(node)?.goType : null) ??
			this._resolveExprGoType(node)
		);
	}

	_constArrayIndex(indexNode, arrayGoType) {
		const arrType = resolvedType(
			this._derefBaseType(arrayGoType),
			this.mod.checker,
		);
		const arrayLen =
			arrType?.kind === "array" ? (arrType.len ?? arrType.size) : null;
		if (arrayLen === null || arrayLen === undefined) return null;
		if (indexNode?.kind !== "BasicLit" || indexNode.litKind !== "INT")
			return null;
		try {
			const v = Number(indexNode.value);
			if (Number.isInteger(v) && v >= 0 && v < arrayLen) return v;
		} catch {}
		return null;
	}

	_peelLhsDerefStep(cur) {
		const operand = cur.operand ?? cur.expr;
		const operandGoType = this._exprGoType(operand);
		const structInfo = this._derefStructInfo(operand);
		const baseGoType = this._derefBaseType(operandGoType);
		if (
			!structInfo &&
			!this._isValueArray(baseGoType) &&
			!isScalarType(baseGoType, this.mod.checker, this.mod)
		)
			return null;
		return {
			step: {
				kind: "deref",
				node: cur,
				operand,
				operandGoType,
				baseGoType,
				structInfo,
			},
			next: operand,
		};
	}

	_peelLhsIndexStep(cur) {
		const baseType = this._exprGoType(cur.expr);
		if (isMapType(baseType, this.mod.checker)) {
			const { keyType, valType } = getMapKeyValTypes(
				baseType,
				this.mod.checker,
			);
			const mapInfo = this.mod.getMapType(keyType, valType);
			return {
				step: { kind: "mapIndex", node: cur, baseType, mapInfo, valType },
				next: cur.expr,
			};
		}
		if (this._sharedInfo(baseType)) return null;
		const isSlice = isSliceType(baseType, this.mod.checker);
		const isArr = isArrayType(baseType, this.mod.checker);
		const ptrBase = this._ptrBaseType(baseType);
		const isPtrToArr =
			ptrBase != null && isArrayType(ptrBase, this.mod.checker);
		if (!isSlice && !isArr && !isPtrToArr) return null;
		const elemGoType = this._getArrayElemType(isPtrToArr ? ptrBase : baseType);
		const arrInfo = this.mod.getArrayType(elemGoType);
		const sliceInfo = isSlice ? this.mod.getSliceType(elemGoType) : null;
		return {
			step: {
				kind: "elemIndex",
				node: cur,
				baseType,
				isSlice,
				isPtrToArr,
				elemGoType,
				arrInfo,
				sliceInfo,
			},
			next: cur.expr,
		};
	}

	_peelLhsStep(cur) {
		if ((cur.kind === "UnaryExpr" && cur.op === "*") || cur.kind === "StarExpr")
			return this._peelLhsDerefStep(cur);
		if (cur.kind === "SelectorExpr") {
			const isNs =
				cur.expr?._isNamespace || cur.expr?._type?.kind === "namespace";
			const structInfo = !isNs ? this._resolveStructInfo(cur.expr) : null;
			const path = structInfo
				? this._resolveFieldPath(structInfo, cur.field)
				: null;
			if (!structInfo || !path) return null;
			return {
				step: {
					kind: "selector",
					node: cur,
					exprGoType: this._exprGoType(cur.expr),
					structInfo,
					path,
				},
				next: cur.expr,
			};
		}
		if (cur.kind === "IndexExpr") return this._peelLhsIndexStep(cur);
		return null;
	}

	// Peels an addressable LHS base expression into its root expression plus
	// inner-to-outer chain steps (deref, selector, map/slice/array index) so
	// operand evaluation can run before RHS while nil/bounds checks and loads
	// wait until after RHS.
	_decomposeLhsBase(expr) {
		const revSteps = [];
		let cur = expr;
		while (cur) {
			while (cur?.kind === "ParenExpr") cur = cur.expr;
			const peeled = cur ? this._peelLhsStep(cur) : null;
			if (!peeled) break;
			revSteps.push(peeled.step);
			cur = peeled.next;
		}
		revSteps.reverse();
		return { root: cur, steps: revSteps };
	}

	_stepInputWType(step) {
		if (step.kind === "deref") {
			if (step.structInfo) return this.toWasmType(step.operandGoType);
			if (this._isValueArray(step.baseGoType)) {
				const arrInfo = this.mod.getArrayType(
					this._getArrayElemType(step.baseGoType),
				);
				return { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
			}
			const ptr = this.mod.getPtrType(step.baseGoType);
			return {
				kind: "ref",
				nullable: true,
				typeIndex: ptr.typeIndex,
				typeName: ptr.name,
			};
		}
		if (step.kind === "selector") return this.toWasmType(step.exprGoType);
		if (step.kind === "mapIndex") return step.mapInfo.wType;
		if (step.sliceInfo)
			return {
				kind: "ref",
				nullable: true,
				typeIndex: step.sliceInfo.typeIndex,
			};
		return { kind: "ref", nullable: true, typeIndex: step.arrInfo.typeIndex };
	}

	_coerceLhsRef(fromWType, toWType) {
		if (
			fromWType === "anyref" &&
			toWType &&
			typeof toWType === "object" &&
			toWType.kind === "ref" &&
			typeof toWType.typeIndex === "number"
		) {
			this.pushInstruction({
				op: "ref.cast_null",
				typeIndex: toWType.typeIndex,
			});
		}
	}

	_emitLhsElemIndexStep(step, inWType) {
		if (step.sliceInfo) {
			if (step.idxBase) {
				step.idxBase.emitAddr();
				this.pushInstruction({ op: "local.set", index: step.idxTmp });
			}
			this._emitDeferredSliceAddr(
				step.sliceInfo,
				inWType,
				step.idxTmp,
				step.node.index,
			);
			this.pushInstruction({
				op: "array.get",
				typeIndex: step.arrInfo.typeIndex,
			});
			return step.arrInfo.elemWType;
		}
		if (step.constIdx !== null) {
			this._emitNilCheck(step.baseType);
			this.pushInstruction({ op: "i32.const", value: step.constIdx });
			this.pushInstruction({
				op: "array.get",
				typeIndex: step.arrInfo.typeIndex,
			});
			return step.arrInfo.elemWType;
		}
		this._emitDeferredArrayAddr(
			step.baseType,
			inWType,
			null,
			step.idxTmp,
			step.node.index,
			step.idxBase,
		);
		this.pushInstruction({
			op: "array.get",
			typeIndex: step.arrInfo.typeIndex,
		});
		return step.arrInfo.elemWType;
	}

	_emitLhsStep(step, curWType) {
		const inWType = this._stepInputWType(step);
		this._coerceLhsRef(curWType, inWType);
		if (step.kind === "deref") {
			this._emitNilCheck(step.operandGoType);
			if (step.structInfo || this._isValueArray(step.baseGoType))
				return inWType;
			const box = this.mod.getBoxType(step.baseGoType);
			this.pushInstruction({
				op: "ref.cast",
				typeIndex: box.typeIndex,
				typeName: box.name,
			});
			this.pushInstruction({
				op: "struct.get",
				typeIndex: box.typeIndex,
				typeName: box.name,
				fieldIndex: 0,
			});
			return box.wType;
		}
		if (step.kind === "selector") {
			this._emitNilCheck(step.exprGoType);
			for (let i = 0; i < step.path.length; i++) {
				const s = step.path[i];
				this.pushInstruction({
					op: "struct.get",
					typeIndex: s.structInfo.typeIndex,
					fieldIndex: s.fieldIndex,
				});
				if (i < step.path.length - 1) this._emitNilCheck(s.field.goType);
			}
			return step.path[step.path.length - 1].field.wType;
		}
		if (step.kind === "mapIndex") {
			if (step.idxBase) {
				step.idxBase.emitAddr();
				this.pushInstruction({ op: "local.set", index: step.idxTmp });
			}
			this.pushInstruction({ op: "local.get", index: step.idxTmp });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(step.mapInfo.getFuncName),
			});
			return step.mapInfo.valWType;
		}
		return this._emitLhsElemIndexStep(step, inWType);
	}

	_emitDeferredSliceAddr(sliceInfo, sliceWType, idxTmp, indexNode) {
		const sliceTmp = this.acquireTemp(sliceWType);
		this.pushInstruction({ op: "local.set", index: sliceTmp });
		this.pushInstruction({ op: "local.get", index: sliceTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: sliceInfo.typeIndex,
			fieldIndex: 0,
		});
		this.pushInstruction({ op: "local.get", index: sliceTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: sliceInfo.typeIndex,
			fieldIndex: 1,
		});
		this._emitCheckedIndexTemp(idxTmp, indexNode, () => {
			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 2,
			});
		});
		this.pushInstruction("i32.add");
		this.releaseTemp(sliceTmp, sliceWType);
	}

	_emitDeferredArrayAddr(
		rawBaseType,
		arrWType,
		constIdx,
		idxTmp,
		indexNode,
		idxBase = null,
	) {
		const arrTmp = this.acquireTemp(arrWType);
		this.pushInstruction({ op: "local.set", index: arrTmp });
		this._emitNilGuard(arrTmp, rawBaseType);
		if (idxBase) {
			idxBase.emitAddr();
			this.pushInstruction({ op: "local.set", index: idxTmp });
		}
		this.pushInstruction({ op: "local.get", index: arrTmp });
		if (constIdx !== null) {
			this.pushInstruction({ op: "i32.const", value: constIdx });
		} else {
			this._emitCheckedIndexTemp(idxTmp, indexNode, () => {
				this.pushInstruction({ op: "local.get", index: arrTmp });
				this.pushInstruction("array.len");
			});
		}
		this.releaseTemp(arrTmp, arrWType);
	}

	_emitStepIdxSpeculative(step) {
		if (!step.idxBase) return;
		this.pushInstruction({
			op: "local.get",
			index: step.idxBase.okTmp,
		});
		this.pushInstruction("i32.eqz");
		this.pushInstruction({ op: "br_if", depth: 0 });
		this.pushInstruction({
			op: "local.get",
			index: step.idxBase.resolvedTmp,
		});
		this.pushInstruction({ op: "local.set", index: step.idxTmp });
	}

	_emitSpeculativeBoundsBail(idxTmp, indexNode, emitLen) {
		const isI32 = this._isI32IndexExpr(indexNode);
		this.pushInstruction({ op: "local.get", index: idxTmp });
		emitLen();
		if (isI32) {
			this.pushInstruction("i32.ge_u");
		} else {
			this.pushInstruction("i64.extend_i32_u");
			this.pushInstruction("i64.ge_u");
		}
		this.pushInstruction({ op: "br_if", depth: 0 });
	}

	_emitLhsElemIndexSpeculative(step, inWType) {
		if (step.sliceInfo) {
			const sliceTmp = this.acquireTemp(inWType);
			this.pushInstruction({ op: "local.set", index: sliceTmp });
			this._emitStepIdxSpeculative(step);
			this._emitSpeculativeBoundsBail(step.idxTmp, step.node.index, () => {
				this.pushInstruction({ op: "local.get", index: sliceTmp });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: step.sliceInfo.typeIndex,
					fieldIndex: 2,
				});
			});
			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: step.sliceInfo.typeIndex,
				fieldIndex: 0,
			});
			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: step.sliceInfo.typeIndex,
				fieldIndex: 1,
			});
			this.pushInstruction({ op: "local.get", index: step.idxTmp });
			if (!this._isI32IndexExpr(step.node.index))
				this.pushInstruction("i32.wrap_i64");
			this.pushInstruction("i32.add");
			this.pushInstruction({
				op: "array.get",
				typeIndex: step.arrInfo.typeIndex,
			});
			this.releaseTemp(sliceTmp, inWType);
			return step.arrInfo.elemWType;
		}
		if (step.constIdx !== null) {
			if (this._isPointerGoType(step.baseType))
				this.pushInstruction({ op: "br_on_null", depth: 0 });
			this.pushInstruction({ op: "i32.const", value: step.constIdx });
			this.pushInstruction({
				op: "array.get",
				typeIndex: step.arrInfo.typeIndex,
			});
			return step.arrInfo.elemWType;
		}
		const arrTmp = this.acquireTemp(inWType);
		this.pushInstruction({ op: "local.set", index: arrTmp });
		if (this._isPointerGoType(step.baseType)) {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction("ref.is_null");
			this.pushInstruction({ op: "br_if", depth: 0 });
		}
		this._emitStepIdxSpeculative(step);
		this._emitSpeculativeBoundsBail(step.idxTmp, step.node.index, () => {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction("array.len");
		});
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "local.get", index: step.idxTmp });
		if (!this._isI32IndexExpr(step.node.index))
			this.pushInstruction("i32.wrap_i64");
		this.pushInstruction({
			op: "array.get",
			typeIndex: step.arrInfo.typeIndex,
		});
		this.releaseTemp(arrTmp, inWType);
		return step.arrInfo.elemWType;
	}

	_emitLhsStepSpeculative(step, curWType) {
		const inWType = this._stepInputWType(step);
		this._coerceLhsRef(curWType, inWType);
		if (step.kind === "deref") {
			if (this._isPointerGoType(step.operandGoType))
				this.pushInstruction({ op: "br_on_null", depth: 0 });
			if (step.structInfo || this._isValueArray(step.baseGoType))
				return inWType;
			const box = this.mod.getBoxType(step.baseGoType);
			this.pushInstruction({
				op: "ref.cast",
				typeIndex: box.typeIndex,
				typeName: box.name,
			});
			this.pushInstruction({
				op: "struct.get",
				typeIndex: box.typeIndex,
				typeName: box.name,
				fieldIndex: 0,
			});
			return box.wType;
		}
		if (step.kind === "selector") {
			if (this._isPointerGoType(step.exprGoType))
				this.pushInstruction({ op: "br_on_null", depth: 0 });
			for (let i = 0; i < step.path.length; i++) {
				const s = step.path[i];
				this.pushInstruction({
					op: "struct.get",
					typeIndex: s.structInfo.typeIndex,
					fieldIndex: s.fieldIndex,
				});
				if (i < step.path.length - 1 && this._isPointerGoType(s.field.goType))
					this.pushInstruction({ op: "br_on_null", depth: 0 });
			}
			return step.path[step.path.length - 1].field.wType;
		}
		if (step.kind === "mapIndex") {
			this._emitStepIdxSpeculative(step);
			this.pushInstruction({ op: "local.get", index: step.idxTmp });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(step.mapInfo.getFuncName),
			});
			return step.mapInfo.valWType;
		}
		return this._emitLhsElemIndexSpeculative(step, inWType);
	}

	_stepOutputWType(step) {
		if (step.kind === "deref") {
			if (step.structInfo || this._isValueArray(step.baseGoType))
				return this._stepInputWType(step);
			return this.mod.getBoxType(step.baseGoType).wType;
		}
		if (step.kind === "selector")
			return step.path[step.path.length - 1].field.wType;
		if (step.kind === "mapIndex") return step.mapInfo.valWType;
		return step.arrInfo.elemWType;
	}

	// Per Go spec (Order of evaluation), non-constant calls, receives, and
	// binary logical operations (&& / ||) must run in lexical left-to-right
	// order before later ordered operations (including RHS calls).
	_isOrderedExprBoundary(node) {
		if (!node || node._const) return false;
		if (node.kind === "CallExpr" && !node._isTypeConversion) return true;
		if (node.kind === "UnaryExpr" && node.op === "<-") return true;
		return node.kind === "BinaryExpr" && (node.op === "&&" || node.op === "||");
	}

	_isSliceToArrayConversion(fromType, targetType) {
		if (!isSliceType(fromType, this.mod.checker)) return false;
		const ptrBase = this._ptrBaseType(targetType);
		return isArrayType(ptrBase ?? targetType, this.mod.checker);
	}

	_selectorMayPanic(node) {
		if (node.expr?._isNamespace || node.expr?._type?.kind === "namespace")
			return false;
		if (this._isPointerGoType(this._exprGoType(node.expr))) return true;
		const structInfo = this._resolveStructInfo(node.expr);
		const path = structInfo
			? this._resolveFieldPath(structInfo, node.field)
			: null;
		if (path?.slice(0, -1).some((s) => this._isPointerGoType(s.field.goType)))
			return true;
		return this._exprMayPanic(node.expr);
	}

	_conversionMayPanic(node) {
		const isCall = node.kind === "CallExpr";
		const arg = isCall ? node.args?.[0] : node.expr;
		const target = isCall
			? (node._conversionTargetType ?? node._type)
			: node.targetType;
		return (
			this._isSliceToArrayConversion(this._exprGoType(arg), target) ||
			this._exprMayPanic(arg)
		);
	}

	_binaryMayPanic(node) {
		if (
			(node.op === "/" || node.op === "%") &&
			!isFloat(this._exprGoType(node))
		)
			return true;
		return this._exprMayPanic(node.left) || this._exprMayPanic(node.right);
	}

	_compositeLitMayPanic(node) {
		return (node.elems ?? []).some((e) =>
			e?.kind === "KeyValueExpr"
				? this._exprMayPanic(e.key) || this._exprMayPanic(e.value)
				: this._exprMayPanic(e),
		);
	}

	_exprMayPanic(node) {
		if (!node || node._const || this._isOrderedExprBoundary(node)) return false;
		if (ALWAYS_PANIC_EXPR_KINDS.has(node.kind)) return true;
		if (node.kind === "UnaryExpr")
			return node.op === "*" || this._exprMayPanic(node.operand);
		if (node.kind === "SelectorExpr") return this._selectorMayPanic(node);
		if (node.kind === "BinaryExpr") return this._binaryMayPanic(node);
		if (node.kind === "ParenExpr") return this._exprMayPanic(node.expr);
		if (node.kind === "TypeConversion" || node.kind === "CallExpr")
			return this._conversionMayPanic(node);
		if (node.kind === "CompositeLit") return this._compositeLitMayPanic(node);
		return false;
	}

	_hoistOrderedSlot(parent, key, undo, names) {
		const sub = parent[key];
		if (!sub || sub._const) return;
		if (this._isOrderedExprBoundary(sub)) {
			const rawGoType = this._exprGoType(sub);
			const goType =
				rawGoType?.kind === "untyped"
					? { kind: "basic", name: rawGoType.base }
					: rawGoType;
			const wType = this.toWasmType(goType);
			const name = `__lhs_call_${this.tempCounter++}`;
			const idx = this.allocLocal(name, wType, goType, true);
			this.emitExpr(sub, wType);
			this.pushInstruction({ op: "local.set", index: idx });
			undo.push([parent, key, sub]);
			names.push(name);
			parent[key] = { kind: "Ident", name, _type: goType, _parTmp: true };
			return;
		}
		this._hoistOrderedChildren(sub, undo, names);
	}

	_hoistOrderedChildren(node, undo, names) {
		const keys = ORDERED_CHILD_KEYS[node.kind];
		if (keys) {
			for (const k of keys) {
				if (node[k]) this._hoistOrderedSlot(node, k, undo, names);
			}
			return;
		}
		if (
			node.kind === "SelectorExpr" &&
			!node.expr?._isNamespace &&
			node.expr?._type?.kind !== "namespace"
		) {
			this._hoistOrderedSlot(node, "expr", undo, names);
		} else if (
			node.kind === "CallExpr" &&
			node._isTypeConversion &&
			node.args?.length === 1
		) {
			this._hoistOrderedSlot(node.args, 0, undo, names);
		} else if (node.kind === "CompositeLit") {
			this._hoistOrderedCompositeElems(node.elems, undo, names);
		}
	}

	_hoistOrderedCompositeElems(elems, undo, names) {
		for (let i = 0; i < (elems?.length ?? 0); i++) {
			const e = elems[i];
			if (e?.kind === "KeyValueExpr") {
				this._hoistOrderedSlot(e, "key", undo, names);
				this._hoistOrderedSlot(e, "value", undo, names);
			} else {
				this._hoistOrderedSlot(elems, i, undo, names);
			}
		}
	}

	_prepareDeferredExpr(expr, targetWType = null, raw = false) {
		const undo = [];
		const names = [];
		return {
			steps: [],
			okTmp: null,
			resolvedTmp: null,
			emitPreRhs: () => {
				this._hoistOrderedChildren(expr, undo, names);
			},
			emitAddr: () => {
				if (raw) this._emitRawExpr(expr, targetWType);
				else this.emitExpr(expr, targetWType);
			},
			release: () => {
				for (let i = undo.length - 1; i >= 0; i--) {
					const [parent, key, orig] = undo[i];
					parent[key] = orig;
				}
				for (const n of names) this.locals.delete(n);
			},
		};
	}

	_prepareLhsBase(expr, targetWType = null) {
		return this._prepareLhsBaseFrom(this._decomposeLhsBase(expr), targetWType);
	}

	_prepareLhsIndexBase(indexNode, idxWType) {
		const idxDecomp = this._decomposeLhsBase(indexNode);
		const idxGoType = this._exprGoType(indexNode);
		if (
			idxDecomp.steps.length > 0 &&
			sameWasmType(idxWType, this.toWasmType(idxGoType))
		) {
			return this._prepareLhsBaseFrom(idxDecomp, idxWType);
		}
		if (this._exprMayPanic(indexNode)) {
			return this._prepareDeferredExpr(indexNode, idxWType);
		}
		return null;
	}

	_prepareLhsStepIndices(steps, acquired) {
		for (const step of steps) {
			if (step.kind === "mapIndex") {
				step.idxWType = step.mapInfo.keyWType;
				step.idxTmp = this.acquireTemp(step.idxWType);
				acquired.push([step.idxTmp, step.idxWType]);
			} else if (step.kind === "elemIndex") {
				step.constIdx = step.sliceInfo
					? null
					: this._constArrayIndex(step.node.index, step.baseType);
				if (step.constIdx === null) {
					step.idxWType = this._isI32IndexExpr(step.node.index) ? "i32" : "i64";
					step.idxTmp = this.acquireTemp(step.idxWType);
					acquired.push([step.idxTmp, step.idxWType]);
				}
			}
			if (step.idxTmp !== undefined) {
				step.idxBase = this._prepareLhsIndexBase(
					step.node.index,
					step.idxWType,
				);
			}
		}
	}

	_emitLhsStepIndexPreRhs(steps) {
		for (const step of steps) {
			if (step.idxBase) {
				step.idxBase.emitPreRhs();
			} else if (step.idxTmp !== undefined) {
				this.emitExpr(step.node.index, step.idxWType);
				this.pushInstruction({ op: "local.set", index: step.idxTmp });
			}
		}
	}

	_emitLhsBaseSpeculative(okTmp, resolvedTmp, replaySteps) {
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: okTmp });
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("block");
		replaySteps(true);
		this.pushInstruction({ op: "local.set", index: resolvedTmp });
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction({ op: "local.set", index: okTmp });
		this.pushInstruction("end");
	}

	_emitLhsBaseResolved(okTmp, resolvedTmp, replaySteps) {
		this.pushInstruction({ op: "local.get", index: okTmp });
		this.pushInstruction("i32.eqz");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushControl("if");
		replaySteps(false);
		this.pushInstruction({ op: "local.set", index: resolvedTmp });
		this.pushInstruction("end");
		this.pushInstruction({ op: "local.get", index: resolvedTmp });
	}

	_prepareLhsBaseFrom({ root, steps }, targetWType = null) {
		const rootGoType = this._exprGoType(root);
		const hasSteps = steps.length > 0;
		const rootWType = hasSteps
			? this._stepInputWType(steps[0])
			: (targetWType ?? this.toWasmType(rootGoType));
		const rootDefer = this._exprMayPanic(root)
			? this._prepareDeferredExpr(root, rootWType, true)
			: null;
		const rootTmp = rootDefer ? null : this.acquireTemp(rootWType);
		const acquired = rootDefer ? [] : [[rootTmp, rootWType]];
		this._prepareLhsStepIndices(steps, acquired);
		const speculative =
			hasSteps &&
			!rootDefer &&
			!steps.some((s) => s.idxBase && s.idxBase.okTmp === null);
		const resWType = hasSteps
			? (targetWType ?? this._stepOutputWType(steps[steps.length - 1]))
			: rootWType;
		const resolvedTmp = speculative ? this.acquireTemp(resWType) : rootTmp;
		const okTmp = speculative ? this.acquireTemp("i32") : null;
		if (speculative) {
			acquired.push([resolvedTmp, resWType], [okTmp, "i32"]);
		}
		const emitRoot = () => {
			if (rootDefer) rootDefer.emitAddr();
			else this.pushInstruction({ op: "local.get", index: rootTmp });
		};
		const replaySteps = (isSpec) => {
			emitRoot();
			let curWType = rootWType;
			for (const step of steps) {
				curWType = isSpec
					? this._emitLhsStepSpeculative(step, curWType)
					: this._emitLhsStep(step, curWType);
			}
			this._coerceLhsRef(curWType, resWType);
		};
		return {
			steps,
			okTmp,
			resolvedTmp,
			emitPreRhs: () => {
				if (rootDefer) rootDefer.emitPreRhs();
				else {
					this._emitRawExpr(root, rootWType);
					this.pushInstruction({ op: "local.set", index: rootTmp });
				}
				this._emitLhsStepIndexPreRhs(steps);
				if (speculative)
					this._emitLhsBaseSpeculative(okTmp, resolvedTmp, replaySteps);
			},
			emitAddr: () => {
				if (!hasSteps) {
					emitRoot();
					if (targetWType) this._coerceLhsRef(rootWType, targetWType);
					return;
				}
				if (speculative)
					this._emitLhsBaseResolved(okTmp, resolvedTmp, replaySteps);
				else replaySteps(false);
			},
			release: () => {
				for (let i = steps.length - 1; i >= 0; i--) steps[i].idxBase?.release();
				rootDefer?.release();
				for (let i = acquired.length - 1; i >= 0; i--) {
					this.releaseTemp(acquired[i][0], acquired[i][1]);
				}
			},
		};
	}

	_emitDeferredSliceElemDst(emitArrAndIdx, elemGoType, arrInfo) {
		const arrT = {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		};
		const arr = this.acquireTemp(arrT);
		const idx = this.acquireTemp("i32");
		emitArrAndIdx();
		this.pushInstruction({ op: "local.set", index: idx });
		this.pushInstruction({ op: "local.set", index: arr });
		const getElem = () => {
			this.pushInstruction({ op: "local.get", index: arr });
			this.pushInstruction({ op: "local.get", index: idx });
			this.pushInstruction({
				op: "array.get",
				typeIndex: arrInfo.typeIndex,
			});
		};
		getElem();
		this.pushInstruction("ref.is_null");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: arr });
		this.pushInstruction({ op: "local.get", index: idx });
		this.emitZeroValue(elemGoType, arrInfo.elemWType);
		this.pushInstruction({
			op: "array.set",
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction("end");
		getElem();
		this.releaseTemp(idx, "i32");
		this.releaseTemp(arr, arrT);
	}

	_emitDeferredMapIndexAssign(l, r, mapInfo, valType, decomp) {
		const base = this._prepareLhsBaseFrom(decomp, mapInfo.wType);
		const keyBase = this._prepareLhsIndexBase(l.index, mapInfo.keyWType);
		const keyTmp = this.acquireTemp(mapInfo.keyWType);
		const valTmp = this.acquireTemp(mapInfo.valWType);
		base.emitPreRhs();
		if (keyBase) {
			keyBase.emitPreRhs();
		} else {
			this.emitExpr(l.index, mapInfo.keyWType);
			this.pushInstruction({ op: "local.set", index: keyTmp });
		}
		this.emitExpr(r, mapInfo.valWType);
		this._emitCopyIfValue(r, valType, mapInfo.valWType);
		this.pushInstruction({ op: "local.set", index: valTmp });
		base.emitAddr();
		if (keyBase) {
			keyBase.emitAddr();
			this.pushInstruction({ op: "local.set", index: keyTmp });
		}
		this.pushInstruction({ op: "local.get", index: keyTmp });
		this.pushInstruction({ op: "local.get", index: valTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.resolveFuncIndex(mapInfo.setFuncName),
		});
		this.releaseTemp(valTmp, mapInfo.valWType);
		this.releaseTemp(keyTmp, mapInfo.keyWType);
		keyBase?.release();
		base.release();
	}

	_emitDeferredIndexAssign(
		l,
		r,
		decomp,
		sliceInfo,
		arrInfo,
		rawBaseType,
		elemGoType,
	) {
		const targetWType = sliceInfo
			? { kind: "ref", nullable: true, typeIndex: sliceInfo.typeIndex }
			: { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const base = this._prepareLhsBaseFrom(decomp, targetWType);
		const constIdx = sliceInfo
			? null
			: this._constArrayIndex(l.index, rawBaseType);
		const idxWType =
			constIdx !== null ? null : this._isI32IndexExpr(l.index) ? "i32" : "i64";
		const idxTmp = constIdx !== null ? null : this.acquireTemp(idxWType);
		const idxBase =
			idxTmp !== null ? this._prepareLhsIndexBase(l.index, idxWType) : null;

		const emitPreRhs = () => {
			base.emitPreRhs();
			if (idxBase) {
				idxBase.emitPreRhs();
			} else if (idxTmp !== null) {
				this.emitExpr(l.index, idxWType);
				this.pushInstruction({ op: "local.set", index: idxTmp });
			}
		};
		const emitArrAndIdx = () => {
			base.emitAddr();
			if (sliceInfo) {
				if (idxBase) {
					idxBase.emitAddr();
					this.pushInstruction({ op: "local.set", index: idxTmp });
				}
				this._emitDeferredSliceAddr(sliceInfo, targetWType, idxTmp, l.index);
			} else {
				this._emitDeferredArrayAddr(
					rawBaseType,
					targetWType,
					constIdx,
					idxTmp,
					l.index,
					idxBase,
				);
			}
		};

		if (this._needsStableStore(l, elemGoType)) {
			const emitDst = sliceInfo
				? () =>
						this._emitDeferredSliceElemDst(emitArrAndIdx, elemGoType, arrInfo)
				: () => {
						emitArrAndIdx();
						this.pushInstruction({
							op: "array.get",
							typeIndex: arrInfo.typeIndex,
						});
					};
			this._emitStableStore(elemGoType, r, emitDst, emitPreRhs);
		} else {
			emitPreRhs();
			const valTmp = this.acquireTemp(arrInfo.elemWType);
			this.emitExpr(r, arrInfo.elemWType);
			this._emitCopyIfValue(r, elemGoType, arrInfo.elemWType);
			this.pushInstruction({ op: "local.set", index: valTmp });
			emitArrAndIdx();
			this.pushInstruction({ op: "local.get", index: valTmp });
			this.pushInstruction({
				op: "array.set",
				typeIndex: arrInfo.typeIndex,
			});
			this.releaseTemp(valTmp, arrInfo.elemWType);
		}

		if (idxTmp !== null) this.releaseTemp(idxTmp, idxWType);
		idxBase?.release();
		base.release();
	}

	_isAggregateType(goType) {
		return this._isValueStruct(goType) || this._isValueArray(goType);
	}

	_isValueStruct(goType) {
		return (
			!!goType &&
			goType.kind !== "pointer" &&
			!isComplex(resolvedType(goType, this.mod.checker)) &&
			isStructType(goType, this.mod.checker, this.mod) &&
			!isPointerToStruct(goType, this.mod.checker, this.mod)
		);
	}

	// Copies the elements of the array in the temp `src` into the array in the
	// temp `dst`.  An array of structs or arrays holds element references, so
	// `array.copy` would swap them and leave `&a[i]` and `a[i][:]` pointing at
	// the old element: each element is copied into the existing one instead.
	_emitArrayElemsInto(goType, dst, src) {
		const elemGoType = this._getArrayElemType(goType);
		const arrInfo = this.mod.getArrayType(elemGoType);
		const elemStruct = this._isValueStruct(elemGoType);
		if (!elemStruct && !this._isValueArray(elemGoType)) {
			this.pushInstruction({ op: "local.get", index: dst });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.get", index: src });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.get", index: dst });
			this.pushInstruction("array.len");
			this.pushInstruction({
				op: "array.copy",
				typeIndexDst: arrInfo.typeIndex,
				typeIndexSrc: arrInfo.typeIndex,
			});
			return;
		}
		const elemInfo = elemStruct
			? this._resolveStructInfo({ _type: elemGoType })
			: null;
		const eType = arrInfo.elemWType;
		const i = this.acquireTemp("i32");
		const d = this.acquireTemp(eType);
		const s = this.acquireTemp(eType);
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: i });
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: i });
		this.pushInstruction({ op: "local.get", index: dst });
		this.pushInstruction("array.len");
		this.pushInstruction("i32.ge_s");
		this.pushInstruction({ op: "br_if", depth: 1 });
		for (const [tmp, arr] of [
			[d, dst],
			[s, src],
		]) {
			this.pushInstruction({ op: "local.get", index: arr });
			this.pushInstruction({ op: "local.get", index: i });
			this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
			this.pushInstruction({ op: "local.set", index: tmp });
		}
		if (elemInfo) this._emitStructFieldsInto(elemInfo, d, s);
		else this._emitArrayElemsInto(elemGoType, d, s);
		this.pushInstruction({ op: "local.get", index: i });
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction("i32.add");
		this.pushInstruction({ op: "local.set", index: i });
		this.pushInstruction({ op: "br", depth: 0 });
		this.pushInstruction("end");
		this.pushInstruction("end");
		this.releaseTemp(s, eType);
		this.releaseTemp(d, eType);
		this.releaseTemp(i, "i32");
	}

	// Whole-value assignment to a variable (or a field of one) whose address
	// is taken writes into the existing storage, so earlier pointers to it or
	// to its parts see the new value (Task 0.33).  Other variables keep the
	// plain local.set / struct.set path.
	_needsStableStore(l, goType) {
		if (!goType || goType.kind === "pointer") return false;
		const isArr = this._isValueArray(goType);
		if (!isArr && !this._isValueStruct(goType)) return false;
		// Any callee may hold `&xs[i]` of a slice element, so when the program
		// takes one, a whole-value store into an element writes in place.
		if (this.mod.lowerResult?.elemAddrTaken && this._isSliceElemTarget(l))
			return true;
		// An array or struct behind a pointer or slice: any holder of a slice
		// or pointer to it sees the store.
		if (this._reachedThroughRef(l)) return true;
		const root = rootIdentName(l);
		if (!root) return false;
		// Any code may hold the address of a package-level variable.
		if (!this.resolveLocal(root)) return !!this.mod.resolveGlobal(root);
		const decl = this.rootFuncDecl._sourceDecl ?? this.rootFuncDecl;
		const ctx = this.mod.lowerResult?.ownership?.get(decl);
		return Boolean(ctx?.fnMutates(root, true));
	}

	// Whether the lvalue path goes through a pointer or slice, so its storage
	// is shared with other holders instead of owned by a local variable.
	_reachedThroughRef(l) {
		const ptr = (e) =>
			(e._type ?? this._resolveExprGoType(e))?.kind === "pointer";
		const slice = (e) =>
			isSliceType(e._type ?? this._resolveExprGoType(e), this.mod.checker);
		for (let e = l; e; ) {
			if (e.kind === "ParenExpr") e = e.expr;
			else if (e.kind === "SelectorExpr") {
				if (ptr(e.expr) || this._promotedThroughPointer(e)) return true;
				e = e.expr;
			} else if (e.kind === "IndexExpr") {
				if (e._mapValueType) return false;
				if (ptr(e.expr)) return true;
				// A slice element is shared only where some code slices or
				// points into an element.
				if (slice(e.expr) && this.mod.lowerResult?.elemAddrTaken) return true;
				e = e.expr;
			} else if (
				(e.kind === "UnaryExpr" && e.op === "*") ||
				e.kind === "StarExpr"
			)
				return true;
			else return false;
		}
		return false;
	}

	// Whether the field selector `e` reaches a promoted field through an
	// embedded pointer (`w.F` with `F` promoted from an embedded `*Base`).
	_promotedThroughPointer(e) {
		const path = this._resolveFieldPath(
			this._resolveStructInfo(e.expr),
			e.field,
		);
		// An embedded field is `T` or `*T`, never a defined pointer type.
		const ptr = (t) => t?.kind === "pointer" || t?.kind === "PointerType";
		return !!path?.slice(0, -1).some((step) => ptr(step.field.goType));
	}

	// `xs[i] = v` into a slice element in place.  Capacity beyond the length
	// may hold null elements (a reslice exposes them), so a null element is
	// first replaced by a zero value that the store then fills.
	_emitSliceElemStableStore(l, elemGoType, r, sliceInfo, arrInfo) {
		const arrT = {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		};
		const arr = this.acquireTemp(arrT);
		const idx = this.acquireTemp("i32");
		this._emitElemAddr(l.expr, l.index, sliceInfo, arrInfo);
		this.pushInstruction({ op: "local.set", index: idx });
		this.pushInstruction({ op: "local.set", index: arr });
		const getElem = () => {
			this.pushInstruction({ op: "local.get", index: arr });
			this.pushInstruction({ op: "local.get", index: idx });
			this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
		};
		getElem();
		this.pushInstruction("ref.is_null");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: arr });
		this.pushInstruction({ op: "local.get", index: idx });
		this.emitZeroValue(elemGoType, arrInfo.elemWType);
		this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
		this.pushInstruction("end");
		this._emitStableStore(elemGoType, r, getElem);
		this.releaseTemp(idx, "i32");
		this.releaseTemp(arr, arrT);
	}

	// True when `l` is `xs[i]` on a slice (not an array or map).
	_isSliceElemTarget(l) {
		if (l.kind !== "IndexExpr") return false;
		const t = l.expr._type ?? this._resolveExprGoType(l.expr);
		return isSliceType(t, this.mod.checker) && !this._sharedInfo(t);
	}

	_emitStableStore(goType, r, emitDst, emitPreRhs = null) {
		if (this._isValueArray(goType)) {
			this._emitArrayStoreInto(goType, r, emitDst, emitPreRhs);
			return;
		}
		const info = this._resolveStructInfo({ _type: goType });
		const wType = this.toWasmType(goType);
		const dst = this.acquireTemp(wType);
		const src = this.acquireTemp(wType);
		if (emitPreRhs) {
			emitPreRhs();
		} else {
			emitDst();
			this.pushInstruction({ op: "local.set", index: dst });
		}
		this.emitExpr(r, wType);
		this.pushInstruction({ op: "local.set", index: src });
		if (emitPreRhs) {
			emitDst();
			this.pushInstruction({ op: "local.set", index: dst });
		}
		this._emitStructFieldsInto(info, dst, src);
		this.releaseTemp(src, wType);
		this.releaseTemp(dst, wType);
	}

	// Copies every field of the struct in `src` into the struct in `dst`;
	// array and value-struct fields are copied into the existing storage.
	_emitStructFieldsInto(info, dst, src) {
		const get = (tmp, i) => {
			this.pushInstruction({ op: "local.get", index: tmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				fieldIndex: i,
			});
		};
		for (let i = 0; i < info.fields.length; i++) {
			const f = info.fields[i];
			const gt = f.goType;
			if (gt && gt.kind !== "pointer" && this._isValueArray(gt)) {
				const arrT = f.wType;
				const d = this.acquireTemp(arrT);
				const s = this.acquireTemp(arrT);
				get(dst, i);
				this.pushInstruction({ op: "local.set", index: d });
				get(src, i);
				// A never-written (null) element of the source reads as zero.
				const elem = this._getArrayElemType(gt);
				if (this._isValueArray(elem) || this._isValueStruct(elem))
					this.emitCopyArray(gt);
				this.pushInstruction({ op: "local.set", index: s });
				this._emitArrayElemsInto(gt, d, s);
				this.releaseTemp(s, arrT);
				this.releaseTemp(d, arrT);
				continue;
			}
			const inner = this._isValueStruct(gt)
				? this._resolveStructInfo({ _type: gt })
				: null;
			if (inner && !inner.isComplex) {
				const d = this.acquireTemp(f.wType);
				const s = this.acquireTemp(f.wType);
				get(dst, i);
				this.pushInstruction({ op: "local.set", index: d });
				get(src, i);
				this.pushInstruction({ op: "local.set", index: s });
				this._emitStructFieldsInto(inner, d, s);
				this.releaseTemp(s, f.wType);
				this.releaseTemp(d, f.wType);
				continue;
			}
			this.pushInstruction({ op: "local.get", index: dst });
			get(src, i);
			this.pushInstruction({
				op: "struct.set",
				typeIndex: info.typeIndex,
				fieldIndex: i,
			});
		}
	}

	_emitStructDerefAssign(operand, r, structInfo) {
		const operandGoType = this._exprGoType(operand);
		const baseWType = this.toWasmType(operandGoType);
		const base = this._prepareLhsBase(operand, baseWType);
		const tmpL = this.acquireTemp(baseWType);
		const tmpR = this.acquireTemp(baseWType);
		base.emitPreRhs();
		this.emitExpr(r, baseWType);
		this.pushInstruction({ op: "local.set", index: tmpR });
		base.emitAddr();
		this.pushInstruction({ op: "local.set", index: tmpL });
		this._emitNilGuard(tmpL, operandGoType);
		// Array and nested struct fields are written into the pointee's
		// existing storage, which slices and pointers into it still see.
		this._emitStructFieldsInto(structInfo, tmpL, tmpR);
		this.releaseTemp(tmpR, baseWType);
		this.releaseTemp(tmpL, baseWType);
		base.release();
	}

	// Raises Go's nil-dereference panic when the pointer held in `tmp` is nil
	// (a plain cast or field write would trap, which `recover` cannot see).
	_emitNilGuard(tmp, goType) {
		if (!this._isPointerGoType(goType)) return;
		if (this.resolveBranchDepthToRole("nil") == null) return;
		this.pushInstruction({ op: "local.get", index: tmp });
		this._emitNilBranch();
		this.pushInstruction("drop");
	}

	_emitDerefAssign(l, r) {
		const operand = l.operand ?? l.expr;
		const structInfo = this._derefStructInfo(operand);
		if (structInfo) {
			this._emitStructDerefAssign(operand, r, structInfo);
			return;
		}
		const operandGoType = this._exprGoType(operand);
		const baseGoType = this._derefBaseType(operandGoType);
		if (this._isValueArray(baseGoType)) {
			const arrInfo = this.mod.getArrayType(this._getArrayElemType(baseGoType));
			const arrWType = {
				kind: "ref",
				nullable: true,
				typeIndex: arrInfo.typeIndex,
			};
			const base = this._prepareLhsBase(operand, arrWType);
			const ptrTmp = this.acquireTemp(arrWType);
			this._emitArrayStoreInto(
				baseGoType,
				r,
				() => {
					base.emitAddr();
					this.pushInstruction({ op: "local.set", index: ptrTmp });
					this._emitNilGuard(ptrTmp, operandGoType);
					this.pushInstruction({ op: "local.get", index: ptrTmp });
				},
				() => base.emitPreRhs(),
			);
			this.releaseTemp(ptrTmp, arrWType);
			base.release();
			return;
		}
		if (!isScalarType(baseGoType, this.mod.checker, this.mod)) {
			return;
		}
		const box = this.mod.getBoxType(baseGoType);
		const ptr = this.mod.getPtrType(baseGoType);
		const ptrWType = {
			kind: "ref",
			nullable: true,
			typeIndex: ptr.typeIndex,
			typeName: ptr.name,
		};
		const base = this._prepareLhsBase(operand, ptrWType);
		const ptrTmp = this.acquireTemp(ptrWType);
		const valTmp = this.acquireTemp(box.wType);
		base.emitPreRhs();
		this.emitExpr(r, box.wType);
		this.pushInstruction({ op: "local.set", index: valTmp });
		base.emitAddr();
		this.pushInstruction({ op: "local.set", index: ptrTmp });
		this._emitNilGuard(ptrTmp, operandGoType);

		this.pushInstruction({ op: "local.get", index: ptrTmp });
		this.pushInstruction({
			op: "ref.cast",
			typeIndex: box.typeIndex,
			typeName: box.name,
		});
		this.pushInstruction({ op: "local.get", index: valTmp });
		this.pushInstruction({
			op: "struct.set",
			typeIndex: box.typeIndex,
			typeName: box.name,
			fieldIndex: 0,
		});

		this.releaseTemp(valTmp, box.wType);
		this.releaseTemp(ptrTmp, ptrWType);
		base.release();
	}

	// A plain variable target of interface type receiving a concrete result
	// (`var x any; x, y = two()`) needs the value converted first.
	_needsTupleConversion(lhsNodes, tupleTypes) {
		return lhsNodes.some((l, i) => {
			if (l.kind !== "Ident" || l.name === "_") return false;
			const dest = this.resolveLocal(l) ?? this.mod.resolveGlobal(l.name);
			const checker = this.mod.checker;
			return (
				isInterfaceType(dest?.goType ?? l._type, checker) &&
				!isInterfaceType(tupleTypes[i], checker)
			);
		});
	}

	// A struct or array variable whose storage is written in place cannot take
	// a result straight off the stack: it goes through `emitStoreValue`.
	_hasStableTupleTarget(lhsNodes, tupleTypes) {
		return lhsNodes.some(
			(l, i) =>
				l.kind === "Ident" &&
				l.name !== "_" &&
				this._isAggregateType(tupleTypes[i]) &&
				this._needsStableStore(l, tupleTypes[i]),
		);
	}

	_emitTupleAssign(lhsNodes, rhsNode, op) {
		if (
			op === "=" &&
			(lhsNodes.some((l) => !this._isPlainTupleTarget(l)) ||
				this._needsTupleConversion(lhsNodes, rhsNode._type.types) ||
				this._hasStableTupleTarget(lhsNodes, rhsNode._type.types))
		) {
			this._emitTupleViaTemps(
				lhsNodes,
				rhsNode,
				(l, t) => this._emitAssignSingle(l, t, "="),
				true,
			);
			return;
		}
		const tupleTypes = rhsNode._type.types;
		const dests = [];
		for (let i = 0; i < lhsNodes.length; i++) {
			const l = lhsNodes[i];
			if (l.kind === "Ident" && l.name !== "_") {
				let localInfo = this.resolveLocal(l);
				if (!localInfo && op === ":=") {
					const wType = this.toWasmType(tupleTypes[i]);
					this.allocLocal(l.name, wType, tupleTypes[i]);
					localInfo = this.locals.get(l.name);
				}
				dests.push(localInfo ?? this.mod.resolveGlobal(l.name) ?? null);
			} else {
				dests.push(null);
			}
		}

		this.emitExpr(rhsNode);

		for (let i = lhsNodes.length - 1; i >= 0; i--) {
			const dest = dests[i];
			if (dest && typeof dest.index === "number") {
				if (dest.isBoxed) {
					const valTmp = this.acquireTemp(dest.boxInfo.wType);
					this.pushInstruction({ op: "local.set", index: valTmp });
					this.pushInstruction({ op: "local.get", index: dest.index });
					this.pushInstruction({ op: "local.get", index: valTmp });
					this.pushInstruction({
						op: "struct.set",
						typeIndex: dest.boxInfo.typeIndex,
						fieldIndex: 0,
					});
					this.releaseTemp(valTmp, dest.boxInfo.wType);
				} else if (this.resolveLocal(lhsNodes[i])) {
					this.pushInstruction({ op: "local.set", index: dest.index });
				} else {
					this.pushInstruction({ op: "global.set", index: dest.index });
				}
			} else {
				this.pushInstruction("drop");
			}
		}
	}

	_emitCommaOkTypeAssert(
		valLhs,
		okLhs,
		assertExpr,
		isDefine,
		beforeStore = null,
	) {
		const targetGoType = assertExpr._type ?? assertExpr.type;
		const targetWType = this.toWasmType(targetGoType);
		const anyTmp = this.acquireTemp("anyref");
		this.emitExpr(assertExpr.expr, "anyref");
		this.pushInstruction({ op: "local.set", index: anyTmp });

		const okTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "local.get", index: anyTmp });
		this._emitTypeTest(targetGoType);
		this.pushInstruction({ op: "local.set", index: okTmp });

		const valTmp = this.acquireTemp(targetWType);
		this.pushInstruction({ op: "local.get", index: okTmp });
		this.pushInstruction({ op: "if", blockType: targetWType });
		this.pushInstruction({ op: "local.get", index: anyTmp });
		this._emitTypeCast(targetGoType, targetWType);
		this.pushInstruction("else");
		this.emitZeroValue(targetGoType, targetWType);
		this.pushInstruction("end");
		this.pushInstruction({ op: "local.set", index: valTmp });

		this.releaseTemp(anyTmp, "anyref");

		beforeStore?.();

		this._emitStoreLhsFromTemp(
			valLhs,
			valTmp,
			targetWType,
			targetGoType,
			isDefine,
		);
		this._emitStoreLhsFromTemp(
			okLhs,
			okTmp,
			"i32",
			{ kind: "basic", name: "bool" },
			isDefine,
		);

		this.releaseTemp(valTmp, targetWType);
		this.releaseTemp(okTmp, "i32");
	}

	// Copies the struct or array a map entry holds (a range key or value is a
	// copy, not the stored value).
	_emitCopyMapEntry(goType, wType) {
		const isStruct =
			isStructType(goType, this.mod.checker, this.mod) &&
			!isPointerToStruct(goType, this.mod.checker, this.mod);
		if (isStruct) {
			const sInfo = this._resolveStructInfo({ _type: goType });
			if (sInfo) this.emitCloneStruct(sInfo, wType);
		} else if (
			goType?.kind !== "pointer" &&
			isArrayType(goType, this.mod.checker)
		) {
			this.emitCopyArray(goType);
		}
	}

	// Pushes a comma-ok result (map value / asserted value).  An array or
	// struct is a value: the stored one must not alias the map entry or boxed
	// interface.
	_emitGetTempValue(tempIdx, goType) {
		this.pushInstruction({ op: "local.get", index: tempIdx });
		if (goType?.kind !== "pointer" && isArrayType(goType, this.mod.checker))
			this.emitCopyArray(goType);
		else if (
			isStructType(goType, this.mod.checker, this.mod) &&
			!isPointerToStruct(goType, this.mod.checker, this.mod)
		) {
			// A struct read out of a map or an interface is a copy.
			const info =
				this._resolveStructInfo({ _type: goType }) ??
				this.mod.getStructType(goType?.name);
			if (info) this.emitCloneStruct(info, this.toWasmType(goType));
		}
	}

	_storeTargetWType(lhsNode) {
		if (lhsNode.kind !== "Ident") return null;
		const local = this.resolveLocal(lhsNode);
		if (local)
			return local.isBoxed
				? local.boxInfo?.typeEntry?.fields?.[0]?.type
				: local.type;
		return this.mod.resolveGlobal(lhsNode.name)?.type ?? null;
	}

	// True when a comma-ok result goes through `_emitAssignSingle` rather than
	// straight into a variable: an index, field or dereference target, a name
	// `:=` redeclares, an interface-typed variable (`var x any; x, ok = m[k]`
	// boxes a scalar or struct result), or a struct or array variable stored
	// in place (its address or a slice of it may be held).
	_commaOkNeedsAssign(lhsNode, wType, goType, isDefine) {
		if (lhsNode.kind !== "Ident") return true;
		if (isDefine) return !!(lhsNode._redecl && this.resolveLocal(lhsNode));
		if (this._storeTargetWType(lhsNode) === "anyref" && wType !== "anyref")
			return true;
		return (
			this._isAggregateType(goType) && this._needsStableStore(lhsNode, goType)
		);
	}

	_emitStoreLhsFromTemp(lhsNode, tempIdx, wType, goType, isDefine) {
		if (lhsNode.kind === "Ident" && lhsNode.name === "_") return;
		if (this._commaOkNeedsAssign(lhsNode, wType, goType, isDefine)) {
			// An index, field or dereference target (or a name `:=` redeclares):
			// assign from a named view of the temporary.
			const name = `__ok_tmp_${this.tempCounter++}`;
			this.locals.set(name, {
				index: tempIdx,
				type: wType,
				goType,
				isParam: false,
				isBoxed: false,
			});
			this._emitAssignSingle(
				lhsNode,
				{ kind: "Ident", name, _type: goType, _parTmp: true },
				"=",
			);
			this.locals.delete(name);
			return;
		}
		if (isDefine) {
			const targetGoType = lhsNode._declType ?? goType;
			const targetWType = this.toWasmType(targetGoType);
			if (!sameWasmType(targetWType, wType)) {
				const name = `__ok_tmp_${this.tempCounter++}`;
				this.locals.set(name, {
					index: tempIdx,
					type: wType,
					goType,
					isParam: false,
					isBoxed: false,
				});
				this._emitDefineSingle(lhsNode, {
					kind: "Ident",
					name,
					_type: goType,
					_parTmp: true,
				});
				this.locals.delete(name);
				return;
			}
			const idx = this.allocLocal(lhsNode.name, wType, targetGoType);
			const local = this.locals.get(lhsNode.name);
			this._emitGetTempValue(tempIdx, goType);
			if (local?.isBoxed) {
				this.pushInstruction({
					op: "struct.new",
					typeIndex: local.boxInfo.typeIndex,
				});
			}
			this.pushInstruction({ op: "local.set", index: idx });
			return;
		}
		const local = this.resolveLocal(lhsNode);
		if (local) {
			if (local.isBoxed) {
				this.pushInstruction({ op: "local.get", index: local.index });
				this._emitGetTempValue(tempIdx, goType);
				this.pushInstruction({
					op: "struct.set",
					typeIndex: local.boxInfo.typeIndex,
					fieldIndex: 0,
				});
			} else {
				this._emitGetTempValue(tempIdx, goType);
				this.pushInstruction({ op: "local.set", index: local.index });
			}
		} else {
			const global = this.mod.resolveGlobal(lhsNode.name);
			this._emitGetTempValue(tempIdx, goType);
			this.pushInstruction({ op: "global.set", index: global.index });
		}
	}

	_emitCommaOkMapIndex(valLhs, okLhs, indexExpr, isDefine, beforeStore = null) {
		const baseNode = indexExpr.expr;
		const baseType = baseNode._type ?? this._resolveExprGoType(baseNode);
		const { keyType, valType } = getMapKeyValTypes(baseType, this.mod.checker);
		const mapInfo = this.mod.getMapType(keyType, valType);

		this.emitExpr(baseNode, mapInfo.wType);
		this.emitExpr(indexExpr.index, mapInfo.keyWType);
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.resolveFuncIndex(mapInfo.getOkFuncName),
		});

		const okTmp = this.acquireTemp("i32");
		const valTmp = this.acquireTemp(mapInfo.valWType);
		this.pushInstruction({ op: "local.set", index: okTmp });
		this.pushInstruction({ op: "local.set", index: valTmp });

		beforeStore?.();

		this._emitStoreLhsFromTemp(
			valLhs,
			valTmp,
			mapInfo.valWType,
			valType,
			isDefine,
		);
		this._emitStoreLhsFromTemp(
			okLhs,
			okTmp,
			"i32",
			{ kind: "basic", name: "bool" },
			isDefine,
		);

		this.releaseTemp(valTmp, mapInfo.valWType);
		this.releaseTemp(okTmp, "i32");
	}

	_structNameOf(goType) {
		if (!goType) return null;
		const pointee = pointerBase(goType, this.mod.checker);
		if (pointee) return this._structNameOf(pointee);
		return goType.name ?? null;
	}

	// The struct a type assertion target refers to; an anonymous struct type
	// has no name to look up.
	_structInfoOfType(goType) {
		return (
			this.mod.getStructType(this._structNameOf(goType)) ??
			this._resolveStructInfo({ _type: goType })
		);
	}

	// A bare type name in a case list or assertion (`case L:`, `case error:`)
	// is the declared type, not its underlying one: a defined string type is
	// boxed apart from `string`, and `error` carries a method set.
	_resolveTestTarget(t) {
		// A composite type-switch case (`case func(int) string:`) carries the
		// checker's type, which keys typed-nil markers like the boxed value.
		if (t?._assertType) return t._assertType;
		if ((t?.kind !== "TypeName" && t?.kind !== "Ident") || !t.name) return t;
		if (t.name === "nil" || t.name === "any" || t.name === "interface{}")
			return t;
		return this.mod.checker?.types?.get(t.name) ?? t;
	}

	// A defined func, map or array type lives in `any` as a box (so
	// `iter.Seq[int]` is not a plain `func(func(int) bool)`, `type M
	// map[string]int` keeps its name in `%T` and unhashable-key panics, and
	// `type A [2]int` is not a `[2]int` in a type switch).
	_isMethodNamedRef(goType) {
		const t = this._resolveTestTarget(goType);
		if (
			t &&
			(isArrayType(t, this.mod.checker) || isMapType(t, this.mod.checker))
		)
			return true;
		if (t?.kind !== "named") return false;
		return isFuncType(t, this.mod.checker);
	}

	_emitTypeTest(targetGoType) {
		targetGoType = this._resolveTestTarget(targetGoType);
		if (!targetGoType) {
			this.pushInstruction("drop");
			this.pushInstruction({ op: "i32.const", value: 1 });
			return;
		}

		if (targetGoType.name === "nil" || targetGoType.kind === "nil") {
			this.pushInstruction("ref.is_null");
			return;
		}

		if (isEmptyInterface(targetGoType, this.mod.checker)) {
			this.pushInstruction("ref.is_null");
			this.pushInstruction("i32.eqz");
			return;
		}

		if (isNonEmptyInterface(targetGoType, this.mod.checker)) {
			this._emitInterfaceTypeTest(targetGoType);
			return;
		}

		// A named string type is boxed like any other scalar (see emitExpr); only
		// a plain `string` lives in `any` as the bare string.
		if (isBareStringType(targetGoType, this.mod.checker)) {
			const isStrIdx = this.mod.getIsStringImportIndex();
			this.pushInstruction({ op: "call", funcIndex: isStrIdx });
			return;
		}

		if (this._isMethodNamedRef(targetGoType)) {
			const box = this.mod.getIfaceBoxType(targetGoType);
			this.pushInstruction({ op: "ref.test", typeIndex: box.typeIndex });
			return;
		}

		if (isFuncType(targetGoType, this.mod.checker)) {
			const closureInfo = this.mod.getClosureType(targetGoType);
			this._emitRefTestOrNil(targetGoType, closureInfo.typeIndex);
			return;
		}

		// `*T` lives in `any` as the bare struct ref; a `T` value as a boxed
		// clone (see emitExpr).  Fall through to the scalar box for values.
		if (isBarePointerToStruct(targetGoType, this.mod.checker, this.mod)) {
			const sInfo = this._structInfoOfType(targetGoType);
			if (sInfo) {
				this._emitRefTestOrNil(targetGoType, sInfo.typeIndex);
				return;
			}
		}

		if (isSliceType(targetGoType, this.mod.checker)) {
			const elem = this._getSliceElemType(targetGoType);
			if (isTaggedSliceType(targetGoType, this.mod.checker)) {
				const tagged = this.mod.getTaggedSliceType(targetGoType, elem);
				this.pushInstruction({ op: "ref.test", typeIndex: tagged.typeIndex });
				return;
			}
			const sInfo = this.mod.getSliceType(elem);
			if (sInfo) {
				// The unnamed slice type is the bare one, not a tagged subtype.
				const root = this.mod.getTaggedSliceRoot(sInfo);
				const tmp = this.acquireTemp("anyref");
				this.pushInstruction({ op: "local.tee", index: tmp });
				this.pushInstruction({ op: "ref.test", typeIndex: sInfo.typeIndex });
				this.pushInstruction({ op: "local.get", index: tmp });
				this.pushInstruction({ op: "ref.test", typeIndex: root.typeIndex });
				this.pushInstruction("i32.eqz");
				this.pushInstruction("i32.and");
				this.releaseTemp(tmp, "anyref");
				return;
			}
		}

		// Scalar types
		const box = this.mod.getIfaceBoxType(targetGoType);
		if (box) {
			this.pushInstruction({ op: "ref.test", typeIndex: box.typeIndex });
			return;
		}

		this.pushInstruction("drop");
		this.pushInstruction({ op: "i32.const", value: 1 });
	}

	// Whether the interface value on the stack holds a type implementing the
	// non-empty interface: a `ref.test` over every implementing type (a typed
	// nil `*S` marker included).
	_emitInterfaceTypeTest(targetGoType) {
		const candidates = this.mod.getTypesImplementingInterface(targetGoType);
		if (candidates.length === 0) {
			this.pushInstruction("drop");
			this.pushInstruction({ op: "i32.const", value: 0 });
			return;
		}
		const anyTmp = this.acquireTemp("anyref");
		this.pushInstruction({ op: "local.set", index: anyTmp });

		this.pushInstruction({ op: "local.get", index: anyTmp });
		this.pushInstruction("ref.is_null");
		this.pushInstruction("i32.eqz");

		for (let i = 0; i < candidates.length; i++) {
			this.pushInstruction({ op: "local.get", index: anyTmp });
			this.pushInstruction({
				op: "ref.test",
				typeIndex: candidates[i].typeIndex,
			});
			if (candidates[i].nilTypeIndex !== undefined) {
				this.pushInstruction({ op: "local.get", index: anyTmp });
				this.pushInstruction({
					op: "ref.test",
					typeIndex: candidates[i].nilTypeIndex,
				});
				this.pushInstruction("i32.or");
			}
			if (i > 0) {
				this.pushInstruction("i32.or");
			}
		}
		this.pushInstruction("i32.and");
		this.releaseTemp(anyTmp, "anyref");
	}

	// `ref.test` for a map, func or `*T`, which also accepts the typed-nil
	// marker of the same Go type (see getNilBoxType).
	_emitRefTestOrNil(goType, typeIndex) {
		const nilBox = this.mod.getNilBoxType(goType);
		const tmp = this.acquireTemp("anyref");
		this.pushInstruction({ op: "local.set", index: tmp });
		this.pushInstruction({ op: "local.get", index: tmp });
		this.pushInstruction({ op: "ref.test", typeIndex });
		this.pushInstruction({ op: "local.get", index: tmp });
		this.pushInstruction({ op: "ref.test", typeIndex: nilBox.typeIndex });
		this.pushInstruction("i32.or");
		this.releaseTemp(tmp, "anyref");
	}

	// `ref.cast_null` to `typeIndex`, turning the typed-nil marker of `goType`
	// back into a nil value.
	_emitRefCastOrNil(goType, typeIndex) {
		const nilBox = this.mod.getNilBoxType(goType);
		const tmp = this.acquireTemp("anyref");
		this.pushInstruction({ op: "local.set", index: tmp });
		this.pushInstruction({ op: "local.get", index: tmp });
		this.pushInstruction({ op: "ref.test", typeIndex: nilBox.typeIndex });
		this.pushInstruction({
			op: "if",
			blockType: { kind: "ref", nullable: true, typeIndex },
		});
		this.pushInstruction({ op: "ref.null", heapType: typeIndex });
		this.pushInstruction("else");
		this.pushInstruction({ op: "local.get", index: tmp });
		this.pushInstruction({ op: "ref.cast_null", typeIndex });
		this.pushInstruction("end");
		this.releaseTemp(tmp, "anyref");
	}

	// An interface target keeps the value as is; a boxed defined func or map
	// type is unboxed.  True when the cast is done.
	_emitCastNoRepack(targetGoType) {
		if (isInterfaceType(targetGoType, this.mod.checker)) return true;
		if (!this._isMethodNamedRef(targetGoType)) return false;
		this._emitUnbox(
			this.mod.getIfaceBoxType(this._resolveTestTarget(targetGoType)),
		);
		return true;
	}

	_emitTypeCast(targetGoType, targetWType) {
		if (this._emitCastNoRepack(targetGoType)) return;

		if (isBareStringType(targetGoType, this.mod.checker)) {
			this.pushInstruction("extern.convert_any");
			return;
		}

		if (isFuncType(targetGoType, this.mod.checker)) {
			const closureInfo = this.mod.getClosureType(targetGoType);
			this._emitRefCastOrNil(targetGoType, closureInfo.typeIndex);
			return;
		}

		if (isBarePointerToStruct(targetGoType, this.mod.checker, this.mod)) {
			const sInfo = this._structInfoOfType(targetGoType);
			if (sInfo) {
				this._emitRefCastOrNil(targetGoType, sInfo.typeIndex);
				return;
			}
		}
		if (isStructType(targetGoType, this.mod.checker, this.mod)) {
			const sInfo = this._structInfoOfType(targetGoType);
			const box = this.mod.getIfaceBoxType(targetGoType);
			if (sInfo && box) {
				this._emitUnbox(box);
				this.emitCloneStruct(sInfo, targetWType);
				return;
			}
		}

		if (isSliceType(targetGoType, this.mod.checker)) {
			const elem = this._getSliceElemType(targetGoType);
			const sInfo = this.mod.getSliceType(elem);
			if (sInfo) {
				this.pushInstruction({
					op: "ref.cast_null",
					typeIndex: sInfo.typeIndex,
				});
				return;
			}
		}

		// Scalar types
		const box = this.mod.getIfaceBoxType(targetGoType);
		if (box) {
			this._emitUnbox(box);
			return;
		}
	}

	_emitUnbox(box) {
		this.pushInstruction({
			op: "ref.cast_null",
			typeIndex: box.typeIndex,
		});
		this.pushInstruction({
			op: "struct.get",
			typeIndex: box.typeIndex,
			fieldIndex: 0,
		});
	}

	_emitCompoundAssign(lhs, rhs, op) {
		const baseOp = op.slice(0, -1);
		const l = Array.isArray(lhs) ? lhs[0] : lhs;
		let r = Array.isArray(rhs) ? rhs[0] : rhs;

		// `x op= f()`: the target's operands, then the call, then the read of
		// the target (a call that changes `x` is seen).  The call's value is
		// bound before the target is read.
		let release = null;
		if (hasCallOrReceive([r]) && r._type) {
			const hoisted = this._hoistLhsOperands([l], [r], true);
			const goType = r._type;
			const wType = this.toWasmType(goType);
			const name = `__cmp_tmp_${this.tempCounter++}`;
			const idx = this.allocLocal(name, wType, goType, true);
			this.emitExpr(r, wType);
			this.pushInstruction({ op: "local.set", index: idx });
			hoisted?.materialize();
			r = { kind: "Ident", name, _type: goType, _parTmp: true };
			release = () => {
				hoisted?.release();
				this.locals.delete(name);
			};
		}
		try {
			this._emitCompoundAssignBound(l, r, baseOp);
		} finally {
			release?.();
		}
	}

	_emitCompoundAssignBound(l, r, baseOp) {
		if (isComplex(l._type)) {
			const synthBinary = {
				kind: "BinaryExpr",
				op: baseOp,
				left: l,
				right: r,
				_type: l._type,
			};
			const is64 = isComplex64(l._type);
			const info = this.mod.getComplexType(is64 ? "complex64" : "complex128");
			const cWType = {
				kind: "ref",
				nullable: true,
				typeIndex: info.typeIndex,
				typeName: info.name,
			};
			if (l.kind === "Ident") {
				const localInfo = this.resolveLocal(l);
				const globalInfo = !localInfo ? this.mod.resolveGlobal(l.name) : null;
				if (localInfo?.isBoxed) {
					this.pushInstruction({ op: "local.get", index: localInfo.index });
					this.emitComplexBinary(synthBinary, cWType);
					this.pushInstruction({
						op: "struct.set",
						typeIndex: localInfo.boxInfo.typeIndex,
						fieldIndex: 0,
					});
				} else if (localInfo) {
					this.emitComplexBinary(synthBinary, cWType);
					this.pushInstruction({ op: "local.set", index: localInfo.index });
				} else if (globalInfo) {
					this.emitComplexBinary(synthBinary, cWType);
					this.pushInstruction({ op: "global.set", index: globalInfo.index });
				}
				return;
			}
		}

		if (l.kind === "SelectorExpr") {
			const structInfo = this._resolveStructInfo(l.expr);
			if (!structInfo) {
				throw new Error(
					`Cannot resolve struct for compound selector: ${l.field}`,
				);
			}
			const path = this._resolveFieldPath(structInfo, l.field);
			if (!path) {
				throw new Error(
					`Unknown field '${l.field}' on struct '${structInfo.name}'`,
				);
			}
			const lastStep = path[path.length - 1];
			const targetType = lastStep.field.wType;
			const baseWType = this.toWasmType(l.expr._type);
			const holderWType = this._fieldHolderWType(path, baseWType);

			const baseTmp = this.acquireTemp(holderWType);
			this.emitSelectorBase(l.expr, baseWType);
			for (let i = 0; i < path.length - 1; i++) {
				const step = path[i];
				this.pushInstruction({
					op: "struct.get",
					typeIndex: step.structInfo.typeIndex,
					fieldIndex: step.fieldIndex,
				});
				this._emitNilCheck(step.field.goType);
			}
			this.pushInstruction({ op: "local.set", index: baseTmp });

			this.pushInstruction({ op: "local.get", index: baseTmp });

			this.pushInstruction({ op: "local.get", index: baseTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: lastStep.structInfo.typeIndex,
				fieldIndex: lastStep.fieldIndex,
			});
			this.emitExpr(r, targetType);
			this.emitBinaryOp(baseOp, targetType, l._type);

			this.pushInstruction({
				op: "struct.set",
				typeIndex: lastStep.structInfo.typeIndex,
				fieldIndex: lastStep.fieldIndex,
			});
			this.releaseTemp(baseTmp, holderWType);
			return;
		}

		if (l.kind === "IndexExpr") {
			const baseNode = l.expr;
			const baseType = baseNode._type ?? this._resolveExprGoType(baseNode);
			if (isMapType(baseType, this.mod.checker)) {
				const { keyType, valType } = getMapKeyValTypes(
					baseType,
					this.mod.checker,
				);
				const mapInfo = this.mod.getMapType(keyType, valType);
				const mTmp = this.acquireTemp(mapInfo.wType);
				const kTmp = this.acquireTemp(mapInfo.keyWType);
				this.emitExpr(baseNode, mapInfo.wType);
				this.pushInstruction({ op: "local.set", index: mTmp });
				this.emitExpr(l.index, mapInfo.keyWType);
				this.pushInstruction({ op: "local.set", index: kTmp });

				this.pushInstruction({ op: "local.get", index: mTmp });
				this.pushInstruction({ op: "local.get", index: kTmp });

				this.pushInstruction({ op: "local.get", index: mTmp });
				this.pushInstruction({ op: "local.get", index: kTmp });
				this.pushInstruction({
					op: "call",
					funcIndex: this.mod.resolveFuncIndex(mapInfo.getFuncName),
				});

				this.emitExpr(r, mapInfo.valWType);
				this.emitBinaryOp(baseOp, mapInfo.valWType, valType);

				this.pushInstruction({
					op: "call",
					funcIndex: this.mod.resolveFuncIndex(mapInfo.setFuncName),
				});

				this.releaseTemp(kTmp, mapInfo.keyWType);
				this.releaseTemp(mTmp, mapInfo.wType);
				return;
			}

			const sharedInfo = this._sharedInfo(baseType);
			if (sharedInfo) {
				this.emitSharedIndexUpdate(l, sharedInfo, (elemW, elemGoType) => {
					this.emitExpr(r, elemW);
					this.emitBinaryOp(baseOp, elemW, elemGoType);
				});
				return;
			}

			const isSlice = isSliceType(baseType, this.mod.checker);
			const isPtrToArr =
				baseType?.kind === "pointer" &&
				isArrayType(baseType.base, this.mod.checker);

			const elemGoType = this._getArrayElemType(
				isPtrToArr ? baseType.base : baseType,
			);
			const arrInfo = this.mod.getArrayType(elemGoType);
			const sliceInfo = isSlice ? this.mod.getSliceType(elemGoType) : null;
			const targetType = arrInfo.elemWType;
			const arrWType = {
				kind: "ref",
				nullable: true,
				typeIndex: arrInfo.typeIndex,
			};

			this._emitElemAddr(baseNode, l.index, sliceInfo, arrInfo);
			const arrTmp = this.acquireTemp(arrWType);
			const targetIdxTmp = this.acquireTemp("i32");
			this.pushInstruction({ op: "local.set", index: targetIdxTmp });
			this.pushInstruction({ op: "local.tee", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: targetIdxTmp });

			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: targetIdxTmp });
			this.pushInstruction({
				op: "array.get",
				typeIndex: arrInfo.typeIndex,
			});

			this.emitExpr(r, targetType);
			this.emitBinaryOp(baseOp, targetType, elemGoType);

			this.pushInstruction({
				op: "array.set",
				typeIndex: arrInfo.typeIndex,
			});

			this.releaseTemp(targetIdxTmp, "i32");
			this.releaseTemp(arrTmp, arrWType);
			return;
		}

		if ((l.kind === "UnaryExpr" && l.op === "*") || l.kind === "StarExpr") {
			const operand = l.operand ?? l.expr;
			const operandGoType =
				operand._type ??
				(operand.kind === "Ident"
					? this.resolveLocal(operand)?.goType
					: null) ??
				this._resolveExprGoType(operand);
			const baseGoType = this._derefBaseType(operandGoType);
			if (!isScalarType(baseGoType, this.mod.checker, this.mod)) return;
			const box = this.mod.getBoxType(baseGoType);
			const ptr = this.mod.getPtrType(baseGoType);
			if (box && ptr) {
				const ptrWType = {
					kind: "ref",
					nullable: true,
					typeIndex: ptr.typeIndex,
					typeName: ptr.name,
				};
				const targetType = box.wType;
				const ptrTmp = this.acquireTemp(ptrWType);
				this.emitExpr(operand, ptrWType);
				this.pushInstruction({ op: "local.set", index: ptrTmp });
				this._emitNilGuard(ptrTmp, operandGoType);

				this.pushInstruction({ op: "local.get", index: ptrTmp });
				this.pushInstruction({
					op: "ref.cast",
					typeIndex: box.typeIndex,
					typeName: box.name,
				});
				this.pushInstruction({ op: "local.get", index: ptrTmp });
				this.pushInstruction({
					op: "ref.cast",
					typeIndex: box.typeIndex,
					typeName: box.name,
				});
				this.pushInstruction({
					op: "struct.get",
					typeIndex: box.typeIndex,
					typeName: box.name,
					fieldIndex: 0,
				});
				this.emitExpr(r, targetType);
				this.emitBinaryOp(baseOp, targetType, l._type ?? baseGoType);
				this.pushInstruction({
					op: "struct.set",
					typeIndex: box.typeIndex,
					typeName: box.name,
					fieldIndex: 0,
				});

				this.releaseTemp(ptrTmp, ptrWType);
				return;
			}
		}

		if (l.kind !== "Ident") return;

		const localInfo = this.resolveLocal(l);
		const globalInfo = !localInfo ? this.mod.resolveGlobal(l.name) : null;
		if (!localInfo && !globalInfo) return;

		if (localInfo?.isBoxed) {
			const boxInfo = localInfo.boxInfo;
			const targetType = boxInfo.wType;
			if (baseOp === "/" || baseOp === "%") {
				const resTmp = this.acquireTemp(targetType);
				this.emitDivRem(baseOp, l, r, targetType);
				this.pushInstruction({ op: "local.set", index: resTmp });
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({ op: "local.get", index: resTmp });
				this.pushInstruction({
					op: "struct.set",
					typeIndex: boxInfo.typeIndex,
					fieldIndex: 0,
				});
				this.releaseTemp(resTmp, targetType);
			} else if (baseOp === "<<" || baseOp === ">>") {
				const resTmp = this.acquireTemp(targetType);
				this.emitShift(baseOp, l, r, targetType);
				this.pushInstruction({ op: "local.set", index: resTmp });
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({ op: "local.get", index: resTmp });
				this.pushInstruction({
					op: "struct.set",
					typeIndex: boxInfo.typeIndex,
					fieldIndex: 0,
				});
				this.releaseTemp(resTmp, targetType);
			} else {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: boxInfo.typeIndex,
					fieldIndex: 0,
				});
				this.emitExpr(r, targetType);
				this.emitBinaryOp(baseOp, targetType, l._type);
				this.pushInstruction({
					op: "struct.set",
					typeIndex: boxInfo.typeIndex,
					fieldIndex: 0,
				});
			}
			return;
		}

		const targetType = localInfo ? localInfo.type : globalInfo.type;

		if (baseOp === "/" || baseOp === "%") {
			this.emitDivRem(baseOp, l, r, targetType);
		} else if (baseOp === "<<" || baseOp === ">>") {
			this.emitShift(baseOp, l, r, targetType);
		} else {
			if (localInfo) {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
			} else {
				this.pushInstruction({ op: "global.get", index: globalInfo.index });
			}
			this.emitExpr(r, targetType);
			this.emitBinaryOp(baseOp, targetType, l._type);
		}

		if (localInfo) {
			this.pushInstruction({ op: "local.set", index: localInfo.index });
		} else {
			this.pushInstruction({ op: "global.set", index: globalInfo.index });
		}
	}

	emitIncDecStmt(stmt) {
		if (stmt._complexIncDec) {
			this.emitAssignStmt(stmt._complexIncDec);
			return;
		}
		const { expr, op } = stmt;

		if (
			(expr.kind === "UnaryExpr" && expr.op === "*") ||
			expr.kind === "StarExpr"
		) {
			const operand = expr.operand ?? expr.expr;
			const structInfo = this._derefStructInfo(operand);
			if (!structInfo) {
				const operandGoType =
					operand._type ??
					(operand.kind === "Ident"
						? this.resolveLocal(operand)?.goType
						: null) ??
					this._resolveExprGoType(operand);
				const baseGoType = this._derefBaseType(operandGoType);
				if (!isScalarType(baseGoType, this.mod.checker, this.mod)) return;
				const box = this.mod.getBoxType(baseGoType);
				const ptr = this.mod.getPtrType(baseGoType);
				if (box && ptr) {
					const ptrWType = {
						kind: "ref",
						nullable: true,
						typeIndex: ptr.typeIndex,
						typeName: ptr.name,
					};
					const ptrTmp = this.acquireTemp(ptrWType);
					this.emitExpr(operand, ptrWType);
					this.pushInstruction({ op: "local.set", index: ptrTmp });
					this._emitNilGuard(ptrTmp, operandGoType);

					this.pushInstruction({ op: "local.get", index: ptrTmp });
					this.pushInstruction({
						op: "ref.cast",
						typeIndex: box.typeIndex,
						typeName: box.name,
					});
					this.pushInstruction({ op: "local.get", index: ptrTmp });
					this.pushInstruction({
						op: "ref.cast",
						typeIndex: box.typeIndex,
						typeName: box.name,
					});
					this.pushInstruction({
						op: "struct.get",
						typeIndex: box.typeIndex,
						typeName: box.name,
						fieldIndex: 0,
					});
					this._emitIncDecStep(op, box.wType, baseGoType);
					this.pushInstruction({
						op: "struct.set",
						typeIndex: box.typeIndex,
						typeName: box.name,
						fieldIndex: 0,
					});

					this.releaseTemp(ptrTmp, ptrWType);
					return;
				}
			}
		}

		if (expr.kind === "SelectorExpr") {
			const structInfo = this._resolveStructInfo(expr.expr);
			if (!structInfo) return;
			const path = this._resolveFieldPath(structInfo, expr.field);
			if (!path) return;
			const lastStep = path[path.length - 1];
			const targetType = lastStep.field.wType;
			const baseWType = this.toWasmType(expr.expr._type);
			const holderWType = this._fieldHolderWType(path, baseWType);

			const baseTmp = this.acquireTemp(holderWType);
			this.emitSelectorBase(expr.expr, baseWType);
			for (let i = 0; i < path.length - 1; i++) {
				const step = path[i];
				this.pushInstruction({
					op: "struct.get",
					typeIndex: step.structInfo.typeIndex,
					fieldIndex: step.fieldIndex,
				});
				this._emitNilCheck(step.field.goType);
			}
			this.pushInstruction({ op: "local.set", index: baseTmp });

			this.pushInstruction({ op: "local.get", index: baseTmp });

			this.pushInstruction({ op: "local.get", index: baseTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: lastStep.structInfo.typeIndex,
				fieldIndex: lastStep.fieldIndex,
			});

			this._emitIncDecStep(op, targetType, expr._type);

			this.pushInstruction({
				op: "struct.set",
				typeIndex: lastStep.structInfo.typeIndex,
				fieldIndex: lastStep.fieldIndex,
			});
			// The temp was acquired as the field's holder (the embedded struct
			// the path ends in), so it must be released under that type: a
			// release under the base type parks an embedded-typed local on the
			// base type's free list, and a later temp of the base type pops it.
			this.releaseTemp(baseTmp, holderWType);
			return;
		}

		if (expr.kind === "IndexExpr") {
			const baseNode = expr.expr;
			const baseType = baseNode._type ?? this._resolveExprGoType(baseNode);
			if (isMapType(baseType, this.mod.checker)) {
				const { keyType, valType } = getMapKeyValTypes(
					baseType,
					this.mod.checker,
				);
				const mapInfo = this.mod.getMapType(keyType, valType);
				const mTmp = this.acquireTemp(mapInfo.wType);
				const kTmp = this.acquireTemp(mapInfo.keyWType);
				this.emitExpr(baseNode, mapInfo.wType);
				this.pushInstruction({ op: "local.set", index: mTmp });
				this.emitExpr(expr.index, mapInfo.keyWType);
				this.pushInstruction({ op: "local.set", index: kTmp });

				this.pushInstruction({ op: "local.get", index: mTmp });
				this.pushInstruction({ op: "local.get", index: kTmp });

				this.pushInstruction({ op: "local.get", index: mTmp });
				this.pushInstruction({ op: "local.get", index: kTmp });
				this.pushInstruction({
					op: "call",
					funcIndex: this.mod.resolveFuncIndex(mapInfo.getFuncName),
				});

				this._emitIncDecStep(op, mapInfo.valWType, valType);

				this.pushInstruction({
					op: "call",
					funcIndex: this.mod.resolveFuncIndex(mapInfo.setFuncName),
				});

				this.releaseTemp(kTmp, mapInfo.keyWType);
				this.releaseTemp(mTmp, mapInfo.wType);
				return;
			}

			const sharedInfo = this._sharedInfo(baseType);
			if (sharedInfo) {
				this.emitSharedIndexUpdate(expr, sharedInfo, (elemW) => {
					if (elemW === "f32" || elemW === "f64") {
						this.pushInstruction({ op: `${elemW}.const`, value: 1.0 });
					} else {
						this.pushInstruction({ op: "i32.const", value: 1 });
					}
					this.pushInstruction(`${elemW}.${op === "++" ? "add" : "sub"}`);
				});
				return;
			}

			const isSlice = isSliceType(baseType, this.mod.checker);
			const isPtrToArr =
				baseType?.kind === "pointer" &&
				isArrayType(baseType.base, this.mod.checker);

			const elemGoType = this._getArrayElemType(
				isPtrToArr ? baseType.base : baseType,
			);
			const arrInfo = this.mod.getArrayType(elemGoType);
			const sliceInfo = isSlice ? this.mod.getSliceType(elemGoType) : null;
			const targetType = arrInfo.elemWType;
			const arrWType = {
				kind: "ref",
				nullable: true,
				typeIndex: arrInfo.typeIndex,
			};

			this._emitElemAddr(baseNode, expr.index, sliceInfo, arrInfo);
			const arrTmp = this.acquireTemp(arrWType);
			const targetIdxTmp = this.acquireTemp("i32");
			this.pushInstruction({ op: "local.set", index: targetIdxTmp });
			this.pushInstruction({ op: "local.tee", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: targetIdxTmp });

			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: targetIdxTmp });
			this.pushInstruction({
				op: "array.get",
				typeIndex: arrInfo.typeIndex,
			});

			this._emitIncDecStep(op, targetType, elemGoType);

			this.pushInstruction({
				op: "array.set",
				typeIndex: arrInfo.typeIndex,
			});

			this.releaseTemp(targetIdxTmp, "i32");
			this.releaseTemp(arrTmp, arrWType);
			return;
		}

		if (expr.kind === "Ident") {
			const localInfo = this.resolveLocal(expr);
			const globalInfo = !localInfo ? this.mod.resolveGlobal(expr.name) : null;
			if (!localInfo && !globalInfo) return;

			if (localInfo?.isBoxed) {
				const boxInfo = localInfo.boxInfo;
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: boxInfo.typeIndex,
					fieldIndex: 0,
				});
				this._emitIncDecStep(op, boxInfo.wType, localInfo.goType);
				this.pushInstruction({
					op: "struct.set",
					typeIndex: boxInfo.typeIndex,
					fieldIndex: 0,
				});
				return;
			}

			const targetType = localInfo ? localInfo.type : globalInfo.type;

			if (localInfo) {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
			} else {
				this.pushInstruction({ op: "global.get", index: globalInfo.index });
			}

			this._emitIncDecStep(op, targetType, expr._type);

			if (localInfo) {
				this.pushInstruction({ op: "local.set", index: localInfo.index });
			} else {
				this.pushInstruction({ op: "global.set", index: globalInfo.index });
			}
		}
	}

	_emitIncDecStep(op, targetType, goType) {
		const isAdd = op === "++";
		if (targetType === "i64") {
			this.pushInstruction({ op: "i64.const", value: 1n });
			this.pushInstruction(isAdd ? "i64.add" : "i64.sub");
		} else if (targetType === "f32" || targetType === "f64") {
			this.pushInstruction({ op: `${targetType}.const`, value: 1.0 });
			this.pushInstruction(`${targetType}.${isAdd ? "add" : "sub"}`);
		} else {
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction(isAdd ? "i32.add" : "i32.sub");
			this.emitNarrowIntWrap(goType);
		}
	}

	emitIfStmt(stmt) {
		if (stmt.init) this.emitStmt(stmt.init);

		this.emitExpr(stmt.cond, "i32");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushControl("if");

		const thenBlock = stmt.body ?? stmt.then;
		if (thenBlock) this.emitBlock(thenBlock);
		const elseBlock = stmt.elseBody ?? stmt.else;
		if (elseBlock) {
			this.pushInstruction("else");
			if (elseBlock.kind === "Block") {
				this.emitBlock(elseBlock);
			} else {
				this.emitStmt(elseBlock);
			}
		}
		this.pushInstruction("end");
	}

	emitRangeForStmt(stmt) {
		const rangeExpr =
			stmt.cond?.kind === "RangeExpr" ? stmt.cond : stmt.init.rhs[0];
		const isAssign = stmt.init?.kind === "AssignStmt";
		const lhs = isAssign
			? this._bindRangeAssignTargets(stmt.init.lhs)
			: (stmt.init?.lhs ?? []);
		const iterExpr = rangeExpr.expr;
		const iterType = iterExpr._type;

		// `for i := range` shadows any outer `i`; restore the outer binding afterwards.
		const shadowed = isAssign
			? []
			: lhs
					.filter((l) => l && l.name !== "_")
					.map((l) => [l.name, this.locals.get(l.name)]);
		const restoreShadowed = () => {
			for (const [name, prev] of shadowed) {
				if (prev) this.locals.set(name, prev);
				else this.locals.delete(name);
			}
		};

		if (isIntRangeType(iterType)) {
			this._emitRangeIntForStmt(stmt, iterExpr, iterType, lhs, isAssign);
			restoreShadowed();
			return;
		}

		if (isStringType(iterType, this.mod.checker)) {
			this._emitRangeStringForStmt(stmt, iterExpr, lhs, isAssign);
			restoreShadowed();
			return;
		}

		if (isMapType(iterType, this.mod.checker)) {
			this._emitRangeMapForStmt(stmt, iterExpr, iterType, lhs, isAssign);
			restoreShadowed();
			return;
		}

		const sharedInfo = this._sharedInfo(iterType);
		if (sharedInfo) {
			this._emitSharedRange(stmt, iterExpr, sharedInfo, lhs, isAssign);
			restoreShadowed();
			return;
		}

		this._emitRangeSeqForStmt(stmt, iterExpr, iterType, lhs, isAssign);
		restoreShadowed();
	}

	// Range over an integer count.
	_emitRangeIntForStmt(stmt, iterExpr, iterType, lhs, isAssign) {
		const idxGoType =
			iterType?.kind === "untyped" ? { kind: "basic", name: "int" } : iterType;
		// A count `_isI32IndexExpr` cannot prove below 2^31 keeps an i64
		// counter and limit, so it is neither wrapped nor capped.  Every
		// other count counts in an i32, unsigned when it is a uint32.
		const wideCount =
			!this._isI32IndexExpr(iterExpr) &&
			this.toWasmType(iterExpr._type) === "i64";
		const cWType = wideCount ? "i64" : "i32";
		const unsignedCount = wideCount
			? !isSigned(idxGoType)
			: this._isWideUnsigned32(iterExpr);

		const limitTmp = this.acquireTemp(cWType);
		if (wideCount) {
			this.emitExpr(iterExpr, "i64");
			this.pushInstruction({ op: "local.set", index: limitTmp });
		} else {
			this._emitIndexExprToI32(iterExpr, limitTmp);
		}

		const idxTmp = this.acquireTemp(cWType);
		this.pushInstruction(
			wideCount
				? { op: "i64.const", value: 0n }
				: { op: "i32.const", value: 0 },
		);
		this.pushInstruction({ op: "local.set", index: idxTmp });

		let idxLocalInfo = null;
		if (lhs[0] && lhs[0].name !== "_") {
			if (!isAssign) {
				const bodyBlock = stmt.body ?? stmt.block;
				const isNonEscaping =
					!this.mutatedCaptures?.has(lhs[0].name) &&
					!this.capturedNames?.includes(lhs[0].name) &&
					!this._varMutatesOrEscapes(bodyBlock, lhs[0].name);
				const wType = wideCount
					? "i64"
					: isNonEscaping
						? "i32"
						: this.toWasmType(idxGoType);
				const lIdx = this._allocRangeVar(lhs[0].name, wType, idxGoType);
				idxLocalInfo = { index: lIdx, type: wType };
			} else {
				idxLocalInfo =
					this.resolveLocal(lhs[0]) ?? this.mod.resolveGlobal(lhs[0].name);
			}
		}

		// Outer block for break
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		// Middle loop
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushControl("loop", stmt.label);

		// Condition: idx >= limit -> break
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "local.get", index: limitTmp });
		this.pushInstruction(`${cWType}.ge_${unsignedCount ? "u" : "s"}`);
		const breakDepth = this.resolveBranchDepth(stmt.label, false);
		this.pushInstruction({ op: "br_if", depth: breakDepth });

		// Inner block for continue
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("continue", stmt.label);

		// Assign loop var if present
		if (idxLocalInfo) {
			const name = lhs[0];
			const wType = this._rangeStoreWType(name, idxLocalInfo);
			this._emitRangeAssignStore(
				name,
				idxLocalInfo,
				(want = wType) => {
					this.pushInstruction({ op: "local.get", index: idxTmp });
					if (cWType === "i32" && want === "i64") {
						this.pushInstruction(
							unsignedCount ? "i64.extend_i32_u" : "i64.extend_i32_s",
						);
					} else if (cWType === "i64" && want === "i32") {
						this.pushInstruction("i32.wrap_i64");
					}
				},
				idxGoType,
			);
		}

		// Emit body
		const bodyBlock = stmt.body ?? stmt.block;
		if (bodyBlock) {
			this._emitRangeBoxes();
			this.emitBlock(bodyBlock);
		}

		// End continue
		this.pushInstruction("end");

		// Post: idx++
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction(
			wideCount
				? { op: "i64.const", value: 1n }
				: { op: "i32.const", value: 1 },
		);
		this.pushInstruction(`${cWType}.add`);
		this.pushInstruction({ op: "local.set", index: idxTmp });

		// Loop back
		this.pushInstruction({ op: "br", depth: 0 });

		// End loop
		this.pushInstruction("end");

		// End break
		this.pushInstruction("end");

		this.releaseTemp(idxTmp, cWType);
		this.releaseTemp(limitTmp, cWType);
	}

	// Range over a string by UTF-16 code point.
	_emitRangeStringForStmt(stmt, iterExpr, lhs, isAssign) {
		const strTmp = this.acquireTemp("externref");
		this.emitExpr(iterExpr, "externref");
		this.pushInstruction({ op: "local.set", index: strTmp });

		const lenTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "local.get", index: strTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStringLenImportIndex(),
		});
		this.pushInstruction({ op: "local.set", index: lenTmp });

		const idxTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: idxTmp });

		let idxLocalInfo = null;
		if (lhs[0] && lhs[0].name !== "_") {
			if (!isAssign) {
				const lIdx = this._allocRangeVar(lhs[0].name, "i64", {
					kind: "basic",
					name: "int",
				});
				idxLocalInfo = { index: lIdx, type: "i64" };
			} else {
				idxLocalInfo =
					this.resolveLocal(lhs[0]) ?? this.mod.resolveGlobal(lhs[0].name);
			}
		}

		let valLocalInfo = null;
		if (lhs[1] && lhs[1].name !== "_") {
			if (!isAssign) {
				const lIdx = this._allocRangeVar(lhs[1].name, "i32", {
					kind: "basic",
					name: "rune",
				});
				valLocalInfo = { index: lIdx, type: "i32" };
			} else {
				valLocalInfo =
					this.resolveLocal(lhs[1]) ?? this.mod.resolveGlobal(lhs[1].name);
			}
		}

		// Outer block for break
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		// Middle loop
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushControl("loop", stmt.label);

		// Condition: idx >= len -> break
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction("i32.ge_s");
		const breakDepth = this.resolveBranchDepth(stmt.label, false);
		this.pushInstruction({ op: "br_if", depth: breakDepth });

		// Inner block for continue
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("continue", stmt.label);

		const runeTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "local.get", index: strTmp });
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStringCodePointAtImportIndex(),
		});
		this.pushInstruction({ op: "local.set", index: runeTmp });

		// Assign index variable
		if (idxLocalInfo) {
			this._emitRangeAssignStore(
				lhs[0],
				idxLocalInfo,
				() => {
					this.pushInstruction({ op: "local.get", index: idxTmp });
					this.pushInstruction("i64.extend_i32_s");
				},
				{ kind: "basic", name: "int" },
			);
		}

		// Assign rune variable
		if (valLocalInfo) {
			const name = lhs[1];
			const wType = this._rangeStoreWType(name, valLocalInfo);
			this._emitRangeAssignStore(
				name,
				valLocalInfo,
				(want = wType) => {
					this.pushInstruction({ op: "local.get", index: runeTmp });
					if (want === "i64") this.pushInstruction("i64.extend_i32_u");
				},
				{ kind: "basic", name: "int32" },
			);
		}

		// Body
		const bodyBlock = stmt.body ?? stmt.block;
		if (bodyBlock) {
			this._emitRangeBoxes();
			this.emitBlock(bodyBlock);
		}

		// End continue block
		this.pushInstruction("end");

		// Advance idxTmp: idx += (rune > 0xffff ? 2 : 1)
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "local.get", index: runeTmp });
		this.pushInstruction({ op: "i32.const", value: 65535 });
		this.pushInstruction("i32.gt_u");
		this.pushInstruction({ op: "if", blockType: "i32" });
		this.pushInstruction({ op: "i32.const", value: 2 });
		this.pushInstruction("else");
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction("end");
		this.pushInstruction("i32.add");
		this.pushInstruction({ op: "local.set", index: idxTmp });

		// Repeat loop
		this.pushInstruction({ op: "br", depth: 0 });

		// End loop
		this.pushInstruction("end");

		// End break block
		this.pushInstruction("end");

		this.releaseTemp(runeTmp, "i32");
		this.releaseTemp(idxTmp, "i32");
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(strTmp, "externref");
	}

	// Range over a map in insertion order.
	_emitRangeMapForStmt(stmt, iterExpr, iterType, lhs, isAssign) {
		const { keyType, valType } = getMapKeyValTypes(iterType, this.mod.checker);
		const mapInfo = this.mod.getMapType(keyType, valType);

		const mapTmp = this.acquireTemp(mapInfo.wType);
		this.emitExpr(iterExpr, mapInfo.wType);
		this.pushInstruction({ op: "local.set", index: mapTmp });

		// Outer block for break
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		// If map is nil: break immediately
		this.pushInstruction({ op: "local.get", index: mapTmp });
		this.pushInstruction("ref.is_null");
		const earlyBreakDepth = this.resolveBranchDepth(stmt.label, false);
		this.pushInstruction({ op: "br_if", depth: earlyBreakDepth });

		const currIdxTmp = this.acquireTemp("i32");
		const nextIdxTmp = this.acquireTemp("i32");
		const entryTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: mapInfo.entryTypeIndex,
		});

		// currIdx = map.head (field 5)
		this.pushInstruction({ op: "local.get", index: mapTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: mapInfo.typeIndex,
			fieldIndex: 5,
		});
		this.pushInstruction({ op: "local.set", index: currIdxTmp });

		let keyLocalInfo = null;
		if (lhs[0] && lhs[0].name !== "_") {
			if (!isAssign) {
				const lIdx = this._allocRangeVar(
					lhs[0].name,
					mapInfo.keyWType,
					keyType,
				);
				keyLocalInfo = { index: lIdx, type: mapInfo.keyWType };
			} else {
				keyLocalInfo =
					this.resolveLocal(lhs[0]) ?? this.mod.resolveGlobal(lhs[0].name);
			}
		}

		let valLocalInfo = null;
		if (lhs[1] && lhs[1].name !== "_") {
			if (!isAssign) {
				const lIdx = this._allocRangeVar(
					lhs[1].name,
					mapInfo.valWType,
					valType,
				);
				valLocalInfo = { index: lIdx, type: mapInfo.valWType };
			} else {
				valLocalInfo =
					this.resolveLocal(lhs[1]) ?? this.mod.resolveGlobal(lhs[1].name);
			}
		}

		// Loop block
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushControl("loop", stmt.label);

		// Condition: currIdx == -1 -> break
		this.pushInstruction({ op: "local.get", index: currIdxTmp });
		this.pushInstruction({ op: "i32.const", value: -1 });
		this.pushInstruction("i32.eq");
		const breakDepth = this.resolveBranchDepth(stmt.label, false);
		this.pushInstruction({ op: "br_if", depth: breakDepth });

		// entry = map.entries[currIdx]
		this.pushInstruction({ op: "local.get", index: mapTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: mapInfo.typeIndex,
			fieldIndex: 1,
		});
		this.pushInstruction({ op: "local.get", index: currIdxTmp });
		this.pushInstruction({
			op: "array.get",
			typeIndex: mapInfo.entriesTypeIndex,
		});
		this.pushInstruction({ op: "local.set", index: entryTmp });

		// nextIdx = entry.order_next (field 4)
		this.pushInstruction({ op: "local.get", index: entryTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: mapInfo.entryTypeIndex,
			fieldIndex: 4,
		});
		this.pushInstruction({ op: "local.set", index: nextIdxTmp });

		// If entry.active == 0 (field 5): currIdx = nextIdx; br 0 (continue next iteration)
		this.pushInstruction({ op: "local.get", index: entryTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: mapInfo.entryTypeIndex,
			fieldIndex: 5,
		});
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction("i32.eq");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: nextIdxTmp });
		this.pushInstruction({ op: "local.set", index: currIdxTmp });
		this.pushInstruction({ op: "br", depth: 1 });
		this.pushInstruction("end");

		// Inner block for continue
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("continue", stmt.label);

		// Assign key variable
		if (keyLocalInfo) {
			this._emitRangeAssignStore(
				lhs[0],
				keyLocalInfo,
				() => {
					this.pushInstruction({ op: "local.get", index: entryTmp });
					this.pushInstruction({
						op: "struct.get",
						typeIndex: mapInfo.entryTypeIndex,
						fieldIndex: 0,
					});
					this._emitCopyMapEntry(keyType, mapInfo.keyWType);
				},
				keyType,
				isAssign,
			);
		}

		// Assign val variable
		if (valLocalInfo) {
			this._emitRangeAssignStore(
				lhs[1],
				valLocalInfo,
				() => {
					this.pushInstruction({ op: "local.get", index: entryTmp });
					this.pushInstruction({
						op: "struct.get",
						typeIndex: mapInfo.entryTypeIndex,
						fieldIndex: 1,
					});
					this._emitCopyMapEntry(valType, mapInfo.valWType);
				},
				valType,
				isAssign,
			);
		}

		// Body
		const bodyBlock = stmt.body ?? stmt.block;
		if (bodyBlock) {
			this._emitRangeBoxes();
			this.emitBlock(bodyBlock);
		}

		// End continue block
		this.pushInstruction("end");

		// Advance: currIdx = nextIdx
		this.pushInstruction({ op: "local.get", index: nextIdxTmp });
		this.pushInstruction({ op: "local.set", index: currIdxTmp });

		// Loop back
		this.pushInstruction({ op: "br", depth: 0 });

		// End loop
		this.pushInstruction("end");

		// End break
		this.pushInstruction("end");

		this.releaseTemp(entryTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: mapInfo.entryTypeIndex,
		});
		this.releaseTemp(nextIdxTmp, "i32");
		this.releaseTemp(currIdxTmp, "i32");
		this.releaseTemp(mapTmp, mapInfo.wType);
	}

	// Evaluate the sliced/array range expression once into arr/off/len temps.
	_emitRangeSeqSource(
		iterExpr,
		iterType,
		{
			isSlice,
			isPtrToArr,
			sliceInfo,
			arrWType,
			hasVal,
			arrTmp,
			offTmp,
			lenTmp,
		},
	) {
		if (isSlice) {
			const sliceWType = {
				kind: "ref",
				nullable: true,
				typeIndex: sliceInfo.typeIndex,
			};
			const sliceTmp = this.acquireTemp(sliceWType);
			this.emitExpr(iterExpr, sliceWType);
			this.pushInstruction({ op: "local.set", index: sliceTmp });

			if (hasVal) {
				this._emitSliceUnpack(sliceTmp, sliceInfo, {
					arr: arrTmp,
					off: offTmp,
					len: lenTmp,
				});
			} else {
				this._emitSliceUnpack(sliceTmp, sliceInfo, {
					len: lenTmp,
				});
			}
			this.releaseTemp(sliceTmp, sliceWType);
		} else if (
			!hasVal &&
			(!hasCallOrReceive(iterExpr) || iterExpr._implicitDeref)
		) {
			// Ranging over an array for its indexes only does not evaluate it
			// (`range p` on a nil array pointer is valid): the length is the
			// type's.  Through a pointer (`range f()`) only the pointer is
			// evaluated, for its effects.
			if (hasCallOrReceive(iterExpr)) {
				this.emitExpr(iterExpr.operand);
				this.pushInstruction("drop");
			}
			this.pushInstruction({
				op: "i32.const",
				value: this._getArraySize(isPtrToArr ? iterType.base : iterType),
			});
			this.pushInstruction({ op: "local.set", index: lenTmp });
		} else {
			this.emitExpr(iterExpr, arrWType);
			// Go ranges over a copy of an array (the range expression is
			// evaluated once), so body writes to the array do not reach `v`.
			// Through a pointer (`range p`, the checker's implicit `*p`) the
			// pointee itself is read live.
			if (hasVal && !isPtrToArr && !iterExpr._implicitDeref)
				this._emitCopyIfValue(iterExpr, iterType, arrWType);
			if (hasVal) {
				this.pushInstruction({ op: "local.set", index: arrTmp });
				this.pushInstruction({ op: "i32.const", value: 0 });
				this.pushInstruction({ op: "local.set", index: offTmp });
				this.pushInstruction({ op: "local.get", index: arrTmp });
			}
			this.pushInstruction("array.len");
			this.pushInstruction({ op: "local.set", index: lenTmp });
		}
	}

	// Range over a slice, array or pointer to array.
	_emitRangeSeqForStmt(stmt, iterExpr, iterType, lhs, isAssign) {
		const isSlice = isSliceType(iterType, this.mod.checker);
		const isPtrToArr =
			iterType?.kind === "pointer" &&
			isArrayType(iterType.base, this.mod.checker);

		const elemGoType = this._getArrayElemType(
			isPtrToArr ? iterType.base : iterType,
		);
		const arrInfo = this.mod.getArrayType(elemGoType);
		const sliceInfo = isSlice ? this.mod.getSliceType(elemGoType) : null;

		const arrWType = {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		};
		const hasVal = Boolean(lhs[1] && lhs[1].name !== "_");
		const arrTmp = hasVal ? this.acquireTemp(arrWType) : null;
		const offTmp = hasVal ? this.acquireTemp("i32") : null;
		const lenTmp = this.acquireTemp("i32");

		this._emitRangeSeqSource(iterExpr, iterType, {
			isSlice,
			isPtrToArr,
			sliceInfo,
			arrWType,
			hasVal,
			arrTmp,
			offTmp,
			lenTmp,
		});

		const idxTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: idxTmp });

		let idxLocalInfo = null;
		if (lhs[0] && lhs[0].name !== "_") {
			if (!isAssign) {
				const bodyBlock = stmt.body ?? stmt.block;
				const isNonEscaping =
					!this.mutatedCaptures?.has(lhs[0].name) &&
					!this.capturedNames?.includes(lhs[0].name) &&
					!this._varMutatesOrEscapes(bodyBlock, lhs[0].name);
				const wType = isNonEscaping ? "i32" : "i64";
				const lIdx = this._allocRangeVar(lhs[0].name, wType, {
					kind: "basic",
					name: "int",
				});
				idxLocalInfo = { index: lIdx, type: wType };
			} else {
				idxLocalInfo =
					this.resolveLocal(lhs[0]) ?? this.mod.resolveGlobal(lhs[0].name);
			}
		}

		let valLocalInfo = null;
		if (lhs[1] && lhs[1].name !== "_") {
			if (!isAssign) {
				const lIdx = this._allocRangeVar(
					lhs[1].name,
					arrInfo.elemWType,
					elemGoType,
				);
				valLocalInfo = { index: lIdx, type: arrInfo.elemWType };
			} else {
				valLocalInfo =
					this.resolveLocal(lhs[1]) ?? this.mod.resolveGlobal(lhs[1].name);
			}
		}

		// Outer block for break
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		// Middle loop
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushControl("loop", stmt.label);

		// Condition: idx >= len -> break
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction("i32.ge_s");
		const breakDepth = this.resolveBranchDepth(stmt.label, false);
		this.pushInstruction({ op: "br_if", depth: breakDepth });

		// Inner block for continue
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("continue", stmt.label);

		// Assign idx
		if (idxLocalInfo) {
			const name = lhs[0];
			const wType = this._rangeStoreWType(name, idxLocalInfo);
			this._emitRangeAssignStore(
				name,
				idxLocalInfo,
				(want = wType) => {
					this.pushInstruction({ op: "local.get", index: idxTmp });
					if (want === "i64") this.pushInstruction("i64.extend_i32_s");
				},
				{ kind: "basic", name: "int" },
			);
		}

		// Assign val
		if (valLocalInfo) {
			this._emitRangeAssignStore(
				lhs[1],
				valLocalInfo,
				() => {
					this.pushInstruction({ op: "local.get", index: arrTmp });
					this.pushInstruction({ op: "local.get", index: offTmp });
					this.pushInstruction({ op: "local.get", index: idxTmp });
					this.pushInstruction("i32.add");
					this.pushInstruction({
						op: "array.get",
						typeIndex: arrInfo.typeIndex,
					});
					if (
						isStructType(elemGoType, this.mod.checker, this.mod) &&
						!isPointerToStruct(elemGoType, this.mod.checker, this.mod)
					) {
						const sInfo = this._resolveStructInfo({ _type: elemGoType });
						if (sInfo) {
							this.emitCloneStruct(sInfo, arrInfo.elemWType);
						}
					} else if (
						elemGoType?.kind !== "pointer" &&
						isArrayType(elemGoType, this.mod.checker)
					) {
						this.emitCopyArray(elemGoType);
					}
				},
				elemGoType,
				isAssign,
			);
		}

		// Body
		const bodyBlock = stmt.body ?? stmt.block;
		if (bodyBlock) {
			this._emitRangeBoxes();
			this.emitBlock(bodyBlock);
		}

		// End continue
		this.pushInstruction("end");

		// Post: idx++
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction("i32.add");
		this.pushInstruction({ op: "local.set", index: idxTmp });

		// Loop back
		this.pushInstruction({ op: "br", depth: 0 });

		// End loop
		this.pushInstruction("end");

		// End break
		this.pushInstruction("end");

		this.releaseTemp(idxTmp, "i32");
		this.releaseTemp(lenTmp, "i32");
		if (offTmp !== null) this.releaseTemp(offTmp, "i32");
		if (arrTmp !== null) this.releaseTemp(arrTmp, arrWType);
	}

	_initIterState(stmt) {
		if (!stmt._iterStateName) return;
		let stateLoc = this.resolveLocal(stmt._iterStateName);
		if (!stateLoc) {
			this.allocLocal(stmt._iterStateName, "i64", {
				kind: "basic",
				name: "int",
			});
			stateLoc = this.resolveLocal(stmt._iterStateName);
		}
		if (stateLoc?.isBoxed) {
			this.pushInstruction({ op: "i64.const", value: 0n });
			this.pushInstruction({
				op: "struct.new",
				typeIndex: stateLoc.boxInfo.typeIndex,
			});
			this.pushInstruction({ op: "local.set", index: stateLoc.index });
		}
	}

	_emitIteratorRange(stmt, rangeExpr) {
		const funcLit = getOrCreateIteratorFuncLit(stmt);
		const iterExpr = rangeExpr.expr;
		const iterType = this._resolveExprGoType(iterExpr) ?? iterExpr._type;
		const iterInfo = this.mod.getClosureType(iterType);
		const iterWType = {
			kind: "ref",
			nullable: true,
			typeIndex: iterInfo.typeIndex,
		};

		this._initIterState(stmt);

		const iterTmp = this.acquireTemp(iterWType);
		this.emitExpr(iterExpr, iterWType);
		this.pushInstruction({ op: "local.set", index: iterTmp });

		const yieldClosureInfo = this.mod.getClosureType(funcLit._type ?? funcLit);
		const yieldClosureWType = {
			kind: "ref",
			nullable: true,
			typeIndex: yieldClosureInfo.typeIndex,
		};
		const yieldTmp = this.acquireTemp(yieldClosureWType);
		this.emitFuncLit(funcLit);
		this.pushInstruction({ op: "local.set", index: yieldTmp });

		// Outer block for break
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		// Push env of iterTmp (param 0)
		this.pushInstruction({ op: "local.get", index: iterTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: iterInfo.typeIndex,
			fieldIndex: 1,
		});

		// Push yield callback closure (param 1)
		this.pushInstruction({ op: "local.get", index: yieldTmp });

		// Push funcref of iterTmp
		this.pushInstruction({ op: "local.get", index: iterTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: iterInfo.typeIndex,
			fieldIndex: 0,
		});

		// Call iterator via call_ref
		this.pushInstruction({
			op: "call_ref",
			typeIndex: iterInfo.funcTypeIndex,
		});

		// If iterator returned any values, drop them
		for (let i = 0; i < (iterInfo.returnWTypes?.length ?? 0); i++) {
			this.pushInstruction("drop");
		}

		this.pushInstruction("end");

		this.releaseTemp(yieldTmp, yieldClosureWType);
		this.releaseTemp(iterTmp, iterWType);

		this._emitIteratorUnwind(stmt);
	}

	emitForStmt(stmt) {
		if (isIteratorRangeFor(stmt)) {
			const rangeExpr =
				stmt.cond?.kind === "RangeExpr" ? stmt.cond : stmt.init.rhs[0];
			this._emitIteratorRange(stmt, rangeExpr);
			return;
		}
		if (isRangeFor(stmt) || stmt.cond?.kind === "RangeExpr") {
			this.emitRangeForStmt(stmt);
			return;
		}

		const iv = this._detectInductionVar(stmt);
		let prevLocal = null;
		let ivLocalInfo = null;

		if (iv) {
			prevLocal = this.locals.get(iv.name);
			const lIdx = this.allocLocal(
				iv.name,
				"i32",
				{ kind: "basic", name: "int" },
				false,
			);
			ivLocalInfo = this.locals.get(iv.name);
			ivLocalInfo.isInductionVar = true;
			this.emitExpr(iv.initExpr, "i32");
			this.pushInstruction({ op: "local.set", index: lIdx });
		} else if (stmt.init) {
			this.emitStmt(stmt.init);
		}

		// Outer block for break
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		// Middle loop for repeating iterations
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushControl("loop", stmt.label);

		if (stmt.cond) {
			this.emitExpr(stmt.cond, "i32");
			this.pushInstruction("i32.eqz");
			const breakDepth = this.resolveBranchDepth(stmt.label, false);
			this.pushInstruction({ op: "br_if", depth: breakDepth });
		}

		// Inner block for continue
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("continue", stmt.label);

		// The body is its own scope: `i := i` must not rebind the loop
		// variable that the post statement increments.
		const bodyBlock = stmt.body ?? stmt.block;
		if (bodyBlock) {
			const outer = new Map(this.locals);
			try {
				this.emitBlock(bodyBlock);
			} finally {
				this.locals = outer;
			}
		}

		// End inner continue block
		this.pushInstruction("end");

		this._emitPerIterationBoxes(stmt);

		if (iv) {
			this.pushInstruction({ op: "local.get", index: ivLocalInfo.index });
			this.pushInstruction({ op: "i32.const", value: iv.step });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "local.set", index: ivLocalInfo.index });
		} else if (stmt.post) {
			// A post assignment reads plain-variable target operands after
			// its right-hand calls.
			const outer = this._inForPost;
			this._inForPost = true;
			this.emitStmt(stmt.post);
			this._inForPost = outer;
		}

		// Repeat loop: branch back to loop block
		this.pushInstruction({ op: "br", depth: 0 });

		// End loop
		this.pushInstruction("end");

		// End outer break block
		this.pushInstruction("end");

		if (iv) {
			if (prevLocal) {
				this.locals.set(iv.name, prevLocal);
			} else {
				this.locals.delete(iv.name);
			}
		}
	}

	// Go 1.22 per-iteration loop variables.  For each three-clause `for`
	// variable that a closure in this loop captures, give the next iteration a
	// fresh copy before the post statement: closures created in this
	// iteration keep their own variable, the post statement (and the next
	// iteration) work on the new one, which starts from the current value.
	// A boxed scalar gets a new box; a value struct or array (a ref) is also
	// cloned.  Uncaptured variables stay plain locals with no allocation.
	_emitPerIterationBoxes(stmt) {
		for (const name of loopVarsCapturedInLoop(stmt)) {
			const info = this.locals.get(name);
			if (!info) continue;
			const goType = info.goType;
			const cloneValue = (wType) => {
				if (goType?.kind === "pointer") return;
				if (isArrayType(goType, this.mod.checker)) {
					this.emitCopyArray(goType);
				} else if (isStructType(goType, this.mod.checker, this.mod)) {
					const sInfo = this._resolveStructInfo({ _type: goType });
					if (sInfo) this.emitCloneStruct(sInfo, wType);
				}
			};
			this.pushInstruction({ op: "local.get", index: info.index });
			if (info.isBoxed) {
				this.pushInstruction({
					op: "struct.get",
					typeIndex: info.boxInfo.typeIndex,
					fieldIndex: 0,
				});
				cloneValue(info.boxInfo.wType);
				this.pushInstruction({
					op: "struct.new",
					typeIndex: info.boxInfo.typeIndex,
				});
			} else {
				cloneValue(info.type);
			}
			this.pushInstruction({ op: "local.set", index: info.index });
		}
	}

	_detectInductionVar(stmt) {
		if (stmt.init?.kind !== "DefineStmt") return null;
		const lhs = stmt.init.lhs ?? [];
		if (lhs.length !== 1 || lhs[0].kind !== "Ident") return null;
		const varName = lhs[0].name;
		if (!varName || varName === "_") return null;

		const rhs = stmt.init.rhs ?? [];
		if (rhs.length !== 1) return null;
		const initRhs = rhs[0];

		// Initial value must be a non-negative integer literal < 2^31 or i32 expr
		let initOk = false;
		if (initRhs.kind === "BasicLit" && initRhs.litKind === "INT") {
			const val = BigInt(initRhs.value);
			if (val >= 0n && val < 2147483648n) initOk = true;
		} else if (this.toWasmType(initRhs._type) === "i32") {
			initOk = true;
		}
		if (!initOk) return null;

		// Post statement must increment varName by a constant > 0
		let step = null;
		if (stmt.post) {
			if (
				stmt.post.kind === "IncDecStmt" &&
				stmt.post.expr?.kind === "Ident" &&
				stmt.post.expr.name === varName &&
				stmt.post.op === "++"
			) {
				step = 1;
			} else if (
				stmt.post.kind === "CompoundAssignStmt" &&
				stmt.post.lhs?.length === 1 &&
				stmt.post.lhs[0].kind === "Ident" &&
				stmt.post.lhs[0].name === varName &&
				stmt.post.op === "+=" &&
				stmt.post.rhs?.length === 1 &&
				stmt.post.rhs[0].kind === "BasicLit" &&
				stmt.post.rhs[0].litKind === "INT"
			) {
				const sVal = BigInt(stmt.post.rhs[0].value);
				if (sVal > 0n && sVal < 2147483648n) step = Number(sVal);
			}
		}
		if (step === null) return null;

		// Condition must bound varName (< bound or <= bound) where bound < 2^31
		const boundNode = this._findInductionBound(stmt.cond, varName);
		if (!boundNode) return null;
		// The last `i += step` must not wrap i32: i can reach bound + step - 1.
		if (
			boundNode.kind === "BasicLit" &&
			BigInt(boundNode.value) + BigInt(step) > 2147483647n
		) {
			return null;
		}

		// Check escaping and mutation in body
		if (this.mutatedCaptures?.has(varName)) return null;
		if (this.capturedNames?.includes(varName)) return null;

		const bodyBlock = stmt.body ?? stmt.block;
		if (bodyBlock && this._varMutatesOrEscapes(bodyBlock, varName)) {
			return null;
		}

		return { name: varName, initExpr: initRhs, step };
	}

	_findInductionBound(cond, varName) {
		if (!cond) return null;
		if (cond.kind === "BinaryExpr") {
			if (
				(cond.op === "<" || cond.op === "<=") &&
				cond.left?.kind === "Ident" &&
				cond.left.name === varName
			) {
				const right = cond.right;
				if (
					right?.kind === "CallExpr" &&
					(right._builtinName === "len" || right._builtinName === "cap")
				) {
					return right;
				}
				if (right?.kind === "BasicLit" && right.litKind === "INT") {
					const val = BigInt(right.value);
					if (val >= 0n && val < 2147483648n) return right;
					return null;
				}
				if (this.toWasmType(right?._type) === "i32") {
					return right;
				}
				return null;
			}
			if (cond.op === "&&") {
				return (
					this._findInductionBound(cond.left, varName) ??
					this._findInductionBound(cond.right, varName)
				);
			}
		}
		return null;
	}

	_varMutatesOrEscapes(node, varName) {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node)) {
			return node.some((item) => this._varMutatesOrEscapes(item, varName));
		}
		if (
			node.kind === "UnaryExpr" &&
			node.op === "&" &&
			node.operand?.kind === "Ident" &&
			node.operand.name === varName
		) {
			return true;
		}
		if (node.kind === "FuncLit") {
			if (this._findIdentInAST(node, varName)) return true;
		}
		if (node.kind === "AssignStmt" || node.kind === "CompoundAssignStmt") {
			const lhs = node.lhs ?? [];
			for (const l of lhs) {
				if (l.kind === "Ident" && l.name === varName) return true;
			}
		}
		if (node.kind === "IncDecStmt") {
			if (node.expr?.kind === "Ident" && node.expr.name === varName)
				return true;
		}
		if (node.kind === "DefineStmt") {
			const lhs = node.lhs ?? [];
			for (const l of lhs) {
				if (l.kind === "Ident" && l.name === varName) return true;
			}
		}
		for (const key of Object.keys(node)) {
			if (key.startsWith("_")) continue;
			if (this._varMutatesOrEscapes(node[key], varName)) return true;
		}
		return false;
	}

	_findIdentInAST(node, name) {
		if (!node || typeof node !== "object") return false;
		if (Array.isArray(node)) {
			return node.some((item) => this._findIdentInAST(item, name));
		}
		if (node.kind === "Ident" && node.name === name) return true;
		for (const key of Object.keys(node)) {
			if (key.startsWith("_")) continue;
			if (this._findIdentInAST(node[key], name)) return true;
		}
		return false;
	}

	// Each case clause is its own scope: a name declared in one clause must not
	// stay visible in the clauses after it.
	_emitClauseBody(stmts) {
		const outer = new Map(this.locals);
		try {
			for (const s of stmts ?? []) this.emitStmt(s);
		} finally {
			this.locals = outer;
		}
	}

	// A switch with `fallthrough` dispatches to one block per clause, in source
	// order, so a clause that falls through simply runs into the next body.
	_emitFallthroughSwitch(stmt) {
		const getCaseVals = (c) => c.list ?? c.values ?? [];
		const cases = stmt.cases ?? [];
		const n = cases.length;
		const isFall = (s) =>
			s?.kind === "BranchStmt" && s.keyword === "fallthrough";

		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);
		if (stmt.init) this.emitStmt(stmt.init);

		let tagGoType = null;
		let tagWType = null;
		let tagTmp = -1;
		if (stmt.tag) {
			tagGoType = stmt.tag._type ?? this._resolveExprGoType(stmt.tag);
			tagWType = this.toWasmType(tagGoType);
			tagTmp = this.acquireTemp(tagWType);
			this.emitExpr(stmt.tag, tagWType);
			this.pushInstruction({ op: "local.set", index: tagTmp });
		}
		for (let i = 0; i < n; i++) {
			this.pushInstruction({ op: "block", blockType: "void" });
		}
		let defaultIdx = -1;
		for (let i = 0; i < n; i++) {
			const vals = getCaseVals(cases[i]);
			if (vals.length === 0) {
				defaultIdx = i;
				continue;
			}
			this._emitCaseListMatch(stmt, vals, tagTmp, tagWType, tagGoType);
			// The innermost block ends the first clause, so clause i is depth i.
			this.pushInstruction({ op: "br_if", depth: i });
		}
		this.pushInstruction({ op: "br", depth: defaultIdx >= 0 ? defaultIdx : n });
		if (stmt.tag) this.releaseTemp(tagTmp, tagWType);

		for (let i = 0; i < n; i++) {
			this.pushInstruction("end");
			const body = cases[i].stmts ?? [];
			const falls = isFall(body[body.length - 1]);
			this._emitClauseBody(falls ? body.slice(0, -1) : body);
			if (!falls && i < n - 1) {
				this.pushInstruction({ op: "br", depth: n - 1 - i });
			}
		}
		this.pushInstruction("end");
	}

	// Leaves an i32 on the stack: whether any expression of a case list matches.
	// Later expressions are not evaluated once one matches, as in Go.
	_emitCaseListMatch(stmt, vals, tagTmp, tagWType, tagGoType) {
		for (let j = 0; j < vals.length; j++) {
			if (
				stmt.tag &&
				isInterfaceType(vals[j]._type, this.mod.checker) &&
				!isInterfaceType(tagGoType, this.mod.checker)
			) {
				// `case v:` with an interface `v` against a concrete tag compares
				// interface values: the tag is boxed, as in `tag == v`.
				const name = `__casetag$${this.tempCounter++}`;
				const idx = this.allocLocal(name, tagWType, tagGoType, true);
				this.pushInstruction({ op: "local.get", index: tagTmp });
				this.pushInstruction({ op: "local.set", index: idx });
				this.emitExpr(
					{ kind: "Ident", name, _type: tagGoType, _parTmp: true },
					"anyref",
				);
				this.locals.delete(name);
				this.emitExpr(vals[j], "anyref");
				this._emitAnyEq();
			} else if (stmt.tag) {
				this.pushInstruction({ op: "local.get", index: tagTmp });
				this.emitExpr(vals[j], tagWType);
				this._emitElemEq(tagGoType, tagWType);
			} else if (isInterfaceType(vals[j]._type, this.mod.checker)) {
				// `case v:` of a tagless switch is `true == v`.
				this.emitExpr(
					{ kind: "BasicLit", litKind: "BOOL", value: "true", _type: BOOL },
					"anyref",
				);
				this.emitExpr(vals[j], "anyref");
				this._emitAnyEq();
			} else {
				this.emitExpr(vals[j], "i32");
			}
			if (j < vals.length - 1) {
				this.pushInstruction({ op: "if", blockType: "i32" });
				this.pushInstruction({ op: "i32.const", value: 1 });
				this.pushInstruction("else");
			}
		}
		for (let j = 0; j < vals.length - 1; j++) this.pushInstruction("end");
	}

	emitSwitchStmt(stmt) {
		if (
			(stmt.cases ?? []).some((c) => {
				const b = c.stmts ?? [];
				return (
					b[b.length - 1]?.kind === "BranchStmt" &&
					b[b.length - 1].keyword === "fallthrough"
				);
			})
		) {
			this._emitFallthroughSwitch(stmt);
			return;
		}
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		if (stmt.init) this.emitStmt(stmt.init);

		const getCaseVals = (c) => c.list ?? c.values ?? [];
		const nonDefaultCases = (stmt.cases ?? []).filter(
			(c) => getCaseVals(c).length > 0,
		);
		const defaultCase = (stmt.cases ?? []).find(
			(c) => getCaseVals(c).length === 0,
		);

		let tagGoType = null;
		let tagWType = null;
		let tagTmp = -1;
		if (stmt.tag) {
			tagGoType = stmt.tag._type ?? this._resolveExprGoType(stmt.tag);
			tagWType = this.toWasmType(tagGoType);
			tagTmp = this.acquireTemp(tagWType);
			this.emitExpr(stmt.tag, tagWType);
			this.pushInstruction({ op: "local.set", index: tagTmp });
		}

		let ifCount = 0;
		for (const c of nonDefaultCases) {
			const vals = getCaseVals(c);
			this._emitCaseListMatch(stmt, vals, tagTmp, tagWType, tagGoType);
			this.pushInstruction({ op: "if", blockType: "void" });
			ifCount++;

			this._emitClauseBody(c.stmts);
			this.pushInstruction("else");
		}

		if (defaultCase) {
			this._emitClauseBody(defaultCase.stmts);
		}

		for (let i = 0; i < ifCount; i++) {
			this.pushInstruction("end");
		}
		if (stmt.tag) {
			this.releaseTemp(tagTmp, tagWType);
		}

		this.pushInstruction("end");
	}

	// Wraps the value on the stack in a box when the just-declared local `name`
	// is captured and mutated.
	_emitBoxIfCaptured(name) {
		const info = this.locals.get(name);
		if (info?.isBoxed)
			this.pushInstruction({
				op: "struct.new",
				typeIndex: info.boxInfo.typeIndex,
			});
	}

	emitTypeSwitchStmt(stmt) {
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);

		if (stmt.init) this.emitStmt(stmt.init);

		const prevAssignLocal = stmt.assign ? this.locals.get(stmt.assign) : null;

		const tswTmp = this.acquireTemp("anyref");
		this.emitExpr(stmt.expr, "anyref");
		this.pushInstruction({ op: "local.set", index: tswTmp });

		const getCaseTypes = (c) => c.types ?? c.list ?? [];

		const nonDefaultCases = (stmt.cases ?? []).filter(
			(c) => getCaseTypes(c).length > 0,
		);
		const defaultCase = (stmt.cases ?? []).find(
			(c) => getCaseTypes(c).length === 0,
		);

		let ifCount = 0;
		for (const c of nonDefaultCases) {
			const types = getCaseTypes(c);
			for (let i = 0; i < types.length; i++) {
				this.pushInstruction({ op: "local.get", index: tswTmp });
				this._emitTypeTest(types[i]._type ?? types[i]);
				if (i > 0) {
					this.pushInstruction("i32.or");
				}
			}
			this.pushInstruction({ op: "if", blockType: "void" });
			ifCount++;

			if (stmt.assign) {
				// `case nil` binds the switch expression's own (null) value.
				const isNilCase =
					types.length === 1 &&
					(types[0].name === "nil" || types[0]._type?.name === "nil");
				const targetGoType = isNilCase
					? (stmt.expr._type ?? { kind: "basic", name: "any" })
					: types.length === 1
						? (types[0]._type ?? this._resolveTestTarget(types[0]))
						: { kind: "basic", name: "any" };
				const targetWType = this.toWasmType(targetGoType);
				const assignLocal = this.allocLocal(
					stmt.assign,
					targetWType,
					targetGoType,
				);
				if (types.length === 1 && !isNilCase) {
					this.pushInstruction({ op: "local.get", index: tswTmp });
					this._emitTypeCast(targetGoType, targetWType);
					// The bound array is a copy of the boxed value.
					if (
						targetGoType?.kind !== "pointer" &&
						isArrayType(targetGoType, this.mod.checker)
					)
						this.emitCopyArray(targetGoType);
				} else {
					this.pushInstruction({ op: "local.get", index: tswTmp });
				}
				this._emitBoxIfCaptured(stmt.assign);
				this.pushInstruction({ op: "local.set", index: assignLocal });
			}

			this._emitClauseBody(c.stmts);

			this.pushInstruction("else");
		}

		if (defaultCase) {
			if (stmt.assign) {
				const assignLocal = this.allocLocal(stmt.assign, "anyref", {
					kind: "basic",
					name: "any",
				});
				this.pushInstruction({ op: "local.get", index: tswTmp });
				this._emitBoxIfCaptured(stmt.assign);
				this.pushInstruction({ op: "local.set", index: assignLocal });
			}
			this._emitClauseBody(defaultCase.stmts);
		}

		for (let i = 0; i < ifCount; i++) {
			this.pushInstruction("end");
		}

		this.releaseTemp(tswTmp, "anyref");

		if (prevAssignLocal) {
			this.locals.set(stmt.assign, prevAssignLocal);
		} else if (stmt.assign) {
			this.locals.delete(stmt.assign);
		}

		this.pushInstruction("end");
	}

	_propagateYieldExit(tag) {
		if (this.funcDecl._iterStateName) {
			const outerLoc = this.resolveLocal(this.funcDecl._iterStateName);
			if (outerLoc?.isBoxed) {
				this.pushInstruction({ op: "local.get", index: outerLoc.index });
				this.pushInstruction({ op: "i64.const", value: tag });
				this.pushInstruction({
					op: "struct.set",
					typeIndex: outerLoc.boxInfo.typeIndex,
					fieldIndex: 0,
				});
			}
		}
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "return" });
	}

	_unwindIteratorReturn() {
		if (this.funcDecl._isYieldClosure) {
			this._propagateYieldExit(2n);
			return;
		}
		if (this.hasDefer) {
			const depth = this.resolveBranchDepthToRole("runDefers");
			this.pushInstruction({ op: "br", depth });
			return;
		}
		for (const nr of this.namedReturnVars ?? []) {
			const loc = this.locals.get(nr.name);
			if (loc?.isBoxed) {
				this.pushInstruction({ op: "local.get", index: loc.index });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: loc.boxInfo.typeIndex,
					fieldIndex: 0,
				});
			} else if (loc) {
				this.pushInstruction({ op: "local.get", index: loc.index });
			}
		}
		this.pushInstruction({ op: "return" });
	}

	_unwindIteratorTargets(stmt, stateTmp, labelTargets) {
		for (const target of labelTargets) {
			this.pushInstruction({ op: "local.get", index: stateTmp });
			this.pushInstruction({ op: "i64.const", value: BigInt(target.tag) });
			this.pushInstruction("i64.eq");
			this.pushInstruction({ op: "if", blockType: "void" });
			if (target.role !== "break" || stmt.label !== target.label) {
				const isContinue = target.role === "continue";
				const inScope = this.controlStack.some(
					(c) => c.label === target.label && c.role === target.role,
				);
				if (
					!inScope &&
					isContinue &&
					this.funcDecl._isYieldClosure &&
					target.label === this.funcDecl._forStmt?.label
				) {
					// `continue L` where L labels the iterator loop whose body this
					// yield closure is: resume that iterator.
					this.pushInstruction({ op: "i32.const", value: 1 });
					this.pushInstruction({ op: "return" });
				} else if (!inScope && this.funcDecl._isYieldClosure) {
					this._propagateYieldExit(BigInt(target.tag));
				} else {
					const depth = this.resolveBranchDepth(target.label, isContinue);
					this.pushInstruction({ op: "br", depth });
				}
			}
			this.pushInstruction("end");
		}
	}

	_emitIteratorUnwind(stmt) {
		if (!stmt._iterStateName) return;
		const stateLoc = this.resolveLocal(stmt._iterStateName);
		if (!stateLoc?.isBoxed) return;

		const funcLit = getOrCreateIteratorFuncLit(stmt);
		const hasRet = hasReturnInBlock(funcLit?.body);
		const labelTargets = Array.from(
			this.rootFuncDecl?._labelTargets?.values() ?? [],
		);
		if (!hasRet && labelTargets.length === 0) return;

		const stateTmp = this.acquireTemp("i64");
		this.pushInstruction({ op: "local.get", index: stateLoc.index });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: stateLoc.boxInfo.typeIndex,
			fieldIndex: 0,
		});
		this.pushInstruction({ op: "local.set", index: stateTmp });

		if (hasRet) {
			this.pushInstruction({ op: "local.get", index: stateTmp });
			this.pushInstruction({ op: "i64.const", value: 2n });
			this.pushInstruction("i64.eq");
			this.pushInstruction({ op: "if", blockType: "void" });
			this._unwindIteratorReturn();
			this.pushInstruction("end");
		}

		this._unwindIteratorTargets(stmt, stateTmp, labelTargets);
		this.releaseTemp(stateTmp, "i64");
	}

	_tryEmitYieldBranch(stmt) {
		if (!this.funcDecl._isYieldClosure) return false;
		const isContinue = stmt.keyword === "continue";
		const targetRole = isContinue ? "continue" : "break";
		const hasInnerTarget = this.controlStack.some((c) =>
			stmt.label
				? c.label === stmt.label && c.role === targetRole
				: c.role === targetRole,
		);
		if (hasInnerTarget) return false;

		if (!stmt.label) {
			if (stmt.keyword === "break") {
				this._propagateYieldExit(1n);
				return true;
			}
			if (stmt.keyword === "continue") {
				this.pushInstruction({ op: "i32.const", value: 1 });
				this.pushInstruction({ op: "return" });
				return true;
			}
			return false;
		}

		if (
			stmt.keyword === "continue" &&
			stmt.label === this.funcDecl._forStmt?.label
		) {
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction({ op: "return" });
			return true;
		}

		const target = this._findLabelTarget(stmt.label, targetRole);
		const tag = target ? BigInt(target.tag) : 1n;
		this._propagateYieldExit(tag);
		return true;
	}

	_emitYieldReturn(stmt) {
		const values = stmt.values ?? [];
		const rawNamed =
			(this.funcDecl._enclosingFuncDecl ?? this.rootFuncDecl)?.returnType
				?._namedReturns ?? [];
		const rootNamed = rawNamed.map((r, i) => ({
			...r,
			name: namedReturnSlotName(r, i),
		}));
		if (values.length === 1 && rootNamed.length > 1) {
			this.emitExpr(values[0]);
			for (let i = rootNamed.length - 1; i >= 0; i--) {
				this._assignToNamedReturnVar(rootNamed[i]);
			}
		} else if (values.length > 0 && rootNamed.length > 0) {
			const temps = [];
			for (let i = 0; i < values.length; i++) {
				const val = values[i];
				const nr = rootNamed[i];
				const targetWType = this.toWasmType(nr?.type ?? val._type);
				this.emitExpr(val, targetWType);
				this._emitCopyReturnValue(val, targetWType);
				const tmp = this.acquireTemp(targetWType);
				this.pushInstruction({ op: "local.set", index: tmp });
				temps.push({ tmp, type: targetWType });
			}
			for (let i = 0; i < temps.length; i++) {
				this.pushInstruction({ op: "local.get", index: temps[i].tmp });
				this._assignToNamedReturnVar(rootNamed[i]);
				this.releaseTemp(temps[i].tmp, temps[i].type);
			}
		}

		if (this.funcDecl._iterStateName) {
			const stateLoc = this.resolveLocal(this.funcDecl._iterStateName);
			if (stateLoc?.isBoxed) {
				this.pushInstruction({ op: "local.get", index: stateLoc.index });
				this.pushInstruction({ op: "i64.const", value: 2n });
				this.pushInstruction({
					op: "struct.set",
					typeIndex: stateLoc.boxInfo.typeIndex,
					fieldIndex: 0,
				});
			}
		}
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "return" });
	}

	emitBranchStmt(stmt) {
		const alias = stmt.label && this._stackedLabelAlias(stmt.label);
		if (alias) stmt = { ...stmt, label: alias };
		if (this._tryEmitYieldBranch(stmt)) return;
		const isContinue = stmt.keyword === "continue";
		const depth = this.resolveBranchDepth(stmt.label, isContinue);
		this.pushInstruction({ op: "br", depth });
	}

	emitReturnStmt(stmt) {
		if (this.funcDecl._isYieldClosure) {
			this._emitYieldReturn(stmt);
			return;
		}
		const values = stmt.values ?? [];
		if (this.hasDefer) {
			if (this.namedReturnVars?.length > 0) {
				if (values.length === 0) {
					// Naked return: named return vars already hold their values
				} else if (values.length === 1 && this.namedReturnVars.length > 1) {
					// Multi-value call: leaves results on stack
					this.emitExpr(values[0]);
					for (let i = this.namedReturnVars.length - 1; i >= 0; i--) {
						this._assignToNamedReturnVar(this.namedReturnVars[i]);
					}
				} else {
					// Evaluate all values into temporary locals first
					const temps = [];
					for (let i = 0; i < values.length; i++) {
						const val = values[i];
						const targetWType = this.returnTypes[i] ?? null;
						this.emitExpr(val, targetWType);
						this._emitCopyReturnValue(val, targetWType);
						const tmp = this.acquireTemp(targetWType);
						this.pushInstruction({ op: "local.set", index: tmp });
						temps.push({ tmp, type: targetWType });
					}
					for (let i = 0; i < temps.length; i++) {
						this.pushInstruction({ op: "local.get", index: temps[i].tmp });
						this._assignToNamedReturnVar(this.namedReturnVars[i]);
						this.releaseTemp(temps[i].tmp, temps[i].type);
					}
				}
			} else if (this.returnTempLocals?.length > 0) {
				if (values.length === 1 && this.returnTempLocals.length > 1) {
					this.emitExpr(values[0]);
					for (let i = this.returnTempLocals.length - 1; i >= 0; i--) {
						this.pushInstruction({
							op: "local.set",
							index: this.returnTempLocals[i],
						});
					}
				} else {
					for (let i = 0; i < values.length; i++) {
						const val = values[i];
						const targetWType = this.returnTypes[i] ?? null;
						this.emitExpr(val, targetWType);
						this._emitCopyReturnValue(val, targetWType);
						this.pushInstruction({
							op: "local.set",
							index: this.returnTempLocals[i],
						});
					}
				}
			}
			const depth = this.resolveBranchDepthToRole("runDefers");
			this.pushInstruction({ op: "br", depth });
			return;
		}

		if (values.length === 0 && this.namedReturnVars?.length > 0) {
			for (const nr of this.namedReturnVars) {
				const loc = this.locals.get(nr.name);
				if (loc.isBoxed) {
					this.pushInstruction({ op: "local.get", index: loc.index });
					this.pushInstruction({
						op: "struct.get",
						typeIndex: loc.boxInfo.typeIndex,
						fieldIndex: 0,
					});
				} else {
					this.pushInstruction({ op: "local.get", index: loc.index });
				}
			}
			this.pushInstruction("return");
			return;
		}

		if (values.length === 1 && this.returnTypes.length > 1) {
			this.emitExpr(values[0]);
			this.pushInstruction("return");
			return;
		}

		for (let i = 0; i < values.length; i++) {
			const val = values[i];
			const targetWType = this.returnTypes[i] ?? null;
			this.emitExpr(val, targetWType);
			this._emitCopyReturnValue(val, targetWType);
		}
		this.pushInstruction("return");
	}

	// A value returned as an interface was copied when it was boxed; copying it
	// again by its own type would treat the box as the struct.
	_emitCopyReturnValue(val, targetWType) {
		if (targetWType === "anyref") return;
		this._emitCopyIfValue(val, val._type, targetWType);
	}

	_assignToNamedReturnVar(nr) {
		if (!nr?.name || nr.name === "_") {
			this.pushInstruction("drop");
			return;
		}
		const loc = this.locals.get(nr.name);
		if (!loc) {
			this.pushInstruction("drop");
			return;
		}
		if (loc.isBoxed) {
			const valTmp = this.acquireTemp(loc.boxInfo.wType);
			this.pushInstruction({ op: "local.set", index: valTmp });
			this.pushInstruction({ op: "local.get", index: loc.index });
			this.pushInstruction({ op: "local.get", index: valTmp });
			this.pushInstruction({
				op: "struct.set",
				typeIndex: loc.boxInfo.typeIndex,
				fieldIndex: 0,
			});
			this.releaseTemp(valTmp, loc.boxInfo.wType);
		} else {
			this.pushInstruction({ op: "local.set", index: loc.index });
		}
	}

	emitExprStmt(stmt) {
		this.emitExpr(stmt.expr);
		const goType = stmt.expr._type;
		if (!goType || goType.name === "void") return;
		if (goType.kind === "tuple" || goType.kind === "TupleType") {
			for (const _ of goType.types ?? []) {
				this.pushInstruction("drop");
			}
			return;
		}
		const wType = this.toWasmType(goType);
		if (wType) {
			this.pushInstruction("drop");
		}
	}
}
