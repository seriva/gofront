// src/typechecker/print-operand.js
// The one rule that classifies each `print`/`println` operand into the form
// it prints as.  The checker rejects `illegal` operands at the operand as Go
// does, and both backends pick their output from the form: numbers, bools and
// strings keep today's output; `ref` prints `0x<id>`, `slice` prints
// `[<len>/<cap>]0x<id>`, `iface` prints `(0x<type id>,0x<value id>)`, and
// `complex` prints `(1+2i)` with each part in the `println` number style.
//
// Returns null when the operand has no static form to classify (a type
// parameter — both backends print its runtime value as Go does — or a missing
// type), so callers keep today's plain-value path for those.

// The basic-name forms of an untyped or basic operand.
function basicForm(name) {
	if (name === "bool") return "bool";
	if (name === "string") return "string";
	if (name === "complex64" || name === "complex128") return "complex";
	return "number";
}

function printTypeParamForm(t, checker) {
	if (!checker?._typeSetTerms) return null;
	const terms = checker._typeSetTerms(t, new Set());
	// Unconstrained (`any`) or method-only interfaces allow structs and
	// arrays, which cannot be printed (as in Go).
	if (!terms || terms.length === 0) return "illegal";
	const forms = new Set();
	for (const term of terms) {
		if (term.type?.kind === "basic" && term.type.name === "comparable")
			return "illegal";
		const f = printOperandForm(term.type, checker);
		if (f === "illegal") return "illegal";
		if (f) forms.add(f);
	}
	if (forms.size === 0) return null;
	if (forms.size === 1) return [...forms][0];
	const allBasic = [...forms].every(
		(f) => f === "number" || f === "bool" || f === "string",
	);
	return allBasic ? null : "dynamic";
}

export function printOperandForm(goType, checker = null) {
	let t = goType;
	// Follow `named`/`TypeName` chains through the checker's type table with a
	// bound, so a cyclic registration cannot loop forever.
	for (let hops = 0; hops < 64 && t; hops++) {
		switch (t.kind) {
			case "basic": {
				// `any` is the empty interface; every other basic name is a
				// numeric, bool or string kind (byte, rune, uintptr included).
				if (t.name === "any" || t.name === "interface{}") return "iface";
				if (t.name === "void") return null;
				return basicForm(t.name);
			}
			case "untyped":
				// An untyped constant takes its default type, which is basic.
				return basicForm(t.base);
			case "named": {
				if (t.underlying) {
					t = t.underlying;
					continue;
				}
				const entry = checker?.types?.get(t.name);
				if (entry && entry !== t) {
					t = entry;
					continue;
				}
				return null;
			}
			case "TypeName":
			case "Ident": {
				const resolved = checker?.types?.get(t.name);
				if (!resolved) return null;
				t = resolved;
				continue;
			}
			case "interface":
			case "InterfaceType":
				return "iface";
			case "pointer":
			case "PointerType":
			case "map":
			case "MapType":
			case "func":
			case "FuncType":
				// Pointers, maps and funcs print the reference's id.
				return "ref";
			case "slice":
			case "SliceType":
				return "slice";
			case "shared":
				// A `gofront/shared` buffer is a handle to linear memory: the
				// reference form.
				return "ref";
			case "struct":
			case "StructType":
			case "array":
			case "ArrayType":
			case "simd":
				// Go rejects struct and array operands of print; a vector is
				// not a Go type and has no printed shape.
				return "illegal";
			case "typeParam":
				return printTypeParamForm(t, checker);
			default:
				// `tuple`, `nil` and anything else: no static form; callers keep
				// the plain-value path.
				return null;
		}
	}
	return null;
}
