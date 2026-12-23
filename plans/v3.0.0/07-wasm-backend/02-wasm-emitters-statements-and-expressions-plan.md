# WASM Backend: Statement & Expression Emitters in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-wasm-ir-encoder-wat-and-types-plan.md](01-wasm-ir-encoder-wat-and-types-plan.md). Split from the original WASM backend plan; ports ~10,300 JS LOC across `src/backend/wasm/{emit,emit-stmts,emit-exprs}.js`. Prerequisite for [03-wasm-builtins-maps-simd-and-stdlib-plan.md](03-wasm-builtins-maps-simd-and-stdlib-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Ports GoFront's WASM function emitter (closures, `try_table` defer/recover, panic text formatting), statement emitters (including range-over-func enclosing defer ownership), and expression emitters (folded float/complex conversions, structs with blank fields, interfaces, and `any` equality).  

---

## Goal

Build the core instruction emitters of `internal/backend/wasm` (`emit.go`, `emit_stmts.go`, `emit_ranges.go`, `emit_exprs.go`, `emit_composites.go`, `emit_interfaces.go`) on top of `07-wasm-backend/01`'s typed IR and type registry, matching v2.3.0 Go semantics including enclosing `_deferOwner` for range-over-func `defer`, folded float/complex constant conversions, and blank `_` field zeroing.

**Done means:**
- `go test -race -count=5 ./internal/backend/wasm/...` passes across all statement, range, scalar, composite, and interface emitter tests.
- All emitted test modules pass `WebAssembly.validate` (when Node is available).

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Function emitter core (locals, control stack, closures, `try_table` defer/recover, panic formatting), statements, loops/`range` (incl. enclosing `_deferOwner`), scalar/complex/folded-const expressions, structs (blank fields, deep copy)/arrays/slices/pointers, calls/interfaces/assertions/`any` | `internal/backend/wasm/{emit,emit_stmts,emit_ranges,emit_exprs,emit_composites,emit_interfaces}.go` | |
| **Excluded: deferred** | Builtins, maps, `gofront/shared`, `gofront/simd`, natives/intrinsics, function pruning, module driver, golden WAT | Handled in `07-wasm-backend/03` | Splits the two largest WASM files into their own focused plan |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/wasm/emit-stmts.js` (4,796L), `src/backend/wasm/emit-exprs.js` (3,465L), `src/backend/wasm/emit.js` (2,046L) | `wc -l src/backend/wasm/emit*.js` |
| v2.3.0 overlap | All 3 files are modified by v2.3.0 (`rangefunc-defer-owner`, folded float/complex conversions, blank `_` fields, `print`/`println`, `any`); pin exact JS function ranges after v2.3.0 merges | Audit of `plans/v2.3.0/05–06` |

---

## Approach

### 1. Architecture & Design Decisions
- **Range-over-func `defer`:** Reads `LowerResult.DeferOwners`; yield closures push `defer` onto their enclosing function's captured defer local, preserving `yield` return values, `break`/`return x`, and named results.
- **Folded float/complex conversions:** `emitTypeConversion` emits `f64.const`/`f32.const` from `checker.Info` folded values (matching `_emitFoldedIntConversion`).
- **Blank `_` struct fields:** Evaluate composite-literal elements for side effects, discard, store zero value, and skip blank fields in `_emitStructEq`.

### 2. Invariants & Safety Bounds
- All control-stack entries remain balanced; invalid sequences caught at encode time.
- Deterministic local/field/branch order (`01-prep/04` *Deterministic output*).

### 3. Edge Cases & Error Handling
- Uncaught panics format Go values identically (`panic(nil)` → `*runtime.PanicNilError`, `bool`, unsigned, floats, complex, defined types, `error`, `Stringer`).
- Deep struct stores through pointers copy fields value-wise in evaluation order.

---

## Implementation Tasks

### Phase 1: Function emitter core & statements
- [ ] Task 1.1: Port `emit.go` (locals, control stack, closures, `try_table` defer/recover, panic formatting)
  - Files: `internal/backend/wasm/emit.go`
  - Test: `internal/backend/wasm/emit_test.go` (mirrors `test/unit/wasm/closures.test.js` and `defer_recover.test.js`)
  - Done when: control-stack & defer/recover sequences validate cleanly
- [ ] Task 1.2: Port `emit_stmts.go` (assignments, value stores, `if`, `for`, `switch`/`type-switch`)
  - Files: `internal/backend/wasm/emit_stmts.go`
  - Test: `internal/backend/wasm/emit_stmts_test.go` (deep struct stores, multi-assign order, type-switch init, `fallthrough`)
  - Done when: non-range statement emitters pass
- [ ] Task 1.3: Port `emit_ranges.go` (`range` over slice/array/string/map/int/shared/iter)
  - Files: `internal/backend/wasm/emit_ranges.go`
  - Test: `internal/backend/wasm/emit_ranges_test.go` (mirrors `test/unit/wasm/range_func.test.js`, enclosing `_deferOwner`, `break`/`return x`, named results)
  - Done when: `go test ./internal/backend/wasm -run 'Emit|Stmt|Range'` passes

### Phase 2: Expressions — scalars, composites, interfaces & assertions
- [ ] Task 2.1: Port `emit_exprs.go` (folded float/complex const conversions, scalar/complex arithmetic, shifts)
  - Files: `internal/backend/wasm/emit_exprs.go`
  - Test: `internal/backend/wasm/emit_scalars_test.go` (mirrors `test/unit/wasm/scalars.test.js` and `complex.test.js`, `float64(1<<64)`, `float64(1e20)`)
  - Done when: scalar & constant conversion emitters pass
- [ ] Task 2.2: Port `emit_composites.go` (structs incl. blank fields & deep copy, arrays, slices, pointers, indexing)
  - Files: `internal/backend/wasm/emit_composites.go`
  - Test: `internal/backend/wasm/emit_composites_test.go` (mirrors `test/unit/wasm/{structs,arrays,slices,pointers}.test.js`)
  - Done when: blank fields evaluate-and-discard and hold zero values
- [ ] Task 2.3: Port `emit_interfaces.go` (calls, interfaces, type assertions, `any` boxing/equality)
  - Files: `internal/backend/wasm/emit_interfaces.go`
  - Test: `internal/backend/wasm/emit_interfaces_test.go` (mirrors `test/unit/wasm/{interfaces,iface-assert,strings_any}.test.js`)
  - Done when: `go test -race -count=5 ./internal/backend/wasm/...` passes
