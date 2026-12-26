# JS Side Tables — Part 2: Checker Results into `Info` — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md). Prerequisite for [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md), [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md) (its Go `Info` contract mirrors `src/typechecker/info.js`), and the `check` parity stage of [02-checker-expressions-statements-and-generics-plan.md](../03-checker/02-checker-expressions-statements-and-generics-plan.md). **Not executable until refined:** v2.3.0 ([07-runtime-speed-size-plan.md](../../v2.3.0/07-runtime-speed-size-plan.md)) is now completed at `383e69e2`; refinement is unblocked — re-run the non-`this` inventory probe below and split each task via `/bs-plan` into `≤100 JS LOC/task` (`≤15` tasks per plan, splitting into sequential checker-side-table plans if needed) with exact call-site checklists. **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move every checker AST annotation (`99` plain-`=` non-`this` `._x =` names in `src/typechecker/`: `80` read downstream, `19` checker-internal — plus `2` non-`=` AST writes `_scope` via `??=` and `_implicitStructConv` via `Object.assign`, excluding `62` `this`-only `TypeChecker` instance fields [`64` total `this._x`, with `_importBound` and `_pkgId` also written on non-`this`] and type-object properties) **and** all `12` structural (non-`_`) AST mutations in `src/typechecker/` off parsed AST nodes into `src/typechecker/info.js` (`Info`) and checker-private `Map`s, updating every downstream reader in `src/lower/`, `src/backend/`, `src/link/`, and `src/compiler.js` to use `Info` accessors. Output stays byte-identical (`GOFRONT_OUTPUT_SNAPSHOT=verify`), and parsed ASTs survive the checker stage truly immutable and deep-frozen (`GOFRONT_FREEZE_AST=check`, since lowering still mutates ASTs in place until `01-prep/03`).

**Done means:**
- `src/typechecker/info.js` defines every downstream-read checker AST result (doc-comment mapping table complete), each accessed via Go-shaped camelCase accessors (`info.typeOf(node)`, `info.constOf(node)`, …).
- Zero `._x =` (and `??=`/`Object.assign`) result writes and zero structural (non-`_`) AST mutations remain onto parsed AST nodes anywhere in `src/typechecker/`.
- `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` passes (parsed ASTs survive `checker.checkAll` deep-frozen; lowering runs on a mutable clone under `=check` until `01-prep/03` enables full-pipeline `GOFRONT_FREEZE_AST=1`).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All downstream-read checker AST annotations (`80` non-`this` names on `383e69e2`, minus type-object fields) → `src/typechecker/info.js` (`Info`) + readers in `src/lower/`, `src/backend/`, `src/link/`, `src/compiler.js` | `types` (`TypeAndValue`), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, … | |
| **In scope: core** | All checker-internal AST annotations (`19` non-`this` plain-`=` names plus `_scope` and `_implicitStructConv`, minus type-object fields) → checker-private `Map`s; all `12` structural (non-`_`) AST mutations in `src/typechecker/` → `Info` (user decision 2026-12-26); node-identity remapping for `cloneAst`/`CodeGen._derive`/`_patched` and synthetic AST nodes; `GOFRONT_FREEZE_AST=check` checker-only freeze mode in `src/compiler.js` | names written and read only on AST nodes inside `src/typechecker/`; `Ident`→`BasicLit`, `CallExpr`→`TypeConversion`, `IndexExpr`→`InstantiationExpr`, alias receiver/struct-decl/array-size writes | Makes parsed ASTs truly immutable under `GOFRONT_FREEZE_AST=check`, matching Go `03-checker/01–02` 1:1 |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`, `62` names) and parser position keys `_line`/`_col` | `this._currentFile`, `this._loopDepth`, `this._labels`, …; `src/parser/*.js` | Instance fields are live checker state (not AST writes); Go carries `token.Pos` (`02-frontend/01`) |
| **Excluded: runtime / platform** | Properties on type objects (`internal/types` in Go), not AST nodes | `_fieldOwner` (`types.js`), `.d.ts` package fields (`_bases`, `_ns`, `_pkg`, `_valueType`, `_dictionary`) | Types are not cached ASTs; `02-frontend/02` and `03-checker/01` port them as `internal/types` fields |
| **Excluded: deferred** | Lowering `LowerResult`, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [03-js-lowering-and-backend-side-tables-plan.md](03-js-lowering-and-backend-side-tables-plan.md) | Keeps checker refactor decoupled from lowering/backend refactor |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker AST writes vs `this._x` | `161` raw distinct plain-`=` `._x =` names in `src/typechecker/*.js` (`84` downstream, `77` internal), of which `62` are `this`-only (`64` total `this._x` `TypeChecker` instance fields, with `_importBound` and `_pkgId` also written on non-`this`: `_currentFile`, `_loopDepth`, `_labels`, `_reportedAt`, …) and `99` are non-`this` writes (`80` read in `src/lower`, `src/backend`, `src/link`, `src/compiler.js`; `19` checker-internal, incl. `_cconst`, which has 0 downstream readers, and some type-object fields excluded above). Two non-`=` AST writes were missed by the plain-`=` regex: `node._scope ??= scope` (`src/typechecker/resolve.js:387`, read at `expressions.js:602` & `assignability.js:462`) and `Object.assign(operand, { ..., _implicitStructConv: true })` (`src/typechecker/assignability.js:1772-1780`, read at `:1763`) | Node write-inventory probe across `src/typechecker/*.js` (excluding `src/typechecker/stdlib/`) separating `this._x =`, non-`this` `._x =`, `??=`, and `Object.assign` |
| Structural (non-`_`) AST mutations in `src/typechecker/` | `12` structural mutation sites rewrite parsed AST properties directly and will throw `TypeError: Cannot assign to read only property` under `GOFRONT_FREEZE_AST=check` even after all `._*` writes move: (1) `src/typechecker/constants.js:664-669` (`_realizeComplexNode`: `kind`/`litKind`/`value`/`raw`), (2) `src/typechecker/expressions.js:359-360` (`true`/`false`/`nil` `Ident` → `BasicLit`), (3) `src/typechecker/expressions.js:881` (`expr.op = "+"` on unary `-0`), (4) `src/typechecker/expressions.js:1511-1513,1816-1818` (`IndexExpr` → `InstantiationExpr`), (5) `src/typechecker/expressions.js:3118-3122` (`CallExpr` → `TypeConversion`), (6) `src/typechecker/expressions.js:3149` (`expr.func = expr.func.expr` paren unwrap), (7) `src/typechecker/expressions.js:4002` (`elem.key.name = elem.key._fieldName`), (8) `src/typechecker/assignability.js:1770-1780` (in-place implicit struct `TypeConversion`), (9) `src/typechecker/index.js:923` (`p.target = null` on invalid `//gofront:target`), (10) `src/typechecker/index.js:1410` (`d.type = cloneStructTypeNode(target)`), (11) `src/typechecker/index.js:2196-2197,2208` (`decl.recvType`/`recvPointer` alias method receiver), and (12) `src/typechecker/resolve.js:947` (`node.size = { kind: "BasicLit", ... }` folded array length) | Direct read of all 12 mutation sites on `383e69e2` |
| Read volume | `1,401` non-`this` `x._name` read sites in `src/backend/` (`._type` alone `573` sites) | `grep -rhoE '\b[a-zA-Z]+\??\._[a-zA-Z][a-zA-Z0-9]*' src/backend \| grep -v '^this' \| wc -l` (`1401`); `._type` (`573`) |
| `clone-ast.js` & identity remapping | `src/typechecker/clone-ast.js` (`cloneStructTypeNode`) is still used by `src/typechecker/index.js:1410` (`_expandGenericStructDefs`, matching `03-checker/01`'s `clone_ast.go`) until expanded struct defs move into `Info`. Separately, `cloneAst` (`GOFRONT_FREEZE_AST=check`, `src/link/wasm.js:211-229` `copyLinkPrograms`, and the private local `function cloneAst(node, open = new Set())` at `src/backend/wasm/monomorph.js:277` — not `src/lower/walk.js`'s `cloneAst`) creates new node identities that break `Info` lookups unless remapped via `seen`; `CodeGen._derive` (`src/backend/js/index.js:498`) tracks `_derivedFrom`, whereas `CodeGen._patched` (`:729`) does not. Synthetic AST nodes are also built in `src/link/wasm.js:68-107` (`makeFmtHookProgram`, v2.3.0), `src/lower/*.js`, and `src/backend/*` | Read of `src/typechecker/clone-ast.js:1-15`, `src/backend/js/index.js:498,729`, `src/link/wasm.js:68-107` |
| Checker-stage freeze vs in-place lowering | In `src/compiler.js:1519,1542`, `prepareLoweredPrograms(rootPrograms, { strict, checker })` runs right after `checker.checkAll(programs)` and mutates the same `programs` in place until `01-prep/03`. Under full-pipeline `GOFRONT_FREEZE_AST=1`, lowering throws even with zero checker writes; verifying checker immutability here therefore needs `GOFRONT_FREEZE_AST=check` (freeze parsed `programs` before `checker.checkAll`, then pass mutable `cloneAst` copies into `prepareLoweredPrograms` with `info.remap(seen)`, leaving `=1` for `01-prep/03`). Also note `src/typechecker/init-order.js:383-390` (`generatedInitsFirst`, v2.3.0) reads `program._unitKey`, `program._generated`, `decl._generated` (migrated in `01-prep/03`) | Read of `src/compiler.js:1515-1565`, `src/lower/index.js:213-241`, `src/typechecker/init-order.js:383-390` |

---

## Approach

### 1. Architecture & Design Decisions
- **`Info` (`src/typechecker/info.js`):** one class per checked package holding `Map`s keyed by AST node, one per result family, mirroring `03-checker/01`'s Go `Info` field-for-field: `types` (`TypeAndValue`: `type`, constant `value`, `mode`, replacing `_type`, `_const`, `_cconst`, `_intConst`, `_floatConst`, `_constInt`, `_isTypeRef`, `_isTypeConversion`, …), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, and further maps as the inventory requires. A doc-comment table maps every downstream-read AST annotation to its accessor.
- **Reads go through accessors (`info.typeOf(node)`, `info.constOf(node)`, …):** never through the maps directly, so the Go port in `03-checker/01` is a 1:1 rename.
- **Generic instantiation:** per-instance results live in `Info.instances` keyed by `(node, instanceKey)`, not on cloned nodes.
- **Structural rewrites in `Info`:** all `12` structural (non-`_`) mutations in `src/typechecker/` record their rewritten semantics in `Info` (e.g. `resolvedKinds`, `constValues`, `fieldKeys`, `recvTypes`, `arraySizes`, `expandedStructs`, `programTargets`) rather than mutating AST node fields, keeping parsed ASTs truly immutable and matching Go `03-checker/01–02` 1:1.
- **Node-identity remapping & synthetic nodes:** when cloning checked frozen ASTs, thread `seen = new Map()` into `src/lower/walk.js`'s `cloneAst(programs, {}, seen)` (for `GOFRONT_FREEZE_AST=check` and `src/link/wasm.js:211-229` `copyLinkPrograms`, which currently omits `seen`) and extend `src/backend/wasm/monomorph.js:277`'s private local `cloneAst(node, open)` with a `seen = new Map()` parameter (or migrate it to `walk.js`'s `cloneAst`), then call `info.remap(seen)` so cloned nodes resolve against `Info`. In `CodeGen`, register `_patched` (`src/backend/js/index.js:729`) in `_derivedFrom` alongside `_derive` (`:498`) and forward `Info` lookups through `_derivedFrom`. Synthetic AST nodes created by `makeFmtHookProgram` (`src/link/wasm.js:68-107`), `src/lower/*.js`, and `src/backend/*` register their types via `info.setType(...)` (or overlay).
- **Checker-stage freeze mode (`GOFRONT_FREEZE_AST=check`):** freezes parsed `programs` before `checker.checkAll` (and `compileWasm`'s `checker.check`) and hands `cloneAst` copies (with `info.remap(seen)`) to `prepareLoweredPrograms` / WASM emission so `types/` and `language/` can run end-to-end while lowering still mutates ASTs; `01-prep/03` removes the clone when full `GOFRONT_FREEZE_AST=1` passes.
- **Cached ASTs (`ParseCache`, `PackageCache`):** `Info` for an unchanged package is cached alongside it; a freeze-guard violation on a cached AST exposes any result that leaked across builds.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify`).
- Accessor names are the camelCase equivalents of `03-checker/01`'s exported Go `Info` fields.

---

## Implementation Tasks

Tasks below are pre-refinement (see **Related**): `07-runtime-speed-size` is merged (`383e69e2`), so split each task via `/bs-plan` into `≤100 JS LOC/task` (`≤15` tasks per plan, splitting into sequential plans if needed) with exact call-site checklists before executing.

- [ ] Task 1 (split at refinement): move `_type`, `_types`, `_typeArgs`, `_const` family (`_const _cconst _intConst _floatConst _constInt _constLen _c64Const _f32Const`; note `_cconst` is checker-internal), `_coreType`, `_is64Bit`, `_isTypeRef`, `_isTypeConversion` writes to `Info`, and every read in `src/lower`, `src/backend`, `src/link` to accessors
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, downstream readers found by grep
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms no moved `._name =` write remains
  - Done when: every moved name has a documented accessor on `Info` and snapshot verifies
- [ ] Task 2 (split at refinement): move remaining downstream-read AST annotations (resolution: `_decl _declNode _resolvedName _importedVar _isNamespace _stdName _pkgName _namesDeclType _namesTypeParam …`; call shape: `_isMethodValue _isMethodExpr _multiForward _fwdArgs _builtinName _commaOk _commaOkMap …`; interface boxing: `_ifaceBox _ifaceSrc _ifaceNamedType _ifacePtrFields _ifaceKey* …`) to `Info`, add `info.remap(seen)` / `CodeGen._derivedFrom` forwarding for `_patched` / `info.setType(...)` for synthetic nodes, and update all readers
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, `src/backend/js/index.js`, `src/link/wasm.js`, downstream readers
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `Info` mapping table covers all downstream-read AST annotations
  - Done when: no downstream-read checker annotation is written onto an AST node
- [ ] Task 3 (split at refinement): move the remaining checker-internal AST annotations (`19` non-`this` plain-`=` names plus `_scope` and `_implicitStructConv`, minus type-object fields) to checker-private `Map`s, move all `12` structural (non-`_`) AST mutations in `src/typechecker/` into `Info` (including `d.type` expansion, syncing `clone-ast.js` with `03-checker/01`), and add `GOFRONT_FREEZE_AST=check` (with `info.remap(seen)`) in `src/compiler.js`
  - Files: `src/typechecker/info.js`, `src/typechecker/*.js`, `src/compiler.js`, downstream readers of rewritten AST shapes
  - Test: `GOFRONT_FREEZE_AST=check node test/unit/run.js types/ language/` passes; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` passes
  - Done when: parsed ASTs survive checking deep-frozen with zero writes (both `._*` and structural)
