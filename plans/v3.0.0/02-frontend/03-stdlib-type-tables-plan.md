# Built-In & Stdlib Type Tables in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types`). Prerequisite for [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md) and `03-checker/01` (universe registration). Re-audited 2026-12-25 on `e675f845`. Ports `src/typechecker/types.js:53-410` (host/registry tables) and `src/typechecker/stdlib/` (5 files, 1,542L) into `internal/types/stdlib` as pure ordered data plus the `stdlibTables` daemon RPC parity gate. **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types/stdlib` as pure ordered data and constructors mirroring `src/typechecker/types.js:53-405` and `src/typechecker/stdlib/` (host globals, registry tables, exclusion tables, universe builtins, `gofront/shared`, `gofront/simd`, and web/WebGL/TypedArray definitions), and prove entry-for-entry parity against the JS tables via the `stdlibTables` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/types/stdlib/... ./internal/daemon/...` passes with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` (stdlib tables section) reports zero diffs between the Go `stdlibTables` RPC and the JS tables: `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `NATIVES`, `FMT_PRINT_FUNCS`, the browser/ES/reserved global sets, `JS_BUILTIN_CLASSES`, `EXCLUDED_STDLIB_PACKAGES`/`MEMBERS`, `SHARED_KINDS`, `universeTypeNames()`, `(name, kind, typeStr(type))` of every global `setupGlobals` defines, and the `builtinNamespaces` (`gofront/shared`, `gofront/simd`) returned by `setupGlobals`.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure ordered built-in/stdlib tables and type constructors + `stdlibTables` daemon RPC, parity test, and `plan-paths.test.js` exemption cleanup | `internal/types/stdlib/{host,registry,excluded,excluded_members,excluded_members_unicode,universe,shared,simd,webgl,web}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: deferred** | Registering globals into checker `Scope` objects (`define`, `defineLazy`, `defineBuiltin`) | `03-checker/01` (`Scope` + universe setup walks `Globals()`/`TypeDefs()` in order) | `internal/types/stdlib` is pure layer-8 data with no checker dependency |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-25; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Source sizes | `src/typechecker/types.js:53-410` (host/registry tables); `src/typechecker/stdlib/`: `excluded.js` 904L (≈650L member-reason data `:160-816`), `web.js` 367L, `simd.js` 139L, `shared.js` 70L, `index.js` 62L (1,542L total) | `wc -l src/typechecker/stdlib/*.js` |
| Stdlib setup & built-in namespaces | `setupGlobals` (`src/typechecker/stdlib/index.js:24-62`) registers browser globals, builtins, and `setupWebGlobals` into `globals`/`types`, and **returns** a `Map` of built-in namespaces (`"gofront/shared"` from `setupSharedGlobals()`, `"gofront/simd"` from `setupSimdGlobals(sharedNs)`). Post-`05-hardening`, `shared` and `simd` are NOT bound in the universe or `types` map — files bind them on import via `_builtinPath` (`src/typechecker/stdlib/{shared,simd}.js`) | Read of `src/typechecker/stdlib/{index,shared,simd}.js` |
| Table counts | `INTRINSICS` has **44** entries (`src/typechecker/types.js:244-316`, incl. `os_write` and `testing_capture_begin`/`testing_capture_end` from `06-hardening-2`), `NATIVES` 84 (`:337-409`), `STDLIB_PACKAGES` 2, `EXCLUDED_STDLIB_PACKAGES` 141, `EXCLUDED_STDLIB_MEMBERS` 611 | Node probe of `src/typechecker/types.js` and `src/typechecker/stdlib/excluded.js` |
| `plan-paths.test.js` exemption | `test/unit/compiler/plan-paths.test.js` exempts `test/unit/compiler/go-lexer-parity.test.js` in both `02-frontend/03` and `02-frontend/04`; Task 11 must delete both entries when creating the file or `npm test` fails | Read of `test/unit/compiler/plan-paths.test.js:182-192` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types/stdlib`
Pure ordered data plus constructors; nothing registers into a scope (`03-checker/01`'s universe setup walks these slices in order).
- `host.go` (`src/typechecker/types.js:53-231`): `BROWSER_GLOBALS`, `ES_BUILTIN_GLOBALS`, `JS_RESERVED_GLOBALS`, `ShadowsJsGlobal`, `JS_BUILTIN_CLASSES`.
- `registry.go` (`:232-410`): `WASM_SUPPORTED_STDLIB`/`STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS` (ordered `[]Intrinsic{Name, Sig}`, 44 entries), `FMT_PRINT_FUNCS`, `NATIVES` (84 entries).
- `excluded.go`, `excluded_members.go`, `excluded_members_unicode.go`: `EXCLUDED_STDLIB_PACKAGES` (141), `EXCLUDED_STDLIB_MEMBERS` (611) as ordered `[]Excluded{Name, Reason}` in JS `Map` insertion order, with lookup functions.
- `universe.go`, `shared.go`, `simd.go`, `webgl.go`, `web.go`:
```go
type GlobalKind uint8
const ( GlobalValue GlobalKind = iota; GlobalBuiltin; GlobalWeb /* JS defineLazy when web types are available */ )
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

`test/unit/compiler/go-lexer-parity.test.js` calls `"stdlibTables"` through `01-prep/04`'s `callGoSync`, builds the same JSON from the JS side (reading `setupGlobals` through a recording stub scope), and diffs them.

### 2. Invariants & Safety Bounds
- Layer 8 (`internal/types/stdlib` → `internal/types`, allowed same-layer edge in `check-go-layers.js`).
- Go maps are lookup-only; every table keeps JS insertion/source order (`01-prep/04` *Deterministic output*).
- Package-level tables are never mutated after `init`.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*). Tasks 3–5 (exclusion tables) are data-only: verbatim `{name, reason}` rows split so the large Unicode table sits in its own file; Task 11 checks every entry against JS.

- [ ] Task 1: host globals (`types.js:53-231`)
  - Files: `internal/types/stdlib/host.go`
  - Test: `internal/types/stdlib/host_test.go` (set sizes and order, `ShadowsJsGlobal`); `node scripts/check-go-layers.js` passes for `internal/types/stdlib` → `internal/types`
  - Done when: `go test -v ./internal/types/stdlib` and `node scripts/check-go-layers.js` pass
- [ ] Task 2: registry (`types.js:232-410`)
  - Files: `internal/types/stdlib/registry.go`
  - Test: `internal/types/stdlib/registry_test.go` (`STDLIB_PACKAGES`, `VALID_TARGETS`, all 44 `INTRINSICS` entries incl. `os_write` and `testing_capture_begin`/`testing_capture_end`, all 84 `NATIVES`, `FMT_PRINT_FUNCS`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 3: package exclusions (`excluded.js:1-159,817-858`)
  - Files: `internal/types/stdlib/excluded.go`
  - Test: `internal/types/stdlib/excluded_test.go` (group expansion order, `REMOVED_PACKAGES` reasons, lookup hit/miss)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 4: non-Unicode member exclusions and lookup builder (`excluded.js:160-552,860-904`)
  - Files: `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (`iter.Pull`, `time.After`, trimmed `encoding/binary`/`fmt`/`os`/`testing` members, group expansion order)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 5: `"Unicode table size"` member exclusions (`excluded.js:553-816`, appended in JS order)
  - Files: `internal/types/stdlib/excluded_members_unicode.go`, `internal/types/stdlib/excluded_members.go`
  - Test: `internal/types/stdlib/excluded_test.go` (trimmed `unicode` range tables, total count matches JS `EXCLUDED_STDLIB_MEMBERS.size`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 6: `Global`/`TypeDef`/`BuiltinNamespace`, `Globals()`/`TypeDefs()`/`UniverseTypeNames()`/`BuiltinNamespaces()` skeleton (browser globals + builtins, `src/typechecker/stdlib/index.js`)
  - Files: `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/universe_test.go` (builtin order `append` … `imag`, ES built-ins `GlobalValue`, other browser globals `GlobalWeb`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 7: `gofront/shared` (`SHARED_KINDS`, `SharedInfo`, `SharedNamespace()` returning `*types.Namespace` with `BuiltinPath: "gofront/shared"`)
  - Files: `internal/types/stdlib/shared.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/shared_test.go` (each kind's elem/ctor/bytes/key, `SharedInfo` through one named level, `SharedNamespace()` members/kinds/`BuiltinPath`, not bound in `Globals()`/`TypeDefs()`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 8: `gofront/simd` (`SimdNamespace(sharedNs)` returning `*types.Namespace` with `BuiltinPath: "gofront/simd"` and `Simd: true`, wired into `BuiltinNamespaces()`)
  - Files: `internal/types/stdlib/simd.go`, `internal/types/stdlib/universe.go`
  - Test: `internal/types/stdlib/simd_test.go` (every vector type and op signature as `TypeStr`, `LoadF32x4`/`StoreF32x4` reference `sharedNs.Members["Float32"]`, not bound in `Globals()`/`TypeDefs()`)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 9: WebGL constants and methods (`web.js:19-123,192-298`)
  - Files: `internal/types/stdlib/webgl.go`
  - Test: `internal/types/stdlib/webgl_test.go` (WebGL2-only constants/methods, optional last param as variadic)
  - Done when: `go test -v ./internal/types/stdlib` passes
- [ ] Task 10: `ArrayBuffer`, `DataView`, TypedArray types and the web defs (`web.js:124-191,299-367`)
  - Files: `internal/types/stdlib/web.go`
  - Test: `internal/types/stdlib/web_test.go` (each TypedArray's element type and methods, `Globals()` now ends with the web defs)
  - Done when: `go test -race -count=5 -v ./internal/types/stdlib` passes
- [ ] Task 11: `stdlibTables` RPC, its parity test, and `plan-paths.test.js` exemption cleanup
  - Files: `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/compiler/go-lexer-parity.test.js` from `EXEMPT` for `02-frontend/03` and `02-frontend/04`)
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js compiler/plan-paths.test.js` (every table of *Done means* item 2 incl. `builtinNamespaces`, JS side read from `src/typechecker/types.js` and `src/typechecker/stdlib/` with a recording stub scope for `setupGlobals`)
  - Done when: zero table diffs, `go test -race ./internal/daemon` passes, `plan-paths.test.js` passes, and `node scripts/check-go-layers.js` passes
