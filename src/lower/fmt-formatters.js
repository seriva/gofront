// src/lower/fmt-formatters.js
// The compile-time half of package fmt, as generated Go source.
//
// Go's fmt asks reflection for the type of every operand.  GoFront knows it
// statically, so for each call of the Print family this generator writes the
// description package fmt reads (`fmtrt.Arg`, see stdlib/internal/fmtrt):
//
//   - a call with an operand whose runtime representation does not tell its
//     type (a float64 that holds 3, an int8, a named type, a struct) is
//     redirected to a wrapper `gff_<pkg>_<Fn>_<n>` taking the operands with
//     their static types and passing each as a description;
//   - a package that stores values in interfaces that fmt prints registers a
//     lookup, `gff_<pkg>_value`, a type switch over the types it can build,
//     with `fmtrt.Register`.
//
// The functions are ordinary Go, parsed and checked as part of the package's
// generated file (src/link/stdlib.js), so both backends compile the same
// code.

import {
	importAliases,
	importSpecs,
	isPackageMemberRef,
} from "../parser/import-specs.js";
import {
	ANY,
	anyKind,
	defaultType,
	embeddedFieldName,
	FMT_PRINT_FUNCS,
	LOCAL_TYPE_SUFFIX,
	promotesMethod,
	selectsField,
	suffixPackageName,
} from "../typechecker/types.js";
import {
	collectProgramTypes,
	holdsFunc,
	INT_KINDS,
	importsFor,
	isEmptyIface,
	mentionsTypeParam,
	methodOf,
	q,
	results,
	TypeSpeller,
	UINT_KINDS,
	unalias,
	under,
	walkNodes,
} from "./gen-types.js";
import { goTypeName, structTypeKey } from "./go-type-name.js";

const FMT_PATH = "fmt";
const RT_PATH = "internal/fmtrt";
const JSON_PATH = "encoding/json";
const WIDE_INT_KINDS = new Set(["int64", "uint64", "uint", "uintptr"]);

// The Print family: fn -> what precedes the operands.
const PRINT_FUNCS = new Map([
	["Sprint", null],
	["Sprintln", null],
	["Print", null],
	["Println", null],
	["Fprint", "io.Writer"],
	["Fprintln", "io.Writer"],
	["Append", "[]byte"],
	["Appendln", "[]byte"],
	["Sprintf", null],
	["Printf", null],
	["Errorf", null],
	["Fprintf", "io.Writer"],
	["Appendf", "[]byte"],
]);

// The functions that take a format string after the prefix.
const isFormatted = (fn) => fn.endsWith("f");

// The generated Go spells `error` (here and for interface types below) and
// means the universe interface: a package's own `type error` is renamed to
// `error__L<n>` before checking (`mangleCollidingTypes`), so it never shadows
// the name in `gofront_gen.go`.
const RESULT = {
	Sprint: "string",
	Sprintln: "string",
	Print: "(int, error)",
	Println: "(int, error)",
	Fprint: "(int, error)",
	Fprintln: "(int, error)",
	Append: "[]byte",
	Appendln: "[]byte",
	Sprintf: "string",
	Printf: "(int, error)",
	Errorf: "error",
	Fprintf: "(int, error)",
	Appendf: "[]byte",
};

// Where a wrapper registers the package's lookup (when it has one) before it
// formats: a package-level initialiser that prints runs before the file's own.
const ENSURE = "{{ensure}}";
// The key the lookup registers under: a hash of the generated source.
const KEY = "{{key}}";

// The types internal/jsonrt's decoder boxes into `any` (`Dec.Any`, see
// `decodesIntoAny` in src/lower/json-codecs.js): a decoded value reaches fmt
// through an interface, and the lookup of a package that decodes into `any`
// describes them as it describes the package's own boxed types.  `json.Number`
// is `encoding/json`'s alias of the runtime's named string, so the generated
// file spells it through the package's own import of encoding/json.
const JSON_ANY_TYPES = [
	{ kind: "slice", elem: ANY },
	{
		kind: "map",
		key: { kind: "basic", name: "string" },
		value: ANY,
	},
	{
		kind: "named",
		name: "json.Number",
		_modPath: "encoding/json",
		underlying: { kind: "basic", name: "string" },
	},
];

// The stem of the names the generated file gives local `.d.ts` types (see
// `spellNamespace`): its leading `_` keeps it unexported under Go's rule.
const HOST_NAME = "_gf_dts_";

const FORMAT_METHODS = { Err: "Error", Str: "String", GoStr: "GoString" };

// The types of package testing: the lookup of a package that logs through a
// *testing.T never describes the test state itself.
const HOST_TYPE = /^testing\.|\$\$testing$/;

// A `.d.ts` type as `%T` prints it: `dom.Element`, or the bare name of a type
// a local declaration file declares.
const nsName = (t) => (t._pkg ? `${t._pkg}.${t.name}` : t.name);

// Whether `t` is, or is built from, a `.d.ts` type that satisfies `pred`.
function hasNamespace(t, pred, depth = 0) {
	if (!t || depth > 8) return false;
	if (t.kind === "namespace") return pred(t);
	const parts = {
		pointer: [t.base],
		slice: [t.elem],
		array: [t.elem],
		map: [t.key, t.value],
	}[t.kind];
	return (parts ?? []).some((x) => hasNamespace(x, pred, depth + 1));
}

// Whether a type built from `.d.ts` types can be a case of the lookup: a
// slice or map of them is told apart by the tag it gets on entering an
// interface, so only one that does is a case. A host object itself carries no
// tag (a case for it would match any value).
function isLookupCase(t, boxed) {
	if (!hasNamespace(t, () => true)) return true;
	return boxed && !isHostLeaf(t);
}

// A `.d.ts` type: a host object no run-time tag tells from another, so a type
// switch case for it would match any value. A pointer to one is a Go value (a
// wrapper around the object) that is tagged on entering an interface.
const isHostLeaf = (t) => t?.kind === "namespace";

const isInterface = (t) =>
	t?.kind === "nil" ||
	(t?.kind === "basic" && (t.name === "nil" || t.name === "any")) ||
	(t?.kind !== "basic" && under(t)?.kind === "interface");

// The methods fmt asks a value of an interface-only type for. Only own
// properties count: `m in { Error: 1, String: 1 }` is also true for the
// `Object.prototype` members (`toString`, `valueOf`, `constructor`, ...),
// which are ordinary Go methods, not fmt methods.
const METHOD_ONLY_NAMES = { Error: 1, String: 1 };

// An interface whose dynamic values fmt formats through their own methods
// (error, Stringer), so no description of their type is needed.
function isMethodOnly(t) {
	const u = under(t);
	if (u?.kind !== "interface" || !u.methods || u.methods.size === 0)
		return false;
	return [...u.methods.keys()].every((m) =>
		Object.hasOwn(METHOD_ONLY_NAMES, m),
	);
}

const returnsString = (m) => {
	const r = results(m);
	return (
		m.params?.length === 0 &&
		r.length === 1 &&
		under(r[0])?.kind === "basic" &&
		under(r[0]).name === "string"
	);
};

// A map, slice or array type: one that generic code boxes into an interface
// is not spelled in the package, so the formatter lookup must describe it.
function isMapSliceOrArray(t) {
	return t?.kind === "map" || t?.kind === "slice" || t?.kind === "array";
}

class FmtGen extends TypeSpeller {
	constructor(
		checker,
		pkgName,
		qualifiers,
		programs,
		formatted = false,
		deps = [],
		decodesAny = false,
		depInfoOf = null,
	) {
		super(pkgName, qualifiers, programs, checker);
		// The programs of the local packages this one imports: they box types
		// into `any` and `error` that reach this package's formatting only
		// through those interfaces.  `depInfoOf` maps each to the `Info` of the
		// unit that checked it: their nodes are not in this checker's table.
		this.depPrograms = deps;
		this.depInfoOf = depInfoOf;
		// The JSON decoder boxes map[string]any, []any and json.Number into a
		// target that can hold `any` (see `decodesIntoAny`): this package's
		// lookup describes those values.
		this.decodesAny = decodesAny;
		// The type declarations inside their functions: such a type cannot be
		// named here.
		this.depLocalDecls = new Set();
		for (const p of deps)
			for (const d of p.decls ?? [])
				if (d.kind !== "TypeDecl")
					walkNodes(d, (n) => {
						if (n.kind === "TypeDecl") this.depLocalDecls.add(n);
					});
		// A package with a format call: %d and %+v call no methods, so an
		// error or Stringer in an interface is described by its type too.
		this.formatted = formatted;
		// The names the generated file gives the types of local declaration
		// files (see `spellNamespace`).
		this.hostNames = new Map(); // type -> name
		this.prefix = `gff_${String(pkgName).replace(/[^A-Za-z0-9_]/g, "_")}_`;
		this.builders = new Map(); // key -> function name
		this.wrappers = new Map(); // signature -> function name
		this.queue = [];
		this.out = [];
		this.counter = 0;
		this.needsLookup = false;
		this.topLevel = new Set();
		for (const p of programs)
			for (const d of p.decls ?? [])
				if (d.kind === "TypeDecl") this.topLevel.add(d.name);
	}

	// Qualifiers for the packages the generated code calls directly:
	// `qualifierFor` aliases any of them (`_gf_fmt`, `_gf_fmtrt`, `_gf_io`)
	// when the package declares a top-level name of the same spelling.
	fmt() {
		return this.qualifierFor(FMT_PATH);
	}

	rt() {
		return this.qualifierFor(RT_PATH);
	}

	io() {
		return this.qualifierFor("io");
	}

	// ── Type naming ─────────────────────────────────────────────

	key(t) {
		if (!t) return "?";
		const k = (x) => this.key(x);
		const byKind = {
			basic: () => unalias(t.name),
			named: () =>
				t.typeArgs?.length
					? `${t.name}[${t.typeArgs.map(k).join(",")}]`
					: t.name,
			pointer: () => `*${k(t.base)}`,
			slice: () => `[]${k(t.elem)}`,
			array: () => `[${t.size}]${k(t.elem)}`,
			map: () => `map[${k(t.key)}]${k(t.value)}`,
			struct: () => structTypeKey(t, k),
			interface: () =>
				isEmptyIface(t)
					? "any"
					: t.name
						? `iface:${t.name}`
						: `iface:${this.interfaceMethods(t, k)}`,
			func: () => this.funcString(t, k),
			namespace: () => `ns:${nsName(t)}`,
		};
		return (byKind[t.kind] ?? (() => `?${t.kind}`))();
	}

	// How %T prints the type.
	typeName(t) {
		return goTypeName(t, null, true, (x, go) => {
			switch (x?.kind) {
				case "basic":
					return x.name === "any" ? "interface {}" : unalias(x.name);
				case "named": {
					let name = x.name.replace(LOCAL_TYPE_SUFFIX, "");
					const at = name.indexOf("$$");
					if (at >= 0)
						name = `${suffixPackageName(name.slice(at + 2))}.${name.slice(0, at)}`;
					else if (!name.includes("."))
						name = `${this.declaringPackage(x)}.${name}`;
					return x.typeArgs?.length
						? `${name}[${x.typeArgs.map(go).join(",")}]`
						: name;
				}
				case "interface":
					// `error` is the universe interface; see RESULT.
					return x.name ? x.name : undefined;
				case "namespace":
					return nsName(x);
				case "struct":
				case "pointer":
				case "slice":
				case "array":
				case "map":
				case "func":
					return undefined;
				default:
					return "?";
			}
		});
	}

	// A type the generated file can name: declared at package level or by
	// another package (an instance of an imported generic type included), or a
	// function-local type, which the checker keeps in its type table under its
	// name. A type declared in a function of another package is not.
	isNamedInScope(t) {
		if (t._declNode && this.depLocalDecls.has(t._declNode)) return false;
		return (
			t.name.includes("$$") ||
			t.name.includes(".") ||
			this.topLevel.has(t.name) ||
			this.ownerOf(t) !== null ||
			this.checker.types.get(t.name) === t
		);
	}

	spellableNamed(t, ok, seen) {
		if (
			t.name.includes("[") ||
			!(t.typeArgs ?? []).every(ok) ||
			!this.isNamedInScope(t) ||
			this.unnameable(t) ||
			HOST_TYPE.test(t.name)
		)
			return false;
		// A named struct is as spellable as its fields (a type may hold itself).
		const u = under(t);
		if (u?.kind === "namespace") return false;
		if (u?.kind !== "struct" || seen.has(t)) return true;
		seen.add(t);
		return this.spellableStruct(u, ok);
	}

	// An unnamed interface is spellable when every method is exported (an
	// unexported name belongs to the package that declared it) and its
	// signature is.
	spellableInterface(t) {
		// `error` is the universe interface; see RESULT.
		if (t.name === "error" || isEmptyIface(t)) return true;
		if (t.name || t.unionConstraint || t._typeSetEmbeds?.length) return false;
		return [...(t.methods ?? [])].every(
			([name, m]) =>
				/^\p{Lu}/u.test(name) && this.spellable({ ...m, kind: "func" }),
		);
	}

	// The methods of an unnamed interface, in name order, each signature
	// spelled by `go`.
	interfaceMethods(t, go) {
		return [...(t.methods ?? [])]
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(
				([name, m]) =>
					`${name}${this.funcString({ ...m, kind: "func" }, go).slice("func".length)}`,
			)
			.join("; ");
	}

	// `interface{ M() int }`.
	spellInterface(t) {
		if (t.name || !t.methods || t.methods.size === 0)
			return super.spellInterface(t);
		return `interface{ ${this.interfaceMethods(t, (x) => this.spell(x))} }`;
	}

	// A `.d.ts` type is described by its name, and the generated file only
	// carries it as a value (see `spell`). A named type that holds one in a
	// slice, map or func is not spellable (see `spellableNamed`).
	spellableNamespace() {
		return true;
	}

	// A type of a declaration package (`gofront/dom`) is imported by the
	// generated file. One a local declaration file declares is bound in the
	// generated file under a name of its own (`checkGeneratedGo`): the name the
	// file gives it may be another file's type or need its namespace (`N.Item`).
	// Go source can spell any identifier, so the name is one nothing of the
	// package binds (`bindsName`): no declaration, import or dot import can
	// stand for it, and it is never exported (`getExportedTypes`).
	spellNamespace(t) {
		if (t._pkg) return `${this.qualifierFor(`gofront/${t._pkg}`)}.${t.name}`;
		let name = this.hostNames.get(t);
		if (!name) {
			const free = (n) => !this.isTaken(n) && !this.checker?.bindsName(n);
			let i = 0;
			while (!free(`${HOST_NAME}${i}`)) i++;
			name = `${HOST_NAME}${i}`;
			this.hostNames.set(t, name);
		}
		return name;
	}

	// A qualifier never takes a name a local `.d.ts` type was given.
	isTaken(n) {
		return super.isTaken(n) || [...this.hostNames.values()].includes(n);
	}

	// A field of an interface type is described by its value. A field of a
	// standard library type with no exported name (`bytes.Buffer`'s `readOp`)
	// is described by its underlying type: the generated file cannot name it.
	spellableStruct(t, ok) {
		return (t._structFields ?? []).every(
			(f) => isInterface(f.type) || ok(this.fieldType(f.type)),
		);
	}

	fieldType(t) {
		return t?.kind === "named" && this.unnameable(t) ? under(t) : t;
	}

	// ── Descriptions ────────────────────────────────────────────

	// Whether a method declared on a generic type has a pointer receiver:
	// instances hold substituted copies that lose the flag.
	ptrRecv(base, m, name) {
		if (Object.hasOwn(m, "_ptrRecv")) return Boolean(m._ptrRecv);
		return Boolean(
			this.checker.types.get(base.name)?._generic?.methods?.get(name)?._ptrRecv,
		);
	}

	// How the method set of `t` (a type or a pointer to one) holds the
	// string-valued method `name`: null when it does not, otherwise the chain
	// of embedded fields to the interface the method is promoted from (the
	// checker does not treat such a type as implementing the interface), or
	// null in `path` when the type declares or promotes it from a struct.
	hasFormatMethod(t, name) {
		const isPtr = t?.kind === "pointer";
		const base = isPtr ? t.base : t;
		if (
			this.checker?._isWasmPackage?.() &&
			this.checker?._promotedScalarInteriorType?.(base, name)
		)
			return null;
		return this.methodSetHas(base, name, isPtr, 0);
	}

	methodSetHas(base, name, isPtr, depth) {
		if (depth > 4 || !base) return null;
		const u = under(base);
		if (u?.kind === "interface") {
			const im = u.methods?.get(name);
			return im && returnsString(im) ? { path: [] } : null;
		}
		const m = methodOf(base, name);
		if (m) {
			if (!isPtr && this.ptrRecv(base, m, name)) return null;
			return returnsString(m) ? { path: null } : null;
		}
		if (u?.kind !== "struct") return null;
		// The checker's method set decides whether an embedded type promotes
		// it (two embeds tie, or a field of that name hides it); a struct it
		// computed none for still loses the methods a field hides.
		if (promotesMethod(u, name) === false || selectsField(u, name)) return null;
		for (const f of u._structFields ?? []) {
			if (!f.embedded) continue;
			const viaPtr = f.type?.kind === "pointer";
			const inner = viaPtr ? f.type.base : f.type;
			const found = this.methodSetHas(inner, name, isPtr || viaPtr, depth + 1);
			if (!found) continue;
			// Through an interface: the field names lead to it.
			return found.path
				? { path: [embeddedFieldName(f), ...found.path] }
				: found;
		}
		return null;
	}

	// The `Err`, `Str` and `GoStr` fields for a value of type `t`.
	methodFields(t, x) {
		let out = "";
		for (const [field, method] of Object.entries(FORMAT_METHODS)) {
			const found = this.hasFormatMethod(t, method);
			if (!found) continue;
			out += `, ${field}: ${found.path ? [x, ...found.path].join(".") : x}`;
		}
		return out;
	}

	// A Go expression of type fmtrt.Arg describing the value `x` of type `t`.
	describe(t, x) {
		t = defaultType(t);
		const rt = this.rt();
		const T = q(this.typeName(t));
		// A host object tells nothing of its own type: the description names it.
		if (t?.kind === "namespace")
			return `${rt}.Arg{K: ${rt}.KInterface, T: ${T}, V: ${x}}`;
		if (isInterface(t) || t?.kind === "typeParam") {
			if (this.formatted || !isMethodOnly(t)) this.needsLookup = true;
			return `${rt}.Arg{K: ${rt}.KInterface, V: ${x}}`;
		}
		const m = this.methodFields(t, x);
		const u = under(t);
		if (u?.kind === "basic") return this.describeBasic(u.name, T, x, m);
		return `${this.builder(t)}(${x})`;
	}

	describeInt(name, x, head) {
		const signed = INT_KINDS.has(name);
		// 64-bit kinds, uint, uintptr, and wasm int keep their value in I/U;
		// every other integer fits in a JS number (fmtrt.Arg.Num).
		const wide =
			WIDE_INT_KINDS.has(name) ||
			(this.checker.target === "wasm" && name === "int");
		const kind = signed ? "KInt" : "KUint";
		if (wide) return head(kind, signed ? `I: int64(${x})` : `U: uint64(${x})`);
		return head(kind, `Num: float64(${x})`);
	}

	describeBasic(name, T, x, m) {
		name = unalias(name);
		const rt = this.rt();
		const head = (k, rest) => `${rt}.Arg{K: ${rt}.${k}, T: ${T}, ${rest}${m}}`;
		if (name === "bool") return head("KBool", `B: bool(${x})`);
		if (name === "string") return head("KString", `S: string(${x})`);
		if (INT_KINDS.has(name) || UINT_KINDS.has(name))
			return this.describeInt(name, x, head);
		if (name === "float32" || name === "float64")
			return head(
				"KFloat",
				`Size: ${name === "float32" ? 32 : 64}, R: float64(${x})`,
			);
		if (name === "complex64" || name === "complex128")
			return head(
				"KComplex",
				`Size: ${name === "complex64" ? 64 : 128}, R: float64(real(${x})), Im: float64(imag(${x}))`,
			);
		return `${rt}.Arg{K: ${rt}.KInterface, V: ${x}}`;
	}

	// The function describing values of the composite type `t`.
	builder(t) {
		const key = this.key(t);
		let name = this.builders.get(key);
		if (!name) {
			name = `${this.prefix}a${this.counter++}`;
			this.builders.set(key, name);
			this.queue.push(() => this.genBuilder(name, t));
		}
		return name;
	}

	genBuilder(name, t) {
		const rt = this.rt();
		const T = q(this.typeName(t));
		const m = this.methodFields(t, "x");
		const u = under(t);
		const body = {
			struct: () => this.structArg(u, T, m),
			array: () => this.elemsArg("KArray", u, T, m, `${u.size}`),
			slice: () => this.elemsArg("KSlice", u, T, m, "len(x)"),
			simd: () => this.simdArg(u, T, m),
			map: () => this.mapArg(u, T, m),
			pointer: () => this.pointerArg(u, T, m, t),
			func: () =>
				`${rt}.Arg{K: ${rt}.KFunc, T: ${T}, Nil: x == nil, Ptr: x${m}}`,
		}[u.kind];
		const expr = body ? body() : `${rt}.Arg{K: ${rt}.KInterface, V: x}`;
		this.out.push(
			`func ${name}(x ${this.spell(t)}) ${rt}.Arg {\n\treturn ${expr}\n}`,
		);
	}

	structArg(u, T, m, x = "x") {
		const rt = this.rt();
		const cases = [];
		let n = 0;
		for (const f of u._structFields ?? []) {
			const names = f.embedded ? [embeddedFieldName(f)] : f.names;
			for (const name of names) {
				const ft = this.fieldType(f.type);
				// A blank field holds its zero value: describe that, never select
				// `x._` — no backend can look a blank field up by name.
				const sel = name === "_" ? this.zeroExpr(ft) : `${x}.${name}`;
				const desc = this.describe(ft, sel);
				cases.push(`\t\tcase ${n}:\n\t\t\treturn ${q(name)}, ${desc}`);
				n++;
			}
		}
		const field =
			n === 0
				? "nil"
				: `func(i int) (string, ${rt}.Arg) {\n\t\tswitch i {\n${cases.join("\n")}\n\t\t}\n\t\treturn "", ${rt}.Arg{}\n\t}`;
		return `${rt}.Arg{K: ${rt}.KStruct, T: ${T}, N: ${n}, Field: ${field}${m}}`;
	}

	// A Go expression for the zero value of type `t`. Blank fields hold their
	// zero value, so the formatter describes that instead of selecting the
	// blank field by name.
	zeroExpr(t) {
		const u = under(t);
		if (
			isInterface(t) ||
			u?.kind === "interface" ||
			t?.kind === "typeParam" ||
			t?.kind === "namespace"
		)
			return "nil";
		if (u?.kind === "basic") {
			const name = unalias(u.name);
			const lit = name === "string" ? '""' : name === "bool" ? "false" : "0";
			return t?.kind === "named" ? `${this.spell(t)}(${lit})` : lit;
		}
		if (u?.kind === "struct" || u?.kind === "array") {
			return t?.kind === "named" ? `${this.spell(t)}{}` : `${this.spell(u)}{}`;
		}
		if (u?.kind === "simd" || u?.kind === "shared") {
			const sp = t?.kind === "named" ? this.spell(t) : this.spell(u);
			return `func() ${sp} { var z ${sp}; return z }()`;
		}
		const sp = t?.kind === "named" ? this.spell(t) : `(${this.spell(u)})`;
		return `${sp}(nil)`;
	}

	// A vector prints as its lanes; Lane takes a constant index.
	simdArg(u, T, m) {
		const rt = this.rt();
		const cases = [];
		for (let i = 0; i < u.lanes; i++)
			cases.push(
				`\t\tcase ${i}:\n\t\t\treturn ${this.describe(u.elem, `x.Lane(${i})`)}`,
			);
		return `${rt}.Arg{K: ${rt}.KArray, T: ${T}, N: ${u.lanes}, Elem: func(i int) ${rt}.Arg {\n\t\tswitch i {\n${cases.join("\n")}\n\t\t}\n\t\treturn ${rt}.Arg{}\n\t}${m}}`;
	}

	elemsArg(kind, u, T, m, len) {
		const rt = this.rt();
		const isBytes = u.elem.kind === "basic" && unalias(u.elem.name) === "uint8";
		const bytes = isBytes
			? kind === "KSlice"
				? ", IsBytes: true, Bytes: []byte(x)"
				: ", IsBytes: true, Bytes: x[:]"
			: "";
		const nil = kind === "KSlice" ? ", Nil: x == nil, Ptr: x" : "";
		return `${rt}.Arg{K: ${rt}.${kind}, T: ${T}, N: ${len}${nil}${bytes}, Elem: func(i int) ${rt}.Arg {\n\t\treturn ${this.describe(u.elem, "x[i]")}\n\t}${m}}`;
	}

	mapArg(u, T, m) {
		const rt = this.rt();
		const key = this.describe(u.key, "k");
		const val = this.describe(u.value, "v");
		return `${rt}.Arg{K: ${rt}.KMap, T: ${T}, Nil: x == nil, Ptr: x, N: len(x), Entries: func() []${rt}.Entry {\n\t\tif x == nil {\n\t\t\treturn nil\n\t\t}\n\t\tes := make([]${rt}.Entry, 0, len(x))\n\t\tfor k, v := range x {\n\t\t\tes = append(es, ${rt}.Entry{Key: ${key}, Val: ${val}})\n\t\t}\n\t\treturn es\n\t}${m}}`;
	}

	pointerArg(u, T, m, t) {
		const rt = this.rt();
		const k = under(u.base)?.kind;
		const inner =
			k === "struct" || k === "array" || k === "slice" || k === "map"
				? `, Inner: func() ${rt}.Arg {\n\t\treturn ${this.describe(u.base, "*x")}\n\t}`
				: "";
		const boxed = k !== "struct" && k !== "array" ? ", Boxed: true" : "";
		// The address is the pointer's, whatever its type: a defined pointer
		// type in an \`any\` is a box of its own, so it is read as the
		// unnamed pointer it points with.
		const ptr = t?.kind === "named" ? `(${this.spell(u)})(x)` : "x";
		return `${rt}.Arg{K: ${rt}.KPtr, T: ${T}, Nil: x == nil, Ptr: ${ptr}${boxed}${inner}${m}}`;
	}

	// ── Call sites ──────────────────────────────────────────────

	// Whether an operand of static type `t` needs a description, or reaches
	// fmt in a form it understands: { wrap } or { bare, lookup }.
	classify(t, formatted = false) {
		t = defaultType(t);
		if (!t) return { bare: true, lookup: true };
		if (t.kind === "nil" || (t.kind === "basic" && t.name === "nil"))
			return { bare: true };
		if (mentionsTypeParam(t) || t.kind === "typeParam")
			return { bare: true, lookup: true };
		if (isInterface(t))
			return { bare: true, lookup: formatted || !isMethodOnly(t) };
		if (t.kind === "basic" && !t.alias) {
			if (t.name === "string" || t.name === "bool") return { bare: true };
			// A JS number holds an int exactly only up to 2^53: past it the
			// number reads as a float, so ints are described unless the
			// package is WebAssembly only.
			if (t.name === "int" && this.checker.target === "wasm")
				return { bare: true };
		}
		if (!this.spellable(t)) return { bare: true, lookup: true };
		// A named type whose value has String or Error answers to it as it is:
		// fmt asks the value.
		// (A string type is described: Print spaces only between operands that
		// are not strings, and a bare value does not say its kind.  So are
		// slices and maps, which WebAssembly does not box with their methods.)
		const declared = (m) => this.hasFormatMethod(t, m)?.path === null;
		// A format call may print it with %d or %+v, which call no methods, so
		// there it is described.
		if (
			!formatted &&
			t.kind === "named" &&
			(under(t)?.kind === "struct" ||
				(under(t)?.kind === "basic" && under(t).name !== "string")) &&
			(declared("Error") || declared("String"))
		)
			return { bare: true };
		return { wrap: true };
	}

	// The wrapper for a call with these operands.  A call that forwards the
	// results of another (`fmt.Println(f())`) is wrapped with every operand
	// typed exactly; null when one cannot be spelled.
	wrapper(fn, prefixType, operandTypes, kinds, exact) {
		const spelled = (t) => this.spell(defaultType(t));
		if (exact && !operandTypes.every((t) => this.spellable(defaultType(t))))
			return null;
		const sig = `${fn}|${prefixType ?? ""}|${exact ? "!" : ""}${operandTypes.map((t, i) => (exact || kinds[i].wrap ? this.key(defaultType(t)) : "any")).join(",")}`;
		let name = this.wrappers.get(sig);
		if (name) return name;
		name = `${this.prefix}${fn}_${this.wrappers.size}`;
		this.wrappers.set(sig, name);
		const params = [];
		if (prefixType)
			params.push(
				`p ${prefixType === "io.Writer" ? `${this.io()}.Writer` : prefixType}`,
			);
		if (isFormatted(fn)) params.push("format string");
		const args = [];
		operandTypes.forEach((t, i) => {
			const a = `a${i}`;
			if (kinds[i].wrap) {
				params.push(`${a} ${spelled(t)}`);
				args.push(this.describe(t, a));
			} else {
				params.push(`${a} ${exact ? spelled(t) : "any"}`);
				args.push(a);
			}
		});
		const callArgs = [
			...(prefixType ? ["p"] : []),
			...(isFormatted(fn) ? ["format"] : []),
			...args,
		].join(", ");
		this.out.push(
			`func ${name}(${params.join(", ")}) ${RESULT[fn]} {${ENSURE}\n\treturn ${this.fmt()}.${fn}(${callArgs})\n}`,
		);
		return name;
	}

	drain() {
		while (this.queue.length > 0) this.queue.shift()();
	}

	// ── The lookup ──────────────────────────────────────────────

	// Types an interface may hold that fmt prints: the types of the
	// package's expressions, its named types, and a pointer to each.
	candidateTypes() {
		const found = new Map();
		const add = (t, boxed = true) => {
			if (!this.lookupCase(t, boxed)) return;
			found.set(this.key(t), t);
			if (t.kind === "named" && under(t)?.kind !== "func")
				found.set(this.key({ kind: "pointer", base: t }), {
					kind: "pointer",
					base: t,
				});
		};
		// The decoder's own boxed types, added first: a program that mentions
		// []any, map[string]any or json.Number itself gets the same case from
		// its own types, and the decoded value must print the same way.
		if (this.decodesAny) for (const t of JSON_ANY_TYPES) add(t, true);
		for (const { type, node, via } of collectProgramTypes(
			this.programs,
			this.checker,
		)) {
			// A member of a package (fmt.Println) is no value of its own.
			if (
				via === "expr" &&
				this.checker.info.typeOf(node.expr)?.kind === "namespace"
			)
				continue;
			if (via === "declared" && !this.topLevel.has(type.name)) continue;
			add(type, via === "boxed");
		}
		for (const { type } of collectProgramTypes(
			this.depPrograms,
			this.checker,
			this.depInfoOf,
		).filter((e) => e.via === "boxed"))
			add(type, true);
		// Only instances of generic types (and pointers to them), and maps, slices and
		// arrays a generic body boxes into an interface: they are the types a package
		// never spells, and any other type here would take the place of the
		// dispatch a type parameter value already has.
		for (const { type, boxed } of this.genericBodyTypes()) {
			const base = type.kind === "pointer" ? type.base : type;
			if (
				(boxed && isMapSliceOrArray(type)) ||
				(base.kind === "named" && base.typeArgs?.length > 0)
			)
				add(type, Boolean(boxed));
		}
		return [...found.values()];
	}

	// The types the bodies of generic functions build for each instantiation
	// the package makes: `Box[T]{v}` inside `wrap[T]` is a `Box[int]` once
	// `wrap(2)` is called, a type no expression of the package spells.
	genericBodyTypes() {
		const decls = new Map();
		for (const program of this.programs)
			for (const d of program.decls ?? [])
				if (d.kind === "FuncDecl" && !d.recv && d.typeParams?.length)
					decls.set(d.name, d);
		if (decls.size === 0) return [];
		const out = [];
		const seen = new Set();
		const queue = [];
		const request = (call, map) => {
			const inst = this.genericInstance(call, map, decls);
			if (!inst || seen.has(inst.id) || seen.size >= 512) return;
			seen.add(inst.id);
			queue.push(inst);
		};
		for (const program of this.programs)
			walkNodes(program.decls, (node) => request(node, new Map()));
		while (queue.length > 0) {
			const { decl, map } = queue.shift();
			walkNodes(decl.body, (node) => {
				out.push(...this.bodyNodeTypes(node, map));
				request(node, map);
			});
		}
		return out;
	}

	// The types a node of an instantiated generic body adds: the node's own
	// type once substituted (a type without a type parameter is found by the
	// walk of the package already), and a map it boxes into an interface,
	// which is a type of its own (a type parameter's value keeps its dispatch).
	bodyNodeTypes(node, map) {
		const sub = (t) => defaultType(this.checker.substituteType(t, map));
		const out = [];
		const t = this.checker.info.typeOf(node);
		if (t && mentionsTypeParam(t)) out.push({ type: sub(t) });
		const src = node._ifaceSrc;
		if (isMapSliceOrArray(src) && mentionsTypeParam(src))
			out.push({ type: sub(src), boxed: true });
		return out;
	}

	// The instantiation of a generic function that `call` makes, with its
	// type arguments substituted through `map` (the instantiation of the
	// function that contains the call), or null for any other node or one
	// whose type arguments are still open.
	genericInstance(call, map, decls) {
		const info = this.checker.info;
		const generic = info.genericFnTypeOf(call);
		const decl = generic && decls.get(generic.name);
		const args = info.typeArgsOf(call) ?? info.typeArgsOf(call.func);
		if (!decl || args?.length !== generic.typeParams?.length) return null;
		const sub = args.map((a) => this.checker.substituteType(a, map));
		if (sub.some((a) => mentionsTypeParam(a))) return null;
		return {
			decl,
			id: `${decl.name}|${sub.map((a) => this.key(a)).join(",")}`,
			map: new Map(generic.typeParams.map((tp, i) => [tp.name, sub[i]])),
		};
	}

	lookupCase(t, boxed) {
		return Boolean(t) && this.usable(t) && isLookupCase(t, boxed);
	}

	usable(t) {
		if (!this.spellable(t) || mentionsTypeParam(t)) return false;
		if (isInterface(t) || under(t)?.kind === "interface") return false;
		if (t.kind === "basic") return false;
		if (t.kind === "func" || under(t)?.kind === "func") return true;
		// An array, map or slice is boxed by its Go type, so one with small
		// integer or boolean keys or elements no longer shadows its look-alikes in
		// the type switch. One holding funcs is described too, so `%T` names it.
		if (t.kind === "array" || t.kind === "map" || t.kind === "slice")
			return true;
		if (holdsFunc(t)) return false;
		return true;
	}

	genLookup() {
		const cases = [];
		const seen = new Set();
		for (const t of this.candidateTypes()) {
			const spelled = this.spell(t);
			if (seen.has(spelled)) continue;
			seen.add(spelled);
			cases.push(
				`\tcase ${spelled}:\n\t\treturn ${this.describe(t, "x")}, true`,
			);
		}
		this.drain();
		const rt = this.rt();
		const name = `${this.prefix}value`;
		this.out.push(
			[
				`func ${name}(v any) (${rt}.Arg, bool) {`,
				"\tswitch x := v.(type) {",
				...cases,
				"\tdefault:",
				"\t\t_ = x",
				"\t}",
				`\treturn ${rt}.Arg{}, false`,
				"}",
				"",
				`var _ = ${rt}.Register(${KEY}, ${name})`,
			].join("\n"),
		);
	}
}

// The kind literal of a basic type boxed into an interface, or null when the
// type is not one of the basic kinds fmt registers by name.
function boxedKindOf(t) {
	const u = under(t);
	if (u?.kind !== "basic") return null;
	const name = unalias(u.name);
	if (name === "bool") return "KBool";
	if (name === "string") return "KString";
	if (INT_KINDS.has(name)) return "KInt";
	if (UINT_KINDS.has(name)) return "KUint";
	if (name === "float32" || name === "float64") return "KFloat";
	if (name === "complex64" || name === "complex128") return "KComplex";
	return null;
}

// Adds the kind of every basic type `programs` boxes into an interface: such
// a value reaches fmt as an `any` operand, and fmt's describe gives it its
// kind by its dynamic type at run time.
function addBoxedKinds(kinds, programs, checker, infoOf = null) {
	for (const { type, via } of collectProgramTypes(programs, checker, infoOf)) {
		if (via !== "boxed") continue;
		// A type parameter value is boxed by its type argument: its dynamic
		// kind is decided at run time, so any basic kind can arrive through
		// it.  fmt registers every kind but float and complex itself.
		if (type?.kind === "typeParam") {
			kinds.add("KFloat");
			kinds.add("KComplex");
			continue;
		}
		// A dynamic JS value (JSON.parse, Math.PI, `.d.ts` any) may hold a JS
		// number that reaches fmt.describe as KFloat at run time.
		if (anyKind(type) === "dynamic") {
			kinds.add("KFloat");
			continue;
		}
		const k = boxedKindOf(type);
		if (k) kinds.add(k);
	}
}

// Whether `programs` box a value whose kind only the compiler registers: a
// float, a complex, a dynamic JS value (which may hold a number), or a type
// parameter value (boxed by its type argument, so any basic kind can arrive
// through it).  fmt registers every other kind itself.  A package that boxes
// one of these needs glue that registers the kind even without a fmt call site:
// the value reaches fmt through the interface with its dynamic kind at run
// time, and the registry is process-wide, so the fmt call may live in another
// package that cannot see this box.
function boxesRegisteredKind(programs, checker) {
	for (const { type, via } of collectProgramTypes(programs, checker)) {
		if (via !== "boxed") continue;
		if (type?.kind === "typeParam" || anyKind(type) === "dynamic") return true;
		const k = boxedKindOf(type);
		if (k === "KFloat" || k === "KComplex") return true;
	}
	return false;
}

// The kinds a program can format, and so the formatters its bundle must keep:
//
//   - every kind literal in the generated code: the descriptions the glue
//     builds, nested fields and lookup cases included;
//   - every basic kind boxed into an interface: such a value reaches fmt as an
//     `any` operand, and fmt's describe gives it its kind by its dynamic type
//     at run time, so the kind must be registered even though no description
//     of it is built here;
//   - the kinds the JSON decoder boxes when a package decodes into `any`
//     (bool, float64 and string);
//   - every basic kind when the package logs through testing: testing formats
//     its operands through fmt at run time, out of this package's view;
//   - float and complex when a type parameter value is boxed into an
//     interface — as a fmt operand or anywhere else in the program: it is
//     boxed by its type argument and reaches fmt with its dynamic kind at run
//     time, so any basic kind can arrive through it.
//
// Float and complex are the kinds whose formatters reach the strconv float
// code, so a program that cannot format them leaves that code out of its
// bundle (see RegisterFloat and RegisterComplex in stdlib/fmt).  A test build
// registers them through its driver instead (src/cli/test-runner.js): testing
// formats its own timings and benchmark results through fmt at run time.
function collectKindSet(
	gen,
	{ testing, decodesAny, boxedTypeParam, dynamicJs },
) {
	const kinds = new Set();
	let rt = null;
	for (const [name, path] of gen.qualifiers) {
		if (path === RT_PATH) {
			rt = name;
			break;
		}
	}
	if (rt) {
		const re = new RegExp(`\\b${rt}\\.K([A-Z][A-Za-z]*)`, "g");
		for (const m of gen.out.join("\n").matchAll(re)) kinds.add(`K${m[1]}`);
	}
	addBoxedKinds(kinds, gen.programs, gen.checker);
	addBoxedKinds(kinds, gen.depPrograms, gen.checker, gen.depInfoOf);
	if (decodesAny) {
		kinds.add("KBool");
		kinds.add("KFloat");
		kinds.add("KString");
	}
	if (testing.calls) {
		for (const k of ["KBool", "KInt", "KUint", "KFloat", "KComplex", "KString"])
			kinds.add(k);
	}
	// Only the float and complex formatters are left to the compiler: fmt's own
	// registration covers every other kind, so a type parameter value arriving
	// as any other kind still finds its formatter.
	if (boxedTypeParam) {
		kinds.add("KFloat");
		kinds.add("KComplex");
	}
	if (dynamicJs) kinds.add("KFloat");
	return kinds;
}

// FNV-1a of a string, in hex.
function hash(text) {
	let h = 0x811c9dc5;
	for (let i = 0; i < text.length; i++)
		h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
	return h.toString(16);
}

// The methods of *testing.T, *testing.B and testing.TB that format their
// operands like Print (Log, Error, Fatal, Skip) or like Printf (the f forms).
const TESTING_FORMATS = new Set(
	["Log", "Error", "Fatal", "Skip"].flatMap((m) => [m, `${m}f`]),
);
const TESTING_RECEIVER = /^(T|B|TB)\$\$testing$|^testing\.(T|B|TB)$/;

// Whether the package logs operands through testing's methods, and whether
// any of those calls is formatted. The operands reach fmt as `any` values, so
// the package needs the lookup (and, for a format call, the description of
// Stringers and errors) as for a forwarded Print call.
function findTestingCalls(programs, info = null) {
	const found = { calls: false, formatted: false };
	for (const program of programs)
		walkNodes(program.decls, (node) => {
			if (node.kind !== "CallExpr" || node.func?.kind !== "SelectorExpr")
				return;
			if (!TESTING_FORMATS.has(node.func.field)) return;
			let recv = info?.typeOf(node.func.expr);
			if (recv?.kind === "pointer") recv = recv.base;
			if (!TESTING_RECEIVER.test(recv?.name ?? "")) return;
			found.calls = true;
			if (isFormatted(node.func.field)) found.formatted = true;
		});
	return found;
}

// Whether a program reaches `fmt` without importing it: `fmt` is an implicit
// package (IMPLICIT_PACKAGES), and a `fmt.X` reference carries the fmt
// namespace type even with no import spec.  Such a program formats through fmt
// too, so its sites count like an imported one's.  Only the stdlib namespace
// counts (`_path`): a local package named `fmt` binds the same name, and its
// calls are its own.
function usesFmtNamespace(program, info = null) {
	let found = false;
	walkNodes(program.decls, (node) => {
		if (found || node.kind !== "SelectorExpr") return;
		const t = info?.typeOf(node.expr);
		if (t?.kind === "namespace" && t.name === FMT_PATH && t._path === FMT_PATH)
			found = true;
	});
	return found;
}

function findSites(programs, info = null) {
	const sites = [];
	const values = []; // uses that are not calls: the operands are unknown
	for (const program of programs) {
		const aliases = importAliases(program, FMT_PATH, "fmt");
		// Bind the implicit `fmt` name so its sites are seen; the generated file
		// imports fmt itself, so the wrappers resolve.
		if (aliases.size === 0 && usesFmtNamespace(program, info))
			aliases.add("fmt");
		if (aliases.size === 0) continue;
		const callees = new Set();
		const refs = [];
		walkNodes(program.decls, (node) => {
			if (
				node.kind === "CallExpr" &&
				isPackageMemberRef(node.func, aliases, FMT_PRINT_FUNCS, info)
			) {
				sites.push({ call: node, program });
				callees.add(node.func);
			} else if (isPackageMemberRef(node, aliases, FMT_PRINT_FUNCS, info)) {
				refs.push(node);
			}
		});
		for (const node of refs) if (!callees.has(node)) values.push(node);
	}
	return { sites, values };
}

// `fmt.Println(any(x))` formats x: the conversion hides the static type the
// description is made from, and drops nothing else.
function unwrapInterfaceConversions(call, skip, info = null) {
	const args = call.args ?? [];
	for (let i = skip; i < args.length; i++) {
		const a = args[i];
		if (a?.kind !== "TypeConversion" || !isInterface(info?.typeOf(a))) continue;
		const inner = a.expr;
		const t = defaultType(info?.typeOf(inner));
		if (t && t.kind !== "tuple" && !isInterface(t) && !inner._spread)
			args[i] = inner;
	}
}

// Whether the package passes json.Unmarshal or a Decode call a target that is
// not statically a pointer (an `any` that may hold a value): the decoder then
// reports the target's type, which only a registered lookup can name.
function hasJsonTargetNotPointer(programs, info = null) {
	let found = false;
	for (const program of programs) {
		if (
			![...importSpecs([program])].some(([, spec]) => spec.path === JSON_PATH)
		)
			continue;
		walkNodes(program.decls, (node) => {
			if (found || node.kind !== "CallExpr") return;
			const f = node.func;
			if (f?.kind !== "SelectorExpr") return;
			const at = f.field === "Unmarshal" ? 1 : f.field === "Decode" ? 0 : -1;
			const arg = node.args?.[at];
			const t = info?.typeOf(arg);
			if (at < 0 || !t) return;
			if (under(defaultType(t))?.kind !== "pointer") found = true;
		});
	}
	return found;
}

// The operand types of a call, or null when it cannot be wrapped.
function operandTypes(call, skip, info = null) {
	const args = call.args ?? [];
	if (args.some((a) => a?._spread)) return null;
	if (info?.isMultiForward(call)) {
		const types = info?.typeOf(args[0])?.types;
		return types ? types.slice(skip) : null;
	}
	return args.slice(skip).map((a) => info?.typeOf(a));
}

// Marks `call` to call the generated wrapper `name`, which takes the
// operands with their static types (every operand, for a forwarded call) and
// is not variadic.
function markCall(call, { name, kinds, skip, types, exact }, info = null) {
	const orig = info?.typeOf(call.func);
	const operand = (t, i) => (exact || kinds[i].wrap ? defaultType(t) : ANY);
	call.func._genEntry = name;
	const newType = {
		kind: "func",
		params: [...orig.params.slice(0, skip), ...types.map(operand)],
		returns: orig.returns,
		variadic: false,
	};
	call.func._type = newType;
	info?.setType(call.func, newType);
	if (exact) return;
	kinds.forEach((k, i) => {
		if (!k.wrap) return;
		const arg = call.args[skip + i];
		arg._ifaceBox = undefined;
		arg._ifaceSrc = undefined;
		arg._ifaceNamedType = undefined;
		arg._ifacePtrFields = undefined;
	});
}

// The source programs of the local packages `programs` imports, directly or
// through one another: the packages whose values reach this one's formatting.
// A package the build compiles beside this one names types this package
// cannot reach, and a generated file boxes the runtime's own types.  Also
// returns `infoOf`, each imported program's owning unit's `Info`: the
// imported nodes' types are not in this package's checker table.
function importedPrograms(programs, units) {
	const byKey = new Map(units.map((u) => [u.key, u]));
	const seen = new Set();
	const out = [];
	const infoOf = new Map();
	const visit = (progs) => {
		for (const p of progs)
			for (const key of [
				...(p._localImports?.values() ?? []),
				...(p._dotImports ?? []),
			]) {
				const unit = byKey.get(key);
				if (seen.has(key) || !unit) continue;
				seen.add(key);
				const own = (unit.programs ?? []).filter((q) => !q._generated);
				out.push(...own);
				for (const q of own) infoOf.set(q, unit.info);
				visit(own);
			}
	};
	visit(programs);
	return { programs: out, infoOf };
}

// Generates the formatters for a package's Print-family calls.  Returns null
// when it needs none; otherwise { body, imports, diagnostics } and redirects
// each call that needs a wrapper with `_genEntry`.
export function generateFmtFormatters(
	programs,
	checker,
	pkgName,
	options = {},
) {
	const { sites, values } = findSites(programs, checker.info);
	// encoding/json names the type of a target that is not a pointer with %T,
	// an operand that arrives through an interface.
	const usesJson = hasJsonTargetNotPointer(programs, checker.info);
	// The decoder boxes map[string]any, []any and json.Number into a target
	// that can hold `any` (src/lower/json-codecs.js decides when and writes
	// the answer through the options): the lookup of a package that decodes
	// into `any` describes those values wherever they print, including through
	// another package's fmt call, because the registry is process-wide.
	const decodesAny = options.decodesAny === true;
	const testing = findTestingCalls(programs, checker.info);
	if (
		sites.length + values.length === 0 &&
		!usesJson &&
		!testing.calls &&
		!decodesAny
	) {
		// A package with no fmt call site still emits glue when it boxes a float,
		// complex or type parameter into an interface: the value reaches fmt
		// through the interface with its dynamic kind at run time, and the
		// registry is process-wide, so the fmt call may live in another package.
		// This package's glue is where the kind gets registered.
		if (!boxesRegisteredKind(programs, checker)) return null;
	}
	const qualifiers = new Map();
	const imported = importedPrograms(programs, options.userUnits ?? []);
	const gen = new FmtGen(
		checker,
		pkgName,
		qualifiers,
		programs,
		testing.formatted || sites.some((s) => isFormatted(s.call.func.field)),
		imported.programs,
		decodesAny,
		imported.infoOf,
	);
	const diagnostics = [];
	const marks = [];
	let lookup = values.length > 0 || usesJson || testing.calls || decodesAny;
	// Whether a fmt operand is a type parameter value: it is boxed by its type
	// argument and reaches fmt with its dynamic kind at run time, so any basic
	// kind can arrive through it.
	let boxedTypeParam = false;
	let dynamicJs = false;
	for (const { call, program } of sites) {
		// Parsed trees outlive a build: forget how an earlier build wrapped it.
		delete call.func._genEntry;
		for (const a of call.args ?? []) if (a) delete a._boxTypeParam;
		const fn = call.func.field;
		const prefix = PRINT_FUNCS.get(fn);
		const formatted = isFormatted(fn);
		const skip = (prefix ? 1 : 0) + (formatted ? 1 : 0);
		const multiForward = checker.info.isMultiForward(call);
		if (!multiForward) unwrapInterfaceConversions(call, skip, checker.info);
		const types = operandTypes(call, skip, checker.info);
		if (!types) {
			lookup = true;
			if (
				(call.args ?? [])
					.slice(skip)
					.some((a) => anyKind(checker.info.typeOf(a)) === "dynamic")
			)
				dynamicJs = true;
			continue;
		}
		if (types.some((t) => anyKind(t) === "dynamic")) dynamicJs = true;
		const kinds = types.map((t) => gen.classify(t, formatted));
		if (kinds.some((k) => k.lookup)) lookup = true;
		// A type parameter value is boxed by its type argument (JS backend).
		if (!multiForward)
			types.forEach((t, i) => {
				if (t?.kind === "typeParam") {
					call.args[skip + i]._boxTypeParam = true;
					boxedTypeParam = true;
				}
			});
		if (!kinds.some((k) => k.wrap || k.lookup) && !multiForward) continue;
		const exact = multiForward;
		let prefixType = prefix;
		if (exact && prefix) {
			const t = defaultType(checker.info.typeOf(call.args[0])?.types[0]);
			prefixType = gen.spellable(t) ? gen.spell(t) : null;
		}
		const name =
			exact && prefix && !prefixType
				? null
				: gen.wrapper(fn, prefixType, types, kinds, exact);
		if (!name) {
			diagnostics.push({
				program,
				node: call.func.expr,
				message:
					"passing multiple return values to a variadic function is not supported in wasm packages; assign them to variables first",
			});
			continue;
		}
		marks.push({ call, name, kinds, skip, types, exact });
	}
	if (lookup) gen.needsLookup = true;
	gen.drain();
	if (gen.needsLookup) gen.genLookup();
	gen.drain();
	// The kinds this program can format decide which formatters the generated
	// code registers: float and complex reach the strconv float code, so a
	// program that cannot format them leaves it out of the bundle.
	const kinds = collectKindSet(gen, {
		testing,
		decodesAny,
		boxedTypeParam,
		dynamicJs,
	});
	const kindHooks = [];
	if (kinds.has("KFloat")) kindHooks.push("RegisterFloat");
	if (kinds.has("KComplex")) kindHooks.push("RegisterComplex");
	// The kind registrations ride on ensure() like the lookup registration: the
	// generated file's top-level statements come after the package's own code
	// in the bundle, so a package-level initialiser that formats runs before
	// them, and the wrapper has to register before it formats.  The top-level
	// `var _ =` statements register at module load too, for fmt calls no
	// wrapper of this package carries (testing formats its own operands and
	// timings through fmt at run time).
	const wrapped = gen.out.some((s) => s.includes(ENSURE));
	const ensureCall = wrapped && (gen.needsLookup || kindHooks.length > 0);
	if (ensureCall) {
		const lines = [];
		if (gen.needsLookup)
			lines.push(`\t${gen.rt()}.Register(${KEY}, ${gen.prefix}value)`);
		for (const hook of kindHooks) lines.push(`\t${gen.fmt()}.${hook}()`);
		gen.out.push(`func ${gen.prefix}ensure() {\n${lines.join("\n")}\n}`);
	}
	for (const hook of kindHooks) gen.out.push(`var _ = ${gen.fmt()}.${hook}()`);
	if (gen.out.length === 0 && diagnostics.length === 0) return null;
	for (const mark of marks) markCall(mark.call, mark, checker.info);
	const ensure = ensureCall ? `\n\t${gen.prefix}ensure()` : "";
	const source = gen.out.join("\n\n").replaceAll(ENSURE, ensure);
	const body = source.replaceAll(
		KEY,
		JSON.stringify(`${pkgName}:${hash(source)}`),
	);
	const imports = importsFor(qualifiers);
	// The names the generated file gives the local declaration files' types.
	const types = new Map([...gen.hostNames].map(([t, name]) => [name, t]));
	const fmtKinds = ["KFloat", "KComplex"].filter((k) => kinds.has(k));
	return { body, imports, diagnostics, types, fmtKinds };
}
