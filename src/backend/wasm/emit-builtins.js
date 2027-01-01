// src/backend/wasm/emit-builtins.js
// FunctionEmitter mixin: panic/recover, Go builtins (len, append, make, …) and
// call expression dispatch (static, method, closure, package).

import { hasCallOrReceive } from "../../lower/walk.js";
import { printOperandForm } from "../../typechecker/print-operand.js";
import { ERROR, selectsField } from "../../typechecker/types.js";
import { goTypeName } from "../shared/fmt-types.js";
import { namedBase } from "../shared/named-underlying.js";
import {
	arrayGet,
	arraySet,
	block,
	br,
	brIf,
	call as callOp,
	callRef,
	gget,
	gset,
	i32c,
	iff,
	lget,
	loop,
	lset,
	ltee,
	refCast,
	refNull,
	refTest,
	structGet,
	structNew,
	structSet,
} from "./ir.js";
import { panicsWithNil } from "./prescan.js";
import {
	anonIfaceName,
	ERROR_STRUCT,
	getMapKeyValTypes,
	isArrayType,
	isComplex64,
	isFuncType,
	isMapType,
	isNonEmptyInterface,
	isScalarType,
	isSigned,
	isSliceType,
	isStringType,
	isStructType,
	isUnhashableGoType,
	PANIC_NIL_STRUCT,
	PANIC_NIL_TEXT,
	PANIC_NIL_TYPE_NAME,
	PANIC_STRINGER,
	PANIC_STRINGER_DISPATCH,
	printOperandKind,
	refType,
	toWasmType,
} from "./types.js";

export class BuiltinsEmitter {
	emitPanic(msg) {
		const strIdx = this.mod.internString(msg);
		const funcIdx = this.mod.getStringImportIndex();
		this.ops(i32c(strIdx), callOp(funcIdx));
		this.emitRuntimePanicThrow();
	}

	// Raises a Go runtime error from the externref message on the stack.  A
	// program that uses `error` recovers it as an `error` value (as Go's
	// `runtime.Error`); the host still reports the message text.
	emitRuntimePanicThrow() {
		if (!this.mod.hasErrorType) {
			this._emitTextPanic();
			return;
		}
		const msgTmp = this.acquireTemp("externref");
		this.ops(ltee(msgTmp), callOp(this.mod.resolveFuncIndex("__mk_error")));
		this.emitPanicThrow(msgTmp);
		this.releaseTemp(msgTmp, "externref");
	}

	// Consumes the anyref value on the stack, pushes a PanicNode, and raises the
	// panic via `env.panic` (with the externref message in `hostMsgTmp`, else
	// the value's text from `__panic_text`); `unreachable` tells the validator
	// control never returns.
	emitPanicThrow(hostMsgTmp = null) {
		const panicNodeTypeIndex = this.mod.getPanicNodeTypeIndex();
		const panicGlobal = this.mod.getPanicGlobalIndex();
		const tmpVal = this.acquireTemp("anyref");
		this.ops(
			lset(tmpVal),

			// Push PanicNode: (struct.new $PanicNode val (i32.const 0) (global.get panicGlobal))
			lget(tmpVal),
			i32c(0), // recovered = 0
			gget(panicGlobal), // prev
			structNew(panicNodeTypeIndex),
			gset(panicGlobal),

			// Prepare externref for env.panic
		);
		if (hostMsgTmp !== null) {
			this.pushInstruction({ op: "local.get", index: hostMsgTmp });
		} else {
			this.ops(lget(tmpVal), callOp(this.mod.resolveFuncIndex("__panic_text")));
		}
		this.ops(callOp(this.mod.getPanicImportIndex()), "unreachable");
		this.releaseTemp(tmpVal, "anyref");
	}

	_getSliceElemType(t) {
		if (!t) return null;
		if (t.elem) return t.elem;
		if (t.kind === "named")
			return this._getSliceElemType(namedBase(t, this.mod.checker));
		if (t.kind === "SliceType") return t.elem;
		if (t.kind === "TypeName" && this.mod.checker?.types?.has(t.name)) {
			return this._getSliceElemType(this.mod.checker.types.get(t.name));
		}
		return null;
	}

	// `len`/`cap` of an array or array pointer: the constant length.  An
	// operand containing a call or receive is still evaluated, and its value
	// (a nil array pointer included) is dropped without being dereferenced.
	_emitConstArrayLen(call, targetWasmType) {
		const arg = call.args[0];
		if (hasCallOrReceive(arg, this.info)) {
			this.emitExpr(
				arg,
				this.toWasmType(this.typeOf(arg) ?? this._resolveExprGoType(arg)),
			);
			this.pushInstruction("drop");
		}
		this.pushInstruction({
			op: "i32.const",
			value: this.info?.constLenOf(call),
		});
		if ((targetWasmType ?? "i64") === "i64")
			this.pushInstruction("i64.extend_i32_u");
	}

	// Emits the operand of `len` or `cap` for a slice or an array (or a
	// pointer to one) and leaves the slice field at `fieldIndex` on the stack
	// (2 = len, 3 = cap in the slice layout); arrays use `array.len` for both.
	// Returns false when argType is neither.
	_emitSeqLenCap(arg, argType, fieldIndex) {
		if (isSliceType(argType, this.mod.checker)) {
			const elemType = this._getSliceElemType(argType);
			const sliceInfo = this.mod.getSliceType(elemType);
			const sliceWType = refType(sliceInfo.typeIndex);
			this.emitExpr(arg, sliceWType);
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex,
			});
			return true;
		}
		if (
			isArrayType(argType, this.mod.checker) ||
			(argType?.kind === "pointer" &&
				isArrayType(argType.base, this.mod.checker))
		) {
			const elemType = this._getArrayElemType(argType?.base ?? argType);
			const arrInfo = this.mod.getArrayType(elemType);
			const arrWType = refType(arrInfo.typeIndex);
			this.emitExpr(arg, arrWType);
			this.pushInstruction("array.len");
			return true;
		}
		return false;
	}

	_emitBuiltinLen(call, targetWasmType) {
		const arg = call.args[0];
		const argType = this.typeOf(arg) ?? this._resolveExprGoType(arg);
		// `len` of an array (or a pointer to one) is a constant, and the
		// operand is not evaluated unless it contains a call or a receive.
		if (this.info?.constLenOf(call) != null) {
			this._emitConstArrayLen(call, targetWasmType);
			return;
		}
		if (this._sharedInfo(argType)) {
			this.emitSharedLen(arg, targetWasmType);
			return;
		}
		if (isMapType(argType, this.mod.checker)) {
			const { keyType, valType } = getMapKeyValTypes(argType, this.mod.checker);
			const mapInfo = this.mod.getMapType(keyType, valType);
			this.emitExpr(arg, mapInfo.wType);
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(mapInfo.lenFuncName),
			});
		} else if (!this._emitSeqLenCap(arg, argType, 2)) {
			if (isStringType(argType, this.mod.checker)) {
				this.emitExpr(arg, "externref");
				const lenIdx = this.mod.getStringLenImportIndex();
				this.pushInstruction({ op: "call", funcIndex: lenIdx });
			}
		}
		if ((targetWasmType ?? "i64") === "i64") {
			this.pushInstruction("i64.extend_i32_u");
		}
	}

	_emitBuiltinCap(call, targetWasmType) {
		const arg = call.args[0];
		const argType = this.typeOf(arg);
		if (this.info?.constLenOf(call) != null) {
			this._emitConstArrayLen(call, targetWasmType);
			return;
		}
		this._emitSeqLenCap(arg, argType, 3);
		if ((targetWasmType ?? "i64") === "i64") {
			this.pushInstruction("i64.extend_i32_u");
		}
	}

	_emitBuiltinMake(call) {
		const { args } = call;
		const typeArg = args[0];
		const targetMapType =
			this.typeOf(call) ??
			(typeArg.kind === "TypeExpr" ? typeArg.type : this.typeOf(typeArg)) ??
			typeArg;
		if (isMapType(targetMapType, this.mod.checker)) {
			const { keyType, valType } = getMapKeyValTypes(
				targetMapType,
				this.mod.checker,
			);
			const mapInfo = this.mod.getMapType(keyType, valType);
			if (args[1]) {
				const hintTmp = this.acquireTemp("i32");
				const hint = this._emitIndexExprToI32(args[1], hintTmp);
				if (hint.unproven) {
					// The hint only sizes the table: an unrepresentable one is no hint.
					this.ops(
						lget(hintTmp),
						i32c(0x3fffffff),
						"i32.gt_u",
						iff("void"),
						i32c(0),
						lset(hintTmp),
						"end",
					);
				}
				this.pushInstruction({ op: "local.get", index: hintTmp });
				this.releaseTemp(hintTmp, "i32");
			} else {
				this.pushInstruction({ op: "i32.const", value: 0 });
			}
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(mapInfo.makeFuncName),
			});
			return;
		}
		const elemGoType =
			this._getSliceElemType(this.typeOf(call)) ??
			this._getSliceElemType(
				typeArg.kind === "TypeExpr" ? typeArg.type : typeArg,
			) ??
			this._getSliceElemType(this.typeOf(typeArg));
		if (elemGoType) {
			const arrInfo = this.mod.getArrayType(elemGoType);
			const sliceInfo = this.mod.getSliceType(elemGoType);

			const lenTmp = this.acquireTemp("i32");
			const lenBound = this._emitIndexExprToI32(args[1], lenTmp);

			const capTmp = this.acquireTemp("i32");
			let capBound = null;
			if (args[2]) {
				capBound = this._emitIndexExprToI32(args[2], capTmp);
			} else {
				this.ops(lget(lenTmp), lset(capTmp));
			}

			// Go: a negative len is a len panic; otherwise cap < len is a cap panic.
			this.ops(lget(lenTmp), i32c(0), "i32.lt_s", iff("void"));
			this.emitPanic("runtime error: makeslice: len out of range");
			this.pushInstruction("end");
			// A size a 64-bit operand saturated (at or above 2^31 - 1) cannot be
			// allocated: a WasmGC array holds fewer elements.
			const unallocatable = (tmp, what) => {
				this.ops(lget(tmp), i32c(0x7fffffff), "i32.ge_s", iff("void"));
				this.emitPanic(`runtime error: makeslice: ${what} out of range`);
				this.pushInstruction("end");
			};
			if (!capBound && lenBound.unproven) unallocatable(lenTmp, "len");
			this.ops(lget(capTmp), lget(lenTmp), "i32.lt_s", iff("void"));
			this.emitPanic("runtime error: makeslice: cap out of range");
			this.pushInstruction("end");
			if (capBound?.unproven) unallocatable(capTmp, "cap");

			this._emitNewArray(elemGoType, arrInfo, () =>
				this.pushInstruction({ op: "local.get", index: capTmp }),
			);
			this.ops(
				i32c(0),
				lget(lenTmp),
				lget(capTmp),
				structNew(sliceInfo.typeIndex),
			);
			this.releaseTemp(capTmp, "i32");
			this.releaseTemp(lenTmp, "i32");
		}
	}

	_emitBuiltinNew(call) {
		const targetType =
			this.typeOf(call)?.base ??
			(call.args[0]?.kind === "TypeExpr"
				? call.args[0].type
				: this.typeOf(call.args[0])) ??
			call.args[0];
		if (isStructType(targetType, this.mod.checker, this.mod)) {
			let structInfo = this._resolveStructInfoFromType(targetType);
			if (!structInfo) {
				const typeName =
					targetType.kind === "named" ? targetType.name : targetType.name;
				if (typeName) structInfo = this.mod.getStructType(typeName);
			}
			if (!structInfo) {
				throw new Error(
					`Unknown struct in new: ${targetType.name ?? targetType}`,
				);
			}
			for (const f of structInfo.fields) {
				this.emitZeroValue(f.goType, f.wType);
			}
			this.pushInstruction({
				op: "struct.new",
				typeIndex: structInfo.typeIndex,
			});
			return;
		}
		if (isArrayType(targetType, this.mod.checker)) {
			const wType = this.toWasmType(targetType);
			this.emitZeroValue(targetType, wType);
			return;
		}
		const box = this.mod.getBoxType(targetType);
		const valWType = this.toWasmType(targetType);
		this.emitZeroValue(targetType, valWType);
		this.pushInstruction({
			op: "struct.new",
			typeIndex: box.typeIndex,
			typeName: box.name,
		});
	}

	// With `newLen` already computed: when it exceeds the old capacity, allocate
	// a doubled (min 2, at least newLen) backing array and copy the old elements
	// into it at offset 0; otherwise reuse the old array, offset and capacity.
	_emitGrowSlice({
		arrInfo,
		elemGoType,
		oldArrTmp,
		oldOffTmp,
		oldLenTmp,
		oldCapTmp,
		newArrTmp,
		newOffTmp,
		newLenTmp,
		newCapTmp,
	}) {
		this.ops(
			lget(newLenTmp),
			lget(oldCapTmp),
			"i32.gt_u",
			iff("void"),

			lget(oldCapTmp),
			i32c(1),
			"i32.shl",
			lset(newCapTmp),

			lget(newLenTmp),
			lget(newCapTmp),
			"i32.gt_u",
			iff("void"),
			lget(newLenTmp),
			lset(newCapTmp),
			"end",

			lget(newCapTmp),
			i32c(2),
			"i32.lt_u",
			iff("void"),
			i32c(2),
			lset(newCapTmp),
			"end",
		);
		this._emitNewArray(elemGoType, arrInfo, () =>
			this.pushInstruction({ op: "local.get", index: newCapTmp }),
		);
		this.ops(
			lset(newArrTmp),
			i32c(0),
			lset(newOffTmp),

			lget(oldLenTmp),
			i32c(0),
			"i32.gt_u",
			iff("void"),
			lget(newArrTmp),
			i32c(0),
			lget(oldArrTmp),
			lget(oldOffTmp),
			lget(oldLenTmp),
		);
		this._emitArrayCopy(arrInfo, elemGoType);
		this.ops(
			"end",

			"else",
			lget(oldArrTmp),
			lset(newArrTmp),
			lget(oldOffTmp),
			lset(newOffTmp),
			lget(oldCapTmp),
			lset(newCapTmp),
			"end",
		);
	}

	// The source operand of `append(b, x...)` and `copy(b, x)`: a string
	// (the only non-slice form Go allows) is converted to a fresh byte slice.
	_emitSliceOperand(node, elemGoType, sliceWType) {
		if (isStringType(this.typeOf(node), this.mod.checker)) {
			this.emitExpr(node, "externref");
			this._emitStringToByteSlice({ kind: "slice", elem: elemGoType });
			return;
		}
		this.emitExpr(node, sliceWType);
	}

	_emitBuiltinAppend(call) {
		const { args } = call;
		const sNode = args[0];
		const sliceGoType = this.typeOf(sNode) ?? this.typeOf(call);
		const elemGoType = this._getSliceElemType(sliceGoType);
		const sliceInfo = this.mod.getSliceType(elemGoType);
		const arrInfo = sliceInfo.arrInfo;
		const sliceWType = refType(sliceInfo.typeIndex);
		const arrWType = refType(arrInfo.typeIndex);

		const sTmp = this.acquireTemp(sliceWType);
		this.emitExpr(sNode, sliceWType);
		this.pushInstruction({ op: "local.set", index: sTmp });

		const oldArrTmp = this.acquireTemp(arrWType);
		const oldOffTmp = this.acquireTemp("i32");
		const oldLenTmp = this.acquireTemp("i32");
		const oldCapTmp = this.acquireTemp("i32");

		this._emitSliceUnpack(sTmp, sliceInfo, {
			arr: oldArrTmp,
			off: oldOffTmp,
			len: oldLenTmp,
			cap: oldCapTmp,
		});
		this.releaseTemp(sTmp, sliceWType);

		const newArrTmp = this.acquireTemp(arrWType);
		const newOffTmp = this.acquireTemp("i32");
		const newCapTmp = this.acquireTemp("i32");
		const newLenTmp = this.acquireTemp("i32");
		const growArgs = {
			arrInfo,
			elemGoType,
			oldArrTmp,
			oldOffTmp,
			oldLenTmp,
			oldCapTmp,
			newArrTmp,
			newOffTmp,
			newLenTmp,
			newCapTmp,
		};

		if (args.length === 2 && args[1]._spread) {
			const s2Tmp = this.acquireTemp(sliceWType);
			this._emitSliceOperand(args[1], elemGoType, sliceWType);
			this.pushInstruction({ op: "local.set", index: s2Tmp });

			const s2ArrTmp = this.acquireTemp(arrWType);
			const s2OffTmp = this.acquireTemp("i32");
			const s2LenTmp = this.acquireTemp("i32");

			this._emitSliceUnpack(s2Tmp, sliceInfo, {
				arr: s2ArrTmp,
				off: s2OffTmp,
				len: s2LenTmp,
			});
			this.releaseTemp(s2Tmp, sliceWType);

			this.ops(lget(oldLenTmp), lget(s2LenTmp), "i32.add", lset(newLenTmp));
			this._emitGrowSlice(growArgs);

			this.ops(
				lget(s2LenTmp),
				i32c(0),
				"i32.gt_u",
				iff("void"),
				lget(newArrTmp),
				lget(newOffTmp),
				lget(oldLenTmp),
				"i32.add",
				lget(s2ArrTmp),
				lget(s2OffTmp),
				lget(s2LenTmp),
			);
			this._emitArrayCopy(arrInfo, elemGoType);
			this.pushInstruction("end");

			this.releaseTemp(s2LenTmp, "i32");
			this.releaseTemp(s2OffTmp, "i32");
			this.releaseTemp(s2ArrTmp, arrWType);
		} else {
			const k = args.length - 1;
			this.ops(lget(oldLenTmp), i32c(k), "i32.add", lset(newLenTmp));
			this._emitGrowSlice(growArgs);

			for (let i = 0; i < k; i++) {
				const elemNode = args[1 + i];

				const idxTmp = this.acquireTemp("i32");
				this.ops(lget(newOffTmp), lget(oldLenTmp), "i32.add");
				if (i > 0) {
					this.ops(i32c(i), "i32.add");
				}
				this.pushInstruction({ op: "local.set", index: idxTmp });

				const vTmp = this.acquireTemp(arrInfo.elemWType);
				this.emitExpr(elemNode, arrInfo.elemWType);
				this._emitCopyIfValue(elemNode, elemGoType, arrInfo.elemWType);
				this.pushInstruction({ op: "local.set", index: vTmp });

				this._emitSlotElemStore(
					arrInfo,
					elemGoType,
					newArrTmp,
					idxTmp,
					vTmp,
					false,
				);

				this.releaseTemp(vTmp, arrInfo.elemWType);
				this.releaseTemp(idxTmp, "i32");
			}
		}

		this.ops(
			lget(newArrTmp),
			lget(newOffTmp),
			lget(newLenTmp),
			lget(newCapTmp),
			structNew(sliceInfo.typeIndex),
		);
		this.releaseTemp(newLenTmp, "i32");
		this.releaseTemp(newCapTmp, "i32");
		this.releaseTemp(newOffTmp, "i32");
		this.releaseTemp(newArrTmp, arrWType);
		this.releaseTemp(oldCapTmp, "i32");
		this.releaseTemp(oldLenTmp, "i32");
		this.releaseTemp(oldOffTmp, "i32");
		this.releaseTemp(oldArrTmp, arrWType);
	}

	_emitBuiltinCopy(call, targetWasmType) {
		const { args } = call;
		const dstNode = args[0];
		const srcNode = args[1];
		if (
			this._sharedInfo(this.typeOf(dstNode)) ||
			this._sharedInfo(this.typeOf(srcNode))
		) {
			this.emitSharedCopy(dstNode, srcNode, targetWasmType);
			return;
		}
		const elemGoType =
			this._getSliceElemType(this.typeOf(dstNode)) ??
			this._getSliceElemType(this.typeOf(srcNode));
		const sliceInfo = this.mod.getSliceType(elemGoType);
		const arrInfo = sliceInfo.arrInfo;
		const sliceWType = refType(sliceInfo.typeIndex);

		const dstTmp = this.acquireTemp(sliceWType);
		this.emitExpr(dstNode, sliceWType);
		this.pushInstruction({ op: "local.set", index: dstTmp });

		const srcTmp = this.acquireTemp(sliceWType);
		this._emitSliceOperand(srcNode, elemGoType, sliceWType);
		this.pushInstruction({ op: "local.set", index: srcTmp });

		const nTmp = this.acquireTemp("i32");
		this.ops(i32c(0), lset(nTmp));
		const dstLenTmp = this.acquireTemp("i32");
		this.ops(lget(dstTmp), structGet(sliceInfo.typeIndex, 2), lset(dstLenTmp));
		const srcLenTmp = this.acquireTemp("i32");
		this.ops(
			lget(srcTmp),
			structGet(sliceInfo.typeIndex, 2),
			lset(srcLenTmp),

			lget(dstLenTmp),
			lget(srcLenTmp),
			"i32.lt_u",
			iff("i32"),
			lget(dstLenTmp),
			"else",
			lget(srcLenTmp),
			"end",
			lset(nTmp),
		);
		this.releaseTemp(srcLenTmp, "i32");
		this.releaseTemp(dstLenTmp, "i32");

		this.ops(
			lget(nTmp),
			i32c(0),
			"i32.gt_u",
			iff("void"),

			lget(dstTmp),
			structGet(sliceInfo.typeIndex, 0),
			lget(dstTmp),
			structGet(sliceInfo.typeIndex, 1),
			lget(srcTmp),
			structGet(sliceInfo.typeIndex, 0),
			lget(srcTmp),
			structGet(sliceInfo.typeIndex, 1),
			lget(nTmp),
		);
		this._emitArrayCopy(arrInfo, elemGoType);

		this.pushInstruction("end");

		this.releaseTemp(srcTmp, sliceWType);
		this.releaseTemp(dstTmp, sliceWType);

		this.pushInstruction({ op: "local.get", index: nTmp });
		this.releaseTemp(nTmp, "i32");
		if ((targetWasmType ?? "i64") === "i64") {
			this.pushInstruction("i64.extend_i32_u");
		}
	}

	_emitBuiltinDelete(call) {
		const { args } = call;
		const mArg = args[0];
		const kArg = args[1];
		const mType = this.typeOf(mArg) ?? this._resolveExprGoType(mArg);
		const { keyType, valType } = getMapKeyValTypes(mType, this.mod.checker);
		const mapInfo = this.mod.getMapType(keyType, valType);
		this.emitExpr(mArg, mapInfo.wType);
		this.emitExpr(kArg, mapInfo.keyWType);
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.resolveFuncIndex(mapInfo.deleteFuncName),
		});
	}

	_emitBuiltinClear(call) {
		const { args } = call;
		const arg = args[0];
		const argType = this.typeOf(arg) ?? this._resolveExprGoType(arg);
		if (isMapType(argType, this.mod.checker)) {
			const { keyType, valType } = getMapKeyValTypes(argType, this.mod.checker);
			const mapInfo = this.mod.getMapType(keyType, valType);
			this.emitExpr(arg, mapInfo.wType);
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(mapInfo.clearFuncName),
			});
			return;
		}
		if (isSliceType(argType, this.mod.checker)) {
			this.emitSliceClear(arg, argType);
			return;
		}
	}

	_emitBuiltinPrint(call) {
		const { args } = call;
		const isPrintln = this.info?.builtinNameOf(call) === "println";
		if (args.length === 0 && isPrintln) {
			const logIdx = this.mod.getPrintlnEmptyIndex();
			this.pushInstruction({ op: "call", funcIndex: logIdx });
			return;
		}
		for (let i = 0; i < args.length; i++) {
			const arg = args[i];
			const isLast = i === args.length - 1 && isPrintln;
			const goType = this.typeOf(arg) ?? this._resolveExprGoType(arg);
			const form = printOperandForm(goType, this.mod.checker);
			if (form === "ref" || form === "iface") {
				this._emitRefPrintArg(arg, goType, form, isLast, isPrintln);
			} else if (form === "slice") {
				this._emitSlicePrintArg(arg, goType, isLast, isPrintln);
			} else if (form === "complex") {
				this._emitComplexPrintArg(arg, goType, isLast, isPrintln);
			} else {
				// Numbers, bools and strings keep today's output; a type parameter
				// (no static form) and a form the checker rejects (illegal) also
				// take this path, which is what they printed before.
				this._emitBasicPrintArg(arg, isLast, isPrintln);
			}
		}
	}

	// A number, bool or string operand: today's log import per width.
	_emitBasicPrintArg(arg, isLast, isPrintln) {
		const { wType, isBool, widen } = printOperandKind(
			arg,
			this.mod.checker,
			this.info,
		);
		this.emitExpr(
			arg,
			widen ? "i32" : toWasmType(this.typeOf(arg), this.mod.checker),
		);
		if (widen) this.pushInstruction("i64.extend_i32_u");
		const logFuncIdx = this.mod.getLogImportIndex(wType, isLast, isBool);
		this.pushInstruction({ op: "call", funcIndex: logFuncIdx });
		// `print` never separates operands; `println` always does.
		if (!isPrintln) {
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getPrintResetIndex(),
			});
		}
	}

	// A reference or interface operand: references cross directly to `print_text`
	// with tag 0; interfaces go through `__print_iface` so the module supplies
	// the dynamic Go type id and marks typed-nil boxes with a null value word.
	_emitRefPrintArg(arg, goType, form, isLast, isPrintln) {
		if (form === "iface") {
			this.emitExpr(arg, "anyref");
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex("__print_iface"),
			});
		} else {
			this.emitExpr(arg, toWasmType(goType, this.mod.checker, this.mod));
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getPrintTextIndex(),
			});
		}
		this._emitPrintTextLog(isLast, isPrintln);
	}

	// A slice operand: the module reads the length and capacity (a nil slice
	// reads zero), and the host formats `[len/cap]0x<id>`.
	_emitSlicePrintArg(arg, goType, isLast, isPrintln) {
		const wType = toWasmType(goType, this.mod.checker, this.mod);
		const sliceInfo =
			this.mod.getSliceTypeByIndex?.(wType?.typeIndex) ??
			this.mod.getSliceType(this._getSliceElemType(goType));
		const tmp = this.acquireTemp(wType);
		this.emitExpr(arg, wType);
		this.pushInstruction({ op: "local.set", index: tmp });
		this.ops(
			lget(tmp),
			"ref.is_null",
			iff("i32"),
			i32c(0),
			"else",
			lget(tmp),
			structGet(sliceInfo.typeIndex, 2),
			"end",
			lget(tmp),
			"ref.is_null",
			iff("i32"),
			i32c(0),
			"else",
			lget(tmp),
			structGet(sliceInfo.typeIndex, 3),
			"end",
			// The slice reference is null only when the whole slice is nil; a nil
			// slice is a slice struct whose data pointer is null, so the host sees
			// a null reference and prints the zero form.
			lget(tmp),
			structGet(sliceInfo.typeIndex, 0),
			"ref.is_null",
			iff("anyref"),
			refNull("any"),
			"else",
			lget(tmp),
			"end",
			callOp(this.mod.getSliceTextIndex()),
		);
		this._emitPrintTextLog(isLast, isPrintln);
		this.releaseTemp(tmp, wType);
	}

	// A complex operand: the module reads the two parts (float32 for a
	// complex64), and the host formats `(re±imi)`.
	_emitComplexPrintArg(arg, goType, isLast, isPrintln) {
		const isF32 = isComplex64(goType, this.mod.checker);
		const info = this.mod.getComplexType(isF32 ? "complex64" : "complex128");
		const wType = toWasmType(goType, this.mod.checker, this.mod);
		const tmp = this.acquireTemp(wType);
		this.emitExpr(arg, wType);
		this.pushInstruction({ op: "local.set", index: tmp });
		this.ops(lget(tmp), structGet(info.typeIndex, 0));
		if (isF32) this.pushInstruction("f64.promote_f32");
		this.ops(lget(tmp), structGet(info.typeIndex, 1));
		if (isF32) this.pushInstruction("f64.promote_f32");
		this.pushInstruction({ op: "i32.const", value: isF32 ? 1 : 0 });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getComplexTextIndex(),
		});
		this._emitPrintTextLog(isLast, isPrintln);
		this.releaseTemp(tmp, wType);
	}

	// The formatted string on the stack goes to the string log import; `print`
	// resets the separator state after each operand.
	_emitPrintTextLog(isLast, isPrintln) {
		const logIdx = this.mod.getLogImportIndex("externref", isLast, false);
		this.pushInstruction({ op: "call", funcIndex: logIdx });
		if (!isPrintln) {
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getPrintResetIndex(),
			});
		}
	}

	_emitBuiltinPanic(call) {
		const arg = call.args?.[0];
		if (!arg) {
			this._pushStringConst("");
			this._emitTextPanic();
			return;
		}
		const goType = this._resolveExprGoType(arg);
		const wType = toWasmType(goType, this.mod.checker);
		// A defined string type keeps its identity (and methods) in the panic
		// value, so `recover()` returns it, not the bare string.  Every value
		// that is not a plain string (or host reference) reaches the host with
		// the text `__panic_text` gives its dynamic type, as in `var a any = v`.
		const plainString =
			isStringType(goType, this.mod.checker) ||
			(arg.kind === "BasicLit" && arg.litKind === "STRING") ||
			wType === "externref";
		if (plainString && goType?.kind !== "named") {
			this.emitExpr(arg, "externref");
			this._emitTextPanic();
			return;
		}
		this.emitExpr(arg, "anyref");
		if (
			this.mod.usesPanicNil &&
			panicsWithNil(call, this.mod.checker, this.info)
		)
			this._emitPanicNilGuard();
		this.emitPanicThrow();
	}

	// The anyref value on the stack, or a fresh `*runtime.PanicNilError` when
	// it is nil: Go's `panic(nil)` panics with that error.
	_emitPanicNilGuard() {
		const nilError = this.mod.getStructType(PANIC_NIL_STRUCT);
		const valTmp = this.acquireTemp("anyref");
		this.ops(
			ltee(valTmp),
			"ref.is_null",
			iff("anyref"),
			structNew(nilError.typeIndex),
			"else",
			lget(valTmp),
			"end",
		);
		this.releaseTemp(valTmp, "anyref");
	}

	// Raises the panic whose value and host message are the externref string
	// on the stack.
	_emitTextPanic() {
		const textTmp = this.acquireTemp("externref");
		this.ops(ltee(textTmp), "any.convert_extern");
		this.emitPanicThrow(textTmp);
		this.releaseTemp(textTmp, "externref");
	}

	_emitBuiltinRecover(_call, targetWasmType) {
		const panicNodeTypeIndex = this.mod.getPanicNodeTypeIndex();
		const panicGlobal = this.mod.getPanicGlobalIndex();
		const tmp = this.acquireTemp("anyref");

		// tmp = null
		this.ops(
			refNull("any"),
			lset(tmp),

			// if (__recoverOk && __panic != null)
		);
		if (this.recoverOkLocalIndex != null) {
			this.pushInstruction({
				op: "local.get",
				index: this.recoverOkLocalIndex,
			});
		} else {
			// Not a deferred frame and no direct recover prologue: always nil.
			this.pushInstruction({ op: "i32.const", value: 0 });
		}
		this.ops(
			gget(panicGlobal),
			{ op: "ref.is_null" },
			{ op: "i32.eqz" },
			{ op: "i32.and" },
			iff("void"),
		);
		this.pushControl("ifHasPanicNode");

		// if (__panic.recovered == 0)
		this.ops(
			gget(panicGlobal),
			{
				op: "struct.get",
				typeIndex: panicNodeTypeIndex,
				fieldIndex: 1, // recovered
			},
			{ op: "i32.eqz" },
			iff("void"),
		);
		this.pushControl("ifNotYetRecovered");

		// __panic.recovered = 1
		this.ops(
			gget(panicGlobal),
			i32c(1),
			structSet(panicNodeTypeIndex, 1),

			// tmp = __panic.val
			gget(panicGlobal),
			{
				op: "struct.get",
				typeIndex: panicNodeTypeIndex,
				fieldIndex: 0, // val
			},
			lset(tmp),

			"end", // ifNotYetRecovered

			"end", // ifHasPanicNode

			lget(tmp),
		);
		this.releaseTemp(tmp, "anyref");

		if (targetWasmType === "externref") {
			this.pushInstruction("extern.convert_any");
		}
	}

	_emitBuiltinComplex(call, targetWasmType) {
		const arg0 = call.args[0];
		const arg1 = call.args[1];
		const callType = this.typeOf(call);
		const is64 =
			callType?.name === "complex64" ||
			this.typeOf(arg0)?.name === "float32" ||
			this.typeOf(arg1)?.name === "float32" ||
			this._isComplex64Target(targetWasmType);
		const complexName = is64 ? "complex64" : "complex128";
		const info = this.mod.getComplexType(complexName);
		this.emitExpr(arg0, info.elemWType);
		this.emitExpr(arg1, info.elemWType);
		this.pushInstruction({
			op: "struct.new",
			typeIndex: info.typeIndex,
			typeName: info.name,
		});
	}

	// Emits `real`/`imag`: the complex operand, then its component at
	// `fieldIndex` (0 real, 1 imaginary) in the complex struct layout,
	// converted when the target float type differs from the component.
	_emitBuiltinComplexField(call, targetWasmType, fieldIndex) {
		const arg = call.args[0];
		const argType = this.typeOf(arg) ?? this._resolveExprGoType(arg);
		const is64 = isComplex64(argType);
		const complexName = is64 ? "complex64" : "complex128";
		const info = this.mod.getComplexType(complexName);
		const complexWType = refType(info.typeIndex, info.name);
		this.emitExpr(arg, complexWType);
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex,
		});
		if (targetWasmType && targetWasmType !== info.elemWType) {
			if (info.elemWType === "f32" && targetWasmType === "f64") {
				this.pushInstruction("f64.promote_f32");
			} else if (info.elemWType === "f64" && targetWasmType === "f32") {
				this.pushInstruction("f32.demote_f64");
			}
		}
	}

	_emitBuiltinReal(call, targetWasmType) {
		this._emitBuiltinComplexField(call, targetWasmType, 0);
	}

	_emitBuiltinImag(call, targetWasmType) {
		this._emitBuiltinComplexField(call, targetWasmType, 1);
	}

	// min/max fold left over the operands: floats use f32/f64.min/max (NaN
	// propagates, -0 < +0), integers `select` on lt/gt, strings compare via the
	// string import.  A single operand is the result itself.
	_emitBuiltinMinMax(call, targetWasmType) {
		const isMin = this.info?.builtinNameOf(call) === "min";
		const goType = this.typeOf(call) ?? this._resolveExprGoType(call.args[0]);
		const wType =
			goType?.kind === "untyped" && typeof targetWasmType === "string"
				? targetWasmType
				: toWasmType(goType, this.mod.checker);
		const [first, ...rest] = call.args;
		this.emitExpr(first, wType);
		if (rest.length === 0) return;
		const acc = this.acquireTemp(wType);
		const next = this.acquireTemp(wType);
		const isStr = isStringType(goType, this.mod.checker);
		const isFloatType = wType === "f32" || wType === "f64";
		const cmp = isMin ? "lt" : "gt";
		for (const arg of rest) {
			this.pushInstruction({ op: "local.set", index: acc });
			this.emitExpr(arg, wType);
			this.pushInstruction({ op: "local.set", index: next });
			if (isFloatType) {
				this.ops(lget(acc), lget(next), `${wType}.${isMin ? "min" : "max"}`);
				continue;
			}
			if (isStr) {
				// next < acc (min) / next > acc (max) ? next : acc
				this.ops(
					lget(next),
					lget(acc),
					callOp(this.mod.getStringCmpImportIndex(isMin ? "<" : ">")),
					iff(wType),
					lget(next),
					"else",
					lget(acc),
					"end",
				);
				continue;
			}
			this.ops(
				lget(next),
				lget(acc),
				lget(next),
				lget(acc),
				`${wType}.${cmp}_${isSigned(goType) ? "s" : "u"}`,
				"select",
			);
		}
		this.releaseTemp(next, wType);
		this.releaseTemp(acc, wType);
	}

	_emitBuiltinCall(call, targetWasmType) {
		const { func } = call;
		if (func.kind !== "Ident") return false;
		const split = this._splitForwardedBuiltin(call);
		if (split) return this._emitBuiltinCall(split, targetWasmType);
		// The checker names a call to the predeclared builtin; a user
		// declaration spelled `len`, `max` or `string` is an ordinary call.
		switch (this.info?.builtinNameOf(call)) {
			case "len":
				this._emitBuiltinLen(call, targetWasmType);
				return true;
			case "cap":
				this._emitBuiltinCap(call, targetWasmType);
				return true;
			case "new":
				this._emitBuiltinNew(call);
				return true;
			case "make":
				this._emitBuiltinMake(call);
				return true;
			case "append":
				this._emitBuiltinAppend(call);
				return true;
			case "copy":
				this._emitBuiltinCopy(call, targetWasmType);
				return true;
			case "delete":
				this._emitBuiltinDelete(call);
				return true;
			case "clear":
				this._emitBuiltinClear(call);
				return true;
			case "print":
			case "println":
				this._emitBuiltinPrint(call);
				return true;
			case "panic":
				this._emitBuiltinPanic(call);
				return true;
			case "recover":
				this._emitBuiltinRecover(call, targetWasmType);
				return true;
			case "complex":
				this._emitBuiltinComplex(call, targetWasmType);
				return true;
			case "real":
				this._emitBuiltinReal(call, targetWasmType);
				return true;
			case "imag":
				this._emitBuiltinImag(call, targetWasmType);
				return true;
			case "min":
			case "max":
				this._emitBuiltinMinMax(call, targetWasmType);
				return true;
			default:
				return false;
		}
	}

	_emitPackageCall(call, targetWasmType) {
		const { func, args } = call;
		if (func.kind !== "SelectorExpr") return false;
		// The namespace is found through the import's binding, never on the
		// identifier's spelling: a local or a user package of the same name is
		// an ordinary call, handled below.
		switch (this.typeOf(func.expr)?._builtinPath) {
			case "gofront/shared":
				this.emitSharedNew(func.field, args);
				return true;
			case "gofront/simd":
				this.emitSimdPackageCall(func.field, args, targetWasmType);
				return true;
			default:
				return false;
		}
	}

	_emitMethodCall(call, targetWasmType = null) {
		const { func, args } = call;
		if (func.kind !== "SelectorExpr") return false;

		const recvType =
			this.typeOf(func.expr) ?? this._resolveExprGoType(func.expr);
		const recvShared = this._sharedInfo(recvType);
		if (recvShared && func.field === "Subarray") {
			this.emitSharedSubarray(func.expr, args, recvShared);
			return true;
		}
		const recvTypeName = this._methodReceiverName(recvType, func.expr);
		if (
			recvTypeName === "simd.F32x4" ||
			recvTypeName === "gofront/simd.F32x4" ||
			recvType?.kind === "simd" ||
			recvType?.underlying?.kind === "simd" ||
			recvType?.name === "simd.F32x4"
		) {
			return this.emitSimdMethodCall(
				func.field,
				func.expr,
				args,
				targetWasmType,
				recvTypeName === "simd.Mask32x4" ||
					recvType?.underlying?.simd === "Mask32x4" ||
					recvType?.simd === "Mask32x4",
			);
		}
		if (isNonEmptyInterface(recvType, this.mod.checker)) {
			const ifaceName = recvTypeName ?? anonIfaceName(recvType);
			const dispatchName = `__dispatch_${ifaceName}_${func.field}`;
			const targetFuncIdx = this.mod.resolveFuncIndex(dispatchName);
			if (targetFuncIdx !== null) {
				const targetParamTypes = this.mod.getFuncParamTypes(dispatchName);
				const paramGoTypes = this.mod.getFuncParamGoTypes(dispatchName);
				this.emitExpr(func.expr, "anyref");
				for (let i = 0; i < args.length; i++) {
					const pType = targetParamTypes[i + 1] ?? null;
					const pGoType = paramGoTypes[i + 1] ?? null;
					this.emitExpr(args[i], pType);
					this._emitCopyIfValue(args[i], pGoType, pType);
				}
				this.pushInstruction({ op: "call", funcIndex: targetFuncIdx });
				return true;
			}
		}
		if (recvTypeName) {
			const methodName = `${recvTypeName}.${func.field}`;
			const targetFuncIdx = this.mod.resolveFuncIndex(methodName);
			const targetParamTypes = this.mod.getFuncParamTypes(methodName);

			// If not found directly, check embedded structs (unless the selector
			// names a field, which hides a method of an embedded type).
			if (
				targetFuncIdx === null &&
				!selectsField(recvType, func.field) &&
				this._emitEmbeddedMethodCall(recvTypeName, func, args, recvType)
			) {
				return true;
			}

			if (targetFuncIdx !== null) {
				const recvWType = targetParamTypes[0] ?? null;
				const recvGoType = this.mod.getFuncParamGoTypes(methodName)[0] ?? null;
				this.emitExpr(this._recvOperand(func, recvGoType), recvWType);
				// `p.M()` with a value receiver reads `*p`: a nil `p` panics here.
				if (
					recvGoType?.kind !== "pointer" &&
					isStructType(recvGoType, this.mod.checker, this.mod)
				)
					this._emitNilCheck(this.typeOf(func.expr));
				this._emitCopyIfValue(func.expr, recvGoType, recvWType);
				const paramGoTypes = this.mod.getFuncParamGoTypes(methodName);
				for (let i = 0; i < args.length; i++) {
					const pType = targetParamTypes[i + 1] ?? null;
					const pGoType = paramGoTypes[i + 1] ?? null;
					this.emitExpr(args[i], pType);
					this._emitCopyIfValue(args[i], pGoType, pType);
				}
				this.pushInstruction({ op: "call", funcIndex: targetFuncIdx });
				return true;
			}
		}
		return false;
	}

	_methodReceiverName(recvType, expr) {
		return (
			this._getReceiverTypeName(recvType, expr) ??
			this._anonStructReceiverName(expr)
		);
	}

	// The layout name of an anonymous struct receiver (`struct{ Num }`), which
	// has no type name; its promoted methods are found through its embeds.
	_anonStructReceiverName(expr) {
		const t = this.typeOf(expr);
		const st = t?.kind === "pointer" ? t.base : t;
		if (st?.kind !== "struct" || !st._embeds?.length) return null;
		return this._resolveStructInfo(expr)?.name ?? null;
	}

	// The receiver operand of a method call: `p.Get()` with a value receiver
	// and `p *N` (a named scalar or slice) passes `*p`.
	_recvOperand(func, recvGoType) {
		const t = this.typeOf(func.expr);
		// A pointer receiver on `*p` gets `p` itself, so the method mutates *p.
		if (recvGoType?.kind === "pointer") {
			const pointer = this._structDerefPointer(func.expr);
			if (pointer) return pointer;
		}
		if (
			t?.kind === "pointer" &&
			recvGoType?.kind !== "pointer" &&
			(isScalarType(t.base, this.mod.checker, this.mod) ||
				isSliceType(t.base, this.mod.checker) ||
				isFuncType(t.base, this.mod.checker))
		)
			return this.setType(
				{ kind: "UnaryExpr", op: "*", operand: func.expr },
				t.base,
			);
		return this._ptrRecvOperand(func);
	}

	// `x.M()` with a pointer receiver on a named scalar value passes `&x`
	// (the typechecker boxed `x`).
	_ptrRecvOperand(func) {
		const t = this.typeOf(func.expr);
		if (!this.typeOf(func)?._ptrRecv || t?.kind !== "named") return func.expr;
		if (
			!isScalarType(t, this.mod.checker, this.mod) &&
			!isSliceType(t, this.mod.checker) &&
			!isFuncType(t, this.mod.checker)
		)
			return func.expr;
		return this.setType(
			{ kind: "UnaryExpr", op: "&", operand: func.expr },
			{ kind: "pointer", base: t },
		);
	}

	// The embedded struct (possibly several levels down) that declares or
	// forwards `method`: the chain of embeds to follow and the method's name.
	_findEmbeddedMethod(structInfo, method) {
		const seen = new Set([structInfo]);
		let level = [{ info: structInfo, chain: [] }];
		while (level.length > 0) {
			const next = [];
			const hit = this._scanEmbeddedLevel(level, method, seen, next);
			if (hit) return hit;
			for (const n of next) seen.add(n.info);
			level = next;
		}
		return null;
	}

	_scanEmbeddedLevel(level, method, seen, next) {
		for (const { info, chain } of level) {
			for (const embed of info.embeds ?? []) {
				const typeName = embed.typeName ?? embed.name;
				const methodName = `${typeName}.${method}`;
				const ifaceType = info.fields[embed.fieldIndex]?.goType;
				const step = [...chain, { structInfo: info, embed }];
				if (this.mod.embeddedInterfaceHas(ifaceType, method))
					return { chain: step, ifaceType };
				if (this.mod.resolveFuncIndex(methodName) !== null)
					return { chain: step, methodName };
				const inner = this.mod.embeddedStructInfo(info, embed);
				if (inner && !seen.has(inner)) next.push({ info: inner, chain: step });
			}
		}
		return null;
	}

	_emitEmbeddedMethodCall(recvTypeName, func, args, recvType) {
		const structInfo = this.mod.getStructType(recvTypeName);
		if (!structInfo) return false;
		const found = this._findEmbeddedMethod(structInfo, func.field);
		if (!found) return false;
		const { chain, methodName, ifaceType } = found;
		// A method promoted from an embedded interface is dispatched on the
		// interface value the last embed holds.
		const dispatchName = ifaceType
			? `__dispatch_${this._getReceiverTypeName(ifaceType)}_${func.field}`
			: null;
		const subName = dispatchName ?? methodName;
		const subIdx = this.mod.resolveFuncIndex(subName);
		if (subIdx === null)
			throw new Error(`internal: no interface dispatcher ${subName}`);
		const targetParamTypes = this.mod.getFuncParamTypes(subName);
		const valueRecv =
			!ifaceType &&
			this.mod.getFuncParamGoTypes(methodName)[0]?.kind !== "pointer";
		this.emitExpr(func.expr, this.toWasmType(recvType));
		this._emitNilCheck(this.typeOf(func.expr));
		for (const [i, { structInfo: owner, embed }] of chain.entries()) {
			this.pushInstruction({
				op: "struct.get",
				typeIndex: owner.typeIndex,
				fieldIndex: embed.fieldIndex,
			});
			// Reading through an embedded nil pointer (to the next embedded
			// struct, or as a value receiver) is a recoverable nil dereference.
			const ft = owner.fields[embed.fieldIndex]?.goType;
			const isPtr = ft?.kind === "pointer" || ft?.kind === "PointerType";
			if (isPtr && (i < chain.length - 1 || valueRecv)) this._emitNilBranch();
		}
		this._unwrapEmbeddedScalarBox(chain, valueRecv);
		if (valueRecv) {
			const recvGoType = this.mod.getFuncParamGoTypes(methodName)[0];
			const recvWType = targetParamTypes[0] ?? null;
			if (isArrayType(recvGoType, this.mod.checker)) {
				this.emitCopyArray(recvGoType);
			} else if (isStructType(recvGoType, this.mod.checker, this.mod)) {
				const sInfo =
					this.mod.getStructType(recvGoType?.name) ??
					this.mod.getStructType(
						methodName.slice(0, methodName.lastIndexOf(".")),
					);
				if (sInfo) this.emitCloneStruct(sInfo, recvWType);
			}
		}
		for (let i = 0; i < args.length; i++) {
			const pType = targetParamTypes[i + 1] ?? null;
			this.emitExpr(args[i], pType);
		}
		this.pushInstruction({
			op: "call",
			funcIndex: subIdx,
		});
		return true;
	}

	_unwrapEmbeddedScalarBox(chain, valueRecv) {
		if (!valueRecv || chain.length === 0) return;
		const { structInfo: owner, embed } = chain[chain.length - 1];
		const ft = owner.fields[embed.fieldIndex]?.goType;
		const isPtr = ft?.kind === "pointer" || ft?.kind === "PointerType";
		const base = isPtr ? (ft.base ?? ft.elem) : null;
		if (!base || !isScalarType(base, this.mod.checker, this.mod)) return;
		const box = this.mod.getBoxType(base);
		this.ops(
			{
				op: "ref.cast",
				typeIndex: box.typeIndex,
				typeName: box.name,
			},
			{
				op: "struct.get",
				typeIndex: box.typeIndex,
				typeName: box.name,
				fieldIndex: 0,
			},
		);
	}

	_emitStaticCall(call) {
		const { func, args } = call;
		if (func.kind !== "Ident") return false;

		const isLocal = this.resolveLocal(func) !== null;
		if (!isLocal) {
			const targetFuncIdx = this.mod.resolveFuncIndex(func.name);
			if (targetFuncIdx !== null) {
				const paramTypes = this.mod.getFuncParamTypes(func.name);
				const paramGoTypes = this.mod.getFuncParamGoTypes(func.name);
				if (this.info?.isMultiForward(call)) {
					// `f(g())`: g's results are f's arguments as they come.
					this.emitExpr(args[0], null);
					this.pushInstruction({ op: "call", funcIndex: targetFuncIdx });
					return true;
				}
				for (let i = 0; i < args.length; i++) {
					const arg = args[i];
					const pType = paramTypes[i] ?? null;
					const pGoType = paramGoTypes[i] ?? null;
					this.emitExpr(arg, pType);
					this._emitCopyIfValue(arg, pGoType, pType);
				}
				this.pushInstruction({ op: "call", funcIndex: targetFuncIdx });
				return true;
			}
		}
		return false;
	}

	_emitClosureCall(call) {
		const { func, args } = call;
		const funcGoType = this._resolveExprGoType(func) ?? this.typeOf(func);
		const closureInfo = this.mod.getClosureType(funcGoType);
		const closureWType = refType(closureInfo.typeIndex);

		const closureTmp = this.acquireTemp(closureWType);
		this.emitExpr(func, closureWType);
		// Calling a nil func value panics like a nil pointer dereference.
		this._emitNilBranch();
		this.ops(
			lset(closureTmp),

			// Push param 0: env (anyref)
			lget(closureTmp),
			structGet(closureInfo.typeIndex, 1),

			// Push user arguments
		);
		for (let i = 0; i < args.length; i++) {
			const arg = args[i];
			const pWType = closureInfo.paramWTypes[i] ?? null;
			const pGoType = closureInfo.sig.params[i] ?? null;
			this.emitExpr(arg, pWType);
			this._emitCopyIfValue(arg, pGoType, pWType);
		}

		// Push funcref
		this.ops(
			lget(closureTmp),
			structGet(closureInfo.typeIndex, 0),

			// Call via call_ref
			callRef(closureInfo.funcTypeIndex),
		);
		this.releaseTemp(closureTmp, closureWType);
	}

	// `g(f())` that lowering left unsplit (it splits only statement operands):
	// f's results go into locals, and g is called with idents carrying each
	// element's interface-box marks, so each is boxed like any argument. Also
	// used for method calls, whose argument path expects one value per
	// parameter. Only when g's callee evaluates no call, so f() still runs
	// before anything else the call evaluates.
	_splitForwardedArgs(call) {
		if (!this.info?.isMultiForward(call) || call.args?.length !== 1)
			return null;
		const inner = call.args[0];
		const types = this.typeOf(inner)?.types;
		if (!Array.isArray(types) || types.length === 0) return null;
		const fwdIface = this.info?.fwdIfaceOf(inner);
		const holders = fwdIface?.length === types.length ? fwdIface : null;
		const isMethod =
			call.func?.kind === "SelectorExpr" &&
			this.typeOf(call.func.expr)?.kind !== "namespace";
		if (!holders && !isMethod) return null;
		if (hasCallOrReceive(call.func, this.info)) return null;
		const args = this._spillForwardedResults(
			inner,
			types,
			holders ?? [],
			"__fwdarg",
		);
		const copy = { ...call, args };
		this.info?.copyNode(call, copy);
		this.info?.setMultiForward(copy, false);
		return this.setType(copy, this.typeOf(call));
	}

	// `min(f())`, `append(f())`: the builtin was checked against one operand
	// node per result (`call._fwdArgs`); f's results go into locals and the
	// builtin is emitted over those operands.
	_splitForwardedBuiltin(call) {
		const operands = this.info?.fwdArgsOf(call);
		if (!this.info?.isMultiForward(call) || !operands) return null;
		const types = operands.map((o) => this.typeOf(o));
		const args = this._spillForwardedResults(
			call.args[0],
			types,
			operands,
			"__fwdbi",
		);
		const copy = { ...call, args };
		this.info?.copyNode(call, copy);
		this.info?.setMultiForward(copy, false);
		return this.setType(copy, this.typeOf(call));
	}

	// Evaluates the multi-value call `inner` into fresh locals and returns one
	// ident per result, each carrying that element's checker marks (`marks`).
	_spillForwardedResults(inner, types, marks, prefix) {
		this.emitExpr(inner, null);
		this._fwdArgCounter = (this._fwdArgCounter ?? 0) + 1;
		const names = types.map((_, i) => `${prefix}$${this._fwdArgCounter}$${i}`);
		const locals = types.map((t, i) =>
			this.allocLocal(names[i], this.toWasmType(t), t, true),
		);
		for (let i = locals.length - 1; i >= 0; i--)
			this.pushInstruction({ op: "local.set", index: locals[i] });
		return names.map((name, i) => {
			const id = { kind: "Ident", name };
			const mark = marks[i];
			if (mark) this.info?.copyNode(mark, id);
			return this.setType(id, types[i]);
		});
	}

	emitCallExpr(call, targetWasmType = null) {
		if (this.info?.isTypeConversion(call)) {
			// The conversion keeps the checker's folded value so a constant
			// operand (`F(1 << 64)`) is not wrapped through the runtime path:
			// `call` answers the folded constants as the source node.
			this.emitTypeConversion(
				{
					targetType: this.info?.conversionTargetTypeOf(call),
					expr: call.args[0],
				},
				call,
			);
			return;
		}

		const deqFunc = this._dequalify(call.func);
		if (deqFunc) {
			const copy = { ...call, func: deqFunc };
			this.info?.copyNode(call, copy);
			this.emitCallExpr(this.setType(copy, this.typeOf(call)), targetWasmType);
			return;
		}

		if (this._emitBuiltinCall(call, targetWasmType)) {
			return;
		}

		const forwarded = this._splitForwardedArgs(call);
		if (forwarded) {
			this.emitCallExpr(forwarded, targetWasmType);
			return;
		}

		if (this._emitPackageCall(call, targetWasmType)) {
			return;
		}

		if (this._emitMethodCall(call, targetWasmType)) {
			return;
		}

		if (this._emitStaticCall(call)) {
			return;
		}

		this._emitClosureCall(call);
	}

	emitSliceClear(arg, argType) {
		const elemGoType = this._getSliceElemType(argType);
		const sliceInfo = this.mod.getSliceType(elemGoType);
		const arrInfo = sliceInfo.arrInfo;

		const sliceTmp = this.acquireTemp(refType(sliceInfo.typeIndex));
		this.emitExpr(arg, refType(sliceInfo.typeIndex));
		this.ops(
			lset(sliceTmp),

			block("void"),
			lget(sliceTmp),
			"ref.is_null",
			brIf(0),
		);
		const arrTmp = this.acquireTemp(refType(arrInfo.typeIndex));
		const offTmp = this.acquireTemp("i32");
		const lenTmp = this.acquireTemp("i32");
		const iLoc = this.acquireTemp("i32");

		this._emitSliceUnpack(sliceTmp, sliceInfo, {
			arr: arrTmp,
			off: offTmp,
			len: lenTmp,
		});

		this.ops(
			i32c(0),
			lset(iLoc),

			block("void"),
			loop("void"),
			lget(iLoc),
			lget(lenTmp),
			"i32.ge_s",
			brIf(1),

			lget(arrTmp),
			lget(offTmp),
			lget(iLoc),
			"i32.add",
		);
		this.emitZeroValue(elemGoType, arrInfo.elemWType);
		this.ops(
			arraySet(arrInfo.typeIndex),

			lget(iLoc),
			i32c(1),
			"i32.add",
			lset(iLoc),
			br(0),
			"end",
			"end",
		);
		this.releaseTemp(iLoc, "i32");
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(offTmp, "i32");
		this.releaseTemp(arrTmp, refType(arrInfo.typeIndex));

		this.pushInstruction("end");
		this.releaseTemp(sliceTmp, refType(sliceInfo.typeIndex));
	}

	// Pushes an integer-ish argument as i32 (Go ints are i64 in this backend).
	_emitI32Arg(arg) {
		const wType = toWasmType(this.typeOf(arg), this.mod.checker);
		if (wType === "i64") {
			this.emitExpr(arg, "i64");
			this.pushInstruction("i32.wrap_i64");
		} else {
			this.emitExpr(arg, "i32");
		}
	}

	// `a == b` for two anyref operands (interface values).  `ref.eq` only
	// accepts eqref, so host strings (internalised externs) are compared via
	// `str_eq` and anything else by identity.
	_emitAnyEq() {
		const idx = this.mod.resolveFuncIndex("__any_eq");
		if (idx === null) {
			throw new Error(
				"internal: anyref equality emitted but __any_eq was not declared (usesAnyEq scan missed a site)",
			);
		}
		this.pushInstruction({ op: "call", funcIndex: idx });
	}

	// Every `[wasm type index, Go type name]` an `any` can hold in this module,
	// more specific types last so they overwrite their supertypes.
	_dynamicTypeNames() {
		const mod = this.mod;
		const names = [];
		for (const s of mod.sliceTypes.values())
			names.push([
				s.typeIndex,
				goTypeName({ kind: "slice", elem: s.elemGoType }),
			]);
		for (const m of mod.mapTypes.values())
			names.push([
				m.typeIndex,
				goTypeName({ kind: "map", key: m.keyGoType, value: m.valGoType }),
			]);
		for (const info of new Set(mod.structTypes.values())) {
			if (info.isAnon) continue;
			names.push([
				info.typeIndex,
				info.name === ERROR_STRUCT
					? "*errors.errorString"
					: info.name === PANIC_NIL_STRUCT
						? PANIC_NIL_TYPE_NAME
						: `*${goTypeName({
								kind: "named",
								name: info.name,
								_pkgName: info.pkgName,
							})}`,
			]);
		}
		for (const c of mod.closureTypes.values())
			names.push([
				c.typeIndex,
				goTypeName({
					kind: "func",
					params: c.sig.params,
					returns: c.sig.returns,
				}),
			]);
		for (const box of mod.ifaceBoxTypes.values())
			names.push([box.typeIndex, goTypeName(box.goType)]);
		for (const info of mod.taggedSliceTypes.values())
			names.push([info.typeIndex, goTypeName(info.goType)]);
		for (const info of mod.nilBoxTypes.values())
			names.push([info.typeIndex, goTypeName(info.goType)]);
		return names;
	}

	// Emits a single ref.test branch of `__print_iface`: when `checkFieldNull`
	// is true, a null field 0 (e.g. a nil slice backing array or boxed nil ref)
	// hands null as the value word so it prints `0x0`.
	_emitPrintIfaceBranch(typeIndex, tid, printIdx, mode) {
		this.ops(lget(0), { op: "ref.test", typeIndex }, iff("void"));
		if (mode === "nil") {
			this.ops(refNull("any"));
		} else if (mode === "field0") {
			this.ops(
				lget(0),
				{ op: "ref.cast_null", typeIndex },
				structGet(typeIndex, 0),
				"ref.is_null",
				iff("anyref"),
				refNull("any"),
				"else",
				lget(0),
				"end",
			);
		} else {
			this.ops(lget(0));
		}
		this.ops(i32c(tid), callOp(printIdx), "return", "end");
	}

	// Body of `__print_iface(v any) string`: formats a WASM interface value as
	// `(0x<type id>,0x<value id>)`.  WasmGC objects have no JS constructor, so
	// the module identifies the dynamic type via `ref.test`, assigns each Go
	// type name one positive type id (shared between typed-nil markers and
	// non-nil values of the same type), and passes null as the value word for
	// typed-nil markers and nil slices.
	_emitPrintIface() {
		const mod = this.mod;
		const printIdx = mod.getPrintTextIndex();
		const typeIds = new Map();
		let nextId = 1;
		const tidOf = (name) => {
			let id = typeIds.get(name);
			if (!id) {
				id = nextId++;
				typeIds.set(name, id);
			}
			return id;
		};
		// Nil interface -> `(0x0,0x0)`.
		this.ops(
			lget(0),
			"ref.is_null",
			iff("void"),
			refNull("any"),
			i32c(-1),
			callOp(printIdx),
			"return",
			"end",
		);
		const handled = new Set();
		for (const info of mod.nilBoxTypes.values()) {
			handled.add(info.typeIndex);
			this._emitPrintIfaceBranch(
				info.typeIndex,
				tidOf(goTypeName(info.goType)),
				printIdx,
				"nil",
			);
		}
		for (const info of mod.taggedSliceTypes.values()) {
			handled.add(info.typeIndex);
			this._emitPrintIfaceBranch(
				info.typeIndex,
				tidOf(goTypeName(info.goType)),
				printIdx,
				"field0",
			);
		}
		for (const box of mod.ifaceBoxTypes.values()) {
			handled.add(box.typeIndex);
			const isRefField =
				typeof box.wType === "object" ||
				box.wType === "anyref" ||
				box.wType === "externref" ||
				box.wType === "funcref";
			this._emitPrintIfaceBranch(
				box.typeIndex,
				tidOf(goTypeName(box.goType)),
				printIdx,
				isRefField ? "field0" : "val",
			);
		}
		const entries = this._dynamicTypeNames();
		for (const info of new Set(mod.structTypes.values())) {
			if (info.isAnon) entries.push([info.typeIndex, `anon#${info.typeIndex}`]);
		}
		for (const [typeIndex, name] of entries) {
			if (handled.has(typeIndex)) continue;
			handled.add(typeIndex);
			this._emitPrintIfaceBranch(typeIndex, tidOf(name), printIdx, "val");
		}
		const strTid = tidOf("string");
		this.ops(
			lget(0),
			callOp(mod.getIsStringImportIndex()),
			iff("void"),
			lget(0),
			i32c(strTid),
			callOp(printIdx),
			"return",
			"end",
			lget(0),
			i32c(nextId),
			callOp(printIdx),
			"return",
		);
	}

	// Body of `__ta_fail(v any, src string, target string, iface int32)`: panics
	// with Go's failed type assertion message, naming the dynamic type of `v`
	// from the types the module knows (`src` is the static interface type, or
	// the first method the target interface needs when `iface` is 1).
	_emitTypeAssertFail() {
		const strConst = (text) => {
			this.ops(
				i32c(this.mod.internString(text)),
				callOp(this.mod.getStringImportIndex()),
			);
		};
		const concat = () =>
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringConcatImportIndex(),
			});
		const dyn = this.allocLocal(null, "externref");
		strConst("interface {}");
		this.pushInstruction({ op: "local.set", index: dyn });
		const when = (typeIndex, text) => {
			this.ops(lget(0), { op: "ref.test", typeIndex }, iff("void"));
			strConst(text);
			this.ops(lset(dyn), "end");
		};
		for (const [typeIndex, text] of this._dynamicTypeNames())
			when(typeIndex, text);
		this.ops(lget(0), callOp(this.mod.getIsStringImportIndex()), iff("void"));
		strConst("string");
		this.ops(lset(dyn), "end", lget(0), "ref.is_null", iff("void"));
		strConst("nil");
		this.ops(
			lset(dyn),
			"end",

			// An interface target: `<dyn> is not <target>: missing method <M>`.
			lget(3),
			iff("void"),
			lget(0),
			"ref.is_null",
			iff("void"),
		);
		strConst("interface conversion: interface is nil, not ");
		this.pushInstruction({ op: "local.get", index: 2 });
		concat();
		this.emitRuntimePanicThrow();
		this.pushInstruction("end");
		strConst("interface conversion: ");
		this.pushInstruction({ op: "local.get", index: dyn });
		concat();
		strConst(" is not ");
		concat();
		this.pushInstruction({ op: "local.get", index: 2 });
		concat();
		strConst(": missing method ");
		concat();
		this.pushInstruction({ op: "local.get", index: 1 });
		concat();
		this.emitRuntimePanicThrow();
		this.pushInstruction("end");

		strConst("interface conversion: ");
		this.pushInstruction({ op: "local.get", index: 1 });
		concat();
		strConst(" is ");
		concat();
		this.pushInstruction({ op: "local.get", index: dyn });
		concat();
		strConst(", not ");
		concat();
		this.pushInstruction({ op: "local.get", index: 2 });
		concat();
		this.emitRuntimePanicThrow();
	}

	// Body of `__panic_text(v any) string`: the text the host shows for an
	// uncaught panic with the value `v`, as Go's `printpanicval` builds it from
	// the dynamic type: a string as is, `Error()` of an `error`, else
	// `String()` of a `Stringer`, a boxed basic value by its type (unsigned
	// widths unsigned, `bool` as `true`/`false`, complex as `(re+imi)`), a
	// defined basic type as `<pkg>.T(v)` (a string quoted), anything else as
	// `[panic object]`.
	_emitPanicText() {
		const emit = (ins) => this.pushInstruction(ins);
		const text = (s) => this._pushStringConst(s);
		const concat = () =>
			emit({
				op: "call",
				funcIndex: this.mod.getStringConcatImportIndex(),
			});
		emit({ op: "local.get", index: 0 });
		emit({ op: "call", funcIndex: this.mod.getIsStringImportIndex() });
		emit({ op: "if", blockType: "void" });
		emit({ op: "local.get", index: 0 });
		emit("extern.convert_any");
		emit("return");
		emit("end");
		// `error` before `Stringer`, as Go prints a value with both.
		this._emitPanicMethodArm(ERROR, "__dispatch_error_Error");
		this._emitPanicMethodArm(PANIC_STRINGER, PANIC_STRINGER_DISPATCH);
		for (const box of this.mod.ifaceBoxTypes.values()) {
			const kind = this._panicBoxKind(box);
			if (!kind) continue;
			const isComplexKind = kind === "complex64" || kind === "complex128";
			emit({ op: "local.get", index: 0 });
			emit({ op: "ref.test", typeIndex: box.typeIndex });
			emit({ op: "if", blockType: "void" });
			const defined = box.goType.kind === "named";
			if (defined || isComplexKind)
				text(
					`${defined ? goTypeName(box.goType) : ""}(${kind === "string" ? '"' : ""}`,
				);
			emit({ op: "local.get", index: 0 });
			emit({ op: "ref.cast", typeIndex: box.typeIndex });
			emit({ op: "struct.get", typeIndex: box.typeIndex, fieldIndex: 0 });
			this._emitPanicScalarText(kind, box.wType);
			if (defined || isComplexKind) {
				concat();
				text(kind === "string" ? '")' : ")");
				concat();
			}
			emit("return");
			emit("end");
		}
		text("[panic object]");
		emit("return");
	}

	// Returns the string `dispatch` makes of the value in local 0 when its
	// dynamic type implements `ifaceType`.
	_emitPanicMethodArm(ifaceType, dispatch) {
		if (
			!this.mod.funcMap.has(dispatch) ||
			this.mod.getTypesImplementingInterface(ifaceType).length === 0
		)
			return;
		this.pushInstruction({ op: "local.get", index: 0 });
		this._emitInterfaceTypeTest(ifaceType);
		this.ops(
			iff("void"),
			lget(0),
			callOp(this.mod.resolveFuncIndex(dispatch)),
			"return",
			"end",
		);
	}

	// How a boxed value prints in a panic message: its `kind` is `bool`,
	// `int`, `uint`, `float`, `complex64`, `complex128`, or `string`; null for
	// a box `printpanicval` shows by address or `[panic object]`.
	_panicBoxKind(box) {
		// An untyped constant is boxed under its untyped kind (`panic(42)`).
		// A type switch or assertion can box a kind under its bare type
		// expression (`case int:`): a universe name is the basic kind itself,
		// and a user name resolves through the checker's table like a named
		// type, so it prints with its name.
		const goType =
			box.goType.kind === "TypeName"
				? (this.mod.checker?.types?.get(box.goType.name) ?? {
						kind: "basic",
						name: box.goType.name,
					})
				: box.goType;
		const base =
			goType.kind === "untyped"
				? { kind: "basic", name: goType.base }
				: namedBase(goType, this.mod.checker);
		const name = base?.kind === "basic" ? base.name : null;
		if (name === "bool") return "bool";
		if (name === "string") return "string";
		if (name === "float32" || name === "float64") return "float";
		if (name === "complex64" || name === "complex128") return name;
		if (name === "byte" || name?.startsWith("uint")) return "uint";
		if (name === "rune" || /^int(8|16|32|64)?$/.test(name ?? "")) return "int";
		return null;
	}

	// The boxed basic value on the stack, of wasm type `wType`, as text.
	_emitPanicScalarText(kind, wType) {
		const emit = (ins) => this.pushInstruction(ins);
		const mod = this.mod;
		const call = (funcIndex) => emit({ op: "call", funcIndex });
		switch (kind) {
			case "string":
				return;
			case "bool":
				emit({ op: "if", blockType: "externref" });
				this._pushStringConst("true");
				emit("else");
				this._pushStringConst("false");
				emit("end");
				return;
			case "float":
				if (wType === "f32") emit("f64.promote_f32");
				call(mod.getStrFromF64ImportIndex());
				return;
			case "complex64":
			case "complex128":
				this._emitPanicComplexText(kind, wType);
				return;
			case "uint":
				if (wType === "i32") emit("i64.extend_i32_u");
				call(mod.getStrFromU64ImportIndex());
				return;
			default:
				call(
					wType === "i64"
						? mod.getStrFromI64ImportIndex()
						: mod.getStrFromI32ImportIndex(),
				);
		}
	}

	// Formats the complex struct on the stack as `re+imi` (without outer
	// parentheses, which `_emitPanicText` supplies).
	_emitPanicComplexText(kind, wType) {
		const emit = (ins) => this.pushInstruction(ins);
		const mod = this.mod;
		const info = mod.getComplexType(kind);
		const cTmp = this.acquireTemp(wType);
		const reTmp = this.acquireTemp("f64");
		const imTmp = this.acquireTemp("f64");
		const outTmp = this.acquireTemp("externref");

		emit({ op: "local.set", index: cTmp });
		emit({ op: "local.get", index: cTmp });
		emit("ref.is_null");
		emit({ op: "if", blockType: "void" });
		emit({ op: "f64.const", value: 0 });
		emit({ op: "local.set", index: reTmp });
		emit({ op: "f64.const", value: 0 });
		emit({ op: "local.set", index: imTmp });
		emit("else");
		for (const [fieldIndex, dst] of [
			[0, reTmp],
			[1, imTmp],
		]) {
			emit({ op: "local.get", index: cTmp });
			emit({ op: "struct.get", typeIndex: info.typeIndex, fieldIndex });
			if (info.elemWType === "f32") emit("f64.promote_f32");
			emit({ op: "local.set", index: dst });
		}
		emit("end");

		emit({ op: "local.get", index: reTmp });
		emit({ op: "call", funcIndex: mod.getStrFromF64ImportIndex() });
		emit({ op: "local.set", index: outTmp });

		// Prefix `+` unless `im` is `+Inf` (already `+Inf`) or a non-NaN value
		// with its sign bit set (`-0`, negative finite, `-Inf`).
		emit({ op: "local.get", index: imTmp });
		emit({ op: "local.get", index: imTmp });
		emit("f64.eq");
		emit({ op: "local.get", index: imTmp });
		emit("i64.reinterpret_f64");
		emit({ op: "i64.const", value: 0n });
		emit("i64.lt_s");
		emit("i32.and");
		emit({ op: "local.get", index: imTmp });
		emit({ op: "f64.const", value: Infinity });
		emit("f64.eq");
		emit("i32.or");
		emit("i32.eqz");
		emit({ op: "if", blockType: "void" });
		emit({ op: "local.get", index: outTmp });
		this._pushStringConst("+");
		emit({ op: "call", funcIndex: mod.getStringConcatImportIndex() });
		emit({ op: "local.set", index: outTmp });
		emit("end");

		emit({ op: "local.get", index: outTmp });
		emit({ op: "local.get", index: imTmp });
		emit({ op: "call", funcIndex: mod.getStrFromF64ImportIndex() });
		emit({ op: "call", funcIndex: mod.getStringConcatImportIndex() });
		this._pushStringConst("i");
		emit({ op: "call", funcIndex: mod.getStringConcatImportIndex() });

		this.releaseTemp(outTmp, "externref");
		this.releaseTemp(imTmp, "f64");
		this.releaseTemp(reTmp, "f64");
		this.releaseTemp(cTmp, wType);
	}

	// `any_eq` arm for two arrays of one wasm array type (an array stored in
	// an interface is the array ref itself): equal lengths and elements.
	_emitAnyArrayEqArm(arrInfo) {
		const ref = refType(arrInfo.typeIndex);
		for (const idx of [0, 1]) {
			this.ops(lget(idx), refTest(arrInfo.typeIndex));
		}
		this.ops("i32.and", iff("void"));
		const a1 = this.allocLocal(null, ref);
		const a2 = this.allocLocal(null, ref);
		for (const [src, dst] of [
			[0, a1],
			[1, a2],
		]) {
			this.ops(lget(src), refCast(arrInfo.typeIndex), lset(dst));
		}
		const len = this.allocLocal(null, "i32");
		this.ops(
			lget(a1),
			"array.len",
			ltee(len),
			lget(a2),
			"array.len",
			"i32.ne",
			iff("void"),
			i32c(0),
			"return",
			"end",
		);
		const i = this.allocLocal(null, "i32");
		const e1 = this.allocLocal(null, arrInfo.elemWType);
		const e2 = this.allocLocal(null, arrInfo.elemWType);
		this.ops(
			i32c(0),
			lset(i),
			block("void"),
			loop("void"),
			lget(i),
			lget(len),
			"i32.ge_u",
			brIf(1),
		);
		for (const [arr, dst] of [
			[a1, e1],
			[a2, e2],
		]) {
			this.ops(lget(arr), lget(i), arrayGet(arrInfo.typeIndex), lset(dst));
		}
		this.emitKeyEq(e1, e2, arrInfo.elemGoType);
		this.ops(
			"i32.eqz",
			iff("void"),
			i32c(0),
			"return",
			"end",
			lget(i),
			i32c(1),
			"i32.add",
			lset(i),
			br(0),
			"end",
			"end",
			i32c(1),
			"return",
			"end",
		);
	}

	// `any_hash` arm for an array: the wasm array type, then each element,
	// as `emitKeyHash` combines a static array key (so equal arrays under
	// `any_eq` hash equal).
	_emitAnyArrayHashArm(arrInfo) {
		const ref = refType(arrInfo.typeIndex);
		this.ops(lget(0), refTest(arrInfo.typeIndex), iff("void"));
		const arr = this.allocLocal(null, ref);
		const h = this.allocLocal(null, "i32");
		const i = this.allocLocal(null, "i32");
		const e = this.allocLocal(null, arrInfo.elemWType);
		this.ops(
			lget(0),
			refCast(arrInfo.typeIndex),
			lset(arr),
			i32c(arrInfo.typeIndex),
			lset(h),
			i32c(0),
			lset(i),
			block("void"),
			loop("void"),
			lget(i),
			lget(arr),
			"array.len",
			"i32.ge_u",
			brIf(1),
			lget(arr),
			lget(i),
			arrayGet(arrInfo.typeIndex),
			lset(e),
			lget(h),
			i32c(31),
			"i32.mul",
		);
		this.emitKeyHash(e, arrInfo.elemGoType);
		this.ops(
			"i32.add",
			lset(h),
			lget(i),
			i32c(1),
			"i32.add",
			lset(i),
			br(0),
			"end",
			"end",
			lget(h),
			"return",
			"end",
		);
	}

	emitRuntimeHelper(fn) {
		const errInfo = this.mod.getStructType(ERROR_STRUCT);
		switch (fn._isRuntimeHelper) {
			case "any_eq": {
				const bothNull = () => {
					this.ops(lget(0), "ref.is_null", lget(1), "ref.is_null");
				};
				bothNull();
				this.ops("i32.and", iff("void"), i32c(1), "return", "end");
				bothNull();
				this.ops(
					"i32.or",
					iff("void"),
					i32c(0),
					"return",
					"end",

					// Check unhashable / uncomparable types
				);
				const checkUncomparable = (typeIndex) => {
					this.ops(
						lget(0),
						{ op: "ref.test", typeIndex },
						lget(1),
						{ op: "ref.test", typeIndex },
						"i32.or",
						iff("void"),
					);
					this.emitPanic("runtime error: comparing uncomparable type");
					this.pushInstruction("end");
				};
				for (const s of this.mod.sliceTypes.values())
					checkUncomparable(s.typeIndex);
				for (const m of this.mod.mapTypes.values())
					checkUncomparable(m.typeIndex);
				for (const c of this.mod.closureTypes.values())
					checkUncomparable(c.typeIndex);
				for (const b of this.mod.ifaceBoxTypes.values()) {
					if (isUnhashableGoType(b.goType, this.mod.checker))
						checkUncomparable(b.typeIndex);
				}
				for (const a of this.mod.arrayTypes.values()) {
					if (isUnhashableGoType(a.elemGoType, this.mod.checker))
						checkUncomparable(a.typeIndex);
				}

				// Boxed values compare by value (Go: any(3) == any(3), struct values, etc.).
				for (const box of this.mod.ifaceBoxTypes.values()) {
					if (isUnhashableGoType(box.goType, this.mod.checker)) continue;
					for (const idx of [0, 1]) {
						this.ops(lget(idx), refTest(box.typeIndex));
					}
					this.ops("i32.and", iff("void"));
					const f1 = this.allocLocal(null, box.wType);
					const f2 = this.allocLocal(null, box.wType);
					for (const [src, dst] of [
						[0, f1],
						[1, f2],
					]) {
						this.ops(
							lget(src),
							refCast(box.typeIndex),
							structGet(box.typeIndex, 0),
							lset(dst),
						);
					}
					this.emitKeyEq(f1, f2, box.goType);
					this.ops("return", "end");
				}

				// Arrays compare element by element.
				for (const a of [...this.mod.arrayTypes.values()]) {
					if (!isUnhashableGoType(a.elemGoType, this.mod.checker))
						this._emitAnyArrayEqArm(a);
				}

				// Strings
				this.ops(
					lget(0),
					callOp(this.mod.getIsStringImportIndex()),
					lget(1),
					callOp(this.mod.getIsStringImportIndex()),
					"i32.and",
					iff("void"),
					lget(0),
					"extern.convert_any",
					lget(1),
					"extern.convert_any",
					callOp(this.mod.getStringCmpImportIndex("==")),
					"return",
					"end",

					// Heap reference equality
					lget(0),
					{ op: "ref.test", heapType: "eq" },
					lget(1),
					{ op: "ref.test", heapType: "eq" },
					"i32.and",
					iff("void"),
					lget(0),
					{ op: "ref.cast", heapType: "eq" },
					lget(1),
					{ op: "ref.cast", heapType: "eq" },
					"ref.eq",
					"return",
					"end",

					i32c(0),
					"return",
				);
				return;
			}
			case "any_ref": {
				// A tagged slice is a fresh header on each conversion to an `any`:
				// its backing array is the identity every copy shares.
				for (const info of this.mod.taggedSliceTypes.values()) {
					this.ops(
						lget(0),
						refTest(info.typeIndex),
						iff("void"),
						lget(0),
						refCast(info.typeIndex),
						structGet(info.typeIndex, 0),
						"return",
						"end",
					);
				}
				// A boxed defined map or func value: the reference inside the box.
				for (const box of this.mod.ifaceBoxTypes.values()) {
					if (
						!isMapType(box.goType, this.mod.checker) &&
						!isFuncType(box.goType, this.mod.checker)
					)
						continue;
					this.ops(
						lget(0),
						refTest(box.typeIndex),
						iff("void"),
						lget(0),
						refCast(box.typeIndex),
						structGet(box.typeIndex, 0),
						"return",
						"end",
					);
				}
				this.ops(lget(0), "return");
				return;
			}
			case "any_hash": {
				this.ops(
					lget(0),
					"ref.is_null",
					iff("void"),
					i32c(0),
					"return",
					"end",

					// Check unhashable types.  `goType` names the dynamic type in the
					// panic, as Go does (`main.S`, `main.L`, `func()`).
				);
				const checkUnhashable = (typeIndex, goType) => {
					this.ops(lget(0), { op: "ref.test", typeIndex }, iff("void"));
					this.emitPanic(
						goType
							? `runtime error: hash of unhashable type ${goTypeName(goType)}`
							: "runtime error: hash of unhashable type",
					);
					this.pushInstruction("end");
				};
				// A slice type first built from source syntax (a `TypeName`) names
				// its element as written.
				const spelled = (t) =>
					t?.kind === "TypeName" ? { kind: "basic", name: t.name } : t;
				// Tagged slices (a defined slice type in an interface) are subtypes
				// of the plain slice type, so they are tested first.
				for (const info of this.mod.taggedSliceTypes.values())
					checkUnhashable(info.typeIndex, info.goType);
				for (const sliceInfo of this.mod.sliceTypes.values())
					checkUnhashable(sliceInfo.typeIndex, {
						kind: "slice",
						elem: spelled(sliceInfo.elemGoType),
					});
				for (const mapInfo of this.mod.mapTypes.values())
					checkUnhashable(mapInfo.typeIndex, {
						kind: "map",
						key: mapInfo.keyGoType,
						value: mapInfo.valGoType,
					});
				for (const closureInfo of this.mod.closureTypes.values())
					checkUnhashable(closureInfo.typeIndex, {
						kind: "func",
						params: closureInfo.sig.params,
						returns: closureInfo.sig.returns,
					});
				for (const box of this.mod.ifaceBoxTypes.values()) {
					if (isUnhashableGoType(box.goType, this.mod.checker))
						checkUnhashable(box.typeIndex, box.goType);
				}
				for (const arrInfo of this.mod.arrayTypes.values()) {
					if (isUnhashableGoType(arrInfo.elemGoType, this.mod.checker))
						checkUnhashable(arrInfo.typeIndex);
				}

				// Check boxed values (scalars, struct values)
				for (const box of this.mod.ifaceBoxTypes.values()) {
					if (isUnhashableGoType(box.goType, this.mod.checker)) continue;
					this.ops(lget(0), refTest(box.typeIndex), iff("void"));
					const valLoc = this.allocLocal(null, box.wType);
					this.ops(
						lget(0),
						refCast(box.typeIndex),
						structGet(box.typeIndex, 0),
						lset(valLoc),
						i32c(box.typeIndex),
						i32c(31),
						"i32.mul",
					);
					this.emitKeyHash(valLoc, box.goType);
					this.ops("i32.add", "return", "end");
				}

				// Arrays hash element by element.
				for (const a of [...this.mod.arrayTypes.values()]) {
					if (!isUnhashableGoType(a.elemGoType, this.mod.checker))
						this._emitAnyArrayHashArm(a);
				}

				// Check string
				this.ops(
					lget(0),
					callOp(this.mod.getIsStringImportIndex()),
					iff("void"),
					lget(0),
					"extern.convert_any",
					callOp(this.mod.getStringHashImportIndex()),
					"return",
					"end",

					i32c(0),
					"return",
				);
				return;
			}
			case "ta_fail":
				this._emitTypeAssertFail();
				return;
			case "panic_text":
				this._emitPanicText();
				return;
			case "print_iface":
				this._emitPrintIface();
				return;
			case "panic_nil_text":
			case "panic_nil_type_name":
				this._pushStringConst(
					fn._isRuntimeHelper === "panic_nil_text"
						? PANIC_NIL_TEXT
						: PANIC_NIL_TYPE_NAME,
				);
				this.pushInstruction("return");
				return;
			case "error_msg":
				this.ops(lget(0), structGet(errInfo.typeIndex, 0), "return");
				return;
			case "mk_error":
				// nil message (strconv success) → nil error
				this.ops(
					lget(0),
					"any.convert_extern",
					"ref.is_null",
					iff("void"),
					refNull("any"),
					"return",
					"end",
					lget(0),
					structNew(errInfo.typeIndex),
					"return",
				);
				return;
			case "error_str":
				this.ops(
					lget(0),
					"ref.is_null",
					iff("void"),
					i32c(this.mod.internString("<nil>")),
					callOp(this.mod.getStringImportIndex()),
					"return",
					"end",
					lget(0),
					callOp(this.mod.resolveFuncIndex("__dispatch_error_Error")),
					"return",
				);
				return;
			default:
				throw new Error(`Unknown runtime helper: ${fn._isRuntimeHelper}`);
		}
	}
}
