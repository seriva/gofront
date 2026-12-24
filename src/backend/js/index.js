// Code generator: walks the typed AST and emits clean JavaScript.
//
// Split into sub-modules under backend/js/:
//   source-map.js    — VLQ encoder and source map builder
//   statements.js    — genBlock, genStmt, genFor, genSwitch, etc.
//   expressions.js   — genExpr, genCall, genCompositeLit, helpers
//
// Key design choices:
//   - Structs          → ES6 classes with a single destructured-object constructor
//   - Methods          → class instance methods
//   - Multiple returns → JS arrays  e.g. return [a, b]
//   - Destructuring    → let [a, b] = f()
//   - nil              → null
//   - Slices           → JS arrays  (append → spread, len → .length)
//   - Maps             → plain JS objects  (map[string]T)
//   - make([]T, n)     → new Array(n).fill(zeroOf(T))
//   - make(map[K]V)    → {}
//   - for range        → for...of with .entries()

import {
	boxedGlobalNames,
	boxKey,
	comparesToNil,
	computeEmbeddedStubs,
	elementAddressTypes,
	elementTypeKey,
	forEachChild,
	forEachTemplGo,
	hasDirectRecover,
	ownFlagName,
	prepareLoweredPrograms,
	ptrRecvMethod,
	scanAddressTaken,
} from "../../lower/index.js";
import { orderPackageInits } from "../../typechecker/init-order.js";
import {
	blankTypeParamName,
	isComplex,
	isNumeric,
	isPlainBoxUnderlying,
	isPromotedStructField,
	isTypedArraySlice,
	liveStructFields,
	promotedFieldPath,
} from "../../typechecker/types.js";
import { goTypeName } from "../shared/fmt-types.js";
import {
	unicodeIsJs,
	unicodeToLowerJs,
	unicodeToUpperJs,
} from "../shared/host-unicode.js";
import { tokenize } from "../shared/js-tokens.js";
import { derefsReceiverFirst, expressionGenMethods } from "./expressions.js";
import {
	jsBindingName,
	jsClassName,
	jsMemberName,
	jsSafeName,
} from "./names.js";
import {
	HELPER_ANONM,
	HELPER_APO,
	HELPER_APPEND,
	HELPER_APPENDC,
	HELPER_B64,
	HELPER_BIT64,
	HELPER_BOUNDS,
	HELPER_CDIV,
	HELPER_CMUL,
	HELPER_COPYINTO,
	HELPER_EQUAL,
	HELPER_ERROR,
	HELPER_FBITS,
	HELPER_GENERICS,
	HELPER_GEQ,
	HELPER_HVA,
	HELPER_HVS,
	HELPER_IFACE_BOX,
	HELPER_IFACE_BOX_HOST,
	HELPER_IFAP,
	HELPER_IFEQ,
	HELPER_IFNZ,
	HELPER_IK,
	HELPER_INJECT_STYLES,
	HELPER_ISPTR,
	HELPER_JSONRT,
	HELPER_LEN,
	HELPER_MAPRT,
	HELPER_MKLEN,
	HELPER_NIL_CALL,
	HELPER_NIL_MAP,
	HELPER_NM,
	HELPER_PANIC,
	HELPER_PKGVARS,
	HELPER_PRINTV,
	HELPER_PTREQ,
	HELPER_RUNESTR,
	HELPER_S,
	HELPER_S2A,
	HELPER_S2AP,
	HELPER_SCLONE,
	HELPER_SHIFT,
	HELPER_SIMD,
	HELPER_SLICE,
	HELPER_SLICEFAIL,
	HELPER_SSLICE,
	HELPER_STOREAT,
	HELPER_STRUCT_KEY,
	HELPER_SV,
	HELPER_TO64,
	HELPER_TS2A,
	HELPER_U8DEC,
	HELPER_U8ENC,
	HELPER_UHN,
	HELPER_UHX,
	HELPER_VA,
	HELPER_VCLONE,
} from "./runtime.js";
import { buildSourceMap, buildWasmSourceMap } from "./source-map.js";
import { statementGenMethods } from "./statements.js";
import { stdlibGenMethods } from "./stdlib/index.js";
import { templGenMethods } from "./templ.js";
import { typeInfoGenMethods } from "./type-info.js";

export { buildSourceMap, buildWasmSourceMap };

// The helpers `==` and interface map keys need: they share one
// comparability check (`uhx`).
const EQ_HELPER_DEPS = {
	ifeq: ["equal"],
	geq: ["equal", "ifeq", "vclone"],
	equal: ["uhx"],
	ik: ["structKey", "uhx"],
	storeAt: ["copyInto"],
	uhx: ["uhn"],
};

// The helpers whose declarations read the map symbols (`__msz`, `__mnt`,
// `__mfz`, `__mmp`, `__mtg`) that `maprt` declares.
const MAPRT_CONSUMERS = new Set([
	"ifaceBox",
	"hostBox",
	"vclone",
	"copyInto",
	"nm",
	"nilMap",
	"printv",
	"uhx",
]);

// Runtime helpers by registry name, in output order.  Mark one as needed with
// `this.useHelper(name)`; `_prependHelpers` emits every marked entry.
const HELPER_MAP = [
	["len", HELPER_LEN],
	["u8enc", HELPER_U8ENC],
	["u8dec", HELPER_U8DEC],
	["b64", HELPER_B64],
	["sv", HELPER_SV],
	["slice", HELPER_SLICE],
	["slicefail", HELPER_SLICEFAIL],
	["sslice", HELPER_SSLICE],
	["s2a", HELPER_S2A],
	["s2ap", HELPER_S2AP],
	["ts2a", HELPER_TS2A],
	["mklen", HELPER_MKLEN],
	["runestr", HELPER_RUNESTR],
	["append", HELPER_APPEND],
	["appendc", HELPER_APPENDC],
	["sliceGuard", HELPER_S],
	["apo", HELPER_APO],
	["printv", HELPER_PRINTV],
	["sclone", HELPER_SCLONE],
	["anonm", HELPER_ANONM],
	["va", HELPER_VA],
	["hva", HELPER_HVA],
	["hvs", HELPER_HVS],
	["vclone", HELPER_VCLONE],
	["copyInto", HELPER_COPYINTO],
	["storeAt", HELPER_STOREAT],
	["ifaceBox", HELPER_IFACE_BOX],
	// Replaces `ifaceBox` in a program that boxes `.d.ts` objects.
	["hostBox", HELPER_IFACE_BOX_HOST],
	["ifnz", HELPER_IFNZ],
	["ifap", HELPER_IFAP],
	["isptr", HELPER_ISPTR],
	["equal", HELPER_EQUAL],
	["geq", HELPER_GEQ],
	["pkgvars", HELPER_PKGVARS],
	["ptreq", HELPER_PTREQ],
	["ifeq", HELPER_IFEQ],
	["cmul", HELPER_CMUL],
	["cdiv", HELPER_CDIV],
	["panicRt", HELPER_PANIC],
	["shift", HELPER_SHIFT],
	["bit64", HELPER_BIT64],
	["to64", HELPER_TO64],
	["nilCall", HELPER_NIL_CALL],
	["bounds", HELPER_BOUNDS],
	// The map symbols and helpers come before `nilMap`/`nm`: their first
	// statement reads the symbols at declaration time.
	["maprt", HELPER_MAPRT],
	["nilMap", HELPER_NIL_MAP],
	["nm", HELPER_NM],
	["uhn", HELPER_UHN],
	["uhx", HELPER_UHX],
	["structKey", HELPER_STRUCT_KEY],
	["ik", HELPER_IK],
	["generics", HELPER_GENERICS],
	["error", HELPER_ERROR],
	["jsonrt", HELPER_JSONRT],
	["simd", HELPER_SIMD],
	["fbits", HELPER_FBITS],
];

// The name of the helper that injects collected CSS (it has no `useHelper` key).
const HELPER_STYLES = "injectStyles";

/**
 * The lines that define the runtime helpers `names` (keys of the registry, or
 * `HELPER_STYLES`), each once, in output order; none when there are no names.
 */
export function helperPrelude(names) {
	const wanted = new Set(names);
	if (wanted.has("hostBox")) wanted.delete("ifaceBox");
	const helpers = [];
	if (wanted.has(HELPER_STYLES)) helpers.push(HELPER_INJECT_STYLES);
	for (const [name, src] of HELPER_MAP) if (wanted.has(name)) helpers.push(src);
	if (helpers.length === 0) return [];
	return [...helpers.flatMap((h) => h.split("\n")), ""];
}

// ── Dead-declaration sweep ──────────────────────────────────

// Whether a declaration name is a runtime helper binding: `jsSafeName`
// reserves the `__` prefix (without a `$`) for the runtime helpers, so no Go
// declaration can carry it (backend/shared/member-names.js).  Helper
// declarations go through the same fixpoint as every other declaration: the
// sweep drops an unreferenced one whatever its initializer.
function isHelperDeclName(name) {
	return /^__[^$]/.test(name);
}

// Whether a declaration is a Go-exported name.  A Go name is exported when it
// starts with a capital letter (the typechecker's `isExported`), and the mangled
// JS name (`ToUpper$$strings`) keeps that first letter, so the bundle text
// carries the signal.
function isExportedName(name) {
	return /^\p{Lu}/u.test(name);
}

function isDeclKw(value) {
	return value === "const" || value === "let" || value === "var";
}

// ── Token predicates ────────────────────────────────────────

// Whether the token is a statement modifier that is not the statement's head.
function isStatementModifier(t) {
	return t.type === "kw" && (t.value === "export" || t.value === "async");
}

// Whether the token opens a nesting level.
function isOpenBracket(t) {
	return (
		t.type === "op" && (t.value === "{" || t.value === "(" || t.value === "[")
	);
}

// Whether the token closes a nesting level.
function isCloseBracket(t) {
	return (
		t.type === "op" && (t.value === "}" || t.value === ")" || t.value === "]")
	);
}

// Whether the `(` at `mt[i]` opens a call: the token before it is the callee
// (an identifier, `super`/`this`/`import`, or a `)`/`]` that ends the callee).
function isCallParen(mt, i) {
	const t = mt[i];
	if (t.type !== "op" || t.value !== "(") return false;
	const prev = mt[i - 1];
	if (!prev) return false;
	if (prev.type === "ident") return true;
	if (prev.type === "kw")
		return (
			prev.value === "super" || prev.value === "this" || prev.value === "import"
		);
	return prev.type === "op" && (prev.value === ")" || prev.value === "]");
}

// Whether the template at `mt[i]` is tagged by the identifier before it.
function isTaggedTemplate(mt, i) {
	if (mt[i].type !== "template") return false;
	const prev = mt[i - 1];
	return Boolean(prev && prev.type === "ident");
}

// The index of the `{` that opens the body of the `class`/`function` expression
// at `mt[i]` — its heritage clause ends there — else `to`.
function expressionBodyIndex(mt, i, to) {
	let d = 0;
	for (let j = i + 1; j < to; j++) {
		const h = mt[j];
		if (h.type !== "op") continue;
		if (h.value === "(" || h.value === "[") d++;
		else if (h.value === ")" || h.value === "]") d--;
		else if (h.value === "{" && d === 0) return j;
	}
	return to;
}

// Whether the tokens in [from, to) run code as a declaration binds: a `new`, a
// call, or a tagged template.  A `function` expression's body runs only when it
// is called, so it is skipped; a `class` expression's heritage clause evaluates
// when the class binds, so it is scanned before the body is skipped.
function runsCodeTokens(mt, from, to) {
	let i = from;
	while (i < to) {
		const t = mt[i];
		if (t.type === "kw") {
			if (t.value === "new") return true;
			if (t.value === "function" || t.value === "class") {
				if (
					t.value === "class" &&
					runsCodeTokens(mt, i + 1, expressionBodyIndex(mt, i, to))
				)
					return true;
				i = skipBracedExpression(mt, i, to);
				continue;
			}
		}
		if (isCallParen(mt, i) || isTaggedTemplate(mt, i)) return true;
		i++;
	}
	return false;
}

// The index just past the `}` that closes the `function`/`class` expression
// starting at `mt[i]`.
function skipBracedExpression(mt, i, to) {
	let d = 0;
	let sawBrace = false;
	for (; i < to; i++) {
		const t = mt[i];
		if (t.type !== "op") continue;
		if (isOpenBracket(t)) {
			d++;
			if (t.value === "{") sawBrace = true;
		} else if (isCloseBracket(t)) {
			d--;
			if (d === 0 && sawBrace) return i + 1;
		}
	}
	return to;
}

// Whether the `}` at `tokens[i]` closes a statement: the next meaningful token
// does not continue the expression (`.`, `?.`, `(`, `[`, a tagged template) and
// is not a `;` the statement still owns.
function braceEndsStatement(tokens, i) {
	let j = i + 1;
	while (
		j < tokens.length &&
		(tokens[j].type === "ws" || tokens[j].type === "comment")
	)
		j++;
	const next = j < tokens.length ? tokens[j] : null;
	if (!next) return true;
	if (next.type === "template") return false;
	if (next.type !== "op") return true;
	return (
		next.value !== "." &&
		next.value !== "?." &&
		next.value !== "(" &&
		next.value !== "[" &&
		next.value !== ";"
	);
}

// Whether the top-level statement that started at `a` ends at token `i`.
function statementEnds(tokens, i, depth, header) {
	const t = tokens[i];
	if (t.type !== "op") return false;
	if (t.value === ";") return depth === 0;
	if (t.value === "}")
		return depth === 1 && !header && braceEndsStatement(tokens, i);
	return false;
}

// Whether the token ends the const/let/var header: its first top-level `=`.
function endsVarHeader(t, depth, header) {
	return t.type === "op" && t.value === "=" && depth === 0 && header;
}

// Splits `tokens` into top-level statement ranges `{ a, b }` (token indices,
// inclusive).  A statement ends at a top-level `;`, or at the `}` that closes
// it, unless the next meaningful token continues the expression (`.`, `?.`,
// `(`, `[`, a tagged template) or is a `;` the statement still owns.  A
// `const`/`let`/`var` header runs until its `=` so the braces of a
// destructuring pattern do not end the statement.
function splitTopStatements(tokens) {
	const out = [];
	let a = 0;
	let depth = 0;
	let head = null; // the statement's first meaningful token
	let header = false; // in a const/let/var header, before its `=`
	for (let i = 0; i < tokens.length; i++) {
		const t = tokens[i];
		if (t.type === "ws" || t.type === "comment") continue;
		if (head === null) {
			if (isStatementModifier(t)) continue;
			head = t;
			header = t.type === "kw" && isDeclKw(t.value);
		}
		if (t.type === "op" && statementEnds(tokens, i, depth, header)) {
			out.push({ a, b: i });
			a = i + 1;
			head = null;
			header = false;
		} else if (endsVarHeader(t, depth, header)) {
			header = false;
		}
		if (isOpenBracket(t)) depth++;
		else if (isCloseBracket(t)) depth--;
	}
	if (a < tokens.length) out.push({ a, b: tokens.length - 1 });
	return out;
}

// The declaration a statement heads: its kind, the names it binds, and whether
// it is exported.  `kind` is null for a statement that is not a declaration
// (an expression, a directive, a call).  `multi` marks a declaration with
// several declarators, which the sweep never removes.
function classifyDecl(mt) {
	let i = 0;
	let exported = false;
	while (
		mt[i] &&
		mt[i].type === "kw" &&
		(mt[i].value === "export" || mt[i].value === "async")
	) {
		if (mt[i].value === "export") exported = true;
		i++;
	}
	const head = mt[i];
	if (!head) return { kind: null };
	if (head.type === "kw" && head.value === "function")
		return classifyFunctionDecl(mt, i, exported);
	if (head.type === "kw" && head.value === "class")
		return classifyClassDecl(mt, i, exported);
	if (head.type === "kw" && isDeclKw(head.value))
		return classifyVarDecl(mt, i, exported);
	return { kind: null };
}

function classifyFunctionDecl(mt, i, exported) {
	let n = i + 1;
	if (mt[n] && mt[n].type === "op" && mt[n].value === "*") n++;
	const name = mt[n] && mt[n].type === "ident" ? mt[n].value : null;
	return name ? { kind: "function", names: [name], exported } : { kind: null };
}

function classifyClassDecl(mt, i, exported) {
	const name = mt[i + 1] && mt[i + 1].type === "ident" ? mt[i + 1].value : null;
	if (!name) return { kind: null };
	// The heritage clause evaluates when the class binds.
	return {
		kind: "class",
		names: [name],
		exported,
		runsInit: runsCodeTokens(
			mt,
			i + 1,
			expressionBodyIndex(mt, i + 1, mt.length),
		),
	};
}

// Scans a const/let/var declarator list: the bound names, the first `=`, and
// whether several declarators follow it.
function scanDeclarators(mt, i) {
	const names = [];
	let d = 0;
	let seenEq = false;
	let multi = false;
	let eq = -1;
	for (let j = i + 1; j < mt.length; j++) {
		const t = mt[j];
		if (t.type === "op") {
			if (t.value === "=" && d === 0 && !seenEq) {
				seenEq = true;
				eq = j;
			} else if (isOpenBracket(t)) d++;
			else if (isCloseBracket(t)) d--;
			else if (t.value === "," && d === 0 && seenEq) multi = true;
			continue;
		}
		if (!seenEq && d === 0 && t.type === "ident") names.push(t.value);
	}
	return { names, eq, multi };
}

function classifyVarDecl(mt, i, exported) {
	const { names, eq, multi } = scanDeclarators(mt, i);
	if (names.length === 0) return { kind: null };
	return {
		kind: mt[i].value,
		names,
		exported,
		multi,
		runsInit: eq >= 0 ? runsCodeTokens(mt, eq + 1, mt.length) : false,
	};
}

// The identifiers a statement reads.  A property access (`.prop` / `?.prop`)
// and an object-literal key (`{ k:` / `, k:`) name a property, not a binding,
// so they are not references.
function statementRefs(mt) {
	const refs = new Set();
	for (let i = 0; i < mt.length; i++) {
		const t = mt[i];
		if (t.type !== "ident") continue;
		const prev = mt[i - 1];
		const next = mt[i + 1];
		if (
			prev &&
			prev.type === "op" &&
			(prev.value === "." || prev.value === "?.")
		)
			continue;
		if (
			next &&
			next.type === "op" &&
			next.value === ":" &&
			prev &&
			prev.type === "op" &&
			(prev.value === "{" || prev.value === ",")
		)
			continue;
		refs.add(t.value);
	}
	return refs;
}

// Byte offset and line index of every token.
function tokenOffsets(tokens) {
	const offs = new Array(tokens.length);
	const lineAt = new Array(tokens.length);
	let byte = 0;
	let line = 0;
	for (let i = 0; i < tokens.length; i++) {
		offs[i] = byte;
		lineAt[i] = line;
		const v = tokens[i].value;
		byte += v.length;
		for (let k = 0; k < v.length; k++) if (v[k] === "\n") line++;
	}
	return { offs, lineAt };
}

// Builds one record per top-level statement: its token range, the declaration
// it heads (if any) and the identifiers it reads.
function buildStatements(tokens) {
	const stmts = [];
	for (const { a, b } of splitTopStatements(tokens)) {
		const mt = [];
		let first = -1;
		let last = -1;
		for (let i = a; i <= b; i++) {
			const t = tokens[i];
			if (t.type !== "ws" && t.type !== "comment") {
				if (first === -1) first = i;
				last = i;
			}
			mt.push(t);
		}
		if (first === -1) continue; // only whitespace/comments
		const meaningful = mt.filter(
			(t) => t.type !== "ws" && t.type !== "comment",
		);
		stmts.push({
			first,
			last,
			meaningful,
			decl: classifyDecl(meaningful),
			refs: statementRefs(meaningful),
		});
	}
	return stmts;
}

// Whether a declaration is exported, by the `export` keyword or a capitalised
// Go name.
function isExportedDecl(decl) {
	return decl.exported || decl.names.some(isExportedName);
}

// Seeds the live set: the roots, the names non-declaration statements read,
// the names running initializers read, and exported declaration names.  A
// runtime helper declaration does not seed its initializer's names: the sweep
// drops an unreferenced one whatever its initializer, and a kept helper seeds
// its names through the fixpoint.
function seedLiveness(stmts, roots) {
	const live = new Set(roots);
	for (const s of stmts) {
		if (!s.decl.kind) for (const r of s.refs) live.add(r);
	}
	for (const s of stmts) {
		if (s.decl.kind && s.decl.runsInit && !s.decl.names.some(isHelperDeclName))
			for (const r of s.refs) live.add(r);
		if (s.decl.kind && isExportedDecl(s.decl))
			for (const n of s.decl.names) live.add(n);
	}
	return live;
}

// Runs the liveness fixpoint: a declaration is kept when one of its names is
// live, and what its statement reads then becomes live too.  A declaration
// whose initializer runs code runs at load whatever references it, so what its
// statement names is used.
function runFixpoint(stmts, live) {
	let changed = true;
	while (changed) {
		changed = false;
		for (const s of stmts) {
			if (!s.decl.kind || s.keep) continue;
			if (s.decl.names.some((n) => live.has(n))) {
				s.keep = true;
				for (const r of s.refs) {
					if (!live.has(r)) {
						live.add(r);
						changed = true;
					}
				}
			}
		}
	}
}

// Whether the sweep may remove the statement's declaration.  A runtime
// helper declaration is removable whatever its initializer: the compiler
// writes it, and an unreferenced one runs nothing for anyone.
function isRemovable(s) {
	const d = s.decl;
	if (!d.kind || d.exported || d.multi || s.keep) return false;
	if (d.names.some(isHelperDeclName)) return true;
	return d.kind === "function" || d.kind === "class" || !d.runsInit;
}

// The line indices the statement spans, or null when another statement shares
// its first or last line (a declaration sharing a line is kept).
function lineRange(s, code, tokens, offs, lineAt) {
	const before =
		offs[s.first] === 0 ? 0 : code.lastIndexOf("\n", offs[s.first] - 1) + 1;
	const endOffset = offs[s.last] + tokens[s.last].value.length;
	const nl = code.indexOf("\n", endOffset);
	const after = nl === -1 ? code.length : nl;
	// Drop the range only when nothing else sits on its first or last line.
	if (code.slice(before, offs[s.first]).trim().length > 0) return null;
	if (code.slice(endOffset, after).trim().length > 0) return null;
	const lines = [];
	for (let l = lineAt[s.first]; l <= lineAt[s.last]; l++) lines.push(l);
	return lines;
}

// The line indices to drop: each removable declaration's whole line range.
function pickRemovals(stmts, code, tokens, offs, lineAt) {
	const removed = new Set();
	for (const s of stmts) {
		if (!isRemovable(s)) continue;
		const lines = lineRange(s, code, tokens, offs, lineAt);
		if (lines) for (const l of lines) removed.add(l);
	}
	return removed;
}

// Shifts the source-map lines: each mapping loses the removed lines below it.
function shiftMappings(removed, mappings) {
	const sorted = [...removed].sort((x, y) => x - y);
	for (const m of mappings) {
		let lo = 0;
		let hi = sorted.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (sorted[mid] < m.genLine) lo = mid + 1;
			else hi = mid;
		}
		m.genLine -= lo;
	}
}

/**
 * Removes the top-level declarations of a JS bundle that nothing references.
 *
 * `roots` holds the names the bundle must keep whatever references them: the
 * entry package's exported declarations, `main`, and any name a host calls
 * from outside the bundle (`jsRoots`).  A declaration survives when its name
 * is a root or a surviving statement references it; a declaration whose
 * initializer runs code (a call or `new`) survives because it executes when
 * the bundle loads, while a runtime helper declaration is removable whatever
 * its initializer.  `mappings` (source-map entries with `genLine`) are shifted
 * so a kept line keeps pointing at its source position.
 */
export function sweepDeadDeclarations(lines, roots = new Set(), mappings = []) {
	const code = lines.join("\n");
	const tokens = tokenize(code);
	const { offs, lineAt } = tokenOffsets(tokens);
	const stmts = buildStatements(tokens);
	const live = seedLiveness(stmts, roots);
	runFixpoint(stmts, live);
	const removed = pickRemovals(stmts, code, tokens, offs, lineAt);
	const kept = lines.filter((_, i) => !removed.has(i));
	if (removed.size > 0 && mappings.length > 0) shiftMappings(removed, mappings);
	return kept;
}

// JS bodies of `//gofront:intrinsic` functions (names: INTRINSICS in
// typechecker/types.js).  The WASM backend keeps their empty body.
const JS_INTRINSICS = {
	rand_source: () => "return Math.random();",
	time_now: () =>
		'return BigInt(Math.floor(typeof globalThis.__GOFRONT_CLOCK === "function" ? globalThis.__GOFRONT_CLOCK() : Date.now())) * 1000000n;',
	time_sleep: ([ns]) =>
		`await new Promise((r) => setTimeout(r, Number(${ns}) / 1000000));`,
	time_zone_offset: ([unix]) =>
		`return (-new Date(Number(${unix}) * 1000).getTimezoneOffset() * 60) | 0;`,
	// os: node writes straight to the stream; other hosts print whole lines
	// (console.log adds the newline), buffering the partial line. While an
	// Example output capture is open (testing_capture_begin), fd 1 writes are
	// buffered into it instead of reaching the host.
	os_write: ([fd, s]) =>
		`if (${fd} === 1 && typeof globalThis.__testCap === "string") { globalThis.__testCap += ${s}; return; } if (typeof process !== "undefined" && process?.stdout?.write) { (${fd} === 2 && process.stderr?.write ? process.stderr : process.stdout).write(${s}); return; } let b = (globalThis.__os_buf ?? "") + ${s}; const nl = b.lastIndexOf("\\n"); if (nl >= 0) { (${fd} === 2 && typeof console.error === "function" ? console.error : console.log)(b.slice(0, nl)); b = b.slice(nl + 1); } globalThis.__os_buf = b;`,
	os_exit: ([code]) =>
		`if (typeof process !== "undefined" && process?.exit) process.exit(${code}); throw new Error("os.Exit(" + ${code} + ")");`,
	os_getenv: ([key]) =>
		`return (typeof process !== "undefined" && process?.env ? process.env : (globalThis.__os_env ??= {}))[${key}] ?? "";`,
	os_setenv: ([key, value]) =>
		`(typeof process !== "undefined" && process?.env ? process.env : (globalThis.__os_env ??= {}))[${key}] = ${value};`,
	unicode_is: ([r, class_]) => unicodeIsJs(r, class_),
	unicode_to_upper: ([r]) => unicodeToUpperJs(r),
	unicode_to_lower: ([r]) => unicodeToLowerJs(r),
	crypto_rand_u32: (_args, useHelper) => {
		useHelper("fbits");
		return 'const c = typeof crypto !== "undefined" ? crypto : globalThis.crypto; if (c?.getRandomValues) return c.getRandomValues(__fb_r32)[0]; return Math.floor(Math.random() * 4294967296);';
	},
	// A number per object for the whole run, from 1 (pointers print as 0x<id>).
	testing_nanotime: () => "return BigInt(Math.round(performance.now() * 1e6));",
	testing_match: ([pattern, s]) =>
		`const c = (globalThis.__testRe ??= new Map()); let re = c.get(${pattern}); if (!re) { re = new RegExp(${pattern}); c.set(${pattern}, re); } return re.test(${s});`,
	testing_call: ([f, t]) =>
		`const r = ${f}(${t}); return r && typeof r.then === "function" ? r : null;`,
	// testing: buffer fd 1 writes between CaptureBegin and CaptureEnd. The
	// buffer lives on globalThis because os_write and the two declarations are
	// emitted as inline bodies of one bundle.
	testing_capture_begin: () => 'globalThis.__testCap = "";',
	testing_capture_end: () =>
		'const __cap = globalThis.__testCap ?? ""; globalThis.__testCap = null; return __cap;',
	fmt_ptr_id: ([v]) =>
		`if (${v} === null || ${v} === undefined || (typeof ${v} !== "object" && typeof ${v} !== "function")) return 0n; const t = (globalThis.__fmtptr ??= { m: new WeakMap(), n: 1 }); let id = t.m.get(${v}); if (!id) { id = t.n++; t.m.set(${v}, id); } return BigInt(id);`,
	fmt_host_type: ([v], useHelper) => {
		// A map carries its type tag as a symbol; every other value the `__t`.
		useHelper("maprt");
		return `if (${v} === null || ${v} === undefined || (typeof ${v} !== "object" && typeof ${v} !== "function")) return ""; const h = globalThis.__gfHostT?.get(${v}); if (h !== undefined) return h; try { const t = ${v}.__t ?? ${v}[__mtg]; return typeof t === "string" && (t.charCodeAt(0) === 91 || t.startsWith("map[")) ? t : ""; } catch { return ""; }`;
	},
	// "" when the value is no `.d.ts` object, slice or map; else "=" and the
	// text it prints as (fmtrt.HostValue).
	fmt_host_value: ([v, h], useHelper) => {
		// A map carries its tags as symbols; slices and pointers keep `__nils`,
		// `__nilp` and the string `__t`.
		useHelper("maprt");
		return (
			`if (typeof ${v} !== "object" || ${v} === null) return ""; const g = ${h} || globalThis.__gfHostT?.has(${v}); ` +
			// The type tag of a slice or map, which says what its elements are (a
			// nested Go map has no tag of its own); "" when it cannot be read.
			`const tag = (x) => { try { const t = globalThis.__gfHostT?.get(x); if (t !== undefined) return t; const s = x.__t ?? x[__mtg]; return typeof s === "string" ? s : ""; } catch { return ""; } }; ` +
			`const end = (s, i) => { let d = 0; for (; i < s.length; i++) { if (s[i] === "[") d++; else if (s[i] === "]" && --d === 0) return i; } return -1; }; ` +
			// fmt's order of the keys (JS property names) of a map keyed by the
			// basic type `k`: numbers by value (NaN first), the rest as strings.
			`const order = (k) => /^(u?int(8|16|32|64)?|uintptr|byte|rune)$/.test(k) ? (a, b) => { const x = BigInt(a), y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; } : /^float(32|64)$/.test(k) ? (a, b) => { const x = Number(a), y = Number(b); return x !== x ? (y !== y ? 0 : -1) : y !== y ? 1 : x - y; } : undefined; ` +
			// A nil element prints by its type: a slice as [], a map as map[].
			// An element no read may touch (a cross-origin object) prints as [object].
			`const f = (x, t) => { try { if (x == null || x.__nils || x[__mfz] || x.__nilp) { const u = t ?? (x ? tag(x) : ""); return x?.__nils || u.startsWith("[]") ? "[]" : x?.[__mfz] || u.startsWith("map[") ? "map[]" : "<nil>"; } if (typeof x.__clone === "function") return "<nil>"; if (typeof x !== "object") return String(x); const u = t ?? tag(x); ` +
			`if (u.startsWith("map[") || x[__mmp]) { const e = u.startsWith("map[") ? end(u, 3) : -1; const vt = e < 0 ? undefined : u.slice(e + 1); return "map[" + Object.keys(x).sort(order(e < 0 ? "" : u.slice(4, e))).map((k) => k + ":" + f(x[k], vt)).join(" ") + "]"; } ` +
			`if (Array.isArray(x)) { const e = u[0] === "[" ? end(u, 0) : -1; const et = e < 0 ? undefined : u.slice(e + 1); return "[" + x.map((y) => f(y, et)).join(" ") + "]"; } ` +
			`return String(x); } catch { return "[object]"; } }; ` +
			// A Go struct (it has `__clone`) is none of these: it prints as nil like
			// any undescribed value.
			`let m = false; try { if (${v}.__nils) return "=[]"; if (${v}[__mfz]) return "=map[]"; if (${v}.__nilp) return ""; m = !!(${v}[__mmp] || (${v}.__t ?? ${v}[__mtg])?.startsWith("map[")); } catch { return g ? "=[object]" : ""; } ` +
			`return g || m || Array.isArray(${v}) ? "=" + f(${v}) : "";`
		);
	},
	math_float64bits: ([f], useHelper) => {
		useHelper("fbits");
		return `__fb_f64[0] = ${f}; return __fb_u64[0];`;
	},
	math_float64frombits: ([u], useHelper) => {
		useHelper("fbits");
		return `__fb_u64[0] = BigInt(${u}); return __fb_f64[0];`;
	},
	math_float32bits: ([f], useHelper) => {
		useHelper("fbits");
		return `__fb_f32[0] = ${f}; return __fb_u32[0];`;
	},
	math_float32frombits: ([u], useHelper) => {
		useHelper("fbits");
		return `__fb_u32[0] = ${u} >>> 0; return __fb_f32[0];`;
	},
	math_mod: ([x, y]) => `return ${x} % ${y};`,
	...Object.fromEntries(
		[
			"sin",
			"cos",
			"tan",
			"asin",
			"acos",
			"atan",
			"sinh",
			"cosh",
			"tanh",
			"exp",
			"expm1",
			"log",
			"log1p",
			"log2",
			"log10",
			"cbrt",
		].map((f) => [`math_${f}`, ([x]) => `return Math.${f}(${x});`]),
	),
	...Object.fromEntries(
		["atan2", "pow", "hypot"].map((f) => [
			`math_${f}`,
			([x, y]) => `return Math.${f}(${x}, ${y});`,
		]),
	),
};

// A `type S struct{…}` declaration, which gets a class. An alias of an
// anonymous struct (`type S = struct{…}`) has none: its values are plain objects.
function isStructClassDecl(d) {
	return d.kind === "TypeDecl" && !d.isAlias && d.type.kind === "StructType";
}

export class CodeGen {
	// jsImports:       Map<importPath, string[]> — npm package imports to emit at top of file
	// bundledPackages: Set<string>               — GoFront package names bundled inline;
	//                                             SelectorExpr `pkg.Foo` → just `Foo`
	constructor(
		checker = null,
		jsImports = new Map(),
		bundledPackages = new Set(),
		options = {},
	) {
		this.checker = checker;
		this.target = options.target ?? "js";
		this.strict = Boolean(options.strict || this.target === "both");
		this.natives = options.natives !== false; // replace native calls with host code
		// `{ keeps(type, method), escaped }`: which methods the build selects and
		// the types whose values leave Go; null keeps every method (see
		// lower/reachability.js).
		this.keepMethods = options.keepMethods ?? null;
		// A package's `init` is named after the package, so the `init`s of the
		// packages of one bundle do not meet (see `_emitFuncDecls`).
		this.initSuffix = options.initSuffix ?? null;
		// The package-level variables the package boxes, as the checked package
		// names them (`boxedGlobalNames`), also under their JS binding names.
		this._unitBoxed = options.boxedGlobals
			? new Set([...options.boxedGlobals].flatMap((n) => [n, jsBindingName(n)]))
			: null;
		// A bundle's helpers are defined once by whoever links the chunks
		// (`helperNames`, `helperPrelude`) instead of at the top of each chunk.
		this.deferHelpers = options.deferHelpers ?? false;
		// The element types (`elementTypeKey`) whose slice or array elements
		// some package of the build points into or slices
		// (`elementAddressTypes`), when the linker knows them; else decided
		// from this package and its imports.
		this._buildElemAddrTypes = options.elemAddrTypes;
		this.out = [];
		this.indent = 0;
		this.structNames = new Set();
		this.structFields = new Map();
		// Type keys seen, with the Go names of those Go cannot compare (null:
		// none to register), and `.<name>` Go names (`_noteUncomparableKey`).
		this._uhKeys = new Map();
		this._kdKeys = new Map();
		this.namedWrapperNames = new Set();
		this._topLevelDecls = new Set();
		this._foreignValues = new Set(); // other packages' values the declaration being renamed names
		this._classBindings = new Set(); // package-level type names whose class a local could hide
		this.collectedCss = [];
		this.warnings = []; // non-fatal diagnostics; the compiler prints them
		this._precisionWarned = new Set(); // nodes already given a precision warning
		this._srcFileNames = []; // source file name per _srcFileIdx
		this.jsImports = jsImports;
		this.bundledPackages = bundledPackages;
		this.namedReturnVars = null; // names of current function's named return vars
		this._srcMappings = []; // { genLine, srcLine, srcFileIdx } for source map
		this._currentSrcFileIdx = 0; // updated as each top-level decl is generated
		// Source file index and package name per top-level declaration: kept here
		// because the generated programs are shared and never written to.
		this._declFileIdx = new Map();
		this._declPkgName = new Map();
		// Code generation never writes to the AST it reads (units are shared and
		// may be frozen): what it learns about a node lives in these tables.
		// `_activeWraps` holds, per wrapper kind, the nodes being generated under
		// it, so the wrapper is not applied again to its own operand.
		this._activeWraps = new Map();
		// A copy made to generate the same expression or target another way
		// (`_derive`: an elided `&T{…}` operand, a callee, a target whose
		// operands are bound to temporaries) -> the node it was copied from.
		// The wrappers and tags of the original hold for the copy, as the
		// `_flag` props a spread copy carried did.
		this._derivedFrom = new WeakMap();
		this._lvalues = new Set(); // IndexExpr assigned to
		this._derefOpTargets = new Set(); // `*p` op-assign targets of a type parameter
		this._selfReslices = new Set(); // `x = x[lo:hi]` slice expressions
		this._initPre = new Map(); // ForStmt -> hoisted init temporaries
		this._breakLabels = new Map(); // BranchStmt -> label
		this._forLabels = new Map(); // ForStmt -> every label naming it
		this._cssClassNames = new Map(); // CssDecl -> class name
		this._structKeys = new WeakSet(); // struct literal keys, never renamed
		this._jsRenamed = new WeakSet(); // nodes the rename pass has produced
		this._renameMemo = new WeakMap(); // node -> its renamed node
		this._boxedVars = new Set(); // address-taken scalar variables that need boxing
		this._boxedTypeParams = new Map(); // boxed var name -> typeParam name
		// Function-literal bodies a scan already walked, so `_genFuncLit` does
		// not walk them again (a literal at depth d would otherwise be walked
		// d+1 times, once per enclosing scan).
		this._coveredLitBodies = new WeakSet();
		this._hoistedLocals = new Set(); // function-local classes the json codecs name
		this._hasJsonCodecs = false;
		// Runtime helper usage tracking — only emit helpers that are actually used
		this._helpers = new Set();
		// Per-function context for Go value semantics (see _withFnCtx)
		this._fnCtx = null;
		// The local slices whose append grows them in place through `__apo` in
		// the function being emitted (see _withOwnFlags); null when none.
		this._ownFlagNames = null;
		// Iterator (range-over-func) context
		this._inIteratorBody = false;
		this._iterDepth = 0;
		this._iterBreakFlag = null;
		this._iterReturnFlag = null;
		this._iterReturnVar = null;
	}

	// ── Output helpers ───────────────────────────────────────────

	emit(s) {
		this.out.push(s);
	}

	// True while `node` is generated under the `flag` wrapper.
	_nodeFlag(flag, node) {
		const active = this._activeWraps.get(flag);
		return active ? this._tagged(active, node) : false;
	}

	// True when `set` holds `node` or a node it was derived from.
	_tagged(set, node) {
		for (let n = node; n; n = this._derivedFrom.get(n))
			if (set.has(n)) return true;
		return false;
	}

	// Whether a whole-value store into a slice element of type `t` writes into
	// the element, because some code may hold a pointer into, or a slice of,
	// such an element (`_elemAddrTypes`).  Copies of such an element that JS
	// would otherwise share (an argument, the old elements of a slice that
	// `append` grows) are then made as Go makes them.  A type built from a
	// type parameter may stand for any of them.
	_elemTypeShared(t) {
		const types = this._elemAddrTypes;
		if (!types || types.size === 0) return false;
		const key = elementTypeKey(t);
		return key === "*" || types.has("*") || types.has(key);
	}

	// A shallow copy of `node` with `props`, standing for the same node: its
	// wrappers and tags carry over (see `_derivedFrom`).  The AST is never
	// written.
	_derive(node, props = {}) {
		const copy = { ...node, ...props };
		this._derivedFrom.set(copy, node);
		return copy;
	}

	// Runs `fn` with `node` marked under the `flag` wrapper.
	_withNodeFlag(flag, node, fn) {
		return this._withNodeFlags(flag, [node], fn);
	}

	_withNodeFlags(flag, nodes, fn) {
		let active = this._activeWraps.get(flag);
		if (!active) {
			active = new Set();
			this._activeWraps.set(flag, active);
		}
		const added = nodes.filter((n) => !active.has(n));
		for (const n of added) active.add(n);
		try {
			return fn();
		} finally {
			for (const n of added) active.delete(n);
		}
	}
	line(s = "", srcLine = null) {
		if (srcLine != null) {
			this._srcMappings.push({
				genLine: this.out.length,
				srcLine: srcLine - 1, // 0-based
				srcFileIdx: this._currentSrcFileIdx,
			});
		}
		this.out.push("  ".repeat(this.indent) + s);
	}
	blank() {
		this.out.push("");
	}

	indented(fn) {
		this.indent++;
		fn();
		this.indent--;
	}

	_emitJsImports() {
		for (const [importPath, names] of this.jsImports) {
			if (names.length === 0) continue;
			this.line(`import { ${names.join(", ")} } from '${importPath}';`);
		}
		if (this.jsImports.size > 0) this.blank();
	}

	_emitTypeDecls(program, methods) {
		this._typeDeclsByName = new Map();
		for (const d of program.decls)
			if (d.kind === "TypeDecl") this._typeDeclsByName.set(d.name, d);
		for (const d of program.decls) {
			if (d.kind === "TypeDecl") {
				this._currentSrcFileIdx = this._declFileIdx.get(d) ?? 0;
				this.genTypeDeclWithMethods(d, methods.get(d.name) ?? []);
				this.blank();
			}
		}
	}

	_emitVarConstDecls(program) {
		const { consts, vars } = orderPackageInits([program]);
		const emit = (decls, gen, ordered) => {
			const natural = decls.flatMap((d) => d.decls ?? []);
			const inOrder = ordered.every((e, i) => e.spec === natural[i]);
			if (inOrder) {
				for (const d of decls) {
					this._currentSrcFileIdx = this._declFileIdx.get(d) ?? 0;
					gen.call(this, d);
					this.blank();
				}
				return;
			}
			// Initialisers depend on declarations that come later (Go allows it).
			for (const e of ordered) {
				this._currentSrcFileIdx = this._declFileIdx.get(e.decl) ?? 0;
				gen.call(this, { ...e.decl, decls: [e.spec] });
				this.blank();
			}
		};
		const declsOf = (kind) => program.decls.filter((d) => d.kind === kind);
		emit(declsOf("ConstDecl"), this.genConstDecl, consts);
		emit(declsOf("VarDecl"), this.genVarDecl, vars);
	}

	_callInitAndMain(initNames, program, isTest = false) {
		if (this.collectedCss.length > 0) {
			const uniqueCss = [...new Set(this.collectedCss)];
			this.line(`__injectStyles(${JSON.stringify(uniqueCss.join("\n\n"))});`);
		}
		for (const name of initNames) this.line(`${name}();`);
		if (
			!isTest &&
			program.decls.some((d) => d.kind === "FuncDecl" && d.name === "main")
		)
			this.line("main();");
	}

	generate(program, options = {}) {
		const isTest = options.isTest ?? false;
		this._precisionWarned = new Set();
		// Lowering that rewrites the AST (defer hoisting, forwarded-tuple
		// splitting, embeds, strict-mode check elision) runs before units are
		// stored; for a program nobody prepared this is the fallback, and a no-op
		// on prepared units.
		prepareLoweredPrograms([program], { strict: this.strict });
		if (program._filename) this._srcFileNames = [program._filename];
		// Ensure _pkgName is set on all decls (generateAll sets it for
		// multi-file; for single-file compiles we derive it from the AST).
		const pkgName = program.pkg?.name;
		if (pkgName) {
			this.pkgName = pkgName;
			for (const d of program.decls)
				if (!this._declPkgName.get(d)) this._declPkgName.set(d, pkgName);
		}
		this._classBindings = this._collectClassBindings(program);
		this._topLevelDecls = new Set(program.decls);
		// A local is visible only inside its top-level declaration, so it is
		// renamed only for the members that declaration names.
		const decls = this._mapKeep(program.decls, (d) => {
			this._foreignValues = this._collectForeignValues(d);
			return this._renameReservedIdents(d);
		});
		this._foreignValues = new Set();
		// A renamed declaration is a copy: it keeps its original's place.
		decls.forEach((d, i) => {
			const orig = program.decls[i];
			if (d === orig) return;
			this._declFileIdx.set(d, this._declFileIdx.get(orig));
			this._declPkgName.set(d, this._declPkgName.get(orig));
		});
		program = { ...program, decls };
		this._elemAddrTypes = new Set(
			this._buildElemAddrTypes ?? elementAddressTypes(program.decls),
		);
		if (!this._buildElemAddrTypes && this.checker?.depElemAddrTaken === true)
			this._elemAddrTypes.add("*");
		this._boxedGlobals = this._collectBoxedGlobals(program);
		this._pkgVarNames = new Set(
			program.decls
				.filter((d) => d.kind === "VarDecl")
				.flatMap((d) => d.decls.flatMap((spec) => spec.names)),
		);
		this._boxedVars = new Set(this._boxedGlobals);
		this._collectResliceNames(program);
		const methods = this._collectDecls(program);
		this._emitJsImports();
		this._emitTypeDecls(program, methods);
		// Package variable initialisers may call functions that declare local
		// structs, so the hoisted classes are declared before them.
		const hoistedAt = this.out.length;
		if (this._hasJsonCodecs) this.line("");
		this._emitVarConstDecls(program);
		const initNames = this._emitFuncDecls(program);
		this._emitHoistedLocals(hoistedAt);
		this._callInitAndMain(initNames, program, isTest);
		const uhKeys = [...this._uhKeyLines(), ...this._kdKeyLines()];
		this.out.unshift(...uhKeys);
		const prependedLines = this._prependHelpers(isTest) + uhKeys.length;
		return this._finalizeOutput(prependedLines);
	}

	_finalizeOutput(prependedLines) {
		let shiftedLines = 0;
		while (this.out[0] === "") {
			this.out.shift();
			shiftedLines++;
		}
		const netShift = prependedLines - shiftedLines;
		if (netShift !== 0) {
			for (const m of this._srcMappings) {
				m.genLine = Math.max(0, m.genLine + netShift);
			}
		}
		return this.out.join("\n");
	}

	// Emits FuncDecl, TemplDecl, and CssDecl nodes; returns renamed init function names.
	_emitFuncDecls(program) {
		let initCount = 0;
		const initNames = [];
		for (const d of program.decls) {
			if (d.kind === "FuncDecl") {
				this._currentSrcFileIdx = this._declFileIdx.get(d) ?? 0;
				if (d.name === "init") {
					const base = this.initSuffix ? `init${this.initSuffix}` : "init";
					const renamed = initCount === 0 ? base : `${base}$${initCount}`;
					initNames.push(renamed);
					this.genFuncDecl(d, renamed);
					initCount++;
				} else {
					this.genFuncDecl(d);
				}
				this.blank();
			} else if (d.kind === "TemplDecl") {
				this._currentSrcFileIdx = this._declFileIdx.get(d) ?? 0;
				this.genTemplDecl(d);
				this.blank();
			} else if (d.kind === "CssDecl") {
				this._currentSrcFileIdx = this._declFileIdx.get(d) ?? 0;
				this.genCssDecl(d);
				this.blank();
			}
		}
		return initNames;
	}

	// A shallow copy of `node`, keeping its non-enumerable props (a templ node
	// holds its parsed expressions there).
	_copyNode(node) {
		const copy = { ...node };
		for (const k of Object.getOwnPropertyNames(node)) {
			if (Object.prototype.propertyIsEnumerable.call(node, k)) continue;
			Object.defineProperty(copy, k, {
				value: node[k],
				writable: true,
				configurable: true,
				enumerable: false,
			});
		}
		return copy;
	}

	// `node` with `props` set: the node itself when none of them changes it,
	// else a copy.  A prop that was non-enumerable on `node` stays so.
	_patched(node, props) {
		let copy = null;
		for (const [k, v] of Object.entries(props)) {
			if (node[k] === v) continue;
			copy ??= this._copyNode(node);
			if (Object.prototype.propertyIsEnumerable.call(node, k) || !(k in node))
				copy[k] = v;
			else
				Object.defineProperty(copy, k, {
					value: v,
					writable: true,
					configurable: true,
					enumerable: false,
				});
		}
		return copy ?? node;
	}

	// The same array when no element changes, else a copy with `fn`'s results.
	_mapKeep(list, fn) {
		if (!list) return list;
		let out = null;
		for (let i = 0; i < list.length; i++) {
			const r = fn(list[i]);
			if (r === list[i]) continue;
			out ??= list.slice();
			out[i] = r;
		}
		return out ?? list;
	}

	_renameParams(params) {
		return this._mapKeep(params, (p) => {
			const name = this._bindingName(p.name);
			return name === p.name ? p : { ...p, name };
		});
	}

	_renameNamedReturns(returnType) {
		const named = this._mapKeep(returnType?._namedReturns, (r) => {
			const name = this._bindingName(r.name);
			return name === r.name ? r : { ...r, name };
		});
		return named === returnType?._namedReturns
			? returnType
			: this._patched(returnType, { _namedReturns: named });
	}

	// Package-level types whose JS class is reached by its Go name (static
	// method calls, `new`, `instanceof`): structs, and named types with
	// methods or a box.  A local of the same name would hide the class, so
	// locals get a `$` suffix (see _bindingName).
	_collectClassBindings(program) {
		const withMethods = new Set();
		for (const d of program.decls)
			if (d.kind === "MethodDecl") withMethods.add(d.recvType.name);
		this._typeDeclsByName = new Map();
		for (const d of program.decls)
			if (d.kind === "TypeDecl") this._typeDeclsByName.set(d.name, d);
		const names = new Set();
		for (const d of program.decls) {
			if (d.kind !== "TypeDecl" || d.isAlias) continue;
			if (d.type.kind === "InterfaceType") continue;
			if (
				d.type.kind === "StructType" ||
				this._definedStructAst(d) ||
				withMethods.has(d.name) ||
				this._namedBoxInfo(this.checker?.types.get(d.name))
			)
				names.add(d.name);
		}
		for (const name of this._foreignClassBindings()) names.add(name);
		return names;
	}

	// The class bindings of the packages this bundle inlines beside this one:
	// their chunks share this bundle's flat module scope, so a local named
	// like one of their classes would hide it here too.  An import binds each
	// type under its emitted name (`a.T` as `T`, a renamed one as `T$$b`);
	// only the names a Go local could spell are checked, so mangled names are
	// skipped.  Generics emit no class under their base name (only instances,
	// whose names carry a `$`), so they are skipped too.
	_foreignClassBindings() {
		const names = [];
		for (const scope of this.checker?.fileScopes?.values() ?? [])
			for (const t of scope.importedTypes?.values?.() ?? []) {
				if (t?.kind !== "named" || t.typeParams?.length) continue;
				// A mangled name (`Arg$$internal$fmtrt`) carries a `$`, which no
				// Go local can spell, so it cannot be hidden.
				if (t.name.includes("$")) continue;
				if (
					t.underlying?.kind === "struct" ||
					(t.methods?.size ?? 0) > 0 ||
					this._namedBoxInfo(t)
				)
					names.push(t.name);
			}
		return names;
	}

	// Variables, constants and functions of other bundled packages that
	// top-level declaration `decl` refers to (`pkg.X`, or `X` through a dot
	// import). Such a member is emitted under its bare name, so a local of
	// `decl` with that name would capture it; those locals get a `$` suffix.
	// A member `decl` never names, or one emitted under a mangled name
	// (`Join$$strings`), cannot be captured.
	_collectForeignValues(decl) {
		const dotImported = new Set();
		for (const scope of this.checker?.fileScopes.values() ?? []) {
			for (const [name, obj] of scope.objects)
				if (
					(obj.kind === "var" || obj.kind === "func") &&
					!this.checker._externalNames.has(name)
				)
					dotImported.add(name);
		}
		const names = new Set();
		const visit = (node) => {
			if (!node || typeof node !== "object") return;
			if (Array.isArray(node)) return node.forEach(visit);
			if (
				node.kind === "SelectorExpr" &&
				!node._stdName &&
				this._isBundledQualifier(node.expr) &&
				Object.hasOwn(node.expr._type.members ?? {}, node.field)
			)
				names.add(node.field);
			else if (
				node.kind === "Ident" &&
				node._importBound &&
				dotImported.has(node.name)
			)
				names.add(node.name);
			forEachChild(node, visit);
			forEachTemplGo(node, visit);
		};
		visit(decl);
		return names;
	}

	// Binding name of a local, parameter or result.
	_bindingName(n) {
		const b = jsBindingName(n);
		// Another package's member is emitted as `jsBindingName(n)` itself
		// (`Map$` for `Map`), so the local always takes one more `$`.
		if (this._foreignValues.has(n)) return `${b}$`;
		if (!this._classBindings.has(n)) return b;
		return b === n || b === jsClassName(n) ? `${b}$` : b;
	}

	// `node` with its parameters and named results renamed, plus `props`.
	_renameSignature(node, props = {}) {
		return this._patched(node, {
			...props,
			params: this._renameParams(node.params),
			returnType: this._renameNamedReturns(node.returnType),
		});
	}

	_renameIdentNode(node) {
		if (
			node._isStructKey ||
			this._structKeys.has(node) ||
			node._type?.kind === "builtin"
		)
			return node;
		// Package namespaces are selected by their import name, never renamed.
		if (node._isNamespace || node._type?.kind === "namespace") return node;
		// A type parameter is looked up by its Go name (`$z___T`), so a
		// reference to it keeps that name.
		if (node._namesTypeParam) return node;
		// A type declaration is emitted under its Go name (`class __T`), so a
		// reference to it keeps that name.  Only an Ident whose name binds the
		// type is skipped: a variable that shares the name is renamed like its
		// declaration.
		if (node._namesDeclType) return node;
		const orig = node.name;
		let name = node._shadowsGlobal ? jsBindingName(orig) : jsSafeName(orig);
		if (
			this._classBindings.has(orig) ||
			(node._boundLocal && this._foreignValues.has(orig))
		)
			name = this._bindingName(orig);
		return this._patched(node, { name });
	}

	_renameFuncDeclNode(node) {
		return this._renameSignature(node, { name: jsBindingName(node.name) });
	}

	// A templ or css component is a top-level function of the bundle, so its
	// name follows the same rule as `func`.  `_goName` keeps the declared name
	// for the generated CSS class, which cannot contain `$`.
	_renameCompDeclNode(node) {
		const renamed = jsBindingName(node.name);
		return this._renameSignature(
			node,
			renamed === node.name ? {} : { name: renamed, _goName: node.name },
		);
	}

	_renameMethodDeclNode(node) {
		return this._renameSignature(node, {
			recvName: this._bindingName(node.recvName),
		});
	}

	_renameDeclSpecs(node) {
		// A package-level declaration is never hidden by a local, so it only
		// avoids the JS names it would shadow.
		const topLevel = this._topLevelDecls.has(node);
		return this._patched(node, {
			decls: this._mapKeep(node.decls, (spec) =>
				this._patched(spec, {
					names: spec.names.map((n) =>
						topLevel ? jsBindingName(n) : this._bindingName(n),
					),
				}),
			),
		});
	}

	// `document := 1` declares a binding that shadows the browser global.  A
	// `:=` redeclaration (`x, document := 2, 3`) always targets a local of the
	// same scope, which carries the same suffix.
	_renameDefineNode(node) {
		return this._patched(node, {
			lhs: this._mapKeep(node.lhs, (l) => {
				if (l.kind !== "Ident") return l;
				const name = this._bindingName(l.name);
				return name === l.name ? l : { ...l, name };
			}),
		});
	}

	_renameTypeSwitchNode(node) {
		return this._patched(node, { assign: this._bindingName(node.assign) });
	}

	_markStructKeys(node) {
		const isStruct =
			this._isStructType(node._type) ||
			this._isStructPointerType(node._type) ||
			this._isTypeParamStructLit(node) ||
			node.elems?.some((e) => e._positionalField);
		if (isStruct)
			for (const e of node.elems ?? [])
				if (e.kind === "KeyValueExpr" && e.key?.kind === "Ident")
					this._structKeys.add(e.key);
		return node;
	}

	static _RENAME_HANDLERS = {
		Ident: "_renameIdentNode",
		FuncDecl: "_renameFuncDeclNode",
		MethodDecl: "_renameMethodDeclNode",
		FuncLit: "_renameSignature",
		TemplDecl: "_renameCompDeclNode",
		TemplExpr: "_renameTemplExprNode",
		TemplChildren: "_renameTemplExprNode",
		TemplComponent: "_renameTemplExprNode",
		TemplIf: "_renameTemplExprNode",
		TemplSwitch: "_renameTemplExprNode",
		TemplCase: "_renameTemplExprNode",
		TemplFor: "_renameTemplForNode",
		TemplElement: "_renameTemplElementNode",
		CssDecl: "_renameCompDeclNode",
		DefineStmt: "_renameDefineNode",
		VarDecl: "_renameDeclSpecs",
		ConstDecl: "_renameDeclSpecs",
		TypeSwitchStmt: "_renameTypeSwitchNode",
		CompositeLit: "_markStructKeys",
	};

	// The AST with JS-reserved names and names that shadow browser globals
	// renamed.  The input is never written to: a subtree with nothing to rename
	// comes back as the same node, and only the nodes on a path to a renamed one
	// are copied.
	_renameReservedIdents(node) {
		if (!node || typeof node !== "object") return node;
		if (Array.isArray(node))
			return this._mapKeep(node, (n) => this._renameReservedIdents(n));
		if (this._jsRenamed.has(node)) return node;
		const done = this._renameMemo.get(node);
		if (done) return done;
		// A node reached again while its own subtree is renamed stays as it is.
		this._renameMemo.set(node, node);
		const handler = CodeGen._RENAME_HANDLERS[node.kind];
		let cur = handler ? this[handler](node) : node;
		const props = {};
		for (const key of Object.keys(cur)) {
			if (key.startsWith("_")) continue;
			const v = cur[key];
			const r = this._renameReservedIdents(v);
			if (r !== v) props[key] = r;
		}
		cur = this._patched(cur, props);
		this._jsRenamed.add(cur);
		this._renameMemo.set(node, cur);
		return cur;
	}

	// Collects struct names, method map, and named wrapper names from program decls.
	// Returns the method map (typeName → MethodDecl[]).
	_collectStructNames(program) {
		// Go-compiled variadic functions, methods and templ components: a
		// `f(xs...)` call to one passes the slice itself (see `_genCallArgs`,
		// `_emitParamCopies`).
		this.variadicFns = new Set();
		for (const d of program.decls) {
			const last = d.params?.[d.params.length - 1];
			if (!last?.variadic) continue;
			if (d.kind === "FuncDecl" || d.kind === "TemplDecl")
				this.variadicFns.add(d.name);
			else if (d.kind === "MethodDecl")
				this.variadicFns.add(`${d.recvType.name}.${d.name}`);
		}
		for (const d of program.decls) {
			if (isStructClassDecl(d)) this.structNames.add(d.name);
		}
		// Structs from bundled GoFront packages are inlined under their bare name.
		// Skip aliases (key differs from the type's own name) — no class is emitted for them.
		if (this.checker) {
			for (const [name, t] of this.checker.types) {
				if (name.includes(".") || t?.name !== name) continue;
				if (t.kind === "named" && t.underlying?.kind === "struct")
					this.structNames.add(name);
			}
		}
	}

	_collectMethodMap(program) {
		const methods = new Map();
		this.nilSafeMethods = new Set();
		for (const d of program.decls) {
			if (d.kind === "MethodDecl") {
				const name = d.recvType.name;
				if (!methods.has(name)) methods.set(name, []);
				methods.get(name).push(d);
			}
		}
		this._markNilSafeMethods(methods);
		return methods;
	}

	// Pointer-receiver methods that can run with a nil receiver: they compare
	// it with nil, or do not read through it before anything could skip the
	// read (a method that does panics on nil either way, so it keeps the
	// faster direct call). Calls to these go through the prototype (see
	// _nilSafeMethodClass).
	_markNilSafeMethods(methods) {
		for (const [name, decls] of methods) {
			const safe = new Set();
			const ptr = decls.filter((d) => d.recvPointer);
			for (const d of ptr) safe.add(d.name);
			for (let changed = true; changed; ) {
				changed = false;
				for (const d of ptr) {
					if (!safe.has(d.name) || comparesToNil(d.body, d.recvName)) continue;
					if (!derefsReceiverFirst(d.body?.stmts, d.recvName, safe)) continue;
					safe.delete(d.name);
					changed = true;
				}
			}
			for (const m of safe) this.nilSafeMethods.add(`${name}.${m}`);
		}
	}

	_collectNamedWrappers(program, methods) {
		for (const d of program.decls) {
			if (
				d.kind === "TypeDecl" &&
				d.type.kind !== "StructType" &&
				d.type.kind !== "InterfaceType" &&
				((methods.get(d.name) ?? []).length > 0 ||
					this.checker?.types.get(d.name)?.methods?.size > 0)
			) {
				this.namedWrapperNames.add(d.name);
			}
		}
	}

	_collectDecls(program) {
		this._collectStructNames(program);
		this._collectFnBodies(program);
		const methods = this._collectMethodMap(program);
		this._collectNamedWrappers(program, methods);
		return methods;
	}

	// Bodies of top-level functions and methods by name (`name`, `Type.Name`):
	// call sites consult them for the argument-copy decisions (see
	// `_calleeWritesSliceElem` in expressions.js).  A package-level `var`
	// bound to a FuncLit, to a method value or method expression on a statically
	// known concrete type, or to another collected name (`var g = f`, in any
	// declaration order — Go resolves package var initialisation by dependency),
	// resolves statically like a FuncDecl and is collected too; alias passes
	// run until nothing new is collected, so a forward reference works.
	_collectFnBodies(program) {
		this._fnBodies = new Map();
		for (const d of program.decls) {
			if (d.kind === "FuncDecl") this._fnBodies.set(d.name, d.body);
			else if (d.kind === "MethodDecl")
				this._fnBodies.set(`${d.recvType.name}.${d.name}`, d.body);
		}
		for (let changed = true; changed; ) {
			changed = false;
			for (const d of program.decls) {
				if (d.kind !== "VarDecl") continue;
				for (const entry of d.decls ?? []) {
					for (let k = 0; k < (entry.names?.length ?? 0); k++) {
						const value = entry.value?.[k];
						if (!value) continue;
						const name = entry.names[k];
						if (this._fnBodies.has(name)) continue;
						let body = null;
						if (value.kind === "FuncLit") body = value.body;
						else if (value.kind === "Ident")
							body = this._fnBodies.get(value.name) ?? null;
						else body = this._methodValueBody(value);
						if (body) {
							this._fnBodies.set(name, body);
							changed = true;
						}
					}
				}
			}
		}
	}

	// The body of a method value (`t.fw`) or a method expression (`T.fw`,
	// `(*T).fw`) on a statically known concrete type, or null: an interface,
	// type-parameter or unknown receiver dispatches when the value runs, so
	// nothing is decided.
	_methodValueBody(node) {
		if (node?.kind !== "SelectorExpr") return null;
		if (node._isMethodExpr)
			return this._methodBodyOn(node._methodExprRecv, node.field);
		if (!node._isMethodValue) return null;
		return this._methodBodyOn(node.expr?._type, node.field);
	}

	/** Marks a runtime helper (key of HELPER_MAP) as needed by the output. */
	useHelper(name) {
		this._helpers.add(name);
		for (const dep of EQ_HELPER_DEPS[name] ?? []) this.useHelper(dep);
		if (name === "json") {
			this._helpers.add("error");
		}
		if (name === "panicRt") this._helpers.add("error");
		if (name === "append") this.useHelper("slice");
		if (name === "apo") {
			// `__apo` falls back to `__apw` and reads the view/reslice symbols.
			this.useHelper("append");
			this.useHelper("sv");
		}
		if (name === "appendc") {
			// `storeAt` is only referenced when the caller passes `__appendc` a
			// zero-value factory (see `_appendCallStart`).
			this.useHelper("append");
		}
		if (name === "generics") {
			this.useHelper("shift");
			this.useHelper("bit64");
		}
		if (name === "slice") {
			this._helpers.add("sv");
			this._helpers.add("slicefail");
		}
		// The map helpers read the map symbols declared by `maprt`.
		if (MAPRT_CONSUMERS.has(name)) this.useHelper("maprt");
		if (name === "sslice") this._helpers.add("slicefail");
		if (name === "s2ap") this.useHelper("slice");
		if (name === "ts2a") {
			this.useHelper("generics");
			this.useHelper("s2a");
			this.useHelper("s2ap");
		}
		if (name === "generics") {
			this._helpers.add("u8enc");
			this._helpers.add("u8dec");
			this._helpers.add("runestr");
		}
	}

	/** The runtime helpers (names for `helperPrelude`) the output needs. */
	helperNames() {
		const names = [...this._helpers];
		if (this.collectedCss.length > 0) names.push(HELPER_STYLES);
		return names;
	}

	_prependHelpers(_isTest = false) {
		if (this.deferHelpers) return 0;
		const helperLines = helperPrelude(this.helperNames());
		this.out.unshift(...helperLines);
		return helperLines.length;
	}

	// Generate a single bundle from multiple programs (same-package multi-file).
	// Annotates each decl with its source file index before merging.
	generateAll(programs, options = {}) {
		this._srcFileNames = programs.map((p) => p._filename ?? null);
		this._hasJsonCodecs = programs.some((p) => p._generated);
		for (let i = 0; i < programs.length; i++) {
			for (const decl of programs[i].decls) {
				this._declFileIdx.set(decl, i);
				this._declPkgName.set(decl, programs[i].pkg?.name);
			}
		}
		const merged = {
			pkg: programs[0]?.pkg,
			decls: programs.flatMap((p) => p.decls),
		};
		return this.generate(merged, options);
	}

	// Records a non-fatal diagnostic at `node` ("main.go at line 3:5: msg").
	_warn(msg, node) {
		const file = this._srcFileNames[this._currentSrcFileIdx ?? 0];
		// Binary and unary expressions carry no position of their own: use the
		// leftmost operand that does.
		let pos = node;
		while (pos && !(pos.line ?? pos._line))
			pos = pos.left ?? pos.operand ?? pos.expr;
		const line = pos?.line ?? pos?._line;
		const at = line ? `at line ${line}:${pos.col ?? pos._col ?? 1}` : "";
		const loc = [file, at].filter(Boolean).join(" ");
		this.warnings.push(loc ? `${loc}: ${msg}` : msg);
	}

	getCss() {
		return [...new Set(this.collectedCss)].join("\n\n");
	}

	getMappings() {
		return this._srcMappings;
	}

	// ── Type declarations ────────────────────────────────────────

	// `type S Base` with Base a struct declared in this package: the struct
	// AST S inherits its fields from, or null.  A generic `type W[T any] S[T]`
	// takes its fields from the checked type, so W's class has W's own type
	// parameters; so does `type W sub.S` over another package's struct.
	_definedStructAst(decl) {
		if (decl.isAlias) return null;
		if (this.checker?.types.get(decl.name)?.underlying?.kind !== "struct")
			return null;
		let t = decl.type;
		for (let depth = 0; depth < 16 && t; depth++) {
			if (t.kind === "StructType") return t;
			// `type S Base[int]`: the fields come from the checked type.
			if (t.kind === "GenericTypeName" || t.kind === "InstantiationExpr")
				return { kind: "StructType", fields: [] };
			if (t.kind !== "TypeName" && t.kind !== "Ident") return null;
			const next = this._typeDeclsByName?.get(t.name);
			if (!next) return { kind: "StructType", fields: [] };
			t = next.type;
		}
		return null;
	}

	genTypeDeclWithMethods(decl, methodDecls) {
		this._genTypeDeclBody(decl, methodDecls);
		this._genUnhashableMark(decl.name);
	}

	// Marks a defined type Go cannot compare or hash, so `==` and map keys on
	// an interface holding it panic naming it (see HELPER_UHX): a struct
	// class or the box class of a type with methods carries `__uh`, its Go
	// name (a generic one whose type arguments decide: the name and their
	// indexes); a tagged defined slice, map, func or array type registers its
	// tag in `__uht` (a generic one its base name).
	_genUnhashableMark(name) {
		const t = this.checker?.types.get(name);
		const mark = this._uncomparableMark(t);
		if (mark === null) return;
		const cls = this.structNames.has(name)
			? jsClassName(name)
			: this._namedBoxInfo(t)?.cls;
		if (cls) {
			this.line(`Object.defineProperty(${cls}, "__uh", { value: ${mark} });`);
		} else if (!mark.startsWith("[")) {
			this.useHelper("uhn");
			this.line(`__uht.set(${JSON.stringify(name)}, ${mark});`);
		}
	}

	// The `__uh` mark (JS source) of declared type `t` when Go cannot always
	// compare it: its Go name, or for a generic type whose type arguments
	// decide, the name and their indexes; null otherwise.
	_uncomparableMark(t) {
		if (
			t?.kind !== "named" ||
			t._generic?.isAlias ||
			(t.typeArgs?.length && !t.typeParams?.length)
		)
			return null;
		const deps = this._cmpDeps(this._underlyingOf(t));
		const goName = JSON.stringify(goTypeName(t));
		if (deps === true) return goName;
		const tps = t.typeParams ?? t._generic?.typeParams ?? [];
		const idx = tps.flatMap((p, i) => (deps.has(p?.name ?? p) ? [i] : []));
		return idx.length ? `[${[goName, ...idx].join(", ")}]` : null;
	}

	// The line registering the key descriptors `_noteKeyDesc` and
	// `_noteStructKeyDesc` recorded, when the program encodes keys at all.
	_kdKeyLines() {
		if (!this._helpers.has("structKey")) return [];
		const sets = [...this._kdKeys].map(
			([k, d]) => `.set(${JSON.stringify(k)}, ${this._useKeyDesc(d)})`,
		);
		return sets.length > 0 ? [`__kdr${sets.join("")};`] : [];
	}

	// The line registering the keys `_noteUncomparableKey` recorded, if any.
	_uhKeyLines() {
		const sets = [...this._uhKeys]
			.filter(([, n]) => n !== null)
			.map(([k, n]) => `.set(${JSON.stringify(k)}, ${JSON.stringify(n)})`);
		if (sets.length === 0) return [];
		this.useHelper("uhn");
		return [`__uht${sets.join("")};`];
	}

	_genTypeDeclBody(decl, methodDecls) {
		const definedStruct =
			decl.type.kind === "StructType" ? null : this._definedStructAst(decl);
		if (isStructClassDecl(decl)) {
			this.genStruct(decl.name, decl.type, methodDecls);
		} else if (definedStruct) {
			this.genStruct(decl.name, definedStruct, methodDecls);
		} else if (decl.type.kind === "InterfaceType") {
			// Interfaces are compile-time only — no JS output needed.
			this.line(`// interface ${decl.name} (compile-time only)`);
		} else if (
			methodDecls.length > 0 ||
			this._namedBoxInfo(this.checker?.types.get(decl.name))
		) {
			// Named non-struct type with methods — emit an ES6 wrapper class.
			if (methodDecls.length === 0)
				this.line(`// type ${decl.name} = ${this.typeComment(decl.type)}`);
			this.genNamedTypeClass(decl.name, methodDecls);
		} else {
			// Also an alias of an anonymous struct: it has no class, its values
			// are plain objects.
			this.line(`// type ${decl.name} = ${this.typeComment(decl.type)}`);
		}
	}

	genNamedTypeClass(name, methodDecls) {
		const namedType = this.checker?.types.get(name);
		const field = this._namedBoxField(namedType?.underlying);
		const cls = jsClassName(name);
		const tpNames = this._genericTypeParamNames(name);
		if (tpNames) this.useHelper("generics");
		const tzFwd = tpNames
			? `${tpNames.map((_, i) => `this[__tz]?.[${i}] ?? __zn`).join(", ")}, `
			: "";
		// Values of the type stay raw (number, string, array, map, function); the
		// class is only the box used when a value is stored in an interface.
		// Methods are static (`T.$M(recv, ...)`) so raw values can call them.
		this.line(`class ${cls} {`);
		this.indented(() => {
			if (tpNames) {
				this.line(
					`constructor(${field}, $tz) { this.${field} = ${field}; this[__tz] = $tz; }`,
				);
			} else {
				this.line(`constructor(${field}) { this.${field} = ${field}; }`);
			}
			this.line(`__gfUnbox() { return this.${field}; }`);
			this._genBoxClone(name, field, tpNames);
			for (const m of methodDecls) {
				this.blank();
				this.genMethod(m, { staticNamed: true });
				if (!m.recvPointer) {
					this.line(
						`${jsMemberName(m.name)}(...__a) { return ${cls}.$${m.name}(${tzFwd}this.${field}, ...__a); }`,
					);
				}
			}
			this._tagMultiUnwrap(methodDecls.filter((m) => !m.recvPointer));
		});
		this.line("}");
		// Box for *T in an interface. It also proxies `.value` to the pointer, so
		// helpers that write through a pointer argument (errors.As, json.Unmarshal)
		// keep working. Pointer methods get the { value } box, value methods its value.
		this.line(`class ${cls}$Ptr {`);
		this.indented(() => {
			if (tpNames) {
				this.line("constructor(_p, $tz) { this._p = _p; this[__tz] = $tz; }");
			} else {
				this.line("constructor(_p) { this._p = _p; }");
			}
			this.line("__gfUnbox() { return this._p; }");
			this.line("get value() { return this._p.value; }");
			this.line("set value(v) { this._p.value = v; }");
			for (const m of methodDecls) {
				if (!m.recvPointer) this.useHelper("nilCall");
				const recv = m.recvPointer ? "this._p" : "__nilcall(this._p).value";
				this.line(
					`${jsMemberName(m.name)}(...__a) { return ${cls}.$${m.name}(${tzFwd}${recv}, ...__a); }`,
				);
			}
			this._tagMultiUnwrap(methodDecls);
		});
		this.line("}");
	}

	// `Unwrap() []error` on a box class is told apart from `Unwrap() error`
	// in type tests, as on struct classes.
	_tagMultiUnwrap(methodDecls) {
		const unwrap = methodDecls.find(
			(m) => m.name === "Unwrap" && m.returnType?.kind === "SliceType",
		);
		if (unwrap) this.line("static { this.prototype.Unwrap.__multi = true; }");
	}

	// A defined pointer type's box holds its pointer in `_p`, as the box of
	// `*T` does: `==` on interfaces compares such a box by address.
	_namedBoxField(underlying) {
		if (underlying?.kind === "pointer") return "_p";
		if (underlying?.kind === "func") return "_fn";
		if (underlying?.kind === "map") return "_map";
		return "_items";
	}

	// A user-declared named basic type without methods: still boxed in an
	// interface so `any(L("x")).(string)` fails like Go.
	_isPlainNamedBox(type) {
		if (type?.kind !== "named") return false;
		// A generic one too (`IntM[int]` and `IntM[string]` are different
		// types), looked up on its declaration, which carries the target.
		const generic = type._generic ?? type._genericOf;
		const decl = generic ? this.checker?.types.get(type.name) : type;
		if (decl?._target === undefined || decl._target === "wasm") return false;
		if (!isPlainBoxUnderlying(type.underlying)) return false;
		if (generic) return !(generic.methods?.size > 0);
		return type.methods instanceof Map && type.methods.size === 0;
	}

	// Box/dispatch info for a named non-struct type with methods, or null.
	_namedBoxInfo(type) {
		if (type?.kind !== "named") return null;
		const u = type.underlying;
		if (!u || u.kind === "struct" || u.kind === "interface") return null;
		const methods = type.methods ?? type._generic?.methods;
		if (this._isPlainNamedBox(type))
			return {
				cls: jsClassName(this._dequalify(type.name)),
				field: this._namedBoxField(u),
				methods: new Map(),
			};
		if (!methods || methods.size === 0) return null;
		if (![...methods.values()].some((m) => Object.hasOwn(m ?? {}, "_ptrRecv")))
			return null;
		const cls = jsClassName(this._dequalify(type.name).replace(/\[.*$/, ""));
		return { cls, field: this._namedBoxField(u), methods };
	}

	_collectStructFields(name, structTypeAst) {
		const fields = [];
		if (this.checker) {
			const resolved = this.checker.types.get(name)?.underlying;
			if (resolved?.kind === "struct") {
				// A method declared on the type, or promoted shallower,
				// shadows the deeper field: it is no property of the class.
				for (const [fName, fType] of liveStructFields(resolved)) {
					fields.push({
						name: fName,
						zero: this.zeroValueForType(fType),
						promoted: isPromotedStructField(resolved, fName),
					});
				}
			}
		} else {
			for (const f of structTypeAst.fields) {
				if (f.embedded) continue;
				const zero = this.zeroValueForTypeNode(f.type);
				for (const n of f.names) fields.push({ name: n, zero });
			}
		}
		return fields;
	}

	getStructFields(typeName) {
		if (this.structFields.has(typeName)) return this.structFields.get(typeName);
		if (!this.checker) return [];
		const resolved = this.checker.types.get(typeName)?.underlying;
		if (resolved?.kind === "struct") {
			const fields = [];
			// Cached per type name, so never bound to the current generic body.
			this._withTypeParamZeros(null, () => {
				for (const [name, type] of liveStructFields(resolved)) {
					fields.push({
						name,
						zero: this.zeroValueForType(type),
						promoted: isPromotedStructField(resolved, name),
					});
				}
			});
			this.structFields.set(typeName, fields);
			return fields;
		}
		return [];
	}

	_genStructConstructor(fields) {
		if (fields.length === 0) {
			this.line("constructor() {}");
			return;
		}
		const binding = (f) => `${f.name}$`;
		const prop = (f) => jsMemberName(f.name);
		const params = fields.map((f) => `${binding(f)} = ${f.zero}`).join(", ");
		this.line(`constructor(${params}) {`);
		this.indented(() => {
			const first = binding(fields[0]);
			// Legacy `new T({...})` support; only unambiguous when field 0 is a primitive.
			if (/^(0|""|false)$/.test(fields[0].zero)) {
				const pattern = fields
					.map((f) => `${prop(f)}: ${binding(f)} = ${f.zero}`)
					.join(", ");
				this.line(
					`if (arguments.length === 1 && typeof ${first} === "object" && ${first} !== null && ${first}.constructor === Object) ({ ${pattern} } = ${first});`,
				);
			}
			for (const f of fields) {
				if (!f.promoted) this.line(`this.${prop(f)} = ${binding(f)};`);
			}
		});
		this.line("}");
	}

	// A struct value holds only the fields its type declares: a field it
	// promotes from an embedded struct lives in that embedded value, where Go
	// code reads and writes it, so `==`, map keys and copies, which look at the
	// value's own properties, never see a second copy of it. The constructor
	// keeps a parameter for each promoted field, so its signature lists every
	// field, and ignores it; JS code reading `o.X` reaches the embedded value
	// through an accessor on the prototype. Methods of the same name win.
	_genPromotedFieldAccessors(name, fields, methodDecls) {
		const resolved = this.checker?.types.get(name)?.underlying;
		if (resolved?.kind !== "struct") return;
		const taken = new Set([
			...methodDecls.map((m) => m.name),
			...this._embeddedStubs(name, methodDecls).map((s) => s.methodName),
		]);
		const props = [];
		for (const f of fields) {
			if (!f.promoted || taken.has(f.name)) continue;
			const path = promotedFieldPath(resolved, f.name);
			if (!path) continue;
			const sel = path.map((p) => `.${jsMemberName(p.name)}`).join("");
			props.push(
				`${JSON.stringify(jsMemberName(f.name))}: { get() { return this${sel}; }, set(v) { this${sel} = v; }, configurable: true }`,
			);
		}
		if (props.length > 0)
			this.line(
				`Object.defineProperties(${jsClassName(name)}.prototype, { ${props.join(", ")} });`,
			);
	}

	// A generic struct's constructor takes the instance's zero-value factories
	// after the fields (see HELPER_GENERICS). A field whose zero value depends
	// on a type parameter starts at it when its argument is undefined.
	_genTypeParamBindings(tpNames, tz) {
		tpNames.forEach((n, i) => {
			this.line(`const $z_${n} = ${tz}?.[${i}] ?? __zn;`);
		});
	}

	_genGenericStructConstructor(fields, tpNames) {
		const usesTz = (f) => f.zero.includes("$z_");
		const params = fields.map((f) =>
			usesTz(f) ? `${f.name}$` : `${f.name}$ = ${f.zero}`,
		);
		this.line(`constructor(${[...params, "$tz"].join(", ")}) {`);
		this.indented(() => {
			this.line("this[__tz] = $tz;");
			if (fields.some(usesTz)) this._genTypeParamBindings(tpNames, "$tz");
			for (const f of fields) {
				if (f.promoted) continue;
				const v = usesTz(f)
					? `${f.name}$ === undefined ? ${f.zero} : ${f.name}$`
					: `${f.name}$`;
				this.line(`this.${jsMemberName(f.name)} = ${v};`);
			}
		});
		this.line("}");
	}

	// A struct used as a map key is encoded by value at the key site (see
	// HELPER_STRUCT_KEY); the class's descriptor is registered under its name.
	// An empty struct prints as `{}` in a JS string context, unless it declares
	// a `toString` method of its own: that one is an ordinary Go method.
	_noteStructKeyDesc(name, fields, methodDecls) {
		const desc = this._structKeyDesc(name, fields);
		if (desc) this._kdKeys.set(jsClassName(name), desc);
		if (fields.length === 0 && !methodDecls.some((m) => m.name === "toString"))
			this.line('toString() { return "{}"; }');
	}

	// The key descriptor of struct class `name` (see `_keyDesc`): where a field
	// holds a pointer or an interface value, or an array or unnamed struct that
	// does. A field of a type parameter's type is read from the instance's type
	// arguments (`10 + index`).
	_structKeyDesc(name, fields) {
		const resolved = this.checker?.types.get(name)?.underlying;
		if (resolved?.kind !== "struct") return null;
		const tp = this._genericTypeParamNames(name);
		const entries = fields
			.filter((f) => !f.promoted)
			.map((f) => [f.name, resolved.fields.get(f.name)]);
		return this._keyDescFields(entries, 0, tp);
	}

	// The box of an array type whose elements are struct or array values
	// copies them, so a value compared with itself compares with a copy (see
	// `__ifsc`): a NaN in it is unequal to itself, pointers in it stay shared.
	_genBoxClone(name, field, tpNames) {
		const u = this._underlyingOf(this.checker?.types.get(name));
		if (u?.kind !== "array") return;
		const prevZeros = this._typeParamZeros;
		this._typeParamZeros = tpNames
			? new Map(tpNames.map((n, i) => [n, `this[__tz]?.[${i}]`]))
			: null;
		let copy;
		try {
			copy = this._cloneJs(u, `this.${field}`);
		} finally {
			this._typeParamZeros = prevZeros;
		}
		if (copy === `this.${field}?.slice()`) return;
		const tz = tpNames ? ", this[__tz]" : "";
		this.line(`__clone() { return new ${jsClassName(name)}(${copy}${tz}); }`);
	}

	_genStructClone(name, structTypeAst, fields) {
		const resolved = this.checker?.types.get(name)?.underlying;
		const astTypes = new Map();
		for (const f of structTypeAst?.fields ?? [])
			for (const n of f.names ?? []) astTypes.set(n, f.type);
		const tpNames = this._genericTypeParamNames(name);
		const prevZeros = this._typeParamZeros;
		this._typeParamZeros = tpNames
			? new Map(tpNames.map((n, i) => [n, `this[__tz]?.[${i}]`]))
			: null;
		let args;
		try {
			args = fields.map((f) => {
				if (f.promoted) return "undefined";
				const t =
					resolved?.fields?.get(f.name) ??
					this._typeFromNode(astTypes.get(f.name));
				return this._cloneJs(t, `this.${jsMemberName(f.name)}`);
			});
		} finally {
			this._typeParamZeros = prevZeros;
		}
		if (tpNames) args.push("this[__tz]");
		this.blank();
		this.line(
			`__clone() { return new ${jsClassName(name)}(${args.join(", ")}); }`,
		);
	}

	_structDefinesValue(name, fields, methodDecls) {
		if (fields.some((f) => f.name === "value")) return true;
		if (methodDecls.some((m) => m.name === "value")) return true;
		const resolved = this.checker?.types.get(name)?.underlying;
		return Boolean(
			resolved?.fields?.has?.("value") || resolved?.methods?.has?.("value"),
		);
	}

	// Type parameter names of generic type `name`, or null.
	_genericTypeParamNames(name) {
		const generic = this.checker?.types.get(name)?._generic;
		if (!generic?.typeParams?.length || generic.isAlias) return null;
		return generic.typeParams.map((tp) => tp.name);
	}

	// The type parameter names a method body uses for its receiver's type
	// arguments: the ones its receiver spells (`func (b Box[U]) M()`), where
	// the type declared another name. `_` binds the checker's name for it,
	// which no Go identifier spells, so the declared one stays the package's.
	_receiverTypeParamNames(decl) {
		const declared = this._genericTypeParamNames(decl.recvType?.name);
		const spelled = decl.recvType?.typeArgs ?? [];
		return declared?.map((n, i) => {
			const name = spelled[i]?.name;
			if (name === "_") return blankTypeParamName(i);
			return name ?? n;
		});
	}

	genStruct(name, structTypeAst, methodDecls) {
		const tpNames = this._genericTypeParamNames(name);
		if (tpNames) this.useHelper("generics");
		const fields = this._withTypeParamZeros(tpNames, () =>
			this._collectStructFields(name, structTypeAst),
		);
		this.structFields.set(
			name,
			tpNames
				? this._withTypeParamZeros(null, () =>
						this._collectStructFields(name, structTypeAst),
					)
				: fields,
		);
		const cls = jsClassName(name);
		this.line(`class ${cls} {`);
		this.indented(() => {
			if (tpNames) this._genGenericStructConstructor(fields, tpNames);
			else this._genStructConstructor(fields);
			for (const m of methodDecls) {
				this.blank();
				this.genMethod(m);
			}
			this._genEmbeddedMethodStubs(name, methodDecls);
			this._genStructClone(name, structTypeAst, fields);
			this._noteStructKeyDesc(name, fields, methodDecls);
		});
		this.line("}");
		this._genPromotedFieldAccessors(name, fields, methodDecls);
		// Lets generic `p.value` dereferences resolve to the struct itself.
		if (!this._structDefinesValue(name, fields, methodDecls)) {
			this.line(
				`Object.defineProperty(${cls}.prototype, "value", { get() { return this; }, set(v) { Object.assign(this, v); }, configurable: true });`,
			);
		}
		this._genValueMethodMeta(name, methodDecls);
	}

	// Names of the value-receiver methods: a typed nil pointer in an interface
	// panics when one is called (see __mknil).
	_genValueMethodMeta(name, methodDecls) {
		const vm = methodDecls.filter((m) => !m.recvPointer).map((m) => m.name);
		if (vm.length > 0)
			this.line(
				`Object.defineProperty(${jsClassName(name)}, "__vm", { value: ${JSON.stringify(vm)} });`,
			);
		// Pointer-receiver methods are outside the method set of a struct value
		// held in an interface (see _ifaceMethodCheck).
		const pm = methodDecls.filter((m) => m.recvPointer).map((m) => m.name);
		// ...and so are those promoted from an embedded struct value.
		const stubs = this._embeddedStubs(name, methodDecls);
		for (const stub of stubs) if (stub.ptrOnly) pm.push(stub.methodName);
		if (pm.length > 0)
			this.line(
				`Object.defineProperty(${jsClassName(name)}, "__pm", { value: ${JSON.stringify(pm)} });`,
			);
		// Scalar-interior pointer-receiver promotions keep their JS stubs for
		// `js` importers, while `both` packages exclude them from runtime
		// interface checks to match WebAssembly.
		if (this.target === "both" || this.target === "wasm") {
			const sm = stubs.filter((s) => s.scalarInterior).map((s) => s.methodName);
			if (sm.length > 0)
				this.line(
					`Object.defineProperty(${jsClassName(name)}, "__sm", { value: ${JSON.stringify(sm)} });`,
				);
		}
	}

	// The generated json codecs live at package level and name function-local
	// struct classes: those are declared once at module level and assigned
	// where the Go source declares them.
	_hoistLocalClass(stmt, start) {
		if (!this._hasJsonCodecs || stmt.type.kind !== "StructType") return;
		const cls = jsClassName(stmt.name);
		const open = this.out.findIndex(
			(l, i) => i >= start && l.trimStart().startsWith(`class ${cls} `),
		);
		if (open < 0) return;
		const indent = this.out[open].match(/^\s*/)[0];
		const close = this.out.findIndex((l, i) => i > open && l === `${indent}}`);
		if (close < 0) return;
		this.out[open] =
			`${indent}${cls} = ${cls}.__ph ? ${this.out[open].trimStart()}`;
		this.out[close] = `${indent}} : ${cls};`;
		this._hoistedLocals.add(cls);
	}

	_emitHoistedLocals(at) {
		if (this._hoistedLocals.size > 0 && this._hasJsonCodecs)
			this.out[at] =
				`var ${[...this._hoistedLocals].map((n) => `${n} = class { static __ph = true; }`).join(", ")};`;
	}

	// A promoted method runs on the embedded value (`this.In`), so it and the
	// outer struct's promoted-field accesses see the same storage.  Embedded
	// types that are not compiled Go structs keep the borrowed-`this` form.
	_embedStub(stub) {
		const {
			methodName: method,
			embedName,
			valueEmbed = false,
			fieldName = null,
			nilPtrRecv = false,
			ifaceEmbed = false,
			ptrRecv = false,
			viaPtr = false,
		} = stub;
		// An embedded interface forwards to the interface value in its field.
		const jm = jsMemberName(method);
		if (ifaceEmbed)
			return `${jm}(...__a) { return this.${jsMemberName(fieldName)}.${jm}(...__a); }`;
		// The field is named after the type without its package suffix
		// (`Mutex$$sync` is the field `Mutex`), or after the alias it embeds.
		const field = jsMemberName(fieldName || embedName.replace(/\$\$.*$/, ""));
		// An embedded anonymous struct is a plain object: it gets the methods
		// its own embeds promote before the call.
		if (stub.anonEmbed) {
			const recv = this._withAnonMethods(
				stub.anonEmbed,
				`this.${field}`,
				method,
			);
			return `${jm}(...__a) { return ${recv}.${jm}(...__a); }`;
		}
		// A named non-struct type is boxed: its methods are static, taking
		// the value (or `{ value }` box for a pointer receiver) as the receiver.
		if (valueEmbed)
			return this._valueEmbedStub(
				method,
				jm,
				embedName,
				field,
				ptrRecv,
				viaPtr,
			);
		const call = this._embedStubCall(method, embedName, field, nilPtrRecv);
		return `${jm}(...__a) { return ${call}; }`;
	}

	_valueEmbedStub(method, jm, embedName, field, ptrRecv, viaPtr) {
		const cls = jsClassName(embedName);
		if (viaPtr && !ptrRecv) {
			this.useHelper("nilCall");
			return `${jm}(...__a) { return ${cls}.$${method}(__nilcall(this.${field}).value, ...__a); }`;
		}
		if (!viaPtr && ptrRecv) {
			return `${jm}(...__a) { const __s = this; return ${cls}.$${method}({ get value() { return __s.${field}; }, set value(v) { __s.${field} = v; } }, ...__a); }`;
		}
		return `${jm}(...__a) { return ${cls}.$${method}(this.${field}, ...__a); }`;
	}

	_embedStubCall(method, embedName, field, nilPtrRecv) {
		const jm = jsMemberName(method);
		if (!this.structNames.has(embedName))
			return `${jsClassName(embedName)}.prototype.${jm}.call(this, ...__a)`;
		// A nil embedded pointer still reaches a pointer-receiver method, as in
		// Go: call it through the prototype instead of reading it off null.
		return nilPtrRecv
			? `${jsClassName(embedName)}.prototype.${jm}.call(this.${field}, ...__a)`
			: `this.${field}.${jm}(...__a)`;
	}

	// The methods an embedding struct promotes that the bundle keeps: all of
	// them, unless the build names the ones its code selects (`options.keep`).
	_embeddedStubs(name, methodDecls) {
		const stubs = computeEmbeddedStubs(name, methodDecls, this.checker);
		const keep = this.keepMethods;
		if (!keep || keep.escaped.has(name)) return stubs;
		return stubs.filter((s) => keep.keeps(name, s.methodName));
	}

	_genEmbeddedMethodStubs(name, methodDecls) {
		const stubs = this._embeddedStubs(name, methodDecls);
		for (const stub of stubs) {
			this.blank();
			this.line(this._embedStub(stub));
		}
	}

	genMethod(decl, opts = null) {
		const prevFileIdx = this._currentSrcFileIdx;
		if (this._declFileIdx.has(decl))
			this._currentSrcFileIdx = this._declFileIdx.get(decl);
		const staticNamed = Boolean(opts?.staticNamed);
		const recvParam =
			decl.recvName && decl.recvName !== "_" ? decl.recvName : "__recv";
		const tpNames = this._receiverTypeParamNames(decl);
		this.line(
			this._methodSignature(decl, staticNamed, recvParam, tpNames),
			decl._line ?? null,
		);
		const prevBoxed = this._boxedVars;
		const prevBoxedTp = this._boxedTypeParams;
		this._boxedVars = new Set(this._boxedGlobals);
		this._boxedTypeParams = new Map();
		this._scanAddressTaken(decl.body);
		this._withTypeParamZeros(tpNames, () =>
			this._genMethodBody(decl, staticNamed, recvParam, tpNames),
		);
		this._boxedVars = prevBoxed;
		this._boxedTypeParams = prevBoxedTp;
		this.line("}");
		// `Unwrap() []error` is told apart from `Unwrap() error` in type tests.
		if (
			!staticNamed &&
			decl.name === "Unwrap" &&
			decl.returnType?.kind === "SliceType"
		)
			this.line("static { this.prototype.Unwrap.__multi = true; }");
		this._currentSrcFileIdx = prevFileIdx;
	}

	_genMethodBody(decl, staticNamed, recvParam, tpNames) {
		this._withFnCtx(decl.body, () =>
			this.indented(() => {
				if (tpNames && !staticNamed)
					this._genTypeParamBindings(tpNames, "this?.[__tz]");
				if (decl.recvName) this._fnCtx.params.add(decl.recvName);
				if (!staticNamed && decl.recvName && decl.recvName !== "_") {
					this.line(`let ${decl.recvName} = ${this._receiverValue(decl)};`);
				}
				if (staticNamed) this._emitStaticNamedRecvPrep(decl, recvParam);
				this._emitParamCopies(decl.params);
				this._withNamedReturns(decl, () =>
					this._withOwnFlags(decl, () => this._genBody(decl.body, decl)),
				);
			}),
		);
	}

	_emitStaticNamedRecvPrep(decl, recvParam) {
		if (!decl.recvPointer && decl.recvName && decl.recvName !== "_") {
			const rt = this.checker?.types.get(decl.recvType?.name);
			if (
				rt &&
				this._aggregateBase(rt) &&
				(this._fnMutates(decl.recvName) ||
					this._isBoxed({ _decl: decl._recvDecl }, recvParam))
			) {
				this.line(`${recvParam} = ${this._cloneJs(rt, recvParam)};`);
				this._markOwnership(decl.recvName, true);
			}
		}
		if (this._isBoxed({ _decl: decl._recvDecl }, recvParam)) {
			this.line(`${recvParam} = { value: ${recvParam} };`);
		}
	}

	// JS parameter names; a variadic Go parameter is a rest parameter.
	_paramNames(params) {
		return params.map((p, i) => {
			const name = !p.name || p.name === "_" ? `_$${i}` : p.name;
			return p.variadic && i === params.length - 1 ? `...${name}` : name;
		});
	}

	// Static methods of named non-struct types take the receiver as first parameter
	// (after any type-parameter zero factories for generic named types).
	_methodSignature(decl, staticNamed, recvParam, tpNames = null) {
		const params = this._paramNames(decl.params);
		const asyncPrefix = decl.async ? "async " : "";
		if (!staticNamed)
			return `${asyncPrefix}${jsMemberName(decl.name)}(${params.join(", ")}) {`;
		const tzParams = (tpNames ?? []).map((n) => `$z_${n}`);
		return `static ${asyncPrefix}$${decl.name}(${[...tzParams, recvParam, ...params].join(", ")}) {`;
	}

	// Value receivers are copies in Go; only materialize the copy when the body mutates it.
	_receiverValue(decl) {
		const name = decl.recvName;
		if (decl.recvPointer || !this.structNames.has(decl.recvType.name)) {
			this._markOwnership(name, false);
			return "this";
		}
		if (this._fnMutates(name)) {
			this._markOwnership(name, true);
			return "this.__clone()";
		}
		this._markOwnership(name, false);
		return "this";
	}

	// Named non-struct values are kept raw in the JS backend, so there is no
	// wrapper field to unwrap any more; kept for call-site compatibility.
	_namedWrapperField(_type, _expr = null) {
		return null;
	}

	// ── Function declarations ────────────────────────────────────

	// The names of the local slices whose `append` grows them in place through
	// `__apo` in this function: an append call the ownership pass marked with
	// `_ownFlag` (see src/lower/ownership.js), whose slice is not a typed array
	// (those grow through `__tapp`), whose elements no code holds an address
	// into (those keep the `__appendc` writer), and whose element is not a type
	// parameter (those keep the `__appendc` factories that pick the element kind
	// at run time).  Null when the function has none, so no flag locals or
	// updates are emitted.
	_ownFlagDeclNames(decl) {
		const names = new Set();
		const walk = (node) => {
			if (!node || typeof node !== "object") return;
			if (Array.isArray(node)) {
				for (const child of node) walk(child);
				return;
			}
			if (
				node.kind === "CallExpr" &&
				node._builtinName === "append" &&
				node._ownFlag
			) {
				const st = node._type ?? node.args?.[0]?._type;
				if (isTypedArraySlice(st)) return;
				const elemT =
					(st?.kind === "named" ? st.underlying : st)?.elem ?? node._elemType;
				if (this._elemTypeShared(elemT) || elemT?.kind === "typeParam") return;
				names.add(node._ownFlag);
			}
			forEachChild(node, walk);
		};
		walk(decl.body);
		return names.size > 0 ? names : null;
	}

	// Emits the hidden ownership flag locals for this function's in-place
	// appends and tracks which names have one, so statement emission writes
	// `x$own` only for marked names (see statements.js).  A nested function
	// saves and restores the enclosing set.
	_withOwnFlags(decl, fn) {
		const prev = this._ownFlagNames;
		const names = this._ownFlagDeclNames(decl);
		this._ownFlagNames = names;
		if (names)
			for (const n of names) this.line(`let ${ownFlagName(n)} = false;`);
		try {
			fn();
		} finally {
			this._ownFlagNames = prev;
		}
	}

	genFuncDecl(decl, nameOverride) {
		const tpNames = decl.typeParams?.length
			? decl.typeParams.map((tp) => tp.name)
			: null;
		this._withTypeParamZeros(tpNames, () =>
			this._genFuncDecl(decl, nameOverride, tpNames),
		);
	}

	// A generic function takes one zero-value factory per type parameter
	// before its parameters (see HELPER_GENERICS).
	_genFuncDecl(decl, nameOverride, tpNames) {
		const name = nameOverride ?? decl.name;
		const params = [
			...(tpNames ?? []).map((n) => `$z_${n}`),
			...this._paramNames(decl.params),
		].join(", ");
		const asyncPrefix = decl.async ? "async " : "";
		const srcLine = decl._line ?? null;
		this.line(`${asyncPrefix}function ${name}(${params}) {`, srcLine);
		if (decl.intrinsic) {
			const args = decl.params.map((p) => p.name);
			this.indented(() =>
				this.line(
					JS_INTRINSICS[decl.intrinsic](args, (h) => this.useHelper(h)),
				),
			);
			this.line("}");
			return;
		}
		const prevBoxed = this._boxedVars;
		const prevBoxedTp = this._boxedTypeParams;
		this._boxedVars = new Set(this._boxedGlobals);
		this._boxedTypeParams = new Map();
		this._scanAddressTaken(decl.body);
		this._withFnCtx(decl.body, () =>
			this.indented(() => {
				this._emitParamCopies(decl.params);
				this._withNamedReturns(decl, () =>
					this._withOwnFlags(decl, () => this._genBody(decl.body, decl)),
				);
			}),
		);
		this._boxedVars = prevBoxed;
		this._boxedTypeParams = prevBoxedTp;
		this.line("}");
	}

	_withNamedReturns(decl, fn) {
		const prevDecl = this._currentDecl;
		this._currentDecl = decl;
		const named = decl.returnType?._namedReturns;
		const prev = this.namedReturnVars;
		if (named) {
			// Emit zero-value declarations for named return vars
			for (let i = 0; i < named.length; i++) {
				const { name, type } = named[i];
				const varName = !name || name === "_" ? `__ret_blank$${i}` : name;
				this._markOwnership(varName, true);
				this._fnCtx?.params.add(varName);
				const zero = this.zeroValueForTypeNode(type);
				// An address-taken result lives in a { value } box.
				const init = this._isBoxed(named[i], varName)
					? this._boxInitJs(this._varRef(named[i], varName), zero)
					: zero;
				this.line(`let ${varName} = ${init};`);
			}
			// Each entry is the JS place holding the result, so a boxed one
			// reads and assigns through `.value`.
			this.namedReturnVars = named.map((r, i) => {
				const v = !r.name || r.name === "_" ? `__ret_blank$${i}` : r.name;
				return this._isBoxed(r, v) ? `${v}.value` : v;
			});
		} else {
			this.namedReturnVars = null;
		}
		fn();
		this.namedReturnVars = prev;
		this._currentDecl = prevDecl;
	}

	// Emit a function body, wrapping in try/catch/finally for defer if needed.
	// `fnNode` is the enclosing FuncDecl/MethodDecl/FuncLit; it decides whether
	// the recover-arming prologue is needed (see HELPER_PANIC).
	_genBody(body, fnNode = null) {
		const prevRecoverOk = this._recoverOkInScope;
		this._recoverOkInScope = false;
		const isTarget = Boolean(fnNode?._isDeferTarget);
		const forwards = isTarget && Boolean(fnNode._deferForward);
		if (!forwards && (isTarget || hasDirectRecover(body))) {
			this.useHelper("panicRt");
			this.line(
				"const __recoverOk = __gopanic.armed; __gopanic.armed = false;",
			);
			this._recoverOkInScope = true;
		}
		if (!body._hasDefer) {
			this.genBlock(body);
			this._recoverOkInScope = prevRecoverOk;
			return;
		}
		this.useHelper("panicRt");
		this.line("const __defers = [];");
		this.line("const __frame = { pn: null };");
		this.line("try {");
		this.indented(() => this.genBlock(body));
		this.line("} catch (__err) {");
		this.indented(() => {
			this.line("__frame.pn = { err: __err, recovered: false };");
			this.line("__gopanic.stack.push(__frame.pn);");
		});
		this.line("} finally {");
		this.indented(() => {
			// Runs defers LIFO and rethrows an unrecovered panic.
			this.line("__runDefers(__defers, __frame);");
			if (this.namedReturnVars?.length > 0) {
				this.line(this._namedReturnExpr());
			}
		});
		this.line("}");
		// If a recover() cleared the panic, execution reaches here.
		// Return named return vars so deferred mutations are visible to the caller.
		if (this.namedReturnVars?.length > 0) {
			this.line(this._namedReturnExpr());
		} else if (this._currentDecl?.returnType) {
			this.line(
				`return ${this.zeroValueForTypeNode(this._currentDecl.returnType)};`,
			);
		}
		this._recoverOkInScope = prevRecoverOk;
	}

	// Package-level variables whose address is taken anywhere (`&g`, `g.Inc()`
	// on a pointer-receiver method) are boxed like address-taken locals.
	_collectBoxedGlobals(program) {
		// The package's whole check-time set when the build gives it (importers
		// read the same names), else what `program` itself addresses.
		// A dot-imported variable its package boxes is read through `.value`.
		const boxed = new Set(
			[...(this.checker?.boxedImports ?? [])].map((n) => jsBindingName(n)),
		);
		if (!this._unitBoxed) {
			for (const n of boxedGlobalNames(program.decls)) boxed.add(n);
			return boxed;
		}
		for (const d of program.decls)
			if (d.kind === "VarDecl")
				for (const spec of d.decls)
					for (const n of spec.names) if (this._unitBoxed.has(n)) boxed.add(n);
		return boxed;
	}

	// Whether the variable `ref` names is boxed: `ref` is an identifier or the
	// node declaring it (a parameter, result, receiver, define target), which
	// carry their binding as `_decl`; `name` serves a declaration that has none.
	_isBoxed(ref, name = ref?.name ?? ref) {
		return this._boxedVars.has(ref?._decl ?? name);
	}

	// The declaring references of a `var` spec's names, as `_isBoxed` takes them.
	_specDecls(spec) {
		return spec.names.map((_, i) => ({ _decl: spec._decls?.[i] }));
	}

	// `node`'s binding under the JS name `name`, for the boxing helpers.
	_varRef(node, name) {
		return { name, _decl: node?._decl };
	}

	// Scan AST node for _addressTaken idents on scalars and populate _boxedVars.
	// A pointer-receiver method call on a named non-struct local (`l.Set(5)`)
	// takes the variable's address too, so the variable must be boxed; both
	// checks ride the one walk `scanAddressTaken` makes.  Every function-literal
	// body the walk covered is recorded, so `_genFuncLit` skips it.
	_scanAddressTaken(
		node,
		into = this._boxedVars,
		tpInto = this._boxedTypeParams,
	) {
		scanAddressTaken(node, into, boxKey, (n) => {
			if (
				n.kind === "Ident" &&
				n._addressTaken &&
				n._type?.kind === "typeParam"
			) {
				tpInto.set(boxKey(n), n._type.name);
			}
			if (n.kind === "CallExpr" && n.func?.kind === "SelectorExpr") {
				const recv = n.func.expr;
				if (
					recv?.kind === "Ident" &&
					this._namedPtrMethodOn(recv, n.func.field)
				)
					into.add(boxKey(recv));
			}
			if (n.kind === "FuncLit" && n.body && typeof n.body === "object")
				this._coveredLitBodies.add(n.body);
		});
		return into;
	}

	// Whether `recv.method()` takes the address of the local `recv` (a variable
	// of another package is addressed through its own binding instead).
	_namedPtrMethodOn(recv, method) {
		return !recv._importedVar && ptrRecvMethod(recv._type, method);
	}

	// ── Variable / const declarations ────────────────────────────

	genVarDecl(decl) {
		for (const spec of decl.decls) {
			if (spec._embedData) this._genEmbedSpec(spec);
			else if (spec._commaOk) this._genDefineStmt(this._varSpecAsDefine(spec));
			else if (spec.value) this._genVarSpecValues(spec);
			else this._genVarSpecZero(spec);
		}
	}

	// `//go:embed` var: initialised from the file's bytes at package load. A
	// blank var has no observable effect, so it emits nothing.
	_genEmbedSpec(spec) {
		const [name] = spec.names;
		if (name === "_") return;
		this._markOwnership(name, true);
		this._emitVarBindings(
			spec.names,
			[this.genExpr(spec._embedData)],
			true,
			this._specDecls(spec),
		);
	}

	_genVarSpecValues(spec) {
		const { vals, paired } = this._varSpecValues(spec);
		this._emitVarBindings(spec.names, vals, paired, this._specDecls(spec));
	}

	// The JS value of each initializer of `spec`; `paired` when there is one per name.
	_varSpecValues(spec) {
		const tuple = this._tupleToIfaceSpec(spec);
		if (tuple) return tuple;
		const paired = spec.value.length === spec.names.length;
		const vals = spec.value.map((v, i) => {
			const js = paired
				? this._genDeclValue(spec.names[i], v)
				: this.genExpr(v);
			// Wrap numeric values assigned to complex-typed vars
			if (spec.type?.name === "complex128" || spec.type?.name === "complex64") {
				if (
					!isComplex(v._type) &&
					!v._asComplex &&
					(isNumeric(v._type) || v._type?.kind === "untyped")
				) {
					return `{ re: ${js}, im: 0 }`;
				}
			}
			if (
				v._type?.kind === "untyped" &&
				(this._is64BitInt(v._type) || v._is64Bit)
			)
				return this._const64Js(v, js);
			return js;
		});
		return { vals, paired };
	}

	// `var a, b I = f()` with `f` returning several concrete values: the call
	// is evaluated once and each result is boxed for the interface on its own
	// (the checker marks the call node, `_ifaceSrc`, for its first result only).
	_tupleToIfaceSpec(spec) {
		const call = spec.value?.[0];
		if (
			spec.value.length !== 1 ||
			spec.names.length < 2 ||
			call._type?.kind !== "tuple" ||
			!call._ifaceSrc
		)
			return null;
		const bare = this._patched(call, {
			_ifaceBox: undefined,
			_ifaceSrc: undefined,
			_ifaceNamedType: undefined,
			_ifacePtrFields: undefined,
		});
		const elems = call._type.types.map((t, i) =>
			this._boxTupleElemForIface(`__r[${i}]`, t),
		);
		return {
			vals: [`((__r) => [${elems.join(", ")}])(${this.genExpr(bare)})`],
			paired: false,
		};
	}

	_genVarSpecZero(spec) {
		const zero = spec.type ? this.zeroValueForTypeNode(spec.type) : "null";
		for (const [i, name] of spec.names.entries()) {
			if (name === "_") continue;
			this._markOwnership(name, true);
			const val = this._isBoxed({ _decl: spec._decls?.[i] }, name)
				? this._boxInitJs(this._varRef({ _decl: spec._decls?.[i] }, name), zero)
				: zero;
			this.line(`let ${name} = ${val};`);
		}
	}

	// `var v, ok = m[k]` generates like `v, ok := m[k]`.
	_varSpecAsDefine(spec) {
		return {
			kind: "DefineStmt",
			lhs: spec.names.map((name, i) => ({
				kind: "Ident",
				name,
				_decl: spec._decls?.[i],
			})),
			rhs: spec.value,
		};
	}

	// `var a = v` / `var a, b = v1, v2` / `var a, b = f()`, boxing address-taken names.
	_emitVarBindings(names, vals, paired, decls = []) {
		if (names.length === 1 && names[0] === "_") {
			// A blank binding only runs its initialiser (`var _ = f()` may repeat).
			this.line(`void (${vals[0]});`);
			return;
		}
		if (names.length === 1) {
			const val = this._isBoxed(decls[0], names[0])
				? this._boxInitJs(this._varRef(decls[0], names[0]), vals[0])
				: vals[0];
			this.line(`let ${names[0]} = ${val};`);
			return;
		}
		const rhs = paired ? `[${vals.join(", ")}]` : vals[0];
		const targets = names.map((n) => (n === "_" ? "" : n));
		this.line(`let [${targets.join(", ")}] = ${rhs};`);
		this._boxDeclaredNames(names, decls);
	}

	genConstDecl(decl) {
		for (const spec of decl.decls) {
			// A constant has no side effects: a blank one binds nothing, and two
			// `const _` (of one package or of two) must not both declare `_`.
			if (spec.names.every((n) => n === "_")) continue;
			this._emitConstBindings(
				spec.names,
				spec.value.map((v) => this.genExpr(v)),
			);
		}
	}

	_emitConstBindings(names, vals) {
		if (names.length === 1) {
			this.line(`const ${names[0]} = ${vals[0]};`);
		} else {
			const targets = names.map((n) => (n === "_" ? "" : n));
			this.line(`const [${targets.join(", ")}] = [${vals.join(", ")}];`);
		}
	}

	// ── Statements ───────────────────────────────────────────────
}

Object.assign(CodeGen.prototype, statementGenMethods);
Object.assign(CodeGen.prototype, expressionGenMethods);
Object.assign(CodeGen.prototype, typeInfoGenMethods);
Object.assign(CodeGen.prototype, stdlibGenMethods);
Object.assign(CodeGen.prototype, templGenMethods);
