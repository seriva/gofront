# JS Side Tables — Part 2: Checker Results into `Info` — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md). Prerequisite for [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md), [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md) (its Go `Info` contract mirrors `src/typechecker/info.js`), and the `check` parity stage of [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). **Not executable until refined:** after v2.3.0 ([07-runtime-speed-size-plan.md](../../v2.3.0/07-runtime-speed-size-plan.md)) merges, re-run the non-`this` inventory probe below and split each task below into Step 4.2-sized tasks (≤15 tasks total, or split into 2 sequential checker-side-table plans if needed) with exact call-site checklists (`/bs-plan`). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move every checker AST annotation (`99` non-`this` `._x =` names in `src/typechecker/`: `80` read downstream, `19` checker-internal — excluding `62` `this._x` `TypeChecker` instance fields and type-object properties) off parsed AST nodes into `src/typechecker/info.js` (`Info`) and checker-private `Map`s, updating every downstream reader in `src/lower/`, `src/backend/`, `src/link/`, and `src/compiler.js` to use `Info` accessors. Output stays byte-identical (`GOFRONT_OUTPUT_SNAPSHOT=verify`), and parsed ASTs survive the checker stage deep-frozen (`GOFRONT_FREEZE_AST=check`, since lowering still mutates ASTs in place until `01-prep/03`).

**Done means:**
- `src/typechecker/info.js` defines every downstream-read checker AST result (doc-comment mapping table complete), each accessed via Go-shaped camelCase accessors (`info.typeOf(node)`, `info.constOf(node)`, …).
- Zero `._x =` result writes remain onto parsed AST nodes anywhere in `src/typechecker/`.
- `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` passes (parsed ASTs survive `checker.checkAll` deep-frozen; lowering runs on a mutable clone under `=check` until `01-prep/03` enables full-pipeline `GOFRONT_FREEZE_AST=1`).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All downstream-read checker AST annotations (`80` non-`this` names on `e675f845`, minus type-object fields) → `src/typechecker/info.js` (`Info`) + readers in `src/lower/`, `src/backend/`, `src/link/`, `src/compiler.js` | `types` (`TypeAndValue`), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, … | |
| **In scope: core** | All checker-internal AST annotations (`19` non-`this` names on `e675f845`, minus type-object fields) → checker-private `Map`s + `src/typechecker/clone-ast.js` simplification + `GOFRONT_FREEZE_AST=check` checker-only freeze mode in `src/compiler.js` | names written and read only on AST nodes inside `src/typechecker/` | Required so parsed ASTs survive checking frozen before `01-prep/03` migrates lowering |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`, `62` names) and parser position keys `_line`/`_col` | `this._currentFile`, `this._loopDepth`, `this._labels`, …; `src/parser/*.js` | Instance fields are live checker state (not AST writes); Go carries `token.Pos` (`02-frontend/01`) |
| **Excluded: runtime / platform** | Properties on type objects (`internal/types` in Go), not AST nodes | `_fieldOwner` (`types.js`), `.d.ts` package fields (`_bases`, `_ns`, `_pkg`, `_valueType`, `_dictionary`) | Types are not cached ASTs; `02-frontend/02` and `03-checker/01` port them as `internal/types` fields |
| **Excluded: deferred** | Lowering `LowerResult`, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md) | Keeps checker refactor decoupled from lowering/backend refactor |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-24; audited 2026-12-25 after v2.3.0 `05-hardening` and `06-hardening-2` merged). Re-run after v2.3.0 `07-runtime-speed-size` merges.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker AST writes vs `this._x` | `161` raw distinct `._x =` names in `src/typechecker/*.js` (`84` downstream, `77` internal), of which `62` are `this._x` `TypeChecker` instance fields (`_currentFile`, `_loopDepth`, `_labels`, `_reportedAt`, …) and only `99` are non-`this` writes (`80` read in `src/lower`, `src/backend`, `src/link`, `src/compiler.js`; `19` checker-internal, incl. some type-object fields excluded above). The earlier `152` (`79`/`73`) count included `this._x` instance fields | Node write-inventory probe across `src/typechecker/*.js` (excluding `src/typechecker/stdlib/`) separating `this._x =` from non-`this` `._x =` |
| Read volume | `1,377` non-`this` `x._name` read sites in `src/backend/` (`._type` alone `572` sites) | `grep -rhoE '\b[a-zA-Z]+\??\._[a-zA-Z][a-zA-Z0-9]*' src/backend \| grep -v '^this' \| wc -l` (`1377`); `._type` (`572`) |
| `clone-ast.js` | `src/typechecker/clone-ast.js` (`cloneStructTypeNode`) drops every `_` key except `_line`/`_col` when copying struct type nodes; becomes unnecessary once no results sit on nodes | Read of `src/typechecker/clone-ast.js:1-15` |
| Checker-stage freeze vs in-place lowering | In `src/compiler.js:1519,1542`, `prepareLoweredPrograms(rootPrograms)` runs right after `checker.checkAll(programs)` and mutates the same `programs` in place until `01-prep/03`. Under full-pipeline `GOFRONT_FREEZE_AST=1`, lowering throws even with zero checker writes; verifying checker immutability here therefore needs `GOFRONT_FREEZE_AST=check` (freeze parsed `programs` before `checker.checkAll`, then pass mutable `cloneAst` copies into `prepareLoweredPrograms`, leaving `=1` for `01-prep/03`) | Read of `src/compiler.js:1515-1565`, `src/lower/index.js:211-233` |

---

## Approach

### 1. Architecture & Design Decisions
- **`Info` (`src/typechecker/info.js`):** one class per checked package holding `Map`s keyed by AST node, one per result family, mirroring `03-checker/01`'s Go `Info` field-for-field: `types` (`TypeAndValue`: `type`, constant `value`, `mode`, replacing `_type`, `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_isTypeRef`, `_isTypeConversion`, …), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, and further maps as the inventory requires. A doc-comment table maps every downstream-read AST annotation to its accessor.
- **Reads go through accessors (`info.typeOf(node)`, `info.constOf(node)`, …):** never through the maps directly, so the Go port in `03-checker/01` is a 1:1 rename.
- **Generic instantiation:** per-instance results live in `Info.instances` keyed by `(node, instanceKey)`, not on cloned nodes.
- **Checker-stage freeze mode (`GOFRONT_FREEZE_AST=check`):** freezes parsed `programs` before `checker.checkAll` (and `compileWasm`'s `checker.check`) and hands `cloneAst` copies to `prepareLoweredPrograms` / WASM emission so `types/` and `language/` can run end-to-end while lowering still mutates ASTs; `01-prep/03` removes the clone when full `GOFRONT_FREEZE_AST=1` passes.
- **Cached ASTs (`ParseCache`, `PackageCache`):** `Info` for an unchanged package is cached alongside it; a freeze-guard violation on a cached AST exposes any result that leaked across builds.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- Accessor names are the camelCase equivalents of `03-checker/01`'s exported Go `Info` fields.

---

## Implementation Tasks

Tasks below are pre-refinement (see **Related**): re-run the non-`this` inventory probe after v2.3.0 `07-runtime-speed-size` merges and split each task into Step 4.2-sized tasks with exact call-site checklists.

- [ ] Task 1 (split at refinement): move `_type`, `_types`, `_typeArgs`, `_const` family (`_const _cconst _intConst _floatConst _constInt _constLen _c64Const _f32Const`), `_coreType`, `_is64Bit`, `_isTypeRef`, `_isTypeConversion` writes to `Info`, and every read in `src/lower`, `src/backend`, `src/link` to accessors
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, downstream readers found by grep
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms no moved `._name =` write remains
  - Done when: every moved name has a documented accessor on `Info` and snapshot verifies
- [ ] Task 2 (split at refinement): move remaining downstream-read AST annotations (resolution: `_decl _declNode _resolvedName _importedVar _isNamespace _stdName _pkgName _namesDeclType _namesTypeParam …`; call shape: `_isMethodValue _isMethodExpr _multiForward _fwdArgs _builtinName _commaOk _commaOkMap …`; interface boxing: `_ifaceBox _ifaceSrc _ifaceNamedType _ifacePtrFields _ifaceKey* …`) to `Info` and update all readers
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, downstream readers
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `Info` mapping table covers all downstream-read AST annotations
  - Done when: no downstream-read checker annotation is written onto an AST node
- [ ] Task 3 (split at refinement): move the remaining checker-internal AST annotations (`19` non-`this` names minus type-object fields) to checker-private `Map`s, simplify `src/typechecker/clone-ast.js`, and add `GOFRONT_FREEZE_AST=check` in `src/compiler.js`
  - Files: `src/typechecker/*.js`, `src/compiler.js`
  - Test: `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` passes; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes
  - Done when: parsed ASTs survive checking deep-frozen with zero writes
