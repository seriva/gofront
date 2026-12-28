# CLI: Flag Parser, Minifier, Assets, PWA & Build Commands in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-backend-expressions-templ-and-parity-plan.md](../05-js-backend/02-js-backend-expressions-templ-and-parity-plan.md) (moved ahead of the ~30.9k-LOC WASM backend so we get a runnable Go CLI and early cold-CLI speed validation on JS projects before porting WASM). Split from the original CLI plan; ports ~2,596 JS LOC across `src/cli/{flags,cli-core,minifier,asset-manager,pwa,colors,project-config}.js` (reusing `internal/diag` from `04-lowering/02`, `internal/backend/shared` `js_tokens.go` and `wasm_marker.go` from `05-js-backend/01`). Prerequisite for [01-wasm-ir-encoder-wat-and-types-plan.md](../07-wasm-backend/01-wasm-ir-encoder-wat-and-types-plan.md) (schedule order) and [01-cli-dev-server-test-runner-and-parity-plan.md](../08-release/01-cli-dev-server-test-runner-and-parity-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/05` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) before executing on `Qwen4 A3B`. **Model tier:** Qwen4 (once refined).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the non-server/non-test core of `internal/cli` on top of `internal/compiler` and `internal/diag`: strict v2.3.0 flag parsing (exit code 2 on unknown flags / missing values), diagnostic formatting, `gofront.json`, `init`, linear JS minifier preserving `0b`/`0o`/`_` literals, path-safe asset manager, PWA service-worker generator, `check`, `build`, and legacy single-file/dir modes.

**Done means:**
- `go test -race -count=5 ./internal/cli/...` passes.
- `gofront check example/...` and `gofront build` (JS projects + `--js-only`) succeed on all 5 JS `example/` projects (`simple`, `gom`, `preact`, `templ`, `webgl`) with parse-valid minified JS, passing all 5 JS Playwright E2E specs and JS `test/perf/bundle-size.js` ceilings via `GOFRONT_GO_BIN` and giving an early real-world cold CLI speed checkpoint before the WASM port (`example/hybrid` activates automatically when `07-wasm-backend/04` injects `LinkWasm`).
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Spec-driven `flags.go`, `colors.go` (on `internal/diag`), `config.go`, `init.go`, `minifier.go`, `assets.go`, `pwa.go`, `check.go`, `build.go`, `legacy.go` | `internal/cli/*.go` | |
| **Excluded: deferred** | Pure-Go HTTP/SSE `dev` server & watcher, `test_runner.go`, `vendor.go` + `helpers/vendor.mjs`, remaining subcommand dispatch, full dual-target CLI parity & E2E gate | Handled in `08-release/01` | Cleanly splits core CLI commands (runnable right after JS backend) from server/runner/WASM |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `cli-core.js` (**1,619L**, +113L; incl. ~450L `dev`/`test`/`prep` deferred to `08-release/01`), `minifier.js` (**516L**, -359L: tokenizer moved to `src/backend/shared/js-tokens.js`), `flags.js` (**107L**, new in `06-hardening-2`), `pwa.js` (140L), `asset-manager.js` (110L), `colors.js` (81L), `project-config.js` (23L) → **2,596L** total | `wc -l src/cli/*.js` on `383e69e2` |
| v2.3.0 additions (`05`–`07`) | `src/cli/flags.js` (`UsageError`, `parseFlags`); `cli-core.js` (`COMMAND_USAGE`, per-command `*_FLAGS`, `splitBenchFlag` for `test`, `unsupportedTargetError`); `minifier.js` has **0 regexes** (all 9 RE2-safe regexes live in `src/backend/shared/js-tokens.js`). Pin exact JS line ranges after `01-prep/05` lands | Read of `src/cli/{flags,cli-core,minifier}.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **Strict flag parser (`flags.go`):** Ports `src/cli/flags.js` + `cli-core.js`'s `COMMAND_USAGE`/`*_FLAGS`/`splitBenchFlag`/`unsupportedTargetError` across `prep`/`vendor`, `init`, `test`, `check`, `build`, `dev`, and legacy form — unknown flags and missing values exit `2` with usage line.
- **Colors (`colors.go`):** Reuses `internal/diag` `log`/TTY/`NO_COLOR`/`FORCE_COLOR` primitives (`04-lowering/02`).
- **Minifier (`minifier.go`):** Imports `internal/backend/shared` (`js_tokens.go`, Layer 1 → Layer 3 valid) instead of duplicating the 372L tokenizer; ports `foldTokens`, `mangleTokens`, and `compressTokens`.
- **Assets & PWA:** Containment guards via `filepath.Rel` + symlink resolution (POSIX & Windows); `options.version` override for determinism, timestamp default matching `src/cli/pwa.js:118`.
- **Zero Node in `build` (locked `07-wasm-backend/04` option a):** Go `gofront build` performs zero Node 25+ check and has zero Node dependency (`MIN_WASM_NODE_MAJOR` lives in `gofront test`, `08-release/01`).

### 2. Invariants & Safety Bounds
- `internal/cli` sits at Layer 1.
- Artifact cleanup only removes `.wasm` files matching `shared.IsGoFrontWasm` (`internal/backend/shared/wasm_marker.go`, `05-js-backend/01` Task 1 — zero forward dep on `07-wasm-backend/01`).
- Every documented flag in `docs/usage.md` keeps its spelling.
- The minifier's output must equal `src/cli/minifier.js` byte for byte: identifier mangling order follows the JS `Map`/`Set` insertion order (`jscompat.OrderedMap`/`OrderedSet`), and any number it re-prints uses `jscompat.FormatNumber`; `src/cli/minifier.js` has **0 regexes** on `383e69e2` (all 9 RE2-safe regexes live in `src/backend/shared/js-tokens.js`).

### 3. Edge Cases & Error Handling
- `gofront check example/...` skips `node_modules`/`.git` and attributes skipped dependents cleanly.
- Path traversal (`../`, symlinks, backslash escapes) rejected on Linux, macOS, and Windows.

---

## Implementation Tasks

> **Pre-refinement:** Split via `/bs-plan` into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) after `01-prep/05` lands before executing on `Qwen4 A3B`.

- [ ] Task 1: Implement `flags.go` strict spec-driven flag parser (`src/cli/flags.js` `parseFlags`/`UsageError`, all 7 `COMMAND_USAGE`/`*_FLAGS` specs, `splitBenchFlag` for `test`, `unsupportedTargetError`)
  - Files: `internal/cli/flags.go`
  - Test: `internal/cli/flags_test.go` (all command specs, unknown flags, missing values, `--flag=val`, `-bench` optional regex, exit code `2`, exact Go flag syntax error messages)
  - Done when: all flags in `docs/usage.md` pass
- [ ] Task 2: Implement `colors.go` (on `internal/diag`) and `config.go` (`gofront.json`)
  - Files: `internal/cli/colors.go`, `internal/cli/config.go`
  - Test: `internal/cli/colors_config_test.go`
  - Done when: matches `src/cli/colors.js` and `src/cli/project-config.js`
- [ ] Task 3: Implement `init.go` scaffolder
  - Files: `internal/cli/init.go`
  - Test: `internal/cli/init_test.go` (creates `app/index.html`, `app/src/main.go`, `.gitignore`, `package.json`; checks `checkScaffoldConflicts`; rejects `--zzz` as dir name with exit `2`)
  - Done when: `go test ./internal/cli -run 'Flags|Colors|Config|Init'` passes
- [ ] Task 4: Port `minifier.go` (`foldTokens`, `mangleTokens`, `compressTokens` on top of `internal/backend/shared.Tokenize`)
  - Files: `internal/cli/minifier.go`
  - Test: `internal/cli/minifier_test.go` (mirrors `test/unit/compiler/minifier{,-stdlib}.test.js`, `0b`/`0o`/`_`)
  - Done when: minified output of every `example/` bundle parses cleanly in Node
- [ ] Task 5: Port `assets.go` and `pwa.go`
  - Files: `internal/cli/assets.go`, `internal/cli/pwa.go`
  - Test: `internal/cli/assets_pwa_test.go` (mirrors `test/unit/cli/{asset-manager,pwa}.test.js`)
  - Done when: asset copy and service-worker injection match JS
- [ ] Task 6: Add Windows/POSIX traversal tests for assets & PWA
  - Files: `internal/cli/assets_pwa_test.go`
  - Test: `../`, symlinks, backslash escapes
  - Done when: `go test ./internal/cli` passes with zero escapes
- [ ] Task 7: Implement `check.go` (all-packages + recursive `...` glob discovery)
  - Files: `internal/cli/check.go`
  - Test: `internal/cli/check_test.go` (mirrors `test/unit/cli/check-all-packages.test.js`)
  - Done when: `gofront check example/...` passes via Go
- [ ] Task 8: Implement `build.go` (JS + `--js-only` + WASM hook via `internal/link.Emitter` + all `BUILD_FLAGS` + sourcemaps + minify + assets + PWA + `shared.IsGoFrontWasm` cleanup; zero Node dependency)
  - Files: `internal/cli/build.go`
  - Test: `internal/cli/build_test.go` (`--release`, `--js-only`, `--no-natives`, `--emit-wat`, `--no-mangle`, `--minify`/`--no-minify`, `--pwa`, `--source-map`, `--target js`; WASM/hybrid target returns clear "WASM backend not wired yet" error until `07-wasm-backend/04` injects `LinkWasm`)
  - Done when: all 5 JS `example/` projects build validly
- [ ] Task 9: Implement `legacy.go` single-file/dir single-shot mode (all `LEGACY_FLAGS`)
  - Files: `internal/cli/legacy.go`
  - Test: `internal/cli/legacy_test.go` (`-o`, `--check`, `--ast`, `--tokens`, `--target js`, `--js-only`, `--no-natives`, `--emit-wat`, `--minify`, `--mangle`, `--release`, `--source-map`, `--copy-assets`, stdout; `--watch`/`--serve` return clear "not wired until `08-release/01`" error)
  - Done when: `go test -race -count=5 ./internal/cli/...` passes
- [ ] Task 10: Wire `check`, `build`, `init`, and legacy modes into `cmd/gofront/main.go` (preserving `--daemon`/`--stdlib-root`, `--version`/`-v`, `--help`/`-h`; stubbing `dev`/`test`/`prep`/`vendor` with clear errors), run 5 JS Playwright E2E specs + JS `bundle-size.js` via `GOFRONT_GO_BIN` + early JS cold-CLI speed check
  - Files: `cmd/gofront/main.go`, `scripts/build-examples.js` (add `GOFRONT_GO_BIN` support for JS examples), `test/perf/bundle-size.js` (add `GOFRONT_GO_BIN` support for JS cases)
  - Test: `cmd/gofront/main_test.go` (`check`, `build`, `init`, legacy exit codes `0`/`1`/`2`, `dev`/`test`/`prep`/`vendor` stub errors), `GOFRONT_GO_BIN=<built-binary> npx playwright test simple.spec.js preact.spec.js gom.spec.js templ.spec.js webgl.spec.js`, JS cases of `GOFRONT_GO_BIN=<built-binary> node test/perf/bundle-size.js`, plus cold timing comparison of `gofront check example/...` and `gofront build` on the 5 JS `example/` projects vs `node src/index.js`
  - Done when: `gofront check example/...` and JS `gofront build` work end-to-end as a standalone Go binary, all 5 JS Playwright specs and JS bundle-size ceilings pass, and cold timing is logged before `07-wasm-backend` starts
