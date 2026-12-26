# WASM Linker, Boundary Facade, Optimize & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [03-wasm-builtins-maps-simd-and-stdlib-plan.md](03-wasm-builtins-maps-simd-and-stdlib-plan.md). Split from the original WASM backend plan; ports ~5,438 JS LOC across `src/link/wasm.js` (459L; `lowerStdlibRefs`/`registerWasmUnit`/`registerPackageUnit` already ported in `04-lowering/02`), the WASM-linking half of `src/link/stdlib.js`, and `src/backend/wasm/{boundary,glue,optimize}.js`. Completes 100% dual-target compiler parity! Prerequisite for [01-cli-dev-server-test-runner-and-parity-plan.md](../08-release/01-cli-dev-server-test-runner-and-parity-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split `boundary.js` (4,596L) into `≤150 Go prod LOC` tasks (sequential `≤15`-task plans if >15 tasks). **Model tier:** Frontier.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Finish `boundary.go` (replacing `boundary.js:4487`'s lookbehind regex with an RE2-safe scan), `boundary_errors.go`, `glue.go`, `optimize.go`, and `internal/link/wasm.go`, wire `LinkWasm` into `internal/link/stdlib.go`, `internal/compiler`, and `cmd/gofront` / `internal/cli/build.go` (activating WASM in `06-cli-core/01`), and prove 100% dual-target parity across helper-routed `test/unit/wasm/*.test.js` compiles, helper-routed `test/unit/` suites, `difffuzz --targets js,both,wasm`, the 3 helper-routed WASM perf benchmarks, and Playwright `test/e2e/hybrid.spec.js`.

**Done means:**
- `go test -race -count=5 ./internal/backend/wasm/... ./internal/link/...` passes; compiling `example/hybrid` 5 times produces byte-identical `app.wasm`, WAT, facade JS, and source maps.
- Helper-routed compiles across all 32 `test/unit/wasm/*.test.js` files and dual-target `test/unit/` suites pass under `GOFRONT_COMPILER=both` (diffs allowed only via `test/unit/go-divergences.json`; direct-`src/` white-box assertions in 16 of the 32 files are covered by Go `*_test.go` in `07-wasm-backend/01–04`).
- `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js,both,wasm` reports zero new mismatches vs Go.
- `GOFRONT_COMPILER=go` runs of the 3 helper-routed WASM perf scripts (`test/perf/fmt-bench.js`, `test/perf/json-bench.js`, `test/perf/stdlib-bench.js`) stay within budgets (direct-`src/` scripts `raycast-bench.js`, `particle-bench.js`, `bce-mathx.js`, and full `bundle-size.js` cut over in `08-release/03` Task 2; JS `bundle-size.js` cases already verified in `06-cli-core/01` Task 10).
- Playwright `test/e2e/hybrid.spec.js` (testing `example/hybrid` + `gofront/shared`) passes when built with `GOFRONT_GO_BIN`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Multi-package WASM linker (`FMT_KIND_HOOKS`/`extraFmtKinds`/`_unitKey`), `LinkWasm` wiring (incl. `cmd/gofront`/`internal/cli/build.go`), boundary facade (live `__var_X`/`__set_X`, handle `__ref` identity, non-struct method owners, `GoError`, typed panic values via `__panic_val` + `errout`/`anyout`, full `any` crossing table incl. `Symbol.for("gofront.*")` map tags), `glue.go`, `optimize.go` (native `wasm-opt` + Node `binaryen` fallback, zero Node in `build`), daemon `compileWasm`/hybrid RPC, `GOFRONT_GO_BIN` in `scripts/build-examples.js`, dual-target gate, `plan-paths.test.js` exemption cleanup | `internal/link/wasm.go`, `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/cli/build.go`, `cmd/gofront/main.go`, `internal/backend/wasm/{boundary,boundary_errors,glue,optimize}.go`, `internal/daemon/handlers.go`, `scripts/build-examples.js`, `test/unit/wasm/go-wasm-parity.test.js`, `test/unit/compiler/plan-paths.test.js` | |
| **Excluded: runtime / platform** | Embedding Binaryen C++/WASM or CGo | Zero-CGo static binary invariant | Native `wasm-opt` + Node `binaryen` helper preserves existing behavior |
| **Excluded: deferred** | CLI commands and npm packaging | Handled in Stages `06-cli-core` and `08-release` | |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/wasm/boundary.js` (**4,596L**, +1,125L), `src/link/wasm.js` (**459L**, +80L net; ~75L pure-AST/unit helpers ported in `04-lowering/02`), `src/backend/wasm/optimize.js` (238L), `src/backend/wasm/glue.js` (145L), WASM linking in `src/link/stdlib.js` (**943L**) → **5,438L** excl. `stdlib.js` | `wc -l` audit on `383e69e2` |
| Regex incompatibility | `src/backend/wasm/boundary.js:4487` uses lookbehind `/(?<![\w.])main\./g`, unsupported by Go's RE2 `regexp`; must be written as an explicit scan or capture group + prefix check | `grep -rnE '\(\?[=!<]|\\[1-9]' src/backend/wasm/ src/link/wasm.js` |
| v2.3.0 additions (`05`–`07`) | `src/link/wasm.js` (`8d7c1888`, `990f914d`): `FMT_KIND_HOOKS`/`makeFmtHookProgram`/`buildWasmFmtHooks`/`extraFmtKinds` + `_unitKey` tagging. `src/link/stdlib.js`: `linksWasm` skips `sweepDeadDeclarations`; `fmtKinds` propagated on `userUnits`. `boundary.js`: `Symbol.for("gofront.*")` map tags & null-proto nil maps (`9484a9f5`), `WASM_IMPORTS_JS` (`testing_capture_*`, `fmt_ptr_id`, `print_text`, `slice_text`, `complex_text`, `strconv_shortest`), `Number.isInteger` any-in routing, narrow slices & colliding map forms (`goForms`), handle identity in structs/arrays/`any`, value-form error round-tripping, `panicsCrossError`/`panicsCrossTyped`. Module-level mutable state traps: `activeClassifyNamed` (`boundary.js:236`) and `_nativeWasmOptAvailable`/`_npmWasmOptPath` (`optimize.js:30-31`). Pin exact line ranges & split `boundary.js` after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/backend/wasm/boundary.js src/link/wasm.js` |
| E2E & perf script reality | `test/e2e/shared.spec.js` is the pure-JS Todo CRUD spec (does NOT run on `example/hybrid` or test `gofront/shared`); only `test/e2e/hybrid.spec.js` tests `example/hybrid` + `gofront/shared`. 16 of 32 `test/unit/wasm/*.test.js` files import `src/` directly. `test/perf/{fmt-bench,json-bench,stdlib-bench}.js` test WASM via `helpers.js` (honoring `GOFRONT_COMPILER=go`); `bce-mathx.js`, `raycast-bench.js`, `particle-bench.js`, and `bundle-size.js` bypass `helpers.js` | Read of `playwright.config.js:19-47`, `test/e2e/shared.spec.js`, `test/perf/*.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **Multi-package linker (`internal/link/wasm.go`):** Links all `wasm`/`both` packages into one `app.wasm` (reusing `lowerStdlibRefs`/`registerWasmUnit`/`registerPackageUnit` ported in `04-lowering/02`; blank `_` methods are already skipped by `07-wasm-backend/03` `compile.go`), adds `FMT_KIND_HOOKS`/`makeFmtHookProgram`/`buildWasmFmtHooks`/`extraFmtKinds` + `_unitKey` tagging, and skips `SweepDeadDeclarations` in `internal/link/stdlib.go` when `linksWasm` is true while propagating `fmtKinds`.
- **Boundary facade (`boundary.go`, `boundary_errors.go`):** Live `__var_X`/`__set_X` WASM exports + JS `get X()`/`set X(v)` accessors, handle `__ref` identity (incl. inside structs/arrays/`any`), method owners for named non-struct types, `GoError` with lazy `Unwrap()` & `__type`, typed panic values (plain `Error` with `__gfp = true` and `pv = { v }` via `__panic_val` + `errout`/`anyout` — no `GoPanic` class), full `any` crossing table (`Symbol.for("gofront.*")` map tags, null-proto nil maps, `Number.isInteger` routing, colliding `goForms`), `complex64`/`complex128` rejection, `WASM_IMPORTS_JS` (`testing_capture_*`, `fmt_ptr_id`, `print_text`, `slice_text`, `complex_text`, `strconv_shortest`), and per-compile `activeClassifyNamed` (zero package-level mutable state).
- **RE2-safe `main.` stripping:** Explicit scan with boundary unit tests covering `main.X`, `xmain.X`, `pkg.main.X`, and start of string.
- **Optimizer (`optimize.go`):** Reuses `encode.InjectGoFrontSection` (`07-wasm-backend/01`) and `shared.IsGoFrontWasm` (`05-js-backend/01`); race-safe `sync.Once`/injectable tool detection; prefers native `wasm-opt` on `PATH` and falls back to `binaryen/bin/wasm-opt` (then `08-release/02` Task 2 adds `helpers/wasm-opt.mjs`), preserving `-ism`/`-osm` source maps. Under locked option (a), production `optimize.go` relies on `wasm-opt`'s own validation + `IsGoFrontWasm` with zero Node call for native `wasm-opt`.

### 2. Invariants & Safety Bounds
- Facade member order and export order come from source-ordered or sorted slices (`01-prep/04` *Deterministic output*); use `jscompat.Stringify` (`boundary.js` has 14 `JSON.stringify` sites), `jscompat.OrderedMap`/`OrderedSet`, and `jscompat.FormatNumber`/`ToFixed` (`optimize.js:225`).
- `IsGoFrontWasm` custom section is always preserved across optimization.

### 3. Edge Cases & Error Handling
- Missing `wasm-opt` on both `PATH` and `node_modules` yields a clear error only when `--wasm-opt` / release optimization is requested.
- WASM output needs Node 25+ (exnref exception handling; v2.3.0 [05-hardening-plan.md](../../v2.3.0/05-hardening-plan.md) user decision 2026-12-18). **Locked decision (2026-12-22 — option a):** production `gofront build` relies on the Go encoder's strict operand validation (`07-wasm-backend/01`) and skips V8 validation, so `gofront build` of `wasm` packages needs **no Node dependency at all**; the Node 25+ check (`MIN_WASM_NODE_MAJOR`, same message and `--js-only` hint) moves to where a module is executed (`gofront test`, `08-release/01`), while unit/E2E tests continue running `WebAssembly.validate` through Node. Documented in `docs/usage.md` and `CHANGELOG.md` (`08-release/03`).

---

## Implementation Tasks

Tasks ordered bottom-up (`boundary`/`glue` wired into `compile.go` BEFORE `internal/link/wasm.go` so there are zero forward dependencies).

- [ ] Task 1: Port `boundary.go` (marshalling, live `__var_X`/`__set_X` + `get`/`set`, non-struct method owners, `Symbol.for("gofront.*")` map tags, `Number.isInteger` any-in, `goForms`, `WASM_IMPORTS_JS`, per-compile `activeClassifyNamed`, RE2-safe `main.` stripping)
  - Files: `internal/backend/wasm/boundary.go`
  - Test: `internal/backend/wasm/boundary_test.go` (incl. `main.X`, `xmain.X`, `pkg.main.X`, start of string, `complex64`/`complex128` rejection)
  - Done when: facade bindings match v2.3.0 boundary contract
- [ ] Task 2: Port `boundary_errors.go` (`GoError` unwrap/type, value-form error round-trip, typed panic values with `__gfp`/`pv`), `glue.go`, and wire `options.Boundary` hooks into `compile.go`
  - Files: `internal/backend/wasm/boundary_errors.go`, `internal/backend/wasm/glue.go`, `internal/backend/wasm/compile.go`
  - Test: `internal/backend/wasm/boundary_errors_test.go` (mirrors `test/unit/wasm/boundary.test.js`)
  - Done when: `go test -race ./internal/backend/wasm/...` passes with `Boundary: true`
- [ ] Task 3: Port `internal/link/wasm.go` (incl. `FMT_KIND_HOOKS`/`makeFmtHookProgram`/`buildWasmFmtHooks`/`extraFmtKinds`, `_unitKey` tagging, reusing `lowerStdlibRefs`/`registerWasmUnit`/`registerPackageUnit` from `04-lowering/02`) and wire `LinkWasm` into `internal/link/stdlib.go` (`linksWasm` skipping `SweepDeadDeclarations`, `fmtKinds` propagation), `internal/compiler`, `internal/cli/build.go`, and `cmd/gofront/main.go`
  - Files: `internal/link/wasm.go`, `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/cli/build.go`, `cmd/gofront/main.go`
  - Test: `internal/link/wasm_test.go` (links `example/hybrid`, cross-target `fmt` hooks)
  - Done when: linked `app.wasm` validates, `gofront build example/hybrid` succeeds, and WASM cases of `stdlib-go.test.js` pass
- [ ] Task 4: Port `optimize.go` (reusing `encode.InjectGoFrontSection` & `shared.IsGoFrontWasm`; `sync.Once`/injectable native `wasm-opt` + Node `binaryen/bin/wasm-opt` fallback; zero Node validation call in production `optimize.go`)
  - Files: `internal/backend/wasm/optimize.go`
  - Test: `internal/backend/wasm/optimize_test.go` (flags, `-ism`/`-osm`, custom section preservation, missing `wasm-opt` error, Node `WebAssembly.validate` in test)
  - Done when: handles native and npm Binaryen paths cleanly
- [ ] Task 5: Verify optimized build parity on `example/hybrid`
  - Files: `internal/backend/wasm/optimize_test.go`
  - Test: optimizes `example/hybrid` and validates with `WebAssembly.validate`
  - Done when: mirrors `test/unit/wasm/optimize.test.js` and `test/unit/compiler/optimize-build.test.js`
- [ ] Task 6: Wire `compileWasm` & hybrid `compileFiles` in `internal/daemon` (enforcing `01-prep/05`'s contract: strip non-serializable `ast`, return base64 `wasm` + `stringTable`/`wat`/`sourceMap`/`facade`, map `CompileError` to `{ wasm: null, errors }` without throwing) and create `go-wasm-parity.test.js`
  - Files: `internal/daemon/handlers.go`, `test/unit/wasm/go-wasm-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/wasm/go-wasm-parity.test.js` from `EXEMPT`)
  - Test: `node test/unit/run.js wasm/go-wasm-parity.test.js compiler/plan-paths.test.js`
  - Done when: `GOFRONT_COMPILER=go` compiles and runs pure WASM and hybrid projects
- [ ] Task 7: Run helper-routed compiles across all 32 `test/unit/wasm/*.test.js` + dual-target unit suite under `GOFRONT_COMPILER=both`
  - Files: `test/unit/wasm/go-wasm-parity.test.js`
  - Test: `GOFRONT_COMPILER=both node test/unit/run.js wasm/ language/ builtins/ stdlib/`
  - Done when: 100% pass rate apart from `test/unit/go-divergences.json` entries (direct-`src/` white-box assertions in 16 of the 32 files covered by Go `*_test.go`)
- [ ] Task 8: Run full differential fuzzer, helper-routed WASM perf benchmarks & hybrid Playwright E2E
  - Files: `test/fuzz/gofront-run.js` (extend `05-js-backend/02` Task 12 to decode base64 `res.wasm` when `target === "wasm"`), `scripts/build-examples.js` (`GOFRONT_GO_BIN` builds `example/hybrid`)
  - Test: `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js,both,wasm`, `GOFRONT_COMPILER=go node test/perf/fmt-bench.js`, `GOFRONT_COMPILER=go node test/perf/json-bench.js`, `GOFRONT_COMPILER=go node test/perf/stdlib-bench.js`, `GOFRONT_GO_BIN=<built-binary> npx playwright test hybrid.spec.js`
  - Done when: zero fuzz mismatches, all 3 helper-routed WASM perf benchmarks green, and `hybrid.spec.js` passes (direct-`src/` perf scripts `raycast-bench.js`/`particle-bench.js`/`bce-mathx.js`/full `bundle-size.js` cut over in `08-release/03` Task 2)
