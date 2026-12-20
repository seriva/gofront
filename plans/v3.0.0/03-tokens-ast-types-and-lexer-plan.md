# Tokens, AST, Types, Stdlib Tables & Lexer in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-go-foundation-and-harness-plan.md](02-go-foundation-and-harness-plan.md) (Go module, layer guard, daemon, `callGoSync` bridge, divergence allowlist). Prerequisite for [04-parser-dts-and-resolver-plan.md](04-parser-dts-and-resolver-plan.md). Starts only after v2.3.0 lands (Plan 02 *Port freeze*): it ports the JS lexer as [06-hardening-2-plan.md](../v2.3.0/06-hardening-2-plan.md) leaves it. Ports ~5,000 JS LOC: `src/lexer/` (3 files, 2,149L), `src/typechecker/types.js` lines 1–1445 (`Scope`/`PackageScope` at 1446–1670 go to Plan 05 Task 2.1), and `src/typechecker/stdlib/` (5 files, 1,530L), plus the immutable `internal/ast` for all 64 parser node kinds. `/bs-plan review` 2026-12-20: every claim re-probed on `main` `ff333997`; re-phased to the 150–400 LOC/phase contract; user decisions 2026-12-20: re-phase in place; `Directives` mirrors the JS lexer exactly (no `BuildTags`/`Comments`); the Go templ lexer reproduces the JS fragment-relative error position (JS bug logged in `plans/follow-ups.md`).  
**Release note:** None: internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by Plan 17).  

---

## Goal

Build the leaf data layer (`internal/token`, `internal/ast`, `internal/types`, `internal/types/stdlib`) and both lexers (`internal/lexer`) in Go, with zero AST mutation and exact token, directive, column and lex-error parity against `src/lexer/`, and entry-for-entry parity of the built-in tables against `src/typechecker/types.js` and `src/typechecker/stdlib/`.

`internal/types` and `internal/types/stdlib` live here (ahead of the checker in Plans 05–06) because `internal/dts` and `internal/resolver` in Plan 04 consume them. They are pure data and pure functions: scope registration (`Scope`, `define`, `defineLazy`) is Plan 05's.

**Done means:**
- `go test -race -count=5 ./internal/token/... ./internal/ast/... ./internal/types/... ./internal/lexer/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` reports zero diffs between the Go `tokenize` RPC and JS `Lexer`/`TemplLexer` (tokens as `{type, value, line, col, rune?, raw?}`, directives, lex-error message and position) across all 68 `stdlib/**/*.go` files, every `.go` (39) and `.templ` (2) file in `example/`, and the test's own case table covering every *Edge Cases* bullet below, with a per-source-group input count > 0.
- The same test reports zero diffs between the Go `stdlibTables` RPC and the JS tables: `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `NATIVES`, `FMT_PRINT_FUNCS`, the browser/ES/reserved global sets, `JS_BUILTIN_CLASSES`, `EXCLUDED_STDLIB_PACKAGES`/`MEMBERS`, `SHARED_KINDS`, `universeTypeNames()`, and `(name, kind, typeStr(type))` of every global `setupGlobals` defines.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | One port per JS mechanism, behaviour-identical: token kinds + UTF-16 `Pos`; the JS lexer's directive side channels as one `ast.Directives`; immutable AST structs for every parser kind + deterministic parity JSON; the JS type model (one Go struct per JS type `kind`) with its predicates, printing, identity and promotion; built-in tables as ordered data; Go lexer (ASI, literals, canonical numbers, directives); `TemplLexer` (HTML, gaps, control flow, raw `<script>`/`<style>`, CSS); daemon `tokenize` + `stdlibTables` RPCs | `internal/token`, `internal/ast`, `internal/types`, `internal/types/stdlib`, `internal/lexer`, `internal/daemon/handlers.go`, `scripts/check-go-layers.js` (two allowlist pairs), `test/unit/compiler/go-lexer-parity.test.js` | |
| **In scope: core** | v2.3.0 canonical numeric literal text as JS has it once 06-hardening-2 Task 1.1 lands | `017`→`0o17`, `0_17`→`0o17`, `00`→`0`, `08.5`→`8.5`, `09e2`→`9e2`, `017i`→`17i`, `08`/`0_8` → `invalid digit '8' in octal literal`, `raw` kept as JS keeps it | |
| **In scope: core** | JS quirks reproduced exactly so parity holds; real JS bugs among them are logged in `plans/follow-ups.md`, never fixed only in Go | Astral rune literal advances `Col` by 1; Go-fragment lex errors in `.templ` keep fragment-relative positions; `TEMPL_KW`/`CSS_KW` stamped after the keyword | |
| **Excluded: runtime / platform** | Using `go/token`, `go/scanner`, or `go/ast` | Custom types keep `async`/`await`, `.templ`, `css`, `//gofront:*`, UTF-16 columns | Go's scanner counts bytes and rejects GoFront extensions |
| **Excluded: deferred** | Scope objects and checker-owned mutable side tables in `types.js` | `Scope`, `PackageScope` (`src/typechecker/types.js:1446-1670`); `declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf` WeakMaps (`:1347-1378`); `compositeLitIndices`/`compositeLitMaxIndex` (`:571-592`, read the checker-written `_index` on AST nodes) | Plan 05 (`Scope`, universe registration, `Info` side-table); `internal/types` must not import `internal/ast` |
| **Excluded: deferred** | Kinds created after parsing | `EmbedData` (`src/lower/globals.js:63`), `RangeValue` (`src/typechecker/statements.js:54`), `GlobalZeroInit`, `NilCheckStmt`, `Signature`, `TemplMount` (backends) | Owned by the checker/lowering/backend plans that create them (Plans 06, 07, 09–13) |
| **Excluded: deferred** | Parsing and type-checking | `internal/parser`, `internal/dts`, `internal/resolver`, `internal/checker` | Plans 04–06 |
| **Excluded: deferred** | Collecting `//go:build` lines or comment groups in the lexer | — | JS lexer has neither (it drops comments; v2.3.0 `Example` support reads `// Output:` from source text). User decision 2026-12-20 |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20). Probes: `node <scratch>/lexprobe.mjs` (calls `new Lexer(src, "p.go").tokenize()` and prints `type:value@line:col`, `[rune]`, `[raw=…]`, the side-channel fields, or the thrown error); `templprobe.mjs` (same for `TemplLexer`); `kinds.mjs` (parses all 575 tracked `stdlib/`, `example/`, `test/unit/fixtures/` `.go`/`.templ` files and collects node kinds); Go probes with `/usr/local/go/bin/go run` (go1.26.0).

### Sizes & layout
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Source sizes | `src/lexer/tokens.js` 108L, `lexer.js` 863L, `templ-lexer.js` 1,178L; `src/typechecker/types.js` 1,670L (1,445L ported here); `src/typechecker/stdlib/` `excluded.js` 904L (≈650L member-reason data `:160-816`), `web.js` 367L, `simd.js` 140L, `shared.js` 65L, `index.js` 54L | `wc -l src/lexer/*.js src/typechecker/types.js src/typechecker/stdlib/*.js` |
| Parity corpus | 68 `stdlib/**/*.go` (0 `_test.go`), 39 `.go` + 2 `.templ` in `example/` | `find stdlib -name '*.go' \| wc -l`; same for `example/` (excluding `node_modules`) |
| Layer guard | Plan 02 rule 2 rejects same-layer edges unless allowlisted. `internal/ast`→`internal/token` and `internal/types/stdlib`→`internal/types` are both layer-8→layer-8 edges, so they need allowlist pairs (as Plan 04 adds `internal/resolver`→`internal/dts`). `internal/lexer` (7)→`token`/`ast` (8) and `internal/daemon` (1)→`lexer` are downward | Plan 02 *C. Go Architecture Layer Guard* rule 2 |

### Root `token-shape`: what a JS token carries
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Fields | `Token{type, value, line, col}` (`src/lexer/tokens.js:98-108`); rune literals are `INT` tokens with `value` = decimal code point and `rune: true` (`src/lexer/lexer.js:730-733`), read by `src/parser/expressions.js:466`. No `raw`/offset at baseline | probe `x := 'a'` → `INT:"97"@1:6[rune]` |
| Kind strings | `T.*` values are the JS token `type` strings (`"func"`, `"+"`, `"IDENT"`, `"EOF"`). A Go `Kind uint16` marshals as a number (`{"type":3}`), so parity needs `MarshalText` | `src/lexer/tokens.js:5-95`; Go probe `json.Marshal(struct{Kind Kind})` |
| Templ values | `value` is polymorphic: `HTML_OPEN`/`HTML_SELF` → `{tag, attrs}` with attr kinds `static` (name, value), `expr`/`cond-bool` (name, tokens), `bool` (name), `ref` (value, **no name**); `TEMPL_EXPR`/`COMP`/`IF`/`FOR`/`SWITCH`/`CASE` → Go token arrays; `TEMPL_ELSE`/`TEMPL_DEFAULT` → `null`; `TEMPL_CHILDREN` → slot name. `VOID_ELEMENTS` has 14 tags, `TT` 17 kinds | `src/lexer/templ-lexer.js:22-56,200-202,604-684`; templprobe `<div class="a" ref="el" hidden on?={x} id={x}>` |
| Strings | `\xNN`/octal runs decode via `decodeRawBytes`: invalid bytes become lone surrogates U+DC00+byte. `"\xff"` → JS value `"\udcff"`; Go `json.Marshal("\xff")` → `"\ufffd"`, so the parity JSON must re-encode invalid bytes as `\udcXX`. Corpus hits are only in comments (`stdlib/encoding/base64/base64.go:69`, `stdlib/strconv/quote.go:194`), so the case table must cover them | `src/lexer/lexer.js:116-137,385-395`; probe `s := "\xff"`; Go probe |

### Root `positions`: UTF-16 columns and line handling
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Columns | `advance()` adds 1 per UTF-16 code unit; `readIdent` adds `pos - start` (`src/lexer/lexer.js:247-256,688`). Control: `s := "😀" + z` → `+`@1:11 (😀 = 2 units) | probe |
| Astral rune quirk | `readRuneLiteral` advances `col` once for an astral rune and skips the low surrogate without counting it (`src/lexer/lexer.js:481-483`): `x := '😀'` → `;`@1:9 (UTF-16 would be 1:10). Reproduced in Go; logged as a follow-up | probe |
| CR | `\r` is plain whitespace that advances `col` (`src/lexer/lexer.js:275`); there is no CRLF normalization: `a\r\nb` → `;`@1:3. Raw strings keep `\r` (`` `a\r\nb` `` → value `"a\r\nb"`), unlike Go's spec | probes |
| ASI | `SEMI_TRIGGERS` = IDENT, INT, FLOAT, IMAG, STRING, `)`, `}`, `]`, `++`, `--`, `break`, `continue`, `return`, `fallthrough`; **not** `await` (`await\nx` → no `;` after `await`). A final `;` is added before EOF when the last token triggers | `src/lexer/lexer.js:11-26,694-697,761`; probe |
| Unicode | Identifiers use `\p{L}`/`\p{Nd}` (`src/lexer/lexer.js:83-87`) on Node v25.2.0 (Unicode 16.0); Go 1.26 `unicode.Version` is 15.0.0 | `node -e 'process.versions.unicode'`; Go probe |
| Templ positions | `_goTokens` re-lexes each Go fragment and shifts only first-line tokens' `col` and every token's `line` (`src/lexer/templ-lexer.js:881-894`); lex errors from the fragment are **not** shifted: `<p>{ "abc }</p>` on line 4 → `Lex error at p.templ:1:11` (want 4:8). Reproduced in Go; logged as a follow-up. `TEMPL_KW` is stamped after the keyword (`templ` at 3:1 → token @3:6) | templprobe |

### Root `numbers`: numeric literal text
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Baseline | No canonicalization yet: `017` → `INT:"017"`, `08` accepted. Arrives with v2.3.0 06-hardening-2 Task 1.1 (`bs plan state` → `open 1 0/26`); Phase 12 ports `readNumber` as that task leaves it, including which tokens carry `raw` | probes; `plans/v2.3.0/06-hardening-2-plan.md` R7 |
| Hex floats | `value` is JS `String(mantissa * 2 ** exp)`: `0x1p-2` → `"0.25"`, `0x1p70` → `"1.1805916207174113e+21"`, `0x1p-30` → `"9.313225746154785e-10"`. Go `strconv.FormatFloat(f, 'g', -1, 64)` gives `1.048576e+06` for 2^20 (JS `1048576`) and `1e-07` for 1e-7 (JS `1e-7`), so Go needs a JS `Number#toString` formatter | `src/lexer/lexer.js:539-563`; probes; Go probe |
| Other forms | Prefix case kept (`0X1F`), `_` dropped, `0b` alone → `INT:"0b"`, `1e400` kept as text, `.5i` → `IMAG:"0.5"`, `1.` → `"1.0"` | `src/lexer/lexer.js:499-640`; probes |

### Root `directives`: the lexer's side channels
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Shape | The token array carries `target` (last `//gofront:target` wins, unvalidated), `targetDirective {value, line, col, beforePackage}`, `intrinsics`/`natives` (`Map` line → name; a doc comment right below copies the entry down via `forwardDirectives`), `embedDirectives [{line, col, patterns, error?, _tok}]` (`_tok` = token count at the comment, `-1` when misplaced) | `src/lexer/lexer.js:226-239,280-318,398-408,763-767`; probe output `{"value":"wasm","line":1,"col":1,"beforePackage":true}`, intrinsics `[[3,"foo"],[4,"foo"]]`, embeds `{"line":8,"col":9,"patterns":[],"error":"misplaced compiler directive","_tok":-1}`, `{"error":"usage: //go:embed pattern...","_tok":16}` |
| Consumers | Parser reads all five (`src/parser/index.js:141-146`, `src/parser/declarations.js:48,72-75,355`); checker reads `beforePackage` and `col` (`src/typechecker/index.js:913-924`); `src/link/stdlib.js:89` reads `target`. Plan 04 already expects exactly this set | grep; Plan 04 *Directive inputs* row |
| Not collected | Nothing in `src/` handles `//go:build` or keeps comment groups | `grep -rn 'go:build' src` → empty |
| Templ | `TemplLexer` tokens carry no side channels (`target`/`intrinsics` undefined) | templprobe |

### Root `lex-errors`
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Go lexer | Throws on the first error; no tokens are returned. Message `Lex error at <file>:<line>:<col>: <msg>\n  <line> \| <source line>` (no file → `<line>:<col>`) | `src/lexer/lexer.js:88-103`; probes: `x := "abc` → `Unterminated string` @1:6, `x := @` → `Unexpected character: '@'` @1:7, `/* open` → `Unterminated block comment` @1:1 |
| Templ lexer | Own errors throw `Error("<file>:<line>:<col>: <msg>")` with no context line (default file `<templ>`); fragment errors are the Go lexer's `LexError` | `src/lexer/templ-lexer.js:205,259-261` |
| Unclosed tags | `<p` or `<div>` at EOF is not a lex error (tokens up to `HTML_OPEN`, then `EOF`) | templprobe |

### Root `ast-kinds`
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Kinds | 64 parser node kinds: 62 literal `kind: "…"` in `src/parser/` + `CssDecl`/`TemplDecl` via `_parseDecl` (`src/parser/templ.js:169-191`). The previous "73" was wrong. The 7 lowercase kinds in `src/parser/type-param-split.js` are scanner states, not nodes | `grep -rhoE 'kind: *"[A-Z][A-Za-z]+"' src/parser \| sort -u`; `kinds.mjs` (573 files parsed) |
| Parser `_` fields | The parser itself sets `_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_parenNode`, `_bodyless`, `_namedReturns`, `_assignNode`, `_targetDirective`, `_embedDirectives`, `_filename`, `_source`: these are parse output, not later mutation | `grep -rhoE '\b_[a-zA-Z]+\b *[:=]' src/parser` |

### Root `type-model`
| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Kinds | JS types are objects keyed by `kind`: `basic`, `untyped`, `named`, `pointer`, `slice`, `array`, `map`, `struct`, `interface` (unions are `interface.unionConstraint`, plus `_typeSetEmbeds`, `_comparable`), `func` (`params`, `returns`, `variadic`, `async`), `tuple`, `typeParam`, `promise`, `simd`, `shared`, `namespace`, `generic` (the last two printed by `typeStr`). No alias, union, package, host-object or dynamic-any kind: aliases are resolved, a `basic` may carry an `alias` display name | `grep -rhoE 'kind: *"[a-z]…"' src/typechecker`; `typeStr` cases (`src/typechecker/types.js:875-930`); `:879` |
| Singletons | `BYTE = UINT8` and `RUNE = INT32` are the same objects (`src/typechecker/types.js:419,424`); `uintptr` is unexported; `DECLARED_ANY`/`TAINTED_ANY` are flagged `any` variants; `ERROR` is an interface singleton; untyped nil is `NIL` (`basic`), not an untyped kind; `UNTYPED_RUNE` is `untyped` int with `rune: true` | `src/typechecker/types.js:412-457` |
| Surface | `types.js` exports 106 symbols; the previous contract pinned 11. Host/registry tables (`BROWSER_GLOBALS` … `NATIVES`, `:53-405`) live in `types.js`, not `stdlib/` | `grep -nE '^export' src/typechecker/types.js` |
| Errors | `TypeCheckError` message `Type error[ in <file>][ at line L:C]: <msg>[\n  <hint>][\n  L \| <line>\n     ^]` (`src/typechecker/types.js:15-44`); `UnsupportedError` carries only a message (`:46-52`) | read |
| Stdlib setup | `setupGlobals`/`setupSharedGlobals`/`setupSimdGlobals`/`setupWebGlobals` mutate a `Scope` (`define`, `defineLazy`, `defineBuiltin`) and a type-name `Map` (`src/typechecker/stdlib/index.js:24-53`); `Scope` is Plan 05's, so Go ports them as ordered definitions | read |
| Intrinsics | `INTRINSICS` has 22 entries incl. `os_write` (`src/typechecker/types.js:244-331,257`); `testing_capture_begin`/`end` arrive with v2.3.0 06-hardening-2 (`plans/v2.3.0/06-hardening-2-plan.md:233`) | grep |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/token`
```go
package token

// Pos: Line and Col (1-based UTF-16 code units, src/lexer/lexer.js:688) are
// compared by parity; File and Offset (0-based UTF-8 byte offset) are Go-only.
type Pos struct {
	File   string
	Line   int
	Col    int
	Offset int
}

func UTF16Len(r rune) int // 1 or 2

type Kind uint16 // every T.* (src/lexer/tokens.js) and TT.* (src/lexer/templ-lexer.js:39-56) value
func (k Kind) String() string              // the exact JS type string ("func", "+", "HTML_OPEN", "EOF")
func (k Kind) MarshalText() ([]byte, error) // String(), so JSON carries the JS string

type ValueKind uint8
const (
	ValueText    ValueKind = iota // Value holds the JS string value
	ValueTokens                   // Sub holds the JS token array (TEMPL_EXPR/COMP/IF/FOR/SWITCH/CASE)
	ValueElement                  // Elem holds the JS {tag, attrs} (HTML_OPEN/HTML_SELF)
	ValueNull                     // JS value null (TEMPL_ELSE/TEMPL_DEFAULT)
)

type Token struct {
	Kind      Kind
	Value     string // STRING: decoded Go bytes; numbers: canonical text; rune literal: decimal code point
	Raw       string // set exactly where the JS token has `raw` (v2.3.0 numeric literals)
	Rune      bool   // JS `rune: true`
	Pos       Pos
	ValueKind ValueKind
	Sub       []Token
	Elem      *Element
}
type Element struct { Tag string; Attrs []Attr }
type Attr struct {
	Kind   string  // "static" | "expr" | "cond-bool" | "bool" | "ref"
	Name   string  // empty for "ref"
	Value  string  // "static", "ref"
	Tokens []Token // "expr", "cond-bool"
}

func LookupIdent(s string) Kind      // keyword kind or IDENT (the KEYWORDS set, src/lexer/lexer.js:29-57)
func IsVoidElement(tag string) bool  // the 14 VOID_ELEMENTS

// JS-shaped tokens: {"type","value","line","col"} plus "rune":true / "raw" when
// set; value is a string, token array, {tag, attrs} object or null per ValueKind.
// STRING values re-encode each byte of an invalid UTF-8 sequence as \udcXX
// (U+DC00+byte), matching decodeRawBytes.
func MarshalParityJSON(toks []Token) ([]byte, error)
```

#### B. `internal/ast`
Immutable after parsing. Every field the JS **parser** sets, including its `_`-prefixed ones (`_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_parenNode`, `_bodyless`, `_namedReturns`, `_assignNode`), is an ordinary struct field set once by the parser. Fields later stages write onto JS nodes (`_type`, `_index`, …) are never AST fields: Plan 05's `Info` side-table holds them.
```go
package ast

type Node interface {
	Pos() token.Pos
	End() token.Pos
	Kind() string // the JS discriminant
}
type Decl interface { Node; declNode() }
type Stmt interface { Node; stmtNode() }
type Expr interface { Node; exprNode() }
type TypeNode interface { Node; typeNode() }
type TemplNode interface { Node; templNode() }

type Program struct {
	Filename        string
	Package         *PackageDecl
	Imports         []*ImportDecl
	Decls           []Decl
	Target          string           // tokens.target ("" = none)
	TargetDirective *TargetDirective // Program._targetDirective
	EmbedDirectives []EmbedDirective // Program._embedDirectives (unclaimed by any var)
	StartPos        token.Pos
	EndPos          token.Pos
}

// Directives: exactly the JS lexer's side channels (src/lexer/lexer.js:763-767).
type Directives struct {
	Target          string           // last //gofront:target value, unvalidated ("" = none)
	TargetDirective *TargetDirective // nil when none
	Intrinsics      []LineDirective  // sorted by Line, one per line, forwarded doc-comment lines included
	Natives         []LineDirective  // same
	Embeds          []EmbedDirective // source order
}
type TargetDirective struct { Value string; Line, Col int; BeforePackage bool }
type LineDirective struct { Line int; Name string }
type EmbedDirective struct {
	Line, Col int
	Patterns  []string
	Error     string // "" = none; "misplaced compiler directive", "usage: //go:embed pattern...", "invalid quoted string in //go:embed[: <text>]"
	Tok       int    // JS _tok: tokens emitted before the comment; -1 when misplaced
}
func (d *Directives) IntrinsicAt(line int) (string, bool) // JS intrinsics.get(line)
func (d *Directives) NativeAt(line int) (string, bool)

// Deterministic JSON: each node is an object with "kind" first, then the JS
// property names the parser sets, in struct-field order; maps are never iterated.
func MarshalParityJSON(n Node) ([]byte, error)
func MarshalDirectivesJSON(d *Directives) ([]byte, error) // JS shape: intrinsics/natives as [[line, name], ...]
```
The 64 kinds and their files (marker interfaces follow where the JS parser places each kind; a kind used in two positions implements both):
- `decls.go` (10): `Program`, `PackageDecl`, `ImportDecl`, `FuncDecl`, `MethodDecl`, `VarDecl`, `ConstDecl`, `TypeDecl`, `CssDecl`, `TemplDecl`.
- `types.go` (13): `ArrayType`, `SliceType`, `MapType`, `PointerType`, `FuncType`, `StructType`, `InterfaceType`, `TupleType`, `TypeName`, `GenericTypeName`, `TypeParam`, `UnionConstraint`, `TypeExpr`.
- `stmts.go` (14): `Block`, `IfStmt`, `ForStmt`, `ReturnStmt`, `BranchStmt`, `AssignStmt`, `DefineStmt`, `IncDecStmt`, `ExprStmt`, `SwitchStmt`, `CaseClause`, `TypeSwitchStmt`, `LabeledStmt`, `DeferStmt`.
- `exprs.go` (18): `Ident`, `BasicLit`, `ImagLit`, `UnaryExpr`, `BinaryExpr`, `CallExpr`, `SelectorExpr`, `IndexExpr`, `SliceExpr`, `CompositeLit`, `KeyValueExpr`, `FuncLit`, `AwaitExpr`, `TypeAssertExpr`, `TypeConversion`, `InstantiationExpr`, `RangeExpr`, `TypeSwitchExpr`.
- `templ.go` (9): `TemplElement`, `TemplText`, `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`.

Field sets come from the JS constructors (`src/parser/*.js`; `src/parser/templ.js:8-17` for templ nodes).

#### C. `internal/types`
`internal/types` imports nothing from `internal/ast`. One Go struct per JS type `kind`, fields mirroring the JS object's properties as `src/typechecker/` builds them; `Kind()` returns the JS string.
```go
package types

type Type interface {
	Kind() string // "basic", "untyped", "named", ...
	typeNode()
}

// Basic{Name, Alias, Declared, Tainted}   Untyped{Base, Rune}
// Named{Name, Underlying, ...}            Pointer{Base}   Slice{Elem}   Array{Elem, Len}   Map{Key, Value}
// Struct{Fields []StructField, Embeds, FieldOwner ...}
// Interface{Name, Methods []Method (source order), UnionConstraint *Union, TypeSetEmbeds []Type, Comparable bool}
// Func{Params, Returns []Type, Variadic, Async bool}   Tuple{Types}   TypeParam{Name, Constraint}
// Promise{Elem}   SIMD{...}   Shared{Shared string}   Namespace{...}   Generic{...}

var (
	INT, INT8, INT16, INT32, INT64, UINT, UINT8, UINT16, UINT32, UINT64 *Basic
	FLOAT32, FLOAT64, COMPLEX64, COMPLEX128, STRING, BOOL, ANY, DECLARED_ANY, TAINTED_ANY, VOID, NIL *Basic
	BYTE = UINT8 // same pointer, as in JS
	RUNE = INT32 // same pointer, as in JS
	ERROR *Interface
	UNTYPED_INT, UNTYPED_FLOAT, UNTYPED_STRING, UNTYPED_BOOL, UNTYPED_RUNE, UNTYPED_COMPLEX *Untyped
	COMPARABLE *Interface
)
// uintptr stays unexported. BASIC_TYPES, SIZED_INT_NAMES, SIZED_FLOAT_NAMES,
// CMP_OPS, LOG_OPS are ordered slices plus lookup helpers.

type TypeCheckError struct { File string; Line, Col int; Message, Hint, Source string }
func (e *TypeCheckError) Error() string // the exact JS message format (src/typechecker/types.js:15-44)
type UnsupportedError struct { Message string }
func (e *UnsupportedError) Error() string
```
Functions (Go names are the JS names exported, e.g. `typeStr` → `TypeStr`; signatures follow the JS parameters, JS option objects become parameters):
- Predicates (`src/typechecker/types.js:500-785`): `IsNumeric`, `IsInteger`, `IsFloat`, `IsString`, `IsBool`, `Is64BitInt`, `Is64BitUnsigned`, `UnderlyingOf` (≤32 named hops), `TypedArrayConstructorForElem`, `IsTypedArraySlice`, `IsComplex`, `IsPlainBoxUnderlying`, `IsComplex64`, `IsComplexOrNumeric`, `IsAny`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`, `IsNil`, `IsVoid`, `IsPointer`, `IsArray`, `IsUntyped`, `DefaultType`.
- Printing (`:875-930`, `:1387-1415`): `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`, `LOCAL_TYPE_SUFFIX`.
- Identity & copy (`:930-1150`): `Identical(a, b Type, ignoreTags bool) bool`, `CopyType`.
- Promotion (`:1150-1345`, `:1379-1386`, `:1426-1436`): `PromotedMethods`, `IsAmbiguousPromotion`, `PromotesMethod`, `AmbiguousPromotions`, `EmbeddedFieldName`, `IsPromotedStructField`, `PromotedFieldPath`, `FieldDepth`, `IsAmbiguousFieldSelector`, `IsMethodPromotedOverField`, `LiveStructFields`, `OwnStructFields`, `SelectsField`, `IsExported`, `CopyFieldOwner` (sets the owner while the struct is still being built, before it is shared), `BlankTypeParamName`, `IteratorYieldParams`.

#### D. `internal/types/stdlib`
Pure ordered data plus constructors; nothing registers into a scope (Plan 05's universe setup walks these slices in order).
- `host.go` (`src/typechecker/types.js:53-231`): `BROWSER_GLOBALS`, `ES_BUILTIN_GLOBALS`, `JS_RESERVED_GLOBALS`, `ShadowsJsGlobal`, `JS_BUILTIN_CLASSES`.
- `registry.go` (`:232-405`): `WASM_SUPPORTED_STDLIB`/`STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS` (ordered `[]Intrinsic{Name, Sig}`), `FMT_PRINT_FUNCS`, `NATIVES`.
- `excluded.go`: `EXCLUDED_STDLIB_PACKAGES`, `EXCLUDED_STDLIB_MEMBERS` as ordered `[]Excluded{Name, Reason}` in JS `Map` insertion order, with lookup functions.
- `universe.go`, `shared.go`, `simd.go`, `web.go`:
```go
type GlobalKind uint8
const ( GlobalValue GlobalKind = iota; GlobalBuiltin; GlobalWeb /* JS defineLazy when web types are available */ )
type Global struct { Name string; Kind GlobalKind; Type types.Type }
type TypeDef struct { Name string; Type types.Type }

// Globals and TypeDefs reproduce setupGlobals(globals, types) call order:
// browser globals, builtins, then shared, simd, web (src/typechecker/stdlib/index.js:24-53).
func Globals() []Global
func TypeDefs() []TypeDef
func UniverseTypeNames() []string
var SHARED_KINDS []SharedKind // {Name, Elem, Ctor, Bytes, Key}
func SharedInfo(t types.Type) (SharedKind, bool)
```
Each call returns freshly built values for mutable-looking types; package-level tables are never written after `init`.

#### E. `internal/lexer`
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

// JSNumberString formats f as JS Number#toString: shortest round-trip digits,
// fixed notation for 1e-7 <= |f| < 1e21, otherwise d.ddde±X (no zero padding);
// "Infinity", "-Infinity", "NaN".
func JSNumberString(f float64) string
```
Numeric text as JS produces it once 06-hardening-2 Task 1.1 lands (re-read `readNumber` and its push sites when Phase 12 starts):
- Legacy octal integer (`017`, `0_17`) → `0o17`, raw kept; `00` → `0`.
- Legacy octal with `8`/`9` (`08`, `0_8`) → `invalid digit '8' in octal literal` at the literal.
- Leading-zero decimal float/imaginary (`08.5`, `09e2`, `017i`, `08i`) → `8.5`, `9e2`, `17i`, `8i`.
- `_` dropped; prefix letter case kept; hex floats → `JSNumberString(mantissa * 2**exp)` computed with the same float64 operations as `_readHexFloatExp`.

#### F. Daemon RPCs (`internal/daemon/handlers.go`, registered next to the Plan 02 baseline methods)
- `"tokenize"`: params `{"source": string, "filename": string, "isTempl": bool}` → `{"tokens": <token.MarshalParityJSON>, "directives": <ast.MarshalDirectivesJSON> | null}`, or `RPCError{Kind: "CompileError", Message: <LexError.Text>, Diagnostics: [{file, line, col, message}]}`.
- `"stdlibTables"`: params `{}` → every table in *Done means* item 3 as ordered arrays (`[[key, value], ...]` for maps), plus `universe: [[name, kind, typeStr], ...]` and `typeNames`.

`test/unit/compiler/go-lexer-parity.test.js` calls both through Plan 02's `callGoSync`, builds the same JSON from the JS side (sorting `Map` side channels by line, reading `setupGlobals` through a recording stub scope), and diffs them.

### 2. Invariants & Safety Bounds
- Layers: `internal/token`, `internal/ast`, `internal/types`, `internal/types/stdlib` at layer 8 with allowlisted same-layer edges `internal/ast`→`internal/token` and `internal/types/stdlib`→`internal/types` only; `internal/lexer` at layer 7; `internal/types` never imports `internal/ast`.
- Columns count UTF-16 code units everywhere (Plan 02 *Source positions*), with the JS quirks in *Edge Cases* reproduced exactly.
- Go maps are lookup-only; directive slices, field and method lists, and every table keep JS insertion/source order (Plan 02 *Deterministic output*).
- AST nodes, tokens and package-level tables are never written after construction.
- Lexers never panic or loop forever on invalid UTF-8, unterminated literals or truncated input; every failure returns a `*LexError`.
- No Go `regexp` port of a JS regex that uses lookaround or backreferences (RE2 rejects them; Plan 02 *JS semantics the Go port must reproduce*). The one such regex in this plan's files is `HTML_TAG_START` (`src/lexer/templ-lexer.js:86-89`, used at `:146` and `:1103`), whose `\s+>(?![>=])` alternative stops `n<a >> 1` / `n<a >= b` from reading as a tag: port it as a hand-written `htmlTagStartAt(src, j) bool` over the same window (`src.slice(j, j + 64)`: 64 UTF-16 code units, not bytes), with the negative lookahead as an explicit check that the byte after `>` is neither `>` nor `=`. Re-run `grep -nE '\(\?[=!<]|\\[1-9]' src/lexer/*.js src/typechecker/types.js src/typechecker/stdlib/*.js` at execution.

### 3. Edge Cases & Error Handling
- Astral identifier or string character (`😀`): `Col` advances 2. Astral **rune literal** `'😀'`: `Col` advances 1 (JS quirk, follow-up logged).
- CR: `\r` is whitespace advancing `Col`; lines split on `\n` only; raw strings keep `\r`.
- ASI: only the `SEMI_TRIGGERS` set; no `;` after `await`; a trailing `;` before `EOF` when the last token triggers. `EOF` sits at the final line/col.
- Invalid bytes from escapes (`"\xff"`, `"\xc3"`, `"\xe9\x80"`): Go `Value` holds the bytes; parity JSON emits `\udcff` etc. Valid escape runs (`"\xc3\xa9"`) decode to the character.
- Hex floats: `0x1p-2` → `0.25`, `0x1p20` → `1048576`, `0x1p70` → `1.1805916207174113e+21`, overflow → `Infinity`; `0x`, `0b`, `0o` alone stay as text.
- Unicode identifiers: Go uses `unicode` (15.0); a letter new in Unicode 16 lexes differently from Node and is recorded in Plan 02's divergence allowlist when hit. The case table pins Unicode-15 identifiers (`π`, `日本`).
- Directives: last `//gofront:target` wins and is not validated (the checker reports bad values); `//gofront:intrinsic`/`native` forwarded through a doc comment directly below; misplaced `//go:embed` (`x := 1 //go:embed q`) → `Tok: -1` + `misplaced compiler directive`; bare `//go:embed` → `usage: //go:embed pattern...`; quoted and back-quoted patterns.
- Templ: `<script>`/`<style>` bodies as one `HTML_TEXT`; Go keywords in HTML text; `:` inside `case`/`default` headers; same-line vs newline gaps (`_resolveGaps`); `ref` attrs without a name; unclosed tags at EOF are not lex errors; Go-fragment errors keep fragment-relative line/col and context line (JS bug, follow-up logged); `TEMPL_KW`/`CSS_KW` and other templ token positions exactly as JS stamps them.
- Lex errors: message text byte-identical to JS for both the `Lex error at …` and the templ `<file>:<line>:<col>: …` forms.

---

## Implementation Tasks

Phases 1–10 build the data layer, 11–13 the Go lexer and the parity test, 14–16 the templ lexer. Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (Plan 02 *Go package pattern*).

### Phase 1: `internal/token`
- [ ] Task 1.1: `Pos`, `UTF16Len`, `Kind` for every `T.*`, `String`/`MarshalText`, `LookupIdent`
  - Files: `internal/token/token.go`
  - Test: `internal/token/token_test.go` (every `T.*` string from `src/lexer/tokens.js`, every keyword of `KEYWORDS` round-trips, non-keywords → IDENT, `UTF16Len` for ASCII/BMP/astral, `json.Marshal` of a `Kind` is the JS string)
  - Done when: `go test -v ./internal/token` passes
- [ ] Task 1.2: templ `Kind`s, `IsVoidElement`, `Token`/`Element`/`Attr`/`ValueKind`, `MarshalParityJSON`
  - Files: `internal/token/templ_token.go`, `internal/token/json.go`
  - Test: `internal/token/templ_token_test.go` (17 `TT.*` strings, 14 void tags, parity JSON for each `ValueKind`, a nameless `ref` attr, `rune`/`raw` present only when set, `"\xff"` → `"\udcff"`, `"\xc3\xa9"` → `"é"`)
  - Done when: `go test -count=5 -v ./internal/token` passes

### Phase 2: `internal/ast` core, declarations & type nodes
- [ ] Task 2.1: `Node` and marker interfaces, shared position base, `Directives` and its types, `IntrinsicAt`/`NativeAt`; allowlist `internal/ast`→`internal/token`
  - Files: `internal/ast/ast.go`, `internal/ast/directives.go`, `scripts/check-go-layers.js`
  - Test: `internal/ast/directives_test.go` (sorted lookup, missing line, forwarded entry); the layer-guard test from Plan 02 (`go-bridge.test.js`) accepts `ast`→`token` and still rejects `token`→`ast`
  - Done when: `go test -v ./internal/ast` and `node scripts/check-go-layers.js` pass
- [ ] Task 2.2: the 10 declaration kinds incl. `Program`
  - Files: `internal/ast/decls.go`
  - Test: `internal/ast/decls_test.go` (each kind's `Kind()` string, `Pos()`/`End()`, `Decl` conformance)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 2.3: the 13 type-node kinds
  - Files: `internal/ast/types.go`
  - Test: `internal/ast/types_test.go` (each kind's `Kind()`, interface conformance incl. kinds that are both `TypeNode` and `Expr`)
  - Done when: `go test -v ./internal/ast` passes

### Phase 3: `internal/ast` statements, expressions, templ nodes & parity JSON
- [ ] Task 3.1: the 14 statement kinds
  - Files: `internal/ast/stmts.go`
  - Test: `internal/ast/stmts_test.go` (each kind's `Kind()`, `Stmt` conformance)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 3.2: the 18 expression kinds
  - Files: `internal/ast/exprs.go`
  - Test: `internal/ast/exprs_test.go` (each kind's `Kind()`, `Expr` conformance, `AwaitExpr`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 3.3: the 9 templ kinds, `MarshalParityJSON`, `MarshalDirectivesJSON`
  - Files: `internal/ast/templ.go`, `internal/ast/json.go`
  - Test: `internal/ast/json_test.go` (a table with one node of each of the 64 kinds serializes with `kind` first and its JS key names; directives JSON shape matches the probe output above; `-count=5` byte-identical)
  - Done when: `go test -count=5 -v ./internal/ast` passes

### Phase 4: `internal/types` model, singletons & errors
- [ ] Task 4.1: `Type` interface and one struct per JS kind (15 + `Namespace`, `Generic`)
  - Files: `internal/types/types.go`
  - Test: `internal/types/types_test.go` (`Kind()` string of every struct; `Interface` methods keep insertion order)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 4.2: singletons and basic tables (`BASIC_TYPES`, `SIZED_*_NAMES`, `COMPARABLE`, `CMP_OPS`, `LOG_OPS`, `ERROR`)
  - Files: `internal/types/universe.go`
  - Test: `internal/types/universe_test.go` (`BYTE == UINT8`, `RUNE == INT32` by pointer; `DECLARED_ANY`/`TAINTED_ANY` flags; `UNTYPED_RUNE` base `int` + `Rune`; table order)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 4.3: `TypeCheckError` and `UnsupportedError`
  - Files: `internal/types/errors.go`
  - Test: `internal/types/errors_test.go` (exact `Error()` text for file/no file, line/no line, hint, context line with caret, missing source line)
  - Done when: `go test -v ./internal/types` passes

### Phase 5: `internal/types` predicates & printing
- [ ] Task 5.1: numeric/kind predicates, `UnderlyingOf`, `DefaultType` (`src/typechecker/types.js:500-560,614-660,762-875`)
  - Files: `internal/types/predicates.go`
  - Test: `internal/types/predicates_test.go` (each predicate on basic, untyped, named-over-basic, pointer; `UnderlyingOf` stops after 32 hops)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 5.2: interop predicates (`TypedArrayConstructorForElem`, `IsTypedArraySlice`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`; `:592-614,658-762`)
  - Files: `internal/types/interop.go`
  - Test: `internal/types/interop_test.go` (`[]float32` → `Float32Array`, `[]float64` stays plain, named element through a defined type, `AnyKind` results)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 5.3: `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`
  - Files: `internal/types/print.go`
  - Test: `internal/types/print_test.go` (every kind incl. `untyped rune`, `basic.Alias`, `gofront/` prefix stripping, `Name__L<n>` locals; expected strings taken from running JS `typeStr` on the same types)
  - Done when: `go test -v ./internal/types` passes

### Phase 6: `internal/types` identity & promotion
- [ ] Task 6.1: `Identical` (`:930-1150`)
  - Files: `internal/types/identity.go`
  - Test: `internal/types/identity_test.go` (named vs structural, anonymous structs/interfaces, `ignoreTags`, recursive types via the seen map, untyped `Rune` flag, unions/type-set embeds never identical)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 6.2: `CopyType`, method promotion (`PromotedMethods`, `IsAmbiguousPromotion`, `PromotesMethod`, `AmbiguousPromotions`, `EmbeddedFieldName`)
  - Files: `internal/types/methods.go`
  - Test: `internal/types/methods_test.go` (multi-level and pointer embedding, ambiguous same-depth promotion, alias-named embedded field)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 6.3: field promotion & helpers (`IsPromotedStructField` … `IsExported`, `CopyFieldOwner`, `BlankTypeParamName`, `IteratorYieldParams`)
  - Files: `internal/types/fields.go`
  - Test: `internal/types/fields_test.go` (`PromotedFieldPath`, `FieldDepth`, field shadowing a promoted method, `LiveStructFields`/`OwnStructFields`, iterator signatures `func(yield func(K, V) bool)`)
  - Done when: `go test -race -v ./internal/types` passes

### Phase 7: `internal/types/stdlib` host & registry tables
- [ ] Task 7.1: host globals (`types.js:53-231`); allowlist `internal/types/stdlib`→`internal/types`
  - Files: `internal/types/stdlib/host.go`, `scripts/check-go-layers.js`
  - Test: `internal/types/stdlib/host_test.go` (set sizes and order, `ShadowsJsGlobal`); layer-guard test accepts `types/stdlib`→`types`
  - Done when: `go test -v ./internal/types/stdlib` and `node scripts/check-go-layers.js` pass
- [ ] Task 7.2: registry (`types.js:232-405`)
  - Files: `internal/types/stdlib/registry.go`
  - Test: `internal/types/stdlib/registry_test.go` (`STDLIB_PACKAGES`, `VALID_TARGETS`, every `INTRINSICS` entry incl. `os_write` and v2.3.0's `testing_capture_begin`/`end`, `NATIVES`, `FMT_PRINT_FUNCS`)
  - Done when: `go test -v ./internal/types/stdlib` passes

### Phase 8: `internal/types/stdlib` exclusion tables
Data-only phase: the member table is ~650 lines of verbatim `{name, reason}` rows, above the per-task LOC guideline by design; Task 13.3 checks it entry for entry.
- [ ] Task 8.1: package exclusions (`excluded.js:1-159,817-858`)
  - Files: `internal/types/stdlib/excluded.go`
  - Test: `internal/types/stdlib/excluded_test.go` (group expansion order, `REMOVED_PACKAGES` reasons, lookup hit/miss)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 8.2: member exclusions (`excluded.js:160-816,860-904`)
  - Files: `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (`iter.Pull`, `time.After`, a trimmed unicode/fscan member, count matches JS `EXCLUDED_STDLIB_MEMBERS.size`)
  - Done when: `go test -v ./internal/types/stdlib` passes

### Phase 9: `internal/types/stdlib` universe, shared & simd
- [ ] Task 9.1: `Global`/`TypeDef`, `Globals()`/`TypeDefs()`/`UniverseTypeNames()` skeleton (browser globals + builtins, `src/typechecker/stdlib/index.js`)
  - Files: `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/universe_test.go` (builtin order `append` … `imag`, ES built-ins `GlobalValue`, other browser globals `GlobalWeb`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 9.2: `gofront/shared` (`SHARED_KINDS`, `SharedInfo`, shared defs)
  - Files: `internal/types/stdlib/shared.go`
  - Test: `internal/types/stdlib/shared_test.go` (each kind's elem/ctor/bytes/key, `SharedInfo` through one named level)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 9.3: `gofront/simd` defs
  - Files: `internal/types/stdlib/simd.go`
  - Test: `internal/types/stdlib/simd_test.go` (every vector type and op signature as `TypeStr`)
  - Done when: `go test -v ./internal/types/stdlib` passes

### Phase 10: `internal/types/stdlib` web
- [ ] Task 10.1: WebGL constants and methods (`web.js:19-123,192-298`)
  - Files: `internal/types/stdlib/webgl.go`
  - Test: `internal/types/stdlib/webgl_test.go` (WebGL2-only constants/methods, optional last param as variadic)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 10.2: `ArrayBuffer`, `DataView`, TypedArray types and the web defs (`web.js:124-191,299-367`)
  - Files: `internal/types/stdlib/web.go`
  - Test: `internal/types/stdlib/web_test.go` (each TypedArray's element type and methods, `Globals()` now ends with the web defs)
  - Done when: `go test -race -count=5 -v ./internal/types/stdlib` passes

### Phase 11: Go lexer core
- [ ] Task 11.1: lexer state, `advance` (UTF-16), whitespace and comments (no directives yet), identifiers/keywords, ASI, main loop, EOF, `LexError`
  - Files: `internal/lexer/lexer.go`
  - Test: `internal/lexer/lexer_test.go` (ASI set incl. no `;` after `await`, `\r` columns, astral identifier columns, Unicode-15 identifiers, unterminated block comment and unexpected character with exact `Text`, empty filename)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 11.2: operators and punctuation (`PUNCT_TOKEN`, `ASSIGN_OP`, `_read*Op`, `...`)
  - Files: `internal/lexer/operators.go`
  - Test: `internal/lexer/operators_test.go` (every operator in `T`, longest match `&^=`, `<<=`, `>>=`, `.` vs `...`)
  - Done when: `go test -v ./internal/lexer` passes

### Phase 12: Go lexer literals
- [ ] Task 12.1: strings, raw strings, runes, escapes, `decodeRawBytes`
  - Files: `internal/lexer/strings.go`
  - Test: `internal/lexer/strings_test.go` (every escape, `\'` only in runes and `\"` only in strings, invalid escapes with exact messages, byte runs `"\xc3\xa9"`/`"\xff"`, raw string keeps `\r`, astral rune `Col` +1, rune values as decimal text with `Rune`)
  - Done when: `go test -v ./internal/lexer` passes
- [ ] Task 12.2: decimal, leading-dot and imaginary numbers with v2.3.0 canonical text
  - Files: `internal/lexer/numbers.go`
  - Test: `internal/lexer/numbers_test.go` (`017`, `0_17`, `00`, `08.5`, `09e2`, `017i`, `08i`, `1_0`, `1.`, `.5i`, `1e400`, `1.x`, `1..`; `08`/`0_8` error text and position; `Raw` exactly as JS)
  - Done when: `go test -v ./internal/lexer -run Numbers` passes
- [ ] Task 12.3: binary, octal, hex and hex-float numbers, `JSNumberString`
  - Files: `internal/lexer/numbers_prefixed.go`, `internal/lexer/jsnum.go`
  - Test: `internal/lexer/jsnum_test.go` (`0x1p-2`, `0x1p20`, `0x1p70`, `0x1p-30`, `0x1.8p1`, overflow → `Infinity`; `JSNumberString` for 1e21, 1e-7, 123e-20, -0, NaN; `0X1F`, `0b`, `0o` alone)
  - Done when: `go test -v ./internal/lexer` passes

### Phase 13: Directives, `tokenize`/`stdlibTables` RPCs & lexer parity
- [ ] Task 13.1: directive extraction (`//gofront:target`, `//gofront:intrinsic`/`native` + forwarding, `//go:embed` patterns and errors)
  - Files: `internal/lexer/directives.go`, `internal/lexer/lexer.go`
  - Test: `internal/lexer/directives_test.go` (the probe source above gives the same `Directives`; last target wins; `beforePackage` false after `package`; quoted/back-quoted/invalid embed patterns; misplaced embed `Tok: -1`)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 13.2: `tokenize` RPC and the Go-lexer parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (all 68 `stdlib/**/*.go`, all 39 `example/` `.go` files, and the `.go` part of the case table: every Go-lexer *Edge Cases* bullet incl. error cases compared by `Message` text and position); `internal/daemon/handlers_test.go` (params errors → `UsageError`)
  - Done when: zero token/directive/error diffs and `go test -race ./internal/daemon` passes
- [ ] Task 13.3: `stdlibTables` RPC and its parity section
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (every table of *Done means* item 3, JS side read from `src/typechecker/types.js` and `src/typechecker/stdlib/` with a recording stub scope for `setupGlobals`)
  - Done when: zero table diffs and `node scripts/check-go-layers.js` passes

### Phase 14: `TemplLexer` scaffold & Go regions
- [ ] Task 14.1: `TemplLexer` state, primitives, `tokenize` loop, `err`, `_goTokens` (incl. unshifted fragment errors), keyword/word helpers, Go string/raw-string/balanced skipping (`templ-lexer.js:97-120,205-312,881-895,960-968,1020-1068,1160-1178`)
  - Files: `internal/lexer/templ_lexer.go`
  - Test: `internal/lexer/templ_lexer_test.go` (pure-Go `.templ` file equals `Tokenize` output with positions; templ error text `<file>:<line>:<col>: …`; `"<templ>"` default name; fragment lex error keeps the fragment position)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 14.2: `_lexGoChunk`, `_lexBlockDecl`, `css` bodies (`_skipCssString`, `_lexCssBody`; `:312-462`)
  - Files: `internal/lexer/templ_decls.go`
  - Test: `internal/lexer/templ_decls_test.go` (`templ`/`css` decl headers and their token positions, CSS comments and strings, `unclosed css block`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes

### Phase 15: `TemplLexer` HTML nodes & gaps
- [ ] Task 15.1: HTML bodies, nodes, text and comments, text-keyword helpers (`:463-500,554-603,710-729,858-880,1069-1120`)
  - Files: `internal/lexer/templ_html.go`
  - Test: `internal/lexer/templ_html_test.go` (nested elements, Go keywords in HTML text, HTML comments skipped, unclosed tag at EOF is not an error; `htmlTagStartAt` (RE2-free port of `HTML_TAG_START`, *Invariants*) on `<div>`, `<a />`, `<!--`, `</p`, `<a x`, and the non-tags `i<n;`, `n<a {`, `n<a/2`, `n<a >> 1`, `n<a >= b`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 15.2: open/close tags, the 5 attribute kinds, raw `<script>`/`<style>` bodies, name/quoted-string readers (`:604-709,935-959`)
  - Files: `internal/lexer/templ_tags.go`
  - Test: `internal/lexer/templ_tags_test.go` (each attr kind incl. nameless `ref`, unquoted value, self-closing and void tags, raw bodies with `<` inside, case-insensitive `</SCRIPT >`)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 15.3: gap markers and `_resolveGaps` (`:156-204,533-553`)
  - Files: `internal/lexer/templ_gaps.go`
  - Test: `internal/lexer/templ_gaps_test.go` (same-line space around `{ expr }`/`@comp`/inline tags kept as one `HTML_TEXT " "`, newline gaps dropped, no `HTML_GAP` token survives)
  - Done when: `go test -v ./internal/lexer -run Templ` passes

### Phase 16: `TemplLexer` expressions & control flow, templ parity
- [ ] Task 16.1: `{ expr }`, `{ children... }`, `@comp`, Go-expression readers, brace classification (`:730-774,896-934,970-1019`)
  - Files: `internal/lexer/templ_exprs.go`
  - Test: `internal/lexer/templ_exprs_test.go` (composite literals and func literals inside `{ }`, `TEMPL_CHILDREN` slot name, `@pkg.Comp(args)` positions)
  - Done when: `go test -v ./internal/lexer -run Templ` passes
- [ ] Task 16.2: `if`/`else`/`for`/`switch`/`case`/`default` and case bodies (`:120-155,501-532,775-857,1121-1159`)
  - Files: `internal/lexer/templ_control.go`
  - Test: `internal/lexer/templ_control_test.go` (`else if` chains, `:` inside case expressions and comments, `default:` → value null, `TEMPL_END` placement)
  - Done when: `go test -race -v ./internal/lexer` passes
- [ ] Task 16.3: `isTempl` in the `tokenize` RPC and templ parity
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js` (both `example/` `.templ` files and the `.templ` part of the case table: every templ *Edge Cases* bullet)
  - Done when: zero templ diffs, all *Done means* items hold, and `node scripts/check-go-layers.js` passes
