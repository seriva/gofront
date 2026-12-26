# Go Declarations, .templ Parser & AST Parity Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [05-go-parser-core-plan.md](05-go-parser-core-plan.md) (`internal/parser` core, types, signatures, expressions, statements). Prerequisite for [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) and `03-checker/01` (`internal/checker`). Re-audited 2026-12-25 on `e675f845` (`signatures.go` moved to `02-frontend/05` Task 6 to eliminate forward dependencies). Ports `src/parser/declarations.js:1-119,299-483` (483L total) and `src/parser/templ.js` (386L), deletes `internal/parser/stubs.go`, and wires the `"parse"` daemon RPC + JS↔Go AST parity harness. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Finish `internal/parser` by porting Go declarations (funcs, methods, type/var/const, `//go:embed` attachment, `iota` substitution), deleting `stubs.go`, porting the `.templ`/`css` parser, and proving zero unallowlisted AST/parse-error diffs against the JS parser across all parser unit suites, `stdlib/`, and `example/`.

**Done means:**
- `go test -race -count=5 ./internal/parser/... ./internal/daemon/...` passes with deterministic output, and `internal/parser/stubs.go` no longer exists.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`parse` RPC) and JS parse output/errors for every source harvested from the 5 `test/unit/parser/*.test.js` suites, `test/unit/compiler/lexer-parser.test.js`, `test/unit/compiler/templ.test.js`, all 68 `stdlib/**/*.go` files, and every `.go`/`.templ` file in `example/` (39 + 2) — with a per-suite harvested-input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go declarations, `//go:embed` attachment (`UnclaimedEmbeds`/`InFunc`), `iota`, `.templ`/`css` parser, `"parse"` daemon RPC, AST parity harness, `go-divergences.js` stage extension (`"parser"`, `"dts"`), and `plan-paths.test.js` exemption cleanup | `internal/parser/{declarations,decls_var,decls_const,templ_exprs,templ,templ_control}.go`, delete `internal/parser/stubs.go`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`, `test/unit/go-divergences.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: deferred** | `.d.ts` parser, `"parseDts"` RPC, and `internal/resolver` | [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) | Separate layer-2 packages |
| **Excluded: deferred** | Reporting unclaimed/misplaced `//go:embed` and invalid `//gofront:target` errors | Stage `03-checker` (`internal/checker`) | Parser attaches and preserves directives; checker reports them |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-25; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `//go:embed` | Parser never errors on embeds: `_attachEmbeds` attaches directives whose `TokIndex` equals the var's token index to a top-level spec (`VarSpec.Embeds`), flags ones before a local `var` (`InFunc: true`), and leaves unclaimed ones on `Program.UnclaimedEmbeds`; the **checker** reports them (`src/typechecker/index.js:985-996`) | `src/parser/declarations.js:365-377` |
| Directive inputs & `TypeDecl` pos | Parser reads `dirs.Target`, `dirs.TargetDirective`, `dirs.Embeds`, and `dirs.IntrinsicAt(line-1)` / `dirs.NativeAt(line-1)`. Post-`06-hardening-2`, `_parseTypeSpec` sets `_line`/`_col` on `TypeDecl` from the name token (`src/parser/declarations.js:336-337`) | `src/parser/declarations.js:48-88,318-339`, `src/parser/index.js:141-146` |
| `_namedReturns` self-cycle | Single named return (`func f() (r int)`) sets `retType._namedReturns = [{ name: "r", type: retType }]` (`src/parser/declarations.js:290`), a cycle at 14 sites in `stdlib/` (e.g. `stdlib/unicode/utf8/utf8.go`). Naive recursive `toParityJSON` overflows the call stack unless it omits nested `_namedReturns` when serializing `r.type` (matching `ast.MarshalParityJSON`) | Corpus walk of `stdlib/` → 14 cycles; `src/parser/declarations.js:287-293` |
| Non-enumerable templ fields | `TemplParser` attaches `expr`, `exprs`, `exprError`, `raw`, `forStmt`, `forError`, and `attr.expr`/`attr.exprError` as non-enumerable properties (`src/parser/templ.js:23-36`); `toParityJSON` must read them explicitly so parity verifies pre-parsed templ expressions | Read of `src/parser/templ.js:23-36` |
| Sourceless parse | `test/unit/compiler/lexer-parser.test.js:1123,1143,1180,1303` build `new Parser(tokens)` with no source → parity inputs must be harvested at the lexer, not the parser | `grep -n 'new Parser(' test/unit/compiler/lexer-parser.test.js` |
| `go-divergences.js` stages & `plan-paths.test.js` | `01-prep/04` validates `stage` in `test/unit/go-divergences.js` against `"checker" \| "lower" \| "js" \| "wasm"`; Task 7 adds `"parser"` and `"dts"` so `go-frontend-parity.js` can honor them. `test/unit/compiler/plan-paths.test.js` exempts `test/unit/go-frontend-parity.js` and `test/unit/compiler/go-frontend-parity.test.js` under both `02-frontend/06` and `02-frontend/07`; Task 7 removes both pairs | Read of `01-prep/04` *F.* and `test/unit/compiler/plan-paths.test.js:194-205` |
| Corpus | 68 `stdlib/**/*.go`, 39 `.go` + 2 `.templ` in `example/`, 5 `test/unit/parser/*.test.js` suites, `lexer-parser.test.js`, `templ.test.js` | `find … \| wc -l` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Daemon RPC (`internal/daemon/handlers.go`)
- `"parse"`: params `{"source": string, "filename": string, "isTempl": bool, "generated": bool}` → lexes with `internal/lexer` then parses → result `{"ast": <ast.MarshalParityJSON>}` or `RPCError{Kind: "CompileError", Diagnostics: [<LexError|ParseError>]}`.

#### B. Parity Harness (`test/unit/go-frontend-parity.js`)
- `toParityJSON(ast)` maps a JS AST to the exact `ast.MarshalParityJSON` shape (`kind`, public fields, positions from `_line/_col`/`line/col`, `_embeds` → `embeds`, `_embedDirectives` → `unclaimedEmbeds`, `_emptyStmt`, `_spread`, `raw`, `_namedReturns` with single-named-return self-cycle broken by omitting nested `_namedReturns` on `r.type`, and the non-enumerable templ properties `expr`/`exprs`/`exprError`/`raw`/`forStmt`/`forError`/`attr.expr`/`attr.exprError`); drops only `_source`, `_filename`, `_tok`; any other unmapped JS field fails the test (no silent drops).
- Harvesting: wraps `Lexer.prototype.tokenize`/`TemplLexer.prototype.tokenize` (records `src`, filename, templ-ness) and `Parser`/`TemplParser` construction (`generated`) while importing each listed suite; dedupes inputs; diffs JS vs Go per input, honoring `test/unit/go-divergences.js` (whose valid stages are extended with `"parser"` and `"dts"` in Task 7).

### 2. Invariants & Safety Bounds
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program` (Go uses `Program.UnclaimedEmbeds[i].InFunc` instead of mutating `d.inFunc = true`).
- `//go:embed` before a local `var` → `InFunc: true`; malformed directive keeps its `Error` for the checker; neither is a parse error.

---

## Implementation Tasks

- [ ] Task 1: `parseTopDecl`, `parseFuncOrMethod`, `parseAsyncFuncOrMethod`, receivers, `_opensTypeParams`, `//gofront:intrinsic`/`native` lookup at `line-1` (`declarations.js:1-119`, ~96; `signatures.go` landed in `02-frontend/05` Task 6)
  - Files: `internal/parser/declarations.go`
  - Test: `internal/parser/declarations_test.go` (funcs, methods, `async func`, unnamed/generic receivers, body-less intrinsic/native)
  - Done when: `go test -v ./internal/parser -run Decl` passes
- [ ] Task 2: `parseTypeDecl`/`_parseTypeSpec` (incl. `TypeDecl.Pos` from name token), `parseVarDecl`, `_attachEmbeds` (by `TokIndex`, `UnclaimedEmbeds`/`InFunc`), `parseVarSpec` (`declarations.js:299-400`, ~85)
  - Files: `internal/parser/decls_var.go`
  - Test: `internal/parser/embed_test.go` (every parser-level case of `test/unit/parser/embed-directives.test.js`: patterns + positions, grouped vars, local-var `InFunc`, unclaimed directive on the program, malformed `Error` carried, no parse error raised; `TypeDecl` `Pos`)
  - Done when: `go test -v ./internal/parser -run 'Decl|Embed'` passes
- [ ] Task 3: `parseConstDecl` + `_substituteIota` (`declarations.js:401-483`, ~76); delete `stubs.go`
  - Files: `internal/parser/decls_const.go`, `internal/parser/stubs.go` (deleted)
  - Test: `internal/parser/declarations_test.go` (`iota`, implied repeats, grouped blocks, iota positions as in `positions.test.js:195`) + `internal/parser/corpus_test.go` (every `stdlib/**/*.go` and `example/**/*.go` parses with zero errors)
  - Done when: `go test -race -v ./internal/parser` passes and `test ! -e internal/parser/stubs.go`
- [ ] Task 4: templ helpers — `attach`, `parseExprTokens`, `parseExprListTokens`, `parseCondTokens`, `isTemplRaw`, `trimSemicolons`, `parseForHeader`, `parseAttrExprs` (`templ.js:1-157`, ~102)
  - Files: `internal/parser/templ_exprs.go`
  - Test: `internal/parser/templ_test.go` (attr expr/cond-bool parsing, `for` header forms)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 5: `ParseTempl` decls (`templ`, `css`), HTML children/nodes/elements, `@comp`/`@templ.Raw` (`templ.js:158-309`, ~125)
  - Files: `internal/parser/templ.go`
  - Test: `internal/parser/templ_test.go` (`templ`/`css` decls, nested HTML elements, attributes, `@comp`/`@templ.Raw`, unclosed tag error text)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 6: templ control flow — `if`/`else`, `for`, `switch`/`case`/`default` and case bodies (`templ.js:310-386`, ~71)
  - Files: `internal/parser/templ_control.go`
  - Test: `internal/parser/templ_test.go` (both `example/**/*.templ` parse with zero errors; control flow nesting, `case`/`default` bodies)
  - Done when: `go test -race -v ./internal/parser` passes
- [ ] Task 7: `"parse"` RPC, parity harness (`toParityJSON` incl. `_namedReturns` cycle break and non-enumerable templ fields, lexer/parser harvesting), `go-divergences.js` stage extension, and `plan-paths.test.js` exemption cleanup
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`, `test/unit/go-divergences.js` (add `"parser"` and `"dts"` to valid stages), `test/unit/compiler/plan-paths.test.js` (remove `test/unit/go-frontend-parity.js` and `test/unit/compiler/go-frontend-parity.test.js` from `EXEMPT` for `02-frontend/06` and `02-frontend/07`)
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js compiler/plan-paths.test.js` (inputs harvested from the 5 parser suites, `lexer-parser.test.js`, `templ.test.js`, plus all `stdlib/**/*.go` and `example/` `.go`/`.templ`; per-suite input count > 0; unmapped JS field fails; single named return serializes without recursion error)
  - Done when: zero unallowlisted AST/parse-error diffs, `go test -race ./internal/daemon` passes, `plan-paths.test.js` passes, and `node scripts/check-go-layers.js` passes
