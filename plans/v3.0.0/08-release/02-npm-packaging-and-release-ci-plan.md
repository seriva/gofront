# Cross-Platform npm Distribution & CI Release Pipeline — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-cli-dev-server-test-runner-and-parity-plan.md](01-cli-dev-server-test-runner-and-parity-plan.md). Prerequisite for [03-go-only-cutover-and-v3-release-plan.md](03-go-only-cutover-and-v3-release-plan.md) (which flips the repo to Go-only, deletes `src/`, and publishes v3.0.0). Refined 2026-12-20 with exact `PLATFORMS` constants, launcher/helper/staging/CI contracts, and ≤150 prod LOC tasks. Ships the thin npm launcher, JS ecosystem helpers, 6-platform binary build/staging/smoke scripts, and cross-OS CI/publish workflow while `src/` is still intact as a safety net. **Model tier:** Qwen4.  
**Release note:** None — internal packaging and release pipeline groundwork; the v3.0.0 changelog entry is written by `08-release/03`.  

---

## Goal

Package the Go compiler/CLI for seamless `npm install gofront` on Linux, macOS, and Windows (`x64` and `arm64`) using the 6-package `optionalDependencies` pattern (zero `postinstall` scripts, static `CGO_ENABLED=0` binaries that work on both glibc and musl/Alpine), and wire cross-OS testing, tarball smoke tests, GitHub Pages, and ordered npm publishing into `.github/workflows/ci.yml`.

**Done means:**
- `bin/gofront.js` resolves the platform binary (`GOFRONT_BINARY_PATH` > `@gofront/<os>-<arch>` > dev build fallback), sets `GOFRONT_HELPERS_DIR`, and forwards args/exit codes cleanly on POSIX and Windows.
- `scripts/build-binaries.js` produces deterministic `CGO_ENABLED=0` binaries + SHA-256 `checksums.txt` for all 6 tuples (`linux/darwin/windows × amd64/arm64`).
- `scripts/pack-smoke.js` installs staged host `@gofront/<os>-<arch>` + root `gofront` tarballs offline in an isolated temp project and passes `npx gofront --version`, `init`, `check`, `build`, and `test`.
- `.github/workflows/ci.yml` defines `ubuntu-latest`, `macos-latest`, and `windows-latest` `test-matrix`, `node-floor`, Go-built `build-pages`, and ordered `publish` (all 6 `@gofront/*` packages before root `gofront` with `--provenance`).

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Thin npm bin launcher, `helpers/` JS ecosystem scripts, 6-platform binary build & staging scripts, tarball smoke test, cross-OS CI matrix, ordered npm publish, Go-built `build-pages` | `bin/gofront.js`, `helpers/vendor.mjs`, `helpers/wasm-opt.mjs`, `scripts/build-binaries.js`, `scripts/stage-npm-packages.js`, `scripts/pack-smoke.js`, `test/unit/cli/launcher.test.js`, `.github/workflows/ci.yml`, `.gitignore`, `package.json` | |
| **In scope: target-specific** | 6 prebuilt platform packages via `optionalDependencies` | `@gofront/linux-x64`, `@gofront/linux-arm64`, `@gofront/darwin-x64`, `@gofront/darwin-arm64`, `@gofront/win32-x64`, `@gofront/win32-arm64` | Covers Linux (glibc + musl via `CGO_ENABLED=0`), Intel & Apple Silicon macOS, and x64 & ARM64 Windows |
| **Excluded: runtime / platform** | `postinstall` binary downloader scripts | Zero `postinstall` scripts (work under `--ignore-scripts` and strict corporate proxies) | `optionalDependencies` is faster, safer, and works offline from npm cache/tarballs |
| **Excluded: runtime / platform** | 32-bit OS targets (`ia32`, `arm`) or FreeBSD/OpenBSD | Not part of the 6 primary targets | Can be built from source with `go build ./cmd/gofront` and used via `GOFRONT_BINARY_PATH` |
| **Excluded: deferred** | Switching harnesses to Go-only, retiring `src/` & white-box JS tests, updating quality gates, and v3.0.0 docs/release | [03-go-only-cutover-and-v3-release-plan.md](03-go-only-cutover-and-v3-release-plan.md) | Keeps packaging/CI verifiable before deleting the JS compiler |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Current npm package | `package.json` ships `"files": ["src/", "stdlib/"]`, `"bin": { "gofront": "src/index.js" }`, zero `dependencies`, optional `binaryen` | Read of `package.json` |
| CI matrix | `.github/workflows/ci.yml` tests on `ubuntu-latest` only; `publish` runs a single `npm publish --access public` | Read of `.github/workflows/ci.yml` |
| GitHub Pages job | `build-pages` runs `npm run build` and copies `example/preact/{index.html,app.js,vendor.js}` | Read of `.github/workflows/ci.yml` |
| npm scope | Ownership of the `@gofront` npm scope (org or user) has **not** been verified; confirm before Phase 2 publish (swappable via single `PKG_SCOPE` constant) | Not probed (external registry) |
| Go package pattern | `go test ./...` from the repo root loads `example/`, `stdlib/`, and `test/unit/fixtures/` and fails; every command uses `. ./cmd/... ./internal/...` (`01-prep/04`) | Verified by `01-prep/04` review |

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
- `helpers/vendor.mjs` (extracted in `08-release/01`): invoked as `node helpers/vendor.mjs` with JSON config `{ projectDir, packages, dest, minify, globals, namedExports }` on stdin; writes JSON result `{ bundled, skipped, dest, bundler, minify, nodePolyfills }` on stdout or exits non-zero with message on stderr.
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
- `scripts/pack-smoke.js` (`npm run test:pack`; created by v2.3.0 [05-hardening-plan.md](../../v2.3.0/05-hardening-plan.md) — this plan rewrites that script rather than adding a second one): stages host platform package + packs both host tarball and root `gofront` tarball (`npm pack`), installs both offline in a fresh temp dir (`npm install --no-audit --no-fund <platform.tgz> <root.tgz>`), and runs `npx gofront --version`, `npx gofront init app`, `npx gofront check app`, `npx gofront build app`, and `npx gofront test app`.

#### E. CI & Ordered Publish (`.github/workflows/ci.yml`)
- `test-matrix` (`ubuntu-latest`, `macos-latest`, `windows-latest`): Node 26.x + Go from `go.mod`, `GOFRONT_REQUIRE_GO=1`, `go test -race . ./cmd/... ./internal/...` (plain `go test` if `-race` unavailable on Windows runner), `npm test`, `node scripts/build-binaries.js --targets=host`, `node scripts/pack-smoke.js`.
- `node-floor` (`ubuntu-latest`, Node 22.13 = `engines.node` minimum, kept from v2.3.0): `npm ci`, `node scripts/build-binaries.js --targets=host`, `npm run test:pack` (the `js` program builds and runs; `gofront build` of `wasm` succeeds without Node per locked `07-wasm-backend/04` option (a), while `gofront test` on `wasm` refuses Node < 25 with `MIN_WASM_NODE_MAJOR` and the `--js-only` hint).
- `e2e` (`ubuntu-latest`): Playwright Chromium suite against Go-built examples.
- `build-pages` (`ubuntu-latest`): builds `example/preact` with the Go binary and uploads `{index.html,app.js,vendor.js}`.
- `publish` (`needs: [test-matrix, e2e]`, `if: github.event_name == 'release'`): builds all 6 binaries + `checksums.txt`, uploads them to the GitHub Release, stages `npm/`, publishes all 6 `@gofront/*` packages first, polls `npm view <pkg>@<ver> version` (retries with backoff), then publishes root `gofront` with `--provenance --access public`.

### 2. Invariants & Safety Bounds
- Root `package.json` version and all 6 `@gofront/*` package versions stay strictly synchronized (`node scripts/stage-npm-packages.js --check`).
- Zero `postinstall` scripts; zero shell interpolation (`spawnSync` with argv array only).
- `npm/`, `dist/` staging artifacts are gitignored — never committed.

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
- [ ] Task 2.3: Rewrite `scripts/pack-smoke.js` for the staged platform + root tarballs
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
