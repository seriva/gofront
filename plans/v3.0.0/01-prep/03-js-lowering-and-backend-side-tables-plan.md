# JS Side Tables — Part 3: Lowering, Backend Maps, Freeze CI & Perf Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md). Prerequisite for [01-lowering-analyses-and-synthesis-plan.md](../04-lowering/01-lowering-analyses-and-synthesis-plan.md) (`LowerResult`) and the `lower` parity stage of [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md). Last refactor of `src/` before `01-prep/04`'s *Port freeze*. **Not executable until refined:** v2.3.0 ([07-runtime-speed-size-plan.md](../../v2.3.0/07-runtime-speed-size-plan.md)) is completed at `383e69e2`; refinement is unblocked — split Tasks 1–2 via `/bs-plan` into `≤100 JS LOC/task` (`≤15` tasks per plan, splitting into sequential plans if needed) with exact call-site checklists. **Model tier:** Frontier.  
**Release note:** Internal restructuring of lowering and backend metadata with no change in behaviour or output.  

---

## Goal

Complete the immutable-AST side-table migration in JS:
1. Move all `28` lowering AST writes (`24` read in `src/backend`/`src/link`/`src/compiler.js`, `2` pre-checker/checker-only, `2` lowering-internal) into `src/lower/lower-result.js` (`LowerResult`, extending the 11-field class extracted in `01-prep/01`), recording checker results for lowering-rewritten nodes in `LowerResult` and returning copy-on-write lowered programs instead of mutating frozen input ASTs in place.
2. Move all backend/link/compiler writes onto shared AST nodes (`src/backend/wasm/{index,emit,emit-exprs,variadic}.js`, `src/link/{stdlib,wasm,parse-cache}.js`, `src/compiler.js`, updating `src/link/import-errors.js` to read from the program record) to emitter-/link-owned `Map`s and a program record.
3. Enable `GOFRONT_FREEZE_AST=1` in CI's `test` job (`.github/workflows/ci.yml`), verify the +5% compile-time budget (`test/perf/dev-rebuild.js` and cold `build example/...`), and run `test/perf/growth.js` as a runtime regression sanity check.

**Done means:**
- `src/lower/lower-result.js` defines every downstream-read lowering result (`24`-name mapping table complete), matching `04-lowering/01`'s Go `LowerResult` names.
- `GOFRONT_FREEZE_AST=1 npm test` passes end-to-end (with `01-prep/02`'s temporary `=check` clone removed) and `GOFRONT_FREEZE_AST: "1"` is enabled in `.github/workflows/ci.yml` (`test` job, `Run tests` step).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 stay within +5% of the `01-prep/01` baseline (measured on the same machine via a `bs worktree` checkout of the `01-prep/01` commit, or the dense node-id fallback is applied and within budget), and `node test/perf/growth.js` passes its runtime growth-ratio sanity checks.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All 28 lowering AST writes (`24` backend/link/compiler + `2` checker-only + `2` lowering-internal, incl. v2.3.0 `_ownFlag`/`_ownClear`/`_ownSet` and pre-checker `_written`/`_fieldName`) → `src/lower/lower-result.js` + readers in `src/backend/**`, `src/typechecker/**`, and `src/link/stdlib.js`; copy-on-write `prepareLoweredPrograms` | `boundsMarks` (`_inBounds`), `nilCheckMarks` (`_nonNil`), `deferOwners` (`_deferOwner`, `_ownsYieldDefer`, `_isDeferTarget`), `sliceOwnership` (`_ownFlag`, `_ownClear`, `_ownSet`), `iterState` (`_iterStateName`), `embedData` (`_embedData`), … | |
| **In scope: core** | Backend/link/compiler writes onto shared AST nodes → emitter-/link-owned `Map`s; per-program metadata (`_path`, `_source`, `_declaredTarget`, `_stdlib`, `_fileTarget`, `_generated`, `_fmtKinds`, `_unitKey`, `_localImports`, `_dotImports`, `_embedFiles`, `p.target`, `ast.target`, …) → `ParseCache` entry / program record; `freezeUnit` covers `Info`/`LowerResult` maps | `src/backend/wasm/{index,emit,emit-exprs,variadic}.js`, `src/link/{stdlib,wasm,parse-cache,import-errors,package-cache}.js`, `src/compiler.js` | Required to turn on `GOFRONT_FREEZE_AST=1` globally |
| **In scope: core** | Enable `GOFRONT_FREEZE_AST=1` in CI + +5% perf gate | `.github/workflows/ci.yml`, `test/perf/dev-rebuild.js`, `test/perf/growth.js` | |
| **Excluded: runtime / platform** | Writes onto non-AST objects (`meta._needs`/`_errTagStructs` and `mod._boundaryIfaces` in `boundary.js`, `checker._currentFile`/`_currentSource` in `globals.js` and `import-errors.js`, `checker._unavailableImports` in `link/stdlib.js`, `mod._importsLocked` in `index.js`, `ref._backRef` in `types.js`) and onto private AST clones the backend itself created (WASM `monomorph.js` & `method-expr.js`: `_instanceKey`, `_localInst`, `_forwarder`, `_spread`, `_written`, …) | `src/backend/wasm/{boundary,globals,types,monomorph,method-expr}.js`, `src/link/stdlib.js` | Non-AST objects and private copies are never shared; `07-wasm-backend/01` ports monomorph fields onto Go structs. Documented in a table in `monomorph.js` |
| **Excluded: deferred** | Any behaviour or output change | — | Byte-identical refactor only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Lowering results | `28` distinct non-`this` names written in `src/lower/*.js`: **`24`** read in `src/backend`/`src/link`/`src/compiler.js` (`_boxTypeParam _deferOwner _embedData _fwdIface _genEntry _genericFnType _ifaceBox _ifaceNamedType _ifacePtrFields _ifaceSrc _inBounds _isDeferTarget _iterStateName _jsonStream _multiForward _namedReturns _nonNil _ownClear _ownFlag _ownSet _ownsYieldDefer _type _typeArgs _written`; `_written` is a `??=` write at `src/lower/local-types.js:190` read by `src/typechecker/` and downstream; `_ownFlag`/`_ownClear`/`_ownSet` are new v2.3.0 `07-runtime-speed-size` writes in `src/lower/ownership.js:628,711,715` read by `src/backend/js/{index,expressions,statements}.js`; `src/lower/fmt-formatters.js:1283` also runs `delete ..._boxTypeParam`), **`2`** pre-checker/checker-only (`_fieldName` from `src/lower/local-types.js:260` → `src/typechecker/expressions.js:4001`; `_types` from `src/lower/functions.js:596` → `src/typechecker/statements.js:657`), and **`2`** strictly lowering-internal (`_hasDirectRecover`, `_yieldFuncLit`). `src/backend/js/` (incl. new `dead-decls.js`) and `src/backend/shared/` (incl. new `js-tokens.js`) have `0` non-`this` `._*` writes | Node write-inventory probe across `src/lower/*.js`, `src/backend/js/*.js`, and `src/backend/shared/*.js` on `383e69e2` |
| Lowering rewrites the AST | `src/lower/walk.js:122` `cloneAst` copies nodes the passes rewrite; `prepareLoweredPrograms` (`src/lower/index.js:213-241`) mutates `programs` in place (`lowerBuiltinValues`, `splitForwardedTuples`, `normalizeDefers`, `lowerEmbeds`); `src/lower/{assign-order,captures,functions,globals,range}.js` build synthetic nodes with inline `_*` properties; WASM `monomorph.js:277` clones per instantiation | Read of `src/lower/walk.js:110-135`, `src/lower/index.js:213-241`, `src/backend/wasm/monomorph.js:277-300` |
| Backend shared-AST writes | `29` distinct non-`this` `_` names written in `src/backend/wasm/`; excluding non-AST writes (`boundary.js` `meta` + `mod._boundaryIfaces ??= new Map()` at `:463`, `globals.js` `checker`, `types.js` `ref`, `index.js:1118` `mod._importsLocked`) and private clones (`monomorph.js` incl. `node._written ??= node.name` at `:1454`, `method-expr.js`), shared-AST writes live in `src/backend/wasm/index.js` (`_pkgName`, `_pkgTarget`, `_srcFile`, `_rootFuncDecl`, `_liftedFn`, `_typeIndex`, `_globalFuncIndex`), `emit.js` (`_labelAliases`, `_labelTargets`), `variadic.js` (`_spread`, `_variadic`, `_variadicPacked`), and `emit-exprs.js` (`_type` on folded literals) | Node line-by-line non-`this` `._x =` and `??=` probe across `src/backend/wasm/*.js` |
| Link & compiler program metadata | `src/link/parse-cache.js` (`_declaredTarget`, `_path`, `_source`), `src/link/stdlib.js` (`_checked`, `_ensure`, `_fileTarget`, `_fmtKinds` at `:811`, `_generated`, `_localQualifiers`, `_path`, `_reach`, `_source`, `_stdlib`, `ast.target` at `:815`; plus non-AST `checker._unavailableImports` at `:895`), `src/link/wasm.js` (`_unitKey` at `:106,169` read by `src/typechecker/init-order.js:383,388`, and `delete node._stdName` at `:444,449`), and `src/compiler.js` (`_declaredTarget`, `_dotImports`, `_embedFiles`, `_localImports`, `_path`, `_source`, `p.target` at `:1223`, `ast.target` at `:1646`) mutate `Program`/`VarSpec` AST nodes. `src/link/import-errors.js:18-24` only reads `p._filename`/`p._source` and writes `checker._currentFile`/`_currentSource` | Node non-`this` `._x =` probe across `src/link/*.js` and `src/compiler.js`; read of `src/link/import-errors.js:16-26` |
| CI unit job | `.github/workflows/ci.yml:72-76` `test` job `Run tests` step sets `GOFRONT_REQUIRE_GO: "1"` and runs `npm test && npm run test:e2e`; ready to add `GOFRONT_FREEZE_AST: "1"` | Read of `.github/workflows/ci.yml:70-77` |

---

## Approach

### 1. Architecture & Design Decisions
- **`LowerResult` (`src/lower/lower-result.js`):** extends the 11-field class extracted in `01-prep/01` with the lowered AST plus `Map`s for all `24` downstream-read lowering results (`boundsMarks`, `nilCheckMarks`, `deferOwners`, `sliceOwnership` [`_ownFlag`/`_ownClear`/`_ownSet`], `iterState`, `embedData`, …), matching `04-lowering/01`'s Go `LowerResult` names. Checker results and synthetic-node properties for lowering-rewritten nodes are recorded in `LowerResult`/`Info` (never by writing `_*` onto the node).
- **Copy-on-write lowering & freeze timing:** removing `01-prep/02`'s temporary `=check` clone under `GOFRONT_FREEZE_AST=1` requires `prepareLoweredPrograms` (`src/lower/index.js:213-241`) to return copy-on-write lowered programs rather than mutating frozen input ASTs in place. Freeze in `compileOwnUnit` right after pre-checker local/colliding-name mangling (`mangleLocalTypes`/`mangleCollidingValues` at `src/compiler.js:1230-1242`; `mangleLocalTypes` calls `mangleCollidingTypes` at `:1683`) — or move those 3 renamers to a renaming map if freezing at parse time. Extend `freezeUnit` (`src/link/package-cache.js:146-184`) to freeze `Info`/`LowerResult` maps on cached units.
- **Backend/link/compiler private maps & program record:** WASM emitters hold their own per-compile `Map`s for pass-local metadata on shared nodes (`index.js`, `emit.js`, `variadic.js`, `emit-exprs.js`); `ParseCache` / `compiler.js` / `link/stdlib.js` / `link/wasm.js` carry program and embed metadata (`_path`, `_source`, `_declaredTarget`, `_embedFiles`, `_localImports`, `_dotImports`, `_stdlib`, `_generated`, `_fmtKinds`, `_unitKey`, `target`, …) on a wrapper record rather than mutating the `Program` AST node, and `link/import-errors.js` reads file/source from that record.
- **Perf fallback:** if V8 `Map` lookups exceed +5% on `dev-rebuild.js` or cold `build example/...`, assign a dense integer node id at parse/lowering creation and back `Info`/`LowerResult` with plain arrays.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- After Task 2, no result or metadata is written onto any parsed or lowered AST node (`GOFRONT_FREEZE_AST=1` enforced in CI).
- Once this plan lands, `01-prep/04`'s *Port freeze* begins on `src/`.

---

## Implementation Tasks

Tasks 1–2 are pre-refinement (see **Related**): `07-runtime-speed-size` is merged (`383e69e2`), so split via `/bs-plan` into `≤100 JS LOC/task` (`≤15` tasks per plan, splitting into sequential plans if needed) with exact call-site checklists before executing.

- [ ] Task 1 (split at refinement): move the `24` backend/link/compiler-read lowering names (incl. `_ownFlag`, `_ownClear`, `_ownSet`, `_written`), `2` checker-only names (`_fieldName`, `_types`), and `2` lowering-internal names (`_hasDirectRecover`, `_yieldFuncLit`) to `src/lower/lower-result.js`, switch `prepareLoweredPrograms` to return copy-on-write lowered programs, record checker/synthetic results in `LowerResult`/`Info`, and update all readers
  - Files: `src/lower/lower-result.js`, `src/lower/*.js`, `src/backend/**`, `src/typechecker/**`, `src/link/stdlib.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `LowerResult` mapping table covers all `24` backend/link/compiler-read + `2` checker-only names
  - Done when: lowered ASTs survive emission frozen for helper-routed tests
- [ ] Task 2 (split at refinement): move backend writes onto shared nodes to emitter-owned maps, move link/compiler program & embed metadata (incl. `src/link/stdlib.js:811,815`, `src/link/wasm.js:106,169,444,449`, `src/compiler.js:1223,1646`) to the program record, remove `01-prep/02`'s temporary `=check` clone, extend `freezeUnit` in `src/link/package-cache.js` for `Info`/`LowerResult`, document monomorph/method-expr clone fields in `src/backend/wasm/monomorph.js`, and enable `GOFRONT_FREEZE_AST=1` in CI
  - Files: `src/backend/wasm/{index,emit,emit-exprs,variadic,monomorph}.js`, `src/link/{stdlib,wasm,parse-cache,import-errors,package-cache}.js`, `src/compiler.js`, `.github/workflows/ci.yml`
  - Test: `GOFRONT_FREEZE_AST=1 npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass
  - Done when: `.github/workflows/ci.yml`'s `test` job sets `GOFRONT_FREEZE_AST: "1"` and passes
- [ ] Task 3: Perf gate (+5% budget)
  - Files: `test/perf/dev-rebuild.js`, `test/perf/growth.js` (report vs `01-prep/01` baseline)
  - Test: `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 within +5% of the `01-prep/01` baseline commit (measured on the same machine via a `bs worktree` checkout of the `01-prep/01` commit); `node test/perf/growth.js` passes as a runtime regression sanity check
  - Done when: within budget, or the dense-id fallback is applied and then within budget
