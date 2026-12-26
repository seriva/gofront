// Dead-declaration sweep for assembled JS bundles.
//
// Removes unreferenced top-level declarations after all packages and runtime
// helpers have been spliced into one flat module.  A declaration survives when
// its name is in `roots` (entry exports, `main`, `jsRoots`), it carries the JS
// `export` keyword, a surviving statement references it, or (for non-helper
// bindings) its initializer runs code at load.

import { tokenize } from "../shared/js-tokens.js";

// Whether a declaration name is a runtime helper binding: `jsSafeName`
// reserves the `__` prefix (without a `$`) for the runtime helpers, so no Go
// declaration can carry it (backend/shared/member-names.js).  Helper
// declarations go through the same fixpoint as every other declaration: the
// sweep drops an unreferenced one whatever its initializer.
function isHelperDeclName(name) {
	return /^__[^$]/.test(name);
}

function isDeclKw(value) {
	return value === "const" || value === "let" || value === "var";
}

// ── Token predicates ────────────────────────────────────────

function isStatementModifier(t) {
	return t.type === "kw" && (t.value === "export" || t.value === "async");
}

function isOpenBracket(t) {
	return (
		t.type === "op" && (t.value === "{" || t.value === "(" || t.value === "[")
	);
}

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

function statementEnds(tokens, i, depth, header) {
	const t = tokens[i];
	if (t.type !== "op") return false;
	if (t.value === ";") return depth === 0;
	if (t.value === "}")
		return depth === 1 && !header && braceEndsStatement(tokens, i);
	return false;
}

function endsVarHeader(t, depth, header) {
	return t.type === "op" && t.value === "=" && depth === 0 && header;
}

// Splits `tokens` into top-level statement ranges `{ a, b }` (inclusive).
function splitTopStatements(tokens) {
	const out = [];
	let a = 0;
	let depth = 0;
	let head = null;
	let header = false;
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

function classifyFunctionDecl(mt, i, exported) {
	let n = i + 1;
	if (mt[n] && mt[n].type === "op" && mt[n].value === "*") n++;
	const name = mt[n] && mt[n].type === "ident" ? mt[n].value : null;
	return name ? { kind: "function", names: [name], exported } : { kind: null };
}

function classifyClassDecl(mt, i, exported) {
	const name = mt[i + 1] && mt[i + 1].type === "ident" ? mt[i + 1].value : null;
	if (!name) return { kind: null };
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

function classifyDecl(mt) {
	let i = 0;
	let exported = false;
	while (mt[i] && isStatementModifier(mt[i])) {
		if (mt[i].value === "export") exported = true;
		i++;
	}
	const head = mt[i];
	if (head?.type !== "kw") return { kind: null };
	if (head.value === "function") return classifyFunctionDecl(mt, i, exported);
	if (head.value === "class") return classifyClassDecl(mt, i, exported);
	if (isDeclKw(head.value)) return classifyVarDecl(mt, i, exported);
	return { kind: null };
}

function isNonBindingIdent(prev, next) {
	if (prev?.type === "op" && (prev.value === "." || prev.value === "?."))
		return true;
	return (
		next?.type === "op" &&
		next.value === ":" &&
		prev?.type === "op" &&
		(prev.value === "{" || prev.value === ",")
	);
}

// The identifiers a statement reads.  A property access (`.prop` / `?.prop`)
// and an object-literal key (`{ k:` / `, k:`) name a property, not a binding,
// so they are not references.
function statementRefs(mt) {
	const refs = new Set();
	for (let i = 0; i < mt.length; i++) {
		const t = mt[i];
		if (t.type === "ident" && !isNonBindingIdent(mt[i - 1], mt[i + 1]))
			refs.add(t.value);
	}
	return refs;
}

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

function buildStatements(tokens) {
	const stmts = [];
	for (const { a, b } of splitTopStatements(tokens)) {
		const meaningful = [];
		let first = -1;
		let last = -1;
		for (let i = a; i <= b; i++) {
			const t = tokens[i];
			if (t.type === "ws" || t.type === "comment") continue;
			if (first === -1) first = i;
			last = i;
			meaningful.push(t);
		}
		if (first === -1) continue;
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

// Seeds the live set: the roots, the names non-declaration statements read,
// the names running initializers read, and JS `export` declarations.  Entry
// package Go exports arrive through `roots` (`sweepRootNames`), so unreferenced
// capitalized stdlib/dependency declarations (`Foo$$pkg`) are swept.  A runtime
// helper declaration does not seed its initializer's names: the sweep drops an
// unreferenced one whatever its initializer, and a kept helper seeds its names
// through the fixpoint.
function seedLiveness(stmts, roots) {
	const live = new Set(roots);
	for (const s of stmts) {
		if (!s.decl.kind) for (const r of s.refs) live.add(r);
	}
	for (const s of stmts) {
		if (s.decl.kind && s.decl.runsInit && !s.decl.names.some(isHelperDeclName))
			for (const r of s.refs) live.add(r);
		if (s.decl.kind && s.decl.exported)
			for (const n of s.decl.names) live.add(n);
	}
	return live;
}

function runFixpoint(stmts, live) {
	let changed = true;
	while (changed) {
		changed = false;
		for (const s of stmts) {
			if (!s.decl.kind || s.keep) continue;
			if (!s.decl.names.some((n) => live.has(n))) continue;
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

function isRemovable(s) {
	const d = s.decl;
	if (!d.kind || d.exported || d.multi || s.keep) return false;
	if (d.names.some(isHelperDeclName)) return true;
	return d.kind === "function" || d.kind === "class" || !d.runsInit;
}

function lineRange(s, code, tokens, offs, lineAt) {
	const before =
		offs[s.first] === 0 ? 0 : code.lastIndexOf("\n", offs[s.first] - 1) + 1;
	const endOffset = offs[s.last] + tokens[s.last].value.length;
	const nl = code.indexOf("\n", endOffset);
	const after = nl === -1 ? code.length : nl;
	if (code.slice(before, offs[s.first]).trim().length > 0) return null;
	if (code.slice(endOffset, after).trim().length > 0) return null;
	const lines = [];
	for (let l = lineAt[s.first]; l <= lineAt[s.last]; l++) lines.push(l);
	return lines;
}

function pickRemovals(stmts, code, tokens, offs, lineAt) {
	const removed = new Set();
	for (const s of stmts) {
		if (!isRemovable(s)) continue;
		const lines = lineRange(s, code, tokens, offs, lineAt);
		if (lines) for (const l of lines) removed.add(l);
	}
	return removed;
}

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
