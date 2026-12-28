# JS Side Tables — Part 2B: Backend `_type` Migration & Dual-Write Drop — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-checker-info-and-lower-type-plan.md](02-js-checker-info-and-lower-type-plan.md) (Part 2A: `Info`, remapping seams, checker & lowering `_type`). Second of two `_type` plans: migrates all JS backend (`375` reads + `15` synthetics) and WASM backend (`246` reads + `7` writes + `57` synthetics) `_type` accesses into `Info` / `CodeGen._localTypes` using verified transform scripts for >50-site files and explicit before/after snippets for synthetic lifting, then drops temporary `node._type` dual-writes and fallbacks. Prerequisite for [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS and WASM backends with no change in behaviour or output.  

---

## Goal

Migrate every remaining AST `_type` read, write, and synthetic `{ _type }` literal in `src/backend/js/` and `src/backend/wasm/` to `CodeGen._typeOf` / `_setLocalType` and `FuncEmitter.typeOf` / `setType` / `info`, then drop all temporary `node._type` dual-writes in `src/typechecker/` and temporary `?? node?._type` fallbacks in `operand-text.js`, `init-order.js`, and `test/unit/side-tables-json.js`, with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero `._type =` writes, zero AST `._type` reads, and zero synthetic `_type:` object-literal keys remain anywhere in `src/` or `test/unit/side-tables-json.js`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Migrate all `_type` reads/writes/synthetics in `src/backend/js/` (`375`R + `15`S) and `src/backend/wasm/` (`246`R + `7`W + `57`S), then drop temporary `node._type` dual-writes & fallbacks | `src/backend/js/`, `src/backend/wasm/`, `src/typechecker/`, `test/unit/side-tables-json.js` | Completes `_type` migration with zero hand-editing of >50-site files |
| **Excluded: deferred** | `Info` core, remapping seams, checker/lowering `_type` | [02-js-checker-info-and-lower-type-plan.md](02-js-checker-info-and-lower-type-plan.md) | Completed in Part 2A (`01-prep/02`) |
| **Excluded: deferred** | Remaining `71` downstream annotations, `13` internal maps, `12` structural mutations, `=check` freeze | `01-prep/04`–`08` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `src/backend/js/` `_type` counts | `expressions.js`: `240` `._type` + `9` `_type:`; `statements.js`: `96` `._type` + `6` `_type:`; `index.js`: `18`; `type-info.js`: `18`; `templ.js`: `2`; `src/backend/js/stdlib/index.js`: `2` | Node regex count probe across `src/backend/js/` |
| `src/backend/wasm/` `_type` counts | `emit-exprs.js`: `82` `._type` + `9` `_type:`; `emit-builtins.js`: `38` + `4`; `emit-shared.js`: `2`; `src/backend/wasm/stdlib/simd.js`: `1`; `emit-stmts.js`: `65` + `25`; `emit.js`: `22` + `5`; `method-expr.js`: `11` + `10`; `variadic.js`: `2` + `2`; `index.js`: `6` + `2`; `globals.js`: `7` + `2`; `prescan.js`: `8`; `types.js`: `5`; `boundary.js`: `1`; `monomorph.js`: `3` | Node regex count probe across `src/backend/wasm/` |

---

## Approach

### 1. Architecture & Design Decisions
- **Scripted transform for >50-site files (Tasks 1, 2, 4, 6):** Instead of hand-editing 65–240 `._type` occurrences, run a throwaway Node script (never committed) tested on 5 pinned edge cases (`a._type`, `a.b?._type`, `this._type`, `{ _type: t }`, comments/strings) to rewrite `<expr>._type` / `<expr>?._type` → `this._typeOf(<expr>)` (JS) or `this.typeOf(<expr>)` (WASM), then lift the inline `{ _type: t }` synthetic literals by hand and verify the exact grep count reaches `0` plus `GOFRONT_OUTPUT_SNAPSHOT=verify`.
- **Per-compile WASM `Info`:** Add thin `typeOf(node)` / `setType(node, t)` methods on `FuncEmitter` (`src/backend/wasm/emit.js`) delegating to `this.info` (`this.checker.info`).

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Never mutate cached `PackageCache` `Info` in `CodeGen` (synthetic JS nodes register in `this._localTypes`).
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- Optional chaining (`a?.b?._type`): `this._typeOf(a?.b)` / `this.typeOf(a?.b)` returns `undefined` cleanly when the argument is `null`/`undefined`.
- Chained property access (`expr._type?.kind` vs `expr?._type.kind`): `this._typeOf(expr)?.kind` preserves null-safety when `expr` may be `null`.

---

## Implementation Tasks

- [ ] Task 1: Migrate `src/backend/js/expressions.js` (`240` `._type` reads + `9` `_type:` synthetics)
  - Files: `src/backend/js/expressions.js`
  - Spec:
    - Because this file has >50 sites, write a throwaway Node transform script (do not commit it), assert it on 5 inline fixture cases (`a._type` → `this._typeOf(a)`, `a.b?._type` → `this._typeOf(a.b)`, `expr?._type?.kind` → `this._typeOf(expr)?.kind`, `this._type` untouched, `// _type` comment and `"_type"` string untouched), run it on `src/backend/js/expressions.js`, and fix any complex multi-line receiver expressions by hand.
    - Lift all `9` synthetic `{ ..., _type: t }` literals into `this._setLocalType(node, t)`:
      - Before: `this.genExpr({ kind: "Ident", name, _type: t })`
      - After: `const synth = { kind: "Ident", name }; this._setLocalType(synth, t); this.genExpr(synth)`
    - Count check: `grep -c '\._type\b' src/backend/js/expressions.js` drops `240 → 0`; `grep -c '\b_type\s*:' src/backend/js/expressions.js` drops `9 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both grep count checks
  - Done when: both grep counts are `0` and snapshot + `npm run check` pass
- [ ] Task 2: Migrate `src/backend/js/statements.js` (`96` `._type` reads + `6` `_type:` synthetics)
  - Files: `src/backend/js/statements.js`
  - Spec:
    - Apply the same verified throwaway Node transform script (5 edge-case assertions) to rewrite all `96` `._type` reads to `this._typeOf(...)`.
    - Lift all `6` synthetic `{ ..., _type: t }` literals via `this._setLocalType(node, t)` (same before/after pattern as Task 1).
    - Count check: `grep -c '\._type\b' src/backend/js/statements.js` drops `96 → 0`; `grep -c '\b_type\s*:' src/backend/js/statements.js` drops `6 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both grep count checks
  - Done when: both grep counts are `0` and snapshot + `npm run check` pass
- [ ] Task 3: Migrate remaining 4 JS backend files (`40` reads) and drop `CodeGen._typeOf` fallback
  - Files: `src/backend/js/index.js`, `src/backend/js/type-info.js`, `src/backend/js/templ.js`, `src/backend/js/stdlib/index.js`
  - Spec:
    - Replace all `40` AST `._type` reads (`index.js` 18, `type-info.js` 18, `templ.js` 2, `src/backend/js/stdlib/index.js` 2) with `this._typeOf(node)` (or `info.typeOf(node)` in standalone helpers in `type-info.js` and `src/backend/js/stdlib/index.js`).
    - Remove the temporary `?? node?._type` fallback from `CodeGen.prototype._typeOf` in `src/backend/js/index.js`.
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' src/backend/js/` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check
  - Done when: count check is `0` across `src/backend/js/` and snapshot + `npm run check` pass
- [ ] Task 4: Add `FuncEmitter.typeOf`/`setType` (`emit.js`) and migrate `src/backend/wasm/emit-exprs.js` (`82` `._type` + `9` `_type:`)
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/emit-exprs.js`
  - Spec:
    - In `src/backend/wasm/emit.js`, add `typeOf(node) { return this.info.typeOf(node); }` and `setType(node, t) { this.info.setType(node, t); return node; }` on `FuncEmitter` (where `this.info = this.checker.info`).
    - In `src/backend/wasm/emit-exprs.js`, run the verified throwaway transform script (`<expr>._type` → `this.typeOf(<expr>)`), convert the `4` writes (`n._type = t` → `this.setType(n, t)`), and lift all `9` `{ ..., _type: t }` synthetics via `this.setType({ ... }, t)`.
    - Count check: `grep -c '\._type\b' src/backend/wasm/emit-exprs.js` drops `82 → 0`; `grep -c '\b_type\s*:' src/backend/wasm/emit-exprs.js` drops `9 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both grep count checks
  - Done when: both grep counts are `0` in `emit-exprs.js` and snapshot + `npm run check` pass
- [ ] Task 5: Migrate `src/backend/wasm/emit-builtins.js`, `emit-shared.js`, and `src/backend/wasm/stdlib/simd.js` (`41` reads + `4` synthetics)
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-shared.js`, `src/backend/wasm/stdlib/simd.js`
  - Spec:
    - Replace all `41` `._type` reads (`emit-builtins.js` 38, `emit-shared.js` 2, `src/backend/wasm/stdlib/simd.js` 1) with `this.typeOf(node)` / `info.typeOf(node)`, and lift the `4` `{ _type }` synthetics in `emit-builtins.js` via `this.setType({ ... }, t)`.
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' src/backend/wasm/emit-builtins.js src/backend/wasm/emit-shared.js src/backend/wasm/stdlib/simd.js` drops `45 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check
  - Done when: count check is `0` across these `3` files and snapshot + `npm run check` pass
- [ ] Task 6: Migrate `src/backend/wasm/emit-stmts.js` (`65` `._type` + `25` `_type:` synthetics)
  - Files: `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Run the verified throwaway transform script to rewrite all `65` `._type` reads to `this.typeOf(...)`.
    - Lift all `25` synthetic `{ ..., _type: t }` object literals using `this.setType(node, t)` (which returns `node`, keeping inline expressions compact):
      - Before: `this.emitExpr({ kind: "Ident", name: tmp, _type: elemType })`
      - After: `this.emitExpr(this.setType({ kind: "Ident", name: tmp }, elemType))`
    - Count check: `grep -c '\._type\b' src/backend/wasm/emit-stmts.js` drops `65 → 0`; `grep -c '\b_type\s*:' src/backend/wasm/emit-stmts.js` drops `25 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both grep count checks
  - Done when: both grep counts are `0` in `emit-stmts.js` and snapshot + `npm run check` pass
- [ ] Task 7: Migrate `src/backend/wasm/emit.js`, `method-expr.js`, and `variadic.js` (`35` reads/writes + `17` synthetics)
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/variadic.js`
  - Spec:
    - Replace all `._type` reads/writes (`emit.js` 22, `method-expr.js` 11, `variadic.js` 2) and lift all `17` `{ _type }` synthetics (`emit.js` 5, `method-expr.js` 10, `variadic.js` 2) using `this.typeOf` / `this.setType` (in `emit.js`) or `info.typeOf` / `info.setType` (in `method-expr.js`, `variadic.js`).
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' src/backend/wasm/emit.js src/backend/wasm/method-expr.js src/backend/wasm/variadic.js` drops `52 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check
  - Done when: count check is `0` across these `3` files and snapshot + `npm run check` pass
- [ ] Task 8: Migrate remaining 6 WASM files (`30` reads/writes + `4` synthetics)
  - Files: `src/backend/wasm/index.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/prescan.js`, `src/backend/wasm/types.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Replace all `._type` reads/writes (`index.js` 6, `globals.js` 7, `prescan.js` 8, `types.js` 5, `boundary.js` 1, `monomorph.js` 3) and lift the `4` `{ _type }` synthetics (`index.js` 2, `globals.js` 2) using `info.typeOf` / `info.setType` (ensuring `monomorph.js` re-checked clones write/read via `info`).
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' src/backend/wasm/` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check
  - Done when: count check is `0` across `src/backend/wasm/` and snapshot + `npm run check` pass
- [ ] Task 9: Drop temporary `node._type` dual-writes in `src/typechecker/` and `?? node?._type` fallbacks in `operand-text.js`, `init-order.js`, and `test/unit/side-tables-json.js`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/statements.js`, `src/typechecker/operand-text.js`, `src/typechecker/init-order.js`, `test/unit/side-tables-json.js`
  - Spec:
    - Remove all temporary `node._type = ...` dual-writes in `src/typechecker/assignability.js`, `constants.js`, `expressions.js`, and `statements.js`.
    - Remove temporary `?? node?._type` fallbacks in `src/typechecker/operand-text.js`, `src/typechecker/init-order.js`, and `test/unit/side-tables-json.js`.
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' src/ test/unit/side-tables-json.js` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the grep count check
  - Done when: count check is `0` across `src/` and `test/unit/side-tables-json.js`, and unit + example snapshots and `npm run check` pass
