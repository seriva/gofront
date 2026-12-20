# JS Compiler: Checker & Lowering Results in Side Tables — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Added 2026-12-20 from the v3.0.0 plan-set review (user decision 2026-12-20: do the side-table refactor in JS before the port). Runs after v2.3.0 ([05-hardening-plan.md](../v2.3.0/05-hardening-plan.md), [06-hardening-2-plan.md](../v2.3.0/06-hardening-2-plan.md), [07-runtime-speed-size-plan.md](../v2.3.0/07-runtime-speed-size-plan.md)) and may run in parallel with [02-go-foundation-and-harness-plan.md](02-go-foundation-and-harness-plan.md) (no shared files except `test/unit/helpers.js`, see *Invariants*). Prerequisite for [05-checker-constants-scopes-and-operators-plan.md](05-checker-constants-scopes-and-operators-plan.md) (its `Info` contract mirrors this plan's `src/typechecker/info.js`), [07-lowering-analyses-and-synthesis-plan.md](07-lowering-analyses-and-synthesis-plan.md) (`LowerResult`), and the side-table parity stages of Plans 06 and 08. Last refactor of `src/` before the Plan 02 *Port freeze*. **Not executable until refined:** after v2.3.0 merges, re-run the inventory commands below and split each phase into Step 4.2-sized tasks with exact call-site checklists (`/bs-plan`).  
**Release note:** Internal restructuring of the compiler with no change in behaviour or output.  

---

## Goal

The JS checker and lowering passes record their results by writing `_`-prefixed properties onto AST nodes (`node._type`, `node._const`, `node._inBounds`, …), and the backends read them back. The Go port (Plans 03–14) keeps the AST immutable and stores the same results in side tables (`checker.Info`, `lower.LowerResult`). Porting the code and changing that data model in the same step would make every Plan 05–14 task a redesign, and lowering results could not be compared between the two compilers until codegen output differed (Plan 10/14).

This plan moves the JS compiler to the Go data model first: the checker writes an `Info` object, lowering writes a `LowerResult`, the backends read both through named accessors, and parsed and lowered ASTs are never written after they are built. Output stays byte-identical. Afterwards each Go plan ports code that already has Go's shape, and the harness can diff `Info`/`LowerResult` directly (Plan 02 `GOFRONT_PARITY_STAGE`).

**Done means:**
- `src/typechecker/info.js` and `src/lower/lower-result.js` define every downstream-read checker and lowering result (inventory below), each with a documented accessor; no file under `src/` writes a checker/lowering result onto an AST node.
- `GOFRONT_FREEZE_AST=1 npm test` passes: parsed ASTs are deep-frozen before checking and lowered ASTs before emission, so any remaining write throws (`TypeError` in strict-mode ESM). CI runs the unit suite with `GOFRONT_FREEZE_AST=1`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes against the snapshot recorded on the pre-refactor commit: every helper-routed compile in the unit suite and every `example/` build produces byte-identical JS, WASM, WAT and source maps.
- `compileFiles`/`compileDir` accept `{ keepSideTables: true }` and return each package's `Info`/`LowerResult`; `test/unit/side-tables-json.js` serializes them in the parity format pinned below (deterministic, `-count`-stable).
- `node test/perf/dev-rebuild.js` and the cold `build example/...` timing stay within +5% of the pre-refactor baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | One mechanism: checker and lowering results live in per-compile side tables keyed by AST node, read through accessors; ASTs are immutable after parse (checker input) and after lowering (backend input) | `src/typechecker/info.js`, `src/lower/lower-result.js`, every `._x =` result write in `src/typechecker/`, `src/lower/`, and every downstream read in `src/lower/`, `src/backend/`, `src/link/`, `src/compiler.js` | |
| **In scope: core** | Checker-internal annotations (written and read only inside `src/typechecker/`) move to checker-private `Map`s | the 73 of 152 checker-written names that no other stage reads | Same immutability rule; otherwise the freeze guard cannot be enabled |
| **In scope: core** | Backend/link writes onto nodes they did not create move to emitter- or link-owned `Map`s; per-program metadata (`_path`, `_source`, `_declaredTarget`, `_currentFile`, …) moves to the `ParseCache` entry / a program record | `src/backend/wasm/{index,globals,boundary,emit,variadic}.js`, `src/link/{stdlib,parse-cache,import-errors}.js` | |
| **In scope: core** | Test-harness support: freeze guard, output snapshot, side-table serializer | `test/unit/helpers.js`, `test/unit/side-tables-json.js` | |
| **Excluded: runtime / platform** | Parser position keys `_line`/`_col` | `src/parser/*.js` | Positions, not results; the Go AST carries them as `token.Pos` (Plan 03) |
| **Excluded: runtime / platform** | Properties on type objects (`internal/types` in Go), not AST nodes | `_fieldOwner` (`types.js`), `.d.ts` package fields (`_bases`, `_ns`, `_pkg`, `_valueType`, `_dictionary`) | Types are not cached ASTs; Plan 03/05 port them as `internal/types` fields |
| **Excluded: runtime / platform** | Writes onto nodes the backend itself created (WASM `monomorph.js` clones: `_instanceKey`, `_localInst`, `_forwarder`, …) | `src/backend/wasm/monomorph.js`, `method-expr.js` | Private copies, never shared; Plan 11 ports them as fields of the Go monomorphiser's own structs. Listed in a table in `monomorph.js` |
| **Excluded: deferred** | Any behaviour or output change, new optimisation, or renaming beyond the accessor layer | — | Byte-identical refactor only; a found bug is logged in `plans/follow-ups.md` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20). Counts are greps and must be re-run after v2.3.0 merges (commands in the Evidence column).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker results | 152 distinct `._x =` names written in `src/typechecker/`; 79 are read in `src/lower`, `src/backend`, `src/link`, `src/compiler.js` (list in Plan 05 *Info contract* row) | `grep -ohE '\.(_[a-zA-Z]+)\s*=[^=]' src/typechecker/*.js \| sort -u`, then `grep -rqE "\.$a\b" src/lower src/backend src/link src/compiler.js` per name (Plan 05 audit) |
| Lowering results | 21 distinct names written in `src/lower/`; 18 read downstream: `_boxTypeParam _embedData _fwdIface _genEntry _genericFnType _ifaceBox _ifaceNamedType _ifacePtrFields _ifaceSrc _inBounds _isDeferTarget _iterStateName _jsonStream _multiForward _namedReturns _nonNil _type _typeArgs` (`_type`/`_typeArgs`/`_genericFnType`/`_iface*` are re-written checker results on rewritten nodes) | same grep over `src/lower/*.js` (run under `bash`: zsh does not word-split the loop variable) |
| Read volume | ~1,300 `x._name` read sites in `src/backend/` (`._type` alone ~250) | `grep -rhoE '\b[a-zA-Z]+\??\._[a-zA-Z][a-zA-Z0-9]*' src/backend \| grep -v '^this' \| wc -l` (approximate: includes some emitter-state fields) |
| Lowering rewrites the AST | Lowering is a rewrite, not only annotation: `src/lower/walk.js:122` `cloneAst` copies the nodes the passes rewrite; WASM `monomorph.js:277` clones per instantiation; `typechecker/clone-ast.js` drops every `_` key except `_line`/`_col` when copying struct type nodes | Read of `src/lower/walk.js:110-135`, `src/backend/wasm/monomorph.js:277-300`, `src/typechecker/clone-ast.js` |
| Backend/link writes | 28 distinct `_` names written by `src/backend/` onto AST nodes, plus `src/link/{stdlib,parse-cache,import-errors}.js` program metadata (`_path _source _declaredTarget _currentFile _currentSource _reach _checked _stdlib _generated …`) | per-file write grep in this plan's review notes (2026-12-20) |
| No output gate exists | No script records or compares compiler output across a refactor; v2.3.0 plans checked byte-identity by hand per example | `ls scripts/`; `grep -l byte-identical scripts test/perf` |

---

## Approach

### 1. Architecture & Design Decisions
- **`Info` (`src/typechecker/info.js`):** one class per checked package holding `Map`s keyed by AST node, one per result family, mirroring Plan 05's Go `Info` field-for-field: `types` (`TypeAndValue`: `type`, constant `value`, `mode`, replacing `_type`, `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_isTypeRef`, `_isTypeConversion`, …), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, and further maps as the inventory requires. A doc-comment table maps every one of the 79 downstream-read names to its accessor. Reads go through accessors (`info.typeOf(node)`, `info.constOf(node)`, …), never through the maps directly, so a Go port is a 1:1 rename.
- **`LowerResult` (`src/lower/lower-result.js`):** the lowered AST plus `Map`s for the 18 downstream-read lowering results (`boundsMarks` for `_inBounds`, `nilCheckMarks` for `_nonNil`, `deferOwners`, `iterState`, `embedData`, …), matching Plan 07's Go `LowerResult` names. Results the checker computed for a node that lowering rewrote are recorded on the new node in `LowerResult` (not by writing `_type` onto the copy).
- **`Map`, not `WeakMap`:** tables are per compile and dropped with it; V8 `Map` lookups are cheaper than `WeakMap`. If the +5% perf gate fails, the fallback is a dense node id assigned by the parser/lowering at node creation with array-backed tables (decide in the last phase from measurements).
- **Freeze guard (`GOFRONT_FREEZE_AST=1`, test-only):** `compiler.js` deep-freezes each parsed program before checking and each lowered program before emission when the variable is set. Non-enumerable templ keys and token instances are frozen too. Off by default (cost), on in CI's unit job.
- **Output snapshot (`GOFRONT_OUTPUT_SNAPSHOT=record|verify`):** `test/unit/helpers.js` hashes (SHA-256) the JS, WASM, WAT and source map of every helper-routed compile, keyed by `testFile` + `testName` + call ordinal, into `node_modules/.cache/gofront/output-snapshot.json`; `verify` fails the test on any hash change. `scripts/build-examples.js` does the same for `example/` builds. Record once on the pre-refactor commit; every phase verifies.
- **Parity serialization (`test/unit/side-tables-json.js`):** walks the AST (parsed for `Info`, lowered for `LowerResult`) in pre-order and keys each entry by `<file>#<preorder ordinal>:<node kind>`, so nodes created by lowering (which may share positions) still get stable keys. Types print with `typeStr`, constants with their exact text. Plans 06 and 08 produce the same JSON from Go.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- After the last phase, no result is written onto a parsed or lowered AST node (`GOFRONT_FREEZE_AST=1` in CI).
- Accessor names are the Go names (camelCase of Plan 05/07 fields), so the port does not rename.
- `test/unit/helpers.js` is also edited by Plan 02 Phase 4; whichever lands second rebases onto the other (different functions: snapshot hooks vs mode dispatch).

### 3. Edge Cases & Error Handling
- Cached ASTs (`ParseCache`, `PackageCache`) are reused across builds: `Info` for an unchanged package is cached with it; a freeze guard violation on a cached AST points at a result that leaked across builds.
- Generic instantiation: per-instance results live in `Info.instances` keyed by (node, instance key), not on cloned nodes.
- `clone-ast.js`'s `_`-key filtering becomes unnecessary once no results sit on nodes; it is simplified in the last phase.

---

## Implementation Tasks

Phases are pre-refinement (see **Status**): each must be split into Step 4.2-sized tasks with exact call-site lists after v2.3.0 merges.

### Phase 1: Infrastructure — output snapshot, freeze guard, empty side tables, serializer
- [ ] Task 1.1: Add `GOFRONT_OUTPUT_SNAPSHOT=record|verify` to `test/unit/helpers.js` and `scripts/build-examples.js`; record the baseline
  - Files: `test/unit/helpers.js`, `scripts/build-examples.js`
  - Test: `test/unit/compiler/output-snapshot.test.js` (a changed byte fails `verify` naming the test and artifact; unchanged passes)
  - Done when: `GOFRONT_OUTPUT_SNAPSHOT=record npm test` then `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes
- [ ] Task 1.2: Add `GOFRONT_FREEZE_AST` (off by default) and the `Info`/`LowerResult` classes with no fields yet, threaded through `compiler.js` to the backends
  - Files: `src/compiler.js`, `src/typechecker/info.js`, `src/lower/lower-result.js`
  - Test: `test/unit/compiler/freeze-ast.test.js` (a write onto a frozen parsed node throws under the flag; the flag off adds no freezing)
  - Done when: `npm test` passes and snapshot verifies
- [ ] Task 1.3: Add `keepSideTables` and `test/unit/side-tables-json.js`
  - Files: `src/compiler.js`, `test/unit/side-tables-json.js`
  - Test: serializer is stable across 5 runs and keys rewritten nodes uniquely
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` passes

### Phase 2: Checker type and constant results → `Info.types`
- [ ] Task 2.x (split at refinement): move `_type`, `_types`, `_typeArgs`, `_const` family (`_const _cconst _intConst _floatConst _constInt _constLen _c64Const _f32Const`), `_coreType`, `_is64Bit`, `_isTypeRef`, `_isTypeConversion` writes to `Info`, and every read in `src/lower`, `src/backend`, `src/link` to accessors
  - Files: `src/typechecker/*.js`, readers found by grep
  - Test: snapshot verify; `info.test.js` checks each moved name has an accessor and no `._name =` write remains
  - Done when: the grep for each moved name finds no AST write and snapshot verifies

### Phase 3: Remaining downstream-read checker results → `Info`
- [ ] Task 3.x (split at refinement): the other 79-list names (resolution: `_decl _declNode _resolvedName _importedVar _isNamespace _stdName _pkgName _namesDeclType _namesTypeParam …`; call shape: `_isMethodValue _isMethodExpr _multiForward _fwdArgs _builtinName _commaOk _commaOkMap …`; interface boxing: `_ifaceBox _ifaceSrc _ifaceNamedType _ifacePtrFields _ifaceKey* …`)
  - Files: `src/typechecker/*.js`, readers
  - Test: snapshot verify; `info.test.js` mapping table complete for all 79
  - Done when: no downstream-read name is written onto an AST node

### Phase 4: Checker-internal annotations → checker-private maps
- [ ] Task 4.x (split at refinement): the 73 names written and read only inside `src/typechecker/`, plus `clone-ast.js` simplification
  - Files: `src/typechecker/*.js`
  - Test: `GOFRONT_FREEZE_AST=1 node test/unit/run.js types/ language/` passes for the checker stage
  - Done when: parsed ASTs survive checking frozen

### Phase 5: Lowering results → `LowerResult`; lowered AST immutable
- [ ] Task 5.x (split at refinement): the 18 downstream-read lowering names and the 3 lowering-internal ones; checker results for rewritten nodes recorded in `LowerResult`
  - Files: `src/lower/*.js`, `src/backend/**`, `src/link/stdlib.js`
  - Test: snapshot verify; `lower-result.test.js` mapping table complete
  - Done when: lowered ASTs survive emission frozen for helper-routed tests

### Phase 6: Backend/link writes, freeze guard in CI, perf gate
- [ ] Task 6.1: Move backend writes onto shared nodes to emitter-owned maps and link/program metadata to the program record; document monomorph-clone fields in `monomorph.js`
  - Files: `src/backend/wasm/{index,globals,boundary,emit,variadic}.js`, `src/link/{stdlib,parse-cache,import-errors}.js`
  - Test: `GOFRONT_FREEZE_AST=1 npm test` passes
  - Done when: CI's unit job sets `GOFRONT_FREEZE_AST=1`
- [ ] Task 6.2: Perf gate
  - Files: `test/perf/dev-rebuild.js` (report vs recorded baseline)
  - Test: `node test/perf/dev-rebuild.js` and cold `build example/...` median of 5 within +5% of the Task 1.1 commit
  - Done when: within budget, or the dense-id fallback is applied and then within budget
