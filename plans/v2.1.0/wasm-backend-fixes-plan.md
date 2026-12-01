# WebAssembly Backend Fixes — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #258, #294, #329, #335, #338, #340, #341, #342, #343, #344, #348, pre-release-fixes Phase 4. The `wasm` halves of F68, F107, F145, F148 are fixed together with JS in [js-codegen-semantics-plan.md](js-codegen-semantics-plan.md); F113 (function-local generic func types) is in [checker-generics-and-scopes-plan.md](checker-generics-and-scopes-plan.md) Phase 5, which adds local generic types.  
**Release note:** More valid Go builds and runs correctly in WebAssembly packages: generic code that uses local types or packages with the same name, closures inside functions with named results or range-over-func loops, shadowed variables, value-receiver methods on arrays, method values on type parameters, and self-referential pointer types. Panic messages for `make`, `float32` values and `string(int64)` conversions now match Go.

---

## Goal

Fix the `wasm`-only internal compiler errors, invalid modules and wrong results that remain after 2.0. JS already prints Go's output for every row below.

**Done means:**
- Every F-row prints Go's output on `wasm` (module validates) and stays correct on `js`/`both`, via `assertOutput` in the test files named per task.
- No `internal compiler error` for any F-row.
- `npm test`, `npm run check`, `npm run test:e2e` pass; `node test/perf/bundle-size.js` within ceilings.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `wasm-monomorph-scope`: specialization naming and AST substitution ignore lexical scope and package identity (`substituteTypesInAst`, `src/backend/wasm/monomorph.js:323`; instance names; `linkWasmUnits`, `src/link/wasm.js:53`) | F74, F91, F122, F140 | |
| **In scope: core** | Root `wasm-capture-by-name`: closure capture and local slot binding look names up without the declaring scope (`src/lower/captures.js`; `src/backend/wasm/emit-exprs.js:550`; `emit-stmts.js:65`) | F80, F95, F149 | |
| **In scope: core** | Root `wasm-receiver-copies`: value receivers and method values on arrays/type parameters do not copy at evaluation; canonical type keys for func/interface type args in assertions | F115, F118, F123b | |
| **In scope: core** | Root `wasm-runtime-text`: runtime panic and conversion helpers diverge from Go (`makeslice` check order, `float32` formatting, `string(int64)` truncation) | F53, F54, F128 | |
| **In scope: core** | Root `wasm-type-layout`: recursive local pointer types recurse forever; blank `_` fields collide in getter exports; array store through a nil pointer evaluates the destination first; an address-taken local of func type gets no box | F14, F72, F102, F103 | |
| **In scope: target-specific (`wasm`, `both` WASM side)** | Emitter, monomorph and linker only | all rows | |
| **Excluded: deferred** | WASM module-level state and mega-function decomposition | `v128Conv`, `compileWasmModule` | Internal refactor in v2.2.0 [compiler-architecture-hardening-plan.md](../v2.2.0/compiler-architecture-hardening-plan.md) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `wasm-monomorph-scope`
| Area | Finding (wasm → Go) | Evidence |
|---|---|---|
| local type as type arg (F74) | `q := id(Q{v})` inside `g[T]` → ICE `Unknown type 'Q'`; Go `5` | b2 L74 |
| shadowed `T(x)` (F122) | `{ T := func(x int) int {…}; res += T(5) }` in `f[T N]` → ICE `cannot convert 5 … to type S`; Go `16` | b3 L122 |
| same-named packages (F140) | `bl "./b/lib"` and `"./a/lib"` both declaring `I`, `Pick[T]` → ICE `cannot use I(1) … as lib.I value in argument to Pick$$lib__2$I$$lib____2`; js `2 1` | b3 L140 |
| imported generic alias vs local generic of same name (F91) | `util.IntPair` with local `type Pair[T any]` → ICE `cannot use p (variable of type util.Pair) as int.Pair value`; js `0 0` | b2 L91 |

### Root `wasm-capture-by-name`
| Area | Finding | Evidence |
|---|---|---|
| type name in closure (F80) | `Q := func() int { return Q{2}.X }()` → ICE `Captured variable 'Q' not found in locals`; Go `2` | b2 L80 |
| named result + range-over-func closure (F95) | `func find() (idx int) { f := func() bool { for w := range nums { return w == 1 } … } }` → ICE `Captured variable 'idx' not found`; Go `1` | b2 L95 |
| `var y = y + 1` shadowing (F149) | wasm `1\n10`, Go `11\n10` (initializer reads the new zero local) | b3 L149 |

### Root `wasm-receiver-copies`
| Area | Finding | Evidence |
|---|---|---|
| assertion on `GF[interface{ M(T) }]` (F115) | `v.(GF[interface{ M(int) }])` → wasm `false`, Go `true` | b3 L115 |
| promoted array value receiver (F118) | `a.Mut()` via `A1{Arr}` → wasm `99 99`, Go `99 7` (js fixed) | b3 L118a |
| `&arr` in interface (F118) | `var i interface{ Mut() int } = &arr; i.Mut()` → wasm panic `nil or unmatched type for method call`; Go `99 0` | b3 L118b |
| method value on type param (F123) | `mv := t.Val` with `T=*S`, then mutate → wasm `7`, Go/js `99`. (Ledger claimed js wrong; the interface form F123a prints `99` everywhere and matches Go.) | b3 L123a/L123b |

### Root `wasm-runtime-text`
| Area | Finding | Evidence |
|---|---|---|
| `make([]int, n, n)`, `n = 1<<32` (F53) | `makeslice: cap out of range`; Go reports `len out of range` when both bounds fail (ledger) | b1 L53 |
| uncaught `panic(float32(0.1))` (F54) | `0.10000000149011612`; Go `panic: 0.1` | b2 L54 |
| `string(x)` for `int64` `0x100000041` (F128) | wasm `"A"`; Go/js `"�"` | b3 L128b |

### Root `wasm-type-layout`
| Area | Finding | Evidence |
|---|---|---|
| `type Q *Q` (F14) | ICE `Maximum call stack size exceeded`; Go `true` | b1 L14 |
| two blank fields (F102) | `*p = T{M: …}` → invalid module `Duplicate export name '__get_T__'`; Go `[7 8]` (getter exports, `src/backend/wasm/boundary.js:1105`) | b2 L102 |
| `*p = f()` with nil `*[2]int` (F103) | wasm panics before `f` prints; Go prints `f` then panics (`_emitArrayStoreInto`, `emit-stmts.js:893`) | b2 L103 |
| `&f` of a local func variable (F72) | `type F func() int; var f F; p := &f` in a `wasm` package → `cannot take the address of a variable of func type F in a wasm package`; Go `3`. Locals of every other type may be address-taken in `wasm` (`docs/hybrid-wasm.md`, Pointers), and `new(F)` already boxes. Excluded earlier by user decision (wasm-codegen-fixes), now scheduled by the 2026-12-01 "all follow-ups" decision | specials L72 |

---

## Approach

### 1. Architecture & Design Decisions
- **Scoped monomorphisation.** `substituteTypesInAst` substitutes only identifiers whose binding is the type parameter (checker `_decl`), never a shadowing value (F122). A specialization whose type args mention a function-local type is emitted inside that function's scope (nested specialization keyed by the enclosing function) instead of lifted to package level (F74). Instance names use the package's unique import key (the collision-free `$$pkg` id from `multi-package-fixes`), not the package name, and imported aliases resolve to the declaring package's generic before name lookup (F91, F140).
- **Scoped capture.** Closure free-variable analysis walks with a scope chain and treats type names and composite-literal types as non-variables (F80); named results are captured like parameters when a range-over-func body rewrites `return` (F95). A `var` declaration binds its new slot after evaluating its initializer (F149).
- **Receiver copies.** Calling a value-receiver method on an array (direct, promoted, through `&arr` in an interface) copies the array (`array.copy` into a fresh array) before the call; the interface dispatcher for pointer-to-array receivers maps `*Arr` to the value method (F118). A method value on a type-parameter receiver whose instantiation is a pointer binds the pointer (no copy), matching Go (F123b). Type keys for assertion targets canonicalise `byte`/`rune`/`any` and substitute type parameters before keying (F115).
- **Runtime text.** `makeslice` checks `len` before `cap`; `float32` panic values format with `float32` shortest representation; `string(int64)` checks the 64-bit range before narrowing (F53, F54, F128).
- **Func-variable boxes.** An address-taken local of func type is boxed like `new(F)` (a one-field struct holding the funcref), and the restriction error is kept only for func-typed fields, elements and package variables (F72).
- **Layout.** Recursive named pointer types map to a WasmGC recursion group (or `anyref`) with a visited set (F14); blank fields get positional internal names (`_0`, `_1`) and no exported getters (F102); array stores through pointers evaluate the RHS before the nil check, as Go does (F103).

### 2. Invariants & Safety Bounds
- Every emitted module passes `WebAssembly.validate` (existing ICE gate stays).
- JS backend output unchanged by this plan.

### 3. Edge Cases & Error Handling
- Two specializations of one local type from different enclosing calls share the function-scoped instance.
- `panic(float32(NaN))`, `panic(float32(-0))` formatting.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Scoped monomorphisation and instance naming (root `wasm-monomorph-scope`)
- [ ] Task 1.1: `substituteTypesInAst` substitutes by binding, not name (F122)
  - Files: `src/backend/wasm/monomorph.js`
  - Test: `test/unit/wasm/generics.test.js` — F122
  - Done when: wasm prints `16`
- [ ] Task 1.2: Specializations over function-local types stay in the enclosing function scope (F74)
  - Files: `src/backend/wasm/monomorph.js`, `src/lower/local-types.js`
  - Test: same file — F74
  - Done when: wasm prints `5`
- [ ] Task 1.3: Instance names and alias resolution use the package's unique key (F91, F140)
  - Files: `src/backend/wasm/monomorph.js`, `src/link/wasm.js`
  - Test: `test/unit/compiler/pkg-collisions.test.js` — F140 (both import orders), F91 (also js/both print `0 0`)
  - Done when: all targets match, no ICE

### Phase 2: Scoped closure capture and local binding (root `wasm-capture-by-name`)
- [ ] Task 2.1: Free-variable analysis with a scope chain; type names are not captures (F80)
  - Files: `src/lower/captures.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/closures.test.js` — F80
  - Done when: wasm `2`
- [ ] Task 2.2: Named results captured through range-over-func `return` rewriting (F95)
  - Files: `src/lower/range.js`, `src/lower/captures.js`
  - Test: `test/unit/wasm/range_func.test.js` — F95
  - Done when: wasm `1`
- [ ] Task 2.3: `var` binds its slot after its initializer (F149, incl. type-switch clause form)
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/language/declarations.test.js` — F149 both forms, all targets
  - Done when: `11 10` and `20`

### Phase 3: Receiver copies and canonical assertion keys (root `wasm-receiver-copies`)
- [ ] Task 3.1: Array value receivers copy on direct, promoted and interface calls; `*Arr` dispatches the value method (F118)
  - Files: `src/backend/wasm/emit-exprs.js` (method calls), `src/backend/wasm/emit.js` (interface dispatcher)
  - Test: `test/unit/wasm/structs.test.js` — F118 both repros
  - Done when: `99 7` / `99 0`
- [ ] Task 3.2: Method values on pointer-instantiated type parameters bind the pointer (F123b)
  - Files: `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/generics.test.js` — F123b (and F123a as a control)
  - Done when: wasm `99` for both
- [ ] Task 3.3: Assertion type keys canonicalise aliases and substituted type params (F115, incl. `GF[func(...byte) (rune, any)]`)
  - Files: `src/backend/wasm/types.js`, `src/backend/wasm/monomorph.js`
  - Test: `test/unit/wasm/iface-assert.test.js` — F115 both forms
  - Done when: wasm `true`

### Phase 4: Runtime panic and conversion text (root `wasm-runtime-text`)
- [ ] Task 4.1: `makeslice` checks len before cap (F53)
  - Files: `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/wasm/traps.test.js` — F53 under `recover()`
  - Done when: `runtime error: makeslice: len out of range`
- [ ] Task 4.2: `float32` panic values and `string(int64)` match Go (F54, F128)
  - Files: `src/backend/wasm/emit-builtins.js` (panic formatter), `src/backend/wasm/emit-exprs.js` (`string(int)` conversion)
  - Test: `test/unit/wasm/scalars.test.js` — F54 (uncaught panic text `0.1`), F128 (`"�"`)
  - Done when: both match Go

### Phase 5: Type layout and store order (root `wasm-type-layout`)
- [ ] Task 5.1: Recursive named pointer types terminate (F14)
  - Files: `src/backend/wasm/types.js`
  - Test: `test/unit/wasm/pointers.test.js` — F14
  - Done when: wasm `true`, valid module
- [ ] Task 5.2: Blank struct fields get internal names and no exported getters (F102)
  - Files: `src/backend/wasm/boundary.js`, `src/backend/wasm/types.js`
  - Test: `test/unit/wasm/structs.test.js` — F102
  - Done when: `[7 8]`, valid module
- [ ] Task 5.3: Array stores through pointers evaluate the right-hand side first (F103)
  - Files: `src/backend/wasm/emit-stmts.js`
  - Test: `test/unit/wasm/traps.test.js` — F103
  - Done when: `f` printed before the nil-pointer panic
- [ ] Task 5.4: Box address-taken local func variables (F72)
  - Files: `src/typechecker/expressions.js` (scalar-interior check), `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/wasm/pointers.test.js` — F72 prints `3` on wasm; `&s.f` (func field) keeps the restriction error
  - Done when: both hold
