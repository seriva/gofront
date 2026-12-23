# Tokens & Immutable AST in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [05-dual-compiler-harness-and-ci-plan.md](../01-prep/05-dual-compiler-harness-and-ci-plan.md) (Go module, layer guard, daemon, CI/hooks). Prerequisite for [02-types-model-plan.md](02-types-model-plan.md), [04-go-and-templ-lexer-plan.md](04-go-and-templ-lexer-plan.md), and Plans 08–10 (`internal/parser`, `internal/resolver`). Starts after v2.3.0 lands (`01-prep/04` *Port freeze*). Reviewed 2026-12-20; includes the AST/directive contract additions required by Plans 08–10 (`UnclaimedEmbeds`, `VarSpec.Embeds`, `Program.Source`, `ImportSpec.PathPos`, `EmbedDirective.Tok`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build the leaf syntax packages `internal/token` and `internal/ast` in Go with zero AST mutation after parsing, exact JS token-kind/value/UTF-16 position representation, directive side-channel structs matching `src/lexer/`, and deterministic parity JSON for all 64 parser node kinds.

**Done means:**
- `go test -race -count=5 ./internal/token/... ./internal/ast/...` passes with deterministic output.
- `internal/token.MarshalParityJSON` reproduces every JS `Token` shape (`ValueText`, `ValueTokens`, `ValueElement`, `ValueNull`, `rune`, `raw`, invalid-UTF-8 `\udcXX` escapes).
- `internal/ast.MarshalParityJSON` serializes all 64 parser node kinds with `"kind"` first and deterministic field order, and `MarshalDirectivesJSON` matches the JS lexer's side-channel shape.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Token kinds (`T.*` and `TT.*`), UTF-16 `Pos`, polymorphic templ token values, parity JSON; immutable AST structs for all 64 parser node kinds, `Directives` side-channel structs, deterministic AST/directives JSON | `internal/token`, `internal/ast` | |
| **Excluded: runtime / platform** | Using `go/token` or `go/ast` | Custom types keep `async`/`await`, `.templ`, `css`, `//gofront:*`, UTF-16 columns | Go's stdlib scanner/AST count bytes and reject GoFront extensions |
| **Excluded: deferred** | Kinds created after parsing | `EmbedData` (`src/lower/globals.js:63`), `RangeValue` (`src/typechecker/statements.js:54`), `GlobalZeroInit`, `NilCheckStmt`, `Signature`, `TemplMount` (backends) | Owned by the checker/lowering/backend plans that create them (Stages `03-checker`–`07-wasm-backend`) |
| **Excluded: deferred** | Collecting `//go:build` lines or comment groups | — | JS lexer has neither; user decision 2026-12-20 |
| **Excluded: deferred** | Type model, stdlib tables, and lexers | [02-types-model-plan.md](02-types-model-plan.md), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [04-go-and-templ-lexer-plan.md](04-go-and-templ-lexer-plan.md) | Split so every plan stays ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Token fields | `Token{type, value, line, col}` (`src/lexer/tokens.js:98-108`); rune literals are `INT` tokens with `value` = decimal code point and `rune: true` (`src/lexer/lexer.js:730-733`), read by `src/parser/expressions.js:466`. `raw` arrives with v2.3.0 numeric literals | Probe `x := 'a'` → `INT:"97"@1:6[rune]` |
| Kind strings | `T.*` values are the JS token `type` strings (`"func"`, `"+"`, `"IDENT"`, `"EOF"`). A Go `Kind uint16` marshals as a number (`{"type":3}`), so parity needs `MarshalText` | `src/lexer/tokens.js:5-95`; Go probe |
| Templ values | `value` is polymorphic: `HTML_OPEN`/`HTML_SELF` → `{tag, attrs}` with attr kinds `static` (name, value), `expr`/`cond-bool` (name, tokens), `bool` (name), `ref` (value, **no name**); `TEMPL_EXPR`/`COMP`/`IF`/`FOR`/`SWITCH`/`CASE` → Go token arrays; `TEMPL_ELSE`/`TEMPL_DEFAULT` → `null`; `TEMPL_CHILDREN` → slot name. `VOID_ELEMENTS` has 14 tags, `TT` 17 kinds | `src/lexer/templ-lexer.js:22-56,200-202,604-684` |
| Invalid UTF-8 strings | `\xNN`/octal runs decode via `decodeRawBytes`: invalid bytes become lone surrogates U+DC00+byte. `"\xff"` → JS value `"\udcff"`; Go `json.Marshal("\xff")` → `"\ufffd"`, so parity JSON must re-encode invalid bytes as `\udcXX` | `src/lexer/lexer.js:116-137,385-395`; probe `s := "\xff"` |
| 64 AST kinds | 64 parser node kinds: 62 literal `kind: "…"` in `src/parser/` + `CssDecl`/`TemplDecl` via `_parseDecl` (`src/parser/templ.js:169-191`). The 7 lowercase kinds in `src/parser/type-param-split.js` are scanner states, not nodes | `grep -rhoE 'kind: *"[A-Z][A-Za-z]+"' src/parser \| sort -u` |
| Parser `_` fields | The parser itself sets `_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_parenNode`, `_bodyless`, `_namedReturns`, `_assignNode`, `_targetDirective`, `_embedDirectives`, `_filename`, `_source`: these are parse output, not later mutation | `grep -rhoE '\b_[a-zA-Z]+\b *[:=]' src/parser` |
| Parser/resolver AST fields | `ImportSpec` carries both `_line/_col` (`Pos`) and path token `line/col` (`PathPos`); `Program` carries `Source` (for diagnostic line text) and `UnclaimedEmbeds []EmbedRef{Directive, InFunc}` (immutable replacement for JS's `d.inFunc = true`); `VarSpec` carries `Embeds []*EmbedDirective` | `src/parser/index.js:159-188`, `src/parser/declarations.js:351-366` |
| Layer guard | `internal/ast` → `internal/token` is a layer-8 → layer-8 edge (same-layer edges are allowed by `01-prep/04` `check-go-layers.js`, and cycles remain banned) | `01-prep/04` *C. Go Architecture Layer Guard* |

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
func (k Kind) String() string               // the exact JS type string ("func", "+", "HTML_OPEN", "EOF")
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
Immutable after parsing. Every field the JS **parser** sets, including its `_`-prefixed ones (`_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_parenNode`, `_bodyless`, `_namedReturns`, `_assignNode`), is an ordinary struct field set once by the parser. Fields later stages write onto JS nodes (`_type`, `_index`, …) are never AST fields: `03-checker/01`'s `Info` side-table holds them.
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

type EmbedRef struct {
	Directive *EmbedDirective
	InFunc    bool // true when placed before a local var inside a function
}

type ImportSpec struct {
	Path    string
	Alias   string
	Pos     token.Pos // _line/_col (alias or path start)
	PathPos token.Pos // line/col (path string token)
}

type Program struct {
	Filename        string
	Source          string           // source text for diagnostic context lines (trackImport/defineUntypedImport)
	Package         *PackageDecl
	Imports         []*ImportDecl
	Decls           []Decl
	Target          string           // tokens.target ("" = none)
	TargetDirective *TargetDirective // Program._targetDirective
	UnclaimedEmbeds []EmbedRef       // Program._embedDirectives (unclaimed by any top-level var)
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
type TargetDirective struct { Value string; Pos token.Pos; BeforePackage bool }
type LineDirective struct { Line int; Name string }
type EmbedDirective struct {
	Pos      token.Pos
	Patterns []string
	Error    string // "" = none; "misplaced compiler directive", "usage: //go:embed pattern...", "invalid quoted string in //go:embed[: <text>]"
	TokIndex int    // JS _tok: tokens emitted before the comment; -1 when misplaced
}
func (d *Directives) IntrinsicAt(line int) (string, bool) // JS intrinsics.get(line)
func (d *Directives) NativeAt(line int) (string, bool)

// Deterministic JSON: each node is an object with "kind" first, then the JS
// property names the parser sets, in struct-field order; maps are never iterated.
func MarshalParityJSON(n Node) ([]byte, error)
func MarshalDirectivesJSON(d *Directives) ([]byte, error) // JS shape: intrinsics/natives as [[line, name], ...]
```
`VarSpec` carries `Embeds []*EmbedDirective` for top-level `//go:embed` directives attached by `TokIndex`.

The 64 kinds and their files (marker interfaces follow where the JS parser places each kind; a kind used in two positions implements both):
- `decls.go` (10): `Program`, `PackageDecl`, `ImportDecl`, `FuncDecl`, `MethodDecl`, `VarDecl`, `ConstDecl`, `TypeDecl`, `CssDecl`, `TemplDecl`.
- `types.go` (13): `ArrayType`, `SliceType`, `MapType`, `PointerType`, `FuncType`, `StructType`, `InterfaceType`, `TupleType`, `TypeName`, `GenericTypeName`, `TypeParam`, `UnionConstraint`, `TypeExpr`.
- `stmts.go` (14): `Block`, `IfStmt`, `ForStmt`, `ReturnStmt`, `BranchStmt`, `AssignStmt`, `DefineStmt`, `IncDecStmt`, `ExprStmt`, `SwitchStmt`, `CaseClause`, `TypeSwitchStmt`, `LabeledStmt`, `DeferStmt`.
- `exprs.go` (18): `Ident`, `BasicLit`, `ImagLit`, `UnaryExpr`, `BinaryExpr`, `CallExpr`, `SelectorExpr`, `IndexExpr`, `SliceExpr`, `CompositeLit`, `KeyValueExpr`, `FuncLit`, `AwaitExpr`, `TypeAssertExpr`, `TypeConversion`, `InstantiationExpr`, `RangeExpr`, `TypeSwitchExpr`.
- `templ.go` (9): `TemplElement`, `TemplText`, `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`.

Field sets come from the JS constructors (`src/parser/*.js`; `src/parser/templ.js:8-17` for templ nodes).

### 2. Invariants & Safety Bounds
- Layers: `internal/token` and `internal/ast` at layer 8 (`internal/ast` → `internal/token`, never `internal/token` → `internal/ast`).
- Columns count UTF-16 code units everywhere (`01-prep/04` *Source positions*).
- Go maps are lookup-only; `MarshalParityJSON` and `MarshalDirectivesJSON` produce byte-identical output across `go test -count=5`.
- AST nodes and tokens are never mutated after construction.

### 3. Edge Cases & Error Handling
- Invalid bytes from escapes (`"\xff"`, `"\xc3"`, `"\xe9\x80"`): Go `Token.Value` holds the raw bytes; `MarshalParityJSON` emits `\udcff` etc., while valid UTF-8 runs (`"\xc3\xa9"`) serialize normally (`"é"`).
- `TargetDirective.Pos` carries 1-based line and UTF-16 col; `EmbedDirective.TokIndex` is `-1` for misplaced directives.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*).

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
- [ ] Task 2.1: `Node` and marker interfaces, shared position base, `Directives` and its types (`TargetDirective`, `LineDirective`, `EmbedDirective`, `EmbedRef`), `IntrinsicAt`/`NativeAt`
  - Files: `internal/ast/ast.go`, `internal/ast/directives.go`
  - Test: `internal/ast/directives_test.go` (sorted lookup, missing line, forwarded entry); `node scripts/check-go-layers.js` passes for `internal/ast` → `internal/token`
  - Done when: `go test -v ./internal/ast` and `node scripts/check-go-layers.js` pass
- [ ] Task 2.2: the 10 declaration kinds incl. `Program` (`Source`, `UnclaimedEmbeds`), `ImportSpec` (`Pos` + `PathPos`), `VarSpec` (`Embeds`)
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
  - Test: `internal/ast/json_test.go` (a table with one node of each of the 64 kinds serializes with `kind` first and its JS key names; directives JSON shape matches the JS side channels; `-count=5` byte-identical)
  - Done when: `go test -race -count=5 -v ./internal/ast` and `node scripts/check-go-layers.js` pass
