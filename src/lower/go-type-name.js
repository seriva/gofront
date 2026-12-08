// Go's `reflect` spelling of a type (`%T`, `%v` of a type argument, JSON error
// messages), shared by the fmt and JSON generators and by both backends
// (`backend/shared/fmt-types.js` re-exports it).  It lives in `lower` so the
// generators can use it without importing a backend.

import { displayTypeName, embeddedFieldName } from "../typechecker/types.js";

const stripHead = (name) => {
	const bracket = name.indexOf("[");
	const head = bracket < 0 ? name : name.slice(0, bracket);
	const tail = bracket < 0 ? "" : name.slice(bracket);
	return [displayTypeName(head), tail];
};

const qualify = (name, pkgName = null) => {
	const [d, tail] = stripHead(name);
	return (d.includes(".") ? d : `${pkgName || "main"}.${d}`) + tail;
};

const unqualify = (name) => {
	const [d, tail] = stripHead(name);
	return d + tail;
};

const PREDECLARED = new Set([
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
	"uintptr",
	"float32",
	"float64",
	"complex64",
	"complex128",
	"byte",
	"rune",
	"error",
]);

// A `.d.ts` type reference that is not resolved yet (`gofront/dom.Node`, or the
// bare `Plain` of a local declaration file) as `%T` prints the type.
const declarationTypeName = (alias) => alias.slice(alias.lastIndexOf("/") + 1);

// The escapes `strconv.Quote` writes for control characters.
const QUOTE_ESCAPES = {
	"\x07": "\\a",
	"\b": "\\b",
	"\f": "\\f",
	"\n": "\\n",
	"\r": "\\r",
	"\t": "\\t",
	"\v": "\\v",
	"\\": "\\\\",
	'"': '\\"',
};

// What `unicode.IsPrint` accepts: letters, marks, numbers, punctuation,
// symbols and the ASCII space.
const PRINTABLE = /^[\p{L}\p{M}\p{N}\p{P}\p{S} ]$/u;

const hex = (n, width) => n.toString(16).padStart(width, "0");

// A struct tag as `reflect` prints it: quoted like `strconv.Quote`, with
// printable characters kept and the others escaped (`\v`, `\x01`, `\u00a0`).
export const quoteTag = (tag) => {
	let out = '"';
	for (const c of tag) {
		const cp = c.codePointAt(0);
		if (QUOTE_ESCAPES[c]) out += QUOTE_ESCAPES[c];
		else if (PRINTABLE.test(c)) out += c;
		else if (cp < 0x80) out += `\\x${hex(cp, 2)}`;
		else if (cp < 0x10000) out += `\\u${hex(cp, 4)}`;
		else out += `\\U${hex(cp, 8)}`;
	}
	return `${out}"`;
};

// The builder-cache key of an unnamed struct, given the key of each field
// type. Tags are quoted so a tag holding the key's own delimiters (`:`, `;`,
// `}`) cannot make two different field lists share a key.
export const structTypeKey = (t, key) => {
	const fields = (t._structFields ?? []).map(
		(f) =>
			`${f.embedded ? `~${embeddedFieldName(f)}` : (f.names ?? []).join(",")}:${key(f.type)}:${f.tag ? quoteTag(f.tag) : ""}:${f.embedded ? 1 : 0}`,
	);
	return `struct{${fields.join(";")}}`;
};

// `M() int`: a method's signature without the `func` keyword.
const methodText = (name, sig, go) => `${name}${go(sig).slice("func".length)}`;

/**
 * Go's `reflect` spelling of a type: `int`, `main.Foo`, `[]main.Foo`,
 * `struct { X int "json:\"x\"" }`, `interface { M() int }`.  Takes checker
 * types and parsed type nodes; `specialized` maps the names of monomorphised
 * instances to their spelling.  `override(t, go)` may spell any node itself
 * (returning a string) before the default rules run; `go` recurses with the
 * same override.
 * @param {any} t
 * @param {Map<string, string> | null} [specialized]
 * @param {boolean} [qualifyNames]
 * @param {((t: any, go: (x: any) => string) => string | undefined) | null} [override]
 * @returns {string}
 */
export function goTypeName(
	t,
	specialized = null,
	qualifyNames = true,
	override = null,
) {
	const go = (x) => goTypeName(x, specialized, qualifyNames, override);
	const own = override?.(t, go);
	if (own !== undefined) return own;
	const q = (name, pkgName = null) =>
		qualifyNames ? qualify(name, pkgName) : unqualify(name);
	switch (t?.kind) {
		case "basic":
			if (t.alias) return declarationTypeName(t.alias);
			return t.name === "any" ? "interface {}" : t.name;
		case "namespace":
			// A `.d.ts` type shows its package (`dom.Element`).
			return t._pkg ? `${t._pkg}.${t.name}` : t.name;
		case "untyped":
			return t.base;
		case "TypeName":
		case "Ident":
			if (specialized?.has(t.name))
				return q(specialized.get(t.name), t._pkgName);
			if (t.name === "any") return "interface {}";
			return PREDECLARED.has(t.name) ? t.name : q(t.name, t._pkgName);
		case "GenericTypeName":
			return q(`${t.name}[${t.typeArgs.map(go).join(",")}]`, t._pkgName);
		case "named":
			return q(instanceName(t, go, qualifyNames), t._pkgName);
		case "interface":
			if (t.name)
				return PREDECLARED.has(t.name) ? t.name : q(t.name, t._pkgName);
			return interfaceText(t, go);
		case "InterfaceType":
			// A parsed interface literal: its methods, embedded ones included
			// once the monomorphiser has flattened them.
			return interfaceText(
				{
					methods: (t.methods ?? []).map((m) => [
						m.name,
						{ kind: "FuncType", params: m.params, returnType: m.returnType },
					]),
				},
				go,
			);
		case "struct":
		case "StructType": {
			if (t.name) return q(t.name, t._pkgName);
			// `struct { X int; main.P }`: an embedded field is just its type.
			const fields = [];
			for (const f of t._structFields ?? t.fields ?? []) {
				const tag = f.tag ? ` ${quoteTag(f.tag)}` : "";
				if (f.embedded) fields.push(`${go(f.type)}${tag}`);
				else
					for (const n of f.names ?? [])
						fields.push(`${n} ${go(f.type)}${tag}`);
			}
			return fields.length ? `struct { ${fields.join("; ")} }` : "struct {}";
		}
		case "pointer":
		case "PointerType":
			return `*${go(t.base)}`;
		case "slice":
		case "SliceType":
			return `[]${go(t.elem)}`;
		case "array":
		case "ArrayType":
			// A parsed array type carries its length as a literal node.
			return `[${typeof t.size === "object" ? (t.size?.value ?? 0) : (t.size ?? 0)}]${go(t.elem)}`;
		case "map":
		case "MapType":
			return `map[${go(t.key)}]${go(t.value)}`;
		case "func": {
			// A func without results is `func()`, not `func() void`.
			const rets = (t.returns ?? [])
				.flatMap((r) =>
					r?.kind === "tuple" || r?.kind === "TupleType"
						? (r.types ?? [])
						: [r],
				)
				.filter((r) => !(r?.kind === "basic" && r.name === "void"))
				.map(go);
			const ret =
				rets.length === 0
					? ""
					: rets.length === 1
						? ` ${rets[0]}`
						: ` (${rets.join(", ")})`;
			const params = (t.params ?? []).map((p, i, all) =>
				t.variadic && i === all.length - 1 ? `...${go(p)}` : go(p),
			);
			return `func(${params.join(", ")})${ret}`;
		}
		case "FuncType": {
			// A parsed func type: parameters and the result as written.
			const rt = t.returnType;
			const rets = !rt
				? []
				: rt.kind === "TupleType" || rt.kind === "tuple"
					? rt.types
					: [rt];
			const ret =
				rets.length === 0
					? ""
					: rets.length === 1
						? ` ${go(rets[0])}`
						: ` (${rets.map(go).join(", ")})`;
			const params = (t.params ?? []).map((p) =>
				p.variadic ? `...${go(p.type)}` : go(p.type),
			);
			return `func(${params.join(", ")})${ret}`;
		}
		default:
			return "interface {}";
	}
}

// `interface { M() int; N(x int) }`: an unnamed interface lists its methods
// sorted by name; an empty one is `interface {}`.
function interfaceText(t, go) {
	const ms = [...(t.methods ?? [])].sort(([a], [b]) => (a < b ? -1 : a > b));
	if (ms.length === 0) return "interface {}";
	return `interface { ${ms.map(([n, sig]) => methodText(n, sig, go)).join("; ")} }`;
}

// `Box[int]` for a generic instance: the checker's type arguments on JS, the
// spelling the monomorphiser recorded on WASM.
function instanceName(t, go, qualifyNames) {
	if (!qualifyNames && t._instanceKey) return t._instanceKey;
	if (t._goName) return t._goName;
	if (!t.typeArgs?.length) return t.name ?? "";
	return `${t.name}[${t.typeArgs.map(go).join(",")}]`;
}
