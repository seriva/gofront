// src/backend/wasm/emit-exprs.js
// FunctionEmitter mixin: expression emission (literals, operators, indexing, conversions).

import { decodeRawBytes } from "../../lexer/lexer.js";
import {
	constFromLit,
	constIntValue,
	constToLit,
	foldConstExpr,
} from "../../typechecker/const-fold.js";
import {
	compositeLitIndices,
	compositeLitMaxIndex,
} from "../../typechecker/types.js";
import { ARRAY_ALLOC_PANIC, MAX_ALLOC_LEN } from "../shared/alloc-limit.js";
import { derefOf } from "../shared/deref-operand.js";
import { elidedAddressOf } from "../shared/elided-address.js";
import { goTypeName } from "../shared/fmt-types.js";
import { namedBase } from "../shared/named-underlying.js";
import { MAX_NEW_FIXED } from "./array-limit.js";
import { emitWasmNative } from "./natives.js";
import {
	getInterfaceMethodList,
	getMapKeyValTypes,
	isAnyType,
	isArrayType,
	isBarePointerToStruct,
	isByteSlice,
	isComplex,
	isComplex64,
	isFuncType,
	isInterfaceType,
	isMapType,
	isNonEmptyInterface,
	isPointerToStruct,
	isRuneSlice,
	isScalarType,
	isSigned,
	isSliceType,
	isStringType,
	isStructType,
	isTaggedSliceType,
	namedBasicName,
	pointerBase,
	toWasmType,
} from "./types.js";

// An untyped integral float constant (`1e18 + 1`) in an integer context is
// emitted from its exact integer value.
function constLitFor(val, targetWasmType) {
	const i = constIntValue(val);
	if (
		val.k === "FLOAT" &&
		i !== null &&
		(targetWasmType === "i64" || targetWasmType === "i32")
	)
		return constToLit({ k: "INT", v: i });
	return constToLit(val);
}

export class ExprsEmitter {
	emitExpr(expr, targetWasmType = null) {
		if (!expr) return;

		if (targetWasmType === "anyref") {
			if (expr.kind === "BasicLit" && expr.litKind === "NIL") {
				this.pushInstruction({ op: "ref.null", heapType: "any" });
				return;
			}

			const goType = this._resolveExprGoType(expr);
			if (isAnyType(goType, this.mod.checker)) {
				this._emitRawExpr(expr, "anyref");
				return;
			}

			if (
				(isStringType(goType, this.mod.checker) && goType?.kind !== "named") ||
				(expr.kind === "BasicLit" && expr.litKind === "STRING")
			) {
				this._emitRawExpr(expr, "externref");
				this.pushInstruction("any.convert_extern");
				return;
			}

			// `*T` in an interface is the struct ref itself (no allocation: the
			// hot Go pattern `var c Collider = &tm`).  A struct *value* is a
			// cloned ref wrapped in a one-field box so T and *T stay distinct
			// for type switches and assertions.
			if (isBarePointerToStruct(goType, this.mod.checker, this.mod)) {
				this._emitRawExpr(expr, this.toWasmType(goType));
				this._emitNilAwareAny(goType, expr);
				return;
			}
			if (isStructType(goType, this.mod.checker, this.mod)) {
				const structWType = this.toWasmType(goType);
				this._emitRawExpr(expr, structWType);
				const isFresh =
					expr.kind === "CompositeLit" ||
					(expr.kind === "UnaryExpr" && expr.op === "*");
				if (!isFresh) {
					const sInfo =
						this._resolveStructInfo(expr) ??
						this.mod.getStructType(goType?.name);
					if (sInfo) {
						this.emitCloneStruct(sInfo, structWType);
					}
				}
				this._emitBoxValue(this.mod.getIfaceBoxType(goType));
				return;
			}

			// A defined func type, and every array and map type, is boxed to keep
			// its identity: arrays and maps share one wasm type across Go types
			// (`[2]int` and `[2]int64`), and a defined func type has methods that
			// interface dispatch must tell from the plain func type.
			if (this._isMethodNamedRef(goType)) {
				const box = this.mod.getIfaceBoxType(this._resolveTestTarget(goType));
				this._emitRawExpr(expr, box.wType);
				// An array stored in an interface is a copy.
				if (isArrayType(box.goType, this.mod.checker))
					this._emitCopyIfValue(expr, goType, box.wType);
				this._emitBoxValue(box);
				return;
			}

			if (
				isSliceType(goType, this.mod.checker) ||
				isFuncType(goType, this.mod.checker)
			) {
				const refWType = this.toWasmType(goType);
				this._emitRawExpr(expr, refWType);
				if (isTaggedSliceType(goType, this.mod.checker))
					this._emitTagSlice(goType, refWType);
				if (isFuncType(goType, this.mod.checker))
					this._emitNilAwareAny(goType, expr);
				return;
			}

			// Scalar type -> box into struct
			// An untyped rune constant boxes as `rune` (int32), like Go.
			const box = this._scalarIfaceBox(goType);
			this._emitRawExpr(expr, box.wType);
			this._emitBoxValue(box);
			return;
		}

		this._emitRawExpr(expr, targetWasmType);
	}

	// Panics with Go's failed type assertion message: the static interface
	// type, the dynamic type of the value in `anyTmp` and the target type.
	_emitTypeAssertPanic(expr, anyTmp) {
		const checker = this.mod.checker;
		const target = this._resolveTestTarget(expr._type ?? expr.type);
		const iface = isNonEmptyInterface(target, checker);
		this.pushInstruction({ op: "local.get", index: anyTmp });
		if (iface) {
			const names = getInterfaceMethodList(target.underlying ?? target)
				.map((m) => m.name)
				.sort();
			this._pushStringConst(names[0] ?? "");
		} else {
			this._pushStringConst(this._assertSrcName(expr.expr?._type));
		}
		// `error` is the universe interface by name (see `isErrorType`).
		this._pushStringConst(
			target.name === "error" ? "error" : goTypeName(target),
		);
		this.pushInstruction({ op: "i32.const", value: iface ? 1 : 0 });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.resolveFuncIndex("__ta_fail"),
		});
		this.pushInstruction("unreachable");
	}

	// The static interface type of an assertion operand as Go names it.
	_assertSrcName(srcType) {
		if (!srcType || !isNonEmptyInterface(srcType, this.mod.checker))
			return "interface {}";
		// `error` is the universe interface by name (see `isErrorType`).
		return srcType.name === "error" ? "error" : goTypeName(srcType);
	}

	// Pushes the interned string `text` as an externref.
	_pushStringConst(text) {
		this.pushInstruction({
			op: "i32.const",
			value: this.mod.internString(text),
		});
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStringImportIndex(),
		});
	}

	// The slice on the stack becomes the tagged subtype of its Go type, so a
	// type test can tell `[]byte` from `[]bool` (see getTaggedSliceType).  The
	// copy shares the backing array; slice headers are immutable.
	_emitTagSlice(goType, refWType) {
		const tagged = this.mod.getTaggedSliceType(
			goType,
			this._getSliceElemType(goType),
		);
		const base = tagged.base;
		const tmp = this.acquireTemp(refWType);
		this.pushInstruction({ op: "local.tee", index: tmp });
		this.pushInstruction("ref.is_null");
		this.pushInstruction({
			op: "if",
			blockType: { kind: "ref", nullable: true, typeIndex: base.typeIndex },
		});
		this.pushInstruction({ op: "global.get", index: base.emptyGlobalIndex });
		this.pushInstruction("else");
		this.pushInstruction({ op: "local.get", index: tmp });
		this.pushInstruction("end");
		this.pushInstruction({ op: "local.set", index: tmp });
		for (let i = 0; i < 4; i++) {
			this.pushInstruction({ op: "local.get", index: tmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: base.typeIndex,
				fieldIndex: i,
			});
		}
		this.pushInstruction({ op: "ref.null", heapType: tagged.tagTypeIndex });
		this.pushInstruction({ op: "struct.new", typeIndex: tagged.typeIndex });
		this.releaseTemp(tmp, refWType);
	}

	// The nullable ref on the stack becomes an interface value: a nil map, func
	// or pointer turns into the marker of its type (never a nil interface).
	_emitNilAwareAny(goType, expr) {
		if (expr.kind === "UnaryExpr" && expr.op === "&") return;
		if (expr.kind === "CompositeLit" || expr.kind === "FuncLit") return;
		const nilBox = this.mod.getNilBoxType(goType);
		const tmp = this.acquireTemp(this.toWasmType(goType));
		this.pushInstruction({ op: "local.tee", index: tmp });
		this.pushInstruction("ref.is_null");
		this.pushInstruction({ op: "if", blockType: "anyref" });
		this.pushInstruction({ op: "global.get", index: nilBox.globalIndex });
		this.pushInstruction("else");
		this.pushInstruction({ op: "local.get", index: tmp });
		this.pushInstruction("end");
		this.releaseTemp(tmp, this.toWasmType(goType));
	}

	// The interface box a scalar of `goType` lives in (see `emitExpr`).
	_scalarIfaceBox(goType) {
		const scalarType = goType?.rune
			? { kind: "basic", name: "int32" }
			: (goType ?? { kind: "basic", name: "int" });
		return this.mod.getIfaceBoxType(scalarType);
	}

	_emitBoxValue(box) {
		this.pushInstruction({
			op: "ref.null",
			heapType: box.tagTypeIndex,
		});
		this.pushInstruction({ op: "struct.new", typeIndex: box.typeIndex });
	}

	_resolveExprGoType(expr) {
		if (expr._type) return expr._type;
		if (expr.kind === "BasicLit") {
			switch (expr.litKind) {
				case "INT":
					return { kind: "basic", name: "int" };
				case "FLOAT":
					return { kind: "basic", name: "float64" };
				case "STRING":
					return { kind: "basic", name: "string" };
				case "BOOL":
					return { kind: "basic", name: "bool" };
				case "NIL":
					return { kind: "nil", name: "nil" };
			}
		}
		if (expr.kind === "ImagLit") {
			return { kind: "untyped", base: "complex128" };
		}
		if (expr.kind === "Ident") {
			const local = this.resolveLocal(expr);
			if (local) return local.goType;
			if (this.cachedGlobals.has(expr.name)) {
				return this.cachedGlobals.get(expr.name).globalInfo.goType;
			}
			const global = this.mod.resolveGlobal(expr.name);
			if (global) return global.goType;
		}
		return null;
	}

	_emitLocalConst(ident, targetWasmType) {
		const lit = constLitFor(ident._const, targetWasmType);
		if (!lit) return false;
		lit._type = ident._type;
		this.emitBasicLit(lit, targetWasmType);
		return true;
	}

	_emitRawExpr(expr, targetWasmType = null) {
		if (expr.kind === "BinaryExpr" || expr.kind === "UnaryExpr") {
			// The checker's exact value (src/typechecker/const-fold.js) when it has one.
			const folded = expr._const
				? constLitFor(expr._const, targetWasmType)
				: foldConstExpr(expr, (name) => this.mod.pkgConsts?.get(name));
			if (folded) {
				folded._type = expr._type;
				this.emitBasicLit(folded, targetWasmType);
				return;
			}
		}
		// A function-local constant is a local slot (so closures can capture it)
		// but reads as the checker's exact value, which adapts to the context.
		if (
			expr.kind === "Ident" &&
			expr._const &&
			this.resolveLocal(expr) &&
			this._emitLocalConst(expr, targetWasmType)
		)
			return;
		if (this._emitFoldedIntConversion(expr, targetWasmType)) return;

		switch (expr.kind) {
			case "BasicLit":
				this.emitBasicLit(expr, targetWasmType);
				break;

			case "ImagLit":
				this.emitImagLit(expr, targetWasmType);
				break;

			case "Ident":
				this.emitIdent(expr, targetWasmType);
				break;

			case "UnaryExpr":
				this.emitUnaryExpr(expr, targetWasmType);
				break;

			case "BinaryExpr":
				this.emitBinaryExpr(expr, targetWasmType);
				break;

			case "CallExpr":
				if (!emitWasmNative(this, expr, targetWasmType))
					this.emitCallExpr(expr, targetWasmType);
				break;

			case "TypeConversion":
				this.emitTypeConversion(expr);
				break;

			case "CompositeLit":
				this.emitCompositeLit(expr);
				break;

			case "SelectorExpr": {
				const deq = this._dequalify(expr);
				if (deq) this.emitIdent(deq, targetWasmType);
				else this.emitSelectorExpr(expr);
				break;
			}

			case "IndexExpr":
				this.emitIndexExpr(expr, targetWasmType);
				break;

			case "SliceExpr":
				this.emitSliceExpr(expr);
				break;

			case "ParenExpr":
				this.emitExpr(expr.expr, targetWasmType);
				break;

			case "FuncLit":
				this.emitFuncLit(expr, targetWasmType);
				break;

			case "EmbedData":
				this.emitEmbedData(expr);
				break;

			case "TypeAssertExpr": {
				const targetGoType = expr._type ?? expr.type;
				const targetWType = targetWasmType ?? this.toWasmType(targetGoType);
				const anyTmp = this.acquireTemp("anyref");
				this.emitExpr(expr.expr, "anyref");
				this.pushInstruction({ op: "local.set", index: anyTmp });

				this.pushInstruction({ op: "local.get", index: anyTmp });
				this._emitTypeTest(targetGoType);
				this.pushInstruction("i32.eqz");
				this.pushInstruction({ op: "if", blockType: "void" });
				this._emitTypeAssertPanic(expr, anyTmp);
				this.pushInstruction("end");

				this.pushInstruction({ op: "local.get", index: anyTmp });
				this._emitTypeCast(targetGoType, targetWType);
				this.releaseTemp(anyTmp, "anyref");
				break;
			}

			default:
				throw new Error(`Unsupported expression kind: ${expr.kind}`);
		}
	}

	// `//go:embed` initialiser (see `lowerEmbeds`). A string is a string-table
	// entry. A []byte is read from a passive data segment into a packed byte
	// array (`array.new_data`, no linear memory) and copied into a fresh
	// `(array (mut i32))`, so each variable owns its bytes. An embed.FS is a
	// struct of its sorted names and one such []byte per file.
	emitEmbedData(node) {
		if (node.as === "fs") {
			this._emitEmbedFs(node);
			return;
		}
		const bytes = node._files[0]?.bytes ?? new Uint8Array(0);
		if (node.as === "string") this._emitEmbedString(bytes);
		else this._emitEmbedBytes(bytes, node._type);
	}

	_emitEmbedString(bytes) {
		this.emitBasicLit({
			kind: "BasicLit",
			litKind: "STRING",
			value: decodeRawBytes(bytes),
		});
	}

	_emitEmbedFs(node) {
		const info = this.mod.getStructType(node._type.name);
		const [names, datas] = info.fields;
		const files = node._files;
		this._emitEmbedSlice(names.goType, files, (f) =>
			this.emitBasicLit({ kind: "BasicLit", litKind: "STRING", value: f.path }),
		);
		const bytesType = this._getSliceElemType(datas.goType);
		this._emitEmbedSlice(datas.goType, files, (f) =>
			this._emitEmbedBytes(f.bytes, bytesType),
		);
		this.pushInstruction({ op: "struct.new", typeIndex: info.typeIndex });
	}

	// Pushes a slice of type `sliceType` with one element per file.
	_emitEmbedSlice(sliceType, files, emitElem) {
		const sliceInfo = this.mod.getSliceType(this._getSliceElemType(sliceType));
		const arrInfo = sliceInfo.arrInfo;
		const arrW = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const arrTmp = this.acquireTemp(arrW);
		this.pushInstruction({ op: "i32.const", value: files.length });
		this.pushInstruction({
			op: "array.new_default",
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: arrTmp });
		files.forEach((f, i) => {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "i32.const", value: i });
			emitElem(f);
			this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
		});
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "i32.const", value: files.length });
		this.pushInstruction({ op: "i32.const", value: files.length });
		this.pushInstruction({ op: "struct.new", typeIndex: sliceInfo.typeIndex });
		this.releaseTemp(arrTmp, arrW);
	}

	// Pushes a fresh `[]byte` (slice type `sliceType`) holding `bytes`.
	_emitEmbedBytes(bytes, sliceType) {
		const sliceInfo = this.mod.getSliceType(this._getSliceElemType(sliceType));
		const arrInfo = sliceInfo.arrInfo;
		const packedIndex = this.mod.getByteArrayType().typeIndex;
		const packedW = { kind: "ref", nullable: true, typeIndex: packedIndex };
		const arrW = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const n = bytes.length;
		const packedTmp = this.acquireTemp(packedW);
		const arrTmp = this.acquireTemp(arrW);
		const iTmp = this.acquireTemp("i32");
		const nTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "i32.const", value: n });
		this.pushInstruction({
			op: "array.new_data",
			typeIndex: packedIndex,
			dataIndex: this.mod.internData(bytes),
		});
		this.pushInstruction({ op: "local.set", index: packedTmp });
		this.pushInstruction({ op: "i32.const", value: n });
		this.pushInstruction({ op: "local.tee", index: nTmp });
		this.pushInstruction({
			op: "array.new_default",
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: arrTmp });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: iTmp });
		this._emitCountedLoop(iTmp, nTmp, () => {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction({ op: "local.get", index: packedTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction({ op: "array.get_u", typeIndex: packedIndex });
			this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "local.set", index: iTmp });
		});
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.get", index: nTmp });
		this.pushInstruction({ op: "local.get", index: nTmp });
		this.pushInstruction({ op: "struct.new", typeIndex: sliceInfo.typeIndex });
		this.releaseTemp(nTmp, "i32");
		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(arrTmp, arrW);
		this.releaseTemp(packedTmp, packedW);
	}

	emitFuncLit(funcLit) {
		const liftedFn = funcLit._liftedFn;
		const globalFuncIdx = liftedFn._globalFuncIndex;
		const closureInfo = this.mod.getClosureType(funcLit._type ?? funcLit);

		// 1. Function reference
		this.pushInstruction({ op: "ref.func", funcIndex: globalFuncIdx });

		// 2. Environment reference
		const capturedNames = Array.from(
			this.captureAnalysis?.capturesByClosure?.get(funcLit) ?? [],
		).sort();

		if (capturedNames.length === 0) {
			this.pushInstruction({ op: "ref.null", heapType: "any" });
		} else {
			const envFields = this._buildEnvFields(capturedNames, funcLit);
			const envInfo = this.mod.getEnvType(envFields);

			for (const field of envFields) {
				const local = this.resolveLocal(field);
				if (!local) {
					throw new Error(
						`Captured variable '${field.name}' not found in locals`,
					);
				}
				this.pushInstruction({ op: "local.get", index: local.index });
				// A non-escaping `range n` index lives in an i32 local, but a
				// closure (such as a range-over-func body) sees a Go `int`.
				if (!field.isBoxed && local.type === "i32" && field.wType === "i64")
					this.pushInstruction("i64.extend_i32_s");
			}

			this.pushInstruction({
				op: "struct.new",
				typeIndex: envInfo.typeIndex,
			});
		}

		// 3. Closure struct
		this.pushInstruction({
			op: "struct.new",
			typeIndex: closureInfo.typeIndex,
		});
	}

	emitCompositeLit(lit) {
		const addr = elidedAddressOf(lit, this.mod.checker);
		if (addr) {
			this._emitAddressOf(addr.operand);
			return;
		}
		const litType = lit._type ?? lit.typeExpr?._type ?? lit.typeExpr;
		if (
			litType?.kind === "simd" ||
			litType?.name === "simd.F32x4" ||
			litType?.underlying?.kind === "simd" ||
			(lit.typeExpr?.kind === "SelectorExpr" &&
				lit.typeExpr.field === "F32x4" &&
				lit.typeExpr.expr?.name === "simd")
		) {
			this.emitSimdCompositeLit(lit);
			return;
		}
		if (isMapType(litType, this.mod.checker)) {
			const { keyType, valType } = getMapKeyValTypes(litType, this.mod.checker);
			const mapInfo = this.mod.getMapType(keyType, valType);
			const count = lit.elems?.length ?? 0;
			this.pushInstruction({ op: "i32.const", value: count });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(mapInfo.makeFuncName),
			});
			if (count > 0) {
				const mTmp = this.acquireTemp(mapInfo.wType);
				this.pushInstruction({ op: "local.set", index: mTmp });
				for (const elem of lit.elems) {
					this.pushInstruction({ op: "local.get", index: mTmp });
					this.emitExpr(elem.key, mapInfo.keyWType);
					this.emitExpr(elem.value, mapInfo.valWType);
					this._emitCopyIfValue(elem.value, valType, mapInfo.valWType);
					this.pushInstruction({
						op: "call",
						funcIndex: this.mod.resolveFuncIndex(mapInfo.setFuncName),
					});
				}
				this.pushInstruction({ op: "local.get", index: mTmp });
				this.releaseTemp(mTmp, mapInfo.wType);
			}
			return;
		}

		if (isSliceType(litType, this.mod.checker)) {
			const elemType = this._getArrayElemType(litType);
			const sliceInfo = this.mod.getSliceType(elemType);
			const elems = lit.elems ?? [];
			const count = compositeLitMaxIndex(elems) + 1;
			// A length a WasmGC array cannot hold panics as `make` does; the
			// `i32.const` below would wrap it.
			if (count >= MAX_ALLOC_LEN) {
				this.emitPanic("runtime error: makeslice: len out of range");
				return;
			}
			this._emitArrayLitElems(elems, elemType, sliceInfo.arrInfo, count);
			this.pushInstruction({ op: "i32.const", value: 0 }); // offset
			this.pushInstruction({ op: "i32.const", value: count }); // len
			this.pushInstruction({ op: "i32.const", value: count }); // cap
			this.pushInstruction({
				op: "struct.new",
				typeIndex: sliceInfo.typeIndex,
			});
			return;
		}

		if (isArrayType(litType, this.mod.checker)) {
			const elemType = this._getArrayElemType(litType);
			const arrInfo = this.mod.getArrayType(elemType);
			const elems = lit.elems ?? [];
			const count = compositeLitMaxIndex(elems) + 1;
			const targetSize = this._getArraySize(litType, count);
			// No WasmGC array holds that many; `i32.const` would wrap it.
			if (targetSize >= MAX_ALLOC_LEN) {
				this.emitPanic(ARRAY_ALLOC_PANIC);
				return;
			}
			this._emitArrayLitElems(elems, elemType, arrInfo, targetSize);
			return;
		}

		const typeName =
			lit.typeExpr?.name ??
			(litType?.kind === "named" ? litType.name : litType?.name);
		let structInfo = typeName ? this.mod.getStructType(typeName) : null;
		if (!structInfo) {
			structInfo = this._resolveStructInfo(lit);
		}
		if (!structInfo) {
			throw new Error(`Unknown struct in CompositeLit: ${typeName}`);
		}

		const fields = structInfo.fields;
		const map = new Map();
		let isKeyed = false;

		for (const elem of lit.elems ?? []) {
			if (elem.kind === "KeyValueExpr") {
				isKeyed = true;
				map.set(elem.key.name, elem.value);
			}
		}

		for (let i = 0; i < fields.length; i++) {
			const f = fields[i];
			if (isKeyed) {
				if (!f.blank && map.has(f.name)) {
					this._emitFieldInit(map.get(f.name), f);
				} else {
					this.emitZeroValue(f.goType, f.wType);
				}
			} else {
				if (i < (lit.elems?.length ?? 0)) {
					this._emitFieldInit(lit.elems[i], f);
				} else {
					this.emitZeroValue(f.goType, f.wType);
				}
			}
		}

		this.pushInstruction({
			op: "struct.new",
			typeIndex: structInfo.typeIndex,
		});
	}

	// Pushes a new array of `size` elements built from literal `elems`.
	// Keyed elements (`{2: 7}`) go to their index; every other slot is the
	// element zero value.  With ascending keys and at most
	// MAX_NEW_FIXED elements this is one `array.new_fixed`; otherwise the
	// array is allocated first and the elements are stored in source order
	// (Go evaluates them left to right whatever their keys).
	_emitArrayLitElems(elems, elemType, arrInfo, size) {
		const indices = compositeLitIndices(elems);
		const ascending = indices.every((v, i) => i === 0 || v > indices[i - 1]);
		const value = (e) => (e.kind === "KeyValueExpr" ? e.value : e);
		const emitElem = (e) => {
			this.emitExpr(e, arrInfo.elemWType);
			// Copy by the element type: a struct stored in an `any` element
			// is already boxed, and a keyed element wraps its value.
			this._emitCopyIfValue(e, elemType, arrInfo.elemWType);
		};
		if (ascending && size <= MAX_NEW_FIXED) {
			const slots = new Array(size).fill(null);
			elems.forEach((e, i) => {
				slots[indices[i]] = value(e);
			});
			for (const e of slots) {
				if (e) emitElem(e);
				else this.emitZeroValue(elemType, arrInfo.elemWType);
			}
			this.pushInstruction({
				op: "array.new_fixed",
				typeIndex: arrInfo.typeIndex,
				size,
			});
			return;
		}
		const wType = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const arr = this.acquireTemp(wType);
		const set = (idx, emit) => {
			this.pushInstruction({ op: "local.get", index: arr });
			this.pushInstruction({ op: "i32.const", value: idx });
			emit();
			this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
		};
		this.pushInstruction({ op: "i32.const", value: size });
		this.pushInstruction({
			op: "array.new_default",
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: arr });
		// Numeric zero values are the array default; others are stored.
		if (typeof arrInfo.elemWType !== "string") {
			const given = new Set(indices);
			for (let i = 0; i < size; i++)
				if (!given.has(i))
					set(i, () => this.emitZeroValue(elemType, arrInfo.elemWType));
		}
		elems.forEach((e, i) => {
			set(indices[i], () => emitElem(value(e)));
		});
		this.pushInstruction({ op: "local.get", index: arr });
		this.releaseTemp(arr, wType);
	}

	// A struct literal field initialiser; array values are copied in.
	_emitFieldInit(value, f) {
		this.emitExpr(value, f.wType);
		this._emitCopyIfValue(value, f.goType, f.wType);
	}

	// With a pointer on the stack, branches to the function's `nil` block
	// (_openNilBlock) when it is null.  Outside one, the access traps.
	_emitNilCheck(goType) {
		if (!this._isPointerGoType(goType)) return;
		this._emitNilBranch();
	}

	_emitNilBranch() {
		const depth = this.resolveBranchDepthToRole("nil");
		if (depth == null) return;
		this.pushInstruction({ op: "br_on_null", depth });
	}

	// Emits the struct (or struct pointer) a field access or store goes
	// through, nil-checked.  A `*p` base is the pointee itself, not the copy a
	// value read of `*p` makes, so a store through it lands in the pointee.
	// Every selector read and every field store/op-assign/inc-dec starts here.
	emitSelectorBase(node, wType = null, goType = node._type) {
		const pointer = this._structDerefPointer(node);
		if (pointer) {
			this.emitSelectorBase(pointer);
			return;
		}
		this.emitExpr(node, wType ?? this.toWasmType(goType));
		this._emitNilCheck(goType);
	}

	// For `*p` (possibly parenthesised) with `p` pointing at a struct, the
	// pointer `p`, which is the struct's own reference; otherwise null.
	_structDerefPointer(node) {
		let base = node;
		while (base?.kind === "ParenExpr") base = base.expr;
		if (
			(base?.kind !== "UnaryExpr" || base.op !== "*") &&
			base?.kind !== "StarExpr"
		)
			return null;
		const operand = base.operand ?? base.expr;
		return this._derefStructInfo(operand) ? operand : null;
	}

	emitSelectorExpr(expr) {
		const structInfo = this._resolveStructInfo(expr.expr);
		if (!structInfo) {
			if (expr.expr?.kind === "Ident" && expr.expr._type?.kind === "namespace")
				throw new Error(
					`${expr.expr.name}.${expr.field} cannot be used as a value in WASM`,
				);
			throw new Error(`Cannot resolve struct for selector: ${expr.field}`);
		}
		const path = this._resolveFieldPath(structInfo, expr.field);
		if (!path) {
			throw new Error(
				`Unknown field '${expr.field}' on struct '${structInfo.name}'`,
			);
		}

		this.emitSelectorBase(expr.expr);

		for (let i = 0; i < path.length; i++) {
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
	}

	emitIndexExpr(expr, targetWasmType = null) {
		const baseNode = expr.expr;
		const baseType = baseNode._type ?? this._resolveExprGoType(baseNode);

		if (isMapType(baseType, this.mod.checker)) {
			const { keyType, valType } = getMapKeyValTypes(
				baseType,
				this.mod.checker,
			);
			const mapInfo = this.mod.getMapType(keyType, valType);
			this.emitExpr(baseNode, mapInfo.wType);
			this.emitExpr(expr.index, mapInfo.keyWType);
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.resolveFuncIndex(mapInfo.getFuncName),
			});
			return;
		}

		const sharedInfo = this._sharedInfo(baseType);
		if (sharedInfo) {
			this.emitSharedIndexExpr(expr, sharedInfo, targetWasmType);
			return;
		}

		const isSlice = isSliceType(baseType, this.mod.checker);
		const isArr = isArrayType(baseType, this.mod.checker);
		const isPtrToArr =
			baseType?.kind === "pointer" &&
			isArrayType(baseType.base, this.mod.checker);

		const isStr = isStringType(baseType, this.mod.checker);

		if (isStr) {
			const strTmp = this.acquireTemp("externref");
			this.emitExpr(baseNode, "externref");
			this.pushInstruction({ op: "local.tee", index: strTmp });

			this._emitCheckedIndex(expr.index, () => {
				this.pushInstruction({ op: "local.get", index: strTmp });
				this.pushInstruction({
					op: "call",
					funcIndex: this.mod.getStringLenImportIndex(),
				});
			});
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringGetImportIndex(),
			});

			this.releaseTemp(strTmp, "externref");

			if ((targetWasmType ?? "i64") === "i64") {
				this.pushInstruction("i64.extend_i32_u");
			}
			return;
		}

		if (!isSlice && !isArr && !isPtrToArr) {
			throw new Error(
				`Unsupported IndexExpr on type: ${JSON.stringify(baseType)}`,
			);
		}

		const elemGoType = this._getArrayElemType(
			isPtrToArr ? baseType.base : baseType,
		);
		const arrInfo = this.mod.getArrayType(elemGoType);
		const sliceInfo = isSlice ? this.mod.getSliceType(elemGoType) : null;

		this._emitElemAddr(baseNode, expr.index, sliceInfo, arrInfo);
		this.pushInstruction({
			op: "array.get",
			typeIndex: arrInfo.typeIndex,
		});
	}

	// Raises Go's slice-bounds panic.  `lo`, `hi` and `max` are bounds as
	// `_emitIndexExprToI32` returns them, `cap` an i32 local; `form` is
	// described at `__slice_bounds_panic`.  A bound is widened as written: a
	// negative i32 prints negative, an unsigned one unsigned, and a 64-bit one
	// that did not fit an i32 is read from its full value.
	_emitSliceBoundsPanic(lo, hi, max, cap, form) {
		let unsignedBits = 0;
		[lo, hi, max].forEach((bound, k) => {
			const wide = bound.wide != null;
			this.pushInstruction({
				op: "local.get",
				index: wide ? bound.wide : bound.index,
			});
			if (!wide) {
				this.pushInstruction(
					bound.unsigned ? "i64.extend_i32_u" : "i64.extend_i32_s",
				);
			}
			if (bound.unsigned) unsignedBits |= 4 << k;
		});
		this.pushInstruction({ op: "local.get", index: cap });
		this.pushInstruction({ op: "i32.const", value: form | unsignedBits });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getSliceBoundsPanicFuncIndex(),
		});
		this.pushInstruction("unreachable");
	}

	emitSliceExpr(expr) {
		const baseNode = expr.expr;
		const baseType = baseNode._type;
		const isSlice = isSliceType(baseType, this.mod.checker);
		const isArr = isArrayType(baseType, this.mod.checker);
		const isPtrToArr =
			baseType?.kind === "pointer" &&
			isArrayType(baseType.base, this.mod.checker);

		const isStr = isStringType(baseType, this.mod.checker);

		if (isStr) {
			const strTmp = this.acquireTemp("externref");
			this.emitExpr(baseNode, "externref");
			this.pushInstruction({ op: "local.set", index: strTmp });

			const srcLenTmp = this.acquireTemp("i32");
			this.pushInstruction({ op: "local.get", index: strTmp });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringLenImportIndex(),
			});
			this.pushInstruction({ op: "local.set", index: srcLenTmp });

			const lowTmp = this.acquireTemp("i32");
			const highTmp = this.acquireTemp("i32");

			let lowBound = { index: lowTmp };
			if (expr.low) {
				lowBound = this._emitIndexExprToI32(expr.low, lowTmp, true);
			} else {
				this.pushInstruction({ op: "i32.const", value: 0 });
				this.pushInstruction({ op: "local.set", index: lowTmp });
			}

			let highBound = { index: highTmp };
			if (expr.high) {
				highBound = this._emitIndexExprToI32(expr.high, highTmp, true);
			} else {
				this.pushInstruction({ op: "local.get", index: srcLenTmp });
				this.pushInstruction({ op: "local.set", index: highTmp });
			}

			// Bounds check: 0 <= low <= high <= srcLenTmp
			this.pushInstruction({ op: "local.get", index: lowTmp });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction("i32.lt_s");
			this.pushInstruction({ op: "local.get", index: highTmp });
			this.pushInstruction({ op: "local.get", index: lowTmp });
			this.pushInstruction("i32.lt_s");
			this.pushInstruction("i32.or");
			this.pushInstruction({ op: "local.get", index: highTmp });
			this.pushInstruction({ op: "local.get", index: srcLenTmp });
			this.pushInstruction("i32.gt_u");
			this.pushInstruction("i32.or");

			this.pushInstruction({ op: "if", blockType: "void" });
			this._emitSliceBoundsPanic(
				lowBound,
				highBound,
				{ index: srcLenTmp },
				srcLenTmp,
				2,
			);
			this.pushInstruction("end");

			this.pushInstruction({ op: "local.get", index: strTmp });
			this.pushInstruction({ op: "local.get", index: lowTmp });
			this.pushInstruction({ op: "local.get", index: highTmp });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringSliceImportIndex(),
			});

			this._releaseBound(highBound);
			this._releaseBound(lowBound);
			this.releaseTemp(highTmp, "i32");
			this.releaseTemp(lowTmp, "i32");
			this.releaseTemp(srcLenTmp, "i32");
			this.releaseTemp(strTmp, "externref");
			return;
		}

		if (!isSlice && !isArr && !isPtrToArr) {
			throw new Error(
				`Unsupported SliceExpr on type: ${JSON.stringify(baseType)}`,
			);
		}

		const elemGoType = this._getArrayElemType(
			isPtrToArr ? baseType.base : baseType,
		);
		const arrInfo = this.mod.getArrayType(elemGoType);
		const sliceInfo = this.mod.getSliceType(elemGoType);

		const arrTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
		const srcOffTmp = this.acquireTemp("i32");
		const srcLenTmp = this.acquireTemp("i32");
		const srcCapTmp = this.acquireTemp("i32");

		if (isSlice) {
			const sliceWType = {
				kind: "ref",
				nullable: true,
				typeIndex: sliceInfo.typeIndex,
			};
			const sliceTmp = this.acquireTemp(sliceWType);
			this.emitExpr(baseNode, sliceWType);
			this.pushInstruction({ op: "local.set", index: sliceTmp });

			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 2,
			});
			this.pushInstruction({ op: "local.set", index: srcLenTmp });
			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 3,
			});
			this.pushInstruction({ op: "local.set", index: srcCapTmp });
			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 1,
			});
			this.pushInstruction({ op: "local.set", index: srcOffTmp });
			this.pushInstruction({ op: "local.get", index: sliceTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 0,
			});
			this.pushInstruction({ op: "local.set", index: arrTmp });
			this.releaseTemp(sliceTmp, sliceWType);
		} else {
			const arrWType = {
				kind: "ref",
				nullable: true,
				typeIndex: arrInfo.typeIndex,
			};
			this.emitExpr(baseNode, arrWType);
			this.pushInstruction({ op: "local.set", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction("array.len");
			this.pushInstruction({ op: "local.tee", index: srcLenTmp });
			this.pushInstruction({ op: "local.set", index: srcCapTmp });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.set", index: srcOffTmp });
		}

		const lowTmp = this.acquireTemp("i32");
		let lowBound = { index: lowTmp };
		if (expr.low) {
			lowBound = this._emitIndexExprToI32(expr.low, lowTmp, true);
		} else {
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.set", index: lowTmp });
		}

		const highTmp = this.acquireTemp("i32");
		let highBound = { index: highTmp };
		if (expr.high) {
			highBound = this._emitIndexExprToI32(expr.high, highTmp, true);
		} else {
			this.pushInstruction({ op: "local.get", index: srcLenTmp });
			this.pushInstruction({ op: "local.set", index: highTmp });
		}

		const maxTmp = this.acquireTemp("i32");
		let maxBound = { index: maxTmp };
		if (expr.max) {
			maxBound = this._emitIndexExprToI32(expr.max, maxTmp, true);
		} else {
			this.pushInstruction({ op: "local.get", index: srcCapTmp });
			this.pushInstruction({ op: "local.set", index: maxTmp });
		}

		// Bounds check: 0 <= low <= high <= max <= srcCap
		this.pushInstruction({ op: "local.get", index: lowTmp });
		this.pushInstruction({ op: "local.get", index: highTmp });
		this.pushInstruction("i32.gt_u");
		this.pushInstruction({ op: "local.get", index: highTmp });
		this.pushInstruction({ op: "local.get", index: maxTmp });
		this.pushInstruction("i32.gt_u");
		this.pushInstruction("i32.or");
		this.pushInstruction({ op: "local.get", index: maxTmp });
		this.pushInstruction({ op: "local.get", index: srcCapTmp });
		this.pushInstruction("i32.gt_u");
		this.pushInstruction("i32.or");

		this.pushInstruction({ op: "if", blockType: "void" });
		this._emitSliceBoundsPanic(
			lowBound,
			highBound,
			maxBound,
			srcCapTmp,
			(expr.max ? 1 : 0) | (isSlice ? 0 : 2),
		);
		this.pushInstruction("end");

		this.pushInstruction({ op: "local.get", index: arrTmp });

		this.pushInstruction({ op: "local.get", index: srcOffTmp });
		this.pushInstruction({ op: "local.get", index: lowTmp });
		this.pushInstruction("i32.add");

		this.pushInstruction({ op: "local.get", index: highTmp });
		this.pushInstruction({ op: "local.get", index: lowTmp });
		this.pushInstruction("i32.sub");

		this.pushInstruction({ op: "local.get", index: maxTmp });
		this.pushInstruction({ op: "local.get", index: lowTmp });
		this.pushInstruction("i32.sub");

		this.pushInstruction({
			op: "struct.new",
			typeIndex: sliceInfo.typeIndex,
		});

		this._releaseBound(maxBound);
		this._releaseBound(highBound);
		this._releaseBound(lowBound);
		this.releaseTemp(maxTmp, "i32");
		this.releaseTemp(highTmp, "i32");
		this.releaseTemp(lowTmp, "i32");
		this.releaseTemp(srcCapTmp, "i32");
		this.releaseTemp(srcLenTmp, "i32");
		this.releaseTemp(srcOffTmp, "i32");
		this.releaseTemp(arrTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
	}

	// Emits `i = 0; while i < n { body; i++ }`, or with `backward` the mirror
	// `i = n - 1; while i >= 0 { body; i-- }` (for overlapping copies). The
	// helper owns the block/loop pair, so `body` never sees branch depths.
	_emitIndexedCopyLoop(iTmp, nTmp, body, { backward = false } = {}) {
		if (backward) {
			this.pushInstruction({ op: "local.get", index: nTmp });
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction("i32.sub");
		} else {
			this.pushInstruction({ op: "i32.const", value: 0 });
		}
		this.pushInstruction({ op: "local.set", index: iTmp });

		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: iTmp });
		if (backward) {
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction("i32.lt_s");
		} else {
			this.pushInstruction({ op: "local.get", index: nTmp });
			this.pushInstruction("i32.ge_s");
		}
		this.pushInstruction({ op: "br_if", depth: 1 });

		body();

		this.pushInstruction({ op: "local.get", index: iTmp });
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction(backward ? "i32.sub" : "i32.add");
		this.pushInstruction({ op: "local.set", index: iTmp });
		this.pushInstruction({ op: "br", depth: 0 });
		this.pushInstruction("end");
		this.pushInstruction("end");
	}

	_emitArrayCopy(arrInfo, elemGoType) {
		const isValStruct =
			isStructType(elemGoType, this.mod.checker, this.mod) &&
			!isPointerToStruct(elemGoType, this.mod.checker, this.mod);
		const isValArray =
			elemGoType?.kind !== "pointer" &&
			isArrayType(elemGoType, this.mod.checker);

		if (!isValStruct && !isValArray) {
			this.pushInstruction({
				op: "array.copy",
				typeIndexDst: arrInfo.typeIndex,
				typeIndexSrc: arrInfo.typeIndex,
			});
			return;
		}

		const lenTmp = this.acquireTemp("i32");
		const srcOffTmp = this.acquireTemp("i32");
		const srcArrTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
		const dstOffTmp = this.acquireTemp("i32");
		const dstArrTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});

		this.pushInstruction({ op: "local.set", index: lenTmp });
		this.pushInstruction({ op: "local.set", index: srcOffTmp });
		this.pushInstruction({ op: "local.set", index: srcArrTmp });
		this.pushInstruction({ op: "local.set", index: dstOffTmp });
		this.pushInstruction({ op: "local.set", index: dstArrTmp });

		const iTmp = this.acquireTemp("i32");

		// If copying within the same array and shifting right (dstOff > srcOff),
		// copy backwards to prevent clobbering overlapping elements.
		this.pushInstruction({ op: "local.get", index: dstArrTmp });
		this.pushInstruction({ op: "local.get", index: srcArrTmp });
		this.pushInstruction("ref.eq");
		this.pushInstruction({ op: "local.get", index: dstOffTmp });
		this.pushInstruction({ op: "local.get", index: srcOffTmp });
		this.pushInstruction("i32.gt_u");
		this.pushInstruction("i32.and");
		this.pushInstruction({ op: "if", blockType: "void" });

		const srcTmp = this.acquireTemp(arrInfo.elemWType);
		const dstIdxTmp = this.acquireTemp("i32");

		const copyElem = () => {
			this.pushInstruction({ op: "local.get", index: srcArrTmp });
			this.pushInstruction({ op: "local.get", index: srcOffTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
			this.pushInstruction({ op: "local.set", index: srcTmp });

			this.pushInstruction({ op: "local.get", index: dstOffTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "local.set", index: dstIdxTmp });

			this._emitSlotElemStore(
				arrInfo,
				elemGoType,
				dstArrTmp,
				dstIdxTmp,
				srcTmp,
				true,
			);
		};

		// Backwards copy: i from lenTmp - 1 down to 0
		this._emitIndexedCopyLoop(iTmp, lenTmp, copyElem, { backward: true });

		this.pushInstruction("else");

		// Forwards copy: i from 0 up to lenTmp - 1
		this._emitIndexedCopyLoop(iTmp, lenTmp, copyElem);

		this.pushInstruction("end");

		this.releaseTemp(srcTmp, arrInfo.elemWType);
		this.releaseTemp(dstIdxTmp, "i32");
		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(dstArrTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
		this.releaseTemp(dstOffTmp, "i32");
		this.releaseTemp(srcArrTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
		this.releaseTemp(srcOffTmp, "i32");
		this.releaseTemp(lenTmp, "i32");
	}

	// Writes the elem value held in `vTmp` into the slot `arrTmp[idxTmp]`: a
	// slot holding a live element of a type some code takes an element address
	// of has the value copied into it in place, so `&a[i]` taken earlier still
	// sees the stored element; a null slot takes the value itself.  When
	// `cloneValue` (the value must be copied into the storage it is placed
	// in, as Go copies it), a placed value is cloned first; a value the caller
	// already copied (its node went through `_emitCopyIfValue`) passes
	// false.  An elem type no address is taken of is stored with a plain
	// `array.set` (cloned when `cloneValue`), as before.
	_emitSlotElemStore(arrInfo, elemGoType, arrTmp, idxTmp, vTmp, cloneValue) {
		const isValArray = this._isValueArray(elemGoType);
		const isValStruct = this._isValueStruct(elemGoType);
		const sInfo =
			isValStruct && !isValArray
				? (this._resolveStructInfo({ _type: elemGoType }) ??
					this.mod.getStructType(
						elemGoType?.name ??
							(elemGoType?.kind === "named" ? elemGoType.name : null),
					))
				: null;
		const clone = () => {
			if (isValArray) this.emitCopyArray(elemGoType);
			else if (sInfo) this.emitCloneStruct(sInfo, arrInfo.elemWType);
		};
		const held =
			this.mod.lowerResult?.elemAddrTaken && (isValArray || sInfo != null);
		if (!held) {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: idxTmp });
			this.pushInstruction({ op: "local.get", index: vTmp });
			if (cloneValue) clone();
			this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
			return;
		}
		const eWType = arrInfo.elemWType;
		const d = this.acquireTemp(eWType);
		const s = this.acquireTemp(eWType);
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
		this.pushInstruction("ref.is_null");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "local.get", index: vTmp });
		if (cloneValue) clone();
		this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
		this.pushInstruction("else");
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "local.get", index: idxTmp });
		this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
		this.pushInstruction({ op: "local.set", index: d });
		this.pushInstruction({ op: "local.get", index: vTmp });
		this.pushInstruction({ op: "local.set", index: s });
		if (isValArray) this._emitArrayElemsInto(elemGoType, d, s);
		else this._emitStructFieldsInto(sInfo, d, s);
		this.pushInstruction("end");
		this.releaseTemp(s, eWType);
		this.releaseTemp(d, eWType);
	}

	// True when `expr` can be evaluated as an i32 without losing information:
	// i32-backed locals (induction variables, narrow ints), small literals,
	// `len`/`cap`, `+`/`-`/`*` over such operands whose value range provably
	// fits an i32 (`_i32Range`), or any expression whose Go type already
	// lowers to i32 (where wrapping is Go's own).  Everything else goes
	// through the i64 path.
	_isI32IndexExpr(expr) {
		if (!expr) return false;
		switch (expr.kind) {
			case "Ident": {
				const local = this.resolveLocal(expr);
				if (local) return local.type === "i32";
				break;
			}
			case "BasicLit":
				if (expr.litKind === "INT") {
					const v = BigInt(expr.value);
					return v >= 0n && v < 2147483648n;
				}
				break;
			case "ParenExpr":
				return this._isI32IndexExpr(expr.expr);
			case "BinaryExpr":
				if (
					(expr.op === "+" || expr.op === "-" || expr.op === "*") &&
					this.toWasmType(expr._type) !== "i32"
				) {
					return this._i32Range(expr) !== null;
				}
				break;
			case "CallExpr":
				if (expr._builtinName === "len" || expr._builtinName === "cap") {
					return true;
				}
				break;
		}
		return this.toWasmType(expr._type) === "i32";
	}

	// The `[lo, hi]` range (BigInt) an int/int64 `expr` built from literals,
	// `len`/`cap`, i32 locals and `+`/`-`/`*` can take, or null when it is
	// unknown or does not fit an i32 (the arithmetic would wrap there).
	_i32Range(expr) {
		const MIN = -(2n ** 31n);
		const MAX = 2n ** 31n - 1n;
		const fits = (r) => (r[0] >= MIN && r[1] <= MAX ? r : null);
		switch (expr?.kind) {
			case "ParenExpr":
				return this._i32Range(expr.expr);
			case "BasicLit":
				return expr.litKind === "INT"
					? fits([BigInt(expr.value), BigInt(expr.value)])
					: null;
			case "CallExpr":
				return expr._builtinName === "len" || expr._builtinName === "cap"
					? [0n, MAX]
					: null;
			case "Ident": {
				const local = this.resolveLocal(expr);
				if (local?.type !== "i32") return null;
				if (this.toWasmType(expr._type) !== "i32") return [0n, MAX];
				return isSigned(expr._type) ? [MIN, MAX] : [0n, 2n ** 32n - 1n];
			}
			case "BinaryExpr": {
				if (expr.op !== "+" && expr.op !== "-" && expr.op !== "*") return null;
				const l = this._i32Range(expr.left);
				const r = this._i32Range(expr.right);
				if (!l || !r) return null;
				if (expr.op === "+") return fits([l[0] + r[0], l[1] + r[1]]);
				if (expr.op === "-") return fits([l[0] - r[1], l[1] - r[0]]);
				const ps = [l[0] * r[0], l[0] * r[1], l[1] * r[0], l[1] * r[1]];
				ps.sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
				return fits([ps[0], ps[3]]);
			}
		}
		return null;
	}

	// Panics with the generic out-of-range message (shared buffers, SIMD
	// loads) when the condition on the stack is true.
	_emitBoundsBranch() {
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getBoundsPanicFuncIndex(),
		});
		this.pushInstruction("unreachable");
		this.pushInstruction("end");
	}

	// If the condition on the stack is true, panics with Go's index message;
	// `pushIdx64` and `emitLen` push the i64 index and the i32 length, and
	// `unsigned` says the index prints unsigned.
	_emitIndexPanicIf(pushIdx64, emitLen, unsigned = false) {
		this.pushInstruction({ op: "if", blockType: "void" });
		pushIdx64();
		emitLen();
		this.pushInstruction({ op: "i32.const", value: unsigned ? 1 : 0 });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getIndexPanicFuncIndex(),
		});
		this.pushInstruction("unreachable");
		this.pushInstruction("end");
	}

	// Registers an index-check site and pushes its id: a failing check
	// carries the index and this id to the handler, which re-emits `emitLen`
	// for that site (its temps still hold the operand at the branch).
	_pushOobSite(emitLen) {
		this.oobSites ??= [];
		this.oobSites.push(emitLen);
		this.pushInstruction({ op: "i32.const", value: this.oobSites.length - 1 });
	}

	// Pushes the bounds-checked i32 index onto the stack. `emitLen` must push
	// the i32 length.  Inside a function body a failing check branches to the
	// shared handler (`_closeOobBlocks`) with the index and a site id, and the
	// handler reports Go's message; elsewhere the check panics inline.  The
	// handler prints a signed index, so one that does not print as a signed
	// i32 or i64 (a uint32 at or above 2^31, an unsigned 64-bit one) always
	// panics inline, with its own flag.
	_emitCheckedIndex(indexNode, emitLen) {
		const isI32 = this._isI32IndexExpr(indexNode);
		const wType = isI32 ? "i32" : "i64";
		const idx = this.acquireTemp(wType);
		this.emitExpr(indexNode, wType);
		this.pushInstruction({ op: "local.set", index: idx });
		this._emitCheckedIndexTemp(idx, indexNode, emitLen);
		this.releaseTemp(idx, wType);
	}

	_emitCheckedIndexTemp(idx, indexNode, emitLen) {
		const depth32 = this.resolveBranchDepthToOob(32);
		if (this._isI32IndexExpr(indexNode)) {
			this.pushInstruction({ op: "local.get", index: idx });
			const unsigned = this._isWideUnsigned32(indexNode);
			if (depth32 !== null && !unsigned) {
				this._pushOobSite(emitLen);
				this.pushInstruction({ op: "local.get", index: idx });
				emitLen();
				this.pushInstruction("i32.ge_u");
				this.pushInstruction({ op: "br_if", depth: depth32 });
				this.pushInstruction("drop");
			} else {
				this.pushInstruction({ op: "local.get", index: idx });
				emitLen();
				this.pushInstruction("i32.ge_u");
				this._emitIndexPanicIf(
					() => {
						this.pushInstruction({ op: "local.get", index: idx });
						this.pushInstruction(
							unsigned ? "i64.extend_i32_u" : "i64.extend_i32_s",
						);
					},
					emitLen,
					unsigned,
				);
			}
			return;
		}

		const unsigned = !isSigned(indexNode._type);
		this.pushInstruction({ op: "local.get", index: idx });
		if (depth32 !== null && !unsigned) {
			this._pushOobSite(emitLen);
			this.pushInstruction({ op: "local.get", index: idx });
			emitLen();
			this.pushInstruction("i64.extend_i32_u");
			this.pushInstruction("i64.ge_u");
			this.pushInstruction({
				op: "br_if",
				depth: this.resolveBranchDepthToOob(64),
			});
			this.pushInstruction("drop");
		} else {
			emitLen();
			this.pushInstruction("i64.extend_i32_u");
			this.pushInstruction("i64.ge_u");
			this._emitIndexPanicIf(
				() => this.pushInstruction({ op: "local.get", index: idx }),
				emitLen,
				unsigned,
			);
			this.pushInstruction({ op: "local.get", index: idx });
		}
		this.pushInstruction("i32.wrap_i64");
	}

	// Leaves `[arr, off+idx]` on the stack for `base[idx]` over a slice or
	// (pointer to) array, with the bounds check already emitted.
	_emitElemAddr(baseNode, indexNode, sliceInfo, arrInfo) {
		if (sliceInfo) {
			const sliceWType = {
				kind: "ref",
				nullable: true,
				typeIndex: sliceInfo.typeIndex,
			};
			const sliceTmp = this.acquireTemp(sliceWType);
			this.emitExpr(baseNode, sliceWType);
			this.pushInstruction({ op: "local.tee", index: sliceTmp });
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
			this._emitCheckedIndex(indexNode, () => {
				this.pushInstruction({ op: "local.get", index: sliceTmp });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: sliceInfo.typeIndex,
					fieldIndex: 2,
				});
			});
			this.pushInstruction("i32.add");
			this.releaseTemp(sliceTmp, sliceWType);
			return;
		}

		const arrWType = {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		};

		const rawBaseType = baseNode._type ?? this._resolveExprGoType(baseNode);
		const baseType =
			rawBaseType?.kind === "pointer" ? rawBaseType.base : rawBaseType;
		const arrayLen =
			baseType?.kind === "array" ? (baseType.len ?? baseType.size) : null;
		let constIdx = null;
		if (indexNode.kind === "BasicLit" && indexNode.litKind === "INT") {
			try {
				const v = Number(indexNode.value);
				if (Number.isInteger(v)) constIdx = v;
			} catch {}
		}
		if (
			arrayLen !== null &&
			arrayLen !== undefined &&
			constIdx !== null &&
			constIdx >= 0 &&
			constIdx < arrayLen
		) {
			this.emitExpr(baseNode, arrWType);
			this._emitNilCheck(rawBaseType);
			this.pushInstruction({ op: "i32.const", value: constIdx });
			return;
		}

		const arrTmp = this.acquireTemp(arrWType);
		this.emitExpr(baseNode, arrWType);
		this._emitNilCheck(rawBaseType);
		this.pushInstruction({ op: "local.tee", index: arrTmp });
		this._emitCheckedIndex(indexNode, () => {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction("array.len");
		});
		this.releaseTemp(arrTmp, arrWType);
	}

	// A uint32 (or defined type over it): the one i32-lowered type whose
	// values at or above 2^31 do not widen with a sign extension.
	_isWideUnsigned32(node) {
		return namedBasicName(node._type) === "uint32";
	}

	// Evaluates the integer `node` into the i32 local `tmp32` and returns its
	// bound `{ index: tmp32, unsigned, wide, unproven }`.  An operand `_isI32IndexExpr`
	// proves narrow is stored as is.  Any other i64 is range-checked instead
	// of wrapped (`__narrow_bound`): a value outside 0..2^31-1 stores a
	// saturated i32 (the minimum for a negative one, else the maximum) that
	// every size or bounds comparison rejects.  With `keepWide` the full value
	// stays in the i64 local `wide` (release it with `_releaseBound`) so the
	// panic can print it.
	_emitIndexExprToI32(node, tmp32, keepWide = false) {
		if (this._isI32IndexExpr(node)) {
			this.emitExpr(node, "i32");
			this.pushInstruction({ op: "local.set", index: tmp32 });
			return {
				index: tmp32,
				unsigned: this._isWideUnsigned32(node),
				wide: null,
				unproven: false,
			};
		}
		const wType = this.toWasmType(node._type);
		if (wType !== "i64") {
			this.emitExpr(node, "i32");
			this.pushInstruction({ op: "local.set", index: tmp32 });
			return { index: tmp32, unsigned: false, wide: null, unproven: false };
		}
		const full = keepWide ? this.acquireTemp("i64") : null;
		this.emitExpr(node, "i64");
		if (keepWide) this.pushInstruction({ op: "local.tee", index: full });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getNarrowBoundFuncIndex(),
		});
		this.pushInstruction({ op: "local.set", index: tmp32 });
		return {
			index: tmp32,
			unsigned: !isSigned(node._type),
			wide: full,
			unproven: true,
		};
	}

	_releaseBound(bound) {
		if (bound.wide != null) this.releaseTemp(bound.wide, "i64");
	}

	// Integer conversions of constants (`int64(1e18 + 1)`) keep the exact value.
	_emitFoldedIntConversion(expr, targetWasmType) {
		if (expr.kind !== "TypeConversion" && expr.kind !== "CallExpr")
			return false;
		if (expr._const?.k !== "INT") return false;
		if (
			targetWasmType != null &&
			targetWasmType !== "i32" &&
			targetWasmType !== "i64"
		)
			return false;
		const lit = constToLit(expr._const);
		lit._type = expr._type;
		this.emitBasicLit(lit, targetWasmType);
		return true;
	}

	// A float literal; an integral one in an integer context (`var y int = 2.0`)
	// emits its exact integer value.
	_emitFloatLit(lit, wType) {
		const i =
			wType === "i32" || wType === "i64"
				? constIntValue(constFromLit(lit) ?? {})
				: null;
		if (i !== null) {
			this.pushInstruction(
				wType === "i32"
					? { op: "i32.const", value: Number(BigInt.asIntN(32, i)) }
					: { op: "i64.const", value: BigInt.asIntN(64, i) },
			);
			return;
		}
		const n = Number(lit.value);
		if (wType === "f32") {
			this.pushInstruction({ op: "f32.const", value: n });
		} else {
			this.pushInstruction({ op: "f64.const", value: n });
		}
	}

	// "complex64" | "complex128" when `w` is the struct type of a complex value.
	_complexKindOfWType(w) {
		if (typeof w?.typeIndex !== "number") return null;
		for (const [kind, info] of this.mod.complexTypes) {
			if (info.typeIndex === w.typeIndex) return kind;
		}
		return null;
	}

	// True when the target wasm type is the `$complex64` struct, whether it is
	// named or only carries the struct's type index.
	_isComplex64Target(w) {
		return (
			w?.typeName === "$complex64" ||
			this._complexKindOfWType(w) === "complex64"
		);
	}

	emitBasicLit(lit, targetWasmType) {
		const targetComplex = this._complexKindOfWType(targetWasmType);
		const isTargetComplex64 =
			lit._type?.name === "complex64" ||
			targetWasmType?.typeName === "$complex64" ||
			targetComplex === "complex64";
		const isTargetComplex128 =
			lit._type?.name === "complex128" ||
			lit._type?.base === "complex128" ||
			targetWasmType?.typeName === "$complex128" ||
			targetComplex === "complex128";
		if (isTargetComplex64 || isTargetComplex128) {
			const info = this.mod.getComplexType(
				isTargetComplex64 ? "complex64" : "complex128",
			);
			const s = String(lit.value);
			const clean = /^0[0-7]+$/.test(s) ? `0o${s.slice(1)}` : s;
			const n = Number(clean);
			this.pushInstruction({ op: `${info.elemWType}.const`, value: n });
			this.pushInstruction({ op: `${info.elemWType}.const`, value: 0.0 });
			this.pushInstruction({
				op: "struct.new",
				typeIndex: info.typeIndex,
				typeName: info.name,
			});
			return;
		}

		const wType =
			targetWasmType ??
			toWasmType(lit._type, this.mod.checker) ??
			(lit.litKind === "INT" ? "i64" : lit.litKind === "FLOAT" ? "f64" : "i32");

		if (lit.litKind === "INT") {
			const s = String(lit.value);
			const clean = /^0[0-7]+$/.test(s) ? `0o${s.slice(1)}` : s;
			const n = Number(clean);
			if (wType === "i32") {
				this.pushInstruction({ op: "i32.const", value: n | 0 });
			} else if (wType === "f64" || wType === "f32") {
				// Untyped integer constant in a float context (`x * 2`).
				this.pushInstruction({ op: `${wType}.const`, value: n });
			} else {
				this.pushInstruction({ op: "i64.const", value: BigInt(clean) });
			}
			return;
		}

		if (lit.litKind === "FLOAT") {
			this._emitFloatLit(lit, wType);
			return;
		}

		if (lit.litKind === "BOOL") {
			this.pushInstruction({
				op: "i32.const",
				value: lit.value === "true" ? 1 : 0,
			});
			return;
		}

		if (lit.litKind === "NIL") {
			this._emitNilValue(lit._type, targetWasmType);
			return;
		}

		if (lit.litKind === "STRING") {
			// Intern string in module string table
			const strVal = String(lit.value ?? "");
			const strIdx = this.mod.internString(strVal);
			const funcIdx = this.mod.getStringImportIndex();
			this.pushInstruction({ op: "i32.const", value: strIdx });
			this.pushInstruction({ op: "call", funcIndex: funcIdx });
			return;
		}
	}

	emitImagLit(lit, targetWasmType) {
		const is64 =
			lit._type?.name === "complex64" ||
			this._isComplex64Target(targetWasmType);
		const complexName = is64 ? "complex64" : "complex128";
		const info = this.mod.getComplexType(complexName);
		const imVal = Number(lit.value);
		this.pushInstruction({ op: `${info.elemWType}.const`, value: 0.0 });
		this.pushInstruction({ op: `${info.elemWType}.const`, value: imVal });
		this.pushInstruction({
			op: "struct.new",
			typeIndex: info.typeIndex,
			typeName: info.name,
		});
	}

	_emitNilValue(goType, targetWasmType) {
		const effectiveType = targetWasmType ?? this.toWasmType(goType);
		if (
			(goType && isSliceType(goType, this.mod.checker)) ||
			(effectiveType &&
				typeof effectiveType === "object" &&
				typeof effectiveType.typeIndex === "number" &&
				this.mod.getSliceTypeByIndex(effectiveType.typeIndex))
		) {
			const elemType = goType ? this._getSliceElemType(goType) : null;
			const sliceInfo = elemType
				? this.mod.getSliceType(elemType)
				: this.mod.getSliceTypeByIndex(effectiveType.typeIndex);
			if (sliceInfo) {
				this.pushInstruction({
					op: "global.get",
					index: sliceInfo.emptyGlobalIndex,
				});
				return;
			}
		}
		const heapType =
			typeof effectiveType === "object" && effectiveType !== null
				? (effectiveType.typeIndex ?? effectiveType.heapType ?? "any")
				: "any";
		this.pushInstruction({ op: "ref.null", heapType });
	}

	_coerceIntWidth(srcType, targetWasmType) {
		if (srcType === "i32" && targetWasmType === "i64") {
			this.pushInstruction("i64.extend_i32_s");
		} else if (srcType === "i64" && targetWasmType === "i32") {
			this.pushInstruction("i32.wrap_i64");
		}
	}

	emitIdent(ident, targetWasmType = null) {
		// A named untyped complex constant that takes type complex64 is built
		// from its initializer, like a complex literal, not read from its
		// complex128 global.
		if (ident._complexInit && this._isComplex64Target(targetWasmType)) {
			this.emitExpr(ident._complexInit, targetWasmType);
			return;
		}

		const localInfo = this.resolveLocal(ident);
		if (localInfo) {
			if (localInfo.isBoxed) {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: localInfo.boxInfo.typeIndex,
					fieldIndex: 0,
				});
			} else {
				this.pushInstruction({ op: "local.get", index: localInfo.index });
			}
			this._coerceIntWidth(localInfo.type, targetWasmType);
			return;
		}

		if (this.cachedGlobals.has(ident.name)) {
			const cached = this.cachedGlobals.get(ident.name);
			this.pushInstruction({ op: "local.get", index: cached.index });
			this._coerceIntWidth(cached.globalInfo.type, targetWasmType);
			return;
		}

		const globalInfo = this.mod.resolveGlobal(ident.name);
		if (globalInfo) {
			this.pushInstruction({ op: "global.get", index: globalInfo.index });
			this._coerceIntWidth(globalInfo.type, targetWasmType);
			return;
		}

		const constLit = this.mod.resolveConst(ident.name);
		if (constLit) {
			this.emitBasicLit(
				constLit,
				targetWasmType ?? this.toWasmType(ident._type),
			);
			return;
		}

		const trampName = `_tramp$${ident.name}`;
		const trampFuncIdx = this.mod.resolveFuncIndex(trampName);
		if (trampFuncIdx !== null) {
			const targetFn = this.mod.topLevelFuncMap?.get(ident.name);
			const goType =
				ident._type ??
				(targetFn
					? {
							kind: "func",
							params: (targetFn.params ?? []).map((p) => p.type ?? p),
							returns: targetFn.returnType
								? targetFn.returnType.kind === "TupleType" ||
									targetFn.returnType.kind === "tuple"
									? targetFn.returnType.types
									: [targetFn.returnType]
								: [],
						}
					: null);
			const closureInfo = this.mod.getClosureType(goType);
			this.pushInstruction({ op: "ref.func", funcIndex: trampFuncIdx });
			this.pushInstruction({ op: "ref.null", heapType: "any" });
			this.pushInstruction({
				op: "struct.new",
				typeIndex: closureInfo.typeIndex,
			});
			return;
		}

		throw new Error(`Unresolved identifier: ${ident.name}`);
	}

	// Unary arithmetic on a complex value; `&c` and `*p` of one only move
	// its pointer.
	_isComplexArith(expr, op, operand) {
		if (op === "&" || op === "*") return false;
		return isComplex(expr._type) || isComplex(operand._type);
	}

	emitUnaryExpr(expr, targetWasmType = null) {
		const { op, operand } = expr;

		if (this._isComplexArith(expr, op, operand)) {
			this._emitComplexUnary(expr, op, operand, targetWasmType);
			return;
		}

		// Optimize negative numeric literals directly
		if (op === "-" && operand.kind === "BasicLit") {
			if (operand.litKind === "INT" || operand.litKind === "FLOAT") {
				this.emitBasicLit(
					{ ...operand, value: `-${operand.value}` },
					targetWasmType,
				);
				return;
			}
		}

		const wType =
			targetWasmType ??
			toWasmType(expr._type, this.mod.checker) ??
			toWasmType(operand._type, this.mod.checker);

		switch (op) {
			case "+":
				this.emitExpr(operand, wType);
				break;

			case "-":
				if (wType === "i32") {
					this.pushInstruction({ op: "i32.const", value: 0 });
					this.emitExpr(operand, wType);
					this.pushInstruction("i32.sub");
					this.emitNarrowIntWrap(operand._type);
				} else if (wType === "i64") {
					this.pushInstruction({ op: "i64.const", value: 0n });
					this.emitExpr(operand, wType);
					this.pushInstruction("i64.sub");
				} else if (wType === "f32") {
					this.emitExpr(operand, wType);
					this.pushInstruction("f32.neg");
				} else if (wType === "f64") {
					this.emitExpr(operand, wType);
					this.pushInstruction("f64.neg");
				}
				break;

			case "!":
				this.emitExpr(operand, "i32");
				this.pushInstruction("i32.eqz");
				break;

			case "^": // bitwise NOT
				this.emitExpr(operand, wType);
				if (wType === "i32") {
					this.pushInstruction({ op: "i32.const", value: -1 });
					this.pushInstruction("i32.xor");
					this.emitNarrowIntWrap(operand._type);
				} else if (wType === "i64") {
					this.pushInstruction({ op: "i64.const", value: -1n });
					this.pushInstruction("i64.xor");
				}
				break;

			case "&":
				return this._emitAddressOf(operand);

			case "*":
				return this._emitDerefExpr(operand);

			default:
				throw new Error(`Unsupported unary operator: ${op}`);
		}
	}

	_emitComplexUnary(expr, op, operand, targetWasmType) {
		if (op === "+") {
			this.emitExpr(operand, targetWasmType);
			return;
		}
		if (op === "-") {
			if (operand.kind === "ImagLit") {
				this.emitImagLit(
					{ ...operand, value: `-${operand.value}` },
					targetWasmType,
				);
				return;
			}
			const is64 =
				isComplex64(expr._type) ||
				isComplex64(operand._type) ||
				this._isComplex64Target(targetWasmType);
			const info = this.mod.getComplexType(is64 ? "complex64" : "complex128");
			const cWType = {
				kind: "ref",
				nullable: true,
				typeIndex: info.typeIndex,
				typeName: info.name,
			};
			const opTmp = this.acquireTemp(cWType);
			this.emitExpr(operand, cWType);
			this.pushInstruction({ op: "local.set", index: opTmp });

			for (let i = 0; i < 2; i++) {
				this.pushInstruction({ op: "local.get", index: opTmp });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: info.typeIndex,
					typeName: info.name,
					fieldIndex: i,
				});
				this.pushInstruction(`${info.elemWType}.neg`);
			}

			this.pushInstruction({
				op: "struct.new",
				typeIndex: info.typeIndex,
				typeName: info.name,
			});
			this.releaseTemp(opTmp, cWType);
		}
	}

	// True when a pointer to a `t` variable is the value's own reference (an
	// array or struct) rather than a box around it (scalars and complex).
	_isOwnPointerValue(t) {
		if (this._isValueArray(t)) return true;
		return (
			t?.kind !== "pointer" &&
			!isComplex(t) &&
			isStructType(t, this.mod.checker, this.mod) &&
			!isPointerToStruct(t, this.mod.checker, this.mod)
		);
	}

	_emitAddressOf(operand) {
		// &(*p) is p itself, nil-checked: Go panics on a nil p.
		const deref = derefOf(operand);
		if (deref) {
			const ptrType = deref.operand._type;
			this.emitExpr(deref.operand, this.toWasmType(ptrType));
			this._emitNilCheck(ptrType);
			return;
		}
		if (operand.kind === "Ident") {
			const loc = this.resolveLocal(operand);
			if (loc?.isBoxed) {
				this.pushInstruction({ op: "local.get", index: loc.index });
				// A pointer to an array or struct is its reference itself.
				if (this._isOwnPointerValue(loc.goType))
					this.pushInstruction({
						op: "struct.get",
						typeIndex: loc.boxInfo.typeIndex,
						fieldIndex: 0,
					});
				return;
			}
		}
		if (operand.kind === "CompositeLit") {
			if (isStructType(operand._type, this.mod.checker, this.mod)) {
				this.emitExpr(operand);
				return;
			}
		}
		const structInfo = this._resolveStructInfo(operand);
		if (structInfo) {
			this.emitExpr(operand);
			return;
		}
		const opWType = this.toWasmType(operand._type);
		if (!isScalarType(operand._type, this.mod.checker, this.mod)) {
			this.emitExpr(operand, opWType);
			return;
		}
		const box = this.mod.getBoxType(operand._type);
		this.emitExpr(operand, opWType);
		this.pushInstruction({
			op: "struct.new",
			typeIndex: box.typeIndex,
			typeName: box.name,
		});
	}

	// A checker pointer type, or a defined type whose underlying type is one.
	_isCheckerPointer(t) {
		return namedBase(t, this.mod.checker)?.kind === "pointer";
	}

	_isPointerGoType(t) {
		return pointerBase(t, this.mod.checker) != null;
	}

	_ptrBaseType(t) {
		return this._isCheckerPointer(t) ? pointerBase(t, this.mod.checker) : null;
	}

	// The type `*operand` yields for a pointer-typed operand, looking through
	// defined pointer types; the operand's own type when it is no pointer.
	_derefBaseType(operandGoType) {
		return pointerBase(operandGoType, this.mod.checker) ?? operandGoType;
	}

	// The struct a `*operand` reads or writes, or null when the operand points
	// at something else: `*pp` with `pp **T` loads a pointer, not a struct.
	_derefStructInfo(operand) {
		const base = this._ptrBaseType(operand._type);
		if (this._isPointerGoType(base) || isComplex(base)) return null;
		return this._resolveStructInfo(operand);
	}

	_emitDerefExpr(operand) {
		const structInfo = this._derefStructInfo(operand);
		if (structInfo) {
			const baseWType = this.toWasmType(operand._type);
			this.emitExpr(operand, baseWType);
			this._emitNilCheck(operand._type);
			this.emitCloneStruct(structInfo, baseWType);
			return;
		}
		const operandGoType =
			operand._type ??
			(operand.kind === "Ident" ? this.resolveLocal(operand)?.goType : null) ??
			this._resolveExprGoType(operand);
		const baseGoType = this._derefBaseType(operandGoType);
		if (!isScalarType(baseGoType, this.mod.checker, this.mod)) {
			const baseWType = this.toWasmType(baseGoType);
			this.emitExpr(operand, baseWType);
			this._emitNilCheck(operandGoType);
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
		this.emitExpr(operand, ptrWType);
		this._emitNilCheck(operandGoType);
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
	}

	_emitComplexEq(aTmp, bTmp, info, f, op) {
		for (let i = 0; i < 2; i++) {
			this.pushInstruction({ op: "local.get", index: aTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				typeName: info.name,
				fieldIndex: i,
			});
			this.pushInstruction({ op: "local.get", index: bTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				typeName: info.name,
				fieldIndex: i,
			});
			this.pushInstruction(`${f}.eq`);
		}
		this.pushInstruction("i32.and");
		if (op === "!=") this.pushInstruction("i32.eqz");
	}

	_emitComplexAddSub(aTmp, bTmp, info, f, op) {
		const wasmOp = op === "+" ? `${f}.add` : `${f}.sub`;
		for (let i = 0; i < 2; i++) {
			this.pushInstruction({ op: "local.get", index: aTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				typeName: info.name,
				fieldIndex: i,
			});
			this.pushInstruction({ op: "local.get", index: bTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				typeName: info.name,
				fieldIndex: i,
			});
			this.pushInstruction(wasmOp);
		}
		this.pushInstruction({
			op: "struct.new",
			typeIndex: info.typeIndex,
			typeName: info.name,
		});
	}

	_emitComplexMul(aTmp, bTmp, info, f) {
		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction(`${f}.sub`);

		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction(`${f}.add`);

		this.pushInstruction({
			op: "struct.new",
			typeIndex: info.typeIndex,
			typeName: info.name,
		});
	}

	_emitComplexDiv(aTmp, bTmp, info, f) {
		const dTmp = this.acquireTemp(f);
		for (let i = 0; i < 2; i++) {
			this.pushInstruction({ op: "local.get", index: bTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				typeName: info.name,
				fieldIndex: i,
			});
			this.pushInstruction({ op: "local.get", index: bTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: info.typeIndex,
				typeName: info.name,
				fieldIndex: i,
			});
			this.pushInstruction(`${f}.mul`);
			if (i > 0) this.pushInstruction(`${f}.add`);
		}
		this.pushInstruction({ op: "local.set", index: dTmp });

		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction(`${f}.add`);
		this.pushInstruction({ op: "local.get", index: dTmp });
		this.pushInstruction(`${f}.div`);

		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 0,
		});
		this.pushInstruction({ op: "local.get", index: bTmp });
		this.pushInstruction({
			op: "struct.get",
			typeIndex: info.typeIndex,
			typeName: info.name,
			fieldIndex: 1,
		});
		this.pushInstruction(`${f}.mul`);
		this.pushInstruction(`${f}.sub`);
		this.pushInstruction({ op: "local.get", index: dTmp });
		this.pushInstruction(`${f}.div`);

		this.pushInstruction({
			op: "struct.new",
			typeIndex: info.typeIndex,
			typeName: info.name,
		});
		this.releaseTemp(dTmp, f);
	}

	emitComplexBinary(expr, targetWasmType) {
		const { op, left, right } = expr;
		const is64 =
			isComplex64(expr._type) ||
			isComplex64(left._type) ||
			isComplex64(right._type) ||
			this._isComplex64Target(targetWasmType);
		const info = this.mod.getComplexType(is64 ? "complex64" : "complex128");
		const f = info.elemWType;
		const cWType = {
			kind: "ref",
			nullable: true,
			typeIndex: info.typeIndex,
			typeName: info.name,
		};
		const aTmp = this.acquireTemp(cWType);
		const bTmp = this.acquireTemp(cWType);
		this.emitExpr(left, cWType);
		this.pushInstruction({ op: "local.set", index: aTmp });
		this.emitExpr(right, cWType);
		this.pushInstruction({ op: "local.set", index: bTmp });

		if (op === "==" || op === "!=") {
			this._emitComplexEq(aTmp, bTmp, info, f, op);
		} else if (op === "+" || op === "-") {
			this._emitComplexAddSub(aTmp, bTmp, info, f, op);
		} else if (op === "*") {
			this._emitComplexMul(aTmp, bTmp, info, f);
		} else if (op === "/") {
			this._emitComplexDiv(aTmp, bTmp, info, f);
		}
		this.releaseTemp(bTmp, cWType);
		this.releaseTemp(aTmp, cWType);
	}

	emitBinaryExpr(expr, targetWasmType = null) {
		const { op, left, right } = expr;

		// `==`/`!=` with an interface on either side compares interface
		// values: the concrete side is boxed, whatever its type (a complex
		// operand included).  `nil` operands keep the null test below.
		if (
			(op === "==" || op === "!=") &&
			(isInterfaceType(left._type, this.mod.checker) ||
				isInterfaceType(right._type, this.mod.checker)) &&
			!(left.kind === "BasicLit" && left.litKind === "NIL") &&
			!(right.kind === "BasicLit" && right.litKind === "NIL")
		) {
			this.emitExpr(left, "anyref");
			this.emitExpr(right, "anyref");
			this._emitAnyEq();
			if (op === "!=") this.pushInstruction("i32.eqz");
			return;
		}

		if (
			isComplex(expr._type) ||
			isComplex(left._type) ||
			isComplex(right._type)
		) {
			this.emitComplexBinary(expr, targetWasmType);
			return;
		}

		// Short-circuiting logical operators
		if (op === "&&") {
			this.emitExpr(left, "i32");
			this.pushInstruction({ op: "if", blockType: "i32" });
			this.emitExpr(right, "i32");
			this.pushInstruction("else");
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction("end");
			return;
		}

		if (op === "||") {
			this.emitExpr(left, "i32");
			this.pushInstruction({ op: "if", blockType: "i32" });
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction("else");
			this.emitExpr(right, "i32");
			this.pushInstruction("end");
			return;
		}

		// Division & Modulo with zero-guard and overflow-guard
		if (op === "/" || op === "%") {
			this.emitDivRem(op, left, right, targetWasmType);
			return;
		}

		// Shifts with Go semantics
		if (op === "<<" || op === ">>") {
			this.emitShift(op, left, right, targetWasmType);
			return;
		}

		// Standard binary operators
		const isCmp =
			op === "==" ||
			op === "!=" ||
			op === "<" ||
			op === "<=" ||
			op === ">" ||
			op === ">=";

		const isNil = (n) => n.kind === "BasicLit" && n.litKind === "NIL";

		if ((op === "==" || op === "!=") && (isNil(left) || isNil(right))) {
			const nonNil = isNil(right) ? left : right;
			if (isSliceType(nonNil._type, this.mod.checker)) {
				const elemType = this._getSliceElemType(nonNil._type);
				const sliceInfo = this.mod.getSliceType(elemType);
				const sliceWType = {
					kind: "ref",
					nullable: true,
					typeIndex: sliceInfo.typeIndex,
				};
				this.emitExpr(nonNil, sliceWType);
				this.pushInstruction({
					op: "struct.get",
					typeIndex: sliceInfo.typeIndex,
					fieldIndex: 0,
				});
				this.pushInstruction("ref.is_null");
				if (op === "!=") {
					this.pushInstruction("i32.eqz");
				}
				return;
			}
			const nonNilWType = this.toWasmType(nonNil._type);
			this.emitExpr(nonNil, nonNilWType);
			this.pushInstruction("ref.is_null");
			if (op === "!=") {
				this.pushInstruction("i32.eqz");
			}
			return;
		}

		// An untyped constant operand takes the type of the typed one
		// (`'a' < rune(b)`), so both sides share one wasm representation.
		const leftType =
			left._type?.kind === "untyped" &&
			right._type &&
			right._type.kind !== "untyped"
				? right._type
				: left._type;
		const isLeftI32 = this._isI32IndexExpr(left);
		const isRightI32 = this._isI32IndexExpr(right);
		const leftGoType = leftType ?? this._resolveExprGoType(left);
		const isIntType =
			!leftGoType ||
			(leftGoType.kind === "basic" &&
				(leftGoType.name === "int" ||
					leftGoType.name === "untyped int" ||
					leftGoType.name === "int32" ||
					leftGoType.name === "uint32"));
		const cmpI32 = isIntType && isLeftI32 && isRightI32;

		const wType = isCmp
			? cmpI32
				? "i32"
				: this.toWasmType(leftType)
			: (targetWasmType ?? this.toWasmType(leftType));

		this.emitExpr(left, wType);
		this.emitExpr(right, wType);

		if (
			(op === "==" || op === "!=") &&
			isStructType(leftType, this.mod.checker, this.mod) &&
			!isPointerToStruct(leftType, this.mod.checker, this.mod)
		) {
			const sInfo =
				this._resolveStructInfo({ _type: leftType }) ??
				this.mod.getStructType(
					leftType?.name ?? (leftType?.kind === "named" ? leftType.name : null),
				);
			if (sInfo) {
				this._emitStructEq(sInfo);
				if (op === "!=") {
					this.pushInstruction("i32.eqz");
				}
				return;
			}
		}

		this.emitBinaryOp(op, wType, leftType);
	}

	_findScalarPtrByWType(wType, map) {
		if (!map) return null;
		for (const info of map.values()) {
			if (info.typeIndex === wType.typeIndex || info.name === wType.typeName) {
				return info;
			}
		}
		return null;
	}

	_getScalarPtrFromWType(wType) {
		if (!wType || typeof wType !== "object") return null;
		const ptr = this._findScalarPtrByWType(wType, this.mod.ptrTypes);
		if (ptr) {
			return {
				ptr,
				box: this.mod.getBoxType(ptr.goType),
			};
		}
		const box = this._findScalarPtrByWType(wType, this.mod.boxTypes);
		if (box) {
			return {
				ptr: this.mod.getPtrType(box.goType),
				box,
			};
		}
		return null;
	}

	_getScalarPtrFromGoType(goType) {
		let g = goType;
		if (g?.kind === "TypeName" && this.mod.checker?.types?.has(g.name)) {
			g = this.mod.checker.types.get(g.name);
		}
		while (g?.kind === "named" && g.underlying) {
			g = g.underlying;
		}
		const isPtr =
			g?.kind === "pointer" ||
			g?.kind === "PointerType" ||
			g?.kind === "StarExpr";
		if (!isPtr || (!g.base && !g.elem)) return null;
		const base = g.base || g.elem;
		if (!isScalarType(base, this.mod.checker, this.mod)) {
			return null;
		}
		return {
			ptr: this.mod.getPtrType(base),
			box: this.mod.getBoxType(base),
		};
	}

	_getScalarPtrInfo(wType, goType = null) {
		return (
			this._getScalarPtrFromGoType(goType) ?? this._getScalarPtrFromWType(wType)
		);
	}

	_isScalarPtrType(goType, wType = null) {
		return this._getScalarPtrInfo(wType, goType) !== null;
	}

	_emitScalarPtrEq(_ptrInfo) {
		this.pushInstruction("ref.eq");
	}

	_emitStructEq(structInfo) {
		const bTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: structInfo.typeIndex,
		});
		const aTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: structInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: bTmp });
		this.pushInstruction({ op: "local.set", index: aTmp });

		const resTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction({ op: "local.set", index: resTmp });

		this.pushInstruction({ op: "block", blockType: "void" });

		for (let i = 0; i < structInfo.fields.length; i++) {
			const f = structInfo.fields[i];
			this.pushInstruction({ op: "local.get", index: aTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: structInfo.typeIndex,
				fieldIndex: i,
			});
			this.pushInstruction({ op: "local.get", index: bTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: structInfo.typeIndex,
				fieldIndex: i,
			});

			if (
				isStructType(f.goType, this.mod.checker, this.mod) &&
				!isPointerToStruct(f.goType, this.mod.checker, this.mod)
			) {
				const sInfo =
					this._resolveStructInfo({ _type: f.goType }) ??
					this.mod.getStructType(
						f.goType?.name ??
							(f.goType?.kind === "named" ? f.goType.name : null),
					);
				this._emitStructEq(sInfo);
			} else if (this._isValueArray(f.goType)) {
				this._emitArrayEq(f.goType);
			} else if (isStringType(f.goType, this.mod.checker)) {
				const cmpIdx = this.mod.getStringCmpImportIndex("==");
				this.pushInstruction({ op: "call", funcIndex: cmpIdx });
			} else if (f.wType === "v128") {
				this._emitSimdEq(f.goType);
			} else if (f.wType === "anyref") {
				this._emitAnyEq();
			} else if (this._isScalarPtrType(f.goType, f.wType)) {
				const ptrInfo = this._getScalarPtrInfo(f.wType, f.goType);
				this._emitScalarPtrEq(ptrInfo);
			} else if (typeof f.wType === "object" && f.wType !== null) {
				this.pushInstruction("ref.eq");
			} else {
				this.pushInstruction(`${f.wType}.eq`);
			}

			this.pushInstruction("i32.eqz");
			this.pushInstruction({ op: "if", blockType: "void" });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.set", index: resTmp });
			this.pushInstruction({ op: "br", depth: 1 });
			this.pushInstruction("end");
		}
		this.pushInstruction("end");

		this.pushInstruction({ op: "local.get", index: resTmp });

		this.releaseTemp(resTmp, "i32");
		this.releaseTemp(aTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: structInfo.typeIndex,
		});
		this.releaseTemp(bTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: structInfo.typeIndex,
		});
	}

	_isValueArray(goType) {
		return goType?.kind !== "pointer" && isArrayType(goType, this.mod.checker);
	}

	// Go array equality: element-wise (arrays are values).  Pops two arrays
	// and pushes an i32.  A null array (a never-written slot) is the zero
	// array.
	_emitArrayEq(goType) {
		const elemType = this._getArrayElemType(goType);
		const arrInfo = this.mod.getArrayType(elemType);
		const arrWType = {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		};
		const bTmp = this.acquireTemp(arrWType);
		const aTmp = this.acquireTemp(arrWType);
		for (const tmp of [bTmp, aTmp]) {
			this.pushInstruction({ op: "local.tee", index: tmp });
			this.pushInstruction("ref.is_null");
			this.pushInstruction({ op: "if", blockType: "void" });
			this.emitZeroValue(goType, arrWType);
			this.pushInstruction({ op: "local.set", index: tmp });
			this.pushInstruction("end");
		}
		const i = this.acquireTemp("i32");
		const resTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction({ op: "local.set", index: resTmp });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: i });
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: i });
		this.pushInstruction({ op: "local.get", index: aTmp });
		this.pushInstruction("array.len");
		this.pushInstruction("i32.ge_u");
		this.pushInstruction({ op: "br_if", depth: 1 });
		for (const tmp of [aTmp, bTmp]) {
			this.pushInstruction({ op: "local.get", index: tmp });
			this.pushInstruction({ op: "local.get", index: i });
			this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
		}
		this._emitElemEq(elemType, arrInfo.elemWType);
		this.pushInstruction("i32.eqz");
		this.pushInstruction({ op: "if", blockType: "void" });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: resTmp });
		this.pushInstruction({ op: "br", depth: 2 });
		this.pushInstruction("end");
		this.pushInstruction({ op: "local.get", index: i });
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction("i32.add");
		this.pushInstruction({ op: "local.set", index: i });
		this.pushInstruction({ op: "br", depth: 0 });
		this.pushInstruction("end");
		this.pushInstruction("end");
		this.pushInstruction({ op: "local.get", index: resTmp });
		this.releaseTemp(resTmp, "i32");
		this.releaseTemp(i, "i32");
		this.releaseTemp(aTmp, arrWType);
		this.releaseTemp(bTmp, arrWType);
	}

	// Equality of two complex values on the stack -> i32.
	_emitComplexElemEq(goType, wType) {
		const info = this.mod.getComplexType(
			isComplex64(goType) ? "complex64" : "complex128",
		);
		const bTmp = this.acquireTemp(wType);
		const aTmp = this.acquireTemp(wType);
		this.pushInstruction({ op: "local.set", index: bTmp });
		this.pushInstruction({ op: "local.set", index: aTmp });
		this._emitComplexEq(aTmp, bTmp, info, info.elemWType, "==");
		this.releaseTemp(aTmp, wType);
		this.releaseTemp(bTmp, wType);
	}

	// Equality of two array elements on the stack -> i32.
	_emitElemEq(goType, wType) {
		if (this._isValueArray(goType)) {
			this._emitArrayEq(goType);
		} else if (isComplex(goType)) {
			this._emitComplexElemEq(goType, wType);
		} else if (
			isStructType(goType, this.mod.checker, this.mod) &&
			!isPointerToStruct(goType, this.mod.checker, this.mod)
		) {
			this._emitStructEq(this._resolveStructInfo({ _type: goType }));
		} else {
			this.emitBinaryOp("==", wType, goType);
		}
	}

	emitBinaryOp(op, wType, goType) {
		if ((op === "==" || op === "!=") && this._isValueArray(goType)) {
			this._emitArrayEq(goType);
			if (op === "!=") this.pushInstruction("i32.eqz");
			return;
		}
		if (isComplex(goType)) {
			const is64 = isComplex64(goType);
			const info = this.mod.getComplexType(is64 ? "complex64" : "complex128");
			const f = info.elemWType;
			const bTmp = this.acquireTemp(wType);
			const aTmp = this.acquireTemp(wType);
			this.pushInstruction({ op: "local.set", index: bTmp });
			this.pushInstruction({ op: "local.set", index: aTmp });
			if (op === "+" || op === "-") {
				this._emitComplexAddSub(aTmp, bTmp, info, f, op);
			} else if (op === "*") {
				this._emitComplexMul(aTmp, bTmp, info, f);
			} else if (op === "/") {
				this._emitComplexDiv(aTmp, bTmp, info, f);
			}
			this.releaseTemp(aTmp, wType);
			this.releaseTemp(bTmp, wType);
			return;
		}

		const signed = isSigned(goType);

		switch (op) {
			case "+":
				if (isStringType(goType, this.mod.checker) || wType === "externref") {
					const concatIdx = this.mod.getStringConcatImportIndex();
					this.pushInstruction({ op: "call", funcIndex: concatIdx });
					return;
				}
				this.pushInstruction(`${wType}.add`);
				this.emitNarrowIntWrap(goType);
				break;
			case "-":
				this.pushInstruction(`${wType}.sub`);
				this.emitNarrowIntWrap(goType);
				break;
			case "*":
				this.pushInstruction(`${wType}.mul`);
				this.emitNarrowIntWrap(goType);
				break;
			case "/":
				if (wType === "f32" || wType === "f64") {
					this.pushInstruction(`${wType}.div`);
				} else {
					this.pushInstruction(signed ? `${wType}.div_s` : `${wType}.div_u`);
					this.emitNarrowIntWrap(goType);
				}
				break;
			case "%":
				this.pushInstruction(signed ? `${wType}.rem_s` : `${wType}.rem_u`);
				this.emitNarrowIntWrap(goType);
				break;
			case "<<":
				this.pushInstruction(`${wType}.shl`);
				this.emitNarrowIntWrap(goType);
				break;
			case ">>":
				this.pushInstruction(signed ? `${wType}.shr_s` : `${wType}.shr_u`);
				this.emitNarrowIntWrap(goType);
				break;

			case "&":
				this.pushInstruction(`${wType}.and`);
				break;
			case "|":
				this.pushInstruction(`${wType}.or`);
				break;
			case "^":
				this.pushInstruction(`${wType}.xor`);
				break;
			case "&^": // AND NOT: a &^ b -> a & (~b)
				if (wType === "i32") {
					this.pushInstruction({ op: "i32.const", value: -1 });
					this.pushInstruction("i32.xor");
					this.pushInstruction("i32.and");
				} else if (wType === "i64") {
					this.pushInstruction({ op: "i64.const", value: -1n });
					this.pushInstruction("i64.xor");
					this.pushInstruction("i64.and");
				}
				break;

			// Comparisons
			case "==":
				if (isStringType(goType, this.mod.checker) || wType === "externref") {
					const cmpIdx = this.mod.getStringCmpImportIndex("==");
					this.pushInstruction({ op: "call", funcIndex: cmpIdx });
				} else if (wType === "v128") {
					this._emitSimdEq(goType);
				} else if (wType === "anyref") {
					this._emitAnyEq();
				} else if (this._isScalarPtrType(goType, wType)) {
					const ptrInfo = this._getScalarPtrInfo(wType, goType);
					this._emitScalarPtrEq(ptrInfo);
				} else if (typeof wType === "object" && wType !== null) {
					this.pushInstruction("ref.eq");
				} else {
					this.pushInstruction(`${wType}.eq`);
				}
				break;
			case "!=":
				if (isStringType(goType, this.mod.checker) || wType === "externref") {
					const cmpIdx = this.mod.getStringCmpImportIndex("!=");
					this.pushInstruction({ op: "call", funcIndex: cmpIdx });
				} else if (wType === "v128") {
					this._emitSimdEq(goType);
					this.pushInstruction("i32.eqz");
				} else if (wType === "anyref") {
					this._emitAnyEq();
					this.pushInstruction("i32.eqz");
				} else if (this._isScalarPtrType(goType, wType)) {
					const ptrInfo = this._getScalarPtrInfo(wType, goType);
					this._emitScalarPtrEq(ptrInfo);
					this.pushInstruction("i32.eqz");
				} else if (typeof wType === "object" && wType !== null) {
					this.pushInstruction("ref.eq");
					this.pushInstruction("i32.eqz");
				} else {
					this.pushInstruction(`${wType}.ne`);
				}
				break;
			case "<":
			case "<=":
			case ">":
			case ">=": {
				if (isStringType(goType, this.mod.checker) || wType === "externref") {
					const cmpIdx = this.mod.getStringCmpImportIndex(op);
					this.pushInstruction({ op: "call", funcIndex: cmpIdx });
				} else {
					const name =
						op === "<" ? "lt" : op === "<=" ? "le" : op === ">" ? "gt" : "ge";
					const suffix =
						wType === "f32" || wType === "f64" ? "" : `_${signed ? "s" : "u"}`;
					this.pushInstruction(`${wType}.${name}${suffix}`);
				}
				break;
			}

			default:
				throw new Error(`Unsupported binary operator: ${op}`);
		}
	}

	emitNarrowIntWrap(goType) {
		if (!goType) return;
		if (goType.kind === "TypeName" || goType.kind === "Ident") {
			const declared = this.mod.checker?.types?.get(goType.name);
			if (declared?.kind === "named") return this.emitNarrowIntWrap(declared);
			return this.emitNarrowIntWrap({ kind: "basic", name: goType.name });
		}
		if (goType.kind === "named" && goType.underlying) {
			return this.emitNarrowIntWrap(goType.underlying);
		}
		if (goType.kind === "basic") {
			switch (goType.name) {
				case "int8":
					this.pushInstruction("i32.extend8_s");
					break;
				case "int16":
					this.pushInstruction("i32.extend16_s");
					break;
				case "uint8":
				case "byte":
					this.pushInstruction({ op: "i32.const", value: 0xff });
					this.pushInstruction("i32.and");
					break;
				case "uint16":
					this.pushInstruction({ op: "i32.const", value: 0xffff });
					this.pushInstruction("i32.and");
					break;
			}
		}
	}

	emitDivRem(op, left, right, targetWasmType = null) {
		// An untyped constant left operand takes the type of the typed right
		// one (`(1<<31) % uint32(n)` divides unsigned).
		const goType =
			left._type?.kind === "untyped" &&
			right._type &&
			right._type.kind !== "untyped"
				? right._type
				: left._type;
		const wType = targetWasmType ?? toWasmType(goType, this.mod.checker);

		if (wType === "f32" || wType === "f64") {
			this.emitExpr(left, wType);
			this.emitExpr(right, wType);
			this.pushInstruction(`${wType}.div`);
			return;
		}

		const signed = isSigned(goType);
		const is64 = wType === "i64";
		const divOp = `${wType}.${op === "/" ? "div" : "rem"}_${signed ? "s" : "u"}`;

		let constDivisor = null;
		if (right.kind === "BasicLit" && right.litKind === "INT") {
			try {
				constDivisor = BigInt(right.value);
			} catch {}
		}

		if (constDivisor !== null && constDivisor !== 0n && constDivisor !== -1n) {
			// Specialize unsigned powers-of-two to shifts or bitwise masks
			if (
				!signed &&
				constDivisor > 0n &&
				(constDivisor & (constDivisor - 1n)) === 0n
			) {
				let k = 0n;
				let temp = constDivisor;
				while (temp > 1n) {
					temp >>= 1n;
					k++;
				}
				if (op === "/") {
					this.emitExpr(left, wType);
					this.pushInstruction({
						op: `${wType}.const`,
						value: is64 ? k : Number(k),
					});
					this.pushInstruction(`${wType}.shr_u`);
				} else {
					this.emitExpr(left, wType);
					this.pushInstruction({
						op: `${wType}.const`,
						value: is64 ? constDivisor - 1n : Number(constDivisor - 1n),
					});
					this.pushInstruction(`${wType}.and`);
				}
				if (!is64) this.emitNarrowIntWrap(goType);
				return;
			}

			// Constant divisor != 0 and != -1: no dynamic zero or overflow check needed
			this.emitExpr(left, wType);
			this.emitExpr(right, wType);
			this.pushInstruction(divOp);
			if (!is64) this.emitNarrowIntWrap(goType);
			return;
		}

		const tmpA = this.acquireTemp(wType);
		const tmpB = this.acquireTemp(wType);

		this.emitExpr(left, wType);
		this.pushInstruction({ op: "local.set", index: tmpA });

		this.emitExpr(right, wType);
		this.pushInstruction({ op: "local.set", index: tmpB });

		// Zero check
		this.pushInstruction({ op: "local.get", index: tmpB });
		this.pushInstruction(`${wType}.eqz`);
		this.pushInstruction({ op: "if", blockType: "void" });
		this.emitPanic("runtime error: integer divide by zero");
		this.pushInstruction("end");

		if (wType === "i32" || wType === "i64") {
			if (signed) {
				const minVal = is64 ? -9223372036854775808n : -2147483648;
				const negOne = is64 ? -1n : -1;
				const zeroVal = is64 ? 0n : 0;
				this.pushInstruction({ op: "local.get", index: tmpA });
				this.pushInstruction({ op: `${wType}.const`, value: minVal });
				this.pushInstruction(`${wType}.eq`);
				this.pushInstruction({ op: "local.get", index: tmpB });
				this.pushInstruction({ op: `${wType}.const`, value: negOne });
				this.pushInstruction(`${wType}.eq`);
				this.pushInstruction("i32.and");
				this.pushInstruction({ op: "if", blockType: wType });
				this.pushInstruction({
					op: `${wType}.const`,
					value: op === "/" ? minVal : zeroVal,
				});
				this.pushInstruction("else");
				this.pushInstruction({ op: "local.get", index: tmpA });
				this.pushInstruction({ op: "local.get", index: tmpB });
				this.pushInstruction(divOp);
				this.pushInstruction("end");
			} else {
				this.pushInstruction({ op: "local.get", index: tmpA });
				this.pushInstruction({ op: "local.get", index: tmpB });
				this.pushInstruction(divOp);
			}
			if (!is64) this.emitNarrowIntWrap(goType);
		}

		this.releaseTemp(tmpB, wType);
		this.releaseTemp(tmpA, wType);
	}

	emitShift(op, left, right, targetWasmType = null) {
		const goType = left._type;
		const wType = targetWasmType ?? toWasmType(goType, this.mod.checker);
		const signed = isSigned(goType);
		const rightWType = toWasmType(right._type, this.mod.checker);
		const is64 = wType === "i64";
		const zeroVal = is64 ? 0n : 0;
		const negOne = is64 ? -1n : -1;
		const widthVal = is64 ? 64n : 32;

		const tmpVal = this.acquireTemp(wType);
		const tmpShift = this.acquireTemp(wType);

		this.emitExpr(left, wType);
		this.pushInstruction({ op: "local.set", index: tmpVal });

		this.emitExpr(right, rightWType);
		// A negative signed count panics before the shift is evaluated.
		if (isSigned(right._type) && right.kind !== "BasicLit") {
			const tmpCount = this.acquireTemp(rightWType);
			this.pushInstruction({ op: "local.tee", index: tmpCount });
			this.pushInstruction({
				op: `${rightWType}.const`,
				value: rightWType === "i64" ? 0n : 0,
			});
			this.pushInstruction(`${rightWType}.lt_s`);
			this.pushInstruction({ op: "if", blockType: "void" });
			this.emitPanic("runtime error: negative shift amount");
			this.pushInstruction("end");
			this.pushInstruction({ op: "local.get", index: tmpCount });
			this.releaseTemp(tmpCount, rightWType);
		}
		if (wType === "i64" && rightWType === "i32") {
			this.pushInstruction("i64.extend_i32_u");
		} else if (wType === "i32" && rightWType === "i64") {
			this.pushInstruction("i32.wrap_i64");
		}
		this.pushInstruction({ op: "local.set", index: tmpShift });

		this.pushInstruction({ op: "local.get", index: tmpShift });
		this.pushInstruction({ op: `${wType}.const`, value: widthVal });
		this.pushInstruction(`${wType}.ge_u`);
		this.pushInstruction({ op: "if", blockType: wType });

		if (op === ">>" && signed) {
			this.pushInstruction({ op: "local.get", index: tmpVal });
			this.pushInstruction({ op: `${wType}.const`, value: zeroVal });
			this.pushInstruction(`${wType}.lt_s`);
			this.pushInstruction({ op: "if", blockType: wType });
			this.pushInstruction({ op: `${wType}.const`, value: negOne });
			this.pushInstruction("else");
			this.pushInstruction({ op: `${wType}.const`, value: zeroVal });
			this.pushInstruction("end");
		} else {
			this.pushInstruction({ op: `${wType}.const`, value: zeroVal });
		}

		this.pushInstruction("else");

		this.pushInstruction({ op: "local.get", index: tmpVal });
		this.pushInstruction({ op: "local.get", index: tmpShift });
		this.pushInstruction(
			op === "<<" ? `${wType}.shl` : `${wType}.shr_${signed ? "s" : "u"}`,
		);

		this.pushInstruction("end");
		if (!is64) this.emitNarrowIntWrap(goType);

		this.releaseTemp(tmpShift, wType);
		this.releaseTemp(tmpVal, wType);
	}

	emitTypeConversion(conv) {
		const { targetType, expr } = conv;
		const fromType = expr._type ?? this._resolveExprGoType(expr);
		const fromWType = this.toWasmType(fromType);
		const toWType = this.toWasmType(targetType);

		// `[]T(nil)` and `(*T)(nil)`: the target type's nil, not a converted value.
		if (expr.kind === "BasicLit" && expr.litKind === "NIL") {
			this._emitNilValue(targetType, toWType);
			return;
		}

		// `any(x)` boxes x exactly like an assignment to an `any` variable.
		if (isAnyType(targetType, this.mod.checker)) {
			this.emitExpr(expr, "anyref");
			return;
		}

		this.emitExpr(expr, fromWType);

		if (
			isSliceType(fromType, this.mod.checker) &&
			targetType?.kind !== "pointer" &&
			isArrayType(targetType, this.mod.checker)
		) {
			this._emitSliceToArray(fromType, targetType);
			return;
		}

		const complexTarget = this._complexKindOfWType(toWType);
		if (complexTarget) {
			const complexFrom = this._complexKindOfWType(fromWType);
			this._emitComplexConversion(
				{ kind: "basic", name: complexTarget },
				complexFrom ? { kind: "basic", name: complexFrom } : fromType,
				fromWType,
			);
			return;
		}

		// Struct to a struct type (the same one included): a copy in the
		// target's type.
		if (
			isStructType(fromType, this.mod.checker, this.mod) &&
			isStructType(targetType, this.mod.checker, this.mod) &&
			!isPointerToStruct(fromType, this.mod.checker, this.mod) &&
			!isPointerToStruct(targetType, this.mod.checker, this.mod)
		) {
			const src = this._resolveStructInfo({ _type: fromType });
			const dst = this._resolveStructInfo({ _type: targetType });
			if (src && dst) {
				this.emitCloneStruct(src, fromWType, dst);
				return;
			}
		}

		if (fromWType === toWType) {
			this.emitNarrowIntWrap(targetType);
			return;
		}

		if (
			fromWType === "externref" &&
			isByteSlice(targetType, this.mod.checker)
		) {
			this._emitStringToByteSlice({
				kind: "slice",
				elem: this._getSliceElemType(targetType),
			});
			return;
		}

		if (toWType === "externref" && isByteSlice(fromType, this.mod.checker)) {
			this._emitByteSliceToString({
				kind: "slice",
				elem: this._getSliceElemType(fromType),
			});
			return;
		}

		if (
			fromWType === "externref" &&
			isRuneSlice(targetType, this.mod.checker)
		) {
			this._emitStringToRuneSlice(targetType);
			return;
		}

		if (toWType === "externref" && isRuneSlice(fromType, this.mod.checker)) {
			this._emitRuneSliceToString(fromType);
			return;
		}

		if (toWType === "externref") {
			if (fromWType === "i64") {
				// Map values outside [0, 0x10ffff] to U+FFFD before narrowing,
				// because i32.wrap_i64 would otherwise alias 0x100000041 to 'A'.
				const tmp = this.allocLocal(null, "i64");
				this.pushInstruction({ op: "local.set", index: tmp });
				this.pushInstruction({ op: "i32.const", value: 0xfffd });
				this.pushInstruction({ op: "local.get", index: tmp });
				this.pushInstruction("i32.wrap_i64");
				this.pushInstruction({ op: "local.get", index: tmp });
				this.pushInstruction({ op: "i64.const", value: 0x10ffffn });
				this.pushInstruction("i64.gt_u");
				this.pushInstruction("select");
			}
			const funcIdx = this.mod.getStringFromCodePointImportIndex();
			this.pushInstruction({ op: "call", funcIndex: funcIdx });
			return;
		}

		if (toWType === "anyref") {
			if (fromWType === "externref") {
				this.pushInstruction("any.convert_extern");
			}
			return;
		}

		const srcSign = isSigned(fromType) ? "s" : "u";
		const dstSign = isSigned(targetType) ? "s" : "u";
		if (fromWType === "i32" && toWType === "i64") {
			this.pushInstruction(`i64.extend_i32_${srcSign}`);
		} else if (fromWType === "i64" && toWType === "i32") {
			this.pushInstruction("i32.wrap_i64");
			this.emitNarrowIntWrap(targetType);
		} else if (
			(fromWType === "i32" || fromWType === "i64") &&
			(toWType === "f32" || toWType === "f64")
		) {
			this.pushInstruction(`${toWType}.convert_${fromWType}_${srcSign}`);
		} else if (fromWType === "f32" && toWType === "f64") {
			this.pushInstruction("f64.promote_f32");
		} else if (fromWType === "f64" && toWType === "f32") {
			this.pushInstruction("f32.demote_f64");
		} else if (
			(fromWType === "f32" || fromWType === "f64") &&
			(toWType === "i32" || toWType === "i64")
		) {
			this.pushInstruction(`${toWType}.trunc_sat_${fromWType}_${dstSign}`);
			if (toWType === "i32") this.emitNarrowIntWrap(targetType);
		}
	}

	// `[N]T(s)` with the slice on the stack: panics like Go when `len(s) < N`,
	// else builds a fresh array from `s[0:N]`.  Struct and array elements are
	// copied too, so the result shares nothing with `s`.
	_emitSliceToArray(fromType, targetType) {
		const sliceInfo = this.mod.getSliceType(this._getSliceElemType(fromType));
		const arrInfo = sliceInfo.arrInfo;
		const size = this._getArraySize(targetType);
		const sliceW = {
			kind: "ref",
			nullable: true,
			typeIndex: sliceInfo.typeIndex,
		};
		const arrW = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const sTmp = this.acquireTemp(sliceW);
		const lenTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "local.set", index: sTmp });
		this._emitSliceUnpack(sTmp, sliceInfo, { len: lenTmp });

		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction({ op: "i32.const", value: size });
		this.pushInstruction("i32.lt_u");
		this.pushInstruction({ op: "if", blockType: "void" });
		const str = (text) => {
			this.pushInstruction({
				op: "i32.const",
				value: this.mod.internString(text),
			});
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringImportIndex(),
			});
		};
		const concat = () =>
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringConcatImportIndex(),
			});
		str("runtime error: cannot convert slice with length ");
		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStrFromI32ImportIndex(),
		});
		concat();
		str(` to array or pointer to array with length ${size}`);
		concat();
		this.emitRuntimePanicThrow();
		this.pushInstruction("end");

		const dst = this.acquireTemp(arrW);
		this.pushInstruction({ op: "i32.const", value: size });
		this.pushInstruction({
			op: "array.new_default",
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: dst });
		// A nil or empty slice may hold no backing array; `array.copy` traps
		// on a null source even for zero elements.
		if (size > 0) {
			this.pushInstruction({ op: "local.get", index: dst });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.get", index: sTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 0,
			});
			this.pushInstruction({ op: "local.get", index: sTmp });
			this.pushInstruction({
				op: "struct.get",
				typeIndex: sliceInfo.typeIndex,
				fieldIndex: 1,
			});
			this.pushInstruction({ op: "i32.const", value: size });
			this.pushInstruction({
				op: "array.copy",
				typeIndexDst: arrInfo.typeIndex,
				typeIndexSrc: arrInfo.typeIndex,
			});
		}
		this.pushInstruction({ op: "local.get", index: dst });
		const elemType = this._getArrayElemType(targetType);
		if (
			elemType?.kind !== "pointer" &&
			(isArrayType(elemType, this.mod.checker) ||
				(isStructType(elemType, this.mod.checker, this.mod) &&
					!isPointerToStruct(elemType, this.mod.checker, this.mod)))
		) {
			this.emitCopyArray(targetType);
		}
		this.releaseTemp(dst, arrW);
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(sTmp, sliceW);
	}

	_emitComplexConversion(targetType, fromType, fromWType) {
		const isTarget64 = isComplex64(targetType);
		const targetInfo = this.mod.getComplexType(
			isTarget64 ? "complex64" : "complex128",
		);
		if (isComplex(fromType)) {
			const isFrom64 = isComplex64(fromType);
			if (isTarget64 === isFrom64) return;
			const fromInfo = this.mod.getComplexType(
				isFrom64 ? "complex64" : "complex128",
			);
			const fromWTypeRef = {
				kind: "ref",
				nullable: true,
				typeIndex: fromInfo.typeIndex,
				typeName: fromInfo.name,
			};
			const cTmp = this.acquireTemp(fromWTypeRef);
			this.pushInstruction({ op: "local.set", index: cTmp });

			for (let i = 0; i < 2; i++) {
				this.pushInstruction({ op: "local.get", index: cTmp });
				this.pushInstruction({
					op: "struct.get",
					typeIndex: fromInfo.typeIndex,
					typeName: fromInfo.name,
					fieldIndex: i,
				});
				this.pushInstruction(isTarget64 ? "f32.demote_f64" : "f64.promote_f32");
			}

			this.pushInstruction({
				op: "struct.new",
				typeIndex: targetInfo.typeIndex,
				typeName: targetInfo.name,
			});
			this.releaseTemp(cTmp, fromWTypeRef);
			return;
		}

		// From numeric scalar
		const targetF = targetInfo.elemWType;
		const srcSign = isSigned(fromType) ? "s" : "u";
		if (fromWType === "i32" || fromWType === "i64") {
			this.pushInstruction(`${targetF}.convert_${fromWType}_${srcSign}`);
		} else if (fromWType === "f32" && targetF === "f64") {
			this.pushInstruction("f64.promote_f32");
		} else if (fromWType === "f64" && targetF === "f32") {
			this.pushInstruction("f32.demote_f64");
		}
		this.pushInstruction({ op: `${targetF}.const`, value: 0.0 });
		this.pushInstruction({
			op: "struct.new",
			typeIndex: targetInfo.typeIndex,
			typeName: targetInfo.name,
		});
	}

	_emitStringToByteSlice(targetType) {
		const elemGo = targetType.elem;
		const sliceInfo = this.mod.getSliceType(elemGo);
		const arrInfo = sliceInfo.arrInfo;
		const strTmp = this.acquireTemp("externref");
		this.pushInstruction({ op: "local.set", index: strTmp });
		const lenTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "local.get", index: strTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStrToBytesImportIndex(),
		});
		this.pushInstruction({ op: "local.tee", index: lenTmp });
		this.pushInstruction({
			op: "array.new_default",
			typeIndex: arrInfo.typeIndex,
		});
		const arrTmp = this.acquireTemp({
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: arrTmp });
		const iTmp = this.acquireTemp("i32");
		this._emitIndexedCopyLoop(iTmp, lenTmp, () => {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStrByteAtImportIndex(),
			});
			this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
		});

		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction({
			op: "struct.new",
			typeIndex: sliceInfo.typeIndex,
		});

		this.releaseTemp(arrTmp, {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		});
		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(strTmp, "externref");
	}

	// Pushes the code point at UTF-16 index `iTmp` of `strTmp` into `cpTmp`
	// and advances `iTmp` past it (two units for a surrogate pair).
	_emitNextCodePoint(strTmp, iTmp, cpTmp) {
		this.pushInstruction({ op: "local.get", index: strTmp });
		this.pushInstruction({ op: "local.get", index: iTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStringCodePointAtImportIndex(),
		});
		this.pushInstruction({ op: "local.set", index: cpTmp });
		this.pushInstruction({ op: "local.get", index: iTmp });
		this.pushInstruction({ op: "i32.const", value: 1 });
		this.pushInstruction("i32.add");
		this.pushInstruction({ op: "local.get", index: cpTmp });
		this.pushInstruction({ op: "i32.const", value: 0xffff });
		this.pushInstruction("i32.gt_u");
		this.pushInstruction("i32.add");
		this.pushInstruction({ op: "local.set", index: iTmp });
	}

	// Emits `block loop (br_if 1 (i >= n)) body br 0 end end`.
	_emitCountedLoop(iTmp, nTmp, body) {
		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushInstruction({ op: "local.get", index: iTmp });
		this.pushInstruction({ op: "local.get", index: nTmp });
		this.pushInstruction("i32.ge_s");
		this.pushInstruction({ op: "br_if", depth: 1 });
		body();
		this.pushInstruction({ op: "br", depth: 0 });
		this.pushInstruction("end");
		this.pushInstruction("end");
	}

	// []rune(s): one pass counts the code points, a second fills an exactly
	// sized array (cap == len, as for every slice GoFront creates).
	_emitStringToRuneSlice(targetType) {
		const sliceInfo = this.mod.getSliceType(this._getSliceElemType(targetType));
		const arrInfo = sliceInfo.arrInfo;
		const arrW = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const strTmp = this.acquireTemp("externref");
		const unitsTmp = this.acquireTemp("i32");
		const iTmp = this.acquireTemp("i32");
		const kTmp = this.acquireTemp("i32");
		const cpTmp = this.acquireTemp("i32");
		const arrTmp = this.acquireTemp(arrW);
		this.pushInstruction({ op: "local.tee", index: strTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getStringLenImportIndex(),
		});
		this.pushInstruction({ op: "local.set", index: unitsTmp });
		const resetIndex = () => {
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.set", index: iTmp });
			this.pushInstruction({ op: "i32.const", value: 0 });
			this.pushInstruction({ op: "local.set", index: kTmp });
		};
		const bumpK = () => {
			this.pushInstruction({ op: "local.get", index: kTmp });
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "local.set", index: kTmp });
		};
		resetIndex();
		this._emitCountedLoop(iTmp, unitsTmp, () => {
			this._emitNextCodePoint(strTmp, iTmp, cpTmp);
			bumpK();
		});
		this.pushInstruction({ op: "local.get", index: kTmp });
		this.pushInstruction({
			op: "array.new_default",
			typeIndex: arrInfo.typeIndex,
		});
		this.pushInstruction({ op: "local.set", index: arrTmp });
		resetIndex();
		this._emitCountedLoop(iTmp, unitsTmp, () => {
			this._emitNextCodePoint(strTmp, iTmp, cpTmp);
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: kTmp });
			this.pushInstruction({ op: "local.get", index: cpTmp });
			this.pushInstruction({ op: "array.set", typeIndex: arrInfo.typeIndex });
			bumpK();
		});
		this.pushInstruction({ op: "local.get", index: arrTmp });
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.get", index: kTmp });
		this.pushInstruction({ op: "local.get", index: kTmp });
		this.pushInstruction({ op: "struct.new", typeIndex: sliceInfo.typeIndex });
		this.releaseTemp(arrTmp, arrW);
		this.releaseTemp(cpTmp, "i32");
		this.releaseTemp(kTmp, "i32");
		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(unitsTmp, "i32");
		this.releaseTemp(strTmp, "externref");
	}

	// string(runes): concatenates `str_from_code_point` of each element.
	_emitRuneSliceToString(fromType) {
		const sliceInfo = this.mod.getSliceType(this._getSliceElemType(fromType));
		const arrInfo = sliceInfo.arrInfo;
		const sliceW = {
			kind: "ref",
			nullable: true,
			typeIndex: sliceInfo.typeIndex,
		};
		const arrW = { kind: "ref", nullable: true, typeIndex: arrInfo.typeIndex };
		const sTmp = this.acquireTemp(sliceW);
		this.pushInstruction({ op: "local.set", index: sTmp });
		const arrTmp = this.acquireTemp(arrW);
		const offTmp = this.acquireTemp("i32");
		const lenTmp = this.acquireTemp("i32");
		const capTmp = this.acquireTemp("i32");
		this._emitSliceUnpack(sTmp, sliceInfo, {
			arr: arrTmp,
			off: offTmp,
			len: lenTmp,
			cap: capTmp,
		});
		this.releaseTemp(sTmp, sliceW);
		this.releaseTemp(capTmp, "i32");
		const accTmp = this.acquireTemp("externref");
		this.emitBasicLit({ kind: "BasicLit", litKind: "STRING", value: "" });
		this.pushInstruction({ op: "local.set", index: accTmp });
		const iTmp = this.acquireTemp("i32");
		this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "local.set", index: iTmp });
		this._emitCountedLoop(iTmp, lenTmp, () => {
			this.pushInstruction({ op: "local.get", index: accTmp });
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: offTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringFromCodePointImportIndex(),
			});
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getStringConcatImportIndex(),
			});
			this.pushInstruction({ op: "local.set", index: accTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction({ op: "i32.const", value: 1 });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "local.set", index: iTmp });
		});
		this.pushInstruction({ op: "local.get", index: accTmp });
		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(accTmp, "externref");
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(offTmp, "i32");
		this.releaseTemp(arrTmp, arrW);
	}

	_emitByteSliceToString(fromType) {
		const elemGo = fromType.elem;
		const sliceInfo = this.mod.getSliceType(elemGo);
		const arrInfo = sliceInfo.arrInfo;
		const sliceW = {
			kind: "ref",
			nullable: true,
			typeIndex: sliceInfo.typeIndex,
		};
		const arrW = {
			kind: "ref",
			nullable: true,
			typeIndex: arrInfo.typeIndex,
		};
		const sTmp = this.acquireTemp(sliceW);
		this.pushInstruction({ op: "local.set", index: sTmp });
		const arrTmp = this.acquireTemp(arrW);
		const offTmp = this.acquireTemp("i32");
		const lenTmp = this.acquireTemp("i32");
		const capTmp = this.acquireTemp("i32");
		this._emitSliceUnpack(sTmp, sliceInfo, {
			arr: arrTmp,
			off: offTmp,
			len: lenTmp,
			cap: capTmp,
		});
		this.releaseTemp(sTmp, sliceW);
		this.releaseTemp(capTmp, "i32");

		this.pushInstruction({ op: "local.get", index: lenTmp });
		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getBytesToStrInitImportIndex(),
		});

		const iTmp = this.acquireTemp("i32");
		this._emitIndexedCopyLoop(iTmp, lenTmp, () => {
			this.pushInstruction({ op: "local.get", index: arrTmp });
			this.pushInstruction({ op: "local.get", index: offTmp });
			this.pushInstruction({ op: "local.get", index: iTmp });
			this.pushInstruction("i32.add");
			this.pushInstruction({ op: "array.get", typeIndex: arrInfo.typeIndex });
			this.pushInstruction({
				op: "call",
				funcIndex: this.mod.getBytesToStrPushImportIndex(),
			});
		});

		this.pushInstruction({
			op: "call",
			funcIndex: this.mod.getBytesToStrFinishImportIndex(),
		});

		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(offTmp, "i32");
		this.releaseTemp(arrTmp, arrW);
	}
}
