# Package Resolver & Import Binding in Go — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** Follows [09-dts-parser-plan.md](09-dts-parser-plan.md) (`internal/dts`), [06-go-parser-types-and-signatures-plan.md](06-go-parser-types-and-signatures-plan.md) (`parser.ImportSpecs`), [03-stdlib-type-tables-plan.md](03-stdlib-type-tables-plan.md) (`internal/types/stdlib`), [02-types-model-plan.md](02-types-model-plan.md) (`types.DotImportMessage`), and [10-go-workspace-and-daemon-plan.md](../01-prep/10-go-workspace-and-daemon-plan.md) (`internal/stdlibfs`, `internal/jscompat`). Split from the original `07-dts-parser-and-resolver-plan.md` so every task is ≤122 JS code LOC for `Qwen4 A3B`. Prerequisite for [01-checker-constants-scopes-and-operators-plan.md](../03-checker/01-checker-constants-scopes-and-operators-plan.md); [02-linking-caches-and-compiler-dag-plan.md](../04-lowering/02-linking-caches-and-compiler-dag-plan.md) owns the package-target scan (`src/compiler.js` `resolveDeclaredTarget`/`resolvePackageTarget`/`checkImportTargets`). Re-audited on `a14b8df1` (`src/resolver.js`, `src/file-stamp.js`, `src/link/import-errors.js` unchanged since tag `2.3.0` `383e69e2`) and upgraded to the low-tier (`Qwen4`) task contract with exact Go signatures, dependency tables, pseudocode, JS→Go gotchas, and concrete test assertions: ports `src/resolver.js` (303L), `src/file-stamp.js` (14L), and `src/link/import-errors.js` (163L, ported into `internal/resolver` to avoid a link↔resolver cycle). **Model tier:** Qwen4.  
**Release note:** None — internal port with no user-visible change until the Go compiler ships ([03-go-only-cutover-and-v3-release-plan.md](../08-release/03-go-only-cutover-and-v3-release-plan.md)); no task of this plan touches `CHANGELOG.md`.  

---

## Goal

Build `internal/resolver` (`FileStamp` with Linux/Darwin/other build tags, `IMPORT_TARGET_RULES` + `ErrImportTarget`, package/stdlib/npm resolution, declaration cache, and `BindUntypedImports`/`BindDeclarationImports` against a `resolver.Checker` interface).

**Done means:**
- `go test -race -count=5 ./internal/resolver/...` and `go vet . ./cmd/... ./internal/...` pass with deterministic output.
- `CGO_ENABLED=0` cross-compiles succeed for `linux`, `darwin`, and `windows` (`amd64`/`arm64`) (`GOOS=<os> GOARCH=<arch> CGO_ENABLED=0 go build ./internal/resolver`).
- `node scripts/check-go-layers.js` and `npm run check` pass (`internal/resolver` → `internal/dts` same-layer edge, acyclic; `internal/resolver` → `internal/parser` downward; zero `internal/checker` imports).

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | `FileStamp` + `StampSet`, `IMPORT_TARGET_RULES` + `ErrImportTarget`, `resolver.Checker` interface, package resolver + declaration cache, npm typings, import binding | `internal/resolver/{stamp,stamp_linux,stamp_darwin,stamp_other,checker,import_errors,resolver,npm,bind}.go` | |
| **Excluded: deferred** | Implementing `resolver.Checker` in Layer 1/2 adapters | `03-checker/02` (`internal/daemon/check_load.go`), `04-lowering/02` (`internal/compiler`) | Layer 5 `internal/checker` cannot import Layer 2 `internal/resolver`; unit tests here use a fake `Checker` |
| **Excluded: deferred** | Package-target scan, conflicting-`//gofront:target` error, `checkImportTargets`, and `local-js`/`local-wasm` callers (`src/compiler.js`), caches/DAG | `04-lowering/02` (`internal/compiler`, `internal/link`) | Lives in `compileDir`/DAG over parsed programs |
| **Excluded: deferred** | Import-path containment for local packages | `import "../../x"` outside the module | JS `resolveGwDir` (`src/resolver.js`) has none; adding it is a behaviour change outside a parity port |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `a14b8df1` (`src/resolver.js`, `src/file-stamp.js`, `src/link/import-errors.js` unchanged since tag `2.3.0` `383e69e2`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Resolver API & checker coupling | `src/resolver.js` exports `isLocalPath`, `isBuiltinPackage`, `resolveStdlibSource`, `isDeclarationImport`, `declarationStats`, `loadDeclarationPackage`, `declarationsCurrent`, `resolveGwDir` (`.go` or `.templ`), `bindUntypedImports`, `bindDeclarationImports`, `resolveAll`, re-exports `errAtImport`/`errImportTarget`/`importNode` (`src/link/import-errors.js`) and `dotImportMessage` (`src/typechecker/types.js`). Uses `STDLIB_PACKAGES` (`internal/types/stdlib` `IsStdlibPackage`) and `EXCLUDED_STDLIB_PACKAGES` (`internal/types/stdlib` `ExcludedStdlibPackage`). All regexes (`STDLIB_PATH_RE`, `DECLARATION_PATH_RE`, `untypedImportName`) are RE2-safe | Read & regex audit of `src/resolver.js`, `src/link/import-errors.js` on `a14b8df1` |
| Rule table | 9 kinds (`js-file`, `npm-typed`, `npm-untyped`, `stdlib-js-only`, `stdlib-unsupported`, `shared-both`, `web-js-only`, `local-js`, `local-wasm`) with literal or function `message`/`hint`/`item`, `defer`, and `gom` per-path wording override (suppressing the row's hint while changing blocker to `"gom usage"` and message to `"package 'gom' is not available in wasm packages"`) | Read of `src/link/import-errors.js` (`IMPORT_TARGET_RULES`, `errImportTarget`) and `test/unit/compiler/targets.test.js` (`ruleCases`) |
| Declaration cache & cross-platform ctime | Process-wide cache keyed by file + `FileStamp` (`${mtimeMs}:${ctimeMs}:${size}` or `"missing"`). Verified via `go doc syscall.Stat_t`: `linux/{amd64,arm64}` has `Ctim syscall.Timespec` (`.Nano()`), `darwin/{amd64,arm64}` has `Ctimespec syscall.Timespec` (`.Nano()`) — a single `//go:build unix` file breaks `darwin` cross-compile CI, so split into `stamp_linux.go`, `stamp_darwin.go`, `stamp_other.go`. `embed.FS` returns zero `ModTime()` and `Sys() == nil`, so `StampInfo` must guard `fi.ModTime().IsZero()` before `.UnixNano()` | `src/resolver.js` (`declarationCache`, `loadDeclarationPackage`, `declarationsCurrent`), `src/file-stamp.js` (`fileStamp`); `GOOS={linux,darwin} GOARCH={amd64,arm64} go doc syscall.Stat_t` on `a14b8df1` |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

```go
package resolver

type FileStamp struct {
	Size    int64
	MtimeNs int64
	CtimeNs int64 // stamp_linux.go (.Ctim.Nano()), stamp_darwin.go (.Ctimespec.Nano()), stamp_other.go (fallback MtimeNs)
}
func Stamp(path string) (FileStamp, bool) // disk; false = "missing"
// StampInfo extracts Size, MtimeNs (0 when fi.ModTime().IsZero(), avoiding
// time.Time{}.UnixNano()), and CtimeNs from fi.Sys() (falling back to MtimeNs
// when fi.Sys() is nil, e.g. embed.FS, or on non-linux/darwin).
func StampInfo(fi fs.FileInfo) FileStamp
type StampSet struct{ /* mutex-guarded, insertion-ordered key → {FileStamp, embedded bool} */ }
func NewStampSet() *StampSet
func (s *StampSet) Set(key string, stamp FileStamp, embedded bool)
func (s *StampSet) Len() int
func (s *StampSet) Clone() *StampSet
// Current checks every recorded entry: embedded virtual keys (e.g.
// "gofront/dom/dom.d.ts") via stdlib.Stat + StampInfo, disk paths via Stamp.
// Returns true when s is nil or empty (matching JS declarationsCurrent([])).
func (s *StampSet) Current(stdlib *stdlibfs.Loader) bool // declarationsCurrent

// Checker is what import diagnostics and binding need from the type checker.
// Adapters in internal/daemon/check_load.go (03-checker/02) and internal/compiler (04-lowering/02)
// implement it; Layer 5 internal/checker never imports Layer 2. Tests here use a fake.
type Checker interface {
	Target() string
	AtFile(p *ast.Program, fn func()) // atImport: re-entrant save/restore of current file & source
	Err(msg string, at token.Pos, hint string)
	RecordBlocker(blocker, item string)
	DefineUntypedImport(name string, p *ast.Program, at token.Pos, pkg ImportedPkg)
	SetDeclarationLoader(load func(name string) *dts.DeclarationPackage)
	// BindDeclarationImport loads pkg (and its requires) via the registered loader
	// and binds it under bound in p (JS: bindDeclarationPackage(useDeclarationPackage(pkg), bound, p._filename)).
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
var ImportTargetRules []ImportTargetRule // ordered as src/link/import-errors.js IMPORT_TARGET_RULES
// ImportNode applies JS's field-by-field fallback: Line = PathPos.Line else Pos.Line;
// Col = PathPos.Col else Pos.Col else 1 (File/Offset from PathPos when PathPos.Line != 0 else Pos).
func ImportNode(spec *ast.ImportSpec) token.Pos
func ErrAtImport(c Checker, p *ast.Program, spec *ast.ImportSpec, msg, hint string)
// ErrImportTarget sets at.Path = spec.Path and at.Target = c.Target(). When Wording[spec.Path]
// matches, override.Hint replaces row.Hint verbatim (empty suppresses the row hint), while empty
// override.Blocker falls back to row.Blocker; RecordBlocker receives row.Item(at) or spec.Path.
func ErrImportTarget(c Checker, p *ast.Program, spec *ast.ImportSpec, kind string, ctx RuleCtx) bool
func DotImportMessage(path string) string // delegates to types.DotImportMessage

type Resolver struct {
	Stdlib *stdlibfs.Loader
	// owns mutex-guarded declaration cache (key → {stamp, pkg}) and parsed counter; no package globals
}
func New(stdlib *stdlibfs.Loader) *Resolver
func (r *Resolver) Parsed() int // declarationStats.parsed
func IsLocalPath(importPath string) bool
func IsBuiltinPackage(importPath string) bool
func IsDeclarationImport(importPath string) bool
// ResolveStdlibSource returns (importPath, true) when embedded (r.Stdlib.Root() == "")
// or (filepath.Join(r.Stdlib.Root(), filepath.FromSlash(importPath)), true) on disk override.
func (r *Resolver) ResolveStdlibSource(importPath string) (string, bool)
func (r *Resolver) ResolveLocalDir(importPath, fromFile string) (string, bool) // resolveGwDir: .go or .templ
// LoadDeclarationPackage validates name against ^[a-z0-9]+$, records into stamps (when non-nil)
// before checking the cache, uses virtual key + embedded=true when r.Stdlib.Root() == "" or disk
// path + Stamp (embedded=false) otherwise, and returns nil on missing/read/parse error without caching.
func (r *Resolver) LoadDeclarationPackage(name string, stamps *StampSet) *dts.DeclarationPackage
type ResolvedImport struct {
	Path    string
	Typed   bool
	DtsPath string
	Result  *dts.Result
}
// ResolveAll emits exact JS warnings:
//   "gofront: warning: cannot find types for '<path>', treating as any"
//   "gofront: warning: failed to parse '<dtsPath>': <err>"
func (r *Resolver) ResolveAll(specs []*ast.ImportSpec, fromFile string) (imports []ResolvedImport, warnings []string)
func BindUntypedImports(progs []*ast.Program, resolved []ResolvedImport, c Checker)
func (r *Resolver) BindDeclarationImports(progs []*ast.Program, c Checker, target string, stamps *StampSet) []string // files read, sorted
```

### 2. Invariants & Safety Bounds
- Layers: `internal/resolver` at layer 2 (`internal/resolver` → `internal/dts` allowed same-layer edge, acyclic; `internal/resolver` → `internal/parser` layer 6; both → `internal/types`, `internal/types/stdlib`, `internal/jscompat`, `internal/stdlibfs`, `internal/ast`, `internal/token` layer 8). `internal/resolver` never imports `internal/checker`.
- Import specifiers are classified verbatim (`IsLocalPath`); only `fromFile`/disk joins use `filepath` (Windows-safe).
- `Resolver` is safe for concurrent use (`-race`): the declaration cache and `StampSet` are mutex-guarded; a cache hit returns the identical `*dts.DeclarationPackage` pointer.
- Zero package-level mutable cache state: all caching lives on `*Resolver` instances.

### 3. Edge Cases & Error Handling
- `ResolveAll` failures never abort: unresolved or unparsable typings yield an untyped entry (`Typed: false`) plus the exact JS warning text (`gofront: warning: ...`). `resolveImport` checks `.d.ts` existence via `os.Stat` (`err == nil`, matching JS `existsSync`, without filtering `!fi.IsDir()`) so a directory named `index.d.ts` reaches `os.ReadFile` and produces the `failed to parse` warning.
- `.\x`, `C:/x` specifiers are classified non-local verbatim on every OS (never `filepath.ToSlash` before `IsLocalPath`); disk joins (`fromFile`, `pkgDir`, `ResolveLocalDir`) use `filepath.Abs`/`filepath.Dir`/`filepath.Join` with `filepath.FromSlash` on slash-separated import specifiers.
- `untypedImportName` keeps `$` (`[^A-Za-z0-9_$]` → `_`), returns `""` for `_`/`.`/trailing-`/` empty segment, prefixes `_` for leading ASCII digits, and `BindUntypedImports` passes the default (unaliased) name in `ImportedPkg.Name` while binding only paths present in `resolved` with `Typed == false`.
- `BindDeclarationImports` checks `!pkg` (`unsupported package '<path>'`) before `target != "js"` (`web-js-only`), and `target != "js"` before `alias != "_"` (so `import _ "gofront/dom"` still reports `web-js-only` on `wasm`/`both`, while on `js` it binds nothing and returns no files); `declarationFiles` also records into `stamps` and stops on cycles.

---

## Implementation Tasks

Each `Done when` includes `go vet . ./cmd/... ./internal/...` staying clean (`01-prep/10` *Go package pattern*). Every task is sized for `Qwen4` and compiles and passes `go test` sequentially with zero forward dependencies.

- [ ] Task 1: `FileStamp`, `Stamp`, `StampInfo`, and `StampSet` with platform-specific `ctime` files (`internal/resolver/stamp*.go`)
  - Files: `internal/resolver/stamp.go`, `internal/resolver/stamp_linux.go`, `internal/resolver/stamp_darwin.go`, `internal/resolver/stamp_other.go`, `internal/resolver/stamp_test.go`
  - Spec:
    - Package `resolver` (`internal/resolver`, layer 2; imports `io/fs`, `os`, `sync`, `syscall` [in linux/darwin files only], `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/stdlibfs`). NEVER import the root package `github.com/seriva/gofront` in production files (only `stamp_test.go` may import it for `gofront.EmbeddedStdlibFS()`, per `01-prep/10` `scripts/check-go-layers.js` rule 5).
    - JS anchors: `src/file-stamp.js` (`fileStamp`), `src/resolver.js` (`declarationsCurrent`).
    - Dependency table:
      | JS construct | Existing Go symbol/signature |
      |---|---|
      | `Map<string, stamp>` (insertion order) | `*jscompat.OrderedMap[string, stampEntry]` (`internal/jscompat/ordered.go`, `01-prep/10` Task 5) |
      | Embedded/disk stdlib `stat` | `(*stdlibfs.Loader).Stat(rel string) (fs.FileInfo, error)` (`internal/stdlibfs/stdlibfs.go`, `01-prep/10` Task 2) |
    - Exact build tags & unexported platform helper (each file ~10–14 LOC):
      - `stamp_linux.go` (`//go:build linux`): `func ctimeFromSys(sys any) (int64, bool)`: asserts `st, ok := sys.(*syscall.Stat_t)`; returns `st.Ctim.Nano(), true` else `0, false`.
      - `stamp_darwin.go` (`//go:build darwin`): `func ctimeFromSys(sys any) (int64, bool)`: asserts `st, ok := sys.(*syscall.Stat_t)`; returns `st.Ctimespec.Nano(), true` else `0, false`.
      - `stamp_other.go` (`//go:build !linux && !darwin`): `func ctimeFromSys(sys any) (int64, bool) { return 0, false }`.
    - Exact exported types & functions in `internal/resolver/stamp.go`:
      - `type FileStamp struct { Size int64; MtimeNs int64; CtimeNs int64 }`
      - `func StampInfo(fi fs.FileInfo) FileStamp`:
        ```go
        var mtime int64
        if !fi.ModTime().IsZero() {
            mtime = fi.ModTime().UnixNano()
        }
        ctime, ok := ctimeFromSys(fi.Sys())
        if !ok {
            ctime = mtime
        }
        return FileStamp{Size: fi.Size(), MtimeNs: mtime, CtimeNs: ctime}
        ```
      - `func Stamp(path string) (FileStamp, bool)`: `fi, err := os.Stat(path); if err != nil { return FileStamp{}, false }; return StampInfo(fi), true`.
      - `type stampEntry struct { stamp FileStamp; embedded bool }`
      - `type StampSet struct { mu sync.RWMutex; entries *jscompat.OrderedMap[string, stampEntry] }`
      - `func NewStampSet() *StampSet`: returns `&StampSet{entries: jscompat.NewOrderedMap[string, stampEntry]()}`.
      - `func (s *StampSet) Set(key string, stamp FileStamp, embedded bool)`: no-op if `s == nil`; locks `s.mu`, lazily initializes `s.entries` if nil, calls `s.entries.Set(key, stampEntry{stamp: stamp, embedded: embedded})`.
      - `func (s *StampSet) Len() int`: returns `0` if `s == nil`; under `RLock` returns `s.entries.Len()`.
      - `func (s *StampSet) Clone() *StampSet`: returns `NewStampSet()` if `s == nil`; under `RLock` copies all `s.entries.Entries()` in insertion order into a fresh `*StampSet`.
      - `func (s *StampSet) Current(stdlib *stdlibfs.Loader) bool`: if `s == nil` return `true`; snapshot `entries := s.entries.Entries()` under `RLock` (releasing lock before I/O!); for each `e`: if `e.Value.embedded` `{ if stdlib == nil { return false }; fi, err := stdlib.Stat(e.Key); if err != nil || StampInfo(fi) != e.Value.stamp { return false } }` else `{ cur, ok := Stamp(e.Key); if !ok || cur != e.Value.stamp { return false } }`; return `true`.
    - Gotchas: MUST guard `!fi.ModTime().IsZero()` before `.UnixNano()` (otherwise zero `time.Time{}` from `embed.FS` yields `-6795364578871345152` instead of `0`); MUST release `s.mu` before calling `os.Stat`/`stdlib.Stat` in `Current`; nil `*StampSet` MUST be safe on `Set`/`Len`/`Clone`/`Current` (`(*StampSet)(nil).Current(nil) == true`).
    - Non-goals: no `Checker`, `ImportTargetRules`, or `Resolver` yet (Tasks 2–5).
  - Test: `internal/resolver/stamp_test.go` — `Stamp` on missing file returns `(FileStamp{}, false)`; same-size rewrite with restored `os.Chtimes` mtime (sleep `time.Sleep(15 * time.Millisecond)` between the initial `os.Chtimes`+`Stamp` and the rewrite+`os.Chtimes` so `CtimeNs` reliably advances under `go test -race -count=5` on coarse-clock CI filesystems) changes `CtimeNs` on linux/darwin; `StampInfo` with a fake `fs.FileInfo` returning zero `ModTime()` and `Sys() == nil` gives `MtimeNs == 0, CtimeNs == 0`; `(*StampSet)(nil).Current(nil) -> true`, `NewStampSet().Current(nil) -> true`; editing or deleting a recorded disk file makes `Current` return `false`; mixing an embedded virtual key (`"gofront/dom/dom.d.ts"` via `stdlibfs.New(gofront.EmbeddedStdlibFS(), "")`) and a disk key in the same `StampSet` returns `true` when unchanged, `false` when `stdlib == nil`, and `false` after editing the disk key; `Clone` independence + concurrent `Set`/`Current` under `-race`.
  - Done when: `go test -race -v ./internal/resolver -run Stamp`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `CGO_ENABLED=0` cross-compiles (`for os in linux darwin windows; do for arch in amd64 arm64; do GOOS=$os GOARCH=$arch CGO_ENABLED=0 go build ./internal/resolver || exit 1; done; done`) pass
- [ ] Task 2: `Checker` interface (`internal/resolver/checker.go`) and import target diagnostics (`internal/resolver/import_errors.go`)
  - Files: `internal/resolver/checker.go`, `internal/resolver/import_errors.go`, `internal/resolver/import_errors_test.go`
  - Spec:
    - Package `resolver` (layer 2; imports `fmt`, `slices`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/dts`, `github.com/seriva/gofront/internal/token`, `github.com/seriva/gofront/internal/types`). NEVER import `internal/checker`.
    - JS anchors: `src/link/import-errors.js` (`importNode`, `atImport`, `errAtImport`, `IMPORT_TARGET_RULES`, `ruleText`, `errImportTarget`), `src/resolver.js` (`dotImportMessage` re-export).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `Program`, `ImportSpec` (`_line`/`_col`/`line`/`col`) | `*ast.Program`, `*ast.ImportSpec` (`Pos`, `PathPos` — `internal/ast/decls.go`, `02-frontend/01`) |
      | Position struct | `token.Pos` (`internal/token/token.go`, `02-frontend/01`) |
      | `DeclarationPackage` | `*dts.DeclarationPackage` (`internal/dts/package.go`, `02-frontend/09` Task 11) |
      | `dotImportMessage(path)` | `types.DotImportMessage(path string) string` (`internal/types/print.go`, `02-frontend/02` Task 8) |
    - Exact exported types in `internal/resolver/checker.go`:
      - `type ImportedPkg struct { Name, Path string }`
      - `type Checker interface`: exact 8 methods from *Approach §1* (`Target`, `AtFile`, `Err`, `RecordBlocker`, `DefineUntypedImport`, `SetDeclarationLoader`, `BindDeclarationImport`, `TrackImport`).
    - Exact exported types, vars, and functions in `internal/resolver/import_errors.go`:
      - `type RuleCtx struct { Path, PkgName, DepName, Target string }`
      - `type RuleWording struct { Blocker, Message, Hint string }`
      - `type ImportTargetRule struct { Kind string; Targets []string; Blocker string; Item func(RuleCtx) string; Message func(RuleCtx) string; Hint func(RuleCtx) string; Defer bool; Wording map[string]RuleWording }`
      - `var ImportTargetRules = []ImportTargetRule{...}` — exact **9** rows in `src/link/import-errors.js` `IMPORT_TARGET_RULES` order, indexed into unexported read-only `importTargetRuleByKind map[string]ImportTargetRule` in `init()`:
        | Kind | Targets | Blocker | Item | Message | Hint | Defer / Wording |
        |---|---|---|---|---|---|---|
        | `js-file` | `wasm`, `both` | `js: import` | `spec.Path` | `"js: imports are not allowed in wasm packages"` | — | — |
        | `npm-typed` | `wasm`, `both` | `js: import` | `spec.Path` | `"js: imports are not allowed in wasm packages"` | — | — |
        | `npm-untyped` | `wasm`, `both` | — | — | — | — | `Defer: true` |
        | `stdlib-js-only` | `wasm`, `both` | `unsupported stdlib import` | `spec.Path` | `"package '<Path>' is only available in js packages"` | `"move this code to a js package"` | `Wording["gom"]`: `{Blocker: "gom usage", Message: "package 'gom' is not available in wasm packages", Hint: ""}` |
        | `stdlib-unsupported` | `wasm`, `both` | `unsupported stdlib import` | `spec.Path` | `"'<Path>' is not yet available in wasm packages"` | — | — |
        | `shared-both` | `both` | — | — | `"'gofront/shared' requires a wasm-only package (//gofront:target wasm): a both package has no linear memory on the JS side"` | — | — |
        | `web-js-only` | `wasm`, `both` | `js: import` | `spec.Path` | `"'<Path>' is only available in js packages"` | — | — |
        | `local-js` | `wasm`, `both` | `js package import` | `ctx.DepName` | `"package '<PkgName>' (<Target>) cannot import '<DepName>' (js)"` | — | — |
        | `local-wasm` | `both` | `wasm package import` | `ctx.DepName` | `"package '<PkgName>' (both) can only import 'both' packages; '<DepName>' is wasm"` | — | — |
      - `func ImportNode(spec *ast.ImportSpec) token.Pos`:
        ```go
        if spec == nil {
            return token.Pos{Col: 1}
        }
        pos := spec.Pos
        if spec.PathPos.Line != 0 {
            pos.File = spec.PathPos.File
            pos.Offset = spec.PathPos.Offset
            pos.Line = spec.PathPos.Line
        }
        if spec.PathPos.Col != 0 {
            pos.Col = spec.PathPos.Col
        }
        if pos.Col == 0 {
            pos.Col = 1
        }
        return pos
        ```
      - `func ErrAtImport(c Checker, p *ast.Program, spec *ast.ImportSpec, msg, hint string)`: `if c == nil { return }; c.AtFile(p, func() { c.Err(msg, ImportNode(spec), hint) })`.
      - `func ErrImportTarget(c Checker, p *ast.Program, spec *ast.ImportSpec, kind string, ctx RuleCtx) bool`:
        ```go
        if c == nil || spec == nil {
            return false
        }
        row, ok := importTargetRuleByKind[kind]
        if !ok || !slices.Contains(row.Targets, c.Target()) || row.Defer {
            return false
        }
        at := ctx
        at.Path = spec.Path
        at.Target = c.Target()
        override, hasOverride := row.Wording[spec.Path]
        blocker := row.Blocker
        if hasOverride && override.Blocker != "" {
            blocker = override.Blocker
        }
        if blocker != "" {
            item := spec.Path
            if row.Item != nil { item = row.Item(at) }
            c.RecordBlocker(blocker, item)
        }
        var msg, hint string
        if hasOverride {
            msg = override.Message
            if msg == "" && row.Message != nil { msg = row.Message(at) }
            hint = override.Hint // empty intentionally suppresses row.Hint (e.g. "gom")
        } else {
            if row.Message != nil { msg = row.Message(at) }
            if row.Hint != nil { hint = row.Hint(at) }
        }
        ErrAtImport(c, p, spec, msg, hint)
        return true
        ```
      - `func DotImportMessage(path string) string { return types.DotImportMessage(path) }`.
    - Gotchas: when `Wording[spec.Path]` matches (`"gom"`), `override.Hint` (`""`) MUST suppress `row.Hint` (`"move this code to a js package"`), whereas empty `override.Blocker` falls back to `row.Blocker`; `"shared-both"` has empty `Blocker` so `RecordBlocker` MUST NOT be called; `"npm-untyped"` has `Defer: true` so `ErrImportTarget` returns `false` without calling `RecordBlocker` or `Err`; `ImportNode` applies field-by-field fallback so `{Pos: {Line: 3, Col: 7}, PathPos: {Line: 4, Col: 0}}` yields `{Line: 4, Col: 7}` and `{Pos: {Line: 3, Col: 0}, PathPos: {}}` yields `{Line: 3, Col: 1}`.
    - Non-goals: package resolution and import binding land in Tasks 3–5.
  - Test: `internal/resolver/import_errors_test.go` — define reusable `fakeChecker` implementing `Checker` (reused by Task 5 `bind_test.go`!) with re-entrant `AtFile` stack saving/restoring `currentFile`: test every one of the 9 rule kinds × `js`/`wasm`/`both` (matching `test/unit/compiler/targets.test.js` `ruleCases`), `"npm-untyped"` returns `false` with 0 errors/blockers, `"stdlib-js-only"` with `"regexp"` reports `"package 'regexp' is only available in js packages"` + hint `"move this code to a js package"` + blocker `("unsupported stdlib import", "regexp")`, `"stdlib-js-only"` with `"gom"` reports `"package 'gom' is not available in wasm packages"` + empty hint `""` + blocker `("gom usage", "gom")`, `"shared-both"` fires only on `"both"` with 0 blockers, `"local-js"`/`"local-wasm"` pass `ctx.DepName` to `RecordBlocker`, unknown kind returns `false`, `ImportNode` field-by-field fallback (`PathPos` complete, `PathPos` line-only, `Pos` only, both zero Col → `1`, `nil` spec → `Col: 1`), nested re-entrant `AtFile` restores outer program, `DotImportMessage("fmt") -> "dot-import of 'fmt' is not supported"`.
  - Done when: `go test -v ./internal/resolver -run ImportErrors`, `go vet . ./cmd/... ./internal/...`, and `node scripts/check-go-layers.js` pass
- [ ] Task 3: `Resolver` core — path classifiers, stdlib/local lookup, and cached `LoadDeclarationPackage` (`internal/resolver/resolver.go`)
  - Files: `internal/resolver/resolver.go`, `internal/resolver/resolver_test.go`
  - Spec:
    - Package `resolver` (layer 2; imports `os`, `path/filepath`, `regexp`, `strings`, `sync`, `github.com/seriva/gofront/internal/dts`, `github.com/seriva/gofront/internal/stdlibfs`, `github.com/seriva/gofront/internal/types/stdlib`).
    - JS anchors: `src/resolver.js` (`isLocalPath`, `isBuiltinPackage`, `STDLIB_PATH_RE`, `resolveStdlibSource`, `DECLARATION_PATH_RE`, `isDeclarationImport`, `resolveDeclarationFile`, `declarationCache`, `declarationStats`, `loadDeclarationPackage`, `resolveGwDir`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `STDLIB_PACKAGES.has(p)` | `stdlib.IsStdlibPackage(pkg string) bool` (`internal/types/stdlib/registry.go`, `02-frontend/03` Task 2) |
      | `parseDeclarationPackage(src, name)` | `dts.ParseDeclarationPackage(source, name string) (*dts.DeclarationPackage, error)` (`internal/dts/package.go`, `02-frontend/09` Task 11) |
      | `stdlib/` fs access | `(*stdlibfs.Loader).{Root,ReadDir,ReadFile,Stat,Exists}` (`internal/stdlibfs/stdlibfs.go`, `01-prep/10` Task 2) |
      | `fileStamp` / `StampSet` | `Stamp`, `StampInfo`, `*StampSet` (`internal/resolver/stamp.go`, Task 1) |
    - Exact exported & unexported symbols in `internal/resolver/resolver.go`:
      - `var stdlibPathRE = regexp.MustCompile("^[a-z0-9]+(/[a-z0-9]+)*$")`
      - `var declNameRE = regexp.MustCompile("^[a-z0-9]+$")`
      - `var declPathRE = regexp.MustCompile("^gofront/([a-z0-9]+)$")`
      - `type declCacheEntry struct { stamp FileStamp; pkg *dts.DeclarationPackage }`
      - `type Resolver struct { Stdlib *stdlibfs.Loader; mu sync.Mutex; declCache map[string]declCacheEntry; parsed int }`
      - `func New(stdlib *stdlibfs.Loader) *Resolver`: returns `&Resolver{Stdlib: stdlib, declCache: make(map[string]declCacheEntry)}`.
      - `func (r *Resolver) Parsed() int`: locks `r.mu`, returns `r.parsed`.
      - `func IsLocalPath(importPath string) bool`: `importPath == "." || importPath == ".." || strings.HasPrefix(importPath, "./") || strings.HasPrefix(importPath, "../")` (verbatim, NEVER `filepath.ToSlash` first!).
      - `func IsBuiltinPackage(importPath string) bool`: `return stdlib.IsStdlibPackage(importPath)`.
      - `func IsDeclarationImport(importPath string) bool`: `return strings.HasPrefix(importPath, "gofront/") && !IsBuiltinPackage(importPath)`.
      - `func (r *Resolver) ResolveStdlibSource(importPath string) (string, bool)`: checks `r != nil && r.Stdlib != nil && stdlibPathRE.MatchString(importPath)`, calls `entries, err := r.Stdlib.ReadDir(importPath)`, requires at least one entry with `strings.HasSuffix(e.Name(), ".go")`; returns `(importPath, true)` when `r.Stdlib.Root() == ""` else `(filepath.Join(r.Stdlib.Root(), filepath.FromSlash(importPath)), true)`.
      - Unexported `func (r *Resolver) declarationFile(name string) (rel, key string, embedded, ok bool)`: validates `r != nil && r.Stdlib != nil && declNameRE.MatchString(name)`, `rel = "gofront/" + name + "/" + name + ".d.ts"`, checks `r.Stdlib.Exists(rel)`; if `r.Stdlib.Root() == ""` returns `(rel, rel, true, true)`, else returns `(rel, filepath.Join(r.Stdlib.Root(), filepath.FromSlash(rel)), false, true)`.
      - `func (r *Resolver) LoadDeclarationPackage(name string, stamps *StampSet) *dts.DeclarationPackage`:
        ```go
        rel, key, embedded, ok := r.declarationFile(name)
        if !ok { return nil }
        var stamp FileStamp
        if embedded {
            fi, err := r.Stdlib.Stat(rel)
            if err != nil { return nil }
            stamp = StampInfo(fi)
        } else {
            s, ok := Stamp(key)
            if !ok { return nil }
            stamp = s
        }
        if stamps != nil { stamps.Set(key, stamp, embedded) } // record BEFORE cache check!
        r.mu.Lock()
        if cached, ok := r.declCache[key]; ok && cached.stamp == stamp {
            r.mu.Unlock()
            return cached.pkg
        }
        r.mu.Unlock()
        data, err := r.Stdlib.ReadFile(rel)
        if err != nil { return nil }
        pkg, err := dts.ParseDeclarationPackage(string(data), name)
        if err != nil || pkg == nil { return nil }
        r.mu.Lock()
        if cached, ok := r.declCache[key]; ok && cached.stamp == stamp {
            r.mu.Unlock()
            return cached.pkg
        }
        if r.declCache == nil { r.declCache = make(map[string]declCacheEntry) }
        r.parsed++
        r.declCache[key] = declCacheEntry{stamp: stamp, pkg: pkg}
        r.mu.Unlock()
        return pkg
        ```
      - `func (r *Resolver) ResolveLocalDir(importPath, fromFile string) (string, bool)`: `absFrom, err := filepath.Abs(fromFile)` → `dir := filepath.Join(filepath.Dir(absFrom), filepath.FromSlash(importPath))` → `entries, err := os.ReadDir(dir)` → returns `(dir, true)` iff any entry ends with `".go"` or `".templ"`.
    - Gotchas: `stamps.Set(...)` MUST run even on a cache hit (otherwise a second package compile with a fresh `StampSet` misses its declaration stamps!); double-checking `r.declCache` under `r.mu` after parsing keeps `LoadDeclarationPackage` race-safe and pointer-consistent under concurrent callers; never cache `nil` on read/parse failure; `.\x` and `C:/x` MUST return `false` from `IsLocalPath`.
    - Non-goals: npm typings (`ResolveAll`) and import binding land in Tasks 4–5.
  - Test: `internal/resolver/resolver_test.go` (may import `github.com/seriva/gofront` for `gofront.EmbeddedStdlibFS()` — allowed for `*_test.go` by `scripts/check-go-layers.js` rule 5; production `resolver.go` MUST NOT) — `IsLocalPath`: `"."`, `".."`, `"./a"`, `"../a"` → `true`; `".\\a"`, `"C:/a"`, `"fmt"`, `""` → `false`; `IsBuiltinPackage("gofront/shared") -> true`, `IsBuiltinPackage("gofront/dom") -> false`; `IsDeclarationImport("gofront/dom") -> true`, `IsDeclarationImport("gofront/nope") -> true`, `IsDeclarationImport("gofront/shared") -> false`; `ResolveStdlibSource` on embedded stdlib (`"fmt"` → `("fmt", true)`, `"crypto/sha256"` → `("crypto/sha256", true)`, `"gofront/dom"` [no `.go` files] → `("", false)`, `"../fmt"` → `("", false)`) vs disk `rootOverride` returning `filepath.Join(root, "fmt")`; `ResolveLocalDir` resolves `.go`-only and `.templ`-only dirs and rejects empty/missing dirs; `LoadDeclarationPackage` rejects invalid names (`"../dom"`, `"DOM"`, `""`), returns identical pointer on second call with `Parsed() == 1` while STILL populating a fresh `StampSet`, re-parses (`Parsed() == 2`) after disk file rewrite and causes old `stamps.Current(r.Stdlib)` to return `false`; concurrent `LoadDeclarationPackage("dom", ...)` goroutines under `-race` return identical pointer.
  - Done when: `go test -race -v ./internal/resolver` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 4: npm typings resolution and `ResolveAll` (`internal/resolver/npm.go`)
  - Files: `internal/resolver/npm.go`, `internal/resolver/npm_test.go`
  - Spec:
    - Package `resolver` (layer 2; imports `encoding/json`, `fmt`, `os`, `path/filepath`, `strings`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/dts`, `github.com/seriva/gofront/internal/types/stdlib`).
    - JS anchors: `src/resolver.js` (`findNodeModules`, `resolveImport`, `resolveAll`).
    - Dependency table:
      | JS symbol | Existing Go symbol/signature |
      |---|---|
      | `EXCLUDED_STDLIB_PACKAGES.has(p)` | `stdlib.ExcludedStdlibPackage(pkg string) (string, bool)` (`internal/types/stdlib/excluded.go`, `02-frontend/03` Task 3) |
      | `parseDts(source)` | `dts.ParseDts(source string) (*dts.Result, error)` (`internal/dts/parse.go`, `02-frontend/09` Task 10) |
      | `ImportSpec` | `*ast.ImportSpec` (`internal/ast/decls.go`, `02-frontend/01`) |
      | `IsLocalPath`, `IsBuiltinPackage`, `IsDeclarationImport`, `r.ResolveStdlibSource` | `internal/resolver/resolver.go` (Task 3) |
    - Exact exported & unexported symbols in `internal/resolver/npm.go`:
      - `type ResolvedImport struct { Path string; Typed bool; DtsPath string; Result *dts.Result }`
      - `func findNodeModules(startDir string) (string, bool)`: `dir, err := filepath.Abs(startDir)`; loops checking `os.Stat(filepath.Join(dir, "node_modules")) == nil`, climbing `parent := filepath.Dir(dir)` until `parent == dir`.
      - `func resolveImport(importPath, fromFile string) (string, bool)`:
        1. `absFrom, err := filepath.Abs(fromFile); if err != nil { return "", false }`; `nodeModules, ok := findNodeModules(filepath.Dir(absFrom)); if !ok { return "", false }`; `pkgDir := filepath.Join(nodeModules, filepath.FromSlash(importPath))` (returning early before `filepath.Join` avoids accidentally probing relative `importPath` in CWD when `nodeModules == ""`).
        2. `package.json`: read `filepath.Join(pkgDir, "package.json")`, unmarshal `struct { Types string `json:"types"`; Typings string `json:"typings"` }` (silently ignore read/JSON error); pick `typesField := pkg.Types; if typesField == "" { typesField = pkg.Typings }`; if `typesField != ""`: compute `dtsPath := filepath.FromSlash(typesField); if !filepath.IsAbs(dtsPath) { dtsPath = filepath.Join(pkgDir, dtsPath) }` (normalize slashes BEFORE `filepath.IsAbs` so `C:/...` works on Windows!); if `_, err := os.Stat(dtsPath); err == nil` (do NOT filter `!fi.IsDir()`!) return `(dtsPath, true)`.
        3. `indexDts := filepath.Join(pkgDir, "index.d.ts")`; if `_, err := os.Stat(indexDts); err == nil` return `(indexDts, true)`.
        4. `atTypesName := importPath; if strings.HasPrefix(importPath, "@") { atTypesName = strings.ReplaceAll(importPath[1:], "/", "__") }`; `atTypesDts := filepath.Join(nodeModules, "@types", filepath.FromSlash(atTypesName), "index.d.ts")`; if `_, err := os.Stat(atTypesDts); err == nil` return `(atTypesDts, true)`.
        5. Return `("", false)`.
      - `func (r *Resolver) ResolveAll(specs []*ast.ImportSpec, fromFile string) (imports []ResolvedImport, warnings []string)`:
        - Initialize non-nil `imports = []ResolvedImport{}` and `warnings = []string{}` and `seen := make(map[string]bool)`.
        - For each non-nil `spec` in `specs`, apply exact JS skip order: (1) `strings.HasPrefix(p, "js:")`, (2) `IsLocalPath(p)`, (3) `_, ex := stdlib.ExcludedStdlibPackage(p); ex`, (4) `IsBuiltinPackage(p)`, (5) `IsDeclarationImport(p)`, (6) `_, isStd := r.ResolveStdlibSource(p); isStd`, (7) `seen[p]`.
        - Mark `seen[p] = true`; call `dtsPath, ok := resolveImport(p, fromFile)`:
          - If `!ok`: append `fmt.Sprintf("gofront: warning: cannot find types for '%s', treating as any", p)` to `warnings` and `ResolvedImport{Path: p, Typed: false}` to `imports`.
          - Else `data, err := os.ReadFile(dtsPath)`; if `err != nil`: append `fmt.Sprintf("gofront: warning: failed to parse '%s': %s", dtsPath, err.Error())` and `ResolvedImport{Path: p, Typed: false}`.
          - Else `res, err := dts.ParseDts(string(data))`; if `err != nil`: same `failed to parse` warning and untyped entry; else append `ResolvedImport{Path: p, Typed: true, DtsPath: dtsPath, Result: res}`.
    - Gotchas: `ResolveAll` MUST return non-nil empty slices `[]ResolvedImport{}` and `[]string{}` when nothing resolves; `resolveImport` MUST use `os.Stat` without `!fi.IsDir()` so a directory named `index.d.ts` reaches `os.ReadFile` and triggers the `failed to parse` warning (matching JS `existsSync` + `readFileSync`); `typesField` empty string `""` MUST fall back to `pkg.Typings`; `.\x` and `C:/x` are NOT skipped as local paths.
    - Non-goals: binding imports into `Checker` lands in Task 5.
  - Test: `internal/resolver/npm_test.go` — temp `node_modules` trees in `t.TempDir()` with `filepath.Join`-built `fromFile` (nested subdir walking up to parent `node_modules`): (1) `package.json` `"types"` found; (2) `package.json` `"types": ""` falling back to `"typings"`; (3) malformed `package.json` falling through to `index.d.ts`; (4) scoped `@scope/pkg` resolving `@types/scope__pkg/index.d.ts` and subpath `"pkg/sub"` via `filepath.FromSlash`; (5) missing package → `Typed: false` + exact warning `"gofront: warning: cannot find types for 'missing', treating as any"`; (6) directory named `index.d.ts` → `Typed: false` + warning starting with `"gofront: warning: failed to parse '"`; (7) skipped paths (`"js:./a.d.ts"`, `"./local"`, `"net/http"`, `"gofront/shared"`, `"gofront/dom"`, `"fmt"`) produce 0 entries & 0 warnings; (8) `".\\x"` & `"C:/x"` are NOT skipped as local (produce untyped + warning); (9) duplicate specifiers emit once in first-seen order.
  - Done when: `go test -race -v ./internal/resolver -run NPM` and `go vet . ./cmd/... ./internal/...` pass
- [ ] Task 5: Import binding — `BindUntypedImports` and `BindDeclarationImports` (`internal/resolver/bind.go`)
  - Files: `internal/resolver/bind.go`, `internal/resolver/bind_test.go`
  - Spec:
    - Package `resolver` (layer 2; imports `fmt`, `slices`, `strings`, `github.com/seriva/gofront/internal/ast`, `github.com/seriva/gofront/internal/dts`, `github.com/seriva/gofront/internal/jscompat`, `github.com/seriva/gofront/internal/parser`).
    - JS anchors: `src/resolver.js` (`untypedImportName`, `bindUntypedImports`, `declarationFiles`, `bindDeclarationImports`).
    - Dependency table:
      | JS helper | Existing Go symbol/signature |
      |---|---|
      | `importSpecs(programs)` | `parser.ImportSpecs(progs []*ast.Program) []parser.ProgramSpec` (`internal/parser/import_specs.go`, `02-frontend/06` Task 2) |
      | `Array.prototype.sort()` UTF-16 order | `slices.SortStableFunc(out, jscompat.CompareUTF16)` (`internal/jscompat/strings.go`, `01-prep/10` Task 7) |
      | `atImport`, `importNode`, `errImportTarget` | `Checker.AtFile`, `ImportNode`, `ErrImportTarget`, `RuleCtx`, `ImportedPkg` (`internal/resolver/{checker,import_errors}.go`, Task 2) |
      | `isDeclarationImport`, `resolveDeclarationFile`, `loadDeclarationPackage` | `IsDeclarationImport`, `r.declarationFile`, `r.LoadDeclarationPackage`, `declPathRE` (`internal/resolver/resolver.go`, Task 3) |
    - Exact exported & unexported functions in `internal/resolver/bind.go`:
      - `func untypedImportName(path, alias string) string`:
        ```go
        if alias == "_" || alias == "." {
            return ""
        }
        name := alias
        if name == "" {
            seg := path
            if i := strings.LastIndexByte(path, '/'); i >= 0 {
                seg = path[i+1:]
            }
            var b strings.Builder
            for _, r := range seg {
                if (r >= 'A' && r <= 'Z') || (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '_' || r == '$' {
                    b.WriteRune(r)
                } else {
                    b.WriteByte('_')
                }
            }
            name = b.String()
        }
        if name == "" {
            return ""
        }
        if name[0] >= '0' && name[0] <= '9' {
            return "_" + name
        }
        return name
        ```
      - `func BindUntypedImports(progs []*ast.Program, resolved []ResolvedImport, c Checker)`: if `c == nil` return; builds `untyped := make(map[string]bool)` for entries in `resolved` with `!r.Typed`; for each `ps` in `parser.ImportSpecs(progs)`: `name := untypedImportName(ps.Spec.Path, ps.Spec.Alias)`; if `name == "" || !untyped[ps.Spec.Path]` continue; calls `c.DefineUntypedImport(name, ps.Program, ImportNode(ps.Spec), ImportedPkg{Name: untypedImportName(ps.Spec.Path, ""), Path: ps.Spec.Path})`.
      - `func (r *Resolver) declarationFiles(name string, stamps *StampSet, out map[string]bool)`: looks up `_, key, _, ok := r.declarationFile(name)`; if `!ok || out[key]` return; `out[key] = true`; `pkg := r.LoadDeclarationPackage(name, stamps)`; if `pkg == nil` return; for each `req` in `pkg.Requires` recurse `r.declarationFiles(req, stamps, out)`.
      - `func (r *Resolver) BindDeclarationImports(progs []*ast.Program, c Checker, target string, stamps *StampSet) []string`:
        - If `c == nil` return `[]string{}`.
        - First (always, even with 0 declaration imports): `c.SetDeclarationLoader(func(name string) *dts.DeclarationPackage { return r.LoadDeclarationPackage(name, stamps) })`.
        - `files := make(map[string]bool)`
        - For each `ps` in `parser.ImportSpecs(progs)`:
          - `spec := ps.Spec`; if `!IsDeclarationImport(spec.Path)` continue.
          - `var name string; if m := declPathRE.FindStringSubmatch(spec.Path); m != nil { name = m[1] }`.
          - `c.AtFile(ps.Program, func() { ... })`:
            - `pkg := ""`; if `name != ""` `{ if _, _, _, ok := r.declarationFile(name); ok { pkg = name } }`.
            - Exact branch order:
              1. `pkg == ""` → `c.Err(fmt.Sprintf("unsupported package '%s'", spec.Path), ImportNode(spec), "")`
              2. `target != "js"` → `ErrImportTarget(c, ps.Program, spec, "web-js-only", RuleCtx{Path: spec.Path})`
              3. `spec.Alias == "."` → `c.Err(fmt.Sprintf("cannot dot-import '%s'", spec.Path), ImportNode(spec), "")`
              4. `spec.Alias != "_"` → `r.declarationFiles(pkg, stamps, files)`; `bound := spec.Alias; if bound == "" { bound = pkg }`; `c.BindDeclarationImport(pkg, bound, ps.Program)`; `c.TrackImport(bound, ps.Program, ImportNode(spec), ImportedPkg{Name: pkg, Path: spec.Path})`.
        - Collect keys of `files` into non-nil `out := make([]string, 0, len(files))`, sort via `slices.SortStableFunc(out, jscompat.CompareUTF16)`, return `out`.
    - Gotchas: `BindUntypedImports` MUST pass the unaliased default name (`untypedImportName(spec.Path, "")`) in `ImportedPkg.Name` even when `spec.Alias != ""`; `untypedImportName("pkg/", "")` MUST return `""` without panicking on empty segment; `BindDeclarationImports` MUST wire `SetDeclarationLoader` BEFORE the loop (so browser globals like `document` can load lazily even with no `import "gofront/..."`), MUST check `pkg == ""` before `target != "js"` (so `import "gofront/bogus"` on `wasm` reports `unsupported package`, NOT `web-js-only`), MUST check `target != "js"` before `spec.Alias != "_"` (so `import _ "gofront/dom"` on `wasm` still reports `web-js-only`, while on `js` it binds nothing and returns `[]string{}`), and MUST return a non-nil sorted `[]string`.
    - Non-goals: implementing `resolver.Checker` on `*checker.Checker` lands in `03-checker/02` (`internal/daemon/check_load.go`) and `04-lowering/02` (`internal/compiler`).
  - Test: `internal/resolver/bind_test.go` (reusing `fakeChecker` from `import_errors_test.go`, and importing `github.com/seriva/gofront` for `gofront.EmbeddedStdlibFS()`; note `fakeChecker.target` must match the `target` parameter passed to `BindDeclarationImports` since `ErrImportTarget` reads `c.Target()`):
    - `untypedImportName`: `"gl-matrix" -> "gl_matrix"`, `"@scope/foo$bar" -> "foo$bar"`, `"3d-lib" -> "_3d_lib"`, `"pkg/" -> ""`, `("a-b", "myAlias") -> "myAlias"`, `("a", "_") -> ""`, `("a", ".") -> ""`
    - `BindUntypedImports`: binds untyped paths with `ImportedPkg{Name: "gl_matrix", Path: "gl-matrix"}` when aliased as `gm`, skips typed paths (`Typed: true`), absent paths, `_`, `.`, and trailing-slash empty segment
    - `BindDeclarationImports`: `import "gofront/nope"` on `wasm` → `"unsupported package 'gofront/nope'"` (checked before `web-js-only`); `import _ "gofront/dom"` on `wasm` → `web-js-only` error + blocker, while on `js` → 0 errors, 0 bindings, non-nil empty `[]string{}`; `import . "gofront/dom"` on `js` → `"cannot dot-import 'gofront/dom'"`; `import gpu "gofront/webgpu"` on `js` → binds `"webgpu"` as `"gpu"`, `TrackImport` receives `ImportedPkg{Name: "webgpu", Path: "gofront/webgpu"}`, returns sorted `["gofront/dom/dom.d.ts", "gofront/fetch/fetch.d.ts", "gofront/webgpu/webgpu.d.ts"]` (following `webgpu → dom → {fetch, webgpu}` transitive references and terminating cleanly on the `webgpu ↔ dom ↔ fetch` cycle!), and records ALL THREE in `stamps`; synthetic cyclic `/// <reference>` between two temp `.d.ts` files via disk `rootOverride` also terminates cleanly; `SetDeclarationLoader` is wired even when `progs` has 0 imports and invoking it records into `stamps`.
  - Done when: `go test -race -count=5 ./internal/resolver/...`, `go vet . ./cmd/... ./internal/...`, `node scripts/check-go-layers.js`, and `npm run check` pass
