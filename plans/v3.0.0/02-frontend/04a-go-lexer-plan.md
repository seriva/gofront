# Go Lexer & Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `go-lexer-parity.test.js`). Split from the original `04-go-and-templ-lexer-plan.md` so every task is ≤115 JS code LOC for `Qwen4 A3B`. Prerequisite for [04b-templ-lexer-plan.md](04b-templ-lexer-plan.md) and [05a-go-parser-types-and-signatures-plan.md](05a-go-parser-types-and-signatures-plan.md). Re-audited 2026-12-26 on `383e69e2`: ports `src/lexer/lexer.js` (919L, post-[06-hardening-2-plan.md](../../v2.3.0/06-hardening-2-plan.md)). User decision 2026-12-20: `Directives` mirrors the JS lexer exactly (no `BuildTags`/`Comments`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build the Go lexer (`Tokenize`) in `internal/lexer` with exact token, directive, UTF-16 column, canonical numeric literal, and lex-error parity against `src/lexer/lexer.js`, verified via the daemon `tokenize` RPC across all 68 `stdlib/**/*.go` and 39 `example/**/*.go` files plus edge-case tables.

**Done means:**
- `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `tokenize` RPC (`isTempl: false`) and JS `Lexer` (tokens as `{type, value, line, col, rune?, raw?}`, directives, lex-error message and position) across all 68 `stdlib/**/*.go` files, all 39 `example/**/*.go` files, and the `.go` case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go lexer (ASI, operators, strings/runes/escapes, canonical numeric literals, `jscompat.FormatNumber` hex floats, directives), `tokenize` daemon RPC (`isTempl: false`), Go lexer parity tests | `internal/lexer/{lexer,operators,strings_escape,strings,numbers,numbers_canonical,numbers_prefixed,directives,directives_embed}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | Canonical numeric literal text (`src/lexer/lexer.js:507-695,793-797,894-907`) | `017`→`INT:"0o17"`, `0_17`→`INT:"0o17"`, `00`→`INT:"0"`, `08.5`→`FLOAT:"8.5"`, `09e2`→`FLOAT:"9e2"`, `017i`→`IMAG:"17"`, `08i`→`IMAG:"8"`, `08`/`0_8` → `invalid digit '8' in octal literal` at the bad digit (`col + bad.index`), `raw` set on every numeric token (excl. rune literals) | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs among them are logged in `plans/follow-ups.md`, never fixed only in Go | Astral rune literal advances `Col` by 1 | |
| **Excluded: runtime / platform** | Using `go/scanner` or RE2 lookarounds / sticky flags | Custom lexer keeps `async`/`await`, `//gofront:*`, UTF-16 columns, byte-loop leading-zero trim, and hand-written `GO_STRING_PIECE` scan | Go's scanner counts bytes and RE2 rejects lookarounds and `/y` |
| **Excluded: deferred** | `.templ` lexer (`TokenizeTempl`) and `isTempl: true` parity | [04b-templ-lexer-plan.md](04b-templ-lexer-plan.md) | Split so every task stays ≤115 JS code LOC |
| **Excluded: deferred** | Parsing and type-checking | `02-frontend/05a–07b` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Positions & CR | `advance()` adds 1 per UTF-16 code unit (`src/lexer/lexer.js:247-256,527,743`); `\r` is whitespace advancing `col` (no CRLF normalization; raw strings keep `\r`). Astral rune literal quirk (`:481-483`): `'😀'` advances `col` by 1 (reproduced; logged as follow-up) | Probes on `s := "😀" + z`, `x := '😀'`, `a\r\nb` |
| ASI | `SEMI_TRIGGERS` = IDENT, INT, FLOAT, IMAG, STRING, `)`, `}`, `]`, `++`, `--`, `break`, `continue`, `return`, `fallthrough`; **not** `await` (`await\nx` → no `;`). Final `;` added before EOF when last token triggers | `src/lexer/lexer.js:12-27,750-753,812` |
| Unicode | Identifiers use `\p{L}`/`\p{Nd}` (`:83-86`) on Node v25.2.0 (Unicode 16.0); Go 1.26 `unicode.Version` is 15.0.0 | `node -e 'process.versions.unicode'`; Go probe |
| Numbers & hex floats | `_canonicalDecimal` (`src/lexer/lexer.js:677-690`) canonicalizes legacy octal (`017`/`0_17` → `0o17`, `00` → `0`), rejects `8`/`9` at `col + bad.index` (`08` at `1:2`, `0_8` at `1:3`), and strips leading zeros on floats/imags (`08.5` → `8.5`, `017i` → `IMAG:"17"` with `raw:"017i"`, `08i` → `IMAG:"8"` with `raw:"08i"`). `raw` is set on every `INT`/`FLOAT`/`IMAG` (incl. `.5`/`.5i`, excl. rune literals). Hex floats use JS `String(mantissa * 2 ** exp)` (`0x1p-2` → `"0.25"`, `0x1p70` → `"1.1805916207174113e+21"`, `0x1p20` → `"1048576"`, `0x1p2i` → `IMAG:"4"` with `raw:"0x1p2i"`); prefix case kept (`0X1F`), `_` dropped, `1.` → `"1.0"`, `.5i` → `IMAG:"0.5"` | `src/lexer/lexer.js:507-695,793-797,894-907`; Node probes |
| Directives | `target` (last `//gofront:target` wins, unvalidated), `targetDirective {value, line, col, beforePackage}`, `intrinsics`/`natives` (`Map` line → name, forwarded through doc comments via `forwardDirectives`), `embedDirectives [{line, col, patterns, error?, _tok}]` (`_tok = -1` when misplaced) | `src/lexer/lexer.js:226-239,280-320,398-408,814-818` |
| Lex errors | Go lexer throws on first error: `Lex error at <file>:<line>:<col>: <msg>\n  <line> \| <source line>` (no file → `<line>:<col>`) | `src/lexer/lexer.js:88-103` |
| RE2 traps | Two RE2-incompatible regexes exist in `src/lexer/lexer.js`: (1) `/^0+(?=\d)/` (`:679` in `_canonicalDecimal`, positive lookahead — port as a plain byte loop); (2) `GO_STRING_PIECE` (`:183`, `/gy` **sticky flag**, unsupported by Go `regexp`; dropping `y` silently skips invalid escapes instead of rejecting them — port as a hand-written escape scan) | `grep -nE '\(\?[=!<]|\\[1-9]|/[a-z]*y[a-z]*' src/lexer/lexer.js` |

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

// JSNumberString formats f via internal/jscompat.FormatNumber (no duplicate implementation).
func JSNumberString(f float64) string
```
Numeric text matching `src/lexer/lexer.js:507-695,793-797,894-907`:
- Legacy octal integer (`017`, `0_17`) → `INT` `"0o17"` (`raw`: `"017"`, `"0_17"`); `00` → `INT` `"0"` (`raw`: `"00"`).
- Legacy octal with `8`/`9` (`08`, `0_8`, `019`) → `invalid digit '<d>' in octal literal` at `col + bad.index`.
- Leading-zero decimal float/imaginary (`08.5`, `09e2`, `017i`, `08i`) → `FLOAT` `"8.5"`/`"9e2"`, `IMAG` `"17"`/`"8"` (no trailing `i` in `Value`; `Raw` preserves `"017i"`/`"08i"`). Strip leading zeros with a plain byte loop.
- `_` dropped; prefix letter case kept; `Raw` set on every numeric token (incl. leading-dot `.5`/`.5i`, excl. rune literals); hex floats → `jscompat.FormatNumber(mantissa * 2**exp)`.

#### B. Daemon RPC (`internal/daemon/handlers.go`)
- `"tokenize"`: params `{"source": string, "filename": string, "isTempl": bool}` → `{"tokens": <token.MarshalParityJSON>, "directives": <ast.MarshalDirectivesJSON> | null}`, or `RPCError{Kind: "CompileError", Message: <LexError.Text>, Diagnostics: [{file, line, col, message}]}`. This plan implements `isTempl: false`; `04b-templ-lexer-plan.md` adds `isTempl: true`.

`test/unit/compiler/go-lexer-parity.test.js` calls `"tokenize"` through `01-prep/04`'s `callGoSync`, builds the same JSON from JS `Lexer` (sorting `Map` side channels by line), and diffs them.

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8.
- Columns count UTF-16 code units everywhere (`01-prep/04` *Source positions*), with the JS quirks in *Edge Cases* reproduced exactly.
- Lexer never panics or loops forever on invalid UTF-8, unterminated literals, or truncated input; every failure returns a `*LexError`.
- No Go `regexp` port of `/^0+(?=\d)/` (`:679`) or `/gy` `GO_STRING_PIECE` (`:183`).

### 3. Edge Cases & Error Handling
- Astral identifier or string character (`😀`): `Col` advances 2. Astral **rune literal** `'😀'`: `Col` advances 1 (JS quirk, follow-up logged).
- CR: `\r` is whitespace advancing `Col`; lines split on `\n` only; raw strings keep `\r`.
- ASI: only the `SEMI_TRIGGERS` set; no `;` after `await`; a trailing `;` before `EOF` when the last token triggers. `EOF` sits at the final line/col.
- Invalid bytes from escapes (`"\xff"`, `"\xc3"`, `"\xe9\x80"`): Go `Value` holds the bytes; parity JSON emits `\udcff` etc. Valid escape runs (`"\xc3\xa9"`) decode to the character.
- Hex floats: `0x1p-2` → `0.25`, `0x1p20` → `1048576`, `0x1p70` → `1.1805916207174113e+21`, overflow → `Infinity`; `0x`, `0b`, `0o` alone stay as text.
- Unicode identifiers: Go uses `unicode` (15.0); Node uses Unicode 16.0. The corpus and case table pin Unicode-15 identifiers (`π`, `日本`).
- Directives: last `//gofront:target` wins and is not validated; `//gofront:intrinsic`/`native` forwarded through a doc comment directly below; misplaced `//go:embed` (`x := 1 //go:embed q`) → `TokIndex: -1` + `misplaced compiler directive`; bare `//go:embed` → `usage: //go:embed pattern...`; quoted and back-quoted patterns (invalid escapes rejected by hand-written scan matching `/gy` `GO_STRING_PIECE`).
- Lex errors: message text byte-identical to JS (`Lex error at …`).

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*). Note `KEYWORDS` (`lexer.js:29-59`) is already in `token.LookupIdent` from `02-frontend/01`.

- [ ] Task 1: `LexError`, `Lexer` state, UTF-16 `advance`/`peek`/`match`, whitespace/line+block comments (no directives), ASI `push`/`shouldSemi` (`src/lexer/lexer.js:12-27,88-103,226-279,321-349,750-760`, ~97 code LOC)
  - Files: `internal/lexer/lexer.go`
  - Test: `internal/lexer/lexer_test.go` (ASI set incl. no `;` after `await`, `\r` columns, unterminated block comment with exact `Text`, empty filename)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 2: Unicode-15 ident/keyword via `token.LookupIdent`, main `tokenize()` loop & trailing ASI (`src/lexer/lexer.js:83-86,718-749,761-820`, ~95 code LOC)
  - Files: `internal/lexer/lexer.go`
  - Test: `internal/lexer/lexer_test.go` (astral identifier columns, Unicode-15 identifiers `π`/`日本`, trailing `;`, `EOF` position, unexpected character `Text`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 3: operators and punctuation (`PUNCT_TOKEN`, `ASSIGN_OP`, `_read*Op`, `...`, ~112 code LOC)
  - Files: `internal/lexer/operators.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/operators_test.go` (every operator in `T`, longest match `&^=`, `<<=`, `>>=`, `.` vs `...`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 4: escape helpers (`SIMPLE_ESCAPES`, `decodeRawBytes`, `isByteEscapeAt`, `readEscape`, `readEscapeDigits`: `src/lexer/lexer.js:105-143,408-452`, ~70 code LOC)
  - Files: `internal/lexer/strings_escape.go`
  - Test: `internal/lexer/strings_test.go` (every escape, invalid escapes with exact messages, byte runs `"\xc3\xa9"`/`"\xff"`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 5: string, raw string & rune literals (`readString`, `readStringEscape`, `readRawString`, `readRuneLiteral`: `src/lexer/lexer.js:350-397,453-506`, ~82 code LOC)
  - Files: `internal/lexer/strings.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/strings_test.go` (`\'` only in runes and `\"` only in strings, raw string keeps `\r`, astral rune `Col` +1, rune values as decimal text with `Rune`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 6: decimal & leading-dot number readers (`readNumber` dispatch, `_readLeadingDotFloat`, `_readDecimalExponent`, `_readDecimalNumber`: `src/lexer/lexer.js:507-532,588-676`, ~102 code LOC)
  - Files: `internal/lexer/numbers.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/numbers_test.go` (`1_0`, `1.`, `.5`, `.5i`, `1e400`, `1.x`, `1..`)
  - Done when: `go test -v ./internal/lexer -run Numbers` passes
- [ ] Task 7: canonical decimal text (RE2-free zero strip, octal `8`/`9` bad-digit `col + bad.index`, `_dotContinuesNumber`, `Raw` wiring: `src/lexer/lexer.js:677-717,793-797,894-907`, ~55 code LOC)
  - Files: `internal/lexer/numbers_canonical.go`, `internal/lexer/numbers.go`
  - Test: `internal/lexer/numbers_test.go` (`017`→`0o17`, `0_17`→`0o17`, `00`→`0`, `08.5`→`8.5`, `09e2`→`9e2`, `017i`→`IMAG:"17"` `Raw:"017i"`, `08i`→`IMAG:"8"` `Raw:"08i"`, `08`/`0_8`/`019` error text and bad-digit column `col + bad.index`, `Raw` set on every numeric token)
  - Done when: `go test -v ./internal/lexer -run Numbers` passes
- [ ] Task 8: binary, octal, hex and hex-float numbers, delegating `JSNumberString` to `internal/jscompat.FormatNumber` (`src/lexer/lexer.js:533-587`, ~49 code LOC)
  - Files: `internal/lexer/numbers_prefixed.go`, `internal/lexer/numbers.go`
  - Test: `internal/lexer/numbers_prefixed_test.go` (`0x1p-2`, `0x1p20`, `0x1p70`, `0x1p-30`, `0x1.8p1`, `0x1p2i`→`IMAG:"4"` `Raw:"0x1p2i"`, overflow → `Infinity`; `JSNumberString` delegates to `jscompat.FormatNumber`; `0X1F`, `0b`, `0o` alone)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 9: `//gofront:target`, `//gofront:intrinsic`/`native` + `forwardDirectives` (`src/lexer/lexer.js:280-320,398-407`, ~45 code LOC)
  - Files: `internal/lexer/directives.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/directives_test.go` (last target wins; `beforePackage` false after `package`; `TargetDirective.Pos`; doc-comment forwarding)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 10: `//go:embed` `parseEmbedPatterns`, `unquoteGoString` (hand-written escape scan replacing `/gy` `GO_STRING_PIECE` at `:183`), `embedArguments` (`src/lexer/lexer.js:144-225`, ~75 code LOC)
  - Files: `internal/lexer/directives_embed.go`, `internal/lexer/directives.go`
  - Test: `internal/lexer/directives_test.go` (`EmbedDirective.Pos`/`TokIndex`, quoted/back-quoted/invalid-escape embed patterns rejected instead of skipped, misplaced embed `TokIndex: -1`)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 11: `"tokenize"` daemon RPC (`isTempl: false`) and the Go-lexer parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (all 68 `stdlib/**/*.go`, all 39 `example/**/*.go`, and the `.go` edge-case table compared by `Message` text and position); `internal/daemon/handlers_test.go` (params errors → `UsageError`)
  - Done when: zero token/directive/error diffs, `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes, `node scripts/check-go-layers.js` passes, and `npm run check` passes
