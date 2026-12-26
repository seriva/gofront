# Linking, Caches, Embedded Stdlib & Compiler DAG in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-lowering-analyses-and-synthesis-plan.md](01-lowering-analyses-and-synthesis-plan.md). Split from the original lowering-and-linking plan; ports ~3,700 JS LOC across `src/link/{parse-cache,package-cache,pkg-names,type-names,under-dir}.js`, the check/lower half of `src/link/stdlib.js`, the pure-AST/unit-registration helpers from `src/link/wasm.js` (`lowerStdlibRefs`, `registerWasmUnit`, `registerPackageUnit`), the check/lower DAG of `src/compiler.js` (incl. `//go:embed` resolver at `:228-455` and Layer-2 `resolver.Checker` adapter), and `log`/TTY primitives from `src/cli/colors.js` into `internal/diag`. (`src/link/import-errors.js` lives in `02-frontend/07b`; `src/link/sourcemap.js`, `src/link/user-js.js`, and JS emission move to Stage `05-js-backend`; WASM linking/facade/hooks in `src/link/wasm.js` move to `07-wasm-backend/04`.) Prerequisite for [01-js-backend-core-and-statements-plan.md](../05-js-backend/01-js-backend-core-and-statements-plan.md) and [01-wasm-ir-encoder-wat-and-types-plan.md](../07-wasm-backend/01-wasm-ir-encoder-wat-and-types-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks). **Model tier:** Frontier.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/diag`, `internal/link` (caches, mangling, `//go:embed`, `Emitter` interface, check/lower stdlib loader), and `internal/compiler` (multi-package DAG, cycle diagnostics, `x_test` splitting, test driver injection) with race-safe caching and zero backend imports until `05-js-backend/02` and `07-wasm-backend/04` inject real `EmitJS` / `LinkWasm` implementations.

**Done means:**
- `go test -race -count=5 ./internal/diag/... ./internal/link/... ./internal/compiler/...` passes with zero races.
- `node test/unit/run.js compiler/go-lower-link-parity.test.js` confirms parity across reachability sets, embed manifests, cycle errors, and cache hit/eviction invariants on all `stdlib/` and `example/` packages.
- `GOFRONT_COMPILER=both GOFRONT_PARITY_STAGE=lower node test/unit/run.js types/ language/ builtins/ stdlib/` passes: every helper-routed test's lowered AST and `LowerResult` (boxing, escape, ownership, captures, bounds/nil-check marks, assign order, `DeferOwners`, synthesized `fmt`/`json`/`errors.As` code, reachability) match the JS compiler's, serialized in the `01-prep/01–03` format. This is the only gate that checks `04-lowering/01`'s analyses before codegen; without it a wrong analysis first shows up as a JS output diff in `05-js-backend/02`.
- `03-checker/02`'s temporary `internal/daemon/check_load.go` is deleted; `check` and `lower` run on the cached DAG.
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `internal/diag` logging/TTY, `ParseCache`/`PackageCache`, `under_dir`, `pkg_names`/`type_names`, `//go:embed` (`src/compiler.js:228-455`), `Emitter` interface (incl. JS dead-decl sweep & `extraFmtHooks` seams), check/lower `stdlib.go` (incl. `GENERATORS` order, `fmtKinds`, `dotImportMessage`), `stdlib_refs.go` (`lowerStdlibRefs`/`registerWasmUnit`/`registerPackageUnit` from `src/link/wasm.js`), multi-package DAG + Layer-2 `resolver.Checker` adapter + `resolveDeclaredTarget`/`resolvePackageTarget`/`checkImportTargets`, `x_test` splitting, daemon `lower`/`resolveGraph`/`embedResolve` RPCs + parity gate, `plan-paths.test.js` exemption cleanup | `internal/diag/`, `internal/link/`, `internal/compiler/`, `internal/daemon/handlers.go`, `test/unit/compiler/{go-lower-link-parity,plan-paths}.test.js` | |
| **Excluded: moved / deferred** | `import-errors.js` (`02-frontend/07b`); `sourcemap.js`, `user-js.js`, `EmitJS` (Stage `05-js-backend`); WASM linking/facade/hooks in `src/link/wasm.js`, `LinkWasm` (`07-wasm-backend/04`); JS-host `checkWasmRuntime`/`validateWasm` (locked option a: zero Node in Go `build`) | Avoids layer cycles and keeps backend wiring in backend plans | |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/link/package-cache.js` (369L), `src/link/parse-cache.js` (92L), `src/link/pkg-names.js` (149L), `src/link/type-names.js` (175L), `src/link/under-dir.js` (19L), check/lower half of `src/link/stdlib.js` (**943L**, +70L), `lowerStdlibRefs`/`registerWasmUnit`/`registerPackageUnit` from `src/link/wasm.js` (459L total, ~75L moved here), check/lower DAG of `src/compiler.js` (**1,751L**, +218L; incl. `//go:embed` at `:228-455`), `log` from `src/cli/colors.js` (81L) | `wc -l src/link/*.js src/compiler.js` |
| Link → backend & `link/wasm.js` helpers | `src/link/stdlib.js` imports `src/backend/js/index.js` and `src/link/wasm.js`; `buildStdlibPackage` (`:375`) and `installLazyBodies` (`:222`) MUST call `lowerStdlibRefs` (`wasm.js:431-459`), `emitStdlibPackage` (`:685`) calls `registerWasmUnit` (`:35-40`), and `compileFiles` (`compiler.js:1484,1553`) calls `registerPackageUnit` (`:46-61`) — pure AST/unit-registration helpers with zero WASM backend deps. Go uses an `Emitter` interface (incl. seam for `sweepDeadDeclarations` + `extraFmtHooks`) so `internal/link` stays decoupled until `05-js-backend/02` and `07-wasm-backend/04` | Read of `src/link/stdlib.js:51,222,375,629,685` and `src/link/wasm.js:35-61,431-459` |
| v2.3.0 additions (`05`–`07`) | `stdlib.js`: `GENERATORS` order (`[generateJsonCodecs, generateErrorsAs, generateFmtFormatters]` so `decodesAny` flows), `checkGeneratedGo` marks `ast._fmtKinds` & `d._generated = true` (for `generatedInitsFirst`), `dotImportMessage`, `extraFmtHooks` & `sweepDeadDeclarations` on non-WASM builds. `compiler.js`: `x_test` splitting (`pkgKey`, `syntheticDeps`, `ensureDep`, `memoryPrograms`, `parseMemoryDriver`), `resolveDeclaredTarget`/`resolvePackageTarget`/`checkImportTargets` (deferred from `02-frontend/07b`), passing `checker` to `prepareLoweredPrograms`, computing `unit.fmtKinds` (forcing `["KFloat", "KComplex"]` on test builds). Pin exact JS line checklists after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/link/stdlib.js src/compiler.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **`internal/diag` (Layer 8):** `log` and color/TTY detection shared by `internal/compiler`, `internal/link`, and `06-cli-core/01`'s `internal/cli/colors.go`.
- **Race-safe caches (`internal/link`):** `ParseCache` and `PackageCache` guarded by `sync.RWMutex`, immutable snapshots, length-prefixed SHA-256 `SummaryHash`, `EvictUnder(dir)` (wired into `01-prep/04` daemon's `evictCaches` callback).
- **`Emitter` interface (`internal/link/emitter.go`):** `EmitJS` and `LinkWasm` implemented and injected by `05-js-backend/02` and `07-wasm-backend/04`.
- **External `x_test` splitting & driver injection:** `internal/compiler/testing.go` splits `<pkg>_test` into a second package importing the package under test, reports Go's `found packages A (a.go) and B (b.go)` for mixed names, and injects `gofront_testmain_test.go`.

### 2. Invariants & Safety Bounds
- `internal/link` and `internal/compiler` sit at Layer 2 (`compiler → link|resolver|dts`, `link → resolver|dts`); `internal/diag` sits at Layer 8.
- Mangled names, DAG order, embed manifests, and cache signatures iterate source-ordered or sorted slices (`01-prep/04` *Deterministic output*).
- `//go:embed` rejects absolute paths, `\`, leading/trailing `/`, empty segments, `.`, `..`, and symlinks escaping package root.

### 3. Edge Cases & Error Handling
- Diamond imports compile once; cycles report the exact cycle path.
- `CompileError` vs `InternalCompilerError` strictly separated; panics wrapped with stack context.

---

## Implementation Tasks

- [ ] Task 1: Implement thread-safe `ParseCache`, `PackageCache`, and `under_dir.go` (`EvictUnder` wired into `01-prep/04` daemon in Task 7)
  - Files: `internal/link/parse_cache.go`, `internal/link/package_cache.go`, `internal/link/under_dir.go`
  - Test: `internal/link/cache_test.go` (mirrors `test/unit/compiler/package-cache.test.js`, length-prefixed `SummaryHash`, `EvictUnder`, `-race`)
  - Done when: `go test -race ./internal/link -run Cache` passes
- [ ] Task 2: Port `pkg_names.go` and `type_names.go`
  - Files: `internal/link/pkg_names.go`, `internal/link/type_names.go`
  - Test: `internal/link/names_test.go` (collision mangling, dot-import renaming, deterministic order)
  - Done when: `go test -count=5 ./internal/link -run Names` passes
- [ ] Task 3: Port `//go:embed` glob/containment resolver
  - Files: `internal/link/embed.go`
  - Test: `internal/link/embed_test.go` (mirrors `test/unit/compiler/embed-glob.test.js` and `embed-resolve.test.js`)
  - Done when: escapes, symlinks outside root, and invalid globs are rejected cleanly
- [ ] Task 4: Port check/lower half of `internal/link/stdlib.go`, `stdlib_refs.go` (`lowerStdlibRefs`, `registerWasmUnit`, `registerPackageUnit` from `src/link/wasm.js:35-61,431-459`), and `Emitter` interface (incl. JS dead-decl sweep & `extraFmtHooks` seams)
  - Files: `internal/link/stdlib.go`, `internal/link/stdlib_refs.go`, `internal/link/emitter.go`
  - Test: `internal/link/stdlib_test.go` (embedded/disk stdlib, single-pass checking, `GENERATORS` order `json`→`errors.As`→`fmt` passing `decodesAny`, `fmtKinds` & `_generated` metadata for `generatedInitsFirst`, `dotImportMessage`, target propagation, `checkGeneratedGo`, fake `Emitter`)
  - Done when: checking/lowering cases of `test/unit/compiler/stdlib-go.test.js` pass
- [ ] Task 5: Port `internal/diag` and multi-package DAG orchestrator in `internal/compiler` (incl. Layer-2 `resolver.Checker` adapter replacing `internal/daemon/check_load.go`, `resolveDeclaredTarget`/`resolvePackageTarget`, `checkImportTargets`, passing `checker` to `PrepareLoweredPrograms`, `unit.fmtKinds` incl. `["KFloat","KComplex"]` on test builds)
  - Files: `internal/diag/diag.go`, `internal/compiler/compiler.go`, `internal/compiler/errors.go`, `internal/compiler/files.go`
  - Test: `internal/diag/diag_test.go`, `internal/compiler/compiler_test.go` (mirrors `import-cycles.test.js`, `packages.test.js`, `internal-errors.test.js`)
  - Done when: `CheckAll` and DAG lowering pass for all `example/` projects
- [ ] Task 6: Add `x_test` external test-package splitting & driver injection (`pkgKey` with `\0x_test`/`\0testmain`, `syntheticDeps`, `ensureDep`, `memoryPrograms`, `parseMemoryDriver`)
  - Files: `internal/compiler/testing.go`
  - Test: `internal/compiler/testing_test.go` (`<pkg>_test`, mixed package error, in-memory driver)
  - Done when: `go test -race ./internal/compiler` passes
- [ ] Task 7: Expose `lower`, `resolveGraph`, and `embedResolve` RPCs in `internal/daemon`; move `check` onto the DAG and wire `EvictUnder` in `cmd/gofront/main.go`
  - Files: `internal/daemon/handlers.go`, `cmd/gofront/main.go`, delete `internal/daemon/check_load.go` (`03-checker/02`)
  - Test: `internal/daemon/handlers_test.go` (`lower` takes the compile methods' `{ files | dir | source, options }` params and returns per package `{ diagnostics, info, lowered, lowerResult }` in the `01-prep/01–03` `side-tables-json` format; `check` results unchanged after the move)
  - Done when: daemon returns structured reachability, embed manifest, DAG, and side-table payloads
- [ ] Task 8: Add `test/unit/compiler/go-lower-link-parity.test.js`
  - Files: `test/unit/compiler/go-lower-link-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/compiler/go-lower-link-parity.test.js` from `EXEMPT`)
  - Test: `node test/unit/run.js compiler/go-lower-link-parity.test.js compiler/plan-paths.test.js`
  - Done when: parity passes across all `stdlib/` and `example/` packages
- [ ] Task 9: `lower` parity stage over the helper-routed unit suites
  - Files: `test/unit/helpers.js` (only if the `01-prep/05` Task 4 wrapper needs the new `lower` result shape)
  - Test: `GOFRONT_COMPILER=both GOFRONT_PARITY_STAGE=lower node test/unit/run.js types/ language/ builtins/ stdlib/`
  - Done when: 100% pass rate except `test/unit/go-divergences.json` entries with stage `"lower"`, each backed by a reason
- [ ] Task 10: Run `-race` concurrency soak across caches and compiler DAG
  - Files: `internal/compiler/race_test.go`
  - Test: `go test -race -count=3 ./internal/link/... ./internal/compiler/...`
  - Done when: zero data races under parallel check/lower compilation of all 6 `example/` projects
