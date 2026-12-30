// src/backend/wasm/globals.js
// Package-level constants and variables: constant folding, zero values and the
// synthesised `__init_globals` start function; plus interface dispatcher synthesis.

import { foldConstExpr } from "../../typechecker/const-fold.js";
import { orderPackageInits } from "../../typechecker/init-order.js";
import { _someNode } from "./prescan.js";
import {
	isComplex,
	isComplex64,
	isStringType,
	isStructType,
	resolvedType,
	toWasmType,
	variadicAsSlice,
} from "./types.js";

// Package-level `const` declarations (iota is already substituted by the
// parser).  Literals and expressions the folder can reduce become BasicLits in
// `constCache`; whatever is left is recorded in `nonLiteralConsts` and later
// becomes a global initialised by the start function.
export function _collectPackageConsts(progs, mod, checker = null) {
	const entries = [];
	for (const p of progs) {
		for (const d of p.decls ?? []) {
			if (d.kind !== "ConstDecl") continue;
			for (const spec of d.decls ?? []) {
				for (let i = 0; i < spec.names.length; i++) {
					if (spec.value?.[i])
						entries.push({
							name: spec.names[i],
							expr: spec.value[i],
							filename: p._filename,
							source: p._source,
						});
				}
			}
		}
	}
	const resolve = (name) => mod.constCache.get(name) ?? null;
	// Iterate to a fixpoint so a constant may refer to one declared later.
	let pending = entries;
	let progress = true;
	while (progress && pending.length > 0) {
		progress = false;
		const rest = [];
		for (const entry of pending) {
			let lit = null;
			try {
				lit = foldConstExpr(entry.expr, resolve);
			} catch (err) {
				if (checker?.err) {
					const savedFile = checker._currentFile;
					const savedSource = checker._currentSource;
					if (entry.filename) checker._currentFile = entry.filename;
					if (entry.source) checker._currentSource = entry.source;
					checker.err(err.message, entry.expr);
					checker._currentFile = savedFile;
					checker._currentSource = savedSource;
				} else {
					throw new Error(
						`Constant expression error for '${entry.name}': ${err.message}`,
					);
				}
				continue;
			}
			if (lit) {
				mod.constCache.set(entry.name, lit);
				progress = true;
			} else {
				rest.push(entry);
			}
		}
		pending = rest;
	}
	for (const entry of pending) mod.nonLiteralConsts.add(entry.name);
}

function _isPointerGoType(t, mod) {
	if (!t) return false;
	if (t.kind === "pointer" || t.kind === "PointerType" || t.kind === "StarExpr")
		return true;
	// `type P *T` and a transparent alias (`type P = *T`) used as a field or
	// global type: resolve the name through the checker's type table. The table
	// entry carries a defined type's underlying type, and for a transparent
	// alias the entry is the aliased type itself (no `.underlying`).
	const named =
		t.kind === "named" || t.kind === "TypeName" || t.kind === "Ident";
	const under = named ? (t.underlying ?? resolvedType(t, mod.checker)) : null;
	if (!under || under === t) return false;
	return _isPointerGoType(under, mod);
}

// Constant-expression zero value of a struct global. Nested struct values are
// built in place: a null ref would trap on the first field access.
// Null when a nested array is too large to build as a constant expression.
function _zeroStructConst(structInfo, mod) {
	const out = [];
	for (const f of structInfo.fields) {
		const zero = zeroConst(f.wType, f.goType, mod);
		if (!zero) return null;
		out.push(...zero);
	}
	out.push({ op: "struct.new", typeIndex: structInfo.typeIndex });
	return out;
}

// The one constant-expression zero builder for every Wasm value type:
// package globals, struct fields and array elements alike.  Null when no
// constant expression can build the zero (a nested array too large to inline).
function zeroConst(wType, goType, mod) {
	if (wType === "i64") return [{ op: "i64.const", value: 0n }];
	if (wType === "f32" || wType === "f64")
		return [{ op: `${wType}.const`, value: 0 }];
	if (wType === "v128")
		return [{ op: "v128.const", bytes: new Array(16).fill(0) }];
	if (wType === "externref") return [{ op: "ref.null", heapType: "extern" }];
	if (wType === "anyref") return [{ op: "ref.null", heapType: "any" }];
	if (typeof wType !== "object" || wType === null)
		return [{ op: "i32.const", value: 0 }];
	const ti = wType.typeIndex;
	const slice = typeof ti === "number" ? mod.getSliceTypeByIndex(ti) : null;
	if (slice) return [{ op: "global.get", index: slice.emptyGlobalIndex }];
	if (typeof ti === "number" && !_isPointerGoType(goType, mod)) {
		for (const s of mod.structTypes.values())
			if (s.typeIndex === ti) return _zeroStructConst(s, mod);
		// An array field is a value: a null ref would trap on first use.
		if (_arrayShape(goType, mod.checker)) return _zeroArrayConst(goType, mod);
	}
	return [{ op: "ref.null", heapType: ti ?? wType.heapType ?? "any" }];
}

// Length and element type of an array type (checker type, AST node or name).
function _arrayShape(t, checker) {
	if (!t) return null;
	if (t.kind === "array" || t.kind === "ArrayType") {
		const size = typeof t.size === "number" ? t.size : Number(t.size?.value);
		return Number.isInteger(size) ? { size, elem: t.elem } : null;
	}
	if (t.kind === "named" && t.underlying)
		return _arrayShape(t.underlying, checker);
	if (t.kind === "TypeName" || t.kind === "Ident")
		return _arrayShape(checker?.types?.get(t.name), checker);
	return null;
}

// Constant-expression zero value of a complex number (`0+0i`).
function _zeroComplexConst(is64, mod) {
	const info = mod.getComplexType(is64 ? "complex64" : "complex128");
	return [
		{ op: `${info.elemWType}.const`, value: 0 },
		{ op: `${info.elemWType}.const`, value: 0 },
		{ op: "struct.new", typeIndex: info.typeIndex },
	];
}

// Constant-expression zero value of a package-level array global (a null ref
// would trap on the first element access); null when it cannot be built.
function _zeroArrayConst(goType, mod, depth = 0) {
	const checker = mod.checker;
	if (!goType || goType.kind === "pointer" || depth > 4) return null;
	const shape = _arrayShape(goType, checker);
	if (!shape) return null;
	const { size, elem } = shape;
	const arrInfo = mod.getArrayType(elem);
	const elemW = toWasmType(elem, checker, mod);
	let one = null;
	if (_arrayShape(elem, checker)) {
		one = _zeroArrayConst(elem, mod, depth + 1);
		if (!one) return null;
	} else if (
		elem?.kind !== "pointer" &&
		elem?.kind !== "StarExpr" &&
		typeof elemW === "object" &&
		isStructType(elem, checker, mod)
	) {
		const info = Array.from(mod.structTypes.values()).find(
			(x) => x.typeIndex === elemW.typeIndex,
		);
		if (!info) return null;
		one = _zeroStructConst(info, mod);
		if (!one) return null;
	} else if (isComplex(resolvedType(elem, checker))) {
		one = _zeroComplexConst(isComplex64(resolvedType(elem, checker)), mod);
	} else if (
		elem?.kind !== "pointer" &&
		elem?.kind !== "StarExpr" &&
		typeof elemW === "object" &&
		typeof elemW.typeIndex === "number" &&
		mod.getSliceTypeByIndex(elemW.typeIndex)
	) {
		// A zero slice is the shared empty-slice struct, never a null ref.
		const sliceInfo = mod.getSliceTypeByIndex(elemW.typeIndex);
		one = [{ op: "global.get", index: sliceInfo.emptyGlobalIndex }];
	}
	if (!one)
		return [
			{ op: "i32.const", value: size },
			{ op: "array.new_default", typeIndex: arrInfo.typeIndex },
		];
	if (size > 64) return null;
	const out = [];
	for (let i = 0; i < size; i++) out.push(...one);
	out.push({ op: "array.new_fixed", typeIndex: arrInfo.typeIndex, size });
	return out;
}

// True when the zero value of `t` holds a string (a string, or a struct or
// array containing one). A constant expression cannot build the empty string,
// so such globals get their zero value from the start function.
function _zeroHasString(t, mod, depth = 0) {
	if (!t || depth > 4 || _isPointerGoType(t, mod)) return false;
	if (isStringType(t, mod.checker)) return true;
	const shape = _arrayShape(t, mod.checker);
	if (shape) return _zeroHasString(shape.elem, mod, depth + 1);
	const w = toWasmType(t, mod.checker, mod);
	if (typeof w === "object" && typeof w?.typeIndex === "number") {
		const info = Array.from(mod.structTypes.values()).find(
			(x) => x.typeIndex === w.typeIndex,
		);
		if (info)
			return info.fields.some((f) => _zeroHasString(f.goType, mod, depth + 1));
	}
	return false;
}

// Types of the names in `var a, b = f()` / `var v, ok = m[k]`: one value fills
// every name.
function _spreadValueTypes(spec, value, info = null) {
	if (spec._commaOk)
		return [
			value._mapValueType ?? info?.typeOf(value),
			{ kind: "basic", name: "bool" },
		];
	return info?.typeOf(value)?.types ?? [];
}

export function _collectPackageGlobals(
	progs,
	mod,
	checker,
	info = mod?.info ?? checker?.info ?? null,
) {
	const pending = []; // non-constant initializers, run by the start function
	const pendingConsts = []; // unfoldable consts; they run before any var
	for (const p of progs) {
		for (const d of p.decls ?? []) {
			const isConst = d.kind === "ConstDecl";
			if (d.kind !== "VarDecl" && !isConst) continue;
			for (const spec of d.decls ?? d.specs ?? [d]) {
				const names = spec.names ?? (spec.name ? [spec.name] : []);
				const values = spec.value ?? (spec.init ? [spec.init] : []);
				for (let i = 0; i < names.length; i++) {
					const name = names[i];
					// Foldable consts live in `constCache`, not in a global.
					if (isConst && !mod.isNonLiteralConst(name)) continue;
					const spreadTypes =
						values.length === 1 && names.length > 1
							? _spreadValueTypes(spec, values[0], info)
							: null;
					const rawType =
						spec.type ??
						(spreadTypes ? spreadTypes[i] : info?.typeOf(values[i]));
					const wType = toWasmType(rawType, checker, mod);
					const gIdx = mod.globals.length;
					let needsRuntimeZero = false;
					// Every zero goes through the one constant-expression builder,
					// so every Wasm value type (v128 included) gets a valid zero.
					let initInsts = zeroConst(wType, rawType, mod);
					if (!initInsts) {
						// Too large for a constant expression: the start function
						// builds the zero value.
						initInsts = [
							{ op: "ref.null", heapType: wType.typeIndex ?? "any" },
						];
						if (!values[i]) needsRuntimeZero = true;
					}

					if (values.length === 0 && _zeroHasString(rawType, mod))
						needsRuntimeZero = true;

					let litNode = values?.[i];
					let sign = 1;
					if (
						litNode &&
						litNode.kind === "UnaryExpr" &&
						litNode.op === "-" &&
						litNode.operand?.kind === "BasicLit"
					) {
						litNode = litNode.operand;
						sign = -1;
					}

					// A literal becomes a Wasm constant initializer only when its
					// kind matches the global's Wasm type; any other literal (an
					// `any`, `complex128` or `float64 = 1` global) is assigned by
					// the start function with the declared type.
					const isFloatType = wType === "f32" || wType === "f64";
					let isConstInit = false;
					if (litNode && litNode.kind === "BasicLit") {
						if (
							litNode.litKind === "INT" &&
							(wType === "i32" || wType === "i64" || isFloatType)
						) {
							isConstInit = true;
							const s = String(litNode.value);
							if (isFloatType) {
								initInsts = [{ op: `${wType}.const`, value: sign * Number(s) }];
							} else if (wType === "i64") {
								initInsts = [
									{
										op: "i64.const",
										value: BigInt(sign) * BigInt(s),
									},
								];
							} else {
								initInsts = [
									{
										op: "i32.const",
										value: (sign * Number(s)) | 0,
									},
								];
							}
						} else if (litNode.litKind === "FLOAT" && isFloatType) {
							isConstInit = true;
							initInsts = [
								{
									op: `${wType}.const`,
									value: sign * Number(litNode.value),
								},
							];
						} else if (litNode.litKind === "BOOL" && wType === "i32") {
							isConstInit = true;
							initInsts = [
								{
									op: "i32.const",
									value: litNode.value === "true" ? 1 : 0,
								},
							];
						}
					}
					// A `//go:embed` var is set from its file by the start function.
					const embed = !isConst && spec._embedData;
					if (embed) needsRuntimeZero = false;
					if (embed && name !== "_")
						pending.push({ name, spec, expr: spec._embedData });
					if (needsRuntimeZero) pending.push({ name, spec, zeroType: rawType });
					if (!isConst && i === 0 && values.length === 1 && names.length > 1) {
						// `var q, r = pair()`: one call fills every name.
						pending.push({
							name,
							spec,
							names,
							expr: values[0],
							types: spreadTypes,
						});
					}
					if (values[i] && !isConstInit && names.length === values.length) {
						(isConst ? pendingConsts : pending).push({
							name,
							spec,
							expr: values[i],
							goType: rawType,
						});
					}
					mod.globals.push({
						type: wType,
						mutable: true,
						init: initInsts,
					});
					mod.globalCache.set(name, {
						index: gIdx,
						type: wType,
						goType: rawType,
					});
				}
			}
		}
	}
	// Initialisers run in dependency order (Go spec), not declaration order.
	// Key by spec first so multiple blank (`var _ = ...`) specs keep their
	// distinct positions instead of colliding on "_".
	const specRank = new Map();
	const nameRank = new Map();
	let rankIdx = 0;
	for (const e of orderPackageInits(progs, info).vars) {
		specRank.set(e.spec, rankIdx);
		for (const n of e.names) nameRank.set(n, rankIdx);
		rankIdx++;
	}
	const rankOf = (entry) =>
		specRank.get(entry.spec) ?? nameRank.get(entry.name) ?? 0;
	pending.sort((a, b) => rankOf(a) - rankOf(b));
	return [..._orderConstInits(pendingConsts), ...pending];
}

// Orders runtime-initialised consts so each runs after the consts it
// references (Go allows a constant to use one declared later).
export function _orderConstInits(entries) {
	const byName = new Map(entries.map((e) => [e.name, e]));
	const ordered = [];
	const state = new Map();
	const visit = (entry) => {
		if (state.has(entry.name)) return;
		state.set(entry.name, true);
		_someNode(entry.expr, (n) => {
			if (n.kind === "Ident" && byName.has(n.name)) visit(byName.get(n.name));
			return false;
		});
		ordered.push(entry);
	};
	for (const e of entries) visit(e);
	return ordered;
}

// Synthesises `__init_globals()` assigning every non-constant package-level
// initializer in declaration order and invoking package `init()` functions;
// registered as the module start function.
export function _makeGlobalInitFunc(pending, initNames = [], info = null) {
	// The assignment LHS identifiers are backend synthetics: their types
	// register in the module's Info so every later reader answers from it.
	const ident = (name, type) => {
		const id = { kind: "Ident", name };
		info?.setType(id, type);
		return id;
	};
	const stmts = pending.map(({ name, names, expr, types, zeroType, goType }) =>
		zeroType
			? { kind: "GlobalZeroInit", name, goType: zeroType }
			: {
					kind: "AssignStmt",
					lhs: names
						? names.map((n, i) =>
								ident(n, types?.[i] ?? info?.typeOf(expr)?.types?.[i]),
							)
						: [ident(name, goType ?? info?.typeOf(expr))],
					op: "=",
					rhs: [expr],
				},
	);
	for (const initName of initNames) {
		stmts.push({
			kind: "ExprStmt",
			expr: {
				kind: "CallExpr",
				func: { kind: "Ident", name: initName },
				args: [],
			},
		});
	}
	stmts.push({ kind: "ReturnStmt", values: [] });
	return {
		kind: "FuncDecl",
		name: "__init_globals",
		params: [],
		returnType: null,
		body: { kind: "Block", stmts, list: stmts },
		_isGlobalInit: true,
	};
}

export function _makeInterfaceDispatcher(info, checker, modInfo = null) {
	let methodSig = info.methodSig;
	if (!methodSig) {
		const raw =
			info.ifaceType?.kind === "named" && info.ifaceType.underlying
				? info.ifaceType.underlying
				: info.ifaceType;
		const ifaceResolved = checker?.resolveType?.(raw) ?? raw;
		const methods =
			ifaceResolved?.methods ?? ifaceResolved?.underlying?.methods;
		if (methods instanceof Map) {
			methodSig = methods.get(info.methodName);
		} else if (Array.isArray(methods)) {
			methodSig = methods.find((m) => (m.name ?? m) === info.methodName);
		}
	}

	const params = [{ name: "__recv", type: { kind: "basic", name: "any" } }];
	if (methodSig?.params) {
		const sigParams = variadicAsSlice(methodSig.params, methodSig.variadic);
		for (let p = 0; p < sigParams.length; p++) {
			params.push({ name: `__arg${p}`, type: sigParams[p] });
		}
	} else if (info.callNode?.args) {
		for (let p = 0; p < info.callNode.args.length; p++) {
			const argType = modInfo?.typeOf(info.callNode.args[p]);
			params.push({
				name: `__arg${p}`,
				type: argType ?? { kind: "basic", name: "any" },
			});
		}
	}

	const callType = modInfo?.typeOf(info.callNode);
	let returnType = callType ?? null;
	if (methodSig?.returns) {
		returnType =
			methodSig.returns.length === 1
				? methodSig.returns[0]
				: methodSig.returns.length > 1
					? { kind: "tuple", types: methodSig.returns }
					: null;
	}

	return {
		kind: "FuncDecl",
		name: `__dispatch_${info.ifaceName}_${info.methodName}`,
		params,
		returnType,
		body: { kind: "Block", stmts: [], list: [] },
		_isInterfaceDispatcher: true,
		_ifaceName: info.ifaceName,
		_ifaceType: info.ifaceType,
		_methodName: info.methodName,
		_rootFuncDecl: null,
	};
}
