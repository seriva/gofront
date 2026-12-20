# Cross-Platform npm Distribution, CI Release Pipeline & 3.0.0 Cutover — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Final plan of v3.0.0; follows [16-cli-dev-server-test-runner-and-parity-plan.md](16-cli-dev-server-test-runner-and-parity-plan.md). Refined 2026-12-20 with exact `PLATFORMS` constants, launcher/helper/staging/CI contracts, and ≤150 prod LOC tasks (0% overlap with v2.3.0). Ships prebuilt static Go binaries for Linux, macOS, and Windows (`x64`/`arm64`) through npm, retires the legacy JS compiler in `src/`, migrates test/lint/CI gates, and publishes v3.0.0 docs & changelog.  
**Release note:** GoFront 3.0.0 ships the compiler and CLI as a native Go binary with embedded standard library, delivered seamlessly through npm for Linux, macOS, and Windows (`x64` and `arm64`) with no postinstall scripts. Internal JS compiler modules under `src/` are no longer shipped.  

---

## Goal

Package the Go compiler/CLI for seamless `npm install gofront` on Linux, macOS, and Windows (`x64` and `arm64`) using the 6-package `optionalDependencies` pattern (like esbuild, Biome, and Rolldown — zero `postinstall` scripts, static `CGO_ENABLED=0` binaries that work on both glibc and musl/Alpine).

At the same time, cut the repository over to Go as the sole compiler: switch all test harnesses, fuzzers, benchmarks, and build scripts to the Go binary/daemon; retire obsolete white-box JS tests whose coverage moved into Go `*_test.go` while keeping every behavioral/execution test; remove `GOFRONT_COMPILER` and `test/unit/go-divergences.{js,json}` (ending the Plan 02 *Port freeze*); delete the legacy JS compiler in `src/`; update architecture/lint/CI gates; and publish the v3.0.0 docs and changelog.

**Done means:**
- `scripts/build-binaries.js` produces deterministic `CGO_ENABLED=0` binaries + SHA-256 `checksums.txt` for all 6 tuples (`linux/darwin/windows × amd64/arm64`).
- `scripts/pack-smoke.js` installs staged host `@gofront/<os>-<arch>` + root `gofront` tarballs offline in an isolated temp project and passes `npx gofront --version`, `init`, `check`, `build`, and `test`.
- `.github/workflows/ci.yml` passes on `ubuntu-latest`, `macos-latest`, and `windows-latest`, and `publish` publishes all 6 `@gofront/*` packages before root `gofront` with `--provenance`.
- Legacy JS compiler files under `src/` are deleted, `test/unit/helpers.js` drives the Go daemon unconditionally, `test/unit/go-divergences.json` and `test/unit/go-divergences.js` are deleted, `go test . ./cmd/... ./internal/... && npm test && npm run test:e2e && npm run check` pass 100%, and `package.json` is at `3.0.0`.
- `AGENTS.md`, `README.md`, `docs/architecture.md`, `docs/usage.md`, and `CHANGELOG.md` describe GoFront 3.0.0 accurately.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Thin npm bin launcher, `helpers/` JS ecosystem scripts, 6-platform binary build & staging scripts, tarball smoke test, cross-OS CI matrix & ordered npm publish, Go-only test harness cutover, white-box JS test retirement, deleting legacy `src/`, layer/lint/CI/doc updates | `bin/gofront.js`, `helpers/vendor.mjs`, `helpers/wasm-opt.mjs`, `scripts/build-binaries.js`, `scripts/stage-npm-packages.js`, `scripts/pack-smoke.js`, `test/unit/cli/launcher.test.js`, `.github/workflows/ci.yml`, `package.json`, `test/unit/helpers.js`, `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, `AGENTS.md`, `README.md`, `docs/`, `CHANGELOG.md` | |
| **In scope: target-specific** | 6 prebuilt platform packages via `optionalDependencies` | `@gofront/linux-x64`, `@gofront/linux-arm64`, `@gofront/darwin-x64`, `@gofront/darwin-arm64`, `@gofront/win32-x64`, `@gofront/win32-arm64` | Covers Linux (glibc + musl via `CGO_ENABLED=0`), Intel & Apple Silicon macOS, and x64 & ARM64 Windows |
| **Excluded: runtime / platform** | `postinstall` binary downloader scripts | Zero `postinstall` scripts (work under `--ignore-scripts` and strict corporate proxies) | `optionalDependencies` is faster, safer, and works offline from npm cache/tarballs |
| **Excluded: runtime / platform** | 32-bit OS targets (`ia32`, `arm`) or FreeBSD/OpenBSD | Not part of the 6 primary targets | Can be built from source with `go build ./cmd/gofront` and used via `GOFRONT_BINARY_PATH` |
| **Excluded: deferred** | Re-introducing a public Node.js JS compiler API | GoFront is a CLI tool; internal `src/` imports are retired in 3.0.0 | Documented as a **Breaking:** note in `CHANGELOG.md` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Current npm package | `package.json` ships `"files": ["src/", "stdlib/"]`, `"bin": { "gofront": "src/index.js" }`, zero `dependencies`, optional `binaryen` | Read of `package.json` |
| White-box JS tests | 89 of 216 `test/unit/**/*.test.js` files import `src/` directly (127 are pure black-box via `test/unit/helpers.js`) | `grep` audit of `test/unit/` |
| CI matrix | `.github/workflows/ci.yml` tests on `ubuntu-latest` only; `publish` runs a single `npm publish --access public` | Read of `.github/workflows/ci.yml` |
| GitHub Pages job | `build-pages` runs `npm run build` and copies `example/preact/{index.html,app.js,vendor.js}` | Read of `.github/workflows/ci.yml` |
| npm scope | Ownership of the `@gofront` npm scope (org or user) has **not** been verified; confirm before Phase 2 publish (swappable via single `PKG_SCOPE` constant) | Not probed (external registry) |
| Go package pattern | `go test ./...` from the repo root loads `example/`, `stdlib/`, and `test/unit/fixtures/` and fails; every command here uses `. ./cmd/... ./internal/...` (Plan 02) | Verified by Plan 02–17 review |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Shared Platform Matrix (`PLATFORMS`)
```js
export const PKG_SCOPE = "@gofront";
export const PLATFORMS = [
	{ key: "linux-x64",   pkg: `${PKG_SCOPE}/linux-x64`,   goos: "linux",   goarch: "amd64", os: ["linux"],  cpu: ["x64"],   ext: ""     },
	{ key: "linux-arm64", pkg: `${PKG_SCOPE}/linux-arm64`, goos: "linux",   goarch: "arm64", os: ["linux"],  cpu: ["arm64"], ext: ""     },
	{ key: "darwin-x64",  pkg: `${PKG_SCOPE}/darwin-x64`,  goos: "darwin",  goarch: "amd64", os: ["darwin"], cpu: ["x64"],   ext: ""     },
	{ key: "darwin-arm64",pkg: `${PKG_SCOPE}/darwin-arm64`,goos: "darwin",  goarch: "arm64", os: ["darwin"], cpu: ["arm64"], ext: ""     },
	{ key: "win32-x64",   pkg: `${PKG_SCOPE}/win32-x64`,   goos: "windows", goarch: "amd64", os: ["win32"],  cpu: ["x64"],   ext: ".exe" },
	{ key: "win32-arm64", pkg: `${PKG_SCOPE}/win32-arm64`, goos: "windows", goarch: "arm64", os: ["win32"],  cpu: ["arm64"], ext: ".exe" },
];
```

#### B. Thin Launcher (`bin/gofront.js`)
Pure exported resolver for unit testing:
```js
export function resolveBinary({
	env = process.env,
	platform = process.platform,
	arch = process.arch,
	resolveFn,       // defaults to createRequire(import.meta.url).resolve
	existsSyncFn,    // defaults to fs.existsSync
	localFallback,   // optional dev build path inside git checkout
} = {}) // returns { binPath, source: "env" | "pkg" | "dev" } or throws descriptive Error
```
Resolution order:
1. `env.GOFRONT_BINARY_PATH` (verify exists, else throw naming env var).
2. `${PKG_SCOPE}/${platform}-${arch}/bin/gofront${ext}` via `resolveFn`.
3. `localFallback` (`node_modules/.cache/gofront/gofront-dev${ext}`) when present.
4. Throw error listing all 6 supported `<platform>-<arch>` tuples and `GOFRONT_BINARY_PATH`.

Execution: sets `GOFRONT_HELPERS_DIR` to `fileURLToPath(new URL("../helpers", import.meta.url))` and runs `spawnSync(binPath, process.argv.slice(2), { stdio: "inherit", env })` (never `shell: true`); forwards `result.status ?? (result.signal ? 1 : 0)`.

#### C. JS Ecosystem Helpers (`helpers/`)
- `helpers/vendor.mjs` (extracted in Plan 16): invoked as `node helpers/vendor.mjs` with JSON config `{ projectDir, packages, dest, minify, globals, namedExports }` on stdin; writes JSON result `{ bundled, skipped, dest, bundler, minify, nodePolyfills }` on stdout or exits non-zero with message on stderr.
- `helpers/wasm-opt.mjs`: invoked as `node helpers/wasm-opt.mjs <args...>` — resolves `binaryen/bin/wasm-opt` via `createRequire(import.meta.url)` and forwards args/stdio/exit code (zero extra deps in root `gofront`).

#### D. Build & Staging Scripts
- `scripts/build-binaries.js`: flags `--version <ver>` (defaults to root `package.json` `version`), `--out-dir <dir>` (default `dist/bin`), `--targets=host|all` (default `all`). Runs `CGO_ENABLED=0 GOOS=<goos> GOARCH=<goarch> go build -trimpath -ldflags="-s -w -X main.version=<ver>" -o <outDir>/gofront-<key><ext> ./cmd/gofront` and writes `<outDir>/checksums.txt` (`<sha256>  <filename>\n`, sorted by filename).
- `scripts/stage-npm-packages.js`: flags `--bin-dir <dir>` (default `dist/bin`), `--out-dir <dir>` (default `npm`), `--check`. Writes `<outDir>/<key>/bin/gofront<ext>` (`chmod 0o755` on non-Windows) and `<outDir>/<key>/package.json`:
```json
{
	"name": "@gofront/<key>",
	"version": "<root.version>",
	"description": "Platform binary for GoFront (<key>)",
	"license": "MIT",
	"repository": { "type": "git", "url": "git+https://github.com/seriva/gofront.git" },
	"os": ["<os>"],
	"cpu": ["<cpu>"],
	"files": ["bin/"]
}
```
  With `--check`: asserts root `package.json` `optionalDependencies` lists all 6 `@gofront/*` packages pinned to exact `root.version` (zero drift).
- `scripts/pack-smoke.js` (`npm run test:pack`; created by v2.3.0 [05-hardening-plan.md](../v2.3.0/05-hardening-plan.md), which runs it in the test job and the Node 22.13 `node-floor` job — this plan rewrites that script rather than adding a second one): stages host platform package + packs both host tarball and root `gofront` tarball (`npm pack`), installs both offline in a fresh temp dir (`npm install --no-audit --no-fund <platform.tgz> <root.tgz>`), and runs `npx gofront --version`, `npx gofront init app`, `npx gofront check app`, `npx gofront build app`, and `npx gofront test app`.

#### E. CI & Ordered Publish (`.github/workflows/ci.yml`)
- `test-matrix` (`ubuntu-latest`, `macos-latest`, `windows-latest`): Node 26.x (v2.3.0 CI version; at least `MIN_WASM_NODE_MAJOR` = 25) + Go from `go.mod`, `GOFRONT_REQUIRE_GO=1`, `go test -race . ./cmd/... ./internal/...` (plain `go test` if `-race` unavailable on Windows runner), `npm test`, `node scripts/build-binaries.js --targets=host`, `node scripts/pack-smoke.js`.
- `node-floor` (`ubuntu-latest`, Node 22.13 = `engines.node` minimum, kept from v2.3.0): `npm ci`, `node scripts/build-binaries.js --targets=host`, `npm run test:pack` (the `js` program runs; the `wasm` program is refused or run per the Plan 14 *Edge Cases* Node 25 decision).
- `e2e` (`ubuntu-latest`): Playwright Chromium suite against Go-built examples.
- `build-pages` (`ubuntu-latest`): builds `example/preact` with the Go binary and uploads `{index.html,app.js,vendor.js}`.
- `publish` (`needs: [test-matrix, e2e]`, `if: github.event_name == 'release'`): builds all 6 binaries + `checksums.txt`, uploads them to the GitHub Release, stages `npm/`, publishes all 6 `@gofront/*` packages first, polls `npm view <pkg>@<ver> version` (retries with backoff), then publishes root `gofront` with `--provenance --access public`.

#### F. Root `package.json` Changes (v3.0.0)
- `"version": "3.0.0"`
- `"bin": { "gofront": "bin/gofront.js" }`
- `"files": ["bin/", "helpers/"]` (tiny tarball — `stdlib/` is embedded in the Go binary!)
- `"optionalDependencies"`: all 6 `@gofront/*` packages pinned to `"3.0.0"` plus existing `"binaryen"`.
- `"scripts.test"`: `"go test . ./cmd/... ./internal/... && node test/unit/run.js && node scripts/run-test-tail.js"`

### 2. Invariants & Safety Bounds
- Root `package.json` version and all 6 `@gofront/*` package versions stay strictly synchronized (`node scripts/stage-npm-packages.js --check`).
- Zero `postinstall` scripts; zero shell interpolation (`spawnSync` with argv array only).
- `stdlib/` remains in the repo root (embedded into Go via `stdlib_embed.go` and maintained via `scripts/gen-pdq.js` and `scripts/gen-web-types.js`).
- `npm/`, `dist/` staging artifacts are gitignored — never committed.
- **End of migration-only machinery:** Plan 02's *Port freeze*, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, the `both` comparison, Plan 01's `keepSideTables`/`test/unit/side-tables-json.js` and `GOFRONT_FREEZE_AST` (the Go AST is immutable by type), the daemon's parity-only RPCs (`tokenize`, `parse`, `check`/`lower` side-table payloads) unless a remaining test uses them, and `test/unit/go-divergences.{js,json}` are removed; `GOFRONT_OUTPUT_SNAPSHOT` stays as a general refactoring gate. All of it is removed after folding any remaining entries into plain test expectations or golden files (e.g. `test/unit/fixtures/wasm/golden.wat`).

### 3. Edge Cases & Error Handling
- `npm install --no-optional` or unsupported OS/arch → `bin/gofront.js` exits `1` with actionable message naming `@gofront/<os>-<arch>` and `GOFRONT_BINARY_PATH`.
- Windows `ctrl+c` / non-zero exit codes → `spawnSync` forwards exact exit status with zero stack trace.
- npm registry propagation lag between `@gofront/*` publish and root `gofront` publish → retry loop polls `npm view` before publishing root.

---

## Implementation Tasks

### Phase 1: Thin npm launcher & JS ecosystem helpers
- [ ] Task 1.1: Create `bin/gofront.js` cross-platform launcher
  - Files: `bin/gofront.js`
  - Test: `test/unit/cli/launcher.test.js` (all 6 tuples, Windows `.exe`, `GOFRONT_BINARY_PATH`, `GOFRONT_HELPERS_DIR`, dev fallback, missing-package error message, exit-code forwarding)
  - Done when: `node test/unit/run.js cli/launcher.test.js` passes
- [ ] Task 1.2: Add `helpers/wasm-opt.mjs` and finalize `helpers/vendor.mjs` JSON contract
  - Files: `helpers/wasm-opt.mjs`, `helpers/vendor.mjs`, `internal/backend/wasm/optimize.go`, `internal/cli/vendor.go`
  - Test: `go test ./internal/backend/wasm -run Optimize && go test ./internal/cli -run Vendor`
  - Done when: `gofront prep` and `gofront build --wasm-opt` work end-to-end through `bin/gofront.js`
- [ ] Task 1.3: Verify Windows/POSIX argv & `.exe` handling in launcher tests
  - Files: `test/unit/cli/launcher.test.js`
  - Test: mocked `win32`/`darwin`/`linux` × `x64`/`arm64` + spaces in binary/arg paths
  - Done when: `node test/unit/run.js cli/launcher.test.js` passes 100%

### Phase 2: Cross-compile & platform-package staging scripts
- [ ] Task 2.1: Create `scripts/build-binaries.js` and gitignore `dist/` & `npm/`
  - Files: `scripts/build-binaries.js`, `.gitignore`
  - Test: `node scripts/build-binaries.js --targets=all` builds all 6 `CGO_ENABLED=0` binaries + valid SHA-256 `checksums.txt`
  - Done when: all 6 binaries exist and `sha256sum -c dist/bin/checksums.txt` passes
- [ ] Task 2.2: Create `scripts/stage-npm-packages.js` and sync `package.json` `optionalDependencies`
  - Files: `scripts/stage-npm-packages.js`, `package.json`
  - Test: `node scripts/stage-npm-packages.js && node scripts/stage-npm-packages.js --check`
  - Done when: all 6 staged `package.json` manifests match the pinned schema and `--check` exits `0`
- [ ] Task 2.3: Create `scripts/pack-smoke.js`
  - Files: `scripts/pack-smoke.js`
  - Test: `node scripts/pack-smoke.js` (offline install of host + root tarballs; runs `--version`, `init`, `check`, `build`, `test`)
  - Done when: `node scripts/pack-smoke.js` exits `0` on host OS

### Phase 3: Cross-OS CI matrix & npm release workflow
- [ ] Task 3.1: Add `ubuntu-latest`, `macos-latest`, `windows-latest` `test-matrix` to `.github/workflows/ci.yml`
  - Files: `.github/workflows/ci.yml`
  - Test: validate YAML syntax and verify steps match `go test . ./cmd/... ./internal/...`, `npm test`, and `scripts/pack-smoke.js`
  - Done when: all 3 OS jobs are defined cleanly
- [ ] Task 3.2: Upgrade `publish` job for ordered `@gofront/*` → `npm view` poll → `gofront --provenance` + GitHub Release assets
  - Files: `.github/workflows/ci.yml`
  - Test: validate YAML and local `npm publish --dry-run` on staged packages
  - Done when: publish job enforces strict ordering and uploads all 6 binaries + `checksums.txt`
- [ ] Task 3.3: Switch `build-pages` job to build with the Go binary
  - Files: `.github/workflows/ci.yml`
  - Test: run the exact `build-pages` commands locally against `example/preact`
  - Done when: `build-pages` produces `{index.html,app.js,vendor.js}` without legacy `src/index.js`

### Phase 4: Test harness & scripts cutover to Go-only
- [ ] Task 4.1: Switch `test/unit/helpers.js`, `test/fuzz/gofront-run.js`, `scripts/build-examples.js`, `scripts/run-test-tail.js` & `test/perf/*.js` to Go unconditionally
  - Files: `test/unit/helpers.js`, `test/fuzz/gofront-run.js`, `scripts/build-examples.js`, `scripts/run-test-tail.js`, delete `test/unit/go-divergences.json`, `test/unit/go-divergences.js` & `test/unit/side-tables-json.js`; `test/perf/cli-speed.js` switches to its recorded JS baseline (Plan 16 Task 3.4)
  - Test: fold any remaining divergence entries into plain expected values/golden files, then run `npm test && npm run test:e2e`
  - Done when: zero references to legacy JS compiler, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, `GOFRONT_FREEZE_AST`, `keepSideTables`, or `test/unit/go-divergences.json` remain
- [ ] Task 4.2: Audit and retire the 89 white-box JS test files importing `src/`
  - Files: white-box files under `test/unit/` (keep every behavioral/execution test)
  - Test: record coverage mapping verifying every deleted JS test's assertions live in Go `*_test.go` or black-box Node tests
  - Done when: zero test files import from `src/`
- [ ] Task 4.3: Update `npm test` & `test/unit/fast-tier.json`
  - Files: `package.json`, `test/unit/fast-tier.json`
  - Test: `npm test` runs `go test . ./cmd/... ./internal/... && node test/unit/run.js && node scripts/run-test-tail.js`
  - Done when: `npm test` passes completely with zero stale fast-tier entries

### Phase 5: Remove legacy JS compiler & update quality gates
- [ ] Task 5.1: Delete legacy JS compiler files under `src/`
  - Files: delete `src/` (after confirming zero remaining imports across `bin/`, `helpers/`, `scripts/`, `test/`)
  - Test: `go test . ./cmd/... ./internal/... && npm test && npm run build`
  - Done when: repo builds and tests cleanly with zero JS compiler code
- [ ] Task 5.2: Update `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, and `package.json` `check`
  - Files: `.sentrux/rules.toml`, `scripts/check-layers.js`, `lefthook.yml`, `package.json`
  - Test: `npm run check && lefthook run pre-commit`
  - Done when: gates cover Go (`gofmt`, `go vet`, `scripts/check-go-layers.js`), `stdlib/` (Sentrux), Biome (`bin/`, `helpers/`, `scripts/`, `test/`), and `gofront check example/...`
- [ ] Task 5.3: Update `test/unit/compiler/plan-paths.test.js` for the Go-only repo layout
  - Files: `test/unit/compiler/plan-paths.test.js`
  - Test: `node test/unit/run.js compiler/plan-paths.test.js`
  - Done when: plan-paths test passes cleanly

### Phase 6: Documentation, `AGENTS.md`, `README.md` & `CHANGELOG.md` for v3.0.0
- [ ] Task 6.1: Update `docs/architecture.md` and `docs/usage.md`
  - Files: `docs/architecture.md`, `docs/usage.md`
  - Test: verify every documented flag, embedded `stdlib/`, `@gofront/*` package, and `GOFRONT_BINARY_PATH` matches actual behavior; `docs/usage.md` states which commands still need Node when the binary is used without npm (GitHub Release asset or `GOFRONT_BINARY_PATH`): `gofront test` (runs bundles in Node/`jsdom`, Node 22.13+ for JS and 25+ for WASM), `prep`/`vendor` (`helpers/vendor.mjs`), and the `binaryen` fallback for `--wasm-opt`; `build`/`check`/`dev`/`init` run without Node (subject to the Plan 14 `validateWasm` decision)
  - Done when: zero stale Node-compiler instructions remain
- [ ] Task 6.2: Update `AGENTS.md` (Part 2) and `README.md`
  - Files: `AGENTS.md`, `README.md`
  - Test: run every command listed in `AGENTS.md` Part 2 and `README.md`
  - Done when: docs match the Go+thin-Node repository
- [ ] Task 6.3: Bump `package.json` to `3.0.0` and write `CHANGELOG.md` `3.0.0` release entry
  - Files: `package.json`, `CHANGELOG.md`
  - Test: `node scripts/stage-npm-packages.js --check && npm run check`
  - Done when: `CHANGELOG.md` has plain-prose `3.0.0` release notes including **Breaking:** entries for retired internal `src/` imports and any platform/Node notes
