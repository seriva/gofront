// Decides whether the `[` after a type name in a `type` declaration opens a
// type-parameter list or an array length, following go/parser
// (`parseGenericType`, `extractName`, `isTypeElem`).
//
// Go reads `[name …` as an expression x.  A lone name followed by `]` is an
// array length (`[N]`); a name followed by something that cannot continue an
// expression (`[T any`, `[T ~int`, `[T, U`, `[T []int`) starts parameters.
// Otherwise x must split into a name and a type element:
//   name * Y     when Y is a type element      `[T *[]int]`
//   name (Y)     when Y is a type element      `[T ([]int)]`
//   lhs | Y      when lhs splits; a type element in Y, or a `,` after x,
//                lets the name split off without one (`[T (int) | ~string]`)
// A type element is `~X`, a type literal (`[]int`, `map`, `struct`, `func`,
// `interface`, `chan`), a parenthesized one, or a binary expression holding
// one.  `*X`, calls, conversions and composite literals are not, so
// `[N * M]`, `[N | (M)]` and `[T (int) | *[]int]` stay array lengths.

import { T } from "../lexer/tokens.js";

// Binary operator precedence, as go/token's `Precedence`.
const PRECEDENCE = new Map([
	[T.OR, 1],
	[T.AND, 2],
	[T.EQ, 3],
	[T.NEQ, 3],
	[T.LT, 3],
	[T.LTE, 3],
	[T.GT, 3],
	[T.GTE, 3],
	[T.PLUS, 4],
	[T.MINUS, 4],
	[T.PIPE, 4],
	[T.CARET, 4],
	[T.STAR, 5],
	[T.SLASH, 5],
	[T.PERCENT, 5],
	[T.LSHIFT, 5],
	[T.RSHIFT, 5],
	[T.AMP, 5],
	[T.AND_NOT, 5],
]);
const UNARY = new Set([T.PLUS, T.MINUS, T.NOT, T.CARET, T.AMP, T.STAR]);
const TYPE_LITERAL_START = new Set([
	T.LBRACKET,
	T.MAP,
	T.STRUCT,
	T.INTERFACE,
	T.FUNC,
	T.CHAN,
]);
const TYPE_START = new Set([...TYPE_LITERAL_START, T.IDENT, T.STAR, T.LPAREN]);
const GROUP_OPEN = new Set([T.LPAREN, T.LBRACKET, T.LBRACE]);
const GROUP_CLOSE = new Set([T.RPAREN, T.RBRACKET, T.RBRACE]);
// Tokens an operand never starts with; left for the caller to stop at.
const STOP = new Set([...GROUP_CLOSE, T.COMMA, T.SEMICOLON, T.EOF]);

const OTHER = { kind: "other" };
const NAME = { kind: "name" };

// True when the `[` at token `lbrack` opens a type-parameter list.
export function opensTypeParams(tokens, lbrack) {
	if (tokens[lbrack + 1]?.type !== T.IDENT) return false;
	// go/parser keeps `name [` as a bare name: `[T []int]`, `[T [2]int]`.
	if (tokens[lbrack + 2]?.type === T.LBRACKET) return true;
	const scan = new ExprShape(tokens, lbrack + 1);
	const x = scan.binary(1);
	const next = scan.peek();
	const split = splitName(x, next === T.COMMA);
	return split === "split" || (split === "name" && next !== T.RBRACKET);
}

// go/parser's `extractName`: "name" for a bare name, "split" when x is a
// name followed by a type element (or any type when `force`), else "none".
function splitName(x, force) {
	if (x.kind === "name") return "name";
	if (x.kind === "call")
		return x.args.length === 1 &&
			!x.ellipsis &&
			(force || isTypeElem(x.args[0]))
			? "split"
			: "none";
	if (x.kind !== "binary") return "none";
	if (x.op === T.STAR)
		return x.x.kind === "name" && (force || isTypeElem(x.y)) ? "split" : "none";
	if (x.op !== T.PIPE) return "none";
	return splitName(x.x, force || isTypeElem(x.y)) === "split"
		? "split"
		: "none";
}

// go/parser's `isTypeElem`.
function isTypeElem(x) {
	if (x.kind === "type" || x.kind === "tilde") return true;
	if (x.kind === "paren") return isTypeElem(x.x);
	return x.kind === "binary" && (isTypeElem(x.x) || isTypeElem(x.y));
}

// The shape of an expression as go/parser builds it, kept only as far as
// `splitName` and `isTypeElem` look: names, binary operators, calls of a
// name, parentheses, `~X` and bare type literals.  Anything else is OTHER.
class ExprShape {
	constructor(tokens, pos) {
		this.tokens = tokens;
		this.pos = pos;
	}

	peek() {
		return this.tokens[this.pos]?.type ?? T.EOF;
	}

	binary(minPrec) {
		let x = this.unary();
		for (;;) {
			const op = this.peek();
			const prec = PRECEDENCE.get(op);
			if (!prec || prec < minPrec) return x;
			this.pos++;
			x = { kind: "binary", op, x, y: this.binary(prec + 1) };
		}
	}

	unary() {
		const t = this.peek();
		if (t !== T.TILDE && !UNARY.has(t)) return this.primary();
		this.pos++;
		this.unary();
		return t === T.TILDE ? { kind: "tilde" } : OTHER;
	}

	primary() {
		let x = this.operand();
		for (;;) {
			const t = this.peek();
			if (t === T.LPAREN) x = this.call(x);
			else if (t === T.LBRACKET || t === T.LBRACE) {
				// An index, instantiation, composite literal or function body.
				this.skipGroup();
				x = OTHER;
			} else if (t === T.DOT) {
				this.pos++;
				if (this.peek() === T.LPAREN) this.skipGroup();
				else this.pos++;
				x = OTHER;
			} else return x;
		}
	}

	operand() {
		const t = this.peek();
		if (t === T.LPAREN) {
			this.pos++;
			const x = this.binary(1);
			if (this.peek() !== T.RPAREN) return OTHER;
			this.pos++;
			return { kind: "paren", x };
		}
		if (TYPE_LITERAL_START.has(t)) {
			this.skipType();
			return { kind: "type" };
		}
		if (STOP.has(t)) return OTHER;
		this.pos++;
		return t === T.IDENT ? NAME : OTHER;
	}

	// A call of a name keeps its arguments; any other call is OTHER.
	call(fun) {
		this.pos++;
		const args = [];
		let ellipsis = false;
		while (!ellipsis && this.peek() !== T.RPAREN && this.peek() !== T.EOF) {
			args.push(this.binary(1));
			ellipsis = this.peek() === T.ELLIPSIS;
			if (ellipsis) this.pos++;
			if (this.peek() !== T.COMMA) break;
			this.pos++;
		}
		if (this.peek() === T.RPAREN) this.pos++;
		return fun === NAME ? { kind: "call", args, ellipsis } : OTHER;
	}

	// Skips the type at the current token.
	skipType() {
		const t = this.peek();
		if (t === T.STRUCT || t === T.INTERFACE || t === T.MAP) {
			this.pos++;
			this.skipGroup();
			if (t === T.MAP) this.skipType();
		} else if (t === T.FUNC) {
			this.pos++;
			this.skipGroup();
			if (this.peek() === T.LPAREN) this.skipGroup();
			else if (TYPE_START.has(this.peek())) this.skipType();
		} else if (t === T.LBRACKET || t === T.LPAREN) {
			this.skipGroup();
			if (t === T.LBRACKET) this.skipType();
		} else if (t === T.STAR || t === T.CHAN) {
			this.pos++;
			this.skipType();
		} else if (t === T.IDENT) this.skipTypeName();
	}

	// Skips `Name`, `pkg.Name` and an instantiation's `[…]`.
	skipTypeName() {
		this.pos++;
		if (this.peek() === T.DOT) this.pos += 2;
		if (this.peek() === T.LBRACKET) this.skipGroup();
	}

	// Skips the `(`, `[` or `{` group at the current token, if any.
	skipGroup() {
		if (!GROUP_OPEN.has(this.peek())) return;
		let depth = 0;
		for (; this.pos < this.tokens.length; this.pos++) {
			const t = this.tokens[this.pos].type;
			if (t === T.EOF) return;
			if (GROUP_OPEN.has(t)) depth++;
			else if (GROUP_CLOSE.has(t) && --depth === 0) {
				this.pos++;
				return;
			}
		}
	}
}
