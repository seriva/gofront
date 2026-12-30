# Go Parser Core — Part 2: Expressions, Generics & Statements — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) (`internal/parser` foundation, tags, types, signatures). Split from the original `05-go-parser-core-plan.md` so every task is ≤120 JS code LOC (~90–145 Go prod LOC) for `Qwen4 A3B` and `parsePrimary` lands before `parseExpr`. Prerequisite for [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md). Re-audited on `a14b8df1` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, and concrete test assertions: ports `src/parser/expressions.js`, `src/parser/type-param-split.js`, and `src/parser/statements.js`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Complete expression parsing (`parsePrimary` before `parseExpr`), bracket-list generic disambiguation, `opensTypeParams` (`type_param_split`), and all Go statements (including empty `;`, `if ; cond`, and `switch ; tag`) in `internal/parser`.

**Done means:**
- `go test -race -count=5 ./internal/parser/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output across expressions, generics/type-param-split, and statements.
- Empty statement (`;`) in statement position (block, `if`, `for`, `case`) returns an empty `*ast.Block` with `EmptyStmt: true` (`if ; cond` and `switch ; tag` also accepted; `if ; ; x` rejected); top-level `;` remains outside statement parsing (`parseTopDecl` in `02-frontend/08` Task 1 produces `"Expected top-level declaration"`).
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Primary & composite-lit expressions, operator precedence, bracket lists, calls (`CallExpr.Spread`) & speculative paren/arg lookahead, `type_param_split`, blocks/if/simple/for/switch statements | `internal/parser/{parser,stubs,expressions_primary,expressions,brackets,calls,type_param_split,type_param_split_shape,statements,statements_simple,statements_for,statements_switch}.go` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Declarations (incl. `parseTopDecl` rejecting top-level `;`), `.templ` parser, `stubs.go` deletion, `"parse"` RPC & full corpus AST parity gate | [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md) | Lands right after this plan |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parsePrimary` ordering & stub boundaries | `parseExpr` → `parseUnary` → `parsePostfix` (`src/parser/expressions.js` `parsePostfix`) calls `parsePrimary()`, so porting `expressions_primary.go` before `expressions.go` unblocks Task 3. Conversely, `parseCompositeLit` and `_parsePrimary` conversions/`range` call `parseExpr` (Task 3), paren forms call `tryParseParenTypeLiteral`/`parseParenInner` (Task 5), and `FuncLit` calls `parseBlock` (Task 8). Task 2 adds `parenNode ast.Expr` to `Parser` (`02-frontend/06` `parser.go` omits it) and temporary stubs in `stubs.go` so every task compiles standalone; tests for each path land in the task that removes its last stub | Direct read of `src/parser/expressions.js` (`parsePostfix`, `parseCompositeLit`, `_parsePrimary`) and `02-frontend/06` Task 1 |
| Post-`06-hardening-2` AST details | `;` in statement position returns `{kind:"Block",stmts:[],_emptyStmt:true}` (`src/parser/statements.js` `_parseStmt`); `if ; cond` (`parseIf`) and `switch ; tag` (`parseSwitch`) accept leading `;`; `if ; ; x` errors (`test/unit/compiler/lexer-parser.test.js` `"parser: a bare semicolon in an if header is still an error"`); top-level `;` stays `"Expected top-level declaration"` in `parseTopDecl` (`src/parser/declarations.js`, ported in `02-frontend/08` Task 1); `BasicLit`/`ImagLit` carry `raw: t.raw` (`src/parser/expressions.js` `_parsePrimary`) and `BasicLit` carries `rune` | Read of `src/parser/{statements,expressions,declarations}.js` and `test/unit/compiler/lexer-parser.test.js` |
| Speculative parsing rollback | `looksLikeCompositeLitArg`, `_tryParseParenTypeLiteral`, and `_looksLikeTypeLiteralStart` (`src/parser/expressions.js`) rely on JS `try/catch/finally` to suppress `ParseError` and restore `pos`; Go reuses `02-frontend/06`'s `catchParseError` behind one shared `speculate` rollback helper (restoring both `p.pos` and `p.parenNode`) | Direct read of `src/parser/expressions.js` (`looksLikeCompositeLitArg`, `_tryParseParenTypeLiteral`, `_looksLikeTypeLiteralStart`) |
| `type_param_split` split & dependency | `src/parser/type-param-split.js` is 224 lines (176 code LOC). `opensTypeParams` instantiates `ExprShape`, so keeping tables + shape node + `splitName`/`isTypeElem` in Task 6 (58 code LOC) and `opensTypeParams` + `ExprShape` in Task 7 (118 code LOC) avoids any forward dependency | Direct read & line-count probe of `src/parser/type-param-split.js` (176 code LOC = 58 + 118) |
| Multi-stmt `parseStmt`, `parseTypeDecl` & `Pos` rules | `parseStmt` returns an array for local grouped `type (...)` (`src/parser/statements.js` `parseBlock`, `parseStmt`, `_parseStmt`) and unconditionally stamps `_line`/`_col` from `t` on returned stmts, whereas direct `parseBlock()` (in `if`/`for`/`func`) and `else if` `parseIf()` leave `Pos` unset; `parsePrimary`/`at` only set `Pos` when unset (`src/parser/expressions.js` `at`, `parsePrimary`). In Go, `parseTypeDecl() []*ast.TypeDecl` serves both `parseTopDecl() []ast.Decl` (`02-frontend/08`) and `parseStmt() []ast.Stmt` without interface-slice conversion mismatches | Node probe on `if a {} else if b {}`, `{ ; }`, `(n + 1) * 2`, `(interface{ M() })(x)`, and `func f() { type ( A int; B string ) }` |
| `stmtToExpr` & `parseSwitch` typing | In JS, `stmtToExpr` returns `stmt.expr` for `ExprStmt` and falls through returning `stmt` otherwise (`src/parser/statements.js` `stmtToExpr`), which `parseSwitch` relies on to inspect `tag?.kind === "DefineStmt"` for `switch v := x.(type)`. In Go, `IfStmt.Cond`/`ForStmt.Cond`/`SwitchStmt.Tag` have static type `ast.Expr`, so `parseSwitch` inspects `tagStmt ast.Stmt` for `*ast.ExprStmt`/`*ast.DefineStmt` holding `*ast.TypeSwitchExpr` BEFORE calling `stmtToExpr`, and `stmtToExpr` unwraps `*ast.ExprStmt` (and calls `p.err("expected expression")` on malformed non-`ExprStmt` headers). `for range xs {}` parses `range xs` as `*ast.RangeExpr` inside `*ast.ExprStmt`, so `stmtToExpr` unwraps it cleanly to `ForStmt.Cond` (JS `_parseSimpleStmtBody`'s `first.name === "range"` branch is unreachable because `range` lexes as `token.RANGE`) | Node probe on `for range xs {}`, `switch ; v := x.(type)`, `switch i := 0; v := x.(type)` and corpus grep across `test/unit/parser/*.test.js`, `test/unit/compiler/{lexer-parser,templ}.test.js` |
| UTF-16 column check in `_isExplicitSemi` | `_isExplicitSemi` (`src/parser/statements.js`) checks `this._sourceLines[tok.line - 1]?.[tok.col - 1] === ";"` using 1-based UTF-16 columns. Naive Go byte indexing `line[tok.Pos.Col-1]` mis-indexes non-ASCII lines like `if s := T{"é"}; s.X > 0 {}` (JS rejects at `1:32`) | Node probe on `package p; func f() { if s := T{"é"}; s.X > 0 {} }` → `Parse error at t.go:1:32: composite literal in if header must be parenthesized` |
| RE2 check | Zero RE2-incompatible regexes in `src/parser/{expressions,type-param-split,statements}.js` (none use regexes at all) | `grep -nE '\(\?[=!<]|\\[1-9]|/[a-z]*y[a-z]*' src/parser/{expressions,type-param-split,statements}.js` → 0 matches |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

- **Exact `Parser` field addition (`internal/parser/parser.go`, Task 2):** add `parenNode ast.Expr` to `Parser` (matching JS `this._parenNode`). Because every concrete `ast.Expr` is a pointer struct, `p.parenNode != nil && p.parenNode == expr` compares pointer identity safely without panicking.
- **Stub lifecycle (`internal/parser/stubs.go`):**
  - Entering `02-frontend/07` (end of `02-frontend/06`), `stubs.go` holds 6 stubs: `parseTopDecl`, `parseExpr`, `parseBracketList`, `bracketListTypes`, `parseTemplDecl`, `parseCssDecl`.
  - Task 2 adds `tryParseParenTypeLiteral() ast.Expr`, `parseParenInner() ast.Expr`, `parseBlock() *ast.Block`.
  - Task 3 removes `parseExpr`, adds `parseBracketPostfix(expr ast.Expr, start token.Pos, noCompLit bool) ast.Expr`, `parseCall(fn ast.Expr) *ast.CallExpr`.
  - Task 4 removes `parseBracketPostfix`, `parseBracketList`, `bracketListTypes`.
  - Task 5 removes `parseCall`, `tryParseParenTypeLiteral`, `parseParenInner`.
  - Task 8 removes `parseBlock`, adds `parseStmt() []ast.Stmt`.
  - Task 9 removes `parseStmt`, adds `parseVarDecl(topLevel bool) *ast.VarDecl`, `parseConstDecl() *ast.ConstDecl`, `parseTypeDecl() []*ast.TypeDecl`, `parseIf() *ast.IfStmt`, `parseFor() *ast.ForStmt`, `parseSwitch() ast.Stmt`, `parseSimpleStmt() ast.Stmt`.
  - Task 10 removes `parseIf`, `parseSimpleStmt`, adds **no-op** `rejectHeaderCompositeLit(keyword string, semis int, first ast.Stmt) {}` (must NOT panic/bail!).
  - Task 11 removes `parseFor`, `rejectHeaderCompositeLit`.
  - Task 12 removes `parseSwitch`. Leaving `02-frontend/07`, `stubs.go` holds exactly the 6 declaration/templ stubs (`parseTopDecl`, `parseVarDecl`, `parseConstDecl`, `parseTypeDecl`, `parseTemplDecl`, `parseCssDecl`) removed and deleted in `02-frontend/08`.
- **Reusable test harness:** Every task's tests reuse `newTestParser(t, src, opts...)` (defined in `internal/parser/core_test.go` in `02-frontend/06` Task 1) and `catchParseError` (`internal/parser/parser.go`) to drive unexported entry points (`p.parseExpr(0, false)`, `p.parseStmt()`, etc.) before `parseTopDecl` lands in `02-frontend/08`.
- **Speculative rollback (Task 5):** share `p.speculate(fn func() bool) bool` wrapping `catchParseError` while saving/restoring `p.pos` and `p.parenNode` for `looksLikeCompositeLitArg` and `looksLikeTypeLiteralStart`; `tryParseParenTypeLiteral` uses `catchParseError` directly and restores `p.pos`/`p.parenNode` only on failure or missing `)`.
- **Immutable AST & signatures:**
  - Generic `at[T ast.Node](node T, pos token.Pos) T` and `parsePrimary` stamp `StartPos` via `ast.SetStartPos` ONLY when `node.Pos().Line == 0`, so `(n + 1)` keeps `n`'s position while `(n + 1) * 2` starts at `(` (`test/unit/parser/positions.test.js` `"a parenthesised left operand starts at the parenthesis"`).
  - `FuncLit` populates `NamedReturns` from `02-frontend/06`'s `parseReturnType(false)` (cycle-free per `02-frontend/01`).
  - `CallExpr.Spread` is `nil` when no argument has `...`, otherwise `len(Spread) == len(Args)` with `Spread[i] == true` for each spread argument (`02-frontend/01`).
  - `parseStmt() []ast.Stmt` returns a slice (length 1 normally; N for local grouped `type (...)`), flattened by `parseBlock` and `parseCaseBody`; `LabeledStmt` takes `stmts[0]` (or empty `&ast.Block{Stmts: []ast.Stmt{}}` if empty).
  - `parseSwitch` inspects `tagStmt ast.Stmt` (`*ast.ExprStmt` holding `*ast.TypeSwitchExpr`, or `*ast.DefineStmt` with `*ast.TypeSwitchExpr` RHS) before extracting `SwitchStmt.Tag` via `stmtToExpr`, so both `switch v := x.(type)` and `switch ; v := x.(type)` stay cleanly typed.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program`.
- Go maps (`precTable`, `unaryOps`, `typeKeywords`, `builtinKeywords`, `tps*`, `stmtKeywords`, `stmtOnlyTokens`, `assignOps`) are read-only lookup tables; all emitted slices keep source order and are non-nil where JS emits `[]` (`CompositeLit.Elems`, `CallExpr.Args`, `InstantiationExpr.TypeArgs`, `Block.Stmts`, `ReturnStmt.Values`, `AssignStmt.{LHS,RHS}`, `DefineStmt.{LHS,RHS}`, `SwitchStmt.Cases`, `CaseClause.Stmts`, `TypeSwitchStmt.Cases`, `TypeSwitchCase.Stmts`).
- Composite literals inside `if`/`for`/`switch` headers follow `rejectHeaderCompositeLit`/`isCompositeLitContext` exactly.

### 3. Edge Cases & Error Handling
- **`isExplicitSemi` UTF-16 indexing:** index `p.sourceLines[tok.Pos.Line-1]` by UTF-16 code units (via `token.UTF16Len`) rather than UTF-8 bytes so headers with non-ASCII text (`if s := T{"é"}; s.X > 0 {}`, `if s := T{"😀"}; s.X > 0 {}`) still detect the explicit `;`.
- **Selector field token:** `parsePostfix` reads `SelectorExpr.Field` with `p.advance().Value` (NOT `expect(token.IDENT)`), preserving JS parity on keyword-named JS properties.
- **`InstantiationExpr` start position:** `classifyBracketList` sets `InstantiationExpr.StartPos` from `expr.Pos()` (NOT `start`), matching JS `_line: expr._line, _col: expr._col`.
- **Statement positions:** `parseStmt` unconditionally sets `StartPos` from its leading token on every returned stmt; `parseSimpleStmtRaw` unconditionally sets `StartPos` from its leading token (for `if`/`for`/`switch` `init`/`post`); direct `parseBlock()` calls (function/`if`/`for` bodies, and label-at-end-of-block empty `Block{EmptyStmt: false}`) and `else if` `parseIf()` leave `StartPos` zero, matching JS parity.
- **Multi-LHS assignment operator:** in `parseSimpleStmtBody`, when `COMMA` is seen, `op := p.advance()`: if `op.Kind == token.DEFINE` returns `*ast.DefineStmt`, else returns `*ast.AssignStmt{Op: "="}` (matching JS hardcoding `op: "="`).
- **Type-switch diagnostics:** `TypeSwitchStmt` preserves `AssignNode` (`lhs[0]`) and `parseTypeSwitchTypeList` attaches each case type's leading token `Pos` when `node.Pos().Line == 0`.
- **Unclosed switch body:** `parseCaseBody` loops `!p.check(token.CASE) && !p.check(token.DEFAULT) && !p.check(token.RBRACE)` without checking `EOF` (matching `src/parser/statements.js` `_parseCaseBody`): `parseStmt()` → `parseSimpleStmt()` → `parseExpr()` → `parsePrimary()` immediately bails on `EOF`, so no infinite loop is possible and truncated `switch { case 1:` matches JS's exact error message.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Every task compiles and passes `go test` sequentially with zero forward dependencies.

### Expressions, Brackets & Calls

- [ ] Task 1: `parseCompositeLit`, `at` position helper, and keyword tables (`internal/parser/expressions_primary.go`)
  - Files: `internal/parser/expressions_primary.go`, `internal/parser/expressions_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/expressions.js` (`TYPE_KEYWORDS`, `BUILTIN_KEYWORDS`, `at`, `parseCompositeLit`, `isTypeKeyword`, `isBuiltinKeyword`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `node._line === undefined` pos stamp | `ast.SetStartPos(n ast.Node, pos token.Pos)` (`internal/ast/ast.go`, `02-frontend/01`) |
      | `CompositeLit`, `KeyValueExpr` | `ast.CompositeLit{NodePos, TypeExpr ast.Node, Elems []ast.Expr}`, `ast.KeyValueExpr{NodePos, Key, Value ast.Expr}` (`internal/ast/exprs.go`) |
      | `parseExpr` | Stub `p.parseExpr(minPrec int, noCompLit bool) ast.Expr` (`internal/parser/stubs.go`, `02-frontend/06` Task 1) |
      | `peek`/`expect`/`check`/`match` | `Parser` methods (`internal/parser/parser.go`, `02-frontend/06` Task 1) |
    - Exact unexported tables, helper & methods in `internal/parser/expressions_primary.go`:
      - `typeKeywords`: read-only `map[string]bool` with all **21** names (`int`, `int8`, `int16`, `int32`, `int64`, `uint`, `uint8`, `uint16`, `uint32`, `uint64`, `uintptr`, `float32`, `float64`, `string`, `bool`, `any`, `byte`, `rune`, `error`, `complex64`, `complex128`).
      - `builtinKeywords`: read-only `map[string]bool` with all **14** names (`new`, `make`, `len`, `cap`, `append`, `delete`, `copy`, `print`, `println`, `panic`, `error`, `complex`, `real`, `imag`).
      - `func (p *Parser) isTypeKeyword(t token.Token) bool { return typeKeywords[t.Value] }`
      - `func (p *Parser) isBuiltinKeyword(t token.Token) bool { return builtinKeywords[t.Value] }`
      - `func at[T ast.Node](node T, pos token.Pos) T`:
        ```go
        if node.Pos().Line == 0 {
            ast.SetStartPos(node, pos)
        }
        return node
        ```
      - `func (p *Parser) parseCompositeLit(typeExpr ast.Node) *ast.CompositeLit`:
        - `open := p.peek()`, `p.expect(token.LBRACE)`, `elems := []ast.Expr{}` (non-nil!).
        - Loop `!p.check(token.RBRACE) && !p.check(token.EOF)`:
          - `elemStart := p.peek()`
          - If `p.check(token.LBRACE)`: `lit := p.parseCompositeLit(nil)`; if `p.match(token.COLON)` → `val` (`p.parseCompositeLit(nil)` if `check(LBRACE)` else `p.parseExpr(0, false)`), append `at(&ast.KeyValueExpr{Key: lit, Value: val}, elemStart.Pos)`; else append `lit`.
          - Else: `first := p.parseExpr(0, false)`; if `p.match(token.COLON)` → `val` (`p.parseCompositeLit(nil)` if `check(LBRACE)` else `p.parseExpr(0, false)`), append `at(&ast.KeyValueExpr{Key: first, Value: val}, elemStart.Pos)`; else append `first`.
          - `p.match(token.COMMA)`
        - `p.expect(token.RBRACE)`, `lit := &ast.CompositeLit{TypeExpr: typeExpr, Elems: elems}`.
        - If `typeExpr == nil` returns `at(lit, open.Pos)`; else returns `lit` (leaving `StartPos` zero so caller stamps type start!).
    - Gotchas: `CompositeLit.Elems` MUST be non-nil `[]ast.Expr{}`; `CompositeLit.TypeExpr` has type `ast.Node` (accepts `nil`, `ast.Expr`, or `ast.TypeNode`); `at` MUST NOT overwrite an existing `StartPos` (`Line != 0`).
    - Non-goals: expr-bearing composite lits (`Point{X: 1}`) depend on `parseExpr` and are tested in Task 3; `parsePrimary` lands in Task 2.
  - Test: `internal/parser/expressions_test.go` (reusing `newTestParser` from `core_test.go`) — `parseCompositeLit(nil)` on `"{}"` (non-nil empty `Elems`, `Pos == 1:1`), `"{{}}"` (outer `1:1`, inner `1:2`), `"{{}: {}}"` (`KeyValueExpr` at `1:2` with elided key `1:2` and value `1:6`); `parseCompositeLit(&ast.Ident{Name: "P"})` on `"{}"` leaves `StartPos.Line == 0`; `at` preserves non-zero `Pos` and stamps zero `Pos`; `isTypeKeyword` (21 true + `"foo"` false) and `isBuiltinKeyword` (14 true + `"len"` true + `"new"` true + `"foo"` false).
  - Done when: `go test -v ./internal/parser -run Expr` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 2: `parsePrimary` / `parsePrimaryInner` and `Parser.parenNode` (`internal/parser/expressions_primary.go`, `internal/parser/parser.go`, `internal/parser/stubs.go`)
  - Files: `internal/parser/expressions_primary.go`, `internal/parser/parser.go`, `internal/parser/stubs.go`, `internal/parser/expressions_test.go`
  - Spec:
    - Package `parser` (layer 6; add `fmt` import to `expressions_primary.go`).
    - JS anchors: `src/parser/expressions.js` (`parsePrimary`, `_parsePrimary`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `BasicLit`, `ImagLit`, `FuncLit`, `RangeExpr`, `Ident`, `TypeConversion` | `ast.*` (`internal/ast/exprs.go`) |
      | `parseType`, `parseStructType`, `parseInterfaceType`, `parseParamList`, `parseReturnType` | `Parser` methods (`internal/parser/{types,types_struct,types_iface,signatures}.go`, `02-frontend/06`) |
      | `this._parenNode` | Add `parenNode ast.Expr` field on `Parser` in `internal/parser/parser.go` |
      | `tryParseParenTypeLiteral`, `parseParenInner`, `parseBlock` | Temporary stubs added to `internal/parser/stubs.go` in this task (removed in Tasks 5 and 8) |
    - Exact additions:
      - In `internal/parser/parser.go`: add `parenNode ast.Expr` field to `Parser`.
      - In `internal/parser/stubs.go`: add bailing stubs `tryParseParenTypeLiteral() ast.Expr`, `parseParenInner() ast.Expr`, `parseBlock() *ast.Block`.
      - In `internal/parser/expressions_primary.go`:
        - `func (p *Parser) parsePrimary() ast.Expr`: `t := p.peek(); expr := p.parsePrimaryInner(); if expr.Pos().Line == 0 { ast.SetStartPos(expr, t.Pos) }; return expr`.
        - `func (p *Parser) parsePrimaryInner() ast.Expr`: exact switch on `t := p.peek()`:
          - `token.INT`: `p.advance(); return &ast.BasicLit{LitKind: "INT", Value: t.Value, Raw: t.Raw, Rune: t.Rune}`
          - `token.FLOAT`: `p.advance(); return &ast.BasicLit{LitKind: "FLOAT", Value: t.Value, Raw: t.Raw}`
          - `token.STRING`: `p.advance(); return &ast.BasicLit{LitKind: "STRING", Value: t.Value}`
          - `token.IMAG`: `p.advance(); return &ast.ImagLit{Value: t.Value, Raw: t.Raw}`
          - `token.LPAREN`: `p.advance(); expr := p.tryParseParenTypeLiteral(); if expr == nil { expr = p.parseParenInner() }; p.parenNode = expr; return expr`
          - `token.FUNC`, `token.ASYNC`: `isAsync := t.Kind == token.ASYNC; p.advance(); if isAsync { p.expect(token.FUNC) }; params := p.parseParamList(); ret, named := p.parseReturnType(false); body := p.parseBlock(); return &ast.FuncLit{Params: params, ReturnType: ret, NamedReturns: named, Body: body, Async: isAsync}`
          - `token.RANGE`: `p.advance(); return &ast.RangeExpr{Expr: p.parseExpr(0, true)}` (ALWAYS `noCompLit = true`!)
          - `t.Kind == token.IDENT || p.isTypeKeyword(t) || p.isBuiltinKeyword(t)`: `p.advance(); return &ast.Ident{Name: t.Value}`
          - `token.LBRACKET`, `token.MAP`: `typeExpr := p.parseType()`; if `p.check(token.LPAREN)` → `p.advance(); expr := p.parseExpr(0, false); p.expect(token.RPAREN); return &ast.TypeConversion{TargetType: typeExpr, Expr: expr}`; else `return p.parseCompositeLit(typeExpr)`.
          - `token.STRUCT`: `typeExpr := p.parseStructType()`; if `p.check(token.LPAREN)` → conversion; else `return p.parseCompositeLit(typeExpr)`.
          - `token.INTERFACE`: `targetType := p.parseInterfaceType(); p.expect(token.LPAREN); expr := p.parseExpr(0, false); p.expect(token.RPAREN); return &ast.TypeConversion{TargetType: targetType, Expr: expr}`.
          - `token.CHAN`: `p.err("channels are not supported in GoFront")`.
          - default: `p.err(fmt.Sprintf("Unexpected token in expression: '%s'", t.Value))`.
    - Gotchas: rune literal `'a'` has `t.Kind == token.INT`, `t.Rune == true`, `t.Raw == ""` (do NOT fabricate `Raw`); `token.RANGE` MUST pass `noCompLit = true` to `parseExpr`; `FuncLit` sets `Async` explicitly (`true`/`false`) and stores `NamedReturns` from `parseReturnType(false)`.
    - Non-goals: conversions/`range` tested in Task 3, paren forms/calls in Task 5, `FuncLit` bodies in Task 8.
  - Test: extend `internal/parser/expressions_test.go` — `parsePrimary` on `"017"` (`BasicLit{LitKind: "INT", Value: "0o17", Raw: "017", Rune: false}` at `1:1`), `"'a'"` (`BasicLit{LitKind: "INT", Value: "97", Raw: "", Rune: true}`), `"08.5"` (`BasicLit{LitKind: "FLOAT", Value: "8.5", Raw: "08.5"}`), `"\"hi\""` (`BasicLit{LitKind: "STRING", Value: "hi", Raw: ""}`), `"017i"` (`ImagLit{Value: "17", Raw: "017i"}`), `"int"` / `"make"` / `"new"` / `"foo"` → `*ast.Ident`, `"[]int{}"` / `"map[string]int{}"` / `"struct{ A int }{}"` → `*ast.CompositeLit` with `Pos == 1:1`, `"chan int"` → `ParseError` containing `"channels are not supported in GoFront"`, `"}"` → `ParseError` containing `"Unexpected token in expression: '}'"` (via `catchParseError`).
  - Done when: `go test -v ./internal/parser -run Expr` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: Precedence table, `parseExprList`, `parseExpr`, `parseUnary`, `parsePostfix`, and `isCompositeLitContext` (`internal/parser/expressions.go`)
  - Files: `internal/parser/expressions.go`, `internal/parser/stubs.go`, `internal/parser/expressions_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/expressions.js` (`PREC`, `UNARY_OPS`, `parseExprList`, `parseExpr`, `parseUnary`, `parsePostfix`, `isCompositeLitContext`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `exprToTypeNode(expr)` | `ExprToTypeNode(expr ast.Expr) ast.TypeNode` (`internal/parser/type_expr.go`, `02-frontend/06` Task 5) |
      | `parsePrimary`, `parseCompositeLit`, `at` | `internal/parser/expressions_primary.go` (Tasks 1–2) |
      | `BinaryExpr`, `UnaryExpr`, `AwaitExpr`, `TypeSwitchExpr`, `TypeAssertExpr`, `SelectorExpr` | `ast.*` (`internal/ast/exprs.go`) |
      | `_parseBracketPostfix`, `parseCall` | Temporary stubs added to `internal/parser/stubs.go` in this task (removed in Tasks 4–5) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseExpr`; **add** `parseBracketPostfix(expr ast.Expr, start token.Pos, noCompLit bool) ast.Expr` and `parseCall(fn ast.Expr) *ast.CallExpr`.
    - Exact unexported tables & methods in `internal/parser/expressions.go`:
      - `precTable = map[token.Kind]int{...}`: all **19** binary ops (`OR: 1`, `AND: 2`, `EQ/NEQ/LT/GT/LTE/GTE: 3`, `PLUS/MINUS/PIPE/CARET: 4`, `STAR/SLASH/PERCENT/LSHIFT/RSHIFT/AMP/AND_NOT: 5`).
      - `unaryOps = map[token.Kind]bool{token.NOT: true, token.MINUS: true, token.PLUS: true, token.CARET: true, token.AMP: true, token.STAR: true}`.
      - `func (p *Parser) parseExprList(noCompLit bool) []ast.Expr`: parses 1+ comma-separated `p.parseExpr(0, noCompLit)` (non-nil!).
      - `func (p *Parser) parseExpr(minPrec int, noCompLit bool) ast.Expr`: `start := p.peek().Pos`, `left := p.parseUnary(noCompLit)`, loops checking `prec := precTable[p.peek().Kind]`; breaks if `prec == 0 || prec <= minPrec`; `op := p.advance().Value`; `right := p.parseExpr(prec, noCompLit)`; `left = at(&ast.BinaryExpr{Left: left, Op: op, Right: right}, start)`.
      - `func (p *Parser) parseUnary(noCompLit bool) ast.Expr`: `t := p.peek()`; if `unaryOps[t.Kind]` → `op := p.advance().Value; return &ast.UnaryExpr{NodePos: ast.NodePos{StartPos: t.Pos}, Op: op, Operand: p.parseUnary(noCompLit)}`; if `t.Kind == token.AWAIT` → `p.advance(); return at(&ast.AwaitExpr{Expr: p.parseUnary(noCompLit)}, t.Pos)`; else `return p.parsePostfix(noCompLit)`.
      - `func (p *Parser) parsePostfix(noCompLit bool) ast.Expr`:
        - `start := p.peek().Pos`, `expr := p.parsePrimary()`, `parenOperand := p.parenNode != nil && p.parenNode == expr`.
        - Loop on `t := p.peek()`:
          - Check parenthesized composite-lit error BEFORE clearing `parenOperand`: if `t.Kind == token.LBRACE && !noCompLit && parenOperand` and (`p.isCompositeLitContext(expr)` or `idx, ok := expr.(*ast.IndexExpr); ok && ExprToTypeNode(idx) != nil`) → `p.err("cannot parenthesize type in composite literal")`.
          - Set `parenOperand = false`.
          - `token.DOT`: `p.advance()`; if `p.check(token.LPAREN)` → `p.advance()`; if `p.check(token.TYPE)` → `p.advance(); p.expect(token.RPAREN); expr = at(&ast.TypeSwitchExpr{Expr: expr}, start)` else `typ := p.parseType(); p.expect(token.RPAREN); expr = at(&ast.TypeAssertExpr{Expr: expr, Type: typ}, start)`; else `field := p.advance().Value; expr = at(&ast.SelectorExpr{Expr: expr, Field: field}, start)`.
          - `token.LBRACKET`: `expr = p.parseBracketPostfix(expr, start, noCompLit)`.
          - `token.LPAREN`: `expr = at(p.parseCall(expr), start)`.
          - `token.LBRACE` when `!noCompLit && p.isCompositeLitContext(expr)`: `expr = at(p.parseCompositeLit(expr), start)`.
          - else `break`.
      - `func (p *Parser) isCompositeLitContext(expr ast.Node) bool`: returns true for `*ast.Ident`, `*ast.SelectorExpr`, `*ast.TypeExpr`, `*ast.StructType`, `*ast.InstantiationExpr`.
    - Gotchas: selector field MUST use `p.advance().Value` (NOT `p.expect(token.IDENT)`) so keyword-named JS properties work; `parseExpr(0, true)` (`noCompLit == true`) stops before `{` on `Point{}`!
    - Non-goals: bracket indexing/slicing/instantiation lands in Task 4; calls and paren expressions land in Task 5.
  - Test: extend `internal/parser/expressions_test.go` — precedence/associativity `"a + b * c << 1 == d && e || f"` with exact `Pos` (leftmost operand); all 6 unary ops (`!`, `-`, `+`, `^`, `&`, `*`) and `await x` (`AwaitExpr` `Pos` at `await`); selectors `a.b.default` (keyword field!), type assertions `v.(int)`, type switch guard `v.(type)`; `[2+1]int` array length (`parseType` now works with `parseExpr`!); composite lits with expr elements/elided keys `Point{X: 1, Y: 2}`, `[]Point{{X: 1}}`, `map[P]int{{1}: 2}`, `noCompLit: true` stops before `{` on `Point{}`; conversions `[]byte(s)`, `struct{ A int }(v)`, `interface{ M() }(v)`; `range xs` (`RangeExpr` with `noCompLit: true` stopping before `{`).
  - Done when: `go test -v ./internal/parser -run 'Types|Expr'` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 4: Bracket postfix/rest, `parseBracketList`, `parseTypeOrExpr`, `bracketListTypes`, and `classifyBracketList` (`internal/parser/brackets.go`)
  - Files: `internal/parser/brackets.go`, `internal/parser/stubs.go`, `internal/parser/generics_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/expressions.js` (`_parseBracketPostfix`, `_parseBracketRest`, `parseBracketList`, `parseTypeOrExpr`, `_bracketListTypes`, `_classifyBracketList`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `{ node, isType }` | `bracketElem{node ast.Node, isType bool}` (`internal/parser/parser.go`, `02-frontend/06` Task 1) |
      | `exprToTypeNode(e)` | `ExprToTypeNode(expr ast.Expr) ast.TypeNode` (`internal/parser/type_expr.go`, `02-frontend/06` Task 5) |
      | `SliceExpr`, `IndexExpr`, `InstantiationExpr` | `ast.*` (`internal/ast/exprs.go`) |
      | `parseType`, `parseExpr`, `at` | `internal/parser/{types,expressions,expressions_primary}.go` |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseBracketPostfix`, `parseBracketList`, `bracketListTypes`.
    - Exact unexported methods in `internal/parser/brackets.go`:
      - `func (p *Parser) parseBracketPostfix(expr ast.Expr, start token.Pos, noCompLit bool) ast.Expr`:
        - `p.expect(token.LBRACKET)`
        - `var first *bracketElem`
        - If `!p.check(token.COLON)`: `e := p.parseTypeOrExpr(); first = &e`; if `!p.check(token.COLON)` → `elems := p.parseBracketRest(*first); return p.classifyBracketList(expr, start, elems, noCompLit)`; if `first.isType` → `p.err("unexpected type in slice expression")`.
        - `p.expect(token.COLON)`
        - `var low, high, max ast.Expr`; if `first != nil` `{ low = first.node.(ast.Expr) }`; if `!p.check(token.RBRACKET) && !p.check(token.COLON)` `{ high = p.parseExpr(0, false) }`; if `p.match(token.COLON)` `{ max = p.parseExpr(0, false) }`; `p.expect(token.RBRACKET)`; return `at(&ast.SliceExpr{Expr: expr, Low: low, High: high, Max: max}, start)`.
      - `func (p *Parser) parseBracketRest(first bracketElem) []bracketElem`: collects `first` plus `for p.match(token.COMMA) && !p.check(token.RBRACKET) { elems = append(elems, p.parseTypeOrExpr()) }`, `p.expect(token.RBRACKET)`, returns `elems`.
      - `func (p *Parser) parseBracketList() []bracketElem`: `p.expect(token.LBRACKET); return p.parseBracketRest(p.parseTypeOrExpr())`.
      - `func (p *Parser) parseTypeOrExpr() bracketElem`:
        - `start := p.pos; i := start; for i < len(p.tokens) && p.tokens[i].Kind == token.STAR { i++ }`.
        - If `i < len(p.tokens)` and `p.tokens[i].Kind` is `LBRACKET`/`MAP`/`STRUCT`/`INTERFACE`/`FUNC`: `typ := p.parseType()`; if `!p.check(token.LBRACE) && !p.check(token.LPAREN)` return `bracketElem{node: typ, isType: true}`; `p.pos = start`.
        - Return `bracketElem{node: p.parseExpr(0, false), isType: false}`.
      - `func (p *Parser) bracketListTypes(elems []bracketElem) []ast.TypeNode`: converts each element (`e.node.(ast.TypeNode)` if `e.isType`, else `ExprToTypeNode(e.node.(ast.Expr))`); if any is `nil` returns `nil`; returns non-nil `[]ast.TypeNode`.
      - `func (p *Parser) classifyBracketList(expr ast.Expr, start token.Pos, elems []bracketElem, noCompLit bool) ast.Expr`:
        - `single := len(elems) == 1 && !elems[0].isType`
        - `types := p.bracketListTypes(elems)`
        - If `single`:
          - `_, isIdent := expr.(*ast.Ident)`
          - `sel, isSel := expr.(*ast.SelectorExpr)`
          - `_, selBaseIdent := sel.Expr.(*ast.Ident)` (guarded by `isSel`)
          - `nameLike := isIdent || (isSel && selBaseIdent)`
          - `opensLit := p.check(token.LBRACE) && !noCompLit && nameLike`
          - If `!(opensLit && types != nil)` → return `at(&ast.IndexExpr{Expr: expr, Index: elems[0].node.(ast.Expr)}, start)`.
        - If `types == nil` → `p.err("expected type argument")`.
        - Return `&ast.InstantiationExpr{NodePos: ast.NodePos{StartPos: expr.Pos()}, Expr: expr, TypeArgs: types}` (uses `expr.Pos()`, NOT `start`!).
    - Gotchas: `bracketListTypes` MUST return `nil` (not empty slice) when any element has no type form (`typeArgs()` in `02-frontend/06` checks `args == nil`); `a[i,]` keeps `IndexExpr` (`single == true`); `a[[]int:2]` errors `"unexpected type in slice expression"`; `f[1, 2]` errors `"expected type argument"`.
    - Non-goals: calls `f(...)` and parenthesized expressions `(T)` land in Task 5.
  - Test: `internal/parser/generics_test.go` — `a[i]` / `a[i,]` / `m[*n]` / `x[i][j]` / `a[[]int{1}[0]]` → `*ast.IndexExpr`; `Id[[]int]` / `Mk[int, string]` / `f[*[3]int]` / `Id[interface{ M() int }]` / `Box[int]{1}` (`CompositeLit.TypeExpr` is `*ast.InstantiationExpr`) → `*ast.InstantiationExpr` (with `Pos == expr.Pos()`); `a[:]` / `a[1:2]` / `a[1:2:3]` → `*ast.SliceExpr`; `a[[]int:2]` → `"unexpected type in slice expression"`; `f[1, 2]` → `"expected type argument"`; `parseType` on `G[[2]int]` and `Box[Box[int]]` → `*ast.GenericTypeName`; `parseStructType` on `struct { Inner[int] }` → embedded `GenericTypeName`; `parseReturnType(false)` on `(Box[int])` → `*ast.GenericTypeName`.
  - Done when: `go test -v ./internal/parser -run 'Types|Generics'` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: `speculate`, `parseCall` (`CallExpr.Spread`), `looksLikeCompositeLitArg`, `parseParenInner`, `tryParseParenTypeLiteral`, and `looksLikeTypeLiteralStart` (`internal/parser/calls.go`)
  - Files: `internal/parser/calls.go`, `internal/parser/stubs.go`, `internal/parser/generics_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/expressions.js` (`parseCall`, `looksLikeCompositeLitArg`, `_parseParenInner`, `_tryParseParenTypeLiteral`, `_looksLikeTypeLiteralStart`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `try { ... } catch { ... }` for `ParseError` | `catchParseError(fn func()) (ParseError, bool)` (`internal/parser/parser.go`, `02-frontend/06` Task 1) |
      | `CallExpr`, `TypeExpr`, `TypeConversion` | `ast.CallExpr{NodePos, Func ast.Expr, Args []ast.Expr, Spread []bool}`, `ast.TypeExpr`, `ast.TypeConversion` (`internal/ast/{exprs,types}.go`) |
      | `parseType`, `parseFuncType`, `parseExpr`, `at` | `internal/parser/{types,expressions,expressions_primary}.go` |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseCall`, `tryParseParenTypeLiteral`, `parseParenInner`.
    - Exact unexported methods in `internal/parser/calls.go`:
      - `func (p *Parser) speculate(fn func() bool) (ok bool)`:
        ```go
        savedPos := p.pos
        savedParen := p.parenNode
        defer func() {
            p.pos = savedPos
            p.parenNode = savedParen
        }()
        _, caught := catchParseError(func() {
            ok = fn()
        })
        if caught {
            return false
        }
        return ok
        ```
      - `func (p *Parser) parseCall(fn ast.Expr) *ast.CallExpr`:
        - `p.expect(token.LPAREN)`, `args := []ast.Expr{}` (non-nil!), `var spread []bool` (remains `nil` unless some arg has `...`).
        - Helper `addArg(arg ast.Expr, hasSpread bool)`: appends `arg` to `args`; if `hasSpread`, allocates `make([]bool, len(args))` when `spread == nil` (else appends `true`) and sets `spread[len(args)-1] = true`; else if `spread != nil` appends `false`.
        - Loops while `!p.check(token.RPAREN)` with `do { ... } while p.match(token.COMMA)`:
          - If `p.check(token.RPAREN)` break (trailing comma).
          - `t := p.peek()`
          - If `p.looksLikeTypeLiteralStart() && !p.looksLikeCompositeLitArg()`:
            - `start := p.pos`, `typeNode := p.parseType()`.
            - If `p.check(token.LPAREN)`: `p.pos = start; arg := p.parseExpr(0, false); addArg(arg, p.match(token.ELLIPSIS))`.
            - Else: `addArg(at(&ast.TypeExpr{Type: typeNode}, t.Pos), false)`.
          - Else: `arg := p.parseExpr(0, false); addArg(arg, p.match(token.ELLIPSIS))`.
        - `p.expect(token.RPAREN)`, returns `&ast.CallExpr{Func: fn, Args: args, Spread: spread}`.
      - `func (p *Parser) looksLikeCompositeLitArg() bool`: `return p.speculate(func() bool { p.parseType(); return p.check(token.LBRACE) })`.
      - `func (p *Parser) parseParenInner() ast.Expr`: `expr := p.parseExpr(0, false); p.expect(token.RPAREN); return expr`.
      - `func (p *Parser) tryParseParenTypeLiteral() ast.Expr`:
        - If `!p.looksLikeTypeLiteralStart()` return `nil`.
        - `start := p.pos; savedParen := p.parenNode; var targetType ast.TypeNode`
        - `_, caught := catchParseError(func() { targetType = p.parseType() })`
        - If `caught || !p.check(token.RPAREN)` `{ p.pos = start; p.parenNode = savedParen; return nil }`.
        - `p.advance()` (consumes `)`).
        - If `p.check(token.LPAREN)`: `p.advance(); expr := p.parseExpr(0, false); p.expect(token.RPAREN); return &ast.TypeConversion{TargetType: targetType, Expr: expr}`.
        - Return `&ast.TypeExpr{Type: targetType}`.
      - `func (p *Parser) looksLikeTypeLiteralStart() bool`: skips leading `token.STAR` from `i := p.pos`; if `i < len(p.tokens)` and kind is `STRUCT`/`LBRACKET`/`MAP`/`INTERFACE` returns `true`; if kind != `FUNC` returns `false`; returns `p.speculate(func() bool { p.pos = i; p.parseFuncType(); return !p.check(token.LBRACE) })`.
    - Gotchas: `tryParseParenTypeLiteral` MUST NOT restore `p.pos` on success — only on `caught || !p.check(token.RPAREN)`; `CallExpr.Spread` MUST be `nil` when no arg has `...` and `len(Spread) == len(Args)` otherwise (including non-last spread `f(a..., b)` → `[]bool{true, false}`); `speculate` MUST save/restore `p.parenNode` as well as `p.pos`.
    - Non-goals: `FuncLit` bodies inside calls `(func() int { return 1 })()` are exercised once `parseBlock` lands in Task 8 (Task 5 exercises `(func() int)(fi)()` without a body).
  - Test: extend `internal/parser/generics_test.go` — `make([]int, 0)` (arg 0 is `*ast.TypeExpr` at `[`, `Spread == nil`), `f([]int{1})` (arg 0 is `*ast.CompositeLit`), `f([]byte(s)...)` (arg 0 is `*ast.TypeConversion`, `Spread == []bool{true}`), `f(a, b...)` (`Spread == []bool{false, true}`), `f(a..., b)` (`Spread == []bool{true, false}`), `f(len(m), m[*n])` (arg 1 is `*ast.IndexExpr`), `(*T)(x)` (`*ast.CallExpr` at `(` with `*ast.UnaryExpr` callee), `(*[]int)(nil)` / `(interface{ M() })(x)` / `(func() int)(fi)()` (`*ast.TypeConversion`), `([]int)` (`*ast.TypeExpr`), `(n + 1) * 2` (outer `BinaryExpr` `Pos` at `(`, inner `n + 1` `Pos` at `n` per `test/unit/parser/positions.test.js`); parenthesized composite-literal errors `(P){1}`, `([]int){1}`, `(Box[int]){1}`, `(a[i]){1}` → `"cannot parenthesize type in composite literal"`, and control `f((m[0]){1})` → `"expected ')'"` (`test/unit/parser/type-args.test.js`).
  - Done when: `go test -v ./internal/parser -run 'Expr|Generics'` and `go vet . ./cmd/... ./internal/...` pass

### Type-Parameter Split (`type_param_split`)

- [ ] Task 6: `type_param_split` part 1 — tables, shape node type, `splitName`, and `isTypeElem` (`internal/parser/type_param_split.go`)
  - Files: `internal/parser/type_param_split.go`, `internal/parser/type_param_split_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/type-param-split.js` (`PRECEDENCE`, `UNARY`, `TYPE_LITERAL_START`, `TYPE_START`, `GROUP_OPEN`, `GROUP_CLOSE`, `STOP`, `OTHER`, `NAME`, `splitName`, `isTypeElem`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `T.*` token kinds | `token.Kind` constants (`internal/token/token.go`) |
    - Exact unexported types, tables & functions in `internal/parser/type_param_split.go`:
      - Read-only token tables: `tpsPrecedence` (all **19** binary ops, 1..5), `tpsUnary` (6: `PLUS`, `MINUS`, `NOT`, `CARET`, `AMP`, `STAR`), `tpsTypeLiteralStart` (6: `LBRACKET`, `MAP`, `STRUCT`, `INTERFACE`, `FUNC`, `CHAN`), `tpsTypeStart` (9: `tpsTypeLiteralStart` + `IDENT`, `STAR`, `LPAREN`), `tpsGroupOpen` (`LPAREN`, `LBRACKET`, `LBRACE`), `tpsGroupClose` (`RPAREN`, `RBRACKET`, `RBRACE`), `tpsStop` (6: `tpsGroupClose` + `COMMA`, `SEMICOLON`, `EOF`).
      - `type shapeKind uint8` (`shapeOther`, `shapeName`, `shapeBinary`, `shapeCall`, `shapeParen`, `shapeType`, `shapeTilde`).
      - `type shapeNode struct { kind shapeKind; op token.Kind; x, y *shapeNode; args []*shapeNode; ellipsis bool }`.
      - Shared singletons `shapeOtherNode = &shapeNode{kind: shapeOther}` and `shapeNameNode = &shapeNode{kind: shapeName}` (never mutated!).
      - `type splitResult uint8` (`splitNone`, `splitNameOnly`, `splitDone`).
      - `func splitName(x *shapeNode, force bool) splitResult`:
        - `shapeName` → `splitNameOnly`.
        - `shapeCall` → `splitDone` iff `len(x.args) == 1 && !x.ellipsis && (force || isTypeElem(x.args[0]))`, else `splitNone`.
        - `shapeBinary`: if `x.op == token.STAR` → `splitDone` iff `x.x.kind == shapeName && (force || isTypeElem(x.y))`, else `splitNone`; if `x.op == token.PIPE` → `splitDone` iff `splitName(x.x, force || isTypeElem(x.y)) == splitDone`, else `splitNone`; else `splitNone`.
        - default → `splitNone`.
      - `func isTypeElem(x *shapeNode) bool`: `shapeType`/`shapeTilde` → `true`; `shapeParen` → `isTypeElem(x.x)`; `shapeBinary` → `isTypeElem(x.x) || isTypeElem(x.y)`; else `false`.
    - Gotchas: `splitName` on `PIPE` passes `force || isTypeElem(x.y)` into the recursive call on `x.x` (so `[T (int) | ~string]` splits even though `(int)` alone is not a type element!).
    - Non-goals: `opensTypeParams` and `exprShape` land in Task 7.
  - Test: `internal/parser/type_param_split_test.go` — unit assertions on `isTypeElem` (`shapeType -> true`, `shapeTilde -> true`, `shapeParen(shapeType) -> true`, `shapeOther -> false`, `shapeBinary(other, tilde) -> true`) and `splitName` (`shapeName -> splitNameOnly`, `call(1 arg, type, !ellipsis) -> splitDone`, `call(1 arg, other, force=false) -> splitNone`, `call(1 arg, other, force=true) -> splitDone`, `call(1 arg, type, ellipsis=true) -> splitNone`, `binary(STAR, name, type) -> splitDone`, `binary(STAR, name, other, force=false) -> splitNone`, `binary(PIPE, call(name, other), tilde) -> splitDone`).
  - Done when: `go test -v ./internal/parser -run TypeParamSplit` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 7: `type_param_split` part 2 — `opensTypeParams` and `exprShape` (`internal/parser/type_param_split_shape.go`, `internal/parser/type_param_split.go`)
  - Files: `internal/parser/type_param_split_shape.go`, `internal/parser/type_param_split.go`, `internal/parser/type_param_split_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/type-param-split.js` (`opensTypeParams`, `ExprShape`: `peek`, `binary`, `unary`, `primary`, `operand`, `call`, `skipType`, `skipTypeName`, `skipGroup`).
    - Existing Go dependencies (Task 6): `tps*` tables, `shapeNode`, `shapeOtherNode`, `shapeNameNode`, `splitName`, `splitDone`, `splitNameOnly` (`internal/parser/type_param_split.go`).
    - Exact unexported function in `internal/parser/type_param_split.go`:
      - `func opensTypeParams(tokens []token.Token, lbrack int) bool`:
        - Bounds check: if `lbrack+1 >= len(tokens) || tokens[lbrack+1].Kind != token.IDENT` return `false`.
        - If `lbrack+2 < len(tokens) && tokens[lbrack+2].Kind == token.LBRACKET` return `true` (`[T []int]`, `[T [2]int]`).
        - `scan := exprShape{tokens: tokens, pos: lbrack + 1}`, `x := scan.binary(1)`, `next := scan.peek()`, `split := splitName(x, next == token.COMMA)`, return `split == splitDone || (split == splitNameOnly && next != token.RBRACKET)`.
    - Exact unexported struct & methods in `internal/parser/type_param_split_shape.go`:
      - `type exprShape struct { tokens []token.Token; pos int }`
      - `peek() token.Kind`: returns `token.EOF` if `s.pos >= len(s.tokens)` else `s.tokens[s.pos].Kind`.
      - `binary(minPrec int) *shapeNode`: `x := s.unary()`; loops `op := s.peek(); prec := tpsPrecedence[op]; if prec == 0 || prec < minPrec { return x }; s.pos++; x = &shapeNode{kind: shapeBinary, op: op, x: x, y: s.binary(prec + 1)}`.
      - `unary() *shapeNode`: `t := s.peek()`; if `t != token.TILDE && !tpsUnary[t]` returns `s.primary()`; `s.pos++; s.unary()`; returns `&shapeNode{kind: shapeTilde}` if `t == token.TILDE` else `shapeOtherNode`.
      - `primary() *shapeNode`: `x := s.operand()`; loops on `t := s.peek()`: `LPAREN` → `x = s.call(x)`; `LBRACKET`/`LBRACE` → `s.skipGroup(); x = shapeOtherNode`; `DOT` → `s.pos++; if s.peek() == token.LPAREN { s.skipGroup() } else if s.pos < len(s.tokens) { s.pos++ }; x = shapeOtherNode`; else `return x`.
      - `operand() *shapeNode`: `t := s.peek()`; `LPAREN` → `s.pos++; x := s.binary(1); if s.peek() != token.RPAREN { return shapeOtherNode }; s.pos++; return &shapeNode{kind: shapeParen, x: x}`; `tpsTypeLiteralStart[t]` → `s.skipType(); return &shapeNode{kind: shapeType}`; `tpsStop[t]` → `return shapeOtherNode` (MUST NOT advance `s.pos`!); else `s.pos++`, return `shapeNameNode` if `t == token.IDENT` else `shapeOtherNode`.
      - `call(fun *shapeNode) *shapeNode`: `s.pos++`, `args := []*shapeNode{}`, `ellipsis := false`; loops `!ellipsis && s.peek() != token.RPAREN && s.peek() != token.EOF`: appends `s.binary(1)`, sets `ellipsis = s.peek() == token.ELLIPSIS` (advancing if true), breaks if `s.peek() != token.COMMA`, else `s.pos++`; if `s.peek() == token.RPAREN { s.pos++ }`; returns `&shapeNode{kind: shapeCall, args: args, ellipsis: ellipsis}` iff `fun == shapeNameNode`, else `shapeOtherNode`.
      - `skipType()`: switches on `t := s.peek()`:
        - `STRUCT`, `INTERFACE`, `MAP`: `s.pos++; s.skipGroup(); if t == token.MAP { s.skipType() }`
        - `FUNC`: `s.pos++; s.skipGroup(); if s.peek() == token.LPAREN { s.skipGroup() } else if tpsTypeStart[s.peek()] { s.skipType() }`
        - `LBRACKET`, `LPAREN`: `s.skipGroup(); if t == token.LBRACKET { s.skipType() }`
        - `STAR`, `CHAN`: `s.pos++; s.skipType()`
        - `IDENT`: `s.skipTypeName()`
      - `skipTypeName()`: `s.pos++`; if `s.peek() == token.DOT` `{ s.pos += 2 }` (guard `if s.pos > len(s.tokens) { s.pos = len(s.tokens) }`); if `s.peek() == token.LBRACKET` `{ s.skipGroup() }`.
      - `skipGroup()`: if `!tpsGroupOpen[s.peek()]` return; `depth := 0`; loops `for ; s.pos < len(s.tokens); s.pos++`: `t := s.tokens[s.pos].Kind`; if `t == token.EOF` return; if `tpsGroupOpen[t]` `depth++`; else if `tpsGroupClose[t]` `{ depth--; if depth == 0 { s.pos++; return } }`.
    - Gotchas:
      - Guard `s.pos < len(s.tokens)` everywhere so malformed/truncated bracket headers never panic.
      - `unary()` (`src/parser/type-param-split.js` `ExprShape.unary`) MUST advance AND recurse `s.unary()` before returning.
      - `binary(minPrec)` (`ExprShape.binary`) loops while `prec >= minPrec` (stops on `prec < minPrec`) and recurses `s.binary(prec + 1)` (unlike `parseExpr`'s `<= minPrec` / `parseExpr(prec)`).
      - `operand()` (`ExprShape.operand`) MUST NOT advance `s.pos` when `tpsStop[t]` is true.
    - Non-goals: `parseTypeDecl` calling `opensTypeParams` lands in `02-frontend/08` Task 2.
  - Test: extend `internal/parser/type_param_split_test.go` — port EVERY `opensTypeParams` case from `test/unit/parser/type-args.test.js`:
    - `true`: `[T any]`, `[T []int]`, `[T [2]int]`, `[T ~int]`, `[T, U any]`, `[T *int,]`, `[T *int | ~string]`, `[T (int) | ([]int)]`, `[T (int) | (map[int]int)]`, `[T (int) | (struct{ a int })]`, `[T (int) | (func())]`, `[T (int) | (interface{ ~int })]`, `[T (int) | (([]int))]`, `[T *([]int)]`, `[T (*int) | ~string]`, `[T (int), U int]`, `[T ([]int)]`, `[T (func(int) int)]`, `[T Pair[int, string] | int]`.
    - `false`: `[N]`, `[N + 1]`, `[N * M]`, `[T *int]`, `[T (int)]`, `[T (int) | string]`, `[T (*int)]`, `[T (int) | *[]int]`, `[T *int | *[]int]`, `[T *int | (*[]int)]`, `[T (int) | (*[]int)]`, `[T (int) | (string)]`, `[T * (int) | string]`, `[(2)]`, `[N * (N)]`, `[N | (N)]`, `[N(M) | 3]`, `[N.x]`, truncated `"[T"`.
  - Done when: `go test -v ./internal/parser -run 'Generics|TypeParamSplit'` and `go vet . ./cmd/... ./internal/...` pass

### Statements

- [ ] Task 8: Statement tables, `bracketDelta`, `parseBlock`, `parseDefer`, and `parseReturn` (`internal/parser/statements.go`)
  - Files: `internal/parser/statements.go`, `internal/parser/stubs.go`, `internal/parser/statements_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/statements.js` (`STMT_KEYWORDS`, `STMT_ONLY_TOKENS`, `OPEN_BRACKETS`, `CLOSE_BRACKETS`, `bracketDelta`, `ASSIGN_OPS`, `parseBlock`, `parseDefer`, `parseReturn`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `Block`, `DeferStmt`, `ReturnStmt` | `ast.Block{NodePos, Stmts []ast.Stmt, EmptyStmt bool}`, `ast.DeferStmt{NodePos, Call ast.Expr}`, `ast.ReturnStmt{NodePos, Values []ast.Expr}` (`internal/ast/stmts.go`) |
      | `parseExpr`, `parseExprList` | `internal/parser/expressions.go` (Task 3) |
      | `parseStmt` | Temporary stub `parseStmt() []ast.Stmt` added to `internal/parser/stubs.go` in this task (removed in Task 9) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseBlock`; **add** `parseStmt() []ast.Stmt`.
    - Exact unexported tables, helper & methods in `internal/parser/statements.go`:
      - `stmtKeywords` (**16** kinds: `VAR`, `CONST`, `TYPE`, `IF`, `ELSE`, `FOR`, `RETURN`, `BREAK`, `CONTINUE`, `SWITCH`, `CASE`, `DEFAULT`, `SELECT`, `DEFER`, `GO`, `FALLTHROUGH`).
      - `stmtOnlyTokens` (**32** kinds: all 16 `stmtKeywords` + `SEMICOLON`, `ASSIGN`, `DEFINE`, all 11 op-assigns `PLUS_ASSIGN`..`RSHIFT_ASSIGN`, `INC`, `DEC`).
      - `assignOps` (**12** kinds: `ASSIGN` + all 11 op-assigns).
      - `func bracketDelta(k token.Kind) int`: `+1` for `LBRACE`/`LPAREN`/`LBRACKET`, `-1` for `RBRACE`/`RPAREN`/`RBRACKET`, else `0`.
      - `func (p *Parser) parseBlock() *ast.Block`: `p.expect(token.LBRACE)`, `stmts := []ast.Stmt{}` (non-nil!), loop `!p.check(token.RBRACE) && !p.check(token.EOF)` appending `p.parseStmt()...` and calling `p.semi()`, `p.expect(token.RBRACE)`, returns `&ast.Block{Stmts: stmts}` (leaves `StartPos` zero!).
      - `func (p *Parser) parseDefer() *ast.DeferStmt`: `p.expect(token.DEFER); return &ast.DeferStmt{Call: p.parseExpr(0, false)}`.
      - `func (p *Parser) parseReturn() *ast.ReturnStmt`: `p.expect(token.RETURN)`; if `p.check(token.SEMICOLON) || p.check(token.RBRACE)` returns `&ast.ReturnStmt{Values: []ast.Expr{}}` (non-nil!); else returns `&ast.ReturnStmt{Values: p.parseExprList(false)}`.
    - Gotchas: `Block.Stmts` and `ReturnStmt.Values` MUST be non-nil `[]ast.Stmt{}` / `[]ast.Expr{}` when empty; direct `parseBlock()` leaves `StartPos` zero (matching JS parity for func/`if`/`for` bodies).
    - Non-goals: non-empty blocks and `FuncLit` bodies with statements are tested in Task 9 once `parseStmt` lands.
  - Test: `internal/parser/statements_test.go` — `parseBlock` on `"{}"` (non-nil empty `Stmts`, `EmptyStmt: false`, zero `Pos`); `parseDefer` on `"defer f(1)"` (`*ast.DeferStmt` with `*ast.CallExpr`); `parseReturn` on `"return"` / `"return}"` (non-nil empty `Values`), `"return 1, 2"` (2 values); `parseExpr` on `"func() {}"` (`FuncLit` with empty `*ast.Block` and `Async: false`) and `"async func(x int) (r int) {}"` (`Async: true`, `NamedReturns` populated); `bracketDelta` on all 6 bracket tokens + `IDENT`.
  - Done when: `go test -v ./internal/parser -run Stmt` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 9: `parseStmt` / `parseStmtInner` dispatch, empty `;`, branch statements, `go`/`select` errors, and labels (`internal/parser/statements.go`)
  - Files: `internal/parser/statements.go`, `internal/parser/stubs.go`, `internal/parser/statements_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/statements.js` (`PARSE_STMT_DELEGATE`, `parseStmt`, `_parseStmt`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `Block`, `BranchStmt`, `LabeledStmt` | `ast.Block{EmptyStmt}`, `ast.BranchStmt{Keyword, Label}`, `ast.LabeledStmt{Label, Body}` (`internal/ast/stmts.go`) |
      | `stmt._line = t.line; stmt._col = t.col` | `ast.SetStartPos(s, t.Pos)` (`internal/ast/ast.go`, `02-frontend/01`) |
      | `parseVarDecl`, `parseConstDecl`, `parseTypeDecl`, `parseIf`, `parseFor`, `parseSwitch`, `parseSimpleStmt` | Temporary stubs added to `internal/parser/stubs.go` in this task (removed in Tasks 10–12 and `02-frontend/08` Tasks 2, 5) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseStmt`; **add** `parseVarDecl(topLevel bool) *ast.VarDecl`, `parseConstDecl() *ast.ConstDecl`, `parseTypeDecl() []*ast.TypeDecl`, `parseIf() *ast.IfStmt`, `parseFor() *ast.ForStmt`, `parseSwitch() ast.Stmt`, `parseSimpleStmt() ast.Stmt`.
    - Exact unexported methods added to `internal/parser/statements.go`:
      - `func (p *Parser) parseStmt() []ast.Stmt`: `t := p.peek(); stmts := p.parseStmtInner(t); for _, s := range stmts { ast.SetStartPos(s, t.Pos) }; return stmts` (unconditionally overwrites `StartPos` on every returned stmt, matching JS!).
      - `func (p *Parser) parseStmtInner(t token.Token) []ast.Stmt`: exact switch on `t.Kind`:
        - `token.VAR`: `return []ast.Stmt{p.parseVarDecl(false)}`
        - `token.CONST`: `return []ast.Stmt{p.parseConstDecl()}`
        - `token.TYPE`: `decls := p.parseTypeDecl(); out := make([]ast.Stmt, len(decls)); for i, d := range decls { out[i] = d }; return out`
        - `token.RETURN`: `return []ast.Stmt{p.parseReturn()}`
        - `token.DEFER`: `return []ast.Stmt{p.parseDefer()}`
        - `token.IF`: `return []ast.Stmt{p.parseIf()}`
        - `token.FOR`: `return []ast.Stmt{p.parseFor()}`
        - `token.SWITCH`: `return []ast.Stmt{p.parseSwitch()}`
        - `token.LBRACE`: `return []ast.Stmt{p.parseBlock()}`
        - `token.SEMICOLON`: `p.advance(); return []ast.Stmt{&ast.Block{Stmts: []ast.Stmt{}, EmptyStmt: true}}`
        - `token.BREAK`, `token.CONTINUE`: `kw := p.advance().Value; label := ""; if p.check(token.IDENT) { label = p.advance().Value }; p.semi(); return []ast.Stmt{&ast.BranchStmt{Keyword: kw, Label: label}}`
        - `token.FALLTHROUGH`: `p.advance(); p.semi(); return []ast.Stmt{&ast.BranchStmt{Keyword: "fallthrough"}}`
        - `token.GOTO`: `p.advance(); label := p.expect(token.IDENT).Value; p.semi(); return []ast.Stmt{&ast.BranchStmt{Keyword: "goto", Label: label}}`
        - `token.GO`: `p.err("goroutines are not supported in GoFront"); return nil`
        - `token.SELECT`: `p.err("select statement is not supported in GoFront (no channels)"); return nil`
        - `token.IDENT` when `p.check2(token.COLON)`: `label := p.advance().Value; p.advance()`; if `p.check(token.RBRACE) || p.check(token.CASE) || p.check(token.DEFAULT)` → `body = &ast.Block{Stmts: []ast.Stmt{}}` (zero `Pos`, `EmptyStmt: false`!); else `stmts := p.parseStmt(); if len(stmts) > 0 { body = stmts[0] } else { body = &ast.Block{Stmts: []ast.Stmt{}} }`; `return []ast.Stmt{&ast.LabeledStmt{Label: label, Body: body}}`.
        - default: `return []ast.Stmt{p.parseSimpleStmt()}`.
    - Gotchas: `parseStmt` MUST unconditionally call `ast.SetStartPos(s, t.Pos)` (unlike `at`!), so a nested `{ }` statement inside a block carries `{`'s `Pos` while a label-at-end-of-block empty `Block` keeps zero `Pos` and `EmptyStmt: false`, and `;` gets `EmptyStmt: true` with `;`'s `Pos`; `BranchStmt.Label` uses `""` when absent (omitted in JSON).
    - Non-goals: `if`/`for`/`switch`/simple statements land in Tasks 10–12; `var`/`const`/`type` decls land in `02-frontend/08`.
  - Test: extend `internal/parser/statements_test.go` — `parseBlock` on `"{ ; ;; { } return 1 }"` (verifying `EmptyStmt: true` at `;` positions, nested `{ }` block carries `{`'s `Pos` with `EmptyStmt: false`, `ReturnStmt` carries `return`'s `Pos`), `parseExpr` on `"func() int { return 1 }"` (non-empty `FuncLit` body), `parseBlock` on `"{ L: ; }"` (`LabeledStmt.Body` is `*ast.Block{EmptyStmt: true}` with `;`'s `Pos`), `"{ L: }"` (`LabeledStmt.Body` is `*ast.Block{EmptyStmt: false}` with zero `Pos`), `"{ break; break outer; continue; continue outer; fallthrough; goto done }"`, `"go f()"` → `"goroutines are not supported in GoFront"`, `"select {}"` → `"select statement is not supported in GoFront (no channels)"`.
  - Done when: `go test -v ./internal/parser -run Stmt` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 10: `parseIf` (incl. `if ; cond`), `parseSimpleStmt` / `parseSimpleStmtRaw` / `parseSimpleStmtBody`, and `stmtToExpr` (`internal/parser/statements_simple.go`)
  - Files: `internal/parser/statements_simple.go`, `internal/parser/stubs.go`, `internal/parser/statements_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/statements.js` (`parseIf`, `parseSimpleStmt`, `parseSimpleStmtRaw`, `_parseSimpleStmtBody`, `stmtToExpr`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `IfStmt`, `DefineStmt`, `AssignStmt`, `IncDecStmt`, `ExprStmt` | `ast.*` (`internal/ast/stmts.go`) |
      | `assignOps`, `parseBlock` | `internal/parser/statements.go` (Task 8) |
      | `parseExpr`, `parseExprList` | `internal/parser/expressions.go` (Task 3) |
      | `_rejectHeaderCompositeLit` | **No-op** stub `func (p *Parser) rejectHeaderCompositeLit(keyword string, semis int, first ast.Stmt) {}` added to `internal/parser/stubs.go` in this task (implemented in Task 11) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseIf`, `parseSimpleStmt`; **add no-op** `func (p *Parser) rejectHeaderCompositeLit(keyword string, semis int, first ast.Stmt) {}` (MUST NOT panic/bail!).
    - Exact unexported methods in `internal/parser/statements_simple.go`:
      - `func (p *Parser) parseIf() *ast.IfStmt`:
        - `p.expect(token.IF)`, `var init ast.Stmt`, `var cond ast.Expr`.
        - If `p.check(token.SEMICOLON)`: `p.advance(); cond = p.parseExpr(0, true)`.
        - Else: `first := p.parseSimpleStmtRaw(true)`; `p.rejectHeaderCompositeLit("if", 0, first)`; if `p.check(token.SEMICOLON) && p.peek2().Kind != token.LBRACE` `{ p.advance(); init = first; cond = p.parseExpr(0, true) }` else `{ p.match(token.SEMICOLON); cond = p.stmtToExpr(first) }`.
        - `body := p.parseBlock()`, `p.match(token.SEMICOLON)` (auto-inserted `;` before `else`).
        - `var elseBody ast.Stmt`; if `p.match(token.ELSE)` `{ if p.check(token.IF) { elseBody = p.parseIf() } else { elseBody = p.parseBlock() } }` (leaves `else if` `StartPos` zero, matching JS!).
        - Return `&ast.IfStmt{Init: init, Cond: cond, Body: body, ElseBody: elseBody}`.
      - `func (p *Parser) parseSimpleStmt() ast.Stmt { return p.parseSimpleStmtRaw(false) }`
      - `func (p *Parser) parseSimpleStmtRaw(noCompLit bool) ast.Stmt`: `start := p.peek().Pos; stmt := p.parseSimpleStmtBody(noCompLit); ast.SetStartPos(stmt, start); return stmt`.
      - `func (p *Parser) parseSimpleStmtBody(noCompLit bool) ast.Stmt`:
        - `first := p.parseExpr(0, noCompLit)`, `t := p.peek()`.
        - `token.COMMA`: collects `lhs := []ast.Expr{first}` while `p.match(token.COMMA)` appending `p.parseExpr(0, noCompLit)`; `op := p.advance()`; `rhs := p.parseExprList(noCompLit)`; if `op.Kind == token.DEFINE` returns `&ast.DefineStmt{LHS: lhs, RHS: rhs}`; else returns `&ast.AssignStmt{LHS: lhs, Op: "=", RHS: rhs}`.
        - `token.DEFINE`: `p.advance(); return &ast.DefineStmt{LHS: []ast.Expr{first}, RHS: p.parseExprList(noCompLit)}`.
        - `assignOps[t.Kind]`: `op := p.advance().Value; return &ast.AssignStmt{LHS: []ast.Expr{first}, Op: op, RHS: p.parseExprList(noCompLit)}`.
        - `token.INC`, `token.DEC`: `op := p.advance().Value; return &ast.IncDecStmt{Expr: first, Op: op}`.
        - else: `return &ast.ExprStmt{Expr: first}`.
      - `func (p *Parser) stmtToExpr(stmt ast.Stmt) ast.Expr`: if `stmt == nil` return `nil`; if `es, ok := stmt.(*ast.ExprStmt); ok` return `es.Expr`; `p.err("expected expression"); return nil`.
    - Gotchas: `else if` calls `p.parseIf()` directly (NOT `parseStmt()`), so its `StartPos` stays zero (`Line == 0`); `rejectHeaderCompositeLit` MUST be a no-op stub in this task; `parseSimpleStmtBody` multi-LHS non-`:=` hardcodes `Op: "="`.
    - Non-goals: composite-lit header rejection (`if s := T{}; s.X > 0 {}`) lands in Task 11.
  - Test: extend `internal/parser/statements_test.go` — `if x > 0 { ; }`, `if a := 1; a > 0 { } else if b { } else { }` (`Init` has `a`'s `Pos`, `else if` `*ast.IfStmt` has zero `Pos`, `Body`/`ElseBody` `*ast.Block` have zero `Pos`), `if ; cond { }` (`Init == nil`, `Cond == Ident("cond")`), `if ; ; x { }` → `ParseError` (`"Unexpected token in expression: ';'"`), `if ;\ncond { }` vs `if ok { f() }`; simple stmts: `a, b := 1, 2`, `a, b = 1, 2`, `x += 3`, `x &^= 1`, `x++`, `x--`, `f()`.
  - Done when: `go test -v ./internal/parser -run Stmt` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 11: `parseFor`, `isRangeStmt`, `rejectHeaderCompositeLit`, UTF-16 `isExplicitSemi`, and brace/header helpers (`internal/parser/statements_for.go`)
  - Files: `internal/parser/statements_for.go`, `internal/parser/stubs.go`, `internal/parser/statements_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `fmt`, `unicode/utf8`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/statements.js` (`parseFor`, `_rejectHeaderCompositeLit`, `_closingBrace`, `_isExplicitSemi`, `_headerContinues`, `isRangeStmt`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | UTF-16 code-unit length | `token.UTF16Len(r rune) int` (`internal/token/token.go`, `02-frontend/01`) |
      | `ForStmt`, `DefineStmt`, `AssignStmt`, `RangeExpr` | `ast.*` (`internal/ast/{stmts,exprs}.go`) |
      | `stmtKeywords`, `stmtOnlyTokens`, `bracketDelta`, `parseBlock` | `internal/parser/statements.go` (Task 8) |
      | `parseSimpleStmtRaw`, `stmtToExpr` | `internal/parser/statements_simple.go` (Task 10) |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseFor` and the no-op `rejectHeaderCompositeLit`.
    - Exact unexported methods & helper in `internal/parser/statements_for.go`:
      - `func (p *Parser) parseFor() *ast.ForStmt`:
        - `p.expect(token.FOR)`.
        - Infinite loop (`check(LBRACE)`): `&ast.ForStmt{Body: p.parseBlock()}`.
        - `var first ast.Stmt`; if `!p.check(token.SEMICOLON)`: `first = p.parseSimpleStmtRaw(true)`; `p.rejectHeaderCompositeLit("for", 1, first)`; if `p.check(token.LBRACE)`: if `p.isRangeStmt(first)` → `&ast.ForStmt{Init: first, Body: p.parseBlock()}`; else → `&ast.ForStmt{Cond: p.stmtToExpr(first), Body: p.parseBlock()}`.
        - 3-clause: `p.expect(token.SEMICOLON)`; `var cond ast.Expr`; if `!p.check(token.SEMICOLON)` `{ cond = p.parseExpr(0, true) }`; `p.expect(token.SEMICOLON)`; `var post ast.Stmt`; if `!p.check(token.LBRACE)` `{ post = p.parseSimpleStmtRaw(true) }`; return `&ast.ForStmt{Init: first, Cond: cond, Post: post, Body: p.parseBlock()}`.
      - `func (p *Parser) isRangeStmt(stmt ast.Stmt) bool`: true iff `stmt` is `*ast.DefineStmt` or `*ast.AssignStmt` with `len(RHS) > 0` and `RHS[0]` is `*ast.RangeExpr`.
      - `func (p *Parser) rejectHeaderCompositeLit(keyword string, semis int, first ast.Stmt)`:
        - If `!p.check(token.LBRACE)` return.
        - If `first != nil` and (`_, isExpr := first.(*ast.ExprStmt); isExpr` or `p.isRangeStmt(first)`) return.
        - If `p.pos == 0` return; `prev := p.tokens[p.pos-1].Kind`; if `prev != token.IDENT && prev != token.RBRACKET` return.
        - `closeIdx := p.closingBrace(p.pos)`; if `closeIdx < 0 || closeIdx+1 >= len(p.tokens)` return.
        - `semi := p.tokens[closeIdx+1]`; if `semi.Kind != token.SEMICOLON || !p.isExplicitSemi(semi)` return.
        - If `!p.headerContinues(closeIdx+2, semis)` return.
        - `p.err(fmt.Sprintf("composite literal in %s header must be parenthesized", keyword))`.
      - `closingBrace` and `headerContinues` pseudocode:
        ```go
        func (p *Parser) closingBrace(open int) int {
            depth := 0
            for i := open; i < len(p.tokens); i++ {
                tt := p.tokens[i].Kind
                depth += bracketDelta(tt)
                if depth == 0 {
                    if tt == token.RBRACE {
                        return i
                    }
                    return -1
                }
                if tt == token.EOF || (depth == 1 && stmtOnlyTokens[tt]) {
                    return -1
                }
            }
            return -1
        }

        func (p *Parser) headerContinues(i, semis int) bool {
            depth := 0
            for ; i < len(p.tokens); i++ {
                tt := p.tokens[i].Kind
                if tt == token.LBRACE && depth == 0 {
                    return true
                }
                depth += bracketDelta(tt)
                if tt == token.SEMICOLON && depth == 0 {
                    semis--
                }
                if depth < 0 || semis < 0 {
                    return false
                }
                if tt == token.EOF || stmtKeywords[tt] {
                    return false
                }
            }
            return false
        }
        ```
      - UTF-16 `isExplicitSemi` + `utf16CharAt` pseudocode:
        ```go
        func (p *Parser) isExplicitSemi(tok token.Token) bool {
            if p.source == "" || tok.Pos.Line <= 0 || tok.Pos.Line > len(p.sourceLines) {
                return false
            }
            return utf16CharAt(p.sourceLines[tok.Pos.Line-1], tok.Pos.Col-1) == ';'
        }

        func utf16CharAt(line string, idx int) byte {
            if idx < 0 {
                return 0
            }
            col := 0
            for i := 0; i < len(line); {
                r, size := utf8.DecodeRuneInString(line[i:])
                if col == idx {
                    if size == 1 {
                        return line[i]
                    }
                    return 0
                }
                col += token.UTF16Len(r)
                if col > idx {
                    return 0
                }
                i += size
            }
            return 0
        }
        ```
    - Gotchas: NEVER byte-index `p.sourceLines[line-1][tok.Pos.Col-1]` (fails on `"é"` and `"😀"`!); guard `p.pos > 0` and `closeIdx+1 < len(p.tokens)`; `for range xs {}` puts `*ast.RangeExpr` in `ForStmt.Cond` (with `Init == nil`), while `for k, v := range xs {}` puts `*ast.DefineStmt` in `ForStmt.Init` (with `Cond == nil`).
    - Non-goals: `parseSwitch` lands in Task 12.
  - Test: extend `internal/parser/statements_test.go` — `for { ; break }`, `for cond { }`, `for i := 0; i < 10; i++ { }`, `for ; i < 10; { }`, `for range xs { }` (`Init == nil, Cond == *ast.RangeExpr`), `for k, v := range xs { }` (`Init == *ast.DefineStmt, Cond == nil`), `for k = range f { }` (`Init == *ast.AssignStmt`), `for range 5 { }`; composite-lit header rejections with exact message: `if s := T{X: 1}; s.X > 0 {}` → `"composite literal in if header must be parenthesized"`, `if s := T{"é"}; s.X > 0 {}` → `"composite literal in if header must be parenthesized"` (BMP UTF-16!), `if s := T{"😀"}; s.X > 0 {}` → `"composite literal in if header must be parenthesized"` (astral UTF-16!), `for s := T{X: 1}; s.X > 0; s.X-- {}` → `"composite literal in for header must be parenthesized"`, control `if s := (T{X: 1}); s.X > 0 {}` succeeds, control `if ok { f() };` succeeds.
  - Done when: `go test -v ./internal/parser -run Stmt` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 12: `parseSwitch` (incl. `switch ; tag`), `parseCaseBody`, `parseTypeSwitchBody`, and `parseTypeSwitchTypeList` (`internal/parser/statements_switch.go`)
  - Files: `internal/parser/statements_switch.go`, `internal/parser/stubs.go`, `internal/parser/statements_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/statements.js` (`parseSwitch`, `_parseCaseBody`, `_parseTypeSwitchBody`, `_parseTypeSwitchTypeList`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `SwitchStmt`, `CaseClause`, `TypeSwitchStmt`, `TypeSwitchCase` | `ast.*` (`internal/ast/stmts.go`) |
      | `TypeSwitchExpr`, `Ident`, `ExprStmt`, `DefineStmt` | `ast.*` (`internal/ast/{exprs,stmts}.go`) |
      | `node._line === undefined` stamp | `ast.SetStartPos(n ast.Node, pos token.Pos)` (`internal/ast/ast.go`) |
      | `parseSimpleStmtRaw`, `rejectHeaderCompositeLit`, `stmtToExpr`, `parseExprList`, `parseStmt`, `parseType` | `internal/parser/{statements_simple,statements_for,expressions,statements,types}.go` |
    - Stub edits in `internal/parser/stubs.go`: **remove** `parseSwitch`. (Only the 6 `02-frontend/08` stubs remain.)
    - Exact unexported methods in `internal/parser/statements_switch.go`:
      - `func (p *Parser) parseSwitch() ast.Stmt` pseudocode:
        ```go
        p.expect(token.SWITCH)
        var init, tagStmt ast.Stmt
        if p.check(token.SEMICOLON) {
            p.advance()
            if !p.check(token.LBRACE) {
                tagStmt = p.parseSimpleStmtRaw(true)
            }
        } else if !p.check(token.LBRACE) {
            first := p.parseSimpleStmtRaw(true)
            p.rejectHeaderCompositeLit("switch", 0, first)
            if p.match(token.SEMICOLON) {
                init = first
                if !p.check(token.LBRACE) {
                    tagStmt = p.parseSimpleStmtRaw(true)
                }
            } else {
                tagStmt = first
            }
        }
        if es, ok := tagStmt.(*ast.ExprStmt); ok {
            if ts, ok := es.Expr.(*ast.TypeSwitchExpr); ok {
                return p.parseTypeSwitchBody("", ts.Expr, nil, init)
            }
        }
        if ds, ok := tagStmt.(*ast.DefineStmt); ok && len(ds.RHS) > 0 {
            if ts, ok := ds.RHS[0].(*ast.TypeSwitchExpr); ok {
                var assign string
                var assignNode ast.Expr
                if len(ds.LHS) > 0 {
                    assignNode = ds.LHS[0]
                    if id, ok := ds.LHS[0].(*ast.Ident); ok {
                        assign = id.Name
                    }
                }
                return p.parseTypeSwitchBody(assign, ts.Expr, assignNode, init)
            }
        }
        tag := p.stmtToExpr(tagStmt)
        p.expect(token.LBRACE)
        cases := []*ast.CaseClause{}
        for !p.check(token.RBRACE) && !p.check(token.EOF) {
            isCase := p.match(token.CASE)
            if !isCase && !p.match(token.DEFAULT) {
                p.err("Expected case or default")
            }
            var list []ast.Expr
            if isCase {
                list = p.parseExprList(false)
            }
            p.expect(token.COLON)
            cases = append(cases, &ast.CaseClause{List: list, Stmts: p.parseCaseBody()})
        }
        p.expect(token.RBRACE)
        return &ast.SwitchStmt{Init: init, Tag: tag, Cases: cases}
        ```
      - `func (p *Parser) parseCaseBody() []ast.Stmt`: `stmts := []ast.Stmt{}` (non-nil!); loops `!check(CASE) && !check(DEFAULT) && !check(RBRACE)` (matching `src/parser/statements.js` `_parseCaseBody` — NO `!check(EOF)`, since `parseStmt()` immediately bails on `EOF`), appending `p.parseStmt()...` and calling `p.semi()`.
      - `func (p *Parser) parseTypeSwitchBody(assign string, expr ast.Expr, assignNode ast.Expr, init ast.Stmt) *ast.TypeSwitchStmt`: `p.expect(token.LBRACE)`, `cases := []ast.TypeSwitchCase{}` (non-nil!), loops parsing `case` (`p.parseTypeSwitchTypeList()`) or `default` (`nil`), `p.expect(token.COLON)`, `p.parseCaseBody()`, `p.expect(token.RBRACE)`, returns `&ast.TypeSwitchStmt{Init: init, Assign: assign, Expr: expr, Cases: cases, AssignNode: assignNode}`.
      - `func (p *Parser) parseTypeSwitchTypeList() []ast.TypeNode`: parses 1+ comma-separated `p.parseType()`, stamping `ast.SetStartPos(node, tok.Pos)` whenever `node.Pos().Line == 0`.
    - Gotchas: `CaseClause.List` and `TypeSwitchCase.Types` MUST be `nil` for `default:` (JSON `null`); `SwitchStmt.Cases`, `CaseClause.Stmts`, `TypeSwitchStmt.Cases`, and `TypeSwitchCase.Stmts` MUST be non-nil empty slices when empty; `TypeSwitchStmt.Assign` is `""` (JSON `null`) and `AssignNode` is `nil` when unnamed (`switch x.(type)`).
    - Non-goals: top-level declarations, `.templ` parser, and `stubs.go` deletion land in `02-frontend/08`.
  - Test: extend `internal/parser/statements_test.go` — `switch { case true: ; default: fallthrough }`, `switch x { case 1, 2: return }`, `switch ; x { case 1: }` (`Init == nil, Tag == Ident("x")`), `switch a := 1; a { }`, `switch x.(type) { case int, *string, []byte, interface{ M() }: default: ; }` (verifying `Assign == ""`, `AssignNode == nil`, `Pos` stamped on `*string`/`[]byte`/`interface{ M() }`, `default` `Types == nil`), `switch v := x.(type) { }` and `switch ; v := x.(type) { }` and `switch i := 0; v := x.(type) { }` (verifying `Assign == "v"`, `AssignNode` is `*ast.Ident("v")` with `Pos`, `Init` populated or `nil`), `switch s := T{X: 1}; s.X {}` → `"composite literal in switch header must be parenthesized"`, `switch { x := 1 }` → `"Expected case or default"`, truncated `switch { case 1:` → `"Unexpected token in expression: '' (got EOF \"\")"`.
  - Done when: `go test -race -count=5 -v ./internal/parser`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
