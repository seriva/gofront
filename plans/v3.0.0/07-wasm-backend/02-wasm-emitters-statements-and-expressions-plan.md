# WASM Backend: Statement & Expression Emitters in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-wasm-ir-encoder-wat-and-types-plan.md](01-wasm-ir-encoder-wat-and-types-plan.md). Split from the original WASM backend plan; ports ~10,481 JS LOC across `src/backend/wasm/{emit,emit-stmts,emit-exprs}.js`. Prerequisite for [03-wasm-builtins-maps-simd-and-stdlib-plan.md](03-wasm-builtins-maps-simd-and-stdlib-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/09` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤150 Go prod LOC` tasks (sequential `≤15`-task plans if >15 tasks). **Model tier:** Frontier (low-level WasmGC stack-machine bytecode, `try_table`/`exnref` defer/recover, unboxed `DEFER_CELL_NAME` env capture, and balanced control stack).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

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

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/wasm/emit-stmts.js` (**4,813L**, +17L), `src/backend/wasm/emit-exprs.js` (**3,527L**, +62L), `src/backend/wasm/emit.js` (**2,141L**, +95L) → **10,481L** total | `wc -l src/backend/wasm/emit*.js` on `383e69e2` |
| v2.3.0 additions (`05`–`06`) | `emit.js`: `deferCellLocalIndex`/`_yieldDeferCellLocal`/`_frameOwner`/`_ownsYieldDefer` + unboxed `DEFER_CELL_NAME` env capture. `emit-stmts.js`: named-vs-unnamed struct `switch` case comparison via `_emitStructEqOperand` (`:4284-4303`). `emit-exprs.js`: `_emitStructEqOperand` for `==`/`!=`, binding-based `simd` composite literal check, canonical numeric literals, folded float/complex conversions, blank `_` fields zero-stored (NOT skipped in `_emitStructEq`!). Pin exact JS function ranges after `01-prep/09` lands | `git diff --stat ff333997..383e69e2 -- src/backend/wasm/emit*.js` |

---

## Approach

### 1. Architecture & Design Decisions
- **Range-over-func `defer`:** Reads `LowerResult.DeferOwners`; both the owning frame (`_ownsYieldDefer`, allocating/draining `deferCellLocalIndex` in `emit.go`) and yield closures (`_deferOwner`, capturing unboxed `DEFER_CELL_NAME` in `emit.go`) push `defer` onto the enclosing function's shared defer cell, preserving `yield` return values, `break`/`return x`, and named results.
- **Folded float/complex conversions:** `emitTypeConversion` emits `f64.const`/`f32.const` from `checker.Info` folded values (matching `_emitFoldedIntConversion`).
- **Blank `_` struct fields:** Evaluate composite-literal elements for side effects, discard, and store zero values by construction (matching `src/backend/wasm/emit-exprs.js:688-707,2521-2583`, where `_emitStructEq` compares every `structInfo.fields[i]` in order — do **NOT** skip blank fields or WASM bytecode/WAT parity will diverge).

### 2. Invariants & Safety Bounds
- All control-stack entries remain balanced; invalid sequences caught at encode time.
- Deterministic local/field/branch order (`01-prep/10` *Deterministic output*); use `jscompat.OrderedMap`/`OrderedSet`, `jscompat.Stringify` (`emit-exprs.js` 2, `emit.js` 1), and `slices.SortStableFunc` + `jscompat.CompareUTF16` (`emit-exprs.js` 3, `emit.js` 1).

### 3. Edge Cases & Error Handling
- Uncaught panics format Go values identically (`panic(nil)` → `*runtime.PanicNilError`, `bool`, unsigned, floats, complex, defined types, `error`, `Stringer`).
- Deep struct stores through pointers copy fields value-wise in evaluation order.

---

## Implementation Tasks

- [ ] Task 1: Port `emit.go` (locals, control stack, closures, `try_table` defer/recover, `deferCellLocalIndex`/`_yieldDeferCellLocal`/`_frameOwner`/`_ownsYieldDefer` + unboxed `DEFER_CELL_NAME` env capture, panic formatting)
  - Files: `internal/backend/wasm/emit.go`
  - Test: `internal/backend/wasm/emit_test.go` (mirrors `test/unit/wasm/closures.test.js` and `defer_recover.test.js`)
  - Done when: control-stack & defer/recover sequences validate cleanly
- [ ] Task 2: Port `emit_stmts.go` (assignments, value stores, `if`, `for`, `switch`/`type-switch` incl. named-vs-unnamed struct `switch` case comparison via `_emitStructEqOperand`)
  - Files: `internal/backend/wasm/emit_stmts.go`
  - Test: `internal/backend/wasm/emit_stmts_test.go` (deep struct stores, multi-assign order, type-switch init, `fallthrough`)
  - Done when: non-range statement emitters pass
- [ ] Task 3: Port `emit_ranges.go` (`range` over slice/array/string/map/int/shared/iter)
  - Files: `internal/backend/wasm/emit_ranges.go`
  - Test: `internal/backend/wasm/emit_ranges_test.go` (mirrors `test/unit/wasm/range_func.test.js`, enclosing `_deferOwner`, `break`/`return x`, named results)
  - Done when: `go test ./internal/backend/wasm -run 'Emit|Stmt|Range'` passes
- [ ] Task 4: Port `emit_exprs.go` (folded float/complex const conversions, scalar/complex arithmetic, shifts)
  - Files: `internal/backend/wasm/emit_exprs.go`
  - Test: `internal/backend/wasm/emit_scalars_test.go` (mirrors `test/unit/wasm/scalars.test.js` and `complex.test.js`, `float64(1<<64)`, `float64(1e20)`)
  - Done when: scalar & constant conversion emitters pass
- [ ] Task 5: Port `emit_composites.go` (structs incl. blank fields zero-stored & deep copy, named-vs-unnamed struct `==`/`!=` via `_emitStructEqOperand`, binding-based `simd` literal check, canonical numeric literals, arrays, slices, pointers, indexing)
  - Files: `internal/backend/wasm/emit_composites.go`
  - Test: `internal/backend/wasm/emit_composites_test.go` (mirrors `test/unit/wasm/{structs,arrays,slices,pointers}.test.js`)
  - Done when: blank fields evaluate-and-discard and hold zero values
- [ ] Task 6: Port `emit_interfaces.go` (calls, interfaces, type assertions, `any` boxing/equality)
  - Files: `internal/backend/wasm/emit_interfaces.go`
  - Test: `internal/backend/wasm/emit_interfaces_test.go` (mirrors `test/unit/wasm/{interfaces,iface-assert,strings_any}.test.js`)
  - Done when: `go test -race -count=5 ./internal/backend/wasm/...` passes
