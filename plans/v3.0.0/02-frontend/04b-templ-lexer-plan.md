# Templ Lexer & Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [04a-go-lexer-plan.md](04a-go-lexer-plan.md) (`internal/lexer` Go lexer + `"tokenize"` RPC) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `go-lexer-parity.test.js`). Split from the original `04-go-and-templ-lexer-plan.md` so every task is ≤106 JS code LOC for `Qwen4 A3B`. Prerequisite for [05a-go-parser-types-and-signatures-plan.md](05a-go-parser-types-and-signatures-plan.md) and [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md). Re-audited 2026-12-26 on `383e69e2`: ports `src/lexer/templ-lexer.js` (1,178L). User decision 2026-12-20: Go `TemplLexer` reproduces the JS fragment-relative error position (JS bug logged in `plans/follow-ups.md`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `TokenizeTempl` in `internal/lexer` with exact token, UTF-16 column, gap-resolution, CSS/HTML/raw-body, and lex-error parity against `src/lexer/templ-lexer.js`, verified via `isTempl: true` on the daemon `tokenize` RPC across both `example/**/*.templ` files and edge-case tables.

**Done means:**
- `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `tokenize` RPC (`isTempl: true`) and JS `TemplLexer` across both `example/**/*.templ` files and the `.templ` case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `TemplLexer` (Go regions, HTML, tags/attrs, gaps, raw `<script>`/`<style>`, CSS, expressions/control flow), `isTempl: true` in `tokenize` daemon RPC, `.templ` lexer parity tests | `internal/lexer/templ_*.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs are logged in `plans/follow-ups.md`, never fixed only in Go | Go-fragment lex errors in `.templ` keep fragment-relative positions; `TEMPL_KW`/`CSS_KW` stamped after the keyword | |
| **Excluded: runtime / platform** | Using RE2 lookarounds | Hand-written `htmlTagStartAt(src, j)` replaces `HTML_TAG_START` (`\s+>(?![>=])`) | RE2 rejects negative lookaheads |
| **Excluded: deferred** | Parsing `.templ`/`css` and type-checking | `02-frontend/05a–07b` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Directives | `TemplLexer` carries no side channels (`Directives` is always `nil`) | `src/lexer/templ-lexer.js:205-264` |
| Lex errors | Templ own errors throw `Error("<file>:<line>:<col>: <msg>")` (default `<templ>`); fragment errors keep unshifted fragment positions (reproduced; logged as follow-up). Unclosed tags at EOF are not lex errors | `src/lexer/templ-lexer.js:205,259-261,881-894` |
| Lookahead regex | `HTML_TAG_START` (`src/lexer/templ-lexer.js:79-89`, used at `:146`, `:1103`: `\s+>(?![>=])`) is rejected by Go RE2; port as hand-written `htmlTagStartAt(src, j)` over a 64 UTF-16-code-unit window | `grep -nE '\(\?[=!<]|\\[1-9]' src/lexer/templ-lexer.js` |
| Line-boundary fixes | `_skipHtmlComment()` spans `:710-729` (owned by Task 5, not Task 7); `isWs`/`isWordChar` are `:91-93`; `caseCommentEnd` starts at `:120` (owned by Task 10, not Task 2); `_lexGoChunk` starts at `:312` (owned by Task 3, not Task 2) | Direct read of `src/lexer/templ-lexer.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package lexer

// Directives is always nil: TemplLexer tokens carry no side channels.
// filename "" maps to JS omitted/undefined filename ("<templ>"); note JS new TemplLexer(src, "") emits ":L:C: ...".
func TokenizeTempl(src, filename string) ([]token.Token, *ast.Directives, *LexError)
```
Daemon RPC (`internal/daemon/handlers.go`): extend `"tokenize"` from `04a-go-lexer-plan.md` to dispatch `isTempl: true` → `TokenizeTempl(params.Source, params.Filename)`.

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8.
- Columns count UTF-16 code units everywhere (`01-prep/04` *Source positions*).
- `TokenizeTempl` never panics or loops forever on malformed/truncated `.templ` input; every failure returns a `*LexError`.
- No Go `regexp` port of `HTML_TAG_START` (`src/lexer/templ-lexer.js:79-89`).

### 3. Edge Cases & Error Handling
- `<script>`/`<style>` bodies as one `HTML_TEXT`; Go keywords in HTML text; `:` inside `case`/`default` headers; same-line vs newline gaps (`_resolveGaps`); `ref` attrs without a name; unclosed tags at EOF are not lex errors; Go-fragment errors keep fragment-relative line/col and context line (JS bug, follow-up logged); `TEMPL_KW`/`CSS_KW` and other templ token positions exactly as JS stamps them.
- When sending `filename: ""` in parity tests, pass `undefined` (not `""`) to JS `new TemplLexer(src)`.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*).

- [ ] Task 1: `TemplLexer` state, `peek`/`advance`/`eof`, whitespace/comments, `err`, `_goTokens` (unshifted fragment errors), `isWs`/`isWordChar`, word/keyword helpers (`src/lexer/templ-lexer.js:91-93,205-264,881-895,960-968,1160-1178`, ~77 code LOC)
  - Files: `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_lexer_test.go` (templ error text `<file>:<line>:<col>: …`, `"<templ>"` default name, fragment lex error keeps fragment position)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 2: `TokenizeTempl` main loop + `goStringEnd`, `goCommentEnd`, `_skipBalanced`, `_skipGoString`, `_skipRawString` (`src/lexer/templ-lexer.js:97-119,265-311,1020-1068`, ~78 code LOC)
  - Files: `internal/lexer/templ_scan.go`, `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_lexer_test.go` (pure-Go `.templ` file equals `Tokenize` output with positions, balanced skipping across strings/comments)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 3: `_lexGoChunk`, `_lexBlockDecl` (`src/lexer/templ-lexer.js:312-400`, ~71 code LOC)
  - Files: `internal/lexer/templ_decls.go`, `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_decls_test.go` (`templ`/`css` decl headers and their token positions)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 4: CSS bodies (`_skipCssString`, `_lexCssBody`: `src/lexer/templ-lexer.js:401-462`, ~49 code LOC)
  - Files: `internal/lexer/templ_css.go`, `internal/lexer/templ_decls.go`
  - Test: `internal/lexer/templ_decls_test.go` (CSS comments and strings, `unclosed css block`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 5: `htmlTagStartAt` (RE2-free port of `HTML_TAG_START`, `:79-89`), `_atTextKeyword`, `_afterContent`, `_atBlockKeyword`, `_skipHtmlComment` (`src/lexer/templ-lexer.js:79-89,710-729,1069-1120`, ~60 code LOC)
  - Files: `internal/lexer/templ_html_scan.go`
  - Test: `internal/lexer/templ_html_test.go` (`htmlTagStartAt` on `<div>`, `<a />`, `<!--`, `</p`, `<a x`, and non-tags `i<n;`, `n<a {`, `n<a/2`, `n<a >> 1`, `n<a >= b`; HTML comment skip)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 6: HTML bodies, nodes & text (`_lexHtmlBody`, `_lexHtmlBodyNodes`, `_lexHtmlNode`, `_lexHtmlText`: `src/lexer/templ-lexer.js:463-500,554-603,858-880`, ~76 code LOC)
  - Files: `internal/lexer/templ_html.go`, `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_html_test.go` (nested elements, Go keywords in HTML text, unclosed tag at EOF is not an error)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 7: open/close tags, 5 attribute kinds, raw `<script>`/`<style>` bodies, name/quoted-string readers (`src/lexer/templ-lexer.js:604-709,935-959`, ~103 code LOC)
  - Files: `internal/lexer/templ_tags.go`, `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_tags_test.go` (each attr kind incl. nameless `ref`, unquoted value, self-closing and void tags, raw bodies with `<` inside, case-insensitive `</SCRIPT >`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 8: gap markers and `_resolveGaps` (`src/lexer/templ-lexer.js:61-77,156-204,533-553`, ~58 code LOC)
  - Files: `internal/lexer/templ_gaps.go`, `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_gaps_test.go` (same-line space around `{ expr }`/`@comp`/inline tags kept as one `HTML_TEXT " "`, newline gaps dropped, no `HTML_GAP` token survives)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 9: `{ expr }`, `{ children... }`, `@comp`, Go-expression readers, brace classification (`src/lexer/templ-lexer.js:730-774,896-934,970-1019`, ~106 code LOC)
  - Files: `internal/lexer/templ_exprs.go`, `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_exprs_test.go` (composite literals and func literals inside `{ }`, `TEMPL_CHILDREN` slot name, `@pkg.Comp(args)` positions)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 10: `case`/`default` colon scanning (`caseCommentEnd`, `caseExprTokenEnd`, `_atCaseHeader`, `_caseHeaderColon`: `src/lexer/templ-lexer.js:120-155,1121-1159`, ~54 code LOC)
  - Files: `internal/lexer/templ_case_scan.go`
  - Test: `internal/lexer/templ_control_test.go` (`:` inside case expressions, strings, and comments)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 11: control flow (`_lexCaseBody`, `_lexCaseBodyNodes`, `_lexTemplIf`, `_lexTemplFor`, `_lexTemplSwitch`: `src/lexer/templ-lexer.js:501-532,775-857`, ~80 code LOC)
  - Files: `internal/lexer/templ_control.go`, `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_control_test.go` (`else if` chains, `default:` → value null, `TEMPL_END` placement)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 12: `isTempl: true` in the `tokenize` RPC and templ parity
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (both `example/**/*.templ` files and the `.templ` edge-case table; pass `undefined`, not `""`, to JS `new TemplLexer(src)` when sending `filename: ""`)
  - Done when: zero templ diffs, `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes, `node scripts/check-go-layers.js` passes, and `npm run check` passes
