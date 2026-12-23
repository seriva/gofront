# JS Side Tables — Part 2: Checker Results into `Info` — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md). Prerequisite for [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md), [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md) (its Go `Info` contract mirrors `src/typechecker/info.js`), and the `check` parity stage of [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). **Not executable until refined:** after v2.3.0 merges, re-run the inventory grep below and split each phase into Step 4.2-sized tasks (≤15 tasks total, or split into 2 sequential checker-side-table plans if needed) with exact call-site checklists (`/bs-plan`). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move every checker AST annotation (`152` `._x =` names in `src/typechecker/`: `79` read downstream, `73` checker-internal) off parsed AST nodes into `src/typechecker/info.js` (`Info`) and checker-private `Map`s, updating every downstream reader in `src/lower/`, `src/backend/`, `src/link/`, and `src/compiler.js` to use `Info` accessors. Output stays byte-identical (`GOFRONT_OUTPUT_SNAPSHOT=verify`), and parsed ASTs survive the checker stage frozen (`GOFRONT_FREEZE_AST=1`).

**Done means:**
- `src/typechecker/info.js` defines every downstream-read checker result (79-name doc-comment mapping table complete), each accessed via Go-shaped camelCase accessors (`info.typeOf(node)`, `info.constOf(node)`, …).
- Zero `._x =` result writes remain onto parsed AST nodes anywhere in `src/typechecker/`.
- `GOFRONT_FREEZE_AST=1 node test/unit/run.js types/ language/` passes for the checker stage (parsed ASTs survive checking deep-frozen).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All 79 downstream-read checker annotations → `src/typechecker/info.js` (`Info`) + readers in `src/lower/`, `src/backend/`, `src/link/`, `src/compiler.js` | `types` (`TypeAndValue`), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, … | |
| **In scope: core** | All 73 checker-internal annotations → checker-private `Map`s + `src/typechecker/clone-ast.js` simplification | names written and read only inside `src/typechecker/` | Required so parsed ASTs survive checking frozen |
| **Excluded: runtime / platform** | Parser position keys `_line`/`_col` | `src/parser/*.js` | Positions, not results; Go carries `token.Pos` (`02-frontend/01`) |
| **Excluded: runtime / platform** | Properties on type objects (`internal/types` in Go), not AST nodes | `_fieldOwner` (`types.js`), `.d.ts` package fields (`_bases`, `_ns`, `_pkg`, `_valueType`, `_dictionary`) | Types are not cached ASTs; `02-frontend/02` and `03-checker/01` port them as `internal/types` fields |
| **Excluded: deferred** | Lowering `LowerResult`, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md) | Keeps checker refactor decoupled from lowering/backend refactor |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20). Re-run after v2.3.0 merges.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker results | 152 distinct `._x =` names written in `src/typechecker/`; 79 are read in `src/lower`, `src/backend`, `src/link`, `src/compiler.js` (full list in `03-checker/01` *Info contract* row) | `grep -ohE '\.(_[a-zA-Z]+)\s*=[^=]' src/typechecker/*.js \| sort -u`, then `grep -rqE "\.$a\b" src/lower src/backend src/link src/compiler.js` per name |
| Read volume | ~1,300 `x._name` read sites in `src/backend/` (`._type` alone ~250) | `grep -rhoE '\b[a-zA-Z]+\??\._[a-zA-Z][a-zA-Z0-9]*' src/backend \| grep -v '^this' \| wc -l` |
| `clone-ast.js` | `src/typechecker/clone-ast.js` drops every `_` key except `_line`/`_col` when copying struct type nodes; becomes unnecessary once no results sit on nodes | Read of `src/typechecker/clone-ast.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **`Info` (`src/typechecker/info.js`):** one class per checked package holding `Map`s keyed by AST node, one per result family, mirroring `03-checker/01`'s Go `Info` field-for-field: `types` (`TypeAndValue`: `type`, constant `value`, `mode`, replacing `_type`, `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_isTypeRef`, `_isTypeConversion`, …), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, and further maps as the inventory requires. A doc-comment table maps every one of the 79 downstream-read names to its accessor.
- **Reads go through accessors (`info.typeOf(node)`, `info.constOf(node)`, …):** never through the maps directly, so the Go port in `03-checker/01` is a 1:1 rename.
- **Generic instantiation:** per-instance results live in `Info.instances` keyed by `(node, instanceKey)`, not on cloned nodes.
- **Cached ASTs (`ParseCache`, `PackageCache`):** `Info` for an unchanged package is cached alongside it; a freeze-guard violation on a cached AST exposes any result that leaked across builds.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- Accessor names are the camelCase equivalents of `03-checker/01`'s exported Go `Info` fields.

---

## Implementation Tasks

Phases are pre-refinement (see **Status**): split each phase into exact call-site tasks after v2.3.0 merges.

### Phase 1: Checker type and constant results → `Info.types`
- [ ] Task 1.1 (split at refinement): move `_type`, `_types`, `_typeArgs`, `_const` family (`_const _cconst _intConst _floatConst _constInt _constLen _c64Const _f32Const`), `_coreType`, `_is64Bit`, `_isTypeRef`, `_isTypeConversion` writes to `Info`, and every read in `src/lower`, `src/backend`, `src/link` to accessors
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, downstream readers found by grep
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms no moved `._name =` write remains
  - Done when: every moved name has a documented accessor on `Info` and snapshot verifies

### Phase 2: Remaining downstream-read checker results → `Info`
- [ ] Task 2.1 (split at refinement): move remaining 79-list names (resolution: `_decl _declNode _resolvedName _importedVar _isNamespace _stdName _pkgName _namesDeclType _namesTypeParam …`; call shape: `_isMethodValue _isMethodExpr _multiForward _fwdArgs _builtinName _commaOk _commaOkMap …`; interface boxing: `_ifaceBox _ifaceSrc _ifaceNamedType _ifacePtrFields _ifaceKey* …`) to `Info` and update all readers
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, downstream readers
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `Info` mapping table covers all 79 names
  - Done when: no downstream-read checker name is written onto an AST node

### Phase 3: Checker-internal annotations → checker-private maps
- [ ] Task 3.1 (split at refinement): move the 73 names written and read only inside `src/typechecker/` to checker-private `Map`s and simplify `src/typechecker/clone-ast.js`
  - Files: `src/typechecker/*.js`
  - Test: `GOFRONT_FREEZE_AST=1 node test/unit/run.js types/ language/` passes for the checker stage; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes
  - Done when: parsed ASTs survive checking deep-frozen with zero writes
