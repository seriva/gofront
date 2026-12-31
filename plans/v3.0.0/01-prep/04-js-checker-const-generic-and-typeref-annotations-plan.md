# JS Side Tables — Part 3A: Const, Generic & Type-Ref Annotations — Design Plan

**Version:** v3.0.0  
**Status:** Completed (2026-12-31)  
**Base branch:** main  
**Related:** Follows [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md) (Part 2B: `_type` exclusively in `Info`). First of three sequential annotation plans sized at ≤6 symbols per task: this plan migrates Families 1–3 (`24` downstream checker annotations: const/numeric/complex `14`, generic/core-type `3`, type-ref/conversion/assertion `7` incl. dead `_types`); [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md) migrates Families 4–6 (`22` annotations); [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) migrates Families 7–8 (`25` annotations) and `13` internal maps. Prerequisite for [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md), [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md), [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move Families 1–3 of the downstream-read checker AST annotations (`24` names: `6` const/scalar, `4` numeric-width, `4` complex, `3` generic/core-type, `6` live type-ref/conversion/assertion + delete dead `_types`) into `src/typechecker/info.js` (`Info`) using **Add → Dual-write → Migrate by layer → Drop** with ≤6 symbols per task, non-mutating `CodeGen` / `monomorph` side-table overrides, and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero AST reads, writes, synthetic object-literal keys, or `KEPT_CLONE_KEYS` entries remain for all `24` Family 1–3 names across `src/` and `test/unit/side-tables-json.js` (dead `_types` removed from both `src/typechecker/statements.js` and `src/lower/functions.js`; method calls/defs `_coreType()`, `_typedComplexConst()`, `_convTerms()`, `_typeArgs()` and unused param names excluded).
- `test/unit/side-tables-json.js` reads `_const`, `_cconst`, and `_typedComplexConst` solely from `info` (`entry.parsedInfo ?? entry.info` / `entry.info`), and `node test/unit/run.js compiler/side-tables-json.test.js` passes.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Families 1–3 (`23` live names + remove dead `_types`) → `src/typechecker/info.js` (`Info`) + non-mutating `CodeGen`/`monomorph` overlays + exact readers/writers across `src/` and `test/unit/side-tables-json.js` | `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_constLen`, `_c64Const`, `_f32Const`, `_is64Bit`, `_goDest`, `_typedComplexConst`, `_complexInit`, `_complexIncDec`, `_asComplex`, `_typeArgs`, `_genericFnType`, `_coreType`, `_isTypeRef`, `_isTypeConversion`, `_conversionTargetType`, `_convTerms`, `_assertType`, `_nilableUnion`, `_types` | |
| **Excluded: runtime / platform** | Same-named `TypeChecker` / `Parser` methods, unused callback parameter names, and synthetic clone-stripping unit test fixtures | `this._coreType(...)`, `this.checker?._coreType(...)`, `this._typedComplexConst(...)`, `this._convTerms(...)`, `Parser._typeArgs()`, `emit(e, call, _typeArgs, target)`, `test/unit/types/generics.test.js` `base.type._const = 10n` | Not AST annotations |
| **Excluded: deferred** | Families 4–8 (`47` downstream annotations) and `13` checker-internal maps | [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md), [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) | Split into Parts 3B–3C so every task stays ≤6 symbols and ≤~50 sites |
| **Excluded: deferred** | All `12` structural AST mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/07`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `97e7c843` (2026-12-28; re-audited after `01-prep/01` PR #487 merged at `754583fb`). All counts below exclude comment lines, method calls/defs (`_coreType()`, `_typedComplexConst()`, `_convTerms()`, `_typeArgs()`), and unused param names (`_typeArgs`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Family 1A: const & scalar (`6` names) | `97` AST prop accesses (`89`R + `8`W) + `1` synth key (`_const:` in `wasm/emit-builtins.js`) across `15` files (`98` total): `typechecker/` (`assignability.js` 14R, `constants.js` 17R+6W, `expressions.js` 7R+2W, `operand-text.js` 2R, `statements.js` 2R; `const-fold.js` has `0` code refs, comment only), `test/unit/side-tables-json.js` (2R), `lower/` (`assign-order.js` 1R in exported `hasOrderedOp`, `bounds.js` 2R, `functions.js` 3R), `backend/` (`js/expressions.js` 20R incl. `BUILTIN_GEN.cap` & standalone `complexConstParts`, `js/statements.js` 1R in standalone `isReusableIndex`, `wasm/emit-builtins.js` 4R+1S, `wasm/emit-exprs.js` 7R, `wasm/emit-stmts.js` 5R, `wasm/stdlib/simd.js` 2R) | Comment- & method-filtered Node AST probe across `src/` and `test/` on `97e7c843` |
| Family 1B: numeric-width (`4` names) | `28` AST prop accesses (`12`R + `16`W, zero WASM) across `6` files: `typechecker/` (`assignability.js` 10W, `constants.js` 2W incl. `= undefined` clear, `expressions.js` 3W, `statements.js` 1W), `backend/js/` (`expressions.js` 11R, `index.js` 1R) | Comment- & method-filtered Node AST probe across `src/` on `97e7c843` |
| Family 1C: complex (`4` names) | `23` AST prop accesses (`18`R + `5`W) + `2` synth keys (`_complexIncDec:` in `js/statements.js` `_withBoundTargets`, `_typedComplexConst:` in `wasm/emit-builtins.js`) across `11` files (`25` total): `typechecker/` (`assignability.js` 1W, `constants.js` 3W incl. `= undefined` clear + unrelated method `_typedComplexConst()`, `operand-text.js` 1R, `statements.js` 1W), `test/unit/side-tables-json.js` (1R), `backend/` (`js/expressions.js` 4R incl. standalone `complexConstParts`, `js/index.js` 1R, `js/statements.js` 5R+1S, `wasm/emit-builtins.js` 1R+1S, `wasm/emit-exprs.js` 3R, `wasm/emit-stmts.js` 2R) | Comment- & method-filtered Node AST probe across `src/` and `test/` on `97e7c843` |
| Family 2: generic & core-type (`3` names) | `104` AST prop accesses (`85`R + `19`W) + `1` synth key (`_typeArgs:` in `js/type-info.js` `_assertTypeNode`) + `1` `KEPT_CLONE_KEYS` string (`"_typeArgs"` in `wasm/monomorph.js`) across `12` files (`106` total): `typechecker/` (`expressions.js` 5R+13W incl. `= undefined` clear, `resolve.js` 2W, `statements.js` 2R+1W; `assignability.js` has `0` AST refs, only `this._coreType()` method call), `lower/` (`errors-as.js` 2W in `link(chk)`, `fmt-formatters.js` 3R, `gen-types.js` 1R, `json-codecs.js` 8R), `backend/` (`js/expressions.js` 22R + 2 `this.checker?._coreType()` method calls, `js/statements.js` 4R, `js/type-info.js` 5R+1S, `wasm/monomorph.js` 33R+1W+1 `KEPT_CLONE_KEYS`, `wasm/natives.js` 2R + 2 unused `_typeArgs` params) | Comment- & method-filtered Node AST probe across `src/` on `97e7c843` |
| Family 3: type-ref/conversion/assertion (`7` names) | `78` AST prop accesses (`57`R + `21`W) + `2` synth keys (`_assertType:` in `js/type-info.js` `_assertTypeNode`) across `17` files (`80` total; `wasm/monomorph.js` has `0` Family 3 refs): `typechecker/` (`assignability.js` 2R, `constants.js` 3R incl. private `hasCallOrReceive`, `expressions.js` 14R+15W + unrelated `_convTerms()` method, `index.js` 1R / 0W, `resolve.js` 2W, `statements.js` 4R+2W + 1 dead `_types` W), `lower/` (`assign-order.js` 1R in `hasOrderedOp`, `functions.js` 1R+1W dead `stmt._types` updater in `splitForwardedReturn`, `ownership.js` 1R, `reachability.js` 2R in `noteHandOver` & `runsCode`, `walk.js` 1R in exported `hasCallOrReceive`), `backend/` (`js/expressions.js` 14R, `js/statements.js` 1R, `js/type-info.js` 3R+2S, `wasm/emit.js` 2R, `wasm/emit-builtins.js` 2R, `wasm/emit-stmts.js` 5R) | Comment- & method-filtered Node AST probe across `src/` on `97e7c843` |
| Cross-layer & non-mutation seams | (1) `src/typechecker/assignability.js` `_markStructCopy` shallow-copies `operand` → `inner` and wipes `operand`: needs `Info.moveNode(operand, inner)` so all `Info` annotations transfer to `inner` and leave `operand`; (2) `CodeGen._typeInfo` (`src/backend/js/index.js`) is passed into `src/lower/` (`lhsOperandBinds`, `hasOrderedOp`, `hasCallOrReceive`, `collectReferencedNames`) and must expose `constOf` & `isTypeConversion`; (3) `CodeGen` synthetic/derived overrides (`statements.js` `_withBoundTargets` `_complexIncDec`, `type-info.js` `_assertTypeNode` `_typeArgs`/`_assertType`) must use `CodeGen`-local `WeakMap`s so `PackageCache` `unit.info` is never mutated; (4) `wasm/emit-builtins.js` `emitCallExpr` synthetic `{ targetType, expr, _const, _typedComplexConst }` passes `call` as `sourceNode` into `emitTypeConversion` instead of leaking into `Info`, and `{ ...call, ... }` spreads call `this.info?.copyNode(call, copy)` so all annotations survive; (5) `wasm/monomorph.js` clones generic templates repeatedly and mutates `_typeArgs` in `renameNodeInPlace`: needs a cloned `workingInfo` threaded through `cloneAst`, `disambiguateLocalTypes`, `localTypeSig`, `collectGenericUsages`, `substituteTypesInAst`, and `rewriteGenericReferences`; (6) exported `hasOrderedOp` (`assign-order.js`), `hasCallOrReceive` (`walk.js`), and `runsCode` (`reachability.js`) need trailing optional `info = null` | Direct read of `assignability.js`, `backend/js/{index,expressions,statements,type-info}.js`, `backend/wasm/{emit-builtins,emit-exprs,monomorph}.js`, `lower/{walk,assign-order,functions,reachability,errors-as}.js` on `97e7c843` |

---

## Approach

### 1. Architecture & Design Decisions
- **Pinned `Info` API (`src/typechecker/info.js`, Task 1):** All `23` live Family 1–3 annotations live in dedicated `Map` fields on `Info` (so `cloneWithRemap`, `mergeFrom`, `copyNode`, `remapInPlace`, `deleteNode`, and `moveNode` cover all of them generically via `v instanceof Map`). Value setters clear the entry on `v === null || v === undefined` (preserving `0` for `constInt`/`constLen`); boolean flag getters return `Boolean(...)` and setters delete when falsy.
- **≤6 symbols per task, Add → Dual-write → Migrate by layer → Drop (Tasks 1–11):** Task 1 adds all `23` `Map`s, accessors, and `deleteNode`/`moveNode` to `Info`; Tasks 2–10 migrate each ≤6-symbol group by layer (splitting Family 2 JS vs WASM `monomorph.js` so `monomorph.js`'s `workingInfo` cloning gets its own focused task); Task 11 drops all temporary Family 1–3 AST dual-writes across `src/typechecker/` and `src/lower/errors-as.js`.
- **Non-mutating `CodeGen` local overrides & `_typeInfo` adapter:** `CodeGen` (`src/backend/js/index.js`) adds `constOf` (Task 2) and `isTypeConversion` (Task 9) to `this._typeInfo`, and uses `WeakMap` overlays (`_localComplexIncDec`, `_localTypeArgs`, `_localAssertType`) for synthetic/derived overrides (`_withBoundTargets`, `_assertTypeNode`) so cached `PackageCache` `unit.info` is never mutated.
- **WASM `sourceNode`, `copyNode`, and `monomorph.js` `workingInfo`:** `emitTypeConversion(conv, sourceNode = conv)` / `_emitFoldedFloatConversion(conv, toWType, sourceNode = conv)` reads folded constants from `sourceNode` (`call`) without leaking throwaway wrapper objects into `Info`; `emit-builtins.js` `{ ...call, ... }` spreads call `this.info?.copyNode(call, copy)` so every `Info` annotation survives; `monomorphise` clones `workingInfo = info ? info.cloneWithRemap(null) : new Info()` and threads it through cloning, renaming, substitution, and rewriting without mutating input `info`.
- **Comment- and method-safe grep count checks:** Every task ends with a deterministic comment-filtered, method-call-safe `grep` check verifying its target symbols (including synthetic keys and `KEPT_CLONE_KEYS`) drop to `0`.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `PackageCache` cached `Info` instances are never mutated by `CodeGen` or `monomorphise`.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- Clearing writes (`null`/`undefined` in `constants.js` `_noteConst` & `_realizeComplexNode`, `expressions.js` `_literalType`): `set*(node, v)` deletes the map key when `v === null || v === undefined` (or falsy for boolean flags) rather than storing `null`/`undefined`.
- Zero-valued numeric annotations (`_constInt = 0`, `_constLen = 0`): setters check `v === null || v === undefined` (NOT `!v`), and callers check `!== undefined` / `!= null` / `typeof ... === "number"`.
- `_markStructCopy` (`src/typechecker/assignability.js`): calls `this.info.moveNode(operand, inner)` before `this.info.setType(operand, target)` so `inner` receives every `Info` annotation that belonged to `operand` and `operand` (now a `TypeConversion`) is clean.
- `src/backend/wasm/monomorph.js` `KEPT_CLONE_KEYS`: remove `"_typeArgs"` in Task 8, but KEEP `"_structFields"` (a property on checker struct *type objects*, not an AST annotation).
- Method-name collisions: `this._coreType(...)` / `this.checker?._coreType(...)`, `this._typedComplexConst(...)`, `this._convTerms(...)`, and `Parser._typeArgs()` are class methods, NOT AST annotations — never rewrite them.

---

## Implementation Tasks

- [x] Task 1: Add Family 1–3 `Map`s, camelCase accessors (`23` live names), and `deleteNode`/`moveNode` to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add `deleteNode(node)` (no-op if `!node`; deletes `node` from every `v instanceof Map` field) and `moveNode(from, to)` (no-op if `!from || !to || from === to`; calls `this.copyNode(from, to); this.deleteNode(from);`) on `Info`.
    - Add the `23` `Map` fields and accessors (exclude dead `_types`, deleted in Task 9). Value getters return `node ? this.<map>.get(node) : undefined` and value setters delete on `v === null || v === undefined` (preserving `0`); boolean flag getters return `Boolean(node && this.<map>.get(node))` and setters delete when `!v`:
      - Family 1A: `consts` (`constOf`/`setConst`), `cconsts` (`cconstOf`/`setCconst`), `intConsts` (`isIntConst`/`setIntConst`), `floatConsts` (`isFloatConst`/`setFloatConst`), `constInts` (`constIntOf`/`setConstInt`), `constLens` (`constLenOf`/`setConstLen`).
      - Family 1B: `c64Consts` (`isC64Const`/`setC64Const`), `f32Consts` (`isF32Const`/`setF32Const`), `is64Bits` (`is64Bit`/`set64Bit`), `goDests` (`isGoDest`/`setGoDest`).
      - Family 1C: `typedComplexConsts` (`typedComplexConstOf`/`setTypedComplexConst`), `complexInits` (`complexInitOf`/`setComplexInit`), `complexIncDecs` (`complexIncDecOf`/`setComplexIncDec`), `asComplexes` (`isAsComplex`/`setAsComplex`).
      - Family 2: `typeArgs` (`typeArgsOf`/`setTypeArgs`), `genericFnTypes` (`genericFnTypeOf`/`setGenericFnType`), `coreTypes` (`coreTypeOf`/`setCoreType`).
      - Family 3: `typeRefs` (`isTypeRef`/`setTypeRef`), `typeConversions` (`isTypeConversion`/`setTypeConversion`), `conversionTargetTypes` (`conversionTargetTypeOf`/`setConversionTargetType`), `convTerms` (`convTermsOf`/`setConvTerms`), `assertTypes` (`assertTypeOf`/`setAssertType`), `nilableUnions` (`isNilableUnion`/`setNilableUnion`).
    - Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip value & boolean accessors across Families 1–3, `0` preservation (`setConstInt(n, 0)`, `setConstLen(n, 0)`), `null`/`undefined`/`false` deletion, `deleteNode`, `moveNode`, `cloneWithRemap`, and `mergeFrom`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [x] Task 2: Family 1A (`6` const/scalar names) — dual-write in `src/typechecker/`, wire `_markStructCopy`/`_typeInfo.constOf`, and migrate checker, `side-tables-json.js`, and `src/lower/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`, `src/lower/assign-order.js`, `src/lower/bounds.js`, `src/lower/functions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `test/unit/side-tables-json.js`
  - Spec:
    - Dual-write all `8` writes of `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, and `_constLen` (`constants.js` 6 incl. `null` clears in `_noteConst` & `_realizeComplexNode`, `expressions.js` 2) into `this.info` alongside temporary AST writes (dropped in Task 11).
    - In `src/typechecker/assignability.js` (`_markStructCopy`): call `this.info.moveNode(operand, inner)` before `this.info.setType(operand, target)` so `inner` inherits all `Info` annotations and `operand` is cleanly cleared.
    - Migrate all `42` checker reads (`assignability.js` 14, `constants.js` 17, `expressions.js` 7, `statements.js` 2, `operand-text.js` 2 in `operandKind` via `info?.constOf(node) ?? info?.cconstOf(node)`), `2` reads in `test/unit/side-tables-json.js` (`nodePayload`: `info?.constOf(node) ?? info?.cconstOf(node)`), and `6` reads in `src/lower/`:
      - `src/lower/assign-order.js`: exact old → new signature `hasOrderedOp(n)` → `hasOrderedOp(n, info = null)` (reading `info?.constOf(n)`), forwarding `info` from `lhsOperandBinds`.
      - `src/lower/bounds.js`: thread `info` into `constInt(node, info)` (called from `markInBoundsIndexes`).
      - `src/lower/functions.js`: thread `info` into `isDeferConstant(arg, info)` and `isRetypedUntyped(e, info)` (called from `normalizeDefers` / `deferTempType`).
    - In `src/backend/js/index.js`: add `constOf: (n) => this.info?.constOf(this._infoNode(n))` to `this._typeInfo`; in `src/backend/js/statements.js`: pass `this._typeInfo` to `hasOrderedOp(e.index, this._typeInfo)`.
    - Count checks:
      - `grep -hvE '^\s*(//|\*)' src/lower/assign-order.js src/lower/bounds.js src/lower/functions.js src/typechecker/operand-text.js test/unit/side-tables-json.js | grep -oE '\._(const|cconst|intConst|floatConst|constInt|constLen)\b' | wc -l` drops `10 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/typechecker/assignability.js src/typechecker/constants.js src/typechecker/expressions.js src/typechecker/statements.js | grep -oE '\._(const|cconst|intConst|floatConst|constInt|constLen)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `40 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `node test/unit/run.js compiler/side-tables-json.test.js`, and run both count checks above
  - Done when: both count checks print `0` and snapshot + `npm run check` pass
- [x] Task 3: Family 1A (`6` const/scalar names) — migrate `src/backend/js/` and `src/backend/wasm/` (`39` reads + `1` synth removal)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/stdlib/simd.js`
  - Spec:
    - JS backend (`21` reads):
      - `src/backend/js/expressions.js` (`20` reads): read via `this.info?.<getter>(this._infoNode(node))`. Tricky non-`this` anchors: `BUILTIN_GEN.cap(s, e)` uses `s.info?.constLenOf(s._infoNode(e))`; standalone `complexConstParts(e, depth = 0, info = null, resolveNode = (n) => n)` and `complexConstNeg(e, depth, info, resolveNode)` read `info?.constOf(resolveNode(e))` (caller `_genComplex64Const` passes `this.info, (n) => this._infoNode(n)`).
      - `src/backend/js/statements.js` (`1` read): standalone `isReusableIndex(e, vars, isBoxed, isConst)` reads `isConst(e)` (caller passes `(n) => Boolean(this.info?.constOf(this._infoNode(n)))`).
    - WASM backend (`18` reads + `1` synth removal + spread `copyNode`):
      - `src/backend/wasm/emit-exprs.js` (`7` reads): read via `this.info?.constOf(...)`; add trailing `sourceNode = conv` to `emitTypeConversion(conv, sourceNode = conv)` and `_emitFoldedFloatConversion(conv, toWType, sourceNode = conv)` (reading `this.info?.constOf(sourceNode)`).
      - `src/backend/wasm/emit-builtins.js` (`4` reads + `1` synth removal): read `this.info?.constLenOf(call)`; in `emitCallExpr`, pass `call` as `sourceNode` to `this.emitTypeConversion({ targetType: ..., expr: call.args[0], _typedComplexConst: call._typedComplexConst }, call)` and drop `_const: call._const` (Task 5 drops `_typedComplexConst`); upgrade the `3` `{ ...call, ... }` spreads (`_splitForwardedArgs`, `_splitForwardedBuiltin`, `emitCallExpr` `deqFunc`) to call `this.info?.copyNode(call, copy)` so all `Info` annotations survive.
      - `src/backend/wasm/emit-stmts.js` (`5` reads) and `src/backend/wasm/stdlib/simd.js` (`2` reads in `_constIntValue`): read via `this.info?.constOf(...)` / `this.info?.constIntOf(node)`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ | grep -oE '\._(const|cconst|intConst|floatConst|constInt|constLen)\b|(^|[^.])\b_const\s*:' | wc -l` drops `40 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/` and snapshot + `npm run check` pass
- [x] Task 4: Family 1B (`4` numeric-width names) — dual-write & migrate checker and JS backend (`16` writes + `12` reads, zero WASM)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/statements.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`
  - Spec:
    - Dual-write all `16` writes of `_c64Const`, `_f32Const`, `_is64Bit`, and `_goDest` (`assignability.js` 10, `constants.js` 2 incl. `this.info.setC64Const(node, false)` clear in `_realizeComplexNode`, `expressions.js` 3, `statements.js` 1) into `this.info` alongside temporary AST writes (dropped in Task 11).
    - Migrate all `12` JS backend reads (`js/expressions.js` 11, `js/index.js` 1) to `this.info?.<getter>(this._infoNode(node))` (boolean getters return `true`/`false`, matching `=== true` checks).
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ | grep -oE '\._(c64Const|f32Const|is64Bit|goDest)\b' | wc -l` drops `12 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/` and snapshot + `npm run check` pass
- [x] Task 5: Family 1C (`4` complex names) — dual-write & migrate checker, `side-tables-json.js`, and backends (`5` writes + `18` reads + `2` synth removals)
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/operand-text.js`, `src/typechecker/statements.js`, `test/unit/side-tables-json.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Dual-write all `5` writes of `_typedComplexConst`, `_complexInit`, `_complexIncDec`, and `_asComplex` (`assignability.js` 1, `constants.js` 3 incl. `setComplexInit(node, null)` clear in `_realizeComplexNode` — leave `this._typedComplexConst(expr, scope)` method def/call untouched, `statements.js` 1) into `this.info` alongside temporary AST writes (dropped in Task 11).
    - Migrate `operand-text.js` (`operandKind`: `info?.typedComplexConstOf(node)`) and `test/unit/side-tables-json.js` (`nodePayload`: `info?.typedComplexConstOf(node)`).
    - JS backend (`10` reads + `1` synth removal):
      - In `src/backend/js/index.js`: add `this._localComplexIncDec = new WeakMap()` and `_complexIncDecOf(stmt) { return this._localComplexIncDec.get(stmt) ?? this.info?.complexIncDecOf(this._infoNode(stmt)); }`; migrate `1` `_asComplex` read.
      - In `src/backend/js/statements.js`: migrate `5` `_complexIncDec` reads to `this._complexIncDecOf(stmt)`; in `_withBoundTargets`, store the derived `AssignStmt` in `this._localComplexIncDec.set(derived, this._derive(c, { lhs: c.lhs.map(swap) }))` instead of attaching `_complexIncDec:` onto the derived AST node (never mutating cached `this.info`).
      - In `src/backend/js/expressions.js`: migrate `2` `_asComplex` reads and `2` `_complexInit` reads in standalone `complexConstParts` (`info?.complexInitOf(resolveNode(e))`).
    - WASM backend (`6` reads + `1` synth removal):
      - `src/backend/wasm/emit-builtins.js`: drop `_typedComplexConst: call._typedComplexConst` from `emitCallExpr` (`sourceNode = call` from Task 3 supplies it).
      - `src/backend/wasm/emit-exprs.js` (`3` reads: `_emitFoldedFloatConversion` reads `this.info?.typedComplexConstOf(sourceNode)`, `emitIdent` reads `this.info?.complexInitOf(ident)`) and `src/backend/wasm/emit-stmts.js` (`2` reads in `emitIncDecStmt`).
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ src/typechecker/operand-text.js test/unit/side-tables-json.js | grep -oE '\._(typedComplexConst|complexInit|complexIncDec|asComplex)\b|(^|[^.])\b_(typedComplexConst|complexIncDec)\s*:' | wc -l` drops `20 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `node test/unit/run.js compiler/side-tables-json.test.js`, and run the count check above
  - Done when: count check prints `0` and snapshot + `npm run check` pass
- [x] Task 6: Family 2 (`3` generic/core-type names) — dual-write in `src/typechecker/` & `src/lower/errors-as.js`, and migrate checker + `src/lower/` (`18` writes + `19` reads)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/gen-types.js`, `src/lower/json-codecs.js`
  - Spec:
    - Dual-write all `16` checker writes (`expressions.js` 13 incl. `this.info.setCoreType(expr, null)` clear in `_literalType`, `resolve.js` 2, `statements.js` 1) into `this.info`, and dual-write the `2` writes in `src/lower/errors-as.js` (`link = (chk) => ...`: `chk.info.setTypeArgs(n, typeArgs); chk.info.setGenericFnType(n, generic);`) alongside temporary AST writes (all `18` dropped in Task 11). Leave all `this._coreType(...)` / `s._coreType(...)` method calls & definition untouched.
    - Migrate all `7` checker reads (`expressions.js` 5, `statements.js` 2) to `this.info.typeArgsOf(...)` / `genericFnTypeOf(...)` / `coreTypeOf(...)`.
    - Migrate all `12` `src/lower/` reads: `fmt-formatters.js` (3R in `genericInstance` via `this.checker.info`), `gen-types.js` (1R in `collectProgramTypes` via per-program `info` from `infoOf`), `json-codecs.js` (8R in `hasDepGenericAnyDecode` & `collectInstantiations` via `checker.info`).
    - Count checks:
      - `grep -rhvE '^\s*(//|\*)' src/lower/ | grep -oE '\._(typeArgs|genericFnType|coreType)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `12 → 0` (only the `2` temporary dual-writes in `errors-as.js` remain until Task 11).
      - `grep -hvE '^\s*(//|\*)' src/typechecker/expressions.js src/typechecker/resolve.js src/typechecker/statements.js | grep -oE '\._(typeArgs|genericFnType|coreType)\b(\s*(\(|=[^=]))?' | grep -cvE '\(|=\s*[^=]|=$'` drops `7 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both count checks above
  - Done when: both read count checks print `0` and snapshot + `npm run check` pass
- [x] Task 7: Family 2 (`3` generic/core-type names) — migrate `src/backend/js/` (`31` reads + `1` synth `_typeArgs:`)
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`
  - Spec:
    - In `src/backend/js/index.js`: add `this._localTypeArgs = new WeakMap()` and `_typeArgsOf(node) { return this._localTypeArgs.get(node) ?? this.info?.typeArgsOf(this._infoNode(node)); }`.
    - In `src/backend/js/type-info.js` (`5` reads + `1` synth `_typeArgs:`): migrate `_typeArgsMention`, `_instantiationUsesTypeInfo`, and `_callUsesTypeInfo` to `this._typeArgsOf(...)` / `this.info?.genericFnTypeOf(this._infoNode(...))`; in `_assertTypeNode(t)`, construct `node = { kind: "GenericTypeName", name: t.name, _assertType: t }` (Task 10 removes `_assertType:`) and register `this._localTypeArgs.set(node, t.typeArgs)` without mutating cached `this.info`.
    - Migrate `src/backend/js/expressions.js` (`22` AST reads — leave the `2` `this.checker?._coreType(t)` method calls in `_refKind` and `_isMapLit` untouched!) and `src/backend/js/statements.js` (`4` `_coreType` reads) to `this._typeArgsOf(...)` / `this.info?.genericFnTypeOf(this._infoNode(...))` / `this.info?.coreTypeOf(this._infoNode(...))`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/js/ | grep -oE '\._(typeArgs|genericFnType|coreType)\b(\s*\()?|(^|[^.])\b_typeArgs\s*:' | grep -cv '('` drops `32 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/js/` and snapshot + `npm run check` pass
- [x] Task 8: Family 2 (`3` generic/core-type names) — migrate `src/backend/wasm/monomorph.js` and `src/backend/wasm/natives.js` (`35` reads + `1` write + `KEPT_CLONE_KEYS`)
  - Files: `src/backend/wasm/monomorph.js`, `src/backend/wasm/natives.js`
  - Spec:
    - In `src/backend/wasm/monomorph.js` (`33` reads + `1` write + `1` `KEPT_CLONE_KEYS` entry):
      - Inside `monomorphise(programs, checker, info = checker?.info ?? null)`, allocate `const workingInfo = info ? info.cloneWithRemap(null) : new Info();` so input `info` is never mutated.
      - Thread `workingInfo` into `cloneAst` / `cloneAstNode`: when cloning an AST node, copy `const ta = workingInfo?.typeArgsOf(node); if (ta) workingInfo.setTypeArgs(copy, cloneAst(ta, open, workingInfo, forwarderTypes));` (cloning the type objects so `renameTypeObj` stays isolated per specialization). Remove `"_typeArgs"` from `KEPT_CLONE_KEYS` (KEEP `"_structFields"`, which belongs to checker struct *type objects*).
      - Thread `workingInfo` through `disambiguateLocalTypes` → `visitLocalRenameNode` → `renameNodeInPlace` (`const ta = workingInfo?.typeArgsOf(node); if (ta) workingInfo.setTypeArgs(node, ta.map((t) => renameTypeObj(t, renames)));`), `localTypeSig`, `collectGenericUsages`, `substituteTypesInAst` → `resolvedTypeArgs`, and `rewriteGenericReferences` — replacing all `33` `_typeArgs` reads with `workingInfo?.typeArgsOf(...)`.
    - In `src/backend/wasm/natives.js` (`2` reads in `emitWasmNative`): replace `call._typeArgs ?? call.func?._typeArgs ?? []` with `emitter.info?.typeArgsOf(call) ?? emitter.info?.typeArgsOf(call.func) ?? []` (leave unused `_typeArgs` param names in `emit(e, call, _typeArgs, target)` untouched).
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/wasm/ | grep -oE '\._(typeArgs|genericFnType|coreType)\b|"_typeArgs"' | wc -l` drops `37 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/wasm/` and snapshot + `npm run check` pass
- [x] Task 9: Family 3 (`6` live type-ref/conversion/assertion names + delete dead `_types`) — dual-write & migrate `src/typechecker/` and `src/lower/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/assign-order.js`, `src/lower/functions.js`, `src/lower/ownership.js`, `src/lower/reachability.js`, `src/lower/walk.js`, `src/backend/js/index.js`
  - Spec:
    - Dual-write all `19` live Family 3 writes (`expressions.js` 15, `resolve.js` 2, `statements.js` 2) into `this.info` alongside temporary AST writes (dropped in Task 11). Leave `this._convTerms(t, scope)` method def/calls in `expressions.js` untouched.
    - Delete dead `_types` completely: remove `stmt._types = types;` in `src/typechecker/statements.js` (`_checkReturnStmt`) AND remove the dead `if (Array.isArray(stmt._types)) stmt._types = ...;` updater in `src/lower/functions.js` (`splitForwardedReturn`).
    - Migrate all `24` checker reads (`assignability.js` 2, `constants.js` 3 incl. private `hasCallOrReceive(node, info)` called with `this.info`, `expressions.js` 14, `index.js` 1, `statements.js` 4) to `this.info`.
    - Migrate `src/lower/` reads & thread `info`:
      - `src/lower/walk.js`: exact old → new signature `hasCallOrReceive(node)` → `hasCallOrReceive(node, info = null)`, temporarily reading `info ? info.isTypeConversion(node) : Boolean(node._isTypeConversion)` (fallback dropped in Task 10 once backend callers pass `info`).
      - `src/lower/assign-order.js`: read `info?.isTypeConversion(n)` in `hasOrderedOp`, and pass `info` to `hasCallOrReceive(..., info)` in `lhsOperandBinds`.
      - `src/lower/functions.js`: pass `info` to `hasCallOrReceive(operand.func, info)` in `splitForwardedArgs`.
      - `src/lower/ownership.js`: read `info?.isTypeConversion(node)` in `collectReferencedNames`.
      - `src/lower/reachability.js`: read `info?.isTypeConversion(node)` in `noteHandOver`, and update `runsCode(spec)` → `runsCode(spec, info = null)` (called with `unit.info` from `BuildReach._seedUnit`).
    - In `src/backend/js/index.js`: add `isTypeConversion: (n) => this.info?.isTypeConversion(this._infoNode(n)) ?? false` to `this._typeInfo`.
    - Count checks:
      - `grep -hvE '^\s*(//|\*)' src/lower/assign-order.js src/lower/functions.js src/lower/ownership.js src/lower/reachability.js | grep -oE '\._(isTypeRef|isTypeConversion|conversionTargetType|convTerms|assertType|nilableUnion|types)\b' | wc -l` drops `6 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/typechecker/assignability.js src/typechecker/constants.js src/typechecker/expressions.js src/typechecker/index.js src/typechecker/resolve.js src/typechecker/statements.js | grep -oE '\._(isTypeRef|isTypeConversion|conversionTargetType|convTerms|assertType|nilableUnion|types)\b(\s*(\(|=[^=]))?' | grep -cvE '\(|=\s*[^=]|=$'` drops `24 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run both count checks above
  - Done when: dead `_types` is deleted, both read count checks print `0`, and snapshot + `npm run check` pass
- [x] Task 10: Family 3 (`6` live type-ref/conversion/assertion names) — migrate `src/backend/js/` and `src/backend/wasm/`, wire backend `hasCallOrReceive` callers, and drop `walk.js` fallback
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-stmts.js`, `src/lower/walk.js`
  - Spec:
    - JS backend (`18` reads + `2` synth `_assertType:` + `7` `hasCallOrReceive` callers):
      - In `src/backend/js/index.js`: add `this._localAssertType = new WeakMap()` and `_assertTypeOf(node) { return this._localAssertType.get(node) ?? this.info?.assertTypeOf(this._infoNode(node)); }`.
      - In `src/backend/js/type-info.js`: migrate `3` reads (`_callUsesTypeInfo`, `_dynTypeCheck`), and in `_assertTypeNode(t)` register both synthetic nodes via `this._localAssertType.set(node, t)` instead of `_assertType: t` (never mutating cached `this.info`).
      - In `src/backend/js/expressions.js` (`14` reads + `1` `hasCallOrReceive` call) and `src/backend/js/statements.js` (`1` read + `6` `hasCallOrReceive` calls): migrate to `this._assertTypeOf(...)` / `this.info?.<getter>(this._infoNode(...))` and pass `this._typeInfo` to every `hasCallOrReceive(..., this._typeInfo)` call.
    - WASM backend (`9` reads + `4` `hasCallOrReceive` callers; `monomorph.js` has `0` Family 3 refs):
      - Migrate `src/backend/wasm/emit.js` (`2` reads), `src/backend/wasm/emit-builtins.js` (`2` reads + `2` `hasCallOrReceive(..., this.info)` calls), and `src/backend/wasm/emit-stmts.js` (`5` reads + `2` `hasCallOrReceive(..., this.info)` calls) to `this.info`.
    - In `src/lower/walk.js`: drop temporary `node._isTypeConversion` fallback in `hasCallOrReceive(node, info = null)` so it checks `!info?.isTypeConversion(node)` exclusively.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ src/lower/walk.js | grep -oE '\._(isTypeRef|isTypeConversion|conversionTargetType|convTerms|assertType|nilableUnion)\b|(^|[^.])\b_assertType\s*:' | wc -l` drops `30 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` across `src/backend/` and `src/lower/walk.js`, and snapshot + `npm run check` pass
- [x] Task 11: Drop all temporary Family 1–3 AST dual-writes in `src/typechecker/` and `src/lower/errors-as.js`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/errors-as.js`
  - Spec:
    - Remove all temporary AST writes (`64` checker writes across these `5` `src/typechecker/` files + `2` writes in `src/lower/errors-as.js` `link(chk)`) for the `23` live Family 1–3 names so they live exclusively in `Info`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/ test/unit/side-tables-json.js | grep -oE '\._(const|cconst|intConst|floatConst|constInt|constLen|c64Const|f32Const|is64Bit|goDest|typedComplexConst|complexInit|complexIncDec|asComplex|typeArgs|genericFnType|coreType|isTypeRef|isTypeConversion|conversionTargetType|convTerms|assertType|nilableUnion|types)\b(\s*\()?|(^|[^.])\b_(const|typedComplexConst|complexIncDec|typeArgs|assertType)\s*:|"_typeArgs"' | grep -cv '('` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, `node test/unit/run.js compiler/side-tables-json.test.js`, and run the count check above
  - Done when: count check prints `0` across `src/` and `test/unit/side-tables-json.js`, and unit + example snapshots and `npm run check` pass
