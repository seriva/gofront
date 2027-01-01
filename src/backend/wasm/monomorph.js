// src/backend/wasm/monomorph.js
// Monomorphises generic functions, types, and methods for the WebAssembly (WasmGC) target.
//
// In GoFront, the JS backend leaves generics erased because JS is dynamically typed.
// For WebAssembly, WasmGC requires concrete struct layouts and typed function signatures.
// This pass specializes all generic templates reachable from code into concrete Go declarations
// (e.g. Identity$int, Box$int, Stack$int.Push) and re-typechecks the monomorphised AST.

import {
	freshLocalName,
	renameLocalTypes,
	TYPE_REF_KINDS,
	valueNamesIn,
} from "../../lower/local-types.js";
import { declaredTypeNames, forEachChild } from "../../lower/walk.js";
import { TypeChecker } from "../../typechecker/index.js";
import { Info } from "../../typechecker/info.js";
import {
	blankTypeParamName,
	embeddedFieldName,
	PackageScope,
} from "../../typechecker/types.js";
import { goTypeName } from "../shared/fmt-types.js";
import { goTypeKey } from "./types.js";

/**
 * Returns true if the AST contains any generic declarations.
 */
export function hasGenerics(programs) {
	const progs = Array.isArray(programs) ? programs : [programs];
	for (const p of progs) {
		for (const d of p?.decls ?? []) {
			if (d.kind === "FuncDecl" && d.typeParams && d.typeParams.length > 0)
				return true;
			if (d.kind === "TypeDecl" && d.typeParams && d.typeParams.length > 0)
				return true;
			if (
				d.kind === "MethodDecl" &&
				(d.recvType?.typeArgs?.length > 0 ||
					d.recvType?.kind === "GenericTypeName")
			)
				return true;
		}
	}
	return false;
}

/**
 * The identifier-safe key of a Go type or AST type node: the one `wasm` type
 * key, so an instance and a layout are shared exactly by identical types.
 */
const typeKey = goTypeKey;

/**
 * Converts a Go type representation or AST type node into a concrete AST type node.
 */
export function typeToTypeNode(t, workingInfo = null) {
	if (!t) return { kind: "TypeName", name: "any" };
	if (typeof t === "string") return { kind: "TypeName", name: t };
	if (
		t.kind === "TypeName" ||
		t.kind === "GenericTypeName" ||
		t.kind === "PointerType" ||
		t.kind === "SliceType" ||
		t.kind === "ArrayType" ||
		t.kind === "MapType" ||
		t.kind === "FuncType" ||
		t.kind === "StructType" ||
		t.kind === "InterfaceType"
	) {
		return cloneAst(t, new Set(), workingInfo);
	}
	if (t.kind === "basic") return { kind: "TypeName", name: t.name };
	if (t.kind === "untyped") return { kind: "TypeName", name: t.base ?? "int" };
	if (t.kind === "named") {
		if (t.typeArgs && t.typeArgs.length > 0) {
			return {
				kind: "TypeName",
				name: `${t.name}$${t.typeArgs.map(typeKey).join("$")}`,
			};
		}
		return { kind: "TypeName", name: t.name };
	}
	if (t.kind === "pointer") {
		return { kind: "PointerType", base: typeToTypeNode(t.base) };
	}
	if (t.kind === "slice") {
		return { kind: "SliceType", elem: typeToTypeNode(t.elem) };
	}
	if (t.kind === "array") {
		return {
			kind: "ArrayType",
			size: {
				kind: "BasicLit",
				litKind: "INT",
				value: String(t.len ?? t.size ?? 0),
			},
			elem: typeToTypeNode(t.elem),
		};
	}
	if (t.kind === "map") {
		return {
			kind: "MapType",
			key: typeToTypeNode(t.key),
			value: typeToTypeNode(t.value),
		};
	}
	if (t.kind === "typeParam") return { kind: "TypeName", name: t.name };
	// Without this a func type argument fell through to `any`, so a
	// `map[string]V` built in `mk[func()]` was a `map[string]any`.
	if (t.kind === "func") return funcTypeNode(t);
	// Likewise an anonymous struct or interface argument stayed `any`, so the
	// instance had no fields or methods to select.
	if (t.kind === "struct" && !t.name) return structTypeNode(t);
	if (t.kind === "interface" && !t.name) return interfaceTypeNode(t);
	return { kind: "TypeName", name: t.name ?? "any" };
}

// A checker struct type as a `StructType` node: the declared fields, an
// embedded field named after its type.
function structTypeNode(t) {
	const fields = [];
	if (Array.isArray(t._structFields)) {
		for (const f of t._structFields) {
			const type = typeToTypeNode(f.type);
			if (f.embedded)
				fields.push({
					names: [],
					type,
					embedded: true,
					embeddedName: embeddedFieldName(f),
					tag: f.tag ?? null,
				});
			else fields.push({ names: [...f.names], type, tag: f.tag ?? null });
		}
	} else if (t.fields instanceof Map) {
		for (const [name, type] of t.fields)
			fields.push({ names: [name], type: typeToTypeNode(type), tag: null });
	}
	return { kind: "StructType", fields };
}

// A checker interface type as an `InterfaceType` node; the checker has
// already folded embedded interfaces into the method set.
function interfaceTypeNode(t) {
	const methods = [];
	for (const [name, sig] of t.methods ?? []) {
		const { params, returnType } = funcTypeNode(sig);
		methods.push({ name, params, returnType });
	}
	return { kind: "InterfaceType", methods, embeds: [] };
}

// A checker func type as a `FuncType` node (several results as a `TupleType`).
function funcTypeNode(t) {
	// A variadic func lists its last parameter by element type.
	const params = (t.params ?? []).map((p, i, all) => ({
		name: "_",
		type: typeToTypeNode(p),
		variadic: !!t.variadic && i === all.length - 1,
	}));
	const rets = (t.returns ?? []).filter(
		(r) => !(r?.kind === "basic" && r.name === "void"),
	);
	// Several results come as one tuple type or as a list.
	const results = rets.length === 1 && rets[0]?.types ? rets[0].types : rets;
	let returnType = null;
	if (results.length === 1) returnType = typeToTypeNode(results[0]);
	else if (results.length > 1)
		returnType = { kind: "TupleType", types: results.map(typeToTypeNode) };
	return { kind: "FuncType", params, returnType };
}

// Replaces the type parameters inside a checker type (`[]E`, `map[K]V`,
// `Box[E]`) by their type arguments; the result mixes checker types and the
// AST type nodes of the substitution, which `typeKey` and `typeToTypeNode`
// both accept.
function substituteInterfaceType(t, sub) {
	if (t.name) return t;
	return {
		...t,
		methods: new Map([...(t.methods ?? [])].map(([k, v]) => [k, sub(v)])),
	};
}

function substituteInType(t, map) {
	if (!t || typeof t !== "object") return t;
	const sub = (x) => substituteInType(x, map);
	switch (t.kind) {
		case "typeParam":
			return map.has(t.name) ? map.get(t.name) : t;
		case "slice":
		case "array":
			return { ...t, elem: sub(t.elem) };
		case "pointer":
			return { ...t, base: sub(t.base) };
		case "map":
			return { ...t, key: sub(t.key), value: sub(t.value) };
		case "func":
			return {
				...t,
				params: (t.params ?? []).map(sub),
				returns: (t.returns ?? []).map(sub),
			};
		case "tuple":
			return { ...t, types: (t.types ?? []).map(sub) };
		case "interface":
			return substituteInterfaceType(t, sub);
		case "named":
			return t.typeArgs?.length ? { ...t, typeArgs: t.typeArgs.map(sub) } : t;
		case "struct":
			// A named struct keeps its declaration; an anonymous one is its fields.
			if (t.name) return t;
			return {
				...t,
				fields: new Map([...t.fields].map(([k, v]) => [k, sub(v)])),
				...(t._structFields && {
					_structFields: t._structFields.map((f) => ({
						...f,
						type: sub(f.type),
					})),
				}),
			};
		default:
			return t;
	}
}

// Prefer the checker's resolved type arguments over raw AST nodes: they
// already expand user-defined and generic type aliases, fold embedded
// interfaces into their method sets, and complete partial instantiations.
function resolvedTypeArgs(node, typeSubstMap, workingInfo = null) {
	const ta = workingInfo?.typeArgsOf(node);
	if (ta?.length > 0) return ta.map((t) => substituteInType(t, typeSubstMap));
	return node.typeArgs;
}

// The substitution for a method of a generic type: the receiver spells its own
// type-parameter names (`func (b Box[U]) M()`), positionally, and `_` the
// checker's name for it that no Go identifier spells, so a declared name the
// receiver does not spell stays the package's.
function receiverSubstMap(method, typeDecl, byDeclared) {
	const spelled = method.recvType?.typeArgs ?? [];
	if (spelled.length === 0) return byDeclared;
	const map = new Map();
	typeDecl.typeParams.forEach((tp, i) => {
		const name = spelled[i]?.name ?? tp.name;
		map.set(
			name === "_" ? blankTypeParamName(i) : name,
			byDeclared.get(tp.name),
		);
	});
	return map;
}

function getSpecializedName(baseName, typeArgs) {
	if (!typeArgs || typeArgs.length === 0) return baseName;
	const keys = typeArgs.map(typeKey).join("$");
	return `${baseName}$${keys}`;
}

// `_structFields` is the field list of a checker struct type object (a type
// argument); without it the clone is a struct with no fields.  The inferred
// type arguments are not kept here: `cloneAstNode` registers them in the
// working table instead of on the clone.
// `_isMethodExpr` and `_namesTypeParam` are not kept here: `cloneAstNode`
// registers them in the working table, and `substituteTypesInAst` reads them
// from there (`_isMethodExpr` tells it a `T.M` selector is a method
// expression on a type parameter, not a shadowed local variable).
const KEPT_CLONE_KEYS = new Set([
	"_structFields",
	"_line",
	"_col",
	"_spread",
	"_typeParamRecv",
]);

// `workingInfo` is the cloned table every annotation of the originals was
// copied into: it answers their types while cloning and collects the clones'
// type arguments, so the caller's `Info` is never mutated.  `forwarderTypes`
// collects the signature of every `_forwarder` clone so monomorphise can seed
// them into the fresh monoChecker's `Info` before the re-check.
function cloneAst(
	node,
	open = new Set(),
	workingInfo = null,
	forwarderTypes = null,
) {
	if (!node || typeof node !== "object") return node;
	if (Array.isArray(node))
		return node.map((n) => cloneAst(n, open, workingInfo, forwarderTypes));
	// A checker type may refer back to itself through a field; the reference
	// stays shared instead of recursing.
	if (open.has(node)) return node;
	open.add(node);
	const copy = cloneAstNode(node, open, workingInfo, forwarderTypes);
	open.delete(node);
	return copy;
}

function cloneAstNode(node, open, workingInfo = null, forwarderTypes = null) {
	if (node instanceof Map)
		return new Map(
			[...node].map(([k, v]) => [
				k,
				cloneAst(v, open, workingInfo, forwarderTypes),
			]),
		);
	const copy = {};
	for (const [k, v] of Object.entries(node)) {
		// Side tables are dropped, except source positions (for diagnostics in
		// the specialised body).
		if (k.startsWith("_") && !KEPT_CLONE_KEYS.has(k)) continue;
		copy[k] = cloneAst(v, open, workingInfo, forwarderTypes);
	}
	// The inferred type arguments of a generic call inside a generic body ride
	// along in the working table instead of on the clone: substitution needs
	// them to specialise the callee (`isNaN(x)` inside `Compare[T]`), and
	// cloning the type objects keeps each specialization's renames isolated.
	const ta = workingInfo?.typeArgsOf(node);
	if (ta)
		workingInfo.setTypeArgs(
			copy,
			cloneAst(ta, open, workingInfo, forwarderTypes),
		);
	// Named results hang off the return type node and alias its types; keep
	// just the names so `rebindNamedResults` can rebuild them after the types
	// are substituted.
	const named = node.returnType?._namedReturns;
	if (named) copy._resultNames = named.map((r) => r.name);
	// A method value `t.M` on a type-parameter receiver binds `t` as is even
	// after re-checking substitutes `T = *S` and sets `_derefRecv`.
	if (
		node.kind === "SelectorExpr" &&
		workingInfo?.isMethodValue(node) &&
		workingInfo?.typeOf(node.expr)?.kind === "typeParam"
	) {
		copy._typeParamRecv = true;
	}
	// A reference that names a type parameter keeps its Go name through
	// substitution; the clone carries it in the working table instead of on
	// the node, so `substituteTypesInAst` reads it from there.
	if (workingInfo?.namesTypeParam(node))
		workingInfo.setNamesTypeParam(copy, true);
	// A method expression `T.M` rides in the working table instead of on the
	// clone, so `substituteTypesInAst` can tell a method expression on a type
	// parameter from a shadowed local variable.
	if (workingInfo?.isMethodExpr(node)) workingInfo.setMethodExpr(copy, true);
	// A built-in member's forwarder (`lowerBuiltinValues`) is checked through
	// its resolved signature, which never names a type parameter.
	if (node._forwarder) {
		copy._forwarder = true;
		// The signature answers from the checker's `Info`; `forwarderTypes`
		// seeds the clone into the fresh monoChecker's `Info` before the
		// re-check, and registering the clone in the working table lets
		// `seedForwarders` answer it like the uncloned forwarders.
		const fwdType = workingInfo?.typeOf(node);
		if (fwdType && forwarderTypes) forwarderTypes.set(copy, fwdType);
		if (fwdType) workingInfo?.setType(copy, fwdType);
	}
	return copy;
}

// Seeds every `_forwarder` node under `node` into `target` with its signature:
// the working table's entry — `cloneWithRemap` copied lowering's registrations
// of every forwarder it created, and `cloneAstNode` registers the cloned ones
// into the same table.  Structural children only — forwarders live in
// structural slots, and `_`-keyed values hold types and scopes, not AST.  The
// seen guard stops at shared or self-referencing type objects the walk reaches
// through them.
function seedForwarders(node, info, target, seen = new WeakSet()) {
	if (!node || typeof node !== "object" || seen.has(node)) return;
	seen.add(node);
	if (Array.isArray(node)) {
		for (const n of node) seedForwarders(n, info, target, seen);
		return;
	}
	if (node._forwarder) {
		const t = info?.typeOf(node);
		if (t) target.setType(node, t);
	}
	forEachChild(node, (child) => seedForwarders(child, info, target, seen));
}

// Re-attaches named results (`(old *T)`) to every function in a cloned and
// substituted tree, pointing at the substituted type nodes.
function rebindNamedResults(node) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const n of node) rebindNamedResults(n);
		return;
	}
	if (node._resultNames && node.returnType) {
		const rt = node.returnType;
		rt._namedReturns = node._resultNames.map((name, i) => ({
			name,
			type: rt.kind === "TupleType" ? rt.types[i] : rt,
		}));
	}
	for (const [k, v] of Object.entries(node)) {
		if (!k.startsWith("_")) rebindNamedResults(v);
	}
}

/**
 * Replaces references to type parameters in AST nodes with concrete types.
 */
// The pointer type node a callee spelled `(*T)` or `(**T)` stands for when
// `T` is a type parameter in `typeSubstMap`, else null.
function pointerTypeOfParams(callee, typeSubstMap, workingInfo = null) {
	let n = callee;
	let stars = 0;
	for (;;) {
		if (n?.kind === "ParenExpr") n = n.expr;
		else if (n?.kind === "UnaryExpr" && n.op === "*") {
			stars++;
			n = n.operand;
		} else break;
	}
	if (
		stars === 0 ||
		n?.kind !== "Ident" ||
		!workingInfo?.namesTypeParam(n) ||
		!typeSubstMap.has(n.name)
	)
		return null;
	let type = cloneAst(typeSubstMap.get(n.name), new Set(), workingInfo);
	for (let i = 0; i < stars; i++) type = { kind: "PointerType", base: type };
	return type;
}

function typeParamMethodExprBase(node, typeSubstMap, workingInfo = null) {
	if (node.kind !== "SelectorExpr" || !workingInfo?.isMethodExpr(node))
		return null;
	let base = node.expr;
	while (base?.kind === "ParenExpr") base = base.expr;
	if (
		base?.kind !== "Ident" ||
		!workingInfo?.namesTypeParam(base) ||
		!typeSubstMap.has(base.name)
	)
		return null;
	return typeSubstMap.get(base.name);
}

function substituteTypesInAst(
	node,
	typeSubstMap,
	onGenericUsage,
	genericTypes = null,
	genericFuncs = null,
	workingInfo = null,
) {
	if (!node || typeof node !== "object") return node;

	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			node[i] = substituteTypesInAst(
				node[i],
				typeSubstMap,
				onGenericUsage,
				genericTypes,
				genericFuncs,
				workingInfo,
			);
		}
		return node;
	}

	// 1. Plain TypeName reference: if it matches a type parameter name, replace with concrete type node
	if (node.kind === "TypeName" && typeSubstMap.has(node.name)) {
		const replacement = cloneAst(typeSubstMap.get(node.name));
		return replacement;
	}

	// 2. GenericTypeName: e.g. Box[T] or Box[int]
	if (node.kind === "GenericTypeName") {
		if (node.typeArgs) {
			node.typeArgs = node.typeArgs.map((ta) =>
				substituteTypesInAst(
					ta,
					typeSubstMap,
					onGenericUsage,
					genericTypes,
					genericFuncs,
					workingInfo,
				),
			);
		}
		const typeArgs = resolvedTypeArgs(node, typeSubstMap, workingInfo);
		const sName = getSpecializedName(node.name, typeArgs);
		if (onGenericUsage) {
			onGenericUsage({
				kind: "type",
				genericName: node.name,
				typeArgs,
				specializedName: sName,
			});
		}
		return { kind: "TypeName", name: sName };
	}

	// 2b. IndexExpr instantiation in expression position (`new(Gen[string])`,
	// `new(Gen[T])` inside a generic body): the parser leaves the node an
	// IndexExpr and the checker annotates its resolved type arguments.
	if (
		node.kind === "IndexExpr" &&
		genericTypes?.has(node.expr?.name) &&
		workingInfo?.typeArgsOf(node)?.length > 0
	) {
		const typeArgs = workingInfo
			.typeArgsOf(node)
			.map((t) => substituteInType(t, typeSubstMap));
		const sName = getSpecializedName(node.expr.name, typeArgs);
		if (onGenericUsage) {
			onGenericUsage({
				kind: "type",
				genericName: node.expr.name,
				typeArgs,
				specializedName: sName,
			});
		}
		return { kind: "TypeName", name: sName };
	}

	// 3. InstantiationExpr: e.g. Identity[T] or Stack[int]
	if (node.kind === "InstantiationExpr") {
		if (node.typeArgs) {
			node.typeArgs = node.typeArgs.map((ta) =>
				substituteTypesInAst(
					ta,
					typeSubstMap,
					onGenericUsage,
					genericTypes,
					genericFuncs,
					workingInfo,
				),
			);
		}
		const baseName = node.expr?.name;
		if (baseName) {
			node.typeArgs = resolvedTypeArgs(node, typeSubstMap, workingInfo);
			const sName = getSpecializedName(baseName, node.typeArgs);
			const isType = genericTypes ? genericTypes.has(baseName) : false;
			if (onGenericUsage) {
				onGenericUsage({
					kind: isType ? "type" : "func",
					genericName: baseName,
					typeArgs: node.typeArgs,
					specializedName: sName,
				});
			}
			return isType
				? { kind: "TypeName", name: sName }
				: { kind: "Ident", name: sName };
		}
	}

	// 3b. CompositeLit
	if (node.kind === "CompositeLit") {
		const targetProp = node.typeExpr ? "typeExpr" : node.type ? "type" : null;
		// `S{a, b}` with S a type parameter: the type is a bare identifier.
		if (
			targetProp &&
			node[targetProp]?.kind === "Ident" &&
			workingInfo?.namesTypeParam(node[targetProp]) &&
			typeSubstMap.has(node[targetProp].name)
		)
			node[targetProp] = cloneAst(typeSubstMap.get(node[targetProp].name));
		if (targetProp && node[targetProp]) {
			node[targetProp] = substituteTypesInAst(
				node[targetProp],
				typeSubstMap,
				onGenericUsage,
				genericTypes,
				genericFuncs,
				workingInfo,
			);
		}
	}

	// 4. CallExpr
	if (node.kind === "CallExpr") {
		// `(*T)(x)` with T a type parameter: the parser read the callee as a
		// dereference, so it becomes the conversion `(*int8)(x)`.
		const ptrTarget =
			node.args?.length === 1
				? pointerTypeOfParams(node.func, typeSubstMap, workingInfo)
				: null;
		if (ptrTarget) {
			return {
				kind: "TypeConversion",
				targetType: ptrTarget,
				expr: substituteTypesInAst(
					node.args[0],
					typeSubstMap,
					onGenericUsage,
					genericTypes,
					genericFuncs,
					workingInfo,
				),
				_line: node._line,
			};
		}
		// `T(x)` with T a type parameter becomes the conversion `int8(x)`.
		const conv =
			node.func?.kind === "Ident" && workingInfo?.namesTypeParam(node.func)
				? typeSubstMap.get(node.func.name)
				: null;
		if (conv && node.args?.length === 1) {
			return {
				kind: "TypeConversion",
				targetType: cloneAst(conv),
				expr: substituteTypesInAst(
					node.args[0],
					typeSubstMap,
					onGenericUsage,
					genericTypes,
					genericFuncs,
					workingInfo,
				),
				_line: node._line,
			};
		}
		// `make(S, n)` / `new(S)`: the type argument is a bare identifier.
		if (
			node.func?.kind === "Ident" &&
			(node.func.name === "make" || node.func.name === "new") &&
			node.args?.[0]?.kind === "Ident" &&
			workingInfo?.namesTypeParam(node.args[0]) &&
			typeSubstMap.has(node.args[0].name)
		) {
			return {
				...node,
				args: [
					{
						kind: "TypeExpr",
						type: cloneAst(typeSubstMap.get(node.args[0].name)),
					},
					...node.args
						.slice(1)
						.map((a) =>
							substituteTypesInAst(
								a,
								typeSubstMap,
								onGenericUsage,
								genericTypes,
								genericFuncs,
								workingInfo,
							),
						),
				],
			};
		}
		if (node.func?.kind === "Ident") {
			let typeArgs =
				workingInfo?.typeArgsOf(node) ?? workingInfo?.typeArgsOf(node.func);
			if (typeArgs) {
				typeArgs = typeArgs.map((t) => substituteInType(t, typeSubstMap));
				const baseName = node.func.name;
				const sName = getSpecializedName(baseName, typeArgs);
				if (onGenericUsage) {
					onGenericUsage({
						kind: "func",
						genericName: baseName,
						typeArgs,
						specializedName: sName,
					});
				}
				node.func.name = sName;
			}
		}
	}

	// 5. SelectorExpr on a type parameter (`T.M` method expression): rewrite the
	// base `Ident` to a `TypeExpr` of the concrete type so `desugarMethodExprs`
	// sees a concrete receiver.
	const tpMethodBase = typeParamMethodExprBase(node, typeSubstMap, workingInfo);
	if (tpMethodBase) {
		return {
			...node,
			expr: { kind: "TypeExpr", type: cloneAst(tpMethodBase) },
		};
	}

	// Recurse child properties
	for (const key of Object.keys(node)) {
		if (key.startsWith("_")) continue;
		node[key] = substituteTypesInAst(
			node[key],
			typeSubstMap,
			onGenericUsage,
			genericTypes,
			genericFuncs,
			workingInfo,
		);
	}

	return node;
}

/**
 * Scans an AST tree for any generic type or function instantiations.
 */
function collectGenericUsages(
	node,
	genericFuncs,
	genericTypes,
	onUsage,
	workingInfo,
) {
	if (!node || typeof node !== "object") return;

	if (Array.isArray(node)) {
		for (const item of node)
			collectGenericUsages(
				item,
				genericFuncs,
				genericTypes,
				onUsage,
				workingInfo,
			);
		return;
	}

	if (node.kind === "GenericTypeName" && genericTypes.has(node.name)) {
		const typeArgs = workingInfo?.typeArgsOf(node) ?? node.typeArgs;
		if (typeArgs && typeArgs.length > 0) {
			const sName = getSpecializedName(node.name, typeArgs);
			onUsage({
				kind: "type",
				genericName: node.name,
				typeArgs,
				specializedName: sName,
			});
		}
	} else if (
		node.kind === "IndexExpr" &&
		genericTypes.has(node.expr?.name) &&
		workingInfo?.typeArgsOf(node)?.length > 0
	) {
		// An instantiation in expression position stays an IndexExpr with the
		// checker's type arguments (`new(Gen[string])`).
		const sName = getSpecializedName(
			node.expr.name,
			workingInfo?.typeArgsOf(node),
		);
		onUsage({
			kind: "type",
			genericName: node.expr.name,
			typeArgs: workingInfo?.typeArgsOf(node),
			specializedName: sName,
		});
	} else if (
		node.kind === "InstantiationExpr" &&
		(genericFuncs.has(node.expr?.name) || genericTypes.has(node.expr?.name))
	) {
		const typeArgs = workingInfo?.typeArgsOf(node) ?? node.typeArgs;
		if (typeArgs && typeArgs.length > 0) {
			const isType = genericTypes.has(node.expr.name);
			const sName = getSpecializedName(node.expr.name, typeArgs);
			onUsage({
				kind: isType ? "type" : "func",
				genericName: node.expr.name,
				typeArgs,
				specializedName: sName,
			});
		}
	} else if (node.kind === "CompositeLit") {
		const tNode = node.typeExpr ?? node.type;
		if (tNode)
			collectGenericUsages(
				tNode,
				genericFuncs,
				genericTypes,
				onUsage,
				workingInfo,
			);
	} else if (node.kind === "CallExpr") {
		if (node.func?.kind === "Ident" && genericFuncs.has(node.func.name)) {
			const typeArgs =
				workingInfo?.typeArgsOf(node) ?? workingInfo?.typeArgsOf(node.func);
			if (typeArgs && typeArgs.length > 0) {
				const sName = getSpecializedName(node.func.name, typeArgs);
				onUsage({
					kind: "func",
					genericName: node.func.name,
					typeArgs,
					specializedName: sName,
				});
			}
		} else if (
			node.func?.kind === "InstantiationExpr" &&
			genericFuncs.has(node.func.expr?.name)
		) {
			const typeArgs = workingInfo?.typeArgsOf(node.func) ?? node.func.typeArgs;
			if (typeArgs && typeArgs.length > 0) {
				const sName = getSpecializedName(node.func.expr.name, typeArgs);
				onUsage({
					kind: "func",
					genericName: node.func.expr.name,
					typeArgs,
					specializedName: sName,
				});
			}
		} else if (
			node.func?.kind === "SelectorExpr" &&
			genericFuncs.has(node.func.field)
		) {
			const typeArgs =
				workingInfo?.typeArgsOf(node) ?? workingInfo?.typeArgsOf(node.func);
			if (typeArgs && typeArgs.length > 0) {
				const sName = getSpecializedName(node.func.field, typeArgs);
				onUsage({
					kind: "func",
					genericName: node.func.field,
					typeArgs,
					specializedName: sName,
				});
			}
		}
	}

	for (const key of Object.keys(node)) {
		if (key.startsWith("_")) continue;
		collectGenericUsages(
			node[key],
			genericFuncs,
			genericTypes,
			onUsage,
			workingInfo,
		);
	}
}

/**
 * Rewrites generic call sites and type expressions to reference their specialized names.
 */
function rewriteGenericReferences(
	node,
	genericFuncs,
	genericTypes,
	workingInfo,
) {
	if (!node || typeof node !== "object") return;

	if (Array.isArray(node)) {
		for (let i = 0; i < node.length; i++) {
			const child = node[i];
			if (child?.kind === "GenericTypeName" && genericTypes.has(child.name)) {
				const typeArgs = workingInfo?.typeArgsOf(child) ?? child.typeArgs;
				if (typeArgs && typeArgs.length > 0) {
					const sName = getSpecializedName(child.name, typeArgs);
					node[i] = { kind: "TypeName", name: sName };
					continue;
				}
			}
			if (
				child?.kind === "IndexExpr" &&
				genericTypes.has(child.expr?.name) &&
				workingInfo?.typeArgsOf(child)?.length > 0
			) {
				node[i] = {
					kind: "TypeName",
					name: getSpecializedName(
						child.expr.name,
						workingInfo?.typeArgsOf(child),
					),
				};
				continue;
			}
			if (
				child?.kind === "InstantiationExpr" &&
				(genericFuncs.has(child.expr?.name) ||
					genericTypes.has(child.expr?.name))
			) {
				const typeArgs = workingInfo?.typeArgsOf(child) ?? child.typeArgs;
				if (typeArgs && typeArgs.length > 0) {
					const isType = genericTypes.has(child.expr.name);
					const sName = getSpecializedName(child.expr.name, typeArgs);
					node[i] = isType
						? { kind: "TypeName", name: sName }
						: { kind: "Ident", name: sName };
					continue;
				}
			}
			rewriteGenericReferences(child, genericFuncs, genericTypes, workingInfo);
		}
		return;
	}

	// Object children
	if (node.kind === "CallExpr") {
		if (node.func?.kind === "Ident" && genericFuncs.has(node.func.name)) {
			const typeArgs =
				workingInfo?.typeArgsOf(node) ?? workingInfo?.typeArgsOf(node.func);
			if (typeArgs && typeArgs.length > 0) {
				node.func.name = getSpecializedName(node.func.name, typeArgs);
			}
		} else if (
			node.func?.kind === "InstantiationExpr" &&
			genericFuncs.has(node.func.expr?.name)
		) {
			const typeArgs = workingInfo?.typeArgsOf(node.func) ?? node.func.typeArgs;
			if (typeArgs && typeArgs.length > 0) {
				const sName = getSpecializedName(node.func.expr.name, typeArgs);
				node.func = { kind: "Ident", name: sName };
			}
		} else if (
			node.func?.kind === "SelectorExpr" &&
			genericFuncs.has(node.func.field)
		) {
			const typeArgs =
				workingInfo?.typeArgsOf(node) ?? workingInfo?.typeArgsOf(node.func);
			if (typeArgs && typeArgs.length > 0) {
				node.func.field = getSpecializedName(node.func.field, typeArgs);
			}
		}
	} else if (node.kind === "CompositeLit" && (node.typeExpr || node.type)) {
		const targetProp = node.typeExpr ? "typeExpr" : "type";
		const tNode = node[targetProp];
		if (tNode?.kind === "GenericTypeName" && genericTypes.has(tNode.name)) {
			const typeArgs = workingInfo?.typeArgsOf(tNode) ?? tNode.typeArgs;
			if (typeArgs && typeArgs.length > 0) {
				const sName = getSpecializedName(tNode.name, typeArgs);
				node[targetProp] = { kind: "TypeName", name: sName };
			}
		} else if (
			tNode?.kind === "InstantiationExpr" &&
			genericTypes.has(tNode.expr?.name)
		) {
			const typeArgs = workingInfo?.typeArgsOf(tNode) ?? tNode.typeArgs;
			if (typeArgs && typeArgs.length > 0) {
				const sName = getSpecializedName(tNode.expr.name, typeArgs);
				node[targetProp] = { kind: "TypeName", name: sName };
			}
		}
	}

	for (const key of Object.keys(node)) {
		if (key.startsWith("_")) continue;
		const child = node[key];
		if (child?.kind === "GenericTypeName" && genericTypes.has(child.name)) {
			const typeArgs = workingInfo?.typeArgsOf(child) ?? child.typeArgs;
			if (typeArgs && typeArgs.length > 0) {
				node[key] = {
					kind: "TypeName",
					name: getSpecializedName(child.name, typeArgs),
				};
				continue;
			}
		}
		if (
			child?.kind === "IndexExpr" &&
			genericTypes.has(child.expr?.name) &&
			workingInfo?.typeArgsOf(child)?.length > 0
		) {
			node[key] = {
				kind: "TypeName",
				name: getSpecializedName(
					child.expr.name,
					workingInfo?.typeArgsOf(child),
				),
			};
			continue;
		}
		if (
			child?.kind === "InstantiationExpr" &&
			(genericFuncs.has(child.expr?.name) || genericTypes.has(child.expr?.name))
		) {
			const typeArgs = workingInfo?.typeArgsOf(child) ?? child.typeArgs;
			if (typeArgs && typeArgs.length > 0) {
				const isType = genericTypes.has(child.expr.name);
				const sName = getSpecializedName(child.expr.name, typeArgs);
				node[key] = isType
					? { kind: "TypeName", name: sName }
					: { kind: "Ident", name: sName };
				continue;
			}
		}
		rewriteGenericReferences(child, genericFuncs, genericTypes, workingInfo);
	}
}

/**
 * Main monomorphisation entry point.
 * Given AST programs and typechecker, returns monomorphised programs and an updated TypeChecker.
 * `info` answers the input programs' types (the caller's checker `Info`, or a
 * remapped clone of it); a cloned working table built from it answers the
 * clones' annotations without mutating it, and forwarder signatures cloned out
 * of it are seeded into the fresh monoChecker's `Info` before the re-check.
 */
export function monomorphise(programs, checker, info = checker?.info ?? null) {
	const progs = Array.isArray(programs) ? programs : [programs];
	if (!hasGenerics(progs)) {
		return { programs: progs, checker };
	}
	// A cloned working table answers the originals' annotations and collects
	// the clones', so the caller's `info` is never mutated.
	const workingInfo = info ? info.cloneWithRemap(null) : new Info();
	// The signature of every `_forwarder` clone (see cloneAstNode).
	const forwarderTypes = new Map();

	// 1. Identify all generic definitions
	const genericFuncs = new Map();
	const genericTypes = new Map();
	const genericMethods = new Map(); // recvBaseName -> Array<MethodDecl>
	// Template declaration -> its program; a specialization joins the program
	// of its template, so a wasm package's instances stay wasm-package
	// declarations even when a Go-source stdlib package is linked first.
	const homeOf = new Map();

	for (const p of progs) {
		for (const d of p?.decls ?? []) {
			homeOf.set(d, p);
			if (d.kind === "FuncDecl" && d.typeParams && d.typeParams.length > 0) {
				genericFuncs.set(d.name, d);
			} else if (
				d.kind === "TypeDecl" &&
				d.typeParams &&
				d.typeParams.length > 0
			) {
				genericTypes.set(d.name, d);
			} else if (d.kind === "MethodDecl") {
				const recvName = d.recvType?.name;
				if (
					d.recvType?.typeArgs?.length > 0 ||
					d.recvType?.kind === "GenericTypeName" ||
					genericTypes.has(recvName)
				) {
					if (!genericMethods.has(recvName)) genericMethods.set(recvName, []);
					genericMethods.get(recvName).push(d);
				}
			}
		}
	}

	const worklist = [];
	const seen = new Set();
	const localState = createLocalTypeState(progs);

	function enqueue(item) {
		if (!item || seen.has(item.specializedName)) return;
		worklist.push(item);
	}

	// 2. Disambiguate local types in non-generic code and collect initial usages
	for (const p of progs) {
		for (const d of p?.decls ?? []) {
			const isGenericFunc =
				d.kind === "FuncDecl" && d.typeParams && d.typeParams.length > 0;
			const isGenericType =
				d.kind === "TypeDecl" && d.typeParams && d.typeParams.length > 0;
			const isGenericMethod =
				d.kind === "MethodDecl" &&
				(d.recvType?.typeArgs?.length > 0 ||
					d.recvType?.kind === "GenericTypeName" ||
					genericTypes.has(d.recvType?.name));

			if (!isGenericFunc && !isGenericType && !isGenericMethod) {
				if (d.kind !== "TypeDecl") {
					disambiguateLocalTypes(
						d,
						null,
						d,
						localState,
						genericTypes,
						genericFuncs,
						workingInfo,
					);
				}
				collectGenericUsages(
					d,
					genericFuncs,
					genericTypes,
					enqueue,
					workingInfo,
				);
			}
		}
	}

	const typeInstances = new Map();
	const specializedFuncs = new Map();
	const specializedTypes = new Map();
	const specializedMethods = new Map();

	const usesLocalType = (typeArgs) =>
		typeArgs?.some(
			(t) => localTypesReferenced(t, localState.localTypeNames).size > 0,
		) ?? false;

	// 3. Process worklist until all reachable specializations are emitted
	let iterations = 0;
	const MAX_ITERATIONS = 512;

	while (worklist.length > 0) {
		if (++iterations > MAX_ITERATIONS) {
			throw new Error("Monomorphisation exceeded maximum iteration limit");
		}
		const item = worklist.shift();
		if (seen.has(item.specializedName)) continue;
		seen.add(item.specializedName);

		if (item.kind === "type") {
			const genDecl = genericTypes.get(item.genericName);
			if (!genDecl) continue;

			const declaredMap = new Map();
			for (let i = 0; i < genDecl.typeParams.length; i++) {
				const tp = genDecl.typeParams[i];
				const concrete = item.typeArgs[i];
				declaredMap.set(tp.name, typeToTypeNode(concrete));
			}
			const typeSubstMap = declaredMap;

			const isLocalInst = usesLocalType(item.typeArgs);
			const monoTypeDecl = cloneAst(
				genDecl,
				new Set(),
				workingInfo,
				forwarderTypes,
			);
			monoTypeDecl.name = item.specializedName;
			monoTypeDecl.typeParams = null;
			if (isLocalInst) {
				monoTypeDecl._localInst = true;
				localState.localTypeNames.add(item.specializedName);
			}
			substituteTypesInAst(
				monoTypeDecl,
				typeSubstMap,
				enqueue,
				genericTypes,
				genericFuncs,
				workingInfo,
			);
			rebindNamedResults(monoTypeDecl);
			typeInstances.set(item.specializedName, item);
			specializedTypes.set(item.specializedName, monoTypeDecl);
			homeOf.set(monoTypeDecl, homeOf.get(genDecl));

			// Specialize all methods declared on this generic type
			const methods = genericMethods.get(item.genericName) ?? [];
			for (const m of methods) {
				const typeSubstMap = receiverSubstMap(m, genDecl, declaredMap);
				const monoMethod = cloneAst(m, new Set(), workingInfo, forwarderTypes);
				monoMethod.recvType = {
					kind: "TypeName",
					name: item.specializedName,
				};
				if (isLocalInst) monoMethod._localInst = true;
				disambiguateLocalTypes(
					monoMethod,
					typeSubstMap,
					m,
					localState,
					genericTypes,
					genericFuncs,
					workingInfo,
				);
				substituteTypesInAst(
					monoMethod,
					typeSubstMap,
					enqueue,
					genericTypes,
					genericFuncs,
					workingInfo,
				);
				rebindNamedResults(monoMethod);
				const mKey = `${item.specializedName}.${monoMethod.name}`;
				specializedMethods.set(mKey, monoMethod);
				homeOf.set(monoMethod, homeOf.get(m));
			}
		} else if (item.kind === "func") {
			const genDecl = genericFuncs.get(item.genericName);
			if (!genDecl) continue;

			const typeSubstMap = new Map();
			for (let i = 0; i < genDecl.typeParams.length; i++) {
				const tp = genDecl.typeParams[i];
				const concrete = item.typeArgs[i];
				typeSubstMap.set(tp.name, typeToTypeNode(concrete));
			}

			const monoFuncDecl = cloneAst(
				genDecl,
				new Set(),
				workingInfo,
				forwarderTypes,
			);
			monoFuncDecl.name = item.specializedName;
			monoFuncDecl.typeParams = null;
			if (usesLocalType(item.typeArgs)) monoFuncDecl._localInst = true;
			disambiguateLocalTypes(
				monoFuncDecl,
				typeSubstMap,
				genDecl,
				localState,
				genericTypes,
				genericFuncs,
				workingInfo,
			);
			substituteTypesInAst(
				monoFuncDecl,
				typeSubstMap,
				enqueue,
				genericTypes,
				genericFuncs,
				workingInfo,
			);
			rebindNamedResults(monoFuncDecl);
			specializedFuncs.set(item.specializedName, monoFuncDecl);
			homeOf.set(monoFuncDecl, homeOf.get(genDecl));
		}
	}

	// 4. Rewrite all generic references across ASTs
	for (const p of progs) {
		for (const d of p?.decls ?? []) {
			const isGenericFunc =
				d.kind === "FuncDecl" && d.typeParams && d.typeParams.length > 0;
			const isGenericType =
				d.kind === "TypeDecl" && d.typeParams && d.typeParams.length > 0;
			const isGenericMethod =
				d.kind === "MethodDecl" &&
				(d.recvType?.typeArgs?.length > 0 ||
					d.recvType?.kind === "GenericTypeName" ||
					genericTypes.has(d.recvType?.name));

			if (!isGenericFunc && !isGenericType && !isGenericMethod) {
				rewriteGenericReferences(d, genericFuncs, genericTypes, workingInfo);
			}
		}
	}
	for (const fn of specializedFuncs.values()) {
		rewriteGenericReferences(fn, genericFuncs, genericTypes, workingInfo);
	}
	for (const t of specializedTypes.values()) {
		rewriteGenericReferences(t, genericFuncs, genericTypes, workingInfo);
	}
	for (const m of specializedMethods.values()) {
		rewriteGenericReferences(m, genericFuncs, genericTypes, workingInfo);
	}

	// 5. Update program declarations: remove generic templates, add specializations
	for (const p of progs) {
		p.decls = (p.decls ?? []).filter((d) => {
			if (d.kind === "FuncDecl" && d.typeParams && d.typeParams.length > 0)
				return false;
			if (d.kind === "TypeDecl" && d.typeParams && d.typeParams.length > 0)
				return false;
			if (
				d.kind === "MethodDecl" &&
				(d.recvType?.typeArgs?.length > 0 ||
					d.recvType?.kind === "GenericTypeName" ||
					genericTypes.has(d.recvType?.name))
			)
				return false;
			return true;
		});
	}

	const targetProg = progs[0];
	if (targetProg) {
		for (const group of [
			specializedTypes,
			specializedMethods,
			specializedFuncs,
		])
			for (const d of group.values())
				(homeOf.get(d) ?? targetProg).decls.push(d);
	}

	// 6. Typecheck the monomorphised program to annotate all concrete types
	const monoChecker = new TypeChecker();
	monoChecker.target = "wasm";
	// Linked packages share one scope, but a package's unexported values
	// (including a shadow of `append`) stay its own.
	monoChecker.globals = new PackageScope(monoChecker.universe);
	monoChecker.pkgName = targetProg?.pkg?.name ?? "main";
	// The programs were checked once already, where `//gofront:native` is
	// limited to the standard library; this pass only re-annotates them.
	monoChecker.nativesChecked = true;
	// Likewise the receivers of pointer methods: the first check decided which
	// are addressable, so a mangled instance name never reports one here.
	monoChecker.receiversChecked = true;
	// The duplicate type-switch case diagnostic is a first-pass check; here a
	// `case T:` resolves to the instance's type argument and can equal a
	// concrete case, which the first pass (with T still a type parameter) never
	// sees as a duplicate.
	monoChecker.dupCasesChecked = true;
	// Local types were uniquely named above and are pre-collected in pass 1 so
	// top-level specializations over them resolve in dependency order while
	// staying in their declaring package's scope.
	monoChecker.localTypesVisible = true;
	if (checker?.types) {
		// Linking must not write to the types the packages stored, so what the
		// programs declare (package-level and local) is collected afresh here.
		const declared = new Set(declaredTypeNames(progs));
		for (const [name, type] of checker.types.entries()) {
			if (monoChecker.types.has(name) || declared.has(name)) continue;
			monoChecker.types.set(name, type);
		}
	}

	// Any remaining same-named local types not yet disambiguated (e.g. identical
	// copies without generic uses) are handled here as well.
	renameLocalTypes(progs, new Set(), sharedLocalTypeNames(progs));

	// The re-check answers forwarder signatures from the fresh monoChecker's
	// `Info`; seed it here so both kinds answer.  `cloneWithRemap` copied
	// lowering's registrations of every forwarder into the working table, and
	// `cloneAstNode` registers the cloned ones there, so the walk seeds both
	// kinds from it; `forwarderTypes` (collected during cloning) seeds the
	// clones as well.
	for (const p of progs)
		for (const d of p?.decls ?? [])
			seedForwarders(d, workingInfo, monoChecker.info);
	for (const [copy, t] of forwarderTypes) monoChecker.info.setType(copy, t);

	// One pass over all programs: declarations of every linked package are
	// visible to the others (cross-package references are dequalified).
	monoChecker.checkAll(progs);
	nameInstances(monoChecker, typeInstances);

	return { programs: progs, checker: monoChecker };
}

// The names of function-local types that several declarations share and that
// mean the same type in each: the copies of a local type a generic body
// declares without using its type parameters.  They keep one name, which the
// generated `fmt` lookup also spells.  A type that differs between copies, or
// names one that does, is not shared and is renamed per copy.
function sharedLocalTypeNames(progs) {
	const apart = new Set();
	const shared = new Map();
	for (const [name, copies] of localTypeCopies(progs)) {
		if (copies.length < 2) continue;
		if (copies.every((c) => c.text === copies[0].text))
			shared.set(name, copies[0].refs);
		else apart.add(name);
	}
	// A type spelled with one that is renamed per copy differs between copies
	// once that name does.
	for (let moved = true; moved; ) {
		moved = false;
		for (const [name, refs] of shared) {
			if (![...apart].some((o) => refs.has(o))) continue;
			shared.delete(name);
			apart.add(name);
			moved = true;
		}
	}
	return new Set(shared.keys());
}

// Name -> the source text of every function-local declaration of that name,
// and the type names that declaration refers to.  Only type references count:
// a field, method or parameter spelled like a type is not one.
function localTypeCopies(progs) {
	const bare = (k, v) => (k.startsWith("_") ? undefined : v);
	const refsOf = (node, refs = new Set()) => {
		if (!node || typeof node !== "object") return refs;
		if (Array.isArray(node)) {
			for (const n of node) refsOf(n, refs);
			return refs;
		}
		if (TYPE_REF_KINDS.has(node.kind) && typeof node.name === "string")
			refs.add(node.name);
		forEachChild(node, (c) => refsOf(c, refs));
		return refs;
	};
	const copies = new Map();
	const visit = (node, top) => {
		if (!node || typeof node !== "object") return;
		if (Array.isArray(node)) {
			for (const n of node) visit(n, top);
			return;
		}
		if (node.kind === "TypeDecl" && !top) {
			const list = copies.get(node.name) ?? [];
			list.push({ text: JSON.stringify(node, bare), refs: refsOf(node) });
			copies.set(node.name, list);
		}
		forEachChild(node, (c) => visit(c, false));
	};
	for (const p of progs)
		for (const d of p.decls ?? []) visit(d, d.kind === "TypeDecl");
	return copies;
}

// Records Go's spelling of each generic instance (`Box[int]`) on its
// monomorphised type, which is named `Box$int`; `%T` prints the spelling, and
// `_instanceKey` keeps the unqualified form the JS facade caller passes.
function nameInstances(checker, instances) {
	const spell = (qualifyNames) => {
		const map = {
			has: (name) => instances.has(name),
			get: (name) => {
				const { genericName, typeArgs } = instances.get(name);
				return `${genericName}[${typeArgs.map((a) => goTypeName(a, map, qualifyNames)).join(",")}]`;
			},
		};
		return map;
	};
	const qualified = spell(true);
	const unqualified = spell(false);
	for (const name of instances.keys()) {
		const type = checker.types.get(name);
		if (type) {
			type._goName = qualified.get(name);
			type._instanceKey = unqualified.get(name);
		}
	}
}

const LOCAL_TYPE_NAME_KINDS = new Set([
	"named",
	"TypeName",
	"struct",
	"interface",
	"GenericTypeName",
]);

const TYPE_CHILD_KEYS = [
	"elem",
	"base",
	"key",
	"value",
	"params",
	"returns",
	"returnType",
	"types",
	"typeArgs",
	"fields",
	"_structFields",
	"methods",
	"type",
];

function localTypesReferenced(
	t,
	localTypes,
	out = new Set(),
	seen = new Set(),
) {
	if (!t || typeof t !== "object" || seen.has(t)) return out;
	seen.add(t);
	if (Array.isArray(t)) {
		for (const item of t) localTypesReferenced(item, localTypes, out, seen);
		return out;
	}
	if (
		typeof t.name === "string" &&
		LOCAL_TYPE_NAME_KINDS.has(t.kind) &&
		localTypes.has(t.name)
	) {
		out.add(t.name);
	}
	if (t instanceof Map) {
		for (const v of t.values()) localTypesReferenced(v, localTypes, out, seen);
		return out;
	}
	for (const key of TYPE_CHILD_KEYS) {
		if (t[key] !== undefined) {
			localTypesReferenced(t[key], localTypes, out, seen);
		}
	}
	return out;
}

function createLocalTypeState(progs) {
	const topLevelNames = new Set();
	for (const p of progs) {
		for (const d of p?.decls ?? []) {
			if (d.kind === "TypeDecl" || d.kind === "FuncDecl") {
				topLevelNames.add(d.name);
			} else if (d.kind === "VarDecl" || d.kind === "ConstDecl") {
				for (const spec of d.decls ?? [])
					for (const n of spec.names ?? []) topLevelNames.add(n);
			}
		}
	}
	const taken = new Set([
		...declaredTypeNames(progs),
		...valueNamesIn(progs),
		...topLevelNames,
	]);
	return {
		topLevelNames,
		taken,
		localDefs: new Map(), // name -> { origin, sig }
		localTypeNames: new Set(),
	};
}

function stmtDeclaredValues(stmt) {
	if (!stmt || typeof stmt !== "object") return [];
	if (stmt.kind === "DefineStmt")
		return (stmt.lhs ?? [])
			.filter((l) => l?.kind === "Ident")
			.map((l) => l.name);
	if (stmt.kind === "VarDecl" || stmt.kind === "ConstDecl")
		return (stmt.decls ?? []).flatMap((s) => s.names ?? []);
	return [];
}

function renameTypeArray(arr, renames, seen) {
	let changed = false;
	const out = arr.map((item) => {
		const next = renameTypeObj(item, renames, seen);
		if (next !== item) changed = true;
		return next;
	});
	return changed ? out : arr;
}

function renameTypeMap(map, renames, seen) {
	let changed = false;
	const out = new Map();
	for (const [k, v] of map) {
		const next = renameTypeObj(v, renames, seen);
		if (next !== v) changed = true;
		out.set(k, next);
	}
	return changed ? out : map;
}

function renameTypeChildren(t, copy, renames, seen) {
	let changed = false;
	for (const key of TYPE_CHILD_KEYS) {
		if (t[key] === undefined) continue;
		const next = renameTypeObj(t[key], renames, seen);
		if (next !== t[key]) {
			copy[key] = next;
			changed = true;
		}
	}
	return changed;
}

function renameTypeObj(t, renames, seen = new Map()) {
	if (!t || typeof t !== "object") return t;
	if (seen.has(t)) return seen.get(t);
	if (Array.isArray(t)) return renameTypeArray(t, renames, seen);
	if (t instanceof Map) return renameTypeMap(t, renames, seen);
	const renameSelf =
		typeof t.name === "string" &&
		LOCAL_TYPE_NAME_KINDS.has(t.kind) &&
		renames.has(t.name);
	const copy = { ...t };
	seen.set(t, copy);
	if (renameSelf) copy.name = renames.get(t.name);
	const changed = renameTypeChildren(t, copy, renames, seen) || renameSelf;
	if (!changed) {
		seen.set(t, t);
		return t;
	}
	return copy;
}

function localTypeSig(
	decl,
	typeSubstMap,
	genericTypes,
	genericFuncs,
	workingInfo = null,
) {
	const bare = (k, v) => (k.startsWith("_") ? undefined : v);
	let type = cloneAst(decl.type, new Set(), workingInfo);
	if (typeSubstMap && typeSubstMap.size > 0) {
		const subst = withoutKey(typeSubstMap, decl.name);
		if (subst.size > 0) {
			type = substituteTypesInAst(
				type,
				subst,
				null,
				genericTypes,
				genericFuncs,
				workingInfo,
			);
		}
	}
	return JSON.stringify({ isAlias: !!decl.isAlias, type }, bare);
}

function withoutKey(map, key) {
	if (!map.has(key)) return map;
	const copy = new Map(map);
	copy.delete(key);
	return copy;
}

function addValues(values, names) {
	return names.length === 0 ? values : new Set([...values, ...names]);
}

function declParamValues(node) {
	const names = [];
	for (const p of node.params ?? []) if (p.name) names.push(p.name);
	if (node.recvName) names.push(node.recvName);
	for (const r of node.returnType?._namedReturns ?? [])
		if (r.name) names.push(r.name);
	return names;
}

function renameNodeInPlace(node, renames, values, workingInfo = null) {
	if (renames.size === 0) return;
	const ta = workingInfo?.typeArgsOf(node);
	if (ta)
		workingInfo.setTypeArgs(
			node,
			ta.map((t) => renameTypeObj(t, renames)),
		);
	const isTypeIdent =
		node.kind === "TypeName" ||
		node.kind === "GenericTypeName" ||
		(node.kind === "Ident" && !values.has(node.name));
	if (isTypeIdent && renames.has(node.name)) {
		node._written ??= node.name;
		node.name = renames.get(node.name);
	}
}

function walkScopedHeader(node, renames, values, visit) {
	visit(node.init, renames, values);
	const inner = addValues(values, stmtDeclaredValues(node.init));
	forEachChild(node, (c) => {
		if (c !== node.init) visit(c, renames, inner);
	});
}

function walkTypeSwitchRenames(node, renames, values, visit) {
	visit(node.init, renames, values);
	const hdr = addValues(values, stmtDeclaredValues(node.init));
	const inner = node.assign ? addValues(hdr, [node.assign]) : hdr;
	visit(node.expr, renames, hdr);
	for (const c of node.cases ?? []) {
		visit(c.types, renames, hdr);
		visit(c.stmts, renames, inner);
	}
}

const LOCAL_RENAME_SCOPED = {
	FuncLit: (node, renames, values, visit) => {
		const inner = addValues(values, declParamValues(node));
		forEachChild(node, (c) =>
			visit(c, renames, c === node.body ? inner : values),
		);
	},
	DefineStmt: (node, renames, values, visit) =>
		visit(node.rhs, renames, values),
	IfStmt: walkScopedHeader,
	ForStmt: walkScopedHeader,
	SwitchStmt: walkScopedHeader,
	TypeSwitchStmt: walkTypeSwitchRenames,
};

function visitLocalRenameNode(node, renames, values, ctx) {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		visitLocalRenameStmts(node, renames, values, ctx);
		return;
	}
	const visit = (c, r, v) => visitLocalRenameNode(c, r, v, ctx);
	const scoped = LOCAL_RENAME_SCOPED[node.kind];
	if (scoped) {
		scoped(node, renames, values, visit);
		return;
	}
	renameNodeInPlace(node, renames, values, ctx.workingInfo);
	forEachChild(node, (c) => {
		const skipFieldKey =
			node.kind === "KeyValueExpr" && c === node.key && c.kind === "Ident";
		if (!skipFieldKey) visit(c, renames, values);
	});
}

function shouldRenameLocalType(oldName, sig, slot, stmts, idx, values, ctx) {
	const { state, typeSubstMap, origin } = ctx;
	if (
		state.topLevelNames.has(oldName) ||
		typeSubstMap?.has(oldName) ||
		values.has(oldName)
	)
		return true;
	const laterValue = stmts.some(
		(o, j) => j > idx && stmtDeclaredValues(o).includes(oldName),
	);
	if (laterValue) return true;
	const prev = state.localDefs.get(oldName);
	return (
		prev != null &&
		(prev.origin !== origin || prev.slot !== slot || prev.sig !== sig)
	);
}

function processLocalTypeDecl(s, stmts, idx, curRenames, curValues, ctx) {
	const { state, typeSubstMap, origin, genericTypes, genericFuncs } = ctx;
	const slot = ctx.declIndex++;
	const oldName = s.name;
	const outerRenames = withoutKey(curRenames, oldName);
	if (outerRenames.size > 0)
		visitLocalRenameNode(s.type, outerRenames, curValues, ctx);
	const sig = localTypeSig(s, typeSubstMap, genericTypes, genericFuncs);
	if (shouldRenameLocalType(oldName, sig, slot, stmts, idx, curValues, ctx)) {
		const newName = freshLocalName(oldName, state.taken);
		s.name = newName;
		state.localDefs.set(newName, { origin, slot, sig });
		state.localTypeNames.add(newName);
		visitLocalRenameNode(s.type, new Map([[oldName, newName]]), curValues, ctx);
		return new Map(curRenames).set(oldName, newName);
	}
	if (!state.localDefs.has(oldName))
		state.localDefs.set(oldName, { origin, slot, sig });
	state.localTypeNames.add(oldName);
	return withoutKey(curRenames, oldName);
}

function visitLocalRenameStmts(stmts, renames, values, ctx) {
	let curRenames = renames;
	let curValues = values;
	for (let i = 0; i < stmts.length; i++) {
		const s = stmts[i];
		if (s?.kind === "TypeDecl") {
			curRenames = processLocalTypeDecl(
				s,
				stmts,
				i,
				curRenames,
				curValues,
				ctx,
			);
			continue;
		}
		visitLocalRenameNode(s, curRenames, curValues, ctx);
		const added = stmtDeclaredValues(s);
		if (added.length > 0) curValues = addValues(curValues, added);
	}
}

// Renames function-local `TypeDecl`s that collide with top-level declarations,
// type parameters, shadowing values, or another specialization's differing
// local type, updating both AST references and the working table's type
// arguments before generic usages are enqueued.
function disambiguateLocalTypes(
	decl,
	typeSubstMap,
	origin,
	state,
	genericTypes,
	genericFuncs,
	workingInfo = null,
) {
	const ctx = {
		state,
		typeSubstMap,
		origin,
		genericTypes,
		genericFuncs,
		workingInfo,
		declIndex: 0,
	};
	const initValues = new Set(declParamValues(decl));
	if (decl.body) visitLocalRenameNode(decl.body, new Map(), initValues, ctx);
	else
		forEachChild(decl, (c) =>
			visitLocalRenameNode(c, new Map(), initValues, ctx),
		);
}
