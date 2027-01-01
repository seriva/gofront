# JS Side Tables — Part 3B: Resolution, Call & Forwarding Annotations — Design Plan

**Version:** v3.0.0  
**Status:** Completed (2027-01-01)  
**Base branch:** main  
**Related:** Follows [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md) (Part 3A: Families 1–3). Second of three sequential annotation plans sized at ≤6–7 symbols per task: this plan migrates Families 4–6 (`23` downstream checker annotations: decl/import resolution `7` incl. `_recvDecl`, scope/ident resolution `6`, call/method/builtin `5`, forwarding/native/defer `5`); [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) migrates Families 7–8 (`25` annotations) and `13` internal maps. Prerequisite for [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md), [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md), [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Move Families 4–6 of the downstream-read checker AST annotations (`23` names: `7` decl/import resolution including `_recvDecl`, `6` scope/ident resolution, `5` call/method/builtin, `5` forwarding/native/defer) into `src/typechecker/info.js` (`Info`) using **Add → Dual-write → Migrate by layer → Drop** with non-mutating `CodeGen` / `monomorph` side-table overrides, exact `info` threading into standalone helpers and unit tests, and byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Zero AST reads, writes, deletes, synthetic object-literal keys, `CONSUMED_REF_TAGS` / `KEPT_CLONE_KEYS` entries, or `declKey` strings remain for all `23` Family 4–6 names across `src/` (excluding `src/typechecker/info.js`, comments, `TypeChecker` instance `this._importBound`, and `FuncType` type-object `_decl`), verified by the Task 10 repo-wide grep check (`258 → 0`).
- Direct unit tests in `test/unit/compiler/link.test.js` (`_stdName`) and `test/unit/compiler/lower.test.js` (`boxKey`, `hasDefer`, `_builtinName`) read/populate `Info` instead of AST properties and pass.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Families 4–6 (`23` AST annotation names, incl. `_recvDecl` written by the same `_bindSignature` mechanism as `_decl`) → `src/typechecker/info.js` (`Info`) + non-mutating `CodeGen` / `monomorph` overlays + exact readers/writers/tests across `src/` and `test/unit/compiler/{link,lower}.test.js` | `_decl`, `_decls`, `_recvDecl`, `_resolvedName`, `_stdName`, `_importedVar`, `_importBound`, `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, `_shadowsGlobal`, `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, `_derefRecv`, `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, `_hasDefer` | |
| **Excluded: runtime / platform** | `TypeChecker` instance fields and `FuncType` / method type-object properties sharing a name with Family 4A annotations | `this._importBound` (`WeakSet` in `typechecker/{index,resolve}.js`), `funcType._decl` / `prev._decl` (`typechecker/index.js`), `m._decl` (`backend/js/{expressions,type-info}.js`) | Not AST annotations |
| **Excluded: deferred** | Families 1–3 (`24` names) | [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md) | Completed in Part 3A (`01-prep/04`) |
| **Excluded: deferred** | Families 7–8 (`25` names) and `13` checker-internal maps | [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) | Split into Part 3C (`01-prep/06`) |
| **Excluded: deferred** | All `12` structural AST mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/07`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `97e7c843` (2026-12-28; re-audited after `01-prep/01` PR #487 merged at `754583fb`). All counts below exclude comment lines, `this._importBound` (`7` refs), and `FuncType` type-object `_decl` (`8` refs).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Family 4A: decl/import resolution (`7` names, incl. `_recvDecl`) | `63` AST occurrences in `src/` (`17`W + `2` `declKey` strings + `30`R + `7`S + `2`D + `1` `CONSUMED_REF_TAGS` string; `4` extra writes/reads are `spec._decls` 2 lines + `node[declKey]`): `typechecker/` (`expressions.js` 4W+1R, `index.js` 3W+2 `declKey` strings `"_recvDecl"`/`"_decl"`, `resolve.js` 6W, `statements.js` 4W; `types.js` has `0` code refs, comment only), `lower/` (`boxing.js` 2R in `boxKey` & `ptrRecvTarget`, `functions.js` 1R in `isBuiltinPackageFunc`, `reachability.js` 2R in `noteRef`), `backend/js/` (`expressions.js` 13R — excl. `m._decl` on `FuncType`, `index.js` 11R+7S `_decl:` incl. `decl._recvDecl` 2R, `src/backend/js/stdlib/index.js` 1R; `type-info.js` has `0` AST refs, only `m._decl` on `FuncType`), `link/wasm.js` (4R+2D+1 `"_stdName"` in `CONSUMED_REF_TAGS`). Direct tests: `test/unit/compiler/link.test.js` (3S+1 string check on `_stdName`), `test/unit/compiler/lower.test.js` (`boxKey` + `_scanAddressTaken`). | Comment- & type-object-filtered Node probe across `src/` and `test/` on `97e7c843` |
| Family 4B: scope/ident resolution (`6` names) | `29` AST occurrences (`10`W + `18`R + `1` `KEPT_CLONE_KEYS` string) across `9` files: `typechecker/` (`expressions.js` 5W, `resolve.js` 5W), `lower/` (`assign-order.js` 1R), `backend/js/` (`expressions.js` 2R, `index.js` 5R, `statements.js` 1R), `backend/wasm/` (`emit.js` 1R, `emit-stmts.js` 3R, `monomorph.js` 5R + `"_namesTypeParam"` in `KEPT_CLONE_KEYS`) | Node classifier probe across `src/` on `97e7c843` |
| Family 5: call/method/builtin (`5` names) | `112` AST occurrences in `src/` (`7`W + `104`R + `1` `KEPT_CLONE_KEYS` string) across `19` files + `3`R in `test/unit/compiler/lower.test.js`: `typechecker/` (`expressions.js` 7W+4R, `index.js` 1R, `statements.js` 2R, `termination.js` 1R), `lower/` (`assign-order.js` 6R, `functions.js` 13R, `json-codecs.js` 2R in `buildsValue`, `ownership.js` 10R), `backend/js/` (`expressions.js` 26R incl. exported standalone `derefsReceiverFirst`, `index.js` 4R, `statements.js` 6R incl. standalone `isStableIndex`/`isLenCap`, `type-info.js` 6R), `backend/wasm/` (`emit-builtins.js` 3R, `emit-exprs.js` 4R, `emit-stmts.js` 2R, `index.js` 4R, `method-expr.js` 4R, `monomorph.js` 2R + `"_isMethodExpr"` in `KEPT_CLONE_KEYS`, `prescan.js` 4R) | Node classifier probe across `src/` and `test/` on `97e7c843` |
| Family 6: forwarding/native/defer (`5` names) | `54` AST occurrences in `src/` (`9`W + `40`R + `5`S) across `12` files: `typechecker/` (`expressions.js` 5W+7R, `index.js` 1W, `statements.js` 1W), `lower/` (`fmt-formatters.js` 5R, `functions.js` 6R+2W [`_multiForward = false`, `_fwdIface = undefined`]+2S [`_multiForward:`, `_hasDefer:`], `gen-types.js` 1R), `backend/js/` (`expressions.js` 8R+1S `_multiForward: false`, `index.js` 1R), `backend/wasm/` (`emit-builtins.js` 6R+2S `_multiForward: false`, `method-expr.js` 1R, `natives.js` 4R, `variadic.js` 1R) | Node classifier probe across `src/` on `97e7c843` |
| Cross-layer, spread & non-mutation seams | (1) `src/typechecker/index.js:2673,2723` writes `decl._recvDecl = id` via `node[declKey]` — sibling of `_decl` omitted from earlier plans; must migrate here so `GOFRONT_FREEZE_AST=check` (`01-prep/08`) never fails on `MethodDecl`; (2) `CodeGen._typeInfo` (`src/backend/js/index.js`) is passed into `src/lower/` (`boxing.js`, `assign-order.js`, `functions.js`, `ownership.js`) and must expose `declOf`, `isImportedVar`, `isNamespace`, `isMethodExpr`, `isMethodValue`, and `builtinNameOf`; (3) `CodeGen` non-mutating `WeakMap` overlays: `_localDecls` (for `_varSpecAsDefine` synthetic `Ident`s + `{ declId }` boxing refs) and `_localMultiForward` (for `_genForwardedBuiltin` derived `CallExpr` with `multiForward = false`, plus `this._derive(o, ...)` on `_fwdArgs` elements); (4) `src/link/wasm.js` `identFromSelector` calls `info?.copyNode(sel, id)`, so it must clear `info?.setStdName(id, null)` afterwards; (5) `src/lower/functions.js` `normalizeDeferStmt` shallow spreads (`funcExpr = { ...call.func }`, `innerCall = { ...call }`) need `info?.copyNode(...)` so deferred calls keep `_builtinName`/`_isMethodValue`/`_derefRecv`/`_multiForward`/`_fwdArgs`; `hasDefer(body, owner = null, info = null)` needs tri-state `hasDeferOf` (`true`/`false`/`undefined`) and trailing `info`; (6) `src/backend/wasm/emit-builtins.js` `_splitForwardedArgs`/`_splitForwardedBuiltin` must clear `this.info?.setMultiForward(copy, false)` after `copyNode(call, copy)`, and `_spillForwardedResults` must call `if (mark) this.info?.copyNode(mark, id)`; (7) `src/backend/wasm/monomorph.js` `cloneAstNode` must copy `_namesTypeParam` and `_isMethodExpr` into `workingInfo` before pruning them from `KEPT_CLONE_KEYS`; (8) standalone helpers needing `info`: `boxKey` (`lower/boxing.js`), `hasDefer` (`lower/functions.js`), `buildsValue` (`lower/json-codecs.js`), `derefsReceiverFirst` (`backend/js/expressions.js`), `isStableIndex`/`isLenCap`/`hasCall`/`stmtHasCall`/`isReusableIndex` (`backend/js/statements.js`) | Direct read of `typechecker/index.js`, `link/wasm.js`, `lower/{boxing,functions,json-codecs,assign-order,ownership}.js`, `backend/js/{index,expressions,statements}.js`, `backend/wasm/{emit-builtins,monomorph,emit,index,prescan,natives,method-expr,variadic}.js`, and `test/unit/compiler/{link,lower}.test.js` on `97e7c843` |

---

## Approach

### 1. Architecture & Design Decisions
- **Pinned `Info` API (`src/typechecker/info.js`, Task 1):** All `23` Family 4–6 annotations live in dedicated `Map` fields on `Info` (so generic `cloneWithRemap`, `mergeFrom`, `copyNode`, `remapInPlace`, `deleteNode`, and `moveNode` cover all of them automatically). Value setters delete on `v === null || v === undefined` (preserving `0` for numeric `decl`/`recvDecl` IDs); boolean flag getters return `Boolean(...)` and setters delete when `!v`; `hasDefers` (`hasDeferOf`/`setHasDefer`) preserves tri-state `true` / `false` / `undefined` (deletes on `v === null || v === undefined`, stores `Boolean(v)`) to match `hasDefer`'s `body._hasDefer != null` short-circuit.
- **≤6–7 symbols per task, Add → Dual-write → Migrate by layer → Drop (Tasks 1–10):** Task 1 adds all `23` `Map`s and accessors to `src/typechecker/info.js`; Tasks 2–9 migrate each family by layer (keeping JS and WASM separate for Family 5, and extending `CodeGen._typeInfo` in the lowering task that introduces each new `info` read so every commit passes snapshots with zero forward dependencies); Task 10 drops all temporary Family 4–6 AST dual-writes/clears/`CONSUMED_REF_TAGS`/`declKey` strings.
- **Non-mutating `CodeGen` boxing refs & local overlays:** Replace all `7` `{ _decl: ... }` synthetic boxing wrappers in `src/backend/js/index.js` with `{ declId: ... }` + `_localDecls = new WeakMap()` (for `_varSpecAsDefine`'s synthetic `Ident`s) behind `_declOf(ref)`, and add `_localMultiForward = new WeakMap()` + `_isMultiForward(node)` for `_genForwardedBuiltin`'s derived call so cached `PackageCache` `unit.info` is never mutated.
- **Spread preservation & consumed-tag clearing:**
  - `src/lower/functions.js` (`normalizeDeferStmt`): call `info?.copyNode(call.func, funcExpr)` and `info?.copyNode(call, innerCall)` (then `if (tempIdents.length > 0) info?.setMultiForward(innerCall, false)`), and dual-clear `_multiForward` (in `splitForwardsInStmt`) and `_fwdIface` (in `forwardTemps`) until Task 10.
  - `src/link/wasm.js` (`identFromSelector`): call `info?.setStdName(id, null)` immediately after `info?.copyNode(sel, id)` so the new `Ident` never inherits the consumed `_stdName`.
  - `src/backend/wasm/emit-builtins.js`: call `this.info?.setMultiForward(copy, false)` after `copyNode(call, copy)` in `_splitForwardedArgs` / `_splitForwardedBuiltin`, and `if (mark) this.info?.copyNode(mark, id)` in `_spillForwardedResults`.
  - `src/backend/wasm/monomorph.js` (`cloneAstNode`): copy `_namesTypeParam` (Task 4) and `_isMethodExpr` (Task 7) into `workingInfo` as each key is removed from `KEPT_CLONE_KEYS`.
- **Comment- and non-AST-safe grep count checks:** Every task ends with a deterministic grep count check excluding comments, `this._importBound`, and `FuncType` `_decl` so every count drops cleanly to `0`.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `PackageCache` cached `Info` instances are never mutated by `CodeGen` or `monomorphise`.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- `0`-valued binding IDs (`_decl`, `_recvDecl`): `setDecl`/`setRecvDecl` delete only on `v === null || v === undefined` (never `!v`).
- `spec._decls` re-checking (`src/typechecker/index.js` `_defineSpecName`): allocate a fresh array when `i === 0` (`let arr = i === 0 ? [] : (this.info.declsOf(spec) ?? []); arr[i] = id; this.info.setDecls(spec, arr);`) so repeated checks never alias a shared array.
- `this._importBound` (`src/typechecker/{index,resolve}.js`) and `funcType._decl`/`prev._decl`/`m._decl` (`src/typechecker/index.js`, `src/backend/js/{expressions,type-info}.js`): NOT AST annotations — never rewrite them.
- `test/unit/compiler/lower.test.js` (`_scanAddressTaken` test): currently uses `Object.create(CodeGen.prototype)` without running the constructor — update to initialize `CodeGen` with `checker` (or wire `gen.info` + `gen._typeInfo`) and pass `checker.info` to `boxKey(...)`.

---

## Implementation Tasks

- [x] Task 1: Add Family 4–6 `Map`s and camelCase accessors (`23` names) to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add the `23` `Map` fields and accessors (value getters return `node ? this.<map>.get(node) : undefined`, value setters delete on `v === null || v === undefined` preserving `0`; boolean flag getters return `Boolean(node && this.<map>.get(node))` and setters delete when `!v`; `hasDefers` preserves tri-state `true` / `false` / `undefined`):
      - Family 4A (`7`): `decls` (`declOf`/`setDecl`), `declLists` (`declsOf`/`setDecls`), `recvDecls` (`recvDeclOf`/`setRecvDecl`), `resolvedNames` (`resolvedNameOf`/`setResolvedName`), `stdNames` (`stdNameOf`/`setStdName`), `importedVars` (`isImportedVar`/`setImportedVar`), `importBounds` (`isImportBound`/`setImportBound`).
      - Family 4B (`6`): `boxedImports` (`isBoxedImport`/`setBoxedImport`), `boundLocals` (`isBoundLocal`/`setBoundLocal`), `namespaces` (`isNamespace`/`setNamespace`), `namesDeclTypes` (`namesDeclType`/`setNamesDeclType`), `namesTypeParams` (`namesTypeParam`/`setNamesTypeParam`), `shadowsGlobals` (`shadowsGlobal`/`setShadowsGlobal`).
      - Family 5 (`5`): `builtinNames` (`builtinNameOf`/`setBuiltinName`), `methodValues` (`isMethodValue`/`setMethodValue`), `methodExprs` (`isMethodExpr`/`setMethodExpr`), `methodExprRecvs` (`methodExprRecvOf`/`setMethodExprRecv`), `derefRecvs` (`isDerefRecv`/`setDerefRecv`).
      - Family 6 (`5`): `multiForwards` (`isMultiForward`/`setMultiForward`), `fwdArgs` (`fwdArgsOf`/`setFwdArgs`), `fwdIfaces` (`fwdIfaceOf`/`setFwdIface`), `natives` (`nativeOf`/`setNative`), `hasDefers` (`hasDeferOf`/`setHasDefer` — deletes on `v === null || v === undefined`, stores `Boolean(v)` so `false` is distinct from unset `undefined`).
    - Update the top-of-file JSDoc mapping table in `src/typechecker/info.js` to list `_recvDecl` → `recvDecls` alongside `_decl`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip value, boolean, and tri-state `hasDeferOf` (`true` / `false` / `undefined`) accessors across Families 4–6, `0` preservation (`setDecl(n, 0)`, `setRecvDecl(n, 0)`), `null`/`undefined`/`false` deletion, `cloneWithRemap`, and `mergeFrom`
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [x] Task 2: Family 4A (`7` decl/import names incl. `_recvDecl`) — dual-write in `src/typechecker/`, wire `CodeGen._typeInfo`/`boxKey`, and migrate checker + `src/lower/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/boxing.js`, `src/lower/functions.js`, `src/lower/reachability.js`, `src/backend/js/index.js`, `test/unit/compiler/lower.test.js`
  - Spec:
    - Dual-write all `17` checker AST writes into `this.info` alongside temporary AST writes (dropped in Task 10):
      - `src/typechecker/expressions.js` (`4`W + `1`R): dual-write `_importBound`, `_decl`, and `_importedVar` (2 sites; note L1022 `expr._boxedImport = expr._importedVar = true` keeps `_boxedImport` for Task 4); migrate `callee._stdName` read in `_markNativeCall` to `Boolean(this.info.stdNameOf(callee))`.
      - `src/typechecker/index.js` (`3`W): in `_bindSignature`, dual-write `if (declKey === "_recvDecl") this.info.setRecvDecl(node, id); else this.info.setDecl(node, id);`; in `_defineSpecName`, dual-write `let arr = i === 0 ? [] : (this.info.declsOf(spec) ?? []); arr[i] = id; this.info.setDecls(spec, arr);`. Leave `this._importBound` (`6` refs) and `funcType._decl`/`prev._decl` (`4` refs) untouched!
      - `src/typechecker/resolve.js` (`6`W): dual-write `_stdName` (`4`) and `_resolvedName` (`2`). Leave `this._importBound` (`1` ref) untouched!
      - `src/typechecker/statements.js` (`4`W): dual-write all `4` `_decl` writes.
    - Migrate `src/lower/` (`5` reads) and thread `info`:
      - `src/lower/boxing.js`: exact old → new signature `boxKey(ident)` → `boxKey(ident, info = null)` returning `info?.declOf(ident) ?? ident.name`; update `ptrRecvTarget(n, info)` to read `info?.isImportedVar(recv)` and call `boxKey(recv, info)`; update `scanAddressedNames(node, into = new Set(), info = null)` to pass `(id) => boxKey(id, info)` into `scanTemplAddressTaken` and `info` into `ptrRecvTarget`.
      - `src/lower/functions.js`: update `isBuiltinPackageFunc(node, info)` to read `!info?.stdNameOf(node)` (thread `info` from `lowerBuiltinValues` → `lowerBuiltinIn` → `rewriteBuiltin` → `rewriteBuiltinSelector`/`builtinCallee`).
      - `src/lower/reachability.js`: in `noteRef(node, acc, info)`, replace `if (node._stdName) names.add(node._stdName)` with `const stdName = info?.stdNameOf(node); if (stdName) names.add(stdName)`.
    - Wire `CodeGen` (`src/backend/js/index.js`) so `boxKey` and `src/lower/` work immediately with zero forward dependency on Task 3:
      - Add `this._localDecls = new WeakMap()` and `_declOf(ref)` (`if (!ref || typeof ref !== "object") return undefined; if ("declId" in ref) return ref.declId; return this._localDecls.get(ref) ?? this.info?.declOf(this._infoNode(ref));`).
      - Expose `declOf: (n) => this._declOf(n)` and `isImportedVar: (n) => this.info?.isImportedVar(this._infoNode(n)) ?? false` on `this._typeInfo`.
      - Update `_scanAddressTaken` to pass `const key = (n) => boxKey(n, this._typeInfo)` to `scanAddressTaken(node, into, key, ..., this._typeInfo)` and use `key(n)` / `key(recv)`.
    - Update `test/unit/compiler/lower.test.js` (`_scanAddressTaken` / `boxKey` test around L245-295): construct `CodeGen` with `checker` (or set `gen.info`/`gen._typeInfo`) and pass `checker.info` to `boxKey(...)`.
    - Count checks:
      - `grep -hvE '^\s*(//|\*)' src/lower/boxing.js src/lower/functions.js src/lower/reachability.js | sed 's|//.*||' | grep -oE '\._(decl|decls|recvDecl|resolvedName|stdName|importedVar|importBound)\b' | wc -l` drops `5 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/typechecker/expressions.js src/typechecker/index.js src/typechecker/resolve.js src/typechecker/statements.js | sed 's|//.*||' | grep -vE '\b(this\._importBound|(funcType|prev)\._decl)\b' | grep -oE '\._(decl|decls|recvDecl|resolvedName|stdName|importedVar|importBound)\b(\[[^]]+\])?(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `1 → 0`.
  - Test: `node test/unit/run.js compiler/lower.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run both count checks above
  - Done when: both count checks print `0` and tests, snapshot, and `npm run check` pass
- [x] Task 3: Family 4A (`7` decl/import names incl. `_recvDecl`) — migrate `src/backend/js/`, `src/link/wasm.js`, and `test/unit/compiler/link.test.js`
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/stdlib/index.js`, `src/link/wasm.js`, `test/unit/compiler/link.test.js`
  - Spec:
    - Migrate `src/backend/js/` (`25` AST reads + `7` synthetic `_decl:` removals = `32` sites; `src/backend/js/type-info.js` has `0` AST refs — leave its `m._decl` untouched):
      - `src/backend/js/index.js` (`11`R + `7`S): migrate `_collectForeignValues` (`stdNameOf`, `isImportBound`) and `_namedPtrMethodOn` (`isImportedVar`) via `this._infoNode(...)`; update `_isBoxed(ref, name = ref?.name ?? ref)` to `return this._boxedVars.has(this._declOf(ref) ?? name);`, `_specDecls(spec)` to `const ds = this.info?.declsOf(this._infoNode(spec)); return spec.names.map((_, i) => ({ declId: ds?.[i] }));`, `_varRef(node, name)` to `return { name, declId: this._declOf(node) };`, `_emitStaticNamedRecvPrep` (2 sites) to pass `{ declId: this.info?.recvDeclOf(this._infoNode(decl)) }`, `_genVarSpecZero` to pass `{ declId: this.info?.declsOf(this._infoNode(spec))?.[i] }`, and `_varSpecAsDefine` to create plain `{ kind: "Ident", name }` nodes registered in `this._localDecls.set(id, ds[i])` (never mutating cached `this.info` and dropping all `7` `_decl:` synthetic keys).
      - `src/backend/js/expressions.js` (`13`R): migrate `_stdName` (`8`), `_resolvedName` (`3`), and `_importedVar` (`1`) via `this.info?.<getter>(this._infoNode(...))`, and `_boxedTypeParamCond(ref)` to `this._boxedTypeParams?.get(this._declOf(ref) ?? ref?.name ?? ref)`. Leave `m._decl` in `_importedMemberBody` (on `FuncType`) untouched!
      - `src/backend/js/stdlib/index.js` (`1`R): replace `expr.func?._stdName` with `this.info?.stdNameOf(this._infoNode(expr.func))`.
    - Migrate `src/link/wasm.js` (`identFromSelector` & `lowerRefs`):
      - In `identFromSelector(sel, name, info = null)`: immediately after `info?.copyNode(sel, id)`, call `info?.setStdName(id, null)` so the replacement `Ident` does not inherit the consumed `stdName`.
      - In `lowerRefs(node, info = null)`: read `info?.stdNameOf(node)` and clear it via `info.setStdName(node, null)` (keeping temporary `delete node._stdName` and `"_stdName"` in `CONSUMED_REF_TAGS` until Task 10 drops checker dual-writes).
    - Update `test/unit/compiler/link.test.js` (`_stdName` tests at L615-621, 650-655, 783-798): instantiate `new Info()`, register `info.setStdName(node, ...)`, pass `info` to `lowerStdlibRefs(..., info)`, and assert `assert.strictEqual(info.stdNameOf(call.func), undefined)`.
    - Count checks:
      - `grep -rhvE '^\s*(//|\*)' src/backend/ | sed 's|//.*||' | grep -vE '\bm\??\._decl\b' | grep -oE '\._(decl|decls|recvDecl|resolvedName|stdName|importedVar|importBound)\b|(^|[^.])\b_decl\s*:' | wc -l` drops `32 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/link/wasm.js | sed 's|//.*||' | grep -v 'delete node\._stdName' | grep -oE '\._stdName\b' | wc -l` drops `3 → 0` (leaving only temporary `delete node._stdName` + `"_stdName"` in `CONSUMED_REF_TAGS` for Task 10).
  - Test: `node test/unit/run.js compiler/link.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run both count checks above
  - Done when: both count checks print `0` and tests, snapshot, and `npm run check` pass
- [x] Task 4: Family 4B (`6` scope/ident names) — dual-write & migrate all `9` files (`10` writes + `18` reads + `KEPT_CLONE_KEYS`)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/lower/assign-order.js`, `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/monomorph.js`
  - Spec:
    - Dual-write all `10` checker writes of `_boxedImport`, `_boundLocal`, `_isNamespace`, `_namesDeclType`, `_namesTypeParam`, and `_shadowsGlobal` (`expressions.js` 5, `resolve.js` 5 — note `resolve.js:2524` `setBoxedImport(node, Boolean(base._boxed?.has(field)))`) into `this.info` alongside temporary AST writes (dropped in Task 10).
    - In `src/lower/assign-order.js` (`1`R): replace `!cur.expr?._isNamespace` in `isLhsChainBase(n, info)` with `!info?.isNamespace(cur.expr)` (thread `info` from `lhsOperandBinds` → `shouldDescend` → `isLhsChainBase`).
    - In `src/backend/js/`:
      - `index.js` (`5`R + `_typeInfo`): add `isNamespace: (n) => this.info?.isNamespace(this._infoNode(n)) ?? false` to `this._typeInfo`; migrate all `5` reads in `_renameIdentNode` via `this.info?.<getter>(this._infoNode(node))`.
      - `expressions.js` (`2`R) and `statements.js` (`1`R): migrate `_boxedImport` and `_boundLocal` via `this.info?.<getter>(this._infoNode(...))`.
    - In `src/backend/wasm/`:
      - `emit.js` (`1`R) and `emit-stmts.js` (`3`R): migrate `_isNamespace` to `this.info?.isNamespace(...)`.
      - `monomorph.js` (`5`R + `KEPT_CLONE_KEYS`): in `cloneAstNode`, copy `if (workingInfo?.namesTypeParam(node)) workingInfo.setNamesTypeParam(copy, true);`; thread `workingInfo` into `pointerTypeOfParams` and `typeParamMethodExprBase` (from `substituteTypesInAst`, which already has `workingInfo` from `01-prep/04` Task 8); replace all `5` `_namesTypeParam` reads with `workingInfo?.namesTypeParam(...)`; remove `"_namesTypeParam"` from `KEPT_CLONE_KEYS`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/lower/ src/backend/ | sed 's|//.*||' | grep -oE '\._(boxedImport|boundLocal|isNamespace|namesDeclType|namesTypeParam|shadowsGlobal)\b|"_namesTypeParam"' | wc -l` drops `19 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/lower/` and `src/backend/`, and snapshot + `npm run check` pass
- [x] Task 5: Family 5 (`5` call/method/builtin names) — dual-write in `src/typechecker/`, wire `CodeGen._typeInfo` & `normalizeDeferStmt` spreads, and migrate checker + `src/lower/`
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/typechecker/termination.js`, `src/lower/assign-order.js`, `src/lower/functions.js`, `src/lower/json-codecs.js`, `src/lower/ownership.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `test/unit/compiler/lower.test.js`
  - Spec:
    - Dual-write all `7` checker writes of `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, and `_derefRecv` (`expressions.js` 7) into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all `8` checker reads (`expressions.js` 4, `index.js` 1, `statements.js` 2, `termination.js` 1) to `this.info`.
    - Migrate all `31` `src/lower/` reads (using `info` already threaded by `01-prep/02`):
      - `src/lower/assign-order.js` (`6`R): exact old → new signature `bindLhsOperands(lhs, bound, copy = shallowCopy)` → `bindLhsOperands(lhs, bound, copy = shallowCopy, info = null)`; thread `info` into `isLhsChainBase`, `lhsTargetKeys`, `mapLhsTargets`, `expandPromotedLhs`, `expandPromotedLhsSelectors`, `bindLhsOperands`, `recordTargetWrite`, and `mentions` inside `lhsOperandBinds`, replacing all `6` `_isMethodExpr` reads with `info?.isMethodExpr(...)`.
      - `src/lower/functions.js` (`13`R + `2` spread `copyNode`s): migrate `isRecoverCall`, `deferCalleeMayRecover`, `normalizeDeferStmt`, `isBuiltinPackageFunc`, `rewriteBuiltinSelector`, `builtinCallee`, and `rewriteBuiltinCall` to `info?.builtinNameOf(...)` / `info?.isMethodExpr(...)` / `info?.methodExprRecvOf(...)` / `info?.isMethodValue(...)`. In `normalizeDeferStmt`, call `info?.copyNode(call.func, funcExpr)` after `funcExpr = { ...call.func, expr: recvIdent }` and `info?.copyNode(call, innerCall)` after `innerCall = { ...call, ... }` so deferred calls retain all `Info` annotations (`_builtinName`, `_isMethodValue`, `_derefRecv`, etc.).
      - `src/lower/json-codecs.js` (`2`R): update `buildsValue(node)` → `buildsValue(node, info)` reading `info?.builtinNameOf(node)` (caller `programTypes()` passes `this.checker?.info`).
      - `src/lower/ownership.js` (`10`R): thread `info` into `nodeWritesVar`, `collectMutatedVars`, `collectReferencedNames`, `storeForm`, `scanCallUses`, `scanUses`, and `markVarDeclSpecs` (all called from functions that already receive `info` from `01-prep/02`), replacing `_isMethodValue` (`2`) and `_builtinName` (`8`).
    - In `src/backend/js/index.js`: add `isMethodExpr: (n) => this.info?.isMethodExpr(this._infoNode(n)) ?? false`, `isMethodValue: (n) => this.info?.isMethodValue(this._infoNode(n)) ?? false`, and `builtinNameOf: (n) => this.info?.builtinNameOf(this._infoNode(n))` to `this._typeInfo`; in `src/backend/js/statements.js`, update the single `bindLhsOperands(expanded, bound, derive)` call site to pass `this._typeInfo` (leave `statements.js`'s own Family 5 reads for Task 6).
    - Update `test/unit/compiler/lower.test.js` (`ownMarks` / `allAppendCalls` at L939, 965, 1104): return `checker` from `ownMarks` and read `checker.info.builtinNameOf(...) === "append"`.
    - Count checks:
      - `grep -rhvE '^\s*(//|\*)' src/lower/ src/typechecker/termination.js | sed 's|//.*||' | grep -oE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b' | wc -l` drops `32 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/typechecker/expressions.js src/typechecker/index.js src/typechecker/statements.js | sed 's|//.*||' | grep -oE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `7 → 0`.
  - Test: `node test/unit/run.js compiler/lower.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run both count checks above
  - Done when: both count checks print `0` and tests, snapshot, and `npm run check` pass
- [x] Task 6: Family 5 (`5` call/method/builtin names) — migrate `src/backend/js/` (`42` reads + standalone helpers)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/js/statements.js`, `src/backend/js/type-info.js`
  - Spec:
    - Replace all `42` AST reads of `_builtinName`, `_isMethodValue`, `_isMethodExpr`, `_methodExprRecv`, and `_derefRecv` across `src/backend/js/` via `this.info?.<getter>(this._infoNode(...))`:
      - `src/backend/js/expressions.js` (`26`R): `25` inside `expressionGenMethods` + `1` in exported standalone `derefsReceiverFirst`: exact old → new signature `derefsReceiverFirst(stmts, name, safe)` → `derefsReceiverFirst(stmts, name, safe, info = null)`, threading `info` through `receiverPrefix` → `RECEIVER_STEP.ExprStmt` (`info?.builtinNameOf(s.expr) === "panic"`).
      - `src/backend/js/index.js` (`4`R + caller): migrate `4` reads inside `CodeGen` methods; update the single `derefsReceiverFirst` call site in `_markNilSafeMethods` to pass `this._typeInfo`.
      - `src/backend/js/statements.js` (`6`R): `1` inside `statementGenMethods` (`_isMethodExpr`) + `5` inside standalone module helpers: update `isStableIndex(e, assigned, info = null)` (`!info?.isMethodValue(e)`, `info?.builtinNameOf(e)`), `isLenCap(e, info = null)` (`info?.builtinNameOf(e)`), `hasCall(n, info = null)`, `stmtHasCall(lhs, stmt, info = null)`, and `isReusableIndex(e, vars, isBoxed, isConst, info = null)`, passing `this._typeInfo` from every `statementGenMethods` caller (`_prepareResliceSync`, `_bindResliceOperands`, `_isResliceSyncTarget`).
      - `src/backend/js/type-info.js` (`6`R): migrate all `6` reads via `this.info?.<getter>(this._infoNode(...))`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/js/ | sed 's|//.*||' | grep -oE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b' | wc -l` drops `42 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/js/` and snapshot + `npm run check` pass
- [x] Task 7: Family 5 (`5` call/method/builtin names) — migrate `src/backend/wasm/` (`23` reads + `KEPT_CLONE_KEYS`)
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/index.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/prescan.js`
  - Spec:
    - Replace all `23` AST reads + `1` `KEPT_CLONE_KEYS` entry across these `7` WASM files:
      - `emit-builtins.js` (`3`R), `emit-exprs.js` (`4`R), `emit-stmts.js` (`2`R): read via `this.info?.builtinNameOf(...)`.
      - `index.js` (`4`R in `_panicsWithValue`, `_panicsCrossingValue`, `_printsInterfaceArg`): read via `checker.info.builtinNameOf(node)`.
      - `prescan.js` (`4`R): `panicsWithNil` reads `checker.info.builtinNameOf(node)`; `_scanImportsInBody` (`3`R) reads `mod.info?.builtinNameOf(node) ?? mod.checker?.info?.builtinNameOf(node)`.
      - `method-expr.js` (`4`R): read `info?.isDerefRecv(sel)`, `info?.isMethodExpr(...)`, and `info?.isMethodValue(node)` (using `info` threaded into `desugarMethodExprs(node, info = null)` in `01-prep/03` Task 7).
      - `monomorph.js` (`2`R + `KEPT_CLONE_KEYS`): in `cloneAstNode`, read `workingInfo?.isMethodValue(node)` for `_typeParamRecv` and copy `if (workingInfo?.isMethodExpr(node)) workingInfo.setMethodExpr(copy, true);`; in `typeParamMethodExprBase`, read `workingInfo?.isMethodExpr(node)`; remove `"_isMethodExpr"` from `KEPT_CLONE_KEYS`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/wasm/ | sed 's|//.*||' | grep -oE '\._(builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv)\b|"_isMethodExpr"' | wc -l` drops `24 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/wasm/` and snapshot + `npm run check` pass
- [x] Task 8: Family 6 (`5` forwarding/native/defer names) — dual-write in `src/typechecker/` and migrate checker + `src/lower/` + `hasDefer` callers
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/statements.js`, `src/lower/fmt-formatters.js`, `src/lower/functions.js`, `src/lower/gen-types.js`, `src/lower/index.js`, `src/backend/wasm/emit.js`, `test/unit/compiler/lower.test.js`
  - Spec:
    - Dual-write all `7` checker writes of `_multiForward`, `_fwdArgs`, `_fwdIface`, `_native`, and `_hasDefer` (`expressions.js` 5, `index.js` 1, `statements.js` 1 — note `_native` & `_fwdIface` pass `null`/`undefined` to clear) into `this.info` alongside temporary AST writes (dropped in Task 10), and migrate all `7` checker reads (`expressions.js` 7) to `this.info`.
    - Migrate `src/lower/` (`12`R + `2` dual-clears + `2` dual-synthetics) and thread `info` into `hasDefer`:
      - `src/lower/functions.js`:
        - Exact old → new signature: `hasDefer(body, owner = null)` → `hasDefer(body, owner = null, info = null)`, checking `const hd = info?.hasDeferOf(body); if (hd != null) return Boolean(hd);`. Update callers: `src/lower/index.js` (`hasDefer(d.body, d, info)`), `src/backend/wasm/emit.js` (`hasDefer(body, this._frameOwner(), this.info)`), and `test/unit/compiler/lower.test.js` (`hasDefer(..., checker.info)` at L755, 784, 785, 817, 821).
        - In `normalizeDeferStmt`: after `info?.copyNode(call, innerCall)`, if `tempIdents.length > 0` call `info?.setMultiForward(innerCall, false)` (keeping temporary `_multiForward:` property until Task 10); for `synthFuncLit.body`, call `info?.setHasDefer(synthFuncLit.body, false)` alongside temporary `_hasDefer: false` (dropped in Task 10).
        - In `splitForwardsInStmt` & `forwardTemps`: read `info?.isMultiForward(operand)` and `info?.fwdIfaceOf(call)`; dual-clear `info?.setMultiForward(operand, false)` and `info?.setFwdIface(call, null)` alongside temporary AST clears (dropped in Task 10).
        - In `rewriteBuiltinCall`: read `info?.isMultiForward(node)`.
      - `src/lower/fmt-formatters.js` (`5`R): migrate `operandTypes(call, skip, info)` and `generateFmtFormatters` to `info?.isMultiForward(call)` / `checker.info.isMultiForward(call)`.
      - `src/lower/gen-types.js` (`1`R): migrate `node._fwdIface` in `collectProgramTypes` to `info?.fwdIfaceOf(node)`.
    - Count checks:
      - `grep -hvE '^\s*(//|\*)' src/lower/fmt-formatters.js src/lower/gen-types.js | sed 's|//.*||' | grep -oE '\._(multiForward|fwdArgs|fwdIface|native|hasDefer)\b' | wc -l` drops `6 → 0`.
      - `grep -hvE '^\s*(//|\*)' src/lower/functions.js | sed 's|//.*||' | grep -oE '\._(multiForward|fwdArgs|fwdIface|native|hasDefer)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `6 → 0` (leaving only temporary clears/synthetics for Task 10).
      - `grep -hvE '^\s*(//|\*)' src/typechecker/expressions.js src/typechecker/index.js src/typechecker/statements.js | sed 's|//.*||' | grep -oE '\._(multiForward|fwdArgs|fwdIface|native|hasDefer)\b(\s*=[^=])?' | grep -cvE '=\s*[^=]|=$'` drops `7 → 0`.
  - Test: `node test/unit/run.js compiler/lower.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, and run all three count checks above
  - Done when: all three count checks print `0` and tests, snapshot, and `npm run check` pass
- [x] Task 9: Family 6 (`5` forwarding/native/defer names) — migrate `src/backend/js/` and `src/backend/wasm/` (`21` reads + `3` synth overrides)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/index.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/natives.js`, `src/backend/wasm/variadic.js`
  - Spec:
    - JS backend (`9`R + `1`S):
      - In `src/backend/js/index.js`: add `this._localMultiForward = new WeakMap()` and `_isMultiForward(node) { const v = this._localMultiForward.get(node); return v !== undefined ? v : (this.info?.isMultiForward(this._infoNode(node)) ?? false); }`; migrate `!body._hasDefer` to `!this.info?.hasDeferOf(this._infoNode(body))`.
      - In `src/backend/js/expressions.js`: migrate all `8` reads (`_multiForward`, `_native`, `_fwdArgs`) to `this._isMultiForward(...)` / `this.info?.<getter>(this._infoNode(...))`; in `_genForwardedBuiltin(expr)`, derive each arg via `this._derive(o, { kind: "Ident", name: ... })` (preserving all `Info` entries on `o`), construct `const derived = this._derive(expr, { args }); this._localMultiForward.set(derived, false);` (dropping `_multiForward: false` without mutating cached `this.info`), and call `this.genCall(derived)`.
    - WASM backend (`12`R + `2`S):
      - `src/backend/wasm/emit-builtins.js` (`6`R + `2`S): migrate reads to `this.info?.isMultiForward(...)` / `this.info?.fwdIfaceOf(...)` / `this.info?.fwdArgsOf(...)`; in `_splitForwardedArgs` and `_splitForwardedBuiltin`, after `this.info?.copyNode(call, copy)` (added in `01-prep/04` Task 3), call `this.info?.setMultiForward(copy, false)` and drop `_multiForward: false` from both object literals; in `_spillForwardedResults`, copy `if (mark) this.info?.copyNode(mark, id)` onto each spilled `Ident` before `this.setType(id, types[i])`.
      - `src/backend/wasm/method-expr.js` (`1`R) and `src/backend/wasm/variadic.js` (`1`R): read `info?.isMultiForward(...)` (using `info` threaded in `01-prep/03` Task 7).
      - `src/backend/wasm/natives.js` (`4`R): read `mod.info?.nativeOf(call) ?? mod.checker?.info?.nativeOf(call)` in `prepareWasmNative` and `emitter.info?.nativeOf(call)` in `emitWasmNative`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/backend/ | sed 's|//.*||' | grep -oE '\._(multiForward|fwdArgs|fwdIface|native|hasDefer)\b|(^|[^.])\b_multiForward\s*:' | wc -l` drops `24 → 0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the count check above
  - Done when: count check prints `0` in `src/backend/` and snapshot + `npm run check` pass
- [x] Task 10: Drop all temporary Family 4–6 AST dual-writes, clears, `CONSUMED_REF_TAGS`, and `declKey` strings
  - Files: `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`, `src/lower/functions.js`, `src/link/wasm.js`
  - Spec:
    - Remove all `41` temporary AST writes across `src/typechecker/{expressions,index,resolve,statements}.js` for all `23` Family 4–6 names (in `src/typechecker/index.js`, replace `declKey: "_recvDecl"` / `declKey = "_decl"` + `node[declKey] = id` with a clean `isRecv = false` flag calling `this.info.setRecvDecl` / `this.info.setDecl`). Leave `this._importBound` (`WeakSet`) and `funcType._decl`/`prev._decl` (on `FuncType`) untouched!
    - Remove the `4` temporary AST writes/synthetics in `src/lower/functions.js` (`_multiForward:` on `innerCall`, `_hasDefer: false` on `synthFuncLit.body`, `operand._multiForward = false`, `call._fwdIface = undefined`).
    - Remove `"_stdName"` from `CONSUMED_REF_TAGS` and both temporary `delete node._stdName;` statements in `src/link/wasm.js`.
    - Count check: `grep -rhvE '^\s*(//|\*)' src/ --exclude="info.js" | sed 's|//.*||' | grep -vE '\b(this\._importBound|(funcType|prev|m\??)\._decl)\b|Object\.defineProperty\(funcType' | grep -oE '\._(decl|decls|recvDecl|resolvedName|stdName|importedVar|importBound|boxedImport|boundLocal|isNamespace|namesDeclType|namesTypeParam|shadowsGlobal|builtinName|isMethodValue|isMethodExpr|methodExprRecv|derefRecv|multiForward|fwdArgs|fwdIface|native|hasDefer)\b|(^|[^.])\b_(decl|multiForward|hasDefer)\s*:|"_(stdName|namesTypeParam|isMethodExpr|recvDecl|decl)"' | wc -l` drops `258 → 0`.
  - Test: `node test/unit/run.js compiler/link.test.js compiler/lower.test.js compiler/side-tables-json.test.js`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the count check above
  - Done when: count check prints `0` across `src/`, and unit tests, unit + example snapshots, and `npm run check` pass
