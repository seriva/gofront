// src/backend/wasm/wat.js
// Emits WebAssembly Text (WAT) format from Module IR.

import { requireOperand } from "./encode.js";

function formatValType(t) {
	if (typeof t === "string") return t;
	if (typeof t === "number") return `(type ${t})`;
	if (typeof t === "object" && t !== null) {
		if (t.kind === "ref") {
			const nullStr = t.nullable ? "null " : "";
			const target =
				t.typeName !== undefined
					? t.typeName.startsWith("$")
						? t.typeName
						: `$${t.typeName}`
					: t.typeIndex !== undefined
						? `$t${t.typeIndex}`
						: (t.heapType ?? "any");
			return `(ref ${nullStr}${target})`;
		}
	}
	return String(t);
}

function formatTypeEntry(t, id) {
	const typeId = t.name
		? ` ${t.name.startsWith("$") ? t.name : `$${t.name}`}`
		: id !== undefined
			? ` $t${id}`
			: "";
	if (t.form === "rec") {
		const inners = t.types
			.map(
				(sub, i) =>
					`    ${formatTypeEntry(sub, typeof id === "number" ? id + i : `${id}_${i}`)}`,
			)
			.join("\n");
		return `(rec\n${inners}\n  )`;
	}
	let body;
	if (t.form === "struct") {
		const fields = (t.fields ?? [])
			.map((f) => {
				const inner = formatValType(f.type);
				return f.mutable ? `(field (mut ${inner}))` : `(field ${inner})`;
			})
			.join(" ");
		body = fields ? `(struct ${fields})` : `(struct)`;
	} else if (t.form === "array") {
		const inner = formatValType(t.elemType ?? t.type);
		const field = t.mutable ? `(mut ${inner})` : inner;
		body = `(array ${field})`;
	} else {
		// func
		const params = (t.params ?? []).map(formatValType).join(" ");
		const results = (t.results ?? []).map(formatValType).join(" ");
		const paramStr = params ? ` (param ${params})` : "";
		const resultStr = results ? ` (result ${results})` : "";
		body = `(func${paramStr}${resultStr})`;
	}

	if (t.sub) {
		const superStr = t.superType
			? ` ${t.superType.startsWith("$") ? t.superType : `$${t.superType}`}`
			: t.superTypeIndex !== undefined
				? ` $t${t.superTypeIndex}`
				: "";
		return `(type${typeId} (sub${superStr} ${body}))`;
	}
	return `(type${typeId} ${body})`;
}

function formatInstruction(inst) {
	if (typeof inst === "string") return inst;
	const { op } = inst;
	switch (op) {
		case "block":
		case "loop":
		case "if": {
			const bt = inst.blockType;
			if (typeof bt === "number") return `${op} (type $t${bt})`;
			const res = bt && bt !== "void" ? ` (result ${formatValType(bt)})` : "";
			return `${op}${res}`;
		}
		case "br":
		case "br_if":
		case "br_on_null":
			return `${op} ${requireOperand(inst, "depth")}`;
		case "br_table": {
			const targets = (inst.targets ?? []).join(" ");
			return `${op} ${targets} ${inst.defaultTarget ?? 0}`;
		}
		case "call":
		case "return_call":
			return `${op} ${requireOperand(inst, "funcIndex")}`;
		case "call_indirect":
			return `${op} (type $t${inst.typeIndex ?? 0})`;
		case "call_ref":
		case "return_call_ref":
			return `${op} ${inst.typeName ? (inst.typeName.startsWith("$") ? inst.typeName : `$${inst.typeName}`) : `$t${inst.typeIndex ?? 0}`}`;
		case "ref.func":
			return `ref.func ${requireOperand(inst, "funcIndex")}`;
		case "local.get":
		case "local.set":
		case "local.tee":
			return `${op} ${requireOperand(inst, "index")}`;
		case "global.get":
		case "global.set":
			return `${op} ${requireOperand(inst, "index")}`;
		case "i32.load":
		case "i64.load":
		case "f32.load":
		case "f64.load":
		case "i32.load8_s":
		case "i32.load8_u":
		case "i32.load16_s":
		case "i32.load16_u":
		case "i32.store":
		case "i64.store":
		case "f32.store":
		case "f64.store":
		case "i32.store8":
		case "i32.store16":
			return inst.offset ? `${op} offset=${inst.offset}` : op;
		case "v128.load":
		case "v128.store": {
			const parts = [op];
			if (inst.offset) parts.push(`offset=${inst.offset}`);
			if (inst.align !== undefined) parts.push(`align=${1 << inst.align}`);
			return parts.join(" ");
		}
		case "v128.const": {
			if (inst.values && inst.values.length === 4) {
				return `${op} f32x4 ${inst.values.join(" ")}`;
			}
			if (inst.bytes) {
				const b = new Uint8Array(16);
				b.set(inst.bytes.slice(0, 16));
				const dv = new DataView(b.buffer);
				return `${op} i32x4 ${dv.getInt32(0, true)} ${dv.getInt32(4, true)} ${dv.getInt32(8, true)} ${dv.getInt32(12, true)}`;
			}
			return `${op} i32x4 0 0 0 0`;
		}
		case "i8x16.shuffle": {
			const lanes = requireOperand(inst, "lanes");
			if (!Array.isArray(lanes) || lanes.length !== 16) {
				throw new Error(
					"WASM instruction 'i8x16.shuffle' operand 'lanes' must be an array of 16 lane indices",
				);
			}
			return `${op} ${lanes.join(" ")}`;
		}
		case "i8x16.extract_lane_s":
		case "i8x16.extract_lane_u":
		case "i8x16.replace_lane":
		case "i16x8.extract_lane_s":
		case "i16x8.extract_lane_u":
		case "i16x8.replace_lane":
		case "i32x4.extract_lane":
		case "i32x4.replace_lane":
		case "i64x2.extract_lane":
		case "i64x2.replace_lane":
		case "f32x4.extract_lane":
		case "f32x4.replace_lane":
			return `${op} ${requireOperand(inst, "lane")}`;
		case "i32.const":
		case "i64.const":
			return `${op} ${inst.value ?? 0}`;
		case "f32.const":
		case "f64.const": {
			const v = inst.value ?? 0;
			if (Number.isNaN(v)) return `${op} nan`;
			if (v === Infinity) return `${op} inf`;
			if (v === -Infinity) return `${op} -inf`;
			return `${op} ${v}`;
		}
		case "throw":
			return `${op} ${requireOperand(inst, "index")}`;
		case "throw_ref":
			return "throw_ref";
		case "try_table": {
			const bt = inst.blockType;
			const res = bt && bt !== "void" ? ` (result ${formatValType(bt)})` : "";
			const catches = (inst.catches ?? [])
				.map((c) => {
					const k = requireOperand(c, "kind", "try_table catch");
					const what = `try_table ${k}`;
					const label = requireOperand(c, "label", what);
					if (k === "catch" || k === "catch_ref")
						return `(${k} ${requireOperand(c, "tagIndex", what)} ${label})`;
					if (k === "catch_all" || k === "catch_all_ref")
						return `(${k} ${label})`;
					throw new Error(`Unknown catch kind: ${k}`);
				})
				.join(" ");
			return `${op}${res}${catches ? ` ${catches}` : ""}`;
		}
		case "struct.new":
			return `struct.new ${inst.typeName ? (inst.typeName.startsWith("$") ? inst.typeName : `$${inst.typeName}`) : inst.typeIndex !== undefined ? `$t${inst.typeIndex}` : 0}`;
		case "struct.get":
		case "struct.get_s":
		case "struct.get_u":
		case "struct.set":
			return `${op} ${inst.typeName ? (inst.typeName.startsWith("$") ? inst.typeName : `$${inst.typeName}`) : inst.typeIndex !== undefined ? `$t${inst.typeIndex}` : 0} ${inst.fieldIndex ?? 0}`;
		case "array.new":
		case "array.new_default":
		case "array.get":
		case "array.get_s":
		case "array.get_u":
		case "array.set":
			return `${op} ${inst.typeIndex !== undefined ? `$t${inst.typeIndex}` : 0}`;
		case "array.new_data":
			return `${op} $t${requireOperand(inst, "typeIndex")} $d${requireOperand(inst, "dataIndex")}`;
		case "array.new_fixed":
			return `${op} $t${requireOperand(inst, "typeIndex")} ${requireOperand(inst, "size")}`;
		case "array.copy":
			return `${op} $t${requireOperand(inst, "typeIndexDst")} $t${requireOperand(inst, "typeIndexSrc")}`;
		case "array.len":
			return "array.len";
		case "ref.test":
		case "ref.test_null":
		case "ref.cast":
		case "ref.cast_null": {
			const ht =
				inst.typeName !== undefined
					? inst.typeName.startsWith("$")
						? inst.typeName
						: `$${inst.typeName}`
					: inst.typeIndex !== undefined
						? `$t${inst.typeIndex}`
						: inst.heapType !== undefined
							? String(inst.heapType)
							: 0;
			return `${op} ${ht}`;
		}
		case "any.convert_extern":
		case "extern.convert_any":
			return op;
		default:
			return op;
	}
}

// A data segment's bytes as a WAT string body: printable ASCII as written, every
// other byte (and `"` and `\`) as a two-digit hex escape.
function formatDataBytes(bytes) {
	let out = "";
	for (const b of bytes) {
		out +=
			b >= 0x20 && b < 0x7f && b !== 0x22 && b !== 0x5c
				? String.fromCharCode(b)
				: `\\${b.toString(16).padStart(2, "0")}`;
	}
	return out;
}

export function emitWat(mod) {
	const lines = ["(module"];

	// 1. Types
	if (mod.types && mod.types.length > 0) {
		let typeIdx = 0;
		for (let i = 0; i < mod.types.length; i++) {
			const entry = mod.types[i];
			lines.push(`  ${formatTypeEntry(entry, typeIdx)}`);
			if (entry.form === "rec") {
				typeIdx += entry.types.length;
			} else {
				typeIdx += 1;
			}
		}
	}

	// 2. Imports
	if (mod.imports && mod.imports.length > 0) {
		for (const imp of mod.imports) {
			const desc =
				imp.kind === "func"
					? `(func (type $t${imp.typeIndex ?? 0}))`
					: imp.kind === "tag"
						? `(tag (type $t${imp.typeIndex ?? 0}))`
						: `(${imp.kind})`;
			lines.push(`  (import "${imp.module}" "${imp.name}" ${desc})`);
		}
	}

	// 3. Tags
	if (mod.tags && mod.tags.length > 0) {
		for (let i = 0; i < mod.tags.length; i++) {
			lines.push(`  (tag $tag${i} (type $t${mod.tags[i].typeIndex ?? 0}))`);
		}
	}

	if (mod.memory) {
		const max = mod.memory.max != null ? ` ${mod.memory.max}` : "";
		lines.push(`  (memory $mem ${mod.memory.min}${max})`);
	}

	// 4. Globals
	if (mod.globals && mod.globals.length > 0) {
		for (let i = 0; i < mod.globals.length; i++) {
			const g = mod.globals[i];
			const t = formatValType(g.type);
			const typeStr = g.mutable ? `(mut ${t})` : t;
			const initStr = (g.init ?? [{ op: "i32.const", value: 0 }])
				.map(formatInstruction)
				.join(" ");
			lines.push(`  (global $g${i} ${typeStr} ${initStr})`);
		}
	}

	// 5. Elements (declarative for ref.func)
	if (mod.elements && mod.elements.length > 0) {
		lines.push(
			`  (elem declare func ${mod.elements.map((idx) => `$f${idx}`).join(" ")})`,
		);
	}

	// 5b. Passive data segments
	for (let i = 0; i < (mod.data ?? []).length; i++) {
		lines.push(`  (data $d${i} "${formatDataBytes(mod.data[i].bytes)}")`);
	}

	// Map exports by kind & index
	const exportsByFunc = new Map();
	for (const exp of mod.exports ?? []) {
		if (exp.kind === "func") {
			if (!exportsByFunc.has(exp.index)) exportsByFunc.set(exp.index, []);
			exportsByFunc.get(exp.index).push(exp.name);
		}
	}

	// 5. Functions
	if (mod.funcs && mod.funcs.length > 0) {
		const importFuncCount = (mod.imports ?? []).filter(
			(i) => i.kind === "func",
		).length;
		// Type indices count every member of a rec group, not the group entry.
		const flatTypes = (mod.types ?? []).flatMap((t) =>
			t.form === "rec" ? t.types : [t],
		);

		for (let i = 0; i < mod.funcs.length; i++) {
			const fn = mod.funcs[i];
			const globalFuncIdx = importFuncCount + i;
			const expNames = exportsByFunc.get(globalFuncIdx) ?? [];
			const expStr = expNames.map((n) => ` (export "${n}")`).join("");

			const typeEntry = flatTypes[fn.typeIndex] ?? null;
			let sigStr = ` (type $t${fn.typeIndex ?? 0})`;
			if (typeEntry && typeEntry.form === "func") {
				const params = (typeEntry.params ?? []).map(formatValType).join(" ");
				const results = (typeEntry.results ?? []).map(formatValType).join(" ");
				if (params) sigStr += ` (param ${params})`;
				if (results) sigStr += ` (result ${results})`;
			}

			lines.push(`  (func $f${globalFuncIdx}${expStr}${sigStr}`);

			// Locals
			if (fn.locals && fn.locals.length > 0) {
				const locTypes = fn.locals.map((l) =>
					l && typeof l === "object" && "type" in l && !l.kind ? l.type : l,
				);
				lines.push(`    (local ${locTypes.map(formatValType).join(" ")})`);
			}

			// Body instructions
			for (const inst of fn.body ?? []) {
				lines.push(`    ${formatInstruction(inst)}`);
			}
			lines.push("  )");
		}
	}

	// 6. Remaining exports (e.g. tags, globals, memories)
	for (const exp of mod.exports ?? []) {
		if (exp.kind !== "func") {
			lines.push(`  (export "${exp.name}" (${exp.kind} ${exp.index}))`);
		}
	}

	// 7. Start function
	if (typeof mod.start === "number") {
		lines.push(`  (start $f${mod.start})`);
	}

	lines.push(")");
	return `${lines.join("\n")}\n`;
}
