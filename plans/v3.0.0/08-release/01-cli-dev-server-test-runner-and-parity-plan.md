# CLI: Dev Server, Test Runner, Vendor Bridge & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-cli-commands-minifier-and-assets-plan.md](../06-cli-core/01-cli-commands-minifier-and-assets-plan.md) and [04-wasm-linker-boundary-optimize-and-parity-plan.md](../07-wasm-backend/04-wasm-linker-boundary-optimize-and-parity-plan.md). Split from the original CLI plan; ports ~2,039 JS LOC across `src/cli/{dev-server,test-runner,vendor}.js` and `src/index.js`. Prerequisite for [02-npm-packaging-and-release-ci-plan.md](02-npm-packaging-and-release-ci-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split Tasks 1 (`dev-server.js`, 402L), 4 (`test-runner.js`, 944L), and 5 (`vendor.js`, 480L) into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) before executing on `Qwen4 A3B`. **Model tier:** Qwen4 (once refined).  
**Release note:** Moves GoFront's pure-Go HTTP/SSE dev server and cross-platform file watcher (warm incremental rebuilds), `gofront test` runner (`Test`, `Benchmark`, `Example`, `x_test`, `--dom`), and `prep`/`vendor` Node helper into the Go binary, completing full CLI parity.  

---

## Goal

Complete `internal/cli` with:
1. Pure-Go `net/http` static/SPA `dev` server with `/_gofront/events` SSE, error overlay replay, CSS hot-update, path-escape guards, and zero-CGo cross-platform stat watcher keeping `PackageCache` warm in-process (**<35 ms** `gom`/`simple` JS gate, aim <10 ms; **<180 ms** `hybrid` JS+WASM gate — strict `<` per `test/perf/dev-rebuild.js:123`).
2. `gofront test` runner discovering `Test*`, `Benchmark*`, `Example*` (`// Output:` / `// Unordered output:`), `TestMain`, and `<pkg>_test`, spawning `node --input-type=module -` for V8/WasmGC/`jsdom` execution.
3. `helpers/vendor.mjs` bridge for `gofront prep`/`vendor` (consumer `rolldown`/`esbuild` + `@rolldown/plugin-node-polyfills`).
4. Full `cmd/gofront/main.go` dispatch and CLI + Playwright E2E parity gates.

**Done means:**
- `go test -race ./internal/cli/... ./cmd/gofront/...` passes.
- `node test/unit/run.js cli/go-cli-parity.test.js` passes across all 18 `test/unit/cli/*.test.js` scenarios (`toolchain.test.js` added in `05-hardening`).
- `GOFRONT_GO_BIN=<built-binary> node test/perf/dev-rebuild.js` meets every case's gate (`<35 ms` `gom`/`simple`, `<180 ms` `hybrid`).
- **Release speed target met** (Task 10, roadmap *Why & success measure*): cold `gofront check example/...` and cold `gofront build` of each `example/` project are at least 3× faster with the Go binary than with the JS CLI (`node src/index.js`, still present until `08-release/03`).
- All 6 examples build and parse-check cleanly with the Go binary, and `GOFRONT_GO_BIN=<built-binary> npm run test:e2e` passes all 7 spec files across 6 Playwright projects with zero `pageerror` or `console.error`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `dev_server.go`, `watcher.go`, `dev.go`, `devBuild` daemon RPC, `test_runner.go`, `vendor.go`, `helpers/vendor.mjs`, `cmd/gofront/main.go` dispatch, `test/unit/cli/go-cli-parity.test.js`, full build & E2E gate | `internal/cli/{dev_server,watcher,dev,test_runner,vendor}.go`, `helpers/vendor.mjs`, `cmd/gofront/main.go`, `internal/daemon/handlers.go`, `test/perf/dev-rebuild.js`, `scripts/build-examples.js`, `test/unit/cli/go-cli-parity.test.js` | |
| **In scope: target-specific** | Node subprocesses for `gofront test` (V8/WasmGC/`jsdom`) and `gofront prep`/`vendor` (`rolldown`/`esbuild`) | Reuses JS ecosystem tooling without reimplementing bundlers or V8 | |
| **Excluded: runtime / platform** | CGo OS file watchers (`fsnotify`) | Pure-Go polling/stat watcher (~100 ms interval) | Zero-CGo static binary invariant across Linux/macOS/Windows |
| **Excluded: deferred** | Thin npm launcher, 6-platform packaging, deleting legacy `src/` | Handled in `08-release/02–03` | |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/cli/vendor.js` (480L), `src/cli/test-runner.js` (**944L**, +485L), `src/cli/dev-server.js` (402L), `src/index.js` (**213L**, -5L) → **2,039L** total | `wc -l src/cli/*.js src/index.js` on `383e69e2` |
| Dev rebuild gates | `test/perf/dev-rebuild.js` `CASES`: `gom` & `simple` (`forceTarget: "js"`, `gateMs: 35`), `hybrid` (declared targets, `gateMs: 180`), timed in-process; `:123` fails on `r.medianMs >= r.gateMs` (strict `<`) | Read of `test/perf/dev-rebuild.js:123` |
| v2.3.0 additions (`05`–`07`) | `dev-server.js` and `vendor.js` are untouched. `src/cli/test-runner.js`: `06-hardening-2` added `Example*` comment-group scanning (`scanFuncBody`, `bodyCommentSpans`, `lastCommentGroup`, `isDirective`, `commentGroupText`, `OUTPUT_COMMENT_RE`, skipping `async`/generic/param/return-value examples) and `x_test` driver (`gofront_testmain`, duplicate `TestMain` rejection); **`07-runtime-speed-size` (`34d31640`, `8d7c1888`)** added `freeFmtAlias(programs)` + `var _ = <alias>.RegisterFloat()` / `var _ = <alias>.RegisterComplex()` to BOTH `generateTestDriver` and `generateXTestDriver`. `src/index.js` now dispatches via `parseCommandArgs` from `src/cli/flags.js`. Pin exact line ranges & split Task 4 after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/cli/test-runner.js src/index.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **`devBuild` daemon RPC:** Runs one warm rebuild against the daemon's `PackageCache` and returns elapsed milliseconds measured inside Go so `test/perf/dev-rebuild.js` times rebuild latency without spawning a process per iteration.
- **`vendor.go` + `helpers/vendor.mjs`:** Locates `helpers/vendor.mjs` via `GOFRONT_HELPERS_DIR` (executable-relative fallback in dev) and passes JSON config over stdin.
- **`cmd/gofront/main.go`:** Dispatch and exit codes only (Layer 0, zero business logic).

### 2. Invariants & Safety Bounds
- Every path containment check (`dev_server`, `vendor`) rejects `..`, absolute escapes, and symlinks outside project root on Linux, macOS, and Windows.
- `gofront test` enforces Node 25+ (`MIN_WASM_NODE_MAJOR`, `07-wasm-backend/04` *Edge Cases*) for WASM/both targets with v2.3.0's message, and Node 22.13+ (`engines.node`) for JS.

### 3. Edge Cases & Error Handling
- `EADDRINUSE` prints `port <n> already in use — try --port <number>` and exits `1`.
- `--dom` without `jsdom` prints exact install hint; invalid `-run` regex fails before compilation; `async Test*` + `TestMain` fails clearly.
- Windows CRLF in `// Output:` comments and `gofront.json` handled cleanly.

---

## Implementation Tasks

- [ ] Task 1: Port `dev_server.go` (HTTP static/SPA, SSE `/_gofront/events`, error overlay replay, CSS hot-update)
  - Files: `internal/cli/dev_server.go`
  - Test: `internal/cli/dev_server_test.go` (mirrors `test/unit/cli/dev-server.test.js`, 403 traversal/symlink, 405 methods, `EADDRINUSE`)
  - Done when: `go test -race ./internal/cli -run DevServer` passes
- [ ] Task 2: Implement cross-platform pure-Go stat watcher (`watcher.go`) & `dev.go`
  - Files: `internal/cli/watcher.go`, `internal/cli/dev.go`
  - Test: `internal/cli/watcher_test.go` (mirrors `dev-server-embed.test.js`, `incremental-build.test.js`)
  - Done when: watches `.go`, `.templ`, `.d.ts`, `//go:embed`, CSS, and assets without CGo
- [ ] Task 3: Add `devBuild` daemon RPC & run `test/perf/dev-rebuild.js` against Go
  - Files: `internal/daemon/handlers.go`, `test/perf/dev-rebuild.js`
  - Test: `GOFRONT_GO_BIN=<built-binary> node test/perf/dev-rebuild.js`
  - Done when: all 3 `CASES` pass their gates (`35 ms` `gom`/`simple`, `180 ms` `hybrid`)
- [ ] Task 4 (split at refinement — 944L): Port `test_runner.go` (`Test`, `Benchmark`, `Example` comment-group scanning, `TestMain`, `x_test` `gofront_testmain` + duplicate `TestMain` rejection, `freeFmtAlias` + `RegisterFloat`/`RegisterComplex` in both drivers, `--dom`, dual-target `both`)
  - Files: `internal/cli/test_runner.go`
  - Test: `internal/cli/test_runner_test.go` (mirrors `test/unit/cli/test-runner.test.js`)
  - Done when: `gofront test --dom example/...` passes via the Go binary
- [ ] Task 5: Extract `helpers/vendor.mjs` from `src/cli/vendor.js` & add `internal/cli/vendor.go`
  - Files: `helpers/vendor.mjs`, `internal/cli/vendor.go`
  - Test: `internal/cli/vendor_test.go` (mirrors `test/unit/cli/prep.test.js`)
  - Done when: `gofront prep example/preact` produces a valid `vendor.js`
- [ ] Task 6: Wire `cmd/gofront/main.go` to dispatch every subcommand, `--daemon`, and `--stdlib-root`
  - Files: `cmd/gofront/main.go`
  - Test: `cmd/gofront/main_test.go` (all subcommands, `--version`, `--help`, exit codes `0`/`1`/`2`)
  - Done when: `cmd/gofront/main.go` contains only dispatch and exit codes
- [ ] Task 7: Add `test/unit/cli/go-cli-parity.test.js` covering all 18 CLI test scenarios
  - Files: `test/unit/cli/go-cli-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/cli/go-cli-parity.test.js` from `EXEMPT`)
  - Test: `node test/unit/run.js cli/go-cli-parity.test.js compiler/plan-paths.test.js`
  - Done when: every subcommand, exit code, and flag rule matches the JS CLI
- [ ] Task 8: Build all 6 examples with Go binary & parse-check minified outputs
  - Files: `scripts/build-examples.js` (ensure `GOFRONT_GO_BIN` handles all 6 examples)
  - Test: `GOFRONT_GO_BIN=<built-binary> npm run build`
  - Done when: all 6 examples build and parse-check cleanly
- [ ] Task 9: Run full Playwright E2E suite against Go-built examples
  - Files: `playwright.config.js` (unchanged unless needed)
  - Test: `GOFRONT_GO_BIN=<built-binary> npm run test:e2e` (env required because `test/e2e/global-setup.js` runs `npm run build`!)
  - Done when: all 7 E2E spec files across 6 Playwright projects pass with zero `pageerror` or `console.error`
- [ ] Task 10: Release speed gate — Go binary vs JS CLI
  - Files: `test/perf/cli-speed.js` (new; switched to recorded JS baseline in `08-release/03`), `test/unit/compiler/plan-paths.test.js` (remove `test/perf/cli-speed{.js,.baseline.json}` from `EXEMPT` for `08-release/01`, `08-release/03`, and `roadmap.md`)
  - Test: for `check example/...` and `build` of each of the 6 examples: median of 5 cold runs, fresh process each, wall time including process start, `gofront` (Go binary via `GOFRONT_GO_BIN`) vs `node src/index.js`, same machine and inputs; outputs compared byte for byte in the same run; record the JS medians in `test/perf/cli-speed.baseline.json` so the gate keeps working after `08-release/03` deletes `src/`
  - Done when: every case is at least 3× faster with Go (roadmap *Why & success measure*), or the shortfall and the user's decision are recorded in the roadmap before `08-release/02` starts
