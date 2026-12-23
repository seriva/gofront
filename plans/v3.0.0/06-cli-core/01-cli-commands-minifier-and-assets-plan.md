# CLI: Flag Parser, Minifier, Assets, PWA & Build Commands in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-backend-expressions-templ-and-parity-plan.md](../05-js-backend/02-js-backend-expressions-templ-and-parity-plan.md) (moved ahead of the 29k-LOC WASM backend so we get a runnable Go CLI and early cold-CLI speed validation on JS projects before porting WASM). Split from the original CLI plan; ports ~2,950 JS LOC across `src/cli/{cli-core,minifier,asset-manager,pwa,colors,project-config}.js` (reusing `internal/diag` from `04-lowering/02`). Prerequisite for [01-wasm-ir-encoder-wat-and-types-plan.md](../07-wasm-backend/01-wasm-ir-encoder-wat-and-types-plan.md) and [01-cli-dev-server-test-runner-and-parity-plan.md](../08-release/01-cli-dev-server-test-runner-and-parity-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Ports GoFront's strict flag parser, diagnostic colors, `gofront.json` config loader, `init`, linear JS minifier/mangler, asset copier, PWA generator, `check`, `build`, and legacy single-shot CLI modes to Go.  

---

## Goal

Build the non-server/non-test core of `internal/cli` on top of `internal/compiler` and `internal/diag`: strict v2.3.0 flag parsing (exit code 2 on unknown flags / missing values), diagnostic formatting, `gofront.json`, `init`, linear JS minifier preserving `0b`/`0o`/`_` literals, path-safe asset manager, PWA service-worker generator, `check`, `build`, and legacy single-file/dir modes.

**Done means:**
- `go test -race -count=5 ./internal/cli/...` passes.
- `gofront check example/...` and `gofront build` (JS projects + `--js-only`) succeed on all 5 JS `example/` projects (`simple`, `gom`, `preact`, `templ`, `webgl`) with parse-valid minified JS, giving an early real-world cold CLI speed checkpoint before the WASM port (`example/hybrid` activates automatically when `07-wasm-backend/04` injects `LinkWasm`).
- `node scripts/check-go-layers.js` and `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Spec-driven `flags.go`, `colors.go` (on `internal/diag`), `config.go`, `init.go`, `minifier.go`, `assets.go`, `pwa.go`, `check.go`, `build.go`, `legacy.go` | `internal/cli/*.go` | |
| **Excluded: deferred** | Pure-Go HTTP/SSE `dev` server & watcher, `test_runner.go`, `vendor.go` + `helpers/vendor.mjs`, remaining subcommand dispatch, full dual-target CLI parity & E2E gate | Handled in `08-release/01` | Cleanly splits core CLI commands (runnable right after JS backend) from server/runner/WASM |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `cli-core.js` (1,506L), `minifier.js` (875L), `pwa.js` (140L), `asset-manager.js` (110L), `colors.js` (81L), `project-config.js` (23L) | `wc -l src/cli/*.js` |
| v2.3.0 overlap | `asset-manager.js`, `pwa.js`, `colors.js`, `project-config.js` are untouched; v2.3.0 adds unified flag parsing to `cli-core.js` and updates `minifier.js` | Audit of `plans/v2.3.0/06–07` |

---

## Approach

### 1. Architecture & Design Decisions
- **Strict flag parser (`flags.go`):** Matches v2.3.0 across `prep`/`vendor`, `init`, `test`, `check`, `build`, `dev`, and legacy form — unknown flags and missing values exit `2` with usage line.
- **Colors (`colors.go`):** Reuses `internal/diag` `log`/TTY/`NO_COLOR`/`FORCE_COLOR` primitives (`04-lowering/02`).
- **Minifier (`minifier.go`):** Linear char-class tokenizer preserving `0b`/`0o`/`_` numeric literals, regex/template/string contexts, and identifier mangling.
- **Assets & PWA:** Containment guards via `filepath.Rel` + symlink resolution (POSIX & Windows); deterministic service-worker version.

### 2. Invariants & Safety Bounds
- `internal/cli` sits at Layer 1.
- Artifact cleanup only removes `.wasm` files matching `wasm.IsGoFrontWasm`.
- Every documented flag in `docs/usage.md` keeps its spelling.
- The minifier's output must equal `src/cli/minifier.js` byte for byte: identifier mangling order follows the JS `Map`/`Set` insertion order (`jscompat.OrderedMap`), and any number it re-prints uses `jscompat.FormatNumber`; `minifier.js` uses ~9 regexes, none with lookaround or backreferences on `ff333997` (`grep -nE '\(\?[=!<]|\\[1-9]' src/cli/*.js` is empty), so they port to RE2 directly; re-run the grep at refinement.

### 3. Edge Cases & Error Handling
- `gofront check example/...` skips `node_modules`/`.git` and attributes skipped dependents cleanly.
- Path traversal (`../`, symlinks, backslash escapes) rejected on Linux, macOS, and Windows.

---

## Implementation Tasks

### Phase 1: Flag parser, colors, config & `init`
- [ ] Task 1.1: Implement `flags.go` strict spec-driven flag parser
  - Files: `internal/cli/flags.go`
  - Test: `internal/cli/flags_test.go` (all command specs, unknown flags, missing values, `--flag=val`, exit code `2`)
  - Done when: all flags in `docs/usage.md` pass
- [ ] Task 1.2: Implement `colors.go` (on `internal/diag`) and `config.go` (`gofront.json`)
  - Files: `internal/cli/colors.go`, `internal/cli/config.go`
  - Test: `internal/cli/colors_config_test.go`
  - Done when: matches `src/cli/colors.js` and `src/cli/project-config.js`
- [ ] Task 1.3: Implement `init.go` scaffolder
  - Files: `internal/cli/init.go`
  - Test: `internal/cli/init_test.go` (creates `main.go`, rejects `--zzz` as dir name)
  - Done when: `go test ./internal/cli -run 'Flags|Colors|Config|Init'` passes

### Phase 2: JS minifier, asset manager & PWA generator
- [ ] Task 2.1: Port `minifier.go` (linear tokenizer, minifier & mangler)
  - Files: `internal/cli/minifier.go`
  - Test: `internal/cli/minifier_test.go` (mirrors `test/unit/compiler/minifier{,-stdlib}.test.js`, `0b`/`0o`/`_`)
  - Done when: minified output of every `example/` bundle parses cleanly in Node
- [ ] Task 2.2: Port `assets.go` and `pwa.go`
  - Files: `internal/cli/assets.go`, `internal/cli/pwa.go`
  - Test: `internal/cli/assets_pwa_test.go` (mirrors `test/unit/cli/{asset-manager,pwa}.test.js`)
  - Done when: asset copy and service-worker injection match JS
- [ ] Task 2.3: Add Windows/POSIX traversal tests for assets & PWA
  - Files: `internal/cli/assets_pwa_test.go`
  - Test: `../`, symlinks, backslash escapes
  - Done when: `go test ./internal/cli` passes with zero escapes

### Phase 3: `check`, `build` & legacy single-shot commands
- [ ] Task 3.1: Implement `check.go` (all-packages + recursive `...` glob discovery)
  - Files: `internal/cli/check.go`
  - Test: `internal/cli/check_test.go` (mirrors `test/unit/cli/check-all-packages.test.js`)
  - Done when: `gofront check example/...` passes via Go
- [ ] Task 3.2: Implement `build.go` (JS + `--js-only` + WASM hook via `internal/link.Emitter` + sourcemaps + minify + assets + PWA + `IsGoFrontWasm` cleanup)
  - Files: `internal/cli/build.go`
  - Test: `internal/cli/build_test.go` (`--release`, `--js-only`, JS examples build cleanly; WASM/hybrid target returns clear "WASM backend not wired yet" error until `07-wasm-backend/04` injects `LinkWasm`)
  - Done when: all 5 JS `example/` projects build validly
- [ ] Task 3.3: Implement `legacy.go` single-file/dir single-shot mode
  - Files: `internal/cli/legacy.go`
  - Test: `internal/cli/legacy_test.go` (`-o`, `--check`, `--ast`, `--tokens`, `--target js`, `--js-only`, stdout)
  - Done when: `go test -race -count=5 ./internal/cli/...` passes
- [ ] Task 3.4: Wire `check`, `build`, `init`, and legacy modes into `cmd/gofront/main.go` + early JS cold-CLI speed check
  - Files: `cmd/gofront/main.go`
  - Test: `cmd/gofront/main_test.go` (`check`, `build`, `init`, legacy exit codes `0`/`1`/`2`), plus manual/logged cold timing comparison of `gofront check example/...` and `gofront build` on the 5 JS `example/` projects vs `node src/index.js`
  - Done when: `gofront check example/...` and JS `gofront build` work end-to-end as a standalone Go binary before `07-wasm-backend` starts
