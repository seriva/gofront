# JS Side Tables — Part 3: Lowering, Backend Maps, Freeze CI & Perf Gate — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md). Prerequisite for [01-lowering-analyses-and-synthesis-plan.md](../04-lowering/01-lowering-analyses-and-synthesis-plan.md) (`LowerResult`) and the `lower` parity stage of [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md). Last refactor of `src/` before `01-prep/04`'s *Port freeze*. **Not executable until refined:** after v2.3.0 merges, re-run the inventory grep below and split Phase 1 into Step 4.2-sized tasks with exact call-site checklists (`/bs-plan`). **Model tier:** Frontier.  
**Release note:** Internal restructuring of lowering and backend metadata with no change in behaviour or output.  

---

## Goal

Complete the immutable-AST side-table migration in JS:
1. Move all `21` lowering AST writes (`18` downstream-read, `3` internal) into `src/lower/lower-result.js` (`LowerResult`), recording checker results for lowering-rewritten nodes in `LowerResult` instead of mutating node copies.
2. Move all backend/link writes onto shared AST nodes (`28` backend names + program metadata in `src/link/{stdlib,parse-cache,import-errors}.js`) to emitter-/link-owned `Map`s and a program record.
3. Enable `GOFRONT_FREEZE_AST=1` in CI's unit job and verify the +5% performance budget (`test/perf/dev-rebuild.js` and cold `build example/...`).

**Done means:**
- `src/lower/lower-result.js` defines every downstream-read lowering result (18-name mapping table complete), matching `04-lowering/01`'s Go `LowerResult` names.
- `GOFRONT_FREEZE_AST=1 npm test` passes end-to-end and is enabled in `.github/workflows/ci.yml`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes byte-identically against the `01-prep/01` baseline.
- `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 stay within +5% of the `01-prep/01` baseline (or the dense node-id fallback is applied and within budget).
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All 21 lowering writes (18 downstream-read + 3 internal) → `src/lower/lower-result.js` + readers in `src/backend/**` and `src/link/stdlib.js` | `boundsMarks` (`_inBounds`), `nilCheckMarks` (`_nonNil`), `deferOwners`, `iterState`, `embedData`, … | |
| **In scope: core** | Backend/link writes onto shared nodes → emitter-/link-owned `Map`s; per-program metadata (`_path`, `_source`, `_declaredTarget`, `_currentFile`, …) → `ParseCache` entry / program record | `src/backend/wasm/{index,globals,boundary,emit,variadic}.js`, `src/link/{stdlib,parse-cache,import-errors}.js` | Required to turn on `GOFRONT_FREEZE_AST=1` globally |
| **In scope: core** | Enable `GOFRONT_FREEZE_AST=1` in CI + +5% perf gate | `.github/workflows/ci.yml`, `test/perf/dev-rebuild.js` | |
| **Excluded: runtime / platform** | Writes onto nodes the backend itself created (WASM `monomorph.js` clones: `_instanceKey`, `_localInst`, `_forwarder`, …) | `src/backend/wasm/monomorph.js`, `src/backend/wasm/method-expr.js` | Private copies, never shared; `07-wasm-backend/01` ports them as fields of the Go monomorphiser's own structs. Documented in a table in `monomorph.js` |
| **Excluded: deferred** | Any behaviour or output change | — | Byte-identical refactor only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20). Re-run after v2.3.0 merges.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Lowering results | 21 distinct names written in `src/lower/`; 18 read downstream: `_boxTypeParam _embedData _fwdIface _genEntry _genericFnType _ifaceBox _ifaceNamedType _ifacePtrFields _ifaceSrc _inBounds _isDeferTarget _iterStateName _jsonStream _multiForward _namedReturns _nonNil _type _typeArgs` (`_type`/`_typeArgs`/`_genericFnType`/`_iface*` are re-written checker results on rewritten nodes) | `grep -ohE '\.(_[a-zA-Z]+)\s*=[^=]' src/lower/*.js \| sort -u` (under `bash`) |
| Lowering rewrites the AST | `src/lower/walk.js:122` `cloneAst` copies nodes the passes rewrite; WASM `monomorph.js:277` clones per instantiation | Read of `src/lower/walk.js:110-135`, `src/backend/wasm/monomorph.js:277-300` |
| Backend/link writes | 28 distinct `_` names written by `src/backend/` onto AST nodes, plus `src/link/{stdlib,parse-cache,import-errors}.js` program metadata (`_path _source _declaredTarget _currentFile _currentSource _reach _checked _stdlib _generated …`) | per-file write grep (2026-12-20) |

---

## Approach

### 1. Architecture & Design Decisions
- **`LowerResult` (`src/lower/lower-result.js`):** holds the lowered AST plus `Map`s for the 18 downstream-read lowering results (`boundsMarks`, `nilCheckMarks`, `deferOwners`, `iterState`, `embedData`, …), matching `04-lowering/01`'s Go `LowerResult` names. Checker results for lowering-rewritten nodes are recorded on the new node in `LowerResult` (never by writing `_type` onto the copy).
- **Backend/link private maps & program record:** backend emitters hold their own per-compile `Map`s for any pass-local metadata on shared nodes; `ParseCache` / `compiler.js` carry program metadata on a wrapper record rather than mutating the `Program` AST node.
- **Perf fallback:** if V8 `Map` lookups exceed +5% on `dev-rebuild.js` or cold `build example/...`, assign a dense integer node id at parse/lowering creation and back `Info`/`LowerResult` with plain arrays.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- After Task 2.1, no result is written onto any parsed or lowered AST node (`GOFRONT_FREEZE_AST=1` enforced in CI).
- Once this plan lands, `01-prep/04`'s *Port freeze* begins on `src/`.

---

## Implementation Tasks

Phase 1 is pre-refinement (see **Status**): split into exact call-site tasks after v2.3.0 merges.

### Phase 1: Lowering results → `LowerResult`; lowered AST immutable
- [ ] Task 1.1 (split at refinement): move the 18 downstream-read lowering names and 3 lowering-internal names to `src/lower/lower-result.js`; record checker results for rewritten nodes in `LowerResult` and update all readers
  - Files: `src/lower/lower-result.js`, `src/lower/*.js`, `src/backend/**`, `src/link/stdlib.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `LowerResult` mapping table covers all 18 downstream-read names
  - Done when: lowered ASTs survive emission frozen for helper-routed tests

### Phase 2: Backend/link writes, freeze guard in CI & perf gate
- [ ] Task 2.1: Move backend writes onto shared nodes to emitter-owned maps and link/program metadata to the program record; document monomorph-clone fields in `src/backend/wasm/monomorph.js`
  - Files: `src/backend/wasm/{index,globals,boundary,emit,variadic}.js`, `src/link/{stdlib,parse-cache,import-errors}.js`, `.github/workflows/ci.yml`
  - Test: `GOFRONT_FREEZE_AST=1 npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` pass
  - Done when: CI's unit job sets `GOFRONT_FREEZE_AST=1` and passes
- [ ] Task 2.2: Perf gate (+5% budget)
  - Files: `test/perf/dev-rebuild.js` (report vs recorded `01-prep/01` baseline)
  - Test: `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 within +5% of the `01-prep/01` baseline commit
  - Done when: within budget, or the dense-id fallback is applied and then within budget
