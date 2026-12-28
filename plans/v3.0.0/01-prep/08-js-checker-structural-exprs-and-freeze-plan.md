# JS Side Tables — Part 4B: Structural Expression Mutations & `=check` Freeze — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md) (Part 4A: Sites 1–3, 7, and 9–12). Second of two sequential structural-mutation plans and final checker side-table plan: moves the remaining `4` structural AST mutations in `src/typechecker/` (Site 4 `IndexExpr`→`InstantiationExpr` at 2 sites, Site 5 predeclared `CallExpr`→`TypeConversion`, Site 6 emitter-backed stdlib callee unwrap `expr.func = expr.func.expr`, Site 8 implicit struct `TypeConversion` in `_markStructCopy`) into `Info` layer-by-layer and enables `GOFRONT_FREEZE_AST=check`. Prerequisite for [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md), and the `check` parity stage of [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Eliminate the remaining `4` structural (non-`_`) AST mutations in `src/typechecker/` — `IndexExpr`→`InstantiationExpr` (`2` sites, site 4), predeclared `CallExpr`→`TypeConversion` (site 5), emitter-backed stdlib instantiation callee unwrap `expr.func = expr.func.expr` (site 6), and implicit struct `TypeConversion` `Object.assign` in `_markStructCopy` (site 8) — by recording their rewritten semantics in `src/typechecker/info.js` (`Info`) and migrating every verified reader layer-by-layer (**Add → Dual-write → Migrate by layer → Drop**), then add `GOFRONT_FREEZE_AST=check` so parsed ASTs survive checking (`checker.checkAll`, `checkGeneratedGo`, and `compileWasm`'s `checker.check`) deep-frozen with zero mutations and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero structural (non-`_`) AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/`, confirmed by the Task 10 mutation scan (`0` hits).
- `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` and `node test/unit/run.js compiler/freeze-ast.test.js compiler/side-tables-json.test.js` pass (parsed ASTs survive `checker.checkAll`, `checkGeneratedGo`'s `checker.checkAll([ast])`, and `compileWasm`'s `checker.check` deep-frozen; under `=check`, `compileOwnUnit` clones with `info.cloneWithRemap(seen)` before `checkGeneratedGo`/lowering, `checkGeneratedGo` clones with `remapInPlace` after checking, and `compileWasm` clones before `compileWasmModule`, until `01-prep/09` enables full-pipeline `GOFRONT_FREEZE_AST=1`).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Expression structural AST mutations Sites 4, 5–6, and 8 → `src/typechecker/info.js` (`Info`) + exact reader migration by layer (plus retiring `moveNode` & `_astImplicitStructConv` in `_markStructCopy`) | `IndexExpr`→`InstantiationExpr` (`2` sites), predeclared `CallExpr`→`TypeConversion`, emitter-backed stdlib callee unwrap `expr.func = expr.func.expr` (`slices.Sort[[]int](xs)`), implicit struct `TypeConversion` (`Object.assign` in `_markStructCopy`) | Completes checker AST immutability under `GOFRONT_FREEZE_AST=check`, matching Go `03-checker/01–02` 1:1 |
| **In scope: core** | Checker-only freeze mode `GOFRONT_FREEZE_AST=check` in `src/compiler.js` (`compileOwnUnit`, `compileWasm`) and `src/link/stdlib.js` (`checkGeneratedGo`), cloning with `Info` remap before lowering/generator writes | `src/compiler.js`, `src/link/stdlib.js`, `test/unit/compiler/freeze-ast.test.js` | Proves zero checker AST mutations before lowering refactor starts |
| **Excluded: runtime / platform** | Writes onto freshly synthesized nodes (`statements.js:512-513` `node.line`/`col`), writes onto type objects (`index.js:2291` `base.methods`, `host-func.js:202` `delete go.minArgs`, `src/typechecker/stdlib/shared.js:44`), and pre-checker passes | `src/typechecker/statements.js`, `src/typechecker/host-func.js`, `src/typechecker/stdlib/shared.js`, `src/lower/local-types.js` (already handles both `InstantiationExpr` and `IndexExpr` pre-checker) | Not post-check parsed AST mutations |
| **Excluded: deferred** | `Info` infrastructure, `_type`, Families 1–8, `13` checker-internal maps, and Sites 1–3, 7, 9–12 | `01-prep/02`–`07` | Completed in Parts 2A–4A |
| **Excluded: deferred** | Lowering `LowerResult` (`_genEntry`, `_boxTypeParam`, etc.), copy-on-write lowering, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md) | Lands after checker immutability is green |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `fb1929ae` (2026-12-28; re-audited after `01-prep/01` PR #487 merged at `754583fb`). Full non-`_` write/delete scan of `src/typechecker/` confirms Sites 1–12 are the complete set of parsed-AST structural mutations in `src/typechecker/`.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Site 4 (`IndexExpr` → `InstantiationExpr`, `2` sites) | `src/typechecker/expressions.js` mutates `expr.kind = "InstantiationExpr"; expr.typeArgs = [typeArg]; delete expr.index;` at **two** sites: L1511–1513 (`Box[*int]` generic type ref) and L1816–1818 (`_genericFuncValueAsInstantiation` for `Id[int]` value). Readers across `8` post-check files: `typechecker/` (`expressions.js` 11, `assignability.js` 1, `operand-text.js` 1, `resolve.js` 2), `backend/js/` (`expressions.js` 8, `index.js` 1, `type-info.js` 1), `backend/wasm/monomorph.js` (7). Passing control: `src/lower/local-types.js:280` runs pre-checker and already checks `InstantiationExpr \|\| IndexExpr` | Non-parser `InstantiationExpr` & non-`_` write scan across `src/` on `fb1929ae` |
| Site 5 (predeclared `CallExpr` → `TypeConversion`) | `src/typechecker/expressions.js:3118-3123` mutates `int(x)`/`string(x)`/`any(x)`/`error(x)` `CallExpr` into `TypeConversion` (`delete expr.func; delete expr.args; expr.kind = "TypeConversion"; expr.targetType = ...; expr.expr = arg;`) and calls `_checkTypeConversion(expr, scope)` (which does NOT set `_isTypeConversion`). Once `expr.kind` stays `"CallExpr"`, every `CallExpr && !isTypeConversion` check across `12+` files would misclassify it as a function call unless `Info.isTypeConversion(node)` includes `callAsConversions.has(node)` AND conversion dispatch checks `callAsConversionOf(node)` BEFORE `isTypeConversion(node)` (which reads `conversionTargetTypeOf` + `args[0]`) | Non-parser `TypeConversion` & `expressions.js:2171,3118` audit on `fb1929ae` |
| Site 6 (emitter-backed stdlib callee unwrap) | `src/typechecker/expressions.js:3144-3149` mutates `expr.func = expr.func.expr` when `expr.func` is a non-generic `InstantiationExpr` wrapping a `SelectorExpr` (`slices.Sort[[]int](xs)` → `slices.Sort(xs)` — NOT a paren unwrap!). Readers inspecting `call.func` for stdlib/selector calls: `src/typechecker/expressions.js` (L3046, 3370–3378, 3517), `src/lower/functions.js:330`, `src/lower/reachability.js:478`, `src/backend/js/expressions.js:2123,3213,3222,3369-3467`, `src/backend/js/stdlib/index.js:77`, `src/backend/js/type-info.js:121,254`, `src/backend/wasm/emit-builtins.js:1118,1473,1534`, `src/backend/wasm/variadic.js:21`, `src/backend/wasm/natives.js:313` | Direct read of `src/typechecker/expressions.js:3142-3150` & `call.func` probe across `src/` on `fb1929ae` |
| Site 8 (implicit struct `TypeConversion` in `_markStructCopy`) | `src/typechecker/assignability.js:1754-1785` (`_markStructCopy`) overwrites `operand` in place via `delete operand[k]; Object.assign(operand, { kind: "TypeConversion", targetType: typeNode, expr: inner, ... })`. Once `operand` keeps its original `kind` (e.g. `Ident`), `_isAddressableExpr(operand)` (`backend/js/expressions.js:1295`) would return `true` and cause `genValueExpr` to double-clone with the wrong `source` type unless `_isAddressableExpr` returns `false` on `implicitStructConvOf`; switching to `setImplicitStructConv` also retires `moveNode(operand, inner)` (`01-prep/04`) and `_astImplicitStructConv` (`01-prep/06`) | Direct read of `assignability.js:1754-1785`, `backend/js/expressions.js:1295,1325`, and `backend/wasm/emit-exprs.js:88-120` on `fb1929ae` |
| Checker-stage freeze (`GOFRONT_FREEZE_AST=check`) | In `src/compiler.js:1633-1645` (`compileOwnUnit`), `checkGeneratedGo(programs, ...)` runs immediately after `checker.checkAll(programs)` and invokes `generateJsonCodecs`/`generateFmtFormatters`/`generateErrorsAs`, which still write lowering tags (`_genEntry`, `_boxTypeParam`) onto `programs` until `01-prep/09`. Under `GOFRONT_FREEZE_AST=check`, `compileOwnUnit` must freeze `programs` before `checker.checkAll`, then clone into mutable `programs` with `info.cloneWithRemap(seen)` BEFORE `checkGeneratedGo`; `checkGeneratedGo` (`src/link/stdlib.js:833`) must freeze `[ast]` before `checker.checkAll([ast])` and clone with `remapInPlace` after; `compileWasm` (`src/compiler.js:1869-1881`) must freeze `ast` before `checker.check(ast)` and pass a mutable clone with remapped `Info` into `compileWasmModule` | Direct read of `src/compiler.js:458-505,1625-1685,1860-1905`, `src/link/stdlib.js:753-845`, and `test/unit/compiler/freeze-ast.test.js` on `fb1929ae` |

---

## Approach

### 1. Architecture & Design Decisions
- **Add → Dual-write → Migrate by layer → Drop (Tasks 1–10):**
  - Task 1 adds `instantiations`, `callAsConversions`, `unwrappedFuncs`, and `implicitStructConvs` `Map`s and camelCase accessors to `src/typechecker/info.js`, and defines `isTypeConversion(node)` to return `Boolean(node && (this.typeConversions.get(node) || this.callAsConversions.has(node)))` so all `CallExpr && !isTypeConversion` checks treat Site 5 conversions consistently by construction.
  - Tasks 2–7 dual-write Sites 4, 5, and 6 in `src/typechecker/expressions.js` and migrate every verified reader strictly one layer per task (`typechecker` → `lower` → `backend/js` → `backend/wasm`).
  - Tasks 8–9 split Site 8 (`implicitStructConvOf`) cleanly across JS (`genExpr` recursion-guard wrapper + `_isAddressableExpr` guard first) and WASM (`emitExpr` recursion-guard wrapper + replacing `Object.assign` in `src/typechecker/assignability.js` `_markStructCopy` and retiring `_astImplicitStructConv`).
  - Task 10 drops all temporary Sites 4–6 in-place mutations in `src/typechecker/expressions.js`.
- **Site 4 (`instantiations`) shape & `IndexExpr` dispatch:** Store `{ expr: expr.expr, typeArgs: [typeArg] }` in `instantiations`. Any `switch (node.kind)` that can see a Site 4 node (`typechecker/expressions.js`, `backend/js/expressions.js`, `backend/js/type-info.js`, `backend/wasm/monomorph.js`) checks `info?.instantiationOf(node)` BEFORE matching `IndexExpr`, while keeping the original `node` for `Info` metadata lookups (`typeArgsOf`, `genericFnTypeOf`, `typeOf`).
- **Site 5 (`callAsConversions`) dispatch priority:** Because `isTypeConversion(node)` returns `true` for both `MyInt(x)` (`typeConversions` + `conversionTargetTypeOf` + `args[0]`) and `int(x)` (`callAsConversions` + `{ targetType, expr }`), every conversion-handling site (`_checkTypeConversion`, `genExpr`/`genCall`, `type-info.js`, `_emitRawExpr`/`emitCallExpr`, `constants.js`, `fmt-formatters.js`) checks `callAsConversionOf(node)` FIRST and dispatches it through the `TypeConversion` path (passing original `node` for `Info` metadata lookups such as `typeOf`, `constOf`, `typedComplexConstOf`).
- **Checker-stage freeze mode (`GOFRONT_FREEZE_AST=check`, Task 11):** Deep-freezes parsed ASTs strictly across the checker boundary (`checker.checkAll(programs)` in `compileOwnUnit`, `checker.checkAll([ast])` in `checkGeneratedGo`, and `checker.check(ast)` in `compileWasm`), cloning into mutable ASTs with remapped `Info` before generator/lowering passes until `01-prep/09` enables full-pipeline `GOFRONT_FREEZE_AST=1`.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero structural AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/` after Task 10.
- `GOFRONT_FREEZE_AST=1` behavior stays unchanged until `01-prep/09` (so existing `freeze-ast.test.js` `=1` tests remain green).
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- Nested/chained conversions (e.g. an implicit struct conversion on a `CallExpr` or realized `Ident`): `implicitStructConvOf(expr)` wraps the inner expression's evaluation cleanly using a `Set` recursion guard (`_activeImplicitConv`) so re-entering `genExpr`/`emitExpr` on `expr` evaluates the inner expression without infinite recursion.
- Addressability of Site 8 operands in JS (`_isAddressableExpr` in `src/backend/js/expressions.js:1295`): return `false` when `this.info?.implicitStructConvOf(this._infoNode(e))` is truthy so `genValueExpr` does not double-clone the freshly converted target struct using `operand`'s original `source` type.
- Site 4 + Site 6 interaction (`slices.Sort[[]int](xs)`): Site 6 checks `const isFuncInst = Boolean(this.info.instantiationOf(expr.func)) || expr.func.kind === "InstantiationExpr";` before recording `this.info.setUnwrappedFunc(expr, expr.func.expr)`.
- `keepSideTables` + `GOFRONT_FREEZE_AST=check` in `compileOwnUnit` (`src/compiler.js`): capture `parsedInfo = checker.info` and frozen `programs` BEFORE cloning for `checkGeneratedGo`, so `sideTables` preserves distinct `parsedInfo` vs remapped lowered `info`.

---

## Implementation Tasks

- [ ] Task 1: Add structural rewrite `Map`s and accessors for Sites 4, 5–6, and 8 to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add `4` per-kind `Map` fields (`instantiations`, `callAsConversions`, `unwrappedFuncs`, `implicitStructConvs`) and camelCase getter/setter accessors (setters delete on `v === null || v === undefined`):
      - `instantiationOf(node)` / `setInstantiation(node, inst)` (`{ expr, typeArgs }`)
      - `callAsConversionOf(node)` / `setCallAsConversion(node, conv)` (`{ targetType, expr }`)
      - `unwrappedFuncOf(call)` / `setUnwrappedFunc(call, funcNode)`
      - `implicitStructConvOf(node)` / `setImplicitStructConv(node, conv)` (`{ target, typeNode }`)
    - Update `isTypeConversion(node)` to return `Boolean(node && (this.typeConversions.get(node) || this.callAsConversions.has(node)))` so every `CallExpr && !isTypeConversion` check automatically recognizes Site 5 conversions.
    - Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip all `4` accessors, `cloneWithRemap`, `mergeFrom`, and `isTypeConversion(n) === true` when `setCallAsConversion(n, ...)` is set
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Site 4 (`IndexExpr` → `InstantiationExpr`, `2` sites) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/assignability.js`, `src/typechecker/operand-text.js`, `src/typechecker/resolve.js`
  - Spec:
    - Dual-write `this.info.setInstantiation(expr, { expr: expr.expr, typeArgs: [typeArg] })` at **both** Site 4 locations in `src/typechecker/expressions.js` (L1511 `_checkGenericTypeRef` and L1816 `_genericFuncValueAsInstantiation`) alongside temporary `expr.kind = "InstantiationExpr"; expr.typeArgs = [typeArg]; delete expr.index;` (dropped in Task 10).
    - Update all checker `InstantiationExpr` checks:
      - `src/typechecker/expressions.js`: in `_checkInstantiationExpr` (L2556), read `const typeArgs = this.info.instantiationOf(expr)?.typeArgs ?? expr.typeArgs;`; check `Boolean(this.info.instantiationOf(n)) || n?.kind === "InstantiationExpr"` at L485, L586, L2861, L3046, and L3144.
      - `src/typechecker/resolve.js` (`_resolveGenericTypeName` L1004): read `const typeArgs = this.info.instantiationOf(node)?.typeArgs ?? node.typeArgs ?? (node.index ? [node.index] : []);`.
      - `src/typechecker/assignability.js` (L1610): check `!this.info.instantiationOf(c) && c?.kind !== "InstantiationExpr"`.
      - `src/typechecker/operand-text.js` (L151 `exprText`): check `const inst = info?.instantiationOf(node);` so a Site 4 `IndexExpr` formats as `expr[typeArgs]` even after `delete expr.index` is removed.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `4` checker files consult `instantiationOf`, and snapshot + `npm run check` pass
- [ ] Task 3: Site 4 — migrate `src/backend/js/` and `src/backend/wasm/monomorph.js` readers
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/type-info.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Skip `src/lower/local-types.js` (runs pre-checker and already checks `InstantiationExpr || IndexExpr`).
    - JS backend:
      - `src/backend/js/index.js`: add `_instantiationOf(node) { return this.info?.instantiationOf(this._infoNode(node)); }` (and expose `instantiationOf` on `this._typeInfo`); update L1288 to check `t.kind === "GenericTypeName" || t.kind === "InstantiationExpr" || Boolean(this._instantiationOf(t))`.
      - `src/backend/js/expressions.js`: check `if (this._instantiationOf(expr)) return this._genInstantiationExpr(expr);` BEFORE `switch (expr.kind)` in `genExpr` (L830) so Site 4 `IndexExpr` does not fall into `case "IndexExpr":`, and read `this._instantiationOf(expr)?.typeArgs ?? expr.typeArgs` inside `_genInstantiationExpr` (L2065); update L3213, L3346, L4211, L4372, and L4704 to consult `this._instantiationOf(...)`.
      - `src/backend/js/type-info.js` (L215): check `this._instantiationOf(node)` BEFORE `switch (node.kind)` so Site 4 `IndexExpr` runs the `InstantiationExpr` case.
    - `src/backend/wasm/monomorph.js` (`7` sites: L462, L668, L698, L763, L790, L817, L853): add helper `const instOf = (n) => workingInfo?.instantiationOf(n) ?? (n?.kind === "InstantiationExpr" ? n : null);`; read `inst.typeArgs` (and in `substituteTypesInAst` L462 on cloned mutable nodes, update `workingInfo.setInstantiation(node, { expr: node.expr, typeArgs: newArgs })` when `node.kind !== "InstantiationExpr"`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all JS and WASM `InstantiationExpr` readers handle Site 4 `IndexExpr` via `instantiationOf`, and snapshot + `npm run check` pass
- [ ] Task 4: Sites 5 & 6 (`CallExpr` → `TypeConversion` & emitter-backed stdlib callee unwrap) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/constants.js`, `src/typechecker/assignability.js`, `src/typechecker/index.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`
  - Spec:
    - Dual-write in `src/typechecker/expressions.js`:
      - Site 5 (L3118): record `this.info.setCallAsConversion(expr, { targetType: { kind: "TypeName", name: predeclared }, expr: arg })` alongside temporary `delete expr.func; delete expr.args; expr.kind = "TypeConversion"; ...` (dropped in Task 10).
      - Site 6 (L3144–3149): check `const isFuncInst = Boolean(this.info.instantiationOf(expr.func)) || expr.func.kind === "InstantiationExpr";` and dual-write `this.info.setUnwrappedFunc(expr, expr.func.expr)` alongside temporary `expr.func = expr.func.expr` (dropped in Task 10).
    - Migrate checker readers across these `6` files:
      - `src/typechecker/expressions.js`: in `_checkTypeConversion(expr, scope)` (L2171), read `const conv = this.info.callAsConversionOf(expr) ?? expr;` (using `conv.expr` and `conv.targetType`, while passing original `expr` to error/info helpers); at L2776 check `this.info.callAsConversionOf(e)` before `switch`; at L3046, L3370–3378, L3517 read `const callee = this.info.unwrappedFuncOf(expr) ?? expr.func;`.
      - `src/typechecker/constants.js`: in `_evalConst` (L334) and `_constLen` (L462), check `const conv = this.info.callAsConversionOf(expr);` BEFORE `switch (expr.kind)` (handling `conv.expr` / `conv.targetType` identically to `case "TypeConversion":`); at L550 check `const conv = this.info.callAsConversionOf(expr); if (conv) return this.resolveTypeNode(conv.targetType, scope);` BEFORE `isTypeConversion(expr)`.
      - `src/typechecker/assignability.js` (L141–144): consult `this.info.callAsConversionOf(node)` / `this.info.isTypeConversion(node)`.
      - `src/typechecker/index.js` (L3074) and `src/typechecker/statements.js` (L115, L158): already covered by `this.info.isTypeConversion(...)` once Task 1 includes `callAsConversions.has(node)` (verify zero bare `kind === "TypeConversion"` misses).
      - `src/typechecker/operand-text.js` (L150 `exprText`): check `const conv = info?.callAsConversionOf(node);` so Site 5 `CallExpr` formats as `targetType(expr)`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `6` checker files consult `callAsConversionOf` and `unwrappedFuncOf`, and snapshot + `npm run check` pass
- [ ] Task 5: Sites 5 & 6 — migrate `src/lower/` readers
  - Files: `src/lower/fmt-formatters.js`, `src/lower/functions.js`, `src/lower/reachability.js`
  - Spec:
    - Note: `src/lower/assign-order.js:197`, `src/lower/ownership.js:300`, `src/lower/reachability.js:117,437`, and `src/lower/walk.js:92` all check `info?.isTypeConversion(node)`, which Task 1 already unified with `callAsConversions.has(node)` (verify `CodeGen._typeInfo.isTypeConversion` in Task 6 also returns `true` for `callAsConversionOf`).
    - `src/lower/fmt-formatters.js` (`unwrapInterfaceConversions` L1137): check `const conv = info?.callAsConversionOf(a) ?? (a?.kind === "TypeConversion" ? a : null); if (!conv || !isInterface(info?.typeOf(a))) continue; const inner = conv.expr;`.
    - `src/lower/functions.js` (L330) and `src/lower/reachability.js` (L478): resolve `const callee = info?.unwrappedFuncOf(call) ?? call.func;` so emitter-backed stdlib calls (`slices.Sort[[]int](xs)`) are recognized after Task 10 drops `expr.func = expr.func.expr`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: lowering `TypeConversion` and stdlib callee checks consult `callAsConversionOf` and `unwrappedFuncOf`, and snapshot + `npm run check` pass
- [ ] Task 6: Sites 5 & 6 — migrate `src/backend/js/` readers
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/stdlib/index.js`, `src/backend/js/type-info.js`
  - Spec:
    - `src/backend/js/index.js`: add `_callAsConversionOf(node)`, `_unwrappedFuncOf(call)` (`this.info?.unwrappedFuncOf(this._infoNode(call)) ?? call.func`), and expose `callAsConversionOf` / `unwrappedFuncOf` on `this._typeInfo` (note `isTypeConversion` on `this._typeInfo` automatically covers `callAsConversions` via Task 1).
    - `src/backend/js/expressions.js`:
      - **Site 5 dispatch priority (`genExpr` / `genCall`):** check `const conv = this._callAsConversionOf(expr);` BEFORE `switch (expr.kind)` (and before `isTypeConversion` in `genCall` L3205), calling `this._genConversionExpr(expr, conv)` where `_genConversionExpr(expr, conv = expr)` and `_genTypeConversion(expr, preInner = null, conv = expr)` read `conv.targetType` / `conv.expr` while passing original `expr` for `this._typeOf(expr)` / `Info` lookups!
      - **Site 6 callee unwrap:** in `genCall` (L3204–3270), `_genSelectorCall`, `_isErrorCall` (L3369), and `_calleeIsGoVariadic` (L2123), use `const callee = this._unwrappedFuncOf(expr);`.
    - `src/backend/js/stdlib/index.js` (`_genStdlibCall` L77): read `const callee = this._unwrappedFuncOf(expr);` instead of bare `expr.func`.
    - `src/backend/js/type-info.js`: check `const conv = this._callAsConversionOf(node);` BEFORE `switch (node.kind)` (L193) and BEFORE `isTypeConversion` (L243); at L121 & L254 use `this._unwrappedFuncOf(call)`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: JS backend `TypeConversion` and callee checks consult `callAsConversionOf` and `unwrappedFuncOf`, and snapshot + `npm run check` pass
- [ ] Task 7: Sites 5 & 6 — migrate `src/backend/wasm/` readers
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/natives.js`, `src/backend/wasm/variadic.js`
  - Spec:
    - Note: `src/backend/wasm/emit.js` (L926, L1415) and `src/backend/wasm/emit-stmts.js` (L1536, L1641) check `this.info?.isTypeConversion(...)`, which already covers `callAsConversions` via Task 1; `src/backend/wasm/monomorph.js` (L525, L544) only constructs synthetic `TypeConversion` nodes.
    - `src/backend/wasm/emit-exprs.js`:
      - In `_emitRawExpr` (L365): check `const conv = this.info?.callAsConversionOf(expr); if (conv) { this.emitTypeConversion(conv, expr); return; }` BEFORE `switch (expr.kind)` (using `sourceNode = expr` added in `01-prep/04` Task 3 so `typeOf`/`constOf`/`typedComplexConstOf` read from `expr`!).
      - In `_emitFoldedIntConversion` (L1651): read `const conv = this.info?.callAsConversionOf(expr);` so `conv.expr` / `conv.targetType` are seen.
    - `src/backend/wasm/emit-builtins.js`: in `emitCallExpr` (L1522), check `const conv = this.info?.callAsConversionOf(call); if (conv) { this.emitTypeConversion(conv, call); return; }` BEFORE `isTypeConversion(call)`; resolve `const callee = this.info?.unwrappedFuncOf(call) ?? call.func;` for `_dequalify` (L1534), `_emitPackageCall` (L1118), and `_splitForwardedArgs` (L1473).
    - `src/backend/wasm/emit-stmts.js` (L82, L1597): in `_hoistOrderedChildren` / `_hoistOrderedSlot`, check `const conv = this.info?.callAsConversionOf(node);` so a Site 5 conversion hoists `conv.expr` (`node.args[0]`) as a `TypeConversion` rather than treating `node` as a `CallExpr`.
    - `src/backend/wasm/natives.js` (L313) and `src/backend/wasm/variadic.js` (`isStdlibCall` L21, `packCallArgs` L34): resolve `const callee = info?.unwrappedFuncOf(call) ?? call.func;`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: WASM backend `TypeConversion` and stdlib callee checks consult `callAsConversionOf` and `unwrappedFuncOf`, and snapshot + `npm run check` pass
- [ ] Task 8: Site 8 (implicit struct `TypeConversion`) — wire recursion-guard `implicitStructConvOf` wrapper & `_isAddressableExpr` guard in `src/backend/js/`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`
  - Spec:
    - Initialize `this._activeImplicitConv = new Set()` in `CodeGen` (`src/backend/js/index.js`).
    - At the top of `genExpr(expr)` (`src/backend/js/expressions.js`), add the recursion-guard wrapper (no-op until Task 9 switches `_markStructCopy` from `Object.assign` to `setImplicitStructConv`):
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
    - **Addressability guard (`_isAddressableExpr` in `src/backend/js/expressions.js:1295`):** add `if (this.info?.implicitStructConvOf(this._infoNode(e))) return false;` at the top of `_isAddressableExpr(e)` so `genValueExpr` treats a Site 8 operand as a non-addressable `TypeConversion` and does NOT double-clone the newly constructed `target` struct using `operand`'s `source` type!
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: JS `genExpr` and `_isAddressableExpr` handle `implicitStructConvOf` safely without infinite recursion or double-cloning, and snapshot + `npm run check` pass
- [ ] Task 9: Site 8 — wire recursion-guard `implicitStructConvOf` wrapper in `src/backend/wasm/`, switch `_markStructCopy` off `Object.assign`, and retire `_astImplicitStructConv`
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit.js`, `src/typechecker/assignability.js`, `src/typechecker/index.js`
  - Spec:
    - Initialize `this._activeImplicitConv = new Set()` on `FunctionEmitter` (`src/backend/wasm/emit.js`).
    - At the top of `emitExpr(expr, targetWasmType = null)` (`src/backend/wasm/emit-exprs.js`), add the matching recursion-guard wrapper:
      ```js
      const conv = this.info?.implicitStructConvOf(expr);
      if (conv && !this._activeImplicitConv.has(expr)) {
        this._activeImplicitConv.add(expr);
        try {
          const synth = this.setType(
            { kind: "TypeConversion", targetType: conv.typeNode, expr },
            conv.target,
          );
          return this.emitExpr(synth, targetWasmType);
        } finally {
          this._activeImplicitConv.delete(expr);
        }
      }
      ```
    - In `src/typechecker/assignability.js` (`_markStructCopy` L1754–1785):
      - Replace idempotency check with `const existing = this.info.implicitStructConvOf(operand); if (existing && identical(this.resolveType(existing.target), target)) return true;`.
      - Remove `const inner = { ...operand }`, `this.info.moveNode(operand, inner)`, `delete operand[k]`, `Object.assign(operand, ...)`, and `this._astImplicitStructConv` reads/writes; leave `operand` untouched with its original `source` type in `this.info` and record `this.info.setImplicitStructConv(operand, { target, typeNode })`.
    - Remove the now-dead `this._astImplicitStructConv = new Map()` initialization from `TypeChecker` constructor (`src/typechecker/index.js`, added in `01-prep/06` Task 11).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `grep -rnE 'Object\.assign\(operand|_astImplicitStructConv' src/typechecker/ | wc -l` prints `0`
  - Done when: Site 8 no longer mutates `operand`, `_astImplicitStructConv` is removed, both JS and WASM backends handle `implicitStructConvOf` identically, and snapshot + `npm run check` pass
- [ ] Task 10: Drop temporary Sites 4–6 in-place mutations in `src/typechecker/expressions.js`
  - Files: `src/typechecker/expressions.js`
  - Spec:
    - Remove all temporary in-place mutations for Sites 4–6 in `src/typechecker/expressions.js`:
      - Site 4 (L1511–1513 and L1816–1818): remove `expr.kind = "InstantiationExpr"`, `expr.typeArgs = [typeArg]`, and `delete expr.index`.
      - Site 5 (L3118–3122): remove `delete expr.func`, `delete expr.args`, `expr.kind = "TypeConversion"`, `expr.targetType = ...`, and `expr.expr = arg`.
      - Site 6 (L3149): remove `expr.func = expr.func.expr`.
    - Verification check: `grep -rnE 'expr\.kind\s*=\s*"(InstantiationExpr|TypeConversion)"|expr\.typeArgs\s*=|delete expr\.(index|func|args)|expr\.targetType\s*=|expr\.expr\s*=|expr\.func\s*=\s*expr\.func\.expr|Object\.assign\((operand|expr)' src/typechecker/ | wc -l` prints `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the verification check above
  - Done when: verification check prints `0`, all `12` structural AST mutations live exclusively in `Info`, zero AST mutations remain in `src/typechecker/`, and snapshot + `npm run check` pass
- [ ] Task 11: Add `GOFRONT_FREEZE_AST=check` checker-only freeze mode in `src/compiler.js` and `src/link/stdlib.js` (`checkGeneratedGo`)
  - Files: `src/compiler.js`, `src/link/stdlib.js`, `test/unit/compiler/freeze-ast.test.js`
  - Spec:
    - Add helper `isCheckFreeze() { return process.env.GOFRONT_FREEZE_AST === "check"; }` and update `freezeAstIfEnabled(programs, stage = "all")` in `src/compiler.js` so:
      - `GOFRONT_FREEZE_AST === "1"` freezes at every stage (unchanged until `01-prep/09`).
      - `GOFRONT_FREEZE_AST === "check"` freezes ONLY at `stage === "check"`.
    - **Crucial `checkGeneratedGo` seam in `compileOwnUnit` (`src/compiler.js:1633-1668`):**
      1. Call `freezeAstIfEnabled(programs, "check")` before `checker.checkAll(programs)` (deep-freezing `programs` across `checker.checkAll`).
      2. When `isCheckFreeze()` is true, immediately AFTER `checker.checkAll(programs)` and BEFORE `checkGeneratedGo`, snapshot `frozenParsedPrograms = programs` and `frozenParsedInfo = checker.info` (for `keepSideTables`), then clone `programs` into a mutable copy with `const seen = new Map(); workPrograms = cloneAst(programs, {}, seen); checker.info = checker.info.cloneWithRemap(seen);` so `checkGeneratedGo` (`_genEntry`, `_boxTypeParam` lowering writes) and `prepareLoweredPrograms` run on mutable clones until `01-prep/09`.
      3. Call `freezeAstIfEnabled(rootPrograms, "lower")` after `prepareLoweredPrograms` (fires only for `=1`, not `=check`).
    - In `checkGeneratedGo` (`src/link/stdlib.js:833`): pass `freezeAst` in via `options.freezeAst` from `src/compiler.js` (do NOT import `src/compiler.js` from `src/link/stdlib.js` — preserves strict downward layer boundary), and when `options.freezeAst && (process.env.GOFRONT_FREEZE_AST === "check" || process.env.GOFRONT_FREEZE_AST === "1")`, call `options.freezeAst([ast])` immediately BEFORE `checker.checkAll([ast])` (proving zero mutations while checking generated Go); under `=check`, clone `ast` into a mutable copy with `const genSeen = new Map(); const mutableAst = cloneAst(ast, {}, genSeen); checker.info.remapInPlace(genSeen);` before running `for (const { link } of parts) link?.(checker)` / returning `[mutableAst]`.
    - In `compileWasm` (`src/compiler.js:1869-1885`): call `freezeAstIfEnabled(ast, "check")` before `checker.check(ast)`; when `options.keepSideTables || isCheckFreeze()`, clone `ast` into mutable `lowerAst` with `seen` + `checker.info.cloneWithRemap(seen)`; call `freezeAstIfEnabled(lowerAst, "lower")` before `compileWasmModule` (fires only for `=1`).
    - In `test/unit/compiler/freeze-ast.test.js`: keep all existing `GOFRONT_FREEZE_AST=1` tests intact and add `GOFRONT_FREEZE_AST=check` tests covering `compileFiles` (including a program using `fmt.Println` so `checkGeneratedGo` is exercised!) and `compileWasm`, asserting compilation succeeds and the parsed AST remains frozen (`Object.isFrozen`).
  - Test: `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/`; `node test/unit/run.js compiler/freeze-ast.test.js compiler/side-tables-json.test.js`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`; `npm run check`
  - Done when: parsed ASTs survive checking deep-frozen under `GOFRONT_FREEZE_AST=check` across `types/` and `language/` (including generated Go), `GOFRONT_FREEZE_AST=1` behavior stays intact for `01-prep/09`, and all unit/example snapshots and `npm run check` pass
