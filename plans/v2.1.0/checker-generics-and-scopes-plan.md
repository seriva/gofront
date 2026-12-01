# Checker: Scopes, Method Sets & Generics — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #253, #258, #259, #264, #289, #290, #297, #299, #318, #329, #338, #339, #340, #342, #343, #348, #349. Phase 5 reverses the 2.0.0 rule that rejected function-local generic types (pre-release-fixes Task 1.2): Go 1.26 accepts them (probe below). Also unblocks F113, listed in [wasm-backend-fixes-plan.md](wasm-backend-fixes-plan.md) Related.  
**Release note:** The compiler now follows Go's scope rules for names that shadow types, imports and packages, enforces every kind of type-parameter constraint, and accepts more valid generic code: renamed receiver type parameters, constraint methods inside generic methods, instantiated generic aliases as conversions, and generic types declared inside functions. Code that used a variable or constant as if it were the type it shadows is now a compile error, as in Go.

---

## Goal

Close the checker gaps where GoFront accepts invalid Go or rejects valid Go around names, scopes, method sets and generics. Each root is one decision made in one checker helper; fix it there so every caller agrees.

**Done means:**
- Every invalid-Go row fails with Go's diagnostic substring (`assertErrorContains`) in `test/unit/types/shadowing.test.js`, `test/unit/types/generics.test.js`, `test/unit/types/checks.test.js`, `test/unit/types/embedding.test.js`; every valid-Go row prints Go's output on `js`, `both`, `wasm` via `assertOutput`.
- Conformance fixtures for each root added to `test/unit/types/conformance.test.js` with `npm run conformance:go` reporting 0 new baseline lines.
- `npm test`, `npm run check` (examples type-check), `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `type-name-scope`: a type-position name resolves through the scope chain; a nearer value binding makes it "not a type" (`resolveTypeNode`, `src/typechecker/resolve.js:288`; lowering mirror `isTypeRef`, `src/lower/local-types.js:428`; package-level array-length folding `_foldArrayLen` `resolve.js:637` / `_constConversionTarget` `constants.js:419`) | F12, F81, F93, F101, S-name1, S-name2, S-name3 | |
| **In scope: core** | Root `package-file-scope`: package-level declarations vs file-scoped imports, predeclared `error` in selectors, type-parameter constraints | F58, F62, F82, F121 | |
| **In scope: core** | Root `method-sets-identity`: promotion through local/anonymous structs, interfaces embedding `interface{}`, defined pointer identity | F13, F50, F52, F119 | |
| **In scope: core** | Root `constraint-satisfaction`: one type-set based `satisfies` for every constraint kind and every type argument kind (incl. type parameters); receiver type parameters bind with their constraints | F18, F75, F138, F139, F141, F142 | |
| **In scope: core** | Root `generic-expr-forms`: instantiated generic aliases as expressions; type-parameter conversions on every target; function-local generic types | F15, F104, L113-local-generics (new) | |
| **Excluded: runtime / platform** | `chan` types in constraints or parameters | `func f(s chan int)` | No goroutines/channels (no-runtime principle); parser keeps its clear error |
| **Excluded: deferred** | Diagnostic wording for these errors beyond the Go substring | `in call to G, T (type U) does not satisfy I (missing method M)` full text | Owned by [diagnostic-text-2-plan.md](diagnostic-text-2-plan.md) |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01) via `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + `go run`, Go 1.26.11). "accepted" = all three GoFront targets compile. F-IDs are `plans/follow-ups.md` line numbers at that commit; S-rows are new sibling probes.

### Root `type-name-scope`
Root: `resolveTypeNode` `TypeName` consults the scope only for `typeParam`/`aliasArg` bindings, then falls through to `BASIC_TYPES` and package types, so a nearer variable, constant or function of the same name never shadows the type.

| Area | Finding (GoFront → Go) | Evidence |
|---|---|---|
| type switch case (F12) | `int := 1; switch any(1).(type) { case int: }` accepted → `int (local variable) is not a type` | b1 L12 |
| var decl (F81) | `int32 := 1; var x int32 = 2` prints `2 1` → `int32 (local variable) is not a type` | b2 L81 |
| switch-init shadow, lowering (F93) | `switch P := 5; v.(type) { case P: }` after a local `type P` elsewhere prints `1` → `P (local variable) is not a type` | b2 L93 |
| package-level func `int` in array length (F101) | `func int(x float64) float64; type A [int(5)]float64` accepted → `array length int(5) (value of type float64) must be constant` | b2 L101 |
| constant shadows type (S-name1) | `const int32 = 1; var x int32` accepted → `int32 (constant) is not a type` | sib S-name1 |
| local var shadows named type (S-name2) | `T := 1; var x T` accepted → `T (local variable) is not a type` | sib S-name2 |
| `string := "a"; []string{}` (S-name3) | accepted → `string (local variable) is not a type` | sib S-name3 |
| control | type param spelled `int` (F57) now prints `2.5` | b1 L57 |

### Root `package-file-scope`
| Area | Finding | Evidence |
|---|---|---|
| decl vs file import (F58) | `b.go: func strings()`, `a.go: import "strings"` compiles and prints `A` → `strings already declared through import of package strings` | b1 L58 |
| type named like import (F62) | `import "gofront/fetch"; type fetch int; func g(r fetch.Response)` → `'fetch' imported and not used` (`_useQualifiedTypeName`, `resolve.js:550`, looks the name up in `this.globals`) → 0 errors | b2 L62 |
| type param as constraint (F82) | `type Box[T T] struct{}` accepted → `cannot use a type parameter as constraint` | b2 L82 |
| `error.Error(err)` (F121) | `invalid use of error (built-in) in selector expression` (`expressions.js:1235`, before `_checkMethodExprSelector` `:1100`) → `boom` | b3 L121 |

### Root `method-sets-identity`
| Area | Finding | Evidence |
|---|---|---|
| local struct embedding package struct (F13) | `type Sub struct{ Base }` in `main`; `s.Get()` → `No field 'Get' on Sub` → `12` | b1 L13 |
| anonymous struct embedding (F119) | `var s struct{ Num }; s.Inc()` → `No field 'Inc' on struct{Num}` on js/both/wasm → `1` | b3 L119, b4 L119b |
| interface embedding `interface{}` (F50) | `type E interface { interface{} }; x.(E)` → `cannot use type E outside a type constraint` (`resolve.js:494`) → `1` | b1 L50 |
| distinct defined pointers (F52) | `type P1 *int; type P2 P1; var b P2 = a` accepted → `cannot use a (variable of pointer type P1) as P2 value` | b1 L52 |

### Root `constraint-satisfaction`
Root: `_checkConstraint` (`resolve.js:1739`) handles only `comparable`, `UnionConstraint` and interface constraints; a plain type constraint (`[T X]`, `[U []T]`) is never checked, and a type-parameter argument is not checked against the callee's type set (`_checkTypeArgConstraints`, `expressions.js:2386`). Receiver type parameters are bound by name from the type declaration, without their constraint (`b.V.Foo` fails) and without renaming (`Box[U]`).

| Area | Finding | Evidence |
|---|---|---|
| exact-type constraint on type (F138) | `type S[T any, U []T]; var x S[int, []string]` accepted → `[]string does not satisfy []int` | b3 L138 |
| non-interface constraint on func (F141) | `func Show[T X](v T); Show(Y(1))` accepted → `T (type Y) does not satisfy X` | b3 L141 |
| type-param arg vs type set (F142) | `IdA[T ~int]` called from `IdB[T ~string]` accepted → `T (type T) does not satisfy ~int` | b3 L142 |
| tp `==` mismatched type (F18) | `func f[T comparable](a T, b error) bool { return a == b }` accepted on js/both; wasm ICE `mismatched types int and error` → `mismatched types T and error` | b1 L18 |
| constraint methods in generic method (F139) | `func (b Box[T]) M() { b.V.Foo() }` with `T I` → `b.V.Foo undefined` → `foo` | b3 L139 |
| renamed receiver tp (F75) | `func (b Box[U]) M() U` → `Unknown type 'U'` → `3` | b2 L75 |
| controls | `G(u)` with `U any` vs `T I`; `Box[U]` with `U ~string` vs `T ~int` — both rejected as in Go | sib S-con1, S-con2 |

### Root `generic-expr-forms`
| Area | Finding | Evidence |
|---|---|---|
| alias instantiation conversion (F15) | `Alias[int](b)` → `Alias (type) is not an expression` → `{5}` | b1 L15 |
| nested instantiation type arg (F146) | moved 2026-12-01 to [parser-type-syntax-plan.md](parser-type-syntax-plan.md) Task 1.1 (same expr→type conversion as its bracket-list classifier; user decision in `/bs-plan review`) | b3 L146 |
| tp slice → `*[2]int` (F104) | `(*[2]int)(s)` with `S ~[]int` → js `2`; both/wasm `cannot convert []int (in S) to type *[2]int` → Go `2`. On `wasm`/`both`, `(*[N]T)(s)` is a documented restriction; the type-parameter form must give that same restriction error, not a bogus conversion error | b2 L104 |
| function-local generic type (new) | `func main() { type Box[T any] struct{ V T }; fmt.Println(Box[int]{3}) }` → all targets `function-local type cannot have type parameters` (`src/typechecker/index.js:1466`) → Go 1.26 `{3}` (also with `go 1.25` in `go.mod`) | b4 L113b, scratch `go run` |
| local generic func type shadowing (F113) | blocked by the row above (now rejected at the declaration); after Phase 5 must print `false true false` on every target | b3 L113 |

---

## Approach

### 1. Architecture & Design Decisions
- **Scope-first type names.** `resolveTypeNode` looks the name up in the scope chain first; if the nearest binding is a value (var, const, func, package-level func), report `X (local variable|constant|value) is not a type` (Go's text). `isTypeRef` in `src/lower/local-types.js` uses the checker's resolved binding instead of re-deriving it. Package-level array lengths fold after package `func`/`var` names are bound.
- **File scope.** `addDefinitions` (`src/typechecker/index.js:219`) records file-scoped import names per file and rejects a package-level declaration of the same name (`… already declared through import of package …`); `_useQualifiedTypeName` resolves the qualifier through the file's imports before globals. The built-in selector check exempts `error` when the selector names a method of `error`. A type-parameter constraint that is itself a type parameter is rejected at declaration.
- **Method sets.** Method promotion uses `promotedFieldDepth` (`src/typechecker/types.js:1140`) for every struct type, local or anonymous (today it is only consulted for package-level named structs). Interface embedding of an empty interface is not a constraint element. Assignability between distinct defined pointer types requires identical types.
- **Constraints.** New `typeSet(constraint)` returns `{ methods, terms | all, comparable }`; `satisfies(typeArg, constraint)` checks every constraint kind, and for a type-parameter argument checks `typeSet(arg.constraint) ⊆ typeSet(constraint)`. `_checkConstraint`, `_checkTypeArgConstraint` (`resolve.js:1066`) and `_checkTypeArgConstraints` call it. Method receivers bind their own type-parameter names to the declared type's parameters positionally, with the declared constraints. `==` between a type parameter and a different type reports mismatched types before backend monomorphisation.
- **Generic expressions.** Instantiation expressions are accepted wherever a conversion or type argument is, including aliases (nested instantiations as type arguments: parser-type-syntax Task 1.1). Function-local generic types are allowed: the checker scopes them like local types; JS emits a local class factory; `wasm` monomorphises them inside the enclosing function (shares the function-scoped instance mechanism of wasm-backend-fixes Phase 1 Task 1.2, so that task lands first).

### 2. Invariants & Safety Bounds
- `example/` and `stdlib/` still type-check (run by `npm run check`).
- No new acceptance of invalid Go: every relaxation (F13, F15, F50, F75, F119, F121, F139, local generics) has a Go-run control.

### 3. Edge Cases & Error Handling
- A local variable shadowing a type inside a generic body that also uses the type parameter of the same spelling.
- Dot-imported names vs package-level declarations (keep pre-release-fixes P3 identity rules).
- Local generic types capturing outer type parameters (`func g[T any]() { type L[U any] struct{ t T; u U } }`).

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01).

### Phase 1: Type names resolve through scope (root `type-name-scope`)
- [ ] Task 1.1: `resolveTypeNode` reports a nearer value binding as "not a type" (F12, F81, S-name1, S-name2, S-name3)
  - Files: `src/typechecker/resolve.js`
  - Test: `test/unit/types/shadowing.test.js` — five rejected programs with Go's substrings; F57 control prints `2.5`
  - Done when: all five rejected, `example/` still checks
- [ ] Task 1.2: `isTypeRef` uses the checker binding (F93)
  - Files: `src/lower/local-types.js`
  - Test: same file — F93 rejected
  - Done when: `P (local variable) is not a type`
- [ ] Task 1.3: Package-level array lengths fold with package names bound (F101)
  - Files: `src/typechecker/resolve.js`, `src/typechecker/constants.js`
  - Test: `test/unit/types/array-length.test.js` — F101
  - Done when: rejected with `must be constant`

### Phase 2: Package and file scope (root `package-file-scope`)
- [ ] Task 2.1: Reject package declarations that collide with a file's import name; resolve qualified type names through file imports (F58, F62)
  - Files: `src/typechecker/index.js`, `src/typechecker/resolve.js`
  - Test: `test/unit/compiler/imports.test.js` — F58 (two files), F62 (`0 errors`)
  - Done when: F58 reports `already declared through import`, F62 compiles
- [ ] Task 2.2: `error.Error` method expression; reject a type parameter as constraint (F121, F82)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`
  - Test: `test/unit/types/generics.test.js` — F121 prints `boom` on all targets, F82 rejected
  - Done when: both match Go

### Phase 3: Method sets and identity (root `method-sets-identity`)
- [ ] Task 3.1: Promotion through local and anonymous structs (F13, F119)
  - Files: `src/typechecker/types.js`, `src/typechecker/expressions.js`
  - Test: `test/unit/types/embedding.test.js` — F13 (`12`), F119 (`1`) on all targets
  - Done when: both run on js/both/wasm
- [ ] Task 3.2: Interfaces embedding `interface{}` are ordinary interfaces; distinct defined pointer types are not assignable (F50, F52)
  - Files: `src/typechecker/resolve.js`, `src/typechecker/assignability.js`
  - Test: `test/unit/types/identity.test.js` — F50 prints `1`, F52 rejected
  - Done when: both match Go

### Phase 4: One constraint-satisfaction rule (root `constraint-satisfaction`)
- [ ] Task 4.1: `typeSet` + `satisfies` for every constraint kind (F138, F141)
  - Files: `src/typechecker/resolve.js`
  - Test: `test/unit/types/generics.test.js` — F138, F141 rejected; S-con1/S-con2 controls still rejected
  - Done when: Go's `does not satisfy` substrings
- [ ] Task 4.2: Type-parameter arguments checked by type-set inclusion; `==` with a mismatched operand rejected at the generic definition (F142, F18)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/assignability.js`
  - Test: same file — F142, F18 (no wasm ICE)
  - Done when: both rejected with Go's text on every target
- [ ] Task 4.3: Receiver type parameters bind positionally with their constraints (F75, F139)
  - Files: `src/typechecker/index.js` (method collection), `src/typechecker/resolve.js`
  - Test: same file — F75 (`3`), F139 (`foo`) on all targets
  - Done when: both run

### Phase 5: Generic expression forms and local generic types (root `generic-expr-forms`)
- [ ] Task 5.1: Instantiated aliases as conversion/type-argument expressions (F15)
  - Files: `src/typechecker/expressions.js`, `src/typechecker/resolve.js`
  - Test: `test/unit/types/generics.test.js` — F15 (`{5}`) on all targets
  - Done when: it runs
- [ ] Task 5.2: Type-parameter slice → array-pointer conversion: accepted on js, the documented `wasm`/`both` restriction error otherwise (F104)
  - Files: `src/typechecker/expressions.js` (`_checkConversionValidity`)
  - Test: `test/unit/types/pointers.test.js` — F104 js `2`; both/wasm error names the `(*[N]T)(s)` restriction
  - Done when: matches the non-generic behaviour on each target
- [ ] Task 5.3: Allow function-local generic types in the checker and JS backend; update the 2.0 docs/changelog wording that called the old rejection Go-like
  - Files: `src/typechecker/index.js`, `src/backend/js/index.js`, `docs/go-compatibility.md`
  - Test: `test/unit/language/local-types.test.js` — struct, slice and alias local generics, capture of an outer type param; js/both outputs; former rejection test inverted
  - Done when: js/both print Go's output
- [ ] Task 5.4: `wasm` local generic types via function-scoped monomorphisation (F113)
  - Files: `src/backend/wasm/monomorph.js`, `src/lower/local-types.js`
  - Test: same file — all Task 5.3 programs plus F113 on `wasm`
  - Done when: `false true false` and Task 5.3 outputs on wasm, valid module
