# Built-In & Stdlib Type Tables in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types`). Prerequisite for [07a-dts-parser-plan.md](07a-dts-parser-plan.md), [07b-package-resolver-plan.md](07b-package-resolver-plan.md), and `03-checker/01` (universe registration). Re-audited 2026-12-26 on `383e69e2`. Ports `src/typechecker/types.js:53-425` (host/registry tables, incl. 13 new `NATIVES` from `07-runtime-speed-size`) and `src/typechecker/stdlib/` (5 files, 1,542L) into `internal/types/stdlib` as pure ordered data plus the `stdlibTables` daemon RPC parity gate. **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types/stdlib` as pure ordered data and constructors mirroring `src/typechecker/types.js:53-425` and `src/typechecker/stdlib/` (host globals, registry tables, exclusion tables, universe builtins, `gofront/shared`, `gofront/simd`, and web/WebGL/TypedArray definitions), and prove entry-for-entry parity against the JS tables via the `stdlibTables` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/types/stdlib/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` (stdlib tables section) reports zero diffs between the Go `stdlibTables` RPC and the JS tables: `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `NATIVES`, `FMT_PRINT_FUNCS`, the browser/ES/reserved global sets, `JS_BUILTIN_CLASSES`, `EXCLUDED_STDLIB_PACKAGES`/`MEMBERS`, `SHARED_KINDS`, `universeTypeNames()`, `(name, kind, typeStr(type))` of every global `setupGlobals` defines, and the `builtinNamespaces` (`gofront/shared`, `gofront/simd`) returned by `setupGlobals`. Underlying field/method tables of named web/WebGL/TypedArray/shared/simd types are verified by Go unit tests (Tasks 9–13), since `typeStr` prints only the type name.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure ordered built-in/stdlib tables and type constructors + `stdlibTables` daemon RPC, parity test, and `plan-paths.test.js` exemption cleanup | `internal/types/stdlib/{host,registry,excluded,excluded_members,excluded_members_os,excluded_members_misc,excluded_members_unicode,universe,shared,simd,webgl_constants,webgl_methods,web}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: deferred** | Registering globals into checker `Scope` objects (`define`, `defineLazy`, `defineBuiltin`) | `03-checker/01` (`Scope` + universe setup walks `Globals()`/`TypeDefs()` in order) | `internal/types/stdlib` is pure layer-8 data with no checker dependency |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Source sizes | `src/typechecker/types.js:53-425` (host/registry tables); `src/typechecker/stdlib/`: `excluded.js` 904L (≈650L member-reason data `:160-816`), `web.js` 367L, `simd.js` 139L, `shared.js` 70L, `index.js` 62L (1,542L total) | `wc -l src/typechecker/stdlib/*.js` |
| Stdlib setup & built-in namespaces | `setupGlobals` (`src/typechecker/stdlib/index.js:24-62`) registers 90 entries (`59` `var` [18 `ES_BUILTIN_GLOBALS` + 41 web globals], `18` `builtin`, and `13` `type` web defs via `globals.defineType` in `web.js:317-323,365-366`), and **returns** a `Map` of built-in namespaces (`"gofront/shared"` from `setupSharedGlobals()`, `"gofront/simd"` from `setupSimdGlobals(sharedNs)`). Post-`05-hardening`, `shared` and `simd` are NOT bound in the universe or `types` map — files bind them on import via `_builtinPath` (`src/typechecker/stdlib/{shared,simd}.js`) | Probe of `setupGlobals` (`{ var: 59, builtin: 18, type: 13 }`); read of `src/typechecker/stdlib/{index,shared,simd,web}.js` |
| Table counts | `INTRINSICS` has **44** entries (`src/typechecker/types.js:244-316`, incl. `os_write` and `testing_capture_begin`/`testing_capture_end` from `06-hardening-2`), `NATIVES` **97** (`:337-424`, incl. 13 `07-runtime-speed-size` additions at `:376-394`: 9 `strings.builder*` + 4 `strconv.*` [`Itoa`, `FormatInt`, `FormatUint`, `AppendInt`]), `STDLIB_PACKAGES` 2, `EXCLUDED_STDLIB_PACKAGES` 141, `EXCLUDED_STDLIB_MEMBERS` 611 | Node probe of `src/typechecker/types.js` and `src/typechecker/stdlib/excluded.js` |
| `plan-paths.test.js` exemption | `test/unit/compiler/plan-paths.test.js` exempts `test/unit/compiler/go-lexer-parity.test.js` in `02-frontend/03`, `02-frontend/04a`, and `02-frontend/04b`; Task 15 must delete all three entries when creating the file or `npm test` fails | Read of `test/unit/compiler/plan-paths.test.js:157-167` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types/stdlib`
Pure ordered data plus constructors; nothing registers into a scope (`03-checker/01`'s universe setup walks these slices in order).
- `host.go` (`src/typechecker/types.js:53-231`): `BROWSER_GLOBALS`, `ES_BUILTIN_GLOBALS`, `JS_RESERVED_GLOBALS`, `ShadowsJsGlobal`, `JS_BUILTIN_CLASSES`.
- `registry.go` (`:232-425`): `WASM_SUPPORTED_STDLIB`/`STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS` (ordered `[]Intrinsic{Name, Sig}`, 44 entries), `FMT_PRINT_FUNCS`, `NATIVES` (97 entries).
- `excluded.go`, `excluded_members.go`, `excluded_members_os.go`, `excluded_members_misc.go`, `excluded_members_unicode.go`: `EXCLUDED_STDLIB_PACKAGES` (141), `EXCLUDED_STDLIB_MEMBERS` (611) as ordered `[]Excluded{Name, Reason}` in JS `Map` insertion order, with lookup functions.
- `universe.go`, `shared.go`, `simd.go`, `webgl.go`, `web.go`:
```go
type GlobalKind uint8
const (
	GlobalValue   GlobalKind = iota // JS define ("var")
	GlobalBuiltin                   // JS defineBuiltin ("builtin")
	GlobalWeb                       // JS defineLazy ("var" when web types are available)
	GlobalType                      // JS defineType ("type": 13 web types)
)
type Global struct { Name string; Kind GlobalKind; Type types.Type }
type TypeDef struct { Name string; Type types.Type }
type BuiltinNamespace struct { Path string; NS *types.Namespace }

// Globals and TypeDefs reproduce setupGlobals(globals, types) registration order:
// browser globals, builtins, then web (src/typechecker/stdlib/index.js:24-62).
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
- `"stdlibTables"`: params `{}` → every table in *Done means* item 2 as ordered arrays (`[[key, value], ...]` for maps), plus `universe: [[name, kind, typeStr], ...]`, `typeNames`, and `builtinNamespaces: [[path, {name, builtinPath, simd, kinds, members: [[name, typeStr], ...]}], ...]`.

`test/unit/compiler/go-lexer-parity.test.js` calls `"stdlibTables"` through `01-prep/04`'s `callGoSync`, builds the same JSON from the JS side (reading `setupGlobals` through a recording stub scope), and diffs them. Because `typeStr` prints only the type name for named web/shared/simd types, Go unit tests (Tasks 9–13) own the field/method-table assertions for those types.

### 2. Invariants & Safety Bounds
- Layer 8 (`internal/types/stdlib` → `internal/types`, allowed same-layer edge in `check-go-layers.js`).
- Go maps are lookup-only; every table keeps JS insertion/source order (`01-prep/04` *Deterministic output*).
- Package-level tables are never mutated after `init`.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*). Tasks 1–7 (host/registry/exclusion tables) are data-only: verify verbatim string/`{name, reason}` lists with a read-only Node dump of `src/typechecker/types.js` and `src/typechecker/stdlib/excluded.js` (never hand-transcribing hundreds of rows); Task 15 checks every entry against JS.

- [ ] Task 1: host globals (`types.js:53-231`)
  - Files: `internal/types/stdlib/host.go`
  - Test: `internal/types/stdlib/host_test.go` (set sizes and order, `ShadowsJsGlobal`); `node scripts/check-go-layers.js` passes for `internal/types/stdlib` → `internal/types`
  - Done when: `go test -v ./internal/types/stdlib` and `node scripts/check-go-layers.js` pass
- [ ] Task 2: registry (`types.js:232-425`)
  - Files: `internal/types/stdlib/registry.go`
  - Test: `internal/types/stdlib/registry_test.go` (`STDLIB_PACKAGES`, `VALID_TARGETS`, all 44 `INTRINSICS` entries incl. `os_write` and `testing_capture_begin`/`testing_capture_end`, all 97 `NATIVES` incl. the 9 `strings.builder*` and 4 `strconv.*` additions, `FMT_PRINT_FUNCS`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 3: package exclusions (`excluded.js:1-151,817-858`)
  - Files: `internal/types/stdlib/excluded.go`
  - Test: `internal/types/stdlib/excluded_test.go` (group expansion order, `REMOVED_PACKAGES` reasons, lookup hit/miss)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 4: non-Unicode member exclusions part 1 (`unicode`/`fmt`/`encoding/binary`/`math`/`sync`/`strconv`/`crypto/rand`/`io`/`iter`/`embed`) and lookup builder (`excluded.js:152-235,860-904`, ~130L)
  - Files: `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (`iter.Pull`, trimmed `encoding/binary`/`fmt`/`strconv`/`crypto/rand`/`io`/`embed` members, group expansion order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 5: `os` member exclusions (`excluded.js:236-425`, ~190L pure string data; verify verbatim via read-only Node dump of `src/typechecker/stdlib/excluded.js`)
  - Files: `internal/types/stdlib/excluded_members_os.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (trimmed `os` members in JS order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 6: `path/filepath`/`testing`/`sync`/`time` member exclusions (`excluded.js:426-552`, ~126L)
  - Files: `internal/types/stdlib/excluded_members_misc.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (`time.After`, trimmed `path/filepath`/`testing`/`sync`/`time` members, group expansion order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 7: `"Unicode table size"` member exclusions (`excluded.js:553-815`, appended in JS order; verify verbatim via read-only Node dump of `src/typechecker/stdlib/excluded.js`)
  - Files: `internal/types/stdlib/excluded_members_unicode.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (trimmed `unicode` range tables, total count matches JS `EXCLUDED_STDLIB_MEMBERS.size`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 8: `Global`/`TypeDef`/`BuiltinNamespace`, `Globals()`/`TypeDefs()`/`UniverseTypeNames()`/`BuiltinNamespaces()` skeleton (browser globals + builtins, `src/typechecker/stdlib/index.js`)
  - Files: `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/universe_test.go` (builtin order `append` … `imag`, ES built-ins `GlobalValue`, other browser globals `GlobalWeb`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 9: `gofront/shared` (`SHARED_KINDS`, `SharedInfo`, `SharedNamespace()` returning `*types.Namespace` with `BuiltinPath: "gofront/shared"`)
  - Files: `internal/types/stdlib/shared.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/shared_test.go` (each kind's elem/ctor/bytes/key, `SharedInfo` through one named level, `SharedNamespace()` members/kinds/`BuiltinPath`, not bound in `Globals()`/`TypeDefs()`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 10: `gofront/simd` (`SimdNamespace(sharedNs)` returning `*types.Namespace` with `BuiltinPath: "gofront/simd"` and `Simd: true`, wired into `BuiltinNamespaces()`)
  - Files: `internal/types/stdlib/simd.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/simd_test.go` (every vector type and op signature as `TypeStr`, `LoadF32x4`/`StoreF32x4` reference `sharedNs.Members["Float32"]`, not bound in `Globals()`/`TypeDefs()`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 11: WebGL constants (`web.js:19-123`, ~95 code LOC)
  - Files: `internal/types/stdlib/webgl_constants.go`
  - Test: `internal/types/stdlib/webgl_test.go` (all 67 WebGL/WebGL2 constants in order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 12: WebGL methods (`web.js:192-298`, ~95 code LOC)
  - Files: `internal/types/stdlib/webgl_methods.go`
  - Test: `internal/types/stdlib/webgl_test.go` (WebGL2-only methods, optional last param as variadic)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 13: `ArrayBuffer`, `DataView`, TypedArray types and the web defs (`web.js:124-191,299-367`)
  - Files: `internal/types/stdlib/web.go`
  - Test: `internal/types/stdlib/web_test.go` (each TypedArray's element type and methods, `Globals()` now ends with the web defs)
  - Done when: `go test -race -count=5 -v ./internal/types/stdlib` passes
- [ ] Task 14: `stdlibTables` daemon RPC
  - Files: `internal/daemon/handlers.go`
  - Test: `internal/daemon/handlers_test.go` (verifying JSON keys, table counts, `builtinNamespaces`, determinism `-count=5`)
  - Done when: `go test -race -count=5 ./internal/daemon` passes
- [ ] Task 15: JS parity test (stdlib tables section) and `plan-paths.test.js` exemption cleanup
  - Files: `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/compiler/go-lexer-parity.test.js` from `EXEMPT` for `02-frontend/03`, `02-frontend/04a`, and `02-frontend/04b`)
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js compiler/plan-paths.test.js` (every table of *Done means* item 2 incl. `builtinNamespaces`, JS side read from `src/typechecker/types.js` and `src/typechecker/stdlib/` with a recording stub scope for `setupGlobals`)
  - Done when: zero table diffs, `plan-paths.test.js` passes, and `node scripts/check-go-layers.js` passes
