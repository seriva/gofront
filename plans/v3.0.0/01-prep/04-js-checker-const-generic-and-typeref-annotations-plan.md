# JS Side Tables — Part 3A: Const, Generic & Type-Ref Annotations — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md) (Part 2B: `_type` exclusively in `Info`). First of three sequential annotation plans sized at ≤6 symbols per task: this plan migrates Families 1–3 (`24` downstream checker annotations: const/numeric/complex `14`, generic/core-type `3`, type-ref/conversion/assertion `7` incl. dead `_types`); [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md) migrates Families 4–6 (`22` annotations); [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) migrates Families 7–8 (`25` annotations) and `13` internal maps. Prerequisite for [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md), [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md), [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move Families 1–3 of the downstream-read checker AST annotations (`24` names: `6` const/scalar, `4` numeric-width, `4` complex, `3` generic/core-type, `6` live type-ref/conversion/assertion + delete dead `_types`) into `src/typechecker/info.js` (`Info`) using **Add → Dual-write → Migrate by layer → Drop** with ≤6 symbols per task and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero AST reads or writes remain for all `24` Family 1–3 names across `src/` and `test/unit/side-tables-json.js` (dead `_types` removed).
- `test/unit/side-tables-json.js` reads `_const`, `_cconst`, and `_typedComplexConst` solely from `entry.info`, and `node test/unit/run.js compiler/side-tables-json.test.js` passes.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Families 1–3 (`23` live names + remove dead `_types`) → `src/typechecker/info.js` (`Info`) + exact readers across `src/` and `test/unit/side-tables-json.js` | `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_constLen`, `_c64Const`, `_f32Const`, `_is64Bit`, `_goDest`, `_typedComplexConst`, `_complexInit`, `_complexIncDec`, `_asComplex`, `_typeArgs`, `_genericFnType`, `_coreType`, `_isTypeRef`, `_isTypeConversion`, `_conversionTargetType`, `_convTerms`, `_assertType`, `_nilableUnion`, `_types` | |
| **Excluded: deferred** | Families 4–8 (`47` downstream annotations) and `13` checker-internal maps | [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md), [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) | Split into Parts 3B–3C so every task stays ≤6 symbols and ≤~50 sites |
| **Excluded: deferred** | All `12` structural AST mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/07`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Family 1A: const & scalar (`6` names) | `108` refs across `16` files: `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_constLen` (incl. `src/typechecker/const-fold.js`, `operand-text.js`, `test/unit/side-tables-json.js`) | Node symbol-count probe across `src/` and `test/unit/side-tables-json.js` |
| Family 1B: numeric-width (`4` names) | `34` refs across `6` files (zero WASM): `_c64Const`, `_f32Const`, `_is64Bit`, `_goDest` | Node symbol-count probe across `src/` |
| Family 1C: complex (`4` names) | `29` refs across `11` files: `_typedComplexConst`, `_complexInit`, `_complexIncDec`, `_asComplex` (incl. `operand-text.js` and `test/unit/side-tables-json.js`) | Node symbol-count probe across `src/` and `test/unit/side-tables-json.js` |
| Family 2: generic & core-type (`3` names) | `124` refs across `13` non-parser files: `_typeArgs`, `_genericFnType`, `_coreType` (incl. `src/typechecker/assignability.js` and `KEPT_CLONE_KEYS` in `src/backend/wasm/monomorph.js`) | Node symbol-count probe across `src/` |
| Family 3: type-ref/conversion/assertion (`7` names) | `84` refs across `17` files: `_isTypeRef`, `_isTypeConversion`, `_conversionTargetType`, `_convTerms`, `_assertType`, `_nilableUnion`, plus dead `_types` (zero readers) | Node symbol-count probe across `src/` |

---

## Approach

### 1. Architecture & Design Decisions
- **≤6 symbols per task, Add → Dual-write → Migrate by layer → Drop (Tasks 1–10):** Task 1 adds all `23` live Family 1–3 `Map`s and accessors to `src/typechecker/info.js`; Tasks 2–9 migrate each ≤6-symbol group by layer; Task 10 drops all temporary Family 1–3 AST dual-writes in `src/typechecker/`.
- **Exact grep count checks:** Every task ends with a deterministic `grep` verifying its target symbols reach `0` in its scope.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- `src/backend/wasm/monomorph.js` `KEPT_CLONE_KEYS`: prune migrated Family 2–3 keys as each backend task lands so cloned nodes rely on `Info` remapping.
- JS backend lookups always resolve through `this._infoNode(node)`.

---

## Implementation Tasks

- [ ] Task 1: Add Family 1–3 `Map`s and camelCase accessors (`23` live names) to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add per-kind `Map` fields and getter/setter/delete accessors for the `23` live Family 1–3 names (exclude dead `_types`, deleted in Task 8) matching the JSDoc mapping table in `src/typechecker/info.js`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip representative accessors across Families 1–3 plus `cloneWithRemap`/`mergeFrom`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Family 1A (`6` const/scalar names) — dual-write in `src/typechecker/` and migrate checker, `side-tables-json.js`, and `src/lower/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/const-fold.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`, `src/lower/assign-order.js`, `src/lower/bounds.js`, `src/lower/functions.js`, `test/unit/side-tables-json.js`
  - Spec:
    - Dual-write `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, and `_constLen` into `this.info` alongside temporary AST writes (dropped in Task 10).
    - Migrate all checker (incl. `const-fold.js` and `operandKind` in `operand-text.js`), `nodePayload` (`side-tables-json.js`), and `src/lower/` reads to `Info` accessors.
    - Count check: `grep -rnE '\._(const|cconst|intConst|floatConst|constInt|constLen)\b' src/lower/ src/typechecker/operand-text.js src/typechecker/const-fold.js test/unit/side-tables-json.js` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `node test/unit/run.js compiler/side-tables-json.test.js`, and run the count check
  - Done when: count check is `0` and snapshot + `npm run check` pass
- [ ] Task 3: Family 1A (`6` const/scalar names) — migrate `src/backend/js/` and `src/backend/wasm/`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/stdlib/simd.js`
  - Spec:
    - Replace all `41` AST reads of `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, and `_constLen` across these `6` files with `Info` accessors (JS backend via `this._infoNode(node)`).
    - Count check: `grep -rnE '\._(const|cconst|intConst|floatConst|constInt|constLen)\b' src/backend/` drops `41 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 4: Family 1B (`4` numeric-width names) — dual-write & migrate checker and JS backend (`34` refs, zero WASM)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/statements.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`
  - Spec:
    - Dual-write `_c64Const`, `_f32Const`, `_is64Bit`, and `_goDest` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all reads across these `6` files (`34` total refs) to `Info` accessors.
    - Count check: `grep -rnE '\._(c64Const|f32Const|is64Bit|goDest)\b' src/backend/` drops `14 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 5: Family 1C (`4` complex names) — dual-write & migrate checker, `side-tables-json.js`, and backends (`29` refs)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`, `test/unit/side-tables-json.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Dual-write `_typedComplexConst`, `_complexInit`, `_complexIncDec`, and `_asComplex` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all `29` reads (incl. `operand-text.js` and `side-tables-json.js`) to `Info` accessors.
    - Count check: `grep -rnE '\._(typedComplexConst|complexInit|complexIncDec|asComplex)\b' src/backend/ src/typechecker/operand-text.js test/unit/side-tables-json.js` drops `21 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `node test/unit/run.js compiler/side-tables-json.test.js`, and run the count check
  - Done when: count check is `0` and snapshot + `npm run check` pass
- [ ] Task 6: Family 2 (`3` generic/core-type names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/gen-types.js`, `src/lower/json-codecs.js`
  - Spec:
    - Dual-write `_typeArgs`, `_genericFnType`, and `_coreType` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all checker and `src/lower/` reads/synthetic writes (`49` refs).
    - Count check: `grep -rnE '\._(typeArgs|genericFnType|coreType)\b' src/lower/` drops `14 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/lower/` and snapshot + `npm run check` pass
- [ ] Task 7: Family 2 (`3` generic/core-type names) — migrate `src/backend/js/` and `src/backend/wasm/`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/natives.js`
  - Spec:
    - Migrate all backend reads of `_typeArgs`, `_genericFnType`, and `_coreType` (`75` refs; JS backend via `this._infoNode(node)`) and drop them from `KEPT_CLONE_KEYS` in `src/backend/wasm/monomorph.js`.
    - Count check: `grep -rnE '\._(typeArgs|genericFnType|coreType)\b' src/backend/` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 8: Family 3 (`6` live type-ref/conversion/assertion names + delete dead `_types`) — dual-write & migrate `src/typechecker/` and `src/lower/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/assign-order.js`, `src/lower/functions.js`, `src/lower/ownership.js`, `src/lower/reachability.js`, `src/lower/walk.js`
  - Spec:
    - Dual-write `_isTypeRef`, `_isTypeConversion`, `_conversionTargetType`, `_convTerms`, `_assertType`, and `_nilableUnion` into `this.info` alongside temporary AST writes (dropped in Task 10).
    - Remove the dead `_types` write (verify zero readers via grep).
    - Migrate all checker and `src/lower/` reads (`54` refs).
    - Count check: `grep -rnE '\._(isTypeRef|isTypeConversion|conversionTargetType|convTerms|assertType|nilableUnion|types)\b' src/lower/` drops `7 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: dead `_types` is deleted, count check is `0` in `src/lower/`, and snapshot + `npm run check` pass
- [ ] Task 9: Family 3 (`6` live type-ref/conversion/assertion names) — migrate `src/backend/js/` and `src/backend/wasm/`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Migrate all `30` backend reads of the `6` Family 3 names to `Info` accessors (JS backend via `this._infoNode(node)`) and prune migrated keys from `KEPT_CLONE_KEYS` in `src/backend/wasm/monomorph.js`.
    - Count check: `grep -rnE '\._(isTypeRef|isTypeConversion|conversionTargetType|convTerms|assertType|nilableUnion)\b' src/backend/` drops `30 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 10: Drop temporary Family 1–3 AST dual-writes in `src/typechecker/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Spec:
    - Remove all temporary AST writes for the `23` live Family 1–3 names so they live exclusively in `Info`.
    - Count check: grep across `src/` and `test/unit/side-tables-json.js` confirms `0` AST reads/writes remain for all `24` Family 1–3 names.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the count check
  - Done when: count check is `0` and unit + example snapshots and `npm run check` pass
