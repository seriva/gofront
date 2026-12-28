# JS Side Tables — Part 4A: Structural Declaration & Literal Mutations — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) (Part 3C: zero `._x` AST annotation writes left in `src/typechecker/`). First of two sequential structural-mutation plans: this plan moves `8` of the `12` structural (non-`_`) AST mutations in `src/typechecker/` (Sites 9, 12, 10, 11, 1–2, 3, 7) into `Info` layer-by-layer; [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md) moves the remaining `4` sites (Sites 4, 5–6, 8) and enables `GOFRONT_FREEZE_AST=check`. Prerequisite for [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Eliminate `8` of the `12` structural (non-`_`) AST mutations in `src/typechecker/` — invalid `p.target = null` (site 9), folded `ArrayType.size` (site 12), alias `TypeDecl.type` struct expansion (site 10), alias `MethodDecl.recvType`/`recvPointer` (site 11), realized `BasicLit` (`_realizeComplexNode` site 1 and `true`/`false`/`nil` `Ident` site 2), unary `-0` `expr.op = "+"` (site 3), and restored struct field key `elem.key.name` (site 7) — by recording their rewritten semantics in `src/typechecker/info.js` (`Info`) and migrating readers layer-by-layer (**Add → Dual-write → Migrate by layer → Drop**), with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Sites 1–3, 7, and 9–12 no longer mutate parsed AST nodes anywhere in `src/typechecker/`.
- Every reader of `p.target`, `ArrayType.size`, alias `TypeDecl.type` / `MethodDecl.recvType` / `recvPointer`, `BasicLit`, normalized unary op, and struct field key across `src/typechecker/`, `src/lower/`, `src/link/`, `src/compiler.js`, `src/backend/js/`, and `src/backend/wasm/` consults `Info`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Structural AST mutations Sites 1–3, 7, and 9–12 → `src/typechecker/info.js` (`Info`) + exact reader migration by layer | `p.target = null`, folded `ArrayType.size`, `TypeDecl.type` struct expansion, `MethodDecl.recvType`/`recvPointer`, realized `BasicLit` (`true`/`false`/`nil`/complex), unary `-0` `expr.op = "+"`, `elem.key.name = elem.key._fieldName` | Makes declarations and literals immutable under `GOFRONT_FREEZE_AST=check`, matching Go `03-checker/01–02` 1:1 |
| **Excluded: runtime / platform** | Writes onto freshly synthesized nodes (`one.line`/`col`) and onto type objects (`t.underlying`, `fn.variadic`) | `src/typechecker/statements.js`, `src/typechecker/resolve.js` | Not parsed AST nodes |
| **Excluded: deferred** | `Info` infrastructure, `_type`, Families 1–8, and `13` checker-internal maps | `01-prep/02`–`06` | Completed in Parts 2A–3C |
| **Excluded: deferred** | Expression structural mutations Sites 4 (`IndexExpr`→`InstantiationExpr`), 5 (`CallExpr`→`TypeConversion`), 6 (callee paren unwrap), 8 (implicit struct conv), and `GOFRONT_FREEZE_AST=check` | [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md) | Split into Part 4B (`01-prep/08`) so each AST-kind rewrite migrates safely one layer at a time |
| **Excluded: deferred** | Lowering `LowerResult`, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md) | Lands after checker immutability is green |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Sites 9 & 12 (`p.target`, `ArrayType.size`) | `src/typechecker/index.js` mutates `p.target = null` on invalid `//gofront:target`; `src/typechecker/resolve.js` mutates `node.size = { kind: "BasicLit", ... }` on folded array lengths | Direct read & grep across `src/` on `971e3f21` |
| Sites 10 & 11 (`TypeDecl.type`, `MethodDecl.recvType`/`recvPointer`) | `src/typechecker/index.js` mutates `d.type = cloneStructTypeNode(target)` and `decl.recvType`/`recvPointer` for type aliases (`TypeDecl` 67 checks, `MethodDecl` 42 checks / 80 refs) | Direct read & grep across `src/` on `971e3f21` |
| Sites 1 & 2 (realized `BasicLit`) | `src/typechecker/constants.js` (`_realizeComplexNode`) and `src/typechecker/expressions.js` (`true`/`false`/`nil` `Ident` → `BasicLit`) mutate `kind`/`litKind`/`value`/`raw` and `delete expr.name`; `BasicLit` kind is checked across checker, lower, JS, and WASM files | Direct read & grep for `(===|!==|case)\s*"BasicLit"|BasicLit:` across `src/` |
| Sites 3 & 7 (unary `-0`, struct field key) | `src/typechecker/expressions.js` mutates `expr.op = "+"` on unary `-0` and `elem.key.name = elem.key._fieldName` on struct composite keys | Direct read & grep across `src/` on `971e3f21` |

---

## Approach

### 1. Architecture & Design Decisions
- **Add → Dual-write → Migrate by layer → Drop (Tasks 1–12):**
  - Task 1 adds the `7` per-kind rewrite `Map`s (`programTargets`, `arraySizes`, `expandedStructs`, `resolvedRecvs`, `realizedLits`, `normalizedOps`, `resolvedFieldKeys`) and camelCase accessors to `src/typechecker/info.js`.
  - Tasks 2–11 dual-write each mechanism in `src/typechecker/` and migrate readers strictly one layer per task (splitting WASM `BasicLit` into `emit-exprs.js` + `emit-stmts.js` vs the remaining 8 tiny 1–3-check files).
  - Task 12 drops all `8` temporary in-place mutations in `src/typechecker/`.
- **Explicit `null` override:** `hasProgramTarget(p)` distinguishes an explicit `null` override (invalid `//gofront:target`) from absence (`undefined`), so readers never fall back to the original invalid `p.target` string.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero in-place mutations for Sites 1–3, 7, and 9–12 remain in `src/typechecker/` after Task 12.
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- When `info.hasProgramTarget(p)` is `true` and `info.programTargetOf(p)` is `null`, readers must return `null` rather than falling back to `p.target`.
- For `BasicLit` checks, skip files that only construct synthetic `BasicLit` objects (e.g., `src/backend/wasm/module-emitter.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/natives.js`, `src/backend/wasm/variadic.js`).

---

## Implementation Tasks

- [ ] Task 1: Add structural rewrite `Map`s and accessors for Sites 1–3, 7, and 9–12 to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add per-kind `Map` fields (`programTargets`, `arraySizes`, `expandedStructs`, `resolvedRecvs`, `realizedLits`, `normalizedOps`, `resolvedFieldKeys`) and camelCase accessors (`hasProgramTarget`/`programTargetOf`/`setProgramTarget`, `arraySizeOf`/`setArraySize`, `expandedStructOf`/`setExpandedStruct`, `resolvedRecvOf`/`setResolvedRecv`, `realizedLitOf`/`setRealizedLit`, `normalizedOpOf`/`setNormalizedOp`, `resolvedFieldKeyOf`/`setResolvedFieldKey`).
    - `hasProgramTarget(p)` must distinguish explicit `null` from absence (`undefined`). Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip, `cloneWithRemap`, and explicit `null` `setProgramTarget(p, null)`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Sites 9 & 12 (`p.target`, `ArrayType.size`) — dual-write in `src/typechecker/` and migrate checker, `src/compiler.js`, and `src/link/stdlib.js`
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/expressions.js`, `src/compiler.js`, `src/link/stdlib.js`
  - Spec:
    - Dual-write `this.info.setProgramTarget(p, null)` (Site 9 in `src/typechecker/index.js`) and `this.info.setArraySize(node, foldedSizeNode)` (Site 12 in `src/typechecker/resolve.js`) alongside temporary AST mutations (dropped in Task 11).
    - Migrate `p.target` readers (`info?.hasProgramTarget(p) ? info.programTargetOf(p) : p.target`) and `ArrayType.size` readers (`info?.arraySizeOf(node) ?? node.size`) in these `5` files.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: checker, `src/compiler.js`, and `src/link/stdlib.js` consult `Info` for Sites 9 and 12, and snapshot + `npm run check` pass
- [ ] Task 3: Sites 9 & 12 — migrate `src/backend/js/` and `src/backend/wasm/` readers
  - Files: `src/backend/js/expressions.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/index.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Migrate `p.target` readers in `src/backend/wasm/boundary.js`, `index.js`, and `module-emitter.js` (`info?.hasProgramTarget(p) ? info.programTargetOf(p) : p.target`).
    - Migrate `ArrayType.size` readers in `src/backend/js/expressions.js` and `src/backend/wasm/monomorph.js` (`info?.arraySizeOf(node) ?? node.size`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: JS and WASM backends consult `Info` for Sites 9 and 12, and snapshot + `npm run check` pass
- [ ] Task 4: Sites 10 & 11 (alias `TypeDecl.type` & `MethodDecl.recvType`/`recvPointer`) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/index.js`, `src/typechecker/init-order.js`
  - Spec:
    - Dual-write `this.info.setExpandedStruct(d, clonedStruct)` (Site 10) and `this.info.setResolvedRecv(decl, { recvType, recvPointer })` (Site 11) alongside temporary AST mutations (dropped in Task 11).
    - Migrate checker and `src/typechecker/init-order.js` readers to consult `info?.expandedStructOf(d) ?? d.type` and `info?.resolvedRecvOf(d) ?? d`.
  - Test: `node test/unit/run.js language/init-order.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: checker and `init-order.js` consult `Info` for Sites 10 and 11, and snapshot + `npm run check` pass
- [ ] Task 5: Sites 10 & 11 — migrate `src/lower/` and `src/link/` readers
  - Files: `src/lower/index.js`, `src/lower/globals.js`, `src/lower/reachability.js`, `src/lower/bounds.js`, `src/lower/json-codecs.js`, `src/lower/ownership.js`, `src/link/type-names.js`, `src/link/wasm.js`
  - Spec:
    - Update every `TypeDecl.type` and `MethodDecl.recvType`/`recvPointer` reader across these `8` lowering and link files to consult `info?.expandedStructOf(d) ?? d.type` and `info?.resolvedRecvOf(d) ?? d`.
  - Test: `node test/unit/run.js compiler/lower.test.js compiler/link.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all lowering and link readers consult `Info` for Sites 10 and 11, and snapshot + `npm run check` pass
- [ ] Task 6: Sites 10 & 11 — migrate `src/backend/js/` and `src/backend/wasm/` readers
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/wasm/index.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/boundary.js`
  - Spec:
    - Update every `TypeDecl.type` and `MethodDecl.recvType`/`recvPointer` reader across these `6` backend files to consult `info` first.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: JS and WASM backend readers consult `Info` for Sites 10 and 11, and snapshot + `npm run check` pass
- [ ] Task 7: Sites 1 & 2 (realized `BasicLit`) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/const-fold.js`, `src/typechecker/init-order.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`
  - Spec:
    - Dual-write `this.info.setRealizedLit(node, { kind: "BasicLit", litKind, value, raw })` in `_realizeComplexNode` (`src/typechecker/constants.js`) and `true`/`false`/`nil` `Ident` realization (`src/typechecker/expressions.js`) alongside temporary in-place mutations (dropped in Task 11).
    - Update all `BasicLit` checks across these `6` checker files to unwrap via `info?.realizedLitOf(node) ?? node`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: `realizedLitOf` is dual-written, checker `BasicLit` checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 8: Sites 1 & 2 — migrate `src/lower/` and `src/backend/js/` readers
  - Files: `src/lower/bounds.js`, `src/lower/functions.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`
  - Spec:
    - Update all `BasicLit`/`Ident` checks in these `4` files to unwrap via `info?.realizedLitOf(node) ?? node`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: lowering and JS backend `BasicLit` checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 9: Sites 1 & 2 — migrate `BasicLit` checks in `src/backend/wasm/emit-exprs.js` (`14` checks) and `src/backend/wasm/emit-stmts.js` (`7` checks)
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Add a helper `litOf(node) { return this.info?.realizedLitOf(node) ?? node; }` on `FuncEmitter` (`src/backend/wasm/emit-exprs.js` / `emit-stmts.js` readers) and apply it to every `BasicLit` check that can see a realized `true`/`false`/`nil` or complex literal:
      - `src/backend/wasm/emit-exprs.js` (`14` checks): all `NIL` checks, `case "BasicLit"` switches (expression emit & constant extractors), unary `-` operand check, and `INT`/shift checks (`STRING`-only checks cannot be realized `true`/`false`/`nil`/complex, but using `litOf` uniformly keeps the rule simple).
      - `src/backend/wasm/emit-stmts.js` (`7` checks): `case "BasicLit"`, untyped/literal pure check, index/loop-bound `INT` checks.
    - Before/after example: `if (expr.kind === "BasicLit" && expr.litKind === "NIL")` → `const lit = this.litOf(expr); if (lit.kind === "BasicLit" && lit.litKind === "NIL")`.
    - Count check: all `21` `=== "BasicLit"` / `!== "BasicLit"` / `case "BasicLit"` checks in `emit-exprs.js` (14) and `emit-stmts.js` (7) consult `realizedLitOf` first.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `21` `BasicLit` checks in `emit-exprs.js` and `emit-stmts.js` consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 10: Sites 1 & 2 — migrate `BasicLit` checks in the remaining `8` WASM files (`13` checks total)
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/index.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/prescan.js`, `src/backend/wasm/stdlib/simd.js`, `src/backend/wasm/types.js`
  - Spec:
    - Exact per-file classification (`13` checks total — unwrap via `const lit = info?.realizedLitOf(node) ?? node`):
      - Realized-literal-sensitive (`NIL`/`BOOL`/generic `BasicLit`, `8` checks): `boundary.js` (1 generic `BasicLit`), `globals.js` (2 generic `BasicLit`), `method-expr.js` (1 `NIL`), `prescan.js` (1 `NIL` + 1 `STRING`), `types.js` (1 `BOOL`), `src/backend/wasm/stdlib/simd.js` (3 `INT`/generic `BasicLit`).
      - `STRING`-only controls (`3` checks, wrap uniformly for consistency): `emit-builtins.js` (1 `STRING`), `index.js` (2 `STRING`).
      - Skip files that only construct synthetic `BasicLit` objects (`module-emitter.js`, `monomorph.js`, `natives.js`, `variadic.js`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `13` remaining WASM `BasicLit` checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 11: Sites 3 & 7 (unary `-0` `expr.op` & struct `elem.key.name`) — dual-write in `src/typechecker/expressions.js` and migrate all readers
  - Files: `src/typechecker/expressions.js`, `src/lower/ownership.js`, `src/backend/js/expressions.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Dual-write `this.info.setNormalizedOp(expr, "+")` (Site 3) and `this.info.setResolvedFieldKey(elem.key, elem.key._fieldName)` (Site 7) alongside temporary AST writes (dropped in Task 12).
    - Migrate unary-op and struct `KeyValueExpr` field-key readers across these `5` files to consult `info?.normalizedOpOf(expr) ?? expr.op` and `info?.resolvedFieldKeyOf(el.key) ?? el.key.name`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all unary-op and field-key readers consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 12: Drop temporary in-place AST mutations for Sites 1–3, 7, and 9–12 in `src/typechecker/`
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`
  - Spec:
    - Remove all `8` in-place AST mutations (`p.target = null`, `node.size = ...`, `d.type = ...`, `decl.recvType`/`recvPointer`, `_realizeComplexNode` and `true`/`false`/`nil` `kind`/`litKind`/`value`/`raw`/`delete expr.name`, `expr.op = "+"`, `elem.key.name = ...`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`; grep confirms Sites 1–3, 7, and 9–12 no longer mutate parsed AST nodes
  - Done when: Sites 1–3, 7, and 9–12 live exclusively in `Info`, and unit + example snapshots and `npm run check` pass
