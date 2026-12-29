# Go Parser Core — Part 1: Foundation, Tags, Types & Signatures — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`), [04-go-lexer-plan.md](04-go-lexer-plan.md), and [05-templ-lexer-plan.md](05-templ-lexer-plan.md) (`internal/lexer`). Split from the original `05-go-parser-core-plan.md` so every task is ≤123 JS code LOC for `Qwen4 A3B`. Prerequisite for [07-go-parser-exprs-and-stmts-plan.md](07-go-parser-exprs-and-stmts-plan.md) and [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md). Re-audited on `a14b8df1` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, JS→Go gotchas, and concrete test assertions: ports `src/parser/{index,import-specs,struct-tag,types,type-expr}.js` plus `src/parser/declarations.js` signature helpers (`_isGenericResultType` … `parseReturnType`). **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the first half of `internal/parser`: `ParseError` (both formats, with `HasLineText`), token primitives, package/import parsing, `ImportSpecs`/`ImportAliases`, `ParseStructTag`/`ParseJSONTag`, all type syntax + exported `ExprToTypeNode`, and function signatures (`parseSignature`/`parseParamList`/`parseReturnType` with cycle-free `NamedReturns`).

**Done means:**
- `go vet . ./cmd/... ./internal/...` and `go test -race -count=5 ./internal/parser/...` pass with deterministic output across core, import specs, struct tags, types, `ExprToTypeNode`, and signatures.
- Both `ParseError` formats (`err()` with file + source line context, including blank lines via `HasLineText` and omitting context when `source == ""`, and `expect()` without file/source) match `src/parser/index.js` (`ParseError`, `Parser.expect`, `Parser.err`) byte-for-byte.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Parser foundation, `stubs.go` for unported productions, package/imports, `ImportSpecs`/`ImportAliases`, struct/JSON tags, type syntax + `ExprToTypeNode`, function signatures | `internal/parser/{parser,stubs,import_specs,struct_tag,types,types_struct,types_iface,type_expr,signatures}.go` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Expressions, bracket/generic disambiguation, `type_param_split`, statements | [07-go-parser-exprs-and-stmts-plan.md](07-go-parser-exprs-and-stmts-plan.md) | Split so every task stays ≤125 JS code LOC |
| **Excluded: deferred** | Remaining declarations (`src/parser/declarations.js` `parseTopDecl`..`_opensTypeParams`, `parseTypeDecl`..`_substituteIota`), `.templ` parser, `stubs.go` deletion, `"parse"` RPC & AST parity gate | [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md) | Lands after `07` |
| **Excluded: deferred** | `isPackageMemberRef` (`src/parser/import-specs.js`) | Callers `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js` | Reads checker types; ports in `04-lowering/01` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Error format, blank line & empty source | Two forms: `Parser.err` → `Parse error at t.go:2:9: Expected type, got '{' (got { "{")\n  2 \| func f( {` (when `source != ""` and `lineStr === ""`, appends `"\n  L \| "`; when `source === ""` or `line` is out of range, appends nothing because JS checks `if (token.line && sourceCode)`); `Parser.expect` passes no filename/source → `Parse error at 2:26: expected '{' (got INT "3")`. `HasLineText bool` distinguishes a blank line in non-empty source from omitted/empty source | `src/parser/index.js` (`ParseError`, `Parser.expect`, `Parser.err`); Node probe on normal, `"package p\n"`, `""`, and OOB line |
| Struct & JSON tags | `src/parser/struct-tag.js` exports `parseStructTag` (returns `Map<string, string>`, first duplicate key wins, custom `unquoteTagValue` preserves unknown escapes `\x`/`\z` and maps `\0` → `\x00`) and `parseJsonTag` (returns `{ name: string\|null, omitempty, ignored, options }`; `json:"-"` sets `name: "-"`, `ignored: true`; used by `src/typechecker/resolve.js`) | `src/parser/struct-tag.js` (`unquoteTagValue`, `parseStructTag`, `parseJsonTag`); Node probes on `a14b8df1` |
| Import iteration & positions | `importSpecs(programs)` yields `[program, spec]` pairs; `importAliases(program, path, defaultName)` returns insertion-order set skipping `"_"` and `"."`. Each `ImportSpec` carries `_line/_col` (`Pos`) and path token `line/col` (`PathPos`) | `src/parser/import-specs.js` (`importSpecs`, `importAliases`); `src/parser/index.js` (`Parser.parseImport`) |
| `TYPE_NAME_TOKENS` & `ExprToTypeNode` | Predeclared type names (`int`, `float64`, `string`, `bool`, `any`, `byte`, `rune`, `error`) all lex as `T.IDENT` (never keyword kinds; `T.INT` is integer literals). `exprToTypeNode` is imported by `src/typechecker/expressions.js`, so Go must export `ExprToTypeNode` | Node lex probe on all 8 names (`src/lexer/lexer.js` `KEYWORDS`); `grep -rn exprToTypeNode src/` |
| Map key & embedded type positions | `parseMapType` sets `key._line ??= keyTok.line; key._col ??= keyTok.col` (so non-`TypeName` keys like `map[[]int]int` carry `Pos` at the key start). In `parseStructType`, `*Base`/`*pkg.Base` set `PointerType.Pos` at `*`, `_embeddedTypeName` sets `TypeName`/`GenericTypeName` `Pos` from `this.peek()` (token after the name), and bare `Plain` has no `Pos`. In `parseInterfaceType`, `int \| string` and `_parseTypeSetElement` leave term 0's `Pos` unset while `_parseUnionTerm` sets it | `src/parser/types.js` (`parseMapType`, `parseStructType`, `_embeddedTypeName`, `_parseTypeSetElement`, `parseInterfaceType`); Node AST probes on `a14b8df1` |
| Struct helper dependency | `parseStructType` (`src/parser/types.js`) calls `_bracketEndsEmbeddedField` and `_embeddedTypeName` on `*Base`, `pkg.Base`, and every `name [...]` field (`a []int`, `Inner[T]`). Porting those two helpers in Task 6 before `parseStructType` in Task 7 avoids forward stubs | `src/parser/types.js` (`parseStructType`, `_bracketEndsEmbeddedField`, `_embeddedTypeName`) |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package parser

type Options struct {
	Generated bool // allows `Name = Type` embedded fields in compiler-generated Go
}

type ParseError struct {
	File        string      `json:"file,omitempty"` // empty for expect()-raised errors
	Line        int         `json:"line"`
	Col         int         `json:"col"`
	Message     string      `json:"message"`
	Text        string      `json:"text,omitempty"`     // optional raw message override (for TemplParser unclosed-tag errors)
	Got         token.Token `json:"got"`
	LineText    string      `json:"lineText,omitempty"` // empty for expect()-raised errors or blank line
	HasLineText bool        `json:"hasLineText,omitempty"`
}
// Error returns Text when non-empty, else formats exactly as src/parser/index.js ParseError:
//   "Parse error at <file:>L:C: <msg> (got <TYPE> \"<value>\")[\n  L | <line>]"
// appending "\n  L | <LineText>" whenever HasLineText is true (even if LineText == "").
func (e ParseError) Error() string

// Parse stops at the first error, like the JS parser: the slice holds at most one entry.
func Parse(tokens []token.Token, dirs *ast.Directives, filename, source string, opts Options) (*ast.Program, []ParseError)
func ParseTempl(tokens []token.Token, dirs *ast.Directives, filename, source string) (*ast.Program, []ParseError)

// Exported because internal/checker (03-checker/02) converts IndexExpr.Index to a TypeNode.
func ExprToTypeNode(expr ast.Expr) ast.TypeNode

type ProgramSpec struct { Program *ast.Program; Spec *ast.ImportSpec }
func ImportSpecs(progs []*ast.Program) []ProgramSpec                  // source order, program order; non-nil
func ImportAliases(p *ast.Program, path, defaultName string) []string // source/insertion order (matching JS Set); skips "_" and "."; non-nil

type StructTag = *jscompat.OrderedMap[string, string]
type JSONTag struct {
	Name      string
	HasName   bool
	OmitEmpty bool
	Ignored   bool
	Options   []string
}
func ParseStructTag(raw string) StructTag
func ParseJSONTag(raw string) JSONTag
```
- **Internal error unwinding:** `expect()` and `err()` unwind immediately via `panic(parseBail{err: e})` (matching JS `throw new ParseError(...)`), so every internal production (`parseType`, `parseExpr`, `parseStmt`, `parseTopDecl`, etc.) keeps its clean JS return shape. `Parse`, `ParseTempl`, and unexported `catchParseError(fn func()) (ParseError, bool)` (reused by unit tests, `02-frontend/07`'s `speculate`, and `02-frontend/08`'s `templ_exprs.go`) recover only `parseBail` and re-panic any other value so real runtime panics are never swallowed.
- **Templ mode:** `Parser` carries `isTempl bool`; `ParseTempl` constructs a `Parser` with `isTempl: true` and runs the same `parse()` loop (in `02-frontend/08`, `parseTopDecl` dispatches `token.TEMPL_KW`/`token.CSS_KW` when `p.isTempl` is set).
- **Signature return contract (cycle-free `NamedReturns`):** `parseReturnType(inTypeExpr bool) (ast.TypeNode, []ast.NamedReturn)` and `parseSignature() ([]ast.Param, ast.TypeNode, []ast.NamedReturn)` return `NamedReturns` alongside the return type so `FuncType` (Task 5), `InterfaceMethod` (Task 6), and `FuncDecl`/`MethodDecl`/`FuncLit` (`07`/`08`) store `NamedReturns` directly on the signature holder without mutating `TypeNode` into a cycle.
- **Shared bracket element struct:** `type bracketElem struct { node ast.Node; isType bool }` (defined in `parser.go` so `parseBracketList() []bracketElem` and `bracketListTypes(elems []bracketElem) []ast.TypeNode` match `02-frontend/07` `brackets.go` with zero signature churn).
- **Stubs (`internal/parser/stubs.go`):** Productions not yet ported live in `stubs.go` and bail with `panic(parseBail{err: ParseError{Message: "not yet ported: <production>"}})`: initially `parseTopDecl`, `parseType`, `parseSliceOrArrayType`, `parseMapType`, `parseFuncType`, `parseStructType`, `parseInterfaceType`, `parseParamList`, `parseReturnType`, `parseExpr(minPrec int, noCompLit bool)`, `parseBracketList`, `bracketListTypes`, `parseTemplDecl`, `parseCssDecl`. Each task removes the stubs it implements; `02-frontend/08` Task 7 deletes `stubs.go`.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program` (any `key` `Pos` in `parseMapType` is set via `ast.SetStartPos` during construction before returning `*ast.MapType`).
- Go maps are lookup-only; all emitted lists keep source/insertion order (`01-prep/10` *Deterministic output*).
- `peek()` and `peek2()` guard against `pos >= len(tokens)` / `pos+1 >= len(tokens)` by returning an `EOF` token so lookahead never panics on truncated streams.

### 3. Edge Cases & Error Handling
- **`ParseError` context line:** `source == ""` (empty string) sets `HasLineText: false` even for line 1 (Go `strings.Split("", "\n")` yields `[""]`, so `err()` must guard `p.source != "" && tok.Pos.Line > 0 && tok.Pos.Line <= len(lines)`). A blank line inside a non-empty source (e.g. `"package p\n"` line 2) sets `HasLineText: true, LineText: ""` and formats `"\n  2 | "`.
- **`TYPE_NAME_TOKENS` (`src/parser/types.js`):** Match `t.Kind == token.IDENT` only; predeclared type names (`int`, `string`, `bool`, `any`, etc.) lex as `token.IDENT` — never match `token.INT` (integer literals) or `token.STRING`.
- **`StructTag` escapes & `JSONTag`:** Do NOT use `strconv.Unquote`; port `unquoteTagValue`'s exact switch (`\n \t \r \" \\ \a \b \f \v \0` and default `\` + char preserving `\x`/`\u`/`\z`). First duplicate key wins. `ParseJSONTag('json:"-"')` yields `Name: "-", HasName: true, Ignored: true, Options: []string{}`; `ParseJSONTag('json:"-,"')` yields `Name: "-", HasName: true, Ignored: false, Options: []string{""}`; `ParseJSONTag('json:",omitempty"')` yields `Name: "", HasName: false, OmitEmpty: true, Options: []string{"omitempty"}`.
- **`parseMapType` & embedded positions:** `parseMapType` fills `key`'s `Pos` from `keyTok.Pos` via `ast.SetStartPos` only when `key.Pos().Line == 0`. `embeddedTypeName` records `p.peek().Pos` (the token after the name, matching JS `types.js` `_embeddedTypeName`). Bare embedded struct fields (`Plain`) and first terms of `int | string` / `parseTypeSetElement` leave `Pos` zero to match JS parity JSON.
- **`parseReturnType` named results:** Grouped names `(r, theta float64)` back-propagate the type across preceding bare `*ast.TypeName` entries (not `*ast.GenericTypeName`). Single named `(r int)` returns `(&ast.TypeName{Name: "int", ...}, []ast.NamedReturn{{Name: "r", Type: ...}})` with no cycle; single unnamed `(int)` returns `(&ast.TypeName{Name: "int", ...}, nil)`. Mixed `(a int, string)` leaves unnamed entries' `NamedReturn.Name == ""` (JS `null`).

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Every task compiles and passes `go test` sequentially with zero forward dependencies.

### Foundation, Imports & Struct Tags

- [ ] Task 1: `ParseError`, `parseBail`/`catchParseError`, token primitives, and `stubs.go` (`internal/parser/parser.go`, `internal/parser/stubs.go`)
  - Files: `internal/parser/parser.go`, `internal/parser/stubs.go`, `internal/parser/core_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `fmt`, `strings`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/token`).
    - JS anchors: `src/parser/index.js` (`ParseError`, `Parser` constructor, `peek`, `peek2`, `advance`, `check`, `check2`, `match`, `parseIdentList`, `expect`, `semi`, `err`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `Token` / `T.*` | `token.Token`, `token.Kind`, `token.IDENT`, `token.COMMA`, `token.SEMICOLON`, `token.EOF` (`internal/token/`) |
      | `Directives`, AST interfaces | `*ast.Directives`, `ast.Node`, `ast.Decl`, `ast.Expr`, `ast.TypeNode`, `ast.Param`, `ast.NamedReturn` (`internal/ast/`) |
    - Exact exported & unexported types/methods in `internal/parser/parser.go`:
      - `type Options struct { Generated bool }`
      - `type ParseError struct { File string; Line int; Col int; Message string; Text string; Got token.Token; LineText string; HasLineText bool }` (with exact json tags from *Approach §1*) and `func (e ParseError) Error() string`:
        - If `e.Text != ""` returns `e.Text`.
        - Formats `loc := fmt.Sprintf("%d:%d", e.Line, e.Col)` (or `fmt.Sprintf("%s:%d:%d", e.File, e.Line, e.Col)` when `e.File != ""`).
        - Base string: `fmt.Sprintf("Parse error at %s: %s (got %s \"%s\")", loc, e.Message, e.Got.Kind.String(), e.Got.Value)` (NOT `%q`! JS writes `(got ${token.type} "${token.value}")` without Go-escaping quotes/backslashes/newlines!).
        - If `e.HasLineText`: appends `fmt.Sprintf("\n  %d | %s", e.Line, e.LineText)`.
      - `type parseBail struct { err ParseError }` + `func catchParseError(fn func()) (pe ParseError, caught bool)` (recovers ONLY `parseBail`, re-panicking any other value).
      - `type bracketElem struct { node ast.Node; isType bool }` (shared by Tasks 4 and `02-frontend/07` `brackets.go`).
      - `type Parser struct { tokens []token.Token; pos int; dirs *ast.Directives; filename string; source string; sourceLines []string; generated bool; isTempl bool; claimedEmbeds map[*ast.EmbedDirective]bool; inFuncEmbeds map[*ast.EmbedDirective]bool }` + `func newParser(tokens []token.Token, dirs *ast.Directives, filename, source string, opts Options, isTempl bool) *Parser` (splits `sourceLines` only when `source != ""`, otherwise `nil`).
      - Primitives: `peek() token.Token` (returns `token.Token{Kind: token.EOF}` when `pos >= len(tokens)`), `peek2() token.Token` (same for `pos+1`), `advance() token.Token` (advances only if `t.Kind != token.EOF`), `check(k token.Kind) bool`, `check2(k token.Kind) bool`, `match(kinds ...token.Kind) bool`, `parseIdentList() []string`, `expect(k token.Kind) token.Token` (bails `ParseError{Line: tok.Pos.Line, Col: tok.Pos.Col, Message: fmt.Sprintf("expected '%s'", k.String()), Got: tok}` — NO `File`, NO `HasLineText`!), `semi()`, `err(msg string)` (builds `ParseError` with `File: p.filename`, `Line: tok.Pos.Line`, `Col: tok.Pos.Col`, `Message: msg`, `Got: tok`, and sets `HasLineText = true, LineText = p.sourceLines[tok.Pos.Line-1]` iff `p.source != "" && tok.Pos.Line > 0 && tok.Pos.Line <= len(p.sourceLines)`).
    - `internal/parser/stubs.go`: stub methods bailing via `panic(parseBail{err: ParseError{Message: "not yet ported: <name>"}})`: `parseTopDecl() []ast.Decl`, `parseType() ast.TypeNode`, `parseSliceOrArrayType() ast.TypeNode`, `parseMapType() ast.TypeNode`, `parseFuncType() ast.TypeNode`, `parseStructType() ast.TypeNode`, `parseInterfaceType() ast.TypeNode`, `parseParamList() []ast.Param`, `parseReturnType(inTypeExpr bool) (ast.TypeNode, []ast.NamedReturn)`, `parseExpr(minPrec int, noCompLit bool) ast.Expr`, `parseBracketList() []bracketElem`, `bracketListTypes(elems []bracketElem) []ast.TypeNode`, `parseTemplDecl() ast.Decl`, `parseCssDecl() ast.Decl`.
    - Gotchas: MUST format `\"%s\"` (NOT `%q`) in `ParseError.Error()`; `expect()` MUST NOT include `File` or `LineText`; `source == ""` MUST set `HasLineText: false`, whereas `"package p\n"` at line 2 MUST set `HasLineText: true, LineText: ""` producing `"\n  2 | "`.
    - Non-goals: `Parse`/`ParseTempl` and `parsePackage`/`parseImport` land in Task 2.
  - Test: `internal/parser/core_test.go` — add reusable `newTestParser(t *testing.T, src string, opts ...Options) *Parser` helper (calling `lexer.Tokenize(src, "t.go")`); assert `ParseError.Error()` byte-for-byte for: `err()` with file + non-empty line, `err()` where `Got.Value` contains `"` and `\n` (verbatim unescaped output), `err()` on blank line 2 of `"package p\n"` (`HasLineText: true` → `"\n  2 | "`), `err()` with `source == ""` (`HasLineText: false`), `err()` with OOB line (`HasLineText: false`), `expect()` without file/source (`"Parse error at 2:26: expected '{' (got INT \"3\")"`), `Text` override returning `Text` verbatim; `peek2()` at `EOF` returns `EOF` without panic; `catchParseError` re-panics non-`parseBail`; calling stubbed `parseTopDecl()` yields `"not yet ported: parseTopDecl"`; `node scripts/check-go-layers.js` passes.
  - Done when: `go test -v ./internal/parser -run Core`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 2: `Parse`/`ParseTempl` entry, package/imports, and `ImportSpecs`/`ImportAliases` (`internal/parser/parser.go`, `internal/parser/import_specs.go`)
  - Files: `internal/parser/parser.go`, `internal/parser/import_specs.go`, `internal/parser/core_test.go`, `internal/parser/import_specs_test.go`
  - Spec:
    - Package `parser` (layer 6; `import_specs.go` imports `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/jscompat`).
    - JS anchors: `src/parser/index.js` (`Parser.parse`, `Parser.parsePackage`, `Parser.parseImport`), `src/parser/import-specs.js` (`importSpecs`, `importAliases`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `new Set()` insertion order | `jscompat.NewOrderedSet[string]()` (`Add(k)`, `Values() []string`; `internal/jscompat/ordered.go`, `01-prep/10` Task 5) |
      | `Program`, `PackageDecl`, `ImportDecl`, `ImportSpec`, `EmbedRef` | `ast.Program`, `ast.PackageDecl`, `ast.ImportDecl`, `ast.ImportSpec`, `ast.EmbedRef` (`internal/ast/decls.go`, `directives.go`) |
    - Exact exported & unexported symbols added to `internal/parser/parser.go`:
      - `func Parse(tokens []token.Token, dirs *ast.Directives, filename, source string, opts Options) (*ast.Program, []ParseError)`
      - `func ParseTempl(tokens []token.Token, dirs *ast.Directives, filename, source string) (*ast.Program, []ParseError)`
      - Both construct `newParser(...)`, run `prog = p.parse()` inside `catchParseError`, returning `(nil, []ParseError{pe})` on bail or `(prog, nil)` on success.
      - `parse() *ast.Program`: parses `pkg := p.parsePackage()`, loops `for p.check(token.IMPORT)` appending `p.parseImport()`, loops `for !p.check(token.EOF)` appending `p.parseTopDecl()...`. Sets `Filename: p.filename`, `Source: p.source`, `Package: pkg`, `Target`, `TargetDirective`, and `UnclaimedEmbeds` (non-nil `[]ast.EmbedRef{}` collecting every `&p.dirs.Embeds[i]` not in `p.claimedEmbeds`, with `InFunc: p.inFuncEmbeds[ed]`) safely when `p.dirs != nil` (or empty/`nil` when `p.dirs == nil`). Initializes `Imports: []*ast.ImportDecl{}`, `Decls: []ast.Decl{}`, `UnclaimedEmbeds: []ast.EmbedRef{}`.
      - `parsePackage() *ast.PackageDecl`: `expect(PACKAGE)`, `name := expect(IDENT).Value`, `semi()`.
      - `parseImport() *ast.ImportDecl`: `expect(IMPORT)`; initializes `Imports: []ast.ImportSpec{}` non-nil (for empty grouped `import ()`); helper `parseOne()` captures `tok := p.peek()`, reads optional alias (`IDENT` or `DOT` → `"."`; else `""`), `pathTok := p.expect(token.STRING)`, returns `ast.ImportSpec{Path: pathTok.Value, Alias: alias, Pos: tok.Pos, PathPos: pathTok.Pos}`. Handles grouped `(...)` and single import, followed by `semi()`.
    - Exact exported symbols in `internal/parser/import_specs.go`:
      - `type ProgramSpec struct { Program *ast.Program; Spec *ast.ImportSpec }`
      - `func ImportSpecs(progs []*ast.Program) []ProgramSpec`: returns non-nil `out := []ProgramSpec{}`; skips `nil` programs and `nil` `ImportDecl`s, appending `&imp.Imports[j]` in program and source order.
      - `func ImportAliases(p *ast.Program, path, defaultName string) []string`: builds `seen := jscompat.NewOrderedSet[string]()`; iterates `ImportSpecs([]*ast.Program{p})`, filtering `spec.Path == path`, skipping `spec.Alias == "_"` and `spec.Alias == "."`, adding `spec.Alias` (or `defaultName` when `spec.Alias == ""`); returns `seen.Values()` (ensuring non-nil `[]string{}` when empty).
    - Gotchas: `ImportSpec.Alias` uses `""` for unaliased (NOT `"null"`); `Program.Imports`, `Program.Decls`, `Program.UnclaimedEmbeds`, `ImportSpecs`, and `ImportAliases` MUST all return non-nil slices when empty; NEVER mutate `*ast.Directives`.
    - Non-goals: `isPackageMemberRef` (`src/parser/import-specs.js`) belongs to `04-lowering/01`.
  - Test: extend `internal/parser/core_test.go` — `Parse` on `"package main\nimport (\n\t\"fmt\"\n\tf \"strings\"\n\t. \"math\"\n\t_ \"embed\"\n)\n"` verifies `prog.Filename`, `prog.Source`, `Package.Name == "main"`, all 4 `ImportSpec`s with exact `Alias`/`Path`/`Pos`/`PathPos`, `dirs == nil` vs non-nil `Directives{Target, TargetDirective, Embeds}` populating `Program.UnclaimedEmbeds`; `ParseTempl` on package+import succeeds with `dirs == nil`. `internal/parser/import_specs_test.go` — `ImportSpecs(nil) -> []` (non-nil), multi-program pairing order with `nil` program entry skipped, `ImportAliases` preserves insertion order, deduplicates repeated aliases, skips `"_"` and `"."`, falls back to `defaultName` when `Alias == ""`.
  - Done when: `go test -v ./internal/parser -run 'Core|ImportSpecs'` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: `ParseStructTag`, `ParseJSONTag`, and custom `unquoteTagValue` (`internal/parser/struct_tag.go`)
  - Files: `internal/parser/struct_tag.go`, `internal/parser/struct_tag_test.go`
  - Spec:
    - Package `parser` (layer 6; imports `strings`, `unicode/utf8`, `github.com/seriva/gofront/internal/jscompat`).
    - JS anchors: `src/parser/struct-tag.js` (`unquoteTagValue`, `parseStructTag`, `parseJsonTag`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `Map<string, string>` (insertion order) | `*jscompat.OrderedMap[string, string]`, `jscompat.NewOrderedMap[string, string]()` (`Has(k)`, `Get(k)`, `Set(k, v)`; `internal/jscompat/ordered.go`) |
    - Exact exported & unexported symbols in `internal/parser/struct_tag.go`:
      - `type StructTag = *jscompat.OrderedMap[string, string]`
      - `type JSONTag struct { Name string; HasName bool; OmitEmpty bool; Ignored bool; Options []string }`
      - `func unquoteTagValue(s string) string`: if `len(s) < 2 || s[0] != '"' || s[len(s)-1] != '"'` returns `s`; scans `inner := s[1 : len(s)-1]` into `strings.Builder`: on `'\\'` with `i+1 < len(inner)`, decodes next rune `esc, size := utf8.DecodeRuneInString(inner[i+1:])`, switches on `'n'`/`'t'`/`'r'`/`'"'`/`'\\'`/`'a'` (`\x07`)/`'b'` (`\b`)/`'f'` (`\f`)/`'v'` (`\v`)/`'0'` (`\x00`), default writes `'\\'` plus the raw byte `inner[i+1]` when `size == 1 && esc == utf8.RuneError` (preserving invalid UTF-8 bytes verbatim) or `esc` otherwise (preserving `\x`, `\u`, `\z`), advancing `i += 1 + size`; in the non-escape `else` branch writes raw byte `sb.WriteByte(inner[i]); i++`.
      - `func ParseStructTag(raw string) StructTag`: returns `m := jscompat.NewOrderedMap[string, string]()` (always non-nil). Loops skipping ASCII space `' '` (`32`), scanning key (`b > 32 && b != ':' && b != '"' && b != 127`), requiring `i > 0 && i+1 < len(str) && str[i] == ':' && str[i+1] == '"'`, scanning quoted value past `\`+next-char until closing `'"'` (breaking cleanly if `i >= len(str)` on an unterminated quote), and inserting `m.Set(key, unquoteTagValue(qval))` ONLY if `!m.Has(key)` (first duplicate key wins).
      - `func ParseJSONTag(raw string) JSONTag`: if `raw == ""` returns `JSONTag{Options: []string{}}`; parses `m := ParseStructTag(raw)`; if `v, ok := m.Get("json"); !ok` returns `JSONTag{Options: []string{}}`; splits `parts := strings.Split(v, ",")`, `rawName := parts[0]`, `opts := parts[1:]` (if `len(opts) == 0`, set `opts = []string{}` so non-nil!), checks `omitempty` in `opts`. If `rawName == "-" && len(parts) == 1` returns `JSONTag{Name: "-", HasName: true, OmitEmpty: false, Ignored: true, Options: []string{}}`. Otherwise `hasName := rawName != ""` and returns `JSONTag{Name: rawName, HasName: hasName, OmitEmpty: omitEmpty, Ignored: false, Options: opts}`.
    - Gotchas: NEVER use `strconv.Unquote` (rejects `\0`, `\x`, `\z` that JS preserves); `JSONTag.Options` MUST always be non-nil `[]string{}`; `json:"-"` sets `HasName: true, Name: "-", Ignored: true`, whereas `json:"-,"` sets `HasName: true, Name: "-", Ignored: false, Options: []string{""}`, and `json:",omitempty"` sets `HasName: false, Name: "", OmitEmpty: true, Options: []string{"omitempty"}`.
    - Non-goals: tag validation in the checker (`03-checker`).
  - Test: `internal/parser/struct_tag_test.go` — concrete `input -> expected` assertions:
    - `ParseStructTag("")` → empty non-nil `OrderedMap`
    - `ParseStructTag(` + "`json:\"a,omitempty,string\" xml:\"b\\x\\0\\z\"`" + `)` → `json -> "a,omitempty,string"`, `xml -> "b\\x\x00\\z"` (exact insertion order `[json, xml]`)
    - `ParseStructTag(` + "`a:\"1\" a:\"2\"`" + `)` → `a -> "1"` (first wins)
    - `ParseStructTag("bad:noquote")` → empty map; `ParseStructTag("json:\"unterminated")` → empty map (no panic)
    - `ParseJSONTag(` + "`json:\"-\"`" + `)` → `{Name: "-", HasName: true, OmitEmpty: false, Ignored: true, Options: []}`
    - `ParseJSONTag(` + "`json:\"-,\""` + `)` → `{Name: "-", HasName: true, OmitEmpty: false, Ignored: false, Options: [""]}`
    - `ParseJSONTag(` + "`json:\",omitempty\"`" + `)` → `{Name: "", HasName: false, OmitEmpty: true, Ignored: false, Options: ["omitempty"]}`
    - `ParseJSONTag(` + "`xml:\"x\"`" + `)` → `{Name: "", HasName: false, OmitEmpty: false, Ignored: false, Options: []}`
    - Every escape `\n \t \r \" \\ \a \b \f \v \0` plus unknown `\q` verified.
  - Done when: `go test -v ./internal/parser -run StructTag` and `go vet . ./cmd/... ./internal/...` pass

### Type Syntax & `ExprToTypeNode`

- [ ] Task 4: Type names, `typeArgs`, type-param lists, constraints & unions (`internal/parser/types.go`)
  - Files: `internal/parser/types.go`, `internal/parser/stubs.go`, `internal/parser/types_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/types.js` (`TYPE_NAME_TOKENS`, `PARSE_TYPE_DELEGATE`, `parseType`, `parseTypeName`, `_typeArgs`, `parseTypeParamList`, `parseConstraint`, `_parseUnionConstraint`, `_parseUnionTerm`).
    - Dependency table:
      | JS node / helper | Existing Go symbol/signature |
      |---|---|
      | `PointerType`, `TypeName`, `GenericTypeName`, `TypeParam`, `UnionConstraint`, `UnionTerm` | `ast.PointerType`, `ast.TypeName`, `ast.GenericTypeName`, `ast.TypeParam`, `ast.UnionConstraint`, `ast.UnionTerm` (`internal/ast/types.go`) |
      | `parseSliceOrArrayType` / `parseMapType` / `parseFuncType` / `parseStructType` / `parseInterfaceType` / `parseBracketList` / `bracketListTypes` | Stubs in `internal/parser/stubs.go` (implemented in Tasks 5–7 and `02-frontend/07`) |
    - Exact unexported methods in `internal/parser/types.go`:
      - `parseType() ast.TypeNode`: dispatches `LBRACKET` → `parseSliceOrArrayType`, `MAP` → `parseMapType`, `FUNC` → `parseFuncType`, `STRUCT` → `parseStructType`, `INTERFACE` → `parseInterfaceType`, `IDENT` → `parseTypeName`, `STAR` → consumes `*`, returns `&ast.PointerType{Base: p.parseType()}` (NO `StartPos`!), `LPAREN` → consumes `(`, `inner := p.parseType()`, `expect(RPAREN)`, returns `inner`, `CHAN` → `p.err("channels are not supported in GoFront")`, default → `p.err(fmt.Sprintf("Expected type, got '%s'", t.Value))`.
      - `parseTypeName() ast.TypeNode`: `t := p.advance()`, `name := t.Value`, optional `.IDENT`, if `p.check(token.LBRACKET)` returns `&ast.GenericTypeName{NodePos: ast.NodePos{StartPos: t.Pos}, Name: name, TypeArgs: p.typeArgs()}`, else returns `&ast.TypeName{NodePos: ast.NodePos{StartPos: t.Pos}, Name: name}`.
      - `typeArgs() []ast.TypeNode`: `args := p.bracketListTypes(p.parseBracketList())`; if `args == nil` calls `p.err("expected type argument")`; returns `args`.
      - `parseTypeParamList() []*ast.TypeParam`: `expect(LBRACKET)`, parses comma-separated groups of `IDENT (, IDENT)* constraint`, appends `&ast.TypeParam{Name: n, Constraint: constraint}` per name, followed by `if !p.match(token.COMMA) { break }` (matching JS `parseTypeParamList`, allowing trailing commas like `[T any,]`), `expect(RBRACKET)`, returns non-nil `params`.
      - `parseConstraint() ast.TypeNode`: parses `terms := []ast.UnionTerm{p.parseUnionTerm()}`, loops `for p.match(token.PIPE)` appending `p.parseUnionTerm()`; if `len(terms) == 1 && !terms[0].Approx` returns `terms[0].Type`; else returns `&ast.UnionConstraint{Terms: terms}`.
      - `parseUnionConstraint() *ast.UnionConstraint`: parses 1+ `|`-separated `parseUnionTerm()`s.
      - `parseUnionTerm() ast.UnionTerm`: captures `tok := p.peek()`, `approx := p.match(token.TILDE)`, `typ := p.parseType()`, returns `ast.UnionTerm{Approx: approx, Type: typ, Pos: tok.Pos}`.
    - Remove `parseType` stub from `internal/parser/stubs.go`.
    - Gotchas: match `token.IDENT` ONLY (NEVER `token.INT` or `token.STRING` — predeclared names `int`/`string`/`bool`/`any`/`byte`/`rune`/`error`/`float64` all lex as `token.IDENT`); `PointerType` from `parseType` leaves `StartPos` zero (unlike embedded `*Base` in `parseStructType`); `parseTypeParamList` returns non-nil `[]*ast.TypeParam{}`.
    - Non-goals: slice/array/map/func/struct/interface types land in Tasks 5–7; generic `T[int]` instantiation args depend on `parseBracketList` in `02-frontend/07`.
  - Test: `internal/parser/types_test.go` — `parseType` on `"int"`, `"pkg.Foo"` (with `Pos` at `1:1`), `"*int"` (`PointerType` zero `Pos`, `Base` `Pos` at `1:2`), `"((string))"` unwraps to `TypeName("string")`, `"chan int"` → `"channels are not supported in GoFront"`, `"123"` (`token.INT`) → `"Expected type, got '123'"`, `"{"` → `"Expected type, got '{'"`; `parseConstraint` on `"any"` → bare `*ast.TypeName`, `"~int"` → `*ast.UnionConstraint` with 1 term (`Approx: true`, `Pos` at `~`), `"int | ~string"` → 2 terms with `Pos`; `parseTypeParamList` on `"[T, U comparable, V ~int | ~float64]"` → 3 `*ast.TypeParam`s.
  - Done when: `go test -v ./internal/parser -run Types` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: Slice/array/map/func types & exported `ExprToTypeNode` (`internal/parser/types.go`, `internal/parser/type_expr.go`)
  - Files: `internal/parser/types.go`, `internal/parser/type_expr.go`, `internal/parser/stubs.go`, `internal/parser/types_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/types.js` (`parseSliceOrArrayType`, `parseMapType`, `parseFuncType`), `src/parser/type-expr.js` (`pos`, `dottedName`, `exprToTypeNode`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `key._line ??= keyTok.line` | `if key.Pos().Line == 0 { ast.SetStartPos(key, keyTok.Pos) }` (`internal/ast/ast.go`, `02-frontend/01`) |
      | `SliceType`, `ArrayType`, `MapType`, `FuncType` | `ast.SliceType`, `ast.ArrayType`, `ast.MapType`, `ast.FuncType` (`internal/ast/types.go`) |
      | `TypeExpr`, `Ident`, `SelectorExpr`, `UnaryExpr`, `IndexExpr`, `InstantiationExpr` | `ast.*` (`internal/ast/{types,exprs}.go`) |
    - Exact unexported methods added to `internal/parser/types.go`:
      - `parseSliceOrArrayType() ast.TypeNode`: `expect(LBRACKET)`; if `check(RBRACKET)` → advances, returns `&ast.SliceType{Elem: p.parseType()}`; if `match(ELLIPSIS)` → `expect(RBRACKET)`, returns `&ast.ArrayType{InferLen: true, Elem: p.parseType()}`; else `size := p.parseExpr(0, false)`, `expect(RBRACKET)`, returns `&ast.ArrayType{Size: size, Elem: p.parseType()}`.
      - `parseMapType() ast.TypeNode`: `expect(MAP)`, `expect(LBRACKET)`, `keyTok := p.peek()`, `key := p.parseType()`, `if key.Pos().Line == 0 { ast.SetStartPos(key, keyTok.Pos) }`, `expect(RBRACKET)`, `val := p.parseType()`, returns `&ast.MapType{Key: key, Value: val}`.
      - `parseFuncType() ast.TypeNode`: `expect(FUNC)`, `params := p.parseParamList()`, `ret, named := p.parseReturnType(true)`, returns `&ast.FuncType{Params: params, ReturnType: ret, NamedReturns: named}`.
    - Remove `parseSliceOrArrayType`, `parseMapType`, and `parseFuncType` stubs from `internal/parser/stubs.go`.
    - Exact exported & unexported functions in `internal/parser/type_expr.go`:
      - `func copyPos(n ast.TypeNode, from ast.Node) ast.TypeNode`: if `from != nil && from.Pos().Line != 0 { ast.SetStartPos(n, from.Pos()) }`; returns `n`.
      - `func dottedName(expr ast.Expr) (string, bool)`: `*ast.Ident` → `(e.Name, true)`; `*ast.SelectorExpr` → recurses on `e.Expr`, returns `(base + "." + e.Field, true)`; else `("", false)`.
      - `func ExprToTypeNode(expr ast.Expr) ast.TypeNode`: switches on `e := expr.(type)`:
        - `nil`: returns `nil`.
        - `*ast.TypeExpr`: returns `e.Type`.
        - `*ast.Ident`, `*ast.SelectorExpr`: if `name, ok := dottedName(expr); ok` returns `copyPos(&ast.TypeName{Name: name}, expr)`.
        - `*ast.UnaryExpr`: if `e.Op != "*"` returns `nil`; `base := ExprToTypeNode(e.Operand)`; if `base == nil` returns `nil`; returns `copyPos(&ast.PointerType{Base: base}, expr)`.
        - `*ast.IndexExpr`: `name, ok := dottedName(e.Expr)`; `arg := ExprToTypeNode(e.Index)`; if `!ok || arg == nil` returns `nil`; returns `copyPos(&ast.GenericTypeName{Name: name, TypeArgs: []ast.TypeNode{arg}}, expr)`.
        - `*ast.InstantiationExpr`: `name, ok := dottedName(e.Expr)`; if `!ok` returns `nil`; returns `copyPos(&ast.GenericTypeName{Name: name, TypeArgs: e.TypeArgs}, expr)`.
        - default: returns `nil`.
    - Gotchas: `parseMapType` ONLY backfills `key` `Pos` when `key.Pos().Line == 0` (so `map[int]string` keeps `TypeName`'s own `Pos`, while `map[[]int]int` gets `SliceType`'s `Pos` at `[`!); `ExprToTypeNode` MUST return `nil` (typed interface `nil`, never a typed-nil pointer!).
    - Non-goals: `func` types are exercised once Tasks 8–9 implement `parseParamList`/`parseReturnType`; `[N]T` array sizes depend on `parseExpr` in `02-frontend/07`.
  - Test: extend `internal/parser/types_test.go` — `[]int`, `[...]string` (`InferLen: true`, `Size == nil`), `map[string]int`, `map[[]int]int` (`Key.(*ast.SliceType).Pos()` equals `[`'s `Line:1, Col:5`); every `ExprToTypeNode` case from `test/unit/parser/type-args.test.js`: `Ident("int") -> TypeName("int")` (preserving `Pos`), `SelectorExpr(pkg, T) -> TypeName("pkg.T")`, `UnaryExpr("*", T) -> PointerType(T)`, `UnaryExpr("-", x) -> nil`, `IndexExpr(Box, int) -> GenericTypeName("Box", [int])`, nested `IndexExpr(Id, IndexExpr(Box, int))`, `InstantiationExpr(P, [int]) -> GenericTypeName("P", [int])`, `TypeExpr(SliceType) -> SliceType`, `BasicLit -> nil`, `nil -> nil`.
  - Done when: `go test -v ./internal/parser -run Types` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 6: Struct embedded-field helpers and interface types (`internal/parser/types_struct.go`, `internal/parser/types_iface.go`)
  - Files: `internal/parser/types_struct.go`, `internal/parser/types_iface.go`, `internal/parser/stubs.go`, `internal/parser/types_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/types.js` (`_bracketEndsEmbeddedField`, `_embeddedTypeName`, `_parseTypeSetElement`, `parseInterfaceType`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `InterfaceType`, `InterfaceMethod`, `UnionConstraint`, `UnionTerm`, `TypeName`, `GenericTypeName` | `ast.*` (`internal/ast/types.go`) |
      | `parseType`, `typeArgs`, `parseUnionConstraint`, `parseUnionTerm` | `p.parseType`, `p.typeArgs`, `p.parseUnionConstraint`, `p.parseUnionTerm` (`internal/parser/types.go`, Task 4) |
    - Exact unexported methods in `internal/parser/types_struct.go`:
      - `bracketEndsEmbeddedField() bool`: scans `i := p.pos; i < len(p.tokens); i++` tracking `LBRACKET`/`RBRACKET` depth; when `depth == 0`, checks `next := token.EOF; if i+1 < len(p.tokens) { next = p.tokens[i+1].Kind }`; returns `next == token.SEMICOLON || next == token.RBRACE || next == token.STRING`.
      - `embeddedTypeName(name string, allowArgs bool) ast.TypeNode`: captures `pos := p.peek().Pos` (**the token AFTER the name**, matching JS `_embeddedTypeName`!); if `allowArgs && p.check(token.LBRACKET)` returns `&ast.GenericTypeName{NodePos: ast.NodePos{StartPos: pos}, Name: name, TypeArgs: p.typeArgs()}`; else returns `&ast.TypeName{NodePos: ast.NodePos{StartPos: pos}, Name: name}`.
    - Exact unexported methods in `internal/parser/types_iface.go`:
      - `parseTypeSetElement(embeds *[]ast.TypeNode, addUnion func(*ast.UnionConstraint))`: parses `terms := []ast.UnionTerm{{Approx: false, Type: p.parseType()}}` (zero `Pos` on term 0!); if `it, ok := terms[0].Type.(*ast.InterfaceType); ok && !p.check(token.PIPE)` appends `it` to `*embeds` and returns; else loops `for p.match(token.PIPE)` appending `p.parseUnionTerm()` and calls `addUnion(&ast.UnionConstraint{Terms: terms})`.
      - `parseInterfaceType() ast.TypeNode`: `expect(INTERFACE)`, `expect(LBRACE)`, initializes non-nil `methods := []ast.InterfaceMethod{}`, `embeds := []ast.TypeNode{}`, `var unionConstraint *ast.UnionConstraint`, `var extraUnions []*ast.UnionConstraint`; helper `addUnion(u)` sets `unionConstraint` if `nil`, else appends to `extraUnions`. Loops until `RBRACE`/`EOF`:
        - `TILDE` → `addUnion(p.parseUnionConstraint())`, `semi()`.
        - `!check(IDENT)` → `p.parseTypeSetElement(&embeds, addUnion)`, `semi()`.
        - `IDENT`: `name := p.expect(token.IDENT).Value`:
          - `check(LPAREN)` → `params := p.parseParamList()`, `ret, named := p.parseReturnType(false)`, appends `ast.InterfaceMethod{Name: name, Params: params, ReturnType: ret, NamedReturns: named}`.
          - `check(PIPE) || check(TILDE)` → `terms := []ast.UnionTerm{{Approx: false, Type: &ast.TypeName{Name: name}}}` (zero `Pos` on both term 0 and `TypeName`!), loops `for p.match(token.PIPE)` appending `p.parseUnionTerm()`, calls `addUnion(&ast.UnionConstraint{Terms: terms})`.
          - else: optional `.IDENT`, appends `&ast.TypeName{Name: typeName}` (zero `Pos`!) to `embeds`.
          `semi()`.
        `expect(RBRACE)`, returns `&ast.InterfaceType{Methods: methods, Embeds: embeds, UnionConstraint: unionConstraint, ExtraUnions: extraUnions}`.
    - Remove `parseInterfaceType` stub from `internal/parser/stubs.go`.
    - Gotchas: term 0 of `int | string` and `parseTypeSetElement` MUST have zero `Pos`, while subsequent `|` terms carry `Pos` from `parseUnionTerm`; bare embedded `io.Reader` has zero `Pos`; `Methods` and `Embeds` MUST be non-nil slices, whereas `UnionConstraint` is `nil` and `ExtraUnions` is `nil`/empty when absent.
    - Non-goals: method-bearing interfaces (`interface{ M() }`) are tested in Task 9 once `parseParamList`/`parseReturnType` land; `parseStructType` lands in Task 7.
  - Test: extend `internal/parser/types_test.go` — `interface{}` (non-nil empty `Methods`/`Embeds`, nil `UnionConstraint`/`ExtraUnions`), `interface{ Reader; io.Writer }` (2 embeds with zero `Pos`), `interface{ ~int | ~string }` (`UnionConstraint` with 2 `Approx: true` terms carrying `Pos`), `interface{ int | string; ~int | ~string; *T; interface{} }` (`Embeds` has inner `InterfaceType`, `UnionConstraint` is `int | string` with term 0 zero `Pos` and term 1 `Pos`, `ExtraUnions` has 2 entries: `~int | ~string` and `*T`), `interface{ []int; map[string]int }`; unit checks for `bracketEndsEmbeddedField` (`Inner[int];` → true, `a [3]int` → false) and `embeddedTypeName` stamping `p.peek().Pos`.
  - Done when: `go test -v ./internal/parser -run Types` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 7: Struct types (`internal/parser/types_struct.go`)
  - Files: `internal/parser/types_struct.go`, `internal/parser/stubs.go`, `internal/parser/types_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/types.js` (`parseStructType`).
    - Existing Go dependencies (Tasks 1, 4, 6): `parseIdentList`, `parseType`, `bracketEndsEmbeddedField`, `embeddedTypeName`, `Options.Generated`, `ast.StructType`, `ast.StructField`, `ast.PointerType`, `ast.TypeName`.
    - Exact unexported helper & method added to `internal/parser/types_struct.go`:
      - `func (p *Parser) parseOptionalTag() *string`: if `p.check(token.STRING)` `{ s := p.advance().Value; return &s }`; returns `nil`.
      - `func (p *Parser) parseStructType() ast.TypeNode`: `expect(STRUCT)`, `expect(LBRACE)`, initializes non-nil `fields := []ast.StructField{}`. Loops `!check(RBRACE) && !check(EOF)` with exact 6-branch JS order:
        1. `check(STAR)` (`*Base` or `*pkg.Base`): `starTok := p.peek()`, `advance()`, reads `IDENT` + optional `.IDENT` → `base := p.embeddedTypeName(typeName, true)`, `typ := &ast.PointerType{NodePos: ast.NodePos{StartPos: starTok.Pos}, Base: base}`, `tag := p.parseOptionalTag()`, appends `ast.StructField{Names: []string{}, Type: typ, Embedded: true, EmbeddedName: typeName, Tag: tag}`, `semi()`.
        2. `names := p.parseIdentList()`; if `p.generated && len(names) == 1 && p.check(token.ASSIGN)` (`Name = Type` generated alias embed): `advance()`, `typ := p.parseType()`, `tag := p.parseOptionalTag()`, appends `ast.StructField{Names: []string{}, Type: typ, Embedded: true, EmbeddedName: names[0], Tag: tag}`, `semi()`.
        3. `len(names) == 1 && p.check(token.DOT)` (`pkg.Base`): `advance()`, `typeName := names[0] + "." + p.expect(token.IDENT).Value`, `typ := p.embeddedTypeName(typeName, true)`, `tag := p.parseOptionalTag()`, appends embedded field (`Names: []string{}`, `Embedded: true`, `EmbeddedName: typeName`, `Tag: tag`), `semi()`.
        4. `len(names) == 1 && p.check(token.LBRACKET) && p.bracketEndsEmbeddedField()` (`Inner[T]`): `typ := p.embeddedTypeName(names[0], true)`, `tag := p.parseOptionalTag()`, appends embedded field (`Names: []string{}`, `Embedded: true`, `EmbeddedName: names[0]`, `Tag: tag`), `semi()`.
        5. `len(names) == 1 && (p.check(token.SEMICOLON) || p.check(token.RBRACE) || p.check(token.STRING))` (bare `Plain`): `tag := p.parseOptionalTag()`, appends embedded field (`Names: []string{}`, `Type: &ast.TypeName{Name: names[0]}` [zero `Pos`!], `Embedded: true`, `EmbeddedName: names[0]`, `Tag: tag`), `semi()`.
        6. Regular field: `typ := p.parseType()`, `tag := p.parseOptionalTag()`, appends `ast.StructField{Names: names, Type: typ, Tag: tag}`, `semi()`.
        `expect(RBRACE)`, returns `&ast.StructType{Fields: fields}`.
    - Remove `parseStructType` stub from `internal/parser/stubs.go`.
    - Gotchas: `StructField.Names` MUST be non-nil `[]string{}` for embedded fields; `StructField.Tag` MUST be `*string` (`nil` = absent, pointer to `""` = empty backtick tag `` ``); `*Base`/`*pkg.Base` set `PointerType.Pos` at `*` AND `Base.Pos` at `p.peek().Pos`, `pkg.Q` sets `TypeName.Pos` at `p.peek().Pos`, while bare `Plain` leaves `TypeName.Pos` zero; when `Options.Generated == false`, `Name = Type` falls through to `parseType()` and fails with `"Expected type, got '='"`!
    - Non-goals: generic embed `Inner[int]` is exercised in `02-frontend/07` once `parseBracketList` lands.
  - Test: extend `internal/parser/types_test.go` — `struct{}` (non-nil empty `Fields`), `struct { *Base; *pkg.Base; pkg.Q; Plain; a, b []int ` + "`json:\"a\"`" + `; c int ` + "``" + ` }` verifying exact `Embedded`, `EmbeddedName`, `Pos` on `*Base`/`*pkg.Base`/`pkg.Q`, zero `Pos` on `Plain`, `Tag == nil` vs `*Tag == "json:\"a\""` vs `*Tag == ""` (non-nil pointer to empty string!); `struct { Alias = int }` succeeds with `Options{Generated: true}` (`Embedded: true, EmbeddedName: "Alias"`) and errors with `"Expected type, got '='"` when `Options{Generated: false}`.
  - Done when: `go test -v ./internal/parser -run Types` and `go vet . ./cmd/... ./internal/...` pass

### Function Signatures & Return Types

- [ ] Task 8: Signature lookahead & parameter lists (`internal/parser/signatures.go`)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`, `internal/parser/signatures_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/declarations.js` (`_isGenericResultType`, `_isGenericInstanceAt`, `_skipBraces`, `parseSignature`, `parseParamList`, `_isNamedParam`, `looksLikeType`).
    - Dependency table:
      | JS helper / node | Existing Go symbol/signature |
      |---|---|
      | `Param`, `NamedReturn` | `ast.Param{Name, Type, Variadic}`, `ast.NamedReturn{Name, Type}` (`internal/ast/ast.go`) |
      | `parseType`, `parseReturnType` | `p.parseType` (Task 4), `p.parseReturnType` (`stubs.go` until Task 9) |
    - Exact unexported methods in `internal/parser/signatures.go`:
      - `isGenericResultType() bool` → `return p.isGenericInstanceAt(p.pos)`.
      - `isGenericInstanceAt(at int) bool`: checks `at+1 < len(p.tokens) && p.tokens[at+1].Kind == token.LBRACKET`; scans `i := at + 1; i < len(p.tokens); i++` tracking `LBRACKET`/`RBRACKET` `depth`; on `RBRACKET` reaching `depth == 0`, checks `next := token.EOF; if i+1 < len(p.tokens) { next = p.tokens[i+1].Kind }` returning `next == token.COMMA || next == token.RPAREN`; on `LBRACE` checks `prev := p.tokens[i-1].Kind` (`prev != token.STRUCT && prev != token.INTERFACE` → `return false`), sets `i = p.skipBraces(i)`; on `EOF` returns `false`.
      - `skipBraces(i int) int`: tracks `LBRACE`/`RBRACE` depth starting at `i`, returns closing `}` index or `EOF` index (or `len(p.tokens)`).
      - `parseSignature() ([]ast.Param, ast.TypeNode, []ast.NamedReturn)`: `params := p.parseParamList()`, `ret, named := p.parseReturnType(false)`, returns `(params, ret, named)`.
      - `parseParamList() []ast.Param`: `expect(LPAREN)`, initializes non-nil `params := []ast.Param{}`. If `!check(RPAREN)`, loops: breaks on trailing comma before `RPAREN`; if `check(IDENT) && p.isNamedParam()`, collects `names` (`advance().Value`, looping while `match(COMMA) && check(IDENT) && isNamedParam()`), `variadic := match(ELLIPSIS)`, `typ := p.parseType()`, appends `ast.Param{Name: n, Type: typ, Variadic: variadic}` for each `n`; else unnamed: `variadic := match(ELLIPSIS)`, `typ := p.parseType()`, appends `ast.Param{Name: "_", Type: typ, Variadic: variadic}`; continues while `match(COMMA)`. `expect(RPAREN)`, returns `params`.
      - `isNamedParam() bool`: if `p.isGenericInstanceAt(p.pos)` returns `false`; scans `pos := p.pos + 1` skipping `, IDENT` pairs (returning `false` if `p.isGenericInstanceAt(pos+1)`), then checks `pos < len(p.tokens) && (p.looksLikeType(p.tokens[pos]) || p.tokens[pos].Kind == token.ELLIPSIS)`.
      - `looksLikeType(tok token.Token) bool`: `LBRACKET`, `LPAREN`, `STAR`, `MAP`, `FUNC`, `INTERFACE`, `STRUCT`, or `(tok.Kind == token.IDENT && tok.Value != "_")`.
    - Remove `parseParamList` stub from `internal/parser/stubs.go`.
    - Gotchas: `looksLikeType` MUST reject `IDENT` with `Value == "_"` (so `(_, _ int)` sees `_` as a name and `int` as a type, while `(a, _)` does not treat `_` as a type); unnamed params get `Name: "_"`; `parseParamList` returns non-nil `[]ast.Param{}`; `isGenericInstanceAt` handles `Box[struct{ a int }]` and `Box[interface{ M() }]` via `skipBraces`.
    - Non-goals: `parseReturnType` lands in Task 9.
  - Test: `internal/parser/signatures_test.go` — `parseParamList` on `()` (non-nil empty), `(a, b int, _ string, xs ...int)` (4 params, `xs.Variadic == true`), `(int, ...string)` (unnamed `Name: "_"`, second `Variadic: true`), `(a []int, b map[string]int, c *int, trailing int,)` (trailing comma), `(a int, b struct{ x int })`; `isGenericInstanceAt` true on `(Box[int])`, `(Box[struct{ x int }], int)` and false on `(a [3]int)`, `(a []int)`; `looksLikeType` false for `_`, true for `int`, `[`, `(`, `*`, `map`, `func`, `interface`, `struct`.
  - Done when: `go test -v ./internal/parser -run 'Types|Signatures'` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 9: Return types with cycle-free `NamedReturns` (`internal/parser/signatures.go`)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`, `internal/parser/signatures_test.go`
  - Spec:
    - Package `parser` (layer 6).
    - JS anchors: `src/parser/declarations.js` (`parseReturnType`).
    - Existing Go dependencies (Tasks 4–8): `parseType`, `looksLikeType`, `isGenericResultType`, `ast.TupleType`, `ast.TypeName`, `ast.NamedReturn`, `ast.MarshalParityJSON` (for cycle-free verification in tests!).
    - Exact unexported method added to `internal/parser/signatures.go`:
      - `func (p *Parser) parseReturnType(inTypeExpr bool) (ast.TypeNode, []ast.NamedReturn)`:
        - If `check(LBRACE) || check(RBRACE) || check(SEMICOLON) || check(EOF)` → returns `(nil, nil)`.
        - If `inTypeExpr && (check(COMMA) || check(RPAREN) || check(RBRACKET) || check(COLON) || check(STRING) || check(ASSIGN))` → returns `(nil, nil)`.
        - If `check(LPAREN)`:
          - Consumes `(`, accumulates `types []ast.TypeNode`, `names []string`, `hasName []bool`, `isNamed := false`.
          - Loops: if `p.check(token.IDENT) && p.looksLikeType(p.peek2()) && !p.isGenericResultType()` appends `p.advance().Value` with `hasName = true`, `isNamed = true`; else appends `""` with `hasName = false`. Appends `p.parseType()`. Continues while `p.match(token.COMMA)`. Consumes `)`.
          - Back-propagation when `isNamed`:
            ```go
            for i := len(types) - 2; i >= 0; i-- {
                if hasName[i] {
                    continue
                }
                tn, ok := types[i].(*ast.TypeName) // excludes *ast.GenericTypeName automatically!
                if !ok {
                    continue
                }
                names[i] = tn.Name
                hasName[i] = true
                types[i] = types[i+1] // immutable AST: sharing pointer matches JS shallow copy
            }
            ```
          - Builds `var ret ast.TypeNode`: `if len(types) == 1 { ret = types[0] } else { ret = &ast.TupleType{Types: types} }`.
          - If `isNamed`: builds `named := make([]ast.NamedReturn, len(names))` with `named[i] = ast.NamedReturn{Name: names[i], Type: types[i]}` (`Name == ""` for unnamed slots in mixed returns!) and returns `(ret, named)`.
          - Else returns `(ret, nil)`.
        - Otherwise returns `(p.parseType(), nil)`.
    - Remove `parseReturnType` stub from `internal/parser/stubs.go`.
    - Gotchas: single named return `(r int)` returns `ret = &ast.TypeName{Name: "int", ...}` and `named = []ast.NamedReturn{{Name: "r", Type: ret}}` — **NEVER mutate `ret`**, `ast.MarshalParityJSON` handles `_namedReturns` cleanly without a cycle; mixed `(a int, string)` keeps `named[1].Name == ""` (JSON `null`); `inTypeExpr == true` MUST stop at `,`, `)`, `]`, `:`, `STRING` (struct tag after `func()` field!), `=`.
    - Non-goals: expressions, bracket lists, statements (`02-frontend/07`), declarations and `.templ` parser (`02-frontend/08`); generic result `Box[int]` is tested in `02-frontend/07`.
  - Test: extend `internal/parser/signatures_test.go` — `parseReturnType(false)` on `{` → `(nil, nil)`, `int` → `(TypeName("int"), nil)`, `(int)` → `(TypeName("int"), nil)`, `(int, error)` → `(TupleType([int, error]), nil)`, `(r int)` → `(TypeName("int"), [{Name: "r", Type: ...}])` (verify `ast.MarshalParityJSON` on enclosing `FuncType` emits cycle-free `_namedReturns`), `(r, theta float64)` → `(TupleType([float64, float64]), [{Name: "r"}, {Name: "theta"}])`, `(a int, string)` → `(TupleType([int, string]), [{Name: "a"}, {Name: ""}])`; `parseType` on `func(a int) (r int)` and `func()` inside `struct { f func() ` + "`json:\"-\"`" + ` }` (`inTypeExpr` stops at `STRING` tag), `map[string]func()`, `func(func(), int)` (stops at `,` and `)`); parser-level interface cases of `test/unit/parser/constraint-elements.test.js`: `interface{ *T; Inc() }`, multi-line `interface {\n\t*T\n\tInc()\n}`, `interface{ M() }`, `interface{}`.
  - Done when: `go vet . ./cmd/... ./internal/...`, `go test -race -count=5 -v ./internal/parser`, `node scripts/check-go-layers.js`, and `npm run check` pass
