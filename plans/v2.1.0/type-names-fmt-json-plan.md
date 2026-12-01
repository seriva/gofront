# Type Names in `fmt`, `%T`, Panics & JSON — Design Plan

**Version:** v2.1.0  
**Status:** Draft  
**Base branch:** main  
**Related:** Scheduled from `plans/follow-ups.md` on 2026-12-01 (`/bs-plan follow-ups`, all clusters scheduled by user). Origin PRs #278 (wasm-struct-types P2), #289, #299 (package-scope P3), #329, #335, #341, #342, #354. Run after [js-dynamic-types-plan.md](js-dynamic-types-plan.md) Phase 1 (both plans touch `src/backend/js/expressions.js`). Its `dynTypeKey` (`src/backend/js/type-info.js`) is the JS runtime identity key: it keeps mangled names (`$$`, `__L<n>`) on purpose, so it is not this plan's display speller and is not changed here. Reviewed 2026-12-01 (`/bs-plan review`): user decisions F120 → clear compile error on `wasm`/`both`; root `json-embedded-nonstruct` added.  
**Release note:** `%T`, `%v`, panic messages and JSON errors now name types exactly as Go does in many more cases, including anonymous struct and interface types, local types in generic functions, defined function types, `bytes.Buffer`, and another package's types held in an `any` or `error`. `encoding/json` now encodes and decodes embedded fields of non-struct type and handles types that two packages both declare, and browser objects print with `%s`, `%d` and `%p` and inside nested slices and maps.

---

## Goal

Every place that prints a Go type name — `%T`, `%v` of structs, panic text, `fmt` lookup tables and JSON codecs and errors — must agree with Go's spelling and must find every type that can reach it at run time, including types declared in generic bodies, other packages, the Go-source stdlib and `.d.ts` files. JSON codecs must see the fields Go sees.

**Done means:**
- Every `Verified Gaps` row (repros and listed siblings) prints Go's output on `js`, `both`, `wasm` via `assertOutput` / `allTargets` in `test/unit/builtins/fmt-verbs.test.js`, `test/unit/builtins/json.test.js`, `test/unit/compiler/pkg-collisions.test.js`, `test/unit/types/any-assertion.test.js`, `test/unit/wasm/fmt-any.test.js`; `.d.ts` rows pass under host globals in `test/unit/compiler/web-packages.test.js`. Every control row stays as in Go.
- F120: `js` prints `7`; `both`/`wasm` reject `json.Marshal(&o)` with `assertErrorContains(…, "promoted from a value-embedded scalar")` instead of `internal error in the generated Go`; `docs/hybrid-wasm.md` lists the `json` case.
- `node test/perf/bundle-size.js` within ceilings (fmt lookup tables grow only for programs that need the new types).
- `npm test`, `npm run check` (incl. the Sentrux layer rule: `src/lower/` never imports `src/backend/`), `npm run test:e2e` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Root `go-type-spelling`: one Go display speller (`goTypeName`, moved to `src/lower/go-type-name.js`; `src/backend/shared/fmt-types.js` re-exports it) used by fmt descriptors (`FmtGen.typeName`, `src/lower/fmt-formatters.js:271`), JSON errors (`JsonCodecGen.refl`, `src/lower/json-codecs.js:198`) and both backends; local-type names spelled from the recorded declared name, not by stripping `LOCAL_TYPE_SUFFIX` (`src/typechecker/types.js:1228`); internal stdlib types re-exported by alias spelled under the public package | F26, F27 (spelling), F76, F90 (`json.Number`), S-sp1..S-sp4 | |
| **In scope: core** | Root `nil-iface-assert`: "is the assertion target an interface" decided by the target's kind, not by a non-empty method list (`_typeAssertFailJs`, `src/backend/js/expressions.js:2196`; `_emitTypeAssertPanic`, `src/backend/wasm/emit-exprs.js:154`) | F51, S-na1 | |
| **In scope: core** | Root `fmt-json-candidates`: `fmt`/JSON lookup generation (`candidateTypes` `src/lower/fmt-formatters.js:682`, `genericBodyTypes` `:720`, `usable` `:785`, `spellableNamed` `:327`, `spellableInterface` `:344`, `spellableStruct` `:366`, and `JsonCodecGen.spellableNamed` `src/lower/json-codecs.js:1180`) misses types of generic bodies, of dependencies that reach `fmt` only as `any`/`error`, interface-typed type args, defined func types, stdlib structs with unexported stdlib field types, collision-renamed types and dot-import-shadowed names | F27 (candidate), F59, F71, F88, F89, F90 (`bytes.Buffer`), F112, S-c1..S-c5 | |
| **In scope: core** | Root `json-embedded-nonstruct`: `resolveJsonFields` (`src/typechecker/resolve.js:2266`) drops an untagged embedded field whose type is not a struct; Go encodes it as a field named after the type | S-j1, S-j2 | Added in review (user decision 2026-12-01) |
| **In scope: target-specific (`wasm`, `both`)** | A pointer-receiver `MarshalJSON`/`UnmarshalJSON` promoted from a value-embedded scalar and reached through `json.Marshal(&o)`/`json.Unmarshal(…, &o)` reports the documented compile error at the call (`docs/hybrid-wasm.md` "Pointers in `wasm` and `both` packages"); `js` keeps Go's output | F120 | User decision 2026-12-01 (review): making it work needs interior pointers into managed objects, which the documented `wasm` memory rule forbids for user code too (`p := &o; p.Get()` is rejected) |
| **In scope: target-specific (`js`)** | Root `dts-fmt-desc`: `.d.ts` values in `fmt` fall into the `KNone` fallback (`stdlib/fmt/print.go:188,242,257`) for `%s`/`%d`/`%p` and for nested composites held in `any` | F158, F160, F161, F162, S-d1 | |
| **Excluded: runtime / platform** | `json.Marshal(&o)` printing `7` on `wasm`/`both` for a promoted pointer `MarshalJSON` of a value-embedded scalar | F120 (`wasm`/`both` half) | Documented `wasm` pointer rule (see row above); embed `*Num` instead |
| **Excluded: deferred** | Per-box `%T` of one `.d.ts` object boxed as two interface types (F159) | `var a any = el; var b any = dom.Node(el)` → `dom.Node dom.Node` | User decision (PR #354): a per-box tag needs a wrapper that breaks `==` and DOM calls; kept as a known limitation, ledger entry marked deferred |
| **Excluded: deferred** | Diagnostics (`displayTypeName` on bare strings) stripping `__L<n>` from a user type named `Q__L1` | checker messages only | Not a runtime spelling; `displayTypeName` callers have no type object. Fixing it needs the declared name threaded through every diagnostic |

---

## Verified Gaps & Baseline Audit

**Method.** Probes on `main` `51365840` (2026-12-01): `.probes/harness.mjs` (`runProgram` on `js`/`both`/`wasm` + Go 1.26.11) and `.probes/specials.mjs` (`compileDir` + `runJs` with the `web-packages.test.js` host globals: `plainObj`, `plainList`, frozen object, cross-origin proxy). F-IDs are `plans/follow-ups.md` line numbers at that commit. Review probes on `main` `5dd68224` (2026-12-01): `runProgram` + `/usr/local/go/bin/go run` (single package, `rv aN`), `compileHybridProject` (multi-package, `rv mN`; Go output per the language spec), `compileDir` + `runJs` with host globals (`rv dts`).

### Root `go-type-spelling`
Root: three display spellers disagree. `FmtGen.typeName` (`fmt-formatters.js:271`) joins grouped field names (`f.names.join(", ")`), drops tags and prints every unnamed interface as `interface {}`; `JsonCodecGen.refl` (`json-codecs.js:198`) prints anonymous structs as `struct {}`; the shared `goTypeName` (`src/backend/shared/fmt-types.js:57`) expands names but also drops tags and method sets. `goTypeName` sits in layer `backend` (order 2), which `src/lower/` (order 3) may not import (`.sentrux/rules.toml`), so `lower` grew its own copies. Local types: `LOCAL_TYPE_SUFFIX = /__L\d+/` (unanchored) is stripped from any name, including user names.

| Area | GoFront → Go | Evidence |
|---|---|---|
| grouped fields in type arg (F26) | `main.Box[struct { X, Y int }]` (all targets) → `main.Box[struct { X int; Y int }]` | b1 L26; rv a26 |
| S-sp1: grouped fields, direct / in `any` / slice | `%T` of `struct{ X, Y int }{}`, same in `any`, `[]struct{ X, Y int }{}` → `struct { X, Y int }` forms (all targets) → `struct { X int; Y int }`, `[]struct { X int; Y int }` | rv a26 |
| S-sp2: struct tag in type arg | `Box[struct{ X int \`json:"x"\` }]` → `main.Box[struct { X int }]` → `main.Box[struct { X int "json:\"x\"" }]` | rv a26 |
| S-sp3: JSON error names an anonymous struct | `json.Unmarshal([]byte(\`"s"\`), &v)` with `v struct{ X, Y int }` and `Box[struct{ X, Y int }]` → `… of type struct {}` / `main.Box[struct {}]` (all targets) → `struct { X int; Y int }` / `main.Box[struct { X int; Y int }]` | rv j1 |
| anonymous interface spelling (F27, spelling half) | `[]interface{ M() int }{}`, `map[string]interface{ M() int }{}` → `[]interface {}` / `map[string]interface {}` (js, both); empty lines (wasm) → `[]interface { M() int }`, `map[string]interface { M() int }`. Control: `Box[I]` → `main.Box[main.I]` ok | rv a27 |
| user name containing `__L1` (F76) | two local `type Q__L1` in two funcs → `main.Q__L1` then `main.Q__L2` → `main.Q__L1` twice (renamed `Q__L1__L1`/`Q__L1__L2`, first match stripped) | b2 L76 |
| S-sp4: package-level user `Q__L1` | `type Q__L1 struct{}`; `%T` direct and in `any` → `main.Q` (all targets) → `main.Q__L1`. Anchoring the regex (`/__L\d+$/`) does not fix this: the user name itself ends in `__L1`. Control: local `Q__L1` in a closure → `main.Q__L1` ok | rv a76 |
| internal stdlib type re-exported by alias (F90, `json.Number`) | `json.Number("1")` direct and in `any` → `jsonrt.Number` (all targets) → `json.Number` (`stdlib/encoding/json/number.go:12`: `type Number = jsonrt.Number`) | b2 L90b; rv m F90 |

### Root `nil-iface-assert`
Root: JS `_typeAssertFailJs` passes `methods = null` for an empty-interface target and `__tafail` (`runtime.js:685`) treats `null` as a concrete target; `wasm` sets `iface = isNonEmptyInterface(target)` (`emit-exprs.js:154`) before calling `__ta_fail`, whose `interface is nil` branch (`emit-builtins.js:1704`) already exists.

| Area | GoFront → Go | Evidence |
|---|---|---|
| nil `any` asserted to an empty interface (F51) | `type E interface{}; var x any; x.(E)` → `interface conversion: interface {} is nil, not main.E` (all targets) → `interface conversion: interface is nil, not main.E` | b1 L51; rv a51 |
| S-na1: nil non-empty interface asserted to an empty interface | `var i I; i.(E)` → `main.I is nil, not main.E` (all targets) → `interface is nil, not main.E` | rv a51 |
| controls | `x.(B)`, `x.(*B)` (concrete) → `interface {} is nil, not main.B` / `*main.B` = Go; `x.(I)`, `e.(fmt.Stringer)` → `interface is nil, not …` = Go | rv a51 |

### Root `fmt-json-candidates`
Root: a package's lookup lists only types its own expressions (plus generic-body instances of named generic types) spell; `usable` rejects named func types through `holdsFunc` (`json-codecs.js:1344`); `spellableInterface` accepts only `error`/empty interfaces; `spellableStruct` requires every field spellable, so a stdlib struct with an unexported stdlib field type (`bytes.Buffer.lastRead readOp` → `readOp$$bytes`, `isUnexportedForeign` `fmt-formatters.js:107`) is dropped; `spellableNamed` (fmt and JSON) rejects `$$` collision names and cannot name a dot-imported type shadowed by a local type of the same name.

| Area | GoFront → Go | Evidence |
|---|---|---|
| local type in generic body (F71) | `fmt.Printf("%v %T", Q{v}, Q{v})` in `g[T]` → `<nil> ` (all targets) → `{5} main.Q[int]` (ledger's `main.Q` was wrong: Go prints the instantiated name) | b2 L71; rv a71 |
| S-c1: local slice type in generic body | `type L []T; %T of L{v}` → empty (all targets) → `main.L[int]` / `main.L[string]`. Control: local type in a non-generic func → `{1} main.Q` ok | rv a71 |
| dependency types via `any`/`error` (F88) | `sub.New()` / `sub.Fail2()` → ` <nil>` and ` boom` (all targets) → `sub.Impl {3}`, `sub.myErr boom` | b2 L88; rv m F88 |
| S-c2: dependency pointer / slice via `any` | `sub.Ptr()` (`&Impl{4}`), `sub.Slice()` (`[]Impl{{5}}`) → ` <nil>`, `[<nil>]` (js/both), `<nil>` (wasm) → `*sub.Impl &{4}`, `[{5}]` | rv m F88 |
| F88 controls / root | `sub` imports `fmt` but prints no `Impl` → still ` <nil>` (the ledger's "does not import `fmt`" is not the cause); `sub` prints `Impl{1}` itself, or `main` mentions `sub.Impl` → `sub.Impl {3}` ok | rv m F88ctl, F88ctl2, F88main |
| anonymous interface type arg (F27, candidate half) | `Box[interface{ M() int }]{}` → empty line (all targets) → `main.Box[interface { M() int }]` | b1 L27; rv a27 |
| defined func type in `any` (F112) | `%T` of `GF[int]` / `F` in `any` → empty (all targets) → `main.GF[int]`, `main.F`. Controls: `M`/`S` (map/slice) in `any`, direct `F(nil)`, `[]F{}` ok | b3 L112; rv a112 |
| stdlib struct with unexported stdlib field type (F90, `bytes.Buffer`) | `mid.Mk()` returning `b.Buffer`, `mid.H{}.B` (`*b.Buffer`) → empty (all targets) → `bytes.Buffer`, `*bytes.Buffer` | b2 L90a; rv m F90 |
| S-c3: `bytes.Buffer` without alias or second package | `%T` of `bytes.Buffer{}`, `&bytes.Buffer{}`, `bytes.NewBufferString("x")`, `mk() any` → empty (all targets) → `bytes.Buffer`, `*bytes.Buffer`. Controls: `strings.Builder`, `sync.Mutex`, `time.Duration`, `*strings.Reader`, `*sync.Mutex` ok | rv b, rv s |
| collision-renamed type in `any` (F89) | `json.Marshal(any(b.Box{V: 4}))` → `json: unsupported type: unsupported dynamic type` (all targets) → `{"V":4}`. Controls: `a.Box` → `{"V":3}`; `%T %v` of both → `b.Box {4} a.Box` ok | b2 L89; rv m F89 |
| dot-import vs own unexported type (F59) | `json.Marshal(NewBox())` → `internal error in the generated Go` (`Unknown type 'util.box'`) (all targets) → `{"N":1}` | b2 L59; rv m F59 |
| S-c4: same, fmt side | `fmt.Printf("%v", NewBox())`, `%T %v` in `any` → `<nil>`, ` <nil>` (all targets) → `{1}`, `util.box {1}`. Controls: same without the local `box` (dot import) and without the dot import → ok | rv m F59fmt, F59dot, F59nodot |

### Root `json-embedded-nonstruct` (added in review)
Root: `resolveJsonFields` (`src/typechecker/resolve.js:2240-2278`) handles an embedded field only when it is tagged or its underlying type is a struct; an untagged embedded `int`/slice/map named type falls through with no candidate. Go treats it as a field named after the type (exported names only).

| Area | GoFront → Go | Evidence |
|---|---|---|
| S-j1: embedded scalar, encode | `type N2 int; type O3 struct{ N2 }; json.Marshal(O3{5})` → `{}` (all targets) → `{"N2":5}`; with `type Num int` + `(*Num) MarshalJSON`, `json.Marshal(O4{})` / in `any` → `{}` (js) → `{"Num":0}` | rv j2, j3 |
| S-j2: embedded slice, encode; embedded scalar, decode | `type S2 []int; json.Marshal(O5{S2{1}})` → `{}` → `{"S2":[1]}`; `json.Unmarshal({"N2":9}, &o)` → `o.N2 == 0` → `9` (all targets) | rv j3 |

### F120 (target-specific `wasm`/`both`)
| Area | GoFront → want | Evidence |
|---|---|---|
| promoted pointer `MarshalJSON` of a value-embedded scalar (F120) | `json.Marshal(&o)` (`type Outer struct{ Num }`) → js `7` = Go; `both` **and `wasm`** → `internal error in the generated Go … cannot take the address of a field … of type Num` at `v.MarshalJSON()` → user-facing compile error at the call | specials L120; rv j120 |
| documented rule (why not `7`) | user code `p := &o; p.Get()` with `(*Num) Get` → `both`/`wasm` compile error, js `1 2 2` = Go; `docs/hybrid-wasm.md:89` lists "a pointer-receiver method promoted from a value-embedded scalar" as rejected | rv u; docs |
| controls | `type Outer2 struct{ N Num }`, `json.Marshal(&o2)` → `{"N":7}` on js; value `json.Marshal(o)` → see S-j1 | rv j120 |

### Root `dts-fmt-desc`
| Area | GoFront → want | Evidence |
|---|---|---|
| `%s`/`%d` of `.d.ts` object (F158) | direct and in `any`: `%!s(unknown)\|%!d(unknown)` → `toString()` text for `%s`, Go's bad-verb form with the type for `%d` | specials L158; rv dts |
| S-d1: `%s` of a boxed map of `.d.ts` values | `var e any = map[string]Plain{"k": plainObj}; %s` → `%!s(unknown)` → `map[k:[object Plain]]` (`%v` already ok) | rv dts |
| `%p` of `.d.ts` slice in `any` (F160) | `%!p(…)` → a pointer (`0x…`). Control: direct `%p` of `plainList` → `0x…` ok | specials L160; rv dts |
| slice of cross-origin/frozen objects in `any` (F161) | `<nil>` → `[[object] [object Frozen]]` | specials L161; rv dts |
| nested composites (F162) | `[]map[string]Plain` in `any` → `[[object Object]]`; `struct{ L []Plain }` in `any` → `<nil>` → `[map[k:[object Plain]]]`, `{[[object Plain]]}` | specials L162; rv dts |
| deferred (F159) | `dom.Node dom.Node` vs Go-like `dom.Element dom.Node` | specials L159 |

---

## Approach

### 1. Architecture & Design Decisions
- **One speller, in `lower`.** Move `goTypeName` (and `instanceName`) from `src/backend/shared/fmt-types.js` to `src/lower/go-type-name.js`; `fmt-types.js` re-exports it, so the backend importers (`backend/js/{index,expressions,type-info}.js`, `backend/wasm/{emit-exprs,emit-builtins,monomorph}.js`) stay unchanged (backend → lower imports are allowed; lower → backend is not). Extend it to Go's `reflect` text: struct fields one per name with tags (`X int "json:\"x\""`), unnamed interfaces with sorted method sets (`interface { M() int }`), package qualifier through an optional `pkgOf(t)` hook. `FmtGen.typeName` and `JsonCodecGen.refl` become thin wrappers that pass their `declaringPackage`/`$$` qualifier logic as `pkgOf` (keeping `refl`'s `REFLECT_NAME` basics).
- **Local-type names.** `renameLocalTypes` records the declared name on the renamed `TypeDecl` (`_declName`); the checker copies it to the named type; the speller prints `t._declName ?? t.name` and never regex-strips a type object's name. `LOCAL_TYPE_SUFFIX` stays (anchored) only for `displayTypeName` on bare strings (diagnostics; see Excluded).
- **Re-exported internal stdlib types.** An alias declared in a Go-source stdlib package to a type of a stdlib `internal/` package (`json.Number = jsonrt.Number`) records the public spelling on the target (`_publicName = "json.Number"`); the speller prefers it.
- **Nil interface assertions.** JS `_typeAssertFailJs` passes an `isIface` flag (target's underlying kind is `interface`) separate from the method list, and `__tafail` reports `interface is nil, not T` for a nil operand when `isIface`. `wasm` `_emitTypeAssertPanic` passes `iface` for every interface target (empty method list → only the nil branch can fire).
- **Candidates.** `candidateTypes` adds the types every linked unit boxes into `any`/`error` (not only the printing package's own expressions) and local types of generic bodies per instantiation (`bodyNodeTypes` keeps named types whose decl is local to the generic body, not only `typeArgs?.length` instances). `usable` accepts named func types (described by name only; `%v` of a func prints its address as today). `spellableInterface` accepts an unnamed interface whose method signatures are spellable. `spellableStruct` treats a foreign stdlib struct as spellable by name when its exported shape is all the descriptor needs (`%T`; `%v` of `bytes.Buffer` prints the fields via the type's own package lookup). `spellableNamed` (fmt and JSON) accepts `$$` collision names and dot-import-shadowed names by spelling them through the declaring package's import qualifier (`qualifiers`), adding the import to the generated file.
- **JSON embedded non-struct fields.** `resolveJsonFields` adds an untagged embedded field whose underlying type is not a struct as a normal candidate (`jsonKey = goName = embedName`, `isEmbedded: true`, `path` one segment), subject to the existing exported-name and depth/collision rules.
- **F120.** When JSON codec generation for a `wasm`/`both` package would call a pointer-receiver `MarshalJSON`/`UnmarshalJSON` promoted from a value-embedded non-struct field, it pushes a diagnostic at the `json.Marshal`/`json.Unmarshal` call (existing `findSites` diagnostics, `json-codecs.js:1409`) with the checker's documented text plus "promoted from a value-embedded scalar; embed *Num instead", instead of generating Go that fails. `js` is unchanged.
- **`.d.ts` in fmt.** `stdlib/internal/fmtrt` gets a `KHost` descriptor: `%v`/`%s` use `toString()` guarded by `__xo` (cross-origin → `[object]`), `%p` uses `__pid`, `%d` reports Go's bad-verb form with the host type name; composite descriptors recurse into elements of `.d.ts` element type even when the outer value is boxed in `any`.

### 2. Invariants & Safety Bounds
- `fmt` output for Go-only programs unchanged except the listed rows.
- No property reads on cross-origin objects.
- No `src/lower/` → `src/backend/` import (Sentrux layer rule).
- `dynTypeKey`/`_dynTypeStr` runtime keys unchanged (identity, not display).

### 3. Edge Cases & Error Handling
- Two instantiations of one generic local type print distinct `%T` (`main.Q[int]`, `main.Q[string]`).
- A dependency type that is unexported (`sub.myErr`) still prints with its package qualifier, as Go does (local packages' unexported types are spellable; only `$$` stdlib names are not).
- An embedded non-struct field whose type name is unexported is skipped, as Go does; a tagged one keeps its tag name (existing branch).
- `json.Marshal(o)` (value, not `&o`) on `wasm`/`both` with the F120 shape is valid: the promoted pointer method is not in `Outer`'s value method set, so it encodes `{"Num":0}` and must not trigger the F120 diagnostic.

---

## Implementation Tasks

> Scheduled from review follow-ups (2026-12-01). Restructured in `/bs-plan review` 2026-12-01 before execution (no phase started).

### Phase 1: One Go spelling for runtime type names (roots `go-type-spelling`, `nil-iface-assert`)
- [ ] Task 1.1: Move `goTypeName` to `src/lower/go-type-name.js` (re-exported by `fmt-types.js`); spell grouped fields per name, struct tags, unnamed interface method sets; `pkgOf` hook
  - Files: `src/lower/go-type-name.js` (new), `src/backend/shared/fmt-types.js`
  - Test: `test/unit/builtins/fmt-verbs.test.js` — F26, S-sp1, S-sp2, F27 slice/map spelling (`[]interface { M() int }`) on all targets
  - Done when: those rows match Go; `npm run check` layer rule passes
- [ ] Task 1.2: `FmtGen.typeName` and `JsonCodecGen.refl` delegate to `goTypeName`
  - Files: `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`
  - Test: `test/unit/builtins/json.test.js` — S-sp3 (`struct { X int; Y int }`, `main.Box[struct { X int; Y int }]`) on all targets
  - Done when: S-sp3 matches; no other speller of struct/interface text left in `src/lower/`
- [ ] Task 1.3: Local types spelled from the recorded declared name; re-exported internal stdlib types spelled by public name (F76, F90 `json.Number`)
  - Files: `src/lower/local-types.js`, `src/typechecker/index.js`, `src/lower/go-type-name.js`
  - Test: `test/unit/compiler/pkg-collisions.test.js` — F76, S-sp4 (`main.Q__L1` direct and in `any`), `json.Number` direct and in `any`
  - Done when: `main.Q__L1` in every case; `json.Number`
- [ ] Task 1.4: Nil operand asserted to any interface target panics with `interface is nil` (F51, S-na1)
  - Files: `src/backend/js/runtime.js`, `src/backend/js/expressions.js`, `src/backend/wasm/emit-exprs.js`
  - Test: `test/unit/types/any-assertion.test.js` — F51, S-na1 and the four control rows on all targets
  - Done when: Go's panic text for all six assertions

### Phase 2: Complete fmt and JSON candidate types (root `fmt-json-candidates`)
- [ ] Task 2.1: Candidates include types every linked unit boxes into `any`/`error`, and local types of generic bodies per instantiation (F71, S-c1, F88, S-c2)
  - Files: `src/lower/fmt-formatters.js`, `src/lower/gen-types.js` (`collectProgramTypes`)
  - Test: `test/unit/builtins/fmt-verbs.test.js` — F71 (`{5} main.Q[int]`), S-c1; `test/unit/compiler/pkg-collisions.test.js` — F88, S-c2, F88 controls on all targets
  - Done when: all match Go
- [ ] Task 2.2: `usable` accepts named func types; `spellableInterface` accepts spellable unnamed interfaces (F112, F27 candidate)
  - Files: `src/lower/fmt-formatters.js`
  - Test: `test/unit/wasm/fmt-any.test.js` — F112 (`main.GF[int]|main.F`), F27 (`main.Box[interface { M() int }]`) and their controls on all targets
  - Done when: no empty `%T` line
- [ ] Task 2.3: `spellableStruct`/`spellableNamed` (fmt and JSON) accept stdlib structs with unexported stdlib field types, `$$` collision names and dot-import-shadowed names (F90 `bytes.Buffer`, S-c3, F89, F59, S-c4)
  - Files: `src/lower/fmt-formatters.js`, `src/lower/json-codecs.js`
  - Test: `test/unit/builtins/json.test.js` — F89 (`{"V":4} <nil>`), F59 (`{"N":1}`); `test/unit/compiler/pkg-collisions.test.js` — F90 `bytes.Buffer` forms, S-c3, S-c4, controls on all targets
  - Done when: all match Go, no internal error

### Phase 3: JSON codecs see Go's fields (root `json-embedded-nonstruct`, F120)
- [ ] Task 3.1: `resolveJsonFields` encodes/decodes untagged embedded non-struct fields as a field named after the type (S-j1, S-j2)
  - Files: `src/typechecker/resolve.js`
  - Test: `test/unit/builtins/json.test.js` — S-j1, S-j2 (encode and decode) on all targets; unexported embedded scalar stays omitted
  - Done when: `{"N2":5}`, `{"S2":[1]}`, `{"Num":0}`, decoded `9`
- [ ] Task 3.2: `wasm`/`both` JSON codec reports the documented error for a promoted pointer `MarshalJSON`/`UnmarshalJSON` of a value-embedded scalar (F120)
  - Files: `src/lower/json-codecs.js`, `docs/hybrid-wasm.md`
  - Test: `test/unit/builtins/json.test.js` — F120: js prints `7`; `both` and `wasm` `assertErrorContains(…, "promoted from a value-embedded scalar")`, no `internal error`; `json.Marshal(o)` (value) compiles and prints `{"Num":0}` on all targets
  - Done when: as stated; `docs/hybrid-wasm.md` lists `json.Marshal(&o)` under the promoted-method rule

### Phase 4: `.d.ts` values in fmt (root `dts-fmt-desc`)
- [ ] Task 4.1: `KHost` descriptor for `%v`/`%s`/`%d`/`%p` (F158, F160, S-d1)
  - Files: `stdlib/fmt/print.go`, `stdlib/internal/fmtrt/fmtrt.go` (descriptor kinds), `src/backend/js/index.js` (`fmt_host_value`)
  - Test: `test/unit/compiler/web-packages.test.js` — F158 (direct and in `any`), F160, S-d1
  - Done when: `toString()` text, Go's `%!d(…)` form, a `0x` pointer
- [ ] Task 4.2: Boxed composites of `.d.ts` elements recurse with host descriptors, cross-origin safe (F161, F162)
  - Files: `stdlib/fmt/print.go`, `src/lower/fmt-formatters.js`
  - Test: same file — F161, F162 (all six nested forms)
  - Done when: Go-style element output, no `<nil>`
