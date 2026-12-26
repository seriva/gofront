# Type Model, Predicates, Identity & Promotion in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [01-tokens-and-ast-plan.md](01-tokens-and-ast-plan.md). Prerequisite for [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md), [07-dts-parser-and-resolver-plan.md](07-dts-parser-and-resolver-plan.md), and Stage `03-checker` (`internal/checker`). Ports `src/typechecker/types.js` lines 1–52, 411–1457 (`Scope`/`PackageScope` at 1458–1682 go to `03-checker/01`; host/registry tables at 53–410 go to `02-frontend/03`). Re-audited 2026-12-25 on `e675f845`. Includes the `.d.ts` and built-in namespace marks required by `02-frontend/03` & `02-frontend/07` (`Promise`, `Namespace` incl. `Dictionary`/`BuiltinPath`/`Simd`, `Basic.Alias`/`HostAny`, `Nullable` across `Basic`/`Func`/`Slice`/`Promise`/`Tuple`, `Func.HostFunc`/`Dts`/`MinArgs`/`Ns`, `Builtin`, `DotImportMessage`). **Model tier:** Qwen4.  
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
| **In scope: core** | Pure Go type model mirroring `src/typechecker/types.js` (lines 1–52, 411–1457): one struct per JS `kind`, singletons, errors, predicates, printing, `DotImportMessage`, `Identical`, `CopyType`, method & field promotion, plus `.d.ts`/built-in namespace marks consumed by `internal/dts` and `internal/types/stdlib` | `internal/types/{types,universe,errors,predicates,interop,print,identity,methods,fields}.go` | |
| **Excluded: runtime / platform** | Using `go/types` directly | GoFront has JS interop (`Promise`, `Namespace`, `HostFunc`, `Dts`, `HostAny`, `Nullable`, `Dictionary`, `Shared`, `SIMD`), custom error formatting, and JS-identical `typeStr` | Custom model guarantees exact parity across checker, `.d.ts`, and backends |
| **Excluded: deferred** | Host/registry tables (`src/typechecker/types.js:53-410`) and `src/typechecker/stdlib/` | [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) | Separated into `internal/types/stdlib` |
| **Excluded: deferred** | Scope objects and checker-owned mutable side tables in `types.js` | `Scope`, `PackageScope` (`src/typechecker/types.js:1458-1682`); `declPackages`, `declFiles`, `bindTypeParamPeers`/`peersOf` WeakMaps (`:1359-1390`); `compositeLitIndices`/`compositeLitMaxIndex` (`:576-597`, read checker-written `_index` on AST nodes) | `03-checker/01` (`Scope`, universe registration, `Info` side-table); `internal/types` must not import `internal/ast` |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `e675f845` (2026-12-25; original probes on `ff333997`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Type kinds | JS types are objects keyed by `kind`: `basic`, `untyped`, `named`, `pointer`, `slice`, `array`, `map`, `struct`, `interface` (unions are `interface.unionConstraint`, plus `_typeSetEmbeds`, `_comparable`), `func` (`params`, `returns`, `variadic`, `async`), `tuple`, `typeParam` (`_blank`), `promise`, `simd` (`simd`, `elem`, `lanes`, `methods`), `shared` (`elem`, `shared`, `methods`), `namespace`, `generic`, and `builtin` (`{ kind: "builtin", name }`). No alias/union/package kind: aliases are resolved, a `basic` may carry an `alias` display name | `grep -rhoE 'kind: *"[a-z]…"' src/typechecker src/dts-parser.js`; `typeStr` cases (`src/typechecker/types.js:887-940`); `src/typechecker/stdlib/{index,shared,simd}.js` |
| Singletons | `BYTE = UINT8` and `RUNE = INT32` are the same objects (`src/typechecker/types.js:424,429`); `uintptr` is unexported (`:428`); `DECLARED_ANY`/`TAINTED_ANY` are flagged `any` variants; `ERROR` is an `*Interface` singleton (`:441`); `COMPARABLE` is a **`*Basic`** (`{ kind: "basic", name: "comparable" }` at `:487`), not an interface; untyped nil is `NIL` (`basic`), not an untyped kind; `UNTYPED_RUNE` is `untyped` int with `rune: true` | `src/typechecker/types.js:417-488` |
| `.d.ts` & built-in marks | `internal/dts` (`02-frontend/07`), `internal/types/stdlib` (`02-frontend/03`), checker, and JS backend read `Promise{Elem, Nullable}`, `Namespace{Name, Members, Types, Kinds, DtsType, Dictionary, Extends, Bases, ValueType, Pkg, BuiltinPath, Simd}`, `Basic.{Alias, Nullable, HostAny}`, `Func.{HostFunc, Dts, MinArgs, HasMinArgs, Ns, Nullable}`, `Slice.Nullable`, and `Tuple.Nullable` (`nullableUnion` marks any non-plain-`any` member `_nullable`) | Probe of `parseDts`/`parseDeclarationPackage` over `stdlib/` & fixtures; `src/dts-parser.js:1098-1152`; `src/typechecker/stdlib/{shared,simd}.js` |
| Promotion & AST-free invariant | JS keeps `promotedMethods` in a `WeakMap` (`types.js:1161`) so `copyType` of a struct does not share promotions, and `embeddedFieldName` reads `f.astType?.name` (`:1192`). In Go (`internal/types` must not import `internal/ast` and avoids mutable global WeakMaps), `StructField` holds pre-extracted `EmbeddedName string` (set by the checker from AST) and `Struct` holds `PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]` cleared to `nil` by `CopyType` | Read of `src/typechecker/types.js:1138-1210` |
| Surface | `types.js` exports **107** symbols (incl. `dotImportMessage` at `:883`, added by `05-hardening`); host/registry tables (`BROWSER_GLOBALS` … `NATIVES`, `:53-410`) move to `internal/types/stdlib` (`02-frontend/03`) | `grep -nE '^export ' src/typechecker/types.js \| wc -l` → 107 |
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
// Named{Name string; Underlying Type; TypeArgs []Type; SubstOf *Named; ...}
// Pointer{Base Type}   Slice{Elem Type; Nullable bool}   Array{Elem Type; Size int; HasSize bool}   Map{Key, Value Type}
// Struct{Name string; TypeArgs []Type; Fields *jscompat.OrderedMap[string, Type]; Methods *jscompat.OrderedMap[string, *Func]; StructFields []StructField; Embeds []Type; FieldOwner *jscompat.OrderedMap[string, string]; PromotedMethods *jscompat.OrderedMap[string, PromotedMethod]}
//   StructField{Names []string; Type Type; Tag string; Embedded bool; EmbeddedName string}
//   PromotedMethod{Depth int; ViaPtr bool; Source, MType *Func; Ambiguous bool}
// Interface{Name string; Methods *jscompat.OrderedMap[string, *Func] (source order); UnionConstraint *Union; TypeSetEmbeds []Type; Comparable bool}
// Func{Params, Returns []Type; Variadic, Async, HostFunc, Dts, Nullable bool; MinArgs int; HasMinArgs bool; Ns *Namespace}
// Tuple{Types []Type; Nullable bool}   TypeParam{Name string; Constraint Type; Blank bool}
// Promise{Elem Type; Nullable bool}
// SIMD{SIMD string; Elem Type; Lanes int; Methods *jscompat.OrderedMap[string, *Func]}
// Shared{Elem Type; Shared string; Methods *jscompat.OrderedMap[string, *Func]}
// Builtin{Name string}   Generic{Name string; Underlying Type; ...}
// Namespace{Name string; Members, Types *jscompat.OrderedMap[string, Type]; Kinds *jscompat.OrderedMap[string, string]; DtsType, Dictionary, Simd, Nullable bool; Extends []string; Bases []*Namespace; ValueType Type; Pkg, BuiltinPath string}

var (
	INT, INT8, INT16, INT32, INT64, UINT, UINT8, UINT16, UINT32, UINT64 *Basic
	FLOAT32, FLOAT64, COMPLEX64, COMPLEX128, STRING, BOOL, ANY, DECLARED_ANY, TAINTED_ANY, VOID, NIL, COMPARABLE *Basic
	BYTE = UINT8 // same pointer, as in JS
	RUNE = INT32 // same pointer, as in JS
	ERROR *Interface
	UNTYPED_INT, UNTYPED_FLOAT, UNTYPED_STRING, UNTYPED_BOOL, UNTYPED_RUNE, UNTYPED_COMPLEX *Untyped
)
// uintptr stays unexported. BASIC_TYPES, SIZED_INT_NAMES, SIZED_FLOAT_NAMES,
// CMP_OPS, LOG_OPS are ordered slices plus lookup helpers.

type TypeCheckError struct { File string; Line, Col int; Message, Hint, Source string }
func (e *TypeCheckError) Error() string // the exact JS message format (src/typechecker/types.js:15-44)
type UnsupportedError struct { Message string }
func (e *UnsupportedError) Error() string
```
Functions (Go names are the JS names exported, e.g. `typeStr` → `TypeStr`; signatures follow the JS parameters, JS option objects become parameters):
- Predicates (`src/typechecker/types.js:519-805`): `IsNumeric`, `IsInteger`, `IsFloat`, `IsString`, `IsBool`, `Is64BitInt`, `Is64BitUnsigned`, `UnderlyingOf` (≤32 named hops), `TypedArrayConstructorForElem`, `IsTypedArraySlice`, `IsComplex`, `IsPlainBoxUnderlying`, `IsComplex64`, `IsComplexOrNumeric`, `IsAny`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`, `IsNil`, `IsVoid`, `IsPointer`, `IsArray`, `IsUntyped`, `DefaultType`.
- Printing & messages (`:883-940`, `:1399-1436`): `DotImportMessage`, `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName`, `LOCAL_TYPE_SUFFIX`.
- Identity & copy (`:942-1160`): `Identical(a, b Type, ignoreTags bool) bool`, `CopyType` (clears `PromotedMethods = nil` on copied `*Struct`, matching JS's `WeakMap` non-sharing invariant).
- Promotion (`:1161-1358`, `:1380-1398`, `:1438-1457`): `IsAmbiguousPromotion`, `PromotesMethod`, `AmbiguousPromotions` (reading `Struct.PromotedMethods`), `EmbeddedFieldName` (reads `StructField.EmbeddedName` then `Type`, never AST), `IsPromotedStructField`, `PromotedFieldPath`, `FieldDepth`, `IsAmbiguousFieldSelector`, `IsMethodPromotedOverField`, `LiveStructFields`, `OwnStructFields`, `SelectsField`, `IsExported`, `CopyFieldOwner` (sets the owner while the struct is still being built, before it is shared), `BlankTypeParamName`, `IteratorYieldParams`.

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

- [ ] Task 1: `Type` interface and one struct per JS kind (18 kinds incl. `Namespace`, `Generic`, `Builtin`, `SIMD`, `Shared`, plus `.d.ts`/built-in marks `Nullable`, `Dts`, `Dictionary`, `BuiltinPath`, `Simd`, `Blank`, and `Struct.PromotedMethods`)
  - Files: `internal/types/types.go`
  - Test: `internal/types/types_test.go` (`Kind()` string of every struct; `Interface` methods keep insertion order; `Namespace` ordered members/types)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 2: singletons and basic tables (`BASIC_TYPES`, `SIZED_*_NAMES`, `COMPARABLE` as `*Basic`, `CMP_OPS`, `LOG_OPS`, `ERROR` as `*Interface`)
  - Files: `internal/types/universe.go`
  - Test: `internal/types/universe_test.go` (`BYTE == UINT8`, `RUNE == INT32` by pointer; `COMPARABLE.Kind() == "basic"`; `DECLARED_ANY`/`TAINTED_ANY` flags; `UNTYPED_RUNE` base `int` + `Rune`; table order)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 3: `TypeCheckError` and `UnsupportedError`
  - Files: `internal/types/errors.go`
  - Test: `internal/types/errors_test.go` (exact `Error()` text for file/no file, line/no line, hint, context line with caret, missing source line)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 4: numeric/kind predicates, `UnderlyingOf`, `DefaultType` (`src/typechecker/types.js:519-560,619-660,767-805`)
  - Files: `internal/types/predicates.go`
  - Test: `internal/types/predicates_test.go` (each predicate on basic, untyped, named-over-basic, pointer; `UnderlyingOf` stops after 32 hops)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 5: interop predicates (`TypedArrayConstructorForElem`, `IsTypedArraySlice`, `SignalOf`, `CallsSignalGet`, `AnyKind`, `MentionsTypeParam`; `:599-618,663-766`)
  - Files: `internal/types/interop.go`
  - Test: `internal/types/interop_test.go` (`[]float32` → `Float32Array`, `[]float64` stays plain, named element through a defined type, `AnyKind` results)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 6: `DotImportMessage`, `TypeStr`, `DisplayTypeName`, `DeclaredName`, `SuffixPackageName` (`:883-940,1399-1436`)
  - Files: `internal/types/print.go`
  - Test: `internal/types/print_test.go` (every kind incl. `untyped rune`, `basic.Alias`, `gofront/` prefix stripping, `Name__L<n>` locals, blank `TypeParam` `"_"`, `DotImportMessage`; expected strings taken from running JS `typeStr` on the same types)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 7: `Identical` (`:942-1160`)
  - Files: `internal/types/identity.go`
  - Test: `internal/types/identity_test.go` (named vs structural, anonymous structs/interfaces, `ignoreTags`, recursive types via the seen map, untyped `Rune` flag, unions/type-set embeds never identical)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 8: `CopyType`, method promotion (`IsAmbiguousPromotion`, `PromotesMethod`, `AmbiguousPromotions`, `EmbeddedFieldName`; `:1138-1210`)
  - Files: `internal/types/methods.go`
  - Test: `internal/types/methods_test.go` (multi-level and pointer embedding, ambiguous same-depth promotion, alias-named embedded field via `EmbeddedName`, `CopyType` clears `PromotedMethods` on copied struct)
  - Done when: `go test -v ./internal/types` passes
- [ ] Task 9: field promotion & helpers (`IsPromotedStructField` … `IsExported`, `CopyFieldOwner`, `BlankTypeParamName`, `IteratorYieldParams`; `:1212-1358,1380-1398,1438-1457`)
  - Files: `internal/types/fields.go`
  - Test: `internal/types/fields_test.go` (`PromotedFieldPath`, `FieldDepth`, field shadowing a promoted method, `LiveStructFields`/`OwnStructFields`, iterator signatures `func(yield func(K, V) bool)`)
  - Done when: `go test -race -count=5 -v ./internal/types` and `node scripts/check-go-layers.js` pass
