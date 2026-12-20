# WASM Linker, Boundary Facade, Optimize & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [12-wasm-builtins-maps-simd-and-stdlib-plan.md](12-wasm-builtins-maps-simd-and-stdlib-plan.md). Split from the original WASM backend plan; ports ~4,200 JS LOC across `src/link/wasm.js` (379L), the WASM-linking half of `src/link/stdlib.js`, and `src/backend/wasm/{boundary,glue,optimize}.js`. Completes 100% dual-target compiler parity! Prerequisite for [14-cli-commands-minifier-and-assets-plan.md](14-cli-commands-minifier-and-assets-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.**  
**Release note:** Ports GoFront's multi-package WASM linker, JS↔WASM boundary facade (live package vars, handle identity, non-struct method owners, `GoError` unwrap/type, typed `GoPanic`), `wasm-opt` driver, and passes full dual-target parity, fuzz, perf, and hybrid Playwright E2E gates.  

---

## Goal

Finish `internal/link/wasm.go`, wire `LinkWasm` into `internal/link/stdlib.go` and `internal/compiler`, port `boundary.go` (replacing `boundary.js:3362`'s lookbehind regex with an RE2-safe scan), `glue.go`, and `optimize.go`, and prove 100% dual-target parity across all 32 `test/unit/wasm/*.test.js` suites, black-box `test/unit/`, `difffuzz --targets js,both,wasm`, the perf suite, and Playwright `hybrid.spec.js` + `shared.spec.js`.

**Done means:**
- `go test -race -count=5 ./internal/backend/wasm/... ./internal/link/...` passes; compiling `example/hybrid` 5 times produces byte-identical `app.wasm`, WAT, facade JS, and source maps.
- All 32 `test/unit/wasm/*.test.js` files and dual-target `test/unit/` suites pass under `GOFRONT_COMPILER=both` (diffs allowed only via `test/unit/go-divergences.json`).
- `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js,both,wasm` reports zero new mismatches vs Go.
- `test/perf/{zero-alloc,bce-mathx,bundle-size,raycast-bench,particle-bench}.js` stay within budgets.
- Playwright `test/e2e/hybrid.spec.js` and `test/e2e/shared.spec.js` pass when built with the Go binary.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Multi-package WASM linker, `LinkWasm` wiring, boundary facade (live vars, handle `__ref` identity, non-struct method owners, `GoError`, typed `GoPanic`, full `any` crossing table), `glue.go`, `optimize.go` (native `wasm-opt` + Node `binaryen` fallback), daemon `compileWasm`/hybrid RPC & full dual-target gate | `internal/link/wasm.go`, `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/backend/wasm/{boundary,boundary_errors,glue,optimize}.go`, `internal/daemon/handlers.go`, `test/unit/helpers.js`, `test/unit/wasm/go-wasm-parity.test.js` | |
| **Excluded: runtime / platform** | Embedding Binaryen C++/WASM or CGo | Zero-CGo static binary invariant | Native `wasm-opt` + Node `binaryen` helper preserves existing behavior |
| **Excluded: deferred** | CLI commands and npm packaging | Handled in Plans 14–16 | |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/wasm/boundary.js` (3,471L), `src/link/wasm.js` (379L), `src/backend/wasm/optimize.js` (238L), `src/backend/wasm/glue.js` (145L), WASM linking in `src/link/stdlib.js` | `wc -l` audit |
| Regex incompatibility | `src/backend/wasm/boundary.js:3362` uses lookbehind `/(?<![\w.])main\./g`, unsupported by Go's RE2 `regexp`; must be written as an explicit scan or capture group + prefix check | `grep -rnE '\(\?<[=!]' src` |
| v2.3.0 overlap | v2.3.0 heavily rewrites `boundary.js` (full `any` crossing, live package vars, non-struct method owners, `GoError`, `GoPanic`); `link/wasm.js`, `glue.js`, `optimize.js` are untouched | Audit of `plans/v2.3.0/05–06` |

---

## Approach

### 1. Architecture & Design Decisions
- **Multi-package linker (`internal/link/wasm.go`):** Links all `wasm`/`both` packages into one `app.wasm`; never exports blank `_` methods.
- **Boundary facade (`boundary.go`, `boundary_errors.go`):** Live `__get_X`/`__set_X` accessors, handle `__ref` identity, method owners for named non-struct types, `GoError` with lazy `Unwrap()` & `__type`, typed `GoPanic` via `anyout`, full `any` crossing table, `complex128` rejection.
- **RE2-safe `main.` stripping:** Explicit scan with boundary unit tests covering `main.X`, `xmain.X`, `pkg.main.X`, and start of string.
- **Optimizer (`optimize.go`):** Prefers native `wasm-opt` on `PATH`; falls back to invoking `node <helpers/wasm-opt.mjs>` (wired in Plan 16, or resolved `binaryen/bin/wasm-opt`), preserving `-ism`/`-osm` source maps and re-injecting `IsGoFrontWasm` custom section.

### 2. Invariants & Safety Bounds
- Facade member order and export order come from source-ordered or sorted slices (Plan 01 *Deterministic output*).
- `IsGoFrontWasm` custom section is always preserved across optimization.

### 3. Edge Cases & Error Handling
- Missing `wasm-opt` on both `PATH` and `node_modules` yields a clear error only when `--wasm-opt` / release optimization is requested.
- WASM output needs Node 25+ (exnref exception handling; v2.3.0 [05-hardening-plan.md](../v2.3.0/05-hardening-plan.md) user decision 2026-12-18). In v2.3.0 that check sits in `validateWasm` (`src/compiler.js`), which validates every built module with the host V8 and turns a rejection into an error. The Go binary has no V8, so **decide at refinement** (user decision needed): (a) recommended — production builds rely on the encoder's strict operand validation (Plan 10) and skip V8 validation, so `gofront build` of `wasm` packages no longer needs Node at all; the Node 25 check (`MIN_WASM_NODE_MAJOR`, same message and `--js-only` hint) moves to where a module is run (`gofront test`, Plan 15); unit/E2E tests keep `WebAssembly.validate` through Node; or (b) the Go binary spawns `node` to validate each build, keeping v2.3.0 behaviour at the cost of a Node dependency and a process per build. The decision changes the `validateWasm` row of the docs and the CHANGELOG.

---

## Implementation Tasks

### Phase 1: Multi-package WASM linker & boundary facade
- [ ] Task 1.1: Port `internal/link/wasm.go` and wire `LinkWasm` into `internal/link/stdlib.go` / `internal/compiler`
  - Files: `internal/link/wasm.go`, `internal/link/stdlib.go`, `internal/compiler/compiler.go`
  - Test: `internal/link/wasm_test.go` (links `example/hybrid`, blank methods never exported)
  - Done when: linked `app.wasm` validates and WASM cases of `stdlib-go.test.js` pass
- [ ] Task 1.2: Port `boundary.go` (marshalling, live package vars, non-struct method owners, RE2-safe `main.` stripping)
  - Files: `internal/backend/wasm/boundary.go`
  - Test: `internal/backend/wasm/boundary_test.go` (incl. `main.X`, `xmain.X`, `pkg.main.X`, start of string)
  - Done when: facade bindings match v2.3.0 boundary contract
- [ ] Task 1.3: Port `boundary_errors.go` (`GoError` unwrap/type, typed `GoPanic`) & `glue.go`
  - Files: `internal/backend/wasm/boundary_errors.go`, `internal/backend/wasm/glue.go`
  - Test: `internal/backend/wasm/boundary_errors_test.go` (mirrors `test/unit/wasm/boundary.test.js`)
  - Done when: `go test -race ./internal/backend/wasm/... ./internal/link/...` passes

### Phase 2: Binaryen/`wasm-opt` optimizer driver
- [ ] Task 2.1: Port `optimize.go` (native `wasm-opt` + Node `binaryen/bin/wasm-opt` fallback)
  - Files: `internal/backend/wasm/optimize.go`
  - Test: `internal/backend/wasm/optimize_test.go` (flags, `-ism`/`-osm`, custom section preservation, missing `wasm-opt` error)
  - Done when: handles native and npm Binaryen paths cleanly
- [ ] Task 2.2: Verify optimized build parity on `example/hybrid`
  - Files: `internal/backend/wasm/optimize_test.go`
  - Test: optimizes `example/hybrid` and validates with `WebAssembly.validate`
  - Done when: mirrors `test/unit/wasm/optimize.test.js` and `test/unit/compiler/optimize-build.test.js`

### Phase 3: Full dual-target parity, perf & hybrid E2E gate
- [ ] Task 3.1: Wire `compileWasm` & hybrid `compileFiles` in `internal/daemon` & `test/unit/helpers.js`
  - Files: `internal/daemon/handlers.go`, `test/unit/helpers.js`, `test/unit/wasm/go-wasm-parity.test.js`
  - Test: `node test/unit/run.js wasm/go-wasm-parity.test.js`
  - Done when: `GOFRONT_COMPILER=go` compiles and runs pure WASM and hybrid projects
- [ ] Task 3.2: Run ALL 32 `test/unit/wasm/*.test.js` + full black-box unit suite under `GOFRONT_COMPILER=both`
  - Files: `test/unit/wasm/go-wasm-parity.test.js`
  - Test: `GOFRONT_COMPILER=both node test/unit/run.js wasm/ language/ builtins/ stdlib/`
  - Done when: 100% pass rate apart from `test/unit/go-divergences.json` entries
- [ ] Task 3.3: Run full differential fuzzer, perf suite & hybrid Playwright E2E
  - Files: `test/fuzz/gofront-run.js`
  - Test: `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js,both,wasm`, `node test/perf/zero-alloc.js`, `node test/perf/bce-mathx.js`, `node test/perf/bundle-size.js`, `node test/perf/raycast-bench.js`, `node test/perf/particle-bench.js`, `npx playwright test hybrid.spec.js shared.spec.js`
  - Done when: zero fuzz mismatches, all perf/size budgets green, both E2E specs pass
