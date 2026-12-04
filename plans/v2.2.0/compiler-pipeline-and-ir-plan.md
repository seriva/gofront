# Compiler Pipeline, IR & Encoder Improvements — Design Plan

**Version:** v2.2.0  
**Status:** Draft  
**Related:** Siblings: [post-2.0-cleanup-plan.md](post-2.0-cleanup-plan.md) (owns dead symbols, cross-layer predicates, lowering/dts/runtime hygiene, and `test/unit/` consolidation), [compiler-architecture-hardening-plan.md](compiler-architecture-hardening-plan.md) (owns module-level compile state, `PackageCache` freezing/hashing, `wasmTypeKey`, WASM monolith decomposition, and Biome lint tightening), [correctness-fixes-plan.md](correctness-fixes-plan.md) (owns JS `make` zero-value freshness, 64-bit constants, `.d.ts` declaration merging and JS method-vs-promoted-field), [test-suite-hardening-plan.md](test-suite-hardening-plan.md) (owns test harness speed and isolation).  
**Release note:** Faster WebAssembly binary encoding with far lower memory usage on large builds and embedded assets, zero-allocation JavaScript float-bit and random intrinsics, and cleaner internal pipeline boundaries with no user-facing language or CLI changes.

---

## Goal

Close five empirically verified internal performance and boundary weaknesses across the compiler pipeline that sit outside the existing `v2.2.0` cleanup and architecture-hardening plans:

1. **WASM binary encoder allocation overhead** (`src/backend/wasm/encode.js`): replace multi-pass boxed JS byte-array spreads with a zero-dependency growable `Uint8Array` `ByteWriter` (2 MB data-segment encoding measured at 338.8 ms / +144.1 MB heap today vs 1.43 ms with a prototype `ByteWriter`).
2. **WASM IR instruction schema drift** (`src/backend/wasm/encode.js`, `src/backend/wasm/wat.js`): remove 11 dead dual-field fallback pairs and silent `?? 0` defaults so the IR has one canonical field per operand and malformed instructions fail fast.
3. **Per-call `ArrayBuffer` allocations in JS numeric & RNG intrinsics** (`src/backend/js/index.js`, `src/backend/js/runtime.js`): replace per-call `new ArrayBuffer(...)` / `new Uint32Array(1)` allocations in `math_float64bits`, `math_float64frombits`, `math_float32bits`, `math_float32frombits`, and `crypto_rand_u32` with one shared tree-shaken scratch-buffer helper (500k `math_float64bits` calls measured 33.1× faster).
4. **Conflated caller `options` and mutable build state** (`src/compiler.js`, `src/link/stdlib.js`, `src/link/wasm.js`): split internal recursive build accumulators into an explicit `BuildSession` object so caller `options` remain strictly read-only.
5. **Mutating JS `CodeGen` and asymmetric lowering boundary** (`src/lower/index.js`, `src/lower/bounds.js`, `src/backend/js/`, `src/link/user-js.js`, `src/link/stdlib.js`, `src/compiler.js`): run shared pre-lowering once per declaration before package caching, move transient `CodeGen` AST-node mutation flags to instance side tables, convert `_renameReservedIdents` to copy-on-write, and remove the unconditional full-AST `cloneAst(...)` calls in `user-js.js` and `stdlib.js`.

**Done means:**
- `encodeModule` (`src/backend/wasm/encode.js`) uses `ByteWriter` with zero `[...seg.bytes]` / `[...count, ...bytes]` array spreads, produces byte-identical output on existing golden/unit modules, and encodes a 2 MB passive data segment in `< 25 ms` (regression test in `test/unit/wasm/encode.test.js`).
- `src/backend/wasm/encode.js` and `src/backend/wasm/wat.js` contain zero dual-field operand fallbacks (`depth ?? index`, `funcIndex ?? index`, `localIndex ?? index`, `globalIndex ?? index`, `tagIndex ?? index`, `blockType ?? resultType`, `lane ?? index`, `lanes ?? indices`, `size ?? count`, `typeIndexDst ?? typeIndex`, `typeIndexSrc ?? typeIndex`) and throw explicit errors on missing required operands (positive + negative tests in `test/unit/wasm/encode.test.js` and `test/unit/wasm/wat.test.js`).
- `math_float64bits`, `math_float64frombits`, `math_float32bits`, `math_float32frombits`, and `crypto_rand_u32` emit calls to the shared `HELPER_FBITS` helper with zero per-call `new ArrayBuffer` / `new Uint32Array` allocations (`test/unit/stdlib/math.test.js` and `test/unit/stdlib/crypto.test.js`).
- Passing `Object.freeze({ ... })` as `options` to `compileFiles` and `compileDir` succeeds without mutation across `js`, `both`, and `wasm` builds (`test/unit/compiler/package-cache.test.js`).
- `CodeGen.generateAll` emits valid JS directly from `deepFreeze`-frozen pre-lowered ASTs without mutating input nodes, `src/link/user-js.js` and `src/link/stdlib.js` no longer call `cloneAst` for JS emission, and `npm run check && npm test && npm run test:e2e` pass with zero regressions.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Replace WASM encoder boxed byte arrays with `ByteWriter`; enforce one canonical WASM IR operand schema across `encode.js` and `wat.js`; eliminate per-call TypedArray allocations in JS numeric/RNG intrinsics; split `BuildSession` from read-only `options` in `compiler.js`/`link/`; unify shared pre-lowering and make JS `CodeGen` non-mutating over frozen ASTs | `ByteWriter` in `src/backend/wasm/encode.js`; canonical IR fields in `encode.js` + `wat.js`; `HELPER_FBITS` in `src/backend/js/runtime.js` + `JS_INTRINSICS` in `src/backend/js/index.js`; `createBuildSession` in `src/compiler.js` + `src/link/{stdlib,wasm}.js`; `prepareLoweredPrograms` + `comparesToNil` in `src/lower/{index,bounds}.js`, instance side tables + copy-on-write `_renameReservedIdents` in `src/backend/js/`, removing `cloneAst` in `src/link/{user-js,stdlib}.js` | |
| **In scope: target-specific** | WASM binary encoding and WAT formatting (`wasm`/`both` targets); JS scratch-buffer intrinsics and read-only JS `CodeGen` (`js`/`both` targets) | `src/backend/wasm/{encode,wat}.js`; `src/backend/js/{index,expressions,statements,templ,runtime,stdlib/index}.js` | |
| **Excluded: owned by sibling plans** | Do not duplicate work scheduled in `v2.1.0` or `v2.2.0` sibling plans | Module-level counters (`v128Conv`, `recvCounter`/`bundled`, `defargCounter`/`fwdCounter`/`iterStateCounter`), `PackageCache` `deepFreeze` `Map`/`Set` guards, `summaryHash`, `userEmitter.memo` LRU, `wasmTypeKey`, WASM monolith splits, and Biome unused rules (`compiler-architecture-hardening-plan.md`); JS `make` zero-value freshness, 64-bit constants, `.d.ts` merging and method-vs-field (`correctness-fixes-plan.md`); dead symbols, `dts-parser.js` type singletons, `lower/` shared constants, and `runtime.js` syntax test (`post-2.0-cleanup-plan.md`) | Prevents merge conflicts and double-scheduling across parallel `v2.2.0` plans |
| **Excluded: deferred** | Keep 3k–5k-line mixin file splitting (`TypeChecker`, `CodeGen`, `FunctionEmitter`), cross-stage `._*` side-table migration (100+ checker→backend properties), and `link/wasm.js` AST cloning out of this plan | Splitting `src/backend/js/expressions.js` (5,012L), `src/backend/wasm/emit-stmts.js` (4,102L), `src/typechecker/expressions.js` (3,893L); migrating `_type`/`_const`/`_ifaceSrc` etc.; `cloneAst` in `src/link/wasm.js:85` (linking rewrites package qualifiers/monomorphs) and `src/link/parse-cache.js` | User decision (2026-12-02): mixin splitting and cross-stage `._*` redesign belong in their own future architectural plan; WASM linking legitimately produces a merged multi-package AST |

---

## Verified Gaps & Baseline Audit

**Baseline (`main` `8017f544`, 2026-12-02):**
- `src/`: 80,436 lines; `scripts/check-layers.js`: `179 files OK`.

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| **Root: wasm-encoder-array-spreads** | `encodeVector`, `encodeDataSection`, `encodeCodeSection`, `encodeGlobalSection`, and `encodeSection` build boxed JS `Array`s of numbers and copy them via `[...count, ...bytes]`, `[0x01, ...encodeU32LEB(seg.bytes.length), ...seg.bytes]`, and `[...sizeBytes, ...fullBody]`. Encoding a 2 MB passive data segment takes 338.8 ms and allocates +144.1 MB of JS heap (72× amplification). | Active probe (`node -e` calling `encodeModule` on a 2 MB `Uint8Array` data segment): `{ outLen: 2097184, ms: 338.8, heapDeltaMB: 144.1 }`. Prototype `ByteWriter` on the same 2 MB segment: `{ len: 2097163, ms: 1.43 }` (~237× faster). Source: `src/backend/wasm/encode.js:84-94,937-947,959-1019` |
| **Root: wasm-ir-dual-operand-keys** | `encode.js` and `wat.js` maintain 11 dual-field operand fallback pairs (`depth ?? index`, `funcIndex ?? index`, `localIndex ?? index`, `globalIndex ?? index`, `tagIndex ?? index`, `blockType ?? resultType`, `lane ?? index`, `lanes ?? indices`, `size ?? count`, `typeIndexDst ?? typeIndex`, `typeIndexSrc ?? typeIndex`) plus `c.tagIndex ?? c.tag` / `c.label ?? c.depth` in `try_table` catches, and silently fall back to `0` on missing operands. All emitters and tests already use a single canonical key per op (`depth`: 72 vs `index`: 0; `funcIndex`: 45 vs `index`: 0; `index` for `local.*`: 1,239 vs `localIndex`: 0; `index` for `global.*`: 46 vs `globalIndex`: 0; `blockType`: 198 vs `resultType`: 0; `lane`: 8 vs `index`: 0; `size`: 1 vs `count`: 0; `typeIndexDst`/`typeIndexSrc` on `array.copy`: 2). | Static scan over `src/backend/wasm/` and `test/unit/wasm/{encode,wat}.test.js`; source: `src/backend/wasm/encode.js:524-556,597-679` and `src/backend/wasm/wat.js:76-214`. Control: `emit-exprs.js:1199-1200` and `emit-maps.js:816-817` already emit `typeIndexDst`/`typeIndexSrc` |
| **Root: js-intrinsic-per-call-allocs** | Four float-bit intrinsics (`math_float64bits`, `math_float64frombits`, `math_float32bits`, `math_float32frombits`) allocate `new ArrayBuffer(8|4)` plus two `TypedArray` views on every call; sibling `crypto_rand_u32` allocates `new Uint32Array(1)` on every call. | Active probe (`500_000` calls to `math_float64bits` vs shared 8-byte `ArrayBuffer` views): `{ equal: true, currentMs: 229, sharedMs: 6.9, speedup: '33.1x' }`. Source: `src/backend/js/index.js:220-221,237-244`. Control: other `JS_INTRINSICS` (`time_now`, `testing_match`, `fmt_ptr_id`, `Math.*`) either allocate nothing or cache in `globalThis` |
| **Root: compiler-options-session-conflation** | `compileFiles` merges caller configuration (`target`, `outputFile`, `strict`, `natives`, `sourceMap`, `release`, `wasmOpt`, `emitWat`, `forceTarget`, `targetOverrides`, `packageCache`, `stdlibRoot`, `includeTests`, `isTest`, `exportAll`, `fromDir`, `outputDir`, `testDriver`, `packageCompiles`) with 14 internal mutable build accumulators (`wasmUnits`, `userUnits`, `stdlibCache`, `stdlibChecked`, `cacheStats`, `rootKey`, `rootDir`, `bundledDirs`, `typeOwners`, `pkgSuffixes`, `jsonBuild`, `depCache`, `packageGraph`, `importTokens`) in one `options` object spread across `compiler.js`, `link/stdlib.js`, and `link/wasm.js`. | `options.*` property audit across `src/compiler.js` and `src/link/*.js` (37 distinct `options.*` properties: 22 caller-facing, 15 internal/session). Source: `src/compiler.js:933-955,985-989,1067-1081,1322-1328` |
| **Root: js-codegen-ast-mutation** | `CodeGen` mutates input AST nodes in three ways: (1) invokes lowering passes directly in `CodeGen.generate()` (`splitForwardedTuples`, `normalizeDefers`, `lowerEmbeds`, `markInBoundsIndexes`, `markRedundantNilChecks`) and tags `decl._srcFileIdx`/`decl._pkgName` in `generateAll`; (2) writes 18 transient per-emit flags directly onto AST nodes (`_complexWrapping`, `_ifaceKeying`, `_mapKeying`, `_pbsWrapping`, `_tpBoxing`, `_gmapTagging`, `_ityTagging`, `_ifaceBoxing`, `_hvaWrapping`, `_tfnTagging`, `_isAddressOf` in `expressions.js`; `_lvalue`, `_derefOpTarget`, `_selfReslice`, `_initPre`, `_breakLabel` in `statements.js`; `_className` in `templ.js`; `_noNamedBox` in `src/backend/js/stdlib/index.js`); (3) `_renameReservedIdents` mutates `node.name`/`recvName`/`assign`/`spec.names`/`e.key._isStructKey` in place. As a result, both `src/link/user-js.js:162` and sibling `src/link/stdlib.js:461` must deep-clone the entire AST (`cloneAst(...)`) before every uncached JS emission. | Static mutation audit of `src/backend/js/*.js` + `cloneAst` grep across `src/`. Source: `src/backend/js/index.js:436-455,524-673,808-813`; `src/backend/js/expressions.js:673-825,1046-1064,1437`; `src/backend/js/statements.js:717,724,758,1656,2929`; `src/backend/js/templ.js:116`; `src/backend/js/stdlib/index.js:78`; `src/link/user-js.js:162`; `src/link/stdlib.js:461`. Control: `src/backend/js/type-info.js:1085` mutates only a freshly created local object |

---

## Approach

### 1. Architecture & Design Decisions
- **Phase 1 — `ByteWriter` inside `src/backend/wasm/encode.js`:**
  - Add an internal `ByteWriter` class backed by a growable `Uint8Array` (initial 4 KiB, doubling capacity on growth): `u8(b)`, `u32leb(v)`, `i32leb(v)`, `i64leb(v)`, `f32(v)`, `f64(v)`, `bytes(arr)`, `utf8(str)`, `section(id, writePayload)`, `vector(items, writeItem)`, and `toUint8Array()`.
  - To write length-prefixed sections and code bodies without boxing bytes into JS arrays, use a scratch sub-writer (or two-pass/reserved-slice copy via `Uint8Array.prototype.set`), which copies raw typed bytes once in native memory instead of element-by-element through JS arrays.
  - Keep `ByteWriter` inside `src/backend/wasm/encode.js` so file count, Sentrux layers, and coupling stay unchanged, and preserve all 8 existing exports (`encodeU32LEB`, `encodeI32LEB`, `encodeI64LEB`, `encodeF32`, `encodeF64`, `GOFRONT_SECTION_BYTES`, `isGoFrontWasm`, `encodeModule`).
- **Phase 2 — Canonical WASM IR operand schema in `encode.js` & `wat.js`:**
  - Adopt the exact field names the emitters already produce (verified by probe):
    - `br`, `br_if`, `br_on_null` → `depth`
    - `call`, `return_call`, `ref.func` → `funcIndex`
    - `local.get`, `local.set`, `local.tee`, `global.get`, `global.set`, `throw` → `index`
    - `block`, `loop`, `if`, `try_table` → `blockType` (optional, default `"void"`)
    - `try_table` catches → `{ kind, tagIndex, label }` (`tagIndex` required for `catch`/`catch_ref`; `label` required for all)
    - `extract_lane` / `replace_lane` → `lane`; `i8x16.shuffle` → `lanes` (length 16)
    - `array.new_fixed` → `typeIndex`, `size`; `array.new_data` → `typeIndex`, `dataIndex`; `array.copy` → `typeIndexDst`, `typeIndexSrc`
  - Add a tiny `requireOperand(inst, field)` helper in `encode.js` (and `wat.js`) that throws `Error("WASM instruction '<op>' missing required operand '<field>'")` when `inst[field] === undefined`, replacing all silent `?? 0` defaults on required indices.
- **Phase 3 — `HELPER_FBITS` shared scratch buffer for JS intrinsics:**
  - Add `HELPER_FBITS` in `src/backend/js/runtime.js` (key `"fbits"` in `HELPER_MAP` in `src/backend/js/index.js`): a single 8-byte `ArrayBuffer` lazily initialized once with `__fb_f64 = new Float64Array(__fb_ab)`, `__fb_u64 = new BigUint64Array(__fb_ab)`, `__fb_f32 = new Float32Array(__fb_ab)`, `__fb_u32 = new Uint32Array(__fb_ab)`, and `__fb_r32 = new Uint32Array(__fb_ab, 0, 1)` (4-byte view for `crypto.getRandomValues`).
  - Pass `this` (or a `useHelper` callback) into `JS_INTRINSICS[name](args, useHelper)` at `src/backend/js/index.js:1546` so only programs reaching float-bit or `crypto_rand_u32` intrinsics emit `HELPER_FBITS` (preserving tree-shaking and bundle-size budgets).
- **Phase 4 — Explicit `BuildSession` separated from read-only `options`:**
  - Introduce `createBuildSession(options, fromDir)` inside `src/compiler.js` holding all mutable build-wide state (`packageCache`, `wasmUnits`, `userUnits`, `stdlibCache`, `stdlibChecked`, `cacheStats`, `rootKey`, `rootDir`, `bundledDirs`, `typeOwners`, `pkgSuffixes`, `jsonBuild`, `depCache`, `packageGraph`, `packageCompiles`).
  - Keep `options` strictly read-only across `compileFiles`, `resolveImports`, `compileOwnUnit`, `reuseUnit`, `src/link/stdlib.js`, and `src/link/wasm.js`. Per-dependency flags (`isDependency`, `importTokens`) are passed as explicit call parameters or lightweight per-call context objects rather than mutating or spreading internal accumulators into `options`.
  - Backward compatibility: callers that still pass `options.packageCache`, `options.cacheStats`, `options.packageCompiles`, or `options.stdlibRoot` continue to work — `createBuildSession` reads them from `options` once at the root entry without writing back to `options`.
- **Phase 5 — Unified pre-lowering & read-only JS `CodeGen`:**
  - Move `comparesToNil` (17 lines, depends only on `someChild` from `src/lower/walk.js`) from `src/backend/js/expressions.js` to `src/lower/bounds.js` (layer 3), re-exporting it for `src/backend/js/`.
  - Export `prepareLoweredDecls(decls, { strict })` / `prepareLoweredPrograms(programs, { strict })` from `src/lower/index.js` backed by a module-level `WeakSet` (`loweredDecls` for shared passes + `strictLoweredDecls` for strict bounds/nil-check passes). Tracking per declaration (rather than per program wrapper) ensures `reachedPrograms` (`{ ...p, decls }` in `src/link/user-js.js:112`) and lazy stdlib checked decls (`src/link/stdlib.js:223`) both hit the `WeakSet` without re-mutating frozen nodes.
  - Call `prepareLoweredPrograms(rootPrograms, { strict: isStrict })` once in `compileOwnUnit` (`src/compiler.js`) before storing/freezing the unit, and once per lazily checked decl in `src/link/stdlib.js:224`. `CodeGen.generate()` calls `prepareLoweredPrograms([program], { strict: this.strict })` as a fallback for standalone `new CodeGen().generate(ast)` callers — a zero-cost no-op on pre-lowered units.
  - Replace the 18 transient `CodeGen` AST-node mutation flags with instance side tables on `CodeGen`:
    - One `_activeWraps` `Map<string, Set<object>>` (helper `_withNodeFlag(flag, node, fn)` using `try/finally`) replacing all 11 `genExpr` re-entrancy booleans (`_complexWrapping`, `_ifaceKeying`, `_mapKeying`, `_pbsWrapping`, `_tpBoxing`, `_gmapTagging`, `_ityTagging`, `_ifaceBoxing`, `_hvaWrapping`, `_tfnTagging`) plus `_isAddressOf` and `_noNamedBox`.
    - Dedicated `Set`/`Map` fields on `CodeGen` for `_lvalues`, `_derefOpTargets`, `_selfReslices`, `_initPre` (`Map<stmt, string[]>`), `_breakLabels` (`Map<node, string>`), `_cssClassNames` (`Map<decl, string>`), `_structKeys` (`WeakSet<Ident>`), `_declFileIdx` (`Map<decl, number>`), and `_declPkgName` (`Map<decl, string>`).
  - Rewrite `_renameReservedIdents` (`src/backend/js/index.js` + `templ.js`) as a pure copy-on-write pass returning a transformed decl array: if no identifier inside a subtree needs renaming, return the original node reference untouched (zero cloning); only when a node or child actually changes does it allocate a shallow copy `{ ...node, ... }`, preserving non-enumerable `.templ` props (`expr`, `exprs`, `forStmt`) on copied templ nodes.
  - Remove `cloneAst(...)` from `src/link/user-js.js:162` and `src/link/stdlib.js:461` (and remove unused `cloneAst` import from `user-js.js`).

### 2. Invariants & Safety Bounds
- **Sentrux layer order strictly preserved:** `cli(0) → support(1) → backend(2) → lower(3) → typechecker(4) → parser(5) → lexer(6) → types(7)`. Moving `comparesToNil` from `backend(2)` to `lower(3)` removes a reverse conceptual dependency and adds zero new layer edges. `scripts/check-layers.js` and `sentrux check && sentrux gate` must pass at every phase.
- **Zero new dependencies:** pure Node.js ESM only.
- **Byte-for-byte WASM compatibility:** Phase 1 `ByteWriter` must emit byte-identical WASM binaries to the previous encoder on all existing modules and preserve `mod.codeOffsets` for WASM source maps.
- **No cross-target leakage:** `prepareLoweredPrograms` on a `both` package runs only target-neutral passes (`splitForwardedTuples`, `normalizeDefers`, `lowerEmbeds`) plus JS-only `_inBounds`/`_noNilCheck` markers that WASM ignores; WASM `lower()` continues to run cleanly on its linked AST copy.
- **Bundle-size budgets preserved:** `HELPER_FBITS` is emitted only when a float-bit or `crypto_rand_u32` intrinsic is actually reached (`test/perf/bundle-size.js` stays green).
- **No overlap with sibling `v2.2.0` plans:** Phase 5 touches `CodeGen` side tables and `_renameReservedIdents`, not `_needsFreshZero` or `_gen64BitFoldedConst` (`correctness-fixes-plan.md` Phase 1) or `_allocSwitchTemp` / `_namedReturnExpr` (`post-2.0-cleanup-plan.md` Task 2.3).

### 3. Edge Cases & Error Handling
- **`ByteWriter` `encodeCodeSection` offsets:** `mod.codeOffsets` records each function body's first instruction offset relative to the start of the `.wasm` binary (`codeStart + sectionHeaderLen + countLebLen + precedingEntries + sizeLebLen + localsLen`). Measure exact byte lengths from the `ByteWriter` cursor so `app.wasm.map` source maps remain byte-accurate.
- **`i8x16.shuffle` lanes validation:** `lanes` must be an array of 16 lane indices (throw on missing `lanes` or wrong length rather than silently zero-padding missing lanes).
- **`HELPER_FBITS` re-entrancy & endianness:** `math_float*` and `crypto_rand_u32` are synchronous leaf operations that read and return a primitive (`bigint` or `number`) immediately before any other code runs, so sharing one 8-byte `ArrayBuffer` cannot alias across nested calls; TypedArrays use host endianness consistently for both `bits` and `frombits` (matching the existing `new ArrayBuffer` implementation).
- **`.templ` non-enumerable properties in copy-on-write `_renameReservedIdents`:** `parser/templ.js` attaches `expr`, `exprs`, and `forStmt` as non-enumerable properties on templ nodes (`src/backend/js/templ.js:348-363`). When a templ node is shallow-copied because a nested expression renamed a reserved identifier (e.g. `{ class }`), redefine those properties non-enumerably (`Object.defineProperty`) on the copy so `forEachChild` and `templ.js` keep identical semantics.
- **`_markStructKeys` on frozen `CompositeLit`:** Store marked struct-literal keys in `this._structKeys` (`WeakSet`) rather than mutating `e.key._isStructKey = true`, and check `this._structKeys.has(node)` inside copy-on-write `_renameReservedIdents` (note: keep honoring `node._isStructKey` if any earlier stage sets it).
- **`_goName` for renamed `TemplDecl`/`CssDecl`:** When copy-on-write `_renameCompDeclNode` renames a `TemplDecl`/`CssDecl`, it sets `_goName: node.name` on the newly created shallow copy, never on the frozen original.
- **`Object.freeze(options)` in `compileFiles`:** Ensure `options.packageGraph ??= ...` and `options.isDependency` overrides never write to the caller's `options` object.

---

## Implementation Tasks

### Phase 1: Growable `Uint8Array` `ByteWriter` in WASM binary encoder
- [ ] Task 1.1: Implement `ByteWriter` and migrate metadata section encoders in `src/backend/wasm/encode.js`
  - Files: `src/backend/wasm/encode.js`
  - Test: `test/unit/wasm/encode.test.js` (verify all primitive encoders `encodeU32LEB`, `encodeI32LEB`, `encodeI64LEB`, `encodeF32`, `encodeF64`, type/rec/sub/import/func/memory/tag/global/export/element sections, and `WebAssembly.validate` produce byte-identical output)
  - Done when: `ByteWriter` handles `u8`, `u32leb`, `i32leb`, `i64leb`, `f32`, `f64`, `bytes`, `utf8`, `section`, and `vector`, all non-code/data sections write through `ByteWriter`, and `node test/unit/run.js wasm/encode.test.js` + `npm run check` pass.
- [ ] Task 1.2: Migrate `encodeCodeSection`, `encodeDataSection`, and `encodeModule` onto `ByteWriter`
  - Files: `src/backend/wasm/encode.js`
  - Test: `test/unit/wasm/encode.test.js` (failing performance/scalability test written first: encode a module with a 2 MB passive data segment and assert `WebAssembly.validate(bytes)` is `true`, `bytes.length > 2_000_000`, and encoding completes in `< 50 ms`; plus verify `mod.codeOffsets` and `sourceMappingURL` on multi-function modules)
  - Done when: Zero `[...seg.bytes]`, `[...count, ...bytes]`, or `[...sizeBytes, ...fullBody]` array spreads remain in `src/backend/wasm/encode.js`, `mod.codeOffsets` matches exact body byte offsets, and `node test/unit/run.js wasm/` + `npm run check` pass.

### Phase 2: Canonical WASM IR instruction operand schema
- [ ] Task 2.1: Enforce canonical instruction operand names and fail-fast checks in `src/backend/wasm/encode.js`
  - Files: `src/backend/wasm/encode.js`
  - Test: `test/unit/wasm/encode.test.js` (failing negative tests written first: encoding `{ op: "local.get" }`, `{ op: "call" }`, `{ op: "br" }`, `{ op: "array.new_fixed", typeIndex: 0 }`, `{ op: "array.copy", typeIndexDst: 0 }`, and `{ op: "i8x16.shuffle", lanes: [0] }` throws a descriptive error mentioning the missing/invalid operand instead of silently encoding `0`)
  - Done when: All 11 dual-field fallbacks (`depth ?? index`, `funcIndex ?? index`, `localIndex ?? index`, `globalIndex ?? index`, `tagIndex ?? index`, `blockType ?? resultType`, `lane ?? index`, `lanes ?? indices`, `size ?? count`, `typeIndexDst ?? typeIndex`, `typeIndexSrc ?? typeIndex`) and `c.tagIndex ?? c.tag` / `c.label ?? c.depth` are removed from `encode.js`, required operands throw when absent, and `node test/unit/run.js wasm/` + `npm run check` pass.
- [ ] Task 2.2: Align `src/backend/wasm/wat.js` to the canonical WASM IR operand schema
  - Files: `src/backend/wasm/wat.js`
  - Test: `test/unit/wasm/wat.test.js` (failing negative tests written first: formatting `{ op: "local.get" }`, `{ op: "call" }`, `{ op: "br" }`, and `{ op: "array.copy", typeIndexDst: 0 }` throws a descriptive error instead of printing `0`; positive golden tests pass unchanged)
  - Done when: All mirrored dual-field fallbacks and silent `?? 0` defaults on required operands are removed from `wat.js`, `encode.js` and `wat.js` enforce the exact same operand names, and `node test/unit/run.js wasm/wat.test.js wasm/golden.test.js` + `npm run check` pass.

### Phase 3: Zero-allocation JS numeric & RNG intrinsics
- [ ] Task 3.1: Add tree-shaken `HELPER_FBITS` scratch buffer and helper-aware `JS_INTRINSICS` dispatch
  - Files: `src/backend/js/runtime.js`, `src/backend/js/index.js`
  - Test: `test/unit/stdlib/math.test.js` (verify programs not calling float-bit/crypto intrinsics do not emit `HELPER_FBITS`, while `JS_INTRINSICS` can mark helpers via `useHelper`)
  - Done when: `HELPER_FBITS` is defined in `src/backend/js/runtime.js`, registered in `HELPER_MAP`, and `src/backend/js/index.js:1546` passes `(args, (h) => this.useHelper(h))` to `JS_INTRINSICS[decl.intrinsic]`, with `npm run check` passing.
- [ ] Task 3.2: Migrate `math_float{64,32}[from]bits` and `crypto_rand_u32` onto `HELPER_FBITS`
  - Files: `src/backend/js/index.js`
  - Test: `test/unit/stdlib/math.test.js` and `test/unit/stdlib/crypto.test.js` (failing tests written first asserting compiled JS for `math.Float64bits`, `math.Float64frombits`, `math.Float32bits`, `math.Float32frombits`, and `crypto/rand.Read` contains no per-call `new ArrayBuffer(` or `new Uint32Array(1)` inside the generated functions, plus runtime round-trip checks for `NaN`, `-0`, subnormals, `Inf`, and `crypto/rand` output)
  - Done when: All five intrinsics reuse `HELPER_FBITS`, zero per-call `ArrayBuffer`/`TypedArray` allocations remain in `JS_INTRINSICS`, and `node test/unit/run.js stdlib/math.test.js stdlib/crypto.test.js && node test/perf/bundle-size.js` + `npm run check` pass.

### Phase 4: Separate read-only `options` from mutable `BuildSession` in `compiler.js` & `link/`
- [ ] Task 4.1: Introduce `createBuildSession` and thread `session` through `src/compiler.js`
  - Files: `src/compiler.js`
  - Test: `test/unit/compiler/package-cache.test.js` (failing test written first: pass `Object.freeze({ target: "js" })` and `Object.freeze({ target: "both" })` to `compileFiles` and `compileDir` on multi-package projects with imports and `encoding/json`, asserting compilation succeeds and caller `options` is never mutated)
  - Done when: `createBuildSession(options, fromDir)` owns all internal mutable build accumulators (`wasmUnits`, `userUnits`, `stdlibCache`, `stdlibChecked`, `cacheStats`, `rootKey`, `rootDir`, `bundledDirs`, `typeOwners`, `pkgSuffixes`, `jsonBuild`, `depCache`, `packageGraph`, `packageCompiles`), `compileFiles` never mutates or mixes internal accumulators into `options`, and `node test/unit/run.js compiler/` + `npm run check` pass.
- [ ] Task 4.2: Thread `session` through `src/link/stdlib.js` and `src/link/wasm.js`
  - Files: `src/link/stdlib.js`, `src/link/wasm.js`, `src/compiler.js`
  - Test: `test/unit/compiler/package-cache.test.js` and `test/unit/compiler/link.test.js` (verify frozen `options` passes through Go-source stdlib resolution, `checkGeneratedGo`, `finishStdlibJs`, and multi-unit WASM linking with zero regressions)
  - Done when: `src/link/stdlib.js` and `src/link/wasm.js` read build-wide state from `session` and treat `options` as strictly read-only, and `node test/unit/run.js compiler/ wasm/` + `npm run check` pass.

### Phase 5: Read-only JS `CodeGen` & unified pre-lowering boundary
- [ ] Task 5.1: Move `comparesToNil` to `src/lower/bounds.js` and add per-decl `prepareLoweredPrograms` in `src/lower/index.js`
  - Files: `src/lower/bounds.js`, `src/lower/index.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/compiler/lower.test.js` (failing test written first: call `prepareLoweredPrograms(programs, { strict: true })`, freeze the programs with `Object.freeze`, then call `prepareLoweredPrograms(programs, { strict: true })` a second time — and on a shallow `{ ...p, decls }` wrapper — verifying it is a no-op that does not throw on frozen nodes; also verify `comparesToNil` is exported from `src/lower/bounds.js`)
  - Done when: `comparesToNil` lives in `src/lower/bounds.js` (re-imported in `src/backend/js/expressions.js`), `prepareLoweredPrograms` tracks lowered decls in `WeakSet`s, `scripts/check-layers.js` passes, and `node test/unit/run.js compiler/lower.test.js compiler/bounds.test.js` + `npm run check` pass.
- [ ] Task 5.2: Run `prepareLoweredPrograms` once before caching and move `_srcFileIdx`/`_pkgName` to `CodeGen` maps
  - Files: `src/compiler.js`, `src/link/stdlib.js`, `src/backend/js/index.js`
  - Test: `test/unit/compiler/ast-reusability.test.js` (failing test written first: freeze `programs` after `compileOwnUnit` / lazy stdlib check and assert `CodeGen.generateAll` no longer writes `_srcFileIdx` or `_pkgName` onto decl nodes and does not re-mutate ASTs in lowering)
  - Done when: `compileOwnUnit` and `installLazyBodies` call `prepareLoweredPrograms` before freezing, `CodeGen.generateAll` tracks per-decl file index and package name in `this._declFileIdx`/`this._declPkgName` maps, and `node test/unit/run.js compiler/ language/` + `npm run check` pass.
- [ ] Task 5.3: Replace transient `CodeGen` AST-node mutation flags with instance side tables
  - Files: `src/backend/js/expressions.js`, `src/backend/js/statements.js`, `src/backend/js/stdlib/index.js`
  - Test: `test/unit/compiler/ast-reusability.test.js` (failing test written first: run `CodeGen.generateAll` on a pre-lowered, `deepFreeze`-frozen program exercising complex wrapping, interface/map keying, type-param boxing, host variadic wrapping, imported var `&`, index lvalues, self-reslice, hoisted `for` init, `type switch` `break`, and stdlib namespace calls, asserting zero mutations to frozen expression/statement nodes)
  - Done when: Zero transient `expr._*` / `stmt._*` writes remain in `src/backend/js/expressions.js`, `src/backend/js/statements.js`, and `src/backend/js/stdlib/index.js`, all replaced by `CodeGen` instance `Set`/`Map` side tables, and `node test/unit/run.js compiler/ast-reusability.test.js language/ builtins/` + `npm run check` pass.
- [ ] Task 5.4: Make `_renameReservedIdents` copy-on-write and move `_className` to a `CodeGen` side table
  - Files: `src/backend/js/index.js`, `src/backend/js/templ.js`
  - Test: `test/unit/compiler/ast-reusability.test.js` (failing tests written first: (1) pass a `deepFreeze`-frozen program containing JS reserved names (`class`, `eval`, `document`, `yield`), struct keys matching reserved names (`S{eval: 1}`), class-shadowing locals, `.templ` `{ class }`, and `css` declarations into `CodeGen.generateAll`, asserting zero mutation errors and identical JS output; (2) verify a clean program with no reserved/shadowing names returns the exact original decl references without cloning)
  - Done when: `_renameReservedIdents` is pure copy-on-write (storing `_structKeys` in a `WeakSet` and preserving non-enumerable `.templ` properties on copied nodes), `getCssClassName` uses a `CodeGen` `Map` instead of mutating `decl._className`, and `node test/unit/run.js compiler/ast-reusability.test.js compiler/templ.test.js language/` + `npm run check` pass.
- [ ] Task 5.5: Delete full-AST `cloneAst` calls in JS user and stdlib emission
  - Files: `src/link/user-js.js`, `src/link/stdlib.js`
  - Test: `test/unit/compiler/ast-reusability.test.js` and `test/unit/compiler/reachability-user.test.js` (verify frozen-cache builds with `freezePackageCache(true)` across `js`, `both`, and `wasm` targets pass without `cloneAst` in `userJs` or `stdlibJs`)
  - Done when: `cloneAst` is removed from `src/link/user-js.js:162` (and its unused import deleted) and from `src/link/stdlib.js:461`, and `npm run check && npm test && npm run test:e2e` pass.
