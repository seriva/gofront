# .d.ts Parser & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types` with `.d.ts` marks), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (`internal/types/stdlib`), and [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) (`internal/parser` + `go-frontend-parity.js`). Split from the original `07-dts-parser-and-resolver-plan.md` so every task is ≤115 JS code LOC for `Qwen4 A3B` with zero forward-dependency compile breaks. Prerequisite for [07b-package-resolver-plan.md](07b-package-resolver-plan.md) and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). Re-audited 2026-12-26 on `383e69e2`: ports `src/dts-parser.js` (1,325L). **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/dts` (character scanner, skip helpers, type expressions, declarations, declaration/namespace merging, qualification, declaration packages, deterministic parity JSON) and prove zero unallowlisted diffs against JS `parseDts`/`parseDeclarationPackage` via the `"parseDts"` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/dts/... ./internal/daemon/...` passes with deterministic output, and `internal/dts/stubs.go` no longer exists.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`parseDts` RPC) and JS `parseDts`/`parseDeclarationPackage` output for all 5 `stdlib/gofront/*/*.d.ts`, all 7 top-level `test/unit/fixtures/*.d.ts` (and the 8 nested fixture `.d.ts` files under `test/unit/fixtures/`), and every `.d.ts` source harvested from `test/unit/types/dts-*.test.js`.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `.d.ts` scanner, parser, merger, qualifier, declaration packages, `MarshalParityJSON`, `"parseDts"` RPC + `.d.ts` parity test | `internal/dts/`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` | |
| **Excluded: deferred** | `internal/resolver` (`FileStamp`, `IMPORT_TARGET_RULES`, npm resolution, import binding) | [07b-package-resolver-plan.md](07b-package-resolver-plan.md) | Split so both plans stay crisp and ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parseDts` shape | Returns `{ types: Map, values: Map }` of checker-shaped type objects (`basic`/`func`/`namespace`/`promise`/`slice`/`tuple`, with `_dtsType`, `_scope` [set on every `_dtsType` inside `declare namespace` at `src/dts-parser.js:686-688`, compared by `Identical` at `types.js:1124`], `_dictionary`, `_dts`, `_kinds`, `_bases`, `_valueType`, `_ns`, `_pkg`, `_nullable` across `basic`/`func`/`slice`/`promise`/`tuple`/`namespace`, `_hostFunc`, `_hostAny`, `minArgs`, `alias`). A `declare namespace` is the same object in `types` and `values`; `_bases` point at other declarations | Probe over `stdlib/` & fixtures; `src/dts-parser.js:686-688,1017-1035,1098-1152` |
| Merge & declaration package | `mergeDeclaration(prior, next)` takes/returns `{type, value}`; `mergeDts(parts)` merges in file order; `parseDeclarationPackage(source, name)` (`:1302-1325`) returns `{name, types, values, keys, requires}` (`/// <reference types="gofront/x" />`), qualifying references and marking `_hostAny` in place | `src/dts-parser.js:953-1097,1138-1147,1156-1325` |
| Scanner | `DtsParser` is a character scanner (`eof`/`ch`/`skip`/`matchKw`, `@dictionary` comment tracking), not a token lexer | `src/dts-parser.js:116-298` |
| Exact line boundaries | `_parseTupleElement`/`_parseTupleType`: `:299-341`; `parseBody`: `:527-533`; `_skipEnumBody`: `:535-548`; `_readStringLit`: `:815-825`; `newNamespace`/`isPackageNs`: `:953-966`; `funcType`/`nullableUnion`: `:1098-1134`; `linkBases`: `:1138-1146`; `parseDts`: `:1149-1152`; `parseDeclarationPackage`: `:1302-1325` | Direct grep on `src/dts-parser.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package dts

// Result is parseDts's { types, values }: ordered (source order), lookup by name.
type Result struct {
	Types  *jscompat.OrderedMap[string, types.Type]
	Values *jscompat.OrderedMap[string, types.Type] // a namespace is the same pointer in both
}

type Entry struct { Type, Value types.Type } // mergeDeclaration's { type, value }

type DeclarationPackage struct {
	Name     string
	Types    *jscompat.OrderedMap[string, types.Type]
	Values   *jscompat.OrderedMap[string, types.Type]
	Keys     *jscompat.OrderedMap[string, string] // name → "gofront/<pkg>.<name>"
	Requires []string                             // from /// <reference types="gofront/x" />
}

func ParseDts(source string) (*Result, error)
func MergeDts(parts []*Result) *Result
func MergeDeclaration(prior, next Entry) Entry
func ParseDeclarationPackage(source, name string) (*DeclarationPackage, error)

// Deterministic parity JSON: each namespace serialized once by path id (incl. _scope / Scope);
// repeats and _bases as {"$ref": id}. test/unit/go-frontend-parity.js mirrors it for JS.
func MarshalParityJSON(v any) ([]byte, error) // *Result or *DeclarationPackage
```
- Temporary `internal/dts/stubs.go` stubs `parseParams` (removed in Task 4) and `parseBody` (removed in Task 9, when `stubs.go` is deleted) so every task compiles and passes tests with zero forward-dependency breaks.
- In-place rewrites (`linkBases`, `qualifyReferences`, `markHostAny`) run only on types built by the same call, before return; nothing returned is mutated afterwards.
- Daemon RPC (`internal/daemon/handlers.go`): `"parseDts"`: params `{"source": string, "pkgName": string}` → `pkgName == ""` → `{"result": <dts.MarshalParityJSON(*Result)>}`, else `{"package": <dts.MarshalParityJSON(*DeclarationPackage)>}`; parse failure → `RPCError{Kind: "CompileError", Message: err.Error()}`.

### 2. Invariants & Safety Bounds
- Layer 2 (`internal/dts` → `internal/types`, `internal/types/stdlib`, `internal/jscompat` layer 8).
- All returned lists are source-ordered or sorted; Go maps are lookup-only (`01-prep/04` *Deterministic output*).

---

## Implementation Tasks

- [ ] Task 1: `TS_PRIMITIVES`/modifier tables, `declaredAny`, char helpers, comment skipping with `@dictionary` tracking, `skip`/`peek`/`matchKw`/`readIdent`/`consume`, `_readStringLit` (`src/dts-parser.js:63-219,815-825`, ~115 code LOC) + `stubs.go` (`parseParams`, `parseBody`)
  - Files: `internal/dts/scanner.go`, `internal/dts/stubs.go`
  - Test: `internal/dts/scanner_test.go` (whole-word `matchKw`, nested comments, `_followsDictMark` with whitespace-only gap, `_readStringLit`)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 2: `skipStringLit`, `skipGenerics`, `skipBlock`, bracket-depth tracking, `skipTypeExpr` (`:220-298`, ~69 code LOC) + `funcType` & `nullableUnion` (`:1098-1134`, ~30 code LOC)
  - Files: `internal/dts/skip.go`, `internal/dts/funcs_util.go`
  - Test: `internal/dts/scanner_test.go` (nested generics/blocks/strings, stop sets, `nullableUnion`/`funcType` marks)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 3: `parseType`, `_parseTypeNoUnion`, paren/template/numeric/named/`Promise<T>`/base types (`:342-484`, ~115 code LOC; calls stubbed `parseParams`)
  - Files: `internal/dts/types.go`
  - Test: `internal/dts/types_test.go` (primitives incl. integer names, unions `(T | null)[]` → `Nullable`, `Promise<T>`, arrays, generics, literal types, `inReturn`)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 4: `parseParams` (`:485-526`, ~25 code LOC) + `_parseTupleElement`/`_parseTupleType` (`:299-341`, ~36 code LOC); remove `parseParams` stub
  - Files: `internal/dts/funcs.go`, `internal/dts/stubs.go`
  - Test: `internal/dts/types_test.go` (optional/rest params, `void`/tuple returns, `[a: T, b?: U]` tuples, `any`-reference nullable marking)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 5: `newNamespace`, `isPackageNs`, `declareInNamespace`, `mergeNamespaces`, `pickMarks`, `withNamespaceMembers`, `MergeDeclaration`, `MergeDts`, `linkBases` (`:953-1097,1138-1147`, ~105 code LOC)
  - Files: `internal/dts/merge.go`
  - Test: `internal/dts/merge_test.go` (interface/type/function/class/const + namespace in both orders, two namespaces, cross-file merge, inputs not mutated)
  - Done when: `go test -v ./internal/dts -run Merge` passes
- [ ] Task 6: `rewriteReferences`, `qualifyNamespaceReferences`, `tagPackage`, `qualifyReferences`, `referencedPackages`, `markHostAny` (`:1156-1301`, ~111 code LOC)
  - Files: `internal/dts/qualify.go`
  - Test: `internal/dts/qualify_test.go` (reference qualification, namespace rewrites, `requires`, `_hostAny` marking)
  - Done when: `go test -v ./internal/dts -run Qualify` passes
- [ ] Task 7: modifiers, `_skipEnumBody`, func/new-sig/type decls (`:535-623`, ~74 code LOC)
  - Files: `internal/dts/decls.go`
  - Test: `internal/dts/parser_test.go` (enum skip, modifiers, func/new-sig/type decls)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 8: heritage/`extends`, class (`@dictionary`), namespace (`Scope`), var decls (`:624-715`, ~71 code LOC; uses stubbed `parseBody`)
  - Files: `internal/dts/decls_class.go`
  - Test: `internal/dts/parser_test.go` (class/namespace headers, `Scope`, `@dictionary` flag)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 9: `parseBody`, `_declareMember`, `_parseMember`, `_parseMemberDefault` (`:527-533,716-828` minus `_readStringLit` at `:815-825`, ~95 code LOC); delete `internal/dts/stubs.go`
  - Files: `internal/dts/members.go`, `internal/dts/stubs.go` (deleted)
  - Test: `internal/dts/parser_test.go` (all cases from `test/unit/types/dts-{extends,namespaces,dictionary,optional,keyword-members}.test.js` incl. `Scope` inside `declare namespace`)
  - Done when: `go test -v ./internal/dts -run Parser` passes and `test ! -e internal/dts/stubs.go`
- [ ] Task 10: `ParseDts`, `declare module` wrapper, `parse`, `_declareTop`, `_parseTopLevelDecl` (`:829-952,1149-1152`, ~107 code LOC)
  - Files: `internal/dts/parse.go`
  - Test: `internal/dts/parse_test.go` (all 7 top-level `test/unit/fixtures/*.d.ts` parse cleanly)
  - Done when: `go test -race -v ./internal/dts` passes
- [ ] Task 11: `ParseDeclarationPackage` (`:1302-1325`, ~22 code LOC) + `MarshalParityJSON` with namespace path-id `$ref` cycle tracking & `Scope` (~110 Go LOC)
  - Files: `internal/dts/package.go`, `internal/dts/json.go`
  - Test: `internal/dts/package_test.go` (all 5 `stdlib/gofront/*/*.d.ts`: keys, `requires`, qualified `ns.T`, `Scope`, enum type/value identity kept after marking; `-count=5` byte-identical JSON)
  - Done when: `go test -race -count=5 ./internal/dts` passes
- [ ] Task 12: `"parseDts"` daemon RPC + `dtsToParityJSON` (incl. `_scope`)
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`
  - Test: `internal/daemon/handlers_test.go` (both `parseDts` and `parseDeclarationPackage` RPC paths, error handling)
  - Done when: `go test -race -count=5 ./internal/daemon/...` passes
- [ ] Task 13: `.d.ts` parity test suite
  - Files: `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (5 stdlib + all 7 top-level `test/unit/fixtures/*.d.ts` + 8 nested fixture `.d.ts` files, sources harvested from `test/unit/types/dts-*.test.js`; both `parseDts` and `parseDeclarationPackage` paths)
  - Done when: zero unallowlisted `.d.ts` diffs, `go test -race -count=5 ./internal/dts/... ./internal/daemon/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
