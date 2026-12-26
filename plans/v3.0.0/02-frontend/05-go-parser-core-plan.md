# Go Parser Core: Types, Expressions & Statements — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md) (`internal/token`, `internal/ast`) and [04-go-and-templ-lexer-plan.md](04-go-and-templ-lexer-plan.md) (`internal/lexer`). Prerequisite for [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) (declarations, `.templ` parser, `"parse"` AST parity gate) and [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md). Refined 2026-12-20 and re-audited 2026-12-25 on `e675f845` to ≤~150 prod LOC tasks along JS function boundaries (with `signatures.go` moved here from `02-frontend/06` so `parseFuncType`, `parseInterfaceType`, and `FuncLit` have zero forward dependencies). Ports `src/parser/{index,import-specs,struct-tag,types,type-expr,type-param-split,expressions,statements}.js` plus `src/parser/declarations.js:120-298`. **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the core of `internal/parser` on top of `02-frontend/01` and `02-frontend/04`: `ParseError`, token primitives, package/import parsing, `ImportSpecs`/`ImportAliases`, `ParseStructTag`/`ParseJSONTag`, type syntax, function signatures (`parseSignature`/`parseParamList`/`parseReturnType`), expressions, bracket-list generic disambiguation (`opensTypeParams`), and all Go statements (including empty `;`, `if ; cond`, and `switch ; tag`). Remaining declarations, `.templ` parsing, removing `stubs.go`, and the full corpus `"parse"` parity gate follow immediately in [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md).

**Done means:**
- `go test -race -count=5 ./internal/parser/...` passes with deterministic output across core, struct tags, import specs, types, signatures, expressions, generics/type-param-split, and statements.
- Both `ParseError` formats (`err()` with file + source line context, `expect()` without) match `src/parser/index.js:31-49,110-122` byte-for-byte.
- Empty statement (`;`) in statement position returns an empty `*ast.Block` with `EmptyStmt: true` (`if ; cond` and `switch ; tag` also accepted); top-level `;` stays an error.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go recursive-descent parser core: error formatting, package/imports, `ImportSpecs`/`ImportAliases`, struct/JSON tags, type syntax + `exprToTypeNode`, function signatures (`parseSignature`/`parseParamList`/`parseReturnType`), expressions, bracket-list & `opensTypeParams` generic disambiguation, blocks/if/simple/for/switch statements | `internal/parser/{parser,stubs,import_specs,struct_tag,types,types_struct,types_iface,type_expr,signatures,expressions,expressions_primary,brackets,calls,type_param_split,statements,statements_simple,statements_for,statements_switch}.go` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Remaining declarations (`declarations.js:1-119,299-483`), `stubs.go` deletion, `.templ` parser, `"parse"` RPC & AST parity gate | [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) | Split so every plan stays ≤15 tasks |
| **Excluded: deferred** | `.d.ts` parser & `internal/resolver` | [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) | Independent layer-2 packages |
| **Excluded: deferred** | `isPackageMemberRef` (`src/parser/import-specs.js:36`) | Callers `src/lower/errors-as.js`, `src/lower/fmt-formatters.js` | Reads checker types (`node.expr._type`); ports with its only callers in `04-lowering/01` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-25; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Code-line sizing | Non-comment code lines per task group on `e675f845`: index 144; import-specs 14 + struct-tag 116; types 128/141/57; type-expr 47; signatures (`declarations.js:120-298`) 148; expressions 164/140/80/94; type-param-split 177; statements 158/75/87/92 | Node line-counter probe across `src/parser/*.js` |
| Cross-file method calls | `parseFuncType` (`types.js:150-156`), `parseInterfaceType` (`types.js:358-359`), and `FuncLit` (`expressions.js:505-506`) call `parseParamList`/`parseReturnType` (which call `_isGenericResultType`/`_isGenericInstanceAt`/`_skipBraces`); `types.js` also calls `parseExpr` (`[N]T`) and `parseBracketList`/`_bracketListTypes` (`T[int]`). Porting `signatures.go` here as Task 6 and staging tests after each callee lands eliminates all forward dependencies | `this.<m>(` call-graph probe across `src/parser/*.js` |
| Error format | Two forms: `err()` → `Parse error at t.go:2:9: Expected type, got '{' (got { "{")\n  2 \| func f( {`; `expect()` passes no filename/source → `Parse error at 2:26: expected '{' (got INT "3")` (no file, no line context). Parser throws on the first error (no recovery) | `src/parser/index.js:31-49,110-122` |
| Import iteration & positions | `importSpecs(programs)` yields `[program, spec]` pairs across programs; `importAliases(program, path, defaultName)` also exported. Each spec carries `_line/_col` (`Pos`) and path token `line/col` (`PathPos`) | `src/parser/import-specs.js:12-30`; `src/parser/index.js:159-188` |
| Struct tags | `struct-tag.js` exports `parseStructTag` **and** `parseJsonTag` (used by `src/lower/json-codecs.js`) | `grep -n export src/parser/struct-tag.js` |
| Post-`06-hardening-2` AST details | `;` in statement position returns `{kind:"Block",stmts:[],_emptyStmt:true}` (`src/parser/statements.js:118-123`); `if ; cond` (`:189-191`) and `switch ; tag` (`:333-336`) accept leading `;`; top-level `;` stays `Expected top-level declaration (got ; ";")`; `BasicLit`/`ImagLit` carry `raw: t.raw` (`src/parser/expressions.js:470,481,490`); embedded `PointerType`/`TypeName`/`GenericTypeName` carry `_line`/`_col` (`src/parser/types.js:174-175,307-315`) | Read of `src/parser/{statements,expressions,types}.js` |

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
- Productions not yet ported (`parseTopDecl`, `parseVarDecl`, `parseConstDecl`, `parseTypeDecl`, `.templ`) live in `internal/parser/stubs.go` returning `ParseError{Message: "not yet ported: <production>"}`; `02-frontend/06` deletes `stubs.go` once declarations land. Pre-`02-frontend/06` tests drive unexported entry points (`p.parseType()`, `p.parseSignature()`, `p.parseExpr(0, false)`, `p.parseStmt()`) through an in-package `newTestParser(src)` helper that lexes with `internal/lexer`.
- Empty statement (`;`) in statement position returns an empty `*ast.Block` with `EmptyStmt: true`, and `if ; cond` / `switch ; tag` accept leading `;`; top-level `;` stays `Expected top-level declaration`.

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

- [ ] Task 1: `parser.go` — `ParseError` (both forms), token primitives (`peek`/`advance`/`check`/`match`/`expect`/`semi`/`err`), `Parse`/`ParseTempl` entry, package clause, imports (`src/parser/index.js:31-194`, ~144) + `stubs.go` for every unported production
  - Files: `internal/parser/parser.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/core_test.go` (both error formats byte-for-byte vs `src/parser/index.js`; grouped/aliased/dot/blank imports with `Pos`+`PathPos`; a stubbed production returns `not yet ported`)
  - Done when: `go test -v ./internal/parser -run Core` passes
- [ ] Task 2: `import_specs.go` (`ImportSpecs`, `ImportAliases`; `import-specs.js:12-30`, ~14) and `struct_tag.go` (`ParseStructTag`, `ParseJSONTag`, unquoting; `struct-tag.js`, ~116)
  - Files: `internal/parser/import_specs.go`, `internal/parser/struct_tag.go`
  - Test: `internal/parser/struct_tag_test.go` (quoting/escapes, malformed tags, `json:"-"`, `omitempty`, `string` options), `internal/parser/import_specs_test.go` (multi-program pairing order, alias set)
  - Done when: `go test -v ./internal/parser -run 'StructTag|ImportSpecs'` passes
- [ ] Task 3: `types.go` type names, type args, type-param lists, constraints/unions, slice/array/map/func types (`types.js:1-156`, ~128)
  - Files: `internal/parser/types.go`
  - Test: `internal/parser/types_test.go` (qualified names, `~T` unions, `[]T`, `[...]T`, `map[K]V`, parenthesized `(T)`; `func` types tested in Task 6, `[N]T` in Task 7, and generic `T[int]` in Task 9 once their callees land)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 4: struct types incl. embedded fields (with `Pos` on embedded `PointerType`/`TypeName`/`GenericTypeName`), tags, generated `Name = Type` (`types.js:157-319`, ~141)
  - Files: `internal/parser/types_struct.go`
  - Test: `internal/parser/types_test.go` (anonymous structs, embedded `*T`/`pkg.T` with `Pos`, tags, `Options.Generated` on/off error; generic embed `T[int]` tested in Task 9 once `brackets.go` lands)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 5: interface types and type-set elements (`types.js:320-384`, ~57) + `type_expr.go` (`exprToTypeNode`, `type-expr.js`, ~47)
  - Files: `internal/parser/types_iface.go`, `internal/parser/type_expr.go`
  - Test: `internal/parser/types_test.go` (interface literals with embeds/unions/non-method type-set elements, every `exprToTypeNode` conversion case from `test/unit/parser/type-args.test.js`'s parser-only tests; method-bearing `constraint-elements.test.js` cases tested in Task 6)
  - Done when: `go test -v ./internal/parser -run Types` passes and the ported stubs are gone from `stubs.go`
- [ ] Task 6: `signatures.go` — `_isGenericResultType`, `_isGenericInstanceAt`, `_skipBraces`, `parseSignature`, `parseParamList`, `_isNamedParam`, `looksLikeType`, `parseReturnType` with cycle-free `NamedReturns` (`declarations.js:120-298`, ~148)
  - Files: `internal/parser/signatures.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/signatures_test.go` (`func` types, every case of `test/unit/parser/constraint-elements.test.js` incl. `interface{ *T; Inc() }`, grouped/unnamed/variadic params, named/multiple/single-named results; generic result `Box[int]` tested in Task 9)
  - Done when: `go test -v ./internal/parser -run 'Types|Signatures'` passes
- [ ] Task 7: precedence table, `parseExprList`/`parseExpr`/`parseUnary`/`parsePostfix`/`isCompositeLitContext` incl. `await` (`expressions.js:1-196`, ~164)
  - Files: `internal/parser/expressions.go`
  - Test: `internal/parser/expressions_test.go` (precedence/associativity, unary ops incl. `<-`/`&`/`^`, `await`, selectors, type assertions, `[N]T` array length)
  - Done when: `go test -v ./internal/parser -run 'Types|Expr'` passes
- [ ] Task 8: `parseCompositeLit`, `parsePrimary`/`_parsePrimary` (incl. `BasicLit.Raw`/`ImagLit.Raw`), keyword tables (`expressions.js:408-581`, ~140)
  - Files: `internal/parser/expressions_primary.go`
  - Test: `internal/parser/expressions_test.go` (literals with `Raw`, composite lits with elided types/keys, builtin-keyword calls, conversions; func literals deferred to Task 12 tests since bodies need `parseBlock`)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 9: bracket postfix/rest, `parseBracketList`, `parseTypeOrExpr`, `_bracketListTypes`, `_classifyBracketList` (`expressions.js:197-293`, ~80)
  - Files: `internal/parser/brackets.go`
  - Test: `internal/parser/generics_test.go` (index vs instantiation, `m[*n]` in call args, nested generic type args, slices incl. 3-index, generic struct embed `T[int]`, generic result `Box[int]`)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 10: `parseCall` (setting `CallExpr.Spread`), `looksLikeCompositeLitArg`, paren inner / paren type literals (`expressions.js:294-407`, ~94)
  - Files: `internal/parser/calls.go`
  - Test: `internal/parser/generics_test.go` (type-literal call args `f([]int{})`, `(*T)(x)`, variadic `...` on last and non-last args)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 11: `type_param_split.go` — `opensTypeParams` precedence scanner + `skipType`/`skipTypeName`/`skipGroup` (`type-param-split.js`, ~177)
  - Files: `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (every `opensTypeParams` case of `test/unit/parser/type-args.test.js`: `[T any]`, `[N * M]`, `[P *C]`, unions, pointer-to-array)
  - Done when: `go test -v ./internal/parser -run 'Generics|TypeParamSplit'` passes
- [ ] Task 12: `parseBlock`/`parseStmt`/`_parseStmt` dispatch incl. empty `;` (`Block.EmptyStmt`) and labels, `defer`, `return` (`statements.js:1-183`, ~158)
  - Files: `internal/parser/statements.go`
  - Test: `internal/parser/statements_test.go` (empty `;` and `;;` in block/`for`/`if`/`case` → empty `Block{EmptyStmt: true}`; top-level `;` → `Expected top-level declaration`; labeled stmts; func literals with bodies)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 13: `parseIf` (incl. `if ; cond`) + `parseSimpleStmt`/`_parseSimpleStmtBody`/assign ops/`stmtToExpr` (`statements.js:184-215,432-498`, ~75)
  - Files: `internal/parser/statements_simple.go`
  - Test: `internal/parser/statements_test.go` (`if` init, `if ; cond { }`; multi-assign, `:=`, op-assign, `++`/`--`, send)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 14: `parseFor`, `isRangeStmt`, header composite-lit rejection, explicit-semi/brace helpers (`statements.js:216-327`, ~87)
  - Files: `internal/parser/statements_for.go`
  - Test: `internal/parser/statements_test.go` (3-clause/cond/infinite `for`, `range` forms incl. range-over-int/func, composite-lit header errors with exact text)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 15: `parseSwitch` (incl. `switch ; tag`), case bodies, type switches and type lists (`statements.js:328-431`, ~92)
  - Files: `internal/parser/statements_switch.go`
  - Test: `internal/parser/statements_test.go` (expr/type switch, `switch ; tag { }`, `x := y.(type)`, multi-type cases, `fallthrough`, `default`)
  - Done when: `go test -race -count=5 -v ./internal/parser` and `node scripts/check-go-layers.js` pass
