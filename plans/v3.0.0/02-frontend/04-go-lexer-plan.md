# Go Lexer & Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `go-lexer-parity.test.js`). Split from the original `04-go-and-templ-lexer-plan.md` so every task is ≤115 JS code LOC for `Qwen4 A3B`. Prerequisite for [05-templ-lexer-plan.md](05-templ-lexer-plan.md) and [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md). Re-audited 2026-12-27 on `8548a7f9` (`src/lexer/lexer.js` unchanged since `383e69e2`): ports `src/lexer/lexer.js` (919L, post-[06-hardening-2-plan.md](../../v2.3.0/06-hardening-2-plan.md)). User decision 2026-12-20: `Directives` mirrors the JS lexer exactly (no `BuildTags`/`Comments`). **Model tier:** Qwen4.  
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
| **Excluded: deferred** | `.templ` lexer (`TokenizeTempl`) and `isTempl: true` parity | [05-templ-lexer-plan.md](05-templ-lexer-plan.md) | Split so every task stays ≤115 JS code LOC |
| **Excluded: deferred** | Parsing and type-checking | `02-frontend/06–10` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (2026-12-27; `src/lexer/lexer.js`, `stdlib/**/*.go`, and `example/**/*.go` unchanged since `383e69e2`, tag `2.3.0`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Positions & CR | `advance()` adds 1 per UTF-16 code unit (`src/lexer/lexer.js:247-256,527,743`); `\r` is whitespace advancing `col` (no CRLF normalization; raw strings keep `\r`). Astral rune literal quirk (`:481-483`): `'😀'` advances `col` by 1 (reproduced; logged in `plans/follow-ups.md`). Unexpected character (`:808,913`) calls `advance()` before `err()`, so `@` at col 1 reports `col: 2` | Probes on `s := "😀" + z`, `x := '😀'`, `a\r\nb`, `a @` |
| ASI | `SEMI_TRIGGERS` = IDENT, INT, FLOAT, IMAG, STRING, `)`, `}`, `]`, `++`, `--`, `break`, `continue`, `return`, `fallthrough`; **not** `await` (`await\nx` → no `;`). Final `;` added before EOF when last token triggers | `src/lexer/lexer.js:12-27,750-753,812` |
| Unicode | Identifiers use `\p{L}`/`\p{Nd}` (`:83-86`) on Node v25.2.0 (Unicode 16.0); Go 1.26 `unicode.Version` is 15.0.0 | `node -e 'process.versions.unicode'`; Go probe |
| Numbers & hex floats | `_canonicalDecimal` (`src/lexer/lexer.js:677-690`) canonicalizes legacy octal (`017`/`0_17` → `0o17`, `00`/`0_0` → `0`), rejects `8`/`9` at `col + bad.index` (`08` at `1:2`, `0_8` at `1:3`), and strips leading zeros before a digit on floats/imags (`08.5` → `8.5`, `00.5` → `0.5`, `00e2` → `0e2`, `09e2` → `9e2`, `017i` → `IMAG:"17"` with `raw:"017i"`, `08i` → `IMAG:"8"` with `raw:"08i"`, `00i` → `IMAG:"0"`). `raw` is set on every `INT`/`FLOAT`/`IMAG` (incl. `.5`/`.5i`, excl. rune literals). Hex floats use JS `String(mantissa * 2 ** exp)` (`0x1p-2` → `"0.25"`, `0x1p70` → `"1.1805916207174113e+21"`, `0x1p20` → `"1048576"`, `0x1p2i` → `IMAG:"4"`, `0x.8p2` → `"NaN"`, `0x1p` → `"1"`, `0x100p-1075` → `"0"`, `0x1.8` without `p` → `INT:"0x1"` `raw:"0x1.8"`, `0x1p_2` stops exp at `_`); prefix case kept (`0X1F`), `_` dropped, `1.` → `"1.0"`, `.5i` → `IMAG:"0.5"` | `src/lexer/lexer.js:507-695,793-797,894-907`; Node probes |
| Byte escapes in Go | JS `decodeRawBytes` (`:120-139`) encodes invalid bytes as UTF-16 lone surrogates `U+DC00+b`. In Go, `string(rune(0xdc00+b))` produces U+FFFD (`\xef\xbf\xbd`), breaking parity; Go instead appends raw bytes (`byte(v)`) into `[]byte` and converts via `string(bytes)`, preserving valid UTF-8 runs and raw invalid bytes for `token.MarshalParityJSON` | `src/lexer/lexer.js:120-139,385-394`; `02-frontend/01` *Invalid UTF-8 strings* |
| Directives | `target` (last `//gofront:target` wins, unvalidated), `targetDirective {value, line, col, beforePackage}`, `intrinsics`/`natives` (`Map` line → name, forwarded through doc comments via `forwardDirectives`), `embedDirectives [{line, col, patterns, error?, _tok}]` (`_tok = -1` when misplaced; `patterns` is always a JSON array, preserving patterns parsed before an error) | `src/lexer/lexer.js:144-239,280-320,398-407,814-818`; Node probes |
| Lex errors | Go lexer throws on first error: `Lex error at <file>:<line>:<col>: <msg>\n  <line> \| <source line>` (no file → `<line>:<col>`; context line keeps `\r` on CRLF). String newline vs EOF have distinct messages/positions (`Unterminated string literal` at `\n` vs `Unterminated string` at opening `"`); escape at EOF emits `unknown escape sequence: \undefined`; lone `'` at EOF emits `Rune literal must contain exactly one character` | `src/lexer/lexer.js:88-103,366-377,420-433,476-491`; Node probes |
| RE2 traps | Two RE2-incompatible regexes exist in `src/lexer/lexer.js`: (1) `/^0+(?=\d)/` (`:679` in `_canonicalDecimal`, positive lookahead — port as `for len(s) > 1 && s[0] == '0' && s[1] >= '0' && s[1] <= '9' { s = s[1:] }`); (2) `GO_STRING_PIECE` (`:183`, `/gy` **sticky flag**, unsupported by Go `regexp`; dropping `y` silently skips invalid escapes instead of rejecting them — port as a hand-written escape scan) | `grep -nE '\(\?[=!<]|\\[1-9]|/[a-z]*y[a-z]*' src/lexer/lexer.js` |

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
- Leading-zero decimal float/imaginary (`08.5`, `09e2`, `017i`, `08i`, `00.5`, `00e2`, `00i`) → `FLOAT` `"8.5"`/`"9e2"`/`"0.5"`/`"0e2"`, `IMAG` `"17"`/`"8"`/`"0"` (no trailing `i` in `Value`; `Raw` preserves `"017i"`/`"08i"`). Strip leading zeros with `for len(s) > 1 && s[0] == '0' && s[1] >= '0' && s[1] <= '9' { s = s[1:] }` (keeps the last zero before `.`/`e`/end).
- `_` dropped; prefix letter case kept; `Raw` set on every numeric token (incl. leading-dot `.5`/`.5i`, excl. rune literals); hex floats compute float64 mantissa + `frac / math.Pow(16, float64(len(frac)))` multiplied by `math.Pow(2, exp)` and formatted via `jscompat.FormatNumber` (do **not** use `strconv.ParseFloat` or `strconv.ParseUint`, which diverge on `0x.8p2`, `0x1p`, `0x100p-1075`, and >16-digit fractions).

#### B. Daemon RPC (`internal/daemon/handlers.go`)
- `"tokenize"`: params `{"source": string, "filename": string, "isTempl": bool}` → `{"tokens": json.RawMessage(<token.MarshalParityJSON>), "directives": json.RawMessage(<ast.MarshalDirectivesJSON>) | null}`, or `RPCError{Kind: "CompileError", Message: <LexError.Text>, Diagnostics: [{file, line, col, message: <LexError.Message>}]}`. Invalid JSON params or `isTempl: true` (until `05-templ-lexer-plan.md` Task 12 wires `TokenizeTempl`) return `UsageError`.

`test/unit/compiler/go-lexer-parity.test.js` (created in `02-frontend/03` Task 15; extended here) calls `"tokenize"` through `01-prep/10`'s `callGoSync`, builds the same JSON from JS `Lexer` (sorting `Map` side channels by line), and diffs them.

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8.
- Columns count UTF-16 code units everywhere (`01-prep/10` *Source positions*), with the JS quirks in *Edge Cases* reproduced exactly.
- Lexer never panics or loops forever on invalid UTF-8, unterminated literals, or truncated input; every failure returns a `*LexError`.
- No Go `regexp` port of `/^0+(?=\d)/` (`:679`) or `/gy` `GO_STRING_PIECE` (`:183`).

### 3. Edge Cases & Error Handling
- Astral identifier or string character (`😀`): `Col` advances 2. Astral **rune literal** `'😀'`: `Col` advances 1 (JS quirk, follow-up logged).
- CR: `\r` is whitespace advancing `Col`; lines split on `\n` only; raw strings keep `\r`.
- ASI: only the `SEMI_TRIGGERS` set; no `;` after `await`; a trailing `;` before `EOF` when the last token triggers. `EOF` sits at the final line/col.
- Invalid bytes from escapes (`"\xff"`, `"\xc3"`, `"\xe9\x80"`): Go `Token.Value` stores the raw bytes directly (`string(rawBytes)`, never encoding `U+DC00+b` as Go runes); `token.MarshalParityJSON` emits `\udcff` etc. Valid escape runs (`"\xc3\xa9"`) are valid UTF-8 and serialize as `"é"`.
- Hex floats: `0x1p-2` → `0.25`, `0x1p20` → `1048576`, `0x1p70` → `1.1805916207174113e+21`, overflow → `Infinity`, `0x.8p2` → `NaN`, `0x1p` → `1`, `0x100p-1075` → `0`, `0x1.8` (no `p`) → `INT "0x1"` (`Raw "0x1.8"`), `0x1p_2` stops exponent at `_`; `0x`, `0b`, `0o` alone stay as text.
- Unicode identifiers: Go uses `unicode` (15.0); Node uses Unicode 16.0. The corpus and case table pin Unicode-15 identifiers (`π`, `日本`).
- Directives: last `//gofront:target` wins and is not validated (`BeforePackage` is `len(tokens) == 0`); `//gofront:intrinsic`/`native` forwarded through a doc comment directly below (`[ \t]*` only before `//`); misplaced `//go:embed` (`x := 1 //go:embed q`, `/* c */ //go:embed q`, `\r//go:embed q`) → `TokIndex: -1` + `misplaced compiler directive`; bare `//go:embed` → `usage: //go:embed pattern...`; `EmbedDirective.Patterns` is always non-nil `[]string{}` (preserving patterns parsed before a later error); quoted and back-quoted patterns (invalid escapes rejected by hand-written scan matching `/gy` `GO_STRING_PIECE`).
- Lex errors: message text byte-identical to JS (`Lex error at …`), incl. CRLF context lines keeping `\r`, newline `"Unterminated string literal"` at `\n` vs EOF `"Unterminated string"` at opening `"`, escape at EOF (`"\\`) → `"unknown escape sequence: \\undefined"`, lone `'` at EOF → `"Rune literal must contain exactly one character"`, and `Unexpected character` reporting `col` after `advance()` (`@` at col 1 → `col: 2`).

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Note `KEYWORDS` (`lexer.js:29-59`) is already in `token.LookupIdent` from `02-frontend/01`.

- [ ] Task 1: `LexError`, `Lexer` state, UTF-16 `advance`/`peek`/`match`, whitespace/plain line+block comments (no directives), ASI `push`/`shouldSemi` (`src/lexer/lexer.js:12-27,88-103,226-283,321-349,750-760`, ~114 code LOC)
  - Files: `internal/lexer/lexer.go`
  - Test: `internal/lexer/lexer_test.go` (ASI set incl. no `;` after `await`, `\r` columns, plain `//` and `/* */` comments, unterminated block comment with exact `Text`, empty filename, CRLF context line)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 2: Unicode-15 ident/keyword via `token.LookupIdent`, main `tokenize()` loop & trailing ASI (`src/lexer/lexer.js:83-86,718-749,761-792,798-820`, ~75 code LOC; unhandled bytes report `Unexpected character` after `advance()` until Tasks 3/5/6 hook operators, strings/runes, and numbers)
  - Files: `internal/lexer/lexer.go`
  - Test: `internal/lexer/lexer_test.go` (astral identifier columns, Unicode-15 identifiers `π`/`日本`, trailing `;`, `EOF` position, unexpected character `Text` with post-`advance` column)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 3: operators and punctuation (`PUNCT_TOKEN`, `ASSIGN_OP`, `_read*Op`, `...`: `src/lexer/lexer.js:60-81,821-893,907-919`, ~99 code LOC; leading-dot float `:894-906` hooks in at Task 7)
  - Files: `internal/lexer/operators.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/operators_test.go` (every operator in `T`, longest match `&^=`, `<<=`, `>>=`, `.` vs `...`, unexpected character `col` = `c + 1`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 4: escape helpers (`SIMPLE_ESCAPES`, `isByteEscapeAt`, `readEscape`, `readEscapeDigits`: `src/lexer/lexer.js:105-115,408-452`, ~48 code LOC; Go stores raw bytes directly instead of JS's UTF-16 `decodeRawBytes`)
  - Files: `internal/lexer/strings_escape.go`
  - Test: `internal/lexer/strings_test.go` (every escape, invalid escapes with exact messages incl. `\undefined` at EOF, octal >255, surrogate `\uD800`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 5: string, raw string & rune literals (`readString`, `readStringEscape` appending raw bytes for byte-escape runs, `readRawString`, `readRuneLiteral`: `src/lexer/lexer.js:350-397,453-497`, ~85 code LOC)
  - Files: `internal/lexer/strings.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/strings_test.go` (`\'` only in runes and `\"` only in strings, byte runs `"\xc3\xa9"`/`"\xff"`/`"\xe9\x80"`, newline `"Unterminated string literal"` vs EOF `"Unterminated string"`, raw string keeps `\r`, astral rune `Col` +1, `''` vs lone `'` at EOF, rune values as decimal text with `Rune`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 6: decimal number readers (`readNumber` decimal path + `Raw`, `_readDecimalExponent`, `_readDecimalNumber`, `_dotContinuesNumber`, `tokenize()` number wiring: `src/lexer/lexer.js:507-515,519-532,601-676,691-717,793-797`, ~113 code LOC; `0b`/`0o`/`0x` dispatch added in Task 8)
  - Files: `internal/lexer/numbers.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/numbers_test.go` (`1_0`, `1.`, `1.i`, `1.e3`, `1.i2`, `1.π`, `1e400`, `1.x`, `1..`, `Raw` set on every decimal token)
  - Done when: `go test -v ./internal/lexer -run Numbers` passes
- [ ] Task 7: canonical decimal text (RE2-free zero strip `len>1 && s[0]=='0' && isDigit(s[1])`, octal `8`/`9` bad-digit `col + bad.index`) + leading-dot floats (`_readLeadingDotFloat` + `operators.go` `.5`/`.5i` + `Raw` wiring: `src/lexer/lexer.js:588-600,677-690,894-906`, ~39 code LOC)
  - Files: `internal/lexer/numbers_canonical.go`, `internal/lexer/numbers.go`, `internal/lexer/operators.go`
  - Test: `internal/lexer/numbers_test.go` (`017`→`0o17`, `0_17`→`0o17`, `00`/`0_0`→`0`, `00.5`→`0.5`, `00e2`→`0e2`, `00i`→`0`, `08.5`→`8.5`, `09e2`→`9e2`, `017i`→`IMAG:"17"` `Raw:"017i"`, `08i`→`IMAG:"8"` `Raw:"08i"`, `08`/`0_8`/`019` error text and bad-digit column `col + bad.index`, `.5`/`.5i`/`.5e+1` with `Raw`)
  - Done when: `go test -v ./internal/lexer -run Numbers` passes
- [ ] Task 8: binary, octal, hex and hex-float numbers (`0b`/`0o`/`0x` dispatch in `readNumber`, float64 mantissa + `math.Pow(2, exp)` delegating `JSNumberString` to `internal/jscompat.FormatNumber`: `src/lexer/lexer.js:516-518,533-587`, ~52 code LOC)
  - Files: `internal/lexer/numbers_prefixed.go`, `internal/lexer/numbers.go`
  - Test: `internal/lexer/numbers_prefixed_test.go` (`0x1p-2`, `0x1p20`, `0x1p70`, `0x1p-30`, `0x1.8p1`, `0x1p2i`→`IMAG:"4"` `Raw:"0x1p2i"`, overflow → `Infinity`, `0x.8p2`→`NaN`, `0x1p`→`1`, `0x100p-1075`→`0`, `0x1.ffffffffffffffffp0`→`2`, `0x1p_2`, `0x1.8` without `p` → `INT:"0x1"` `Raw:"0x1.8"`, `JSNumberString` delegates to `jscompat.FormatNumber`, `0X1F`, `0b`, `0o` alone)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 9: `//gofront:target`, `//gofront:intrinsic`/`native` + `forwardDirectives` (`src/lexer/lexer.js:299-320,398-407`, ~29 code LOC)
  - Files: `internal/lexer/directives.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/directives_test.go` (last target wins; `beforePackage` false after `package`; `TargetDirective.Pos`; doc-comment forwarding)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 10: `//go:embed` (`skip()` hook, `parseEmbedPatterns`, `unquoteGoString` hand-written escape scan replacing `/gy` `GO_STRING_PIECE` at `:183` and storing raw bytes, `embedArguments`: `src/lexer/lexer.js:144-225,284-298`, ~83 code LOC)
  - Files: `internal/lexer/directives_embed.go`, `internal/lexer/directives.go`
  - Test: `internal/lexer/directives_test.go` (`EmbedDirective.Pos`/`TokIndex`, non-nil empty `Patterns`, partial patterns preserved on later error, quoted/back-quoted/invalid-escape embed patterns rejected instead of skipped, misplaced embed `TokIndex: -1` incl. after `/* */` or `\r`)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 11: `"tokenize"` daemon RPC (`isTempl: false`, `json.RawMessage` payload, `isTempl: true` → `UsageError`) and Go-lexer parity section in `go-lexer-parity.test.js`
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (all 68 `stdlib/**/*.go`, all 39 `example/**/*.go`, and the `.go` edge-case table compared by tokens, directives, `Message` text and position, asserting per-source-group input count > 0); `internal/daemon/handlers_test.go` (params errors and `isTempl: true` → `UsageError`, `LexError` → `CompileError` with bare `Diagnostics[0].Message`)
  - Done when: zero token/directive/error diffs, `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` passes, `node scripts/check-go-layers.js` passes, and `npm run check` passes
