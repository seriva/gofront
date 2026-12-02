// Templ lexer: tokenizes .templ files into a stream of tokens.
//
// A .templ file is a Go-like file where `templ Name(params) { ... }` declarations
// contain HTML bodies instead of Go statements. All other constructs (package,
// import, regular func, var, const, type) are lexed as normal Go.
//
// Token types produced (in addition to the standard Go token types from lexer.js):
//   TEMPL_KW       — the `templ` keyword
//   HTML_OPEN      — <tag attr...> (includes the `>`)
//   HTML_CLOSE     — </tag>
//   HTML_SELF      — <tag .../>
//   HTML_TEXT      — literal text between tags
//   TEMPL_EXPR     — { goExpr } inside HTML (the goExpr tokens are inlined)
//   TEMPL_COMP     — @Call(...) inside HTML
//   TEMPL_CHILDREN — { children... }
//
// The approach: scan the file character-by-character. Outside templ bodies, use
// the existing Lexer class to tokenise Go. Inside templ bodies, scan HTML.

import { Lexer, T, Token } from "./lexer.js";

export const VOID_ELEMENTS = new Set([
	"area",
	"base",
	"br",
	"col",
	"embed",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"param",
	"source",
	"track",
	"wbr",
]);

export const TT = {
	TEMPL_KW: "templ",
	HTML_OPEN: "HTML_OPEN",
	HTML_CLOSE: "HTML_CLOSE",
	HTML_SELF: "HTML_SELF",
	HTML_TEXT: "HTML_TEXT",
	TEMPL_EXPR: "TEMPL_EXPR", // inline Go expression token stream
	TEMPL_COMP: "TEMPL_COMP", // @Component(args) call
	TEMPL_CHILDREN: "TEMPL_CHILDREN",
	TEMPL_IF: "TEMPL_IF",
	TEMPL_ELSE: "TEMPL_ELSE",
	TEMPL_FOR: "TEMPL_FOR",
	TEMPL_SWITCH: "TEMPL_SWITCH", // switch expr {
	TEMPL_CASE: "TEMPL_CASE", // case expr:
	TEMPL_DEFAULT: "TEMPL_DEFAULT", // default:
	TEMPL_END: "TEMPL_END", // closing } of if/for/switch/templ body
	CSS_KW: "css",
	CSS_BODY: "CSS_BODY",
};

// Marks the whitespace between two HTML nodes while a body is lexed: " " for
// a same-line run, "\n" for one holding a newline. `_resolveGaps` turns each
// marker into a space or drops it, so none leaves the lexer.
const GAP = "HTML_GAP";

// Inline content that a same-line space may separate.
const INLINE_CONTENT = new Set([
	TT.HTML_TEXT,
	TT.TEMPL_EXPR,
	TT.TEMPL_COMP,
	TT.TEMPL_CHILDREN,
	TT.HTML_SELF,
]);

const BLOCK_START = new Set([TT.TEMPL_IF, TT.TEMPL_FOR, TT.TEMPL_SWITCH]);
const BLOCK_END = new Set([T.RBRACE, TT.TEMPL_END]);

const isSpaceGap = (tok) => tok.type === GAP && tok.value === " ";

// An HTML tag at the start of a string: `</`, or `<name` followed by `>`, `/`
// or an attribute name. A Go comparison such as `i<n;` or `n<a {` is not one.
const HTML_TAG_START = /^<(?:\/|[A-Za-z][\w-]*(?:[/>]|\s+[A-Za-z_:@]))/;

const isWs = (c) => c === " " || c === "\t" || c === "\r" || c === "\n";

// Opening and closing tags of non-void elements: a space is kept or dropped
// by the content beyond them, so `a <b>c</b>`, `a<b> c</b>` and `<b>a </b>c`
// all keep it.
function isTagEdge(tok) {
	if (tok.type === TT.HTML_CLOSE) return true;
	return tok.type === TT.HTML_OPEN && !VOID_ELEMENTS.has(tok.value.tag);
}

// True when tok is inline content on the given side of a space. A control
// block counts as content seen from outside it: its first token on the right
// of the space, its closing brace on the left. Inside the block its braces
// bound the body, like the start and end of a line.
function isInlineSide(tok, right) {
	if (!tok) return false;
	// An HTML_OPEN left here is a void element: other tags are looked through.
	if (INLINE_CONTENT.has(tok.type) || tok.type === TT.HTML_OPEN) return true;
	return (right ? BLOCK_START : BLOCK_END).has(tok.type);
}

const isSeeThrough = (tok) => isTagEdge(tok) || isSpaceGap(tok);

// True when the gap at toks[i] becomes a space: it is on one line and inline
// content lies on both sides of it, looking through tags and other same-line
// gaps. Of the gaps between the same two pieces of content only the first is
// kept. A newline gap is formatting.
function keepsGap(toks, i) {
	if (!isSpaceGap(toks[i])) return false;
	let j = i - 1;
	while (j >= 0 && isSeeThrough(toks[j]) && !toks[j].keep) j--;
	let k = i + 1;
	while (k < toks.length && isSeeThrough(toks[k])) k++;
	toks[i].keep =
		toks[j]?.type !== GAP &&
		isInlineSide(toks[j], false) &&
		isInlineSide(toks[k], true);
	return toks[i].keep;
}

// Put the space of the kept gap at toks[i] on the text before it, else on the
// text after it, else in a text token of its own.
function placeSpace(out, toks, i) {
	const prev = out.at(-1);
	const next = toks[i + 1];
	if (prev.type === TT.HTML_TEXT) prev.value += " ";
	else if (next.type === TT.HTML_TEXT) next.value = ` ${next.value}`;
	else out.push(new Token(TT.HTML_TEXT, " ", toks[i].line, toks[i].col));
}

// Describes a parsed HTML attribute
// { kind: "static", name, value } | { kind: "expr", name, tokens } | { kind: "bool", name }

export class TemplLexer {
	constructor(source, filename = "<templ>") {
		this.src = source;
		this.pos = 0;
		this.line = 1;
		this.col = 1;
		this.filename = filename;
		this.tokens = [];
		// The switch case body being lexed at its own level (`{ depth }` counts
		// its open elements), or null inside any other block.
		this.caseBody = null;
	}

	// ── Character primitives ────────────────────────────────────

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

	eof() {
		return this.pos >= this.src.length;
	}

	skipWhitespace() {
		while (!this.eof() && /[ \t\r\n]/.test(this.peek())) this.advance();
	}

	skipLineComment() {
		while (!this.eof() && this.peek() !== "\n") this.advance();
	}

	skipBlockComment() {
		while (!this.eof()) {
			if (this.peek() === "*" && this.peek(1) === "/") {
				this.advance();
				this.advance();
				return;
			}
			this.advance();
		}
		this.err("unterminated block comment");
	}

	err(msg) {
		throw new Error(`${this.filename}:${this.line}:${this.col}: ${msg}`);
	}

	// ── Main tokenise entry point ────────────────────────────────

	tokenize() {
		// Scan the entire file. We identify `templ Name(params) {` blocks
		// and handle their bodies in HTML mode; everything else is Go.
		while (!this.eof()) {
			this.skipWhitespace();
			if (this.eof()) break;

			// Skip Go-style comments
			if (this.peek() === "/" && this.peek(1) === "/") {
				this.skipLineComment();
				continue;
			}
			if (this.peek() === "/" && this.peek(1) === "*") {
				this.advance();
				this.advance();
				this.skipBlockComment();
				continue;
			}

			// Detect `templ` or `css` keyword at identifier boundaries
			if (this._matchKeyword("templ")) {
				this.tokens.push(new Token(TT.TEMPL_KW, "templ", this.line, this.col));
				this._lexBlockDecl("templ");
				continue;
			}
			if (this._matchKeyword("css")) {
				this.tokens.push(new Token(TT.CSS_KW, "css", this.line, this.col));
				this._lexBlockDecl("css");
				continue;
			}

			// Everything else: scan to end of top-level declaration using the
			// raw Go lexer, accumulating tokens until the next `templ` keyword
			// or EOF.
			this._lexGoChunk();
		}

		this._resolveGaps();
		this.tokens.push(new Token(T.EOF, "", this.line, this.col));
		return this.tokens;
	}

	// ── Go chunk lexing ──────────────────────────────────────────

	// Scan ahead to find the next `templ ` or `css ` keyword at top level (not inside
	// braces/parens/strings/comments). Collect all source text up to that
	// point, lex it as normal Go, and append the tokens.
	_lexGoChunk() {
		const start = this.pos;
		let depth = 0; // brace depth

		while (!this.eof()) {
			// Check for `templ` or `css` keyword at top level (depth === 0)
			if (
				depth === 0 &&
				(this._peekKeyword("templ") || this._peekKeyword("css"))
			)
				break;

			const ch = this.peek();

			// Strings (raw or interpreted)
			if (ch === '"' || ch === "'") {
				this._skipGoString(ch);
				continue;
			}
			if (ch === "`") {
				this._skipRawString();
				continue;
			}

			// Comments
			if (ch === "/" && this.peek(1) === "/") {
				this.skipLineComment();
				continue;
			}
			if (ch === "/" && this.peek(1) === "*") {
				this.advance();
				this.advance();
				this.skipBlockComment();
				continue;
			}

			if (ch === "{") depth++;
			else if (ch === "}") {
				if (depth === 0) break; // should not happen at top level, stop
				depth--;
			}
			this.advance();
		}

		if (this.pos === start) {
			// Nothing to lex; skip one char to avoid infinite loop
			this.advance();
			return;
		}

		const chunk = this.src.slice(start, this.pos);
		for (const t of this._goTokens(chunk, start)) this.tokens.push(t);
	}

	// ── Templ / CSS declaration lexing ───────────────────────────

	// Called right after consuming `templ` or `css` keyword.
	// Lexes: Name(params) { <body> }
	_lexBlockDecl(kw) {
		this.skipWhitespace();

		const name = this._readWord();
		if (!name) {
			this.err(
				`expected ${kw === "templ" ? "component name" : "name"} after '${kw}'`,
			);
		}
		this.tokens.push(new Token(T.IDENT, name, this.line, this.col));

		this.skipWhitespace();

		// Parameter list ( ... ) — lex as Go
		if (this.peek() !== "(") this.err(`expected '(' after ${kw} name`);
		const paramStart = this.pos;
		this._skipBalanced("(", ")");
		const paramSrc = this.src.slice(paramStart, this.pos);
		for (const t of this._goTokens(paramSrc, paramStart)) this.tokens.push(t);

		this.skipWhitespace();

		// Opening { of body
		if (this.peek() !== "{") this.err(`expected '{' after ${kw} params`);
		this.advance(); // consume {
		this.tokens.push(new Token(T.LBRACE, "{", this.line, this.col));

		if (kw === "templ") this._lexHtmlBody(1);
		else this._lexCssBody();
	}

	_skipCssString(quote) {
		this.advance(); // consume opening quote
		while (!this.eof()) {
			const ch = this.peek();
			if (ch === "\\") {
				this.advance();
				if (!this.eof()) this.advance();
				continue;
			}
			if (ch === quote) {
				this.advance();
				return;
			}
			if (ch === "\n") {
				this.err("unterminated string in css block");
			}
			this.advance();
		}
		this.err("unterminated string in css block");
	}

	_lexCssBody() {
		const start = this.pos;
		let depth = 1;
		while (!this.eof()) {
			const ch = this.peek();
			// Skip CSS comments /* ... */
			if (ch === "/" && this.peek(1) === "*") {
				this.advance();
				this.advance();
				this.skipBlockComment();
				continue;
			}
			// Skip strings
			if (ch === '"' || ch === "'") {
				this._skipCssString(ch);
				continue;
			}
			if (ch === "{") {
				depth++;
				this.advance();
			} else if (ch === "}") {
				depth--;
				if (depth === 0) {
					const cssText = this.src.slice(start, this.pos);
					this.tokens.push(
						new Token(TT.CSS_BODY, cssText, this.line, this.col),
					);
					this.advance(); // consume closing }
					this.tokens.push(new Token(T.RBRACE, "}", this.line, this.col));
					return;
				}
				this.advance();
			} else {
				this.advance();
			}
		}
		this.err("unclosed css block");
	}

	// Lex the HTML body of a templ declaration.
	// depth: current brace depth (starts at 1 for the opening { of templ)
	_lexHtmlBody(depth) {
		// A block inside a case body is not at the switch's level: `case` and
		// `default` in it are text.
		const caseBody = this.caseBody;
		this.caseBody = null;
		try {
			this._lexHtmlBodyNodes(depth);
		} finally {
			this.caseBody = caseBody;
		}
	}

	_lexHtmlBodyNodes(depth) {
		while (!this.eof()) {
			this._lexGap();
			if (this.eof()) break;

			const ch = this.peek();

			// Closing brace: if depth becomes 0, we're done
			if (ch === "}") {
				if (depth === 1) {
					this.advance(); // consume }
					this.tokens.push(new Token(T.RBRACE, "}", this.line, this.col));
					return;
				}
				// depth > 1 should not happen at the top of a templ body; treat as end
				this.advance();
				this.tokens.push(new Token(TT.TEMPL_END, "}", this.line, this.col));
				return;
			}

			this._lexHtmlNode();
		}
	}

	// Lex HTML nodes for a switch-case body until case/default/} without consuming
	// the terminator (the caller handles it).
	_lexCaseBody() {
		const caseBody = this.caseBody;
		const body = { depth: 0 };
		this.caseBody = body;
		try {
			this._lexCaseBodyNodes(body);
		} finally {
			this.caseBody = caseBody;
		}
	}

	_lexCaseBodyNodes(body) {
		while (!this.eof()) {
			this._lexGap();
			if (this.eof()) break;
			const ch = this.peek();
			if (ch === "}") break;
			if (this._atCaseHeader("case") || this._atCaseHeader("default")) break;
			const from = this.tokens.length;
			this._lexHtmlNode();
			// Elements open across nodes: track how deep the body is in them.
			for (let i = from; i < this.tokens.length; i++) {
				const tok = this.tokens[i];
				if (tok.type === TT.HTML_CLOSE) body.depth--;
				else if (tok.type === TT.HTML_OPEN && !VOID_ELEMENTS.has(tok.value.tag))
					body.depth++;
			}
		}
	}

	// Skip the whitespace before the next HTML node, leaving a gap marker.
	_lexGap() {
		const { pos, line, col } = this;
		while (!this.eof() && isWs(this.peek())) this.advance();
		if (this.pos > pos)
			this.tokens.push(
				new Token(GAP, this.line > line ? "\n" : " ", line, col),
			);
	}

	// Replace each gap marker with a space (`keepsGap`) or drop it.
	_resolveGaps() {
		const toks = this.tokens;
		const out = [];
		for (let i = 0; i < toks.length; i++) {
			if (toks[i].type !== GAP) out.push(toks[i]);
			else if (keepsGap(toks, i)) placeSpace(out, toks, i);
		}
		this.tokens = out;
	}

	// Lex a single HTML node at the current position.
	_lexHtmlNode() {
		const ch = this.peek();

		// HTML comment <!-- ... -->
		// It emits no token; one spanning lines breaks the line like a newline.
		if (ch === "<" && this.src.startsWith("<!--", this.pos)) {
			const { line, col } = this;
			this._skipHtmlComment();
			if (this.line > line) this.tokens.push(new Token(GAP, "\n", line, col));
			return;
		}
		// Closing tag </tag>
		if (ch === "<" && this.peek(1) === "/") {
			this._lexHtmlCloseTag();
			return;
		}
		// Opening tag <tag ...> or <tag .../>
		if (ch === "<") {
			this._lexHtmlOpenTag();
			return;
		}
		// @Component(args) call
		if (ch === "@") {
			this._lexTemplComponent();
			return;
		}
		// { children... } or { goExpr }
		if (ch === "{") {
			this._lexBraceExprOrControl();
			return;
		}
		// Control flow keywords
		if (this._atBlockKeyword("if")) {
			this._lexTemplIf();
			return;
		}
		if (this._atBlockKeyword("for")) {
			this._lexTemplFor();
			return;
		}
		if (this._atBlockKeyword("switch")) {
			this._lexTemplSwitch();
			return;
		}
		// Plain text content
		this._lexHtmlText();
	}

	// ── HTML element lexing ───────────────────────────────────────

	_lexHtmlOpenTag() {
		const line = this.line;
		const col = this.col;
		this.advance(); // consume <
		this.skipWhitespace();

		// Tag name
		const tagName = this._readHtmlName();
		if (!tagName) this.err("expected tag name");

		const attrs = [];
		let selfClose = false;

		// Attributes
		while (!this.eof()) {
			this.skipWhitespace();
			const c = this.peek();

			if (c === "/" && this.peek(1) === ">") {
				this.advance();
				this.advance(); // />
				selfClose = true;
				break;
			}
			if (c === ">") {
				this.advance(); // >
				break;
			}

			// Attribute name
			const attrName = this._readHtmlAttrName();
			if (!attrName) break;

			this.skipWhitespace();

			// Conditional boolean attribute: name?={expr}
			if (this.peek() === "?" && this.peek(1) === "=") {
				this.advance();
				this.advance(); // ?=
				this.skipWhitespace();
				if (this.peek() !== "{") this.err("expected '{' after ?=");
				const exprTokens = this._readGoExprInBraces();
				attrs.push({ kind: "cond-bool", name: attrName, tokens: exprTokens });
				continue;
			}

			if (this.peek() !== "=") {
				// Boolean attribute: no value
				attrs.push({ kind: "bool", name: attrName });
				continue;
			}
			this.advance(); // =
			this.skipWhitespace();

			if (this.peek() === "{") {
				// Expression attribute: name={ goExpr }
				const exprTokens = this._readGoExprInBraces();
				attrs.push({ kind: "expr", name: attrName, tokens: exprTokens });
			} else if (this.peek() === '"') {
				// Static string attribute (or ref capture)
				const value = this._readQuotedString();
				if (attrName === "ref") {
					// ref="fieldName" — element reference capture, not a DOM attribute
					attrs.push({ kind: "ref", value });
				} else {
					attrs.push({ kind: "static", name: attrName, value });
				}
			} else {
				// Unquoted attribute value
				let val = "";
				while (!this.eof() && !/[\s>]/.test(this.peek())) val += this.advance();
				attrs.push({ kind: "static", name: attrName, value: val });
			}
		}

		const kind = selfClose ? TT.HTML_SELF : TT.HTML_OPEN;
		this.tokens.push(new Token(kind, { tag: tagName, attrs }, line, col));
		if (!selfClose) this._lexRawBody(tagName);
	}

	// `<style>` and `<script>` hold CSS and JS, not templ: lex the body as one
	// text token up to the matching closing tag.
	_lexRawBody(tagName) {
		const tag = tagName.toLowerCase();
		if (tag !== "style" && tag !== "script") return;
		const m = new RegExp(`</${tag}\\s*>`, "i");
		const rest = this.src.slice(this.pos);
		const found = m.exec(rest);
		if (!found) return;
		const { line, col } = this;
		const text = rest.slice(0, found.index);
		for (let i = 0; i < text.length; i++) this.advance();
		if (text.trim()) this.tokens.push(new Token(TT.HTML_TEXT, text, line, col));
	}

	_lexHtmlCloseTag() {
		const line = this.line;
		this.advance(); // <
		this.advance(); // /
		this.skipWhitespace();
		const tagName = this._readHtmlName();
		this.skipWhitespace();
		if (this.peek() === ">") this.advance();
		this.tokens.push(new Token(TT.HTML_CLOSE, tagName, line, this.col));
	}

	_skipHtmlComment() {
		// <!-- ... -->
		this.pos += 4; // <!--
		while (!this.eof()) {
			if (this.src.startsWith("-->", this.pos)) {
				this.pos += 3;
				return;
			}
			if (this.peek() === "\n") {
				this.line++;
				this.col = 1;
			} else {
				this.col++;
			}
			this.pos++;
		}
	}

	// ── Expression / control flow inside HTML ─────────────────────

	_lexBraceExprOrControl() {
		// { name... }      →  TEMPL_CHILDREN
		// { goExpr }       →  TEMPL_EXPR
		const saveLine = this.line;
		const saveCol = this.col;

		this.advance(); // {
		this.skipWhitespace();

		// `{ name... }` mounts a variadic slot; the token holds the name.
		const slot = /^([A-Za-z_]\w*)\.\.\.\s*\}/.exec(this.src.slice(this.pos));
		if (slot) {
			const { line, col } = this;
			for (let i = 0; i < slot[0].length; i++) this.advance();
			this.tokens.push(new Token(TT.TEMPL_CHILDREN, slot[1], line, col));
			return;
		}

		// Otherwise lex the Go expression inside the braces
		const exprTokens = this._readGoExprTokensUntilClose();
		this.tokens.push(new Token(TT.TEMPL_EXPR, exprTokens, saveLine, saveCol));
	}

	_lexTemplComponent() {
		const line = this.line;
		const col = this.col;
		this.advance(); // @

		// Read the call expression (Go tokens until end of balanced parens)
		const nameStart = this.pos;
		while (!this.eof() && /[\w.]/.test(this.peek())) this.advance();
		const name = this.src.slice(nameStart, this.pos);
		if (!name) this.err("expected component name after @");

		this.skipWhitespace();
		if (this.peek() !== "(") this.err("expected '(' after @component name");

		const argsStart = this.pos;
		this._skipBalanced("(", ")");
		const argsSrc = name + this.src.slice(argsStart, this.pos);

		const callTokens = this._goTokens(argsSrc, nameStart);
		this.tokens.push(new Token(TT.TEMPL_COMP, callTokens, line, col));
	}

	_lexTemplIf() {
		const line = this.line;
		const condTokens = this._lexGoExprBeforeBrace();
		this.tokens.push(new Token(TT.TEMPL_IF, condTokens, line, this.col));
		this._lexHtmlBody(1);

		// Check for else; without one, the whitespace is left for the next gap.
		const end = { pos: this.pos, line: this.line, col: this.col };
		this.skipWhitespace();
		if (!this._peekKeyword("else")) {
			Object.assign(this, end);
			return;
		}
		this._readWord(); // consume `else`
		this.skipWhitespace();
		this.tokens.push(new Token(TT.TEMPL_ELSE, null, this.line, this.col));
		if (this._peekKeyword("if")) {
			// else if
			this._lexTemplIf();
		} else {
			// else block
			if (this.peek() !== "{") this.err("expected '{' after else");
			this.advance(); // {
			this._lexHtmlBody(1);
		}
	}

	_lexTemplFor() {
		const line = this.line;
		const stmtTokens = this._lexGoExprBeforeBrace();
		this.tokens.push(new Token(TT.TEMPL_FOR, stmtTokens, line, this.col));
		this._lexHtmlBody(1);
	}

	_lexTemplSwitch() {
		const line = this.line;
		this._readWord(); // consume "switch"
		this.skipWhitespace();
		const exprTokens = this._lexGoExprBeforeBrace();
		this.tokens.push(new Token(TT.TEMPL_SWITCH, exprTokens, line, this.col));

		// Lex case/default entries until the closing }
		while (!this.eof()) {
			this.skipWhitespace();
			if (this.eof()) break;

			if (this.peek() === "}") {
				this.advance(); // consume }
				this.tokens.push(new Token(TT.TEMPL_END, "}", this.line, this.col));
				return;
			}

			if (this._peekKeyword("case")) {
				const caseLine = this.line;
				this._readWord(); // consume "case"
				this.skipWhitespace();
				// Read case expression up to ":"
				const caseExprStart = this.pos;
				// Skip to the colon at bracket depth 0, handling string literals
				// and comments
				let depth = 0;
				while (!this.eof() && !(this.peek() === ":" && depth === 0)) {
					const c = this.peek();
					if (c === '"' || c === "'") {
						this._skipGoString(c);
					} else if (c === "`") {
						this._skipRawString();
					} else if (c === "/" && this.peek(1) === "*") {
						this.advance();
						this.advance();
						this.skipBlockComment();
					} else if (c === "/" && this.peek(1) === "/") {
						while (!this.eof() && this.peek() !== "\n") this.advance();
					} else {
						if (c === "(" || c === "[" || c === "{") depth++;
						else if (c === ")" || c === "]" || c === "}") depth--;
						this.advance();
					}
				}
				const caseExprSrc = this.src.slice(caseExprStart, this.pos).trimEnd();
				if (this.peek() === ":") this.advance(); // :
				const caseTokens = this._goTokens(caseExprSrc, caseExprStart);
				this.tokens.push(
					new Token(TT.TEMPL_CASE, caseTokens, caseLine, this.col),
				);
				this._lexCaseBody();
			} else if (this._peekKeyword("default")) {
				const defaultLine = this.line;
				this._readWord(); // consume "default"
				this.skipWhitespace();
				if (this.peek() === ":") this.advance(); // :
				this.tokens.push(
					new Token(TT.TEMPL_DEFAULT, null, defaultLine, this.col),
				);
				this._lexCaseBody();
			} else {
				// Unexpected token inside switch body — skip to avoid infinite loop
				this.advance();
			}
		}
	}

	// ── HTML text content ─────────────────────────────────────────

	// Lex text up to its last non-space character; the whitespace after it is
	// left for the next gap. Only ASCII whitespace counts, so a non-breaking
	// space stays in the text.
	_lexHtmlText() {
		const start = this.pos;
		const line = this.line;
		let end = { pos: this.pos, line: this.line, col: this.col };
		while (!this.eof()) {
			const c = this.peek();
			if (c === "<" || c === "{" || c === "@" || c === "}") break;
			// A control-flow keyword ends the text only when it opens a block.
			// `case` and `default` end it only as a case header of the
			// enclosing switch, at the switch's own level.
			if (this.pos > start && this._atTextKeyword(c, start)) break;
			this.advance();
			if (!isWs(c)) end = { pos: this.pos, line: this.line, col: this.col };
		}
		Object.assign(this, end);
		const text = this.src.slice(start, this.pos);
		if (text) this.tokens.push(new Token(TT.HTML_TEXT, text, line, this.col));
	}

	// ── Helpers ───────────────────────────────────────────────────

	// Lexes `src`, which starts at offset `offset` of the templ source, so the
	// tokens carry their position in the .templ file.
	_goTokens(src, offset) {
		const before = this.src.slice(0, offset);
		const lineShift = before.split("\n").length - 1;
		const colShift = offset - (before.lastIndexOf("\n") + 1);
		const tokens = new Lexer(src, this.filename)
			.tokenize()
			.filter((t) => t.type !== T.EOF);
		for (const t of tokens) {
			if (t.line === 1) t.col += colShift;
			t.line += lineShift;
		}
		return tokens;
	}

	// Consume text up to the opening `{`, advance past it, and return Go tokens.
	_lexGoExprBeforeBrace() {
		const start = this.pos;
		this._skipToOpenBrace();
		const src = this.src.slice(start, this.pos).trimEnd();
		this.advance(); // consume {
		return src ? this._goTokens(src, start) : [];
	}

	// Read Go expression tokens until the closing }
	_readGoExprInBraces() {
		this.advance(); // {
		return this._readGoExprTokensUntilClose();
	}

	_readGoExprTokensUntilClose() {
		const start = this.pos;
		let depth = 1;
		while (!this.eof() && depth > 0) {
			const c = this.peek();
			if (c === "{") depth++;
			else if (c === "}") {
				depth--;
				if (depth === 0) break;
			} else if (c === '"' || c === "'") {
				this._skipGoString(c);
				continue;
			} else if (c === "`") {
				this._skipRawString();
				continue;
			}
			this.advance();
		}
		const raw = this.src.slice(start, this.pos);
		const exprSrc = raw.trim();
		if (this.peek() === "}") this.advance(); // consume }
		if (!exprSrc) return [];
		return this._goTokens(exprSrc, start + raw.length - raw.trimStart().length);
	}

	_readHtmlName() {
		const start = this.pos;
		while (!this.eof() && /[a-zA-Z0-9_-]/.test(this.peek())) this.advance();
		return this.src.slice(start, this.pos);
	}

	_readHtmlAttrName() {
		const start = this.pos;
		while (!this.eof() && /[a-zA-Z0-9_:.-]/.test(this.peek())) this.advance();
		return this.src.slice(start, this.pos);
	}

	_readQuotedString() {
		this.advance(); // opening "
		let s = "";
		while (!this.eof() && this.peek() !== '"') {
			if (this.peek() === "\\") {
				this.advance();
				s += this.advance();
			} else s += this.advance();
		}
		if (this.peek() === '"') this.advance();
		return s;
	}

	_readWord() {
		const start = this.pos;
		while (!this.eof() && /\w/.test(this.peek())) this.advance();
		return this.src.slice(start, this.pos);
	}

	// True when the `{` at the current position opens a composite literal of a
	// slice, array or map type (`[]int{1}`, `map[string]int{}`) rather than a
	// body. Go allows these in a header without parentheses; a literal of a
	// bare type name is not (`T{}` needs them), so it still ends the header.
	_atCompositeLiteral(start) {
		const before = this.src.slice(start, this.pos);
		return /(?:^|[^\w\])])(?:map)?\[[^\]]*\][\w.*[\]]*$/.test(before);
	}

	// `{` right after the `struct` or `interface` keyword: a type literal's body.
	_atTypeBrace(start) {
		const before = this.src.slice(start, this.pos);
		return /(?:^|[^\w])(?:struct|interface)\s*$/.test(before);
	}

	// `{` that opens a composite literal: after `[]T`, `map[K]V` or right after
	// a `struct{...}` / `interface{...}` type ending at `typeEnd`.
	_atLiteralBrace(start, typeEnd) {
		if (typeEnd >= 0 && /^\s*$/.test(this.src.slice(typeEnd, this.pos)))
			return true;
		return this._atCompositeLiteral(start);
	}

	_skipToOpenBrace() {
		// Skip text until we hit an unbalanced {, tracking parens/brackets
		const start = this.pos;
		let paren = 0,
			bracket = 0;
		// End of the last `struct{...}` / `interface{...}` type literal: a `{`
		// right after it opens a composite literal, never the body.
		let typeEnd = -1;
		while (!this.eof()) {
			const c = this.peek();
			if (c === "(") paren++;
			else if (c === ")") paren--;
			else if (c === "[") bracket++;
			else if (c === "]") bracket--;
			else if (c === "{" && paren === 0 && bracket === 0) {
				const isTypeBrace = this._atTypeBrace(start);
				if (!isTypeBrace && !this._atLiteralBrace(start, typeEnd)) return;
				this._skipBalanced("{", "}");
				typeEnd = isTypeBrace ? this.pos : -1;
				continue;
			} else if (c === '"' || c === "'") {
				this._skipGoString(c);
				continue;
			} else if (c === "`") {
				this._skipRawString();
				continue;
			}
			this.advance();
		}
	}

	_skipBalanced(open, close) {
		let depth = 0;
		while (!this.eof()) {
			const c = this.peek();
			if (c === '"' || c === "'") {
				this._skipGoString(c);
				continue;
			}
			if (c === "`") {
				this._skipRawString();
				continue;
			}
			if (c === open) depth++;
			else if (c === close) {
				depth--;
				if (depth === 0) {
					this.advance();
					return;
				}
			}
			this.advance();
		}
	}

	_skipGoString(quote) {
		this.advance(); // opening quote
		while (!this.eof()) {
			const c = this.peek();
			if (c === "\\") {
				this.advance();
				this.advance();
				continue;
			}
			if (c === quote) {
				this.advance();
				return;
			}
			this.advance();
		}
	}

	_skipRawString() {
		this.advance(); // `
		while (!this.eof() && this.peek() !== "`") this.advance();
		if (!this.eof()) this.advance();
	}

	// True when the text being lexed from `start` ends here, before a keyword
	// that opens a block or a case header. `c` is the current character.
	_atTextKeyword(c, start) {
		if (c === "c") return this._atCaseHeader("case");
		if (c === "d") return this._atCaseHeader("default");
		const word = { i: "if", f: "for", s: "switch" }[c];
		if (!word) return false;
		// Text before the keyword on its line makes it a block only when it
		// reads as one (see _atBlockKeyword).
		let i = this.pos - 1;
		while (i >= start && " \t\r".includes(this.src[i])) i--;
		return this._atBlockKeyword(word, this.src[i] !== "\n");
	}

	// True when `word` opens a control block: a word of its own (never the end
	// of `motif`) followed by a `{` later on the same line, outside strings.
	// Without that brace it is plain text, as in `what if you want`.
	// After text on the same line (`afterText`) the keyword is also text when
	// an HTML tag comes before the `{` (`what if <b>{ x }</b>`) or when the
	// `{` follows it directly and opens an expression (`wait for { x }`).
	_atBlockKeyword(word, afterText = false) {
		if (!this._atWord(word)) return false;
		const src = this.src;
		let quote = "";
		for (let j = this.pos + word.length; j < src.length; j++) {
			const c = src[j];
			if (c === "\n") return false;
			if (quote) {
				if (c === "\\" && quote !== "`") j++;
				else if (c === quote) quote = "";
			} else if (c === '"' || c === "'" || c === "`") quote = c;
			else if (
				c === "<" &&
				afterText &&
				HTML_TAG_START.test(src.slice(j, j + 64))
			)
				return false;
			else if (c === "{") {
				if (!afterText || src.slice(this.pos + word.length, j).trim())
					return true;
				return /^[ \t]*(?:[\r\n<@}]|$|(?:case|default)\b)/.test(
					src.slice(j + 1, src.indexOf("\n", j) + 1 || undefined),
				);
			}
		}
		return false;
	}

	// True at a `case …:` or `default:` header of the switch whose case body
	// is being lexed, at that body's own level (not inside an element or a
	// nested block). A `case` without a `:` later on its line, or `default`
	// not followed by `:`, is text.
	_atCaseHeader(word) {
		if (!this.caseBody || this.caseBody.depth > 0) return false;
		if (!this._atWord(word)) return false;
		const from = this.pos + word.length;
		const nl = this.src.indexOf("\n", from);
		const rest = this.src.slice(from, nl < 0 ? undefined : nl);
		return word === "default" ? /^[ \t]*:/.test(rest) : rest.includes(":");
	}

	// `word` at the current position as a word of its own.
	_atWord(word) {
		if (!this._peekKeyword(word)) return false;
		return !(this.pos > 0 && /\w/.test(this.src[this.pos - 1]));
	}

	// Returns true if src[pos..] starts with `word` followed by a non-word char
	_peekKeyword(word) {
		if (!this.src.startsWith(word, this.pos)) return false;
		const after = this.src[this.pos + word.length];
		return !after || /\W/.test(after);
	}

	// Consume a keyword word
	_matchKeyword(word) {
		if (!this._peekKeyword(word)) return false;
		for (let i = 0; i < word.length; i++) this.advance();
		return true;
	}
}
