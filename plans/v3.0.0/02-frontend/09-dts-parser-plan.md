# .d.ts Parser & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types` with `.d.ts` marks) and [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md) (`internal/parser` + `go-frontend-parity.js`). Split from the original `07-dts-parser-and-resolver-plan.md` so every task is ≤140 JS code LOC for `Qwen4 A3B` with zero forward-dependency compile breaks. Prerequisite for [10-package-resolver-plan.md](10-package-resolver-plan.md) and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). Re-audited 2026-12-27 on `8548a7f9` (`src/dts-parser.js` unchanged at 1,325L since `383e69e2`). **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/dts` (character scanner, skip helpers, type expressions, declarations, declaration/namespace merging, qualification, declaration packages, deterministic parity JSON) and prove zero unallowlisted diffs against JS `parseDts`/`parseDeclarationPackage` via the `"parseDts"` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/dts/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output, and `internal/dts/stubs.go` no longer exists.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`parseDts` RPC) and JS `parseDts`/`parseDeclarationPackage` output for all 5 `stdlib/gofront/*/*.d.ts`, all 4 `example/*/src/*.d.ts`, all 7 top-level `test/unit/fixtures/*.d.ts` (and the 8 nested fixture `.d.ts` files under `test/unit/fixtures/`), and every `.d.ts` source harvested from `test/unit/types/dts-*.test.js` and `test/unit/compiler/lexer-parser.test.js` — with a per-suite harvested-input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `.d.ts` scanner, parser, merger, qualifier, declaration packages, `MarshalParityJSON`, `"parseDts"` RPC + `.d.ts` parity test | `internal/dts/`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` | |
| **Excluded: deferred** | `internal/resolver` (`FileStamp`, `IMPORT_TARGET_RULES`, npm resolution, import binding) | [10-package-resolver-plan.md](10-package-resolver-plan.md) | Split so both plans stay crisp and ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (`src/dts-parser.js` unchanged at 1,325L since `383e69e2`, tag `2.3.0`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parseDts` shape & shared identity | Returns `{ types: Map, values: Map }` of checker-shaped type objects (`basic`/`func`/`namespace`/`promise`/`slice`/`tuple`, with `_dtsType`, `_scope` [set on every `_dtsType` inside `declare namespace` at `src/dts-parser.js:686-688`, compared by `Identical` at `src/typechecker/types.js:1124`], `_dictionary`, `_dts`, `_kinds`, `_bases`, `_valueType`, `_ns`, `_pkg`, `_nullable` across `basic`/`func`/`slice`/`promise`/`tuple`/`namespace`, `_hostFunc`, `_hostAny`, `minArgs` [0 is valid and occurs 215× across the 24 `.d.ts` files → Go `Func.HasMinArgs`], `variadic`, `alias`). Not only `declare namespace`, also top-level `class` shares the exact same `namespace` (`_dtsType: true`) object in `types` and `values` (155× in `stdlib/`), and `enum` shares the same `declaredAny()` (`{ kind: "basic", name: "any" }`, distinct from `ANY`) in both. `_bases` point at other declarations (255 forward references across the 24 `.d.ts` files). `interface`/`class` (`_dtsType: true`) has no `types` or `_kinds` (`nil` in Go), whereas `newNamespace` initializes non-nil `types`/`_kinds` (checked by `qualifyNamespaceReferences` via `m?._kinds`) | Corpus probe over all 24 `.d.ts` files; `src/dts-parser.js:99,667,686-688,907,921,953-961,1098-1152,1244,1255` |
| Merge & declaration package | `mergeDeclaration(prior, next)` takes/returns `{type, value}`; `mergeDts(parts)` deduplicates pointer-identical parts in first-seen order and merges in file order; `parseDeclarationPackage(source, name)` (`:1302-1325`) returns `{name, types, values, keys, requires}` (`/// <reference types="gofront/x" />`), tagging `_pkg` on `types`, qualifying references, and marking `_hostAny` in place while preserving `types`/`values` pointer identity for `enum`s | `src/dts-parser.js:953-1097,1138-1147,1156-1325` |
| Scanner, comments & RE2 | `DtsParser` is a character scanner (`eof`/`ch`/`skip`/`matchKw`, `@dictionary` comment tracking), not a token lexer; imports only `src/typechecker/types.js` (zero stdlib table imports). Block comments are **non-nested** (`/* /* */` ends at the first `*/`, `:141-148`). All 5 regexes in `src/dts-parser.js` (incl. `referencedPackages` at `:1257`) are RE2-safe (no lookarounds, backreferences, or `/y`). `src/dts-parser.js` has zero `throw` statements; malformed/truncated inputs return partial/empty results | `src/dts-parser.js:44-61,116-298,860-874,1255-1260`; regex grep |
| Exact line boundaries & forward refs | `_parseTupleElement`/`_parseTupleType`: `:299-341`; `parseBody`: `:527-533`; `_skipEnumBody`: `:535-548`; `_readStringLit`: `:815-825`; `newNamespace`/`isPackageNs`: `:953-966`; `funcType`/`nullableUnion`: `:1098-1134`; `linkBases`: `:1138-1146`; `parseDts`: `:1149-1152`; `parseDeclarationPackage`: `:1302-1325`. Static call-graph audit across Tasks 1–11 shows exactly 3 forward-referenced methods: `parseParams` (`:412` → Task 4), `_parseTupleType` (`:461` → Task 4), and `parseBody` (`:663,:679` → Task 9) | Direct grep & dependency probe on `src/dts-parser.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package dts

// Result is parseDts's { types, values }: ordered (source order), lookup by name.
type Result struct {
	Types  *jscompat.OrderedMap[string, types.Type]
	Values *jscompat.OrderedMap[string, types.Type] // a namespace, class, or enum is the same pointer in both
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

// Deterministic parity JSON for *Result or *DeclarationPackage.
func MarshalParityJSON(v any) ([]byte, error)
```
- **Temporary `internal/dts/stubs.go`**: stubs all 3 forward-referenced methods so every task compiles and passes tests with zero forward-dependency breaks:
  - `func (p *DtsParser) parseParams() []dtsParam` (removed in Task 4)
  - `func (p *DtsParser) parseTupleType(inReturn bool) types.Type` (removed in Task 4)
  - `func (p *DtsParser) parseBody(ns *types.Namespace) *jscompat.OrderedMap[string, types.Type]` (removed in Task 9, when `stubs.go` is deleted)
- **Parity JSON wire format (`MarshalParityJSON` ↔ JS `dtsToParityJSON`)**:
  - `*Result`: `{"types": [[k, v], ...], "values": [[k, v], ...]}`; `*DeclarationPackage`: `{"name": s, "types": [[k, v], ...], "values": [[k, v], ...], "keys": [[k, v], ...], "requires": [...]}`. Ordered `[k, v]` entry arrays preserve insertion order across JSON round-trips (for `Namespace.Members`/`Namespace.Types`, iterate in `jscompat.ObjectKeysOrder` matching JS `Object.keys`).
  - **Two-pass `$ref` cycle & forward-`_bases` tracking**: Pass 1 traverses `types` then `values` (and within each node: `members`, `types`, `params`, `returns`, `_ns`, `_valueType`, `elem`, tuple `types`, **skipping `_bases`**) and records the first-seen canonical owner path ID of every `*types.Namespace` (`types.<name>`, `values.<name>`, `.members.<k>`, `.types.<k>`, `.params[<i>]`, `.returns[<i>]`, `._ns`, `._valueType`, `.elem`, `[<i>]`). Pass 2 serializes each `*types.Namespace` in full once at its owner path (including `name`, `scope`, `dtsType`, `dictionary`, `pkg`, `nullable`, `extends`, `bases`, `members`, `types`, `kinds`, `valueType` — omitting zero/absent fields to match JS), emitting `{"$ref": id}` for every repeat and every non-nil `_bases[i]` (`null` for `nil` base). `Func` emits `minArgs` iff `HasMinArgs` is true (preserving `minArgs: 0`).
- In-place rewrites (`linkBases`, `qualifyReferences`, `markHostAny`) run only on types built by the same call, before return; nothing returned is mutated afterwards (singleton `types.ANY`/`types.FLOAT64`/etc. are never mutated).
- Daemon RPC (`internal/daemon/handlers.go`): `"parseDts"`: params `{"source": string, "pkgName": string}` → `pkgName == ""` → `{"result": <dts.MarshalParityJSON(*Result)>}`, else `{"package": <dts.MarshalParityJSON(*DeclarationPackage)>}`; invalid JSON params → `RPCError{Kind: "UsageError", Message: err.Error()}`; parse failure → `RPCError{Kind: "CompileError", Message: err.Error()}`.

### 2. Invariants & Safety Bounds
- Layer 2 (`internal/dts` → `internal/types`, `internal/jscompat` at layer 8; never imports `internal/types/stdlib` or `internal/ast`).
- All returned lists and maps are source-ordered (`jscompat.OrderedMap`); Go maps are lookup-only (`01-prep/10` *Deterministic output*).
- `DtsParser` never mutates `internal/types` singletons: `nullableUnion` shallow-copies via `types.CopyType` before setting `Nullable = true`; `markHostAny` allocates a fresh `*types.Basic` with `HostAny = true`; `declaredAny()` returns `&types.Basic{Name: "any"}` (distinct pointer from `types.ANY`).
- `Namespace.Types` and `Namespace.Kinds` are `nil` for `interface`/`class` (`DtsType: true`) and non-nil empty maps for `declare namespace` (`newNamespace`), preserving the `m?._kinds` check in `qualifyNamespaceReferences`.

### 3. Edge Cases & Error Handling
- **EOF & slice-bounds safety**: in JS, `src[pos]` returns `undefined` past EOF and `skipStringLit`/`_parseTemplateLit`/`_readStringLit` can increment `pos` past `src.length`. In Go, `eof()` checks `p.pos >= len(p.src)`, `ch()`/`ch1()` return `0` at EOF, and every increment guards `!p.eof()` so `p.pos` never exceeds `len(p.src)` and truncated/garbage inputs never panic.
- **Non-throwing parser**: matching `src/dts-parser.js` (zero `throw` statements; tested by `test/unit/compiler/lexer-parser.test.js:973-990`), malformed or truncated `.d.ts` input returns partial/empty results with `nil` error rather than failing.
- **`pickMarks` in `mergeNamespaces`**: copy only non-zero mark fields (`DtsType`, `Dictionary`, `Scope`, `Bases`, `ValueType`, `Pkg`, `Nullable`, `BuiltinPath`, `Simd`) from `a` then `b` onto `out` so absent marks on `b` do not overwrite present marks on `a`.
- **Non-ASCII in comments/strings** (e.g. `—` in `test/unit/fixtures/typed_dom.d.ts`): all `.d.ts` syntax delimiters and identifier chars (`[a-zA-Z0-9_$]`) are ASCII (`< 0x80`), so byte-indexed scanning matches JS code-unit scanning identically without UTF-16 conversion.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*).

- [ ] Task 1: `TS_PRIMITIVES`/modifier tables, `declaredAny`, char helpers, comment skipping with `@dictionary` tracking, `skip`/`peek`/`matchKw`/`readIdent`/`consume`, `_readStringLit` (`src/dts-parser.js:63-219,815-825`, 140 code LOC incl. 30-line `TS_PRIMITIVES` table) + `stubs.go` (`parseParams`, `parseTupleType`, `parseBody`)
  - Files: `internal/dts/scanner.go`, `internal/dts/stubs.go`
  - Test: `internal/dts/scanner_test.go` (whole-word `matchKw`, line & non-nested block comments [`/* /* */` ends at first `*/`], `_followsDictMark` with whitespace-only gap, `_readStringLit` incl. unterminated at EOF)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 2: `skipStringLit`, `skipGenerics`, `skipBlock`, bracket-depth tracking, `skipTypeExpr` (`:220-298`, 69 code LOC) + `funcType` (incl. `HasMinArgs` for `minArgs: 0`) & `nullableUnion` (`:1098-1134`, 30 code LOC)
  - Files: `internal/dts/skip.go`, `internal/dts/funcs_util.go`
  - Test: `internal/dts/scanner_test.go` (nested generics/blocks/strings, stop sets, unterminated literals at EOF, `nullableUnion`/`funcType` marks incl. `minArgs: 0` with `HasMinArgs: true` vs omitted `HasMinArgs: false`)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 3: `parseType`, `_parseTypeNoUnion`, paren/template/numeric/named/`Promise<T>`/base types (`:342-484`, 115 code LOC; calls stubbed `parseParams` and `parseTupleType`)
  - Files: `internal/dts/types.go`
  - Test: `internal/dts/types_test.go` (primitives incl. integer names, unions `(T | null)[]` → `Nullable`, `Promise<T>`, arrays, generics, literal types, `inReturn`)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 4: `parseParams` (`:485-526`, 25 code LOC) + `_parseTupleElement`/`_parseTupleType` (`:299-341`, 36 code LOC); remove `parseParams` and `parseTupleType` stubs
  - Files: `internal/dts/funcs.go`, `internal/dts/stubs.go`
  - Test: `internal/dts/types_test.go` (optional/rest params, `void`/tuple returns incl. `(null | [string, number])`, `[a: T, b?: U]` tuples, `any`-reference nullable marking)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 5: `newNamespace`, `isPackageNs`, `declareInNamespace`, `mergeNamespaces`, `pickMarks`, `withNamespaceMembers`, `MergeDeclaration`, `MergeDts`, `linkBases` (`:953-1097,1138-1147`, 105 code LOC)
  - Files: `internal/dts/merge.go`
  - Test: `internal/dts/merge_test.go` (interface/type/function/class/const + namespace in both orders, two namespaces preserving non-zero marks, cross-file merge incl. pointer dedup & single-part fast path, inputs not mutated)
  - Done when: `go test -v ./internal/dts -run Merge` passes
- [ ] Task 6: `tagPackage`, `declarationTypeKey`, `qualifyReferences`, `rewriteReferences`, `qualifyNamespaceReferences`, `referencedPackages`, `markHostAny` (`:1156-1301`, 109 code LOC)
  - Files: `internal/dts/qualify.go`
  - Test: `internal/dts/qualify_test.go` (reference qualification, namespace rewrites distinguishing `Kinds != nil`, `requires`, `_hostAny` marking without mutating `types.ANY`)
  - Done when: `go test -v ./internal/dts -run Qualify` passes
- [ ] Task 7: modifiers, `_skipEnumBody`, func/new-sig/type decls (`:535-623`, 75 code LOC)
  - Files: `internal/dts/decls.go`
  - Test: `internal/dts/parser_test.go` (enum skip, modifiers, func/new-sig/type decls incl. `declaredAny() != types.ANY`)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 8: heritage/`extends`, class (`@dictionary`), namespace (`Scope`), var decls (`:624-715`, 71 code LOC; uses stubbed `parseBody`)
  - Files: `internal/dts/decls_class.go`
  - Test: `internal/dts/parser_test.go` (class/namespace headers, `Scope`, `@dictionary` flag, `Types`/`Kinds` nil on `interface`/`class` vs non-nil on `namespace`)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 9: `parseBody`, `_declareMember`, `_parseMember`, `_parseMemberDefault` (`:527-533,716-814`, 99 code LOC); delete `internal/dts/stubs.go`
  - Files: `internal/dts/members.go`, `internal/dts/stubs.go` (deleted)
  - Test: `internal/dts/parser_test.go` (all cases from `test/unit/types/dts-{extends,namespaces,dictionary,optional,keyword-members}.test.js` incl. `Scope` inside `declare namespace`)
  - Done when: `go test -v ./internal/dts -run Parser` passes and `test ! -e internal/dts/stubs.go`
- [ ] Task 10: `ParseDts`, `declare module` wrapper, `parse`, `_declareTop`, `_parseTopLevelDecl` (`:829-952,1149-1152`, 107 code LOC)
  - Files: `internal/dts/parse.go`
  - Test: `internal/dts/parse_test.go` (all 7 top-level `test/unit/fixtures/*.d.ts` parse cleanly; truncated and garbage inputs return without panic or error; class/namespace/enum pointer identity in `Types` and `Values`)
  - Done when: `go test -race -v ./internal/dts` passes
- [ ] Task 11: `ParseDeclarationPackage` (`:1302-1325`, 22 code LOC) + `MarshalParityJSON` with two-pass namespace path-id `$ref` cycle/forward-`_bases` tracking, `HasMinArgs`, & `Scope` (~110 Go LOC)
  - Files: `internal/dts/package.go`, `internal/dts/json.go`
  - Test: `internal/dts/package_test.go` (all 5 `stdlib/gofront/*/*.d.ts`: keys, `requires`, qualified `ns.T`, `Scope`, `minArgs: 0`, forward `_bases` `$ref`, enum type/value identity kept after marking; `-count=5` byte-identical JSON)
  - Done when: `go test -race -count=5 ./internal/dts` passes
- [ ] Task 12: `"parseDts"` daemon RPC + `dtsToParityJSON` (matching the pinned two-pass `$ref` schema, `minArgs: 0`, and `_scope`)
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`
  - Test: `internal/daemon/handlers_test.go` (both `parseDts` and `parseDeclarationPackage` RPC paths, invalid JSON params → `UsageError`)
  - Done when: `go test -race -count=5 ./internal/daemon/...` passes
- [ ] Task 13: `.d.ts` parity test suite
  - Files: `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (5 `stdlib/gofront/*/*.d.ts` + 4 `example/*/src/*.d.ts` + all 7 top-level `test/unit/fixtures/*.d.ts` + 8 nested fixture `.d.ts` files, plus sources harvested via `DtsParser.prototype.parse` from `test/unit/types/dts-*.test.js` and `test/unit/compiler/lexer-parser.test.js` with per-suite count > 0; both `parseDts` and `parseDeclarationPackage` paths)
  - Done when: zero unallowlisted `.d.ts` diffs, `go test -race -count=5 ./internal/dts/... ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
