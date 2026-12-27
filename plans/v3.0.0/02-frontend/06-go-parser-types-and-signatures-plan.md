# Go Parser Core — Part 1: Foundation, Tags, Types & Signatures — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`), [04-go-lexer-plan.md](04-go-lexer-plan.md), and [05-templ-lexer-plan.md](05-templ-lexer-plan.md) (`internal/lexer`). Split from the original `05-go-parser-core-plan.md` so every task is ≤123 JS code LOC for `Qwen4 A3B`. Prerequisite for [07-go-parser-exprs-and-stmts-plan.md](07-go-parser-exprs-and-stmts-plan.md) and [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md). Re-audited 2026-12-27 on `8548a7f9` (same `src/parser/` as `383e69e2`): ports `src/parser/{index,import-specs,struct-tag,types,type-expr}.js` plus `src/parser/declarations.js:120-298`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the first half of `internal/parser`: `ParseError` (both formats, with `HasLineText`), token primitives, package/import parsing, `ImportSpecs`/`ImportAliases`, `ParseStructTag`/`ParseJSONTag`, all type syntax + exported `ExprToTypeNode`, and function signatures (`parseSignature`/`parseParamList`/`parseReturnType` with cycle-free `NamedReturns`).

**Done means:**
- `go vet . ./cmd/... ./internal/...` and `go test -race -count=5 ./internal/parser/...` pass with deterministic output across core, import specs, struct tags, types, `ExprToTypeNode`, and signatures.
- Both `ParseError` formats (`err()` with file + source line context, including blank lines via `HasLineText` and omitting context when `source == ""`, and `expect()` without file/source) match `src/parser/index.js:31-49,110-122` byte-for-byte.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Parser foundation, `stubs.go` for unported productions, package/imports, `ImportSpecs`/`ImportAliases`, struct/JSON tags, type syntax + `ExprToTypeNode`, function signatures | `internal/parser/{parser,stubs,import_specs,struct_tag,types,types_struct,types_iface,type_expr,signatures}.go` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Expressions, bracket/generic disambiguation, `type_param_split`, statements | [07-go-parser-exprs-and-stmts-plan.md](07-go-parser-exprs-and-stmts-plan.md) | Split so every task stays ≤125 JS code LOC |
| **Excluded: deferred** | Remaining declarations (`declarations.js:1-119,299-483`), `.templ` parser, `stubs.go` deletion, `"parse"` RPC & AST parity gate | [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md) | Lands after `07` |
| **Excluded: deferred** | `isPackageMemberRef` (`src/parser/import-specs.js:36`) | Callers `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js` | Reads checker types; ports in `04-lowering/01` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (`src/parser/` unchanged since tag `2.3.0` `383e69e2`; audited 2026-12-27).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Error format, blank line & empty source | Two forms: `err()` → `Parse error at t.go:2:9: Expected type, got '{' (got { "{")\n  2 \| func f( {` (when `source != ""` and `lineStr === ""`, appends `"\n  L \| "`; when `source === ""` or `line` is out of range, appends nothing because JS checks `if (token.line && sourceCode)`); `expect()` passes no filename/source → `Parse error at 2:26: expected '{' (got INT "3")`. `HasLineText bool` distinguishes a blank line in non-empty source from omitted/empty source | `src/parser/index.js:31-49,110-122`; Node probe on normal, `"package p\n"`, `""`, and OOB line |
| Struct & JSON tags | `struct-tag.js` exports `parseStructTag` (returns `Map<string, string>`, first duplicate key wins, custom `unquoteTagValue` preserves unknown escapes `\x`/`\z` and maps `\0` → `\x00`) and `parseJsonTag` (returns `{ name: string\|null, omitempty, ignored, options }`; `json:"-"` sets `name: "-"`, `ignored: true`; used by `src/typechecker/resolve.js:2848`) | `src/parser/struct-tag.js:4-144`; `grep -rn parseJsonTag src/`; Node probe |
| Import iteration & positions | `importSpecs(programs)` yields `[program, spec]` pairs; `importAliases(program, path, defaultName)` returns insertion-order set skipping `"_"` and `"."`. Each spec carries `_line/_col` (`Pos`) and path token `line/col` (`PathPos`) | `src/parser/import-specs.js:12-30`; `src/parser/index.js:159-188` |
| `TYPE_NAME_TOKENS` & `ExprToTypeNode` | Predeclared type names (`int`, `float64`, `string`, `bool`, `any`, `byte`, `rune`, `error`) all lex as `T.IDENT` (never keyword kinds; `T.INT` is integer literals). `exprToTypeNode` is imported by `src/typechecker/expressions.js:3,1509,1814`, so Go must export `ExprToTypeNode` | Node lex probe on all 8 names (`src/lexer/lexer.js:29-57`); `grep -rn exprToTypeNode src/` |
| Map key & embedded type positions | `parseMapType` sets `key._line ??= keyTok.line; key._col ??= keyTok.col` (so non-`TypeName` keys like `map[[]int]int` carry `Pos` at the key start). In `parseStructType`, `*Base`/`*pkg.Base` set `PointerType.Pos` at `*`, `_embeddedTypeName` sets `TypeName`/`GenericTypeName` `Pos` from `this.peek()` (token after the name), and bare `Plain` has no `Pos`. In `parseInterfaceType`, `int \| string` and `_parseTypeSetElement` leave term 0's `Pos` unset while `_parseUnionTerm` sets it | `src/parser/types.js:141-145,171-176,263,307-327,365-370`; Node AST probes on `map[[]int]int`, structs, and interfaces |
| Struct helper dependency | `parseStructType` (`types.js:157-295`, 123 code LOC) calls `_bracketEndsEmbeddedField` and `_embeddedTypeName` (`types.js:296-319`, 18 code LOC) on `*Base`, `pkg.Base`, and every `name [...]` field (`a []int`, `Inner[T]`). Porting those two helpers before `parseStructType` avoids forward stubs | `src/parser/types.js:173,219,238,240`; JS code-LOC probe |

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
// Error returns Text when non-empty, else formats exactly as src/parser/index.js:33-46:
//   "Parse error at <file:>L:C: <msg> (got <TYPE> \"<value>\")[\n  L | <line>]"
// appending "\n  L | <LineText>" whenever HasLineText is true (even if LineText == "").
func (e ParseError) Error() string

// Parse stops at the first error, like the JS parser: the slice holds at most one entry.
func Parse(tokens []token.Token, dirs *ast.Directives, filename, source string, opts Options) (*ast.Program, []ParseError)
func ParseTempl(tokens []token.Token, dirs *ast.Directives, filename, source string) (*ast.Program, []ParseError)

// Exported because internal/checker (03-checker/02) converts IndexExpr.Index to a TypeNode.
func ExprToTypeNode(expr ast.Expr) ast.TypeNode

type ProgramSpec struct { Program *ast.Program; Spec *ast.ImportSpec }
func ImportSpecs(progs []*ast.Program) []ProgramSpec                  // source order, program order
func ImportAliases(p *ast.Program, path, defaultName string) []string // source/insertion order (matching JS Set); skips "_" and "."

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
- **Internal error unwinding:** `expect()` and `err()` unwind immediately via `panic(parseBail{err: e})` (matching JS `throw new ParseError(...)`), so every internal production (`parseType`, `parseExpr`, `parseStmt`, `parseTopDecl`, etc.) keeps its clean JS return shape. `Parse`, `ParseTempl`, and an unexported `catchParseError(fn func()) (ParseError, bool)` helper (reused by unit tests and `02-frontend/08`'s `templ_exprs.go`) recover only `parseBail` and re-panic any other value so real runtime panics are never swallowed.
- **Templ mode:** `Parser` carries `isTempl bool`; `ParseTempl` constructs a `Parser` with `isTempl: true` and runs the same `parse()` loop (in `02-frontend/08`, `parseTopDecl` dispatches `token.TEMPL_KW`/`token.CSS_KW` when `p.isTempl` is set).
- **Signature return contract (cycle-free `NamedReturns`):** `parseReturnType(inTypeExpr bool) (ast.TypeNode, []ast.NamedReturn)` and `parseSignature() ([]ast.Param, ast.TypeNode, []ast.NamedReturn)` return `NamedReturns` alongside the return type so `FuncType` (Task 5), `InterfaceMethod` (Task 6), and `FuncDecl`/`MethodDecl`/`FuncLit` (`07`/`08`) store `NamedReturns` directly on the signature holder without mutating `TypeNode` into a cycle.
- **Stubs (`internal/parser/stubs.go`):** Productions not yet ported live in `stubs.go` and bail with `ParseError{Message: "not yet ported: <production>"}`: initially `parseTopDecl`, `parseParamList`, `parseReturnType`, `parseExpr`, `parseBracketList`, `bracketListTypes`, `parseTemplDecl`, `parseCssDecl` (plus `parseSliceOrArrayType`/`parseMapType`/`parseFuncType`/`parseStructType`/`parseInterfaceType` until Tasks 5–7 implement them). Each task removes the stubs it implements; `02-frontend/08` Task 6 deletes `stubs.go`.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program` (any `key` `Pos` in `parseMapType` is set during construction before returning `*ast.MapType`).
- Go maps are lookup-only; all emitted lists keep source/insertion order (`01-prep/04` *Deterministic output*).
- `peek()` and `peek2()` guard against `pos >= len(tokens)` / `pos+1 >= len(tokens)` by returning an `EOF` token so lookahead never panics on truncated streams.

### 3. Edge Cases & Error Handling
- **`ParseError` context line:** `source == ""` (empty string) sets `HasLineText: false` even for line 1 (Go `strings.Split("", "\n")` yields `[""]`, so `err()` must guard `p.source != "" && tok.Pos.Line > 0 && tok.Pos.Line <= len(lines)`). A blank line inside a non-empty source (e.g. `"package p\n"` line 2) sets `HasLineText: true, LineText: ""` and formats `"\n  2 | "`.
- **`TYPE_NAME_TOKENS` (`src/parser/types.js:5-16`):** Match `t.Kind == token.IDENT` only; predeclared type names (`int`, `string`, `bool`, `any`, etc.) lex as `token.IDENT` — never match `token.INT` (integer literals) or `token.STRING`.
- **`StructTag` escapes & `JSONTag`:** Do NOT use `strconv.Unquote`; port `unquoteTagValue`'s exact switch (`\n \t \r \" \\ \a \b \f \v \0` and default `\` + char preserving `\x`/`\u`/`\z`). First duplicate key wins. `ParseJSONTag('json:"-"')` yields `Name: "-", HasName: true, Ignored: true, Options: []string{}`; `ParseJSONTag('json:"-,"')` yields `Name: "-", HasName: true, Ignored: false, Options: []string{""}`; `ParseJSONTag('json:",omitempty"')` yields `Name: "", HasName: false, OmitEmpty: true`.
- **`parseMapType` & embedded positions:** `parseMapType` fills `key`'s `Pos` from `keyTok.Pos` only when `key.Pos().Line == 0`. `_embeddedTypeName` records `p.peek().Pos` (the token after the name, matching JS `types.js:308`). Bare embedded struct fields (`Plain`) and first terms of `int | string` / `_parseTypeSetElement` leave `Pos` zero to match JS parity JSON.
- **`parseReturnType` named results:** Grouped names `(r, theta float64)` back-propagate the type across preceding bare `*ast.TypeName` entries (not `*ast.GenericTypeName`). Single named `(r int)` returns `(TypeName("int"), []NamedReturn{{Name: "r", Type: ...}})` with no cycle; single unnamed `(int)` returns `(TypeName("int"), nil)`. Mixed `(a int, string)` leaves unnamed entries' `NamedReturn.Name == ""` (JS `null`).

---

## Implementation Tasks

Line ranges cite the JS functions each task ports; sizes are JS code lines (comments/blank excluded). Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*).

- [ ] Task 1: `ParseError` (with `HasLineText`), `parseBail`/`catchParseError`, token primitives (`peek`/`peek2`/`advance`/`check`/`check2`/`match`/`parseIdentList`/`expect`/`semi`/`err`), and `stubs.go` (`src/parser/index.js:31-125`, ~79 code LOC)
  - Files: `internal/parser/parser.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/core_test.go` (both error formats byte-for-byte vs `src/parser/index.js`, incl. blank-line `HasLineText: true`, empty-source `HasLineText: false`, OOB line, `Text` override; `peek2()` at `EOF`; stubbed production returns `not yet ported`)
  - Done when: `go test -v ./internal/parser -run Core` passes
- [ ] Task 2: `Parse`/`ParseTempl` entry, package clause, imports (`src/parser/index.js:126-194`, ~65 code LOC) + `import_specs.go` (`ImportSpecs`, `ImportAliases`: `src/parser/import-specs.js:12-30`, ~14 code LOC)
  - Files: `internal/parser/parser.go`, `internal/parser/import_specs.go`
  - Test: `internal/parser/core_test.go` (grouped/aliased/dot/blank imports with `Pos`+`PathPos`, `dirs == nil` and non-nil `Target`/`TargetDirective`/`UnclaimedEmbeds`), `internal/parser/import_specs_test.go` (multi-program pairing order, nil-safe, alias insertion order skipping `_`/`.`)
  - Done when: `go test -v ./internal/parser -run 'Core|ImportSpecs'` passes
- [ ] Task 3: `ParseStructTag`, `ParseJSONTag`, custom `unquoteTagValue` (`src/parser/struct-tag.js`, ~116 code LOC)
  - Files: `internal/parser/struct_tag.go`
  - Test: `internal/parser/struct_tag_test.go` (quoting/escapes incl. `\0` and unknown `\x`/`\z` preserved, first-duplicate-key wins, malformed tags, `json:"-"` with `HasName: true`, `json:"-,"`, `json:",omitempty"` with `HasName: false`, `omitempty`, `string`/unknown options)
  - Done when: `go test -v ./internal/parser -run StructTag` passes
- [ ] Task 4: type names (`token.IDENT` only), `_typeArgs`, type-param lists, constraints/unions (`src/parser/types.js:1-118`, ~97 code LOC)
  - Files: `internal/parser/types.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (qualified names, predeclared names as `IDENT`, `~T` unions with `UnionTerm.Pos`, parenthesized `(T)`, `chan` error, invalid type token incl. `INT` literal rejected)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 5: slice/array/map/func types (incl. `parseMapType` key `Pos` backfill: `src/parser/types.js:119-156`, ~31 code LOC) + exported `ExprToTypeNode` (`src/parser/type-expr.js`, ~47 code LOC)
  - Files: `internal/parser/types.go`, `internal/parser/type_expr.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (`[]T`, `[...]T`, `map[K]V` incl. `map[[]int]int` key `Pos`, every `ExprToTypeNode` conversion case from `test/unit/parser/type-args.test.js` incl. `Pos` propagation; `func` types tested in Task 9, `[N]T` and generic `T[int]` in `07`)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 6: struct embedded-field helpers (`_bracketEndsEmbeddedField`, `_embeddedTypeName` with `peek().Pos`: `src/parser/types.js:296-319`, ~18 code LOC) + interface types & type-set elements (`src/parser/types.js:320-384`, ~57 code LOC)
  - Files: `internal/parser/types_struct.go`, `internal/parser/types_iface.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (interface literals with embeds, `~int | ~string`, `int | string`, multiple intersecting unions via `ExtraUnions`, non-method type-set elements `*T`/`[]int`/`map[K]V`/nested `interface{}`; method-bearing cases tested in Task 9)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 7: struct types (`parseStructType`: `src/parser/types.js:157-295`, ~123 code LOC)
  - Files: `internal/parser/types_struct.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (anonymous structs, slice/map fields `xs []int`, tagged fields, embedded `*T`/`*pkg.T`/`pkg.T` with `Pos` vs bare `Plain` without `Pos`, `Options.Generated` on/off error; generic embed `Inner[int]` tested in `07`)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 8: signature lookahead & param lists (`_isGenericResultType`, `_isGenericInstanceAt`, `_skipBraces`, `parseSignature`, `parseParamList`, `_isNamedParam`, `looksLikeType`: `src/parser/declarations.js:120-230`, ~91 code LOC)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/signatures_test.go` (grouped/unnamed/variadic params, `_isNamedParam` lookahead incl. generic `Box[int]` unnamed param and `_` not a type)
  - Done when: `go test -v ./internal/parser -run 'Types|Signatures'` passes
- [ ] Task 9: return types with cycle-free `NamedReturns` (`parseReturnType`: `src/parser/declarations.js:231-298`, ~57 code LOC)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/signatures_test.go` (`func` types incl. `inTypeExpr` terminators `,`/`)`/`]`/`:`/`STRING`/`=`, parser-level interface cases of `test/unit/parser/constraint-elements.test.js` (`interface{ *T; Inc() }`, multi-line, `interface{ M() }`, `interface{}`), single unnamed `(int)`, single named `(r int)`, grouped named `(r, theta float64)`, mixed `(a int, string)`, multiple results; generic result `Box[int]` tested in `07`)
  - Done when: `go vet . ./cmd/... ./internal/...`, `go test -race -count=5 -v ./internal/parser`, `node scripts/check-go-layers.js`, and `npm run check` pass
