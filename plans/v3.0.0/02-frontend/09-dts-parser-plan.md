# .d.ts Parser & Parity Gate in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-types-model-plan.md](02-types-model-plan.md) (`internal/types` with `.d.ts` marks), [08-go-decls-templ-parser-and-parity-plan.md](08-go-decls-templ-parser-and-parity-plan.md) (`internal/parser`, `test/unit/go-frontend-parity.js`, `"dts"` stage in `test/unit/go-divergences.js`), and [10-go-workspace-and-daemon-plan.md](../01-prep/10-go-workspace-and-daemon-plan.md) (`internal/jscompat`, `internal/daemon`, `test/unit/go-bridge.js`). Split from the original `07-dts-parser-and-resolver-plan.md` so every task is ≤145 JS code LOC (≤135 logic LOC, ≤200 Go prod LOC) for `Qwen4 A3B` with zero forward-dependency compile breaks. Prerequisite for [10-package-resolver-plan.md](10-package-resolver-plan.md) and [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md). Re-audited on `a14b8df1` (`src/dts-parser.js` unchanged at 1,325L since tag `2.3.0` `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, and concrete test assertions (with Go `"parseDts"` RPC and JS `dtsToParityJSON` split into Tasks 13–14 and Task 15 honestly tagged `Frontier` for full-corpus parity debugging). **Model tier:** Qwen4 (Task 15: Frontier).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/dts` (character scanner, skip helpers, type expressions, declarations, declaration/namespace merging, qualification, declaration packages, deterministic parity JSON) and prove zero unallowlisted diffs against JS `parseDts`/`parseDeclarationPackage` via the `"parseDts"` daemon RPC.

**Done means:**
- `go test -race -count=5 ./internal/dts/... ./internal/daemon/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output, and `internal/dts/stubs.go` no longer exists.
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`"parseDts"` RPC) and JS `parseDts`/`parseDeclarationPackage` output for all 5 `stdlib/gofront/*/*.d.ts`, all 4 `example/*/src/*.d.ts`, all 7 top-level `test/unit/fixtures/*.d.ts`, all 8 nested fixture `.d.ts` files under `test/unit/fixtures/`, and every `.d.ts` source harvested from `test/unit/types/dts-dictionary.test.js`, `test/unit/types/dts-extends.test.js`, `test/unit/types/dts-keyword-members.test.js`, `test/unit/types/dts-namespaces.test.js`, `test/unit/types/dts-optional.test.js`, and `test/unit/compiler/lexer-parser.test.js` — with a per-suite harvested-input count > 0.
- `node scripts/check-go-layers.js` and `npm run check` pass with zero layer violations.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `.d.ts` scanner, parser, merger, qualifier, declaration packages, two-pass `$ref` `MarshalParityJSON`, `"parseDts"` RPC, `dtsToParityJSON`, isolated child-process harvester, and `.d.ts` parity test | `internal/dts/{scanner,stubs,skip,funcs_util,types,funcs,merge,qualify,decls,decls_class,members,parse,package,json}.go` (deleting `stubs.go` in Task 9), `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` | |
| **Excluded: deferred** | `internal/resolver` (`FileStamp`, `IMPORT_TARGET_RULES`, npm resolution, import binding) | [10-package-resolver-plan.md](10-package-resolver-plan.md) | Split so both plans stay crisp and ≤15 tasks |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/dts-parser.js` unchanged at 1,325L since tag `2.3.0` `383e69e2`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parseDts` shape & shared identity | Returns `{ types: Map, values: Map }` of 6 checker-shaped type kinds (`basic`, `func`, `namespace`, `promise`, `slice`, `tuple`) with `_dtsType`, `_scope` (set on every `_dtsType` inside `declare namespace` by `_parseNamespaceDecl`, compared by `Identical` in `src/typechecker/types.js` `identicalShape`), `_dictionary`, `_dts`, `_kinds`, `_bases`, `_valueType`, `_ns`, `_pkg`, `_nullable` across all 6 kinds, `_hostFunc`, `_hostAny`, `minArgs` (`0` is valid and occurs 215× across the 24 `.d.ts` files → Go `Func.HasMinArgs`), `variadic`, and `alias`. Not only `declare namespace`, also top-level `class` shares the exact same `namespace` (`_dtsType: true`) pointer in `types` and `values` (155× in `stdlib/`), and `enum` shares the same `declaredAny()` (`&types.Basic{Name: "any"}`, distinct from `types.ANY`) in both. `_bases` hold 255 resolved (non-nil) references across the 24 `.d.ts` files (86 forward + 169 backward, plus 6 `null` cross-package/external bases). `interface`/`class` (`DtsType: true`) leaves `Types == nil` and `Kinds == nil`, whereas `newNamespace` initializes non-nil empty `Types`/`Kinds` (checked by `qualifyNamespaceReferences` via `m?._kinds`) | Corpus probe over all 24 `.d.ts` files on `a14b8df1`; `src/dts-parser.js` (`declaredAny`, `_parseClassDecl`, `_parseNamespaceDecl`, `_parseTopLevelDecl`, `newNamespace`, `funcType`, `nullableUnion`, `linkBases`, `qualifyNamespaceReferences`) |
| Merge & declaration package | `mergeDeclaration(prior, next)` takes/returns `{ type, value }`; `mergeDts(parts)` deduplicates pointer-identical parts in first-seen order and merges in file order (returning single part unchanged); `parseDeclarationPackage(source, name)` returns `{ name, types, values, keys, requires }` (`/// <reference types="gofront/x" />`), tagging `_pkg` on `types` (fresh `seen` per top-level type), qualifying references (shared `seen`), and marking `_hostAny` in place while preserving `types`/`values` pointer identity for `enum`s via a pre-marking `same` set | `src/dts-parser.js` (`newNamespace`..`mergeDeclaration`, `tagPackage`..`parseDeclarationPackage`) |
| Scanner, quirks & RE2 | `DtsParser` is a character scanner (`eof`/`ch`/`skip`/`matchKw`, `@dictionary` comment tracking), not a token lexer; imports only `src/typechecker/types.js` (zero stdlib table imports). Block comments are **non-nested** (`/* /* */` ends at the first `*/`). All regexes in `src/dts-parser.js` (incl. `referencedPackages`) are RE2-safe. `src/dts-parser.js` has zero `throw` statements; malformed/truncated inputs return partial/empty results. Three subtle JS quirks must be preserved for parity: (1) `_parseDeclareModuleWrapper` calls `matchKw("declare") && matchKw("module")` without backtracking `pos` if `module` does not follow `declare`; (2) `_parseTemplateLit` checks `ch() !== "\`"` before advancing `pos`, so it advances past only the opening backtick; (3) top-level `enum` calls `skipBlock(); consume(";")` whereas namespace-member `enum` calls `_skipEnumBody()` | Read of `src/dts-parser.js` (`_skipBlockComment`, `_parseTemplateLit`, `_parseMember`, `_parseDeclareModuleWrapper`, `_parseTopLevelDecl`, `referencedPackages`); regex probe on `a14b8df1` |
| Member named `kind` & parity JSON | `TextTrack` and `DataTransferItem` in `stdlib/gofront/dom/dom.d.ts` declare a member literally named `kind`, so `ns.members` is a plain object `{ kind: { kind: "basic", name: "string" }, ... }` whose own `.kind` property is a type object, NOT a string discriminant. `dtsToParityJSON` MUST serialize `Namespace.members` and `Namespace.types` explicitly by structural field rather than generic `if (obj.kind)` inspection | Corpus field probe over all 24 `.d.ts` files on `a14b8df1` |
| Forward references & corpus counts | Static call-graph audit across Tasks 1–10 shows exactly 3 forward-referenced methods: `parseParams` (Task 4), `parseTupleType` (Task 4), and `parseBody` (Task 9). Corpus: 5 `stdlib/gofront/*/*.d.ts` + 4 `example/*/src/*.d.ts` + 7 top-level `test/unit/fixtures/*.d.ts` + 8 nested fixture `.d.ts` = 24 files; harvesting `DtsParser.prototype.parse` across the 6 test suites yields 204 unique sources (36–138 calls per suite: `dts-dictionary` 43, `dts-extends` 50, `dts-keyword-members` 47, `dts-namespaces` 138, `dts-optional` 52, `lexer-parser` 36) | Harvesting probe on `a14b8df1`; call-graph audit of `src/dts-parser.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package dts

// Result is parseDts's { types, values }: ordered (source order), lookup by name.
type Result struct {
	Types  *jscompat.OrderedMap[string, types.Type]
	Values *jscompat.OrderedMap[string, types.Type] // a namespace, class, or enum is the same pointer in both
}

type Entry struct { Type, Value types.Type } // mergeDeclaration's { type, value }

type DeclarationPackage struct {
	Name     string
	Types    *jscompat.OrderedMap[string, types.Type]
	Values   *jscompat.OrderedMap[string, types.Type]
	Keys     *jscompat.OrderedMap[string, string] // name → "gofront/<pkg>.<name>"
	Requires []string                             // non-nil; from /// <reference types="gofront/x" />
}

func ParseDts(source string) (*Result, error)
func MergeDts(parts []*Result) *Result
func MergeDeclaration(prior, next Entry) Entry
func ParseDeclarationPackage(source, name string) (*DeclarationPackage, error)

// Deterministic parity JSON for *Result or *DeclarationPackage.
func MarshalParityJSON(v any) ([]byte, error)
```

- **Temporary `internal/dts/stubs.go`**: stubs all 3 forward-referenced methods so every task compiles and passes tests with zero forward-dependency breaks (`dtsParam` lives in `scanner.go`, never in `stubs.go`):
  - `func (p *DtsParser) parseParams() []dtsParam` (removed in Task 4)
  - `func (p *DtsParser) parseTupleType(inReturn bool) types.Type` (removed in Task 4)
  - `func (p *DtsParser) parseBody(ns *types.Namespace) *jscompat.OrderedMap[string, types.Type]` (removed in Task 9, when `stubs.go` is deleted)
- **Parity JSON wire format (`MarshalParityJSON` ↔ JS `dtsToParityJSON`)**:
  - `*Result`: `{"types": [[k, v], ...], "values": [[k, v], ...]}`; `*DeclarationPackage`: `{"name": s, "types": [[k, v], ...], "values": [[k, v], ...], "keys": [[k, v], ...], "requires": [...]}`. Ordered `[k, v]` entry arrays preserve insertion order across JSON round-trips (for `Namespace.Members`/`Namespace.Types`, iterate in `jscompat.ObjectKeysOrder` matching JS `Object.keys`; for `Namespace.Kinds`, `Result.{Types,Values}`, and `DeclarationPackage.{Types,Values,Keys}`, iterate `OrderedMap.Entries()` matching JS `Map` insertion order).
  - **Two-pass `$ref` cycle & forward-`_bases` tracking**:
    - Pass 1 traverses `types` then `values` (and within each node: `members` in `ObjectKeysOrder`, `types` in `ObjectKeysOrder` when non-nil, `params[i]`, `returns[i]`, `_ns`, `_valueType`, `elem`, tuple `types[i]`, **skipping `_bases`**) and records the first-seen canonical owner path ID of every `*types.Namespace` (`types.<name>`, `values.<name>`, `.members.<k>`, `.types.<k>`, `.params[<i>]`, `.returns[<i>]`, `._ns`, `._valueType`, `.elem`, `[<i>]`).
    - Pass 2 serializes each `*types.Namespace` in full exactly once at its owner path (when `curPath == owners[ns] && !emitted[ns]`), emitting `{"$ref": owners[ns]}` for every repeat and every non-nil `_bases[i]` (`null` for `nil` base).
    - String encoding uses `jscompat.Stringify` (no HTML escaping of `<`/`>`/`&` or U+2028/U+2029), and `"parseDts"` wraps the `[]byte` in `json.RawMessage` so `encoding/json` embeds the pre-serialized parity JSON object without re-marshaling Go structs (note: Go's outer `json.Marshal` in `internal/daemon/server.go` still HTML-escapes `<`/`>`/`&` on the NDJSON wire, which Node's `JSON.parse` decodes back identically).
- In-place rewrites (`linkBases`, `qualifyReferences`, `markHostAny`) run only on types built by the same call, before return; nothing returned is mutated afterwards (singleton `types.ANY`/`types.FLOAT64`/etc. are never mutated).
- Daemon RPC (`internal/daemon/handlers.go`): `"parseDts"`: params `{"source": string, "pkgName": string}` → `pkgName == ""` → `{"result": json.RawMessage(<dts.MarshalParityJSON(*Result)>)}`, else `{"package": json.RawMessage(<dts.MarshalParityJSON(*DeclarationPackage)>)}`; invalid JSON params → `RPCError{Kind: ErrKindUsage, Message: err.Error()}`; parse failure → `RPCError{Kind: ErrKindCompile, Message: err.Error()}`; marshal failure → `RPCError{Kind: ErrKindInternal, Message: err.Error()}`.

### 2. Invariants & Safety Bounds
- Layer 2 (`internal/dts` → `internal/types`, `internal/jscompat` at layer 8; never imports `internal/types/stdlib` or `internal/ast`).
- All returned lists and maps are source-ordered (`jscompat.OrderedMap`); Go maps are lookup-only (`01-prep/10` *Deterministic output*).
- `DtsParser` never mutates `internal/types` singletons: `nullableUnion` shallow-copies via `types.CopyType` before setting `Nullable = true`; `markHostAny` allocates a fresh `*types.Basic` with `HostAny = true`; `declaredAny()` returns `&types.Basic{Name: "any"}` (distinct pointer from `types.ANY`).
- `Namespace.Types` and `Namespace.Kinds` are `nil` for `interface`/`class` (`DtsType: true`) and non-nil empty maps for `declare namespace` (`newNamespace`), preserving the `m.Kinds != nil` check in `qualifyNamespaceReferences`.

### 3. Edge Cases & Error Handling
- **EOF & slice-bounds safety**: in JS, `src[pos]` returns `undefined` past EOF and `skipStringLit`/`_parseTemplateLit`/`_readStringLit` can increment `pos` past `src.length`. In Go, `eof()` checks `p.pos >= len(p.src)`, `ch()`/`ch1()` return `0` at EOF, and every increment guards `!p.eof()` so `p.pos` never exceeds `len(p.src)` and truncated/garbage inputs never panic.
- **Non-throwing parser**: matching `src/dts-parser.js` (zero `throw` statements; tested by `test/unit/compiler/lexer-parser.test.js`), malformed or truncated `.d.ts` input returns partial/empty results with `nil` error rather than failing.
- **`pickMarks` in `mergeNamespaces`**: copy only non-zero mark fields (`DtsType`, `Dictionary`, `Scope`, `Bases`, `ValueType`, `Pkg`, `Nullable`, `BuiltinPath`, `Simd`) from `a` then `b` onto `out` so absent marks on `b` do not overwrite present marks on `a`.
- **Non-ASCII in comments/strings** (e.g. `—` in `test/unit/fixtures/typed_dom.d.ts`): all `.d.ts` syntax delimiters and identifier chars (`[a-zA-Z0-9_$]`) are ASCII (`< 0x80`), so byte-indexed scanning matches JS code-unit scanning identically without UTF-16 conversion; `_followsDictMark` checks Unicode whitespace via `unicode.IsSpace` (plus `\ufeff`) so it matches JS `/^\s*$/`.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Tasks 1–14 are sized for `Qwen4`; Task 15 is honestly tagged `Frontier` (full-corpus parity debugging). Every task compiles and passes `go test` sequentially with zero forward dependencies.

### Scanner, Skip Helpers & Type Expressions (`internal/dts`)

- [ ] Task 1: Scanner foundation, `TS_PRIMITIVES`/modifier tables, `declaredAny`, comments with `@dictionary` tracking, `readStringLit`, and `stubs.go` (`internal/dts/scanner.go`, `internal/dts/stubs.go`)
  - Files: `internal/dts/scanner.go`, `internal/dts/stubs.go`, `internal/dts/scanner_test.go`
  - Spec:
    - Package `dts` (`internal/dts`, layer 2; imports `strings`, `unicode`, `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`). NEVER import `internal/types/stdlib` or `internal/ast`.
    - JS anchors: `src/dts-parser.js` (`TS_PRIMITIVES`, `declaredAny`, `DICTIONARY_MARK`, `SKIP_MODIFIERS`, `DtsParser` constructor, `eof`, `ch`, `ch1`, `_skipLineComment`, `_skipBlockComment`, `_noteComment`, `_followsDictMark`, `skip`, `peek`, `startsWith`, `matchKw`, `readIdent`, `consume`, `_readStringLit`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `ANY`, `BOOL`, `FLOAT32`, `FLOAT64`, `INT`..`INT64`, `NIL`, `STRING`, `UINT`..`UINT64`, `VOID` | `types.ANY`, ..., `types.VOID` (`internal/types/universe.go`, `02-frontend/02` Task 2) |
      | `{ kind: "basic", name: "any" }` | `&types.Basic{Name: "any"}` (`internal/types/types.go`, `02-frontend/02` Task 1) |
      | `Namespace` / `OrderedMap` | `*types.Namespace`, `*jscompat.OrderedMap[string, types.Type]` (`02-frontend/02`, `01-prep/10`) |
    - Exact unexported tables, types, and methods in `internal/dts/scanner.go`:
      - `const dictionaryMark = "@dictionary"`
      - `var tsPrimitives = map[string]types.Type{...}` (exact **27** entries matching `TS_PRIMITIVES`: `number: types.FLOAT64`, `int: types.INT`, `int8: types.INT8`, `int16: types.INT16`, `int32: types.INT32`, `int64: types.INT64`, `uint: types.UINT`, `uint8: types.UINT8`, `uint16: types.UINT16`, `uint32: types.UINT32`, `uint64: types.UINT64`, `byte: types.UINT8`, `rune: types.INT32`, `float32: types.FLOAT32`, `float64: types.FLOAT64`, `string: types.STRING`, `boolean: types.BOOL`, `bool: types.BOOL`, `void: types.VOID`, `any: types.ANY`, `never: types.ANY`, `unknown: types.ANY`, `object: types.ANY`, `null: types.NIL`, `undefined: types.NIL`, `symbol: types.ANY`, `bigint: types.ANY`). Read-only lookup map!
      - `var skipModifiers = []string{"export", "declare", "abstract", "readonly", "static", "public", "private", "protected", "override"}` (exact 9 entries in JS order).
      - `func declaredAny() *types.Basic { return &types.Basic{Name: "any"} }` (fresh pointer every call, NEVER `types.ANY`).
      - `type dtsParam struct { name string; typ types.Type; variadic bool; optional bool }` (defined here — NOT in `stubs.go`, which is deleted in Task 9!).
      - `type DtsParser struct { src string; pos int; dictEnd int; hasDictEnd bool; nsPath []string }` + `func newDtsParser(source string) *DtsParser` (unexported constructor used by `ParseDts` and white-box `package dts` tests; external callers use `ParseDts`/`ParseDeclarationPackage`).
      - Byte helpers: `isIdentByte(b byte) bool` (`(b >= 'a' && b <= 'z') || (b >= 'A' && b <= 'Z') || (b >= '0' && b <= '9') || b == '_' || b == '$'`), `eof() bool` (`p.pos >= len(p.src)`), `ch() byte` (`0` if `eof()`), `ch1() byte` (`0` if `p.pos+1 >= len(p.src)`).
      - Comments: `skipLineComment()` (captures `start := p.pos`, advances until `eof() || ch() == '\n'`, calls `noteComment(start)`), `skipBlockComment()` (captures `start := p.pos`, `p.pos += 2`, advances until `eof() || (ch() == '*' && ch1() == '/')` — **non-nested!** — if `!eof()` `p.pos += 2`, calls `noteComment(start)`), `noteComment(start int)` (if `strings.Contains(p.src[start:p.pos], dictionaryMark)` sets `p.dictEnd = p.pos; p.hasDictEnd = true`).
      - `followsDictMark(declStart int) bool`: returns `false` unless `p.hasDictEnd && p.dictEnd <= declStart`; checks every rune `r` in `p.src[p.dictEnd:declStart]` satisfies `(unicode.IsSpace(r) && r != 0x0085) || r == '\ufeff'` (exact ECMAScript `/^\s$/` across all Unicode code points in Go 1.26, excluding U+0085 NEL and including U+FEFF BOM; zero regex).
      - `skip()`: skips `' '`, `'\t'`, `'\r'`, `'\n'`, `//` line comments, `/*` block comments.
      - `peek() byte`: calls `p.skip()`; returns `0` if `p.eof()` else `p.ch()`.
      - `startsWith(s string) bool`: `if p.eof() { return false }; return strings.HasPrefix(p.src[p.pos:], s)`.
      - `matchKw(kw string) bool`: calls `p.skip()`, checks `p.startsWith(kw)`, rejects if `p.pos+len(kw) < len(p.src) && isIdentByte(p.src[p.pos+len(kw)])`, advances `p.pos += len(kw)`, returns `true`.
      - `readIdent() string`: calls `p.skip()`, `start := p.pos`, loops `!p.eof() && isIdentByte(p.ch())`, returns `p.src[start:p.pos]`.
      - `consume(b byte) bool`: calls `p.skip()`, if `!p.eof() && p.ch() == b` `{ p.pos++; return true }`, else `false`.
      - `readStringLit() (string, bool)`: calls `p.skip()`, `q := p.ch()`, if `q != '"' && q != '\''` return `("", false)`; `p.pos++`; `start := p.pos`; loops `!p.eof() && p.ch() != q` `{ p.pos++ }`; `s := p.src[start:p.pos]`; if `!p.eof()` `{ p.pos++ }` (EOF-safe!); return `(s, true)`.
    - Exact stubs in `internal/dts/stubs.go`:
      - `func (p *DtsParser) parseParams() []dtsParam { panic("not yet ported: parseParams") }`
      - `func (p *DtsParser) parseTupleType(inReturn bool) types.Type { panic("not yet ported: parseTupleType") }`
      - `func (p *DtsParser) parseBody(ns *types.Namespace) *jscompat.OrderedMap[string, types.Type] { panic("not yet ported: parseBody") }`
    - Gotchas: `dictEnd == 0` is a valid byte index, so `hasDictEnd bool` MUST be used (never `dictEnd != 0`); `readStringLit` MUST guard `!p.eof()` before the closing-quote `p.pos++` so unterminated strings never push `p.pos > len(p.src)`; block comments MUST NOT nest (`/* /* */ foo` stops at the first `*/` leaving `foo`).
    - Non-goals: `skipStringLit`/`skipGenerics`/`skipBlock`/`skipTypeExpr` land in Task 2.
  - Test: `internal/dts/scanner_test.go` — concrete `input -> expected` assertions:
    - `matchKw("type")` on `"typeX"` → `false` (pos unchanged), on `"type X"` → `true` (`readIdent() -> "X"`)
    - `skip()` on `"/* /* */ after"` → stops at `"after"` (non-nested block comment)
    - `followsDictMark`: `"/** @dictionary */\n\t interface"` → `true`; `"// @dictionary\n foo"` after consuming `foo` → `false`; `"/* @dictionary */"` followed by non-whitespace `"x"` → `false`
    - `readStringLit`: `"'hello'"` → `("hello", true)`, `""` → `("", false)`, `"'unterminated"` → `("unterminated", true)` with `p.pos == len(p.src)` (no panic)
    - `declaredAny() != types.ANY` and two `declaredAny()` calls return distinct pointers
    - `len(tsPrimitives) == 27` (verify exact count: 27 keys: `number`, `int`, `int8`, `int16`, `int32`, `int64`, `uint`, `uint8`, `uint16`, `uint32`, `uint64`, `byte`, `rune`, `float32`, `float64`, `string`, `boolean`, `bool`, `void`, `any`, `never`, `unknown`, `object`, `null`, `undefined`, `symbol`, `bigint`)
    - `node scripts/check-go-layers.js` passes.
  - Done when: `go test -v ./internal/dts -run Scanner`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 2: Skip helpers (`skip.go`) and `funcType` / `nullableUnion` (`funcs_util.go`)
  - Files: `internal/dts/skip.go`, `internal/dts/funcs_util.go`, `internal/dts/scanner_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `strings`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`skipStringLit`, `skipGenerics`, `skipBlock`, `_trackBracketDepth`, `skipTypeExpr`, `funcType`, `nullableUnion`).
    - Dependency table:
      | JS helper / singleton | Existing Go symbol/signature |
      |---|---|
      | `VOID`, `ANY`, `*Func`, `*Slice`, `*Tuple`, `*Basic`, `*Promise`, `*Namespace` | `internal/types/{universe,types}.go` (`02-frontend/02` Tasks 1–2) |
      | `{ ...t, _nullable: true }` | `types.CopyType(t types.Type) types.Type` (`internal/types/methods.go`, `02-frontend/02` Task 9) |
      | `DtsParser`, `dtsParam`, `eof`/`ch`/`skip`/`peek` | `internal/dts/scanner.go` (Task 1) |
    - Exact unexported methods in `internal/dts/skip.go`:
      - `func (p *DtsParser) skipStringLit()`: `if p.eof() { return }`; `q := p.ch(); p.pos++`; loops `!p.eof() && p.ch() != q`: if `p.ch() == '\\' && !p.eof()` `{ p.pos++ }`; if `!p.eof()` `{ p.pos++ }`; after loop `if !p.eof() { p.pos++ }` (EOF-safe on trailing `\` or unterminated string!).
      - `func (p *DtsParser) skipGenerics()`: `if p.peek() != '<' { return }`; `d := 1; p.pos++`; loops `!p.eof() && d > 0`: `'<'` → `d++`, `'>'` → `d--`, `'"'`/`'\''` → `p.skipStringLit(); continue`; `p.pos++`.
      - `func (p *DtsParser) skipBlock()`: `p.skip(); if p.ch() != '{' { return }`; `d := 1; p.pos++`; loops `!p.eof() && d > 0`: `'{'` → `d++`, `'}'` → `d--`, `'"'`/`'\''` → `p.skipStringLit(); continue`; `p.pos++`.
      - `func trackBracketDepth(c byte, depths *[4]int) bool`: index in `"<([{"` increments `depths[oi]`; index in `">)]}"` decrements `depths[ci]` when `> 0`.
      - `func (p *DtsParser) skipTypeExpr(stopAt string)`: if `stopAt == ""` defaults to `";,)}{"`; `var depths [4]int`; loops `!p.eof()`: `trackBracketDepth` → `p.pos++; continue`; if `depths == [4]int{} && strings.IndexByte(stopAt, p.ch()) >= 0` → `break`; if `p.ch() == '"' || p.ch() == '\''` → `p.skipStringLit(); continue`; `p.pos++`.
    - Exact unexported functions in `internal/dts/funcs_util.go`:
      - `func funcType(params []dtsParam, ret types.Type) *types.Func`:
        ```go
        isVariadic := false
        firstOptional := -1
        pTypes := make([]types.Type, len(params))
        for i, pr := range params {
            if pr.variadic { isVariadic = true }
            if pr.optional && firstOptional < 0 { firstOptional = i }
            pt := pr.typ
            if pr.variadic {
                if sl, ok := pt.(*types.Slice); ok { pt = sl.Elem }
            }
            pTypes[i] = pt
        }
        var returns []types.Type
        if tup, ok := ret.(*types.Tuple); ok {
            if len(tup.Types) > 0 {
                returns = append([]types.Type(nil), tup.Types...)
            } else {
                returns = []types.Type{types.VOID}
            }
        } else {
            returns = []types.Type{ret}
        }
        fn := &types.Func{
            Params:     pTypes,
            Returns:    returns,
            Variadic:   isVariadic,
            HostFunc:   true,
            HasMinArgs: firstOptional >= 0,
        }
        if firstOptional >= 0 { fn.MinArgs = firstOptional }
        return fn
        ```
      - `func nullableUnion(members []types.Type) types.Type`:
        - If `len(members) == 0` return `types.ANY`.
        - Filter `concrete` excluding `*types.Basic` with `Name == "nil"`.
        - If `len(concrete) == len(members) || len(concrete) == 0` return `members[0]`.
        - `t := concrete[0]`; if `b, ok := t.(*types.Basic); ok && b.Name == "any" && b.Alias == ""` return `t` (plain `any` stays unmarked!).
        - Shallow-copy `cp := types.CopyType(t)` and set `Nullable = true` across all 6 nullable concrete types (`*types.Basic`, `*types.Func`, `*types.Slice`, `*types.Promise`, `*types.Tuple`, `*types.Namespace`); return `cp`.
    - Gotchas: `pTypes` MUST be non-nil `[]types.Type{}` when `len(params) == 0`; `HasMinArgs: true, MinArgs: 0` when param 0 is optional (`f(a?: number)`), vs `HasMinArgs: false` when no param is optional; `nullableUnion` MUST NOT mutate `types.STRING` or any input pointer (`types.STRING.Nullable` stays `false`!); `nullableUnion([&Basic{Name:"any", Alias:"Foo"}, types.NIL])` MUST mark `Nullable: true` because `Alias != ""`.
    - Non-goals: `parseType` and `parseParams` land in Tasks 3–4.
  - Test: extend `internal/dts/scanner_test.go` — `skipGenerics` on `<Record<"key", string>>` consumes all; `skipBlock` on `{ key: "value"; other: 'text'; }` consumes all; `skipTypeExpr("]")` on `[a: [string, number]]` stops at outer `]`; `skipTypeExpr(")")` on `(a: (x: number) => void)` stops at outer `)`; unterminated `"abc\` at EOF in `skipStringLit` does not panic; `funcType` with 0 params (`Params != nil, len == 0, HostFunc == true, HasMinArgs == false`), optional param 0 (`HasMinArgs == true, MinArgs == 0`), rest `...x: string[]` (`Variadic == true`, param unwrapped to `types.STRING`), empty tuple return (`[types.VOID]`) vs 2-elem tuple return; `nullableUnion`: `[types.STRING, types.NIL]` returns copy with `Nullable: true` and `types.STRING.Nullable == false`, `[types.ANY, types.NIL]` returns `types.ANY` (`Nullable: false`), `[&types.Basic{Name:"any", Alias:"Foo"}, types.NIL]` returns copy with `Nullable: true`, `[types.NIL, types.NIL]` returns `types.NIL`.
  - Done when: `go test -v ./internal/dts -run Scanner` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 3: Type expression parsing (`internal/dts/types.go`)
  - Files: `internal/dts/types.go`, `internal/dts/types_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`parseType`, `_parseTypeNoUnion`, `_parseParenType`, `_parseTemplateLit`, `_parseNumericLit`, `_parseNamedType`, `_parsePromise`, `_parseBaseType`).
    - Existing Go dependencies (Tasks 1–2): `tsPrimitives`, `DtsParser` scanner/skip methods, `funcType`, `nullableUnion`, stubbed `parseParams` and `parseTupleType` (`internal/dts/stubs.go`), `types.{ANY,BOOL,FLOAT64,STRING,Basic,Slice,Tuple,Promise}`.
    - Exact unexported methods in `internal/dts/types.go`:
      - `func (p *DtsParser) parseType(inReturn bool) types.Type`: parses `first := p.parseTypeNoUnion(inReturn)`, collects `members := []types.Type{first}`; loops `p.skip(); !p.eof() && (p.ch() == '|' || p.ch() == '&')`: `isUnion := p.ch() == '|'; p.pos++; m := p.parseTypeNoUnion(inReturn); if isUnion { members = append(members, m) }`; returns `nullableUnion(members)`.
      - `func (p *DtsParser) parseTypeNoUnion(inReturn bool) types.Type`: skips `readonly`/`unique` loop; `matchKw("typeof")` → `p.skipTypeExpr(";,)}{"); return types.ANY`; `matchKw("keyof")` → `p.parseType(false); return types.ANY`; skips leading `|`/`&` (`p.skip(); if p.ch() == '|' || p.ch() == '&' { p.pos++ }`); `base := p.parseBaseType(inReturn)`; loops `p.skip(); p.startsWith("[]")`: `p.pos += 2`, if `_, isTuple := base.(*types.Tuple); isTuple` `{ base = &types.Slice{Elem: &types.Slice{Elem: types.ANY}} }` else `{ base = &types.Slice{Elem: base} }`; returns `base`.
      - `func (p *DtsParser) parseParenType(inReturn bool) types.Type`: saves `start := p.pos; p.pos++`, calls `p.skipTypeExpr(")")`, `p.consume(')')`, `p.skip()`; if `!p.startsWith("=>")` restores `end := p.pos; p.pos = start + 1; inner := p.parseType(inReturn); p.pos = end; return inner`; else `p.pos = start; params := p.parseParams(); p.skip(); if p.startsWith("=>") { p.pos += 2 }; ret := p.parseType(true); fn := funcType(params, ret); fn.Dts = true; return fn`.
      - `func (p *DtsParser) parseTemplateLit() types.Type`: exact JS loop `for !p.eof() && p.ch() != '`' { p.pos++ }; if !p.eof() { p.pos++ }; return types.STRING`.
      - `func (p *DtsParser) parseNumericLit() types.Type`: advances while `!p.eof()` and byte is `[0-9._-]`; returns `types.FLOAT64`.
      - `func (p *DtsParser) parseNamedType(name string) types.Type`: if `prim, ok := tsPrimitives[name]; ok` `{ p.skipGenerics(); return prim }`; if `name == "true" || name == "false"` `{ return types.BOOL }` (no `skipGenerics`!); if `name == "Promise" && p.peek() == '<'` `{ return p.parsePromise() }`; `p.skipGenerics()`; `qualified := name; for !p.eof() && p.ch() == '.' { p.pos++; qualified += "." + p.readIdent() }`; returns `&types.Basic{Name: "any", Alias: qualified}`.
      - `func (p *DtsParser) parsePromise() types.Type`: `p.pos++` (`<`), `elem := p.parseType(false)`, `p.skip()`, advances until `eof() || ch() == '>'`, `p.consume('>')`, returns `&types.Promise{Elem: elem}`.
      - `func (p *DtsParser) parseBaseType(inReturn bool) types.Type`: `p.skip()`, switches on `c := p.ch()`: `'['` → `p.parseTupleType(inReturn)`, `'{'` → `p.skipBlock(); return types.ANY`, `'('` → `p.parseParenType(inReturn)`, `'"'`/`'\''` → `p.skipStringLit(); return types.STRING`, `` '`' `` → `p.parseTemplateLit()`, digit or `'-'` followed by digit (`p.ch1()`) → `p.parseNumericLit()`, else `name := p.readIdent()`; if `name == ""` `{ if !p.eof() { p.pos++ }; return types.ANY }`; returns `p.parseNamedType(name)`.
    - Gotchas: `parseNamedType` checks `p.ch() == '.'` WITHOUT calling `p.skip()` first (matching JS `while (this.ch() === ".")`); `parseParenType` MUST guard `p.startsWith("=>")` before `p.pos += 2` so truncated input never overruns `len(p.src)`; leading `|` in `| string | number` skips `|` and parses `string` as member 0; `(T | null)[]` yields `*types.Slice{Elem: &types.Basic{Name: "any", Alias: "T", Nullable: true}}`.
    - Non-goals: `parseParams` (`(...) => R`) and `parseTupleType` (`[T, U]`) land in Task 4.
  - Test: `internal/dts/types_test.go` — concrete `input -> expected` assertions via `newDtsParser(s).parseType(inReturn)`:
    - `"number" -> types.FLOAT64`, `"int" -> types.INT`, `"uint32" -> types.UINT32`, `"float32" -> types.FLOAT32`, `"byte" -> types.UINT8`, `"rune" -> types.INT32`, `"boolean" -> types.BOOL`, `"true" -> types.BOOL`, `"\"ok\"" -> types.STRING`, `"-42.5" -> types.FLOAT64`
    - `"dom.EventTarget" -> &Basic{Name:"any", Alias:"dom.EventTarget"}`, `"Promise<string>" -> &Promise{Elem: types.STRING}`
    - `"(Foo | null)[]" -> &Slice{Elem: &Basic{Name:"any", Alias:"Foo", Nullable:true}}`
    - `"((string | null))[]" -> &Slice{Elem: &Basic{Name:"string", Nullable:true}}`
    - `"string | number" -> types.STRING`, `"null | string" -> &Basic{Name:"string", Nullable:true}`, `"| string | null" -> &Basic{Name:"string", Nullable:true}`, `"null | undefined" -> types.NIL`
    - `"readonly string[]" -> &Slice{Elem: types.STRING}`, `"typeof Foo" -> types.ANY`, `"keyof Bar" -> types.ANY`, `"{ a: number }" -> types.ANY`, `""` (EOF) → `types.ANY` without panic.
  - Done when: `go test -v ./internal/dts -run Types` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 4: Parameter lists and tuple types (`internal/dts/funcs.go`, remove 2 stubs from `internal/dts/stubs.go`)
  - Files: `internal/dts/funcs.go`, `internal/dts/stubs.go`, `internal/dts/types_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`_parseTupleElement`, `_parseTupleType`, `parseParams`).
    - Existing Go dependencies (Tasks 1–3): `dtsParam`, `DtsParser` scanner methods, `parseType` (`internal/dts/types.go`), `types.{ANY,Slice,Tuple}`.
    - Stub edits in `internal/dts/stubs.go`: **remove** `parseParams` and `parseTupleType` (leaving ONLY `parseBody`).
    - Exact unexported methods in `internal/dts/funcs.go`:
      - `func (p *DtsParser) parseTupleElement() types.Type`: `p.skip()`; if `p.startsWith("...")` `{ p.pos += 3 }`; `savedPos := p.pos; ident := p.readIdent()`; if `ident != ""` `{ p.skip(); if p.ch() == '?' { p.pos++; p.skip() }; if p.ch() == ':' { p.pos++; return p.parseType(false) } }`; `p.pos = savedPos; return p.parseType(false)`.
      - `func (p *DtsParser) parseTupleType(inReturn bool) types.Type`: `p.consume('[')`; `elements := []types.Type{}` (non-nil!); loops `!p.eof() && p.peek() != ']'`: `p.skip(); if p.ch() == ']' { break }`; `elements = append(elements, p.parseTupleElement())`; `p.skip(); if p.ch() != ',' { break }`; `p.pos++`; `p.consume(']')`; if `inReturn` `{ return &types.Tuple{Types: elements} }`; return `&types.Slice{Elem: types.ANY}`.
      - `func (p *DtsParser) parseParams() []dtsParam`: `p.consume('(')`; `params := []dtsParam{}` (non-nil!); loops `!p.eof() && p.peek() != ')'`: `p.skip(); if p.ch() == ')' { break }`; `isRest := p.startsWith("..."); if isRest { p.pos += 3 }`; `name := p.readIdent(); if name == "" { name = "_" }`; `p.skip(); optional := p.consume('?')`; `var typ types.Type = types.ANY`; `p.skip(); if p.ch() == ':' { p.pos++; typ = p.parseType(false) }`; `params = append(params, dtsParam{name: name, typ: typ, variadic: isRest, optional: optional})`; `p.skip(); if p.ch() != ',' { break }`; `p.pos++`; `p.consume(')')`; return `params`.
    - Gotchas: `parseTupleType(false)` returns `&types.Slice{Elem: types.ANY}` (parameter/var position), while `parseTupleType(true)` returns `&types.Tuple{Types: elements}` (return position, including through `(null | [string, number])` because `parseParenType`/`parseType` propagate `inReturn`!); `[string, number][]` in `inReturn == true` turns the `Tuple` into `&types.Slice{Elem: &types.Slice{Elem: types.ANY}}` via Task 3's `parseTypeNoUnion`.
    - Non-goals: declarations and merging land in Tasks 5–10.
  - Test: extend `internal/dts/types_test.go` — `"(a: number, b?: string, ...rest: int[]) => void"` → `*types.Func{Dts: true, HostFunc: true, Variadic: true, HasMinArgs: true, MinArgs: 1, Params: [FLOAT64, STRING, INT], Returns: [VOID]}`; `"(() => void) | null"` → `*types.Func{Dts: true, Nullable: true}`; `"(x?: int) => void"` → `HasMinArgs: true, MinArgs: 0`; `"[a: string, b?: number]"` with `inReturn: true` → `*types.Tuple{Types: [STRING, FLOAT64]}` and with `inReturn: false` → `*types.Slice{Elem: ANY}`; `"(null | [string, number])"` with `inReturn: true` → `*types.Tuple{Types: [STRING, FLOAT64], Nullable: true}`; `"[]"` with `inReturn: true` → `*types.Tuple{Types: []}` (non-nil empty); truncated `"(a: string"` does not panic.
  - Done when: `go test -v ./internal/dts -run Types` and `go vet . ./cmd/... ./internal/...` pass

### Merging & Qualification (`internal/dts`)

- [ ] Task 5: Declaration merging, `MergeDeclaration`, `MergeDts`, and `linkBases` (`internal/dts/merge.go`)
  - Files: `internal/dts/merge.go`, `internal/dts/merge_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`newNamespace`, `isPackageNs`, `kindOfType`, `namespaceEntries`, `declareInNamespace`, `mergeNamespaces`, `mergeDts`, `pickMarks`, `withNamespaceMembers`, `namespaceIn`, `mergeDeclaration`, `linkBases`).
    - Dependency table:
      | JS construct | Existing Go symbol/signature |
      |---|---|
      | `new Map()` / `new Set()` insertion order | `jscompat.NewOrderedMap[K, V]()`, `jscompat.NewOrderedSet[K]()` (`internal/jscompat/ordered.go`, `01-prep/10` Task 5) |
      | `Object.keys(obj)` order | `jscompat.ObjectKeysOrder(keys []string) []string` (`internal/jscompat/ordered.go`, `01-prep/10` Task 5) |
      | `Namespace` / `Func` | `*types.Namespace`, `*types.Func` (`internal/types/types.go`, `02-frontend/02` Task 1) |
    - Exact exported & unexported symbols in `internal/dts/merge.go`:
      - `type Result struct { Types *jscompat.OrderedMap[string, types.Type]; Values *jscompat.OrderedMap[string, types.Type] }`
      - `type Entry struct { Type, Value types.Type }`
      - `func newNamespace(name string) *types.Namespace`: returns `&types.Namespace{Name: name, Members: jscompat.NewOrderedMap[string, types.Type](), Types: jscompat.NewOrderedMap[string, types.Type](), Kinds: jscompat.NewOrderedMap[string, string]()}`.
      - `func isPackageNs(t types.Type) bool`: `ns, ok := t.(*types.Namespace); return ok && !ns.DtsType`.
      - `func kindOfType(t types.Type) string`: `"pkg"` if `isPackageNs(t)` else `"type"`.
      - `func namespaceEntries(ns *types.Namespace) []types.Type`: returns `Members.Values()` in `jscompat.ObjectKeysOrder(ns.Members.Keys())` order followed by `Types.Values()` in `jscompat.ObjectKeysOrder(ns.Types.Keys())` order (when `ns.Types != nil`), matching JS `[...Object.values(ns.members), ...Object.values(ns.types ?? {})]`.
      - `func declareInNamespace(ns *types.Namespace, name string, entry Entry)`: merges `Entry{Type: prevT, Value: prevV}` with `entry` via `MergeDeclaration`, writing non-nil `merged.Type` to `ns.Types` + `ns.Kinds.Set(name, kindOfType(merged.Type))` and non-nil `merged.Value` to `ns.Members`.
      - `func copyMarks(dst, src *types.Namespace)`: copies ONLY non-zero mark fields from `src` onto `dst` (`DtsType`, `Dictionary`, `Scope`, `Bases`, `ValueType`, `Pkg`, `Nullable`, `BuiltinPath`, `Simd` — NOT `Name`, `Members`, `Types`, `Kinds`, `Extends`).
      - `func mergeNamespaces(a, b *types.Namespace) *types.Namespace`: creates `out := newNamespace(a.Name)`, calls `copyMarks(out, a)` then `copyMarks(out, b)`; builds ordered name union `names := jscompat.NewOrderedSet[string]()` adding `jscompat.ObjectKeysOrder(a.Types.Keys())`, `jscompat.ObjectKeysOrder(b.Types.Keys())`, `jscompat.ObjectKeysOrder(a.Members.Keys())`, `jscompat.ObjectKeysOrder(b.Members.Keys())`; for each `name`, merges `a` and `b` via `MergeDeclaration` and writes to `out.Types`/`out.Kinds`/`out.Members`. Neither `a` nor `b` is mutated!
      - `func withNamespaceMembers(v types.Type, ns *types.Namespace) types.Type`: if `n, ok := v.(*types.Namespace); ok && n.DtsType` → return `ns`; if `f, ok := v.(*types.Func); ok` → `cp := *f; cp.Ns = ns; return &cp`; else `cp := *ns; cp.ValueType = v; return &cp`.
      - `func namespaceIn(v types.Type) *types.Namespace`: if `isPackageNs(v)` return `v.(*types.Namespace)`; if `f, ok := v.(*types.Func); ok` return `f.Ns`; return `nil`.
      - `func MergeDeclaration(prior, next Entry) Entry`: exact JS logic:
        ```go
        mergeSide := func(a, b types.Type, fn func(ns, other, a, b types.Type) types.Type) types.Type {
            if a == nil { return b }
            if b == nil { return a }
            ns, other := b, a
            if isPackageNs(a) { ns, other = a, b }
            if isPackageNs(a) && isPackageNs(b) {
                return mergeNamespaces(a.(*types.Namespace), b.(*types.Namespace))
            }
            return fn(ns, other, a, b)
        }
        typ := mergeSide(prior.Type, next.Type, func(ns, other, _, b types.Type) types.Type {
            if isPackageNs(ns) && ns != other { return other }
            return b
        })
        val := mergeSide(prior.Value, next.Value, func(ns, other, a, b types.Type) types.Type {
            nsA, nsB := namespaceIn(a), namespaceIn(b)
            if nsA == nil && nsB == nil { return b }
            var held *types.Namespace
            switch {
            case nsA != nil && nsB != nil: held = mergeNamespaces(nsA, nsB)
            case nsA != nil: held = nsA
            default: held = nsB
            }
            target := b
            if isPackageNs(ns) { target = other }
            return withNamespaceMembers(target, held)
        })
        return Entry{Type: typ, Value: val}
        ```
      - `func MergeDts(parts []*Result) *Result`: deduplicates `parts` by `*Result` pointer in first-seen order (skipping `nil` entries); if `len(files) == 1` returns `files[0]` unchanged; otherwise allocates fresh `Types`/`Values` `OrderedMap`s, iterates each `file`, builds `names := jscompat.NewOrderedSet[string]()` over `file.Types.Keys()` then `file.Values.Keys()`, merges via `MergeDeclaration`.
      - `func linkBases(decls []types.Type, lookup func(string) types.Type)`: for each `d` in `decls`, if `ns, ok := d.(*types.Namespace); ok && ns.DtsType && len(ns.Extends) > 0`: allocates `bases := make([]*types.Namespace, len(ns.Extends))` where `bases[i]` is `b` if `b, ok := lookup(n).(*types.Namespace); ok && b.DtsType` else `nil`, and assigns `ns.Bases = bases`.
    - Gotchas: `MergeDeclaration` and `mergeNamespaces` MUST NEVER mutate `a`, `b`, `prior`, or `next`; `withNamespaceMembers` MUST shallow-copy `*types.Func` and `*types.Namespace`; `copyMarks` MUST NOT overwrite a non-zero mark on `a` with a zero mark on `b`; `MergeDts([]*Result{r, r})` deduplicates to `[r]` and returns `r` directly (pointer-identical!).
    - Non-goals: qualification and `_hostAny` marking land in Task 6.
  - Test: `internal/dts/merge_test.go` — concrete assertions:
    - Interface/type/function/class/const/enum + `declare namespace` in BOTH declaration orders (matching `test/unit/types/dts-namespaces.test.js` B1–B7): function keeps `*types.Func` with `Ns`, class/const/enum yield `ValueType` or `ns`, `prior`/`next` unmutated
    - Two namespaces with non-zero marks (`a.Pkg = "dom"`, `b.Dictionary = true`) → merged has BOTH `Pkg == "dom"` and `Dictionary == true` without mutating `a` or `b`
    - Two functions each carrying a namespace (`fn1.Ns`, `fn2.Ns`) → merged keeps `fn2` with `Ns = mergeNamespaces(fn1.Ns, fn2.Ns)`
    - `MergeDts([]*Result{r})` and `MergeDts([]*Result{r, r})` return exact pointer `r`; `MergeDts([]*Result{r1, r2})` merges in file order without mutating `r1`/`r2`; `MergeDts(nil)` returns non-nil empty `Result`
    - `linkBases` resolves forward `_dtsType` bases, leaves non-`_dtsType` or missing names as `nil`, skips interfaces with `len(Extends) == 0` (`Bases == nil`).
  - Done when: `go test -v ./internal/dts -run Merge` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 6: Package tagging, reference qualification, `referencedPackages`, and `markHostAny` (`internal/dts/qualify.go`)
  - Files: `internal/dts/qualify.go`, `internal/dts/qualify_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `regexp`, `strings`, `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`tagPackage`, `declarationTypeKey`, `qualifyReferences`, `rewriteReferences`, `qualifyNamespaceReferences`, `referencedPackages`, `markHostAny`).
    - Existing Go dependencies (Task 5): `namespaceEntries` (`internal/dts/merge.go`), `jscompat.ObjectKeysOrder`, `types.{Basic,Namespace,Func,Slice,Promise,Tuple}`.
    - Exact unexported regex & functions in `internal/dts/qualify.go`:
      - `var refPkgRE = regexp.MustCompile("(?m)^///\\s*<reference\\s+types=\"gofront/([a-z0-9]+)\"")` (RE2-safe!).
      - `func tagPackage(t types.Type, pkg string, seen map[types.Type]bool)`: if `ns, ok := t.(*types.Namespace); !ok || seen[ns] { return }`; `seen[ns] = true`; if `ns.DtsType` `{ ns.Pkg = pkg }`; for each `m` in `namespaceEntries(ns)` recurse.
      - `func declarationTypeKey(pkg, name string) string { return "gofront/" + pkg + "." + name }`.
      - `func qualifyReferences(t types.Type, pkg string, names, requires map[string]bool, seen map[types.Type]bool)`: calls `rewriteReferences(t, rename, seen)` where `rename(n)`: `dot := strings.IndexByte(n, '.')`; if `names[n] || (dot > 0 && names[n[:dot]])` return `declarationTypeKey(pkg, n)`; if `dot > 0 && requires[n[:dot]]` return `declarationTypeKey(n[:dot], n[dot+1:])`; return `n`.
      - `func rewriteReferences(t types.Type, rename func(string) string, seen map[types.Type]bool)`: returns if `t == nil || seen[t]`; `seen[t] = true`; switches on: `*types.Basic` (if `v.Alias != ""` `{ v.Alias = rename(v.Alias) }`), `*types.Namespace` (walks `namespaceEntries(v)`, walks `v.ValueType`, rewrites `v.Extends[i] = rename(v.Extends[i])` when `len(v.Extends) > 0`), `*types.Func` (walks `v.Params`, `v.Returns`, `v.Ns`), `*types.Slice`/`*types.Promise` (walks `v.Elem`), `*types.Tuple` (walks `v.Types`).
      - `func qualifyNamespaceReferences(ns *types.Namespace)`: calls `qualifyNsRec(ns, nil, make(map[*types.Namespace]bool))`:
        ```go
        type nsScope struct { path string; ns *types.Namespace }
        func qualifyNsRec(ns *types.Namespace, outer []nsScope, done map[*types.Namespace]bool) {
            if ns == nil || done[ns] { return }
            done[ns] = true
            path := ns.Name
            if len(outer) > 0 { path = outer[len(outer)-1].path + "." + ns.Name }
            scopes := append(append([]nsScope(nil), outer...), nsScope{path: path, ns: ns})
            declares := func(sc nsScope, first string, dotted bool) bool {
                if dotted {
                    m, ok := sc.ns.Members.Get(first)
                    if !ok { return false }
                    sub, ok := m.(*types.Namespace)
                    return ok && sub.Kinds != nil
                }
                k, ok := sc.ns.Kinds.Get(first)
                return ok && k == "type"
            }
            rename := func(n string) string {
                dot := strings.IndexByte(n, '.')
                first := n
                if dot >= 0 { first = n[:dot] }
                for i := len(scopes) - 1; i >= 0; i-- {
                    if declares(scopes[i], first, dot >= 0) {
                        return scopes[i].path + "." + n
                    }
                }
                return n
            }
            seen := make(map[types.Type]bool)
            for _, m := range namespaceEntries(ns) {
                if sub, ok := m.(*types.Namespace); ok && sub.Kinds != nil {
                    qualifyNsRec(sub, scopes, done)
                } else {
                    rewriteReferences(m, rename, seen)
                }
            }
        }
        ```
      - `func referencedPackages(source string) []string`: allocates non-nil `out := []string{}`, runs `refPkgRE.FindAllStringSubmatch(source, -1)`, appends `m[1]`, returns `out`.
      - `func markHostAny(t types.Type, seen map[types.Type]bool) types.Type`:
        - If `t == nil` return `nil`.
        - If `b, ok := t.(*types.Basic); ok`: if `b.Name == "any" && b.Alias == ""` `{ cp := *b; cp.HostAny = true; return &cp }`; return `b` (NEVER mutates `types.ANY`!).
        - If `seen[t]` return `t`; `seen[t] = true`.
        - Switches on `*types.Namespace` (rewrites each `k` in `jscompat.ObjectKeysOrder(v.Members.Keys())` via `v.Members.Set(k, walk(m))`, each `k` in `jscompat.ObjectKeysOrder(v.Types.Keys())` when `v.Types != nil` via `v.Types.Set(k, walk(m))`, and `v.ValueType` if non-nil), `*types.Func` (rewrites `v.Params[i]`, `v.Returns[i]`, and `v.Ns` if non-nil — preserving `*types.Namespace` type assertion cleanly since `markHostAny` returns the same `*types.Namespace` pointer!), `*types.Slice`/`*types.Promise` (`v.Elem`), `*types.Tuple` (`v.Types[i]`); returns `t`.
    - Gotchas: `sub.Kinds != nil` (NOT `sub.Kinds.Len() > 0`!) distinguishes a `declare namespace` (even an empty one!) from an `interface`/`class` (`Kinds == nil`) in `qualifyNamespaceReferences`; `markHostAny` MUST NEVER mutate `types.ANY` (`types.ANY.HostAny` remains `false`); `referencedPackages` MUST return non-nil `[]string{}` when none match; `rewriteReferences` MUST record every visited node (including `*types.Basic`) in `seen` before calling `rename`, so a shared `*types.Basic{Alias: "Foo"}` pointer is qualified once (`"gofront/dom.Foo"`) rather than double-qualified.
    - Non-goals: `ParseDeclarationPackage` wrapper lands in Task 11.
  - Test: `internal/dts/qualify_test.go` — `declarationTypeKey("dom", "Node") -> "gofront/dom.Node"`; `tagPackage` tags nested `_dtsType` interfaces inside a `declare namespace` without tagging the `declare namespace` itself; `qualifyReferences` qualifies own type `"Node" -> "gofront/dom.Node"`, own namespace member `"N.Foo" -> "gofront/dom.N.Foo"`, required package `"dom.Event" -> "gofront/dom.Event"`, and leaves unknown `"Other.X"` unchanged; `qualifyNamespaceReferences` qualifies bare `Foo -> Outer.Inner.Foo`, outer `OT -> Outer.OT`, sibling namespace `Inner.Deep -> Outer.Inner.Deep`, and treats an empty `declare namespace Empty {}` (`Kinds != nil`) as a namespace while ignoring `interface I {}` (`Kinds == nil`); `referencedPackages` returns `[]string{"dom", "canvas"}` on two `/// <reference ... />` lines and non-nil `[]string{}` on empty source; `markHostAny` marks plain `ANY` and `declaredAny()` with `HostAny: true` without mutating `types.ANY`, leaves aliased `Basic{Name:"any", Alias:"Foo"}` unmarked (`HostAny: false`), and terminates on cyclic namespaces.
  - Done when: `go test -v ./internal/dts -run Qualify` and `go vet . ./cmd/... ./internal/...` pass

### Declarations, Members & Top-Level Parse (`internal/dts`)

- [ ] Task 7: Modifiers, `skipEnumBody`, and func/new-sig/type declarations (`internal/dts/decls.go`)
  - Files: `internal/dts/decls.go`, `internal/dts/parser_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `strings`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`_skipEnumBody`, `_skipModifiers`, `_matchModifier`, `_namesMember`, `_parseFuncDecl`, `_parseMemberNewSig`, `_parseTypeDecl`).
    - Existing Go dependencies (Tasks 1–4): `DtsParser` scanner/skip/type/param methods, `skipModifiers`, `declaredAny`, `funcType`, `types.{ANY,VOID,Func}`.
    - Exact unexported methods in `internal/dts/decls.go`:
      - `func (p *DtsParser) skipEnumBody()`: `p.skip(); p.consume('{')`; loops `!p.eof() && p.ch() != '}'`: `p.readIdent(); p.skip(); if p.ch() == '=' { p.pos++; p.skipTypeExpr(",}") }; p.consume(',')`; `p.consume('}')`. Guard against zero progress on garbage inside `{...}` (if `p.pos == prev` and `!p.eof() && p.ch() != '}'` `{ p.pos++ }` so malformed enum bodies like `enum E { @ }` never infinite-loop!).
      - `func (p *DtsParser) skipModifiers()`: loops trying each `mod` in `skipModifiers` via `p.matchModifier(mod)` until none matches.
      - `func (p *DtsParser) matchModifier(mod string) bool`: `start := p.pos`; if `!p.matchKw(mod)` return `false`; `p.skip()`; if `p.namesMember(":?(<")` `{ p.pos = start; return false }`; return `true`.
      - `func (p *DtsParser) namesMember(chars string) bool`: if `chars == ""` defaults to `":?(<"`; return `!p.eof() && strings.IndexByte(chars, p.ch()) >= 0`.
      - `func (p *DtsParser) parseFuncDecl() (name string, val *types.Func)`: `name = p.readIdent(); p.skipGenerics(); params := p.parseParams(); p.skip(); var ret types.Type = types.VOID; if p.ch() == ':' { p.pos++; ret = p.parseType(true) }; p.consume(';'); return name, funcType(params, ret)`.
      - `func (p *DtsParser) parseMemberNewSig()`: `p.skipGenerics(); p.parseParams(); p.skip(); if p.ch() == ':' { p.pos++; p.parseType(false) }; p.consume(';')`.
      - `func (p *DtsParser) parseTypeDecl() (name string, typ types.Type)`: `name = p.readIdent(); p.skipGenerics(); p.skip(); typ = types.ANY; if p.ch() == '=' { p.pos++; typ = p.parseType(false) }; p.consume(';'); if typ == types.ANY { typ = declaredAny() }; return name, typ`.
    - Gotchas: `parseTypeDecl` compares `typ == types.ANY` by pointer identity — `type U = unknown;`, `type B;` (no `=`), and `type A = any;` ALL become `declaredAny()` (distinct pointer from `types.ANY`), whereas `type F = Foo;` (`&Basic{Name:"any", Alias:"Foo"} != types.ANY`) keeps its `Alias`; `matchModifier("readonly")` MUST backtrack on `"readonly: boolean"` and `"static<T>(x: T): T"`; `skipEnumBody` MUST advance on unexpected punctuation inside `{...}` to prevent an infinite loop on malformed input.
    - Non-goals: class/interface/namespace/var decls land in Task 8.
  - Test: `internal/dts/parser_test.go` — `skipModifiers` skips `"export declare readonly "` before `"const"` and stops before `"readonly: boolean"` and `"static<T>()"`; `skipEnumBody` skips `"{ A = 1, B = \"x\", C }"` and terminates on malformed `"{ @@@ }"`; `parseFuncDecl` on `"foo<T>(a: number, b?: string): [int, bool];"` returns `name: "foo"`, `HasMinArgs: true, MinArgs: 1`, `Returns: [INT, BOOL]`; `parseTypeDecl` on `"U = unknown;"`, `"B;"`, `"A = any;"` all return `typ != types.ANY` (`Basic{Name:"any"}`), while `"F = Foo;"` keeps `Alias: "Foo"`.
  - Done when: `go test -v ./internal/dts -run Parser` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 8: Heritage/`extends`, class/interface (`@dictionary`), namespace (`Scope`), and var decls (`internal/dts/decls_class.go`)
  - Files: `internal/dts/decls_class.go`, `internal/dts/parser_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `strings`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`_readHeritageName`, `_parseExtends`, `_parseClassDecl`, `_parseNamespaceDecl`, `_parseVarDecl`).
    - Existing Go dependencies (Tasks 1–6): `DtsParser` scanner/skip/type methods, `newNamespace`/`linkBases` (`internal/dts/merge.go`), `qualifyNamespaceReferences` (`internal/dts/qualify.go`), stubbed `parseBody` (`internal/dts/stubs.go`).
    - Exact unexported methods in `internal/dts/decls_class.go`:
      - `func (p *DtsParser) readHeritageName() string`: `name := p.readIdent()`; loops `!p.eof() && p.ch() == '.'` `{ p.pos++; name += "." + p.readIdent() }`; `p.skipGenerics()`; returns `name`.
      - `func (p *DtsParser) parseExtends() []string`: `var bases []string`; if `p.matchKw("extends")`: loop `p.skip(); if base := p.readHeritageName(); base != "" { bases = append(bases, base) }; p.skip(); if !p.consume(',') { break }`; returns `bases`.
      - `func (p *DtsParser) parseClassDecl(dictionary bool) (name string, ns *types.Namespace)`: `name = p.readIdent(); p.skipGenerics(); p.skip(); bases := p.parseExtends()`; loops `!p.eof() && p.ch() != '{'` `{ p.pos++ }`; `p.consume('{')`; `body := p.parseBody(nil)`; `p.consume('}'); p.consume(';')`; builds `ns = &types.Namespace{Name: name, Members: body, DtsType: true, Dictionary: dictionary}` (`Types: nil`, `Kinds: nil`!); if `len(bases) > 0` `{ ns.Extends = bases }`; returns `name, ns`.
      - `func (p *DtsParser) parseNamespaceDecl() (name string, ns *types.Namespace)`:
        ```go
        name = p.readIdent()
        if name == "" {
            if s, ok := p.readStringLit(); ok { name = s }
        }
        p.skip()
        p.consume('{')
        ns = newNamespace(name)
        p.nsPath = append(p.nsPath, name)
        path := strings.Join(p.nsPath, ".")
        p.parseBody(ns)
        p.nsPath = p.nsPath[:len(p.nsPath)-1]
        p.consume('}')
        p.consume(';')
        linkBases(ns.Types.Values(), func(n string) types.Type {
            t, _ := ns.Types.Get(n)
            return t
        })
        for _, e := range ns.Kinds.Entries() {
            if e.Value == "type" {
                if t, ok := ns.Types.Get(e.Key); ok {
                    if dt, ok := t.(*types.Namespace); ok && dt.DtsType {
                        dt.Scope = path
                    }
                }
            }
        }
        if len(p.nsPath) == 0 {
            qualifyNamespaceReferences(ns)
        }
        return name, ns
        ```
      - `func (p *DtsParser) parseVarDecl() (name string, typ types.Type)`: `name = p.readIdent(); p.skip(); p.consume('?'); typ = types.ANY; if p.ch() == ':' { p.pos++; typ = p.parseType(false) }; p.skip(); if p.ch() == '=' { p.pos++; p.skipTypeExpr(";,)}{") }; p.consume(';'); return name, typ`.
    - Gotchas: `parseClassDecl` MUST leave `ns.Types == nil` and `ns.Kinds == nil` (distinguishing `interface`/`class` from `declare namespace`!); `parseClassDecl` skips `implements ...` via `for !p.eof() && p.ch() != '{' { p.pos++ }`; `parseNamespaceDecl` pops `p.nsPath` before checking `len(p.nsPath) == 0` so only the outermost namespace calls `qualifyNamespaceReferences(ns)`.
    - Non-goals: `parseBody` and member parsing land in Task 9.
  - Test: extend `internal/dts/parser_test.go` — `readHeritageName` on `"dom.EventTarget<T>" -> "dom.EventTarget"`; `parseExtends` on `"extends Base, dom.EventTarget<T> implements Ignored {"` returns `["Base", "dom.EventTarget"]` and on `"{}"` returns `nil`; `parseVarDecl` on `"VERSION: string = \"1.0\";"` returns `("VERSION", types.STRING)`, on `"opt?: int;"` returns `("opt", types.INT)`, and on `"untyped = 1;"` returns `("untyped", types.ANY)` (`parseClassDecl` and `parseNamespaceDecl` call `parseBody`, which is still a panicking stub in `stubs.go`, so they compile-check in Task 8 and are runtime-tested in Task 9 once `parseBody` lands).
  - Done when: `go test -v ./internal/dts -run Parser` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 9: Member & body parsing (`internal/dts/members.go`) and deletion of `internal/dts/stubs.go`
  - Files: `internal/dts/members.go`, `internal/dts/stubs.go` (deleted), `internal/dts/parser_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`parseBody`, `_declareMember`, `_parseMember`, `_parseMemberDefault`).
    - Existing Go dependencies (Tasks 1–8): `DtsParser` scanner/skip/type/param/decl/class methods, `declareInNamespace` (`internal/dts/merge.go`), `Entry`, `declaredAny`, `funcType`, `jscompat.NewOrderedMap`.
    - **Delete `internal/dts/stubs.go`** completely (zero stubs remain in `internal/dts`).
    - Exact unexported methods in `internal/dts/members.go`:
      - `func (p *DtsParser) parseBody(ns *types.Namespace) *jscompat.OrderedMap[string, types.Type]`: `members := jscompat.NewOrderedMap[string, types.Type]()`; if `ns != nil` `{ members = ns.Members }`; loops `!p.eof() && p.peek() != '}'` calling `p.parseMember(members, ns)`; returns `members`.
      - `func (p *DtsParser) declareMember(out *jscompat.OrderedMap[string, types.Type], ns *types.Namespace, name string, entry Entry)`: if `name == ""` return; if `ns != nil` `{ declareInNamespace(ns, name, entry) }` else if `entry.Value != nil` `{ out.Set(name, entry.Value) }` else if `entry.Type != nil` `{ out.Set(name, entry.Type) }`.
      - `func (p *DtsParser) parseMember(out *jscompat.OrderedMap[string, types.Type], ns *types.Namespace)`:
        - `p.skip(); if p.eof() || p.ch() == '}' { return }`
        - `dictionary := p.followsDictMark(p.pos)`
        - `p.skipModifiers(); p.skip(); if p.eof() || p.ch() == '}' { return }`
        - `kw := p.readIdent(); if kw == "" { if !p.eof() { p.pos++ }; return }`
        - `p.skip()`
        - Keyword-named member check: `chars := ":?(<"; if kw == "new" { chars = ":?" }; if p.namesMember(chars) { p.parseMemberDefault(kw, out); return }`.
        - Switch on `kw`:
          - `"function"`: `name, val := p.parseFuncDecl(); p.declareMember(out, ns, name, Entry{Value: val})`
          - `"new"`: `p.parseMemberNewSig()`
          - `"type"`: `name, typ := p.parseTypeDecl(); p.declareMember(out, ns, name, Entry{Type: typ})`
          - `"interface"`, `"class"`: `name, decl := p.parseClassDecl(dictionary); p.declareMember(out, ns, name, Entry{Type: decl})` (NOTE: both interface AND class inside a namespace declare `Entry{Type: decl}` ONLY — value is `nil`!)
          - `"namespace"`, `"module"`: `name, decl := p.parseNamespaceDecl(); p.declareMember(out, ns, name, Entry{Type: decl, Value: decl})`
          - `"enum"`: `name := p.readIdent(); p.skipEnumBody(); typ := declaredAny(); p.declareMember(out, ns, name, Entry{Type: typ, Value: typ})` (NOTE: uses `skipEnumBody()`, NOT `skipBlock()`!)
          - `"const"`, `"let"`, `"var"`: `name, typ := p.parseVarDecl(); p.declareMember(out, ns, name, Entry{Value: typ})`
          - default: `p.parseMemberDefault(kw, out)`.
      - `func (p *DtsParser) parseMemberDefault(name string, out *jscompat.OrderedMap[string, types.Type])`: `p.skip(); p.consume('?'); p.skipGenerics(); p.skip()`; if `p.ch() == '('` `{ params := p.parseParams(); p.skip(); var ret types.Type = types.VOID; if p.ch() == ':' { p.pos++; ret = p.parseType(true) }; p.consume(';'); out.Set(name, funcType(params, ret)) }` else if `p.ch() == ':'` `{ p.pos++; typ := p.parseType(false); p.consume(';'); out.Set(name, typ) }` else `{ p.skipTypeExpr(";,)}{"); p.consume(';') }`.
    - Gotchas: `interface`/`class` inside a namespace body pass `Entry{Type: decl}` (NOT `Value: decl`), unlike top-level `class` in Task 10; `new: string` and `new?: int` are members named `"new"` while `new(a: int): E` and `new<T>(x: T): E` are construct signatures skipped by `parseMemberNewSig`; `parseClassDecl` leaves `Types == nil, Kinds == nil` while `parseNamespaceDecl` sets non-nil `Types`/`Kinds` and stamps `Scope = path` on every `_dtsType` inside the namespace.
    - Non-goals: top-level `ParseDts` driver lands in Task 10.
  - Test: extend `internal/dts/parser_test.go` — port parser-level cases from `test/unit/types/dts-keyword-members.test.js` (all 14 keyword names as property, method, generic method, optional, `new: string` vs `new(a: int): E`, `readonly type: string`), `dts-dictionary.test.js` (`@dictionary` inside namespace), `dts-namespaces.test.js` (`Scope` set to `"Outer.Inner"` on nested `_dtsType`, unqualified `Deep` qualified to `Outer.Inner.Deep`, `interface Foo` + `const Foo` sharing one name inside `ns`), `dts-extends.test.js` (`extends` + `linkBases` inside namespace), and `dts-optional.test.js` (optional/rest method params).
  - Done when: `go test -v ./internal/dts -run Parser`, `go vet . ./cmd/... ./internal/...`, and `test ! -e internal/dts/stubs.go` pass
- [ ] Task 10: Top-level `ParseDts`, `declare module` wrapper, and top-level decl dispatch (`internal/dts/parse.go`)
  - Files: `internal/dts/parse.go`, `internal/dts/parse_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`_parseDeclareModuleWrapper`, `parse`, `_declareTop`, `_parseTopLevelDecl`, `parseDts`).
    - Existing Go dependencies (Tasks 1–9): `DtsParser`, `Result`, `Entry`, `MergeDeclaration`, `linkBases`, `declaredAny`, `parseTypeDecl`/`parseClassDecl`/`parseNamespaceDecl`/`parseFuncDecl`/`parseVarDecl`, `jscompat.NewOrderedMap`.
    - Exact exported & unexported symbols in `internal/dts/parse.go`:
      - `func ParseDts(source string) (*Result, error)`: constructs `p := newDtsParser(source)` and returns `p.parse(), nil`.
      - `func (p *DtsParser) parseDeclareModuleWrapper()`: exact JS behavior (NO backtracking of `"declare"`!): `if p.matchKw("declare") && p.matchKw("module") { if s, ok := p.readStringLit(); !ok || s == "" { p.readIdent() }; p.skip(); p.consume('{') }`.
      - `func (p *DtsParser) parse() *Result`:
        - Allocates `typesMap := jscompat.NewOrderedMap[string, types.Type]()` and `valuesMap := jscompat.NewOrderedMap[string, types.Type]()`.
        - `p.skip(); p.parseDeclareModuleWrapper()`.
        - Loops `!p.eof() && p.peek() != '}'`: `p.skip(); if p.eof() || p.ch() == '}' { break }`; `dictionary := p.followsDictMark(p.pos)`; `p.skipModifiers(); p.skip(); if p.eof() || p.ch() == '}' { break }`; `kw := p.readIdent(); if kw == "" { if !p.eof() { p.pos++ }; continue }`; `p.skip(); p.parseTopLevelDecl(kw, typesMap, valuesMap, dictionary)`.
        - Calls `linkBases(typesMap.Values(), func(n string) types.Type { t, _ := typesMap.Get(n); return t })`.
        - Returns `&Result{Types: typesMap, Values: valuesMap}`.
      - `func (p *DtsParser) declareTop(typesMap, valuesMap *jscompat.OrderedMap[string, types.Type], name string, entry Entry)`: if `name == ""` return; looks up existing `pt, _ := typesMap.Get(name)` and `pv, _ := valuesMap.Get(name)`; merges via `MergeDeclaration(Entry{Type: pt, Value: pv}, entry)`; writes non-nil `merged.Type` to `typesMap` and non-nil `merged.Value` to `valuesMap`.
      - `func (p *DtsParser) parseTopLevelDecl(kw string, typesMap, valuesMap *jscompat.OrderedMap[string, types.Type], dictionary bool)`:
        - `"import"`, `"export"`: `p.skipTypeExpr(";,)}{"); p.consume(';')`
        - `"type"`: `name, typ := p.parseTypeDecl(); p.declareTop(..., Entry{Type: typ})`
        - `"interface"`: `name, ns := p.parseClassDecl(dictionary); p.declareTop(..., Entry{Type: ns})`
        - `"class"`: `name, ns := p.parseClassDecl(dictionary); p.declareTop(..., Entry{Type: ns, Value: ns})` (SAME `*types.Namespace` pointer in both!)
        - `"namespace"`, `"module"`: `name, ns := p.parseNamespaceDecl(); p.declareTop(..., Entry{Type: ns, Value: ns})`
        - `"enum"`: `name := p.readIdent(); p.skipBlock(); p.consume(';'); typ := declaredAny(); p.declareTop(..., Entry{Type: typ, Value: typ})` (NOTE: top-level `enum` calls `skipBlock(); consume(';')`, matching JS!)
        - `"function"`: `name, val := p.parseFuncDecl(); p.declareTop(..., Entry{Value: val})`
        - `"const"`, `"let"`, `"var"`: `name, typ := p.parseVarDecl(); p.declareTop(..., Entry{Value: typ})`
        - default: `p.skipTypeExpr(";,)}{"); p.consume(';')`.
    - Gotchas: `parseDeclareModuleWrapper` MUST match JS's non-backtracking `matchKw("declare") && matchKw("module")`; top-level `class` puts the SAME `*types.Namespace` pointer in both `Types` and `Values`, while `interface` puts it ONLY in `Types`; top-level `enum` puts the SAME `declaredAny()` pointer in both `Types` and `Values` and uses `skipBlock(); consume(';')`; truncated/garbage inputs never error or panic (`ParseDts` returns `(res, nil)`).
    - Non-goals: `ParseDeclarationPackage` and `MarshalParityJSON` land in Tasks 11–12.
  - Test: `internal/dts/parse_test.go` — parse all 7 top-level `test/unit/fixtures/*.d.ts` (`dom_test.d.ts`, `http_client.d.ts`, `import_test.d.ts`, `math.d.ts`, `tuple_test.d.ts`, `type_alias.d.ts`, `typed_dom.d.ts`, read via `filepath.Join("..", "..", "test", "unit", "fixtures", name)` since `go test ./internal/dts` runs with cwd `internal/dts/`) cleanly with `err == nil` and non-empty results; `declare module "foo" { export function f(): int; }` parses `f`; truncated input (`"declare function good(): string;\ndeclare function truncated(x: string"`) parses `good` with `err == nil`; garbage input (`"@@@ ??? !!! %%% ^^^"`) returns empty `Types`/`Values` with `err == nil`; verify exact pointer identity `res.Types.Get("C") == res.Values.Get("C")` for `declare class C {}`, `declare namespace N {}`, and `declare enum E { A }`.
  - Done when: `go test -race -v ./internal/dts` and `go vet . ./cmd/... ./internal/...` pass

### Declaration Packages, Parity JSON & Daemon Gate

- [ ] Task 11: `DeclarationPackage` and `ParseDeclarationPackage` (`internal/dts/package.go`)
  - Files: `internal/dts/package.go`, `internal/dts/package_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - JS anchors: `src/dts-parser.js` (`parseDeclarationPackage`).
    - Existing Go dependencies (Tasks 5, 6, 10): `ParseDts`, `tagPackage`, `declarationTypeKey`, `qualifyReferences`, `referencedPackages`, `markHostAny`, `jscompat.NewOrderedMap`.
    - Exact exported type & function in `internal/dts/package.go`:
      - `type DeclarationPackage struct { Name string; Types *jscompat.OrderedMap[string, types.Type]; Values *jscompat.OrderedMap[string, types.Type]; Keys *jscompat.OrderedMap[string, string]; Requires []string }`
      - `func ParseDeclarationPackage(source, name string) (*DeclarationPackage, error)`:
        ```go
        res, err := ParseDts(source)
        if err != nil { return nil, err }
        names := make(map[string]bool, res.Types.Len())
        for _, k := range res.Types.Keys() { names[k] = true }
        requires := referencedPackages(source) // non-nil []string
        required := make(map[string]bool, len(requires))
        for _, r := range requires { required[r] = true }
        seen := make(map[types.Type]bool)
        for _, t := range res.Types.Values() {
            tagPackage(t, name, make(map[types.Type]bool)) // fresh seen per top-level type!
            qualifyReferences(t, name, names, required, seen)
        }
        for _, t := range res.Values.Values() {
            qualifyReferences(t, name, names, required, seen)
        }
        same := make(map[string]bool)
        for _, e := range res.Types.Entries() {
            if v, ok := res.Values.Get(e.Key); ok && v == e.Value {
                same[e.Key] = true
            }
        }
        marked := make(map[types.Type]bool)
        for _, e := range res.Types.Entries() {
            res.Types.Set(e.Key, markHostAny(e.Value, marked))
        }
        for _, e := range res.Values.Entries() {
            if same[e.Key] {
                t, _ := res.Types.Get(e.Key)
                res.Values.Set(e.Key, t)
            } else {
                res.Values.Set(e.Key, markHostAny(e.Value, marked))
            }
        }
        keys := jscompat.NewOrderedMap[string, string]()
        for _, n := range res.Types.Keys() {
            keys.Set(n, declarationTypeKey(name, n))
        }
        return &DeclarationPackage{
            Name: name, Types: res.Types, Values: res.Values, Keys: keys, Requires: requires,
        }, nil
        ```
    - Gotchas: `same` MUST be computed BEFORE `markHostAny` so `enum` keeps pointer equality `pkg.Types.Get(k) == pkg.Values.Get(k)` after `markHostAny` copies `&types.Basic{Name: "any"}` to set `HostAny: true`; `tagPackage` uses a fresh `seen` per top-level type while `qualifyReferences` and `markHostAny` each share one `seen` map across `Types` and `Values`; `Requires` MUST be non-nil `[]string{}` when empty.
    - Non-goals: `MarshalParityJSON` lands in Task 12.
  - Test: `internal/dts/package_test.go` — parse all 5 real files `stdlib/gofront/canvas/canvas.d.ts`, `stdlib/gofront/dom/dom.d.ts`, `stdlib/gofront/fetch/fetch.d.ts`, `stdlib/gofront/webgpu/webgpu.d.ts`, `stdlib/gofront/websocket/websocket.d.ts` (via `filepath.Join("..", "..", "stdlib", "gofront", pkg, pkg+".d.ts")`): verify `Keys` maps every type to `"gofront/<pkg>.<name>"`, exact `Requires` (`canvas: ["dom"]`, `dom: ["fetch", "webgpu"]`, `fetch: ["dom"]`, `webgpu: ["dom"]`, `websocket: ["dom"]`), standalone `ParseDeclarationPackage("interface A {}", "empty")` yields non-nil empty `Requires` (`[]string{}`), `_pkg` equals `<pkg>` on every `_dtsType`, `types.ANY.HostAny` stays `false`, `enum Color { Red }` keeps `pkg.Types.Get("Color") == pkg.Values.Get("Color")` with `HostAny == true`, and nested namespace `Scope` + `ns.T` qualification work as in `test/unit/types/dts-namespaces.test.js`.
  - Done when: `go test -race -v ./internal/dts` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 12: Deterministic two-pass `$ref` parity serializer (`internal/dts/json.go`)
  - Files: `internal/dts/json.go`, `internal/dts/json_test.go`
  - Spec:
    - Package `dts` (layer 2; imports `bytes`, `fmt`, `strconv`, `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/types`).
    - Dependency table:
      | JS construct | Existing Go symbol/signature |
      |---|---|
      | `JSON.stringify(str)` (no HTML escaping) | `jscompat.Stringify(s string) string` (`internal/jscompat/strings.go`, `01-prep/10` Task 7) |
      | `Object.keys(obj)` order | `jscompat.ObjectKeysOrder(keys []string) []string` (`internal/jscompat/ordered.go`, `01-prep/10` Task 5) |
      | `Map` insertion order | `OrderedMap.Entries()` (`internal/jscompat/ordered.go`) |
    - Exact exported signature: `func MarshalParityJSON(v any) ([]byte, error)` accepting `*Result` or `*DeclarationPackage` (returns `nil, fmt.Errorf("dts: unsupported parity value %T", v)` for any other type or `nil` interface).
    - Exact two-pass `$ref` pseudocode (MUST match Task 14 `dtsToParityJSON` byte-for-byte!):
      ```go
      // Pass 1: record canonical first-seen owner path for every *types.Namespace (SKIP ns.Bases!).
      owners := make(map[*types.Namespace]string)
      var indexType func(t types.Type, path string)
      indexType = func(t types.Type, path string) {
          switch v := t.(type) {
          case *types.Namespace:
              if _, seen := owners[v]; seen { return }
              owners[v] = path
              for _, k := range jscompat.ObjectKeysOrder(v.Members.Keys()) {
                  m, _ := v.Members.Get(k)
                  indexType(m, path+".members."+k)
              }
              if v.Types != nil {
                  for _, k := range jscompat.ObjectKeysOrder(v.Types.Keys()) {
                      m, _ := v.Types.Get(k)
                      indexType(m, path+".types."+k)
                  }
              }
              if v.ValueType != nil { indexType(v.ValueType, path+"._valueType") }
              // Deliberately skip v.Bases so forward bases are owned by their declaration path!
          case *types.Func:
              for i, p := range v.Params { indexType(p, path+".params["+strconv.Itoa(i)+"]") }
              for i, r := range v.Returns { indexType(r, path+".returns["+strconv.Itoa(i)+"]") }
              if v.Ns != nil { indexType(v.Ns, path+"._ns") }
          case *types.Slice:
              indexType(v.Elem, path+".elem")
          case *types.Promise:
              indexType(v.Elem, path+".elem")
          case *types.Tuple:
              for i, e := range v.Types { indexType(e, path+"["+strconv.Itoa(i)+"]") }
          }
      }
      // Run indexType over Types entries (`"types." + k`), then Values entries (`"values." + k`).
      ```
    - Pass 2 wire schema (exact JSON keys in fixed order, using `jscompat.Stringify` for all strings):
      - `*Result`: `{"types":[[k,v],...],"values":[[k,v],...]}`
      - `*DeclarationPackage`: `{"name":s,"types":[[k,v],...],"values":[[k,v],...],"keys":[[k,v],...],"requires":[s,...]}`
      - `nil` `types.Type`: `null`.
      - `*types.Basic`: `kind:"basic"`, `name`, optional `alias` (`!= ""`), `_nullable:true`, `_hostAny:true`
      - `*types.Func`: `kind:"func"`, optional `_hostFunc:true`, `_dts:true`, `params:[...]`, `returns:[...]`, optional `variadic:true`, `minArgs:n` (**iff** `HasMinArgs == true`, preserving `minArgs:0`!), `_nullable:true`, `_ns:<type at path+"._ns">`
      - `*types.Slice`: `kind:"slice"`, `elem`, optional `_nullable:true`
      - `*types.Promise`: `kind:"promise"`, `elem`, optional `_nullable:true`
      - `*types.Tuple`: `kind:"tuple"`, `types:[...]`, optional `_nullable:true`
      - `*types.Namespace` at `curPath`:
        - If `owner, ok := owners[v]; ok && (curPath != owner || emitted[v])` → emit `{"$ref":<owner>}`.
        - Else if `emitted[v]` → emit `{"$ref":<owners[v]>}` (defensive guard; for an orphaned base not in `owners`, assign `owners[b] = curPath + "._bases[" + strconv.Itoa(i) + "]"` before recursing inline so an orphaned cyclic base can never infinitely recurse).
        - Otherwise mark `emitted[v] = true` and emit: `kind:"namespace"`, `name`, `members:[[k,v],...]` (in `ObjectKeysOrder`), optional `types:[[k,v],...]` (**iff** `v.Types != nil`, in `ObjectKeysOrder`), optional `_kinds:[[k,v],...]` (**iff** `v.Kinds != nil`, in `OrderedMap` insertion order), optional `_dtsType:true`, `_dictionary:true`, `_scope`, `_pkg`, `_builtinPath`, `_simd:true`, `_nullable:true`, `_valueType`, `extends:[...]` (**iff** `len(v.Extends) > 0`), `_bases:[...]` (**iff** `v.Bases != nil`; each base `b`: `null` if `b == nil`, `{"$ref":owners[b]}` if in `owners`, else assign `owners[b] = curPath + "._bases[" + strconv.Itoa(i) + "]"` and emit inline).
    - Gotchas: NEVER use `encoding/json.Marshal` on strings (HTML-escapes `<`/`>`/`&` and U+2028/U+2029); emit `types:[]` and `_kinds:[]` for an empty `declare namespace`, and OMIT both for `interface`/`class` (`Types == nil, Kinds == nil`); emit `minArgs:0` whenever `HasMinArgs == true`; check `emitted[v]` alongside `curPath != owner` so cycles cannot infinite-loop even on degenerate synthetic graphs.
    - Non-goals: daemon RPC and JS `dtsToParityJSON` land in Tasks 13–14.
  - Test: `internal/dts/json_test.go` — round-trip & determinism (`-count=5`) over all 5 `stdlib/gofront/*/*.d.ts` via `ParseDeclarationPackage` + `MarshalParityJSON` (verifying `json.Valid(out)` and byte-identical output across 5 iterations); concrete assertions for: forward `_bases` (`interface A extends B {}; interface B {}` → `types.A._bases == [{"$ref":"types.B"}]`), cyclic `_bases` (`A extends B; B extends A`) terminating cleanly, `minArgs: 0` present vs omitted, `interface` omitting `types`/`_kinds` vs empty `declare namespace N {}` emitting `"types":[],"_kinds":[]`, `Scope` emitted, `ObjectKeysOrder` placing numeric member key `"0"` before `"a"`, unsupported input `MarshalParityJSON("bad")` returning error.
  - Done when: `go test -race -count=5 ./internal/dts` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 13: `"parseDts"` daemon RPC (`internal/daemon/handlers.go`)
  - Files: `internal/daemon/handlers.go`, `internal/daemon/handlers_test.go`
  - Spec:
    - Package `daemon` (layer 1; imports `encoding/json`, `github.com/seriva/gofront/internal/dts` at layer 2).
    - Dependency table:
      | JS function | Existing Go symbol/signature |
      |---|---|
      | `parseDts(src)` | `dts.ParseDts(source string) (*dts.Result, error)` (`internal/dts/parse.go`, Task 10) |
      | `parseDeclarationPackage(src, name)` | `dts.ParseDeclarationPackage(source, name string) (*dts.DeclarationPackage, error)` (`internal/dts/package.go`, Task 11) |
      | Parity JSON | `dts.MarshalParityJSON(v any) ([]byte, error)` (`internal/dts/json.go`, Task 12) |
      | RPC error kinds | `ErrKindUsage`, `ErrKindCompile`, `ErrKindInternal`, `RPCError` (`internal/daemon/protocol.go`, `01-prep/10`) |
    - Register `"parseDts"` inside `RegisterBaseline(s *Server, opts Options)`:
      - `type parseDtsParams struct { Source string `json:"source"`; PkgName string `json:"pkgName"` }`
      - `type parseDtsResult struct { Result json.RawMessage `json:"result,omitempty"`; Package json.RawMessage `json:"package,omitempty"` }`
      - Unmarshal `params` → on error return `nil, &RPCError{Kind: ErrKindUsage, Message: err.Error()}`.
      - If `p.PkgName == ""`: call `res, err := dts.ParseDts(p.Source)` (on error `ErrKindCompile`), `raw, err := dts.MarshalParityJSON(res)` (on error `ErrKindInternal`), return `parseDtsResult{Result: json.RawMessage(raw)}, nil`.
      - Else: call `pkg, err := dts.ParseDeclarationPackage(p.Source, p.PkgName)` (on error `ErrKindCompile`), `raw, err := dts.MarshalParityJSON(pkg)` (on error `ErrKindInternal`), return `parseDtsResult{Package: json.RawMessage(raw)}, nil`.
    - Gotchas: wrap `raw` in `json.RawMessage(raw)` so `encoding/json` embeds the pre-serialized parity JSON object without re-marshaling Go structs (note: Go's outer `json.Marshal` in `internal/daemon/server.go` still HTML-escapes `<`/`>`/`&` on the NDJSON wire, which Node's `JSON.parse` decodes back identically; `MarshalParityJSON` itself uses `jscompat.Stringify` with no HTML escaping).
    - Non-goals: JS `dtsToParityJSON` and cross-language parity tests land in Tasks 14–15.
  - Test: extend `internal/daemon/handlers_test.go` — `"parseDts"` with `pkgName: ""` returns `{"result": ...}`, with `pkgName: "dom"` returns `{"package": ...}`, invalid JSON params returns `ErrKindUsage`, truncated `.d.ts` returns valid partial `result` (no error), and `-count=5` is deterministic.
  - Done when: `go test -race -count=5 ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 14: JS `dtsToParityJSON` two-pass `$ref` normalizer (`test/unit/go-frontend-parity.js`)
  - Files: `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`
  - Spec:
    - In `test/unit/go-frontend-parity.js`:
      - Export `dtsToParityJSON(val)` implementing the exact same two-pass `$ref` schema as Task 12 (`internal/dts/json.go`):
        - Distinguishes `DeclarationPackage` (`"keys" in val && "requires" in val`) vs `Result` (`val.types instanceof Map`).
        - Pass 1 uses `owners = new Map()` (`object -> path`) traversing `types` (`"types." + k`) then `values` (`"values." + k`), walking `Object.keys(v.members)` and `Object.keys(v.types)` (when `v.types` present), `params`/`returns`/`_ns`/`_valueType`/`elem`/`types`, **skipping `_bases`**.
        - Pass 2 emits exact matching objects with `[[k, v], ...]` entry arrays for `Result.{types,values}`, `DeclarationPackage.{types,values,keys}`, `Namespace.members` (via `Object.keys`), `Namespace.types` (when defined, via `Object.keys`), and `Namespace._kinds` (when defined, via `[...v._kinds.entries()]`). Explicitly switch on `v.kind` ONLY for type objects (never confusing `v.members` containing a member named `"kind"` — see Verified Gaps!), emitting the exact key set of Task 12:
          - `"basic"`: `kind`, `name`, optional `alias` (`v.alias`), `_nullable: true`, `_hostAny: true`
          - `"func"`: `kind`, optional `_hostFunc: true`, `_dts: true`, `params`, `returns`, optional `variadic: true`, `minArgs` (**iff** `v.minArgs !== undefined`), `_nullable: true`, `_ns`
          - `"slice"` / `"promise"`: `kind`, `elem`, optional `_nullable: true`
          - `"tuple"`: `kind`, `types`, optional `_nullable: true`
          - `"namespace"`: `{"$ref": owner}` when repeated or `curPath !== owner`, else `kind`, `name`, `members`, optional `types` (`v.types !== undefined`), `_kinds` (`v._kinds !== undefined`), `_dtsType: true`, `_dictionary: true`, `_scope`, `_pkg`, `_builtinPath`, `_simd: true`, `_nullable: true`, `_valueType`, `extends` (`v.extends?.length > 0`), `_bases` (`v._bases !== undefined`; for an orphaned cyclic base `b` in `_bases[i]` not yet in `owners`, assign `owners.set(b, `${curPath}._bases[${i}]`)` and check `emitted.has(v)` unconditionally before recursing inline so it can never infinitely recurse).
    - Gotchas: do NOT use `if (v.minArgs)` (that drops `minArgs: 0`!) — use `v.minArgs !== undefined`; walk `v.members` / `v.types` with `Object.keys(...)` (matching Go `jscompat.ObjectKeysOrder`); format with Biome tabs/double quotes (`npm run check`).
    - Non-goals: live JS↔Go `"parseDts"` corpus harvesting & parity sweep land in Task 15 (`Frontier`).
  - Test: extend `test/unit/compiler/go-frontend-parity.test.js` — pure JS unit tests on `dtsToParityJSON(parseDts(src))` and `dtsToParityJSON(parseDeclarationPackage(src, "pkg"))` asserting exact normalized JSON shapes for: `minArgs: 0` preserved vs omitted, forward `_bases` (`{"$ref": "types.B"}`), cyclic `_bases` (`A extends B; B extends A`) terminating cleanly, nested `declare namespace` (`_scope`, non-nil empty `types: []`/`_kinds: []` vs `interface` omitting both), `interface` with a member literally named `kind`, `Object.keys` numeric key `"0"` before `"a"`, and `parseDeclarationPackage` with `enum` + `/// <reference types="gofront/dom" />`.
  - Done when: `node test/unit/run.js compiler/go-frontend-parity.test.js` and `npm run check` pass
- [ ] Task 15 (`Frontier`): Isolated child-process `.d.ts` harvesting and full JS↔Go `.d.ts` parity sweep
  - Files: `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` (plus any bug fixes in `internal/dts/` surfaced by parity diffs)
  - Spec:
    - In `test/unit/go-frontend-parity.js`:
      - Export `DTS_HARVEST_SUITES`: exact 6 suite paths:
        - `test/unit/types/dts-dictionary.test.js`
        - `test/unit/types/dts-extends.test.js`
        - `test/unit/types/dts-keyword-members.test.js`
        - `test/unit/types/dts-namespaces.test.js`
        - `test/unit/types/dts-optional.test.js`
        - `test/unit/compiler/lexer-parser.test.js`
      - Export `harvestDtsInputs(suites = DTS_HARVEST_SUITES)`: spawns an isolated child `node --input-type=module` process (using the same env-stripping pattern as `02-frontend/08` Task 11's `harvestParserInputs`: stripping `TEST_GREP`, `TEST_SELECT`, `TEST_COVERAGE_OUT`, `GOFRONT_OUTPUT_SNAPSHOT`, `GOFRONT_OUTPUT_SNAPSHOT_FILE`, `GOFRONT_COMPILER`, `GOFRONT_PARITY_STAGE`, setting `globalThis.__GOFRONT_TEST_RUNNER = true`, saving `const realWrite = process.stdout.write.bind(process.stdout)` and stubbing `process.stdout.write = () => true` plus `console.log`/`console.warn`) that patches `DtsParser.prototype.parse` to record `{ source: this.src }` before calling the original, loops **per suite** running `resetTestStats()` → `await import(suiteUrl)` → `await waitForPending()`, deduplicates by `source`, and emits `{ inputs, suiteCounts }` via `realWrite(...)`.
      - Export `compareDtsParity(source, pkgName, divergences, { testFile = "compiler/go-frontend-parity.test.js", testName = "" } = {})`: runs JS `pkgName ? parseDeclarationPackage(source, pkgName) : parseDts(source)` through `dtsToParityJSON`, calls Go `const goResp = callGoSync("parseDts", { source, pkgName }); const goVal = pkgName ? goResp.package : goResp.result;` via `test/unit/go-bridge.js`, diffs the two JSON structures for deep equality, and consults `findDivergence(divergences, { testFile, testName, stage: "dts" })` + `markDivergenceUsed` (`test/unit/go-divergences.js` / `test/unit/go-divergences.json`).
    - In `test/unit/compiler/go-frontend-parity.test.js`:
      - Run `harvestDtsInputs()` and assert EVERY suite in `DTS_HARVEST_SUITES` has `suiteCounts[suite] > 0` (200+ unique harvested sources).
      - Walk and compare ALL 24 `.d.ts` files in the repo:
        - 5 `stdlib/gofront/*/*.d.ts` (tested via BOTH `parseDts` (`pkgName: ""`) AND `parseDeclarationPackage` (`pkgName: <dir>`))
        - 4 `example/*/src/*.d.ts` (`example/gom/src/browser.d.ts`, `example/preact/src/preact.d.ts`, `example/simple/src/browser.d.ts`, `example/templ/src/browser.d.ts`)
        - 7 top-level `test/unit/fixtures/*.d.ts` (`dom_test.d.ts`, `http_client.d.ts`, `import_test.d.ts`, `math.d.ts`, `tuple_test.d.ts`, `type_alias.d.ts`, `typed_dom.d.ts`)
        - 8 nested `.d.ts` files under `test/unit/fixtures/` (5 under `conformance/{accept,reject}` + 3 under `node_modules/`)
      - Compare all harvested inputs (via `parseDts`, plus `parseDeclarationPackage(..., "pkg")` on namespace/reference-bearing sources).
      - Assert exact corpus file count (`24`), zero unallowlisted diffs, and zero unused `"dts"` entries in `test/unit/go-divergences.json`.
    - Gotchas: strip all test-filter env vars in the harvester child process so running `TEST_GREP=... node test/unit/run.js compiler/go-frontend-parity.test.js` still harvests every suite cleanly; assert exact file counts so a glob typo cannot silently skip corpus files.
    - Non-goals: `internal/resolver` lands in `02-frontend/10`.
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (zero unallowlisted diffs across all 24 corpus `.d.ts` files + all 6 harvested suites, both `parseDts` and `parseDeclarationPackage`)
  - Done when: zero unallowlisted `.d.ts` diffs, `go test -race -count=5 ./internal/dts/... ./internal/daemon/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
