# Type Model, Predicates, Identity & Promotion in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md). Prerequisite for [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md), and Stage `03-checker` (`internal/checker`). Ports `src/typechecker/types.js` lines 1–1445 (`Scope`/`PackageScope` at 1446–1670 go to `03-checker/01`; host/registry tables at 53–405 go to `02-frontend/03`). Includes the `.d.ts` type fields required by `02-frontend/07` (`Promise`, `Namespace`, `Basic.Alias`/`Nullable`/`HostAny`, `Func.HostFunc`/`MinArgs`/`Ns`). **Model tier:** Qwen4.  
**Release note:** None — internal groundwork for the Go compiler with no user-visible change (the v3.0.0 entry is written by `08-release/03`).  

---

## Goal

Build `internal/types` as pure data and pure functions mirroring `src/typechecker/types.js` (one Go struct per JS type `kind`, singletons, `TypeCheckError`/`UnsupportedError`, predicates, printing, `Identical`, and method/field promotion), with zero dependency on `internal/ast`.

**Done means:**
- `go test -race -count=5 ./internal/types/...` passes with deterministic output.
- Every JS type kind, singleton (`BYTE == UINT8`, `RUNE == INT32`, `ERROR`, `COMPARABLE`, `NIL`, `UNTYPED_*`, `DECLARED_ANY`/`TAINTED_ANY`), predicate, `TypeStr`/`DisplayTypeName`, `Identical`, and promotion helper matches JS `src/typechecker/types.js`.
- `internal/types` imports nothing from `internal/ast`, and `node scripts/check-go-layers.js` + `npm run check` pass.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Pure Go type model mirroring `src/typechecker/types.js` (lines 1–52, 406–1445): one struct per JS `kind`, singletons, errors, predicates, printing, `Identical`, `CopyType`, method & field promotion, plus `.d.ts` type marks consumed by `internal/dts` | `internal/types/{types,universe,errors,predicates,interop,print,identity,methods,fields}.go` | |
| **Excluded: runtime / platform** | Using `go/types` directly | GoFront has JS interop (`Promise`, `Namespace`, `HostFunc`, `HostAny`, `Nullable`, `Shared`, `SIMD`), custom error formatting, and JS-identical `typeStr` | Custom model guarantees exact parity across checker, `.d.ts`, and backends |
| **Excluded: deferred** | Host/registry tables (`src/typechecker/types.js:53-405`) and `src/typechecker/stdlib/` | [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) | Separated into `internal/types/stdlib` |
| **Excluded: deferred** | Scope objects and checker-owned mutable side tables in `types.js` | `Scope`, `PackageScope` (`src/typechecker/types.js:1446-1670`); `declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf` WeakMaps (`:1347-1378`); `compositeLitIndices`/`compositeLitMaxIndex` (`:571-592`, read checker-written `_index` on AST nodes) | `03-checker/01` (`Scope`, universe registration, `Info` side-table); `internal/types` must not import `internal/ast` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Type kinds | JS types are objects keyed by `kind`: `basic`, `untyped`, `named`, `pointer`, `slice`, `array`, `map`, `struct`, `interface` (unions are `interface.unionConstraint`, plus `_typeSetEmbeds`, `_comparable`), `func` (`params`, `returns`, `variadic`, `async`), `tuple`, `typeParam`, `promise`, `simd`, `shared`, `namespace`, `generic` (the last two printed by `typeStr`). No alias/union/package kind: aliases are resolved, a `basic` may carry an `alias` display name | `grep -rhoE 'kind: *"[a-z]…"' src/typechecker`; `typeStr` cases (`src/typechecker/types.js:875-930`) |
| Singletons | `BYTE = UINT8` and `RUNE = INT32` are the same objects (`src/typechecker/types.js:419,424`); `uintptr` is unexported; `DECLARED_ANY`/`TAINTED_ANY` are flagged `any` variants; `ERROR` is an interface singleton; untyped nil is `NIL` (`basic`), not an untyped kind; `UNTYPED_RUNE` is `untyped` int with `rune: true` | `src/typechecker/types.js:412-457` |
| `.d.ts` marks on types | `internal/dts` (`02-frontend/07`), checker, and JS backend read `Promise{Elem}`, `Namespace{Name, Members, Types, Kinds, DtsType, Extends, Bases, ValueType, Pkg}`, `Basic.{Alias, Nullable, HostAny}`, and `Func.{HostFunc, MinArgs, HasMinArgs, Ns}` directly on type objects | `src/dts-parser.js:1098-1152`, `src/typechecker/assignability.js:2050` |
| Surface | `types.js` exports 106 symbols; host/registry tables (`BROWSER_GLOBALS` … `NATIVES`, `:53-405`) live in `types.js` and move to `internal/types/stdlib` (`02-frontend/03`) | `grep -nE '^export' src/typechecker/types.js` |
| Errors | `TypeCheckError` message `Type error[ in <file>][ at line L:C]: <msg>[\n  <hint>][\n  L \| <line>\n     ^]` (`src/typechecker/types.js:15-44`); `UnsupportedError` carries only a message (`:46-52`) | Read of `src/typechecker/types.js:15-52` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/types`
`internal/types` imports nothing from `internal/ast`. One Go struct per JS type `kind`, fields mirroring the JS object's properties as `src/typechecker/` and `src/dts-parser.js` build them; `Kind()` returns the JS string.
```go
package types

type Type interface {
	Kind() string // "basic", "untyped", "named", ...
	typeNode()
}

// Basic{Name, Alias string; Declared, Tainted, Nullable, HostAny bool}
// Untyped{Base string; Rune bool}
// Named{Name string; Underlying Type; ...}
// Pointer{Base Type}   Slice{Elem Type}   Array{Elem Type; Len int}   Map{Key, Value Type}
// Struct{Fields []StructField; Embeds ...; FieldOwner ...}
// Interface{Name string; Methods []Method (source order); UnionConstraint *Union; TypeSetEmbeds []Type; Comparable bool}
// Func{Params, Returns []Type; Variadic, Async, HostFunc bool; MinArgs int; HasMinArgs bool; Ns *Namespace}
// Tuple{Types []Type}   TypeParam{Name string; Constraint Type}
// Promise{Elem Type}    SIMD{...}   Shared{Shared string}   Generic{...}
// Namespace{Name string; Members, Types *jscompat.OrderedMap[string, Type]; Kinds *jscompat.OrderedMap[string, string]; DtsType bool; Extends []string; Bases []*Namespace; ValueType Type; Pkg string}

var (
	INT, INT8, INT16, INT32, INT64, UINT, UINT8, UINT16, UINT32, UINT64 *Basic
	FLOAT32, FLOAT64, COMPLEX64, COMPLEX128, STRING, BOOL, ANY, DECLARED_ANY, TAINTED_ANY, VOID, NIL *Basic
	BYTE = UINT8 // same pointer, as in JS
	RUNE = INT32 // same pointer, as in JS
	ERROR *Interface
	UNTYPED_INT, UNTYPED_FLOAT, UNTYPED_STRING, UNTYPED_BOOL, UNTYPED_RUNE, UNTYPED_COMPLEX *Untyped
	COMPARABLE *Interface
)
// uintptr stays unexported. BASIC_TYPES, SIZED_INT_NAMES, SIZED_FLOAT_NAMES,
// CMP_OPS, LOG_OPS are ordered slices plus lookup helpers.

type TypeCheckError struct { File string; Line, Col int; Message, Hint, Source string }
func (e *TypeCheckError) Error() string // the exact JS message format (src/typechecker/types.js:15-44)
type UnsupportedError struct { Message string }
func (e *UnsupportedError) Error() string
```
Functions (Go names are the JS names exported, e.g. `typeStr` → `TypeStr`; signatures follow the JS parameters, JS option objects become parameters):
- Predicates (`src/typechecker/types.js:500-785`): `IsNumeric`, `IsInteger`, `IsFloat`, `IsString`, `IsBool`, `Is64BitInt`, `Is64BitUnsigned`, `UnderlyingOf` (≤32 named hops), `TypedArrayConstructorForElem`, `IsTypedArraySlice`, `IsComplex`, `IsPlainBoxUnderlying`, `IsComplex64`, `IsComplexOrNumeric`, `IsAny`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`, `IsNil`, `IsVoid`, `IsPointer`, `IsArray`, `IsUntyped`, `DefaultType`.
- Printing (`:875-930`, `:1387-1415`): `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`, `LOCAL_TYPE_SUFFIX`.
- Identity & copy (`:930-1150`): `Identical(a, b Type, ignoreTags bool) bool`, `CopyType`.
- Promotion (`:1150-1345`, `:1379-1386`, `:1426-1436`): `PromotedMethods`, `IsAmbiguousPromotion`, `PromotesMethod`, `AmbiguousPromotions`, `EmbeddedFieldName`, `IsPromotedStructField`, `PromotedFieldPath`, `FieldDepth`, `IsAmbiguousFieldSelector`, `IsMethodPromotedOverField`, `LiveStructFields`, `OwnStructFields`, `SelectsField`, `IsExported`, `CopyFieldOwner` (sets the owner while the struct is still being built, before it is shared), `BlankTypeParamName`, `IteratorYieldParams`.

### 2. Invariants & Safety Bounds
- Layer 8; `internal/types` never imports `internal/ast` (may import `internal/jscompat` at layer 8 for ordered maps).
- Go maps are lookup-only; field/method lists and tables keep JS insertion/source order (`01-prep/04` *Deterministic output*).
- Singleton package-level types are never mutated after `init`.

### 3. Edge Cases & Error Handling
- `UnderlyingOf` stops after 32 named hops so recursive aliases/defined types cannot loop infinitely.
- `Identical` tracks a seen pair set for recursive types; unions and type-set embeds are never identical.
- `TypeCheckError.Error()` handles omitted file, omitted line, hint, caret alignment, and missing source line identically to JS.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/04` *Go package pattern*).

### Phase 1: `internal/types` model, singletons & errors
- [ ] Task 1.1: `Type` interface and one struct per JS kind (15 + `Namespace`, `Generic`, incl. `.d.ts` marks on `Basic`, `Func`, `Promise`, `Namespace`)
  - Files: `internal/types/types.go`
  - Test: `internal/types/types_test.go` (`Kind()` string of every struct; `Interface` methods keep insertion order; `Namespace` ordered members/types)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 1.2: singletons and basic tables (`BASIC_TYPES`, `SIZED_*_NAMES`, `COMPARABLE`, `CMP_OPS`, `LOG_OPS`, `ERROR`)
  - Files: `internal/types/universe.go`
  - Test: `internal/types/universe_test.go` (`BYTE == UINT8`, `RUNE == INT32` by pointer; `DECLARED_ANY`/`TAINTED_ANY` flags; `UNTYPED_RUNE` base `int` + `Rune`; table order)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 1.3: `TypeCheckError` and `UnsupportedError`
  - Files: `internal/types/errors.go`
  - Test: `internal/types/errors_test.go` (exact `Error()` text for file/no file, line/no line, hint, context line with caret, missing source line)
  - Done when: `go test -v ./internal/types` passes

### Phase 2: `internal/types` predicates & printing
- [ ] Task 2.1: numeric/kind predicates, `UnderlyingOf`, `DefaultType` (`src/typechecker/types.js:500-560,614-660,762-875`)
  - Files: `internal/types/predicates.go`
  - Test: `internal/types/predicates_test.go` (each predicate on basic, untyped, named-over-basic, pointer; `UnderlyingOf` stops after 32 hops)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 2.2: interop predicates (`TypedArrayConstructorForElem`, `IsTypedArraySlice`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`; `:592-614,658-762`)
  - Files: `internal/types/interop.go`
  - Test: `internal/types/interop_test.go` (`[]float32` → `Float32Array`, `[]float64` stays plain, named element through a defined type, `AnyKind` results)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 2.3: `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`
  - Files: `internal/types/print.go`
  - Test: `internal/types/print_test.go` (every kind incl. `untyped rune`, `basic.Alias`, `gofront/` prefix stripping, `Name__L<n>` locals; expected strings taken from running JS `typeStr` on the same types)
  - Done when: `go test -v ./internal/types` passes

### Phase 3: `internal/types` identity & promotion
- [ ] Task 3.1: `Identical` (`:930-1150`)
  - Files: `internal/types/identity.go`
  - Test: `internal/types/identity_test.go` (named vs structural, anonymous structs/interfaces, `ignoreTags`, recursive types via the seen map, untyped `Rune` flag, unions/type-set embeds never identical)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 3.2: `CopyType`, method promotion (`PromotedMethods`, `IsAmbiguousPromotion`, `PromotesMethod`, `AmbiguousPromotions`, `EmbeddedFieldName`)
  - Files: `internal/types/methods.go`
  - Test: `internal/types/methods_test.go` (multi-level and pointer embedding, ambiguous same-depth promotion, alias-named embedded field)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 3.3: field promotion & helpers (`IsPromotedStructField` … `IsExported`, `CopyFieldOwner`, `BlankTypeParamName`, `IteratorYieldParams`)
  - Files: `internal/types/fields.go`
  - Test: `internal/types/fields_test.go` (`PromotedFieldPath`, `FieldDepth`, field shadowing a promoted method, `LiveStructFields`/`OwnStructFields`, iterator signatures `func(yield func(K, V) bool)`)
  - Done when: `go test -race -count=5 -v ./internal/types` and `node scripts/check-go-layers.js` pass
