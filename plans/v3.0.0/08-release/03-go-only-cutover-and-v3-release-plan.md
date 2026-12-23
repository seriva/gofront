# Go-Only Cutover, Legacy JS Retirement & v3.0.0 Release — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Final plan of v3.0.0; follows [02-npm-packaging-and-release-ci-plan.md](02-npm-packaging-and-release-ci-plan.md). Cuts the repository over to Go as the sole compiler: switches all test harnesses, fuzzers, benchmarks, and build scripts to the Go binary/daemon, retires white-box JS tests whose coverage moved into Go `*_test.go`, removes migration-only parity scaffolding (ending `01-prep/04`'s *Port freeze*), deletes `src/`, updates quality gates, and publishes v3.0.0 docs & changelog. **Model tier:** Frontier.  
**Release note:** GoFront 3.0.0 ships the compiler and CLI as a native Go binary with embedded standard library, delivered seamlessly through npm for Linux, macOS, and Windows (`x64` and `arm64`) with no postinstall scripts. Internal JS compiler modules under `src/` are no longer shipped.  

---

## Goal

Cut the repository over to Go as the sole compiler and prepare the v3.0.0 release: switch all test harnesses, fuzzers, benchmarks, and build scripts to the Go binary/daemon unconditionally; retire the 89 white-box JS test files importing `src/` while keeping every behavioral/execution test; remove `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, and `test/unit/go-divergences.{js,json}`; delete the legacy JS compiler in `src/`; update architecture/lint/CI gates; and publish the v3.0.0 docs and changelog.

**Done means:**
- Legacy JS compiler files under `src/` are deleted, `test/unit/helpers.js` drives the Go daemon unconditionally, `test/unit/go-divergences.json`, `test/unit/go-divergences.js`, and `test/unit/side-tables-json.js` are deleted, `go test . ./cmd/... ./internal/... && npm test && npm run test:e2e && npm run check` pass 100%, and `package.json` is at `3.0.0` with `"bin": { "gofront": "bin/gofront.js" }` and `"files": ["bin/", "helpers/"]`.
- `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, `package.json` `check`, and `test/unit/compiler/plan-paths.test.js` match the Go-only repository layout.
- `AGENTS.md`, `README.md`, `docs/architecture.md`, `docs/usage.md`, and `CHANGELOG.md` describe GoFront 3.0.0 accurately, including **Breaking:** entries for retired internal `src/` imports.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go-only test harness cutover, white-box JS test retirement, deleting legacy `src/`, layer/lint/CI/plan-paths updates, v3.0.0 docs, `package.json` bump, `CHANGELOG.md` | `test/unit/helpers.js`, `test/fuzz/gofront-run.js`, `scripts/build-examples.js`, `scripts/run-test-tail.js`, `test/perf/*.js`, `test/unit/fast-tier.json`, delete `src/`, `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, `test/unit/compiler/plan-paths.test.js`, `docs/`, `AGENTS.md`, `README.md`, `package.json`, `CHANGELOG.md` | |
| **Excluded: deferred** | Re-introducing a public Node.js JS compiler API | GoFront is a CLI tool; internal `src/` imports are retired in 3.0.0 | Documented as a **Breaking:** note in `CHANGELOG.md` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| White-box JS tests | 89 of 216 `test/unit/**/*.test.js` files import `src/` directly (127 are pure black-box via `test/unit/helpers.js`) | `grep` audit of `test/unit/` |
| Current npm package | `package.json` ships `"files": ["src/", "stdlib/"]`, `"bin": { "gofront": "src/index.js" }` | Read of `package.json` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Root `package.json` Changes (v3.0.0)
- `"version": "3.0.0"`
- `"bin": { "gofront": "bin/gofront.js" }`
- `"files": ["bin/", "helpers/"]` (tiny tarball — `stdlib/` is embedded in the Go binary!)
- `"optionalDependencies"`: all 6 `@gofront/*` packages pinned to `"3.0.0"` plus existing `"binaryen"`.
- `"scripts.test"`: `"go test . ./cmd/... ./internal/... && node test/unit/run.js && node scripts/run-test-tail.js"`

#### B. End of Migration-Only Machinery
`01-prep/04`'s *Port freeze*, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, the `both` comparison, `01-prep/01–03`'s `keepSideTables`/`test/unit/side-tables-json.js` and `GOFRONT_FREEZE_AST` (the Go AST is immutable by type), the daemon's parity-only RPCs (`tokenize`, `parse`, `check`/`lower` side-table payloads) unless a remaining test uses them, and `test/unit/go-divergences.{js,json}` are removed after folding any remaining entries into plain test expectations or golden files (e.g. `test/unit/fixtures/wasm/golden.wat`). `GOFRONT_OUTPUT_SNAPSHOT` stays as a general refactoring gate.

### 2. Invariants & Safety Bounds
- `stdlib/` remains in the repo root (embedded into Go via `stdlib_embed.go` and maintained via `scripts/gen-pdq.js` and `scripts/gen-web-types.js`).
- Root `package.json` version and all 6 `@gofront/*` package versions stay strictly synchronized (`node scripts/stage-npm-packages.js --check`).
- Always pass `. ./cmd/... ./internal/...` (never `./...`) to `go test` at the repo root.

---

## Implementation Tasks

### Phase 1: Test harness & scripts cutover to Go-only
- [ ] Task 1.1: Switch `test/unit/helpers.js` and `test/fuzz/gofront-run.js` to Go unconditionally; remove parity-only scaffolding
  - Files: `test/unit/helpers.js`, `test/fuzz/gofront-run.js`, delete `test/unit/go-divergences.json`, `test/unit/go-divergences.js` & `test/unit/side-tables-json.js`
  - Test: fold any remaining divergence entries into plain expected values/golden files, then run `node test/unit/run.js`
  - Done when: zero references to legacy JS compiler, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, `GOFRONT_FREEZE_AST`, `keepSideTables`, or `test/unit/go-divergences.json` remain in unit/fuzz harnesses
- [ ] Task 1.2: Switch `scripts/build-examples.js`, `scripts/run-test-tail.js`, and `test/perf/*.js` to Go unconditionally
  - Files: `scripts/build-examples.js`, `scripts/run-test-tail.js`, `test/perf/*.js` (`test/perf/cli-speed.js` switches to its recorded JS baseline from `08-release/01` Task 3.4)
  - Test: `node scripts/build-examples.js && node scripts/run-test-tail.js && npm run test:e2e`
  - Done when: all build, perf, tail, and E2E scripts invoke the Go binary/daemon with zero JS-compiler fallback
- [ ] Task 1.3: Audit and retire white-box JS tests in `test/unit/compiler/` and `test/unit/parser/` (~39 files importing `src/`)
  - Files: white-box files under `test/unit/compiler/` and `test/unit/parser/` (keep every behavioral/execution test)
  - Test: record coverage mapping verifying every deleted file's assertions live in Go `*_test.go` or black-box Node tests; `node test/unit/run.js compiler/ parser/` passes
  - Done when: zero files under `test/unit/compiler/` or `test/unit/parser/` import from `src/`
- [ ] Task 1.4: Audit and retire white-box JS tests in `test/unit/types/`, `test/unit/wasm/`, and `test/unit/cli/` (~38 files importing `src/`)
  - Files: white-box files under `test/unit/types/`, `test/unit/wasm/`, and `test/unit/cli/` (keep every behavioral/execution test)
  - Test: record coverage mapping verifying every deleted file's assertions live in Go `*_test.go` or black-box Node tests; `node test/unit/run.js types/ wasm/ cli/` passes
  - Done when: zero files under `test/unit/types/`, `test/unit/wasm/`, or `test/unit/cli/` import from `src/`
- [ ] Task 1.5: Audit and retire remaining white-box JS tests (`builtins/`, `language/`, `stdlib/`, `fixtures/`, `helpers.js`)
  - Files: remaining white-box files under `test/unit/` importing `src/` (keep every behavioral/execution test)
  - Test: record coverage mapping verifying every deleted file's assertions live in Go `*_test.go` or black-box Node tests; `node test/unit/run.js` passes
  - Done when: zero test files anywhere under `test/unit/` import from `src/`
- [ ] Task 1.6: Update `npm test` & `test/unit/fast-tier.json`
  - Files: `package.json`, `test/unit/fast-tier.json`
  - Test: `npm test` runs `go test . ./cmd/... ./internal/... && node test/unit/run.js && node scripts/run-test-tail.js`
  - Done when: `npm test` passes completely with zero stale fast-tier entries

### Phase 2: Remove legacy JS compiler & update quality gates
- [ ] Task 2.1: Delete legacy JS compiler files under `src/`
  - Files: delete `src/` (after confirming zero remaining imports across `bin/`, `helpers/`, `scripts/`, `test/`)
  - Test: `go test . ./cmd/... ./internal/... && npm test && npm run build`
  - Done when: repo builds and tests cleanly with zero JS compiler code
- [ ] Task 2.2: Update `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, and `package.json` `check`
  - Files: `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, `package.json`
  - Test: `npm run check && lefthook run pre-commit`
  - Done when: gates cover Go (`gofmt`, `go vet`, `scripts/check-go-layers.js`), `stdlib/` (Sentrux), Biome (`bin/`, `helpers/`, `scripts/`, `test/`), and `gofront check example/...`
- [ ] Task 2.3: Update `test/unit/compiler/plan-paths.test.js` for the Go-only repo layout
  - Files: `test/unit/compiler/plan-paths.test.js`
  - Test: `node test/unit/run.js compiler/plan-paths.test.js`
  - Done when: plan-paths test passes cleanly

### Phase 3: Documentation, `AGENTS.md`, `README.md` & `CHANGELOG.md` for v3.0.0
- [ ] Task 3.1: Update `docs/architecture.md` and `docs/usage.md`
  - Files: `docs/architecture.md`, `docs/usage.md`
  - Test: verify every documented flag, embedded `stdlib/`, `@gofront/*` package, and `GOFRONT_BINARY_PATH` matches actual behavior; `docs/usage.md` states which commands still need Node when the binary is used without npm (GitHub Release asset or `GOFRONT_BINARY_PATH`): `gofront test` (runs bundles in Node/`jsdom`, Node 22.13+ for JS and 25+ for WASM), `prep`/`vendor` (`helpers/vendor.mjs`), and the `binaryen` fallback for `--wasm-opt`; `build` (both JS and WASM, per locked `07-wasm-backend/04` option (a))/`check`/`dev`/`init` run with zero Node dependency
  - Done when: zero stale Node-compiler instructions remain
- [ ] Task 3.2: Update `AGENTS.md` (Part 2) and `README.md`
  - Files: `AGENTS.md`, `README.md`
  - Test: run every command listed in `AGENTS.md` Part 2 and `README.md`
  - Done when: docs match the Go+thin-Node repository
- [ ] Task 3.3: Bump `package.json` to `3.0.0` and write `CHANGELOG.md` `3.0.0` release entry
  - Files: `package.json`, `CHANGELOG.md`
  - Test: `node scripts/stage-npm-packages.js --check && npm run check`
  - Done when: `CHANGELOG.md` has plain-prose `3.0.0` release notes including **Breaking:** entries for retired internal `src/` imports and any platform/Node notes
