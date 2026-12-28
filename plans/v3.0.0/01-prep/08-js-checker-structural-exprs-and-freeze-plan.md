# JS Side Tables — Part 4B: Structural Expression Mutations & `=check` Freeze — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md) (Part 4A: Sites 1–3, 7, and 9–12). Second of two sequential structural-mutation plans and final checker side-table plan: moves the remaining `4` structural AST mutations in `src/typechecker/` (Site 4 `IndexExpr`→`InstantiationExpr`, Site 5 `CallExpr`→`TypeConversion`, Site 6 callee paren unwrap, Site 8 implicit struct `TypeConversion`) into `Info` layer-by-layer and enables `GOFRONT_FREEZE_AST=check`. Prerequisite for [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md), and the `check` parity stage of [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Eliminate the remaining `4` structural (non-`_`) AST mutations in `src/typechecker/` — `IndexExpr`→`InstantiationExpr` (site 4), `CallExpr`→`TypeConversion` (site 5), call-callee paren unwrap `expr.func = expr.func.expr` (site 6), and implicit struct `TypeConversion` `Object.assign` (site 8) — by recording their rewritten semantics in `src/typechecker/info.js` (`Info`) and migrating readers layer-by-layer (**Add → Dual-write → Migrate by layer → Drop**), then add `GOFRONT_FREEZE_AST=check` so parsed ASTs survive checking deep-frozen with zero mutations and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero structural (non-`_`) AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/` (confirmed by non-`_` assignment scan).
- `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` and `node test/unit/run.js compiler/freeze-ast.test.js compiler/side-tables-json.test.js` pass (parsed ASTs survive `checker.checkAll`, `checkGeneratedGo`, and `compileWasm`'s `checker.check` deep-frozen; lowering runs on a mutable clone with remapped `Info` under `=check` until `01-prep/09` enables full-pipeline `GOFRONT_FREEZE_AST=1`).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Expression structural AST mutations Sites 4, 5–6, and 8 → `src/typechecker/info.js` (`Info`) + exact reader migration by layer | `IndexExpr`→`InstantiationExpr`, `CallExpr`→`TypeConversion`, paren unwrap `expr.func = expr.func.expr`, implicit struct `TypeConversion` (`Object.assign`) | Completes checker AST immutability under `GOFRONT_FREEZE_AST=check`, matching Go `03-checker/01–02` 1:1 |
| **In scope: core** | Checker-only freeze mode `GOFRONT_FREEZE_AST=check` in `src/compiler.js` and `src/link/stdlib.js` (`checkGeneratedGo`), cloning with `info.cloneWithRemap(seen)` before lowering | `src/compiler.js`, `src/link/stdlib.js`, `test/unit/compiler/freeze-ast.test.js` | Proves zero checker AST mutations before lowering refactor starts |
| **Excluded: runtime / platform** | Writes onto freshly synthesized nodes and onto type objects | `src/typechecker/statements.js`, `src/typechecker/resolve.js` | Not parsed AST nodes |
| **Excluded: deferred** | `Info` infrastructure, `_type`, Families 1–8, `13` checker-internal maps, and Sites 1–3, 7, 9–12 | `01-prep/02`–`07` | Completed in Parts 2A–4A |
| **Excluded: deferred** | Lowering `LowerResult`, copy-on-write lowering, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md) | Lands after checker immutability is green |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Site 4 (`IndexExpr` → `InstantiationExpr`) | `src/typechecker/expressions.js` mutates `expr.kind = "InstantiationExpr"`; referenced across `9` non-parser files (`typechecker`, `lower/local-types.js`, `backend/js`, `backend/wasm/monomorph.js`) | Direct read & `grep -rl InstantiationExpr src/` on `971e3f21` |
| Sites 5 & 6 (`CallExpr` → `TypeConversion`, paren unwrap) | `src/typechecker/expressions.js` mutates `CallExpr` into `TypeConversion` and unwraps `expr.func = expr.func.expr`; `TypeConversion` is referenced across `19` non-parser files (`typechecker`, `lower`, `backend/js`, `backend/wasm`) | Direct read & `grep -rl TypeConversion src/` on `971e3f21` |
| Site 8 (implicit struct `TypeConversion`) | `src/typechecker/assignability.js` (`_wrapImplicitStructConversion`) overwrites `operand` in place via `Object.assign(operand, ...)` | Direct read of `src/typechecker/assignability.js` on `971e3f21` |
| Checker-stage freeze (`GOFRONT_FREEZE_AST=check`) | `prepareLoweredPrograms` mutates `rootPrograms` in place until `01-prep/09`, so `GOFRONT_FREEZE_AST=1` throws in lowering even with zero checker writes; `=check` freezes `programs`, generated `codecs` (`checkGeneratedGo`), and `ast` (`compileWasm`), then passes mutable `cloneAst` copies with `info.cloneWithRemap(seen)` into lowering | Direct read of `src/compiler.js`, `src/link/stdlib.js`, and `test/unit/compiler/freeze-ast.test.js` on `971e3f21` |

---

## Approach

### 1. Architecture & Design Decisions
- **Add → Dual-write → Migrate by layer → Drop (Tasks 1–10):**
  - Task 1 adds `instantiations`, `callAsConversions`, `unwrappedFuncs`, and `implicitStructConvs` `Map`s and camelCase accessors to `src/typechecker/info.js`.
  - Tasks 2–7 dual-write Sites 4, 5, and 6 in `src/typechecker/` and migrate readers strictly one layer per task (`typechecker` → `lower` → `backend/js` → `backend/wasm`).
  - Tasks 8–9 split Site 8 (`implicitStructConvOf`) cleanly across JS (`genExpr` recursion-guard wrapper first) and WASM (`emitExpr` recursion-guard wrapper + replacing `Object.assign` in `src/typechecker/assignability.js`).
  - Task 10 drops temporary Sites 4–6 in-place mutations in `src/typechecker/expressions.js`.
- **Checker-stage freeze mode (`GOFRONT_FREEZE_AST=check`, Task 11):** Freezes parsed ASTs before checking and passes mutable clones with `info.cloneWithRemap(seen)` into lowering so `types/` and `language/` run end-to-end; `01-prep/09` removes the clone when full `GOFRONT_FREEZE_AST=1` passes.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero structural AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/` after Task 10.
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- Nested/chained conversions (e.g. an implicit struct conversion on a `CallExpr` or realized `Ident`): `implicitStructConvOf(expr)` wraps the inner expression's evaluation cleanly using a `Set` recursion guard (`_activeImplicitConv`) so re-entering `genExpr`/`emitExpr` on `expr` evaluates the inner expression without infinite recursion.
- `GOFRONT_FREEZE_AST=1` behavior stays unchanged until `01-prep/09` (so `test/unit/compiler/freeze-ast.test.js` keeps passing for both `=1` and `=check`).

---

## Implementation Tasks

- [ ] Task 1: Add structural rewrite `Map`s and accessors for Sites 4, 5–6, and 8 to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add per-kind `Map` fields (`instantiations`, `callAsConversions`, `unwrappedFuncs`, `implicitStructConvs`) and camelCase getter/setter accessors (`instantiationOf`/`setInstantiation`, `callAsConversionOf`/`setCallAsConversion`, `unwrappedFuncOf`/`setUnwrappedFunc`, `implicitStructConvOf`/`setImplicitStructConv`). Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip and `cloneWithRemap` checks
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Site 4 (`IndexExpr` → `InstantiationExpr`) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/assignability.js`, `src/typechecker/operand-text.js`, `src/typechecker/resolve.js`
  - Spec:
    - Dual-write `this.info.setInstantiation(expr, { target, typeArgs })` in `src/typechecker/expressions.js` alongside temporary `expr.kind = "InstantiationExpr"` (dropped in Task 9).
    - Update all checker `InstantiationExpr` checks (including `exprText` in `src/typechecker/operand-text.js`) to consult `info?.instantiationOf(node)`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: checker `InstantiationExpr` checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 3: Site 4 — migrate `src/lower/` and `src/backend/` readers
  - Files: `src/lower/local-types.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/type-info.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Update all downstream `InstantiationExpr` checks across these `5` files (including `CodeGen._infoNode` in `src/backend/js/index.js`) to consult `info?.instantiationOf(node)`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all downstream `InstantiationExpr` checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 4: Sites 5 & 6 (`CallExpr` → `TypeConversion` & paren unwrap) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/constants.js`, `src/typechecker/assignability.js`, `src/typechecker/index.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`
  - Spec:
    - Dual-write `this.info.setCallAsConversion(expr, { targetType, expr: arg })` and `this.info.setUnwrappedFunc(expr, unwrapped)` in `src/typechecker/expressions.js` alongside temporary `CallExpr` mutations (dropped in Task 9).
    - Update all checker `TypeConversion` and `CallExpr` callee checks across these `6` files to consult `info?.callAsConversionOf(node)` and `info?.unwrappedFuncOf(node) ?? node.func`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: checker `TypeConversion` and callee checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 5: Sites 5 & 6 — migrate `src/lower/` readers
  - Files: `src/lower/assign-order.js`, `src/lower/fmt-formatters.js`, `src/lower/ownership.js`, `src/lower/reachability.js`, `src/lower/walk.js`
  - Spec:
    - Update all `TypeConversion` and `CallExpr` callee checks across these `5` lowering files to consult `info?.callAsConversionOf(node)` and `info?.unwrappedFuncOf(node) ?? node.func`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: lowering `TypeConversion` and callee checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 6: Sites 5 & 6 — migrate `src/backend/js/` readers
  - Files: `src/backend/js/expressions.js`, `src/backend/js/type-info.js`
  - Spec:
    - Update all `TypeConversion` and `CallExpr` callee checks in the JS backend to consult `info?.callAsConversionOf(this._infoNode(node))` and `info?.unwrappedFuncOf(this._infoNode(node)) ?? node.func`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: JS backend `TypeConversion` and callee checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 7: Sites 5 & 6 — migrate `src/backend/wasm/` readers
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/variadic.js`
  - Spec:
    - Update all `TypeConversion` and `CallExpr` callee checks across these `6` WASM backend files to consult `info?.callAsConversionOf(node)` and `info?.unwrappedFuncOf(node) ?? node.func`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: WASM backend `TypeConversion` and callee checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 8: Site 8 (implicit struct `TypeConversion`) — wire recursion-guard `implicitStructConvOf` wrapper in `src/backend/js/expressions.js`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`
  - Spec:
    - Initialize `this._activeImplicitConv = new Set()` in `CodeGen` (`src/backend/js/index.js`).
    - At the top of `genExpr(expr)` (`src/backend/js/expressions.js`), add the recursion-guard wrapper (no-op until Task 9 switches `assignability.js` from `Object.assign` to `setImplicitStructConv`):
      ```js
      const conv = this.info?.implicitStructConvOf(this._infoNode(expr));
      if (conv && !this._activeImplicitConv.has(expr)) {
        this._activeImplicitConv.add(expr);
        try {
          const synth = { kind: "TypeConversion", targetType: conv.typeNode, expr };
          this._setLocalType(synth, conv.target);
          return this.genExpr(synth);
        } finally {
          this._activeImplicitConv.delete(expr);
        }
      }
      ```
    - Ensure `this._typeOf(expr)` returns `conv.target` outside the inner recursive emit (or the wrapper sets `synth`'s type while inner `expr` keeps its original `Info` type!).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: JS `genExpr` handles `implicitStructConvOf` safely without infinite recursion, and snapshot + `npm run check` pass
- [ ] Task 9: Site 8 — wire recursion-guard `implicitStructConvOf` wrapper in `src/backend/wasm/emit-exprs.js` and remove `Object.assign` in `src/typechecker/assignability.js`
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit.js`, `src/typechecker/assignability.js`
  - Spec:
    - Initialize `this._activeImplicitConv = new Set()` on `FuncEmitter` (`src/backend/wasm/emit.js`).
    - At the top of `emitExpr(expr, targetWasmType = null)` (`src/backend/wasm/emit-exprs.js`), add the matching recursion-guard wrapper:
      ```js
      const conv = this.info?.implicitStructConvOf(expr);
      if (conv && !this._activeImplicitConv.has(expr)) {
        this._activeImplicitConv.add(expr);
        try {
          const synth = this.setType({ kind: "TypeConversion", targetType: conv.typeNode, expr }, conv.target);
          return this.emitExpr(synth, targetWasmType);
        } finally {
          this._activeImplicitConv.delete(expr);
        }
      }
      ```
    - In `src/typechecker/assignability.js` (`_wrapImplicitStructConversion`), remove `Object.assign(operand, ...)` and `delete operand[k]`, keeping `operand` untouched with its original `Info` type and recording `this.info.setImplicitStructConv(operand, { target, typeNode })` (and checking `this.info.implicitStructConvOf(operand)` for idempotency).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms `Object.assign(operand` is gone from `src/typechecker/assignability.js`
  - Done when: Site 8 no longer mutates `operand`, both JS and WASM backends handle `implicitStructConvOf` identically, and snapshot + `npm run check` pass
- [ ] Task 10: Drop temporary Sites 4–6 in-place mutations in `src/typechecker/expressions.js`
  - Files: `src/typechecker/expressions.js`
  - Spec:
    - Remove in-place `IndexExpr`→`InstantiationExpr`, `CallExpr`→`TypeConversion`, and `expr.func = expr.func.expr` mutations.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; non-`_` assignment scan confirms zero structural mutations remain onto parsed AST nodes in `src/typechecker/`
  - Done when: all `12` structural AST mutations live in `Info`, zero AST mutations remain in `src/typechecker/`, and snapshot + `npm run check` pass
- [ ] Task 11: Add `GOFRONT_FREEZE_AST=check` checker-only freeze mode in `src/compiler.js` and `src/link/stdlib.js` (`checkGeneratedGo`)
  - Files: `src/compiler.js`, `src/link/stdlib.js`, `test/unit/compiler/freeze-ast.test.js`
  - Spec:
    - Support `process.env.GOFRONT_FREEZE_AST === "check"` in `src/compiler.js` (`compileFiles`, `compileDir`, `compileWasm`) and `src/link/stdlib.js` (`checkGeneratedGo`): deep-freeze `programs` before `checker.checkAll`, generated `codecs` before checking, and `ast` in `compileWasm`; then pass mutable `cloneAst(..., {}, seen)` copies with `info.cloneWithRemap(seen)` into `prepareLoweredPrograms` / `compileWasmModule`.
    - Keep `GOFRONT_FREEZE_AST=1` unchanged until `01-prep/09`.
    - Add `=check` coverage in `test/unit/compiler/freeze-ast.test.js`.
  - Test: `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/`; `node test/unit/run.js compiler/freeze-ast.test.js compiler/side-tables-json.test.js`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`; `npm run check`
  - Done when: parsed ASTs survive checking deep-frozen under `GOFRONT_FREEZE_AST=check` across `types/` and `language/`, `GOFRONT_FREEZE_AST=1` behavior stays intact for `01-prep/09`, and all unit/example snapshots and `npm run check` pass
