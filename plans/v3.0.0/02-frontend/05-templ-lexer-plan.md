# Templ Lexer & Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [04-go-lexer-plan.md](04-go-lexer-plan.md) (`internal/lexer` Go lexer + `"tokenize"` RPC) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `test/unit/compiler/go-lexer-parity.test.js`). Split from the original `04-go-and-templ-lexer-plan.md` so every task is ≤106 JS code LOC for `Qwen4 A3B`. Prerequisite for [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) and [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md). Re-audited on `a14b8df1` (`src/lexer/templ-lexer.js`, 1,178L, unchanged since tag `2.3.0` `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, RE2-free pseudocode, JS→Go gotchas, and concrete test assertions (with Task 13 honestly tagged `Frontier` for `.templ` parity debugging); tasks ordered bottom-up with zero forward dependencies and zero `stubs.go`. User decision 2026-12-20: Go `TemplLexer` reproduces the JS fragment-relative error position (JS bug logged in `plans/follow-ups.md`). **Model tier:** Qwen4 (Task 13: Frontier).  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `TokenizeTempl` in `internal/lexer` with exact token, UTF-16 column, gap-resolution, CSS/HTML/raw-body, and lex-error parity against `src/lexer/templ-lexer.js`, verified via `isTempl: true` on the daemon `"tokenize"` RPC across both `example/**/*.templ` files and edge-case tables.

**Done means:**
- `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `"tokenize"` RPC (`isTempl: true`) and JS `TemplLexer` across both `example/**/*.templ` files (`example/hybrid/src/controls.templ`, `example/templ/src/render.templ`) and the `.templ` case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `TemplLexer` (Go regions, HTML, tags/attrs, gaps, raw `<script>`/`<style>`, CSS, expressions/control flow), `isTempl: true` in `"tokenize"` daemon RPC, `.templ` lexer parity tests | `internal/lexer/{templ_lexer,templ_scan,templ_css,templ_gaps,templ_html_scan,templ_case_scan,templ_exprs,templ_tags,templ_html,templ_control,templ_decls}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs are logged in `plans/follow-ups.md`, never fixed only in Go | Go-fragment lex errors keep fragment-relative positions; `TEMPL_KW`/`CSS_KW`/`HTML_CLOSE`/`HTML_TEXT`/control tokens keep exact JS pre- vs post-advance columns; `skipHtmlComment` skips `<!--` and `-->` without incrementing `col` | |
| **Excluded: runtime / platform** | Using RE2 lookarounds | Hand-written `htmlTagStartAt(src, j)` replaces `HTML_TAG_START` (`\s+>(?![>=])`) | RE2 rejects negative lookaheads |
| **Excluded: deferred** | Parsing `.templ`/`css` and type-checking | `02-frontend/06–10` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/lexer/templ-lexer.js`, 1,178L, unchanged since tag `2.3.0` `383e69e2`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Directives | `TemplLexer` carries no side channels (`Directives` is always `nil`) | `src/lexer/templ-lexer.js` (`TemplLexer` constructor, `tokenize`) |
| Lex errors & default filename | Templ own errors (`TemplLexer.err`) throw `Error("<file>:<line>:<col>: <msg>")` (default `"<templ>"` when `filename` is omitted/`undefined`); fragment errors (`TemplLexer._goTokens`) keep unshifted fragment positions and pass `this.filename` (`"<templ>"` when omitted) to `new Lexer(src, this.filename)`. Unclosed tags at EOF are not lex errors | `src/lexer/templ-lexer.js` (`TemplLexer` constructor, `err`, `_goTokens`); Node probes on `a14b8df1` (`templ () {}` → `"<templ>:1:7: expected component name after 'templ'"`; `<div>{ @ }</div>` → `"Lex error at <templ>:1:2: Unexpected character: '@'\n  1 | @"`) |
| Lookahead regex & word classes | `HTML_TAG_START` (`src/lexer/templ-lexer.js`, used in `caseExprTokenEnd` and `TemplLexer._atBlockKeyword`: `\s+>(?![>=])`) is rejected by Go RE2; port as hand-written `htmlTagStartAt(src, j)` over a 64 UTF-16-code-unit window. Note `\/?>` has no lookahead (`if n<a>>1 {` is NOT a `TEMPL_IF`, while `if n<a >> 1 {` and `if n<a >= b {` ARE). `isWordChar` uses `/[\p{L}\p{N}_]/u` (`unicode.IsLetter(r) || unicode.IsNumber(r) || r == '_'`), while `_readWord`/`_atWord`/`_peekKeyword` use ASCII `\w` (`[A-Za-z0-9_]`) | `grep -nE '\(\?[=!<]|\\[1-9]' src/lexer/templ-lexer.js`; Node probes on `if n<a>>1 {`, `if n<a >> 1 {`, `if n<a >= b {` |
| HTML comment column quirk | `TemplLexer._skipHtmlComment` does `this.pos += 4` (`<!--`) and `this.pos += 3` (`-->`) without incrementing `this.col` | Node probes on `a14b8df1`: `\t<!-- hi --><span>x</span>` puts `<span>` at col `6` (not `13`); `\t<!-- a\nb --><span>x</span>` puts `<span>` at col `3` (not `6`) |
| UTF-16 `colShift` & multi-byte advances | `TemplLexer._goTokens(src, offset)` computes `colShift` in UTF-16 code units from the last `\n` to `offset`; `_lexRawBody` and `_lexBraceExprOrControl` advance through a matched slice (`example/templ/src/render.templ` contains `✓`, `✕`, `—`, `⚡`). Go must compute `colShift` in UTF-16 units (not UTF-8 bytes) and advance until byte offset reaches the match end (never `len(text)` rune calls) | Node probes on `a14b8df1`: `<p>⚡ { x }</p>` → `HTML_TEXT:"⚡ "@2:5`, `TEMPL_EXPR@2:6`, `x@2:8`; `<p>😀 { x }</p>` → `HTML_TEXT:"😀 "@2:6`, `TEMPL_EXPR@2:7`, `x@2:9` (with leading `\t`, each col shifts +1) |
| Internal gap marker | `GAP = "HTML_GAP"` (`src/lexer/templ-lexer.js`) is module-private and not one of the 81 `T.*` or 17 `TT.*` kinds in `internal/token` (`02-frontend/01`). Use a package-private `token.Kind` sentinel (`kindHTMLGap`) in `internal/lexer` (stripped by `resolveGaps`) and a local `keep []bool` slice instead of modifying `internal/token` | `src/lexer/templ-lexer.js` (`GAP`, `keepsGap`, `_resolveGaps`); `02-frontend/01` *A. `internal/token`* |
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
- **Error contract (`*LexError` & `lexBail` from `04-go-lexer-plan.md`):**
  - Templ's own errors (`l.err(msg)`) panic with `lexBail{err: &LexError{File: l.filename, Line: l.line, Col: l.col, Message: msg, Text: fmt.Sprintf("%s:%d:%d: %s", l.filename, l.line, l.col, msg)}}`.
  - Go-fragment errors inside `l.goTokens(chunk, offset)` propagate the `*LexError` returned by `Tokenize(chunk, l.filename)` verbatim via `panic(lexBail{err: lexErr})` (keeping its fragment-relative `Line`/`Col` and `Text` with `"Lex error at ..."` + context line).
- **Daemon RPC (`internal/daemon/handlers.go`, Task 12):** extend `"tokenize"` from `04-go-lexer-plan.md` to dispatch `isTempl: true` → `TokenizeTempl(p.Source, p.Filename)` (returning `directives: null` on success via `ast.MarshalDirectivesJSON(nil)`, and `ErrKindCompile` on `*LexError`).

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8.
- Columns count UTF-16 code units everywhere (`01-prep/10` *Source positions*); `goTokens` computes `colShift` in UTF-16 code units from the byte after the last `\n` to `offset`; multi-byte slice advances stop at byte offset (never `len(s)` `advance()` calls).
- `TokenizeTempl` never panics or loops forever on malformed/truncated `.templ` input (including trailing `\` at EOF in `skipGoString`/`readQuotedString`); every failure returns a `*LexError`.
- No Go `regexp` port of `HTML_TAG_START` (`src/lexer/templ-lexer.js`).
- Package-private gap sentinel (`kindHTMLGap`) never escapes `TokenizeTempl`; `internal/token` is not modified.

### 3. Edge Cases & Error Handling
- `<script>`/`<style>` bodies as one `HTML_TEXT` (case-insensitive `</tag\s*>`, emitted only when trimmed text is non-empty); Go keywords in HTML text (`what if you want`, `what if <b>{ x }</b>`, `<b>wait</b> for { x }`, `if n<a>>1 {` vs `if n<a >> 1 {` vs `if n<a >= b {`); `:` inside `case`/`default` headers; same-line vs newline gaps (`resolveGaps`); `ref="field"` attr without a `name` (while unquoted `ref=field` stays `static` with `name: "ref"`); `@Comp (args)` stripping whitespace between name and `(` with `offset = nameStart`; unclosed tags at EOF are not lex errors.
- JS quirks reproduced verbatim: Go-fragment errors keep fragment-relative line/col and context line (follow-up logged); `skipHtmlComment` skips `<!--` and `-->` without incrementing `col`; every token stamps its exact JS pre- vs post-advance position (`TEMPL_KW`, `CSS_KW`, `IDENT` decl name, `LBRACE`, `RBRACE`, `HTML_CLOSE`, `HTML_TEXT`, `TEMPL_IF`/`ELSE`/`FOR`/`SWITCH`/`CASE`/`DEFAULT`/`END`, `CSS_BODY` use post-advance `col`, whereas `HTML_OPEN`/`HTML_SELF`, `TEMPL_EXPR`, `TEMPL_COMP`, `TEMPL_CHILDREN`, raw `<script>`/`<style>` `HTML_TEXT` use pre-advance `col`).
- Non-ASCII (BMP `⚡`/`✓` and astral `😀`) before `{ expr }` on the same line shifts inner Go-token columns by UTF-16 code units.
- When sending `filename: ""` in parity tests, pass `undefined` (not `""`) to JS `new TemplLexer(src)`.

---

## Implementation Tasks

Tasks 1–11 are ordered bottom-up along the `src/lexer/templ-lexer.js` call graph so every task compiles and passes its tests standalone with zero forward dependencies and zero `stubs.go`. Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Tasks 1–12 are sized for `Qwen4`; Task 13 is honestly tagged `Frontier` (`.templ` corpus parity debugging).

### Foundation, Skippers & CSS

- [ ] Task 1: `templLexer` state, UTF-16 primitives, comments, `err`, `goTokens`, and word helpers (`internal/lexer/templ_lexer.go`)
  - Files: `internal/lexer/templ_lexer.go`, `internal/lexer/templ_lexer_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `fmt`, `strings`, `unicode`, `unicode/utf8`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`isWs`, `isWordChar`, `TemplLexer` constructor, `peek`, `advance`, `eof`, `skipWhitespace`, `skipLineComment`, `skipBlockComment`, `err`, `_goTokens`, `_readWord`, `_atWord`, `_peekKeyword`, `_matchKeyword`).
    - Dependency table:
      | JS helper | Existing Go symbol/signature |
      |---|---|
      | `new Lexer(src, filename).tokenize()` | `Tokenize(src, filename string) ([]token.Token, *ast.Directives, *LexError)` (`internal/lexer/lexer.go`, `02-frontend/04`) |
      | `LexError` / bail recovery | `LexError`, `lexBail`, `catchLexError` (`internal/lexer/lexer.go`, `02-frontend/04`) |
      | UTF-16 code-unit length | `token.UTF16Len(r rune) int` (`internal/token/token.go`) |
      | ECMAScript `\s` & trim helpers | `isJSWhitespaceRune(r rune) bool`, `trimJSWhitespace`, `trimLeftJSWhitespace`, `trimRightJSWhitespace` (`internal/lexer/directives.go`, `02-frontend/04` Task 9) |
    - Exact unexported types & methods in `internal/lexer/templ_lexer.go`:
      - `func isASCIIAlpha(b byte) bool { return (b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') }`
      - `type caseBodyState struct { depth int; line int }`
      - `type templLexer struct { src, filename string; pos, line, col int; tokens []token.Token; caseBody *caseBodyState }`
      - `func newTemplLexer(src, filename string) *templLexer`: if `filename == ""` sets `filename = "<templ>"`, initializes `line: 1, col: 1, tokens: []token.Token{}`.
      - `eof() bool`, `peekByte(n int) (byte, bool)`, `advance() (rune, bool)` (if `l.eof() { return 0, false }`; else decodes UTF-8 rune, updates `line++`/`col = 1` on `'\n'`, else `col += token.UTF16Len(r)` — EOF no-op ensures `lexGoExprBeforeBrace()` calling `advance()` at EOF never corrupts `l.col`), `advanceTo(endByte int)` (loops `for l.pos < endByte && !l.eof() { l.advance() }` — safe for multi-byte UTF-8 slices!), `skipWhitespace()`, `skipLineComment()`, `skipBlockComment()` (bails `l.err("unterminated block comment")` on EOF), `err(msg string)` (panics `lexBail{err: &LexError{File: l.filename, Line: l.line, Col: l.col, Message: msg, Text: fmt.Sprintf("%s:%d:%d: %s", l.filename, l.line, l.col, msg)}}`).
      - `goTokens(src string, offset int) []token.Token`:
        ```go
        before := l.src[:offset]
        lineShift := strings.Count(before, "\n")
        lastNL := strings.LastIndexByte(before, '\n')
        colShift := utf16LenString(before[lastNL+1:])
        toks, _, lexErr := Tokenize(src, l.filename)
        if lexErr != nil {
            panic(lexBail{err: lexErr}) // preserves fragment-relative Line/Col/Text
        }
        out := make([]token.Token, 0, len(toks))
        for _, t := range toks {
            if t.Kind == token.EOF {
                continue
            }
            if t.Pos.Line == 1 {
                t.Pos.Col += colShift
            }
            t.Pos.Line += lineShift
            out = append(out, t)
        }
        return out
        ```
      - `utf16LenString(s string) int`: sums `token.UTF16Len(r)` over `for _, r := range s` (1 per invalid UTF-8 byte).
      - `isTemplWs(b byte) bool` (`' '`, `'\t'`, `'\r'`, `'\n'`), `isASCIIWordByte(b byte) bool` (`[A-Za-z0-9_]`), `isWordRune(r rune) bool` (`unicode.IsLetter(r) || unicode.IsNumber(r) || r == '_'`).
      - `readWord() string` (ASCII `isASCIIWordByte`), `peekKeyword(word string) bool` (`strings.HasPrefix(l.src[l.pos:], word)` and next byte absent or `!isASCIIWordByte`), `atWord(word string) bool` (`peekKeyword(word)` and previous byte absent or `!isASCIIWordByte`), `matchKeyword(word string) bool` (consumes `len(word)` ASCII bytes via `advance()`).
    - Gotchas: `colShift` MUST be UTF-16 code units (NEVER byte offset `offset - (lastNL + 1)`); `isWordRune` uses `unicode.IsNumber` (matching JS `\p{N}`), while `readWord`/`atWord`/`peekKeyword` use ASCII `\w` (`[A-Za-z0-9_]`); `goTokens` always returns non-nil `[]token.Token{}`.
    - Non-goals: `TokenizeTempl` entry point lands in Task 11 once all helpers exist.
  - Test: `internal/lexer/templ_lexer_test.go` — `newTemplLexer("", "")` defaults `filename` to `"<templ>"`; `l.err("boom")` → `Text == "<templ>:1:1: boom"`; `goTokens` on `"@"` inside `"<p>⚡ @</p>"` propagates fragment-relative `LexError{File: "<templ>", Line: 1, Col: 2, Text: "Lex error at <templ>:1:2: Unexpected character: '@'\n  1 | @"}`; `goTokens` after BMP `"<p>⚡ "` shifts line-1 col by +5 (not +7 bytes) and after astral `"<p>😀 "` shifts by +6 (not +8 bytes); `isWordRune('π') -> true`, `isWordRune('²') -> true`, `readWord` stops at `'π'`; `atWord("if")` false inside `"motif"`.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 2: String, comment & balanced skippers (`internal/lexer/templ_scan.go`)
  - Files: `internal/lexer/templ_scan.go`, `internal/lexer/templ_lexer_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `strings`).
    - JS anchors: `src/lexer/templ-lexer.js` (`goStringEnd`, `goCommentEnd`, `TemplLexer._skipBalanced`, `_skipGoString`, `_skipRawString`).
    - Existing Go dependencies (Task 1): `templLexer`, `eof`, `peekByte`, `advance` (`internal/lexer/templ_lexer.go`).
    - Exact unexported functions & methods in `internal/lexer/templ_scan.go`:
      - `func goStringEnd(src string, j int) int`: `quote := src[j]`; scans `k := j + 1; k < len(src); k++`; returns `k + 1` on `src[k] == quote`, continues on `` quote == '`' ``, returns `-1` on `'\n'`, increments `k++` on `'\\'`; returns `-1` at EOF.
      - `func goCommentEnd(src string, j int) int`: if `j+1 < len(src) && src[j+1] == '/'`, returns index of `'\n'` at/after `j` (or `-1` if none); else searches `"*/"` at/after `j+2` returning `end + 2` (or `-1`).
      - `func (l *templLexer) skipGoString(quote byte)`: consumes opening quote; loops until `eof()`: on `'\\'` calls `l.advance()` then `if !l.eof() { l.advance() }` (EOF-safe!); on `quote` calls `l.advance()` and returns; else `l.advance()`.
      - `func (l *templLexer) skipRawString()`: consumes `` ` ``, loops until `` ` `` or `eof()`, consumes closing `` ` `` if `!l.eof()`.
      - `func (l *templLexer) skipBalanced(open, close byte)`: tracks `depth := 0`; inside loop skips `"`/`'` via `skipGoString`, `` ` `` via `skipRawString`; increments `depth` on `open`, decrements on `close` and when `depth == 0` consumes `close` and returns.
    - Gotchas: `skipGoString` MUST check `if !l.eof()` before the second `advance()` on `'\\'` so a trailing backslash at EOF never panics or loops; `goStringEnd` scans bytes safely because `"`, `'`, `` ` ``, `\n`, `\` are ASCII `< 0x80` and can never appear inside multi-byte UTF-8 sequences; in `goCommentEnd`, `strings.IndexByte(src[j:], '\n')` and `strings.Index(src[j+2:], "*/")` return offsets **relative to the slice start**, so add `j` (or `j + 4` for `"*/"`, guarding `j+2 <= len(src)` before slicing) when returning absolute indices in `src`.
    - Non-goals: CSS strings live in Task 3 (`templ_css.go`).
  - Test: extend `internal/lexer/templ_lexer_test.go` — `goStringEnd("\"a\\\"b\"", 0) -> 6`, `goStringEnd("\"a\nb\"", 0) -> -1`, `goStringEnd("`a\nb`", 0) -> 5`, `goStringEnd("\"\\", 0) -> -1`; `goCommentEnd("// hi\nx", 0) -> 5`, `goCommentEnd("// hi", 0) -> -1`, `goCommentEnd("/* a */x", 0) -> 7`, `goCommentEnd("/* a", 0) -> -1`; `skipBalanced('(', ')')` over `(a, "()", ')', ` + "`()`" + `, (b))` stops right after final `)`; `skipGoString('"')` on `"abc\` at EOF returns cleanly without panic.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: CSS bodies (`internal/lexer/templ_css.go`)
  - Files: `internal/lexer/templ_css.go`, `internal/lexer/templ_css_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`TemplLexer._skipCssString`, `TemplLexer._lexCssBody`).
    - Existing Go dependencies (Task 1): `templLexer`, `eof`, `peekByte`, `advance`, `skipBlockComment`, `err`, `token.CSS_BODY`, `token.RBRACE`.
    - Exact unexported methods in `internal/lexer/templ_css.go`:
      - `skipCssString(quote byte)`: consumes opening quote; loops until `eof()`: on `'\\'` advances and if `!eof()` advances again; on `quote` advances and returns; on `'\n'` calls `l.err("unterminated string in css block")`; else advances. At EOF calls `l.err("unterminated string in css block")`.
      - `lexCssBody()`: saves `start := l.pos`, `depth := 1`; loops until `eof()`: skips `/* ... */` via `advance(); advance(); skipBlockComment()`, skips `"`/`'` via `skipCssString`, increments `depth` on `'{'`, decrements `depth` on `'}'` and when `depth == 0`:
        1. Pushes `token.Token{Kind: token.CSS_BODY, Value: l.src[start:l.pos], Pos: token.Pos{File: l.filename, Line: l.line, Col: l.col}}` (BEFORE advancing past `}`!).
        2. Calls `l.advance()` (consumes `}`).
        3. Pushes `token.Token{Kind: token.RBRACE, Value: "}", Pos: token.Pos{File: l.filename, Line: l.line, Col: l.col}}` (AFTER advancing past `}`!).
        4. Returns.
        At EOF calls `l.err("unclosed css block")`.
    - Gotchas: exact `Pos` timestamps on `CSS_BODY` (at `}` before advance) and `RBRACE` (after advance past `}`); `/*` inside CSS strings is ignored while `"`/`}` inside CSS comments is ignored.
    - Non-goals: `css Name() {` header parsing lands in Task 11 (`templ_decls.go`).
  - Test: `internal/lexer/templ_css_test.go` — simple `color: red; }` → `CSS_BODY:"color: red; "@1:13`, `RBRACE:"}"@1:14`; nested `@media { .a { color: "{" } } }` preserves full raw CSS text; `/* } */ }` ignores `}` inside comment; `"\n"` and EOF inside string → `"<templ>:...: unterminated string in css block"`; missing `}` → `"<templ>:...: unclosed css block"`.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass

### Gap Resolution & HTML/Case Scanners

- [ ] Task 4: Gap markers and `resolveGaps` (`internal/lexer/templ_gaps.go`)
  - Files: `internal/lexer/templ_gaps.go`, `internal/lexer/templ_gaps_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`GAP`, `INLINE_CONTENT`, `BLOCK_START`, `BLOCK_END`, `isSpaceGap`, `isTagEdge`, `isInlineSide`, `isSeeThrough`, `keepsGap`, `placeSpace`, `TemplLexer._lexGap`, `TemplLexer._resolveGaps`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `VOID_ELEMENTS.has(tag)` | `token.IsVoidElement(tag string) bool` (`internal/token/templ_token.go`) |
      | `TT.*` / `T.RBRACE` | `token.HTML_TEXT`, `token.TEMPL_EXPR`, `token.TEMPL_COMP`, `token.TEMPL_CHILDREN`, `token.HTML_SELF`, `token.HTML_OPEN`, `token.HTML_CLOSE`, `token.TEMPL_IF`, `token.TEMPL_FOR`, `token.TEMPL_SWITCH`, `token.RBRACE`, `token.TEMPL_END` |
    - Exact unexported sentinel & functions in `internal/lexer/templ_gaps.go`:
      - `const kindHTMLGap token.Kind = 0xFFFF` (package-private sentinel; NEVER added to `internal/token`, NEVER escapes `resolveGaps`).
      - `isSpaceGap(tok token.Token) bool` (`tok.Kind == kindHTMLGap && tok.Value == " "`).
      - `isTagEdge(tok token.Token) bool` (`tok.Kind == token.HTML_CLOSE || (tok.Kind == token.HTML_OPEN && tok.Elem != nil && !token.IsVoidElement(tok.Elem.Tag))`).
      - `isInlineSide(tok *token.Token, right bool) bool`: returns `false` if `tok == nil`; returns `true` for `HTML_TEXT`, `TEMPL_EXPR`, `TEMPL_COMP`, `TEMPL_CHILDREN`, `HTML_SELF`, `HTML_OPEN` (void elements remaining after `isTagEdge`); else `right ? (TEMPL_IF|TEMPL_FOR|TEMPL_SWITCH) : (RBRACE|TEMPL_END)`.
      - `isSeeThrough(tok token.Token) bool` (`isTagEdge(tok) || isSpaceGap(tok)`).
      - `keepsGap(toks []token.Token, keep []bool, i int) bool`: starts with `if !isSpaceGap(toks[i]) { return false }` (matching JS `keepsGap` so newline gaps `"\n"` are never kept between inline nodes), then mirrors JS `keepsGap` using local `keep []bool` (NEVER mutating `token.Token`): walks `j := i - 1` while `j >= 0 && isSeeThrough(toks[j]) && !keep[j]`, walks `k := i + 1` while `k < len(toks) && isSeeThrough(toks[k])`; sets `keep[i] = (j >= 0 && toks[j].Kind != kindHTMLGap && isInlineSide(&toks[j], false)) && (k < len(toks) && isInlineSide(&toks[k], true))` and returns `keep[i]`.
      - `placeSpace(out *[]token.Token, toks []token.Token, i int)`: if `(*out)[len(*out)-1].Kind == token.HTML_TEXT` appends `" "` to `(*out)[len(*out)-1].Value`; else if `i+1 < len(toks) && toks[i+1].Kind == token.HTML_TEXT` prepends `" "` to `toks[i+1].Value`; else appends `token.Token{Kind: token.HTML_TEXT, Value: " ", Pos: toks[i].Pos}`.
      - `func (l *templLexer) lexGap()`: records `pos, line, col := l.pos, l.line, l.col`, advances while `isTemplWs`, pushes `kindHTMLGap` with `Value: "\n"` if `l.line > line` else `" "` at `(line, col)` when `l.pos > pos`.
      - `func (l *templLexer) resolveGaps()`: allocates `keep := make([]bool, len(l.tokens))` and `out := make([]token.Token, 0, len(l.tokens))`, loops `i`, keeping non-`kindHTMLGap` tokens and calling `placeSpace(&out, l.tokens, i)` when `keepsGap(l.tokens, keep, i)`; sets `l.tokens = out`.
    - Gotchas: `out` is non-nil; `placeSpace` mutates `toks[i+1].Value` BEFORE `i+1` is copied into `out` (matching JS `next.value = " " + next.value`), so `toks[i+1]` MUST be modified in place in `l.tokens`! Notice `j >= 0` check before indexing `toks[j]` prevents panic when a gap sits at index 0.
    - Non-goals: HTML node lexing lands in Task 9.
  - Test: `internal/lexer/templ_gaps_test.go` — same-line space between `HTML_TEXT` and `TEMPL_EXPR` folds onto `prev.Value` (`"a "` + `{x}`); between `TEMPL_EXPR` and `HTML_TEXT` folds onto `next.Value` (`{x}` + `" b"`); between `TEMPL_EXPR` and `TEMPL_COMP` emits standalone `HTML_TEXT " "` at gap's `(line, col)`; `a <b>c</b>` and `a<b> c</b>` and `<b>a </b>c` keep one space; duplicate gaps between same two inline items keep only the first; void `<br>` acts as inline content (`<br> x` keeps space); newline gap `"\n"` is always dropped; zero `kindHTMLGap` tokens remain after `resolveGaps()`.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: RE2-free `htmlTagStartAt`, `afterContent`, `atBlockKeyword`, and `skipHtmlComment` (`internal/lexer/templ_html_scan.go`)
  - Files: `internal/lexer/templ_html_scan.go`, `internal/lexer/templ_html_scan_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `regexp`, `strings`, `unicode/utf8`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`HTML_TAG_START`, `TemplLexer._skipHtmlComment`, `_afterContent`, `_atBlockKeyword`).
    - Exact unexported helpers & methods in `internal/lexer/templ_html_scan.go`:
      - RE2-free `func htmlTagStartAt(src string, j int) bool` pseudocode (exact port of `HTML_TAG_START.test(src.slice(j, j + 64))` over a **64 UTF-16 code unit** window):
        ```go
        // Compute byte slice s = src[j : limit] covering at most 64 UTF-16 code units.
        limit := j
        for units := 0; limit < len(src) && units < 64; {
            r, size := utf8.DecodeRuneInString(src[limit:])
            u := token.UTF16Len(r)
            if units+u > 64 {
                break // stops within 64 UTF-16 units
            }
            units += u
            limit += size
        }
        s := src[j:limit]
        if len(s) < 2 || s[0] != '<' {
            return false
        }
        if strings.HasPrefix(s, "<!--") {
            return true
        }
        if s[1] == '/' {
            return len(s) >= 3 && isASCIIAlpha(s[2])
        }
        if !isASCIIAlpha(s[1]) {
            return false
        }
        k := 2
        for k < len(s) && (isASCIIWordByte(s[k]) || s[k] == '-') {
            k++
        }
        if k >= len(s) {
            return false
        }
        // `>` or `/>` (no lookahead!)
        if s[k] == '>' {
            return true
        }
        if s[k] == '/' && k+1 < len(s) && s[k+1] == '>' {
            return true
        }
        // `\s+` followed by `/>`, `>(?![>=])`, or `[A-Za-z_:@]`
        wsStart := k
        for k < len(s) {
            r, size := utf8.DecodeRuneInString(s[k:])
            if !isJSWhitespaceRune(r) {
                break
            }
            k += size
        }
        if k == wsStart || k >= len(s) {
            return false
        }
        if s[k] == '/' && k+1 < len(s) && s[k+1] == '>' {
            return true
        }
        if s[k] == '>' {
            // negative lookahead (?![>=]): check s[k+1] within the 64-unit slice
            if k+1 < len(s) && (s[k+1] == '>' || s[k+1] == '=') {
                return false
            }
            return true
        }
        b := s[k]
        return isASCIIAlpha(b) || b == '_' || b == ':' || b == '@'
        ```
      - `afterContent() bool`: scans backward from `l.pos - 1` skipping `' '`, `'\t'`, `'\r'`; returns `i >= 0 && l.src[i] != '\n'`.
      - `atBlockKeyword(word string) bool`: exact port of `TemplLexer._atBlockKeyword` using `atWord(word)`, `trimJSWhitespace(l.src[from:j])` (matching `src.slice(from, j).trim()`), `htmlTagStartAt(l.src, j)`, `afterContent()`, and package-level RE2-safe `reAfterEmptyBrace = regexp.MustCompile("^[ \\t]*(?:[\\r\\n<@}]|$|(?:case|default)\\b)")` on the remainder of the line `l.src[j+1 : lineEnd]` (matching `src.slice(j + 1, src.indexOf("\n", j) + 1 || undefined)`).
      - `skipHtmlComment()`:
        ```go
        l.pos += 4 // <!-- (reproduces JS quirk: does NOT increment l.col!)
        for !l.eof() {
            if strings.HasPrefix(l.src[l.pos:], "-->") {
                l.pos += 3 // reproduces JS quirk: does NOT increment l.col!
                return
            }
            r, size := utf8.DecodeRuneInString(l.src[l.pos:])
            if r == '\n' {
                l.line++
                l.col = 1
            } else {
                l.col += token.UTF16Len(r)
            }
            l.pos += size
        }
        ```
    - Gotchas: `skipHtmlComment` MUST NOT increment `l.col` for `<!--` or `-->`; in `atBlockKeyword`, when inside a string (`quote != 0`), `if c == '\\' && quote != '`'` skips the next byte (`j++`) — guard `j+1 < len(src)` so it stays safe; `htmlTagStartAt` checks `>` WITHOUT lookahead when no whitespace precedes `>` (`<a>>1` → `true`!), and WITH `(?![>=])` when whitespace precedes `>` (`<a >> 1` → `false`, `<a >= b` → `false`!).
    - Non-goals: `case`/`default` scanning lands in Task 6.
  - Test: `internal/lexer/templ_html_scan_test.go` — `htmlTagStartAt` true on `<div>`, `<a />`, `<a >`, `<a>>1`, `<!--`, `</p`, `<a x`, `<a :b`, `<a @c`, `<a _d`; false on `i<n;`, `n<a {`, `n<a/2`, `n<a >> 1`, `n<a >= b`, `<` + 64-unit window cutoff (tag `>` at UTF-16 unit 64 → false, at unit 63 → true); `atBlockKeyword`: `"if ok {"` → true, `"what if you want"` → false, `"what if <b>{ x }</b>"` → false, `"wait for { x }"` → false, `"<b>a</b> for { x }"` → false, `"for {\n<div>"` → true, `"if n<a>>1 {"` → false, `"if n<a >> 1 {"` → true, `"if n<a >= b {"` → true; `skipHtmlComment` on `"\t<!-- hi -->"` leaves `col == 6` (not `13`) and on `"\t<!-- a\nb -->"` leaves `line == 2, col == 3` (not `6`).
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 6: `case`/`default` colon scanning & `atTextKeyword` (`internal/lexer/templ_case_scan.go`)
  - Files: `internal/lexer/templ_case_scan.go`, `internal/lexer/templ_case_scan_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `strings`, `unicode/utf8`).
    - JS anchors: `src/lexer/templ-lexer.js` (`caseCommentEnd`, `caseExprTokenEnd`, `TemplLexer._atTextKeyword`, `_atCaseHeader`, `_caseHeaderColon`).
    - Existing Go dependencies (Tasks 1, 2, 5): `goStringEnd`, `goCommentEnd`, `isTemplWs`, `isWordRune`, `htmlTagStartAt`, `atWord`, `afterContent`, `atBlockKeyword`.
    - Exact unexported types, functions & methods in `internal/lexer/templ_case_scan.go`:
      - `type caseScanState struct { depth int; endsLine bool }`
      - `func caseCommentEnd(src string, j int, st *caseScanState) int`: calls `goCommentEnd(src, j)`; if `< 0` returns `-1`; if `strings.Contains(src[j:end], "\n") && st.depth == 0 && st.endsLine` returns `-1`; returns `end`.
      - `func caseExprTokenEnd(src string, j int, st *caseScanState) int`:
        - `'"'`, `'\''`, `` '`' ``: `st.endsLine = true; return goStringEnd(src, j)`.
        - `r, size := utf8.DecodeRuneInString(src[j:])`; if `isWordRune(r)`: loops `k := j + size` decoding runes while `k < len(src) && isWordRune(r2)` advancing `k += size2`, sets `st.endsLine = true`, returns `k`.
        - `'<'` with `htmlTagStartAt(src, j)`: returns `-1`.
        - `'('`, `'['`, `'{'`: `st.depth++`; `')'`, `']'`, `'}'`: `st.depth--; if st.depth < 0 { return -1 }`.
        - `st.endsLine = (c == ')' || c == ']' || c == '}')`; returns `j + 1` (or `j + size` for non-ASCII non-word punctuation so `j` never lands mid-UTF-8-rune!).
      - `func (l *templLexer) atCaseHeader(word string, inText bool) bool`: checks `l.caseBody != nil && l.caseBody.depth <= 0 && l.atWord(word)`, rejects if `inText && l.line != l.caseBody.line && l.afterContent()`, returns `l.caseHeaderColon(word, l.pos+len(word)) >= 0`.
      - `func (l *templLexer) caseHeaderColon(word string, from int) int`: exact port of `TemplLexer._caseHeaderColon` (guarding `j+1 < len(src)` before checking `'/'` / `'*'`).
      - `func (l *templLexer) atTextKeyword(b byte) bool`: `'c'` → `atCaseHeader("case", true)`, `'d'` → `atCaseHeader("default", true)`, `'i'` → `atBlockKeyword("if")`, `'f'` → `atBlockKeyword("for")`, `'s'` → `atBlockKeyword("switch")`, else `false`.
    - Gotchas: `caseExprTokenEnd` MUST advance by UTF-8 rune `size` (NOT `1`) on non-ASCII characters (both word runes like `π` and non-word symbols like `—`/`⚡`); `default` rejects any non-whitespace/non-comment token before `:`.
    - Non-goals: `switch`/`case` token emission lands in Task 10.
  - Test: `internal/lexer/templ_case_scan_test.go` — `caseHeaderColon` on `" 1:"` → `2`, `" map[string]int{\"a:b\": 1}:"` skips `:` inside string and braces, `" a, /* : */\nb:"` continues across newline after `,`, `" a\nb:"` → `-1` (`endsLine` stops at newline), `" a <b>:"` → `-1` (HTML tag stops scan), `" π + 1:"` handles Unicode identifier, `"default /* c */ :"` finds `:`, `"default foo:"` → `-1`; `atCaseHeader` respects `caseBody == nil`, `depth > 0`, and `inText` line rule; `atTextKeyword` dispatches all 5 leading letters.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass

### Expressions, Tags, HTML & Control Flow

- [ ] Task 7: `{ expr }`, `{ children... }`, `@comp`, Go-expression readers & brace classification (`internal/lexer/templ_exprs.go`)
  - Files: `internal/lexer/templ_exprs.go`, `internal/lexer/templ_exprs_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `regexp`, `strings`, `unicode/utf8`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`TemplLexer._lexBraceExprOrControl`, `_lexTemplComponent`, `_lexGoExprBeforeBrace`, `_readGoExprInBraces`, `_readGoExprTokensUntilClose`, `_atCompositeLiteral`, `_atTypeBrace`, `_atLiteralBrace`, `_skipToOpenBrace`).
    - Existing Go dependencies (Tasks 1–2): `templLexer`, `advance`, `advanceTo`, `skipWhitespace`, `goTokens`, `skipGoString`, `skipRawString`, `skipBalanced`, `err`, `isJSWhitespaceRune`, `trimJSWhitespace`, `trimLeftJSWhitespace`, `trimRightJSWhitespace`, `token.TEMPL_CHILDREN`, `token.TEMPL_EXPR`, `token.TEMPL_COMP`, `token.ValueTokens`.
    - Exact package-level RE2-safe helpers/regexes & methods in `internal/lexer/templ_exprs.go`:
      - `matchTemplSlot(s string) (name string, endByte int, ok bool)`: matches `^([A-Za-z_][A-Za-z0-9_]*)\.\.\.` followed by zero or more `isJSWhitespaceRune` runes and `'}'` (so non-ASCII JS `\s` such as `\u00a0` in `{ children...\u00a0}` matches JS `_lexBraceExprOrControl` identically; do NOT use ASCII `[ \t\r\n\f\v]*`).
      - `reCompositeLit = regexp.MustCompile("(?:^|[^\\w\\])])(?:map)?\\[[^\\]]*\\][\\w.*[\\]]*$")`
      - `isTypeBracePrefix(s string) bool`: strips trailing `isJSWhitespaceRune` runes via `trimRightJSWhitespace(s)`, then checks suffix `"struct"` or `"interface"` preceded by start-of-string or a non-ASCII-word byte (`!isASCIIWordByte(trimmed[idx-1])`, matching JS non-`/u` `[^\w]` and `\s*$`).
      - `lexBraceExprOrControl()`: saves `(saveLine, saveCol)`, consumes `{`, `skipWhitespace()`; if `name, endByte, ok := matchTemplSlot(l.src[l.pos:])` matches, saves `(line, col)`, calls `l.advanceTo(l.pos + endByte)` (byte offset!), pushes `token.Token{Kind: token.TEMPL_CHILDREN, Value: name, Pos: ...}`; else `exprToks := l.readGoExprTokensUntilClose()`, pushes `token.Token{Kind: token.TEMPL_EXPR, ValueKind: token.ValueTokens, Sub: exprToks, Pos: {File: l.filename, Line: saveLine, Col: saveCol}}`.
      - `lexTemplComponent()`: saves `(line, col)`, consumes `@`, saves `nameStart := l.pos`, advances while `isASCIIWordByte(b) || b == '.'`, requires non-empty `name` (else `l.err("expected component name after @")`), `skipWhitespace()`, requires `'('` (else `l.err("expected '(' after @component name")`), saves `argsStart := l.pos`, calls `skipBalanced('(', ')')`, builds `argsSrc := name + l.src[argsStart:l.pos]`, calls `callToks := l.goTokens(argsSrc, nameStart)`, pushes `token.Token{Kind: token.TEMPL_COMP, ValueKind: token.ValueTokens, Sub: callToks, Pos: {File: l.filename, Line: line, Col: col}}`.
      - `lexGoExprBeforeBrace() []token.Token`: saves `start := l.pos`, calls `skipToOpenBrace()`, `src := trimRightJSWhitespace(l.src[start:l.pos])`, consumes `{`, if `src == ""` returns `[]token.Token{}`, else returns `l.goTokens(src, start)`.
      - `readGoExprInBraces() []token.Token`: consumes `{`, returns `l.readGoExprTokensUntilClose()`.
      - `readGoExprTokensUntilClose() []token.Token`: tracks `depth := 1` (skipping strings/raw strings), computes `raw := l.src[start:l.pos]`, consumes closing `}` if present, trims JS whitespace on both ends; if empty returns `[]token.Token{}`; else computes byte offset `start + leadingTrimmedBytes` and returns `l.goTokens(exprSrc, offset)`.
      - `atCompositeLiteral(start int) bool`, `atTypeBrace(start int) bool` (calls `isTypeBracePrefix(l.src[start:l.pos])`), `atLiteralBrace(start, typeEnd int) bool { return (typeEnd >= 0 && trimJSWhitespace(l.src[typeEnd:l.pos]) == "") || l.atCompositeLiteral(start) }` (matching JS `_atLiteralBrace`), `skipToOpenBrace()`.
    - Gotchas: `Sub` on `TEMPL_EXPR` and `TEMPL_COMP` MUST be non-nil `[]token.Token{}` when empty (matches JS `[]`); `lexBraceExprOrControl` MUST use `advanceTo(l.pos + endByte)` (byte offset, NOT rune loop of `len`); `readGoExprTokensUntilClose` computes `offset` in **bytes** (`start + (len(raw) - len(trimLeftJSWhitespace(raw)))`), which `goTokens` then converts to UTF-16 `colShift`!
    - Non-goals: tag/attribute lexing lands in Task 8.
  - Test: `internal/lexer/templ_exprs_test.go` — `{ x + 1 }` → `TEMPL_EXPR` with `ValueKind == ValueTokens`, exact UTF-16 positions after `"<p>⚡ "` and `"<p>😀 "`; `{ }` → empty non-nil `Sub`; `{ children... }` and `{ children...\u00a0}` → `TEMPL_CHILDREN:"children"` at pre-slot pos; `@pkg.Comp (1, 2)` strips space before `(` and shifts `Sub` tokens from `nameStart`; missing name `@ ()` → `"expected component name after @"`, missing `(` `@Foo ` → `"expected '(' after @component name"`; `skipToOpenBrace` skips `[]int{1}`, `map[string]int{"a": 1}`, `struct{ x int }{1}`, `interface{ M() }`, and func literals inside headers before stopping at body `{`.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 8: Open/close tags, 5 attribute kinds, raw `<script>`/`<style>` bodies & name/quoted-string readers (`internal/lexer/templ_tags.go`)
  - Files: `internal/lexer/templ_tags.go`, `internal/lexer/templ_tags_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `strings`, `unicode/utf8`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`TemplLexer._lexHtmlOpenTag`, `_lexRawBody`, `_lexHtmlCloseTag`, `_readHtmlName`, `_readHtmlAttrName`, `_readQuotedString`).
    - Existing Go dependencies (Tasks 1, 7): `templLexer`, `advance`, `advanceTo`, `skipWhitespace`, `err`, `readGoExprInBraces`, `isJSWhitespaceRune`, `trimJSWhitespace`, `token.HTML_OPEN`, `token.HTML_SELF`, `token.HTML_CLOSE`, `token.HTML_TEXT`, `token.Element`, `token.Attr`, `token.ValueElement`.
    - Exact helper & methods in `internal/lexer/templ_tags.go`:
      - `findRawCloseTag(s, tag string) int`: case-insensitively scans `s` for `"</" + tag` followed by zero or more `isJSWhitespaceRune` runes and `'>'`, returning the byte offset of `'<'` or `-1` (matches JS `new RegExp(\`</${tag}\\s*>\`, "i")` on non-ASCII JS `\s` such as `\u00a0`; do NOT use ASCII `[ \t\r\n\f\v]*`).
      - `lexHtmlOpenTag()`: saves `(line, col)`, consumes `<`, `skipWhitespace()`, reads `tagName := l.readHtmlName()` (if empty `l.err("expected tag name")`), allocates `attrs := []token.Attr{}` (non-nil!), loops parsing attributes (breaking on `/>`, `>`, or empty `attrName := l.readHtmlAttrName()`):
        - `name?={expr}` → `token.Attr{Kind: "cond-bool", Name: attrName, Tokens: exprToks}` (missing `{` → `l.err("expected '{' after ?=")`).
        - no `=` → `token.Attr{Kind: "bool", Name: attrName}`.
        - `={expr}` → `token.Attr{Kind: "expr", Name: attrName, Tokens: exprToks}`.
        - `="..."` → if `attrName == "ref"` pushes `token.Attr{Kind: "ref", Value: value}` (empty `Name`!), else `token.Attr{Kind: "static", Name: attrName, Value: value}`.
        - unquoted value (decodes `r, _ := utf8.DecodeRuneInString(l.src[l.pos:])` and stops when `isJSWhitespaceRune(r) || r == '>'`, matching JS `_lexHtmlOpenTag`) → `token.Attr{Kind: "static", Name: attrName, Value: val}` (note: unquoted `ref=field` stays `Kind: "static", Name: "ref"`!).
        Pushes `HTML_SELF` (if `/>`) or `HTML_OPEN` with `ValueKind: token.ValueElement, Elem: &token.Element{Tag: tagName, Attrs: attrs}` at pre-`<` `(line, col)`. If `!selfClose`, calls `l.lexRawBody(tagName)`.
      - `lexRawBody(tagName string)`: lowercases `tagName`; only `"style"` and `"script"` match (`findRawCloseTag(l.src[l.pos:], tag)`); if `< 0` returns; saves `(line, col)` BEFORE advancing, extracts `text := l.src[l.pos : l.pos+idx]`, calls `l.advanceTo(l.pos + idx)` (byte offset!), and if `trimJSWhitespace(text) != ""` pushes `token.HTML_TEXT` with `text` at pre-advance `(line, col)`.
      - `lexHtmlCloseTag()`: saves `line := l.line`, consumes `<`, `/`, `skipWhitespace()`, `tagName := l.readHtmlName()`, `skipWhitespace()`, consumes `>` if present, pushes `token.HTML_CLOSE` with `Value: tagName`, `Line: line`, `Col: l.col` (POST-`>` `col`!).
      - `readHtmlName() string` (`[A-Za-z0-9_-]`), `readHtmlAttrName() string` (`[a-zA-Z0-9_:.-]`), `readQuotedString() string` (consumes `"`, on `'\\'` consumes `\` and if `!l.eof()` appends next rune via `advance()` — EOF-safe!, consumes closing `"` if present).
    - Gotchas: `Element.Attrs` MUST be non-nil `[]token.Attr{}`; `lexRawBody` MUST advance by byte offset `l.advanceTo(l.pos + idx)` so multi-byte UTF-8 (`⚡`, `😀`) inside `<script>`/`<style>` never overshoots into `</script>`; `HTML_CLOSE` stamps `line` from `<` and `col` from AFTER `>`; trailing `\` at EOF inside a quoted HTML attr (`readQuotedString`) is an intentional EOF-safety guard over JS's `"abcundefined"` quirk (tested only in Go unit tests, not added to Task 13 JS parity).
    - Non-goals: HTML body/node/text loop lands in Task 9.
  - Test: `internal/lexer/templ_tags_test.go` — `<input ref="el" ref=unq disabled k?={ok} v={1} a="b"/>` produces `HTML_SELF` with all 6 attrs in order (`ref` has empty `Name`, `ref=unq` is `static` with `Name: "ref"`); `<div >` produces `HTML_OPEN` with empty non-nil `Attrs`; `<script>const x = "⚡" < "b"</SCRIPT >` produces `HTML_OPEN`, `HTML_TEXT` at pre-body col, followed by `HTML_CLOSE:"SCRIPT"` at post-`>` col; empty `<style>  \n  </style>` emits NO `HTML_TEXT`; `<div k?=x>` → `"expected '{' after ?="`; `<>` → `"expected tag name"`; trailing `\` in quoted attr does not panic.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 9: HTML bodies, nodes (non-control branches) & text (`internal/lexer/templ_html.go`)
  - Files: `internal/lexer/templ_html.go`, `internal/lexer/templ_html_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`TemplLexer._lexHtmlBody`, `_lexHtmlBodyNodes`, `_lexHtmlNode` non-control branches, `_lexHtmlText`).
    - Existing Go dependencies (Tasks 1, 4, 5, 6, 7, 8): `templLexer`, `lexGap`, `skipHtmlComment`, `lexHtmlCloseTag`, `lexHtmlOpenTag`, `lexTemplComponent`, `lexBraceExprOrControl`, `atTextKeyword`, `isTemplWs`, `kindHTMLGap`, `token.RBRACE`, `token.TEMPL_END`, `token.HTML_TEXT`.
    - Exact unexported methods in `internal/lexer/templ_html.go`:
      - `lexHtmlBody(depth int)`: saves `prev := l.caseBody; l.caseBody = nil; defer func() { l.caseBody = prev }()`, calls `l.lexHtmlBodyNodes(depth)`.
      - `lexHtmlBodyNodes(depth int)`: loops `!l.eof()`: calls `l.lexGap()`, checks `eof()`; if `peekByte(0) == '}'`: consumes `}` and pushes `token.RBRACE` (if `depth == 1`) or `token.TEMPL_END` (if `depth > 1`) at post-`}` `(l.line, l.col)` and returns; else calls `l.lexHtmlNode()`.
      - `lexHtmlNode()`: dispatches `<!--` (`skipHtmlComment()`, pushing `kindHTMLGap` `"\n"` if `l.line > line`), `</` (`lexHtmlCloseTag`), `<` (`lexHtmlOpenTag`), `@` (`lexTemplComponent`), `{` (`lexBraceExprOrControl`), else `lexHtmlText()` (Task 10 adds `if`/`for`/`switch` checks right before `lexHtmlText()`).
      - `lexHtmlText()`: saves `start, line := l.pos, l.line` and `endPos, endLine, endCol := l.pos, l.line, l.col`; loops until `eof()` stopping at `<`, `{`, `@`, `}` or (`l.pos > start && l.atTextKeyword(b)`), advances, and whenever the consumed rune is NOT ASCII `isTemplWs` updates `endPos, endLine, endCol = l.pos, l.line, l.col`. Rewinds `l.pos, l.line, l.col = endPos, endLine, endCol`; if `text := l.src[start:l.pos]; text != ""` pushes `token.HTML_TEXT` with `Line: line`, `Col: l.col` (END `col`!).
    - Gotchas: `lexHtmlText` MUST use ASCII `isTemplWs` ONLY (so non-breaking space U+00A0 stays inside `HTML_TEXT`!) — NEVER call `isTemplWs(byte(r))` (which truncates U+0120 `'Ġ'` to `0x20 == ' '`); check `r >= 0x80 || !isTemplWs(byte(r))`! It stamps `Line` from text START and `Col` from text END; multi-line `<!-- ... -->` pushes a `"\n"` `kindHTMLGap` at comment start `(line, col)`; unclosed tag at EOF simply ends without error.
    - Non-goals: `if`/`for`/`switch` control flow lands in Task 10.
  - Test: `internal/lexer/templ_html_test.go` — nested `<div><span>hi</span></div>}`, multi-line `<!-- a\nb -->` drops same-line spacing via newline gap, `{ x }` and `@Comp(1)` inside elements, plain Go keywords `"what if you want"` stay as one `HTML_TEXT`, non-breaking space `"a\u00a0"` kept at end of `HTML_TEXT`, `HTML_TEXT` `Col` matches end of text (e.g. `"<p>⚡ { x }</p>}"` on line 1 → `HTML_TEXT:"⚡ "@1:5` after `resolveGaps`; on line 2 after `"\n"` → `@2:5`), unclosed `<div>hi` at EOF returns without error.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 10: Control flow (`if`/`else`, `for`, `switch`/`case`/`default`) (`internal/lexer/templ_control.go`)
  - Files: `internal/lexer/templ_control.go`, `internal/lexer/templ_html.go`, `internal/lexer/templ_control_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`TemplLexer._lexCaseBody`, `_lexCaseBodyNodes`, `_lexTemplIf`, `_lexTemplFor`, `_lexTemplSwitch`, `_lexHtmlNode` `if`/`for`/`switch` branches).
    - Existing Go dependencies (Tasks 1, 5, 6, 7, 9): `templLexer`, `caseBodyState`, `lexGap`, `lexHtmlBody`, `lexHtmlNode`, `lexGoExprBeforeBrace`, `atBlockKeyword`, `atCaseHeader`, `caseHeaderColon`, `peekKeyword`, `readWord`, `goTokens`, `token.IsVoidElement`, `token.ValueTokens`, `token.ValueNull`, `token.TEMPL_IF`/`ELSE`/`FOR`/`SWITCH`/`CASE`/`DEFAULT`/`END`.
    - Exact unexported methods in `internal/lexer/templ_control.go`:
      - `lexCaseBody()`: saves `prev := l.caseBody; body := &caseBodyState{depth: 0, line: l.line}; l.caseBody = body; defer func() { l.caseBody = prev }()`, calls `l.lexCaseBodyNodes(body)`.
      - `lexCaseBodyNodes(body *caseBodyState)`: loops `!l.eof()`: `lexGap()`, breaks on `eof()`, `'}'`, `atCaseHeader("case", false)`, or `atCaseHeader("default", false)`; saves `from := len(l.tokens)`, calls `l.lexHtmlNode()`, then scans `l.tokens[from:]` decrementing `body.depth` on `HTML_CLOSE` and incrementing on `HTML_OPEN` when `!token.IsVoidElement(tok.Elem.Tag)`.
      - `lexTemplIf()`: saves `line := l.line`, `condToks := l.lexGoExprBeforeBrace()`, pushes `TEMPL_IF` (`ValueKind: token.ValueTokens, Sub: condToks, Line: line, Col: l.col`), calls `l.lexHtmlBody(1)`; snapshots `(endPos, endLine, endCol)`, `skipWhitespace()`; if `!l.peekKeyword("else")` restores snapshot and returns; else calls `l.readWord()`, `skipWhitespace()`, pushes `TEMPL_ELSE` (`ValueKind: token.ValueNull, Line: l.line, Col: l.col`); if `l.peekKeyword("if")` recurses `l.lexTemplIf()`, else expects `'{'` (`l.err("expected '{' after else")`), advances past `{`, calls `l.lexHtmlBody(1)`.
      - `lexTemplFor()`: saves `line := l.line`, `stmtToks := l.lexGoExprBeforeBrace()`, pushes `TEMPL_FOR` (`ValueKind: token.ValueTokens, Sub: stmtToks, Line: line, Col: l.col`), calls `l.lexHtmlBody(1)`.
      - `lexTemplSwitch()`: saves `line := l.line`, consumes `"switch"` via `readWord()`, `skipWhitespace()`, `exprToks := l.lexGoExprBeforeBrace()`, pushes `TEMPL_SWITCH` (`ValueKind: token.ValueTokens, Sub: exprToks, Line: line, Col: l.col`); loops `!l.eof()`: `skipWhitespace()`; on `'}'` consumes `}` and pushes `TEMPL_END` (`Value: "}"`, post-`}` `(l.line, l.col)`) and returns; checks `peekKeyword("case")` / `peekKeyword("default")`, computes `colon := l.caseHeaderColon(word, from)` (if `< 0`, `l.err("expected ':' after " + word)`), extracts `exprSrc := trimRightJSWhitespace(l.src[from:colon])`, advances `for l.pos <= colon { l.advance() }`, pushes `TEMPL_CASE` (`ValueTokens`, `goTokens(exprSrc, from)`, `Line: headerLine, Col: l.col`) or `TEMPL_DEFAULT` (`ValueNull`, `Line: headerLine, Col: l.col`), calls `l.lexCaseBody()`; on unexpected char advances 1 rune.
    - Wire `if`/`for`/`switch` `atBlockKeyword` checks into `lexHtmlNode` in `internal/lexer/templ_html.go` right before `l.lexHtmlText()`.
    - Gotchas: `TEMPL_ELSE` and `TEMPL_DEFAULT` MUST use `ValueKind: token.ValueNull` (so `MarshalParityJSON` emits `"value":null`); `lexTemplIf` and `lexTemplFor` do NOT consume `if`/`for` before calling `lexGoExprBeforeBrace()` (so `Sub` starts with `token.IF`/`token.FOR`), whereas `lexTemplSwitch` consumes `"switch"` first (so `Sub` holds only the switch expression); `lexTemplIf` restores `(pos, line, col)` when there is NO `else` so trailing whitespace stays for `_lexGap`; `lexTemplSwitch` emits `TEMPL_END` (NOT `RBRACE`) for the switch's closing `}`, whereas `if`/`for` bodies emit `RBRACE` via `lexHtmlBody(1)`!
    - Non-goals: top-level `TokenizeTempl` loop lands in Task 11.
  - Test: `internal/lexer/templ_control_test.go` — `if`/`else if`/`else` chain (`TEMPL_ELSE` has `ValueNull`, `RBRACE` closes each branch, missing `{` after `else` → `"expected '{' after else"`); `for _, x := range xs { <li>{ x }</li> }`; `switch n { case 1: one case 2: <div>case 3:</div> default: d }` (`case 3:` inside `<div>` stays text because `body.depth == 1`, `TEMPL_DEFAULT` has `ValueNull`, `TEMPL_END` closes switch); missing `:` → `"expected ':' after case"`.
  - Done when: `go test -v ./internal/lexer -run Templ` and `go vet . ./cmd/... ./internal/...` pass

### Entry Point, Daemon RPC & `.templ` Parity

- [ ] Task 11: `TokenizeTempl` main loop, `lexGoChunk`, and `lexBlockDecl` (`internal/lexer/templ_decls.go`)
  - Files: `internal/lexer/templ_decls.go`, `internal/lexer/templ_lexer.go`, `internal/lexer/templ_decls_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/templ-lexer.js` (`TemplLexer.tokenize`, `_lexGoChunk`, `_lexBlockDecl`).
    - Existing Go dependencies (Tasks 1–10): `templLexer`, `catchLexError`, `newTemplLexer`, `skipWhitespace`, `skipLineComment`, `skipBlockComment`, `matchKeyword`, `peekKeyword`, `readWord`, `skipGoString`, `skipRawString`, `skipBalanced`, `goTokens`, `lexHtmlBody`, `lexCssBody`, `resolveGaps`, `err`, `token.TEMPL_KW`, `token.CSS_KW`, `token.IDENT`, `token.LBRACE`, `token.EOF`.
    - Exact exported & unexported symbols:
      - In `internal/lexer/templ_lexer.go`:
        `func TokenizeTempl(src, filename string) ([]token.Token, *ast.Directives, *LexError)`: constructs `l := newTemplLexer(src, filename)`, runs `l.tokenize()` inside `catchLexError`; on error returns `(nil, nil, lexErr)`; on success returns `(l.tokens, nil, nil)` (`Directives` is ALWAYS `nil`!).
      - In `internal/lexer/templ_decls.go`:
        - `tokenize()`: loops `!l.eof()`: `skipWhitespace()`, breaks at `eof()`; skips `//` and `/* ... */`; on `matchKeyword("templ")` pushes `TEMPL_KW` `"templ"` at post-keyword `(l.line, l.col)` and calls `l.lexBlockDecl("templ")`; on `matchKeyword("css")` pushes `CSS_KW` `"css"` at post-keyword `(l.line, l.col)` and calls `l.lexBlockDecl("css")`; else calls `l.lexGoChunk()`. After loop calls `l.resolveGaps()` and pushes `token.EOF` `""` at `(l.line, l.col)`.
        - `lexGoChunk()`: scans until top-level (`depth == 0`) `peekKeyword("templ") || peekKeyword("css")`, skipping `"`/`'` strings, raw strings, `//` and `/* */` comments, tracking `{`/`}` depth (breaking on unmatched `}` at `depth == 0`). If `l.pos == start` advances 1 rune and returns; else appends `l.goTokens(l.src[start:l.pos], start)...`.
        - `lexBlockDecl(kw string)`: `skipWhitespace()`, `name := l.readWord()` (if empty: `expected component name after 'templ'` or `expected name after 'css'`), pushes `token.IDENT` at post-name `(l.line, l.col)`, `skipWhitespace()`, requires `'('` (`expected '(' after <kw> name`), skips balanced `(...)` and appends `goTokens`, `skipWhitespace()`, requires `'{'` (`expected '{' after <kw> params`), consumes `{`, pushes `token.LBRACE` at post-`{` `(l.line, l.col)`, calls `lexHtmlBody(1)` for `"templ"` or `lexCssBody()` for `"css"`.
    - Gotchas: `TokenizeTempl` ALWAYS returns `nil` for `*ast.Directives`; `TEMPL_KW`, `CSS_KW`, decl `IDENT`, and `LBRACE` all stamp post-advance `(l.line, l.col)`; `resolveGaps()` runs ONCE before pushing final `EOF`.
    - Non-goals: daemon RPC wiring and JS parity test land in Tasks 12–13.
  - Test: `internal/lexer/templ_decls_test.go` — pure-Go `.templ` file produces identical tokens (positions & values) to `Tokenize`; `templ () {}` → `"<templ>:1:7: expected component name after 'templ'"`, `css () {}` → `"<templ>:1:5: expected name after 'css'"`, `templ A {}` → `"expected '(' after templ name"`, `templ A() ` → `"expected '{' after templ params"`; mixed Go + `css` + `templ` file returns `dirs == nil`; reading both `../../example/hybrid/src/controls.templ` (118 tokens) and `../../example/templ/src/render.templ` (251 tokens) via `TokenizeTempl` succeeds with zero errors and exact token counts.
  - Done when: `go test -race -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 12: Wire `isTempl: true` in the `"tokenize"` daemon RPC (`internal/daemon/handlers.go`)
  - Files: `internal/daemon/handlers.go`, `internal/daemon/handlers_test.go`
  - Spec:
    - Package `daemon` (layer 1).
    - Existing Go dependencies (`02-frontend/04` Task 11 + Task 11 above): `"tokenize"` handler in `internal/daemon/handlers.go`, `lexer.TokenizeTempl(src, filename string) ([]token.Token, *ast.Directives, *lexer.LexError)`.
    - Update `"tokenize"` handler in `internal/daemon/handlers.go`: replace the `if p.IsTempl { return ErrKindUsage }` stub with:
      ```go
      var toks []token.Token
      var dirs *ast.Directives
      var lexErr *lexer.LexError
      if p.IsTempl {
          toks, dirs, lexErr = lexer.TokenizeTempl(p.Source, p.Filename)
      } else {
          toks, dirs, lexErr = lexer.Tokenize(p.Source, p.Filename)
      }
      ```
      On `lexErr != nil`, return `ErrKindCompile` with `Message: lexErr.Text` and `Diagnostics: []Diagnostic{{File: lexErr.File, Line: lexErr.Line, Col: lexErr.Col, Message: lexErr.Message}}`. On success, `ast.MarshalDirectivesJSON(nil)` produces `null` for `directives`.
    - Gotchas: `directives` MUST serialize as JSON `null` (not `{}`) when `isTempl: true`.
    - Non-goals: JS parity test lands in Task 13.
  - Test: extend `internal/daemon/handlers_test.go` — `"tokenize"` with `isTempl: true` on `"templ A() {\n\t<p>hi</p>\n}"` returns `directives: null` and exact `tokens` JSON; templ own error `"templ () {}"` with `filename: ""` → `ErrKindCompile`, `Message == "<templ>:1:7: expected component name after 'templ'"`, `Diagnostics[0] == {File: "<templ>", Line: 1, Col: 7, Message: "expected component name after 'templ'"}`; Go-fragment error `"templ A() {\n\t<div>{ @ }</div>\n}"` → `ErrKindCompile`, `Message == "Lex error at <templ>:1:2: Unexpected character: '@'\n  1 | @"`.
  - Done when: `go test -race -count=5 ./internal/daemon` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 13 *(Frontier)*: `.templ` corpus & edge-case parity section in `test/unit/compiler/go-lexer-parity.test.js`
  - Files: `test/unit/compiler/go-lexer-parity.test.js` (plus any root-cause fixes in `internal/lexer/` surfaced by parity diffs)
  - Spec:
    - Model tier: **Frontier** (integration & `.templ` parity debugging across both `example/**/*.templ` files + edge-case table; any unexpected Go-vs-JS diff is diagnosed and fixed at its root in `internal/lexer` within this task if needed).
    - Extend `test/unit/compiler/go-lexer-parity.test.js` importing `TemplLexer` from `../../../src/lexer/templ-lexer.js`.
    - JS serializer `serializeJsTemplLex(source, filename)`:
      - Calls `new TemplLexer(source, filename || undefined).tokenize()` (**MUST pass `undefined`, NOT `""`, when `filename === ""`** so JS uses its default `"<templ>"` matching Go!).
      - Recursively normalizes token arrays (`TEMPL_EXPR`/`COMP`/`IF`/`FOR`/`SWITCH`/`CASE` `value` arrays and `HTML_OPEN`/`HTML_SELF` `value.attrs` `tokens` arrays) to the exact `{ type, value, line, col, rune?, raw? }` shape.
      - On catch returns `{ ok: false, message: err.message }`.
    - Comparator `assertGoTemplLexParity(source, filename = "")`: diffs against `callGoSync("tokenize", { source, filename, isTempl: true })`, asserting `goRes.directives === null` and `JSON.stringify(goRes.tokens) === JSON.stringify(jsRes.tokens)` on success, or `goErr.kind === "CompileError"` and `goErr.message === jsRes.message` on error.
    - Test groups (asserting per-group count > 0!):
      1. Both `example/**/*.templ` files (`example/hybrid/src/controls.templ`, `example/templ/src/render.templ`; assert `templFiles.length === 2`).
      2. `.templ` edge-case table covering every bullet in *Approach §3 Edge Cases & Error Handling* (`<script>`/`<style>` case-insensitive closing tags & multi-byte UTF-8 bodies, Go keywords in HTML text `what if you want` / `what if <b>{ x }</b>` / `<b>wait</b> for { x }` / `if n<a>>1 {` / `if n<a >> 1 {` / `if n<a >= b {`, `:` inside `case`/`default` headers, same-line vs newline gaps, `ref="field"` vs unquoted `ref=field` + all 5 attr kinds, `@Comp (args)`, unclosed tags at EOF, HTML comment col quirk single-line & multi-line, BMP `⚡` and astral `😀` before `{ expr }`, CSS nested braces/comments/strings/errors, templ own error & Go-fragment error with both `filename: ""` and `filename: "a.templ"`).
    - Gotchas: Biome format (`tabs`, double quotes); pass `filename || undefined` to JS `new TemplLexer(...)`; exclude trailing `\` at EOF inside quoted HTML attrs (intentional EOF safety guard in Task 8's `readQuotedString` vs JS `"abcundefined"`).
    - Non-goals: `.templ` parsing belongs to `02-frontend/08`.
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` — zero diffs across both `example/**/*.templ` files and the `.templ` edge-case table, with per-group count assertions.
  - Done when: `node test/unit/run.js compiler/go-lexer-parity.test.js`, `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
