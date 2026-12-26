# JS Backend: Shared Helpers, Runtime, Declarations & Statements in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md). Split from the original JS backend plan; ports ~10,989 JS LOC across `src/backend/shared/` (10 files, 597L, incl. `js-tokens.js` 372L), `src/backend/js/{names,runtime,type-info,natives,source-map,index,statements,dead-decls}.js`, `src/link/sourcemap.js` (97L), and `src/link/user-js.js` (232L). (`src/backend/js/stdlib/index.js`, 91L, moves to `05-js-backend/02` Task 3 so it can call `genExpr` directly.) Prerequisite for [02-js-backend-expressions-templ-and-parity-plan.md](02-js-backend-expressions-templ-and-parity-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) before executing on `Qwen4 A3B`. **Model tier:** Qwen4 (once refined).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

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
| **In scope: core** | All 10 shared backend helpers (incl. `js-tokens.js` 372L) + `wasm_marker.go` (`GoFrontSectionBytes`/`IsGoFrontWasm`), JS names, tree-shaken `HELPER_*` catalog, `vm.Script` syntax test, type-info, natives/intrinsics, `source_map.go`, `internal/link/sourcemap.go`, `codegen.go` + `internal/link/user_js.go`, `dead_decls.go` (`sweepDeadDeclarations`), `types_emit`, `funcs_emit`, `statements`/`loops`/`switches` | `internal/backend/shared/`, `internal/backend/js/`, `internal/link/{sourcemap,user_js}.go` | |
| **Excluded: deferred** | JS expressions, `src/backend/js/stdlib/index.js` (`_builtinPath`-keyed `shared`/`simd` calls), generics/interop/facade calls, `.templ`/`gom.Signal`, `EmitJS` wiring & full JS parity/E2E gate | Handled in `05-js-backend/02` | Splits JS backend into two balanced plans and avoids forward deps on `genExpr` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/shared/*.js` (**597L**, 10 files incl. `js-tokens.js` 372L), `src/backend/js/{names,runtime,type-info,natives,source-map,index,statements,dead-decls}.js` (`names.js` 10L, `runtime.js` 2,045L, `type-info.js` 1,138L, `natives.js` 479L, `source-map.js` 91L, `index.js` 2,440L, `statements.js` 3,431L, `dead-decls.js` 429L), `src/link/sourcemap.js` (97L), `src/link/user-js.js` (232L) → **10,989L** total | `wc -l` audit on `383e69e2` |
| v2.3.0 additions (`05`–`07`) | `dead-decls.js` (429L, exported via `src/backend/js/index.js:125`, called by `src/link/stdlib.js:629` on non-WASM bundles). `runtime.js`: `HELPER_PUSHS` removed and replaced by `HELPER_APO`; new `HELPER_MAPRT` (+ `MAPRT_CONSUMERS` before `nilMap`/`nm`), `HELPER_PRINTV`, `HELPER_BUILDER` (module-scoped `__gfbw*`, moved off `globalThis` in `55c44ec6`); null-prototype maps with symbol tags; cross-origin-safe `__ref` identity. `natives.js`: `strings.Builder` natives + `strconv` native int formatting (`Itoa`/`FormatInt`/`FormatUint`/`AppendInt`). `index.js`: `testing_capture_begin`/`end`, `fmt_host_*` symbol tags, `_ownFlagNames`/`_withOwnFlags`. `statements.js`: `_emitOwnClears`/`_emitOwnSets`, map writes/incdec/multi-assign via `__mset`/`__mhas`, map `range` via `__mkeys`/`__mrange`. Pin exact JS line ranges after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/backend/shared src/backend/js` |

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
- Note: `src/backend/js/runtime.js:1276` contains a JS regex lookbehind *inside an emitted JS helper string* — it stays JS and does not need RE2 conversion.

---

## Implementation Tasks

> **Pre-refinement:** Split via `/bs-plan` into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) after `01-prep/03` lands before executing on `Qwen4 A3B`.

- [ ] Task 1: Port the 9 original `src/backend/shared/` helpers (225L) plus `wasm_marker.go` (`GoFrontSectionBytes`, `IsGoFrontWasm` from `src/backend/wasm/encode.js:1328-1346`, avoiding a forward dep from `06-cli-core/01` to `07-wasm-backend/01`)
  - Files: `internal/backend/shared/helpers.go`, `internal/backend/shared/member_names.go`, `internal/backend/shared/u8enc_loop.go`, `internal/backend/shared/wasm_marker.go`
  - Test: `internal/backend/shared/shared_test.go`
  - Done when: `go test ./internal/backend/shared` passes and layer check enforces peer isolation
- [ ] Task 2: Port `src/backend/shared/js-tokens.js` (372L) → `internal/backend/shared/js_tokens.go`
  - Files: `internal/backend/shared/js_tokens.go`
  - Test: `internal/backend/shared/js_tokens_test.go` (mirrors `test/unit/compiler/shared-helpers.test.js`, preserving `0b`/`0o`/`_`, BigInt `n`, regex/template contexts)
  - Done when: `go test ./internal/backend/shared` passes
- [ ] Task 3: Port `names.go` and `runtime.go` helper catalog (`HELPER_APO` replacing removed `HELPER_PUSHS`, `HELPER_MAPRT` + `MAPRT_CONSUMERS` ordering before `nilMap`/`nm`, `HELPER_PRINTV`, module-scoped `HELPER_BUILDER`, null-prototype symbol tags, cross-origin-safe `__ref` identity)
  - Files: `internal/backend/js/names.go`, `internal/backend/js/runtime.go`
  - Test: `internal/backend/js/runtime_test.go` (dependency order, dedup, null-prototype maps, handle `__ref` identity)
  - Done when: every helper constant from `src/backend/js/runtime.js` is ported
- [ ] Task 4: Syntax-check every emitted `HELPER_*` snippet via Node `vm.Script`
  - Files: `internal/backend/js/runtime_syntax_test.go`
  - Test: spawns `node -e` parsing each helper (skipped only when `node` absent)
  - Done when: 100% of snippets parse cleanly in strict-mode ESM
- [ ] Task 5: Port `type_info.go` (dynamic type keys, map key descriptors, boxing metadata)
  - Files: `internal/backend/js/type_info.go`
  - Test: `internal/backend/js/type_info_test.go` (mirrors `test/unit/types/dynamic-types.test.js`)
  - Done when: type keys match `src/backend/js/type-info.js`
- [ ] Task 6: Port `natives.go` and `intrinsics.go` (incl. `strings.Builder` natives, `strconv` native int formatting `Itoa`/`FormatInt`/`FormatUint`/`AppendInt`, `testing_capture_begin`/`testing_capture_end`, `fmt_host_type`/`fmt_host_value` symbol tags)
  - Files: `internal/backend/js/natives.go`, `internal/backend/js/intrinsics.go`
  - Test: `internal/backend/js/natives_test.go` (incl. `os_write`, `testing_capture_*`, float-bit helpers, `crypto_rand_u32`, `strings.Builder`, `strconv` int formatting)
  - Done when: every registered native & intrinsic matches `stdlib/`
- [ ] Task 7: Port `internal/backend/js/source_map.go` and `internal/link/sourcemap.go`
  - Files: `internal/backend/js/source_map.go`, `internal/link/sourcemap.go`
  - Test: `internal/backend/js/source_map_test.go`, `internal/link/sourcemap_test.go`
  - Done when: VLQ round-trip and chunk merging match JS deterministically
- [ ] Task 8: Port `codegen.go` and `internal/link/user_js.go` (incl. `_ownFlagNames`/`_withOwnFlags`)
  - Files: `internal/backend/js/codegen.go`, `internal/link/user_js.go`
  - Test: `internal/backend/js/codegen_test.go` (DCE pruning, init ordering, collision-renamed exports)
  - Done when: minimal packages emit clean ESM with only used helpers
- [ ] Task 9: Port `dead_decls.go` (`sweepDeadDeclarations` from `src/backend/js/dead-decls.js`, 429L)
  - Files: `internal/backend/js/dead_decls.go`
  - Test: `internal/backend/js/dead_decls_test.go` (mirrors `test/unit/compiler/dead-decls.test.js`, incl. helper-drop and source-map `genLine` shifting)
  - Done when: `go test ./internal/backend/js -run DeadDecls` passes
- [ ] Task 10: Port `types_emit.go` (classes, constructors, clone, zero values, embedded stubs)
  - Files: `internal/backend/js/types_emit.go`
  - Test: `internal/backend/js/types_emit_test.go` (fresh zeros, `Map$$main`, promoted methods, field shadowing method)
  - Done when: mirrors `src/backend/js/index.js` type emission
- [ ] Task 11: Port `funcs_emit.go` (headers, variadics, named returns, `async func`)
  - Files: `internal/backend/js/funcs_emit.go`
  - Test: `internal/backend/js/funcs_emit_test.go` (boxed params, named returns, blank `_` funcs omitted)
  - Done when: `go test ./internal/backend/js` passes declaration tests
- [ ] Task 12: Port block-shadowing `var`/`const`, ownership flag clears/sets (`_emitOwnClears`/`_emitOwnSets`), unified value stores, map writes/incdec/multi-assign via `__mset`/`__mhas`, `op=`, `++`/`--` & comma-ok
  - Files: `internal/backend/js/statements.go`
  - Test: `internal/backend/js/statements_test.go` (TDZ safety, `p, *p = &b, x`, comma-ok into `*p`, complex `op=`, ownership clears/sets, map `__mset`)
  - Done when: mirrors `src/backend/js/statements.js`
- [ ] Task 13: Port `if`, `for`, `range` (slice/array/string/map via `__mkeys`/`__mrange`, int/iter) & labeled `break`/`continue`
  - Files: `internal/backend/js/loops.go`
  - Test: `internal/backend/js/loops_test.go` (range-over-func, array copy, map delete/update during range, labels)
  - Done when: all loop/range forms emit valid JS
- [ ] Task 14: Port expression/`type` `switch`, `defer`/`recover` & `return`
  - Files: `internal/backend/js/switches.go`
  - Test: `internal/backend/js/switches_test.go` (type-switch init, `fallthrough`, deferred named returns, `recover()`)
  - Done when: `go test -race -count=5 ./internal/backend/js` passes
