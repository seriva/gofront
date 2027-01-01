// src/lower/json-codecs.js
// encoding/json for wasm packages: per-type codecs generated as Go source.
//
// The WASM backend has no reflection, so every `json.Marshal` and
// `json.Unmarshal` call site gets codecs generated from the checked types.
// The generated functions are ordinary Go that calls internal/jsonrt (the
// scanner, the encoder state and the decoder state); they are parsed and
// checked as one extra file of the package and linked into app.wasm, never
// emitted as JS.  JSON field rules come from the checker's resolveJsonFields,
// which the JS backend uses too, so the two backends cannot drift.
//
// A call site whose argument has a concrete type gets an entry point for that
// type.  A call site with an interface-typed argument gets the dynamic entry,
// which switches over every type the program encodes or decodes anywhere.

import { importAliases, isPackageMemberRef } from "../parser/import-specs.js";
import { resolveJsonFields } from "../typechecker/resolve.js";
import {
	defaultType,
	embeddedFieldName,
	LOCAL_TYPE_SUFFIX,
	suffixPackageName,
} from "../typechecker/types.js";
import {
	collectProgramTypes,
	hasSharedRepr,
	holdsFunc,
	INT_KINDS,
	importsFor,
	isEmptyIface,
	mentionsTypeParam,
	methodOf,
	q,
	results,
	SHARED_REPR,
	TypeSpeller,
	UINT_KINDS,
	unalias,
	under,
	walkNodes,
} from "./gen-types.js";
import { goTypeName, structTypeKey } from "./go-type-name.js";

const JSON_PATH = "encoding/json";
const SITE_FUNCS = new Set(["Marshal", "MarshalIndent", "Unmarshal"]);

const FLOAT_KINDS = new Set(["float32", "float64"]);
const INT_BITS = {
	int: 64,
	int8: 8,
	int16: 16,
	int32: 32,
	int64: 64,
	uint: 64,
	uint8: 8,
	uint16: 16,
	uint32: 32,
	uint64: 64,
	uintptr: 64,
};
const REFLECT_NAME = { any: "interface {}" };
// The types the dynamic entry always handles: what decoding into `any` yields
// plus the other basic kinds a program may store in an interface.
const DYNAMIC_BASICS = [
	"bool",
	"string",
	"int",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"float32",
	"float64",
];

function isBasic(t, set) {
	const u = under(t);
	return u?.kind === "basic" && set.has(unalias(u.name));
}

const isRaw = (t) =>
	t?.kind === "named" && t.name === "RawMessage$$encoding$json";

const isNumber = (t) =>
	t?.kind === "named" &&
	(t.name === "json.Number" ||
		t.name === "encoding/json.Number" ||
		t.name?.startsWith("Number$$") ||
		t.name?.endsWith(".Number") ||
		(t.name === "Number" && under(t)?.name === "string"));

function isBytes(t) {
	const u = under(t);
	return (
		u?.kind === "slice" && !isRaw(t) && unalias(under(u.elem)?.name) === "uint8"
	);
}

const isNilType = (t) =>
	t?.kind === "nil" || (t?.kind === "basic" && t.name === "nil");

const isInterface = (t) =>
	isNilType(t) ||
	isEmptyIface(t) ||
	(t?.kind !== "basic" && under(t)?.kind === "interface");

// A method of a named type, or one an anonymous struct promotes from its
// embedded fields (`struct{ Num }`).
function methodOfType(t, name) {
	if (t?.kind === "struct") return t.methods?.get(name) ?? null;
	return methodOf(t, name);
}

// MarshalJSON() ([]byte, error)
function marshalerOf(t) {
	if (isRaw(t)) return null;
	const m = methodOfType(t, "MarshalJSON");
	if (m?.params?.length !== 0 || results(m).length !== 2) return null;
	return m;
}

// MarshalText() ([]byte, error), used when the type has no MarshalJSON.
function textMarshalerOf(t) {
	if (isRaw(t) || marshalerOf(t)) return null;
	const m = methodOfType(t, "MarshalText");
	if (m?.params?.length !== 0 || results(m).length !== 2) return null;
	return m;
}

// UnmarshalJSON([]byte) error
function unmarshalerOf(t) {
	if (isRaw(t)) return null;
	const m = methodOfType(t, "UnmarshalJSON");
	if (m?.params?.length !== 1 || results(m).length !== 1) return null;
	return m;
}

// The method a codec calls on `t` in place of visiting its contents, or null:
// for an encoder MarshalJSON, else MarshalText, a pointer-receiver one only at
// an addressable place (`addr`); for a decoder (`decode`) UnmarshalJSON.
function codecMethod(t, addr, decode) {
	if (decode) return unmarshalerOf(t) ? "UnmarshalJSON" : null;
	const m = marshalerOf(t) ?? textMarshalerOf(t);
	if (!m || (m._ptrRecv && !addr)) return null;
	return m === marshalerOf(t) ? "MarshalJSON" : "MarshalText";
}

function isSimpleKey(s) {
	return /^[A-Za-z0-9_ .-]*$/.test(s);
}

const isNamedOrPointer = (t) =>
	t.kind === "named" || (t.kind === "pointer" && t.base?.kind === "named");

class JsonCodecGen extends TypeSpeller {
	constructor(checker, pkgName, qualifiers, programs = []) {
		super(pkgName, qualifiers, programs, checker);
		this.prefix = `gfj_${String(pkgName).replace(/[^A-Za-z0-9_]/g, "_")}_`;
		this.enc = new Map(); // key -> { name, t, addr }
		this.dec = new Map();
		this.queue = [];
		this.out = [];
		this.entries = [];
		this.dynamic = false;
		this.dynamicDone = false;
		this.decTargets = [];
		this.counter = 0;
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
			interface: () => (isEmptyIface(t) ? "any" : `iface:${t.name ?? ""}`),
			func: () => this.funcString(t, k),
		};
		return (byKind[t.kind] ?? (() => `?${t.kind}`))();
	}

	// reflect's Type.String() of the type, for error messages.
	refl(t) {
		return goTypeName(t, null, true, (x, go) => {
			switch (x.kind) {
				case "basic":
					return REFLECT_NAME[x.name] ?? unalias(x.name);
				case "named": {
					let name = x.name.replace(LOCAL_TYPE_SUFFIX, "");
					const at = name.indexOf("$$");
					if (at >= 0) {
						const orig = name.slice(0, at);
						const suffix = name.slice(at + 2);
						const modPath = suffix.includes("$")
							? suffix.replaceAll("$", "/")
							: suffixPackageName(suffix);
						name = `${modPath}.${orig}`;
					} else if (!name.includes(".")) {
						name = `${this.declaringPackage(x)}.${name}`;
					}
					return x.typeArgs?.length
						? `${name}[${x.typeArgs.map(go).join(",")}]`
						: name;
				}
				case "interface":
					// A package's own `type error` is renamed before checking, so the
					// name is the universe interface and the spelling cannot be shadowed.
					return x.name === "error"
						? "error"
						: x.name
							? "interface {}"
							: undefined;
				case "namespace":
					return x.name;
				default:
					return undefined;
			}
		});
	}

	// A struct's own name in decode errors.
	shortName(t) {
		return t?.kind === "named" ? t.name.split(".").pop() : "";
	}

	// ── Encoders ────────────────────────────────────────────────

	// True when encoding an addressable `t` differs from a plain value: it, or
	// a value field inside it, has a pointer-receiver MarshalJSON.
	needsAddr(t, seen = new Set()) {
		if (!t || seen.has(t)) return false;
		seen.add(t);
		const m = marshalerOf(t) ?? textMarshalerOf(t);
		if (m) return Boolean(m._ptrRecv);
		const u = under(t);
		if (u?.kind === "struct")
			return resolveJsonFields(u).some((f) => this.needsAddr(f.type, seen));
		if (u?.kind === "array") return this.needsAddr(u.elem, seen);
		return false;
	}

	// The value-embedded scalar a codec for `t` would call a pointer-receiver
	// method on, through a method promoted from it, or null.  `wasm` and `both`
	// packages cannot take the address of a scalar inside a struct, so the
	// generated Go would not build.  `addr` is whether `t` sits at an
	// addressable place; `decode` picks the decoder over the encoder.  A type
	// whose codec calls its own method (see codecMethod) is not visited further.
	promotedScalar(t, addr, decode, seen = new Set()) {
		if (this.checker.target === "js" || !t) return null;
		const key = `${this.key(t)}${addr ? "&" : ""}`;
		if (seen.has(key)) return null;
		seen.add(key);
		const u = under(t);
		if (u?.kind === "pointer")
			return this.promotedScalar(u.base, true, decode, seen);
		const method = codecMethod(t, addr, decode);
		if (method) return this.checker._promotedScalarInteriorType(t, method);
		for (const [x, a] of this.jsonChildren(u, addr, decode)) {
			const hit = this.promotedScalar(x, a, decode, seen);
			if (hit) return hit;
		}
		return null;
	}

	// The types a codec for `u` visits inside it, with whether each sits at an
	// addressable place.
	jsonChildren(u, addr, decode) {
		if (u?.kind === "struct")
			return resolveJsonFields(u).map((f) => [f.type, addr]);
		if (u?.kind === "array") return [[u.elem, addr]];
		if (u?.kind === "slice") return [[u.elem, true]];
		if (u?.kind === "map") return [[u.value, addr && decode]];
		return [];
	}

	encFn(t, addr = false) {
		const a = addr && this.needsAddr(t);
		const key = this.key(t) + (a ? "&" : "");
		let e = this.enc.get(key);
		if (!e) {
			e = { name: `${this.prefix}e${this.counter++}`, t, addr: a };
			this.enc.set(key, e);
			this.queue.push(() => this.genEnc(e));
		}
		return e.name;
	}

	flagDynamic() {
		this.dynamic = true;
	}

	genEnc({ name, t, addr }) {
		const body = this.encBody(t, addr).map((l) => `\t${l}`);
		this.out.push(
			`func ${name}(e *jsonrt.Enc, v ${this.spell(t)}) {\n${body.join("\n")}\n}`,
		);
	}

	// Statements that encode the Go expression `x` of type `t`.
	encValue(t, x, addr) {
		if (holdsInterop(t)) return this.encInterop(t, x);
		return [`${this.encFn(t, addr)}(e, ${x})`];
	}

	// A JS-interop value has no Go source to spell, so it is encoded where it
	// sits: nil is `null` (an empty slice, map or array is `[]` or `{}`), and
	// anything else fails with the type's name.
	encInterop(t, x) {
		const u = under(t);
		const fail = (name) => `\te.FailType(${q(name)})`;
		if (isInteropValue(u))
			return [
				`if ${x} == nil {`,
				"\te.Null()",
				"} else {",
				fail(interopTypeName(u)),
				"}",
			];
		if (u.kind === "pointer")
			return [
				`if ${x} == nil {`,
				"\te.Null()",
				"} else {",
				fail(this.refl(t)),
				"}",
			];
		const [empty, elem] =
			u.kind === "map"
				? ["{}", holdsInterop(u.key) ? u.key : u.value]
				: ["[]", u.elem];
		if (u.kind === "array")
			return [
				`if ${u.size} == 0 {`,
				`\te.Lit(${q(empty)})`,
				"} else {",
				fail(this.refl(elem)),
				"}",
			];
		return [
			`if ${x} == nil {`,
			"\te.Null()",
			`} else if len(${x}) == 0 {`,
			`\te.Lit(${q(empty)})`,
			"} else {",
			fail(this.refl(elem)),
			"}",
		];
	}

	// `mt` is the type that declares the method (the pointee for a pointer).
	marshalCall(x, t, mt = t) {
		if (!marshalerOf(mt) && textMarshalerOf(mt))
			return [
				`out, err := ${x}.MarshalText()`,
				`e.TextMarshaled(out, err, ${q(this.refl(t))})`,
			];
		return [
			`out, err := ${x}.MarshalJSON()`,
			`e.Marshaled(out, err, ${q(this.refl(t))})`,
		];
	}

	// Raw messages, marshalers, byte slices and interfaces encode specially.
	encSpecial(t, addr) {
		if (isRaw(t)) return ["e.Raw([]byte(v))"];
		if (isNumber(t)) return ["e.Number(string(v))"];
		if (codecMethod(t, addr, false)) return this.marshalCall("v", t);
		if (isBytes(t)) return ["e.Bytes([]byte(v))"];
		if (isInterface(t)) {
			this.flagDynamic();
			return [`${this.prefix}encAny(e, v)`];
		}
		return null;
	}

	encBody(t, addr) {
		const special = this.encSpecial(t, addr);
		if (special) return special;
		const u = under(t);
		if (u.kind === "basic") return this.encScalar(t, "v");
		const byKind = {
			pointer: () => this.encPointer(t, u),
			slice: () => this.encSlice(u),
			array: () => this.encArray(u, addr),
			map: () => this.encMap(u),
			struct: () => this.encStruct(u, addr),
		};
		if (byKind[u.kind]) return byKind[u.kind]();
		return ["_ = v", `e.FailType(${q(this.refl(t))})`];
	}

	encPointer(t, u) {
		const lines = ["if v == nil {", "\te.Null()", "\treturn", "}"];
		if (marshalerOf(u.base) || textMarshalerOf(u.base))
			lines.push(...this.marshalCall("v", t, u.base));
		else lines.push(...this.encValue(u.base, "*v", true));
		return lines;
	}

	encSlice(u) {
		return [
			"if v == nil {",
			"\te.Null()",
			"\treturn",
			"}",
			"e.Byte('[')",
			"for i := 0; i < len(v); i++ {",
			"\tif i > 0 {",
			"\t\te.Byte(',')",
			"\t}",
			...this.encValue(u.elem, "v[i]", true).map((l) => `\t${l}`),
			"}",
			"e.Byte(']')",
		];
	}

	encArray(u, addr) {
		return [
			"e.Byte('[')",
			`for i := 0; i < ${u.size}; i++ {`,
			"\tif i > 0 {",
			"\t\te.Byte(',')",
			"\t}",
			...this.encValue(u.elem, "v[i]", addr).map((l) => `\t${l}`),
			"}",
			"e.Byte(']')",
		];
	}

	// Scalars encode their value; `x` has type `t` (basic underlying).
	encScalar(t, x) {
		const u = under(t);
		const n = unalias(u.name);
		if (n === "bool") return [`e.Bool(bool(${x}))`];
		if (n === "string") return [`e.Str(string(${x}))`];
		if (INT_KINDS.has(n)) return [`e.Int(int64(${x}))`];
		if (UINT_KINDS.has(n)) return [`e.Uint(uint64(${x}))`];
		if (n === "float32") return [`e.Float(float64(${x}), 32)`];
		if (n === "float64") return [`e.Float(float64(${x}), 64)`];
		return [`_ = ${x}`, `e.FailType(${q(this.refl(t))})`];
	}

	encMap(u) {
		const kt = u.key;
		const strKey = isBasic(kt, new Set(["string"]));
		const intKey = isBasic(kt, INT_KINDS);
		const uintKey = isBasic(kt, UINT_KINDS);
		if (!strKey && !intKey && !uintKey) {
			return ["_ = v", `e.FailType(${q(this.refl(u))})`];
		}
		const conv = strKey
			? "string(k)"
			: intKey
				? "jsonrt.IntKey(int64(k))"
				: "jsonrt.UintKey(uint64(k))";
		return [
			"if v == nil {",
			"\te.Null()",
			"\treturn",
			"}",
			"keys := make([]string, 0, len(v))",
			`vals := make(map[string]${this.spell(u.value)}, len(v))`,
			"for k, x := range v {",
			`\tks := ${conv}`,
			"\tkeys = append(keys, ks)",
			"\tvals[ks] = x",
			"}",
			"jsonrt.SortStrings(keys)",
			"e.Byte('{')",
			"for i, k := range keys {",
			"\te.KeyStr(i, k)",
			...this.encValue(u.value, "vals[k]", false).map((l) => `\t${l}`),
			"}",
			"e.Byte('}')",
		];
	}

	// The expression for "x has its zero value" under omitempty.
	emptyExpr(t, x) {
		const u = under(t);
		if (t.kind === "pointer" || u.kind === "pointer" || isInterface(t))
			return `${x} == nil`;
		if (u.kind === "slice" || u.kind === "map") return `len(${x}) == 0`;
		if (u.kind === "array") return u.size === 0 ? "true" : "false";
		if (u.kind === "struct") return "false";
		if (isInteropValue(u)) return `${x} == nil`;
		const n = unalias(u.name);
		if (n === "bool") return `!${x}`;
		if (n === "string") return `${x} == ""`;
		return `${x} == 0`;
	}

	quotable(f) {
		if (!f.quoted) return false;
		const t = f.type.kind === "pointer" ? f.type.base : f.type;
		if (marshalerOf(t)) return false;
		const u = under(t);
		return u?.kind === "basic" && DYNAMIC_BASICS.includes(unalias(u.name));
	}

	encQuoted(f, x) {
		const isPtr = f.type.kind === "pointer";
		const t = isPtr ? f.type.base : f.type;
		const scalar =
			unalias(under(t).name) === "string"
				? [`e.QStr(string(${isPtr ? `*${x}` : x}))`]
				: [
						"e.Byte('\"')",
						...this.encScalar(t, isPtr ? `*${x}` : x),
						"e.Byte('\"')",
					];
		if (!isPtr) return scalar;
		return [
			`if ${x} == nil {`,
			"\te.Null()",
			"} else {",
			...scalar.map((l) => `\t${l}`),
			"}",
		];
	}

	encStruct(u, addr) {
		const fields = resolveJsonFields(u);
		if (fields.length === 0) return ["_ = v", "e.Byte('{')", "e.Byte('}')"];
		const lines = ["e.Byte('{')", "n := 0"];
		for (const f of fields) {
			const path = f.path ?? [{ name: f.goName, isPtr: false }];
			const guards = [];
			let cur = "v";
			for (let i = 0; i < path.length - 1; i++) {
				cur += `.${path[i].name}`;
				if (path[i].isPtr) guards.push(`${cur} != nil`);
			}
			const access = `${cur}.${path[path.length - 1].name}`;
			const inner = [`x := ${access}`];
			const emit = [];
			const keyName = f.jsonKey;
			emit.push(
				isSimpleKey(keyName)
					? `e.Key(n, ${q(keyName)})`
					: `e.KeyStr(n, ${q(keyName)})`,
			);
			emit.push("n++");
			emit.push(
				...(this.quotable(f)
					? this.encQuoted(f, "x")
					: this.encValue(f.type, "x", addr)),
			);
			if (f.omitempty) {
				inner.push(`if !(${this.emptyExpr(f.type, "x")}) {`);
				inner.push(...emit.map((l) => `\t${l}`));
				inner.push("}");
			} else {
				inner.push(...emit);
			}
			const block = guards.length
				? [`if ${guards.join(" && ")} {`, ...inner.map((l) => `\t${l}`), "}"]
				: ["{", ...inner.map((l) => `\t${l}`), "}"];
			lines.push(...block);
		}
		lines.push("e.Byte('}')");
		return lines;
	}

	// The dynamic encoder: a type switch over every type the program encodes.
	genEncAny() {
		const cases = [];
		const seen = new Set();
		const f32 = this.enc.get("float32")?.name;
		for (const [key, e] of this.enc) {
			if (e.addr || seen.has(key)) continue;
			seen.add(key);
			if (isInterface(e.t)) continue;
			// A package that only lends its encoder knows its named types.
			if (this.registerOnly && !isNamedOrPointer(e.t)) continue;
			// Where one run-time shape serves both float sizes, a float64 that a
			// float32 holds exactly encodes as the float32 it most likely is.
			const body =
				f32 && e.t.kind === "basic" && e.t.name === "float64"
					? `\t\tif jsonrt.LooksFloat32(x) {\n\t\t\t${f32}(e, float32(x))\n\t\t} else {\n\t\t\t${e.name}(e, x)\n\t\t}`
					: `\t\t${e.name}(e, x)`;
			cases.push({
				t: e.t,
				src: `\tcase ${this.spell(e.t)}:\n${body}\n\t\treturn true`,
			});
		}
		for (const { t, scalar } of this.unsupportedEnc?.values() ?? []) {
			if (this.registerOnly && !isNamedOrPointer(t)) continue;
			const err = this.promotionError(t, scalar, "encoding");
			cases.push({
				t,
				src: `\tcase ${this.spell(t)}:\n\t\te.Fail(${err})\n\t\treturn true`,
			});
		}
		// JS numbers do not tell an int from a float64 or float32: whole numbers
		// take the int cases, then float64, then float32.
		const rank = ({ t }) =>
			t.name === "float64" ? 1 : t.name === "float32" ? 2 : 0;
		cases.sort((a, b) => rank(a) - rank(b));
		const known = `${this.prefix}encKnown`;
		this.out.push(
			[
				`func ${known}(e *jsonrt.Enc, v any) bool {`,
				"\tif v == nil {",
				"\t\te.Null()",
				"\t\treturn true",
				"\t}",
				"\tswitch x := v.(type) {",
				...cases.map((c) => c.src),
				"\tdefault:",
				"\t\t_ = x",
				"\t\treturn false",
				"\t}",
				"}",
				// Every package with codecs lends its dynamic encoder to the others,
				// so a value of a type another package declares still encodes.
				`var _ = jsonrt.RegisterEncoder(${known})`,
				`func ${this.prefix}encAny(e *jsonrt.Enc, v any) {`,
				`\tif !${known}(e, v) {`,
				"\t\te.EncodeDynamic(v)",
				"\t}",
				"}",
			].join("\n"),
		);
	}

	// ── Decoders ────────────────────────────────────────────────
	//
	// A struct decodes in place through its pointer (`func(d, p *S)`); every
	// other type is a value-style `func(d, cur T) T` that returns the decoded
	// value, because the WASM backend cannot take the address of a field or
	// element that holds a pointer.

	decInPlace(t) {
		return under(t)?.kind === "struct";
	}

	decFn(t) {
		const key = this.key(t);
		let d = this.dec.get(key);
		if (!d) {
			d = { name: `${this.prefix}d${this.counter++}`, t };
			this.dec.set(key, d);
			this.queue.push(() => this.genDec(d));
		}
		return d.name;
	}

	genDec({ name, t }) {
		const body = this.decBody(t).map((l) => `\t${l}`);
		const sp = this.spell(t);
		const sig = this.decInPlace(t)
			? `(d *jsonrt.Dec, p *${sp})`
			: `(d *jsonrt.Dec, cur ${sp}) ${sp}`;
		this.out.push(`func ${name}${sig} {\n${body.join("\n")}\n}`);
	}

	// Statements that decode a value of type `t` into the addressable
	// expression `lv`, reading from decoder `dv`.
	decInto(t, lv, dv = "d") {
		const fn = this.decFn(t);
		return this.decInPlace(t)
			? [`${fn}(${dv}, &${lv})`]
			: [`${lv} = ${fn}(${dv}, ${lv})`];
	}

	// The scalar-or-reference forms return `cur` unchanged when the value does
	// not apply (null, or a type error that was recorded).
	decBody(t) {
		const typ = q(this.refl(t));
		const special = this.decSpecial(t, typ);
		if (special) return special;
		const u = under(t);
		if (u.kind === "basic" && !isEmptyIface(t))
			return this.decScalar(t, u, typ);
		const byKind = {
			pointer: () => this.decPointer(u),
			slice: () => this.decSlice(u, t, typ),
			array: () => this.decArray(u, typ),
			map: () => this.decMap(u, t, typ),
			struct: () => this.decStruct(u, t, typ),
			interface: () =>
				isEmptyIface(t)
					? ["return d.Any()"]
					: [`d.Mismatch(${typ})`, "return cur"],
			basic: () => ["return d.Any()"],
		};
		return (byKind[u.kind] ?? (() => [`d.Mismatch(${typ})`, "return cur"]))();
	}

	decSpecial(t, typ) {
		if (isRaw(t)) return [`return ${this.spell(t)}(d.Raw())`];
		if (isNumber(t))
			return [
				`s, ok := d.Number(${typ})`,
				"if !ok {",
				"\treturn cur",
				"}",
				`return ${this.spell(t)}(s)`,
			];
		if (codecMethod(t, true, true)) return this.decUnmarshaler(t);
		if (isBytes(t)) return this.decBytes(t, typ);
		return null;
	}

	decUnmarshaler(t) {
		const inPlace = this.decInPlace(t);
		const recv = inPlace ? "p" : "x";
		const call = [
			"raw := d.Raw()",
			`if err := ${recv}.UnmarshalJSON(raw); err != nil {`,
			"\td.Fatal(err)",
			"}",
		];
		return inPlace ? call : ["x := cur", ...call, "return x"];
	}

	decBytes(t, typ) {
		return [
			"if d.Null() {",
			"\treturn nil",
			"}",
			"if d.IsArray() {",
			...this.decElems(under(t), t, typ),
			"}",
			`if b, ok := d.Bytes(${typ}); ok {`,
			`\treturn ${this.spell(t)}(b)`,
			"}",
			"return cur",
		];
	}

	decScalar(t, u, typ) {
		const n = unalias(u.name);
		const sp = this.spell(t);
		let call;
		if (n === "bool") call = `d.Bool(${typ})`;
		else if (n === "string") call = `d.String(${typ})`;
		else if (INT_KINDS.has(n)) call = `d.Int(${INT_BITS[n]}, ${typ})`;
		else if (UINT_KINDS.has(n)) call = `d.Uint(${INT_BITS[n]}, ${typ})`;
		else if (FLOAT_KINDS.has(n))
			call = `d.Float(${n === "float32" ? 32 : 64}, ${typ})`;
		else return [`d.Mismatch(${typ})`, "return cur"];
		return [
			`if v, ok := ${call}; ok {`,
			`\treturn ${sp}(v)`,
			"}",
			"return cur",
		];
	}

	decPointer(u) {
		const base = u.base;
		const lines = [
			"if d.Null() {",
			"\treturn nil",
			"}",
			"if cur == nil {",
			`\tcur = new(${this.spell(base)})`,
			"}",
		];
		if (this.decInPlace(base)) {
			lines.push(`${this.decFn(base)}(d, cur)`);
		} else {
			lines.push(`*cur = ${this.decFn(base)}(d, *cur)`);
		}
		lines.push("return cur");
		return lines;
	}

	// Decodes the elements of the array at the cursor into a new slice `s`.
	decElems(u, t, typ) {
		return [
			`if !d.ArrBegin(${typ}) {`,
			"\treturn cur",
			"}",
			`s := make(${this.spell(t)}, 0)`,
			"for d.NextElem() {",
			`\tvar x ${this.spell(u.elem)}`,
			...this.decInto(u.elem, "x").map((l) => `\t${l}`),
			"\ts = append(s, x)",
			"}",
			"return s",
		];
	}

	decSlice(u, t, typ) {
		return ["if d.Null() {", "\treturn nil", "}", ...this.decElems(u, t, typ)];
	}

	decArray(u, typ) {
		return [
			"if d.Null() {",
			"\treturn cur",
			"}",
			`if !d.ArrBegin(${typ}) {`,
			"\treturn cur",
			"}",
			"i := 0",
			"for d.NextElem() {",
			`\tif i < ${u.size} {`,
			...this.decInto(u.elem, "cur[i]").map((l) => `\t\t${l}`),
			"\t} else {",
			"\t\td.Skip()",
			"\t}",
			"\ti++",
			"}",
			`for ; i < ${u.size}; i++ {`,
			`\tvar zero ${this.spell(u.elem)}`,
			"\tcur[i] = zero",
			"}",
			"return cur",
		];
	}

	decMap(u, t, typ) {
		const kt = u.key;
		const strKey = isBasic(kt, new Set(["string"]));
		const intKey = isBasic(kt, INT_KINDS);
		const uintKey = isBasic(kt, UINT_KINDS);
		if (!strKey && !intKey && !uintKey)
			return [`d.Mismatch(${typ})`, "return cur"];
		const ks = this.spell(kt);
		let keyLines;
		if (strKey) {
			keyLines = [`k := ${ks}(d.Key())`];
		} else {
			const n = unalias(under(kt).name);
			keyLines = [
				`kv, ok := d.KeyInt(${INT_BITS[n]}, ${intKey}, ${q(this.refl(kt))})`,
				"if !ok {",
				"\td.Skip()",
				"\tcontinue",
				"}",
				`k := ${ks}(kv)`,
			];
		}
		return [
			"if d.Null() {",
			"\treturn nil",
			"}",
			`if !d.ObjBegin(${typ}) {`,
			"\treturn cur",
			"}",
			"m := cur",
			"if m == nil {",
			`\tm = make(${this.spell(t)})`,
			"}",
			"for d.NextKey() {",
			...keyLines.map((l) => `\t${l}`),
			`\tvar x ${this.spell(u.value)}`,
			...this.decInto(u.value, "x").map((l) => `\t${l}`),
			"\tm[k] = x",
			"}",
			"return m",
		];
	}

	decStruct(u, t, typ) {
		const fields = resolveJsonFields(u);
		for (const f of fields)
			if (holdsInterop(f.type))
				throw new Error(`json: cannot unmarshal into ${interopName(f.type)}`);
		const sname = this.shortName(t);
		const lines = [
			"if d.Null() {",
			"\treturn",
			"}",
			`if !d.ObjBegin(${typ}) {`,
			"\treturn",
			"}",
			"for d.NextKey() {",
		];
		if (fields.length === 0) {
			lines.push(
				"\tif d.DisallowUnknownFields {",
				"\t\td.UnknownField(d.Key())",
				"\t} else {",
				"\t\td.Skip()",
				"\t}",
				"}",
			);
			return lines;
		}
		lines.push("\tk := d.Key()", "\ti := -1", "\tswitch k {");
		fields.forEach((f, i) => {
			lines.push(`\tcase ${q(f.jsonKey)}:`, `\t\ti = ${i}`);
		});
		lines.push("\tdefault:");
		fields.forEach((f, i) => {
			lines.push(
				`\t\t${i > 0 ? "} else " : ""}if jsonrt.EqualFold(k, ${q(f.jsonKey)}) {`,
				`\t\t\ti = ${i}`,
			);
		});
		lines.push("\t\t}", "\t}", "\tswitch i {");
		fields.forEach((f, i) => {
			lines.push(`\tcase ${i}:`);
			lines.push(`\t\td.Enter(${q(sname)}, ${q(f.jsonKey)})`);
			lines.push(...this.decFieldLines(u, f).map((l) => `\t\t${l}`));
			lines.push("\t\td.Leave()");
		});
		lines.push(
			"\tdefault:",
			"\t\tif d.DisallowUnknownFields {",
			"\t\t\td.UnknownField(k)",
			"\t\t} else {",
			"\t\t\td.Skip()",
			"\t\t}",
			"\t}",
			"}",
		);
		return lines;
	}

	// Allocates the embedded pointers on the path to the field, then decodes it.
	decFieldLines(u, f) {
		const path = f.path ?? [{ name: f.goName, isPtr: false }];
		const lines = [];
		let cur = "p";
		for (let j = 0; j < path.length - 1; j++) {
			cur += `.${path[j].name}`;
			if (!path[j].isPtr) continue;
			const segType = this.embedType(u, path.slice(0, j + 1));
			lines.push(
				`if ${cur} == nil {`,
				`\t${cur} = new(${this.spell(segType)})`,
				"}",
			);
		}
		lines.push(...this.decField(f, `${cur}.${path[path.length - 1].name}`));
		return lines;
	}

	// The base type of the embedded pointer reached by `path`.
	embedType(u, path) {
		let cur = u;
		let ty = null;
		for (const seg of path) {
			const fl = (cur._structFields ?? []).find(
				(f) => f.embedded && embeddedFieldName(f) === seg.name,
			);
			ty = fl.type.kind === "pointer" ? fl.type.base : fl.type;
			cur = under(ty);
		}
		return ty;
	}

	decField(f, lv) {
		if (!this.quotable(f)) return this.decInto(f.type, lv);
		const t = f.type.kind === "pointer" ? f.type.base : f.type;
		const un = unalias(under(t).name);
		const kind = un === "string" ? "string" : un === "bool" ? "bool" : "number";
		return [
			`if sub := d.Unquote(${q(this.refl(t))}, ${q(kind)}); sub != nil {`,
			...this.decInto(f.type, lv, "sub").map((l) => `\t${l}`),
			"\td.Merge(sub)",
			"}",
		];
	}

	// ── Entry points ────────────────────────────────────────────

	// The value-encoding block every marshal/encode entry shares: the dynamic
	// encAny switch, or the static type assertion and the codec call.
	encodeValue(lines, argType) {
		if (entryArgKind(argType, false) === "dynamic") {
			this.flagDynamic();
			lines.push(`\t${this.prefix}encAny(e, v)`);
		} else {
			lines.push(
				`\tx, _ := v.(${this.spell(argType)})`,
				`\t${this.encFn(argType, false)}(e, x)`,
			);
		}
	}

	// The decode body the unmarshal and decode entries share: the static
	// pointer decode, the dynamic decAny switch, or the invalid-target error.
	decodeBody(lines, argType) {
		const kind = entryArgKind(argType, true);
		if (kind === "static") {
			this.decTargets.push(argType);
			lines.push(
				`\tp, _ := v.(${this.spell(argType)})`,
				"\tif p == nil {",
				`\t\treturn &jsonrt.InvalidUnmarshalError{Type: ${q(this.refl(argType))}, IsPtr: true}`,
				"\t}",
				...this.rootDecode(argType, "p").map((l) => `\t${l}`),
				"\treturn d.Done()",
			);
		} else if (kind === "dynamic") {
			lines.push(`\treturn ${this.prefix}decAny(d, v)`);
			this.dynamicDecode = true;
		} else {
			lines.push(
				"\t_ = d",
				"\t_ = v",
				`\treturn &jsonrt.InvalidUnmarshalError{Type: ${q(this.refl(argType))}}`,
			);
		}
	}

	entryMarshal(argType) {
		const name = `${this.prefix}marshal${this.entries.length}`;
		const lines = [
			`func ${name}(v any) ([]byte, error) {`,
			"\te := jsonrt.NewEnc()",
		];
		this.encodeValue(lines, argType);
		lines.push("\tb, err := e.Result()", "\treturn b, err", "}");
		this.entries.push(lines.join("\n"));
		return name;
	}

	// Statements that decode into the pointer `x` of pointer type `pt`.
	rootDecode(pt, x) {
		const base = pt.base;
		return this.decInPlace(base)
			? [`${this.decFn(base)}(d, ${x})`]
			: [`*${x} = ${this.decFn(base)}(d, *${x})`];
	}

	entryMarshalIndent(argType) {
		const name = `${this.prefix}marshal_indent${this.entries.length}`;
		const lines = [
			`func ${name}(v any, prefix, indent string) ([]byte, error) {`,
			"\te := jsonrt.NewEnc()",
		];
		this.encodeValue(lines, argType);
		lines.push(
			"\tb, err := e.Result()",
			"\tif err != nil {",
			"\t\treturn nil, err",
			"\t}",
			"\tout, err := jsonrt.AppendIndent(nil, b, prefix, indent)",
			"\treturn out, err",
			"}",
		);
		this.entries.push(lines.join("\n"));
		return name;
	}

	entryUnmarshal(argType) {
		const name = `${this.prefix}unmarshal${this.entries.length}`;
		const lines = [
			`func ${name}(data []byte, v any) error {`,
			"\td, err := jsonrt.NewDec(data)",
			"\tif err != nil {",
			"\t\treturn err",
			"\t}",
		];
		this.decodeBody(lines, argType);
		lines.push("}");
		this.entries.push(lines.join("\n"));
		return name;
	}

	entryEncode(argType) {
		const json = this.qualifierFor(JSON_PATH);
		const name = `${this.prefix}encode${this.entries.length}`;
		const lines = [
			`func ${name}(enc *${json}.Encoder, v any) error {`,
			"\tif enc.Err() != nil {",
			"\t\treturn enc.Err()",
			"\t}",
			"\te := jsonrt.NewEnc()",
			"\te.EscapeHTML = enc.EscapeHTML()",
		];
		this.encodeValue(lines, argType);
		lines.push(
			"\tb, err := e.Result()",
			"\tif err != nil {",
			"\t\treturn err",
			"\t}",
			"\treturn enc.EncodeRaw(b)",
			"}",
		);
		this.entries.push(lines.join("\n"));
		return name;
	}

	entryDecode(argType) {
		const json = this.qualifierFor(JSON_PATH);
		const name = `${this.prefix}decode${this.entries.length}`;
		const lines = [
			`func ${name}(dec *${json}.Decoder, v any) error {`,
			"\tdata, err := dec.ScanNext()",
			"\tif err != nil {",
			"\t\treturn err",
			"\t}",
			"\td, err := jsonrt.NewDec(data)",
			"\tif err != nil {",
			"\t\treturn err",
			"\t}",
			"\tdec.SetupDec(d)",
		];
		this.decodeBody(lines, argType);
		lines.push("}");
		this.entries.push(lines.join("\n"));
		return name;
	}

	// The dynamic decode entries: `decKnown` switches over every pointer type
	// this package decodes and registers itself with the runtime, so other
	// packages decode into its types too; `decAny` (the dynamic entry of a
	// decode site) consults it and then the registered decoders of the other
	// packages.
	genDecAny() {
		const seen = new Set();
		const cases = [];
		// The keys of the types this package's own decode sites target: those
		// are always decoded (and a type they cannot decode is the compile
		// error the docs describe); a type only registered for the other
		// packages is skipped when the generated Go cannot decode it.
		const own = new Set(this.decTargets.map((t) => this.key(t)));
		const pointers = this.programTypes().filter(
			(t) =>
				t.kind === "pointer" && (isEmptyIface(t.base) || !isInterface(t.base)),
		);
		// A pointer to a type parameter's variable names no type in JavaScript:
		// it decodes by its pointee's shape (see __isty), so these always exist.
		const shapes = this.registerOnly
			? []
			: ["any", "float64", "string", "bool", "int64"].map((n) => ({
					kind: "pointer",
					base: { kind: "basic", name: n },
				}));
		for (const pt of [...this.decTargets, ...pointers, ...shapes]) {
			const k = this.key(pt);
			if (seen.has(k)) continue;
			seen.add(k);
			if (!own.has(k) && (!this.spellable(pt) || reachesInterop(pt))) continue;
			// The generated Go cannot decode into it (see promotedScalar).
			const scalar = this.promotedScalar(pt, false, true);
			if (scalar) {
				cases.push(
					`\tcase ${this.spell(pt)}:`,
					`\t\treturn true, ${this.promotionError(pt, scalar, "decoding into")}`,
				);
				continue;
			}
			cases.push(
				`\tcase ${this.spell(pt)}:`,
				"\t\tif x == nil {",
				`\t\t\treturn true, &jsonrt.InvalidUnmarshalError{Type: ${q(this.refl(pt))}, IsPtr: true}`,
				"\t\t} else {",
				...this.rootDecode(pt, "x").map((l) => `\t\t\t${l}`),
				"\t\t\treturn true, nil",
				"\t\t}",
			);
		}
		const known = `${this.prefix}decKnown`;
		this.out.push(
			[
				`func ${known}(d *jsonrt.Dec, v any) (bool, error) {`,
				"\tswitch x := v.(type) {",
				...cases,
				"\tdefault:",
				"\t\t_ = x",
				"\t\treturn false, nil",
				"\t}",
				"}",
				// Every package with codecs lends its dynamic decoder to the others,
				// so a pointer to a type another package declares still decodes.
				`var _ = jsonrt.RegisterDecoder(${known})`,
			].join("\n"),
		);
		if (this.dynamicDecode) {
			this.out.push(
				[
					`func ${this.prefix}decAny(d *jsonrt.Dec, v any) error {`,
					`\tif ok, err := ${known}(d, v); ok {`,
					"\t\tif err != nil {",
					"\t\t\treturn err",
					"\t\t}",
					"\t\treturn d.Done()",
					"\t}",
					"\treturn d.DecodeDynamic(v)",
					"}",
				].join("\n"),
			);
		}
	}

	// Registers what the dynamic encoder handles, until nothing new appears.
	addDynamicTypes() {
		const anyT = { kind: "basic", name: "any" };
		if (!this.registerOnly) {
			for (const n of DYNAMIC_BASICS) this.encFn({ kind: "basic", name: n });
			this.encFn({ kind: "slice", elem: anyT });
			this.encFn({
				kind: "map",
				key: { kind: "basic", name: "string" },
				value: anyT,
			});
		}
		for (const t of this.programTypes()) this.encDynamic(t);
		for (const { type: t, via } of this.collectedTypes()) {
			if (via !== "boxed" || !t || mentionsTypeParam(t)) continue;
			if (!this.spellable(t)) continue;
			const u = under(t);
			if (!u || u.kind === "interface" || u.kind === "func") continue;
			this.encDynamic(t);
			this.encDynamic({ kind: "pointer", base: t });
		}
	}

	// Adds `t` to the dynamic encoder.  A type the generated Go cannot encode
	// (see promotedScalar) gets a case that fails with the reason instead: no
	// static check can tell whether such a value reaches an `any` that is
	// encoded, so the error waits for one that does.
	encDynamic(t) {
		const scalar = this.promotedScalar(t, false, false);
		if (!scalar) {
			this.encFn(t, false);
			return;
		}
		this.unsupportedEnc ??= new Map();
		this.unsupportedEnc.set(this.key(t), { t, scalar });
	}

	// The Go expression of the error a dynamic codec returns for `t`, whose
	// codec would need a pointer into the value-embedded `scalar`.
	promotionError(t, scalar, op) {
		const name = scalarName(scalar);
		const msg = `json: ${op} ${this.refl(t)} would call a pointer-receiver method promoted from a value-embedded scalar (${name}), which a ${this.checker.target} package cannot address; embed *${name} instead`;
		return `${this.qualifierFor("errors")}.New(${q(msg)})`;
	}

	// A struct holding a JS-interop value (a `.d.ts` interface) cannot be
	// written as a dynamic case, so it is not spellable either.
	spellableNamed(t, ok) {
		if (isJsonValue(t)) return true;
		return (
			!this.unnameable(t) &&
			!t.name.includes("[") &&
			(t.typeArgs ?? []).every(ok) &&
			!reachesInterop(t)
		);
	}

	// A type an instance of a generic function with a json site encodes: the
	// dynamic encoder adds it like a program type (see `programTypes`).
	noteInstantiated(t) {
		this.instantiated ??= new Map();
		this.instantiated.set(this.key(t), t);
	}

	addTypeArg(found, a) {
		const t = defaultType(a);
		if (!t || mentionsTypeParam(t) || !this.spellable(t) || isInterface(t))
			return;
		// An array or map of small integers would shadow its look-alikes in the
		// type switch (see SHARED_REPR).
		const ambiguous = !isCompositeType(t) && hasSharedRepr(t);
		if (holdsFunc(t) || ambiguous) return;
		found.set(this.key(t), t);
		const p = { kind: "pointer", base: t };
		found.set(this.key(p), p);
	}

	collectedTypes() {
		this.collected ??= collectProgramTypes(this.programs, this.checker);
		return this.collected;
	}

	// Types the program builds with composite literals, `&T{}`, make and new:
	// candidates for a value stored in an interface (an `any` map value, say).
	programTypes() {
		const found = new Map();
		for (const { type: t, node, via } of this.collectedTypes()) {
			// A generic call's type arguments are what its body encodes and
			// decodes through `T` and `&v`.
			if (via === "typeArg") this.addTypeArg(found, t);
			if (via !== "expr" || !t) continue;
			// A func literal in an interface reports its own type.
			if (node.kind === "FuncLit" && this.spellable(t)) {
				found.set(this.key(t), t);
				continue;
			}
			// Slices, arrays and maps reach an interface from any expression
			// (a function result, a variable), not only from a literal
			if (
				!buildsValue(node, this.checker?.info) &&
				!isCompositeType(t) &&
				!isFuncComposite(t) &&
				!isJsonValue(t)
			)
				continue;
			if (this.spellable(t) && under(t)?.kind !== "interface")
				found.set(this.key(t), t);
		}
		this.addInstantiated(found);
		return [...found.values()];
	}

	// The instantiated types of a generic function with a json site: what its
	// dynamic entry encodes at run time (see `noteInstantiated`).  They are
	// concrete types the program builds, so they register like the types an
	// expression builds, not like a call's type arguments (`addTypeArg`).
	addInstantiated(found) {
		for (const t of this.instantiated?.values() ?? []) {
			if (!this.spellable(t) || under(t)?.kind === "interface") continue;
			found.set(this.key(t), t);
			const p = { kind: "pointer", base: t };
			found.set(this.key(p), p);
		}
	}

	drain() {
		while (this.queue.length > 0) this.queue.shift()();
	}

	finish() {
		this.drain();
		while (this.dynamic && !this.dynamicDone) {
			this.dynamicDone = true;
			this.addDynamicTypes();
			this.drain();
		}
		if (this.dynamic) this.genEncAny();
		// A package with a dynamic decode site delegates to the other packages'
		// decoders, and a package without call sites of its own lends its types
		// to them (see genDecAny); a package whose sites are all static stays
		// out, as the dynamic encoder does (see genEncAny).
		if (this.dynamicDecode || this.registerOnly) {
			this.genDecAny();
			this.drain();
		}
	}

	// The generated declarations (the spine adds the header and imports).
	body() {
		return [...this.entries, ...this.out].join("\n\n");
	}
}

// A slice of booleans or small integers carries a tag of its Go type inside an
// interface, so it never shadows another slice type in the type switch.
const isTaggedSlice = (t) =>
	under(t)?.kind === "slice" && isBasic(under(t).elem, SHARED_REPR);

// A json entry point takes the dynamic path for a value whose type cannot be
// written as Go source: an interface, or a JS-interop value (see
// `reachesInterop`).
const dynamicEntryArg = (t) => !t || isInterface(t) || holdsInterop(t);

// How a json entry point handles its codec argument of type `t`: "dynamic"
// (see `dynamicEntryArg`), "invalid" for a decode target that is not a
// pointer (the call fails with InvalidUnmarshalError and decodes nothing), or
// "static" when a codec is generated for `t`.
function entryArgKind(t, decode) {
	if (dynamicEntryArg(t)) return "dynamic";
	if (decode && t.kind !== "pointer") return "invalid";
	return "static";
}

// A value of a `.d.ts` type: an interface or class, or a `Promise<T>`.
const isInteropValue = (u) => u.kind === "namespace" || u.kind === "promise";

const interopTypeName = (u) => (u.kind === "promise" ? "Promise" : u.name);

// json.RawMessage and json.Number values can reach an interface from any
// expression (a conversion, a field read).
// True when `t` is, or holds through pointers, elements and struct fields, a
// JS-interop type (a `.d.ts` interface) that has no Go source to spell.
function reachesInterop(t, seen = new Set(), viaStruct = true) {
	if (!t || seen.has(t)) return false;
	seen.add(t);
	const u = under(t) ?? t;
	switch (u.kind) {
		case "namespace":
		case "promise":
			return true;
		case "pointer":
			return reachesInterop(u.base, seen, viaStruct);
		case "slice":
		case "array":
			return reachesInterop(u.elem, seen, viaStruct);
		case "map":
			return (
				reachesInterop(u.key, seen, viaStruct) ||
				reachesInterop(u.value, seen, viaStruct)
			);
		case "struct":
			return (
				viaStruct &&
				(u._structFields ?? []).some((f) => reachesInterop(f.type, seen))
			);
		default:
			return false;
	}
}

// True when a value of type `t` is, or holds through pointers and elements
// (not through a named struct, which has its own codec), a JS-interop value.
const holdsInterop = (t) => reachesInterop(t, new Set(), false);

// The name of the JS-interop type that `t` is or wraps.
function interopName(t) {
	const u = under(t);
	if (isInteropValue(u)) return interopTypeName(u);
	if (u.kind === "map")
		return interopName(holdsInterop(u.key) ? u.key : u.value);
	return interopName(u.base ?? u.elem);
}

const isJsonValue = (t) => isRaw(t) || isNumber(t);

const isCompositeType = (t) => {
	const k = under(t)?.kind;
	return (
		(k === "slice" || k === "array" || k === "map") &&
		!holdsFunc(t) &&
		(isTaggedSlice(t) || !hasSharedRepr(t))
	);
};

// A slice, array or map holding funcs: it never encodes, but a nil one in an
// interface still does, as `null`, and a non-nil one names the func.
const isFuncComposite = (t) => {
	const k = under(t)?.kind;
	return (
		(k === "slice" || k === "array" || k === "map") &&
		holdsFunc(t) &&
		!hasSharedRepr(t)
	);
};

// A composite literal, `&x`, make or new: an expression that builds a value.
function buildsValue(node, info = null) {
	if (node.kind === "CompositeLit") return true;
	if (node.kind === "UnaryExpr") return node.op === "&";
	const name = info?.builtinNameOf(node);
	return node.kind === "CallExpr" && (name === "make" || name === "new");
}

const isJsonCall = (node, aliases, info) =>
	node.kind === "CallExpr" &&
	isPackageMemberRef(node.func, aliases, SITE_FUNCS, info);

function isStreamCall(node, info = null) {
	if (node.kind !== "CallExpr" || node.func?.kind !== "SelectorExpr")
		return null;
	const recvType = info?.typeOf(node.func.expr);
	const recvName = recvType?.name ?? recvType?.base?.name ?? "";
	const isEnc =
		recvName === "json.Encoder" ||
		recvName === "encoding/json.Encoder" ||
		recvName.startsWith("Encoder$$");
	if (isEnc && node.func.field === "Encode") return "Encode";
	const isDec =
		recvName === "json.Decoder" ||
		recvName === "encoding/json.Decoder" ||
		recvName.startsWith("Decoder$$");
	if (isDec && node.func.field === "Decode") return "Decode";
	return null;
}

// The generic declaration a json site's enclosing body shares with its
// instances, when there is one: a generic function carries its type parameters
// on the FuncDecl; a method carries them on its receiver's type
// (`func (g G[E]) M()`), so its site gets a pseudo declaration keyed
// `G.M` with the parameters its receiver binds (see `_receiverTypeParams`).
// A site inside one is shared by every instance, so its argument types
// mention those parameters.
function genericSiteDecl(d, checker) {
	if (d?.kind === "FuncDecl" && d.typeParams?.length) return d;
	if (d?.kind !== "MethodDecl") return null;
	const recvNamed = checker.types.get(d.recvType?.name);
	const generic = recvNamed?._generic;
	if (!generic?.typeParams?.length) return null;
	return {
		name: `${recvNamed.name}.${d.name}`,
		typeParams: checker._receiverTypeParams(d, generic),
	};
}

// Finds `json.Marshal/MarshalIndent/Unmarshal` call sites in the checked
// programs, and a diagnostic for each use of them that is not a call.
function findSites(programs, checker) {
	const sites = [];
	const diagnostics = [];
	for (const p of programs) {
		const aliases = importAliases(p, JSON_PATH, "json");
		const callees = new Set();
		const refs = [];
		for (const d of p.decls ?? []) {
			const decl = genericSiteDecl(d, checker);
			walkNodes(d, (node) => {
				if (isJsonCall(node, aliases, checker.info)) {
					sites.push({ call: node, fn: node.func.field, program: p, decl });
					callees.add(node.func);
				} else if (
					isPackageMemberRef(node, aliases, SITE_FUNCS, checker.info)
				) {
					refs.push(node);
				} else {
					const streamFn = isStreamCall(node, checker.info);
					if (streamFn)
						sites.push({ call: node, fn: streamFn, program: p, decl });
				}
			});
		}
		for (const node of refs)
			if (!callees.has(node))
				diagnostics.push({
					program: p,
					node: node.expr,
					message: `json.${node.field} cannot be used as a value`,
					hint: `call json.${node.field} directly`,
				});
	}
	return { sites, diagnostics };
}

const UNMARSHAL_ONLY = new Set(["Unmarshal"]);

// The decode a call node is: `json.Unmarshal`, or a `Decoder.Decode` stream
// call; null for any other call.
function decodeSiteFn(node, aliases, info = null) {
	if (node.kind !== "CallExpr") return null;
	const f = node.func;
	if (f?.kind !== "SelectorExpr") return null;
	if (
		f.field === "Unmarshal" &&
		isPackageMemberRef(f, aliases, UNMARSHAL_ONLY, info)
	)
		return "Unmarshal";
	if (f.field === "Decode" && isStreamCall(node, info) === "Decode")
		return "Decode";
	return null;
}

// Whether the decoder reads a value of type `t` with `d.Any()` (see
// `decBody`): the target is an empty interface, or holds one through the
// shapes the decoder walks into — a pointer's pointee, an element, a map key
// or value, a struct field.  A type with an UnmarshalJSON method decodes
// through the method, so the walk stops at it.
function reachesEmptyIface(t, seen = new Set(), depth = 0) {
	if (!t || depth > 16 || seen.has(t)) return false;
	seen.add(t);
	if (isEmptyIface(t)) return true;
	if (codecMethod(t, true, true)) return false;
	const u = under(t);
	const byKind = {
		pointer: () => reachesEmptyIface(u.base, seen, depth + 1),
		slice: () => reachesEmptyIface(u.elem, seen, depth + 1),
		array: () => reachesEmptyIface(u.elem, seen, depth + 1),
		map: () =>
			reachesEmptyIface(u.key, seen, depth + 1) ||
			reachesEmptyIface(u.value, seen, depth + 1),
		struct: () =>
			(u._structFields ?? []).some((f) =>
				reachesEmptyIface(f.type, seen, depth + 1),
			),
	};
	return (byKind[u.kind] ?? (() => false))();
}

// The generic decode sites of the imported units' generic declarations.  Each
// site carries the `Info` of the unit that checked it: its nodes are not in
// this package's checker table (see `siteDecodesAny`).
function collectDepGenericDecodeSites(userUnits) {
	const depGenericSites = new Map();
	for (const u of userUnits) {
		for (const p of u.programs ?? []) {
			const aliases = importAliases(p, JSON_PATH, "json");
			if (aliases.size === 0) continue;
			for (const d of p.decls ?? []) {
				if (!d?.typeParams?.length) continue;
				const found = [];
				walkNodes(d, (node) => {
					const fn = decodeSiteFn(node, aliases, u.info);
					if (fn) found.push({ node, fn, decl: d, info: u.info });
				});
				if (found.length > 0) depGenericSites.set(d, found);
			}
		}
	}
	return depGenericSites;
}

function siteDecodesAny(site, args, checker) {
	const t = defaultType(
		(site.info ?? checker.info)?.typeOf(
			site.node.args?.[site.fn === "Unmarshal" ? 1 : 0],
		),
	);
	if (!t) return false;
	const params = (site.decl.typeParams ?? []).map((tp) => tp.name);
	const sub = bindTypeArgs(t, params, args, checker);
	return Boolean(sub && !mentionsTypeParam(sub) && reachesEmptyIface(sub));
}

function hasDepGenericAnyDecode(
	programs,
	depGenericSites,
	instantiations,
	checker,
) {
	let hit = false;
	for (const p of programs) {
		for (const d of p.decls ?? []) {
			const ctxDecl = genericSiteDecl(d, checker);
			const ctxParams = (ctxDecl?.typeParams ?? []).map((tp) => tp.name);
			walkNodes(d, (node) => {
				if (hit) return;
				const gFn = checker.info.genericFnTypeOf(node);
				const typeArgs = checker.info.typeArgsOf(node);
				const gSites = gFn?.declNode ? depGenericSites.get(gFn.declNode) : null;
				if (!gSites || !typeArgs?.length) return;
				const argSets = ctxDecl
					? (instantiations.get(ctxDecl.name) ?? []).map(({ args }) =>
							typeArgs.map(
								(a) => bindTypeArgs(a, ctxParams, args, checker) ?? a,
							),
						)
					: [typeArgs];
				for (const args of argSets) {
					if (gSites.some((s) => siteDecodesAny(s, args, checker))) {
						hit = true;
						return;
					}
				}
			});
		}
	}
	return hit;
}

// Whether any of the package's json decode sites — or an imported package's
// generic decode site instantiated here — decodes into a target that can hold
// `any`: `d.Any()` boxes `map[string]any`, `[]any` and `Number` into it, so
// the fmt lookup describes those values wherever they print
// (src/lower/fmt-formatters.js).  A site inside a generic function decides by
// its instantiations (see `collectInstantiations`).
function decodesIntoAny(programs, checker, userUnits = []) {
	const sites = [];
	for (const p of programs) {
		const aliases = importAliases(p, JSON_PATH, "json");
		if (aliases.size === 0) continue;
		for (const d of p.decls ?? []) {
			const decl = genericSiteDecl(d, checker);
			walkNodes(d, (node) => {
				const fn = decodeSiteFn(node, aliases, checker.info);
				if (fn) sites.push({ node, fn, decl });
			});
		}
	}
	const depGenericSites = collectDepGenericDecodeSites(userUnits);
	if (sites.length === 0 && depGenericSites.size === 0) return false;
	const instantiations = collectInstantiations(programs, checker);
	const localHit = sites.some(({ node, fn, decl }) => {
		const t = defaultType(
			checker.info.typeOf(node.args?.[fn === "Unmarshal" ? 1 : 0]),
		);
		if (!t) return false;
		if (!mentionsTypeParam(t)) return reachesEmptyIface(t);
		return (instantiations.get(decl?.name) ?? []).some(({ args }) =>
			siteDecodesAny({ node, fn, decl }, args, checker),
		);
	});
	if (localHit || depGenericSites.size === 0) return localHit;
	return hasDepGenericAnyDecode(
		programs,
		depGenericSites,
		instantiations,
		checker,
	);
}

// The type arguments every call passes to each generic function or method,
// by the declaration's key (the function's name, or `G.M` for a method, as
// `genericSiteDecl` keys them): a json site inside one collects the types its
// instances encode (see `bindTypeArgs`).  A method call carries no type
// arguments of its own; its instantiated receiver's type arguments are the
// instantiation (`g.Make()` on `G[int16]` passes `[int16]`).  Each record
// also carries the enclosing generic declaration a call sits in (its `ctx`),
// so a call inside generic code can resolve its type parameters (see
// `resolveNestedInstantiations`).
function collectInstantiations(programs, checker) {
	const byName = new Map();
	const note = (name, args, ctx) => {
		const list = byName.get(name);
		if (list) list.push({ args, ctx });
		else byName.set(name, [{ args, ctx }]);
	};
	for (const p of programs)
		for (const d of p.decls ?? []) {
			// The generic declaration a call inside `d` shares with its instances
			// (see `genericSiteDecl`), when there is one: its type parameters are
			// what such a call passes.
			const siteDecl = genericSiteDecl(d, checker);
			const ctx = siteDecl
				? {
						name: siteDecl.name,
						params: siteDecl.typeParams.map((tp) => tp.name),
					}
				: null;
			walkNodes(d, (node) => {
				const gFn = checker.info.genericFnTypeOf(node);
				const name = gFn?.name;
				const typeArgs = checker.info.typeArgsOf(node);
				if (name && typeArgs?.length) {
					note(name, typeArgs, ctx);
					return;
				}
				if (node.kind !== "CallExpr" || node.func?.kind !== "SelectorExpr")
					return;
				const recv = checker.info.typeOf(node.func.expr);
				const base = recv?.kind === "pointer" ? recv.base : recv;
				if (base?.kind !== "named" || !base.typeArgs?.length) return;
				if (!checker.types.get(base.name)?._generic) return;
				note(`${base.name}.${node.func.field}`, base.typeArgs, ctx);
			});
		}
	resolveNestedInstantiations(byName, checker);
	return byName;
}

const TYPE_DEPTH = {
	pointer: (t, d) => 1 + d(t.base),
	slice: (t, d) => 1 + d(t.elem),
	array: (t, d) => 1 + d(t.elem),
	map: (t, d) => 1 + Math.max(d(t.key), d(t.value)),
	named: (t, d) =>
		t.typeArgs?.length ? 1 + Math.max(...t.typeArgs.map(d)) : 0,
	struct: (t, d) => {
		const fieldTypes = t._structFields
			? t._structFields.map((f) => f.type)
			: [...(t.fields?.values() ?? [])];
		return fieldTypes.length ? 1 + Math.max(...fieldTypes.map(d)) : 0;
	},
};

function typeDepth(t, seen = new Set()) {
	if (!t || typeof t !== "object" || seen.has(t)) return 0;
	const fn = TYPE_DEPTH[t.kind];
	if (!fn) return 0;
	seen.add(t);
	try {
		return fn(t, (x) => typeDepth(x, seen));
	} finally {
		seen.delete(t);
	}
}

// A call inside generic code passes type parameters of its enclosing
// declaration; every concrete instantiation of that declaration substitutes
// them, so the callee also registers the resolved arguments (see
// `bindTypeArgs` for the binding rules).  Resolution is transitive: an
// instantiation resolved this way can resolve the next call down a chain of
// generic calls, so rounds repeat until nothing new resolves.  Termination:
// a resolution whose arguments a record for that name already has is not
// pushed again, so a recursive call resolving against its own list stops
// adding once its concrete instantiation is registered, and rounds/depth are
// capped so polymorphic recursion (`f[[]T]`) terminates.
function resolveNestedInstantiations(byName, checker) {
	// The argument lists already registered per name, so a resolution equal to
	// one already present is not queued: a recursive call resolves against its
	// own list, and pushing the same arguments again would grow the list by one
	// record every round, forever.
	const present = new Set();
	for (const [name, records] of byName)
		for (const rec of records)
			if (concreteArgs(rec.args)) present.add(registeredKey(name, rec.args));
	for (let round = 0; round < 16; round++) {
		// Resolutions buffer until the round ends: a recursive call resolves
		// against its own list, which must not grow under the iteration.
		const added = [];
		for (const [name, records] of byName)
			for (const rec of records)
				if (rec.ctx)
					collectResolutions(rec, byName, name, present, added, checker);
		if (added.length === 0) break;
		for (const [name, bound] of added) {
			const list = byName.get(name);
			if (list) list.push({ args: bound, ctx: null });
		}
	}
}

// Every concrete instantiation of the record's enclosing declaration binds its
// type parameters (see `bindTypeArgs`); each bound result the record does not
// already have is queued for `resolveNestedInstantiations` to register.  A
// record tries each outer instantiation once (`seen`).
function collectResolutions(rec, byName, name, present, added, checker) {
	rec.seen ??= new Set();
	for (const outer of [...(byName.get(rec.ctx.name) ?? [])]) {
		if (rec.seen.has(outer) || !concreteArgs(outer.args)) continue;
		rec.seen.add(outer);
		const bound = rec.args.map((a) =>
			bindTypeArgs(defaultType(a), rec.ctx.params, outer.args, checker),
		);
		if (bound.some((b) => !b || typeDepth(b) > 8)) continue;
		const key = registeredKey(name, bound);
		if (present.has(key)) continue;
		present.add(key);
		added.push([name, bound]);
	}
}

// Whether every type argument is a concrete type (see
// `resolveNestedInstantiations`).
const concreteArgs = (args) =>
	args.every((a) => {
		const t = defaultType(a);
		return Boolean(t) && !mentionsTypeParam(t);
	});

// The dedupe key of one registered instantiation: its name and its arguments.
const registeredKey = (name, args) => `${name}\u0000${typeArgsKey(args)}`;

// A structural key of one type argument, for deduping resolved instantiations
// (see `resolveNestedInstantiations`): equal arguments key equal, different
// arguments key different.  Cycle-safe — a type met again while active prints
// `…` — so a recursive named or struct type keys without looping, while sibling
// branches sharing basic singletons still key distinctly.
function typeKey(t, seen = new Set()) {
	if (!t || typeof t !== "object") return String(t);
	if (seen.has(t)) return "…";
	seen.add(t);
	try {
		const k = (x) => typeKey(x, seen);
		const key = TYPE_KEY_PARTS[t.kind];
		return key ? key(t, k) : `other:${t.kind}`;
	} finally {
		seen.delete(t);
	}
}

// One writer per type kind: the key of that kind, given the key of each of its
// child types (`k`).
const TYPE_KEY_PARTS = {
	basic: (t) =>
		`basic:${t.name}${t.alias ? `:${t.alias}` : ""}${t._declared ? ":declared" : ""}${t._tainted ? ":tainted" : ""}`,
	typeParam: (t) => `param:${t.name}`,
	untyped: (t) => `untyped:${t.base}${t.rune ? ":rune" : ""}`,
	namespace: (t) => `ns:${t._pkg ?? ""}:${t.name}`,
	named: (t, k) => `named:${t.name}[${(t.typeArgs ?? []).map(k).join(",")}]`,
	pointer: (t, k) => `ptr:${k(t.base)}`,
	slice: (t, k) => `slice:${k(t.elem)}`,
	array: (t, k) => `array:${t.size}:${k(t.elem)}`,
	map: (t, k) => `map:${k(t.key)}:${k(t.value)}`,
	struct: (t, k) => {
		const fields =
			t._structFields ??
			[...(t.fields ?? new Map())].map(([name, type]) => ({
				names: [name],
				type,
			}));
		return `struct:${structTypeKey({ _structFields: fields }, k)}`;
	},
	interface: (t, k) =>
		`iface:${t.name ?? ""}:{${[...(t.methods ?? new Map())]
			.map(([name, m]) => `${name}:${k(m)}`)
			.join(";")}}`,
	func: (t, k) =>
		`func:(${(t.params ?? []).map(k).join(",")}):(${(t.returns ?? []).map(k).join(",")})`,
	tuple: (t, k) => `tuple:(${(t.types ?? []).map(k).join(",")})`,
};

const typeArgsKey = (args) => args.map((t) => typeKey(t)).join(",");

// The site type `t` with each type parameter bound to one instantiation's
// type argument: a copy of `t` with the parameters replaced.  Null when an
// argument is missing, still mentions a type parameter (a generic called from
// generic code), or the shape does not bind (a struct or func type parameter).
function bindNamedType(t, sub, checker) {
	if (!t.typeArgs?.length) return t;
	const boundArgs = t.typeArgs.map(sub);
	const ok =
		!boundArgs.some((a) => !a || mentionsTypeParam(a) || typeDepth(a) > 8) &&
		t._genericOf &&
		checker;
	return ok
		? checker.instantiateGenericWithArgs(t._genericOf, boundArgs)
		: null;
}

function bindStructType(t, sub) {
	if (t.name) return t;
	const fields = new Map();
	for (const [fn, ft] of t.fields ?? []) {
		const bft = sub(ft);
		if (!bft) return null;
		fields.set(fn, bft);
	}
	const structFields = t._structFields?.map((f) => {
		const bft = sub(f.type);
		return bft ? { ...f, type: bft } : null;
	});
	if (structFields?.some((f) => !f)) return null;
	return { ...t, fields, ...(structFields && { _structFields: structFields }) };
}

const BIND_KIND = {
	basic: (t) => t,
	named: (t, sub, checker) => bindNamedType(t, sub, checker),
	pointer: (t, sub) => {
		const base = sub(t.base);
		return base ? { ...t, base } : null;
	},
	slice: (t, sub) => {
		const elem = sub(t.elem);
		return elem ? { ...t, elem } : null;
	},
	array: (t, sub) => {
		const elem = sub(t.elem);
		return elem ? { ...t, elem } : null;
	},
	map: (t, sub) => {
		const key = sub(t.key);
		const value = sub(t.value);
		return key && value ? { ...t, key, value } : null;
	},
	struct: (t, sub) => bindStructType(t, sub),
};

function bindTypeArgs(t, params, args, checker, depth = 0) {
	if (!t || depth > 8) return null;
	if (t.kind === "typeParam") {
		const i = params.indexOf(t.name);
		return i >= 0 ? defaultType(args[i]) : null;
	}
	const handler = BIND_KIND[t.kind];
	if (!handler) return null;
	const sub = (x) => bindTypeArgs(x, params, args, checker, depth + 1);
	const out = handler(t, sub, checker);
	return out && mentionsTypeParam(out) ? null : out;
}

// The types the instances of a generic function with a json site encode: the
// site's argument type with each type parameter bound to one instantiation's
// type argument (see `bindTypeArgs`), for the type arguments their calls
// pass.  A value the site encodes carries its instantiated type's tag at run
// time, so the dynamic encoder needs a case for each.
function noteInstantiatedTypes(gen, site, t, instantiations) {
	if (!t || !mentionsTypeParam(t) || !site.decl) return;
	const params = site.decl.typeParams.map((tp) => tp.name);
	for (const { args } of instantiations.get(site.decl.name) ?? []) {
		const inst = bindTypeArgs(t, params, args, gen.checker);
		if (inst) gen.noteInstantiated(inst);
	}
}

// Each `json` call that gets a generated entry point: which argument holds the
// value it encodes or the pointer it decodes into, whether it decodes, and
// its entry point.  Every check of a call's argument reads it from here.
const CODEC_CALLS = {
	Marshal: { arg: 0, decode: false, entry: "entryMarshal" },
	MarshalIndent: { arg: 0, decode: false, entry: "entryMarshalIndent" },
	Unmarshal: { arg: 1, decode: true, entry: "entryUnmarshal" },
	Encode: { arg: 0, decode: false, entry: "entryEncode" },
	Decode: { arg: 0, decode: true, entry: "entryDecode" },
};

// The scalar a `wasm`/`both` codec for this call would need an address into
// (`promotedScalar`), when the call's argument `t` leads to one.  Only a codec
// the entry point generates for `t` counts (see `entryArgKind`).
function unsupportedPromotion(gen, spec, t) {
	if (entryArgKind(t, spec.decode) !== "static") return null;
	return gen.promotedScalar(t, false, spec.decode);
}

const scalarName = (t) => (t?.name ?? "scalar").split(".").pop();

function promotionDiagnostic(program, node, fn, scalar, checker) {
	const name = scalarName(scalar);
	return {
		program,
		node,
		message: `json.${fn} would call a pointer-receiver method promoted from a value-embedded scalar (${name}) in a ${checker.target} package; WebAssembly has no pointer into a struct field`,
		hint: CODEC_CALLS[fn].decode
			? `embed *${name} instead`
			: `embed *${name} instead, or pass the value instead of its address`,
	};
}

// Reports a call whose codec the generated Go cannot build (see
// `promotedScalar`); true when it did, so the call gets no entry point.  A
// value that reaches such a codec through an interface fails at run time
// instead (see `encDynamic`).  `t` is the call's codec argument.
function notePromotion(gen, checker, site, t, diagnostics) {
	const { call, fn, program } = site;
	const scalar = unsupportedPromotion(gen, CODEC_CALLS[fn], t);
	if (scalar)
		diagnostics.push(
			promotionDiagnostic(program, call.func.expr, fn, scalar, checker),
		);
	return Boolean(scalar);
}

// Records that the build uses `json` when this package calls it; returns
// whether the package has call sites (or misuses) of its own. One without
// them still lends its types to the dynamic encoder once `json` is in use.
// The flag is tracked per target so WASM-only use does not pull `json` into
// JS output (and vice versa).
function jsonTargets(checker) {
	return checker.target === "both" || !checker.target
		? ["js", "wasm"]
		: [checker.target];
}

function noteJsonUse(options, sites, diagnostics, checker) {
	if (sites.length > 0 && options.jsonBuild)
		for (const t of jsonTargets(checker)) options.jsonBuild[t] = true;
	return sites.length + diagnostics.length > 0;
}

// Generates the codec file for a package's `json` call sites.  Returns null
// when it has none; otherwise { body, imports, diagnostics } and marks each call's
// SelectorExpr with `_genEntry`, the entry point the WASM link calls instead.
export function generateJsonCodecs(programs, checker, pkgName, options = {}) {
	const { sites, diagnostics } = findSites(programs, checker);
	// Whether a decode site targets a value that can hold `any` (see
	// `decodesIntoAny`): the fmt lookup of such a package describes the
	// decoder's own boxed types.  The generators share no import of each other
	// (test/unit/compiler/lower.test.js), so the answer travels through the
	// options both receive, as `options.jsonBuild` does (GENERATORS in
	// src/link/stdlib.js runs this generator before the fmt one).
	options.decodesAny = decodesIntoAny(
		programs,
		checker,
		options.userUnits ?? [],
	);
	const registerOnly = !noteJsonUse(options, sites, diagnostics, checker);
	if (registerOnly && !jsonTargets(checker).some((t) => options.jsonBuild?.[t]))
		return null;
	const qualifiers = new Map();
	const gen = new JsonCodecGen(checker, pkgName, qualifiers, programs);
	const instantiations = collectInstantiations(programs, checker);
	if (registerOnly) {
		gen.registerOnly = true;
		gen.flagDynamic();
	}
	const pending = [];
	for (const site of sites) {
		const { call, fn, program } = site;
		// A site inside a generic function is shared by every instance, so a type
		// that mentions a type parameter takes the dynamic entry.
		const spec = CODEC_CALLS[fn];
		const t = defaultType(checker.info.typeOf(call.args[spec.arg]));
		const argType = mentionsTypeParam(t) ? null : t;
		noteInstantiatedTypes(gen, site, t, instantiations);
		if (
			fn === "Unmarshal" &&
			checker.target !== "js" &&
			argType?.base?.kind === "pointer"
		)
			diagnostics.push({
				program,
				node: call.func.expr,
				message:
					"json.Unmarshal into a pointer to a pointer is not yet available in wasm packages",
				hint: "declare the value and pass its address, or pass the pointer itself",
			});
		if (notePromotion(gen, checker, site, argType, diagnostics)) continue;
		const entry = gen[spec.entry](argType);
		pending.push([call.func, entry, fn === "Encode" || fn === "Decode"]);
	}
	gen.finish();
	if (
		registerOnly &&
		!gen.out.some(
			(o) => o.includes("RegisterEncoder") || o.includes("RegisterDecoder"),
		)
	)
		return null;
	for (const [sel, entry, isStream] of pending) {
		sel._genEntry = entry;
		if (isStream) sel._jsonStream = true;
	}
	return {
		body: gen.body(),
		imports: ["internal/jsonrt", ...importsFor(qualifiers)],
		diagnostics,
	};
}
