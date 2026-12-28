# JS Side Tables — Part 4: Checker Structural Mutations & `=check` Freeze — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [03-js-checker-annotations-plan.md](03-js-checker-annotations-plan.md) (Part 3: zero `._x` AST annotation writes left in `src/typechecker/`). Third and final checker side-table plan: moves all `12` structural (non-`_`) AST mutations in `src/typechecker/` into `Info` (one cohesive mechanism per task so every `kind` switch across `typechecker`, `lower`, `backend/js`, and `backend/wasm` is audited safely) and turns on `GOFRONT_FREEZE_AST=check`. Prerequisite for [05-js-lowering-and-backend-side-tables-plan.md](05-js-lowering-and-backend-side-tables-plan.md), [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md), and the `check` parity stage of [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Eliminate all `12` structural (non-`_`) AST mutations in `src/typechecker/` (user decision 2026-12-26) by recording their rewritten semantics in `src/typechecker/info.js` (`Info`) and updating every reader across `src/typechecker/`, `src/lower/`, `src/backend/`, `src/link/`, and `src/compiler.js`, then add `GOFRONT_FREEZE_AST=check` so parsed ASTs survive checking deep-frozen with zero mutations and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero structural (non-`_`) AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/` (confirmed by non-`_` assignment scan).
- `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` and `node test/unit/run.js compiler/freeze-ast.test.js compiler/side-tables-json.test.js` pass (parsed ASTs survive `checker.checkAll`, `checkGeneratedGo`, and `compileWasm`'s `checker.check` deep-frozen; lowering runs on a mutable clone with remapped `Info` under `=check` until `01-prep/05` enables full-pipeline `GOFRONT_FREEZE_AST=1`).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All `12` structural (non-`_`) AST mutations in `src/typechecker/` → `src/typechecker/info.js` (`Info`) + every downstream reader | `p.target = null`, folded `ArrayType.size`, `TypeDecl.type` struct expansion, `MethodDecl.recvType`/`recvPointer`, realized `BasicLit` (`true`/`false`/`nil`/complex), unary `-0` `expr.op = "+"`, `elem.key.name = elem.key._fieldName`, `IndexExpr`→`InstantiationExpr`, `CallExpr`→`TypeConversion`, paren unwrap `expr.func = expr.func.expr`, implicit struct `TypeConversion` | Makes parsed ASTs truly immutable under `GOFRONT_FREEZE_AST=check`, matching Go `03-checker/01–02` 1:1 |
| **In scope: core** | Checker-only freeze mode `GOFRONT_FREEZE_AST=check` in `src/compiler.js` and `src/link/stdlib.js` (`checkGeneratedGo`), cloning with `info.cloneWithRemap(seen)` before lowering | `src/compiler.js`, `src/link/stdlib.js`, `test/unit/compiler/freeze-ast.test.js` | Proves zero checker AST mutations before lowering refactor starts |
| **Excluded: runtime / platform** | Writes onto freshly synthesized nodes (`statements.js:512-513` `node.line`/`col` on synthetic `one`) and onto type objects (`resolve.js:1119,1139` `t.underlying`, `fn.variadic`) | `src/typechecker/{statements,resolve}.js` | Not parsed AST nodes |
| **Excluded: deferred** | `Info` infrastructure, `_type`, remaining `71` downstream annotations, and `13` checker-internal maps | [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md), [03-js-checker-annotations-plan.md](03-js-checker-annotations-plan.md) | Completed in Parts 2–3 (`01-prep/02`–`03`) |
| **Excluded: deferred** | Lowering `LowerResult`, copy-on-write lowering, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [05-js-lowering-and-backend-side-tables-plan.md](05-js-lowering-and-backend-side-tables-plan.md) | Lands after checker immutability is green |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| All `12` structural (non-`_`) AST mutations in `src/typechecker/` | `12` sites rewrite parsed AST properties directly and throw `TypeError: Cannot assign to read only property` under `GOFRONT_FREEZE_AST=check`: (1) `src/typechecker/constants.js:664-669` (`_realizeComplexNode`: `kind`/`litKind`/`value`/`raw`), (2) `src/typechecker/expressions.js:359-360` (`true`/`false`/`nil` `Ident` → `BasicLit`), (3) `src/typechecker/expressions.js:881` (`expr.op = "+"` on unary `-0`), (4) `src/typechecker/expressions.js:1511-1513,1816-1818` (`IndexExpr` → `InstantiationExpr`), (5) `src/typechecker/expressions.js:3118-3122` (`CallExpr` → `TypeConversion`), (6) `src/typechecker/expressions.js:3149` (`expr.func = expr.func.expr` paren unwrap), (7) `src/typechecker/expressions.js:4002` (`elem.key.name = elem.key._fieldName`), (8) `src/typechecker/assignability.js:1770-1780` (in-place implicit struct `TypeConversion`), (9) `src/typechecker/index.js:928` (`p.target = null` on invalid `//gofront:target`), (10) `src/typechecker/index.js:1415` (`d.type = cloneStructTypeNode(target)`), (11) `src/typechecker/index.js:2201-2202,2213` (`decl.recvType`/`recvPointer` alias method receiver), and (12) `src/typechecker/resolve.js:947` (`node.size = { kind: "BasicLit", ... }` folded array length). Controls: `statements.js:512-513` (`node.line`/`col`) writes to fresh `one`; `resolve.js:1119,1139` mutate type objects | Direct read of all 12 sites + non-`_` assignment scan across `src/typechecker/*.js` on `971e3f21` |
| Downstream `kind`-check blast radius | Each AST-kind rewrite touches a wide set of switches across all layers: `BasicLit` (`76` checks: `backend/wasm` 41, `backend/js` 7, `typechecker` 20, `lower` 3), `IndexExpr` (`75` checks) + `InstantiationExpr` (`34` refs), `CallExpr` (`95` checks) + `TypeConversion` (`27` refs), `TypeDecl` (`67` checks) + `MethodDecl` (`42` checks, `80` `recvType`/`recvPointer` refs), `ArrayType` (`27` checks). Separating these into one mechanism per task prevents cross-layer missed branches | Node AST kind-check & property-reference probe across `src/` on `971e3f21` |
| Checker-stage freeze (`GOFRONT_FREEZE_AST=check`) | In `src/compiler.js:1633-1667`, `prepareLoweredPrograms` runs right after `checker.checkAll` and `checkGeneratedGo` and mutates `rootPrograms` in place until `01-prep/05`; `GOFRONT_FREEZE_AST=1` therefore throws in lowering even with zero checker writes. Verifying checker immutability here requires `GOFRONT_FREEZE_AST=check` (freeze `programs` before `checker.checkAll`, freeze `codecs` before checking in `checkGeneratedGo`, and freeze `ast` in `compileWasm`; then pass mutable `cloneAst(..., {}, seen)` copies with `info.cloneWithRemap(seen)` into `prepareLoweredPrograms` / `compileWasmModule`, leaving `=1` for `01-prep/05`) | Direct read of `src/compiler.js:460-504,1628-1675,1864-1909`, `src/link/stdlib.js:810-835`, `test/unit/compiler/freeze-ast.test.js:170-207` on `971e3f21` |

---

## Approach

### 1. Architecture & Design Decisions
- **One cohesive mechanism per task (Tasks 1–7):** Rather than mixing multiple AST-kind rewrites into one commit, each structural rewrite gets its own focused `Info` accessor and dedicated task:
  - Task 1: `programTargetOf(program)` (site 9) + `arraySizeOf(arrayTypeNode)` (site 12).
  - Task 2: `expandedStructOf(typeDecl)` (site 10) + `resolvedRecvOf(methodDecl)` (site 11) — the two type-alias declaration rewrites.
  - Task 3: `realizedLitOf(node)` (sites 1 & 2: `true`/`false`/`nil` `Ident` and `_realizeComplexNode`) — audits all `BasicLit`/`Ident` checks in one focused pass.
  - Task 4: `normalizedOpOf(unaryExpr)` (site 3: unary `-0`) + `resolvedFieldKeyOf(ident)` (site 7: `elem.key.name = elem.key._fieldName`).
  - Task 5: `instantiationOf(indexExpr)` (site 4: `IndexExpr` → `InstantiationExpr`) — audits `IndexExpr`/`InstantiationExpr` switches in isolation.
  - Task 6: `callAsConversionOf(callExpr)` (site 5: `CallExpr` → `TypeConversion`) + `unwrappedFuncOf(callExpr)` (site 6: paren unwrap) — audits `CallExpr`/`TypeConversion` switches in isolation.
  - Task 7: `implicitStructConvOf(expr)` (site 8: `assignability.js:1770-1780`) — replaces the `Object.assign` in-place wrapper with a clean `Info` record read at emit/lowering boundaries.
- **Checker-stage freeze mode (`GOFRONT_FREEZE_AST=check`, Task 8):** Freezes parsed `programs` before `checker.checkAll`, generated `codecs` before checking in `checkGeneratedGo`, and `ast` in `compileWasm`, then passes mutable `cloneAst(..., {}, seen)` copies with `info.cloneWithRemap(seen)` into `prepareLoweredPrograms` / `compileWasmModule` so `types/` and `language/` run end-to-end while lowering still mutates ASTs; `01-prep/05` removes the clone when full `GOFRONT_FREEZE_AST=1` passes.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero structural AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/` after Task 7.
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- Generated Go codecs (`checkGeneratedGo` in `src/link/stdlib.js:810-835`): under `GOFRONT_FREEZE_AST=check`, generated codec ASTs are also frozen right before `checker.checkAll([ast])` so codec checking cannot hide checker AST mutations.
- `GOFRONT_FREEZE_AST=1` behavior stays unchanged until `01-prep/05` (so `test/unit/compiler/freeze-ast.test.js` keeps passing for both `=1` and the new `=check` tests).
- Nested/chained conversions (e.g. an implicit struct conversion on a `CallExpr` or realized `Ident`): `implicitStructConvOf(expr)` wraps the inner expression's evaluation cleanly without losing the underlying node's `Info` entries.

---

## Implementation Tasks

- [ ] Task 1: Move `p.target = null` (site 9, `index.js:928`) and folded `ArrayType.size` (site 12, `resolve.js:947`) into `Info` (`programTargetOf`, `arraySizeOf`) and update all readers
  - Files: `src/typechecker/{info,index,resolve}.js`, `src/compiler.js`, `src/lower/*.js`, `src/backend/{js,wasm}/*.js`, `src/link/*.js` (exact readers of `p.target` and `ArrayType.size`)
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms sites 9 and 12 no longer mutate parsed AST nodes
  - Done when: `p.target` validation and folded array lengths live in `Info` and snapshot + `npm run check` pass
- [ ] Task 2: Move type-alias struct expansion `d.type = cloneStructTypeNode(target)` (site 10, `index.js:1415`) and alias method receiver `decl.recvType`/`recvPointer` (site 11, `index.js:2201-2202,2213`) into `Info` (`expandedStructOf`, `resolvedRecvOf`) and update all readers
  - Files: `src/typechecker/{info,index,init-order}.js`, `src/lower/*.js`, `src/backend/{js,wasm}/*.js`, `src/link/*.js` (exact readers of `TypeDecl.type` and `MethodDecl.recvType`/`recvPointer`)
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms sites 10 and 11 no longer mutate parsed AST nodes
  - Done when: alias struct bodies and alias method receivers live in `Info` and snapshot + `npm run check` pass
- [ ] Task 3: Move realized literals (`true`/`false`/`nil` `Ident` → `BasicLit` site 2, `expressions.js:359-360`, and `_realizeComplexNode` site 1, `constants.js:664-669`) into `Info` (`realizedLitOf`) and update all `BasicLit`/`Ident` readers
  - Files: `src/typechecker/{info,constants,expressions,const-fold,assignability,init-order,resolve,statements}.js`, `src/lower/{bounds,functions}.js`, `src/backend/{js,wasm}/*.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms sites 1 and 2 no longer mutate `kind`/`litKind`/`value`/`raw` or `delete expr.name`
  - Done when: `true`/`false`/`nil` and realized complex literals keep their parsed AST untouched, every `BasicLit`/`Ident` consumer consults `realizedLitOf`, and snapshot + `npm run check` pass
- [ ] Task 4: Move unary `-0` normalization `expr.op = "+"` (site 3, `expressions.js:881`) and restored struct field key `elem.key.name = elem.key._fieldName` (site 7, `expressions.js:4002`) into `Info` (`normalizedOpOf`, `resolvedFieldKeyOf`) and update all readers
  - Files: `src/typechecker/{info,expressions}.js`, `src/lower/*.js`, `src/backend/{js,wasm}/*.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms sites 3 and 7 no longer mutate `expr.op` or `elem.key.name`
  - Done when: normalized unary ops and restored field keys live in `Info` and snapshot + `npm run check` pass
- [ ] Task 5: Move `IndexExpr` → `InstantiationExpr` (site 4, `expressions.js:1511-1513,1816-1818`) into `Info` (`instantiationOf`) and update all `IndexExpr`/`InstantiationExpr` readers
  - Files: `src/typechecker/{info,expressions,assignability,operand-text,resolve}.js`, `src/lower/local-types.js`, `src/backend/{js,wasm}/*.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms site 4 no longer mutates `expr.kind` on `IndexExpr`
  - Done when: generic instantiations parsed as `IndexExpr` resolve cleanly through `info.instantiationOf(node)` across all layers and snapshot + `npm run check` pass
- [ ] Task 6: Move `CallExpr` → `TypeConversion` (site 5, `expressions.js:3118-3122`) and call-callee paren unwrap `expr.func = expr.func.expr` (site 6, `expressions.js:3149`) into `Info` (`callAsConversionOf`, `unwrappedFuncOf`) and update all `CallExpr`/`TypeConversion` readers
  - Files: `src/typechecker/{info,expressions,constants,assignability,index,operand-text}.js`, `src/lower/*.js`, `src/backend/{js,wasm}/*.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms sites 5 and 6 no longer mutate `CallExpr` nodes
  - Done when: type conversions parsed as `CallExpr` and parenthesized callees resolve cleanly through `Info` across all layers and snapshot + `npm run check` pass
- [ ] Task 7: Move implicit struct `TypeConversion` (`Object.assign(operand, ...)` site 8, `assignability.js:1770-1780`) into `Info` (`implicitStructConvOf`) and update all readers
  - Files: `src/typechecker/{info,assignability}.js`, `src/lower/*.js`, `src/backend/{js,wasm}/*.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; non-`_` assignment scan confirms zero structural mutations remain onto parsed AST nodes in `src/typechecker/`
  - Done when: all `12` structural AST mutations live in `Info`, zero AST mutations remain in `src/typechecker/`, and snapshot + `npm run check` pass
- [ ] Task 8: Add `GOFRONT_FREEZE_AST=check` checker-only freeze mode in `src/compiler.js` and `src/link/stdlib.js` (`checkGeneratedGo`), cloning with `info.cloneWithRemap(seen)` before lowering, and verify full checker immutability
  - Files: `src/compiler.js`, `src/link/stdlib.js`, `test/unit/compiler/freeze-ast.test.js`
  - Test: `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/`; `node test/unit/run.js compiler/freeze-ast.test.js compiler/side-tables-json.test.js`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`; `npm run check`
  - Done when: parsed ASTs survive checking deep-frozen under `GOFRONT_FREEZE_AST=check` across `types/` and `language/`, `GOFRONT_FREEZE_AST=1` behavior stays intact for `01-prep/05`, and all unit/example snapshots and `npm run check` pass
