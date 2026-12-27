# Dual-Compiler Test Harness, CI Go Checks & Pre-Commit Hooks — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [04-go-workspace-and-daemon-plan.md](04-go-workspace-and-daemon-plan.md) (Go module, daemon, worker bridge, divergence allowlist) and builds on [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md) (Completed 2026-12-27 at `754583fb`, which already wrapped `compileFiles`/`compileDir`/`compileWasmSource` behind `withOutputSnapshot`, added async-safe `currentTestName` tracking in `runTest`, and added `keepSideTables` + `test/unit/side-tables-json.js`). Prerequisite for Stages `02-frontend`–`08-release`. Refined 2026-12-20 (re-audited 2026-12-27) with Frontier-sized tasks. **Model tier:** Frontier (Tasks 2–4 edit the 1,519L `test/unit/helpers.js` with 3-mode dispatch inside `withOutputSnapshot`, non-throwing `compileWasm`, base64 decoding, and `serializeSideTables` parity diffing).  
**Release note:** None — internal dual-compiler test harness, Go CI checks, and pre-commit hooks with no user-visible change until the Go compiler ships in v3.0.0.  

---

## Goal

Wire the persistent Go worker bridge from [04-go-workspace-and-daemon-plan.md](04-go-workspace-and-daemon-plan.md) into `test/unit/helpers.js` behind `GOFRONT_COMPILER=js|go|both` and `GOFRONT_PARITY_STAGE=check|lower|emit`, add Go formatting/vetting/race-test/6-target cross-compile gates to CI and `lefthook.yml`, and configure gopls so GoFront's 610 `.go` fixture/example/stdlib sources never produce spurious Go diagnostics.

**Done means:**
- `test/unit/helpers.js` supports `GOFRONT_COMPILER=js|go|both` with `js` as the default (never spawning Go in `js` mode), routing every helper compile call site and the re-exported `compileDir` through one mode-selected entry point, so `npm test`, `npm run test:e2e`, and `npm run check` stay green; `GOFRONT_PARITY_STAGE=check|lower|emit` lets `both` compare Go before its code generators exist.
- `test -z "$(gofmt -l cmd internal stdlib_embed.go)"`, `go vet . ./cmd/... ./internal/...`, `go test -race . ./cmd/... ./internal/...`, and `CGO_ENABLED=0` cross-compiles for all 6 targets (`linux/darwin/windows × amd64/arm64`) pass locally and in `.github/workflows/ci.yml`.
- `lefthook.yml` formats and vets only real Go sources (`cmd/`, `internal/`, root `.go`), never GoFront sources under `stdlib/`, `example/`, `test/`.
- `.vscode/settings.json` keeps gopls off the GoFront `.go` sources under `stdlib/`, `example/`, `test/`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `GOFRONT_COMPILER` & `GOFRONT_PARITY_STAGE` harness switch in `test/unit/helpers.js`, nested-runner & tail-script env isolation, CI Go checks & 6-target cross-compile, `lefthook.yml` Go hooks, gopls editor exclusion (`.vscode/settings.json` + `.gitignore`) | `test/unit/helpers.js`, `test/unit/compiler/{go-bridge,runner,fast-tier,output-snapshot}.test.js`, `test/unit/cli/toolchain.test.js`, `scripts/run-test-tail.js`, `.github/workflows/ci.yml`, `lefthook.yml`, `.gitignore`, `.vscode/settings.json`, `docs/architecture.md` | |
| **In scope: target-specific** | Static cross-compile verification (`CGO_ENABLED=0`) for all 6 npm target tuples | `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, `windows/arm64` | |
| **Excluded: deferred** | Test files that import `src/compiler.js` directly stay JS-only under every `GOFRONT_COMPILER` mode; the switch covers only compiles routed through `test/unit/helpers.js` | 47 `test/unit/**/*.test.js` files (`compileDir`, `compileFiles`, `compileWasm`, plus cache internals: `clearParseCache`, `evictParseCache`, `freezePackageCache`, …) | User decision 2026-12-20: these are mostly white-box/cache tests of the JS compiler, replaced by Go `*_test.go` in later plans. "All tests under `both`" claims in `03-checker/02`, `05-js-backend/02`, and `07-wasm-backend/04` therefore cover helper-routed tests only |
| **Excluded: deferred** | Porting lexer, parser, checker, lowerer, backends, CLI subcommands, and npm packaging | Handled in Stages `02-frontend`–`08-release` | Harness and CI gates must land first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `754583fb` (post-`01-prep/01`, 2026-12-27; original probes 2026-12-20 on `ff333997`, re-audited 2026-12-27).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Helper compile call sites (root: single wrapper seam in `test/unit/helpers.js:210-220` only calls `*Real` JS functions) | `01-prep/01` already routed all 7 call sites (`compileSourceFile` `:380`, `compileWasm` non-stdlib fast path `:396`, `compileDts` `:430`, `lazyHybridProjectSuite` `:886`, `compileHybridProject` `:911`, `runProgramInDir` `:949`, `lazyOutputSuite` `:1066`) and the `compileDir` re-export (`:40`) through three `withOutputSnapshot` wrappers (`compileFiles`, `compileDir`, `compileWasmSource` at `:210-220`) over `*Real` (`:23-25`), and added async-safe `currentTestName` tracking in `runTest` (`:85,1276-1326`). Plugging the mode switch inside those three wrappers covers every helper compile site in one place | `grep -n -E 'compileFiles\(\|compileDir\(\|compileWasmSource\(' test/unit/helpers.js`; read of `test/unit/helpers.js:21-48,209-221,1276-1326` |
| Direct `src/compiler.js` importers | 47 test files import `src/compiler.js` directly and bypass any helpers switch → Excluded row (user decision) | `grep -rl -E 'from "(\.\./)+src/compiler\.js"' test/unit \| grep '\.test\.js$' \| wc -l` → 47 |
| Error classes & `compileWasm` return contract | `CompileError(errors)` (`src/compiler.js:141-147`) carries `errors[]`; `toCompileResult` (`helpers.js:365-372`) tests `instanceof CompileError`, so a reconstructed Go error for `compileFiles`/`compileDir` must be that class. **Crucial sibling difference:** `compileWasm` (`src/compiler.js:1871-1873,1890-1892`) does **not** throw `CompileError` — it returns `{ wasm: null, errors }`, and `helpers.js:396` does not wrap `compileWasmSource` in `toCompileResult` (and also passes `{ ...options, ast }`, whose JS `ast` must be stripped before JSON RPC). `InternalCompilerError(cause)` (`src/compiler.js:154-164`) itself prefixes `internal compiler error: ` and appends the issues URL, so a daemon message that already carries the prefix would print it twice | Read of `src/compiler.js:141-164,1851-1910`, `test/unit/helpers.js:365-402` |
| Nested runners & tail-script env isolation | `test/unit/worker.js:38` sets `globalThis.__GOFRONT_TEST_FILE = "./..."` (with leading `./`) while `04`'s `go-divergences.json` omits `./`. `test/unit/compiler/runner.test.js:161-168`, `test/unit/compiler/fast-tier.test.js:27-33`, `test/unit/compiler/output-snapshot.test.js:199-212` (`runDirectChild`), `test/unit/cli/toolchain.test.js:193-198` (`runCheckfuzzTestsWithoutGo`), and `scripts/run-test-tail.js:10-12` strip `GOFRONT_OUTPUT_SNAPSHOT*` (and `TEST_*` where applicable) but inherit `GOFRONT_COMPILER` and `GOFRONT_PARITY_STAGE`, which would leak into nested `run.js`/direct-child/perf runs | Read of `test/unit/worker.js:38`, `test/unit/helpers.js:1252-1258`, `test/unit/compiler/{runner,fast-tier,output-snapshot}.test.js`, `test/unit/cli/toolchain.test.js:190-198`, `scripts/run-test-tail.js:10-12` |
| Pre-commit Go glob & `gofmt -l` exit code (root: lefthook's `*` matches `/`) | In lefthook 2.3.2, `glob: "*.go"` (and any list containing it) matches `stdlib/fmt/print.go`, `cmd/gofront/main.go`, and `root.go` alike. The repo tracks 610 GoFront `.go` files (`example/` 39, `stdlib/` 68, `test/` 503) and `gofmt -l stdlib example` lists 22 unformatted files plus syntax errors on GoFront `async` declarations, so an unscoped gofmt hook would rewrite or reject GoFront sources. `glob: "*.go"` + `exclude: ["stdlib/**", "example/**", "test/**"]` matches only `cmd/…`, `internal/…`, and root `.go` files. In CI, `gofmt -l` exits `0` even when files need formatting, so the check must assert `test -z "$(gofmt -l …)"`. Also `.gitignore:26` currently ignores `.vscode/` | Probe 2026-12-20 (lefthook scratch repo); re-probed 2026-12-26: `git ls-files '*.go' \| cut -d/ -f1 \| sort \| uniq -c`; `gofmt -l stdlib example`; `.gitignore:26` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Dual-Compiler Harness Switch (`test/unit/helpers.js`)
Exact new exports:
```js
export function getCompilerMode() // reads process.env.GOFRONT_COMPILER ?? "js"; valid: "js" | "go" | "both"
export function reconstructGoError(rpcErr) // CompileError | InternalCompilerError | Error
export function diffCompileResults(jsOut, goOut, label, { testFile, testName, stage, divergences } = {}) // returns null if equal (or allowlisted in go-divergences.json), else concise diff string
```
Single dispatch point (root fix for the 7 compile call sites in Verified Gaps): `helpers.js` already imports `compileFilesReal`, `compileDirReal`, and `compileWasmSourceReal` (`:23-25`) and wraps them in `compileFiles`, `compileDir`, and `compileWasmSource` (`:210-220`) via `withOutputSnapshot`. Place the mode-selected dispatch inside those three wrappers (inside `withOutputSnapshot`, keeping identical signatures and return/throw contracts). Each wrapper reads `getCompilerMode()` per call (so tests can toggle `process.env.GOFRONT_COMPILER` in-process) and dispatches to JS (`*Real`), Go, or both. Every existing call site (`:380`, `:396`, `:430`, `:886`, `:911`, `:949`, `:1066`) and the public `compileDir` re-export (`:40`) then route through the switch without being edited one by one, and `compileDts` reaches Go via `compileDir`.

Behavior:
- `"js"` (default): exact existing code path; `go-bridge.js` is never started.
- `"go"`: the wrappers call `callGoSync("compileFiles" | "compileDir" | "compileWasm", { files | dir | source, options })` (stripping the non-serializable JS `ast` property from `compileWasm` `options` first). Because NDJSON carries binary WASM as base64, decode `res.wasm` before returning or diffing (`typeof res.wasm === "string" ? new Uint8Array(Buffer.from(res.wasm, "base64")) : res.wasm`). For `compileFiles` and `compileDir`, any `RPCError` is mapped through `reconstructGoError` and thrown. For `compileWasmSource`, `RPCError{Kind: "CompileError"}` is **returned** as `{ wasm: null, errors: rpcErr.diagnostics }` (matching JS `compileWasm`'s non-throwing contract at `src/compiler.js:1871-1892`), while any other `RPCError` (`InternalCompilerError`, `MethodNotFound`, …) is mapped through `reconstructGoError` and thrown. Until Stages `02-frontend`–`07-wasm-backend` register those handlers, the daemon returns `MethodNotFound`, which surfaces clearly via `reconstructGoError`.
- `"both"`: runs JS first, runs Go, normalizes `compileWasm`'s `{ wasm: null, errors }` and Go's `CompileError` into the same compile-error shape, compares verdict/diagnostics/output via `diffCompileResults` (consulting `findDivergence` from `test/unit/go-divergences.js` before failing, and calling `markDivergenceUsed` on a hit), throws an `Error` with the diff for any unregistered divergence, and returns (or rethrows) the JS result so downstream runtime tests still execute. `testFile` comes from `currentTestFile()` (`helpers.js:1252`, works in both workers and direct runs) stripped of leading `./`, `testName` from the existing `currentTestName` tracked in `runTest` (`helpers.js:85,1276-1326`, defaulting to `"<top-level>"` and reset on sync exit/catch and inside `settle()` for async tests), `stage` from the entry point (`compileWasm` → `"wasm"`, else `"js"`) or from `GOFRONT_PARITY_STAGE` below.

**Parity stage (`GOFRONT_PARITY_STAGE=check|lower|emit`, default `emit`; only meaningful with `GOFRONT_COMPILER=both`).** Until `05-js-backend/02` registers `compileFiles`/`compileDir`, Go cannot answer a helper's full compile, so `both` alone would fail every test with `MethodNotFound`. The stage tells the wrappers how far down the pipeline to compare; the JS result is always returned. `helpers.js` imports `serializeSideTables` directly from `./side-tables-json.js` (landed in `01-prep/01`, which returns sorted JSON `{ packages: [{ pkgName, parsed, lowered }] }`):
- `"check"` (`03-checker/02` onward): the wrapper runs the JS compile with `{ keepSideTables: true }`, then calls Go `check` with the same inputs (`{ files | dir | source, options }`), and diffs the verdict, the diagnostics (file, line, UTF-16 col, message, in order), and (on a successful compile with `res.sideTables`) each package's `parsed` side-table section from `serializeSideTables(res.sideTables)`. Divergence `stage` is `"checker"`.
- `"lower"` (`04-lowering/02` onward): as `"check"`, plus Go `lower` returns each package's lowered AST (`MarshalParityJSON`) and `LowerResult`, diffed against both `parsed` and `lowered` in `serializeSideTables(res.sideTables)`. Divergence `stage` is `"lower"`.
- `"emit"`: the full-output comparison above (`05-js-backend/02` and `07-wasm-backend/04` onward).
- With `GOFRONT_COMPILER=go`, any stage other than `emit` throws `Error("GOFRONT_PARITY_STAGE=<s> needs GOFRONT_COMPILER=both")`. An invalid value throws `Error("invalid GOFRONT_PARITY_STAGE='<s>' (expected check, lower, or emit)")`.

`reconstructGoError(rpcErr)` mapping: `CompileError` → `new CompileError(diagnostics)` using the `src/compiler.js` class, so `toCompileResult`'s `instanceof` check (`helpers.js:365-372`) keeps working; `InternalCompilerError` → `new InternalCompilerError(new Error(rpcErr.message))` (import `InternalCompilerError` alongside `CompileError` in `helpers.js`; the class adds the prefix and issues URL); any other kind → `new Error(\`${kind}: ${message}\`)`.
- `withTempDir` `cleanup()` (`helpers.js:311-319`): adds `if (isGoBridgeActive()) evictGoCachesUnder(dir);` right next to the existing JS evictions.
- Nested & tail-script runner isolation: `test/unit/compiler/runner.test.js`, `test/unit/compiler/fast-tier.test.js`, `test/unit/compiler/output-snapshot.test.js` (`runDirectChild`), and `test/unit/cli/toolchain.test.js` (`runCheckfuzzTestsWithoutGo`) strip `GOFRONT_COMPILER` and `GOFRONT_PARITY_STAGE` alongside `GOFRONT_OUTPUT_SNAPSHOT*`/`TEST_*` in their clean child env; `scripts/run-test-tail.js` (which spawns `test/perf/zero-alloc.js` and `test/perf/growth.js`, importing `compile` from `helpers.js`) strips `GOFRONT_PARITY_STAGE` alongside `GOFRONT_OUTPUT_SNAPSHOT*` so timing/perf runs are not skewed in `both` mode while inheriting `GOFRONT_COMPILER`.

### 2. Invariants & Safety Bounds
- `GOFRONT_COMPILER=js` adds zero child processes and zero overhead to existing tests.
- Always pass `. ./cmd/... ./internal/...` (never `./...`) to `go list`, `go vet`, and `go test` at the repo root so Go does not try to load GoFront source files under `example/`, `stdlib/`, or `test/unit/fixtures/`.
- Pre-commit Go hooks and `gofmt` touch only `cmd/`, `internal/`, and root `.go` files: the 610 tracked GoFront `.go` files under `example/`, `stdlib/`, and `test/` are not Go and must never be formatted or vetted as Go.

### 3. Edge Cases & Error Handling
- `GOFRONT_COMPILER=invalid` → throws `Error("invalid GOFRONT_COMPILER='invalid' (expected js, go, or both)")`.
- On a compile error in `check`/`lower` stage, `res.sideTables` is absent: diff verdict and diagnostics only without invoking `serializeSideTables`.

---

## Implementation Tasks

- [ ] Task 1: Add `getCompilerMode`, `reconstructGoError`, and `diffCompileResults` to `test/unit/helpers.js`
  - Files: `test/unit/helpers.js`
  - Test: `test/unit/compiler/go-bridge.test.js` (default `"js"`, valid `"go"`/`"both"`, invalid value throws; `reconstructGoError` yields an `instanceof CompileError` with `errors` = diagnostics, an `InternalCompilerError` whose message has the prefix exactly once, and `Error("<kind>: …")` otherwise; table-driven `diffCompileResults`: matching OK, matching `CompileError`, verdict mismatch (`ok` vs `CompileError`), message mismatch, JS/WASM byte mismatch, and an allowlisted `test/unit/go-divergences.js` entry returning `null`)
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 2: Route every helper compile through one mode-selected entry point (`go` mode), add `withTempDir` eviction, and isolate nested & tail runners
  - Files: `test/unit/helpers.js`, `test/unit/compiler/runner.test.js`, `test/unit/compiler/fast-tier.test.js`, `test/unit/compiler/output-snapshot.test.js`, `test/unit/cli/toolchain.test.js`, `scripts/run-test-tail.js`
  - Test: default `GOFRONT_COMPILER=js` leaves `isGoBridgeActive() === false` after `compile`, both `compileWasm` paths (non-stdlib fast path and Go-source-stdlib path), `compileDts`, the re-exported `compileDir`, and `runProgram`; `GOFRONT_COMPILER=go` makes each of those raise `MethodNotFound` through `reconstructGoError` (dispatched inside the existing `withOutputSnapshot` wrappers at `helpers.js:210-220`, no direct `*Real` call reached; `compileWasm` strips `ast` before RPC, decodes base64 `res.wasm` to `Uint8Array`, and returns `{ wasm: null, errors }` on `CompileError` while still throwing on `MethodNotFound`/`InternalCompilerError`); `withTempDir` triggers `evictGoCachesUnder` when the bridge is active
  - Done when: `GOFRONT_COMPILER=js npm test` passes with zero regressions and `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 3: `both` mode: run JS then Go, diff, consult divergences using `currentTestFile()` + `currentTestName`, and return the JS result
  - Files: `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: with `GOFRONT_GO_BIN` pointed at a `chmod 0o755` stub daemon script written into a `withTempDir` dir (calling `await closeGoBridge()` before and after swapping `GOFRONT_GO_BIN`; answers `compileFiles`/`compileDir`/`compileWasm` with canned results including base64 `wasm`): identical result → JS result returned; differing output with no divergence entry → throws an `Error` carrying the diff; differing output matched by a divergence entry (by `currentTestFile()` stripped of `./`, existing `currentTestName` from `runTest` including inside `async` tests, `stage`) → JS result returned and `unusedDivergences` no longer lists it; JS `CompileError` vs Go `CompileError` with equal diagnostics → JS error rethrown (`compileFiles`/`compileDir`) or `{ wasm: null, errors }` returned (`compileWasm`)
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%
- [ ] Task 4: `GOFRONT_PARITY_STAGE=check|lower|emit` in the `both` wrappers
  - Files: `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: with the stub daemon from Task 3 (`await closeGoBridge()` around `GOFRONT_GO_BIN` swaps) answering `check`/`lower`: `check` stage passes `{ keepSideTables: true }` to JS, calls only Go `check` (never `compileFiles`), and diffs verdict, ordered diagnostics, and each package's `parsed` section from `serializeSideTables(res.sideTables)`; `lower` stage additionally diffs each package's `lowered` section from `serializeSideTables(res.sideTables)`; compile-error cases diff verdict and diagnostics only; matched divergence entries with stage `"checker"`/`"lower"` are honoured; `GOFRONT_COMPILER=go` with `check` throws the pinned message; invalid stage throws
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%
- [ ] Task 5: Add `gofmt`, `go vet`, `go test -race`, and 6-target `CGO_ENABLED=0` cross-compile check to `.github/workflows/ci.yml` (Go 1.26 itself is wired to `go.mod` by `01-prep/04` Task 3)
  - Files: `.github/workflows/ci.yml`
  - Test: run locally: `test -z "$(gofmt -l cmd internal stdlib_embed.go)"` (fails if any Go file needs formatting, since `gofmt -l` exits `0`), `go vet . ./cmd/... ./internal/...`, `go test -race . ./cmd/... ./internal/...`, and `CGO_ENABLED=0 GOOS=<os> GOARCH=<arch> go build -o /dev/null ./cmd/gofront` for all 6 tuples (`linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, `windows/arm64`)
  - Done when: all 6 static cross-compiles exit `0` and `.github/workflows/ci.yml` contains the steps
- [ ] Task 6: Add `gofmt` and `go vet` pre-commit checks in `lefthook.yml`
  - Files: `lefthook.yml`
  - Test: run `lefthook run pre-commit` with only a `stdlib/fmt/print.go` (GoFront) change staged → the Go commands are skipped; with a `cmd/gofront/main.go` change staged → `go-format` (`priority: 1`, `gofmt -w {staged_files}`, `stage_fixed: true`) and `go-vet` (`priority: 2`, `go vet . ./cmd/... ./internal/...`) run. Scoping uses `glob: "*.go"` + `exclude: ["stdlib/**", "example/**", "test/**"]`: lefthook 2.3.2's `*` matches `/`, so a bare `*.go` (or a glob list containing it) also selects GoFront sources (see Verified Gaps)
  - Done when: `lefthook.yml` formats/vets only staged `cmd/`, `internal/`, and root `.go` files and `npm run check` passes
- [ ] Task 7: Keep gopls off GoFront sources
  - Files: `.gitignore` (change `.vscode/` to `.vscode/*` and `!.vscode/settings.json` so personal VS Code state stays ignored while the shared config is tracked), `.vscode/settings.json` (new; Biome-formatted tab-indented JSON with `"gopls": { "build.directoryFilters": ["-stdlib", "-example", "-test", "-node_modules", "-npm", "-dist"] }`), `docs/architecture.md` (one line for other editors: the same `directoryFilters` in the editor's gopls config)
  - Test: validate `.vscode/settings.json` parses as valid JSON with the expected `gopls["build.directoryFilters"]` array, confirm `git check-ignore -q .vscode/settings.json` exits `1` (tracked) while `.vscode/other.json` stays ignored, and run `npm run check` (Biome validates `.vscode/settings.json`); optional manual check when `gopls` is installed in VS Code: `stdlib/fmt/print.go` shows no Go diagnostics and `internal/stdlibfs/stdlibfs.go` is analysed
  - Done when: `.vscode/settings.json` is tracked, valid, and excludes the root module's 610 GoFront `.go` files under `stdlib/`, `example/`, `test/` from gopls (they are inside the root module because `//go:embed` cannot reach outside it)
