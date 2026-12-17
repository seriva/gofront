// test/unit/wasm/wat.test.js
// Tests for WAT text generator.

import { deepStrictEqual } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { relative } from "node:path";
import { refType } from "../../../src/backend/wasm/types.js";
import { emitWat } from "../../../src/backend/wasm/wat.js";
import { assert, compileWasm, join, ROOT, section, test } from "../helpers.js";
import { MALFORMED_OPERANDS } from "./operand-cases.js";

section("WASM WAT Writer");

test("Emits WAT for basic function", () => {
	const mod = {
		types: [{ form: "func", params: ["i32", "i32"], results: ["i32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: [],
				body: [
					{ op: "local.get", index: 0 },
					{ op: "local.get", index: 1 },
					{ op: "i32.add" },
				],
			},
		],
		exports: [{ name: "add", kind: "func", index: 0 }],
	};

	const wat = emitWat(mod);
	assert(wat.includes('(export "add")'), "WAT must include export add");
	assert(
		wat.includes("(param i32 i32) (result i32)"),
		"WAT must include signature",
	);
	assert(wat.includes("local.get 0"), "WAT must include local.get 0");
	assert(wat.includes("i32.add"), "WAT must include i32.add");
});

test("Emits WAT with struct and rec types", () => {
	const mod = {
		types: [
			{
				form: "struct",
				fields: [
					{ type: "i32", mutable: true },
					{ type: "f64", mutable: false },
				],
			},
			{
				form: "rec",
				types: [
					{
						form: "struct",
						fields: [
							{
								type: { kind: "ref", nullable: true, typeIndex: 1 },
								mutable: true,
							},
						],
					},
				],
			},
		],
		funcs: [],
	};

	const wat = emitWat(mod);
	assert(
		wat.includes("(struct (field (mut i32)) (field f64))"),
		"WAT struct fields",
	);
	assert(wat.includes("(rec"), "WAT recursive type");
});

test("Emits WAT for SIMD instructions (v128.const, f32x4.add, extract_lane)", () => {
	const mod = {
		memory: { min: 1, max: 1 },
		types: [{ form: "func", params: [], results: ["f32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: ["v128"],
				body: [
					{ op: "v128.const", values: [1.0, 2.0, 3.0, 4.0] },
					{ op: "local.set", index: 0 },
					{ op: "local.get", index: 0 },
					{ op: "local.get", index: 0 },
					{ op: "f32x4.add" },
					{ op: "f32x4.extract_lane", lane: 0 },
					{ op: "i32.const", value: 0 },
					{ op: "v128.load", offset: 16, align: 2 },
					{ op: "drop" },
				],
			},
		],
		exports: [{ name: "test_simd", kind: "func", index: 0 }],
	};

	const wat = emitWat(mod);
	assert(wat.includes("v128.const f32x4 1 2 3 4"), "WAT v128.const");
	assert(wat.includes("f32x4.add"), "WAT f32x4.add");
	assert(wat.includes("f32x4.extract_lane 0"), "WAT f32x4.extract_lane");
	assert(
		wat.includes("v128.load offset=16 align=4"),
		"WAT v128.load offset and align",
	);
});

test("Emits WAT for v128.const bytes and integer extract_lane", () => {
	const mod = {
		types: [{ form: "func", params: [], results: ["i32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: [],
				body: [
					{
						op: "v128.const",
						bytes: [1, 2, 0, 0, 3, 0, 0, 0, 0, 0, 0, 0, 255, 255, 255, 255],
					},
					{ op: "i32x4.extract_lane", lane: 0 },
				],
			},
		],
		exports: [{ name: "test_wat", kind: "func", index: 0 }],
	};

	const wat = emitWat(mod);
	assert(
		wat.includes("v128.const i32x4 513 3 0 -1"),
		"WAT v128.const bytes as i32x4 lanes",
	);
	assert(wat.includes("i32x4.extract_lane 0"), "WAT i32x4.extract_lane");
});

test("Emits WAT for module with *int containing $ptr_int and $box_int", () => {
	const src = `//gofront:target wasm
package main

func f(x int) *int {
	return &x
}
`;
	const res = compileWasm(src, { emitWat: true });
	assert(!res.errors || res.errors.length === 0, "No compile errors");
	assert(
		res.wat.includes("(type $ptr_int (sub"),
		`WAT must contain (type $ptr_int (sub ...)), got:\n${res.wat}`,
	);
	assert(
		res.wat.includes("(type $box_int (sub $ptr_int"),
		`WAT must contain (type $box_int (sub $ptr_int ...)), got:\n${res.wat}`,
	);
});

test("Emits WAT for SIMD comparison, mask and rounding opcodes", () => {
	const ops = [
		"f32x4.eq",
		"f32x4.ne",
		"f32x4.lt",
		"f32x4.gt",
		"f32x4.le",
		"f32x4.ge",
		"v128.bitselect",
		"v128.any_true",
		"i32x4.all_true",
		"i32x4.bitmask",
		"f32x4.ceil",
		"f32x4.floor",
		"f32x4.trunc",
		"f32x4.nearest",
	];
	const mod = {
		types: [{ form: "func", params: [], results: [] }],
		funcs: [{ typeIndex: 0, locals: [], body: ops.map((op) => ({ op })) }],
		exports: [{ name: "f", kind: "func", index: 0 }],
	};
	const wat = emitWat(mod);
	for (const op of ops) assert(wat.includes(`    ${op}\n`), `WAT ${op}`);
});

section("WAT — required operands fail fast");

function watOf(...body) {
	return emitWat({
		types: [{ kind: "func", params: [], results: [] }],
		funcs: [{ typeIndex: 0, locals: [], body }],
	});
}

for (const [label, inst, expected] of [
	["local.get", { op: "local.get" }, "missing required operand 'index'"],
	["call", { op: "call" }, "missing required operand 'funcIndex'"],
	["br", { op: "br" }, "missing required operand 'depth'"],
	[
		"array.copy without typeIndexSrc",
		{ op: "array.copy", typeIndexDst: 0 },
		"missing required operand 'typeIndexSrc'",
	],
	[
		"array.copy with bare typeIndex",
		{ op: "array.copy", typeIndex: 0 },
		"missing required operand 'typeIndexDst'",
	],
	[
		"array.new_fixed without size",
		{ op: "array.new_fixed", typeIndex: 0 },
		"missing required operand 'size'",
	],
	[
		"try_table catch without kind",
		{ op: "try_table", catches: [{ op: "catch_all", label: 0 }] },
		"missing required operand 'kind'",
	],
	[
		"try_table catch without tagIndex",
		{ op: "try_table", catches: [{ kind: "catch", label: 0 }] },
		"missing required operand 'tagIndex'",
	],
	[
		"i8x16.shuffle wrong length",
		{ op: "i8x16.shuffle", lanes: [0] },
		"16 lane",
	],
	["call_ref", { op: "call_ref" }, "missing required operand 'typeIndex'"],
	[
		"call_ref with only typeName",
		{ op: "call_ref", typeName: "$fn" },
		"missing required operand 'typeIndex'",
	],
	[
		"return_call_ref",
		{ op: "return_call_ref" },
		"missing required operand 'typeIndex'",
	],
	[
		"call_indirect",
		{ op: "call_indirect" },
		"missing required operand 'typeIndex'",
	],
	[
		"return_call_indirect without tableIndex",
		{ op: "return_call_indirect", typeIndex: 0 },
		"missing required operand 'tableIndex'",
	],
	[
		"br_table without targets",
		{ op: "br_table", defaultTarget: 0 },
		"missing required operand 'targets'",
	],
	[
		"br_table without defaultTarget",
		{ op: "br_table", targets: [0] },
		"missing required operand 'defaultTarget'",
	],
	[
		"br_table with non-array targets",
		{ op: "br_table", targets: 0, defaultTarget: 0 },
		"array of label depths",
	],
	["throw", { op: "throw" }, "missing required operand 'index'"],
	["ref.func", { op: "ref.func" }, "missing required operand 'funcIndex'"],
	["global.get", { op: "global.get" }, "missing required operand 'index'"],
	["i32.const", { op: "i32.const" }, "missing required operand 'value'"],
	["f64.const", { op: "f64.const" }, "missing required operand 'value'"],
	[
		"v128.const",
		{ op: "v128.const" },
		"missing required operand 'bytes' or 'values'",
	],
	[
		"replace_lane",
		{ op: "f32x4.replace_lane" },
		"missing required operand 'lane'",
	],
	[
		"struct.new_default",
		{ op: "struct.new_default" },
		"missing required operand 'typeIndex'",
	],
	[
		"struct.get without fieldIndex",
		{ op: "struct.get", typeIndex: 0 },
		"missing required operand 'fieldIndex'",
	],
	[
		"struct.get with only typeName",
		{ op: "struct.get", typeName: "$p", fieldIndex: 0 },
		"missing required operand 'typeIndex'",
	],
	["array.get", { op: "array.get" }, "missing required operand 'typeIndex'"],
	["array.set", { op: "array.set" }, "missing required operand 'typeIndex'"],
	[
		"array.new_data without dataIndex",
		{ op: "array.new_data", typeIndex: 0 },
		"missing required operand 'dataIndex'",
	],
	[
		"ref.null without heap type",
		{ op: "ref.null" },
		"missing required operand 'heapType' or 'typeIndex'",
	],
	[
		"ref.cast without heap type",
		{ op: "ref.cast" },
		"missing required operand 'heapType' or 'typeIndex'",
	],
	[
		"try_table catch_ref without label",
		{ op: "try_table", catches: [{ kind: "catch_ref", tagIndex: 0 }] },
		"missing required operand 'label'",
	],
	[
		"extract_lane",
		{ op: "i32x4.extract_lane" },
		"missing required operand 'lane'",
	],
	...MALFORMED_OPERANDS,
]) {
	test(`WAT rejects ${label}`, () => {
		let msg = null;
		try {
			watOf(inst, "end");
		} catch (e) {
			msg = e.message;
		}
		assert(msg !== null, `expected throw for ${label}`);
		assert(msg.includes(expected), `got: ${msg}`);
	});
}

test("WAT prints every required operand of indirect calls, ref.null and br_table", () => {
	const wat = watOf(
		{ op: "call_indirect", typeIndex: 2, tableIndex: 0 },
		{ op: "return_call_indirect", typeIndex: 3, tableIndex: 1 },
		{ op: "ref.null", heapType: "extern" },
		{ op: "ref.null", typeIndex: 4 },
		{ op: "struct.new_default", typeIndex: 5 },
		{ op: "br_table", targets: [1, 2], defaultTarget: 0 },
		{ op: "call_ref", typeIndex: 6, typeName: "fn" },
		"end",
	);
	for (const line of [
		"call_indirect 0 (type $t2)",
		"return_call_indirect 1 (type $t3)",
		"ref.null extern",
		"ref.null $t4",
		"struct.new_default $t5",
		"br_table 1 2 0",
		"call_ref $fn",
	]) {
		assert(wat.includes(`    ${line}\n`), `WAT missing '${line}':\n${wat}`);
	}
});

section("WAT ref type constructor");

// Every wasm `ref` value type that names a type index must be built by the
// `refType` constructor in `src/backend/wasm/types.js`; the abstract
// `heapType` refs stay inline. This scan lists any `kind: "ref"` object
// literal carrying a `typeIndex` outside the constructor body.
function inlineRefLiterals(relPath) {
	const src = readFileSync(join(ROOT, relPath), "utf8");
	// Mask the constructor body itself (the one place literals are allowed).
	let masked = src;
	const defAt = src.indexOf("function refType(");
	if (defAt !== -1) {
		const open = src.indexOf("{", defAt);
		let depth = 0;
		let end = open;
		for (let i = open; i < src.length; i++) {
			if (src[i] === "{") depth++;
			else if (src[i] === "}") {
				depth--;
				if (depth === 0) {
					end = i;
					break;
				}
			}
		}
		masked =
			src.slice(0, open) + " ".repeat(end - open + 1) + src.slice(end + 1);
	}
	const violations = [];
	const re = /\{\s*kind:\s*"ref"/g;
	let m = re.exec(masked);
	while (m !== null) {
		let depth = 0;
		let end = -1;
		for (let i = m.index; i < masked.length; i++) {
			if (masked[i] === "{") depth++;
			else if (masked[i] === "}") {
				depth--;
				if (depth === 0) {
					end = i;
					break;
				}
			}
		}
		const lit = masked.slice(m.index, end + 1);
		if (/\btypeIndex\b/.test(lit)) {
			const line = masked.slice(0, m.index).split("\n").length;
			violations.push(`${relPath}:${line}: ${lit.replace(/\s+/g, " ")}`);
		}
		m = re.exec(masked);
	}
	return violations;
}

// Every .js file under the WASM backend, repo-root-relative.
function wasmBackendFiles() {
	const root = join(ROOT, "src/backend/wasm");
	const out = [];
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const full = join(dir, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.name.endsWith(".js")) out.push(relative(ROOT, full));
		}
	};
	walk(root);
	return out;
}

test("refType builds a wasm ref value type", () => {
	const plain = refType(3);
	deepStrictEqual(plain, { kind: "ref", nullable: true, typeIndex: 3 });
	assert(!("typeName" in plain), "refType(3) must not carry a typeName key");
	const named = refType(3, "S", false);
	deepStrictEqual(named, {
		kind: "ref",
		nullable: false,
		typeIndex: 3,
		typeName: "S",
	});
});

test("WASM emitters build typeIndex ref types only through refType", () => {
	const bad = wasmBackendFiles().flatMap(inlineRefLiterals);
	assert(
		bad.length === 0,
		`inline ref literals must go through refType:\n${bad.join("\n")}`,
	);
});
