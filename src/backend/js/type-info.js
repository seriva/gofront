// src/backend/js/type-info.js
// Run-time type information for erased generics.  A generic function (or the
// instance of a generic type) receives one zero-value factory per type
// parameter; when its body needs to know the instantiated type (type
// assertions to a type parameter, conversions to it, `==` on it, building an
// instance of another generic type from it) the factory also carries the
// type's kind, identity and a type test (see `__ti` in HELPER_GENERICS).

import { forEachChild } from "../../lower/index.js";
import {
	displayTypeName,
	embeddedFieldName,
	isAny,
	isComplex64,
	isTypedArraySlice,
	ownStructFields,
	typedArrayConstructorForElem,
	typeStr,
} from "../../typechecker/types.js";
import { goTypeName, quoteTag } from "../shared/fmt-types.js";
import { isGenericComposite, mentionsTypeParam } from "./expressions.js";
import { jsMemberName } from "./names.js";

// The one spelling of a predeclared type that has several.
const BASIC_KEY_NAMES = { byte: "uint8", rune: "int32", any: "interface {}" };

// An unnamed complex64 (a defined one is boxed as its class).
const isPlainComplex64 = (t) => t?.kind === "basic" && isComplex64(t);

// The type node kind an assertion to a type of each composite kind has.
const ASSERT_NODE_KINDS = {
	pointer: "PointerType",
	struct: "StructType",
	func: "FuncType",
	array: "ArrayType",
	slice: "SliceType",
	map: "MapType",
};

// Whether `t` is, or is a slice, array, map or pointer of, a `.d.ts` type.
function mentionsNamespace(t, depth = 0) {
	if (!t || depth > 8) return false;
	if (t.kind === "namespace") return true;
	return [t.base, t.elem, t.key, t.value].some(
		(x) => x && mentionsNamespace(x, depth + 1),
	);
}

// True when type node `node` names one of the type parameters `names`.
function typeNodeMentions(node, names) {
	if (Array.isArray(node)) return node.some((n) => typeNodeMentions(n, names));
	if (!node || typeof node !== "object") return false;
	if (
		(node.kind === "TypeName" || node.kind === "Ident") &&
		names.has(node.name)
	)
		return true;
	let found = false;
	forEachChild(node, (c) => {
		if (!found && typeNodeMentions(c, names)) found = true;
	});
	return found;
}

const TYPE_INFO_BUILTINS = new Set(["clear", "len", "cap"]);

const isTypeParamOrPtr = (t, names) =>
	(t?.kind === "typeParam" && names.has(t.name)) ||
	(t?.kind === "pointer" &&
		(t.base?.kind === "typeParam"
			? names.has(t.base.name)
			: mentionsTypeParam(t.base)));

export const typeInfoGenMethods = {
	// Whether the body of generic `decl` (a function or method declaration)
	// needs the instantiated types of `names`.
	_declNeedsTypeInfo(decl, names) {
		this._typeInfoMemo ??= new Map();
		this._typeInfoActive ??= new Set();
		if (this._typeInfoMemo.has(decl)) return this._typeInfoMemo.get(decl);
		if (this._typeInfoActive.has(decl)) {
			this._typeInfoCycle = true; // answer depends on an unfinished scan
			return false;
		}
		const outer = this._typeInfoCycle;
		this._typeInfoCycle = false;
		this._typeInfoActive.add(decl);
		const result = this._scanTypeInfoUse(decl.body, new Set(names));
		this._typeInfoActive.delete(decl);
		// A false that leaned on an in-progress scan is provisional: only cache
		// it once no scan is in progress, otherwise a mutually recursive
		// function would keep a stale answer.
		if (result || !this._typeInfoCycle || this._typeInfoActive.size === 0)
			this._typeInfoMemo.set(decl, result);
		this._typeInfoCycle = outer || this._typeInfoCycle;
		return result;
	},

	_scanTypeInfoUse(node, names) {
		if (Array.isArray(node))
			return node.some((n) => this._scanTypeInfoUse(n, names));
		if (!node || typeof node !== "object") return false;
		if (this._nodeUsesTypeInfo(node, names)) return true;
		let found = false;
		forEachChild(node, (c) => {
			if (!found && this._scanTypeInfoUse(c, names)) found = true;
		});
		return found;
	},

	// `x.M(...)` where x has a type parameter type: a raw value of a named
	// non-struct type argument must be boxed to reach its methods.
	_isTypeParamMethodCall(call, names) {
		const t = this._typeOf(call.func?.expr);
		return (
			call.func?.kind === "SelectorExpr" &&
			!this.info?.isMethodExpr(this._infoNode(call.func)) &&
			t?.kind === "typeParam" &&
			(!names || names.has(t.name))
		);
	},

	_isTypeParamMethodExpr(node, names) {
		const rt = this.info?.methodExprRecvOf(this._infoNode(node));
		return (
			this.info?.isMethodExpr(this._infoNode(node)) &&
			rt?.kind === "typeParam" &&
			names.has(rt.name)
		);
	},

	_isTypeParamMethodValue(node, names) {
		const t = this._typeOf(node.expr);
		return (
			this.info?.isMethodValue(this._infoNode(node)) &&
			!this._nodeFlag("callee", node) &&
			t?.kind === "typeParam" &&
			names.has(t.name)
		);
	},

	_nodeUsesTypeInfo(node, names) {
		if (node._ifaceKeyDyn && names.has(node._ifaceKeyParam)) return true;
		// A map, slice, array, func, pointer to non-typeParam, or defined generic
		// func entering an interface is tagged by its instantiated type.
		if (
			isGenericComposite(node._ifaceSrc) ||
			this._isGenericTaggedFunc(node._ifaceSrc)
		)
			return true;
		if (isTypeParamOrPtr(node._ifaceSrc, names)) return true;
		return (
			this._stmtUsesTypeInfo(node, names) ?? this._kindUsesTypeInfo(node, names)
		);
	},

	_stmtUsesTypeInfo(node, names) {
		switch (node.kind) {
			case "TypeSwitchStmt":
				return node.cases.some((c) => typeNodeMentions(c.types, names));
			case "SwitchStmt":
				return (
					isTypeParamOrPtr(this._typeOf(node.tag), names) ||
					(Boolean(node.tag) &&
						node.cases.some((c) =>
							c.list?.some((e) => isTypeParamOrPtr(this._typeOf(e), names)),
						))
				);
			case "AssignStmt":
				return (
					node.op !== "=" &&
					this._typeOf(node.lhs?.[0])?.kind === "typeParam" &&
					names.has(this._typeOf(node.lhs[0]).name)
				);
			case "IncDecStmt":
				return (
					this._typeOf(node.expr)?.kind === "typeParam" &&
					names.has(this._typeOf(node.expr).name)
				);
			default:
				return null;
		}
	},

	_kindUsesTypeInfo(node, names) {
		switch (node.kind) {
			case "TypeAssertExpr":
				return typeNodeMentions(node.type, names);
			case "TypeConversion":
				return typeNodeMentions(node.targetType, names);
			case "UnaryExpr":
				return (
					node.op === "^" &&
					this._typeOf(node)?.kind === "typeParam" &&
					names.has(this._typeOf(node).name)
				);
			case "BinaryExpr":
				return (
					((node.op === "==" || node.op === "!=") &&
						(isTypeParamOrPtr(this._typeOf(node.left), names) ||
							isTypeParamOrPtr(this._typeOf(node.right), names))) ||
					(this._typeOf(node)?.kind === "typeParam" &&
						names.has(this._typeOf(node).name))
				);
			case "CallExpr":
				return this._callUsesTypeInfo(node, names);
			case "SelectorExpr":
				return (
					this._isTypeParamMethodExpr(node, names) ||
					this._isTypeParamMethodValue(node, names)
				);
			case "InstantiationExpr":
				return this._instantiationUsesTypeInfo(node);
			case "CompositeLit":
			case "GenericTypeName":
				return this._typeArgsMention(node);
			default:
				return false;
		}
	},

	// Whether a composite literal or generic type name's type arguments mention
	// one of the type parameters `names`: its instantiated type tags the value.
	_typeArgsMention(node) {
		const args = this._typeArgsOf(node) ?? this._typeOf(node)?.typeArgs;
		return Array.isArray(args) && args.some((t) => mentionsTypeParam(t));
	},

	_instantiationUsesTypeInfo(site) {
		const generic = this.info?.genericFnTypeOf(this._infoNode(site));
		return (
			Boolean(generic) &&
			Boolean(this._typeArgsOf(site)?.some((t) => mentionsTypeParam(t))) &&
			this._genericFnNeedsTypeInfo(generic)
		);
	},

	_callUsesTypeInfo(call, names) {
		if (this._isTypeParamMethodCall(call, names)) return true;
		if (
			TYPE_INFO_BUILTINS.has(this.info?.builtinNameOf(this._infoNode(call))) &&
			this._typeOf(call.args[0])?.kind === "typeParam" &&
			names.has(this._typeOf(call.args[0]).name)
		)
			return true;
		// A conversion to a generic instance such as `W[T](s)` tags the result
		// with its instantiation, as a composite literal does.
		if (this.info?.isTypeConversion(this._infoNode(call))) {
			const target = this.info?.conversionTargetTypeOf(this._infoNode(call));
			return (
				target?.kind === "typeParam" ||
				(target?.kind === "named" &&
					Boolean(target.typeArgs?.some((t) => mentionsTypeParam(t))))
			);
		}
		// A fmt operand of a type parameter type is formatted by its instantiated
		// type (a Stringer type argument), see _fmtArgJs.
		if (
			call.func?.kind === "SelectorExpr" &&
			call.func.expr?.name === "fmt" &&
			call.args.some((a) => this._typeOf(a)?.kind === "typeParam")
		)
			return true;
		return this._instantiationUsesTypeInfo(
			this.info?.genericFnTypeOf(this._infoNode(call)) ? call : call.func,
		);
	},

	// Whether the checked copy of stdlib function `decl` (the template carries
	// no marks, see `_checked`) indexes a map by a key typed by one of `names`:
	// it needs the instantiated key type (`__ikt`).
	_declKeysByTypeParam(decl, names) {
		const checked = decl?._checked?.();
		if (!checked || checked === decl) return false;
		const walk = (n) => {
			if (Array.isArray(n)) return n.some(walk);
			if (!n || typeof n !== "object") return false;
			if (n._ifaceKeyDyn && names.has(n._ifaceKeyParam)) return true;
			let found = false;
			forEachChild(n, (c) => {
				found = found || walk(c);
			});
			return found;
		};
		return walk(checked.body);
	},

	// Whether callers of generic function `generic` pass type information.
	_genericFnNeedsTypeInfo(generic) {
		const decl = generic?.declNode;
		if (!decl) return false;
		const names = (decl.typeParams ?? []).map((tp) => tp.name);
		return (
			this._declNeedsTypeInfo(decl, names) ||
			this._declKeysByTypeParam(decl, new Set(names))
		);
	},

	// Whether instances of generic type `named` carry type information: any
	// of its methods needs it.
	_genericTypeNeedsTypeInfo(named) {
		const generic = named?._generic;
		if (!generic?.methods) return false;
		for (const m of generic.methods.values())
			if (
				m?._decl &&
				this._declNeedsTypeInfo(m._decl, this._receiverTypeParamNames(m._decl))
			)
				return true;
		return false;
	},

	// The factory a generic callee receives for type argument `t`, carrying
	// the type's kind, identity and type test.
	_typeInfoFactory(t) {
		if (t?.kind === "typeParam") {
			const bound = this._typeParamZeroFactory(t.name);
			if (bound) return bound;
		}
		this.useHelper("generics");
		const base = this.zeroFactoryFor(t);
		const u = this._underlyingOf(t);
		let k = "";
		if (isAny(u) || u?.kind === "interface") k = "iface";
		else if (u?.kind === "basic") k = u.name;
		else if (u?.kind === "pointer") k = "ptr";
		// A `.d.ts` object keys a map by identity, as a pointer does.
		else if (u?.kind === "namespace" && u._dtsType) k = "obj";
		else if (u?.kind === "slice") {
			const elem = u.elem?.kind === "basic" ? u.elem.name : null;
			if (elem === "byte" || elem === "uint8") k = "[]byte";
			else if (elem === "rune" || elem === "int32") k = "[]rune";
		}
		const check = this._typeCheckForType(t, "__v");
		const is = check ? `(__v) => ${check}` : "null";
		const unbox = this._boxesInInterface(t) ? "true" : "false";
		const box = this._ifaceKeyBox(t) ?? this._ptrMethodBox(t);
		const fmtBox = this._fmtBoxFor(t);
		const ez = u?.kind === "slice" ? this.zeroFactoryFor(u.elem) : null;
		const al = this._arrayLenOf(t);
		const ptrBox = this._ptrBoxFor(t);
		const tail = this._typeInfoTail(t, box, fmtBox, ez, al, ptrBox);
		return `__ti(${base}, ${JSON.stringify(k)}, ${JSON.stringify(typeStr(t))}, ${is}, ${unbox}${tail})`;
	},

	// A function boxing `*t` into an interface (used by `__pbs` when `*T` enters `any`).
	_ptrBoxFor(t) {
		if (!t || t.kind === "typeParam") return null;
		const ptrT = { kind: "pointer", base: t };
		const box = this._ptrMethodBox(ptrT) ?? this._fmtBoxFor(ptrT);
		if (box) return box;
		const dyn = this._dynTypeKeyExpr(ptrT);
		if (!dyn) return null;
		this.useHelper("ifaceBox");
		return `(__v) => __ity(__v, ${dyn}, true)`;
	},

	// Fixed length of an array or pointer-to-array type `t` (for generic
	// `len`/`cap` on a type parameter), or null when `t` is neither.
	_arrayLenOf(t) {
		const u = this._underlyingOf(t);
		const arr = u?.kind === "pointer" ? this._underlyingOf(u.base) : u;
		if (arr?.kind !== "array") return null;
		const size = arr.size?.value ?? arr.size;
		return typeof size === "number" ? size : null;
	},

	// The optional trailing arguments of `__ti` (`b`, `fb`, `nm`, `ez`, `al`, `pb`).
	// `nm` is included whenever `_dynTypeName(t)` differs from `typeStr(t)` (e.g.
	// variadic funcs, `interface {}`, local `__L<n>` types, `$$` package
	// names) or when `t` mentions an enclosing type parameter, so `__tnm`
	// matches static `_dynTypeName` tags.
	_typeInfoTail(t, box, fmtBox, ez, al, ptrBox) {
		const opts = [
			box,
			fmtBox,
			this._typeInfoNameExpr(t),
			ez,
			al != null ? String(al) : null,
			ptrBox,
		];
		while (opts.length > 0 && opts[opts.length - 1] == null) opts.pop();
		return opts.length > 0
			? `, ${opts.map((x) => x ?? "null").join(", ")}`
			: "";
	},

	_typeInfoNameExpr(t) {
		if (!t) return null;
		if (mentionsTypeParam(t)) return this._dynTypeKeyExpr(t);
		const nm = this._dynTypeName(t);
		return nm !== typeStr(t) ? JSON.stringify(nm) : null;
	},

	// How `__ik` tells the dynamic type of an interface map key apart where
	// the JS value cannot: the numeric type name for types sharing a JS
	// representation with `int`/`float64`/`int64`, `!type` for types Go cannot hash.
	_ifaceKeyTag(t) {
		if (!t || mentionsTypeParam(t)) return null;
		if (t.kind === "named") {
			// A defined slice, map or func type: a literal of it carries no tag.
			const u = this._underlyingOf(t)?.kind;
			return u === "slice" || u === "map" || u === "func"
				? `!${goTypeName(t)}`
				: null;
		}
		if (t.kind === "slice" || t.kind === "map" || t.kind === "func")
			return `!${this._dynTypeName(t)}`;
		if (t.kind !== "basic") return null;
		const name = this._dynTypeName(t);
		if (["int", "float64", "int64", "string", "bool"].includes(name))
			return null;
		return /^(u?int\d*|uintptr|float32)$/.test(name) ? name : null;
	},

	// A function boxing a plain value of named basic type `t`, as converting
	// it to an interface does; null when `t` is not boxed.
	_ifaceKeyBox(t) {
		if (!this._boxesInInterface(t) || t?.kind !== "named") return null;
		return `(__v) => ${this._genNamedIfaceBox("__v", t, false)}`;
	},

	// A function boxing a pointer to a named non-struct type with methods, as
	// converting it to an interface does; null for any other type.
	_ptrMethodBox(t) {
		if (t?.kind !== "pointer" || !this._boxesInInterface(t)) return null;
		return `(__v) => ${this._genNamedIfaceBox("__v", t.base, true)}`;
	},

	// A function giving a plain value of type `t` the type information fmt
	// needs once it is an `any` operand; null when it needs none.
	_fmtBoxFor(t) {
		const base = this._fmtBoxBase(t);
		// An unnamed slice, map or pointer also carries its type tag, as
		// converting it to an `any` gives it, so a type switch tells it apart.
		const tag = this._dynTypeTag(t);
		if (!tag) return base;
		return `(__v) => ${this._ityCall(base ? `(${base})(__v)` : "__v", JSON.stringify(tag), t)}`;
	},

	_fmtBoxBase(t) {
		if (!t || t.kind === "typeParam") return null;
		const fnTag = this._taggedFuncTagExpr(t);
		if (fnTag) {
			this.useHelper("ifaceBox");
			return `(__v) => __tfn(__v, ${fnTag}, true)`;
		}
		const nilBox = this._structPtrNil("__ifp(__v)", t);
		if (nilBox) {
			this.useHelper("ifaceBox");
			return `(__v) => ${nilBox}`;
		}
		if (mentionsTypeParam(t)) return null;
		if (this._ifaceKeyBox(t)) return null; // boxed by the key box already
		const u = this._underlyingOf(t);
		if (t.kind === "pointer" && this._underlyingOf(t.base)?.kind === "struct") {
			this.useHelper("ifaceBox");
			return "(__v) => __ifp(__v)";
		}
		// A struct value is marked as a value, so a pointer boxed earlier by the
		// same generic code does not make it read as `*T`.
		if (u?.kind === "struct" && t.kind !== "pointer") {
			this.useHelper("ifaceBox");
			return "(__v) => __ifv(__v)";
		}
		if (u?.kind === "map") {
			this.useHelper("ifaceBox");
			return "(__v) => __ifm(__v)";
		}
		if (u?.kind === "slice") return "(__v) => (__v ?? [])";
		return null;
	},

	// The call tagging the value `js` with the type tag `tag` (JS source) as
	// it enters an interface from static type `t`.
	_ityCall(js, tag, t) {
		this.useHelper("ifaceBox");
		// A `.d.ts` object is tagged in a side table, never on the object, and
		// so is a frozen slice or map of them.
		if (mentionsNamespace(t)) this.useHelper("hostBox");
		if (t?.kind === "namespace") return `__ityh(${js}, ${tag})`;
		// A complex value is a shared immutable object: the box that carries
		// the tag is a copy, so another box of the same object keeps its type.
		if (isPlainComplex64(t)) js = `{ ...${js} }`;
		const ptrDesc = this._arrayAnonPtrDescExpr(t);
		if (ptrDesc) {
			this.useHelper("ifap");
			return `__ifap(__ity(${js}, ${tag}), ${ptrDesc})`;
		}
		return `__ity(${js}, ${tag}${this._dynTagFlags(t)})`;
	},

	// Extra `__ity` arguments: `, true` marks a pointer or an array of
	// pointers, `, false, true` a defined slice type, and `, false, false,
	// true` a defined func type.
	_dynTagFlags(t) {
		if (t?.kind === "pointer") return ", true";
		const arrPtr = this._arrayPtrFlagExpr(t);
		if (arrPtr) return `, ${arrPtr}`;
		if (this._isNamedComposite(t) && this._underlyingOf(t)?.kind === "slice")
			return ", false, true";
		if (
			t?.kind === "named" &&
			this._underlyingOf(t)?.kind === "func" &&
			!this._namedBoxInfo(t)
		)
			return ", false, false, true";
		return "";
	},

	// JS expression for `__ity`'s `ptr` flag on an array type: `"true"` when its
	// leaf elements are pointers, or `$z_T?.k === "ptr"` when its leaf is a type
	// parameter.
	_arrayPtrFlagExpr(t) {
		let u = this._underlyingOf(t);
		if (u?.kind !== "array") return null;
		for (let i = 0; i < 16 && u?.kind === "array"; i++)
			u = this._underlyingOf(u.elem);
		if (u?.kind === "pointer") return "true";
		if (u?.kind === "typeParam") {
			const f = this._typeParamZeroFactory(u.name);
			return f ? `${f}?.k === "ptr"` : null;
		}
		return null;
	},

	// Recursive pointer-field descriptor for an array whose leaf elements are
	// anonymous structs holding pointer or type-parameter fields, or null.
	_arrayAnonPtrDescExpr(t) {
		let u = this._underlyingOf(t);
		if (u?.kind !== "array") return null;
		let depth = 0;
		for (; depth < 16 && u?.kind === "array"; depth++)
			u = this._underlyingOf(u.elem);
		if (u?.kind !== "struct") return null;
		let desc = this._anonStructPtrDescExpr(u, 0);
		if (!desc) return null;
		for (let i = 0; i < depth; i++) desc = `[${desc}]`;
		return desc;
	},

	_anonStructPtrDescExpr(t, depth) {
		if (depth > 8 || !t) return null;
		const u = this._underlyingOf(t);
		if (!u) return null;
		if (u.kind === "pointer") return "1";
		if (u.kind === "typeParam") {
			const f = this._typeParamZeroFactory(u.name);
			return f ? `(${f}?.k === "ptr" ? 1 : 0)` : null;
		}
		if (u.kind === "array") {
			const inner = this._anonStructPtrDescExpr(u.elem, depth + 1);
			return inner ? `[${inner}]` : null;
		}
		if (
			u.kind === "struct" &&
			!this._structClassName(t) &&
			!this._structClassName(u) &&
			u.fields instanceof Map
		) {
			const entries = [];
			for (const [name, ft] of ownStructFields(u)) {
				const d = this._anonStructPtrDescExpr(ft, depth + 1);
				if (d) entries.push(`${JSON.stringify(jsMemberName(name))}: ${d}`);
			}
			return entries.length > 0 ? `{ ${entries.join(", ")} }` : null;
		}
		return null;
	},

	// JS expression for the run-time type tag of a map, slice, array, func or
	// defined generic func type `t` that mentions type parameters, built from
	// their type information (see `__ti`); null when some part cannot be spelled.
	_dynTypeKeyExpr(t) {
		const part = (x) => {
			if (!mentionsTypeParam(x)) return JSON.stringify(this._dynTypeName(x));
			switch (x.kind) {
				case "typeParam": {
					const f = this._typeParamZeroFactory(x.name);
					return f ? `__tnm(${f})` : null;
				}
				case "named":
					return this._genericNamedTag(x, part);
				case "slice": {
					const e = part(x.elem);
					return e && `"[]" + ${e}`;
				}
				case "array": {
					const e = part(x.elem);
					return e && `"[${x.size?.value ?? x.size ?? "..."}]" + ${e}`;
				}
				case "pointer": {
					const e = part(x.base);
					return e && `"*" + ${e}`;
				}
				case "map": {
					const k = part(x.key);
					const v = part(x.value);
					return k && v && `"map[" + ${k} + "]" + ${v}`;
				}
				case "func":
					return this._genericFuncTag(x, part);
				case "struct":
					return x.name ? null : this._genericStructTag(x, part);
				case "interface":
					return x.name ? null : this._genericIfaceTag(x, part);
				default:
					return null;
			}
		};
		return part(t);
	},

	// A defined func type whose values carry their name (and instantiation
	// arguments) as a run-time tag (one with methods is boxed as a class instead).
	_isTaggedFuncType(t) {
		return (
			t?.kind === "named" &&
			!mentionsTypeParam(t) &&
			this._underlyingOf(t)?.kind === "func" &&
			!this._namedBoxInfo(t)
		);
	},

	// An instantiated generic defined func type that still mentions a type
	// parameter (tagged at run time from its type-info factories).
	_isGenericTaggedFunc(t) {
		return (
			t?.kind === "named" &&
			mentionsTypeParam(t) &&
			this._underlyingOf(t)?.kind === "func" &&
			!this._namedBoxInfo(t)
		);
	},

	// Run-time `__t` tag string for a concrete defined func type `t`.
	_taggedFuncTag(t) {
		if (!t?.typeArgs?.length) return t.name;
		return `${t.name}[${t.typeArgs.map((a) => this._dynTypeName(a)).join(", ")}]`;
	},

	// JS expression for the run-time `__t` tag of defined func type `t`, or null.
	_taggedFuncTagExpr(t) {
		if (this._isTaggedFuncType(t))
			return JSON.stringify(this._taggedFuncTag(t));
		if (this._isGenericTaggedFunc(t)) return this._dynTypeKeyExpr(t);
		return null;
	},

	// The run-time type tag of an unnamed slice, map or non-struct pointer
	// entering an interface, or null when the value needs none.  The tag lets
	// assertions and type switches tell `[]int32` from `[]uint8`, `*int` from
	// `*string`, and a nil `*int` from the nil interface.
	_dynTypeTag(t) {
		if (!t || mentionsTypeParam(t)) return null;
		if (t.kind === "namespace") return goTypeName(t);
		if (isPlainComplex64(t)) return "complex64";
		if (
			t.kind === "slice" ||
			t.kind === "map" ||
			t.kind === "array" ||
			t.kind === "struct" ||
			t.kind === "func"
		)
			return this._dynTypeName(t);
		if (this._isNamedComposite(t)) return this._dynTypeName(t);
		if (t.kind === "pointer") {
			const base = t.base;
			if (base?.kind === "struct" && !base.name) return this._dynTypeName(t);
			if (this._underlyingOf(base)?.kind === "struct") return null;
			if (this._boxesInInterface(t)) return null;
			return this._dynTypeName(t);
		}
		return null;
	},

	// The key descriptor of type `t` (see HELPER_STRUCT_KEY): `1` where a value
	// is a pointer, `2` an interface value, `10 + i` the type of type parameter
	// `i`, `{ elem: d }` for an array whose elements are described by `d`,
	// `{ fields: [[name, d], ...] }` for an unnamed struct; null when the value
	// is encoded as it is. A struct class describes itself. `_useKeyDesc`
	// writes it as the JS literal the run time reads.
	_keyDesc(t, depth = 0, tp = null) {
		if (!t || depth > 8) return null;
		if (t.kind === "typeParam") {
			const i = tp?.indexOf(t.name) ?? -1;
			return i >= 0 ? 10 + i : null;
		}
		const u = this._underlyingOf(t) ?? t;
		if (isAny(u)) return 2;
		switch (u.kind) {
			case "pointer":
				return 1;
			// A `.d.ts` object keys by identity, as a pointer does.
			case "namespace":
				return u._dtsType ? 1 : null;
			case "interface":
				return 2;
			case "array": {
				const elem = this._keyDesc(u.elem, depth + 1, tp);
				return elem && { elem };
			}
			case "struct":
				return t.name || u.name
					? null
					: this._keyDescFields(ownStructFields(u), depth, tp);
			default:
				return null;
		}
	},

	// Descriptor `d` as a JS literal (`[d]` for an array, `{field: d}` for a
	// struct), or null; an interface value in it, or a type parameter's type
	// (which may be an interface type), needs `__ki`.
	_useKeyDesc(d) {
		if (d == null) return null;
		if (typeof d === "number") {
			if (d === 2 || d >= 10) this.useHelper("ik");
			return String(d);
		}
		if (d.elem) return `[${this._useKeyDesc(d.elem)}]`;
		const parts = d.fields.map(
			([name, f]) => `${JSON.stringify(name)}: ${this._useKeyDesc(f)}`,
		);
		return `{ ${parts.join(", ")} }`;
	},

	// The struct descriptor for the fields `[name, type]` that need one.
	_keyDescFields(entries, depth = 0, tp = null) {
		const fields = [];
		for (const [name, type] of entries ?? []) {
			const d = this._keyDesc(type, depth + 1, tp);
			if (d) fields.push([jsMemberName(name), d]);
		}
		return fields.length > 0 ? { fields } : null;
	},

	// Registers the descriptor of an unnamed array or struct type (or a defined
	// array type) by its type key, which an interface value carries as `__t`.
	_noteKeyDesc(t, k) {
		if (!t || mentionsTypeParam(t) || this._kdKeys.has(k)) return;
		const u = this._underlyingOf(t);
		if (u?.kind !== "array" && (t.name || u?.kind !== "struct")) return;
		const d = this._keyDesc(t);
		if (d) this._kdKeys.set(k, d);
	},

	// A named slice, array or map type: its values are plain JS arrays and
	// objects, told apart in an interface by a tag carrying the type's name.
	_isNamedComposite(t) {
		if (t?.kind !== "named" || this._namedBoxInfo(t)) return false;
		const kind = this._underlyingOf(t)?.kind;
		return kind === "slice" || kind === "array" || kind === "map";
	},

	// Whether Go can compare values of type `t`: true when it never can,
	// else the names of the type parameters whose type arguments decide (none:
	// it always can).
	_cmpDeps(t, deps = new Set(), depth = 0) {
		if (!t || depth > 8) return deps;
		if (t.kind === "typeParam") return deps.add(t.name);
		const u = this._underlyingOf(t) ?? t;
		switch (u.kind) {
			case "slice":
			case "map":
			case "func":
				return true;
			case "array":
				return this._cmpDeps(u.elem, deps, depth + 1);
			case "struct":
				// Not the fields an embedded struct promotes: only the declared ones.
				for (const f of u._structFields?.map((x) => x.type) ??
					u.fields?.values() ??
					[])
					if (this._cmpDeps(f, deps, depth + 1) === true) return true;
				return deps;
			default:
				return deps;
		}
	},

	// Records the key `k` of type `t` when Go cannot compare `t` and no
	// declaration registers it: an unnamed array or struct type, a generic
	// instance, or a struct or boxed type spelled as a type argument (see
	// HELPER_UHN). The chunk registers them first (`_uhKeyLines`); a key
	// seen once maps to null when nothing needs registering.
	_noteUncomparableKey(t, k) {
		if (!t || this._uhKeys.has(k) || mentionsTypeParam(t)) return;
		this._uhKeys.set(k, null);
		if (this._cmpDeps(t) !== true) return;
		this._noteForeignNames(t);
		const spelled =
			t.kind === "named" || (t.kind === "struct" && t.name)
				? t.typeArgs?.length > 0 ||
					this._underlyingOf(t)?.kind === "struct" ||
					Boolean(this._namedBoxInfo(t))
				: t.kind === "array" || t.kind === "struct";
		if (spelled) this._uhKeys.set(k, goTypeName(t));
	},

	// Records, under `.<name>`, the Go name of each named type of another
	// package that `t` mentions and whose key does not show its package
	// (`__ugo` takes any other type name to be `main`'s).
	_noteForeignNames(t, depth = 0) {
		if (!t || depth > 8) return;
		const next = (x) => this._noteForeignNames(x, depth + 1);
		if (t.name && ["named", "struct", "interface"].includes(t.kind)) {
			const shown = displayTypeName(t.name);
			if (t._pkgName && t._pkgName !== "main" && !shown.includes("."))
				this._uhKeys.set(`.${t.name}`, `${t._pkgName}.${shown}`);
			for (const a of t.typeArgs ?? []) next(a);
			return;
		}
		for (const x of [t.elem, t.key, t.value, t.base, ...(t.params ?? [])])
			next(x);
		for (const x of [...(t.returns ?? []), ...(t.fields?.values() ?? [])])
			next(x);
	},

	// `typeStr` with the spellings of identical types unified (a key Go
	// cannot compare is recorded for the run-time comparability check).
	_dynTypeName(t) {
		const k = this._dynTypeKey(t);
		this._noteUncomparableKey(t, k);
		this._noteKeyDesc(t, k);
		return k;
	},

	// `typeStr`, but an unnamed struct lists its fields, so two anonymous
	// structs do not share a tag, and identical types share one spelling
	// (`byte` is `uint8`, `any` is `interface {}`).  The spellings are unified
	// at each type, never in the whole string, so a field name or struct tag
	// is left as written.
	_dynTypeKey(t) {
		const s = (x) => this._dynTypeKey(x);
		switch (t?.kind) {
			case "slice":
				return `[]${s(t.elem)}`;
			case "array":
				return `[${t.size?.value ?? t.size ?? "..."}]${s(t.elem)}`;
			case "map":
				return `map[${s(t.key)}]${s(t.value)}`;
			case "pointer":
				return `*${s(t.base)}`;
			case "func":
				return this._funcDynTypeStr(t, s);
			case "interface":
				return t.name ? typeStr(t) : this._ifaceDynTypeKey(t, s);
			case "struct":
				if (t.name) return this._namedDynTypeStr(t, s);
				return `struct{${this._structKeyFields(t)
					.map((f) => `${f.head}${s(f.type)}${f.tail}`)
					.join("; ")}}`;
			case "named":
				return this._namedDynTypeStr(t, s);
			case "basic":
				return t.alias ? typeStr(t) : (BASIC_KEY_NAMES[t.name] ?? t.name);
			default:
				return typeStr(t)
					.replace(/\bbyte\b/g, "uint8")
					.replace(/\brune\b/g, "int32")
					.replace(/\bany\b/g, "interface {}")
					.replace(/interface\{\}/g, "interface {}");
		}
	},

	// The fields of an unnamed struct as `head + type + tail` spellings, one
	// per name (`a int`, `b int`), shared by the static and generic keys.
	_structKeyFields(t) {
		const fields =
			t._structFields ??
			[...(t.fields ?? [])].map(([name, type]) => ({ names: [name], type }));
		return fields.flatMap((f) => {
			// A tag is quoted as `reflect` prints it, so a generic instance
			// key matches the one a wasm package records.
			const tail = `${f.tag ? ` ${quoteTag(f.tag)}` : ""}${f.embedded ? " embedded" : ""}`;
			// An embedded field is named after the type as written: `struct{
			// byte }` and `struct{ uint8 }` differ.
			if (f.embedded)
				return [{ head: `${embeddedFieldName(f)} `, type: f.type, tail }];
			return f.names?.length
				? f.names.map((n) => ({ head: `${n} `, type: f.type, tail }))
				: [{ head: " ", type: f.type, tail }];
		});
	},

	// An unnamed interface spells its method set, sorted by name, so two
	// interfaces with different methods have different keys.
	_ifaceDynTypeKey(t, s) {
		const ms = [...(t.methods ?? [])].sort(([a], [b]) => (a < b ? -1 : 1));
		if (ms.length === 0) return "interface {}";
		return `interface { ${ms.map(([n, m]) => `${n}${this._funcDynTypeStr(m, s).slice(4)}`).join("; ")} }`;
	},

	_funcDynTypeStr(t, s) {
		// Go's spelling: no result is `func()`, not `func() void`.
		const rs = (t.returns ?? []).filter(
			(r) => !(r?.kind === "basic" && r.name === "void"),
		);
		const ps = (t.params ?? []).map((p, i) =>
			t.variadic && i === t.params.length - 1 ? `...${s(p)}` : s(p),
		);
		const res =
			rs.length === 0
				? ""
				: rs.length === 1
					? ` ${s(rs[0])}`
					: ` (${rs.map(s).join(", ")})`;
		return `func(${ps.join(", ")})${res}`;
	},

	_namedDynTypeStr(t, s) {
		return t.typeArgs?.length
			? `${t.name}[${t.typeArgs.map(s).join(", ")}]`
			: t.name;
	},

	// Keep internal mangled names (`Seq$$iter`, `GF__L1`, `L__L1`) so shadowing
	// local types and colliding package types never collapse in runtime tags.
	_genericNamedTag(x, part) {
		const base = JSON.stringify(x.name);
		if (!x.typeArgs?.length) return base;
		const args = x.typeArgs.map(part);
		if (args.some((a) => !a)) return null;
		return `${base} + "[" + ${args.join(' + ", " + ')} + "]"`;
	},

	_genericStructTag(x, part) {
		const fields = this._structKeyFields(x).map((f) => {
			const e = part(f.type);
			return (
				e &&
				`${JSON.stringify(f.head)} + ${e}${f.tail ? ` + ${JSON.stringify(f.tail)}` : ""}`
			);
		});
		if (fields.some((f) => !f)) return null;
		return `"struct{" + ${fields.length ? fields.join(' + "; " + ') : '""'} + "}"`;
	},

	_genericIfaceTag(x, part) {
		const ms = [...(x.methods ?? [])].sort(([a], [b]) => (a < b ? -1 : 1));
		if (ms.length === 0) return '"interface {}"';
		const sigs = ms.map(([n, m]) => {
			const f = this._genericFuncTag(m, part);
			return f && `${JSON.stringify(n)} + (${f}).slice(4)`;
		});
		if (sigs.some((f) => !f)) return null;
		return `"interface { " + ${sigs.join(' + "; " + ')} + " }"`;
	},

	_genericFuncTag(x, part) {
		const rs = (x.returns ?? []).filter(
			(r) => !(r?.kind === "basic" && r.name === "void"),
		);
		const ps = (x.params ?? []).map((p, i) => {
			const s = part(p);
			return (
				s && (x.variadic && i === x.params.length - 1 ? `"..." + ${s}` : s)
			);
		});
		const rParts = rs.map(part);
		if (ps.some((p) => !p) || rParts.some((r) => !r)) return null;
		const pExpr = ps.length ? ps.join(' + ", " + ') : '""';
		const rExpr =
			rParts.length === 0
				? '""'
				: rParts.length === 1
					? `" " + ${rParts[0]}`
					: `" (" + ${rParts.join(' + ", " + ')} + ")"`;
		return `"func(" + ${pExpr} + ")" + ${rExpr}`;
	},

	// Run-time test that `val` holds a value of the unnamed composite type
	// (or defined func type) of assertion target `typeNode`; null when the
	// checker recorded no type for it.
	_dynTypeCheck(typeNode, val) {
		const t = this._assertTypeOf(typeNode);
		if (!t) return null;
		const fnTag = this._taggedFuncTagExpr(t);
		if (fnTag) {
			this.useHelper("ifaceBox");
			return `__isty(${val}, ${fnTag}, "namedfunc")`;
		}
		const u = this._underlyingOf(t);
		const tag = this._dynCheckTag(t);
		return this._dynUnderlyingCheck(t, u, val, tag);
	},

	_dynUnderlyingCheck(t, u, val, tag) {
		this.useHelper("ifaceBox");
		const args = (kind, ctor = "null", n = "0") =>
			`__isty(${val}, ${tag}, "${kind}", ${ctor}, ${n})`;
		if (u?.kind === "func") return args("func");
		// A defined slice, map or array type is told by its tag, which
		// spells the type arguments of a generic one.
		if (t.kind === "named")
			return t.typeArgs?.length && this._isNamedComposite(t)
				? args("named")
				: null;
		if (u?.kind === "map") return args("map");
		if (u?.kind === "struct") return args("struct");
		if (u?.kind === "array")
			return args("array", "null", String(u.size?.value ?? u.size ?? 0));
		if (u?.kind === "slice") {
			const ctor = isTypedArraySlice(u)
				? typedArrayConstructorForElem(u.elem)
				: null;
			return args("slice", ctor ?? "null");
		}
		if (u?.kind === "pointer") return this._dynPtrCheck(u, args, val, tag);
		return null;
	},

	_dynPtrCheck(u, args, val, tag) {
		// `*T` for a type parameter: a struct is its own pointer, any other
		// type is tagged by the instantiated type's key.
		const f =
			u.base?.kind === "typeParam"
				? this._typeParamZeroFactory(u.base.name)
				: null;
		if (f) {
			this.useHelper("isptr");
			return `__isptr(${val}, ${f}, ${tag})`;
		}
		if (u.base?.kind === "struct" && !u.base.name) return args("struct");
		if (this._underlyingOf(u.base)?.kind === "struct") return null;
		if (this._boxesInInterface(u)) return null;
		return args("ptr");
	},

	_dynCheckTag(t) {
		if (!mentionsTypeParam(t)) return JSON.stringify(this._dynTypeName(t));
		return this._dynTypeKeyExpr(t) ?? '""';
	},

	_underlyingOf(t) {
		let u = t;
		for (let i = 0; i < 8 && u?.kind === "named"; i++)
			u = u.underlying ?? this.checker?.types.get(u.name)?.underlying;
		return u;
	},

	// A named non-struct value (or pointer to one) is boxed in an interface.
	_boxesInInterface(t) {
		const base = t?.kind === "pointer" ? t.base : t;
		return Boolean(this._namedBoxInfo(base));
	},

	// JS test that `val` holds a value of type `t`, or null when it cannot be
	// told at run time.  A composite or pointer type is tested exactly as a
	// direct assertion to it is, through the type node the checker would
	// have recorded for it.
	_typeCheckForType(t, val) {
		switch (t?.kind) {
			case "basic":
				return this._typeNameCheckExpr(t.name, val);
			case "named":
				return this._namedTypeCheck(t, val);
			case "interface":
				return this._ifaceMethodCheck(
					val,
					[...(t.methods?.keys() ?? [])],
					this._unwrapIsMulti(t.methods?.get("Unwrap")),
				);
			case "typeParam": {
				const f = this._typeParamZeroFactory(t.name);
				return f ? `(${f}?.is?.(${val}) ?? true)` : null;
			}
			case "pointer":
			case "struct":
			case "func":
			case "array":
			case "slice":
			case "map": {
				const check = this._typeCheckExpr(this._assertTypeNode(t), val);
				return check === "true" ? null : check;
			}
			default:
				return null;
		}
	},

	// The assertion type node for type `t`: a name for a basic, type
	// parameter or plain defined type, otherwise a node registered with `t`
	// as its assertion type in `_localAssertType`.
	_assertTypeNode(t) {
		if (t?.kind === "named" && t.typeArgs?.length) {
			const node = { kind: "GenericTypeName", name: t.name };
			this._localTypeArgs.set(node, t.typeArgs);
			this._localAssertType.set(node, t);
			return node;
		}
		if (t?.kind === "named" || t?.kind === "basic" || t?.kind === "typeParam")
			return { kind: "TypeName", name: t.name };
		const kind = ASSERT_NODE_KINDS[t?.kind];
		if (!kind) return null;
		const node = { kind };
		this._localAssertType.set(node, t);
		if (t.kind === "pointer") node.base = this._assertTypeNode(t.base);
		return node;
	},

	_namedTypeCheck(t, val) {
		const fnTag = this._taggedFuncTagExpr(t);
		if (fnTag) {
			this.useHelper("ifaceBox");
			return `__isty(${val}, ${fnTag}, "namedfunc")`;
		}
		if (t.typeArgs?.length) {
			const check = this._typeCheckExpr(this._assertTypeNode(t), val);
			if (check !== "true") return check;
		}
		const u = this._underlyingOf(t);
		if (u?.kind === "interface" && t.name !== "error")
			return this._ifaceMethodCheck(
				val,
				[...(u.methods?.keys() ?? [])],
				this._unwrapIsMulti(u.methods?.get("Unwrap")),
			);
		return this._typeNameCheckExpr(t.name, val);
	},

	// Runtime instance id of a generic type's instantiation `typeArgs` that
	// mention type parameters: the callee's type arguments joined as
	// `instanceId` prints them; null when it cannot be built.
	_runtimeInstanceId(typeArgs) {
		if (!typeArgs?.length) return null;
		const parts = [];
		for (const t of typeArgs) {
			if (!mentionsTypeParam(t)) {
				parts.push(JSON.stringify(this._dynTypeName(t)));
				continue;
			}
			// `__tnm` reads a factory's key as an assertion's tag spells it.
			const key = this._dynTypeKeyExpr(t);
			if (!key) return null;
			if (key.includes("__tnm(")) this.useHelper("ifaceBox");
			parts.push(key);
		}
		this.useHelper("generics");
		return `__tid(${parts.join(", ")})`;
	},
};
