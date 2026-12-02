import { T } from "../lexer/tokens.js";

// Tokens that start a type literal (go/parser's `isTypeElem` kinds).
const TYPE_LITERAL_START = new Set([
	T.LBRACKET,
	T.MAP,
	T.STRUCT,
	T.INTERFACE,
	T.FUNC,
	T.CHAN,
]);
const GROUP_OPEN = new Set([T.LPAREN, T.LBRACKET, T.LBRACE]);
const GROUP_CLOSE = new Set([T.RPAREN, T.RBRACKET, T.RBRACE]);

export const declarationParseMethods = {
	parseTopDecl() {
		const t = this.peek();
		switch (t.type) {
			case T.ASYNC:
				return this.parseAsyncFuncOrMethod();
			case T.FUNC:
				return this.parseFuncOrMethod();
			case T.TYPE:
				return this.parseTypeDecl();
			case T.VAR:
				return this.parseVarDecl(true);
			case T.CONST:
				return this.parseConstDecl();
			default:
				this.err("Expected top-level declaration");
		}
	},

	parseFuncOrMethod() {
		const _line = this.peek().line;
		this.expect(T.FUNC);
		// method: func (recv Type) Name(...)
		if (this.check(T.LPAREN)) {
			this.expect(T.LPAREN);
			// `func (GA[T]) M()`: an instantiated type with no receiver name.
			const recvName =
				this.check(T.IDENT) &&
				!this.isReceiverTerminator(this.peek2()) &&
				!this._isGenericInstanceAt(this.pos)
					? this.advance().value
					: "_";
			let recvPointer = Boolean(this.match(T.STAR));
			// Read as a type so `**T` and `[]int` reach the checker, which reports
			// them as invalid receivers.
			let recvType = this.parseType();
			// `(*T)` arrives as a PointerType: normalize it to `*T`.
			if (!recvPointer && recvType.kind === "PointerType") {
				recvPointer = true;
				recvType = recvType.base;
			}
			this.expect(T.RPAREN);
			const name = this.expect(T.IDENT).value;
			const { params, returnType } = this.parseSignature();
			const native = this.tokens?.natives?.get(_line - 1) ?? null;
			const body = this.parseBlock();
			this.semi();
			return {
				kind: "MethodDecl",
				...(native && { native }),
				recvName,
				recvType,
				recvPointer,
				name,
				params,
				returnType,
				body,
				_line,
			};
		}
		// plain function
		const name = this.expect(T.IDENT).value;
		// generic function: func Name[T any, U Stringer](...) ...
		let typeParams = null;
		if (this.check(T.LBRACKET)) typeParams = this.parseTypeParamList();
		const { params, returnType } = this.parseSignature();
		// `//gofront:intrinsic name` on the line before a body-less func: the
		// backend provides the implementation; every pass sees an empty body.
		const intrinsic = this.tokens?.intrinsics?.get(_line - 1) ?? null;
		// `//gofront:native name` marks a func that keeps its Go body; a
		// body-less one parses (and is rejected by the checker).
		const native = this.tokens?.natives?.get(_line - 1) ?? null;
		const bodyless =
			(intrinsic !== null || native !== null) && !this.check(T.LBRACE);
		const body = bodyless ? { kind: "Block", stmts: [] } : this.parseBlock();
		this.semi();
		return {
			kind: "FuncDecl",
			name,
			typeParams,
			params,
			returnType,
			body,
			...(intrinsic && { intrinsic, _bodyless: bodyless }),
			...(native && { native, _bodyless: bodyless }),
			_line,
		};
	},

	parseAsyncFuncOrMethod() {
		this.expect(T.ASYNC);
		const decl = this.parseFuncOrMethod();
		decl.async = true;
		return decl;
	},

	// Returns true if tok is a receiver-list terminator (i.e. not a type name)
	isReceiverTerminator(tok) {
		return (
			tok &&
			(tok.type === T.RPAREN ||
				tok.type === T.COMMA ||
				tok.type === T.SEMICOLON ||
				tok.type === T.EOF)
		);
	},

	// The `[` after a type name in a `type` declaration opens a type-parameter
	// list or an array length (`type A [N + 1]int`).  Go's rule (go/parser
	// `parseGenericType`): `[]` is a slice and `[N]` an array; a name followed
	// by a name, `[`, `~`, `interface`, `map`, `func`, `struct` or `,` starts
	// parameters; a name followed by `*` or `|` does only when the rest has a
	// type element (`~T` or a type literal after the operator) or the first
	// parameter ends with `,`, since `[N * M]` and `[N | M]` are lengths.  A
	// name followed by `(` is a call in a length (`[N (int)]`) unless the
	// group holds a type element (`[T ([]int)]`) or the rest has one, as
	// after `*` or `|` (`[T (*int) | ~string]`, `[T (int), U any]`).
	_opensTypeParams() {
		const src = this.tokens;
		if (src[this.pos + 1]?.type !== T.IDENT) return false;
		const next = src[this.pos + 2]?.type;
		switch (next) {
			case T.IDENT:
			case T.LBRACKET:
			case T.TILDE:
			case T.INTERFACE:
			case T.MAP:
			case T.FUNC:
			case T.STRUCT:
			case T.COMMA:
				return true;
			case T.STAR:
			case T.PIPE:
				return this._hasTypeElement(this.pos + 3);
			case T.LPAREN: {
				const [elem, end] = this._scanParenGroup(this.pos + 2);
				return elem || this._hasTypeElement(end + 1);
			}
			default:
				return false;
		}
	},

	// Scans the `(` group at token `i` and returns `[elem, end]`: whether it
	// holds a type element as go/parser's `isTypeElem` sees one (`~`, or a
	// type literal at its start, after `|` or in a nested group there), and
	// the index of its `)`.  Calls, indexes and bodies inside are skipped.
	_scanParenGroup(i) {
		const src = this.tokens;
		let elem = false;
		for (let prev = T.LPAREN, j = i + 1; j < src.length; j++) {
			const tt = src[j].type;
			if (tt === T.EOF || tt === T.RPAREN) return [elem, j];
			const operand = prev === T.LPAREN || prev === T.PIPE;
			if (operand && tt === T.LPAREN) {
				const [inner, end] = this._scanParenGroup(j);
				elem ||= inner;
				j = end;
			} else {
				elem ||= tt === T.TILDE || (operand && TYPE_LITERAL_START.has(tt));
				if (GROUP_OPEN.has(tt)) j = this._skipGroup(j);
			}
			prev = src[j].type;
		}
		return [false, src.length - 1];
	},

	// Index of the token that closes the `(`, `[` or `{` at token `i`.
	_skipGroup(i) {
		let depth = 0;
		for (; i < this.tokens.length; i++) {
			const t = this.tokens[i].type;
			if (t === T.EOF) return i;
			if (GROUP_OPEN.has(t)) depth++;
			else if (GROUP_CLOSE.has(t) && --depth === 0) return i;
		}
		return i;
	},

	// Whether the bracket list that ends at its matching `]` holds, from
	// token `i` on, a `,` or `~` at its top level or a type literal right
	// after a `*` or `|`.
	_hasTypeElement(i) {
		const src = this.tokens;
		let depth = 1;
		for (let prev = src[i - 1].type; src[i] && depth > 0; i++) {
			const tt = src[i].type;
			if (tt === T.EOF) return false;
			if (depth === 1) {
				if (tt === T.COMMA || tt === T.TILDE) return true;
				const lit =
					tt === T.LBRACKET ||
					tt === T.MAP ||
					tt === T.STRUCT ||
					tt === T.INTERFACE ||
					tt === T.FUNC;
				if (lit && (prev === T.STAR || prev === T.PIPE)) return true;
			}
			if (tt === T.LBRACKET || tt === T.LPAREN || tt === T.LBRACE) depth++;
			else if (tt === T.RBRACKET || tt === T.RPAREN || tt === T.RBRACE) depth--;
			prev = tt;
		}
		return false;
	},

	// `Name[…]` followed by `,` or `)` in a result list is an instantiated
	// generic type; a result name is followed by its type (`a []int`).
	_isGenericResultType() {
		return this._isGenericInstanceAt(this.pos);
	},

	// True when the IDENT at `at` starts an instantiated type (`Box[int]`) that
	// ends a list entry, rather than `name [N]T` / `name []T`.
	_isGenericInstanceAt(at) {
		if (this.tokens[at + 1]?.type !== T.LBRACKET) return false;
		const src = this.tokens;
		let depth = 0;
		for (let i = at + 1; i < src.length; i++) {
			const t = src[i].type;
			if (t === T.LBRACKET) depth++;
			else if (t === T.RBRACKET && --depth === 0) {
				const next = src[i + 1]?.type;
				return next === T.COMMA || next === T.RPAREN;
			} else if (t === T.LBRACE) {
				// Only a `struct`/`interface` body can sit inside type arguments.
				const prev = src[i - 1].type;
				if (prev !== T.STRUCT && prev !== T.INTERFACE) return false;
				i = this._skipBraces(i);
			} else if (t === T.EOF) return false;
		}
		return false;
	},

	// Index of the `}` that closes the `{` at token `i`.
	_skipBraces(i) {
		let depth = 0;
		for (; i < this.tokens.length; i++) {
			const t = this.tokens[i].type;
			if (t === T.LBRACE) depth++;
			else if (t === T.RBRACE && --depth === 0) return i;
			else if (t === T.EOF) return i;
		}
		return i;
	},

	parseSignature() {
		const params = this.parseParamList();
		const returnType = this.parseReturnType();
		return { params, returnType };
	},

	// Parses (a, b int, c string) style param list
	parseParamList() {
		this.expect(T.LPAREN);
		const params = [];
		if (!this.check(T.RPAREN)) {
			do {
				if (this.check(T.RPAREN)) break;
				// Collect names, then type
				const names = [];
				if (this.check(T.IDENT) && this._isNamedParam()) {
					// named: a, b int  or  ns ...int
					names.push(this.advance().value);
					while (
						this.match(T.COMMA) &&
						this.check(T.IDENT) &&
						this._isNamedParam()
					) {
						names.push(this.advance().value);
					}
					// variadic: name ...T
					const variadic = this.match(T.ELLIPSIS);
					const type = this.parseType();
					for (const n of names) params.push({ name: n, type, variadic });
				} else {
					// unnamed: just a type (possibly variadic: ...T)
					const variadic = this.match(T.ELLIPSIS);
					const type = this.parseType();
					params.push({ name: "_", type, variadic });
				}
			} while (this.match(T.COMMA));
		}
		this.expect(T.RPAREN);
		return params;
	},

	// Lookahead: determine if current IDENT starts a named param (name type)
	// vs an unnamed param (just a type). Scans IDENT (COMMA IDENT)* and checks
	// if a type-start token follows — if so, the IDENTs are names; if ) or ,
	// follows, the IDENTs are themselves types.
	_isNamedParam() {
		if (this._isGenericInstanceAt(this.pos)) return false;
		let pos = this.pos + 1; // skip current IDENT
		while (
			this.tokens[pos]?.type === T.COMMA &&
			this.tokens[pos + 1]?.type === T.IDENT
		) {
			if (this._isGenericInstanceAt(pos + 1)) return false;
			pos += 2;
		}
		const next = this.tokens[pos];
		if (!next) return false;
		return this.looksLikeType(next) || next.type === T.ELLIPSIS;
	},

	looksLikeType(tok) {
		return (
			tok.type === T.LBRACKET ||
			tok.type === T.LPAREN ||
			tok.type === T.STAR ||
			tok.type === T.MAP ||
			tok.type === T.FUNC ||
			tok.type === T.INTERFACE ||
			tok.type === T.STRUCT ||
			(tok.type === T.IDENT && tok.value !== "_")
		);
	},

	parseReturnType(inTypeExpr = false) {
		// No return type
		if (
			this.check(T.LBRACE) ||
			this.check(T.RBRACE) ||
			this.check(T.SEMICOLON) ||
			this.check(T.EOF)
		)
			return null;
		// Inside a type expression (e.g. func type in a tuple, a type-switch
		// `case func():` or a type argument `f[func(int)]`), `,`, `)`, `]` and
		// `:` also end the type
		if (
			inTypeExpr &&
			(this.check(T.COMMA) ||
				this.check(T.RPAREN) ||
				this.check(T.RBRACKET) ||
				this.check(T.COLON) ||
				this.check(T.STRING) ||
				this.check(T.ASSIGN))
		)
			return null;
		// Multiple return values: (int, string) or named (result int, ok bool)
		if (this.check(T.LPAREN)) {
			this.advance();
			const types = [];
			const names = []; // non-null if named returns
			let isNamed = false;
			do {
				// Named returns: only treat IDENT as a name if peek2 is an actual type token
				// (`Box[int]` is an instantiated type, not a name followed by `[int]`).
				if (
					this.check(T.IDENT) &&
					this.looksLikeType(this.peek2()) &&
					!this._isGenericResultType()
				) {
					names.push(this.advance().value);
					isNamed = true;
				} else {
					names.push(null);
				}
				types.push(this.parseType());
			} while (this.match(T.COMMA));
			this.expect(T.RPAREN);
			// Grouped names `(r, theta float64)`: a bare identifier before a
			// named entry is a name sharing that entry's type.
			if (isNamed) {
				for (let i = types.length - 2; i >= 0; i--) {
					if (names[i] !== null) continue;
					if (types[i]?.kind !== "TypeName" || types[i].typeArgs?.length)
						continue;
					names[i] = types[i].name;
					types[i] = { ...types[i + 1] };
				}
			}
			const typeNode =
				types.length === 1 ? types[0] : { kind: "TupleType", types };
			// Attach named return info so typechecker can inject them into scope
			if (isNamed)
				typeNode._namedReturns = names.map((n, i) => ({
					name: n,
					type: types[i],
				}));
			return typeNode;
		}
		return this.parseType();
	},

	parseTypeDecl() {
		this.expect(T.TYPE);
		if (this.match(T.LPAREN)) {
			const decls = [];
			while (!this.check(T.RPAREN) && !this.check(T.EOF)) {
				decls.push(this._parseTypeSpec());
				this.semi();
			}
			this.expect(T.RPAREN);
			this.semi();
			return decls;
		}
		const decl = this._parseTypeSpec();
		this.semi();
		return decl;
	},

	// One `Name[TypeParams] = Type` spec of a `type` declaration, alone or
	// inside `type ( … )`.
	_parseTypeSpec() {
		const name = this.expect(T.IDENT).value;
		// generic type: type Name[T any] struct { ... }
		let typeParams = null;
		if (this.check(T.LBRACKET) && this._opensTypeParams()) {
			typeParams = this.parseTypeParamList();
		}
		const isAlias = this.match(T.ASSIGN);
		const type = this.parseType();
		return { kind: "TypeDecl", name, typeParams, type, isAlias };
	},

	// `topLevel` is true for a package-level `var`, whose spec takes the
	// `//go:embed` directives written before it; a local `var` leaves them
	// for the checker to reject.
	parseVarDecl(topLevel = false) {
		const varIndex = this.pos;
		this.expect(T.VAR);
		const decls = [];
		if (this.match(T.LPAREN)) {
			while (!this.check(T.RPAREN) && !this.check(T.EOF)) {
				const at = this.pos;
				decls.push(this._attachEmbeds(this.parseVarSpec(), at, topLevel));
				this.semi();
			}
			this.expect(T.RPAREN);
		} else {
			decls.push(this._attachEmbeds(this.parseVarSpec(), varIndex, topLevel));
		}
		this.semi();
		return { kind: "VarDecl", decls };
	},

	// Hands the `//go:embed` directives written right before the token at
	// `tokIndex` (comments and blank lines in between do not matter) to `spec`.
	// Directives before a local `var` stay on the program, flagged `inFunc`.
	_attachEmbeds(spec, tokIndex, topLevel) {
		const found = (this.tokens.embedDirectives ?? []).filter(
			(d) => d._tok === tokIndex,
		);
		if (found.length === 0) return spec;
		if (topLevel) {
			spec._embeds = found;
			for (const d of found) this._claimedEmbeds.add(d);
		} else {
			for (const d of found) d.inFunc = true;
		}
		return spec;
	},

	parseVarSpec() {
		const at = this.peek();
		const nameStart = this.pos;
		const names = this.parseIdentList();
		// `a, b` is IDENT COMMA IDENT: the token of each name, for diagnostics.
		const _namePos = names.map((_, i) => {
			const tok = this.tokens[nameStart + 2 * i];
			return { _line: tok.line, _col: tok.col };
		});
		let type = null;
		let value = null;
		if (
			!this.check(T.ASSIGN) &&
			!this.check(T.SEMICOLON) &&
			!this.check(T.RPAREN)
		) {
			type = this.parseType();
		}
		if (this.match(T.ASSIGN)) value = this.parseExprList();
		return { names, type, value, _line: at.line, _col: at.col, _namePos };
	},

	parseConstDecl() {
		this.expect(T.CONST);
		const decls = [];
		if (this.match(T.LPAREN)) {
			let iotaVal = 0;
			let prevRawExprs = null; // raw AST (with iota Idents) from the previous spec
			let prevType = null;
			while (!this.check(T.RPAREN) && !this.check(T.EOF)) {
				const at = this.peek();
				const names = this.parseIdentList();
				let type = null;
				let rawExprs; // before iota substitution
				if (this.check(T.ASSIGN)) {
					this.advance();
					rawExprs = this.parseExprList();
					prevRawExprs = rawExprs;
					prevType = null;
				} else if (!this.check(T.SEMICOLON) && !this.check(T.RPAREN)) {
					// optional type annotation before =
					type = this.parseType();
					prevType = type;
					this.expect(T.ASSIGN);
					rawExprs = this.parseExprList();
					prevRawExprs = rawExprs;
				} else {
					// Omitted expression — repeat previous expression with updated iota
					rawExprs = prevRawExprs ?? [
						{
							kind: "BasicLit",
							litKind: "INT",
							value: String(iotaVal),
							_line: at.line,
							_col: at.col,
						},
					];
					type = prevType ?? null;
				}
				// Substitute iota deeply in a cloned expression AST
				const value = rawExprs.map((v) => this._substituteIota(v, iotaVal));
				decls.push({ names, type, value, _line: at.line, _col: at.col });
				iotaVal++;
				this.semi();
			}
			this.expect(T.RPAREN);
		} else {
			const at = this.peek();
			const names = this.parseIdentList();
			let type = null;
			if (!this.check(T.ASSIGN)) type = this.parseType();
			this.expect(T.ASSIGN);
			// A lone spec is the first of its declaration: iota is 0.
			const value = this.parseExprList().map((v) => this._substituteIota(v, 0));
			decls.push({ names, type, value, _line: at.line, _col: at.col });
		}
		this.semi();
		return { kind: "ConstDecl", decls };
	},

	// Deep-clone an expression AST, replacing `iota` identifiers with the given integer.
	_substituteIota(node, val) {
		if (!node || typeof node !== "object") return node;
		if (node.kind === "Ident" && node.name === "iota") {
			return {
				kind: "BasicLit",
				litKind: "INT",
				value: String(val),
				_line: node._line,
				_col: node._col,
			};
		}
		// Shallow-clone the node, then recursively substitute in all child properties
		const clone = { ...node };
		for (const key of Object.keys(clone)) {
			const v = clone[key];
			if (Array.isArray(v)) {
				clone[key] = v.map((item) => this._substituteIota(item, val));
			} else if (v && typeof v === "object" && v.kind) {
				clone[key] = this._substituteIota(v, val);
			}
		}
		return clone;
	},
};
