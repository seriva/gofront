# WASM Backend: IR, Binary Encoder, WAT, Types & Monomorphiser in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md), [02-js-backend-expressions-templ-and-parity-plan.md](../05-js-backend/02-js-backend-expressions-templ-and-parity-plan.md), and (schedule order; shared `wasm_marker.go` from `05-js-backend/01`) [01-cli-commands-minifier-and-assets-plan.md](../06-cli-core/01-cli-commands-minifier-and-assets-plan.md). Split from the original WASM backend plan; ports ~8,174 JS LOC across `src/backend/wasm/{ir,array-limit,encode,wat,types,module-emitter,prescan,monomorph,method-expr,variadic,globals}.js`. Prerequisite for [02-wasm-emitters-statements-and-expressions-plan.md](02-wasm-emitters-statements-and-expressions-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤150 Go prod LOC` tasks (sequential `≤15`-task plans if >15 tasks). **Model tier:** Frontier.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build the non-statement/expression foundation of `internal/backend/wasm` using compact typed Go IR structs (enum opcode + inline numeric operands instead of heap-allocated JS objects), a dependency-free growable `[]byte` WasmGC binary encoder, deterministic WAT printer, canonical `wasmTypeKey` registry, monomorphiser, and global/`//go:embed` data-segment emitter.

**Done means:**
- `go test -race -count=5 ./internal/backend/wasm/...` passes with deterministic type/function/global/data indices.
- Emitted binary modules pass `WebAssembly.validate` (when Node is available) and match `test/unit/wasm/{ir,encode,wat}.test.js`.
- `node scripts/check-go-layers.js` confirms `internal/backend/wasm` never imports `internal/backend/js`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Typed IR, `array_limit`, `byte_writer`, `encode`, `wat`, `types` (`wasmTypeKey`), `module_emitter`, `prescan`, `monomorph`, `method_expr`, `variadic`, `globals` | `internal/backend/wasm/{ir,array_limit,byte_writer,encode,wat,types,module_emitter,prescan,monomorph,method_expr,variadic,globals}.go` | |
| **Excluded: deferred** | Function/statement/expression emitters, builtins/maps/SIMD/natives, multi-package linker, boundary facade, `wasm-opt`, parity gate | Handled in `07-wasm-backend/02–04` | Splits ~30.9k LOC WASM backend + linker into 4 balanced plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `module-emitter.js` (**2,178L**, +71L), `monomorph.js` (**1,602L**, +5L), `encode.js` (1,379L), `types.js` (**1,216L**, +4L), `globals.js` (**508L**, -33L), `prescan.js` (**445L**, +20L), `wat.js` (381L), `method-expr.js` (244L), `ir.js` (117L), `variadic.js` (98L), `array-limit.js` (6L) → **8,174L** total | `wc -l src/backend/wasm/*.js` on `383e69e2` |
| v2.3.0 additions (`05`–`07`) | 5 of 11 files changed in v2.3.0: `module-emitter.js` (`_noteMapGoForm`, `getDeferCellTypeIndex()`, `getPrintTextIndex()`/`getSliceTextIndex()`/`getComplexTextIndex()`), `prescan.js` (`printOperandForm` prescanning `print_text`/`is_string`/`slice_text`/`complex_text`), `monomorph.js` (`monoChecker.dupCasesChecked = true`), `types.js` (binding-based `simd` detection, `isReplaceableRef` incl. `getSharedInfo`, bare-named `isUnhashableGoType`), `globals.js` (unified `zeroConst` for `v128`/`simd`, canonical literals, `07-runtime-speed-size` `specRank`/`nameRank` for `var _ = ...` init order). Also note `InjectGoFrontSection` moves from JS `optimize.js:57` into `encode.go` (reused by `07-wasm-backend/04` Task 4). Pin exact line ranges after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/backend/wasm/` |

---

## Approach

### 1. Architecture & Design Decisions
- **Compact typed IR (`ir.go`):** Small value struct (`Op Opcode`, inline numeric fields, optional `TypeName` and cold payload slice for `br_table`/`v128`).
- **Dependency-free encoder (`encode.go`):** LEB128, `rec` type groups, GC struct/array/sub types, EH `try_table`/`exnref`, SIMD `v128`, Data/DataCount, GoFront custom marker section (reusing `shared.GoFrontSectionBytes`/`shared.IsGoFrontWasm` from `05-js-backend/01` Task 1, plus `InjectGoFrontSection` moved here from JS `optimize.js`), function-level WASM source map, and strict operand validation.
- **Zero package-level mutable state:** All counters live on per-module/per-call structs — explicitly eliminate JS module-level `activeNamedTypes`/`nextBackRefId` (`src/backend/wasm/types.js:72-73`) and shared `_f32Arr`/`_f64Arr` (`src/backend/wasm/encode.js:55-63`) for `-race`.

### 2. Invariants & Safety Bounds
- `internal/backend/wasm` sits at Layer 3 and never imports `internal/backend/js`.
- `rec` groups, type/function/global/data indices, and export order come from source-ordered or sorted slices, never Go map iteration (`01-prep/04` *Deterministic output*).
- `encode.go` rejects invalid operands with `InternalCompilerError`.
- WAT number text (`f32.const`/`f64.const`, `i64` literals) and string/data text are printed exactly as `src/backend/wasm/wat.js` prints them, using `internal/jscompat.FormatNumber` where the JS uses `String(n)`, `jscompat.Stringify` for JSON sites (`encode.js` 2, `monomorph.js` 2), `slices.SortStableFunc` + `jscompat.CompareUTF16` for sorts (`types.js` 3, `globals.js` 1), and `jscompat.OrderedMap`/`OrderedSet` where JS iterates `Map`/`Set` (`01-prep/04` *JS semantics the Go port must reproduce*). `test/unit/fixtures/wasm/golden.wat` (`07-wasm-backend/03`) depends on these.

### 3. Edge Cases & Error Handling
- Huge `//go:embed` data segments stream directly into `[]byte` with zero quadratic copies.
- Blank `_` struct fields are renamed internally and never selected by name.

---

## Implementation Tasks

- [ ] Task 1: Implement typed `ir.go` and `array_limit.go`
  - Files: `internal/backend/wasm/ir.go`, `internal/backend/wasm/array_limit.go`
  - Test: `internal/backend/wasm/ir_test.go` (mirrors `test/unit/wasm/ir.test.js`)
  - Done when: every IR opcode has a compact typed representation
- [ ] Task 2: Port `encode.go` (reusing `shared.GoFrontSectionBytes`/`shared.IsGoFrontWasm`, moving `InjectGoFrontSection` here from JS `optimize.js`) and `byte_writer.go`
  - Files: `internal/backend/wasm/encode.go`, `internal/backend/wasm/byte_writer.go`
  - Test: `internal/backend/wasm/encode_test.go` (mirrors `test/unit/wasm/encode.test.js`, `IsGoFrontWasm`, `InjectGoFrontSection`, LEB128, source map)
  - Done when: emitted bytes pass `WebAssembly.validate` when Node is available
- [ ] Task 3: Port `wat.go` deterministic WAT printer
  - Files: `internal/backend/wasm/wat.go`
  - Test: `internal/backend/wasm/wat_test.go` (mirrors `test/unit/wasm/wat.test.js`)
  - Done when: `go test ./internal/backend/wasm -run 'IR|Encode|WAT'` passes
- [ ] Task 4: Port `types.go` canonical `wasmTypeKey` & WasmGC type builders (binding-based `simd` detection, `isReplaceableRef` incl. `getSharedInfo`, bare-named `isUnhashableGoType`, per-call `activeNamedTypes`/`nextBackRefId`)
  - Files: `internal/backend/wasm/types.go`
  - Test: `internal/backend/wasm/types_test.go` (recursive types, blank fields, named non-struct, nullability, `shared` ref boxing)
  - Done when: type keys match `src/backend/wasm/types.js`
- [ ] Task 5: Port `module_emitter.go` (imports, globals, funcs, tables, data, exports, `_noteMapGoForm`, `getDeferCellTypeIndex()`, `getPrintTextIndex()`/`getSliceTextIndex()`/`getComplexTextIndex()`)
  - Files: `internal/backend/wasm/module_emitter.go`
  - Test: `internal/backend/wasm/module_emitter_test.go` (section ordering, `rec` groups, `ref.func`)
  - Done when: emits valid skeleton WasmGC modules
- [ ] Task 6: Port `prescan.go` (component-type prescan for `__any_eq`/`__any_hash`/dispatchers + `printOperandForm` prescanning `print_text`/`is_string`/`slice_text`/`complex_text`)
  - Files: `internal/backend/wasm/prescan.go`
  - Test: `internal/backend/wasm/prescan_test.go`
  - Done when: discovers all required runtime dispatch types
- [ ] Task 7: Port `monomorph.go` scoped generics specialization (incl. `dupCasesChecked = true`)
  - Files: `internal/backend/wasm/monomorph.go`
  - Test: `internal/backend/wasm/monomorph_test.go` (mirrors `test/unit/wasm/generics.test.js` specialization)
  - Done when: specializes without mutating shared ASTs
- [ ] Task 8: Port `method_expr.go` and `variadic.go`
  - Files: `internal/backend/wasm/method_expr.go`, `internal/backend/wasm/variadic.go`
  - Test: `internal/backend/wasm/method_variadic_test.go` (mirrors `test/unit/wasm/variadic.test.js`)
  - Done when: `go test ./internal/backend/wasm` passes specialization tests
- [ ] Task 9: Port `globals.go` (const init, unified `zeroConst` for `v128`/`simd`, canonical literals, `specRank`/`nameRank` for `var _ = ...` generated-before-user init ordering, folded values & `//go:embed` data segments)
  - Files: `internal/backend/wasm/globals.go`
  - Test: `internal/backend/wasm/globals_test.go` (mirrors `test/unit/wasm/data-section.test.js`, `simd` globals, `var a any = 1`, `var _ = ...` generated-before-user init order)
  - Done when: `go test -race -count=5 ./internal/backend/wasm/...` passes
