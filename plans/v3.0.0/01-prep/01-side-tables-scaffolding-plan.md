# JS Side Tables — Part 1: Snapshot, Freeze Guard & Serializer Scaffolding — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Split from the original monolithic JS side-tables plan (user decision 2026-12-20: do the side-table refactor in JS before the Go port). Runs after v2.3.0 ([05-hardening-plan.md](../../v2.3.0/05-hardening-plan.md) and [06-hardening-2-plan.md](../../v2.3.0/06-hardening-2-plan.md) completed; [07-runtime-speed-size-plan.md](../../v2.3.0/07-runtime-speed-size-plan.md) pending) and may run in parallel with [04-go-workspace-and-daemon-plan.md](04-go-workspace-and-daemon-plan.md) and [05-dual-compiler-harness-and-ci-plan.md](05-dual-compiler-harness-and-ci-plan.md) (shared file: `test/unit/helpers.js`, see *Invariants*). Prerequisite for [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md) and [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md). **Model tier:** Frontier.  
**Release note:** Internal test-harness and compiler scaffolding with no change in behaviour or output.  

---

## Goal

Stand up the safety gates and side-table containers before migrating any AST annotations:
1. Byte-identical output snapshot harness (`GOFRONT_OUTPUT_SNAPSHOT=record|verify`) covering every helper-routed unit compile (safe across `test/unit/run.js`'s parallel worker pool and nested runner tests) and every `example/` build (`scripts/build-examples.js`).
2. Opt-in AST deep-freeze guard (`GOFRONT_FREEZE_AST=1`, off by default until `01-prep/03` finishes the migration) across both `compileFiles` and `compileWasm`.
3. Empty `Info` (`src/typechecker/info.js`) and extracted `LowerResult` (`src/lower/lower-result.js`, unified with the existing unexported class in `src/lower/index.js`) threaded through `src/compiler.js`, `src/link/`, and both backends without changing any compiler output.
4. `keepSideTables` option on `compileFiles`/`compileDir`/`compileWasm` plus deterministic parity serializer (`test/unit/side-tables-json.js`) matching the JSON format produced by Go in `03-checker/02` and `04-lowering/02`.

**Done means:**
- `GOFRONT_OUTPUT_SNAPSHOT=record npm test && GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes with zero hash diffs.
- `GOFRONT_OUTPUT_SNAPSHOT=record npm run build && GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` passes with zero hash diffs across all 6 `example/` builds without clobbering the unit snapshot section.
- `test/unit/compiler/output-snapshot.test.js`, `test/unit/compiler/freeze-ast.test.js`, and `test/unit/compiler/side-tables-json.test.js` pass.
- `compileFiles`, `compileDir`, and `compileWasm` accept `{ keepSideTables: true }` and return each package's `Info`/`LowerResult` shells plus parsed/lowered programs without changing any compiler output.
- `npm run check` (including `scripts/check-layers.js` and Sentrux) and `node test/unit/run.js compiler/plan-paths.test.js` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Snapshot harness (unit worker pool + `example/` builds), opt-in AST freeze guard, `Info` shell + extracted `LowerResult` threaded through `src/compiler.js` / `src/link/` / backends, `keepSideTables`, deterministic parity serializer, layer & plan-path exemption updates | `test/unit/helpers.js`, `test/unit/worker.js`, `test/unit/run.js`, `test/unit/compiler/{runner,fast-tier,plan-paths}.test.js`, `scripts/build-examples.js`, `src/compiler.js`, `src/typechecker/{info,index}.js`, `src/lower/{lower-result,index}.js`, `src/link/{user-js,wasm,package-cache}.js`, `src/backend/{js,wasm}/index.js`, `.sentrux/rules.toml`, `test/unit/side-tables-json.js`, `test/unit/compiler/{output-snapshot,freeze-ast,side-tables-json}.test.js` | |
| **Excluded: deferred** | Moving checker `._x` writes/reads to `Info` | [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md) | Keeps scaffolding PR small and independently verifiable |
| **Excluded: deferred** | Moving lowering/backend/link writes to `LowerResult`/maps and enabling `GOFRONT_FREEZE_AST=1` in CI | [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md) | Lands after checker migration is green |
| **Excluded: deferred** | Any behaviour or output change | — | Byte-identical refactor only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `b54975f6` (2026-12-23; audited on 2026-12-24).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| No output snapshot gate | No script hashes compiler output across refactors (`grep -rl byte-identical scripts test/perf` returns only `scripts/gen-web-types.js`); v2.3.0 checked byte-identity manually | `ls scripts/`; `grep -rl byte-identical scripts test/perf` |
| Helper compile sites & worker concurrency | `test/unit/helpers.js` has 7 direct compiler call sites (`:127`, `:143`, `:177`, `:633`, `:658`, `:696`, `:813`) plus the `compileDir` re-export (`:38`); `runTest` (`:972`) tracks `currentTestFile()` but not `currentTestName`. `test/unit/run.js:183-314` executes files across parallel `Worker` threads (`test/unit/worker.js:27-62`), so direct file writes from workers would race. `test/unit/compiler/runner.test.js:160-175` and `test/unit/compiler/fast-tier.test.js:26-41` strip only `TEST_*` env vars when spawning nested `run.js` processes, so an inherited `GOFRONT_OUTPUT_SNAPSHOT` would clobber or fail nested runs | `grep -n -E 'compileFiles\(\|compileDir\(\|compileWasmSource\(' test/unit/helpers.js`; read of `test/unit/run.js`, `test/unit/worker.js`, `test/unit/compiler/{runner,fast-tier}.test.js` |
| `GOFRONT_FREEZE_AST` crash hazards & sibling path | Across `example/` and `stdlib/`, parsed ASTs contain `Object`, `Array`, and `Token` prototypes plus non-enumerable templ keys (`expr`, `raw`, `forStmt`, `exprs`; plus `exprError`/`forError` on malformed templ). `resolveEmbedFiles` (`src/compiler.js:422,1248`) attaches `Uint8Array` bytes before `checker.checkAll` (`:1519`), and `Object.freeze(new Uint8Array(4))` throws `TypeError: Cannot freeze array buffer views with elements`. On lowered ASTs (before `01-prep/02`), recursing into `._type` would freeze process-wide `src/typechecker/types.js` singletons. Sibling entry point `compileWasm` (`src/compiler.js:1709`) bypasses `compileFiles` | Node AST prototype probe on `example/` + `stdlib/`; `Object.freeze(new Uint8Array(4))` probe; read of `src/compiler.js:422-455,1515-1565,1709-1743`, `src/link/parse-cache.js:35-42`, `src/link/package-cache.js:116-190` |
| Existing `LowerResult` & layer rules | `src/lower/index.js:43-68` already defines an unexported `class LowerResult` (11 fields, instantiated by `lower()` at `:106` and passed to `ModuleEmitter` in `src/backend/wasm/index.js:346`) — creating a second unrelated class in `src/lower/lower-result.js` would conflict. `.sentrux/rules.toml:34-36` lists `src/typechecker/*.js` files individually rather than with a glob, so `src/typechecker/info.js` fails `scripts/check-layers.js` unless added there (`src/lower/*` is already globbed); `scripts/check-layers.js` also rejects stray unimported exports | `grep -rn LowerResult src/ test/`; read of `.sentrux/rules.toml:28-38`, `scripts/check-layers.js:244-260`, `node scripts/check-layers.js` |
| `keepSideTables` cache & serializer gaps | `compileFiles` (`src/compiler.js:1132`) reuses cached `unit`s keyed by `optionsSignature` (`src/link/package-cache.js:227`), and `prepareLoweredPrograms` (`:1542`) mutates `programs` in place until `01-prep/03`, so a unit cached without `keepSideTables` lacks pre-lowering `parsedPrograms`. Sibling entry points `compileWasm` (`:1709`) and `compileMixedXTest` (`:1077`) are also called by `01-prep/05` (`GOFRONT_PARITY_STAGE=check\|lower`). `p._filename` holds the basename (`"main.go"`) while `p._path` embeds `/tmp/gofront-test-XXXXXX/`. `typeStr` (`src/typechecker/types.js:887`) and `constValueText` (`src/typechecker/operand-text.js:167`) already exist | Probe of `compileFiles` `p._filename` vs `p._path`; read of `src/link/package-cache.js:227-243`, `src/typechecker/types.js:887`, `src/typechecker/operand-text.js:167` |
| `plan-paths.test.js` exemptions | `test/unit/compiler/plan-paths.test.js` exempts `src/typechecker/info.js`, `src/lower/lower-result.js`, `test/unit/side-tables-json.js`, and `test/unit/compiler/{freeze-ast,output-snapshot,side-tables-json}.test.js` across `plans/roadmap.md`, `01-prep/01`–`03`, `01-prep/05`, `03-checker/01`, `04-lowering/01`, and `08-release/03`; creating any exempted file without deleting its now-stale entries fails `npm test` | `node test/unit/run.js compiler/plan-paths.test.js`; read of `test/unit/compiler/plan-paths.test.js:35-250` |

---

## Approach

### 1. Architecture & Design Decisions
- **Output snapshot (`GOFRONT_OUTPUT_SNAPSHOT=record|verify`):**
  - Default cache path: `node_modules/.cache/gofront/output-snapshot.json` (overridable via `GOFRONT_OUTPUT_SNAPSHOT_FILE` for self-tests), stored as `{ "unit": { ... }, "examples": { ... } }` with sorted keys and atomic temp-file + `renameSync` writes so `npm test` (`unit`) and `npm run build` (`examples`) never overwrite each other's section.
  - **Unit compiles (`test/unit/helpers.js`, `test/unit/worker.js`, `test/unit/run.js`):** wrap `compileFiles`, `compileDir`, and `compileWasmSource` once in a dedicated `// ── Output snapshot ──` section so all 7 helper compile sites and the `compileDir` re-export are covered with minimal rebase surface against `01-prep/05`. `runTest` tracks `currentTestName` (falling back to `"<top-level>"` outside `test()`); each call increments a per-`(testFile, testName)` ordinal and hashes (SHA-256) every emitted artifact present (`js`, `css`, `wasm`, `wat`, `wasmSourceMap`, `facade` — never `sourceFiles`, which carry temp-dir paths; inline JS source maps are already embedded inside `js`). Workers accumulate recorded entries in memory and return them on `worker.js`'s `postMessage` payload; `run.js` merges all worker entries and writes the `unit` section once in `finish()` (standalone direct runs and `TEST_PARALLEL=0` flush on finish/exit). In `verify` mode, workers read the snapshot once and throw an `Error` naming `testFile`, `testName`, call ordinal, and artifact on any hash mismatch or missing key.
  - **Example builds (`scripts/build-examples.js`):** hashes every emitted artifact from both the unminified `example/<name>/app.*` build and the minified `gofront build` temp output (relative sorted paths, keyed by `example/<name>/<unminified|minified>/<relPath>`), reading/merging the `examples` section of the same snapshot file.
  - **Nested test isolation:** `test/unit/compiler/runner.test.js` and `test/unit/compiler/fast-tier.test.js` strip `GOFRONT_OUTPUT_SNAPSHOT` and `GOFRONT_OUTPUT_SNAPSHOT_FILE` in their clean child env alongside `TEST_*`.
- **Freeze guard (`GOFRONT_FREEZE_AST=1`, test-only):**
  - `freezeAst(node, seen = new WeakSet())` in `src/compiler.js` (exported for `freeze-ast.test.js`) deep-freezes AST nodes, child arrays, `Token` instances, and non-enumerable templ keys (`expr`, `exprs`, `forStmt`, `raw`, `exprError`, `forError`), skipping opaque built-ins (`ArrayBuffer.isView`, `ArrayBuffer`, `Map`, `Set`, `WeakMap`, `WeakSet`, `RegExp`, `Date`, `Error`) and non-structural `_`-prefixed keys (preventing both `Uint8Array` freeze crashes on `_embedFiles` and freezing shared `types.js` singletons on lowered ASTs, while `Object.freeze(node)` itself blocks any new or updated `._*` write on the node).
  - Read `process.env.GOFRONT_FREEZE_AST === "1"` dynamically per call in both `compileOwnUnit` (`compileFiles`, before `checker.checkAll` and after `prepareLoweredPrograms`) and `compileWasm` (before `checker.check` and before emission). Off by default (zero overhead); turned on in CI by `01-prep/03`.
- **`Info` & `LowerResult` containers:**
  - `src/typechecker/info.js` (added to `.sentrux/rules.toml` layer `typechecker`) exports `Info` (empty shell backed by `Map`s, ready for `01-prep/02`'s camelCase accessors mirroring `03-checker/01`). `TypeChecker` (`src/typechecker/index.js`) instantiates `this.info = new Info()`.
  - `src/lower/lower-result.js` extracts and exports the existing `LowerResult` class from `src/lower/index.js:43-68` (preserving all 11 existing fields intact; `01-prep/03` adds the 18 lowering-migration maps). `src/lower/index.js` imports and re-exports `LowerResult` so `scripts/check-layers.js` sees zero stray exports.
  - `src/compiler.js` attaches `info: checker.info` and `lowerResult: new LowerResult()` to `unit` and `link`; `src/link/user-js.js`, `src/backend/js/index.js` (`CodeGen`), `src/link/wasm.js`, and `src/backend/wasm/index.js` (`compileWasmModule`) accept optional `info` / `lowerResult` (defaulting to `checker?.info ?? null` / `null`) with zero behaviour change.
- **`keepSideTables` & parity serialization (`test/unit/side-tables-json.js`):**
  - When `{ keepSideTables: true }` is passed to `compileFiles`, `compileDir`, or `compileWasm`, the return value gains `sideTables`: an array of `{ pkgName, parsedPrograms, loweredPrograms, info, lowerResult }` in deterministic build order (dependencies from `preambles` first, then the package itself, deduplicated by `pkgKey`, including `compileMixedXTest` sub-packages). `optionsSignature` in `src/link/package-cache.js` includes `Boolean(options.keepSideTables)` so normal builds pay zero AST-cloning cost while `keepSideTables: true` builds always snapshot `parsedPrograms` via `cloneAst` before `prepareLoweredPrograms` mutates `programs` in place.
  - `test/unit/side-tables-json.js` walks each program's AST (parsed for `Info`, lowered for `LowerResult`) in deterministic pre-order: only AST nodes (`typeof node.kind === "string"`) increment the per-file ordinal, traversing own enumerable non-`_` keys in sorted key order, arrays in index order, and non-enumerable templ keys in fixed order `["expr", "exprs", "forStmt"]` (skipping `expr` if already in `exprs`). Keys each entry by `<file>#<preorder ordinal>:<node kind>` where `<file>` is `basename(program._filename ?? program._path ?? "main.go")`, so lowering-rewritten nodes (which may share positions) get unique stable keys and temp-dir paths never leak. Types print with `typeStr` (`src/typechecker/types.js`), constants with `constValueText` (`src/typechecker/operand-text.js`, with explicit `BigInt` handling), and all JSON object keys are emitted in sorted lexicographical order. `03-checker/02` and `04-lowering/02` produce the same JSON from Go.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- `GOFRONT_FREEZE_AST` unset and `keepSideTables` falsy add zero freezing or cloning overhead.
- `test/unit/helpers.js` snapshot hooks stay isolated to a single `// ── Output snapshot ──` section and wrapper seam so rebasing against `01-prep/05` is clean.
- Every task passes `npm run check` (Biome, `scripts/check-layers.js` with zero stray exports and valid `.sentrux/rules.toml`, Sentrux) and `test/unit/compiler/plan-paths.test.js` (removing each newly created file's `EXEMPT` entries in the same commit).

### 3. Edge Cases & Error Handling
- Invalid `GOFRONT_OUTPUT_SNAPSHOT` value (not empty, `"record"`, or `"verify"`) fails immediately with a clear error listing valid modes.
- Missing snapshot file (or missing `unit`/`examples` section) under `GOFRONT_OUTPUT_SNAPSHOT=verify` fails clearly with instructions to run `GOFRONT_OUTPUT_SNAPSHOT=record` first.
- `freezeAst` guards cycles via a `WeakSet`, skips `ArrayBuffer.isView` (`_embedFiles` `Uint8Array`) and opaque built-ins, and never traverses into non-structural `_` keys (protecting process-wide `types.js` singletons).
- `side-tables-json.js` handles empty `Info`/`LowerResult` shells, `BigInt`/rational/complex constants, templ hidden Go subtrees, and shared/aliased AST nodes without crashing or emitting unstable key order.

---

## Implementation Tasks

- [ ] Task 1: Add unit-test `GOFRONT_OUTPUT_SNAPSHOT=record|verify` harness across worker pool and isolate nested runner tests
  - Files: `test/unit/helpers.js`, `test/unit/worker.js`, `test/unit/run.js`, `test/unit/compiler/runner.test.js`, `test/unit/compiler/fast-tier.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `output-snapshot.test.js` from `EXEMPT`)
  - Test: `test/unit/compiler/output-snapshot.test.js` (using an isolated `GOFRONT_OUTPUT_SNAPSHOT_FILE`: `record` writes deterministic hashes; unchanged `verify` passes; a changed byte fails `verify` naming file, test, ordinal, and artifact; missing snapshot file and invalid mode fail with clear messages)
  - Done when: `GOFRONT_OUTPUT_SNAPSHOT=record npm test && GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes with zero hash diffs and `npm run check` passes
- [ ] Task 2: Add `GOFRONT_OUTPUT_SNAPSHOT=record|verify` to `scripts/build-examples.js` (preserving the `unit` section)
  - Files: `scripts/build-examples.js`
  - Test: `test/unit/compiler/output-snapshot.test.js` (example snapshot `record` + `verify` on a temp snapshot file passes unchanged, fails on a mutated byte naming the example and file, and preserves an existing `unit` section)
  - Done when: `GOFRONT_OUTPUT_SNAPSHOT=record npm run build && GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` passes and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` still passes
- [ ] Task 3: Add opt-in `GOFRONT_FREEZE_AST=1` deep-freeze guard to `src/compiler.js` (`compileFiles` and `compileWasm`)
  - Files: `src/compiler.js`, `test/unit/compiler/plan-paths.test.js` (remove `freeze-ast.test.js` from `EXEMPT`)
  - Test: `test/unit/compiler/freeze-ast.test.js` (writes onto frozen parsed nodes, non-enumerable templ keys, and `Token` instances throw; cycles, `Uint8Array` `_embedFiles`, and opaque objects do not crash; `GOFRONT_FREEZE_AST=1` causes `compileFiles` and `compileWasm` to throw on checker AST mutation; flag unset leaves ASTs unfrozen)
  - Done when: `node test/unit/run.js compiler/freeze-ast.test.js` passes, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes, and `npm run check` passes
- [ ] Task 4: Create `src/typechecker/info.js` (`Info` shell), extract `LowerResult` into `src/lower/lower-result.js`, and wire both through `src/typechecker/index.js`, `src/lower/index.js`, and `src/compiler.js`
  - Files: `src/typechecker/info.js`, `src/typechecker/index.js`, `src/lower/lower-result.js`, `src/lower/index.js`, `src/compiler.js`, `.sentrux/rules.toml`, `test/unit/compiler/plan-paths.test.js` (remove `src/typechecker/info.js` and `src/lower/lower-result.js` from all `EXEMPT` entries)
  - Test: `test/unit/compiler/freeze-ast.test.js` (or `test/unit/compiler/lower.test.js`: `new TypeChecker().info instanceof Info`, `lower(...) instanceof LowerResult`, exported `LowerResult` keeps all 11 existing fields)
  - Done when: `npm run check` (incl. `scripts/check-layers.js` and Sentrux) and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` pass
- [ ] Task 5: Thread `info` and `lowerResult` through `src/link/` into the JS and WASM backend seams
  - Files: `src/link/user-js.js`, `src/backend/js/index.js`, `src/link/wasm.js`, `src/backend/wasm/index.js`
  - Test: `test/unit/compiler/ast-reusability.test.js` (verify `CodeGen` and `compileWasmModule` receive `info`/`lowerResult` when passed and keep working with defaults when omitted)
  - Done when: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and `npm run check` pass
- [ ] Task 6: Add `keepSideTables` option (`compileFiles`/`compileDir`/`compileWasm`) and deterministic parity serializer `test/unit/side-tables-json.js`
  - Files: `src/compiler.js`, `src/link/package-cache.js`, `test/unit/side-tables-json.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/side-tables-json.js` and `side-tables-json.test.js` from all `EXEMPT` entries)
  - Test: `test/unit/compiler/side-tables-json.test.js` (`compileFiles`/`compileDir`/`compileWasm` with `{ keepSideTables: true }` return per-package `sideTables` without changing output or polluting normal cache entries; serializer is byte-identical across 5 runs, keys lowering-rewritten nodes uniquely via `<file>#<ordinal>:<kind>`, handles templ hidden nodes and `BigInt`/rational/complex constants, and strips temp-dir paths)
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and `npm run check` pass
