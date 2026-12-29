# JS Side Tables — Part 2A: `Info` Infrastructure, Seams, Checker & Lowering `_type` — Design Plan

**Version:** v3.0.0  
**Status:** Completed (2026-12-29)  
**Base branch:** main  
**Related:** Follows [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md) (merged at `754583fb`). First of seven sequential checker side-table plans (`01-prep/02`–`08`) sized for low-tier models: this plan builds `Info`, clone/link remapping seams, checker `_type` dual-writes & reads, exact-signature-table `info` threading, and lowering/shared/link `_type` read migration + dual-write registration; [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md) completes JS/WASM backend `_type` migration and drops all temporary `node._type` dual-writes (checker + lowering/shared/link) and fallbacks; [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md), [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md), and [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) migrate the remaining `71` downstream annotations and `13` internal maps; [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md) and [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md) move the `12` structural mutations and enable `GOFRONT_FREEZE_AST=check`. Prerequisite for [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Stand up the `Info` side-table API (`src/typechecker/info.js`), non-mutating node-identity remapping/merging across every AST clone and linking seam, dual-write `_type` in `src/typechecker/`, thread optional `info` / `infoOf` through `src/lower/`, `src/link/`, and backend callers, and migrate all `_type` reads (with dual-writes on lowering/shared/link synthetic nodes until `01-prep/03` migrates backends) across `src/typechecker/`, `src/lower/`, `src/backend/shared/`, and `src/link/` into `Info` with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- `src/typechecker/info.js` defines the `Info` core class, non-mutating `cloneWithRemap`/`mergeFrom`, `copyNode`/`remapInPlace`, `_type` accessors (`typeOf`/`setType`), and the full doc-comment mapping table covering all `72` downstream-read checker AST annotations (`70` original + `_cconst` + `_index`) and `12` structural rewrites (remaining accessors land in `01-prep/04`–`08` Task 1).
- Zero AST `._type` reads remain in `src/typechecker/` (outside temporary `?? node?._type` fallbacks in `operand-text.js`/`init-order.js`), `src/lower/`, `src/backend/shared/`, or `src/link/`, and every `_type` write or synthetic node in those layers dual-writes into `Info` (temporary `node._type` dual-writes stay until `01-prep/03` Task 9 drops them after backend reads migrate).
- `node test/unit/run.js compiler/side-tables-json.test.js` passes (covering `Info` accessors, `cloneWithRemap`/`mergeFrom`/`copyNode`/`remapInPlace`, `mergeFrom` across linked WASM units, `CodeGen._patched`/`_renameDefineNode` `_derivedFrom` chains & `_typeInfo` non-mutation, and `keepSideTables` with distinct `parsedInfo` and remapped `info`).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `Info` core API & doc-comment mapping table (`72` annotations + `12` rewrites), generic `cloneWithRemap`/`mergeFrom`/`copyNode`/`remapInPlace`, remapping seams (`keepSideTables`, `linkWasmUnits`/`identFromSelector`, `stdlib` `pkg.unit.info` + lazy `installLazyBodies`, `monomorph` `_forwarder` seeding + `compileWasmModule`/`ModuleEmitter`, `CodeGen._derivedFrom`/`_localTypes`/`_typeInfo`), `side-tables-json.js` lookup | `src/typechecker/info.js`, `src/compiler.js`, `src/link/wasm.js`, `src/link/stdlib.js`, `src/backend/wasm/{monomorph,index,module-emitter}.js`, `src/backend/js/index.js`, `test/unit/side-tables-json.js` | |
| **In scope: core** | Checker `_type` dual-writes (`13` assignments + `2` synthetics), `operandKind` & `init-order.js` `info` params, all `66` checker reads (`61` lines), `info`/`infoOf` threading across `src/lower/` + all callers, and `_type` read migration + dual-write registration across `src/lower/` (`102` reads + `2` writes + `23` synthetics), `src/backend/shared/elided-address.js` (`2`R + `2`S), and `src/link/wasm.js` (`2`R + `2`S) | `src/typechecker/`, `src/lower/`, `src/backend/shared/`, `src/link/`, `src/compiler.js`, `src/backend/{js,wasm}/` callers | Keeps each task ≤~55 hand edits with exact signature tables and zero forward dependencies on `01-prep/03` |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`), parser position keys `_line`/`_col`, properties on type objects | `this._currentFile`, `this.info`, `struct._fieldOwner`, `named._pkgName` | Not AST annotations |
| **Excluded: deferred** | JS/WASM backend `_type` migration and drop of temporary `node._type` dual-writes (checker + lowering/shared/link) and fallbacks | [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md) | Split into Part 2B (`01-prep/03`); unmigrated backends read `node._type` on synthetic nodes until then |
| **Excluded: deferred** | Remaining `71` downstream annotations, `13` internal maps, `12` structural mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/04`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `97e7c843` (2026-12-28; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker & lowering `_type` footprint | `src/typechecker/` has `13` `._type =` writes (`assignability.js` 3, `constants.js` 1, `expressions.js` 8, `statements.js` 1), `2` synthetic `_type:` literals (`assignability.js` 1 in `_markStructCopy`, `expressions.js` 1 in `_resolveBuiltinArgTypes`), and `69` reads (`64` lines) across 8 files (`66` reads / `61` lines in the 6 main files + `init-order.js` 2 + `operand-text.js` 1). `src/lower/` has `102` reads (`91` lines) + `2` writes + `23` synthetics (`functions.js` 35R/32L+1W+19S, `ownership.js` 17R/15L, `fmt-formatters.js` 15R/14L+1W, `bounds.js` 5R, `json-codecs.js` 5R, `assign-order.js` 3R+1S, `boxing.js` 3R, `escapes.js` 3R, `globals.js` 3R/2L+1S, `reachability.js` 3R, `errors-as.js` 2R, `gen-types.js` 2R, `range.js` 2R+2S); `src/backend/shared/elided-address.js` 2R+2S; `src/link/wasm.js` 2R/1L+2S (`isBundledSelector` + `makeFmtHookProgram`) | Node `_type` classifier probe across `src/` on `97e7c843` |
| Node-identity remapping & `PackageCache` | Clone/shallow-copy/replacement seams: (1) `src/compiler.js` (`keepSideTables` in `compileOwnUnit` & `compileWasm` clones `parsedPrograms`/`ast` without `seen`, so `parsedPrograms` and `loweredPrograms` have distinct node identities and need distinct `parsedInfo` vs remapped `info`); (2) `src/link/wasm.js` (`copyLinkPrograms`/`linkWasmUnits` builds `checker.info` AFTER `lowerStdlibRefs`/`dequalifyBundledRefs`/`pruneStdlibPrograms`, and `identFromSelector` replaces `SelectorExpr` with fresh `Ident` losing `Info` entries); (3) `src/link/stdlib.js` (`pkg.unit` omits `info: checker.info`; `installLazyBodies` calls `cloneAst(decl)`, `lowerStdlibRefs(checked)`, and `prepareLoweredPrograms` without remapping `seen` or passing `checker`/info; `buildStdlibPackage` omits `checker` in `prepareLoweredPrograms` and `info` in `lowerStdlibRefs`); (4) `src/backend/wasm/{monomorph,index,module-emitter}.js` (`monomorph.js` creates fresh `monoChecker.info` before `monoChecker.checkAll(progs)` so `_forwarder` nodes lose their type unless seeded, and `compileWasmModule` returns stale pre-monomorph `info` while `ModuleEmitter` lacks `this.info`); (5) `src/backend/js/index.js` (`_patched` omits `_derivedFrom`, `_renameDefineNode` spreads `{ ...l, name }` without `_patched`, and `CodeGen` passes patched nodes into `src/lower/` + `elidedAddressOf` after `_renameReservedIdents` — requiring a non-mutating `_typeInfo` adapter so `PackageCache` cached `unit.info` stays immutable) | Direct read of `compiler.js`, `link/{wasm,stdlib,package-cache}.js`, `backend/wasm/{monomorph,index,module-emitter}.js`, `backend/js/index.js` on `97e7c843` |
| Hidden `_type`, cross-unit & `info`-threading seams | `operandKind` (`src/typechecker/operand-text.js`, `37` call sites across 5 checker files), `orderPackageInits`/`orderVarSpecsForTyping` (`src/typechecker/init-order.js`, called from checker + JS + WASM `globals.js`), `_markStructCopy` (`assignability.js` copies `operand` → `inner`), `_resolveBuiltinArgTypes` (`expressions.js` `_fwdArgs`), `src/lower/index.js` (`lowerFunction`, `lower`, `prepareLoweredPrograms`), `src/lower/functions.js` (`markDeferOwnersForDecl`, `hasDirectRecover`, `rewriteBuiltinCall` `call._type`), `src/lower/boxing.js` (`scanAddressedNames` called from `src/backend/js/templ.js`), `src/lower/captures.js` (`collectDeclaredNames`, `analyzeCaptures`, `loopVarsCapturedInLoop`), `src/lower/escape.js` (`paramEscapes` → `collectDeclaredNames`), `src/lower/ownership.js` (`nodeMutatesVar`, `collectMutatedVars`, `fnMutates`, `closureMutates`, `OwnershipContext`, `collectReferencedNames`, `closureRefers`, `markSliceOwnership`), `src/lower/fmt-formatters.js` (`importedPrograms` → `collectProgramTypes`, `markCall`), `src/lower/json-codecs.js` (`collectDepGenericDecodeSites` → `siteDecodesAny` reading `u.info` on imported units), `src/lower/reachability.js` (`StdlibReach`/`BuildReach` walking both stdlib decls via `infoOf` and user units via `unit.info`), `src/backend/shared/elided-address.js` (`elidedAddressOf` called from JS `expressions.js` and WASM `emit-exprs.js`), and unmigrated backend reads on lowering synthetic nodes (requiring temporary dual-write until `01-prep/03` Task 9) | Direct read + grep of callers across `src/` and `test/unit/compiler/` on `97e7c843` |

---

## Approach

### 1. Architecture & Design Decisions
- **Generic `Info` remapping (`src/typechecker/info.js`):** `cloneWithRemap(seen)`, `mergeFrom(other, seen)`, `copyNode(from, to)`, and `remapInPlace(seen)` enumerate `Object.entries(this)` for `v instanceof Map`, so every family map added in `01-prep/04`–`08` participates automatically without mutating cached `PackageCache` instances.
- **Dual-write until `01-prep/03` Task 9:** Because `src/backend/js/` and `src/backend/wasm/` still read `node._type` until `01-prep/03` Tasks 1–8, EVERY `_type` write and synthetic `{ ..., _type: t }` node in `src/typechecker/` (Task 5) AND `src/lower/`, `src/backend/shared/`, and `src/link/wasm.js` (Tasks 9–11) dual-writes `info?.setType(node, t)` alongside temporary `node._type = t` / `_type: t`. `01-prep/03` Task 9 drops all temporary dual-writes and fallbacks once backend reads are migrated.
- **Non-mutating `CodeGen._typeInfo` adapter (Tasks 4 & 8):** `CodeGen` builds a tiny duck-typed adapter `this._typeInfo = { typeOf: (n) => this._typeOf(n), setType: (n, t) => this._setLocalType(n, t) }` and passes it into every `src/lower/`, `init-order.js`, and `elidedAddressOf` call from JS codegen (`index.js`, `expressions.js`, `statements.js`, `templ.js`). Reads automatically walk `_localTypes` → `_derivedFrom` → `this.info` (covering `_patched` nodes from `_renameReservedIdents` and `_derive` copies), and writes from `expandPromotedLhs`/`elidedAddressOf` land in `this._localTypes` so cached `PackageCache` `unit.info` is never mutated.
- **Distinct `parsedInfo` vs remapped `info` for `keepSideTables` (Task 2):** When `keepSideTables` clones `parsedPrograms` / `ast` into `rootPrograms` / `lowerAst`, the originals keep `parsedInfo = checker.info` while the clones receive `loweredInfo = parsedInfo.cloneWithRemap(seen)`. `sideTables` entries carry both `parsedInfo` and `info` (`loweredInfo`), and `test/unit/side-tables-json.js` uses `entry.parsedInfo ?? entry.info` for `parsedPrograms` and `entry.info` for `loweredPrograms`.
- **Exact signature tables for param threading (Tasks 5, 7, 8):** Pin every old → new signature and caller so trailing optional `info = null` (or `infoOf = null` for multi-package `reachability.js` / `gen-types.js`) never shifts existing optional parameters.
- **Before/after snippets for synthetic-node dual-writing (Tasks 9–11):** Lift inline `{ kind: "...", _type: t }` object literals into `const n = { kind: "...", _type: t }; info?.setType(n, t);` (keeping temporary `_type: t` for unmigrated backends; `01-prep/03` Task 9 removes the `_type:` key).

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `PackageCache` cached `Info` instances are never mutated by cloning, linking, or JS emission.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- Chained `_derive`/`_patched` copies in `CodeGen`: `this._infoNode(node)` follows `this._derivedFrom` transitively with a cycle/depth guard (`≤ 16`), and `_renameDefineNode` routes through `this._patched(l, { name })` so renamed `DefineStmt` LHS `Ident`s stay linked to their checked originals.
- Lazy stdlib checking (`installLazyBodies` in `src/link/stdlib.js`): stdlib `pkg.checker.info` stays mutable so `decl._ensure()` remaps the cloned `decl` via `checker.info.remapInPlace(seen)`, checks the body into `checker.info`, runs `lowerStdlibRefs(checked, checker.info)`, and passes `checker` to `prepareLoweredPrograms`.
- WASM monomorphisation (`src/backend/wasm/monomorph.js`): `monoChecker.checkAll(progs)` populates a fresh `monoChecker.info`, so `monomorphise` seeds `monoChecker.info` beforehand with every `_forwarder` node's type (both cloned `_forwarder`s collected during `cloneAst` and uncloned `_forwarder`s from input `info.types`), and `compileWasmModule` returns `resolvedInfo = resolvedChecker === checker ? info : resolvedChecker.info`.
- Cross-package generator walks (`src/lower/fmt-formatters.js` `importedPrograms` and `src/lower/json-codecs.js` `collectDepGenericDecodeSites`): look up imported AST nodes in their owning `unit.info` (via `infoOf` / `site.info`) rather than the importing package's `checker.info`.
- Self-merge guard in `Info.mergeFrom`: snapshot `[...otherMap]` if `other === this` so `Map` iteration never loops infinitely.

---

## Implementation Tasks

### `Info` Core & Clone/Link Remapping Seams

- [x] Task 1: Implement `Info` core class, doc-comment mapping table, `_type` accessors (`typeOf`/`setType`), and generic non-mutating remapping helpers
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Hold `this.types = new Map()` and enumerate every `Map` field generically via `Object.entries(this)` for `v instanceof Map` so family maps added in `01-prep/04`–`08` participate automatically.
    - Exact methods:
      - `typeOf(node)`: returns `node ? this.types.get(node) : undefined`.
      - `setType(node, t)`: no-op if `!node`; sets `this.types.set(node, t)`.
      - `cloneWithRemap(seen)`: allocates fresh `Info`, copies every `Map` field remapping keys via `seen?.get(k) ?? k` without mutating `this`.
      - `mergeFrom(other, seen = null)`: no-op if `!other`; copies every `Map` field from `other` into `this`, remapping keys via `seen?.get(k) ?? k` when `seen` is provided, without mutating `other` (snapshot `[...src]` when `other === this` so `Map` iteration cannot infinite-loop).
      - `copyNode(from, to)`: no-op if `!from || !to || from === to`; for every `Map` field, if `map.has(from)` sets `map.set(to, map.get(from))` (used by `identFromSelector` in `src/link/wasm.js`).
      - `remapInPlace(seen)`: no-op if `!seen`; for every `Map` field and `[orig, copy]` in `seen`, if `orig !== copy && map.has(orig)` sets `map.set(copy, map.get(orig))` in `O(|seen|)` (used by lazy `installLazyBodies` in `src/link/stdlib.js`).
    - Include the full `72` downstream annotation + `12` structural rewrite mapping table in the top-of-file JSDoc comment matching Go `internal/checker/info.go`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip `typeOf`/`setType`, `cloneWithRemap` non-mutation, `mergeFrom` collision/non-mutation/self-merge guard, `copyNode`, and `remapInPlace`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [x] Task 2: Wire `keepSideTables` clone remapping in `src/compiler.js` / `src/backend/wasm/{index,module-emitter}.js` and `Info` lookup in `test/unit/side-tables-json.js`
  - Files: `src/compiler.js`, `src/backend/wasm/index.js`, `src/backend/wasm/module-emitter.js`, `test/unit/side-tables-json.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - In `src/compiler.js` (`compileOwnUnit` & `collectSideTables`): when `keepSideTables` is true, pass `seen = new Map()` into `cloneAst(parsedPrograms, {}, seen)`, build `loweredInfo = checker.info.cloneWithRemap(seen)` (without mutating `checker.info`), keep `parsedInfo = checker.info` on the unit, attach `info: loweredInfo` onto `link` and `unit` (so `rootPrograms` and `unit.info` share node identity), and emit `{ ..., parsedPrograms, loweredPrograms, info: unit.info, parsedInfo: unit.parsedInfo ?? unit.info, lowerResult: unit.lowerResult }` in `collectSideTables`.
    - In `src/compiler.js` (`compileWasm`): when `keepSideTables` is true, pass `seen = new Map()` into `cloneAst(ast, {}, seen)`, build `loweredInfo = checker.info.cloneWithRemap(seen)`, pass `info: loweredInfo` into `compileWasmModule([lowerAst], checker, ...)`, and attach `parsedInfo: checker.info` alongside `info: res.info` in `out.sideTables[0]`.
    - In `src/backend/wasm/module-emitter.js`: set `this.info = options.info ?? checker?.info ?? null` in `ModuleEmitter` constructor.
    - In `src/backend/wasm/index.js` (`compileWasmModule`): compute `const resolvedInfo = resolvedChecker === checker ? info : resolvedChecker.info`, pass `info: resolvedInfo` into `new ModuleEmitter(...)`, and return `info: resolvedInfo` (instead of stale pre-monomorph `info`).
    - In `test/unit/side-tables-json.js`: pass `info` into `walkProgram(program, out, info)` / `nodePayload(node, info)`, reading `info?.typeOf(node) ?? node._type` (fallback dropped in `01-prep/03` Task 9); `serializeSideTables` passes `entry?.parsedInfo ?? entry?.info` for `parsedPrograms` and `entry?.info` for `loweredPrograms`.
  - Test: `test/unit/compiler/side-tables-json.test.js` verifies `keepSideTables` returns distinct `parsedInfo` aligned with `parsedPrograms` and remapped `info` aligned with `loweredPrograms` (for both `compileFiles` and `compileWasm`, including generic WASM modules); `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: snapshot test, `node test/unit/run.js compiler/side-tables-json.test.js`, and `npm run check` pass
- [x] Task 3: Wire `Info` remapping, merging, and selector-copy seams across `src/link/wasm.js` and `src/link/stdlib.js`
  - Files: `src/link/wasm.js`, `src/link/stdlib.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - In `src/link/stdlib.js`:
      - In `buildStdlibPackage`: add `info: checker.info` to `pkg.unit` (missing today; required so `linkWasmUnits` can merge stdlib `Info`), pass `checker.info` to `lowerStdlibRefs(programs, checker.info)`, and pass `checker` to `prepareLoweredPrograms(..., { strict: true, checker })`.
      - In `installLazyBodies` (`decl._ensure`): thread `seen = new Map()` into `checked = cloneAst(decl, {}, seen)`, call `checker.info.remapInPlace(seen)` before `checker.checkBody(checked, decl)`, pass `checker.info` to `lowerStdlibRefs(checked, checker.info)`, and pass `checker` to `prepareLoweredPrograms([{ decls: [checked] }], { strict: true, context: programs, checker })`. Keep `pkg.checker.info` mutable when `freezeStdlibPackage(pkg)` runs.
    - In `src/link/wasm.js`:
      - Update `copyLinkPrograms(programs, reached, isStdlib, preDropped = null, seen = null)` to thread `seen` into `cloneAst(p, {}, seen)` and `cloneAst({ ...p, decls }, {}, seen)` when `seen` is given.
      - Update `identFromSelector(sel, name, info = null)` to call `info?.copyNode(sel, id)`, and thread trailing optional `info = null` through both `dequalifyBundledRefs(node, bundled, info = null)` and `lowerStdlibRefs(node, info = null)` (`lowerRefs(node, info)`).
      - In `linkWasmUnits`: allocate `const mergedInfo = new Info()` BEFORE `copyLinkPrograms` / `lowerStdlibRefs` / `dequalifyBundledRefs` / `pruneStdlibPrograms`; for each unit `u` in unit order, pass a per-unit `seen = new Map()` into `copyLinkPrograms` and call `mergedInfo.mergeFrom(u.info, seen)`; pass `mergedInfo` to `lowerStdlibRefs(programs, mergedInfo)` and `dequalifyBundledRefs(programs, bundledPackages, mergedInfo)`; assign `checker.info = mergedInfo` on the synthetic linked `TypeChecker` (passed into `compileWasmModule` as `info: checker.info`).
  - Test: `test/unit/compiler/side-tables-json.test.js` tests `copyLinkPrograms` + `mergeFrom` across multi-unit WASM linking and `identFromSelector` preserving `Info` entries across `dequalifyBundledRefs` and `lowerStdlibRefs`; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: snapshot test, `node test/unit/run.js compiler/side-tables-json.test.js`, and `npm run check` pass
- [x] Task 4: Wire `Info` derivation & non-mutating adapter in `src/backend/js/index.js` and `_forwarder` seeding in `src/backend/wasm/monomorph.js`
  - Files: `src/backend/js/index.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/index.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - In `src/backend/js/index.js`:
      - Record `this._derivedFrom.set(copy, node)` in `_patched(node, props)` whenever `copy` is allocated, and update `_renameDefineNode` to call `this._patched(l, { name })` instead of bare `{ ...l, name }` so renamed `DefineStmt` LHS `Ident`s retain derivation links.
      - Add `_infoNode(node)` walking `this._derivedFrom` transitively (depth guard `≤ 16`) to the root AST node, `this._localTypes = new WeakMap()`, `_typeOf(node)` (`this._localTypes.get(node) ?? this.info?.typeOf(this._infoNode(node)) ?? node?._type`), `_setLocalType(node, t)` (sets `this._localTypes.set(node, t)` and returns `node`), and `this._typeInfo = { typeOf: (n) => this._typeOf(n), setType: (n, t) => this._setLocalType(n, t) }` (non-mutating duck-typed `Info` adapter for all `src/lower/`, `init-order.js`, and `elidedAddressOf` calls from JS codegen).
    - In `src/backend/wasm/monomorph.js` and `src/backend/wasm/index.js`:
      - Update `monomorphise(progs, checker, info = checker?.info ?? null)` (called with `info` from `compileWasmModule` in `src/backend/wasm/index.js`).
      - Thread `info` and `forwarderTypes = new Map()` into private `cloneAst` / `cloneAstNode`: read `(info?.typeOf(node.expr) ?? node.expr?._type)?.kind === "typeParam"` for `_typeParamRecv`, and for `node._forwarder` capture `const fwdType = info?.typeOf(node) ?? node._type; if (fwdType) forwarderTypes.set(copy, fwdType);` (keeping temporary `copy._type = fwdType` until `01-prep/03` Task 8).
      - Before `monoChecker.checkAll(progs)`, seed `monoChecker.info` with every `[k, v]` in `info?.types ?? []` where `k?._forwarder` AND every `[copy, t]` in `forwarderTypes`, so `expressions.js` (`_forwarder` check) finds the signature in `monoChecker.info` for both cloned and uncloned forwarders.
  - Test: `test/unit/compiler/side-tables-json.test.js` tests `_patched` / `_renameDefineNode` `_derivedFrom` chain lookup, `_localTypes` override, and `_typeInfo` leaving `unit.info` unmutated; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: snapshot test, `node test/unit/run.js compiler/side-tables-json.test.js`, and `npm run check` pass

### Checker `_type` Dual-Write, Helper Seams & Checker Reads

- [x] Task 5: Dual-write `_type` into `this.info` in `src/typechecker/` and thread optional `info` into `operandKind` & `init-order.js`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/init-order.js`, `src/typechecker/operand-text.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Spec:
    - Dual-write rule: at all `13` checker `._type =` write sites (`assignability.js` 3, `constants.js` 1, `expressions.js` 8, `statements.js` 1) and `2` synthetic `_type:` object-literal sites (`assignability.js` 1, `expressions.js` 1), call `this.info.setType(node, t)` alongside temporary `node._type = t` / `_type: t` (dropped in `01-prep/03` Task 9).
    - Tricky exceptions:
      - `src/typechecker/assignability.js` (`_markStructCopy`): capture `origType` BEFORE `Object.assign(operand, ...)`, then dual-write BOTH `this.info.setType(inner, origType)` (keeping `inner._type = origType`) and `this.info.setType(operand, target)` (keeping `operand._type = target`).
      - `src/typechecker/expressions.js` (`_resolveBuiltinArgTypes` → `expr._fwdArgs`): create each synthetic `Ident`, keep temporary `_type: t`, and call `this.info.setType(ident, t)`.
    - Exact old → new signature table:
      - `operandKind(node, typeName, isUntypedConst, typeKind = "")` → `operandKind(node, typeName, isUntypedConst, typeKind = "", info = null)` in `src/typechecker/operand-text.js` (reads `info?.typeOf(node) ?? node?._type`); add `TypeChecker.prototype._operandKind(node, typeName, isUntypedConst, typeKind = "")` forwarding `this.info` and update all `37` checker call sites (`assignability.js` 13, `expressions.js` 14, `index.js` 1, `resolve.js` 2, `statements.js` 7) to `this._operandKind(...)`.
      - `orderPackageInits(programs)` → `orderPackageInits(programs, info = null)` and `orderVarSpecsForTyping(programs)` → `orderVarSpecsForTyping(programs, info = null)` in `src/typechecker/init-order.js` (thread `info` into `litHasExprKeys` and `walkRefs`, reading `info?.typeOf(n) ?? n?._type`; pass `this.info` at all `3` call sites in `src/typechecker/index.js`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero bare `operandKind(` calls remain in `src/typechecker/{assignability,expressions,index,resolve,statements}.js`
  - Done when: all `15` write/synthetic sites dual-write to `this.info`, `operandKind` & `init-order.js` thread `info`, and snapshot + `npm run check` pass
- [x] Task 6: Migrate all `66` checker-internal `_type` reads (`61` lines) across `src/typechecker/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Spec:
    - Rule: replace every AST `node._type` read across these `6` files (`assignability.js` 9, `constants.js` 9, `expressions.js` 19, `index.js` 1, `resolve.js` 4, `statements.js` 24) with `this.info.typeOf(node)`. Leave temporary `node._type = ...` and `_type: ...` dual-writes untouched until `01-prep/03` Task 9.
    - Before/after example: `if (expr._type?.kind === "int")` → `if (this.info.typeOf(expr)?.kind === "int")`.
    - Count check: `grep -rn '\._type\b' src/typechecker/{assignability,constants,expressions,index,resolve,statements}.js | grep -vE '_type =[^=]'` drops from `61` lines (`66` occurrences) → `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: count check is `0` and snapshot + `npm run check` pass

### Cross-Layer `info` Parameter Threading (Exact Signature Tables)

- [x] Task 7: Thread optional `info` / `infoOf` through `src/lower/` entry points and `src/compiler.js` / `src/link/stdlib.js` callers (scaffolding only)
  - Files: `src/lower/index.js`, `src/lower/assign-order.js`, `src/lower/bounds.js`, `src/lower/boxing.js`, `src/lower/captures.js`, `src/lower/escape.js`, `src/lower/escapes.js`, `src/lower/functions.js`, `src/lower/gen-types.js`, `src/lower/globals.js`, `src/lower/ownership.js`, `src/lower/range.js`, `src/lower/reachability.js`, `src/compiler.js`, `src/link/stdlib.js`
  - Spec:
    - Pure mechanical param-threading pass — do NOT change any `._type` reads/writes in this task.
    - Exact old → new trailing optional `info = null` / `infoOf = null` signature table:
      - `src/lower/assign-order.js`: `expandPromotedLhs(lhs, copy = shallowCopy, info = null)`, `expandPromotedLhsSelectors(lhs, info = null)`, `lhsOperandBinds(lhs, rhs, opts, info = null)`
      - `src/lower/bounds.js`: `markRedundantNilChecks(program, nilSafeRecv, info = null)`, `markInBoundsIndexes(program, info = null)`
      - `src/lower/boxing.js`: `scanAddressTaken(node, boxedVars = new Set(), key = (ident) => ident.name, visit = null, info = null)`, `scanAddressedNames(node, into = new Set(), info = null)`, `boxedGlobalNames(decls, scope = decls, info = null)`
      - `src/lower/captures.js`: `collectDeclaredNames(node, names = new Set(), info = null)`, `analyzeCaptures(fnDecl, ctx = { iterStateCounter: 0 }, info = null)`, `loopVarsCapturedInLoop(stmt, info = null)` (forwards `info` to `range.js` and `ownership.js`)
      - `src/lower/escape.js`: `paramEscapes(body, paramName, info = null)` (forwards `info` to `collectDeclaredNames`)
      - `src/lower/escapes.js`: `leavesGo(site, external, isGoType, info = null)`
      - `src/lower/functions.js`: `markDeferOwnersForDecl(decl, ctx, info = null)`, `hasDirectRecover(body, info = null)`, `normalizeDefers(programOrPrograms, contextPrograms = null, info = null)`, `splitForwardedTuples(programOrPrograms, info = null)`, `lowerBuiltinValues(programOrPrograms, info = null)`
      - `src/lower/gen-types.js`: `collectProgramTypes(programs, checker, infoOf = null)`
      - `src/lower/globals.js`: `computeGlobalAnalysis(programs, _checker = null, info = _checker?.info ?? null)`, `lowerEmbeds(programs, info = null)`
      - `src/lower/ownership.js`: `takesElementAddress(node, info = null)`, `elementAddressTypes(node, out = new Set(), info = null)`, `nodeMutatesVar(node, name, addrOnly = false, info = null)`, `collectMutatedVars(node, mutated = new Set(), addrOnly = false, info = null)`, `fnMutates(body, name, addrOnly = false, cache = null, info = null)`, `closureMutates(body, name, cache = null, info = null)`, `new OwnershipContext(body, info = null)` (stores `this.info = info`, passes to `fnMutates`), `collectReferencedNames(node, scopes, refs = new Set(), types, info = null)`, `closureRefers(body, name, info = null)`, `markSliceOwnership(fnDecl, checker = null, info = checker?.info ?? null)`
      - `src/lower/range.js`: `isIteratorRangeFor(stmt, info = null)`, `getOrCreateIteratorFuncLit(stmt, ctx, info = null)`
      - `src/lower/reachability.js`: `new StdlibReach(stdlibPrograms, infoOf = null)` (`add(rootNodes, infoOf = this.infoOf)`), `reachableStdlibDecls(rootPrograms, stdlibPrograms, infoOf = null)`, `new BuildReach(stdlibPrograms, units, { entry, isTest = false, prune = true, roots = [], infoOf = null })` (where `infoOf` accepts either a `Map<Program, Info>` or a single `Info`, and `BuildReach` uses `item.unit.info` for user units and `infoOf` for stdlib programs).
      - `src/lower/index.js`: `lowerFunction(res, d, info = null)`, `lower(programOrPrograms, checker = null, info = checker?.info ?? null)`, `prepareLoweredPrograms(programs, { strict = false, context = null, checker = null, info = checker?.info ?? null } = {})` — forward `info` to every internal lowering call (`lowerBuiltinValues`, `splitForwardedTuples`, `normalizeDefers`, `lowerEmbeds`, `takesElementAddress`, `lowerFunction`, `markDeferOwnersForDecl`, `scanAddressTaken`, `OwnershipContext`, `analyzeCaptures`, `paramEscapes`, `computeGlobalAnalysis`, `markSliceOwnership`, `markInBoundsIndexes`, `markRedundantNilChecks`).
    - Callers updated in this task:
      - `src/compiler.js`: pass `info: loweredInfo` to `prepareLoweredPrograms` (`rootPrograms`), and pass `checker.info` (`parsedInfo`) to `boxedGlobalNames`, `takesElementAddress`, and `elementAddressTypes` (which walk uncloned `programs`).
      - `src/link/stdlib.js`: pass `checker.info` to `new StdlibReach(programs, checker.info)` in `buildStdlibPackage`; update `reachOfBuild(options, stdlibPrograms, { prune = true, infoOf = null } = {})` and build `infoOf` (`Map<Program, Info>` mapping each emitted stdlib `pkg.unit.programs` → `pkg.checker.info`) in `spliceStdlibJs`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: every listed signature accepts trailing optional `info`/`infoOf` without breaking existing default args, `compiler.js`/`stdlib.js` pass it, and snapshot + `npm run check` pass
- [x] Task 8: Thread optional `info` / `infoOf` from remaining `src/link/`, `src/backend/shared/`, and `src/backend/` callers (scaffolding only)
  - Files: `src/link/wasm.js`, `src/backend/shared/elided-address.js`, `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/templ.js`, `src/backend/wasm/index.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/globals.js`
  - Spec:
    - Pure mechanical param-threading pass — do NOT change any `._type` reads/writes in this task.
    - Exact caller & signature updates:
      - `src/backend/shared/elided-address.js`: `elidedAddressOf(lit, checker, copy = (node, props) => ({ ...node, ...props }), info = checker?.info ?? null)` (trailing optional `info` so JS passes its non-mutating `this._typeInfo` adapter and never mutates cached `PackageCache` `checker.info`).
      - `src/link/wasm.js`: in `linkWasmUnits`, build `preInfoOf = new Map()` mapping every `p` in `u.programs` → `u.info` across `units` (including `fmtHooks.hookProg` → `hookInfo` / `mergedInfo`) and pass `preInfoOf` into both pre-copy `reachableStdlibDecls` calls; pass `mergedInfo` into `pruneStdlibPrograms(programs, stdlibPrograms, preDropped, mergedInfo)` → `reachableStdlibDecls(..., mergedInfo)` and `buildWasmFmtHooks(..., mergedInfo)` → `makeFmtHookProgram(hooks, mergedInfo)`.
      - `src/backend/js/index.js`: pass `checker: this.checker, info: this.info` into `prepareLoweredPrograms` (line 621, runs pre-rename), and pass `this._typeInfo` into `orderPackageInits`, `elementAddressTypes`, `boxedGlobalNames`, `scanAddressTaken` (`_scanAddressTaken`), and `hasDirectRecover`.
      - `src/backend/js/expressions.js`: pass `this._typeInfo` into `nodeMutatesVar`, `fnMutates`, `closureMutates`, and `elidedAddressOf`.
      - `src/backend/js/statements.js`: pass `this._typeInfo` into `expandPromotedLhs`, `lhsOperandBinds`, and `loopVarsCapturedInLoop`.
      - `src/backend/js/templ.js`: pass `this._typeInfo` into `scanAddressedNames`.
      - `src/backend/wasm/index.js`: pass `resolvedInfo` into `lowerBuiltinValues`, `lower`, `lowerFunction`, `createClosureLifter(resolvedInfo)` (`isIteratorRangeFor` / `getOrCreateIteratorFuncLit`), and `_collectPackageGlobals`.
      - `src/backend/wasm/emit.js`: pass `this.mod.info` into `hasDirectRecover`.
      - `src/backend/wasm/emit-exprs.js`: pass `this.mod.info` into `elidedAddressOf(lit, this.mod.checker, undefined, this.mod.info)`.
      - `src/backend/wasm/emit-stmts.js`: pass `this.mod.info` into `expandPromotedLhsSelectors`, `lhsOperandBinds`, `loopVarsCapturedInLoop`, `isIteratorRangeFor`, and `getOrCreateIteratorFuncLit`.
      - `src/backend/wasm/globals.js`: update `_collectPackageGlobals(progs, mod, checker, info = mod?.info ?? checker?.info ?? null)` and pass `info` into `orderPackageInits(progs, info)`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all remaining link/shared/backend callers pass `info` / `infoOf` / `this._typeInfo` and snapshot + `npm run check` pass

### Lowering, Shared & Link `_type` Migration

- [x] Task 9: Migrate `_type` reads & dual-write synthetics in generators (`fmt-formatters`, `json-codecs`, `errors-as`, `gen-types`), `src/backend/shared/elided-address.js`, and `src/link/wasm.js`
  - Files: `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`, `src/lower/errors-as.js`, `src/lower/gen-types.js`, `src/backend/shared/elided-address.js`, `src/link/wasm.js`
  - Spec:
    - Rule: replace all `28` AST `._type` reads (`26` lines: `fmt-formatters.js` 15R/14L, `json-codecs.js` 5R, `errors-as.js` 2R, `gen-types.js` 2R, `elided-address.js` 2R, `link/wasm.js` 2R/1L) with `info?.typeOf(node)` / `checker.info.typeOf(node)`.
    - Cross-package `infoOf` seams:
      - `src/lower/gen-types.js` (`collectProgramTypes(programs, checker, infoOf = null)`): resolve `const info = infoOf?.get(p) ?? checker?.info;` per program `p`.
      - `src/lower/fmt-formatters.js`: have `importedPrograms` also build `depInfoOf` (`Map<Program, Info>` mapping each imported unit's programs → `unit.info`) and pass `depInfoOf` to `collectProgramTypes(this.depPrograms, this.checker, this.depInfoOf)`. Thread `checker.info` into internal helpers (`findTestingCalls`, `usesFmtNamespace`, `unwrapInterfaceConversions`, `hasJsonTargetNotPointer`, `operandTypes`, `markCall`).
      - `src/lower/json-codecs.js`: in `collectDepGenericDecodeSites`, store `{ node, fn, decl, info: u.info }` per site so `siteDecodesAny(site, args, checker)` reads `(site.info ?? checker.info)?.typeOf(arg)`.
    - Dual-write writes/synthetics (keep temporary `node._type` / `_type:` until `01-prep/03` Task 9 drops them after backend reads migrate):
      - `src/lower/fmt-formatters.js` (`markCall`): dual-write `info?.setType(call.func, newType)` alongside temporary `call.func._type = newType`.
      - `src/backend/shared/elided-address.js` (`elidedAddressOf`): read `const litType = info?.typeOf(lit)`, build `operand = copy(lit, { _type: ptr.base })` + `info?.setType(operand, ptr.base)`, and `addr = { kind: "UnaryExpr", op: "&", operand, _type: litType, _line: lit._line, _col: lit._col }; info?.setType(addr, litType); return addr;`.
      - `src/link/wasm.js` (`makeFmtHookProgram(hooks, info = null)`): register both synthetic `Ident` and `CallExpr` via `info?.setType(node, t)` alongside temporary `_type: t`.
    - Count check: `grep -rn '\._type\b' src/lower/{fmt-formatters,json-codecs,errors-as,gen-types}.js src/backend/shared/elided-address.js src/link/wasm.js | grep -vE '_type =[^=]'` drops from `26` read lines (`28` occurrences) → `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: read count check is `0` across these `6` files, all writes/synthetics dual-write into `Info`, and snapshot + `npm run check` pass
- [x] Task 10: Migrate `_type` reads & dual-write synthetics in the `7` leaf lowering modules
  - Files: `src/lower/assign-order.js`, `src/lower/bounds.js`, `src/lower/boxing.js`, `src/lower/escapes.js`, `src/lower/globals.js`, `src/lower/range.js`, `src/lower/reachability.js`
  - Spec:
    - Rule: replace all `22` AST `._type` reads (`21` lines: `bounds.js` 5R, `assign-order.js` 3R, `boxing.js` 3R, `escapes.js` 3R, `globals.js` 3R/2L, `reachability.js` 3R, `range.js` 2R) with `info?.typeOf(node)`.
    - `src/lower/reachability.js`: in `StdlibReach`, map each stdlib decl `d` → its owning program `p` in `indexStdlib` so `_reach(d)` passes `infoFor(this.infoOf, declProg)` into `collectTopRefs`; in `BuildReach`, pass `item.unit.info` into `refsOf(item.node, info)` and `_noteHandOvers(refs, info)` → `leavesGo(site, this.external, isGoType, info)`; in `refsOf(node, info)`, avoid reusing a cached `info = null` entry when a non-null `info` is later supplied.
    - Dual-write synthetic nodes (`4` sites: `assign-order.js` `promotedSelectorBase` 1, `globals.js` `lowerEmbeds` 1, `range.js` `buildYieldParamsAndAssignments` + `getOrCreateIteratorFuncLit` 2) alongside temporary `_type: t` (dropped in `01-prep/03` Task 9):
      - Before: `return { kind: "Ident", name, _type: t };`
      - After: `const n = { kind: "Ident", name, _type: t }; info?.setType(n, t); return n;`
    - Count check: `grep -rn '\._type\b' src/lower/{assign-order,bounds,boxing,escapes,globals,range,reachability}.js | grep -v ':[0-9]*:\s*//' | grep -v ':[0-9]*:\s*\*'` drops from `21` read lines (`22` occurrences) → `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: read count check is `0` across these `7` files, all `4` synthetics dual-write into `Info`, and snapshot + `npm run check` pass
- [x] Task 11: Migrate `_type` reads (`35` occurrences / `32` lines) and dual-write synthetic nodes (`1` write + `19` synthetics) in `src/lower/functions.js`
  - Files: `src/lower/functions.js`
  - Spec:
    - Replace all `35` AST `._type` reads (`32` lines) with `info?.typeOf(node)` (including `isRecoverCall` via `hasDirectRecover`, `markDeferOwners`, `normalizeDefers`, `splitForwardedTuples`, and `lowerBuiltinValues`).
    - In `rewriteBuiltinCall`, dual-write `const t = info?.typeOf(node); call._type = t; info?.setType(call, t);` (keeping temporary `call._type = t` until `01-prep/03` Task 9).
    - Dual-write all `19` synthetic `{ ..., _type: t }` object literals (keeping temporary `_type: t` until `01-prep/03` Task 9):
      - Before: `const call = { kind: "CallExpr", func: fn, args, _type: retType };`
      - After: `const call = { kind: "CallExpr", func: fn, args, _type: retType }; info?.setType(call, retType);`
      - Note lines that currently both read and synthesize (`_type: recv._type`, `_type: call.func._type`, `_type: recv._type.base`): hoist the read into `const t = info?.typeOf(...)` first so zero `._type` reads remain on those lines.
    - Count check: `grep -n '\._type\b' src/lower/functions.js | grep -vE '_type =[^=]'` drops from `31` read-only lines (`32` total read lines / `35` occurrences, counting `call._type = node._type`) → `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: read count check is `0` in `src/lower/functions.js`, all `20` writes/synthetics dual-write into `Info`, and snapshot + `npm run check` pass
- [x] Task 12: Migrate `_type` reads (`17` occurrences / `15` lines) in `src/lower/ownership.js` and update direct lowering/link unit tests
  - Files: `src/lower/ownership.js`, `test/unit/compiler/lower.test.js`, `test/unit/compiler/assign-order.test.js`, `test/unit/compiler/embed-lower.test.js`, `test/unit/compiler/link.test.js`
  - Spec:
    - Replace all `17` AST `._type` reads (`15` lines) in `src/lower/ownership.js` with `info?.typeOf(node)` (threading `info` through `takesElementAddress`, `elementAddressTypes`, `nodeWritesVar`, `implicitAddrRoot`, `nodeMutatesVar`, `collectMutatedVars`, `fnMutates`, `collectClosureMutatedVars`, `closureMutates`, `OwnershipContext`, `collectReferencedNames`, `closureRefers`, `declTypeAt`, `recordDefineDecls`, `recordForInitDecls`, `collectBodyDecls`, `scanCompositeUses`, `scanUses`, and `markSliceOwnership`).
    - Update direct unit-test callers in `test/unit/compiler/lower.test.js`, `assign-order.test.js`, `embed-lower.test.js`, and `link.test.js` to pass `checker.info` (or a test `Info` instance for synthetic AST fixtures such as `link.test.js` `dequalifyBundledRefs`/`lowerStdlibRefs`/`reachableStdlibDecls` and `lower.test.js` `normalizeDefers`/`splitForwardedTuples`/`analyzeCaptures`/`scanAddressTaken`/`paramEscapes`/`getOrCreateIteratorFuncLit`, and assert `checker.info.typeOf(spec._embedData)` in `embed-lower.test.js`).
    - Count check: `grep -rn '\._type\b' src/lower/ src/backend/shared/ src/link/ | grep -vE '_type =[^=]' | grep -v ':[0-9]*:\s*//' | grep -v ':[0-9]*:\s*\*'` drops from `93` → `0`.
  - Test: `node test/unit/run.js compiler/lower.test.js compiler/assign-order.test.js compiler/embed-lower.test.js compiler/link.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: read count check is `0` across `src/lower/`, `src/backend/shared/`, and `src/link/`, and snapshot + `npm run check` pass
