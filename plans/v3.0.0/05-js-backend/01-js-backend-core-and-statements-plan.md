# JS Backend: Shared Helpers, Runtime, Declarations & Statements in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md). Split from the original JS backend plan; ports ~9,400 JS LOC across `src/backend/shared/` (9 files, 225L), `src/backend/js/{names,runtime,type-info,natives,source-map,index,statements}.js`, `src/backend/js/stdlib/index.js`, `src/link/sourcemap.js` (97L), and `src/link/user-js.js` (232L). Prerequisite for [02-js-backend-expressions-templ-and-parity-plan.md](02-js-backend-expressions-templ-and-parity-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Ports GoFront's shared backend helpers, JS tree-shaken runtime helpers, dynamic type descriptors, natives/intrinsics, source-map builder/merger, declaration emitters, and statement emitters into Go.  

---

## Goal

Build `internal/backend/shared` (peer-isolated leaf), `internal/link/sourcemap.go`, `internal/link/user_js.go`, and the runtime/declaration/statement half of `internal/backend/js` — syntax-validating every emitted `HELPER_*` snippet via Node `vm.Script` so `05-js-backend/02` can drop in expressions and `.templ` to reach full JS execution.

**Done means:**
- `go test -race -count=5 ./internal/backend/shared/... ./internal/backend/js/... ./internal/link/...` passes.
- 100% of emitted `HELPER_*` snippets parse cleanly in strict-mode ESM via Node `vm.Script`.
- `node scripts/check-go-layers.js` confirms `internal/backend/shared` imports neither `js` nor `wasm`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | All 9 shared backend helpers (+ v2.3.0 JS tokenizer), JS names, tree-shaken `HELPER_*` catalog, `vm.Script` syntax test, type-info, natives/intrinsics, `source_map.go`, `internal/link/sourcemap.go`, `codegen.go` + `internal/link/user_js.go`, `types_emit`, `funcs_emit`, `statements`/`loops`/`switches` | `internal/backend/shared/`, `internal/backend/js/`, `internal/link/{sourcemap,user_js}.go` | |
| **Excluded: deferred** | JS expressions, generics/interop/facade calls, `.templ`/`gom.Signal`, `EmitJS` wiring & full JS parity/E2E gate | Handled in `05-js-backend/02` | Splits JS backend into two balanced plans |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/shared/*.js` (225L, 9 files), `src/backend/js/{names,runtime,type-info,natives,source-map,index,statements}.js`, `src/backend/js/stdlib/index.js`, `src/link/sourcemap.js` (97L), `src/link/user-js.js` (232L) | `wc -l` audit |
| v2.3.0 overlap | v2.3.0 modifies `runtime.js` (null-prototype maps, handle `__ref` identity), `statements.js`, `index.js`, `natives.js`, and adds a shared JS token helper; pin exact JS line ranges after v2.3.0 merges | Audit of `plans/v2.3.0/05–07` |

---

## Approach

### 1. Architecture & Design Decisions
- **Pure read-only emitter:** Reads immutable `ast.Program`, `*checker.Info`, and `*lower.LowerResult`, writing to `strings.Builder` + VLQ `SourceMapBuilder`.
- **Tree-shaken runtime helpers (`runtime.go`):** Emitted in fixed dependency order ahead of all packages; `usedHelpers` is a lookup set, never iterated for output.
- **Unified value-store primitive (`statements.go`):** One helper handles assignments, multi-assign order, comma-ok, `op=`, `++`/`--`, range-over-func `=`, `for` init/post, and generic `*T`.

### 2. Invariants & Safety Bounds
- `internal/backend/js` and `internal/backend/shared` sit at Layer 3; `js` never imports `wasm`; `shared` imports neither.
- Fixed catalog order guarantees deterministic output across `-count=5` (`01-prep/04` *Deterministic output*).
- Every `HELPER_*` string parses cleanly in Node `vm.Script`.
- Emitted number literals, string literals, and JSON go through `internal/jscompat` (`FormatNumber`, `Stringify`), never `strconv`/`encoding/json`; JS `Map`/`Set` iteration that reaches output uses `jscompat.OrderedMap`/`OrderedSet`; sorts use `slices.SortStableFunc` + `jscompat.CompareUTF16` (`01-prep/04` *JS semantics the Go port must reproduce*).

### 3. Edge Cases & Error Handling
- Block-shadowed `var`/`const` avoid JS TDZ errors; cross-origin safe `any == nil` and `__ifeq` preserve `Array.isArray` and null-prototype guards.
- Note: `src/backend/js/runtime.js:1177` contains a JS regex lookbehind *inside an emitted JS helper string* — it stays JS and does not need RE2 conversion.

---

## Implementation Tasks

### Phase 1: `internal/backend/shared` & JS names/runtime registry
- [ ] Task 1.1: Port all 9 `src/backend/shared/` helpers (plus v2.3.0 JS token helper)
  - Files: `internal/backend/shared/helpers.go`, `internal/backend/shared/member_names.go`, `internal/backend/shared/u8enc_loop.go`
  - Test: `internal/backend/shared/shared_test.go`
  - Done when: `go test ./internal/backend/shared` passes and layer check enforces peer isolation
- [ ] Task 1.2: Port `names.go` and `runtime.go` helper catalog
  - Files: `internal/backend/js/names.go`, `internal/backend/js/runtime.go`
  - Test: `internal/backend/js/runtime_test.go` (dependency order, dedup, null-prototype maps, handle `__ref` identity)
  - Done when: every helper constant from `src/backend/js/runtime.js` is ported
- [ ] Task 1.3: Syntax-check every emitted `HELPER_*` snippet via Node `vm.Script`
  - Files: `internal/backend/js/runtime_syntax_test.go`
  - Test: spawns `node -e` parsing each helper (skipped only when `node` absent)
  - Done when: 100% of snippets parse cleanly in strict-mode ESM

### Phase 2: JS type-info, natives & source maps
- [ ] Task 2.1: Port `type_info.go` (dynamic type keys, map key descriptors, boxing metadata)
  - Files: `internal/backend/js/type_info.go`
  - Test: `internal/backend/js/type_info_test.go` (mirrors `test/unit/types/dynamic-types.test.js`)
  - Done when: type keys match `src/backend/js/type-info.js`
- [ ] Task 2.2: Port `natives.go` and `intrinsics.go`
  - Files: `internal/backend/js/natives.go`, `internal/backend/js/intrinsics.go`
  - Test: `internal/backend/js/natives_test.go` (incl. `os_write`, `testing_capture_*`, float-bit helpers, `crypto_rand_u32`)
  - Done when: every registered native & intrinsic matches `stdlib/`
- [ ] Task 2.3: Port `internal/backend/js/source_map.go` and `internal/link/sourcemap.go`
  - Files: `internal/backend/js/source_map.go`, `internal/link/sourcemap.go`
  - Test: `internal/backend/js/source_map_test.go`, `internal/link/sourcemap_test.go`
  - Done when: VLQ round-trip and chunk merging match JS deterministically

### Phase 3: JS declarations & top-level codegen
- [ ] Task 3.1: Port `codegen.go` and `internal/link/user_js.go`
  - Files: `internal/backend/js/codegen.go`, `internal/link/user_js.go`
  - Test: `internal/backend/js/codegen_test.go` (DCE pruning, init ordering, collision-renamed exports)
  - Done when: minimal packages emit clean ESM with only used helpers
- [ ] Task 3.2: Port `types_emit.go` (classes, constructors, clone, zero values, embedded stubs)
  - Files: `internal/backend/js/types_emit.go`
  - Test: `internal/backend/js/types_emit_test.go` (fresh zeros, `Map$$main`, promoted methods, field shadowing method)
  - Done when: mirrors `src/backend/js/index.js` type emission
- [ ] Task 3.3: Port `funcs_emit.go` (headers, variadics, named returns, `async func`)
  - Files: `internal/backend/js/funcs_emit.go`
  - Test: `internal/backend/js/funcs_emit_test.go` (boxed params, named returns, blank `_` funcs omitted)
  - Done when: `go test ./internal/backend/js` passes declaration tests

### Phase 4: JS statements (`statements.go`, `loops.go`, `switches.go`)
- [ ] Task 4.1: Port block-shadowing `var`/`const`, unified value stores, `op=`, `++`/`--` & comma-ok
  - Files: `internal/backend/js/statements.go`
  - Test: `internal/backend/js/statements_test.go` (TDZ safety, `p, *p = &b, x`, comma-ok into `*p`, complex `op=`)
  - Done when: mirrors `src/backend/js/statements.js`
- [ ] Task 4.2: Port `if`, `for`, `range` (slice/array/string/map/int/iter) & labeled `break`/`continue`
  - Files: `internal/backend/js/loops.go`
  - Test: `internal/backend/js/loops_test.go` (range-over-func, array copy, map delete/update during range, labels)
  - Done when: all loop/range forms emit valid JS
- [ ] Task 4.3: Port expression/`type` `switch`, `defer`/`recover` & `return`
  - Files: `internal/backend/js/switches.go`
  - Test: `internal/backend/js/switches_test.go` (type-switch init, `fallthrough`, deferred named returns, `recover()`)
  - Done when: `go test -race -count=5 ./internal/backend/js` passes
