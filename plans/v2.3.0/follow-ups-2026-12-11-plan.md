# Follow-ups 2026-12-11 — Design Plan

**Version:** v2.3.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-11 (`/bs-plan follow-ups`, user kept only the entries confirmed not droppable; 30 of 46 entries scheduled, 16 dropped). Successor to [js-codegen-semantics-plan.md](../v2.2.0/js-codegen-semantics-plan.md) (Completed 2026-12-11). Runs after the 2.2.0 release.  
**Release note:** More valid Go compiles and runs correctly. The type checker now rejects the same duplicate declarations Go rejects, and accepts the remaining valid type-parameter and `.d.ts` cases that were previously misdiagnosed. On WebAssembly, embedded and by-value structs, boundary conversions of `any`/null values, package-level nil pointers, and monomorphised generics no longer fail or produce wrong values. On JavaScript, fixed-width typed arrays keep Go's wrapping, argument copies match Go's aliasing, generic struct literals and templ render correctly, and `fmt` no longer misrenders interface values whose method names collide with `Object.prototype` members. `encoding/json` now decodes `any` fields produced in another package.

---

## Goal

Close the open follow-up ledger after the v2.2.0 cycle: re-probe every entry, keep the ones that still reproduce as real product defects, and fix them grouped by root cause. Each root is a decision the frontend or a backend makes by spelling, a local pattern, or a missing check instead of by the checker's binding or Go's semantics.

**Done means:**
- Every gap row below prints Go's output on `js` and `both` (and `wasm` where listed) via `assertOutput`/`runProgram` in the test files named per task, or yields the specified diagnostic via `assertErrorContains`.
- Negative cases use `assertErrorContains(errors, "<substring>")`, never `assert(errors.length > 0)`.
- `docs/go-compatibility.md` records the `encoding/json` cross-package `any` support (Phase 12) and any behaviour that moves to a documented boundary.
- `npm test`, `npm run check`, `npm run test:e2e` pass; `node test/perf/zero-alloc.js` and `node test/perf/bundle-size.js` stay within ceilings.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `checker-dup-names`: short-var/range/func-param/interface-method and type-param/package-level duplicate declarations are not checked | A1 (6 forms) | |
| **In scope: core** | Root `checker-tp-core-ops`: type parameters whose core type supports `switch`/indexing are rejected because the operation tests the parameter, not the core type | A27, A38 | |
| **In scope: core** | Root `checker-field-value`: `_fieldTypeBadAccess` treats a struct field named `value` as a pointer-box | A42 | |
| **In scope: core** | Root `checker-dts-binding`: `.d.ts` `types.get(name) === type` binds a name to its type even when a value of the same name exists | A4 | |
| **In scope: core** | Root `wasm-boundary-any`: a `both` struct type key is not registered when converted through `any`, so `interface conversion` fails | A8 | |
| **In scope: core** | Root `wasm-boundary-null`: the null-parameter zero builder fills aggregate arrays with `array.new_default` instead of per-element nulls | A12 (2 forms) | |
| **In scope: core** | Root `wasm-embed-value`: passing an embedded struct by value emits a local of the embedded type where the caller expects the outer type | A7 (2 forms) | |
| **In scope: core** | Root `wasm-embed-path`: `_resolveFieldPath` resolves an embedded field down the deepest path instead of the shallowest | A45a (shallowest path) | |
| **In scope: core** | Root `held-elem-address`: `append`/`copy` move elements without writing through addresses held by earlier elements | A30 (`js`+`wasm`), A37 (`wasm`) | |
| **In scope: core** | Root `wasm-nil-ptr-init`: a package-level nil struct pointer is not `== nil` | A36 | |
| **In scope: core** | Root `wasm-facade-constructor`: a field named `constructor` emits a class accessor the JS runtime rejects | A46 | |
| **In scope: core** | Root `wasm-monomorph-name`: monomorphised generic field/method names disagree between definition and call site | A34 (2 forms) | |
| **In scope: core** | Root `wasm-generic-new`: `new` of a generic type references an unexported field of the monomorph | A5 | |
| **In scope: core** | Root `wasm-funclit-defer`: a `defer` inside a package-level function literal reads `_globalFuncIndex` before it is set | A13 | |
| **In scope: core** | Root `js-tp-elem-rep`: typed-array element-kind and wrap decisions miss defined-int, `[N]T`, literal, and map-element paths | A21, A22, A25, A28 (map form) | |
| **In scope: core** | Root `js-json-generic-slice`: `json.Marshal` of a slice built by a generic `make`/`append` loses typed-array-ness | A24 | |
| **In scope: core** | Root `js-append-growth`: `__append` growth reuses old element objects instead of copying | A20 | |
| **In scope: core** | Root `js-arg-copy`: aggregate argument copy decisions miss closure-write and field-write callees | A35, A40 | |
| **In scope: core** | Root `js-class-binding`: a local named like an imported struct type shadows the class binding | A16 | |
| **In scope: core** | Root `js-tp-struct-lit`: a struct literal of a type-parameter type emits the constraint type | A26 (2 forms) | |
| **In scope: core** | Root `js-tp-field-addr`: `&g.V` of a struct-typed type-parameter field emits an accessor call | A32 | |
| **In scope: core** | Root `js-fmt-proto`: `isMethodOnly` treats `Object.prototype` members as methods | A17 | |
| **In scope: core** | Root `js-templ-box`: a templ param whose address is taken in the Go body is not boxed | A19 | |
| **In scope: core** | Root `json-cross-pkg-any`: `encoding/json` does not register a decoder for `any` fields whose concrete type is defined in another package | A2 | |
| **Excluded: documented boundary** | Evaluation-order exotic stores: tuple store with a nil array pointer, `for key, m[key] = range` reading the index late, tuple store reassigning a nil pointer, closure-written aggregate argument and range-assignment order | follow-ups entries 31, 39, 41, 43 | `docs/go-compatibility.md` "Semantic differences → Evaluation order": do not depend on the order of a variable read against a call. These are exotic variants of that documented difference, not separate bugs. |
| **Excluded: unreachable** | WASM encoder IR hardening: prototype keys in lookup tables, module-level `?? 0` defaults, block type index 0 | follow-ups entries 9, 10, 12 | Only reachable by hand-written IR; the real emitters never produce these operands. Zero product value. |
| **Excluded: test-only** | `compileWasm` helper drops `options.filename`; `_attachNonGenericMethod` under `freezePackageCache(true)` | follow-ups entries 3, 14 | Test-infrastructure only; no product code path. |
| **Excluded: non-reproducing / ambiguous** | Pointer conversion between structs with different hidden fields; generic reads skip the rename; call operands in nil-pointer stores; method value through an embedded pointer is not a copy | follow-ups entries 6, 15, 29, 44 | 6/15/29 no longer reproduce on `main` `50e34336`; 44's repro compresses beyond faithful reconstruction (rebuild prints `9/3` on both targets, matching neither logged got nor want). |
| **Excluded: borderline (dropped by user decision)** | `%T` of a type-parameter scalar; address of a field through a nil call result; empty variadic call non-nil through another variable | follow-ups entries 23, 33, 18 | Not confirmed non-droppable in the re-probe (user decision 2026-12-11); entry 18 additionally needs a representation design choice before it can be fixed. |
| **Excluded: runtime / platform** | `chan`, goroutine-related semantics | — | No-runtime principle (roadmap) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `50e34336` (2026-12-11) against the in-tree compiler. Batch harnesses under `.probes/` (`fu-run1`–`fu-run6`, `fu-multi`, `fu-special`; throwaway, git-excluded) drive `runProgram`/`compileDir` on `js`/`both`/`wasm`. Observed outputs are recorded inline; the repro snippets and got/want are the durable evidence. F/A-IDs are `plans/follow-ups.md` line entries at this commit. Controls are passing sibling paths through the same mechanism.

### Root `checker-dup-names`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| short-var dup (A1a) | `x := 1; x := 2` → accepted, want `no new variables on left side of :=` | probe: compiles, no error |
| range-header dup (A1b) | `for x := range xs` after `x := 1` → accepted | probe: compiles |
| func-param dup (A1c) | `func f(x int, x string)` → accepted | probe: compiles |
| interface-method dup (A1d) | interface with two methods of one name → accepted | probe: compiles |
| type-param dup (A1e) | `func f[T any, T any]` → `cannot use generic function f without instantiation` (wrong diagnostic; should be duplicate type param) | probe: wrong error |
| package-level dup (A1f) | package-level `var X` and `type X` collide → accepted | probe: compiles |

### Root `checker-tp-core-ops`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| switch on tp (A27) | `switch v` where `v` is a type param whose core type is a map → `M is not comparable`; valid Go (comparable core type) | probe: `M is not comparable` |
| index tp ptr-array (A38) | indexing a type param whose core type is `*[N]T` → `Cannot index type P`; valid Go | probe: `Cannot index type P` |

### Root `checker-field-value`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| field named `value` (A42) | `struct{ value attr }` then `show(a.value)` → `cannot use a.value (value of type attr) as string value in argument to show`; the field is misread as a pointer-box | probe: that error |

### Root `checker-dts-binding`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `.d.ts` type+value (A4) | a `.d.ts` name bound to both a type and a value → `N (type) is not an expression`; the value binding is shadowed by `types.get(name) === type` | probe: `N (type) is not an expression` |

### Root `wasm-boundary-any`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `any`→concrete (A8) | passing a `both` struct through `any` and asserting → `interface conversion: interface {} is interface {}, not sh.P`; the struct type key is not registered for the `any` conversion | probe: that error |

### Root `wasm-boundary-null`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| null param, aggregate (A12a/b) | passing `nil` for an aggregate (slice/array/struct) parameter → nil-pointer dereference instead of a zero aggregate | probe: nil-pointer dereference |
| control (A12c) | `mod.F({})` control → `type incompatibility when transforming from/to JS` (the entry's logged control does not hold; recorded as a boundary gap, not a pass) | probe: that error |

### Root `wasm-embed-value`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| by-value embed (A7a/b) | passing an embedded struct by value → `local.tee[0] expected type (ref null 0), found local.get of type (ref null 1)` | probe: that ICE |
| control (A7c) | passing by pointer → prints `1 2` (passes) | probe: `1 2` |

### Root `wasm-embed-path`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| shallowest embed path (A45a) | an embedded field reachable by two paths resolves down the deepest path instead of the shallowest | probe: wrong field selected |

### Root `held-elem-address`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| append held address (A30) | holding an element address, then `append` moves elements → `{2}` instead of the element's updated value | probe: `{2}` on `js` and `wasm` |
| copy held address (A37) | `copy` replaces destination elements without writing through a held address | probe: stale value |

### Root `wasm-nil-ptr-init`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| package-level nil ptr (A36) | a package-level nil struct pointer is not `== nil` | probe: false |

### Root `wasm-facade-constructor`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| field `constructor` (A46) | a struct field named `constructor` emits a class accessor → `T is not a constructor` | probe: `T is not a constructor` |

### Root `wasm-monomorph-name`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| monomorph name mismatch (A34) | a monomorphised generic field/method name disagrees between definition and call site → `internal compiler error: … cannot use g (variable of type *G$G$arr_2_int) as *G$G$arr__2__int value in argument to setV$G$arr_2_int` | probe: that ICE |

### Root `wasm-generic-new`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `new` of generic (A5) | `new` of a generic type references an unexported field of the monomorph | probe: ICE / wrong field |

### Root `wasm-funclit-defer`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| defer in package-level func lit (A13) | a `defer` inside a package-level function literal → `Cannot read properties of undefined (reading '_globalFuncIndex')` | probe: that ICE |

### Root `js-tp-elem-rep`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| defined-int element (A21) | a slice of a defined `int` type does not wrap on overflow | probe: no wrap |
| `[N]E` zero (A22) | a `[N]E` array of a fixed-width type is not zero-initialised correctly | probe: wrong zero |
| array literals (A25) | array literals (named array type with methods, elided literal in a slice, `[N]E` in a generic) misrepresent elements | probe: wrong elements |
| map-element wrap (A28, map form) | `mm[0]["k"]++` through a map element skips the strict wrap (the pointer and anonymous-struct forms were fixed by js-codegen-semantics; the map form still misses) | probe: `256` instead of wrapped |
| control | plain `[]int32` append+increment → `[-2147483648]`; plain `[]uint8{255}[0]++` → `[0]`; scalar `uint8 255++` → `256` (matches docs) | probe: controls |

### Root `js-json-generic-slice`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| generic slice marshal (A24) | `json.Marshal` of a slice built by a generic `make`/`append` → `emit[int16](make([]int16, 3))` prints `[0,0,0]` instead of the wrapped values | probe: `[0,0,0]` |

### Root `js-append-growth`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| append growth share (A20) | `slices.Insert` growth reuses old element objects → `[{7} {5}]` instead of copied elements | probe: `[{7} {5}]` |

### Root `js-arg-copy`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| array param closure alias (A35) | an array passed by value is not copied when the callee's closure writes the caller's variable | probe: alias leak |
| slice-elem field write (A40) | a slice element passed as an argument is not copied for a field-write callee | probe: field write leaks |

### Root `js-class-binding`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| local named like import (A16) | a local named like an imported struct type → `T is not a constructor` (the class binding is shadowed) | probe: `T is not a constructor` |

### Root `js-tp-struct-lit`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| struct lit of tp (A26a/b) | a struct literal of a type-parameter type emits the constraint type | probe: wrong type emitted |

### Root `js-tp-field-addr`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `&g.V` (A32) | taking the address of a struct-typed type-parameter field emits an accessor call | probe: accessor call |

### Root `js-fmt-proto`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| `%T` proto name (A17) | `%T` of a value whose type has an `Object.prototype` member name is misrendered (`isMethodOnly` treats prototype members as methods) | probe: wrong `%T` |

### Root `js-templ-box`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| templ address-taken param (A19) | a templ param whose address is taken in the Go body is not boxed | probe: wrong render |

### Root `json-cross-pkg-any`
| Area | Finding (got → want) | Evidence |
|---|---|---|
| cross-package `any` decode (A2) | `json.Unmarshal` of a struct with an `any` field whose concrete type is defined in another package → `json: Unmarshal(nil) 0`; the decoder is not registered for the cross-package type | probe: `json: Unmarshal(nil) 0` |

### Non-reproducing / ambiguous (dropped, recorded for the audit trail)
| Area | Finding | Evidence |
|---|---|---|
| A6, A15, A29 | no longer reproduce on `main` `50e34336` | probe: correct output |
| A33 | logged repro no longer reproduces | probe: correct output |
| A44 | repro compresses beyond faithful reconstruction; rebuild prints `9/3` on both targets, matching neither logged got nor want | probe: `9/3` |

---

## Approach

### 1. Architecture & Design Decisions
Each root names one decision site. The fix replaces the spelling/local-pattern decision with the checker's binding or Go's store semantics, once, and both backends route to the shared rule where the mechanism is shared (`held-elem-address`, `js-tp-elem-rep`). Checker roots live in `src/typechecker/`; WASM roots in `src/backend/wasm/`; JS roots in `src/backend/js/` and `src/lower/`; the JSON root in `src/lower/json-codecs.js`. No new runtime dependencies; no change to `src/index.js`.

### 2. Invariants & Safety Bounds
- Strict numeric wrapping and WASM boundary rules for `both`/`wasm` packages are preserved; fixes must not loosen them.
- Zero-alloc and bundle-size ceilings hold; typed-array and boxing changes must not add per-call allocations.
- Negative diagnostics use `assertErrorContains`; existing passing controls stay passing.

### 3. Edge Cases & Error Handling
- Where the entry's logged control does not hold (A12c), the control is recorded as a boundary gap rather than a pass, and the fix targets the real behaviour.
- Excluded rows stay excluded; their repros are not implemented.

---

## Implementation Tasks

[Phased sequential tasks; check them off (`- [x]`) as they land. Scheduled from review follow-ups on 2026-12-11; later phases append with the next number, existing phases are never renumbered.]

### Phase 1: Checker duplicate declarations (`checker-dup-names`)
- [ ] Task 1.1: Reject duplicate short variables, range headers, function parameters, and interface methods.
  - Files: `src/typechecker/statements.js`, `src/typechecker/index.js`
  - Test: `test/unit/types/checks.test.js` (failing first)
  - Done when: `x := 1; x := 2`, a duplicate range header, `func f(x int, x string)`, and a duplicate interface method each yield Go's redeclaration error via `assertErrorContains`.
- [ ] Task 1.2: Reject duplicate type parameters and package-level `var`/`type` name collisions.
  - Files: `src/typechecker/index.js`, `src/typechecker/types.js`
  - Test: `test/unit/types/generics.test.js` (failing first)
  - Done when: `func f[T any, T any]` yields a duplicate-type-parameter error and a package-level `var X`/`type X` collision is rejected.

### Phase 2: Checker type-parameter & name resolution (`checker-tp-core-ops`, `checker-field-value`, `checker-dts-binding`)
- [ ] Task 2.1: Allow `switch` on a type parameter whose core type is comparable/map.
  - Files: `src/typechecker/assignability.js`, `src/typechecker/operators.js`
  - Test: `test/unit/types/switch-cases.test.js` (failing first)
  - Done when: `switch v` over a type param with a comparable core type type-checks.
- [ ] Task 2.2: Allow indexing a type parameter whose core type is a pointer to array.
  - Files: `src/typechecker/operators.js`, `src/typechecker/types.js`
  - Test: `test/unit/types/generics.test.js` (failing first)
  - Done when: indexing a `*[N]T`-core type param type-checks and indexes the pointee.
- [ ] Task 2.3: Stop treating a struct field named `value` as a pointer-box.
  - Files: `src/typechecker/resolve.js`
  - Test: `test/unit/language/structs.test.js` (failing first)
  - Done when: `struct{ value attr }` field access type-checks as the field type.
- [ ] Task 2.4: Bind a `.d.ts` name to its value when a value of the same name exists.
  - Files: `src/typechecker/index.js`
  - Test: `test/unit/types/dts-optional.test.js` (failing first)
  - Done when: a `.d.ts` name used as both type and value resolves the value, not `N (type) is not an expression`.

### Phase 3: WASM boundary values (`wasm-boundary-any`, `wasm-boundary-null`)
- [ ] Task 3.1: Register the `both` struct type key when converted through `any`.
  - Files: `src/backend/wasm/boundary.js`
  - Test: `test/unit/wasm/boundary.test.js` (failing first)
  - Done when: passing a `both` struct through `any` and asserting succeeds.
- [ ] Task 3.2: Fill aggregate null parameters with per-element nulls, not `array.new_default`.
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/wasm/boundary.test.js` (failing first)
  - Done when: passing `nil` for an aggregate parameter yields a zero aggregate, not a nil-pointer dereference.

### Phase 4: WASM embedded & by-value structs (`wasm-embed-value`, `wasm-embed-path`)
- [ ] Task 4.1: Copy embedded structs by value with the caller's outer type.
  - Files: `src/backend/wasm/emit-exprs.js`, `src/backend/wasm/emit.js`
  - Test: `test/unit/wasm/structs.test.js` (failing first)
  - Done when: passing an embedded struct by value emits matching local types (no `local.tee` ICE).
- [ ] Task 4.2: Resolve an embedded field down the shallowest path.
  - Files: `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/types/embedding.test.js` (failing first)
  - Done when: an embedded field reachable by two paths selects the shallowest.

### Phase 5: Held element addresses (`held-elem-address`)
- [ ] Task 5.1: Make `append`/`copy` write elements in place on `js` so held addresses stay valid.
  - Files: `src/backend/js/runtime.js`
  - Test: `test/unit/language/slices.test.js` (failing first)
  - Done when: holding an element address then `append` prints the element's updated value.
- [ ] Task 5.2: Make `append`/`copy` write through held element addresses on `wasm`.
  - Files: `src/backend/wasm/emit-builtins.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/pointers.test.js` (failing first)
  - Done when: the same held-address `append`/`copy` repro prints Go's output on `wasm`.

### Phase 6: WASM nil init & class facade (`wasm-nil-ptr-init`, `wasm-facade-constructor`)
- [ ] Task 6.1: Make a package-level nil struct pointer compare `== nil`.
  - Files: `src/backend/wasm/globals.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/wasm/pointers.test.js` (failing first)
  - Done when: a package-level nil struct pointer is `== nil`.
- [ ] Task 6.2: Emit a struct field named `constructor` without a class accessor collision.
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/module-emitter.js`
  - Test: `test/unit/wasm/structs.test.js` (failing first)
  - Done when: a field named `constructor` constructs without `T is not a constructor`.

### Phase 7: WASM generics, monomorphisation & emitter state (`wasm-monomorph-name`, `wasm-generic-new`, `wasm-funclit-defer`)
- [ ] Task 7.1: Make monomorphised generic field/method names agree between definition and call site.
  - Files: `src/backend/wasm/monomorph.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/generics.test.js` (failing first)
  - Done when: the A34 repro compiles and prints Go's output.
- [ ] Task 7.2: Resolve `new` of a generic type to the monomorph's exported field.
  - Files: `src/backend/wasm/monomorph.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/generics.test.js` (failing first)
  - Done when: `new` of a generic type initialises the field without an unexported-field error.
- [ ] Task 7.3: Set `_globalFuncIndex` before a `defer` inside a package-level function literal.
  - Files: `src/backend/wasm/emit.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/defer_recover.test.js` (failing first)
  - Done when: the A13 repro runs without the `_globalFuncIndex` ICE.

### Phase 8: JS typed-array element representation (`js-tp-elem-rep`, `js-json-generic-slice`, `js-append-growth`)
- [ ] Task 8.1: Choose typed-array element kinds and wraps for defined-int, `[N]E`, literal, and map-element paths.
  - Files: `src/typechecker/types.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/types/typedarrays.test.js` (failing first)
  - Done when: A21, A22, A25 and the A28 map form wrap and zero-initialise as Go; controls stay passing.
- [ ] Task 8.2: Preserve typed-array-ness through generic `make`/`append` for `json.Marshal`.
  - Files: `src/lower/json-codecs.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/builtins/json.test.js` (failing first)
  - Done when: `emit[int16](make([]int16, 3))` marshals the wrapped values, not `[0,0,0]`.
- [ ] Task 8.3: Copy elements when `__append` grows a slice of structs or arrays.
  - Files: `src/backend/js/runtime.js`
  - Test: `test/unit/language/slices.test.js` (failing first)
  - Done when: the A20 `slices.Insert` growth repro prints copied elements.
- [ ] Task 8.4: Keep the map-element wrap decision consistent with the fixed pointer/anonymous-struct forms.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/types/typedarrays.test.js` (failing first)
  - Done when: `mm[0]["k"]++` through a map element wraps as in Go.

### Phase 9: JS argument copy & alias decisions (`js-arg-copy`)
- [ ] Task 9.1: Copy an array argument by value when the callee's closure writes the caller's variable.
  - Files: `src/backend/js/index.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/language/value-semantics.test.js` (failing first)
  - Done when: the A35 repro does not leak the caller's variable.
- [ ] Task 9.2: Copy a slice element passed as an argument for a field-write callee.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/language/pointers.test.js` (failing first)
  - Done when: the A40 repro does not leak the field write.

### Phase 10: JS generics codegen (`js-class-binding`, `js-tp-struct-lit`, `js-tp-field-addr`)
- [ ] Task 10.1: Keep a local named like an imported struct type from shadowing the class binding.
  - Files: `src/backend/js/index.js`
  - Test: `test/unit/compiler/local-type-shadow.test.js` (failing first)
  - Done when: the A16 repro constructs without `T is not a constructor`.
- [ ] Task 10.2: Emit a struct literal of a type-parameter type with the instantiated type.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/types/generics.test.js` (failing first)
  - Done when: the A26a/b repro emits the instantiated type, not the constraint.
- [ ] Task 10.3: Take the address of a struct-typed type-parameter field without an accessor call.
  - Files: `src/backend/js/expressions.js`
  - Test: `test/unit/language/pointers.test.js` (failing first)
  - Done when: `&g.V` of a struct-typed field yields the field address.

### Phase 11: JS `fmt` & templ (`js-fmt-proto`, `js-templ-box`)
- [ ] Task 11.1: Treat only own properties as methods in `isMethodOnly`.
  - Files: `src/lower/fmt-formatters.js`
  - Test: `test/unit/builtins/fmt-verbs.test.js` (failing first)
  - Done when: `%T` of a value with an `Object.prototype` member name renders correctly.
- [ ] Task 11.2: Box a templ param whose address is taken in the Go body.
  - Files: `src/backend/js/templ.js`, `src/lower/boxing.js`
  - Test: `test/unit/compiler/templ.test.js` (failing first)
  - Done when: the A19 repro renders the boxed value.

### Phase 12: `encoding/json` cross-package `any` (`json-cross-pkg-any`)
- [ ] Task 12.1: Register a decoder for `any` fields whose concrete type is defined in another package.
  - Files: `src/lower/json-codecs.js`
  - Test: `test/unit/builtins/json.test.js` (failing first)
  - Done when: `json.Unmarshal` of a struct with a cross-package `any` field decodes the concrete type.
- [ ] Task 12.2: Document the cross-package `any` support and the remaining boundary.
  - Files: `docs/go-compatibility.md`
  - Test: `test/unit/builtins/json.test.js` (negative cases)
  - Done when: `docs/go-compatibility.md` states what cross-package `any` decode now supports.

---

## Review follow-ups (2026-12-11)

Scheduled from `plans/follow-ups.md` re-probed on `main` `50e34336`. 30 of 46 entries scheduled above; the 16 dropped entries (Excluded rows) are removed from `plans/follow-ups.md` by the same scheduling pass. Phases 1–12 map to the roots in the Boundary Matrix.