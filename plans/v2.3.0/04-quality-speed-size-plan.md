# Faster Builds, Faster Startup & a Smaller Compiler — Design Plan

**Version:** v2.3.0  
**Status:** Completed (2026-12-18)  
**Base branch:** main  
**Related:** Source: compiler audit 2026-12-17 on `main` `aa79a93d` (CPU profiles of `build example/{preact,hybrid,gom}`, `check example/...`, a warm WASM `fmt` compile loop and `test/unit/builtins/json.test.js`; static import graph of `src/index.js`; exact and identifier-normalised duplicate-window scans; export-use and function-length scans; full unit suite 9,618/9,618 passing in 94 s). Predecessors: [03-size-and-speed-plan.md](03-size-and-speed-plan.md) (its deferred rows — WASM link/emission caching, fusing the WASM pre-scans — stay deferred, re-measured below), [01-build-and-test-speed-plan.md](01-build-and-test-speed-plan.md).  
**Release note:** Production builds (`gofront build`, which minifies by default) are about 20% faster on large apps, and every `gofront` command starts about 30 ms sooner because the WebAssembly backend and the dev-server, test-runner, vendor and PWA modules now load only when used. GoFront now needs Node.js 20.19 or newer (or 22.13 or newer on the 22 line).  

---

## Goal

Remove the per-build and per-invocation work the audit measured as pure waste, and shrink `src/` by replacing hand-repeated code with one shared mechanism each — without changing any emitted output.

The minifier that every `gofront build` runs assembles its output by string concatenation and reads the last character of the growing string for every string token, which flattens the rope each time: 86% of minify time, 353 ms of a 1,210 ms `preact` build. Every command, `--version` included, statically loads all 115 modules (2.9 MB) — the 912 KB WebAssembly backend for JS-only builds too. On the size side, the WASM emitters write IR one `pushInstruction({ op, … })` object at a time (3,205 calls over 4,887 lines, 2,418 of them in runs of consecutive calls), map/entry struct fields are bare numbers (75 in `emit-maps.js`), import specs are iterated by hand in ~18 places, the import target rules are decided in four places, and ~1,800 lines are identifier-renamed clones.

**Done means:**
- Zero regressions: `npm test`, `npm run test:e2e` and `npm run check` pass at every phase head.
- Byte-identical output in every phase: `for e in example/*/; do node src/index.js build "$e" -o "/tmp/qss/$(basename $e)" --emit-wat; done; sha256sum /tmp/qss/*/app.*` and `node test/perf/bundle-size.js` print the same hashes/sizes on the phase base and head (recorded in each PR body). Only `example/hybrid` emits `app.wasm`, so every phase that touches `src/backend/wasm/` (2, 3, 5–9) also runs the WASM corpus check from Verified Gaps (*Byte-identity baseline*): every module hash the base's `test/unit/wasm/*.test.js` produce is produced on head (`comm -23 base head` empty).
- Speed, best of 5 on the same machine, base `aa79a93d` vs plan head (recorded in the Phase 1 and Phase 2 PR bodies): `node src/index.js build example/preact -o /tmp/qss-p` ≥ 15% faster (base 1,210 ms; prototype 959 ms); `node src/index.js --version` ≥ 15 ms faster (base 115 ms; WASM-only prototype 96 ms); `node src/index.js build example/webgl -o /tmp/qss-w` ≥ 5% faster (base 254 ms; prototype 233 ms).
- Size: `git diff --shortstat aa79a93d..feat/quality-speed-size -- src/` shows ≥ 1,500 more deletions than insertions, of which ≥ 1,200 under `src/backend/wasm/` after Phase 7.
  - **Not met (2026-12-18):** final branch `src/` −893 net (4,255+ / 5,148−), `src/backend/wasm/` −1,052 (3,436+ / 4,488−). Emitter conversion deleted less than the prototype estimate; phases 8–11 added named-field/lint code. WASM shortfall accepted 2026-12-17 (at −901); `src/` shortfall recorded, not met.
- Structure: `resolveImports` (`src/compiler.js`) ≤ 80 lines; `node scripts/check-layers.js` fails on an export no other file imports (Phase 11).

---

## Scope Rule & Boundary Matrix

A change is in scope when it removes work a build or a CLI invocation repeats or never needs, or replaces hand-repeated `src/` code with one shared mechanism, with byte-identical compiler output.

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `minifier-rope-flatten`: output is assembled once (parts array, last char tracked) | `compressTokens` (`src/cli/minifier.js:386`) | |
| **In scope: core** | Root `minifier-regex-per-char`: the tokenizer classifies characters by char code, not a regex per character | `tokenize` (`src/cli/minifier.js:259`) | |
| **In scope: core** | Root `testing-signature-copies`: one `testing.T/B/M` parameter rule | `isTestFunc`, `isBenchmarkFunc`, `isTestMainFunc` (`src/cli/test-runner.js:29`) | |
| **In scope: core** | Root `eager-module-graph`: modules a command may not need load on first use — the WASM backend (sync `require(esm)`), the dev server, test runner, vendor bundler and PWA generator (async `import()`) | `src/compiler.js:42`, `src/link/wasm.js:4`, `src/cli/cli-core.js:25,34,37-39` | |
| **In scope: core** | Root `import-spec-iteration`: one `importSpecs`/`importAliases` helper in the parser layer (usable by every layer above it) | ~18 hand-written `for p / for imp / for spec` loops; `importSpecs` (`src/resolver.js:179`) | |
| **In scope: core** | Root `package-alias-detection`: one "selector on an imported package's namespace" test | `errorsAliases`/`isAsRef`, `fmtAliases`/`isFmtRef`, `jsonAliases`/`isJsonRef` | |
| **In scope: core** | Root `json-entry-clones`: one decode body and one encode tail for the JSON entry generators | `entryUnmarshal`/`entryDecode`, `entryMarshal`/`entryEncode` (`src/lower/json-codecs.js:978-1130`) | |
| **In scope: core** | Root `scattered-import-target-rules`: one rule table decides which import a `wasm`/`both` package may not make, and one `errAtImport` reports it | `resolveImports` (`src/compiler.js:485`), `bindDeclarationImports` (`src/resolver.js`), `errJsOnlyImport` (`src/link/stdlib.js:834`) | |
| **In scope: core** | Root `verbose-ir-emission`: IR is pushed through `ops(...)` and short operand builders | 3,205 `pushInstruction` calls in 10 files under `src/backend/wasm/` | |
| **In scope: core** | Root `magic-map-field-indices`: map and entry struct fields are named once, next to the layout | `getMapType` (`src/backend/wasm/module-emitter.js:764`); 75 numeric `fieldIndex` in `emit-maps.js` | |
| **In scope: core** | Root `cloned-emitter-blocks`: the identical/renamed blocks the duplicate scans list become one helper each | range value vars, bounds checks, `u8enc` runtime text (Verified Gaps) | |
| **In scope: core** | Root `js-address-scan-rescans`: a function body is scanned for taken addresses once, in one walk | `_scanAddressTaken` (`src/backend/js/index.js:2135`), `_genFuncLit` (`src/backend/js/expressions.js:2684`) | |
| **In scope: core** | Root `stray-exports`: a `src/` export is imported by another file, or it is not exported; `check-layers.js` enforces it | 31 exports used only in their own file | |
| **Excluded: deferred** | Caching stdlib lowering / WASM emission across compiles | warm `fmt` WASM compile 93 ms vs 4 ms on JS; dominates `wasm` tests | Third deferral: emission assigns module-wide type/func indices and lowering numbers iterator state module-wide, so reuse needs relocatable IR — its own design plan |
| **Excluded: deferred** | Smaller `fmt` output (dynamic `Kind` dispatch reaches all of `strconv` float formatting) | `fmt.Println("x")`: 122 KB JS (`test/perf/bundle-size.baseline.json`), 86 KB WASM; `strconv` 64 KB of it | Needs a closed-world "kinds that reach `any`" analysis plus a `stdlib/fmt` restructure — a feature plan with its own correctness surface |
| **Excluded: deferred** | AST walker micro-optimisations (skip primitive children, per-kind key tables) | `forEachChild` 810k calls/`hybrid` build, 70% of enumerated keys are `_` side tables | Prototyped: `hybrid` −3%, `gom` +5% — noise. The real fix (side tables off the node) is the deferred side-table redesign |
| **Excluded: deferred** | Package-summary hashing, lexer, typechecker hot paths | `serialize` 36 ms per `check example/...`; lexing 760 KB in 14.5 ms warm; checker self-time ≤ 1.6% per function | Measured; no single cost worth a phase |
| **Excluded: deferred** | Splitting the 3k–5k-line mixin files, long WASM functions other than those a root here touches | `typechecker/expressions.js`, `emitRuntimeHelper`, `toWasmType` | Mixin splitting deferred by user decision 2026-12-02; length alone is not a root |
| **Excluded: separate root** | Open `plans/follow-ups.md` entries | WASM boundary, `simd`/`shared` packages, `errors.As` | Real bugs, scheduled through `/bs-plan follow-ups`. The `bench` entry no longer reproduces (`dev-rebuild.js`: gom 24.4 ms, simple 24.1 ms, gate 35 ms) — for the user to drop there |

---

## Verified Gaps & Baseline Audit

All probes on `main` `aa79a93d`, 24-core machine, Node v25.2.0; timings best of 3–7 runs. Probe scripts ran from `.probes/` or a scratch copy of `src/` (deleted afterwards).

### Byte-identity baseline

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Examples | All six examples build deterministically (two runs, identical `sha256sum */app.*`); only `hybrid` emits `app.wasm`/`app.wat` (wasm-opt off by default in `build`), so the examples cover one WASM program | the Done-means loop, run twice into scratch dirs |
| JS bundle sizes | `node test/perf/bundle-size.js` prints per-fixture sizes (JS bundles only) in ~5 s | run |
| WASM corpus | A preload wrapping `WebAssembly.validate` to append each module's sha256 to `$WASM_HASH_OUT` (`NODE_OPTIONS=--import=<abs>/wasm-hash.mjs WASM_HASH_OUT=<file> node test/unit/run.js test/unit/wasm/*.test.js -q`; worker threads inherit it) records 2,828 validations / 1,128 distinct modules, identical across two runs — the byte-identity net for the WASM emitter phases | scratch `wasm-hash.mjs` (`const v = WebAssembly.validate; WebAssembly.validate = (b, ...r) => (appendFileSync(out, sha256(b) + "\n"), v(b, ...r))`) |

### Root `minifier-rope-flatten`, `minifier-regex-per-char` (`src/cli/minifier.js`)

`gofront build` minifies by default (`noMinify = argv.includes("--no-minify")`, `src/cli/cli-core.js:689`). `compressTokens` appends with `out +=` and, for every string/template/regex token, reads `out[out.length - 1]` (`:404`), which flattens the whole rope string built so far.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Stage cost | `compressTokens` 5,923 ms self of 6,890 ms in `minify` (86%) | `node --cpu-prof .probes/min.mjs preact-raw.js` (379 KB unminified `example/preact/src` output, 10 runs) |
| Prototype: parts array + tracked last char | `preact` 353→38 ms, `simple` 90→20, `gom` 91→20, `templ` 93→20 (mangle off; mangle on alike); output byte-identical for all 8 cases | `.probes/min2.mjs` comparing `minify` and the prototype |
| End to end | `build example/preact` 1,210→959 ms (−21%), `build example/simple` 716→656 ms (−8%); `app.js` byte-identical | scratch copy with the prototype minifier |
| Remaining cost after the fix | tokenize 21.0 ms, fold 4.1, mangle 5.6, compress 4.8 (preact) | `__stages` probe on the prototype |
| Per-char regex | `/\s/.test(ch)` (`:299`), `/[a-zA-Z_$]/.test(ch)` and `_isNumberStart` per character; `compressTokens`'s `ws`/`comment` checks are dead (`minify` filters both before folding) | read `:259-340`, `:822-832` |

### Root `testing-signature-copies` (`src/cli/test-runner.js`)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Three copies | `isTestFunc` (`:29`), `isBenchmarkFunc` (`:48`), `isTestMainFunc` (`:66`) repeat the same `*testing.X` / `testing.X` parameter test (12-line normalised clone ×3) | `NORM=1 node .probes/dups.mjs 10` |

### Root `eager-module-graph`

`src/index.js` statically reaches all 115 `src/` modules (88,367 lines, 2.9 MB) for every command; only `src/typechecker/index.js` and `src/backend/js/index.js` are ever imported dynamically, and both are also static. `compileFiles` is synchronous, so the WASM backend can only be deferred with `require(esm)` (unflagged in 20.19.0 / 22.12.0, warning-free in 20.19.0 / 22.13.0; CI runs 25.x, `engines` says `>=20`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Module graph | `src/backend/wasm` 23 modules / 912 KB, `src/backend/js` 10 / 546 KB, all loaded for `--version` | `.probes/graph.mjs src/index.js` (static `import … from` closure) |
| Import cost | `cli-core.js` 92.6 ms; `backend/wasm/index.js` alone 48.7 ms; dev-server + test-runner + vendor + pwa + minifier + asset-manager after `compiler.js`: 13.1 ms exclusive | `.probes/imp.mjs`, `.probes/imp3.mjs` |
| Prototype: WASM backend via `createRequire` | `--version` 115→96 ms, `build example/webgl` 254→233 ms, `build example/simple` 722→704 ms; `app.js` byte-identical | scratch copy: `compiler.js`, `link/wasm.js`, `cli-core.js` call `__req("./backend/wasm/index.js")` on first use |
| No top-level `await` | `require(esm)` throws on TLA; none under `src/` | `grep -rn "^await \|= await" src` at module level → empty |
| `cli-core` needs one WASM symbol | `isGoFrontWasm` (`src/cli/cli-core.js:25,193`) is defined in `encode.js:1337`, which imports nothing | read |
| `require(esm)` warning floor | Node docs history for *Loading ECMAScript modules using require()*: unflagged in v23.0.0/v22.12.0/v20.19.0; "no longer emits an experimental warning by default" only from v23.5.0/v22.13.0/v20.19.0 — on 22.12.x every first WASM build would print an `ExperimentalWarning` | https://nodejs.org/api/modules.html (only 25.2.0 installed locally, not run on 22.12) |
| Observing the lazy load | `test/unit/helpers.js` statically imports `src/backend/wasm/glue.js`, so an in-worker check cannot see whether `compileFiles` loaded the backend. A child `node --import <hook>` with `module.registerHooks({ resolve })` counting `/src/backend/wasm/` URLs reports 0 for a lexer-only script and 47 after `createRequire(import.meta.url)("…/backend/wasm/index.js")` — the hook sees `require(esm)` loads | scratch `hook.mjs` + `lazy.mjs` |
| Async users of the aux modules | `createDevServer` (`handleDev`), `runTests` (`handleTest`/`runTestsRecursive`), `bundleVendor` (`handlePrep`, `handleBuild`), `generatePwa` (`handleBuild`) are all called from `async` functions; `minify` is also called from sync `runSingleShot`/`runDevBuild` and stays static | `src/cli/cli-core.js:340,428,443,940,958,1144,1275,1443` |

### Roots `import-spec-iteration`, `package-alias-detection`, `json-entry-clones`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Hand-written spec loops | `for p … for imp of p.imports … for spec of imp.imports` at `src/compiler.js:537,597,620,645,811,1230`, `src/resolver.js:264`, `src/link/stdlib.js:406,888`, `src/lower/gen-types.js:138,148`, `src/lower/fmt-formatters.js:845,928`, `src/lower/json-codecs.js:1483`, `src/lower/errors-as.js:26`, `src/typechecker/index.js:871`, `src/backend/wasm/index.js:847`; a generator `importSpecs` exists only privately in `src/resolver.js:179` | `grep -rn "imp.imports" src` |
| Sites the first grep missed | `compiler.js:503` (`imp.imports.filter` feeding `resolveAll`, whose only caller it is; `resolver.js:264` iterates those decls), `compiler.js:1473-1474` (`importedNames`, `decl.imports`), `typechecker/index.js:1050-1051`, `link/stdlib.js:807-808` (`implicitImports`). Full list: `grep -rnE "\b(imp\|decl)\??\.imports\b" src` → 23 lines in 9 files (`natives.js:310` and `link/stdlib.js:718` iterate other `imports`, not AST specs) | grep |
| Defensive fallbacks | `?? []` on `p.imports`/`imp.imports` at 7 sites; `backend/wasm/index.js:847` uses `decl.imports ?? [decl]`. Only `parseImport` (`src/parser/index.js:181`) builds `ImportDecl`, always with an `imports` array, and only the parser builds `Program`, so `[decl]` is unreachable | `grep -rnE "imports: \[\|\.imports = \[" src` → parser only |
| Layering | `lower/` (order 3) and `typechecker/` (order 4) cannot import `resolver.js` (support, 1); `parser/` (5) is importable by all of them | `.sentrux/rules.toml` |
| Alias + ref clones | `errorsAliases`/`isAsRef` (`errors-as.js:23,32`), `fmtAliases`/`isFmtRef` (`fmt-formatters.js:842,851`), `jsonAliases`/`isJsonRef` (`json-codecs.js:1480,1491`): same 12 lines ×3 | normalised duplicate scan |
| Control: aliased imports | `import (f "fmt"; j "encoding/json"; e "errors")` program prints `{"x":3} 3 true  1.50|{3}` on `both`, `wasm`, `js` — correct today, the characterization case for the refactor | `.probes/alias.mjs` via `runProgram` |
| JSON entry clones | `entryUnmarshal` (`:1034`) and `entryDecode` (`:1101`) share a 24-line decode body; `entryMarshal`/`entryEncode` share the encode tail | exact duplicate scan `json-codecs.js:1047 ≡ :1120` |

### Root `scattered-import-target-rules`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Four deciders | `resolveImports` checks non-local imports of `wasm`/`both` (`src/compiler.js:532-588`) and local packages (`:687-718`); `bindDeclarationImports` checks `gofront/<web>` (`src/resolver.js:~225`); `importStdlibSpec`→`errJsOnlyImport` checks js-only stdlib (`src/link/stdlib.js:834-866`) | read |
| Copied position/file plumbing | `{ _line, _col, line: line ?? _line, col: col ?? _col ?? 1 }` ×5 (`compiler.js:541,689`, `resolver.js:194,227`, `stdlib.js:619`); save/set/restore of `checker._currentFile/_currentSource` ×5 (`compiler.js:533,693,703`, `resolver.js:229`, `stdlib.js:624`); `errAtImport` (`stdlib.js:622`) already does both but is private | `grep -n "line: line ?? _line\|const saved = \[checker._currentFile"` |
| Function length | `resolveImports` 298 lines, `compileFiles` 268 — the two longest outside the WASM backend | `.probes/fnlen.mjs` |

### Root `verbose-ir-emission` (`src/backend/wasm/`)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Call counts | 3,205 `pushInstruction(` calls on 4,887 lines: emit-exprs 725, emit-maps 635, emit-stmts 605, emit-builtins 536, emit 289, emit-shared 177, stdlib/simd 107, natives 102 (`e.pushInstruction`), index 29 | `grep -c`, `.probes/pi.mjs` |
| Shapes | `{op,index}` 1,241, bare op 792, `{op,value}` 314, `{op,blockType}` 179, `{op,typeIndex,fieldIndex}` 176, `{op,typeIndex}` 154, `{op,funcIndex}` 106, `{op,depth}` 72 | `.probes/pi.mjs` |
| Runs | 2,418 of 3,052 statement calls sit in 552 runs of ≥ 2 consecutive calls (3,675 lines) | `.probes/runs.mjs` |
| Prototype: `this.ops(...)` + builders, Biome-formatted | emit-stmts −536, emit-maps −393, emit-builtins −193, emit-exprs −125, emit −81, simd −57, emit-shared −15 → −1,400 lines before `natives.js` and hand-tidying | `.probes/conv.py` + `npx biome format` on a scratch copy |
| Single control-stack hook | `pushInstruction` (`src/backend/wasm/emit.js:1896`) normalises bare ops and tracks `block`/`loop`/`if`/`try_table`/`end`; `ops` must go through it | read |

### Root `magic-map-field-indices`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Layout only in comments | entry fields `0 key, 1 val, 2 next, 3 order_prev, 4 order_next, 5 active`; map fields `0 buckets, 1 entries, 2 len, 3 cap, 4 count, 5 head, 6 tail, 7 free_head, 8 num_buckets` | `src/backend/wasm/module-emitter.js:794-830` |
| Numeric uses | 75 `fieldIndex: <n>` in `emit-maps.js` (per index: 0×8, 1×13, 2×14, 3×5, 4×10, 5×8, 6×4, 7×7, 8×6); map accesses also in `emit-stmts.js` (9 `mapInfo.*TypeIndex`, `_emitRangeMapForStmt` `:3652`) and `emit-builtins.js` (1) | `grep` |
| Repeated entry load | `map.entries[idx]` (`struct.get` field 1 + `array.get`) repeated at 9 sites (`emit-maps.js:521,572,887,1047,1100,1188,1251,1282,1441`) | normalised duplicate scan |

### Root `cloned-emitter-blocks`

Exact 8-line-window scan: 141 duplicated lines; identifier-normalised 10-line scan: ~1,800 (most in `emit-maps.js`, taken by the map root and the IR builders).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Range value variables | `_emitRangeStringForStmt` and `_emitRangeSeqForStmt` allocate the value var with the same block (`emit-stmts.js:3551 ≈ :3965`, `:3558 ≡ :3972`, `:3683 ≈ :3698 ≈ :3956`) | `diff` of the two ranges; duplicate scans |
| Builtins / expressions | `emit-builtins.js:151 ≈ :188` (17 lines), `:888 ≈ :911` (19); `emit-exprs.js:866 ≈ :950` (index vs slice bounds), `:3619 ≡ :3674` (11), `:2188 ≈ :2211 ≈ :2309`; `emit-shared.js:377 ≡ emit-stmts.js:4042` (12) | duplicate scans |
| Runtime text | `HELPER_U8ENC` (`src/backend/js/runtime.js:15`) and the boundary glue's `${P}u8enc` (`src/backend/wasm/boundary.js:2502`) share the 9-line lone-surrogate loop, but differ in form: the runtime caches one encoder (`var __u8e = __u8e \|\| new TextEncoder(); var __u8enc = __u8enc \|\| function(s) { const e = __u8e; …`), the glue builds `new TextEncoder()` per call in a `function ${P}u8enc(s)` declaration — sharing one definition changes the glue text unless only the loop is shared | read `runtime.js:14-28`, `boundary.js:2500-2514` |

### Root `js-address-scan-rescans`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Rescans | `_scanAddressTaken` runs on every function body (`src/backend/js/index.js:1872,1999`) and descends into function literals (`scanAddressTaken`, `src/lower/boxing.js:40`); `_genFuncLit` scans each literal's body again into a copy of the parent's set (`expressions.js:2682-2684`), so a literal at depth *d* is walked *d*+1 times | 4-deep nested closure: 5 roots, 112 node visits per walk for a ~30-node body |
| Two walks per scan | `_scanAddressTaken` runs `scanAddressTaken` and then a second `Object.keys` visitor for type-parameter and pointer-method boxing | read `:2135-2166`; instrumented copy: `jsNodes` = `jsVisit` (15,478 each for `example/gom`) |

### Root `stray-exports`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Local-only exports | 31 exports used only in their own file and by no test: test-runner 5, json-codecs 4, wasm/prescan 3, typechecker/operators 2, resolver 2, lower/ownership 2, cli/vendor 2, wasm/encode 2, and one each in gen-types, boxing, user-js, lexer, compiler, cli-core, wasm/types, js/index, js/expressions | `.probes/deadexp.mjs` (export name searched in every other `src/`, `test/`, `scripts/` file) |
| Test-only exports | 64 more are used only by tests — legitimate seams, kept | same |
| Existing guard | `scripts/check-layers.js` already walks `src/` and runs in `npm run check`; it has no export rule | read |

---

## Approach

### 1. Architecture & Design Decisions
- **Minifier**: `compressTokens` pushes into an array, keeps `prev` (last emitted token) and `last` (last char) in locals, and joins once; `minify` already strips `ws`/`comment`, so those branches go. `tokenize` uses a 128-entry `Uint8Array` char-class table (space, ident-start, ident-part, digit) with the existing regex kept only for non-ASCII.
- **On-demand modules**: a tiny `loadWasmBackend()` in `src/link/wasm.js` (`createRequire(import.meta.url)` → `require("../backend/wasm/index.js")`, memoised) is the only path to `compileWasmModule`/`optimizeWasm`; `compiler.js` imports it from there. `cli-core.js` imports `isGoFrontWasm` from `src/backend/wasm/encode.js` and `await import()`s dev-server, test-runner, vendor and PWA inside their async handlers. `engines.node` becomes `^20.19.0 || >=22.13.0` (the first releases where `require(esm)` is unflagged and warning-free; 22.12.x would print an `ExperimentalWarning` on the first WASM build). Rejected: making `compileFiles` async (public API and ~9k sync test call sites).
- **Import helpers** in `src/parser/import-specs.js`: `importSpecs(programs)` yields `[program, spec]`; `importAliases(program, path, defaultName)` returns the names a file imports `path` as (`_` skipped); `isPackageMemberRef(node, aliases, members)` is the shared selector test the three lowerings use.
- **Import target rules**: `src/link/import-errors.js` holds `errAtImport` (moved from `link/stdlib.js`) and `IMPORT_TARGET_RULES` — rows keyed by importer target and import kind (`js:` file, typed npm, untyped npm, js-only stdlib, unsupported stdlib, `gofront/shared` in `both`, `gofront/<web>`, local `js` package, local `wasm` package into `both`) giving the message, hint and blocker category. `resolveImports` becomes a short driver over `checkImportTargets`, `bindDtsImports`, `bindLocalPackages`. The local-package rows need `dep.target`, which exists only after `compileDir(dep)` (`compiler.js:664`), so `bindLocalPackages` consults the table per dependency right after compiling it, as today; `checkImportTargets` covers the non-local rows at today's point (after `bindDeclarationImports`, before `.d.ts` binding).
- **IR builders** in `src/backend/wasm/ir.js`: plain functions returning the exact object shapes `encode.js`/`wat.js` read today (`lget(i)` → `{ op: "local.get", index: i }`, …); `FunctionEmitter.ops(...insts)` calls `pushInstruction` per item, so control-stack tracking is unchanged. No new IR fields.
- **Map layout**: `MAP_FIELD` and `ENTRY_FIELD` frozen objects exported next to `getMapType`, which builds its field list from them; `emit-maps.js` gains `_mapField(mapInfo, f)` / `_mapEntryAt(mapInfo, idxLocal)` helpers.
- **Address scan**: `scanAddressTaken` takes an optional per-node hook; `_scanAddressTaken` passes the type-parameter/pointer-method check as the hook (one walk) and records the function-literal bodies it covered in a `WeakSet`; `_genFuncLit` skips a body in that set.
- **Export guard**: `check-layers.js` rule 4 parses `export` declarations under `src/` and import specifiers under `src/`, `test/`, `scripts/`; an export imported by no other file is a finding, with an `EXPORT_ALLOW` map (name → reason) for the CLI entry. Uses also count when reached through `export { … }` re-export lists (`backend/wasm/index.js:55`), `await import("…")` destructuring and `createRequire(…)("…")` member access — after Phase 2 `runTests`, `createDevServer`, `bundleVendor`, `generatePwa` and `compileWasmModule`/`optimizeWasm` reach `src/` only that way (today tests also import all of them, so the 31-export count is unchanged).

### 2. Invariants & Safety Bounds
- Every phase is output-neutral: the example hashes, `--emit-wat` text, bundle sizes and (WASM phases) the WASM corpus hashes are identical on base and head (Done means).
- IR objects keep their exact field sets and order of `pushInstruction` calls; `wasmTypeKey`, the encoder's operand checks and `wat.js` see the same objects.
- Layering: `src/parser/import-specs.js` imports nothing above the parser; `src/link/import-errors.js` stays in the support layer; `npm run check:layers` and Sentrux pass.
- Diagnostics from the import rules keep their exact text, position, blocker category and emission order (the checker reports errors in push order; nothing sorts them).

### 3. Edge Cases & Error Handling
- `require(esm)` of the WASM backend on an old Node fails at the first WASM build, not at startup: `engines` documents the floor and README states it. Node 22.12.x would load it but print an `ExperimentalWarning`, hence the `>=22.13.0` floor.
- A program with a nested function literal outside any function (package-level `var f = func(){…}`) still gets its own scan: only bodies already covered by a parent scan are skipped.
- `importAliases` keeps the default name for an unaliased import and skips `_` as the three helpers do today. They add `.` to the alias set; `importAliases` skips it, which is output-neutral because a dot-imported name is a bare `Ident`, never the `SelectorExpr` the ref test matches.
- `importSpecs` treats a missing `p.imports`/`imp.imports` as empty, as the `?? []` sites do; the `?? [decl]` fallback at `backend/wasm/index.js:847` is unreachable (Verified Gaps) and goes.
- The minifier's regex-context check (`_isRegexContext`) reads the token list, not the output string, so it is unaffected.

---

## Implementation Tasks

### Phase 1: Minifier and test-runner (roots `minifier-rope-flatten`, `minifier-regex-per-char`, `testing-signature-copies`)
- [x] Task 1.1: Assemble minified output in one pass
  - Files: `src/cli/minifier.js`
  - Test: `test/unit/compiler/minifier.test.js` — "minify is linear in string tokens": minifying 20,000 string-heavy statements (`const aN = "sN" + x + "t";`) takes < 8× as long as 5,000 (base: 33.5 ms → 4,520 ms, 135×; at 500 → 2,000 base is only 5× and would not fail); plus byte-identical output on every example's unminified bundle
  - Done when: the test passes; `build example/preact` ≥ 15% faster than base (PR body)
- [x] Task 1.2: Char-class table in the minifier tokenizer
  - Files: `src/cli/minifier.js`
  - Test: `test/unit/compiler/minifier-stdlib.test.js` — tokens of the stdlib JS and of non-ASCII identifiers/whitespace (` `, `ü`) are unchanged
  - Done when: byte-identical example bundles; tokenize on the preact bundle ≥ 30% faster than 21.0 ms (PR body)
- [x] Task 1.3: One `testing.X` parameter rule for test discovery
  - Files: `src/cli/test-runner.js`
  - Test: `test/unit/cli/test-runner.test.js` — `Test*`/`Benchmark*`/`TestMain` with `*testing.T`, `*T` (dot import), value `testing.T`, wrong arity and wrong type are classified as today
  - Done when: the three predicates share one helper; the test passes

### Phase 2: Load the WASM backend and CLI subcommand modules on demand (root `eager-module-graph`)
- [x] Task 2.1: Async-load dev server, test runner, vendor bundler and PWA generator
  - Files: `src/cli/cli-core.js`
  - Test: `test/unit/cli/cli.test.js` — the static import closure of `src/index.js` excludes `src/cli/{dev-server,test-runner,vendor,pwa}.js`; and `isGoFrontWasm` is imported from `src/backend/wasm/encode.js`
  - Done when: the test passes; `gofront dev`, `test`, `prep`, `build` behave as before (existing `test/unit/cli/*.test.js`)
- [x] Task 2.2: Load the WASM backend on first WASM compile
  - Files: `src/link/wasm.js`, `src/compiler.js`, `package.json` (+ the Node line in `README.md:110` and `docs/hybrid-wasm.md:9`)
  - Test: `test/unit/cli/cli.test.js` — the static import closure of `src/index.js` holds no `src/backend/wasm/` module except `encode.js`; in a child `node --import <hook>` process (`spawnSync`; the hook is a `module.registerHooks` resolve hook counting `/src/backend/wasm/` URLs, as in Verified Gaps — the test worker itself has the backend loaded through `helpers.js`), a JS-only `compileFiles` call resolves none, a `wasm` one resolves the backend
  - Done when: the test passes; `--version` ≥ 15 ms and `build example/webgl` ≥ 5% faster than base (PR body); `engines.node` is `^20.19.0 || >=22.13.0` and the README/docs Node minimum says 20.19 / 22.13 (WasmGC still 22+)

### Phase 3: Shared import-spec and package-reference helpers (roots `import-spec-iteration`, `package-alias-detection`, `json-entry-clones`)
- [x] Task 3.1: `importSpecs`/`importAliases` in the parser layer
  - Files: `src/parser/import-specs.js` (new), `src/resolver.js`, `src/compiler.js`
  - Test: `test/unit/compiler/imports.test.js` — `importSpecs` yields every `[program, spec]` in order and tolerates a program without `imports`; `importAliases` returns the alias, the default name, nothing for `_`/`.`
  - Done when: `resolver.js` re-uses the moved generator and `resolveAll` takes specs; every `compiler.js` site (`:503` via `resolveAll`, `:537,597,620,645,811,1230,1474`) uses the helpers; `grep -rnE "\b(imp|decl)\??\.imports\b" src/compiler.js src/resolver.js` prints nothing
- [x] Task 3.2: One-line spec loops in the link, lowering, checker and WASM layers
  - Files: `src/link/stdlib.js` (`:406,808,888`), `src/lower/gen-types.js` (`:138,148`), `src/typechecker/index.js` (`:871,1051`), `src/backend/wasm/index.js` (`:847`, dropping the unreachable `?? [decl]`) — four one-line edits, one commit
  - Test: existing `test/unit/compiler/{imports,embed-manifest}.test.js`, `test/unit/wasm/shared.test.js`, plus a new `imports.test.js` case: a grouped `import ( "embed"; s "strings" )` file with a `//go:embed` directive compiles as today (the `embed` check at `typechecker/index.js:871` reads the second spec of a group)
  - Done when: `grep -rnE "\b(imp|decl)\??\.imports\b" src/link src/lower/gen-types.js src/typechecker src/backend` prints nothing
  - **Deviation:** `src/backend/wasm/index.js` (`addSharedHelperDecls`, `gofront/shared` check) keeps its own spec walk — `test/unit/wasm/encode.test.js` bars the wasm backend from importing `parser/`, stricter than the layer model. The unreachable `?? [decl]` still went. The greps here and in Task 3.3 list that one site.
- [x] Task 3.3: The three alias/ref detectors
  - Files: `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`
  - Test: `test/unit/builtins/json.test.js` — the aliased `f "fmt"`/`j "encoding/json"`/`e "errors"` program prints `{"x":3} 3 true  1.50|{3}` on `both`, `wasm` and `js`
  - Done when: `errorsAliases`, `fmtAliases`, `jsonAliases`, `isAsRef`, `isFmtRef`, `isJsonRef` are gone; `grep -rnE "\b(imp|decl)\??\.imports\b" src` lists only `src/parser/import-specs.js`
- [x] Task 3.4: One decode body and one encode tail for JSON entries
  - Files: `src/lower/json-codecs.js`
  - Test: `test/unit/builtins/json-advanced.test.js` — `json.Unmarshal` and `Decoder.Decode` into a static type, `any` and an invalid target, and `Marshal`/`Encoder.Encode` of static and `any` values, on `both` and `wasm`
  - Done when: generated Go for every entry is byte-identical (examples + bundle sizes)
  - **Deviation:** the planned `json-advanced.test.js` matrix was not added; the byte-identity check stood in. Review re-ran the matrix (Unmarshal/Decode into static, `any`, non-pointer; Marshal/Encode static and `any`) on `js`/`both`/`wasm`: output identical to base.

### Phase 4: One import target rule table (root `scattered-import-target-rules`)
- [x] Task 4.1: Shared `errAtImport`
  - Files: `src/link/import-errors.js` (new), `src/link/stdlib.js`, `src/resolver.js`
  - Test: `test/unit/compiler/targets.test.js` — each import diagnostic names the importing file and the spec's line:col (positions for an import in the second file of a package)
  - Done when: no `const saved = [checker._currentFile` and no `line: line ?? _line` remain in `src/link/stdlib.js` or `src/resolver.js` (the five `compiler.js` copies go in Task 4.2)
- [x] Task 4.2: `IMPORT_TARGET_RULES` for every wasm/both import restriction
  - Files: `src/link/import-errors.js`, `src/compiler.js`, `src/resolver.js`
  - Test: `test/unit/compiler/targets.test.js` — table test, one row per rule (`js:` file, typed npm, untyped npm deferred to use, js-only stdlib, unsupported stdlib, `gofront/shared` in `both`, `gofront/<web>` in `wasm`, local `js` into `wasm`/`both`, local `wasm` into `both`): `assertErrorContains` with today's exact message and blocker
  - Done when: the four deciders consult the table; messages, positions and emission order unchanged; `grep -rn "const saved = \[checker._currentFile\|line: line ?? _line" src` lists only `src/link/import-errors.js`
- [x] Task 4.3: Split `resolveImports`
  - Files: `src/compiler.js`
  - Test: existing `test/unit/compiler/{imports,packages,packages-cross,web-packages}.test.js`
  - Done when: `resolveImports` ≤ 80 lines driving `checkImportTargets`, `bindDtsImports`, `bindLocalPackages`

### Phase 5: IR builders and the core emitters (root `verbose-ir-emission`)
- [x] Task 5.1: `ir.js` builders and `FunctionEmitter.ops`
  - Files: `src/backend/wasm/ir.js` (new), `src/backend/wasm/emit.js`
  - Test: `test/unit/wasm/ir.test.js` (new) — every builder returns the field set `encode.js` checks for its op (encoded through `encodeModule`); `ops("block", lget(0), "end")` leaves the control stack as three `pushInstruction` calls do
  - Done when: the test passes; nothing else changed
- [x] Task 5.2: `emit.js`, `emit-shared.js`, `index.js`
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/emit-shared.js`, `src/backend/wasm/index.js`
  - Test: `test/unit/wasm/golden.test.js`, `test/unit/wasm/wat.test.js` unchanged
  - Done when: byte-identical examples and `--emit-wat`; no consecutive `pushInstruction` statements left in these files
- [x] Task 5.3: WASM natives and the SIMD intrinsics
  - Files: `src/backend/wasm/natives.js`, `src/backend/wasm/stdlib/simd.js`
  - Test: `test/unit/compiler/natives.test.js`, `test/unit/wasm/simd.test.js` unchanged
  - Done when: as Task 5.2 for these files

### Phase 6: IR builders in the statement and expression emitters (root `verbose-ir-emission`)
- [x] Task 6.1: `emit-stmts.js`
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/{golden,range_func,defer_recover}.test.js` unchanged
  - Done when: byte-identical examples and `--emit-wat`; no consecutive `pushInstruction` statements left in the file
- [x] Task 6.2: `emit-exprs.js`
  - Files: `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/{golden,scalars,slices}.test.js` unchanged
  - Done when: as Task 6.1 for this file

### Phase 7: IR builders in the builtin and map emitters (root `verbose-ir-emission`)
- [x] Task 7.1: `emit-builtins.js`
  - Files: `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/wasm/{golden,slices,strings_any}.test.js` unchanged
  - Done when: byte-identical examples and `--emit-wat`; no consecutive `pushInstruction` statements left in the file
- [x] Task 7.2: `emit-maps.js`
  - Files: `src/backend/wasm/emit-maps.js`
  - Test: `test/unit/wasm/{maps,map-keys}.test.js` unchanged
  - Done when: as Task 7.1; `git diff --shortstat aa79a93d -- src/backend/wasm` shows ≥ 1,200 net deleted lines
  - **Not met:** −901 at Phase 7 head; shortfall accepted 2026-12-17. Final branch −1,052 (see Done means).

### Phase 8: Named map layout (root `magic-map-field-indices`)
- [x] Task 8.1: `MAP_FIELD`/`ENTRY_FIELD` from the layout
  - Files: `src/backend/wasm/module-emitter.js`
  - Test: `test/unit/wasm/maps.test.js` — `getMapType` field order equals `MAP_FIELD`/`ENTRY_FIELD` index order
  - Done when: `getMapType` builds both structs from the constants
- [x] Task 8.2: Named fields and entry accessors in `emit-maps.js`
  - Files: `src/backend/wasm/emit-maps.js`
  - Test: `test/unit/wasm/{maps,map-keys}.test.js` (insert, delete, grow/rehash, iteration order, clear) unchanged
  - Done when: no numeric `fieldIndex` on a map or entry struct remains in the file; the 9 `entries[idx]` loads use `_mapEntryAt`; byte-identical output
- [x] Task 8.3: Map accesses outside `emit-maps.js`
  - Files: `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/wasm/range_func.test.js` range-over-map order and `clear(m)` cases unchanged
  - Done when: every `struct.get`/`struct.set` (or its Phase 5–7 builder) whose type is `mapInfo.typeIndex` or `mapInfo.entryTypeIndex` in `emit-stmts.js`/`emit-builtins.js` names its field via `MAP_FIELD`/`ENTRY_FIELD` (base: `_emitRangeMapForStmt` `:3652-3827`, e.g. `fieldIndex: 5` at `:3679`); byte-identical output

### Phase 9: Cloned emitter blocks (root `cloned-emitter-blocks`)
- [x] Task 9.1: Range value variables
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/range_func.test.js` — range over string, array, slice and pointer-to-array with `=`/`:=` and blank value
  - Done when: one helper allocates the value var for `_emitRangeStringForStmt`/`_emitRangeSeqForStmt`; byte-identical output
- [x] Task 9.2: Builtin, expression and shared-buffer clones
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-shared.js`
  - Test: `test/unit/wasm/{slices,shared,traps}.test.js` unchanged
  - Done when: each clone pair/triple in Verified Gaps is one helper; the exact 8-line-window duplicate scan (as in Verified Gaps) reports none of them
- [x] Task 9.3: One `u8enc` runtime text
  - Files: `src/backend/js/runtime.js`, `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js` — string with a lone `\xNN` byte crossing the boundary, and `test/unit/compiler/shared-helpers.test.js` (`vm.Script` validation) unchanged
  - Done when: the lone-surrogate loop text (`const out = [];` … `return Uint8Array.from(out);`) is defined once and spliced into both `HELPER_U8ENC` and the glue's `${P}u8enc`; each keeps its own encoder setup and declaration form (user decision 2026-12-17: share the loop only, output stays byte-identical); `app.js` byte-identical with and without `--no-minify`

### Phase 10: One address-taken scan per function (root `js-address-scan-rescans`)
- [x] Task 10.1: Hooked single walk
  - Files: `src/lower/boxing.js`, `src/backend/js/index.js`
  - Test: `test/unit/compiler/lower.test.js` — `scanAddressTaken` with a hook calls it once per node; boxed sets for type-parameter and pointer-method receivers unchanged
  - Done when: `_scanAddressTaken` makes one walk
- [x] Task 10.2: No rescans of covered function literals
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/language/value-semantics.test.js` — a 4-deep nested closure taking `&x` and a package-level `var f = func(){ p := &y … }` box the same variables; wrapping `CodeGen.prototype._scanAddressTaken` (`src/backend/js/index.js`, exported class) records one call per function/method declaration and none for the nested literals of the 4-deep body (a `Proxy` AST would break the node-identity side tables)
  - Done when: byte-identical JS output for the examples

### Phase 11: Export surface (root `stray-exports`)
- [x] Task 11.1: Unexport the 31 local-only exports
  - Files: `src/cli/test-runner.js`, `src/lower/json-codecs.js`, `src/backend/wasm/prescan.js` (and the 14 other files listed in Verified Gaps, one task commit)
  - Test: `npm run check` (Biome `noUnusedVariables` then flags any that are dead) and the full suite
  - Done when: the export-use scan (as in Verified Gaps) lists no export used only in its own file
- [x] Task 11.2: `check-layers.js` export rule
  - Files: `scripts/check-layers.js`
  - Test: `test/unit/compiler/check-layers.test.js` — a fixture tree with an export no other file imports is reported; one imported by a test, one re-exported through an `export { … }` list, one used via `const { f } = await import("./m.js")` and one via `createRequire(import.meta.url)("./m.js").f` are not; an `EXPORT_ALLOW` entry suppresses it
  - Done when: `node scripts/check-layers.js` passes on the tree and fails on the fixture
  - **Review fix (2026-12-18):** the first rule matched the export name as a word anywhere, so a comment, string or same-named local hid a stray export. It now resolves import specifiers (named, `export { } from`, `export *`, namespace reads + string lookups, destructured `await import`, `import()`/`createRequire` loads read as `.x`), which unexported 7 more: `instanceId`, `renamedStandIn`, `LexError`, `JS_RESERVED` (+ `names.js` re-export), `SimdEmitter` and `typeStr` re-exports.
