# Templ Lexer & Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [04-go-lexer-plan.md](04-go-lexer-plan.md) (`internal/lexer` Go lexer + `"tokenize"` RPC) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `go-lexer-parity.test.js`). Split from the original `04-go-and-templ-lexer-plan.md` so every task is ≤106 JS code LOC for `Qwen4 A3B`. Prerequisite for [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) and [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md). Re-audited 2026-12-27 on `8548a7f9` (`src/lexer/templ-lexer.js`, 1,178L, unchanged since `383e69e2`): tasks ordered bottom-up with zero forward dependencies and zero `stubs.go`. User decision 2026-12-20: Go `TemplLexer` reproduces the JS fragment-relative error position (JS bug logged in `plans/follow-ups.md`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `TokenizeTempl` in `internal/lexer` with exact token, UTF-16 column, gap-resolution, CSS/HTML/raw-body, and lex-error parity against `src/lexer/templ-lexer.js`, verified via `isTempl: true` on the daemon `tokenize` RPC across both `example/**/*.templ` files and edge-case tables.

**Done means:**
- `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `tokenize` RPC (`isTempl: true`) and JS `TemplLexer` across both `example/**/*.templ` files (`example/hybrid/src/controls.templ`, `example/templ/src/render.templ`) and the `.templ` case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `TemplLexer` (Go regions, HTML, tags/attrs, gaps, raw `<script>`/`<style>`, CSS, expressions/control flow), `isTempl: true` in `tokenize` daemon RPC, `.templ` lexer parity tests | `internal/lexer/templ_*.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs are logged in `plans/follow-ups.md`, never fixed only in Go | Go-fragment lex errors keep fragment-relative positions; `TEMPL_KW`/`CSS_KW` and other tokens keep JS post-advance columns; `_skipHtmlComment` skips `<!--` and `-->` without incrementing `col` | |
| **Excluded: runtime / platform** | Using RE2 lookarounds | Hand-written `htmlTagStartAt(src, j)` replaces `HTML_TAG_START` (`\s+>(?![>=])`) | RE2 rejects negative lookaheads |
| **Excluded: deferred** | Parsing `.templ`/`css` and type-checking | `02-frontend/06–10` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (`src/lexer/templ-lexer.js` 1,178L, unchanged since tag `2.3.0` `383e69e2`; audited 2026-12-27).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Directives | `TemplLexer` carries no side channels (`Directives` is always `nil`) | `src/lexer/templ-lexer.js:205-264` |
| Lex errors & default filename | Templ own errors throw `Error("<file>:<line>:<col>: <msg>")` (default `"<templ>"` when `filename` is omitted/`undefined`); fragment errors keep unshifted fragment positions and pass `this.filename` (`"<templ>"` when omitted) to `new Lexer(src, this.filename)`. Unclosed tags at EOF are not lex errors | `src/lexer/templ-lexer.js:205,259-261,881-894`; Node probe on `templ () {}` & fragment error with `undefined`/`""`/`"x.templ"` |
| Lookahead regex & word classes | `HTML_TAG_START` (`src/lexer/templ-lexer.js:79-89`, used at `:146`, `:1103`: `\s+>(?![>=])`) is rejected by Go RE2; port as hand-written `htmlTagStartAt(src, j)` over a 64 UTF-16-code-unit window. Note `\/?>` has no lookahead (`if n<a>>1 {` is NOT a `TEMPL_IF`, while `if n<a >> 1 {` and `if n<a >= b {` ARE). `isWordChar` (`:93`) uses `/[\p{L}\p{N}_]/u` (`unicode.IsLetter`/`unicode.IsNumber`/`_`), while `_readWord`/`_atWord`/`_peekKeyword` use ASCII `\w` | `grep -nE '\(\?[=!<]|\\[1-9]' src/lexer/templ-lexer.js`; Node probe on `if n<a>>1 {`, `if n<a >> 1 {`, `if n<a >= b {` |
| HTML comment column quirk | `_skipHtmlComment()` (`src/lexer/templ-lexer.js:710-729`) does `this.pos += 4` (`<!--`) and `this.pos += 3` (`-->`) without incrementing `this.col` | Node probe: `\t<!-- hi --><span>x</span>` puts `<span>` at col `6` (not `13`); `\t<!-- a\nb --><span>x</span>` puts `<span>` at col `3` (not `6`) |
| UTF-16 `colShift` & multi-byte advances | `_goTokens(src, offset)` (`:881-895`) computes `colShift` in UTF-16 code units from the last `\n` to `offset`; `_lexRawBody` (`:695`) and `_lexBraceExprOrControl` (`:743`) advance through a matched slice (`example/templ/src/render.templ` contains `✓`, `✕`, `—`, `⚡`). Go must compute `colShift` in UTF-16 units (not UTF-8 bytes) and advance until byte offset reaches the match end | Node probe: `<p>⚡ { x }</p>` → `TEMPL_EXPR` col 7, `x` col 9; `<p>😀 { x }</p>` → `TEMPL_EXPR` col 8, `x` col 10 |
| Internal gap marker | `GAP = "HTML_GAP"` (`:62`) is module-private and not one of the 81 `T.*` or 17 `TT.*` kinds in `internal/token` (`02-frontend/01`). Use a package-private `token.Kind` sentinel in `internal/lexer` (stripped by `_resolveGaps`) and a local `keep []bool` slice instead of modifying `internal/token` | `src/lexer/templ-lexer.js:62,178-200`; `02-frontend/01` *A. `internal/token`* |
| Fixture corpus | Two `.templ` files exist in `example/`: `example/hybrid/src/controls.templ` (118 JS tokens) and `example/templ/src/render.templ` (251 JS tokens) | Node probe on `example/**/*.templ` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package lexer

// Directives is always nil: TemplLexer tokens carry no side channels.
// filename "" maps to JS omitted/undefined filename ("<templ>") at construction time
// (so both templ own errors and Go-fragment errors carry "<templ>"); note JS
// new TemplLexer(src, "") emits ":L:C: ..." / "Lex error at L:C: ...".
func TokenizeTempl(src, filename string) ([]token.Token, *ast.Directives, *LexError)
```
Error contract (`*LexError` from `04-go-lexer-plan.md`):
- Templ's own errors (`err(msg)`) populate `File: l.filename`, `Line: l.line`, `Col: l.col`, `Message: msg`, `Text: fmt.Sprintf("%s:%d:%d: %s", l.filename, l.line, l.col, msg)`.
- Go-fragment errors inside `_goTokens` propagate the `*LexError` returned by `Tokenize(chunk, l.filename)` verbatim (keeping its fragment-relative `Line`/`Col` and `Text` with `"Lex error at ..."` + context line).

Daemon RPC (`internal/daemon/handlers.go`): extend `"tokenize"` from `04-go-lexer-plan.md` to dispatch `isTempl: true` → `TokenizeTempl(params.Source, params.Filename)` (returning `directives: null` on success, and `RPCError{Kind: "CompileError", Message: lexErr.Text, Diagnostics: [{file, line, col, message}]}` on `*LexError`).

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8.
- Columns count UTF-16 code units everywhere (`01-prep/10` *Source positions*); `_goTokens` computes `colShift` in UTF-16 code units from the byte after the last `\n` to `offset`; multi-byte slice advances stop at byte offset (never `len(s)` rune calls).
- `TokenizeTempl` never panics or loops forever on malformed/truncated `.templ` input (including trailing `\` at EOF in `_skipGoString`/`_readQuotedString`); every failure returns a `*LexError`.
- No Go `regexp` port of `HTML_TAG_START` (`src/lexer/templ-lexer.js:79-89`).
- Package-private gap sentinel (`kindHTMLGap`) never escapes `TokenizeTempl`; `internal/token` is not modified.

### 3. Edge Cases & Error Handling
- `<script>`/`<style>` bodies as one `HTML_TEXT` (case-insensitive `</tag\s*>`, emitted only when `trim(text) != ""`); Go keywords in HTML text (`what if you want`, `what if <b>{ x }</b>`, `<b>wait</b> for { x }`, `if n<a>>1 {` vs `if n<a >> 1 {`); `:` inside `case`/`default` headers; same-line vs newline gaps (`_resolveGaps`); `ref="field"` attr without a `name` (while unquoted `ref=field` stays `static` with `name: "ref"`); `@Comp (args)` stripping whitespace between name and `(` with `offset = nameStart`; unclosed tags at EOF are not lex errors.
- JS quirks reproduced verbatim: Go-fragment errors keep fragment-relative line/col and context line (follow-up logged); `_skipHtmlComment` skips `<!--` and `-->` without incrementing `col`; `TEMPL_KW`/`CSS_KW`, `HTML_CLOSE`, `HTML_TEXT`, `TEMPL_IF`/`ELSE`/`FOR`/`SWITCH`/`CASE`/`DEFAULT`/`END`, `CSS_BODY`, `LBRACE`/`RBRACE` stamp positions exactly when JS does (before vs after advance).
- Non-ASCII (BMP `⚡`/`✓` and astral `😀`) before `{ expr }` on the same line shifts inner Go-token columns by UTF-16 code units.
- When sending `filename: ""` in parity tests, pass `undefined` (not `""`) to JS `new TemplLexer(src)`.

---

## Implementation Tasks

Tasks 1–11 are ordered bottom-up along the `src/lexer/templ-lexer.js` call graph so every task compiles and passes its tests standalone with zero forward dependencies and zero `stubs.go`. Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*).

- [ ] Task 1: `TemplLexer` state, UTF-16 `peek`/`advance`/`eof`, whitespace/comments, `err`, `_goTokens` (UTF-16 `colShift`, unshifted fragment errors), `isWs`/`isWordChar`, `_readWord`, `_atWord`/`_peekKeyword`/`_matchKeyword` (`src/lexer/templ-lexer.js:91-93,204-264,881-895,960-969,1160-1178`, 81 code LOC)
  - Files: `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_lexer_test.go` (templ error text `<file>:<line>:<col>: …`, `""` → `"<templ>"` default name for both templ errors and fragment errors, fragment lex error keeps fragment position, `_goTokens` UTF-16 `colShift` after BMP `⚡` and astral `😀`, `isWordChar` Unicode `\p{L}\p{N}_` vs ASCII `_readWord`/`_atWord`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 2: string/comment/balanced skippers (`goStringEnd`, `goCommentEnd`, `_skipBalanced`, `_skipGoString`, `_skipRawString`: `src/lexer/templ-lexer.js:97-119,1020-1068`, 60 code LOC)
  - Files: `internal/lexer/templ_scan.go`
  - Test: `internal/lexer/templ_lexer_test.go` (balanced skipping across strings/runes/raw strings/escapes, `goStringEnd`/`goCommentEnd` closed & unclosed, trailing `\` at EOF does not panic)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 3: CSS bodies (`_skipCssString`, `_lexCssBody`: `src/lexer/templ-lexer.js:401-462`, 56 code LOC)
  - Files: `internal/lexer/templ_css.go`
  - Test: `internal/lexer/templ_css_test.go` (nested `{}` in CSS, CSS `/* ... */` comments, single/double-quoted CSS strings & escapes, `unterminated string in css block`, `unclosed css block`, `CSS_BODY`/`RBRACE` positions)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 4: gap markers (package-private `kindHTMLGap` sentinel) and `_resolveGaps` (`src/lexer/templ-lexer.js:61-77,156-203,533-553`, 57 code LOC)
  - Files: `internal/lexer/templ_gaps.go`
  - Test: `internal/lexer/templ_gaps_test.go` (same-line space around `{ expr }`/`@comp`/inline tags/void tags kept as one `HTML_TEXT " "` or folded onto adjacent `HTML_TEXT`, duplicate gaps collapsed, newline gaps dropped, no `kindHTMLGap` token survives)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 5: `htmlTagStartAt` (RE2-free port of `HTML_TAG_START` over a 64 UTF-16-unit window), `_afterContent`, `_atBlockKeyword`, `_skipHtmlComment` (`src/lexer/templ-lexer.js:79-89,710-729,1078-1120`, 49 code LOC)
  - Files: `internal/lexer/templ_html_scan.go`
  - Test: `internal/lexer/templ_html_scan_test.go` (`htmlTagStartAt` on `<div>`, `<a />`, `<a >`, `<a>>1`, `<!--`, `</p`, `<a x`, 64-unit window boundary, and non-tags `i<n;`, `n<a {`, `n<a/2`, `n<a >> 1`, `n<a >= b`; `_atBlockKeyword` on text vs block headers; `_skipHtmlComment` reproducing JS `col` without `+4`/`+3` on single-line and multi-line comments)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 6: `case`/`default` colon scanning + `_atTextKeyword` (`caseCommentEnd`, `caseExprTokenEnd`, `_atCaseHeader`, `_caseHeaderColon`, `_atTextKeyword`: `src/lexer/templ-lexer.js:120-155,1069-1077,1121-1159`, 59 code LOC)
  - Files: `internal/lexer/templ_case_scan.go`
  - Test: `internal/lexer/templ_case_scan_test.go` (`:` inside case expressions, strings, runes, comments, and brackets; HTML tag stopping case scan; `_atCaseHeader` depth/line rules; `_atTextKeyword` dispatch)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 7: `{ expr }`, `{ children... }`, `@comp`, Go-expression readers, brace classification (`src/lexer/templ-lexer.js:730-774,896-934,970-1019`, 106 code LOC)
  - Files: `internal/lexer/templ_exprs.go`
  - Test: `internal/lexer/templ_exprs_test.go` (composite literals `[]int{1}`/`map[string]int{}`/`struct{}{}` and func literals inside `{ }` and headers, `TEMPL_CHILDREN` slot name & position, `@pkg.Comp(args)` and `@Comp (args)` positions, UTF-16 `colShift` in `{ expr }`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 8: open/close tags, 5 attribute kinds, raw `<script>`/`<style>` bodies, name/quoted-string readers (`src/lexer/templ-lexer.js:604-709,935-959`, 104 code LOC)
  - Files: `internal/lexer/templ_tags.go`
  - Test: `internal/lexer/templ_tags_test.go` (all 5 attr kinds incl. quoted nameless `ref="x"` vs unquoted `static` `ref=x`, `expr` and `cond-bool`, unquoted values, self-closing and void tags, raw `<script>`/`<style>` bodies with `<` and multi-byte UTF-8 inside, case-insensitive `</SCRIPT >`, `HTML_CLOSE` post-`>` col)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 9: HTML bodies, nodes (non-control branches) & text (`_lexHtmlBody`, `_lexHtmlBodyNodes`, `_lexHtmlNode`, `_lexHtmlText`: `src/lexer/templ-lexer.js:463-500,554-603,858-880`, 80 code LOC)
  - Files: `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_html_test.go` (nested elements, HTML comments incl. multi-line newline gap, `{ expr }`/`@comp` inside elements, Go keywords in HTML text, non-breaking space kept in text, unclosed tag at EOF is not an error)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 10: control flow (`_lexCaseBody`, `_lexCaseBodyNodes`, `_lexTemplIf`, `_lexTemplFor`, `_lexTemplSwitch`, plus wiring `if`/`for`/`switch` branches in `_lexHtmlNode`: `src/lexer/templ-lexer.js:501-532,775-857`, 94 code LOC)
  - Files: `internal/lexer/templ_control.go`, `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_control_test.go` (`if`/`else if`/`else` chains, `for` loops, `switch`/`case`/`default` incl. `default:` → `ValueNull`, `TEMPL_END` placement, element depth tracking inside case bodies, `expected ':' after case`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 11: `TokenizeTempl` main loop + `_lexGoChunk` + `_lexBlockDecl` (`src/lexer/templ-lexer.js:265-400`, 94 code LOC)
  - Files: `internal/lexer/templ_decls.go`, `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_decls_test.go` (pure-Go `.templ` file equals `Tokenize` output with positions, `templ`/`css` decl headers and post-keyword token positions, full mixed Go/`css`/`templ` files, both `example/hybrid/src/controls.templ` and `example/templ/src/render.templ` tokenize with zero errors)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 12: `isTempl: true` in the `tokenize` RPC and templ parity
  - Files: `internal/daemon/handlers.go`, `internal/daemon/handlers_test.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `internal/daemon/handlers_test.go` (`isTempl: true` returns `directives: null` on success, templ & fragment `*LexError` → `CompileError`); `node test/unit/run.js compiler/go-lexer-parity.test.js` (both `example/**/*.templ` files and the `.templ` edge-case table covering every *Edge Cases* bullet; pass `undefined`, not `""`, to JS `new TemplLexer(src)` when sending `filename: ""`)
  - Done when: zero templ diffs, `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes, `node scripts/check-go-layers.js` passes, and `npm run check` passes
