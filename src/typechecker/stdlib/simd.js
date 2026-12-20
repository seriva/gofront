// src/typechecker/stdlib/simd.js
// `gofront/simd` — WebAssembly SIMD types and vector operations.
//
// F32x4 is a 128-bit 4-wide float32 vector with Go value semantics:
// - Lowered to WASM v128 in wasm packages.
// - Lowered to a frozen 4-number array with Math.fround in js packages.

import { BOOL, FLOAT32, INT } from "../types.js";

// Builds the `gofront/simd` namespace object; the universe keeps no `simd`
// name — an import binds it in the importing file (see `_noteBuiltinImport`).
// `sharedNs` is the `gofront/shared` namespace, wired by setupGlobals: the
// load/store signatures name `shared.Float32`. The vector types are members
// of the namespace only: their type names resolve through the import binding,
// so a user package named simd declares its own F32x4 freely.
export function setupSimdGlobals(sharedNs) {
	const f32x4Type = {
		kind: "named",
		name: "simd.F32x4",
		underlying: {
			kind: "simd",
			simd: "F32x4",
			elem: FLOAT32,
			lanes: 4,
		},
	};

	const mask32x4Type = {
		kind: "named",
		name: "simd.Mask32x4",
		underlying: {
			kind: "simd",
			simd: "Mask32x4",
			elem: BOOL,
			lanes: 4,
		},
	};

	const fn = (params, returns) => ({ kind: "func", params, returns });
	const unary = fn([], [f32x4Type]);
	const binary = fn([f32x4Type], [f32x4Type]);
	const compare = fn([f32x4Type], [mask32x4Type]);

	f32x4Type.underlying.methods = new Map([
		["Add", binary],
		["Sub", binary],
		["Mul", binary],
		["Div", binary],
		["Min", binary],
		["Max", binary],
		["MulAdd", fn([f32x4Type, f32x4Type], [f32x4Type])],
		["Neg", unary],
		["Abs", unary],
		["Sqrt", unary],
		["Floor", unary],
		["Ceil", unary],
		["Trunc", unary],
		["RoundToEven", unary],
		["Dot3", fn([f32x4Type], [FLOAT32])],
		["Dot4", fn([f32x4Type], [FLOAT32])],
		["Sum", fn([], [FLOAT32])],
		["Lane", fn([INT], [FLOAT32])],
		["WithLane", fn([INT, FLOAT32], [f32x4Type])],
		["Splat", fn([FLOAT32], [f32x4Type])],
		["Swizzle", fn([INT, INT, INT, INT], [f32x4Type])],
		["Equal", compare],
		["NotEqual", compare],
		["Less", compare],
		["LessEqual", compare],
		["Greater", compare],
		["GreaterEqual", compare],
	]);

	const maskBinary = fn([mask32x4Type], [mask32x4Type]);
	mask32x4Type.underlying.methods = new Map([
		["And", maskBinary],
		["Or", maskBinary],
		["Xor", maskBinary],
		["AndNot", maskBinary],
		["Not", fn([], [mask32x4Type])],
		["Any", fn([], [BOOL])],
		["All", fn([], [BOOL])],
		["Bits", fn([], [INT])],
		["Lane", fn([INT], [BOOL])],
	]);

	const sharedFloat32 = sharedNs.members.Float32;

	const members = {
		F32x4: f32x4Type,
		Mask32x4: mask32x4Type,
		Select: fn([mask32x4Type, f32x4Type, f32x4Type], [f32x4Type]),
		Shuffle: fn([f32x4Type, f32x4Type, INT, INT, INT, INT], [f32x4Type]),
		NewF32x4: {
			kind: "func",
			params: [FLOAT32, FLOAT32, FLOAT32, FLOAT32],
			returns: [f32x4Type],
		},
		Splat: {
			kind: "func",
			params: [FLOAT32],
			returns: [f32x4Type],
		},
		LoadF32x4: {
			kind: "func",
			params: [sharedFloat32, INT],
			returns: [f32x4Type],
		},
		LoadF32x4Slice: fn([{ kind: "slice", elem: FLOAT32 }, INT], [f32x4Type]),
		StoreF32x4Slice: fn([{ kind: "slice", elem: FLOAT32 }, INT, f32x4Type], []),
		Pad4: fn([INT], [INT]),
		StoreF32x4: {
			kind: "func",
			params: [sharedFloat32, INT, f32x4Type],
			returns: [],
		},
	};

	// The two vector types; every other member is a function.
	const kinds = new Map(
		Object.keys(members).map((name) => [
			name,
			name === "F32x4" || name === "Mask32x4" ? "type" : "func",
		]),
	);
	return {
		kind: "namespace",
		name: "simd",
		members,
		_kinds: kinds,
		// Marks the `gofront/simd` namespace itself, however it is imported:
		// a user package may export members of the same names.
		_simd: true,
		// A built-in namespace: its members have code only at call sites.
		// Call dispatch and checker special cases key on this path, never on
		// the namespace's name or the identifier's spelling.
		_builtinPath: "gofront/simd",
	};
}
