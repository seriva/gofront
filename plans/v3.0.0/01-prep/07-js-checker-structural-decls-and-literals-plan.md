# JS Side Tables — Part 4A: Structural Declaration & Literal Mutations — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [06-js-checker-iface-stmt-and-internal-annotations-plan.md](06-js-checker-iface-stmt-and-internal-annotations-plan.md) (Part 3C: zero `._x` AST annotation writes left in `src/typechecker/`). First of two sequential structural-mutation plans: this plan moves `8` of the `12` structural (non-`_`) AST mutations in `src/typechecker/` (Sites 9, 12, 10, 11, 1–2, 3, 7) into `Info` layer-by-layer and deletes the temporary `ARRAY_SIZE_EXPRS` `WeakMap` added in `01-prep/06` Task 12; [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md) moves the remaining `4` sites (Sites 4, 5–6, 8) and enables `GOFRONT_FREEZE_AST=check`. Prerequisite for [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md), [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md), and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). **Model tier:** Frontier.  
**Release note:** Internal restructuring of the JS typechecker with no change in behaviour or output.  

---

## Goal

Eliminate `8` of the `12` structural (non-`_`) AST mutations in `src/typechecker/` — invalid `p.target = null` (site 9), folded `ArrayType.size` (site 12, also retiring `ARRAY_SIZE_EXPRS` from `01-prep/06`), generic-struct `TypeDecl.type` expansion (site 10), alias `MethodDecl.recvType`/`recvPointer` (site 11), realized `BasicLit` (`_realizeComplexNode` site 1 and `true`/`false`/`nil` `Ident` site 2), unary `-0` `expr.op = "+"` (site 3), and restored struct field key `elem.key.name` (site 7) — by recording their rewritten semantics in `src/typechecker/info.js` (`Info`) and migrating every verified reader layer-by-layer (**Add → Dual-write → Migrate by layer → Drop**), with byte-identical output (`GOFRONT_OUTPUT_SNAPSHOT=verify`).

**Done means:**
- Sites 1–3, 7, and 9–12 no longer mutate parsed AST nodes anywhere in `src/typechecker/`, and the temporary `ARRAY_SIZE_EXPRS` `WeakMap` in `src/typechecker/resolve.js` is removed, confirmed by the Task 12 mutation check (`0` hits).
- Every verified reader of `p.target`, `ArrayType.size`, expanded generic-struct `TypeDecl.type`, canonicalized `MethodDecl.recvType`/`recvPointer`, realized `BasicLit` (including `Ident`-branch traps in `_checkExpr`, `_renameIdentNode`, `_isAddressableExpr`, `_emitRawExpr`, and `test/unit/compiler/assign-order.test.js`), normalized unary `-0` op, and restored struct field key across `src/typechecker/`, `src/lower/`, `src/link/`, `src/backend/js/`, and `src/backend/wasm/` consults `Info`.
- `GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build` pass byte-identically against the `01-prep/01` baseline.
- `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Structural AST mutations Sites 1–3, 7, and 9–12 → `src/typechecker/info.js` (`Info`) + exact reader migration by layer + `ARRAY_SIZE_EXPRS` retirement | `p.target = null`, folded `ArrayType.size`, generic-struct `TypeDecl.type = cloneStructTypeNode(target)` (`_expandGenericStructDefs`), alias `MethodDecl.recvType`/`recvPointer` (`_canonicalizeAliasReceiver`), realized `BasicLit` (`true`/`false`/`nil`/complex), unary `-0` `expr.op = "+"`, `elem.key.name = elem.key._fieldName` | Makes declarations and literals immutable under `GOFRONT_FREEZE_AST=check`, matching Go `03-checker/01–02` 1:1 |
| **Excluded: runtime / platform** | Writes onto freshly synthesized nodes (`one._line`/`_col`), writes onto type objects (`t.underlying`, `fn.variadic`), and pre-checker AST rewrites | `src/typechecker/statements.js` (`const one = ...`), `src/typechecker/resolve.js`, `src/link/type-names.js` (runs before `TypeChecker`) | Not post-check parsed AST mutations |
| **Excluded: deferred** | `Info` infrastructure, `_type`, Families 1–8, and `13` checker-internal maps | `01-prep/02`–`06` | Completed in Parts 2A–3C |
| **Excluded: deferred** | Expression structural mutations Sites 4 (`IndexExpr`→`InstantiationExpr`), 5 (`CallExpr`→`TypeConversion`), 6 (callee paren unwrap), 8 (implicit struct conv), and `GOFRONT_FREEZE_AST=check` | [08-js-checker-structural-exprs-and-freeze-plan.md](08-js-checker-structural-exprs-and-freeze-plan.md) | Split into Part 4B (`01-prep/08`) so each AST-kind rewrite migrates safely one layer at a time |
| **Excluded: deferred** | Lowering `LowerResult`, copy-on-write lowering, backend/link shared-node writes, CI `GOFRONT_FREEZE_AST=1`, +5% perf gate | [09-js-lowering-and-backend-side-tables-plan.md](09-js-lowering-and-backend-side-tables-plan.md) | Lands after checker immutability is green |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `fb1929ae` (2026-12-28; re-audited after `01-prep/01` PR #487 merged at `754583fb`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Site 9 (`p.target = null`) | `src/typechecker/index.js:928` mutates `p.target = null` on invalid `//gofront:target`. Post-check readers: `src/typechecker/index.js:936`, `src/backend/wasm/boundary.js:586,629` (`exportedGenericStructs`, `collectBoundaryMeta`), `src/backend/wasm/index.js:438`, `src/backend/wasm/module-emitter.js:214`. Passing controls (`src/compiler.js`, `src/link/stdlib.js`): only assign `p.target`/`ast.target` before checking | Unfiltered `.target` probe across `src/` on `fb1929ae` |
| Site 12 (`ArrayType.size`) | `src/typechecker/resolve.js:947` mutates `node.size = { kind: "BasicLit", litKind: "INT", value: String(n), ... }` (and `01-prep/06` Task 12 keeps `ARRAY_SIZE_EXPRS` `WeakMap` until this mutation is removed). Verified `.size` readers on `ArrayType`: `src/typechecker/resolve.js:928-965`, `src/lower/go-type-name.js:180-182` (called with `expr.type` from `src/backend/js/expressions.js:2846`), `src/backend/js/expressions.js:4660`, `src/backend/wasm/boundary.js:190`, `src/backend/wasm/globals.js:137` (`_arrayShape`), `src/backend/wasm/types.js:688` (`goTypeKey`). Passing controls: `typechecker/expressions.js:3840` (only checks `inferLen`), `wasm/monomorph.js:91` (only constructs synthetic `ArrayType`), `typechecker/operand-text.js:83` (diagnostic spelling of source text) | `ArrayType` + `.size` context probe across `src/` on `fb1929ae` |
| Site 10 (`TypeDecl.type` generic-struct expansion) | `src/typechecker/index.js:1401-1417` (`_expandGenericStructDefs`) mutates `d.type = cloneStructTypeNode(target)` for generic defined types over a non-generic struct (`type S[T any] Base`, where `d.typeParams && !d.isAlias` — NOT type aliases). Downstream `d.type` readers: `src/typechecker/index.js` (`_typeDeclBlocked`, `collectType`), `src/lower/index.js:122`, `src/lower/reachability.js:600`, `src/backend/js/index.js:357,796-800,1106`, `src/backend/wasm/boundary.js:591,634` (`exportedGenericStructs`, `collectBoundaryMeta`), `src/backend/wasm/module-emitter.js:206,212`, `src/backend/wasm/monomorph.js:985` (cloning generic `genDecl` into `monoTypeDecl`), `src/backend/wasm/prescan.js:312-317,440` | `TypeDecl` probe across `src/` on `fb1929ae` |
| Site 11 (`MethodDecl.recvType`/`recvPointer`) | `src/typechecker/index.js:2189-2215` (`_canonicalizeAliasReceiver`) mutates `decl.recvType = { ...node, name }` and `decl.recvPointer = true` for `type C = *P; func (c C) M()` / `type A = P; func (a A) M()`. Readers: `src/typechecker/index.js` (`16` post-canonicalize reads), `src/typechecker/init-order.js:206`, `src/lower/` (`bounds.js:515`, `globals.js:225-226,310-311` [need `info` threaded into `buildCallGraph`/`buildCachedGlobalsMap`/`getGlobalsToCache`], `index.js:101-102`, `json-codecs.js:1488`, `ownership.js:865`, `reachability.js:200,417,523,686`), `src/link/wasm.js:327`, `src/backend/js/` (`index.js` `16`R, `expressions.js:2380,3336` [L2016/2018/2058 are call-target descriptors, not `MethodDecl`]), `src/backend/wasm/` (`emit.js:982`, `index.js:406-408`, `monomorph.js` `15`R + `monoMethod` clone). Passing control: `src/link/type-names.js:38` runs before `TypeChecker` | `recvType`/`recvPointer` probe across `src/` on `fb1929ae` |
| Sites 1 & 2 (realized `BasicLit` + `Ident`-branch traps) | `src/typechecker/constants.js:662-675` (`_realizeComplexNode`) mutates `node.kind`/`litKind`/`value`/`raw`; `src/typechecker/expressions.js:357-362` mutates `true`/`false`/`nil` `Ident` → `BasicLit` via `delete expr.name; Object.assign(expr, ...)` then recurses `this._checkExpr(expr, scope)`. `BasicLit` checks: `src/typechecker/` (`const-fold.js` 1, `constants.js` 4, `expressions.js` 4, `init-order.js` 1, `operand-text.js` 1; `statements.js` only constructs synthetic `1`), `src/lower/` (`bounds.js` 1, `functions.js` 2), `src/backend/js/` (`expressions.js` 4, `statements.js` 3), `src/backend/wasm/` (`emit-exprs.js` 14, `emit-stmts.js` 7, remaining `8` files `13` checks = `9` realized-literal-sensitive + `4` `STRING`-only controls), `test/unit/compiler/assign-order.test.js:21`. Critical traps when `expr` keeps its original `.kind`: (1) `_checkExpr` must dispatch on `realizedLitOf(expr)` before `switch` or L361 infinite-loops on `Ident`; (2) `genExpr` (`js/expressions.js`) and `emitBasicLit` (`wasm/emit-exprs.js`) must read `litKind`/`value` from `lit = realizedLitOf(node) ?? node` while keeping original `node` for `Info` lookups (`typeOf`, `constOf`, `is64Bit`); (3) `_isAddressableExpr` (`js/expressions.js:1295`) must unwrap `realizedLitOf` before `case "Ident":` or `nil`/`true`/`false` become addressable; (4) `_renameIdentNode` (`js/index.js:895`) must return early on `realizedLitOf` so `true`/`false` are not wrapped as `true$`/`false$`; (5) `_emitRawExpr` (`wasm/emit-exprs.js:317,331`) must check `litOf(expr)` before `BinaryExpr`/`UnaryExpr` folding and `Ident` local-const emission | Direct read & non-parser `BasicLit` probe across `src/` and `test/unit/` on `fb1929ae` |
| Site 3 (unary `-0` `expr.op = "+"`) | `src/typechecker/expressions.js:881` (`_foldNegativeZeroLiteral`) mutates `expr.op = "+"` on `-0` / `-0.0`. Readers distinguishing `"-"` vs `"+"`: `src/typechecker/expressions.js:902`, `src/typechecker/constants.js:321` (`_evalConst`), `src/typechecker/const-fold.js:659` (`foldExpr`), `src/backend/js/expressions.js:620-622,1522` (`complexConstNeg`, `_genUnaryExpr`), `src/backend/wasm/boundary.js:550` (`literalConst`), `src/backend/wasm/emit-exprs.js:1937,1945,1959` (`emitUnaryExpr`), `src/backend/wasm/globals.js:281` (`_collectPackageGlobals`), `src/backend/wasm/stdlib/simd.js:470,484-486` (`_constIntValue`, `_getConstFloatValue`). Passing controls: `js/expressions.js:557` (`isSignedLit`) and `js/statements.js:138` (`isReusableIndex`) treat `"-"` and `"+"` identically | `.op === "-"` / `"+"` probe across `src/` on `fb1929ae` |
| Site 7 (struct `elem.key.name = elem.key._fieldName`) | `src/typechecker/expressions.js:4001-4003` (`_checkStructKeyedElems`) mutates `elem.key.name = elem.key._fieldName`. Readers of `KeyValueExpr` `key.name`: `src/typechecker/expressions.js:4003`, `src/backend/js/expressions.js` (`6` sites: L3870, 3894, 3929, 4192, 4250, 4301), `src/backend/wasm/emit-exprs.js:682`. Passing controls: `src/lower/ownership.js` and `src/backend/wasm/emit-stmts.js` never read `key.name` | `.key.name` probe across `src/` on `fb1929ae` |

---

## Approach

### 1. Architecture & Design Decisions
- **Add → Dual-write → Migrate by layer → Drop (Tasks 1–12):**
  - Task 1 adds the `7` per-kind rewrite `Map`s (`programTargets`, `arraySizes`, `expandedStructs`, `resolvedRecvs`, `realizedLits`, `normalizedOps`, `resolvedFieldKeys`) and camelCase accessors to `src/typechecker/info.js`.
  - Tasks 2–11 dual-write each mechanism in `src/typechecker/` and migrate every verified reader strictly one layer per task (splitting WASM `BasicLit` into `emit-exprs.js` + `emit-stmts.js` vs the remaining `8` tiny 1–3-check files).
  - Task 12 drops all `8` temporary in-place mutations in `src/typechecker/` and deletes the temporary `ARRAY_SIZE_EXPRS` `WeakMap` in `src/typechecker/resolve.js`.
- **Explicit `null` override for `programTargets`:** `hasProgramTarget(p)` distinguishes an explicit `null` override (invalid `//gofront:target`) from absence (`undefined`), so readers never fall back to the original invalid `p.target` string.
- **Metadata identity rule for `realizedLits`:** The payload stored in `realizedLits` (`{ kind: "BasicLit", litKind, value, raw }`) is NOT registered in `Info.types` / `Info.consts` / `Info.is64Bits`. Every consumer unwraps `const lit = info?.realizedLitOf(node) ?? node;` for `lit.kind` / `lit.litKind` / `lit.value` / `lit.raw` while continuing to pass the original AST `node` to `Info` lookups (`typeOf(node)`, `constOf(node)`, `is64Bit(node)`).
- **`CodeGen._typeInfo` adapter:** Expose `realizedLitOf: (n) => this.info?.realizedLitOf(this._infoNode(n))` (Task 8) and `expandedStructOf` / `resolvedRecvOf` if needed by any `src/lower/` helper invoked from `CodeGen`, keeping cached `PackageCache` `unit.info` immutable.

### 2. Invariants & Safety Bounds
- Byte-identical compiler output at every commit (`GOFRONT_OUTPUT_SNAPSHOT=verify npm test` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`).
- Zero in-place mutations for Sites 1–3, 7, and 9–12 remain in `src/typechecker/` after Task 12.
- `npm run check` (Biome, `scripts/check-layers.js`, Sentrux) passes on every commit.

### 3. Edge Cases & Error Handling
- When `info.hasProgramTarget(p)` is `true` and `info.programTargetOf(p)` is `null`, readers must return `null` rather than falling back to `p.target`.
- Recursion guard in `src/typechecker/expressions.js` (`_checkExpr` / `_checkIdent`): when `Object.assign(expr, { kind: "BasicLit", ... })` is removed in Task 12, `expr.kind` remains `"Ident"`. `_checkExpr` MUST check `const lit = this.info.realizedLitOf(expr); if (lit) return this._checkBasicLit(expr, lit);` (or dispatch on `(lit ?? expr).kind`) BEFORE `switch (expr.kind)` so `return this._checkExpr(expr, scope)` does not recurse infinitely into `_checkIdent`.
- `Ident`-branch traps for `true`/`false`/`nil` (Site 2) and arbitrary-kind traps for realized complex constants (Site 1): `_isAddressableExpr` (`js/expressions.js`), `_renameIdentNode` (`js/index.js`), `_emitRawExpr` (`wasm/emit-exprs.js`), and `_evalConst` (`typechecker/constants.js`) MUST check `realizedLitOf` before matching `Ident` / `BinaryExpr` / `UnaryExpr`.
- `monomorph.js` cloning (Task 6): when specializing generic `genDecl` (`type S[T any] Base`), copy `workingInfo?.expandedStructOf(genDecl)` onto `monoTypeDecl.type` (cloned) and copy `recvPointer` from `workingInfo?.resolvedRecvOf(m)` onto `monoMethod` so `monoChecker.checkAll(progs)` receives the expanded struct and canonical receiver.
- Skip files that only construct synthetic `BasicLit` objects (`src/typechecker/statements.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/natives.js`, `src/backend/wasm/variadic.js`).

---

## Implementation Tasks

- [ ] Task 1: Add structural rewrite `Map`s and accessors for Sites 1–3, 7, and 9–12 to `src/typechecker/info.js`
  - Files: `src/typechecker/info.js`, `test/unit/compiler/side-tables-json.test.js`
  - Spec:
    - Add `7` per-kind `Map` fields (`programTargets`, `arraySizes`, `expandedStructs`, `resolvedRecvs`, `realizedLits`, `normalizedOps`, `resolvedFieldKeys`) and camelCase accessors:
      - `hasProgramTarget(p)` (`Boolean(p && this.programTargets.has(p))`), `programTargetOf(p)`, `setProgramTarget(p, target)` (stores `null` explicitly — do NOT delete on `null`, only ignore `!p` or delete on `target === undefined`).
      - `arraySizeOf(node)` / `setArraySize(node, sizeNode)`
      - `expandedStructOf(decl)` / `setExpandedStruct(decl, structNode)`
      - `resolvedRecvOf(decl)` / `setResolvedRecv(decl, recv)` (`{ recvType, recvPointer }`)
      - `realizedLitOf(node)` / `setRealizedLit(node, lit)` (`{ kind: "BasicLit", litKind, value, raw? }`)
      - `normalizedOpOf(node)` / `setNormalizedOp(node, op)`
      - `resolvedFieldKeyOf(keyNode)` / `setResolvedFieldKey(keyNode, name)`
    - Value setters (other than `setProgramTarget`) delete on `v === null || v === undefined`. Do not modify callers in this task.
  - Test: `test/unit/compiler/side-tables-json.test.js` — round-trip all `7` accessors, `cloneWithRemap`, `mergeFrom`, and explicit `null` distinction (`hasProgramTarget(p) === true` & `programTargetOf(p) === null` after `setProgramTarget(p, null)`)
  - Done when: `node test/unit/run.js compiler/side-tables-json.test.js` and `npm run check` pass
- [ ] Task 2: Sites 9 & 12 (`p.target`, `ArrayType.size`) — dual-write in `src/typechecker/` and migrate `src/typechecker/` and `src/lower/go-type-name.js`
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/lower/go-type-name.js`
  - Spec:
    - Site 9 (`src/typechecker/index.js`): dual-write `this.info.setProgramTarget(p, null)` alongside temporary `p.target = null` (dropped in Task 12); update L936 to `const targetOf = (p) => (this.info.hasProgramTarget(p) ? this.info.programTargetOf(p) : p.target); const pTarget = programs.map(targetOf).find(Boolean);`.
    - Site 12 (`src/typechecker/resolve.js`): in `_resolveArrayTypeNode(node, scope)`, dual-write `this.info.setArraySize(node, foldedSizeNode)` alongside temporary `node.size = foldedSizeNode` (dropped in Task 12, along with `ARRAY_SIZE_EXPRS`); consult `const sz = this.info.arraySizeOf(node) ?? node.size;` when computing the resolved array type's numeric `size`.
    - Exact old → new signature in `src/lower/go-type-name.js`: `goTypeName(t, specialized = null, qualifyNames = false, override = null)` → `goTypeName(t, specialized = null, qualifyNames = false, override = null, info = null)` (forwarding `info` in recursive `go`), reading `const sz = info?.arraySizeOf(t) ?? t.size;` in `case "ArrayType":`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: checker and `go-type-name.js` consult `Info` for Sites 9 and 12, and snapshot + `npm run check` pass
- [ ] Task 3: Sites 9 & 12 — migrate `src/backend/js/` and `src/backend/wasm/` readers
  - Files: `src/backend/js/expressions.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/index.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/types.js`
  - Spec:
    - Site 9 (`p.target` readers — helper `const targetOf = (p) => (info?.hasProgramTarget(p) ? info.programTargetOf(p) : p.target)`):
      - `src/backend/wasm/boundary.js`: exact old → new signature `exportedGenericStructs(progs)` → `exportedGenericStructs(progs, info = null)` (L586; caller in `src/backend/wasm/index.js:341` passes `info`), and `collectBoundaryMeta` (L629 via `mod.info ?? mod.checker?.info`).
      - `src/backend/wasm/index.js` (L438 via `resolvedInfo`) and `src/backend/wasm/module-emitter.js` (L214 via `this.info`).
    - Site 12 (`ArrayType.size` readers):
      - `src/backend/js/expressions.js`: in `zeroValueForTypeNode` `case "ArrayType":` (L4660), read `const sz = this.info?.arraySizeOf(this._infoNode(typeNode)) ?? typeNode.size; const n = Number(sz?.value ?? 0) || 0;`; at L2846 pass `this._typeInfo` (or `this.info`) to `goTypeName(expr.type, null, false, null, this.info)` (note `this._infoNode` on `expr.type` if patched).
      - `src/backend/wasm/boundary.js` (L190 `case "ArrayType":`): read `size: (mod?.info ?? mod?.checker?.info)?.arraySizeOf(t) ?? t.size` (thread `mod` or `info` into the AST-type normalizer).
      - `src/backend/wasm/globals.js` (L137 `_arrayShape(t, checker)`): read `const sz = checker?.info?.arraySizeOf(t) ?? t.size; const size = typeof sz === "number" ? sz : Number(sz?.value);`.
      - `src/backend/wasm/types.js` (L688 `goTypeKey(t, checker, seen)`): read `const szNode = checker?.info?.arraySizeOf(t) ?? t.size; const sz = typeof szNode === "number" ? szNode : (szNode?.value ?? t.len ?? "");`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `4` WASM `p.target` readers and all `5` backend `ArrayType.size` readers consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 4: Sites 10 & 11 (generic-struct `TypeDecl.type` expansion & alias `MethodDecl.recvType`/`recvPointer`) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/index.js`, `src/typechecker/init-order.js`
  - Spec:
    - Site 10 (`src/typechecker/index.js` `_expandGenericStructDefs`): dual-write `this.info.setExpandedStruct(d, cloned)` alongside temporary `d.type = cloned` (dropped in Task 12); update `_typeDeclBlocked` (L1473) and `collectType` (L1885, L1903) to consult `this.info.expandedStructOf(decl) ?? decl.type`.
    - Site 11 (`src/typechecker/index.js` `_canonicalizeAliasReceiver`): dual-write `this.info.setResolvedRecv(decl, { recvType, recvPointer })` alongside temporary `decl.recvType = ...` / `decl.recvPointer = true` (dropped in Task 12); add helper `_recvOf(decl) { return this.info.resolvedRecvOf(decl) ?? decl; }` and migrate all `16` post-canonicalize `decl.recvType` / `decl.recvPointer` reads in `src/typechecker/index.js` (`_buildCollectFuncScope`, `_receiverTypeParams`, `_registerMethodDecl`, `_checkMethodDecl`, `_bindSignature`, `_methodReceiverType`, `_injectGenericReceiverTypeParams`).
    - In `src/typechecker/init-order.js` (L206): read `const recv = info?.resolvedRecvOf(d) ?? d; const t = recv.recvType?.name ?? recv.recvType?.base?.name;` (using `info` threaded in `01-prep/02` Task 5).
  - Test: `node test/unit/run.js language/init-order.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: checker and `init-order.js` consult `Info` for Sites 10 and 11, and snapshot + `npm run check` pass
- [ ] Task 5: Sites 10 & 11 — migrate `src/lower/` and `src/link/wasm.js` readers
  - Files: `src/lower/index.js`, `src/lower/globals.js`, `src/lower/reachability.js`, `src/lower/bounds.js`, `src/lower/json-codecs.js`, `src/lower/ownership.js`, `src/link/wasm.js`
  - Spec:
    - Update every post-check `TypeDecl.type` (Site 10) and `MethodDecl.recvType`/`recvPointer` (Site 11) reader across these `7` files to consult `info?.expandedStructOf(d) ?? d.type` and `info?.resolvedRecvOf(d) ?? d` (skip `src/link/type-names.js`, which runs before `TypeChecker`):
      - `src/lower/index.js`: L101 (`(info?.resolvedRecvOf(d) ?? d).recvType?.name`) and L122 (`(info?.expandedStructOf(d) ?? d.type)?.kind === "StructType"`).
      - `src/lower/globals.js`: thread `info` from `computeGlobalAnalysis` into `buildCallGraph(progs, info)` (L225–226), `buildCachedGlobalsMap(..., info)`, and `getGlobalsToCache(..., info)` (L310–311) to read `(info?.resolvedRecvOf(d) ?? d).recvType?.name`.
      - `src/lower/bounds.js` (L515): read `(info?.resolvedRecvOf(decl) ?? decl).recvPointer`.
      - `src/lower/json-codecs.js` (L1488): read `(checker.info?.resolvedRecvOf(d) ?? d).recvType?.name`.
      - `src/lower/ownership.js` (L865): read `(info?.resolvedRecvOf(fnDecl) ?? fnDecl).recvType`.
      - `src/lower/reachability.js` (L200, L417, L523, L600, L686): read `resolvedRecvOf` for `MethodDecl` and `expandedStructOf` for `TypeDecl` using per-unit/stdlib `info`.
      - `src/link/wasm.js` (L327): thread `info` into the decl key formatter (or read `(info?.resolvedRecvOf(decl) ?? decl).recvType?.name`).
  - Test: `node test/unit/run.js compiler/lower.test.js compiler/link.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all lowering and `link/wasm.js` readers consult `Info` for Sites 10 and 11, and snapshot + `npm run check` pass
- [ ] Task 6: Sites 10 & 11 — migrate `src/backend/js/` and `src/backend/wasm/` readers
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/wasm/index.js`, `src/backend/wasm/emit.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/monomorph.js`, `src/backend/wasm/prescan.js`, `src/backend/wasm/boundary.js`
  - Spec:
    - JS backend:
      - `src/backend/js/index.js`: add helpers `_typeDeclType(d) { return this.info?.expandedStructOf(this._infoNode(d)) ?? d.type; }` and `_methodRecv(d) { return this.info?.resolvedRecvOf(this._infoNode(d)) ?? d; }` (also expose `expandedStructOf` / `resolvedRecvOf` on `this._typeInfo` for `src/lower/` calls); update all `3` `TypeDecl.type` sites (L357, L796–800, L1106) and all `16` `MethodDecl.recvType`/`recvPointer` sites.
      - `src/backend/js/expressions.js`: update the `2` `MethodDecl` sites (L2380 `decl.recvType.name`, L3336 `decl?.recvPointer`; leave L2016/2018/2058 untouched — they read call-target descriptors, not `MethodDecl`).
    - WASM backend:
      - `src/backend/wasm/index.js` (L406–408), `src/backend/wasm/emit.js` (L982): read `(info?.resolvedRecvOf(d) ?? d).recvType` / `.recvPointer`.
      - `src/backend/wasm/module-emitter.js` (L206, L212): read `const dt = this.info?.expandedStructOf(d) ?? d.type;` for `dt?.kind === "StructType"` and `dt.fields`.
      - `src/backend/wasm/prescan.js` (L312–317, L440): read `const dt = checker?.info?.expandedStructOf(d) ?? d.type;` (L440 via `mod.info ?? mod.checker?.info`).
      - `src/backend/wasm/boundary.js` (L591 `exportedGenericStructs`, L634 `collectBoundaryMeta`): read `(info?.expandedStructOf(d) ?? d.type)?.kind === "StructType"`.
      - `src/backend/wasm/monomorph.js`: read `workingInfo?.resolvedRecvOf(d) ?? d` at all `MethodDecl` checks (L38–39, L242, L901–905, L932–934, L1081–1083, L1109–1111); when cloning `genDecl` into `monoTypeDecl` (L985), if `const exp = workingInfo?.expandedStructOf(genDecl)` exists set `monoTypeDecl.type = cloneAst(exp, ...)` so `monoChecker` sees the expanded struct; when cloning `m` into `monoMethod` (L1010), copy `recvPointer` from `workingInfo?.resolvedRecvOf(m) ?? m`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all JS and WASM backend readers consult `Info` for Sites 10 and 11, and snapshot + `npm run check` pass
- [ ] Task 7: Sites 1 & 2 (realized `BasicLit`) — dual-write and migrate `src/typechecker/`
  - Files: `src/typechecker/constants.js`, `src/typechecker/expressions.js`, `src/typechecker/const-fold.js`, `src/typechecker/init-order.js`, `src/typechecker/operand-text.js`
  - Spec:
    - Dual-write `this.info.setRealizedLit(node, { kind: "BasicLit", litKind: lit.litKind, value: lit.value, raw: undefined })` in `_realizeComplexNode` (`src/typechecker/constants.js:663`) and `this.info.setRealizedLit(expr, { kind: "BasicLit", litKind, value })` for `true`/`false`/`nil` (`src/typechecker/expressions.js:358`) alongside temporary in-place mutations (dropped in Task 12).
    - **Recursion guard (`src/typechecker/expressions.js`):** in `_checkExpr(expr, scope)`, check `const lit = this.info.realizedLitOf(expr);` BEFORE `switch (expr.kind)` and handle realized `BasicLit` directly (using `lit.litKind`/`lit.value`), so `return this._checkExpr(expr, scope)` at L361 does NOT infinite-loop into `case "Ident":` once Task 12 drops `Object.assign(expr, ...)`. Also unwrap `this.info.realizedLitOf(...) ?? ...` at L879, L2746, and L4172.
    - `src/typechecker/constants.js`: in `_evalConst` (L315), check `const lit = this.info.realizedLitOf(expr); if (lit) return constFromLit(lit);` BEFORE `switch (expr.kind)` (so realized complex `BinaryExpr`/`ImagLit`/`Ident` and `true`/`false`/`nil` fold as `BasicLit`); unwrap `realizedLitOf` at L158, L648, and L711.
    - `src/typechecker/const-fold.js`: exact old → new signature `foldConstExpr(expr, resolve)` → `foldConstExpr(expr, resolve, info = null)` (threading `info` into `foldExpr(expr, resolve, info)`, unwrapping `const node = info?.realizedLitOf(expr) ?? expr;` before `switch (node?.kind)`); update `src/typechecker/resolve.js` callers in Task 11 or pass `this.info` here (`const-fold.js` defaults `info = null` cleanly).
    - `src/typechecker/init-order.js` (L364): unwrap `(info?.realizedLitOf(v) ?? v)?.kind === "BasicLit"`.
    - `src/typechecker/operand-text.js`: thread optional `info = null` into `exprText(node, info = null)` (reading `const n = info?.realizedLitOf(node) ?? node;` so realized complex nodes with `raw: undefined` print their realized value identically in diagnostics, and `operandKind` passes `info`).
    - Skip `src/typechecker/statements.js` (only constructs synthetic `1`, zero `BasicLit` checks).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: `realizedLitOf` is dual-written, all `5` checker files consult `Info` without recursion loops, and snapshot + `npm run check` pass
- [ ] Task 8: Sites 1 & 2 — migrate `src/lower/`, `src/backend/js/`, and `test/unit/compiler/assign-order.test.js`
  - Files: `src/lower/bounds.js`, `src/lower/functions.js`, `src/backend/js/index.js`, `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `test/unit/compiler/assign-order.test.js`
  - Spec:
    - `src/lower/bounds.js` (L560 `isNil`, thread `info`) and `src/lower/functions.js` (L224, L228 `isDeferConstant`): unwrap `const lit = info?.realizedLitOf(arg) ?? arg;` before checking `lit.kind === "BasicLit"`.
    - `src/backend/js/index.js`:
      - Add `_litOf(node) { return this.info?.realizedLitOf(this._infoNode(node)) ?? node; }` and expose `realizedLitOf: (n) => this.info?.realizedLitOf(this._infoNode(n))` on `this._typeInfo`.
      - In `_renameIdentNode(node)` (L895): return `node` immediately if `this.info?.realizedLitOf(this._infoNode(node))` is truthy so `true`/`false`/`nil` are never needlessly wrapped as `true$`/`false$`.
    - `src/backend/js/expressions.js`:
      - **Metadata identity rule (`genExpr` L797):** compute `const lit = this._litOf(expr);` before `switch (lit.kind)`: inside `case "BasicLit":`, read `lit.litKind` and `lit.value` from `lit`, while continuing to pass the ORIGINAL `expr` to `this.info?.constOf(this._infoNode(expr))`, `this._typeOf(expr)`, `this.info?.is64Bit(this._infoNode(expr))`, and `this._gen64BitFoldedConst(expr, ...)`.
      - **`Ident`-branch trap (`_isAddressableExpr` L1295):** compute `const lit = this._litOf(e);` before `switch (lit.kind)` so `true`/`false`/`nil` do NOT hit `case "Ident":` and return `true`.
      - Migrate `_isNilLiteral` (L5334), L658 (`this._litOf(expr)`), and standalone `isSignedLit(e, info = null)` (L558; caller at L929 passes `this._typeInfo`).
    - `src/backend/js/statements.js`: unwrap `info?.realizedLitOf(e) ?? e` in standalone `isStableIndex` (L61) and `isReusableIndex` (L130) (using `info` threaded in `01-prep/05` Task 6), and `this._litOf(n)` in `isConst` (L1403).
    - `test/unit/compiler/assign-order.test.js` (L21): update `isConst` to `(checker.info.realizedLitOf(n) ?? n).kind === "BasicLit" || checker.info.typeOf(n)?.kind === "untyped"`.
  - Test: `node test/unit/run.js compiler/assign-order.test.js` and `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: lowering, JS backend, and `assign-order.test.js` consult `realizedLitOf` (preserving original `node` for `Info` metadata lookups), and snapshot + `npm run check` pass
- [ ] Task 9: Sites 1 & 2 — migrate `BasicLit` checks in `src/backend/wasm/emit-exprs.js` (`14` checks) and `src/backend/wasm/emit-stmts.js` (`7` checks)
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit-stmts.js`
  - Spec:
    - Add helper `litOf(node) { return this.info?.realizedLitOf(node) ?? node; }` on `FunctionEmitter` (`emit-exprs.js` / `emit-stmts.js` readers).
    - **Metadata identity & `_emitRawExpr` trap (`src/backend/wasm/emit-exprs.js`):**
      - In `_emitRawExpr` (L317–342): compute `const lit = this.litOf(expr);` BEFORE `BinaryExpr`/`UnaryExpr` folding (L317) and `Ident` local-const check (L331), pass `this.info` to `foldConstExpr(expr, ..., this.info)` (L321), switch on `lit.kind`, and pass the ORIGINAL `expr` to `this.emitBasicLit(expr, targetWasmType)` (L341).
      - Inside `emitBasicLit(node, targetWasmType)` (L1730): compute `const lit = this.litOf(node);`, reading `this.typeOf(node)` from `node` and `lit.litKind` / `lit.value` from `lit`.
      - In `emitUnaryExpr` (L1945): `const oLit = this.litOf(operand); if (op === "-" && oLit.kind === "BasicLit") { ... this.setType({ ...oLit, value: `-${oLit.value}` }, this.typeOf(operand)) }`.
      - Migrate all remaining `BasicLit` checks in `emit-exprs.js` (`14` total: L92, 105, 279, 340, 1375, 1410, 1573, 1945, 2293, 2294, 2350, 2868, 2988, 3054) and `emit-stmts.js` (`7` total: L583, 607, 1142, 4055, 4080, 4094, 4127).
    - Before/after example: `if (expr.kind === "BasicLit" && expr.litKind === "NIL")` → `const lit = this.litOf(expr); if (lit.kind === "BasicLit" && lit.litKind === "NIL")`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `21` `BasicLit` checks in `emit-exprs.js` (14) and `emit-stmts.js` (7) consult `realizedLitOf` (preserving original `node` in `emitBasicLit`), and snapshot + `npm run check` pass
- [ ] Task 10: Sites 1 & 2 — migrate `BasicLit` checks in the remaining `8` WASM files (`13` checks total)
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/index.js`, `src/backend/wasm/method-expr.js`, `src/backend/wasm/prescan.js`, `src/backend/wasm/stdlib/simd.js`, `src/backend/wasm/types.js`
  - Spec:
    - Exact per-file classification (`13` checks total — unwrap via `const lit = info?.realizedLitOf(node) ?? node`):
      - Realized-literal-sensitive (`NIL`/`BOOL`/`INT`/generic `BasicLit`, `9` checks): `boundary.js` (1: L554 `literalConst`, pass `meta._mod.info ?? meta._mod.checker?.info`), `globals.js` (2: L282, L294, plus pass `info` to `foldConstExpr(entry.expr, resolve, info)` at L50), `method-expr.js` (1: L176 `NIL`), `prescan.js` (1: L38 `NIL`), `types.js` (1: L1065 `BOOL` via `checker.info`), `src/backend/wasm/stdlib/simd.js` (3: L458, L463, L479 via `this.info`).
      - `STRING`-only controls (`4` checks, wrap uniformly for consistency): `prescan.js` (1: L235 `STRING`), `emit-builtins.js` (1: L840 `STRING`), `index.js` (2: L1388, L1408 `STRING`).
      - Skip files that only construct synthetic `BasicLit` objects (`module-emitter.js`, `monomorph.js`, `natives.js`, `variadic.js`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all `13` remaining WASM `BasicLit` checks consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 11: Sites 3 & 7 (unary `-0` `expr.op` & struct `elem.key.name`) — dual-write in `src/typechecker/expressions.js` and migrate all verified readers
  - Files: `src/typechecker/expressions.js`, `src/typechecker/constants.js`, `src/typechecker/const-fold.js`, `src/typechecker/resolve.js`, `src/backend/js/expressions.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/globals.js`, `src/backend/wasm/stdlib/simd.js`
  - Spec:
    - Dual-write in `src/typechecker/expressions.js`: `this.info.setNormalizedOp(expr, "+")` in `_foldNegativeZeroLiteral` (L881, Site 3) and `this.info.setResolvedFieldKey(elem.key, elem.key._fieldName)` in `_checkStructKeyedElems` (L4002, Site 7) alongside temporary AST writes (dropped in Task 12).
    - Migrate every verified Site 3 (`normalizedOpOf`) reader:
      - `src/typechecker/expressions.js` (L902 in `_checkUnaryExpr`), `src/typechecker/constants.js` (L321 in `_evalConst`: `const op = this.info.normalizedOpOf(expr) ?? expr.op;`), `src/typechecker/const-fold.js` (L659 in `foldExpr`: `const op = info?.normalizedOpOf(node) ?? node.op;`), and `src/typechecker/resolve.js` (L726, L731: pass `this.info` to `foldConstExpr`).
      - `src/backend/js/expressions.js`: in `complexConstNeg` (L620–622, using `info` threaded in `01-prep/04` Task 3) and `_genUnaryExpr` (L1522: `const rawOp = this.info?.normalizedOpOf(this._infoNode(expr)) ?? expr.op;`).
      - `src/backend/wasm/emit-exprs.js` (`emitUnaryExpr` L1937: `const op = this.info?.normalizedOpOf(expr) ?? expr.op;`), `src/backend/wasm/boundary.js` (`literalConst` L550: `(info?.normalizedOpOf(node) ?? node.op) === "-"`), `src/backend/wasm/globals.js` (L281: `(info?.normalizedOpOf(litNode) ?? litNode.op) === "-"`), and `src/backend/wasm/stdlib/simd.js` (L470, L484–486 via `this.info?.normalizedOpOf(...)`).
    - Migrate every verified Site 7 (`resolvedFieldKeyOf`) reader:
      - `src/typechecker/expressions.js` (L4003: `const keyName = this.info.resolvedFieldKeyOf(elem.key) ?? elem.key.name;`).
      - `src/backend/js/expressions.js` (`6` sites: L3870, L3894, L3929, L4192, L4250, L4301 — helper `_fieldKeyName(key) { return this.info?.resolvedFieldKeyOf(this._infoNode(key)) ?? key.name; }`).
      - `src/backend/wasm/emit-exprs.js` (L682: `map.set(this.info?.resolvedFieldKeyOf(elem.key) ?? elem.key.name, elem.value)`).
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`
  - Done when: all verified unary `-0` and struct field-key readers consult `Info`, and snapshot + `npm run check` pass
- [ ] Task 12: Drop temporary in-place AST mutations for Sites 1–3, 7, and 9–12 and retire `ARRAY_SIZE_EXPRS` in `src/typechecker/`
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`, `src/typechecker/constants.js`, `src/typechecker/expressions.js`
  - Spec:
    - Remove all `8` in-place AST mutations (`p.target = null` in `index.js`, `node.size = ...` in `resolve.js`, `d.type = cloneStructTypeNode(target)` in `index.js`, `decl.recvType = ...` / `decl.recvPointer = true` in `index.js`, `_realizeComplexNode` `node.kind`/`litKind`/`value`/`raw` writes in `constants.js`, `delete expr.name` + `Object.assign(expr, { kind: "BasicLit", ... })` in `expressions.js`, `expr.op = "+"` in `expressions.js`, and `elem.key.name = elem.key._fieldName` in `expressions.js`).
    - Delete the temporary module-level `ARRAY_SIZE_EXPRS` `WeakMap` and its reads/writes from `src/typechecker/resolve.js` (added in `01-prep/06` Task 12 solely to survive `node.size = ...` mutation on `ParseCache` AST nodes; now `node.size` is never mutated).
    - Verification check: `grep -rnE 'p\.target\s*=\s*null|node\.size\s*=|ARRAY_SIZE_EXPRS|d\.type\s*=\s*cloneStructTypeNode|decl\.recv(Type|Pointer)\s*=|node\.kind\s*=\s*"BasicLit"|delete expr\.name|expr\.op\s*=\s*"\+"|elem\.key\.name\s*=' src/typechecker/ | wc -l` prints `0`.
  - Test: `GOFRONT_OUTPUT_SNAPSHOT=verify npm test`, `GOFRONT_OUTPUT_SNAPSHOT=verify npm run build`, and run the verification check above
  - Done when: verification check prints `0`, Sites 1–3, 7, and 9–12 live exclusively in `Info`, and unit + example snapshots and `npm run check` pass
