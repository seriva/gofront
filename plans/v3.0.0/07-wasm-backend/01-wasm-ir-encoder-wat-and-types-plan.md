# WASM Backend: IR, Binary Encoder, WAT, Types & Monomorphiser in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md) and [02-js-backend-expressions-templ-and-parity-plan.md](../05-js-backend/02-js-backend-expressions-templ-and-parity-plan.md). Split from the original WASM backend plan; ports ~8,400 JS LOC across `src/backend/wasm/{ir,array-limit,encode,wat,types,module-emitter,prescan,monomorph,method-expr,variadic,globals}.js`. Prerequisite for [02-wasm-emitters-statements-and-expressions-plan.md](02-wasm-emitters-statements-and-expressions-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Frontier.  
**Release note:** Ports GoFront's compact typed WASM IR, dependency-free WasmGC/EH/SIMD binary encoder, deterministic WAT printer, canonical type registry, generics monomorphiser, method expressions, variadics, and global/embed data-segment emitters to Go.  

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
| **Excluded: deferred** | Function/statement/expression emitters, builtins/maps/SIMD/natives, multi-package linker, boundary facade, `wasm-opt`, parity gate | Handled in `07-wasm-backend/02–04` | Splits 29k LOC WASM backend into 4 balanced plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `module-emitter.js` (2,107L), `monomorph.js` (1,597L), `encode.js` (1,379L), `types.js` (1,212L), `globals.js` (541L), `prescan.js` (425L), `wat.js` (381L), `method-expr.js` (244L), `ir.js` (117L), `variadic.js` (98L), `array-limit.js` (6L) | `wc -l src/backend/wasm/*.js` |
| v2.3.0 overlap | `ir.js`, `encode.js`, `wat.js`, `monomorph.js`, `prescan.js`, `method-expr.js`, `variadic.js`, `array-limit.js` are untouched; only `types.js` and `globals.js` see small v2.3.0 edits | Audit of `plans/v2.3.0/05–07` |

---

## Approach

### 1. Architecture & Design Decisions
- **Compact typed IR (`ir.go`):** Small value struct (`Op Opcode`, inline numeric fields, optional `TypeName` and cold payload slice for `br_table`/`v128`).
- **Dependency-free encoder (`encode.go`):** LEB128, `rec` type groups, GC struct/array/sub types, EH `try_table`/`exnref`, SIMD `v128`, Data/DataCount, GoFront custom marker section (`IsGoFrontWasm`), function-level WASM source map, and strict operand validation.
- **Zero package-level mutable state:** All counters live on per-module structs.

### 2. Invariants & Safety Bounds
- `internal/backend/wasm` sits at Layer 3 and never imports `internal/backend/js`.
- `rec` groups, type/function/global/data indices, and export order come from source-ordered or sorted slices, never Go map iteration (`01-prep/04` *Deterministic output*).
- `encode.go` rejects invalid operands with `InternalCompilerError`.
- WAT number text (`f32.const`/`f64.const`, `i64` literals) and string/data text are printed exactly as `src/backend/wasm/wat.js` prints them, using `internal/jscompat.FormatNumber` where the JS uses `String(n)`; JS `Map`/`Set` iteration that decides type/function/global order uses `jscompat.OrderedMap`/`OrderedSet` (`01-prep/04` *JS semantics the Go port must reproduce*). `test/unit/fixtures/wasm/golden.wat` (`07-wasm-backend/03`) depends on both.

### 3. Edge Cases & Error Handling
- Huge `//go:embed` data segments stream directly into `[]byte` with zero quadratic copies.
- Blank `_` struct fields are renamed internally and never selected by name.

---

## Implementation Tasks

### Phase 1: WASM IR, binary encoder & WAT printer
- [ ] Task 1.1: Implement typed `ir.go` and `array_limit.go`
  - Files: `internal/backend/wasm/ir.go`, `internal/backend/wasm/array_limit.go`
  - Test: `internal/backend/wasm/ir_test.go` (mirrors `test/unit/wasm/ir.test.js`)
  - Done when: every IR opcode has a compact typed representation
- [ ] Task 1.2: Port `encode.go` and `byte_writer.go`
  - Files: `internal/backend/wasm/encode.go`, `internal/backend/wasm/byte_writer.go`
  - Test: `internal/backend/wasm/encode_test.go` (mirrors `test/unit/wasm/encode.test.js`, `IsGoFrontWasm`, `InjectGoFrontSection`, LEB128, source map)
  - Done when: emitted bytes pass `WebAssembly.validate` when Node is available
- [ ] Task 1.3: Port `wat.go` deterministic WAT printer
  - Files: `internal/backend/wasm/wat.go`
  - Test: `internal/backend/wasm/wat_test.go` (mirrors `test/unit/wasm/wat.test.js`)
  - Done when: `go test ./internal/backend/wasm -run 'IR|Encode|WAT'` passes

### Phase 2: Type registry, `ModuleEmitter` & prescan
- [ ] Task 2.1: Port `types.go` canonical `wasmTypeKey` & WasmGC type builders
  - Files: `internal/backend/wasm/types.go`
  - Test: `internal/backend/wasm/types_test.go` (recursive types, blank fields, named non-struct, nullability)
  - Done when: type keys match `src/backend/wasm/types.js`
- [ ] Task 2.2: Port `module_emitter.go` (imports, globals, funcs, tables, data, exports)
  - Files: `internal/backend/wasm/module_emitter.go`
  - Test: `internal/backend/wasm/module_emitter_test.go` (section ordering, `rec` groups, `ref.func`)
  - Done when: emits valid skeleton WasmGC modules
- [ ] Task 2.3: Port `prescan.go` (component-type prescan for `__any_eq`/`__any_hash`/dispatchers)
  - Files: `internal/backend/wasm/prescan.go`
  - Test: `internal/backend/wasm/prescan_test.go`
  - Done when: discovers all required runtime dispatch types

### Phase 3: Monomorphisation, method expressions, variadics & globals
- [ ] Task 3.1: Port `monomorph.go` scoped generics specialization
  - Files: `internal/backend/wasm/monomorph.go`
  - Test: `internal/backend/wasm/monomorph_test.go` (mirrors `test/unit/wasm/generics.test.js` specialization)
  - Done when: specializes without mutating shared ASTs
- [ ] Task 3.2: Port `method_expr.go` and `variadic.go`
  - Files: `internal/backend/wasm/method_expr.go`, `internal/backend/wasm/variadic.go`
  - Test: `internal/backend/wasm/method_variadic_test.go` (mirrors `test/unit/wasm/variadic.test.js`)
  - Done when: `go test ./internal/backend/wasm` passes specialization tests
- [ ] Task 3.3: Port `globals.go` (const init, folded values & `//go:embed` data segments)
  - Files: `internal/backend/wasm/globals.go`
  - Test: `internal/backend/wasm/globals_test.go` (mirrors `test/unit/wasm/data-section.test.js`, `simd` globals, `var a any = 1`)
  - Done when: `go test -race -count=5 ./internal/backend/wasm/...` passes
