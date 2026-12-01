# JS Dynamic Type Identity & Map Keys — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #278, #289 (codegen-fixes P3), #330, #340, #341, #345, #353. Siblings of [js-codegen-semantics-plan.md](js-codegen-semantics-plan.md) (shares `src/backend/js/{expressions,type-info,runtime}.js`; land this plan's Phase 1 first). Follow-ups F116/F117 were deferred by the user on PR #341 and are now scheduled by the user's 2026-12-01 "all follow-ups" decision.  
**Release note:** Values held in an `any` now keep their exact Go type in JavaScript output, so comparisons, type switches, type assertions and map keys behave as in Go for complex numbers, named pointer types, generic types and anonymous struct or interface type arguments. Maps keyed by `any`, arrays or structs no longer merge distinct keys or crash on a key that refers to itself.

---

## Goal

In the JS backend a value boxed in `any` has no single dynamic type identity: equality (`__ifeq`), hashing (`__ik`/`__sk`/`__ikt`), assertions/type switches (`_typeCheckExpr`, `_dynTypeCheck`, `__ity`) and type tags (`_dynTypeTag`, `_dynTypeStr`, `_genericMapTag`) each infer it from the JS shape (`{re, im}`, `Array.isArray`, `constructor`) plus ad-hoc tags (`__t`, `__v`, `__nilp`, `__tz`). Where shapes coincide (complex64/complex128/`struct{re, im float64}`, nil pointers of different instantiations, named pointer vs `nil`, arrays vs their joined string) the decisions disagree with Go and with `wasm`, which already matches Go on every probe below. Give every boxed value one canonical Go type key computed at compile time and carried at run time where the JS shape is ambiguous, and route equality, hashing, assertions and type switches through it.

**Done means:**
- Every F-row below prints Go's output on `js` and `both` (and stays correct on `wasm`) via `assertOutput` in `test/unit/types/dynamic-types.test.js` (tags/assertions/equality) and `test/unit/wasm/map-keys.test.js` + `test/unit/language/value-semantics.test.js` (map keys, run on all targets).
- Sibling probes S-key2/S-key4/S-key5 (map key collisions) and every control row stay as in Go.
- `node test/perf/bundle-size.js` stays within its ceilings (no new helper on programs that never box an ambiguous value).
- `npm test`, `npm run check`, `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `js-dyn-type-key`: one compile-time type key (`_dynTypeStr` successor) for every Go type incl. substituted type parameters, anonymous struct/interface type args, complex64, named pointers; runtime tag on boxing where the JS value shape is ambiguous | F48, F108, F110, F116, F117, F129, F131–F136 | |
| **In scope: core** | Root `js-iface-eq`: `__ifeq`/`__equal` decide by (type key, value): NaN complex never equal, uncomparable dynamic types panic | F49, F114, F129, F133–F135 | |
| **In scope: core** | Root `js-map-key-encoding`: `__ik`/`__sk`/`__ikt`/`__kd` encode a key as (type key, value), recursively for arrays/structs, identity for pointers, through type-parameter maps too; decode restores the key | F25, F73, F83, F111, F151, F153, F154, S-key2, S-key4, S-key5 | |
| **In scope: target-specific (`js`, `both`)** | JS backend only; `wasm` already keys by runtime type descriptors | all rows | |
| **Excluded: runtime / platform** | Sized numbers in an `any` (`any(int8(1)) == any(1)` is `true` on JS) | documented in `docs/go-compatibility.md` (Sized numbers in an `any`) | Tagging every boxed number would allocate on every `any` conversion; documented restriction kept |
| **Excluded: deferred** | `.d.ts` values' per-box fmt tag (F159) | `var a any = el; var b any = dom.Node(el)` | Owned by [type-names-fmt-json-plan.md](type-names-fmt-json-plan.md) Excluded row (user decision PR #354) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) through `.probes/harness.mjs` (`runProgram` from `test/unit/helpers.js` on `js`, `both`, `wasm`, plus `go run` with Go 1.26.11). F-IDs are `plans/follow-ups.md` line numbers at that commit.

### Root `js-dyn-type-key` — type key and boxing tags
Root: `_dynTypeStr` (`src/backend/js/type-info.js:591`) maps every unnamed interface to `"interface {}"` and `_genericMapTag` (`:453`) has no `struct`/`interface` cases; `mentionsTypeParam` (`src/lower/gen-types.js:74`) does not recurse into struct/interface type args, so open generic args stay literal (`"GF[struct{a T}]"`). `_dynTypeTag` (`:529`) leaves named pointer types and complex64 untagged, and `_structPtrClass` (`src/backend/js/expressions.js:970`) erases generic args on nil struct pointers.

| Area | Finding (got → Go) | Evidence |
|---|---|---|
| complex64 in `any` (F48) | `var a complex64 = 1+2i; var b any = complex128(1+2i); a == b` → js/both `true`, Go `false` (`%T` already `complex64`) | b1 L48 |
| type switch complex vs struct (F108) | `case complex128/complex64/struct{ re, im float64 }` → js/both `c128 c128 c128`, Go `c128 c64 reim` | b2 L108 |
| generic defined slice tag (F110) | `ags.(GS[string])` on `GS[int]` → js/both `true`, Go `false` | b2 L110 |
| anon struct type arg (F116) | `GF[struct{ a T }]` checks → js/both `false false true true`, Go `true false true false` | b3 L116 |
| anon interface type arg (F117) | `GF[interface{ Foo() int }]` vs `GF[interface{ Bar() string }]` → js/both `true true true true`, Go `true true false false` | b3 L117 |
| boxed named complex (F129) | `any(MyC(1+2i)) == any(MyC(1+2i))` → js/both `false`, Go `true` | b3 L129 |
| generic alias zero value (F131) | `v, ok := orig.(GAlias[int])` → js/both `ReferenceError: GAlias is not defined`, Go `true 10` (`zeroValueForTypeNode`, `expressions.js:3664`) | b3 L131 |
| `x.(*T)` (F132) | `assertPtrT[Box](any(&Box{1}))` → js/both `false`, Go `true` | b3 L132 |
| generic named non-struct (F133) | `any(IntM[int](7)) == any(IntM[string](7))` → js/both `true`, Go `false` | b3 L133 |
| nil generic struct ptrs (F134) | `any((*Wrap[int])(nil)) == any((*Wrap[string])(nil))` → js/both `true`, Go `false` | b3 L134 |
| typed nil named pointer (F135) | `type IntPtr *int; any(np) == nil` → js/both `true`, Go `false` | b3 L135 |
| `*[]T` assertion (F136) | `assertSlicePtr[Box](boxAny(Box{1}))` → js/both `false`, Go `true` | b3 L136 |
| generic array assertion (F106) | `*p, ok = x.(V)` with `V=[2]int`, `x="nope"`/`123` → js/both `true true`, Go `false false` (`__ity`, `runtime.js:565`) | b2 L106 |
| controls | named slice/map type switch, `*int` vs `*MyInt`, `[2]int8` vs `[2]int`, `G[int]` vs `G[string]` structs, `func()` vs `F` | sib S-dyn1..S-dyn5 all match Go |

### Root `js-iface-eq` — `__ifeq`
Root: `HELPER_IFEQ` (`src/backend/js/runtime.js:1128`) returns `true` on `a === b` before any value rule, and for unrecognised shapes returns `false` instead of panicking on uncomparable dynamic types.

| Area | Finding | Evidence |
|---|---|---|
| NaN complex (F49) | `na == na, na == nan, nan == na` → js/both `true true true`, Go `false false false` | b1 L49 |
| uncomparable func in `any` (F114) | `a1 == a2` for nil `GF[int]` → js/both `true`, Go panic `comparing uncomparable type main.GF[int]` | b3 L114 |

### Root `js-map-key-encoding` — `__ik` / `__sk` / `__ikt` / `__kd`
Root: `__ik` (`runtime.js:1036`) keys an array by `"" + k` (joined elements, no type), a struct by `JSON.stringify` (`__sk`, `:997`, no type, recursive so cycles overflow), numbers by `typeof` only; `__ikt` (`:1071`) bypasses encoding for non-interface type-parameter keys (array keys by identity) and does not encode `any`-typed keys; `__kd` decodes complex keys as `NaN`.

| Area | Finding | Evidence |
|---|---|---|
| embedded vs named field struct keys (F25) | `struct{ P }` vs `struct{ P P }` keys → js/both `20 20 1`, Go `10 20 2` | b1 L25 |
| complex map key print (F73) | `fmt.Println(map[C]int{3: 1})` → js/both `map[(NaN+NaNi):1]`, Go `map[(3+0i):1]` | b2 L73 |
| type-param map array key (F83) | `put(m, [2]int{1,2}, 4); m[[2]int{1,2}]` → js/both `0 1`, Go `4 1` | b2 L83 |
| unhashable defined func key (F111) | `m[af] = 1` for nil `F` → js/both no panic, Go `hash of unhashable type main.F` | b3 L111 |
| `maps.Clone` of `map[any]` (F151) | `{1: 1, "1": 2}` cloned → js/both `1 0 1`, Go `2 1 2`; cross-origin key → `SecurityError` | b3 L151, specials L151x |
| array vs string key (F153) | `m[[2]int{1,2}]`, `m["1,2"]` → js/both len `1`, Go `2` | b3 L153 |
| cyclic struct key (F154) | `m[*n]` with `n.P = n` → js/both `Maximum call stack size exceeded`, Go `1` | b3 L154 |
| `[2]any` order (S-key2) | `[2]any{1,"1"}` vs `{"1",1}` → js/both len `1`, Go `2` | sib S-key2 |
| `[1]string` vs `"a"` vs `[1]any` (S-key4) | js/both len `1`, Go `3` | sib S-key4 |
| distinct struct types (S-key5) | `A{1}`, `B{1}`, `struct{X int}{1}` → js/both len `2`, Go `3` | sib S-key5 |
| controls | `1`, `MyInt(1)`, `int8(1)` keys (3); `K{0}` vs `K{-0}` (1) | sib S-key1, S-key3 |

---

## Approach

### 1. Architecture & Design Decisions
- **One key function.** Replace `_dynTypeStr`/`_genericMapTag` with `dynTypeKey(type, env)` in `src/backend/js/type-info.js`: Go's `%T` spelling (package-qualified, grouped fields expanded, interface method sets sorted, `byte`/`rune`/`any` canonicalised) with type parameters substituted from the generic env (`__tz` factories carry their key). `mentionsTypeParam` (`src/lower/gen-types.js`) recurses into struct fields and interface methods.
- **Tag only ambiguous shapes.** `_dynTypeTag` adds `__t` when boxing complex64, named complex, named pointer (including typed nil, via the existing `__nilp` sentinel object carrying `__t`), generic named non-struct and nil generic struct pointers. Struct classes already carry a static key; their generic instances get it from `__tz`.
- **Assertions and switches** compare the operand's runtime key with `dynTypeKey(target)`; `__ity` checks array length and element key; comma-ok zero values come from the resolved type, never the alias name.
- **Equality.** `__ifeq(a, b)`: keys differ → `false`; key names an uncomparable type → panic with Go's text; complex compares parts (NaN ≠ NaN); then value rules. Drop the leading `a === b` shortcut for keyed complex/float values only (keep it for objects with identity semantics).
- **Map keys.** `__ik(k, keyType)` returns `"\u0001" + key + ":" + encode(v)`, where `encode` recurses over arrays/struct fields with their static element keys, encodes pointers and cross-origin objects by `__pid` identity (cycles stop at pointers), floats via `Object.is` normalisation (`-0` → `0`), NaN by a fresh id. `__ikt` always encodes (type-param keys pass the instantiated key type). `__kd` decodes from the recorded key table for complex and composite keys.

### 2. Invariants & Safety Bounds
- `wasm` output must not change (all its probes already match Go).
- No tag/allocation added on the hot path for `int`/`float64`/`string`/`bool` boxing or for struct-class values.
- Map iteration order and `fmt` map printing (sorted keys) unchanged except where keys were previously merged.

### 3. Edge Cases & Error Handling
- Cross-origin windows: identity only (`__xo`), never read properties.
- Interface-typed key holding an uncomparable value: Go panics at insert (`hash of unhashable type`), keep that path.
- Typed nil vs untyped nil: `any((*T)(nil)) != nil`, `any(np) != nil` for named pointer.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: One dynamic type key for boxed values (root `js-dyn-type-key`)
- [ ] Task 1.1: `dynTypeKey(type, env)` replaces `_dynTypeStr`/`_genericMapTag`; `mentionsTypeParam` recurses into struct/interface (F110, F116, F117, F136)
  - Files: `src/backend/js/type-info.js`, `src/lower/gen-types.js`
  - Test: `test/unit/types/dynamic-types.test.js` — F110, F116, F117, F136 programs fail first on js/both
  - Done when: those four print Go's output on js/both and wasm is unchanged
- [ ] Task 1.2: Tag ambiguous boxed shapes in `_dynTypeTag` / `_structPtrClass` (complex64, named complex, named pointer incl. typed nil, generic named non-struct, nil generic struct pointer) (F48, F133, F134, F135)
  - Files: `src/backend/js/type-info.js`, `src/backend/js/expressions.js`
  - Test: same file — F48, F133, F134, F135
  - Done when: equality and `%T` of those values match Go on js/both; S-dyn controls unchanged
- [ ] Task 1.3: Assertions, type switches and `__ity` compare runtime keys; comma-ok zero of generic aliases resolves the aliased type (F106, F108, F131, F132)
  - Files: `src/backend/js/expressions.js` (`_typeCheckExpr`, `zeroValueForTypeNode`), `src/backend/js/runtime.js` (`__ity`)
  - Test: same file — F106, F108, F131, F132
  - Done when: all four match Go on js/both

### Phase 2: Interface equality by type key (root `js-iface-eq`)
- [ ] Task 2.1: `__ifeq` decides by (key, value): NaN complex unequal, keyed values compared by key first (F49, F129)
  - Files: `src/backend/js/runtime.js`
  - Test: `test/unit/types/dynamic-types.test.js` — F49, F129, plus F133–F135 re-asserted through `==` and `!=`
  - Done when: matches Go on js/both
- [ ] Task 2.2: Uncomparable dynamic types panic in `==` and hashing; defined func types (plain and generic) marked uncomparable/unhashable at declaration (`_genUnhashableMark`, `src/backend/js/index.js:847`) (F111, F114)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/index.js`
  - Test: same file — F111 (`hash of unhashable type main.F`), F114 (`comparing uncomparable type main.GF[int]`) under `recover()`
  - Done when: panic texts match Go on js/both

### Phase 3: Map keys encode type and value (root `js-map-key-encoding`)
- [ ] Task 3.1: `__ik`/`__sk` encode (type key, value) recursively; arrays never joined; pointers and cross-origin objects by identity (F25, F153, S-key2, S-key4, S-key5)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js` (pass static key type to `__ik`)
  - Test: `test/unit/wasm/map-keys.test.js` (all targets) — F25, F153, S-key2, S-key4, S-key5
  - Done when: all print Go's lengths/values; S-key1/S-key3 controls unchanged
- [ ] Task 3.2: Type-parameter maps always encode through `__ikt` with the instantiated key type, including `any` keys and cross-origin windows (F83, F151)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/type-info.js`
  - Test: same file — F83, F151 (and `maps.Clone` of a cross-origin key under `runJs` host globals in `test/unit/compiler/web-packages.test.js`)
  - Done when: `4 1`, `2 1 2`, and cross-origin clone length `1`
- [ ] Task 3.3: Key decoding restores complex and composite keys; struct encoding stops at pointer fields so cycles terminate (F73, F154)
  - Files: `src/backend/js/runtime.js`
  - Test: same file — F73 (`map[(3+0i):1]`), F154 (`1`)
  - Done when: both match Go on js/both
