# Go Parser Core — Part 2: Expressions, Generics & Statements — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) (`internal/parser` foundation, tags, types, signatures). Split from the original `05-go-parser-core-plan.md` so every task is ≤125 JS code LOC for `Qwen4 A3B` and `parsePrimary` lands before `parseExpr`. Prerequisite for [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md). Audited 2026-12-26 on `383e69e2` and reviewed 2026-12-27 on `8548a7f9` (`src/parser/` unchanged): ports `src/parser/{expressions,type-param-split,statements}.js`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Complete expression parsing (`parsePrimary` before `parseExpr`), bracket-list generic disambiguation, `opensTypeParams` (`type_param_split`), and all Go statements (including empty `;`, `if ; cond`, and `switch ; tag`) in `internal/parser`.

**Done means:**
- `go test -race -count=5 ./internal/parser/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output across expressions, generics/type-param-split, and statements.
- Empty statement (`;`) in statement position (block, `if`, `for`, `case`) returns an empty `*ast.Block` with `EmptyStmt: true` (`if ; cond` and `switch ; tag` also accepted; `if ; ; x` rejected); top-level `;` remains outside statement parsing (`parseTopDecl` in `02-frontend/08` Task 1 produces `"Expected top-level declaration"`).
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Primary & composite-lit expressions, operator precedence, bracket lists, calls (`CallExpr.Spread`) & speculative paren/arg lookahead, `type_param_split`, blocks/if/simple/for/switch statements | `internal/parser/{expressions_primary,expressions,brackets,calls,type_param_split,type_param_split_shape,statements,statements_simple,statements_for,statements_switch}.go`, `stubs.go` | |
| **Excluded: deferred** | Declarations (incl. `parseTopDecl` rejecting top-level `;`), `.templ` parser, `stubs.go` deletion, `"parse"` RPC & full corpus AST parity gate | [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md) | Lands right after this plan |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (2026-12-27; `src/parser/` unchanged since `383e69e2` / tag `2.3.0`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parsePrimary` ordering & stub boundaries | `parseExpr` → `parseUnary` → `parsePostfix` (`expressions.js:125`) calls `parsePrimary()`, so porting `expressions_primary.go` before `expressions.go` unblocks Task 3. Conversely, `parseCompositeLit` (`:420,429,433`) and `_parsePrimary` conversions/`range` (`:516,539,550,562`) call `parseExpr` (Task 3), paren forms (`:495`) call Task 5, and `FuncLit` (`:509`) calls `parseBlock` (Task 8); tests for each path must land in the task that removes its last stub | Direct read of `src/parser/expressions.js:31-70,125,408-581` |
| Post-`06-hardening-2` AST details | `;` in statement position returns `{kind:"Block",stmts:[],_emptyStmt:true}` (`src/parser/statements.js:118-123`); `if ; cond` (`:189-191`) and `switch ; tag` (`:333-336`) accept leading `;`; `if ; ; x` errors (`test/unit/compiler/lexer-parser.test.js:576-586`); top-level `;` stays `Expected top-level declaration` in `parseTopDecl` (`src/parser/declarations.js:18`, ported in `02-frontend/08` Task 1); `BasicLit`/`ImagLit` carry `raw: t.raw` (`src/parser/expressions.js:470,481,490`) and `BasicLit` carries `rune` (`:472`) | Read of `src/parser/{statements,expressions,declarations}.js` and `test/unit/compiler/lexer-parser.test.js:497-587` |
| Speculative parsing rollback | `looksLikeCompositeLitArg` (`:337`), `_tryParseParenTypeLiteral` (`:360`), and `_looksLikeTypeLiteralStart` (`:397`) rely on JS `try/catch/finally` to catch `ParseError` and restore `pos`; Go needs one shared `speculate` rollback helper | `grep -n "try\b" src/parser/expressions.js` → lines 337, 360, 397 |
| `type_param_split` split & dependency | `src/parser/type-param-split.js` is 224 lines (177 code LOC). `opensTypeParams` (`:61-72`) instantiates `ExprShape` (`:102-224`), so keeping tables + `splitName`/`isTypeElem` in Task 6 (`:1-60,73-96`, 58c) and `opensTypeParams` + `ExprShape` in Task 7 (`:61-72,97-224`, 119c) avoids a compile-time forward dependency | Line counter probe on `src/parser/type-param-split.js` (224L, 177c = 58c + 119c) |
| Multi-stmt `parseStmt` & `Pos` rules | `parseStmt` returns an array for local grouped `type (...)` (`statements.js:89-90,101-106`, flattened in `parseBlock`) and unconditionally writes `_line`/`_col` from `t` on returned stmts, whereas direct `parseBlock()` (in `if`/`for`/`func`) and `else if` `parseIf()` (`:211`) leave `Pos` unset; `parsePrimary`/`at` only set `Pos` when unset (`expressions.js:75,454`) | Node probe on `if a {} else if b {}`, `{ ; }`, and `func f() { type ( A int; B string ) }` |
| UTF-16 column check in `_isExplicitSemi` | `_isExplicitSemi` (`statements.js:301-305`) checks `this._sourceLines[tok.line - 1]?.[tok.col - 1] === ";"` using 1-based UTF-16 columns. Naive Go byte indexing `line[tok.Pos.Col-1]` mis-indexes non-ASCII lines like `if s := T{"é"}; s.X > 0 {}` (JS rejects at `2:21`) | Node probe on `func f() { if s := T{"é"}; s.X > 0 {} }` → `composite literal in if header must be parenthesized` |

---

## Approach

### 1. Architecture & Design Decisions
- Every task removes the stubs it implements from `internal/parser/stubs.go` (in particular, Task 12 removes `parseSwitch` from `stubs.go`). Remaining declaration and `.templ` stubs are deleted by `02-frontend/08` Task 6.
- Pre-`02-frontend/08` tests drive unexported entry points (`p.parseExpr(0, false)`, `p.parseStmt()`, etc.) via `newTestParser(src)`.
- **Speculative parsing (Task 5):** share one `p.speculate(fn func() bool) bool` (or equivalent panic/error-isolating helper matching `06`'s error mechanism) that saves/restores `p.pos` and `p.parenNode` and suppresses `ParseError` raised during speculative `parseType()`/`parseFuncType()` calls in `looksLikeCompositeLitArg`, `_tryParseParenTypeLiteral`, and `_looksLikeTypeLiteralStart`.
- **Immutable AST & signatures:**
  - `at(node, tok)` / `parsePrimary` set `Pos` only when `Pos.Line == 0` so `(n + 1)` keeps `n`'s position while `(n + 1) * 2` starts at `(` (`test/unit/parser/positions.test.js:90-95`).
  - `FuncLit` populates `NamedReturns` from `06`'s `parseReturnType()` (cycle-free per `02-frontend/01`).
  - `CallExpr.Spread` is `nil` when no argument has `...`, otherwise `len(Spread) == len(Args)` with `Spread[i] == true` for each spread argument (`02-frontend/01`).
  - `parseStmt() []ast.Stmt` returns a slice (length 1 normally; N for local grouped `type (...)`), flattened by `parseBlock` and `_parseCaseBody`; `LabeledStmt` unwraps/takes the parsed statement.
  - `parseSwitch` inspects the parsed `tagStmt` (`*ast.DefineStmt` with `*ast.TypeSwitchExpr` RHS, or `*ast.ExprStmt` holding `*ast.TypeSwitchExpr`) before extracting `SwitchStmt.Tag` via `stmtToExpr`, so both `switch v := x.(type)` and `switch ; v := x.(type)` stay cleanly typed.
- **No-op stub in Task 10:** `parseIf` unconditionally calls `_rejectHeaderCompositeLit`; Task 10 stubs it as a **no-op** (not `not yet ported`) until Task 11 implements it.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program`.
- Composite literals inside `if`/`for`/`switch` headers follow `_rejectHeaderCompositeLit`/`isCompositeLitContext` exactly.

### 3. Edge Cases & Error Handling
- **`_isExplicitSemi` UTF-16 indexing:** index `sourceLines[tok.Pos.Line-1]` by UTF-16 code units (via `token.UTF16Len`) rather than UTF-8 bytes so headers with non-ASCII text (`if s := T{"é"}; s.X > 0 {}`) still detect the explicit `;`.
- **Selector field token:** `parsePostfix` reads `SelectorExpr.Field` with `p.advance().Value` (`expressions.js:167`), not `expect(IDENT)`, preserving JS parity on keyword-named JS properties.
- **Statement positions:** `parseStmt` sets `Pos` from its leading token on every returned stmt; `parseSimpleStmtRaw` sets `Pos` from its leading token (for `if`/`for`/`switch` `init`/`post`); direct `parseBlock()` calls (function/`if`/`for` bodies, and label-at-end-of-block empty `Block{EmptyStmt: false}`) and `else if` `parseIf()` leave `Pos` zero, matching JS parity.
- **Type-switch diagnostics:** `TypeSwitchStmt` preserves `AssignNode` (`_assignNode` = `lhs[0]`) and `_parseTypeSwitchTypeList` attaches each case type's leading token `Pos` when unset (`statements.js:419-428`).

---

## Implementation Tasks

Line ranges cite the JS functions each task ports; sizes are JS code lines (comments/blank excluded).

- [ ] Task 1: `parseCompositeLit` (`src/parser/expressions.js:408-450`, ~37 code LOC), `at` position helper (`:74-80`, ~7 code LOC), and keyword tables (`TYPE_KEYWORDS`/`BUILTIN_KEYWORDS`: `:31-70,574-581`, ~46 code LOC)
  - Files: `internal/parser/expressions_primary.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/expressions_test.go` (empty and nested-empty elided composite lits `{}`/`{{}}`/`{{}: {}}` with positions, keyword-table lookups; expr-bearing composite lits deferred to Task 3)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 2: `parsePrimary`/`_parsePrimary` incl. `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw` and `FuncLit.NamedReturns` (`src/parser/expressions.js:451-573`, ~96 code LOC)
  - Files: `internal/parser/expressions_primary.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/expressions_test.go` (literals with `Raw`/`Rune`, idents & type/builtin keywords as `Ident`, empty typed composite lits `[]int{}`/`map[string]int{}`/`struct{A int}{}`, `chan` and unexpected-token errors; conversions/`range` deferred to Task 3, paren forms/calls to Task 5, func literals with bodies to Task 8)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 3: precedence table, `parseExprList`/`parseExpr`/`parseUnary`/`parsePostfix`/`isCompositeLitContext` incl. `await` (`src/parser/expressions.js:1-30,82-196`, ~118 code LOC)
  - Files: `internal/parser/expressions.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/expressions_test.go` (precedence/associativity, unary ops `!`/`-`/`+`/`^`/`&`/`*`, `await`, selectors, type assertions, `[N]T` array length, composite lits with expr elements/elided keys `Point{X: 1}`/`[]Point{{X: 1}}`/`map[P]int{{1}: 2}`, conversions `[]byte(s)`/`struct{A int}(v)`/`interface{ M() }(v)`, `range expr`)
  - Done when: `go test -v ./internal/parser -run 'Types|Expr'` passes
- [ ] Task 4: bracket postfix/rest, `parseBracketList`, `parseTypeOrExpr`, `_bracketListTypes`, `_classifyBracketList` (`src/parser/expressions.js:197-293`, ~80 code LOC)
  - Files: `internal/parser/brackets.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/generics_test.go` (index vs instantiation, standalone `m[*n]`, trailing comma `a[i,]`/`Id[string,]`, nested generic type args `G[[2]int]`/`Box[Box[int]]`, slices incl. 3-index, generic struct embed `T[int]`, generic result `Box[int]`)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 5: `parseCall` (setting `CallExpr.Spread`), shared speculative-rollback helper, `looksLikeCompositeLitArg`, paren inner / paren type literals (`src/parser/expressions.js:294-407`, ~94 code LOC)
  - Files: `internal/parser/calls.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/generics_test.go` (type-literal call args `f([]int{})`, builtin-keyword calls `make([]int, 0)`/`len(x)`, `m[*n]` in call args, `(*T)(x)`, paren exprs `(n + 1) * 2` positions, parenthesized composite-literal errors `(P){1}`/`(Box[int]){1}`/`(a[i]){1}` and control `(m[0]){1}`, variadic `...` on last and non-last args with `CallExpr.Spread`)
  - Done when: `go test -v ./internal/parser -run 'Expr|Generics'` passes
- [ ] Task 6: `type_param_split` part 1 — tables, shape node type, `splitName`, `isTypeElem` (`src/parser/type-param-split.js:1-60,73-96`, ~58 code LOC)
  - Files: `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (table and `isTypeElem`/`splitName` unit checks)
  - Done when: `go test -v ./internal/parser -run TypeParamSplit` passes
- [ ] Task 7: `type_param_split` part 2 — `opensTypeParams` + `ExprShape` / `skipType`/`skipTypeName`/`skipGroup` (`src/parser/type-param-split.js:61-72,97-224`, ~119 code LOC)
  - Files: `internal/parser/type_param_split_shape.go`, `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (every `opensTypeParams` case of `test/unit/parser/type-args.test.js`: `[T any]`, `[N * M]`, `[P *C]`, unions, pointer-to-array)
  - Done when: `go test -v ./internal/parser -run 'Generics|TypeParamSplit'` passes
- [ ] Task 8: statement tables, `bracketDelta`, `parseBlock`, `parseDefer`, `parseReturn` (`src/parser/statements.js:1-97,169-183`, ~95 code LOC)
  - Files: `internal/parser/statements.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (empty blocks `{}`, `defer`, `return` with/without values, empty-body func literals `func() {}`; non-empty blocks and func literals with stmt bodies deferred to Task 9)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 9: `parseStmt`/`_parseStmt` dispatch incl. empty `;` (`Block.EmptyStmt`), `break`/`continue`/`fallthrough`/`goto`, `go`/`select` errors, and labels (`src/parser/statements.js:98-168`, ~63 code LOC)
  - Files: `internal/parser/statements.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (non-empty blocks & func literals with stmt bodies, empty `;` and `;;` in block → empty `Block{EmptyStmt: true}`, labeled stmts incl. `L: ;` and `L: }` → `Block{EmptyStmt: false}`, branch stmts, `go`/`select` errors)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 10: `parseIf` (incl. `if ; cond`, with a no-op stub for `_rejectHeaderCompositeLit` until Task 11) + `parseSimpleStmt`/`parseSimpleStmtRaw`/`_parseSimpleStmtBody`/assign ops/`stmtToExpr` (`src/parser/statements.js:184-215,432-498`, ~75 code LOC)
  - Files: `internal/parser/statements_simple.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (`if` init, `if ; cond { }`, `if ; ; x { }` error, `if true { ; }`, `else if` position parity, multi-assign, `:=`, op-assign, `++`/`--`)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 11: `parseFor`, `isRangeStmt`, header composite-lit rejection, UTF-16 `_isExplicitSemi`/brace helpers (`src/parser/statements.js:216-327`, ~87 code LOC)
  - Files: `internal/parser/statements_for.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (3-clause/cond/infinite `for`, `for { ; break }`, `range` forms incl. range-over-int/func, composite-lit header errors with exact text incl. non-ASCII `if s := T{"é"}; s.X > 0 {}`)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 12: `parseSwitch` (incl. `switch ; tag`), case bodies, type switches (`AssignNode`) and type lists (`src/parser/statements.js:328-431`, ~92 code LOC)
  - Files: `internal/parser/statements_switch.go`, `internal/parser/stubs.go` (remove `parseSwitch` stub)
  - Test: `internal/parser/statements_test.go` (expr/type switch, `switch ; tag { }`, `switch { case true: ; }`, `x := y.(type)` and `switch ; x := y.(type)` with `AssignNode`, multi-type cases with `Pos`, `fallthrough`, `default`)
  - Done when: `go test -race -count=5 -v ./internal/parser`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
