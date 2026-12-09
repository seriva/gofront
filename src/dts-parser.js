// Parses TypeScript .d.ts declaration files into GoFront's type system.
//
// Produces:
//   { types: Map<name, GoFrontType>, values: Map<name, GoFrontType> }
//
// Types / values are kept separate because TypeScript allows a name to be
// both a type alias (e.g. `export type mat4 = ...`) and a namespace
// (e.g. `export namespace mat4 { function create(): mat4 }`).
//
// Complex TypeScript types (generics, intersections, mapped types,
// conditional types, etc.) are simplified to `any`. A few forms are kept:
//   - `T | null` / `T | undefined`: T, marked `_nullable` (it may be `nil`).
//   - `Promise<T>`: `{ kind: "promise", elem: T }`; `await` yields T.
//   - `(a: A, b?: B) => R`: a `func` type marked `_dts` (a callback).
//   - `name?: T` parameters: the `func` type records `minArgs`, the number of
//     arguments a call must pass.
//   - `int`, `uint32`, `float32`, ...: the GoFront type (`number` is float64).
//   - `interface`/`class` declarations: a namespace-kind type tagged
//     `_dtsType`, with `extends` (names) and `_bases` (resolved in the file).
//
// Dictionary marker: an options object (a WebIDL dictionary) is declared with
// a `@dictionary` comment directly before its `interface`:
//
//   /** @dictionary */
//   interface BufferDescriptor { size: number; label?: string; }
//
// The type is tagged `_dictionary`. A parameter or variable of that type takes
// `nil`, a `map[string]any` literal whose constant keys are members of the
// interface (or of one it extends), and a struct value whose fields are such
// members; a member that is itself a dictionary is checked the same way. An
// interface without the comment accepts none of these.
//
// Declaration packages (`gofront/dom`, ...): `parseDeclarationPackage` parses a
// package's declarations and qualifies the type references that name one of its
// own types (`Node` becomes `gofront/dom.Node`, see `declarationTypeKey`), so
// the package keeps its own type table and a name another package or the
// program declares never collides with it. A reference written qualified
// (`dom.EventTarget`) names a type of another package, which the package lists
// in a header comment:
//
//   /// <reference types="gofront/dom" />

import {
	ANY,
	BOOL,
	FLOAT32,
	FLOAT64,
	INT,
	INT8,
	INT16,
	INT32,
	INT64,
	NIL,
	STRING,
	UINT,
	UINT8,
	UINT16,
	UINT32,
	UINT64,
	VOID,
} from "./typechecker/types.js";

const TS_PRIMITIVES = {
	// `number` is a float64; a declaration that returns or takes a whole
	// number names the GoFront integer type instead.
	number: FLOAT64,
	int: INT,
	int8: INT8,
	int16: INT16,
	int32: INT32,
	int64: INT64,
	uint: UINT,
	uint8: UINT8,
	uint16: UINT16,
	uint32: UINT32,
	uint64: UINT64,
	byte: UINT8,
	rune: INT32,
	float32: FLOAT32,
	float64: FLOAT64,
	string: STRING,
	boolean: BOOL,
	bool: BOOL,
	void: VOID,
	any: ANY,
	never: ANY,
	unknown: ANY,
	object: ANY,
	null: NIL,
	undefined: NIL,
	symbol: ANY,
	bigint: ANY,
};

// The type a declared name (an `enum`, or a `type` alias of `any`,
// `unknown`, `object`, ...) stands for: an `any` of its own, never the
// checker's `ANY`, which marks an unresolved or interop type the checker stays
// silent about (e.g. `make(Color)` of an enum reports that it cannot make any).
const declaredAny = () => ({ kind: "basic", name: "any" });

const DICTIONARY_MARK = "@dictionary";

const SKIP_MODIFIERS = new Set([
	"export",
	"declare",
	"abstract",
	"readonly",
	"static",
	"public",
	"private",
	"protected",
	"override",
]);

export class DtsParser {
	constructor(source) {
		this.src = source;
		this.pos = 0;
		this._dictEnd = null; // end of the last `@dictionary` comment
		this._nsPath = []; // the names of the namespaces being parsed, outermost first
	}

	// ── Low-level helpers ────────────────────────────────────────

	eof() {
		return this.pos >= this.src.length;
	}
	ch() {
		return this.src[this.pos];
	}
	ch1() {
		return this.src[this.pos + 1];
	}

	_skipLineComment() {
		const start = this.pos;
		while (!this.eof() && this.ch() !== "\n") this.pos++;
		this._noteComment(start);
	}

	_skipBlockComment() {
		const start = this.pos;
		this.pos += 2;
		while (!this.eof() && !(this.ch() === "*" && this.ch1() === "/"))
			this.pos++;
		if (!this.eof()) this.pos += 2;
		this._noteComment(start);
	}

	// Remembers where a `@dictionary` comment (see `_parseClassDecl`) ended.
	_noteComment(start) {
		if (this.src.slice(start, this.pos).includes(DICTIONARY_MARK))
			this._dictEnd = this.pos;
	}

	// Whether the declaration starting at `declStart` follows a `@dictionary`
	// comment with nothing but whitespace between them.
	_followsDictMark(declStart) {
		return (
			this._dictEnd !== null &&
			this._dictEnd <= declStart &&
			/^\s*$/.test(this.src.slice(this._dictEnd, declStart))
		);
	}

	skip() {
		while (!this.eof()) {
			const c = this.ch();
			if (c === " " || c === "\t" || c === "\r" || c === "\n") {
				this.pos++;
				continue;
			}
			if (c === "/" && this.ch1() === "/") {
				this._skipLineComment();
				continue;
			}
			if (c === "/" && this.ch1() === "*") {
				this._skipBlockComment();
				continue;
			}
			break;
		}
	}

	peek() {
		this.skip();
		return this.eof() ? "" : this.ch();
	}

	startsWith(s) {
		return this.src.startsWith(s, this.pos);
	}

	matchKw(kw) {
		this.skip();
		if (!this.src.startsWith(kw, this.pos)) return false;
		const next = this.src[this.pos + kw.length];
		if (next && /[a-zA-Z0-9_$]/.test(next)) return false; // not a whole word
		this.pos += kw.length;
		return true;
	}

	readIdent() {
		this.skip();
		const start = this.pos;
		while (!this.eof() && /[a-zA-Z0-9_$]/.test(this.ch())) this.pos++;
		return this.src.slice(start, this.pos);
	}

	consume(ch) {
		this.skip();
		if (this.ch() === ch) {
			this.pos++;
			return true;
		}
		return false;
	}

	// Skip a string literal
	skipStringLit() {
		const q = this.ch();
		this.pos++;
		while (!this.eof() && this.ch() !== q) {
			if (this.ch() === "\\") this.pos++;
			this.pos++;
		}
		this.pos++; // closing quote
	}

	// Skip balanced <...> (generic params)
	skipGenerics() {
		if (this.peek() !== "<") return;
		let d = 1;
		this.pos++;
		while (!this.eof() && d > 0) {
			const c = this.ch();
			if (c === "<") d++;
			else if (c === ">") d--;
			else if (c === '"' || c === "'") {
				this.skipStringLit();
				continue;
			}
			this.pos++;
		}
	}

	// Skip balanced {...}
	skipBlock() {
		this.skip();
		if (this.ch() !== "{") return;
		let d = 1;
		this.pos++;
		while (!this.eof() && d > 0) {
			const c = this.ch();
			if (c === "{") d++;
			else if (c === "}") d--;
			else if (c === '"' || c === "'") {
				this.skipStringLit();
				continue;
			}
			this.pos++;
		}
	}

	_trackBracketDepth(c, depths) {
		const oi = "<([{".indexOf(c);
		if (oi >= 0) {
			depths[oi]++;
			return true;
		}
		const ci = ">)]}".indexOf(c);
		if (ci >= 0 && depths[ci] > 0) {
			depths[ci]--;
			return true;
		}
		return false;
	}

	// Skip to the end of a type expression (stops at ; | , | ) | } | { | newline-after-token)
	skipTypeExpr(stopAt = ";,)}{") {
		const depths = [0, 0, 0, 0];
		while (!this.eof()) {
			const c = this.ch();
			if (this._trackBracketDepth(c, depths)) {
				this.pos++;
				continue;
			}
			if (!depths.some(Boolean) && stopAt.includes(c)) break;
			if (c === '"' || c === "'") {
				this.skipStringLit();
				continue;
			}
			this.pos++;
		}
	}

	// ── Type parsing ─────────────────────────────────────────────

	_parseTupleElement() {
		this.skip();
		if (this.startsWith("...")) this.pos += 3;

		const savedPos = this.pos;
		const ident = this.readIdent();
		if (ident) {
			this.skip();
			if (this.ch() === "?") {
				this.pos++;
				this.skip();
			}
			if (this.ch() === ":") {
				this.pos++;
				return this.parseType(false);
			}
		}
		this.pos = savedPos;
		return this.parseType(false);
	}

	_parseTupleType(inReturn) {
		this.consume("[");
		const elements = [];
		while (!this.eof() && this.peek() !== "]") {
			this.skip();
			if (this.ch() === "]") break;
			elements.push(this._parseTupleElement());
			this.skip();
			if (this.ch() !== ",") break;
			this.pos++;
		}
		this.consume("]");
		if (inReturn) {
			return { kind: "tuple", types: elements };
		}
		return { kind: "slice", elem: ANY };
	}

	// Parse a TypeScript type expression and return a GoFront type.
	// Always returns something; falls back to ANY for complex types.
	// A union keeps its first non-null member: `T | null` is T marked
	// `_nullable`, any other union member is discarded.
	parseType(inReturn = false) {
		const first = this._parseTypeNoUnion(inReturn);
		const members = [first];

		// Union / intersection: T | U  or  T & U
		// (skip() handles multi-line unions where | is on the next line)
		this.skip();
		while (!this.eof() && (this.ch() === "|" || this.ch() === "&")) {
			const union = this.ch() === "|";
			this.pos++;
			const member = this._parseTypeNoUnion(inReturn);
			if (union) members.push(member);
			this.skip();
		}
		return nullableUnion(members);
	}

	_parseTypeNoUnion(inReturn = false) {
		this.skip();

		// Skip modifiers
		while (this.matchKw("readonly") || this.matchKw("unique")) this.skip();

		// typeof X
		if (this.matchKw("typeof")) {
			this.skipTypeExpr();
			return ANY;
		}
		// keyof T
		if (this.matchKw("keyof")) {
			this.parseType();
			return ANY;
		}

		// Skip leading | or & (e.g. `export type X =\n  | T1\n  | T2`)
		this.skip();
		if (this.ch() === "|" || this.ch() === "&") this.pos++;

		let base = this._parseBaseType(inReturn);

		this.skip();
		// Array suffix: T[] or T[][]
		while (this.startsWith("[]")) {
			this.pos += 2;
			base = {
				kind: "slice",
				elem: base.kind === "tuple" ? { kind: "slice", elem: ANY } : base,
			};
			this.skip();
		}
		return base;
	}

	// `(a: A, b?: B) => R` is a function type; any other parenthesized type
	// only groups the type inside it.
	_parseParenType(inReturn = false) {
		const start = this.pos;
		this.pos++;
		this.skipTypeExpr(")");
		this.consume(")");
		this.skip();
		if (!this.startsWith("=>")) {
			// `(T | null)`, `(() => void)`: the parentheses only group a type.
			const end = this.pos;
			this.pos = start + 1;
			const inner = this.parseType(inReturn);
			this.pos = end;
			return inner;
		}
		this.pos = start;
		const params = this.parseParams();
		this.skip();
		this.pos += 2; // =>
		const ret = this.parseType(true);
		return { ...funcType(params, ret), _dts: true };
	}

	_parseTemplateLit() {
		while (!this.eof() && this.ch() !== "`") this.pos++;
		this.pos++;
		return STRING;
	}

	_parseNumericLit() {
		while (!this.eof() && /[0-9._-]/.test(this.ch())) this.pos++;
		return FLOAT64;
	}

	_parseNamedType(name) {
		if (TS_PRIMITIVES[name]) {
			this.skipGenerics();
			return TS_PRIMITIVES[name];
		}
		if (name === "true" || name === "false") return BOOL;
		if (name === "Promise" && this.peek() === "<") return this._parsePromise();
		this.skipGenerics();
		// `pkg.T` names the type T of another declaration package or namespace.
		let qualified = name;
		while (this.ch() === ".") {
			this.pos++;
			qualified += `.${this.readIdent()}`;
		}
		return { kind: "basic", name: "any", alias: qualified };
	}

	// `Promise<T>`; `await` of it yields T.
	_parsePromise() {
		this.pos++; // <
		const elem = this.parseType();
		this.skip();
		while (!this.eof() && this.ch() !== ">") this.pos++;
		this.consume(">");
		return { kind: "promise", elem };
	}

	_parseBaseType(inReturn = false) {
		this.skip();
		const c = this.ch();
		if (c === "[") {
			return this._parseTupleType(inReturn);
		}
		if (c === "{") {
			this.skipBlock();
			return ANY;
		}
		if (c === "(") return this._parseParenType(inReturn);
		if (c === '"' || c === "'") {
			this.skipStringLit();
			return STRING;
		}
		if (c === "`") return this._parseTemplateLit();
		if (/[0-9]/.test(c) || (c === "-" && /[0-9]/.test(this.src[this.pos + 1])))
			return this._parseNumericLit();
		const name = this.readIdent();
		if (!name) {
			this.pos++;
			return ANY;
		}
		return this._parseNamedType(name);
	}

	// ── Parameter list ───────────────────────────────────────────

	parseParams() {
		this.consume("(");
		const params = [];
		while (!this.eof() && this.peek() !== ")") {
			this.skip();
			if (this.ch() === ")") break;

			// rest param: ...name
			const isRest = this.startsWith("...");
			if (isRest) this.pos += 3;

			// param name (may be followed by ? for optional)
			const name = this.readIdent() || "_";
			this.skip();
			const optional = this.consume("?");

			// Type annotation
			let type = ANY;
			this.skip();
			if (this.ch() === ":") {
				this.pos++;
				type = this.parseType();
			}

			params.push({ name, type, variadic: isRest, optional });

			this.skip();
			if (this.ch() !== ",") break;
			this.pos++;
		}
		this.consume(")");
		return params;
	}

	// ── Body parsing ─────────────────────────────────────────────

	// Parse the interior of a namespace/class/interface/module block.
	// Returns a plain object: { memberName: GoFrontType }
	// `ns` (a namespace body) receives the declarations: its values, functions
	// and nested namespaces go to `ns.members` (JavaScript properties) and the
	// types it names to `ns.types`, so one name may be both (see
	// `mergeDeclaration`).
	parseBody(ns = null) {
		const members = ns ? ns.members : {};
		while (!this.eof() && this.peek() !== "}") {
			this._parseMember(members, ns);
		}
		return members;
	}

	_skipEnumBody() {
		this.skip();
		this.consume("{");
		while (!this.eof() && this.ch() !== "}") {
			this.readIdent();
			this.skip();
			if (this.ch() === "=") {
				this.pos++;
				this.skipTypeExpr(",}");
			}
			this.consume(",");
		}
		this.consume("}");
	}

	_skipModifiers() {
		while (true) {
			this.skip();
			let found = false;
			for (const mod of SKIP_MODIFIERS) {
				if (this._matchModifier(mod)) {
					found = true;
					break;
				}
			}
			if (!found) break;
		}
	}

	// Skips the modifier `mod` unless it is the name of a member (`readonly:
	// boolean`, `static(): void`, `static<T>(x: T): T`), which a `:`, `?`, `(`
	// or `<` follows.
	_matchModifier(mod) {
		const start = this.pos;
		if (!this.matchKw(mod)) return false;
		this.skip();
		if (this._namesMember()) {
			this.pos = start;
			return false;
		}
		return true;
	}

	// Whether the next character starts what follows a member's name. `new`
	// followed by `(` or `<` is a construct signature, so it names a member only
	// with `:` or `?` (`names` narrows the characters).
	_namesMember(names = ":?(<") {
		return !this.eof() && names.includes(this.ch());
	}

	_parseFuncDecl() {
		const name = this.readIdent();
		this.skipGenerics();
		const params = this.parseParams();
		this.skip();
		let ret = VOID;
		if (this.ch() === ":") {
			this.pos++;
			ret = this.parseType(true);
		}
		this.consume(";");
		return { name, val: funcType(params, ret) };
	}

	_parseMemberNewSig() {
		this.skipGenerics();
		this.parseParams();
		this.skip();
		if (this.ch() === ":") {
			this.pos++;
			this.parseType();
		}
		this.consume(";");
	}

	_parseTypeDecl() {
		const name = this.readIdent();
		this.skipGenerics();
		this.skip();
		let type = ANY;
		if (this.ch() === "=") {
			this.pos++;
			type = this.parseType();
		}
		this.consume(";");
		return { name, type: type === ANY ? declaredAny() : type };
	}

	// `A`, `a.B` or `A<T>`: a heritage clause entry, as its dotted name.
	_readHeritageName() {
		let name = this.readIdent();
		while (this.ch() === ".") {
			this.pos++;
			name += `.${this.readIdent()}`;
		}
		this.skipGenerics();
		return name;
	}

	// `extends A, B` of an interface or class (`implements` is not inherited
	// from); returns the names the declaration extends.
	_parseExtends() {
		const bases = [];
		if (this.matchKw("extends")) {
			do {
				this.skip();
				const base = this._readHeritageName();
				if (base) bases.push(base);
				this.skip();
			} while (this.consume(","));
		}
		return bases;
	}

	// An interface or class: a namespace-kind type tagged `_dtsType` so it is
	// told from a `declare namespace` (a value-only package) and from a
	// GoFront package. `extends` lists the names it inherits members from.
	// A declaration directly after a `@dictionary` comment is a dictionary
	// (`dictionary` true, tagged `_dictionary`): a parameter of that type
	// takes `nil`, a `map[string]any` literal whose constant keys are members
	// and a struct whose fields are members, as a JavaScript options object.
	_parseClassDecl(dictionary = false) {
		const name = this.readIdent();
		this.skipGenerics();
		this.skip();
		const bases = this._parseExtends();
		while (!this.eof() && this.ch() !== "{") this.pos++;
		this.consume("{");
		const body = this.parseBody();
		this.consume("}");
		this.consume(";");
		const ns = { kind: "namespace", name, members: body, _dtsType: true };
		if (dictionary) ns._dictionary = true;
		if (bases.length > 0) ns.extends = bases;
		return { name, ns };
	}

	_parseNamespaceDecl() {
		const name = this.readIdent() || this._readStringLit();
		this.skip();
		this.consume("{");
		const ns = newNamespace(name);
		const path = [...this._nsPath, name].join(".");
		this._nsPath.push(name);
		this.parseBody(ns);
		this._nsPath.pop();
		this.consume("}");
		this.consume(";");
		linkBases(Object.values(ns.types), (n) => ns.types[n]);
		// A type of this namespace is not one of the same name elsewhere, nor
		// one of a namespace of the same name another namespace holds.
		for (const [member, kind] of ns._kinds)
			if (kind === "type" && ns.types[member]?._dtsType)
				ns.types[member]._scope = path;
		// The outermost namespace qualifies the references of those it holds,
		// as only it knows each one's full path.
		if (this._nsPath.length === 0) qualifyNamespaceReferences(ns);
		return { name, ns };
	}

	_parseVarDecl() {
		const name = this.readIdent();
		this.skip();
		this.consume("?");
		let type = ANY;
		if (this.ch() === ":") {
			this.pos++;
			type = this.parseType();
		}
		this.skip();
		if (this.ch() === "=") {
			this.pos++;
			this.skipTypeExpr();
		}
		this.consume(";");
		return { name, type };
	}

	// Stores the declaration `entry` (`{ type, value }`) of `name`: in a
	// namespace body it merges with what the body already declares under that
	// name; in a class or interface body the member is its type or value.
	_declareMember(out, ns, name, entry) {
		if (!name) return;
		if (ns) declareInNamespace(ns, name, entry);
		else out[name] = entry.value ?? entry.type;
	}

	_parseMember(out, ns = null) {
		this.skip();
		if (this.eof() || this.ch() === "}") return;
		const dictionary = this._followsDictMark(this.pos);
		this._skipModifiers();
		this.skip();
		if (this.eof() || this.ch() === "}") return;
		const kw = this.readIdent();
		if (!kw) {
			this.pos++;
			return;
		}
		this.skip();
		// A member named like a keyword (`type: string`, `class(): void`).
		if (this._namesMember(kw === "new" ? ":?" : undefined)) {
			this._parseMemberDefault(kw, out);
			return;
		}
		switch (kw) {
			case "function": {
				const { name, val } = this._parseFuncDecl();
				this._declareMember(out, ns, name, { value: val });
				break;
			}
			case "new":
				this._parseMemberNewSig();
				break;
			case "type": {
				const { name, type } = this._parseTypeDecl();
				this._declareMember(out, ns, name, { type });
				break;
			}
			case "interface":
			case "class": {
				const { name, ns: decl } = this._parseClassDecl(dictionary);
				this._declareMember(out, ns, name, { type: decl });
				break;
			}
			case "namespace":
			case "module": {
				const { name, ns: decl } = this._parseNamespaceDecl();
				this._declareMember(out, ns, name, { type: decl, value: decl });
				break;
			}
			case "enum": {
				const name = this.readIdent();
				this._skipEnumBody();
				const type = declaredAny();
				this._declareMember(out, ns, name, { type, value: type });
				break;
			}
			case "const":
			case "let":
			case "var": {
				const { name, type } = this._parseVarDecl();
				this._declareMember(out, ns, name, { value: type });
				break;
			}
			default:
				this._parseMemberDefault(kw, out);
				break;
		}
	}

	_parseMemberDefault(name, out) {
		this.skip();
		this.consume("?"); // optional property
		this.skipGenerics();
		this.skip();

		if (this.ch() === "(") {
			// Method signature
			const params = this.parseParams();
			this.skip();
			let ret = VOID;
			if (this.ch() === ":") {
				this.pos++;
				ret = this.parseType(true);
			}
			this.consume(";");
			out[name] = funcType(params, ret);
		} else if (this.ch() === ":") {
			this.pos++;
			const type = this.parseType();
			this.consume(";");
			out[name] = type;
		} else {
			// Unknown — skip to next ;
			this.skipTypeExpr();
			this.consume(";");
		}
	}

	_readStringLit() {
		this.skip();
		const c = this.ch();
		if (c !== '"' && c !== "'") return null;
		this.pos++;
		const start = this.pos;
		while (!this.eof() && this.ch() !== c) this.pos++;
		const s = this.src.slice(start, this.pos);
		this.pos++;
		return s;
	}

	// ── Top-level parse ──────────────────────────────────────────

	_parseDeclareModuleWrapper() {
		if (this.matchKw("declare") && this.matchKw("module")) {
			this._readStringLit() || this.readIdent();
			this.skip();
			this.consume("{");
		}
	}

	parse() {
		const types = new Map();
		const values = new Map();

		this.skip();
		this._parseDeclareModuleWrapper();

		while (!this.eof() && this.peek() !== "}") {
			this.skip();
			if (this.eof() || this.ch() === "}") break;

			const dictionary = this._followsDictMark(this.pos);
			this._skipModifiers();

			this.skip();
			if (this.eof() || this.ch() === "}") break;

			const kw = this.readIdent();
			if (!kw) {
				this.pos++;
				continue;
			}

			this.skip();
			const savedPos = this.pos;
			try {
				this._parseTopLevelDecl(kw, types, values, dictionary);
			} catch (err) {
				this.pos = savedPos;
				// skip to next top-level boundary (;, }, or EOF) to resume parsing
				while (!this.eof() && this.ch() !== ";" && this.ch() !== "}")
					this.pos++;
				this.consume(";");
				console.warn(
					`[dts-parser] skipping malformed declaration '${kw}': ${err.message}`,
				);
			}
		}

		linkBases(types.values(), (n) => types.get(n));
		return { types, values };
	}

	// Declares `name` at the top level: a declaration of a name already
	// declared merges with it as TypeScript does (see `mergeDeclaration`).
	_declareTop(types, values, name, entry) {
		if (!name) return;
		const merged = mergeDeclaration(
			{ type: types.get(name), value: values.get(name) },
			entry,
		);
		if (merged.type) types.set(name, merged.type);
		if (merged.value) values.set(name, merged.value);
	}

	_parseTopLevelDecl(kw, types, values, dictionary = false) {
		const declare = (name, entry) =>
			this._declareTop(types, values, name, entry);
		switch (kw) {
			case "import":
			case "export":
				this.skipTypeExpr();
				this.consume(";");
				break;
			case "type": {
				const { name, type } = this._parseTypeDecl();
				declare(name, { type });
				break;
			}
			case "interface":
			case "class": {
				const { name, ns } = this._parseClassDecl(dictionary);
				declare(name, kw === "class" ? { type: ns, value: ns } : { type: ns });
				break;
			}
			case "namespace":
			case "module": {
				const { name, ns } = this._parseNamespaceDecl();
				declare(name, { type: ns, value: ns });
				break;
			}
			case "enum": {
				const name = this.readIdent();
				this.skipBlock();
				this.consume(";");
				const type = declaredAny();
				declare(name, { type, value: type });
				break;
			}
			case "function": {
				const { name, val } = this._parseFuncDecl();
				declare(name, { value: val });
				break;
			}
			case "const":
			case "let":
			case "var": {
				const { name, type } = this._parseVarDecl();
				declare(name, { value: type });
				break;
			}
			default:
				this.skipTypeExpr();
				this.consume(";");
				break;
		}
	}
}

// ── Declaration merging ──────────────────────────────────────

// A `declare namespace` body: `members` holds its values, functions and nested
// namespaces (the JavaScript side), `types` its interfaces, classes, aliases,
// enums and nested namespaces (the type side), and `_kinds` says what each
// `types` entry is (`"type"`, or `"pkg"` for a namespace alone). A name may be
// in both tables.
function newNamespace(name) {
	return {
		kind: "namespace",
		name,
		members: {},
		types: {},
		_kinds: new Map(),
	};
}

// Whether `t` is a `declare namespace`: a namespace-kind type that is not an
// interface or class (`_dtsType`).
const isPackageNs = (t) => t?.kind === "namespace" && !t._dtsType;

const kindOfType = (t) => (isPackageNs(t) ? "pkg" : "type");

// The types a namespace holds, on either side: its members and its type table.
const namespaceEntries = (ns) => [
	...Object.values(ns.members),
	...Object.values(ns.types ?? {}),
];

// Stores `entry` (`{ type, value }`) as `name` of namespace body `ns`, merged
// with what `ns` already holds under that name. Only for a namespace being
// parsed, which it mutates.
function declareInNamespace(ns, name, entry) {
	const merged = mergeDeclaration(
		{ type: ns.types[name], value: ns.members[name] },
		entry,
	);
	if (merged.type) {
		ns.types[name] = merged.type;
		ns._kinds.set(name, kindOfType(merged.type));
	}
	if (merged.value) ns.members[name] = merged.value;
}

// The union of namespaces `a` and `b` as a new namespace: each name they both
// declare merges recursively, in the declaration order. Neither input changes.
function mergeNamespaces(a, b) {
	const out = { ...newNamespace(a.name), ...pickMarks(a), ...pickMarks(b) };
	const names = new Set([
		...Object.keys(a.types),
		...Object.keys(b.types),
		...Object.keys(a.members),
		...Object.keys(b.members),
	]);
	for (const name of names) {
		const merged = mergeDeclaration(
			{ type: a.types[name], value: a.members[name] },
			{ type: b.types[name], value: b.members[name] },
		);
		if (merged.type) {
			out.types[name] = merged.type;
			out._kinds.set(name, kindOfType(merged.type));
		}
		if (merged.value) out.members[name] = merged.value;
	}
	return out;
}

// The declarations of several parsed files (each `{ types, values }`) as one
// `{ types, values }`: a name more than one declares merges as in
// `mergeDeclaration`, in file order. A single file is returned as it is.
export function mergeDts(parts) {
	const files = [...new Set(parts)];
	if (files.length === 1) return files[0];
	const types = new Map();
	const values = new Map();
	for (const file of files) {
		const names = new Set([...file.types.keys(), ...file.values.keys()]);
		for (const name of names) {
			const merged = mergeDeclaration(
				{ type: types.get(name), value: values.get(name) },
				{ type: file.types.get(name), value: file.values.get(name) },
			);
			if (merged.type) types.set(name, merged.type);
			if (merged.value) values.set(name, merged.value);
		}
	}
	return { types, values };
}

// The marks of a namespace that carry over to a merge of it (not its tables).
function pickMarks(ns) {
	const marks = {};
	for (const [k, v] of Object.entries(ns))
		if (k.startsWith("_") && k !== "_kinds") marks[k] = v;
	return marks;
}

// The value `v` of a declaration that a `declare namespace` `ns` also names:
// `v` keeps what it is and gains the namespace's members, in a form the
// checker reads a selector through. A function keeps its call type (`_ns`
// holds the namespace); a class is only a type, so the namespace is the value;
// any other value (a constant, an enum) becomes the namespace, whose unknown
// members the value's own type answers (`_valueType`).
function withNamespaceMembers(v, ns) {
	if (v._dtsType) return ns;
	if (v.kind === "func") return { ...v, _ns: ns };
	return { ...ns, _valueType: v };
}

// The `declare namespace` value `v` holds: `v` itself, or the namespace a
// function of its name holds (`_ns`, see `withNamespaceMembers`).
const namespaceIn = (v) => (isPackageNs(v) ? v : v._ns);

// The one declaration of a name that results from declaring it twice, as
// TypeScript merges them. An entry is `{ type, value }` (either may be absent):
// the type a name names and the value it stands for. A `declare namespace` is
// both (the same object). Merging two namespaces unions their members; a
// namespace and any other declaration keep that declaration's type or value and
// add the namespace's members to the value (see `withNamespaceMembers`), in
// either declaration order; two declarations of the same kind keep the later
// one. A value that already holds a namespace (a function declared next to
// one) keeps it, unioned with any namespace the other value holds. Neither
// entry nor anything they hold is changed.
export function mergeDeclaration(prior, next) {
	const side = (a, b, merge) => {
		if (!a) return b;
		if (!b) return a;
		const [ns, other] = isPackageNs(a) ? [a, b] : [b, a];
		if (isPackageNs(a) && isPackageNs(b)) return mergeNamespaces(a, b);
		return merge(ns, other, a, b);
	};
	// The type of a namespace and another type: the other one.
	const type = side(prior.type, next.type, (ns, other, _a, b) =>
		isPackageNs(ns) && ns !== other ? other : b,
	);
	// The value of a namespace and another value: the other one, holding the
	// namespaces both carry, in declaration order.
	const value = side(prior.value, next.value, (ns, other, a, b) => {
		const [nsA, nsB] = [namespaceIn(a), namespaceIn(b)];
		if (!nsA && !nsB) return b;
		const held = nsA && nsB ? mergeNamespaces(nsA, nsB) : (nsA ?? nsB);
		return withNamespaceMembers(isPackageNs(ns) ? other : b, held);
	});
	return { type, value };
}

// The `func` type of a signature with parameters `params` (parseParams) and
// result `ret`. A call must pass the arguments before the first optional
// parameter. `_hostFunc` marks a function JavaScript implements, which
// codegen calls as JavaScript does (see `_calleeIsBrowserApi`); it is not
// carried to a Go func type a value converts to.
function funcType(params, ret) {
	const isVariadic = params.some((p) => p.variadic);
	const firstOptional = params.findIndex((p) => p.optional);
	return {
		kind: "func",
		_hostFunc: true,
		params: params.map((p) =>
			p.variadic && p.type?.kind === "slice" ? p.type.elem : p.type,
		),
		returns:
			ret.kind === "tuple"
				? ret.types.length > 0
					? ret.types
					: [VOID]
				: [ret],
		...(isVariadic ? { variadic: true } : {}),
		...(firstOptional >= 0 ? { minArgs: firstOptional } : {}),
	};
}

// The type of the union `members`: its first member that is not `null` or
// `undefined`, marked `_nullable` when the union has one of those. `any` and
// a union of only `null` and `undefined` need no mark (they hold `nil`); a
// reference to a `.d.ts` type is `any` here but is marked, as the type it names
// is not.
function nullableUnion(members) {
	const concrete = members.filter(
		(t) => !(t.kind === "basic" && t.name === "nil"),
	);
	if (concrete.length === members.length || concrete.length === 0)
		return members[0];
	const t = concrete[0];
	return t.kind === "basic" && t.name === "any" && !t.alias
		? t
		: { ...t, _nullable: true };
}

// Binds the `extends` names of the interfaces and classes in `decls` that
// `lookup` finds in the same file or namespace as `_bases[i]`; a base declared
// elsewhere stays null and is found by name when its members are read.
function linkBases(decls, lookup) {
	for (const d of decls) {
		if (!d?._dtsType || !d.extends) continue;
		d._bases = d.extends.map((n) => {
			const b = lookup(n);
			return b?._dtsType ? b : null;
		});
	}
}

// Helper: parse a .d.ts file and return { types, values } Maps
export function parseDts(source) {
	const parser = new DtsParser(source);
	return parser.parse();
}

// Tags the interfaces and classes of `type` (a declaration, or a namespace
// holding some) as declared by package `pkg`.
function tagPackage(type, pkg, seen) {
	if (type?.kind !== "namespace" || seen.has(type)) return;
	seen.add(type);
	if (type._dtsType) type._pkg = pkg;
	for (const m of namespaceEntries(type)) tagPackage(m, pkg, seen);
}

// The type-table key of type `name` of declaration package `pkg`. It holds a
// `/`, which no Go package qualifier can, so a program's own package named
// `dom` (or imported as `dom`) never takes the place of `gofront/dom`'s types.
function declarationTypeKey(pkg, name) {
	return `gofront/${pkg}.${name}`;
}

// Qualifies the references of `type` in place: its members, parameters,
// results and element types, and the `extends` names of a declaration. A name
// the package declares (`names`) becomes its `declarationTypeKey`; a name
// written `other.T` for a package it references (`requires`) becomes that
// package's key; any other name is left alone. A name `ns.T` of a namespace
// the package declares becomes the key of `ns` followed by `.T`.
function qualifyReferences(type, pkg, names, requires, seen) {
	rewriteReferences(
		type,
		(n) => {
			const dot = n.indexOf(".");
			// `ns.T` of a namespace this package declares.
			if (names.has(n) || (dot > 0 && names.has(n.slice(0, dot))))
				return declarationTypeKey(pkg, n);
			return dot > 0 && requires.has(n.slice(0, dot))
				? declarationTypeKey(n.slice(0, dot), n.slice(dot + 1))
				: n;
		},
		seen,
	);
}

// Rewrites in place each name `type` references (an `alias` of a reference
// and the `extends` names of a declaration) to `rename(name)`, walking its
// members, parameters, results and element types.
function rewriteReferences(type, rename, seen) {
	if (!type || typeof type !== "object" || seen.has(type)) return;
	seen.add(type);
	const walk = (t) => rewriteReferences(t, rename, seen);
	switch (type.kind) {
		case "basic":
			if (type.alias) type.alias = rename(type.alias);
			break;
		case "namespace":
			for (const m of namespaceEntries(type)) walk(m);
			walk(type._valueType);
			if (type.extends) type.extends = type.extends.map(rename);
			break;
		case "func":
			type.params.forEach(walk);
			type.returns.forEach(walk);
			walk(type._ns);
			break;
		case "slice":
		case "promise":
			walk(type.elem);
			break;
		case "tuple":
			type.types.forEach(walk);
			break;
	}
}

// Inside `declare namespace ns { … }` a bare name `T` refers to a type the
// innermost enclosing namespace declares, and `Inner.T` to a namespace `Inner`
// it holds, before either refers to anything else. Each such reference in the
// body (and in the bodies of the namespaces it holds) becomes the full path of
// what it names (`ns.T`, `ns.Inner.T`). `outer` lists the namespaces around
// `ns`, outermost first, each as `{ path, kinds }`.
function qualifyNamespaceReferences(ns, outer = [], done = new Set()) {
	if (done.has(ns)) return;
	done.add(ns);
	const path = outer.length > 0 ? `${outer.at(-1).path}.${ns.name}` : ns.name;
	const scopes = [...outer, { path, ns }];
	// `T` names a type the namespace declares; `Inner.T` a namespace it holds.
	const declares = (scope, first, dotted) =>
		dotted
			? scope.ns.members[first]?._kinds !== undefined
			: scope.ns._kinds.get(first) === "type";
	const rename = (n) => {
		const dot = n.indexOf(".");
		const first = dot < 0 ? n : n.slice(0, dot);
		for (let i = scopes.length - 1; i >= 0; i--)
			if (declares(scopes[i], first, dot >= 0)) return `${scopes[i].path}.${n}`;
		return n;
	};
	const seen = new Set();
	for (const m of namespaceEntries(ns)) {
		if (m?._kinds) qualifyNamespaceReferences(m, scopes, done);
		else rewriteReferences(m, rename, seen);
	}
}

// The packages a declaration file lists in its `/// <reference
// types="gofront/x" />` header comments.
function referencedPackages(source) {
	return [
		...source.matchAll(/^\/\/\/\s*<reference\s+types="gofront\/([a-z0-9]+)"/gm),
	].map((m) => m[1]);
}

// Replaces the plain `any` in and under `type` with a copy tagged `_hostAny`,
// mutating the containers. A declaration package speaks to the browser, so a
// value that flows into such an `any` stays what it is in JavaScript: the
// checker does not box it as a Go interface value (see `_markIfaceBox`).
function markHostAny(type, seen) {
	if (!type || typeof type !== "object") return type;
	if (type.kind === "basic")
		return type.name === "any" && !type.alias
			? { ...type, _hostAny: true }
			: type;
	if (seen.has(type)) return type;
	seen.add(type);
	const walk = (t) => markHostAny(t, seen);
	switch (type.kind) {
		case "namespace":
			for (const [k, m] of Object.entries(type.members))
				type.members[k] = walk(m);
			for (const [k, m] of Object.entries(type.types ?? {}))
				type.types[k] = walk(m);
			if (type._valueType) type._valueType = walk(type._valueType);
			break;
		case "func":
			type.params = type.params.map(walk);
			type.returns = type.returns.map(walk);
			if (type._ns) type._ns = walk(type._ns);
			break;
		case "slice":
		case "promise":
			type.elem = walk(type.elem);
			break;
		case "tuple":
			type.types = type.types.map(walk);
			break;
	}
	return type;
}

// Parses the declaration file of the package `name` (`gofront/<name>`):
// `{ name, types, values, keys, requires }`, where `keys` is each type's key in
// a checker's type table and `requires` names the packages its header comments
// reference. Its own type references are qualified (see above) with those keys.
export function parseDeclarationPackage(source, name) {
	const { types, values } = parseDts(source);
	const names = new Set(types.keys());
	const requires = referencedPackages(source);
	const required = new Set(requires);
	const seen = new Set();
	for (const t of types.values()) {
		tagPackage(t, name, new Set());
		qualifyReferences(t, name, names, required, seen);
	}
	for (const t of values.values())
		qualifyReferences(t, name, names, required, seen);
	const marked = new Set();
	// A name that is one declaration as a type and as a value (an `enum`) stays
	// one after the marking, which copies a plain `any`.
	const same = new Set(
		[...types.keys()].filter((k) => values.get(k) === types.get(k)),
	);
	for (const [k, t] of types) types.set(k, markHostAny(t, marked));
	for (const [k, t] of values)
		values.set(k, same.has(k) ? types.get(k) : markHostAny(t, marked));
	const keys = new Map([...names].map((n) => [n, declarationTypeKey(name, n)]));
	return { name, types, values, keys, requires };
}
