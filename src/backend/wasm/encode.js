// src/backend/wasm/encode.js
// Dependency-free WebAssembly binary encoder (Wasm 2.0, WasmGC, Exception Handling).

// ── LEB128 & Primitive Encoders ──────────────────────────────

export function encodeU32LEB(val) {
	let v = val >>> 0;
	const bytes = [];
	do {
		let byte = v & 0x7f;
		v >>>= 7;
		if (v !== 0) byte |= 0x80;
		bytes.push(byte);
	} while (v !== 0);
	return bytes;
}

export function encodeI32LEB(val) {
	let v = val | 0;
	const bytes = [];
	let more = true;
	while (more) {
		let byte = v & 0x7f;
		v >>= 7;
		if ((v === 0 && (byte & 0x40) === 0) || (v === -1 && (byte & 0x40) !== 0)) {
			more = false;
		} else {
			byte |= 0x80;
		}
		bytes.push(byte);
	}
	return bytes;
}

export function encodeI64LEB(val) {
	let v = BigInt.asIntN(64, typeof val === "bigint" ? val : BigInt(val));
	const bytes = [];
	let more = true;
	while (more) {
		let byte = Number(v & 0x7fn);
		v >>= 7n;
		if (
			(v === 0n && (byte & 0x40) === 0) ||
			(v === -1n && (byte & 0x40) !== 0)
		) {
			more = false;
		} else {
			byte |= 0x80;
		}
		bytes.push(byte);
	}
	return bytes;
}

const _f32Arr = new Float32Array(1);
const _f32Bytes = new Uint8Array(_f32Arr.buffer);
export function encodeF32(val) {
	_f32Arr[0] = Number(val);
	return [_f32Bytes[0], _f32Bytes[1], _f32Bytes[2], _f32Bytes[3]];
}

const _f64Arr = new Float64Array(1);
const _f64Bytes = new Uint8Array(_f64Arr.buffer);
export function encodeF64(val) {
	_f64Arr[0] = Number(val);
	return [
		_f64Bytes[0],
		_f64Bytes[1],
		_f64Bytes[2],
		_f64Bytes[3],
		_f64Bytes[4],
		_f64Bytes[5],
		_f64Bytes[6],
		_f64Bytes[7],
	];
}

const _textEncoder = new TextEncoder();
function encodeString(str) {
	const utf8 = _textEncoder.encode(str);
	return [...encodeU32LEB(utf8.length), ...utf8];
}

// ── ByteWriter ───────────────────────────────────────────────

// Growable byte sink backed by a Uint8Array (4 KiB to start, doubling on
// growth). Length-prefixed payloads are written into a per-depth scratch
// writer and copied once with `Uint8Array.prototype.set`, so no byte is ever
// boxed into an intermediate JS array.
const BYTE_WRITER_INITIAL = 4096;

// Operand kinds of the canonical schema. A scalar kind checks the value with
// `ok`; an array kind checks its length (`len`, when fixed) and each element
// with `elem`. `want` names the expected form in the error.
const isU32 = (v) => Number.isInteger(v) && v >= 0 && v <= 0xffffffff;
const U32 = { want: "a non-negative integer", ok: isU32 };
const LABEL_DEPTHS = {
	want: "an array of label depths (non-negative integers)",
	elem: isU32,
};
const SHUFFLE_LANES = {
	want: "an array of 16 lane indices (integers 0-31)",
	len: 16,
	elem: (x) => Number.isInteger(x) && x >= 0 && x < 32,
};
const V128_BYTES = {
	want: "an array of 16 bytes (integers 0-255)",
	len: 16,
	elem: (x) => Number.isInteger(x) && x >= 0 && x <= 255,
};
const V128_VALUES = {
	want: "an array of 4 numbers",
	len: 4,
	elem: (x) => typeof x === "number",
};
const I32_VALUE = { want: "an integer", ok: Number.isInteger };
const I64_VALUE = {
	want: "an integer or BigInt",
	ok: (v) => typeof v === "bigint" || Number.isInteger(v),
};
const FLOAT_VALUE = { want: "a number", ok: (v) => typeof v === "number" };
// A heap type: a concrete type index or an abstract heap type name, with or
// without its `ref` suffix (`any`, `anyref`, `struct`, `extern`, ...).
const HEAP_TYPE = {
	want: "a type index or an abstract heap type name",
	ok: (v) => isU32(v) || abstractHeapTypeCode(v) !== undefined,
};

function laneIndex(count) {
	return {
		want: `a lane index (integer 0-${count - 1})`,
		ok: (v) => Number.isInteger(v) && v >= 0 && v < count,
	};
}

// The value type code of an abstract heap type name; undefined when `name` is
// not one.
export function abstractHeapTypeCode(name) {
	if (typeof name !== "string") return undefined;
	const code = ValType[name.endsWith("ref") ? name : `${name}ref`];
	return code === undefined || code < 0x69 || code > 0x75 ? undefined : code;
}

function describeOperand(v) {
	if (Array.isArray(v)) return `an array of length ${v.length}`;
	if (typeof v === "string") return JSON.stringify(v);
	if (typeof v === "bigint") return `${v}n`;
	if (v !== null && typeof v === "object") return "an object";
	return String(v);
}

// What is wrong with operand value `v` of `kind`, or null when it is valid.
function operandProblem(kind, v) {
	if (!kind.elem) return kind.ok(v) ? null : describeOperand(v);
	if (!Array.isArray(v)) return describeOperand(v);
	if (kind.len !== undefined && v.length !== kind.len) {
		return `an array of length ${v.length}`;
	}
	for (let i = 0; i < v.length; i++) {
		if (!kind.elem(v[i])) return `element ${i} = ${describeOperand(v[i])}`;
	}
	return null;
}

// Required operand of an instruction: throws instead of encoding a silent 0
// when it is missing or, given its `kind`, malformed. `what` names the
// construct when it is not the instruction's own op.
export function requireOperand(inst, field, what = inst.op, kind = null) {
	if (inst[field] === undefined) {
		throw new Error(
			`WASM instruction '${what}' missing required operand '${field}'`,
		);
	}
	const problem = kind && operandProblem(kind, inst[field]);
	if (problem) {
		throw new Error(
			`WASM instruction '${what}' operand '${field}' must be ${kind.want}, got ${problem}`,
		);
	}
	return inst[field];
}

// Canonical operand schema shared by the encoder and the WAT printer: the
// operands each instruction must carry and the form of each. Both check it on
// entry, so neither can silently print or encode a default for one that is
// missing or malformed.
const REQUIRED_OPERANDS = {
	br: { depth: U32 },
	br_if: { depth: U32 },
	br_on_null: { depth: U32 },
	br_table: { targets: LABEL_DEPTHS, defaultTarget: U32 },
	throw: { index: U32 },
	call: { funcIndex: U32 },
	return_call: { funcIndex: U32 },
	call_indirect: { typeIndex: U32, tableIndex: U32 },
	return_call_indirect: { typeIndex: U32, tableIndex: U32 },
	call_ref: { typeIndex: U32 },
	return_call_ref: { typeIndex: U32 },
	"ref.func": { funcIndex: U32 },
	"local.get": { index: U32 },
	"local.set": { index: U32 },
	"local.tee": { index: U32 },
	"global.get": { index: U32 },
	"global.set": { index: U32 },
	"i32.const": { value: I32_VALUE },
	"i64.const": { value: I64_VALUE },
	"f32.const": { value: FLOAT_VALUE },
	"f64.const": { value: FLOAT_VALUE },
	"struct.new": { typeIndex: U32 },
	"struct.new_default": { typeIndex: U32 },
	"struct.get": { typeIndex: U32, fieldIndex: U32 },
	"struct.get_s": { typeIndex: U32, fieldIndex: U32 },
	"struct.get_u": { typeIndex: U32, fieldIndex: U32 },
	"struct.set": { typeIndex: U32, fieldIndex: U32 },
	"array.new": { typeIndex: U32 },
	"array.new_default": { typeIndex: U32 },
	"array.get": { typeIndex: U32 },
	"array.get_s": { typeIndex: U32 },
	"array.get_u": { typeIndex: U32 },
	"array.set": { typeIndex: U32 },
	"array.new_fixed": { typeIndex: U32, size: U32 },
	"array.new_data": { typeIndex: U32, dataIndex: U32 },
	"array.copy": { typeIndexDst: U32, typeIndexSrc: U32 },
	"i8x16.shuffle": { lanes: SHUFFLE_LANES },
};
for (const [shape, count] of [
	["i8x16", 16],
	["i16x8", 8],
	["i32x4", 4],
	["i64x2", 2],
	["f32x4", 4],
]) {
	const lane = { lane: laneIndex(count) };
	const signed = shape === "i8x16" || shape === "i16x8";
	for (const op of signed
		? [`${shape}.extract_lane_s`, `${shape}.extract_lane_u`]
		: [`${shape}.extract_lane`]) {
		REQUIRED_OPERANDS[op] = lane;
	}
	REQUIRED_OPERANDS[`${shape}.replace_lane`] = lane;
}

// Optional memory-argument operands: defaulted when absent, but checked like
// required ones when present.
const MEMARG_OPERANDS = { align: U32, offset: U32 };

// Ops whose heap type is given as `heapType` (abstract name or type index) or
// as a concrete `typeIndex`; one of the two is required.
const HEAP_TYPE_OPS = new Set([
	"ref.null",
	"ref.test",
	"ref.test_null",
	"ref.cast",
	"ref.cast_null",
]);

// Throws when `inst` lacks an operand the canonical schema requires, or
// carries one in the wrong form.
export function checkOperands(inst) {
	const { op } = inst;
	const required = Object.hasOwn(REQUIRED_OPERANDS, op)
		? REQUIRED_OPERANDS[op]
		: null;
	if (required) {
		for (const field in required) {
			requireOperand(inst, field, op, required[field]);
		}
	}
	if (
		Object.hasOwn(MEM_ALIGN, op) ||
		op === "v128.load" ||
		op === "v128.store"
	) {
		for (const field in MEMARG_OPERANDS) {
			if (inst[field] !== undefined) {
				requireOperand(inst, field, op, MEMARG_OPERANDS[field]);
			}
		}
	}
	if (op === "v128.const") v128ConstOperands(inst);
	if (HEAP_TYPE_OPS.has(op)) heapTypeOperand(inst);
	if (op === "try_table") for (const c of inst.catches ?? []) catchOperands(c);
}

// A v128.const takes exactly one of `bytes` (16 bytes) and `values` (4 f32
// lanes).
function v128ConstOperands(inst) {
	const hasBytes = inst.bytes !== undefined;
	if (hasBytes === (inst.values !== undefined)) {
		throw new Error(
			hasBytes
				? "WASM instruction 'v128.const' takes operand 'bytes' or 'values', not both"
				: "WASM instruction 'v128.const' missing required operand 'bytes' or 'values'",
		);
	}
	if (hasBytes) requireOperand(inst, "bytes", "v128.const", V128_BYTES);
	else requireOperand(inst, "values", "v128.const", V128_VALUES);
}

// The heap type of a ref.null / ref.test / ref.cast: `heapType` when given,
// else the concrete `typeIndex`.
export function heapTypeOperand(inst) {
	if (inst.heapType !== undefined) {
		return requireOperand(inst, "heapType", inst.op, HEAP_TYPE);
	}
	if (inst.typeIndex !== undefined) {
		return requireOperand(inst, "typeIndex", inst.op, U32);
	}
	throw new Error(
		`WASM instruction '${inst.op}' missing required operand 'heapType' or 'typeIndex'`,
	);
}

// A try_table catch clause's operands: `kind`, `label`, and `tagIndex` for the
// tagged kinds.
export function catchOperands(c) {
	const kind = requireOperand(c, "kind", "try_table catch");
	const what = `try_table ${kind}`;
	switch (kind) {
		case "catch":
		case "catch_ref":
			return {
				kind,
				tagIndex: requireOperand(c, "tagIndex", what, U32),
				label: requireOperand(c, "label", what, U32),
			};
		case "catch_all":
		case "catch_all_ref":
			return { kind, label: requireOperand(c, "label", what, U32) };
		default:
			throw new Error(`Unknown catch kind: ${kind}`);
	}
}

export class ByteWriter {
	constructor(capacity = BYTE_WRITER_INITIAL) {
		this.buf = new Uint8Array(capacity);
		this.view = new DataView(this.buf.buffer);
		this.length = 0;
		this._scratch = [];
		this._depth = 0;
	}

	_reserve(extra) {
		const need = this.length + extra;
		if (need <= this.buf.length) return;
		let cap = this.buf.length * 2;
		while (cap < need) cap *= 2;
		const next = new Uint8Array(cap);
		next.set(this.buf.subarray(0, this.length));
		this.buf = next;
		this.view = new DataView(next.buffer);
	}

	u8(b) {
		this._reserve(1);
		this.buf[this.length++] = b;
	}

	u32leb(val) {
		let v = val >>> 0;
		this._reserve(5);
		do {
			let byte = v & 0x7f;
			v >>>= 7;
			if (v !== 0) byte |= 0x80;
			this.buf[this.length++] = byte;
		} while (v !== 0);
	}

	i32leb(val) {
		let v = val | 0;
		this._reserve(5);
		let more = true;
		while (more) {
			let byte = v & 0x7f;
			v >>= 7;
			if (
				(v === 0 && (byte & 0x40) === 0) ||
				(v === -1 && (byte & 0x40) !== 0)
			) {
				more = false;
			} else {
				byte |= 0x80;
			}
			this.buf[this.length++] = byte;
		}
	}

	i64leb(val) {
		let v = BigInt.asIntN(64, typeof val === "bigint" ? val : BigInt(val));
		this._reserve(10);
		let more = true;
		while (more) {
			let byte = Number(v & 0x7fn);
			v >>= 7n;
			if (
				(v === 0n && (byte & 0x40) === 0) ||
				(v === -1n && (byte & 0x40) !== 0)
			) {
				more = false;
			} else {
				byte |= 0x80;
			}
			this.buf[this.length++] = byte;
		}
	}

	f32(val) {
		this._reserve(4);
		this.view.setFloat32(this.length, Number(val), true);
		this.length += 4;
	}

	f64(val) {
		this._reserve(8);
		this.view.setFloat64(this.length, Number(val), true);
		this.length += 8;
	}

	// `arr` is a number array or any Uint8Array.
	bytes(arr) {
		const n = arr.length;
		this._reserve(n);
		this.buf.set(arr, this.length);
		this.length += n;
	}

	utf8(str) {
		const encoded = _textEncoder.encode(str);
		this.u32leb(encoded.length);
		this.bytes(encoded);
	}

	// Writes `count` then each item through `writeItem(writer, item)`.
	vector(items, writeItem) {
		this.u32leb(items.length);
		for (const item of items) writeItem(this, item);
	}

	// Writes `id`, the payload size and the payload produced by
	// `writePayload(writer)`. An empty payload writes nothing and returns -1;
	// otherwise returns the offset of the payload's first byte in this writer.
	section(id, writePayload) {
		const sub = this._scratch[this._depth] ?? new ByteWriter();
		this._scratch[this._depth] = sub;
		sub.length = 0;
		this._depth++;
		try {
			writePayload(sub);
		} finally {
			this._depth--;
		}
		if (sub.length === 0) return -1;
		this.u8(id);
		this.u32leb(sub.length);
		const payloadStart = this.length;
		this.bytes(sub.buf.subarray(0, sub.length));
		return payloadStart;
	}

	toUint8Array() {
		return this.buf.slice(0, this.length);
	}
}

// ── Value Types & Heap Types ─────────────────────────────────

const ValType = {
	i32: 0x7f,
	i64: 0x7e,
	f32: 0x7d,
	f64: 0x7c,
	v128: 0x7b,
	i8: 0x78,
	i16: 0x77,
	funcref: 0x70,
	externref: 0x6f,
	anyref: 0x6e,
	eqref: 0x6d,
	i31ref: 0x6c,
	structref: 0x6b,
	arrayref: 0x6a,
	nullref: 0x71,
	nullfuncref: 0x73,
	nullexternref: 0x72,
	exnref: 0x69,
	nullexnref: 0x75,
};

function encodeValType(type) {
	if (typeof type === "number") {
		return [type];
	}
	if (typeof type === "string") {
		if (ValType[type] !== undefined) return [ValType[type]];
		throw new Error(`Unknown value type: ${type}`);
	}
	if (typeof type === "object" && type !== null) {
		if (type.kind === "ref") {
			const opcode = type.nullable ? 0x63 : 0x64;
			if (typeof type.typeIndex === "number") {
				return [opcode, ...encodeI32LEB(type.typeIndex)];
			}
			if (typeof type.heapType === "string") {
				const ht = ValType[type.heapType] ?? ValType[`${type.heapType}ref`];
				if (ht !== undefined) return [opcode, ht];
			}
			if (typeof type.heapType === "number") {
				return [opcode, ...encodeI32LEB(type.heapType)];
			}
		}
	}
	throw new Error(`Invalid valtype specification: ${JSON.stringify(type)}`);
}

function encodeBlockType(blockType) {
	if (!blockType || blockType === "void") {
		return [0x40];
	}
	if (typeof blockType === "string") {
		return encodeValType(blockType);
	}
	if (typeof blockType === "number") {
		// Type index for multi-value block: signed LEB128
		return encodeI32LEB(blockType);
	}
	return encodeValType(blockType);
}

// ── Instruction Encoders ─────────────────────────────────────

const OPCODES = {
	unreachable: 0x00,
	nop: 0x01,
	block: 0x02,
	loop: 0x03,
	if: 0x04,
	else: 0x05,
	throw: 0x08,
	throw_ref: 0x0a,
	end: 0x0b,
	br: 0x0c,
	br_if: 0x0d,
	br_table: 0x0e,
	return: 0x0f,
	call: 0x10,
	call_indirect: 0x11,
	return_call: 0x12,
	return_call_indirect: 0x13,
	call_ref: 0x14,
	return_call_ref: 0x15,
	try_table: 0x1f,
	drop: 0x1a,
	select: 0x1b,

	"local.get": 0x20,
	"local.set": 0x21,
	"local.tee": 0x22,
	"global.get": 0x23,
	"global.set": 0x24,

	"i32.load": 0x28,
	"i64.load": 0x29,
	"f32.load": 0x2a,
	"f64.load": 0x2b,
	"i32.load8_s": 0x2c,
	"i32.load8_u": 0x2d,
	"i32.load16_s": 0x2e,
	"i32.load16_u": 0x2f,
	"i32.store": 0x36,
	"i64.store": 0x37,
	"f32.store": 0x38,
	"f64.store": 0x39,
	"i32.store8": 0x3a,
	"i32.store16": 0x3b,
	"memory.size": 0x3f,
	"memory.grow": 0x40,

	"i32.const": 0x41,
	"i64.const": 0x42,
	"f32.const": 0x43,
	"f64.const": 0x44,

	"i32.eqz": 0x45,
	"i32.eq": 0x46,
	"i32.ne": 0x47,
	"i32.lt_s": 0x48,
	"i32.lt_u": 0x49,
	"i32.gt_s": 0x4a,
	"i32.gt_u": 0x4b,
	"i32.le_s": 0x4c,
	"i32.le_u": 0x4d,
	"i32.ge_s": 0x4e,
	"i32.ge_u": 0x4f,

	"i64.eqz": 0x50,
	"i64.eq": 0x51,
	"i64.ne": 0x52,
	"i64.lt_s": 0x53,
	"i64.lt_u": 0x54,
	"i64.gt_s": 0x55,
	"i64.gt_u": 0x56,
	"i64.le_s": 0x57,
	"i64.le_u": 0x58,
	"i64.ge_s": 0x59,
	"i64.ge_u": 0x5a,

	"f32.eq": 0x5b,
	"f32.ne": 0x5c,
	"f32.lt": 0x5d,
	"f32.gt": 0x5e,
	"f32.le": 0x5f,
	"f32.ge": 0x60,

	"f64.eq": 0x61,
	"f64.ne": 0x62,
	"f64.lt": 0x63,
	"f64.gt": 0x64,
	"f64.le": 0x65,
	"f64.ge": 0x66,

	"i32.clz": 0x67,
	"i32.ctz": 0x68,
	"i32.popcnt": 0x69,
	"i32.add": 0x6a,
	"i32.sub": 0x6b,
	"i32.mul": 0x6c,
	"i32.div_s": 0x6d,
	"i32.div_u": 0x6e,
	"i32.rem_s": 0x6f,
	"i32.rem_u": 0x70,
	"i32.and": 0x71,
	"i32.or": 0x72,
	"i32.xor": 0x73,
	"i32.shl": 0x74,
	"i32.shr_s": 0x75,
	"i32.shr_u": 0x76,
	"i32.rotl": 0x77,
	"i32.rotr": 0x78,

	"i64.clz": 0x79,
	"i64.ctz": 0x7a,
	"i64.popcnt": 0x7b,
	"i64.add": 0x7c,
	"i64.sub": 0x7d,
	"i64.mul": 0x7e,
	"i64.div_s": 0x7f,
	"i64.div_u": 0x80,
	"i64.rem_s": 0x81,
	"i64.rem_u": 0x82,
	"i64.and": 0x83,
	"i64.or": 0x84,
	"i64.xor": 0x85,
	"i64.shl": 0x86,
	"i64.shr_s": 0x87,
	"i64.shr_u": 0x88,
	"i64.rotl": 0x89,
	"i64.rotr": 0x8a,

	"f32.abs": 0x8b,
	"f32.neg": 0x8c,
	"f32.ceil": 0x8d,
	"f32.floor": 0x8e,
	"f32.trunc": 0x8f,
	"f32.nearest": 0x90,
	"f32.sqrt": 0x91,
	"f32.add": 0x92,
	"f32.sub": 0x93,
	"f32.mul": 0x94,
	"f32.div": 0x95,
	"f32.min": 0x96,
	"f32.max": 0x97,
	"f32.copysign": 0x98,

	"f64.abs": 0x99,
	"f64.neg": 0x9a,
	"f64.ceil": 0x9b,
	"f64.floor": 0x9c,
	"f64.trunc": 0x9d,
	"f64.nearest": 0x9e,
	"f64.sqrt": 0x9f,
	"f64.add": 0xa0,
	"f64.sub": 0xa1,
	"f64.mul": 0xa2,
	"f64.div": 0xa3,
	"f64.min": 0xa4,
	"f64.max": 0xa5,
	"f64.copysign": 0xa6,

	"i32.wrap_i64": 0xa7,
	"i32.trunc_f32_s": 0xa8,
	"i32.trunc_f32_u": 0xa9,
	"i32.trunc_f64_s": 0xaa,
	"i32.trunc_f64_u": 0xab,
	"i64.extend_i32_s": 0xac,
	"i64.extend_i32_u": 0xad,
	"i64.trunc_f32_s": 0xae,
	"i64.trunc_f32_u": 0xaf,
	"i64.trunc_f64_s": 0xb0,
	"i64.trunc_f64_u": 0xb1,
	"f32.convert_i32_s": 0xb2,
	"f32.convert_i32_u": 0xb3,
	"f32.convert_i64_s": 0xb4,
	"f32.convert_i64_u": 0xb5,
	"f32.demote_f64": 0xb6,
	"f64.convert_i32_s": 0xb7,
	"f64.convert_i32_u": 0xb8,
	"f64.convert_i64_s": 0xb9,
	"f64.convert_i64_u": 0xba,
	"f64.promote_f32": 0xbb,
	"i32.reinterpret_f32": 0xbc,
	"i64.reinterpret_f64": 0xbd,
	"f32.reinterpret_i32": 0xbe,
	"f64.reinterpret_i64": 0xbf,

	"i32.extend8_s": 0xc0,
	"i32.extend16_s": 0xc1,
	"i64.extend8_s": 0xc2,
	"i64.extend16_s": 0xc3,
	"i64.extend32_s": 0xc4,

	"ref.null": 0xd0,
	"ref.is_null": 0xd1,
	"ref.func": 0xd2,
	"ref.eq": 0xd3,
	"ref.as_non_null": 0xd4,
	br_on_null: 0xd5,
};

// 0xFC prefixed saturating truncations
const SAT_TRUNC_OPCODES = {
	"i32.trunc_sat_f32_s": 0x00,
	"i32.trunc_sat_f32_u": 0x01,
	"i32.trunc_sat_f64_s": 0x02,
	"i32.trunc_sat_f64_u": 0x03,
	"i64.trunc_sat_f32_s": 0x04,
	"i64.trunc_sat_f32_u": 0x05,
	"i64.trunc_sat_f64_s": 0x06,
	"i64.trunc_sat_f64_u": 0x07,
};

// 0xFB prefixed WasmGC instructions
const GC_OPCODES = {
	"struct.new": 0x00,
	"struct.new_default": 0x01,
	"struct.get": 0x02,
	"struct.get_s": 0x03,
	"struct.get_u": 0x04,
	"struct.set": 0x05,
	"array.new": 0x06,
	"array.new_default": 0x07,
	"array.new_fixed": 0x08,
	"array.new_data": 0x09,
	"array.get": 0x0b,
	"array.get_s": 0x0c,
	"array.get_u": 0x0d,
	"array.set": 0x0e,
	"array.len": 0x0f,
	"array.copy": 0x11,
	"ref.test": 0x14,
	"ref.test_null": 0x15,
	"ref.cast": 0x16,
	"ref.cast_null": 0x17,
	"any.convert_extern": 0x1a,
	"extern.convert_any": 0x1b,
};

// 0xFD prefixed SIMD instructions (Wasm SIMD / v128)
const SIMD_OPCODES = {
	"v128.load": 0,
	"v128.store": 11,
	"v128.const": 12,
	"i8x16.shuffle": 13,
	"i8x16.swizzle": 14,
	"i8x16.splat": 15,
	"i16x8.splat": 16,
	"i32x4.splat": 17,
	"i64x2.splat": 18,
	"f32x4.splat": 19,
	"f64x2.splat": 20,
	"i8x16.extract_lane_s": 21,
	"i8x16.extract_lane_u": 22,
	"i8x16.replace_lane": 23,
	"i16x8.extract_lane_s": 24,
	"i16x8.extract_lane_u": 25,
	"i16x8.replace_lane": 26,
	"i32x4.extract_lane": 27,
	"i32x4.replace_lane": 28,
	"i64x2.extract_lane": 29,
	"i64x2.replace_lane": 30,
	"f32x4.extract_lane": 31,
	"f32x4.replace_lane": 32,
	"i32x4.eq": 55,
	"f32x4.eq": 65,
	"f32x4.ne": 66,
	"f32x4.lt": 67,
	"f32x4.gt": 68,
	"f32x4.le": 69,
	"f32x4.ge": 70,
	"v128.not": 77,
	"v128.and": 78,
	"v128.andnot": 79,
	"v128.or": 80,
	"v128.xor": 81,
	"v128.bitselect": 82,
	"v128.any_true": 83,
	"i32x4.all_true": 163,
	"i32x4.bitmask": 164,
	"f32x4.ceil": 103,
	"f32x4.floor": 104,
	"f32x4.trunc": 105,
	"f32x4.nearest": 106,
	"f32x4.abs": 224,
	"f32x4.neg": 225,
	"f32x4.sqrt": 227,
	"f32x4.add": 228,
	"f32x4.sub": 229,
	"f32x4.mul": 230,
	"f32x4.div": 231,
	"f32x4.min": 232,
	"f32x4.max": 233,
	"f32x4.pmin": 234,
	"f32x4.pmax": 235,
};

// Natural alignment (log2) per load/store opcode; memarg = align, offset.
const MEM_ALIGN = {
	"i32.load": 2,
	"i64.load": 3,
	"f32.load": 2,
	"f64.load": 3,
	"i32.load8_s": 0,
	"i32.load8_u": 0,
	"i32.load16_s": 1,
	"i32.load16_u": 1,
	"i32.store": 2,
	"i64.store": 3,
	"f32.store": 2,
	"f64.store": 3,
	"i32.store8": 0,
	"i32.store16": 1,
};

const CATCH_KIND = {
	catch: 0x00,
	catch_ref: 0x01,
	catch_all: 0x02,
	catch_all_ref: 0x03,
};

function encodeInstruction(inst) {
	if (typeof inst === "string") {
		inst = { op: inst };
	}
	checkOperands(inst);
	const { op } = inst;

	if (MEM_ALIGN[op] !== undefined) {
		return [
			OPCODES[op],
			...encodeU32LEB(inst.align ?? MEM_ALIGN[op]),
			...encodeU32LEB(inst.offset ?? 0),
		];
	}
	if (op === "memory.size" || op === "memory.grow") {
		return [OPCODES[op], 0x00];
	}

	// 1. Check saturating truncations (0xFC prefix)
	if (SAT_TRUNC_OPCODES[op] !== undefined) {
		return [0xfc, ...encodeU32LEB(SAT_TRUNC_OPCODES[op])];
	}

	// 2. Check SIMD opcodes (0xFD prefix)
	if (SIMD_OPCODES[op] !== undefined) {
		const subOp = SIMD_OPCODES[op];
		const bytes = [0xfd, ...encodeU32LEB(subOp)];
		if (op === "v128.load" || op === "v128.store") {
			bytes.push(...encodeU32LEB(inst.align ?? 2));
			bytes.push(...encodeU32LEB(inst.offset ?? 0));
			return bytes;
		}
		if (op === "v128.const") {
			if (inst.bytes !== undefined) bytes.push(...inst.bytes);
			else for (const val of inst.values) bytes.push(...encodeF32(val));
			return bytes;
		}
		if (op === "i8x16.shuffle") {
			for (let i = 0; i < 16; i++) bytes.push(inst.lanes[i]);
			return bytes;
		}
		if (op.includes("extract_lane") || op.includes("replace_lane")) {
			bytes.push(inst.lane & 0xff);
			return bytes;
		}
		return bytes;
	}

	// 2. Check WasmGC opcodes (0xFB prefix)
	if (GC_OPCODES[op] !== undefined) {
		const subOp = GC_OPCODES[op];
		const bytes = [0xfb, ...encodeU32LEB(subOp)];
		if (op === "array.copy") {
			bytes.push(...encodeU32LEB(inst.typeIndexDst));
			bytes.push(...encodeU32LEB(inst.typeIndexSrc));
			return bytes;
		}
		if (op === "array.new_data") {
			bytes.push(...encodeU32LEB(inst.typeIndex));
			bytes.push(...encodeU32LEB(inst.dataIndex));
			return bytes;
		}
		if (op === "array.new_fixed") {
			bytes.push(...encodeU32LEB(inst.typeIndex));
			bytes.push(...encodeU32LEB(inst.size));
			return bytes;
		}
		if (
			op === "array.len" ||
			op === "any.convert_extern" ||
			op === "extern.convert_any"
		) {
			return bytes;
		}
		if (
			op === "ref.cast" ||
			op === "ref.cast_null" ||
			op === "ref.test" ||
			op === "ref.test_null"
		) {
			const ht = heapTypeOperand(inst);
			if (typeof ht === "number") {
				bytes.push(...encodeI32LEB(ht));
			} else {
				const code = abstractHeapTypeCode(ht);
				bytes.push(code);
			}
			return bytes;
		}
		// struct.* and array.new/get/set: type index, plus field index for
		// struct accessors.
		bytes.push(...encodeU32LEB(inst.typeIndex));
		if (op.startsWith("struct.get") || op === "struct.set") {
			bytes.push(...encodeU32LEB(inst.fieldIndex));
		}
		return bytes;
	}

	// 3. Standard opcodes
	if (OPCODES[op] !== undefined) {
		const byte = OPCODES[op];
		switch (op) {
			case "block":
			case "loop":
			case "if":
				return [byte, ...encodeBlockType(inst.blockType)];

			case "br":
			case "br_if":
			case "br_on_null":
				return [byte, ...encodeU32LEB(inst.depth)];

			case "br_table": {
				const { targets, defaultTarget } = inst;
				const count = encodeU32LEB(targets.length);
				const targetBytes = targets.flatMap((t) => encodeU32LEB(t));
				return [byte, ...count, ...targetBytes, ...encodeU32LEB(defaultTarget)];
			}

			case "throw":
				return [byte, ...encodeU32LEB(inst.index)];

			case "throw_ref":
				return [byte];

			case "try_table": {
				const blockTypeBytes = encodeBlockType(inst.blockType);
				const catches = inst.catches ?? [];
				const catchBytes = [
					...encodeU32LEB(catches.length),
					...catches.flatMap((c) => {
						const { kind, tagIndex, label } = catchOperands(c);
						const code = CATCH_KIND[kind];
						return tagIndex === undefined
							? [code, ...encodeU32LEB(label)]
							: [code, ...encodeU32LEB(tagIndex), ...encodeU32LEB(label)];
					}),
				];
				return [byte, ...blockTypeBytes, ...catchBytes];
			}

			case "call":
			case "return_call":
				return [byte, ...encodeU32LEB(inst.funcIndex)];

			case "call_indirect":
			case "return_call_indirect":
				return [
					byte,
					...encodeU32LEB(inst.typeIndex),
					...encodeU32LEB(inst.tableIndex),
				];

			case "call_ref":
			case "return_call_ref":
				return [byte, ...encodeU32LEB(inst.typeIndex)];

			case "ref.func":
				return [byte, ...encodeU32LEB(inst.funcIndex)];

			case "local.get":
			case "local.set":
			case "local.tee":
				return [byte, ...encodeU32LEB(inst.index)];

			case "global.get":
			case "global.set":
				return [byte, ...encodeU32LEB(inst.index)];

			case "i32.const":
				return [byte, ...encodeI32LEB(inst.value)];

			case "i64.const":
				return [byte, ...encodeI64LEB(inst.value)];

			case "f32.const":
				return [byte, ...encodeF32(inst.value)];

			case "f64.const":
				return [byte, ...encodeF64(inst.value)];

			case "ref.null": {
				const ht = heapTypeOperand(inst);
				if (typeof ht === "number") {
					return [byte, ...encodeI32LEB(ht)];
				}
				const code = abstractHeapTypeCode(ht);
				return [byte, code];
			}

			default:
				return [byte];
		}
	}

	throw new Error(`Unsupported WASM instruction opcode: '${op}'`);
}

// ── Section Encoders ─────────────────────────────────────────

// Each metadata section encoder returns its complete section (id, size and
// payload) as a Uint8Array, empty when the section is absent.
function writeSection(id, writePayload) {
	const w = new ByteWriter();
	w.section(id, writePayload);
	return w.toUint8Array();
}

function writeValType(w, type) {
	w.bytes(encodeValType(type));
}

function writeTypeEntry(w, t) {
	if (t.form === "rec") {
		// Recursive type group: 0x4E, count, types
		w.u8(0x4e);
		w.vector(t.types, writeTypeEntry);
		return;
	}

	if (t.sub) {
		const superIndices =
			t.superTypeIndex !== undefined
				? [t.superTypeIndex]
				: (t.superTypeIndices ?? []);
		w.u8(0x50);
		w.vector(superIndices, (v, i) => v.u32leb(i));
	}

	if (t.form === "struct") {
		// Struct type: 0x5F, vector of fields [valtype, mutability]
		w.u8(0x5f);
		w.vector(t.fields ?? [], (v, f) => {
			writeValType(v, f.type);
			v.u8(f.mutable ? 0x01 : 0x00);
		});
	} else if (t.form === "array") {
		// Array type: 0x5E, field [valtype, mutability]
		w.u8(0x5e);
		writeValType(w, t.elemType ?? t.type);
		w.u8(t.mutable ? 0x01 : 0x00);
	} else {
		// Function type: 0x60, params vector, results vector
		w.u8(0x60);
		w.vector(t.params ?? [], writeValType);
		w.vector(t.results ?? [], writeValType);
	}
}

function encodeTypeSection(types) {
	if (!types || types.length === 0) return new Uint8Array(0);
	return writeSection(1, (w) => w.vector(types, writeTypeEntry));
}

function writeLimits(w, min, max) {
	w.u8(max !== undefined ? 0x01 : 0x00);
	w.u32leb(min);
	if (max !== undefined) w.u32leb(max);
}

function writeImport(w, imp) {
	w.utf8(imp.module);
	w.utf8(imp.name);
	switch (imp.kind) {
		case "func":
			w.u8(0x00);
			w.u32leb(imp.typeIndex ?? 0);
			break;
		case "table":
			w.u8(0x01);
			writeValType(w, imp.elemType ?? "funcref");
			writeLimits(w, imp.min ?? 0, imp.max);
			break;
		case "memory":
			w.u8(0x02);
			writeLimits(w, imp.min ?? 1, imp.max);
			break;
		case "global":
			w.u8(0x03);
			writeValType(w, imp.type);
			w.u8(imp.mutable ? 0x01 : 0x00);
			break;
		case "tag":
			w.u8(0x04);
			w.u8(0x00);
			w.u32leb(imp.typeIndex ?? 0);
			break;
		default:
			throw new Error(`Unknown import kind: ${imp.kind}`);
	}
}

function encodeImportSection(imports) {
	if (!imports || imports.length === 0) return new Uint8Array(0);
	return writeSection(2, (w) => w.vector(imports, writeImport));
}

function encodeFunctionSection(funcs) {
	if (!funcs || funcs.length === 0) return new Uint8Array(0);
	return writeSection(3, (w) =>
		w.vector(funcs, (v, fn) => v.u32leb(fn.typeIndex ?? 0)),
	);
}

function encodeTagSection(tags) {
	if (!tags || tags.length === 0) return new Uint8Array(0);
	return writeSection(13, (w) =>
		w.vector(tags, (v, tag) => {
			v.u8(0x00);
			v.u32leb(tag.typeIndex ?? 0);
		}),
	);
}

// Single linear memory: `{ min, max }` in 64 KiB pages.  `max` is optional;
// the shared-buffer runtime only grows the memory inside the start function,
// before any JS TypedArray view exists.
function encodeMemorySection(memory) {
	if (!memory) return new Uint8Array(0);
	return writeSection(5, (w) =>
		w.vector([memory], (v, m) => writeLimits(v, m.min, m.max ?? undefined)),
	);
}

function encodeGlobalSection(globals) {
	if (!globals || globals.length === 0) return new Uint8Array(0);
	return writeSection(6, (w) =>
		w.vector(globals, (v, g) => {
			writeValType(v, g.type);
			v.u8(g.mutable ? 0x01 : 0x00);
			const initInsts = g.init ?? [{ op: "i32.const", value: 0 }];
			for (const inst of initInsts) v.bytes(encodeInstruction(inst));
			if (
				initInsts.length === 0 ||
				initInsts[initInsts.length - 1].op !== "end"
			) {
				v.u8(0x0b);
			}
		}),
	);
}

const EXPORT_KINDS = {
	func: 0x00,
	table: 0x01,
	memory: 0x02,
	global: 0x03,
	tag: 0x04,
};

function encodeExportSection(exports) {
	if (!exports || exports.length === 0) return new Uint8Array(0);
	return writeSection(7, (w) =>
		w.vector(exports, (v, exp) => {
			// Own-property check: `Object.prototype` keys are not export kinds.
			if (!Object.hasOwn(EXPORT_KINDS, exp.kind)) {
				throw new Error(`Unknown export kind: ${exp.kind}`);
			}
			v.utf8(exp.name);
			v.u8(EXPORT_KINDS[exp.kind]);
			v.u32leb(exp.index ?? 0);
		}),
	);
}

function sameValType(a, b) {
	if (a === b) return true;
	if (
		typeof a === "object" &&
		typeof b === "object" &&
		a !== null &&
		b !== null
	) {
		return (
			a.kind === b.kind &&
			a.nullable === b.nullable &&
			a.typeIndex === b.typeIndex &&
			a.heapType === b.heapType
		);
	}
	return false;
}

function encodeElementSection(elements) {
	if (!elements || elements.length === 0) return new Uint8Array(0);
	return writeSection(9, (w) =>
		w.vector([elements], (v, segment) => {
			v.u8(0x03);
			v.u8(0x00);
			v.vector(segment, (x, idx) => x.u32leb(idx));
		}),
	);
}

// Passive data segments: flag 1, then the segment's bytes. Each entry of
// `data` is `{ bytes }` (a Uint8Array or number array). Instructions refer to a
// segment by its index (`array.new_data`).
function encodeDataSection(w, data) {
	if (!data || data.length === 0) return;
	w.section(11, (sw) =>
		sw.vector(data, (v, seg) => {
			v.u8(0x01);
			v.u32leb(seg.bytes.length);
			v.bytes(seg.bytes);
		}),
	);
}

// The segment count, which must precede the code section when code uses
// `array.new_data`.
function encodeDataCountSection(w, data) {
	if (!data || data.length === 0) return;
	w.section(12, (sw) => sw.u32leb(data.length));
}

// Encodes the code section into `w`.  `bodyOffsets` (when given) receives, per
// function, the absolute offset in `w` of the body's first instruction.
function encodeCodeSection(w, funcs, bodyOffsets = null) {
	if (!funcs || funcs.length === 0) return;
	const body = new ByteWriter();
	const relOffsets = [];
	const payloadStart = w.section(10, (sw) =>
		sw.vector(funcs, (v, fn) => {
			// Compress locals: [type1, type1, type2] -> [{ count: 2, type: type1 }, { count: 1, type: type2 }]
			const rawLocals = fn.locals ?? [];
			const compressedLocals = [];
			for (const loc of rawLocals) {
				const locType =
					typeof loc === "string"
						? loc
						: loc.type !== undefined
							? loc.type
							: loc;
				if (
					compressedLocals.length > 0 &&
					sameValType(
						compressedLocals[compressedLocals.length - 1].type,
						locType,
					)
				) {
					compressedLocals[compressedLocals.length - 1].count++;
				} else {
					compressedLocals.push({ count: 1, type: locType });
				}
			}

			body.length = 0;
			body.vector(compressedLocals, (b, group) => {
				b.u32leb(group.count);
				writeValType(b, group.type);
			});
			const localsLen = body.length;

			const bodyInsts = fn.body ?? [];
			for (const inst of bodyInsts) body.bytes(encodeInstruction(inst));
			// Ensure terminating end opcode (0x0B)
			if (
				bodyInsts.length === 0 ||
				bodyInsts[bodyInsts.length - 1].op !== "end"
			) {
				body.u8(0x0b);
			}

			v.u32leb(body.length);
			// Offset of the first instruction within the section payload.
			relOffsets.push(v.length + localsLen);
			v.bytes(body.buf.subarray(0, body.length));
		}),
	);
	if (bodyOffsets) {
		for (const rel of relOffsets) bodyOffsets.push(payloadStart + rel);
	}
}

// ── Top-level Module Encoder ─────────────────────────────────

// Custom section placed right after the header; `isGoFrontWasm` keys off it.
const GOFRONT_SECTION_NAME = "gofront";
export const GOFRONT_SECTION_BYTES = [
	0x00,
	...encodeU32LEB(1 + GOFRONT_SECTION_NAME.length),
	...encodeString(GOFRONT_SECTION_NAME),
];

// True when `bytes` start with the wasm header followed by our custom section.
export function isGoFrontWasm(bytes) {
	const expected = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
	expected.push(...GOFRONT_SECTION_BYTES);
	if (!bytes || bytes.length < expected.length) return false;
	for (let i = 0; i < expected.length; i++) {
		if (bytes[i] !== expected[i]) return false;
	}
	return true;
}

// Encodes the module.  When `mod.sourceMappingURL` is set a trailing
// `sourceMappingURL` custom section is appended, and `mod.codeOffsets` is
// filled with the absolute byte offset of every function body (aligned with
// `mod.funcs`) so a function-level source map can be built.
export function encodeModule(mod) {
	const out = new ByteWriter();
	out.bytes([0x00, 0x61, 0x73, 0x6d]); // \0asm
	out.bytes([0x01, 0x00, 0x00, 0x00]); // version 1
	out.bytes(GOFRONT_SECTION_BYTES);
	out.bytes(encodeTypeSection(mod.types));
	out.bytes(encodeImportSection(mod.imports));
	out.bytes(encodeFunctionSection(mod.funcs));
	out.bytes(encodeMemorySection(mod.memory));
	out.bytes(encodeTagSection(mod.tags));
	out.bytes(encodeGlobalSection(mod.globals));
	out.bytes(encodeExportSection(mod.exports));
	if (typeof mod.start === "number") {
		out.section(8, (w) => w.u32leb(mod.start));
	}
	out.bytes(encodeElementSection(mod.elements));
	encodeDataCountSection(out, mod.data);
	const codeOffsets = [];
	encodeCodeSection(out, mod.funcs, codeOffsets);
	mod.codeOffsets = codeOffsets;
	encodeDataSection(out, mod.data);
	if (mod.sourceMappingURL) {
		out.section(0, (w) => {
			w.utf8("sourceMappingURL");
			w.utf8(mod.sourceMappingURL);
		});
	}
	return out.toUint8Array();
}
