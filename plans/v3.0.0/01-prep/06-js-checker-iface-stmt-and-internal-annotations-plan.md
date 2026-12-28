# JS Side Tables — Part 3C: Interface, Statement & Internal Annotations — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md) (Part 3B: Families 4–6). Third and final annotation plan sized at ≤6–7 symbols per task: migrates Families 7–8 (`25` downstream checker annotations: interface boxing `4`, interface keys `4`, stmt/lvalue `5`, composite `4` incl. `_index`, map `3`, range/embed `5`) into `src/typechecker/info.js` and moves all `13` checker-internal AST annotations into private `Map`s on `TypeChecker` (in two small slices, incl. fresh `UnionConstraint` type object). Prerequisite for [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md), [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move Families 7–8 of the downstream-read checker AST annotations (`25` names) into `src/typechecker/info.js` (`Info`) using **Add → Dual-write → Migrate by layer → Drop** with ≤5 symbols per task, and move all `13` checker-internal AST annotations into private `Map`s on `TypeChecker` (in two small slices, returning a fresh `UnionConstraint` type object in `src/typechecker/resolve.js`), leaving zero `._x =` / `??=` / `Object.assign` annotation writes onto parsed AST nodes anywhere in `src/typechecker/`, with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero `._x =` / `??=` / `Object.assign` annotation writes onto parsed AST nodes remain anywhere in `src/typechecker/` (confirmed by write-inventory probe).
- All `72` downstream-read checker AST annotations (`_type` + Families 1–8) live exclusively in `Info`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Families 7–8 (`25` names, incl. `_index` for `compositeLitIndices`/`compositeLitMaxIndex`) → `src/typechecker/info.js` (`Info`) + exact readers across `src/` | `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, `_ifacePtrFields`, `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, `_ifaceKeyType`, `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, `_implicitDeref`, `_blankField`, `_positionalField`, `_index`, `_elemType`, `_mapKeyEnc`, `_mapKeyType`, `_mapValueType`, `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, `_embedType` | |
| **In scope: core** | All `13` checker-internal AST annotations → checker-private `Map`s on `TypeChecker` (plus fresh `UnionConstraint` type object in `src/typechecker/resolve.js`) | `_constBusy`, `_constRaw`, `_constReported`, `_genericOk`, `_implicitStructConv`, `_isDeferCall`, `_jsCallback`, `_nameOk`, `_scope`, `_selectorBase`, `_sizeExpr`, `_typeRefOk`, `_universe` | Clears every remaining `._x` AST write in `src/typechecker/` |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`), parser position keys `_line`/`_col`, properties on type objects, and `src/dts-parser.js` `.d.ts` `_scope` | `this._currentFile`, `this.info`, `struct._fieldOwner`, `named._pkgName` | Not checker AST annotations |
| **Excluded: deferred** | Families 1–6 (`46` names) | `01-prep/04`–`05` | Completed in Parts 3A–3B |
| **Excluded: deferred** | All `12` structural AST mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/07`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Family 7A: interface boxing (`4` names) | `64` refs across `9` files (JS-only): `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, `_ifacePtrFields` (incl. `src/lower/errors-as.js` and `src/lower/fmt-formatters.js` clears) | Node symbol-count probe across `src/` |
| Family 7B: interface type keys (`4` names) | `16` refs across `3` files (JS-only): `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, `_ifaceKeyType` | Node symbol-count probe across `src/` |
| Family 8A: statement/lvalue (`5` names) | `54` refs across `12` files: `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, `_implicitDeref` | Node symbol-count probe across `src/` |
| Family 8B: composite (`4` names) | `36` refs across `6` files (+ WASM `compositeLitIndices`/`compositeLitMaxIndex` callers): `_blankField`, `_positionalField`, `_index`, `_elemType` | Node symbol-count probe across `src/` |
| Family 8C: map (`3` names) | `37` refs across `7` files: `_mapKeyEnc`, `_mapKeyType`, `_mapValueType` | Node symbol-count probe across `src/` |
| Family 8D: range & embed (`5` names) | `22` refs across `5` files: `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, `_embedType` | Node symbol-count probe across `src/` |
| `13` checker-internal annotations | Split into Part 1 (`6` names, `24` refs across `4` files) and Part 2 (`7` names, `34` checker refs across `5` files + `UnionConstraint` mutation in `src/typechecker/resolve.js`) | Node symbol-count probe across `src/typechecker/` |

---

## Approach

### 1. Architecture & Design Decisions
- **≤5 downstream symbols per task (Tasks 1–10):** Task 1 adds all `25` Family 7–8 `Map`s and accessors; Tasks 2–9 migrate each sub-family cleanly (atomic for tiny 3–5 file sub-families like 7B and 8D, layer-split for larger ones); Task 10 drops temporary dual-writes/clears.
- **Checker-internal maps in two small tasks (Tasks 11–12):** Split the `13` internal annotations into 6 + 7 names so the subtle `UnionConstraint` fresh-object rewrite gets an explicit before/after snippet in Task 12.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero `._x` annotation writes onto parsed AST nodes anywhere in `src/typechecker/` after Task 12.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- `compositeLitIndices(elems, info = null)` / `compositeLitMaxIndex(elems, info = null)` in `src/typechecker/types.js`: accept trailing optional `info = null` with fallback to `el._index` in Task 7, then drop the fallback in Task 10.
- `UnionConstraint` in `src/typechecker/resolve.js`: returning a fresh `{ kind: "UnionConstraint", terms: node.terms, _scope: scope }` keeps `a._scope === b._scope` working without mutating AST nodes.

---

## Implementation Tasks

- [ ] Task 1: Add Family 7–8 `Map`s and camelCase accessors (`25` names) to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add per-kind `Map` fields and getter/setter/delete accessors for the `25` Family 7–8 names matching the JSDoc mapping table in `src/typechecker/info.js`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip representative accessors across Families 7–8 plus `cloneWithRemap`/`mergeFrom`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Family 7A (`4` interface-box names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/` (`19` refs)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/statements.js`, `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/gen-types.js`
  - Spec:
    - Dual-write `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, and `_ifacePtrFields` into `this.info` alongside temporary AST writes (dropped in Task 10).
    - In `src/lower/errors-as.js` and `src/lower/fmt-formatters.js`, dual-clear/update via `checker.info` delete/set accessors alongside temporary AST clears (dropped in Task 10); migrate `src/lower/gen-types.js` reads.
    - Count check: `grep -rnE '\._(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\b' src/lower/gen-types.js` drops `4 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: checker and lowering use `Info` for Family 7A and snapshot + `npm run check` pass
- [ ] Task 3: Family 7A (`4` interface-box names) — migrate `src/backend/js/` (`45` refs, zero WASM)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`
  - Spec:
    - Replace all `45` AST reads of `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, and `_ifacePtrFields` across `src/backend/js/` with `Info` accessors via `this._infoNode(node)`.
    - Count check: `grep -rnE '\._(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\b' src/backend/` drops `45 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 4: Family 7B (`4` interface-key names) — atomic migration across all `3` files (`16` total refs)
  - Files: `src/typechecker/expressions.js`, `src/backend/js/expressions.js`, `src/backend/js/type-info.js`
  - Spec:
    - Migrate all `16` reads/writes of `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, and `_ifaceKeyType` directly to `Info` (no dual-write needed; only `3` files, `16` refs).
    - Count check: `grep -rnE '\._(ifaceKey|ifaceKeyDyn|ifaceKeyParam|ifaceKeyType)\b' src/` drops `16 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` across `src/` and snapshot + `npm run check` pass
- [ ] Task 5: Family 8A (`5` stmt/lvalue names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/` (`30` refs)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/lower/boxing.js`, `src/lower/globals.js`, `src/lower/ownership.js`
  - Spec:
    - Dual-write `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, and `_implicitDeref` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all checker and `src/lower/` reads (`30` refs).
    - Count check: `grep -rnE '\._(commaOk|commaOkMap|redecl|addressTaken|implicitDeref)\b' src/lower/` drops `12 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/lower/` and snapshot + `npm run check` pass
- [ ] Task 6: Family 8A (`5` stmt/lvalue names) — migrate `src/backend/js/` and `src/backend/wasm/` (`24` refs)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/index.js`
  - Spec:
    - Replace all `24` AST reads of `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, and `_implicitDeref` across JS and WASM backends with `Info` accessors (JS backend via `this._infoNode(node)`).
    - Count check: `grep -rnE '\._(commaOk|commaOkMap|redecl|addressTaken|implicitDeref)\b' src/backend/` drops `24 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 7: Family 8B (`4` composite names incl. `_index`) — dual-write & migrate checker, `types.js`, and backends (`36` refs)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/expressions.js`, `src/typechecker/stdlib/web.js`, `src/typechecker/types.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/wasm/emit-exprs.js`
  - Spec:
    - Dual-write `_blankField`, `_positionalField`, `_index`, and `_elemType` into `this.info` alongside temporary AST writes (dropped in Task 10).
    - Signature table in `src/typechecker/types.js`: `compositeLitIndices(elems)` → `compositeLitIndices(elems, info = null)` and `compositeLitMaxIndex(elems)` → `compositeLitMaxIndex(elems, info = null)` (reading `info?.indexOf(el) ?? el._index`; pass `info` from `src/backend/js/expressions.js` and `src/backend/wasm/emit-exprs.js`).
    - Migrate all reads across these `7` files (skip non-AST `_index` on non-AST objects in `src/typechecker/stdlib/web.js` if any).
    - Count check: `grep -rnE '\._(blankField|positionalField|index|elemType)\b' src/backend/` drops `17 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 8: Family 8C (`3` map names) — dual-write & migrate checker, lower, and backends (`37` refs)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/statements.js`, `src/lower/ownership.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/globals.js`
  - Spec:
    - Dual-write `_mapKeyEnc`, `_mapKeyType`, and `_mapValueType` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all `37` reads across these `7` files to `Info` accessors.
    - Count check: `grep -rnE '\._(mapKeyEnc|mapKeyType|mapValueType)\b' src/lower/ src/backend/` drops `31 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/lower/` and `src/backend/`, and snapshot + `npm run check` pass
- [ ] Task 9: Family 8D (`5` range/embed names) — atomic migration across all `5` files (`22` total refs)
  - Files: `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/lower/globals.js`, `src/lower/range.js`, `src/backend/js/statements.js`
  - Spec:
    - Migrate all `22` reads/writes of `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, and `_embedType` directly to `Info` (no dual-write needed; only `5` files, `22` refs).
    - Count check: `grep -rnE '\._(rangeBox|isIterator|yieldParams|embedKind|embedType)\b' src/` drops `22 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` across `src/` and snapshot + `npm run check` pass
- [ ] Task 10: Drop temporary Family 7–8 AST dual-writes/clears and `_index` fallback
  - Files: `src/typechecker/assignability.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/typechecker/types.js`, `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`
  - Spec:
    - Remove all temporary AST writes/clears for Families 7A and 8A–8C, and remove the `?? el._index` fallback in `compositeLitIndices` / `compositeLitMaxIndex` (`src/typechecker/types.js`).
    - Count check: grep across `src/` confirms `0` downstream-read `._x` AST writes/reads remain.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: all `72` downstream-read checker AST annotations live exclusively in `Info`, and snapshot + `npm run check` pass
- [ ] Task 11: Checker-internal maps Part 1 (`6` names, `24` refs across `4` files)
  - Files: `src/typechecker/index.js`, `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/statements.js`
  - Spec:
    - Add checker-private `Map` fields on `TypeChecker` (`this._astConstBusy`, `this._astConstRaw`, `this._astConstReported`, `this._astGenericOk`, `this._astImplicitStructConv`, `this._astIsDeferCall`, initialized fresh in `TypeChecker` constructor) and migrate all `24` refs off AST nodes.
    - Count check: `grep -rnE '\._(constBusy|constRaw|constReported|genericOk|implicitStructConv|isDeferCall)\b' src/typechecker/` drops `24 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` and snapshot + `npm run check` pass
- [ ] Task 12: Checker-internal maps Part 2 (`7` names + fresh `UnionConstraint` type object, `34` checker refs across `5` files)
  - Files: `src/typechecker/index.js`, `src/typechecker/assignability.js`, `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/typechecker/types.js`
  - Spec:
    - Add checker-private `Map` fields on `TypeChecker` (`this._astJsCallback`, `this._astNameOk`, `this._astScope`, `this._astSelectorBase`, `this._astSizeExpr`, `this._astTypeRefOk`, `this._astUniverse`) and migrate all `34` checker AST refs off parsed AST nodes (do NOT touch `src/dts-parser.js` or non-AST `UnionConstraint` type objects).
    - Tricky exception (`UnionConstraint` in `src/typechecker/resolve.js`):
      - Before: `node._scope ??= scope; return node;`
      - After: `return { kind: "UnionConstraint", terms: node.terms, _scope: scope };`
    - Count check: write-inventory grep confirms `0` `._x =` / `??=` / `Object.assign` AST-node writes remain in `src/typechecker/`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the write-inventory check
  - Done when: zero underscore-prefixed checker writes touch parsed AST nodes and unit + example snapshots and `npm run check` pass
