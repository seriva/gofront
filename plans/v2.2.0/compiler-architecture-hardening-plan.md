# Compiler Architecture Hardening — Design Plan

**Version:** v2.2.0  
**Status:** Draft  
**Related:** Predecessor: v2.0.0 plans (`incremental-builds`, `wasm-struct-types`, `js-dead-code-elimination`); Siblings: [post-2.0-cleanup-plan.md](post-2.0-cleanup-plan.md) (owns dead methods/exports, shared predicates `isExported`/`isVoid`/`methodOf`/`mentionsTypeParam`, WASM bucket-probe/copy-loop extraction, and `test/unit/` consolidation), v2.1.0 [tooling-dts-templ-plan.md](../v2.1.0/tooling-dts-templ-plan.md) (owns `filesSignature` ctime), v2.1.0 [checker-generics-and-scopes-plan.md](../v2.1.0/checker-generics-and-scopes-plan.md) (owns `check-baseline.txt` `R8`/`R9`), v2.1.0 [wasm-backend-fixes-plan.md](../v2.1.0/wasm-backend-fixes-plan.md) (defers `v128Conv` and `compileWasmModule` here). Cross-plan order: Phase 5 Task 5.2 and `post-2.0-cleanup-plan.md` Task 2.2 both rewrite `emitMapSet`; `post-2.0-cleanup-plan.md` runs first (roadmap v2.2.0 order: correctness-fixes → test-suite-hardening → post-2.0-cleanup → this plan → compiler-pipeline-and-ir), so Task 5.2 builds on its `_emitMapBucketProbe` (see Invariants). Reviewed 2026-12-02 (`/bs-plan review`): JS BigInt root moved to the constant emitter, Phase 2 reordered around the live `userEmitter.memo`, `make` aliasing siblings added. Split 2026-12-04: former Phase 4 (JS `make` freshness, 64-bit constants) moved to [correctness-fixes-plan.md](correctness-fixes-plan.md); later phases renumbered.  
**Release note:** Fixes package-cache keys that could be identical for two different packages, and hardens internal compiler isolation, package-cache immutability and memory use, and WebAssembly emitter structure; no language or CLI changes.  

---

## Goal

Close the verified internal compiler-quality blind spots left after v2.0.0 that are not owned by v2.1.0 correctness plans or by [post-2.0-cleanup-plan.md](post-2.0-cleanup-plan.md): eliminate per-compile module-level mutable state, harden `PackageCache` immutability/hashing and `userEmitter.memo` memory bounds, remove ad-hoc JSON AST cloning, dead `._*` tags, and in-place `.kind` mutations in the WASM linker, replace `JSON.stringify` WASM type keying with a canonical `wasmTypeKey` helper, decompose the 4 largest WASM monoliths (`compileWasmModule`, `emitRangeForStmt`, `addBoundaryHelpers`, `emitMapSet`), and zero out all 8 Biome warnings while promoting unused-symbol lint rules to errors.

An empirical audit on `main` (`e1a5cef5`, 2026-12-02) showed that several items from the 2026-11-22 idea seed are already handled elsewhere: `printing` in `src/typechecker/types.js:768` already uses `try/finally`, `filesSignature` ctime is owned by v2.1.0 `tooling-dts-templ-plan.md` Task 3.2, and the 87 follow-up items from 2026-11-22 were already triaged into v2.1.0 plans. Probing sibling paths uncovered four additional module-level counters (`recvCounter`, `defargCounter`, `fwdCounter`, `iterStateCounter`), five dead write-only `._*` AST properties, a real `summaryHash` comma-collision bug, unguarded `Map`/`Set` writes under `freezePackageCache(true)`. The two live JS miscompilation roots the same audit found (`make` element aliasing, float-spelled 64-bit constants) moved to [correctness-fixes-plan.md](correctness-fixes-plan.md).

**Done means:**
- Zero per-compile module-level mutable state remains in `src/backend/wasm/boundary.js`, `src/backend/wasm/method-expr.js`, `src/lower/functions.js`, and `src/lower/range.js`, verified by sequential/re-entrant compile tests in `test/unit/wasm/boundary.test.js`, `test/unit/wasm/closures.test.js`, and `test/unit/compiler/lower.test.js`.
- `freezeUnit` throws on `Map.prototype.{set,delete,clear}` and `Set.prototype.{add,delete,clear}` (idempotently across repeated freezes), `summaryHash` has no comma-framing collision and deterministic `Map`/`Set` ordering, and `userEmitter.memo` is a bounded `LruMemo` outside the frozen graph, under `test/unit/compiler/package-cache.test.js`, `test/unit/compiler/reachability-user.test.js`, and the existing frozen-cache builds in `test/unit/compiler/ast-reusability.test.js`.
- All 7 `JSON.stringify` WASM type-key/equality sites use `wasmTypeKey` / `wasmSigKey` / `wasmTypesEqual` (`test/unit/wasm/encode.test.js`), and each of the 4 decomposed WASM monoliths (`compileWasmModule`, `emitRangeForStmt`, `addBoundaryHelpers`, `emitMapSet`) delegates to focused helpers under 200 lines with `sentrux check && sentrux gate` passing.
- `npm run check` passes with `Found 0 warnings` and `biome.json` enforces `noUnusedImports`, `noUnusedVariables`, and `noUnusedFunctionParameters` as `"error"`, and `npm test && npm run test:e2e` passes with zero regressions.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Eliminate per-compile module-level mutable state; harden `PackageCache` freezing/hashing and `userEmitter.memo`; targeted AST hygiene (replace `JSON.parse(JSON.stringify)`, delete 5 dead write-only `._*` tags, replace `link/wasm.js` in-place `.kind` mutations with node-replacing rewrites); replace WASM `JSON.stringify` type keys with `wasmTypeKey`; decompose the 4 WASM monoliths; clear all 8 Biome warnings and promote unused-symbol rules to `"error"` | `v128Conv`, `recvCounter`/`bundled`, `defargCounter`/`fwdCounter`/`iterStateCounter`; `deepFreeze` `Map`/`Set` guards, `summaryHash`, `userEmitter.memo` LRU; `_expandGenericStructDefs` clone, `_liftedName`/`_returnType`/`_sharedElem`/`_genericType`/`_rhsTypes`, `dequalifyBundledRefs`/`lowerStdlibRefs`; `wasmTypeKey`; `compileWasmModule`, `emitRangeForStmt`, `addBoundaryHelpers`, `emitMapSet`; 8 Biome warnings + `biome.json` | |
| **In scope: target-specific** | WASM backend owns `v128Conv`, `method-expr` context, `wasmTypeKey`, and the 4 monolith decompositions | `src/backend/wasm/{boundary,method-expr,types,module-emitter,emit,index,emit-stmts,emit-maps}.js` | |
| **Excluded: owned by other plans** | Do not duplicate work scheduled in v2.1.0 or v2.2.0 sibling plans | `filesSignature` ctime (v2.1.0 `tooling-dts-templ-plan.md` Task 3.2); `check-baseline.txt` `R8`/`R9` (v2.1.0 `checker-generics-and-scopes-plan.md`); dead methods/exports, shared predicates, WASM bucket-probe/copy-loop extraction, and `test/unit/` consolidation (v2.2.0 `post-2.0-cleanup-plan.md`); JS `make` zero-value freshness and 64-bit constant emission + BigInt string patches (v2.2.0 `correctness-fixes-plan.md`); 2 fresh PR #361/#362 items in `plans/follow-ups.md` (require `/bs-plan follow-ups` user triage) | Prevents merge conflicts and double-scheduling across parallel milestone plans |
| **Excluded: deferred** | Keep typechecker in-place `.kind` mutations (`expressions.js`, `constants.js`, `assignability.js`), cross-stage `._*` side-table migration, `TypeChecker`/`CodeGen`/`FunctionEmitter` mixin class-splitting & string dispatch tables (`STMT_GEN_DELEGATE`), comment-sentinel chunk assembly (`/*__GOFRONT_USER:...*/`), and residual unowned `check-baseline.txt` language-correctness roots (`W1`, `builtin-complex-operands` `real`/`imag`, `R12` `min(Tcomparable)`, `conv:ptr:error,error`) out of this plan | 6 typechecker `.kind =` sites; 105 live cross-stage `._*` properties; 62–83 `this.*` mixin fields and 9 `this[m](...)` dispatch tables; `check-baseline.txt` residual roots | User decisions (2026-12-02): AST/IR redesign and mixin splitting need a dedicated architectural plan (and removing `STMT_GEN_DELEGATE` risks Sentrux coupling/CC regressions); residual fuzz baseline correctness bugs belong in a post-v2.1.0 correctness pass once v2.1.0 shrinks the baseline |

---

## Verified Gaps & Baseline Audit

**Baseline (`main` `e1a5cef5`, 2026-12-02):**
- `src/`: 79,984 lines (`src/backend/wasm/` 27,362, `src/typechecker/` 17,172, `src/backend/js/` 13,573, `src/lower/` 7,360, `src/cli/` 4,037, `src/parser/` 2,865, `src/link/` 2,252).
- Functions ≥ 120 lines: 36 (top 4 in `src/backend/wasm/`: `compileWasmModule` 877L, `emitRangeForStmt` 706L, `addBoundaryHelpers` 576L, `emitMapSet` 534L).
- Non-`this` `._*` properties written across `src/`: 192 distinct (105 cross-stage, 5 write-only dead).
- Sentrux quality: `5796` (baseline `5824`, coupling `0.02`, 0 cycles, 0 god files, 177 layered files OK).
- Biome (`npm run check`): 8 warnings across 5 files (5 in `src/`, 3 in `test/unit/`); `biome.json` does not elevate unused-symbol rules to `"error"`.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| **Root: module-level-compile-state** | `v128Conv = { from: null, to: null }` is a module-level singleton mutated inside `addBoundaryHelpers` and read by `fromExt`/`toExt`; never reset for non-SIMD modules or on throw, risking cross-compile func-index leakage. | Source inspection: `src/backend/wasm/boundary.js:916,931,944,1022,1036` |
| **Root: module-level-compile-state** | `let recvCounter = 0; let bundled = null;` are module-level globals mutated in `desugarMethodExprs`; `bundled` is never cleared on return or when `assertForwardable` throws, retaining the failed compile's package map. | Source inspection: `src/backend/wasm/method-expr.js:64-65,324,375-378` |
| **Root: module-level-compile-state** | Sibling lowering counters `let defargCounter = 0`, `let fwdCounter = 0`, and `let iterStateCounter = 0` live at module scope and rely on entry resets (`resetIterStateCounter()` in `lower/index.js:93`) instead of per-call context state. | Top-level `let` scan over `src/`: `src/lower/functions.js:30,55,388,404`; `src/lower/range.js:7,11,59`; `src/lower/index.js:28,93` |
| **Control (passing): module-level-compile-state** | `printing` `Set` in `src/typechecker/types.js:768` already wraps `literalTypeStr` in `try { ... } finally { printing.delete(t); }`. Process-unique ID counters (`nextPkgId`, `nextDeclId`, `stdlibIds`) and `WeakMap`/`WeakSet` memos are intentionally process-scoped or GC-safe. | Source inspection: `src/typechecker/types.js:768-779`; top-level mutable scan |
| **Root: package-cache-integrity** | `deepFreeze` calls `Object.freeze(value)` on `Map` and `Set` instances, which freezes own properties only — `.set()`, `.add()`, `.delete()`, and `.clear()` still silently mutate cached `exportedSymbols`/`exportedTypes` collections under `freezePackageCache(true)`. | Active probe (`freezeUnit({ m: new Map([["a",1]]), s: new Set(["x"]) })`): `u.m.set("b", 2)` → `threw: false, size: 2`; `u.s.add("y")` → `threw: false, size: 2` (`src/link/package-cache.js:122-135`) |
| **Root: package-cache-integrity** | `summaryHash` joins unescaped string tokens with `out.join(",")`, causing real SHA-1 collisions when a string contains `,`; its `Map` key sort comparator `String(a) < String(b) ? -1 : 1` never returns `0` on equality; and `Set` entries serialize in insertion order. | Active probe (`summaryHash`): `exportedSymbols` `[["A","x,sB,sy"]]` vs `[["A","x"],["B","y"]]` → identical SHA-1 `be4563e76da28fba7280499a0948240e07832a96` (`src/link/package-cache.js:247-300`) |
| **Root: package-cache-integrity** | `userEmitter.memo` is an unbounded `Map` stored on cached package units, growing without limit across reachability-set churn in long-lived `gofront dev` sessions. It is also the **only** live write into the frozen unit graph: `userEmitter()` returns a plain object, so `deepFreeze` reaches `memo` through `unit.emitter`. | Source inspection: `src/link/user-js.js:30-44,144,170`. Review probe (2026-12-02): simulated the Task 2.1 guard (stubs installed only from `deepFreeze`) and ran the `ast-reusability.test.js` `SHARED_APP` frozen-cache build ×2 on `js`/`both`/`wasm` → every target fails `internal compiler error: Cannot mutate frozen Map` at `userJs (src/link/user-js.js:170)`; logging-only variant → 5 writes, all at `user-js.js:170`, no other site. Control: unpatched → `ok` ×3 |
| **Root: package-cache-integrity** | Sibling: the same `Map` is reached by more than one `deepFreeze` call (each call starts a fresh `seen` set, e.g. `freezeStdlibPackage` then `freezeUnit`), so a non-idempotent guard throws `TypeError: Cannot redefine property: set` on the second freeze. | Review probe (2026-12-02): guard via `Object.defineProperty` on every frozen `Map`/`Set` → first failure `Cannot redefine property: set` on an already-frozen 2-entry `Map` (`lo`,`hi`) during the first build; adding `!Object.isFrozen(v)` before installing stubs clears it |
| **Root: ad-hoc-ast-rewrites** | `_expandGenericStructDefs` uses `JSON.parse(JSON.stringify(target))` to clone a `StructType` AST node, which would choke on `BigInt` values or circular `_type` references on an annotated AST. Latent: no compile path reproduces it today. | Source inspection: `src/typechecker/index.js:1160-1165`. Review probe (2026-12-02): `compileDir` of `type Node struct{ Next *Node; A [1 << 3]int; V int64 }`, then add `b.go` with `type S[T any] Node` and rebuild (cached annotated `a.go` AST) → `ok` on `js`/`both`/`wasm` |
| **Root: ad-hoc-ast-rewrites** | 5 write-only `._*` properties are written onto AST nodes with 0 reads anywhere in `src/` or `test/`: `_liftedName`, `_returnType`, `_sharedElem`, `_genericType`, `_rhsTypes`. | Cross-stage `._*` inventory + `grep -rnE` over `src/ test/`: `src/backend/wasm/index.js:427`, `src/typechecker/index.js:2226`, `src/typechecker/expressions.js:1593`, `src/typechecker/resolve.js:809`, `src/typechecker/statements.js:173,257,294` |
| **Root: ad-hoc-ast-rewrites** | `dequalifyBundledRefs` and `lowerStdlibRefs` mutate `SelectorExpr` nodes into `Ident` nodes in place via `delete node.expr; delete node.field; node.kind = "Ident"` instead of replacing the parent slot with a clean `Ident` node. | `.kind =` & `delete` scan: `src/link/wasm.js:166-170,298-322` |
| **Root: wasm-json-type-keys** | 7 sites across `src/backend/wasm/` use `JSON.stringify` for `wType` dedup cache keys and type equality (`sameTypes`), which is object-key-order sensitive and repeatedly serializes `{ kind: "ref", nullable, typeIndex/heapType }` descriptors. Latent hazard, not a live bug: all 38 ref-descriptor literals in `src/backend/wasm/` use the same `kind, nullable, …` key order. | `grep -rn "JSON\.stringify" src/backend/wasm/`: `src/backend/wasm/emit.js:45,1424`; `src/backend/wasm/module-emitter.js:536,566,792,839,1035` (other hits — `method-expr.js:182`, `emit.js:379`, `monomorph.js:1048`, error messages, `boundary.js` glue text — key AST/code or emit strings, not `wType`s, and stay). Review grep (2026-12-02): `kind: "ref", nullable` ×38, no other key order |
| **Root: wasm-monolith-functions** | Top 4 functions in `src/` are WASM backend monoliths ranging from 534 to 877 lines, mixing unrelated emission stages in a single body. | Function-length audit over `src/`: `compileWasmModule` (`src/backend/wasm/index.js:326-1202`, 877L), `emitRangeForStmt` (`src/backend/wasm/emit-stmts.js:2385-3090`, 706L), `addBoundaryHelpers` (`src/backend/wasm/boundary.js:995-1570`, 576L), `emitMapSet` (`src/backend/wasm/emit-maps.js:632-1165`, 534L) |
| **Root: biome-unused-warnings-unforced** | `npm run check` currently emits 8 Biome warnings (5 in `src/`, 3 in `test/unit/`); `biome.json` relies on `preset: "recommended"` defaults where unused imports/vars/params are warnings instead of errors. | `npm run check` output (`e1a5cef5`): `emit-builtins.js:15,736`, `assignability.js:5,400,1843`, `range-assign.test.js:8`, `slices.test.js:122`, `simd.test.js:796`; `biome.json:30-41` |

---

## Approach

### 1. Architecture & Design Decisions
- **Per-invocation context objects over module-level globals (Phase 1):**
  - `addBoundaryHelpers` creates `const v128Conv = { from: null, to: null }` locally (populated by `addSimdBoundaryHelpers` when `needs.simd` is set) and passes it to `fromExt`/`toExt`.
  - `desugarMethodExprs(node, bundledPackages)` allocates `const ctx = { recvCounter: 0, bundled: bundledPackages }` and threads `ctx` through `desugar`/`rewrite`/`methodValueLit`/`isStdlibFuncValue`.
  - `normalizeDefers` threads `ctx.defargCounter = 0`; `splitForwardedTuples` threads `const ctx = { fwdCounter: 0 }`; `lower()` passes `{ iterStateCounter: 0 }` into `desugarIteratorRanges` and deletes the exported `resetIterStateCounter()`.
- **Collection-safe freezing, unambiguous hashing, and bounded memos (Phase 2):**
  - `userEmitter.memo` becomes an `LruMemo` class instance (first, Task 2.1). `deepFreeze` already stops at non-plain prototypes (`FROZEN_PROTOTYPES`, "class instances … stay as they are"), so the one intentionally shared mutable cache on a stored unit leaves the frozen graph by construction instead of by a special case in `deepFreeze`. Rejected: a `deepFreeze` key exemption for `memo` (couples the cache module to user-js layout) and a module-level `WeakMap<emitter, Map>` (splits unit state across two owners).
  - `deepFreeze` defines non-configurable, non-writable throwing stubs for `set`/`delete`/`clear` on frozen `Map` instances and `add`/`delete`/`clear` on frozen `Set` instances (e.g. `throw new TypeError("Cannot mutate frozen Map/Set")`) right before `Object.freeze(value)`, **only when `!Object.isFrozen(value)`**: separate `deepFreeze` calls each start a fresh `seen` set and reach shared `Map`s again, and redefining a non-configurable stub throws `Cannot redefine property`. Because `Object.freeze` runs on the instance after `defineProperties`, neither mutators nor own properties can be overwritten.
  - `summaryHash` replaces `out.join(",")` with length-prefixed framing fed directly into `createHash("sha1")` (or token-framed `${tag}${len}:${payload}`), fixes the `Map` sort comparator to `sa < sb ? -1 : sa > sb ? 1 : 0`, and sorts `Set` elements by their serialized token before hashing so `Set` iteration order never affects cache keys.
  - `LruMemo` (`src/link/user-js.js`, `get`/`set`/`size`, `MAX_USER_JS_MEMO = 64`) wraps a private `Map`, refreshes hits via delete+re-insert (`Map` insertion order), and evicts the oldest entry when `size >= MAX_USER_JS_MEMO`.
- **Targeted AST hygiene without cross-stage churn (Phase 3):**
  - `_expandGenericStructDefs` replaces `JSON.parse(JSON.stringify(target))` with a dedicated `cloneStructTypeNode(node)` helper that clones raw parser AST nodes (`StructType`, field entries, nested type nodes) while skipping any `_*` semantic annotations, so it is immune to `BigInt` values and cyclic `_type` pointers.
  - The 5 verified write-only `._*` properties (`_liftedName`, `_returnType`, `_sharedElem`, `_genericType`, `_rhsTypes`) are deleted cleanly.
  - `dequalifyBundledRefs` and `lowerStdlibRefs` (`src/link/wasm.js`) adopt parent-slot node replacement (returning a fresh `{ kind: "Ident", name, _type, _line, _col, ... }` node from a recursive rewriter, matching `src/backend/wasm/method-expr.js`'s pattern) instead of `delete` + `.kind = "Ident"`.
- **Canonical WASM type keys & monolith decomposition (Phases 4–5):**
  - `wasmTypeKey(t)` in `src/backend/wasm/types.js` maps `"i32"`→`"i32"`, `number`→`"#<n>"`, `{ kind: "ref", nullable, typeIndex, heapType }`→`ref?(<id>)` / `ref(<id>)` (order-independent on keys, canonicalizing `Boolean(t.nullable)`). Companion helpers `wasmSigKey(params, results)` and `wasmTypesEqual(a, b)` replace all 7 `JSON.stringify` sites in `module-emitter.js` and `emit.js`.
  - Monolith decompositions keep all extracted helpers in the same file (or existing module) so Sentrux layer boundaries, file count, and coupling stay unchanged or improve:
    - `boundary.js`: `addBoundaryHelpers` → `addSimdBoundaryHelpers`, `addAggregateBoundaryHelpers`, `addCallableAndGlobalBoundaryHelpers`.
    - `index.js`: `compileWasmModule` → `collectModuleDecls`, `prescanModuleImports`, `registerModuleFuncs`, `emitModuleBodies`, `emitModuleBoundary`.
    - `emit-stmts.js`: `emitRangeForStmt` → `_emitRangeIntForStmt`, `_emitRangeStringForStmt`, `_emitRangeMapForStmt`, `_emitRangeSeqForStmt`.
    - `emit-maps.js`: `emitMapSet` → `_emitMapGrowEntries`, `_emitMapGrowAndRehashBuckets`, `_emitMapInsertEntry` (composably preserves any shared bucket-probe helper introduced by `post-2.0-cleanup-plan.md`).
- **Biome hygiene & enforcement (Phase 6):**
  - Clear all 8 current warnings, then set `correctness.noUnusedImports`, `correctness.noUnusedVariables`, and `correctness.noUnusedFunctionParameters` to `"error"` in `biome.json`.

### 2. Invariants & Safety Bounds
- **Sentrux layer order strictly preserved:** `cli(0) → support(1) → backend(2) → lower(3) → typechecker(4) → parser(5) → lexer(6) → types(7)`. No new cross-layer or cross-backend imports. `sentrux check && sentrux gate` must pass with zero degradation at every phase.
- **Zero new dependencies:** pure Node.js ESM only.
- **`PackageCache` freeze safety:** `deepFreeze` must still skip shared type singletons (`sharedObjects()`) and non-plain class instances (live checker scopes), and must not break any existing cached-compile test when `freezePackageCache(true)` is enabled (`test/unit/compiler/package-cache.test.js` runs under strict freeze verification).
- **WASM binary validity:** every decomposed WASM emitter must emit byte-equivalent or `WebAssembly.validate`-passing modules with identical runtime behavior across all existing `test/unit/wasm/` and `test/e2e/` suites.
- **No overlap with `post-2.0-cleanup-plan.md`:** its Task 2.2 lands before this plan, so Phase 5 Task 5.2 keeps the `_emitMapBucketProbe` helper intact and extracts only the growth/rehash/insert sections of `emitMapSet`.
- **Frozen-cache reuse stays green:** the existing `ast-reusability.test.js` "frozen default-cache units serve later builds" tests (`js`/`both`/`wasm`) must pass after every Phase 2 task; they are the regression gate for Task 2.2's guard.

### 3. Edge Cases & Error Handling
- **Frozen `Map`/`Set` iteration and reads:** Overriding `set`/`add`/`delete`/`clear` on frozen `Map`/`Set` instances must leave all read operations (`get`, `has`, `size`, `keys`, `values`, `entries`, `forEach`, `[Symbol.iterator]`) completely functional.
- **`summaryHash` cycles & mixed key types:** `summaryHash` already tracks object cycles via `ids.get(v)` (`#${seen}`). Length-prefixed tokens must distinguish types (`s` string, `n` number, `b` boolean, `I` bigint, `ref` cycle back-reference, `null`, `undefined`, structural open/close markers) so `{ a: "1" }` never collides with `{ a: 1 }` or a cycle reference.
- **`desugarMethodExprs` throwing `assertForwardable`:** Passing `ctx` by argument ensures an exception leaves zero lingering module-level state to be cleaned up.
- **`biome.json` `noUnusedFunctionParameters`:** Existing intentional unused parameters (such as callback parameters or interface-shaped methods) should use a leading `_` prefix where Biome accepts it, or remove truly dead parameters when all callers can be updated cleanly.

---

## Implementation Tasks

### Phase 1: Eliminate per-compile module-level mutable state
- [ ] Task 1.1: Move `v128Conv` off module scope in `src/backend/wasm/boundary.js`
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js` (failing test written first: compile a SIMD module with `v128` boundary exports followed by a non-SIMD module and a second SIMD module with a different import count in the same process, asserting valid WASM and expected results; also verify `v128Conv` is no longer a module-level mutable object)
  - Done when: `const v128Conv = { from: null, to: null }` at module scope is removed, `v128Conv` is created per `addBoundaryHelpers` call and passed to `fromExt`/`toExt`, and `node test/unit/run.js wasm/boundary.test.js wasm/simd.test.js` + `npm run check` pass.
- [ ] Task 1.2: Replace module-level `recvCounter` and `bundled` in `src/backend/wasm/method-expr.js` with per-call context
  - Files: `src/backend/wasm/method-expr.js`
  - Test: `test/unit/wasm/closures.test.js` (failing test written first: trigger `assertForwardable` error on a stdlib callback value in WASM, then compile a separate valid WASM program using method values and assert clean compilation and identical deterministic output across repeated compiles)
  - Done when: `let recvCounter` and `let bundled` are removed from module scope, `desugarMethodExprs` passes a fresh `{ recvCounter: 0, bundled: bundledPackages }` context through its helpers, and `node test/unit/run.js wasm/closures.test.js wasm/generics.test.js` + `npm run check` pass.
- [ ] Task 1.3: Replace module-level lowering counters (`defargCounter`, `fwdCounter`, `iterStateCounter`) with per-call contexts
  - Files: `src/lower/functions.js`, `src/lower/range.js`, `src/lower/index.js`
  - Test: `test/unit/compiler/lower.test.js` (failing test written first: verify `range.js` no longer exports `resetIterStateCounter`, and repeated `lower()` calls on identical programs with `defer`, forwarded tuples, and range-over-func produce byte-identical lowered temp names)
  - Done when: Zero module-level `let *Counter` globals remain in `src/lower/`, all three counters live on per-call context objects, and `node test/unit/run.js compiler/lower.test.js wasm/defer_recover.test.js` + `npm run check` pass.

### Phase 2: Package cache immutability, canonical hashing & bounded memo
- [ ] Task 2.1: Make `userEmitter.memo` a bounded `LruMemo` class instance
  - Files: `src/link/user-js.js`
  - Test: `test/unit/compiler/reachability-user.test.js` (failing test written first: drive `userEmitter` through > 64 distinct reachability-set keys on one cached unit and assert `unit.emitter.memo.size <= 64`, while the most recently accessed keys remain cached hits; and assert `Object.getPrototypeOf(unit.emitter.memo) !== Map.prototype` so `deepFreeze` leaves it live)
  - Done when: `userEmitter()` returns `memo: new LruMemo(MAX_USER_JS_MEMO)` (cap 64, LRU eviction), `userJs` uses `memo.get`/`memo.set`, and `node test/unit/run.js compiler/reachability-user.test.js compiler/dce-funcs.test.js compiler/ast-reusability.test.js` + `npm run check` pass.
- [ ] Task 2.2: Guard `Map` and `Set` mutators in `deepFreeze` (idempotently)
  - Files: `src/link/package-cache.js`
  - Test: `test/unit/compiler/package-cache.test.js` (failing tests written first: (1) `freezeUnit` on an object holding a `Map` and a `Set` → `.set()`/`.delete()`/`.clear()` and `.add()`/`.delete()`/`.clear()` throw `TypeError` while `.get()`, `.has()`, `.size`, and iteration still work; (2) `freezeUnit` twice on two objects sharing one `Map` does not throw `Cannot redefine property`)
  - Done when: `deepFreeze` installs mutator stubs only on not-yet-frozen `Map`/`Set` instances before `Object.freeze`, the `ast-reusability.test.js` frozen default-cache tests pass on `js`/`both`/`wasm` (no `Cannot mutate frozen Map` from `userJs`), and `node test/unit/run.js compiler/package-cache.test.js compiler/ast-reusability.test.js` + `npm run check` pass.
- [ ] Task 2.3: Fix `summaryHash` length-prefixed framing, `Map` sort comparator, and deterministic `Set` order
  - Files: `src/link/package-cache.js`
  - Test: `test/unit/compiler/package-cache.test.js` (failing tests written first: (1) `exportedSymbols` `new Map([["A", "x,sB,sy"]])` vs `new Map([["A", "x"], ["B", "y"]])` produce distinct hashes (identical today), and `reachedTypes` `["a,sb"]` vs `["a", "b"]` likewise; (2) a `Set` with entries inserted in order `["b", "a"]` vs `["a", "b"]` produces the same hash (different today); (3) `Map` keys with equal string forms sort without comparator violations)
  - Done when: `summaryHash` uses length-prefixed framing, a 3-way `Map` comparator returning `0` on equality, and deterministic `Set` ordering, and `node test/unit/run.js compiler/package-cache.test.js` + `npm run check` pass.

### Phase 3: Targeted AST hygiene — clone helper, dead `._*` tags & WASM link rewrites
- [ ] Task 3.1: Replace `JSON.parse(JSON.stringify(target))` in `_expandGenericStructDefs` and remove dead `decl._returnType`
  - Files: `src/typechecker/index.js`
  - Test: `test/unit/types/generics.test.js` (failing test written first: no compile path reaches the hazard today (review probe: cached-AST rebuild passes), so build the case directly — parse `type Base struct{ Next *Base; N int64 }` and `type S[T any] Base`, attach a cyclic `_type` and a `BigInt` `_const` to the `Base` `StructType` node, then call the checker's `_expandGenericStructDefs(decls)` → no `Converting circular structure to JSON` / `Do not know how to serialize a BigInt`, the clone has no `_*` keys, and it shares no node objects with `Base`; also assert `decl._returnType` is undefined after checking)
  - Done when: Zero `JSON.parse(JSON.stringify(...))` calls remain in `src/`, `_expandGenericStructDefs` uses a structural `StructType` AST clone helper, `decl._returnType` is removed, and `node test/unit/run.js types/generics.test.js` + `npm run check` pass.
- [ ] Task 3.2: Remove remaining dead write-only checker `._*` tags (`_sharedElem`, `_genericType`, `_rhsTypes`)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`, `src/typechecker/statements.js`
  - Test: `test/unit/compiler/ast-reusability.test.js` (failing test written first: compile a program exercising shared buffer indexing, generic type refs, comma-ok assignments, and multi-value assignments, and assert none of `_sharedElem`, `_genericType`, or `_rhsTypes` appear on the checked AST)
  - Done when: All writes to `_sharedElem`, `_genericType`, and `_rhsTypes` are removed, `grep` confirms 0 occurrences in `src/`, and `node test/unit/run.js types/ compiler/ast-reusability.test.js` + `npm run check` pass.
- [ ] Task 3.3: Convert `link/wasm.js` in-place `.kind =` + `delete` rewrites to parent-slot node replacement and remove dead `_liftedName`
  - Files: `src/link/wasm.js`, `src/backend/wasm/index.js`
  - Test: `test/unit/compiler/link.test.js` (failing test written first: call `lowerStdlibRefs` and linked WASM compilation on bundled cross-package calls, stdlib generic calls, and `json.NewDecoder` stream calls, asserting the original `SelectorExpr` node objects are not mutated in place and replaced with clean `Ident` nodes without leftover `expr`/`field` keys; also assert `_liftedName` is not written)
  - Done when: Zero `.kind =` and `delete node.expr`/`delete node.field` mutations remain in `src/link/wasm.js`, `_liftedName` is removed from `src/backend/wasm/index.js`, and `node test/unit/run.js compiler/link.test.js wasm/` + `npm run check` pass.

### Phase 4: Canonical WASM type keys & `addBoundaryHelpers` / `compileWasmModule` decomposition
- [ ] Task 4.1: Add `wasmTypeKey`, `wasmSigKey`, and `wasmTypesEqual` and replace all 7 `JSON.stringify` WASM type-key sites
  - Files: `src/backend/wasm/types.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/emit.js`
  - Test: `test/unit/wasm/encode.test.js` (failing unit tests written first for `wasmTypeKey`, `wasmSigKey`, and `wasmTypesEqual`: primitive strings, numeric valtypes, nullable vs non-nullable `typeIndex` and `heapType` refs, and key-order independence `{ kind: "ref", nullable: true, typeIndex: 4 }` vs `{ typeIndex: 4, nullable: true, kind: "ref" }`)
  - Done when: All 7 `JSON.stringify` `wType` keying/comparison sites in `module-emitter.js` and `emit.js` use `wasmTypeKey`/`wasmSigKey`/`wasmTypesEqual`, `node test/unit/run.js wasm/` passes, and `npm run check` passes.
- [ ] Task 4.2: Decompose `addBoundaryHelpers` (576L) into per-category helper builders
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js` (verify SIMD, struct, anonymous struct, array, slice, map, closure, interface, shared buffer, error, and const/var boundary exports compile to valid WASM and pass all assertions)
  - Done when: `addBoundaryHelpers` is under 120 lines and delegates to `addSimdBoundaryHelpers`, `addAggregateBoundaryHelpers`, and `addCallableAndGlobalBoundaryHelpers`, and `node test/unit/run.js wasm/boundary.test.js wasm/simd.test.js` + `npm run check` pass.
- [ ] Task 4.3: Decompose `compileWasmModule` (877L) into its 5 pipeline stage helpers
  - Files: `src/backend/wasm/index.js`
  - Test: `test/unit/wasm/closures.test.js` and `test/unit/wasm/generics.test.js` (verify multi-function, closure-lifting, generic, interface-dispatch, and boundary-linked WASM modules pass `WebAssembly.validate` and produce identical output)
  - Done when: `compileWasmModule` is under 120 lines and delegates cleanly to `collectModuleDecls`, `prescanModuleImports`, `registerModuleFuncs`, `emitModuleBodies`, and `emitModuleBoundary`, and `node test/unit/run.js wasm/` + `npm run check` pass.

### Phase 5: Decompose `emitRangeForStmt` & `emitMapSet`
- [ ] Task 5.1: Decompose `emitRangeForStmt` (706L) into per-iterable emitters
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/arrays.test.js` and `test/unit/language/range-assign.test.js` (verify integer range incl. wide `i64`/`uint32`, UTF-8 string rune range, map range with nil-map/deleted-entry handling, shared-buffer range, and slice/array range with `break`/`continue`/labels and variable shadowing all pass)
  - Done when: `emitRangeForStmt` dispatches to `_emitRangeIntForStmt`, `_emitRangeStringForStmt`, `_emitRangeMapForStmt`, and `_emitRangeSeqForStmt` (each focused and under 200 lines), and `node test/unit/run.js wasm/ language/range-assign.test.js` + `npm run check` pass.
- [ ] Task 5.2: Decompose `emitMapSet` (534L) into growth, rehash, and entry-insertion helpers
  - Files: `src/backend/wasm/emit-maps.js`
  - Test: `test/unit/wasm/map-keys.test.js` (verify map insert, overwrite, growth past initial capacity, bucket rehash preserving insertion order, delete+reinsert via free list, and struct/array key copying on insert all pass `WebAssembly.validate` and runtime assertions)
  - Done when: `emitMapSet` is under 150 lines and delegates to `_emitMapGrowEntries`, `_emitMapGrowAndRehashBuckets`, and `_emitMapInsertEntry` (preserving any shared bucket-probe helper from `post-2.0-cleanup-plan.md`), and `node test/unit/run.js wasm/` + `npm run check` pass.

### Phase 6: Zero Biome warnings & promote unused-symbol rules to errors
- [ ] Task 6.1: Clear all 5 Biome warnings in `src/`
  - Files: `src/backend/wasm/emit-builtins.js`, `src/typechecker/assignability.js`
  - Test: `npm run check` (verify 0 Biome warnings in `src/`) and `node test/unit/run.js types/ wasm/`
  - Done when: Unused import `isComplex` and unused variable `func` in `emit-builtins.js`, and unused import `constValueText` and unused parameters `op`/`node` in `assignability.js` are resolved with zero warnings in `src/`.
- [ ] Task 6.2: Clear all 3 Biome warnings in `test/unit/`
  - Files: `test/unit/language/range-assign.test.js`, `test/unit/language/slices.test.js`, `test/unit/wasm/simd.test.js`
  - Test: `node test/unit/run.js language/range-assign.test.js language/slices.test.js wasm/simd.test.js` and `npm run check`
  - Done when: Unused import `assertJsProgramOutput`, useless escape `\"`, and `useMathMinMax` ternary warnings are cleared and `npx biome check .` reports `Found 0 warnings`.
- [ ] Task 6.3: Promote Biome unused-symbol rules to `"error"` in `biome.json`
  - Files: `biome.json`
  - Test: `npm run check` (plus negative probe confirming an unused import in a temporary file fails `npx biome check` with non-zero exit code)
  - Done when: `biome.json` sets `correctness.noUnusedImports`, `correctness.noUnusedVariables`, and `correctness.noUnusedFunctionParameters` to `"error"`, and `npm run check && npm test` passes with 0 warnings.
