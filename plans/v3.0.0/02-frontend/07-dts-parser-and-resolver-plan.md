# .d.ts Parser & Package Resolver in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types` with `.d.ts` marks), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (`internal/types/stdlib`), and [06-go-decls-templ-parser-and-parity-plan.md](06-go-decls-templ-parser-and-parity-plan.md) (`internal/parser` + `go-frontend-parity.js`). Prerequisite for [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md); [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md) owns the package-target scan (`src/compiler.js:1000-1026`). Re-audited 2026-12-25 on `e675f845`. Ports `src/dts-parser.js` (1,325L), `src/resolver.js` (303L), `src/file-stamp.js` (14L), and `src/link/import-errors.js` (163L, ported into `internal/resolver` to avoid a link↔resolver cycle). **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/dts` (character scanner, type expressions, declarations, declaration/namespace merging, declaration packages, `"parseDts"` parity gate) and `internal/resolver` (`FileStamp`, `IMPORT_TARGET_RULES` + `ErrImportTarget`, package/stdlib/npm resolution, declaration cache, and `BindUntypedImports`/`BindDeclarationImports` against a `resolver.Checker` interface).

**Done means:**
- `go test -race -count=5 ./internal/dts/... ./internal/resolver/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`parseDts` RPC) and JS `parseDts`/`parseDeclarationPackage` output for all 5 `stdlib/gofront/*/*.d.ts`, all 7 top-level `test/unit/fixtures/*.d.ts` (and the 8 nested fixture `.d.ts` files under `test/unit/fixtures/`), and every `.d.ts` source harvested from `test/unit/types/dts-*.test.js`.
- `node scripts/check-go-layers.js` and `npm run check` pass (`internal/resolver` → `internal/dts` same-layer edge, acyclic; `internal/resolver` → `internal/parser` downward).

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `.d.ts` parser + merger + declaration packages, `"parseDts"` RPC + parity, `FileStamp`, `IMPORT_TARGET_RULES` + `ErrImportTarget`, package resolver + declaration cache, import binding (`BindUntypedImports`/`BindDeclarationImports`) against `resolver.Checker` | `internal/dts/`, `internal/resolver/`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` | |
| **Excluded: deferred** | Implementing `resolver.Checker` in `internal/checker` | Stage `03-checker` | Checker consumes this plan's output; unit tests here use a fake `Checker` |
| **Excluded: deferred** | Package-target scan and conflicting-`//gofront:target` error (`src/compiler.js:1000-1026`), `checkImportTargets` and the `local-js`/`local-wasm` callers (`src/compiler.js:558-700`), caches/DAG | `04-lowering/02` (`internal/compiler`, `internal/link`) | Lives in `compileDir`/DAG over parsed programs |
| **Excluded: deferred** | Import-path containment for local packages | `import "../../x"` outside the module | JS `resolveGwDir` has none (`src/resolver.js:129-137`); adding it is a behaviour change outside a parity port |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-25; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parseDts` shape | Returns `{ types: Map, values: Map }` of checker-shaped type objects (`basic`/`func`/`namespace`/`promise`/`slice`/`tuple`, with `_dtsType`, `_dictionary`, `_dts`, `_kinds`, `_bases`, `_valueType`, `_ns`, `_pkg`, `_nullable` across `basic`/`func`/`slice`/`promise`/`tuple`, `_hostFunc`, `_hostAny`, `minArgs`, `alias`). A `declare namespace` is the same object in `types` and `values`; `_bases` point at other declarations | Probe over `stdlib/` & fixtures; `src/dts-parser.js:1017-1035,1098-1152` |
| Merge & declaration package | `mergeDeclaration(prior, next)` takes/returns `{type, value}`; `mergeDts(parts)` merges in file order; `parseDeclarationPackage(source, name)` returns `{name, types, values, keys, requires}` (`/// <reference types="gofront/x" />`), qualifying references and marking `_hostAny` in place | `src/dts-parser.js:1017-1097,1156-1325` |
| Scanner | `DtsParser` is a character scanner (`eof`/`ch`/`skip`/`matchKw`, `@dictionary` comment tracking), not a token lexer | `src/dts-parser.js:116-298` |
| Resolver API & checker coupling | Exports `isLocalPath`, `isBuiltinPackage`, `resolveStdlibSource`, `isDeclarationImport`, `declarationStats`, `loadDeclarationPackage`, `declarationsCurrent`, `resolveGwDir` (`.go` or `.templ`), `bindUntypedImports`, `bindDeclarationImports`, `resolveAll`, `errAtImport`/`errImportTarget`/`importNode`, and re-exports `dotImportMessage` (`src/resolver.js:44`). `atImport`/`errAtImport`/`errImportTarget`/`bind*` call methods on `checker` (encapsulated via `resolver.Checker` interface). Uses `STDLIB_PACKAGES` and `EXCLUDED_STDLIB_PACKAGES` from `internal/types/stdlib` | `src/resolver.js:32-44,47-303`, `src/link/import-errors.js:18-30,147-163` |
| Rule table | 9 kinds (`js-file`, `npm-typed`, `npm-untyped`, `stdlib-js-only`, `stdlib-unsupported`, `shared-both`, `web-js-only`, `local-js`, `local-wasm`) with literal or function `message`/`hint`/`item`, `defer`, and `gom` per-path wording override | `src/link/import-errors.js:42-136` |
| Declaration cache & stamps | Process-wide cache keyed by file + `FileStamp` (`${mtimeMs}:${ctimeMs}:${size}` or `"missing"`), with `StampInfo(fi)` for embedded `stdlibfs.Loader.Stat`. `resolveAll` skips `js:`, local, excluded, builtin, `gofront/`, Go-source stdlib; npm lookup `types`/`typings` → `index.d.ts` → `@types/<scope__pkg>/index.d.ts`; unresolved/failed → untyped `null` + warning | `src/resolver.js:47-177,268-303`, `src/file-stamp.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/dts`
Output mirrors the JS shape the checker reads — no separate declaration model.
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

// Deterministic parity JSON: each namespace serialized once by path id; repeats
// and _bases as {"$ref": id}. test/unit/go-frontend-parity.js mirrors it for JS.
func MarshalParityJSON(v any) ([]byte, error) // *Result or *DeclarationPackage
```
- In-place rewrites (`linkBases`, `qualifyReferences`, `markHostAny`) run only on types built by the same call, before return; nothing returned is mutated afterwards (cache safety).

#### B. `internal/resolver`
```go
package resolver

type FileStamp struct {
	Size    int64
	MtimeNs int64
	CtimeNs int64 // build-tagged helper; falls back to MtimeNs where the OS has no change time
}
func Stamp(path string) (FileStamp, bool)        // disk; false = "missing"
func StampInfo(fi fs.FileInfo) FileStamp         // for stdlibfs.Loader.Stat (embedded: zero times)
type StampSet struct{ /* mutex-guarded, insertion-ordered file → FileStamp */ }
func (s *StampSet) Current(r *Resolver) bool     // declarationsCurrent

// Checker is what import diagnostics and binding need from the type checker.
// internal/checker implements it (Stage `03-checker`); tests use a fake.
type Checker interface {
	Target() string
	AtFile(p *ast.Program, fn func()) // atImport: diagnostics name p's file, then restore
	Err(msg string, at token.Pos, hint string)
	RecordBlocker(blocker, item string)
	DefineUntypedImport(name string, p *ast.Program, at token.Pos, pkg ImportedPkg)
	SetDeclarationLoader(load func(name string) *dts.DeclarationPackage)
	BindDeclarationImport(pkg, bound string, p *ast.Program) // bindDeclarationPackage(useDeclarationPackage(pkg), bound, file)
	TrackImport(bound string, p *ast.Program, at token.Pos, pkg ImportedPkg)
}
type ImportedPkg struct{ Name, Path string }

type RuleCtx struct{ Path, PkgName, DepName, Target string }
type ImportTargetRule struct {
	Kind    string
	Targets []string
	Blocker string                   // "" records none
	Item    func(RuleCtx) string     // nil → spec path
	Message func(RuleCtx) string
	Hint    func(RuleCtx) string     // nil → no hint
	Defer   bool
	Wording map[string]RuleWording   // per-path override (gom); lookup only
}
type RuleWording struct{ Blocker, Message, Hint string }
var ImportTargetRules []ImportTargetRule // ordered as src/link/import-errors.js:42-136
func ImportNode(spec *ast.ImportSpec) token.Pos // PathPos, else Pos, col default 1
func ErrAtImport(c Checker, p *ast.Program, spec *ast.ImportSpec, msg, hint string)
func ErrImportTarget(c Checker, p *ast.Program, spec *ast.ImportSpec, kind string, ctx RuleCtx) bool
func DotImportMessage(path string) string // delegates to types.DotImportMessage (src/resolver.js:44)

type Resolver struct { // long-lived (one per daemon); declaration cache keyed by file + FileStamp
	Stdlib *stdlibfs.Loader
}
func New(stdlib *stdlibfs.Loader) *Resolver
func (r *Resolver) Parsed() int // declarationStats.parsed
func IsLocalPath(importPath string) bool
func IsBuiltinPackage(importPath string) bool
func IsDeclarationImport(importPath string) bool
func (r *Resolver) ResolveStdlibSource(importPath string) (string, bool)
func (r *Resolver) ResolveLocalDir(importPath, fromFile string) (string, bool) // resolveGwDir: .go or .templ
func (r *Resolver) LoadDeclarationPackage(name string, stamps *StampSet) *dts.DeclarationPackage
type ResolvedImport struct {
	Path    string
	Typed   bool // false = JS null entry (bound as untyped `any`)
	DtsPath string
	Result  *dts.Result
}
func (r *Resolver) ResolveAll(specs []*ast.ImportSpec, fromFile string) (imports []ResolvedImport, warnings []string)
func BindUntypedImports(progs []*ast.Program, resolved []ResolvedImport, c Checker)
func (r *Resolver) BindDeclarationImports(progs []*ast.Program, c Checker, target string, stamps *StampSet) []string // files read, sorted
```

#### C. Daemon RPC (`internal/daemon/handlers.go`)
- `"parseDts"`: params `{"source": string, "pkgName": string}` → `pkgName == ""` → `{"result": <dts.MarshalParityJSON(*Result)>}`, else `{"package": <dts.MarshalParityJSON(*DeclarationPackage)>}`; parse failure → `RPCError{Kind: "CompileError", …}`.

### 2. Invariants & Safety Bounds
- Layers: `internal/dts` and `internal/resolver` at layer 2 (`internal/resolver` → `internal/dts` allowed same-layer edge, acyclic; `internal/resolver` → `internal/parser` layer 6; both → `internal/types`, `internal/types/stdlib`, `internal/jscompat`, `internal/stdlibfs`, `internal/ast`, `internal/token` layer 8). `internal/resolver` never imports `internal/checker`.
- Import specifiers are classified verbatim (`IsLocalPath`); only `fromFile`/disk joins use `filepath` (Windows-safe).
- All returned lists (merged `.d.ts` entries, resolved imports, declaration files) are source-ordered or sorted; Go maps are lookup-only (`01-prep/04` *Deterministic output*).
- `Resolver` is safe for concurrent use (`-race`): the declaration cache and `StampSet` are mutex-guarded; a cache hit returns the identical `*DeclarationPackage` (JS `declarationStats` semantics).

### 3. Edge Cases & Error Handling
- `.d.ts` merging handles `interface`+`namespace`, `type`+`namespace`, `function`+`namespace`, class+namespace, cross-file namespace merges, and parenthesized `(T | null)[]` union arrays; `@dictionary` classes; `/// <reference>` `requires` recursion without cycles.
- `ResolveAll` failures never abort: unresolved or unparsable typings yield an untyped entry plus the exact JS warning text.
- `.\x`, `C:/x` specifiers are non-local exactly as in JS; Windows-separated `fromFile` resolves via `filepath`.

---

## Implementation Tasks

- [ ] Task 1: `TS_PRIMITIVES`/modifier tables, `declaredAny`, char helpers, comment skipping with `@dictionary` tracking, `skip`/`peek`/`matchKw`/`readIdent`/`consume` (`dts-parser.js:1-219`)
  - Files: `internal/dts/scanner.go`
  - Test: `internal/dts/scanner_test.go` (whole-word `matchKw`, nested comments, `_followsDictMark` with whitespace-only gap)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 2: `skipStringLit`, `skipGenerics`, `skipBlock`, bracket-depth tracking, `skipTypeExpr`, tuple elements/types (`dts-parser.js:220-341`)
  - Files: `internal/dts/skip.go`
  - Test: `internal/dts/scanner_test.go` (nested generics/blocks/strings, `[a: T, b?: U]` tuples, stop sets)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 3: `parseType`, `_parseTypeNoUnion`, paren/template/numeric/named/`Promise<T>`/base types (`dts-parser.js:342-484`, ~151)
  - Files: `internal/dts/types.go`
  - Test: `internal/dts/types_test.go` (primitives incl. integer names, unions `(T | null)[]` → `Nullable`, `Promise<T>`, arrays, generics, literal types, `inReturn`)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 4: `parseParams` + `funcType` (`HostFunc`, `MinArgs`, variadic) + `nullableUnion` (`dts-parser.js:485-526,1098-1137`, ~68)
  - Files: `internal/dts/funcs.go`
  - Test: `internal/dts/types_test.go` (optional/rest params, `void`/tuple returns, `any`-reference nullable marking)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 5: `parseBody`, enum skip, modifiers, func/new-sig/type decls, heritage/`extends`, class (`@dictionary`), namespace, var decls (`dts-parser.js:527-715`, ~155)
  - Files: `internal/dts/decls.go`
  - Test: `internal/dts/parser_test.go` (cases from `test/unit/types/dts-{extends,namespaces,dictionary}.test.js` sources)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 6: `_declareMember`, `_parseMember`, `_parseMemberDefault`, `_readStringLit` (`dts-parser.js:716-828`)
  - Files: `internal/dts/members.go`
  - Test: `internal/dts/parser_test.go` (cases from `dts-{optional,keyword-members}.test.js`: optional members, keyword-named members, quoted names, getters)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 7: `declare module` wrapper, `parse`, `_declareTop`, `_parseTopLevelDecl`, namespace helpers `newNamespace`/`declareInNamespace` (`dts-parser.js:829-991`)
  - Files: `internal/dts/parse.go`
  - Test: `internal/dts/parser_test.go` (`declare function|var|const|class|interface|type|enum`, nested namespaces, `export` forms; all 7 `test/unit/fixtures/*.d.ts` parse)
  - Done when: `go test -race -v ./internal/dts` passes
- [ ] Task 8: `mergeNamespaces`, `MergeDts`, `pickMarks`, `withNamespaceMembers`, `MergeDeclaration`, `linkBases`, `ParseDts` (`dts-parser.js:992-1097,1138-1152`, ~110)
  - Files: `internal/dts/merge.go`
  - Test: `internal/dts/merge_test.go` (interface/type/function/class/const + namespace in both orders, two namespaces, cross-file merge, inputs not mutated)
  - Done when: `go test -v ./internal/dts -run Merge` passes
- [ ] Task 9: `ParseDeclarationPackage` — `tagPackage`, keys, `qualifyReferences`/`rewriteReferences`/`qualifyNamespaceReferences`, `referencedPackages`, `markHostAny` (`dts-parser.js:1156-1325`, ~131) + `MarshalParityJSON`
  - Files: `internal/dts/package.go`, `internal/dts/json.go`
  - Test: `internal/dts/package_test.go` (all 5 `stdlib/gofront/*/*.d.ts`: keys, `requires`, qualified `ns.T`, enum type/value identity kept after marking; `-count=5` byte-identical JSON)
  - Done when: `go test -race -count=5 ./internal/dts` passes
- [ ] Task 10: `"parseDts"` RPC + `dtsToParityJSON` and the `.d.ts` section of the parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (5 stdlib + all 7 top-level `test/unit/fixtures/*.d.ts` + 8 nested fixture `.d.ts` files, sources harvested from `test/unit/types/dts-*.test.js`; both `parseDts` and `parseDeclarationPackage` paths)
  - Done when: zero unallowlisted `.d.ts` diffs
- [ ] Task 11: `stamp.go` (`Stamp`, `StampInfo`, build-tagged ctime, `StampSet`; `file-stamp.js`) + `import_errors.go` (`ImportTargetRules`, `ImportNode`, `ErrAtImport`, `ErrImportTarget`, `DotImportMessage`, `Checker` interface; `import-errors.js`, ~131)
  - Files: `internal/resolver/stamp.go`, `internal/resolver/import_errors.go`, `internal/resolver/checker.go`
  - Test: `internal/resolver/import_errors_test.go` (fake `Checker`: every rule kind × `js`/`wasm`/`both`, `defer` row, `gom` wording override with no hint, `item` from `depName`, exact message texts, `ImportNode` fallback to `Pos` and col 1, `AtFile` restore, `DotImportMessage`); `internal/resolver/stamp_test.go` (missing file, same-size rewrite changes stamp)
  - Done when: `go test -v ./internal/resolver -run 'Stamp|ImportErrors'` passes
- [ ] Task 12: `resolver.go` — `IsLocalPath`, `IsBuiltinPackage`, `ResolveStdlibSource` (`^[a-z0-9]+(/[a-z0-9]+)*$` + `.go` present, via `stdlibfs.Loader`), `IsDeclarationImport`, declaration-file lookup, `LoadDeclarationPackage` cache + `Parsed`, `StampSet.Current`, `ResolveLocalDir` (`resolver.js:47-138`, ~86)
  - Files: `internal/resolver/resolver.go`
  - Test: `internal/resolver/resolver_test.go` (`.`/`..`/`./x`/`../x` local, `.\x`/`C:/x` non-local; embedded vs `rootOverride` stdlib; `.templ`-only dir resolves; cache hit keeps `Parsed()` and pointer, rewrite invalidates; `Current` false after edit)
  - Done when: `go test -race -v ./internal/resolver` passes
- [ ] Task 13: npm typings — `findNodeModules`, `resolveImport` (`types`/`typings`, `index.d.ts`, `@types/scope__pkg`), `ResolveAll` with skip order, untyped entries and exact warnings (`resolver.js:18-28,140-177,268-303`, ~66)
  - Files: `internal/resolver/npm.go`
  - Test: `internal/resolver/npm_test.go` (temp `node_modules` trees: each lookup step, scoped `@types`, missing types → untyped + `cannot find types for 'x', treating as any`, unparsable → `failed to parse`, skipped `js:`/local/builtin/`gofront/`/stdlib paths, first-seen order, Windows-separated `fromFile`)
  - Done when: `go test -race -v ./internal/resolver -run NPM` passes
- [ ] Task 14: `bind.go` — `untypedImportName`, `BindUntypedImports`, `declarationFiles` (`requires` recursion), `BindDeclarationImports` (`resolver.js:179-266`, ~61)
  - Files: `internal/resolver/bind.go`
  - Test: `internal/resolver/bind_test.go` (fake `Checker`: untyped name from alias/last element/`_` prefix for digits, `_`/`.` skipped; `unsupported package`, `web-js-only` on non-js target, `cannot dot-import`, `_` binds nothing, alias binding + `TrackImport`, recorded stamps and returned files incl. required packages)
  - Done when: `go test -race -count=5 ./internal/resolver` and `node scripts/check-go-layers.js` pass
