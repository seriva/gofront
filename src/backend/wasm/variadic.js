// src/backend/wasm/variadic.js
// WASM has no rest parameters.  A variadic `xs ...T` becomes an ordinary
// `[]T` parameter, and every call to a GoFront function, method or closure
// packs its trailing arguments into a `[]T` literal (`f(s...)` passes `s`
// through).  Emitter-backed stdlib calls keep their raw arguments.  Runs
// after monomorphisation, so callee types are concrete, on the WASM
// pipeline's own copy of the programs.

import { forEachChild } from "../../lower/walk.js";
import { typeToTypeNode } from "./monomorph.js";

function variadicFuncType(t) {
	const fn = t?.kind === "named" ? t.underlying : t;
	return fn?.kind === "func" && fn.variadic ? fn : null;
}

// A call of a package member or a method of an emitter-backed type: those
// emitters take the arguments unpacked.  Emitter types are the dotted names;
// GoFront and Go-source types are not.
function isStdlibCall(call, info) {
	const f = call.func;
	if (f?.kind !== "SelectorExpr") return false;
	let recv = info?.typeOf(f.expr) ?? f.expr?._type;
	if (recv?.kind === "namespace") return true;
	if (recv?.kind === "pointer") recv = recv.base;
	return typeof recv?.name === "string" && recv.name.includes(".");
}

function packCallArgs(call, info) {
	// A call node can be reachable twice (`defer f(x)` lowers to a wrapper
	// whose body lists the same call under `stmts` and `list`): pack it once.
	if (call._variadicPacked || call._multiForward || isStdlibCall(call, info))
		return false;
	const fn = variadicFuncType(info?.typeOf(call.func) ?? call.func?._type);
	if (!fn) return false;
	const n = fn.params.length;
	const args = call.args ?? [];
	if (args.length === n && args[n - 1]?._spread) {
		args[n - 1]._spread = false;
		call._variadicPacked = true;
		return true;
	}
	if (args.length < n - 1) return false;
	const elem = fn.params[n - 1];
	const sliceType = { kind: "slice", elem };
	// No variadic arguments: the parameter is the nil slice, as in Go.
	const rest = args.slice(n - 1);
	const packed =
		rest.length === 0
			? {
					kind: "TypeConversion",
					targetType: sliceType,
					expr: { kind: "BasicLit", litKind: "NIL", value: "null" },
					_type: sliceType,
					_line: call._line,
					_col: call._col,
				}
			: {
					kind: "CompositeLit",
					typeExpr: { kind: "SliceType", elem: typeToTypeNode(elem) },
					elems: rest,
					_type: sliceType,
					_line: call._line,
					_col: call._col,
				};
	info?.setType(packed, sliceType);
	call.args = [...args.slice(0, n - 1), packed];
	call._variadicPacked = true;
	return true;
}

function sliceVariadicParam(params) {
	const last = params?.[params.length - 1];
	if (!last?.variadic) return false;
	last.type = { kind: "SliceType", elem: last.type };
	last.variadic = false;
	last._variadic = true; // the JS facade keeps a rest parameter
	return true;
}

/** Rewrites variadic declarations and calls in place; true if anything changed. */
export function desugarVariadics(node, info = null) {
	if (!node || typeof node !== "object") return false;
	if (Array.isArray(node)) {
		let changed = false;
		for (const n of node) changed = desugarVariadics(n, info) || changed;
		return changed;
	}
	let changed = false;
	if (Array.isArray(node.params)) changed = sliceVariadicParam(node.params);
	if (node.kind === "CallExpr") changed = packCallArgs(node, info) || changed;
	forEachChild(node, (child) => {
		changed = desugarVariadics(child, info) || changed;
	});
	return changed;
}
