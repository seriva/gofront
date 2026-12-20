# Built-in Values, Compiler Size & Stdlib Speed — Design Plan

**Version:** v2.3.0  
**Status:** Completed (2026-12-17)  
**Base branch:** main  
**Related:** Source: compiler audit 2026-12-14 on `main` `35ec5b33` (CPU profiles of every example build, `check example/...` and the `hybrid` warm rebuild; full-suite V8 coverage, 9,366/9,366 passing; duplicate-block, dead-export and function-length scans). Predecessor: [01-build-and-test-speed-plan.md](01-build-and-test-speed-plan.md) (its two deferred rows — cross-compile caching of emitted WASM and of stdlib lowering — are still deferred here, re-measured). Sibling: [02-follow-ups-2026-12-11-plan.md](02-follow-ups-2026-12-11-plan.md) (Draft; also edits `src/backend/wasm/emit-*.js` and `src/backend/js/expressions.js`: whichever plan runs second rebases Phases 3–5).  
**Release note:** Using a `gofront/simd` or `gofront/shared` function or method as a value (`f := v.Add`, `simd.F32x4.Add`, `b.Subarray`) now works on both targets instead of crashing, and `simd` members that need constant lane indexes are rejected with a clear error unless called directly. Cold builds are about 10% faster and `gofront check` about 15–20% faster.  

---

## Goal

Fix the two defects the audit found in how the built-in packages (`gofront/simd`, `gofront/shared`, the only non-Go-source packages left) are used as values, remove the stdlib work every cold build and every `check` repeats for nothing, and shrink `src/` by deleting duplicated and unreachable code — without changing any emitted output outside the two bug fixes.

Built-in members exist only as call-site intrinsics. A non-call use (function value, method value, method expression) either bypasses the checker's constant-lane rule (WASM internal compiler error or a silently wrong lane) or reaches a backend that has no code for it (JS `TypeError` at runtime, WASM ICE for `shared`). The Go-source stdlib is parsed and type-checked twice per package (a probe pass that only records which identifiers name package scope, then the real pass), costing 26–31% of every cold build; `gofront check` additionally generates the stdlib's JS text and throws it away. On the size side, `emitIncDecStmt` is a ~245-line fork of `_emitCompoundAssignBound`, 132 hand-written WASM `typeIndex` ref-type literals across 10 files repeat the same object shape, and ~150 lines are provably unreachable.

**Done means:**
- Zero regressions: `npm test`, `npm run test:e2e` and `npm run check` pass at every phase head.
- Byte-identical output for Phases 2–5: `for e in example/*/; do node src/index.js build "$e" -o "/tmp/sas/$(basename $e)"; done; sha256sum /tmp/sas/*/app.*` prints the same hashes on the phase base and head (recorded in each PR body). Phase 1 changes output only for programs that use a built-in member as a value (no example does; same hash check).
- Built-in members as values: the five constant-lane forms are rejected with a positioned error on `js`, `wasm` and `both`, and every other `simd`/`shared` function value, method value and method expression prints the same output on `js` and `wasm` (`test/unit/wasm/simd.test.js`, `test/unit/wasm/shared.test.js`).
- Speed, best of 5 on the same machine, base vs Phase 2 head (recorded in the Phase 2 PR body): `node src/index.js example/gom/src -o /tmp/sas-gom.js` ≥ 10% faster (base 710–761 ms); `node src/index.js check example/...` ≥ 15% faster (base 2,341–2,490 ms).
- Size: `git diff --shortstat main..feat/size-and-speed -- src/` shows ≥ 600 more deletions than insertions.

---

## Scope Rule & Boundary Matrix

A change is in scope when it fixes a built-in member used outside a direct call, removes work the stdlib or `check` path repeats without changing what it reports or emits, or deletes duplicated / unreachable `src/` code with byte-identical output.

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `const-lane-call-only`: one checker rule — a constant-lane member is valid only as the callee of a direct call (never as a value or method expression); any other use is a positioned error on every target (user decision 2026-12-14) | `simd.Shuffle`, `F32x4.Lane`/`WithLane`/`Swizzle`, `Mask32x4.Lane` as func value, method value (incl. through `*F32x4`), method expression (value or direct call) | |
| **In scope: core** | Root `builtin-members-call-only`: `_isStructOrNamedMethod` recognizes `shared` methods, and one target-independent lowering turns every built-in function value, method value, and method expression (value or direct call) into typed forwarding `FuncLit`s / direct method calls, so both backends only ever see direct calls | `simd.Splat` value, `v.Add`/`v.Sum`/`m.Bits` method values, `simd.F32x4.Add` & `shared.Float32.Subarray` method expressions (value & direct call), `b.Subarray` method value; replaces WASM `stdlibFuncLit` and JS `_genStdlibFuncValue` | |
| **In scope: core** | Root `stdlib-probe-pass`: Go-source stdlib names are mangled once, syntactically, by the same renamers local packages use (`renameTypeRefs` value/type modes), and each package and reached body is checked once | `buildStdlibPackage`, `installLazyBodies` (`src/link/stdlib.js`), `mangleStdlibAst` family (`src/link/pkg-names.js`), `_pkgRefs` (`src/typechecker/expressions.js`) | |
| **In scope: core** | Root `check-emits-stdlib-js`: check mode (`gofront check`, legacy `--check`) runs the stdlib reach (so stdlib body errors still surface) but generates no stdlib JS text | `spliceStdlibJs` → `stdlibJs` | |
| **In scope: core** | Root `incdec-compound-fork`: `x++`/`x--` go through the `x op= y` emitter with a step callback | `emitIncDecStmt`, `_emitCompoundAssignBound` (`src/backend/wasm/emit-stmts.js`) | |
| **In scope: core** | Root `double-map-scan`: `addMapHelperDecls` scans function bodies once | `src/backend/wasm/index.js:693` | |
| **In scope: core** | Root `inline-ref-literals`: one `refType()` constructor for WASM `typeIndex` ref value types | 132 `typeIndex` literals in 10 files under `src/backend/wasm/` (incl. `src/backend/wasm/stdlib/simd.js`); the 10 abstract `heapType` refs in `types.js` stay as-is | |
| **In scope: core** | Root `unreachable-paths`: delete code with zero callers or a guard that can never hold (each proven in Verified Gaps) | `isErrorType`, `WASM_STDLIB_MEMBERS` gate, `_rangeVarTypes`, `isSimpleIntRange` path, `sync.*` receiver intrinsics, WASM variadic/callback forwarder branches | |
| **Excluded: deferred** | Warm `wasm` rebuild speed (`gofront dev`): caching stdlib lowering/emission across rebuilds | `lower` ~15%, `emitModuleBodies` ~18%, `encodeModule` ~6% of a warm `hybrid` rebuild | Lowering numbers iterator state module-wide (`LowerResult.iterCtx`) and emission assigns module-wide type/func indices, so reuse needs relocatable IR — same reason as the predecessor's deferred rows. The cheap fixes were prototyped and measured within noise (below) |
| **Excluded: deferred** | Fusing the WASM pre-scans (`scanMapTypes`, `_someNode(_panicsWithValue)`, `_scanInterfaceCallNodes`, `_scanImportsInBody`) into one visitor | `collectModuleDecls`, `prescanModuleImports` | Scans interleave with `funcDecls` additions and registration order fixes type indices; ≤ 3% each. Not worth the byte-identity risk without the caching above |
| **Excluded: architectural** | Skipping user JS codegen or the WASM link/encode in check mode | `generateAll`, `linkWasmUnits`, `validateWasm` | User codegen reports warnings and the WASM backend reports target errors (e.g. method-expr forwarder, boundary rules) that only exist there |
| **Excluded: deferred** | Node module compile cache, AST walker primitive-skip | `module.enableCompileCache`, `forEachChild` | Measured: −20 ms startup only; no measurable change (V8 inlines the visitor) |
| **Excluded: deferred** | Untested-but-reachable branches (coverage gaps, not dead code) | `_emitDeferredSliceElemDst`, `_stepOutputWType`, `_funcMatches`, `renameTypeArray`/`renameTypeMap`, `_constraintHasTypeSet` recursion | Reachable in principle; deleting them could lose functionality. Belongs to test-coverage work |
| **Excluded: separate root** | `errors.As` with a target that does not implement `error` | `stdlib/errors` generated assertion | Logged in `plans/follow-ups.md` (2026-12-14) |

---

## Verified Gaps & Baseline Audit

All probes on `main` `35ec5b33`, 24-core machine, Node v25.2.0. Probe programs ran through `runProgram` (`test/unit/helpers.js`) from a `.probes/` script, or `node src/index.js` on a scratch dir.

### Root `const-lane-call-only` (checker enforces constant lanes only at direct calls)

`_checkSimdLaneArgs` (`src/typechecker/expressions.js:3277`) runs from `checkCall` only. A selector naming a lane member that is not a callee is never checked; WASM then reaches `_simdLaneConsts` (`src/backend/wasm/stdlib/simd.js:144`) with a non-constant, or the lane silently becomes 0.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `simd.Shuffle` func value | wasm: ICE `simd: lane index must be a constant in [0, 7]`; js: compiles and runs | `sh := simd.Shuffle; b := sh(a, a, 0, 1, 2, 3)` (`//gofront:target wasm` / `js`) |
| `F32x4.Swizzle` method value | wasm: ICE `… in [0, 3]` | `sw := a.Swizzle; _ = sw(0, 1, 2, 3)` |
| `F32x4.Lane` method value | wasm: **wrong result** `1`, want `2` (lane index ignored) | `a := simd.NewF32x4(1, 2, 3, 4); l := a.Lane; println(l(1))` |
| `F32x4.WithLane` method value | wasm: **wrong result** `14`, want `13` (wrote lane 0) | `w := a.WithLane; println(w(1, 5).Sum())` |
| `Mask32x4.Lane` method value | wasm: ICE `… in [0, 3]` | `m := a.Less(simd.NewF32x4(9, 0, 9, 0)); l := m.Lane; println(l(2))` |
| `simd.F32x4.Lane` method expression | wasm: compiles; result only coincidentally right for lane 0; direct call `simd.F32x4.Lane(a, 1)` sets `_genericOk = true` and wrongly checks `args[0]` (`a`) as a lane index | `le := simd.F32x4.Lane; println(le(a, 0))` → `1`; `simd.F32x4.Lane(a, 1)` → `lane index must be a constant integer` on `a` |
| Pointer receiver `*simd.F32x4` lane forms | `_isSimdType` does not unwrap `pointer`: `p := &a; l := p.Lane; println(l(1))` gives wrong result `1` on wasm; `(*simd.F32x4).Lane` crashes JS / ICEs wasm; `p.Lane(i)` returns `undefined` on JS / ICEs wasm | probed via `runProgram` on `js` and `wasm` |
| Control: direct call, variable lane | both targets: `Type error … lane index must be a constant integer in range [0, 3]` | `i := 1; println(a.Lane(i))` |
| Control: direct calls | wasm `20 2 13`, js `16 2` — correct | `println(a.Add(a).Sum(), a.Lane(1), a.WithLane(1, 5).Sum())` |
| Existing callee marker | `checkCall` sets `expr.func._genericOk = true` before checking its callee — the "only when called" marker the new rule reuses | `src/typechecker/expressions.js:2951` |

### Root `builtin-members-call-only` (built-in members have code only at call sites)

JS: `_genReceiverTypeCall` (`src/backend/js/expressions.js:3033`) handles `simd`/`shared` receivers only for calls; a method value falls through to `.bind`, a method expression to `recv.M(...args)` (or `simd.F32x4.Add(a, a)` → `ReferenceError: simd is not defined`), on a frozen array / typed array that has no such method. Checker: `_isStructOrNamedMethod` (`src/typechecker/expressions.js:875`) checks `struct` and `simd` but omits `shared`, so `b.Subarray` never gets `_isMethodValue` and `shared.Float32.Subarray` never gets `_isMethodExpr` (rejecting the receiver argument). WASM: `rewriteStdlibValue` (`src/backend/wasm/method-expr.js:335`) forwards package functions only; `shared` receiver methods are unhandled.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| simd method values (js) | `TypeError: Cannot read properties of undefined (reading 'bind')` for `a.Add`, `a.Sum`, `a.Lane`, `a.WithLane`, `a.Swizzle`, `m.Bits`, `m.Lane` | `f := a.Add; println(f(a).Sum())` etc., `target: "js"` |
| simd method expressions (js) | value: `TypeError: recv.Add is not a function` (also `Lane`); direct call `simd.F32x4.Add(a, a)`: `ReferenceError: simd is not defined` | `f := simd.F32x4.Add; println(f(a, a).Sum())`; `simd.F32x4.Add(a, a)` |
| `shared` method value & method expression | value: js `f is not a function`, wasm ICE `Cannot resolve struct for selector: Subarray`; method expr `shared.Float32.Subarray` (value or call): type error `Too many arguments: expected 2, got 3` on both targets (`_isStructOrNamedMethod` misses `shared`) | `var b = shared.NewFloat32(4)`; `f := b.Subarray`; `f := shared.Float32.Subarray`; `shared.Float32.Subarray(b, 1, 3)` |
| Controls (wasm) | `a.Add`/`a.Sum`/`simd.F32x4.Add` values → `20`/`10`/`20`; `m.Bits` → `5`; `simd.Splat` value → `12`; js `simd.Splat` value → `ok` | same programs, `target: "wasm"` |
| Controls: direct calls | `b.Subarray(1, 3)` → `2` on both; `sync.Once.Do` value → `1` on both (Go-source `sync`) | `.probes/sync-shared.mjs` |
| Forwarder needs | 61 built-in signatures (`setupSimdGlobals` + `setupSharedGlobals`): 0 variadic, 0 func/`any` params, 0 multi-result, 0 type parameters → WASM `variadicDispatch`/`operandCountBranch`/`tooManyOperands`/`intLit`/`MAX_FORWARDED_VARIADIC`/`assertForwardable` and JS's "too many arguments" branch are unreachable | `.probes/builtin-sigs.mjs`; `grep -c typeParam src/typechecker/stdlib/{simd,shared}.js` → `0 0` |
| Stdlib does not use built-ins | no file under `stdlib/` imports `gofront/simd` or `gofront/shared`, so a lowering in `prepareLoweredPrograms` never rewrites stdlib code | `grep -rln '"gofront/simd"\|"gofront/shared"' stdlib` → empty |
| Lowering entry | `prepareLoweredPrograms` runs on every root package before either backend (`src/compiler.js:1364`, `src/backend/js/index.js:561`) | read |
| Duplicate detectors | JS `hasTypeParamType` and WASM `hasTypeParam` test for type parameters by `JSON.stringify` and disagree (`"typeParam"` vs also `"typeparam"`); both exist only for this forwarder | `src/backend/js/expressions.js:575`, `src/backend/wasm/method-expr.js:184` |

### Root `stdlib-probe-pass` (each stdlib package is parsed and checked twice)

`buildStdlibPackage` (`src/link/stdlib.js:375`) runs `probeStdlibPackage` (parse + `checkAll` with `_pkgRefs` recording), then parses again, mangles via `mangleStdlibAst` from the recorded `file:line:col` refs, and checks again; `installLazyBodies` checks every reached body twice (probe clone, then mangled clone). Local packages already mangle colliding names before their single check with the syntactic renamers `mangleCollidingValues`/`mangleCollidingTypes` → `renameTypeRefs` (`src/lower/local-types.js:158`), which track local shadowing and decide composite-literal keys (`_fieldName` fallback).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Probe cost (exclusive timers, nested time subtracted) | probe pkg + probe bodies: simple 99+88 / 645 ms (29%), gom 96+85 / 598 (30%), preact 143+136 / 913 (31%), hybrid 139+123 / 1027 (26%) | `__timed` wrappers around `probeStdlibPackage`, `probe.checkBody`, real `checkBody` in a scratch copy |
| Prototype: single pass with the local-package renamers | byte-identical `app.js`/`app.wasm` for all 6 examples; full unit suite 9,272 pass, 14 fail — all environmental (copy lacked `plans/`, `docs/`, `.sentrux/`, `.git`; `test-helpers` eviction tests pass with `TMPDIR` outside the copy: 37/37) | scratch copy: owners pre-filled so `mangleCollidingTypes`/`mangleCollidingValues` rename every top-level name, one `checkAll`, `installLazyBodies` without probe |
| Prototype speed (best of 5) | simple 740→652 ms, gom 761→644, preact 1046→948, hybrid 1189→1077 (−9…−15%); `check example/...` 2501→2368 | `node src/index.js example/<ex>/src -o …` |

### Root `check-emits-stdlib-js` (check mode builds and discards stdlib JS)

`checkPackages` → `runCompile(…, { checkTests: true })` → `compileFiles` → `finishStdlibJs` → `spliceStdlibJs` (`src/link/stdlib.js:511`), which calls `stdlibJs` → `new CodeGen(…).generateAll` per spliced package. The output is discarded by `checkPackages` (`src/cli/cli-core.js:587`); legacy `--check` passes `checkTests: checkOnly` (`src/cli/cli-core.js:1109`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Profile | `stdlibJs` 403.8 ms of 2,424 ms in `check example/...` (16.7%) | `node --cpu-prof src/index.js check example/...` |
| Prototype: `checkOnly` skips `stdlibJs`, reach unchanged | `check example/...` 2490→2186 ms (−12%), `check example/preact/src` 1107→979 ms; 11/11 packages OK | scratch copy, `!options.checkOnly` guard + `checkOnly: checkTests` in `runCompile` |
| Combined with single pass | `check example/...` 2341→1860 ms (−20.5%), gom build 710→618 ms (−13%) | same machine, best of 5 |
| Reach still runs | `reachOfBuild` is called before the splice loop, so a reached stdlib body that fails its lazy check still throws | `src/link/stdlib.js:523` (`const reach = reachOfBuild(...)`) |

### Root `incdec-compound-fork`, `double-map-scan`, `inline-ref-literals`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `emitIncDecStmt` fork | 244 lines (`src/backend/wasm/emit-stmts.js:3289`) duplicating `_emitCompoundAssignBound` (312 lines, `:2975`): `diff` of the two bodies differs only in the emitted step (`emitExpr(r)`+`emitBinaryOp` vs `_emitIncDecStep`), names (`l`/`expr`) and one temp's type | `diff <(sed -n 3030,3290p …) <(sed -n 3295,3535p …)` |
| Shared-index step | `++` on a shared element pushes `i32.const 1` for every non-float element; correct because shared buffers have no 64-bit kinds (`_sharedElemWType` → `f32`/`f64`/`i32`) | `src/backend/wasm/emit-shared.js:37` |
| Map types scanned twice | `addMapHelperDecls` scans every `funcDecls` body, then every `progs` decl — function bodies are the same objects; the second pass registered 0 new map types from `FuncDecl`/`MethodDecl` (hybrid + generic, closure, method, range-over-func programs); package-level decls without initializers still need it | `MAPSCAN second-pass new types: total=0 fromFuncDecls=0` (6 programs) |
| Map-scan skip alone | warm `hybrid` 150.7–155.6 → 148.4–153.6 ms (with stdlib-copy `lowerRefs` skip): within noise; kept as a cleanup, not a speed claim | `node test/perf/dev-rebuild.js --only hybrid --runs 30`, alternated ×3 |
| Ref literals | 132 `{ kind: "ref", nullable, typeIndex[, typeName] }` literals across 10 files: emit-exprs 34, emit-stmts 24 (incl. 1 shorthand `typeIndex`), emit-builtins 17, module-emitter 15, types 14, emit-maps 10, emit 9, boundary 6, emit-shared 2, stdlib/simd 1; plus 10 abstract `{ kind: "ref", nullable: true, heapType }` literals in `types.js` (kept as-is) | recursive scan over `src/backend/wasm/**/*.js` |
| `typeName` is WAT-only | `wasmTypeKey` reads `nullable` + `typeIndex` only | `src/backend/wasm/types.js:22` |

### Root `unreachable-paths`

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `isErrorType` | exported, zero callers; 7 comments say "see `isErrorType`" for the universe-`error` rename invariant | `grep -rn isErrorType src test scripts` |
| `WASM_STDLIB_MEMBERS` | `new Map()` never filled; the gate in `_namespaceMemberType` can never fire | `src/typechecker/types.js:242`, `src/typechecker/resolve.js:2641` |
| `_rangeVarTypes` | zero callers | `src/backend/js/statements.js:2321` |
| `isSimpleIntRange` | tests `kind === "IntLit"`, a kind nothing produces → always false; the plain-`for` branch of `_genIntRangeFor`, `_isSimpleIntRange` and `nodeAssigns` never run (user decision 2026-12-14: delete) | `grep -rn '"IntLit"' src` → only `src/lower/range.js:158`; `for i := range 10` emits the `__n0`/`__i0` form |
| `sync.*` receiver intrinsics | `recvName === "sync.Mutex"` etc. never matches (Go-source `sync` types are mangled); 20 lines never executed over the full suite | coverage `src/backend/js/expressions.js:3041-3061` all `DEAD`; `sync` direct + value programs correct on both targets |
| WASM forwarder variadic/callback branches | never executed; unreachable per the 61-signature scan above | coverage `src/backend/wasm/method-expr.js:198-311` (101 lines) |

---

## Approach

### 1. Architecture & Design Decisions

- **Lane rule (`const-lane-call-only`)**: one member table `SIMD_CONST_LANE_MEMBERS` in `src/typechecker/expressions.js` (namespace `Shuffle`: args 2–5, max 7; `F32x4.Lane`/`WithLane`: arg 0, `Swizzle`: args 0–3, max 3; `Mask32x4.Lane`: arg 0, max 3) read by both `_checkSimdLaneArgs` and a new `_checkConstLaneValue(expr, baseType)` called from `_checkSelectorExpr` on **both** the early-return `_checkMethodExprSelector` path (`:1284`, right before `if (mExpr) return mExpr;`) and the regular selector path (`:1295`, after `fieldType`): a selector resolving to a table member where `expr._isMethodExpr || !expr._genericOk` → `cannot use <spelled> as a value: its lane indexes must be constants` (positioned, every target). `_isSimdType` (`:3310`) unwraps `if (t?.kind === "pointer") t = t.base;` so `*simd.F32x4` / `*simd.Mask32x4` receivers (`p.Lane`, `(*simd.F32x4).Lane`, `p.Lane(i)`) hit the same rule. Covers method values (`a.Lane`, `p.Lane`), method expressions (`simd.F32x4.Lane`, `(*simd.F32x4).Lane`, both as values and as direct calls `simd.F32x4.Lane(a, 1)`) and package functions (`simd.Shuffle`).
- **Built-in forwarders (`builtin-members-call-only`)**: first, add `(base?.kind === "shared" && base.methods?.has(field))` to `_isStructOrNamedMethod` (`src/typechecker/expressions.js:875`) so `shared.*` method values and method expressions get `_isMethodValue` / `_isMethodExpr` like `simd`. Then `lowerBuiltinValues(programs)` in `src/lower/functions.js` (using `mapChildren` from `./walk.js` and `isVoid` from `../typechecker/types.js` — no `backend/` import), run by `prepareLoweredPrograms` (shared part, before `markDone`) and `lower()` (`src/lower/index.js:105`, so direct `compileWasmModule` callers stay in sync). It walks all declarations (including `VarDecl` initializers) with a `walk(node, isCallee, ctx)` helper where `ctx = { recvCounter: 0 }`, using exact AST shapes shared by both JS and WASM (`Ident: { kind: "Ident", name, _type, _line, _col }`, `Block: { kind: "Block", stmts }`, `FuncLit: { kind: "FuncLit", params: [{ name, type }], returnType, body, _type, _line, _col }` with semantic types directly on `params[i].type` and `returnType` — `null` for void — and `stmts` = `[{ kind: "ExprStmt", expr: call }, { kind: "ReturnStmt", values: [] }]` when void else `[{ kind: "ReturnStmt", values: [call] }]`):
  - **Recursion rule (critical):** always walk original child expressions (`recv`, `args`) before wrapping, and **never** recurse into a newly synthesized `FuncLit` body (so the inner `pkg.F(...)` or `r$N.M(...)` call is left untouched).
  - **(a) Package function value**: `node.kind === "SelectorExpr" && !isCallee && node._type?.kind === "func" && !node._isMethodExpr && !node._stdName && node.expr?.kind === "Ident" && node.expr._type?.kind === "namespace" && (node.expr._type.name === "simd" || node.expr._type.name === "shared")` → `FuncLit` `(a$0 P0, …) R` calling `CallExpr(node, [a$0, …])`.
  - **(b) Direct call to built-in method expression**: `node.kind === "CallExpr" && node.func?.kind === "SelectorExpr" && node.func._isMethodExpr && isBuiltinRecvType(node.func._methodExprRecv) && node.args?.length > 0 && !node._multiForward` (where `isBuiltinRecvType(t)` unwraps `named` and checks `u?.kind === "simd" || u?.kind === "shared"`) → rewrite args first, then return `CallExpr` calling `SelectorExpr { expr: recv, field, _type: { kind: "func", params: fnType.params.slice(1), returns: fnType.returns } }` with `rest`.
  - **(c) Built-in method expression value**: `node.kind === "SelectorExpr" && node._isMethodExpr && isBuiltinRecvType(node._methodExprRecv)` → `FuncLit` `(r$N T, a$0 P0, …) R` calling `r$N.M(a$0, …)` (inner `SelectorExpr` has no `_isMethodExpr`/`_isMethodValue`).
  - **(d) Built-in method value**: `node.kind === "SelectorExpr" && !isCallee && node._isMethodValue && node._type?.kind === "func" && isBuiltinRecvType(node.expr?._type)` → rewrite `node.expr` first, then wrap in `CallExpr(FuncLit(r$N T -> FuncLit(a$0 P0, … -> r$N.M(a$0, …))), [rewrittenRecv])` with `r$${ctx.recvCounter++}` (matching `method-expr.js:61-64` so two method values of different receiver types in one function never collide in WASM closure capture resolution).
  - Fixed arity only (no built-in is variadic / takes callbacks / returns tuples — probe), so variadic dispatch is dropped, not moved. Obsolete WASM `rewriteStdlibValue` family and JS `_isStdlibFuncValue`/`_genStdlibFuncValue`/`hasTypeParamType`/`stdIdent` are deleted in a dedicated final task.
- **Single-pass stdlib (`stdlib-probe-pass`)**: `mangleStdlibNames(programs, suffix)` in `src/link/pkg-names.js` does 4 exact steps: (1) collect `types = new Set(topLevelTypeDecls(programs).keys())` and `values = new Set(topLevelValueNames(programs))`; (2) if `types.size > 0`, build `renamedTypes` (`name → name + suffix`) and call `renameTypeRefs(d, renamedTypes, new Set(), new Set())` on every decl in every program; (3) if `values.size > 0`, build `renamedValues` (`name → name + suffix`) and `mode = { typeDecls: topLevelTypeDecls(programs) }` **after** step 2 (so `typeDecls` keys are the mangled type names for composite-literal classification) and call `renameValues(d, renamedValues, mode, true)` on every decl; (4) return `{ values, types }`. `buildStdlibPackage` (`src/link/stdlib.js:375`) parses once, calls `mangleStdlibNames(programs, suffix)`, checks once, and calls `installLazyBodies(programs, checker)` without `probe`/`probePrograms`/`mangleBody`. Deleted: `probeStdlibPackage` (`stdlib.js:188-203`), `mangleStdlibAst`/`mangleBody` import & re-export (`stdlib.js:39,46`; its 4 tests in `test/unit/compiler/link.test.js` migrate to `mangleStdlibNames` keeping their test names so `test/unit/fast-tier.json` stays valid), `pkg-names.js:121-207`, and `_pkgRefs` (`src/typechecker/expressions.js:403-406`). Rejected: keeping a probe for type-dependent composite keys — `renameLiteral`'s `_fieldName` fallback already covers keys the renamer cannot classify, and the prototype is byte-identical with the suite green.
- **Check mode (`check-emits-stdlib-js`)**: explicit `checkOnly` option (not an overload of `checkTests`): `checkPackages`/`handleCheck` (`cli-core.js:633,668`) and legacy `--check` (`:1109`) pass `checkOnly`; `runCompile` (`:57-65`) forwards `checkOnly` and `stdlibRoot` (when set, matching `packageCache`) to `compilePackageTests`/`compileDir`/`compileSingleFile`; `spliceStdlibJs` (`stdlib.js:555`) guards `stdlibJs` with `emitted(pkg) && !options.checkOnly`. Reach, user chunks (warnings), WASM link and validation are unchanged.
- **Inc/dec (`incdec-compound-fork`)**: extract `_emitTargetUpdate(l, emitStep)` in `src/backend/wasm/emit-stmts.js` holding the 5 shared target branches (`SelectorExpr` releasing `baseTmp` with `holderWType`, `IndexExpr` [map / shared / slice-or-array], scalar `*p`, boxed `Ident`, unboxed `Ident`), where `emitStep(targetWType, goType, site)` leaves the new value on the stack given the old one (`site === "shared"` at `emitSharedIndexUpdate`, undefined elsewhere). `_emitCompoundAssignBound(l, r, baseOp)` keeps its `isComplex(l._type)` (`:2976-3012`) and `Ident` `/`/`%`/`<<`/`>>` (`:3223-3246`, `:3268-3272`) early paths and delegates the rest to `_emitTargetUpdate`; `emitIncDecStmt` (`:3289-3533`) keeps only `if (stmt._complexIncDec)` and delegates to `_emitTargetUpdate`, using unwrapped `i32.const 1` / `f32|f64.const 1.0` + `add`/`sub` when `site === "shared"` (byte identity) and `this._emitIncDecStep(op, wType, goType)` everywhere else.
- **Ref helper (`inline-ref-literals`)**: `export function refType(typeIndex, typeName, nullable = true) { return typeName !== undefined ? { kind: "ref", nullable, typeIndex, typeName } : { kind: "ref", nullable, typeIndex }; }` in `src/backend/wasm/types.js`. Covers all 132 `typeIndex` ref literals across `src/backend/wasm/**/*.js` (the 10 abstract `heapType` refs in `types.js` stay as-is; only `module-emitter.js:927` passes `nullable = false`).

### 2. Invariants & Safety Bounds

- Phases 2–5 emit byte-identical JS, `.wasm` and WAT (`test/unit/wasm/golden.test.js` pins WAT; example hash check per PR).
- Stdlib mangled names stay `Name$$path` and diagnostics keep source spelling (`_written`); stdlib error text is location-free as before (`stdlibErrorText`).
- `checkOnly` never changes what a check accepts or rejects: every error and warning a check reported before is still reported.
- Forwarders preserve Go method-value semantics: receiver evaluated exactly once at the method value; built-in values compare/print as functions do today (no new runtime helper).
- No new runtime dependency; no new `src/` file (keeps `plan-paths.test.js` free of EXEMPT entries).

### 3. Edge Cases & Error Handling

- **Breaking (experimental package):** `sh := simd.Shuffle` compiled on JS and now errors on every target; the changelog gets a `### Changed` **Breaking:** line ("call `simd.Shuffle` directly with constant lanes").
- A lane member passed straight as an argument (`apply(a.Lane)`), stored in a struct field or returned is a non-callee selector → same error.
- `simd.F32x4.Lane` method expression whose lane is then constant at the call site is still rejected (the forwarder would forward a parameter).
- Method values on a `shared` buffer bind the buffer reference (a later write through `b` is visible through `f`), matching Go pointer-like slice semantics.
- Stdlib renaming: a local that shadows a package-level stdlib name, a type parameter named like a package type, struct-literal field keys vs map-literal keys naming package consts, method names and `init` — covered by Task 2.1 tests.
- `checkOnly` with a reached stdlib body that fails its lazy check: the check fails with the same message as `gofront build`.

---

## Implementation Tasks

### Phase 1: Built-in members used as values (roots `const-lane-call-only`, `builtin-members-call-only`)
- [x] Task 1.1: Constant-lane members are valid only as direct-call callees
  - Files: `src/typechecker/expressions.js`, `docs/hybrid-wasm.md`
  - Test: `test/unit/wasm/simd.test.js` (failing first: for targets `js`, `wasm`, `both`, `assertErrorContains(errors, "lane indexes must be constants")` for `sh := simd.Shuffle`, `l := a.Lane`, `w := a.WithLane`, `sw := a.Swizzle`, `ml := m.Lane`, `le := simd.F32x4.Lane`, `simd.F32x4.Lane(a, 1)`, `(*simd.F32x4).Lane`, `p := &a; _ = p.Lane`, and `apply(a.Lane)`; controls: direct calls with constant lanes still compile, `a.Lane(i)` and `p := &a; p.Lane(i)` report `lane index must be a constant integer`)
  - Done when: one `SIMD_CONST_LANE_MEMBERS` table feeds `_checkSimdLaneArgs` (`:3277`) and `_checkConstLaneValue(expr, baseType)` (called in `_checkSelectorExpr` both before `if (mExpr) return mExpr;` at `:1285` and after `fieldType` at `:1295`, rejecting `expr._isMethodExpr || !expr._genericOk`, with `_isSimdType` at `:3310` unwrapping `pointer`); all listed forms report a positioned error on all three targets; the simd section of `docs/hybrid-wasm.md` states that these members must be called directly.
- [x] Task 1.2: Target-independent forwarders for built-in package functions
  - Files: `src/lower/functions.js`, `src/lower/index.js`
  - Test: `test/unit/wasm/simd.test.js` (failing first: `sp := simd.Splat; n := simd.NewF32x4; println(sp(3).Sum(), n(1, 2, 3, 4).Sum())` prints `12 10` on `js` and `wasm`; `var f = shared.NewFloat32` at package level then `len(f(4))` prints `4` on both; `st := simd.StoreF32x4` void-returning function value works on both)
  - Done when: `lowerBuiltinValues(programs)` in `src/lower/functions.js` (called from `prepareLoweredPrograms` and `lower()` in `src/lower/index.js`) rewrites non-callee `simd`/`shared` namespace `SelectorExpr`s (including in `VarDecl` initializers) into typed `FuncLit`s without recursing into synthesized bodies; `node test/unit/run.js wasm/simd.test.js wasm/shared.test.js` passes; example hashes unchanged.
- [x] Task 1.3: Forwarders for built-in method values and method expressions
  - Files: `src/typechecker/expressions.js`, `src/lower/functions.js`
  - Test: `test/unit/wasm/simd.test.js` and `test/unit/wasm/shared.test.js` (failing first, same output on `js` and `wasm`: `f := a.Add` → `20`, `f := a.Sum` → `10`, `simd.F32x4.Add` value and direct call `simd.F32x4.Add(a, a)` → `20`, `b := m.Bits` → `5`, two method values of different built-in types in one function (`fa := a.Add; fm := m.Bits`) → `20 5`, `f := buf.Subarray; len(f(1, 3))` → `2`, `shared.Float32.Subarray` value and direct call `shared.Float32.Subarray(buf, 1, 3)` → `2`; a receiver with a side effect (`next().Add` with a counting `next`) is evaluated once)
  - Done when: `_isStructOrNamedMethod` (`src/typechecker/expressions.js:875`) includes `(base?.kind === "shared" && base.methods?.has(field))`; `lowerBuiltinValues` handles built-in direct method-expr calls, method-expr values, and method values with per-pass `r$N` receiver names (rewriting `recv`/`args` before wrapping, never recursing into synthesized bodies); `node test/unit/run.js wasm/simd.test.js wasm/shared.test.js` passes.
- [x] Task 1.4: Delete obsolete backend stdlib-value forwarders
  - Files: `src/backend/wasm/method-expr.js`, `src/backend/js/expressions.js`
  - Test: none new (covered by Tasks 1.2–1.3); `node test/unit/run.js wasm/simd.test.js wasm/shared.test.js` and `npm run check` stay green
  - Done when: in `src/backend/wasm/method-expr.js`, delete ONLY `isStdlibFuncValue`, `hasTypeParam`, `MAX_FORWARDED_VARIADIC`, `INT_TYPE`, `intLit`, `lineInfo`, `typedCall`, `callStmts`, `operandCountBranch`, `tooManyOperands`, `variadicDispatch`, `stdlibFuncLit`, `assertForwardable`, `rewriteStdlibValue` (keep `typeToTypeNode`, `noResult`, `returnTypeNode`, `ident`, `methodCall`, `forwardingFuncLit`, `isInterfaceRecv`, `methodValueLit`, `typedNilReceiver`, `rewriteMethods`, `desugarMethodExprs`, `desugar`, and simplify `rewrite` to call `rewriteMethods`); in `src/backend/js/expressions.js`, delete `stdIdent` (`:572`), `hasTypeParamType` (`:575`), `_isStdlibFuncValue` (`:1723`), `_genStdlibFuncValue` (`:1743`), and the `:1631` dispatch line; example hashes unchanged.

### Phase 2: Stdlib checked once; check mode skips stdlib JS (roots `stdlib-probe-pass`, `check-emits-stdlib-js`)
- [x] Task 2.1: `mangleStdlibNames` on the local-package renamers
  - Files: `src/link/pkg-names.js`
  - Test: `test/unit/compiler/link.test.js` (failing first, direct unit tests of `mangleStdlibNames(programs, suffix)`: top-level types and values get `suffix`; a local `x := 1` shadowing a package `var x` keeps its name; a struct-literal key `T{N: 1}` keeps `N` while a map literal `map[int]int{N: 1}` with package const `N` uses `N$$pkg`; a type parameter `T` shadowing package type `T` is not renamed; methods and `init` keep their names)
  - Done when: `mangleStdlibNames(programs, suffix)` is exported (4-step order: collect `{ values, types }` → rename types via `renameTypeRefs` → build `mode = { typeDecls: topLevelTypeDecls(programs) }` and rename values via `renameValues(..., true)` → return `{ values, types }`) and its unit cases pass (not yet wired in).
- [x] Task 2.2: Build each stdlib package in one check
  - Files: `src/link/stdlib.js`, `src/link/pkg-names.js`, `src/typechecker/expressions.js`
  - Test: `test/unit/compiler/stdlib-go.test.js` (failing first: a spy on `TypeChecker.prototype.checkBody` counts exactly 1 call per reached body of a temp `stdlibRoot` package — 2 today; end-to-end temp `stdlibRoot` cases covering local shadowing, struct-vs-map composite-literal keys, type-param shadowing, and `init`; a type error in a reached stdlib body still fails the importing build with the same message) and `test/unit/compiler/link.test.js` (migrate the 4 `mangleStdlibAst` tests at `:324-372` and `:575-620` to `mangleStdlibNames`, keeping their exact test names so `test/unit/fast-tier.json` stays valid)
  - Done when: `buildStdlibPackage` (`stdlib.js:375`) parses and `checkAll`s once and `installLazyBodies` (`:216`) runs without `probe`/`mangleBody`; `probeStdlibPackage` (`stdlib.js:188-203`), `mangleStdlibAst`/`mangleBody` import & re-export (`stdlib.js:39,46`), `pkg-names.js:121-207`, and `_pkgRefs` (`expressions.js:403-406`) are deleted; example hashes unchanged; gom cold build best-of-5 ≥ 10% faster than base (PR body).
- [x] Task 2.3: `checkOnly` skips stdlib JS generation
  - Files: `src/cli/cli-core.js`, `src/link/stdlib.js`
  - Test: `test/unit/cli/check-all-packages.test.js` (failing first: `handleCheck` on a package importing `fmt` leaves `defaultPackageCache.stats.stdlibJsMisses`/`stdlibJsHits` unchanged; control: `gofront build` of the same package increments them; a temp `stdlibRoot` body error reached by `handleCheck(..., { stdlibRoot })` still makes the check fail)
  - Done when: `handleCheck` (`cli-core.js:633,668`) and legacy `--check` (`:1109`) pass `checkOnly`, `runCompile` (`:57-65`) forwards `checkOnly` and `stdlibRoot`, and `spliceStdlibJs` (`stdlib.js:555`) guards `stdlibJs` with `emitted(pkg) && !options.checkOnly`; `node src/index.js check example/...` best-of-5 ≥ 15% faster than base (PR body).

### Phase 3: WASM assignment emitter and map scan (roots `incdec-compound-fork`, `double-map-scan`)
- [x] Task 3.1: Extract `_emitTargetUpdate` from `_emitCompoundAssignBound`
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/scalars.test.js` (characterization, passes before and after: `++`, `--` and `+= 1` on a local, boxed local, package var, struct field, field through a pointer, map element, slice element, array element, `*p` scalar and a `shared.Int8`/`shared.Float32` element, over `int8` (wraps at 127), `uint16`, `int64`, `float32`, plus `x /= y` and `x <<= y` on locals/boxed locals, print the expected values on `wasm`)
  - Done when: `_emitTargetUpdate(l, emitStep)` holds the 5 shared target branches (`SelectorExpr`, `IndexExpr` [map / shared passing `site = "shared"` / slice-or-array], scalar `*p`, boxed `Ident`, unboxed `Ident`) extracted verbatim from `_emitCompoundAssignBound` (`:3014-3287`), `_emitCompoundAssignBound` keeps `isComplex(l._type)` (`:2976-3012`) and `Ident` `/`/`%`/`<<`/`>>` (`:3223-3246`, `:3268-3272`) and delegates the rest to `_emitTargetUpdate`; `emitIncDecStmt` is untouched in this commit; example hashes and `wasm/golden.test.js` unchanged.
- [x] Task 3.2: Route `emitIncDecStmt` through `_emitTargetUpdate`
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/scalars.test.js` (Task 3.1 characterization suite stays green)
  - Done when: `emitIncDecStmt` (`:3289-3533`) is ≤ 15 lines (`if (stmt._complexIncDec)` delegation + one `_emitTargetUpdate(expr, (wType, goType, site) => ...)` call keeping unwrapped `i32.const 1` / `f32|f64.const 1.0` + `add`/`sub` for `site === "shared"` and `this._emitIncDecStep(op, wType, goType)` elsewhere); example hashes and `wasm/golden.test.js` unchanged.
- [x] Task 3.3: Scan function bodies for map types once
  - Files: `src/backend/wasm/index.js`
  - Test: `test/unit/wasm/maps.test.js` (characterization: a map type that appears only in a package-level `var m map[string]int` without initializer, only in a method signature, only in a closure, and only in a generic instance compiles and runs on `wasm`)
  - Done when: the `progs` loop of `addMapHelperDecls` (`:700-704`) skips `d.kind === "FuncDecl" || d.kind === "MethodDecl"`; example hashes unchanged.

### Phase 4: One WASM ref-type constructor (root `inline-ref-literals`)
- [x] Task 4.1: `refType` and the type/module/shared emitters
  - Files: `src/backend/wasm/types.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/emit-shared.js`
  - Test: `test/unit/wasm/wat.test.js` (failing first: `refType(3)` deep-equals `{ kind: "ref", nullable: true, typeIndex: 3 }` with no `typeName` key; `refType(3, "S", false)` sets both; a source scan finds no `typeIndex`-bearing `kind: "ref"` object literal in the converted files outside `refType`)
  - Done when: `refType` is exported from `types.js`, all 14 `typeIndex` ref literals in `types.js` (keeping the 10 abstract `heapType` refs), all 15 in `module-emitter.js` (note `:927` is the sole `nullable: false` site → `refType(funcTypeIndex, undefined, false)`), and both in `emit-shared.js` use `refType`; example hashes and `wasm/golden.test.js` unchanged.
- [x] Task 4.2: Expression emitter
  - Files: `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/wat.test.js` (source scan extended to `emit-exprs.js`, failing first)
  - Done when: all 34 `typeIndex` ref literals in `emit-exprs.js` use `refType`; example hashes unchanged.
- [x] Task 4.3: Statement emitter
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/wat.test.js` (source scan extended to `emit-stmts.js`, failing first)
  - Done when: all 24 `typeIndex` ref literals in `emit-stmts.js` (including the shorthand `{ kind: "ref", nullable: true, typeIndex }`) use `refType`; example hashes unchanged.
- [x] Task 4.4: Builtin and function emitters
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit.js`
  - Test: `test/unit/wasm/wat.test.js` (source scan extended to `emit-builtins.js` and `emit.js`, failing first)
  - Done when: all 17 `typeIndex` ref literals in `emit-builtins.js` and all 9 in `emit.js` use `refType`; example hashes unchanged.
- [x] Task 4.5: Map, boundary and SIMD emitters
  - Files: `src/backend/wasm/emit-maps.js`, `src/backend/wasm/boundary.js`, `src/backend/wasm/stdlib/simd.js`
  - Test: `test/unit/wasm/wat.test.js` (source scan widened recursively to every `.js` file under `src/backend/wasm/`, failing first)
  - Done when: all 10 `typeIndex` ref literals in `emit-maps.js`, 6 in `boundary.js`, and 1 in `src/backend/wasm/stdlib/simd.js` (`:381`) use `refType`, and the scan over the whole WASM backend finds no `typeIndex`-bearing `kind: "ref"` literal outside `refType`; example hashes unchanged.

### Phase 5: Delete unreachable code (root `unreachable-paths`)
- [x] Task 5.1: Checker: the empty `WASM_STDLIB_MEMBERS` gate
  - Files: `src/typechecker/types.js`, `src/typechecker/resolve.js`
  - Test: none new (a guard on a never-filled `Map`; Verified Gaps); `node test/unit/run.js wasm/stdlib.test.js compiler/targets.test.js` stays green
  - Done when: `WASM_STDLIB_MEMBERS` (`types.js:242`, `resolve.js:42`) and its branch in `_namespaceMemberType` (`resolve.js:2642-2656`) are gone; example hashes unchanged.
- [x] Task 5.2: JS backend: dead range path, `_rangeVarTypes`, `sync.*` intrinsics
  - Files: `src/backend/js/statements.js`, `src/lower/range.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/language/loops.test.js` (characterization: `for i := range 10` / `range n` with `i` reassigned in the body, captured by a closure, shadowed by `i := …`, and `_`, on `js` and `both`)
  - Done when: `isSimpleIntRange` (`range.js:155`), `nodeAssigns` (`range.js:125`) and the now-unused `someChild` import (`range.js:5`), `_isSimpleIntRange` (`statements.js:2205`), its branch (`:2225-2235`), its `isSimpleIntRange` import (`:11`), `_rangeVarTypes` (`:2321`), and the `sync.Mutex`/`RWMutex`/`Once`/`WaitGroup` branches of `_genReceiverTypeCall` (`expressions.js:3041-3061`) are deleted; example hashes unchanged.
- [x] Task 5.3: WASM backend: `isErrorType`
  - Files: `src/backend/wasm/types.js` (plus comment-only reference updates in `src/backend/wasm/prescan.js`, `src/backend/wasm/module-emitter.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/boundary.js`)
  - Test: none new (zero callers; Verified Gaps); `node test/unit/run.js wasm/interfaces.test.js wasm/iface-assert.test.js` stays green
  - Done when: `isErrorType` (`types.js:1050-1065`) is deleted, its rename-invariant explanation is kept as a note on `ERROR` in `types.js`, the seven "see `isErrorType`" comments point to that note, and example hashes are unchanged.
