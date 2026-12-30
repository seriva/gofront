# Built-In & Stdlib Type Tables in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types`) and [10-go-workspace-and-daemon-plan.md](../01-prep/10-go-workspace-and-daemon-plan.md) (`internal/jscompat`, `internal/daemon`, `test/unit/go-bridge.js`). Prerequisite for [09-dts-parser-plan.md](09-dts-parser-plan.md), [10-package-resolver-plan.md](10-package-resolver-plan.md), and `03-checker/01` (universe registration). Re-audited on `a14b8df1` (JS stdlib tables unchanged since `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, read-only Node dump commands for large data tables, and concrete test assertions (with Task 15 honestly tagged `Frontier` for the first cross-language JS↔Go parity gate). Ports `src/typechecker/types.js` host/registry tables (`BROWSER_GLOBALS` … `NATIVES`, incl. 13 `07-runtime-speed-size` `NATIVES`) and `src/typechecker/stdlib/` (5 files, 1,542L) into `internal/types/stdlib` as pure ordered data plus the `stdlibTables` daemon RPC parity gate. **Model tier:** Qwen4 (Task 15: Frontier).  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types/stdlib` as pure ordered data and constructors mirroring `src/typechecker/types.js` (`BROWSER_GLOBALS` … `NATIVES`) and `src/typechecker/stdlib/` (host globals, registry tables, exclusion tables, universe builtins, `gofront/shared`, `gofront/simd`, and web/WebGL/TypedArray definitions), and prove entry-for-entry parity against the JS tables via the `stdlibTables` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/types/stdlib/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output.
- `node test/unit/run.js compiler/go-lexer-parity.test.js` (stdlib tables section) reports zero diffs between the Go `stdlibTables` RPC and the JS tables: `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `NATIVES`, `FMT_PRINT_FUNCS`, the browser/ES/reserved global sets, `JS_BUILTIN_CLASSES`, `EXCLUDED_STDLIB_PACKAGES`/`MEMBERS`, `SHARED_KINDS`, `universeTypeNames()`, `(name, kind, typeStr(type))` of every global `setupGlobals` defines (with a non-null `webGlobalType` stub distinguishing `"var"` vs `"web"`), the `builtinNamespaces` (`gofront/shared`, `gofront/simd`) returned by `setupGlobals`, `webTypeShapes` (all 13 named web/WebGL/TypedArray types' `fields`, `methods` `[name, typeStr, variadic]`, `elemType`, `isTypedArray`, `isOpen`, and `excluded`), and `simdTypeShapes` (`F32x4` 27 methods and `Mask32x4` 9 methods).
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure ordered built-in/stdlib tables and type constructors + `stdlibTables` daemon RPC, parity test, and `plan-paths.test.js` exemption cleanup | `internal/types/stdlib/{host,registry,excluded,excluded_members,excluded_members_os,excluded_members_misc,excluded_members_unicode,universe,shared,simd,webgl_constants,webgl_methods,web}.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: deferred** | Registering globals into checker `Scope` objects (`define`, `defineLazy`, `defineBuiltin`) | `03-checker/01` (`Scope` + universe setup walks `Globals()`/`TypeDefs()` in order) | `internal/types/stdlib` is pure layer-8 data with no checker dependency |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (JS stdlib tables unchanged from v2.3.0 tag `383e69e2`; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Source sizes | `src/typechecker/types.js` (`BROWSER_GLOBALS` … `NATIVES`, ~370L); `src/typechecker/stdlib/`: `excluded.js` 904L (≈655L member-reason data), `web.js` 367L, `simd.js` 139L, `shared.js` 70L, `index.js` 62L (1,542L total) | `wc -l src/typechecker/stdlib/*.js` |
| Stdlib setup & built-in namespaces | `setupGlobals` (`src/typechecker/stdlib/index.js`) registers 90 entries (`59` browser globals = 18 `ES_BUILTIN_GLOBALS` via `define` + 41 Web API globals via `defineLazy` when `webGlobalType` is provided, `18` `builtin` via `defineBuiltin`, and `13` `type` web defs via `globals.defineType` in `src/typechecker/stdlib/web.js` `setupWebGlobals`), and **returns** a `Map` of built-in namespaces (`"gofront/shared"` from `setupSharedGlobals()`, `"gofront/simd"` from `setupSimdGlobals(sharedNs)`). Post-`05-hardening`, `shared` and `simd` are NOT bound in the universe or `types` map — files bind them on import via `_builtinPath` (`src/typechecker/stdlib/{shared,simd}.js`) | Probe of `setupGlobals` on `a14b8df1` (`objects: 90, tmap: 13, ns: gofront/shared,gofront/simd`); read of `src/typechecker/stdlib/{index,shared,simd,web}.js` |
| Table counts | `BROWSER_GLOBALS` 59, `ES_BUILTIN_GLOBALS` 18 (subset of `BROWSER_GLOBALS`), `JS_RESERVED_GLOBALS` 37, `JS_BUILTIN_CLASSES` 35, `STDLIB_PACKAGES` (`=== WASM_SUPPORTED_STDLIB`) 2, `VALID_TARGETS` 3, `INTRINSICS` **44** (incl. `os_write` and `testing_capture_begin`/`testing_capture_end` from `06-hardening-2`), `FMT_PRINT_FUNCS` 13, `NATIVES` **97** (incl. 13 `07-runtime-speed-size` additions: 9 `strings.builder*` + 4 `strconv.*` [`Itoa`, `FormatInt`, `FormatUint`, `AppendInt`]), `EXCLUDED_STDLIB_PACKAGES` 141, `EXCLUDED_STDLIB_MEMBERS` 611 (cumulative by slice: seed+part1 = 86, +`os` = 272, +`misc` = 354, +`unicode` = 611), `SHARED_KINDS` 8 | Node probe on `a14b8df1` of `src/typechecker/types.js`, `src/typechecker/stdlib/{excluded,shared}.js` |
| WebGL & SIMD counts | `WEBGL_CONSTANTS_LIST` (`src/typechecker/stdlib/web.js`) has **76** constants (72 WebGL1 + 4 WebGL2-only); `createWebGLMethods` registers both `PascalCase` and `camelCase` (**144** WebGL1 / **156** WebGL2 method entries from 72 / 78 base methods); `WebGLRenderingContext._excluded` has **16** entries (4 constants + 12 PascalCase/camelCase methods). `simd.F32x4` has 27 methods, `simd.Mask32x4` has 9 methods; `gofront/shared` has 16 members, `gofront/simd` has 11 | Node probe on `a14b8df1` of `src/typechecker/stdlib/{web,simd,shared}.js` |
| `plan-paths.test.js` exemption | `test/unit/compiler/plan-paths.test.js` exempts `test/unit/compiler/go-lexer-parity.test.js` in `02-frontend/03`, `02-frontend/04`, and `02-frontend/05`; Task 15 must delete all three entries when creating the file or `npm test` fails | Read of `test/unit/compiler/plan-paths.test.js` (`EXEMPT`) |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types/stdlib`
Pure ordered data plus constructors; nothing registers into a scope (`03-checker/01`'s universe setup walks these slices in order). Every set/map table keeps JS insertion order as an exported slice plus O(1) lookup helpers (`Is*` / lookup `(string, bool)`):
- `host.go` (`src/typechecker/types.js` `BROWSER_GLOBALS` … `JS_BUILTIN_CLASSES`): `BROWSER_GLOBALS` (59), `ES_BUILTIN_GLOBALS` (18), `JS_RESERVED_GLOBALS` (37), `JS_BUILTIN_CLASSES` (35), lookup helpers (`IsBrowserGlobal`, `IsESBuiltinGlobal`, `IsJSReservedGlobal`, `IsJSBuiltinClass`), `ShadowsJsGlobal`.
- `registry.go` (`src/typechecker/types.js` `WASM_SUPPORTED_STDLIB` … `NATIVES`): `WASM_SUPPORTED_STDLIB` / `STDLIB_PACKAGES` (2), `VALID_TARGETS` (3), `INTRINSICS` (ordered `[]Intrinsic{Name, Sig}`, 44 entries), `FMT_PRINT_FUNCS` (13), `NATIVES` (97 entries), and lookup helpers (`IsStdlibPackage`, `IsValidTarget`, `IntrinsicSig(name) (string, bool)`, `IsFmtPrintFunc`, `IsNative`).
- `excluded.go`, `excluded_members.go`, `excluded_members_os.go`, `excluded_members_misc.go`, `excluded_members_unicode.go`: `EXCLUDED_STDLIB_PACKAGES` (141) and `EXCLUDED_STDLIB_MEMBERS` (611) as ordered `[]Excluded{Name, Reason}` in JS `Map` insertion order, with `ExcludedStdlibPackage(pkg string) (string, bool)` and `ExcludedStdlibMember(key string) (string, bool)`.
- `universe.go`, `shared.go`, `simd.go`, `webgl_constants.go`, `webgl_methods.go`, `web.go`:
```go
package stdlib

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

type SharedKind struct { Name string; Elem types.Type; Ctor string; Bytes int; Key string }
var SHARED_KINDS []SharedKind // 8 entries in JS SHARED_KINDS order
func SharedInfo(t types.Type) (SharedKind, bool)
```
Each call returns freshly built values for mutable-looking types; package-level tables are never written after `init`.

#### B. Daemon RPC (`internal/daemon/handlers.go`)
Registered inside `RegisterBaseline(s, opts)` (`internal/daemon/handlers.go`):
- `"stdlibTables"`: params `{}` (or omitted; malformed JSON returns `ErrKindUsage`) → JSON object with pinned keys:
  - `stdlibPackages`: `[]string`
  - `validTargets`: `[]string`
  - `intrinsics`: `[][2]string` (`[[name, sig], ...]`)
  - `natives`: `[]string`
  - `fmtPrintFuncs`: `[]string`
  - `browserGlobals`, `esBuiltinGlobals`, `jsReservedGlobals`, `jsBuiltinClasses`: `[]string`
  - `excludedStdlibPackages`, `excludedStdlibMembers`: `[][2]string` (`[[name, reason], ...]`)
  - `sharedKinds`: `[][2]any` (`[[name, {"elem": typeStr, "ctor": s, "bytes": n, "key": s}], ...]`)
  - `typeNames`: `[]string` (`UniverseTypeNames()`)
  - `universe`: `[][3]string` (`[[name, kind, typeStr], ...]`, where `kind` is `"var"` for `GlobalValue`, `"web"` for `GlobalWeb`, `"builtin"` for `GlobalBuiltin`, `"type"` for `GlobalType`; `typeStr` is `types.TypeStr(g.Type)`, which returns `"?"` for `Builtin` matching JS `typeStr`)
  - `builtinNamespaces`: `[][2]any` (`[[path, {"name": s, "builtinPath": s, "simd": bool, "kinds": [[name, kind], ...], "members": [[name, typeStr], ...]}], ...]`)
  - `webTypeShapes`: `[][2]any` (`[[name, {"fields": [[k, typeStr], ...], "methods": [[k, typeStr, variadic], ...], "elemType": s, "isTypedArray": bool, "isOpen": bool, "excluded": [s, ...]}], ...]` for all 13 `TypeDefs()`, catching any field/constant/method signature typo in `ArrayBuffer`, `DataView`, TypedArrays, and WebGL1/2)
  - `simdTypeShapes`: `[][2]any` (`[[name, {"simd": s, "elem": typeStr, "lanes": n, "methods": [[k, typeStr, variadic], ...]}], ...]` for `F32x4` and `Mask32x4` from `gofront/simd`)

`test/unit/compiler/go-lexer-parity.test.js` calls `"stdlibTables"` through `01-prep/10`'s `callGoSync` (`test/unit/go-bridge.js`), builds the same JSON from the JS side (calling `setupGlobals(stub, types, () => ANY)` with a recording stub whose `define`→`"var"`, `defineLazy`→`"web"`, `defineBuiltin`→`"builtin"`, `defineType`→`"type"`), and diffs all 17 keys.

### 2. Invariants & Safety Bounds
- Layer 8 (`internal/types/stdlib` → `internal/types`, `internal/jscompat`; allowed same-layer edges in `scripts/check-go-layers.js`). `internal/daemon` (layer 1) → `internal/types/stdlib` (layer 8) is a downward import.
- Go maps are lookup-only; every table keeps JS insertion/source order (`01-prep/10` *Deterministic output*).
- Package-level tables are never mutated after `init`; constructor functions (`Globals`, `TypeDefs`, `SharedNamespace`, `SimdNamespace`, `BuiltinNamespaces`) return fresh instances per call.

### 3. Edge Cases & Error Handling
- **Exclusion insertion order (`src/typechecker/stdlib/excluded.js`):** `EXCLUDED_STDLIB_PACKAGES` inserts `REMOVED_PACKAGES` (20 entries) *before* `EXCLUDED_PACKAGE_GROUPS` (`deferred`, `host`, `reflection`, `runtime`), skipping duplicates. `EXCLUDED_STDLIB_MEMBERS` inserts the 26 seed entries (`iter.Pull` … `testing.TB.ArtifactDir`) *before* expanding `EXCLUDED_MEMBER_GROUPS`; each `(pkg, name)` adds up to three keys in order (`pkg.name`, `pkgIdent(pkg).name` stripping `/v\d+` segments without RE2 regex, and `lastSegment(pkg).name`), skipping keys already present.
- **`SharedInfo` & `simd` returns:** `SharedInfo(t)` unwraps at most one `*types.Named` hop and safely returns `(SharedKind{}, false)` on `nil` or non-shared types (`src/typechecker/stdlib/shared.js` `sharedInfo`). In `simd.go`, `StoreF32x4` and `StoreF32x4Slice` have empty `Returns: nil` (matching JS `returns: []`), whereas `web.go` / `webgl_methods.go`'s `webFunc(...)` helper defaults `Returns` to `[]types.Type{types.VOID}`.
- **Web self-references & WebGL1/2 split:** `ArrayBuffer.slice`, `TypedArray.subarray`, and `TypedArray.slice` return the enclosing `*types.Named` pointer itself; `DataView` and all 9 TypedArrays (`Uint8ClampedArray` uses `types.UINT8`) share the same `arrayBuffer` `*types.Named` pointer for their `"buffer"` field. `createWebGLMethods` registers each method under both `PascalCase` and `camelCase` (`TexImage2D` is variadic with 9 params). `WebGLRenderingContext` sets `IsOpen: true` and `Excluded` (`*jscompat.OrderedSet[string]`) with 16 entries (4 WebGL2-only constants + 12 PascalCase/camelCase WebGL2-only methods); `WebGL2RenderingContext` sets `IsOpen: true` and `Excluded: nil`.
- **`TypeStr` on `Builtin`:** JS `typeStr({ kind: "builtin", name })` falls into `default: return "?"`, so Go `types.TypeStr(&types.Builtin{Name: name})` returns `"?"` too; parity asserts this exact string.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Tasks 1–7 and 11–12 are pure ordered data: NEVER hand-transcribe >50 rows — for large tables (especially Tasks 3, 5, 7, 11, 12 with 76–257 entries), emit the Go literal directly from the Node dump command (piped through `gofmt`) rather than hand-pasting hundreds of strings, and verify every entry in Task 15's parity gate.

### Static Host, Registry & Exclusion Tables

- [ ] Task 1: Host globals (`internal/types/stdlib/host.go`)
  - Files: `internal/types/stdlib/host.go`, `internal/types/stdlib/host_test.go`
  - Spec:
    - Package `stdlib` (`internal/types/stdlib`, layer 8; zero imports — pure Go data + lookup maps).
    - JS anchors: `src/typechecker/types.js` (`BROWSER_GLOBALS`, `ES_BUILTIN_GLOBALS`, `JS_RESERVED_GLOBALS`, `shadowsJsGlobal`, `JS_BUILTIN_CLASSES`).
    - Exact exported vars (exact JS `Set` insertion order) & O(1) lookup helpers (backed by package-level `map[string]bool` built in `init()`):
      - `var BROWSER_GLOBALS = []string{...}` (59 entries: `"console"` … `"TextDecoder"`) + `func IsBrowserGlobal(name string) bool`
      - `var ES_BUILTIN_GLOBALS = []string{...}` (18 entries: `"Math"` … `"decodeURIComponent"`) + `func IsESBuiltinGlobal(name string) bool`
      - `var JS_RESERVED_GLOBALS = []string{...}` (37 entries: `"ArrayBuffer"` … `"undefined"`) + `func IsJSReservedGlobal(name string) bool`
      - `var JS_BUILTIN_CLASSES = []string{...}` (35 entries: `"Array"` … `"WebAssembly"`) + `func IsJSBuiltinClass(name string) bool`
      - `func ShadowsJsGlobal(name string) bool`: `return IsBrowserGlobal(name) || IsJSReservedGlobal(name)`.
    - Read-only verification command: `node --input-type=module -e 'import * as t from "./src/typechecker/types.js"; for (const k of ["BROWSER_GLOBALS","ES_BUILTIN_GLOBALS","JS_RESERVED_GLOBALS","JS_BUILTIN_CLASSES"]) console.log(k, t[k].size, JSON.stringify([...t[k]]))'`.
    - Gotchas: preserve exact JS insertion order (do NOT sort alphabetically — e.g. `BROWSER_GLOBALS` starts with `"console", "document", "window"` and `JS_RESERVED_GLOBALS` has `"Int16Array", "Int32Array", "Int8Array"`).
    - Non-goals: no registry/exclusion tables yet (Tasks 2–7).
  - Test: `internal/types/stdlib/host_test.go` — exact lengths `59 / 18 / 37 / 35`, first/last elements of each slice, every `ES_BUILTIN_GLOBALS` item satisfies `IsBrowserGlobal(x) == true`, `ShadowsJsGlobal("document") -> true`, `ShadowsJsGlobal("Map") -> true`, `ShadowsJsGlobal("MyType") -> false`, `IsJSBuiltinClass("ArrayBuffer") -> true`, `IsJSBuiltinClass("document") -> false`; `node scripts/check-go-layers.js` passes.
  - Done when: `go test -v ./internal/types/stdlib`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 2: Registry tables (`internal/types/stdlib/registry.go`)
  - Files: `internal/types/stdlib/registry.go`, `internal/types/stdlib/registry_test.go`
  - Spec:
    - Package `stdlib` (layer 8; zero external imports).
    - JS anchors: `src/typechecker/types.js` (`WASM_SUPPORTED_STDLIB`, `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `FMT_PRINT_FUNCS`, `NATIVES`).
    - Exact exported types, vars (exact JS insertion order) & O(1) lookup helpers:
      - `type Intrinsic struct { Name, Sig string }`
      - `var WASM_SUPPORTED_STDLIB = []string{"gofront/shared", "gofront/simd"}` and `var STDLIB_PACKAGES = []string{"gofront/shared", "gofront/simd"}` (2 entries) + `func IsStdlibPackage(pkg string) bool`
      - `var VALID_TARGETS = []string{"js", "wasm", "both"}` (3 entries) + `func IsValidTarget(target string) bool`
      - `var INTRINSICS = []Intrinsic{...}` (**44** entries: `"rand_source"` … `"math_mod"`, incl. `"os_write"`, `"testing_capture_begin"`, `"testing_capture_end"`, 16 unary `math_*`, 4 binary `math_*`) + `func IntrinsicSig(name string) (string, bool)`
      - `var FMT_PRINT_FUNCS = []string{...}` (**13** entries: `"Sprint"` … `"Appendf"`) + `func IsFmtPrintFunc(name string) bool`
      - `var NATIVES = []string{...}` (**97** entries: `"slices.Contains"` … `"bits.OnesCount64"`, incl. 9 `strings.builder*`, 4 `strconv.{Itoa,FormatInt,FormatUint,AppendInt}`, and 20 `bits.{Len,LeadingZeros,TrailingZeros,OnesCount}{,8,16,32,64}`) + `func IsNative(name string) bool`
    - Read-only verification command: `node --input-type=module -e 'import * as t from "./src/typechecker/types.js"; console.log("INTRINSICS", t.INTRINSICS.size, JSON.stringify([...t.INTRINSICS])); console.log("NATIVES", t.NATIVES.size, JSON.stringify([...t.NATIVES])); console.log("FMT", t.FMT_PRINT_FUNCS.size, JSON.stringify([...t.FMT_PRINT_FUNCS]))'`.
    - Gotchas: preserve exact JS insertion order (e.g. `bits` iterates outer `["Len","LeadingZeros","TrailingZeros","OnesCount"]` × inner `["","8","16","32","64"]`).
    - Non-goals: no exclusion tables or universe constructors (Tasks 3–13).
  - Test: `internal/types/stdlib/registry_test.go` — exact counts (`STDLIB_PACKAGES: 2`, `VALID_TARGETS: 3`, `INTRINSICS: 44`, `FMT_PRINT_FUNCS: 13`, `NATIVES: 97`), `IsStdlibPackage("gofront/shared") -> true`, `IsStdlibPackage("fmt") -> false`, `IsValidTarget("both") -> true`, `IsValidTarget("node") -> false`, `IntrinsicSig("os_write") -> ("func(int, string) void", true)`, `IntrinsicSig("testing_capture_begin") -> ("func() void", true)`, `IntrinsicSig("testing_capture_end") -> ("func() string", true)`, `IntrinsicSig("missing") -> ("", false)`, `IsNative("strings.builderWriteString") -> true`, `IsNative("strconv.AppendInt") -> true`, `IsNative("bits.OnesCount64") -> true`, `IsFmtPrintFunc("Errorf") -> true`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: Package exclusions (`internal/types/stdlib/excluded.go`)
  - Files: `internal/types/stdlib/excluded.go`, `internal/types/stdlib/excluded_test.go`
  - Spec:
    - Package `stdlib` (layer 8; zero external imports).
    - JS anchors: `src/typechecker/stdlib/excluded.js` (`REMOVED_PACKAGES`, `EXCLUDED_PACKAGE_GROUPS`, `PACKAGE_GROUP_REASONS`, `EXCLUDED_STDLIB_PACKAGES`).
    - Exact exported type, var & lookup helper:
      - `type Excluded struct { Name, Reason string }`
      - `var EXCLUDED_STDLIB_PACKAGES []Excluded` (**141** entries in exact JS `Map` insertion order)
      - `func ExcludedStdlibPackage(pkg string) (string, bool)` (O(1) lookup via unexported `excludedPkgMap map[string]string`).
    - Exact insertion-order builder in `func init()`:
      1. Seed `excludedPkgMap` and `EXCLUDED_STDLIB_PACKAGES` with the **20** `removedPackages` entries (`"bufio"` … `"sync/atomic"`).
      2. Loop over the 4 `excludedPackageGroups` in order (`deferred`, `host`, `reflection`, `runtime`); for each path `p`, if `_, exists := excludedPkgMap[p]; !exists` set `excludedPkgMap[p] = reason` and append `Excluded{Name: p, Reason: reason}`.
    - Read-only verification command: `node --input-type=module -e 'import { EXCLUDED_STDLIB_PACKAGES } from "./src/typechecker/stdlib/excluded.js"; console.log(EXCLUDED_STDLIB_PACKAGES.size, JSON.stringify([...EXCLUDED_STDLIB_PACKAGES]))'`.
    - Gotchas: `REMOVED_PACKAGES` MUST precede `EXCLUDED_PACKAGE_GROUPS` so first-insertion wins on any overlap; never sort.
    - Non-goals: member exclusions land in Tasks 4–7.
  - Test: `internal/types/stdlib/excluded_test.go` — `len(EXCLUDED_STDLIB_PACKAGES) == 141`, index `0` is `bufio`, index `19` is `sync/atomic`, index `20` is `archive/tar`, index `140` is `weak`, `ExcludedStdlibPackage("net/http") -> ("needs host services (network, processes, signals or files) that GoFront does not provide", true)`, `ExcludedStdlibPackage("bufio") -> ("removed in v1.8.0; use strings and bytes readers", true)`, `ExcludedStdlibPackage("fmt") -> ("", false)`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 4: Non-Unicode member exclusions part 1, 26 seed entries, and lookup builder (`internal/types/stdlib/excluded_members.go`)
  - Files: `internal/types/stdlib/excluded_members.go`, `internal/types/stdlib/excluded_test.go`
  - Spec:
    - Package `stdlib` (layer 8; imports Go stdlib `strings` only).
    - JS anchors: `src/typechecker/stdlib/excluded.js` (`pkgIdent`, `TRIMMED_UNICODE_TABLES`, `TRIMMED_UNICODE_CASE`, `TRIMMED_FSCAN`, `EXCLUDED_MEMBER_GROUPS` through `embed`, `EXCLUDED_STDLIB_MEMBERS` 26 seed entries + expansion loop).
    - Existing Go dependencies (Task 3): `Excluded` (`internal/types/stdlib/excluded.go`).
    - Exact exported var & lookup helper:
      - `var EXCLUDED_STDLIB_MEMBERS []Excluded` (86 entries in Task 4; Tasks 5–7 grow it to 272 → 354 → 611)
      - `func ExcludedStdlibMember(key string) (string, bool)` (O(1) lookup via unexported `excludedMemberMap map[string]string`).
    - Unexported builder helpers (reused by Tasks 5–7 with zero forward dependencies):
      - `type memberGroup struct { reason string; pkg string; names []string }`
      - RE2-free `pkgIdent(pkg string) string`:
        ```go
        func isVersionSeg(s string) bool {
            if len(s) < 2 || s[0] != 'v' { return false }
            for i := 1; i < len(s); i++ {
                if s[i] < '0' || s[i] > '9' { return false }
            }
            return true
        }
        func pkgIdent(pkg string) string {
            last := ""
            for _, seg := range strings.Split(pkg, "/") {
                if !isVersionSeg(seg) { last = seg }
            }
            return last
        }
        ```
      - `func buildExcludedMembers(groups ...memberGroup)`: initializes `excludedMemberMap` and `EXCLUDED_STDLIB_MEMBERS` with the **26** seed entries (`iter.Pull` … `testing.TB.ArtifactDir`), then for each `g` in `groups` and each `name` in `g.names`, computes the 3 candidate keys `[g.pkg + "." + name, pkgIdent(g.pkg) + "." + name, lastSeg(g.pkg) + "." + name]` and for each key not yet in `excludedMemberMap`, inserts into `excludedMemberMap` and appends `Excluded{Name: key, Reason: g.reason}`.
      - In Task 4, `init()` calls `buildExcludedMembers(part1MemberGroups...)` with the 12 part-1 groups (`unicode` 19, `unicode` 5, `fmt` 3 `Fscan*`, `encoding/binary` 3, `fmt` 3 `Sscan*`, `math` 2, `sync` 2, `strconv` 4, `crypto/rand` 2, `io` 10, `iter` 2, `embed` 2 → 26 seed + 60 new = **86** entries).
    - Read-only verification command: `node -e 'import("./src/typechecker/stdlib/excluded.js").then(m => console.log(JSON.stringify([...m.EXCLUDED_STDLIB_MEMBERS.entries()].slice(0, 86), null, 2)))'` (dumps all 86 entries `iter.Pull`..`embed.FS.Open`).
    - Gotchas: `seed` entries MUST be inserted before `groups` (preserving exact JS positions for `iter.Pull`, `time.After`, `sync.Cond`, `testing.T.TempDir`, etc.); `encoding/binary` and `crypto/rand` each expand to 2 distinct keys per member (`encoding/binary.Read` AND `binary.Read`); do NOT reference Tasks 5–7 variables in Task 4!
    - Non-goals: `os`, `misc`, and `unicode` range-table groups land in Tasks 5–7.
  - Test: extend `internal/types/stdlib/excluded_test.go` — `len(EXCLUDED_STDLIB_MEMBERS) >= 86` (do NOT assert exact `== 86` so Tasks 5–7 never rewrite this assertion!), `len(part1MemberGroups) == 12`, entry 0 is `iter.Pull`, entry 25 is `testing.TB.ArtifactDir`, `ExcludedStdlibMember("encoding/binary.Read")` AND `ExcludedStdlibMember("binary.Read")` both return the v1.9.0 reason, `ExcludedStdlibMember("crypto/rand.Prime")` AND `ExcludedStdlibMember("rand.Prime")` return `"needs math/big"`, `ExcludedStdlibMember("embed.FS.Open")` returns `"needs io/fs, which GoFront does not provide; read a file with ReadFile"`, `pkgIdent("math/rand/v2") -> "rand"`, `ExcludedStdlibMember("fmt.Println") -> ("", false)`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: `os` member exclusions (`internal/types/stdlib/excluded_members_os.go`)
  - Files: `internal/types/stdlib/excluded_members_os.go`, `internal/types/stdlib/excluded_members.go`, `internal/types/stdlib/excluded_test.go`
  - Spec:
    - Package `stdlib` (layer 8).
    - JS anchors: `src/typechecker/stdlib/excluded.js` (`EXCLUDED_MEMBER_GROUPS["files, processes and signals"].os`, 186 names: `"Chdir"` … `"WriteFile"`).
    - Add unexported `var osMemberGroups = []memberGroup{{reason: "files, processes and signals", pkg: "os", names: []string{...}}}` in `excluded_members_os.go`, and append `osMemberGroups...` after `part1MemberGroups...` in `excluded_members.go`'s `init()` (cumulative entries: 86 + 186 = **272**).
    - Read-only verification command: `node --input-type=module -e 'import { EXCLUDED_STDLIB_MEMBERS } from "./src/typechecker/stdlib/excluded.js"; const os = [...EXCLUDED_STDLIB_MEMBERS].filter(([,r]) => r === "files, processes and signals").map(([k]) => k.slice(3)); console.log(os.length, JSON.stringify(os))'`.
    - Gotchas: preserve exact JS array order (`"Chdir"` first, `"WriteFile"` last); do NOT duplicate `os.` prefix inside `names`.
    - Non-goals: `path/filepath`/`testing`/`sync`/`time` and `unicode` range tables land in Tasks 6–7.
  - Test: add `TestExcludedMembersOS` in `internal/types/stdlib/excluded_test.go` — `len(osMemberGroups) == 1 && len(osMemberGroups[0].names) == 186`, `len(EXCLUDED_STDLIB_MEMBERS) >= 272`, `ExcludedStdlibMember("os.Chdir") -> ("files, processes and signals", true)`, `ExcludedStdlibMember("os.WriteFile") -> ("files, processes and signals", true)`, `ExcludedStdlibMember("os.Getenv") -> ("", false)`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 6: `path/filepath`/`testing`/`sync`/`time` member exclusions (`internal/types/stdlib/excluded_members_misc.go`)
  - Files: `internal/types/stdlib/excluded_members_misc.go`, `internal/types/stdlib/excluded_members.go`, `internal/types/stdlib/excluded_test.go`
  - Spec:
    - Package `stdlib` (layer 8).
    - JS anchors: `src/typechecker/stdlib/excluded.js` (`EXCLUDED_MEMBER_GROUPS`: `"file system"`, `"blocking wait"`, `"starts a goroutine"`, `"allocation counters"`, `"goroutines"`, `"go test driver internals"`, `"fuzzing"`, `"channels"`, `"tz database"`, `"tz database parser (code size)"`).
    - Add unexported `var miscMemberGroups = []memberGroup{...}` in `excluded_members_misc.go` in exact JS group & package order (`path/filepath` `"file system"`, `testing` `"file system"`, `sync` `"blocking wait"`, `sync` `"starts a goroutine"`, `testing` `"allocation counters"`, `testing` `"goroutines"`, `testing` `"go test driver internals"`, `testing` `"fuzzing"`, `time` `"channels"`, `time` `"tz database"`, `time` `"tz database parser (code size)"`), and append `miscMemberGroups...` after `osMemberGroups...` in `excluded_members.go`'s `init()` (adds 82 new keys; cumulative entries: 272 + 82 = **354**).
    - Read-only verification command: `node -e 'import("./src/typechecker/stdlib/excluded.js").then(m => console.log(JSON.stringify([...m.EXCLUDED_STDLIB_MEMBERS.entries()].slice(272, 354), null, 2)))'` (dumps all 82 entries `path/filepath.Abs`..`time.LoadLocationFromTZData`).
    - Gotchas: `"path/filepath"` expands each of its 8 names into BOTH `path/filepath.<name>` AND `filepath.<name>` (16 keys); `time.After` and `testing.T.TempDir` are already in the 26 seed entries so they stay at their seed indices (index 2 and index 15) and are NOT duplicated; `time.Ticker.C`/`Reset`/`Stop` are new keys appended in `"channels"` group position.
    - Non-goals: `"Unicode table size"` lands in Task 7.
  - Test: add `TestExcludedMembersMisc` in `internal/types/stdlib/excluded_test.go` — `len(EXCLUDED_STDLIB_MEMBERS) >= 354`, `EXCLUDED_STDLIB_MEMBERS[2].Name == "time.After"` (kept at seed index), `ExcludedStdlibMember("path/filepath.Walk") -> ("file system", true)`, `ExcludedStdlibMember("filepath.Walk") -> ("file system", true)`, `ExcludedStdlibMember("testing.AllocsPerRun") -> ("allocation counters", true)`, `ExcludedStdlibMember("testing.F.Fuzz") -> ("fuzzing", true)`, `ExcludedStdlibMember("time.Ticker.Reset") -> ("channels", true)`, `ExcludedStdlibMember("time.LoadLocation") -> ("tz database", true)`, `ExcludedStdlibMember("time.LoadLocationFromTZData") -> ("tz database parser (code size)", true)`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 7: `"Unicode table size"` member exclusions (`internal/types/stdlib/excluded_members_unicode.go`)
  - Files: `internal/types/stdlib/excluded_members_unicode.go`, `internal/types/stdlib/excluded_members.go`, `internal/types/stdlib/excluded_test.go`
  - Spec:
    - Package `stdlib` (layer 8).
    - JS anchors: `src/typechecker/stdlib/excluded.js` (`EXCLUDED_MEMBER_GROUPS["Unicode table size"].unicode`, 257 names: `"Adlam"` … `"Zs"`).
    - Add unexported `var unicodeMemberGroups = []memberGroup{{reason: "Unicode table size", pkg: "unicode", names: []string{...}}}` in `excluded_members_unicode.go`, and append `unicodeMemberGroups...` last in `excluded_members.go`'s `init()` (cumulative entries: 354 + 257 = **611**, matching JS `EXCLUDED_STDLIB_MEMBERS.size`).
    - Read-only verification command: `node --input-type=module -e 'import { EXCLUDED_STDLIB_MEMBERS } from "./src/typechecker/stdlib/excluded.js"; const u = [...EXCLUDED_STDLIB_MEMBERS].filter(([,r]) => r === "Unicode table size").map(([k]) => k.slice(8)); console.log(u.length, JSON.stringify(u))'`.
    - Gotchas: preserve exact JS order (`"Adlam"` first, `"Zs"` last); do NOT include `unicode.` prefix in `names`.
    - Non-goals: no universe or web types (Tasks 8–13).
  - Test: add `TestExcludedMembersUnicode` in `internal/types/stdlib/excluded_test.go` — `len(unicodeMemberGroups) == 1 && len(unicodeMemberGroups[0].names) == 257`, final exact `len(EXCLUDED_STDLIB_MEMBERS) == 611`, `EXCLUDED_STDLIB_MEMBERS[610] == Excluded{Name: "unicode.Zs", Reason: "Unicode table size"}`, `ExcludedStdlibMember("unicode.Adlam") -> ("Unicode table size", true)`, `ExcludedStdlibMember("unicode.White_Space") -> ("Unicode table size", true)`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass

### Universe, Built-In Namespaces & Web Type Constructors

- [ ] Task 8: `Global`/`TypeDef`/`BuiltinNamespace` and universe skeleton (`internal/types/stdlib/universe.go`)
  - Files: `internal/types/stdlib/universe.go`, `internal/types/stdlib/universe_test.go`
  - Spec:
    - Package `stdlib` (layer 8; imports `github.com/seriva/gofront/internal/types` at layer 8).
    - JS anchors: `src/typechecker/stdlib/index.js` (`universeTypeNames`, `setupGlobals`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `ANY` | `types.ANY` (`internal/types/universe.go`) |
      | `{ kind: "builtin", name }` | `&types.Builtin{Name: name}` (`internal/types/types.go`) |
      | `BROWSER_GLOBALS`, `ES_BUILTIN_GLOBALS` | `BROWSER_GLOBALS`, `IsESBuiltinGlobal(name)` (`internal/types/stdlib/host.go`, Task 1) |
    - Exact exported types & functions:
      - `type GlobalKind uint8` with `const ( GlobalValue GlobalKind = iota; GlobalBuiltin; GlobalWeb; GlobalType )`
      - `type Global struct { Name string; Kind GlobalKind; Type types.Type }`
      - `type TypeDef struct { Name string; Type types.Type }`
      - `type BuiltinNamespace struct { Path string; NS *types.Namespace }`
      - `func Globals() []Global`: emits the 59 `BROWSER_GLOBALS` in order (`GlobalValue` when `IsESBuiltinGlobal(g)` else `GlobalWeb`, `Type: types.ANY`), then the 18 builtins in exact order (`append`, `len`, `cap`, `make`, `delete`, `print`, `println`, `panic`, `recover`, `new`, `copy`, `error`, `min`, `max`, `clear`, `complex`, `real`, `imag`) with `Kind: GlobalBuiltin`, `Type: &types.Builtin{Name: name}` (77 entries in Task 8; Task 13 appends the 13 `GlobalType` web defs → 90).
      - `func TypeDefs() []TypeDef`: returns `[]TypeDef{}` (non-nil empty slice) until Task 13 wires `webTypeDefs()`.
      - `func UniverseTypeNames() []string`: allocates `out := make([]string, 0, len(defs))` over `TypeDefs()` (non-nil empty slice until Task 13).
      - `func BuiltinNamespaces() []BuiltinNamespace`: returns `[]BuiltinNamespace{}` until Tasks 9–10 wire `gofront/shared` and `gofront/simd`.
    - Gotchas: `Globals()` returns a fresh slice per call; `TypeDefs()`, `UniverseTypeNames()`, and `BuiltinNamespaces()` return non-nil slices (never `nil`, so JSON serialization never emits `null`).
    - Non-goals: `shared`, `simd`, and `web` wiring land in Tasks 9, 10, and 13.
  - Test: `internal/types/stdlib/universe_test.go` — `Globals()` has at least 77 entries whose first 59 are the `BROWSER_GLOBALS` (18 `GlobalValue` ES builtins + 41 `GlobalWeb` web API globals) followed by the 18 `GlobalBuiltin` in exact order `append` … `imag` with `types.TypeStr(g.Type) == "?"` for every `GlobalBuiltin`; `TypeDefs()`, `UniverseTypeNames()`, and `BuiltinNamespaces()` are non-nil (do NOT assert `len == 0` or exact `len(Globals()) == 77` here so Tasks 9, 10, and 13 stay green without rewriting this test); `node scripts/check-go-layers.js` passes for `internal/types/stdlib` → `internal/types`.
  - Done when: `go test -v ./internal/types/stdlib`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 9: `gofront/shared` (`internal/types/stdlib/shared.go`)
  - Files: `internal/types/stdlib/shared.go`, `internal/types/stdlib/universe.go`, `internal/types/stdlib/shared_test.go`
  - Spec:
    - Package `stdlib` (layer 8; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/typechecker/stdlib/shared.js` (`SHARED_KINDS`, `setupSharedGlobals`, `sharedInfo`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `FLOAT32`, `FLOAT64`, `INT`, `INT8`, `INT16`, `INT32`, `UINT8`, `UINT16`, `UINT32` | `types.FLOAT32`, ..., `types.UINT32` (`internal/types/universe.go`) |
      | `new Map(...)` | `jscompat.NewOrderedMap[string, V]()` (`internal/jscompat/ordered.go`) |
      | `{ kind: "named"|"shared"|"func"|"namespace" }` | `&types.Named{}`, `&types.Shared{}`, `&types.Func{}`, `&types.Namespace{}` (`internal/types/types.go`) |
    - Exact exported types, vars & functions:
      - `type SharedKind struct { Name string; Elem types.Type; Ctor string; Bytes int; Key string }`
      - `var SHARED_KINDS = []SharedKind{...}` (exact **8** entries in JS order: `Float32`/`FLOAT32`/`Float32Array`/`4`/`f32`, `Float64`/`FLOAT64`/`Float64Array`/`8`/`f64`, `Int8`/`INT8`/`Int8Array`/`1`/`i8`, `Int16`/`INT16`/`Int16Array`/`2`/`i16`, `Int32`/`INT32`/`Int32Array`/`4`/`i32`, `Uint8`/`UINT8`/`Uint8Array`/`1`/`u8`, `Uint16`/`UINT16`/`Uint16Array`/`2`/`u16`, `Uint32`/`UINT32`/`Uint32Array`/`4`/`u32`).
      - `func SharedInfo(t types.Type) (SharedKind, bool)`: unwraps at most **1** `*types.Named` hop (`if n, ok := t.(*types.Named); ok { t = n.Underlying }`); checks `sh, ok := t.(*types.Shared); if !ok { return SharedKind{}, false }`; looks up `sh.Shared` in unexported `sharedKindsByName map[string]SharedKind`.
      - `func SharedNamespace() *types.Namespace`: returns fresh `&types.Namespace{Name: "shared", Members: members, Kinds: kinds, BuiltinPath: "gofront/shared"}`. For each `info` in `SHARED_KINDS`: builds `sh := &types.Shared{Elem: info.Elem, Shared: info.Name, Methods: jscompat.NewOrderedMap[string, *types.Func]()}`, `t := &types.Named{Name: "shared." + info.Name, Underlying: sh}`, sets `sh.Methods.Set("Subarray", &types.Func{Params: []types.Type{types.INT, types.INT}, Returns: []types.Type{t}})`, inserts `members.Set(info.Name, t)` + `kinds.Set(info.Name, "type")`, then `members.Set("New"+info.Name, &types.Func{Params: []types.Type{types.INT}, Returns: []types.Type{t}})` + `kinds.Set("New"+info.Name, "func")` (16 members total).
    - Wire `"gofront/shared"` into `BuiltinNamespaces()` in `internal/types/stdlib/universe.go` (returning `[]BuiltinNamespace{{Path: "gofront/shared", NS: SharedNamespace()}}`).
    - Gotchas: `Subarray` returns the exact enclosing `*types.Named` pointer `t`; `SharedNamespace()` returns fresh objects on every call; NEVER bind `shared` in `Globals()` or `TypeDefs()`.
    - Non-goals: `gofront/simd` lands in Task 10.
  - Test: `internal/types/stdlib/shared_test.go` — all 8 `SHARED_KINDS` entries (`Elem`, `Ctor`, `Bytes`, `Key`), `SharedInfo(nil) -> (_, false)`, `SharedInfo(INT) -> (_, false)`, `SharedInfo` on `shared.Float32` (`*Named`) and its underlying `*Shared` returns `Float32` entry, 2-hop `*Named` returns `false`, `SharedNamespace()` has 16 members & 16 kinds in order, `BuiltinPath == "gofront/shared"`, `Simd == false`, `Subarray` returns identical `*types.Named` pointer, fresh pointer per `SharedNamespace()` call, `BuiltinNamespaces()` contains `"gofront/shared"`, `"shared"` absent from `Globals()`/`TypeDefs()`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 10: `gofront/simd` (`internal/types/stdlib/simd.go`)
  - Files: `internal/types/stdlib/simd.go`, `internal/types/stdlib/universe.go`, `internal/types/stdlib/simd_test.go`
  - Spec:
    - Package `stdlib` (layer 8; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/typechecker/stdlib/simd.js` (`setupSimdGlobals`).
    - Existing Go dependencies: `types.BOOL`, `types.FLOAT32`, `types.INT`, `*types.Named`, `*types.SIMD`, `*types.Func`, `*types.Slice`, `*types.Namespace`, `jscompat.NewOrderedMap`, `SharedNamespace()` (Task 9).
    - Exact exported signature: `func SimdNamespace(sharedNs *types.Namespace) *types.Namespace`:
      - Builds fresh `f32x4Type` (`&types.Named{Name: "simd.F32x4", Underlying: &types.SIMD{SIMD: "F32x4", Elem: types.FLOAT32, Lanes: 4, Methods: ...}}`) with exact **27** methods in JS order (`Add`, `Sub`, `Mul`, `Div`, `Min`, `Max`, `MulAdd`, `Neg`, `Abs`, `Sqrt`, `Floor`, `Ceil`, `Trunc`, `RoundToEven`, `Dot3`, `Dot4`, `Sum`, `Lane`, `WithLane`, `Splat`, `Swizzle`, `Equal`, `NotEqual`, `Less`, `LessEqual`, `Greater`, `GreaterEqual`).
      - Builds fresh `mask32x4Type` (`&types.Named{Name: "simd.Mask32x4", Underlying: &types.SIMD{SIMD: "Mask32x4", Elem: types.BOOL, Lanes: 4, Methods: ...}}`) with exact **9** methods in JS order (`And`, `Or`, `Xor`, `AndNot`, `Not`, `Any`, `All`, `Bits`, `Lane`).
      - Reads `var sharedFloat32 types.Type; if sharedNs != nil { sharedFloat32, _ = sharedNs.Members.Get("Float32") }` (shares exact pointer with `sharedNs`!).
      - Registers exact **11** members in JS order: `F32x4` (`"type"`), `Mask32x4` (`"type"`), `Select`, `Shuffle`, `NewF32x4`, `Splat`, `LoadF32x4`, `LoadF32x4Slice`, `StoreF32x4Slice`, `Pad4`, `StoreF32x4` (all 9 funcs `"func"`).
      - Returns `&types.Namespace{Name: "simd", Members: members, Kinds: kinds, Simd: true, BuiltinPath: "gofront/simd"}`.
    - Update `BuiltinNamespaces()` in `internal/types/stdlib/universe.go`: `sharedNs := SharedNamespace(); return []BuiltinNamespace{{Path: "gofront/shared", NS: sharedNs}, {Path: "gofront/simd", NS: SimdNamespace(sharedNs)}}`.
    - Gotchas: `StoreF32x4` and `StoreF32x4Slice` MUST have empty `Returns: nil` (matching JS `returns: []`, printing `func(...) void` via `types.TypeStr`); `LoadF32x4`/`StoreF32x4` param 0 MUST be the exact pointer from `sharedNs.Members.Get("Float32")`; NEVER bind `simd` in `Globals()` or `TypeDefs()`.
    - Non-goals: WebGL/TypedArray definitions land in Tasks 11–13.
  - Test: `internal/types/stdlib/simd_test.go` — `F32x4` has 27 methods and `Mask32x4` has 9 methods with exact `types.TypeStr` signatures, all 11 namespace members in order (`Simd == true`, `BuiltinPath == "gofront/simd"`), `StoreF32x4` and `StoreF32x4Slice` have `len(Returns) == 0`, `LoadF32x4.Params[0] == sharedFloat32` and `StoreF32x4.Params[0] == sharedFloat32` by pointer equality, `BuiltinNamespaces()` returns `[gofront/shared, gofront/simd]` sharing `Float32` pointer, `"simd"` absent from `Globals()`/`TypeDefs()`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 11: WebGL constants (`internal/types/stdlib/webgl_constants.go`)
  - Files: `internal/types/stdlib/webgl_constants.go`, `internal/types/stdlib/webgl_test.go`
  - Spec:
    - Package `stdlib` (layer 8; zero external imports).
    - JS anchors: `src/typechecker/stdlib/web.js` (`WEBGL2_ONLY_CONSTANTS`, `WEBGL_CONSTANTS_LIST`).
    - Exact unexported vars & helper (consumed by Task 13 `web.go`):
      - `var webgl2OnlyConstants = []string{"UNIFORM_BUFFER", "HALF_FLOAT", "RGBA8", "RGBA32F"}` (4 entries in exact JS order) + lookup map `isWebGL2OnlyConstant`.
      - `var webglConstantsList = []string{...}` (**76** constant names in exact `WEBGL_CONSTANTS_LIST` order: `"ARRAY_BUFFER"` … `"FRAMEBUFFER_COMPLETE"`).
    - Read-only verification command: `node --input-type=module -e 'import { readFileSync } from "node:fs"; const src = readFileSync("./src/typechecker/stdlib/web.js", "utf8"); const m = src.match(/WEBGL_CONSTANTS_LIST = \{([\s\S]*?)\};/); const keys = [...m[1].matchAll(/([A-Z0-9_]+):/g)].map(x => x[1]); console.log(keys.length, JSON.stringify(keys))'`.
    - Gotchas: only the constant names are needed for type-checking (every constant has type `types.INT` in `web.js`); preserve exact JS key order.
    - Non-goals: WebGL methods and context structs land in Tasks 12–13.
  - Test: `internal/types/stdlib/webgl_test.go` — `len(webglConstantsList) == 76`, `len(webgl2OnlyConstants) == 4`, every `webgl2OnlyConstants` entry exists in `webglConstantsList`, counting non-WebGL2-only entries yields `72`, first entry is `"ARRAY_BUFFER"`, last entry is `"FRAMEBUFFER_COMPLETE"`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 12: WebGL methods & function-type helpers (`internal/types/stdlib/webgl_methods.go`)
  - Files: `internal/types/stdlib/webgl_methods.go`, `internal/types/stdlib/webgl_test.go`
  - Spec:
    - Package `stdlib` (layer 8; imports Go stdlib `strings`, `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/typechecker/stdlib/web.js` (`func`, `optLast`, `WEBGL2_ONLY_METHODS`, `createWebGLMethods`).
    - Existing Go dependencies: `types.{ANY,BOOL,FLOAT64,INT,STRING,VOID}`, `*types.Func`, `jscompat.NewOrderedMap`.
    - Exact unexported vars & helpers (consumed by Task 13 `web.go`):
      - `func webFunc(params, returns []types.Type, variadic bool) *types.Func`: when `returns == nil`, sets `returns = []types.Type{types.VOID}`; returns `&types.Func{Params: params, Returns: returns, Variadic: variadic}`.
      - `func optLast(params, returns []types.Type) *types.Func`: returns `webFunc(params, returns, true)`.
      - `var webgl2OnlyMethods = []string{"VertexAttribIPointer", "DrawArraysInstanced", "DrawElementsInstanced", "CreateVertexArray", "BindVertexArray", "DeleteVertexArray"}` (6 entries in exact JS order) + lookup map `isWebGL2OnlyMethod`.
      - `func lowerFirst(s string) string`: `if s == "" { return "" }`; returns `strings.ToLower(s[:1]) + s[1:]` (ASCII method names). Register camel-case alias matching `src/typechecker/stdlib/web.js` `createWebGLMethods`: `if camel := lowerFirst(name); camel != name { methods.Set(camel, fn) }`.
      - `func createWebGLMethods(isWebGL2 bool) *jscompat.OrderedMap[string, *types.Func]`: registers all 78 base methods (skipping the 6 `webgl2OnlyMethods` when `!isWebGL2`) in exact `src/typechecker/stdlib/web.js` order; for each registered method `name`, inserts `name` AND `lowerFirst(name)` pointing to the same `*types.Func` (`144` entries for WebGL1, `156` entries for WebGL2).
    - Read-only verification command (dumps all **78** base methods with exact `(name, typeStr, variadic)` signatures — NOT just names!): `node --input-type=module -e 'import { setupGlobals } from "./src/typechecker/stdlib/index.js"; import { ANY, typeStr } from "./src/typechecker/types.js"; let gl2; setupGlobals({ define(){}, defineLazy(){}, defineBuiltin(){}, defineType(n, t){ if (n === "WebGL2RenderingContext") gl2 = t; } }, new Map(), () => ANY); const rows = [...gl2.underlying.methods].filter(([k]) => k[0] >= "A" && k[0] <= "Z").map(([k, m]) => [k, typeStr(m), Boolean(m.variadic)]); console.log(rows.length, JSON.stringify(rows))'`.
    - Gotchas: `webFunc(params, nil, false)` defaults `Returns` to `[types.VOID]` (NOT empty slice, unlike `simd.go`!); `TexImage2D` has 9 params (`INT×8, ANY`) with `Variadic: true` (`webFunc(..., []types.Type{types.VOID}, true)`); `VertexAttribIPointer` has 5 `INT` params (NOT 6 like `VertexAttribPointer`).
    - Non-goals: `ArrayBuffer`, `DataView`, TypedArrays, and WebGL context types land in Task 13.
  - Test: extend `internal/types/stdlib/webgl_test.go` — `createWebGLMethods(false).Len() == 144`, `createWebGLMethods(true).Len() == 156`, every `webgl2OnlyMethods` PascalCase & camelCase entry absent from WebGL1 and present in WebGL2, `TexImage2D` has 9 params, `Variadic == true`, returns `[VOID]`, `BufferData` and `bufferData` share the same `*types.Func` pointer, `CreateBuffer` returns `[ANY]`, `Flush` has 0 params and returns `[VOID]`.
  - Done when: `go test -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 13: `ArrayBuffer`, `DataView`, TypedArrays, WebGL contexts, and universe wiring (`internal/types/stdlib/web.go`)
  - Files: `internal/types/stdlib/web.go`, `internal/types/stdlib/universe.go`, `internal/types/stdlib/web_test.go`
  - Spec:
    - Package `stdlib` (layer 8; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/typechecker/stdlib/web.js` (`buildArrayBufferType`, `buildDataViewType`, `buildTypedArrayType`, `setupWebGlobals`).
    - Existing Go dependencies (Tasks 11–12): `webglConstantsList`, `webgl2OnlyConstants`, `isWebGL2OnlyConstant`, `webgl2OnlyMethods`, `webFunc`, `optLast`, `lowerFirst`, `createWebGLMethods`, `jscompat.NewOrderedMap`, `jscompat.NewOrderedSet`, `types.*` singletons.
    - Exact unexported builders in `internal/types/stdlib/web.go`:
      - `buildArrayBufferType() *types.Named`: `Interface{Name: "ArrayBuffer", Fields: {"byteLength": INT}, Methods: {"slice": optLast([INT, INT], [named])}}`.
      - `buildDataViewType(arrayBuffer *types.Named) *types.Named`: `Fields`: `buffer`, `byteLength`, `byteOffset`; 16 `Methods` (`getInt8`..`getFloat64`, `setInt8`..`setFloat64`, exact `webFunc` vs `optLast` matching `web.js`).
      - `buildTypedArrayType(name string, elem types.Type, arrayBuffer *types.Named) *types.Named`: `Fields`: `buffer`, `byteLength`, `byteOffset`, `length`; `Interface{Name: name, Fields, Methods, ElemType: elem, IsTypedArray: true}`; `Methods`: `subarray` (`optLast([INT, INT], [named])`), `slice` (`optLast([INT, INT], [named])`), `set` (`optLast([ANY, INT], [VOID])`).
      - `webTypeDefs() []TypeDef`: builds `arrayBuffer`, `dataView`, all **9** TypedArrays in exact JS order (`Float32Array`/`FLOAT32`, `Float64Array`/`FLOAT64`, `Int8Array`/`INT8`, `Int16Array`/`INT16`, `Int32Array`/`INT32`, `Uint8Array`/`UINT8`, `Uint16Array`/`UINT16`, `Uint32Array`/`UINT32`, `Uint8ClampedArray`/`UINT8`), `WebGLRenderingContext` (`Fields`: 72 WebGL1 constants mapped to `INT`; `Methods`: `createWebGLMethods(false)`; `IsOpen: true`; `Excluded`: `jscompat.NewOrderedSet[string]()` with 4 `webgl2OnlyConstants` then 6×2 `webgl2OnlyMethods` PascalCase + camelCase = 16 entries), and `WebGL2RenderingContext` (`Fields`: 76 constants mapped to `INT`; `Methods`: `createWebGLMethods(true)`; `IsOpen: true`; `Excluded: nil`). Returns all **13** `TypeDef`s in exact JS order.
    - Wire `webTypeDefs()` into `internal/types/stdlib/universe.go`:
      - `TypeDefs()` returns `webTypeDefs()`.
      - `Globals()` appends `Global{Name: td.Name, Kind: GlobalType, Type: td.Type}` for each `td` in `webTypeDefs()` (bringing total `Globals()` count to **90**).
    - Gotchas: `Uint8ClampedArray` uses `types.UINT8`; `DataView` and all 9 TypedArrays MUST share the exact same `arrayBuffer` `*types.Named` pointer for `"buffer"`; `ArrayBuffer.slice` and `TypedArray.{subarray,slice}` MUST return their enclosing `*types.Named` pointer itself; `WebGL2RenderingContext.Underlying.(*types.Interface).Excluded` MUST be `nil`.
    - Non-goals: daemon RPC and JS parity harness land in Tasks 14–15.
  - Test: `internal/types/stdlib/web_test.go` — `len(TypeDefs()) == 13`, `UniverseTypeNames()` equals `["ArrayBuffer","DataView","Float32Array","Float64Array","Int8Array","Int16Array","Int32Array","Uint8Array","Uint16Array","Uint32Array","Uint8ClampedArray","WebGLRenderingContext","WebGL2RenderingContext"]`, `len(Globals()) == 90` with last 13 having `Kind == GlobalType`, `DataView` and all 9 TypedArrays share exact `arrayBuffer` pointer in `"buffer"`, `Uint8ClampedArray` has `ElemType == types.UINT8` and `IsTypedArray == true`, `ArrayBuffer.slice` / `Float32Array.subarray` / `Float32Array.slice` return enclosing `*types.Named` pointer, `WebGLRenderingContext` has 72 fields, 144 methods, `IsOpen == true`, `Excluded.Len() == 16`, `WebGL2RenderingContext` has 76 fields, 156 methods, `IsOpen == true`, `Excluded == nil`.
  - Done when: `go test -race -count=5 -v ./internal/types/stdlib` and `go vet . ./cmd/... ./internal/...` pass

### Daemon RPC & JS Parity Gate

- [ ] Task 14: `"stdlibTables"` daemon RPC (`internal/daemon/handlers.go`)
  - Files: `internal/daemon/handlers.go`, `internal/daemon/handlers_test.go`
  - Spec:
    - Package `daemon` (layer 1; imports Go stdlib `bytes`, `encoding/json`, plus `github.com/seriva/gofront/internal/types` and `github.com/seriva/gofront/internal/types/stdlib` at layer 8 — downward edges).
    - Existing Go dependencies (`01-prep/10` Task 9 + `02-frontend/02`–`03`): `Server.Register`, `Options`, `RegisterBaseline`, `RPCError`, `ErrKindUsage`; `stdlib.{STDLIB_PACKAGES,VALID_TARGETS,INTRINSICS,NATIVES,FMT_PRINT_FUNCS,BROWSER_GLOBALS,ES_BUILTIN_GLOBALS,JS_RESERVED_GLOBALS,JS_BUILTIN_CLASSES,EXCLUDED_STDLIB_PACKAGES,EXCLUDED_STDLIB_MEMBERS,SHARED_KINDS,UniverseTypeNames,Globals,BuiltinNamespaces,GlobalValue,GlobalWeb,GlobalBuiltin,GlobalType}`, `types.TypeStr`.
    - Register `"stdlibTables"` inside `RegisterBaseline(s, opts)`:
      - Params validation: if `len(bytes.TrimSpace(params)) > 0`, unmarshal into `var raw map[string]any` — return `&RPCError{Kind: ErrKindUsage, Message: ...}` on invalid JSON (empty/omitted or `{}` succeeds).
      - Exact JSON response structs (all slices non-nil so empty never marshals as `null`; typed structs keep nested key order 100% deterministic):
        ```go
        type sharedKindJSON struct {
            Elem  string `json:"elem"`
            Ctor  string `json:"ctor"`
            Bytes int    `json:"bytes"`
            Key   string `json:"key"`
        }
        type builtinNamespaceJSON struct {
            Name        string      `json:"name"`
            BuiltinPath string      `json:"builtinPath"`
            Simd        bool        `json:"simd"`
            Kinds       [][2]string `json:"kinds"`
            Members     [][2]string `json:"members"`
        }
        type webTypeShapeJSON struct {
            Fields       [][2]string `json:"fields"`
            Methods      [][3]any    `json:"methods"` // [name, typeStr, variadic]
            ElemType     string      `json:"elemType"`
            IsTypedArray bool        `json:"isTypedArray"`
            IsOpen       bool        `json:"isOpen"`
            Excluded     []string    `json:"excluded"`
        }
        type simdTypeShapeJSON struct {
            SIMD    string   `json:"simd"`
            Elem    string   `json:"elem"`
            Lanes   int      `json:"lanes"`
            Methods [][3]any `json:"methods"` // [name, typeStr, variadic]
        }
        type stdlibTablesResult struct {
            StdlibPackages         []string    `json:"stdlibPackages"`
            ValidTargets           []string    `json:"validTargets"`
            Intrinsics             [][2]string `json:"intrinsics"`
            Natives                []string    `json:"natives"`
            FmtPrintFuncs          []string    `json:"fmtPrintFuncs"`
            BrowserGlobals         []string    `json:"browserGlobals"`
            ESBuiltinGlobals       []string    `json:"esBuiltinGlobals"`
            JSReservedGlobals      []string    `json:"jsReservedGlobals"`
            JSBuiltinClasses       []string    `json:"jsBuiltinClasses"`
            ExcludedStdlibPackages [][2]string `json:"excludedStdlibPackages"`
            ExcludedStdlibMembers  [][2]string `json:"excludedStdlibMembers"`
            SharedKinds            [][2]any    `json:"sharedKinds"`
            TypeNames              []string    `json:"typeNames"`
            Universe               [][3]string `json:"universe"`
            BuiltinNamespaces      [][2]any    `json:"builtinNamespaces"`
            WebTypeShapes          [][2]any    `json:"webTypeShapes"`
            SimdTypeShapes         [][2]any    `json:"simdTypeShapes"`
        }
        ```
        - `sharedKinds` entry: `[2]any{sk.Name, sharedKindJSON{Elem: types.TypeStr(sk.Elem), Ctor: sk.Ctor, Bytes: sk.Bytes, Key: sk.Key}}`.
        - `universe` entry: `[3]string{g.Name, kindStr, types.TypeStr(g.Type)}` where `GlobalValue -> "var"`, `GlobalWeb -> "web"`, `GlobalBuiltin -> "builtin"`, `GlobalType -> "type"`.
        - `builtinNamespaces` entry: `[2]any{bn.Path, builtinNamespaceJSON{Name: bn.NS.Name, BuiltinPath: bn.NS.BuiltinPath, Simd: bn.NS.Simd, Kinds: kindsPairs, Members: memberPairs}}` where `kindsPairs` is `[][2]string` from `bn.NS.Kinds.Entries()` and `memberPairs` is `[][2]string` (`[e.Key, types.TypeStr(e.Value)]`) from `bn.NS.Members.Entries()`.
        - `webTypeShapes` entry: for each `td` in `stdlib.TypeDefs()`, unwrap `iface := td.Type.(*types.Named).Underlying.(*types.Interface)` and emit `[2]any{td.Name, webTypeShapeJSON{Fields: ..., Methods: ..., ElemType: elemStr, IsTypedArray: iface.IsTypedArray, IsOpen: iface.IsOpen, Excluded: excludedSlice}}` (with `elemStr = ""` when `iface.ElemType == nil`, else `types.TypeStr(iface.ElemType)`; every slice non-nil `[]T{}`).
        - `simdTypeShapes` entry: for `k` in `["F32x4", "Mask32x4"]` from the `"gofront/simd"` `BuiltinNamespace`, unwrap `s := m.(*types.Named).Underlying.(*types.SIMD)` and emit `[2]any{k, simdTypeShapeJSON{SIMD: s.SIMD, Elem: types.TypeStr(s.Elem), Lanes: s.Lanes, Methods: ...}}`.
    - Gotchas: use typed structs (never `map[string]any`) for nested objects so `-count=5` is byte-identical; `types.TypeStr(&types.Builtin{Name: ...})` returns `"?"` matching JS.
    - Non-goals: do NOT add `"tokenize"` RPC yet (`02-frontend/04`).
  - Test: `internal/daemon/handlers_test.go` — invoke `"stdlibTables"` with `{}` and omitted params, verify all 17 JSON keys exist, verify exact counts (`stdlibPackages: 2`, `validTargets: 3`, `intrinsics: 44`, `natives: 97`, `fmtPrintFuncs: 13`, `browserGlobals: 59`, `esBuiltinGlobals: 18`, `jsReservedGlobals: 37`, `jsBuiltinClasses: 35`, `excludedStdlibPackages: 141`, `excludedStdlibMembers: 611`, `sharedKinds: 8`, `typeNames: 13`, `universe: 90` with `18 "var"`, `41 "web"`, `18 "builtin"`, `13 "type"`, `builtinNamespaces: 2`, `webTypeShapes: 13` with `WebGLRenderingContext` 72 fields / 144 methods / 16 excluded and `WebGL2RenderingContext` 76 fields / 156 methods / 0 excluded, `simdTypeShapes: 2` with `F32x4` 27 methods and `Mask32x4` 9 methods), verify invalid JSON params return `ErrKindUsage`, and assert `-count=5` produces byte-identical JSON.
  - Done when: `go test -race -count=5 ./internal/daemon` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 15 (Frontier): JS parity test (stdlib tables section) and `plan-paths.test.js` exemption cleanup
  - Files: `test/unit/compiler/go-lexer-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (plus any table typo fixes in `internal/types/stdlib/` or `internal/daemon/handlers.go` surfaced by parity diffs)
  - Spec:
    - Model tier: **Frontier** (first cross-language JS↔Go parity gate in `02-frontend`, comparing 17 tables / 1,800+ entries including every WebGL/DataView/TypedArray/SIMD method signature; diagnose and fix any surfaced JS↔Go table diff at its root in `internal/types/stdlib/` or `internal/daemon/handlers.go`).
    - Create `test/unit/compiler/go-lexer-parity.test.js` (ESM, using `section`, `test`, `assertEqual` from `../helpers.js` and `callGoSync` from `../go-bridge.js`).
    - JS side builder (`buildJsStdlibTables()`):
      - Reads `STDLIB_PACKAGES`, `VALID_TARGETS`, `INTRINSICS`, `NATIVES`, `FMT_PRINT_FUNCS`, `BROWSER_GLOBALS`, `ES_BUILTIN_GLOBALS`, `JS_RESERVED_GLOBALS`, `JS_BUILTIN_CLASSES`, `ANY`, `typeStr` from `../../../src/typechecker/types.js`; `EXCLUDED_STDLIB_PACKAGES`, `EXCLUDED_STDLIB_MEMBERS` from `../../../src/typechecker/stdlib/excluded.js`; `SHARED_KINDS` from `../../../src/typechecker/stdlib/shared.js`; `setupGlobals`, `universeTypeNames` from `../../../src/typechecker/stdlib/index.js`.
      - Calls `setupGlobals(stub, typesMap, () => ANY)` with a recording stub scope `{ define(n, t) { push([n, "var", typeStr(t)]); }, defineLazy(n, _fn, fb) { push([n, "web", typeStr(fb)]); }, defineBuiltin(n, t) { push([n, "builtin", typeStr(t)]); }, defineType(n, t) { push([n, "type", typeStr(t)]); typeDefs.push([n, t]); } }` to build `universe` and `webTypeShapes` (`typeDefs.map(([n, t]) => [n, { fields: [...(t.underlying.fields ?? [])].map(([k, v]) => [k, typeStr(v)]), methods: [...(t.underlying.methods ?? [])].map(([k, m]) => [k, typeStr(m), Boolean(m.variadic)]), elemType: t.underlying._elemType ? typeStr(t.underlying._elemType) : "", isTypedArray: Boolean(t.underlying._isTypedArray), isOpen: Boolean(t.underlying._isOpen), excluded: [...(t.underlying._excluded ?? [])] }])`), and maps the returned `namespaces` `Map` (`gofront/shared`, `gofront/simd`) to `builtinNamespaces` plus `simdTypeShapes` (`["F32x4", "Mask32x4"].map((k) => { const u = namespaces.get("gofront/simd").members[k].underlying; return [k, { simd: u.simd, elem: typeStr(u.elem), lanes: u.lanes, methods: [...u.methods].map(([mn, m]) => [mn, typeStr(m), Boolean(m.variadic)]) }]; })`).
      - Maps `SHARED_KINDS` to `Object.entries(SHARED_KINDS).map(([k, v]) => [k, { elem: typeStr(v.elem), ctor: v.ctor, bytes: v.bytes, key: v.key }])`.
    - Calls `const goTables = callGoSync("stdlibTables", {})`, asserts the exact set of 17 top-level keys matches, and compares `JSON.stringify(goTables[key])` vs `JSON.stringify(jsTables[key])` for every key individually so any mismatch names the exact table and entry.
    - In `test/unit/compiler/plan-paths.test.js`: remove `test/unit/compiler/go-lexer-parity.test.js` from `EXEMPT` for `plans/v3.0.0/02-frontend/03-stdlib-type-tables-plan.md`, `plans/v3.0.0/02-frontend/04-go-lexer-plan.md`, and `plans/v3.0.0/02-frontend/05-templ-lexer-plan.md` (otherwise `findStaleExempt` fails `plan-paths.test.js`).
    - Gotchas: format `go-lexer-parity.test.js` and `plan-paths.test.js` with Biome tabs/double-quotes (`npm run check`); do NOT close the Go bridge manually inside a test (let `worker.js` / `run.js` handle teardown).
    - Non-goals: `tokenize` parity sections belong to `02-frontend/04` and `02-frontend/05`.
  - Test: `node test/unit/run.js compiler/go-lexer-parity.test.js compiler/plan-paths.test.js` — zero diffs across all 17 tables (`stdlibPackages`, `validTargets`, `intrinsics`, `natives`, `fmtPrintFuncs`, `browserGlobals`, `esBuiltinGlobals`, `jsReservedGlobals`, `jsBuiltinClasses`, `excludedStdlibPackages`, `excludedStdlibMembers`, `sharedKinds`, `typeNames`, `universe`, `builtinNamespaces`, `webTypeShapes`, `simdTypeShapes`) and zero stale exemptions in `plan-paths.test.js`.
  - Done when: `node test/unit/run.js compiler/go-lexer-parity.test.js compiler/plan-paths.test.js`, `go test -race -count=5 ./internal/types/stdlib/... ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
