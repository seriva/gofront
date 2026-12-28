# JS Side Tables — Part 2A: `Info` Infrastructure, Seams, Checker & Lowering `_type` — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md) (merged at `754583fb`). First of seven sequential checker side-table plans (`01-prep/02`–`08`) sized for low-tier models: this plan builds `Info`, clone/link remapping seams, checker `_type` dual-writes & reads, exact-signature-table `info` threading, and lowering/link `_type` migration; [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md) completes JS/WASM backend `_type` migration and drops temporary `node._type` dual-writes; [04-js-checker-const-generic-and-typeref-annotations-plan.md](04-js-checker-const-generic-and-typeref-annotations-plan.md), [05-js-checker-resolution-call-and-forwarding-annotations-plan.md](05-js-checker-resolution-call-and-forwarding-annotations-plan.md), and [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) migrate the remaining `71` downstream annotations and `13` internal maps; [07-js-checker-structural-decls-and-literals-plan.md](07-js-checker-structural-decls-and-literals-plan.md) and [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md) move the `12` structural mutations and enable `GOFRONT_FREEZE_AST=check`. Prerequisite for [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Stand up the `Info` side-table API (`src/typechecker/info.js`), non-mutating node-identity remapping/merging across every AST clone and linking seam, dual-write `_type` in `src/typechecker/`, thread optional `info` / `infoOf` through `src/lower/`, `src/link/`, and backend callers, and migrate all `_type` reads/writes in `src/typechecker/`, `src/lower/`, `src/backend/shared/`, and `src/link/` into `Info` with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- `src/typechecker/info.js` defines the `Info` core class, non-mutating `cloneWithRemap`/`mergeFrom`, `_type` accessors (`typeOf`/`setType`), and the full doc-comment mapping table covering all `72` downstream-read checker AST annotations (`70` original + `_cconst` + `_index`) and `12` structural rewrites (remaining accessors land in `01-prep/04`–`08` Task 1).
- Zero non-`this` `._type` reads remain in `src/typechecker/` (outside temporary fallbacks in `operand-text.js`/`init-order.js`), `src/lower/`, `src/backend/shared/`, or `src/link/`.
- `node test/unit/run.js compiler/side-tables-json.test.js` passes (covering `Info` accessors, `cloneWithRemap` non-mutation, `mergeFrom` across linked WASM units, `CodeGen._patched` `_derivedFrom` chains, and `keepSideTables` with remapped clones).
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `Info` core API & doc-comment mapping table (`72` annotations + `12` rewrites), generic `cloneWithRemap`/`mergeFrom`, remapping seams (`keepSideTables`, `linkWasmUnits`, `stdlib`, `monomorph`, `CodeGen._derivedFrom`/`_localTypes`), `side-tables-json.js` lookup | `src/typechecker/info.js`, `src/compiler.js`, `src/link/wasm.js`, `src/link/stdlib.js`, `src/backend/wasm/monomorph.js`, `src/backend/js/index.js`, `test/unit/side-tables-json.js` | |
| **In scope: core** | Checker `_type` dual-writes (`13` sites), `operandKind` & `init-order.js` `info` params, all `69` checker reads, `info`/`infoOf` threading across `src/lower/` + callers, and `_type` migration across `src/lower/` (`92` reads + synthetics), `src/backend/shared/elided-address.js` (`2`), and `src/link/wasm.js` | `src/typechecker/`, `src/lower/`, `src/backend/shared/`, `src/link/`, `src/compiler.js` | Keeps each task ≤~50 hand edits with exact signature tables |
| **Excluded: runtime / platform** | `TypeChecker` instance state (`this._x =`), parser position keys `_line`/`_col`, properties on type objects | `this._currentFile`, `this.info`, `struct._fieldOwner`, `named._pkgName` | Not AST annotations |
| **Excluded: deferred** | JS/WASM backend `_type` migration and drop of temporary `node._type` dual-writes | [03-js-checker-backend-type-migration-plan.md](03-js-checker-backend-type-migration-plan.md) | Split into Part 2B (`01-prep/03`) |
| **Excluded: deferred** | Remaining `71` downstream annotations, `13` internal maps, `12` structural mutations, `=check` freeze, and lowering/backend `LowerResult` | `01-prep/04`–`09` | Sequential follow-on plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (2026-12-27; after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Checker & lowering `_type` footprint | `src/typechecker/` has `13` writes (`assignability.js` 3, `constants.js` 1, `expressions.js` 8, `statements.js` 1) and `69` reads across 8 files. `src/lower/` has `92` reads + `2` writes + `24` synthetics (`functions.js` 32R+1W+19S, `ownership.js` 15R, `fmt-formatters.js` 14R+1W, `bounds.js` 5R, `json-codecs.js` 5R, `assign-order.js` 3R+1S, `boxing.js` 3R, `escapes.js` 3R, `reachability.js` 3R, `errors-as.js` 2R, `gen-types.js` 2R, `globals.js` 2R+1S, `range.js` 2R+2S); `src/backend/shared/elided-address.js` 2R+2S; `src/link/wasm.js` 1R+2S (`makeFmtHookProgram`) | Node `_type` inventory probe across `src/` on `971e3f21` |
| Node-identity remapping & `PackageCache` | Clone/shallow-copy seams: `src/compiler.js` (`keepSideTables` `cloneAst` without `seen`), `src/link/wasm.js` (`copyLinkPrograms`/`linkWasmUnits`), `src/link/stdlib.js` (shallow `{ ...p, decls }` copies + lazy `checkedDecl`), `src/backend/wasm/monomorph.js` (private `cloneAst` + `_forwarder`), `src/backend/js/index.js` (`_derive` vs `_patched` missing `_derivedFrom`, needs `_localTypes` WeakMap so `PackageCache` cached `unit.info` stays immutable) | Direct read of `compiler.js`, `link/{wasm,stdlib,package-cache}.js`, `monomorph.js`, `backend/js/index.js` |
| Hidden `_type` & `info`-threading seams | `operandKind` (`src/typechecker/operand-text.js`, 34 callers), `orderPackageInits`/`orderVarSpecsForTyping` (`src/typechecker/init-order.js`, called from checker + JS + WASM `globals.js`), `_wrapImplicitStructConversion` (`assignability.js` copies `operand` → `inner`), `_fwdArgs` (`expressions.js` synthetic `Ident`s), `src/lower/captures.js` (`collectDeclaredNames`/`analyzeCaptures` → `range.js`), `markCall` (`fmt-formatters.js`), `rewriteBuiltinCall` (`functions.js`), and `elidedAddressOf` (`src/backend/shared/elided-address.js` already receives `checker`) | Direct read of each file on `971e3f21` |

---

## Approach

### 1. Architecture & Design Decisions
- **Generic `Info` remapping (`src/typechecker/info.js`):** `cloneWithRemap(seen)` and `mergeFrom(other, seen)` enumerate `Object.entries(this)` for `v instanceof Map`, so every family map added in `01-prep/04`–`08` participates automatically without mutating cached `PackageCache` instances.
- **Exact signature tables for param threading (Tasks 5, 7, 8):** Pin every old → new signature and caller so trailing optional `info = null` (or `infoOf = null` for multi-package `reachability.js`) never shifts existing optional parameters.
- **Before/after snippets for synthetic-node lifting (Tasks 9–10):** Lift inline `{ kind: "...", _type: t }` object literals into `const n = { kind: "..." }; info?.setType(n, t);`.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- `PackageCache` cached `Info` instances are never mutated by cloning, linking, or JS emission.
- `npm run check` passes on every commit.

### 3. Edge Cases & Error Handling
- Chained `_derive`/`_patched` copies in `CodeGen`: `this._infoNode(node)` follows `this._derivedFrom` transitively with a cycle/depth guard.
- Lazy stdlib checking (`checkedDecl`): stdlib `pkg.checker.info` stays mutable so lazily checked declarations populate it before reading/merging.

---

## Implementation Tasks

### `Info` Core & Clone/Link Remapping Seams

- [ ] Task 1: Implement `Info` core class, doc-comment mapping table, `_type` accessors (`typeOf`/`setType`), and generic non-mutating `cloneWithRemap`/`mergeFrom`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Hold `this.types = new Map()` and enumerate every `Map` field generically via `Object.entries(this)` for `v instanceof Map` so family maps added in `01-prep/04`–`08` participate automatically.
    - Exact methods: `typeOf(node)` (returns `node ? this.types.get(node) : undefined`), `setType(node, t)` (no-op if `!node`), `cloneWithRemap(seen)` (allocates fresh `Info`, remaps every `Map` key via `seen.get(k) ?? k` without mutating `this`), and `mergeFrom(other, seen = null)` (copies entries from `other` into `this`, remapping keys when `seen` is provided, without mutating `other`).
    - Include the full `72` downstream annotation + `12` structural rewrite mapping table in the top-of-file JSDoc comment matching Go `internal/checker/info.go`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip `typeOf`/`setType`, `cloneWithRemap` non-mutation, and `mergeFrom` collision/non-mutation
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Wire `keepSideTables` clone remapping in `src/compiler.js` and `Info` lookup (with temporary `node._type` fallback) in `test/unit/side-tables-json.js`
  - Files: `src/compiler.js`, `test/unit/side-tables-json.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - In `src/compiler.js`, thread an explicit `seen = new Map()` through `cloneAst` at the `keepSideTables` snapshot boundary and attach `info.cloneWithRemap(seen)` onto the returned side-table entry without mutating live `Info`.
    - In `test/unit/side-tables-json.js` (`walkProgram`/`nodePayload`), read types via `entry.info?.typeOf(node) ?? node._type` (fallback dropped in `01-prep/03` Task 9).
  - Test: `test/unit/compiler/side-tables-json.test.js` verifies `keepSideTables` returns remapped `Info` aligned with cloned parsed nodes; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: snapshot test, `node test/unit/run.js compiler/side-tables-json.test.js`, and `npm run check` pass
- [ ] Task 3: Wire `Info` remapping/merging across WASM & stdlib linking seams
  - Files: `src/link/wasm.js`, `src/link/stdlib.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - In `src/link/wasm.js`: update `copyLinkPrograms` to thread `seen = new Map()` through `cloneAst` and remap each unit's `Info` via `info.cloneWithRemap(seen)`; in `linkWasmUnits`, build `checker.info = new Info()` and call `checker.info.mergeFrom(unitInfo, seen)` for each linked unit in unit order.
    - In `src/link/stdlib.js`: ensure shallow `{ ...p, decls }` program copies carry the program's `Info` reference and lazy `checkedDecl` preserves mutable `pkg.checker.info`.
  - Test: `test/unit/compiler/side-tables-json.test.js` tests `mergeFrom` across multi-unit WASM linking; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: snapshot test, `node test/unit/run.js compiler/side-tables-json.test.js`, and `npm run check` pass
- [ ] Task 4: Wire `Info` derivation & clone remapping in `src/backend/js/index.js` and `src/backend/wasm/monomorph.js`
  - Files: `src/backend/js/index.js`, `src/backend/wasm/monomorph.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - In `src/backend/js/index.js`: record `_derivedFrom` in both `_derive` and `_patched`, add `_infoNode(node)` walking `_derivedFrom` transitively (depth guard ≤ 16) to the root AST node, add `this._localTypes = new WeakMap()`, and add `_typeOf(node)` (`this._localTypes.get(node) ?? this.info?.typeOf(this._infoNode(node)) ?? node?._type`) + `_setLocalType(node, t)`.
    - In `src/backend/wasm/monomorph.js`: thread `seen = new Map()` through its private `cloneAst`, remap the active `Info` via `cloneWithRemap(seen)` (or register cloned nodes into the compile-local `Info`), and carry `_forwarder` node types cleanly.
  - Test: `test/unit/compiler/side-tables-json.test.js` tests `_patched` `_derivedFrom` chain lookup and `_localTypes` override; `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: snapshot test, `node test/unit/run.js compiler/side-tables-json.test.js`, and `npm run check` pass

### Checker `_type` Dual-Write, Helper Seams & Checker Reads

- [ ] Task 5: Dual-write `_type` into `this.info` in `src/typechecker/` and thread optional `info` into `operandKind` & `init-order.js`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/init-order.js`, `src/typechecker/operand-text.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Spec:
    - Dual-write rule: at all `13` checker `_type` write sites (`assignability.js` 3, `constants.js` 1, `expressions.js` 8, `statements.js` 1), call `this.info.setType(node, t)` alongside temporary `node._type = t` (dropped in `01-prep/03` Task 9).
    - Tricky exceptions:
      - `src/typechecker/assignability.js` (`_wrapImplicitStructConversion`): register BOTH `this.info.setType(inner, origType)` and `this.info.setType(operand, target)`.
      - `src/typechecker/expressions.js` (`_fwdArgs`): register every synthetic `Ident` via `this.info.setType(ident, t)`.
    - Exact old → new signature table:
      - `operandKind(node, typeName, isUntypedConst, typeKind = "")` → `operandKind(node, typeName, isUntypedConst, typeKind = "", info = null)` in `src/typechecker/operand-text.js` (reads `info?.typeOf(node) ?? node?._type`); add `TypeChecker.prototype._operandKind(node, typeName, isUntypedConst, typeKind = "")` forwarding `this.info` and update all `34` checker call sites.
      - `orderPackageInits(programs)` → `orderPackageInits(programs, info = null)` and `orderVarSpecsForTyping(programs)` → `orderVarSpecsForTyping(programs, info = null)` in `src/typechecker/init-order.js` (thread `info` into `litHasExprKeys` and `walkRefs`, reading `info?.typeOf(n) ?? n?._type`; pass `this.info` from `src/typechecker/index.js`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`; grep confirms zero bare `operandKind(` calls remain in `src/typechecker/{assignability,expressions,index,resolve,statements}.js`
  - Done when: all `13` writes dual-write to `this.info`, `operandKind` & `init-order.js` thread `info`, and snapshot + `npm run check` pass
- [ ] Task 6: Migrate all `69` checker-internal `_type` reads across `src/typechecker/`
  - Files: `src/typechecker/assignability.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Spec:
    - Rule: replace every AST `node._type` read across these `6` files with `this.info.typeOf(node)` (skip `this._type` if any, and leave temporary `node._type = ...` dual-writes untouched until `01-prep/03` Task 9).
    - Before/after example: `if (expr._type?.kind === "int")` → `if (this.info.typeOf(expr)?.kind === "int")`.
    - Count check: `grep -rn '\._type\b' src/typechecker/{assignability,constants,expressions,index,resolve,statements}.js | grep -v '_type ='` drops from `69` → `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: count check is `0` and snapshot + `npm run check` pass

### Cross-Layer `info` Parameter Threading (Exact Signature Tables)

- [ ] Task 7: Thread optional `info` / `infoOf` through `src/lower/` entry points and `src/compiler.js` / `src/link/stdlib.js` callers (scaffolding only)
  - Files: `src/lower/index.js`, `src/lower/assign-order.js`, `src/lower/bounds.js`, `src/lower/boxing.js`, `src/lower/captures.js`, `src/lower/escapes.js`, `src/lower/functions.js`, `src/lower/globals.js`, `src/lower/ownership.js`, `src/lower/range.js`, `src/lower/reachability.js`, `src/compiler.js`, `src/link/stdlib.js`
  - Spec:
    - Pure mechanical param-threading pass — do NOT change any `._type` reads in this task.
    - Exact old → new trailing optional `info = null` / `infoOf = null` signature table:
      - `src/lower/assign-order.js`: `expandPromotedLhs(lhs, copy = shallowCopy, info = null)`, `expandPromotedLhsSelectors(lhs, info = null)`, `lhsOperandBinds(..., info = null)`
      - `src/lower/bounds.js`: `markRedundantNilChecks(program, nilSafeRecv, info = null)`, `markInBoundsIndexes(program, info = null)`
      - `src/lower/boxing.js`: `scanAddressTaken(..., info = null)`, `boxedGlobalNames(decls, scope = decls, info = null)`
      - `src/lower/captures.js`: `collectDeclaredNames(node, names = new Set(), info = null)`, `analyzeCaptures(fnDecl, ctx = { iterStateCounter: 0 }, info = null)` (forwards `info` to `range.js`)
      - `src/lower/escapes.js`: `leavesGo(site, external, isGoType, info = null)`
      - `src/lower/functions.js`: `normalizeDefers(programOrPrograms, contextPrograms = null, info = null)`, `splitForwardedTuples(programOrPrograms, info = null)`, `lowerBuiltinValues(programOrPrograms, info = null)`
      - `src/lower/globals.js`: `computeGlobalAnalysis(programs, _checker = null)` (reads `_checker?.info ?? null`), `lowerEmbeds(programs, info = null)`
      - `src/lower/ownership.js`: `takesElementAddress(node, info = null)`, `elementAddressTypes(node, out = new Set(), info = null)`
      - `src/lower/range.js`: `isIteratorRangeFor(stmt, info = null)`, `getOrCreateIteratorFuncLit(stmt, ctx, info = null)`
      - `src/lower/reachability.js`: `reachableStdlibDecls(rootPrograms, stdlibPrograms, infoOf = null)` (and `StdlibReach`/`BuildReach` constructor accepting optional `infoOf = null` `Map<Program, Info>`)
      - `src/lower/index.js`: `lower(programOrPrograms, checker = null)` and `prepareLoweredPrograms(...)` forward `checker?.info ?? null` to all internal lowering calls.
    - Callers updated in this task: `src/compiler.js` and `src/link/stdlib.js` pass `info` / `infoOf` at every `src/lower/` call site.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: every listed signature accepts trailing optional `info`/`infoOf` without breaking existing default args, `compiler.js`/`stdlib.js` pass it, and snapshot + `npm run check` pass
- [ ] Task 8: Thread optional `info` / `infoOf` from remaining `src/link/` and `src/backend/` callers (scaffolding only)
  - Files: `src/link/wasm.js`, `src/link/user-js.js`, `src/backend/js/index.js`, `src/backend/wasm/index.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/globals.js`
  - Spec:
    - Pure mechanical param-threading pass — do NOT change any `._type` reads in this task.
    - Exact caller updates:
      - `src/link/wasm.js`: add trailing `info = null` to `dequalifyBundledRefs`, and pass `infoOf` into `reachableStdlibDecls`.
      - `src/link/user-js.js`: pass `info` to `src/lower/` helpers.
      - `src/backend/js/index.js`: pass `this.info` into `orderPackageInits` (`init-order.js`) and all `src/lower/` helper calls.
      - `src/backend/wasm/index.js`, `emit.js`, `emit-stmts.js`, `globals.js`: pass `checker.info` / `this.info` into `orderPackageInits` (`globals.js`) and all `src/lower/` helper calls (`expandPromotedLhs`, `analyzeCaptures`, `isIteratorRangeFor`, etc.).
    - Non-goal: `src/backend/shared/elided-address.js` `elidedAddressOf(lit, checker, copy)` already receives `checker` (no signature change).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all remaining link/backend callers pass `info` / `infoOf` and snapshot + `npm run check` pass

### Lowering, Shared & Link `_type` Migration

- [ ] Task 9: Migrate `_type` reads & synthetic writes in generators, leaf lowering modules, `src/backend/shared/elided-address.js`, and `src/link/wasm.js`
  - Files: `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`, `src/lower/errors-as.js`, `src/lower/gen-types.js`, `src/lower/assign-order.js`, `src/lower/bounds.js`, `src/lower/boxing.js`, `src/lower/escapes.js`, `src/lower/globals.js`, `src/lower/range.js`, `src/lower/reachability.js`, `src/backend/shared/elided-address.js`, `src/link/wasm.js`
  - Spec:
    - Rule: replace all `45` AST `node._type` reads across these `13` files with `info?.typeOf(node)` (`checker.info.typeOf(node)` in `checker`-taking generators and `elidedAddressOf`; `infoOf?.get(prog)?.typeOf(node)` in `reachability.js`).
    - Tricky writes/synthetics (lift `_type:` out of object literals):
      - Before: `return { kind: "Ident", name, _type: t };`
      - After: `const n = { kind: "Ident", name }; info?.setType(n, t); return n;`
      - Apply to `markCall` (`src/lower/fmt-formatters.js`: `checker.info.setType(call.func, ...)`), `assign-order.js`, `globals.js`, `range.js`, `elided-address.js`, and `makeFmtHookProgram` (`src/link/wasm.js`).
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' <these 13 files>` drops to `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: count check is `0` across these `13` files and snapshot + `npm run check` pass
- [ ] Task 10: Migrate `_type` reads (`32`), write (`1`), and synthetic nodes (`19`) in `src/lower/functions.js`
  - Files: `src/lower/functions.js`
  - Spec:
    - Replace all `32` AST `node._type` reads with `info?.typeOf(node)`.
    - In `rewriteBuiltinCall`, replace `call.func._type = ...` with `info?.setType(call.func, ...)`.
    - Lift all `19` synthetic `{ ..., _type: t }` object literals using the helper pattern:
      - Before: `const call = { kind: "CallExpr", func: fn, args, _type: retType };`
      - After: `const call = { kind: "CallExpr", func: fn, args }; info?.setType(call, retType);`
    - Count check: `grep -nE '\._type\b|\b_type\s*:' src/lower/functions.js` drops from `52` → `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and run the grep count check above
  - Done when: count check is `0` in `src/lower/functions.js` and snapshot + `npm run check` pass
- [ ] Task 11: Migrate `_type` reads (`15`) in `src/lower/ownership.js` and update direct lowering unit tests
  - Files: `src/lower/ownership.js`, `test/unit/compiler/lower.test.js`, `test/unit/compiler/assign-order.test.js`
  - Spec:
    - Replace all `15` AST `node._type` reads in `src/lower/ownership.js` with `info?.typeOf(node)`.
    - Update direct lowering unit test callers in `test/unit/compiler/lower.test.js` and `test/unit/compiler/assign-order.test.js` to pass `checker.info`.
    - Count check: `grep -rnE '\._type\b|\b_type\s*:' src/lower/ src/backend/shared/ src/link/` drops to `0`.
  - Test: `node test/unit/run.js compiler/lower.test.js compiler/assign-order.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: count check is `0` across `src/lower/`, `src/backend/shared/`, and `src/link/`, and snapshot + `npm run check` pass
