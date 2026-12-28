# Tokens & Immutable AST in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [11-dual-compiler-harness-and-ci-plan.md](../01-prep/11-dual-compiler-harness-and-ci-plan.md) (Go module, layer guard, daemon, CI/hooks). Prerequisite for [02-types-model-plan.md](02-types-model-plan.md), [04-go-lexer-plan.md](04-go-lexer-plan.md), [05-templ-lexer-plan.md](05-templ-lexer-plan.md), and [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md)–[10-package-resolver-plan.md](10-package-resolver-plan.md) (`internal/parser`, `internal/resolver`). v2.3.0 is released at `383e69e2`. Reviewed 2026-12-20, re-audited 2026-12-26 on `383e69e2`, and reviewed 2026-12-27 on `8548a7f9` (`src/lexer/` and `src/parser/` unchanged since `383e69e2`); includes the AST/directive contract additions required by `02-frontend/06–10` and v2.3.0 `06-hardening-2` (`UnclaimedEmbeds`, `VarSpec.Embeds`, `Program.Source`, `ImportSpec.PathPos`, `EmbedDirective.TokIndex`, `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw`, `Block.EmptyStmt`, `TypeDecl.Pos`, `Pos` on every `TypeNode` and statement-position `VarDecl`/`ConstDecl`/`TypeDecl`, `CallExpr.Spread`, cycle-free `NamedReturns`, shared `\udcXX`/non-HTML-escaped parity string encoding, and pre-parsed templ fields). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build the leaf syntax packages `internal/token` and `internal/ast` in Go with zero AST mutation after parsing, exact JS token-kind/value/UTF-16 position representation, directive side-channel structs matching `src/lexer/`, and deterministic parity JSON for all 64 parser node kinds.

**Done means:**
- `go vet . ./cmd/... ./internal/...` and `go test -race -count=5 ./internal/token/... ./internal/ast/...` pass with deterministic output.
- `internal/token.MarshalParityJSON` reproduces every JS `Token` shape (`ValueText`, `ValueTokens`, `ValueElement`, `ValueNull`, `rune`, `raw`, invalid-UTF-8 `\udcXX` escapes, literal `<`/`>`/`&` without `encoding/json` HTML escaping).
- `internal/ast.MarshalParityJSON` serializes all 64 parser node kinds with `"kind"` first, exact JS field/null/omission rules, `\udcXX` string escaping, and deterministic field order; `MarshalDirectivesJSON` matches the JS lexer's side-channel shape.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Token kinds (`T.*` and `TT.*`), UTF-16 `Pos`, polymorphic templ token values, parity JSON; immutable AST structs for all 64 parser node kinds, `Directives` side-channel structs, deterministic AST/directives JSON | `internal/token`, `internal/ast` | |
| **Excluded: runtime / platform** | Using `go/token` or `go/ast` | Custom types keep `async`/`await`, `.templ`, `css`, `//gofront:*`, UTF-16 columns | Go's stdlib scanner/AST count bytes and reject GoFront extensions |
| **Excluded: deferred** | Kinds created after parsing | `EmbedData` (`src/lower/globals.js:63`), `RangeValue` (`src/typechecker/statements.js:54`), `GlobalZeroInit`, `NilCheckStmt`, `Signature`, `TemplMount` (backends) | Owned by the checker/lowering/backend plans that create them (Stages `03-checker`–`07-wasm-backend`) |
| **Excluded: deferred** | Collecting `//go:build` lines or comment groups | — | JS lexer has neither; user decision 2026-12-20 |
| **Excluded: deferred** | Type model, stdlib tables, and lexers | [02-types-model-plan.md](02-types-model-plan.md), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [04-go-lexer-plan.md](04-go-lexer-plan.md), [05-templ-lexer-plan.md](05-templ-lexer-plan.md) | Split so every plan stays ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (`src/lexer/` and `src/parser/` unchanged since tag `2.3.0` `383e69e2`; audited 2026-12-27; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Token fields | `Token{type, value, line, col}` (`src/lexer/tokens.js:98-108`); rune literals are `INT` tokens with `value` = decimal code point and `rune: true` (`src/lexer/lexer.js:786-788`), read by `src/parser/expressions.js:472`. Every numeric literal (`INT`/`FLOAT`/`IMAG`, incl. leading-dot `.5`/`.5i`, excl. rune literals) also carries `raw` (`src/lexer/lexer.js:796,903`) | Probe `x := 'a'` → `INT:"97"@1:6[rune]`; probe `017` → `INT:"0o17"@1:1[raw="017"]` |
| Kind strings & `T.NEW` | `T.*` has **81** values (the JS token `type` strings: `"func"`, `"+"`, `"IDENT"`, `"EOF"`). `T.NEW = "new"` is in `T` (`src/lexer/tokens.js:35`), **not** in `KEYWORDS` (27 entries, `src/lexer/lexer.js:29-57`), so `LookupIdent("new")` must return `IDENT`. A Go `Kind uint16` marshals as a number (`{"type":3}`), so parity needs `MarshalText` | `src/lexer/tokens.js:5-95` (`Object.keys(T).length === 81`); Node probe `new Lexer("new").tokenize()[0]` → `IDENT:"new"` |
| Templ values | `value` is polymorphic: `HTML_OPEN`/`HTML_SELF` → `{tag, attrs}` with attr kinds `static` (name, value), `expr`/`cond-bool` (name, tokens), `bool` (name), `ref` (value, **no name**); `TEMPL_EXPR`/`COMP`/`IF`/`FOR`/`SWITCH`/`CASE` → Go token arrays; `TEMPL_ELSE`/`TEMPL_DEFAULT` → `null`; `TEMPL_CHILDREN` → slot name. `VOID_ELEMENTS` has 14 tags, `TT` 17 kinds | `src/lexer/templ-lexer.js:22-57,201-202,604-684,744-845` |
| Invalid UTF-8 & JS JSON string escaping | `\xNN`/octal runs in string literals **and** `//go:embed` quoted patterns decode via `decodeRawBytes` (`src/lexer/lexer.js:120-139,206,385-394`): invalid bytes (incl. truncated, overlong `0xc0 0xaf`, UTF-8 surrogates `0xed 0xa0 0x80`) become lone surrogates U+DC00+byte. Go `encoding/json` turns invalid UTF-8 into `\ufffd` and HTML-escapes `<`/`>`/`&` (plus U+2028/U+2029), breaking both `token.MarshalParityJSON` (e.g. `STRING`, `<`, `&`) and `ast.MarshalParityJSON` / `ast.MarshalDirectivesJSON` (`BasicLit.Value`, `ImportSpec.Path`, `EmbedDirective.Patterns`) | Node probes: `new Lexer('"\xff"')`, `new Lexer('//go:embed "\xff"\npackage p')`, `decodeRawBytes([0xc0,0xaf])` → `"\udcc0\udcaf"`, `JSON.stringify("<>&\u2028\u2029")` |
| 64 AST kinds | 64 parser node kinds: 62 literal `kind: "…"` in `src/parser/` + `CssDecl`/`TemplDecl` via `_parseDecl` (`src/parser/templ.js:169-191`). The 7 lowercase kinds in `src/parser/type-param-split.js` are scanner states, not nodes | `grep -rhoE 'kind: *"[A-Z][A-Za-z]+"' src/parser \| sort -u` → 62; corpus walk of 109 `stdlib/`+`example/` files |
| Parser `_` & `raw` fields | The parser sets `_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_bodyless`, `_namedReturns`, `_assignNode`, `_emptyStmt`, `_targetDirective`, `_embedDirectives`, `_filename`, `_source`, plus `raw` on `BasicLit`/`ImagLit`: these are parse output, not later mutation (`_parenNode` and `_claimedEmbeds` are `Parser` instance state, never AST fields). `FuncDecl` emits `_bodyless` (even `false`) whenever `intrinsic` or `native` is set (`declarations.js:88-89`), omits `async` when false (unlike `FuncLit`, which always emits `async`), and `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl` set `_line` only (no `_col`) | Corpus AST walk + probes on `native`/`intrinsic`/`async`/`FuncLit` (`src/parser/declarations.js:48-98`, `src/parser/expressions.js:514`, `src/parser/templ.js:178`) |
| Dual-position nodes & ubiquitous `Pos` | `parseStmt` delegates `var`/`const`/`type` to `parseVarDecl`/`parseConstDecl`/`parseTypeDecl` and stamps `_line`/`_col` on them (`statements.js:52-56,97-110`); `CompositeLit.typeExpr` accepts `nil`, `Expr`, or `TypeNode` (`expressions.js:173-180,542-554`); `TypeExpr` is constructed as an `Expr`. Both `parseMapType` (`types.js:141-143`) and `_parseTypeSwitchTypeList` (`statements.js:397-400`) stamp `_line`/`_col` on **any** `TypeNode` (not just embedded `PointerType`/`TypeName`/`GenericTypeName`; corpus walk confirmed `InterfaceType` and `SliceType` carry `_line`/`_col` in `stdlib/`) | Read of `src/parser/{types,statements,expressions}.js`; Node AST probes on `map[[]int]string`, `switch x.(type)`, local `var`/`const`/`type` |
| `_namedReturns` self-cycle & mixed slots | Single named return (`func f() (r int)`) sets `retType._namedReturns = [{ name: "r", type: retType }]` (`src/parser/declarations.js:290`), creating a self-reference cycle in JS (14 sites in `stdlib/`). Mixed returns (`func f() (a int, string)`) set `name: null` on unnamed entries (`:266`). Go stores `NamedReturns []NamedReturn` (`Name == ""` → JSON `null`) on signature holders; `MarshalParityJSON` and `02-frontend/08` `toParityJSON` break the single-return self-cycle identically | Corpus walk of `stdlib/unicode/utf8/utf8.go` (14 cycles); `src/parser/declarations.js:250-294` |
| Templ pre-parsed fields | `TemplParser` attaches `expr`, `exprs`, `exprError`, `raw`, `forStmt`, `forError`, and `attr.expr`/`attr.exprError` as non-enumerable properties on templ AST nodes (`src/parser/templ.js:23-36`). Go templ structs hold these as ordinary immutable fields set once during parsing | Read of `src/parser/templ.js:23-36`; Node probe across all 9 templ kinds + 5 attr kinds |
| Parser/resolver AST fields | `ImportSpec` carries both `_line/_col` (`Pos`) and path token `line/col` (`PathPos`); `Program` carries `Source` (for diagnostic line text) and `UnclaimedEmbeds []EmbedRef{Directive, InFunc}` (immutable replacement for JS's `d.inFunc = true`); `VarSpec` carries `Embeds []*EmbedDirective`; `StructField.Tag` distinguishes absent (`nil` → JSON `null`) from empty tag `""` (`types.js:270`); `InterfaceType` carries optional `UnionConstraint` and `ExtraUnions` (`types.js:380-383`) | `src/parser/index.js:159-188`, `src/parser/declarations.js:336-337,365-377`, `src/parser/types.js:174-175,270,307-315,380-383` |
| Layer guard | `internal/ast` → `internal/token` is a layer-8 → layer-8 edge (same-layer edges are allowed by `01-prep/10` `check-go-layers.js`, and cycles remain banned) | `01-prep/10` *C. Go Architecture Layer Guard* |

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

func LookupIdent(s string) Kind      // 27 KEYWORDS (src/lexer/lexer.js:29-57) or IDENT (note: "new" -> IDENT, not NEW)
func IsVoidElement(tag string) bool  // the 14 VOID_ELEMENTS

// AppendParityString appends s as a JS JSON.stringify string literal: escapes
// `"`, `\`, `\b`, `\f`, `\n`, `\r`, `\t`, and `< 0x20` as `\u00XX`; keeps
// `<`, `>`, `&`, U+2028/U+2029 unescaped; re-encodes each byte of any invalid
// UTF-8 sequence as `\udcXX` (U+DC00+byte, matching decodeRawBytes).
// Shared by token.MarshalParityJSON and ast.MarshalParityJSON/MarshalDirectivesJSON.
func AppendParityString(dst []byte, s string) []byte

// JS-shaped tokens: {"type","value","line","col"} plus "rune":true / "raw" when
// set; value is a string, token array ([] when empty), {tag, attrs} object
// (attrs [] when empty), or null per ValueKind. Uses AppendParityString so
// STRING values emit \udcXX for invalid UTF-8 and operators like "<"/"&" stay unescaped.
func MarshalParityJSON(toks []Token) ([]byte, error)
```

#### B. `internal/ast`
Immutable after parsing. Every field the JS **parser** sets, including its `_`-prefixed ones (`_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_bodyless`, `_namedReturns`, `_assignNode`, `_emptyStmt`) and `raw` on `BasicLit`/`ImagLit`, is an ordinary struct field set once by the parser. Fields later stages write onto JS nodes (`_type`, `_index`, …) are never AST fields: `03-checker/01`'s `Info` side-table holds them. To keep nodes immutable and cycle-free:
- **Shared position base (`NodePos`):** Every AST node embeds `NodePos{StartPos, EndPos token.Pos}` (implementing `Pos()`/`End()`). `SetStartPos(n Node, pos token.Pos)` lets `internal/parser` stamp start positions once during construction on any `Node` (`parseStmt`, `parsePrimary`, `at`, `parseMapType`, `_parseTypeSwitchTypeList`) without a 64-way type switch in the parser. In `MarshalParityJSON`, every node emits `"_line"` when `StartPos.Line != 0` and `"_col"` when `StartPos.Col != 0` (covering `_line`-only decls `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl`, statement-position `VarDecl`/`ConstDecl`/`TypeDecl`/`Block`, and `Pos`-stamped `TypeNode`s uniformly).
- **Dual-position interfaces:** `VarDecl`, `ConstDecl`, and `TypeDecl` implement both `Decl` and `Stmt` (`statements.js:52-56`); `TypeExpr` implements both `TypeNode` and `Expr`; `CompositeLit.TypeExpr` has type `Node` (`nil` for elided type, `Expr`, or `TypeNode`, matching `expressions.js:173-180,542-554`).
- **`_spread`:** `CallExpr` carries `Spread []bool` (parallel to `Args`, nil when no arg has `...`) instead of mutating `Expr` nodes; `MarshalParityJSON` attaches `"_spread": true` on the serialized argument object when `Spread[i]` is true.
- **`_namedReturns`:** `NamedReturn{Name string; Type TypeNode}` lives as `NamedReturns []NamedReturn` on each signature holder (`FuncDecl`, `MethodDecl`, `FuncLit`, `FuncType`, `InterfaceMethod`) rather than mutating the returned `TypeNode` into a self-cycle. `Name == ""` represents an unnamed slot in a mixed return list `(a int, string)` and serializes as `"name": null`. In `MarshalParityJSON`, when `NamedReturns` is non-empty, it emits `"_namedReturns"` on the return type object (and omits nested `"_namedReturns"` inside each entry's `"type"`, matching `02-frontend/08` `toParityJSON` breaking JS's single-named-return cycle).
- **Pre-parsed templ fields:** `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`, and `TemplAttr` carry the fields `TemplParser` attaches non-enumerably (`Expr Expr`, `Exprs []Expr`, `ExprError string`, `Raw bool`, `ForStmt *ForStmt`, `ForError string`; `TemplChildren` carries `Expr` and `ExprError`, `src/parser/templ.js:238-243`). Embedded `[]token.Token` fields serialize via `token.MarshalParityJSON`.
- **Parity JSON exactness rules (omission, `null` vs `[]`, and special fields):**
  - All string values in `MarshalParityJSON` and `MarshalDirectivesJSON` use `token.AppendParityString` (preserving `\udcXX` in `BasicLit.Value`, `ImportSpec.Path`, `StructField.Tag`, and `EmbedDirective.Patterns`, and avoiding `encoding/json` HTML escaping).
  - **Always `[]` when empty (never `null`):** `Program.{Imports,Decls,UnclaimedEmbeds}`, `ImportDecl.Imports`, `VarDecl.Decls`, `ConstDecl.Decls`, `VarSpec.{Names,NamePos}`, `ConstSpec.Names`, `FuncDecl`/`MethodDecl`/`FuncLit`/`FuncType`/`InterfaceMethod`/`TemplDecl`/`CssDecl` `Params`, `StructType.Fields`, `StructField.Names`, `InterfaceType.{Methods,Embeds}`, `TupleType.Types`, `GenericTypeName.TypeArgs`, `UnionConstraint.Terms`, `Block.Stmts`, `ReturnStmt.Values`, `AssignStmt`/`DefineStmt` `LHS`/`RHS`, `SwitchStmt.Cases`, `CaseClause.Stmts`, `TypeSwitchStmt.Cases`, `TypeSwitchCase.Stmts`, `CallExpr.Args`, `CompositeLit.Elems`, `InstantiationExpr.TypeArgs`, `TemplElement.{Attrs,Children}`, `TemplIf.Then`, `TemplFor.Body`, `TemplSwitch.Cases`, `TemplCase.Body`, `TemplDecl.Body`, `EmbedDirective.Patterns`, `Directives.{Intrinsics,Natives,Embeds}`.
  - **Nullable slices (`null` when `nil`):** `FuncDecl.TypeParams`, `TypeDecl.TypeParams`, `VarSpec.Value`, `CaseClause.List`, `TypeSwitchCase.Types`, `TemplIf.Else` (JSON key `"else_"`), `TemplCase.CaseTokens`.
  - **Conditional / always-present fields:**
    - `FuncDecl`: omit `"intrinsic"` / `"native"` when `""`; emit `"_bodyless"` (both `true` and `false`) **iff** `Intrinsic != "" || Native != ""` (`declarations.js:88-89`); omit `"async"` when `false`. `MethodDecl`: omit `"native"` when `""` and `"async"` when `false` (no `intrinsic`/`_bodyless`). `FuncLit`: always emit `"async"` (`true` or `false`, `expressions.js:514`).
    - `ArrayType`: when `InferLen` is true emit `"inferLen": true` (no `"size"`); otherwise emit `"size"` (no `"inferLen"`, `types.js:126-135`).
    - `StructField`: `Tag *string` (`nil` → `"tag": null`, non-nil → string incl. `""`); emit `"embedded": true` and `"embeddedName"` only when `Embedded` is true (`types.js:181-272`).
    - `InterfaceType`: omit `"unionConstraint"` when nil and `"extraUnions"` when empty (`types.js:380-383`).
    - `UnionTerm`: emit `"_line"`/`"_col"` only when `Pos.Line != 0` (`types.js:116,322,365`).
    - `Block`: omit `"_emptyStmt"` when `false`. `BranchStmt`: omit `"label"` when `""`. `BasicLit`: omit `"raw"` when `""` and `"rune"` when `false`. `ImagLit`: omit `"raw"` when `""`.
    - `VarSpec`: emit `"embeds"` only when `len(Embeds) > 0`; `Program`: always emit `"pkg"`, `"imports"`, `"decls"`, `"target"` (`null` when `""`), `"_targetDirective"` (`null` when nil), `"unclaimedEmbeds"` (`[]` when empty; item omits `"inFunc"` when `false`, omits `"error"` when `""`, omits `"_tok"`).
    - `TemplAttr`: switch on `Kind` (`"static"` → `kind,name,value`; `"bool"` → `kind,name`; `"ref"` → `kind,value`; `"expr"`/`"cond-bool"` → `kind,name,tokens,expr` + optional `exprError`). `TemplComponent`: always emit `"raw"`. `TemplCase`: omit `"exprs"` when nil (`default:` or error) and `"exprError"` when `""`.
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

type NodePos struct {
	StartPos token.Pos
	EndPos   token.Pos
}
func (p *NodePos) Pos() token.Pos { return p.StartPos }
func (p *NodePos) End() token.Pos { return p.EndPos }

// SetStartPos sets StartPos once during parser construction on any Node embedding NodePos.
func SetStartPos(n Node, pos token.Pos)

type Param struct {
	Name     string
	Type     TypeNode
	Variadic bool
}
type NamedReturn struct {
	Name string // "" for unnamed slot in mixed returns `(a int, string)` -> JSON null
	Type TypeNode
}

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
	NodePos
	Filename        string
	Source          string           // source text for diagnostic context lines (trackImport/defineUntypedImport)
	Package         *PackageDecl
	Imports         []*ImportDecl
	Decls           []Decl
	Target          string           // tokens.target ("" = none)
	TargetDirective *TargetDirective // Program._targetDirective
	UnclaimedEmbeds []EmbedRef       // Program._embedDirectives (unclaimed by any top-level var)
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
// optional inFunc), and matches 02-frontend/08 toParityJSON verbatim.
// MarshalDirectivesJSON (for 02-frontend/04) emits {"target", "targetDirective",
// "intrinsics", "natives", "embedDirectives"} keeping "_tok", "line", "col",
// "patterns", and optional "error", with intrinsics/natives as [[line, name], ...].
func MarshalParityJSON(n Node) ([]byte, error)
func MarshalDirectivesJSON(d *Directives) ([]byte, error)
```
`VarSpec` carries `Embeds []*EmbedDirective` for top-level `//go:embed` directives attached by `TokIndex`; `Block` carries `EmptyStmt bool` (`_emptyStmt` for empty `;`); `BasicLit` carries `Raw string` and `Rune bool`; `ImagLit` carries `Raw string`.

The 64 kinds and their files (marker interfaces follow where the JS parser places each kind; a kind used in two positions implements both):
- `decls.go` (10): `Program`, `PackageDecl`, `ImportDecl`, `FuncDecl`, `MethodDecl`, `VarDecl` (`Decl`+`Stmt`), `ConstDecl` (`Decl`+`Stmt`), `TypeDecl` (`Decl`+`Stmt`), `CssDecl`, `TemplDecl`.
- `types.go` (13): `ArrayType`, `SliceType`, `MapType`, `PointerType`, `FuncType`, `StructType`, `InterfaceType`, `TupleType`, `TypeName`, `GenericTypeName`, `TypeParam`, `UnionConstraint`, `TypeExpr` (`TypeNode`+`Expr`).
- `stmts.go` (14): `Block`, `IfStmt`, `ForStmt`, `ReturnStmt`, `BranchStmt`, `AssignStmt`, `DefineStmt`, `IncDecStmt`, `ExprStmt`, `SwitchStmt`, `CaseClause`, `TypeSwitchStmt`, `LabeledStmt`, `DeferStmt`.
- `exprs.go` (18): `Ident`, `BasicLit`, `ImagLit`, `UnaryExpr`, `BinaryExpr`, `CallExpr`, `SelectorExpr`, `IndexExpr`, `SliceExpr`, `CompositeLit`, `KeyValueExpr`, `FuncLit`, `AwaitExpr`, `TypeAssertExpr`, `TypeConversion`, `InstantiationExpr`, `RangeExpr`, `TypeSwitchExpr`.
- `templ.go` (9): `TemplElement`, `TemplText`, `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`.

Field sets come from the JS constructors (`src/parser/*.js`; `src/parser/templ.js:8-17` for templ nodes).

### 2. Invariants & Safety Bounds
- Layers: `internal/token` and `internal/ast` at layer 8 (`internal/ast` → `internal/token`, never `internal/token` → `internal/ast`).
- Columns count UTF-16 code units everywhere (`01-prep/10` *Source positions*).
- Go maps are lookup-only; `MarshalParityJSON` and `MarshalDirectivesJSON` produce byte-identical output across `go test -count=5`.
- AST nodes and tokens are never mutated after parsing completes.

### 3. Edge Cases & Error Handling
- Invalid bytes from escapes (`"\xff"`, `"\xc3\x28"`, `"\xc0\xaf"`, `"\xed\xa0\x80"`, `"\xe9\x80"`): Go `Token.Value`, `BasicLit.Value`, and `EmbedDirective.Patterns` hold the raw bytes; `token.AppendParityString` emits `\udcff`, `\udcc3(`, `\udcc0\udcaf`, `\udced\udca0\udc80`, `\udce9\udc80`, while valid UTF-8 runs (`"\xc3\xa9"`, `"\xf0\x9f\x98\x80"`) serialize as `"é"` / `"😀"`, and `<`/`>`/`&`/U+2028/U+2029 stay unescaped.
- `TargetDirective.Pos` carries 1-based line and UTF-16 col; `EmbedDirective.TokIndex` is `-1` for misplaced directives.
- `MarshalParityJSON(nil)` returns `"null"` (no panic); `MarshalDirectivesJSON(nil)` returns `null` (matching `TemplLexer` returning `nil` directives in `02-frontend/05`).
- `StructField.Tag`: `nil` → JSON `null`; pointer to `""` (empty backtick tag `` ``) → JSON `""`.
- `FuncDecl` with `Native: "bar", Bodyless: false` still emits `"_bodyless": false` (matching `src/parser/declarations.js:88-89`), whereas a normal `FuncDecl` omits `"_bodyless"`.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Tasks 11–15 wire their serializers bottom-up (`types → exprs → stmts → decls → templ`) into `internal/ast/json.go`'s `writeNode` switch so every task compiles and tests realistic trees standalone with zero forward dependencies.

- [ ] Task 1: `Pos`, `UTF16Len`, `Kind` for all 81 `T.*`, `String`/`MarshalText`, `LookupIdent`
  - Files: `internal/token/token.go`
  - Test: `internal/token/token_test.go` (all 81 `T.*` strings from `src/lexer/tokens.js`, all 27 keywords of `KEYWORDS` round-trip, non-keywords incl. `"new"` → `IDENT`, `UTF16Len` for ASCII/BMP/astral, `json.Marshal` of a `Kind` is the JS string)
  - Done when: `go test -v ./internal/token` passes
- [ ] Task 2: templ `Kind`s, `IsVoidElement`, `Token`/`Element`/`Attr`/`ValueKind`
  - Files: `internal/token/templ_token.go`
  - Test: `internal/token/templ_token_test.go` (17 `TT.*` strings, 14 void tags, struct construction for each `ValueKind`, nameless `ref` attr)
  - Done when: `go test -v ./internal/token` passes
- [ ] Task 3: `AppendParityString` and token `MarshalParityJSON` (incl. invalid-UTF-8 `\udcXX` surrogate escaping and non-HTML-escaped `<`/`>`/`&`/U+2028/U+2029)
  - Files: `internal/token/json.go`
  - Test: `internal/token/json_test.go` (parity JSON for each `ValueKind` incl. empty `ValueTokens`/`ValueElement.Attrs` as `[]`, nameless `ref` attr, empty `static` attr `""`, `rune`/`raw` present only when set, `<`/`>`/`&` unescaped, `"\xff"` → `"\udcff"`, `"\xc3\x28"` → `"\udcc3("`, `"\xc0\xaf"` → `"\udcc0\udcaf"`, `"\xed\xa0\x80"` → `"\udced\udca0\udc80"`, `"\xc3\xa9"` → `"é"`, `-count=5` byte-identical)
  - Done when: `go test -count=5 -v ./internal/token` passes
- [ ] Task 4: `Node` and marker interfaces, `NodePos` + `SetStartPos`, `Param`/`NamedReturn`, `Directives` and its types (`TargetDirective`, `LineDirective`, `EmbedDirective`, `EmbedRef`), `IntrinsicAt`/`NativeAt`
  - Files: `internal/ast/ast.go`, `internal/ast/directives.go`
  - Test: `internal/ast/directives_test.go` (sorted lookup, missing line, forwarded entry, `SetStartPos` updates `Pos()`); `node scripts/check-go-layers.js` passes for `internal/ast` → `internal/token`
  - Done when: `go test -v ./internal/ast` and `node scripts/check-go-layers.js` pass
- [ ] Task 5: the 10 declaration kinds incl. `Program` (`Source`, `UnclaimedEmbeds`), `ImportSpec` (`Pos` + `PathPos`), `VarDecl`/`ConstDecl`/`TypeDecl` implementing both `Decl` and `Stmt`, `VarSpec` (`Embeds`, `NamePos`), `ConstSpec` (`Pos`, `src/parser/declarations.js:432,440,453`), `TypeDecl` (`Pos`), `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl` (`Pos` holding `{Line: ...}`, `src/parser/declarations.js:61,90`, `src/parser/templ.js:170,178`), `FuncDecl` (`Intrinsic`, `Native`, `Bodyless`, `Async`), `MethodDecl` (`Native`, `Async`), and `NamedReturns` on `FuncDecl`/`MethodDecl`
  - Files: `internal/ast/decls.go`
  - Test: `internal/ast/decls_test.go` (each kind's `Kind()` string, `Pos()`/`End()`, `Decl` conformance, `VarDecl`/`ConstDecl`/`TypeDecl` `Stmt` conformance)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 6: the 13 type-node kinds (every `TypeNode` embeds `NodePos` for `parseMapType`/`_parseTypeSwitchTypeList`/embedded positions; `StructField.Tag` as `*string`; `InterfaceType.ExtraUnions`; `NamedReturns` on `FuncType`/`InterfaceMethod`; `Pos` on `UnionTerm` at `src/parser/types.js:116`; `TypeExpr` implements both `TypeNode` and `Expr`)
  - Files: `internal/ast/types.go`
  - Test: `internal/ast/types_test.go` (each kind's `Kind()`, `SetStartPos` on `SliceType`/`InterfaceType`/`PointerType`/`TypeName`/`GenericTypeName`, `TypeExpr` implements both `TypeNode` and `Expr`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 7: the 14 statement kinds (incl. `Block.EmptyStmt`, `TypeSwitchStmt.AssignNode` + `TypeSwitchCase`, `BranchStmt.Label`)
  - Files: `internal/ast/stmts.go`
  - Test: `internal/ast/stmts_test.go` (each kind's `Kind()`, `Stmt` conformance, `Block.EmptyStmt`, `SetStartPos`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 8: the 18 expression kinds (incl. `BasicLit.Raw`, `BasicLit.Rune` at `src/parser/expressions.js:472`, `ImagLit.Raw`, `CallExpr.Spread`, `CompositeLit.TypeExpr` as `Node`, `FuncLit.NamedReturns`/`Async`)
  - Files: `internal/ast/exprs.go`
  - Test: `internal/ast/exprs_test.go` (each kind's `Kind()`, `Expr` conformance, `AwaitExpr`, `CallExpr.Spread`, `CompositeLit` accepting both `Expr` and `TypeNode` `TypeExpr`, `BasicLit.Rune`)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 9: the 9 templ kinds (incl. pre-parsed `Expr`/`Exprs`/`ExprError`/`Raw`/`ForStmt`/`ForError`, `TemplChildren.{Expr,ExprError}`, and `TemplAttr.{Expr,ExprError}`)
  - Files: `internal/ast/templ.go`
  - Test: `internal/ast/templ_test.go` (each kind's `Kind()`, `TemplNode` conformance, pre-parsed fields)
  - Done when: `go test -v ./internal/ast` passes
- [ ] Task 10: `MarshalParityJSON` core writer/helpers (`writeNode` dispatch + `token.AppendParityString` + shared `_line`/`_col`/`_namedReturns` helpers) + `MarshalDirectivesJSON` (keeping `_tok`)
  - Files: `internal/ast/json.go`
  - Test: `internal/ast/json_core_test.go` (directives JSON shape `target`/`targetDirective`/`intrinsics`/`natives`/`embedDirectives` incl. `_tok`, `nil` directives → `null`, `EmbedDirective.Patterns` with invalid UTF-8 `"\xff"` → `"\udcff"`, `MarshalParityJSON(nil)` → `null`, unregistered node returns error, `-count=5` byte-identical)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 11: `MarshalParityJSON` for the 13 type kinds
  - Files: `internal/ast/json_types.go`, `internal/ast/json.go`
  - Test: `internal/ast/json_types_test.go` (all 13 type kinds: `ArrayType` `inferLen` vs `size`, `StructField` `tag: null` vs `""` and normal vs embedded fields, `InterfaceType` optional `unionConstraint`/`extraUnions`, `UnionTerm` with/without `Pos`, `Pos` on `SliceType`/`InterfaceType`/`PointerType`/`TypeName`/`GenericTypeName`, `NamedReturns` on `FuncType`/`InterfaceMethod` incl. single-return cycle break and mixed `Name == ""` → `null`)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 12: `MarshalParityJSON` for the 18 expr kinds (incl. `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw`/`CallExpr.Spread`/`FuncLit.Async`)
  - Files: `internal/ast/json_exprs.go`, `internal/ast/json.go`
  - Test: `internal/ast/json_exprs_test.go` (all 18 expr kinds incl. `CallExpr.Spread` attaching `"_spread": true`, `BasicLit.Rune` omitting `raw`, `BasicLit` string `"\xff"` → `"\udcff"`, `FuncLit` always emitting `async`, `ArrayType.Size` expr, `CompositeLit` with `nil`/`Expr`/`TypeNode` `TypeExpr`)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 13: `MarshalParityJSON` for the 14 stmt kinds (incl. `Block.EmptyStmt`, `BranchStmt.Label`, `TypeSwitchStmt`)
  - Files: `internal/ast/json_stmts.go`, `internal/ast/json.go`
  - Test: `internal/ast/json_stmts_test.go` (all 14 stmt kinds incl. `Block` with/without `Pos` and `EmptyStmt`, `BranchStmt` with/without `label`, `CaseClause.List` `null` vs `[]`, `TypeSwitchStmt` with `Assign == ""` → `null` and `AssignNode`, `FuncLit` with `*Block` body, determinism)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 14: `MarshalParityJSON` for the 10 decl kinds (incl. cycle-free single-named-return `_namedReturns`, `FuncDecl._bodyless`, `embeds`/`unclaimedEmbeds`, statement-position `VarDecl`/`ConstDecl` `Pos`, omitting `Program.Filename`/`Program.Source`/`EmbedDirective.TokIndex`)
  - Files: `internal/ast/json_decls.go`, `internal/ast/json.go`
  - Test: `internal/ast/json_decls_test.go` (all 10 decl kinds: single/multi/mixed named returns without cycle, `FuncDecl` `_bodyless: false` on `native` with body vs omitted on plain func, `FuncDecl`/`MethodDecl` optional `async` and `_line`-only, `VarDecl`/`ConstDecl` with/without `Pos`, `embeds`/`unclaimedEmbeds` shape incl. `inFunc`, omitted fields absent)
  - Done when: `go test -race -count=5 -v ./internal/ast` passes
- [ ] Task 15: `MarshalParityJSON` for the 9 templ kinds + full 64-kind determinism table
  - Files: `internal/ast/json_templ.go`, `internal/ast/json.go`
  - Test: `internal/ast/json_test.go` (all 9 templ kinds incl. `TemplIf` `"else_"` `null`/array, `TemplCase` `default` vs multi-case `exprs` vs `exprError`, `TemplFor` `forStmt`/`forError`, `TemplComponent` `raw`, all 5 `TemplAttr` kinds, embedded `[]token.Token` via `token.MarshalParityJSON`; full 64-kind table serializes with `"kind"` first and exact JS key names; `-count=5` byte-identical)
  - Done when: `go test -race -count=5 -v ./internal/ast`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
