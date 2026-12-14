// test/unit/wasm/encode.test.js
// Tests for WebAssembly binary encoder (LEB128, sections, GC types, execution).

import { readFileSync } from "node:fs";
import {
	ByteWriter,
	encodeF32,
	encodeF64,
	encodeI32LEB,
	encodeI64LEB,
	encodeModule,
	encodeU32LEB,
	isGoFrontWasm,
} from "../../../src/backend/wasm/encode.js";
import { _orderConstInits } from "../../../src/backend/wasm/globals.js";
import * as wasmIndex from "../../../src/backend/wasm/index.js";
import {
	hasNativeWasmOpt,
	optimizeWasm,
} from "../../../src/backend/wasm/optimize.js";
import {
	wasmSigKey,
	wasmTypeKey,
	wasmTypesEqual,
} from "../../../src/backend/wasm/types.js";
import { compileWasm } from "../../../src/compiler.js";
import { Lexer } from "../../../src/lexer/lexer.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import { assert, assertEqual, section, test } from "../helpers.js";
import { MALFORMED_OPERANDS } from "./operand-cases.js";

section("WASM Encoder — LEB128 and Floats");

function assertArrayEqual(actual, expected) {
	assertEqual(JSON.stringify(actual), JSON.stringify(expected));
}

test("LEB128 unsigned 32-bit golden bytes", () => {
	assertArrayEqual(encodeU32LEB(0), [0x00]);
	assertArrayEqual(encodeU32LEB(1), [0x01]);
	assertArrayEqual(encodeU32LEB(127), [0x7f]);
	assertArrayEqual(encodeU32LEB(128), [0x80, 0x01]);
	assertArrayEqual(encodeU32LEB(624485), [0xe5, 0x8e, 0x26]);
});

test("LEB128 signed 32-bit golden bytes", () => {
	assertArrayEqual(encodeI32LEB(0), [0x00]);
	assertArrayEqual(encodeI32LEB(-1), [0x7f]);
	assertArrayEqual(encodeI32LEB(1), [0x01]);
	assertArrayEqual(encodeI32LEB(-624485), [0x9b, 0xf1, 0x59]);
	assertArrayEqual(encodeI32LEB(624485), [0xe5, 0x8e, 0x26]);
});

test("LEB128 signed 64-bit golden bytes", () => {
	assertArrayEqual(encodeI64LEB(0n), [0x00]);
	assertArrayEqual(encodeI64LEB(-1n), [0x7f]);
	assertArrayEqual(encodeI64LEB(1n), [0x01]);
	assertArrayEqual(encodeI64LEB(-624485n), [0x9b, 0xf1, 0x59]);
	assertArrayEqual(encodeI64LEB(624485n), [0xe5, 0x8e, 0x26]);
});

test("Float 32 and Float 64 golden bytes", () => {
	const f32Zero = encodeF32(0);
	assertArrayEqual(f32Zero, [0, 0, 0, 0]);
	const f64Zero = encodeF64(0);
	assertArrayEqual(f64Zero, [0, 0, 0, 0, 0, 0, 0, 0]);

	// 1.0f32 in IEEE-754 little-endian: 0x00, 0x00, 0x80, 0x3F
	assertArrayEqual(encodeF32(1.0), [0x00, 0x00, 0x80, 0x3f]);
});

section("WASM Encoder — Module Validation & Execution");

test("Minimal valid module with add(i32, i32) -> i32", () => {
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

	const bytes = encodeModule(mod);
	assert(
		WebAssembly.validate(bytes),
		"module must pass WebAssembly.validate()",
	);
	const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
	assertEqual(instance.exports.add(10, 32), 42);
	assertEqual(instance.exports.add(-5, 5), 0);
});

test("Module with locals and loops", () => {
	// sum(n: i32) -> i32: computes sum of 1..n
	// local 0: n
	// local 1: sum (i32)
	// local 2: i (i32)
	const mod = {
		types: [{ form: "func", params: ["i32"], results: ["i32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: ["i32", "i32"],
				body: [
					{ op: "i32.const", value: 0 },
					{ op: "local.set", index: 1 }, // sum = 0
					{ op: "i32.const", value: 1 },
					{ op: "local.set", index: 2 }, // i = 1
					{ op: "block", blockType: "void" },
					{ op: "loop", blockType: "void" },
					// if i > n break
					{ op: "local.get", index: 2 },
					{ op: "local.get", index: 0 },
					{ op: "i32.gt_s" },
					{ op: "br_if", depth: 1 },
					// sum += i
					{ op: "local.get", index: 1 },
					{ op: "local.get", index: 2 },
					{ op: "i32.add" },
					{ op: "local.set", index: 1 },
					// i++
					{ op: "local.get", index: 2 },
					{ op: "i32.const", value: 1 },
					{ op: "i32.add" },
					{ op: "local.set", index: 2 },
					{ op: "br", depth: 0 },
					{ op: "end" }, // end loop
					{ op: "end" }, // end block
					{ op: "local.get", index: 1 },
					{ op: "return" },
				],
			},
		],
		exports: [{ name: "sum", kind: "func", index: 0 }],
	};

	const bytes = encodeModule(mod);
	assert(WebAssembly.validate(bytes), "loop module must pass validation");
	const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
	assertEqual(instance.exports.sum(10), 55);
	assertEqual(instance.exports.sum(0), 0);
});

test("WasmGC struct and recursive rec groups validate", () => {
	const mod = {
		types: [
			// Type 0: simple struct
			{
				form: "struct",
				fields: [
					{ type: "i32", mutable: true },
					{ type: "f32", mutable: true },
				],
			},
			// Type 1: rec group with self-referencing struct
			{
				form: "rec",
				types: [
					{
						form: "struct",
						fields: [
							{ type: "i32", mutable: true },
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
		exports: [],
	};

	const bytes = encodeModule(mod);
	assert(WebAssembly.validate(bytes), "GC rec group must pass validation");
});

section("WASM Encoder — SIMD (0xFD) Instructions");

test("SIMD instruction encoding and execution (f32x4.splat, add, extract_lane)", () => {
	// (func (export "add_simd") (result f32)
	//   (f32x4.extract_lane 0
	//     (f32x4.add
	//       (f32x4.splat (f32.const 1.5))
	//       (f32x4.splat (f32.const 2.5)))))
	const mod = {
		types: [{ form: "func", params: [], results: ["f32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: [],
				body: [
					{ op: "f32.const", value: 1.5 },
					{ op: "f32x4.splat" },
					{ op: "f32.const", value: 2.5 },
					{ op: "f32x4.splat" },
					{ op: "f32x4.add" },
					{ op: "f32x4.extract_lane", lane: 0 },
				],
			},
		],
		exports: [{ name: "add_simd", kind: "func", index: 0 }],
	};

	const bytes = encodeModule(mod);
	assert(
		WebAssembly.validate(bytes),
		"SIMD module must pass WebAssembly.validate()",
	);
	const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
	assertEqual(instance.exports.add_simd(), 4.0);
});

test("SIMD v128.const, replace_lane, and f32x4 arithmetic opcodes", () => {
	// Tests LEB128 encoding of sub-opcodes > 127 (e.g. f32x4.add = 228 -> 0xE4 0x01)
	const mod = {
		types: [{ form: "func", params: [], results: ["f32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: ["v128"],
				body: [
					{ op: "v128.const", values: [1.0, 2.0, 3.0, 4.0] },
					{ op: "f32.const", value: 10.0 },
					{ op: "f32x4.replace_lane", lane: 2 },
					{ op: "local.tee", index: 0 },
					{ op: "local.get", index: 0 },
					{ op: "f32x4.mul" },
					{ op: "f32x4.extract_lane", lane: 2 },
				],
			},
		],
		exports: [{ name: "compute", kind: "func", index: 0 }],
	};

	const bytes = encodeModule(mod);
	assert(
		WebAssembly.validate(bytes),
		"SIMD v128.const module must pass validation",
	);
	const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
	assertEqual(instance.exports.compute(), 100.0);
});

test("SIMD v128.load and v128.store encode with memarg", () => {
	const mod = {
		memory: { min: 1, max: 1 },
		types: [{ form: "func", params: [], results: ["f32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: [],
				body: [
					// Store v128 at address 0
					{ op: "i32.const", value: 0 },
					{ op: "f32.const", value: 42.5 },
					{ op: "f32x4.splat" },
					{ op: "v128.store", align: 2, offset: 0 },
					// Load back from address 0
					{ op: "i32.const", value: 0 },
					{ op: "v128.load", align: 2, offset: 0 },
					{ op: "f32x4.extract_lane", lane: 1 },
				],
			},
		],
		exports: [{ name: "roundtrip", kind: "func", index: 0 }],
	};

	const bytes = encodeModule(mod);
	assert(
		WebAssembly.validate(bytes),
		"SIMD load/store module must pass validation",
	);
	const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
	assertEqual(instance.exports.roundtrip(), 42.5);
});

test("SIMD integer extract and replace lane encoding (i32x4, i16x8, i8x16)", () => {
	const mod = {
		types: [{ form: "func", params: [], results: ["i32"] }],
		funcs: [
			{
				typeIndex: 0,
				locals: [],
				body: [
					{ op: "v128.const", bytes: new Array(16).fill(0) },
					{ op: "i32.const", value: 123 },
					{ op: "i32x4.replace_lane", lane: 2 },
					{ op: "i32x4.extract_lane", lane: 2 },
				],
			},
		],
		exports: [{ name: "test_i32", kind: "func", index: 0 }],
	};

	const bytes = encodeModule(mod);
	assert(
		WebAssembly.validate(bytes),
		"i32x4 extract/replace module must pass validation",
	);
	const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes));
	assertEqual(instance.exports.test_i32(), 123);
});

section("WASM Encoder — SIMD comparisons, masks and rounding");

// Builds a module exporting f(a, b: f32) -> i32 with `body` reading the two
// params splatted into v128 values via locals 2 (a) and 3 (b).
function simdCompareModule(body, result = "i32") {
	return {
		types: [{ form: "func", params: ["f32", "f32"], results: [result] }],
		funcs: [
			{
				typeIndex: 0,
				locals: ["v128", "v128"],
				body: [
					{ op: "local.get", index: 0 },
					{ op: "f32x4.splat" },
					{ op: "local.set", index: 2 },
					{ op: "local.get", index: 1 },
					{ op: "f32x4.splat" },
					{ op: "local.set", index: 3 },
					...body,
				],
			},
		],
		exports: [{ name: "f", kind: "func", index: 0 }],
	};
}

const getA = { op: "local.get", index: 2 };
const getB = { op: "local.get", index: 3 };

test("SIMD f32x4 comparisons with bitmask (multi-byte LEB128 sub-opcodes)", () => {
	// i32x4.bitmask is sub-opcode 164 = 0xA4 0x01.
	const expected = {
		"f32x4.eq": (a, b) => a === b,
		"f32x4.ne": (a, b) => a !== b,
		"f32x4.lt": (a, b) => a < b,
		"f32x4.gt": (a, b) => a > b,
		"f32x4.le": (a, b) => a <= b,
		"f32x4.ge": (a, b) => a >= b,
	};
	for (const [op, ref] of Object.entries(expected)) {
		const bytes = encodeModule(
			simdCompareModule([getA, getB, { op }, { op: "i32x4.bitmask" }]),
		);
		assert(WebAssembly.validate(bytes), `${op} module must validate`);
		const f = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.f;
		for (const [a, b] of [
			[1, 2],
			[2, 2],
			[3, 2],
			[Number.NaN, 1],
			[0, -0],
		]) {
			assertEqual(f(a, b), ref(Math.fround(a), Math.fround(b)) ? 15 : 0);
		}
	}
	const sub = encodeModule(
		simdCompareModule([
			getA,
			getB,
			{ op: "f32x4.lt" },
			{ op: "i32x4.bitmask" },
		]),
	);
	assert(
		sub.join(",").includes("253,164,1"),
		"bitmask sub-opcode encodes as 0xFD 0xA4 0x01",
	);
});

test("SIMD any_true, all_true, bitselect, not and andnot", () => {
	const run = (body, a, b) => {
		const bytes = encodeModule(simdCompareModule(body));
		assert(WebAssembly.validate(bytes), "module must validate");
		return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.f(
			a,
			b,
		);
	};
	const lt = [getA, getB, { op: "f32x4.lt" }];
	assertEqual(run([...lt, { op: "v128.any_true" }], 1, 2), 1);
	assertEqual(run([...lt, { op: "v128.any_true" }], 2, 1), 0);
	assertEqual(run([...lt, { op: "i32x4.all_true" }], 1, 2), 1);
	assertEqual(run([...lt, { op: "i32x4.all_true" }], 2, 1), 0);
	assertEqual(
		run([...lt, { op: "v128.not" }, { op: "i32x4.bitmask" }], 1, 2),
		0,
	);
	assertEqual(
		run([...lt, ...lt, { op: "v128.andnot" }, { op: "v128.any_true" }], 1, 2),
		0,
	);
	// bitselect(a, b, mask) picks a where mask is set: min(a, b) via lt mask.
	const select = [
		getA,
		getB,
		...lt,
		{ op: "v128.bitselect" },
		{ op: "f32x4.extract_lane", lane: 3 },
		{ op: "i32.trunc_f32_s" },
	];
	assertEqual(run(select, 1, 2), 1);
	assertEqual(run(select, 5, 2), 2);
});

test("SIMD ceil, floor, trunc and nearest", () => {
	const ops = ["f32x4.ceil", "f32x4.floor", "f32x4.trunc", "f32x4.nearest"];
	const inputs = [1.5, -1.5, 2.5, 2];
	for (const op of ops) {
		const lanes = [0, 1, 2, 3].map((lane) => {
			const bytes = encodeModule({
				types: [{ form: "func", params: [], results: ["f32"] }],
				funcs: [
					{
						typeIndex: 0,
						locals: [],
						body: [
							{ op: "v128.const", values: inputs },
							{ op },
							{ op: "f32x4.extract_lane", lane },
						],
					},
				],
				exports: [{ name: "f", kind: "func", index: 0 }],
			});
			assert(WebAssembly.validate(bytes), `${op} must validate`);
			return new WebAssembly.Instance(
				new WebAssembly.Module(bytes),
			).exports.f();
		});
		const ref = {
			"f32x4.ceil": inputs.map(Math.ceil),
			"f32x4.floor": inputs.map(Math.floor),
			"f32x4.trunc": inputs.map(Math.trunc),
			"f32x4.nearest": [2, -2, 2, 2],
		}[op];
		assertEqual(JSON.stringify(lanes), JSON.stringify(ref));
	}
});

test("SIMD comparison and rounding opcodes pass Binaryen optimized and unoptimized", async () => {
	const { optimizeWithBinaryen } = await import(
		"../../../src/backend/wasm/optimize.js"
	);
	const bytes = encodeModule(
		simdCompareModule([
			getA,
			getB,
			{ op: "f32x4.lt" },
			{ op: "v128.any_true" },
			getA,
			{ op: "f32x4.floor" },
			getB,
			{ op: "f32x4.nearest" },
			{ op: "f32x4.ceil" },
			{ op: "f32x4.trunc" },
			getA,
			getB,
			{ op: "f32x4.ge" },
			{ op: "v128.bitselect" },
			{ op: "f32x4.extract_lane", lane: 0 },
			{ op: "i32.trunc_f32_s" },
			{ op: "i32.add" },
		]),
	);
	for (const level of [0, 3]) {
		const res = optimizeWithBinaryen(bytes, { level });
		assert(WebAssembly.validate(res.wasm), `Binaryen -O${level} output valid`);
		const f = new WebAssembly.Instance(new WebAssembly.Module(res.wasm)).exports
			.f;
		const ref = new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports
			.f;
		assertEqual(f(1.5, 2.5), ref(1.5, 2.5));
	}
});

section("WASM Backend — module layout");

test("compileWasm is exported from src/compiler.js", () => {
	assertEqual(typeof compileWasm, "function");
	const res = compileWasm("package main\nfunc main() {}\n");
	assertEqual(res.errors.length, 0);
	assert(res.wasm instanceof Uint8Array, "compileWasm returns wasm bytes");
});

test("wasm/index.js export list is unchanged", () => {
	assertArrayEqual(Object.keys(wasmIndex).sort(), [
		"compileWasmModule",
		"hasNativeWasmOpt",
		"isGoFrontWasm",
		"optimizeWasm",
	]);
	assertEqual(wasmIndex.hasNativeWasmOpt, hasNativeWasmOpt);
	assertEqual(wasmIndex.isGoFrontWasm, isGoFrontWasm);
	assertEqual(wasmIndex.optimizeWasm, optimizeWasm);
	assertEqual(typeof wasmIndex.compileWasmModule, "function");
});

// A variadic call plus a generic instantiation: both desugarings the module
// must lower after, and exported so the facade names them.
const LOWER_ONCE_SOURCE = `package main

type Box[T any] struct{ v T }

func Get[T any](b Box[T]) T { return b.v }

func Sum(xs ...int) int {
	total := 0
	for _, x := range xs {
		total += x
	}
	return total
}

func main() {
	b := Box[int]{v: 1}
	_ = Get(b)
	_ = Sum(1, 2, 3)
}
`;

test("compileWasmModule takes (programs, checker, options) and lowers once", () => {
	// `fn.length` ignores defaulted parameters: the signature must be exactly
	// `(programs, checker, options)` with no default on `options`.
	assertEqual(wasmIndex.compileWasmModule.length, 3);
	const ast = new Parser(
		new Lexer(LOWER_ONCE_SOURCE, "main.go").tokenize(),
		"main.go",
		LOWER_ONCE_SOURCE,
	).parse();
	const checker = new TypeChecker();
	checker.target = "wasm";
	checker.pkgName = "main";
	assertEqual(checker.check(ast).length, 0, "the program type-checks");
	const res = wasmIndex.compileWasmModule([ast], checker, {
		boundary: true,
		exportAll: true,
	});
	assert(res.wasm instanceof Uint8Array, "the module compiled");
	assert(WebAssembly.validate(res.wasm), "the module validates");
	assertEqual(typeof res.facade, "string", "the boundary facade is emitted");
	for (const name of ["Get", "Sum"]) {
		assert(
			res.facade.includes(name),
			`the facade exports ${name}: ${res.facade.slice(0, 200)}`,
		);
	}
});

test("neither link/wasm.js nor compiler.js imports lower", () => {
	for (const file of [
		"../../../src/link/wasm.js",
		"../../../src/compiler.js",
	]) {
		const src = readFileSync(new URL(file, import.meta.url), "utf8");
		for (const m of src.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)) {
			const spec = m[1];
			if (!/lower\/index\.js$/.test(spec)) continue;
			// The symbols of the import stay; only `lower` itself must be gone.
			const clause = m[0].slice("import".length, -`from "${spec}";`.length);
			assert(
				!/(^|[,{\s])lower([,\s}]|$)/.test(clause),
				`${file} must not import lower from ${spec}`,
			);
		}
	}
});

test("wasm backend child loops iterate via walk.js, not Object.keys", () => {
	for (const file of [
		"../../../src/backend/wasm/index.js",
		"../../../src/backend/wasm/method-expr.js",
		"../../../src/backend/wasm/variadic.js",
	]) {
		const src = readFileSync(new URL(file, import.meta.url), "utf8");
		assert(
			!/(^|[^.\w])Object\.keys\(\s*node\s*\)/.test(src),
			`${file} must not iterate children with an Object.keys(node) loop`,
		);
		assert(
			/lower\/walk\.js/.test(src),
			`${file} must route child iteration through walk.js`,
		);
	}
});

test("wasm/index.js does not import the lexer, parser or typechecker", () => {
	const src = readFileSync(
		new URL("../../../src/backend/wasm/index.js", import.meta.url),
		"utf8",
	);
	for (const m of src.matchAll(/^import[^;]*?from\s+"([^"]+)";/gms)) {
		const spec = m[1];
		assert(!/lexer/.test(spec), `index.js must not import ${spec}`);
		assert(!/\/parser\//.test(spec), `index.js must not import ${spec}`);
		assert(
			!/typechecker\/index\.js$/.test(spec),
			`index.js must not import ${spec}`,
		);
	}
});

test("_orderConstInits orders dependent constants topologically", () => {
	const ident = (name) => ({ kind: "Ident", name });
	const lit = (value) => ({ kind: "BasicLit", value });
	const entries = [
		{
			name: "A",
			expr: { kind: "BinaryExpr", op: "+", left: ident("B"), right: lit("1") },
		},
		{ name: "B", expr: ident("C") },
		{ name: "C", expr: lit("2") },
		{ name: "D", expr: lit("3") },
	];
	const names = _orderConstInits(entries).map((e) => e.name);
	assertArrayEqual(names, ["C", "B", "A", "D"]);
});

test("wasmTypeKey: primitives, numeric valtypes and identifier safety", () => {
	assertEqual(wasmTypeKey("i32"), "i32");
	assertEqual(wasmTypeKey(0x7f), "n127");
	const keys = [
		"i64",
		0x7f,
		{ kind: "ref", nullable: true, typeIndex: 4 },
		{ kind: "ref", nullable: false, typeIndex: 4 },
		{ kind: "ref", nullable: true, heapType: "any" },
		{ kind: "ref", nullable: false, heapType: "any" },
		{ kind: "ref", nullable: true, heapType: "any", _backRef: 3 },
	].map(wasmTypeKey);
	for (const k of keys) assert(/^[A-Za-z0-9_]+$/.test(k), `unsafe key ${k}`);
	assertEqual(new Set(keys).size, keys.length);
});

test("wasmTypeKey: nullable refs keep r<idx>/h<heap> spelling", () => {
	assertEqual(wasmTypeKey({ kind: "ref", nullable: true, typeIndex: 4 }), "r4");
	assertEqual(
		wasmTypeKey({ kind: "ref", nullable: true, heapType: "eq" }),
		"heq",
	);
});

test("wasmTypeKey: independent of object key order", () => {
	assertEqual(
		wasmTypeKey({ kind: "ref", nullable: true, typeIndex: 4 }),
		wasmTypeKey({ typeIndex: 4, nullable: true, kind: "ref" }),
	);
});

test("wasmSigKey and wasmTypesEqual compare type lists", () => {
	const a = [{ kind: "ref", nullable: true, typeIndex: 2 }, "i32"];
	const b = [{ typeIndex: 2, nullable: true, kind: "ref" }, "i32"];
	assertEqual(wasmSigKey(a), wasmSigKey(b));
	assert(wasmTypesEqual(a, b));
	assert(!wasmTypesEqual(a, [a[0]]));
	assert(
		!wasmTypesEqual(a, [{ kind: "ref", nullable: false, typeIndex: 2 }, "i32"]),
	);
});

section("WASM Encoder — ByteWriter");

function toArr(w) {
	return Array.from(w.toUint8Array());
}

test("ByteWriter primitives match the standalone encoders", () => {
	const w = new ByteWriter();
	w.u8(0xab);
	w.u32leb(624485);
	w.i32leb(-123456);
	w.i64leb(-(2n ** 40n));
	w.f32(1.5);
	w.f64(-0.1);
	const expected = [
		0xab,
		...encodeU32LEB(624485),
		...encodeI32LEB(-123456),
		...encodeI64LEB(-(2n ** 40n)),
		...encodeF32(1.5),
		...encodeF64(-0.1),
	];
	assertArrayEqual(toArr(w), expected);
});

test("ByteWriter bytes accepts arrays and typed arrays; utf8 is length-prefixed", () => {
	const w = new ByteWriter();
	w.bytes([1, 2]);
	w.bytes(new Uint8Array([3, 4]));
	w.utf8("é!");
	assertArrayEqual(toArr(w), [1, 2, 3, 4, 3, 0xc3, 0xa9, 0x21]);
});

test("ByteWriter grows past its initial capacity", () => {
	const w = new ByteWriter();
	for (let i = 0; i < 20000; i++) w.u8(i & 0xff);
	w.bytes(new Uint8Array(100000).fill(7));
	const out = w.toUint8Array();
	assertEqual(out.length, 120000);
	assertEqual(out[19999], 19999 & 0xff);
	assertEqual(out[119999], 7);
});

test("ByteWriter vector and section length-prefix their contents", () => {
	const w = new ByteWriter();
	w.section(5, (s) => s.vector([1, 2, 300], (v, x) => v.u32leb(x)));
	assertArrayEqual(toArr(w), [5, 5, 3, 1, 2, 0xac, 0x02]);
	const empty = new ByteWriter();
	empty.section(9, () => {});
	assertEqual(empty.toUint8Array().length, 0);
});

test("ByteWriter nested sections do not corrupt the parent", () => {
	const w = new ByteWriter();
	w.u8(0xff);
	w.section(1, (s) => {
		s.u8(1);
		s.section(2, (t) => t.u8(9));
		s.u8(3);
	});
	assertArrayEqual(toArr(w), [0xff, 1, 5, 1, 2, 1, 9, 3]);
});

section("WASM Encoder — metadata sections golden");

test("encodeModule golden bytes across every metadata section", () => {
	const mod = {
		types: [
			{
				form: "rec",
				types: [
					{
						form: "struct",
						fields: [
							{ type: "i32", mutable: true },
							{ type: { kind: "ref", nullable: true, typeIndex: 0 } },
						],
						sub: true,
						superTypeIndices: [],
					},
					{ form: "array", elemType: "i8", mutable: true },
				],
			},
			{ form: "func", params: ["i32", "f64"], results: ["i64"] },
			{
				form: "struct",
				fields: [{ type: "f32" }],
				sub: true,
				superTypeIndex: 0,
			},
		],
		imports: [
			{ module: "env", name: "f", kind: "func", typeIndex: 1 },
			{
				module: "env",
				name: "t",
				kind: "table",
				elemType: "funcref",
				min: 1,
				max: 5,
			},
			{ module: "env", name: "m", kind: "memory", min: 1 },
			{ module: "env", name: "g", kind: "global", type: "i32", mutable: true },
			{ module: "env", name: "\u00e9", kind: "tag", typeIndex: 1 },
		],
		funcs: [
			{
				typeIndex: 1,
				locals: ["i32", "i32", "f64"],
				body: [{ op: "i64.const", value: 5n }, { op: "return" }],
			},
			{ typeIndex: 1, body: [{ op: "i64.const", value: 1 }, { op: "end" }] },
		],
		memory: { min: 1, max: 3 },
		tags: [{ typeIndex: 1 }],
		globals: [
			{ type: "i32", mutable: true, init: [{ op: "i32.const", value: -300 }] },
			{ type: "f64", init: [{ op: "f64.const", value: 1.5 }] },
		],
		exports: [
			{ name: "main", kind: "func", index: 1 },
			{ name: "mem", kind: "memory", index: 0 },
			{ name: "g", kind: "global", index: 0 },
			{ name: "t", kind: "tag", index: 0 },
			{ name: "tb", kind: "table", index: 0 },
		],
		start: 1,
		elements: [0, 1],
		data: [{ bytes: new Uint8Array([1, 2, 3]) }, { bytes: [4, 5] }],
		sourceMappingURL: "a.map",
	};
	const bytes = encodeModule(mod);
	assertEqual(
		Buffer.from(bytes).toString("hex"),
		"0061736d01000000000807676f66726f6e74011c034e0250005f027f016300005e780160027f7c017e5001005f017d0002300503656e760166000103656e760174017001010503656e76016d02000103656e760167037f0103656e7602c3a904000103030201010504010101030d030100010613027f0141d47d0b7c0044000000000000f83f0b071b05046d61696e0001036d656d02000167030001740400027462010008010109060103000200010c01020a10020902027f017c42050f0b040042010b0b0a02010301020301020405001710736f757263654d617070696e6755524c05612e6d6170",
	);
	assertArrayEqual(mod.codeOffsets, [187, 193]);
});

test("compiled module with every metadata section validates", () => {
	const res = compileWasm(
		'package main\ntype S struct{ a int }\nfunc (s *S) M() int { return s.a }\nvar tbl = map[string]int{"a": 1}\nfunc main() { s := &S{1}; println(s.M(), len(tbl), 1.5) }\n',
	);
	assertEqual(res.errors.length, 0);
	assert(WebAssembly.validate(res.wasm), "module validates");
});

section("WASM Encoder — code and data sections");

test("encodeModule handles a 2 MB passive data segment quickly", () => {
	const big = new Uint8Array(2 * 1024 * 1024);
	for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
	const mod = {
		types: [{ form: "func", params: [], results: [] }],
		funcs: [{ typeIndex: 0, body: [] }],
		data: [{ bytes: big }, { bytes: [9, 8, 7] }],
	};
	const start = performance.now();
	const bytes = encodeModule(mod);
	const ms = performance.now() - start;
	assert(WebAssembly.validate(bytes), "module validates");
	assert(bytes.length > 2_000_000, `length ${bytes.length}`);
	assert(ms < 500, `encode took ${ms.toFixed(1)}ms`);
	// Segment bytes are copied verbatim; the last segment ends the module.
	assertArrayEqual(
		Array.from(bytes.subarray(bytes.length - 5)),
		[1, 3, 9, 8, 7],
	);
	assertEqual(bytes[bytes.length - 5 - 1], big[big.length - 1]);
});

test("codeOffsets point at each body's first instruction", () => {
	const mod = {
		types: [{ form: "func", params: [], results: [] }],
		funcs: [
			{ typeIndex: 0, locals: ["i32", "i32", "f64"], body: [{ op: "nop" }] },
			{ typeIndex: 0, body: [{ op: "i32.const", value: 1 }, { op: "drop" }] },
			{ typeIndex: 0, locals: ["i64"], body: [{ op: "unreachable" }] },
		],
		sourceMappingURL: "m.map",
	};
	const bytes = encodeModule(mod);
	assert(WebAssembly.validate(bytes), "module validates");
	assertEqual(mod.codeOffsets.length, 3);
	assertEqual(bytes[mod.codeOffsets[0]], 0x01);
	assertEqual(bytes[mod.codeOffsets[1]], 0x41);
	assertEqual(bytes[mod.codeOffsets[2]], 0x00);
	const tail = new TextDecoder().decode(bytes.subarray(bytes.length - 5));
	assertEqual(tail, "m.map");
});

test("encodeModule rejects unknown export kinds, including Object.prototype keys", () => {
	for (const kind of [
		"constructor",
		"toString",
		"__proto__",
		"hasOwnProperty",
		"bogus",
		undefined,
	]) {
		let message = "";
		try {
			encodeModule({ exports: [{ name: "x", kind, index: 0 }] });
		} catch (e) {
			message = e.message;
		}
		assertEqual(message, `Unknown export kind: ${kind}`);
	}
	for (const [kind, byte] of [
		["func", 0],
		["table", 1],
		["memory", 2],
		["global", 3],
		["tag", 4],
	]) {
		const bytes = encodeModule({ exports: [{ name: "x", kind, index: 0 }] });
		// Export section last: id, size, count, name ("x"), kind byte, index.
		assertArrayEqual(Array.from(bytes.subarray(bytes.length - 7)), [
			7,
			5,
			1,
			1,
			0x78,
			byte,
			0,
		]);
	}
});

section("WASM Encoder — canonical array.copy operands");

function collectArrayCopies(source) {
	const res = compileWasm(source);
	assert(res.moduleIR, `compile failed: ${JSON.stringify(res.errors)}`);
	const copies = [];
	for (const fn of res.moduleIR.funcs) {
		for (const inst of fn.body ?? []) {
			if (inst && typeof inst === "object" && inst.op === "array.copy") {
				copies.push(inst);
			}
		}
	}
	return copies;
}

for (const [name, source] of [
	[
		"copy() on slices",
		`package main
func main() {
	a := []int{1, 2, 3}
	b := make([]int, 3)
	copy(b, a)
	println(b[0])
}
`,
	],
	[
		"array assignment copies",
		`package main
type P struct{ x, y int }
func main() {
	a := [3]int{1, 2, 3}
	var b [3]int
	b = a
	var c [2]P
	var d [2]P
	d = c
	var e [2][2]int
	var f [2][2]int
	f = e
	println(b[0], d[0].x, f[0][0])
}
`,
	],
	[
		"append growth",
		`package main
func main() {
	var s []int
	for i := 0; i < 20; i++ {
		s = append(s, i)
	}
	t := append(s, s...)
	println(len(t))
}
`,
	],
]) {
	test(`array.copy emitters use typeIndexDst/typeIndexSrc: ${name}`, () => {
		const copies = collectArrayCopies(source);
		assert(copies.length > 0, "expected at least one array.copy");
		for (const inst of copies) {
			assert(
				inst.typeIndexDst !== undefined && inst.typeIndexSrc !== undefined,
				`array.copy missing typeIndexDst/typeIndexSrc: ${JSON.stringify(inst)}`,
			);
			assert(
				!("typeIndex" in inst),
				`array.copy has bare typeIndex: ${JSON.stringify(inst)}`,
			);
		}
	});
}

section("WASM Encoder — required operands fail fast");

function encodeBody(body) {
	return encodeModule({
		types: [{ kind: "func", params: [], results: [] }],
		funcs: [{ typeIndex: 0, locals: [], body }],
	});
}

for (const [label, inst, expected] of [
	["local.get", { op: "local.get" }, "missing required operand 'index'"],
	["call", { op: "call" }, "missing required operand 'funcIndex'"],
	["br", { op: "br" }, "missing required operand 'depth'"],
	[
		"array.new_fixed",
		{ op: "array.new_fixed", typeIndex: 0 },
		"missing required operand 'size'",
	],
	[
		"array.copy",
		{ op: "array.copy", typeIndex: 0 },
		"missing required operand 'typeIndexDst'",
	],
	[
		"try_table catch without tagIndex",
		{ op: "try_table", catches: [{ kind: "catch", label: 0 }] },
		"missing required operand 'tagIndex'",
	],
	[
		"try_table catch without kind",
		{ op: "try_table", catches: [{ op: "catch_all", label: 0 }] },
		"missing required operand 'kind'",
	],
	[
		"try_table catch_all without label",
		{ op: "try_table", catches: [{ kind: "catch_all" }] },
		"missing required operand 'label'",
	],
	[
		"i8x16.shuffle wrong length",
		{ op: "i8x16.shuffle", lanes: [0] },
		"16 lane",
	],
	[
		"i8x16.shuffle without lanes",
		{ op: "i8x16.shuffle" },
		"missing required operand 'lanes'",
	],
	[
		"extract_lane",
		{ op: "i32x4.extract_lane" },
		"missing required operand 'lane'",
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
		"old alias: br index",
		{ op: "br", index: 1 },
		"missing required operand 'depth'",
	],
	[
		"old alias: local.get localIndex",
		{ op: "local.get", localIndex: 1 },
		"missing required operand 'index'",
	],
	...MALFORMED_OPERANDS,
]) {
	test(`encoding rejects ${label}`, () => {
		let msg = null;
		try {
			encodeBody([inst, "end"]);
		} catch (e) {
			msg = e.message;
		}
		assert(msg !== null, `expected throw for ${label}`);
		assert(msg.includes(expected), `got: ${msg}`);
	});
}

test("operand forms every emitter uses still encode", () => {
	const bytes = encodeBody([
		{ op: "i64.const", value: -4n },
		"drop",
		{ op: "i64.const", value: 5 },
		"drop",
		{ op: "i32.const", value: 4294967299 },
		"drop",
		{ op: "f64.const", value: Number.NaN },
		"drop",
		{ op: "f32.const", value: 1.5 },
		"drop",
		{ op: "ref.null", heapType: "any" },
		"drop",
		{ op: "ref.null", heapType: "externref" },
		"drop",
		{ op: "v128.const", values: [1, 2.5, Number.NaN, -1] },
		"drop",
	]);
	assert(WebAssembly.validate(bytes), "module validates");
});

test("v128.load and v128.store default to a 4-byte alignment", () => {
	const bytes = encodeModule({
		memory: { min: 1 },
		types: [{ form: "func", params: [], results: [] }],
		funcs: [
			{
				typeIndex: 0,
				locals: [],
				body: [
					{ op: "i32.const", value: 0 },
					{ op: "i32.const", value: 0 },
					{ op: "v128.load" },
					{ op: "v128.store" },
				],
			},
		],
	});
	assert(WebAssembly.validate(bytes), "module validates");
	const hex = Buffer.from(bytes).toString("hex");
	// 0xFD 0x00 (v128.load) and 0xFD 0x0B (v128.store), each with align=2, offset=0.
	assert(hex.includes("fd000200fd0b0200"), `memargs: ${hex}`);
});

test("v128.const encodes its 16 bytes as given", () => {
	const bytes = encodeBody([
		{ op: "v128.const", bytes: Array.from({ length: 16 }, (_, i) => i + 1) },
		"drop",
	]);
	assert(WebAssembly.validate(bytes), "module validates");
	assert(
		Buffer.from(bytes)
			.toString("hex")
			.includes("fd0c0102030405060708090a0b0c0d0e0f10"),
		"v128.const immediate",
	);
});

test("block/loop/if/try_table default blockType to void", () => {
	const bytes = encodeBody([
		{ op: "block" },
		"end",
		{ op: "try_table", catches: [{ kind: "catch_all", label: 0 }] },
		"end",
	]);
	assert(WebAssembly.validate(bytes), "module validates");
});

test("call_indirect, ref.null and struct.new_default encode the given operands", () => {
	const enc = (inst) => Array.from(encodeBody([inst]));
	const tail = (bytes, n) =>
		bytes.slice(bytes.length - n - 1, bytes.length - 1);
	// The encoder closes the body with a single 0x0b (end) after the instruction.
	const cut = (inst, n) => tail(enc(inst), n);
	assertArrayEqual(
		cut({ op: "call_indirect", typeIndex: 3, tableIndex: 1 }, 3),
		[0x11, 3, 1],
	);
	assertArrayEqual(
		cut({ op: "ref.null", heapType: "extern" }, 2),
		[0xd0, 0x6f],
	);
	assertArrayEqual(cut({ op: "ref.null", typeIndex: 2 }, 2), [0xd0, 2]);
	assertArrayEqual(
		cut({ op: "struct.new_default", typeIndex: 5 }, 3),
		[0xfb, 0x01, 5],
	);
	assertArrayEqual(
		cut({ op: "br_table", targets: [], defaultTarget: 0 }, 3),
		[0x0e, 0, 0],
	);
});
