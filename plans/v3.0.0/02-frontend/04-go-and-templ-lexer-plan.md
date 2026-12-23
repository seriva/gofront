# Go & Templ Lexers and Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `go-lexer-parity.test.js`). Prerequisite for [05-go-parser-core-plan.md](05-go-parser-core-plan.md). Starts only after v2.3.0 lands (`01-prep/04` *Port freeze*): ports `src/lexer/lexer.js` (863L) and `src/lexer/templ-lexer.js` (1,178L) as [06-hardening-2-plan.md](../../v2.3.0/06-hardening-2-plan.md) leaves them. User decisions 2026-12-20: `Directives` mirrors the JS lexer exactly (no `BuildTags`/`Comments`); Go `TemplLexer` reproduces the JS fragment-relative error position (JS bug logged in `plans/follow-ups.md`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build both lexers (`Tokenize` and `TokenizeTempl`) in `internal/lexer` with exact token, directive, UTF-16 column, numeric literal, and lex-error parity against `src/lexer/`, verified via the daemon `tokenize` RPC across the entire `stdlib/` and `example/` corpus plus edge-case tables.

**Done means:**
- `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `tokenize` RPC and JS `Lexer`/`TemplLexer` (tokens as `{type, value, line, col, rune?, raw?}`, directives, lex-error message and position) across all 68 `stdlib/**/*.go` files, every `.go` (39) and `.templ` (2) file in `example/`, and the test's own case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go lexer (ASI, operators, strings/runes/escapes, canonical v2.3.0 numbers, `JSNumberString`, directives), `TemplLexer` (Go regions, HTML, tags/attrs, gaps, raw `<script>`/`<style>`, CSS, expressions/control flow), `tokenize` daemon RPC, Go & templ lexer parity tests | `internal/lexer/`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | v2.3.0 canonical numeric literal text as JS has it once 06-hardening-2 Task 1.1 lands | `017`→`0o17`, `0_17`→`0o17`, `00`→`0`, `08.5`→`8.5`, `09e2`→`9e2`, `017i`→`17i`, `08`/`0_8` → `invalid digit '8' in octal literal`, `raw` kept as JS keeps it | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs among them are logged in `plans/follow-ups.md`, never fixed only in Go | Astral rune literal advances `Col` by 1; Go-fragment lex errors in `.templ` keep fragment-relative positions; `TEMPL_KW`/`CSS_KW` stamped after the keyword | |
| **Excluded: runtime / platform** | Using `go/scanner` or RE2 lookarounds | Custom lexers keep `async`/`await`, `.templ`, `css`, `//gofront:*`, UTF-16 columns, and hand-written `htmlTagStartAt` | Go's scanner counts bytes and RE2 rejects lookarounds |
| **Excluded: deferred** | Parsing and type-checking | `02-frontend/05–07` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Positions & CR | `advance()` adds 1 per UTF-16 code unit (`src/lexer/lexer.js:247-256,688`); `\r` is whitespace advancing `col` (no CRLF normalization; raw strings keep `\r`). Astral rune literal quirk (`:481-483`): `'😀'` advances `col` by 1 (reproduced; logged as follow-up) | Probes on `s := "😀" + z`, `x := '😀'`, `a\r\nb` |
| ASI | `SEMI_TRIGGERS` = IDENT, INT, FLOAT, IMAG, STRING, `)`, `}`, `]`, `++`, `--`, `break`, `continue`, `return`, `fallthrough`; **not** `await` (`await\nx` → no `;`). Final `;` added before EOF when last token triggers | `src/lexer/lexer.js:11-26,694-697,761` |
| Unicode | Identifiers use `\p{L}`/`\p{Nd}` (`:83-87`) on Node v25.2.0 (Unicode 16.0); Go 1.26 `unicode.Version` is 15.0.0 | `node -e 'process.versions.unicode'`; Go probe |
| Numbers & hex floats | Canonical octal/float text arrives with v2.3.0 06-hardening-2 Task 1.1; hex floats use JS `String(mantissa * 2 ** exp)` (`0x1p-2` → `"0.25"`, `0x1p70` → `"1.1805916207174113e+21"`, `0x1p20` → `"1048576"`); prefix case kept (`0X1F`), `_` dropped, `1.` → `"1.0"`, `.5i` → `IMAG:"0.5"` | `src/lexer/lexer.js:499-640`; Go probe |
| Directives | `target` (last `//gofront:target` wins, unvalidated), `targetDirective {value, line, col, beforePackage}`, `intrinsics`/`natives` (`Map` line → name, forwarded through doc comments via `forwardDirectives`), `embedDirectives [{line, col, patterns, error?, _tok}]` (`_tok = -1` when misplaced). `TemplLexer` carries no side channels | `src/lexer/lexer.js:226-239,280-318,398-408,763-767` |
| Lex errors | Go lexer throws on first error: `Lex error at <file>:<line>:<col>: <msg>\n  <line> \| <source line>` (no file → `<line>:<col>`). Templ own errors throw `Error("<file>:<line>:<col>: <msg>")` (default `<templ>`); fragment errors keep unshifted fragment positions (reproduced; logged as follow-up). Unclosed tags at EOF are not lex errors | `src/lexer/lexer.js:88-103`, `src/lexer/templ-lexer.js:205,259-261,881-894` |
| Lookahead regex | `HTML_TAG_START` (`src/lexer/templ-lexer.js:86-89`, used at `:146`, `:1103`) uses `\s+>(?![>=])` negative lookahead — rejected by Go RE2; port as hand-written `htmlTagStartAt(src, j)` over a 64 UTF-16-code-unit window | `grep -nE '\(\?[=!<]|\\[1-9]' src/lexer/*.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/lexer`
```go
package lexer

type LexError struct {
	File    string
	Line    int
	Col     int
	Message string // the bare message ("Unterminated string")
	Text    string // the exact JS Error.message, including any "Lex error at" prefix and context line
}
func (e *LexError) Error() string // Text

// At most one error, as JS throws on the first; tokens and directives are nil then.
// filename "" behaves as JS null (no file in the location).
func Tokenize(src, filename string) ([]token.Token, *ast.Directives, *LexError)
// Directives is always nil: TemplLexer tokens carry no side channels.
// filename "" behaves as the JS default "<templ>".
func TokenizeTempl(src, filename string) ([]token.Token, *ast.Directives, *LexError)

// JSNumberString formats f as JS Number#toString (or delegates to internal/jscompat.FormatNumber).
func JSNumberString(f float64) string
```
Numeric text as JS produces it once 06-hardening-2 Task 1.1 lands (re-read `readNumber` and its push sites when Phase 2 starts):
- Legacy octal integer (`017`, `0_17`) → `0o17`, raw kept; `00` → `0`.
- Legacy octal with `8`/`9` (`08`, `0_8`) → `invalid digit '8' in octal literal` at the literal.
- Leading-zero decimal float/imaginary (`08.5`, `09e2`, `017i`, `08i`) → `8.5`, `9e2`, `17i`, `8i`.
- `_` dropped; prefix letter case kept; hex floats → `JSNumberString(mantissa * 2**exp)` computed with the same float64 operations as `_readHexFloatExp`.

#### B. Daemon RPC (`internal/daemon/handlers.go`)
- `"tokenize"`: params `{"source": string, "filename": string, "isTempl": bool}` → `{"tokens": <token.MarshalParityJSON>, "directives": <ast.MarshalDirectivesJSON> | null}`, or `RPCError{Kind: "CompileError", Message: <LexError.Text>, Diagnostics: [{file, line, col, message}]}`.

`test/unit/compiler/go-lexer-parity.test.js` calls `"tokenize"` through `01-prep/04`'s `callGoSync`, builds the same JSON from JS `Lexer`/`TemplLexer` (sorting `Map` side channels by line), and diffs them.

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8.
- Columns count UTF-16 code units everywhere (`01-prep/04` *Source positions*), with the JS quirks in *Edge Cases* reproduced exactly.
- Lexers never panic or loop forever on invalid UTF-8, unterminated literals or truncated input; every failure returns a `*LexError`.
- No Go `regexp` port of any lookaround/backreference regex (`HTML_TAG_START` ported as `htmlTagStartAt`). Re-run `grep -nE '\(\?[=!<]|\\[1-9]' src/lexer/*.js` at execution.

### 3. Edge Cases & Error Handling
- Astral identifier or string character (`😀`): `Col` advances 2. Astral **rune literal** `'😀'`: `Col` advances 1 (JS quirk, follow-up logged).
- CR: `\r` is whitespace advancing `Col`; lines split on `\n` only; raw strings keep `\r`.
- ASI: only the `SEMI_TRIGGERS` set; no `;` after `await`; a trailing `;` before `EOF` when the last token triggers. `EOF` sits at the final line/col.
- Invalid bytes from escapes (`"\xff"`, `"\xc3"`, `"\xe9\x80"`): Go `Value` holds the bytes; parity JSON emits `\udcff` etc. Valid escape runs (`"\xc3\xa9"`) decode to the character.
- Hex floats: `0x1p-2` → `0.25`, `0x1p20` → `1048576`, `0x1p70` → `1.1805916207174113e+21`, overflow → `Infinity`; `0x`, `0b`, `0o` alone stay as text.
- Unicode identifiers: Go uses `unicode` (15.0); a letter new in Unicode 16 lexes differently from Node and is recorded in `01-prep/04`'s divergence allowlist when hit. The case table pins Unicode-15 identifiers (`π`, `日本`).
- Directives: last `//gofront:target` wins and is not validated (the checker reports bad values); `//gofront:intrinsic`/`native` forwarded through a doc comment directly below; misplaced `//go:embed` (`x := 1 //go:embed q`) → `TokIndex: -1` + `misplaced compiler directive`; bare `//go:embed` → `usage: //go:embed pattern...`; quoted and back-quoted patterns.
- Templ: `<script>`/`<style>` bodies as one `HTML_TEXT`; Go keywords in HTML text; `:` inside `case`/`default` headers; same-line vs newline gaps (`_resolveGaps`); `ref` attrs without a name; unclosed tags at EOF are not lex errors; Go-fragment errors keep fragment-relative line/col and context line (JS bug, follow-up logged); `TEMPL_KW`/`CSS_KW` and other templ token positions exactly as JS stamps them.
- Lex errors: message text byte-identical to JS for both the `Lex error at …` and the templ `<file>:<line>:<col>: …` forms.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*).

### Phase 1: Go lexer core
- [ ] Task 1.1: lexer state, `advance` (UTF-16), whitespace and comments (no directives yet), identifiers/keywords, ASI, main loop, EOF, `LexError`
  - Files: `internal/lexer/lexer.go`
  - Test: `internal/lexer/lexer_test.go` (ASI set incl. no `;` after `await`, `\r` columns, astral identifier columns, Unicode-15 identifiers, unterminated block comment and unexpected character with exact `Text`, empty filename)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 1.2: operators and punctuation (`PUNCT_TOKEN`, `ASSIGN_OP`, `_read*Op`, `...`)
  - Files: `internal/lexer/operators.go`
  - Test: `internal/lexer/operators_test.go` (every operator in `T`, longest match `&^=`, `<<=`, `>>=`, `.` vs `...`)
  - Done when: `go test -v ./internal/lexer` passes

### Phase 2: Go lexer literals
- [ ] Task 2.1: strings, raw strings, runes, escapes, `decodeRawBytes`
  - Files: `internal/lexer/strings.go`
  - Test: `internal/lexer/strings_test.go` (every escape, `\'` only in runes and `\"` only in strings, invalid escapes with exact messages, byte runs `"\xc3\xa9"`/`"\xff"`, raw string keeps `\r`, astral rune `Col` +1, rune values as decimal text with `Rune`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 2.2: decimal, leading-dot and imaginary numbers with v2.3.0 canonical text
  - Files: `internal/lexer/numbers.go`
  - Test: `internal/lexer/numbers_test.go` (`017`, `0_17`, `00`, `08.5`, `09e2`, `017i`, `08i`, `1_0`, `1.`, `.5i`, `1e400`, `1.x`, `1..`; `08`/`0_8` error text and position; `Raw` exactly as JS)
  - Done when: `go test -v ./internal/lexer -run Numbers` passes
- [ ] Task 2.3: binary, octal, hex and hex-float numbers, `JSNumberString`
  - Files: `internal/lexer/numbers_prefixed.go`, `internal/lexer/jsnum.go`
  - Test: `internal/lexer/jsnum_test.go` (`0x1p-2`, `0x1p20`, `0x1p70`, `0x1p-30`, `0x1.8p1`, overflow → `Infinity`; `JSNumberString` for 1e21, 1e-7, 123e-20, -0, NaN; `0X1F`, `0b`, `0o` alone)
  - Done when: `go test -v ./internal/lexer` passes

### Phase 3: Directives, `tokenize` RPC & Go lexer parity
- [ ] Task 3.1: directive extraction (`//gofront:target`, `//gofront:intrinsic`/`native` + forwarding, `//go:embed` patterns and errors)
  - Files: `internal/lexer/directives.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/directives_test.go` (last target wins; `beforePackage` false after `package`; `TargetDirective.Pos` and `EmbedDirective.Pos`/`TokIndex`; quoted/back-quoted/invalid embed patterns; misplaced embed `TokIndex: -1`)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 3.2: `tokenize` RPC and the Go-lexer parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (all 68 `stdlib/**/*.go`, all 39 `example/` `.go` files, and the `.go` part of the case table: every Go-lexer *Edge Cases* bullet incl. error cases compared by `Message` text and position); `internal/daemon/handlers_test.go` (params errors → `UsageError`)
  - Done when: zero token/directive/error diffs and `go test -race ./internal/daemon` passes

### Phase 4: `TemplLexer` scaffold & Go regions
- [ ] Task 4.1: `TemplLexer` state, primitives, `tokenize` loop, `err`, `_goTokens` (incl. unshifted fragment errors), keyword/word helpers, Go string/raw-string/balanced skipping (`templ-lexer.js:97-120,205-312,881-895,960-968,1020-1068,1160-1178`)
  - Files: `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_lexer_test.go` (pure-Go `.templ` file equals `Tokenize` output with positions; templ error text `<file>:<line>:<col>: …`; `"<templ>"` default name; fragment lex error keeps the fragment position)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 4.2: `_lexGoChunk`, `_lexBlockDecl`, `css` bodies (`_skipCssString`, `_lexCssBody`; `:312-462`)
  - Files: `internal/lexer/templ_decls.go`
  - Test: `internal/lexer/templ_decls_test.go` (`templ`/`css` decl headers and their token positions, CSS comments and strings, `unclosed css block`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes

### Phase 5: `TemplLexer` HTML nodes & gaps
- [ ] Task 5.1: HTML bodies, nodes, text and comments, text-keyword helpers (`:463-500,554-603,710-729,858-880,1069-1120`)
  - Files: `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_html_test.go` (nested elements, Go keywords in HTML text, HTML comments skipped, unclosed tag at EOF is not an error; `htmlTagStartAt` (RE2-free port of `HTML_TAG_START`, *Invariants*) on `<div>`, `<a />`, `<!--`, `</p`, `<a x`, and the non-tags `i<n;`, `n<a {`, `n<a/2`, `n<a >> 1`, `n<a >= b`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 5.2: open/close tags, the 5 attribute kinds, raw `<script>`/`<style>` bodies, name/quoted-string readers (`:604-709,935-959`)
  - Files: `internal/lexer/templ_tags.go`
  - Test: `internal/lexer/templ_tags_test.go` (each attr kind incl. nameless `ref`, unquoted value, self-closing and void tags, raw bodies with `<` inside, case-insensitive `</SCRIPT >`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 5.3: gap markers and `_resolveGaps` (`:156-204,533-553`)
  - Files: `internal/lexer/templ_gaps.go`
  - Test: `internal/lexer/templ_gaps_test.go` (same-line space around `{ expr }`/`@comp`/inline tags kept as one `HTML_TEXT " "`, newline gaps dropped, no `HTML_GAP` token survives)
  - Done when: `go test -v ./internal/lexer -run Templ` passes

### Phase 6: `TemplLexer` expressions & control flow, templ parity
- [ ] Task 6.1: `{ expr }`, `{ children... }`, `@comp`, Go-expression readers, brace classification (`:730-774,896-934,970-1019`)
  - Files: `internal/lexer/templ_exprs.go`
  - Test: `internal/lexer/templ_exprs_test.go` (composite literals and func literals inside `{ }`, `TEMPL_CHILDREN` slot name, `@pkg.Comp(args)` positions)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 6.2: `if`/`else`/`for`/`switch`/`case`/`default` and case bodies (`:120-155,501-532,775-857,1121-1159`)
  - Files: `internal/lexer/templ_control.go`
  - Test: `internal/lexer/templ_control_test.go` (`else if` chains, `:` inside case expressions and comments, `default:` → value null, `TEMPL_END` placement)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 6.3: `isTempl` in the `tokenize` RPC and templ parity
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (both `example/` `.templ` files and the `.templ` part of the case table: every templ *Edge Cases* bullet)
  - Done when: zero templ diffs, all *Done means* items hold, and `node scripts/check-go-layers.js` passes
