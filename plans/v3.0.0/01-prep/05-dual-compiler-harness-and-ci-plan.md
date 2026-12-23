# Dual-Compiler Test Harness, CI Go Checks & Pre-Commit Hooks — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [04-go-workspace-and-daemon-plan.md](04-go-workspace-and-daemon-plan.md) (Go module, daemon, worker bridge, divergence allowlist). May run in parallel with [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md) (shared file: `test/unit/helpers.js`, different functions: mode dispatch vs snapshot hooks). Prerequisite for Stages `02-frontend`–`08-release`. Refined 2026-12-20 so every task is ≤150 production LOC and directly executable. **Model tier:** Qwen4.  
**Release note:** None — internal dual-compiler test harness, Go CI checks, and pre-commit hooks with no user-visible change until the Go compiler ships in v3.0.0.  

---

## Goal

Wire the persistent Go worker bridge from [04-go-workspace-and-daemon-plan.md](04-go-workspace-and-daemon-plan.md) into `test/unit/helpers.js` behind `GOFRONT_COMPILER=js|go|both` and `GOFRONT_PARITY_STAGE=check|lower|emit`, add Go formatting/vetting/race-test/6-target cross-compile gates to CI and `lefthook.yml`, and configure gopls so GoFront's 582 `.go` fixture/example/stdlib sources never produce spurious Go diagnostics.

**Done means:**
- `test/unit/helpers.js` supports `GOFRONT_COMPILER=js|go|both` with `js` as the default (never spawning Go in `js` mode), routing every helper compile call site and the re-exported `compileDir` through one mode-selected entry point, so `npm test`, `npm run test:e2e`, and `npm run check` stay green; `GOFRONT_PARITY_STAGE=check|lower|emit` lets `both` compare Go before its code generators exist.
- `go test -race . ./cmd/... ./internal/...`, `go vet . ./cmd/... ./internal/...`, `gofmt -l cmd internal stdlib_embed.go`, and `CGO_ENABLED=0` cross-compiles for all 6 targets (`linux/darwin/windows × amd64/arm64`) pass locally and in `.github/workflows/ci.yml`.
- `lefthook.yml` formats and vets only real Go sources (`cmd/`, `internal/`, root `.go`), never GoFront sources under `stdlib/`, `example/`, `test/`.
- `.vscode/settings.json` keeps gopls off the GoFront `.go` sources under `stdlib/`, `example/`, `test/`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `GOFRONT_COMPILER` & `GOFRONT_PARITY_STAGE` harness switch in `test/unit/helpers.js`, CI Go checks & 6-target cross-compile, `lefthook.yml` Go hooks, gopls editor exclusion | `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`, `.github/workflows/ci.yml`, `lefthook.yml`, `.vscode/settings.json`, `docs/architecture.md` | |
| **In scope: target-specific** | Static cross-compile verification (`CGO_ENABLED=0`) for all 6 npm target tuples | `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, `windows/arm64` | |
| **Excluded: deferred** | Test files that import `src/compiler.js` directly stay JS-only under every `GOFRONT_COMPILER` mode; the switch covers only compiles routed through `test/unit/helpers.js` | 42 `test/unit/**/*.test.js` files (`compileDir` ×18, `compileFiles` ×13, `compileWasm` ×4, plus cache internals: `clearParseCache`, `evictParseCache`, `freezePackageCache`, …) | User decision 2026-12-20: these are mostly white-box/cache tests of the JS compiler, replaced by Go `*_test.go` in later plans. "All tests under `both`" claims in `03-checker/02`, `05-js-backend/02`, and `07-wasm-backend/04` therefore cover helper-routed tests only |
| **Excluded: deferred** | Porting lexer, parser, checker, lowerer, backends, CLI subcommands, and npm packaging | Handled in Stages `02-frontend`–`08-release` | Harness and CI gates must land first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Helper compile call sites (root: helpers bind `compileFiles`, `compileDir`, `compileWasm as compileWasmSource` straight from `src/compiler.js`) | 7 call sites reach the JS compiler directly: `compileSourceFile` (`:126`), `compileWasm` non-stdlib fast path (`:142`), `compileDts` (`:176`), `lazyHybridProjectSuite` (`:632`), `compileHybridProject` (`:657`), `runProgramInDir` (`:695`, behind `runProgram`/`assertOutput`/`assert*ProgramOutput`), `lazyOutputSuite` (`:812`), plus the `compileDir` re-export (`:18-23,37-39`). Patching only four helpers would leave the execution suites JS-only | `grep -n -E 'compileFiles\(\|compileDir\(\|compileWasmSource\(' test/unit/helpers.js` |
| Direct `src/compiler.js` importers | 42 test files import `src/compiler.js` directly (`compileDir` ×18, `compileFiles` ×13, `CompileError` ×9, `clearParseCache` ×9, `compileSingleFile` ×5, `compileWasm` ×4, …) and bypass any helpers switch → Excluded row (user decision) | `grep -rl -E 'from "(\.\./)+src/compiler\.js"' test/unit \| grep '\.test\.js$' \| wc -l` → 42 |
| Error classes | `CompileError(errors)` (`src/compiler.js:140-146`) carries `errors[]`; `toCompileResult` (`helpers.js:111-118`) tests `instanceof CompileError`, so a reconstructed Go error must be that class. `InternalCompilerError(cause)` (`src/compiler.js:153-161`) itself prefixes `internal compiler error: ` and appends the issues URL, so a daemon message that already carries the prefix would print it twice | Read of `src/compiler.js:140-161`, `test/unit/helpers.js:111-118` |
| Pre-commit Go glob (root: lefthook's `*` matches `/`) | In lefthook 2.3.2, `glob: "*.go"` (and any list containing it) matches `stdlib/fmt/print.go`, `cmd/gofront/main.go`, and `root.go` alike. The repo tracks 582 GoFront `.go` files (`example/` 39, `stdlib/` 68, `test/` 475) and `gofmt -l stdlib example` lists 53 of them, so an unscoped gofmt hook would rewrite or reject GoFront sources. `glob: "*.go"` + `exclude: ["stdlib/**", "example/**", "test/**"]` matches only `cmd/…`, `internal/…`, and root `.go` files | Probe 2026-12-20: scratch git repo + `node_modules/.bin/lefthook run pre-commit --all-files` echoing `{all_files}` per glob variant; `git ls-files '*.go' \| cut -d/ -f1 \| sort \| uniq -c`; `gofmt -l stdlib example \| wc -l` → 53 |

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
Single dispatch point (root fix for the 7 direct call sites in Verified Gaps): `helpers.js` stops binding `compileFiles`, `compileDir`, and `compileWasm as compileWasmSource` from `src/compiler.js` to its call sites. It imports them as `jsCompileFiles`, `jsCompileDir`, and `jsCompileWasm` and defines three module-local wrappers under the old names (`compileFiles`, `compileDir`, `compileWasmSource`) with identical signatures and return/throw contracts. Each wrapper reads `getCompilerMode()` per call (so tests can toggle `process.env.GOFRONT_COMPILER` in-process) and dispatches to JS, Go, or both. Every existing call site (`:126`, `:142`, `:176`, `:632`, `:657`, `:695`, `:812`) and the public `compileDir` re-export then route through the switch without being edited one by one, and `compileDts` reaches Go via `compileDir`.

Behavior:
- `"js"` (default): exact existing code path; `go-bridge.js` is never started.
- `"go"`: the wrappers call `callGoSync("compileFiles" | "compileDir" | "compileWasm", { files | dir | source, options })` and map an `RPCError` through `reconstructGoError` before throwing. Until Stages `02-frontend`–`07-wasm-backend` register those handlers, the daemon returns `MethodNotFound`, which surfaces clearly via `reconstructGoError`.
- `"both"`: runs JS first, runs Go, compares verdict/diagnostics/output via `diffCompileResults` (consulting `findDivergence` from `test/unit/go-divergences.js` before failing, and calling `markDivergenceUsed` on a hit), throws an `Error` with the diff for any unregistered divergence, and returns (or rethrows) the JS result so downstream runtime tests still execute. `testFile` comes from `globalThis.__GOFRONT_TEST_FILE` (set by `test/unit/worker.js:34`), `testName` from the running test, `stage` from the entry point (`compileWasm` → `"wasm"`, else `"js"`) or from `GOFRONT_PARITY_STAGE` below.

**Parity stage (`GOFRONT_PARITY_STAGE=check|lower|emit`, default `emit`; only meaningful with `GOFRONT_COMPILER=both`).** Until `05-js-backend/02` registers `compileFiles`/`compileDir`, Go cannot answer a helper's full compile, so `both` alone would fail every test with `MethodNotFound`. The stage tells the wrappers how far down the pipeline to compare; the JS result is always returned:
- `"check"` (`03-checker/02` onward): the wrapper runs the JS compile with `{ keepSideTables: true }` (`01-prep/01–03`), then calls Go `check` with the same inputs (`{ files | dir | source, options }`), and diffs the verdict, the diagnostics (file, line, UTF-16 col, message, in order), and each package's `Info` serialized by `test/unit/side-tables-json.js` (`01-prep/01–03` format). Divergence `stage` is `"checker"`.
- `"lower"` (`04-lowering/02` onward): as `"check"`, plus Go `lower` returns each package's lowered AST (`MarshalParityJSON`) and `LowerResult` in the same format; both are diffed. Divergence `stage` is `"lower"`.
- `"emit"`: the full-output comparison above (`05-js-backend/02` and `07-wasm-backend/04` onward).
- With `GOFRONT_COMPILER=go`, any stage other than `emit` throws `Error("GOFRONT_PARITY_STAGE=<s> needs GOFRONT_COMPILER=both")`. An invalid value throws `Error("invalid GOFRONT_PARITY_STAGE='<s>' (expected check, lower, or emit)")`.

`reconstructGoError(rpcErr)` mapping: `CompileError` → `new CompileError(diagnostics)` using the `src/compiler.js` class, so `toCompileResult`'s `instanceof` check (`helpers.js:111-118`) keeps working; `InternalCompilerError` → `new InternalCompilerError(new Error(rpcErr.message))` (the class adds the prefix and issues URL); any other kind → `new Error(\`${kind}: ${message}\`)`.
- `withTempDir` `cleanup()`: adds `if (isGoBridgeActive()) evictGoCachesUnder(dir);` right next to the existing JS evictions.

### 2. Invariants & Safety Bounds
- `GOFRONT_COMPILER=js` adds zero child processes and zero overhead to existing tests.
- Always pass `. ./cmd/... ./internal/...` (never `./...`) to `go list`, `go vet`, and `go test` at the repo root so Go does not try to load GoFront source files under `example/`, `stdlib/`, or `test/unit/fixtures/`.
- Pre-commit Go hooks and `gofmt` touch only `cmd/`, `internal/`, and root `.go` files: the 582 tracked GoFront `.go` files under `example/`, `stdlib/`, and `test/` are not Go and must never be formatted or vetted as Go.

### 3. Edge Cases & Error Handling
- `GOFRONT_COMPILER=invalid` → throws `Error("invalid GOFRONT_COMPILER='invalid' (expected js, go, or both)")`.
- Until `01-prep/01–03` lands, `keepSideTables` is absent: the `check` stage diffs verdict and diagnostics only without crashing.

---

## Implementation Tasks

### Phase 1: Dual-compiler switch & differential helper in `test/unit/helpers.js`
- [ ] Task 1.1: Add `getCompilerMode`, `reconstructGoError`, and `diffCompileResults` to `test/unit/helpers.js`
  - Files: `test/unit/helpers.js`
  - Test: `test/unit/compiler/go-bridge.test.js` (default `"js"`, valid `"go"`/`"both"`, invalid value throws; `reconstructGoError` yields an `instanceof CompileError` with `errors` = diagnostics, an `InternalCompilerError` whose message has the prefix exactly once, and `Error("<kind>: …")` otherwise; table-driven `diffCompileResults`: matching OK, matching `CompileError`, verdict mismatch (`ok` vs `CompileError`), message mismatch, JS/WASM byte mismatch, and an allowlisted `test/unit/go-divergences.js` entry returning `null`)
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 1.2: Route every helper compile through one mode-selected entry point (`go` mode) and add `withTempDir` eviction
  - Files: `test/unit/helpers.js`
  - Test: default `GOFRONT_COMPILER=js` leaves `isGoBridgeActive() === false` after `compile`, both `compileWasm` paths (non-stdlib fast path and Go-source-stdlib path), `compileDts`, the re-exported `compileDir`, and `runProgram`; `GOFRONT_COMPILER=go` makes each of those raise `MethodNotFound` through `reconstructGoError` (no direct `src/compiler.js` call reached) until Stages `02-frontend`–`07-wasm-backend` register compile handlers; `withTempDir` triggers `evictGoCachesUnder` when the bridge is active
  - Done when: `GOFRONT_COMPILER=js npm test` passes with zero regressions and `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 1.3: `both` mode: run JS then Go, diff, consult divergences, return the JS result
  - Files: `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: with `GOFRONT_GO_BIN` pointed at a stub daemon script written into a `withTempDir` dir (answers `compileFiles`/`compileDir`/`compileWasm` with canned results): identical result → JS result returned; differing output with no divergence entry → throws an `Error` carrying the diff; differing output matched by a divergence entry (by `testFile` from `globalThis.__GOFRONT_TEST_FILE`, `testName`, `stage`) → JS result returned and `unusedDivergences` no longer lists it; JS `CompileError` vs Go `CompileError` with equal diagnostics → JS error rethrown
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%
- [ ] Task 1.4: `GOFRONT_PARITY_STAGE=check|lower|emit` in the `both` wrappers
  - Files: `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: with the stub daemon from Task 1.3 answering `check`/`lower`: `check` stage calls only Go `check` (never `compileFiles`) and diffs verdict, ordered diagnostics and `Info` JSON; `lower` stage additionally diffs lowered AST + `LowerResult` JSON; matched divergence entries with stage `"checker"`/`"lower"` are honoured; `GOFRONT_COMPILER=go` with `check` throws the pinned message; invalid stage throws. Until `01-prep/01–03` lands, `keepSideTables` is absent: the `check` stage then diffs verdict and diagnostics only and the test asserts that fallback
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%

### Phase 2: CI Go checks, 6-target cross-compile check & pre-commit hook
- [ ] Task 2.1: Add `gofmt`, `go vet`, `go test -race`, and 6-target `CGO_ENABLED=0` cross-compile check to `.github/workflows/ci.yml` (Go 1.26 itself is installed by `01-prep/04` Task 1.3)
  - Files: `.github/workflows/ci.yml`
  - Test: run locally: `gofmt -l cmd internal stdlib_embed.go` (empty), `go vet . ./cmd/... ./internal/...`, `go test -race . ./cmd/... ./internal/...`, and `CGO_ENABLED=0 GOOS=<os> GOARCH=<arch> go build -o /dev/null ./cmd/gofront` for all 6 tuples (`linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, `windows/arm64`)
  - Done when: all 6 static cross-compiles exit `0` and `.github/workflows/ci.yml` contains the steps
- [ ] Task 2.2: Add `gofmt` and `go vet` pre-commit checks in `lefthook.yml`
  - Files: `lefthook.yml`
  - Test: run `lefthook run pre-commit` with only a `stdlib/fmt/print.go` (GoFront) change staged → the Go commands are skipped; with a `cmd/gofront/main.go` change staged → `gofmt -w {staged_files}` (`stage_fixed: true`) and `go vet . ./cmd/... ./internal/...` run. Scoping uses `glob: "*.go"` + `exclude: ["stdlib/**", "example/**", "test/**"]`: lefthook 2.3.2's `*` matches `/`, so a bare `*.go` (or a glob list containing it) also selects GoFront sources (see Verified Gaps)
  - Done when: `lefthook.yml` formats/vets only staged `cmd/`, `internal/`, and root `.go` files and `npm run check` passes
- [ ] Task 2.3: Keep gopls off GoFront sources
  - Files: `.vscode/settings.json` (new; `"gopls": { "build.directoryFilters": ["-stdlib", "-example", "-test", "-node_modules", "-npm", "-dist"] }`), `docs/architecture.md` (one line for other editors: the same `directoryFilters` in the editor's gopls config)
  - Test: open `stdlib/fmt/print.go` and `internal/stdlibfs/stdlibfs.go` in VS Code with gopls: the first shows no Go diagnostics, the second is analysed; `gopls check internal/stdlibfs/stdlibfs.go` exits `0`
  - Done when: the root module's 582 GoFront `.go` files under `stdlib/`, `example/`, `test/` produce no gopls diagnostics (they are inside the root module because `//go:embed` cannot reach outside it)
