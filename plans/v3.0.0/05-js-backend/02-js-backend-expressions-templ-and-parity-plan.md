# JS Backend: Expressions, .templ, Wiring & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-js-backend-core-and-statements-plan.md](01-js-backend-core-and-statements-plan.md). Split from the original JS backend plan; ports ~6,484 JS LOC across `src/backend/js/expressions.js` (6,002L), `src/backend/js/templ.js` (391L), `src/backend/js/stdlib/index.js` (91L, moved from `05-js-backend/01` so it can call `genExpr` directly), and the JS-chunk emission half of `src/link/stdlib.js` (943L total). First end-to-end runnable milestone! Prerequisite for [01-wasm-ir-encoder-wat-and-types-plan.md](../07-wasm-backend/01-wasm-ir-encoder-wat-and-types-plan.md) and [01-cli-commands-minifier-and-assets-plan.md](../06-cli-core/01-cli-commands-minifier-and-assets-plan.md). **Not executable until refined:** v2.3.0 is released (`383e69e2`); after `01-prep/03` lands, refine via `/bs-plan` to pin exact JS function/line checklists and split into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) before executing on `Qwen4 A3B`. *(Mixed-tier caveat: Tasks 10–12 `EmitJS` wiring and parity/fuzz gates should be tagged `Frontier` at refinement.)* **Model tier:** Qwen4 (once refined).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships in v3.0.0 ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Finish `internal/backend/js`, wire `EmitJS` into `internal/link/stdlib.go` and `internal/compiler`, expose JS compilation through `internal/daemon` (`compileFiles`/`compileDir`, matching `01-prep/05`), and prove full parity across every helper-routed JS-target unit test, differential fuzzer, `test/perf/growth.js`, and minified JS bundle-size comparison (the real `test/perf/bundle-size.js` JS cases and the 5 JS Playwright E2E specs run in `06-cli-core/01` Task 10 once the standalone Go `gofront build` binary exists).

**Done means:**
- `go test -race -count=5 ./internal/backend/js/...` passes and compiling every `example/` JS package 5 times gives byte-identical JS and source maps.
- `GOFRONT_COMPILER=both node test/unit/run.js language/ builtins/ stdlib/ types/ compiler/` passes across all helper-routed tests (including `test/unit/compiler/go-js-parity.test.js`; diffs allowed only via `test/unit/go-divergences.json`).
- `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js` reports zero new mismatches vs Go, `GOFRONT_COMPILER=go node test/perf/growth.js` passes, and Go-emitted JS (minified) stays within `test/perf/bundle-size.baseline.json` ceilings for JS cases in `go-js-parity.test.js`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | JS scalar/composite/call expressions (incl. owned-local `append` via `__apo`, null-prototype map literals, `_builtinPath`-keyed `shared`/`simd` calls from `src/backend/js/stdlib/index.js`, blank `_` fields, `__printv`, `wrapForJsOp`), generics/assertions/interop, `wasm` facade consumer calls, `.templ`/`gom.Signal` emission, `EmitJS` wiring in `internal/link/stdlib.go` (incl. `sweepDeadDeclarations` gated by `!linksWasm`, `extraFmtHooks`, `fmtKinds`/`_generated`) & `internal/compiler`, daemon `compileFiles`/`compileDir` RPC, JS parity/fuzz/`growth.js` gate | `internal/backend/js/{expressions,composites,calls,stdlib,generics_emit,interop,facade_calls,templ}.go`, `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/daemon/handlers.go`, `test/unit/compiler/{go-js-parity,plan-paths}.test.js`, `test/fuzz/gofront-run.js` | |
| **Excluded: deferred** | WASM backend & CLI commands; standalone `bundle-size.js` & 5 JS Playwright E2E specs (`simple`, `preact`, `gom`, `templ`, `webgl`) | Handled in `06-cli-core/01` Task 10 (5 JS E2E + JS `bundle-size.js` via `GOFRONT_GO_BIN`), `07-wasm-backend/*`, `08-release/01` | Avoids throwaway JS-daemon glue in `build-examples.js`/`bundle-size.js` before `gofront build` exists |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26; after `05-hardening`, `06-hardening-2`, and `07-runtime-speed-size` merged).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/js/expressions.js` (**6,002L**, +275L), `src/backend/js/templ.js` (391L), `src/backend/js/stdlib/index.js` (91L, `_builtinPath`-keyed `shared`/`simd` calls), JS-chunk emission in `src/link/stdlib.js` (**943L**, +70L) | `wc -l src/backend/js/{expressions,templ,stdlib/index}.js src/link/stdlib.js` |
| Examples (JS-only) & perf | `example/simple`, `example/preact`, `example/gom`, `example/templ`, `example/webgl`; `test/perf/growth.js` (336L, new in `07-runtime-speed-size`, routes through `helpers.js`). Note: `test/perf/bundle-size.js` and `test/e2e/global-setup.js` spawn `node src/index.js` directly (ignoring `GOFRONT_COMPILER`), so standalone E2E + `bundle-size.js` run in `06-cli-core/01` Task 10 via `GOFRONT_GO_BIN` | `ls example/`; read of `test/perf/{growth,bundle-size}.js`, `test/e2e/global-setup.js` |
| v2.3.0 additions (`05`–`07`) | `expressions.js`: owned-local `append` via `__apo` (no `__pushs`), map ops (`__mdel`/`__mlen`/`__mnew`/`__mlit`, null-proto `{ __proto__: null }`), `_printOperand` → `__printv`, `wrapForJsOp` strict-mode precedence, `_bodyWritesSliceElem`/`_callWritesSliceElem`/`_foreignCallWrites`, `_builtinPath` dispatch + `_genSimdLit`, blank `_` struct fields (`_fillPositionalStructElems`, `_genericStructNew`), live WASM facade vars (`_isWasmFacadeVar`/`_wasmFacadeVarExpr`). `stdlib.js`: `sweepRootNames` + `sweepDeadDeclarations` (gated by `!linksWasm`), `extraFmtHooks`, `fmtKinds`/`_generated`. Pin exact line ranges after `01-prep/03` lands | `git diff --stat ff333997..383e69e2 -- src/backend/js/expressions.js src/link/stdlib.js` |

---

## Approach

### 1. Architecture & Design Decisions
- All 64-bit integer ops emit `BigInt` (`n` suffix) with Go wrap; `float32` wraps through `Math.fround`; canonical numeric literals (`0o17`, `8.5`) avoid strict-mode JS `SyntaxError`.
- `facade_calls.go` emits live `__gfw_vars.<name>`, accessor refs for `&w.X`, and static `$Method` calls on named non-struct method owners.
- `templ.go` emits scoped CSS, inline whitespace, XSS-safe text escaping, and surgical `gom.Signal`/`Computed` updates with effect disposal.

### 2. Invariants & Safety Bounds
- Zero mutation of AST or `LowerResult`; deterministic byte-identical JS and source maps across `-count=5` (`01-prep/04` *Deterministic output*).
- `internal/backend/js` never imports `internal/backend/wasm`.
- Number/string/JSON text and iteration order follow `internal/jscompat` as in `05-js-backend/01` *Invariants* (`expressions.js` and `templ.js` hold most of the `String(`/`JSON.stringify` sites).

### 3. Edge Cases & Error Handling
- Stored variadic browser funcs (`var g func(...any) = console.log; g(xs...)`) route through `__hva`; `WeakMap`-tagged `.d.ts` objects format cleanly in `%T`/`%v`.
- Unhandled AST kinds panic with node name wrapped into `InternalCompilerError`.

---

## Implementation Tasks

> **Pre-refinement:** Split via `/bs-plan` into `≤100 JS LOC/task (≤150 Go prod LOC)` tasks (sequential `≤15`-task plans if >15 tasks) after `01-prep/03` lands before executing on `Qwen4 A3B`.

- [ ] Task 1: Port literals, idents, boxed vars, unary/binary/shift ops (`BigInt`, `float32`, `complex`, `wrapForJsOp` strict-mode precedence)
  - Files: `internal/backend/js/expressions.go`
  - Test: `internal/backend/js/expressions_test.go`
  - Done when: zero strict-mode octal `SyntaxError`s and exact scalar semantics
- [ ] Task 2: Port selectors, promoted fields, indexing, slicing & composite literals (null-prototype map literals `__mnew`/`__mlit`/`{ __proto__: null }`, `_genSimdLit`, blank `_` fields `_fillPositionalStructElems`)
  - Files: `internal/backend/js/composites.go`
  - Test: `internal/backend/js/composites_test.go` (blank `_` eval-and-discard, slice sharing, keyed named slices, `//go:embed`, null-proto maps)
  - Done when: matches `src/backend/js/expressions.js`
- [ ] Task 3: Port function/method/interface/builtin calls (`src/backend/js/stdlib/index.js` `_builtinPath`-keyed `shared`/`simd` calls), owned-local `append` via `__apo`, `__mdel`/`__mlen`, `__printv` (`_printOperand`), and `_bodyWritesSliceElem`/`_callWritesSliceElem`/`_foreignCallWrites`
  - Files: `internal/backend/js/calls.go`, `internal/backend/js/stdlib.go`
  - Test: `internal/backend/js/calls_test.go` (owned vs shared `append`, builtins, nil receivers, `_builtinPath` dispatch)
  - Done when: `go test ./internal/backend/js -run 'Expr|Comp|Calls'` passes
- [ ] Task 4: Port conversions, assertions, `any` boxing & runtime-dispatched generic ops (incl. `_genericStructNew(..., trailingBlanks)`)
  - Files: `internal/backend/js/generics_emit.go`
  - Test: `internal/backend/js/generics_emit_test.go` (`[N]T(s)`, `(*[N]T)(s)`, `T(src)`, generic builtins, nil-`any`)
  - Done when: matches JS generic runtime dispatch
- [ ] Task 5: Port `.d.ts` host calls, optional args, `__hva` spread, `WeakMap` tagging & `await`
  - Files: `internal/backend/js/interop.go`
  - Test: `internal/backend/js/interop_test.go`
  - Done when: emits cleanly for `example/preact` and `example/webgl`
- [ ] Task 6: Port JS consumer calls into `wasm` package facades (incl. `_isWasmFacadeVar`/`_wasmFacadeVarExpr`)
  - Files: `internal/backend/js/facade_calls.go`
  - Test: `internal/backend/js/facade_calls_test.go` (live `__gfw_vars.<name>`, `&w.X`, named non-struct method owners, compared against JS compiler output)
  - Done when: `go test -race ./internal/backend/js` passes
- [ ] Task 7: Port HTML elements, attrs, text escaping, `css`, children, `@component` & `@templ.Raw`
  - Files: `internal/backend/js/templ.go`
  - Test: `internal/backend/js/templ_test.go`
  - Done when: matches `src/backend/js/templ.js`
- [ ] Task 8: Port `TemplIf`/`TemplFor`/`TemplSwitch` + `gom.Signal`/`Computed` updates
  - Files: `internal/backend/js/templ.go`
  - Test: `internal/backend/js/templ_signals_test.go` (surgical updates, effect disposal)
  - Done when: matches `src/backend/js/templ.js`
- [ ] Task 9: Compile `example/templ` and `example/gom` through JS emitter
  - Files: `internal/backend/js/templ_integration_test.go`
  - Test: `go test ./internal/backend/js -run Templ`
  - Done when: both examples emit valid JS with zero errors
- [ ] Task 10: Wire `EmitJS` (incl. `SweepDeadDeclarations` gated by `!linksWasm`, `extraFmtHooks`, `fmtKinds`/`_generated` init wiring) into `internal/link/stdlib.go` / `internal/compiler` and `compileFiles`/`compileDir` in `internal/daemon` (note `test/unit/helpers.js` is already wired by `01-prep/05`; touch only if adapting a payload field)
  - Files: `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/daemon/handlers.go`, `test/unit/compiler/go-js-parity.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/compiler/go-js-parity.test.js` from `EXEMPT`)
  - Test: `node test/unit/run.js compiler/go-js-parity.test.js compiler/plan-paths.test.js`
  - Done when: `GOFRONT_COMPILER=go` compiles & executes JS programs and JS cases of `stdlib-go.test.js` pass
- [ ] Task 11: Expand `go-js-parity.test.js` (white-box JS-backend/dead-decls/natives scenarios + justified `test/unit/go-divergences.json` entries) and verify all helper-routed JS-target unit tests under `GOFRONT_COMPILER=both`
  - Files: `test/unit/compiler/go-js-parity.test.js`, `test/unit/go-divergences.json` (only if justified)
  - Test: `GOFRONT_COMPILER=both node test/unit/run.js language/ builtins/ stdlib/ types/ compiler/`
  - Done when: 100% pass rate across helper-routed suites (direct-`src/compiler.js` tests covered by Go `*_test.go` per `01-prep/05`)
- [ ] Task 12: Run JS differential fuzzer, `growth.js`, and minified JS bundle-size parity check (real `bundle-size.js` JS cases + 5 JS Playwright E2E specs run in `06-cli-core/01` Task 10 via `GOFRONT_GO_BIN`)
  - Files: `test/fuzz/gofront-run.js` (route `GOFRONT_COMPILER=go` through `test/unit/go-bridge.js`), `test/unit/compiler/go-js-parity.test.js` (minified JS byte-size comparison vs `test/perf/bundle-size.baseline.json`)
  - Test: `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js`, `GOFRONT_COMPILER=go node test/perf/growth.js`, `node test/unit/run.js compiler/go-js-parity.test.js`
  - Done when: zero fuzz mismatches, `growth.js` passes, and all JS bundle-size cases stay within baseline ceilings
