# Tokens & Immutable AST in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [11-dual-compiler-harness-and-ci-plan.md](../01-prep/11-dual-compiler-harness-and-ci-plan.md) (Go module, layer guard, daemon, CI/hooks). Prerequisite for [02-types-model-plan.md](02-types-model-plan.md), [04-go-lexer-plan.md](04-go-lexer-plan.md), [05-templ-lexer-plan.md](05-templ-lexer-plan.md), and [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md)–[10-package-resolver-plan.md](10-package-resolver-plan.md) (`internal/parser`, `internal/resolver`). v2.3.0 is released at `383e69e2`; re-audited on `a14b8df1` (`src/lexer/` and `src/parser/` unchanged since `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, and concrete test assertions. Includes the AST/directive contract additions required by `02-frontend/06–10` and v2.3.0 `06-hardening-2` (`UnclaimedEmbeds`, `VarSpec.Embeds`, `Program.Source`, `ImportSpec.PathPos`, `EmbedDirective.TokIndex`, `BasicLit.Raw`/`BasicLit.Rune`/`ImagLit.Raw`, `Block.EmptyStmt`, `TypeDecl.Pos`, `Pos` on every `TypeNode` and statement-position `VarDecl`/`ConstDecl`/`TypeDecl`, `CallExpr.Spread`, cycle-free `NamedReturns`, shared `\udcXX`/non-HTML-escaped parity string encoding, and pre-parsed templ fields). **Model tier:** Qwen4.  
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
| **Excluded: deferred** | Kinds created after parsing | `EmbedData` (`src/lower/globals.js` `lowerEmbeds`), `RangeValue` (`src/typechecker/statements.js`), `GlobalZeroInit`, `NilCheckStmt`, `Signature`, `TemplMount` (backends) | Owned by the checker/lowering/backend plans that create them (Stages `03-checker`–`07-wasm-backend`) |
| **Excluded: deferred** | Collecting `//go:build` lines or comment groups | — | JS lexer has neither; user decision 2026-12-20 |
| **Excluded: deferred** | Type model, stdlib tables, and lexers | [02-types-model-plan.md](02-types-model-plan.md), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [04-go-lexer-plan.md](04-go-lexer-plan.md), [05-templ-lexer-plan.md](05-templ-lexer-plan.md) | Split so every plan stays ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/lexer/` and `src/parser/` unchanged since tag `2.3.0` `383e69e2`; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Token fields | `Token{type, value, line, col}` (`src/lexer/tokens.js` `Token`); rune literals are `INT` tokens with `value` = decimal code point and `rune: true` (`src/lexer/lexer.js` `tokenize`), read by `src/parser/expressions.js` `_parsePrimary`. Every numeric literal (`INT`/`FLOAT`/`IMAG`, incl. leading-dot `.5`/`.5i`, excl. rune literals) also carries `raw` (`src/lexer/lexer.js` `tokenize`, `readNumber`) | Probe `x := 'a'` → `INT:"97"@1:6[rune]`; probe `017` → `INT:"0o17"@1:1[raw="017"]` |
| Kind strings & `T.NEW` | `T.*` has **81** values (the JS token `type` strings: `"func"`, `"+"`, `"IDENT"`, `"EOF"`). `T.NEW = "new"` is in `T` (`src/lexer/tokens.js` `T`), **not** in `KEYWORDS` (27 entries, `src/lexer/lexer.js` `KEYWORDS`), so `LookupIdent("new")` must return `IDENT`. A Go `Kind uint16` marshals as a number (`{"type":3}`), so parity needs `MarshalText` | `src/lexer/tokens.js` (`Object.keys(T).length === 81`); Node probe `new Lexer("new").tokenize()[0]` → `IDENT:"new"` |
| Templ values | `value` is polymorphic: `HTML_OPEN`/`HTML_SELF` → `{tag, attrs}` with attr kinds `static` (name, value), `expr`/`cond-bool` (name, tokens), `bool` (name), `ref` (value, **no name**); `TEMPL_EXPR`/`COMP`/`IF`/`FOR`/`SWITCH`/`CASE` → Go token arrays; `TEMPL_ELSE`/`TEMPL_DEFAULT` → `null`; `TEMPL_CHILDREN` → slot name. `VOID_ELEMENTS` has 14 tags, `TT` 17 kinds | `src/lexer/templ-lexer.js` (`VOID_ELEMENTS`, `TT`, `_lexHtmlOpenTag`, `_lexBraceExprOrControl`, `_lexTemplComponent`, `_lexTemplIf`, `_lexTemplFor`, `_lexTemplSwitch`) |
| Invalid UTF-8 & JS JSON string escaping | `\xNN`/octal runs in string literals **and** `//go:embed` quoted patterns decode via `decodeRawBytes` (`src/lexer/lexer.js` `decodeRawBytes`, `unquoteGoString`, `readStringEscape`): invalid bytes (incl. truncated, overlong `0xc0 0xaf`, UTF-8 surrogates `0xed 0xa0 0x80`) become lone surrogates U+DC00+byte. Go `encoding/json` turns invalid UTF-8 into `\ufffd` and HTML-escapes `<`/`>`/`&` (plus U+2028/U+2029), breaking both `token.MarshalParityJSON` (e.g. `STRING`, `<`, `&`) and `ast.MarshalParityJSON` / `ast.MarshalDirectivesJSON` (`BasicLit.Value`, `ImportSpec.Path`, `EmbedDirective.Patterns`) | Node probes on `a14b8df1`: `decodeRawBytes([0xff])` → `"\udcff"`, `[0xc0,0xaf]` → `"\udcc0\udcaf"`, `[0xed,0xa0,0x80]` → `"\udced\udca0\udc80"`, `[0xf4,0x90,0x80,0x80]` → `"\udcf4\udc90\udc80\udc80"`, `[0xef,0xbf,0xbd]` → `"\ufffd"`, `JSON.stringify("<>&\u2028\u2029")` |
| 64 AST kinds | 64 parser node kinds: 62 literal `kind: "…"` in `src/parser/` + `CssDecl`/`TemplDecl` via `_parseDecl` (`src/parser/templ.js` `_parseDecl`, `parseCssDecl`, `parseTemplDecl`). The 7 lowercase kinds in `src/parser/type-param-split.js` are scanner states, not nodes | `grep -rhoE 'kind: *"[A-Z][A-Za-z]+"' src/parser \| sort -u` → 62; corpus walk of 109 `stdlib/`+`example/` files |
| Parser `_` & `raw` fields | The parser sets `_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_bodyless`, `_namedReturns`, `_assignNode`, `_emptyStmt`, `_targetDirective`, `_embedDirectives`, `_filename`, `_source`, plus `raw`/`rune` on `BasicLit` and `raw` on `ImagLit`: these are parse output, not later mutation (`_parenNode` and `_claimedEmbeds` are `Parser` instance state, never AST fields). `FuncDecl` emits `_bodyless` (even `false`) whenever `intrinsic` or `native` is set (`src/parser/declarations.js` `parseFuncOrMethod`), omits `async` when false (unlike `FuncLit`, which always emits `async` in `src/parser/expressions.js` `_parsePrimary`), and `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl` set `_line` only (no `_col`) | Corpus AST walk + probes on `native`/`intrinsic`/`async`/`FuncLit` (`src/parser/declarations.js` `parseFuncOrMethod`, `src/parser/expressions.js` `_parsePrimary`, `src/parser/templ.js` `_parseDecl`) |
| Dual-position nodes & ubiquitous `Pos` | `parseStmt` delegates `var`/`const`/`type` to `parseVarDecl`/`parseConstDecl`/`parseTypeDecl` and stamps `_line`/`_col` on them (`src/parser/statements.js` `PARSE_STMT_DELEGATE`, `parseStmt`); `CompositeLit.typeExpr` accepts `nil`, `Expr`, or `TypeNode` (`src/parser/expressions.js` `parsePostfix`, `_parsePrimary`); `TypeExpr` is constructed as an `Expr`. Both `parseMapType` (`src/parser/types.js`) and `_parseTypeSwitchTypeList` (`src/parser/statements.js`) stamp `_line`/`_col` on **any** `TypeNode` (not just embedded `PointerType`/`TypeName`/`GenericTypeName`; corpus walk confirmed `InterfaceType` and `SliceType` carry `_line`/`_col` in `stdlib/`) | Read of `src/parser/{types,statements,expressions}.js`; Node AST probes on `map[[]int]string`, `switch x.(type)`, local `var`/`const`/`type` |
| `_namedReturns` self-cycle & mixed slots | Single named return (`func f() (r int)`) sets `retType._namedReturns = [{ name: "r", type: retType }]` (`src/parser/declarations.js` `parseReturnType`), creating a self-reference cycle in JS (14 sites in `stdlib/`). Mixed returns (`func f() (a int, string)`) set `name: null` on unnamed entries. Go stores `NamedReturns []NamedReturn` (`Name == ""` → JSON `null`) on signature holders; `MarshalParityJSON` and `02-frontend/08` `toParityJSON` break the single-return self-cycle identically | Corpus walk of `stdlib/` (14 cycles total, incl. 1 in `stdlib/unicode/utf8/utf8.go`); `src/parser/declarations.js` `parseReturnType` |
| Templ pre-parsed fields | `TemplParser` attaches `expr`, `exprs`, `exprError`, `raw`, `forStmt`, `forError`, and `attr.expr`/`attr.exprError` as non-enumerable properties on templ AST nodes (`src/parser/templ.js` `attach`, `parseHtmlNode`, `templComponent`, `parseTemplIf`, `parseTemplFor`, `parseTemplSwitch`, `parseAttrExprs`). Go templ structs hold these as ordinary immutable fields set once during parsing | Read of `src/parser/templ.js`; Node probe across all 9 templ kinds + 5 attr kinds |
| Parser/resolver AST fields | `ImportSpec` carries both `_line/_col` (`Pos`) and path token `line/col` (`PathPos`), with `alias: null` when unaliased (`src/parser/index.js` `parseImport`); `Program` carries `Source` (for diagnostic line text) and `UnclaimedEmbeds []EmbedRef{Directive, InFunc}` (immutable replacement for JS's `d.inFunc = true`); `VarSpec` carries `Embeds []*EmbedDirective`; `StructField.Tag` distinguishes absent (`nil` → JSON `null`) from empty tag `""` (`src/parser/types.js` `parseStructType`); `InterfaceType` carries optional `UnionConstraint` and `ExtraUnions` (`src/parser/types.js` `parseInterfaceType`) | `src/parser/index.js` (`parse`, `parseImport`), `src/parser/declarations.js` (`_parseTypeSpec`, `_attachEmbeds`), `src/parser/types.js` (`parseStructType`, `parseInterfaceType`) |
| Layer guard | `internal/ast` → `internal/token` is a layer-8 → layer-8 edge (same-layer edges are allowed by `01-prep/10` `scripts/check-go-layers.js`, and cycles remain banned) | `01-prep/10` *C. Go Architecture Layer Guard* |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/token`
```go
package token

// Pos: Line and Col (1-based UTF-16 code units, matching src/lexer/lexer.js Lexer.advance)
// are compared by parity; File and Offset (0-based UTF-8 byte offset) are Go-only.
type Pos struct {
	File   string
	Line   int
	Col    int
	Offset int
}

func UTF16Len(r rune) int // 1 for BMP (r <= 0xFFFF), 2 for astral (r > 0xFFFF)

type Kind uint16 // every T.* (src/lexer/tokens.js) and TT.* (src/lexer/templ-lexer.js) value
func (k Kind) String() string               // the exact JS type string ("func", "+", "HTML_OPEN", "EOF")
func (k Kind) MarshalText() ([]byte, error) // []byte(k.String()), nil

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

func LookupIdent(s string) Kind      // 27 KEYWORDS (src/lexer/lexer.js) or IDENT (note: "new" -> IDENT, not NEW)
func IsVoidElement(tag string) bool  // the 14 VOID_ELEMENTS (src/lexer/templ-lexer.js)

// AppendParityString appends s as a JS JSON.stringify string literal: escapes
// `"`, `\`, `\b`, `\f`, `\n`, `\r`, `\t`, and `< 0x20` as `\u00xx`; keeps
// `<`, `>`, `&`, U+2028/U+2029 unescaped; re-encodes each byte of any invalid
// UTF-8 sequence as `\udcxx` (U+DC00+byte, matching decodeRawBytes).
// Shared by token.MarshalParityJSON and ast.MarshalParityJSON/MarshalDirectivesJSON.
func AppendParityString(dst []byte, s string) []byte

// JS-shaped tokens: {"type","value","line","col"} plus "rune":true / "raw" when
// set; value is a string, token array ([] when empty), {tag, attrs} object
// (attrs [] when empty), or null per ValueKind. Uses AppendParityString so
// STRING values emit \udcXX for invalid UTF-8 and operators like "<"/"&" stay unescaped.
func MarshalParityJSON(toks []Token) ([]byte, error)
```

#### B. `internal/ast`
Immutable after parsing. Every field the JS **parser** sets, including its `_`-prefixed ones (`_line`, `_col`, `_namePos`, `_embeds`, `_spread`, `_bodyless`, `_namedReturns`, `_assignNode`, `_emptyStmt`) and `raw`/`rune` on `BasicLit`/`ImagLit`, is an ordinary struct field set once by the parser. Fields later stages write onto JS nodes (`_type`, `_index`, …) are never AST fields: `03-checker/01`'s `Info` side-table holds them. To keep nodes immutable and cycle-free:
- **Shared position base (`NodePos`):** Every AST node embeds `NodePos{StartPos, EndPos token.Pos}` (implementing `Pos()`/`End()` and unexported `setStartPos(pos token.Pos)`). `SetStartPos(n Node, pos token.Pos)` uses an unexported interface assertion (`interface{ setStartPos(token.Pos) }`) so `internal/parser` stamps start positions once during construction on any `Node` without a 64-way type switch. In `MarshalParityJSON`, `writeNodeWithExtra` emits `"_line"` when `StartPos.Line != 0` and `"_col"` when `StartPos.Col != 0` uniformly for every node.
- **Dual-position interfaces:** `VarDecl`, `ConstDecl`, and `TypeDecl` implement both `Decl` and `Stmt` (`src/parser/statements.js` `PARSE_STMT_DELEGATE`); `TypeExpr` implements both `TypeNode` and `Expr`; `CompositeLit.TypeExpr` has type `Node` (`nil` for elided type, `Expr`, or `TypeNode`, matching `src/parser/expressions.js` `parsePostfix`/`_parsePrimary`).
- **`writeNodeWithExtra` for `_spread` & cycle-free `_namedReturns`:** `jsonWriter.writeNodeWithExtra(n Node, extra func())` writes `{`, `"kind":...`, dispatches to `writeNodeFields(n)` (which writes only interior fields), invokes `extra()` if non-nil, writes `_line`/`_col` from `n.Pos()`, and writes `}`.
  - `CallExpr` carries `Spread []bool` (parallel to `Args`, nil when no arg has `...`); arg `i` serializes via `writeNodeWithExtra(arg, func() { w.fieldBool("_spread", true) })` when `i < len(Spread) && Spread[i]`.
  - `NamedReturn{Name string; Type TypeNode}` lives as `NamedReturns []NamedReturn` on each signature holder (`FuncDecl`, `MethodDecl`, `FuncLit`, `FuncType`, `InterfaceMethod`). `writeReturnType(ret, named)` writes `null` when `ret == nil`, else `writeNodeWithExtra(ret, func() { w.writeNamedReturns(named) })` when `len(named) > 0`; inside `writeNamedReturns`, each entry serializes `r.Type` via plain `w.writeNode(r.Type)` (`extra == nil`), breaking the single-named-return self-cycle automatically.
- **Pre-parsed templ fields:** `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`, and `TemplAttr` carry the fields `TemplParser` attaches non-enumerably (`Expr`, `Exprs`, `ExprError`, `Raw`, `ForStmt`, `ForError`). Embedded `[]token.Token` fields serialize via `token.MarshalParityJSON`.
- **Parity JSON exactness rules (omission, `null` vs `[]`, and special fields):**
  - All string values in `MarshalParityJSON` and `MarshalDirectivesJSON` use `token.AppendParityString` (never `encoding/json.Marshal` or `jscompat.Stringify`, because `jscompat.Stringify` does not re-encode invalid UTF-8 bytes as `\udcXX`).
  - **Always `[]` when empty (never `null`):** `Program.{Imports,Decls,UnclaimedEmbeds}`, `ImportDecl.Imports`, `VarDecl.Decls`, `ConstDecl.Decls`, `VarSpec.{Names,NamePos}`, `ConstSpec.{Names,Value}`, `FuncDecl`/`MethodDecl`/`FuncLit`/`FuncType`/`InterfaceMethod`/`TemplDecl`/`CssDecl` `Params`, `StructType.Fields`, `StructField.Names`, `InterfaceType.{Methods,Embeds}`, `TupleType.Types`, `GenericTypeName.TypeArgs`, `UnionConstraint.Terms`, `Block.Stmts`, `ReturnStmt.Values`, `AssignStmt`/`DefineStmt` `LHS`/`RHS`, `SwitchStmt.Cases`, `CaseClause.Stmts`, `TypeSwitchStmt.Cases`, `TypeSwitchCase.Stmts`, `CallExpr.Args`, `CompositeLit.Elems`, `InstantiationExpr.TypeArgs`, `TemplElement.{Attrs,Children}`, `TemplIf.Then`, `TemplFor.Body`, `TemplSwitch.Cases`, `TemplCase.Body`, `TemplDecl.Body`, `EmbedDirective.Patterns`, `Directives.{Intrinsics,Natives,Embeds}`.
  - **Nullable slices (`null` when `nil`, `[]` when non-nil empty):** `FuncDecl.TypeParams`, `TypeDecl.TypeParams`, `VarSpec.Value`, `CaseClause.List`, `TypeSwitchCase.Types`, `TemplIf.Else` (JSON key `"else_"`), `TemplCase.CaseTokens`.
  - **Nullable strings (`null` when `""`):** `Program.Target`, `ImportSpec.Alias`, `TypeSwitchStmt.Assign`, `NamedReturn.Name`, `Directives.Target`.
  - **Conditional / always-present fields:**
    - `FuncDecl`: omit `"intrinsic"` / `"native"` when `""`; emit `"_bodyless"` (both `true` and `false`) **iff** `Intrinsic != "" || Native != ""` (`src/parser/declarations.js` `parseFuncOrMethod`); omit `"async"` when `false`. `MethodDecl`: omit `"native"` when `""` and `"async"` when `false` (no `intrinsic`/`_bodyless`). `FuncLit`: always emit `"async"` (`true` or `false`, `src/parser/expressions.js` `_parsePrimary`).
    - `ArrayType`: when `InferLen` is true emit `"inferLen": true` (no `"size"`); otherwise emit `"size"` (no `"inferLen"`, `src/parser/types.js` `parseSliceOrArrayType`).
    - `StructField`: `Tag *string` (`nil` → `"tag": null`, non-nil → string incl. `""`); emit `"embedded": true` and `"embeddedName"` only when `Embedded` is true (`src/parser/types.js` `parseStructType`).
    - `InterfaceType`: omit `"unionConstraint"` when nil and `"extraUnions"` when empty (`src/parser/types.js` `parseInterfaceType`).
    - `UnionTerm`: emit `"_line"`/`"_col"` only when `Pos.Line != 0` (`src/parser/types.js` `_parseUnionTerm`, `_parseTypeSetElement`, `parseInterfaceType`).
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
func (p *NodePos) Pos() token.Pos            { return p.StartPos }
func (p *NodePos) End() token.Pos            { return p.EndPos }
func (p *NodePos) setStartPos(pos token.Pos) { p.StartPos = pos }

func SetStartPos(n Node, pos token.Pos)

type Param struct { Name string; Type TypeNode; Variadic bool }
type NamedReturn struct { Name string; Type TypeNode }
type EmbedRef struct { Directive *EmbedDirective; InFunc bool } // directives.go
type ImportSpec struct { Path string; Alias string; Pos token.Pos; PathPos token.Pos } // decls.go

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
	Error    string // "" = none
	TokIndex int    // JS _tok: tokens emitted before the comment; -1 when misplaced
}
func (d *Directives) IntrinsicAt(line int) (string, bool)
func (d *Directives) NativeAt(line int) (string, bool)

func MarshalParityJSON(n Node) ([]byte, error)
func MarshalDirectivesJSON(d *Directives) ([]byte, error)
```

The 64 kinds and their files (ordered bottom-up across Tasks 5–9 so concrete struct references like `*TypeParam`, `*Block`, `*ForStmt` compile with zero forward dependencies):
- `types.go` (13): `ArrayType`, `SliceType`, `MapType`, `PointerType`, `FuncType`, `StructType`, `InterfaceType`, `TupleType`, `TypeName`, `GenericTypeName`, `TypeParam`, `UnionConstraint`, `TypeExpr` (`TypeNode`+`Expr`).
- `stmts.go` (14): `Block`, `IfStmt`, `ForStmt`, `ReturnStmt`, `BranchStmt`, `AssignStmt`, `DefineStmt`, `IncDecStmt`, `ExprStmt`, `SwitchStmt`, `CaseClause`, `TypeSwitchStmt`, `LabeledStmt`, `DeferStmt`.
- `exprs.go` (18): `Ident`, `BasicLit`, `ImagLit`, `UnaryExpr`, `BinaryExpr`, `CallExpr`, `SelectorExpr`, `IndexExpr`, `SliceExpr`, `CompositeLit`, `KeyValueExpr`, `FuncLit`, `AwaitExpr`, `TypeAssertExpr`, `TypeConversion`, `InstantiationExpr`, `RangeExpr`, `TypeSwitchExpr`.
- `templ.go` (9): `TemplElement`, `TemplText`, `TemplExpr`, `TemplComponent`, `TemplChildren`, `TemplIf`, `TemplFor`, `TemplSwitch`, `TemplCase`.
- `decls.go` (10): `Program`, `PackageDecl`, `ImportDecl`, `FuncDecl`, `MethodDecl`, `VarDecl` (`Decl`+`Stmt`), `ConstDecl` (`Decl`+`Stmt`), `TypeDecl` (`Decl`+`Stmt`), `CssDecl`, `TemplDecl`.

### 2. Invariants & Safety Bounds
- Layers: `internal/token` and `internal/ast` at layer 8 (`internal/ast` → `internal/token`, never `internal/token` → `internal/ast`).
- Columns count UTF-16 code units everywhere (`01-prep/10` *Source positions*).
- Go maps are lookup-only; `MarshalParityJSON` and `MarshalDirectivesJSON` produce byte-identical output across `go test -count=5`.
- AST nodes and tokens are never mutated after parsing completes.

### 3. Edge Cases & Error Handling
- Invalid bytes from escapes (`"\xff"`, `"\xc3\x28"`, `"\xc0\xaf"`, `"\xed\xa0\x80"`, `"\xe9\x80"`): Go `Token.Value`, `BasicLit.Value`, and `EmbedDirective.Patterns` hold the raw bytes; `token.AppendParityString` emits `\udcff`, `\udcc3(`, `\udcc0\udcaf`, `\udced\udca0\udc80`, `\udce9\udc80`, while valid UTF-8 runs (`"\xc3\xa9"`, `"\xf0\x9f\x98\x80"`, literal U+FFFD `"\xef\xbf\xbd"`) serialize verbatim, and `<`/`>`/`&`/U+2028/U+2029 stay unescaped.
- `TargetDirective.Pos` carries 1-based line and UTF-16 col; `EmbedDirective.TokIndex` is `-1` for misplaced directives.
- `MarshalParityJSON(nil)` returns `"null"` (no panic); `MarshalDirectivesJSON(nil)` returns `"null"` (matching `TemplLexer` returning `nil` directives in `02-frontend/05`).
- `StructField.Tag`: `nil` → JSON `null`; pointer to `""` (empty backtick tag `` ``) → JSON `""`.
- `FuncDecl` with `Native: "bar", Bodyless: false` still emits `"_bodyless": false` (matching `src/parser/declarations.js` `parseFuncOrMethod`), whereas a normal `FuncDecl` omits `"_bodyless"`.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Tasks 5–9 land bottom-up (`types → stmts → exprs → templ → decls`) and Tasks 11–15 wire serializers bottom-up (`types → exprs → stmts → decls → templ`) into `internal/ast/json.go`'s `writeNodeFields` switch so every task compiles and passes tests standalone with zero forward dependencies.

### `internal/token`

- [ ] Task 1: `Pos`, `UTF16Len`, `Kind` for all 81 `T.*`, `String`/`MarshalText`, and `LookupIdent`
  - Files: `internal/token/token.go`, `internal/token/token_test.go`
  - Spec:
    - Package `token` (layer 8; Go stdlib `fmt` only, zero internal imports).
    - JS anchors: `src/lexer/tokens.js` (`T`), `src/lexer/lexer.js` (`KEYWORDS`).
    - Exact exported types & functions:
      - `type Pos struct { File string; Line int; Col int; Offset int }` (1-based `Line`, 1-based UTF-16 `Col`, 0-based UTF-8 byte `Offset`).
      - `func UTF16Len(r rune) int`: returns `2` when `r > 0xFFFF`, else `1`.
      - `type Kind uint16`: define all **81** `T.*` constants starting at `iota + 1` (leaving `0` as invalid/unset) in exact `src/lexer/tokens.js` `T` order: `INT`, `FLOAT`, `STRING`, `IDENT`, `IMAG`, `FUNC`, `VAR`, `CONST`, `TYPE`, `STRUCT`, `INTERFACE`, `IF`, `ELSE`, `FOR`, `RANGE`, `RETURN`, `PACKAGE`, `IMPORT`, `BREAK`, `CONTINUE`, `SWITCH`, `CASE`, `DEFAULT`, `MAP`, `NEW`, `DEFER`, `ASYNC`, `AWAIT`, `GO`, `CHAN`, `SELECT`, `PLUS`, `MINUS`, `STAR`, `SLASH`, `PERCENT`, `EQ`, `NEQ`, `LT`, `GT`, `LTE`, `GTE`, `AND`, `OR`, `NOT`, `ASSIGN`, `DEFINE`, `PLUS_ASSIGN`, `MINUS_ASSIGN`, `STAR_ASSIGN`, `SLASH_ASSIGN`, `PERCENT_ASSIGN`, `AMP_ASSIGN`, `PIPE_ASSIGN`, `AND_NOT_ASSIGN`, `CARET_ASSIGN`, `LSHIFT_ASSIGN`, `RSHIFT_ASSIGN`, `INC`, `DEC`, `AMP`, `PIPE`, `CARET`, `AND_NOT`, `TILDE`, `LSHIFT`, `RSHIFT`, `ELLIPSIS`, `FALLTHROUGH`, `GOTO`, `LPAREN`, `RPAREN`, `LBRACE`, `RBRACE`, `LBRACKET`, `RBRACKET`, `COMMA`, `DOT`, `COLON`, `SEMICOLON`, `EOF`, followed by unexported `templKindStart` (so Task 2 defines the 17 `TT.*` constants starting at `templKindStart` without editing `token.go`).
      - Backing table: `var kindStrings [128]string` populated in `func init()` with all 81 exact JS `T.*` strings (`FUNC: "func"`, `PLUS: "+"`, `AND_NOT_ASSIGN: "&^="`, `ELLIPSIS: "..."`, `NEW: "new"`, `IDENT: "IDENT"`, `EOF: "EOF"`, etc.). Read-only after `init()`.
      - `func (k Kind) String() string`: returns `kindStrings[k]` when `int(k) < len(kindStrings) && kindStrings[k] != ""`, else `fmt.Sprintf("Kind(%d)", k)`.
      - `func (k Kind) MarshalText() ([]byte, error)`: returns `[]byte(k.String()), nil`.
      - `func LookupIdent(s string) Kind`: looks up `s` in package-level `keywords map[string]Kind` holding the exact **27** entries of `src/lexer/lexer.js` `KEYWORDS` (`func`, `var`, `const`, `type`, `struct`, `interface`, `if`, `else`, `for`, `range`, `return`, `package`, `import`, `break`, `continue`, `switch`, `case`, `default`, `map`, `fallthrough`, `goto`, `defer`, `async`, `await`, `go`, `chan`, `select`), returning `IDENT` on miss.
    - Gotchas & edge cases: `NEW` (`"new"`) MUST be a `Kind` constant (count = 81) AND MUST NOT be in `keywords` (`LookupIdent("new") == IDENT`); `Kind(0).String()` returns `"Kind(0)"`; never use `go/token`.
    - Non-goals: no `TT.*`, `Token`, `Element`, `Attr`, or JSON helpers (Tasks 2–3).
  - Test: `internal/token/token_test.go` — `EOF == 81`; table checking all 81 `Kind.String()` values match JS `T.*`; all 27 `KEYWORDS` satisfy `LookupIdent(k.String()) == k`; `LookupIdent("new") -> IDENT`, `LookupIdent("foo") -> IDENT`, `LookupIdent("") -> IDENT`; `UTF16Len('a') -> 1`, `UTF16Len('é') -> 1`, `UTF16Len('⚡') -> 1`, `UTF16Len('😀') -> 2`; `json.Marshal(FUNC) -> "\"func\""`; `Kind(0).String() -> "Kind(0)"`.
  - Done when: `go test -v ./internal/token` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 2: Templ `Kind`s, `IsVoidElement`, `Token`, `Element`, `Attr`, and `ValueKind`
  - Files: `internal/token/templ_token.go`, `internal/token/templ_token_test.go`
  - Spec:
    - Package `token` (layer 8; zero edits to `token.go`).
    - JS anchors: `src/lexer/templ-lexer.js` (`VOID_ELEMENTS`, `TT`, `_lexHtmlOpenTag`, `_lexBraceExprOrControl`, `_lexTemplComponent`, `_lexTemplIf`, `_lexTemplFor`, `_lexTemplSwitch`).
    - Existing Go dependencies (Task 1): `Kind`, `Pos`, `templKindStart`, `kindStrings` (`internal/token/token.go`).
    - Exact exported constants, types & functions:
      - 17 `TT.*` constants starting at `TEMPL_KW Kind = templKindStart + iota`: `TEMPL_KW` (`"templ"`), `HTML_OPEN` (`"HTML_OPEN"`), `HTML_CLOSE` (`"HTML_CLOSE"`), `HTML_SELF` (`"HTML_SELF"`), `HTML_TEXT` (`"HTML_TEXT"`), `TEMPL_EXPR` (`"TEMPL_EXPR"`), `TEMPL_COMP` (`"TEMPL_COMP"`), `TEMPL_CHILDREN` (`"TEMPL_CHILDREN"`), `TEMPL_IF` (`"TEMPL_IF"`), `TEMPL_ELSE` (`"TEMPL_ELSE"`), `TEMPL_FOR` (`"TEMPL_FOR"`), `TEMPL_SWITCH` (`"TEMPL_SWITCH"`), `TEMPL_CASE` (`"TEMPL_CASE"`), `TEMPL_DEFAULT` (`"TEMPL_DEFAULT"`), `TEMPL_END` (`"TEMPL_END"`), `CSS_KW` (`"css"`), `CSS_BODY` (`"CSS_BODY"`). Register all 17 into `kindStrings` in `func init()`.
      - `type ValueKind uint8` with `const ( ValueText ValueKind = iota; ValueTokens; ValueElement; ValueNull )`.
      - `type Token struct { Kind Kind; Value string; Raw string; Rune bool; Pos Pos; ValueKind ValueKind; Sub []Token; Elem *Element }`.
      - `type Element struct { Tag string; Attrs []Attr }`.
      - `type Attr struct { Kind string; Name string; Value string; Tokens []Token }`.
      - `func IsVoidElement(tag string) bool`: lookup in `voidElements map[string]bool` with the exact **14** lowercase tags from `VOID_ELEMENTS`: `area`, `base`, `br`, `col`, `embed`, `hr`, `img`, `input`, `link`, `meta`, `param`, `source`, `track`, `wbr`.
    - Gotchas & edge cases: `IsVoidElement` is case-sensitive (`"BR" -> false`, `"br" -> true`); do NOT add `HTML_GAP` (`GAP` is package-private in `internal/lexer` per `02-frontend/05`); `Attr{Kind: "ref", Value: "el"}` has empty `Name`.
    - Non-goals: no JSON serialization (Task 3).
  - Test: `internal/token/templ_token_test.go` — all 17 `TT.*` `Kind.String()` and `MarshalText()` values (`TEMPL_KW -> "templ"`, `CSS_KW -> "css"`, `HTML_OPEN -> "HTML_OPEN"`, etc.), `TEMPL_KW > EOF` (no enum collision), all 14 `IsVoidElement` true cases + `"div" -> false`, `"BR" -> false`, `"" -> false`, construct `Token` for all 4 `ValueKind`s incl. `Attr{Kind: "ref", Value: "canvasRef"}` with empty `Name`.
  - Done when: `go test -v ./internal/token` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: `AppendParityString` and token `MarshalParityJSON`
  - Files: `internal/token/json.go`, `internal/token/json_test.go`
  - Spec:
    - Package `token` (layer 8; imports Go stdlib `fmt`, `strconv`, `unicode/utf8` only).
    - JS anchors: `src/lexer/lexer.js` (`decodeRawBytes`), `src/lexer/tokens.js` (`Token`), `src/lexer/templ-lexer.js` (`_lexHtmlOpenTag`).
    - Existing Go dependencies (Task 2): `Token`, `Element`, `Attr`, `ValueText`, `ValueTokens`, `ValueElement`, `ValueNull` (`internal/token/templ_token.go`).
    - Exact exported signatures:
      - `func AppendParityString(dst []byte, s string) []byte`
      - `func MarshalParityJSON(toks []Token) ([]byte, error)`
    - Pseudocode for `AppendParityString(dst, s)`:
      ```go
      const hexDigits = "0123456789abcdef"
      dst = append(dst, '"')
      for i := 0; i < len(s); {
          b := s[i]
          if b < utf8.RuneSelf {
              switch b {
              case '"':  dst = append(dst, '\\', '"')
              case '\\': dst = append(dst, '\\', '\\')
              case '\b': dst = append(dst, '\\', 'b')
              case '\f': dst = append(dst, '\\', 'f')
              case '\n': dst = append(dst, '\\', 'n')
              case '\r': dst = append(dst, '\\', 'r')
              case '\t': dst = append(dst, '\\', 't')
              default:
                  if b < 0x20 {
                      dst = append(dst, '\\', 'u', '0', '0', hexDigits[b>>4], hexDigits[b&0xf])
                  } else {
                      dst = append(dst, b) // keeps '<', '>', '&' unescaped
                  }
              }
              i++
              continue
          }
          r, size := utf8.DecodeRuneInString(s[i:])
          if r == utf8.RuneError && size == 1 {
              // Invalid UTF-8 byte (truncated, overlong, surrogate, >U+10FFFF):
              // emit lone surrogate U+DC00+byte matching JS decodeRawBytes + JSON.stringify.
              dst = append(dst, '\\', 'u', 'd', 'c', hexDigits[b>>4], hexDigits[b&0xf])
              i++
              continue
          }
          // Valid UTF-8 rune (including literal U+FFFD size==3 and U+2028/U+2029): emit verbatim.
          dst = append(dst, s[i:i+size]...)
          i += size
      }
      return append(dst, '"')
      ```
    - Exact `MarshalParityJSON(toks []Token)` schema (compact JSON, deterministic field order):
      - `nil` or empty `toks` → `[]` (never `null`).
      - Each token: `{"type":<Kind.String()>,"value":<val>,"line":<Pos.Line>,"col":<Pos.Col>[,"rune":true][,"raw":<Raw>]}` — emit `"rune":true` iff `t.Rune`, emit `"raw":...` iff `t.Raw != ""`.
      - `<val>` by `t.ValueKind`: `ValueText` → `AppendParityString(dst, t.Value)`; `ValueTokens` → recursive token array (`[]` when `len(t.Sub) == 0`); `ValueElement` → error if `t.Elem == nil`, else `{"tag":<Tag>,"attrs":[...]}` (`[]` when empty; each `Attr` switches on `Kind`: `"static"` → `kind,name,value`, `"bool"` → `kind,name`, `"ref"` → `kind,value` with NO `name`, `"expr"`/`"cond-bool"` → `kind,name,tokens` with `[]` when empty, unknown `Kind` returns error); `ValueNull` → `null`; unknown `ValueKind` returns error.
    - Gotchas: NEVER call `encoding/json.Marshal` (HTML-escapes `<`/`>`/`&`, escapes U+2028/U+2029, replaces invalid UTF-8 with `\ufffd`) and NEVER call `jscompat.Stringify` (does not re-encode invalid UTF-8 bytes as `\udcXX`).
    - Non-goals: no `internal/ast` files (Tasks 4–15).
  - Test: `internal/token/json_test.go` — concrete `input -> expected` assertions:
    - `AppendParityString`: `"\xff" -> "\"\\udcff\""`, `"\xc3\x28" -> "\"\\udcc3(\""`, `"\xc0\xaf" -> "\"\\udcc0\\udcaf\""`, `"\xed\xa0\x80" -> "\"\\udced\\udca0\\udc80\""`, `"\xe9\x80" -> "\"\\udce9\\udc80\""`, `"\xf4\x90\x80\x80" -> "\"\\udcf4\\udc90\\udc80\\udc80\""`, `"\xc3\xa9" -> "\"é\""`, `"\xf0\x9f\x98\x80" -> "\"😀\""`, `"\xef\xbf\xbd" -> "\"\ufffd\""` (literal U+FFFD preserved, NOT `\udc`), `"<>&\u2028\u2029" -> "\"<>&\u2028\u2029\""`, `"\x00\b\f\n\r\t\"\\" -> "\"\\u0000\\b\\f\\n\\r\\t\\\"\\\\\""`.
    - `MarshalParityJSON`: `nil -> "[]"`, rune token omits `"raw"` and emits `"rune":true`, numeric token emits `"raw"` and omits `"rune"`, `ValueTokens` with `Sub: nil -> "value":[]`, `ValueElement` with `Attrs: nil -> "attrs":[]` and all 5 attr kinds (`ref` omits `"name"`, `static` keeps `""`), `ValueNull -> "value":null`, `ValueElement` with `Elem: nil` returns error, `-count=5` byte-identical.
  - Done when: `go test -race -count=5 -v ./internal/token` and `go vet . ./cmd/... ./internal/...` pass

### `internal/ast` Structs & Directives (Bottom-Up, Zero Forward Dependencies)

- [ ] Task 4: `Node` and marker interfaces, `NodePos` + `SetStartPos`, `Param`/`NamedReturn`, and `Directives` types + lookups
  - Files: `internal/ast/ast.go`, `internal/ast/directives.go`, `internal/ast/directives_test.go`
  - Spec:
    - Package `ast` (layer 8; imports `github.com/seriva/gofront/internal/token` at layer 8 and Go stdlib `sort` only).
    - JS anchors: `src/lexer/lexer.js` (`Lexer` constructor side channels, `skip`, `forwardDirectives`), `src/parser/declarations.js` (`parseParamList`, `parseReturnType`, `_attachEmbeds`).
    - Dependency table:
      | JS concept | Existing Go symbol/signature |
      |---|---|
      | `{ line, col }` position | `token.Pos{File, Line, Col, Offset}` (`internal/token/token.go`) |
    - Exact exported types & functions in `internal/ast/ast.go`:
      - `type Node interface { Pos() token.Pos; End() token.Pos; Kind() string }`
      - `type Decl interface { Node; declNode() }`, `type Stmt interface { Node; stmtNode() }`, `type Expr interface { Node; exprNode() }`, `type TypeNode interface { Node; typeNode() }`, `type TemplNode interface { Node; templNode() }`
      - `type NodePos struct { StartPos token.Pos; EndPos token.Pos }` with pointer methods `Pos() token.Pos`, `End() token.Pos`, and unexported `setStartPos(pos token.Pos) { p.StartPos = pos }`.
      - `func SetStartPos(n Node, pos token.Pos)`: `if s, ok := n.(interface{ setStartPos(token.Pos) }); ok { s.setStartPos(pos) }` (safe no-op on `nil`).
      - `type Param struct { Name string; Type TypeNode; Variadic bool }`
      - `type NamedReturn struct { Name string; Type TypeNode }` (`Name == ""` represents unnamed slot in mixed returns → JSON `null`).
    - Exact exported types & methods in `internal/ast/directives.go`:
      - `type TargetDirective struct { Value string; Pos token.Pos; BeforePackage bool }`
      - `type LineDirective struct { Line int; Name string }`
      - `type EmbedDirective struct { Pos token.Pos; Patterns []string; Error string; TokIndex int }`
      - `type EmbedRef struct { Directive *EmbedDirective; InFunc bool }`
      - `type Directives struct { Target string; TargetDirective *TargetDirective; Intrinsics []LineDirective; Natives []LineDirective; Embeds []EmbedDirective }`
      - `func (d *Directives) IntrinsicAt(line int) (string, bool)` and `func (d *Directives) NativeAt(line int) (string, bool)`: both MUST be **nil-receiver-safe** (`if d == nil { return "", false }`) and binary-search `Intrinsics`/`Natives` (sorted ascending by `Line`) via `sort.Search` returning `(entry.Name, true)` on exact match, else `("", false)`.
    - Gotchas: `d == nil` happens on every `.templ` file (`02-frontend/05`); `EmbedDirective.TokIndex` uses `-1` for misplaced directives (not `0`, since token index `0` is valid before `package`).
    - Non-goals: no concrete AST node structs (Tasks 5–9) or JSON serialization (Task 10).
  - Test: `internal/ast/directives_test.go` — `(*Directives)(nil).IntrinsicAt(1) -> ("", false)`, `(*Directives)(nil).NativeAt(1) -> ("", false)`, sorted lookup on `[{2,"a"},{3,"a"},{10,"b"}]`: `line 2 -> ("a", true)`, `line 3 -> ("a", true)` (forwarded doc comment), `line 10 -> ("b", true)`, `line 1/5/11 -> ("", false)`; `SetStartPos` updates `Pos()` on a test struct embedding `NodePos` and `SetStartPos(nil, ...)` does not panic; `node scripts/check-go-layers.js` passes.
  - Done when: `go test -v ./internal/ast`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 5: The 13 type-node kinds (`internal/ast/types.go`)
  - Files: `internal/ast/types.go`, `internal/ast/types_test.go`
  - Spec:
    - Package `ast` (layer 8; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/types.js` (`parseType`, `parseTypeName`, `parseTypeParamList`, `parseConstraint`, `_parseUnionTerm`, `parseSliceOrArrayType`, `parseMapType`, `parseFuncType`, `parseStructType`, `parseInterfaceType`), `src/parser/expressions.js` (`parseCall`, `_tryParseParenTypeLiteral`).
    - Existing Go dependencies (Task 4): `NodePos`, `TypeNode`, `Expr`, `Param`, `NamedReturn` (`internal/ast/ast.go`), `token.Pos`.
    - Exact structs (all embed `NodePos`; all implement `Kind() string` and `typeNode()` with **pointer receivers**):
      1. `ArrayType`: `NodePos; InferLen bool; Size Expr; Elem TypeNode` (`Kind() -> "ArrayType"`).
      2. `SliceType`: `NodePos; Elem TypeNode` (`Kind() -> "SliceType"`).
      3. `MapType`: `NodePos; Key TypeNode; Value TypeNode` (`Kind() -> "MapType"`).
      4. `PointerType`: `NodePos; Base TypeNode` (`Kind() -> "PointerType"`).
      5. `FuncType`: `NodePos; Params []Param; ReturnType TypeNode; NamedReturns []NamedReturn` (`Kind() -> "FuncType"`).
      6. `StructType`: `NodePos; Fields []StructField` (`Kind() -> "StructType"`), with helper `StructField{Names []string; Type TypeNode; Embedded bool; EmbeddedName string; Tag *string}`.
      7. `InterfaceType`: `NodePos; Methods []InterfaceMethod; Embeds []TypeNode; UnionConstraint *UnionConstraint; ExtraUnions []*UnionConstraint` (`Kind() -> "InterfaceType"`), with helper `InterfaceMethod{Name string; Params []Param; ReturnType TypeNode; NamedReturns []NamedReturn}`.
      8. `TupleType`: `NodePos; Types []TypeNode` (`Kind() -> "TupleType"`).
      9. `TypeName`: `NodePos; Name string` (`Kind() -> "TypeName"`).
      10. `GenericTypeName`: `NodePos; Name string; TypeArgs []TypeNode` (`Kind() -> "GenericTypeName"`).
      11. `TypeParam`: `NodePos; Name string; Constraint TypeNode` (`Kind() -> "TypeParam"`).
      12. `UnionConstraint`: `NodePos; Terms []UnionTerm` (`Kind() -> "UnionConstraint"`), with helper `UnionTerm{Approx bool; Type TypeNode; Pos token.Pos}`.
      13. `TypeExpr`: `NodePos; Type TypeNode` (`Kind() -> "TypeExpr"`; implements BOTH `TypeNode` (`typeNode()`) AND `Expr` (`exprNode()`)).
    - Gotchas: `StructField.Tag` MUST be `*string` (`nil` = absent → JSON `null`; non-nil pointer to `""` = empty tag `` `` → JSON `""`); `ArrayType` uses `InferLen bool` to distinguish `[...]T` from `[N]T`; every `TypeNode` embeds `NodePos` so `parseMapType` and `_parseTypeSwitchTypeList` can stamp `Pos` on any `TypeNode` via `SetStartPos`.
    - Non-goals: no JSON serialization (Task 11).
  - Test: `internal/ast/types_test.go` — compile-time interface checks (`var _ TypeNode = (*...)(nil)` for all 13 + `var _ Expr = (*TypeExpr)(nil)`), exact `Kind()` string for all 13 structs, `SetStartPos` works on `SliceType`/`InterfaceType`/`PointerType`/`TypeName`/`GenericTypeName`, `StructField.Tag` `nil` vs pointer to `""`.
  - Done when: `go test -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 6: The 14 statement kinds (`internal/ast/stmts.go`)
  - Files: `internal/ast/stmts.go`, `internal/ast/stmts_test.go`
  - Spec:
    - Package `ast` (layer 8; zero imports outside package `ast`).
    - JS anchors: `src/parser/statements.js` (`parseBlock`, `_parseStmt`, `parseDefer`, `parseReturn`, `parseIf`, `parseFor`, `parseSwitch`, `_parseTypeSwitchBody`, `_parseSimpleStmtBody`).
    - Existing Go dependencies (Task 4): `NodePos`, `Stmt`, `Expr`, `TypeNode` (`internal/ast/ast.go`).
    - Exact structs (all embed `NodePos`; all implement `Kind() string` and `stmtNode()` with **pointer receivers**):
      1. `Block`: `NodePos; Stmts []Stmt; EmptyStmt bool` (`Kind() -> "Block"`).
      2. `IfStmt`: `NodePos; Init Stmt; Cond Expr; Body *Block; ElseBody Stmt` (`Kind() -> "IfStmt"`).
      3. `ForStmt`: `NodePos; Init Stmt; Cond Expr; Post Stmt; Body *Block` (`Kind() -> "ForStmt"`).
      4. `ReturnStmt`: `NodePos; Values []Expr` (`Kind() -> "ReturnStmt"`).
      5. `BranchStmt`: `NodePos; Keyword string; Label string` (`Kind() -> "BranchStmt"`; `Label == ""` omitted in JSON).
      6. `AssignStmt`: `NodePos; LHS []Expr; Op string; RHS []Expr` (`Kind() -> "AssignStmt"`).
      7. `DefineStmt`: `NodePos; LHS []Expr; RHS []Expr` (`Kind() -> "DefineStmt"`).
      8. `IncDecStmt`: `NodePos; Expr Expr; Op string` (`Kind() -> "IncDecStmt"`).
      9. `ExprStmt`: `NodePos; Expr Expr` (`Kind() -> "ExprStmt"`).
      10. `SwitchStmt`: `NodePos; Init Stmt; Tag Expr; Cases []*CaseClause` (`Kind() -> "SwitchStmt"`).
      11. `CaseClause`: `NodePos; List []Expr; Stmts []Stmt` (`Kind() -> "CaseClause"`; `List == nil` means `default:`).
      12. `TypeSwitchStmt`: `NodePos; Init Stmt; Assign string; Expr Expr; Cases []TypeSwitchCase; AssignNode Expr` (`Kind() -> "TypeSwitchStmt"`; `Assign == ""` → JSON `null`), with plain helper struct `TypeSwitchCase{Types []TypeNode; Stmts []Stmt}` (NOT a `Node`; `Types == nil` means `default:`).
      13. `LabeledStmt`: `NodePos; Label string; Body Stmt` (`Kind() -> "LabeledStmt"`).
      14. `DeferStmt`: `NodePos; Call Expr` (`Kind() -> "DeferStmt"`).
    - Gotchas: `Block.EmptyStmt` distinguishes `;` (`true`) from `{}` (`false`); `CaseClause.List` and `TypeSwitchCase.Types` use `nil` for `default:` vs non-nil slice for `case ...:`.
    - Non-goals: `VarDecl`/`ConstDecl`/`TypeDecl` (also implementing `Stmt`) land in Task 9 (`decls.go`); no JSON serialization (Task 13).
  - Test: `internal/ast/stmts_test.go` — compile-time `var _ Stmt = (*...)(nil)` for all 14 structs, exact `Kind()` string for all 14, `Block{EmptyStmt: true}`, `TypeSwitchCase{Types: nil}` vs non-nil, `SetStartPos` updates `Pos()`.
  - Done when: `go test -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 7: The 18 expression kinds (`internal/ast/exprs.go`)
  - Files: `internal/ast/exprs.go`, `internal/ast/exprs_test.go`
  - Spec:
    - Package `ast` (layer 8; zero imports outside package `ast`).
    - JS anchors: `src/parser/expressions.js` (`parseExpr`, `parseUnary`, `parsePostfix`, `_parseBracketPostfix`, `_classifyBracketList`, `parseCall`, `_tryParseParenTypeLiteral`, `parseCompositeLit`, `_parsePrimary`).
    - Existing Go dependencies (Tasks 4 & 6): `NodePos`, `Node`, `Expr`, `TypeNode`, `Param`, `NamedReturn` (`ast.go`), `*Block` (`stmts.go`).
    - Exact structs (all embed `NodePos`; all implement `Kind() string` and `exprNode()` with **pointer receivers**):
      1. `Ident`: `NodePos; Name string` (`Kind() -> "Ident"`).
      2. `BasicLit`: `NodePos; LitKind string; Value string; Raw string; Rune bool` (`Kind() -> "BasicLit"`; `LitKind` is `"INT"|"FLOAT"|"STRING"`).
      3. `ImagLit`: `NodePos; Value string; Raw string` (`Kind() -> "ImagLit"`).
      4. `UnaryExpr`: `NodePos; Op string; Operand Expr` (`Kind() -> "UnaryExpr"`).
      5. `BinaryExpr`: `NodePos; Left Expr; Op string; Right Expr` (`Kind() -> "BinaryExpr"`).
      6. `CallExpr`: `NodePos; Func Expr; Args []Expr; Spread []bool` (`Kind() -> "CallExpr"`; `Spread` is `nil` when no arg has `...`, else `len(Spread) == len(Args)`).
      7. `SelectorExpr`: `NodePos; Expr Expr; Field string` (`Kind() -> "SelectorExpr"`).
      8. `IndexExpr`: `NodePos; Expr Expr; Index Expr` (`Kind() -> "IndexExpr"`).
      9. `SliceExpr`: `NodePos; Expr Expr; Low Expr; High Expr; Max Expr` (`Kind() -> "SliceExpr"`).
      10. `CompositeLit`: `NodePos; TypeExpr Node; Elems []Expr` (`Kind() -> "CompositeLit"`; `TypeExpr` is `Node` so it accepts `nil`, `Expr`, or `TypeNode`).
      11. `KeyValueExpr`: `NodePos; Key Expr; Value Expr` (`Kind() -> "KeyValueExpr"`).
      12. `FuncLit`: `NodePos; Params []Param; ReturnType TypeNode; NamedReturns []NamedReturn; Body *Block; Async bool` (`Kind() -> "FuncLit"`).
      13. `AwaitExpr`: `NodePos; Expr Expr` (`Kind() -> "AwaitExpr"`).
      14. `TypeAssertExpr`: `NodePos; Expr Expr; Type TypeNode` (`Kind() -> "TypeAssertExpr"`).
      15. `TypeConversion`: `NodePos; TargetType TypeNode; Expr Expr` (`Kind() -> "TypeConversion"`).
      16. `InstantiationExpr`: `NodePos; Expr Expr; TypeArgs []TypeNode` (`Kind() -> "InstantiationExpr"`).
      17. `RangeExpr`: `NodePos; Expr Expr` (`Kind() -> "RangeExpr"`).
      18. `TypeSwitchExpr`: `NodePos; Expr Expr` (`Kind() -> "TypeSwitchExpr"`).
    - Gotchas: `CompositeLit.TypeExpr` MUST have type `Node` (NOT `Expr` or `TypeNode` alone); `CallExpr.Spread` avoids mutating `Args` nodes; `FuncLit.NamedReturns` avoids self-cycles on `ReturnType`.
    - Non-goals: no JSON serialization (Task 12).
  - Test: `internal/ast/exprs_test.go` — compile-time `var _ Expr = (*...)(nil)` for all 18 structs, exact `Kind()` string for all 18, `CompositeLit` accepting `nil`, `&Ident{Name: "P"}`, and `&SliceType{Elem: &TypeName{Name: "int"}}`, `CallExpr{Spread: []bool{false, true}}`, `BasicLit{LitKind: "INT", Value: "97", Rune: true}`.
  - Done when: `go test -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 8: The 9 templ kinds (`internal/ast/templ.go`)
  - Files: `internal/ast/templ.go`, `internal/ast/templ_test.go`
  - Spec:
    - Package `ast` (layer 8; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/templ.js` (`parseHtmlNode`, `templComponent`, `parseHtmlElement`, `parseTemplIf`, `parseTemplFor`, `parseTemplSwitch`, `parseAttrExprs`).
    - Existing Go dependencies (Tasks 2, 4, 6): `NodePos`, `TemplNode`, `Expr` (`ast.go`), `*ForStmt` (`stmts.go`), `token.Token` (`internal/token/templ_token.go`).
    - Exact helper & node structs (all 9 node structs embed `NodePos` and implement `Kind() string` and `templNode()` with **pointer receivers**):
      - Helper `TemplAttr`: `Kind string; Name string; Value string; Tokens []token.Token; Expr Expr; ExprError string` (`Kind`: `"static" | "bool" | "ref" | "expr" | "cond-bool"`).
      1. `TemplElement`: `NodePos; Tag string; Attrs []TemplAttr; Children []TemplNode` (`Kind() -> "TemplElement"`).
      2. `TemplText`: `NodePos; Value string` (`Kind() -> "TemplText"`).
      3. `TemplExpr`: `NodePos; Tokens []token.Token; Expr Expr; ExprError string` (`Kind() -> "TemplExpr"`).
      4. `TemplComponent`: `NodePos; Tokens []token.Token; Raw bool; Expr Expr; ExprError string` (`Kind() -> "TemplComponent"`).
      5. `TemplChildren`: `NodePos; Name string; Expr Expr; ExprError string` (`Kind() -> "TemplChildren"`).
      6. `TemplIf`: `NodePos; CondTokens []token.Token; Then []TemplNode; Else []TemplNode; Expr Expr; ExprError string` (`Kind() -> "TemplIf"`; `Else == nil` → JSON `"else_": null`, non-nil slice → JSON array).
      7. `TemplFor`: `NodePos; StmtTokens []token.Token; Body []TemplNode; ForStmt *ForStmt; ForError string` (`Kind() -> "TemplFor"`).
      8. `TemplSwitch`: `NodePos; ExprTokens []token.Token; Cases []*TemplCase; Expr Expr; ExprError string` (`Kind() -> "TemplSwitch"`).
      9. `TemplCase`: `NodePos; CaseTokens []token.Token; Body []TemplNode; Expr Expr; Exprs []Expr; ExprError string` (`Kind() -> "TemplCase"`; `CaseTokens == nil` means `default:`; `Exprs == nil` omitted in JSON).
    - Gotchas: `TemplChildren` carries `Expr` and `ExprError` (matching `src/parser/templ.js` `parseHtmlNode` `TT.TEMPL_CHILDREN`); `TemplIf.Else` distinguishes `nil` (no `else`) from empty slice `[]TemplNode{}` (`else {}`).
    - Non-goals: `TemplDecl`/`CssDecl` live in `decls.go` (Task 9); no JSON serialization (Task 15).
  - Test: `internal/ast/templ_test.go` — compile-time `var _ TemplNode = (*...)(nil)` for all 9 structs, exact `Kind()` string for all 9, construct each pre-parsed field (`Expr`/`Exprs`/`ExprError`/`Raw`/`ForStmt`/`ForError`) and all 5 `TemplAttr` kinds.
  - Done when: `go test -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 9: The 10 declaration kinds (`internal/ast/decls.go`)
  - Files: `internal/ast/decls.go`, `internal/ast/decls_test.go`
  - Spec:
    - Package `ast` (layer 8; imports `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/index.js` (`parse`, `parsePackage`, `parseImport`), `src/parser/declarations.js` (`parseFuncOrMethod`, `parseAsyncFuncOrMethod`, `_parseTypeSpec`, `parseVarDecl`, `parseVarSpec`, `parseConstDecl`), `src/parser/templ.js` (`_parseDecl`, `parseCssDecl`, `parseTemplDecl`), `src/parser/statements.js` (`PARSE_STMT_DELEGATE`).
    - Existing Go dependencies (Tasks 4–6, 8): `NodePos`, `Decl`, `Stmt`, `Expr`, `TypeNode`, `TemplNode`, `Param`, `NamedReturn`, `TargetDirective`, `EmbedDirective`, `EmbedRef` (`ast.go`, `directives.go`), `*TypeParam` (`types.go`), `*Block` (`stmts.go`), `token.Pos`.
    - Exact structs (all 10 embed `NodePos` and implement `Kind() string` and `declNode()` with **pointer receivers**; `VarDecl`, `ConstDecl`, `TypeDecl` ALSO implement `stmtNode()`):
      1. `Program`: `NodePos; Filename string; Source string; Package *PackageDecl; Imports []*ImportDecl; Decls []Decl; Target string; TargetDirective *TargetDirective; UnclaimedEmbeds []EmbedRef` (`Kind() -> "Program"`).
      2. `PackageDecl`: `NodePos; Name string` (`Kind() -> "PackageDecl"`).
      3. `ImportDecl`: `NodePos; Imports []ImportSpec` (`Kind() -> "ImportDecl"`), with helper `ImportSpec{Path string; Alias string; Pos token.Pos; PathPos token.Pos}`.
      4. `FuncDecl`: `NodePos; Name string; TypeParams []*TypeParam; Params []Param; ReturnType TypeNode; NamedReturns []NamedReturn; Body *Block; Intrinsic string; Native string; Bodyless bool; Async bool` (`Kind() -> "FuncDecl"`).
      5. `MethodDecl`: `NodePos; Native string; RecvName string; RecvType TypeNode; RecvPointer bool; Name string; Params []Param; ReturnType TypeNode; NamedReturns []NamedReturn; Body *Block; Async bool` (`Kind() -> "MethodDecl"`).
      6. `VarDecl`: `NodePos; Decls []VarSpec` (`Kind() -> "VarDecl"`; implements `Decl` + `Stmt`), with helper `VarSpec{Names []string; Type TypeNode; Value []Expr; Pos token.Pos; NamePos []token.Pos; Embeds []*EmbedDirective}`.
      7. `ConstDecl`: `NodePos; Decls []ConstSpec` (`Kind() -> "ConstDecl"`; implements `Decl` + `Stmt`), with helper `ConstSpec{Names []string; Type TypeNode; Value []Expr; Pos token.Pos}`.
      8. `TypeDecl`: `NodePos; Name string; TypeParams []*TypeParam; Type TypeNode; IsAlias bool` (`Kind() -> "TypeDecl"`; implements `Decl` + `Stmt`).
      9. `CssDecl`: `NodePos; Name string; Params []Param; CSSText string` (`Kind() -> "CssDecl"`).
      10. `TemplDecl`: `NodePos; Name string; Params []Param; Body []TemplNode` (`Kind() -> "TemplDecl"`).
    - Gotchas: `ImportSpec.Alias == ""` means unaliased (JSON `null`); `Program.Target == ""` means no target (JSON `null`); `VarSpec.Value == nil` means no initializer (JSON `null`) vs non-nil slice; `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl` set only `StartPos.Line` (leaving `StartPos.Col == 0` so `_col` is omitted in JSON).
    - Non-goals: no JSON serialization (Task 14).
  - Test: `internal/ast/decls_test.go` — compile-time `var _ Decl = (*...)(nil)` for all 10 structs AND `var _ Stmt = (*VarDecl)(nil)`, `(*ConstDecl)(nil)`, `(*TypeDecl)(nil)`, exact `Kind()` string for all 10, verify `Pos()`/`End()` and `SetStartPos` on `VarDecl`/`ConstDecl`/`TypeDecl`/`FuncDecl`.
  - Done when: `go test -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass

### `internal/ast` Deterministic Parity JSON (Bottom-Up Serializer Wiring)

- [ ] Task 10: `MarshalParityJSON` core writer/helpers (`writeNodeWithExtra`, `_line`/`_col`, `_namedReturns`, `writeParams`) and `MarshalDirectivesJSON`
  - Files: `internal/ast/json.go`, `internal/ast/json_core_test.go`
  - Spec:
    - Package `ast` (layer 8; imports `fmt`, `strconv`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/lexer/lexer.js` (`Lexer.tokenize` side channels), `src/parser/declarations.js` (`parseReturnType`, `parseParamList`).
    - Dependency table:
      | JS helper | Existing Go symbol/signature |
      |---|---|
      | `JSON.stringify(str)` + `\udcXX` | `token.AppendParityString(dst []byte, s string) []byte` (`internal/token/json.go`) |
      | `Token[]` parity JSON | `token.MarshalParityJSON(toks []token.Token) ([]byte, error)` (`internal/token/json.go`) |
    - Exact exported signatures:
      - `func MarshalParityJSON(n Node) ([]byte, error)` — returns `[]byte("null"), nil` when `n == nil`, else serializes with `jsonWriter` returning `w.buf, nil` on success or `nil, w.err` on error.
      - `func MarshalDirectivesJSON(d *Directives) ([]byte, error)` — returns `[]byte("null"), nil` when `d == nil`, else returns `w.buf, nil` on success or `nil, w.err` on error.
    - Internal `jsonWriter` helpers in `internal/ast/json.go` (used by Tasks 11–15):
      - `type jsonWriter struct { buf []byte; err error }` (records first error; subsequent writes short-circuit on `w.err != nil`).
      - Primitive writers: `raw(s string)`, `str(s string)` (calls `token.AppendParityString`), `strOrNull(s string)` (`null` if `s == ""`), `intVal(v int)`, `boolVal(v bool)`, `comma()`, `key(name string)` (writes `,"<name>":` or `"<name>":` as appropriate — expose `fieldKey(name string)` that always writes `,"<name>":` since `"kind"` is always the first key in every node!), `fieldStr`, `fieldStrOrNull`, `fieldBool`, `fieldInt`, `fieldNode(name string, n Node)` (writes `null` when `n == nil`), `fieldTokens(name string, toks []token.Token)` (delegates to `token.MarshalParityJSON`).
      - Typed-pointer nil-safe helpers (prevents Go's typed-nil interface trap where `Node((*Block)(nil)) != nil`!):
        - `func writePtrNode[P interface{ comparable; Node }](w *jsonWriter, p P)`: `var zero P; if p == zero { w.raw("null"); return }; w.writeNode(p)`.
        - `func fieldPtrNode[P interface{ comparable; Node }](w *jsonWriter, name string, p P)`: `w.fieldKey(name); writePtrNode(w, p)`.
      - Shared composite helpers:
        - `writePosFields(p token.Pos)`: if `p.Line != 0` writes `,"_line":<Line>`; if `p.Col != 0` writes `,"_col":<Col>`.
        - `writeParams(params []Param)`: writes `[` … `]` (`[]` when empty); each param is `{"name":<Name>,"type":<Type>,"variadic":<Variadic>}`.
        - `writeNamedReturns(named []NamedReturn)`: writes `,"_namedReturns":[` … `]`; each entry is `{"name":<strOrNull(Name)>,"type":<writeNode(Type)>}` (uses plain `writeNode` with `extra == nil`, breaking the single-named-return self-cycle!).
        - `writeReturnType(ret TypeNode, named []NamedReturn)`: if `ret == nil` writes `null`; else if `len(named) > 0` calls `writeNodeWithExtra(ret, func() { w.writeNamedReturns(named) })`; else calls `writeNode(ret)`.
        - `writeTargetDirective(td *TargetDirective)`: `null` if `td == nil`, else `{"value":<Value>,"line":<Pos.Line>,"col":<Pos.Col>,"beforePackage":<BeforePackage>}`.
        - `writeEmbedDirective(ed *EmbedDirective, includeTok bool, includeInFunc bool, inFunc bool)`: if `ed == nil`, write `"null"` and return; otherwise write `{"line":<Pos.Line>,"col":<Pos.Col>,"patterns":[<str...>]` (`[]` when empty) + optional `,"error":<Error>` when `Error != ""` + optional `,"_tok":<TokIndex>` when `includeTok` + optional `,"inFunc":true` when `includeInFunc && inFunc` + `}`.
      - Node dispatch pseudocode:
        ```go
        func (w *jsonWriter) writeNode(n Node) { w.writeNodeWithExtra(n, nil) }
        func (w *jsonWriter) writeNodeWithExtra(n Node, extra func()) {
            if w.err != nil { return }
            if n == nil { w.raw("null"); return }
            w.raw(`{"kind":`)
            w.str(n.Kind())
            w.writeNodeFields(n) // switch on concrete *ast.T; Tasks 11-15 add cases
            if extra != nil { extra() }
            w.writePosFields(n.Pos())
            w.raw("}")
        }
        ```
        In Task 10, `writeNodeFields(n)` only has `default: w.err = fmt.Errorf("ast: unsupported node kind %T", n)`.
      - Exact `MarshalDirectivesJSON(d *Directives)` output: `{"target":<strOrNull>,"targetDirective":<writeTargetDirective>,"intrinsics":[[line,name],...],"natives":[[line,name],...],"embedDirectives":[<writeEmbedDirective(..., includeTok=true, includeInFunc=false, false)...>]}` (`[]` when empty for `intrinsics`, `natives`, `embedDirectives`).
    - Gotchas: NEVER use `encoding/json.Marshal` (escapes `<`/`>`/`&` and breaks `\udcXX`); NEVER iterate Go maps; concrete struct pointer fields (`*Block`, `*PackageDecl`, `*ForStmt`, etc.) MUST use `fieldPtrNode`/`writePtrNode` rather than `fieldNode`/`writeNode` directly so a typed `nil` pointer emits `"null"` instead of passing a non-nil interface holding a nil pointer.
    - Non-goals: do NOT wire any of the 64 node kinds in `writeNodeFields` yet (Tasks 11–15).
  - Test: `internal/ast/json_core_test.go` — `MarshalDirectivesJSON(nil) -> "null"`; empty `&Directives{}` -> `{"target":null,"targetDirective":null,"intrinsics":[],"natives":[],"embedDirectives":[]}`; full `Directives` with `Target: "wasm"`, `TargetDirective`, `Intrinsics`, `Natives`, `EmbedDirective{Patterns: []string{"\xff", "a.txt"}, TokIndex: 3}`, misplaced `EmbedDirective{Patterns: nil, Error: "misplaced compiler directive", TokIndex: -1}` → verifies `"\udcff"`, `"_tok":3`, `"_tok":-1`, `"patterns":[]`, `"error"` present only when non-empty; `MarshalParityJSON(nil) -> "null"`; define a test-only `type unknownTestNode struct{ NodePos }` (`Kind() -> "Unknown"`) and assert `MarshalParityJSON(&unknownTestNode{})` returns an error (stays green across Tasks 11–15 without ever rewriting this test); `writePtrNode` / `fieldPtrNode` emit `"null"` for a typed `(*Block)(nil)` pointer; `-count=5` byte-identical.
  - Done when: `go test -race -count=5 -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 11: `MarshalParityJSON` for the 13 type kinds
  - Files: `internal/ast/json_types.go`, `internal/ast/json.go`, `internal/ast/json_types_test.go`
  - Spec:
    - Package `ast` (`internal/ast/json_types.go`) + add the 13 `*ast.<TypeKind>` cases to `writeNodeFields` in `internal/ast/json.go`.
    - JS anchors: `src/parser/types.js` (every returned object literal), `src/parser/declarations.js` (`parseReturnType`).
    - Existing Go dependencies (Task 10): `jsonWriter` helpers (`fieldKey`, `fieldStr`, `fieldBool`, `fieldNode`, `writeNode`, `writeParams`, `writeReturnType`, `writePosFields`) in `internal/ast/json.go`.
    - Exact JSON fields per kind (after `"kind"` written by `writeNodeWithExtra`, before automatic `_line`/`_col`):
      - `*ArrayType`: if `t.InferLen` → `"inferLen":true,"elem":<Node>`; else → `"size":<Node|null>,"elem":<Node>`.
      - `*SliceType`: `"elem":<Node>`.
      - `*MapType`: `"key":<Node>,"value":<Node>`.
      - `*PointerType`: `"base":<Node>`.
      - `*FuncType`: `"params":[...],"returnType":<writeReturnType(t.ReturnType, t.NamedReturns)>`.
      - `*StructType`: `"fields":[...]` (`[]` when empty); each `StructField` is `{"names":[<str...>],"type":<Node>[, "embedded":true,"embeddedName":<str> if Embedded],"tag":<null if Tag==nil else str(*Tag)>}` (note exact JS key order: `names`, `type`, optional `embedded`+`embeddedName`, `tag`).
      - `*InterfaceType`: `"methods":[...],"embeds":[...]` (`[]` when empty) + optional `"unionConstraint":<Node>` when `UnionConstraint != nil` + optional `"extraUnions":[...]` when `len(ExtraUnions) > 0`; each `InterfaceMethod` is `{"name":<str>,"params":[...],"returnType":<writeReturnType(m.ReturnType, m.NamedReturns)>}`.
      - `*TupleType`: `"types":[...]` (`[]` when empty).
      - `*TypeName`: `"name":<str>`.
      - `*GenericTypeName`: `"name":<str>,"typeArgs":[...]` (`[]` when empty).
      - `*TypeParam`: `"name":<str>,"constraint":<Node>`.
      - `*UnionConstraint`: `"terms":[...]` (`[]` when empty); each `UnionTerm` is `{"approx":<bool>,"type":<Node>[, "_line":L,"_col":C]}` delegating position emission to `w.writePosFields(term.Pos)` (avoids emitting `"_col":0` if only `Line` is set, matching `writePosFields`).
      - `*TypeExpr`: `"type":<Node>`.
    - Gotchas: `StructField.Tag`: `nil -> null`, `ptr("") -> ""`, `ptr("json:\"a\"") -> "\"json:\\\"a\\\"\""`; single-named-return cycle (`FuncType{ReturnType: tn, NamedReturns: []NamedReturn{{Name: "r", Type: tn}}}`) must serialize `"_namedReturns":[{"name":"r","type":{"kind":"TypeName","name":"int"}}]` with NO nested `"_namedReturns"` on the inner `type`; mixed named returns `Name == ""` serializes `"name":null`.
    - Non-goals: `ArrayType{Size: &BasicLit{...}}` (non-type `Expr` size) is tested in Task 12 once expression kinds are wired (in Task 11, test `ArrayType{InferLen: true}` and `ArrayType{Size: &TypeExpr{Type: &TypeName{Name: "N"}}}` / `Size: nil`).
  - Test: `internal/ast/json_types_test.go` — exact JSON string assertions for all 13 type kinds: `ArrayType` (`InferLen: true` omits `size`, `InferLen: false` omits `inferLen`), `StructField` (`Tag: nil -> "tag":null`, `Tag: ptr("") -> "tag":""`, normal vs `Embedded: true`), `InterfaceType` (empty, with `UnionConstraint`, with `ExtraUnions`, with method having single-named-return cycle & mixed `Name: ""` → `null`), `UnionTerm` with/without `Pos`, `Pos` on `SliceType`/`InterfaceType`/`PointerType`/`TypeName`/`GenericTypeName`, `TypeExpr`, `-count=5` deterministic; also define test helper `func sampleTypeNodes() []Node` returning one valid instance of each of the 13 type kinds (reused by Task 15's 64-kind determinism test).
  - Done when: `go test -race -count=5 -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 12: `MarshalParityJSON` for the 18 expression kinds
  - Files: `internal/ast/json_exprs.go`, `internal/ast/json.go`, `internal/ast/json_exprs_test.go`
  - Spec:
    - Package `ast` (`internal/ast/json_exprs.go`) + add the 18 `*ast.<ExprKind>` cases to `writeNodeFields` in `internal/ast/json.go`.
    - JS anchors: `src/parser/expressions.js` (every returned expression object literal).
    - Existing Go dependencies (Tasks 10–11): `jsonWriter` helpers + `writeNodeWithExtra`, `writeParams`, `writeReturnType` (`internal/ast/json.go`), `token.AppendParityString`.
    - Exact JSON fields per kind (after `"kind"`, before `_line`/`_col`):
      - `*Ident`: `"name":<str>`.
      - `*BasicLit`: `"litKind":<str>,"value":<str>` + optional `"raw":<str>` when `Raw != ""` + optional `"rune":true` when `Rune`.
      - `*ImagLit`: `"value":<str>` + optional `"raw":<str>` when `Raw != ""`.
      - `*UnaryExpr`: `"op":<str>,"operand":<Node>`.
      - `*BinaryExpr`: `"left":<Node>,"op":<str>,"right":<Node>`.
      - `*CallExpr`: `"func":<Node>,"args":[...]` (`[]` when empty); for arg `i`, if `i < len(e.Spread) && e.Spread[i]` call `w.writeNodeWithExtra(arg, func() { w.fieldBool("_spread", true) })`, else `w.writeNode(arg)`.
      - `*SelectorExpr`: `"expr":<Node>,"field":<str>`.
      - `*IndexExpr`: `"expr":<Node>,"index":<Node>`.
      - `*SliceExpr`: `"expr":<Node>,"low":<Node|null>,"high":<Node|null>,"max":<Node|null>`.
      - `*CompositeLit`: `"typeExpr":<Node|null>,"elems":[...]` (`[]` when empty).
      - `*KeyValueExpr`: `"key":<Node>,"value":<Node>`.
      - `*FuncLit`: `"params":[...],"returnType":<writeReturnType(e.ReturnType, e.NamedReturns)>,"body":<Node|null>,"async":<bool>` (`async` ALWAYS emitted, even `false`!).
      - `*AwaitExpr`: `"expr":<Node>`.
      - `*TypeAssertExpr`: `"expr":<Node>,"type":<Node>`.
      - `*TypeConversion`: `"targetType":<Node>,"expr":<Node>`.
      - `*InstantiationExpr`: `"expr":<Node>,"typeArgs":[...]` (`[]` when empty).
      - `*RangeExpr`: `"expr":<Node>`.
      - `*TypeSwitchExpr`: `"expr":<Node>`.
    - Gotchas: `FuncLit` ALWAYS emits `"async":false` or `"async":true` (unlike `FuncDecl`/`MethodDecl` which omit `async` when false); `FuncLit.Body` has concrete type `*Block` so MUST use `fieldPtrNode(w, "body", e.Body)` (never `w.fieldNode("body", e.Body)`, which boxes typed `nil` into a non-nil `Node` interface!); `BasicLit.Value` with invalid UTF-8 (`"\xff"`) MUST serialize via `token.AppendParityString` as `"\udcff"`; `BasicLit{LitKind: "INT", Value: "97", Rune: true}` omits `"raw"` when `Raw == ""`.
    - Non-goals: `FuncLit` with non-nil `*Block` body is tested in Task 13 once statement kinds are wired (Task 12 tests `FuncLit{Body: nil}` → `"body":null`).
  - Test: `internal/ast/json_exprs_test.go` — exact JSON string assertions for all 18 expr kinds incl.: `CallExpr` with `Spread: []bool{false, true}` attaching `"_spread":true` on arg 1 only, `BasicLit` rune omitting `"raw"`, `BasicLit` numeric with `"raw":"017"`, `BasicLit` string `"a\xffb"` → `"a\udcffb"`, `ImagLit` with `"raw":"017i"`, `FuncLit` emitting `"async":false` and `"async":true` + `_namedReturns`, `ArrayType{Size: &BasicLit{...}}`, `CompositeLit` with `nil`, `&Ident{}`, and `&SliceType{}` `TypeExpr`, `-count=5` deterministic; also define test helper `func sampleExprNodes() []Node` returning one valid instance of each of the 18 expr kinds (reused by Task 15's 64-kind determinism test).
  - Done when: `go test -race -count=5 -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 13: `MarshalParityJSON` for the 14 statement kinds
  - Files: `internal/ast/json_stmts.go`, `internal/ast/json.go`, `internal/ast/json_stmts_test.go`
  - Spec:
    - Package `ast` (`internal/ast/json_stmts.go`) + add the 14 `*ast.<StmtKind>` cases to `writeNodeFields` in `internal/ast/json.go`.
    - JS anchors: `src/parser/statements.js` (every returned statement object literal).
    - Existing Go dependencies (Tasks 10–12): `jsonWriter` helpers (`fieldKey`, `fieldStr`, `fieldStrOrNull`, `fieldBool`, `fieldNode`, `writeNode`) in `internal/ast/json.go`.
    - Exact JSON fields per kind (after `"kind"`, before `_line`/`_col`):
      - `*Block`: `"stmts":[...]` (`[]` when empty) + optional `"_emptyStmt":true` when `EmptyStmt`.
      - `*IfStmt`: `"init":<Node|null>,"cond":<Node|null>,"body":<Node|null>,"elseBody":<Node|null>`.
      - `*ForStmt`: `"init":<Node|null>,"cond":<Node|null>,"post":<Node|null>,"body":<Node|null>`.
      - `*ReturnStmt`: `"values":[...]` (`[]` when empty).
      - `*BranchStmt`: `"keyword":<str>` + optional `"label":<str>` when `Label != ""`.
      - `*AssignStmt`: `"lhs":[...],"op":<str>,"rhs":[...]` (`[]` when empty).
      - `*DefineStmt`: `"lhs":[...],"rhs":[...]` (`[]` when empty).
      - `*IncDecStmt`: `"expr":<Node>,"op":<str>`.
      - `*ExprStmt`: `"expr":<Node>`.
      - `*SwitchStmt`: `"init":<Node|null>,"tag":<Node|null>,"cases":[...]` (`[]` when empty).
      - `*CaseClause`: `"list":<null if List==nil else [...]>` + `"stmts":[...]` (`[]` when empty).
      - `*TypeSwitchStmt`: `"init":<Node|null>,"assign":<strOrNull(Assign)>,"expr":<Node>,"cases":[...],"_assignNode":<Node|null>`; each `TypeSwitchCase` is `{"types":<null if Types==nil else [...]>, "stmts":[...]}`.
      - `*LabeledStmt`: `"label":<str>,"body":<Node>`.
      - `*DeferStmt`: `"call":<Node>`.
    - Gotchas: `CaseClause.List == nil` (`default:`) → `"list":null`, `[]Expr{}` → `"list":[]`; `TypeSwitchCase.Types == nil` (`default:`) → `"types":null`; `TypeSwitchStmt.Assign == ""` → `"assign":null`; `Block.EmptyStmt == false` MUST omit `"_emptyStmt"`; concrete pointer fields `IfStmt.Body` / `ForStmt.Body` (`*Block`) MUST use `fieldPtrNode` and `SwitchStmt.Cases` (`[]*CaseClause`) MUST use `writePtrNode`.
    - Non-goals: statement-position `VarDecl`/`ConstDecl`/`TypeDecl` are wired and tested in Task 14.
  - Test: `internal/ast/json_stmts_test.go` — exact JSON string assertions for all 14 stmt kinds incl.: `Block` with/without `Pos` and `EmptyStmt: true/false`, `BranchStmt` with/without `Label`, `CaseClause` with `List: nil` vs `[]Expr{}` vs exprs, `TypeSwitchStmt` with `Assign: ""` → `null` vs `Assign: "v"` + `AssignNode: &Ident{Name: "v"}` and `default` vs typed `TypeSwitchCase`, `FuncLit` with `*Block` body, `-count=5` deterministic; also define test helper `func sampleStmtNodes() []Node` returning one valid instance of each of the 14 stmt kinds (reused by Task 15's 64-kind determinism test).
  - Done when: `go test -race -count=5 -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 14: `MarshalParityJSON` for the 10 declaration kinds
  - Files: `internal/ast/json_decls.go`, `internal/ast/json.go`, `internal/ast/json_decls_test.go`
  - Spec:
    - Package `ast` (`internal/ast/json_decls.go`) + add the 10 `*ast.<DeclKind>` cases to `writeNodeFields` in `internal/ast/json.go`.
    - JS anchors: `src/parser/index.js` (`parse`, `parsePackage`, `parseImport`), `src/parser/declarations.js` (`parseFuncOrMethod`, `parseAsyncFuncOrMethod`, `_parseTypeSpec`, `parseVarDecl`, `parseVarSpec`, `parseConstDecl`), `src/parser/templ.js` (`_parseDecl`, `parseCssDecl`, `parseTemplDecl`).
    - Existing Go dependencies (Tasks 10–13): `jsonWriter` helpers (`writeParams`, `writeReturnType`, `writeTargetDirective`, `writeEmbedDirective`, `writePosFields`, `fieldStrOrNull`) in `internal/ast/json.go`.
    - Exact JSON fields per kind (after `"kind"`, before `_line`/`_col`):
      - `*Program`: `"pkg":<Node|null>,"imports":[...],"decls":[...],"target":<strOrNull(Target)>,"_targetDirective":<writeTargetDirective(TargetDirective)>,"unclaimedEmbeds":[...]` (`[]` when empty; each `EmbedRef` uses `writeEmbedDirective(ref.Directive, includeTok=false, includeInFunc=true, ref.InFunc)`). MUST omit `Filename`, `Source`, and `EmbedDirective.TokIndex`.
      - `*PackageDecl`: `"name":<str>`.
      - `*ImportDecl`: `"imports":[...]` (`[]` when empty); each `ImportSpec` is `{"path":<str>,"alias":<strOrNull(Alias)>,"_line":<Pos.Line>,"_col":<Pos.Col>,"line":<PathPos.Line>,"col":<PathPos.Col>}`.
      - `*FuncDecl`: `"name":<str>,"typeParams":<null if nil else [...]>` + `"params":[...],"returnType":<writeReturnType(ReturnType, NamedReturns)>,"body":<Node|null>` + optional `"intrinsic":<str>` when `Intrinsic != ""` + optional `"native":<str>` when `Native != ""` + conditional `"_bodyless":<bool>` **iff** `Intrinsic != "" || Native != ""` + optional `"async":true` when `Async`.
      - `*MethodDecl`: optional `"native":<str>` when `Native != ""` + `"recvName":<str>,"recvType":<Node>,"recvPointer":<bool>,"name":<str>,"params":[...],"returnType":<writeReturnType(ReturnType, NamedReturns)>,"body":<Node|null>` + optional `"async":true` when `Async`. (NEVER emits `intrinsic` or `_bodyless`).
      - `*VarDecl`: `"decls":[...]` (`[]` when empty); each `VarSpec` is `{"names":[<str...>],"type":<Node|null>,"value":<null if Value==nil else [...]>, "_line":<Pos.Line>,"_col":<Pos.Col>,"_namePos":[{"_line":L,"_col":C},...]}` + optional `"embeds":[<writeEmbedDirective(..., includeTok=false, includeInFunc=false, false)...>]` **iff** `len(Embeds) > 0`.
      - `*ConstDecl`: `"decls":[...]` (`[]` when empty); each `ConstSpec` is `{"names":[<str...>],"type":<Node|null>,"value":[...],"_line":<Pos.Line>,"_col":<Pos.Col>}`.
      - `*TypeDecl`: `"name":<str>,"typeParams":<null if nil else [...]>` + `"type":<Node>,"isAlias":<bool>`.
      - `*CssDecl`: `"name":<str>,"params":[...],"cssText":<str>`.
      - `*TemplDecl`: `"name":<str>,"params":[...],"body":[...]` (`[]` when empty).
    - Gotchas: `ImportSpec.Alias == ""` → `"alias":null`; `FuncDecl` with `Native: "foo", Bodyless: false` MUST emit `"_bodyless":false`, whereas plain `FuncDecl` omits `"_bodyless"`; `FuncDecl`/`MethodDecl`/`TemplDecl`/`CssDecl` emit `"_line"` only when `StartPos.Col == 0`; `VarDecl`/`ConstDecl`/`TypeDecl` inside a `*Block` emit `"_line"`/`"_col"` when `StartPos` is set; concrete pointer fields `Program.Package` (`*PackageDecl`), `FuncDecl.Body` / `MethodDecl.Body` (`*Block`) MUST use `fieldPtrNode` and typed-pointer slices (`Program.Imports`, `FuncDecl.TypeParams`, `TypeDecl.TypeParams`) MUST use `writePtrNode`.
    - Non-goals: `TemplDecl` with non-empty `Body` (`TemplNode` children) is tested in Task 15 (Task 14 tests `TemplDecl{Body: nil} -> "body":[]`).
  - Test: `internal/ast/json_decls_test.go` — exact JSON string assertions for all 10 decl kinds: `Program` omits `Filename`/`Source`/`_tok` and emits `target: null`, `_targetDirective`, `unclaimedEmbeds` (with `inFunc: true` vs omitted); `ImportSpec` with `Alias: ""` → `null` vs `Alias: "."`; `FuncDecl` single/multi/mixed named returns (cycle-free), `Native` with `Bodyless: false` vs `Intrinsic` with `Bodyless: true` vs plain func omitting `_bodyless`, `Async: true` vs omitted; `MethodDecl` with `Native`/`Async`; `VarDecl`/`ConstDecl`/`TypeDecl` at top-level and inside a `*Block` with `Pos`; `VarSpec.Embeds` present vs omitted; `CssDecl`; `TemplDecl` with empty `Body`; `-count=5` deterministic; also define test helper `func sampleDeclNodes() []Node` returning one valid instance of each of the 10 decl kinds (reused by Task 15's 64-kind determinism test).
  - Done when: `go test -race -count=5 -v ./internal/ast` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 15: `MarshalParityJSON` for the 9 templ kinds + full 64-kind determinism table
  - Files: `internal/ast/json_templ.go`, `internal/ast/json.go`, `internal/ast/json_test.go`
  - Spec:
    - Package `ast` (`internal/ast/json_templ.go`) + add the 9 `*ast.<TemplKind>` cases to `writeNodeFields` in `internal/ast/json.go` (completing all 64 kinds!).
    - JS anchors: `src/parser/templ.js` (every returned templ node + `attach` non-enumerable properties + `parseAttrExprs`).
    - Existing Go dependencies (Tasks 3, 10–14): `jsonWriter` helpers (`fieldTokens`, `fieldNode`, `fieldStr`, `fieldBool`, `writeNode`) in `internal/ast/json.go`, `token.MarshalParityJSON` (`internal/token/json.go`).
    - Exact JSON fields per kind (after `"kind"`, before `_line`/`_col`):
      - `*TemplElement`: `"tag":<str>,"attrs":[...],"children":[...]` (`[]` when empty); each `TemplAttr` switches on `Kind`:
        - `"static"`: `{"kind":"static","name":<str>,"value":<str>}`
        - `"bool"`: `{"kind":"bool","name":<str>}`
        - `"ref"`: `{"kind":"ref","value":<str>}` (NO `name`)
        - `"expr"` or `"cond-bool"`: `{"kind":<str>,"name":<str>,"tokens":<token.MarshalParityJSON>,"expr":<Node|null>[, "exprError":<str> if ExprError != ""]}`
        - unknown `Kind`: set `w.err = fmt.Errorf("ast: unsupported templ attr kind %q", a.Kind)`.
      - `*TemplText`: `"value":<str>`.
      - `*TemplExpr`: `"tokens":<token.MarshalParityJSON>,"expr":<Node|null>` + optional `"exprError":<str>` when `ExprError != ""`.
      - `*TemplComponent`: `"tokens":<token.MarshalParityJSON>,"raw":<bool>,"expr":<Node|null>` + optional `"exprError":<str>` when `ExprError != ""` (`raw` ALWAYS emitted).
      - `*TemplChildren`: `"name":<str>,"expr":<Node|null>` + optional `"exprError":<str>` when `ExprError != ""`.
      - `*TemplIf`: `"condTokens":<token.MarshalParityJSON>,"then":[...],"else_":<null if Else==nil else [...]>, "expr":<Node|null>` + optional `"exprError":<str>` when `ExprError != ""`.
      - `*TemplFor`: `"stmtTokens":<token.MarshalParityJSON>,"body":[...],"forStmt":<Node|null>` + optional `"forError":<str>` when `ForError != ""`.
      - `*TemplSwitch`: `"exprTokens":<token.MarshalParityJSON>,"cases":[...],"expr":<Node|null>` + optional `"exprError":<str>` when `ExprError != ""`.
      - `*TemplCase`: `"caseTokens":<null if CaseTokens==nil else token.MarshalParityJSON>,"body":[...],"expr":<Node|null>` + optional `"exprs":[...]` when `Exprs != nil` + optional `"exprError":<str>` when `ExprError != ""`.
    - Gotchas: `TemplCase.CaseTokens == nil` (`default:`) → `"caseTokens":null` (do NOT delegate `nil` to `token.MarshalParityJSON`, which returns `[]`!); `TemplCase.Exprs == nil` omits `"exprs"`; `TemplIf` JSON key is `"else_"` (`nil -> null`, non-nil empty `-> []`); `TemplComponent` always emits `"raw"`; concrete pointer field `TemplFor.ForStmt` (`*ForStmt`) MUST use `fieldPtrNode` and `TemplSwitch.Cases` (`[]*TemplCase`) MUST use `writePtrNode`.
    - Non-goals: no lexer or parser implementation (`02-frontend/04–08`).
  - Test: `internal/ast/json_test.go` — exact JSON assertions for all 9 templ kinds (all 5 `TemplAttr` kinds + unknown attr kind error, `TemplIf` `"else_":null` vs `[]` vs nested `TemplIf`, `TemplCase` `default` with `"caseTokens":null` and omitted `"exprs"` vs multi-case with `"exprs"` vs `"exprError"`, `TemplFor` with `*ForStmt` vs `"forError"`, `TemplComponent` `raw: true/false`, `TemplChildren` with `Expr`/`ExprError`, `TemplDecl` with `TemplElement` body) + `sampleTemplNodes() []Node` (9 kinds), PLUS a concise 64-kind determinism test concatenating `sampleTypeNodes()`, `sampleExprNodes()`, `sampleStmtNodes()`, `sampleDeclNodes()`, and `sampleTemplNodes()` (avoiding re-constructing all 64 structs inline!) and verifying `len(cases) == 64`, 64 distinct `Kind()` values, `"kind"` is the first JSON key (`strings.HasPrefix(s, "{\"kind\":\"")`), valid JSON parsing back cleanly, and `-count=5` byte-identical output.
  - Done when: `go test -race -count=5 -v ./internal/token/... ./internal/ast/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
