# Built-In & Stdlib Type Tables in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types`). Prerequisite for [09-dts-parser-plan.md](09-dts-parser-plan.md), [10-package-resolver-plan.md](10-package-resolver-plan.md), and `03-checker/01` (universe registration). Re-audited 2026-12-27 on `8548a7f9` (JS stdlib tables unchanged since `383e69e2`). Ports `src/typechecker/types.js:53-425` (host/registry tables, incl. 13 new `NATIVES` from `07-runtime-speed-size`) and `src/typechecker/stdlib/` (5 files, 1,542L) into `internal/types/stdlib` as pure ordered data plus the `stdlibTables` daemon RPC parity gate. **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types/stdlib` as pure ordered data and constructors mirroring `src/typechecker/types.js:53-425` and `src/typechecker/stdlib/` (host globals, registry tables, exclusion tables, universe builtins, `gofront/shared`, `gofront/simd`, and web/WebGL/TypedArray definitions), and prove entry-for-entry parity against the JS tables via the `stdlibTables` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/types/stdlib/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` (stdlib tables section) reports zero diffs between the Go `stdlibTables` RPC and the JS tables: `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `NATIVES`, `FMT_PRINT_FUNCS`, the browser/ES/reserved global sets, `JS_BUILTIN_CLASSES`, `EXCLUDED_STDLIB_PACKAGES`/`MEMBERS`, `SHARED_KINDS`, `universeTypeNames()`, `(name, kind, typeStr(type))` of every global `setupGlobals` defines (with a non-null `webGlobalType` stub distinguishing `"var"` vs `"web"`), and the `builtinNamespaces` (`gofront/shared`, `gofront/simd`) returned by `setupGlobals`. Underlying field/method tables of named web/WebGL/TypedArray/shared/simd types are verified by Go unit tests (Tasks 9–13), since `typeStr` prints only the type name.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure ordered built-in/stdlib tables and type constructors + `stdlibTables` daemon RPC, parity test, and `plan-paths.test.js` exemption cleanup | `internal/types/stdlib/{host,registry,excluded,excluded_members,excluded_members_os,excluded_members_misc,excluded_members_unicode,universe,shared,simd,webgl_constants,webgl_methods,web}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: deferred** | Registering globals into checker `Scope` objects (`define`, `defineLazy`, `defineBuiltin`) | `03-checker/01` (`Scope` + universe setup walks `Globals()`/`TypeDefs()` in order) | `internal/types/stdlib` is pure layer-8 data with no checker dependency |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `8548a7f9` (2026-12-27; JS stdlib tables unchanged from v2.3.0 tag `383e69e2`; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Source sizes | `src/typechecker/types.js:53-425` (host/registry tables); `src/typechecker/stdlib/`: `excluded.js` 904L (≈655L member-reason data `:160-814`), `web.js` 367L, `simd.js` 139L, `shared.js` 70L, `index.js` 62L (1,542L total) | `wc -l src/typechecker/stdlib/*.js` |
| Stdlib setup & built-in namespaces | `setupGlobals` (`src/typechecker/stdlib/index.js:24-62`) registers 90 entries (`59` browser globals = 18 `ES_BUILTIN_GLOBALS` via `define` + 41 Web API globals via `defineLazy` when `webGlobalType` is provided, `18` `builtin` via `defineBuiltin`, and `13` `type` web defs via `globals.defineType` in `web.js:317-323,365-366`), and **returns** a `Map` of built-in namespaces (`"gofront/shared"` from `setupSharedGlobals()`, `"gofront/simd"` from `setupSimdGlobals(sharedNs)`). Post-`05-hardening`, `shared` and `simd` are NOT bound in the universe or `types` map — files bind them on import via `_builtinPath` (`src/typechecker/stdlib/{shared,simd}.js`) | Probe of `setupGlobals` (`withWebFn=true`: `{ define: 18, defineLazy: 41, defineBuiltin: 18, defineType: 13 }`, real `Scope`: `{ var: 59, builtin: 18, type: 13 }`); read of `src/typechecker/stdlib/{index,shared,simd,web}.js` |
| Table counts | `BROWSER_GLOBALS` 59, `ES_BUILTIN_GLOBALS` 18 (subset of `BROWSER_GLOBALS`), `JS_RESERVED_GLOBALS` 37, `JS_BUILTIN_CLASSES` 35, `STDLIB_PACKAGES` (`=== WASM_SUPPORTED_STDLIB`) 2, `VALID_TARGETS` 3, `INTRINSICS` **44** (`src/typechecker/types.js:244-316`, incl. `os_write` and `testing_capture_begin`/`testing_capture_end` from `06-hardening-2`), `FMT_PRINT_FUNCS` 13, `NATIVES` **97** (`:337-424`, incl. 13 `07-runtime-speed-size` additions: 9 `strings.builder*` at `:376-385` + 4 `strconv.*` [`Itoa`, `FormatInt`, `FormatUint`, `AppendInt`] at `:389-393`), `EXCLUDED_STDLIB_PACKAGES` 141, `EXCLUDED_STDLIB_MEMBERS` 611, `SHARED_KINDS` 8 | Node probe of `src/typechecker/types.js`, `src/typechecker/stdlib/{excluded,shared}.js` |
| WebGL & SIMD counts | `WEBGL_CONSTANTS_LIST` (`src/typechecker/stdlib/web.js:45-122`) has **76** constants (72 WebGL1 + 4 WebGL2-only); `createWebGLMethods` registers both `PascalCase` and `camelCase` (**144** WebGL1 / **156** WebGL2 method entries from 72 / 78 base methods); `WebGLRenderingContext._excluded` has **16** entries (4 constants + 12 PascalCase/camelCase methods). `simd.F32x4` has 27 methods, `simd.Mask32x4` has 9 methods; `gofront/shared` has 16 members, `gofront/simd` has 11 | Node probe of `src/typechecker/stdlib/{web,simd,shared}.js` |
| `plan-paths.test.js` exemption | `test/unit/compiler/plan-paths.test.js` exempts `test/unit/compiler/go-lexer-parity.test.js` in `02-frontend/03`, `02-frontend/04`, and `02-frontend/05`; Task 15 must delete all three entries when creating the file or `npm test` fails | Read of `test/unit/compiler/plan-paths.test.js:140-156` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types/stdlib`
Pure ordered data plus constructors; nothing registers into a scope (`03-checker/01`'s universe setup walks these slices in order). Every set/map table keeps JS insertion order as an exported slice plus O(1) lookup helpers (`Has*` / lookup `(string, bool)`):
- `host.go` (`src/typechecker/types.js:53-231`): `BROWSER_GLOBALS` (59), `ES_BUILTIN_GLOBALS` (18), `JS_RESERVED_GLOBALS` (37), `JS_BUILTIN_CLASSES` (35), lookup helpers (`IsBrowserGlobal`, `IsESBuiltinGlobal`, `IsJSReservedGlobal`, `IsJSBuiltinClass`), `ShadowsJsGlobal`.
- `registry.go` (`:232-425`): `WASM_SUPPORTED_STDLIB` / `STDLIB_PACKAGES` (2), `VALID_TARGETS` (3), `INTRINSICS` (ordered `[]Intrinsic{Name, Sig}`, 44 entries), `FMT_PRINT_FUNCS` (13), `NATIVES` (97 entries), and lookup helpers (`IsStdlibPackage`, `IsValidTarget`, `IntrinsicSig(name) (string, bool)`, `IsFmtPrintFunc`, `IsNative`).
- `excluded.go`, `excluded_members.go`, `excluded_members_os.go`, `excluded_members_misc.go`, `excluded_members_unicode.go`: `EXCLUDED_STDLIB_PACKAGES` (141) and `EXCLUDED_STDLIB_MEMBERS` (611) as ordered `[]Excluded{Name, Reason}` in JS `Map` insertion order, with `ExcludedStdlibPackage(pkg string) (string, bool)` and `ExcludedStdlibMember(key string) (string, bool)`.
- `universe.go`, `shared.go`, `simd.go`, `webgl_constants.go`, `webgl_methods.go`, `web.go`:
```go
type GlobalKind uint8
const (
	GlobalValue   GlobalKind = iota // JS define ("var")
	GlobalBuiltin                   // JS defineBuiltin ("builtin")
	GlobalWeb                       // JS defineLazy ("web" in stdlibTables; "var" in checker Scope)
	GlobalType                      // JS defineType ("type": 13 web types)
)
type Global struct { Name string; Kind GlobalKind; Type types.Type }
type TypeDef struct { Name string; Type types.Type }
type BuiltinNamespace struct { Path string; NS *types.Namespace }

// Globals and TypeDefs reproduce setupGlobals(globals, types, webGlobalType) registration order:
// browser globals (18 GlobalValue + 41 GlobalWeb), 18 GlobalBuiltin, then 13 GlobalType web defs.
func Globals() []Global
func TypeDefs() []TypeDef
func UniverseTypeNames() []string
// BuiltinNamespaces returns gofront/shared and gofront/simd in insertion order,
// matching the Map returned by setupGlobals (never bound in universe Globals/TypeDefs).
func BuiltinNamespaces() []BuiltinNamespace
func SharedNamespace() *types.Namespace
func SimdNamespace(sharedNs *types.Namespace) *types.Namespace
var SHARED_KINDS []SharedKind // {Name, Elem, Ctor, Bytes, Key}
func SharedInfo(t types.Type) (SharedKind, bool)
```
Each call returns freshly built values for mutable-looking types; package-level tables are never written after `init`.

#### B. Daemon RPC (`internal/daemon/handlers.go`)
Registered inside `RegisterBaseline(s, opts)` (`internal/daemon/handlers.go`):
- `"stdlibTables"`: params `{}` → JSON object with pinned keys:
  - `stdlibPackages`: `[]string`
  - `validTargets`: `[]string`
  - `intrinsics`: `[][2]string` (`[[name, sig], ...]`)
  - `natives`: `[]string`
  - `fmtPrintFuncs`: `[]string`
  - `browserGlobals`, `esBuiltinGlobals`, `jsReservedGlobals`, `jsBuiltinClasses`: `[]string`
  - `excludedStdlibPackages`, `excludedStdlibMembers`: `[][2]string` (`[[name, reason], ...]`)
  - `sharedKinds`: `[[name, {elem, ctor, bytes, key}], ...]` (`elem` via `types.TypeStr`)
  - `typeNames`: `[]string` (`UniverseTypeNames()`)
  - `universe`: `[][3]string` (`[[name, kind, typeStr], ...]`, where `kind` is `"var"` for `GlobalValue`, `"web"` for `GlobalWeb`, `"builtin"` for `GlobalBuiltin`, `"type"` for `GlobalType`; `typeStr` is `types.TypeStr(g.Type)`, which returns `"?"` for `Builtin` matching JS `typeStr`)
  - `builtinNamespaces`: `[[path, {name, builtinPath, simd, kinds: [[name, kind], ...], members: [[name, typeStr], ...]}], ...]` (`simd` is `bool`, `false` for `gofront/shared` and `true` for `gofront/simd`)

`test/unit/compiler/go-lexer-parity.test.js` calls `"stdlibTables"` through `01-prep/06`'s `callGoSync`, builds the same JSON from the JS side (calling `setupGlobals(stub, types, () => ANY)` with a recording stub whose `define`→`"var"`, `defineLazy`→`"web"`, `defineBuiltin`→`"builtin"`, `defineType`→`"type"`), and diffs them. Because `typeStr` prints only the type name for named web/shared/simd types, Go unit tests (Tasks 9–13) own the field/method-table assertions for those types.

### 2. Invariants & Safety Bounds
- Layer 8 (`internal/types/stdlib` → `internal/types`, `internal/jscompat`; allowed same-layer edges in `check-go-layers.js`). `internal/daemon` (layer 1) → `internal/types/stdlib` (layer 8) is a downward import.
- Go maps are lookup-only; every table keeps JS insertion/source order (`01-prep/06` *Deterministic output*).
- Package-level tables are never mutated after `init`; constructor functions (`Globals`, `TypeDefs`, `SharedNamespace`, `SimdNamespace`, `BuiltinNamespaces`) return fresh instances per call.

### 3. Edge Cases & Error Handling
- **Exclusion insertion order (`excluded.js`):** `EXCLUDED_STDLIB_PACKAGES` inserts `REMOVED_PACKAGES` (20 entries) *before* `EXCLUDED_PACKAGE_GROUPS` (`deferred`, `host`, `reflection`, `runtime`), skipping duplicates. `EXCLUDED_STDLIB_MEMBERS` inserts the 26 seed entries (`excluded.js:860-887`, `iter.Pull` … `testing.TB.ArtifactDir`) *before* expanding `EXCLUDED_MEMBER_GROUPS` (`:160-814`); each `(pkg, name)` adds up to three keys in order (`pkg.name`, `pkgIdent(pkg).name` stripping `/v\d+`, and `lastSegment(pkg).name`), skipping keys already present.
- **`SharedInfo` & `simd` returns:** `SharedInfo(t)` unwraps at most one `*types.Named` hop and safely returns `(SharedKind{}, false)` on `nil` or non-shared types (`shared.js:65-69`). In `simd.go`, `StoreF32x4` and `StoreF32x4Slice` have empty `Returns: nil` (matching JS `returns: []`), whereas `web.go` / `webgl_methods.go`'s `fn(...)` helper defaults `Returns` to `[]types.Type{types.VOID}`.
- **Web self-references & WebGL1/2 split:** `ArrayBuffer.slice`, `TypedArray.subarray`, and `TypedArray.slice` return the enclosing `*types.Named` pointer itself; `DataView` and all 9 TypedArrays (`Uint8ClampedArray` uses `types.UINT8`) share the same `arrayBuffer` `*types.Named` pointer for their `"buffer"` field. `createWebGLMethods` registers each method under both `PascalCase` and `camelCase` (`TexImage2D` is variadic with 9 params). `WebGLRenderingContext` sets `IsOpen: true` and `Excluded` (`*jscompat.OrderedSet[string]`) with 16 entries (4 WebGL2-only constants + 12 PascalCase/camelCase WebGL2-only methods); `WebGL2RenderingContext` sets `IsOpen: true` and `Excluded: nil`.
- **`TypeStr` on `Builtin`:** JS `typeStr({ kind: "builtin", name })` falls into `default: return "?"`, so Go `types.TypeStr(&types.Builtin{Name: name})` returns `"?"` too; parity asserts this exact string.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/06` *Go package pattern*). Tasks 1–7 (host/registry/exclusion tables) are data-only: verify verbatim string/`{name, reason}` lists with a read-only Node dump of `src/typechecker/types.js` and `src/typechecker/stdlib/excluded.js` (never hand-transcribing hundreds of rows); Task 15 checks every entry against JS.

- [ ] Task 1: host globals (`types.js:53-231`)
  - Files: `internal/types/stdlib/host.go`
  - Test: `internal/types/stdlib/host_test.go` (set sizes 59/18/37/35 and order, lookup helpers, `ShadowsJsGlobal`); `node scripts/check-go-layers.js` passes with `internal/types/stdlib` at layer 8
  - Done when: `go test -v ./internal/types/stdlib` and `node scripts/check-go-layers.js` pass
- [ ] Task 2: registry (`types.js:232-425`)
  - Files: `internal/types/stdlib/registry.go`
  - Test: `internal/types/stdlib/registry_test.go` (`STDLIB_PACKAGES`, `VALID_TARGETS`, all 44 `INTRINSICS` entries incl. `os_write` and `testing_capture_begin`/`testing_capture_end`, all 97 `NATIVES` incl. the 9 `strings.builder*` and 4 `strconv.*` additions, `FMT_PRINT_FUNCS`, lookup helpers)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 3: package exclusions (`excluded.js:1-150,817-858`)
  - Files: `internal/types/stdlib/excluded.go`
  - Test: `internal/types/stdlib/excluded_test.go` (`REMOVED_PACKAGES` first then group expansion order, total count 141, `ExcludedStdlibPackage` hit/miss)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 4: non-Unicode member exclusions part 1 (`unicode`/`fmt`/`encoding/binary`/`math`/`sync`/`strconv`/`crypto/rand`/`io`/`iter`/`embed`), 26 seed entries, and lookup builder (`excluded.js:152-235,860-904`, ~130L)
  - Files: `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (26 seed entries first incl. `iter.Pull`, 3-key `pkgIdent` expansion e.g. `encoding/binary.Read` + `binary.Read`, trimmed `encoding/binary`/`fmt`/`strconv`/`crypto/rand`/`io`/`embed` members, `ExcludedStdlibMember` hit/miss)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 5: `os` member exclusions (`excluded.js:236-425`, ~190L pure string data; verify verbatim via read-only Node dump of `src/typechecker/stdlib/excluded.js`)
  - Files: `internal/types/stdlib/excluded_members_os.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (trimmed `os` members in JS order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 6: `path/filepath`/`testing`/`sync`/`time` member exclusions (`excluded.js:426-552`, ~126L)
  - Files: `internal/types/stdlib/excluded_members_misc.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (`time.After` stays at seed position, trimmed `path/filepath`/`testing`/`sync`/`time` members, group expansion order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 7: `"Unicode table size"` member exclusions (`excluded.js:553-814`, appended in JS order; verify verbatim via read-only Node dump of `src/typechecker/stdlib/excluded.js`)
  - Files: `internal/types/stdlib/excluded_members_unicode.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (trimmed `unicode` range tables, total count equals 611 matching JS `EXCLUDED_STDLIB_MEMBERS.size`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 8: `Global`/`TypeDef`/`BuiltinNamespace`, `Globals()`/`TypeDefs()`/`UniverseTypeNames()`/`BuiltinNamespaces()` skeleton (browser globals + builtins, `src/typechecker/stdlib/index.js`)
  - Files: `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/universe_test.go` (builtin order `append` … `imag`, 18 ES built-ins `GlobalValue`, 41 other browser globals `GlobalWeb`, `TypeDefs()`/`UniverseTypeNames()` empty until Task 13); `node scripts/check-go-layers.js` passes for `internal/types/stdlib` → `internal/types`
  - Done when: `go test -v ./internal/types/stdlib` and `node scripts/check-go-layers.js` pass
- [ ] Task 9: `gofront/shared` (`SHARED_KINDS`, `SharedInfo`, `SharedNamespace()` returning `*types.Namespace` with `BuiltinPath: "gofront/shared"`)
  - Files: `internal/types/stdlib/shared.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/shared_test.go` (each kind's elem/ctor/bytes/key, `SharedInfo` on `nil`/underlying/one-hop-named/non-shared, `SharedNamespace()` 16 members/kinds/`BuiltinPath`/`Subarray` method, not bound in `Globals()`/`TypeDefs()`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 10: `gofront/simd` (`SimdNamespace(sharedNs)` returning `*types.Namespace` with `BuiltinPath: "gofront/simd"` and `Simd: true`, wired into `BuiltinNamespaces()`)
  - Files: `internal/types/stdlib/simd.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/simd_test.go` (every vector type's methods [27 on `F32x4`, 9 on `Mask32x4`] and all 11 namespace members as `TypeStr`, `StoreF32x4`/`StoreF32x4Slice` empty `Returns`, `LoadF32x4`/`StoreF32x4` reference the `"Float32"` entry from `sharedNs.Members.Get("Float32")` by pointer identity, not bound in `Globals()`/`TypeDefs()`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 11: WebGL constants (`web.js:29-34,45-122`, ~85 code LOC)
  - Files: `internal/types/stdlib/webgl_constants.go`
  - Test: `internal/types/stdlib/webgl_test.go` (all 76 WebGL/WebGL2 constants in order: 72 WebGL1 + 4 WebGL2-only)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 12: WebGL methods and function-type helpers (`web.js:19-27,36-43,192-297`, ~110 code LOC)
  - Files: `internal/types/stdlib/webgl_methods.go`
  - Test: `internal/types/stdlib/webgl_test.go` (144 WebGL1 / 156 WebGL2 PascalCase+camelCase entries, 6 WebGL2-only methods, optional last param as variadic incl. `TexImage2D`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 13: `ArrayBuffer`, `DataView`, TypedArray types, WebGL context types, and universe wiring (`web.js:124-190,299-367`)
  - Files: `internal/types/stdlib/web.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/web_test.go` (`ArrayBuffer`/`DataView`/9 TypedArrays incl. `Uint8ClampedArray` elem `UINT8`, shared `arrayBuffer` pointer, self-referential `slice`/`subarray`, `WebGLRenderingContext` `IsOpen` + 16 `Excluded` entries vs `WebGL2RenderingContext`, `Globals()` has 90 entries ending with the 13 `GlobalType` web defs, `TypeDefs()` and `UniverseTypeNames()` return all 13 in order)
  - Done when: `go test -race -count=5 -v ./internal/types/stdlib` passes
- [ ] Task 14: `stdlibTables` daemon RPC (registered in `RegisterBaseline`)
  - Files: `internal/daemon/handlers.go`
  - Test: `internal/daemon/handlers_test.go` (verifying every pinned JSON key from Approach 1B, table counts, `universe` `"var"`/`"web"`/`"builtin"`/`"type"` kinds, `builtinNamespaces`, determinism `-count=5`)
  - Done when: `go test -race -count=5 ./internal/daemon` passes
- [ ] Task 15: JS parity test (stdlib tables section) and `plan-paths.test.js` exemption cleanup
  - Files: `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/compiler/go-lexer-parity.test.js` from `EXEMPT` for `02-frontend/03`, `02-frontend/04`, and `02-frontend/05`)
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js compiler/plan-paths.test.js` (every table of *Done means* item 2 incl. `builtinNamespaces`, JS side read from `src/typechecker/types.js` and `src/typechecker/stdlib/` with a recording stub scope and non-null `webGlobalType` for `setupGlobals`)
  - Done when: zero table diffs, `plan-paths.test.js` passes, and `node scripts/check-go-layers.js` passes
