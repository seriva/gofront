# WASM Backend: Builtins, Maps, SIMD, Stdlib & Golden WAT in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-wasm-emitters-statements-and-expressions-plan.md](02-wasm-emitters-statements-and-expressions-plan.md). Split from the original WASM backend plan; ports ~6,500 JS LOC across `src/backend/wasm/{emit-builtins,emit-maps,emit-shared,natives,prune-funcs,index}.js`, `src/backend/wasm/stdlib/simd.js`, and `src/backend/wasm/stdlib/index.js`. Prerequisite for [04-wasm-linker-boundary-optimize-and-parity-plan.md](04-wasm-linker-boundary-optimize-and-parity-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Ports GoFront's WASM built-in emitters, WasmGC hash maps, `gofront/shared` linear memory, `gofront/simd` v128 ops, WASM natives/intrinsics, dead function pruning, and `CompileWasmModule` driver, verified against golden WAT output.  

---

## Goal

Complete single-module WASM compilation in `internal/backend/wasm` (`emit_builtins.go`, `emit_maps.go`, `emit_shared.go`, `internal/backend/wasm/stdlib/simd.go`, `natives.go`, `internal/backend/wasm/stdlib/stdlib.go`, `prune_funcs.go`, `compile.go`) and verify emitted WAT matches `test/unit/fixtures/wasm/golden.wat` (or records any user-signed-off improvement in `test/unit/go-divergences.json` until `08-release/03` updates the golden file).

**Done means:**
- `go test -race -count=5 ./internal/backend/wasm/...` passes.
- `CompileWasmModule` matches `test/unit/fixtures/wasm/golden.wat` (or signed-off `test/unit/go-divergences.json` entry).
- Pruned modules remain valid under `WebAssembly.validate`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Builtins, WasmGC maps (ignoring blank `_` fields), `gofront/shared` linear memory, `gofront/simd` v128, natives/intrinsics (incl. `testing_capture_*`), dead function pruning, `CompileWasmModule`, golden WAT gate | `internal/backend/wasm/{emit_builtins,emit_maps,emit_shared,natives,prune_funcs,compile}.go`, `internal/backend/wasm/stdlib/{simd,stdlib}.go` | |
| **Excluded: deferred** | Multi-package WASM linker (`internal/link/wasm.go`), JS↔WASM boundary facade, `glue.go`, `optimize.go`, full WASM parity/E2E gate | Handled in `07-wasm-backend/04` | Keeps single-module backend cleanly separated from hybrid boundary |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `emit-builtins.js` (2,266L), `index.js` (1,373L), `emit-maps.js` (1,193L), `natives.js` (560L), `emit-shared.js` (491L), `prune-funcs.js` (89L), `src/backend/wasm/stdlib/{index,simd}.js` | `wc -l src/backend/wasm/*.js` |
| Golden fixture | `test/unit/fixtures/wasm/golden.wat` | `find test/unit/fixtures/wasm` |
| v2.3.0 overlap | `emit-maps.js`, `emit-shared.js`, `prune-funcs.js`, `src/backend/wasm/stdlib/simd.js` are untouched; `emit-builtins.js`, `natives.js`, `index.js` see v2.3.0 edits; pin exact line ranges after v2.3.0 merges | Audit of `plans/v2.3.0/05–06` |

---

## Approach

### 1. Architecture & Design Decisions
- `emit_maps.go` ignores blank `_` struct fields in `emitKeyHash` and equality.
- `natives.go` includes `os_write`, `testing_capture_begin`, and `testing_capture_end` for `Example` tests.
- `prune_funcs.go` remaps all function/table/ref.func indices deterministically.

### 2. Invariants & Safety Bounds
- Type/function/global/export indices allocated from source-ordered or sorted slices (`01-prep/04` *Deterministic output*); golden WAT depends on it.
- Unhandled builtin/intrinsic names fail with `InternalCompilerError`.

### 3. Edge Cases & Error Handling
- Unhashable dynamic map keys trap with Go's wording.
- `gofront/shared` rejected in `both` packages by `02-frontend/07`'s `IMPORT_TARGET_RULES`.

---

## Implementation Tasks

### Phase 1: Builtins, maps, `gofront/shared` & `gofront/simd`
- [ ] Task 1.1: Port `emit_builtins.go`
  - Files: `internal/backend/wasm/emit_builtins.go`
  - Test: `internal/backend/wasm/emit_builtins_test.go` (`len`, `cap`, `make`, `new`, `append`, `copy`, `delete`, `clear`, `min`, `max`, `complex`, `print`, `println`, mirrors `test/unit/wasm/traps.test.js`)
  - Done when: all builtin emitters validate cleanly
- [ ] Task 1.2: Port `emit_maps.go` (WasmGC hash maps, key hashing & equality)
  - Files: `internal/backend/wasm/emit_maps.go`
  - Test: `internal/backend/wasm/emit_maps_test.go` (mirrors `test/unit/wasm/{maps,map-keys}.test.js`, blank fields ignored)
  - Done when: map operations & unhashable-key panics match JS/Go
- [ ] Task 1.3: Port `emit_shared.go` and `internal/backend/wasm/stdlib/simd.go`
  - Files: `internal/backend/wasm/emit_shared.go`, `internal/backend/wasm/stdlib/simd.go`
  - Test: `internal/backend/wasm/shared_simd_test.go` (mirrors `test/unit/wasm/{shared,simd}.test.js`)
  - Done when: shared linear memory & v128 ops validate cleanly

### Phase 2: Natives, function pruning, module driver & golden WAT
- [ ] Task 2.1: Port `natives.go` and `internal/backend/wasm/stdlib/stdlib.go`
  - Files: `internal/backend/wasm/natives.go`, `internal/backend/wasm/stdlib/stdlib.go`
  - Test: `internal/backend/wasm/natives_test.go` (mirrors `test/unit/wasm/stdlib.test.js` + `testing_capture_*`)
  - Done when: all WASM natives and intrinsics pass
- [ ] Task 2.2: Port `prune_funcs.go`
  - Files: `internal/backend/wasm/prune_funcs.go`
  - Test: `internal/backend/wasm/prune_funcs_test.go` (reachability-preserving index remapping)
  - Done when: pruned modules pass `WebAssembly.validate`
- [ ] Task 2.3: Port `CompileWasmModule` (`compile.go`) and verify golden WAT
  - Files: `internal/backend/wasm/compile.go`
  - Test: compares emitted WAT against `test/unit/fixtures/wasm/golden.wat`
  - Done when: matches identically, or signed-off improvement is recorded in `test/unit/go-divergences.json` until `08-release/03` updates the golden file
