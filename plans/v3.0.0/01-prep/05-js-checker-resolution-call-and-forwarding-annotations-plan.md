# JS Side Tables — Part 3B: Resolution, Call & Forwarding Annotations — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md) (Part 3A: Families 1–3). Second of three sequential annotation plans sized at ≤6 symbols per task: this plan migrates Families 4–6 (`22` downstream checker annotations: resolution/scope/ident `12`, call/method/builtin `5`, forwarding/native/defer `5`); [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) migrates Families 7–8 (`25` annotations) and `13` internal maps. Prerequisite for [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md), [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md), [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move Families 4–6 of the downstream-read checker AST annotations (`22` names: `6` decl/import resolution, `6` scope/ident resolution, `5` call/method/builtin, `5` forwarding/native/defer) into `src/typechecker/info.js` (`Info`) using **Add → Dual-write → Migrate by layer → Drop** with ≤6 symbols per task and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero AST reads or writes remain for all `22` Family 4–6 names across `src/`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Families 4–6 (`22` names) → `src/typechecker/info.js` (`Info`) + exact readers across `src/` | `_decl`, `_decls`, `_resolvedName`, `_stdName`, `_importedVar`, `_importBound`, `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, `_shadowsGlobal`, `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, `_derefRecv`, `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, `_hasDefer` | |
| **Excluded: deferred** | Families 1–3 (`24` names) | [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md) | Completed in Part 3A (`01-prep/04`) |
| **Excluded: deferred** | Families 7–8 (`25` names) and `13` checker-internal maps | [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) | Split into Part 3C (`01-prep/06`) |
| **Excluded: deferred** | All `12` structural AST mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/07`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Family 4A: decl/import resolution (`6` names) | `83` refs across `13` files: `_decl`, `_decls`, `_resolvedName`, `_stdName`, `_importedVar`, `_importBound` (incl. `src/typechecker/types.js`, `src/backend/js/stdlib/index.js`, `src/link/wasm.js`) | Node symbol-count probe across `src/` |
| Family 4B: scope/ident resolution (`6` names) | `30` refs across `9` files: `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, `_shadowsGlobal` (incl. `src/backend/wasm/monomorph.js`) | Node symbol-count probe across `src/` |
| Family 5: call/method/builtin (`5` names) | `114` refs across `19` files: `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, `_derefRecv` (incl. `src/typechecker/termination.js`, `src/lower/json-codecs.js`, `src/backend/wasm/index.js`, `src/backend/wasm/prescan.js`) | Node symbol-count probe across `src/` |
| Family 6: forwarding/native/defer (`5` names) | `61` refs across `12` files: `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, `_hasDefer` (incl. `src/lower/fmt-formatters.js` and `src/lower/functions.js` clears) | Node symbol-count probe across `src/` |

---

## Approach

### 1. Architecture & Design Decisions
- **≤6 symbols per task, Add → Dual-write → Migrate by layer → Drop (Tasks 1–10):** Task 1 adds all `22` Family 4–6 `Map`s and accessors to `src/typechecker/info.js`; Tasks 2–9 migrate each ≤6-symbol group by layer (keeping JS and WASM separate for Family 5); Task 10 drops all temporary Family 4–6 AST dual-writes/clears.
- **`src/lower/functions.js` clears:** Dual-clear `_multiForward`/`_fwdArgs`/`_fwdIface` in both `info` and AST in Task 8, then drop the AST clears in Task 10.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- Prune migrated Family 4–5 keys from `KEPT_CLONE_KEYS` in `src/backend/wasm/monomorph.js` as their backend tasks land.
- JS backend lookups always resolve through `this._infoNode(node)`.

---

## Implementation Tasks

- [ ] Task 1: Add Family 4–6 `Map`s and camelCase accessors (`22` names) to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add per-kind `Map` fields and getter/setter/delete accessors for the `22` Family 4–6 names matching the JSDoc mapping table in `src/typechecker/info.js`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip representative accessors across Families 4–6 plus `cloneWithRemap`/`mergeFrom`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Family 4A (`6` decl/import names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/typechecker/types.js`, `src/lower/boxing.js`, `src/lower/functions.js`, `src/lower/reachability.js`
  - Spec:
    - Dual-write `_decl`, `_decls`, `_resolvedName`, `_stdName`, `_importedVar`, and `_importBound` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all checker and `src/lower/` reads (`38` refs).
    - Count check: `grep -rnE '\._(decl|decls|resolvedName|stdName|importedVar|importBound)\b' src/lower/ src/typechecker/types.js` drops `7 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` and snapshot + `npm run check` pass
- [ ] Task 3: Family 4A (`6` decl/import names) — migrate `src/backend/js/` and `src/link/wasm.js`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/stdlib/index.js`, `src/backend/js/type-info.js`, `src/link/wasm.js`
  - Spec:
    - Replace all `45` AST reads of `_decl`, `_decls`, `_resolvedName`, `_stdName`, `_importedVar`, and `_importBound` across these `5` files (including `src/backend/js/stdlib/index.js` and `dequalifyBundledRefs`/`reachableStdlibDecls` in `src/link/wasm.js`; JS backend via `this._infoNode(node)`).
    - Count check: `grep -rnE '\._(decl|decls|resolvedName|stdName|importedVar|importBound)\b' src/backend/ src/link/` drops `45 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` across `src/backend/` and `src/link/`, and snapshot + `npm run check` pass
- [ ] Task 4: Family 4B (`6` scope/ident names) — dual-write & migrate all `9` files (`30` total refs)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/lower/assign-order.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Dual-write `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, and `_shadowsGlobal` into `this.info` alongside temporary AST writes (dropped in Task 10), migrate all `30` reads across these `9` files, and prune migrated keys from `KEPT_CLONE_KEYS` in `src/backend/wasm/monomorph.js`.
    - Count check: `grep -rnE '\._(boxedImport|boundLocal|isNamespace|namesDeclType|namesTypeParam|shadowsGlobal)\b' src/lower/ src/backend/` drops `20 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/lower/` and `src/backend/`, and snapshot + `npm run check` pass
- [ ] Task 5: Family 5 (`5` call/method/builtin names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/typechecker/termination.js`, `src/lower/assign-order.js`, `src/lower/functions.js`, `src/lower/json-codecs.js`, `src/lower/ownership.js`
  - Spec:
    - Dual-write `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, and `_derefRecv` into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all `46` checker (incl. `termination.js`) and `src/lower/` (incl. `json-codecs.js`) reads/synthetics.
    - Count check: `grep -rnE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b' src/lower/ src/typechecker/termination.js` drops `32 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` and snapshot + `npm run check` pass
- [ ] Task 6: Family 5 (`5` call/method/builtin names) — migrate `src/backend/js/` (`42` refs)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`
  - Spec:
    - Replace all `42` AST reads of `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, and `_derefRecv` in `src/backend/js/` with `Info` accessors via `this._infoNode(node)`.
    - Count check: `grep -rnE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b' src/backend/js/` drops `42 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/js/` and snapshot + `npm run check` pass
- [ ] Task 7: Family 5 (`5` call/method/builtin names) — migrate `src/backend/wasm/` (`26` refs)
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/index.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/prescan.js`
  - Spec:
    - Replace all `26` AST reads/synthetics of `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, and `_derefRecv` across these `7` WASM files with `Info` accessors, and prune migrated keys from `KEPT_CLONE_KEYS` in `src/backend/wasm/monomorph.js`.
    - Count check: `grep -rnE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b' src/backend/wasm/` drops `26 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/wasm/` and snapshot + `npm run check` pass
- [ ] Task 8: Family 6 (`5` forwarding/native/defer names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/` (`35` refs)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/lower/fmt-formatters.js`, `src/lower/functions.js`, `src/lower/gen-types.js`
  - Spec:
    - Dual-write `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, and `_hasDefer` into `this.info` alongside temporary AST writes (dropped in Task 10).
    - In `src/lower/functions.js`, dual-clear via `info?.deleteMultiForward(call)` / `deleteFwdArgs` / `deleteFwdIface` alongside temporary AST clears (dropped in Task 10).
    - Migrate all checker and `src/lower/` reads (`fmt-formatters.js`, `functions.js`, `gen-types.js`).
    - Count check: `grep -rnE '\._(multiForward|fwdArgs|fwdIface|native|hasDefer)\b' src/lower/fmt-formatters.js src/lower/gen-types.js` drops `6 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: checker and lowering use `Info` for Family 6 and snapshot + `npm run check` pass
- [ ] Task 9: Family 6 (`5` forwarding/native/defer names) — migrate `src/backend/js/` and `src/backend/wasm/` (`26` refs)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/natives.js`, `src/backend/wasm/variadic.js`
  - Spec:
    - Replace all `26` AST reads/synthetics of `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, and `_hasDefer` across these `6` backend files with `Info` accessors (JS backend via `this._infoNode(node)`).
    - Count check: `grep -rnE '\._(multiForward|fwdArgs|fwdIface|native|hasDefer)\b' src/backend/` drops `26 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check
  - Done when: count check is `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 10: Drop temporary Family 4–6 AST dual-writes and clears in `src/typechecker/` and `src/lower/functions.js`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/functions.js`
  - Spec:
    - Remove all temporary AST writes/clears for all `22` Family 4–6 names so they live exclusively in `Info`.
    - Count check: grep across `src/` confirms `0` AST reads/writes remain for all `22` Family 4–6 names.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the count check
  - Done when: count check is `0` across `src/` and unit + example snapshots and `npm run check` pass
