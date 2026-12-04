# Post-2.0.0 Cleanup & Shrinking — Design Plan

**Version:** v2.2.0  
**Status:** Draft  
**Related:** Predecessor: v2.0.0 plans (`checker-operand-rules`, `typed-web-platform`, `wasm-struct-types`, `value-stores`, `js-dead-code-elimination`); Siblings: [compiler-architecture-hardening-plan.md](compiler-architecture-hardening-plan.md) (owns module-level state, AST mutations / `._*` tags, WASM mega-function decomposition, package cache hardening, and Biome lint tightening), [correctness-fixes-plan.md](correctness-fixes-plan.md) (owns JS zero-value/BigInt regex heuristics), [compiler-pipeline-and-ir-plan.md](compiler-pipeline-and-ir-plan.md) (owns WASM `ByteWriter`, canonical WASM IR operands, `HELPER_FBITS`, `BuildSession`, and read-only JS `CodeGen`)  
**Release note:** Internal compiler cleanup and test-suite consolidation; no user-facing language or CLI changes, except Unicode-uppercase exported symbols on the WebAssembly boundary now follow Go's export rule.

---

## Goal

Reclaim accumulated SLOC and maintenance overhead left in `src/` and `test/unit/` after the v2.0.0 checker, WASM, and typed-web-platform work, without losing test coverage, Go-spec faithfulness, or Sentrux architectural compliance.

An empirical audit on `main` (`e1a5cef5`, 2026-12-02) showed that two items from the original idea seed are already resolved (`JS_DYNAMIC_ANY` has 0 occurrences; `plans/v2.0.0/next-steps.md` is already deleted) and two others are still actively required (`anyKind(t) === "dynamic"` for `ES_BUILTIN_GLOBALS` / untyped npm / `.d.ts` `any`; `src/typechecker/stdlib/web.js` for WebGL and TypedArrays; `test/fuzz/` for the remaining 62 `check-baseline.txt` and 96 `conformance-go-baseline.txt` entries). The real, verified shrinkage targets are: dead prototype methods and exports in `src/`, duplicated cross-layer predicates and backend emission loops in `src/`, and repetitive single-snippet reject tests across the largest `test/unit/` files.

**Done means:**
- Every dead method, dead export, and duplicated helper listed in `Verified Gaps & Baseline Audit` is removed or consolidated into one shared definition, verified by `npm run check` (Biome + Sentrux layer gate + example type-checks) with zero new warnings.
- `npm test && npm run test:e2e` passes with zero regressions and no reduction in tested Go-spec cases across the consolidated unit test files.
- Targeted `test/unit/` consolidation cuts ≥ 1,200 net lines across the 8 targeted test files (`git diff --stat test/unit/`) while keeping every existing `assertErrorContains` diagnostic assertion intact.
- Unicode-uppercase exported functions in `wasm` packages are exported on the WASM boundary via the shared `isExported` helper (`test/unit/wasm/boundary.test.js`).
- `src/dts-parser.js` reuses canonical `types.js` basic singletons (`test/unit/types/dts-dictionary.test.js`), `src/lower/fmt-formatters.js` no longer imports from `src/lower/json-codecs.js` (`test/unit/compiler/lower.test.js`), and every `HELPER_*` string in `src/backend/js/runtime.js` plus `WASM_IMPORTS_JS` is syntax-validated in `test/unit/compiler/shared-helpers.test.js`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Remove empirically dead `src/` methods/exports; consolidate duplicated cross-layer predicates, lowering generator helpers, `.d.ts` primitive type singletons, WASM/JS emission loops, and repetitive `test/unit/` reject/regression boilerplate; syntax-check embedded JS runtime strings | Dead `_emitAssignToTarget`, `_isPkgExpr`, `closureMutates` wrapper, `resolveJsonFields` wrapper, `readableSignature`, `is64BitSigned`; shared `isExported`, `isVoid`, `methodOf`, `mentionsTypeParam`; canonical `types.js` singletons in `src/dts-parser.js`; shared `holdsFunc`/`INT_KINDS`/`UINT_KINDS`/`ALIAS`/`unalias`/`q` in `src/lower/gen-types.js`; `vm.Script` syntax check over `src/backend/js/runtime.js` `HELPER_*` + `WASM_IMPORTS_JS`; WASM map bucket-probe & byte/array copy-loop helpers; JS switch-temp & named-return helpers; table-driven consolidation of top 8 bloated `test/unit/` files | |
| **In scope: target-specific** | WASM boundary export check adopts Go's Unicode uppercase rule (`isExported` from `src/typechecker/types.js`) | `src/backend/wasm/boundary.js` | |
| **Excluded: active interop & stdlib** | Keep `anyKind(t) === "dynamic"` guards and `src/typechecker/stdlib/web.js` | `ES_BUILTIN_GLOBALS` (`Math`, `JSON`, `Date`, `Promise`, …), untyped npm imports, `.d.ts` `any`, `WebGLRenderingContext`, TypedArrays | Empirically live: WebIDL does not define ECMAScript built-ins, and `stdlib/gofront/` has no `webgl` package |
| **Excluded: deferred** | Keep `test/fuzz/` (`difffuzz.js`, `checkfuzz.js`, `conformance-go.js`, baselines) and defer retirement; defer broad conformance-fixture migration and architecture hardening | `test/fuzz/` (3,347 lines + 3 CLI unit tests); `deepFreeze`, module-level state, AST `._*` tags, `emitMapSet` full decomposition, JS regex heuristics, Biome lint tightening | User decision (2026-12-02): `check-baseline.txt` still has 62 non-excluded entries (`conformance-go-baseline.txt` wording diffs are non-goals after dropping `diagnostic-text-2`); structural hardening belongs to `compiler-architecture-hardening-plan.md` |

---

## Verified Gaps & Baseline Audit

**Baseline (`main` `e1a5cef5`, 2026-12-02):**
- `src/`: 79,984 lines (`src/backend/wasm/` 27,362, `src/typechecker/` 17,172, `src/backend/js/` 13,573, `src/lower/` 7,360, `src/cli/` 4,037, `src/parser/` 2,865, `src/link/` 2,252).
- `test/unit/`: 137,904 lines across 211 `.js` files (206 `.test.js` files, 5,688 `test()` calls, 4,171 `package main` snippets); conformance fixtures: 437 files (5,433 lines).
- `test/fuzz/`: 3,347 lines total (`check-baseline.txt`: 66 lines / 62 non-excluded entries / 0 `# excluded:`; `conformance-go-baseline.txt`: 96 lines).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| **Root: dead-compiler-symbols** | 4 prototype methods have 0 dot/string/bracket references anywhere in `src/` or `test/`: `_emitAssignToTarget`, `_isPkgExpr`, `Ownership.prototype.closureMutates`, `TypeChecker.prototype.resolveJsonFields`. | Static ref scan over `src/` + `test/`: `src/backend/wasm/emit-stmts.js:502`, `src/backend/wasm/emit.js:2055`, `src/lower/ownership.js:210`, `src/typechecker/resolve.js:2223` |
| **Root: dead-compiler-symbols** | 2 exported functions have 0 references anywhere (including their own file): `readableSignature`, `is64BitSigned`. | Export ref scan over `src/` + `test/`: `src/link/package-cache.js:221`, `src/typechecker/types.js:541` |
| **Root: duplicated-cross-layer-helpers** | `isExported` is duplicated in `src/backend/wasm/boundary.js:506` (ASCII-only `A`–`Z` bug) vs canonical Unicode `/^\p{Lu}/u` in `src/typechecker/types.js:1195`; `isVoid` is duplicated in `src/backend/wasm/method-expr.js:21` vs `src/typechecker/types.js:727`; `methodOf` is identically duplicated in `src/lower/fmt-formatters.js:195` and `src/lower/json-codecs.js:116`. | Duplicate-name scan + source inspection; Sentrux `.sentrux/rules.toml` allows `backend(2)` and `lower(3)` → `types(7)` and `lower(3)` → `lower(3)` |
| **Root: duplicated-cross-layer-helpers** | `mentionsTypeParam` is implemented 3 separate times with minor option differences (`depth` vs `seen`, `t.underlying` check, `t.name` guard). | Duplicate-name scan: `src/typechecker/expressions.js:243`, `src/lower/gen-types.js:74`, `src/backend/js/expressions.js:149` |
| **Root: duplicated-cross-layer-helpers** | `src/dts-parser.js:43-76` defines duplicate `ANY`, `VOID`, and `TS_PRIMITIVES` basic type objects instead of reusing the canonical singletons exported by `src/typechecker/types.js` (layer 7, already importable from `support(1)`). | Active probe (`parseDts("export function f(x: number, y: string, z: any): void;")` vs `types.js`): `{ float64SameRef: false, stringSameRef: false, anySameRef: false, voidSameRef: false }` |
| **Root: duplicated-cross-layer-helpers** | `src/lower/fmt-formatters.js:38` imports `holdsFunc` directly from sibling `src/lower/json-codecs.js:1344`, and both duplicate `INT_KINDS`, `UINT_KINDS`, `ALIAS`, `unalias`, and `q` instead of sharing them from `src/lower/gen-types.js`. | Source inspection: `src/lower/fmt-formatters.js:38,90-102`; `src/lower/json-codecs.js:38-83,1344` |
| **Root: unvalidated-runtime-strings** | `src/backend/js/runtime.js` holds 49 `HELPER_*` JS implementations (1,670 lines) inside template literals that Biome cannot syntax-check, and `src/backend/wasm/boundary.js:1872` embeds `WASM_IMPORTS_JS`; no unit test parses all exported helper strings together. | Active probe (`node -e` parsing all 49 `HELPER_*` exports with `vm.Script`): `{ total: 49, bad: 0 }` (currently unguarded by any test) |
| **Root: duplicated-backend-loops** | WASM map bucket-probe loop (`b = h & (num_buckets - 1)` → `idx = buckets[b]` → `block/loop` while `idx != -1` → load `entries[idx]`) is duplicated across `emitMapLookup`, `emitMapSet`, `emitMapDelete`, and `emitMapProject`. | 8-line block duplication scan: `src/backend/wasm/emit-maps.js:537,668,902,1190,1527,1653` |
| **Root: duplicated-backend-loops** | WASM indexed array/byte-slice copy loop (`iTmp = 0` → `block/loop` → `array.get` → `array.set` → `iTmp++`) is duplicated across `_emitArrayCopy`, `_emitStringToByteSlice`, and `_emitByteSliceToString`. | 8-line block duplication scan: `src/backend/wasm/emit-exprs.js:1270,3502,3740` |
| **Root: duplicated-backend-loops** | JS switch temp counter/declaration boilerplate (`this._swCounter = (this._swCounter ?? 0) + 1; const tmp = ...`) is duplicated 4× in `src/backend/js/statements.js`, and `namedReturnVars` return-tuple assembly is duplicated 3× across `src/backend/js/index.js` and `src/backend/js/statements.js`. | 6-line block duplication scan: `src/backend/js/statements.js:2648,2676,2711,2734` (`_complexSwitchCases`, `_typeParamSwitchCases`, `_pointerOrIfaceSwitchCases`, `_structSwitchCases`); `src/backend/js/index.js:1633,1645` (`_genBody`) & `src/backend/js/statements.js:1456` (`_genReturnStmt`) |
| **Root: repetitive-unit-test-boilerplate** | Top 8 bloated unit test files contain 160+ standalone single-snippet reject `test()` blocks and repeated multi-line snippets (`checks.test.js` 3,100L / 77 `assertErrorContains`; `errors.test.js` 1,267L / 40; `generics.test.js` 5,928L / 57; `web-packages.test.js` 2,085L / 40; `wasm/pointers.test.js` 1,391L / 16 small rejects; `types/arrays.test.js` 694L / 20 small rejects; `builtins/json.test.js` 3,729L / repeated `User`/`Base`/`Top` fixtures; `language/codegen-regressions.test.js` 949L / 40 tests). | Unit test AST/pattern audit over 206 `.test.js` files; 54 exact duplicate Go snippets found across `test/unit/` |
| **Control (passing): interop & working notes** | `JS_DYNAMIC_ANY` = 0 occurrences; `plans/v2.0.0/next-steps.md` already absent; `anyKind(t) === "dynamic"` is actively required for `ES_BUILTIN_GLOBALS`, untyped npm, `.d.ts` `any`; `src/typechecker/stdlib/web.js` (367L) is actively required for WebGL & TypedArrays. | `grep -rn JS_DYNAMIC_ANY src/ test/` (0 hits); `find plans -maxdepth 3`; `src/typechecker/types.js:118,704`; `src/typechecker/stdlib/index.js:53` |
| **Control (passing): fuzz baselines** | `test/fuzz/check-baseline.txt` has 62 non-excluded entries (`R9`, `W1`, `builtin-complex-operands`); `conformance-go-baseline.txt` has 96 entries. | `grep -cvE '^(#\|$)' test/fuzz/check-baseline.txt` → 62; `wc -l test/fuzz/conformance-go-baseline.txt` → 96 |

---

## Approach

### 1. Architecture & Design Decisions
- **Respect Sentrux layer order strictly** (`cli(0) → support(1) → backend(2) → lower(3) → typechecker(4) → parser(5) → lexer(6) → types(7)`):
  - Shared type predicates (`isExported`, `isVoid`, `mentionsTypeParam`) live in `src/typechecker/types.js` (layer 7), which every higher layer (`typechecker`, `lower`, `backend/js`, `backend/wasm`) already imports.
  - Shared lowering helper `methodOf(t, name)` and shared Go-codegen utilities (`holdsFunc`, `INT_KINDS`, `UINT_KINDS`, `ALIAS`, `unalias`, `q`) live in `src/lower/gen-types.js` (layer 3) and are imported by `src/lower/fmt-formatters.js` and `src/lower/json-codecs.js`, eliminating the sibling import between them.
  - `src/dts-parser.js` (layer 1, `support`) imports canonical primitive singletons (`ANY`, `VOID`, `NIL`, `INT*`, `UINT*`, `FLOAT*`, `STRING`, `BOOL`, `BYTE`, `RUNE`) from `src/typechecker/types.js` (layer 7), and `test/unit/compiler/shared-helpers.test.js` syntax-checks every exported `HELPER_*` string in `src/backend/js/runtime.js` and `WASM_IMPORTS_JS` in `src/backend/wasm/boundary.js` via `node:vm` `Script`.
  - Backend emission loop helpers stay inside their own backend modules (`src/backend/wasm/emit-maps.js`, `src/backend/wasm/emit-exprs.js`, `src/backend/js/statements.js`, `src/backend/js/index.js`) so no cross-backend imports are introduced.
- **Avoid overlap with `compiler-architecture-hardening-plan.md`**:
  - Do not touch `deepFreeze` (`src/link/package-cache.js`), module-level singletons (`v128Conv`, `bundled`), AST `._*` side tables, or Biome lint rule escalation (owned by `compiler-architecture-hardening-plan.md`), nor JS zero/BigInt regexes (owned by `correctness-fixes-plan.md`).
  - In `src/backend/wasm/emit-maps.js`, extract only the shared bucket-lookup/probe helper used across all 4 map emitters; leave full decomposition of `emitMapSet` to `compiler-architecture-hardening-plan.md`, which runs after this plan and builds on `_emitMapBucketProbe`.
- **Targeted `test/unit/` consolidation**:
  - Keep every test file in place and preserve every test name and `assertErrorContains` substring so `--grep` workflows and negative-test convention checks remain 100% intact.
  - Convert standalone single-snippet `test(name, () => { const { errors } = compile(src); assertErrorContains(errors, msg); })` blocks into compact `[name, code, expected]` tables (matching the existing `controlFlowErrorCases` and `typeErrorCases` convention in `checks.test.js` and `errors.test.js`), and factor repeated Go fixture preambles in `json.test.js` / `codegen-regressions.test.js` into local helper functions.

### 2. Invariants & Safety Bounds
- **Zero behavioural regressions** on JS, `both`, and `wasm` targets (only intentional behavioural change: Unicode-uppercase exported symbols on the WASM boundary now match Go's `isExported` rule).
- **`mentionsTypeParam` option parity**: `src/lower/gen-types.js` traverses `t.underlying` on `named` types and skips named `struct`/`interface`; `src/typechecker/expressions.js` checks `t.typeArgs` on `struct` and does not skip named `struct`/`interface`; `src/backend/js/expressions.js` skips named `struct` and does not traverse `t.underlying`. The unified helper in `src/typechecker/types.js` accepts explicit boolean options (`{ followUnderlying = false, skipNamedComposite = false }`) with cycle-safe `seen = new Set()` so every caller preserves its exact semantics.
- **Negative-test convention preserved**: every consolidated error case still runs through `assertErrorContains(errors, expected)` (never `errors.length > 0`).

### 3. Edge Cases & Error Handling
- **`isVoid(t)` in `method-expr.js`**: `src/backend/wasm/method-expr.js:21` treated `!t` as void (`!t || (t.kind === "basic" && t.name === "void")`), while `src/typechecker/types.js:727` checks `t?.kind === "basic" && t.name === "void"`. Keep `!t || isVoid(t)` at the single call site in `returnTypeNode(t)` so `null`/`undefined` return types continue returning `null`.
- **WASM map probe loop depth**: `br_if` depths inside the extracted bucket-probe helper depend on nesting; pass a body callback `emitOnHit(entryLoc, idxLoc)` and `emitNext()` (or return the loop structure) so `emitMapLookup`, `emitMapSet`, `emitMapDelete`, and `emitMapProject` cannot drift on block nesting depth.

---

## Implementation Tasks

### Phase 1: Dead code removal & cross-layer predicate consolidation
- [ ] Task 1.1: Remove dead WASM emitter methods and dead type export
  - Files: `src/backend/wasm/emit-stmts.js`, `src/backend/wasm/emit.js`, `src/typechecker/types.js`
  - Test: `test/unit/compiler/dead-exports.test.js` (or `test/unit/wasm/boundary.test.js` — first verify no code or test references `_emitAssignToTarget`, `_isPkgExpr`, or `is64BitSigned`, and assert `FunctionEmitter.prototype._emitAssignToTarget === undefined` / `FunctionEmitter.prototype._isPkgExpr === undefined`)
  - Done when: `_emitAssignToTarget`, `_isPkgExpr`, and `is64BitSigned` are deleted, the `test/unit/compiler/dead-exports.test.js` entry is removed from `plan-paths.test.js` `EXEMPT` if that file was created (`findStaleExempt` fails otherwise), and `npm run check && node test/unit/run.js wasm/ compiler/plan-paths.test.js` passes.
- [ ] Task 1.2: Remove dead lowering, checker, and package-cache wrappers
  - Files: `src/lower/ownership.js`, `src/typechecker/resolve.js`, `src/link/package-cache.js`
  - Test: `test/unit/compiler/package-cache.test.js` (verify `package-cache.js` no longer exports `readableSignature`; verify `Ownership` and `TypeChecker` tests pass without `closureMutates` / `resolveJsonFields` wrapper methods)
  - Done when: `Ownership.prototype.closureMutates`, `TypeChecker.prototype.resolveJsonFields`, and `readableSignature` are deleted and `npm run check && node test/unit/run.js compiler/ types/` passes.
- [ ] Task 1.3: Consolidate `isExported`, `isVoid`, and `methodOf` onto shared layer definitions
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/method-expr.js`, `src/lower/gen-types.js` (plus importing `methodOf` in `src/lower/fmt-formatters.js` and `src/lower/json-codecs.js` — split `methodOf` into its own helper import)
  - Test: `test/unit/wasm/boundary.test.js` (failing test written first: a `wasm` package exporting a Unicode-uppercase function such as `func Über() int { return 42 }` is exported on the WASM boundary facade)
  - Done when: `boundary.js` imports `isExported` from `../../typechecker/types.js`, `method-expr.js` imports `isVoid` from `../../typechecker/types.js`, `fmt-formatters.js` and `json-codecs.js` share `methodOf` from `./gen-types.js`, and the Unicode export test + `npm run check` pass.

### Phase 2: Unify `mentionsTypeParam` & backend emission loops
- [ ] Task 2.1: Unify `mentionsTypeParam` in `src/typechecker/types.js`
  - Files: `src/typechecker/types.js`, `src/typechecker/expressions.js`, `src/lower/gen-types.js`, `src/backend/js/expressions.js` (update the 3 callers to import the single helper)
  - Test: `test/unit/types/generics.test.js` (failing unit tests for `mentionsTypeParam` covering cycle safety, `followUnderlying`, `skipNamedComposite`, and `struct`/`interface`/`func`/`map`/`slice`/`pointer` traversal)
  - Done when: Only `src/typechecker/types.js` defines `mentionsTypeParam`, all 3 callers use it with explicit options, and `node test/unit/run.js types/generics.test.js wasm/generics.test.js` + `npm run check` pass.
- [ ] Task 2.2: Extract shared WASM map bucket-probe and indexed copy-loop helpers
  - Files: `src/backend/wasm/emit-maps.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/map-keys.test.js` and `test/unit/wasm/arrays.test.js` (verify lookup, set, delete, clear/project, array copy, `[]byte(s)`, and `string(b)` produce identical output and pass `WebAssembly.validate`)
  - Done when: `emit-maps.js` shares one `_emitMapBucketProbe` helper across `emitMapLookup`, `emitMapSet`, `emitMapDelete`, and `emitMapProject`, `emit-exprs.js` shares one `_emitIndexedCopyLoop` helper across `_emitArrayCopy`, `_emitStringToByteSlice`, and `_emitByteSliceToString`, and `node test/unit/run.js wasm/` passes.
- [ ] Task 2.3: Extract shared JS switch-temp and named-return helpers
  - Files: `src/backend/js/statements.js`, `src/backend/js/index.js`
  - Test: `test/unit/language/value-semantics.test.js` and `test/unit/types/generics.test.js` (verify complex, type-param, pointer/interface, and struct switches plus named-return functions produce identical output)
  - Done when: The 4 switch helpers in `statements.js` share one `_allocSwitchTemp(tag)` helper, `_genBody` and `_genReturnStmt` share one `_namedReturnExpr()` helper, and `npm run check && node test/unit/run.js language/ types/` passes.

### Phase 3: Targeted unit test consolidation — typechecker & generics
- [ ] Task 3.1: Table-drive repetitive reject tests in `checks.test.js` and `errors.test.js`
  - Files: `test/unit/types/checks.test.js`, `test/unit/types/errors.test.js`
  - Test: `node test/unit/run.js types/checks.test.js types/errors.test.js` (record baseline passing test count before edit; assert post-edit passing test count is identical or greater, and every `assertErrorContains` substring is preserved)
  - Done when: Standalone single-snippet reject blocks in both files are consolidated into table-driven arrays, test count does not drop, and `npm run check` passes.
- [ ] Task 3.2: Table-drive repetitive reject tests in `generics.test.js` and `arrays.test.js`
  - Files: `test/unit/types/generics.test.js`, `test/unit/types/arrays.test.js`
  - Test: `node test/unit/run.js types/generics.test.js types/arrays.test.js` (record baseline passing test count before edit; assert post-edit passing test count is identical or greater)
  - Done when: Standalone single-snippet reject blocks in both files are consolidated into table-driven arrays, test count does not drop, and `npm run check` passes.

### Phase 4: Targeted unit test consolidation — web, WASM & regression suites
- [ ] Task 4.1: Table-drive repetitive reject tests in `web-packages.test.js` and `wasm/pointers.test.js`
  - Files: `test/unit/compiler/web-packages.test.js`, `test/unit/wasm/pointers.test.js`
  - Test: `node test/unit/run.js compiler/web-packages.test.js wasm/pointers.test.js` (record baseline passing test count before edit; assert post-edit passing test count is identical or greater)
  - Done when: Standalone single-snippet reject blocks in both files are consolidated into table-driven arrays, test count does not drop, and `npm run check` passes.
- [ ] Task 4.2: Consolidate repeated fixtures in `builtins/json.test.js` and `language/codegen-regressions.test.js`
  - Files: `test/unit/builtins/json.test.js`, `test/unit/language/codegen-regressions.test.js`
  - Test: `node test/unit/run.js builtins/json.test.js language/codegen-regressions.test.js` (record baseline passing test count before edit; assert post-edit passing test count is identical or greater, and total net diff across Phases 3–4 removes ≥ 1,200 lines)
  - Done when: Repeated `User`/`Base`/`Top` JSON fixtures and repetitive boilerplate wrappers in `codegen-regressions.test.js` share local helpers/tables, all unit tests pass, and `npm run check` passes.

### Phase 5: `.d.ts` type singletons, lowering generator dedup & runtime string validation
- [ ] Task 5.1: Reuse canonical `src/typechecker/types.js` basic singletons in `src/dts-parser.js`
  - Files: `src/dts-parser.js`
  - Test: `test/unit/types/dts-dictionary.test.js` (failing test written first: assert `parseDts("export function f(x: number, y: string, z: any): void;")` returns `FLOAT64`, `STRING`, `ANY`, and `VOID` by exact object identity from `src/typechecker/types.js`)
  - Done when: Local `ANY`, `VOID`, and duplicate basic type objects in `TS_PRIMITIVES` are replaced with imports from `./typechecker/types.js`, `scripts/check-layers.js` passes, and `node test/unit/run.js types/ compiler/web-packages.test.js` + `npm run check` pass.
- [ ] Task 5.2: Move shared codegen constants and `holdsFunc` into `src/lower/gen-types.js`
  - Files: `src/lower/gen-types.js`, `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`
  - Test: `test/unit/compiler/lower.test.js` (verify `gen-types.js` exports `holdsFunc`, `INT_KINDS`, `UINT_KINDS`, `ALIAS`, `unalias`, and `q`, and `fmt-formatters.js` no longer imports from `./json-codecs.js`)
  - Done when: `fmt-formatters.js` and `json-codecs.js` import `holdsFunc`, `INT_KINDS`, `UINT_KINDS`, `ALIAS`, `unalias`, and `q` from `./gen-types.js` with zero sibling import between them, and `node test/unit/run.js compiler/lower.test.js builtins/json.test.js stdlib/fmt.test.js` + `npm run check` pass.
- [ ] Task 5.3: Add syntax validation test for all embedded JS runtime helper strings
  - Files: `test/unit/compiler/shared-helpers.test.js`
  - Test: `test/unit/compiler/shared-helpers.test.js` (unit test parsing every exported `HELPER_*` string in `src/backend/js/runtime.js` and `WASM_IMPORTS_JS` in `src/backend/wasm/boundary.js` with `new vm.Script(...)`, asserting `HELPER_*` count > 0 and every entry parses with zero `SyntaxError`)
  - Done when: Every `HELPER_*` export in `src/backend/js/runtime.js` and `WASM_IMPORTS_JS` in `src/backend/wasm/boundary.js` is parsed in `test/unit/compiler/shared-helpers.test.js`, and `node test/unit/run.js compiler/shared-helpers.test.js` + `npm run check` pass.
