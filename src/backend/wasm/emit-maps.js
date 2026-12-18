// src/backend/wasm/emit-maps.js
// FunctionEmitter mixin: map runtime helpers (key hash/eq, get/set/delete,
// iteration, clone) and zero values.

import { UnsupportedError } from "../../typechecker/types.js";
import {
	arrayCopy,
	arrayGet,
	arrayNew,
	arrayNewDefault,
	arraySet,
	block,
	br,
	brIf,
	call,
	f32c,
	f64c,
	gget,
	i32c,
	i64c,
	iff,
	lane as laneOp,
	lget,
	loop,
	lset,
	ltee,
	structGet,
	structNew,
	structSet,
} from "./ir.js";
import { ENTRY_FIELD, MAP_FIELD } from "./module-emitter.js";
import {
	isArrayType,
	isComplex,
	isComplex64,
	isInterfaceType,
	isPointerToStruct,
	isStringType,
	refType,
	structFieldList,
	toWasmType,
} from "./types.js";

function _complexTypeFor(mod, t) {
	if (!isComplex(t)) return null;
	const is64 = isComplex64(t);
	return mod.getComplexType(is64 ? "complex64" : "complex128");
}

function _resolveStructType(mod, goType) {
	let t = goType;
	while (t && (t.kind === "TypeName" || t.kind === "Ident")) {
		const info = mod.getStructType(t.name);
		if (info) return info;
		const resolved = mod.checker?.types?.get(t.name);
		if (!resolved || resolved === t) break;
		t = resolved;
	}
	if (t?.kind === "named") return mod.getStructType(t.name) ?? null;
	if (t?.kind === "struct" || t?.kind === "StructType") {
		if (t.name) return mod.getStructType(t.name) ?? null;
		return mod.getAnonStructType(structFieldList(t, mod.checker), t);
	}
	return null;
}

export class MapsEmitter {
	emitMapHelper(fn) {
		const kind = fn._mapHelperKind;
		const mapInfo = fn._mapInfo;
		switch (kind) {
			case "make":
				this.emitMapMake(mapInfo);
				break;
			case "get":
				this.emitMapLookup(mapInfo, false);
				break;
			case "get_ok":
				this.emitMapLookup(mapInfo, true);
				break;
			case "set":
				this.emitMapSet(mapInfo);
				break;
			case "delete":
				this.emitMapDelete(mapInfo);
				break;
			case "len":
				this.emitMapLen(mapInfo);
				break;
			case "clear":
				this.emitMapClear(mapInfo);
				break;
			case "keys":
				this.emitMapProject(mapInfo, false);
				break;
			case "values":
				this.emitMapProject(mapInfo, true);
				break;
		}
	}

	// Struct info for a Go type used as a map key (named struct, alias, anonymous struct, or complex).
	_structInfoForGoType(goType) {
		return (
			_complexTypeFor(this.mod, goType) ?? _resolveStructType(this.mod, goType)
		);
	}

	_unsupportedMapKey(_keyGoType) {
		return null;
	}

	// Hashes the interface value in `keyLocal` with `__any_hash`.  The
	// `usesAnyHash` prescan declares it for every map key that holds an
	// interface; a missed key throws here instead of calling function 0.
	_emitAnyHash(keyLocal) {
		const hashIdx = this.mod.resolveFuncIndex("__any_hash");
		if (hashIdx === null)
			throw new Error(
				"internal: __any_hash was not declared (usesAnyHash scan missed a map key)",
			);
		this.ops(lget(keyLocal), call(hashIdx));
	}

	emitKeyHash(keyLocal, keyGoType) {
		if (isStringType(keyGoType, this.mod.checker)) {
			this.ops(lget(keyLocal), call(this.mod.getStringHashImportIndex()));
			return;
		}
		if (isInterfaceType(keyGoType, this.mod.checker)) {
			this._emitAnyHash(keyLocal);
			return;
		}
		if (isArrayType(keyGoType, this.mod.checker)) {
			const size = this._getArraySize(keyGoType);
			if (size === 0) {
				this.pushInstruction({ op: "i32.const", value: 17 });
				return;
			}
			const elemGoType = this._getArrayElemType(keyGoType);
			const arrInfo = this.mod.getArrayType(elemGoType);
			const h = this.allocLocal(null, "i32");
			this.ops(i32c(17), lset(h));
			const idx = this.allocLocal(null, "i32");
			this.ops(i32c(0), lset(idx));
			const elemLoc = this.allocLocal(null, arrInfo.elemWType);

			this.ops(
				block("void"),
				loop("void"),
				lget(idx),
				i32c(size),
				"i32.ge_s",
				brIf(1),

				lget(keyLocal),
				lget(idx),
				arrayGet(arrInfo.typeIndex),
				lset(elemLoc),

				lget(h),
				i32c(31),
				"i32.mul",
			);
			this.emitKeyHash(elemLoc, elemGoType);
			this.ops(
				"i32.add",
				lset(h),

				lget(idx),
				i32c(1),
				"i32.add",
				lset(idx),
				br(0),
				"end",
				"end",

				lget(h),
			);
			return;
		}
		const wType = toWasmType(keyGoType, this.mod.checker, this.mod);
		if (wType === "i64") {
			this.ops(
				lget(keyLocal),
				"i32.wrap_i64",
				lget(keyLocal),
				i64c(32n),
				"i64.shr_u",
				"i32.wrap_i64",
				"i32.xor",
			);
			const tmp = this.allocLocal(null, "i32");
			this.ops(
				ltee(tmp),
				lget(tmp),
				i32c(16),
				"i32.shr_u",
				"i32.xor",
				i32c(0x45d9f3b),
				"i32.mul",
			);
			return;
		}
		if (wType === "i32") {
			const tmp = this.allocLocal(null, "i32");
			this.ops(
				lget(keyLocal),
				ltee(tmp),
				lget(tmp),
				i32c(16),
				"i32.shr_u",
				"i32.xor",
				i32c(0x45d9f3b),
				"i32.mul",
			);
			return;
		}
		if (wType === "v128") {
			// Lane-wise like a [4]float32 key: h = 17; h = h*31 + hash(lane).
			const isMask = this._isSimdMaskType(keyGoType);
			const laneType = {
				kind: "basic",
				name: isMask ? "int32" : "float32",
			};
			const h = this.allocLocal(null, "i32");
			this.ops(i32c(17), lset(h));
			for (let lane = 0; lane < 4; lane++) {
				const lt = this.allocLocal(null, isMask ? "i32" : "f32");
				this.ops(
					lget(keyLocal),
					laneOp(isMask ? "i32x4.extract_lane" : "f32x4.extract_lane", lane),
					lset(lt),
					lget(h),
					i32c(31),
					"i32.mul",
				);
				this.emitKeyHash(lt, laneType);
				this.ops("i32.add", lset(h));
			}
			this.pushInstruction({ op: "local.get", index: h });
			return;
		}
		// Floats: `x + 0.0` folds -0 onto +0 (they are equal keys in Go) and
		// NaN elements never match (f32.eq/f64.eq returns false in key comparison).
		if (wType === "f32") {
			this.ops(
				lget(keyLocal),
				lget(keyLocal),
				"f32.ne",
				iff("i32"),
				i32c(0),
				"else",
				lget(keyLocal),
				f32c(0),
				"f32.add",
				"i32.reinterpret_f32",
				"end",
			);
			return;
		}
		if (wType === "f64") {
			this.ops(
				lget(keyLocal),
				lget(keyLocal),
				"f64.ne",
				iff("i32"),
				i32c(0),
				"else",
				lget(keyLocal),
				f64c(0),
				"f64.add",
				"i64.reinterpret_f64",
				"i32.wrap_i64",
				"end",
			);
			return;
		}
		const structInfo = this._structInfoForGoType(keyGoType);
		if (
			structInfo &&
			!isPointerToStruct(keyGoType, this.mod.checker, this.mod)
		) {
			// h = 17; for each field: h = h*31 + hash(field)
			const h = this.allocLocal(null, "i32");
			this.ops(i32c(17), lset(h));
			for (let i = 0; i < structInfo.fields.length; i++) {
				const f = structInfo.fields[i];
				const ft = this.allocLocal(null, f.wType);
				this.ops(
					lget(keyLocal),
					structGet(structInfo.typeIndex, i),
					lset(ft),
					lget(h),
					i32c(31),
					"i32.mul",
				);
				this.emitKeyHash(ft, f.goType);
				this.ops("i32.add", lset(h));
			}
			this.pushInstruction({ op: "local.get", index: h });
			return;
		}
		const unsupported = this._unsupportedMapKey(keyGoType);
		if (unsupported) throw new UnsupportedError(unsupported);
		// Pointers/channels: identity equality via ref.eq; no stable hash is
		// available for GC references, so they share a single bucket.
		this.pushInstruction({ op: "i32.const", value: 0 });
	}

	emitKeyEq(k1Local, k2Local, keyGoType) {
		if (isStringType(keyGoType, this.mod.checker)) {
			this.ops(
				lget(k1Local),
				lget(k2Local),
				call(this.mod.getStringCmpImportIndex("==")),
			);
			return;
		}
		if (isInterfaceType(keyGoType, this.mod.checker)) {
			this.ops(lget(k1Local), lget(k2Local));
			this._emitAnyEq();
			return;
		}
		if (isArrayType(keyGoType, this.mod.checker)) {
			const size = this._getArraySize(keyGoType);
			if (size === 0) {
				this.pushInstruction({ op: "i32.const", value: 1 });
				return;
			}
			const elemGoType = this._getArrayElemType(keyGoType);
			const arrInfo = this.mod.getArrayType(elemGoType);

			const idx = this.allocLocal(null, "i32");
			this.ops(i32c(0), lset(idx));
			const eqRes = this.allocLocal(null, "i32");
			this.ops(i32c(1), lset(eqRes));
			const f1 = this.allocLocal(null, arrInfo.elemWType);
			const f2 = this.allocLocal(null, arrInfo.elemWType);

			this.ops(
				block("void"),
				loop("void"),
				lget(idx),
				i32c(size),
				"i32.ge_s",
				brIf(1),

				lget(k1Local),
				lget(idx),
				arrayGet(arrInfo.typeIndex),
				lset(f1),

				lget(k2Local),
				lget(idx),
				arrayGet(arrInfo.typeIndex),
				lset(f2),
			);
			this.emitKeyEq(f1, f2, elemGoType);
			this.ops(
				"i32.eqz",
				iff("void"),
				i32c(0),
				lset(eqRes),
				br(2),
				"end",

				lget(idx),
				i32c(1),
				"i32.add",
				lset(idx),
				br(0),
				"end",
				"end",

				lget(eqRes),
			);
			return;
		}
		const wType = toWasmType(keyGoType, this.mod.checker, this.mod);
		if (wType === "i64") {
			this.ops(lget(k1Local), lget(k2Local), "i64.eq");
			return;
		}
		if (wType === "i32") {
			this.ops(lget(k1Local), lget(k2Local), "i32.eq");
			return;
		}
		if (wType === "f32") {
			this.ops(lget(k1Local), lget(k2Local), "f32.eq");
			return;
		}
		if (wType === "f64") {
			this.ops(lget(k1Local), lget(k2Local), "f64.eq");
			return;
		}
		if (wType === "v128") {
			this.ops(lget(k1Local), lget(k2Local));
			this._emitSimdEq(keyGoType);
			return;
		}
		const structInfo = this._structInfoForGoType(keyGoType);
		if (
			structInfo &&
			!isPointerToStruct(keyGoType, this.mod.checker, this.mod)
		) {
			if (structInfo.fields.length === 0) {
				this.pushInstruction({ op: "i32.const", value: 1 });
				return;
			}
			for (let i = 0; i < structInfo.fields.length; i++) {
				const f = structInfo.fields[i];
				const f1 = this.allocLocal(null, f.wType);
				const f2 = this.allocLocal(null, f.wType);
				for (const [src, dst] of [
					[k1Local, f1],
					[k2Local, f2],
				]) {
					this.ops(lget(src), structGet(structInfo.typeIndex, i), lset(dst));
				}
				this.emitKeyEq(f1, f2, f.goType);
				if (i > 0) this.pushInstruction("i32.and");
			}
			return;
		}
		const unsupported = this._unsupportedMapKey(keyGoType);
		if (unsupported) throw new UnsupportedError(unsupported);
		this.ops(lget(k1Local), lget(k2Local), "ref.eq");
	}

	emitMapMake(mapInfo) {
		const nBucketsLoc = this.allocLocal(null, "i32");
		const cLoc = this.allocLocal(null, "i32");
		const bucketsLoc = this.allocLocal(null, refType(mapInfo.bucketsTypeIndex));
		const entriesLoc = this.allocLocal(null, refType(mapInfo.entriesTypeIndex));

		// nBuckets = 16
		this.ops(
			i32c(16),
			lset(nBucketsLoc),

			// while (nBuckets < cap * 2) { nBuckets <<= 1; }
			block("void"),
			loop("void"),
			lget(nBucketsLoc),
			lget(0),
			i32c(1),
			"i32.shl",
			"i32.ge_s",
			brIf(1),
			lget(nBucketsLoc),
			i32c(1),
			"i32.shl",
			lset(nBucketsLoc),
			br(0),
			"end",
			"end",

			// c = cap > 8 ? cap : 8
			lget(0),
			i32c(8),
			"i32.gt_s",
			iff("i32"),
			lget(0),
			"else",
			i32c(8),
			"end",
			lset(cLoc),

			// buckets = array.new $map_buckets (-1, nBuckets)
			i32c(-1),
			lget(nBucketsLoc),
			arrayNew(mapInfo.bucketsTypeIndex),
			lset(bucketsLoc),

			// entries = array.new_default $map_entries (c)
			lget(cLoc),
			arrayNewDefault(mapInfo.entriesTypeIndex),
			lset(entriesLoc),

			// struct.new $map_K_V
			lget(bucketsLoc),
			lget(entriesLoc),
			i32c(0), // len
			lget(cLoc), // cap
			i32c(0), // count
			i32c(-1), // head
			i32c(-1), // tail
			i32c(-1), // free_head
			lget(nBucketsLoc), // num_buckets
			structNew(mapInfo.typeIndex),
			{ op: "return" },
		);
	}

	// The instructions that read map field `f` (a `MAP_FIELD` name) from the
	// map in local 0 — every map runtime helper takes the map as parameter 0.
	// Splice them into an instruction sequence:
	// `this.ops(...this._mapField(mapInfo, MAP_FIELD.LEN))`.
	_mapField(mapInfo, f) {
		return [lget(0), structGet(mapInfo.typeIndex, f)];
	}

	// The instructions that read `m.entries[idxLoc]`: the entries array, the
	// index, and the array read that leaves the entry on the stack. Splice
	// them into an instruction sequence like `_mapField`.
	_mapEntryAt(mapInfo, idxLoc) {
		return [
			lget(0),
			structGet(mapInfo.typeIndex, MAP_FIELD.ENTRIES),
			lget(idxLoc),
			arrayGet(mapInfo.entriesTypeIndex),
		];
	}

	// Walks a chain of map entries: `idxLoc` holds the first entry index on
	// entry; each pass loads `entries[idx]` into `entryLoc`, runs `onEntry`,
	// then follows entry field `nextField` (ENTRY_FIELD.NEXT = bucket chain,
	// ENTRY_FIELD.ORDER_NEXT = insertion order). The helper owns the
	// block/loop pair, so callbacks never see branch depths.
	_emitMapEntryWalk(
		mapInfo,
		{ idxLoc, entryLoc, nextField, onEntry, beforeAdvance },
	) {
		this.ops(
			block("void"),
			loop("void"),
			lget(idxLoc),
			i32c(-1),
			"i32.eq",
			brIf(1),

			...this._mapEntryAt(mapInfo, idxLoc),
			lset(entryLoc),
		);
		onEntry();

		beforeAdvance?.();
		this.ops(
			lget(entryLoc),
			structGet(mapInfo.entryTypeIndex, nextField),
			lset(idxLoc),
			br(0),
			"end",
			"end",
		);
	}

	// Looks the key (param 1) up in its bucket: computes the bucket of the hash
	// in `hLoc` into `bLoc`, then walks that bucket's chain and runs `onMatch`
	// (with `entryLoc` set) inside the live-entry, key-equal test. `onMatch`
	// must leave the block (return) or the walk continues; `beforeAdvance` runs
	// when an entry does not match. Falls through when no entry matches.
	_emitMapBucketProbe(
		mapInfo,
		{ hLoc, bLoc, idxLoc, entryLoc, keyLoc, onMatch, beforeAdvance },
	) {
		// b = h & (m.num_buckets - 1)
		this.ops(
			lget(hLoc),
			...this._mapField(mapInfo, MAP_FIELD.NUM_BUCKETS),
			i32c(1),
			"i32.sub",
			"i32.and",
			lset(bLoc),

			// idx = m.buckets[b]
			...this._mapField(mapInfo, MAP_FIELD.BUCKETS),
			lget(bLoc),
			arrayGet(mapInfo.bucketsTypeIndex),
			lset(idxLoc),
		);
		this._emitMapEntryWalk(mapInfo, {
			idxLoc,
			entryLoc,
			nextField: ENTRY_FIELD.NEXT,
			beforeAdvance,
			onEntry: () => {
				this.ops(
					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.ACTIVE),
					i32c(1),
					"i32.eq",
					iff("void"),

					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.KEY),
					lset(keyLoc),
				);
				this.emitKeyEq(1, keyLoc, mapInfo.keyGoType);
				this.pushInstruction({ op: "if", blockType: "void" });
				onMatch();
				this.ops("end", "end");
			},
		});
	}

	emitMapLookup(mapInfo, withOk) {
		const hLoc = this.allocLocal(null, "i32");
		const bLoc = this.allocLocal(null, "i32");
		const idxLoc = this.allocLocal(null, "i32");
		const entryLoc = this.allocLocal(null, refType(mapInfo.entryTypeIndex));
		const entryKeyLoc = this.allocLocal(null, mapInfo.keyWType);

		// If m == null -> return zero (and false when withOk)
		this.ops(lget(0), "ref.is_null", iff("void"));
		this.emitZeroValue(mapInfo.valGoType, mapInfo.valWType);
		if (withOk) this.pushInstruction({ op: "i32.const", value: 0 });
		this.ops(
			{ op: "return" },
			"end",

			// h = hash(key)
		);
		this.emitKeyHash(1, mapInfo.keyGoType);
		this.pushInstruction({ op: "local.set", index: hLoc });

		this._emitMapBucketProbe(mapInfo, {
			hLoc,
			bLoc,
			idxLoc,
			entryLoc,
			keyLoc: entryKeyLoc,
			onMatch: () => {
				this.ops(
					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.VAL),
				);
				if (withOk) this.pushInstruction({ op: "i32.const", value: 1 });
				this.pushInstruction({ op: "return" });
			},
		});

		// Not found
		this.emitZeroValue(mapInfo.valGoType, mapInfo.valWType);
		if (withOk) this.pushInstruction({ op: "i32.const", value: 0 });
		this.pushInstruction({ op: "return" });
	}

	emitMapSet(mapInfo) {
		const hLoc = this.allocLocal(null, "i32");
		const bLoc = this.allocLocal(null, "i32");
		const idxLoc = this.allocLocal(null, "i32");
		const entryLoc = this.allocLocal(null, refType(mapInfo.entryTypeIndex));
		const newIdxLoc = this.allocLocal(null, "i32");
		const oldTailLoc = this.allocLocal(null, "i32");
		const tempLoc = this.allocLocal(null, "i32");
		const newEntriesLoc = this.allocLocal(
			null,
			refType(mapInfo.entriesTypeIndex),
		);
		const newBucketsLoc = this.allocLocal(
			null,
			refType(mapInfo.bucketsTypeIndex),
		);
		const currLoc = this.allocLocal(null, "i32");
		const testKeyLoc = this.allocLocal(null, mapInfo.keyWType);

		// 1. Check nil
		this.ops(lget(0), "ref.is_null", iff("void"));
		this.emitPanic("assignment to entry in nil map");
		this.pushInstruction("end");

		// 2. Hash & bucket
		this.emitKeyHash(1, mapInfo.keyGoType);
		this.pushInstruction({ op: "local.set", index: hLoc });

		// 3. Search existing key
		this._emitMapBucketProbe(mapInfo, {
			hLoc,
			bLoc,
			idxLoc,
			entryLoc,
			keyLoc: testKeyLoc,
			onMatch: () => {
				// Key exists: update val in place
				this.ops(
					lget(entryLoc),
					lget(2),
					structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.VAL),
					{ op: "return" },
				);
			},
		});

		// 4. Key not found: insert
		this._emitMapGrowEntries(mapInfo, { tempLoc, newEntriesLoc });
		this._emitMapGrowAndRehashBuckets(mapInfo, {
			hLoc,
			bLoc,
			entryLoc,
			tempLoc,
			newBucketsLoc,
			currLoc,
		});
		this._emitMapInsertEntry(mapInfo, {
			bLoc,
			entryLoc,
			newIdxLoc,
			oldTailLoc,
			tempLoc,
		});
	}

	// Insert path step 1: double the entries array once it is full and the free list is empty.
	_emitMapGrowEntries(mapInfo, { tempLoc, newEntriesLoc }) {
		// Check grow entries: count >= cap && free_head == -1
		this.ops(
			...this._mapField(mapInfo, MAP_FIELD.COUNT),
			...this._mapField(mapInfo, MAP_FIELD.CAP),
			"i32.ge_s",
			...this._mapField(mapInfo, MAP_FIELD.FREE_HEAD),
			i32c(-1),
			"i32.eq",
			"i32.and",
			iff("void"),

			...this._mapField(mapInfo, MAP_FIELD.CAP),
			i32c(1),
			"i32.shl",
			ltee(tempLoc),

			arrayNewDefault(mapInfo.entriesTypeIndex),
			lset(newEntriesLoc),

			lget(newEntriesLoc),
			i32c(0),
			...this._mapField(mapInfo, MAP_FIELD.ENTRIES),
			i32c(0),
			...this._mapField(mapInfo, MAP_FIELD.COUNT),
			arrayCopy(mapInfo.entriesTypeIndex, mapInfo.entriesTypeIndex),

			lget(0),
			lget(newEntriesLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.ENTRIES),

			lget(0),
			lget(tempLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.CAP),
			"end",
		);
	}

	// Insert path step 2: double the bucket array when len >= num_buckets, rehash active entries in insertion order and recompute the bucket of the pending key.
	_emitMapGrowAndRehashBuckets(
		mapInfo,
		{ hLoc, bLoc, entryLoc, tempLoc, newBucketsLoc, currLoc },
	) {
		// Check grow buckets: len >= num_buckets
		this.ops(
			...this._mapField(mapInfo, MAP_FIELD.LEN),
			...this._mapField(mapInfo, MAP_FIELD.NUM_BUCKETS),
			"i32.ge_s",
			iff("void"),

			...this._mapField(mapInfo, MAP_FIELD.NUM_BUCKETS),
			i32c(1),
			"i32.shl",
			lset(tempLoc),

			i32c(-1),
			lget(tempLoc),
			arrayNew(mapInfo.bucketsTypeIndex),
			lset(newBucketsLoc),

			lget(0),
			lget(newBucketsLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.BUCKETS),

			lget(0),
			lget(tempLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.NUM_BUCKETS),

			// Rehash active entries: curr = m.head
			...this._mapField(mapInfo, MAP_FIELD.HEAD),
			lset(currLoc),
		);
		const rehashKeyLoc = this.allocLocal(null, mapInfo.keyWType);
		const rehashBLoc = this.allocLocal(null, "i32");

		this.ops(
			block("void"),
			loop("void"),
			lget(currLoc),
			i32c(-1),
			"i32.eq",
			brIf(1),

			...this._mapEntryAt(mapInfo, currLoc),
			lset(entryLoc),

			lget(entryLoc),
			structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.KEY),
			lset(rehashKeyLoc),
		);
		this.emitKeyHash(rehashKeyLoc, mapInfo.keyGoType);
		this.ops(
			lget(tempLoc),
			i32c(1),
			"i32.sub",
			"i32.and",
			lset(rehashBLoc),

			lget(entryLoc),
			lget(newBucketsLoc),
			lget(rehashBLoc),
			arrayGet(mapInfo.bucketsTypeIndex),
			structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.NEXT),

			lget(newBucketsLoc),
			lget(rehashBLoc),
			lget(currLoc),
			arraySet(mapInfo.bucketsTypeIndex),

			lget(entryLoc),
			structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.ORDER_NEXT),
			lset(currLoc),
			br(0),
			"end",
			"end",

			// Recompute bLoc
			lget(hLoc),
			...this._mapField(mapInfo, MAP_FIELD.NUM_BUCKETS),
			i32c(1),
			"i32.sub",
			"i32.and",
			lset(bLoc),
			"end", // end if len >= num_buckets
		);
	}

	// Insert path step 3: take a slot (free list or append), build the entry, link bucket and insertion order, bump len.
	_emitMapInsertEntry(
		mapInfo,
		{ bLoc, entryLoc, newIdxLoc, oldTailLoc, tempLoc },
	) {
		// Slot index newIdx
		this.ops(
			...this._mapField(mapInfo, MAP_FIELD.FREE_HEAD),
			i32c(-1),
			"i32.ne",
			iff("void"),
			// Pop free list
			...this._mapField(mapInfo, MAP_FIELD.FREE_HEAD),
			lset(newIdxLoc),

			...this._mapEntryAt(mapInfo, newIdxLoc),
			structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.NEXT),
			lset(tempLoc),

			lget(0),
			lget(tempLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.FREE_HEAD),
			"else",
			// newIdx = count; count++
			...this._mapField(mapInfo, MAP_FIELD.COUNT),
			lset(newIdxLoc),

			lget(0),
			lget(newIdxLoc),
			i32c(1),
			"i32.add",
			structSet(mapInfo.typeIndex, MAP_FIELD.COUNT),
			"end",

			// oldTail = m.tail
			...this._mapField(mapInfo, MAP_FIELD.TAIL),
			lset(oldTailLoc),

			// new_entry = struct.new (key, val, next=buckets[b], order_prev=oldTail, order_next=-1, active=1)
			lget(1),
			// The stored key is a copy: later writes to the caller's array or
			// struct must not change the map's key.
		);
		this._emitCopyMapEntry(mapInfo.keyGoType, mapInfo.keyWType);
		this.ops(
			lget(2),
			...this._mapField(mapInfo, MAP_FIELD.BUCKETS),
			lget(bLoc),
			arrayGet(mapInfo.bucketsTypeIndex),
			lget(oldTailLoc),
			i32c(-1),
			i32c(1),
			structNew(mapInfo.entryTypeIndex),
			lset(entryLoc),

			// entries[newIdx] = new_entry
			...this._mapField(mapInfo, MAP_FIELD.ENTRIES),
			lget(newIdxLoc),
			lget(entryLoc),
			arraySet(mapInfo.entriesTypeIndex),

			// buckets[b] = newIdx
			...this._mapField(mapInfo, MAP_FIELD.BUCKETS),
			lget(bLoc),
			lget(newIdxLoc),
			arraySet(mapInfo.bucketsTypeIndex),

			// Link insertion order
			lget(oldTailLoc),
			i32c(-1),
			"i32.ne",
			iff("void"),
			...this._mapEntryAt(mapInfo, oldTailLoc),
			lget(newIdxLoc),
			structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.ORDER_NEXT),
			"else",
			lget(0),
			lget(newIdxLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.HEAD),
			"end",

			// m.tail = newIdx
			lget(0),
			lget(newIdxLoc),
			structSet(mapInfo.typeIndex, MAP_FIELD.TAIL),

			// m.len++
			lget(0),
			...this._mapField(mapInfo, MAP_FIELD.LEN),
			i32c(1),
			"i32.add",
			structSet(mapInfo.typeIndex, MAP_FIELD.LEN),
			{ op: "return" },
		);
	}

	emitMapDelete(mapInfo) {
		const hLoc = this.allocLocal(null, "i32");
		const bLoc = this.allocLocal(null, "i32");
		const idxLoc = this.allocLocal(null, "i32");
		const prevLoc = this.allocLocal(null, "i32");
		const entryLoc = this.allocLocal(null, refType(mapInfo.entryTypeIndex));
		const orderPrevLoc = this.allocLocal(null, "i32");
		const orderNextLoc = this.allocLocal(null, "i32");
		const testKeyLoc = this.allocLocal(null, mapInfo.keyWType);

		this.ops(lget(0), "ref.is_null", iff("void"), { op: "return" }, "end");
		this.emitKeyHash(1, mapInfo.keyGoType);
		this.ops(
			lset(hLoc),

			i32c(-1),
			lset(prevLoc),
		);
		this._emitMapBucketProbe(mapInfo, {
			hLoc,
			bLoc,
			idxLoc,
			entryLoc,
			keyLoc: testKeyLoc,
			onMatch: () => {
				// Unlink bucket
				this.ops(
					lget(prevLoc),
					i32c(-1),
					"i32.ne",
					iff("void"),
					...this._mapEntryAt(mapInfo, prevLoc),
					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.NEXT),
					structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.NEXT),
					"else",
					...this._mapField(mapInfo, MAP_FIELD.BUCKETS),
					lget(bLoc),
					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.NEXT),
					arraySet(mapInfo.bucketsTypeIndex),
					"end",

					// Unlink order
					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.ORDER_PREV),
					lset(orderPrevLoc),

					lget(entryLoc),
					structGet(mapInfo.entryTypeIndex, ENTRY_FIELD.ORDER_NEXT),
					lset(orderNextLoc),

					lget(orderPrevLoc),
					i32c(-1),
					"i32.ne",
					iff("void"),
					...this._mapEntryAt(mapInfo, orderPrevLoc),
					lget(orderNextLoc),
					structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.ORDER_NEXT),
					"else",
					lget(0),
					lget(orderNextLoc),
					structSet(mapInfo.typeIndex, MAP_FIELD.HEAD),
					"end",

					lget(orderNextLoc),
					i32c(-1),
					"i32.ne",
					iff("void"),
					...this._mapEntryAt(mapInfo, orderNextLoc),
					lget(orderPrevLoc),
					structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.ORDER_PREV),
					"else",
					lget(0),
					lget(orderPrevLoc),
					structSet(mapInfo.typeIndex, MAP_FIELD.TAIL),
					"end",

					// Mark inactive & free list
					lget(entryLoc),
					i32c(0),
					structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.ACTIVE),

					lget(entryLoc),
					...this._mapField(mapInfo, MAP_FIELD.FREE_HEAD),
					structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.NEXT),

					lget(0),
					lget(idxLoc),
					structSet(mapInfo.typeIndex, MAP_FIELD.FREE_HEAD),

					// m.len--
					lget(0),
					...this._mapField(mapInfo, MAP_FIELD.LEN),
					i32c(1),
					"i32.sub",
					structSet(mapInfo.typeIndex, MAP_FIELD.LEN),
					{ op: "return" },
				);
			},
			beforeAdvance: () => {
				this.ops(lget(idxLoc), lset(prevLoc));
			},
		});
		this.pushInstruction({ op: "return" });
	}

	emitMapLen(mapInfo) {
		this.ops(
			lget(0),
			"ref.is_null",
			iff("i32"),
			i32c(0),
			"else",
			...this._mapField(mapInfo, MAP_FIELD.LEN),
			"end",
			{ op: "return" },
		);
	}

	emitMapClear(mapInfo) {
		const iLoc = this.allocLocal(null, "i32");
		const entryLoc = this.allocLocal(null, refType(mapInfo.entryTypeIndex));

		this.ops(
			lget(0),
			"ref.is_null",
			iff("void"),
			{ op: "return" },
			"end",

			// buckets[i] = -1
			i32c(0),
			lset(iLoc),
			block("void"),
			loop("void"),
			lget(iLoc),
			...this._mapField(mapInfo, MAP_FIELD.NUM_BUCKETS),
			"i32.ge_s",
			brIf(1),

			...this._mapField(mapInfo, MAP_FIELD.BUCKETS),
			lget(iLoc),
			i32c(-1),
			arraySet(mapInfo.bucketsTypeIndex),

			lget(iLoc),
			i32c(1),
			"i32.add",
			lset(iLoc),
			br(0),
			"end",
			"end",

			// entries[i].active = 0
			i32c(0),
			lset(iLoc),
			block("void"),
			loop("void"),
			lget(iLoc),
			...this._mapField(mapInfo, MAP_FIELD.COUNT),
			"i32.ge_s",
			brIf(1),

			...this._mapEntryAt(mapInfo, iLoc),
			ltee(entryLoc),
			"ref.is_null",
			iff("void"),
			"else",
			lget(entryLoc),
			i32c(0),
			structSet(mapInfo.entryTypeIndex, ENTRY_FIELD.ACTIVE),
			"end",

			lget(iLoc),
			i32c(1),
			"i32.add",
			lset(iLoc),
			br(0),
			"end",
			"end",

			lget(0),
			i32c(0),
			structSet(mapInfo.typeIndex, MAP_FIELD.LEN),
			lget(0),
			i32c(0),
			structSet(mapInfo.typeIndex, MAP_FIELD.COUNT),
			lget(0),
			i32c(-1),
			structSet(mapInfo.typeIndex, MAP_FIELD.HEAD),
			lget(0),
			i32c(-1),
			structSet(mapInfo.typeIndex, MAP_FIELD.TAIL),
			lget(0),
			i32c(-1),
			structSet(mapInfo.typeIndex, MAP_FIELD.FREE_HEAD),
			{ op: "return" },
		);
	}

	emitMapProject(mapInfo, isValues) {
		const sliceInfo = this.mod.getSliceType(
			isValues ? mapInfo.valGoType : mapInfo.keyGoType,
		);
		const lenLoc = this.allocLocal(null, "i32");
		const arrLoc = this.allocLocal(null, refType(sliceInfo.arrInfo.typeIndex));
		const iLoc = this.allocLocal(null, "i32");
		const idxLoc = this.allocLocal(null, "i32");
		const entryLoc = this.allocLocal(null, refType(mapInfo.entryTypeIndex));

		this.ops(
			lget(0),
			"ref.is_null",
			iff("void"),
			gget(sliceInfo.emptyGlobalIndex),
			{ op: "return" },
			"end",

			...this._mapField(mapInfo, MAP_FIELD.LEN),
			lset(lenLoc),

			lget(lenLoc),
			arrayNewDefault(sliceInfo.arrInfo.typeIndex),
			lset(arrLoc),

			i32c(0),
			lset(iLoc),

			...this._mapField(mapInfo, MAP_FIELD.HEAD),
			lset(idxLoc),
		);
		this._emitMapEntryWalk(mapInfo, {
			idxLoc,
			entryLoc,
			nextField: ENTRY_FIELD.ORDER_NEXT,
			onEntry: () => {
				this.ops(
					lget(arrLoc),
					lget(iLoc),
					lget(entryLoc),
					structGet(
						mapInfo.entryTypeIndex,
						isValues ? ENTRY_FIELD.VAL : ENTRY_FIELD.KEY,
					),
					arraySet(sliceInfo.arrInfo.typeIndex),

					lget(iLoc),
					i32c(1),
					"i32.add",
					lset(iLoc),
				);
			},
		});

		this.ops(
			lget(arrLoc),
			i32c(0),
			lget(lenLoc),
			lget(lenLoc),
			structNew(sliceInfo.typeIndex),
			{ op: "return" },
		);
	}
}
