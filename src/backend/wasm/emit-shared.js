// src/backend/wasm/emit-shared.js
// `gofront/shared` linear-memory buffers: a `(base i32, len i32)` struct that
// views the module's single exported memory.  Elements are read/written with
// plain loads/stores so JS can alias the same bytes through a TypedArray.

import {
	block,
	br,
	brIf,
	call,
	gget,
	gset,
	i32c,
	i64c,
	iff,
	lget,
	loop,
	lset,
	ltee,
	structGet,
	structNew,
} from "./ir.js";
import { getSharedInfo, refType } from "./types.js";

const LOAD_OP = {
	f32: "f32.load",
	f64: "f64.load",
	i8: "i32.load8_s",
	u8: "i32.load8_u",
	i16: "i32.load16_s",
	u16: "i32.load16_u",
	i32: "i32.load",
	u32: "i32.load",
};

const STORE_OP = {
	f32: "f32.store",
	f64: "f64.store",
	i8: "i32.store8",
	u8: "i32.store8",
	i16: "i32.store16",
	u16: "i32.store16",
	i32: "i32.store",
	u32: "i32.store",
};

const SHIFT = { 1: 0, 2: 1, 4: 2, 8: 3 };

export class SharedEmitter {
	_sharedInfo(goType) {
		return getSharedInfo(goType, this.mod.checker);
	}

	_sharedElemWType(info) {
		return info.key === "f32" ? "f32" : info.key === "f64" ? "f64" : "i32";
	}

	// Pushes the i32 byte address of `base[idx]` with a bounds check.
	_emitSharedElemAddr(baseNode, indexNode, info) {
		const { wType, typeIndex } = this.mod.getSharedType();
		const bufTmp = this.acquireTemp(wType);
		this.emitExpr(baseNode, wType);
		this.ops(ltee(bufTmp), structGet(typeIndex, 0));
		this._emitCheckedIndex(indexNode, () => {
			this.ops(lget(bufTmp), structGet(typeIndex, 1));
		});
		this._emitSharedScale(info);
		this.pushInstruction("i32.add");
		this.releaseTemp(bufTmp, wType);
	}

	_emitSharedScale(info) {
		const shift = SHIFT[info.bytes];
		if (shift) {
			this.ops(i32c(shift), "i32.shl");
		}
	}

	// Loads the element at the address on the stack, widened to `target`.
	_emitSharedLoad(info, targetWasmType) {
		this.pushInstruction(LOAD_OP[info.key]);
		this._emitSharedWiden(info, targetWasmType);
	}

	_emitSharedWiden(info, targetWasmType) {
		const elemW = this._sharedElemWType(info);
		if (targetWasmType === "i64" && elemW === "i32") {
			this.pushInstruction(
				info.key.startsWith("u") ? "i64.extend_i32_u" : "i64.extend_i32_s",
			);
		} else if (targetWasmType === "f64" && elemW === "f32") {
			this.pushInstruction("f64.promote_f32");
		}
	}

	_emitSharedStore(info) {
		this.pushInstruction(STORE_OP[info.key]);
	}

	// `buf[i]` as an rvalue.
	emitSharedIndexExpr(expr, info, targetWasmType) {
		this._emitSharedElemAddr(expr.expr, expr.index, info);
		this._emitSharedLoad(info, targetWasmType);
	}

	// `buf[i] = v`
	emitSharedIndexAssign(lhs, rhsNode, info) {
		this._emitSharedElemAddr(lhs.expr, lhs.index, info);
		this.emitExpr(rhsNode, this._sharedElemWType(info));
		this._emitSharedStore(info);
	}

	// `buf[i] op= v` / `buf[i]++`: `emitRhs` must leave the new element value
	// (as the element's wasm type) given the old value already on the stack.
	emitSharedIndexUpdate(lhs, info, emitRhs) {
		const addrTmp = this.acquireTemp("i32");
		this._emitSharedElemAddr(lhs.expr, lhs.index, info);
		this.ops(ltee(addrTmp), lget(addrTmp), LOAD_OP[info.key]);
		emitRhs(this._sharedElemWType(info), info.elem);
		this._emitSharedStore(info);
		this.releaseTemp(addrTmp, "i32");
	}

	// `len(buf)`
	emitSharedLen(arg, targetWasmType) {
		const { wType, typeIndex } = this.mod.getSharedType();
		this.emitExpr(arg, wType);
		this.pushInstruction({ op: "struct.get", typeIndex, fieldIndex: 1 });
		if ((targetWasmType ?? "i64") === "i64") {
			this.pushInstruction("i64.extend_i32_u");
		}
	}

	// `shared.NewFloat32(n)` → `__shared_new(n, bytes)`
	emitSharedNew(field, args) {
		const info = getSharedInfo(
			{ kind: "shared", shared: field.slice(3) },
			this.mod.checker,
		);
		if (!info?.ctor) throw new Error(`Unsupported shared.${field}`);
		this._emitIndexArgI32(args[0]);
		this.ops(i32c(info.bytes), call(this.mod.resolveFuncIndex("__shared_new")));
	}

	// `buf.Subarray(lo, hi)` → `__shared_sub(buf, lo, hi, bytes)`
	emitSharedSubarray(recvNode, args, info) {
		const { wType } = this.mod.getSharedType();
		this.emitExpr(recvNode, wType);
		this._emitIndexArgI32(args[0]);
		this._emitIndexArgI32(args[1]);
		this.ops(i32c(info.bytes), call(this.mod.resolveFuncIndex("__shared_sub")));
	}

	_emitIndexArgI32(node) {
		if (this._isI32IndexExpr(node)) {
			this.emitExpr(node, "i32");
			return;
		}
		this.emitExpr(node, "i64");
		this.pushInstruction("i32.wrap_i64");
	}

	// `copy(dst, src)` where at least one side is a shared buffer. Returns the
	// number of elements copied as i64 (or i32 when `targetWasmType` is i32).
	emitSharedCopy(dstNode, srcNode, targetWasmType) {
		const dstInfo = this._sharedInfo(dstNode._type);
		const srcInfo = this._sharedInfo(srcNode._type);
		const info = dstInfo ?? srcInfo;
		const elemW = this._sharedElemWType(info);

		const nTmp = this.acquireTemp("i32");
		const iTmp = this.acquireTemp("i32");
		const dst = this._emitSharedCopyOperand(dstNode, dstInfo, info.elem);
		const src = this._emitSharedCopyOperand(srcNode, srcInfo, info.elem);

		// n = min(len(dst), len(src))
		dst.emitLen();
		src.emitLen();
		const tmpA = this.acquireTemp("i32");
		const tmpB = this.acquireTemp("i32");
		this.ops(
			lset(tmpB),
			ltee(tmpA),
			lget(tmpB),
			lget(tmpA),
			lget(tmpB),
			"i32.lt_s",
			"select",
			lset(nTmp),
		);
		this.releaseTemp(tmpB, "i32");
		this.releaseTemp(tmpA, "i32");

		this.ops(
			i32c(0),
			lset(iTmp),
			block("void"),
			loop("void"),
			lget(iTmp),
			lget(nTmp),
			"i32.ge_s",
			brIf(1),
		);

		dst.emitStore(iTmp, () => src.emitLoad(iTmp, elemW));

		this.ops(lget(iTmp), i32c(1), "i32.add", lset(iTmp), br(0), "end", "end");

		src.release();
		dst.release();
		this.pushInstruction({ op: "local.get", index: nTmp });
		if ((targetWasmType ?? "i64") === "i64") {
			this.pushInstruction("i64.extend_i32_s");
		}
		this.releaseTemp(iTmp, "i32");
		this.releaseTemp(nTmp, "i32");
	}

	// Evaluates one `copy` operand into temps and returns element accessors.
	_emitSharedCopyOperand(node, info, elemGoType) {
		if (info) {
			const { wType, typeIndex } = this.mod.getSharedType();
			const bufTmp = this.acquireTemp(wType);
			this.emitExpr(node, wType);
			this.pushInstruction({ op: "local.set", index: bufTmp });
			const emitAddr = (iTmp) => {
				this.ops(lget(bufTmp), structGet(typeIndex, 0), lget(iTmp));
				this._emitSharedScale(info);
				this.pushInstruction("i32.add");
			};
			return {
				emitLen: () => {
					this.ops(lget(bufTmp), structGet(typeIndex, 1));
				},
				emitLoad: (iTmp) => {
					emitAddr(iTmp);
					this.pushInstruction(LOAD_OP[info.key]);
				},
				emitStore: (iTmp, emitVal) => {
					emitAddr(iTmp);
					emitVal();
					this._emitSharedStore(info);
				},
				release: () => this.releaseTemp(bufTmp, wType),
			};
		}

		// GC slice side.
		const sliceInfo = this.mod.getSliceType(elemGoType);
		const sliceWType = refType(sliceInfo.typeIndex);
		const arrWType = refType(sliceInfo.arrInfo.typeIndex);
		const sliceTmp = this.acquireTemp(sliceWType);
		const arrTmp = this.acquireTemp(arrWType);
		const offTmp = this.acquireTemp("i32");
		const lenTmp = this.acquireTemp("i32");
		this.emitExpr(node, sliceWType);
		this.pushInstruction({ op: "local.set", index: sliceTmp });
		this._emitSliceUnpack(sliceTmp, sliceInfo, {
			arr: arrTmp,
			off: offTmp,
			len: lenTmp,
		});
		const emitIdx = (iTmp) => {
			this.ops(lget(arrTmp), lget(offTmp), lget(iTmp), "i32.add");
		};
		return {
			emitLen: () => this.pushInstruction({ op: "local.get", index: lenTmp }),
			emitLoad: (iTmp) => {
				emitIdx(iTmp);
				this.pushInstruction({
					op: "array.get",
					typeIndex: sliceInfo.arrInfo.typeIndex,
				});
			},
			emitStore: (iTmp, emitVal) => {
				emitIdx(iTmp);
				emitVal();
				this.pushInstruction({
					op: "array.set",
					typeIndex: sliceInfo.arrInfo.typeIndex,
				});
			},
			release: () => {
				this.releaseTemp(lenTmp, "i32");
				this.releaseTemp(offTmp, "i32");
				this.releaseTemp(arrTmp, arrWType);
				this.releaseTemp(sliceTmp, sliceWType);
			},
		};
	}

	// `for i, v := range buf`
	_emitSharedRange(stmt, iterExpr, info, lhs, isAssign) {
		const { wType, typeIndex } = this.mod.getSharedType();
		const elemW = this._sharedElemWType(info);
		const bufTmp = this.acquireTemp(wType);
		const baseTmp = this.acquireTemp("i32");
		const lenTmp = this.acquireTemp("i32");
		const idxTmp = this.acquireTemp("i32");

		this.emitExpr(iterExpr, wType);
		this.ops(
			ltee(bufTmp),
			structGet(typeIndex, 0),
			lset(baseTmp),
			lget(bufTmp),
			structGet(typeIndex, 1),
			lset(lenTmp),
			i32c(0),
			lset(idxTmp),
		);

		const bodyBlock = stmt.body ?? stmt.block;
		const bindVar = (node, wTypeNew, goTypeNew) => {
			if (!node || node.name === "_") return null;
			if (!isAssign) {
				const lIdx = this.allocLocal(node.name, wTypeNew, goTypeNew);
				return { index: lIdx, type: wTypeNew };
			}
			return this.resolveLocal(node) ?? this.mod.resolveGlobal(node.name);
		};
		let idxWType = "i64";
		if (lhs[0] && lhs[0].name !== "_" && !isAssign) {
			const isNonEscaping =
				!this.mutatedCaptures?.has(lhs[0].name) &&
				!this.capturedNames?.includes(lhs[0].name) &&
				!this._varMutatesOrEscapes(bodyBlock, lhs[0].name);
			idxWType = isNonEscaping ? "i32" : "i64";
		}
		const idxLocalInfo = bindVar(lhs[0], idxWType, {
			kind: "basic",
			name: "int",
		});
		const valLocalInfo = bindVar(lhs[1], elemW, info.elem);
		const store = (node, localInfo) => {
			if (this.resolveLocal(node)) {
				this.pushInstruction({ op: "local.set", index: localInfo.index });
			} else {
				this.pushInstruction({ op: "global.set", index: localInfo.index });
			}
		};

		this.pushInstruction({ op: "block", blockType: "void" });
		this.pushControl("break", stmt.label);
		this.pushInstruction({ op: "loop", blockType: "void" });
		this.pushControl("loop", stmt.label);

		this.ops(
			lget(idxTmp),
			lget(lenTmp),
			"i32.ge_s",
			brIf(this.resolveBranchDepth(stmt.label, false)),

			block("void"),
		);
		this.pushControl("continue", stmt.label);

		if (idxLocalInfo) {
			this.pushInstruction({ op: "local.get", index: idxTmp });
			if (idxLocalInfo.type === "i64") this.pushInstruction("i64.extend_i32_s");
			store(lhs[0], idxLocalInfo);
		}
		if (valLocalInfo) {
			this.ops(lget(baseTmp), lget(idxTmp));
			this._emitSharedScale(info);
			this.ops("i32.add", LOAD_OP[info.key]);
			this._emitSharedWiden(info, valLocalInfo.type);
			store(lhs[1], valLocalInfo);
		}

		if (bodyBlock) {
			this._emitRangeBoxes();
			this.emitBlock(bodyBlock);
		}

		this.ops(
			"end",
			lget(idxTmp),
			i32c(1),
			"i32.add",
			lset(idxTmp),
			br(0),
			"end",
			"end",
		);

		this.releaseTemp(idxTmp, "i32");
		this.releaseTemp(lenTmp, "i32");
		this.releaseTemp(baseTmp, "i32");
		this.releaseTemp(bufTmp, wType);
	}

	// Bodies of the synthetic `__shared_new` / `__shared_sub` helpers.
	emitSharedHelper(fn) {
		const { typeIndex, topGlobalIndex } = this.mod.getSharedType();
		if (fn._isSharedHelper === "new") {
			// params: len=0, bytes=1
			const sizeTmp = this.acquireTemp("i32");
			const baseTmp = this.acquireTemp("i32");
			const pagesTmp = this.acquireTemp("i32");

			// len < 0 or len*bytes beyond the i32 address space → panic
			// (the byte size must stay representable after 8-byte rounding).
			this.ops(
				lget(0),
				i32c(0),
				"i32.lt_s",
				lget(0),
				"i64.extend_i32_s",
				lget(1),
				"i64.extend_i32_s",
				"i64.mul",
				i64c(0x7ffffff0),
				"i64.gt_s",
				"i32.or",
				iff("void"),
				call(this.mod.resolveFuncIndex("__shared_len_panic")),
				"unreachable",
				"end",

				// size = (len*bytes + 7) & ~7
				lget(0),
				lget(1),
				"i32.mul",
				i32c(7),
				"i32.add",
				i32c(-8),
				"i32.and",
				lset(sizeTmp),

				// base = top
				gget(topGlobalIndex),
				lset(baseTmp),

				// needed pages = ((base + size) - memory.size*65536 + 65535) >> 16
				lget(baseTmp),
				lget(sizeTmp),
				"i32.add",
				"memory.size",
				i32c(16),
				"i32.shl",
				"i32.sub",
				i32c(65535),
				"i32.add",
				i32c(16),
				"i32.shr_s",
				ltee(pagesTmp),
				i32c(0),
				"i32.gt_s",
				iff("void"),
				lget(pagesTmp),
				"memory.grow",
				i32c(-1),
				"i32.eq",
				iff("void"),
				"unreachable",
				"end",
				"end",

				// top = base + size
				lget(baseTmp),
				lget(sizeTmp),
				"i32.add",
				gset(topGlobalIndex),

				lget(baseTmp),
				lget(0),
				structNew(typeIndex),
				"return",
			);

			this.releaseTemp(pagesTmp, "i32");
			this.releaseTemp(baseTmp, "i32");
			this.releaseTemp(sizeTmp, "i32");
			return;
		}

		// sub: params buf=0, lo=1, hi=2, bytes=3
		// 0 <= lo <= hi <= len, else slice-bounds panic
		this.ops(
			lget(1),
			lget(2),
			"i32.gt_u",
			lget(2),
			lget(0),
			structGet(typeIndex, 1),
			"i32.gt_u",
			"i32.or",
			iff("void"),
		);
		for (const index of [1, 2, 2]) {
			this.ops(lget(index), "i64.extend_i32_s");
		}
		this.ops(
			lget(0),
			structGet(typeIndex, 1),
			i32c(2),
			call(this.mod.getSliceBoundsPanicFuncIndex()),
			"unreachable",
			"end",

			// base + lo*bytes
			lget(0),
			structGet(typeIndex, 0),
			lget(1),
			lget(3),
			"i32.mul",
			"i32.add",
			// hi - lo
			lget(2),
			lget(1),
			"i32.sub",
			structNew(typeIndex),
			"return",
		);
	}
}
