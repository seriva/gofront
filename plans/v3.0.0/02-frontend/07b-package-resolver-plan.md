# Package Resolver & Import Binding in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [07a-dts-parser-plan.md](07a-dts-parser-plan.md) (`internal/dts`). Split from the original `07-dts-parser-and-resolver-plan.md` so every task is ≤122 JS code LOC for `Qwen4 A3B`. Prerequisite for [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md); [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md) owns the package-target scan (`src/compiler.js:1027-1053`). Re-audited 2026-12-26 on `383e69e2`: ports `src/resolver.js` (303L), `src/file-stamp.js` (14L), and `src/link/import-errors.js` (163L, ported into `internal/resolver` to avoid a link↔resolver cycle). **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/resolver` (`FileStamp` with Linux/Darwin/other build tags, `IMPORT_TARGET_RULES` + `ErrImportTarget`, package/stdlib/npm resolution, declaration cache, and `BindUntypedImports`/`BindDeclarationImports` against a `resolver.Checker` interface).

**Done means:**
- `go test -race -count=5 ./internal/resolver/...` passes with deterministic output.
- `CGO_ENABLED=0` cross-compiles succeed for `linux`, `darwin`, and `windows` (`amd64`/`arm64`).
- `node scripts/check-go-layers.js` and `npm run check` pass (`internal/resolver` → `internal/dts` same-layer edge, acyclic; `internal/resolver` → `internal/parser` downward).

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `FileStamp`, `IMPORT_TARGET_RULES` + `ErrImportTarget`, `resolver.Checker` interface, package resolver + declaration cache, npm typings, import binding | `internal/resolver/{stamp,stamp_linux,stamp_darwin,stamp_other,checker,import_errors,resolver,npm,bind}.go` | |
| **Excluded: deferred** | Implementing `resolver.Checker` in Layer 1/2 adapters | `03-checker/02` (`internal/daemon/check_load.go`), `04-lowering/02` (`internal/compiler`) | Layer 5 `internal/checker` cannot import Layer 2 `internal/resolver`; unit tests here use a fake `Checker` |
| **Excluded: deferred** | Package-target scan and conflicting-`//gofront:target` error (`src/compiler.js:1027-1053`), `checkImportTargets` and the `local-js`/`local-wasm` callers (`src/compiler.js:579-730`), caches/DAG | `04-lowering/02` (`internal/compiler`, `internal/link`) | Lives in `compileDir`/DAG over parsed programs |
| **Excluded: deferred** | Import-path containment for local packages | `import "../../x"` outside the module | JS `resolveGwDir` has none (`src/resolver.js:129-137`); adding it is a behaviour change outside a parity port |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `383e69e2` (tag `2.3.0`, 2026-12-26).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Resolver API & checker coupling | Exports `isLocalPath`, `isBuiltinPackage`, `resolveStdlibSource`, `isDeclarationImport`, `declarationStats`, `loadDeclarationPackage`, `declarationsCurrent`, `resolveGwDir` (`.go` or `.templ`), `bindUntypedImports`, `bindDeclarationImports`, `resolveAll`, `errAtImport`/`errImportTarget`/`importNode`, and re-exports `dotImportMessage` (`src/resolver.js:44`). Uses `STDLIB_PACKAGES` and `EXCLUDED_STDLIB_PACKAGES` from `internal/types/stdlib` | `src/resolver.js:32-44,47-303`, `src/link/import-errors.js:18-30,147-163` |
| Rule table | 9 kinds (`js-file`, `npm-typed`, `npm-untyped`, `stdlib-js-only`, `stdlib-unsupported`, `shared-both`, `web-js-only`, `local-js`, `local-wasm`) with literal or function `message`/`hint`/`item`, `defer`, and `gom` per-path wording override | `src/link/import-errors.js:42-136` |
| Declaration cache & cross-platform ctime | Process-wide cache keyed by file + `FileStamp` (`${mtimeMs}:${ctimeMs}:${size}` or `"missing"`). `syscall.Stat_t` uses `.Ctim` on `linux` and `.Ctimespec` on `darwin` — a single `//go:build unix` file breaks `darwin` cross-compile CI, so split into `stamp_linux.go`, `stamp_darwin.go`, `stamp_other.go` | `src/resolver.js:47-177,268-303`, `src/file-stamp.js` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package resolver

type FileStamp struct {
	Size    int64
	MtimeNs int64
	CtimeNs int64 // stamp_linux.go (.Ctim), stamp_darwin.go (.Ctimespec), stamp_other.go (fallback MtimeNs)
}
func Stamp(path string) (FileStamp, bool)        // disk; false = "missing"
func StampInfo(fi fs.FileInfo) FileStamp         // extracts ctime via fi.Sys() when r.Stdlib.Root() != ""; embedded: zero times
type StampSet struct{ /* mutex-guarded, insertion-ordered file → FileStamp */ }
// Current distinguishes embedded stdlib virtual keys (e.g. "gofront/dom/dom.d.ts",
// checked via r.Stdlib.Stat) from disk paths (checked via Stamp).
func (s *StampSet) Current(r *Resolver) bool // declarationsCurrent

// Checker is what import diagnostics and binding need from the type checker.
// Adapters in internal/daemon/check_load.go (03-checker/02) and internal/compiler (04-lowering/02)
// implement it; Layer 5 internal/checker never imports Layer 2. Tests here use a fake.
type Checker interface {
	Target() string
	AtFile(p *ast.Program, fn func()) // atImport: diagnostics name p's file, then restore
	Err(msg string, at token.Pos, hint string)
	RecordBlocker(blocker, item string)
	DefineUntypedImport(name string, p *ast.Program, at token.Pos, pkg ImportedPkg)
	SetDeclarationLoader(load func(name string) *dts.DeclarationPackage)
	BindDeclarationImport(pkg, bound string, p *ast.Program)
	TrackImport(bound string, p *ast.Program, at token.Pos, pkg ImportedPkg)
}
type ImportedPkg struct{ Name, Path string }

type RuleCtx struct{ Path, PkgName, DepName, Target string }
type ImportTargetRule struct {
	Kind    string
	Targets []string
	Blocker string
	Item    func(RuleCtx) string
	Message func(RuleCtx) string
	Hint    func(RuleCtx) string
	Defer   bool
	Wording map[string]RuleWording
}
type RuleWording struct{ Blocker, Message, Hint string }
var ImportTargetRules []ImportTargetRule // ordered as src/link/import-errors.js:42-136
func ImportNode(spec *ast.ImportSpec) token.Pos // PathPos, else Pos, col default 1
func ErrAtImport(c Checker, p *ast.Program, spec *ast.ImportSpec, msg, hint string)
func ErrImportTarget(c Checker, p *ast.Program, spec *ast.ImportSpec, kind string, ctx RuleCtx) bool
func DotImportMessage(path string) string // delegates to types.DotImportMessage (src/resolver.js:44)

type Resolver struct {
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
	Path    string
	Typed   bool
	DtsPath string
	Result  *dts.Result
}
func (r *Resolver) ResolveAll(specs []*ast.ImportSpec, fromFile string) (imports []ResolvedImport, warnings []string)
func BindUntypedImports(progs []*ast.Program, resolved []ResolvedImport, c Checker)
func (r *Resolver) BindDeclarationImports(progs []*ast.Program, c Checker, target string, stamps *StampSet) []string // files read, sorted
```

### 2. Invariants & Safety Bounds
- Layers: `internal/resolver` at layer 2 (`internal/resolver` → `internal/dts` allowed same-layer edge, acyclic; `internal/resolver` → `internal/parser` layer 6; both → `internal/types`, `internal/types/stdlib`, `internal/jscompat`, `internal/stdlibfs`, `internal/ast`, `internal/token` layer 8). `internal/resolver` never imports `internal/checker`.
- Import specifiers are classified verbatim (`IsLocalPath`); only `fromFile`/disk joins use `filepath` (Windows-safe).
- `Resolver` is safe for concurrent use (`-race`): the declaration cache and `StampSet` are mutex-guarded; a cache hit returns the identical `*DeclarationPackage`.

### 3. Edge Cases & Error Handling
- `ResolveAll` failures never abort: unresolved or unparsable typings yield an untyped entry plus the exact JS warning text.
- `.\x`, `C:/x` specifiers are non-local exactly as in JS; Windows-separated `fromFile` resolves via `filepath`.

---

## Implementation Tasks

- [ ] Task 1: `FileStamp`, `Stamp`, `StampInfo`, `StampSet` with separate `linux`/`darwin`/other ctime files (`src/file-stamp.js`)
  - Files: `internal/resolver/stamp.go`, `internal/resolver/stamp_linux.go`, `internal/resolver/stamp_darwin.go`, `internal/resolver/stamp_other.go`
  - Test: `internal/resolver/stamp_test.go` (missing file, same-size rewrite changes stamp, embedded virtual key vs disk key in `StampSet.Current`)
  - Done when: `go test -v ./internal/resolver -run Stamp` passes and `CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build ./internal/resolver` succeeds
- [ ] Task 2: `Checker` interface (`checker.go`) + `import_errors.go` (`ImportTargetRules`, `ImportNode`, `ErrAtImport`, `ErrImportTarget`, `DotImportMessage`: `src/link/import-errors.js`, ~122 code LOC)
  - Files: `internal/resolver/checker.go`, `internal/resolver/import_errors.go`
  - Test: `internal/resolver/import_errors_test.go` (fake `Checker`: every rule kind × `js`/`wasm`/`both`, `defer` row, `gom` wording override with no hint, `item` from `depName`, exact message texts, `ImportNode` fallback to `Pos` and col 1, `AtFile` restore, `DotImportMessage`)
  - Done when: `go test -v ./internal/resolver -run ImportErrors` passes
- [ ] Task 3: `resolver.go` — `IsLocalPath`, `IsBuiltinPackage`, `ResolveStdlibSource` (`^[a-z0-9]+(/[a-z0-9]+)*$` + `.go` present, via `stdlibfs.Loader`), `IsDeclarationImport`, declaration-file lookup, `LoadDeclarationPackage` cache + `Parsed`, `StampSet.Current`, `ResolveLocalDir` (`src/resolver.js:47-138`, ~62 code LOC)
  - Files: `internal/resolver/resolver.go`
  - Test: `internal/resolver/resolver_test.go` (`.`/`..`/`./x`/`../x` local, `.\x`/`C:/x` non-local; embedded vs `rootOverride` stdlib; `.templ`-only dir resolves; cache hit keeps `Parsed()` and pointer, rewrite invalidates; `Current` false after edit)
  - Done when: `go test -race -v ./internal/resolver` passes
- [ ] Task 4: npm typings — `findNodeModules`, `resolveImport` (`types`/`typings`, `index.d.ts`, `@types/scope__pkg`), `ResolveAll` with skip order, untyped entries and exact warnings (`src/resolver.js:18-28,140-177,268-303`, ~66 code LOC)
  - Files: `internal/resolver/npm.go`
  - Test: `internal/resolver/npm_test.go` (temp `node_modules` trees: each lookup step, scoped `@types`, missing types → untyped + `cannot find types for 'x', treating as any`, `failed to parse` triggered via unreadable `index.d.ts` directory / `os.ReadFile` failure or package-internal test hook since `dts-parser.js` has no `throw`, skipped `js:`/local/builtin/`gofront/`/stdlib paths, first-seen order, Windows-separated `fromFile`)
  - Done when: `go test -race -v ./internal/resolver -run NPM` passes
- [ ] Task 5: `bind.go` — `untypedImportName`, `BindUntypedImports`, `declarationFiles` (`requires` recursion), `BindDeclarationImports` (`src/resolver.js:179-266`, ~71 code LOC)
  - Files: `internal/resolver/bind.go`
  - Test: `internal/resolver/bind_test.go` (fake `Checker`: untyped name from alias/last element/`_` prefix for digits, `_`/`.` skipped; `unsupported package`, `web-js-only` on non-js target, `cannot dot-import`, `_` binds nothing, alias binding + `TrackImport`, recorded stamps and returned files incl. required packages)
  - Done when: `go test -race -count=5 ./internal/resolver`, `node scripts/check-go-layers.js`, and `npm run check` pass
