# Tokens & Immutable AST in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [05-dual-compiler-harness-and-ci-plan.md](../01-prep/05-dual-compiler-harness-and-ci-plan.md) (Go module, layer guard, daemon, CI/hooks). Prerequisite for [02-types-model-plan.md](02-types-model-plan.md), [04a-go-lexer-plan.md](04a-go-lexer-plan.md), [04b-templ-lexer-plan.md](04b-templ-lexer-plan.md), and [05a-go-parser-types-and-signatures-plan.md](05a-go-parser-types-and-signatures-plan.md)–[07b-package-resolver-plan.md](07b-package-resolver-plan.md) (`internal/parser`, `internal/resolver`). v2.3.0 is released at `383e69e2`. Reviewed 2026-12-20 and re-audited 2026-12-26 on `383e69e2`; includes the AST/directive contract additions required by `02-frontend/05a–07b` and v2.3.0 `06-hardening-2` (`UnclaimedEmbeds`, `VarSpec.Embeds`, `Program.Source`, `ImportSpec.PathPos`, `EmbedDirective.TokIndex`, `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw`, `Block.EmptyStmt`, `TypeDecl.Pos`, embedded type `Pos`, `CallExpr.Spread`, cycle-free `NamedReturns`, and pre-parsed templ fields). **Model tier:** Qwen4.  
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
| **Excluded: deferred** | Type model, stdlib tables, and lexers | [02-types-model-plan.md](02-types-model-plan.md), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [04a-go-lexer-plan.md](04a-go-lexer-plan.md), [04b-templ-lexer-plan.md](04b-templ-lexer-plan.md) | Split so every plan stays ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Token fields | `Token{type, value, line, col}` (`src/lexer/tokens.js:98-108`); rune literals are `INT` tokens with `value` = decimal code point and `rune: true` (`src/lexer/lexer.js:786-788`), read by `src/parser/expressions.js:472`. Every numeric literal (`INT`/`FLOAT`/`IMAG`, incl. leading-dot `.5`/`.5i`) also carries `raw` (`src/lexer/lexer.js:796,903`) | Probe `x := 'a'` → `INT:"97"@1:6[rune]`; probe `017` → `INT:"0o17"@1:1[raw="017"]` |
| Kind strings | `T.*` has **81** values (the JS token `type` strings: `"func"`, `"+"`, `"IDENT"`, `"EOF"`). A Go `Kind uint16` marshals as a number (`{"type":3}`), so parity needs `MarshalText` | `src/lexer/tokens.js:5-95` (`Object.keys(T).length === 81`); Go probe |
| Templ values | `value` is polymorphic: `HTML_OPEN`/`HTML_SELF` → `{tag, attrs}` with attr kinds `static` (name, value), `expr`/`cond-bool` (name, tokens), `bool` (name), `ref` (value, **no name**); `TEMPL_EXPR`/`COMP`/`IF`/`FOR`/`SWITCH`/`CASE` → Go token arrays; `TEMPL_ELSE`/`TEMPL_DEFAULT` → `null`; `TEMPL_CHILDREN` → slot name. `VOID_ELEMENTS` has 14 tags, `TT` 17 kinds | `src/lexer/templ-lexer.js:22-57,201-202,604-684,744-845` |
| Invalid UTF-8 strings | `\xNN`/octal runs decode via `decodeRawBytes`: invalid bytes become lone surrogates U+DC00+byte. `"\xff"` → JS value `"\udcff"`; Go `json.Marshal("\xff")` → `"\ufffd"`, so parity JSON must re-encode invalid bytes as `\udcXX` | `src/lexer/lexer.js:120-139,385-394`; probe `s := "\xff"` |
| 64 AST kinds | 64 parser node kinds: 62 literal `kind: "…"` in `src/parser/` + `CssDecl`/`TemplDecl` via `_parseDecl` (`src/parser/templ.js:169-191`). The 7 lowercase kinds in `src/parser/type-param-split.js` are scanner states, not nodes | `grep -rhoE 'kind: *"[A-Z][A-Za-z]+"' src/parser \| sort -u` → 62 |
| Parser `_` & `raw` fields | The parser sets `_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_bodyless`, `_namedReturns`, `_assignNode`, `_emptyStmt`, `_targetDirective`, `_embedDirectives`, `_filename`, `_source`, plus `raw` on `BasicLit`/`ImagLit`: these are parse output, not later mutation (`_parenNode` and `_claimedEmbeds` are `Parser` instance state, never AST fields) | Corpus AST walk + `grep -rnE '_parenNode\|_emptyStmt\|_spread' src/parser` |
| `_namedReturns` self-cycle | Single named return (`func f() (r int)`) sets `retType._namedReturns = [{ name: "r", type: retType }]` (`src/parser/declarations.js:290`), creating a self-reference cycle in JS (14 sites in `stdlib/`). Go avoids the cycle by storing `NamedReturns []NamedReturn` on signature holders; `MarshalParityJSON` and `02-frontend/06` `toParityJSON` break the single-return self-cycle identically | Corpus walk of `stdlib/unicode/utf8/utf8.go` (14 cycles); `src/parser/declarations.js:287-293` |
| Templ pre-parsed fields | `TemplParser` attaches `expr`, `exprs`, `exprError`, `raw`, `forStmt`, `forError`, and `attr.expr`/`attr.exprError` as non-enumerable properties on templ AST nodes (`src/parser/templ.js:23-36`). Go templ structs hold these as ordinary immutable fields set once during parsing | Read of `src/parser/templ.js:23-36` |
| Parser/resolver AST fields | `ImportSpec` carries both `_line/_col` (`Pos`) and path token `line/col` (`PathPos`); `Program` carries `Source` (for diagnostic line text) and `UnclaimedEmbeds []EmbedRef{Directive, InFunc}` (immutable replacement for JS's `d.inFunc = true`); `VarSpec` carries `Embeds []*EmbedDirective`; `TypeDecl` and embedded `PointerType`/`TypeName`/`GenericTypeName` carry `Pos` | `src/parser/index.js:159-188`, `src/parser/declarations.js:336-337,365-377`, `src/parser/types.js:174-175,307-315` |
| Layer guard | `internal/ast` → `internal/token` is a layer-8 → layer-8 edge (same-layer edges are allowed by `01-prep/04` `check-go-layers.js`, and cycles remain banned) | `01-prep/04` *C. Go Architecture Layer Guard* |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/token`
```go
package token

// Pos: Line and Col (1-based UTF-16 code units, src/lexer/lexer.js:247-256) are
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
	Raw       string // set on every numeric token (INT/FLOAT/IMAG, excl. rune literals), matching JS `raw`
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
Immutable after parsing. Every field the JS **parser** sets, including its `_`-prefixed ones (`_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_bodyless`, `_namedReturns`, `_assignNode`, `_emptyStmt`) and `raw` on `BasicLit`/`ImagLit`, is an ordinary struct field set once by the parser. Fields later stages write onto JS nodes (`_type`, `_index`, …) are never AST fields: `03-checker/01`'s `Info` side-table holds them. To keep nodes immutable and cycle-free:
- **`_spread`:** `CallExpr` carries `Spread []bool` (parallel to `Args`, nil when no arg has `...`) instead of mutating `Expr` nodes; `MarshalParityJSON` attaches `"_spread": true` on the serialized argument object when `Spread[i]` is true.
- **`_namedReturns`:** `NamedReturn{Name string; Type TypeNode}` lives as `NamedReturns []NamedReturn` on each signature holder (`FuncDecl`, `MethodDecl`, `FuncLit`, `FuncType`, `InterfaceMethod`) rather than mutating the returned `TypeNode` into a self-cycle. In `MarshalParityJSON`, when `NamedReturns` is non-empty, it emits `"_namedReturns"` on the return type object (and omits nested `"_namedReturns"` inside each entry's `"type"`, matching `02-frontend/06` `toParityJSON` breaking JS's single-named-return cycle).
- **Pre-parsed templ fields:** `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`, and `TemplAttr` carry the fields `TemplParser` attaches non-enumerably (`Expr Expr`, `Exprs []Expr`, `ExprError string`, `Raw bool`, `ForStmt *ForStmt`, `ForError string`; `TemplChildren` carries `Expr` and `ExprError`, `src/parser/templ.js:238-243`).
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

// Directives: exactly the JS lexer's side channels (src/lexer/lexer.js:814-818).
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
// MarshalParityJSON omits Program.Filename, Program.Source, and EmbedDirective.TokIndex,
// emits "embeds" (VarSpec.Embeds) and "unclaimedEmbeds" (Program.UnclaimedEmbeds with
// inFunc), and matches 02-frontend/06 toParityJSON verbatim.
// MarshalDirectivesJSON (for 02-frontend/04a) keeps "_tok", "line", "col", "patterns",
// and optional "error", with intrinsics/natives as [[line, name], ...].
func MarshalParityJSON(n Node) ([]byte, error)
func MarshalDirectivesJSON(d *Directives) ([]byte, error)
```
`VarSpec` carries `Embeds []*EmbedDirective` for top-level `//go:embed` directives attached by `TokIndex`; `Block` carries `EmptyStmt bool` (`_emptyStmt` for empty `;`); `BasicLit` carries `Raw string` and `Rune bool`; `ImagLit` carries `Raw string`.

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

- [ ] Task 1: `Pos`, `UTF16Len`, `Kind` for all 81 `T.*`, `String`/`MarshalText`, `LookupIdent`
  - Files: `internal/token/token.go`
  - Test: `internal/token/token_test.go` (all 81 `T.*` strings from `src/lexer/tokens.js`, every keyword of `KEYWORDS` round-trips, non-keywords → IDENT, `UTF16Len` for ASCII/BMP/astral, `json.Marshal` of a `Kind` is the JS string)
  - Done when: `go test -v ./internal/token` passes
- [ ] Task 2: templ `Kind`s, `IsVoidElement`, `Token`/`Element`/`Attr`/`ValueKind`
  - Files: `internal/token/templ_token.go`
  - Test: `internal/token/templ_token_test.go` (17 `TT.*` strings, 14 void tags, struct construction for each `ValueKind`, nameless `ref` attr)
  - Done when: `go test -v ./internal/token` passes
- [ ] Task 3: token `MarshalParityJSON` (incl. invalid-UTF-8 `\udcXX` surrogate escaping)
  - Files: `internal/token/json.go`
  - Test: `internal/token/json_test.go` (parity JSON for each `ValueKind`, a nameless `ref` attr, `rune`/`raw` present only when set, `"\xff"` → `"\udcff"`, `"\xc3\xa9"` → `"é"`, `-count=5` byte-identical)
  - Done when: `go test -count=5 -v ./internal/token` passes
- [ ] Task 4: `Node` and marker interfaces, shared position base, `Directives` and its types (`TargetDirective`, `LineDirective`, `EmbedDirective`, `EmbedRef`), `IntrinsicAt`/`NativeAt`
  - Files: `internal/ast/ast.go`, `internal/ast/directives.go`
  - Test: `internal/ast/directives_test.go` (sorted lookup, missing line, forwarded entry); `node scripts/check-go-layers.js` passes for `internal/ast` → `internal/token`
  - Done when: `go test -v ./internal/ast` and `node scripts/check-go-layers.js` pass
- [ ] Task 5: the 10 declaration kinds incl. `Program` (`Source`, `UnclaimedEmbeds`), `ImportSpec` (`Pos` + `PathPos`), `VarSpec` (`Embeds`), `ConstSpec` (`Pos`, `src/parser/declarations.js:432,440,453`), `TypeDecl` (`Pos`), `TemplDecl`/`CssDecl` (`Pos` holding `{Line: ...}`, `src/parser/templ.js:170,178`), and `NamedReturns` on `FuncDecl`/`MethodDecl`
  - Files: `internal/ast/decls.go`
  - Test: `internal/ast/decls_test.go` (each kind's `Kind()` string, `Pos()`/`End()`, `Decl` conformance)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 6: the 13 type-node kinds (incl. `NamedReturns` on `FuncType`/`InterfaceMethod`, `Pos` on `UnionTerm` at `src/parser/types.js:116`, and `Pos` on embedded `PointerType`/`TypeName`/`GenericTypeName`)
  - Files: `internal/ast/types.go`
  - Test: `internal/ast/types_test.go` (each kind's `Kind()`, interface conformance incl. kinds that are both `TypeNode` and `Expr`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 7: the 14 statement kinds (incl. `Block.EmptyStmt`)
  - Files: `internal/ast/stmts.go`
  - Test: `internal/ast/stmts_test.go` (each kind's `Kind()`, `Stmt` conformance, `Block.EmptyStmt`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 8: the 18 expression kinds (incl. `BasicLit.Raw`, `BasicLit.Rune` at `src/parser/expressions.js:472`, `ImagLit.Raw`, `CallExpr.Spread`, `FuncLit.NamedReturns`)
  - Files: `internal/ast/exprs.go`
  - Test: `internal/ast/exprs_test.go` (each kind's `Kind()`, `Expr` conformance, `AwaitExpr`, `CallExpr.Spread`, `BasicLit.Rune`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 9: the 9 templ kinds (incl. pre-parsed `Expr`/`Exprs`/`ExprError`/`Raw`/`ForStmt`/`ForError`, `TemplChildren.{Expr,ExprError}`, and `TemplAttr.{Expr,ExprError}`)
  - Files: `internal/ast/templ.go`
  - Test: `internal/ast/templ_test.go` (each kind's `Kind()`, `TemplNode` conformance, pre-parsed fields)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 10: `MarshalParityJSON` core writer/helpers + `MarshalDirectivesJSON` (keeping `_tok`)
  - Files: `internal/ast/json.go`
  - Test: `internal/ast/json_core_test.go` (directives JSON shape matching JS side channels incl. `_tok`, `intrinsics`/`natives` pairs, `-count=5` byte-identical)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 11: `MarshalParityJSON` for the 10 decl kinds (incl. cycle-free single-named-return `_namedReturns`, `embeds`/`unclaimedEmbeds`, omitting `Program.Filename`/`Program.Source`/`EmbedDirective.TokIndex`)
  - Files: `internal/ast/json_decls.go`
  - Test: `internal/ast/json_decls_test.go` (all 10 decl kinds, single named return without cycle, `embeds`/`unclaimedEmbeds` shape, omitted fields absent)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 12: `MarshalParityJSON` for the 13 type kinds
  - Files: `internal/ast/json_types.go`
  - Test: `internal/ast/json_types_test.go` (all 13 type kinds incl. `UnionTerm`, embedded `Pos`, `NamedReturns` on `FuncType`/`InterfaceMethod`)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 13: `MarshalParityJSON` for the 14 stmt kinds (incl. `Block.EmptyStmt`)
  - Files: `internal/ast/json_stmts.go`
  - Test: `internal/ast/json_stmts_test.go` (all 14 stmt kinds incl. `Block.EmptyStmt`, determinism)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 14: `MarshalParityJSON` for the 18 expr kinds (incl. `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw`/`CallExpr.Spread`)
  - Files: `internal/ast/json_exprs.go`
  - Test: `internal/ast/json_exprs_test.go` (all 18 expr kinds incl. `CallExpr.Spread` attaching `"_spread": true`, `BasicLit.Rune`)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 15: `MarshalParityJSON` for the 9 templ kinds + full 64-kind determinism table
  - Files: `internal/ast/json_templ.go`
  - Test: `internal/ast/json_test.go` (full 64-kind table serializes with `"kind"` first and exact JS key names, incl. pre-parsed templ fields; `-count=5` byte-identical)
  - Done when: `go test -race -count=5 -v ./internal/ast` and `node scripts/check-go-layers.js` pass
