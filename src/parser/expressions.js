// Parser expression methods — installed as a mixin on Parser.prototype.

import { T } from "../lexer/tokens.js";
import { exprToTypeNode } from "./type-expr.js";

// Binary operator precedence (higher = binds tighter, matching Go spec)
const PREC = {
	[T.OR]: 1,
	[T.AND]: 2,
	[T.EQ]: 3,
	[T.NEQ]: 3,
	[T.LT]: 3,
	[T.GT]: 3,
	[T.LTE]: 3,
	[T.GTE]: 3,
	[T.PLUS]: 4,
	[T.MINUS]: 4,
	[T.PIPE]: 4,
	[T.CARET]: 4,
	[T.STAR]: 5,
	[T.SLASH]: 5,
	[T.PERCENT]: 5,
	[T.LSHIFT]: 5,
	[T.RSHIFT]: 5,
	[T.AMP]: 5,
	[T.AND_NOT]: 5,
};

const UNARY_OPS = new Set([T.NOT, T.MINUS, T.PLUS, T.CARET, T.AMP, T.STAR]);

const TYPE_KEYWORDS = new Set([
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
	"string",
	"bool",
	"any",
	"byte",
	"rune",
	"error",
	"complex64",
	"complex128",
]);

const BUILTIN_KEYWORDS = new Set([
	"new",
	"make",
	"len",
	"cap",
	"append",
	"delete",
	"copy",
	"print",
	"println",
	"panic",
	"error",
	"complex",
	"real",
	"imag",
]);

// Records the leftmost token of an expression on its node (unless the node
// already carries a position) and returns the node.
function at(node, tok) {
	if (node._line === undefined) {
		node._line = tok.line;
		node._col = tok.col;
	}
	return node;
}

export const expressionParserMethods = {
	parseExprList(noCompLit = false) {
		const exprs = [this.parseExpr(0, noCompLit)];
		while (this.match(T.COMMA)) exprs.push(this.parseExpr(0, noCompLit));
		return exprs;
	},

	// noCompLit=true disables composite literal parsing in if/for/switch conditions
	// to resolve the ambiguity between "if x {" and "if Type{ } {"
	parseExpr(minPrec = 0, noCompLit = false) {
		const start = this.peek();
		let left = this.parseUnary(noCompLit);
		while (true) {
			const prec = PREC[this.peek().type];
			if (!prec || prec <= minPrec) break;
			const op = this.advance().value;
			const right = this.parseExpr(prec, noCompLit);
			left = at({ kind: "BinaryExpr", left, op, right }, start);
		}
		return left;
	},

	parseUnary(noCompLit = false) {
		const t = this.peek();
		if (UNARY_OPS.has(t.type)) {
			const op = this.advance().value;
			return {
				kind: "UnaryExpr",
				op,
				operand: this.parseUnary(noCompLit),
				_line: t.line,
				_col: t.col,
			};
		}
		if (t.type === T.AWAIT) {
			this.advance();
			return at({ kind: "AwaitExpr", expr: this.parseUnary(noCompLit) }, t);
		}
		return this.parsePostfix(noCompLit);
	},

	parsePostfix(noCompLit = false) {
		const start = this.peek();
		let expr = this.parsePrimary();
		// Whether `expr` is still the parenthesized operand itself.  Before a
		// `{` it is a type in parentheses when it names one: a composite literal
		// type, or an index such as `Box[int]` or `a[i]` that can be a generic
		// type (`m[0]` cannot, so its `{` is left to the caller, as in Go).
		let parenOperand = this._parenNode === expr;
		while (true) {
			const t = this.peek();
			if (
				t.type === T.LBRACE &&
				!noCompLit &&
				parenOperand &&
				(this.isCompositeLitContext(expr) ||
					(expr.kind === "IndexExpr" && exprToTypeNode(expr)))
			) {
				this.err("cannot parenthesize type in composite literal");
			}
			parenOperand = false;
			if (t.type === T.DOT) {
				this.advance();
				// type assertion: expr.(Type)
				if (this.check(T.LPAREN)) {
					this.advance();
					// x.(type) — type switch guard expression
					if (this.check(T.TYPE)) {
						this.advance();
						this.expect(T.RPAREN);
						expr = at({ kind: "TypeSwitchExpr", expr }, start);
					} else {
						const type = this.parseType();
						this.expect(T.RPAREN);
						expr = at({ kind: "TypeAssertExpr", expr, type }, start);
					}
				} else {
					const field = this.advance().value;
					expr = at({ kind: "SelectorExpr", expr, field }, start);
				}
			} else if (t.type === T.LBRACKET) {
				expr = this._parseBracketPostfix(expr, start, noCompLit);
			} else if (t.type === T.LPAREN) {
				expr = at(this.parseCall(expr), start);
			} else if (
				t.type === T.LBRACE &&
				!noCompLit &&
				this.isCompositeLitContext(expr)
			) {
				expr = at(this.parseCompositeLit(expr), start);
			} else {
				break;
			}
		}
		return expr;
	},

	// Composite literals are only allowed after a type name (not arbitrary exprs)
	isCompositeLitContext(expr) {
		return (
			expr.kind === "Ident" ||
			expr.kind === "SelectorExpr" ||
			expr.kind === "TypeExpr" ||
			expr.kind === "StructType" ||
			expr.kind === "InstantiationExpr"
		);
	},

	// `x[` … `]`: an index, a slice, or explicit type arguments.  Go parses the
	// contents as a list of types or expressions and decides afterwards; so does
	// this.  A `:` makes a slice.  Several elements, or an element that can only
	// be a type, make an instantiation.  One expression stays an `IndexExpr`
	// (the checker turns `Id[T]` on a generic function or type into an
	// instantiation), except before a composite literal's `{`, where it can only
	// be a type.
	_parseBracketPostfix(expr, start, noCompLit) {
		this.expect(T.LBRACKET);
		let first = null;
		if (!this.check(T.COLON)) {
			first = this.parseTypeOrExpr();
			if (!this.check(T.COLON)) {
				const elems = this._parseBracketRest(first);
				return this._classifyBracketList(expr, start, elems, noCompLit);
			}
			if (first.isType) this.err("unexpected type in slice expression");
		}
		this.expect(T.COLON);
		const low = first?.node ?? null;
		const high =
			this.check(T.RBRACKET) || this.check(T.COLON) ? null : this.parseExpr();
		let max = null;
		if (this.match(T.COLON)) max = this.parseExpr();
		this.expect(T.RBRACKET);
		return at({ kind: "SliceExpr", expr, low, high, max }, start);
	},

	// The rest of a bracket list after its first element, through the `]`
	// (a trailing `,` allowed).  Returns the elements.
	_parseBracketRest(first) {
		const elems = [first];
		while (this.match(T.COMMA) && !this.check(T.RBRACKET))
			elems.push(this.parseTypeOrExpr());
		this.expect(T.RBRACKET);
		return elems;
	},

	// `[` elem (`,` elem)* `,`? `]` where each element is a type or an
	// expression.  Returns `{ node, isType }` entries.
	parseBracketList() {
		this.expect(T.LBRACKET);
		return this._parseBracketRest(this.parseTypeOrExpr());
	},

	// A type literal (`[]T`, `map…`, `struct{…}`, `interface{…}`, `func(…)` or
	// `*` applied to one) is a type unless a `{` or `(` follows it: then it is
	// a composite literal or a conversion, parsed as an expression.  Anything
	// else is an expression that the caller may convert with `exprToTypeNode`.
	parseTypeOrExpr() {
		const start = this.pos;
		let i = start;
		while (this.tokens[i]?.type === T.STAR) i++;
		const tt = this.tokens[i]?.type;
		if (
			tt === T.LBRACKET ||
			tt === T.MAP ||
			tt === T.STRUCT ||
			tt === T.INTERFACE ||
			tt === T.FUNC
		) {
			const type = this.parseType();
			if (!this.check(T.LBRACE) && !this.check(T.LPAREN))
				return { node: type, isType: true };
			this.pos = start;
		}
		return { node: this.parseExpr(), isType: false };
	},

	// The list's elements as type nodes, or null when one has no type form.
	_bracketListTypes(elems) {
		const types = [];
		for (const e of elems) {
			const type = e.isType ? e.node : exprToTypeNode(e.node);
			if (!type) return null;
			types.push(type);
		}
		return types;
	},

	_classifyBracketList(expr, start, elems, noCompLit) {
		// `a[i,]` is still one index (Go's parser too): only several elements
		// or a type literal make an instantiation.
		const single = elems.length === 1 && !elems[0].isType;
		const types = this._bracketListTypes(elems);
		if (single) {
			const nameLike =
				expr.kind === "Ident" ||
				(expr.kind === "SelectorExpr" && expr.expr.kind === "Ident");
			const opensLit = this.check(T.LBRACE) && !noCompLit && nameLike;
			if (!(opensLit && types)) {
				return at({ kind: "IndexExpr", expr, index: elems[0].node }, start);
			}
		}
		if (!types) this.err("expected type argument");
		return {
			kind: "InstantiationExpr",
			expr,
			typeArgs: types,
			_line: expr._line,
			_col: expr._col,
		};
	},

	parseCall(fn) {
		this.expect(T.LPAREN);
		const args = [];
		if (!this.check(T.RPAREN)) {
			do {
				if (this.check(T.RPAREN)) break;
				// map[K]V and []T as call args must be parsed as types, not expressions,
				// when they are NOT followed by { (which would make them composite literals).
				// Needed for make(map[K]V), make([]T, n), new(T), etc.
				const t = this.peek();
				if (
					this._looksLikeTypeLiteralStart() &&
					!this.looksLikeCompositeLitArg()
				) {
					const start = this.pos;
					const typeNode = this.parseType();
					// `[]byte(s)` / `[]int(nil)` / `struct{...}(v)` is a conversion:
					// an ordinary operand that may be compared, spread or selected from.
					if (this.check(T.LPAREN)) {
						this.pos = start;
						const arg = this.parseExpr();
						if (this.match(T.ELLIPSIS)) arg._spread = true;
						args.push(arg);
					} else {
						args.push(at({ kind: "TypeExpr", type: typeNode }, t));
					}
				} else {
					const arg = this.parseExpr();
					if (this.match(T.ELLIPSIS)) arg._spread = true;
					args.push(arg);
				}
			} while (this.match(T.COMMA));
		}
		this.expect(T.RPAREN);
		return { kind: "CallExpr", func: fn, args };
	},

	// Returns true if the current position starts a composite literal argument,
	// e.g. []int{1,2,3}, map[string]int{"a":1} or []func() int{f}: the type is
	// parsed speculatively and must be followed by `{`.  The position is
	// always restored.
	looksLikeCompositeLitArg() {
		const start = this.pos;
		try {
			this.parseType();
			return this.check(T.LBRACE);
		} catch {
			return false;
		} finally {
			this.pos = start;
		}
	},

	// Parses `(typeLiteral)` when `)` immediately follows the type.  Restores
	// `this.pos` and returns null otherwise so parenthesised expressions such
	// as `([]int{1, 2})` fall back to `parseExpr`.
	_parseParenInner() {
		const expr = this.parseExpr();
		this.expect(T.RPAREN);
		return expr;
	},

	_tryParseParenTypeLiteral() {
		if (!this._looksLikeTypeLiteralStart()) return null;
		const start = this.pos;
		let targetType;
		try {
			targetType = this.parseType();
		} catch {
			this.pos = start;
			return null;
		}
		if (!this.check(T.RPAREN)) {
			this.pos = start;
			return null;
		}
		this.advance();
		if (this.check(T.LPAREN)) {
			this.advance();
			const expr = this.parseExpr();
			this.expect(T.RPAREN);
			return { kind: "TypeConversion", targetType, expr };
		}
		return { kind: "TypeExpr", type: targetType };
	},

	// Whether the current cursor starts a type literal (struct, slice/array,
	// map, interface, func type without a body, or `*` followed by one of
	// these).  Used after `(` in `_parsePrimary` and for `parseCall` args.
	_looksLikeTypeLiteralStart() {
		let i = this.pos;
		const src = this.tokens;
		while (src[i]?.type === T.STAR) i++;
		const tt = src[i]?.type;
		if (
			tt === T.STRUCT ||
			tt === T.LBRACKET ||
			tt === T.MAP ||
			tt === T.INTERFACE
		)
			return true;
		if (tt !== T.FUNC) return false;
		const saved = this.pos;
		try {
			this.pos = i;
			this.parseFuncType();
			return !this.check(T.LBRACE);
		} catch {
			return false;
		} finally {
			this.pos = saved;
		}
	},

	parseCompositeLit(typeExpr) {
		const open = this.peek();
		this.expect(T.LBRACE);
		const elems = [];
		while (!this.check(T.RBRACE) && !this.check(T.EOF)) {
			const elemStart = this.peek();
			// Implicit composite literal: {X: 1} inside []Point{{X:1}} or map[string]Point{"a": {X:1}}
			if (this.check(T.LBRACE)) {
				const lit = this.parseCompositeLit(null); // null typeExpr = inferred
				if (this.match(T.COLON)) {
					// Elided key type: map[P]int{{1}: 2}
					const val = this.check(T.LBRACE)
						? this.parseCompositeLit(null)
						: this.parseExpr();
					elems.push(
						at({ kind: "KeyValueExpr", key: lit, value: val }, elemStart),
					);
				} else {
					elems.push(lit);
				}
			} else {
				const first = this.parseExpr();
				if (this.match(T.COLON)) {
					// Map key: value — value may also be an implicit composite lit
					const val = this.check(T.LBRACE)
						? this.parseCompositeLit(null)
						: this.parseExpr();
					elems.push(
						at({ kind: "KeyValueExpr", key: first, value: val }, elemStart),
					);
				} else {
					elems.push(first);
				}
			}
			this.match(T.COMMA);
		}
		this.expect(T.RBRACE);
		const lit = { kind: "CompositeLit", typeExpr, elems };
		// An elided type starts at its `{`; otherwise the caller positions the
		// literal at the start of its type.
		return typeExpr === null ? at(lit, open) : lit;
	},

	parsePrimary() {
		const t = this.peek();
		const expr = this._parsePrimary();
		if (!expr._line) expr._line = t.line;
		if (!expr._col) expr._col = t.col;
		return expr;
	},

	_parsePrimary() {
		const t = this.peek();

		// Literals. `raw` is the literal as written (numeric tokens carry it);
		// diagnostics print it so `017` is shown as `017`, not its canonical text.
		if (t.type === T.INT) {
			this.advance();
			const lit = {
				kind: "BasicLit",
				litKind: "INT",
				value: t.value,
				raw: t.raw,
			};
			if (t.rune) lit.rune = true;
			return lit;
		}
		if (t.type === T.FLOAT) {
			this.advance();
			return {
				kind: "BasicLit",
				litKind: "FLOAT",
				value: t.value,
				raw: t.raw,
			};
		}
		if (t.type === T.STRING) {
			this.advance();
			return { kind: "BasicLit", litKind: "STRING", value: t.value };
		}
		if (t.type === T.IMAG) {
			this.advance();
			return { kind: "ImagLit", value: t.value, raw: t.raw };
		}
		// Parenthesised type literal conversion or parenthesised expression
		if (t.type === T.LPAREN) {
			this.advance();
			const expr = this._tryParseParenTypeLiteral() ?? this._parseParenInner();
			this._parenNode = expr;
			return expr;
		}

		// Function literal (sync or async)
		if (t.type === T.FUNC || t.type === T.ASYNC) {
			const isAsync = t.type === T.ASYNC;
			this.advance();
			if (isAsync) this.expect(T.FUNC);
			const params = this.parseParamList();
			const returnType = this.parseReturnType();
			const body = this.parseBlock();
			return { kind: "FuncLit", params, returnType, body, async: isAsync };
		}

		// range expression (only valid inside a for statement)
		if (t.type === T.RANGE) {
			this.advance();
			// Always use noCompLit here: "range slice {" — { is the for body, not a composite lit
			return { kind: "RangeExpr", expr: this.parseExpr(0, true) };
		}

		// Builtin / identifier (type keywords included — `checkCall` turns an
		// unshadowed 1-arg predeclared-type call into a TypeConversion so a
		// value in scope of the same name wins).
		if (
			t.type === T.IDENT ||
			this.isTypeKeyword(t) ||
			this.isBuiltinKeyword(t)
		) {
			this.advance();
			return { kind: "Ident", name: t.value };
		}

		// Slice/array/map composite literals or type conversions:
		//   []int{1,2}           → CompositeLit
		//   []byte(s), []rune(s) → TypeConversion
		if (t.type === T.LBRACKET || t.type === T.MAP) {
			const typeExpr = this.parseType();
			if (this.check(T.LPAREN)) {
				this.advance();
				const expr = this.parseExpr();
				this.expect(T.RPAREN);
				return { kind: "TypeConversion", targetType: typeExpr, expr };
			}
			return this.parseCompositeLit(typeExpr);
		}

		// Anonymous struct composite literal: struct{Name string}{Name: "Alice"}
		// or conversion: struct{Name string}(v)
		if (t.type === T.STRUCT) {
			const typeExpr = this.parseStructType();
			if (this.check(T.LPAREN)) {
				this.advance();
				const expr = this.parseExpr();
				this.expect(T.RPAREN);
				return { kind: "TypeConversion", targetType: typeExpr, expr };
			}
			return this.parseCompositeLit(typeExpr);
		}

		// Interface conversion: interface{ M() }(v).  `interface{…}{` is not a
		// composite literal in Go, so only the conversion form is accepted.
		if (t.type === T.INTERFACE) {
			const targetType = this.parseInterfaceType();
			this.expect(T.LPAREN);
			const expr = this.parseExpr();
			this.expect(T.RPAREN);
			return { kind: "TypeConversion", targetType, expr };
		}

		if (t.type === T.CHAN) {
			this.err("channels are not supported in GoFront");
		}

		this.err(`Unexpected token in expression: '${t.value}'`);
	},

	isTypeKeyword(t) {
		return TYPE_KEYWORDS.has(t.value);
	},

	isBuiltinKeyword(t) {
		return BUILTIN_KEYWORDS.has(t.value);
	},
};
