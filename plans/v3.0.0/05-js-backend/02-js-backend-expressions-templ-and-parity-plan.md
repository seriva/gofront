# JS Backend: Expressions, .templ, Wiring & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-js-backend-core-and-statements-plan.md](01-js-backend-core-and-statements-plan.md). Split from the original JS backend plan; ports ~6,120 JS LOC across `src/backend/js/expressions.js` (5,727L), `src/backend/js/templ.js` (391L), and the JS-chunk emission half of `src/link/stdlib.js`. First end-to-end runnable milestone! Prerequisite for [01-wasm-ir-encoder-wat-and-types-plan.md](../07-wasm-backend/01-wasm-ir-encoder-wat-and-types-plan.md) and [01-cli-commands-minifier-and-assets-plan.md](../06-cli-core/01-cli-commands-minifier-and-assets-plan.md). **Refine exact JS function/line checklists just-in-time after v2.3.0 merges.** **Model tier:** Qwen4 (once refined).  
**Release note:** Completes GoFront's Go-based JavaScript backend — expressions, composites, owned-local `append`, generics, `.d.ts` interop, `wasm` facade consumer calls, `.templ`/`gom.Signal` DOM updates — and passes full JS-target parity, fuzz, bundle-size, and Playwright E2E gates.  

---

## Goal

Finish `internal/backend/js`, wire `EmitJS` into `internal/link/stdlib.go` and `internal/compiler`, expose JS compilation through `internal/daemon` and `test/unit/helpers.js`, and prove full parity across every JS-target unit test, differential fuzzer, bundle-size ceiling, and all 5 JS-only Playwright examples (`simple`, `preact`, `gom`, `templ`, `webgl`).

**Done means:**
- `go test -race -count=5 ./internal/backend/js/...` passes and compiling every `example/` JS package 5 times gives byte-identical JS and source maps.
- `GOFRONT_COMPILER=both node test/unit/run.js language/ builtins/ stdlib/ types/ compiler/` passes (including `test/unit/compiler/go-js-parity.test.js`; diffs allowed only via `test/unit/go-divergences.json`).
- `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js` reports zero new mismatches vs Go, and `test/perf/bundle-size.js` stays within ceilings.
- Playwright E2E specs `simple.spec.js`, `preact.spec.js`, `gom.spec.js`, `templ.spec.js`, and `webgl.spec.js` pass when built by Go.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | JS scalar/composite/call expressions (incl. owned-local `append` & blank `_` fields), generics/assertions/interop, `wasm` facade consumer calls, `.templ`/`gom.Signal` emission, `EmitJS` wiring in `internal/link/stdlib.go` & `internal/compiler`, daemon JS compile RPC, full JS parity/fuzz/E2E gate | `internal/backend/js/{expressions,composites,calls,generics_emit,interop,facade_calls,templ}.go`, `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/daemon/handlers.go`, `test/unit/helpers.js`, `test/unit/compiler/go-js-parity.test.js` | |
| **Excluded: deferred** | WASM backend & CLI commands | Handled in Stages `06-cli-core`–`08-release/01` | Hybrid runtime test awaits `07-wasm-backend/04` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Files covered | `src/backend/js/expressions.js` (5,727L), `src/backend/js/templ.js` (391L), JS-chunk emission in `src/link/stdlib.js` | `wc -l src/backend/js/{expressions,templ}.js` |
| Examples (JS-only) | `example/simple`, `example/preact`, `example/gom`, `example/templ`, `example/webgl` | `ls example/` |
| v2.3.0 overlap | v2.3.0 heavily modifies `expressions.js` (in-place owned `append`, blank `_` fields, facade getter/setter calls); `templ.js` is untouched; pin exact line ranges after v2.3.0 merges | Audit of `plans/v2.3.0/05–07` |

---

## Approach

### 1. Architecture & Design Decisions
- All 64-bit integer ops emit `BigInt` (`n` suffix) with Go wrap; `float32` wraps through `Math.fround`; canonical numeric literals (`0o17`, `8.5`) avoid strict-mode JS `SyntaxError`.
- `facade_calls.go` emits live `__get_X()`/`__set_X(v)`, accessor refs for `&w.X`, and static `$Method` calls on named non-struct method owners.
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

### Phase 1: Expressions — scalars, composites & calls
- [ ] Task 1.1: Port literals, idents, boxed vars, unary/binary/shift ops (`BigInt`, `float32`, `complex`)
  - Files: `internal/backend/js/expressions.go`
  - Test: `internal/backend/js/expressions_test.go`
  - Done when: zero strict-mode octal `SyntaxError`s and exact scalar semantics
- [ ] Task 1.2: Port selectors, promoted fields, indexing, slicing & composite literals (incl. blank fields)
  - Files: `internal/backend/js/composites.go`
  - Test: `internal/backend/js/composites_test.go` (blank `_` eval-and-discard, slice sharing, keyed named slices, `//go:embed`)
  - Done when: matches `src/backend/js/expressions.js`
- [ ] Task 1.3: Port function/method/interface/builtin calls & in-place owned `append`
  - Files: `internal/backend/js/calls.go`
  - Test: `internal/backend/js/calls_test.go` (owned vs shared `append`, builtins, nil receivers)
  - Done when: `go test ./internal/backend/js -run 'Expr|Comp|Calls'` passes

### Phase 2: Expressions — generics, assertions, interop & facade calls
- [ ] Task 2.1: Port conversions, assertions, `any` boxing & runtime-dispatched generic ops
  - Files: `internal/backend/js/generics_emit.go`
  - Test: `internal/backend/js/generics_emit_test.go` (`[N]T(s)`, `(*[N]T)(s)`, `T(src)`, generic builtins, nil-`any`)
  - Done when: matches JS generic runtime dispatch
- [ ] Task 2.2: Port `.d.ts` host calls, optional args, `__hva` spread, `WeakMap` tagging & `await`
  - Files: `internal/backend/js/interop.go`
  - Test: `internal/backend/js/interop_test.go`
  - Done when: emits cleanly for `example/preact` and `example/webgl`
- [ ] Task 2.3: Port JS consumer calls into `wasm` package facades
  - Files: `internal/backend/js/facade_calls.go`
  - Test: `internal/backend/js/facade_calls_test.go` (live `__get_X`/`__set_X`, `&w.X`, named non-struct method owners, compared against JS compiler output)
  - Done when: `go test -race ./internal/backend/js` passes

### Phase 3: `.templ` & `gom` reactive signal codegen
- [ ] Task 3.1: Port HTML elements, attrs, text escaping, `css`, children, `@component` & `@templ.Raw`
  - Files: `internal/backend/js/templ.go`
  - Test: `internal/backend/js/templ_test.go`
  - Done when: matches `src/backend/js/templ.js`
- [ ] Task 3.2: Port `TemplIf`/`TemplFor`/`TemplSwitch` + `gom.Signal`/`Computed` updates
  - Files: `internal/backend/js/templ.go`
  - Test: `internal/backend/js/templ_signals_test.go` (surgical updates, effect disposal)
  - Done when: matches `src/backend/js/templ.js`
- [ ] Task 3.3: Compile `example/templ` and `example/gom` through JS emitter
  - Files: `internal/backend/js/templ_integration_test.go`
  - Test: `go test ./internal/backend/js -run Templ`
  - Done when: both examples emit valid JS with zero errors

### Phase 4: End-to-end JS target wiring, parity & E2E gate
- [ ] Task 4.1: Wire `EmitJS` into `internal/link/stdlib.go` / `internal/compiler` and `compileJs`/`compileFiles` in `internal/daemon` & `test/unit/helpers.js`
  - Files: `internal/link/stdlib.go`, `internal/compiler/compiler.go`, `internal/daemon/handlers.go`, `test/unit/helpers.js`, `test/unit/compiler/go-js-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-js-parity.test.js`
  - Done when: `GOFRONT_COMPILER=go` compiles & executes JS programs and JS cases of `stdlib-go.test.js` pass
- [ ] Task 4.2: Run ALL JS-target unit tests under `GOFRONT_COMPILER=both`
  - Files: `test/unit/compiler/go-js-parity.test.js`
  - Test: `GOFRONT_COMPILER=both node test/unit/run.js language/ builtins/ stdlib/ types/ compiler/`
  - Done when: 100% pass rate apart from `test/unit/go-divergences.json` entries
- [ ] Task 4.3: Run JS differential fuzzer, bundle-size budgets & 5 Playwright E2E specs
  - Files: `test/fuzz/gofront-run.js`
  - Test: `GOFRONT_COMPILER=go node test/fuzz/difffuzz.js --targets js`, `GOFRONT_COMPILER=go node test/perf/bundle-size.js`, `npx playwright test simple.spec.js preact.spec.js gom.spec.js templ.spec.js webgl.spec.js`
  - Done when: zero fuzz mismatches, budgets green, all 5 Playwright specs pass
