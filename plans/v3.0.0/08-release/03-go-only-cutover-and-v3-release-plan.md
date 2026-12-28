# Go-Only Cutover, Legacy JS Retirement & v3.0.0 Release — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Final plan of v3.0.0; follows [02-npm-packaging-and-release-ci-plan.md](02-npm-packaging-and-release-ci-plan.md). Cuts the repository over to Go as the sole compiler: switches all test harnesses, fuzzers, benchmarks, and build scripts to the Go binary/daemon, retires white-box JS tests whose coverage moved into Go `*_test.go`, removes migration-only parity scaffolding (ending `01-prep/06`'s *Port freeze*), deletes `src/`, updates quality gates, and publishes v3.0.0 docs & changelog. **Model tier:** Frontier.  
**Release note:** GoFront 3.0.0 ships the compiler and CLI as a native Go binary with embedded standard library, delivered seamlessly through npm for Linux, macOS, and Windows (`x64` and `arm64`) with no postinstall scripts. Internal JS compiler modules under `src/` are no longer shipped.  

---

## Goal

Cut the repository over to Go as the sole compiler and prepare the v3.0.0 release: switch all test harnesses, fuzzers, benchmarks, and build scripts to the Go binary/daemon unconditionally; retire the 93 white-box JS test files importing `src/` (plus migration-only parity tests) while keeping every behavioral/execution test (and converting `toolchain.test.js`, `bundle-size.test.js`, `cli.test.js`); retire the V8 `src/` coverage/`--fast` tier; remove `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, and `test/unit/go-divergences.{js,json}`; delete the legacy JS compiler in `src/` atomically with updating architecture/lint/CI/plan-paths gates; and publish the v3.0.0 docs and changelog.

**Done means:**
- Legacy JS compiler files under `src/` are deleted, `test/unit/helpers.js` drives the Go daemon unconditionally, `test/unit/go-divergences.json`, `test/unit/go-divergences.js`, and `test/unit/side-tables-json.js` are deleted, `go test . ./cmd/... ./internal/... && npm test && npm run test:e2e && npm run check` pass 100%, and `package.json` is at `3.0.0` with `"bin": { "gofront": "bin/gofront.js" }` and `"files": ["bin/", "helpers/"]`.
- `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, `package.json` `check`, and `test/unit/compiler/plan-paths.test.js` match the Go-only repository layout.
- `AGENTS.md`, `README.md`, `docs/architecture.md`, `docs/usage.md`, and `CHANGELOG.md` describe GoFront 3.0.0 accurately, including **Breaking:** entries for retired internal `src/` imports.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go-only test harness & fuzzer (`gofront-run.js` + `checkfuzz.js`) cutover, white-box & migration-parity JS test retirement, V8 `--fast`/`c8` retirement (`test:coverage` → `go test -coverprofile`), deleting legacy `src/` atomically with layer/lint/CI/plan-paths updates, v3.0.0 docs (incl. `docs/hybrid-wasm.md`), `package.json` + `package-lock.json` bump, `CHANGELOG.md` | `test/unit/helpers.js`, `test/fuzz/{gofront-run,checkfuzz}.js`, `scripts/build-examples.js`, `scripts/run-test-tail.js`, `test/perf/*.js`, delete `src/`, `.sentrux/rules.toml`, `scripts/check-layers.js`, `test/unit/compiler/check-layers.test.js`, `lefthook.yml`, `test/unit/compiler/plan-paths.test.js`, `docs/`, `AGENTS.md`, `README.md`, `package.json`, `package-lock.json`, `CHANGELOG.md` | |
| **Excluded: deferred** | Re-introducing a public Node.js JS compiler API | GoFront is a CLI tool; internal `src/` imports are retired in 3.0.0 | Documented as a **Breaking:** note in `CHANGELOG.md` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Legacy `src/` & white-box JS tests | `src/` has **124 files, 93,481 LOC**. **93** of **219** `test/unit/**/*.test.js` files import `src/` strictly (92 static `from` + 1 dynamic `import()` in `test/unit/compiler/natives.test.js`: 41 in `compiler/`+`parser/`, 39 in `types/`+`wasm/`+`cli/`, 13 in `builtins/`+`language/`+`stdlib/`+`fixtures/harness/coverage.test.js`), plus 3 non-importing tests referencing `src/` (`cli.test.js`, `fast-tier.test.js`, `plan-paths.test.js`). `test/unit/cli/{toolchain,bundle-size,cli}.test.js` must be converted (NOT deleted) | `grep` + Node LOC audit on `383e69e2` |
| Other `src/` consumers | `test/fuzz/checkfuzz.js:42-44` imports `evictParseCache`/`Lexer`/`Parser`; `test/perf/raycast-bench.js` imports `compileDir` + `optimizeWasm`; `test/perf/{bundle-size,bce-mathx,particle-bench,dev-rebuild}.js` import/spawn `src/`; `scripts/run-test-tail.js` runs `node src/index.js test --dom example/...`; `test/unit/coverage.js` + `scripts/gen-fast-tier.js` + `c8` measure V8 `src/**/*.js` coverage; `docs/hybrid-wasm.md:127` cites `src/backend/wasm/` | Direct read/grep on `383e69e2` |
| Current npm package | `package.json` ships `"files": ["src/", "stdlib/"]`, `"bin": { "gofront": "src/index.js" }` (staged root in `08-release/02` already uses `bin/gofront.js` + `optionalDependencies` so `npm ci` stays green until v3.0.0 publishes) | Read of `package.json` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Root `package.json` Changes (v3.0.0)
- `"version": "3.0.0"` (plus `package-lock.json` synced)
- `"bin": { "gofront": "bin/gofront.js" }`
- `"files": ["bin/", "helpers/"]` (tiny tarball — `stdlib/` is embedded in the Go binary!)
- `"optionalDependencies"`: keep existing `"binaryen"`; `@gofront/*` exact-version entries stay injected by `scripts/stage-npm-packages.js` (`08-release/02`) so committed `npm ci` stays green until v3.0.0 publishes (or commit them in a follow-up once `@gofront/*@3.0.0` are live on npm).
- `"scripts.test"`: `"go test . ./cmd/... ./internal/... && node test/unit/run.js && node scripts/run-test-tail.js"`
- `"scripts.test:coverage"`: `"go test -coverprofile=coverage/go.out . ./cmd/... ./internal/... && go tool cover -func=coverage/go.out"` (replaces `c8`; `gen:fast-tier` and `run.js --fast` retired per user decision 2026-12-26).

#### B. End of Migration-Only Machinery
`01-prep/06`'s *Port freeze*, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, the `both` comparison, `01-prep/01–05`'s `keepSideTables`/`test/unit/side-tables-json.js` and `GOFRONT_FREEZE_AST` (the Go AST is immutable by type), the daemon's parity-only RPCs (`tokenize`, `parse`, `check`/`lower` side-table payloads) unless a remaining test uses them, and `test/unit/go-divergences.{js,json}` are removed after folding any remaining entries into plain test expectations or golden files (e.g. `test/unit/fixtures/wasm/golden.wat`). `GOFRONT_OUTPUT_SNAPSHOT` stays as a general refactoring gate.

### 2. Invariants & Safety Bounds
- `stdlib/` remains in the repo root (embedded into Go via `stdlib_embed.go` and maintained via `scripts/gen-pdq.js` and `scripts/gen-web-types.js`).
- Root `package.json` version and all 6 `@gofront/*` package versions stay strictly synchronized (`node scripts/stage-npm-packages.js --check`).
- Always pass `. ./cmd/... ./internal/...` (never `./...`) to `go test` at the repo root.

---

## Implementation Tasks

- [ ] Task 1: Switch `test/unit/helpers.js`, `test/fuzz/gofront-run.js`, and `test/fuzz/checkfuzz.js` to Go unconditionally; remove parity-only scaffolding
  - Files: `test/unit/helpers.js`, `test/fuzz/gofront-run.js`, `test/fuzz/checkfuzz.js` (switch `evictParseCache`/`Lexer`/`Parser` to Go daemon `evictCaches` + `parse`, keeping daemon `parse` RPC if `checkfuzz.js` uses it), `test/unit/compiler/runner.test.js` (drop `GOFRONT_COMPILER`/`GOFRONT_PARITY_STAGE` assertions), `test/unit/compiler/go-bridge.test.js` (**trim**: remove only `go-divergences` and `GOFRONT_COMPILER=both`/`GOFRONT_PARITY_STAGE` sections; keep permanent `check-go-layers` and Go bridge tests), delete `test/unit/go-divergences.json`, `test/unit/go-divergences.js`, `test/unit/side-tables-json.js`, `test/unit/compiler/{freeze-ast,side-tables-json}.test.js`
  - Test: fold any remaining divergence entries into plain expected values/golden files, then run `node test/unit/run.js`
  - Done when: zero references to legacy JS compiler, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, `GOFRONT_FREEZE_AST`, `keepSideTables`, or `test/unit/go-divergences.json` remain in unit/fuzz harnesses
- [ ] Task 2: Switch `scripts/build-examples.js`, `scripts/run-test-tail.js`, and `test/perf/*.js` to Go unconditionally
  - Files: `scripts/build-examples.js`, `scripts/run-test-tail.js` (switch `node src/index.js test --dom example/...` to Go binary), `test/perf/{bundle-size,bce-mathx,particle-bench,dev-rebuild,raycast-bench}.js` (`raycast-bench.js`: route `optimizeWasm` via Go daemon RPC or `gofront build --wasm-opt`; `test/perf/cli-speed.js` switches to recorded JS baseline from `08-release/01` Task 10)
  - Test: `node scripts/build-examples.js && node scripts/run-test-tail.js && npm run test:e2e`
  - Done when: all build, perf, tail, and E2E scripts invoke the Go binary/daemon with zero JS-compiler fallback
- [ ] Task 3: Audit and retire white-box & migration-parity JS tests in `test/unit/compiler/` and `test/unit/parser/` (41 files importing `src/`, incl. `go-{lexer,frontend,lower-link,js}-parity.test.js` and `test/unit/go-frontend-parity.js`)
  - Files: white-box & parity files under `test/unit/compiler/` and `test/unit/parser/` (keep every behavioral/execution test)
  - Test: record coverage mapping verifying every deleted file's assertions live in Go `*_test.go` or black-box Node tests; `node test/unit/run.js compiler/ parser/` passes
  - Done when: zero files under `test/unit/compiler/` or `test/unit/parser/` import from `src/`
- [ ] Task 4: Audit and retire white-box & migration-parity JS tests in `test/unit/types/`, `test/unit/wasm/`, and `test/unit/cli/` (39 files importing `src/`, incl. `go-{checker,wasm,cli}-parity.test.js` and `test/perf/frontend-speed.js`; **convert, do NOT delete** `toolchain.test.js`, `bundle-size.test.js`, and `cli.test.js`)
  - Files: white-box & parity files under `test/unit/types/`, `test/unit/wasm/`, and `test/unit/cli/`; convert `test/unit/cli/toolchain.test.js` (literal `MIN_WASM_NODE_MAJOR = 25`), `test/unit/cli/bundle-size.test.js` (`helpers.js`), and `test/unit/cli/cli.test.js` (`CLI` → `bin/gofront.js`/Go binary, retire JS lazy-loading assertions at `:239-373`, keeping standalone runner at `:375-377`)
  - Test: record coverage mapping verifying every deleted file's assertions live in Go `*_test.go` or black-box Node tests; `node test/unit/run.js types/ wasm/ cli/` passes
  - Done when: zero files under `test/unit/types/`, `test/unit/wasm/`, or `test/unit/cli/` import from `src/`
- [ ] Task 5: Audit and retire remaining white-box JS tests (`builtins/`, `language/`, `stdlib/`, `fixtures/harness/coverage.test.js` — 13 files importing `src/`)
  - Files: remaining white-box files under `test/unit/` importing `src/` (keep every behavioral/execution test)
  - Test: record coverage mapping verifying every deleted file's assertions live in Go `*_test.go` or black-box Node tests; `node test/unit/run.js` passes
  - Done when: zero test files anywhere under `test/unit/` import from `src/`
- [ ] Task 6: Retire V8 `src/` coverage/`--fast` tier (`coverage.js`, `gen-fast-tier.js`, `fast-tier.json`, `fast-tier.test.js`, `c8`) and switch `npm test` & `test:coverage` to Go
  - Files: `package.json`, `package-lock.json`, `test/unit/run.js` (remove `--fast`), delete `test/unit/coverage.js`, `scripts/gen-fast-tier.js`, `test/unit/fast-tier.json`, `test/unit/compiler/fast-tier.test.js`
  - Test: `npm test && npm run test:coverage`
  - Done when: `npm test` runs `go test . ./cmd/... ./internal/... && node test/unit/run.js && node scripts/run-test-tail.js` and `test:coverage` runs `go test -coverprofile=coverage/go.out . ./cmd/... ./internal/... && go tool cover -func=coverage/go.out`
- [ ] Task 7: Delete `src/` and update quality gates, `plan-paths.test.js`, `lefthook.yml`, and `package.json` atomically
  - Files: delete `src/` (after confirming zero remaining imports across `bin/`, `helpers/`, `scripts/`, `test/`); update `.sentrux/rules.toml` (remove 8 dead `src/*` layers), `scripts/check-layers.js` & `test/unit/compiler/check-layers.test.js` (drop `src/` checks, keep `stdlib/`), `test/unit/compiler/plan-paths.test.js` (replace `"src"` in `ROOTS` with `"cmd"`, `"internal"`, `"bin"`, `"helpers"`; unpin archived `v1.9.0` plans while keeping `plans/roadmap.md` pinned; clear obsolete `src/` exemptions), `lefthook.yml`, and `package.json` (`check` uses `go run ./cmd/gofront check example/...` instead of `node src/index.js check example/...` so clean checkouts and CI pass before `build-binaries.js` runs, flip `"bin": { "gofront": "bin/gofront.js" }` and `"files": ["bin/", "helpers/"]`)
  - Test: `go test . ./cmd/... ./internal/... && npm test && npm run build && npm run check && lefthook run pre-commit`
  - Done when: repo builds, tests, and passes every gate cleanly with zero `src/` code
- [ ] Task 8: Update `docs/architecture.md`, `docs/usage.md`, `docs/hybrid-wasm.md`, and `scripts/gen-web-types.js` comment
  - Files: `docs/architecture.md`, `docs/usage.md`, `docs/hybrid-wasm.md` (`:127` `src/backend/wasm/` ref), `scripts/gen-web-types.js` (`:5` comment)
  - Test: verify every documented flag, embedded `stdlib/`, `@gofront/*` package, and `GOFRONT_BINARY_PATH` matches actual behavior; `docs/usage.md` states which commands still need Node when the binary is used without npm (GitHub Release asset or `GOFRONT_BINARY_PATH`): `gofront test` (runs bundles in Node/`jsdom`, Node 22.13+ for JS and 25+ for WASM), `prep`/`vendor` (`helpers/vendor.mjs`), and the `binaryen` fallback for `--wasm-opt`; `build` (both JS and WASM, per locked `07-wasm-backend/04` option (a))/`check`/`dev`/`init` run with zero Node dependency
  - Done when: zero stale Node-compiler instructions remain
- [ ] Task 9: Update `AGENTS.md` (Part 2) and `README.md`
  - Files: `AGENTS.md` (replace `src/`, `src/index.js`, `c8`, `gen:fast-tier` references), `README.md` (update `:110` Node 25 WASM build claim to match locked option (a) and `:352` `node src/index.js prep`)
  - Test: run every command listed in `AGENTS.md` Part 2 and `README.md`
  - Done when: docs match the Go+thin-Node repository
- [ ] Task 10: Bump `package.json` & `package-lock.json` to `3.0.0`, update `CHANGELOG.md` & `plans/roadmap.md`, and run final release gate
  - Files: `package.json`, `package-lock.json`, `CHANGELOG.md`, `plans/roadmap.md`
  - Test: `node scripts/build-binaries.js --targets=all && node scripts/stage-npm-packages.js && node scripts/stage-npm-packages.js --check && go test -race . ./cmd/... ./internal/... && npm test && npm run test:e2e && npm run test:pack && npm run check`
  - Done when: `CHANGELOG.md` has plain-prose `3.0.0` release notes including **Breaking:** entries for retired internal `src/` imports and any platform/Node notes, and all gates exit `0`
