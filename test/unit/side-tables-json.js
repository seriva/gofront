// test/unit/side-tables-json.js
// Deterministic parity serializer for compiler side tables (v3.0.0 scaffolding).
//
// Walks each package's parsed and lowered ASTs in deterministic pre-order and
// emits one JSON document with every object key sorted lexicographically, so
// the Go checker and lowering parity stages (03-checker/02, 04-lowering/02)
// can diff the same format byte-for-byte.  Entries are keyed
// `<file>#<preorder ordinal>:<node kind>` where `<file>` is the program's
// basename, so lowering-rewritten nodes get unique stable keys and temp-dir
// paths never leak into the document.

import { basename } from "node:path";
import { constValueText } from "../../src/typechecker/operand-text.js";
import { typeStr } from "../../src/typechecker/types.js";

// Templ nodes keep their parsed Go on non-enumerable keys; the walk visits
// them in this fixed order.  An `expr` already listed in `exprs` is skipped
// (the same subtree would be walked twice).
const TEMPL_HIDDEN_KEYS = ["expr", "exprs", "forStmt"];

// Built-ins the walk must not enter: their internals are not AST structure
// (and freezing or walking them crashes, see src/compiler.js `freezeAst`).
const OPAQUE_TYPES = [
	ArrayBuffer,
	Map,
	Set,
	WeakMap,
	WeakSet,
	RegExp,
	Date,
	Error,
];

function isAstNode(value) {
	return typeof value.kind === "string";
}

// Built-ins the walk must not enter: their internals are not AST structure
// (and freezing or walking them crashes, see src/compiler.js `freezeAst`).
function isOpaque(value) {
	return (
		ArrayBuffer.isView(value) || OPAQUE_TYPES.some((t) => value instanceof t)
	);
}

// The file a program's entries are keyed by: its basename, never its path.
function programFile(program) {
	return basename(program?._filename ?? program?._path ?? "main.go");
}

// One node's parity payload: its kind, its type printed the way Go prints it,
// and its constant value, when it has them.  The type comes from the
// package's `Info` side table when one is given, falling back to the node's
// own `_type` annotation (the fallback drops in 01-prep/03 Task 9).
function nodePayload(node, info) {
	const payload = { kind: node.kind };
	const type = info?.typeOf(node) ?? node._type;
	if (type !== undefined && type !== null) {
		payload.type = typeStr(type);
	}
	const value = node._const ?? node._cconst ?? node._typedComplexConst;
	if (value !== undefined && value !== null) {
		const text = constValueText(value);
		if (text !== null && text !== undefined) {
			payload.value = typeof text === "bigint" ? String(text) : text;
		}
	}
	return payload;
}

// Walks one program's AST into `out`: own enumerable non-`_` keys in sorted
// key order, arrays in index order, hidden templ keys in fixed order.  Only
// AST nodes (`typeof node.kind === "string"`) increment the per-file ordinal
// and emit an entry; shared nodes are walked once (a `seen` set guards
// cycles and aliases).
function walkProgram(program, out, info) {
	const ctx = {
		file: programFile(program),
		ordinal: 0,
		out,
		seen: new WeakSet(),
		info,
	};
	walkValue(program, ctx);
}

function walkValue(value, ctx) {
	if (!value || typeof value !== "object") return;
	if (ctx.seen.has(value)) return;
	ctx.seen.add(value);
	if (Array.isArray(value)) {
		for (const item of value) walkValue(item, ctx);
		return;
	}
	if (isOpaque(value)) return;
	if (isAstNode(value)) {
		ctx.ordinal++;
		ctx.out[`${ctx.file}#${ctx.ordinal}:${value.kind}`] = nodePayload(
			value,
			ctx.info,
		);
	}
	for (const key of Object.keys(value).sort()) {
		if (!key.startsWith("_")) walkValue(value[key], ctx);
	}
	walkHiddenTemplKeys(value, ctx);
}

// The non-enumerable templ keys, in fixed order; an `expr` already listed in
// `exprs` is skipped (the same subtree would be walked twice).  Enumerable
// keys were already walked through `Object.keys`.
function walkHiddenTemplKeys(value, ctx) {
	const names = new Set(Object.getOwnPropertyNames(value));
	for (const key of TEMPL_HIDDEN_KEYS) {
		if (!names.has(key)) continue;
		if (key === "expr" && names.has("exprs")) continue;
		if (Object.prototype.propertyIsEnumerable.call(value, key)) continue;
		walkValue(value[key], ctx);
	}
}

// Rebuilds `value` with every object's keys in sorted lexicographical order.
function sortDeep(value) {
	if (Array.isArray(value)) return value.map(sortDeep);
	if (!value || typeof value !== "object") return value;
	const out = {};
	for (const key of Object.keys(value).sort()) out[key] = sortDeep(value[key]);
	return out;
}

// The parity document of a `keepSideTables` compile result's `sideTables`:
// one section per package with its parsed and lowered node maps.  Byte-identical
// across runs for the same side tables.
export function serializeSideTables(sideTables) {
	const packages = (sideTables ?? []).map((entry) => {
		// `parsedPrograms` are the checked originals: their types come from
		// `parsedInfo` (falling back to `info` for entries without one).
		// `loweredPrograms` are the structural clones: their types come from
		// the remapped `info`.
		const parsed = {};
		for (const program of entry?.parsedPrograms ?? [])
			walkProgram(program, parsed, entry?.parsedInfo ?? entry?.info);
		const lowered = {};
		for (const program of entry?.loweredPrograms ?? [])
			walkProgram(program, lowered, entry?.info);
		return { pkgName: entry?.pkgName ?? null, parsed, lowered };
	});
	return JSON.stringify(sortDeep({ packages }), null, 2);
}
