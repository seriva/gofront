# JS Side Tables — Part 3: Lowering, Backend Maps, Freeze CI & Perf Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md). Prerequisite for [01-lowering-analyses-and-synthesis-plan.md](../04-lowering/01-lowering-analyses-and-synthesis-plan.md) (`LowerResult`) and the `lower` parity stage of [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md). Last refactor of `src/` before `01-prep/04`'s *Port freeze*. **Not executable until refined:** after v2.3.0 ([07-runtime-speed-size-plan.md](../../v2.3.0/07-runtime-speed-size-plan.md)) merges, re-run the inventory probe below and split Tasks 1–2 into Step 4.2-sized tasks with exact call-site checklists (`/bs-plan`). **Model tier:** Frontier.  
**Release note:** Internal restructuring of lowering and backend metadata with no change in behaviour or output.  

---

## Goal

Complete the immutable-AST side-table migration in JS:
1. Move all `23` lowering AST writes (`20` downstream-read, `3` internal) into `src/lower/lower-result.js` (`LowerResult`, extending the 11-field class extracted in `01-prep/01`), recording checker results for lowering-rewritten nodes in `LowerResult` instead of mutating node copies.
2. Move all backend/link/compiler writes onto shared AST nodes (`src/backend/wasm/{index,emit,emit-exprs,variadic}.js`, `src/link/{stdlib,parse-cache}.js`, `src/compiler.js`, updating `src/link/import-errors.js` to read from the program record) to emitter-/link-owned `Map`s and a program record.
3. Enable `GOFRONT_FREEZE_AST=1` in CI's `test` job (`.github/workflows/ci.yml`) and verify the +5% performance budget (`test/perf/dev-rebuild.js` and cold `build example/...`).

**Done means:**
- `src/lower/lower-result.js` defines every downstream-read lowering result (20-name mapping table complete), matching `04-lowering/01`'s Go `LowerResult` names.
- `GOFRONT_FREEZE_AST=1 npm test` passes end-to-end (with `01-prep/02`'s temporary `=check` clone removed) and `GOFRONT_FREEZE_AST: "1"` is enabled in `.github/workflows/ci.yml` (`test` job, `Run tests` step).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 stay within +5% of the `01-prep/01` baseline (measured on the same machine via a `bs worktree` checkout of the `01-prep/01` commit, or the dense node-id fallback is applied and within budget).
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All 23 lowering AST writes (20 downstream-read + 3 internal) → `src/lower/lower-result.js` + readers in `src/backend/**` and `src/link/stdlib.js` | `boundsMarks` (`_inBounds`), `nilCheckMarks` (`_nonNil`), `deferOwners` (`_deferOwner`, `_ownsYieldDefer`, `_isDeferTarget`), `iterState` (`_iterStateName`), `embedData` (`_embedData`), … | |
| **In scope: core** | Backend/link/compiler writes onto shared AST nodes → emitter-/link-owned `Map`s; per-program metadata (`_path`, `_source`, `_declaredTarget`, `_stdlib`, `_fileTarget`, `_generated`, `_localImports`, `_dotImports`, `_embedFiles`, `p.target`, …) → `ParseCache` entry / program record | `src/backend/wasm/{index,emit,emit-exprs,variadic}.js`, `src/link/{stdlib,parse-cache,import-errors}.js`, `src/compiler.js` | Required to turn on `GOFRONT_FREEZE_AST=1` globally |
| **In scope: core** | Enable `GOFRONT_FREEZE_AST=1` in CI + +5% perf gate | `.github/workflows/ci.yml`, `test/perf/dev-rebuild.js` | |
| **Excluded: runtime / platform** | Writes onto non-AST objects (`meta._needs`/`_errTagStructs` in `boundary.js`, `checker._currentFile`/`_currentSource` in `globals.js` and `import-errors.js`, `mod._importsLocked` in `index.js`, `ref._backRef` in `types.js`) and onto private AST clones the backend itself created (WASM `monomorph.js` & `method-expr.js`: `_instanceKey`, `_localInst`, `_forwarder`, `_spread`, …) | `src/backend/wasm/{boundary,globals,types,monomorph,method-expr}.js` | Non-AST objects and private copies are never shared; `07-wasm-backend/01` ports monomorph fields onto Go structs. Documented in a table in `monomorph.js` |
| **Excluded: deferred** | Any behaviour or output change | — | Byte-identical refactor only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-24; audited 2026-12-25 after v2.3.0 `05-hardening` and `06-hardening-2` merged). Re-run after v2.3.0 `07-runtime-speed-size` merges.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Lowering results | `23` distinct non-`this` names written in `src/lower/*.js`; `20` read downstream: `_boxTypeParam _deferOwner _embedData _fwdIface _genEntry _genericFnType _ifaceBox _ifaceNamedType _ifacePtrFields _ifaceSrc _inBounds _isDeferTarget _iterStateName _jsonStream _multiForward _namedReturns _nonNil _ownsYieldDefer _type _typeArgs` (v2.3.0 `06-hardening-2` added `_deferOwner` and `_ownsYieldDefer`; `_type`/`_typeArgs`/`_genericFnType`/`_iface*` are re-written checker results on rewritten nodes); `3` internal: `_hasDirectRecover _types _yieldFuncLit` | Node write-inventory probe across `src/lower/*.js` |
| Lowering rewrites the AST | `src/lower/walk.js:122` `cloneAst` copies nodes the passes rewrite; WASM `monomorph.js:277` clones per instantiation | Read of `src/lower/walk.js:110-135`, `src/backend/wasm/monomorph.js:277-300` |
| Backend shared-AST writes | `27` distinct non-`this` `_` names written in `src/backend/wasm/`; excluding non-AST writes (`boundary.js` `meta`, `globals.js` `checker`, `types.js` `ref`, `index.js:1118` `mod._importsLocked`) and private clones (`monomorph.js`, `method-expr.js`), shared-AST writes live in `src/backend/wasm/index.js` (`_pkgName`, `_pkgTarget`, `_srcFile`, `_rootFuncDecl`, `_liftedFn`, `_typeIndex`, `_globalFuncIndex`), `emit.js` (`_labelAliases`, `_labelTargets`), `variadic.js` (`_spread`, `_variadic`, `_variadicPacked`), and `emit-exprs.js` (`_type` on folded literals) | Node line-by-line non-`this` `._x =` probe across `src/backend/wasm/*.js` |
| Link & compiler program metadata | `src/link/parse-cache.js` (`_declaredTarget`, `_path`, `_source`), `src/link/stdlib.js` (`_checked`, `_ensure`, `_fileTarget`, `_generated`, `_localQualifiers`, `_path`, `_reach`, `_source`, `_stdlib`), and `src/compiler.js` (`_declaredTarget`, `_dotImports`, `_embedFiles`, `_localImports`, `_path`, `_source`, plus `p.target` at `:1230`) mutate `Program`/`VarSpec` AST nodes. `src/link/import-errors.js:18-24` only reads `p._filename`/`p._source` and writes `checker._currentFile`/`_currentSource` (on `checker`, not AST nodes) | Node non-`this` `._x =` probe across `src/link/*.js` and `src/compiler.js`; read of `src/link/import-errors.js:16-26` |
| CI unit job | `.github/workflows/ci.yml:72-76` `test` job `Run tests` step sets `GOFRONT_REQUIRE_GO: "1"` and runs `npm test && npm run test:e2e`; ready to add `GOFRONT_FREEZE_AST: "1"` | Read of `.github/workflows/ci.yml:70-77` |

---

## Approach

### 1. Architecture & Design Decisions
- **`LowerResult` (`src/lower/lower-result.js`):** extends the 11-field class extracted in `01-prep/01` with the lowered AST plus `Map`s for the 20 downstream-read lowering results (`boundsMarks`, `nilCheckMarks`, `deferOwners`, `iterState`, `embedData`, …), matching `04-lowering/01`'s Go `LowerResult` names. Checker results for lowering-rewritten nodes are recorded on the new node in `LowerResult` (never by writing `_type` onto the copy).
- **Backend/link/compiler private maps & program record:** WASM emitters hold their own per-compile `Map`s for pass-local metadata on shared nodes (`index.js`, `emit.js`, `variadic.js`, `emit-exprs.js`); `ParseCache` / `compiler.js` / `link/stdlib.js` carry program and embed metadata (`_path`, `_source`, `_declaredTarget`, `_embedFiles`, `_localImports`, `_dotImports`, `_stdlib`, `_generated`, `target`, …) on a wrapper record rather than mutating the `Program` AST node, and `link/import-errors.js` reads file/source from that record.
- **Perf fallback:** if V8 `Map` lookups exceed +5% on `dev-rebuild.js` or cold `build example/...`, assign a dense integer node id at parse/lowering creation and back `Info`/`LowerResult` with plain arrays.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- After Task 2, no result or metadata is written onto any parsed or lowered AST node (`GOFRONT_FREEZE_AST=1` enforced in CI).
- Once this plan lands, `01-prep/04`'s *Port freeze* begins on `src/`.

---

## Implementation Tasks

Tasks 1–2 are pre-refinement (see **Related**): re-run the inventory probes after v2.3.0 `07-runtime-speed-size` merges and split into Step 4.2-sized tasks with exact call-site checklists.

- [ ] Task 1 (split at refinement): move the 20 downstream-read lowering names and 3 lowering-internal names to `src/lower/lower-result.js`; record checker results for rewritten nodes in `LowerResult` and update all readers
  - Files: `src/lower/lower-result.js`, `src/lower/*.js`, `src/backend/**`, `src/link/stdlib.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `LowerResult` mapping table covers all 20 downstream-read names
  - Done when: lowered ASTs survive emission frozen for helper-routed tests
- [ ] Task 2 (split at refinement): move backend writes onto shared nodes to emitter-owned maps, move link/compiler program & embed metadata to the program record, remove `01-prep/02`'s temporary `=check` clone, document monomorph/method-expr clone fields in `src/backend/wasm/monomorph.js`, and enable `GOFRONT_FREEZE_AST=1` in CI
  - Files: `src/backend/wasm/{index,emit,emit-exprs,variadic,monomorph}.js`, `src/link/{stdlib,parse-cache,import-errors}.js`, `src/compiler.js`, `.github/workflows/ci.yml`
  - Test: `GOFRONT_FREEZE_AST=1 npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass
  - Done when: `.github/workflows/ci.yml`'s `test` job sets `GOFRONT_FREEZE_AST: "1"` and passes
- [ ] Task 3: Perf gate (+5% budget)
  - Files: `test/perf/dev-rebuild.js` (report vs `01-prep/01` baseline)
  - Test: `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 within +5% of the `01-prep/01` baseline commit (measured on the same machine via a `bs worktree` checkout of the `01-prep/01` commit)
  - Done when: within budget, or the dense-id fallback is applied and then within budget
