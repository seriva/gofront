# Go Parser Core: Types, Expressions & Statements — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`) and [04-go-and-templ-lexer-plan.md](04-go-and-templ-lexer-plan.md) (`internal/lexer`). Prerequisite for [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) (declarations, `.templ` parser, `"parse"` AST parity gate) and [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md). Refined 2026-12-20 to ≤~150 prod LOC tasks along JS function boundaries. Ports `src/parser/{index,import-specs,struct-tag,types,type-expr,type-param-split,expressions,statements}.js`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the core of `internal/parser` on top of `02-frontend/01` and `02-frontend/04`: `ParseError`, token primitives, package/import parsing, `ImportSpecs`/`ImportAliases`, `ParseStructTag`/`ParseJSONTag`, type syntax, expressions, bracket-list generic disambiguation (`opensTypeParams`), and all Go statements (including v2.3.0 empty `;`). Declarations, `.templ` parsing, removing `stubs.go`, and the full corpus `"parse"` parity gate follow immediately in [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md).

**Done means:**
- `go test -race -count=5 ./internal/parser/...` passes with deterministic output across core, struct tags, import specs, types, expressions, generics/type-param-split, and statements.
- Both `ParseError` formats (`err()` with file + source line context, `expect()` without) match `src/parser/index.js:31-49,110-122` byte-for-byte.
- Empty statement (`;`) in statement position returns an empty `*ast.Block` (v2.3.0 R8); top-level `;` stays an error.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go recursive-descent parser core: error formatting, package/imports, `ImportSpecs`/`ImportAliases`, struct/JSON tags, type syntax + `exprToTypeNode`, expressions, bracket-list & `opensTypeParams` generic disambiguation, blocks/if/simple/for/switch statements | `internal/parser/{parser,stubs,import_specs,struct_tag,types,types_struct,types_iface,type_expr,expressions,expressions_primary,brackets,calls,type_param_split,statements,statements_simple,statements_for,statements_switch}.go` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Declarations (`declarations.js`), `stubs.go` deletion, `.templ` parser, `"parse"` RPC & AST parity gate | [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) | Split so every plan stays ≤15 tasks |
| **Excluded: deferred** | `.d.ts` parser & `internal/resolver` | [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) | Independent layer-2 packages |
| **Excluded: deferred** | `isPackageMemberRef` (`src/parser/import-specs.js:36`) | Callers `src/lower/errors-as.js`, `src/lower/fmt-formatters.js` | Reads checker types (`node.expr._type`); ports with its only callers in `04-lowering/01` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Code-line sizing | Non-comment code lines per task group: index 150; import-specs 14; struct-tag 116; types 128/141/48; type-expr 47; type-param-split 139/38; expressions 164/80/94/130; statements 155/22/87/88/48 | `sed -n A,Bp … \| grep -v comment/blank \| wc -l` |
| Error format | Two forms: `err()` → `Parse error at t.go:2:9: Expected type, got '{' (got { "{")\n  2 \| func f( {`; `expect()` passes no filename/source → `Parse error at 2:26: expected '{' (got INT "3")` (no file, no line context). Parser throws on the first error (no recovery) | `src/parser/index.js:31-49,110-122` |
| Import iteration & positions | `importSpecs(programs)` yields `[program, spec]` pairs across programs; `importAliases(program, path, defaultName)` also exported. Each spec carries `_line/_col` (`Pos`) and path token `line/col` (`PathPos`) | `src/parser/import-specs.js:12-30`; `src/parser/index.js:159-188` |
| Struct tags | `struct-tag.js` exports `parseStructTag` **and** `parseJsonTag` (used by `src/lower/json-codecs.js`) | `grep -n export src/parser/struct-tag.js` |
| Empty `;` | v2.3.0 [06-hardening-2-plan.md](../../v2.3.0/06-hardening-2-plan.md) Task 1.2 makes `;` in statement position return `{kind:"Block",stmts:[]}`; top-level `;` stays `Expected top-level declaration (got ; ";")` | `src/parser/statements.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package parser

type Options struct {
	Generated bool // allows `Name = Type` embedded fields in compiler-generated Go
}

type ParseError struct {
	File     string      `json:"file,omitempty"`     // empty for expect()-raised errors
	Line     int         `json:"line"`
	Col      int         `json:"col"`
	Message  string      `json:"message"`
	Got      token.Token `json:"got"`
	LineText string      `json:"lineText,omitempty"` // empty for expect()-raised errors
}
// Error formats exactly as src/parser/index.js:33-46:
//   "Parse error at <file:>L:C: <msg> (got <TYPE> \"<value>\")[\n  L | <line>]"
func (e ParseError) Error() string

// Parse stops at the first error, like the JS parser: the slice holds at most one entry.
func Parse(tokens []token.Token, dirs *ast.Directives, filename, source string, opts Options) (*ast.Program, []ParseError)
func ParseTempl(tokens []token.Token, dirs *ast.Directives, filename, source string) (*ast.Program, []ParseError)

type ProgramSpec struct { Program *ast.Program; Spec *ast.ImportSpec }
func ImportSpecs(progs []*ast.Program) []ProgramSpec                 // source order, program order
func ImportAliases(p *ast.Program, path, defaultName string) []string // sorted; skips "_" and "."
func ParseStructTag(raw string) StructTag
func ParseJSONTag(raw string) JSONTag
```
- Productions not yet ported (declarations, `.templ`) live in `internal/parser/stubs.go` returning `ParseError{Message: "not yet ported: <production>"}`; `02-frontend/06` deletes `stubs.go` once declarations land. Pre-Plan-09 tests drive unexported entry points (`p.parseType()`, `p.parseExpr(0, false)`, `p.parseStmt()`) through an in-package `newTestParser(src)` helper that lexes with `internal/lexer`.
- Empty statement (`;`) in statement position returns an empty `*ast.Block` (v2.3.0 R8); top-level `;` stays `Expected top-level declaration`.

### 2. Invariants & Safety Bounds
- `internal/parser` at layer 6 → `internal/lexer` (7), `internal/ast`, `internal/token` (8).
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program`.
- Go maps are lookup-only; all emitted lists keep source/sorted order (`01-prep/04` *Deterministic output*).

### 3. Edge Cases & Error Handling
- `expect()`-raised `ParseError`s omit file and line text; `err()`-raised ones include both.
- Composite literals inside `if`/`for`/`switch` headers follow `_rejectHeaderCompositeLit`/`isCompositeLitContext` exactly.

---

## Implementation Tasks

Line ranges cite the JS functions each task ports; sizes are JS code lines (comments/blank excluded).

### Phase 1: Parser core, import specs & struct tags
- [ ] Task 1.1: `parser.go` — `ParseError` (both forms), token primitives (`peek`/`advance`/`check`/`match`/`expect`/`semi`/`err`), `Parse`/`ParseTempl` entry, package clause, imports (`src/parser/index.js:31-188`, ~150) + `stubs.go` for every unported production
  - Files: `internal/parser/parser.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/core_test.go` (both error formats byte-for-byte vs `src/parser/index.js`; grouped/aliased/dot/blank imports with `Pos`+`PathPos`; a stubbed production returns `not yet ported`)
  - Done when: `go test -v ./internal/parser -run Core` passes
- [ ] Task 1.2: `import_specs.go` (`ImportSpecs`, `ImportAliases`; `import-specs.js:12-30`, ~14) and `struct_tag.go` (`ParseStructTag`, `ParseJSONTag`, unquoting; `struct-tag.js`, ~116)
  - Files: `internal/parser/import_specs.go`, `internal/parser/struct_tag.go`
  - Test: `internal/parser/struct_tag_test.go` (quoting/escapes, malformed tags, `json:"-"`, `omitempty`, `string` options), `internal/parser/import_specs_test.go` (multi-program pairing order, alias set)
  - Done when: `go test -v ./internal/parser -run 'StructTag|ImportSpecs'` passes

### Phase 2: Type syntax
- [ ] Task 2.1: `types.go` type names, type args, type-param lists, constraints/unions, slice/array/map/func types (`types.js:1-156`, ~128)
  - Files: `internal/parser/types.go`
  - Test: `internal/parser/types_test.go` (qualified names, `~T` unions, `[N]T`, `[...]T`, `map[K]V`, func types, parenthesized `(T)`)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 2.2: struct types incl. embedded fields, tags, generated `Name = Type` (`types.js:157-319`, ~141)
  - Files: `internal/parser/types_struct.go`
  - Test: `internal/parser/types_test.go` (anonymous structs, embedded `*T`/`pkg.T`/generic `T[int]`, `Options.Generated` on/off error)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 2.3: interface types and type-set elements (`types.js:320-374`, ~48) + `type_expr.go` (`exprToTypeNode`, `type-expr.js`, ~47)
  - Files: `internal/parser/types_iface.go`, `internal/parser/type_expr.go`
  - Test: `internal/parser/types_test.go` (interface literals, embedded constraints, every case of `test/unit/parser/constraint-elements.test.js`, every `exprToTypeNode` conversion case from `test/unit/parser/type-args.test.js`'s parser-only tests)
  - Done when: `go test -v ./internal/parser -run Types` passes and the ported stubs are gone from `stubs.go`

### Phase 3: Expressions core
- [ ] Task 3.1: precedence table, `parseExprList`/`parseExpr`/`parseUnary`/`parsePostfix`/`isCompositeLitContext` incl. `await` (`expressions.js:1-196`, ~164)
  - Files: `internal/parser/expressions.go`
  - Test: `internal/parser/expressions_test.go` (precedence/associativity, unary ops incl. `<-`/`&`/`^`, `await`, selectors, type assertions)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 3.2: `parseCompositeLit`, `parsePrimary`/`_parsePrimary`, keyword tables (`expressions.js:408-570`, ~130)
  - Files: `internal/parser/expressions_primary.go`
  - Test: `internal/parser/expressions_test.go` (literals, composite lits with elided types/keys, builtin-keyword calls, conversions; func literals deferred to Phase 5 tests since bodies need `parseBlock`)
  - Done when: `go test -v ./internal/parser -run Expr` passes

### Phase 4: Bracket lists, calls & generic disambiguation
- [ ] Task 4.1: bracket postfix/rest, `parseBracketList`, `parseTypeOrExpr`, `_bracketListTypes`, `_classifyBracketList` (`expressions.js:197-293`, ~80)
  - Files: `internal/parser/brackets.go`
  - Test: `internal/parser/generics_test.go` (index vs instantiation, `m[*n]` in call args, nested generic type args, slices incl. 3-index)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 4.2: `parseCall`, `looksLikeCompositeLitArg`, paren inner / paren type literals (`expressions.js:294-407`, ~94)
  - Files: `internal/parser/calls.go`
  - Test: `internal/parser/generics_test.go` (type-literal call args `f([]int{})`, `(*T)(x)`, variadic `...`)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 4.3: `type_param_split.go` — `opensTypeParams` precedence scanner + `skipType`/`skipTypeName`/`skipGroup` (`type-param-split.js`, ~177)
  - Files: `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (every `opensTypeParams` case of `test/unit/parser/type-args.test.js`: `[T any]`, `[N * M]`, `[P *C]`, unions, pointer-to-array)
  - Done when: `go test -v ./internal/parser -run 'Generics|TypeParamSplit'` passes

### Phase 5: Statements — blocks, dispatch, if & simple statements
- [ ] Task 5.1: `parseBlock`/`parseStmt`/`_parseStmt` dispatch incl. empty `;` and labels, `defer`, `return` (`statements.js:1-177`, ~155)
  - Files: `internal/parser/statements.go`
  - Test: `internal/parser/statements_test.go` (empty `;` and `;;` in block/`for`/`if`/`case` → empty `Block`; top-level `;` → `Expected top-level declaration`; labeled stmts; func literals with bodies)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 5.2: `parseIf` + `parseSimpleStmt`/`_parseSimpleStmtBody`/assign ops/`stmtToExpr` (`statements.js:178-203,415-481`, ~70)
  - Files: `internal/parser/statements_simple.go`
  - Test: `internal/parser/statements_test.go` (`if` init; multi-assign, `:=`, op-assign, `++`/`--`, send)
  - Done when: `go test -v ./internal/parser -run Stmt` passes

### Phase 6: Statements — loops & switches
- [ ] Task 6.1: `parseFor`, `isRangeStmt`, header composite-lit rejection, explicit-semi/brace helpers (`statements.js:204-315`, ~87)
  - Files: `internal/parser/statements_for.go`
  - Test: `internal/parser/statements_test.go` (3-clause/cond/infinite `for`, `range` forms incl. range-over-int/func, composite-lit header errors with exact text)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 6.2: `parseSwitch`, case bodies, type switches and type lists (`statements.js:316-414`, ~88)
  - Files: `internal/parser/statements_switch.go`
  - Test: `internal/parser/statements_test.go` (expr/type switch, `x := y.(type)`, multi-type cases, `fallthrough`, `default`)
  - Done when: `go test -race -count=5 -v ./internal/parser` and `node scripts/check-go-layers.js` pass
