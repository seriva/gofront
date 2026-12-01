# Checker: Constants & Statement Rules — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #261, #262, #266, #273, #338, #339, #348. F99 was deferred by the user on PR #339 and is now scheduled by the user's 2026-12-01 "all follow-ups" decision. Independent of the other v2.1.0 plans (touches `src/typechecker/{constants,const-fold,statements}.js`).  
**Release note:** Constant expressions follow Go more closely: typed integer constants and complex constants work as array lengths, constants can use `len` of a package variable declared later, and overflowing `float64`/`float32` constants are rejected. Like Go, a variable that is only assigned and never read, a `defer` of a builtin whose result is discarded, and `break` to an outer label of stacked labels are now compile errors.

---

## Goal

Make constant evaluation and three statement rules follow the Go spec, and remove the JS internal compiler error on a huge constant literal index.

**Done means:**
- Every row below matches Go: valid programs print Go's output on `js`, `both`, `wasm` (`assertOutput`); invalid ones fail with Go's substring (`assertErrorContains`) in `test/unit/language/constants.test.js`, `test/unit/types/array-length.test.js`, `test/unit/types/checks.test.js`, `test/unit/language/control-flow.test.js`.
- `example/` and `stdlib/` still type-check (the unused-variable rule is the risky one: run `npm run check` and `npm test` after Task 2.1).
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `const-eval`: one constant evaluator for typed/complex constants, overflow and package-order dependencies (`const-fold.js`; `_earlyPackageVarType` `constants.js:374`; `_checkConstOverflow` `:441`; `_tagFloat32Const` `assignability.js:923`) | F22, F38, F97, F98, F99, F137 | |
| **In scope: core** | Root `stmt-rules`: `declared and not used` counts reads only; `defer`/`go` of a builtin that discards its result; label scope of stacked labels (`newLabelEntry`, `statements.js:64`) | F16, F17, F96 | |
| **Excluded: deferred** | Diagnostic wording beyond the Go substring | full `go vet` text | [diagnostic-text-2-plan.md](diagnostic-text-2-plan.md) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + `go run`, Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `const-eval`
| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| typed complex constant (F22) | `const c complex128 = 3 + 4i; var a [int(real(c))]int` → `invalid array length … must be constant` → `3` | b1 L22 |
| float64 overflow in conversion (F38) | `_ = float64(1e500)` accepted → `cannot convert 1e500 (untyped float constant 1e+500) to type float64` | b1 L38 |
| `len` of a later package var (F97) | `const C = len(later); var later = mk()` → `len(later) … is not constant` → `3` (`_earlyPackageVarType` reads explicit types and literals only) | b2 L97 |
| typed int array length (F98) | `var b [MyInt(3)]int; var c [N]int` (`const N = MyInt(3)`) → `invalid array length MyInt(3) (constant 3 of type MyInt): must be constant` → `3 3` | b2 L98 |
| complex over float32 (F99) | `complex(f, 1e40)` with `f MyF32` prints `(1+Infi)` → `1e40 (untyped float constant 1e+40) overflows float32` | b2 L99 |
| huge literal index (F137) | `_ = []int{1<<40: 1}` → js/both `internal compiler error: Invalid array length` (`RangeError` in `_genArrayLitElems`, `src/backend/js/expressions.js:3219`, which builds a compile-time JS array of length maxIndex+1); wasm and Go compile | b3 L137, `.probes/f137b.mjs` stack |

### Root `stmt-rules`
| Area | Finding | Evidence |
|---|---|---|
| assigned-only variable (F17) | `x := 1; x = 2` accepted → `declared and not used: x`; type-switch binding only assigned → `v declared and not used` | b1 L17, L17b |
| `defer min(f2())` (F16) | accepted → `defer discards result of min(f2()) (value of type int)` | b1 L16 |
| stacked labels (F96) | `A: B: switch x { case 1: break A }` accepted, prints `1` → `invalid break label A` | b2 L96 |

---

## Approach

### 1. Architecture & Design Decisions
- **Typed constants are constants.** The array-length check accepts any constant representable as `int` regardless of its named integer type (F98) and evaluates `real`/`imag`/conversions of typed complex constants in the folder (F22).
- **Overflow.** Every conversion and every float32-tagged operand of a constant expression goes through `_checkConstOverflow` (F38, F99).
- **Package order.** `_earlyPackageVarType` asks the checker for the declared or inferred type of a later package variable by checking its initializer on demand (the init-order graph already orders them), so `len(later)` of an array-typed result folds (F97).
- **Huge indices.** `_genArrayLitElems` emits a sparse literal (`__mklen(n)` plus keyed stores) when the keyed length exceeds the dense limit, instead of building a compile-time array of length maxIndex+1; length is validated at run time with Go's `makeslice: len out of range` (F137).
- **Use = read.** The unused-variable pass marks a variable used only on reads (rvalue, `&x`, method call receiver, closure capture read), not on assignment targets; type-switch bindings follow the same rule per clause (F17).
- **Discarded builtin results.** `defer`/`go` of `min`, `max`, `len`, `cap`, `complex`, `real`, `imag`, `append`, `make`, `new`, `unsafe`-like builtins reports `defer discards result of …` (F16).
- **Labels.** Only the innermost label of a stacked label list names the labelled statement; outer labels label an empty statement (F96).

### 2. Invariants & Safety Bounds
- `example/` and `stdlib/` must stay free of the new unused-variable error (fix any genuine finding in the same task).

### 3. Edge Cases & Error Handling
- `x = x + 1` reads `x` (used); `x, y := f(); x = 2; _ = y` reports `x`.
- `_ = []int{1<<40: 1}` never executes in the probe; a reachable one panics at run time on JS like `wasm`.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Constant evaluation (root `const-eval`)
- [ ] Task 1.1: Typed integer and typed complex constants as array lengths (F98, F22)
  - Files: `src/typechecker/resolve.js` (`_foldArrayLen`), `src/typechecker/const-fold.js`
  - Test: `test/unit/types/array-length.test.js` — F98 (`3 3`), F22 (`3`) on all targets
  - Done when: both run
- [ ] Task 1.2: Overflow in conversions and float32-tagged complex operands (F38, F99)
  - Files: `src/typechecker/constants.js`, `src/typechecker/expressions.js` (`_checkBuiltinComplex`)
  - Test: `test/unit/language/constants.test.js` — F38, F99 rejected with Go's substrings
  - Done when: both rejected
- [ ] Task 1.3: `len` of a later package variable folds; huge literal index compiles on JS (F97, F137)
  - Files: `src/typechecker/constants.js`, `src/backend/js/expressions.js`
  - Test: same file — F97 prints `3`; F137 compiles on all targets and, when executed, panics with Go's `makeslice` text on js like wasm
  - Done when: both match

### Phase 2: Statement rules (root `stmt-rules`)
- [ ] Task 2.1: `declared and not used` counts reads only, incl. type-switch bindings (F17)
  - Files: `src/typechecker/statements.js` (unused tracking), `src/typechecker/expressions.js`
  - Test: `test/unit/types/checks.test.js` — F17 both forms; `x = x + 1` control compiles
  - Done when: Go's messages; `npm run check` (examples) and `npm test` (stdlib) pass
- [ ] Task 2.2: `defer`/`go` of a result-returning builtin is rejected; only the innermost stacked label names the statement (F16, F96)
  - Files: `src/typechecker/statements.js`
  - Test: `test/unit/language/control-flow.test.js` — F16, F96
  - Done when: `defer discards result of min(f2())`, `invalid break label A`
