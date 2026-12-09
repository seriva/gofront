// test/unit/wasm/operand-cases.js
// Instruction operand cases shared by the encoder and WAT printer tests.

// Present but malformed operands: each must throw rather than encode a 0, a
// padded vector, or a truncated one. Shared with the WAT printer's tests.
export const MALFORMED_OPERANDS = [
	[
		"v128.const with 1 byte",
		{ op: "v128.const", bytes: [1] },
		"operand 'bytes' must be an array of 16 bytes (integers 0-255), got an array of length 1",
	],
	[
		"v128.const with 2 values",
		{ op: "v128.const", values: [1, 2] },
		"operand 'values' must be an array of 4 numbers, got an array of length 2",
	],
	[
		"v128.const with 5 values",
		{ op: "v128.const", values: [1, 2, 3, 4, 5] },
		"got an array of length 5",
	],
	[
		"v128.const with both bytes and values",
		{ op: "v128.const", bytes: new Array(16).fill(0), values: [1, 2, 3, 4] },
		"takes operand 'bytes' or 'values', not both",
	],
	[
		"v128.const with an out-of-range byte",
		{ op: "v128.const", bytes: [...new Array(15).fill(0), 256] },
		"got element 15 = 256",
	],
	[
		"call with null funcIndex",
		{ op: "call", funcIndex: null },
		"operand 'funcIndex' must be a non-negative integer, got null",
	],
	[
		"local.get with a negative index",
		{ op: "local.get", index: -1 },
		"operand 'index' must be a non-negative integer, got -1",
	],
	[
		"struct.get with a fractional fieldIndex",
		{ op: "struct.get", typeIndex: 0, fieldIndex: 1.5 },
		"operand 'fieldIndex' must be a non-negative integer, got 1.5",
	],
	[
		"br_table with an undefined target",
		{ op: "br_table", targets: [undefined], defaultTarget: 0 },
		"operand 'targets' must be an array of label depths (non-negative integers), got element 0 = undefined",
	],
	[
		"i8x16.shuffle with empty lanes",
		{ op: "i8x16.shuffle", lanes: new Array(16) },
		"got element 0 = undefined",
	],
	[
		"i8x16.shuffle with lane 32",
		{ op: "i8x16.shuffle", lanes: new Array(16).fill(32) },
		"16 lane indices (integers 0-31), got element 0 = 32",
	],
	[
		"i32.const with a string value",
		{ op: "i32.const", value: "abc" },
		`operand 'value' must be an integer, got "abc"`,
	],
	[
		"i32.const with an object value",
		{ op: "i32.const", value: { kind: "BasicLit", value: "2" } },
		"operand 'value' must be an integer, got an object",
	],
	[
		"i64.const with a string value",
		{ op: "i64.const", value: "1" },
		`operand 'value' must be an integer or BigInt, got "1"`,
	],
	[
		"f64.const with a string value",
		{ op: "f64.const", value: "1.5" },
		`operand 'value' must be a number, got "1.5"`,
	],
	[
		"f32.const with a BigInt value",
		{ op: "f32.const", value: 1n },
		"operand 'value' must be a number, got 1n",
	],
	[
		"i32x4.extract_lane past the last lane",
		{ op: "i32x4.extract_lane", lane: 4 },
		"operand 'lane' must be a lane index (integer 0-3), got 4",
	],
	[
		"ref.null with an unknown heap type name",
		{ op: "ref.null", heapType: "bogus" },
		`operand 'heapType' must be a type index or an abstract heap type name, got "bogus"`,
	],
	[
		"ref.cast with a null typeIndex",
		{ op: "ref.cast", typeIndex: null },
		"operand 'typeIndex' must be a non-negative integer, got null",
	],
	[
		"try_table catch with a string tagIndex",
		{ op: "try_table", catches: [{ kind: "catch", tagIndex: "x", label: 0 }] },
		`operand 'tagIndex' must be a non-negative integer, got "x"`,
	],
	[
		"i32.load with a null offset",
		{ op: "i32.load", offset: null },
		"operand 'offset' must be a non-negative integer, got null",
	],
	[
		"v128.load with a negative align",
		{ op: "v128.load", align: -1 },
		"operand 'align' must be a non-negative integer, got -1",
	],
];
