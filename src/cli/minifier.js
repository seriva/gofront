// GoFront built-in minifier
// Operates on JS string output (post-CodeGen), no AST needed.

const JS_KEYWORDS = new Set([
	"break",
	"case",
	"catch",
	"class",
	"const",
	"continue",
	"debugger",
	"default",
	"delete",
	"do",
	"else",
	"enum",
	"export",
	"extends",
	"false",
	"finally",
	"for",
	"function",
	"if",
	"import",
	"in",
	"instanceof",
	"let",
	"new",
	"null",
	"of",
	"return",
	"super",
	"switch",
	"this",
	"throw",
	"true",
	"try",
	"typeof",
	"var",
	"void",
	"while",
	"with",
	"yield",
	"async",
	"await",
	"static",
]);

// Keywords that must keep a space after them when followed by an identifier/literal
const SPACE_AFTER_KW = new Set([
	"return",
	"let",
	"const",
	"var",
	"typeof",
	"new",
	"case",
	"throw",
	"void",
	"delete",
	"in",
	"of",
	"instanceof",
	"function",
	"class",
	"extends",
	"import",
	"export",
	"async",
	"await",
	"yield",
	"static",
]);

// ── Tokenizer ────────────────────────────────────────────────
// Splits JS source into tokens preserving strings, template literals, and regexes.

// Characters are classified by char code: a 128-entry table for ASCII. The
// regexes run only for non-ASCII code points, which the identifier and digit
// classes never match; whitespace is the exception, since JS also treats some
// non-ASCII code points as whitespace.
const CHAR_SPACE = 1;
const CHAR_IDENT_START = 2;
const CHAR_IDENT_PART = 4;
const CHAR_DIGIT = 8;

const CHAR_CLASS = new Uint8Array(128);
for (let c = 0; c < 128; c++) {
	const ch = String.fromCharCode(c);
	if (/\s/.test(ch)) CHAR_CLASS[c] |= CHAR_SPACE;
	if (/[a-zA-Z_$]/.test(ch))
		CHAR_CLASS[c] |= CHAR_IDENT_START | CHAR_IDENT_PART;
	if (/[0-9]/.test(ch)) CHAR_CLASS[c] |= CHAR_DIGIT | CHAR_IDENT_PART;
}

function isSpaceChar(ch) {
	const c = ch.charCodeAt(0);
	return c < 128 ? (CHAR_CLASS[c] & CHAR_SPACE) !== 0 : /\s/.test(ch);
}

function isIdentStartChar(ch) {
	const c = ch.charCodeAt(0);
	return c < 128 && (CHAR_CLASS[c] & CHAR_IDENT_START) !== 0;
}

function isIdentPartChar(ch) {
	const c = ch.charCodeAt(0);
	return c < 128 && (CHAR_CLASS[c] & CHAR_IDENT_PART) !== 0;
}

function isSpaceAt(code, i) {
	const c = code.charCodeAt(i);
	return c < 128 ? (CHAR_CLASS[c] & CHAR_SPACE) !== 0 : /\s/.test(code[i]);
}

function isIdentPartAt(code, i) {
	const c = code.charCodeAt(i);
	return c < 128 && (CHAR_CLASS[c] & CHAR_IDENT_PART) !== 0;
}

function isDigitAt(code, i) {
	const c = code.charCodeAt(i);
	return c < 128 && (CHAR_CLASS[c] & CHAR_DIGIT) !== 0;
}

const THREE_CHAR_OPS = new Set(["===", "!==", "...", ">>>", "**="]);
const TWO_CHAR_OPS = new Set([
	"==",
	"!=",
	"<=",
	">=",
	"&&",
	"||",
	"++",
	"--",
	"+=",
	"-=",
	"*=",
	"/=",
	"=>",
	"**",
	"??",
	"?.",
	">>",
	"<<",
]);
// Tokens/values after which a `/` starts a regex rather than a division
const REGEX_CONTEXT_VALUES = new Set([
	"(",
	"[",
	",",
	";",
	"!",
	"=",
	"==",
	"===",
	"!=",
	"!==",
	":",
	"return",
	"case",
	"typeof",
	"{",
	"&&",
	"||",
]);

// Ops after which `/` is division, not a regex start
const DIVISION_AFTER_OPS = new Set([")", "]", "++", "--"]);

function _isRegexContext(tokens) {
	const prev = findPrevNonWs(tokens);
	if (!prev) return true;
	if (prev.type === "op") return !DIVISION_AFTER_OPS.has(prev.value);
	return REGEX_CONTEXT_VALUES.has(prev.value);
}

function _scanRegexLiteral(code, i, len) {
	let j = i + 1;
	let escaped = false;
	let inCharClass = false;
	while (j < len) {
		const rc = code[j];
		if (rc === "\n") break;
		if (escaped) {
			escaped = false;
		} else if (rc === "\\") {
			escaped = true;
		} else if (rc === "[") {
			inCharClass = true;
		} else if (rc === "]") {
			inCharClass = false;
		} else if (rc === "/" && !inCharClass) {
			j++;
			break;
		}
		j++;
	}
	// consume flags
	while (j < len && /[gimsuy]/.test(code[j])) j++;
	return j;
}

function _scanStringLiteral(code, i, len, quote) {
	let j = i + 1;
	while (j < len) {
		if (code[j] === "\\" && j + 1 < len) {
			j += 2;
		} else if (code[j] === quote) {
			j++;
			break;
		} else {
			j++;
		}
	}
	return j;
}

function _scanTemplateLiteral(code, i, len) {
	let j = i + 1;
	let depth = 1;
	let braceDepth = 0;
	while (j < len && depth > 0) {
		if (code[j] === "\\" && j + 1 < len) {
			j += 2;
			continue;
		}
		if (braceDepth === 0 && code[j] === "`") {
			depth--;
			j++;
			continue;
		}
		if (code[j] === "$" && code[j + 1] === "{" && braceDepth === 0) {
			braceDepth = 1;
			j += 2;
			continue;
		}
		if (braceDepth > 0) {
			if (code[j] === "{") braceDepth++;
			else if (code[j] === "}") braceDepth--;
		}
		j++;
	}
	return j;
}

// Consume digits matching `isDigit` plus `_` numeric separators.
function _scanDigits(code, j, len, isDigit) {
	while (j < len && (isDigit(code, j) || code[j] === "_")) j++;
	return j;
}

function _scanDecimalNumber(code, j, len) {
	j = _scanDigits(code, j, len, isDigitAt);
	if (j < len && code[j] === ".") {
		j++;
		j = _scanDigits(code, j, len, isDigitAt);
	}
	if (j < len && (code[j] === "e" || code[j] === "E")) {
		j++;
		if (j < len && (code[j] === "+" || code[j] === "-")) j++;
		j = _scanDigits(code, j, len, isDigitAt);
	}
	return j;
}

const RADIX_DIGITS = {
	x: (code, i) => /[0-9a-fA-F]/.test(code[i]),
	b: (code, i) => /[01]/.test(code[i]),
	o: (code, i) => /[0-7]/.test(code[i]),
};

function _scanNumber(code, i, len) {
	const ch = code[i];
	let j = i + 1;
	const radix =
		ch === "0" && j < len ? RADIX_DIGITS[code[j].toLowerCase()] : null;
	if (radix) {
		j = _scanDigits(code, j + 1, len, radix);
	} else {
		j = _scanDecimalNumber(code, j, len);
	}
	// BigInt literal suffix (`123n`)
	if (j < len && code[j] === "n") j++;
	return j;
}

function _scanWhitespace(code, i, len) {
	let j = i + 1;
	while (j < len && isSpaceAt(code, j)) j++;
	return j;
}

function _scanIdent(code, i, len) {
	let j = i + 1;
	while (j < len && isIdentPartAt(code, j)) j++;
	return j;
}

function _isNumberStart(ch, code, i, len) {
	return (
		isDigitAt(code, i) || (ch === "." && i + 1 < len && isDigitAt(code, i + 1))
	);
}

function tokenize(code) {
	const tokens = [];
	let i = 0;
	const len = code.length;

	while (i < len) {
		const ch = code[i];

		if (ch === "/" && code[i + 1] === "/") {
			let end = code.indexOf("\n", i);
			if (end === -1) end = len;
			tokens.push({ type: "comment", value: code.slice(i, end) });
			i = end;
			continue;
		}
		if (ch === "/" && code[i + 1] === "*") {
			const end = code.indexOf("*/", i + 2);
			const closeAt = end === -1 ? len : end + 2;
			tokens.push({ type: "comment", value: code.slice(i, closeAt) });
			i = closeAt;
			continue;
		}
		if (ch === "/" && _isRegexContext(tokens)) {
			const j = _scanRegexLiteral(code, i, len);
			tokens.push({ type: "regex", value: code.slice(i, j) });
			i = j;
			continue;
		}
		if (ch === '"' || ch === "'") {
			const j = _scanStringLiteral(code, i, len, ch);
			tokens.push({ type: "string", value: code.slice(i, j) });
			i = j;
			continue;
		}
		if (ch === "`") {
			const j = _scanTemplateLiteral(code, i, len);
			tokens.push({ type: "template", value: code.slice(i, j) });
			i = j;
			continue;
		}
		if (isSpaceChar(ch)) {
			const j = _scanWhitespace(code, i, len);
			tokens.push({ type: "ws", value: code.slice(i, j) });
			i = j;
			continue;
		}
		if (isIdentStartChar(ch)) {
			const j = _scanIdent(code, i, len);
			const word = code.slice(i, j);
			tokens.push({
				type: JS_KEYWORDS.has(word) ? "kw" : "ident",
				value: word,
			});
			i = j;
			continue;
		}
		if (_isNumberStart(ch, code, i, len)) {
			const j = _scanNumber(code, i, len);
			tokens.push({ type: "num", value: code.slice(i, j) });
			i = j;
			continue;
		}
		const three = code.slice(i, i + 3);
		if (THREE_CHAR_OPS.has(three)) {
			tokens.push({ type: "op", value: three });
			i += 3;
			continue;
		}
		const two = code.slice(i, i + 2);
		if (TWO_CHAR_OPS.has(two)) {
			tokens.push({ type: "op", value: two });
			i += 2;
			continue;
		}
		tokens.push({ type: "op", value: ch });
		i += 1;
	}

	return tokens;
}

// ── Stage 1 & 2: Compress ────────────────────────────────────

function isIdentLike(type) {
	return type === "ident" || type === "kw" || type === "num";
}

// Token types that always need a space after a keyword
const SPACE_AFTER_KW_RIGHT_TYPES = new Set([
	"ident",
	"kw",
	"num",
	"string",
	"template",
	"regex",
]);
// Operator values that do NOT need a space after a keyword
const NO_SPACE_AFTER_KW_OPS = new Set(["(", "[", "!", "-", "+"]);

function _wouldMergeUnaryOps(left, right) {
	return (
		(left.value === "+" && right.value === "+") ||
		(left.value === "-" && right.value === "-") ||
		(left.value === "+" && right.value === "++") ||
		(left.value === "-" && right.value === "--") ||
		(left.value === "++" && right.value === "+") ||
		(left.value === "--" && right.value === "-")
	);
}

function needsSpaceBetween(left, right) {
	// Keywords that need space after when followed by ident/num/string/keyword
	if (left.type === "kw" && SPACE_AFTER_KW.has(left.value)) {
		if (SPACE_AFTER_KW_RIGHT_TYPES.has(right.type)) return true;
		if (right.type === "op" && NO_SPACE_AFTER_KW_OPS.has(right.value))
			return false;
	}

	// Two adjacent ident-like tokens need a space
	if (isIdentLike(left.type) && isIdentLike(right.type)) return true;

	// Prevent ++ or -- from merging with adjacent + or -
	if (_wouldMergeUnaryOps(left, right)) return true;

	return false;
}

function compressTokens(tokens) {
	// Assemble in one pass: push parts into an array and join once. `prev` is
	// the last emitted token and `last` the last emitted character, so the
	// spacing decisions never read the growing output string — reading its
	// last character flattened the rope on every string token (quadratic).
	const parts = [];
	let prev = null;
	let last = "";

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];

		// Preserve strings, templates, regexes verbatim
		if (
			tok.type === "string" ||
			tok.type === "template" ||
			tok.type === "regex"
		) {
			if (
				parts.length > 0 &&
				isIdentPartChar(last) &&
				tok.type !== "regex" &&
				prev &&
				prev.type === "kw" &&
				SPACE_AFTER_KW.has(prev.value)
			) {
				parts.push(" ");
			}
			parts.push(tok.value);
			last = tok.value[tok.value.length - 1];
			prev = tok;
			continue;
		}

		// For all other tokens, check if space is needed
		if (parts.length > 0 && prev && needsSpaceBetween(prev, tok)) {
			parts.push(" ");
		}
		parts.push(tok.value);
		last = tok.value[tok.value.length - 1];
		prev = tok;
	}

	return parts.join("");
}

function findPrevNonWs(tokens, index = tokens.length) {
	for (let i = index - 1; i >= 0; i--) {
		if (tokens[i].type !== "ws" && tokens[i].type !== "comment")
			return tokens[i];
	}
	return null;
}

// ── Stage 3: Identifier mangling ─────────────────────────────

function _collectProtectedIdent(tok, tokens, i, protectedNames) {
	if (tok.value === "class" || tok.value === "extends" || tok.value === ".") {
		const next = nextNonWs(tokens, i);
		if (next && next.tok.type === "ident") protectedNames.add(next.tok.value);
	}
}

function _collectVarLocalDecls(tokens, i, declaredLocals) {
	const next = nextNonWs(tokens, i);
	if (next && next.tok.type === "ident") declaredLocals.add(next.tok.value);
	if (next && (next.tok.value === "[" || next.tok.value === "{"))
		collectDestructured(tokens, next.idx, declaredLocals);
}

function _matchingParen(tokens, openIdx) {
	let depth = 1;
	for (let i = openIdx + 1; i < tokens.length; i++) {
		const v = tokens[i].value;
		if (v === "(") depth++;
		else if (v === ")" && --depth === 0) return i;
	}
	return -1;
}

// A `(` opens a parameter list only when its `)` is followed by a body `{` or `=>`;
// otherwise `name(...)` is a call and its arguments may be free globals.
function _collectParamDecls(tokens, i, declaredLocals) {
	const prev = findPrevNonWs(tokens, i);
	if (
		!prev ||
		(prev.value !== "function" && prev.type !== "ident" && prev.value !== ")")
	)
		return;
	const close = _matchingParen(tokens, i);
	if (close < 0) return;
	const after = nextNonWs(tokens, close);
	if (after && (after.tok.value === "{" || after.tok.value === "=>"))
		collectParams(tokens, i, declaredLocals);
}

function _collectLocalDecls(tokens) {
	const declaredLocals = new Set();
	const protectedNames = new Set();

	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		if (tok.type !== "kw" && tok.type !== "op") continue;

		_collectProtectedIdent(tok, tokens, i, protectedNames);

		if (tok.value === "let" || tok.value === "const" || tok.value === "var")
			_collectVarLocalDecls(tokens, i, declaredLocals);

		if (tok.value === "(") _collectParamDecls(tokens, i, declaredLocals);
	}

	for (const name of protectedNames) declaredLocals.delete(name);
	return { declaredLocals };
}

const MANGLE_GLOBALS = new Set([
	"console",
	"document",
	"window",
	"Math",
	"JSON",
	"String",
	"Number",
	"Boolean",
	"Array",
	"Object",
	"Error",
	"Date",
	"RegExp",
	"Map",
	"Set",
	"Promise",
	"Symbol",
	"parseInt",
	"parseFloat",
	"isNaN",
	"isFinite",
	"undefined",
	"null",
	"NaN",
	"Infinity",
	"TextEncoder",
	"TextDecoder",
	"globalThis",
	"Reflect",
	"Proxy",
	"WeakMap",
	"WeakSet",
	"ArrayBuffer",
	"DataView",
	"Int8Array",
	"Uint8Array",
	"Uint8ClampedArray",
	"Int16Array",
	"Uint16Array",
	"Int32Array",
	"Uint32Array",
	"Float32Array",
	"Float64Array",
	"BigInt64Array",
	"BigUint64Array",
	"Image",
	"URL",
	"Event",
	"fetch",
	"navigator",
	"performance",
	"localStorage",
	"requestAnimationFrame",
	"cancelAnimationFrame",
	"setTimeout",
	"setInterval",
	"clearTimeout",
	"clearInterval",
	"prototype",
	"constructor",
	"this",
	"super",
	"arguments",
]);

function _filterRenameCandidates(declaredLocals) {
	for (const name of MANGLE_GLOBALS) declaredLocals.delete(name);
	for (const name of declaredLocals) {
		if (name.startsWith("__") || name.length <= 1) declaredLocals.delete(name);
	}
}

function mangleTokens(tokens) {
	const { declaredLocals } = _collectLocalDecls(tokens);
	_filterRenameCandidates(declaredLocals);

	const occupied = new Set(MANGLE_GLOBALS);
	for (const tok of tokens) {
		if (tok.type === "ident" && !declaredLocals.has(tok.value)) {
			occupied.add(tok.value);
		}
	}

	const nameGen = shortNameGeneratorFn(occupied);
	const renameMap = new Map();
	for (const name of declaredLocals) renameMap.set(name, nameGen());
	return tokens.map((tok, i) => {
		if (tok.type === "ident" && renameMap.has(tok.value)) {
			const prev = findPrevNonWs(tokens, i);
			if (prev?.value !== ".") {
				return { type: "ident", value: renameMap.get(tok.value) };
			}
		}
		return tok;
	});
}

function nextNonWs(tokens, index) {
	for (let i = index + 1; i < tokens.length; i++) {
		if (tokens[i].type !== "ws" && tokens[i].type !== "comment") {
			return { tok: tokens[i], idx: i };
		}
	}
	return null;
}

function collectDestructured(tokens, startIdx, locals) {
	const open = tokens[startIdx].value;
	const close = open === "[" ? "]" : "}";
	let depth = 1;
	for (let i = startIdx + 1; i < tokens.length && depth > 0; i++) {
		const t = tokens[i];
		if (t.value === open) depth++;
		else if (t.value === close) depth--;
		else if (depth === 1 && t.type === "ident") {
			locals.add(t.value);
		}
	}
}

function _isParamStart(tokens, i) {
	const prev = findPrevNonWs(tokens, i);
	return (
		!prev ||
		prev.value === "(" ||
		prev.value === "," ||
		prev.value === "[" ||
		prev.value === "{"
	);
}

function collectParams(tokens, openIdx, locals) {
	let depth = 1;
	for (let i = openIdx + 1; i < tokens.length && depth > 0; i++) {
		const t = tokens[i];
		if (t.value === "(") depth++;
		else if (t.value === ")") depth--;
		else if (depth === 1 && t.type === "ident" && _isParamStart(tokens, i))
			locals.add(t.value);
	}
}

function* shortNameGenerator(occupied = new Set()) {
	const chars = "abcdefghijklmnopqrstuvwxyz";
	let index = 0;
	while (true) {
		let name;
		if (index < 26) {
			name = chars[index++];
		} else {
			const base = index - 26;
			name = chars[base % 26] + (Math.floor(base / 26) + 1);
			index++;
		}
		if (!occupied.has(name)) {
			yield name;
		}
	}
}

// Make it callable (not an iterator interface)
function shortNameGeneratorFn(occupied = new Set()) {
	const gen = shortNameGenerator(occupied);
	return () => gen.next().value;
}

// ── Stage 4: Literal folding ─────────────────────────────────

const FOLD_SAFE_PREV = new Set([
	";",
	"(",
	"[",
	"{",
	",",
	":",
	"?",
	"=",
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
	"&&",
	"||",
	"??",
	"==",
	"!=",
	"===",
	"!==",
	"<",
	"<=",
	">",
	">=",
	"return",
	"throw",
	"case",
	"yield",
	"await",
	"=>",
]);

function _foldBinaryOp(op, l, r) {
	switch (op) {
		case "+":
			return l + r;
		case "-":
			return l - r;
		case "*":
			return l * r;
		case "/":
			return r !== 0 ? l / r : null;
		case "%":
			return r !== 0 ? l % r : null;
		default:
			return null;
	}
}

function _isHigherPrecedenceOp(op, afterOp) {
	if (
		afterOp === "**" ||
		afterOp === "++" ||
		afterOp === "--" ||
		afterOp === "."
	) {
		return true;
	}
	if (
		(op === "+" || op === "-") &&
		(afterOp === "*" || afterOp === "/" || afterOp === "%")
	) {
		return true;
	}
	return false;
}

function _canFoldLeft(next) {
	const prevTok = findPrevNonWs(next, next.length);
	return !prevTok || FOLD_SAFE_PREV.has(prevTok.value);
}

function _evaluateFold(tok, opTok, rightTok) {
	const l = Number(tok.value);
	const r = Number(rightTok.value);
	if (!Number.isFinite(l) || !Number.isFinite(r)) return null;

	let val = _foldBinaryOp(opTok.value, l, r);
	if (val === null || !Number.isFinite(val) || val < 0) return null;
	if (Object.is(val, -0)) val = 0;

	const s = String(val);
	const origLen = tok.value.length + opTok.value.length + rightTok.value.length;
	return s.length <= origLen ? s : null;
}

function _tryFoldAt(current, i, next) {
	const tok = current[i];
	if (tok.type !== "num" || !_canFoldLeft(next)) return null;

	const opInfo = nextNonWs(current, i);
	if (opInfo?.tok.type !== "op") return null;

	const op = opInfo.tok.value;
	if (op !== "+" && op !== "-" && op !== "*" && op !== "/" && op !== "%") {
		return null;
	}

	const rightInfo = nextNonWs(current, opInfo.idx);
	if (rightInfo?.tok.type !== "num") return null;

	const afterInfo = nextNonWs(current, rightInfo.idx);
	if (
		afterInfo?.tok.type === "op" &&
		_isHigherPrecedenceOp(op, afterInfo.tok.value)
	) {
		return null;
	}

	const folded = _evaluateFold(tok, opInfo.tok, rightInfo.tok);
	if (!folded) return null;

	next.push({ type: "num", value: folded });
	return rightInfo.idx + 1;
}

function foldTokens(tokens) {
	let changed = true;
	let current = tokens;
	let iterations = 0;

	while (changed && iterations < 10) {
		changed = false;
		iterations++;
		const next = [];
		let i = 0;

		while (i < current.length) {
			const nextIdx = _tryFoldAt(current, i, next);
			if (nextIdx !== null) {
				i = nextIdx;
				changed = true;
			} else {
				next.push(current[i]);
				i++;
			}
		}

		current = next;
	}

	return current;
}

// ── Public API ───────────────────────────────────────────────

export function minify(code, options = {}) {
	const { mangle: doMangle = false } = options;
	let tokens = tokenize(code).filter(
		(t) => t.type !== "ws" && t.type !== "comment",
	);
	tokens = foldTokens(tokens);
	if (doMangle) {
		tokens = mangleTokens(tokens);
	}
	return compressTokens(tokens);
}
