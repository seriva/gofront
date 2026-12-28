# JS Side Tables — Part 2: `Info` Infrastructure, Remapping & `_type` Migration — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md) (merged at `754583fb`). First of three sequential checker side-table plans so every task stays small and focused: this plan builds `Info`, remapping seams, `info` threading, and migrates `_type` (the heaviest annotation: `69` checker reads + `716` downstream reads across `lower`, `backend`, `link`, and `shared`); [03-js-checker-annotations-plan.md](03-js-checker-annotations-plan.md) migrates the remaining `71` downstream annotations and `13` checker-internal maps; [04-js-checker-structural-mutations-and-freeze-plan.md](04-js-checker-structural-mutations-and-freeze-plan.md) moves the `12` structural AST mutations and enables `GOFRONT_FREEZE_AST=check`. Prerequisite for [03-js-checker-annotations-plan.md](03-js-checker-annotations-plan.md), [04-js-checker-structural-mutations-and-freeze-plan.md](04-js-checker-structural-mutations-and-freeze-plan.md), [05-js-lowering-and-backend-side-tables-plan.md](05-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Stand up the `Info` side-table API (`src/typechecker/info.js`), non-mutating node-identity remapping/merging across every AST clone and linking seam, `info` parameter threading through `src/lower/`, `src/backend/shared/`, and `src/link/`, and move `_type` (the single highest-volume checker annotation: `13` writes in `src/typechecker/`, `69` reads in `src/typechecker/`, `92` in `src/lower/`, `2` in `src/backend/shared/`, `1` in `src/link/`, `375` in `src/backend/js/`, `246` in `src/backend/wasm/`) completely off checked AST nodes into `Info` with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- `src/typechecker/info.js` defines the full `Info` API, non-mutating `cloneWithRemap`/`mergeFrom`, and doc-comment mapping table covering all `72` downstream-read checker AST annotations (`70` original + `_cconst` + `_index`) and `12` structural rewrites, using Go-shaped camelCase accessors (`info.typeOf(node)`, `info.constOf(node)`, …).
- Zero `._type =` writes and zero non-`this` `._type` reads on checked AST nodes remain in `src/typechecker/`, `src/lower/`, `src/backend/shared/`, `src/link/`, `src/backend/js/`, `src/backend/wasm/`, or `test/unit/side-tables-json.js`.
- `node test/unit/run.js compiler/side-tables-json.test.js` passes (covering `Info` accessors, `cloneWithRemap` non-mutation, `mergeFrom` across linked WASM units, `CodeGen._patched` `_derivedFrom` chains, and `keepSideTables` with remapped clones).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Full `Info` class API & doc-comment mapping table (`72` downstream-read annotations + `12` structural rewrites), non-mutating `cloneWithRemap`/`mergeFrom`, clone/link remapping seams (`keepSideTables`, `linkWasmUnits`, `stdlib` shallow `Program` copies, `monomorph`, `CodeGen._derivedFrom` for `_derive` + `_patched`), `side-tables-json.js` `Info` lookup | `src/typechecker/info.js`, `src/compiler.js`, `src/link/{wasm,stdlib}.js`, `src/backend/wasm/monomorph.js`, `src/backend/js/index.js`, `test/unit/side-tables-json.js` | |
| **In scope: core** | Threading optional `info` (and per-program `infoOf` map for multi-package `reachability.js`) through `src/lower/`, `src/backend/shared/`, and `src/link/` entry points; migrating all `_type` writes (`13` sites in `src/typechecker/`) and reads (`69` in `src/typechecker/`, `92` in `src/lower/`, `2` in `src/backend/shared/`, `1` in `src/link/`, `375` in `src/backend/js/`, `246` in `src/backend/wasm/`); registering synthetic AST node types (`CodeGen._localTypes` overlay, per-compile WASM `info`, lowering `info?.setType`) and dropping `node._type` dual-write | `src/typechecker/*.js`, `src/lower/*.js`, `src/backend/{js,wasm,shared}/**/*.js`, `src/link/*.js`, `src/compiler.js` | Isolates the highest-volume annotation and signature-threading work into clean, independently reviewable commits |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`, `71` names), parser position keys `_line`/`_col`, properties on type objects (`15` names + `.d.ts` fields) | `this._currentFile`, `this.info`, `struct._fieldOwner`, `named._pkgName`, … | Not AST annotations; `02-frontend/02` and `03-checker/01` port them as `internal/types` / checker fields |
| **Excluded: deferred** | Remaining `71` downstream-read checker annotations & `13` checker-internal maps; `12` structural AST mutations in `src/typechecker/` & `GOFRONT_FREEZE_AST=check` freeze mode | [03-js-checker-annotations-plan.md](03-js-checker-annotations-plan.md), [04-js-checker-structural-mutations-and-freeze-plan.md](04-js-checker-structural-mutations-and-freeze-plan.md) | Split into Parts 3–4 (`01-prep/03`–`04`) to stay well under the 15-task cap with small per-task diffs |
| **Excluded: deferred** | Lowering `LowerResult`, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [05-js-lowering-and-backend-side-tables-plan.md](05-js-lowering-and-backend-side-tables-plan.md) | Lands after checker migration is green |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `_type` write/read footprint | `src/typechecker/` writes `._type` at `13` sites across 4 files (`assignability.js`: 3, `constants.js`: 1, `expressions.js`: 8, `statements.js`: 1) and reads `._type` at `69` sites across 8 files (`statements.js`: 24, `expressions.js`: 19, `assignability.js`: 9, `constants.js`: 9, `resolve.js`: 4, `init-order.js`: 2, `index.js`: 1, `operand-text.js`: 1). Downstream reads total `716` sites: `src/lower/` (`92` across 13 files: `functions.js` 32, `fmt-formatters.js` 15, `ownership.js` 15, `bounds.js` 5, `json-codecs.js` 5, `assign-order.js` 3, `boxing.js` 3, `escapes.js` 3, `reachability.js` 3, `errors-as.js` 2, `gen-types.js` 2, `globals.js` 2, `range.js` 2), `src/backend/shared/elided-address.js` (`2`), `src/link/wasm.js` (`1` read at `:277` + `2` synthetic literals in `makeFmtHookProgram` at `:92,99`), `src/backend/js/` (`375`: `expressions.js` 239, `statements.js` 96, `index.js` 18, `type-info.js` 18, `src/backend/js/stdlib/index.js` 2, `templ.js` 2), `src/backend/wasm/` (`246`: `emit-exprs.js` 78, `emit-stmts.js` 65, `emit-builtins.js` 38, `emit.js` 22, `method-expr.js` 9, `prescan.js` 8, `globals.js` 7, `index.js` 6, `types.js` 5, `emit-shared.js` 2, `monomorph.js` 2, `variadic.js` 2, `boundary.js` 1, `src/backend/wasm/stdlib/simd.js` 1) | Node `_type` write/read/literal inventory probe across `src/` on `971e3f21` |
| Missing `info` parameter threading in `src/lower/` & `src/link/` | Most `src/lower/` helpers that read `._type` do not currently accept `checker` or `info` (`assign-order.js`: `expandPromotedLhs`/`expandPromotedLhsSelectors`; `bounds.js`: `markInBoundsIndexes`/`markRedundantNilChecks`; `boxing.js`: `scanAddressTaken`/`boxedGlobalNames`; `escapes.js`: `leavesGo`; `functions.js`: `normalizeDefers`/`splitForwardedTuples`/`lowerBuiltinValues`; `ownership.js`: `takesElementAddress`/`elementAddressTypes`; `range.js`: `isIteratorRangeFor`/`getOrCreateIteratorFuncLit`; `reachability.js`: `reachableStdlibDecls`, which spans multiple packages each with its own `Info`; `link/wasm.js`: `dequalifyBundledRefs`). Threading `info` first as its own no-op task keeps later migration tasks small and safe | Export-signature probe across `src/lower/*.js`, `src/backend/shared/elided-address.js`, and `src/link/wasm.js` on `971e3f21` |
| Synthetic AST nodes carrying `_type` | Lowering (`src/lower/functions.js`), `src/backend/js/` (`12` synthetic `{ _type }` literals: `expressions.js` 6, `statements.js` 6), `src/backend/wasm/` (`57` synthetic `{ _type }` literals + `7` writes: `emit-stmts.js` 25, `method-expr.js` 10+2, `emit-exprs.js` 7+4, `emit.js` 5, `emit-builtins.js` 4, `globals.js` 2, `index.js` 2, `variadic.js` 2, `monomorph.js` 0+1), `src/backend/shared/elided-address.js` (`:22`), and `src/link/wasm.js` (`makeFmtHookProgram` `:92,99`) synthesize AST nodes with `_type`. Because `CodeGen` reads cached `PackageCache` `unit.info` (which must stay immutable), `CodeGen` needs its own ephemeral `this._localTypes` `WeakMap` overlay rather than writing synthetic nodes into `this.info` | Node synthetic `_type:` probe across `src/lower/`, `src/backend/{js,wasm,shared}/`, and `src/link/` on `971e3f21` |
| Node-identity remapping, linking & `PackageCache` | Multiple paths clone or shallow-copy checked AST nodes after checking: (a) `src/compiler.js:1659,1878` (`keepSideTables` `cloneAst` without `seen` remap — breaks `side-tables-json.test.js` once `_type` moves to `Info`); (b) `src/link/wasm.js:179-206` (`linkWasmUnits` creates a synthetic `new TypeChecker()` with empty `checker.info`, while `copyLinkPrograms` at `:218-235` calls `cloneAst` without `seen` — must merge every `u.info` remapped through `seen` into the merged `checker.info`); (c) `src/link/stdlib.js:469-471` creates shallow `{ ...p, decls }` copies of `Program` nodes and `checkedDecl(d)` (`src/lower/reachability.js:189`) lazily checks stdlib bodies into `pkg.checker.info`; (d) `src/backend/wasm/monomorph.js:277` has a private local `cloneAst(node, open)` without `seen`; (e) `CodeGen._derive` (`src/backend/js/index.js:503`) registers `_derivedFrom`, whereas `CodeGen._patched` (`:735`) does not; (f) `src/link/package-cache.js:169-197` caches `unit.info` across builds, so remapping must return a new `Info` (`cloneWithRemap`/`mergeFrom`) rather than mutating a cached `Info` in place | Direct read of `src/compiler.js:1653-1675,1875-1908`, `src/link/wasm.js:129-235`, `src/link/stdlib.js:461-481`, `src/lower/walk.js:122`, `src/lower/reachability.js:189`, `src/link/package-cache.js:168-197`, `src/backend/wasm/monomorph.js:270-305`, `src/backend/js/index.js:498-515,725-750` |
| Downstream annotation classification corrections | Probing all callers on `971e3f21` showed two annotations previously listed as checker-internal are actually read outside `TypeChecker`: `_cconst` (read by `test/unit/side-tables-json.js:58` and `src/typechecker/operand-text.js:202`) and `_index` (read by both backends via `compositeLitIndices`/`compositeLitMaxIndex` at `src/typechecker/types.js:595`, called from `src/backend/js/expressions.js:4024,4047,4073` and `src/backend/wasm/emit-exprs.js:632,653,727`). Both belong in `Info` (bringing downstream-read `Info` annotations from `70` → `72` and checker-internal maps from `15` → `13`) | Probe of `src/typechecker/{types,operand-text}.js`, `test/unit/side-tables-json.js`, and callers of `compositeLitIndices`/`compositeLitMaxIndex` on `971e3f21` |

---

## Approach

### 1. Architecture & Design Decisions
- **`Info` (`src/typechecker/info.js`):** one class per checked package holding `Map`s keyed by AST node, one per result family, mirroring `03-checker/01`'s Go `Info` field-for-field: `types` (`TypeAndValue`: `{ type, value, mode }`), `defs`, `uses`, `selections`, `instances`, `blankFields`, `signals`, `embeds`, plus family maps for call/method/builtin shapes, interface boxing, statement/composite/range/map metadata (including `_cconst` and `_index`), and the `12` structural rewrites. A doc-comment table in `src/typechecker/info.js` maps all `72` downstream-read AST annotations and `12` structural rewrites to their camelCase accessors (`info.typeOf(node)`, `info.constOf(node)`, …).
- **Reads go through accessors, never raw maps:** so the Go port in `03-checker/01` is a 1:1 rename and `Info` can normalize/validate in one place.
- **Non-mutating node-identity remapping & merging (`Info.prototype.cloneWithRemap(seen)` and `Info.prototype.mergeFrom(other, seen)`):**
  - Never mutate a cached unit's `Info` in place (protecting `PackageCache` reuse across builds).
  - Have `cloneWithRemap(seen)` and `mergeFrom(other, seen)` iterate every `Map` field on `this` generically (or via a single field-list registry), so adding new family maps in `01-prep/03`–`04` automatically participates in remapping and merging without per-field boilerplate.
  - `cloneWithRemap(seen)` builds a new `Info` whose map keys are remapped via `seen.get(k) ?? k`.
  - `mergeFrom(other, seen)` copies all entries from `other` into `this` with optional `seen` key remapping — used by `linkWasmUnits` (`src/link/wasm.js`) to merge every unit's `u.info` (remapped through `copyLinkPrograms`'s `seen` map) into the synthetic merged `checker.info`.
  - Thread `seen = new Map()` into `src/lower/walk.js`'s `cloneAst(node, {}, seen)` at: `src/compiler.js` (`keepSideTables`), `src/link/wasm.js` (`copyLinkPrograms`), and extend `src/backend/wasm/monomorph.js:277`'s private `cloneAst(node, open, seen)` with `seen` remapping into `info`.
  - In `src/link/stdlib.js:469-471`, map shallow `{ ...p, decls }` copies in a small `seen` map when passing `info` into `CodeGen` (and keep `pkg.checker.info` mutable so lazy `checkedDecl(d)` writes into it).
  - In `CodeGen` (`src/backend/js/index.js`), register `_patched` (`:735`) in `this._derivedFrom` alongside `_derive` (`:503`), add `this._infoNode(node)` to walk `this._derivedFrom` transitively, and add an ephemeral `this._localTypes = new WeakMap()` overlay (`this._typeOf(node)` / `this._setLocalType(node, t)`) so JS-backend synthetic nodes never mutate cached `this.info`.
- **Staged `_type` rollout (Tasks 2–12):**
  - Task 2 adds `this.info.setType(node, t)` dual-writes alongside temporary `node._type = t` in `src/typechecker/` and migrates all `69` checker-internal `_type` reads.
  - Tasks 3–4 thread optional `info` (and `infoOf(program)` lookup for multi-package `reachability.js`) through `src/lower/`, `src/backend/shared/`, `src/link/`, and their callers in two small no-op slices.
  - Tasks 5–6 migrate `src/lower/`, `src/backend/shared/`, and `src/link/` in two cohesive slices (generators + leaf helpers first; `functions.js` + `ownership.js` + lowering synthetic-node registration second).
  - Tasks 7–8 migrate `src/backend/js/` in two slices (`expressions.js` 239 sites; remaining 5 files 136 sites).
  - Tasks 9–11 migrate `src/backend/wasm/` in three slices (expression/builtin emitters 119 sites; `emit-stmts.js` + `emit.js` 87 sites + 30 synthetic literals; remaining 8 module/pre-lowering/monomorph files 40 sites).
  - Task 12 drops the temporary `node._type` dual-write in `src/typechecker/`, registers `makeFmtHookProgram` synthetic node types in `Info`, and drops `node._type` fallback in `test/unit/side-tables-json.js`.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Accessor names in `src/typechecker/info.js` are the camelCase equivalents of `03-checker/01`'s exported Go `Info` fields.
- `PackageCache` cached `Info` instances are never mutated by downstream cloning, linking, or JS emission (`cloneWithRemap`/`mergeFrom`/`CodeGen._localTypes`).
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- Chained `_derive`/`_patched` copies in `CodeGen`: `this._infoNode(node)` follows `this._derivedFrom` transitively (with a cycle/depth guard) so multi-step derived nodes still resolve their original `Info` entry.
- Multi-package `reachability.js` (`BuildReach` / `reachableStdlibDecls`): each program belongs to one package/unit with its own `Info`; passing a `Map<Program, Info>` (or per-program `info` into `collectRefs`) resolves every node's type without cross-package ambiguity.
- Lazy stdlib checking (`checkedDecl`): stdlib `pkg.checker.info` stays mutable so newly reached stdlib declarations checked on demand populate `pkg.checker.info` before `stdlibJs` / `linkWasmUnits` reads or merges it.
- Backwards-compatible default `info = null` on direct `src/lower/` exports keeps white-box unit tests working during Tasks 3–4 before Task 6 updates direct lowering tests to pass `checker.info`.

---

## Implementation Tasks

- [ ] Task 1: Implement `Info` core API, generic non-mutating `cloneWithRemap`/`mergeFrom`, remapping seams (`keepSideTables`, `linkWasmUnits`, `stdlib`, `monomorph`, `CodeGen._patched`), and `side-tables-json.js` `Info` lookup
  - Files: `src/typechecker/info.js`, `src/compiler.js`, `src/link/wasm.js`, `src/link/stdlib.js`, `src/backend/wasm/monomorph.js`, `src/backend/js/index.js`, `test/unit/side-tables-json.js`
  - Test: `test/unit/compiler/side-tables-json.test.js` (unit tests for `Info` accessors, `cloneWithRemap` non-mutation, `mergeFrom` across units, `CodeGen._patched` `_derivedFrom` chain, and `keepSideTables` with remapped clones); `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: `Info` has its full doc-comment mapping table (`72` downstream annotations + `12` structural rewrites) and generic `cloneWithRemap`/`mergeFrom` API, all clone/link seams thread `seen` + `info` cleanly, `side-tables-json.js` reads from `entry.info` (with fallback until Task 12), and snapshot + `npm run check` pass
- [ ] Task 2: Dual-write `_type` into `Info` in `src/typechecker/` (`13` writes) and migrate all `69` checker-internal `_type` reads to `info.typeOf(node)`
  - Files: `src/typechecker/{assignability,constants,expressions,index,init-order,operand-text,resolve,statements}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain in `src/typechecker/`
  - Done when: every checker `_type` write populates `this.info.setType(node, t)` (with temporary `node._type` dual-write), all `69` checker reads use `info.typeOf(node)`, and snapshot + `npm run check` pass
- [ ] Task 3: Thread optional `info` through `src/lower/` helpers and `src/compiler.js` / `src/link/stdlib.js` callers (scaffolding only, zero behaviour change)
  - Files: `src/lower/{index,assign-order,bounds,boxing,escapes,functions,globals,ownership,range,reachability}.js`, `src/compiler.js`, `src/link/stdlib.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `npm run check`
  - Done when: every `src/lower/` entry point that reads `Info` accepts optional `info` (or per-program `infoOf` map for `reachability.js`) without breaking existing optional parameters or standalone tests, `compiler.js`/`stdlib.js` pass `info`, and snapshot + `npm run check` pass
- [ ] Task 4: Thread optional `info` through `src/backend/shared/`, `src/link/{wasm,user-js}.js`, and `src/backend/{js,wasm}/` callers of `src/lower/` helpers (scaffolding only, zero behaviour change)
  - Files: `src/backend/shared/elided-address.js`, `src/link/{wasm,user-js}.js`, `src/backend/js/index.js`, `src/backend/wasm/{index,emit,emit-stmts}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; `npm run check`
  - Done when: all remaining link/backend callers pass `info` into `src/lower/`, `src/backend/shared/elided-address.js`, and `src/link/wasm.js` (`dequalifyBundledRefs`, `reachableStdlibDecls`), and snapshot + `npm run check` pass
- [ ] Task 5: Migrate `_type` reads in `checker`-taking generators, leaf lowering modules, `src/backend/shared/`, and `src/link/wasm.js` (`45` sites)
  - Files: `src/lower/{fmt-formatters,json-codecs,errors-as,gen-types,assign-order,bounds,boxing,escapes,globals,range,reachability}.js`, `src/backend/shared/elided-address.js`, `src/link/wasm.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain in these `13` files
  - Done when: all `45` `_type` reads across generators, leaf lowering modules, `elided-address.js`, and `link/wasm.js` use `info.typeOf(node)` and snapshot + `npm run check` pass
- [ ] Task 6: Migrate `_type` reads in `src/lower/functions.js` (`32` sites) and `src/lower/ownership.js` (`15` sites), registering lowering-synthesized node types in `info`
  - Files: `src/lower/{functions,ownership}.js`, `test/unit/compiler/{lower,assign-order}.test.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain anywhere in `src/lower/`, `src/backend/shared/`, and `src/link/`
  - Done when: `functions.js` and `ownership.js` read via `info.typeOf(node)`, lowering-synthesized nodes register via `info?.setType(...)`, direct lowering tests pass `checker.info`, and snapshot + `npm run check` pass
- [ ] Task 7: Add `CodeGen._localTypes` / `_typeOf(node)` and migrate all `_type` reads in `src/backend/js/expressions.js` (`239` sites)
  - Files: `src/backend/js/{index,expressions}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain in `src/backend/js/expressions.js`
  - Done when: every `_type` read in `src/backend/js/expressions.js` goes through `this._typeOf(node)` (`this._localTypes.get(node) ?? this.info.typeOf(this._infoNode(node))`), its 6 synthetic nodes use `this._setLocalType(...)`, and snapshot + `npm run check` pass
- [ ] Task 8: Migrate remaining `_type` reads in `src/backend/js/` (`136` sites across `statements.js`, `index.js`, `type-info.js`, `templ.js`, `src/backend/js/stdlib/index.js`)
  - Files: `src/backend/js/{statements,index,type-info,templ}.js`, `src/backend/js/stdlib/index.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain anywhere in `src/backend/js/`
  - Done when: every JS backend `_type` read goes through `this._typeOf(node)`, `statements.js` synthetic nodes use `this._setLocalType(...)`, and snapshot + `npm run check` pass
- [ ] Task 9: Migrate `_type` reads in WASM expression/builtin emitters (`119` sites across `emit-exprs.js`, `emit-builtins.js`, `emit-shared.js`, `src/backend/wasm/stdlib/simd.js`)
  - Files: `src/backend/wasm/{emit-exprs,emit-builtins,emit-shared}.js`, `src/backend/wasm/stdlib/simd.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain in these `4` files
  - Done when: all `119` reads use `info.typeOf(node)`, synthetic/folded literal nodes register in the per-compile WASM `info`, and snapshot + `npm run check` pass
- [ ] Task 10: Migrate `_type` reads in WASM core/statement emitters (`87` sites across `emit-stmts.js` and `emit.js`, plus `30` ephemeral synthetic `{ _type }` literals)
  - Files: `src/backend/wasm/{emit-stmts,emit}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain in `emit-stmts.js` and `emit.js`
  - Done when: all `87` reads use `info.typeOf(node)`, ephemeral synthetic nodes register cleanly in the per-compile WASM `info`, and snapshot + `npm run check` pass
- [ ] Task 11: Migrate remaining `_type` reads in WASM module/pre-lowering/monomorph files (`40` sites across `index.js`, `globals.js`, `prescan.js`, `types.js`, `boundary.js`, `method-expr.js`, `variadic.js`, `monomorph.js`)
  - Files: `src/backend/wasm/{index,globals,prescan,types,boundary,method-expr,variadic,monomorph}.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero non-`this` `._type` reads remain anywhere in `src/backend/wasm/`
  - Done when: every WASM backend `_type` read goes through `info.typeOf(node)` (including `monomorph.js`'s re-checked clones and `method-expr`/`variadic` synthetic nodes) and snapshot + `npm run check` pass
- [ ] Task 12: Drop temporary `node._type` dual-write in `src/typechecker/`, register `makeFmtHookProgram` synthetic node types via `info.setType`, and drop `node._type` fallback in `test/unit/side-tables-json.js`
  - Files: `src/typechecker/{assignability,constants,expressions,statements}.js`, `src/link/wasm.js`, `test/unit/side-tables-json.js`
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`; grep confirms zero `._type =` writes remain in `src/typechecker/`
  - Done when: `_type` lives exclusively in `Info` for all checked ASTs, `side-tables-json.js` reads types solely from `entry.info`, and unit + example snapshots and `npm run check` pass
