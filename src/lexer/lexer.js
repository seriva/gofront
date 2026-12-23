// Lexer: tokenizes GoFront source into a flat token stream.
// Implements Go-style automatic semicolon insertion.
//
// `T` and `Token` live in ./tokens.js (a pure-data leaf module shared by
// lexer, parser, and codegen). They are re-exported here for backward compat.

import { T, Token } from "./tokens.js";

export { T, Token };

// Tokens where a trailing newline inserts a semicolon (Go spec §Semicolons)
const SEMI_TRIGGERS = new Set([
	T.IDENT,
	T.INT,
	T.FLOAT,
	T.IMAG,
	T.STRING,
	T.RPAREN,
	T.RBRACE,
	T.RBRACKET,
	T.INC,
	T.DEC,
	T.BREAK,
	T.CONTINUE,
	T.RETURN,
	T.FALLTHROUGH,
]);

const KEYWORDS = new Set([
	"func",
	"var",
	"const",
	"type",
	"struct",
	"interface",
	"if",
	"else",
	"for",
	"range",
	"return",
	"package",
	"import",
	"break",
	"continue",
	"switch",
	"case",
	"default",
	"map",
	"fallthrough",
	"goto",
	"defer",
	"async",
	"await",
	"go",
	"chan",
	"select",
]);

// Single-character punctuation: push a fixed token with no lookahead.
const PUNCT_TOKEN = {
	"~": [T.TILDE, "~"],
	"(": [T.LPAREN, "("],
	")": [T.RPAREN, ")"],
	"{": [T.LBRACE, "{"],
	"}": [T.RBRACE, "}"],
	"[": [T.LBRACKET, "["],
	"]": [T.RBRACKET, "]"],
	",": [T.COMMA, ","],
	";": [T.SEMICOLON, ";"],
};

// Operator + optional "=" compound form: [compoundType, compoundVal, baseType, baseVal]
const ASSIGN_OP = {
	"*": [T.STAR_ASSIGN, "*=", T.STAR, "*"],
	"/": [T.SLASH_ASSIGN, "/=", T.SLASH, "/"],
	"%": [T.PERCENT_ASSIGN, "%=", T.PERCENT, "%"],
	"=": [T.EQ, "==", T.ASSIGN, "="],
	"!": [T.NEQ, "!=", T.NOT, "!"],
	"^": [T.CARET_ASSIGN, "^=", T.CARET, "^"],
	":": [T.DEFINE, ":=", T.COLON, ":"],
};

const UNICODE_LETTER = /^\p{L}$/u;
const UNICODE_DIGIT = /^\p{Nd}$/u;
const isUnicodeLetter = (cp) => UNICODE_LETTER.test(String.fromCodePoint(cp));
const isUnicodeDigit = (cp) => UNICODE_DIGIT.test(String.fromCodePoint(cp));

class LexError extends Error {
	constructor(msg, line, col, filename, sourceCode) {
		const loc = filename ? `${filename}:${line}:${col}` : `${line}:${col}`;
		let lineContext = "";
		if (line && sourceCode) {
			const lines = sourceCode.split("\n");
			const lineStr = lines[line - 1];
			if (lineStr !== undefined) {
				lineContext = `\n  ${line} | ${lineStr}`;
			}
		}
		super(`Lex error at ${loc}: ${msg}${lineContext}`);
		this.line = line;
		this.col = col;
	}
}

const SIMPLE_ESCAPES = {
	a: 7,
	b: 8,
	f: 12,
	n: 10,
	r: 13,
	t: 9,
	v: 11,
	"\\": 92,
};

// Decodes the raw bytes of consecutive \xNN / octal escapes in a string
// literal: valid UTF-8 sequences become their code point, every other byte
// 0x80-0xff becomes the lone surrogate U+DC00+byte so the runtime can turn it
// back into that byte when the string is converted to []byte.
export function decodeRawBytes(bytes) {
	const dec = new TextDecoder("utf-8", { fatal: true });
	let out = "";
	for (let i = 0; i < bytes.length; ) {
		const b = bytes[i];
		const n = b < 0x80 ? 1 : b >= 0xf0 ? 4 : b >= 0xe0 ? 3 : b >= 0xc0 ? 2 : 0;
		if (n > 0 && i + n <= bytes.length) {
			try {
				out += dec.decode(Uint8Array.from(bytes.slice(i, i + n)));
				i += n;
				continue;
			} catch {
				// invalid sequence: fall through to the lone-byte case
			}
		}
		out += String.fromCharCode(b < 0x80 ? b : 0xdc00 + b);
		i++;
	}
	return out;
}

// Parses the arguments of `//go:embed` as Go's go/build does: patterns are
// separated by white space, and each is bare, "double-quoted" (Go escapes) or
// `back-quoted`. Returns `{ patterns }` or `{ patterns, error }`.
function parseEmbedPatterns(args) {
	const patterns = [];
	let rest = args.trim();
	const bad = (text) => ({
		patterns,
		error: text
			? `invalid quoted string in //go:embed: ${text}`
			: "invalid quoted string in //go:embed",
	});
	while (rest !== "") {
		let path;
		if (rest[0] === "`") {
			const end = rest.indexOf("`", 1);
			if (end < 0) return bad("");
			path = rest.slice(1, end);
			rest = rest.slice(end + 1);
		} else if (rest[0] === '"') {
			let i = 1;
			while (i < rest.length && rest[i] !== '"') i += rest[i] === "\\" ? 2 : 1;
			if (i >= rest.length) return bad("");
			const quoted = rest.slice(0, i + 1);
			path = unquoteGoString(quoted);
			if (path === null) return bad(quoted);
			rest = rest.slice(i + 1);
		} else {
			const end = rest.search(/\s/);
			path = end < 0 ? rest : rest.slice(0, end);
			rest = end < 0 ? "" : rest.slice(end);
		}
		if (rest !== "" && !/^\s/.test(rest)) return bad(rest);
		patterns.push(path);
		rest = rest.trimStart();
	}
	return { patterns };
}

// One piece of a Go string literal body: an escape (hex byte, \u, \U, octal,
// or a single-character escape) or a run of plain text.
const GO_STRING_PIECE =
	/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([0-7]{3})|([\s\S]))|([^\\]+)/gy;

// The bytes one GO_STRING_PIECE match stands for, or null for an invalid
// escape.
function goStringPieceBytes([, hex, u4, u8, octal, simple, text]) {
	if (text !== undefined) return [...new TextEncoder().encode(text)];
	if (hex !== undefined) return [Number.parseInt(hex, 16)];
	if (octal !== undefined) {
		const v = Number.parseInt(octal, 8);
		return v > 255 ? null : [v];
	}
	if (simple !== undefined) {
		const v = simple === '"' ? 34 : SIMPLE_ESCAPES[simple];
		return v === undefined ? null : [v];
	}
	const cp = Number.parseInt(u4 ?? u8, 16);
	if (cp > 0x10ffff || (cp >= 0xd800 && cp < 0xe000)) return null;
	return [...new TextEncoder().encode(String.fromCodePoint(cp))];
}

// The value of the double-quoted Go string literal `quoted`, or null when it
// has an invalid escape.
function unquoteGoString(quoted) {
	const body = quoted.slice(1, -1);
	const bytes = [];
	GO_STRING_PIECE.lastIndex = 0;
	while (GO_STRING_PIECE.lastIndex < body.length) {
		const m = GO_STRING_PIECE.exec(body);
		const piece = m && goStringPieceBytes(m);
		if (!piece) return null;
		bytes.push(...piece);
	}
	return decodeRawBytes(bytes);
}

// The patterns of a `//go:embed` comment, or the error Go reports for it.
function embedArguments(comment) {
	const args = comment.slice("//go:embed".length);
	if (args.trim() === "")
		return { patterns: [], error: "usage: //go:embed pattern..." };
	return parseEmbedPatterns(args);
}

export class Lexer {
	constructor(source, filename = null) {
		this.src = source;
		this.pos = 0;
		this.line = 1;
		this.col = 1;
		this.tokens = [];
		this.filename = filename;
		this.target = null;
		this.targetDirective = null;
		this.intrinsics = new Map(); // line -> name of a //gofront:intrinsic
		this.natives = new Map(); // line -> name of a //gofront:native
		this.embedDirectives = []; // each //go:embed line comment, see skip()
	}

	// ── Primitives ──────────────────────────────────────────────

	peek(n = 0) {
		return this.src[this.pos + n];
	}

	advance() {
		const ch = this.src[this.pos++];
		if (ch === "\n") {
			this.line++;
			this.col = 1;
		} else {
			this.col++;
		}
		return ch;
	}

	match(ch) {
		if (this.src[this.pos] === ch) {
			this.advance();
			return true;
		}
		return false;
	}

	err(msg) {
		throw new LexError(msg, this.line, this.col, this.filename, this.src);
	}

	// ── Skip whitespace and comments ────────────────────────────

	skip() {
		while (this.pos < this.src.length) {
			const ch = this.peek();
			if (ch === " " || ch === "\t" || ch === "\r") {
				this.advance();
			} else if (ch === "/" && this.peek(1) === "/") {
				const start = this.pos;
				const line = this.line,
					col = this.col;
				while (this.pos < this.src.length && this.peek() !== "\n")
					this.advance();
				const comment = this.src.slice(start, this.pos);
				if (/^\/\/go:embed(?:\s|$)/.test(comment)) {
					const atLineStart = /^[ \t]*$/.test(
						this.src.slice(this.src.lastIndexOf("\n", start - 1) + 1, start),
					);
					// Go accepts a directive only as the first thing on its line;
					// otherwise it is reported and never attached to a declaration.
					this.embedDirectives.push({
						line,
						col,
						...(atLineStart
							? embedArguments(comment)
							: {
									patterns: [],
									error: "misplaced compiler directive",
								}),
						// Tokens before the comment: the parser attaches it to the
						// declaration starting at that token.
						_tok: atLineStart ? this.tokens.length : -1,
					});
				}
				const intrinsic = comment.match(/^\/\/gofront:intrinsic\s+(\S+)/);
				if (intrinsic) this.intrinsics.set(line, intrinsic[1]);
				const native = comment.match(/^\/\/gofront:native\s+(\S+)/);
				if (native) this.natives.set(line, native[1]);
				if (!intrinsic && !native) this.forwardDirectives(line, start);
				const match = comment.match(/^\/\/gofront:target\s+(\S+)/);
				if (match) {
					this.target = match[1];
					this.targetDirective = {
						value: match[1],
						line,
						col,
						beforePackage: this.tokens.length === 0,
					};
				}
			} else if (ch === "/" && this.peek(1) === "*") {
				const startLine = this.line,
					startCol = this.col;
				this.advance();
				this.advance();
				let closed = false;
				while (this.pos < this.src.length) {
					if (this.peek() === "*" && this.peek(1) === "/") {
						this.advance();
						this.advance();
						closed = true;
						break;
					}
					this.advance();
				}
				if (!closed)
					throw new LexError(
						"Unterminated block comment",
						startLine,
						startCol,
						this.filename,
						this.src,
					);
			} else {
				break;
			}
		}
	}

	// ── Literals ─────────────────────────────────────────────────

	readString() {
		const l = this.line,
			c = this.col;
		this.advance(); // opening "
		let start = this.pos;
		let parts = null;
		while (this.pos < this.src.length) {
			const ch = this.src[this.pos];
			if (ch === '"') {
				if (parts === null) {
					const str = this.src.slice(start, this.pos);
					this.advance(); // closing "
					return str;
				}
				parts.push(this.src.slice(start, this.pos));
				this.advance(); // closing "
				return parts.join("");
			}
			if (ch === "\n") this.err("Unterminated string literal");
			if (ch === "\\") {
				if (parts === null) parts = [];
				if (this.pos > start) parts.push(this.src.slice(start, this.pos));
				this.advance(); // skip \
				parts.push(this.readStringEscape());
				start = this.pos;
			} else {
				this.advance();
			}
		}
		throw new LexError("Unterminated string", l, c, this.filename, this.src);
	}

	// The escape after a consumed backslash in a string literal.  \xNN and octal
	// escapes are raw bytes; a run of them is decoded together so "\xc3\xa9" is
	// "é" and "\xff" is one invalid byte (a lone surrogate, see decodeRawBytes).
	readStringEscape() {
		if (!this.isByteEscapeAt(this.pos))
			return String.fromCodePoint(this.readEscape('"'));
		const bytes = [this.readEscape('"')];
		while (this.peek() === "\\" && this.isByteEscapeAt(this.pos + 1)) {
			this.advance();
			bytes.push(this.readEscape('"'));
		}
		return decodeRawBytes(bytes);
	}

	// A doc comment between a directive and its func carries the directive down
	// so the parser still finds it on the line above the func.
	forwardDirectives(line, start) {
		const before = this.src.slice(
			this.src.lastIndexOf("\n", start - 1) + 1,
			start,
		);
		if (!/^[ \t]*$/.test(before)) return;
		for (const map of [this.intrinsics, this.natives])
			if (map.has(line - 1)) map.set(line, map.get(line - 1));
	}

	isByteEscapeAt(i) {
		const n = this.src[i];
		return n === "x" || (n >= "0" && n <= "7");
	}

	// Reads the escape after a consumed backslash and returns its code point.
	// `quote` is the enclosing delimiter: `\'` is valid only in runes and
	// `\"` only in strings. `\xNN` and octal escapes give 0-255 (a code point in
	// rune literals; string literals decode runs of them as UTF-8 bytes).
	readEscape(quote) {
		const l = this.line,
			c = this.col;
		const fail = (msg) => {
			throw new LexError(msg, l, c, this.filename, this.src);
		};
		const esc = this.advance();
		const simple = SIMPLE_ESCAPES[esc];
		if (simple !== undefined) return simple;
		if (esc === quote) return esc.charCodeAt(0);
		if (esc === "x") return this.readEscapeDigits(2, 16, fail);
		if (esc === "u" || esc === "U") {
			const v = this.readEscapeDigits(esc === "u" ? 4 : 8, 16, fail);
			if (v > 0x10ffff || (v >= 0xd800 && v < 0xe000))
				fail("escape is invalid Unicode code point");
			return v;
		}
		if (esc >= "0" && esc <= "7") {
			const v = Number(esc) * 64 + this.readEscapeDigits(2, 8, fail);
			if (v > 255) fail("octal escape value exceeds 255");
			return v;
		}
		return fail(`unknown escape sequence: \\${esc}`);
	}

	readEscapeDigits(n, radix, fail) {
		let v = 0;
		for (let i = 0; i < n; i++) {
			const d = Number.parseInt(this.src[this.pos] ?? "", radix);
			if (Number.isNaN(d)) fail("invalid character in escape sequence");
			v = v * radix + d;
			this.advance();
		}
		return v;
	}

	readRawString() {
		const l = this.line,
			c = this.col;
		this.advance(); // opening `
		const start = this.pos;
		while (this.pos < this.src.length && this.peek() !== "`") this.advance();
		if (this.pos >= this.src.length)
			throw new LexError(
				"Unterminated raw string",
				l,
				c,
				this.filename,
				this.src,
			);
		const raw = this.src.slice(start, this.pos);
		this.advance(); // closing `
		return raw;
	}

	readRuneLiteral() {
		const l = this.line,
			c = this.col;
		this.advance(); // opening '
		let code;
		if (this.peek() === "\\") {
			this.advance();
			code = this.readEscape("'");
		} else if (this.peek() !== "'") {
			code = this.src.codePointAt(this.pos);
			this.advance();
			if (code > 0xffff) this.pos++; // astral: skip the low surrogate
		} else {
			throw new LexError("Empty rune literal", l, c, this.filename, this.src);
		}
		if (this.peek() !== "'")
			throw new LexError(
				"Rune literal must contain exactly one character",
				l,
				c,
				this.filename,
				this.src,
			);
		this.advance(); // closing '
		return String(code);
	}

	// Reads one numeric literal. `n` is its canonical text — the text every
	// consumer reads the same way: JavaScript accepts it, and `Number()` and
	// `BigInt()` read it as Go does. A legacy octal integer (`017`) becomes
	// `0o17`; a leading-zero decimal float or imaginary (`08.5`, `09e2`,
	// `017i`) keeps its zeros stripped (`8.5`, `9e2`, `17`). `raw` is the
	// literal as written, kept for diagnostics. A legacy octal integer
	// containing `8` or `9` (`08`, `0_8`) is Go's invalid-digit error at the
	// digit; a float or imaginary of the same digits is decimal and valid.
	readNumber() {
		const start = this.pos;
		const line = this.line;
		const col = this.col;
		const first = this.advance();
		const n = first;
		let res;
		if (first === "0") {
			const p = this.peek();
			if (p === "b" || p === "B") res = this._readBinaryNumber(n);
			else if (p === "o" || p === "O") res = this._readOctalNumber(n);
			else if (p === "x" || p === "X") res = this._readHexNumber(n);
			else res = this._readDecimalNumber(n, line, col, start);
		} else {
			res = this._readDecimalNumber(n, line, col, start);
		}
		// An imaginary suffix may follow any numeric form (`17i`, `0x1p2i`).
		let isImag = false;
		if (this.src[this.pos] === "i") {
			this.pos++;
			this.col++;
			isImag = true;
		}
		return { ...res, isImag, raw: this.src.slice(start, this.pos) };
	}

	_readBinaryNumber(n) {
		n += this.advance(); // consume b/B
		while (this.pos < this.src.length && /[01_]/.test(this.peek())) {
			const ch = this.advance();
			if (ch !== "_") n += ch;
		}
		return { n, isFloat: false };
	}

	_readOctalNumber(n) {
		n += this.advance(); // consume o/O
		while (this.pos < this.src.length && /[0-7_]/.test(this.peek())) {
			const ch = this.advance();
			if (ch !== "_") n += ch;
		}
		return { n, isFloat: false };
	}

	_readHexFrac() {
		let frac = "";
		this.advance(); // skip the dot
		while (this.pos < this.src.length && /[0-9a-fA-F_]/.test(this.peek())) {
			const ch = this.advance();
			if (ch !== "_") frac += ch;
		}
		return frac;
	}

	_readHexFloatExp(n, frac) {
		this.advance(); // skip p/P
		let exp = "";
		if (this.peek() === "+" || this.peek() === "-") exp += this.advance();
		while (this.pos < this.src.length && /[0-9]/.test(this.peek()))
			exp += this.advance();
		let mantissa = Number(n);
		if (frac) mantissa += Number.parseInt(frac, 16) / 16 ** frac.length;
		return { n: String(mantissa * 2 ** Number(exp)), isFloat: true };
	}

	_readHexNumber(n) {
		n += this.advance(); // consume x/X
		while (this.pos < this.src.length && /[0-9a-fA-F_]/.test(this.peek())) {
			const ch = this.advance();
			if (ch !== "_") n += ch;
		}
		if (this.peek() === "." || this.peek() === "p" || this.peek() === "P") {
			let frac = "";
			if (this.peek() === ".") frac = this._readHexFrac();
			if (this.peek() === "p" || this.peek() === "P")
				return this._readHexFloatExp(n, frac);
		}
		return { n, isFloat: false };
	}

	// The leading "." is already consumed; reads digits and an optional exponent.
	_readLeadingDotFloat() {
		let n = "0.";
		while (this.pos < this.src.length) {
			const c = this.src.charCodeAt(this.pos);
			if (c >= 48 && c <= 57) n += this.advance();
			else if (c === 95) this.advance();
			else break;
		}
		const c = this.src.charCodeAt(this.pos);
		if (c === 101 || c === 69) n = this._readDecimalExponent(n);
		return { n };
	}

	_readDecimalExponent(n) {
		n += this.advance(); // consume e/E
		if (this.peek() === "+" || this.peek() === "-") n += this.advance();
		while (this.pos < this.src.length) {
			const c = this.src.charCodeAt(this.pos);
			if (c >= 48 && c <= 57) {
				n += this.advance();
			} else if (c === 95) {
				this.advance();
			} else {
				break;
			}
		}
		return n;
	}

	_readDecimalNumber(n, line, col, start) {
		let isFloat = false;
		while (this.pos < this.src.length) {
			const c = this.src.charCodeAt(this.pos);
			if (c >= 48 && c <= 57) {
				n += this.advance();
			} else if (c === 95) {
				this.advance(); // skip _
			} else {
				break;
			}
		}
		const intEnd = this.pos;
		if (this.src.charCodeAt(this.pos) === 46) {
			// `1.` is a float literal; `1..` and `1.x` keep the dot separate.
			const next = this.src.charCodeAt(this.pos + 1);
			if (this._dotContinuesNumber(next)) {
				isFloat = true;
				n += this.advance();
				while (this.pos < this.src.length) {
					const c = this.src.charCodeAt(this.pos);
					if (c >= 48 && c <= 57) {
						n += this.advance();
					} else if (c === 95) {
						this.advance(); // skip _
					} else {
						break;
					}
				}
				if (n.endsWith(".")) n += "0";
			}
		}
		if (this.pos < this.src.length) {
			const c = this.src.charCodeAt(this.pos);
			if (c === 101 || c === 69) {
				isFloat = true;
				n = this._readDecimalExponent(n);
			}
		}
		// Go's literal rules (see readNumber).
		return {
			n: this._canonicalDecimal(
				n,
				isFloat,
				this.src[this.pos] === "i",
				line,
				col,
				start,
				intEnd,
			),
			isFloat,
		};
	}

	// The canonical text of a decimal literal, per Go's rules: a `0`-prefixed
	// integer with no dot, exponent or imaginary suffix is legacy octal — `8`
	// or `9` in it is Go's invalid-digit error at the digit, and the rest
	// becomes `0o…` (`0` alone stays `0`). The same digits in a float or
	// imaginary are decimal with the leading zeros stripped (`08.5` → `8.5`,
	// `017i` → `17`).
	_canonicalDecimal(n, isFloat, imag, line, col, start, intEnd) {
		if (n.length <= 1 || n[0] !== "0") return n;
		if (isFloat || imag) return n.replace(/^0+(?=\d)/, "");
		const bad = /[89]/.exec(this.src.slice(start, intEnd));
		if (bad)
			throw new LexError(
				`invalid digit '${bad[0]}' in octal literal`,
				line,
				col + bad.index,
				this.filename,
				this.src,
			);
		return /^0+$/.test(n) ? "0" : `0o${n.slice(1)}`;
	}

	// Whether the "." at the cursor belongs to the decimal literal before it.
	// `next` is the code after the dot: a digit, an exponent (`1.e3`), an
	// imaginary suffix (`1.i`) or anything that cannot start a selector or a
	// range-style `..` makes `1.` a float; `1.x` and `1..` keep the dot apart.
	_dotContinuesNumber(next) {
		if (Number.isNaN(next)) return true;
		if (next >= 48 && next <= 57) return true;
		if (next === 46) return false;
		const after = this.src.charCodeAt(this.pos + 2);
		const identAfter =
			(after >= 97 && after <= 122) ||
			(after >= 65 && after <= 90) ||
			after === 95 ||
			(after >= 48 && after <= 57);
		if (next === 101 || next === 69) {
			return (after >= 48 && after <= 57) || after === 43 || after === 45;
		}
		if (next === 105) return !identAfter;
		return !(
			(next >= 97 && next <= 122) ||
			(next >= 65 && next <= 90) ||
			next === 95 ||
			next > 127
		);
	}

	_startsUnicodeIdent() {
		return (
			this.peek().charCodeAt(0) > 127 &&
			isUnicodeLetter(this.src.codePointAt(this.pos))
		);
	}

	readIdent() {
		const start = this.pos;
		while (this.pos < this.src.length) {
			const code = this.src.charCodeAt(this.pos);
			if (
				(code >= 97 && code <= 122) ||
				(code >= 65 && code <= 90) ||
				(code >= 48 && code <= 57) ||
				code === 95
			) {
				this.pos++;
			} else if (code > 127) {
				const cp = this.src.codePointAt(this.pos);
				if (!isUnicodeLetter(cp) && !isUnicodeDigit(cp)) break;
				this.pos += cp > 0xffff ? 2 : 1;
			} else {
				break;
			}
		}
		this.col += this.pos - start;
		return this.src.slice(start, this.pos);
	}

	// ── Semicolon insertion ──────────────────────────────────────

	shouldSemi() {
		if (!this.tokens.length) return false;
		return SEMI_TRIGGERS.has(this.tokens[this.tokens.length - 1].type);
	}

	push(type, value, line, col) {
		this.tokens.push(new Token(type, value, line, col));
	}

	// ── Main tokenize loop ───────────────────────────────────────

	tokenize() {
		while (this.pos < this.src.length) {
			this.skip();
			if (this.pos >= this.src.length) break;

			const l = this.line,
				c = this.col,
				ch = this.peek();

			// Newline → maybe semicolon
			if (ch === "\n") {
				if (this.shouldSemi()) this.push(T.SEMICOLON, ";", l, c);
				this.advance();
				continue;
			}

			// String literals
			if (ch === '"') {
				this.push(T.STRING, this.readString(), l, c);
				continue;
			}
			if (ch === "`") {
				this.push(T.STRING, this.readRawString(), l, c);
				continue;
			}
			if (ch === "'") {
				this.push(T.INT, this.readRuneLiteral(), l, c);
				this.tokens[this.tokens.length - 1].rune = true;
				continue;
			}

			// Numbers
			if (/[0-9]/.test(ch)) {
				const { n, raw, isFloat, isImag } = this.readNumber();
				this.push(isImag ? T.IMAG : isFloat ? T.FLOAT : T.INT, n, l, c);
				this.tokens[this.tokens.length - 1].raw = raw;
				continue;
			}

			// Identifiers & keywords
			if (/[a-zA-Z_]/.test(ch) || this._startsUnicodeIdent()) {
				const id = this.readIdent();
				this.push(KEYWORDS.has(id) ? id : T.IDENT, id, l, c);
				continue;
			}

			// Operators & punctuation
			this.advance();
			this._readOperator(ch, l, c);
		}

		if (this.shouldSemi()) this.push(T.SEMICOLON, ";", this.line, this.col);
		this.push(T.EOF, "", this.line, this.col);
		this.tokens.target = this.target;
		this.tokens.targetDirective = this.targetDirective;
		this.tokens.intrinsics = this.intrinsics;
		this.tokens.natives = this.natives;
		this.tokens.embedDirectives = this.embedDirectives;
		return this.tokens;
	}
	_readPlusOp(l, c) {
		if (this.match("+")) this.push(T.INC, "++", l, c);
		else if (this.match("=")) this.push(T.PLUS_ASSIGN, "+=", l, c);
		else this.push(T.PLUS, "+", l, c);
	}

	_readMinusOp(l, c) {
		if (this.match("-")) this.push(T.DEC, "--", l, c);
		else if (this.match("=")) this.push(T.MINUS_ASSIGN, "-=", l, c);
		else this.push(T.MINUS, "-", l, c);
	}

	_readLessOp(l, c) {
		if (this.match("<")) {
			if (this.match("=")) this.push(T.LSHIFT_ASSIGN, "<<=", l, c);
			else this.push(T.LSHIFT, "<<", l, c);
		} else if (this.match("=")) this.push(T.LTE, "<=", l, c);
		else this.push(T.LT, "<", l, c);
	}

	_readGreaterOp(l, c) {
		if (this.match(">")) {
			if (this.match("=")) this.push(T.RSHIFT_ASSIGN, ">>=", l, c);
			else this.push(T.RSHIFT, ">>", l, c);
		} else if (this.match("=")) this.push(T.GTE, ">=", l, c);
		else this.push(T.GT, ">", l, c);
	}

	_readAmpOp(l, c) {
		if (this.match("&")) this.push(T.AND, "&&", l, c);
		else if (this.match("^")) {
			if (this.match("=")) this.push(T.AND_NOT_ASSIGN, "&^=", l, c);
			else this.push(T.AND_NOT, "&^", l, c);
		} else if (this.match("=")) this.push(T.AMP_ASSIGN, "&=", l, c);
		else this.push(T.AMP, "&", l, c);
	}

	_readOperator(ch, l, c) {
		const punct = PUNCT_TOKEN[ch];
		if (punct) {
			this.push(punct[0], punct[1], l, c);
			return;
		}

		const assign = ASSIGN_OP[ch];
		if (assign) {
			if (this.match("=")) this.push(assign[0], assign[1], l, c);
			else this.push(assign[2], assign[3], l, c);
			return;
		}

		switch (ch) {
			case "+":
				this._readPlusOp(l, c);
				break;
			case "-":
				this._readMinusOp(l, c);
				break;
			case "<":
				this._readLessOp(l, c);
				break;
			case ">":
				this._readGreaterOp(l, c);
				break;
			case "&":
				this._readAmpOp(l, c);
				break;
			case "|":
				if (this.match("|")) this.push(T.OR, "||", l, c);
				else if (this.match("=")) this.push(T.PIPE_ASSIGN, "|=", l, c);
				else this.push(T.PIPE, "|", l, c);
				break;
			case ".":
				if (/[0-9]/.test(this.peek() ?? "")) {
					const start = this.pos - 1; // the dot is already advanced
					const { n } = this._readLeadingDotFloat();
					let isImag = false;
					if (this.src[this.pos] === "i") {
						this.advance();
						isImag = true;
					}
					this.push(isImag ? T.IMAG : T.FLOAT, n, l, c);
					this.tokens[this.tokens.length - 1].raw = this.src.slice(
						start,
						this.pos,
					);
				} else if (this.peek() === "." && this.peek(1) === ".") {
					this.advance();
					this.advance();
					this.push(T.ELLIPSIS, "...", l, c);
				} else {
					this.push(T.DOT, ".", l, c);
				}
				break;
			default:
				this.err(`Unexpected character: '${ch}'`);
		}
	}
}
