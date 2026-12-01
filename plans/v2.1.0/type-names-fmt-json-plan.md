# Type Names in `fmt`, `%T`, Panics & JSON — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #278 (wasm-struct-types P2), #289, #299 (package-scope P3), #329, #335, #341, #342, #354. Shares `src/backend/shared/fmt-types.js` and `src/lower/fmt-formatters.js`; run after [js-dynamic-types-plan.md](js-dynamic-types-plan.md) Phase 1, whose `dynTypeKey` spelling Phase 1 here reuses.  
**Release note:** `%T`, `%v` and panic messages now spell types exactly as Go does in more cases: generic instances with anonymous struct or interface type arguments, local types inside generic functions, defined function types, standard-library types reached through another package, and values of another package's types that reach `fmt` only as `any` or `error`. `json.Marshal` now handles values of a type that two packages both declare, and browser objects print with `%s`, `%d` and `%p` and inside nested slices and maps.

---

## Goal

Every place that prints a Go type name — `%T`, `%v` of structs, panic text, `fmt` lookup tables and JSON codecs — must agree with Go's spelling and must find every type that can reach it at run time, including types declared in generic bodies, other packages and `.d.ts` files.

**Done means:**
- Every row below prints Go's output on `js`, `both`, `wasm` via `assertOutput` in `test/unit/builtins/fmt-verbs.test.js`, `test/unit/builtins/json.test.js`, `test/unit/compiler/pkg-collisions.test.js`, `test/unit/wasm/fmt-any.test.js`; `.d.ts` rows pass under host globals in `test/unit/compiler/web-packages.test.js`.
- `node test/perf/bundle-size.js` within ceilings (fmt lookup tables grow only for programs that need the new types).
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `go-type-spelling`: one Go-spelling function for runtime type names (`src/backend/shared/fmt-types.js`), used by `%T`, `%v` and panic text on both backends; local-type suffix stripping anchored (`LOCAL_TYPE_SUFFIX`, `src/typechecker/types.js:1228`); nil-interface assertion panics for every interface target (`__tafail`, `src/backend/js/runtime.js:685`; `src/backend/wasm/emit-builtins.js:1704`) | F26, F27, F51, F76, F90, F112 | |
| **In scope: core** | Root `fmt-json-candidates`: `fmt`/JSON lookup generation (`candidateTypes` `src/lower/fmt-formatters.js:682`, `genericBodyTypes` `:720`, `spellableNamed` `:327` and `src/lower/json-codecs.js:1180`) misses types of generic bodies, of dependencies that reach `fmt` only as `any`/`error`, collision-renamed types, dot-import shadowed names, and value-embedded scalar pointer methods in `both` | F59, F71, F88, F89, F120 | |
| **In scope: target-specific (`js`)** | Root `dts-fmt-desc`: `.d.ts` values in `fmt` fall into the `KNone` fallback (`stdlib/fmt/print.go:188,242,257`) for `%s`/`%d`/`%p` and for nested composites held in `any` | F158, F160, F161, F162 | |
| **Excluded: deferred** | Per-box `%T` of one `.d.ts` object boxed as two interface types (F159) | `var a any = el; var b any = dom.Node(el)` → `dom.Node dom.Node` | User decision (PR #354): a per-box tag needs a wrapper that breaks `==` and DOM calls; kept as a known limitation, ledger entry marked deferred |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01): `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11) and `.probes/specials.mjs` (`compileDir` + `runJs` with the `web-packages.test.js` host globals: `plainObj`, `plainList`, frozen object, cross-origin proxy). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `go-type-spelling`
| Area | GoFront → Go | Evidence |
|---|---|---|
| grouped fields in type arg (F26) | `main.Box[struct { X, Y int }]` (all targets) → `main.Box[struct { X int; Y int }]` | b1 L26 |
| anonymous interface type arg (F27) | empty line (all targets) → `main.Box[interface { M() int }]` | b1 L27 |
| nil assertion to empty interface (F51) | `interface conversion: interface {} is nil, not main.B` (all targets) → `interface is nil, not main.B` | b1 L51 |
| user name containing `__L1` (F76) | `main.Q__L1` then `main.Q__L2` → `main.Q__L1` twice | b2 L76 |
| stdlib type via alias import (F90) | `mid.Mk()` returning `b.Buffer` → empty (all targets) → `bytes.Buffer`; `json.Number("1")` → `jsonrt.Number` → `json.Number` | b2 L90a/L90b |
| defined func type in `any` (F112) | `%T` of `GF[int]` / `F` in `any` → empty (all targets) → `main.GF[int]`, `main.F` | b3 L112 |

### Root `fmt-json-candidates`
| Area | GoFront → Go | Evidence |
|---|---|---|
| local type in generic body (F71) | `fmt.Printf("%v %T", Q{v}, Q{v})` in `g[T]` → `<nil> ` (all targets) → `{5} main.Q[int]` (ledger's expected `main.Q` was wrong: Go prints the instantiated name) | b2 L71 |
| dependency types via `any`/`error` (F88) | `sub.New()` / `sub.Fail2()` → `<nil>` and ` boom` → `sub.Impl {3}`, `sub.myErr boom` | b2 L88 |
| collision-renamed type in `any` (F89) | `json.Marshal(any(b.Box{V: 4}))` → `json: unsupported type: unsupported dynamic type` → `{"V":4}` | b2 L89 |
| dot-import vs own unexported type (F59) | `json.Marshal(NewBox())` → `internal error in the generated Go` (`Unknown type 'util.box'`) → `{"N":1}` | b2 L59 |
| `both` value-embedded scalar `*Num.MarshalJSON` (F120) | `json.Marshal(&o)` → `internal error in the generated Go … cannot take the address of a field … in a both package` → Go prints `7` | specials L120, scratch `go run` |

### Root `dts-fmt-desc`
| Area | GoFront → want | Evidence |
|---|---|---|
| `%s`/`%d` of `.d.ts` object (F158) | `%!s(unknown)\|%!d(unknown)` → `toString()` text for `%s`, Go's bad-verb form with the type for `%d` | specials L158 |
| `%p` of `.d.ts` slice in `any` (F160) | `%!p(…)` → a pointer (`0x…`) | specials L160 |
| slice of cross-origin/frozen objects in `any` (F161) | `<nil>` → `[[object] [object Frozen]]` | specials L161 |
| nested composites (F162) | `[]map[string]Plain` in `any` → `[[object Object]]`; `struct{ L []Plain }` in `any` → `<nil>` → `[map[k:[object Plain]]]`, `{[[object Plain]]}` | specials L162 |
| deferred (F159) | `dom.Node dom.Node` vs Go-like `dom.Element dom.Node` | specials L159 |

---

## Approach

### 1. Architecture & Design Decisions
- **One spelling.** `goTypeSpelling(type)` in `src/backend/shared/fmt-types.js` produces Go's `%T` text: struct fields one per declaration (`struct { X int; Y int }`), interface method sets (`interface { M() int }`), generic instances with spelled type args, defined func types, stdlib types under their import path's last element (not the mangled `jsonrt`/alias name). JS `__dtn`/fmt tables and the `wasm` fmt lookup both call it. `LOCAL_TYPE_SUFFIX` becomes `/__L\d+$/` on the generated suffix only.
- **Nil interface assertions.** `__tafail` and the `wasm` assertion failure path take an `isIface` flag: a nil operand asserted to any interface target reports `interface is nil, not T`.
- **Candidates.** `candidateTypes` walks every unit linked into the program (not only units that import `fmt`), includes local types of generic bodies per instantiation, and `spellableNamed` (fmt and JSON) accepts collision-renamed (`$$`) and dot-import-shadowed types by emitting their qualified Go spelling through the type's declaring package. For `both` packages, a JSON codec of a value-embedded scalar with a pointer-receiver `MarshalJSON` calls it on a temporary copy (Go semantics for an addressable `&o`: `o.Num` is addressable through `&o`, so the codec takes the field address via the parent struct pointer instead of the scalar interior).
- **`.d.ts` in fmt.** `stdlib/internal/fmtrt` gets a `KHost` descriptor: `%v`/`%s` use `toString()` guarded by `__xo` (cross-origin → `[object]`), `%p` uses `__pid`, `%d` reports Go's bad-verb form with the host type name; composite descriptors recurse into elements of `.d.ts` element type even when the outer value is boxed in `any`.

### 2. Invariants & Safety Bounds
- `fmt` output for Go-only programs unchanged except the listed rows.
- No property reads on cross-origin objects.

### 3. Edge Cases & Error Handling
- Two instantiations of one generic local type print distinct `%T` (`main.Q[int]`, `main.Q[string]`).
- A dependency type that is unexported (`sub.myErr`) still prints with its package qualifier, as Go does.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: One Go spelling for runtime type names (root `go-type-spelling`)
- [ ] Task 1.1: `goTypeSpelling` for structs, interfaces, generic instances and defined func types; JS and wasm fmt use it (F26, F27, F112)
  - Files: `src/backend/shared/fmt-types.js`, `src/lower/fmt-formatters.js`
  - Test: `test/unit/builtins/fmt-verbs.test.js` — F26, F27, F112 on all targets
  - Done when: Go's `%T` text everywhere
- [ ] Task 1.2: Stdlib types spelled by import path; anchored local-type suffix (F90, F76)
  - Files: `src/backend/shared/fmt-types.js`, `src/typechecker/types.js`
  - Test: `test/unit/compiler/pkg-collisions.test.js` — F90 (both forms), F76
  - Done when: `bytes.Buffer`, `json.Number`, `main.Q__L1` twice
- [ ] Task 1.3: Nil operand asserted to any interface target panics with `interface is nil` (F51)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`, `src/backend/wasm/emit-builtins.js`
  - Test: `test/unit/types/any-assertion.test.js` — F51 on all targets
  - Done when: Go's panic text

### Phase 2: Complete fmt and JSON candidate types (root `fmt-json-candidates`)
- [ ] Task 2.1: Candidates include local types of generic bodies and types of every linked unit (F71, F88)
  - Files: `src/lower/fmt-formatters.js`
  - Test: `test/unit/builtins/fmt-verbs.test.js` — F71 (`{5} main.Q[int]`), F88 multi-package on all targets
  - Done when: both match
- [ ] Task 2.2: `spellableNamed` (fmt and JSON) handles collision-renamed and dot-import-shadowed types (F89, F59)
  - Files: `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`
  - Test: `test/unit/builtins/json.test.js` — F89 (`{"V":4} <nil>`), F59 (`{"N":1}`) on all targets
  - Done when: both match, no internal error
- [ ] Task 2.3: `both` JSON codec for value-embedded scalars with pointer `MarshalJSON` (F120)
  - Files: `src/lower/json-codecs.js`
  - Test: same file — F120 under `//gofront:target both` prints `7` (Go's output)
  - Done when: no internal error in generated Go

### Phase 3: `.d.ts` values in fmt (root `dts-fmt-desc`)
- [ ] Task 3.1: `KHost` descriptor for `%v`/`%s`/`%d`/`%p` (F158, F160)
  - Files: `stdlib/fmt/print.go`, `stdlib/internal/fmtrt/fmtrt.go` (descriptor kinds), `src/backend/js/index.js` (`fmt_host_value`)
  - Test: `test/unit/compiler/web-packages.test.js` — F158, F160
  - Done when: `toString()` text and a `0x` pointer
- [ ] Task 3.2: Boxed composites of `.d.ts` elements recurse with host descriptors, cross-origin safe (F161, F162)
  - Files: `stdlib/fmt/print.go`, `src/lower/fmt-formatters.js`
  - Test: same file — F161, F162 (all six nested forms)
  - Done when: Go-style element output, no `<nil>`
