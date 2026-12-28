# JS Side Tables — Part 3: Remaining Checker Annotations & Internal Maps — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md) (Part 2: `Info` infrastructure, remapping, `info` threading, and `_type` migration). Second of three sequential checker side-table plans: this plan eliminates every remaining `._x` AST annotation write in `src/typechecker/` (`71` downstream annotations → `Info`, `13` checker-internal annotations → private `Map`s); [04-js-checker-structural-mutations-and-freeze-plan.md](04-js-checker-structural-mutations-and-freeze-plan.md) moves the `12` structural (non-`_`) AST mutations and enables `GOFRONT_FREEZE_AST=check`. Prerequisite for [04-js-checker-structural-mutations-and-freeze-plan.md](04-js-checker-structural-mutations-and-freeze-plan.md), [05-js-lowering-and-backend-side-tables-plan.md](05-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move all remaining `71` downstream-read checker AST annotations (`14` const/numeric/complex incl. `_cconst`, `3` generic/core-type, `7` type-ref/conversion/assertion, `12` resolution/scope/ident, `5` call/method/builtin, `5` forwarding/native/defer, `8` interface boxing/keys, `17` statement/composite/map/range/embed incl. `_index`) into `src/typechecker/info.js` (`Info`) and all `13` checker-internal AST annotations into checker-private `Map`s on `TypeChecker`, leaving zero `._x =` / `??=` / `Object.assign` annotation writes onto parsed AST nodes anywhere in `src/typechecker/`, with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero `._x =` / `??=` / `Object.assign` annotation writes onto parsed AST nodes remain anywhere in `src/typechecker/` (confirmed by write-inventory probe).
- `test/unit/side-tables-json.js` reads all constant forms (`_const`, `_cconst`, `_typedComplexConst`) solely from `entry.info`, and `node test/unit/run.js compiler/side-tables-json.test.js` passes.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Remaining `71` downstream-read checker AST annotations (incl. `_cconst` for `side-tables-json.js`/`operand-text.js` and `_index` for `compositeLitIndices`/`compositeLitMaxIndex`) → `src/typechecker/info.js` (`Info`) + all readers in `src/typechecker/`, `src/lower/`, `src/backend/`, `src/link/`, `src/compiler.js`, and `test/unit/side-tables-json.js` | `_const`, `_cconst`, `_typeArgs`, `_decl`, `_builtinName`, `_isMethodExpr`, `_ifaceBox`, `_index`, `_embedKind`, … (full 71-name inventory in *Verified Gaps*) | |
| **In scope: core** | All `13` checker-internal AST annotations → checker-private `Map`s on `TypeChecker` (and returning a fresh `UnionConstraint` type object instead of mutating `node._scope` at `resolve.js:387`) | `_constBusy`, `_constRaw`, `_constReported`, `_genericOk`, `_implicitStructConv`, `_isDeferCall`, `_jsCallback`, `_nameOk`, `_scope`, `_selectorBase`, `_sizeExpr`, `_typeRefOk`, `_universe` | Clears every remaining `._x` AST write in `src/typechecker/` before structural mutations in `01-prep/04` |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`, `71` names), parser position keys `_line`/`_col` (incl. `_positionLike` in `statements.js:509-513`, which only writes to freshly synthesized `BasicLit` `one`), and `15` properties on type objects (`internal/types` in Go, plus `.d.ts` fields) | `this._currentFile`, `this.info`; `_fieldOwner` (`types.js:1409`), `_pkgName`/`_declNode`/`_target`/`_generic`/`_instMap`/`_cycleBroken`, `_methodDecl`/`_ptrRecv`/`_pkgId`, `_typeSetEmbeds`/`_comparable`/`_unionScope`/`_unionText`, `_blank` (`index.js:2097`), `delete go._hostFunc` (`host-func.js:201`) | Live checker state and non-AST type objects; `02-frontend/02` and `03-checker/01` port them as `internal/types` fields |
| **Excluded: deferred** | `Info` infrastructure, remapping seams, `info` threading, and `_type` migration | [02-js-checker-side-tables-plan.md](02-js-checker-side-tables-plan.md) | Completed in Part 2 (`01-prep/02`) before this plan begins |
| **Excluded: deferred** | All `12` structural (non-`_`) AST mutations in `src/typechecker/` and `GOFRONT_FREEZE_AST=check` checker-only freeze mode | [04-js-checker-structural-mutations-and-freeze-plan.md](04-js-checker-structural-mutations-and-freeze-plan.md) | Split into Part 4 (`01-prep/04`) so each structural AST rewrite gets its own focused task |
| **Excluded: deferred** | Lowering `LowerResult`, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [05-js-lowering-and-backend-side-tables-plan.md](05-js-lowering-and-backend-side-tables-plan.md) | Keeps checker refactor decoupled from lowering/backend refactor |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Remaining `71` downstream-read AST annotations | After `_type` moves in Part 2 (`01-prep/02`), `71` downstream-read checker AST annotations remain (all small enough to migrate atomically per family without dual-writes): (1) **const/numeric/complex (`14`, `149` refs across 16 files)**: `_const`, `_cconst` (read by `test/unit/side-tables-json.js:58` and `src/typechecker/operand-text.js:202`), `_intConst`, `_floatConst`, `_constInt`, `_constLen`, `_c64Const`, `_f32Const`, `_typedComplexConst`, `_complexInit`, `_complexIncDec`, `_asComplex`, `_is64Bit`, `_goDest`; (2) **generics/core type (`3`, `119` refs)**: `_typeArgs`, `_genericFnType`, `_coreType`; (3) **type-ref/conversion/assertion (`7`, `80` refs)**: `_isTypeRef`, `_isTypeConversion`, `_conversionTargetType`, `_convTerms`, `_assertType`, `_nilableUnion`, `_types` (zero readers in `src/`/`test/`); (4) **resolution/scope/ident (`12`, `93` refs)**: `_decl`, `_decls`, `_resolvedName`, `_stdName`, `_importedVar`, `_importBound`, `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, `_shadowsGlobal`; (5) **call/method/builtin (`5`, `111` refs)**: `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, `_derefRecv`; (6) **forwarding/native/defer (`5`, `49` refs)**: `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, `_hasDefer` (note `src/lower/functions.js` also mutates `_multiForward`/`_fwdIface`); (7) **interface boxing/keys (`8`, `74` refs)**: `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, `_ifacePtrFields`, `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, `_ifaceKeyType`; (8) **statement/composite/map/range/embed (`17`, `140` refs)**: `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, `_implicitDeref`, `_blankField`, `_positionalField`, `_index` (read by `compositeLitIndices`/`compositeLitMaxIndex` at `src/typechecker/types.js:595` for both `src/backend/js/expressions.js:4024,4047,4073` and `src/backend/wasm/emit-exprs.js:632,653,727`), `_elemType`, `_mapKeyEnc`, `_mapKeyType`, `_mapValueType`, `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, `_embedType` | Node reference-count & caller probes across `src/` and `test/unit/side-tables-json.js` on `971e3f21` |
| Remaining `13` checker-internal AST annotations | `13` annotations are strictly internal to `TypeChecker` (`~53` refs): `_constBusy`, `_constRaw`, `_constReported`, `_genericOk`, `_implicitStructConv` (`assignability.js:1770-1780`), `_isDeferCall`, `_jsCallback`, `_nameOk`, `_scope` (`resolve.js:387` mutates `UnionConstraint` AST node `node._scope ??= scope` and returns `node` directly as the type object — returning a fresh `{ kind: "UnionConstraint", terms: node.terms, _scope: scope }` type object keeps the AST node untouched), `_selectorBase`, `_sizeExpr`, `_typeRefOk`, `_universe` | Node write/read probe across `src/typechecker/*.js` and read of `src/typechecker/resolve.js:385-390` on `971e3f21` |

---

## Approach

### 1. Architecture & Design Decisions
- **Atomic domain-family migrations (Tasks 1–8):** With `Info`, generic `cloneWithRemap`/`mergeFrom`, and `info` threading already in place from Part 2 (`01-prep/02`), each remaining annotation family (`3–17` names, `49–149` refs) migrates all writes and all readers atomically in one commit with zero dual-writes.
  - `_cconst` moves into `Info` alongside `_const` and `_typedComplexConst` (Task 1) so `test/unit/side-tables-json.js` and `src/typechecker/operand-text.js` read all constant forms through `info.constOf(node)` / `info.complexConstOf(node)`.
  - Call/method/builtin (`5` names, Task 5) is separated from tuple-forwarding/native/defer (`5` names, Task 6) because `src/lower/functions.js` clears `_multiForward`/`_fwdIface` on lowered copies, keeping each commit smaller and cleaner.
  - `_index` moves into `Info` (Task 8) and `compositeLitIndices(elems, info)` / `compositeLitMaxIndex(elems, info)` in `src/typechecker/types.js:591-608` accept `info` so both `src/backend/js/expressions.js` and `src/backend/wasm/emit-exprs.js` resolve keyed array/slice literal indices cleanly.
- **Checker-internal maps (Task 9):** The `13` checker-internal AST annotations move into private `Map`s on `TypeChecker` (reset per `checkAll`/`check`), never exposed on `Info`. At `src/typechecker/resolve.js:387`, `UnionConstraint` returns a fresh type object `{ kind: "UnionConstraint", terms: node.terms, _scope: scope }` instead of mutating `node._scope` on the parsed AST node.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero `._x` annotation writes onto parsed AST nodes anywhere in `src/typechecker/` after Task 9.
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- `UnionConstraint` identity/equality in `src/typechecker/types.js`: returning a fresh `{ kind: "UnionConstraint", terms: node.terms, _scope: scope }` keeps `types.js:1124` (`a._scope === b._scope`) working on `.d.ts` namespace types without mutating AST nodes.
- Lowering clears of checker annotations (`errors-as.js:38-41` and `fmt-formatters.js:1196-1199` clearing `_ifaceBox`/`_ifaceSrc`/`_ifaceNamedType`/`_ifacePtrFields`; `functions.js:532,580` clearing `_multiForward`/`_fwdIface`): update `info` through its setters during Tasks 6–7 (until `01-prep/05` moves lowering-side overrides to `LowerResult`).

---

## Implementation Tasks

- [ ] Task 1: Move constant, numeric & complex AST annotations (`14` names: `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_constLen`, `_c64Const`, `_f32Const`, `_typedComplexConst`, `_complexInit`, `_complexIncDec`, `_asComplex`, `_is64Bit`, `_goDest`) to `Info` and update all readers
  - Files: `src/typechecker/{info,constants,assignability,expressions,statements,operand-text}.js`, `src/lower/{assign-order,bounds,functions}.js`, `src/backend/js/{expressions,statements,index}.js`, `src/backend/wasm/{emit-builtins,emit-exprs,emit-stmts}.js`, `src/backend/wasm/stdlib/simd.js`, `test/unit/side-tables-json.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `node test/unit/run.js compiler/side-tables-json.test.js`; grep confirms zero writes/reads of these `14` names remain on AST nodes
  - Done when: all `14` constant/numeric/complex annotations use `Info` accessors (including `side-tables-json.js` and `operand-text.js`) and snapshot + `npm run check` pass
- [ ] Task 2: Move generic & core-type AST annotations (`3` names: `_typeArgs`, `_genericFnType`, `_coreType`) to `Info` and update all readers
  - Files: `src/typechecker/{info,expressions,resolve,statements}.js`, `src/lower/{errors-as,fmt-formatters,gen-types,json-codecs}.js`, `src/backend/js/{expressions,statements,type-info}.js`, `src/backend/wasm/{emit,emit-builtins,emit-stmts,monomorph,natives}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero writes/reads of `_typeArgs`, `_genericFnType`, and `_coreType` remain on AST nodes in `src/typechecker/` or downstream readers
  - Done when: all `3` generic/core-type annotations use `Info` accessors and snapshot + `npm run check` pass
- [ ] Task 3: Move type-expression, conversion & assertion AST annotations (`7` names: `_isTypeRef`, `_isTypeConversion`, `_conversionTargetType`, `_convTerms`, `_assertType`, `_nilableUnion`, `_types`) to `Info` and update all readers
  - Files: `src/typechecker/{info,expressions,resolve,statements}.js`, `src/lower/{assign-order,functions,ownership,reachability,walk}.js`, `src/backend/js/{expressions,statements,type-info}.js`, `src/backend/wasm/{emit,emit-builtins,emit-stmts,monomorph}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero writes/reads of these `7` names remain on AST nodes
  - Done when: all `7` type-ref/conversion/assertion annotations use `Info` accessors (or dead `_types` is cleanly removed if unused) and snapshot + `npm run check` pass
- [ ] Task 4: Move resolution, scope & identifier AST annotations (`12` names: `_decl`, `_decls`, `_resolvedName`, `_stdName`, `_importedVar`, `_importBound`, `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, `_shadowsGlobal`) to `Info` and update all readers
  - Files: `src/typechecker/{info,expressions,resolve,index,statements}.js`, `src/lower/{assign-order,boxing,functions,reachability}.js`, `src/backend/js/{index,expressions,statements,type-info}.js`, `src/backend/js/stdlib/index.js`, `src/backend/wasm/{emit,emit-stmts,monomorph}.js`, `src/link/wasm.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero writes/reads of these `12` names remain on AST nodes
  - Done when: all `12` resolution/scope/identifier annotations use `Info` accessors and snapshot + `npm run check` pass
- [ ] Task 5: Move call, method & builtin AST annotations (`5` names: `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, `_derefRecv`) to `Info` and update all readers
  - Files: `src/typechecker/{info,expressions,statements,index}.js`, `src/lower/{assign-order,fmt-formatters,functions,ownership}.js`, `src/backend/js/{index,expressions,statements,type-info}.js`, `src/backend/wasm/{emit-builtins,emit-exprs,emit-stmts,method-expr,monomorph}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero writes/reads of these `5` names remain on AST nodes
  - Done when: all `5` call/method/builtin annotations use `Info` accessors and snapshot + `npm run check` pass
- [ ] Task 6: Move tuple-forwarding, native & defer AST annotations (`5` names: `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, `_hasDefer`) to `Info` and update all readers (incl. `src/lower/functions.js` clears)
  - Files: `src/typechecker/{info,expressions,statements,index}.js`, `src/lower/{functions,gen-types,json-codecs}.js`, `src/backend/js/{index,expressions,statements}.js`, `src/backend/wasm/{index,emit-builtins,emit-exprs,emit-stmts,method-expr,natives,prescan,variadic}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero writes/reads of these `5` names remain on AST nodes
  - Done when: all `5` forwarding/native/defer annotations use `Info` accessors and snapshot + `npm run check` pass
- [ ] Task 7: Move interface boxing & dynamic type-key AST annotations (`8` names: `_ifaceBox`, `_ifaceSrc`, `_ifaceNamedType`, `_ifacePtrFields`, `_ifaceKey`, `_ifaceKeyDyn`, `_ifaceKeyParam`, `_ifaceKeyType`) to `Info` and update all readers
  - Files: `src/typechecker/{info,assignability,expressions}.js`, `src/lower/{errors-as,fmt-formatters,gen-types}.js`, `src/backend/js/{index,expressions,statements,type-info}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero writes/reads of these `8` names remain on AST nodes
  - Done when: all `8` interface-boxing annotations use `Info` accessors and snapshot + `npm run check` pass
- [ ] Task 8: Move statement, composite, map, range & embed AST annotations (`17` names: `_commaOk`, `_commaOkMap`, `_redecl`, `_addressTaken`, `_implicitDeref`, `_blankField`, `_positionalField`, `_index`, `_elemType`, `_mapKeyEnc`, `_mapKeyType`, `_mapValueType`, `_rangeBox`, `_isIterator`, `_yieldParams`, `_embedKind`, `_embedType`) to `Info`, threading `info` into `compositeLitIndices`/`compositeLitMaxIndex`
  - Files: `src/typechecker/{info,types,constants,expressions,statements,index}.js`, `src/lower/{boxing,globals,ownership,range}.js`, `src/backend/js/{index,expressions,statements}.js`, `src/backend/wasm/{index,emit-exprs,emit-stmts,globals}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero downstream-read `._x =` AST writes remain in `src/typechecker/`
  - Done when: all `72` downstream-read checker AST annotations live in `Info` and snapshot + `npm run check` pass
- [ ] Task 9: Move all `13` checker-internal AST annotations (`_constBusy`, `_constRaw`, `_constReported`, `_genericOk`, `_implicitStructConv`, `_isDeferCall`, `_jsCallback`, `_nameOk`, `_scope`, `_selectorBase`, `_sizeExpr`, `_typeRefOk`, `_universe`) into checker-private `Map`s on `TypeChecker` (returning a fresh `UnionConstraint` type object at `resolve.js:387`)
  - Files: `src/typechecker/{index,constants,expressions,statements,resolve,assignability}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`; inventory probe confirms zero `._x =` / `??=` / `Object.assign` AST-node writes remain in `src/typechecker/`
  - Done when: zero underscore-prefixed checker writes touch parsed AST nodes and unit + example snapshots and `npm run check` pass
