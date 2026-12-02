# Test Suite Hardening & Speed — Design Plan

**Version:** v2.2.0  
**Status:** Draft  
**Related:** Predecessor: v2.0.0 [test-harness-hardening-plan.md](../v2.0.0/test-harness-hardening-plan.md) (deferred suite speed until `PackageCache` landed in [incremental-builds-plan.md](../v2.0.0/incremental-builds-plan.md)); Siblings: [post-2.0-cleanup-plan.md](post-2.0-cleanup-plan.md) (owns table-driven SLOC consolidation of 8 unit test files) and [compiler-architecture-hardening-plan.md](compiler-architecture-hardening-plan.md) (owns the 3 Biome test warnings and lint rule promotion)  
**Release note:** Internal test suite hardening, faster test execution, and broader browser end-to-end coverage; no user-facing language or CLI changes.

---

## Goal

Cut `npm test` wall-clock time, remove memory/cache leaks and concurrency hazards in the unit test harness, bring the orphaned WebGL2 example into Playwright E2E with universal console/page-error checks, and close the remaining test-convention and plan-path verification blind spots.

An empirical baseline audit on `main` (`e1a5cef5`, 2026-12-02) measured `npm test` at ~3 minutes (8,297 unit tests passing across 200 files + perf gates + 12 example Go test files). Profiling (`DEBUG_TIMINGS=1`) showed 7 of the 10 slowest unit test files are missing from `HEAVIEST_TEST_FILES` (leaving late-alphabet `types/` monoliths as tail stragglers), `runProgram`/`compileDts`/`compileHybridProject` leak temp paths into `_parseCache` (limit 16) and leak dynamically imported `bundle.mjs` modules into V8's ESM cache, `compileWasm` lexes and parses every source twice, `test()` fires all `async` tests in a file simultaneously (forcing 600s/900s timeouts), `test/perf/bundle-size.js` builds 16 fixtures sequentially (18.5s + 1.5s redundant `--self-test`), `test/e2e/webgl.spec.js` is orphaned from `playwright.config.js`, and 24 bare 1-arg `assertThrows` calls + 1 duplicate test + all three `plans/v2.2.0/*.md` files are unchecked by `test-conventions.test.js` / `plan-paths.test.js`.

**Done means:**
- `npm test` passes all unit, perf, bundle-size, and example tests with zero regressions, `node test/unit/run.js --quiet` prints only failures and the final summary, and `test/perf/bundle-size.js` builds concurrently with `try/finally` temp-dir cleanup.
- `runProgram`, `compileDts`, `compileHybridProject`, and `compileSourceFile` leave 0 throwaway `/tmp` entries in `_parseCache`, do not write or dynamically `import()` `bundle.mjs` modules, and `compileWasm` parses single-file sources once (proven by `test/unit/compiler/test-helpers.test.js`).
- `async` tests inside a file execute sequentially in registration order with tightened default timeouts (`TEST_TIMEOUT_MS=30000`, `TEST_FILE_TIMEOUT_MS=300000`), verified by `test/unit/compiler/runner.test.js` and a full `node test/unit/run.js` pass.
- `npm run test:e2e` runs all 6 example projects including `webgl` (`test/e2e/webgl.spec.js` with zero `waitForTimeout`), fails any test on uncaught `pageerror` or `console.error`, and skips redundant `playwright install` when Chromium is present.
- `test/unit/compiler/test-conventions.test.js` enforces zero 1-arg `assertThrows` calls and zero duplicate static test names within a file, and `test/unit/compiler/plan-paths.test.js` covers `plans/v2.2.0/*.md` with comma-separated line lists supported natively.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Fix every harness performance, cache/ESM leak, async-serialization, E2E-coverage, and test-convention root cause in one shared mechanism each | Shared temp-dir parse-cache eviction in `test/unit/helpers.js`; optional pre-parsed `ast` in `compileWasm` (`src/compiler.js`); shared `_evalGeneratedModule` (`AsyncFunction`) for `runProgramModule` + `compileHybridProject`; updated `HEAVIEST_TEST_FILES` + `--quiet` in `test/unit/discover.js` / `test/unit/run.js`; parallel `measureAll` in `test/perf/bundle-size.js`; serialized per-file async queue + tighter defaults in `test/unit/helpers.js` / `test/unit/run.js`; `webgl` project + shared error-asserting Playwright fixture in `test/e2e/helpers.js`; `test-conventions.test.js` + `plan-paths.test.js` extensions | |
| **Excluded: owned by sibling v2.2.0 plans** | Table-driven SLOC consolidation of the 8 bloated unit test files; clearing the 3 Biome test warnings and promoting unused-symbol rules to errors | `post-2.0-cleanup-plan.md` Phases 3–4 (`checks`, `errors`, `generics`, `arrays`, `web-packages`, `wasm/pointers`, `builtins/json`, `codegen-regressions`); `compiler-architecture-hardening-plan.md` Phase 7 | Avoid duplicate edits and merge conflicts across active `v2.2.0` plans |
| **Excluded: deferred** | 3-way stdlib test reorganization (`builtins/stdlib.test.js` + `builtins/bytes.test.js` + `wasm/stdlib.test.js` → `test/unit/stdlib/*`), replacing 89 legacy `mkdtempSync` sites with `withTempDir`, removing 92 legacy `summarize()` footers, renaming 5 `snake_case` test files, and wiring `int64-bench.js`/`stdlib-bench.js` into `npm run bench` | `test/unit/builtins/stdlib.test.js`, `test/unit/wasm/stdlib.test.js`, `test/unit/cli/*.test.js`, `test/perf/int64-bench.js`, `test/perf/stdlib-bench.js` | High-churn cosmetic or SLOC-reorg work that overlaps `post-2.0-cleanup-plan.md`; better scheduled separately after v2.2.0 cleanup settles |

---

## Verified Gaps & Baseline Audit

**Baseline (`main` `e1a5cef5`, 2026-12-02):**
- `npm test`: 8,297 unit tests passed across 200 `.test.js` files (136,836 lines), `zero-alloc.js` passed (3,416 B delta), `bce-mathx.js` passed (665 vs 20 checks), `bundle-size.js` passed (18,512 ms) + `--self-test` (1,543 ms), 12 example `*_test.go` suites passed.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| **Root: `temp-parse-cache-leak`** | `compileSourceFile` evicts its temp `.go` file from `_parseCache`, but sibling temp-dir helpers `runProgram`, `compileDts`, and `compileHybridProject` do not; each leaves dead `/tmp/gofront-*` entries in `_parseCache` (`PARSE_CACHE_LIMIT = 16`), evicting reusable stdlib ASTs. | Probe: `clearParseCache()` → `runProgram` / `compileDts` / `compileHybridProject` each left `parseCacheSize() === 1`; `test/unit/helpers.js:126,170-177,442-485,542-569`, `src/link/parse-cache.js:20`. Control: `compileSourceFile` calls `evictParseCache(goPath)` (`helpers.js:126`). |
| **Root: `double-parse-compileWasm`** | `compileWasm` lexes and parses `source` into an AST just to check `importsGoSourceStdlib`, then passes raw `source` to `compileWasmSource` which lexes and parses it a second time. | Code read: `test/unit/helpers.js:131-138` calls `new Parser(new Lexer(source, "main.go").tokenize(), ...).parse()`, then calls `compileWasmSource(source, options)` (`src/compiler.js:1497-1500`) which calls `new Lexer` + `new Parser` again. |
| **Root: `esm-module-cache-leak`** | `runProgramModule` (~1,370+ call sites × 2–4 targets) and `compileHybridProject` write a fresh temp `bundle.mjs` and call `await import(pathToFileURL(...).href)` on every run, leaking every module permanently in V8's ESM cache; `compileHybridProject` also mutates `globalThis.__GOFRONT_WASM_BYTES` and serializes WASM as a decimal array string. | Probe: `compileFiles` output for `js`/`both`/`wasm` and `compileDir` for hybrid project has 0 `import`/`export` statements; only `wasm` emits `import.meta.url` in the unused URL fallback when `__wasmBytes` is provided. Replacing `import.meta.url` + running via `new AsyncFunction("__wasmBytes", "process", "console", "\"use strict\";\n" + body)` ran `js` (2.4 ms), `both` (0.4 ms), and `wasm` (6.2 ms) with exact output and 0 temp files. `test/unit/helpers.js:458-481,497-525`. |
| **Root: `stale-scheduling-and-noisy-runner`** | 7 of the 10 slowest unit test files are missing from `HEAVIEST_TEST_FILES` (`builtins/json.test.js` 183s, `builtins/fmt-verbs.test.js` 130s, `language/value-semantics.test.js` 130s, `types/dynamic-types.test.js` 98s, `language/local-types.test.js` 97s, `types/generics.test.js` 92s, `types/shadowing.test.js` 90s); 10 of 13 current entries are not in the top 10. `run.js` dumps 10,633 lines (~561 KB) with no `--quiet` mode, and its header comment omits `parser/` and `stdlib/`. | Probe: `DEBUG_TIMINGS=1 node test/unit/run.js` top 10 timings vs `test/unit/discover.js:40-54`; `test/unit/run.js:8-14,35-53,175`. |
| **Root: `sequential-bundle-size`** | `test/perf/bundle-size.js` builds all 16 fixtures/examples sequentially via `spawnSync` (18.5s), lacks `try/finally` around `rmSync`, and `npm test` runs `--self-test` right after (1.5s), rebuilding `println` and `example-gom` redundantly. | Probe: timed `bundle-size.js` = 18,512 ms, `--self-test` = 1,543 ms; `test/perf/bundle-size.js:215-236`, `package.json:39`. Control: `test/unit/cli/bundle-size.test.js` already unit-tests `checkBudgets`. |
| **Root: `unbounded-async-concurrency`** | `test()` invokes every `async` callback immediately on module load instead of chaining them sequentially per file, forcing 600s/900s default timeouts and creating concurrency hazards when a file mutates shared globals (e.g. `globalThis.__GOFRONT_CLOCK` in `test/unit/wasm/stdlib.test.js:1400-1424`). | Code read: `test/unit/helpers.js:675-682,707-751` (1,524 `async` tests across `test/unit/`; `types/dynamic-types.test.js` launches 116+ async compilations at once); `test/unit/run.js:61`. Control: `test/unit/fixtures/harness/hang-async.test.js` verifies a timed-out async test still lets subsequent tests report (`runner.test.js:182-190`). |
| **Root: `orphaned-webgl-e2e-and-error-blindspot`** | `test/e2e/webgl.spec.js` is not in `playwright.config.js` (never executed) and uses `waitForTimeout(1000)`. Five of seven E2E specs (`shared`, `simple`, `preact`, `gom`, `templ`) never assert zero `pageerror`/`console.error`. `test/e2e/global-setup.js` runs `npx playwright install chromium` on every E2E run. | Probe: headless Chromium launched with default `playwright.config.js` args against `example/webgl` returned `{ hasCanvas: true, w: 600, h: 600, hasGL2: true, renderer: "WebKit WebGL" }` with `errors: []`. Code read: `playwright.config.js:18-71`, `test/e2e/webgl.spec.js:25`, `test/e2e/global-setup.js:8`, `test/e2e/shared.spec.js`. |
| **Root: `unenforced-assertThrows-and-duplicates`** | `test-conventions.test.js` only checks `errors.length > 0`; 24 bare 1-arg `assertThrows` calls exist across 6 files (17 in `wasm/simd.test.js`, 3 in `compiler/imports.test.js` incl. misnamed test at L30, 2 in `cli/cli-core.test.js`, 1 each in `language/expressions.test.js` and `types/errors.test.js`), and 1 exact duplicate test name exists in `language/value-semantics.test.js` (L1129 & L1562). | Probe: paren-balanced AST/arg scan (handling trailing commas) found 24 1-arg `assertThrows` sites and 0 1-arg `assertRejects`; matching-quote scan found 1 duplicate static test name (`language/value-semantics.test.js:1129,1562`). Control: `assertRejects` has 0 bare calls. |
| **Root: `plan-paths-comma-lines-and-v2.2-blindspot`** | `extractPlanPaths` strips `:\d+(-\d+)?` but not comma-separated line lists (`:45,1424`), requiring 7 workaround exemptions for `compiler-shrinking-plan.md`, and none of the three `plans/v2.2.0/*.md` plans are registered in `PLANS` (allowing nonexistent `test/unit/language/numerics.test.js` into `compiler-architecture-hardening-plan.md`). | Probe: running `extractPlanPaths` + `findMissingPaths` on `plans/v2.2.0/*.md` reported 15 comma-line false positives across `compiler-architecture-hardening-plan.md` & `post-2.0-cleanup-plan.md`, plus 2 missing paths (`test/unit/language/numerics.test.js`, `test/unit/compiler/dead-exports.test.js`). `test/unit/compiler/plan-paths.test.js:20-105,136`. |

---

## Approach

### 1. Architecture & Design Decisions
- **One shared temp-file eviction path in `test/unit/helpers.js`**: Have `withTempDir(files, fn)` call `evictParseCache(join(dir, rel))` for every `.go` and `.templ` key in `files` during `cleanup()`, and route `compileSourceFile`, `runProgram`, and `compileHybridProject` through `withTempDir` (matching `compileDts`). This fixes all 4 temp-compile helpers with zero duplication and no new `src/` APIs.
- **Avoid double parsing in `compileWasm`**: Accept an optional pre-parsed `ast` in `src/compiler.js`'s `compileWasm(source, options = {})` (`const ast = options.ast ?? new Parser(...).parse()`). `test/unit/helpers.js`'s `compileWasm` passes `{ ...options, ast }` on the non-Go-source-stdlib fast path.
- **One in-memory module evaluator `_evalGeneratedModule`**: Replace disk-backed `bundle.mjs` + dynamic `import()` in both `runProgramModule` and `compileHybridProject` with a single `AsyncFunction` evaluator that runs `"use strict";`, binds lexical `__wasmBytes`, `process`, and `console`, strips top-level `import` lines and `export ` keywords on declarations, replaces `globalThis.__GOFRONT_WASM_BYTES` → `__wasmBytes` and `import.meta.url` → `"file:///bundle.mjs"`, and optionally returns requested `exports`. Zero disk writes, zero global mutation, and V8 can GC every compiled function immediately.
- **Per-file async test queue in `test/unit/helpers.js`**: Maintain a `let queue = Promise.resolve()` chain in `helpers.js` (reset in `resetTestStats()`). When `test(name, fn)` is called:
  - If `queue` is already idle and `fn` is synchronous, run immediately (preserving zero overhead for pure-sync files).
  - Once an async test is queued (or if `fn` is `async` / returns a Promise), chain subsequent tests onto `queue` so at most one test runs at a time per worker, while keeping per-test timeout timers starting *when the test actually begins executing* (not at registration time). That makes `TEST_TIMEOUT_MS` measure real test duration rather than queue wait time, allowing a safe 30s default.
- **Shared Playwright error-asserting fixture in `test/e2e/helpers.js`**: Export `test = base.extend(...)` overriding `page` to attach `pageerror` and `console.error` listeners and assert `errors.length === 0` during teardown. Every E2E spec imports `test` from `./helpers.js` instead of `@playwright/test`, enforcing zero console/page errors across all 6 apps automatically.
- **Keep `src/` touch surface minimal**: Only one 1-line addition in `src/compiler.js` (`options.ast`); every other change stays inside `test/`, `playwright.config.js`, `package.json`, `AGENTS.md`, and `plans/`. Zero Sentrux layer impact.

### 2. Invariants & Safety Bounds
- **Zero test count drop**: Total unit test count (8,297 baseline, minus 1 removed exact duplicate in Task 4.1, plus new harness/convention tests) never drops silently.
- **Exact standalone & worker parity**: `node <file.test.js>`, `node test/unit/run.js <file>`, `TEST_PARALLEL=0`, `--grep`, and `--quiet` all preserve exit codes, failure attribution (`file › test name`), and single summary printing.
- **Strict isolation of `_evalGeneratedModule`**: `"use strict"` stays active, `process.stdout.write` / `console.log` capture only the test's own output without mutating `globalThis`, and `assertValidWasm` still runs on every WASM module.
- **No overlap with sibling v2.2.0 plans**: Do not modify the 3 Biome-warning lines owned by `compiler-architecture-hardening-plan.md` Phase 7.2 or table-drive the 8 files owned by `post-2.0-cleanup-plan.md` Phases 3–4.

### 3. Edge Cases & Error Handling
- **Sync test after async test in the same file**: In `test/unit/fixtures/harness/hang-async.test.js`, `test("async hangs", ...)` is followed by `test("still reports", () => {})`. Chaining `still reports` after `async hangs` settles (via timeout) ensures `still reports` still executes and reports `✓` once the 200ms timeout fires, while preserving registration-order output.
- **Timed-out async test that never settles**: The queue advances as soon as the timeout fires (`settle`), never deadlocking subsequent tests on the hung promise; the timed-out promise's late resolution/rejection is ignored via `settled`.
- **Library packages in `compileHybridProject`**: Stripping `^export (?=(?:async\s+)?function\b|class\b|const\b|let\b|var\b)` ensures non-`main` packages that emit `export` declarations still run inside `AsyncFunction`.
- **WebGL2 in headless Chromium**: Software WebGL renders via SwiftShader under default Playwright flags (verified by probe). `webgl.spec.js` polls two `requestAnimationFrame` ticks and checks `gl.getError() === 0` + canvas dimensions instead of `waitForTimeout(1000)`.
- **Global setup offline / CI**: `global-setup.js` checks `existsSync(chromium.executablePath())` and skips `npx playwright install chromium` when the binary already exists, avoiding slow redundant checks on every local and CI run.
- **`plan-paths.test.js` exemptions for `v2.2.0` plans**: Files intentionally created by not-yet-executed `v2.2.0` plans (`test/unit/compiler/dead-exports.test.js` in `post-2.0-cleanup-plan.md` and `test/unit/fixtures/harness/async-order.test.js` in this plan until Task 2.1 creates it) are listed cleanly in `exempt` with comments, and `findStaleExempt` guarantees they are removed once created.

---

## Implementation Tasks

### Phase 1: Harness speed, cache hygiene & runner UX
- [ ] Task 1.1: Evict temp files from `_parseCache` via `withTempDir` and eliminate `compileWasm` double-parsing
  - Files: `test/unit/helpers.js`, `src/compiler.js`
  - Test: `test/unit/compiler/test-helpers.test.js` (failing tests written first: after `runProgram`, `compileDts`, and `compileHybridProject`, `parseCacheSize()` does not retain temp files; `compileWasm(source)` with an existing `ast` compiles without re-parsing)
  - Done when: `withTempDir` evicts every `.go`/`.templ` file it wrote from `_parseCache` in `cleanup()`, `compileSourceFile`/`runProgram`/`compileHybridProject` route through `withTempDir`, `compileWasm` passes `{ ast }` to `src/compiler.js`'s `compileWasm`, and `node test/unit/run.js compiler/test-helpers.test.js compiler/ast-reusability.test.js` passes.
- [ ] Task 1.2: Replace disk `bundle.mjs` + dynamic `import()` with shared in-memory `_evalGeneratedModule`
  - Files: `test/unit/helpers.js`
  - Test: `test/unit/compiler/test-helpers.test.js` (failing tests written first: `runProgram` on `js`/`both`/`wasm` and `compileHybridProject` with `exports` execute in memory without mutating `globalThis.__GOFRONT_WASM_BYTES` or creating `bundle.mjs` files, and preserve `"use strict"` and stdout capture)
  - Done when: Both `runProgramModule` and `compileHybridProject` delegate to `_evalGeneratedModule` using `AsyncFunction`, `PROGRAM_SINKS` and `globalThis.__GOFRONT_WASM_BYTES` mutation are removed from `helpers.js`, and `node test/unit/run.js compiler/test-helpers.test.js wasm/boundary.test.js test/unit/stdlib/bytes.test.js` passes.
- [ ] Task 1.3: Refresh `HEAVIEST_TEST_FILES`, fix runner directory comment, and add `--quiet` / `-q` to `run.js`
  - Files: `test/unit/discover.js`, `test/unit/run.js`
  - Test: `test/unit/compiler/runner.test.js` (failing tests written first: `run.js --quiet` and `-q` suppress `✓` lines on pass while printing the summary, print failing test details + summary on fail, and work in both parallel and `TEST_PARALLEL=0` modes)
  - Done when: `HEAVIEST_TEST_FILES` reflects the measured top-10 slowest files (`builtins/json.test.js`, `wasm/stdlib.test.js`, `compiler/packages.test.js`, `builtins/fmt-verbs.test.js`, `language/value-semantics.test.js`, `types/dynamic-types.test.js`, `language/local-types.test.js`, `compiler/templ.test.js`, `types/generics.test.js`, `types/shadowing.test.js`), `run.js` supports `--quiet`/`-q` and lists `parser/` + `stdlib/` in its header comment, and `node test/unit/run.js compiler/runner.test.js` passes.
- [ ] Task 1.4: Parallelize `bundle-size.js` builds with `try/finally` cleanup and remove redundant `--self-test` rebuild in `npm test`
  - Files: `test/perf/bundle-size.js`, `package.json`
  - Test: `test/unit/cli/bundle-size.test.js` (failing test written first: `measureAll` cleans up its temp directory even when a measurement throws and returns the full fixture/example map; verify `node test/perf/bundle-size.js` completes faster than the 18.5s sequential baseline)
  - Done when: `measureAll` executes fixture/example builds concurrently with bounded worker count and `try/finally` `rmSync`, `npm test` runs `node test/perf/bundle-size.js` without the redundant `--self-test` invocation (`--self-test` stays working as a CLI flag), and `node test/unit/run.js cli/bundle-size.test.js && node test/perf/bundle-size.js && node test/perf/bundle-size.js --self-test` passes.

### Phase 2: Per-file async test serialization & fail-fast timeouts
- [ ] Task 2.1: Serialize `async` tests within each test file via a promise queue in `helpers.js`
  - Files: `test/unit/helpers.js`, `test/unit/fixtures/harness/async-order.test.js`
  - Test: `test/unit/compiler/runner.test.js` (failing test written first using `fixtures/harness/async-order.test.js`: two async tests sharing a mutable counter run strictly sequentially with zero overlap, and `fixtures/harness/hang-async.test.js` still fails after `TEST_TIMEOUT_MS=200` while reporting the following passing test)
  - Done when: `test()` runs at most one async test at a time per file with timeout timers starting when the test begins running, `resetTestStats()` resets the queue, and `node test/unit/run.js compiler/runner.test.js wasm/stdlib.test.js test/unit/stdlib/time.test.js` passes.
- [ ] Task 2.2: Tighten default test/file timeouts and update `AGENTS.md`
  - Files: `test/unit/helpers.js`, `test/unit/run.js`, `AGENTS.md`
  - Test: `test/unit/compiler/runner.test.js` (assert default `TEST_TIMEOUT_MS` is `30_000` and `TEST_FILE_TIMEOUT_MS` is `300_000` while env overrides still take precedence; run full `node test/unit/run.js --quiet` confirming zero spurious timeouts across all 8,297 tests)
  - Done when: Defaults are updated to 30s/300s in `helpers.js`, `run.js`, and `AGENTS.md`, and `node test/unit/run.js --quiet` passes with 0 timeouts.

### Phase 3: E2E completeness & reliability (`test/e2e/`)
- [ ] Task 3.1: Wire `example/webgl` into `playwright.config.js` and make `webgl.spec.js` deterministic
  - Files: `playwright.config.js`, `test/e2e/webgl.spec.js`
  - Test: `npx playwright test --project=webgl` (verify `example/webgl` is served on port `3006`, obtains a `webgl2` context, advances animation frames via `requestAnimationFrame` polling with `gl.getError() === 0`, and passes with zero `waitForTimeout`)
  - Done when: `playwright.config.js` registers the `webgl` project and `webServer` on `127.0.0.2:3006`, `webgl.spec.js` removes `waitForTimeout(1000)` in favor of frame/GL-state assertions, and `npx playwright test --project=webgl` passes.
- [ ] Task 3.2: Enforce zero `pageerror`/`console.error` across all E2E specs and skip redundant Chromium installs in `global-setup.js`
  - Files: `test/e2e/helpers.js`, `test/e2e/global-setup.js`, `test/e2e/shared.spec.js` (plus switching the `test` import in `gom.spec.js`, `hybrid.spec.js`, `preact.spec.js`, `simple.spec.js`, `templ.spec.js`, and `webgl.spec.js` to `./helpers.js`)
  - Test: `npm run test:e2e` (plus verify `global-setup.js` skips `npx playwright install chromium` when `existsSync(chromium.executablePath())` is true, and verify an injected `console.error` or uncaught page error fails a spec)
  - Done when: Every E2E spec imports `test` from `test/e2e/helpers.js` with automatic zero-error teardown assertions, `global-setup.js` checks `chromium.executablePath()` before installing, and `npm run test:e2e` passes all 6 projects.

### Phase 4: Convention guardrails & `v2.2.0` plan-path coverage
- [ ] Task 4.1: Tighten all 24 bare 1-arg `assertThrows` calls and remove the duplicate test in `value-semantics.test.js`
  - Files: `test/unit/wasm/simd.test.js`, `test/unit/language/value-semantics.test.js`, `test/unit/compiler/imports.test.js` (plus 1-line message assertions in `test/unit/cli/cli-core.test.js`, `test/unit/language/expressions.test.js`, and `test/unit/types/errors.test.js`)
  - Test: `node test/unit/run.js wasm/simd.test.js language/value-semantics.test.js compiler/imports.test.js cli/cli-core.test.js language/expressions.test.js types/errors.test.js` (assert every `assertThrows` checks its actual expected error substring/regex, fix the misnamed `missing_go` test title at `compiler/imports.test.js:30`, and remove the weaker duplicate at `value-semantics.test.js:1562-1575`)
  - Done when: Zero 1-arg `assertThrows` calls remain across `test/unit/`, zero duplicate static test names exist within a file, and all 6 affected test files pass.
- [ ] Task 4.2: Enforce no 1-arg `assertThrows` and no duplicate static test names in `test-conventions.test.js`
  - Files: `test/unit/compiler/test-conventions.test.js`
  - Test: `test/unit/compiler/test-conventions.test.js` (unit-test the exported helper predicates on synthetic 1-arg `assertThrows` incl. trailing-comma multiline calls, 2-arg `assertThrows` controls, and duplicate vs distinct test names including apostrophes, then run them over `test/unit/`)
  - Done when: `test-conventions.test.js` fails on any 1-arg `assertThrows` or same-file duplicate static test name and passes cleanly across the entire `test/unit/` tree.
- [ ] Task 4.3: Support comma-separated line lists in `plan-paths.test.js` and register all `plans/v2.2.0/*.md` plans
  - Files: `test/unit/compiler/plan-paths.test.js`, `plans/v2.2.0/compiler-architecture-hardening-plan.md`
  - Test: `test/unit/compiler/plan-paths.test.js` (failing extraction test written first: `src/compiler.js:10,20-25,30` normalizes to `src/compiler.js`; verify all 7 comma-list exemptions for `compiler-shrinking-plan.md` are removed, all `plans/v2.2.0/*.md` plans pass with minimal valid `exempt` entries, and `compiler-architecture-hardening-plan.md` Task 4.2 cites existing `test/unit/language/int64.test.js` instead of nonexistent `test/unit/language/numerics.test.js`)
  - Done when: `extractPlanPaths` strips comma-separated line lists, all `plans/v2.2.0/*.md` plans are registered and passing in `plan-paths.test.js` with zero stale exemptions, and `npm run check && node test/unit/run.js compiler/plan-paths.test.js compiler/test-conventions.test.js` passes.
