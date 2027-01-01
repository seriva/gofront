# JS Side Tables — Part 3C: Interface, Statement & Internal Annotations — Design Plan

**Version:** v3.0.0  
**Status:** In Progress  
**Base branch:** main  
**Related:** Follows [05-js-checker-resolution-call-and-forwarding-plan.md](05-js-checker-resolution-call-and-forwarding-plan.md) (Part 3B: Families 4–6). Third and final annotation plan sized at ≤5–7 symbols per task: migrates Families 7–8 (`25` downstream checker annotations: interface boxing `4`, interface keys `4`, stmt/lvalue `5`, composite `4` incl. `_index`, map `3`, range/embed `5`) into `src/typechecker/info.js` and moves all `13` checker-internal AST annotations off AST nodes (checker-private `Map`s on `TypeChecker`, a module-level `WeakMap` for `_sizeExpr` preserving `ParseCache` until `01-prep/07`, and a fresh `UnionConstraint` type object in `src/typechecker/resolve.js`). Prerequisite for [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md), [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move Families 7–8 of the downstream-read checker AST annotations (`25` names) into `src/typechecker/info.js` (`Info`) using **Add → Dual-write → Migrate by layer → Drop** with ≤5 symbols per task, non-mutating `CodeGen` overlays & `_typeInfo` adapter methods, and exact unit-test updates, and move all `13` checker-internal AST annotations off parsed AST nodes (in two small slices), leaving zero `._x =` / `??=` / `Object.assign` annotation writes onto parsed AST nodes anywhere in `src/typechecker/`, with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero `._x =` / `??=` / `Object.assign` annotation writes onto parsed AST nodes remain anywhere in `src/typechecker/` (excluding `this._*`, type-object properties, and `_line`/`_col` position keys on synthetic nodes), confirmed by the Task 12 write-inventory check (`0` hits).
- All `72` live downstream-read checker AST annotations (`_type` + Families 1–8) live exclusively in `Info`, confirmed by the Task 10 repo-wide grep check (`210 → 0` for Families 7–8).
- Direct unit tests in `test/unit/types/identity.test.js` (`_ifaceBox`, `_ifacePtrFields`), `test/unit/compiler/lower.test.js` (`_addressTaken`, `_embedKind`), and `test/unit/compiler/embed-lower.test.js` (`lowerEmbeds` passing `info`) read/populate `Info` instead of AST properties and pass.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Families 7–8 (`25` AST annotation names, incl. `_index` for `compositeLitIndices`/`compositeLitMaxIndex` and `holder` tokens for `_rangeBox`/`_fwdIface`) → `src/typechecker/info.js` (`Info`) + non-mutating `CodeGen` overlays/`_typeInfo` + exact readers/writers/tests across `src/` and `test/unit/` | `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, `_ifacePtrFields`, `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, `_ifaceKeyType`, `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, `_implicitDeref`, `_blankField`, `_positionalField`, `_index`, `_elemType`, `_mapKeyEnc`, `_mapKeyType`, `_mapValueType`, `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, `_embedType` | |
| **In scope: core** | All `13` checker-internal AST annotations → checker-private `Map`s on `TypeChecker`, module-level `WeakMap` for `_sizeExpr` (until `01-prep/07` removes `ArrayType.size` mutation), and fresh `UnionConstraint` type object in `src/typechecker/resolve.js` | `_constBusy`, `_constRaw`, `_constReported`, `_genericOk`, `_implicitStructConv`, `_isDeferCall`, `_jsCallback`, `_nameOk`, `_scope`, `_selectorBase`, `_sizeExpr`, `_typeRefOk`, `_universe` | Clears every remaining `._x` AST write in `src/typechecker/` |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x`), same-named `TypeChecker` methods, parser position keys `_line`/`_col`, properties on type objects, and `src/dts-parser.js` `.d.ts` `_scope` | `this._currentFile`, `this.info`, `this._embedKind(type)`, `this._constRaw(expr, scope)`, `struct._fieldOwner`, `named._pkgName`, TypedArray type-object `_elemType` (`src/typechecker/stdlib/web.js`, `assignability.js`), `UnionConstraint`/`namespace` type-object `_scope` (`assignability.js`, `expressions.js`, `types.js`, `src/dts-parser.js`) | Not checker AST annotations |
| **Excluded: deferred** | Families 1–6 (`46` live names + dead `_types`) | `01-prep/04`–`05` | Completed in Parts 3A–3B |
| **Excluded: deferred** | All `12` structural (non-`_`) AST mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/07`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `fb1929ae` (2026-12-28; re-audited after `01-prep/01` PR #487 merged at `754583fb`). All counts below exclude comment lines, `TypeChecker` methods (`_embedKind()`, `_constRaw()`), and type-object properties (`_elemType` on TypedArray types, `_scope` on `UnionConstraint`/`namespace` types).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Family 7A: interface boxing (`4` names) | `63` AST/holder occurrences in `src/` (`4`W + `2`R [incl. `"_ifaceSrc" in holder`] + `8` clears + `5` lower R + `40` backend R + `4` backend synth clears) across `9` files + `4`R in `test/unit/types/identity.test.js`: `typechecker/` (`assignability.js` 4W, `statements.js` 2R), `lower/` (`errors-as.js` 4 clears, `fmt-formatters.js` 1R + 4 clears, `gen-types.js` 4R, plus `functions.js` `forwardTemps` `...holders[i]` spread), `backend/js/` (`expressions.js` 31R, `index.js` 1R + 4 synth clears in `_tupleToIfaceSpec`, `statements.js` 5R, `type-info.js` 3R; zero WASM) | Comment-filtered Node classifier probe across `src/` and `test/` on `fb1929ae` |
| Family 7B: interface type keys (`4` names) | `16` AST occurrences (`4`W + `12`R, JS-only) across `3` files: `typechecker/expressions.js` (4W), `backend/js/expressions.js` (8R), `backend/js/type-info.js` (4R) | Node classifier probe across `src/` on `fb1929ae` |
| Family 8A: statement/lvalue (`5` names) | `49` AST occurrences in `src/` (`12`W + `6` tc R + `8` lower R + `23` backend R) across `12` files + `1`R in `test/unit/compiler/lower.test.js` (`_addressTaken`): `typechecker/` (`expressions.js` 4W, `index.js` 3W, `statements.js` 5W + 6R), `lower/` (`boxing.js` 2R, `globals.js` 1R, `ownership.js` 5R), `backend/js/` (`expressions.js` 2R, `index.js` 2R, `statements.js` 11R), `backend/wasm/` (`emit-stmts.js` 6R, `globals.js` 1R in `_spreadValueTypes`, `index.js` 1R in `addRuntimeHelperDecls`) | Comment-filtered Node classifier probe across `src/` and `test/` on `fb1929ae` |
| Family 8B: composite (`4` names) | `25` AST occurrences (`6`W + `2`R in `types.js` + `17`R in JS backend; excludes `9` TypedArray type-object `_elemType` refs in `assignability.js` 8 & `src/typechecker/stdlib/web.js` 1): `typechecker/expressions.js` (6W + `computeMaxIndex` caller), `typechecker/constants.js` (`compositeLitMaxIndex` caller), `typechecker/types.js` (2R in `compositeLitIndices`), `backend/js/` (`expressions.js` 15R [incl. `BUILTIN_GEN.copy`] + 3 `compositeLitIndices` calls, `index.js` 2R), `backend/wasm/emit-exprs.js` (3 `compositeLitIndices`/`compositeLitMaxIndex` calls) | Comment- & type-object-filtered Node probe across `src/` on `fb1929ae` |
| Family 8C: map (`3` names) | `37` AST occurrences (`6`W + `1` lower R + `30` backend R) across `7` files: `typechecker/` (`expressions.js` 4W, `statements.js` 2W), `lower/ownership.js` (1R in `isElementPath`), `backend/js/` (`expressions.js` 9R, `statements.js` 19R), `backend/wasm/` (`emit-stmts.js` 1R, `globals.js` 1R in `_spreadValueTypes`) | Node classifier probe across `src/` on `fb1929ae` |
| Family 8D: range & embed (`5` names) | `20` AST occurrences in `src/` (`9`W + `1` tc R + `5` lower R + `5` backend R; excludes `2` `TypeChecker._embedKind(type)` method hits in `typechecker/index.js`) across `5` files + `1`W in `test/unit/compiler/lower.test.js` (`_embedKind`) + `3` direct `lowerEmbeds(...)` calls lacking `info` in `test/unit/compiler/embed-lower.test.js` (L143, L145, L196): `typechecker/` (`index.js` 4W, `statements.js` 5W + 1R), `lower/` (`globals.js` 3R, `range.js` 2R), `backend/js/statements.js` (5R) | Comment- & method-filtered Node probe across `src/` and `test/` on `fb1929ae` |
| `13` checker-internal annotations | Part 1 (`6` names): `20` AST occurrences (`10`W [incl. `1` `_implicitStructConv:` key] + `10`R; excludes `3` `this._constRaw()` method hits in `constants.js`) across `4` files (`assignability.js` 1R+1S, `constants.js` 5W+4R, `expressions.js` 3W+5R, `statements.js` 1W). Part 2 (`7` names): `27` AST occurrences (`11`W [incl. `node._scope ??= scope` & `node._sizeExpr = node.size`] + `16`R; excludes `5` non-AST `_scope` hits on `UnionConstraint`/`namespace` type objects in `assignability.js`, `expressions.js`, `types.js`, `dts-parser.js`) across `4` files (`assignability.js` 1W, `expressions.js` 7W+13R, `resolve.js` 2W+3R, `statements.js` 1W). Complete `src/typechecker/` write-inventory probe confirms `0` unaccounted `._x` AST writes remain | Full `src/typechecker/` write-inventory & classifier probe on `fb1929ae` |
| Cross-layer, `holder`, `CodeGen`, and `ParseCache` seams | (1) `holder = {}` tokens in `typechecker/statements.js` (`_markRangeTargetBox`, `_markForwardedElems`) are populated via `_markIfaceBox(..., holder)`, read by `lower/gen-types.js` and `backend/js/statements.js` (`_boxRangeAssigned` → `_isNamedBoxKind(box)`), and spread via `...holders[i]` in `lower/functions.js` (`forwardTemps`): storing `holder` entries in `Info` makes `_isNamedBoxKind(box)`, `gen-types.js`, `wasm/emit-builtins.js` (`copyNode`), and `forwardTemps` (`info?.copyNode(holders[i], operand)`) work uniformly without AST writes; (2) `backend/js/index.js` (`_tupleToIfaceSpec`) clears Family 7A on a `_patched` copy of `call` — needs a non-mutating `this._clearedIfaceBox = new WeakSet()` checked along `_derivedFrom` so `_infoNode(bare)` does not resurrect `call`'s boxing marks; (3) `CodeGen._typeInfo` (`backend/js/index.js`) is passed into `src/lower/` and `compositeLitIndices`, so it must expose `isAddressTaken`, `isRedecl` (Task 5), `indexOf` (Task 7), `mapValueTypeOf` (Task 8), and `isIterator`/`yieldParamsOf` (Task 9); (4) `lower/ownership.js` exports `declaresVar(body, name)` (reads `_redecl`, NOT threaded in `01-prep/02`), called `3` times from `backend/js/expressions.js`, and `markSliceOwnership` calls `scanAddressTaken(fnDecl.body)` without `info`; (5) `lower/errors-as.js` `markCall` needs `info = null` added and `checker.info` passed in at both call sites (`lower/fmt-formatters.js` `markCall` already receives `info` from `01-prep/02` Task 9) to clear Family 7A; (6) `lower/range.js` `getOrCreateIteratorFuncLit` has local `const info = iteratorYieldParams(...)` shadowing parameter `info`; (7) `typechecker/resolve.js` `_sizeExpr` persists across `TypeChecker` instances on `ParseCache` AST nodes until `01-prep/07` removes `node.size = ...` mutation — must use a module-level `WeakMap` (`ARRAY_SIZE_EXPRS`, matching `CONSTRAINT_POS`), NOT a per-`TypeChecker` map; (8) `resolve.js` `UnionConstraint` returns a fresh `{ kind: "UnionConstraint", terms: node.terms, _scope: node._scope ?? scope }` so no `_astScope` map is needed | Direct read of `typechecker/{assignability,constants,expressions,index,resolve,statements,types,stdlib/web}.js`, `lower/{boxing,errors-as,fmt-formatters,functions,gen-types,globals,ownership,range}.js`, `backend/js/{index,expressions,statements,type-info}.js`, `backend/wasm/{emit-builtins,emit-exprs,emit-stmts,globals,index}.js`, and `test/unit/{types/identity,compiler/lower,compiler/embed-lower}.test.js` on `fb1929ae` |

---

## Approach

### 1. Architecture & Design Decisions
- **Pinned `Info` API (`src/typechecker/info.js`, Task 1):** All `25` Family 7–8 annotations live in dedicated `Map` fields on `Info` (covered generically by `cloneWithRemap`, `mergeFrom`, `copyNode`, `remapInPlace`, `deleteNode`, and `moveNode`). Value setters delete on `v === null || v === undefined` (preserving `0`, critical for `_index`); boolean flag getters return `Boolean(...)` and setters delete when `!v`.
- **≤5 downstream symbols per task (Tasks 1–10):** Task 1 adds all `25` Family 7–8 `Map`s and accessors; Tasks 2–9 migrate each sub-family cleanly (atomic for tiny 3–5 file sub-families 7B and 8D, layer-split for 7A and 8A, extending `CodeGen._typeInfo` in the task that introduces each new lowering read so every commit passes snapshots with zero forward dependencies); Task 10 drops all temporary dual-writes/clears, `...holders[i]` spread, and `_index` fallback.
- **Uniform `Info` storage for `holder` tokens (Tasks 2–3, 9–10):** `_markIfaceBox(target, source, node)` writes into `this.info` whether `node` is an AST node or a fresh `holder = {}` token from `_markRangeTargetBox`/`_markForwardedElems`. Because `holder` is not an AST node, `cloneWithRemap`/`mergeFrom` keep its identity unchanged (`seen?.get(holder) ?? holder`), `lower/functions.js` (`forwardTemps`) transfers marks onto synthetic operands via `info?.copyNode(holders[i], operand)` (and drops `...holders[i]` in Task 10), `backend/wasm/emit-builtins.js` (`_spillForwardedResults`) already calls `info?.copyNode(mark, id)` (from `01-prep/05` Task 9), and `backend/js/statements.js` (`_boxRangeAssigned`) reads `box` through the same `CodeGen` Family 7A helpers (`_isNamedBoxKind(box)`, etc.).
- **Non-mutating `CodeGen` Family 7A clear overlay (Task 3):** `CodeGen` adds `this._clearedIfaceBox = new WeakSet()` and `_isIfaceBoxCleared(node)` (walking `_derivedFrom` up to depth `16`) checked by `_ifaceBoxOf`, `_ifaceSrcOf`, `_ifaceNamedTypeOf`, and `_ifacePtrFieldsOf`. `_tupleToIfaceSpec` calls `const bare = this._patched(call, {}); this._clearedIfaceBox.add(bare);` instead of attaching `_iface*: undefined` keys, without mutating cached `PackageCache` `unit.info`.
- **Checker-internal annotations in two small tasks (Tasks 11–12):**
  - Task 11 moves `6` internal annotations onto per-`TypeChecker` `Map`s (`this._astConstBusy`, `this._astConstRaw`, `this._astConstReported`, `this._astGenericOk`, `this._astImplicitStructConv`, `this._astIsDeferCall`).
  - Task 12 moves `5` internal annotations onto per-`TypeChecker` `Map`s (`this._astJsCallback`, `this._astNameOk`, `this._astSelectorBase`, `this._astTypeRefOk`, `this._astUniverse`), moves `_sizeExpr` onto a module-level `WeakMap` (`ARRAY_SIZE_EXPRS` in `src/typechecker/resolve.js`, preserving `ParseCache` reuse across `TypeChecker` instances until `01-prep/07` removes `ArrayType.size` mutation), and returns a fresh `{ kind: "UnionConstraint", terms: node.terms, _scope: node._scope ?? scope }` type object in `resolve.js` (no `_astScope` map needed).

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `PackageCache` cached `Info` instances are never mutated by `CodeGen`; `ParseCache` cached `ArrayType` nodes keep their original length expression across repeated `TypeChecker` runs until `01-prep/07`.
- Zero `._x` annotation writes onto parsed AST nodes anywhere in `src/typechecker/` after Task 12.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- `0`-valued array literal indices (`_index = 0`): `setIndex(node, v)` deletes ONLY on `v === null || v === undefined` (never `!v`), and `compositeLitIndices` checks `idx !== undefined`.
- `null`-valued memoized constant results (`_constRaw` in `src/typechecker/constants.js`): check `if (this._astConstRaw.has(expr)) return this._astConstRaw.get(expr);` so cached `null` entries are not recomputed.
- Method & type-object name collisions (do NOT rewrite): `TypeChecker._embedKind(type)` (`typechecker/index.js`), `TypeChecker._constRaw(expr, scope)` (`typechecker/constants.js`), TypedArray type-object `_elemType` (`typechecker/stdlib/web.js`, `typechecker/assignability.js`), and `UnionConstraint`/`.d.ts` `namespace` type-object `_scope` (`typechecker/{assignability,expressions,types}.js`, `src/dts-parser.js`).
- `src/lower/range.js` (`getOrCreateIteratorFuncLit`): rename local `const info = iteratorYieldParams(iterType)` to `const iterInfo = iteratorYieldParams(iterType)` so it does not shadow the `info` parameter.
- `src/typechecker/expressions.js` (`BUILTIN_CHECKS.append`) and `src/backend/js/expressions.js` (`BUILTIN_GEN.copy`): arrow functions taking `s` (not `this`), so use `s.info.setElemType(...)` / `s.info?.elemTypeOf(s._infoNode(e))`.

---

## Implementation Tasks

- [ ] Task 1: Add Family 7–8 `Map`s and camelCase accessors (`25` names) to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add the `25` `Map` fields and accessors (value getters return `node ? this.<map>.get(node) : undefined`, value setters delete on `v === null || v === undefined` preserving `0`; boolean flag getters return `Boolean(node && this.<map>.get(node))` and setters delete when `!v`):
      - Family 7A (`4`, value): `ifaceBoxes` (`ifaceBoxOf`/`setIfaceBox`), `ifaceSrcs` (`ifaceSrcOf`/`setIfaceSrc`), `ifaceNamedTypes` (`ifaceNamedTypeOf`/`setIfaceNamedType`), `ifacePtrFields` (`ifacePtrFieldsOf`/`setIfacePtrFields`).
      - Family 7B (`4`): `ifaceKeys` (`isIfaceKey`/`setIfaceKey`, bool), `ifaceKeyDyns` (`ifaceKeyDynOf`/`setIfaceKeyDyn`, value), `ifaceKeyParams` (`ifaceKeyParamOf`/`setIfaceKeyParam`, value), `ifaceKeyTypes` (`ifaceKeyTypeOf`/`setIfaceKeyType`, value).
      - Family 8A (`5`, bool): `commaOks` (`isCommaOk`/`setCommaOk`), `commaOkMaps` (`isCommaOkMap`/`setCommaOkMap`), `redecls` (`isRedecl`/`setRedecl`), `addressTakens` (`isAddressTaken`/`setAddressTaken`), `implicitDerefs` (`isImplicitDeref`/`setImplicitDeref`).
      - Family 8B (`4`): `blankFields` (`isBlankField`/`setBlankField`, bool), `positionalFields` (`positionalFieldOf`/`setPositionalField`, value), `indices` (`indexOf`/`setIndex`, value — **must preserve `0`**), `elemTypes` (`elemTypeOf`/`setElemType`, value).
      - Family 8C (`3`, value): `mapKeyEncs` (`mapKeyEncOf`/`setMapKeyEnc`), `mapKeyTypes` (`mapKeyTypeOf`/`setMapKeyType`), `mapValueTypes` (`mapValueTypeOf`/`setMapValueType`).
      - Family 8D (`5`): `rangeBoxes` (`rangeBoxOf`/`setRangeBox`, value), `isIterators` (`isIterator`/`setIsIterator`, bool), `yieldParams` (`yieldParamsOf`/`setYieldParams`, value), `embedKinds` (`embedKindOf`/`setEmbedKind`, value), `embedTypes` (`embedTypeOf`/`setEmbedType`, value).
    - Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip value and boolean accessors across Families 7–8, `0` preservation (`setIndex(n, 0)`), `null`/`undefined`/`false` deletion, `cloneWithRemap`, and `mergeFrom`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Family 7A (`4` interface-box names) — dual-write in `src/typechecker/`, wire `forwardTemps`, and migrate checker, `src/lower/`, and `identity.test.js`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/statements.js`, `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/functions.js`, `src/lower/gen-types.js`, `test/unit/types/identity.test.js`
  - Spec:
    - In `src/typechecker/assignability.js` (`_markIfaceBox`): dual-write `this.info.setIfaceSrc(node, source)`, `this.info.setIfaceBox(node, meta.box)`, `if (meta.type) this.info.setIfaceNamedType(node, meta.type)`, and `if (meta.ptrFields) this.info.setIfacePtrFields(node, meta.ptrFields)` alongside temporary AST writes (dropped in Task 10). Works for both AST nodes and `holder = {}` tokens.
    - In `src/typechecker/statements.js` (`2`R): replace `if (holder._ifaceBox)` in `_markRangeTargetBox` with `if (this.info.ifaceBoxOf(holder))`, and `return "_ifaceSrc" in holder ? holder : null;` in `_markForwardedElems` with `return this.info.ifaceSrcOf(holder) ? holder : null;`.
    - In `src/lower/functions.js` (`forwardTemps`): for each synthetic operand `Ident` created for `holders[i]`, call `if (holders[i]) info?.copyNode(holders[i], operand);` before `info?.setType(operand, types[i])` so Family 7A marks transfer into `Info` (keep temporary `...holders[i]` spread until Task 10).
    - In `src/lower/errors-as.js` (`markCall(call, name, info = null)` called with `checker.info` at both call sites) and `src/lower/fmt-formatters.js` (`markCall(call, mark, info)` already receives `checker.info` from `01-prep/02` Task 9): dual-clear via `info?.setIfaceBox(arg, null); info?.setIfaceSrc(arg, null); info?.setIfaceNamedType(arg, null); info?.setIfacePtrFields(arg, null);` alongside temporary `arg._iface* = undefined` clears (dropped in Task 10).
    - Migrate reads in `src/lower/fmt-formatters.js` (`bodyNodeTypes`: `this.checker.info.ifaceSrcOf(node)`) and `src/lower/gen-types.js` (`collectProgramTypes`: `info?.ifaceSrcOf(node)` and `info?.ifaceSrcOf(h)`).
    - Update `test/unit/types/identity.test.js` (`ifaceBoxes` L267-296): destructure `const { ast, checker } = check(source);`, filter by `checker.info.ifaceBoxOf(v)`, return `{ boxes, info: checker.info }`, and assert via `info.ifaceBoxOf(...)` / `info.ifacePtrFieldsOf(...)`.
    - Count checks:
      - `grep -hvE '^\s*(//|\*)' src/lower/fmt-formatters.js src/lower/gen-types.js | sed 's|//.*||' | grep -oE '\._(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `5 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/typechecker/statements.js | sed 's|//.*||' | grep -oE '\._(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\b|"_ifaceSrc"' | wc -l` drops `2 → 0`.
  - Test: `node test/unit/run.js types/identity.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run both count checks above
  - Done when: both count checks print `0` and tests, snapshot, and `npm run check` pass
- [ ] Task 3: Family 7A (`4` interface-box names) — migrate `src/backend/js/` with non-mutating `_clearedIfaceBox` overlay (`44` sites, zero WASM)
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`
  - Spec:
    - In `src/backend/js/index.js`:
      - Add `this._clearedIfaceBox = new WeakSet()`, `_isIfaceBoxCleared(node)` (walks `this._derivedFrom` up to depth `16`, returning `true` if any node is in `this._clearedIfaceBox`), and helpers `_ifaceSrcOf(node)`, `_ifaceBoxOf(node)`, `_ifaceNamedTypeOf(node)`, `_ifacePtrFieldsOf(node)` (each returns `undefined` if `!node || this._isIfaceBoxCleared(node)`, else `this.info?.<getter>(this._infoNode(node))`).
      - In `_tupleToIfaceSpec(spec)` (`1`R + `4` synth clears): replace `!call._ifaceSrc` with `!this._ifaceSrcOf(call)`, and replace `this._patched(call, { _ifaceBox: undefined, _ifaceSrc: undefined, _ifaceNamedType: undefined, _ifacePtrFields: undefined })` with `const bare = this._patched(call, {}); this._clearedIfaceBox.add(bare);` (never mutating cached `this.info`).
    - Migrate all remaining JS backend reads (`expressions.js` 31R, `statements.js` 5R [incl. `_boxRangeAssigned` reading `this._ifaceNamedTypeOf(box)` / `this._ifaceBoxOf(box)` / `this._ifacePtrFieldsOf(box)` via the same helpers since `holder` lives in `this.info`], `type-info.js` 3R) to `this._ifaceSrcOf(...)` / `this._ifaceBoxOf(...)` / `this._ifaceNamedTypeOf(...)` / `this._ifacePtrFieldsOf(...)`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ | sed 's|//.*||' | grep -oE '\._(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\b|(^|[^.])\b_(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\s*:' | wc -l` drops `44 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 4: Family 7B (`4` interface-key names) — atomic migration across all `3` files (`16` total refs, JS-only)
  - Files: `src/typechecker/expressions.js`, `src/backend/js/expressions.js`, `src/backend/js/type-info.js`
  - Spec:
    - Migrate all `16` reads/writes of `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, and `_ifaceKeyType` directly to `Info` (no dual-write needed; `4`W in `typechecker/expressions.js`, `8`R in `backend/js/expressions.js`, `4`R in `backend/js/type-info.js` via `this.info?.<getter>(this._infoNode(...))`).
    - Count check: `grep -rhvE '^\s*(//|\*)' src/ --exclude="info.js" | sed 's|//.*||' | grep -oE '\._(ifaceKey|ifaceKeyDyn|ifaceKeyParam|ifaceKeyType)\b' | wc -l` drops `16 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` across `src/` and snapshot + `npm run check` pass
- [ ] Task 5: Family 8A (`5` stmt/lvalue names) — dual-write in `src/typechecker/`, extend `CodeGen._typeInfo`, thread `declaresVar`, and migrate checker, `src/lower/`, and `lower.test.js`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/lower/boxing.js`, `src/lower/globals.js`, `src/lower/ownership.js`, `src/backend/js/index.js`, `src/backend/js/expressions.js`, `test/unit/compiler/lower.test.js`
  - Spec:
    - Dual-write all `12` checker writes of `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, and `_implicitDeref` (`expressions.js` 4, `index.js` 3, `statements.js` 5) into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all `6` checker reads (`statements.js` 6) to `this.info`.
    - Migrate all `8` `src/lower/` reads (using `info` already threaded by `01-prep/02` plus `declaresVar` below):
      - `src/lower/boxing.js` (`2`R): `scanAddressTaken` and `scanTemplAddressTaken` read `info?.isAddressTaken(node)` (thread `info` through `boxedGlobalNames` → `scanAddressedNames` → `scanTemplAddressTaken`).
      - `src/lower/globals.js` (`1`R): thread `info` into `collectReassigned` → `scanReassignments` → `checkAddressTaken`, reading `info?.isAddressTaken(node)`.
      - `src/lower/ownership.js` (`5`R + `scanAddressTaken` caller):
        - Exact old → new signature: `declaresVar(body, name)` → `declaresVar(body, name, info = null)` reading `!info?.isRedecl(e)`; update all `3` callers in `src/backend/js/expressions.js` to pass `this._typeInfo` (leave `expressions.js`'s own `2` `_commaOk` reads for Task 6).
        - Read `info?.isRedecl(...)` in `nodeWritesVar`, `collectMutatedVars`, `recordDefineDecls`, and `markIdentTarget` (threading `info` via `ctx` / params from `markSliceOwnership`), and pass `info` to `scanAddressTaken(fnDecl.body, new Set(), undefined, null, info)` in `markSliceOwnership`.
    - In `src/backend/js/index.js`: add `isAddressTaken: (n) => this.info?.isAddressTaken(this._infoNode(n)) ?? false` and `isRedecl: (n) => this.info?.isRedecl(this._infoNode(n)) ?? false` to `this._typeInfo` so `src/lower/` calls from `CodeGen` work immediately with zero forward dependency on Task 6 (leave `index.js`'s own `2` Family 8A reads for Task 6).
    - Update `test/unit/compiler/lower.test.js` (L259): replace `n._addressTaken` with `tp.checker.info.isAddressTaken(n)`.
    - Count checks:
      - `grep -rhvE '^\s*(//|\*)' src/lower/ | sed 's|//.*||' | grep -oE '\._(commaOk|commaOkMap|redecl|addressTaken|implicitDeref)\b' | wc -l` drops `8 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/typechecker/expressions.js src/typechecker/index.js src/typechecker/statements.js | sed 's|//.*||' | grep -oE '\._(commaOk|commaOkMap|redecl|addressTaken|implicitDeref)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `6 → 0`.
  - Test: `node test/unit/run.js compiler/lower.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run both count checks above
  - Done when: both count checks print `0` and tests, snapshot, and `npm run check` pass
- [ ] Task 6: Family 8A (`5` stmt/lvalue names) — migrate `src/backend/js/` and `src/backend/wasm/` (`23` reads)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/index.js`
  - Spec:
    - Replace all `23` AST reads of `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, and `_implicitDeref` across JS (`expressions.js` 2, `index.js` 2, `statements.js` 11 — via `this.info?.<getter>(this._infoNode(...))`) and WASM (`emit-stmts.js` 6 via `this.info`, `globals.js` 1 in `_spreadValueTypes(spec, value, info)` reading `info?.isCommaOk(spec)`, `index.js` 1 in `addRuntimeHelperDecls` reading `!(mod.info ?? checker?.info)?.isCommaOk(n)`).
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ | sed 's|//.*||' | grep -oE '\._(commaOk|commaOkMap|redecl|addressTaken|implicitDeref)\b' | wc -l` drops `23 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/` and snapshot + `npm run check` pass
- [ ] Task 7: Family 8B (`4` composite names incl. `_index`) — dual-write & migrate checker, `types.js`, and backends (`25` AST refs + `compositeLit*` callers)
  - Files: `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/types.js`, `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/wasm/emit-exprs.js`
  - Spec:
    - Dual-write all `6` AST writes of `_blankField` (`2`), `_positionalField` (`1`), `_index` (`1`), and `_elemType` (`2`, note `BUILTIN_CHECKS.append` uses `s.info.setElemType(e, sb.elem)`) in `src/typechecker/expressions.js` alongside temporary AST writes (dropped in Task 10). Do NOT touch TypedArray type-object `_elemType` in `src/typechecker/assignability.js` or `src/typechecker/stdlib/web.js`.
    - Exact old → new signature table in `src/typechecker/types.js`:
      - `compositeLitIndices(elems)` → `compositeLitIndices(elems, info = null)` (reading `const idx = info?.indexOf(e) ?? e._index; if (e.kind === "KeyValueExpr" && idx !== undefined) next = idx;`; fallback `?? e._index` dropped in Task 10).
      - `compositeLitMaxIndex(elems)` → `compositeLitMaxIndex(elems, info = null)` (forwarding `info` to `compositeLitIndices(elems, info)`).
      - Update all `9` callers: `src/typechecker/constants.js` (`compositeLitMaxIndex(e.elems, this.info)`), `src/typechecker/expressions.js` (`computeMaxIndex(elems, info = null)` forwarding `this.info` at both call sites), `src/backend/js/expressions.js` (`3` calls passing `this._typeInfo`), and `src/backend/wasm/emit-exprs.js` (`3` calls passing `this.info`).
    - In `src/backend/js/index.js`: add `indexOf: (n) => this.info?.indexOf(this._infoNode(n))` to `this._typeInfo`, and migrate `2` reads (`_positionalField`, `_elemType`).
    - In `src/backend/js/expressions.js`: migrate all `15` reads (`_elemType` 2 [note `BUILTIN_GEN.copy(s, e)` uses `s.info?.elemTypeOf(s._infoNode(e))`], `_blankField` 4, `_positionalField` 9) via `this.info?.<getter>(this._infoNode(...))`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ | sed 's|//.*||' | grep -oE '\._(blankField|positionalField|index|elemType)\b' | wc -l` drops `17 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/`, all `9` `compositeLit*` callers pass `info`/`this._typeInfo`, and snapshot + `npm run check` pass
- [ ] Task 8: Family 8C (`3` map names) — dual-write & migrate checker, lower, and backends (`37` refs)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/statements.js`, `src/lower/ownership.js`, `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/globals.js`
  - Spec:
    - Dual-write all `6` checker writes of `_mapKeyEnc`, `_mapKeyType`, and `_mapValueType` (`expressions.js` 4, `statements.js` 2) into `this.info` alongside temporary AST writes (dropped in Task 10).
    - In `src/backend/js/index.js`: add `mapValueTypeOf: (n) => this.info?.mapValueTypeOf(this._infoNode(n))` to `this._typeInfo` (for `elementAddressTypes` → `isElementPath`).
    - Migrate all `31` downstream reads:
      - `src/lower/ownership.js` (`1`R): thread `info` into `isElementPath(e, info)` (called from `takesElementAddress` and `elementAddressTypes`), reading `!info?.mapValueTypeOf(e)`.
      - `src/backend/js/expressions.js` (`9`R) and `src/backend/js/statements.js` (`19`R): read via `this.info?.<getter>(this._infoNode(...))`.
      - `src/backend/wasm/emit-stmts.js` (`1`R in `_reachedThroughRef`): read `this.info?.mapValueTypeOf(e)`; `src/backend/wasm/globals.js` (`1`R in `_spreadValueTypes`): read `info?.mapValueTypeOf(value) ?? info?.typeOf(value)`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/lower/ src/backend/ | sed 's|//.*||' | grep -oE '\._(mapKeyEnc|mapKeyType|mapValueType)\b' | wc -l` drops `31 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/lower/` and `src/backend/`, and snapshot + `npm run check` pass
- [ ] Task 9: Family 8D (`5` range/embed names) — atomic migration across all `5` source files, `CodeGen._typeInfo`, `lower.test.js`, and `embed-lower.test.js` (`20` AST refs)
  - Files: `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/lower/globals.js`, `src/lower/range.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `test/unit/compiler/lower.test.js`, `test/unit/compiler/embed-lower.test.js`
  - Spec:
    - Migrate all `20` AST reads/writes of `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, and `_embedType` directly to `Info` (no dual-write needed):
      - `src/typechecker/index.js` (`4`W in `_checkEmbedSpec`): clear via `this.info.setEmbedKind(spec, null); this.info.setEmbedType(spec, null);` and set via `setEmbedKind`/`setEmbedType`. Leave `this._embedKind(type)` method def/call (`2` hits) untouched!
      - `src/typechecker/statements.js` (`5`W + `1`R): migrate `_rangeBox`, `_isIterator`, and `_yieldParams` to `this.info`.
      - `src/lower/globals.js` (`3`R in `lowerEmbeds`): read `const embedKind = info?.embedKindOf(spec);` and `const embedType = info?.embedTypeOf(spec);`.
      - `src/lower/range.js` (`2`R): read `info?.isIterator(rangeExpr)` in `isIteratorRangeFor`; in `getOrCreateIteratorFuncLit(stmt, ctx, info = null)`, rename local `const info = iteratorYieldParams(iterType)` → `const iterInfo = iteratorYieldParams(iterType)` so it does not shadow parameter `info`, and read `info?.yieldParamsOf(rangeExpr) ?? iterInfo?.yieldParams ?? []`.
      - `src/backend/js/index.js`: add `isIterator: (n) => this.info?.isIterator(this._infoNode(n)) ?? false` and `yieldParamsOf: (n) => this.info?.yieldParamsOf(this._infoNode(n))` to `this._typeInfo` (for `loopVarsCapturedInLoop` → `isIteratorRangeFor`).
      - `src/backend/js/statements.js` (`5`R): migrate `_isIterator`, `_rangeBox`, and `_yieldParams` via `this.info?.<getter>(this._infoNode(...))`.
    - Update `test/unit/compiler/lower.test.js` (L847–861 `lower/prepare` test): destructure `{ ast, checker }` from `parseSnippet`, call `checker.info.setEmbedKind(embedSpec, "string")`, and pass `{ strict: true, checker }` to all `3` `prepareLoweredPrograms` calls.
    - Update `test/unit/compiler/embed-lower.test.js`: in `lowerEmbeds is idempotent and takes a single program` (L142–146), destructure `{ ast, checker }` from `prepare(...)` and pass `checker.info` to both `lowerEmbeds([ast], checker.info)` calls; in the `embed.FS` test (L195–196), pass `{ keepSideTables: true }` to `compileDir(dir, { keepSideTables: true })` and pass `sideTables[0].info` to `lowerEmbeds(programs, sideTables[0].info)`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/ --exclude="info.js" | sed 's|//.*||' | grep -oE '\._(rangeBox|isIterator|yieldParams|embedKind|embedType)\b(\s*\()?' | grep -cv '('` drops `20 → 0`.
  - Test: `node test/unit/run.js compiler/lower.test.js compiler/embed-lower.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run the count check above
  - Done when: count check prints `0` across `src/` and tests, snapshot, and `npm run check` pass
- [ ] Task 10: Drop temporary Family 7–8 AST dual-writes/clears, `forwardTemps` spread, and `_index` fallback
  - Files: `src/typechecker/assignability.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/typechecker/types.js`, `src/lower/errors-as.js`, `src/lower/fmt-formatters.js`, `src/lower/functions.js`
  - Spec:
    - Remove all `28` temporary AST writes across `src/typechecker/{assignability,expressions,index,statements}.js` for Families 7A and 8A–8C.
    - Remove all `8` temporary `arg._iface* = undefined` clears in `src/lower/errors-as.js` and `src/lower/fmt-formatters.js`, and remove `...holders[i]` from `forwardTemps` in `src/lower/functions.js` (keeping `if (holders[i]) info?.copyNode(holders[i], operand)`).
    - Remove the `?? e._index` fallback in `compositeLitIndices` (`src/typechecker/types.js`) so it reads `const idx = info?.indexOf(e);` exclusively.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/ --exclude="info.js" --exclude="web.js" | sed 's|//.*||' | grep -vE '(target|source)(\.underlying)?\??\._elemType' | grep -oE '\._(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields|ifaceKey|ifaceKeyDyn|ifaceKeyParam|ifaceKeyType|commaOk|commaOkMap|redecl|addressTaken|implicitDeref|blankField|positionalField|index|elemType|mapKeyEnc|mapKeyType|mapValueType|rangeBox|isIterator|yieldParams|embedKind|embedType)\b(\s*\()?|(^|[^.])\b_(ifaceBox|ifaceSrc|ifaceNamedType|ifacePtrFields)\s*:|"_ifaceSrc"' | grep -cv '('` drops `210 → 0`.
  - Test: `node test/unit/run.js types/identity.test.js compiler/lower.test.js compiler/side-tables-json.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run the count check above
  - Done when: count check prints `0` across `src/`, all `72` live downstream checker AST annotations live exclusively in `Info`, and tests, snapshot, and `npm run check` pass
- [ ] Task 11: Checker-internal maps Part 1 (`6` names, `20` AST refs across `4` files)
  - Files: `src/typechecker/index.js`, `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/statements.js`
  - Spec:
    - Initialize `6` checker-private `Map`s in `TypeChecker` constructor (`src/typechecker/index.js`): `this._astConstBusy = new Map()`, `this._astConstRaw = new Map()`, `this._astConstReported = new Map()`, `this._astGenericOk = new Map()`, `this._astImplicitStructConv = new Map()`, `this._astIsDeferCall = new Map()`.
    - Migrate all `20` AST refs off parsed AST nodes:
      - `src/typechecker/constants.js` (`9` AST refs): in `_constRaw(expr, scope)` (leave the `3` method def/calls `this._constRaw(...)` untouched!), use `if (this._astConstRaw.has(expr)) return this._astConstRaw.get(expr);` (preserving cached `null`!), `this._astConstBusy.get(expr)` / `.set(expr, true)` / `.set(expr, false)`, and `if (this.info.typeOf(expr) !== undefined) this._astConstRaw.set(expr, raw);`; in `_noteConst`, use `this._astConstReported.get(expr)` / `.set(expr, true)`.
      - `src/typechecker/assignability.js` (`1`R + `1`S in `_markStructCopy`): replace `operand._implicitStructConv` with `this._astImplicitStructConv.get(operand)`, remove `_implicitStructConv: true` from `Object.assign(operand, { ... })`, and record `this._astImplicitStructConv.set(operand, true)`.
      - `src/typechecker/expressions.js` (`8` refs) and `src/typechecker/statements.js` (`1`W): migrate `_genericOk` and `_isDeferCall` to `this._astGenericOk` / `this._astIsDeferCall`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/typechecker/ | sed 's|//.*||' | grep -oE '\._(constBusy|constRaw|constReported|genericOk|implicitStructConv|isDeferCall)\b(\s*\()?|(^|[^.])\b_implicitStructConv\s*:' | grep -cv '('` drops `20 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` and snapshot + `npm run check` pass
- [ ] Task 12: Checker-internal maps Part 2 (`7` names: `5` `TypeChecker` `Map`s + module-level `ARRAY_SIZE_EXPRS` `WeakMap` + fresh `UnionConstraint` type object, `27` AST refs across `4` files)
  - Files: `src/typechecker/index.js`, `src/typechecker/assignability.js`, `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Spec:
    - Initialize `5` checker-private `Map`s in `TypeChecker` constructor (`src/typechecker/index.js`): `this._astJsCallback = new Map()`, `this._astNameOk = new Map()`, `this._astSelectorBase = new Map()`, `this._astTypeRefOk = new Map()`, `this._astUniverse = new Map()` (no `_astScope` map is needed because `UnionConstraint` returns a fresh type object).
    - Migrate all `22` refs of `_jsCallback` (`assignability.js` 1W, `expressions.js` 1R), `_nameOk` (`expressions.js` 3R, `statements.js` 1W), `_selectorBase` (`expressions.js` 1W+1R), `_typeRefOk` (`expressions.js` 5W+4R), and `_universe` (`expressions.js` 1W+4R) onto those `5` `Map`s.
    - Tricky exception 1 (`_sizeExpr` in `src/typechecker/resolve.js`, `4` refs): until `01-prep/07` stops mutating `node.size = { kind: "BasicLit", ... }` on `ParseCache` AST nodes, `_sizeExpr` MUST persist across separate `TypeChecker` instances on the same cached `ArrayType` node so later compiles still resolve `pkg.K` (unused-import detection & error reporting). Store it in a module-level `const ARRAY_SIZE_EXPRS = new WeakMap();` in `src/typechecker/resolve.js` (matching existing `CONSTRAINT_POS` at L71; deleted in `01-prep/07` when `node.size` mutation is removed), and replace `node._sizeExpr` reads/write with `ARRAY_SIZE_EXPRS.get(node)` / `ARRAY_SIZE_EXPRS.set(node, node.size)`.
    - Tricky exception 2 (`UnionConstraint` `_scope` in `src/typechecker/resolve.js`, `1`W):
      - Before: `node._scope ??= scope; this._checkApproxTerms(node, scope); return node;`
      - After: `this._checkApproxTerms(node, scope); return { kind: "UnionConstraint", terms: node.terms, _scope: node._scope ?? scope };`
      - Do NOT touch non-AST `_scope` reads/writes on `UnionConstraint` or `.d.ts` `namespace` type objects in `src/typechecker/{assignability,expressions,types}.js` or `src/dts-parser.js`.
    - Count checks:
      - `grep -rhvE '^\s*(//|\*)' src/typechecker/ | sed 's|//.*||' | grep -vE '\b(a|b|c)\._scope\b|_scope:\s*node\._scope' | grep -oE '\._(jsCallback|nameOk|scope|selectorBase|sizeExpr|typeRefOk|universe)\b' | wc -l` drops `27 → 0`.
      - Full `src/typechecker/` write-inventory check: `grep -rhvE '^\s*(//|\*)' src/typechecker/ | sed 's|//.*||' | grep -oE '(this\.)?[]A-Za-z0-9_$)]+\._[A-Za-z0-9_$]+\s*(=[^=]|\?\?=|\|\|=|&&=)' | grep -vE '^this\.|\._(blank|col|comparable|cycleBroken|declNode|fieldOwner|generic|hostFunc|instMap|line|methodDecl|pkgId|pkgName|ptrRecv|target|typeSetEmbeds|unionScope|unionText)\s*(=|\?\?=)|funcType\._decl\s*=' | wc -l` prints `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run both count checks above
  - Done when: both count checks print `0` (zero underscore-prefixed checker annotation writes touch parsed AST nodes), and unit + example snapshots and `npm run check` pass
