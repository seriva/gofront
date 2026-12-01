# JS Codegen Value Semantics — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #253, #325, #326, #329, #340, #341, #343, #344, #349, #350, #351, #353. Run after [js-dynamic-types-plan.md](js-dynamic-types-plan.md) Phase 1 (both touch `src/backend/js/expressions.js`). Phase 4 and Phase 5 also fix the matching `wasm` paths (one root per backend pair).  
**Release note:** More valid Go behaves the same in JavaScript as in Go: names that shadow packages or reuse a type parameter, taking the address of loop variables, `range` over an array pointer, whole-array stores through pointers, generic byte slices, `copy` and `append` capacity now match Go, and so does WebAssembly for array stores, `range` over array pointers and `append` capacity. Browser functions stored in Go variables, slices or interfaces are now called and compared as in Go.

---

## Goal

Fix the remaining JS backend miscompiles of valid Go found in 2.0 reviews. Each root below is a decision the emitter makes by spelling or by local pattern instead of by the checker's binding or the store's Go semantics.

**Done means:**
- Every F-row and sibling row below prints Go's output on `js` and `both` (and `wasm` where listed) via `assertOutput` in the test files named per task.
- `.d.ts` browser-function rows (F70, F155–F157) pass under `runJs` host globals in `test/unit/types/browser-globals.test.js`.
- `node test/perf/zero-alloc.js` and `node test/perf/bundle-size.js` stay within ceilings.
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `js-name-by-spelling`: JS emitter resolves identifiers by spelling (`bundledPackages.has(base)`, typed-array choice by element name, value-renaming set, struct `toString`) instead of the checker's binding | F11, F77, F124, F147 | |
| **In scope: core** | Root `js-boxing-by-name`: address-taken boxing keyed by name per function (`scanAddressTaken`, `src/lower/boxing.js:13`) | F150 (4 sibling repros) | |
| **In scope: core** | Root `array-identity`: a whole-array store or `range` over `*[N]T` replaces/copies the array instead of writing/reading the pointee in place (JS and `wasm`) | F107, F148 | |
| **In scope: core** | Root `tp-slice-elem-ops`: generic `append`/`copy` over type-parameter slices ignore the element representation (typed array, struct clone) | F125, F126 | |
| **In scope: core** | Root `elided-ptr-nonstruct-lit`: elided `{…}` for `*T` with non-struct `T` lowered as struct-only (JS raw value, `wasm` ICE) — fix once in lowering | F67, F68 | |
| **In scope: core** | Root `map-incdec-wrap`: `m[k]++` skips strict numeric wrapping in `both` | F109 | |
| **In scope: core** | Root `append-growth`: `append` capacity growth differs from Go's `growslice` on JS (`runtime.js:274`) and `wasm` (`emit-builtins.js:392`) | F143, F144, F145 | |
| **In scope: target-specific (`js`)** | Root `browser-func-values`: a browser function stored in Go storage is adapted per expression by flow marks; adapt once on read with a cached adapter, compare by the host function | F70, F155, F156, F157 | |
| **Excluded: deferred** | `chan`, goroutine-related semantics | — | No-runtime principle (roadmap) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01): `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11) and `.probes/specials.mjs` (`compileDir` + `runJs` with `.d.ts` host globals). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `js-name-by-spelling`
| Area | Finding (got → Go) | Evidence |
|---|---|---|
| value renaming (F11) | `func f[T any](x T) T { true := x; return true }` → js/both `-9223372036854775808`, Go/wasm `42` | b1 L11 |
| typed arrays (F77) | `func F[int32 any](x int32) []int32 { return []int32{x} }`, `make([]int32, 1)`, `[1]int32{x}` with `T=string` → js/both `0 0`, Go/wasm `ok ok2` (`isTypedArraySlice` / `typedArrayConstructorForElem`, `type-info.js:707`) | b2 L77 |
| `toString` method (F124) | `func (s *S) toString() string`; `p.toString()` → js/both `{}`, Go/wasm `nilS` (`_genStructKeyString` emits `toString()`, `src/backend/js/index.js:1092`) | b3 L124 |
| local named like package/member (F147) | `X := 10; X++; a.X++` → all targets `12 12`, Go `11 2`; `{ var a struct{X int}; a.X = 3 }` clobbers package `a.X` on js/both (`_genSelectorExpr`, `expressions.js:1523`) | b3 L147a/L147b |

### Root `js-boxing-by-name`
| Area | Finding | Evidence |
|---|---|---|
| main repro (F150) | fixed (`9 1`) | b3 L150 |
| range expr of outer boxed scalar | `v := 1; q := &v; …; for _, v := range ps[v:]` → js/both `slice bounds out of range [[object Object]:3]`, Go `3` | b4 L150c |
| nested scalar range var | → js/both `5`, Go `6` | b4 L150d |
| nested-block scalar in struct range | → js/both `5`, Go `7` | b4 L150e |
| map range + inner block | → js/both `2`, Go `3` | b4 L150f |

### Root `array-identity`
| Area | Finding | Evidence |
|---|---|---|
| whole-array field store via pointer (F107) | `h.M = v` in `setH(&h, …)`; `hs := h.M[:]` → js/both/wasm `[0 0]`, Go `[3 4]` (`_isStableStore`, `src/backend/js/statements.js:1177`; wasm field store replaces the array ref) | b2 L107 |
| `range` over `*[N]T` (F148) | `for i, v := range p { p[2-i] = v*10 }` → js/both/wasm `[30 20 10]`, Go `[100 20 10]` | b3 L148 |

### Root `tp-slice-elem-ops`
| Area | Finding | Evidence |
|---|---|---|
| `append` to nil `S ~[]byte` (F125) | js `[260 355]`, both/wasm/Go `[4 99]` (plain `Array` instead of `Uint8Array`) | b3 L125 |
| `copy` on `S ~[]St` (F126) | js/both `[{99} {2}] [{99} {2}]`, Go/wasm `[{1} {2}] [{99} {2}]` | b3 L126 |

### Root `elided-ptr-nonstruct-lit` (`_genImplicitCompositeLit`, `expressions.js:3375`; wasm `emit-exprs.js:648`)
| Area | Finding | Evidence |
|---|---|---|
| `[]*[2]int{{1, 2}}` (F67) | js/both `Cannot read properties of undefined (reading '1')`, Go `2` | b2 L67a |
| `[]*[]int{{1, 2}}` (F67) | js/both `0`, Go `2` | b2 L67b |
| wasm (F68) | both forms → `internal compiler error: Unknown struct in CompositeLit` | b2 L67a/b wasm |

### Root `map-incdec-wrap`
| Area | Finding | Evidence |
|---|---|---|
| `mu8["a"]++` (F109) | js/both `256`, Go/wasm `0` | b2 L109 |

### Root `append-growth`
| Area | Finding | Evidence |
|---|---|---|
| `make([]complex128, 3)` + 1 (F143) | js/both cap `4`, Go/wasm `6` | b3 L143 |
| `[][2]int` 1 then +2 (F144) | js/both `3`, Go/wasm `4` (ledger had targets reversed) | b3 L144 |
| `append([]T{}, *new(T))`, `T=[]int` (F145) | js/both/Go `1`, wasm `2` (ledger js claim no longer reproduces; wasm differs) | b3 L145 |

### Root `browser-func-values`
| Area | Finding | Evidence |
|---|---|---|
| reassignment scan shadowed (F70) | `fn := console.log; fn = other; if false { other := console.warn }` then `fn(x, arr)` → `int [9 2]` (unboxed, aliased), Go semantics `main.MyInt [1 2]` | specials L70 |
| cross-package `var Fn = console.log` (F69) | no longer reproduces (`main.MyInt [1 2]`) — removed from ledger | specials L69 |
| assign to `.d.ts` method (F155) | `cons.log = f` → `Invalid left-hand side in assignment` (`cons.log?.bind(cons) = …`) | specials L155 |
| `.d.ts` array of variadic funcs (F156) | `f([]any{"a","b"}...)` → host receives `[{"__sp":["a","b"]}]`, want `["a","b"]` | specials L156 |
| compare stored variadic browser fn (F157) | `a == interface{}(onEv), a != I(onEv), any(onEv) == a` → `false true false`, want `true false true` | specials L157 |

---

## Approach

### 1. Architecture & Design Decisions
- **Bindings, not spellings.** The checker already resolves every `Ident` to a declaration; the JS emitter reads that binding (`ident._decl` / `_binding`) for package qualifiers (F147), typed-array element choice uses the resolved element type, never the AST name (F77), value renaming applies to every binding whose JS name is a reserved word, including type-parameter-typed locals (F11), and struct classes emit their `__sk` key method under an internal symbol, not `toString` (F124; `__sk`/fmt callers updated).
- **Boxing by declaration.** `scanAddressTaken` collects declaration nodes, not names; `_boxedVars` readers test `ident._decl`. Each `Ident` gets a per-declaration identity in the checker (`_decl`) so shadowed same-name variables are independent (F150).
- **Arrays in place.** Whole-array assignment to an addressable array (field, element, `*p`) copies element-wise into the existing array on JS (`__copyInto`) and `wasm` (`array.copy`), so slices taken earlier observe the store (F107). `range` over `*[N]T` reads elements through the pointer each iteration (Go semantics: the pointer is evaluated once, elements are not copied) on both backends (F148).
- **Type-parameter slices.** Generic `append`/`copy` dispatch on the instantiated element type (`__tz` factory): byte/typed-array element kinds allocate typed arrays; struct/array elements clone (F125, F126).
- **Elided pointers.** A new `src/lower/elided-lits.js` pass rewrites an elided composite literal whose expected type is `*T` into an explicit `&T{…}` for every `T` kind, so both backends see one node shape (F67, F68).
- **Growth rule.** `src/backend/shared/grow.js` exports Go's `growslice` computation (Go 1.26: double below 256 elements, then `newcap += (newcap + 3*256) >> 2`, then round up to the allocator size class for `elemSize`) as a table + function; JS `__append` and the `wasm` emitter both call it (wasm via an emitted helper) (F143–F145).
- **Browser functions.** A host function read from Go-typed storage (variable, slice element, `range` value, interface) is adapted once through a `WeakMap`-cached `__hva` adapter keyed by the host function, so every read returns the same adapter; `__ifeq` and `switch` compare adapters by their host function. The reassignment scan uses `_decl` identity (F70). Assignment to a `.d.ts` method member emits a plain property store (F155). Slices of host functions stay unwrapped in memory (aliasing preserved); adaptation happens on element read (F156, F157).

### 2. Invariants & Safety Bounds
- `wasm` output changes only for F68, F107, F145, F148.
- No extra allocation for non-address-taken locals; the adapter cache allocates once per host function.

### 3. Edge Cases & Error Handling
- `range` over a nil `*[N]T` with a value variable panics as in Go; with only the index it does not dereference.
- Slices of different typed-array kinds in one generic body (`S ~[]byte`, `T ~string | ~[]byte`).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Resolve names by binding (root `js-name-by-spelling`)
- [ ] Task 1.1: Package qualifiers and member stores use the checker binding, not `bundledPackages.has(base)` (F147)
  - Files: `src/backend/js/expressions.js`, `src/backend/js/statements.js`
  - Test: `test/unit/compiler/packages.test.js` — F147 both repros on js/both/wasm
  - Done when: `11 2` and the local write leaves package `a.X` unchanged on every target
- [ ] Task 1.2: Value renaming covers type-parameter-typed bindings; typed-array choice uses the resolved element type (F11, F77)
  - Files: `src/backend/js/index.js`, `src/backend/js/type-info.js`
  - Test: `test/unit/types/generics.test.js` — F11, F77 (`[]int32{x}`, `make`, `[1]int32{x}`)
  - Done when: js/both print `42` and `ok ok2`
- [ ] Task 1.3: Struct key method moves off `toString` (F124)
  - Files: `src/backend/js/index.js`, `src/backend/js/runtime.js`
  - Test: `test/unit/language/named-type-methods.test.js` — F124
  - Done when: `nilS` on js/both; struct map keys and `%v` unchanged

### Phase 2: Boxing by declaration (root `js-boxing-by-name`)
- [ ] Task 2.1: Per-declaration `_decl` identity on `Ident` in the checker; `scanAddressTaken` collects declarations
  - Files: `src/typechecker/expressions.js` (sets `_addressTaken`; add `_decl`), `src/lower/boxing.js`
  - Test: `test/unit/language/pointers.test.js` — F150 sibling c and d
  - Done when: both print Go's output on js/both
- [ ] Task 2.2: `_boxedVars` readers in the JS emitter test the declaration (F150 e, f and the original repro as control)
  - Files: `src/backend/js/statements.js`, `src/backend/js/expressions.js`
  - Test: same file — F150 e, f
  - Done when: all five F150 programs match Go

### Phase 3: Type-parameter slice element operations (root `tp-slice-elem-ops`)
- [ ] Task 3.1: Generic `append` allocates by the instantiated element kind (typed arrays for byte/int kinds) (F125)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/types/generics.test.js` — F125 on js
  - Done when: js prints `[4 99]`
- [ ] Task 3.2: Generic `copy` clones struct/array elements via the element factory (F126)
  - Files: `src/backend/js/runtime.js`
  - Test: same file — F126
  - Done when: js/both print `[{1} {2}] [{99} {2}]`

### Phase 4: Arrays, elided pointers and map inc/dec (roots `array-identity`, `elided-ptr-nonstruct-lit`, `map-incdec-wrap`)
- [ ] Task 4.1: Whole-array stores into addressable arrays copy in place on JS and `wasm` (F107)
  - Files: `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/language/value-semantics.test.js` — F107 and the generic `g.M = v` form, all targets
  - Done when: `[3 4]` on js/both/wasm
- [ ] Task 4.2: `range` over `*[N]T` iterates the pointee live on JS and `wasm` (F148)
  - Files: `src/backend/js/statements.js`, `src/backend/wasm/emit-stmts.js` (`emitRangeForStmt`)
  - Test: `test/unit/language/loops.test.js` — F148 all targets
  - Done when: `[100 20 10]` everywhere
- [ ] Task 4.3: Lower elided `{…}` under `*T` to `&T{…}` for every `T` kind (F67, F68)
  - Files: `src/lower/elided-lits.js` (new pass, registered in `src/lower/index.js`), `src/backend/js/expressions.js` (drop struct-only branch)
  - Test: `test/unit/types/elided-literals.test.js` — both F67 forms on all targets
  - Done when: `2` and `2` on js/both/wasm, valid module
- [ ] Task 4.4: `m[k]++`/`--` apply strict wrapping in `both` (F109)
  - Files: `src/backend/js/statements.js`
  - Test: `test/unit/language/operators.test.js` (or `int64.test.js`) — F109 on both
  - Done when: `0`

### Phase 5: Go's `append` growth on both backends (root `append-growth`)
- [ ] Task 5.1: `src/backend/shared/grow.js` with Go 1.26's growth formula and size-class table; unit-tested against Go-captured caps for elem sizes 1, 8, 16, 24, 32
  - Files: `src/backend/shared/grow.js`
  - Test: `test/unit/compiler/shared-helpers.test.js` — table cases captured from `go run`
  - Done when: helper returns Go's cap for every case
- [ ] Task 5.2: JS `__append` and the `wasm` append emitter use it (F143, F144, F145)
  - Files: `src/backend/js/runtime.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/language/slices.test.js` — F143, F144, F145 on all targets
  - Done when: caps `6`, `4`, `1` on js/both/wasm

### Phase 6: Browser function values (root `browser-func-values`)
- [ ] Task 6.1: Reassignment scan for stored browser functions keys on `_decl` (F70)
  - Files: `src/typechecker/host-func.js`, `src/backend/js/expressions.js`
  - Test: `test/unit/types/browser-globals.test.js` — F70 both repros
  - Done when: `main.MyInt [1 2]`
- [ ] Task 6.2: Cached `__hva` adapter on every read from Go-typed storage; equality and `switch` compare by host function (F156, F157)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`
  - Test: same file — F156 (`["a","b"]`), F157 (`true false true`), plus the generic `run(hs, …)` form
  - Done when: both match
- [ ] Task 6.3: Assignment to a `.d.ts` method member emits a plain store (F155)
  - Files: `src/backend/js/statements.js`
  - Test: same file — F155 prints `go 2`
  - Done when: no syntax error and the Go closure is called
