# Go Lexer & Token Parity in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`) and [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (shared `test/unit/compiler/go-lexer-parity.test.js`). Split from the original `04-go-and-templ-lexer-plan.md` so every task is ≤115 JS code LOC for `Qwen4 A3B`. Prerequisite for [05-templ-lexer-plan.md](05-templ-lexer-plan.md) and [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md). Re-audited on `a14b8df1` (`src/lexer/lexer.js`, 919L, unchanged since tag `2.3.0` `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, RE2-free pseudocode, JS→Go gotchas, and concrete test assertions (with Task 12 honestly tagged `Frontier` for corpus parity debugging). User decision 2026-12-20: `Directives` mirrors the JS lexer exactly (no `BuildTags`/`Comments`). **Model tier:** Qwen4 (Task 12: Frontier).  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build the Go lexer (`Tokenize`) in `internal/lexer` with exact token, directive, UTF-16 column, canonical numeric literal, and lex-error parity against `src/lexer/lexer.js`, verified via the daemon `"tokenize"` RPC across all 68 `stdlib/**/*.go` and 40 `example/**/*.go` files plus edge-case tables.

**Done means:**
- `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `"tokenize"` RPC (`isTempl: false`) and JS `Lexer` (tokens as `{type, value, line, col, rune?, raw?}`, directives, lex-error message text and position) across all 68 `stdlib/**/*.go` files, all 40 `example/**/*.go` files, and the `.go` case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go lexer (ASI, operators, strings/runes/escapes, canonical numeric literals, `jscompat.FormatNumber` hex floats, directives), `"tokenize"` daemon RPC (`isTempl: false`), Go lexer parity tests | `internal/lexer/{lexer,operators,strings_escape,strings,numbers,numbers_canonical,numbers_prefixed,directives,directives_embed}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | Canonical numeric literal text (`src/lexer/lexer.js` `Lexer.readNumber`, `Lexer._readDecimalNumber`, `Lexer._canonicalDecimal`, `Lexer._readLeadingDotFloat`, `Lexer._readOperator`) | `017`→`INT:"0o17"`, `0_17`→`INT:"0o17"`, `00`→`INT:"0"`, `08.5`→`FLOAT:"8.5"`, `09e2`→`FLOAT:"9e2"`, `017i`→`IMAG:"17"`, `08i`→`IMAG:"8"`, `08`/`0_8` → `invalid digit '8' in octal literal` at the bad digit (`col + badIdx`), `raw` set on every numeric token (excl. rune literals) | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs among them are logged in `plans/follow-ups.md`, never fixed only in Go | Astral rune literal `'😀'` advances `Col` by 1; `Unexpected character` reports post-`advance` `Col`; escape at EOF reports `unknown escape sequence: \undefined` | |
| **Excluded: runtime / platform** | Using `go/scanner` or RE2 lookarounds / sticky flags | Custom lexer keeps `async`/`await`, `//gofront:*`, UTF-16 columns, byte-loop leading-zero trim, and hand-written `unquoteGoString` scan | Go's scanner counts bytes and RE2 rejects lookarounds and `/y` |
| **Excluded: deferred** | `.templ` lexer (`TokenizeTempl`) and `isTempl: true` parity | [05-templ-lexer-plan.md](05-templ-lexer-plan.md) | Split so every task stays ≤115 JS code LOC |
| **Excluded: deferred** | Parsing and type-checking | `02-frontend/06–10` and `03-checker` | Lexer parity lands first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/lexer/lexer.js`, `stdlib/**/*.go`, and `example/**/*.go` unchanged since tag `2.3.0` `383e69e2`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Positions & CR | `Lexer.advance` adds 1 per UTF-16 code unit (`src/lexer/lexer.js` `Lexer.advance`, `Lexer.readNumber`, `Lexer.readIdent`); `\r` is whitespace advancing `col` (no CRLF normalization; raw strings keep `\r`). Astral rune literal quirk (`Lexer.readRuneLiteral`): `'😀'` advances `col` by 1 (reproduced; logged in `plans/follow-ups.md`). Unexpected character (`Lexer.tokenize`, `Lexer._readOperator`) calls `advance()` before `err()`, so `@` at col 1 reports `col: 2` (`a @` → `1:4`) | Node probes on `a14b8df1`: `x := '😀' + 1`, `a\r\nb`, `a @` |
| ASI | `SEMI_TRIGGERS` = `IDENT`, `INT`, `FLOAT`, `IMAG`, `STRING`, `)`, `}`, `]`, `++`, `--`, `break`, `continue`, `return`, `fallthrough`; **not** `await` (`await\nx` → no `;`). Final `;` added before `EOF` when last token triggers | `src/lexer/lexer.js` (`SEMI_TRIGGERS`, `Lexer.shouldSemi`, `Lexer.tokenize`); Node probe on `await\nx` |
| Unicode | Identifiers use `\p{L}`/`\p{Nd}` (`isUnicodeLetter`, `isUnicodeDigit` in `src/lexer/lexer.js`) on Node v25.2.0 (Unicode 16.0); Go 1.26 `unicode.Version` is 15.0.0 (`unicode.IsLetter`/`unicode.IsDigit` — note `unicode.IsDigit` is category `Nd`, NOT `unicode.IsNumber`) | `node -e 'process.versions.unicode'`; Go `unicode.IsDigit` spec |
| Numbers & hex floats | `Lexer._canonicalDecimal` canonicalizes legacy octal (`017`/`0_17` → `0o17`, `00`/`0_0` → `0`), rejects `8`/`9` at `col + badIdx` (`08` at `1:2`, `0_8` at `1:3`, `019` at `1:3`), and strips leading zeros before a digit on floats/imags (`08.5` → `8.5`, `00.5` → `0.5`, `00e2` → `0e2`, `09e2` → `9e2`, `017i` → `IMAG:"17"` `raw:"017i"`, `08i` → `IMAG:"8"` `raw:"08i"`, `00i` → `IMAG:"0"`). `raw` is set on every `INT`/`FLOAT`/`IMAG` (incl. `.5`/`.5i`, excl. rune literals). Hex floats (`Lexer._readHexFloatExp`) evaluate JS `String(mantissa * 2 ** Number(exp))` (`0x1p-2` → `"0.25"`, `0x1p70` → `"1.1805916207174113e+21"`, `0x1p20` → `"1048576"`, `0x1p2i` → `IMAG:"4"`, `0x.8p2` → `"NaN"`, `0x1p` → `"1"`, `0x1p+`/`0x1p-` → `"NaN"`, `0x100p-1075` → `"0"`, `0x1.ffffffffffffffffp0` → `"2"`, `0x1.8` without `p` → `INT:"0x1"` `raw:"0x1.8"`, `0x1p_2` → `FLOAT:"1"` `raw:"0x1p"` + `IDENT:"_2"`); prefix case kept (`0X1F`), `_` dropped, `1.` → `"1.0"`, `.5i` → `IMAG:"0.5"` | `src/lexer/lexer.js` (`Lexer.readNumber`, `_readHexFloatExp`, `_canonicalDecimal`, `_readLeadingDotFloat`); Node probes on `a14b8df1` |
| Byte escapes in Go | JS `decodeRawBytes` (`src/lexer/lexer.js`) encodes invalid bytes as UTF-16 lone surrogates `U+DC00+b`. In Go, `string(rune(0xdc00+b))` produces U+FFFD (`\xef\xbf\xbd`), breaking parity; Go instead appends raw bytes (`byte(v)`) into `[]byte` and converts via `string(buf)`, preserving valid UTF-8 runs and raw invalid bytes for `token.AppendParityString` / `token.MarshalParityJSON` (UTF-8's self-synchronizing property guarantees a raw byte escape never merges with an adjacent valid rune) | `src/lexer/lexer.js` (`decodeRawBytes`, `Lexer.readStringEscape`); `02-frontend/01` *Invalid UTF-8* |
| Directives | `target` (last `//gofront:target` wins, unvalidated), `targetDirective {value, line, col, beforePackage}`, `intrinsics`/`natives` (`Map` line → name, forwarded through doc comments via `Lexer.forwardDirectives`), `embedDirectives [{line, col, patterns, error?, _tok}]` (`_tok = -1` when misplaced; `patterns` is always a JSON array, preserving patterns parsed before an error) | `src/lexer/lexer.js` (`parseEmbedPatterns`, `unquoteGoString`, `embedArguments`, `Lexer.skip`, `Lexer.forwardDirectives`); Node probes on `a14b8df1` |
| Lex errors | Go lexer throws on first error: `Lex error at <file>:<line>:<col>: <msg>\n  <line> \| <source line>` (no file → `<line>:<col>`; context line keeps `\r` on CRLF; omitted when `src == ""`). String newline vs EOF have distinct messages/positions (`Unterminated string literal` at `\n` vs `Unterminated string` at opening `"`); escape at EOF emits `unknown escape sequence: \undefined`; lone `'` at EOF emits `Rune literal must contain exactly one character` | `src/lexer/lexer.js` (`LexError`, `Lexer.readString`, `Lexer.readEscape`, `Lexer.readRuneLiteral`); Node probes on `a14b8df1` |
| RE2 traps | Two RE2-incompatible regexes exist in `src/lexer/lexer.js`: (1) `/^0+(?=\d)/` in `Lexer._canonicalDecimal` (positive lookahead — port as `for len(s) > 1 && s[0] == '0' && s[1] >= '0' && s[1] <= '9' { s = s[1:] }`); (2) `GO_STRING_PIECE` (`/gy` **sticky flag**, unsupported by Go `regexp`; dropping `y` silently skips invalid escapes instead of rejecting them — port as a hand-written byte-buffered escape scan in `unquoteGoString`) | `grep -nE '\(\?[=!<]|\\[1-9]|/[a-z]*y[a-z]*' src/lexer/lexer.js` |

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
	Message string // bare message ("Unterminated string")
	Text    string // exact JS Error.message, including "Lex error at" prefix and context line
}
func (e *LexError) Error() string { return e.Text }

// At most one error, as JS throws on the first; tokens and directives are nil then.
// filename "" behaves as JS null (no file in the location).
func Tokenize(src, filename string) ([]token.Token, *ast.Directives, *LexError)

// JSNumberString formats f via internal/jscompat.FormatNumber (no duplicate implementation).
func JSNumberString(f float64) string
```
- **Internal error unwinding:** `type lexBail struct { err *LexError }`. `l.err(msg)` and `l.errAt(msg, line, col)` panic with `lexBail{err: newLexError(...)}`; `Tokenize` and unexported `catchLexError(fn func()) *LexError` (also reused by `05-templ-lexer-plan.md` and unit tests) recover only `lexBail` and re-panic any other value so real runtime panics are never swallowed.
- **UTF-8 cursor vs UTF-16 column:** `l.pos` is a 0-based UTF-8 byte offset in `l.src`; `l.line` and `l.col` are 1-based (`l.col` counts UTF-16 code units via `token.UTF16Len(r)`). `l.advance()` decodes one UTF-8 rune (`utf8.DecodeRuneInString`), advances `l.pos += size`, and updates `l.line`/`l.col` (no-op returning `0, false` at EOF). ASCII fast-path checks use `l.peekByte(n int) (byte, bool)`.
- **Numeric text matching `src/lexer/lexer.js` (`Lexer.readNumber`, `_canonicalDecimal`, `_readHexFloatExp`, `_readLeadingDotFloat`):**
  - Legacy octal integer (`017`, `0_17`) → `INT` `"0o17"` (`Raw`: `"017"`, `"0_17"`); `00`/`0_0` → `INT` `"0"`.
  - Legacy octal with `8`/`9` (`08`, `0_8`, `019`) → `invalid digit '<d>' in octal literal` at `col + badIdx`.
  - Leading-zero decimal float/imaginary (`08.5`, `09e2`, `017i`, `08i`, `00.5`, `00e2`, `00i`) → `FLOAT` `"8.5"`/`"9e2"`/`"0.5"`/`"0e2"`, `IMAG` `"17"`/`"8"`/`"0"` (no trailing `i` in `Value`; `Raw` preserves `"017i"`/`"08i"`). Strip leading zeros with `for len(s) > 1 && s[0] == '0' && s[1] >= '0' && s[1] <= '9' { s = s[1:] }`.
  - `_` dropped; prefix letter case kept (`0X1F`); `Raw` set on every numeric token (incl. leading-dot `.5`/`.5i`, excl. rune literals).
  - Hex floats parse integer and fractional hex digits into exact IEEE-754 `float64` via `math/big` (`SetString(..., 16)` → `new(big.Float).SetInt(bi).Float64()`), compute `(mantissa + frac/math.Pow(16, float64(len(frac)))) * math.Pow(2, exp)` (NOT `math.Ldexp`, NOT `strconv.ParseFloat`, NOT `strconv.ParseUint` — `math.Pow(2, -1075)` underflows to `0` matching JS `0x100p-1075 → "0"`, and `big.Int` avoids `uint64` overflow on >16-digit fractions like `0x1.ffffffffffffffffp0 → "2"`), and format via `JSNumberString` → `jscompat.FormatNumber`.

#### B. Daemon RPC (`internal/daemon/handlers.go`)
Registered inside `RegisterBaseline(s, opts)`:
- `"tokenize"`: params `{"source": string, "filename": string, "isTempl": bool}` → `{"tokens": json.RawMessage(<token.MarshalParityJSON>), "directives": json.RawMessage(<ast.MarshalDirectivesJSON>) | null}`, or `RPCError{Kind: ErrKindCompile, Message: lexErr.Text, Diagnostics: []Diagnostic{{File: lexErr.File, Line: lexErr.Line, Col: lexErr.Col, Message: lexErr.Message}}}`. Invalid JSON params or `isTempl: true` (until `05-templ-lexer-plan.md` Task 12 wires `TokenizeTempl`) return `ErrKindUsage`.

`test/unit/compiler/go-lexer-parity.test.js` (created in `02-frontend/03` Task 15; extended in Task 12) calls `"tokenize"` through `01-prep/10`'s `callGoSync`, builds the same JSON from JS `Lexer` (sorting `intrinsics`/`natives` `Map` entries by line), and diffs them.

### 2. Invariants & Safety Bounds
- `internal/lexer` at layer 7 → `internal/token`, `internal/ast`, `internal/jscompat` at layer 8 (`scripts/check-go-layers.js`). `internal/daemon` (layer 1) → `internal/lexer` (layer 7) is a downward edge.
- Columns count UTF-16 code units everywhere (`01-prep/10` *Source positions*), with the JS quirks in *Edge Cases* reproduced exactly.
- Lexer never panics or loops forever on invalid UTF-8, unterminated literals, or truncated input; every failure returns a `*LexError`.
- No Go `regexp` port of `/^0+(?=\d)/` (`Lexer._canonicalDecimal`) or `/gy` `GO_STRING_PIECE` (`unquoteGoString`).

### 3. Edge Cases & Error Handling
- Astral identifier or string character (`😀`): `Col` advances 2. Astral **rune literal** `'😀'`: `Col` advances 1 (JS quirk, follow-up logged).
- CR: `\r` is whitespace advancing `Col`; lines split on `\n` only; raw strings keep `\r`.
- ASI: only the `SEMI_TRIGGERS` set; no `;` after `await`; a trailing `;` before `EOF` when the last token triggers. `EOF` sits at the final line/col.
- Invalid bytes from escapes (`"\xff"`, `"\xc3"`, `"\xe9\x80"`): Go `Token.Value` stores the raw bytes directly (`string(buf)`, never encoding `U+DC00+b` as Go runes); `token.MarshalParityJSON` emits `\udcff` etc. Valid escape runs (`"\xc3\xa9"`) are valid UTF-8 and serialize as `"é"`.
- Hex floats: `0x1p-2` → `0.25`, `0x1p20` → `1048576`, `0x1p70` → `1.1805916207174113e+21`, overflow `0x1p1024` → `Infinity`, `0x.8p2` → `NaN`, `0x1p` → `1`, `0x1p+`/`0x1p-` → `NaN`, `0x100p-1075` → `0`, `0x1.ffffffffffffffffp0` → `2`, `0x1.8` (no `p`) → `INT "0x1"` (`Raw "0x1.8"`), `0x1p_2` → `FLOAT "1"` (`Raw "0x1p"`) + `IDENT "_2"`; `0x`, `0b`, `0o` alone stay as text.
- Unicode identifiers: Go uses `unicode.IsLetter`/`unicode.IsDigit` (Unicode 15.0); Node uses Unicode 16.0. The corpus and case table pin Unicode-15 identifiers (`π`, `日本`).
- Directives: last `//gofront:target` wins and is not validated (`BeforePackage` is `len(tokens) == 0`); `//gofront:intrinsic`/`native` forwarded through a doc comment directly below (`[ \t]*` only before `//`, never `\r`); misplaced `//go:embed` (`x := 1 //go:embed q`, `/* c */ //go:embed q`, `\r//go:embed q`) → `TokIndex: -1` + `misplaced compiler directive`; bare `//go:embed` → `usage: //go:embed pattern...`; `EmbedDirective.Patterns` is always non-nil `[]string{}` (preserving patterns parsed before a later error); quoted and back-quoted patterns (invalid escapes rejected by hand-written scan matching `/gy` `GO_STRING_PIECE`).
- Invalid bare astral input (`"😀"` or `'"\\😀"'`): JS's UTF-16 code-unit `advance()` consumes only the high surrogate (`col: 2`, `'\ud83d'` / `\ud83d`), whereas Go's rune-decoding `advance()` consumes all 4 bytes (`col: 3`, `'😀'` / `\😀`); zero corpus impact, excluded from Task 12's negative parity table.
- Lex errors: message text byte-identical to JS (`Lex error at …`), incl. CRLF context lines keeping `\r`, empty `src` omitting context line, newline `"Unterminated string literal"` at `\n` vs EOF `"Unterminated string"` at opening `"`, escape at EOF (`"\\`) → `"unknown escape sequence: \\undefined"`, lone `'` at EOF → `"Rune literal must contain exactly one character"`, and `Unexpected character` reporting `col` after `advance()` (`@` at col 1 → `col: 2`).

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Note `KEYWORDS` (`src/lexer/lexer.js`) is already in `token.LookupIdent` from `02-frontend/01`. Tasks 1–11 are sized for `Qwen4`; Task 12 is honestly tagged `Frontier` (corpus parity debugging).

### Core Lexer Loop & Operators

- [ ] Task 1: `LexError`, `lexBail`/`catchLexError`, `Lexer` state, UTF-16 `advance`/`peekByte`/`matchByte`, whitespace & plain comments, ASI `push`/`shouldSemi`
  - Files: `internal/lexer/lexer.go`, `internal/lexer/lexer_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `fmt`, `strings`, `unicode/utf8`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/lexer.js` (`SEMI_TRIGGERS`, `LexError`, `Lexer` constructor, `peek`, `advance`, `match`, `err`, `skip` whitespace + plain `//` + `/* */` comments, `shouldSemi`, `push`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `T.*` token kinds | `token.IDENT`, `token.INT`, `token.FLOAT`, `token.IMAG`, `token.STRING`, `token.RPAREN`, `token.RBRACE`, `token.RBRACKET`, `token.INC`, `token.DEC`, `token.BREAK`, `token.CONTINUE`, `token.RETURN`, `token.FALLTHROUGH`, `token.SEMICOLON`, `token.EOF` (`internal/token/token.go`) |
      | `new Token(type, val, line, col)` | `token.Token{Kind, Value, Pos: token.Pos{File, Line, Col}}` (`internal/token/templ_token.go`) |
      | UTF-16 col increment | `token.UTF16Len(r rune) int` (`internal/token/token.go`) |
    - Exact exported & unexported symbols in `internal/lexer/lexer.go`:
      - `type LexError struct { File string; Line int; Col int; Message string; Text string }` + `func (e *LexError) Error() string { return e.Text }`
      - `type lexBail struct { err *LexError }`
      - `func newLexError(msg string, line, col int, filename, src string) *LexError`: formats `loc = fmt.Sprintf("%d:%d", line, col)` (or `"%s:%d:%d"` if `filename != ""`), appends `"\n  %d | %s"` when `line > 0 && src != ""` and `line-1 < len(lines)` (`lines := strings.Split(src, "\n")`, preserving `\r`), sets `Text = fmt.Sprintf("Lex error at %s: %s%s", loc, msg, lineContext)`.
      - `func catchLexError(fn func()) (lexErr *LexError)`: recovers ONLY `lexBail`, re-panicking any other value.
      - `type lexer struct { src, filename string; pos, line, col int; tokens []token.Token }` + `func newLexer(src, filename string) *lexer` (`line: 1, col: 1, tokens: []token.Token{}`).
      - Primitives: `peekByte(n int) (byte, bool)`, `peekRune() (rune, int)`, `advance() (rune, bool)` (updates `line++`/`col = 1` on `'\n'`, else `col += token.UTF16Len(r)`; on invalid UTF-8 `size == 1`, advances 1 byte and `col++`), `matchByte(b byte) bool`, `err(msg string)`, `errAt(msg string, line, col int)`.
      - `skip()`: skips `' '`, `'\t'`, `'\r'`; skips `//` until `'\n'` or EOF (plain comments only — Task 9 hooks directives into `onLineComment`); skips `/* ... */` or bails with `errAt("Unterminated block comment", startLine, startCol)`.
      - `shouldSemi() bool` (lookup in `semiTriggers` map of the exact 14 `SEMI_TRIGGERS` kinds — NOT `token.AWAIT`) and `push(kind token.Kind, value string, line, col int)`.
    - Gotchas: `strings.Split("", "\n")` returns `[""]` in Go, so guard `src != ""` before formatting `lineContext` (matching JS `if (line && sourceCode)`); `\r` is whitespace advancing `col` by 1; `tokens` initialized non-nil `[]token.Token{}`.
    - Non-goals: no `Tokenize`, identifiers, operators, literals, or directives yet (Tasks 2–10).
  - Test: `internal/lexer/lexer_test.go` — `newLexError` with file (`"a.go"`), without file (`""`), with CRLF line (`"a\r\nb"` keeps `\r`), and with `src == ""` (no context line); `catchLexError` catches `lexBail` and re-panics non-`lexBail`; `advance()` on ASCII `'a'` (+1), BMP `'⚡'` (+1), astral `'😀'` (+2), `'\r'` (+1), `'\n'` (line+1, col=1); `skip()` over spaces/tabs/`\r`/`//`/`/* */` and unterminated `/*` → `"Lex error at a.go:1:1: Unterminated block comment\n  1 | /*unclosed"`; `shouldSemi()` true for all 14 `SEMI_TRIGGERS`, false for `token.AWAIT`, `token.PLUS`, empty `tokens`.
  - Done when: `go test -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 2: `Tokenize` entry point, Unicode-15 ident/keyword scanning, and main loop with trailing ASI
  - Files: `internal/lexer/lexer.go`, `internal/lexer/lexer_test.go`
  - Spec:
    - Package `lexer` (layer 7; add imports `unicode`, `github.com/seriva/gofront/internal/ast`).
    - JS anchors: `src/lexer/lexer.js` (`isUnicodeLetter`, `isUnicodeDigit`, `Lexer._startsUnicodeIdent`, `Lexer.readIdent`, `Lexer.tokenize`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `KEYWORDS.has(id) ? id : T.IDENT` | `token.LookupIdent(s string) token.Kind` (`internal/token/token.go`) |
      | `Directives` return struct | `&ast.Directives{}` (`internal/ast/directives.go`) |
      | `isUnicodeLetter` / `isUnicodeDigit` | `unicode.IsLetter(r)` / `unicode.IsDigit(r)` (Go stdlib `unicode`, category `Nd`) |
    - Exact exported & unexported symbols added to `internal/lexer/lexer.go`:
      - `func Tokenize(src, filename string) ([]token.Token, *ast.Directives, *LexError)`: runs `l.tokenize()` inside `catchLexError`; on error returns `(nil, nil, lexErr)`; on success returns `(l.tokens, &ast.Directives{}, nil)` (Task 9 swaps `&ast.Directives{}` for `l.buildDirectives()`).
      - `startsUnicodeIdent() bool`: checks `b >= utf8.RuneSelf` and `unicode.IsLetter(r)` (`r, _ := l.peekRune()`).
      - `readIdent() string`: scans ASCII `[a-zA-Z0-9_]` (`pos++`, `col++`) and non-ASCII runes where `unicode.IsLetter(r) || unicode.IsDigit(r)` (`pos += size`, `col += token.UTF16Len(r)`), returning `l.src[start:l.pos]`.
      - `tokenize()`: loops `skip()`, handles `'\n'` (inserting `SEMICOLON` at `(line, col)` when `shouldSemi()`, then `advance()`), handles ASCII `[a-zA-Z_]` or `startsUnicodeIdent()` (`readIdent()` + `token.LookupIdent`), and for any other rune calls `ch, _ := l.advance()` followed by `l.err(fmt.Sprintf("Unexpected character: '%c'", ch))` (Tasks 3, 5, 6 hook operators, strings/runes, and numbers). After loop: if `shouldSemi()` pushes `SEMICOLON` at `(l.line, l.col)`, then pushes `EOF` `""` at `(l.line, l.col)`.
    - Gotchas: `readIdent()` MUST increment `l.col` by `token.UTF16Len(r)` per rune (NEVER `l.pos - start`, which counts UTF-8 bytes and breaks on `π` [2 bytes, 1 UTF-16 unit] and astral identifiers [4 bytes, 2 UTF-16 units]!); `unicode.IsDigit` matches JS `\p{Nd}` (NOT `unicode.IsNumber`, which also matches `Nl`/`No`); `token.LookupIdent("new")` returns `token.IDENT`; `Unexpected character` fires AFTER `l.advance()`, so `@` at col 1 reports `col: 2`.
    - Non-goals: no operators, strings/runes, numbers, or directives yet (Tasks 3–10).
  - Test: extend `internal/lexer/lexer_test.go` — `Tokenize("await\nx", "")` → `[AWAIT@1:1, IDENT:"x"@2:1, SEMICOLON@2:2, EOF@2:2]` (no `;` after `await`); `Tokenize("a\r\nb", "")` → `[IDENT:"a"@1:1, SEMICOLON@1:3, IDENT:"b"@2:1, SEMICOLON@2:2, EOF@2:2]`; `Tokenize("π 日本 new", "")` → `IDENT:"π"@1:1`, `IDENT:"日本"@1:3`, `IDENT:"new"@1:6`; astral ident `"𐐷 x"` → `x` at col 4 (`UTF16Len('𐐷') == 2`); `Tokenize("a @", "a.go")` → `LexError{Line: 1, Col: 4, Message: "Unexpected character: '@'", Text: "Lex error at a.go:1:4: Unexpected character: '@'\n  1 | a @"}`; `node scripts/check-go-layers.js` passes.
  - Done when: `go test -v ./internal/lexer`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 3: Operators and punctuation (`internal/lexer/operators.go`)
  - Files: `internal/lexer/operators.go`, `internal/lexer/lexer.go`, `internal/lexer/operators_test.go`
  - Spec:
    - Package `lexer` (layer 7).
    - JS anchors: `src/lexer/lexer.js` (`PUNCT_TOKEN`, `ASSIGN_OP`, `Lexer._readPlusOp`, `_readMinusOp`, `_readLessOp`, `_readGreaterOp`, `_readAmpOp`, `_readOperator`).
    - Dependency table:
      | JS table / token | Existing Go symbol/signature |
      |---|---|
      | `T.TILDE`, `T.LPAREN`, …, `T.AND_NOT_ASSIGN`, `T.ELLIPSIS`, `T.DOT` | `token.*` constants (`internal/token/token.go`) |
      | `this.match(ch)` / `this.push(...)` / `this.err(...)` | `l.matchByte`, `l.push`, `l.err` (`internal/lexer/lexer.go`, Task 1) |
    - Exact unexported tables & methods in `internal/lexer/operators.go`:
      - `punctTokens` (`map[rune]struct{ kind token.Kind; val string }`): all 9 entries (`~`, `(`, `)`, `{`, `}`, `[`, `]`, `,`, `;`).
      - `assignOps` (`map[rune]struct{ compKind token.Kind; compVal string; baseKind token.Kind; baseVal string }`): all 7 entries (`*`, `/`, `%`, `=`, `!`, `^`, `:`).
      - `readPlusOp(line, col int)`, `readMinusOp(line, col int)`, `readLessOp(line, col int)`, `readGreaterOp(line, col int)`, `readAmpOp(line, col int)`, `readOperator(ch rune, line, col int)`: handles `punctTokens`, `assignOps`, `+`, `-`, `<`, `>`, `&`, `|` (`||`, `|=`, `|`), `.` (`...` via `peekByte(0) == '.' && peekByte(1) == '.'` else `.`; leading-dot float hooks in at Task 7), default `l.err(fmt.Sprintf("Unexpected character: '%c'", ch))`.
    - Hook `l.readOperator(ch, line, col)` in `lexer.go` `tokenize()` right after `ch, _ := l.advance()`.
    - Gotchas: `readOperator` is called AFTER `l.advance()` consumes `ch`, so `(line, col)` is the token's start position (named `line, col`, NOT `l, c`, so it never collides with receiver `l *lexer`!) while `l.err(...)` on unexpected character uses the post-`advance()` `l.col`; `&^=` checks `&` → `^` → `=` before `&=` and `&`.
    - Non-goals: leading-dot float `.5` hooks into the `.` branch in Task 7.
  - Test: `internal/lexer/operators_test.go` — table testing every operator and delimiter in `internal/token`, longest-match sequences (`&^=`, `&^`, `&=`, `&`, `&&`, `<<=`, `<<`, `<=`, `<`, `>>=`, `>>`, `>=`, `>`, `++`, `+=`, `+`, `--`, `-=`, `-`, `:=`, `:`, `...`, `..` → two `DOT`s, `.`), ASI after `)`, `}`, `]`, `++`, `--` vs no ASI after `+`, `(`, `,`; unexpected `@` at `1:1` reports `col: 2`.
  - Done when: `go test -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass

### Strings, Runes & Escapes

- [ ] Task 4: Escape helpers (`internal/lexer/strings_escape.go`)
  - Files: `internal/lexer/strings_escape.go`, `internal/lexer/strings_test.go`
  - Spec:
    - Package `lexer` (layer 7).
    - JS anchors: `src/lexer/lexer.js` (`SIMPLE_ESCAPES`, `Lexer.isByteEscapeAt`, `Lexer.readEscape`, `Lexer.readEscapeDigits`).
    - Dependency table:
      | JS helper | Existing Go symbol/signature |
      |---|---|
      | `this.advance()` / `this.errAt(...)` | `l.advance()`, `l.errAt(msg, line, col)` (`internal/lexer/lexer.go`, Task 1) |
    - Exact unexported tables & methods in `internal/lexer/strings_escape.go`:
      - `simpleEscapes = map[rune]int{'a': 7, 'b': 8, 'f': 12, 'n': 10, 'r': 13, 't': 9, 'v': 11, '\\': 92}`.
      - `func (l *lexer) isByteEscapeAt(pos int) bool`: returns `pos < len(l.src) && (l.src[pos] == 'x' || (l.src[pos] >= '0' && l.src[pos] <= '7'))`.
      - `func (l *lexer) readEscape(quote byte) int`:
        - Captures `line, col := l.line, l.col` (position right AFTER `\`, matching JS `readEscape`).
        - Calls `esc, ok := l.advance()`; if `!ok`, calls `l.errAt("unknown escape sequence: \\undefined", line, col)` (exact JS EOF parity!).
        - Checks `simpleEscapes[esc]`, `esc == rune(quote)`, `'x'` (`readEscapeDigits(2, 16, line, col)`), `'u'`/`'U'` (`readEscapeDigits(4 or 8, 16, line, col)` rejecting `v > 0x10ffff || (v >= 0xd800 && v < 0xe000)` with `"escape is invalid Unicode code point"`), `'0'..'7'` (`int(esc-'0')*64 + readEscapeDigits(2, 8, line, col)` rejecting `v > 255` with `"octal escape value exceeds 255"`), else `l.errAt(fmt.Sprintf("unknown escape sequence: \\%c", esc), line, col)`.
      - `func (l *lexer) readEscapeDigits(n, radix, errLine, errCol int) int`: loops `n` times reading ASCII hex/octal digit at `l.peekByte(0)` (rejecting EOF or non-digit in base `radix` with `l.errAt("invalid character in escape sequence", errLine, errCol)`), advancing `l.advance()`.
    - Gotchas: all errors inside `readEscape` and `readEscapeDigits` MUST report at `(line, col)` captured at the start of `readEscape` (NOT the later digit position); octal `\400` consumes all 3 digits before checking `v > 255`; `\x`/`\u`/`\U` accept both upper and lower hex (`a-f`, `A-F`); do NOT port `decodeRawBytes` (Go stores raw bytes directly in Task 5).
    - Non-goals: string/raw-string/rune readers land in Task 5.
  - Test: `internal/lexer/strings_test.go` — direct unit tests of `readEscape` for every `simpleEscapes` entry, `\"` (valid for quote `'"'`, unknown for `'\''`) and `\'` (valid for `'\''`, unknown for `'"'`), `\x41 -> 0x41`, `\xff -> 0xff`, `\u00e9 -> 0xe9`, `\U0001f600 -> 0x1f600`, `\377 -> 255`, `\000 -> 0`; error assertions with exact `(Line, Col, Message)`: EOF → `"unknown escape sequence: \\undefined"`, `\q` → `"unknown escape sequence: \\q"`, `\uD800` / `\U00110000` → `"escape is invalid Unicode code point"`, `\400` → `"octal escape value exceeds 255"`, `\x1` / `\xGG` / `\08` → `"invalid character in escape sequence"`.
  - Done when: `go test -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: String, raw string & rune literals (`internal/lexer/strings.go`)
  - Files: `internal/lexer/strings.go`, `internal/lexer/lexer.go`, `internal/lexer/strings_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `strconv`, `unicode/utf8`).
    - JS anchors: `src/lexer/lexer.js` (`Lexer.readString`, `Lexer.readStringEscape`, `Lexer.readRawString`, `Lexer.readRuneLiteral`, `Lexer.tokenize` string/rune branches).
    - Dependency table:
      | JS helper | Existing Go symbol/signature |
      |---|---|
      | `this.isByteEscapeAt` / `this.readEscape` | `l.isByteEscapeAt`, `l.readEscape` (`internal/lexer/strings_escape.go`, Task 4) |
      | `token.Rune = true` | `l.tokens[len(l.tokens)-1].Rune = true` (`internal/token/templ_token.go`) |
    - Exact unexported methods in `internal/lexer/strings.go`:
      - `readString() string`: saves opening `(line, col)`, consumes `"`, accumulates raw bytes into `buf []byte` (fast-path slicing `l.src[start:l.pos]` when no escapes). On `'\n'` calls `l.err("Unterminated string literal")` (at `\n`'s `(l.line, l.col)`!); on `'\\'` appends `l.src[start:l.pos]`, consumes `\`, calls `buf = l.readStringEscape(buf)`, resets `start = l.pos`; on EOF calls `l.errAt("Unterminated string", line, col)` (at opening `"`'s `(line, col)`!).
      - `readStringEscape(buf []byte) []byte`:
        ```go
        if !l.isByteEscapeAt(l.pos) {
            return utf8.AppendRune(buf, rune(l.readEscape('"')))
        }
        buf = append(buf, byte(l.readEscape('"')))
        for {
            b, ok := l.peekByte(0)
            if !ok || b != '\\' || !l.isByteEscapeAt(l.pos+1) {
                break
            }
            l.advance()
            buf = append(buf, byte(l.readEscape('"')))
        }
        return buf
        ```
      - `readRawString() string`: saves opening `(line, col)`, consumes `` ` ``, scans until `` ` `` (preserving `\r` verbatim), bails with `l.errAt("Unterminated raw string", line, col)` at EOF.
      - `readRuneLiteral() string`: saves opening `(line, col)`, consumes `'`:
        - If `peekByte(0) == '\\'`: consumes `\`, `code = l.readEscape('\'')`.
        - Else if `b, ok := l.peekByte(0); !ok || b != '\''`: if `!ok` (lone `'` at EOF), bail `l.errAt("Rune literal must contain exactly one character", line, col)`; else decode `r, size := utf8.DecodeRuneInString(l.src[l.pos:])`, `code = int(r)`, `l.pos += size`, and if `r == '\n'` `{ l.line++; l.col = 1 }` else `l.col++` (**always +1, even for astral `r > 0xFFFF`**, matching JS `Lexer.readRuneLiteral`!).
        - Else (`''`): `l.errAt("Empty rune literal", line, col)`.
        - If `b, ok := l.peekByte(0); !ok || b != '\''`: `l.errAt("Rune literal must contain exactly one character", line, col)`.
        - Consumes closing `'`, returns `strconv.Itoa(code)`.
    - Hook `"`, `` ` ``, `'` into `lexer.go` `tokenize()` (for `'`, push `token.INT` with `Rune: true`, `Raw: ""`).
    - Gotchas: NEVER encode raw invalid bytes as `rune(0xdc00+b)` (Go `utf8.AppendRune` would write U+FFFD `\xef\xbf\xbd`); `readRuneLiteral` MUST advance `col` by 1 on `'😀'` so `x := '😀' + 1` puts `+` at col 10; `readString` `"😀" + z` advances `col` by 2 via normal `l.advance()`.
    - Non-goals: no number literals or directives yet (Tasks 6–10).
  - Test: extend `internal/lexer/strings_test.go` — concrete `input -> expected` assertions:
    - `"\"\\xc3\\xa9\""` → `STRING:"é"@1:1` (valid UTF-8 bytes)
    - `"\"\\xff\""` → `STRING:"\xff"@1:1` and `token.MarshalParityJSON` emits `"\\udcff"`
    - `"\"\\xe9\\x80\""` → `STRING:"\xe9\x80"@1:1` and `token.MarshalParityJSON` emits `"\\udce9\\udc80"`
    - `` "`a\r\nb`" `` → `STRING:"a\r\nb"@1:1` (raw `\r` kept), trailing `;` at `2:3`
    - `"x := 'a'"` → `INT:"97"@1:6` with `Rune: true, Raw: ""`
    - `"x := '😀' + 1"` → `INT:"128512"@1:6[Rune:true]`, `PLUS@1:10` (JS astral rune quirk)
    - `"s := \"😀\" + z"` → `PLUS@1:11` (normal UTF-16 +2 in string)
    - Errors: `"\"abc\ndef\""` (`a.go`) → `1:5` `"Unterminated string literal"`; `"\"abc"` (`a.go`) → `1:1` `"Unterminated string"`; `"\"\\"` → `1:3` `"unknown escape sequence: \\undefined"`; `"''"` → `1:1` `"Empty rune literal"`; `"'"` → `1:1` `"Rune literal must contain exactly one character"`; `"'ab'"` → `1:1` `"Rune literal must contain exactly one character"`; `` "`raw" `` → `1:1` `"Unterminated raw string"`.
  - Done when: `go test -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass

### Numeric Literals

- [ ] Task 6: Decimal number readers (`internal/lexer/numbers.go`)
  - Files: `internal/lexer/numbers.go`, `internal/lexer/lexer.go`, `internal/lexer/numbers_test.go`
  - Spec:
    - Package `lexer` (layer 7).
    - JS anchors: `src/lexer/lexer.js` (`Lexer.readNumber` decimal path, `Lexer._readDecimalExponent`, `Lexer._readDecimalNumber`, `Lexer._dotContinuesNumber`, `Lexer.tokenize` number branch).
    - Exact unexported types & methods in `internal/lexer/numbers.go`:
      - `type numberResult struct { n string; raw string; isFloat bool; isImag bool }`
      - `readNumber() numberResult`: saves `start := l.pos`, `line, col := l.line, l.col`, reads `first, _ := l.advance()`, calls `l.readDecimalNumber(string(first), line, col, start)` (Task 8 adds `0b`/`0o`/`0x` dispatch before this call), then checks `if b, ok := l.peekByte(0); ok && b == 'i' { l.pos++; l.col++; isImag = true }`, returning `numberResult{n, raw: l.src[start:l.pos], isFloat, isImag}`.
      - `readDecimalExponent(n string) string`: consumes `'e'`/`'E'`, optional `'+'`/`'-'`, then ASCII digits (dropping `'_'`).
      - `readDecimalNumber(n string, line, col, start int) (string, bool)`: reads integer digits (dropping `'_'`), records `intEnd := l.pos`, handles `'.'` when `dotContinuesNumber(next, hasNext)` (appending `"0"` if `strings.HasSuffix(n, ".")`), handles `'e'`/`'E'` via `readDecimalExponent`, then returns `(n, isFloat)` (Task 7 wires `l.canonicalDecimal(n, isFloat, isImagNext, line, col, start, intEnd)` here).
      - `dotContinuesNumber(next byte, hasNext bool) bool`: exact port of `Lexer._dotContinuesNumber` (returns `true` on EOF or `'0'..'9'`; `false` on `'.'`; checks `after, hasAfter := l.peekByte(2)` for `'e'`/`'E'` → digit/`+`/`-`, `'i'` → `!isASCIIIdentChar(after)`, else `!(isASCIIIdentStart(next) || next > 127)`).
    - Hook `'0'..'9'` in `lexer.go` `tokenize()`: calls `res := l.readNumber()`, pushes `token.IMAG` / `token.FLOAT` / `token.INT`, sets `l.tokens[len(l.tokens)-1].Raw = res.raw`.
    - Gotchas: `Raw` MUST be set on every `INT`/`FLOAT`/`IMAG` token (never on rune literals); in UTF-8 every non-ASCII rune starts with a byte `> 127`, so `next > 127` matches JS `next > 127` for `1.π`; `1.` → `FLOAT:"1.0"[Raw:"1."]`, `1.i` → `IMAG:"1.0"[Raw:"1.i"]`, `1.e3` → `FLOAT:"1.0e3"[Raw:"1.e3"]`, `1.i2` → `INT:"1"` + `DOT` + `IDENT:"i2"`.
    - Non-goals: legacy octal canonicalization (`017`/`08`) and leading-dot `.5` land in Task 7; `0b`/`0o`/`0x` land in Task 8.
  - Test: `internal/lexer/numbers_test.go` — `1_0 -> INT:"10"[raw=1_0]`, `1. -> FLOAT:"1.0"[raw=1.]`, `1.i -> IMAG:"1.0"[raw=1.i]`, `1.e3 -> FLOAT:"1.0e3"[raw=1.e3]`, `1.i2 -> INT:"1" | DOT | IDENT:"i2"`, `1.π -> INT:"1" | DOT | IDENT:"π"`, `1e400 -> FLOAT:"1e400"[raw=1e400]`, `1.x -> INT:"1" | DOT | IDENT:"x"`, `1.. -> INT:"1" | DOT | DOT`.
  - Done when: `go test -v ./internal/lexer -run Numbers` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 7: Canonical decimal text (RE2-free) and leading-dot floats (`internal/lexer/numbers_canonical.go`)
  - Files: `internal/lexer/numbers_canonical.go`, `internal/lexer/numbers.go`, `internal/lexer/operators.go`, `internal/lexer/numbers_test.go`
  - Spec:
    - Package `lexer` (layer 7).
    - JS anchors: `src/lexer/lexer.js` (`Lexer._canonicalDecimal`, `Lexer._readLeadingDotFloat`, `Lexer._readOperator` `.` leading-digit branch).
    - Exact unexported methods in `internal/lexer/numbers_canonical.go`:
      - `func (l *lexer) canonicalDecimal(n string, isFloat, imag bool, line, col, start, intEnd int) string`:
        ```go
        if len(n) <= 1 || n[0] != '0' {
            return n
        }
        if isFloat || imag {
            // RE2-free port of n.replace(/^0+(?=\d)/, ""):
            for len(n) > 1 && n[0] == '0' && n[1] >= '0' && n[1] <= '9' {
                n = n[1:]
            }
            return n
        }
        rawInt := l.src[start:intEnd]
        for i := 0; i < len(rawInt); i++ {
            if rawInt[i] == '8' || rawInt[i] == '9' {
                l.errAt(fmt.Sprintf("invalid digit '%c' in octal literal", rawInt[i]), line, col+i)
            }
        }
        for i := 0; i < len(n); i++ {
            if n[i] != '0' {
                return "0o" + n[1:]
            }
        }
        return "0"
        ```
      - `func (l *lexer) readLeadingDotFloat() string`: starts `n := "0."`, consumes ASCII digits (skipping `'_'`), calls `l.readDecimalExponent(n)` if next byte is `'e'`/`'E'`, returns `n`.
    - Wiring:
      - In `numbers.go` `readDecimalNumber`: call `isImagNext := false; if b, ok := l.peekByte(0); ok && b == 'i' { isImagNext = true }; return l.canonicalDecimal(n, isFloat, isImagNext, line, col, start, intEnd), isFloat`.
      - In `operators.go` `readOperator` `case '.'`: before checking `...`, check `if b, ok := l.peekByte(0); ok && b >= '0' && b <= '9'`: `start := l.pos - 1`, `n := l.readLeadingDotFloat()`, consume optional `'i'`, push `token.IMAG` or `token.FLOAT` at `(line, col)` with `Raw: l.src[start:l.pos]`.
    - Gotchas: NEVER use `regexp` for `/^0+(?=\d)/`; `rawInt` contains only ASCII digits and `'_'`, so byte offset `i` equals UTF-16 column offset `bad.index`; `00.5` keeps one zero (`"0.5"`), `00e2` keeps one zero (`"0e2"`), `00i` keeps one zero (`"0"`).
    - Non-goals: `0b`/`0o`/`0x` prefixed numbers land in Task 8.
  - Test: extend `internal/lexer/numbers_test.go` — `017 -> INT:"0o17"[raw=017]`, `0_17 -> INT:"0o17"[raw=0_17]`, `00 -> INT:"0"[raw=00]`, `0_0 -> INT:"0"[raw=0_0]`, `00.5 -> FLOAT:"0.5"[raw=00.5]`, `00e2 -> FLOAT:"0e2"[raw=00e2]`, `00i -> IMAG:"0"[raw=00i]`, `08.5 -> FLOAT:"8.5"[raw=08.5]`, `09e2 -> FLOAT:"9e2"[raw=09e2]`, `017i -> IMAG:"17"[raw=017i]`, `08i -> IMAG:"8"[raw=08i]`, `.5 -> FLOAT:"0.5"[raw=.5]`, `.5i -> IMAG:"0.5"[raw=.5i]`, `.5e+1 -> FLOAT:"0.5e+1"[raw=.5e+1]`; errors: `08` (`a.go`) → `1:2` `"invalid digit '8' in octal literal"`, `0_8` → `1:3` `"invalid digit '8' in octal literal"`, `019` → `1:3` `"invalid digit '9' in octal literal"`.
  - Done when: `go test -v ./internal/lexer -run Numbers` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 8: Binary, octal, hex and hex-float numbers (`internal/lexer/numbers_prefixed.go`)
  - Files: `internal/lexer/numbers_prefixed.go`, `internal/lexer/numbers.go`, `internal/lexer/numbers_prefixed_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `math`, `math/big`, `strconv`, `github.com/seriva/gofront/internal/jscompat`).
    - JS anchors: `src/lexer/lexer.js` (`Lexer.readNumber` prefix dispatch, `Lexer._readBinaryNumber`, `_readOctalNumber`, `_readHexFrac`, `_readHexFloatExp`, `_readHexNumber`).
    - Dependency table:
      | JS helper | Existing Go symbol/signature |
      |---|---|
      | `String(float64)` | `jscompat.FormatNumber(f float64) string` (`internal/jscompat/number.go`, `01-prep/10` Task 6) |
    - Exact exported & unexported symbols in `internal/lexer/numbers_prefixed.go`:
      - `func JSNumberString(f float64) string { return jscompat.FormatNumber(f) }`
      - `readBinaryNumber(n string) (string, bool)`: consumes `b`/`B`, then `[01_]` dropping `'_'`, returns `(n, false)`.
      - `readOctalNumber(n string) (string, bool)`: consumes `o`/`O`, then `[0-7_]` dropping `'_'`, returns `(n, false)`.
      - `readHexFrac() string`: consumes `'.'`, then `[0-9a-fA-F_]` dropping `'_'`, returns `frac`.
      - `readHexNumber(n string) (string, bool)`: consumes `x`/`X`, then `[0-9a-fA-F_]` dropping `'_'`; if next byte is `'.'`, `'p'`, or `'P'`, reads optional `frac` on `'.'` and if next byte is `'p'`/`'P'` returns `l.readHexFloatExp(n, frac)`; else returns `(n, false)`.
      - `readHexFloatExp(n, frac string) (string, bool)` pseudocode:
        ```go
        l.advance() // skip p/P
        exp := ""
        if b, ok := l.peekByte(0); ok && (b == '+' || b == '-') {
            l.advance()
            exp += string(b)
        }
        for {
            if b, ok := l.peekByte(0); ok && b >= '0' && b <= '9' {
                l.advance()
                exp += string(b)
            } else {
                break
            }
        }
        var mantissa float64
        if len(n) <= 2 { // "0x" or "0X" (e.g. 0x.8p2) -> JS Number("0x") === NaN
            mantissa = math.NaN()
        } else {
            mantissa = parseHexDigitsToFloat64(n[2:])
        }
        if frac != "" && !math.IsNaN(mantissa) {
            mantissa += parseHexDigitsToFloat64(frac) / math.Pow(16, float64(len(frac)))
        }
        var expVal float64
        switch exp {
        case "":
            expVal = 0 // JS Number("") === 0
        case "+", "-":
            expVal = math.NaN() // JS Number("+") === NaN
        default:
            expVal, _ = strconv.ParseFloat(exp, 64)
        }
        return JSNumberString(mantissa * math.Pow(2, expVal)), true
        ```
        where `parseHexDigitsToFloat64(digits string) float64` parses `digits` with `bi, _ := new(big.Int).SetString(digits, 16)` and returns `f, _ := new(big.Float).SetInt(bi).Float64()` (exact IEEE-754 float64 even for >16 hex digits!).
    - Wire `if first == '0'` dispatch (`b`/`B` → `readBinaryNumber`, `o`/`O` → `readOctalNumber`, `x`/`X` → `readHexNumber`) in `numbers.go` `readNumber`.
    - Gotchas: MUST use `math.Pow(2, expVal)` (NOT `math.Ldexp`) so `0x100p-1075` underflows `2^-1075` to `0` matching JS `"0"`; MUST NOT consume `'_'` in `exp` (`0x1p_2` → `FLOAT:"1"[raw=0x1p]` + `IDENT:"_2"`); `0x1.8` without `p` consumes `.8` (so `Raw == "0x1.8"`) and returns `INT:"0x1"`; NEVER use `strconv.ParseFloat` or `strconv.ParseUint` for the hex mantissa/fraction.
    - Non-goals: no directives yet (Tasks 9–10).
  - Test: `internal/lexer/numbers_prefixed_test.go` — `0x1p-2 -> FLOAT:"0.25"`, `0x1p20 -> FLOAT:"1048576"`, `0x1p70 -> FLOAT:"1.1805916207174113e+21"`, `0x1p-30 -> FLOAT:"9.313225746154785e-10"`, `0x1.8p1 -> FLOAT:"3"`, `0x1p2i -> IMAG:"4"[raw=0x1p2i]`, `0x1p1024 -> FLOAT:"Infinity"`, `0x.8p2 -> FLOAT:"NaN"`, `0x1p -> FLOAT:"1"`, `0x1p+ -> FLOAT:"NaN"`, `0x1p- -> FLOAT:"NaN"`, `0x100p-1075 -> FLOAT:"0"`, `0x1.ffffffffffffffffp0 -> FLOAT:"2"`, `0x1p_2 -> FLOAT:"1"[raw=0x1p] | IDENT:"_2"`, `0x1.8 -> INT:"0x1"[raw=0x1.8]`, `0X1F -> INT:"0X1F"[raw=0X1F]`, `0b -> INT:"0b"`, `0o -> INT:"0o"`, `0x -> INT:"0x"`, `0b10_1 -> INT:"0b101"[raw=0b10_1]`, `0o7_7 -> INT:"0o77"[raw=0o7_7]`, `JSNumberString(-0.0) == "0"`.
  - Done when: `go test -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass

### Compiler Directives

- [ ] Task 9: `//gofront:target`, `//gofront:intrinsic`/`native` & `forwardDirectives` (`internal/lexer/directives.go`)
  - Files: `internal/lexer/directives.go`, `internal/lexer/lexer.go`, `internal/lexer/directives_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `sort`, `strings`, `unicode`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/lexer.js` (`Lexer` constructor directive fields, `Lexer.skip` `//gofront:*` matching, `Lexer.forwardDirectives`, `Lexer.tokenize` side-channel attachment).
    - Dependency table:
      | JS side channel | Existing Go struct/field (`internal/ast/directives.go`) |
      |---|---|
      | `tokens.target` | `ast.Directives.Target string` |
      | `tokens.targetDirective` | `ast.Directives.TargetDirective *ast.TargetDirective` |
      | `tokens.intrinsics` (`Map<line, name>`) | `ast.Directives.Intrinsics []ast.LineDirective` (sorted ascending by `Line`) |
      | `tokens.natives` (`Map<line, name>`) | `ast.Directives.Natives []ast.LineDirective` (sorted ascending by `Line`) |
      | `tokens.embedDirectives` | `ast.Directives.Embeds []ast.EmbedDirective` |
    - Add fields to `lexer` in `internal/lexer/lexer.go`: `target string`, `targetDirective *ast.TargetDirective`, `intrinsics map[int]string`, `natives map[int]string`, `embedDirectives []ast.EmbedDirective` (initialized in `newLexer`). In `skip()`, after reading a `//` line comment `comment := l.src[start:l.pos]`, call `l.onLineComment(comment, line, col, start)`. In `Tokenize`, return `(l.tokens, l.buildDirectives(), nil)`.
    - Exact unexported helpers in `internal/lexer/directives.go`:
      - `func isJSWhitespaceRune(r rune) bool { return (unicode.IsSpace(r) && r != 0x0085) || r == '\ufeff' }` (matches ECMAScript `/^\s$/` across all 1,114,112 code points in Go 1.26: `unicode.IsSpace` includes U+0085 NEL [not JS `\s`] and excludes U+FEFF BOM [is JS `\s`]; also consumed by Task 10 and `02-frontend/05` Tasks 5, 7, 8).
      - `func trimJSWhitespace(s string) string { return strings.TrimFunc(s, isJSWhitespaceRune) }`
      - `func trimLeftJSWhitespace(s string) string { return strings.TrimLeftFunc(s, isJSWhitespaceRune) }`
      - `func trimRightJSWhitespace(s string) string { return strings.TrimRightFunc(s, isJSWhitespaceRune) }`
      - `isHorizontalSpace(s string) bool`: returns true iff every byte in `s` is `' '` or `'\t'` (NOT `'\r'`, matching JS `/^[ \t]*$/`).
      - `atLineStart(start int) bool`: `lineStart := strings.LastIndexByte(l.src[:start], '\n') + 1; return isHorizontalSpace(l.src[lineStart:start])`.
      - `directiveArg(comment, prefix string) (string, bool)`: checks `strings.HasPrefix(comment, prefix)`, requires at least one JS whitespace char (`isJSWhitespaceRune(r)`), skips whitespace, reads run of non-whitespace runes as the arg (matching JS `/^\/\/gofront:<kind>\s+(\S+)/`).
      - `forwardDirectives(line, start int)`: if `!l.atLineStart(start)` return; for each of `l.intrinsics` and `l.natives`, if `v, ok := m[line-1]; ok { m[line] = v }`.
      - `onLineComment(comment string, line, col, start int)`: checks `//gofront:intrinsic` and `//gofront:native` (recording into `l.intrinsics`/`l.natives` at `line`); if neither matched, calls `l.forwardDirectives(line, start)`; checks `//gofront:target` (setting `l.target = val` and `l.targetDirective = &ast.TargetDirective{Value: val, Pos: token.Pos{File: l.filename, Line: line, Col: col}, BeforePackage: len(l.tokens) == 0}`). (Task 10 adds `l.parseEmbedDirective(comment, line, col, start)` at the start of `onLineComment`.)
      - `buildDirectives() *ast.Directives`: converts `l.intrinsics` and `l.natives` maps into `[]ast.LineDirective` sorted ascending by `Line` (deterministic!), and uses non-nil slices (`[]ast.LineDirective{}`, `[]ast.EmbedDirective{}`).
    - Gotchas: `l.intrinsics` and `l.natives` MUST be sorted by `Line` in `buildDirectives()` (never raw Go map iteration order); last `//gofront:target` wins without validation; `BeforePackage` is `len(l.tokens) == 0`; `forwardDirectives` runs even on `//gofront:target` or `//go:embed` comments when at line start (`[ \t]*` only, never `\r`).
    - Non-goals: `//go:embed` parsing lands in Task 10.
  - Test: `internal/lexer/directives_test.go` — `isJSWhitespaceRune` on `'\u0085'` (`false`), `'\ufeff'` (`true`), `'\u00a0'` (`true`), `'\u2028'` (`true`), `'\u2029'` (`true`); multiple `//gofront:target` (last wins, unvalidated value `"bogus"` kept); `BeforePackage` true before `package` and false after `package p`; `//gofront:intrinsic foo` followed by `// doc` → `Intrinsics` has `[{Line:1, Name:"foo"}, {Line:2, Name:"foo"}]`, `IntrinsicAt(2) -> ("foo", true)`; same for `//gofront:native`; trailing inline `x := 1 // doc` does NOT forward; `\r// doc` does NOT forward.
  - Done when: `go test -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 10: `//go:embed` directives & RE2-free `unquoteGoString` (`internal/lexer/directives_embed.go`)
  - Files: `internal/lexer/directives_embed.go`, `internal/lexer/directives.go`, `internal/lexer/directives_test.go`
  - Spec:
    - Package `lexer` (layer 7; imports `fmt`, `strings`, `unicode/utf8`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/lexer.js` (`parseEmbedPatterns`, `GO_STRING_PIECE`, `goStringPieceBytes`, `unquoteGoString`, `embedArguments`, `Lexer.skip` `//go:embed` branch).
    - Exact unexported helpers in `internal/lexer/directives_embed.go`:
      - `isEmbedComment(comment string) bool`: `strings.HasPrefix(comment, "//go:embed")` and (`len(comment) == 10` or first rune of `comment[10:]` satisfies `isJSWhitespaceRune`).
      - `parseEmbedDirective(comment string, line, col, start int)`: if `!isEmbedComment(comment)` return; `atStart := l.atLineStart(start)`; if `!atStart` appends `ast.EmbedDirective{Pos: ..., Patterns: []string{}, Error: "misplaced compiler directive", TokIndex: -1}`, else calls `patterns, errMsg := embedArguments(comment)` and appends `ast.EmbedDirective{Pos: ..., Patterns: patterns, Error: errMsg, TokIndex: len(l.tokens)}`.
      - `embedArguments(comment string) ([]string, string)`: trims `comment[len("//go:embed"):]` using JS whitespace; if empty returns `[]string{}, "usage: //go:embed pattern..."`; else calls `parseEmbedPatterns(args)`.
      - `parseEmbedPatterns(args string) ([]string, string)`: exact port of JS `parseEmbedPatterns` (always returns non-nil `patterns := []string{}`, preserving already-parsed patterns when a later token errors!): handles back-quoted `` `...` `` (rejecting unterminated `` `... `` with `"invalid quoted string in //go:embed"`), double-quoted `"..."` (scanning past `\"` / `\\` pairs, rejecting unterminated `"..."` with `"invalid quoted string in //go:embed"`, calling `unquoteGoString(quoted)` rejecting invalid escapes with `"invalid quoted string in //go:embed: " + quoted`), and bare patterns (up to next JS whitespace). After any pattern, if `rest != ""` and first rune is not JS whitespace, returns `patterns, "invalid quoted string in //go:embed: " + rest`.
      - RE2-free `unquoteGoString(quoted string) (string, bool)` pseudocode (replacing `/gy` `GO_STRING_PIECE`):
        ```go
        body := quoted[1 : len(quoted)-1]
        buf := make([]byte, 0, len(body))
        for i := 0; i < len(body); {
            if body[i] != '\\' {
                buf = append(buf, body[i])
                i++
                continue
            }
            i++ // consume '\'
            if i >= len(body) {
                return "", false
            }
            esc, size := utf8.DecodeRuneInString(body[i:])
            switch {
            case esc == 'x':
                v, ok := parseHexN(body, i+1, 2)
                if !ok { return "", false }
                buf = append(buf, byte(v))
                i += 3
            case esc == 'u' || esc == 'U':
                n := 4
                if esc == 'U' { n = 8 }
                v, ok := parseHexN(body, i+1, n)
                if !ok || v > 0x10ffff || (v >= 0xd800 && v < 0xe000) { return "", false }
                buf = utf8.AppendRune(buf, rune(v))
                i += 1 + n
            case esc >= '0' && esc <= '7':
                if i+3 > len(body) { return "", false }
                v, ok := parseOctal3(body[i : i+3])
                if !ok || v > 255 { return "", false }
                buf = append(buf, byte(v))
                i += 3
            case esc == '"':
                buf = append(buf, '"')
                i++
            default:
                v, ok := simpleEscapes[esc]
                if !ok { return "", false }
                buf = append(buf, byte(v))
                i += size
            }
        }
        return string(buf), true
        ```
    - Wire `l.parseEmbedDirective(comment, line, col, start)` at the top of `onLineComment` in `internal/lexer/directives.go`.
    - Gotchas: `Patterns` MUST always be non-nil `[]string{}` (never `nil`); `unquoteGoString` stores raw bytes for `\xNN` and octal escapes so `ast.MarshalDirectivesJSON` emits `\udcXX` matching JS `decodeRawBytes`; NEVER use `regexp` for `GO_STRING_PIECE` (dropping `/y` would silently skip invalid escapes instead of returning `false`).
    - Non-goals: attaching embeds to `VarSpec` belongs to `02-frontend/08` (`internal/parser`).
  - Test: extend `internal/lexer/directives_test.go` — `//go:embed a.txt "b\x20c" ` + "`d e`" → `Patterns: ["a.txt", "b c", "d e"]`, `Error: ""`, exact `TokIndex`; `//go:embed` → `Patterns: []string{}` (non-nil!), `Error: "usage: //go:embed pattern..."`; misplaced after `x := 1 `, `/* c */ `, `\r` → `TokIndex: -1`, `Error: "misplaced compiler directive"`, `Patterns: []string{}`; partial patterns before error `//go:embed "ok" "bad\q"` → `Patterns: ["ok"]`, `Error: "invalid quoted string in //go:embed: \"bad\\q\""`; `//go:embed "a"b` → `Error: "invalid quoted string in //go:embed: b"`; `//go:embed "\xff"` stores raw `"\xff"` and `ast.MarshalDirectivesJSON` emits `"\\udcff"`; invalid `\x1`, `\400`, `\uD800`, unterminated `"abc`, and unterminated `` `abc `` all rejected.
  - Done when: `go test -race -v ./internal/lexer` and `go vet . ./cmd/... ./internal/...` pass

### Daemon RPC & Go Corpus Parity

- [ ] Task 11: `"tokenize"` daemon RPC (`isTempl: false`) (`internal/daemon/handlers.go`)
  - Files: `internal/daemon/handlers.go`, `internal/daemon/handlers_test.go`
  - Spec:
    - Package `daemon` (layer 1; imports `encoding/json`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/lexer`, `github.com/seriva/gofront/internal/token` — all downward imports).
    - Dependency table:
      | Component | Existing Go symbol/signature |
      |---|---|
      | Daemon server / errors | `Server.Register`, `RegisterBaseline`, `RPCError`, `Diagnostic`, `ErrKindUsage`, `ErrKindCompile`, `ErrKindInternal` (`internal/daemon/{protocol,server,handlers}.go`, `01-prep/10`) |
      | Go lexer | `lexer.Tokenize(src, filename string) ([]token.Token, *ast.Directives, *lexer.LexError)` (Task 2) |
      | Parity JSON | `token.MarshalParityJSON`, `ast.MarshalDirectivesJSON` (`02-frontend/01`) |
    - Exact request/response structs and registration in `RegisterBaseline(s, opts)`:
      ```go
      type tokenizeParams struct {
          Source   string `json:"source"`
          Filename string `json:"filename"`
          IsTempl  bool   `json:"isTempl"`
      }
      type tokenizeResult struct {
          Tokens     json.RawMessage `json:"tokens"`
          Directives json.RawMessage `json:"directives"`
      }
      ```
      - Invalid JSON params → `&RPCError{Kind: ErrKindUsage, Message: "invalid tokenize params: " + err.Error()}`.
      - `p.IsTempl == true` → `&RPCError{Kind: ErrKindUsage, Message: "templ lexing not yet wired"}` (wired by `05-templ-lexer-plan.md` Task 12).
      - `toks, dirs, lexErr := lexer.Tokenize(p.Source, p.Filename)`:
        - If `lexErr != nil`: return `nil, &RPCError{Kind: ErrKindCompile, Message: lexErr.Text, Diagnostics: []Diagnostic{{File: lexErr.File, Line: lexErr.Line, Col: lexErr.Col, Message: lexErr.Message}}}`.
        - Else marshal `tokJSON, err := token.MarshalParityJSON(toks)` and `dirJSON, err := ast.MarshalDirectivesJSON(dirs)` (marshal error → `ErrKindInternal`), returning `tokenizeResult{Tokens: tokJSON, Directives: dirJSON}, nil`.
    - Gotchas: `RPCError.Message` MUST be `lexErr.Text` (full JS `Error.message` with `"Lex error at ..."` + context line) while `Diagnostics[0].Message` MUST be `lexErr.Message` (bare message); `json.RawMessage` embeds `token.MarshalParityJSON`'s pre-serialized JSON directly and preserves `\udcXX` escapes (preventing `encoding/json` from corrupting raw invalid UTF-8 bytes into `\ufffd`), while Go's outer `json.Marshal` in `internal/daemon/server.go` still HTML-escapes `<`/`>`/`&` to `\u003c`/`\u003e`/`\u0026` on the NDJSON wire (which Node's `JSON.parse` decodes back to `<`/`>`/`&` identically).
    - Non-goals: `isTempl: true` (`05-templ-lexer-plan.md` Task 12); JS corpus parity test (Task 12).
  - Test: `internal/daemon/handlers_test.go` — `"tokenize"` on `"package main\nfunc f() { _ = \"\\xff\" < \"a\" }\n"`: verify `token.MarshalParityJSON` (or the handler's returned `tokenizeResult.Tokens` raw bytes) contains literal `"<"` and `"\\udcff"`, and through `s.Serve` verify raw NDJSON wire bytes preserve `"\\udcff"` while unmarshaling `result.tokens` yields decoded `"<"` (never assert raw literal `"<"` on `s.Serve` wire output); malformed JSON params → `ErrKindUsage`; `isTempl: true` → `ErrKindUsage`; lex error `"08"` with `filename: "a.go"` → `ErrKindCompile` with `Message == "Lex error at a.go:1:2: invalid digit '8' in octal literal\n  1 | 08"` and `Diagnostics[0] == {File: "a.go", Line: 1, Col: 2, Message: "invalid digit '8' in octal literal"}`; `-count=5` deterministic.
  - Done when: `go test -race -count=5 ./internal/daemon` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 12 *(Frontier)*: Go-lexer corpus & edge-case parity section in `test/unit/compiler/go-lexer-parity.test.js`
  - Files: `test/unit/compiler/go-lexer-parity.test.js` (plus any root-cause fixes in `internal/lexer/` surfaced by parity diffs)
  - Spec:
    - Model tier: **Frontier** (integration & corpus parity debugging across all 108 repo `.go` files + edge-case table; any unexpected Go-vs-JS diff is diagnosed and fixed at its root in `internal/lexer` within this task if needed).
    - Extend `test/unit/compiler/go-lexer-parity.test.js` (created in `02-frontend/03` Task 15) using `section`, `test`, `assert`, `assertEqual` from `../helpers.js`, `callGoSync` from `../go-bridge.js`, and `Lexer` from `../../../src/lexer/lexer.js`.
    - JS serializer `serializeJsLex(source, filename)`:
      - Calls `new Lexer(source, filename || null).tokenize()`.
      - Maps each token to `{ type: t.type, value: t.value, line: t.line, col: t.col, ...(t.rune ? { rune: true } : {}), ...(t.raw !== undefined ? { raw: t.raw } : {}) }`.
      - Maps directives to `{ target: toks.target, targetDirective: toks.targetDirective, intrinsics: [...toks.intrinsics].sort((a, b) => a[0] - b[0]), natives: [...toks.natives].sort((a, b) => a[0] - b[0]), embedDirectives: toks.embedDirectives }`.
      - Returns `{ ok: true, tokens, directives }`, or on catch `{ ok: false, message: err.message, line: err.line, col: err.col }`.
    - Comparator `assertGoLexParity(source, filename = "")`:
      - Compares `serializeJsLex(source, filename)` against `callGoSync("tokenize", { source, filename, isTempl: false })`.
      - On success: asserts both succeeded and `JSON.stringify(goRes.tokens) === JSON.stringify(jsRes.tokens)` and `JSON.stringify(goRes.directives) === JSON.stringify(jsRes.directives)`.
      - On error: asserts both failed, `goErr.kind === "CompileError"`, `goErr.message === jsRes.message`, and `goErr.diagnostics[0].line === jsRes.line && goErr.diagnostics[0].col === jsRes.col`.
    - Test groups (asserting per-group count > 0!):
      1. All `stdlib/**/*.go` files (68 files, walking disk via `readdirSync`).
      2. All `example/**/*.go` files (40 files).
      3. `.go` edge-case table covering every bullet in *Approach §3 Edge Cases & Error Handling* (astral ident & string, astral rune `'😀'`, `\r\n` CRLF & raw string `\r`, ASI incl. `await\nx`, invalid UTF-8 byte escapes `"\xff"`/`"\xc3"`/`"\xe9\x80"` & valid `"\xc3\xa9"`, all hex floats incl. `0x1p-2`/`0x1p20`/`0x1p70`/`0x1p1024`/`0x.8p2`/`0x1p`/`0x1p+`/`0x100p-1075`/`0x1.ffffffffffffffffp0`/`0x1.8`/`0x1p_2`/`0x`/`0b`/`0o`, canonical decimals `017`/`0_17`/`00`/`00.5`/`00e2`/`00i`/`08.5`/`09e2`/`017i`/`08i`/`.5`/`.5i`/`1.`/`1.i`/`1.e3`/`1.π`/`1..`, Unicode-15 `π`/`日本`, directives incl. target/intrinsic/native forwarding/misplaced/bare/partial-error/invalid-escape embeds, and all lex error cases with both named and empty `filename`).
    - Gotchas: Biome format (`tabs`, double quotes); do NOT close the Go bridge manually inside a test.
    - Non-goals: `.templ` parity (`isTempl: true`) lands in `05-templ-lexer-plan.md` Task 13.
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` — zero diffs across all 68 `stdlib/**/*.go` + 40 `example/**/*.go` + edge-case table, with per-group count assertions (`stdlibFiles.length === 68`, `exampleFiles.length === 40`, `edgeCases.length > 0`).
  - Done when: `node test/unit/run.js compiler/go-lexer-parity.test.js`, `go test -race -count=5 ./internal/lexer/... ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
