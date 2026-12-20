# Parser, .d.ts Parser & Package Resolver in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [02-tokens-ast-types-and-lexer-plan.md](02-tokens-ast-types-and-lexer-plan.md) (needs its *Prerequisite contract fixes* below). Split from the original frontend plan; refined 2026-12-20 and re-split by `/bs-plan review` 2026-12-20 to ≤~150 prod LOC tasks along JS function boundaries. Ports ~4,746 JS LOC (~3,720 code lines) across `src/parser/` (10 files, 2,942L), `src/dts-parser.js` (1,325L), `src/resolver.js` (302L), `src/file-stamp.js` (14L), and `src/link/import-errors.js` (163L, ported into `internal/resolver` to avoid a link↔resolver cycle). Prerequisite for [04-checker-constants-scopes-and-operators-plan.md](04-checker-constants-scopes-and-operators-plan.md); [07-linking-caches-and-compiler-dag-plan.md](07-linking-caches-and-compiler-dag-plan.md) owns the package-target scan (`src/compiler.js:1000-1026`).  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([16-npm-packaging-cutover-and-cleanup-plan.md](16-npm-packaging-cutover-and-cleanup-plan.md)); no phase of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/parser`, `internal/dts`, and `internal/resolver` on top of Plan 02's immutable `internal/ast`, `internal/token`, `internal/types`, and `internal/lexer`. Once this plan finishes, GoFront's Go and `.templ` parsers and its `.d.ts` parser run natively in Go with AST, parse-error, and `.d.ts` output parity against the JS frontend, and the package resolver (incl. import-target rules and import binding against a checker interface) is ready for the checker (Plans 04–05) and compiler DAG (Plan 07).

Every Go signature and daemon RPC shape is pinned verbatim below.

**Done means:**
- `go test -race -count=5 ./internal/parser/... ./internal/dts/... ./internal/resolver/...` passes with deterministic output, and `internal/parser/stubs.go` no longer exists (every production ported).
- `node test/unit/run.js compiler/go-frontend-parity.test.js` reports zero unallowlisted diffs between Go (`parse` RPC) and JS parse output/errors for every source harvested from the 5 `test/unit/parser/*.test.js` suites, `test/unit/compiler/lexer-parser.test.js`, `test/unit/compiler/templ.test.js`, all 68 `stdlib/**/*.go` files, and every `.go`/`.templ` file in `example/` (39 + 2) — with a per-suite harvested-input count > 0.
- The same test reports zero unallowlisted diffs between Go (`parseDts` RPC) and JS `parseDts`/`parseDeclarationPackage` output for all 5 `stdlib/gofront/*/*.d.ts`, all 7 `test/unit/fixtures/*.d.ts`, and every `.d.ts` source harvested from `test/unit/types/dts-*.test.js`.
- `node scripts/check-go-layers.js` passes (including allowlisted `internal/resolver` → `internal/dts`) and `npm run check` passes.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | One Go port per JS mechanism, parity-tested against JS: Go recursive-descent parser (decls, types, generic bracket disambiguation, stmts incl. empty `;`, exprs), `.templ`/`css` parser, `.d.ts` parser + merger + declaration packages, `FileStamp`, `IMPORT_TARGET_RULES` + `ErrImportTarget`, package resolver + declaration cache, import binding (`bindUntypedImports`/`bindDeclarationImports`) against a `resolver.Checker` interface, daemon `parse`/`parseDts` RPCs, JS↔Go parity harness | `internal/parser/`, `internal/dts/`, `internal/resolver/`, `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js` | |
| **Excluded: runtime / platform** | Using `go/parser` directly | GoFront supports `async`/`await`, `.templ`, `css`, and GoFront-specific error wording | Custom recursive-descent parser guarantees exact AST/diagnostic parity |
| **Excluded: deferred** | Type-checking (`internal/checker`, incl. implementing `resolver.Checker` and reporting unclaimed/misplaced `//go:embed` and invalid `//gofront:target`) | Plans 04–05 | The checker consumes this plan's output; it cannot land first |
| **Excluded: deferred** | Package-target scan and conflicting-`//gofront:target` error (`src/compiler.js:1000-1026`), `checkImportTargets` and the local-package `local-js`/`local-wasm` callers (`src/compiler.js:558-700`), caches/DAG | Plan 07 (`internal/compiler`, `internal/link`) | Logic lives in `compileDir`/DAG over parsed programs, not in the files this plan ports |
| **Excluded: deferred** | `isPackageMemberRef` (`src/parser/import-specs.js:36`) | Callers `src/lower/errors-as.js`, `src/lower/fmt-formatters.js` | Reads checker types (`node.expr._type`); ports with its only callers in Plan 06 |
| **Excluded: deferred** | Import-path containment for local packages | `import "../../x"` outside the module | JS `resolveGwDir` has none (`resolve(fromDir, importPath)`, `src/resolver.js:129-137`); adding it is a behaviour change outside a parity port |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20). Probes run with node 25.2 and `go1.26.0`; scratch scripts not kept.

### Inventory

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Parser files | 10 files (2,942L): `index.js` (194L), `declarations.js` (472L), `expressions.js` (570L), `statements.js` (481L), `types.js` (374L), `type-expr.js` (56L), `type-param-split.js` (224L), `import-specs.js` (41L), `struct-tag.js` (144L), `templ.js` (386L) | `wc -l src/parser/*.js` |
| Code-line sizing | Non-comment code lines per task group (used for the phase split): index 150; import-specs 14; struct-tag 116; types 128/141/48; type-expr 47; type-param-split 139/38; expressions 164/80/94/130; statements 155/22/87/88/48; declarations 127/117/76/76; templ 102/125/71; dts 217/151/25/158/201/96/43/131; resolver 86/35/61/31; import-errors 122; file-stamp 9 | `sed -n A,Bp … \| grep -v comment/blank \| wc -l` per range named in each task |
| Corpus | 68 `stdlib/**/*.go`; 5 `stdlib/gofront/*/*.d.ts`; 39 `.go` + 2 `.templ` in `example/`; 7 `test/unit/fixtures/*.d.ts`; `test/unit/types/dts-*.test.js` (5 files, 205 `test(` calls) have no fixture files — sources are inline via `compileDts` | `find … \| wc -l`; `grep -c 'test(' test/unit/types/dts-*.test.js` |
| v2.3.0 overlap | Only `src/parser/statements.js` changes in v2.3.0 (empty `;` → `{kind:"Block",stmts:[]}`, [06-hardening-2-plan.md](../v2.3.0/06-hardening-2-plan.md) Task 1.2). Not on `main` yet: `func f() { ; ; }` → `Parse error at t.go:2:12: Unexpected token in expression: ';'` | Probe: JS `Parser` on `package main\nfunc f() { ; ; }` |

### Parser contract (root: plan contract diverged from `src/parser/`)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Error format | Two forms: `err()` → `Parse error at t.go:2:9: Expected type, got '{' (got { "{")\n  2 \| func f( {`; `expect()` passes no filename/source → `Parse error at 2:26: expected '{' (got INT "3")` (no file, no line context). Parser throws on the first error (no recovery) | Probe: JS parse of `func f( {` and `if x { } else 3`; `src/parser/index.js:31-49,110-122` |
| Import iteration | `importSpecs(programs)` yields `[program, spec]` pairs across programs; `importAliases(program, path, defaultName)` also exported. A single-program `[]ImportSpec` loses the pairing `bindUntypedImports`/`bindDeclarationImports`/`compiler.js` need | `src/parser/import-specs.js:12-30` |
| Import spec position | Spec carries `_line/_col` (alias/path start) and `line/col` (path token): `{"path":"fmt","alias":"f","_line":3,"_col":3,"line":3,"col":5}` | Probe: JS parse of grouped import; `src/parser/index.js:159-188` |
| Struct tags | `struct-tag.js` exports `parseStructTag` **and** `parseJsonTag` (used by `src/lower/json-codecs.js`) | `grep -n export src/parser/struct-tag.js` |
| `//go:embed` | Parser never errors on embeds: `_attachEmbeds` gives directives whose `_tok` equals the var's token index to a top-level spec (`spec._embeds`), flags ones before a local `var` `inFunc: true`, and leaves unclaimed ones on `Program._embedDirectives`; the **checker** reports them (`misplaced go:embed directive`, `go:embed cannot apply to var inside func`, `d.error`) | Probe: `_embedDirectives` = `[{"line":3,"col":1,"patterns":["a.txt"],"_tok":8,"inFunc":true},{"line":6,…,"_tok":14}]`; `src/parser/declarations.js:351-366`; `src/typechecker/index.js:985-996` |
| Directive inputs | Parser reads `tokens.target`, `tokens.targetDirective` (`{value,line,col,beforePackage}`), `tokens.embedDirectives` (`{line,col,patterns,error?,_tok}`), `tokens.intrinsics`/`natives` (Map line→name, looked up at `_line - 1`) | `src/lexer/lexer.js:290-318`; `src/parser/declarations.js:48-88`; `src/parser/index.js:141-146` |
| Empty `;` | Go accepts `;` in statement position and rejects it at top level (`a.go:2:1: expected declaration, found ';'`); JS top level: `Expected top-level declaration (got ; ";")` — stays an error | `gofmt -e` probes (go1.26.0); JS probe |
| End positions | JS AST nodes carry only start positions (`_line/_col`, `line/col`); no node has an end — `End()` has no JS counterpart to compare | `grep -n -E 'End\(\|_end\|endLine' src/parser/*.js` → none |
| Parser suites | Many cases go through `compile()` (checker + backend), not the parser: `positions` 15 compile/error refs (tests at `:137-180` are checker diagnostics), `type-args` 21, `generics` 7; `constraint-elements` and `embed-directives` are parser-only | `grep -c` of `compile(`/`assertErrorContains` per suite |
| Sourceless parse | `lexer-parser.test.js:1159` builds `new Parser(tokens)` with no source → parity inputs must be harvested at the lexer, not the parser | `grep 'new Parser('` |

### `.d.ts` contract (root: plan invented a declaration model the checker never reads)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| `parseDts` shape | Returns `{ types: Map, values: Map }` of checker-shaped type objects: kinds `basic`/`func`/`namespace`/`promise`/`slice`/`tuple`, with marks `_dtsType`, `_kinds`, `_bases`, `_valueType`, `_ns`, `_pkg`, `_nullable`, `_hostFunc`, `_hostAny`, `minArgs`, `alias`. A `declare namespace` is the same object in `types` and `values`; `_bases` point at other declarations | `src/dts-parser.js:1149-1152,1017-1035,1098-1137`; `grep -o kind:` counts |
| Merge API | `mergeDeclaration(prior, next)` takes/returns `{type, value}` entries; `mergeDts(parts)` merges `{types, values}` in file order (single file returned as-is) | `src/dts-parser.js:1017-1097` |
| Declaration package | `parseDeclarationPackage(source, name)` returns `{name, types, values, keys, requires}` (`requires` from `/// <reference types="gofront/x" />`; `keys` → `gofront/<pkg>.<T>`), qualifying references and marking `_hostAny` **in place** | `src/dts-parser.js:1156-1325` |
| Consumers | The checker/backends read these marks directly (`_hostAny`/`_nullable`/`_hostFunc`/`minArgs`/`_dtsType` in `src/typechecker/{index,assignability,host-func,expressions,resolve}.js`, `src/backend/js/*`); `promise` kind in `src/typechecker/assignability.js:2050`. Plan 02's `internal/types` lists no `Promise` and none of these marks | `grep -c` per file; Plan 02 §1.C |
| Scanner | `DtsParser` is a character scanner (`eof`/`ch`/`skip`/`matchKw`, `@dictionary` comment tracking), not a token lexer | `src/dts-parser.js:116-298` |

### Resolver & import-errors contract (root: plan contract dropped checker-coupled API)

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Exported API | `isLocalPath`, `isBuiltinPackage`, `resolveStdlibSource`, `isDeclarationImport`, `declarationStats`, `loadDeclarationPackage(name, root, stamps)`, `declarationsCurrent(stamps)`, `resolveGwDir` (dirs with `.go` **or `.templ`**), `bindUntypedImports`, `bindDeclarationImports`, `resolveAll`, re-exported `errAtImport`/`errImportTarget`/`importNode`. Callers: `src/compiler.js:99-108`, `src/link/stdlib.js:27-35`, `test/unit/compiler/web-packages.test.js:16` (`declarationStats.parsed`) | `src/resolver.js`; `grep -rn` callers |
| Checker coupling | `atImport`/`errAtImport`/`errImportTarget` use `checker._currentFile/_currentSource`, `.target`, `.err`, `.recordBlocker`; `bindUntypedImports` → `defineUntypedImport`; `bindDeclarationImports` → `setDeclarationLoader`, `useDeclarationPackage`, `bindDeclarationPackage`, `trackImport`, `err`, `declarationStamps`. No later plan claims the `bind*` functions | `src/link/import-errors.js:18-30,147-163`; `src/resolver.js:192-262`; `grep` of Plans 04–16 |
| Rule table | Rows have `targets`, optional `blocker`, `message`/`hint`/`item` that are literals **or functions of** `{path, pkgName, depName, target}`, `defer`, and per-path `wording` overrides (`gom` → `gom usage` / `package 'gom' is not available in wasm packages`, no hint). 9 kinds: `js-file`, `npm-typed`, `npm-untyped`, `stdlib-js-only`, `stdlib-unsupported`, `shared-both`, `web-js-only`, `local-js`, `local-wasm` | `src/link/import-errors.js:42-136` |
| Declaration cache | Process-wide, keyed by **file path**, `{stamp, pkg}`; `stamps` (Map) records each file read; `declarationFiles` recurses `requires`. In Go the embedded stdlib has no disk path, so `os.Stat`-based `Stamp(path)` cannot stamp it | `src/resolver.js:100-125,205-213`; Plan 01 `stdlibfs.Loader.Stat` |
| File stamp | `${mtimeMs}:${ctimeMs}:${size}` or `"missing"` | `src/file-stamp.js` |
| `resolveAll` | Skips `js:`, local, excluded, builtin, `gofront/` and Go-source stdlib paths; npm lookup `package.json` `types`/`typings` → `index.d.ts` → `@types/<scope__pkg>/index.d.ts`; unresolved/failed parse → `null` entry + `gofront: warning: …` on stderr; entries in first-seen order | `src/resolver.js:139-173,267-302` |
| Path classification | Specifiers are classified verbatim by `isLocalPath` (`.`, `..`, `./`, `../` only): `.\x` and `C:/x` are non-local (npm lookup); no `\` normalization, no containment | `src/resolver.js:46-53,129-137` |
| Target scan | No `//gofront:target` scan exists in the ported files; the conflict check runs over parsed programs in `compileDir` | `src/compiler.js:1000-1026` (→ Plan 07) |

### Prerequisite contract fixes (Plan 02)

Plan 03 cannot port the mechanisms above against Plan 02's contracts as written. Before Phase 1 starts, Plan 02 must also pin these fields (each is read by a task below):
- `ast.Directives`: `TargetDirective *TargetDirective{Value string; Pos token.Pos; BeforePackage bool}`; `EmbedDirective{Pos token.Pos; Patterns []string; Error string; TokIndex int}` (`_tok`, `-1` when not at line start).
- `ast.Program`: `UnclaimedEmbeds []EmbedRef{Directive *EmbedDirective; InFunc bool}` (replaces mutating `inFunc`); `ast.VarSpec.Embeds []*EmbedDirective`; `Source string` (diagnostic line text for `trackImport`/`defineUntypedImport`).
- `ast.ImportSpec{Path, Alias string; Pos, PathPos token.Pos}` (`_line/_col` and `line/col`).
- `internal/types`: `Promise{Elem}`; a namespace type (`Namespace{Name; Members, Types ordered maps; Kinds; DtsType bool; Extends []string; Bases []*Namespace; ValueType Type; Pkg string}`); marks `Basic.Alias`, `Basic.Nullable`, `Basic.HostAny`, `Func.HostFunc`, `Func.MinArgs` (+ present flag), `Func.Ns`.
- `token.Token`/`lexer.Tokenize` expose the directive set above to the parser.

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. `internal/parser`
```go
package parser

type Options struct {
	Generated bool // allows `Name = Type` embedded fields in compiler-generated Go
}

type ParseError struct {
	File     string      `json:"file,omitempty"`     // empty for expect()-raised errors
	Line     int         `json:"line"`
	Col      int         `json:"col"`
	Message  string      `json:"message"`
	Got      token.Token `json:"got"`
	LineText string      `json:"lineText,omitempty"` // empty for expect()-raised errors
}
// Error formats exactly as src/parser/index.js:33-46:
//   "Parse error at <file:>L:C: <msg> (got <TYPE> \"<value>\")[\n  L | <line>]"
func (e ParseError) Error() string

// Parse stops at the first error, like the JS parser: the slice holds at most one entry.
func Parse(tokens []token.Token, dirs *ast.Directives, filename, source string, opts Options) (*ast.Program, []ParseError)
func ParseTempl(tokens []token.Token, dirs *ast.Directives, filename, source string) (*ast.Program, []ParseError)

type ProgramSpec struct { Program *ast.Program; Spec *ast.ImportSpec }
func ImportSpecs(progs []*ast.Program) []ProgramSpec            // source order, program order
func ImportAliases(p *ast.Program, path, defaultName string) []string // sorted; skips "_" and "."
func ParseStructTag(raw string) StructTag
func ParseJSONTag(raw string) JSONTag
```
- Productions are ported in dependency-agnostic order; until its phase lands, each unported production is a method in `internal/parser/stubs.go` returning `ParseError{Message: "not yet ported: <production>"}`. Each phase deletes the stubs it ports; Phase 8 deletes the file. Pre-Phase-8 tests drive unexported entry points (`p.parseType()`, `p.parseExpr(0, false)`, `p.parseStmt()`) through an in-package `newTestParser(src)` helper that lexes with `internal/lexer`.
- Empty statement (`;`) in statement position returns an empty `*ast.Block` (v2.3.0 R8); top-level `;` stays `Expected top-level declaration`.
- `//go:embed`: parser attaches by `TokIndex` exactly as `_attachEmbeds`, never errors; unclaimed directives (with `InFunc`) go to `Program.UnclaimedEmbeds` for the checker.

#### B. `internal/dts`
Output mirrors the JS shape the checker reads — no separate declaration model.
```go
package dts

// Result is parseDts's { types, values }: ordered (source order), lookup by name.
type Result struct {
	Types  *OrderedMap // name → types.Type
	Values *OrderedMap // name → types.Type; a namespace is the same pointer in both
}

type Entry struct { Type, Value types.Type } // mergeDeclaration's { type, value }

type DeclarationPackage struct {
	Name     string
	Types    *OrderedMap
	Values   *OrderedMap
	Keys     *OrderedMap // name → "gofront/<pkg>.<name>"
	Requires []string    // from /// <reference types="gofront/x" />
}

func ParseDts(source string) (*Result, error)
func MergeDts(parts []*Result) *Result
func MergeDeclaration(prior, next Entry) Entry
func ParseDeclarationPackage(source, name string) (*DeclarationPackage, error)

// Deterministic parity JSON: each namespace serialized once by path id; repeats
// and _bases as {"$ref": id}. test/unit/go-frontend-parity.js mirrors it for JS.
func MarshalParityJSON(v any) ([]byte, error) // *Result or *DeclarationPackage
```
- In-place rewrites (`linkBases`, `qualifyReferences`, `markHostAny`) run only on types built by the same call, before return; nothing returned is mutated afterwards (cache safety).

#### C. `internal/resolver`
```go
package resolver

type FileStamp struct {
	Size    int64
	MtimeNs int64
	CtimeNs int64 // build-tagged helper; falls back to MtimeNs where the OS has no change time
}
func Stamp(path string) (FileStamp, bool)        // disk; false = "missing"
func StampInfo(fi fs.FileInfo) FileStamp         // for stdlibfs.Loader.Stat (embedded: zero times)
type StampSet struct{ /* mutex-guarded, insertion-ordered file → FileStamp */ }
func (s *StampSet) Current(r *Resolver) bool    // declarationsCurrent

// Checker is what import diagnostics and binding need from the type checker.
// internal/checker implements it (Plans 04–05); tests use a fake.
type Checker interface {
	Target() string
	AtFile(p *ast.Program, fn func()) // atImport: diagnostics name p's file, then restore
	Err(msg string, at token.Pos, hint string)
	RecordBlocker(blocker, item string)
	DefineUntypedImport(name string, p *ast.Program, at token.Pos, pkg ImportedPkg)
	SetDeclarationLoader(load func(name string) *dts.DeclarationPackage)
	BindDeclarationImport(pkg, bound string, p *ast.Program) // bindDeclarationPackage(useDeclarationPackage(pkg), bound, file)
	TrackImport(bound string, p *ast.Program, at token.Pos, pkg ImportedPkg)
}
type ImportedPkg struct{ Name, Path string }

type RuleCtx struct{ Path, PkgName, DepName, Target string }
type ImportTargetRule struct {
	Kind    string
	Targets []string
	Blocker string                   // "" records none
	Item    func(RuleCtx) string     // nil → spec path
	Message func(RuleCtx) string
	Hint    func(RuleCtx) string     // nil → no hint
	Defer   bool
	Wording map[string]RuleWording   // per-path override (gom); lookup only
}
type RuleWording struct{ Blocker, Message, Hint string }
var ImportTargetRules []ImportTargetRule // ordered as src/link/import-errors.js:42-136
func ImportNode(spec *ast.ImportSpec) token.Pos // PathPos, else Pos, col default 1
func ErrAtImport(c Checker, p *ast.Program, spec *ast.ImportSpec, msg, hint string)
func ErrImportTarget(c Checker, p *ast.Program, spec *ast.ImportSpec, kind string, ctx RuleCtx) bool

type Resolver struct { // long-lived (one per daemon); declaration cache keyed by file + FileStamp
	Stdlib *stdlibfs.Loader
}
func New(stdlib *stdlibfs.Loader) *Resolver
func (r *Resolver) Parsed() int // declarationStats.parsed
func IsLocalPath(importPath string) bool
func IsBuiltinPackage(importPath string) bool
func IsDeclarationImport(importPath string) bool
func (r *Resolver) ResolveStdlibSource(importPath string) (string, bool)
func (r *Resolver) ResolveLocalDir(importPath, fromFile string) (string, bool) // resolveGwDir: .go or .templ
func (r *Resolver) LoadDeclarationPackage(name string, stamps *StampSet) *dts.DeclarationPackage
type ResolvedImport struct {
	Path     string
	Typed    bool       // false = JS null entry (bound as untyped `any`)
	DtsPath  string
	Result   *dts.Result
}
func (r *Resolver) ResolveAll(specs []*ast.ImportSpec, fromFile string) (imports []ResolvedImport, warnings []string)
func BindUntypedImports(progs []*ast.Program, resolved []ResolvedImport, c Checker)
func (r *Resolver) BindDeclarationImports(progs []*ast.Program, c Checker, target string, stamps *StampSet) []string // files read, sorted
```

#### D. Daemon RPCs (`internal/daemon/handlers.go`)
- `"parse"`: params `{"source": string, "filename": string, "isTempl": bool, "generated": bool}` → lexes with `internal/lexer` then parses → result `{"ast": <ast.MarshalParityJSON>}` or `RPCError{Kind: "CompileError", Diagnostics: [<LexError|ParseError>]}`.
- `"parseDts"`: params `{"source": string, "pkgName": string}` → `pkgName == ""` → `{"result": <dts.MarshalParityJSON(*Result)>}`, else `{"package": <dts.MarshalParityJSON(*DeclarationPackage)>}`; parse failure → `RPCError{Kind: "CompileError", …}`.

#### E. Parity harness (`test/unit/go-frontend-parity.js`)
- `toParityJSON(ast)` maps a JS AST to the exact `ast.MarshalParityJSON` shape (`kind`, public fields, positions from `_line/_col`/`line/col`, `_embeds` → `embeds`, `_embedDirectives` → `unclaimedEmbeds`); drops only `_source`, `_filename`, `_tok`; any other unmapped JS field fails the test (no silent drops). `dtsToParityJSON(result|pkg)` mirrors `dts.MarshalParityJSON` (namespace ids, `$ref`).
- Harvesting: the test wraps `Lexer.prototype.tokenize`/`TemplLexer.prototype.tokenize` (records `src`, filename, templ-ness), `Parser`/`TemplParser` construction (`generated`), and `parseDts`/`parseDeclarationPackage` (records source, name) while importing each listed suite; dedupes inputs; then diffs JS vs Go per input, honoring `test/unit/go-divergences.js`.

### 2. Invariants & Safety Bounds
- Layers (Plan 01 `check-go-layers.js`): `internal/parser` Layer 6; `internal/dts` and `internal/resolver` Layer 2 (`internal/resolver` → `internal/dts` allowlisted; `internal/resolver` → `internal/parser` for `ImportSpecs` is downward). `internal/resolver` never imports `internal/checker`: the checker satisfies `resolver.Checker`.
- Zero mutation of `token.Token` inputs, `ast.Directives`, or returned `*ast.Program`/`dts` values (Go replaces JS's `d.inFunc = true` with `UnclaimedEmbeds[i].InFunc`).
- Import specifiers are classified verbatim (`IsLocalPath`); only `fromFile`/disk joins use `filepath` (Windows-safe).
- All returned lists (decls, merged `.d.ts` entries, resolved imports, declaration files) are source-ordered or sorted; Go maps are lookup-only (Plan 01 *Deterministic output*).
- `Resolver` is safe for concurrent use (`-race`): the declaration cache and `StampSet` are mutex-guarded; a cache hit returns the identical `*DeclarationPackage` (JS `declarationStats` semantics).

### 3. Edge Cases & Error Handling
- `expect()`-raised `ParseError`s omit file and line text; `err()`-raised ones include both (see Gaps).
- `//go:embed` before a local `var` → `InFunc`; malformed directive keeps its `Error` for the checker; neither is a parse error.
- Composite literals inside `if`/`for`/`switch` headers follow `_rejectHeaderCompositeLit`/`isCompositeLitContext` exactly.
- `.d.ts` merging handles `interface`+`namespace`, `type`+`namespace`, `function`+`namespace`, class+namespace, cross-file namespace merges, and parenthesized `(T | null)[]` union arrays; `@dictionary` classes; `/// <reference>` `requires` recursion without cycles.
- `ResolveAll` failures never abort: unresolved or unparsable typings yield an untyped entry plus the exact JS warning text.
- `.\x`, `C:/x` specifiers are non-local exactly as in JS; Windows-separated `fromFile` resolves via `filepath`.

---

## Implementation Tasks

Line ranges cite the JS functions each task ports; sizes are JS code lines (comments/blank excluded).

### Phase 1: Parser core, import specs & struct tags
- [ ] Task 1.1: `parser.go` — `ParseError` (both forms), token primitives (`peek`/`advance`/`check`/`match`/`expect`/`semi`/`err`), `Parse`/`ParseTempl` entry, package clause, imports (`src/parser/index.js:31-188`, ~150) + `stubs.go` for every unported production
  - Files: `internal/parser/parser.go`, `internal/parser/stubs.go`
  - Test: `internal/parser/core_test.go` (both error formats byte-for-byte vs the Gaps probes; grouped/aliased/dot/blank imports with `Pos`+`PathPos`; a stubbed production returns `not yet ported`)
  - Done when: `go test -v ./internal/parser -run Core` passes
- [ ] Task 1.2: `import_specs.go` (`ImportSpecs`, `ImportAliases`; `import-specs.js:12-30`, ~14) and `struct_tag.go` (`ParseStructTag`, `ParseJSONTag`, unquoting; `struct-tag.js`, ~116)
  - Files: `internal/parser/import_specs.go`, `internal/parser/struct_tag.go`
  - Test: `internal/parser/struct_tag_test.go` (quoting/escapes, malformed tags, `json:"-"`, `omitempty`, `string` options), `internal/parser/import_specs_test.go` (multi-program pairing order, alias set)
  - Done when: `go test -v ./internal/parser -run 'StructTag|ImportSpecs'` passes

### Phase 2: Type syntax
- [ ] Task 2.1: `types.go` type names, type args, type-param lists, constraints/unions, slice/array/map/func types (`types.js:1-156`, ~128)
  - Files: `internal/parser/types.go`
  - Test: `internal/parser/types_test.go` (qualified names, `~T` unions, `[N]T`, `[...]T`, `map[K]V`, func types, parenthesized `(T)`)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 2.2: struct types incl. embedded fields, tags, generated `Name = Type` (`types.js:157-319`, ~141)
  - Files: `internal/parser/types_struct.go`
  - Test: `internal/parser/types_test.go` (anonymous structs, embedded `*T`/`pkg.T`/generic `T[int]`, `Options.Generated` on/off error)
  - Done when: `go test -v ./internal/parser -run Types` passes
- [ ] Task 2.3: interface types and type-set elements (`types.js:320-374`, ~48) + `type_expr.go` (`exprToTypeNode`, `type-expr.js`, ~47)
  - Files: `internal/parser/types_iface.go`, `internal/parser/type_expr.go`
  - Test: `internal/parser/types_test.go` (interface literals, embedded constraints, every case of `test/unit/parser/constraint-elements.test.js` (type-set elements with methods), every `exprToTypeNode` conversion case from `test/unit/parser/type-args.test.js`'s parser-only tests)
  - Done when: `go test -v ./internal/parser -run Types` passes and the ported stubs are gone from `stubs.go`

### Phase 3: Expressions core
- [ ] Task 3.1: precedence table, `parseExprList`/`parseExpr`/`parseUnary`/`parsePostfix`/`isCompositeLitContext` incl. `await` (`expressions.js:1-196`, ~164)
  - Files: `internal/parser/expressions.go`
  - Test: `internal/parser/expressions_test.go` (precedence/associativity, unary ops incl. `<-`/`&`/`^`, `await`, selectors, type assertions)
  - Done when: `go test -v ./internal/parser -run Expr` passes
- [ ] Task 3.2: `parseCompositeLit`, `parsePrimary`/`_parsePrimary`, keyword tables (`expressions.js:408-570`, ~130)
  - Files: `internal/parser/expressions_primary.go`
  - Test: `internal/parser/expressions_test.go` (literals, composite lits with elided types/keys, builtin-keyword calls, conversions; func literals deferred to Phase 5 tests since bodies need `parseBlock`)
  - Done when: `go test -v ./internal/parser -run Expr` passes

### Phase 4: Bracket lists, calls & generic disambiguation
- [ ] Task 4.1: bracket postfix/rest, `parseBracketList`, `parseTypeOrExpr`, `_bracketListTypes`, `_classifyBracketList` (`expressions.js:197-293`, ~80)
  - Files: `internal/parser/brackets.go`
  - Test: `internal/parser/generics_test.go` (index vs instantiation, `m[*n]` in call args, nested generic type args, slices incl. 3-index)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 4.2: `parseCall`, `looksLikeCompositeLitArg`, paren inner / paren type literals (`expressions.js:294-407`, ~94)
  - Files: `internal/parser/calls.go`
  - Test: `internal/parser/generics_test.go` (type-literal call args `f([]int{})`, `(*T)(x)`, variadic `...`)
  - Done when: `go test -v ./internal/parser -run Generics` passes
- [ ] Task 4.3: `type_param_split.go` — `opensTypeParams` precedence scanner + `skipType`/`skipTypeName`/`skipGroup` (`type-param-split.js`, ~177)
  - Files: `internal/parser/type_param_split.go`
  - Test: `internal/parser/type_param_split_test.go` (every `opensTypeParams` case of `test/unit/parser/type-args.test.js`: `[T any]`, `[N * M]`, `[P *C]`, unions, pointer-to-array)
  - Done when: `go test -v ./internal/parser -run 'Generics|TypeParamSplit'` passes

### Phase 5: Statements — blocks, dispatch, if & simple statements
- [ ] Task 5.1: `parseBlock`/`parseStmt`/`_parseStmt` dispatch incl. empty `;` and labels, `defer`, `return` (`statements.js:1-177`, ~155)
  - Files: `internal/parser/statements.go`
  - Test: `internal/parser/statements_test.go` (empty `;` and `;;` in block/`for`/`if`/`case` → empty `Block`; top-level `;` → `Expected top-level declaration`; labeled stmts; func literals with bodies)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 5.2: `parseIf` + `parseSimpleStmt`/`_parseSimpleStmtBody`/assign ops/`stmtToExpr` (`statements.js:178-203,415-481`, ~70)
  - Files: `internal/parser/statements_simple.go`
  - Test: `internal/parser/statements_test.go` (`if` init; multi-assign, `:=`, op-assign, `++`/`--`, send)
  - Done when: `go test -v ./internal/parser -run Stmt` passes

### Phase 6: Statements — loops & switches
- [ ] Task 6.1: `parseFor`, `isRangeStmt`, header composite-lit rejection, explicit-semi/brace helpers (`statements.js:204-315`, ~87)
  - Files: `internal/parser/statements_for.go`
  - Test: `internal/parser/statements_test.go` (3-clause/cond/infinite `for`, `range` forms incl. range-over-int/func, composite-lit header errors with exact text)
  - Done when: `go test -v ./internal/parser -run Stmt` passes
- [ ] Task 6.2: `parseSwitch`, case bodies, type switches and type lists (`statements.js:316-414`, ~88)
  - Files: `internal/parser/statements_switch.go`
  - Test: `internal/parser/statements_test.go` (expr/type switch, `x := y.(type)`, multi-type cases, `fallthrough`, `default`)
  - Done when: `go test -v ./internal/parser -run Stmt` passes

### Phase 7: Declarations — funcs, methods & signatures
- [ ] Task 7.1: `parseTopDecl`, `parseFuncOrMethod`, `parseAsyncFuncOrMethod`, receivers, generic-receiver helpers, `//gofront:intrinsic`/`native` lookup at `line-1` (`declarations.js:1-157`, ~127)
  - Files: `internal/parser/declarations.go`
  - Test: `internal/parser/declarations_test.go` (funcs, methods, `async func`, unnamed/generic receivers, body-less intrinsic/native)
  - Done when: `go test -v ./internal/parser -run Decl` passes
- [ ] Task 7.2: `parseSignature`, `parseParamList`, `_isNamedParam`, `looksLikeType`, `parseReturnType` (`declarations.js:158-298`, ~117)
  - Files: `internal/parser/signatures.go`
  - Test: `internal/parser/declarations_test.go` (grouped/unnamed/variadic params, named/multiple results, generic result types)
  - Done when: `go test -v ./internal/parser -run Decl` passes

### Phase 8: Declarations — type/var/const, embeds & iota
- [ ] Task 8.1: `parseTypeDecl`/`_parseTypeSpec`, `parseVarDecl`, `_attachEmbeds` (by `TokIndex`, `UnclaimedEmbeds`/`InFunc`), `parseVarSpec` (`declarations.js:299-389`, ~76)
  - Files: `internal/parser/decls_var.go`
  - Test: `internal/parser/embed_test.go` (every parser-level case of `test/unit/parser/embed-directives.test.js`: patterns + positions, grouped vars, local-var `InFunc`, unclaimed directive on the program, malformed `Error` carried, no parse error raised)
  - Done when: `go test -v ./internal/parser -run 'Decl|Embed'` passes
- [ ] Task 8.2: `parseConstDecl` + `_substituteIota` (`declarations.js:390-472`, ~76); delete `stubs.go`
  - Files: `internal/parser/decls_const.go`, `internal/parser/stubs.go` (deleted)
  - Test: `internal/parser/declarations_test.go` (`iota`, implied repeats, grouped blocks, iota positions as in `positions.test.js:195`) + `internal/parser/corpus_test.go` (every `stdlib/**/*.go` and `example/**/*.go` parses with zero errors)
  - Done when: `go test -race -v ./internal/parser` passes and `test ! -e internal/parser/stubs.go`

### Phase 9: `.templ` parser, `parse` RPC & AST parity gate
- [ ] Task 9.1: templ helpers — `attach`, `parseExprTokens`, `parseExprListTokens`, `parseCondTokens`, `isTemplRaw`, `trimSemicolons`, `parseForHeader`, `parseAttrExprs` (`templ.js:1-157`, ~102)
  - Files: `internal/parser/templ_exprs.go`
  - Test: `internal/parser/templ_test.go` (attr expr/cond-bool parsing, `for` header forms)
  - Done when: `go test -v ./internal/parser -run Templ` passes
- [ ] Task 9.2: `ParseTempl` decls (`templ`, `css`), HTML children/nodes/elements, `@comp`/`@templ.Raw` (`templ.js:158-309`, ~125) and `if`/`for`/`switch`/case bodies (`templ.js:310-386`, ~71)
  - Files: `internal/parser/templ.go`
  - Test: `internal/parser/templ_test.go` (both `example/**/*.templ` parse with zero errors; unclosed tag error text; control flow nesting)
  - Done when: `go test -race -v ./internal/parser` passes
- [ ] Task 9.3: `"parse"` RPC + parity harness (`toParityJSON`, lexer/parser harvesting) and the AST section of the parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (inputs harvested from the 5 parser suites, `lexer-parser.test.js`, `templ.test.js`, plus all `stdlib/**/*.go` and `example/` `.go`/`.templ`; per-suite input count > 0; unmapped JS field fails)
  - Done when: zero unallowlisted AST/parse-error diffs and `go test -race ./internal/daemon` passes

### Phase 10: `.d.ts` scanner
- [ ] Task 10.1: `TS_PRIMITIVES`/modifier tables, `declaredAny`, char helpers, comment skipping with `@dictionary` tracking, `skip`/`peek`/`matchKw`/`readIdent`/`consume` (`dts-parser.js:1-219`)
  - Files: `internal/dts/scanner.go`
  - Test: `internal/dts/scanner_test.go` (whole-word `matchKw`, nested comments, `_followsDictMark` with whitespace-only gap)
  - Done when: `go test -v ./internal/dts -run Scanner` passes
- [ ] Task 10.2: `skipStringLit`, `skipGenerics`, `skipBlock`, bracket-depth tracking, `skipTypeExpr`, tuple elements/types (`dts-parser.js:220-341`)
  - Files: `internal/dts/skip.go`
  - Test: `internal/dts/scanner_test.go` (nested generics/blocks/strings, `[a: T, b?: U]` tuples, stop sets)
  - Done when: `go test -v ./internal/dts -run Scanner` passes

### Phase 11: `.d.ts` type expressions
- [ ] Task 11.1: `parseType`, `_parseTypeNoUnion`, paren/template/numeric/named/`Promise<T>`/base types (`dts-parser.js:342-484`, ~151)
  - Files: `internal/dts/types.go`
  - Test: `internal/dts/types_test.go` (primitives incl. integer names, unions `(T | null)[]` → `Nullable`, `Promise<T>`, arrays, generics, literal types, `inReturn`)
  - Done when: `go test -v ./internal/dts -run Types` passes
- [ ] Task 11.2: `parseParams` + `funcType` (`HostFunc`, `MinArgs`, variadic) + `nullableUnion` (`dts-parser.js:485-526,1098-1137`, ~68)
  - Files: `internal/dts/funcs.go`
  - Test: `internal/dts/types_test.go` (optional/rest params, `void`/tuple returns, `any`-reference nullable marking)
  - Done when: `go test -v ./internal/dts -run Types` passes

### Phase 12: `.d.ts` declarations
- [ ] Task 12.1: `parseBody`, enum skip, modifiers, func/new-sig/type decls, heritage/`extends`, class (`@dictionary`), namespace, var decls (`dts-parser.js:527-715`, ~155)
  - Files: `internal/dts/decls.go`
  - Test: `internal/dts/parser_test.go` (cases from `test/unit/types/dts-{extends,namespaces,dictionary}.test.js` sources)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 12.2: `_declareMember`, `_parseMember`, `_parseMemberDefault`, `_readStringLit` (`dts-parser.js:716-828`)
  - Files: `internal/dts/members.go`
  - Test: `internal/dts/parser_test.go` (cases from `dts-{optional,keyword-members}.test.js`: optional members, keyword-named members, quoted names, getters)
  - Done when: `go test -v ./internal/dts -run Parser` passes
- [ ] Task 12.3: `declare module` wrapper, `parse`, `_declareTop`, `_parseTopLevelDecl`, namespace helpers `newNamespace`/`declareInNamespace` (`dts-parser.js:829-991`)
  - Files: `internal/dts/parse.go`
  - Test: `internal/dts/parser_test.go` (`declare function|var|const|class|interface|type|enum`, nested namespaces, `export` forms; all 7 `test/unit/fixtures/*.d.ts` parse)
  - Done when: `go test -race -v ./internal/dts` passes

### Phase 13: `.d.ts` merging, declaration packages & `parseDts` parity
- [ ] Task 13.1: `mergeNamespaces`, `MergeDts`, `pickMarks`, `withNamespaceMembers`, `MergeDeclaration`, `linkBases`, `ParseDts` (`dts-parser.js:992-1097,1138-1152`, ~110)
  - Files: `internal/dts/merge.go`
  - Test: `internal/dts/merge_test.go` (interface/type/function/class/const + namespace in both orders, two namespaces, cross-file merge, inputs not mutated)
  - Done when: `go test -v ./internal/dts -run Merge` passes
- [ ] Task 13.2: `ParseDeclarationPackage` — `tagPackage`, keys, `qualifyReferences`/`rewriteReferences`/`qualifyNamespaceReferences`, `referencedPackages`, `markHostAny` (`dts-parser.js:1156-1325`, ~131) + `MarshalParityJSON`
  - Files: `internal/dts/package.go`, `internal/dts/json.go`
  - Test: `internal/dts/package_test.go` (all 5 `stdlib/gofront/*/*.d.ts`: keys, `requires`, qualified `ns.T`, enum type/value identity kept after marking; `-count=5` byte-identical JSON)
  - Done when: `go test -race -count=5 ./internal/dts` passes
- [ ] Task 13.3: `"parseDts"` RPC + `dtsToParityJSON` and the `.d.ts` section of the parity test
  - Files: `internal/daemon/handlers.go`, `test/unit/go-frontend-parity.js`, `test/unit/compiler/go-frontend-parity.test.js`
  - Test: `node test/unit/run.js compiler/go-frontend-parity.test.js` (5 stdlib + 7 fixture `.d.ts`, sources harvested from `test/unit/types/dts-*.test.js`; both `parseDts` and `parseDeclarationPackage` paths)
  - Done when: zero unallowlisted `.d.ts` diffs

### Phase 14: Package resolver, import-target rules & import binding (`internal/resolver`)
- [ ] Task 14.1: `stamp.go` (`Stamp`, `StampInfo`, build-tagged ctime, `StampSet`; `file-stamp.js`) + `import_errors.go` (`ImportTargetRules`, `ImportNode`, `ErrAtImport`, `ErrImportTarget`, `Checker` interface; `import-errors.js`, ~131)
  - Files: `internal/resolver/stamp.go`, `internal/resolver/import_errors.go`, `internal/resolver/checker.go`
  - Test: `internal/resolver/import_errors_test.go` (fake `Checker`: every rule kind × `js`/`wasm`/`both`, `defer` row, `gom` wording override with no hint, `item` from `depName`, exact message texts, `ImportNode` fallback to `Pos` and col 1, `AtFile` restore); `internal/resolver/stamp_test.go` (missing file, same-size rewrite changes stamp)
  - Done when: `go test -v ./internal/resolver -run 'Stamp|ImportErrors'` passes
- [ ] Task 14.2: `resolver.go` — `IsLocalPath`, `IsBuiltinPackage`, `ResolveStdlibSource` (`^[a-z0-9]+(/[a-z0-9]+)*$` + `.go` present, via `stdlibfs.Loader`), `IsDeclarationImport`, declaration-file lookup, `LoadDeclarationPackage` cache + `Parsed`, `StampSet.Current`, `ResolveLocalDir` (`resolver.js:46-137`, ~86)
  - Files: `internal/resolver/resolver.go`
  - Test: `internal/resolver/resolver_test.go` (`.`/`..`/`./x`/`../x` local, `.\x`/`C:/x` non-local; embedded vs `rootOverride` stdlib; `.templ`-only dir resolves; cache hit keeps `Parsed()` and pointer, rewrite invalidates; `Current` false after edit)
  - Done when: `go test -race -v ./internal/resolver` passes
- [ ] Task 14.3: npm typings — `findNodeModules`, `resolveImport` (`types`/`typings`, `index.d.ts`, `@types/scope__pkg`), `ResolveAll` with skip order, untyped entries and exact warnings (`resolver.js:17-27,139-173,263-302`, ~66)
  - Files: `internal/resolver/npm.go`
  - Test: `internal/resolver/npm_test.go` (temp `node_modules` trees: each lookup step, scoped `@types`, missing types → untyped + `cannot find types for 'x', treating as any`, unparsable → `failed to parse`, skipped `js:`/local/builtin/`gofront/`/stdlib paths, first-seen order, Windows-separated `fromFile`)
  - Done when: `go test -race -v ./internal/resolver -run NPM` passes
- [ ] Task 14.4: `bind.go` — `untypedImportName`, `BindUntypedImports`, `declarationFiles` (`requires` recursion), `BindDeclarationImports` (`resolver.js:175-262`, ~61)
  - Files: `internal/resolver/bind.go`
  - Test: `internal/resolver/bind_test.go` (fake `Checker`: untyped name from alias/last element/`_` prefix for digits, `_`/`.` skipped; `unsupported package`, `web-js-only` on non-js target, `cannot dot-import`, `_` binds nothing, alias binding + `TrackImport`, recorded stamps and returned files incl. required packages)
  - Done when: `go test -race -count=5 ./internal/resolver` and `node scripts/check-go-layers.js` pass
