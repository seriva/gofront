// Recursive-descent parser.  Produces an AST from a GoFront token stream.
//
// Split into sub-modules under parser/:
//   declarations.js — top-level declarations (func, method, type, var, const)
//   types.js        — type expression parsing (slice, map, struct, interface, etc.)
//   statements.js   — block, control flow, simple statements
//   expressions.js  — operator precedence, unary, postfix, primary, literals
//
// Node kinds used throughout the compiler:
//   Program, PackageDecl, ImportDecl
//   FuncDecl, MethodDecl, VarDecl, ConstDecl, TypeDecl
//   StructType, InterfaceType, SliceType, MapType, FuncType, PointerType
//   Block, IfStmt, ForStmt, RangeStmt, ReturnStmt, BranchStmt
//   AssignStmt, DefineStmt, IncDecStmt, ExprStmt
//   SwitchStmt, CaseClause
//   Ident, BasicLit, UnaryExpr, BinaryExpr
//   CallExpr, SelectorExpr, IndexExpr, SliceExpr
//   CompositeLit, KeyValueExpr, FuncLit, AwaitExpr

import { T } from "../lexer/tokens.js";
import { declarationParseMethods } from "./declarations.js";
import { expressionParserMethods } from "./expressions.js";
import { statementParserMethods } from "./statements.js";
import { typeParserMethods } from "./types.js";

// Shared import iteration for the layers above the parser (see
// import-specs.js); re-exported through the facade so an upper layer that
// already imports parser/index.js needs no second parser import.
export { importSpecs } from "./import-specs.js";

export class ParseError extends Error {
	constructor(msg, token, filename, sourceCode) {
		const loc = filename
			? `${filename}:${token.line}:${token.col}`
			: `${token.line}:${token.col}`;
		let lineContext = "";
		if (token.line && sourceCode) {
			const lines = sourceCode.split("\n");
			const lineStr = lines[token.line - 1];
			if (lineStr !== undefined) {
				lineContext = `\n  ${token.line} | ${lineStr}`;
			}
		}
		super(
			`Parse error at ${loc}: ${msg} (got ${token.type} "${token.value}")${lineContext}`,
		);
		this.token = token;
	}
}

export class Parser {
	// `generated`: the source is the compiler's own generated Go, which may
	// write an embedded field as `Name = Type` (see `parseStructType`).
	constructor(tokens, filename = null, source = null, { generated } = {}) {
		this.tokens = tokens;
		this.pos = 0;
		this.filename = filename;
		this.source = source;
		this.generated = Boolean(generated);
		this._claimedEmbeds = new Set(); // //go:embed directives given to a var
	}

	// ── Primitives ───────────────────────────────────────────────

	peek() {
		return this.tokens[this.pos];
	}
	peek2() {
		return this.tokens[this.pos + 1];
	}

	advance() {
		const t = this.tokens[this.pos];
		if (t.type !== T.EOF) this.pos++;
		return t;
	}

	check(type) {
		return this.peek().type === type;
	}
	check2(type) {
		return this.peek2().type === type;
	}

	match(t1, t2, t3, ...rest) {
		const cur = this.peek().type;
		if (
			cur === t1 ||
			(t2 !== undefined && cur === t2) ||
			(t3 !== undefined && cur === t3)
		) {
			this.advance();
			return true;
		}
		for (let i = 0; i < rest.length; i++) {
			if (cur === rest[i]) {
				this.advance();
				return true;
			}
		}
		return false;
	}

	parseIdentList() {
		const names = [this.expect(T.IDENT).value];
		while (this.match(T.COMMA)) names.push(this.expect(T.IDENT).value);
		return names;
	}

	expect(type) {
		if (!this.check(type))
			throw new ParseError(`expected '${type}'`, this.peek());
		return this.advance();
	}

	semi() {
		if (this.check(T.SEMICOLON)) this.advance();
	}

	err(msg) {
		throw new ParseError(msg, this.peek(), this.filename, this.source);
	}

	// ── Entry point ──────────────────────────────────────────────

	parse() {
		const pkg = this.parsePackage();
		const imports = [];
		while (this.check(T.IMPORT)) imports.push(this.parseImport());
		const decls = [];
		while (!this.check(T.EOF)) {
			const result = this.parseTopDecl();
			if (Array.isArray(result)) decls.push(...result);
			else decls.push(result);
		}
		return {
			kind: "Program",
			pkg,
			imports,
			decls,
			target: this.tokens?.target ?? null,
			_targetDirective: this.tokens?.targetDirective ?? null,
			// Directives no package-level var took: the checker reports them.
			_embedDirectives: (this.tokens?.embedDirectives ?? []).filter(
				(d) => !this._claimedEmbeds.has(d),
			),
			_filename: this.filename,
			_source: this.source,
		};
	}

	parsePackage() {
		this.expect(T.PACKAGE);
		const name = this.expect(T.IDENT).value;
		this.semi();
		return { kind: "PackageDecl", name };
	}

	parseImport() {
		this.expect(T.IMPORT);
		const imports = [];
		const parseOne = () => {
			const tok = this.peek();
			const _line = tok.line;
			const _col = tok.col;
			let alias = null;
			if (this.check(T.IDENT)) {
				alias = this.advance().value;
			} else if (this.check(T.DOT)) {
				alias = ".";
				this.advance();
			}
			const pathTok = this.expect(T.STRING);
			const path = pathTok.value;
			return { path, alias, _line, _col, line: pathTok.line, col: pathTok.col };
		};
		if (this.match(T.LPAREN)) {
			while (!this.check(T.RPAREN) && !this.check(T.EOF)) {
				imports.push(parseOne());
				this.semi();
			}
			this.expect(T.RPAREN);
		} else {
			imports.push(parseOne());
		}
		this.semi();
		return { kind: "ImportDecl", imports };
	}
}

Object.assign(Parser.prototype, typeParserMethods);
Object.assign(Parser.prototype, statementParserMethods);
Object.assign(Parser.prototype, expressionParserMethods);
Object.assign(Parser.prototype, declarationParseMethods);
