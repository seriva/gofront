# Go Declarations, .templ Parser & AST Parity Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) and [07-go-parser-exprs-and-stmts-plan.md](07-go-parser-exprs-and-stmts-plan.md) (`internal/parser` core, types, signatures, expressions, statements). Prerequisite for [09-dts-parser-plan.md](09-dts-parser-plan.md), [10-package-resolver-plan.md](10-package-resolver-plan.md), and `03-checker/01` (`internal/checker`). Re-audited 2026-12-27 on `8548a7f9` (`signatures.go` lives in `02-frontend/06` Tasks 8–9 to eliminate forward dependencies). Ports `src/parser/declarations.js:1-115,299-483` (483L total) and `src/parser/templ.js` (386L), deletes `internal/parser/stubs.go`, and wires the `"parse"` daemon RPC + JS↔Go AST parity harness. **Model tier:** Qwen4.  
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
| **Excluded: deferred** | `.d.ts` parser, `"parseDts"` RPC, and `internal/resolver` | [09-dts-parser-plan.md](09-dts-parser-plan.md), [10-package-resolver-plan.md](10-package-resolver-plan.md) | Separate layer-2 packages |
| **Excluded: deferred** | Reporting unclaimed/misplaced `//go:embed` and invalid `//gofront:target` errors | Stage `03-checker` (`internal/checker`) | Parser attaches and preserves directives; checker reports them |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (re-audited 2026-12-27; prior audit `383e69e2` tag `2.3.0`, original probes `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `//go:embed` | Parser never errors on embeds: `_attachEmbeds` attaches directives whose `TokIndex` equals the var's token index to a top-level spec (`VarSpec.Embeds`), flags ones before a local `var` (`InFunc: true`), and leaves unclaimed ones on `Program.UnclaimedEmbeds`; the **checker** reports them (`src/typechecker/index.js:995-1003,1056`) | `src/parser/declarations.js:364-377` |
| Directive inputs, `TypeDecl` pos & `_bodyless` | Parser reads `dirs.Target`, `dirs.TargetDirective`, `dirs.Embeds`, and `dirs.IntrinsicAt(line-1)` / `dirs.NativeAt(line-1)`. Post-`06-hardening-2`, `_parseTypeSpec` sets `_line`/`_col` on `TypeDecl` from the name token (`src/parser/declarations.js:336-337`; local `type`/`var`/`const` inside a func body have `_line`/`_col` stamped from the keyword by `parseStmt`, `src/parser/statements.js:99-112`). `FuncDecl` emits `_bodyless` (`true` or `false`) whenever `intrinsic` or `native` is present, and omits it otherwise (`declarations.js:78-79`); `async func` takes `_line` from `func`, not `async` (`:84-88`) | `src/parser/declarations.js:48-88,318-339`, `src/parser/index.js:141-146`, `src/parser/statements.js:99-112` |
| `_namedReturns` self-cycle | Single named return (`func f() (r int)`) sets `retType._namedReturns = [{ name: "r", type: retType }]` (`src/parser/declarations.js:290`), a cycle at 14 sites in `stdlib/` (e.g. `stdlib/unicode/utf8/utf8.go`). Naive recursive `toParityJSON` overflows the call stack unless it omits nested `_namedReturns` when serializing `r.type` (matching `ast.MarshalParityJSON`) | Corpus walk of `stdlib/` → 14 cycles; `src/parser/declarations.js:287-293` |
| Parser `_` fields & lone surrogates | Full corpus + harvested AST walk finds `_`-prefixed parser fields `_line`, `_col`, `_namePos`, `_embeds`, `_embedDirectives`, `_targetDirective`, `_bodyless`, `_assignNode`, `_emptyStmt`, `_spread`, `_namedReturns`, plus `raw`/`rune` on `BasicLit` (`raw` on `ImagLit`) and nested `Token` arrays on templ nodes. Two harvested inputs (`test/unit/compiler/lexer-parser.test.js:322` `"\xc3"` and `"a\xffb"`) produce lone surrogates (`\udcc3`, `a\udcffb`) inside `BasicLit.value` → Go `ast.MarshalParityJSON` must encode invalid UTF-8 string bytes as `\udcXX` (matching `token.MarshalParityJSON`) | Corpus & harvested AST walk on `8548a7f9`; `src/parser/*.js` |
| Non-enumerable templ fields | `TemplParser` attaches `expr`, `exprs`, `exprError`, `raw`, `forStmt`, `forError`, and `attr.expr`/`attr.exprError` as non-enumerable properties (`src/parser/templ.js:23-36`); `toParityJSON` must read them explicitly so parity verifies pre-parsed templ expressions | Read of `src/parser/templ.js:23-36` |
| Sourceless parse & harvesting isolation | 14 `new Parser(...)` calls in `test/unit/compiler/lexer-parser.test.js` (`:503,516,528,544,554,565,578,1123,1143,1180,1267,1303,1497,1593`) omit `source` → parity inputs must be harvested at the lexer, not the parser. In ESM, class constructors cannot be patched: `Parser.prototype.parse` (inherited by `TemplParser`) captures `this.generated` (82 hits across 5 suites) via a `WeakMap` from `tokens` to the lexer record. Guarding `Lexer.prototype.tokenize` with a `templDepth` counter around `TemplLexer.prototype.tokenize` avoids capturing 326 internal `TemplLexer._goTokens` Go fragments as bogus parse errors (yields 639 deduped inputs, 11–541 per suite). Because 5 of the 7 suites have `async` tests and share `test/unit/helpers.js`'s global test queue (`TEST_GREP`/`TEST_SELECT`/`GOFRONT_OUTPUT_SNAPSHOT`), harvesting must run in an isolated child Node process with those env vars stripped | `grep -n 'new Parser(' test/unit/compiler/lexer-parser.test.js`; harvesting probe on `8548a7f9` |
| `go-divergences.js` stages & `plan-paths.test.js` | `01-prep/04` validates `stage` in `test/unit/go-divergences.js` against `"checker" \| "lower" \| "js" \| "wasm"`; Task 8 adds `"parser"` and `"dts"` so `go-frontend-parity.js` can honor them (tested in `go-frontend-parity.test.js`). `test/unit/compiler/plan-paths.test.js` exempts `test/unit/go-frontend-parity.js` under `02-frontend/08`, `02-frontend/09`, and `08-release/03`, and `test/unit/compiler/go-frontend-parity.test.js` under `02-frontend/08` and `02-frontend/09`; Task 8 removes all of those entries | Read of `01-prep/04` *F.* and `test/unit/compiler/plan-paths.test.js:171-184,255-258` |
| Corpus | 68 `stdlib/**/*.go`, 39 `.go` + 2 `.templ` in `example/`, 5 `test/unit/parser/*.test.js` suites, `lexer-parser.test.js`, `templ.test.js` | `find … \| wc -l` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Daemon RPC (`internal/daemon/handlers.go`)
- `"parse"`: params `{"source": string, "filename": string, "isTempl": bool, "generated": bool}` → lexes with `internal/lexer` (`Tokenize` or `TokenizeTempl`) then parses (`parser.Parse` with `Options{Generated}` or `parser.ParseTempl`) → result `{"ast": <ast.MarshalParityJSON>}`. Malformed JSON params → `RPCError{Kind: "UsageError", ...}`; lex error, parse error, or `TemplParser` unclosed-tag error → `RPCError{Kind: "CompileError", Message: err.Error(), Diagnostics: []daemon.Diagnostic{...}}`.

#### B. Parity Harness (`test/unit/go-frontend-parity.js`)
- `toParityJSON(ast)` maps a JS AST to the exact `ast.MarshalParityJSON` shape (`kind`, public fields, positions from `_line/_col`/`line/col`, `_namePos`, `_embeds` → `embeds`, `_embedDirectives` → `unclaimedEmbeds`, `_targetDirective`, `_bodyless`, `_assignNode`, `_emptyStmt`, `_spread`, `raw`, `rune`, `_namedReturns` with single-named-return self-cycle broken by omitting nested `_namedReturns` on `r.type`, nested templ `Token` arrays matching `token.MarshalParityJSON`, and the non-enumerable templ properties `expr`/`exprs`/`exprError?.message`/`raw`/`forStmt`/`forError?.message`/`attr.expr`/`attr.exprError?.message`, including `TemplChildren.{expr, exprError}`); drops only `_source`, `_filename`, `_tok`; any other unmapped JS field fails the test (no silent drops).
- Harvesting: runs in an isolated child Node process (stripping `TEST_GREP`, `TEST_SELECT`, `TEST_COVERAGE_OUT`, `GOFRONT_OUTPUT_SNAPSHOT*`, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, with stdout silenced) that wraps `Lexer.prototype.tokenize` (recording `{ source, filename, isTempl: false, generated: false }` before calling original whenever `templDepth === 0` so lex-error inputs are kept and internal `TemplLexer._goTokens` fragments are skipped), `TemplLexer.prototype.tokenize` (incrementing/decrementing `templDepth` in `try/finally`), and `Parser.prototype.parse` (marking `generated: true` via a `WeakMap` from `tokens` → record), imports each listed suite and awaits `summarize()`, and returns deduplicated inputs with per-suite counts. Replaying against JS passes `filename || undefined` to `TemplLexer` and `filename || null` to `Parser`/`TemplParser` (matching Go's `""` → `"<templ>"`); diffs JS vs Go per input, honoring `test/unit/go-divergences.js` (whose valid stages are extended with `"parser"` and `"dts"` in Task 8).

### 2. Invariants & Safety Bounds
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program` (Go tracks `claimedEmbeds`/`inFuncEmbeds` on the parser and builds `Program.UnclaimedEmbeds[i].InFunc` instead of mutating `d.inFunc = true`).
- `//go:embed` before a local `var` → `InFunc: true`; malformed directive keeps its `Error` for the checker; neither is a parse error.

### 3. Edge Cases & Error Handling
- `FuncDecl._bodyless`: emitted as `true` or `false` whenever `intrinsic` or `native` is set (including `false` when a `//gofront:native` func has a body), omitted otherwise; `MethodDecl` never emits `intrinsic` or `_bodyless`.
- `_substituteIota`: must recurse into `ArrayType.Length` as well as all `Expr` sub-nodes (e.g. `len([iota+1]int{})`); iota-substituted `BasicLit` leaves `Raw` empty.
- `TemplParser` sub-parsers (`parseExprTokens`, `parseForHeader`): construct their inner Go `Parser` with empty `filename`/`source` so `ExprError`/`ForError` match JS `new Parser([...tokens, eofTok])` byte-for-byte.
- `@templ.Raw(...)` in `templComponent`: guard `len(trimmed) > 5` before slicing `trimmed[4 : len(trimmed)-1]` so malformed `@templ.Raw(` yields `nil` tokens (matching JS `.slice(4, -1)`) instead of panicking.
- `TemplParser` unclosed-tag error: populates `ParseError.{File, Line, Message, Text}` with `filename == ""` formatted as `"<templ>"` in `Text`, so both `err.Error()` and daemon `Diagnostics` are populated.
- Lone surrogates in parsed `BasicLit.Value` (`"\xc3"`, `"a\xffb"`): JS `JSON.stringify` emits `\udcXX`; Go `ast.MarshalParityJSON` (`02-frontend/01`) must use the same `\udcXX` invalid-UTF-8 encoder as `token.MarshalParityJSON`.

---

## Implementation Tasks

- [ ] Task 1: `parseTopDecl` (flattening grouped `type (…)` into `[]ast.Decl`), `parseFuncOrMethod`, `parseAsyncFuncOrMethod` (`_line` from `func`, `Async` set at construction), receivers, `isReceiverTerminator`, `_opensTypeParams`, `//gofront:intrinsic`/`native` lookup at `line-1` & `_bodyless` (`declarations.js:1-115`, ~95; `signatures.go` landed in `02-frontend/06` Tasks 8–9)
  - Files: `internal/parser/declarations.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/declarations_test.go` (funcs, methods, `async func` line/flag, unnamed/generic receivers, body-less intrinsic/native and body-bearing native `_bodyless: false`)
  - Done when: `go test -v ./internal/parser -run Decl` passes
- [ ] Task 2: `parseTypeDecl`/`_parseTypeSpec` (incl. `TypeDecl.Pos` from name token), `parseVarDecl`, `_attachEmbeds` (by `TokIndex`, immutable `claimedEmbeds`/`inFuncEmbeds` → `Program.UnclaimedEmbeds`), `parseVarSpec` (`declarations.js:299-400`, ~85)
  - Files: `internal/parser/decls_var.go`, `internal/parser/parser.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/embed_test.go` (every parser-level case of `test/unit/parser/embed-directives.test.js`: patterns + positions, grouped vars, local-var `InFunc` without mutating `ast.Directives`, unclaimed directive on the program, malformed `Error` carried, no parse error raised; `TypeDecl` `Pos`)
  - Done when: `go test -v ./internal/parser -run 'Decl|Embed'` passes
- [ ] Task 3: `parseConstDecl` + `_substituteIota` (recursing through all `Expr` sub-nodes and `ArrayType.Length`, leaving `Raw` empty on substituted `BasicLit`) (`declarations.js:401-483`, ~76)
  - Files: `internal/parser/decls_const.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/declarations_test.go` (`iota`, implied repeats, grouped blocks, `iota` inside `ArrayType.Length`, iota positions as in `test/unit/parser/positions.test.js:195`) + `internal/parser/corpus_test.go` (every `stdlib/**/*.go` and `example/**/*.go` parses with zero errors)
  - Done when: `go test -race -v ./internal/parser` passes
- [ ] Task 4: templ helpers — `parseExprTokens`, `parseExprListTokens`, `parseCondTokens`, `isTemplRaw`, `trimSemicolons`, `parseForHeader`, `parseAttrExprs` (`templ.js:1-157`, ~102; omit JS `Object.defineProperty` `attach` — Go `token.Attr` is immutable, so `parseAttrExprs` constructs `[]ast.TemplAttr` directly; sub-parsers pass empty `filename`/`source` for exact `ExprError`/`ForError` text)
  - Files: `internal/parser/templ_exprs.go`
  - Test: `internal/parser/templ_test.go` (attr expr/cond-bool parsing, `for` header forms, `ExprError`/`ForError` exact text without filename/context)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 5: `ParseTempl` decls (`templ`, `css`), HTML children/nodes/elements, `@comp`/`@templ.Raw` (guarding `len(trimmed) > 5` on malformed `@templ.Raw(`), `TemplChildren.{Expr,ExprError}` (`templ.js:158-309`, ~125; keep `parseTemplIf`/`parseTemplFor`/`parseTemplSwitch` stubs in `stubs.go` until Task 6; unclosed-tag `ParseError` populates `File`/`Line`/`Message`/`Text` with `filename == ""` → `"<templ>"`)
  - Files: `internal/parser/templ.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/templ_test.go` (`templ`/`css` decls, nested HTML elements, attributes, `@comp`/`@templ.Raw` incl. malformed `@templ.Raw(`, `TemplChildren`, unclosed tag error text via `ParseError.Text` incl. empty filename → `"<templ>"`)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 6: templ control flow — `if`/`else`, `for`, `switch`/`case`/`default` and case bodies (`templ.js:310-386`, ~71); delete `stubs.go`
  - Files: `internal/parser/templ_control.go`, `internal/parser/stubs.go` (deleted)
  - Test: `internal/parser/templ_test.go` (both `example/**/*.templ` parse with zero errors; control flow nesting, `case`/`default` bodies)
  - Done when: `go test -race -v ./internal/parser` passes and `test ! -e internal/parser/stubs.go`
- [ ] Task 7: `"parse"` daemon RPC
  - Files: `internal/daemon/handlers.go`
  - Test: `internal/daemon/handlers_test.go` (lex+parse Go & `.templ`, `generated` flag, malformed JSON params → `UsageError`, lex error / parse error / unclosed-tag error → `CompileError` with `Message` + `Diagnostics`)
  - Done when: `go test -race -count=5 ./internal/daemon/...` passes
- [ ] Task 8: `toParityJSON(ast)` harness (compact generic normalizer, ≤150 JS LOC — not 64 hand-written switches), `go-divergences.js` stage extension, unit tests, and `plan-paths.test.js` exemption cleanup
  - Files: `test/unit/go-frontend-parity.js`, `test/unit/go-divergences.js` (add `"parser"` and `"dts"` to valid stages), `test/unit/compiler/go-frontend-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/go-frontend-parity.js` from `EXEMPT` for `02-frontend/08`, `02-frontend/09`, and `08-release/03`; remove `test/unit/compiler/go-frontend-parity.test.js` from `EXEMPT` for `02-frontend/08` and `02-frontend/09`)
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js compiler/plan-paths.test.js` (all 64 kinds, single-named-return cycle break without recursion error, `_bodyless`/`_assignNode`/`_targetDirective`/`_namePos`/`rune`/`raw`, `TemplChildren`, nested templ `Token` arrays, `exprError?.message`/`forError?.message`, lone-surrogate `BasicLit` string, unmapped-field error, and `loadDivergences` accepting `"parser"`/`"dts"` while rejecting unknown stages)
  - Done when: `go-frontend-parity.test.js` unit checks and `plan-paths.test.js` pass
- [ ] Task 9: isolated child-process corpus harvesting (with `templDepth` guard, `Parser.prototype.parse` `generated` tracking, and `filename || undefined/null` replay) and full corpus parity sweep
  - Files: `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (inputs harvested from the 5 parser suites, `lexer-parser.test.js`, `templ.test.js`, plus all 68 `stdlib/**/*.go` and `example/` 39 `.go` + 2 `.templ`; per-suite input count > 0, `generated: true` inputs included, lex/parse errors and lone-surrogate strings compared)
  - Done when: zero unallowlisted AST/parse-error diffs, `go test -race -count=5 ./internal/parser/... ./internal/daemon/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
