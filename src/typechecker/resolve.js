// Type resolution methods — resolveTypeNode, resolveType, fieldType, generics.
// Installed as a mixin on TypeChecker.prototype.

import { parseJsonTag } from "../parser/struct-tag.js";
import { foldConstExpr } from "./const-fold.js";
import { constValueText, exprText, typeNodeText } from "./operand-text.js";
import { EXCLUDED_STDLIB_MEMBERS } from "./stdlib/excluded.js";
import {
	ANY,
	BASIC_TYPES,
	COMPARABLE,
	DECLARED_ANY,
	declFiles,
	declPackages,
	defaultType,
	displayTypeName,
	ERROR,
	embeddedFieldName,
	identical,
	isAmbiguousFieldSelector,
	isAmbiguousPromotion,
	isAny,
	isExported,
	isMethodPromotedOverField,
	isNil,
	isTypedArraySlice,
	Scope,
	TAINTED_ANY,
	typedArrayConstructorForElem,
	typeStr,
	UNTYPED_BOOL,
	UNTYPED_COMPLEX,
	UNTYPED_FLOAT,
	UNTYPED_INT,
	UNTYPED_STRING,
	underlyingOf,
	VOID,
} from "./types.js";

/** @typedef {import('./index.js').TypeChecker} TypeChecker */

// Dispatch table for substituteType — keyed by type.kind.
// Nesting depth of in-progress instances of one generic type before the
// instantiation is reported as a cycle.
const MAX_INSTANTIATION_DEPTH = 32;

// The operands of an array length expression that may hold a call.
const LENGTH_OPERANDS = {
	ParenExpr: (e) => [e.expr],
	UnaryExpr: (e) => [e.operand],
	BinaryExpr: (e) => [e.left, e.right],
};

// The untyped type of a folded constant value, by its kind.
const UNTYPED_OF_CONST = {
	INT: UNTYPED_INT,
	FLOAT: UNTYPED_FLOAT,
	STRING: UNTYPED_STRING,
	BOOL: UNTYPED_BOOL,
	COMPLEX: UNTYPED_COMPLEX,
};

// Type nodes in a constraint position, where a constraint interface may
// appear. A property of the AST node, so it is shared by every checker: an
// importing package resolves the constraints of the imported generics.
const CONSTRAINT_POS = new WeakSet();

// Union-term spellings that can name an interface: a literal, a (qualified)
// name, or an instantiation in any of the forms the parser produces.
// Composite terms (`[]E`) never do and may mention type parameters that are
// not in scope yet, so they are not resolved here.
const UNION_INTERFACE_TERM_KINDS = new Set([
	"InterfaceType",
	"TypeName",
	"GenericTypeName",
	"InstantiationExpr",
	"IndexExpr",
]);

// Two imported packages may both declare `Pt`, so the cache key of an
// instance tells declarations apart by identity instead of by display name.
const declIds = new WeakMap();
let nextDeclId = 0;
function declId(t) {
	if (!declIds.has(t)) declIds.set(t, ++nextDeclId);
	return declIds.get(t);
}

// Go infers T from the "largest" untyped constant kind (int < rune < float <
// complex), and a typed argument beats any untyped one.
// The fields of each composite type kind that hold types a `.d.ts`
// reference may sit in (see `_resolveDtsAlias`).
const DTS_ALIAS_FIELDS = new Map([
	["slice", ["elem"]],
	["array", ["elem"]],
	["promise", ["elem"]],
	["pointer", ["base"]],
	["map", ["key", "value"]],
	["tuple", ["types"]],
	["func", ["params", "returns"]],
]);

const UNTYPED_RANK = { int: 0, int32: 1, float64: 2, complex128: 3 };
function untypedWins(prev, next) {
	if (prev.kind !== "untyped") return false;
	if (next.kind !== "untyped") return true;
	return (UNTYPED_RANK[next.base] ?? 0) > (UNTYPED_RANK[prev.base] ?? 0);
}

// Node count of a type, so a request that keeps growing can be told from one
// that merely repeats.
function typeSize(t) {
	switch (t?.kind) {
		case "named":
			return 1 + (t.typeArgs ?? []).reduce((n, a) => n + typeSize(a), 0);
		case "pointer":
			return 1 + typeSize(t.base);
		case "slice":
		case "array":
			return 1 + typeSize(t.elem);
		case "map":
			return 1 + typeSize(t.key) + typeSize(t.value);
		case "func":
			return (
				1 +
				[...(t.params ?? []), ...(t.returns ?? [])].reduce(
					(n, a) => n + typeSize(a),
					0,
				)
			);
		default:
			return 1;
	}
}

// Whether `t` mentions one of the type parameters `params` below its root.
function nestsTypeParam(t, params) {
	const mentions = (u) => {
		switch (u?.kind) {
			case "typeParam":
				return params.includes(u);
			case "pointer":
				return mentions(u.base);
			case "slice":
			case "array":
				return mentions(u.elem);
			case "map":
				return mentions(u.key) || mentions(u.value);
			case "func":
				return [...(u.params ?? []), ...(u.returns ?? [])].some(mentions);
			case "named":
				return (u.typeArgs ?? []).some(mentions);
			default:
				return false;
		}
	};
	return t?.kind !== "typeParam" && mentions(t);
}

// An anonymous struct is identified by its fields: names, embedded flags,
// tags and field types.  An embedded field is named after its type as
// written, so `struct{ byte }` and `struct{ uint8 }` differ.
function structInstanceKey(t) {
	const fields =
		t._structFields ??
		[...t.fields].map(([n, ft]) => ({
			names: [n],
			type: ft,
		}));
	const parts = fields.map(
		(f) =>
			`${f.embedded ? `~${embeddedFieldName(f)}` : (f.names ?? []).join("|")} ${instanceKey(f.type)}${f.tag ? ` ${JSON.stringify(f.tag)}` : ""}`,
	);
	return `struct{${parts.join("; ")}}`;
}

// Two type parameters spelled `T` are different types (their constraints
// differ), so an instance over one is not an instance over the other.
const TYPE_PARAM_IDS = new WeakMap();
let nextTypeParamId = 0;
function typeParamId(tp) {
	let id = TYPE_PARAM_IDS.get(tp);
	if (id === undefined) {
		id = nextTypeParamId++;
		TYPE_PARAM_IDS.set(tp, id);
	}
	return id;
}

function instanceKey(t) {
	switch (t?.kind) {
		case "typeParam":
			return `${t.name}@${typeParamId(t)}`;
		case "named":
			return t.typeArgs?.length
				? `${displayTypeName(t.name)}[${t.typeArgs.map(instanceKey).join(", ")}]`
				: `${typeStr(t)}#${declId(t)}`;
		case "struct":
			return t.name ? typeStr(t) : structInstanceKey(t);
		case "pointer":
			return `*${instanceKey(t.base)}`;
		case "slice":
			return `[]${instanceKey(t.elem)}`;
		case "array":
			return `[${t.size ?? "..."}]${instanceKey(t.elem)}`;
		case "map":
			return `map[${instanceKey(t.key)}]${instanceKey(t.value)}`;
		default:
			return typeStr(t);
	}
}

// The copies of named types made by one substitution, by substitution map.
const SUBSTITUTED_NAMED = new WeakMap();

const SUBSTITUTE_DISPATCH = {
	basic: (_s, type) => type,
	untyped: (_s, type) => type,
	slice: (s, type, map) => ({
		kind: "slice",
		elem: s.substituteType(type.elem, map),
	}),
	array: (s, type, map) => ({
		kind: "array",
		size: type.size,
		elem: s.substituteType(type.elem, map),
	}),
	map: (s, type, map) => ({
		kind: "map",
		key: s.substituteType(type.key, map),
		value: s.substituteType(type.value, map),
	}),
	pointer: (s, type, map) => ({
		kind: "pointer",
		base: s.substituteType(type.base, map),
	}),
	tuple: (s, type, map) => ({
		kind: "tuple",
		types: type.types.map((t) => s.substituteType(t, map)),
	}),
	func: (s, type, map) => ({
		kind: "func",
		params: type.params.map((p) => s.substituteType(p, map)),
		returns: type.returns.map((r) => s.substituteType(r, map)),
		variadic: type.variadic,
		async: type.async,
		// A method copied from a generic embedded struct keeps its receiver kind.
		...(Object.hasOwn(type, "_ptrRecv") && { _ptrRecv: type._ptrRecv }),
		// ... and the package that declared it.
		...(type._pkgId !== undefined && { _pkgId: type._pkgId }),
	}),
	struct: (s, type, map) => {
		const fields = new Map();
		const methods = new Map();
		for (const [k, v] of type.fields) fields.set(k, s.substituteType(v, map));
		for (const [k, v] of type.methods) methods.set(k, s.substituteType(v, map));
		return {
			kind: "struct",
			name: type.name,
			fields,
			methods,
			_embeds: type._embeds,
			...(type._fieldOwner && { _fieldOwner: type._fieldOwner }),
			// The JSON codecs read the field types from here.
			_structFields: type._structFields?.map((f) => ({
				...f,
				type: s.substituteType(f.type, map),
			})),
		};
	},
	interface: (s, type, map) => {
		const methods = new Map();
		for (const [k, v] of type.methods) methods.set(k, s.substituteType(v, map));
		const out = { kind: "interface", name: type.name, methods };
		// The type set follows the substitution (`interface{ ~[]E }` with E=int).
		if (type.unionConstraint)
			out.unionConstraint = {
				...type.unionConstraint,
				terms: type.unionConstraint.terms.map((term) => ({
					...term,
					resolved: s.substituteType(
						term.resolved ?? s.resolveTypeNode(term.type, type._unionScope),
						map,
					),
				})),
			};
		if (type._typeSetEmbeds)
			out._typeSetEmbeds = type._typeSetEmbeds.map((e) =>
				s.substituteType(e, map),
			);
		return out;
	},
	named: (s, type, map) => {
		// An instance of a generic type: re-instantiate with the substituted
		// arguments (through the instance cache) rather than copying its
		// possibly cyclic underlying type.
		if (type._genericOf)
			return s.instantiateGenericWithArgs(
				type._genericOf,
				type.typeArgs.map((t) => s.substituteType(t, map)),
			);
		// One copy per substitution, so a type that refers to itself (a node
		// that holds slices of pointers to itself) does not recurse forever.
		let copies = SUBSTITUTED_NAMED.get(map);
		if (!copies) {
			copies = new Map();
			SUBSTITUTED_NAMED.set(map, copies);
		}
		const done = copies.get(type);
		if (done) return done;
		const copy = {
			kind: "named",
			name: type.name,
			...(type._pkgName && { _pkgName: type._pkgName }),
			...(type._target !== undefined && { _target: type._target }),
			// A non-generic type's methods do not depend on the substitution, so
			// the copy shares the declaration's map (methods declared later too).
			...(type.methods && { methods: type.methods }),
			// A copy is still the declaration it came from (see `identical`).
			_substOf: type._substOf ?? type,
			...(type.typeArgs && {
				typeArgs: type.typeArgs.map((t) => s.substituteType(t, map)),
			}),
		};
		copies.set(type, copy);
		copy.underlying = s.substituteType(type.underlying, map);
		return copy;
	},
};

/** @type {ThisType<TypeChecker>} */
export const resolveMethods = {
	resolveTypeNode(node, scope) {
		if (!node) return ANY;
		switch (node.kind) {
			case "TypeName": {
				// A type parameter or generic alias parameter may be spelled like a
				// predeclared type (`int32`, `any`, `comparable`), and shadows it.
				if (scope) {
					const fromScope = scope.lookup(node.name);
					if (fromScope?.kind === "typeParam") return fromScope;
					if (fromScope?.kind === "aliasArg") return fromScope.type;
					const notAType = this._valueNamedAsType(node.name, node, scope);
					if (notAType) return notAType;
				}
				if (BASIC_TYPES[node.name])
					return node.name === "any" ? DECLARED_ANY : BASIC_TYPES[node.name];
				if (node.name === "comparable")
					return this._checkConstraintUse(COMPARABLE, node);
				const named = this._typeOfName(node.name, node, scope);
				if (named) {
					// A generic type used bare is not a type until instantiated.
					// Generated Go names bare generics by convention.
					if (this._isBareGeneric(named))
						return this._genericTypeNameUse(named, node);
					this._useQualifiedTypeName(node, named);
					return this._checkConstraintUse(this._resolveDtsAlias(named), node);
				}
				const jsOnly = this._jsOnlyMember(node.name);
				if (jsOnly) return this._errJsOnly(jsOnly, node);
				if (EXCLUDED_STDLIB_MEMBERS.has(node.name)) {
					return this.err(
						`${node.name} is not available: ${EXCLUDED_STDLIB_MEMBERS.get(node.name)}`,
						node,
					);
				}
				return this.err(`Unknown type '${node.name}'`, node);
			}
			case "GenericTypeName":
			case "InstantiationExpr":
			case "IndexExpr":
				return this._resolveGenericTypeName(node, scope);
			case "TypeParam": {
				this._markConstraintPos(node.constraint);
				const constraint = node.constraint
					? this.resolveTypeNode(node.constraint, scope)
					: ANY;
				return { kind: "typeParam", name: node.name, constraint };
			}
			case "UnionConstraint":
				// Terms such as `~[]E` resolve later in the scope that declares `E`.
				node._scope ??= scope;
				this._checkApproxTerms(node, scope);
				return node;
			case "SliceType":
				return { kind: "slice", elem: this.resolveTypeNode(node.elem, scope) };
			case "MapType": {
				const key = this.resolveTypeNode(node.key, scope);
				this._checkMapKey(key, node.key);
				return {
					kind: "map",
					key,
					value: this.resolveTypeNode(node.value, scope),
				};
			}
			case "PointerType":
				return {
					kind: "pointer",
					base: this.resolveTypeNode(node.base, scope),
				};
			case "StructType":
				return this._resolveStructType(node, scope);
			case "InterfaceType":
				return this._checkConstraintUse(
					this._resolveInterfaceType(node, scope),
					node,
				);
			case "UnaryExpr":
				// `new(*T)`: the parser reads the pointer type as a dereference.
				if (node.op !== "*") return ANY;
				return {
					kind: "pointer",
					base: this.resolveTypeNode(node.operand, scope),
				};
			case "Ident":
				// An Ident in a type position (`__q{1}`, `new(__q)`) never goes
				// through checkExpr, so tag it as the type reference it is.
				this.info.setTypeRef(node, true);
				this._tagDeclTypeIdent(node, scope);
				return this.resolveTypeNode(
					{ kind: "TypeName", name: node.name },
					scope,
				);
			case "SelectorExpr":
				// `pkg.T{}` composite literal — the parser keeps the type as a
				// SelectorExpr; resolve it like a qualified TypeName.
				return (
					this._resolveSelectorType(node, scope) ??
					// `pv.X{}`: a field or method value stands where a type must.
					this._notATypeSelector(node, scope)
				);
			case "ArrayType":
				return this._resolveArrayTypeNode(node, scope);
			case "FuncType":
				return this._resolveFuncTypeNode(node, scope);
			case "TupleType":
				return {
					kind: "tuple",
					types: node.types.map((t) => this.resolveTypeNode(t, scope)),
				};
			default:
				return ANY;
		}
	},

	// ── Constraint interfaces outside constraints ───────────────────

	// Records a type node that sits in a constraint position (a type
	// parameter's constraint, an interface's embedded element or union term,
	// the right-hand side of a type declaration), where a constraint
	// interface is allowed.
	_markConstraintPos(node) {
		if (!node || typeof node !== "object") return;
		if (node.kind === "UnionConstraint") {
			for (const term of node.terms) this._markConstraintPos(term.type);
			return;
		}
		CONSTRAINT_POS.add(node);
	},

	// `inner` stands for `node` (a rewritten qualified name).
	_inheritConstraintPos(node, inner) {
		if (CONSTRAINT_POS.has(node)) CONSTRAINT_POS.add(inner);
	},

	// An interface's embedded elements and union terms are constraint positions.
	_markInterfaceElements(node) {
		for (const embed of node.embeds ?? []) this._markConstraintPos(embed);
		this._markConstraintPos(node.unionConstraint);
		for (const union of node.extraUnions ?? []) this._markConstraintPos(union);
	},

	// `~T` needs a `T` that is its own underlying type and not an interface.
	// Composite terms (`~[]E`) are their own underlying type and may mention
	// type parameters that are not in `scope`, so only a type name is checked.
	_checkApproxTerms(union, scope) {
		for (const term of union.terms)
			if (term.approx) this._checkApproxTerm(term, scope);
			else if (union.terms.length > 1) this._checkUnionTermMethods(term, scope);
	},

	// An interface with methods (literal, named or instantiated) cannot be
	// one term of a union.
	_checkUnionTermMethods(term, scope) {
		if (!UNION_INTERFACE_TERM_KINDS.has(term.type?.kind)) return;
		const errorCount = this.errors.length;
		const t = this.resolveTypeNode(term.type, scope);
		// A term that failed to resolve (`I[Undef]`) was already reported.
		if (this.errors.length > errorCount) return;
		const base = this._deepUnderlying(t);
		if (base?.kind !== "interface" || base.methods.size === 0) return;
		const text = typeStr(t);
		this.err(`cannot use ${text} in union (${text} contains methods)`, term);
	},

	_checkApproxTerm(term, scope) {
		if (term.type?.kind === "GenericTypeName") {
			// `~Box[int]` names a defined type; a generic alias is its target.
			const g = this.types.get(term.type.name)?._generic;
			if (g && !g.isAlias)
				this.err("invalid use of ~ (an instantiated generic type)", term);
			return;
		}
		if (term.type?.kind !== "TypeName") return;
		const t = this.resolveTypeNode(term.type, scope);
		const base = this._deepUnderlying(t);
		if (!base || t._tainted || base._tainted) return;
		if (t.kind === "typeParam")
			this.err(
				`invalid use of ~ (type in term ~${typeStr(t)} cannot be a type parameter)`,
				term,
			);
		else if (base === COMPARABLE)
			this.err("invalid use of ~ (comparable is an interface)", term);
		else if (base.kind === "interface")
			this.err(`invalid use of ~ (${typeStr(t)} is an interface)`, term);
		else if (t.kind === "named" && !identical(base, t))
			this.err(
				`invalid use of ~ (underlying type of ${typeStr(t)} is ${typeStr(base)})`,
				term,
			);
	},

	// Marks the constraint positions of top-level declarations before any
	// type resolves (constraints resolve lazily from several places).
	_markConstraintPositions(programs) {
		for (const p of programs) {
			for (const d of p.decls) {
				if (d.kind === "TypeDecl") this._markConstraintPos(d.type);
				for (const tp of d.typeParams ?? [])
					this._markConstraintPos(tp.constraint);
			}
		}
	},

	// A constraint interface (one with a type set, or comparable) resolved
	// outside a constraint position is an error. A type whose declaration has
	// not resolved yet is judged once every package-level type has.
	_checkConstraintUse(type, node) {
		if (CONSTRAINT_POS.has(node)) return type;
		if (type?.kind === "named" && type.underlying == null) {
			this._pendingConstraintUses.push({
				type,
				node,
				file: this._currentFile,
				source: this._currentSource,
			});
			return type;
		}
		this._reportConstraintUse(type, node);
		return type;
	},

	_reportConstraintUse(type, node) {
		const u = this._deepUnderlying(type);
		if (u === COMPARABLE || (u?.kind === "interface" && u._comparable)) {
			this.err(
				`cannot use type ${typeStr(type)} outside a type constraint: interface is (or embeds) comparable`,
				node,
			);
		} else if (
			u?.kind === "interface" &&
			(u.unionConstraint || u._typeSetEmbeds)
		) {
			this.err(
				`cannot use type ${typeStr(type)} outside a type constraint: interface contains type constraints`,
				node,
			);
		}
	},

	// Generic type-argument checks need every method collected, so they stay
	// pending until `_methodsPending` is cleared.
	_takePendingConstraintUses() {
		const ready = (u) => !u.genericArgs || !this._methodsPending;
		const all = this._pendingConstraintUses;
		this._pendingConstraintUses = all.filter((u) => !ready(u));
		return all.filter(ready);
	},

	_flushConstraintUses() {
		const pending = this._takePendingConstraintUses();
		if (pending.length === 0) return;
		const file = this._currentFile;
		const source = this._currentSource;
		for (const u of pending) {
			this._currentFile = u.file;
			this._currentSource = u.source;
			// A constraint such as `lib.Num` resolves against the file that
			// wrote it, so the replay enters that file's import scope.
			this._atFile(u.file, () => {
				if (u.genericArgs) this._checkGenericTypeArgs(...u.genericArgs, u.node);
				else if (u.mapKey) this._checkMapKey(u.mapKey, u.node);
				else this._reportConstraintUse(u.type, u.node);
			});
		}
		this._currentFile = file;
		this._currentSource = source;
	},

	// `pkg.Name` when `pkg` is a Go-source package whose `js` files declare
	// Name and this package is wasm or both (those files are not loaded).
	_jsOnlyMember(qualified) {
		if (this.target !== "wasm" && this.target !== "both") return null;
		const dot = qualified.indexOf(".");
		if (dot < 0) return null;
		const ns = this.globals.lookup(qualified.slice(0, dot));
		return ns?._jsOnly?.has(qualified.slice(dot + 1)) ? qualified : null;
	},

	_errJsOnly(qualified, node) {
		this.recordBlocker("unsupported stdlib member", qualified);
		return this.err(
			`'${qualified}' is only available in js packages`,
			node,
			"move this call to a JS package",
		);
	},

	// `pkg.T` in a type position counts as using the import; a renamed or
	// Go-source stdlib type is emitted under its mangled declaration name, while
	// `_resolvedName` records the underlying class name for JS codegen when `T`
	// is an alias.
	_useQualifiedTypeName(node, named) {
		const name =
			node.name ?? (node.expr ? `${node.expr.name}.${node.field}` : "");
		const dot = name.indexOf(".");
		if (dot <= 0) return;
		const ns = this.globals.lookup(name.slice(0, dot));
		const field = name.slice(dot + 1);
		const mangled = ns?._mangle?.get(field);
		if (mangled) {
			node._stdName = mangled;
			this.info.setStdName(node, mangled);
		} else if (named?.name === field && named.name.includes("$$")) {
			node._stdName = named.name;
			this.info.setStdName(node, named.name);
		}
		if (
			named?.kind === "named" &&
			named.name &&
			(ns?._gofront || ns?._mangle)
		) {
			node._resolvedName = named.name;
			this.info.setResolvedName(node, named.name);
		}
	},

	// `pkg.T` as a composite literal's type (the parser keeps a SelectorExpr):
	// the resolved or error type, or undefined when `node` names no type.
	_resolveSelectorType(node, scope) {
		if (node.expr?.kind !== "Ident" || typeof node.field !== "string") return;
		const named = this._resolveQualifiedType(
			node.expr.name,
			node.field,
			this._positioned(node),
			scope,
			true,
		);
		if (!named || named._tainted) return named;
		// Never reaches checkExpr: tag the qualifier as the package name it is
		// so JS output does not rename it.
		node.expr._isNamespace = true;
		this.info.setNamespace(node.expr, true);
		const inner = { kind: "TypeName", name: `${node.expr.name}.${node.field}` };
		this._inheritConstraintPos(node, inner);
		const resolved = this.resolveTypeNode(inner, scope);
		this._useQualifiedTypeName(node, resolved);
		return resolved;
	},

	// The type `name` names in a type position: a qualified name is decided by
	// what its qualifier is (see `_resolveQualifiedType`).
	_typeOfName(name, node, scope) {
		const dot = name.indexOf(".");
		return dot > 0
			? this._resolveQualifiedType(
					name.slice(0, dot),
					name.slice(dot + 1),
					node,
					scope,
				)
			: this._visibleType(name, scope);
	},

	// `qual.member` where a type is expected: what `qual` is in the file being
	// checked decides the answer. A package resolves `member` among the types
	// it declares (undefined when it has none); an untyped npm import is a
	// js-only value in a wasm or both package; any other value is no type.
	// Reports and returns the error type for the last two, else the type or
	// undefined. `literal` (a composite literal's type) also counts a
	// predeclared value such as `console`, which a type name leaves unknown.
	_resolveQualifiedType(qual, member, node, scope, literal = false) {
		const bad = this._qualifierNotAType(qual, member, node, scope, literal);
		return bad ?? this._visibleType(`${qual}.${member}`, scope);
	},

	_errNotExported(pkg, name, node) {
		return this.err(`name ${name} not exported by package ${pkg}`, node);
	},

	// Whether `name`, declared by another package, is hidden from this one. The
	// generated Go (see `_ungated`) reaches into any package it names.
	_unexportedForeign(name) {
		return this._ungated === 0 && name.length > 0 && !isExported(name);
	},

	_qualifierNotAType(qual, member, node, scope, literal) {
		if (this._ungated > 0) return null;
		const here = scope ?? this.globals;
		const owner = here.lookupScope(qual);
		const bound = owner?.object(qual);
		if (!bound || bound.type?.kind === "typeParam") return null;
		here.lookup(qual);
		if (this._isImportScope(owner) && this._untypedImports.has(qual))
			return this.target === "wasm" || this.target === "both"
				? this._errJsOnly(`${qual}.${member}`, node)
				: null;
		if (bound.type?._gofront && this._unexportedForeign(member))
			return this._errNotExported(qual, member, node);
		// A function that also names a `declare namespace` (`_ns`) names its types.
		const isValue = !["pkg", "type"].includes(bound.kind) && !bound.type?._ns;
		if (isValue && (literal || owner !== this.universe))
			return this.err(`${qual}.${member} is not a type`, node);
		return null;
	},

	// `[N]T` with a named constant (or constant expression) length folds to a number.
	_foldArrayLen(size, scope) {
		const resolve = (name, depth = 0) => {
			const e = depth < 16 ? scope.lookupConstExpr(name) : null;
			return e ? foldConstExpr(e, (n) => resolve(n, depth + 1)) : undefined;
		};
		if (this._reportValueCallLen(size, scope)) return size;
		let n = Number.NaN;
		try {
			const lit = foldConstExpr(size, resolve);
			n = lit ? Number(lit.value) : Number.NaN;
		} catch {
			// fall through to the checker's evaluator
		}
		// `[math.MaxInt8]T`: a package constant the AST folder cannot see.
		if (!Number.isInteger(n))
			n = this._constIntValue(size, scope) ?? Number.NaN;
		if (!Number.isInteger(n)) {
			this._reportNonConstantArrayLen(size, scope);
			return size;
		}
		this._useQualifiedConsts(size);
		if (n >= 0) return n;
		this.err(
			`invalid array length ${exprText(size)} (untyped int constant ${n})`,
			size,
		);
		return 0;
	},

	// `name` written where a type is meant while its nearest binding is a
	// value: Go's `x (local variable) is not a type`. Reports it and returns
	// the error type, or returns null. Generated Go names predeclared types
	// whatever the user bound.
	_valueNamedAsType(name, node, scope) {
		if (!name || !scope || this._ungated !== 0) return null;
		const kind = this._valueKind(name, scope);
		return kind ? this.err(`${name} (${kind}) is not a type`, node) : null;
	},

	// What a diagnostic calls the value `name` names in `scope` (`parameter`,
	// `constant`, ...), or null when its nearest binding is no value. A
	// package-level value counts before it is collected.
	_valueKind(name, scope) {
		return scope.valueKindOf(name) ?? this._packageValueKind(name, scope);
	},

	// What the package declares `name` as, when it is a value and no binding
	// below the package scope (a local type) is nearer; null otherwise.
	_packageValueKind(name, scope) {
		const kind = this._pkgValues?.get(name)?.kind;
		if (!kind) return null;
		const owner = scope.lookupScope(name);
		return !owner || owner === this.universe || owner === this.globals
			? kind
			: null;
	},

	// `[int(5)]T` or `[len("abc")]T` where `int` or `len` names a function,
	// variable or constant: the call is no conversion or builtin, so the
	// length is not constant. Reports it and returns true.
	_reportValueCallLen(size, scope) {
		const call = this._valueCall(size, scope);
		if (!call) return false;
		const name = call.func.name;
		const owner = scope.lookupScope(name);
		if (owner && owner !== this.universe) {
			// Declared already: the call's own error (calling a constant) is
			// the only one, as in Go.
			if (this.info.typeOf(size) === undefined) this.checkExpr(size, scope);
			if (!this.info.typeOf(call)?._tainted)
				this._reportNonConstantArrayLen(size, scope);
			return true;
		}
		this.err(this._earlyValueCallLenText(size, call), size);
		return true;
	},

	// The first call within `expr` (its operands, and the arguments of a
	// conversion or builtin call) whose callee names a value, or null.
	_valueCall(expr, scope) {
		let parts = LENGTH_OPERANDS[expr?.kind]?.(expr);
		if (!parts) {
			if (expr?.kind !== "CallExpr" || expr.func?.kind !== "Ident") return null;
			if (this._callsValue(expr.func.name, scope)) return expr;
			parts = expr.args ?? [];
		}
		for (const part of parts) {
			const inner = this._valueCall(part, scope);
			if (inner) return inner;
		}
		return null;
	},

	// Whether the nearest binding of `name` is a value: a variable, constant
	// or function a block or the package declares (the package's before they
	// are collected), not a type or builtin.
	_callsValue(name, scope) {
		const owner = scope.lookupScope(name);
		if (owner && owner !== this.universe)
			return ["var", "const", "func"].includes(owner.object(name)?.kind);
		return this._pkgValues?.has(name) ?? false;
	},

	// The diagnostic for an array length that calls the package-level value
	// `call.func` while types are collected, before the value is declared.
	_earlyValueCallLenText(size, call) {
		const name = call.func.name;
		const entry = this._pkgValues.get(name);
		const type = this._earlyPackageValueType(name, entry);
		if (entry.kind === "constant")
			return this._earlyConstCallText(name, entry, type);
		const fn = type ? this._deepUnderlying(this.resolveType(type)) : null;
		if (type && fn?.kind !== "func")
			return `invalid operation: cannot call ${name} (variable of type ${typeStr(type)}): ${typeStr(type)} is not a function`;
		return this._nonConstantCallLenText(
			size,
			call,
			entry.decl?.typeParams ? null : fn,
		);
	},

	// `invalid array length f(5) (value of type T): must be constant`, where
	// the result of `fn` types the length only when the call is the length.
	_nonConstantCallLenText(size, call, fn) {
		let whole = size;
		while (whole?.kind === "ParenExpr") whole = whole.expr;
		const ret = whole === call ? fn?.returns?.[0] : null;
		const what = ret
			? ` (${this._operandKind(size, typeStr(ret), false)})`
			: "";
		return `invalid array length ${exprText(size)}${what}: must be constant`;
	},

	// The type of a package-level value before it is collected: a function's
	// signature, a variable's declared or early-known type, a constant's
	// declared type or the untyped type of its value; null when unknown.
	_earlyPackageValueType(name, entry) {
		if (entry.kind === "function") {
			const s = new Scope(this.globals);
			this._injectTypeParams(entry.decl, s, this.globals);
			return this._resolveFuncTypeNode(entry.decl, s);
		}
		if (entry.spec.type)
			return this.resolveTypeNode(entry.spec.type, this.globals);
		if (entry.kind === "package-level variable") {
			const at = entry.spec.names.indexOf(name);
			const init = entry.spec.value?.[at];
			const known = this._earlyExprType(init, this.globals);
			if (known || !init) return known;
			const v = this._constValue(init, this.globals);
			return v ? defaultType(UNTYPED_OF_CONST[v.k]) : null;
		}
		const v = this._earlyConstValue(name);
		return v ? UNTYPED_OF_CONST[v.k] : null;
	},

	// The value of the package-level constant `name` before it is collected
	// (a universe name such as `len` would answer for it), or null.
	_earlyConstValue(name) {
		const init = this.globals.lookupConstExpr(name);
		return init ? this._constValue(init, this.globals) : null;
	},

	// `cannot call len (untyped int constant 1)`, `(constant 1 of type int8)`:
	// a call of a package-level constant described before it is collected.
	_earlyConstCallText(name, entry, type) {
		const v = this._earlyConstValue(name);
		const value = v ? ` ${constValueText(v)}` : "";
		const typeText = type ? typeStr(type) : "constant";
		let what = `constant${value}`;
		if (type && entry.spec.type) what = `constant${value} of type ${typeText}`;
		else if (type) what = `${typeText} constant${value}`;
		return `invalid operation: cannot call ${name} (${what}): ${typeText} is not a function`;
	},

	// A length that is not a constant at all (`[len(s)]T` with a slice, `[n]T`
	// with a variable) cannot size an array.  The operand's type is checked
	// first, so it counts as used.
	_reportNonConstantArrayLen(size, scope) {
		if (this.info.typeOf(size) === undefined) this.checkExpr(size, scope);
		this.err(
			`invalid array length ${exprText(size)} (${this._operandKind(size, typeStr(this.info.typeOf(size)), false)}): must be constant`,
			size,
		);
	},

	// An array length must be an integer constant: `[1 == 1]T`, `["a"]T`,
	// `[nil]T`, `[2.5]T`, `[2i]T` and a typed float constant are rejected.
	_reportNonIntegerArrayLen(size, scope) {
		const what = this._nonIntegerConst(size, scope);
		if (!what) return false;
		this.err(
			`invalid array length ${exprText(size)} (${what}): must be integer`,
			size,
		);
		return true;
	},

	// `pkg.K` inside a folded array length counts as using the import.
	_useQualifiedConsts(node) {
		if (!node || typeof node !== "object") return;
		if (node.kind === "SelectorExpr" && node.expr?.kind === "Ident")
			this.globals.lookup(node.expr.name);
		for (const key of ["expr", "left", "right", "operand"])
			this._useQualifiedConsts(node[key]);
		for (const arg of node.args ?? []) this._useQualifiedConsts(arg);
	},

	_resolveArrayTypeNode(node, scope) {
		if (
			!node.inferLen &&
			this._reportNonIntegerArrayLen(node._sizeExpr ?? node.size, scope)
		)
			return {
				kind: "array",
				size: 0,
				elem: this.resolveTypeNode(node.elem, scope),
			};
		// Fold in place so backends that read the type node see a literal length.
		// The node may come from the parse cache: keep the original expression so
		// a later compile of the same AST still counts `pkg.K` as using `pkg`
		// and still reports an invalid length.
		if (node._sizeExpr) this._foldArrayLen(node._sizeExpr, scope);
		else if (!node.inferLen && node.size?.value === undefined) {
			const n = this._foldArrayLen(node.size, scope);
			if (typeof n === "number") {
				node._sizeExpr = node.size;
				node.size = {
					kind: "BasicLit",
					litKind: "INT",
					value: String(n),
					_line: node.size._line,
					_col: node.size._col,
				};
			}
		}
		return {
			kind: "array",
			size: node.inferLen
				? null
				: node.size?.value !== undefined
					? Number(node.size.value)
					: this._foldArrayLen(node.size, scope),
			elem: this.resolveTypeNode(node.elem, scope),
		};
	},

	// `G[X]`: instantiate a generic named type, or expand a generic alias.
	// Marks an Ident in a type position by the binding it resolves to: JS output
	// emits a declared type under its Go name, and looks a type parameter up by
	// its name, so references to either keep it.  Basic types and alias
	// arguments name no declaration.
	_tagDeclTypeIdent(node, scope) {
		if (BASIC_TYPES[node.name] || node.name === "comparable") return;
		const owner = scope?.lookupScope(node.name);
		const bound = owner?.get(node.name);
		if (bound?.kind === "typeParam") {
			node._namesTypeParam = true;
			this.info.setNamesTypeParam(node, true);
		} else if (bound?.kind === "aliasArg") return;
		// Dot-imported and predeclared types are known by the type table only.
		else if (
			owner
				? owner.object(node.name).kind === "type"
				: this.types.has(node.name)
		) {
			node._namesDeclType = true;
			this.info.setNamesDeclType(node, true);
		}
	},

	_notATypeSelector(node, scope) {
		if (!scope) return ANY;
		const before = this.errors.length;
		this.checkExpr(node, scope);
		if (this.errors.length === before)
			this.err(`${exprText(node)} is not a type`, this._positioned(node));
		return ANY;
	},

	_resolveGenericTypeName(node, scope) {
		const sel = node.expr?.kind === "SelectorExpr" ? node.expr : null;
		const qualified =
			sel?.expr?.kind === "Ident" ? `${sel.expr.name}.${sel.field}` : null;
		const name =
			node.name ??
			(node.expr?.kind === "Ident" ? node.expr.name : null) ??
			qualified;
		const typeArgs = node.typeArgs ?? (node.index ? [node.index] : []);
		const notAType = !qualified && this._valueNamedAsType(name, node, scope);
		if (notAType) return notAType;
		const base = name
			? this._typeOfName(name, node, scope)
			: node.expr
				? this.resolveTypeNode(node.expr, scope)
				: null;
		if (base?._tainted) return base;
		if (!base) return this.err(`Unknown type '${name ?? "?"}'`, node);
		// `__G[int]{}`: the generic's name is an Ident that never reaches checkExpr.
		if (!qualified && node.expr?.kind === "Ident") {
			this.info.setTypeRef(node.expr, true);
			this._tagDeclTypeIdent(node.expr, scope);
		}
		if (qualified) {
			this.globals.lookup(sel.expr.name);
			sel.expr._isNamespace = true;
			this.info.setNamespace(sel.expr, true);
			// `iter.Seq[int](f)`: the selector names the mangled stdlib type.
			this._useQualifiedTypeName(sel, base);
		} else if (name)
			this._useQualifiedTypeName(node.name ? node : node.expr, base);
		if (base.kind === "named" && base._generic?.isAlias) {
			const aliasArgs = typeArgs.map((n) => this.resolveTypeNode(n, scope));
			if (!this._inAliasExpand) {
				this.info.setTypeArgs(node, aliasArgs);
			}
			return this._instantiateGenericAlias(base._generic, aliasArgs, node);
		}
		if (base.kind === "named" && base._generic) {
			const res = this.instantiateGenericType(
				base._generic,
				typeArgs,
				scope,
				node,
			);
			if (!this._inAliasExpand) {
				this.info.setTypeArgs(node, res.typeArgs);
			}
			return res;
		}
		return this.err(`Type '${name ?? "?"}' is not generic`, node);
	},

	// A name repeated within one parameter list of a func type or an
	// interface method (`func(x int, x int)`, `m(x int, x int)`) is
	// redeclared, as in Go. Blank parameters stay exempt.
	_checkParamDupNames(params, at) {
		const seen = new Set();
		for (const p of params ?? []) {
			const name = p.name;
			if (name === "_" || name == null) continue;
			if (seen.has(name)) this.err(`${name} redeclared in this block`, at);
			seen.add(name);
		}
	},

	// A `...` parameter must be the final parameter of its list, in every kind
	// of list: func declarations, literals, func types and interface methods.
	_checkVariadicPlacement(params, at) {
		for (let i = 0; i < (params?.length ?? 0) - 1; i++) {
			if (!params[i].variadic) continue;
			// A func type node carries no position; the parameter's type does.
			const pos = at?.line || at?._line ? at : (params[i].type ?? at);
			this.err("can only use ... with final parameter", pos);
			return;
		}
	},

	// Go's recursive-type rule: a named type's underlying type may not contain
	// the type itself through struct fields (embedded ones included) or array
	// elements; pointer, slice, map, chan, func, interface and type-parameter
	// types break a cycle. The walk runs after every type declaration resolves,
	// so a cycle through a type collected later (a mutual pair) is found when
	// that declaration lands.
	_checkTypeCycles() {
		for (const t of this.types.values()) {
			if (t?.kind !== "named" || t._cycleBroken || this._importedTypes.has(t))
				continue;
			this._walkTypeCycle(t, [], []);
		}
	},

	// Walks `typ` looking for a path back into `nest`; `path` is the chain from
	// the root. Returns false when a cycle was reported and the walk stopped.
	_walkTypeCycle(typ, nest, path) {
		switch (typ?.kind) {
			case "array":
				return this._walkTypeCycle(typ.elem, nest, path);
			case "struct":
				for (const ft of typ.fields.values())
					if (!this._walkTypeCycle(ft, nest, path)) return false;
				return true;
			case "named": {
				if (typ._cycleBroken) return true;
				if (nest.includes(typ)) {
					this._reportTypeCycle(typ, path);
					return false;
				}
				// A forward reference: its declaration has not resolved yet.
				if (typ.underlying == null) return true;
				return this._walkTypeCycle(
					typ.underlying,
					[...nest, typ],
					[...path, typ],
				);
			}
			// pointer, slice, map, chan, func, interface, basic and typeParam
			// types all break a cycle.
			default:
				return true;
		}
	},

	// Reports the cycle and breaks the graph: the type becomes an error type,
	// so later passes (identity, comparability, codegen) never recurse forever
	// over the cyclic graph.
	_reportTypeCycle(t, path) {
		t._cycleBroken = true;
		t.underlying = ERROR;
		const at = t._declNode ?? t._genericOf?.declNode ?? t;
		const start = path.indexOf(t);
		const cycle = start >= 0 ? path.slice(start) : [t];
		if (cycle.length === 1)
			this.err(`invalid recursive type: ${t.name} refers to itself`, at);
		else this.err(`invalid recursive type ${t.name}`, at);
	},

	_resolveFuncTypeNode(node, scope) {
		this._checkVariadicPlacement(node.params, node);
		this._checkParamDupNames(
			[...(node.params ?? []), ...(node.returnType?._namedReturns ?? [])],
			node,
		);
		const params = node.params.map((p) => this.resolveTypeNode(p.type, scope));
		const returns = node.returnType
			? [this.resolveTypeNode(node.returnType, scope)]
			: [VOID];
		const fn = { kind: "func", params, returns };
		if (node.params.at(-1)?.variadic) fn.variadic = true;
		return fn;
	},

	// The type `name` names where `scope` is checked: a type declared in a
	// function or block is not visible outside of it.
	_visibleType(name, scope) {
		if (
			!this._localTypesVisible &&
			this._localTypes.has(name) &&
			scope &&
			scope.lookupObject(name)?.kind !== "type"
		)
			return undefined;
		return this._typeNamed(name);
	},

	// The type the name `name` (a bare or `pkg.`-qualified type name written in
	// source) stands for in the file being checked. A name an import
	// registered resolves only in a file that binds it; the type table itself
	// spans the build. Resolving a declaration from another package (see
	// `_inDeclContext`) sees every name, as that package's own scope is not
	// this checker's.
	_typeNamed(name) {
		// A generic declaration from another package names what that package
		// imports (`lib.Num`): its own table comes before this file's, whose
		// imports may bind the same name to another package's type.
		if (this._ownerPkg !== this._pkgId) {
			const foreign = this._foreignType(this._ownerPkg, this._ownerFile, name);
			if (foreign) return foreign;
		}
		if (this._ungated === 0 && this._importKeys.has(name)) {
			const imported = this._importedType(this.globals.parent, name);
			if (imported) return imported;
			// No import of this file binds it: the package's own declaration of
			// the name stands, which another file's import does not hide.
			const own = this.types.get(name);
			return this._importBound.has(own) ? undefined : own;
		}
		const found = this.types.get(name);
		// A generic declaration from another package may name a package only
		// that package imports (`lib.Num`).
		if (found || this._ungated === 0) return found;
		return this._foreignType(this._ownerPkg, this._ownerFile, name);
	},

	// The type `ns.field` names when `ns` is a package qualifier and the file
	// being checked binds that type. A `.d.ts` interface or class is a value's
	// type, not a qualifier: `x.Foo` selects its property even where `N.Foo`
	// is bound for an `N` that shares its name.
	_qualifiedType(ns, field) {
		if (ns._dtsType) return undefined;
		return this._typeNamed(`${ns.name}.${field}`);
	},

	// Runs `fn` to resolve the type nodes of `declNode`: in the scope of the
	// file that declares it, or with every import name visible when another
	// package declares it.
	_inDeclContext(declNode, fn) {
		const ownerPkg = this._ownerPkg;
		const ownerFile = this._ownerFile;
		this._ownerPkg = declPackages.get(declNode) ?? this._pkgId;
		this._ownerFile = declFiles.get(declNode) ?? null;
		try {
			return this._inDeclFile(declNode, fn);
		} finally {
			this._ownerPkg = ownerPkg;
			this._ownerFile = ownerFile;
		}
	},

	_inDeclFile(declNode, fn) {
		const file = this._declFiles.get(declNode);
		if (file === undefined) {
			this._ungated++;
			try {
				return fn();
			} finally {
				this._ungated--;
			}
		}
		return this._atFile(file, () => {
			const ungated = this._ungated;
			this._ungated = 0;
			try {
				return fn();
			} finally {
				this._ungated = ungated;
			}
		});
	},

	resolveTypeNodeName(node, scope) {
		if (!node) return ANY;
		if (node.kind === "TypeName" || node.kind === "GenericTypeName") {
			const named = this._typeOfName(node.name, node, scope);
			if (named) return named;
		}
		return this.resolveTypeNode(node, scope);
	},

	_noteStructOwnField(name, own, at) {
		if (!name || name === "_") return;
		if (own.has(name)) this.err(`${name} redeclared`, at);
		else own.add(name);
	},

	// A bare use of a generic type: declared generic, not yet instantiated,
	// not a recovered error type, and outside a gated build.
	_isBareGeneric(t) {
		return (
			t.kind === "named" &&
			t._generic &&
			!t._genericOf &&
			!t._tainted &&
			this._ungated === 0
		);
	},

	// A generic type is only a type once instantiated: every bare use — var,
	// parameter, field, receiver, conversion — reports it, as in Go.
	_genericTypeNameUse(named, node) {
		const written = node.name ?? exprText(node);
		const params = named._generic?.declNode?.typeParams ?? [];
		const args = params.length
			? `[${params
					.map((tp) =>
						tp.constraint
							? `${tp.name} ${typeNodeText(tp.constraint)}`
							: tp.name,
					)
					.join(", ")}]`
			: "";
		return this.err(
			`cannot use generic type ${written}${args} without instantiation`,
			node,
		);
	},

	// Go: an embedded field may not be a pointer to an interface. Runs after
	// every type declaration resolves: an embedded pointer's base may be
	// collected after the struct embedding it, because indirection does not
	// block dependency order. Covers both named and anonymous structs.
	_checkEmbeddedPointerFields() {
		for (const f of this._embeddedPtrFields ?? []) {
			const u = this._deepUnderlying(f.type.base);
			if (u?.kind === "interface") {
				const saved = [this._currentFile, this._currentSource];
				this._currentFile = f.file;
				this._currentSource = f.source;
				this.err(
					"embedded field type cannot be a pointer to an interface",
					f.astType,
				);
				[this._currentFile, this._currentSource] = saved;
			}
		}
	},

	_resolveStructType(node, scope) {
		const fields = new Map();
		const owners = new Map();
		const own = new Set();
		const embeds = [];
		const structFields = [];
		for (const f of node.fields) {
			const ft = this.resolveTypeNode(f.type, scope);
			structFields.push({
				names: f.names,
				type: ft,
				tag: f.tag ?? null,
				embedded: Boolean(f.embedded),
				...(f.embeddedName && { embeddedName: f.embeddedName }),
				astType: f.type,
			});
			if (f.embedded) {
				if (ft.kind === "pointer") {
					if (!this._embeddedPtrFields) this._embeddedPtrFields = [];
					this._embeddedPtrFields.push({
						type: ft,
						astType: f.type,
						file: this._currentFile,
						source: this._currentSource,
					});
				}
				const inner = ft.kind === "pointer" ? ft.base : ft;
				const embedName = (
					f.embeddedName ??
					f.astType?.name ??
					f.type?.name ??
					f.type?.base?.name ??
					(inner.kind === "named" ? inner.name : "")
				)
					.split(".")
					.pop();
				if (embedName) {
					this._noteStructOwnField(embedName, own, f);
					fields.set(embedName, ft);
					owners.set(embedName, this._ownerPkg);
				}
				const base = this._deepUnderlying(inner);
				if (base?.kind === "struct") {
					for (const [k, v] of base.fields.entries()) {
						fields.set(k, v);
						const owner = base._fieldOwner?.get(k);
						if (owner === undefined) owners.delete(k);
						else owners.set(k, owner);
					}
				}
				embeds.push(ft);
			} else {
				for (const n of f.names) {
					this._noteStructOwnField(n, own, f);
					fields.set(n, ft);
					owners.set(n, this._ownerPkg);
				}
			}
		}
		const struct = {
			kind: "struct",
			fields,
			_fieldOwner: owners,
			methods: new Map(),
			_embeds: embeds,
			_structFields: structFields,
		};
		if (embeds.length > 0) this._registerEmbedder(struct);
		return struct;
	},

	_resolveInterfaceType(node, scope) {
		this._markInterfaceElements(node);
		const methods = new Map();
		for (const m of node.methods) {
			this._checkVariadicPlacement(m.params, m);
			this._checkParamDupNames(
				[...(m.params ?? []), ...(m.returnType?._namedReturns ?? [])],
				m,
			);
			const params = m.params.map((p) => this.resolveTypeNode(p.type, scope));
			const returns = m.returnType
				? [this.resolveTypeNode(m.returnType, scope)]
				: [VOID];
			const isVariadic =
				m.params.length > 0 && m.params[m.params.length - 1].variadic;
			const mType = { kind: "func", params, returns, _pkgId: this._ownerPkg };
			if (isVariadic) mType.variadic = true;
			methods.set(m.name, mType);
		}
		// Embedded interfaces that carry a type set (`interface{ Integer }`):
		// kept so type-parameter operator checks can follow them.
		const typeSetEmbeds = [];
		// `interface{ comparable; ... }`: the type set is restricted to
		// comparable types (directly or through an embedded constraint).
		let comparable = false;
		for (const embed of node.embeds ?? []) {
			if (this._mergeInterfaceEmbed(embed, scope, methods, typeSetEmbeds))
				comparable = true;
		}
		const result = { kind: "interface", methods };
		for (const union of [node.unionConstraint, ...(node.extraUnions ?? [])])
			if (union) this._checkApproxTerms(union, scope);
		if (node.unionConstraint) {
			result.unionConstraint = node.unionConstraint;
			result._unionText = typeNodeText(node.unionConstraint);
			result._unionScope = scope;
		}
		// A further union element is its own type set, intersected with the rest.
		for (const union of node.extraUnions ?? []) {
			typeSetEmbeds.push({
				kind: "interface",
				methods: new Map(),
				unionConstraint: union,
				_unionText: typeNodeText(union),
				_unionScope: scope,
			});
		}
		if (typeSetEmbeds.length > 0) result._typeSetEmbeds = typeSetEmbeds;
		if (comparable) result._comparable = true;
		return result;
	},

	// Folds one embedded element of an interface into `methods` and
	// `typeSetEmbeds`; returns true when it makes the interface comparable-only.
	_mergeInterfaceEmbed(embed, scope, methods, typeSetEmbeds) {
		const resolved = this.resolveTypeNode(embed, scope);
		const base = this._deepUnderlying(resolved);
		if (base === COMPARABLE) return true;
		if (base?.kind !== "interface") {
			if (resolved?.kind === "typeParam")
				this.err("term cannot be a type parameter", embed);
			else if (!isAny(resolved))
				this.err(`cannot embed non-interface type ${typeStr(resolved)}`, embed);
			return false;
		}
		for (const [mName, mType] of base.methods) {
			if (!methods.has(mName)) methods.set(mName, mType);
		}
		if (base.unionConstraint || base._typeSetEmbeds) typeSetEmbeds.push(base);
		return Boolean(base._comparable);
	},

	// ── Generics — substitution, instantiation, inference ────────────

	substituteType(type, map) {
		if (!type) return type;
		if (type.kind === "typeParam") {
			// A type argument is a Go type: one inferred from a function
			// JavaScript implements (`apply(console.log)`) is called as Go calls
			// it, so a value stored as it is a Go destination (`_markGoDest`).
			// It keeps the arguments the function may be called with.
			const arg = map.get(type.name);
			if (arg?._hostFunc !== true) return arg ?? type;
			const { _hostFunc, ...go } = arg;
			return go;
		}
		const gen = SUBSTITUTE_DISPATCH[type.kind];
		return gen ? gen(this, type, map) : type;
	},

	instantiateGenericFunc(genericType, typeArgs) {
		const map = new Map();
		for (let i = 0; i < genericType.typeParams.length; i++)
			map.set(genericType.typeParams[i].name, typeArgs[i] ?? ANY);
		return this.substituteType(genericType.underlying, map);
	},

	instantiateGenericType(generic, typeArgNodes, scope, node = null) {
		const typeArgs = typeArgNodes.map((n) => this.resolveTypeNode(n, scope));
		this._checkGenericTypeArgs(generic, typeArgs, node);
		return this.instantiateGenericWithArgs(generic, typeArgs);
	},

	// The constraint of `typeParams[i]` is written in the declaring package and
	// may name the declaration's own type parameters (`T Cmp[T]`,
	// `PT interface{ *T }`), so it resolves with those bound to `typeArgs`.
	_checkTypeArgConstraint(generic, typeArgs, i, at) {
		const { typeParams, declNode } = generic;
		const tp = typeParams[i];
		if (!tp.constraint || typeArgs[i]?._tainted) return;
		const scope = this._typeArgScope(typeParams, typeArgs, this.globals);
		const constraint = this._inDeclContext(declNode, () =>
			this.resolveTypeNode(tp.constraint, scope),
		);
		this.checkConstraint(typeArgs[i], constraint, at, {
			typeParams,
			typeArgs,
			name: tp.name,
			scope,
			typeSets: true,
		});
	},

	// Arity and constraints of `generic` (a generic defined type or alias)
	// instantiated with `typeArgs`. While package types are collected the
	// constraint interfaces may not have their methods yet, so the check waits
	// for the end of declaration collection.
	_checkGenericTypeArgs(generic, typeArgs, node) {
		const { typeParams, declNode } = generic;
		const at = node ?? declNode;
		if (typeArgs.length !== typeParams.length) {
			this.err(
				`got ${typeArgs.length} type arguments but ${declNode.name} has ${typeParams.length} type parameters`,
				at,
			);
			return;
		}
		if (!typeParams.some((tp) => tp.constraint)) return;
		if (this._collectingTypes || this._methodsPending) {
			this._pendingConstraintUses.push({
				genericArgs: [generic, typeArgs],
				node: at,
				file: this._currentFile,
				source: this._currentSource,
			});
			return;
		}
		for (let i = 0; i < typeParams.length; i++)
			this._checkTypeArgConstraint(generic, typeArgs, i, at);
	},

	// The instantiation state this checker keeps for `generic`. A generic type
	// of an imported package is shared with every checker that imports it (and
	// is immutable once its package is cached), so none of the state is
	// written onto the descriptor.
	_instState(generic) {
		let state = this._genericState.get(generic);
		if (!state) {
			state = {
				instances: new Map(),
				building: [],
				buildSizes: [],
				cycleReported: false,
				syncDepth: 0,
			};
			this._genericState.set(generic, state);
		}
		return state;
	},

	// One instance per type-argument list.  The instance is cached before its
	// fields are resolved, so a field that names the instance again (`Next
	// *List[T]`, `Children []Tree[T]`, or a cycle through another generic type)
	// reaches the same object instead of recursing forever.
	instantiateGenericWithArgs(generic, typeArgs) {
		const key = typeArgs.map(instanceKey).join(",");
		const state = this._instState(generic);
		const cached = state.instances.get(key);
		if (cached) {
			this._syncInstanceMethods(generic, cached);
			return cached;
		}
		// `type T[X any] struct{ n *T[[]X] }` asks for T[[]X], then T[[][]X], and
		// so on: an instance still being built that keeps asking for a larger
		// one never settles.
		const building = state.building;
		const size = typeArgs.reduce((n, a) => n + typeSize(a), 0);
		// A request for a larger instance while one is being built never
		// settles (`T[X]` containing `T[[]X]`), and doubling forms such as
		// `T[Pair[X, X]]` blow up long before a depth limit is reached.
		const top = state.buildSizes[state.buildSizes.length - 1];
		// Inside a method of `G[T]`, `G[[]T]` makes every instance ask for a
		// larger one, even if the method is never called.
		const growsReceiver =
			this._recvGeneric === generic &&
			typeArgs.some((a) =>
				nestsTypeParam(a, this._recvParams ?? generic.typeParams),
			);
		if (
			growsReceiver ||
			building.length >= MAX_INSTANTIATION_DEPTH ||
			state.syncDepth >= MAX_INSTANTIATION_DEPTH ||
			(top !== undefined && size > top)
		) {
			if (!state.cycleReported) {
				state.cycleReported = true;
				this.err(
					`instantiation cycle: ${generic.declNode.name} instantiates itself with ever larger type arguments`,
					generic.declNode,
				);
			}
			return ANY;
		}
		const map = new Map();
		for (let i = 0; i < generic.typeParams.length; i++)
			map.set(generic.typeParams[i].name, typeArgs[i] ?? ANY);
		const pkgName = generic.declNode?._pkgName ?? generic._pkgName;
		const named = {
			kind: "named",
			name: generic.declNode.name,
			...(pkgName && { _pkgName: pkgName }),
			typeArgs,
			underlying: null,
			_genericOf: generic,
		};
		state.instances.set(key, named);
		// Resolve the declaration with its type params in scope (as typeParams,
		// never as value symbols), then substitute the concrete arguments.
		const typeScope = new Scope(this.globals);
		for (const tp of generic.typeParams) typeScope.defineType(tp.name, tp);
		building.push(key);
		state.buildSizes.push(size);
		let instantiated;
		try {
			const underlying = this._inDeclContext(generic.declNode, () =>
				this.resolveTypeNode(generic.declNode.type, typeScope),
			);
			instantiated = this.substituteType(underlying, map);
			// `type W[T any] V[T]`: W[int]'s underlying type is V[int]'s.
			if (instantiated.kind === "named")
				instantiated = this._underlyingOver(instantiated, generic.declNode);
			instantiated = this._definedEmptyInterface(
				instantiated,
				generic.declNode,
			);
		} finally {
			building.pop();
			state.buildSizes.pop();
		}
		if (instantiated.kind === "struct") {
			instantiated.name = generic.declNode.name;
			instantiated.typeArgs = typeArgs;
			if (!instantiated.methods) instantiated.methods = new Map();
		}
		named.underlying = instantiated;
		named.methods = instantiated.methods ?? new Map();
		named._instMap = map;
		this._syncInstanceMethods(generic, named);
		return named;
	},

	// Methods are collected after types, so an instance created earlier picks
	// up the methods declared since.
	_syncInstanceMethods(generic, named) {
		const methods = named.methods;
		this._syncing ??= new WeakSet(); // kept off the (stored) instance type
		if (!methods || !named._instMap || this._syncing.has(named)) return;
		// A method signature that names the instance reaches this again.
		// `func (s Stack[T]) Wrap() Stack[[]T]` makes every instance's methods
		// ask for a larger instance: count the nesting to diagnose it.
		this._syncing.add(named);
		const state = this._instState(generic);
		state.syncDepth++;
		try {
			for (const [mName, mType] of generic.methods ?? [])
				if (!methods.has(mName))
					methods.set(mName, this.substituteType(mType, named._instMap));
			// Methods promoted from embedded structs (`Outer[T]` embedding `Base`).
			this._promoteEmbeddedInto(named.underlying);
		} finally {
			state.syncDepth--;
			this._syncing.delete(named);
		}
	},

	// A[X] for `type A[P any] = T`: resolve T with each P bound to the
	// concrete X, so A[int] is exactly T[int] (generic named types inside T
	// are instantiated normally and keep their identity).
	_instantiateGenericAlias(generic, typeArgs, node = null) {
		const { typeParams, declNode } = generic;
		if (typeArgs.length !== typeParams.length) {
			return this.err(
				`got ${typeArgs.length} type arguments but ${declNode.name} has ${typeParams.length} type parameters`,
				declNode,
			);
		}
		this._checkGenericTypeArgs(generic, typeArgs, node);
		const aliasScope = new Scope(this.globals);
		for (let i = 0; i < typeParams.length; i++) {
			const tp = typeParams[i];
			aliasScope.define(tp.name, { kind: "aliasArg", type: typeArgs[i] });
		}
		this._inAliasExpand = (this._inAliasExpand ?? 0) + 1;
		try {
			return this._inDeclContext(declNode, () =>
				this.resolveTypeNode(declNode.type, aliasScope),
			);
		} finally {
			this._inAliasExpand--;
		}
	},

	// `explicit` seeds the leading type arguments of a partial instantiation
	// (`F[int](x)`); the rest are inferred from the call arguments.
	// `scope` resolves the type parameters of the calling function, so an
	// argument of type `S ~[]E` unifies through its core type.
	inferTypeArgs(genericType, argTypes, explicit = [], scope = null) {
		return this._inGenericDecl(genericType, () =>
			this._inferTypeArgsIn(genericType, argTypes, explicit, scope),
		);
	},

	// Runs `fn` for the generic declaration `generic`: another package's
	// constraints name that package's imports (`lib.Num`), so they resolve in
	// its context, as for a generic type (see `_checkTypeArgConstraint`).
	_inGenericDecl(generic, fn) {
		const decl = generic.declNode;
		if (
			!decl ||
			(declPackages.get(decl) === this._ownerPkg &&
				(declFiles.get(decl) ?? null) === this._ownerFile)
		)
			return fn();
		return this._inDeclContext(decl, fn);
	},

	_inferTypeArgsIn(genericType, argTypes, explicit, scope) {
		const map = new Map();
		const saved = this._inferScope;
		this._inferScope = scope;
		try {
			return this._inferTypeArgs(genericType, argTypes, explicit, map);
		} finally {
			this._inferScope = saved;
		}
	},

	_inferTypeArgs(genericType, argTypes, explicit, map) {
		for (let i = 0; i < explicit.length; i++)
			map.set(genericType.typeParams[i].name, explicit[i]);
		const params = genericType.underlying.params;
		// Every argument past the last parameter is one of a variadic one's.
		const count = genericType.underlying.variadic
			? argTypes.length
			: Math.min(params.length, argTypes.length);
		this._inferConflict = null;
		map.fixed = new Set(map.keys());
		map.collecting = true;
		for (let i = 0; i < count; i++) {
			this._inferFromPair(
				params[Math.min(i, params.length - 1)],
				argTypes[i],
				map,
			);
			if (map.conflict && map.conflict.index === undefined)
				map.conflict.index = i;
		}
		map.collecting = false;
		this._inferConflict = map.conflict && {
			...map.conflict,
			argCount: argTypes.length,
		};
		this._inferFromCoreTypes(genericType.typeParams, map);
		for (const tp of genericType.typeParams) {
			if (!map.has(tp.name)) return null;
		}
		return genericType.typeParams.map((tp) => defaultType(map.get(tp.name)));
	},

	// Constraint type inference: a type parameter `S` constrained by `~[]E`
	// whose argument is known unifies `E` with that argument's element type.
	_inferFromCoreTypes(typeParams, map) {
		const scope = new Scope(this.globals);
		for (const tp of typeParams) scope.defineType(tp.name, tp);
		for (let round = 0; round < typeParams.length; round++) {
			const before = map.size;
			for (const tp of typeParams) {
				const arg = map.get(tp.name);
				if (!tp.constraint) continue;
				if (!arg) {
					this._inferFromPointerCore(tp, typeParams, map, scope);
					continue;
				}
				const terms = this._constraintTerms(tp, new Set(), scope);
				if (terms?.length !== 1) continue;
				const argUnder =
					this._coreOfTypeParam(arg) ??
					this._deepUnderlying(this.resolveType(arg));
				if (argUnder) this._inferFromPair(terms[0], argUnder, map);
			}
			if (map.size === before) break;
		}
	},

	// An unbound type parameter whose constraint has the single exact term
	// `*T` (`P interface{ *T; M() }`) is the pointer type, once `T` is known.
	_inferFromPointerCore(tp, typeParams, map, scope) {
		const terms = this._constraintTerms(tp, new Set(), scope);
		if (terms?.length !== 1 || terms[0]?.kind !== "pointer") return;
		const free = new Set(
			typeParams.filter((p) => !map.has(p.name)).map((p) => p.name),
		);
		const inferred = this.substituteType(terms[0], map);
		const mentionsFree = (t) =>
			t?.kind === "typeParam"
				? free.has(t.name)
				: t?.kind === "pointer"
					? mentionsFree(t.base)
					: false;
		if (!mentionsFree(inferred) && inferred.kind === "pointer")
			map.set(tp.name, inferred);
	},

	_inferFromFuncPair(paramType, argType, map) {
		for (
			let i = 0;
			i < paramType.params.length && i < argType.params.length;
			i++
		)
			this._inferFromPair(paramType.params[i], argType.params[i], map);
		for (
			let i = 0;
			i < paramType.returns.length && i < argType.returns.length;
			i++
		)
			this._inferFromPair(paramType.returns[i], argType.returns[i], map);
	},

	_inferFromStructuredPair(paramType, argType, map) {
		if (paramType.kind === "slice" && argType.kind === "slice")
			this._inferFromPair(paramType.elem, argType.elem, map);
		if (paramType.kind === "array" && argType.kind === "array")
			this._inferFromPair(paramType.elem, argType.elem, map);
		if (paramType.kind === "pointer" && argType.kind === "pointer")
			this._inferFromPair(paramType.base, argType.base, map);
		if (paramType.kind === "map" && argType.kind === "map") {
			this._inferFromPair(paramType.key, argType.key, map);
			this._inferFromPair(paramType.value, argType.value, map);
		}
		if (paramType.kind === "func" && argType.kind === "func")
			this._inferFromFuncPair(paramType, argType, map);
		this._inferFromAggregatePair(paramType, argType, map);
	},

	_inferFromAggregatePair(paramType, argType, map) {
		if (paramType.kind === "tuple" && argType.kind === "tuple") {
			for (
				let i = 0;
				i < paramType.types.length && i < argType.types.length;
				i++
			)
				this._inferFromPair(paramType.types[i], argType.types[i], map);
		}
		if (paramType.kind === "struct" && argType.kind === "struct") {
			const [pf, af] = [paramType._structFields, argType._structFields];
			if (pf && af && pf.length === af.length)
				for (const [i, f] of pf.entries())
					this._inferFromPair(f.type, af[i].type, map);
		}
	},

	// An argument whose type is a type parameter of the calling function
	// (`S ~[]E`) unifies through its core type: that type, or null.
	// `paramType` (optional) is the parameter it is matched against; a bare
	// type parameter takes the argument as it is.
	_coreOfTypeParam(argType, paramType = null) {
		if (argType.kind !== "typeParam" || !this._inferScope) return null;
		if (paramType?.kind === "typeParam") return null;
		return this._coreType(argType, this._inferScope);
	},

	// Two typed arguments bound to one type parameter must have the same type
	// (a defined type and a literal of its underlying type, or channels that
	// differ in direction only, unify too). The first mismatch is kept for
	// `_reportInferConflict`.
	_noteInferConflict(tp, prev, arg, map) {
		if (!map.collecting || map.conflict || map.fixed.has(tp.name)) return;
		if (!this._unifies(prev, arg)) map.conflict = { name: tp.name, prev, arg };
	},

	// Whether two argument types may bind the same type parameter. Anything
	// untyped, nil, unknown or JS-dynamic is left to the assignment check.
	_unifies(prev, arg) {
		const open = (t) =>
			t.kind === "untyped" ||
			t._tainted ||
			isNil(t) ||
			(isAny(t) && !t._declared) ||
			t.kind === "chan";
		if (open(prev) || open(arg) || identical(prev, arg)) return true;
		const [def, lit] = prev.kind === "named" ? [prev, arg] : [arg, prev];
		return (
			def.kind === "named" &&
			lit.kind !== "named" &&
			identical(this._deepUnderlying(def), lit)
		);
	},

	// Reports the argument that did not match the type already inferred for a
	// type parameter of the call `expr`; false when the inference had none.
	_reportInferConflict(expr, callee) {
		const c = this._inferConflict;
		const arg =
			c && expr.args?.length === c.argCount ? expr.args[c.index] : null;
		if (!c || !arg || arg._spread) return false;
		this.err(
			`in call to ${callee}, type ${typeStr(c.arg)} of ${exprText(arg)} does not match inferred type ${typeStr(c.prev)} for ${c.name}`,
			arg,
		);
		return true;
	},

	_inferFromPair(paramType, argType, map) {
		if (!paramType || !argType) return;
		argType = this._coreOfTypeParam(argType, paramType) ?? argType;
		if (paramType.kind === "typeParam") {
			const prev = map.get(paramType.name);
			if (!prev || untypedWins(prev, argType)) map.set(paramType.name, argType);
			else this._noteInferConflict(paramType, prev, argType, map);
			return;
		}
		if (paramType.kind === "named" && paramType.typeArgs) {
			// `iter.Seq[E]` against `iter.Seq[int]`: unify the type arguments;
			// against any other type, its underlying type.
			if (argType.kind === "named" && argType.name === paramType.name) {
				const args = argType.typeArgs ?? [];
				for (let i = 0; i < paramType.typeArgs.length; i++)
					this._inferFromPair(paramType.typeArgs[i], args[i], map);
				return;
			}
			paramType = paramType.underlying;
		}
		if (argType.kind === "named" && argType.underlying)
			argType = argType.underlying;
		this._inferFromStructuredPair(paramType, argType, map);
	},

	// `label` names a defined constraint (`Exact`) the union belongs to.
	_checkUnionConstraint(typeArg, constraint, node, label = null) {
		if (typeArg?._tainted || this._unionAccepts(typeArg, constraint, new Set()))
			return;
		const pattern = this._lonePatternTerm(constraint);
		if (pattern) {
			const { name } = this._approxCtx;
			const text = `~${typeStr(pattern)}`;
			this.err(
				this._mentionsTypeParam(pattern)
					? `${name} (type ${typeStr(typeArg)}) does not satisfy ${text}`
					: `${typeStr(typeArg)} does not satisfy ${text}`,
				node,
			);
			return;
		}
		const spelled = constraint.terms.map((t) => this._termText(t));
		if (typeArg?.kind === "typeParam" && spelled.every(Boolean)) {
			// Go names the callee's parameter when the constraint has a core
			// type (inference unifies with it), else only the argument.
			const who = this._hasCoreType(constraint)
				? `${this._approxCtx?.name ?? typeArg.name} (type ${typeStr(typeArg)})`
				: typeStr(typeArg);
			this.err(`${who} does not satisfy ${label ?? spelled.join(" | ")}`, node);
			return;
		}
		this.err(`type ${typeStr(typeArg)} does not satisfy constraint`, node);
	},

	// Whether every type of a constraint's type set has one underlying type.
	_hasCoreType(constraint) {
		const unders = (this._constraintTerms(constraint, new Set()) ?? []).map(
			(t) => this._deepUnderlying(t),
		);
		return unders.length > 0 && unders.every((u) => identical(u, unders[0]));
	},

	// A union term as written (`~int`, `string`); null for a composite one.
	_termText(term) {
		const t = term.resolved ?? (term.type?.kind === "TypeName" && term.type);
		const name = t && (t.kind === "TypeName" ? t.name : typeStr(t));
		return name ? `${term.approx ? "~" : ""}${name}` : null;
	},

	// The one approximation term over a composite type that a constraint
	// consists of (`~[]E`), with the bound type arguments substituted; null for
	// any other constraint.
	_lonePatternTerm(union) {
		const ctx = this._approxCtx;
		const term = union.terms.length === 1 ? union.terms[0] : null;
		if (!ctx || !term?.approx || term.type?.kind === "TypeName") return null;
		return this._approxPattern(term, ctx);
	},

	_approxPattern(term, ctx) {
		const scope = new Scope(ctx.scope);
		for (const tp of ctx.typeParams) scope.defineType(tp.name, tp);
		return this.substituteType(
			this.resolveTypeNode(term.type, scope),
			ctx.bindings,
		);
	},

	_mentionsTypeParam(t) {
		if (!t || typeof t !== "object") return false;
		if (t.kind === "typeParam") return true;
		return [
			t.elem,
			t.key,
			t.value,
			t.base,
			...(t._structFields?.map((f) => f.type) ?? []),
			...(t.params ?? []),
			...(t.returns ?? []),
		].some((c) => this._mentionsTypeParam(c));
	},

	// Whether `arg` has the structure of `pattern`, where a type parameter in
	// the pattern that no type argument binds matches any type.
	_structMatches(arg, pattern) {
		if (!pattern || pattern.kind === "typeParam") return true;
		if (!this._mentionsTypeParam(pattern)) return identical(arg, pattern);
		return arg?.kind === pattern.kind && this._shapeMatches(arg, pattern);
	},

	_shapeMatches(arg, pattern) {
		const m = (a, p) => this._structMatches(a, p);
		switch (pattern.kind) {
			case "slice":
			case "pointer":
				return m(arg.elem ?? arg.base, pattern.elem ?? pattern.base);
			case "array":
				return arg.size === pattern.size && m(arg.elem, pattern.elem);
			case "chan":
				return arg.dir === pattern.dir && m(arg.elem, pattern.elem);
			case "map":
				return m(arg.key, pattern.key) && m(arg.value, pattern.value);
			case "func":
				return this._funcMatches(arg, pattern);
			case "struct":
				return this._structFieldsMatch(arg, pattern);
			default:
				return true;
		}
	},

	_funcMatches(arg, pattern) {
		const all = (xs, ys) =>
			xs.length === ys.length &&
			xs.every((x, i) => this._structMatches(x, ys[i]));
		return (
			Boolean(arg.variadic) === Boolean(pattern.variadic) &&
			all(arg.params, pattern.params) &&
			all(arg.returns, pattern.returns)
		);
	},

	_structFieldsMatch(arg, pattern) {
		const [af, pf] = [arg._structFields, pattern._structFields];
		if (!af || !pf || af.length !== pf.length) return false;
		const names = (f) => (f.names ?? []).join("|");
		return pf.every(
			(f, i) =>
				Boolean(f.embedded) === Boolean(af[i].embedded) &&
				names(f) === names(af[i]) &&
				this._structMatches(af[i].type, f.type),
		);
	},

	// Whether `typeArg` is in the type set of a union: some term holds it.
	// `scope` resolves the names its terms mention. `approx` asks for every
	// type with `typeArg`'s underlying type (a `~int` term of a type parameter
	// argument's own set).
	_unionAccepts(typeArg, union, active, scope = this.globals, approx = false) {
		const inside = this._typeParamInside(typeArg, (t, a) =>
			this._unionAccepts(t, union, active, scope, a),
		);
		if (inside !== undefined) return inside;
		return union.terms.some((term) => {
			// `~[]E` may mention a type parameter that is not in `scope`, so an
			// approximation term is resolved (and compared) only when it names
			// a type.
			if (!term.resolved && term.approx && term.type?.kind !== "TypeName") {
				const ctx = this._approxCtx;
				if (!ctx || typeArg?.kind === "typeParam") return true;
				const under = this._deepUnderlying(typeArg);
				return this._structMatches(under, this._approxPattern(term, ctx));
			}
			const t = term.resolved ?? this.resolveTypeNode(term.type, scope);
			return this._termAccepts(typeArg, t, term.approx, active, approx);
		});
	},

	// One union term: a named interface contributes its own type set
	// (`S | U` with `type S interface{ ~int }`), `~T` any type with the
	// underlying type of `T`, and `T` exactly `T`. With `argApprox` the
	// argument stands for every type with its underlying type, which only an
	// approximation term holds.
	_termAccepts(typeArg, t, approx, active, argApprox = false) {
		const base =
			t?.kind === "named"
				? (this.resolveType(t.underlying) ?? t.underlying)
				: t;
		if (base?.kind === "interface")
			return this._interfaceAccepts(typeArg, base, active, argApprox);
		if (!approx) return !argApprox && identical(typeArg, t);
		const want = this._deepUnderlying(t);
		if (typeArg?.kind === "typeParam") return true;
		const under = this._deepUnderlying(typeArg);
		return want?.kind === "basic"
			? identical(under, want)
			: this._structMatches(under, want);
	},

	// Whether the type set of type parameter `typeArg` lies inside a set that
	// `accepts(type, approx)` tests term by term; undefined when `typeArg` is
	// no type parameter or the check is not asked to compare type sets (a
	// generic type's arguments are, see `_checkTypeArgConstraint`).
	_typeParamInside(typeArg, accepts) {
		if (typeArg?.kind !== "typeParam" || !this._approxCtx?.typeSets)
			return undefined;
		const terms = this._typeSetTerms(typeArg, new Set());
		return Boolean(terms?.every((t) => accepts(t.type, t.approx)));
	},

	// An interface's type set is the intersection of its own union and the
	// type sets of the interfaces it embeds; one with neither holds every type.
	_interfaceAccepts(typeArg, iface, active, approx = false) {
		const inside = this._typeParamInside(typeArg, (t, a) =>
			this._interfaceAccepts(t, iface, active, a),
		);
		if (inside !== undefined) return inside;
		if (active.has(iface)) return true;
		active.add(iface);
		const ok =
			(!iface.unionConstraint ||
				this._unionAccepts(
					typeArg,
					iface.unionConstraint,
					active,
					iface._unionScope ?? this.globals,
					approx,
				)) &&
			(iface._typeSetEmbeds ?? []).every((e) =>
				this._interfaceAccepts(typeArg, e, active, approx),
			);
		active.delete(iface);
		return ok;
	},

	// Go's comparability: slices, maps and funcs are not comparable, nor are
	// arrays and structs that contain them. A type parameter is comparable
	// only when every type in its constraint's type set is.
	_isComparable(t, seen = new Set()) {
		const base = this._deepUnderlying(t);
		if (!base || seen.has(base)) return true;
		seen.add(base);
		switch (base.kind) {
			case "typeParam":
				return this._typeSetComparable(base, seen);
			case "slice":
			case "map":
			case "func":
				return false;
			case "array":
				return this._isComparable(base.elem, seen);
			case "struct":
				// Declared fields only: base.fields also holds promoted fields and
				// collapses repeated blank names.
				return (
					base._structFields
						? base._structFields.map((f) => f.type)
						: [...(base.fields?.values() ?? [])]
				).every((f) => this._isComparable(f, seen));
			default:
				return true;
		}
	},

	// A type parameter is comparable when every type in its constraint's type
	// set is; without a type set the constraint must be `comparable`.
	_typeSetComparable(tp, seen) {
		const terms = this._constraintTerms(tp, new Set());
		if (terms?.length)
			return terms.every(
				(t) => t.name === "comparable" || this._isComparable(t, seen),
			);
		if (terms) return false;
		let c = this._resolvedTypeParamConstraint(tp);
		while (c?.kind === "named") c = c.underlying;
		return c === COMPARABLE || Boolean(c?._comparable);
	},

	// `map[K]V` needs a comparable key: Go reports the key type, and for a type
	// parameter adds that it lacks the `comparable` constraint.
	_checkMapKey(key, node) {
		if (!key || key._tainted || key.kind === "untyped") return;
		// While package types are collected a key's fields may not have
		// resolved yet, so the check waits with the constraint-use checks.
		if (this._collectingTypes) {
			this._pendingConstraintUses.push({
				mapKey: key,
				node,
				file: this._currentFile,
				source: this._currentSource,
			});
			return;
		}
		if (this._isComparable(key)) return;
		this.err(
			`invalid map key type ${typeStr(key)}${key.kind === "typeParam" ? " (missing comparable constraint)" : ""}`,
			node,
		);
	},

	_checkInterfaceConstraint(typeArg, base, constraint, node) {
		if (base._comparable && !this._isComparable(typeArg)) {
			this.err(
				`type ${typeStr(typeArg)} does not satisfy constraint ${typeStr(constraint)}`,
				node,
			);
			return;
		}
		if (this._unsatisfiedInterface(typeArg, base, constraint, node))
			this.err(
				`type ${typeStr(typeArg)} does not satisfy constraint ${typeStr(constraint)}`,
				node,
			);
	},

	// Whether `typeArg` is outside the type set of `base` or lacks its methods.
	// A lone union reports its own, more precise, error and counts as satisfied.
	_unsatisfiedInterface(typeArg, base, constraint, node) {
		const embeds = base._typeSetEmbeds?.length ?? 0;
		const hasMethods = base.methods.size > 0;
		if (base.unionConstraint && !embeds && !hasMethods) {
			this._checkUnionConstraint(
				typeArg,
				base.unionConstraint,
				node,
				constraint.kind === "named" ? typeStr(constraint) : null,
			);
			return false;
		}
		const inSet =
			!(base.unionConstraint || embeds) ||
			typeArg?._tainted ||
			this._interfaceAccepts(typeArg, base, new Set());
		return !inSet || (hasMethods && !this.implements(typeArg, base, node));
	},

	// `ctx` (`{ typeParams, typeArgs, name, scope }`) names the generic
	// function being instantiated, so a term such as `~[]E` is compared with
	// the type arguments substituted.
	checkConstraint(typeArg, constraint, node, ctx = null) {
		const saved = this._approxCtx;
		this._approxCtx = ctx && {
			...ctx,
			bindings: new Map(
				ctx.typeParams.flatMap((tp, i) =>
					ctx.typeArgs[i] ? [[tp.name, ctx.typeArgs[i]]] : [],
				),
			),
		};
		try {
			this._checkConstraint(typeArg, constraint, node);
		} finally {
			this._approxCtx = saved;
		}
	},

	_checkConstraint(typeArg, constraint, node) {
		if (!constraint || isAny(constraint)) return;
		if (constraint.kind === "basic" && constraint.name === "comparable") {
			if (!this._isComparable(typeArg))
				this.err(`${typeStr(typeArg)} does not satisfy comparable`, node);
			return;
		}
		if (constraint.kind === "UnionConstraint") {
			this._checkUnionConstraint(typeArg, constraint, node);
			return;
		}
		const base = this._deepUnderlying(constraint);
		if (base?.kind === "interface")
			this._checkInterfaceConstraint(typeArg, base, constraint, node);
		else if (base && constraint.kind !== "typeParam")
			this._checkExactConstraint(typeArg, constraint, node);
	},

	// A type parameter has no type set to constrain with: `[T T]`, `[T any, U T]`,
	// nor can it be a term of one (`[T ~int | T]`, `[T interface{ T }]`).
	_rejectTypeParamConstraints(typeParams, scope) {
		const isTypeParam = (node) =>
			node?.kind === "TypeName" &&
			scope.lookup(node.name)?.kind === "typeParam";
		const checkUnion = (union) => {
			for (const term of union?.terms ?? []) {
				if (!isTypeParam(term.type)) continue;
				this.err(
					term.approx
						? `invalid use of ~ (type in term ~${term.type.name} cannot be a type parameter)`
						: "term cannot be a type parameter",
					term.approx ? term : term.type,
				);
			}
		};
		for (const tp of typeParams ?? []) {
			const c = tp.constraint;
			if (isTypeParam(c))
				this.err("cannot use a type parameter as constraint", c);
			else if (c?.kind === "UnionConstraint") checkUnion(c);
			else if (c?.kind === "InterfaceType") {
				for (const embed of c.embeds ?? [])
					if (isTypeParam(embed))
						this.err("term cannot be a type parameter", embed);
				for (const union of [c.unionConstraint, ...(c.extraUnions ?? [])])
					checkUnion(union);
			}
		}
	},

	// A constraint that is not an interface (`[T X]`, `[U []T]`) is shorthand
	// for `interface{ X }`: its type set is the one type. A type parameter
	// argument satisfies it when every type of its own set is that type.
	_checkExactConstraint(typeArg, constraint, node) {
		if (typeArg?._tainted || constraint._tainted) return;
		const ok =
			typeArg?.kind === "typeParam"
				? this._typeParamTermsAll(
						typeArg,
						(t, approx) => !approx && identical(t, constraint),
					)
				: identical(typeArg, constraint);
		if (!ok)
			this.err(
				`${typeStr(typeArg)} does not satisfy ${typeStr(constraint)}`,
				node,
			);
	},

	// Whether the type set of type parameter `tp` is a non-empty list of terms
	// that all satisfy `pred(type, approx)`; an unrestricted constraint has no
	// list.
	_typeParamTermsAll(tp, pred) {
		const terms = this._typeSetTerms(tp, new Set());
		return Boolean(terms?.length) && terms.every((t) => pred(t.type, t.approx));
	},

	// The registry's entry for the bare-named type `t`. Two imported packages
	// can both declare `Pt`; the bare name only reaches the last one
	// registered, so a declaration that came from an import's own type table
	// stays itself, and a differently named type never stands in for `t`.
	_registeredFor(t) {
		const found = this.types.get(t.name);
		if (!found || found.name !== t.name) return null;
		return t.underlying && this._ambiguousImported?.has(t) ? null : found;
	},

	resolveType(t) {
		if (!t) return ANY;
		if (DTS_ALIAS_FIELDS.has(t.kind) || (t.kind === "basic" && t.alias))
			return this._resolveDtsAlias(t);
		if (
			t.kind === "named" &&
			(!t.typeArgs || t.typeArgs.length === 0) &&
			(!t.underlying || !t.methods)
		) {
			const found = this._registeredFor(t);
			if (found) return found;
		}
		if (t.kind === "named" && t.typeArgs?.length)
			return this._withGenericMethods(t);
		return t;
	},

	// Resolves the `.d.ts` type references (`basic` with an `alias`) in and
	// under `t`: a bare reference to the type it names, and the references
	// inside a slice, array, map, pointer, promise, tuple or function type in
	// place. A `namespace` is never entered (its members may refer back to it),
	// and a type with nothing to resolve is returned as it is, so a resolved
	// `.d.ts` type keeps its identity. `seen` holds the aliases being resolved,
	// so a self-referential `type A = A[]` ends.
	_resolveDtsAlias(t, seen) {
		if (!t || typeof t !== "object") return t;
		if (t.kind === "basic") return this._resolveAliasRef(t, seen);
		let out = t;
		for (const field of DTS_ALIAS_FIELDS.get(t.kind) ?? []) {
			const v = t[field];
			const next = Array.isArray(v)
				? this._resolveEach(v, seen)
				: this._resolveDtsAlias(v, seen);
			if (next !== v) out = { ...out, [field]: next };
		}
		return out;
	},

	// The type the `.d.ts` reference `t` names (its own references resolved
	// too), or `t` when it names none or is already being resolved. A nullable
	// reference gives a `_nullable` copy of that type.
	_resolveAliasRef(t, seen) {
		if (!t.alias || seen?.has(t.alias)) return t;
		const found = this.types.get(t.alias) ?? this._dtsQualifiedType(t.alias);
		if (!found || found === t) return t;
		const type =
			found.kind === "namespace"
				? found
				: this._resolveDtsAlias(found, new Set(seen).add(t.alias));
		// `T | null` names T marked `_nullable` (see `nullableUnion`).
		return t._nullable && !type._nullable ? { ...type, _nullable: true } : type;
	},

	// `types` with each `.d.ts` reference resolved, or `types` itself when
	// none changed.
	_resolveEach(types, seen) {
		if (!types) return types;
		const out = types.map((x) => this._resolveDtsAlias(x, seen));
		return out.every((x, i) => x === types[i]) ? types : out;
	},

	// A substituted generic instance (e.g. Stack[int] from an inferred call)
	// drops the methods map; re-derive it from the generic declaration.
	_withGenericMethods(t) {
		const decl = this.types.get(t.name);
		const generic = decl?._generic;
		if (this.resolveType(decl?.underlying)?.kind === "interface") return t;
		if (!generic?.methods || generic.methods.size === 0) return t;
		if (t.methods && generic.methods.size <= t.methods.size) return t;
		const map = new Map();
		for (let i = 0; i < generic.typeParams.length; i++)
			map.set(generic.typeParams[i].name, t.typeArgs[i] ?? ANY);
		const methods = new Map(t.methods);
		for (const [name, mType] of generic.methods)
			if (!methods.has(name))
				methods.set(name, this.substituteType(mType, map));
		return { ...t, methods };
	},

	// ── Field type lookup ─────────────────────────────────────────────

	fieldType(baseType, field, node) {
		baseType = this.resolveType(baseType);
		if (!baseType || isAny(baseType))
			return baseType?._tainted ? TAINTED_ANY : ANY;
		if (this._isTransparentPointerField(baseType, field))
			baseType = this.resolveType(baseType.base);
		else {
			const pointee = this._definedPointerStruct(baseType, field);
			if (pointee)
				return this._fieldTypeDefinedPointer(baseType, pointee, field, node);
		}
		const param = this._typeParamOperand(baseType, field);
		if (param) return this._fieldTypeTypeParam(param, baseType, field, node);
		if (baseType.kind === "named" && baseType.methods?.has(field))
			return this._methodOf(baseType.methods.get(field), field, node);
		const base = this._deepUnderlying(baseType);
		return this._dispatchFieldType(base, baseType, field, node);
	},

	// The struct type behind `p` of a defined pointer type (`type PS *S`) for
	// a selector `p.f`; null for every other base.
	_definedPointerStruct(baseType, field) {
		if (baseType.kind !== "named") return null;
		const under = this._deepUnderlying(baseType);
		if (under?.kind !== "pointer") return null;
		const pointee = this.resolveType(under.base);
		// `p.value` reads the pointee's own `value` field when it has one;
		// any other `value` stays the pointer-box read.
		if (field === "value" && !this._pointeeDeclaresValue(pointee)) return null;
		return this._deepUnderlying(pointee)?.kind === "struct" ? pointee : null;
	},

	// `p.f` through a defined pointer type reads a field of the struct it
	// points at, direct or promoted, as through a plain `*S`. The defined type
	// has no methods of its own, and none of the struct's.
	_fieldTypeDefinedPointer(baseType, pointee, field, node) {
		const struct = this._deepUnderlying(pointee);
		if (struct.fields?.has(field) && !isMethodPromotedOverField(struct, field))
			return this._fieldTypeStruct(struct, pointee, field, node);
		return this._errUndefinedSelector(baseType, field, node);
	},

	_errUndefinedSelector(baseType, field, node) {
		return this.err(
			`${exprText(node?.expr)}.${field} undefined (type ${typeStr(baseType)} has no field or method ${field})`,
			node,
		);
	},

	// The type parameter a selector reads through: `t` or `*t`. Its fields
	// are never reachable, even when its core type is a struct.
	_typeParamOperand(baseType, field) {
		if (baseType.kind === "typeParam") return baseType;
		if (baseType.kind !== "pointer" || field === "value") return null;
		const base = this.resolveType(baseType.base);
		return base?.kind === "typeParam" ? base : null;
	},

	// A type parameter has the methods of its constraint and nothing else.
	_fieldTypeTypeParam(param, baseType, field, node) {
		const c = this._deepUnderlying(
			this.resolveType(this._resolvedTypeParamConstraint(param)),
		);
		if (c?._tainted || c?._isOpen) return ANY;
		if (baseType === param && c?.kind === "interface") {
			if (c.methods?.has(field))
				return this._methodOf(c.methods.get(field), field, node);
		}
		return this._errUndefinedSelector(baseType, field, node);
	},

	// Whether `p.field` reads through the pointer `p`, as it does for a pointer to
	// a Go struct: a pointer to a `.d.ts` interface or class value does too. A
	// field or method named `value` reads through only when the pointee declares
	// it; any other `value` stays the pointer-box read (see `_fieldTypeBadAccess`).
	_isTransparentPointerField(baseType, field) {
		return (
			baseType.kind === "pointer" &&
			(field !== "value" ||
				this._pointeeDeclaresValue(this.resolveType(baseType.base))) &&
			(baseType.base?.kind === "named" ||
				baseType.base?.kind === "struct" ||
				this.resolveType(baseType.base)?._dtsType === true)
		);
	},

	// Whether the pointee of a pointer declares `value` as a field or a method
	// (a pointer receiver included): `p.value` then reads that member as in Go,
	// not the pointer box. The JS backend decides the same way (see
	// `_structDefinesValue`): the prototype `value` accessor it emits only for
	// structs that do not declare one.
	_pointeeDeclaresValue(pointee) {
		if (!pointee) return false;
		if (pointee.kind === "named" && pointee.methods?.has("value")) return true;
		const u = this._deepUnderlying(pointee);
		return (
			u?.kind === "struct" &&
			(u.fields?.has("value") || u.methods?.has("value"))
		);
	},

	_dispatchFieldType(base, baseType, field, node) {
		switch (base?.kind) {
			case "struct":
				return this._fieldTypeStruct(base, baseType, field, node);
			case "interface":
				return this._fieldTypeInterface(base, baseType, field, node);
			case "namespace":
				// A variable the package declares boxed is read through `.value`.
				node._boxedImport = base._boxed?.has(field);
				this.info.setBoxedImport(node, Boolean(base._boxed?.has(field)));
				return this._resolveDtsAlias(
					this._fieldTypeNamespace(base, field, node),
				);
			case "func":
				// A function that also names a `declare namespace` (`function f` and
				// `namespace f`) has the namespace's members.
				if (base._ns)
					return this._dispatchFieldType(base._ns, baseType, field, node);
				break;
			case "shared":
			case "simd":
				if (base.methods?.has(field)) return base.methods.get(field);
				return this.err(`No method '${field}' on ${typeStr(baseType)}`, node);
			case "slice":
				if (isTypedArraySlice(base)) {
					return this._fieldTypeTypedArraySlice(base, baseType, field, node);
				}
				break;
			default:
				break;
		}
		if (base && !isAny(base))
			return this._fieldTypeBadAccess(base, baseType, field, node);
		return ANY;
	},

	_fieldTypeStruct(base, baseType, field, node) {
		if (base.fields?.has(field) && isMethodPromotedOverField(base, field))
			return this._methodOf(base.methods.get(field), field, node);
		if (base.fields?.has(field)) {
			if (isAmbiguousFieldSelector(base, field))
				return this._errAmbiguousSelector(baseType, field, node);
			return (
				this._foreignMember(
					base._fieldOwner?.get(field),
					field,
					"field",
					node,
				) ?? base.fields.get(field)
			);
		}
		if (base.methods?.has(field))
			return this._methodOf(base.methods.get(field), field, node);
		if (isAmbiguousPromotion(base, field))
			return this._errAmbiguousSelector(baseType, field, node);
		const typeName = baseType?.name || base.name;
		if (typeName) {
			const dName = displayTypeName(typeName);
			const shortName = typeName.includes("$$")
				? typeName.split("$$")[0]
				: typeName.includes(".")
					? typeName.split(".").pop()
					: typeName;
			for (const key of [
				`${dName}.${field}`,
				`${typeName}.${field}`,
				`${shortName}.${field}`,
			]) {
				if (EXCLUDED_STDLIB_MEMBERS.has(key)) {
					return this.err(
						`${dName}.${field} is not available: ${EXCLUDED_STDLIB_MEMBERS.get(key)}`,
						node,
					);
				}
			}
		}
		return this.err(`No field '${field}' on ${typeStr(baseType)}`, node);
	},

	// The method type `mType` of a selector `x.field`, or the error when another
	// package declares it and does not export it.
	_methodOf(mType, field, node) {
		return this._foreignMember(mType?._pkgId, field, "method", node) ?? mType;
	},

	// The error for `x.field` when `field` (a "field" or a "method") was
	// declared by the package `owner`, another package, and is unexported
	// there; null when this package may use it, or `owner` is not known (types
	// the checker was given rather than read from Go source).
	_foreignMember(owner, field, kind, node) {
		if (owner === undefined || owner === this._pkgId) return null;
		if (!this._unexportedForeign(field)) return null;
		return this.err(
			`${exprText(node?.expr)}.${field} undefined (cannot refer to unexported ${kind} ${field})`,
			node,
		);
	},

	_errAmbiguousSelector(baseType, field, node) {
		const text = exprText(node?.expr);
		const recv = text === "expression" ? typeStr(baseType) : text;
		return this.err(`ambiguous selector ${recv}.${field}`, node);
	},

	_fieldTypeInterface(base, baseType, field, node) {
		if (base.methods?.has(field))
			return this._methodOf(base.methods.get(field), field, node);
		if (base.fields?.has(field)) return base.fields.get(field);
		const typeName = baseType?.name || base.name;
		if (typeName) {
			const dName = displayTypeName(typeName);
			const shortName = typeName.includes("$$")
				? typeName.split("$$")[0]
				: typeName.includes(".")
					? typeName.split(".").pop()
					: typeName;
			for (const key of [
				`${dName}.${field}`,
				`${typeName}.${field}`,
				`${shortName}.${field}`,
			]) {
				if (EXCLUDED_STDLIB_MEMBERS.has(key)) {
					return this.err(
						`${dName}.${field} is not available: ${EXCLUDED_STDLIB_MEMBERS.get(key)}`,
						node,
					);
				}
			}
		}
		if (base._excluded?.has(field))
			return this.err(`No member '${field}' on ${typeStr(baseType)}`, node);
		if (base._isOpen) return ANY;
		return this.err(`No method '${field}' on ${typeStr(baseType)}`, node);
	},

	_fieldTypeTypedArraySlice(base, baseType, field, node) {
		const taName = typedArrayConstructorForElem(base.elem);
		if (taName) {
			const taType = this.types.get(taName);
			if (taType) {
				const underlying = this._deepUnderlying(taType);
				if (underlying?.fields?.has(field)) return underlying.fields.get(field);
				if (underlying?.methods?.has(field)) {
					const m = underlying.methods.get(field);
					if (field === "subarray" || field === "slice") {
						return {
							kind: "func",
							params: m.params,
							returns: [baseType],
							variadic: m.variadic,
						};
					}
					return m;
				}
			}
		}
		return this._fieldTypeBadAccess(base, baseType, field, node);
	},

	_fieldTypeBadAccess(base, baseType, field, node) {
		if (base.kind === "pointer" && field === "value") return base.base ?? ANY;
		const badKinds = [
			"basic",
			"slice",
			"array",
			"map",
			"func",
			"tuple",
			"pointer",
		];
		if (badKinds.includes(base.kind))
			return this.err(
				`${typeStr(baseType ?? base)} has no field or method '${field}'`,
				node,
			);
		return ANY;
	},

	// An error for `field` when the namespace cannot offer it to this package:
	// an unexported name, or a member of a `js` file in a wasm or both package.
	_namespaceMemberError(base, field, node) {
		if (base._gofront && this._unexportedForeign(field))
			return this._errNotExported(base.name, field, node);
		const wasm = this.target === "wasm" || this.target === "both";
		return wasm && base._jsOnly?.has(field)
			? this._errJsOnly(`${base.name}.${field}`, node)
			: null;
	},

	// `ns.T` in a `.d.ts` declaration: the type `T` of the `.d.ts` namespace
	// `ns` (an interface, class, nested namespace or `type` alias), or
	// undefined.
	_dtsQualifiedType(alias) {
		// A declaration package's key (`gofront/pkg.ns`) holds a dot of its own.
		const dot = alias.indexOf(
			".",
			alias.startsWith("gofront/") ? alias.indexOf(".") + 1 : 0,
		);
		if (dot < 0) return undefined;
		let cur = this.types.get(alias.slice(0, dot));
		const parts = alias.slice(dot + 1).split(".");
		for (const [i, part] of parts.entries()) {
			// A step into a nested namespace takes the namespace even where a type of
			// the same name hides it from the type table.
			const step =
				i < parts.length - 1 && cur?.members?.[part]?._kinds
					? cur.members[part]
					: cur?.types?.[part];
			if (cur?.kind !== "namespace" || step === undefined) return undefined;
			cur = step;
		}
		return cur;
	},

	// The `.d.ts` interfaces and classes `ns` extends. A base the parser did
	// not find in the declaring file is looked up by name in the type table.
	_dtsBases(ns) {
		if (!ns?.extends) return [];
		const bases = [];
		for (const [i, name] of ns.extends.entries()) {
			const b = ns._bases?.[i] ?? this.resolveType(this._dtsTypeRef(name));
			if (b?._dtsType && b !== ns) bases.push(b);
		}
		return bases;
	},

	// The member `field` of `ns` through its bases (nearest base first), or
	// undefined.
	_dtsInheritedMember(ns, field, seen = new Set()) {
		if (seen.has(ns)) return undefined;
		seen.add(ns);
		for (const base of this._dtsBases(ns)) {
			if (Object.hasOwn(base.members, field)) return base.members[field];
			const found = this._dtsInheritedMember(base, field, seen);
			if (found !== undefined) return found;
		}
		return undefined;
	},

	// Whether `.d.ts` type `ns` is `target` or extends it, through any number
	// of levels.
	_dtsDerivesFrom(ns, target, seen = new Set()) {
		if (ns === target) return true;
		if (!ns?._dtsType || seen.has(ns)) return false;
		// A `_nullable` copy of a type (`T | null`) is that type.
		if (target?._dtsType && identical(ns, target)) return true;
		seen.add(ns);
		return this._dtsBases(ns).some((b) =>
			this._dtsDerivesFrom(b, target, seen),
		);
	},

	_dtsTypeRef(name) {
		return { kind: "basic", name: "any", alias: name };
	},

	_fieldTypeNamespace(base, field, node) {
		const bad = this._namespaceMemberError(base, field, node);
		if (bad) return bad;
		const mangled = base._mangle?.get(field);
		if (mangled)
			return this._mangledNamespaceMember(base, field, mangled, node);
		// A declaration package's value (`dom.document`) is a JS global: the
		// backends emit its bare name.
		if (base._dtsPackage && field in base.members) {
			node._stdName = field;
			this.info.setStdName(node, field);
			return base.members[field];
		}
		if (field in base.members || Object.hasOwn(base.types ?? {}, field)) {
			return this._namespaceMemberType(base, field, node);
		}
		const inherited = base._dtsType
			? this._dtsInheritedMember(base, field)
			: undefined;
		if (inherited !== undefined) return inherited;
		// A namespace that also names a value (`const E` and `namespace E`) has the
		// members of that value's type besides its own.
		if (base._valueType)
			return this.fieldType(this.resolveType(base._valueType), field, node);
		const excluded = EXCLUDED_STDLIB_MEMBERS.get(`${base.name}.${field}`);
		if (excluded)
			return this.err(
				`${base.name}.${field} is not available: ${excluded}`,
				node,
			);
		// `pkg.T`, a type the import names: `_checkSelectorExpr` marks the node
		// a type reference, so `pkg.T(x)` converts.
		const named = this._qualifiedType(base, field);
		if (named) {
			this._useQualifiedTypeName(node, named);
			return named;
		}
		return this.err(`No member '${field}' in namespace ${base.name}`, node);
	},

	_mangledNamespaceMember(base, field, mangled, node) {
		node._stdName = mangled;
		this.info.setStdName(node, mangled);
		// Lazy stdlib bodies: referencing a member checks what it reaches.
		const failure = base._reach?.(mangled);
		if (failure)
			this.err(
				`internal stdlib error in ${base._path}; please report`,
				node,
				failure,
			);
		const member = base.members[field] ?? this._qualifiedType(base, field);
		if (
			this._namesNamespaceType(base, field) &&
			member?.kind === "named" &&
			member.name
		) {
			node._resolvedName = member.name;
			this.info.setResolvedName(node, member.name);
		}
		return member;
	},

	_namespaceMemberType(base, field, node) {
		const member = base.members[field] ?? base.types?.[field];
		if (this._namesNamespaceType(base, field))
			this._useQualifiedTypeName(node, member);
		return member;
	},
};

function _processJsonField(
	f,
	depth,
	path,
	visited,
	queue,
	candidates,
	index,
	pos,
) {
	const tagInfo = parseJsonTag(f.tag);
	if (tagInfo.ignored) return;

	if (f.embedded) {
		const isPtr = f.type.kind === "pointer" || f.type.kind === "PointerType";
		const inner = isPtr ? f.type.base : f.type;
		const embedStruct = underlyingOf(inner);
		const embedName = embeddedFieldName(f);

		if (tagInfo.name !== null) {
			if (isExported(embedName)) {
				candidates.push({
					jsonKey: tagInfo.name,
					goName: embedName,
					type: f.type,
					omitempty: tagInfo.omitempty,
					quoted: tagInfo.options.includes("string"),
					depth,
					tagged: true,
					isEmbedded: true,
					index: [...index, pos],
					path: [...path, { name: embedName, isPtr, typeName: embedName }],
				});
			}
		} else if (embedStruct?.kind !== "struct") {
			// Go encodes an untagged embedded non-struct as a field named after
			// its type; an unexported type name is skipped.
			if (isExported(embedName)) {
				candidates.push({
					jsonKey: embedName,
					goName: embedName,
					type: f.type,
					omitempty: tagInfo.omitempty,
					quoted: tagInfo.options.includes("string"),
					depth,
					tagged: false,
					isEmbedded: true,
					index: [...index, pos],
					path: [...path, { name: embedName, isPtr, typeName: embedName }],
				});
			}
		} else {
			if (!visited.has(embedStruct)) {
				const nextVisited = new Set(visited);
				nextVisited.add(embedStruct);
				queue.push({
					struct: embedStruct,
					depth: depth + 1,
					index: [...index, pos],
					path: [...path, { name: embedName, isPtr, typeName: embedName }],
					visited: nextVisited,
				});
			}
		}
		return;
	}

	for (const [i, name] of f.names.entries()) {
		if (!isExported(name)) continue;
		candidates.push({
			index: [...index, pos + i],
			jsonKey: tagInfo.name !== null ? tagInfo.name : name,
			goName: name,
			type: f.type,
			omitempty: tagInfo.omitempty,
			quoted: tagInfo.options.includes("string"),
			depth,
			tagged: tagInfo.name !== null,
			path: [...path, { name, isPtr: false }],
		});
	}
}

function _resolveCandidateCollisions(candidates) {
	const byKey = new Map();
	for (const cand of candidates) {
		if (!byKey.has(cand.jsonKey)) byKey.set(cand.jsonKey, []);
		byKey.get(cand.jsonKey).push(cand);
	}

	const winningFields = [];
	for (const [, group] of byKey.entries()) {
		let minDepth = Infinity;
		for (const c of group) {
			if (c.depth < minDepth) minDepth = c.depth;
		}

		const atMin = group.filter((c) => c.depth === minDepth);
		if (atMin.length === 1) {
			winningFields.push(atMin[0]);
		} else {
			const tagged = atMin.filter((c) => c.tagged);
			if (tagged.length === 1) winningFields.push(tagged[0]);
		}
	}

	// Go orders the fields of a struct by their index sequence, so a promoted
	// field sits where its embedded struct is declared.
	winningFields.sort((a, b) => compareIndex(a.index, b.index));
	return winningFields;
}

function compareIndex(a, b) {
	for (let i = 0; i < a.length && i < b.length; i++)
		if (a[i] !== b[i]) return a[i] - b[i];
	return a.length - b.length;
}

// The fields json encodes for a struct type, by the struct (kept off the type,
// which a package cache may have frozen).
const jsonFieldsMemo = new WeakMap();

export function resolveJsonFields(structType) {
	if (!structType) return [];
	const underlying = underlyingOf(structType);
	if (underlying?.kind !== "struct") return [];
	if (jsonFieldsMemo.has(underlying)) return jsonFieldsMemo.get(underlying);

	const queue = [
		{
			struct: underlying,
			depth: 0,
			path: [],
			index: [],
			visited: new Set([underlying]),
		},
	];
	const candidates = [];

	while (queue.length > 0) {
		const { struct: curr, depth, path, index, visited } = queue.shift();
		if (curr?.kind !== "struct") continue;

		// Each name of a `A, B int` field is its own field, as in Go.
		let pos = 0;
		for (const f of curr._structFields || []) {
			_processJsonField(f, depth, path, visited, queue, candidates, index, pos);
			pos += f.embedded ? 1 : (f.names?.length ?? 1);
		}
	}

	const winning = _resolveCandidateCollisions(candidates);
	jsonFieldsMemo.set(underlying, winning);
	return winning;
}
