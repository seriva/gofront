# Go Parser Core — Part 1: Foundation, Tags, Types & Signatures — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`), [04a-go-lexer-plan.md](04a-go-lexer-plan.md), and [04b-templ-lexer-plan.md](04b-templ-lexer-plan.md) (`internal/lexer`). Split from the original `05-go-parser-core-plan.md` so every task is ≤118 JS code LOC for `Qwen4 A3B`. Prerequisite for [05b-go-parser-exprs-and-stmts-plan.md](05b-go-parser-exprs-and-stmts-plan.md) and [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md). Re-audited 2026-12-26 on `383e69e2`: ports `src/parser/{index,import-specs,struct-tag,types,type-expr}.js` plus `src/parser/declarations.js:120-298`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the first half of `internal/parser`: `ParseError` (both formats, with `HasLineText`), token primitives, package/import parsing, `ImportSpecs`/`ImportAliases`, `ParseStructTag`/`ParseJSONTag`, all type syntax + `exprToTypeNode`, and function signatures (`parseSignature`/`parseParamList`/`parseReturnType` with cycle-free `NamedReturns`).

**Done means:**
- `go test -race -count=5 ./internal/parser/...` passes with deterministic output across core, import specs, struct tags, types, and signatures.
- Both `ParseError` formats (`err()` with file + source line context, even for blank lines via `HasLineText`, and `expect()` without) match `src/parser/index.js:31-49,110-122` byte-for-byte.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Parser foundation, `stubs.go` for unported productions, package/imports, `ImportSpecs`/`ImportAliases`, struct/JSON tags, type syntax + `exprToTypeNode`, function signatures | `internal/parser/{parser,stubs,import_specs,struct_tag,types,types_struct,types_iface,type_expr,signatures}.go` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Expressions, bracket/generic disambiguation, `type_param_split`, statements | [05b-go-parser-exprs-and-stmts-plan.md](05b-go-parser-exprs-and-stmts-plan.md) | Split so every task stays ≤118 JS code LOC |
| **Excluded: deferred** | Remaining declarations (`declarations.js:1-119,299-483`), `.templ` parser, `stubs.go` deletion, `"parse"` RPC & AST parity gate | [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) | Lands after `05b` |
| **Excluded: deferred** | `isPackageMemberRef` (`src/parser/import-specs.js:36`) | Callers `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js` | Reads checker types; ports in `04-lowering/01` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Error format & blank line | Two forms: `err()` → `Parse error at t.go:2:9: Expected type, got '{' (got { "{")\n  2 \| func f( {` (even when `lineStr === ""`, appends `"\n  L \| "`); `expect()` passes no filename/source → `Parse error at 2:26: expected '{' (got INT "3")`. `HasLineText bool` distinguishes blank line from omitted source | `src/parser/index.js:31-49,110-122` |
| Struct & JSON tags | `struct-tag.js` exports `parseStructTag` (returns `Map<string, string>`) and `parseJsonTag` (returns `{ name: string|null, omitempty, ignored, options }`, used by `src/typechecker/resolve.js:2848`) | `grep -rn parseJsonTag src/` |
| Import iteration & positions | `importSpecs(programs)` yields `[program, spec]` pairs; `importAliases(program, path, defaultName)` returns insertion-order set skipping `"_"` and `"."`. Each spec carries `_line/_col` (`Pos`) and path token `line/col` (`PathPos`) | `src/parser/import-specs.js:12-30`; `src/parser/index.js:159-188` |
| Embedded type positions | Embedded `PointerType`/`TypeName`/`GenericTypeName` carry `_line`/`_col` | `src/parser/types.js:174-175,307-315` |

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

type ProgramSpec struct { Program *ast.Program; Spec *ast.ImportSpec }
func ImportSpecs(progs []*ast.Program) []ProgramSpec                 // source order, program order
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
- Productions not yet ported live in `internal/parser/stubs.go` returning `ParseError{Message: "not yet ported: <production>"}`; each task removes the stubs it implements, and `02-frontend/06` Task 6 deletes `stubs.go`.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token`, `internal/jscompat` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program`.
- Go maps are lookup-only; all emitted lists keep source/insertion order (`01-prep/04` *Deterministic output*).

---

## Implementation Tasks

Line ranges cite the JS functions each task ports; sizes are JS code lines (comments/blank excluded).

- [ ] Task 1: `ParseError` (with `HasLineText`), token primitives (`peek`/`advance`/`check`/`match`/`expect`/`semi`/`err`), and `stubs.go` (`src/parser/index.js:31-125`, ~76 code LOC)
  - Files: `internal/parser/parser.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/core_test.go` (both error formats byte-for-byte vs `src/parser/index.js`, incl. blank-line `HasLineText: true`; stubbed production returns `not yet ported`)
  - Done when: `go test -v ./internal/parser -run Core` passes
- [ ] Task 2: `Parse`/`ParseTempl` entry, package clause, imports (`src/parser/index.js:126-194`, ~65 code LOC) + `import_specs.go` (`ImportSpecs`, `ImportAliases`: `src/parser/import-specs.js:12-30`, ~14 code LOC)
  - Files: `internal/parser/parser.go`, `internal/parser/import_specs.go`
  - Test: `internal/parser/core_test.go` (grouped/aliased/dot/blank imports with `Pos`+`PathPos`), `internal/parser/import_specs_test.go` (multi-program pairing order, alias set skipping `_`/`.`)
  - Done when: `go test -v ./internal/parser -run 'Core|ImportSpecs'` passes
- [ ] Task 3: `ParseStructTag`, `ParseJSONTag`, unquoting (`src/parser/struct-tag.js`, ~116 code LOC)
  - Files: `internal/parser/struct_tag.go`
  - Test: `internal/parser/struct_tag_test.go` (quoting/escapes, malformed tags, `json:"-"`, `omitempty`, `string` options, `HasName`)
  - Done when: `go test -v ./internal/parser -run StructTag` passes
- [ ] Task 4: type names, type args, type-param lists, constraints/unions (`src/parser/types.js:1-118`, ~97 code LOC)
  - Files: `internal/parser/types.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (qualified names, `~T` unions, parenthesized `(T)`)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 5: slice/array/map/func types (`src/parser/types.js:119-156`, ~31 code LOC) + `exprToTypeNode` (`src/parser/type-expr.js`, ~47 code LOC)
  - Files: `internal/parser/types.go`, `internal/parser/type_expr.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (`[]T`, `[...]T`, `map[K]V`, every `exprToTypeNode` conversion case from `test/unit/parser/type-args.test.js`; `func` types tested in Task 9, `[N]T` and generic `T[int]` in `05b`)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 6: struct types (`parseStructType`: `src/parser/types.js:157-295`, ~118 code LOC)
  - Files: `internal/parser/types_struct.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (anonymous structs, tagged fields, `Options.Generated` on/off error)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 7: struct embedded-field helpers (incl. `Pos` on embedded `PointerType`/`TypeName`/`GenericTypeName`, `src/parser/types.js:296-319`, ~23 code LOC) + interface types & type-set elements (`src/parser/types.js:320-384`, ~57 code LOC)
  - Files: `internal/parser/types_struct.go`, `internal/parser/types_iface.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/types_test.go` (embedded `*T`/`pkg.T` with `Pos`, interface literals with embeds/unions/non-method type-set elements; method-bearing cases tested in Task 9)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 8: signature lookahead & param lists (`_isGenericResultType`, `_isGenericInstanceAt`, `_skipBraces`, `parseSignature`, `parseParamList`, `_isNamedParam`, `looksLikeType`: `src/parser/declarations.js:120-230`, ~91 code LOC)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/signatures_test.go` (grouped/unnamed/variadic params, `_isNamedParam` lookahead)
  - Done when: `go test -v ./internal/parser -run 'Types|Signatures'` passes
- [ ] Task 9: return types with cycle-free `NamedReturns` (`parseReturnType`: `src/parser/declarations.js:231-298`, ~57 code LOC)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/signatures_test.go` (`func` types, every case of `test/unit/parser/constraint-elements.test.js` incl. `interface{ *T; Inc() }`, named/multiple/single-named results; generic result `Box[int]` tested in `05b`)
  - Done when: `go test -race -count=5 -v ./internal/parser`, `node scripts/check-go-layers.js`, and `npm run check` pass
