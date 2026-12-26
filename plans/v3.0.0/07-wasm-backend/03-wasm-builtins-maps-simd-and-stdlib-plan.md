# WASM Backend: Builtins, Maps, SIMD, Stdlib & Golden WAT in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-wasm-emitters-statements-and-expressions-plan.md](02-wasm-emitters-statements-and-expressions-plan.md). Split from the original WASM backend plan; ports ~6,813 JS LOC across `src/backend/wasm/{emit-builtins,emit-maps,emit-shared,natives,prune-funcs,index}.js`, `src/backend/wasm/stdlib/simd.js` (497L), and `src/backend/wasm/stdlib/index.js` (6L). Prerequisite for [04-wasm-linker-boundary-optimize-and-parity-plan.md](04-wasm-linker-boundary-optimize-and-parity-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤150 Go prod LOC` tasks (sequential `≤15`-task plans if >15 tasks). **Model tier:** Frontier (WasmGC hash-map probing/rehashing, `prune_funcs` full-module index remapping, `CompileWasmModule`, and golden WAT debugging).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Complete single-module WASM compilation in `internal/backend/wasm` (`emit_builtins.go`, `emit_maps.go`, `emit_shared.go`, `emit_simd.go`, `natives.go`, `prune_funcs.go`, `compile.go`) and verify emitted WAT matches `test/unit/fixtures/wasm/golden.wat` (or records any user-signed-off improvement in `test/unit/go-divergences.json` until `08-release/03` updates the golden file).

**Done means:**
- `go test -race -count=5 ./internal/backend/wasm/...` passes.
- `CompileWasmModule` matches `test/unit/fixtures/wasm/golden.wat` (or signed-off `test/unit/go-divergences.json` entry).
- Pruned modules remain valid under `WebAssembly.validate`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Builtins, WasmGC maps (comparing all `structInfo.fields` identically to `emit-maps.js`; blank fields equal by construction), `gofront/shared` linear memory, `gofront/simd` v128, natives/intrinsics (incl. `testing_capture_*`, `fmt_ptr_id`), dead function pruning, `CompileWasmModule` (with `options.Boundary` stub hook until `07-wasm-backend/04`), golden WAT gate | `internal/backend/wasm/{emit_builtins,emit_maps,emit_shared,emit_simd,natives,prune_funcs,compile}.go` | |
| **Excluded: deferred** | Multi-package WASM linker (`internal/link/wasm.go`), JS↔WASM boundary facade, `glue.go`, `optimize.go`, full WASM parity/E2E gate | Handled in `07-wasm-backend/04` | Keeps single-module backend cleanly separated from hybrid boundary |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `emit-builtins.js` (**2,511L**, +245L), `index.js` (**1,448L**, +75L), `emit-maps.js` (1,193L), `natives.js` (**578L**, +18L), `emit-shared.js` (491L), `prune-funcs.js` (89L), `src/backend/wasm/stdlib/simd.js` (**497L**), `src/backend/wasm/stdlib/index.js` (**6L**) → **6,813L** total | `wc -l src/backend/wasm/*.js src/backend/wasm/stdlib/*.js` |
| Golden fixture | `test/unit/fixtures/wasm/golden.wat` (`test/unit/wasm/golden.test.js:41-81` extracts the 4 exported functions `Vec_Dot`/`Add`/`Sum`/`Main`, normalizes `$fN`/`$tN`/`call N`, enforces `<= 3 KB` minimal / `<= 6 KB` golden budgets, and tests conditional `fmt_box_u64`) | Read of `test/unit/wasm/golden.test.js:41-81` |
| v2.3.0 additions (`05`–`06`) | `emit-maps.js`, `emit-shared.js`, `prune-funcs.js`, `src/backend/wasm/stdlib/simd.js` are untouched (`emit-maps.js` has 0 `blank` refs — compares all `structInfo.fields`). `emit-builtins.js`: `print`/`println` non-basic shapes (`printOperandForm`, `_emitRefPrintArg`/`_emitSlicePrintArg`/`_emitComplexPrintArg`/`_emitPrintTextLog`, `__print_iface`), binding-based `simd`/`shared` call dispatch, folded float/complex named-type conversions, bare type-name resolution. `index.js`: value trampolines for `main`/`_x`/intrinsics (`INTERNAL_FUNC_FLAGS` + `_isPushPanic`), skipping `d.name === "_"` funcs/methods in `collectFuncDecls`, `_deferOwner` propagation in `liftClosures`, `usesPrintIface`/`panicsCrossTyped`/`panicsCrossError`. `natives.js`: `testing_capture_begin`/`end`, `fmt_ptr_id`. Pin exact line ranges after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/backend/wasm/` |

---

## Approach

### 1. Architecture & Design Decisions
- `emit_maps.go` hashes and compares every `structInfo.fields[i]` identically to `src/backend/wasm/emit-maps.js:278-300,402-425` (blank `_` fields hold zero values by construction from `emit_composites.go` — do **NOT** skip them in `emitKeyHash`/`emitKeyEq` or WASM parity will diverge).
- `natives.go` includes `os_write`, `testing_capture_begin`, `testing_capture_end`, and `fmt_ptr_id` for `Example` tests and `%p`.
- `prune_funcs.go` remaps all function/table/ref.func indices deterministically.
- `compile.go` accepts `options.Boundary` with nil/stub hooks returning a clear `"boundary not wired until 07-wasm-backend/04"` error when `Boundary: true` (allowing `Boundary: false` end-to-end compilation in this plan before `boundary.go` lands).

### 2. Invariants & Safety Bounds
- Type/function/global/export indices allocated from source-ordered or sorted slices (using `jscompat.OrderedMap`/`OrderedSet` where JS iterates `Map`/`Set` insertion order; `01-prep/04` *Deterministic output*); golden WAT depends on it.
- Unhandled builtin/intrinsic names fail with `InternalCompilerError`.

### 3. Edge Cases & Error Handling
- Unhashable dynamic map keys trap with Go's wording.
- `gofront/shared` rejected in `both` packages by `02-frontend/07b`'s `IMPORT_TARGET_RULES`.

---

## Implementation Tasks

- [ ] Task 1: Port `emit_builtins.go` (incl. `print`/`println` non-basic shapes + `__print_iface`, binding-based `simd`/`shared` dispatch, folded float/complex named-type conversions, dynamic type-name resolution)
  - Files: `internal/backend/wasm/emit_builtins.go`
  - Test: `internal/backend/wasm/emit_builtins_test.go` (`len`, `cap`, `make`, `new`, `append`, `copy`, `delete`, `clear`, `min`, `max`, `complex`, `print`, `println`, mirrors `test/unit/wasm/traps.test.js`)
  - Done when: all builtin emitters validate cleanly
- [ ] Task 2: Port `emit_maps.go` (WasmGC hash maps, key hashing & equality over all `structInfo.fields`)
  - Files: `internal/backend/wasm/emit_maps.go`
  - Test: `internal/backend/wasm/emit_maps_test.go` (mirrors `test/unit/wasm/{maps,map-keys}.test.js`, blank fields equal by construction)
  - Done when: map operations & unhashable-key panics match JS/Go
- [ ] Task 3: Port `emit_shared.go` and `emit_simd.go` (same package as `internal/backend/wasm`, avoiding a `wasm ↔ wasm/stdlib` import cycle; drop the 6-line `src/backend/wasm/stdlib/index.js` wrapper)
  - Files: `internal/backend/wasm/emit_shared.go`, `internal/backend/wasm/emit_simd.go`
  - Test: `internal/backend/wasm/shared_simd_test.go` (mirrors `test/unit/wasm/{shared,simd}.test.js`)
  - Done when: shared linear memory & v128 ops validate cleanly
- [ ] Task 4: Port `natives.go`
  - Files: `internal/backend/wasm/natives.go`
  - Test: `internal/backend/wasm/natives_test.go` (mirrors `test/unit/wasm/stdlib.test.js` + `testing_capture_*`)
  - Done when: all WASM natives and intrinsics pass
- [ ] Task 5: Port `prune_funcs.go`
  - Files: `internal/backend/wasm/prune_funcs.go`
  - Test: `internal/backend/wasm/prune_funcs_test.go` (reachability-preserving index remapping)
  - Done when: pruned modules pass `WebAssembly.validate`
- [ ] Task 6: Port `CompileWasmModule` (`compile.go`: value trampolines for `main`/`_x`/intrinsics, skipping `d.name === "_"` funcs/methods in `collectFuncDecls`, `_deferOwner` propagation in `liftClosures`, `usesPrintIface`/`panicsCrossTyped`/`panicsCrossError`, `options.Boundary` stub hook) and verify golden WAT
  - Files: `internal/backend/wasm/compile.go`
  - Test: mirrors `test/unit/wasm/golden.test.js` (extracts 4 exported funcs `Vec_Dot`/`Add`/`Sum`/`Main`, normalizes `$fN`/`$tN`/`call N`, checks `<= 3 KB`/`<= 6 KB` size budgets and conditional `fmt_box_u64`) against `test/unit/fixtures/wasm/golden.wat`
  - Done when: matches identically, or signed-off improvement is recorded in `test/unit/go-divergences.json` until `08-release/03` updates the golden file
