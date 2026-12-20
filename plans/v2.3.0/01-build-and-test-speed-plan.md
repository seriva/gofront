# WASM Build & Test Suite Speed — Design Plan

**Version:** v2.3.0  
**Status:** Completed (2026-12-13; verified on 24-core plan machine: `hybrid` warm rebuild 171.9–175.2 ms vs `main` 261.2 ms; unit-suite CPU 2,822 s vs `main` 3,933 s = −28.2%, wall 147.0 s vs 192.5 s; fast tier 1,355/9,419 tests = 14.4%, 7.7% time, 65,821 `src/` lines, 0 stale)  
**Base branch:** main  
**Related:** Predecessor: v2.2.0 [01-test-suite-hardening-plan.md](../v2.2.0/01-test-suite-hardening-plan.md) (harness leaks, scheduling, in-memory evaluation; left suite CPU dominated by compilation). Predecessor (done, merged in #420): v2.2.0 [05-compiler-pipeline-and-ir-plan.md](../v2.2.0/05-compiler-pipeline-and-ir-plan.md) (canonical WASM IR operand schema, `ByteWriter`; this plan does not touch `encode.js` or IR operands). Code citations re-checked against `main` `663f63e9` (2026-12-11, v2.2.0 release). Audit: 2026-12-09 per-test timing + per-test coverage run of the full unit suite at `f400f78e`.  
**Release note:** Builds and `gofront dev` rebuilds of projects with `wasm` packages are faster: the standard library code a program uses is no longer copied in full and analysed twice on every build.  

---

## Goal

Cut the time every WebAssembly compile spends re-processing the Go-source standard library, which dominates both `gofront dev` rebuilds of `wasm` projects and `npm test` (WASM compiles are 56.5% of all unit-test time, compilation as a whole 75%), and give contributors a coverage-selected fast unit-test tier for local iteration. A warm compile of `fmt.Println("hi", 42)` to `wasm` takes ~171 ms (JS: ~3 ms) because the link step deep-copies and rewrites every stdlib declaration before pruning the 63% it never uses, lowers the linked program and then lowers it again, and every pass walks the AST through reflective `Object.keys` loops copied into ~30 places. The plan fixes each of these once, keeps generated output byte-identical, and removes the one duplicated example-build test.

**Done means:**
- `node test/perf/dev-rebuild.js --only hybrid` (declared targets: `sim` is `wasm`) reports a median warm rebuild ≤ 180 ms (baseline 259 ms at `f400f78e`, two runs: 259.3 / 259.2 ms), and the existing `gom`/`simple` JS cases are unchanged in behaviour.
- Generated output is byte-identical before and after Phases 1–2: `for e in example/*/; do node src/index.js build "$e" -o "/tmp/bts/$(basename $e)"; done; sha256sum /tmp/bts/*/app.*` prints the same hashes on the phase base and the phase head (recorded in each Phase 1–2 PR body), and `npm test` + `npm run test:e2e` pass.
- Unit-suite CPU (`/usr/bin/time -f "%U %S" node test/unit/run.js --quiet`, user + sys) is ≥ 15% below the plan-start baseline measured on the same machine (baseline: see Verified Gaps, `B-cpu`).
- `npm run gen:fast-tier` writes `test/unit/fast-tier.json` selecting ≤ 15% of the suite's tests whose recorded time is ≤ 10% of the suite's, covering every `src/` line the full suite executes; `node test/unit/run.js --fast` passes and reports 0 stale manifest entries.
- `npm test` no longer builds every example twice: `cli/build-examples.test.js` keeps its `listExamples`, `checkBundle` and git-tracking unit tests, and `test/perf/bundle-size.js` parse-checks every bundle it builds.

---

## Scope Rule & Boundary Matrix

A change is in scope when it removes work the WASM compile path repeats on every build without changing what it emits, or when it removes duplicated test work / adds test selection without dropping any check the suite makes.

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `link-copy-before-prune`: the WASM link copies only the stdlib declarations the pre-copy reach found; the post-rewrite prune stays | `linkWasmUnits` (`src/link/wasm.js`) | |
| **In scope: core** | Root `double-lower`: `compileWasmModule` owns lowering and runs `lower()` exactly once, after monomorphisation and desugaring; callers stop pre-lowering | `src/link/wasm.js:110`, `src/compiler.js:1551` (`compileWasm`), `src/backend/wasm/index.js:327-352` | |
| **In scope: core** | Root `reflective-walk`: one fast shared traversal (`forEachChild`, `someChild`, a slot-rewriting `mapChildren`, `cloneAst`) in `src/lower/walk.js`; the hot hand-rolled `Object.keys` walkers on the WASM path route through it | `walk.js`; `visitSlots` (`link/wasm.js`), `_someNode` + scans (`backend/wasm/prescan.js`), `scanMapTypes` + `index.js:499` walker, `desugar` (`method-expr.js`), `desugarVariadics` (`variadic.js`), `emit.js` scans, `captures.js` `hasReturnInNode`/`hasIteratorWithReturn` | |
| **In scope: core** | Root `no-fast-tier`: per-test `src/` line coverage recorder, greedy cover generator, `run.js --fast` selection | `test/unit/helpers.js`, `test/unit/coverage.js` (new), `scripts/gen-fast-tier.js` (new), `test/unit/run.js`, `test/unit/worker.js` | |
| **In scope: core** | Root `duplicate-example-builds`: one release build per example in `npm test`, parse-checked | `test/perf/bundle-size.js`, `test/unit/cli/build-examples.test.js` | |
| **Excluded: deferred** | Caching emitted WASM function bodies / module parts across compiles | `emitModuleBodies` (~28 ms), `collectModuleDecls` (~17 ms), `buildModuleResult` (~14 ms) of a warm hello compile | IR operands are numeric and assigned per module (`{ op: "call", funcIndex }`, `encode.js:193-199` operand schema, `module-emitter.js` `resolveFuncIndex`); caching needs relocatable/symbolic IR — its own plan on top of the operand schema `compiler-pipeline-and-ir` landed |
| **Excluded: deferred** | Memoising per-declaration lowering (`lowerFunction`) of stdlib decls across compiles | `lowerFunction` ~26 ms/compile | Link copies are fresh per compile and desugaring/monomorphisation rewrite them; needs cached post-desugar stdlib copies with stable identity. Re-measure after this plan |
| **Excluded: deferred** | Test-side batching of `assert*Output` programs into one multi-package WASM build | `assertOutput` helpers | Benchmark-gated: reconsider only if, after Phase 2, a warm hello WASM compile still exceeds ~110 ms; panics/`os.Exit`/compile-error programs cannot batch |
| **Excluded: deferred** | Remaining reflective walkers off the hot WASM path | `typechecker/index.js`, `typechecker/constants.js`, `typechecker/init-order.js`, `typechecker/host-func.js`, `typechecker/clone-ast.js`, `backend/js/index.js`, `backend/wasm/monomorph.js`, `parser/declarations.js`, `emit-stmts.js` | Each < 1% self time in the 2026-12-09 profiles; convert opportunistically once `walk.js` is fast |
| **Excluded: deferred** | `run.js --changed` (tests touching edited `src/` lines) | — | A per-test line map is ~128 MB raw (9,138 × 10.6 KB bitsets); file granularity is useless (every test executes `compiler.js`). The fast tier covers local iteration |
| **Excluded: deferred** | Skipping the `js` leg of `assertAllTargetsOutput` when its JS equals the `both` leg's | `assertOutput` | Identical JS in 683/1,299 pairs but only ~25 s CPU of ~3,700 s (0.7%) |
| **Excluded: deferred** | Deleting or merging tests by coverage; manual pruning of `language/array-length`, `language/defined-bool`, `wasm/go_semantics`, `wasm/iface-assert`, `wasm/maps`, `wasm/generics` | — | `src/` line coverage cannot see stdlib Go or runtime helpers executed inside generated programs, and a compiler's verdict depends on input, not only on lines run; pruning needs per-file human review (user decision) |
| **Excluded: deferred** | JS-target dev-rebuild gate (`gom`/`simple` median 37–41 ms vs 35 ms gate) | `test/perf/dev-rebuild.js` JS cases | Different root (JS path), not probed here; `--only` keeps the WASM case independent of it |

---

## Verified Gaps & Baseline Audit

Probes ran at `main` `f400f78e` (2026-12-09) on a 24-core WSL2 machine, Node 25.2.0. Probe worktrees were detached copies with `node_modules` symlinked; instrumentation never touched the repo.

### Baselines

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `B-suite` | 9,138 tests; 75.3% of summed test time is compilation, 7.7% executing generated code, 17% other. By helper:target: `compileFiles:wasm` 56.5%, `compileDir` 7.2%, `compileFiles:both` 4.7%, `compileFiles:default` 3.1%, `compileFiles:js` 1.6% | Timing pass: `test/unit/helpers.js` patched to wrap `compileFiles`/`compileDir`/`compileWasm` and record per-test runs (`AUDIT_OUT`, no coverage); `node test/unit/run.js --quiet` → 157 s wall, 2,827 s user / 339 s sys |
| `B-wasm` | `runProgram` WASM compiles: n=1,904, median 883 ms, p10 589 ms under 24-way load (JS `both`: median 28 ms) | Same timing pass |
| `B-hello` | Warm `compileFiles([hello], { forceTarget: "wasm" })`: 171 ms avg (30 runs after 5 warm-ups); JS warm 2–3 ms. Stage split per compile: `linkWasmUnits` 170 ms = clone 16 + `lowerStdlibRefs` 8 + `dequalifyBundledRefs` 7 + `pruneStdlibPrograms` 6 + reach 7 + `lower` 58 (both calls) + `compileWasmModule` 101 (of which `emitModuleBodies` 28, inner `lower` 27, `collectModuleDecls` 17, `buildModuleResult` 14, `encodeModule` 12) | `node --cpu-prof` over a 35-compile loop of `package main; import "fmt"; func main() { fmt.Println("hi", 42) }`, inclusive time per function |
| `B-dev` | `example/hybrid` warm dev rebuild (declared targets, edit `main.go`): 259.3 / 259.2 ms median (cold ~1,170 ms) at `f400f78e`; re-measured at `1edbb955`: 255.6 / 271.7 ms (unchanged within noise) | `test/perf/dev-rebuild.js` copy with `EXAMPLES = ["hybrid"]` and no `forceTarget` |
| `B-cpu` | Unit suite CPU at plan start: 2,698 s user + 329 s sys = **3,028 s**, 165 s wall, 9,087 tests (the one failure was this plan's own `plan-paths` citations, since exempted) | `/usr/bin/time -f "user %U s sys %S s wall %e s" node test/unit/run.js --quiet` at `f400f78e` |

### Root `link-copy-before-prune`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `linkWasmUnits` | Every stdlib declaration of every linked stdlib unit is `cloneAst`-copied (`src/link/wasm.js:78-88`), then `lowerStdlibRefs` and `dequalifyBundledRefs` rewrite all copies, and only then `pruneStdlibPrograms` (`:123-145`) drops unreached ones. The reach is computed twice (`reachableStdlibDecls` at `:72` before the copy, result discarded; again inside `pruneStdlibPrograms`) | Code read |
| Wasted copies | Hello: 491 stdlib decls copied, 215 kept. Across `types/shadowing`, `language/value-semantics`, `builtins/json` (291 links): 188,800 copied, 69,659 kept (37%); user decls 3,873 (stdlib is ~95% of what is lowered/emitted) | Probe: counters around `pruneStdlibPrograms`, `PROBE_OUT` JSONL, `node test/unit/run.js` on the three files |
| Safety of pruning first | The pre-copy reach is always a superset of the post-rewrite reach: 400 links, `pre < post` in 0, `pre == post` in 314, `pre − post` ≤ 5 in the rest (rewrites such as `_genEntry` replacement drop a few). Copying only the pre-copy reach and keeping the post-rewrite prune therefore yields the same program | Probe: `__pre = reachableStdlibDecls(...)` stdlib members vs kept count, over `types/shadowing`, `builtins/json`, `types/generics`, `wasm/stdlib`, `stdlib/slices` |

### Root `double-lower`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `compileWasmModule` | Takes a caller `lowerResult` but discards it and re-runs `lower()` when `hasGenerics` (monomorphisation, `index.js:340-344`), `desugarVariadics` or `desugarMethodExprs` changed anything (`:350-351`) | Code read |
| Discard rate | 274 of 291 links (94%) discard the link-level `lower()`: variadic 269 (any `fmt.Println`), monomorphisation 85, method expressions 0 | Probe: flags recorded at `index.js:350` over the three heavy files |
| Sibling callers | Both callers pre-lower and use the result for nothing else: `linkWasmUnits` (`link/wasm.js:110-111`) and `compileWasm` (`compiler.js:1551-1552`). Tests reference `compileWasmModule` only as an export (`wasm/encode.test.js:499,507`) | `grep -rn "compileWasmModule(\|[^a-zA-Z_]lower(" src test/unit` |

### Root `reflective-walk`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `walk.js` | `forEachChild`/`someChild` iterate `Object.keys(node)` + `isSideTableKey`; `cloneAst` calls `getOwnPropertyNames` + `getOwnPropertyDescriptor` per key, `isOpaque` (8 `instanceof`) per object, and allocates an options object per call. Self time: `forEachChild` 7.5%, `cloneAst` 6.6%, `isSideTableKey` 3.8%, `someChild` 1.7% of a warm hello compile; 18.3% for `walk.js` in a `types/shadowing` run | `--cpu-prof` self-time by function |
| Faster variants | On 76,868 parsed stdlib nodes: walk via `for…in` + `charCodeAt(0) === 95` 5.18 ms vs `forEachChild` 8.44 ms (1.6×); plain-object fast clone (prototype `Object.prototype`, `for…in`, fallback to `cloneAst` for other prototypes / non-enumerable props) 28.5 ms vs 59.7 ms (2.1×) | Probe script over `stdlib/**/*.go` parsed with `Lexer`/`Parser` |
| Copied walkers | ~30 hand-rolled `for (const key of Object.keys(node))` walkers skip `_` keys themselves instead of using `walk.js`; the hot ones on the WASM path: `visitSlots` (`link/wasm.js:181-188`, used by `lowerStdlibRefs`/`dequalifyBundledRefs`, 2.6% + 2.1%), `_someNode` and scans (`prescan.js:38,59-68,243,276,308`, 2.2%), `scanMapTypes` (`index.js:690`, 2.2%) and `index.js:499`, `desugar` (`method-expr.js:398`, 1.6%), `desugarVariadics` (`variadic.js:93`), `emit.js:218,245,812,831,900,978` (`scan` 1.1%), `captures.js:182,207` (`hasReturnInNode`, `hasIteratorWithReturn`; 1.4%) | `grep -rn "Object.keys(node)\|Object.keys(n)" src`; self times from the hello profile |

### Root `no-fast-tier`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Coverage overlap | 8,879 of 9,138 tests (97.2%) execute no `src/` line that no other test executes; 65,659 `src/` lines executed in total | Coverage pass: `helpers.js` patched with an in-thread `node:inspector` session, `Profiler.startPreciseCoverage({ callCount: true, detailed: true })`, `takePreciseCoverage` before and after each test body (resets counters), executed byte ranges → line bitset over sorted `src/**/*.js` |
| Cover size | Lazy greedy by new lines: 664 tests (7.3%) reach every executed line; by new lines per ms: 1,028 tests (11.2%) whose recorded time is 6.1% of the suite's | Same data |
| Mechanism check | `Profiler.takePreciseCoverage` is synchronous in-thread and resets counts; functions not run since the last take are omitted | Probe: `node:inspector` `Session.post` callback fires before `post` returns |
| Harness | `run.js` only selects by file and `--grep` regex; workers `import()` a file per message (`worker.js:34`), so a test does not know its file; no coverage hooks | Code read |
| Recorder overhead | Precise detailed coverage makes `types/shadowing` 89.0 s vs 30.8 s plain (2.9×) — acceptable for an on-demand generator, not for normal runs | `time` with and without the recorder |

### Root `duplicate-example-builds`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Unit test | `cli/build-examples.test.js:104-116` builds every example with `gofront build` and runs `checkBundle`: 26.0 s, the slowest single unit test | Timing pass, slowest tests |
| Same work elsewhere | `scripts/build-examples.js` (`npm run build`, run by `test/e2e/global-setup.js` and CI) does the same build + `checkBundle` per example (`:111-116`); `test/perf/bundle-size.js` (`npm test`) builds every example again with `--release` (`measureExample`, `:220-232`) but never parse-checks the output | Code read |

### Controls (passing; no change)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Exact duplicate tests | 16 program runs repeat source+target+natives (3 s); 19 compile-only duplicates (1 s) | Timing pass, hashed sources |
| Natives on/off | Generated code differs in 194 of 195 `assertFourWay` pairs, so both legs earn their run | Timing pass, hashed `res.js`/`res.wasm` |
| Determinism | Two compiles of the hello program give identical `app.wasm`/JS hashes (`00cadccdf8eb` / `d93269310712`), so byte-identity is a usable regression check | Probe |

---

## Approach

### 1. Architecture & Design Decisions

**Phase 1 — link once, lower once.**
- `linkWasmUnits` captures the `reachableStdlibDecls` result it already computes before copying (`reached`; today it is discarded) and copies a stdlib unit as `{ ...p, decls: p.decls.filter((d) => reached.has(d)).map(checkedDecl) }`. `checkedDecl` only hands out the checked copy the pre-copy reach already produced (`_checked`); lazy checking itself runs inside `reachableStdlibDecls` via `_ensure`, for reached decls only. The post-rewrite `pruneStdlibPrograms` stays, but its `dropped` set must keep excluding the same type names as before: decls filtered out pre-copy are absent from it, so today's `dropped` (all unreached `TypeDecl` names in the copy) would miss the pre-copy-unreachable ones and `keepType` would keep names the old code dropped. `linkWasmUnits` therefore collects the `TypeDecl` names it drops pre-copy and passes them to `pruneStdlibPrograms`, which unions them into `dropped`. Rejected: dropping the second reach (the probe shows the sets differ).
- `compileWasmModule(programs, checker, options)` loses its `lowerResult` parameter; after monomorphisation and both desugarings it calls `lower(progs, checker)` exactly once. The `options` parameter keeps no default (both callers always pass it; `fn.length` ignores defaulted parameters, so `(programs, checker, options = {})` would stay at length 2 and break the arity test). `linkWasmUnits` and `compileWasm` stop importing `lower`. Rejected: keeping the parameter and skipping the re-lower when nothing changed — 94% of links change something, and two code paths would remain.
- `test/perf/dev-rebuild.js` gains a `wasm` case: `{ name: "hybrid", forceTarget: undefined }` (declared targets) with its own gate, plus `--only <name>` so one case can run without the others. The existing JS cases keep their `forceTarget: "js"` and 35 ms gate.

**Phase 2 — one fast traversal.**
- `walk.js`: `forEachChild`/`someChild` use `for (const k in node)` with `k.charCodeAt(0) === 95` to skip side tables. AST nodes are plain objects with no enumerable inherited keys; the templ non-enumerable keys keep their existing path (`forEachTemplGo`). New `mapChildren(node, visit)`: assigns `node[k] = visit(child)` only when the result differs — the `visitSlots` contract, moved here. `cloneAst` gets a plain-object fast path (`Object.getPrototypeOf(node) === Object.prototype` and no non-enumerable own properties: `for…in` copy, side tables shared, `STRUCTURAL_SIDE_KEYS` cloned) and keeps the current descriptor-based path for every other prototype (tokens, templ nodes); the per-call `{ cloneSide }` object is hoisted.
- Hot walkers on the WASM path call `forEachChild`/`someChild`/`mapChildren` instead of their own `Object.keys` loops. Each conversion keeps the walker's own node-kind handling; only the child iteration changes.

**Phase 3 — fast tier.**
- `test/unit/coverage.js` (new): `startCoverage()`, `takeLines()` (synchronous `node:inspector` `Profiler.takePreciseCoverage`, executed byte ranges → line bitset over the sorted `src/**/*.js` list; a range's count is the innermost enclosing range's), `discardCoverage()`. Loaded by `helpers.js` only when `TEST_COVERAGE_OUT` is set; `test()` wraps the body to discard before and record after, appending `{ file, name, ms, ok, lines: <base64 bitset> }` JSONL to `$TEST_COVERAGE_OUT/<pid>-<threadId>.jsonl`.
- The test's file: `worker.js` and the sequential path in `run.js` set `globalThis.__GOFRONT_TEST_FILE` (path relative to `test/unit/`) before `import()`; a file run directly falls back to `process.argv[1]`.
- `scripts/gen-fast-tier.js` (new, `npm run gen:fast-tier`): runs `node test/unit/run.js --quiet` with `TEST_COVERAGE_OUT` in a temp dir, refuses to write on any failing test, computes a lazy-greedy cover by new lines per ms (exported `coverSet(records)` for unit tests), and writes `test/unit/fast-tier.json` `{ generated, commit, tests: { "<file>": ["<name>", …] }, stats }` sorted for stable diffs.
- `run.js --fast`: queue = manifest files (scheduled like the full run), `TEST_SELECT=<manifest>`; `helpers.js` `test()` skips names not listed for the current file (counted as skipped). Workers report per-file selected counts; `run.js` prints the number of manifest entries no test matched (`stale`) and exits non-zero only on failures, not on staleness.

**Phase 4 — one example build.**
- `bundle-size.js` `measureFixture`/`measureExample` call `checkBundle(out)` (imported from `scripts/build-examples.js`) on every successful build, so release output is parse-checked in `npm test`. The 26 s full-build test in `cli/build-examples.test.js` is removed: its build + `checkBundle` is exactly what `scripts/build-examples.js` runs in `npm run build` (E2E global setup, CI), and `npm test` keeps a parse-checked release build of every example through `bundle-size.js`.

### 2. Invariants & Safety Bounds
- Phases 1–2 change no emitted byte: the `Done means` hash check runs on every Phase 1–2 PR; `bundle-size.js` sizes are unchanged.
- Cached stdlib units are never mutated by a link (`compiler/ast-reusability.test.js` "wasm stdlib units are never mutated by a later link" stays green): pruning before copying filters arrays it creates, never `u.programs[i].decls`.
- `lower()` stays a pure analysis over the final AST: called once on the AST the emitter consumes.
- `walk.js` semantics: the same children in the same order (insertion order of own enumerable string keys for both `Object.keys` and `for…in` on plain objects); `_`-prefixed keys skipped; `cloneAst` output deep-equals the old output, keeps shared-node identity (`seen`), and shares side-table values by reference.
- `plan-paths.test.js` currently fails on this plan's six not-yet-created paths (probe 2026-12-11 at `663f63e9`: `node test/unit/run.js compiler/plan-paths.test.js` → 1 failure listing `scripts/gen-fast-tier.js`, `test/unit/cli/dev-rebuild.test.js`, `test/unit/compiler/fast-tier.test.js`, `test/unit/compiler/walk.test.js`, `test/unit/coverage.js`, `test/unit/fast-tier.json`), which blocks every commit including this plan's own docs commit. The docs commit adds the `EXEMPT` key `plans/v2.3.0/01-build-and-test-speed-plan.md` with those six paths ("created by this plan"); each task then removes its own entry in the same commit that creates the file.
- The fast tier never replaces the full suite: `npm test`, CI and the pre-commit gate keep running everything.

### 3. Edge Cases & Error Handling
- A stdlib decl reached only through a method on a reached type, an `init`, or a `_genEntry`: covered by `reachableStdlibDecls` before the copy (it is the same closure the prune uses); the superset probe covers generics, json, stdlib-heavy files.
- Unreached stdlib bodies were never lazily checked before the copy either: `reachableStdlibDecls` checks (`_ensure`) only the decls it reaches and throws on failure, and `checkedDecl` (`_checked`) only returns an already-checked copy or the stored decl. Filtering decls before the copy therefore changes nothing user-visible; a broken body in an unreached decl still never surfaces.
- Walkers that must visit `_`-prefixed structural keys (`_namedReturns` in `cloneAst`) or skip extra keys keep that logic at the call site; any walker whose child set differs from `forEachChild`'s is left as is and listed in the PR.
- `for…in` on a node with an inherited enumerable property would differ from `Object.keys`: AST nodes are object literals or `Object.create(proto)` copies of tokens; the fast path is gated on `Object.prototype`.
- Fast tier: a renamed/removed test shows up as `stale`, never as a failure; table-driven tests with generated names are matched by exact name; a test that times out in the generator run blocks writing the manifest.
- Coverage recorder in a direct `node file.test.js` run: works on the main thread; `run.js` workers each get their own inspector session.

---

## Implementation Tasks

### Phase 1: Link once, lower once (roots `link-copy-before-prune`, `double-lower`)
- [x] Task 1.1: WASM case and `--only` in the dev-rebuild benchmark
  - Files: `test/perf/dev-rebuild.js`
  - Test: `test/unit/cli/dev-rebuild.test.js` (new; failing first: the exported case list contains `hybrid` with declared targets and a 200 ms gate next to the JS cases' 35 ms; `parseArgs(["--only", "hybrid"])` selects one case; an unknown `--only` name is a usage error)
  - Done when: `node test/perf/dev-rebuild.js --only hybrid` runs the declared-target `example/hybrid` rebuild and reports its median against its own gate, and `node test/unit/run.js cli/dev-rebuild.test.js` passes.
- [x] Task 1.2: Copy only the reached stdlib declarations into the link
  - Files: `src/link/wasm.js`
  - Test: `test/unit/compiler/link.test.js` (failing first: linking a `fmt.Println` program copies as many stdlib decls as `reachableStdlibDecls` reports — asserted through an exported `copyLinkPrograms(units, reached)` — and the copied programs contain no decl outside `reached`); `compiler/ast-reusability.test.js` stays green
  - Done when: `linkWasmUnits` copies only pre-copy-reached stdlib decls, `pruneStdlibPrograms` still runs after the rewrites and `keepType` drops the same type names as before (pre-copy-dropped `TypeDecl` names unioned into its `dropped` set), the example hash check is unchanged, and `node test/unit/run.js compiler/link.test.js compiler/ast-reusability.test.js wasm/stdlib.test.js` passes.
- [x] Task 1.3: `compileWasmModule` lowers exactly once (user decision: the 200 ms gate deviation is accepted as a phase boundary and recorded in `plans/follow-ups.md`; the remaining speedup lands with Phase 2's `reflective-walk`, whose Task 2.4 tightens the gate to 180 ms; code done and verified; the 200 ms gate is **not** met: `hybrid` median 306.9 ms warm / 1585 ms cold at this commit against 373.8 ms / 1955 ms with Phase 1's `src/` stashed, same session, load 6–9 on 12 cores)
  - Files: `src/backend/wasm/index.js`, `src/link/wasm.js`, `src/compiler.js`
  - Test: `test/unit/wasm/encode.test.js` (failing first: `compileWasmModule.length === 3` — `(programs, checker, options)` with no default on `options` — and `compileWasmModule([ast], checker, { exportAll: true })` on a variadic + generic program exports its functions; a static check that neither `src/link/wasm.js` nor `src/compiler.js` imports `lower` from their `lower/index.js` import — the other symbols of those imports stay)
  - Done when: `lower()` is called only inside `compileWasmModule` after monomorphisation and desugaring, both callers pass options as the third argument, the example hash check is unchanged, and `node test/perf/dev-rebuild.js --only hybrid` passes its 200 ms gate.

### Phase 2: One fast AST traversal (root `reflective-walk`)
- [x] Task 2.1: Fast `forEachChild`/`someChild`, `mapChildren`, plain-object `cloneAst`
  - Files: `src/lower/walk.js`
  - Test: `test/unit/compiler/walk.test.js` (new; failing first: `mapChildren` replaces only changed slots and skips `_` keys; `forEachChild` visits the same children in the same order as `Object.keys` minus `_` keys on parsed stdlib ASTs; `cloneAst` of parsed + checked ASTs deep-equals the previous algorithm's output (kept in the test as a reference implementation), preserves shared-node identity, shares `_type` by reference, clones `_namedReturns`, and copies token/templ nodes with their prototype and non-enumerable keys)
  - Done when: the new tests and `node test/unit/run.js compiler/ast-reusability.test.js compiler/lower.test.js compiler/templ.test.js` pass.
- [x] Task 2.2: Route the link and prescan walkers through `walk.js`
  - Files: `src/link/wasm.js`, `src/backend/wasm/prescan.js`
  - Test: `test/unit/compiler/link.test.js` (failing first: `visitSlots` is gone — `lowerStdlibRefs`/`dequalifyBundledRefs` rewrite a nested `SelectorExpr` through `mapChildren`; a static check that neither file contains `Object.keys(node)`/`Object.keys(n)` child loops)
  - Done when: both files use `forEachChild`/`someChild`/`mapChildren` for child iteration, the example hash check is unchanged, and `node test/unit/run.js compiler/link.test.js wasm/stdlib.test.js types/generics.test.js` passes.
- [x] Task 2.3: Route the WASM backend scans through `walk.js`
  - Files: `src/backend/wasm/index.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/variadic.js`
  - Test: `test/unit/wasm/encode.test.js` (failing first: static check that the three files contain no `Object.keys(node)` child loops); existing `wasm/` method-expression, variadic and map tests stay green
  - Done when: `scanMapTypes`, the `index.js:499` walker, `desugar` and `desugarVariadics` iterate children via `walk.js`, the example hash check is unchanged, and `node test/unit/run.js wasm/maps.test.js wasm/generics.test.js language/value-semantics.test.js` passes.
- [x] Task 2.4: Route the emitter and capture scans through `walk.js`
  - Files: `src/backend/wasm/emit.js`, `src/lower/captures.js`
  - Test: `test/unit/compiler/lower.test.js` (failing first: static check that neither file contains `Object.keys(x)`/`Object.keys(node)` child loops; existing capture tests stay green)
  - Done when: the six `emit.js` scans and the two `captures.js` child loops (`hasReturnInNode`, `hasIteratorWithReturn`) iterate children via `walk.js`, the example hash check is unchanged, `node test/perf/dev-rebuild.js --only hybrid` passes with its gate tightened to 180 ms, and unit-suite CPU is ≥ 15% below `B-cpu`.

### Phase 3: Coverage-selected fast tier (root `no-fast-tier`)
- [x] Task 3.1: Per-test `src/` line coverage recorder
  - Files: `test/unit/coverage.js` (new), `test/unit/helpers.js`, `test/unit/worker.js`
  - Test: `test/unit/compiler/fast-tier.test.js` (new; failing first: running `fixtures/harness/pass.test.js` through `run.js` with `TEST_COVERAGE_OUT` writes one record per test with `file`, `name`, `ms`, `ok` and a bitset whose lines include the body of a `src/` function the test calls and exclude an uncalled one; without the env var no inspector session is opened)
  - Done when: records are written per test for worker and sequential runs and `node test/unit/run.js compiler/fast-tier.test.js compiler/runner.test.js` passes.
- [x] Task 3.2: Greedy cover generator and committed manifest
  - Files: `scripts/gen-fast-tier.js` (new), `package.json`, `test/unit/fast-tier.json` (generated)
  - Test: `test/unit/compiler/fast-tier.test.js` (failing first: `coverSet` on synthetic records picks the cheaper of two equal-coverage tests, reaches the union of all lines, skips tests that add nothing, and is deterministic; the generator refuses to write when a record has `ok: false`)
  - Done when: `npm run gen:fast-tier` writes a sorted manifest selecting ≤ 15% of tests with ≤ 10% of recorded time and full line coverage (stats in the manifest), and the manifest is committed.
- [x] Task 3.3: `run.js --fast` selection and stale report
  - Files: `test/unit/run.js`, `test/unit/helpers.js`, `AGENTS.md`
  - Test: `test/unit/compiler/runner.test.js` (failing first: with a synthetic manifest over `fixtures/harness/` files, `--fast` (via `TEST_SELECT`) runs exactly the listed tests, counts the rest as skipped, and reports one stale entry for a listed name that does not exist)
  - Done when: `node test/unit/run.js --fast` passes with 0 stale entries, `AGENTS.md` **Commands** documents `--fast` and `npm run gen:fast-tier`, and `node test/unit/run.js compiler/runner.test.js compiler/fast-tier.test.js` passes.

### Phase 4: One parse-checked example build (root `duplicate-example-builds`)
- [x] Task 4.1: Parse-check every bundle `bundle-size.js` builds
  - Files: `test/perf/bundle-size.js`
  - Test: `test/unit/cli/bundle-size.test.js` (failing first: an exported `checkedSize(out)` returns the `app.js` size for a valid bundle and throws naming the file for a temp out dir holding syntactically invalid `.js`)
  - Done when: `measureFixture` and `measureExample` return `checkedSize(out)`, and `node test/unit/run.js cli/bundle-size.test.js && node test/perf/bundle-size.js` passes.
- [x] Task 4.2: Drop the duplicated full example build from the unit suite
  - Files: `test/unit/cli/build-examples.test.js`
  - Test: `test/unit/cli/build-examples.test.js` (its `listExamples`, `checkBundle` and git-tracking tests stay; the removed test's coverage is named in the commit body: `scripts/build-examples.js` in `npm run build`/E2E, `bundle-size.js` in `npm test`)
  - Done when: "every repository example builds minified and parses" is removed, `npm test` passes, and `npm run build` still builds and checks every example.
