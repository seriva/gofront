// test/unit/wasm/ir.test.js
// Tests for the WASM IR instruction builders and FunctionEmitter.ops.

import { deepStrictEqual } from "node:assert";
import { FunctionEmitter } from "../../../src/backend/wasm/emit.js";
import { encodeModule } from "../../../src/backend/wasm/encode.js";
import {
	arrayCopy,
	arrayGet,
	arrayGetU,
	arrayNew,
	arrayNewData,
	arrayNewDefault,
	arrayNewFixed,
	arraySet,
	block,
	br,
	brIf,
	brOnNull,
	brTable,
	call,
	callRef,
	f32c,
	f64c,
	gget,
	gset,
	i32c,
	i64c,
	iff,
	lane,
	lget,
	loop,
	lset,
	ltee,
	refCast,
	refCastNull,
	refFunc,
	refNull,
	refTest,
	shuffle,
	structGet,
	structNew,
	structNewDefault,
	structSet,
	tryTable,
	v128cBytes,
	v128cValues,
} from "../../../src/backend/wasm/ir.js";
import { section, test } from "../helpers.js";

section("WASM IR builders");

const ZEROS = new Array(16).fill(0);
const LANES = [0, 4, 1, 5, 2, 6, 3, 7, 8, 12, 9, 13, 10, 14, 11, 15];

// Every builder and the exact instruction object it returns: the field set
// encode.js checks for the op (and wat.js prints). `typeName` is the optional
// WAT label the emitters attach to struct and cast instructions.
const CASES = [
	[lget(3), { op: "local.get", index: 3 }],
	[lset(3), { op: "local.set", index: 3 }],
	[ltee(3), { op: "local.tee", index: 3 }],
	[gget(2), { op: "global.get", index: 2 }],
	[gset(2), { op: "global.set", index: 2 }],
	[i32c(7), { op: "i32.const", value: 7 }],
	[i64c(7n), { op: "i64.const", value: 7n }],
	[f32c(1.5), { op: "f32.const", value: 1.5 }],
	[f64c(1.5), { op: "f64.const", value: 1.5 }],
	[br(2), { op: "br", depth: 2 }],
	[brIf(2), { op: "br_if", depth: 2 }],
	[brOnNull(2), { op: "br_on_null", depth: 2 }],
	[brTable([1, 2], 0), { op: "br_table", targets: [1, 2], defaultTarget: 0 }],
	[call(4), { op: "call", funcIndex: 4 }],
	[refFunc(4), { op: "ref.func", funcIndex: 4 }],
	[block("void"), { op: "block", blockType: "void" }],
	[loop("void"), { op: "loop", blockType: "void" }],
	[iff("void"), { op: "if", blockType: "void" }],
	[
		tryTable("void", [{ kind: "catch_all_ref", label: 0 }]),
		{
			op: "try_table",
			blockType: "void",
			catches: [{ kind: "catch_all_ref", label: 0 }],
		},
	],
	[structNew(5), { op: "struct.new", typeIndex: 5 }],
	[structNew(5, "Box"), { op: "struct.new", typeIndex: 5, typeName: "Box" }],
	[structNewDefault(5), { op: "struct.new_default", typeIndex: 5 }],
	[structGet(5, 1), { op: "struct.get", typeIndex: 5, fieldIndex: 1 }],
	[
		structGet(5, 1, "Box"),
		{
			op: "struct.get",
			typeIndex: 5,
			typeName: "Box",
			fieldIndex: 1,
		},
	],
	[structSet(5, 1), { op: "struct.set", typeIndex: 5, fieldIndex: 1 }],
	[
		structSet(5, 1, "Box"),
		{
			op: "struct.set",
			typeIndex: 5,
			typeName: "Box",
			fieldIndex: 1,
		},
	],
	[arrayNew(5), { op: "array.new", typeIndex: 5 }],
	[arrayNewDefault(5), { op: "array.new_default", typeIndex: 5 }],
	[arrayGet(5), { op: "array.get", typeIndex: 5 }],
	[arrayGetU(5), { op: "array.get_u", typeIndex: 5 }],
	[arraySet(5), { op: "array.set", typeIndex: 5 }],
	[arrayNewFixed(5, 3), { op: "array.new_fixed", typeIndex: 5, size: 3 }],
	[arrayNewData(5, 2), { op: "array.new_data", typeIndex: 5, dataIndex: 2 }],
	[arrayCopy(5, 6), { op: "array.copy", typeIndexDst: 5, typeIndexSrc: 6 }],
	[callRef(5), { op: "call_ref", typeIndex: 5 }],
	[refNull("any"), { op: "ref.null", heapType: "any" }],
	[refTest(5), { op: "ref.test", typeIndex: 5 }],
	[refCast(5), { op: "ref.cast", typeIndex: 5 }],
	[refCast(5, "Box"), { op: "ref.cast", typeIndex: 5, typeName: "Box" }],
	[refCastNull(5), { op: "ref.cast_null", typeIndex: 5 }],
	[lane("f32x4.extract_lane", 2), { op: "f32x4.extract_lane", lane: 2 }],
	[v128cBytes(ZEROS), { op: "v128.const", bytes: ZEROS }],
	[v128cValues([1, 2, 3, 4]), { op: "v128.const", values: [1, 2, 3, 4] }],
	[shuffle(LANES), { op: "i8x16.shuffle", lanes: LANES }],
];

test("every builder returns the field set encode.js checks for its op", () => {
	for (const [inst, want] of CASES) {
		deepStrictEqual(inst, want, `builder output for '${want.op}'`);
		try {
			// encodeModule runs checkOperands over every body instruction.
			encodeModule({
				types: [{ form: "func", params: [], results: [] }],
				funcs: [{ typeIndex: 0, locals: [], body: [inst] }],
			});
		} catch (e) {
			throw new Error(
				`builder output for '${want.op}' failed the operand check: ${e.message}`,
			);
		}
	}
});

test("ops pushes each instruction like pushInstruction does", () => {
	const mod = { lowerResult: null };
	const decl = { params: [] };
	const viaOps = new FunctionEmitter(mod, decl, 0);
	const viaPush = new FunctionEmitter(mod, decl, 0);
	viaOps.ops("block", lget(0), "end");
	viaPush.pushInstruction("block");
	viaPush.pushInstruction({ op: "local.get", index: 0 });
	viaPush.pushInstruction("end");
	deepStrictEqual(viaOps.controlStack, viaPush.controlStack);
	deepStrictEqual(viaOps.body, viaPush.body);
});
