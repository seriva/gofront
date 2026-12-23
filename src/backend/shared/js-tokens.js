// JS tokenizer for GoFront's JavaScript output.
//
// Splits JS source into tokens preserving strings, template literals, and
// regexes.  It lives in `backend/shared` rather than `src/cli` so the backend
// layer can tokenize too — a layer may import higher-numbered layers, and the
// backend may not import `src/cli/*`.  Its consumer today is the CLI minifier
// (`src/cli/minifier.js`), and the JS bundle assembly will use it next.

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

export function isIdentPartChar(ch) {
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

export function tokenize(code) {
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

// Token-stream helper, shared with the minifier's compress and mangle stages.
export function findPrevNonWs(tokens, index = tokens.length) {
	for (let i = index - 1; i >= 0; i--) {
		if (tokens[i].type !== "ws" && tokens[i].type !== "comment")
			return tokens[i];
	}
	return null;
}
