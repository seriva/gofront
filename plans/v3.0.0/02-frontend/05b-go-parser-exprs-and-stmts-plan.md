# Go Parser Core — Part 2: Expressions, Generics & Statements — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [05a-go-parser-types-and-signatures-plan.md](05a-go-parser-types-and-signatures-plan.md) (`internal/parser` foundation, tags, types, signatures). Split from the original `05-go-parser-core-plan.md` so every task is ≤125 JS code LOC for `Qwen4 A3B` and `parsePrimary` lands before `parseExpr`. Prerequisite for [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md). Re-audited 2026-12-26 on `383e69e2`: ports `src/parser/{expressions,type-param-split,statements}.js`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Complete expression parsing (`parsePrimary` before `parseExpr`), bracket-list generic disambiguation, `opensTypeParams` (`type_param_split`), and all Go statements (including empty `;`, `if ; cond`, and `switch ; tag`) in `internal/parser`.

**Done means:**
- `go test -race -count=5 ./internal/parser/...` passes with deterministic output across expressions, generics/type-param-split, and statements.
- Empty statement (`;`) in statement position returns an empty `*ast.Block` with `EmptyStmt: true` (`if ; cond` and `switch ; tag` also accepted); top-level `;` stays an error.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Primary & composite-lit expressions, operator precedence, bracket lists, calls (`CallExpr.Spread`), `type_param_split`, blocks/if/simple/for/switch statements | `internal/parser/{expressions_primary,expressions,brackets,calls,type_param_split,type_param_split_shape,statements,statements_simple,statements_for,statements_switch}.go`, `stubs.go` | |
| **Excluded: deferred** | Declarations, `.templ` parser, `stubs.go` deletion, `"parse"` RPC & full corpus AST parity gate | [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) | Lands right after this plan |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parsePrimary` ordering | `parseExpr` → `parseUnary` → `parsePostfix` (`expressions.js:125`) calls `parsePrimary()`. Porting `expressions_primary.go` (incl. `TYPE_KEYWORDS`/`BUILTIN_KEYWORDS` at `:31-73`) **before** `expressions.go` eliminates stub failures in expression tests | Direct read of `src/parser/expressions.js:31-73,125,408-581` |
| Post-`06-hardening-2` AST details | `;` in statement position returns `{kind:"Block",stmts:[],_emptyStmt:true}` (`src/parser/statements.js:118-123`); `if ; cond` (`:189-191`) and `switch ; tag` (`:333-336`) accept leading `;`; top-level `;` stays `Expected top-level declaration (got ; ";")`; `BasicLit`/`ImagLit` carry `raw: t.raw` (`src/parser/expressions.js:470,481,490`) and `BasicLit` carries `rune` (`:472`) | Read of `src/parser/{statements,expressions}.js` |
| `type_param_split` split | `src/parser/type-param-split.js` is 177 code LOC; splitting at line 100 yields 68c (tables + `opensTypeParams`/`splitName`/`isTypeElem`) + 109c (`ExprShape`) | Line counter probe on `src/parser/type-param-split.js` |

---

## Approach

### 1. Architecture & Design Decisions
- Every task removes the stubs it implements from `internal/parser/stubs.go` (in particular, Task 12 removes `parseSwitch` from `stubs.go`). Remaining declaration and `.templ` stubs are deleted by `02-frontend/06` Task 6.
- Pre-`02-frontend/06` tests drive unexported entry points (`p.parseExpr(0, false)`, `p.parseStmt()`, etc.) via `newTestParser(src)`.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program`.
- Composite literals inside `if`/`for`/`switch` headers follow `_rejectHeaderCompositeLit`/`isCompositeLitContext` exactly.

---

## Implementation Tasks

Line ranges cite the JS functions each task ports; sizes are JS code lines (comments/blank excluded).

- [ ] Task 1: `parseCompositeLit` (`src/parser/expressions.js:408-450`, ~37 code LOC) + keyword tables (`TYPE_KEYWORDS`/`BUILTIN_KEYWORDS`: `:31-73,574-581`, ~46 code LOC)
  - Files: `internal/parser/expressions_primary.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/expressions_test.go` (composite lits with elided types/keys, keyword-table lookups)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 2: `parsePrimary`/`_parsePrimary` incl. `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw` (`src/parser/expressions.js:451-573`, ~96 code LOC)
  - Files: `internal/parser/expressions_primary.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/expressions_test.go` (literals with `Raw`/`Rune`, builtin-keyword calls, conversions; func literals with bodies deferred to Task 8)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 3: precedence table, `parseExprList`/`parseExpr`/`parseUnary`/`parsePostfix`/`isCompositeLitContext` incl. `await` (`src/parser/expressions.js:1-30,74-196`, ~125 code LOC)
  - Files: `internal/parser/expressions.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/expressions_test.go` (precedence/associativity, unary ops `!/+/^/&/*`, `await`, selectors, type assertions, `[N]T` array length)
  - Done when: `go test -v ./internal/parser -run 'Types|Expr'` passes
- [ ] Task 4: bracket postfix/rest, `parseBracketList`, `parseTypeOrExpr`, `_bracketListTypes`, `_classifyBracketList` (`src/parser/expressions.js:197-293`, ~80 code LOC)
  - Files: `internal/parser/brackets.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/generics_test.go` (index vs instantiation, `m[*n]` in call args, nested generic type args, slices incl. 3-index, generic struct embed `T[int]`, generic result `Box[int]`)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 5: `parseCall` (setting `CallExpr.Spread`), `looksLikeCompositeLitArg`, paren inner / paren type literals (`src/parser/expressions.js:294-407`, ~94 code LOC)
  - Files: `internal/parser/calls.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/generics_test.go` (type-literal call args `f([]int{})`, `(*T)(x)`, variadic `...` on last and non-last args)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 6: `type_param_split` part 1 — tables + `opensTypeParams`/`splitName`/`isTypeElem` (`src/parser/type-param-split.js:1-100`, ~68 code LOC)
  - Files: `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (table and `isTypeElem`/`splitName` unit checks)
  - Done when: `go test -v ./internal/parser -run TypeParamSplit` passes
- [ ] Task 7: `type_param_split` part 2 — `ExprShape` / `skipType`/`skipTypeName`/`skipGroup` (`src/parser/type-param-split.js:101-225`, ~109 code LOC)
  - Files: `internal/parser/type_param_split_shape.go`, `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (every `opensTypeParams` case of `test/unit/parser/type-args.test.js`: `[T any]`, `[N * M]`, `[P *C]`, unions, pointer-to-array)
  - Done when: `go test -v ./internal/parser -run 'Generics|TypeParamSplit'` passes
- [ ] Task 8: statement tables, `bracketDelta`, `parseBlock`, `parseDefer`, `parseReturn` (`src/parser/statements.js:1-97,169-183`, ~95 code LOC)
  - Files: `internal/parser/statements.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (blocks, `defer`, `return`, func literals with bodies)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 9: `parseStmt`/`_parseStmt` dispatch incl. empty `;` (`Block.EmptyStmt`) and labels (`src/parser/statements.js:98-168`, ~63 code LOC)
  - Files: `internal/parser/statements.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (empty `;` and `;;` in block/`for`/`if`/`case` → empty `Block{EmptyStmt: true}`; top-level `;` → `Expected top-level declaration`; labeled stmts)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 10: `parseIf` (incl. `if ; cond`, stubbing `_rejectHeaderCompositeLit` until Task 11) + `parseSimpleStmt`/`_parseSimpleStmtBody`/assign ops/`stmtToExpr` (`src/parser/statements.js:184-215,432-498`, ~75 code LOC)
  - Files: `internal/parser/statements_simple.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (`if` init, `if ; cond { }`; multi-assign, `:=`, op-assign, `++`/`--`)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 11: `parseFor`, `isRangeStmt`, header composite-lit rejection, explicit-semi/brace helpers (`src/parser/statements.js:216-327`, ~87 code LOC)
  - Files: `internal/parser/statements_for.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/statements_test.go` (3-clause/cond/infinite `for`, `range` forms incl. range-over-int/func, composite-lit header errors with exact text)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 12: `parseSwitch` (incl. `switch ; tag`), case bodies, type switches and type lists (`src/parser/statements.js:328-431`, ~92 code LOC)
  - Files: `internal/parser/statements_switch.go`, `internal/parser/stubs.go` (remove `parseSwitch` stub)
  - Test: `internal/parser/statements_test.go` (expr/type switch, `switch ; tag { }`, `x := y.(type)`, multi-type cases, `fallthrough`, `default`)
  - Done when: `go test -race -count=5 -v ./internal/parser`, `node scripts/check-go-layers.js`, and `npm run check` pass
