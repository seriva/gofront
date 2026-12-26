# Cross-Platform npm Distribution & CI Release Pipeline — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-cli-dev-server-test-runner-and-parity-plan.md](01-cli-dev-server-test-runner-and-parity-plan.md). Prerequisite for [03-go-only-cutover-and-v3-release-plan.md](03-go-only-cutover-and-v3-release-plan.md) (which flips the repo to Go-only, deletes `src/`, and publishes v3.0.0). Refined 2026-12-20 (re-audited 2026-12-26) with exact `PLATFORMS` constants and launcher/helper/staging/CI contracts. Ships the thin npm launcher, JS ecosystem helpers, 6-platform binary build/staging/smoke scripts, and cross-OS CI/publish workflow while `src/` is still intact as a safety net. **Model tier:** Frontier (CI/release-pipeline YAML, OIDC `--provenance` publish ordering, Windows/npm packaging subtleties).  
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
| **In scope: core** | Thin npm bin launcher, `helpers/` JS ecosystem scripts, 6-platform binary build & staging scripts (incl. staged root manifest keeping committed `package.json` `npm ci`-clean), tarball smoke test, cross-OS CI matrix (+ `toolchain.test.js` update), ordered npm publish, Go-built `build-pages`, `biome.json` ignores, `plan-paths.test.js` exemption cleanup | `bin/gofront.js`, `helpers/vendor.mjs`, `helpers/wasm-opt.mjs`, `scripts/build-binaries.js`, `scripts/stage-npm-packages.js`, `scripts/pack-smoke.js`, `test/unit/cli/{launcher,toolchain}.test.js`, `test/unit/compiler/plan-paths.test.js`, `.github/workflows/ci.yml`, `.gitignore`, `biome.json` | |
| **In scope: target-specific** | 6 prebuilt platform packages via `optionalDependencies` | `@gofront/linux-x64`, `@gofront/linux-arm64`, `@gofront/darwin-x64`, `@gofront/darwin-arm64`, `@gofront/win32-x64`, `@gofront/win32-arm64` | Covers Linux (glibc + musl via `CGO_ENABLED=0`), Intel & Apple Silicon macOS, and x64 & ARM64 Windows |
| **Excluded: runtime / platform** | `postinstall` binary downloader scripts | Zero `postinstall` scripts (work under `--ignore-scripts` and strict corporate proxies) | `optionalDependencies` is faster, safer, and works offline from npm cache/tarballs |
| **Excluded: runtime / platform** | 32-bit OS targets (`ia32`, `arm`) or FreeBSD/OpenBSD | Not part of the 6 primary targets | Can be built from source with `go build ./cmd/gofront` and used via `GOFRONT_BINARY_PATH` |
| **Excluded: deferred** | Switching harnesses to Go-only, retiring `src/` & white-box JS tests, updating quality gates, and v3.0.0 docs/release | [03-go-only-cutover-and-v3-release-plan.md](03-go-only-cutover-and-v3-release-plan.md) | Keeps packaging/CI verifiable before deleting the JS compiler |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Current npm package & `npm ci` | `package.json` ships `"files": ["src/", "stdlib/"]`, `"bin": { "gofront": "src/index.js" }`, zero `dependencies`, optional `"binaryen": "^132.0.0"`. Every CI job runs `npm ci` (enforced by `test/unit/cli/toolchain.test.js`); committing 6 unpublished `@gofront/*` `optionalDependencies` before v3.0.0 publishes would break `npm ci` | Read of `package.json`, `test/unit/cli/toolchain.test.js:137-148` |
| CI matrix | `.github/workflows/ci.yml` already has `node-floor` (Node 22.13 running `npm run test:pack`, no `setup-go`), `test` (`actions/setup-go@v7`, `GOFRONT_REQUIRE_GO: "1"`, Sentrux + `npm run check`, Dependabot auto-format, `npm test && npm run test:e2e`, `npm run test:pack`), `build-pages` (`needs: test`, no `setup-go`), and `publish` (`contents: read, id-token: write`, single `npm publish --access public`). `test/unit/cli/toolchain.test.js:124-183` asserts exact job names and steps | Read of `.github/workflows/ci.yml`, `test/unit/cli/toolchain.test.js` |
| `.gitignore` & `biome.json` | `.gitignore:12` already ignores `dist/`; only `npm/` is missing. `biome.json` has `vcs.enabled: false` and `ignoreUnknown: false` without `!dist`/`!npm`, so compiled binaries fail `biome check .` unless excluded | Read of `.gitignore:12`, `biome.json` |
| `scripts/pack-smoke.js` | Live `scripts/pack-smoke.js` (156L) imports `MIN_WASM_NODE_MAJOR` from `../src/compiler.js` and tests BOTH a JS (`fmt`+`strings`) AND a WASM `defer/recover` program | Read of `scripts/pack-smoke.js` |
| npm scope | Ownership of the `@gofront` npm scope (org or user) has **not** been verified; confirm before staging/publish (Tasks 5, 8) (swappable via single `PKG_SCOPE` constant) | Not probed (external registry) |
| Go package pattern | `go test ./...` from the repo root loads `example/`, `stdlib/`, and `test/unit/fixtures/` and fails; every command uses `. ./cmd/... ./internal/...` (`01-prep/04`) | Verified by `01-prep/04` review |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Shared Platform Matrix (`PKG_SCOPE`, `PLATFORMS` in `bin/gofront.js`)
Pin `PKG_SCOPE` and `PLATFORMS` in `bin/gofront.js` (inside `"files": ["bin/", "helpers/"]`, NOT `scripts/`, which is excluded from the published tarball); `scripts/{build-binaries,stage-npm-packages,pack-smoke}.js` import them from `../bin/gofront.js`.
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
Must start with `#!/usr/bin/env node` and mode `0o755`. Pure exported resolver for unit testing:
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

Execution: guard main-module execution with `import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href` so npm's `node_modules/.bin/gofront` symlink works cleanly. Sets `GOFRONT_HELPERS_DIR` to `fileURLToPath(new URL("../helpers", import.meta.url))` and runs `spawnSync(binPath, process.argv.slice(2), { stdio: "inherit", env })` (never `shell: true`); forwards `result.status ?? (result.signal ? 1 : 0)`.

#### C. JS Ecosystem Helpers (`helpers/`)
- `helpers/vendor.mjs` (extracted in `08-release/01`): invoked as `node helpers/vendor.mjs` with JSON config `{ projectDir, packages, dest, minify, globals, namedExports }` on stdin; writes JSON result `{ bundled, skipped, dest, bundler, minify, nodePolyfills }` on stdout or exits non-zero with message on stderr.
- `helpers/wasm-opt.mjs`: invoked as `node helpers/wasm-opt.mjs <args...>` — resolves `binaryen/bin/wasm-opt` via `createRequire(import.meta.url)` and forwards args/stdio/exit code (zero extra deps in root `gofront`).

#### D. Build & Staging Scripts
- `scripts/build-binaries.js`: flags `--version <ver>` (defaults to root `package.json` `version`), `--out-dir <dir>` (default `dist/bin`), `--targets=host|all` (default `all`). Runs `CGO_ENABLED=0 GOOS=<goos> GOARCH=<goarch> go build -trimpath -ldflags="-s -w -X main.version=<ver>" -o <outDir>/gofront-<key><ext> ./cmd/gofront` (with `GOTOOLCHAIN: "local"`) and writes `<outDir>/checksums.txt` (`<sha256>  <filename>\n`, sorted by filename).
- `scripts/stage-npm-packages.js`: flags `--bin-dir <dir>` (default `dist/bin`), `--out-dir <dir>` (default `npm`), `--targets=host|all` (default `all`), `--check`. Writes `<outDir>/<key>/bin/gofront<ext>` (`chmod 0o755` on non-Windows) and `<outDir>/<key>/package.json` for the selected targets:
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
  **User decision (2026-12-26):** keep committed root `package.json` + `package-lock.json` **100% `npm ci`-clean** during `08-release/02` (do NOT commit unpublished `@gofront/*` `optionalDependencies` before v3.0.0 publishes). Instead, `stage-npm-packages.js` also stages `<outDir>/root/` copying `bin/`, `helpers/`, `README.md`, `LICENSE`, and writing a staged `package.json` that flips `"bin": { "gofront": "bin/gofront.js" }`, `"files": ["bin/", "helpers/"]`, and injects all 6 `@gofront/<key>` exact-version `optionalDependencies` while preserving `"binaryen": "^132.0.0"`. With `--check`: asserts the selected staged `@gofront/*` manifests and `<outDir>/root/package.json` pin exact `root.version` and preserve `"binaryen"` (zero drift).
- `scripts/pack-smoke.js` (`npm run test:pack`; created by v2.3.0 [05-hardening-plan.md](../../v2.3.0/05-hardening-plan.md) — rewrites it without importing `../src/compiler.js`, using literal `MIN_WASM_NODE_MAJOR = 25`): packs staged host platform package (`<outDir>/<key>`) and staged root package (`<outDir>/root`) with `npm pack --ignore-scripts`, installs both offline in a fresh temp dir (`npm install --offline --ignore-scripts --no-audit --no-fund <platform.tgz> <root.tgz>` or verified offline peer handling so unpublished peer optionalDeps never hit the registry), invokes `npm` via `process.env.npm_execpath` (`spawnSync(process.execPath, ...)`) or `npm.cmd` and invokes the installed launcher via `spawnSync(process.execPath, [join(dir, "node_modules/gofront/bin/gofront.js"), ...args])` (zero `shell: true`, POSIX + Windows safe), and tests BOTH:
  - JS program (`fmt`+`strings` build+run) plus `npx gofront --version`, `init app`, `check app`, `build app`, `test app`;
  - WASM `defer/recover` program (`gofront build` succeeds on all Node ≥ 22.13 with zero Node dependency per locked `07-wasm-backend/04` option (a); `gofront test` passes on Node ≥ 25 and refuses Node < 25 with `MIN_WASM_NODE_MAJOR` + `--js-only` hint).

#### E. CI & Ordered Publish (`.github/workflows/ci.yml`)
- `test-matrix` (`ubuntu-latest`, `macos-latest`, `windows-latest`): Node 26.x + Go from `go.mod` (`actions/setup-go@v7`), `GOFRONT_REQUIRE_GO=1`, `go test -race . ./cmd/... ./internal/...` (plain `go test` if `-race` unavailable on Windows runner), `npm test`, `node scripts/build-binaries.js --targets=host`, `node scripts/stage-npm-packages.js --targets=host`, `node scripts/pack-smoke.js`. Keep `npm run check` (with Sentrux), Dependabot auto-format/commit, and `01-prep/05`'s `gofmt`/`go vet`/6-target cross-compile steps on `ubuntu-latest` in `test-matrix`.
- `node-floor` (`ubuntu-latest`, Node 22.13 = `engines.node` minimum, kept from v2.3.0): add `actions/setup-go@v7` (`go-version-file: go.mod`), `npm ci`, `node scripts/build-binaries.js --targets=host`, `node scripts/stage-npm-packages.js --targets=host`, `npm run test:pack`.
- `e2e` (`ubuntu-latest`): Playwright Chromium suite against Go-built examples (`GOFRONT_GO_BIN`).
- `build-pages` (`ubuntu-latest`, `needs: [test-matrix]`): adds `actions/setup-go@v7` + host Go binary build, builds `example/preact` with `GOFRONT_GO_BIN`, and uploads `{index.html,app.js,vendor.js}`.
- `publish` (`permissions: contents: write, id-token: write`, `needs: [test-matrix, node-floor, e2e]`, `if: github.event_name == 'release'`): adds `actions/setup-go@v7`, pre-flights `@gofront` npm scope ownership, builds all 6 binaries + `checksums.txt`, uploads them to the GitHub Release, stages `npm/`, publishes all 6 `@gofront/*` packages first, polls `npm view <pkg>@<ver> version` (retries with backoff), then publishes `<outDir>/root/` (`gofront`) with `--provenance --access public`.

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

- [ ] Task 1: Create `bin/gofront.js` cross-platform launcher (exporting `PKG_SCOPE`/`PLATFORMS`, `#!/usr/bin/env node`, mode `0o755`, `realpathSync` symlink-safe entry guard)
  - Files: `bin/gofront.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/cli/launcher.test.js` from `EXEMPT`)
  - Test: `test/unit/cli/launcher.test.js` (all 6 tuples, Windows `.exe`, `GOFRONT_BINARY_PATH`, `GOFRONT_HELPERS_DIR`, dev fallback, missing-package error message, exit-code forwarding)
  - Done when: `node test/unit/run.js cli/launcher.test.js compiler/plan-paths.test.js` passes
- [ ] Task 2: Add `helpers/wasm-opt.mjs` and wire `GOFRONT_HELPERS_DIR` lookup in `internal/backend/wasm/optimize.go`
  - Files: `helpers/wasm-opt.mjs`, `internal/backend/wasm/optimize.go`
  - Test: `go test ./internal/backend/wasm -run Optimize`
  - Done when: `gofront build --wasm-opt` resolves `helpers/wasm-opt.mjs` via `GOFRONT_HELPERS_DIR` cleanly
- [ ] Task 3: Finalize `helpers/vendor.mjs` JSON contract and verify end-to-end `gofront prep` through `bin/gofront.js`
  - Files: `helpers/vendor.mjs`, `internal/cli/vendor.go`
  - Test: `go test ./internal/cli -run Vendor`
  - Done when: `gofront prep` works end-to-end through `bin/gofront.js`
- [ ] Task 4: Add POSIX/Windows argv, symlink-entry, path-space, and signal-forwarding edge-case tests in launcher tests
  - Files: `test/unit/cli/launcher.test.js`
  - Test: symlink invocation (`realpathSync`), spaces in binary/arg paths, signal exit status (`result.signal ? 1 : 0`), and no-shell invocation assertions
  - Done when: `node test/unit/run.js cli/launcher.test.js` passes 100%
- [ ] Task 5: Create `scripts/build-binaries.js` (importing `PLATFORMS` from `../bin/gofront.js`, `GOTOOLCHAIN: "local"`), gitignore `npm/` (`dist/` already ignored), and exclude `!dist`/`!npm` in `biome.json`
  - Files: `scripts/build-binaries.js`, `.gitignore`, `biome.json`, `test/unit/compiler/plan-paths.test.js` (remove `scripts/build-binaries.js` from `EXEMPT`)
  - Test: `node scripts/build-binaries.js --targets=all` builds all 6 `CGO_ENABLED=0` binaries + valid SHA-256 `checksums.txt`, and `npm run check` passes with `dist/` present
  - Done when: all 6 binaries exist, `(cd dist/bin && sha256sum -c checksums.txt)` passes, and `biome check .` ignores `dist/` and `npm/`
- [ ] Task 6: Create `scripts/stage-npm-packages.js` staging `@gofront/*` manifests plus `<outDir>/root/` manifest with `--targets=host|all` (keeping committed `package.json` `npm ci`-clean and preserving `"binaryen": "^132.0.0"`)
  - Files: `scripts/stage-npm-packages.js`, `test/unit/compiler/plan-paths.test.js` (remove `scripts/stage-npm-packages.js` from `EXEMPT`)
  - Test: `node scripts/stage-npm-packages.js --targets=host` and `node scripts/stage-npm-packages.js --targets=all`
  - Done when: staged `@gofront/*` manifests + `<outDir>/root/package.json` match the pinned schema and preserve `"binaryen"` while `npm ci` stays green
- [ ] Task 7: Add `--check` validator to `scripts/stage-npm-packages.js` and unit tests
  - Files: `scripts/stage-npm-packages.js`, `test/unit/cli/launcher.test.js`
  - Test: `node scripts/stage-npm-packages.js --check` (and negative version-drift test)
  - Done when: `--check` exits `0` on valid staged output and non-zero on version/binaryen drift
- [ ] Task 8: Rewrite `scripts/pack-smoke.js` part 1 — 2-tarball offline pack/install, Windows-safe spawning, CLI & JS smoke (zero `src/compiler.js` import)
  - Files: `scripts/pack-smoke.js`
  - Test: `node scripts/pack-smoke.js` (`--offline --ignore-scripts` install of staged host + staged root tarballs; tests JS `fmt`+`strings` + `--version`/`init`/`check`/`build`/`test` via `process.execPath`, zero `shell: true`)
  - Done when: CLI and JS smoke checks pass on host OS
- [ ] Task 9: Extend `scripts/pack-smoke.js` part 2 — WASM `defer/recover` build/run/test across Node <25 / ≥25
  - Files: `scripts/pack-smoke.js`
  - Test: `node scripts/pack-smoke.js` (WASM `defer/recover` `gofront build` succeeds on Node ≥ 22.13; `gofront test` passes on Node ≥ 25 and refuses Node < 25 with `MIN_WASM_NODE_MAJOR = 25` + `--js-only` hint)
  - Done when: `node scripts/pack-smoke.js` exits `0` on host OS
- [ ] Task 10: Add `test-matrix` (calling `stage-npm-packages.js --targets=host` before `pack-smoke.js`), `e2e` job, and `setup-go` + `--targets=host` on `node-floor` in `.github/workflows/ci.yml` — updating `needs: [test-matrix]` on `publish`/`build-pages` in the same commit — and update `test/unit/cli/toolchain.test.js`
  - Files: `.github/workflows/ci.yml`, `test/unit/cli/toolchain.test.js`
  - Test: validate YAML syntax, run `node test/unit/run.js cli/toolchain.test.js`, and verify `npm run check`/Sentrux/Dependabot/`01-prep/05` Go checks stay on `ubuntu-latest` in `test-matrix`
  - Done when: all 3 OS jobs + `e2e` + `node-floor` with Go are defined cleanly, `needs:` DAG is valid, and `toolchain.test.js` passes
- [ ] Task 11: Upgrade `publish` job (`permissions: contents: write`, `setup-go`, `needs: [test-matrix, node-floor, e2e]`, pre-flight `@gofront` scope check) for ordered `@gofront/*` → `npm view` poll → staged root `gofront --provenance` + GitHub Release assets
  - Files: `.github/workflows/ci.yml`
  - Test: validate YAML and local `npm publish --dry-run` on staged packages
  - Done when: publish job enforces strict ordering and uploads all 6 binaries + `checksums.txt`
- [ ] Task 12: Switch `build-pages` job (`needs: [test-matrix]`, `setup-go`, host Go binary build) to build with the Go binary
  - Files: `.github/workflows/ci.yml`
  - Test: run the exact `build-pages` commands locally against `example/preact`
  - Done when: `build-pages` produces `{index.html,app.js,vendor.js}` without legacy `src/index.js`
