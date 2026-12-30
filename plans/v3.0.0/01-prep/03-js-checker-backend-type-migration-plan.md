# JS Side Tables — Part 2B: Backend `_type` Migration & Dual-Write Drop — Design Plan

**Version:** v3.0.0  
**Status:** Completed (2026-12-30)  
**Base branch:** main  
**Related:** Follows [02-js-checker-info-and-lower-type-plan.md](02-js-checker-info-and-lower-type-plan.md) (Part 2A: `Info`, remapping seams, checker & lowering `_type`). Second of two `_type` plans: migrates all JS backend (`375` code reads + `12` synthetics), WASM backend (`246` reads + `7` writes + `57` synthetics), and `src/parser/import-specs.js` (`isPackageMemberRef`, `1` read) `_type` accesses into `Info` / `CodeGen._localTypes` using verified transform scripts for >50-site files, explicit signature tables for standalone helpers, `_resolveStructInfoFromType` to eliminate 22 non-AST `{ _type }` wrappers, and AST-spread type preservation, then drops temporary `node._type` dual-writes, typechecker synthetics, and fallbacks. Prerequisite for [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS and WASM backends with no change in behaviour or output.  

---

## Goal

Migrate every remaining AST `_type` read, write, and synthetic `{ _type }` literal in `src/backend/js/`, `src/backend/wasm/`, and `src/parser/import-specs.js` to `CodeGen._typeOf` / `_setLocalType`, `FunctionEmitter.typeOf` / `setType` / `_resolveStructInfoFromType`, and `info.typeOf` / `info.setType`, preserving types across every AST shallow spread (`{ ...node }`), then drop all temporary `node._type` dual-writes and synthetic `_type:` keys in `src/typechecker/`, drop temporary `?? node?._type` fallbacks in `operand-text.js`, `init-order.js`, and `test/unit/side-tables-json.js`, and update direct `_type` unit tests, with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero `._type =` writes, zero AST `._type` code reads, and zero synthetic `_type:` object-literal keys remain in this plan's scope — `src/backend/js/`, `src/backend/wasm/`, `src/parser/import-specs.js`, `src/typechecker/`, and `test/unit/side-tables-json.js` (`grep -rhvE '^\s*(//|\*)' src/backend/js/ src/backend/wasm/ src/parser/import-specs.js src/typechecker/ test/unit/side-tables-json.js | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` prints `0`). The 29 remaining occurrences elsewhere in `src/` are lowering/link/backend-shared writes and synthetics owned by plans 04–09, where the all-`src/` zero is their goal.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Migrate all `_type` reads/writes/synthetics and AST-spread type propagation in `src/backend/js/` (`375`R + `12`S), `src/backend/wasm/` (`246`R + `7`W + `57`S), and `src/parser/import-specs.js` (`1`R + `src/lower/` callers), then drop temporary `node._type` dual-writes/synthetics/fallbacks and update direct `_type` unit tests | `src/backend/js/`, `src/backend/wasm/`, `src/parser/import-specs.js`, `src/lower/{json-codecs,fmt-formatters,errors-as}.js`, `src/typechecker/`, `test/unit/side-tables-json.js`, `test/unit/compiler/{templ-reactive-detect,assign-order,embed-lower}.test.js`, `test/unit/types/identity.test.js` | Completes `_type` migration with zero hand-editing of >50-site files |
| **Excluded: deferred** | `Info` core, remapping seams, checker/lowering `_type` | [02-js-checker-info-and-lower-type-plan.md](02-js-checker-info-and-lower-type-plan.md) | Completed in Part 2A (`01-prep/02`) |
| **Excluded: deferred** | Remaining `71` downstream annotations, `13` internal maps, `12` structural mutations, `=check` freeze | `01-prep/04`–`08` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `97e7c843` (2026-12-28; re-audited after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `src/backend/js/` `_type` counts & standalone/spread seams | `375` code `._type` reads + `12` `_type:` synthetics: `expressions.js`: `239` code reads (+1 comment at L4221) + `6` `_type:` synthetics; `statements.js`: `96` + `6`; `index.js`: `18`; `type-info.js`: `18`; `templ.js`: `2`; `src/backend/js/stdlib/index.js`: `2`. Standalone non-`this` sites: `BUILTIN_GEN` + `genMinMax` in `expressions.js` (`8` sites taking `s`), `typeArgsMention` in `type-info.js` (`1` site), `readsSignal` + `templReactivity` in `templ.js` (`2` sites; also called directly by `test/unit/compiler/templ-reactive-detect.test.js`). Plain AST spreads losing `_type`: `_explicitSelector` (`expressions.js`) and `_renameDefineNode` (`index.js`, `{ ...l, name }` bypassing `_patched`). Passing control: `_genStrictIndex({ ...operand }, ...)` (`expressions.js`) only reads `expr.expr._type` (child identity preserved). | Comment-filtered regex count probe & spread audit across `src/backend/js/` on `97e7c843` |
| `src/backend/wasm/` `_type` counts, non-AST wrappers & spread seams | `253` `._type` (`246` reads + `7` writes) + `57` `_type:` synthetics: `emit-exprs.js`: `78`R + `4`W + `7`S; `emit-builtins.js`: `38`R + `4`S; `emit-shared.js`: `2`R; `src/backend/wasm/stdlib/simd.js`: `1`R; `emit-stmts.js`: `65`R + `25`S; `emit.js`: `22`R + `5`S; `method-expr.js`: `9`R + `2`W + `10`S; `variadic.js`: `2`R + `2`S; `index.js`: `6`R + `2`S; `globals.js`: `7`R + `2`S; `prescan.js`: `8`R; `types.js`: `5`R; `boundary.js`: `1`R; `monomorph.js`: `2`R + `1`W. Class is `FunctionEmitter` (`emit.js`) with `this.mod.checker` (not `this.checker`). `22` of the `57` synthetics are non-AST type wrappers passed to `_resolveStructInfo({ _type })` (`21`: `emit-exprs.js` 7, `emit-builtins.js` 1, `emit-stmts.js` 9, `emit.js` 4) or `_emitCopyIfValue({ _type })` (`1`: `emit-stmts.js`). Standalone helpers lacking `info` params: `desugarMethodExprs` (`method-expr.js`), `desugarVariadics` (`variadic.js`), `_spreadValueTypes` & `_makeGlobalInitFunc` (`globals.js`), `cloneAst`/`cloneAstNode` (`monomorph.js`); `_makeInterfaceDispatcher(info, checker)` (`globals.js`) already names its first param `info` (descriptor, not `Info`). Plain AST spreads losing `_type`: negated literals in `emit-exprs.js` (`emitUnaryExpr`, `_emitComplexUnary`) and forwarded/dequalified calls in `emit-builtins.js` (`_splitForwardedArgs`, `_splitForwardedBuiltin`, `emitCallExpr`). | Comment-filtered regex count probe, function-signature audit & spread audit across `src/backend/wasm/` on `97e7c843` |
| Missed cross-layer reader (`src/parser/import-specs.js`) | `isPackageMemberRef(node, aliases, members)` (`src/parser/import-specs.js:39`) reads `node.expr._type?.kind === "namespace"`, called from `src/lower/json-codecs.js` (`isJsonCall`, `findSites`, `decodeSiteFn` incl. cross-package `collectDepGenericDecodeSites(userUnits)`), `src/lower/fmt-formatters.js` (`findSites`), and `src/lower/errors-as.js` (`isAsCall`, `findSites`). Dropping `node._type` breaks `fmt`, `encoding/json`, and `errors.As` unless `isPackageMemberRef` threads `info`. | Direct read of `src/parser/import-specs.js` and `src/lower/{json-codecs,fmt-formatters,errors-as}.js` on `97e7c843` |
| Checker dual-writes, synthetics & direct `_type` tests | `src/typechecker/` has `13` `node._type =` dual-writes (`assignability.js` 3, `constants.js` 1, `expressions.js` 8, `statements.js` 1) plus `2` synthetic `_type:` keys (`assignability.js` `_wrapImplicitStructConversion`, `expressions.js` `_fwdArgs`) and `?? node?._type` fallbacks in `operand-text.js`, `init-order.js`, `test/unit/side-tables-json.js`. Direct unit tests reading checker/lowered `._type`: `test/unit/types/identity.test.js`, `test/unit/compiler/assign-order.test.js` (`isConst`/`isAggregate`), `test/unit/compiler/embed-lower.test.js`. Passing controls (synthetic dummy objects unrelated to checker): `generics.test.js`, `ast-reusability.test.js`, `link.test.js`, `walk.test.js`, `lower.test.js`, `freeze-ast.test.js`. | Direct grep & read across `src/typechecker/` and `test/unit/` on `97e7c843` |

---

## Approach

### 1. Architecture & Design Decisions
- **Scripted transform for >50-site files (Tasks 1, 2, 4, 6):** Instead of hand-editing 65–239 `._type` occurrences, run a throwaway Node script (never committed; delete before committing) tested on 6 pinned edge cases (`a._type`, `a.b?._type`, `a?.b?._type`, `(a ?? b)?._type`, `expr?._type?.kind`, comments/strings untouched) to rewrite `<expr>._type` / `<expr>?._type` → `this._typeOf(<expr>)` (JS) or `this.typeOf(<expr>)` (WASM), with explicit per-task anchors for non-`this` helpers (`BUILTIN_GEN`/`genMinMax`), writes, spreads, and synthetic lifting.
- **Per-compile WASM `Info` + `_resolveStructInfoFromType`:** Add `this.info = this.mod.checker?.info ?? null`, `typeOf(node)`, `setType(node, t)` (returning `node`), and `_resolveStructInfoFromType(t)` on `FunctionEmitter` (`src/backend/wasm/emit.js`), and make `_emitCopyIfValue(node, goType, wType)` null-safe on `node`. All 21 `_resolveStructInfo({ _type: goType })` sites call `_resolveStructInfoFromType(goType)` directly and `_emitCopyIfValue({ _type: entry.goType }, ...)` passes `null`, avoiding 22 throwaway allocations and `Info.types` (`Map`) memory leaks.
- **Preserving types across shallow AST spreads:** Any backend transform creating `{ ...node, ... }` where downstream emission reads the copy's type must either go through `this._derive` / `this._patched` (JS) or `this.setType(copy, this.typeOf(node))` (WASM).
- **Comment-safe occurrence counting:** Count checks filter `^\s*(//|\*)` comment lines, count occurrences via `grep -oE`, and use `(^|[^.])\b_type\s*:` so ternary expressions (`cond ? expr._type : null`) and prose comments (`src/compiler.js`, `src/backend/js/expressions.js`, `src/typechecker/info.js` JSDoc) are never miscounted.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Never mutate cached `PackageCache` `Info` in `CodeGen` (synthetic JS nodes register in `this._localTypes`; cloned/patched nodes chain through `this._derivedFrom`).
- Never leak throwaway `{ _type }` wrapper objects into WASM `Info.types`.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- Optional chaining (`a?.b?._type`, `a.b?._type`): `this._typeOf(a?.b)` / `this.typeOf(a?.b)` returns `undefined` cleanly when the argument is `null`/`undefined`; preserve `?.` inside the receiver (`a?.b`, NOT `a.b` when `a` is nullable).
- Chained property access (`expr._type?.kind` vs `expr?._type.kind`): `this._typeOf(expr)?.kind` preserves null-safety when `expr` may be `null`.
- Parenthesized receivers (`(node.operand ?? node.expr)?._type` in `emit.js`, `(l.operand ?? l.expr)?._type` in `emit-stmts.js`): rewrite to `this.typeOf(node.operand ?? node.expr)`.
- Parameter name shadowing (`_makeInterfaceDispatcher(info, checker)` in `src/backend/wasm/globals.js`): `info` is the interface-call descriptor; read types via `checker.info.typeOf(...)`.
- Cross-package generic JSON decode (`collectDepGenericDecodeSites` in `src/lower/json-codecs.js`): each dependency unit `u` in `userUnits` owns its own `u.checker?.info`, not the compiling package's `checker.info`.

---

## Implementation Tasks

- [x] Task 1: Migrate `src/backend/js/expressions.js` (`239` code `._type` reads + `6` `_type:` synthetics + `_explicitSelector` spread)
  - Files: `src/backend/js/expressions.js`
  - Spec:
    - Because this file has >50 sites, write a throwaway Node transform script (delete before committing), assert it on 6 inline fixture cases (`a._type` → `this._typeOf(a)`, `a.b?._type` → `this._typeOf(a.b)`, `a?.b?._type` → `this._typeOf(a?.b)`, `expr?._type?.kind` → `this._typeOf(expr)?.kind`, `(a ?? b)?._type` → `this._typeOf(a ?? b)`, `// expr._type` comment and `"_type"` string untouched), run it on `src/backend/js/expressions.js`, and fix any multi-line receivers by hand.
    - Tricky non-`this` anchors (`8` sites outside `expressionGenMethods` where `CodeGen` is passed as `s`): in `BUILTIN_GEN` (`copy`, `new`, `error`) and `genMinMax(s, e, fn, cmp)`, use `s._typeOf(...)` — NOT `this._typeOf(...)`.
    - Spread anchor: in `_explicitSelector(e)`, change `return { ...e, expr }` to `return this._derive(e, { expr })` so callers keep `e`'s type through `_derivedFrom`.
    - Lift all `6` synthetic `{ ..., _type: t }` literals (`_embeddedOperand`, `_derefOperand`, address-of pointer wrap, method-value receiver wrap, generic conversion, `_genEntry` ident) via `this._setLocalType(node, t)`:
      - Before: `this.genExpr({ kind: "Ident", name, _type: t })`
      - After: `const synth = { kind: "Ident", name }; this._setLocalType(synth, t); this.genExpr(synth)`
    - Count checks:
      - `grep -vE '^\s*(//|\*)' src/backend/js/expressions.js | grep -oE '\._type\b' | wc -l` drops `239 → 0`.
      - `grep -vE '^\s*(//|\*)' src/backend/js/expressions.js | grep -oE '(^|[^.])\b_type\s*:' | wc -l` drops `6 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both count checks above
  - Done when: both count checks print `0` and snapshot + `npm run check` pass
- [x] Task 2: Migrate `src/backend/js/statements.js` (`96` `._type` reads + `6` `_type:` synthetics)
  - Files: `src/backend/js/statements.js`
  - Spec:
    - Apply the same verified throwaway Node transform script (6 edge-case assertions; delete before committing) to rewrite all `96` `._type` reads to `this._typeOf(...)` (all 96 are inside `statementGenMethods`).
    - Lift all `6` synthetic `{ ..., _type: t }` literals via `this._setLocalType(node, t)` (same before/after pattern as Task 1).
    - Count checks:
      - `grep -vE '^\s*(//|\*)' src/backend/js/statements.js | grep -oE '\._type\b' | wc -l` drops `96 → 0`.
      - `grep -vE '^\s*(//|\*)' src/backend/js/statements.js | grep -oE '(^|[^.])\b_type\s*:' | wc -l` drops `6 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both count checks above
  - Done when: both count checks print `0` and snapshot + `npm run check` pass
- [x] Task 3: Migrate remaining 4 JS backend files (`40` reads), thread `info` into `templReactivity`, and drop `CodeGen._typeOf` fallback
  - Files: `src/backend/js/index.js`, `src/backend/js/type-info.js`, `src/backend/js/templ.js`, `src/backend/js/stdlib/index.js`, `test/unit/compiler/templ-reactive-detect.test.js`
  - Spec:
    - Replace all `40` AST `._type` reads:
      - `src/backend/js/index.js` (`18` reads, all inside `CodeGen` methods) and `src/backend/js/stdlib/index.js` (`2` reads, both inside mixin method `_genStdlibCall`): use `this._typeOf(...)`.
      - `src/backend/js/type-info.js` (`18` reads): `17` are inside `typeInfoGenMethods` (`this._typeOf(...)`); move standalone `typeArgsMention(node)` onto `typeInfoGenMethods` as `_typeArgsMention(node)` (or pass `this._typeOf(node)` at its single call site) so it sees `_localTypes` and `_derivedFrom`.
      - `src/backend/js/templ.js` (`2` reads in exported standalone helpers): exact old → new signature table:
        - `readsSignal(node)` → `readsSignal(node, typeOf)`
        - `templReactivity(expr)` → `templReactivity(expr, info = null)` (accepts an `Info` or `(node) => type` lookup, e.g. `const typeOf = typeof info === "function" ? info : (n) => info?.typeOf(n)`)
        - Update callers: `src/backend/js/templ.js` (`_genTemplExpr`) passes `(n) => this._typeOf(n)` (or `this.info`); `test/unit/compiler/templ-reactive-detect.test.js` passes `this.info` inside its `CodeGen.prototype._genTemplExpr` wrapper.
    - Spread anchor: in `src/backend/js/index.js` (`_renameDefineNode`), change `return name === l.name ? l : { ...l, name }` to `return name === l.name ? l : this._patched(l, { name })` so renamed `:=` LHS identifiers keep their type via `_derivedFrom`.
    - Remove the temporary `?? node?._type` fallback from `CodeGen.prototype._typeOf` in `src/backend/js/index.js`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/js/ | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` drops `40 → 0`.
  - Test: `node test/unit/run.js compiler/templ-reactive-detect.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run the count check above
  - Done when: count check prints `0` across `src/backend/js/` and tests, snapshot, and `npm run check` pass
- [x] Task 4: Add `FunctionEmitter` `Info` helpers (`emit.js`) and migrate `src/backend/wasm/emit-exprs.js` (`78` reads + `4` writes + `7` `_resolveStructInfo` wrappers + `2` spreads)
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/emit-exprs.js`
  - Spec:
    - In `src/backend/wasm/emit.js` (`class FunctionEmitter`):
      - In `constructor(moduleEmitter, funcDecl, funcIndex)`: set `this.info = this.mod.checker?.info ?? null`.
      - Add `typeOf(node) { return this.info?.typeOf(node); }` and `setType(node, t) { this.info?.setType(node, t); return node; }`.
      - Extract `_resolveStructInfoFromType(t)` from `_resolveStructInfo(expr)` so `_resolveStructInfo(expr)` resolves `t` from `this.typeOf(expr)` / locals / globals and delegates to `this._resolveStructInfoFromType(t)` (do NOT touch `emit.js`'s other `._type` sites yet — Task 7 handles those).
      - Make `_emitCopyIfValue(node, goType, wType)` null-safe on `node` (`node?._fresh`, `node?.kind`, `node?._freshArray`, `node?._isTypeConversion`, `node?.op`) and fall back to `this._resolveStructInfo(node) ?? this._resolveStructInfoFromType(goType) ?? this.mod.getStructType(goType?.name)`.
    - In `src/backend/wasm/emit-exprs.js`:
      - Run the verified throwaway transform script (`<expr>._type` → `this.typeOf(<expr>)`; delete before committing) across the `78` reads (anchor: `emitSelectorBase(node, wType = null, goType = this.typeOf(node))` default param).
      - Convert all `4` writes (`lit._type = ident._type`, `folded._type = expr._type`, `lit._type = expr._type`, `lit._type = conv._type`) to `this.setType(dst, this.typeOf(src))`.
      - Replace all `7` `this._resolveStructInfo({ _type: t })` calls with `this._resolveStructInfoFromType(t)`.
      - Spread anchors (`2` sites): in `emitUnaryExpr` (`BasicLit` negation) and `_emitComplexUnary` (`ImagLit` negation), wrap `{ ...operand, value: `-${operand.value}` }` in `this.setType({ ...operand, value: `-${operand.value}` }, this.typeOf(operand))` so `emitBasicLit` / `emitImagLit` retain `operand`'s type.
    - Count checks:
      - `grep -vE '^\s*(//|\*)' src/backend/wasm/emit-exprs.js | grep -oE '\._type\b' | wc -l` drops `82 → 0`.
      - `grep -vE '^\s*(//|\*)' src/backend/wasm/emit-exprs.js | grep -oE '(^|[^.])\b_type\s*:' | wc -l` drops `7 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both count checks above
  - Done when: both count checks print `0` in `emit-exprs.js` and snapshot + `npm run check` pass
- [x] Task 5: Migrate `src/backend/wasm/emit-builtins.js`, `emit-shared.js`, and `src/backend/wasm/stdlib/simd.js` (`41` reads + `4` synthetics + `3` spreads)
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-shared.js`, `src/backend/wasm/stdlib/simd.js`
  - Spec:
    - Replace all `41` `._type` reads (`emit-builtins.js` 38, `emit-shared.js` 2, `src/backend/wasm/stdlib/simd.js` 1 — all inside `FunctionEmitter` mixin classes) with `this.typeOf(node)`.
    - In `emit-builtins.js`: replace `this._resolveStructInfo({ _type: targetType })` (`1` site) with `this._resolveStructInfoFromType(targetType)`, and lift the `3` AST `{ ..., _type: t }` synthetics via `this.setType({ ... }, t)`.
    - Spread anchors (`3` sites in `emit-builtins.js`): preserve `call`'s type on `{ ...call, args, _multiForward: false }` in `_splitForwardedArgs` and `_splitForwardedBuiltin`, and on `{ ...call, func: deqFunc }` in `emitCallExpr`, via `this.setType({ ...call, ... }, this.typeOf(call))`.
    - Count check: `grep -hvE '^\s*(//|\*)' src/backend/wasm/emit-builtins.js src/backend/wasm/emit-shared.js src/backend/wasm/stdlib/simd.js | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` drops `45 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` across these `3` files and snapshot + `npm run check` pass
- [x] Task 6: Migrate `src/backend/wasm/emit-stmts.js` (`65` `._type` reads + `25` `_type:` synthetics)
  - Files: `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Run the verified throwaway transform script (6 edge-case assertions; delete before committing) to rewrite all `65` `._type` reads to `this.typeOf(...)` (anchor: parenthesized receiver `(l.operand ?? l.expr)?._type` → `this.typeOf(l.operand ?? l.expr)`).
    - Replace all `9` `this._resolveStructInfo({ _type: t })` calls with `this._resolveStructInfoFromType(t)` and replace `this._emitCopyIfValue({ _type: entry.goType }, entry.goType, entry.wType)` (`1` site) with `this._emitCopyIfValue(null, entry.goType, entry.wType)`.
    - Lift all `15` remaining AST synthetic `{ ..., _type: t }` object literals (including `{ ...target, _type: valueGoType }` → `this.setType({ ...target }, valueGoType)`) using `this.setType(node, t)`:
      - Before: `this.emitExpr({ kind: "Ident", name: tmp, _type: elemType })`
      - After: `this.emitExpr(this.setType({ kind: "Ident", name: tmp }, elemType))`
    - Count checks:
      - `grep -vE '^\s*(//|\*)' src/backend/wasm/emit-stmts.js | grep -oE '\._type\b' | wc -l` drops `65 → 0`.
      - `grep -vE '^\s*(//|\*)' src/backend/wasm/emit-stmts.js | grep -oE '(^|[^.])\b_type\s*:' | wc -l` drops `25 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both count checks above
  - Done when: both count checks print `0` in `emit-stmts.js` and snapshot + `npm run check` pass
- [x] Task 7: Migrate `src/backend/wasm/emit.js`, `method-expr.js`, and `variadic.js` (`35` reads/writes + `17` synthetics) and wire `checker.info` in `index.js`
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/variadic.js`, `src/backend/wasm/index.js`
  - Spec:
    - `src/backend/wasm/emit.js` (`22` reads + `5` synthetics): rewrite all `22` reads to `this.typeOf(...)` (anchor: parenthesized `(node.operand ?? node.expr)?._type` → `this.typeOf(node.operand ?? node.expr)`), replace `4` `this._resolveStructInfo({ _type: t })` calls with `this._resolveStructInfoFromType(t)`, and lift `_dequalify`'s `{ kind: "Ident", ..., _type: expr._type }` via `this.setType({ ... }, this.typeOf(expr))`.
    - Exact old → new signature table for standalone WASM desugarers (and callers in `src/backend/wasm/index.js`):
      - `desugarMethodExprs(node)` → `desugarMethodExprs(node, info = null)` in `src/backend/wasm/method-expr.js` (store `info` on `ctx` and thread to `rewriteMethods`, `forwardingFuncLit(sel, recvName = "recv$", info = null, fnType = info?.typeOf(sel))`, `methodValueLit`, `methodCall`, `ident`, `typedNilReceiver`); pass `fnType` directly into `forwardingFuncLit` from `methodValueLit` instead of building a throwaway `{ ...sel, _type: ... }` spread. Rewrite all `9` reads, `2` writes (`inner._type`, `call._type`), and remaining `9` synthetics (incl. `typedNilReceiver`'s `{ ...recv }`) via `info?.typeOf` / `info?.setType`.
      - `desugarVariadics(node)` → `desugarVariadics(node, info = null)` in `src/backend/wasm/variadic.js` (thread `info` to `packCallArgs` and `isStdlibCall`). Rewrite `2` reads and `2` synthetics via `info?.typeOf` / `info?.setType`.
      - `src/backend/wasm/index.js` (`compileWasmModule`): update the two call sites to `desugarMethodExprs(progs, checker.info)` and `desugarVariadics(progs, checker.info)` (leave `index.js`'s own `_type` sites for Task 8).
    - Count check: `grep -hvE '^\s*(//|\*)' src/backend/wasm/emit.js src/backend/wasm/method-expr.js src/backend/wasm/variadic.js | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` drops `52 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` across `emit.js`, `method-expr.js`, and `variadic.js`, and snapshot + `npm run check` pass
- [x] Task 8: Migrate remaining 6 WASM files (`30` reads/writes + `4` synthetics)
  - Files: `src/backend/wasm/index.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/prescan.js`, `src/backend/wasm/types.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Exact old → new signature table & receiver anchors:
      - `src/backend/wasm/globals.js` (`7`R + `2`S): `_spreadValueTypes(spec, value, info = null)` (called from `_collectPackageGlobals(progs, mod, checker)` with `checker.info`); `_makeGlobalInitFunc(pending, initNames = [], info = null)` (caller in `src/backend/wasm/index.js` passes `checker.info`; lift the `2` synthetic `Ident`s via `info?.setType`); in `_makeInterfaceDispatcher(info, checker)` do NOT shadow param `info` (descriptor) — read via `checker.info.typeOf(...)`.
      - `src/backend/wasm/index.js` (`6`R + `2`S): `addFuncTrampolines(funcDecls, mod)` uses `mod.checker.info.setType(...)` for the `2` synthetics; `scanMapTypes`, `_panicsWithValue`, `_panicsCrossingValue`, `_printsInterfaceArg` all already receive `checker` (`checker.info.typeOf(...)`).
      - `src/backend/wasm/prescan.js` (`8`R): `panicsWithNil` and `_scanInterfaceCallNodes` use `checker.info.typeOf(...)`; `_scanImportsInBody`, `registerAnonEmbedders`, and `exportedVarTypes` use `mod.checker.info.typeOf(...)`.
      - `src/backend/wasm/types.js` (`5`R): `printOperandKind(arg, checker)` uses `checker.info.typeOf(arg)`.
      - `src/backend/wasm/boundary.js` (`1`R): `collectConstDecl(d, pkgName, meta, errors)` uses `meta._mod.checker.info.typeOf(spec.value?.[i])`.
      - `src/backend/wasm/monomorph.js` (`2`R + `1`W): ensure `cloneAst` / `cloneAstNode` receives `info` (`checker.info` from `monomorphise(programs, checker)` at all clone sites), reading `info?.typeOf(node.expr)` for `_typeParamRecv` and registering `_forwarder` clones via `info?.setType(copy, info.typeOf(node))` instead of `copy._type = node._type`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/wasm/ | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` drops `34 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` across `src/backend/wasm/` and snapshot + `npm run check` pass
- [x] Task 9: Migrate `isPackageMemberRef` (`src/parser/import-specs.js`) and its `src/lower/` callers (`1` read + cross-package `info` threading)
  - Files: `src/parser/import-specs.js`, `src/lower/json-codecs.js`, `src/lower/fmt-formatters.js`, `src/lower/errors-as.js`
  - Spec:
    - Exact old → new signature table:
      - `src/parser/import-specs.js`: `isPackageMemberRef(node, aliases, members)` → `isPackageMemberRef(node, aliases, members, info = null)`, replacing `node.expr._type?.kind === "namespace"` with `info?.typeOf(node.expr)?.kind === "namespace"`.
      - `src/lower/json-codecs.js`: update `isJsonCall(node, aliases, info)`, `findSites(programs, checker)` (`checker.info`), `decodeSiteFn(node, aliases, info)` (passing `info` to `isPackageMemberRef` and `isStreamCall(node, info)`), and `collectDepGenericDecodeSites(userUnits)` (each dependency unit `u` passes its OWN `u.checker?.info` into `decodeSiteFn` and stores `info: u.checker?.info` on each site so `siteDecodesAny` reads `site.info?.typeOf(...)` instead of the compiling package's `checker.info`).
      - `src/lower/fmt-formatters.js`: `findSites(programs, info)` (called from `generateFmtFormatters` with `checker?.info`) passes `info` to both `isPackageMemberRef` calls.
      - `src/lower/errors-as.js`: `isAsCall(node, aliases, info)` and `findSites(programs, info)` (called from `generateErrorsAs` with `checker?.info`) pass `info` to both `isPackageMemberRef` calls.
    - Count check: `grep -hvE '^\s*(//|\*)' src/parser/import-specs.js | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` drops `1 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/parser/import-specs.js` and snapshot + `npm run check` pass
- [x] Task 10: Drop temporary `node._type` dual-writes & synthetics in `src/typechecker/`, drop `?? node?._type` fallbacks, and update direct `_type` unit tests
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/statements.js`, `src/typechecker/operand-text.js`, `src/typechecker/init-order.js`, `test/unit/side-tables-json.js`, `test/unit/types/identity.test.js`, `test/unit/compiler/assign-order.test.js`, `test/unit/compiler/embed-lower.test.js`
  - Spec:
    - Remove all `13` temporary `node._type = ...` dual-writes in `src/typechecker/assignability.js` (3), `constants.js` (1), `expressions.js` (8), and `statements.js` (1).
    - Remove the `2` temporary synthetic `_type:` object-literal keys in `src/typechecker/assignability.js` (`_wrapImplicitStructConversion`, already registered via `this.info.setType`) and `src/typechecker/expressions.js` (`_fwdArgs`, already registered via `this.info.setType`).
    - Remove temporary `?? node?._type` fallbacks in `src/typechecker/operand-text.js`, `src/typechecker/init-order.js`, and `test/unit/side-tables-json.js`.
    - Update direct `_type` unit tests that read checker/lowered AST types:
      - `test/unit/types/identity.test.js`: destructure `{ ast, checker }` from `check(...)` and read `checker.info.typeOf(n)`.
      - `test/unit/compiler/assign-order.test.js`: return `{ stmt, checker }` from `firstAssign` so `isConst`/`isAggregate` read `checker.info.typeOf(n)` instead of `n._type`.
      - `test/unit/compiler/embed-lower.test.js`: assert `checker.info.typeOf(data)` / `checker.info.typeOf(spec._embedData)` instead of `._type` (if not already updated in `01-prep/02`).
    - Count check: `grep -rhvE '^\s*(//|\*)' src/typechecker/ test/unit/side-tables-json.js | grep -oE '\._type\b|(^|[^.])\b_type\s*:' | wc -l` drops to `0`. (Scoped to plan 03's files: 29 `_type` occurrences remain in `src/lower/functions.js` (20), `src/lower/range.js` (2), `src/link/wasm.js` (2), `src/backend/shared/elided-address.js` (2), `src/lower/globals.js` (1), `src/lower/fmt-formatters.js` (1), `src/lower/assign-order.js` (1) — owned by later plans 04–09 / 04-lowering, where the all-`src/` zero is their goal.)
  - Test: `node test/unit/run.js types/identity.test.js compiler/assign-order.test.js compiler/embed-lower.test.js compiler/side-tables-json.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the count check above
  - Done when: count check prints `0` across `src/typechecker/` and `test/unit/side-tables-json.js`, and unit + example snapshots and `npm run check` pass
