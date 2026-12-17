// src/backend/wasm/ir.js
// IR instruction builders: plain functions returning the exact object shapes
// encode.js checks (checkOperands) and wat.js prints. `FunctionEmitter.ops`
// pushes them through `pushInstruction`, so control-stack tracking is
// unchanged. No new IR fields: `typeName` is the optional WAT label the
// emitters already attach to struct and cast instructions.

// ── Index operands (local/global/throw/ref.func index) ───────

export const lget = (index) => ({ op: "local.get", index });
export const lset = (index) => ({ op: "local.set", index });
export const ltee = (index) => ({ op: "local.tee", index });
export const gget = (index) => ({ op: "global.get", index });
export const gset = (index) => ({ op: "global.set", index });

// ── Const value operands ─────────────────────────────────────

export const i32c = (value) => ({ op: "i32.const", value });
export const i64c = (value) => ({ op: "i64.const", value });
export const f32c = (value) => ({ op: "f32.const", value });
export const f64c = (value) => ({ op: "f64.const", value });

// ── Branch depth operands ────────────────────────────────────

export const br = (depth) => ({ op: "br", depth });
export const brIf = (depth) => ({ op: "br_if", depth });
export const brOnNull = (depth) => ({ op: "br_on_null", depth });
export const brTable = (targets, defaultTarget) => ({
	op: "br_table",
	targets,
	defaultTarget,
});

// ── Call operands ────────────────────────────────────────────

export const call = (funcIndex) => ({ op: "call", funcIndex });
export const refFunc = (funcIndex) => ({ op: "ref.func", funcIndex });
export const callRef = (typeIndex) => ({ op: "call_ref", typeIndex });

// ── Block operands (blockType) ───────────────────────────────

export const block = (blockType) => ({ op: "block", blockType });
export const loop = (blockType) => ({ op: "loop", blockType });
export const iff = (blockType) => ({ op: "if", blockType });
export const tryTable = (blockType, catches) => ({
	op: "try_table",
	blockType,
	catches,
});

// ── Struct operands (typeIndex, fieldIndex, optional typeName) ─

export const structNew = (typeIndex, typeName) =>
	typeName === undefined
		? { op: "struct.new", typeIndex }
		: { op: "struct.new", typeIndex, typeName };

export const structNewDefault = (typeIndex) => ({
	op: "struct.new_default",
	typeIndex,
});

export const structGet = (typeIndex, fieldIndex, typeName) =>
	typeName === undefined
		? { op: "struct.get", typeIndex, fieldIndex }
		: { op: "struct.get", typeIndex, typeName, fieldIndex };

export const structSet = (typeIndex, fieldIndex, typeName) =>
	typeName === undefined
		? { op: "struct.set", typeIndex, fieldIndex }
		: { op: "struct.set", typeIndex, typeName, fieldIndex };

// ── Array operands (typeIndex and friends) ───────────────────

export const arrayNew = (typeIndex) => ({ op: "array.new", typeIndex });
export const arrayNewDefault = (typeIndex) => ({
	op: "array.new_default",
	typeIndex,
});
export const arrayGet = (typeIndex) => ({ op: "array.get", typeIndex });
export const arrayGetU = (typeIndex) => ({ op: "array.get_u", typeIndex });
export const arraySet = (typeIndex) => ({ op: "array.set", typeIndex });
export const arrayNewFixed = (typeIndex, size) => ({
	op: "array.new_fixed",
	typeIndex,
	size,
});
export const arrayNewData = (typeIndex, dataIndex) => ({
	op: "array.new_data",
	typeIndex,
	dataIndex,
});
export const arrayCopy = (typeIndexDst, typeIndexSrc) => ({
	op: "array.copy",
	typeIndexDst,
	typeIndexSrc,
});

// ── Reference operands ───────────────────────────────────────
// `refNull` carries the abstract heap type or a numeric type index in
// `heapType`; the test/cast builders carry a concrete `typeIndex` so wat.js
// prints `$tN` (or the `typeName` label).

export const refNull = (heapType) => ({ op: "ref.null", heapType });
export const refTest = (typeIndex) => ({ op: "ref.test", typeIndex });
export const refCast = (typeIndex, typeName) =>
	typeName === undefined
		? { op: "ref.cast", typeIndex }
		: { op: "ref.cast", typeIndex, typeName };
export const refCastNull = (typeIndex) => ({ op: "ref.cast_null", typeIndex });

// ── SIMD operands ────────────────────────────────────────────

export const lane = (op, laneIndex) => ({ op, lane: laneIndex });
export const v128cBytes = (bytes) => ({ op: "v128.const", bytes });
export const v128cValues = (values) => ({ op: "v128.const", values });
export const shuffle = (lanes) => ({ op: "i8x16.shuffle", lanes });
