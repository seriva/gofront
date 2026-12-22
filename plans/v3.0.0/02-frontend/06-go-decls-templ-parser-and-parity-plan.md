# Go Declarations, .templ Parser & AST Parity Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [05-go-parser-core-plan.md](05-go-parser-core-plan.md) (`internal/parser` core, types, expressions, statements). Prerequisite for [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) and `03-checker/01` (`internal/checker`). Ports `src/parser/declarations.js` (472L) and `src/parser/templ.js` (386L), deletes `internal/parser/stubs.go`, and wires the `"parse"` daemon RPC + JS↔Go AST parity harness. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Finish `internal/parser` by porting Go declarations (funcs, methods, signatures, type/var/const, `//go:embed` attachment, `iota` substitution), deleting `stubs.go`, porting the `.templ`/`css` parser, and proving zero unallowlisted AST/parse-error diffs against the JS parser across all parser unit suites, `stdlib/`, and `example/`.

**Done means:**
- `go test -race -count=5 ./internal/parser/... ./internal/daemon/...` passes with deterministic output, and `internal/parser/stubs.go` no longer exists.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`parse` RPC) and JS parse output/errors for every source harvested from the 5 `test/unit/parser/*.test.js` suites, `test/unit/compiler/lexer-parser.test.js`, `test/unit/compiler/templ.test.js`, all 68 `stdlib/**/*.go` files, and every `.go`/`.templ` file in `example/` (39 + 2) — with a per-suite harvested-input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go declarations, signatures, `//go:embed` attachment (`UnclaimedEmbeds`/`InFunc`), `iota`, `.templ`/`css` parser, `"parse"` daemon RPC, AST parity harness | `internal/parser/{declarations,signatures,decls_var,decls_const,templ_exprs,templ}.go`, delete `internal/parser/stubs.go`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` | |
| **Excluded: deferred** | `.d.ts` parser, `"parseDts"` RPC, and `internal/resolver` | [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) | Separate layer-2 packages |
| **Excluded: deferred** | Reporting unclaimed/misplaced `//go:embed` and invalid `//gofront:target` errors | Stage `03-checker` (`internal/checker`) | Parser attaches and preserves directives; checker reports them |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `//go:embed` | Parser never errors on embeds: `_attachEmbeds` attaches directives whose `TokIndex` equals the var's token index to a top-level spec (`VarSpec.Embeds`), flags ones before a local `var` (`InFunc: true`), and leaves unclaimed ones on `Program.UnclaimedEmbeds`; the **checker** reports them (`src/typechecker/index.js:985-996`) | `src/parser/declarations.js:351-366` |
| Directive inputs | Parser reads `dirs.Target`, `dirs.TargetDirective`, `dirs.Embeds`, and `dirs.IntrinsicAt(line-1)` / `dirs.NativeAt(line-1)` | `src/parser/declarations.js:48-88`, `src/parser/index.js:141-146` |
| Sourceless parse | `lexer-parser.test.js:1159` builds `new Parser(tokens)` with no source → parity inputs must be harvested at the lexer, not the parser | `grep 'new Parser('` |
| Corpus | 68 `stdlib/**/*.go`, 39 `.go` + 2 `.templ` in `example/`, 5 `test/unit/parser/*.test.js` suites, `lexer-parser.test.js`, `templ.test.js` | `find … \| wc -l` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Daemon RPC (`internal/daemon/handlers.go`)
- `"parse"`: params `{"source": string, "filename": string, "isTempl": bool, "generated": bool}` → lexes with `internal/lexer` then parses → result `{"ast": <ast.MarshalParityJSON>}` or `RPCError{Kind: "CompileError", Diagnostics: [<LexError|ParseError>]}`.

#### B. Parity Harness (`test/unit/go-frontend-parity.js`)
- `toParityJSON(ast)` maps a JS AST to the exact `ast.MarshalParityJSON` shape (`kind`, public fields, positions from `_line/_col`/`line/col`, `_embeds` → `embeds`, `_embedDirectives` → `unclaimedEmbeds`); drops only `_source`, `_filename`, `_tok`; any other unmapped JS field fails the test (no silent drops).
- Harvesting: wraps `Lexer.prototype.tokenize`/`TemplLexer.prototype.tokenize` (records `src`, filename, templ-ness) and `Parser`/`TemplParser` construction (`generated`) while importing each listed suite; dedupes inputs; diffs JS vs Go per input, honoring `test/unit/go-divergences.js`.

### 2. Invariants & Safety Bounds
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program` (Go uses `Program.UnclaimedEmbeds[i].InFunc` instead of mutating `d.inFunc = true`).
- `//go:embed` before a local `var` → `InFunc: true`; malformed directive keeps its `Error` for the checker; neither is a parse error.

---

## Implementation Tasks

### Phase 1: Declarations — funcs, methods & signatures
- [ ] Task 1.1: `parseTopDecl`, `parseFuncOrMethod`, `parseAsyncFuncOrMethod`, receivers, generic-receiver helpers, `//gofront:intrinsic`/`native` lookup at `line-1` (`declarations.js:1-157`, ~127)
  - Files: `internal/parser/declarations.go`
  - Test: `internal/parser/declarations_test.go` (funcs, methods, `async func`, unnamed/generic receivers, body-less intrinsic/native)
  - Done when: `go test -v ./internal/parser -run Decl` passes
- [ ] Task 1.2: `parseSignature`, `parseParamList`, `_isNamedParam`, `looksLikeType`, `parseReturnType` (`declarations.js:158-298`, ~117)
  - Files: `internal/parser/signatures.go`
  - Test: `internal/parser/declarations_test.go` (grouped/unnamed/variadic params, named/multiple results, generic result types)
  - Done when: `go test -v ./internal/parser -run Decl` passes

### Phase 2: Declarations — type/var/const, embeds & iota
- [ ] Task 2.1: `parseTypeDecl`/`_parseTypeSpec`, `parseVarDecl`, `_attachEmbeds` (by `TokIndex`, `UnclaimedEmbeds`/`InFunc`), `parseVarSpec` (`declarations.js:299-389`, ~76)
  - Files: `internal/parser/decls_var.go`
  - Test: `internal/parser/embed_test.go` (every parser-level case of `test/unit/parser/embed-directives.test.js`: patterns + positions, grouped vars, local-var `InFunc`, unclaimed directive on the program, malformed `Error` carried, no parse error raised)
  - Done when: `go test -v ./internal/parser -run 'Decl|Embed'` passes
- [ ] Task 2.2: `parseConstDecl` + `_substituteIota` (`declarations.js:390-472`, ~76); delete `stubs.go`
  - Files: `internal/parser/decls_const.go`, `internal/parser/stubs.go` (deleted)
  - Test: `internal/parser/declarations_test.go` (`iota`, implied repeats, grouped blocks, iota positions as in `positions.test.js:195`) + `internal/parser/corpus_test.go` (every `stdlib/**/*.go` and `example/**/*.go` parses with zero errors)
  - Done when: `go test -race -v ./internal/parser` passes and `test ! -e internal/parser/stubs.go`

### Phase 3: `.templ` parser, `parse` RPC & AST parity gate
- [ ] Task 3.1: templ helpers — `attach`, `parseExprTokens`, `parseExprListTokens`, `parseCondTokens`, `isTemplRaw`, `trimSemicolons`, `parseForHeader`, `parseAttrExprs` (`templ.js:1-157`, ~102)
  - Files: `internal/parser/templ_exprs.go`
  - Test: `internal/parser/templ_test.go` (attr expr/cond-bool parsing, `for` header forms)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 3.2: `ParseTempl` decls (`templ`, `css`), HTML children/nodes/elements, `@comp`/`@templ.Raw` (`templ.js:158-309`, ~125)
  - Files: `internal/parser/templ.go`
  - Test: `internal/parser/templ_test.go` (`templ`/`css` decls, nested HTML elements, attributes, `@comp`/`@templ.Raw`, unclosed tag error text)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 3.3: templ control flow — `if`/`else`, `for`, `switch`/`case`/`default` and case bodies (`templ.js:310-386`, ~71)
  - Files: `internal/parser/templ_control.go`
  - Test: `internal/parser/templ_test.go` (both `example/**/*.templ` parse with zero errors; control flow nesting, `case`/`default` bodies)
  - Done when: `go test -race -v ./internal/parser` passes
- [ ] Task 3.4: `"parse"` RPC + parity harness (`toParityJSON`, lexer/parser harvesting) and the AST section of the parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (inputs harvested from the 5 parser suites, `lexer-parser.test.js`, `templ.test.js`, plus all `stdlib/**/*.go` and `example/` `.go`/`.templ`; per-suite input count > 0; unmapped JS field fails)
  - Done when: zero unallowlisted AST/parse-error diffs, `go test -race ./internal/daemon` passes, and `node scripts/check-go-layers.js` passes
