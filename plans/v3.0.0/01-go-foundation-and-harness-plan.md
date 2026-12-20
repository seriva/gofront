# Go Workspace, Embedded Stdlib, Daemon & Dual-Compiler Test Harness — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** First Go plan of v3.0.0; may run in parallel with the JS-only [00-js-side-tables-plan.md](00-js-side-tables-plan.md) (only shared file: `test/unit/helpers.js`); runs after v2.3.0 ([05-hardening-plan.md](../v2.3.0/05-hardening-plan.md), [06-hardening-2-plan.md](../v2.3.0/06-hardening-2-plan.md), [07-runtime-speed-size-plan.md](../v2.3.0/07-runtime-speed-size-plan.md)). Prerequisite for Plans 02–16 (`02-tokens-ast-types-and-lexer-plan.md` through `16-npm-packaging-cutover-and-cleanup-plan.md`). User decisions 2026-12-20: compiler + CLI core in Go, 6-platform `optionalDependencies` npm distribution, hybrid Node+Go test suite. Refined 2026-12-20 with verbatim Go interfaces, NDJSON wire schemas, and sync/async worker bridge contract so every task is ≤150 production LOC and directly executable.  
**Release note:** Introduces the Go compiler workspace, embedded standard library, and dual-compiler test harness used to migrate GoFront from Node.js to a native Go binary with zero behavior changes for users.  

---

## Goal

Before porting compiler stages, the repository needs a clean Go module layout, an embedded `stdlib/` loader, an architecture layer guard mirroring `.sentrux/rules.toml`, a fast persistent daemon protocol, and a Node bridge that supports **both synchronous and asynchronous calls** because `test/unit/helpers.js` exposes synchronous `compile()`, `compileWasm()`, `compileDts()`, `compileDir()`, and `withTempDir()` functions called across all 216 unit test files.

This plan builds that foundation with zero third-party Go dependencies (Go 1.26 standard library only), leaving the shipped Node.js compiler untouched and green throughout. Every Go signature, JSON wire shape, error kind, and Node export is pinned verbatim below so implementers do not need to invent or guess interfaces.

**Done means:**
- `go test -race . ./cmd/... ./internal/...`, `go vet . ./cmd/... ./internal/...`, and `CGO_ENABLED=0` cross-compiles for all 6 targets (`linux/darwin/windows × amd64/arm64`) pass locally and in `.github/workflows/ci.yml`.
- `node scripts/check-go-layers.js` enforces no upward and no cyclic imports across `.`, `cmd/`, and `internal/` (plus peer isolation across `internal/backend/{js,wasm,shared}` and "only `cmd/gofront` imports the root package") inside `npm run check`, and `sentrux check && sentrux gate` stay green with the new Go packages present.
- `test/unit/go-divergences.json` and `test/unit/go-divergences.js` exist and validate cleanly (empty `[]` at start, ready for Plans 04–13).
- `cmd/gofront --daemon` serves NDJSON RPC requests (`ping`, `version`, `stdlibRead`, `evictCaches`) over stdio, recovers handler panics into `InternalCompilerError`, and shuts down cleanly on EOF/SIGINT/SIGTERM.
- `node test/unit/run.js compiler/go-bridge.test.js` passes, verifying sync + async round-trips (<50 ms for 50 sequential `ping`s after one warm-up call), >1 MB payloads, crash recovery, cache eviction, atomic auto-build caching, and byte-identical reads between `EmbeddedStdlibFS()` and `stdlib/` on disk.
- `test/unit/helpers.js` supports `GOFRONT_COMPILER=js|go|both` with `js` as the default (never spawning Go in `js` mode), routing every helper compile call site and the re-exported `compileDir` through one mode-selected entry point, so `npm test`, `npm run test:e2e`, and `npm run check` stay green; `GOFRONT_PARITY_STAGE=check|lower|emit` lets `both` compare Go before its code generators exist.
- `internal/jscompat` reproduces JS insertion order, number text, `JSON.stringify` string text and UTF-16 string order, checked against Node-generated cases.
- `.vscode/settings.json` keeps gopls off the GoFront `.go` sources under `stdlib/`, `example/`, `test/`.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go module, embedded `stdlib/`, downward layer guard, persistent NDJSON daemon, sync+async Node worker bridge, `GOFRONT_COMPILER` harness switch, CI Go checks, pre-commit Go checks | `go.mod`, `stdlib_embed.go`, `cmd/gofront/main.go`, `internal/stdlibfs/`, `internal/daemon/`, `scripts/check-go-layers.js`, `test/unit/go-bridge-worker.js`, `test/unit/go-bridge.js`, `test/unit/worker.js`, `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`, `.github/workflows/ci.yml`, `lefthook.yml`, `package.json`, `internal/jscompat/`, `.vscode/settings.json` | |
| **In scope: target-specific** | Static cross-compile verification (`CGO_ENABLED=0`) for all 6 npm target tuples | `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, `windows/arm64` | |
| **Excluded: runtime / platform** | Third-party Go dependencies or CGo | Pure Go 1.26 stdlib only; Linux binaries stay static across glibc and musl/Alpine (only the test-time `go test -race` uses the host C toolchain: `CGO_ENABLED=1`, `gcc` at `/usr/bin/gcc` locally and on `ubuntu-latest`) | Matches GoFront's zero-dependency invariant and simplifies cross-compilation |
| **Excluded: deferred** | Porting lexer, parser, checker, lowerer, backends, CLI subcommands, and npm packaging | Handled in Plans 02–16 | Foundation must land and be verified first |
| **Excluded: deferred** | Test files that import `src/compiler.js` directly stay JS-only under every `GOFRONT_COMPILER` mode; the switch covers only compiles routed through `test/unit/helpers.js` | 42 `test/unit/**/*.test.js` files (`compileDir` ×18, `compileFiles` ×13, `compileWasm` ×4, plus cache internals: `clearParseCache`, `evictParseCache`, `freezePackageCache`, …) | User decision 2026-12-20: these are mostly white-box/cache tests of the JS compiler, replaced by Go `*_test.go` in later plans. "All tests under `both`" claims in Plans 05/09/13 therefore cover helper-routed tests only |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `ff333997` (2026-12-20).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Go workspace | Repository has no `go.mod`, `cmd/`, or `internal/` yet; `go version go1.26.0 linux/amd64` is installed at `/usr/local/go/bin/go`, `CGO_ENABLED=1`, `GOTOOLCHAIN=auto`. It is on `PATH` only via `~/.bashrc:124`, not in zsh, so `go` is `command not found` from a zsh shell | `ls go.mod cmd internal`; `/usr/local/go/bin/go version`; `go env CGO_ENABLED GOTOOLCHAIN`; `command -v go` in zsh |
| Go package pattern | With a root `go.mod`, `go list ./...` / `go vet ./...` fail on GoFront fixtures (`test/unit/fixtures/multifile/withimport/main.go:3:8: local import "./mathpkg" in non-local package`); `go list . ./cmd/... ./internal/...` lists exactly the 3 real packages and `go vet` on that pattern passes. Control: `test/fuzz/gocheck/` has its own `go.mod` (nested module `gofront/test/fuzz/gocheck`), so the root module does not swallow it | Probe 2026-12-20: scratch module copy of `stdlib/`, `example/`, `test/unit/fixtures/` + root `go.mod`, `stdlib_embed.go`, stub `cmd/gofront` + `internal/stdlibfs`; `go list -m` inside `test/fuzz/gocheck` on a checkout with root `go.mod` |
| Sync test-helper API | `compileWasm`, `compile`, `compileDts`, `compileFile`, and `withTempDir` in `test/unit/helpers.js` are **synchronous** functions called synchronously across 216 test files; a purely async daemon bridge would break every caller. `compileDir` is not a helper: `helpers.js:18-23,37-39` re-exports it raw from `src/compiler.js` | `grep` of `test/unit/helpers.js:49,134,152,174,183`; `find test/unit -name '*.test.js' \| wc -l` → 216 |
| Helper compile call sites (root: helpers bind `compileFiles`, `compileDir`, `compileWasm as compileWasmSource` straight from `src/compiler.js`) | 7 call sites reach the JS compiler directly: `compileSourceFile` (`:126`), `compileWasm` non-stdlib fast path (`:142`), `compileDts` (`:176`), `lazyHybridProjectSuite` (`:632`), `compileHybridProject` (`:657`), `runProgramInDir` (`:695`, behind `runProgram`/`assertOutput`/`assert*ProgramOutput`), `lazyOutputSuite` (`:812`), plus the `compileDir` re-export. Patching the four helpers the original Task 4.2 named would leave the execution suites JS-only | `grep -n -E 'compileFiles\(\|compileDir\(\|compileWasmSource\(' test/unit/helpers.js` |
| Direct `src/compiler.js` importers | 42 test files import `src/compiler.js` directly (`compileDir` ×18, `compileFiles` ×13, `CompileError` ×9, `clearParseCache` ×9, `compileSingleFile` ×5, `compileWasm` ×4, …) and bypass any helpers switch → Excluded row (user decision) | `grep -rl -E 'from "(\.\./)+src/compiler\.js"' test/unit \| grep '\.test\.js$' \| wc -l` → 42; perl tally of imported names |
| Error classes | `CompileError(errors)` (`src/compiler.js:140-146`) carries `errors[]`; `toCompileResult` (`helpers.js:111-118`) tests `instanceof CompileError`, so a reconstructed Go error must be that class. `InternalCompilerError(cause)` (`src/compiler.js:153-161`) itself prefixes `internal compiler error: ` and appends the issues URL, so a daemon message that already carries the prefix would print it twice | Read of `src/compiler.js:140-161`, `test/unit/helpers.js:111-118` |
| Worker thread exit (root: bridge resources outlive the test thread) | `test/unit/worker.js:26-28` calls `process.exit(0)` directly on `{ done: true }` without tearing down child processes. Siblings: `run.js:301-310` `worker.terminate()`s a timed-out/dead worker (daemon then sees stdin EOF); a file run directly (`node <file>`) finishes through the main-thread `beforeExit` hook (`helpers.js:932-945`), which never fires while a ref'd bridge `Worker` or daemon child holds the event loop | Read of `test/unit/worker.js:26-29`, `test/unit/run.js:200-215,285-320`, `test/unit/helpers.js:929-945` |
| CLI version contract | `src/index.js:45-47` prints `gofront <version>` to stdout and exits `0` for `--version` / `-v` | Read of `src/index.js:45-47` |
| Embedded `stdlib/` | 68 `.go` files + 5 `.d.ts` files (`stdlib/gofront/{canvas,dom,fetch,webgpu,websocket}/*.d.ts`), 73 files, 1.1 MB total, no nested `go.mod`; `//go:embed all:stdlib` in a root `package gofront` builds and a walk of `fs.Sub(…, "stdlib")` counts all 73 files | `find stdlib -type f`, `du -sh stdlib/`, `find stdlib -name go.mod`; scratch-module probe above (`go run ./cmd/gofront` → `73`) |
| Layer enforcement | `scripts/check-layers.js` and `.sentrux/rules.toml` (`sentrux 0.5.7`) guard JS `src/` and `stdlib/` only; nothing enforces Go package layer order yet. `check-layers.js` exports `globToRegExp` (`*` = one segment, `**` = any depth) and its CLI is guarded (`:391`), so it is importable. Sentrux layers allow same-layer imports (e.g. all `src/parser/*` in one layer) | Read of `scripts/check-layers.js:1-60,391` and `.sentrux/rules.toml` |
| Sentrux sees the new Go packages (root: sentrux suffix-resolves Go import paths) | `sentrux check`/`gate` scan every `git ls-files` file, Go included. With the planned shape (`internal/stdlibfs` importing the root package `github.com/seriva/gofront`, `cmd/gofront` → `internal/daemon` → `internal/stdlibfs`), sentrux resolves the root import by its last segment to `cmd/gofront/`: `sentrux check` → `✗ max_cycles: Found 1 circular dependencies` (`cmd/gofront/main.go`, `internal/daemon/server.go`, `internal/stdlibfs/stdlibfs.go`); `sentrux gate` → quality `0.58 → 0.51`, cycles `0 → 1`, `DEGRADED`; so `npm run check` (and the pre-commit hook) would fail from Task 1.2. Controls: only `cmd/gofront` imports the root package → check `0`, gate `0` (quality 5824 → 5832); nobody imports it → same; a `_test.go` in `internal/stdlibfs` importing the root package → still green (sentrux skips test files). Base: check/gate `0` | Probe 2026-12-20 on a `bs worktree` base checkout with stub Go files added via `git add -N`, running `sentrux check; sentrux gate` per variant |
| Later plans' same-layer imports | Plan 02 pins `internal/ast` → `internal/token` (`Pos() token.Pos`, both layer 8); Plan 07 pins `compiler → link` (both layer 2, not in the original allowlist); Plan 12 adds `internal/backend/wasm/stdlib` beside `internal/backend/wasm` (both layer 3). The original rule 2 ("same-layer edges fail except allowlisted pairs") rejects all three → same-layer edges are allowed instead (user decision 2026-12-20); cycles stay banned by rule 4 | Read of `plans/v3.0.0/02-…:89-96,209`, `07-…:51`, `12-…:12,70-77` |
| CI & hooks | On `ff333997`, `.github/workflows/ci.yml` sets up Node 25.x on `ubuntu-latest` with no Go toolchain (after v2.3.0 [05-hardening-plan.md](../v2.3.0/05-hardening-plan.md) lands: test/publish/pages jobs on Node 26.x, `actions/setup-go` + `GOFRONT_REQUIRE_GO=1` in the test job, a `node-floor` job on Node 22.13, WASM gated at `MIN_WASM_NODE_MAJOR = 25`; re-read `ci.yml` before Task 1.3), then runs `npm run check` and `npm test && npm run test:e2e`, so CI needs Go from the task that makes `npm run check` call `go list` (Task 1.3), not only from Phase 5. `lefthook.yml` runs Biome `format` and `npm run check` only (inherits commit-msg rule from `lefthook-bootstrap.yml`) | Read of `.github/workflows/ci.yml`, `lefthook.yml`, `lefthook-bootstrap.yml` |
| Pre-commit Go glob (root: lefthook's `*` matches `/`) | In lefthook 2.3.2, `glob: "*.go"` (and any list containing it) matches `stdlib/fmt/print.go`, `cmd/gofront/main.go`, and `root.go` alike. The repo tracks 582 GoFront `.go` files (`example/` 39, `stdlib/` 68, `test/` 475) and `gofmt -l stdlib example` lists 53 of them, so an unscoped gofmt hook would rewrite or reject GoFront sources. `glob: "*.go"` + `exclude: ["stdlib/**", "example/**", "test/**"]` matches only `cmd/…`, `internal/…`, and root `.go` files | Probe 2026-12-20: scratch git repo + `node_modules/.bin/lefthook run pre-commit --all-files` echoing `{all_files}` per glob variant; `git ls-files '*.go' \| cut -d/ -f1 \| sort \| uniq -c`; `gofmt -l stdlib example \| wc -l` → 53 |

---

## Approach

### 1. Architecture & Design Decisions (Pinned Contracts)

#### A. Go Module & `cmd/gofront/main.go`
`go.mod`:
```go
module github.com/seriva/gofront

go 1.26
```
Zero `require` directives.

`cmd/gofront/main.go`:
```go
package main

var version = "dev" // overridden via -ldflags "-X main.version=..."

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(args []string, stdin io.Reader, stdout, stderr io.Writer) int
```
Exact dispatch table in `run`:
- `len(args) == 0` or `args[0] == "--help"` or `args[0] == "-h"` → write usage text to `stdout`, return `0`.
- `args[0] == "--version"` or `args[0] == "-v"` → `fmt.Fprintf(stdout, "gofront %s\n", version)`, return `0`.
- `args[0] == "--daemon"` (optional `--stdlib-root <dir>` / `--stdlib-root=<dir>` after it) → build `stdlibfs.New(gofront.EmbeddedStdlibFS(), stdlibRoot)` (the only production import of the root package), create `s := daemon.NewServer()`, call `daemon.RegisterBaseline(s, daemon.Options{Version: version, Stdlib: loader})`, then run `s.Serve(ctx, stdin, stdout, stderr)` with `signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)`; return `0` on clean EOF/signal, `1` on I/O error.
- Anything else → `fmt.Fprintf(stderr, "flag provided but not defined: %s\n%s\n", args[0], usageLine)`, return `2`.

#### B. Embedded Stdlib (`stdlib_embed.go` & `internal/stdlibfs/stdlibfs.go`)
`stdlib_embed.go` (repo root, `package gofront`):
```go
package gofront

import (
	"embed"
	"io/fs"
)

//go:embed all:stdlib
var embeddedStdlib embed.FS

// EmbeddedStdlibFS returns an fs.FS rooted at the embedded stdlib/ directory
// (so callers pass "fmt/print.go", not "stdlib/fmt/print.go").
func EmbeddedStdlibFS() fs.FS {
	sub, err := fs.Sub(embeddedStdlib, "stdlib")
	if err != nil {
		panic("stdlib_embed: " + err.Error())
	}
	return sub
}
```
**Only `cmd/gofront` imports the root package** (production code; `_test.go` files may). Sentrux resolves the import path `github.com/seriva/gofront` by its last segment to `cmd/gofront/`, so any other importer creates a false cycle (`cmd/gofront → … → importer → cmd/gofront`) and fails `sentrux check`/`gate` (see Verified Gaps). `internal/stdlibfs` therefore receives the embedded FS as a parameter instead of importing it, and `scripts/check-go-layers.js` rule 6 enforces this.

`internal/stdlibfs/stdlibfs.go` (exact public API; imports only Go stdlib):
```go
package stdlibfs

type Loader struct {
	fsys fs.FS
	root string // "" when embedded; cleaned absolute path when disk override
}

// embedded is the fs.FS rooted at stdlib/ (cmd/gofront passes
// gofront.EmbeddedStdlibFS()); nil is allowed when a disk root is given.
func New(embedded fs.FS, rootOverride string) (*Loader, error)
func (l *Loader) Root() string
func (l *Loader) ReadFile(rel string) ([]byte, error)
func (l *Loader) ReadDir(rel string) ([]fs.DirEntry, error)
func (l *Loader) Stat(rel string) (fs.FileInfo, error)
func (l *Loader) Exists(rel string) bool
```
Rules:
- Priority: explicit `rootOverride` > `os.Getenv("GOFRONT_STDLIB_ROOT")` > `embedded`. Neither a disk root nor a non-nil `embedded` → `errors.New("stdlibfs: no stdlib root and no embedded stdlib")`.
- If disk override is selected: resolve via `filepath.Abs`, verify `os.Stat` exists and `IsDir()`, else return a descriptive error; wrap with `os.DirFS(abs)`.
- `cleanRel(rel string) (string, error)`: replace `\` with `/`, trim leading `./`, reject empty string, leading `/`, Windows drive prefix (e.g. `C:`), `".."`, or segments containing `".."` with `fmt.Errorf("stdlibfs: invalid path %q", rel)`. Call `cleanRel` in `ReadFile`, `ReadDir` (allow `""` or `"."` → `"."` for listing root), `Stat`, and `Exists`.

#### C. Go Architecture Layer Guard (`scripts/check-go-layers.js`)
Pure exported function so unit tests do not need to spawn `go list`:
```js
export const MODULE_PREFIX = "github.com/seriva/gofront";
export const LAYERS = [
	{ order: 0, patterns: ["cmd/gofront"] },
	{ order: 1, patterns: ["internal/cli", "internal/daemon"] },
	{ order: 2, patterns: ["internal/compiler", "internal/link", "internal/resolver", "internal/dts"] },
	{ order: 3, patterns: ["internal/backend/js", "internal/backend/js/*", "internal/backend/wasm", "internal/backend/wasm/*", "internal/backend/shared", "internal/backend/shared/*"] },
	{ order: 4, patterns: ["internal/lower"] },
	{ order: 5, patterns: ["internal/checker"] },
	{ order: 6, patterns: ["internal/parser"] },
	{ order: 7, patterns: ["internal/lexer"] },
	{ order: 8, patterns: ["", "internal/ast", "internal/types", "internal/types/stdlib", "internal/token", "internal/stdlibfs", "internal/diag", "internal/jscompat"] },
];
// packages: parsed JSON objects from `go list -json . ./cmd/... ./internal/...` (uses ImportPath and Imports)
// returns: string[] of human-readable violation messages (empty = pass)
export function findGoLayerViolations(packages)
```
Pattern matching reuses `globToRegExp` exported by `scripts/check-layers.js` (`*` = exactly one path segment, `**` = any depth), so `internal/backend/wasm/*` matches `internal/backend/wasm/stdlib` but not deeper packages; a deeper package fails rule 1 until a pattern is added.

Exact rules checked:
1. Every package whose `ImportPath` equals `MODULE_PREFIX` or starts with `MODULE_PREFIX + "/"` must match a `LAYERS` entry (strip `MODULE_PREFIX` and optional leading `/` to get `rel`; root package `stdlib_embed.go` has `rel === ""`).
2. Intra-module import `from -> to`: fail if `from.order > to.order` (upward import; lower order = higher in the stack, as in `.sentrux/rules.toml`, so `cmd/gofront` (0) may import every other layer). Same-layer edges are allowed (user decision 2026-12-20, mirroring Sentrux; e.g. `internal/ast` → `internal/token`, `internal/compiler` → `internal/link`, `internal/backend/wasm` → `internal/backend/wasm/stdlib`); rule 4 keeps them acyclic. No allowlist.
3. Peer isolation inside layer 3 (`backendPeer(rel)` returns `"js"`, `"wasm"`, or `"shared"`): `js` and `wasm` may import `shared`, NEVER each other; `shared` may import neither `js` nor `wasm`.
4. Cycle check: DFS over intra-module import graph; fail on any cycle regardless of layer order.
5. Root package: only `cmd/gofront` may import the root package (`rel === ""`); any other importer fails with a message naming the Sentrux suffix-resolution false cycle. Uses `Imports` only (`go list -json` keeps test imports in `TestImports`/`XTestImports`, which are not checked).
6. CLI entry (guarded by `import.meta.url === pathToFileURL(process.argv[1]).href`): runs `go list -json . ./cmd/... ./internal/...` with `env: { ...process.env, GOTOOLCHAIN: "local" }` (as `test/fuzz/checkfuzz.js` does), handles concatenated JSON objects from `go list -json`, prints violations to stderr, exits `1` on violations or `0` with `check-go-layers: N packages OK`. `go` missing (`ENOENT`) → stderr `check-go-layers: the Go toolchain (\`go\`) is not on PATH (install Go 1.26)` and exit `1`; never skip the check.

#### D. Persistent NDJSON Daemon Protocol (`internal/daemon`)
Transport: UTF-8 JSON, one compact single-line object terminated by `\n` on `stdin` → one compact single-line object terminated by `\n` on `stdout`. Read using `bufio.NewReaderSize(stdin, 64*1024)` + `ReadBytes('\n')` (never `bufio.Scanner`, which fails at 64 KB). Write each response under a `sync.Mutex` followed by `Flush()`.

`internal/daemon/protocol.go`:
```go
package daemon

const (
	ErrKindCompile       = "CompileError"
	ErrKindInternal      = "InternalCompilerError"
	ErrKindUsage         = "UsageError"
	ErrKindProtocol      = "ProtocolError"
	ErrKindMethodNotFound = "MethodNotFound"
)

type Request struct {
	ID     uint64          `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params,omitempty"`
}

type Response struct {
	ID     uint64    `json:"id"`
	Result any       `json:"result,omitempty"`
	Error  *RPCError `json:"error,omitempty"`
}

type Diagnostic struct {
	File    string `json:"file,omitempty"`
	Line    int    `json:"line,omitempty"`
	Col     int    `json:"col,omitempty"`
	Message string `json:"message"`
}

type RPCError struct {
	Kind        string       `json:"kind"`
	Message     string       `json:"message"`
	Diagnostics []Diagnostic `json:"diagnostics,omitempty"`
}

func (e *RPCError) Error() string { return e.Message }
```

`internal/daemon/server.go`:
```go
type HandlerFunc func(ctx context.Context, params json.RawMessage) (any, *RPCError)

type Server struct { ... }
func NewServer() *Server
func (s *Server) Register(method string, fn HandlerFunc)
func (s *Server) Serve(ctx context.Context, stdin io.Reader, stdout, stderr io.Writer) error
```
Rules:
- Empty/whitespace-only lines are ignored.
- Malformed JSON line → respond `{ "id": 0, "error": { "kind": "ProtocolError", "message": "..." } }` and keep reading.
- Unknown `method` → respond `{ "id": req.ID, "error": { "kind": "MethodNotFound", "message": "unknown method: ..." } }` and keep reading.
- Every handler call runs inside `defer recover()` → panic becomes `RPCError{Kind: ErrKindInternal, Message: fmt.Sprint(r)}` (no `internal compiler error: ` prefix: the Node side wraps it in `InternalCompilerError`, which adds the prefix and issues URL itself, `src/compiler.js:153-161`) and the loop continues.
- `io.EOF` with empty trailing buffer returns `nil` cleanly. If `stdin` ends mid-line without `\n`, process that final line and then return `nil`.
- `ReadBytes` cannot observe `ctx`: `Serve` reads lines in a goroutine and selects on `ctx.Done()`, returning `nil` on cancellation (SIGINT/SIGTERM via `signal.NotifyContext`) even while `stdin` stays open.
- Handlers run sequentially in read order; the write mutex keeps any future concurrent handler from interleaving frames.

`internal/daemon/handlers.go`:
```go
type Options struct {
	Version    string
	Stdlib     *stdlibfs.Loader
	EvictUnder func(dir string) // optional; nil = no-op until Plan 07 registers caches
}

func RegisterBaseline(s *Server, opts Options)
```
Exact baseline methods:
| Method | Params JSON | Result JSON | Errors |
|---|---|---|---|
| `"ping"` | `{}` (or omitted) | `{"pong": true}` | — |
| `"version"` | `{}` (or omitted) | `{"version": "<opts.Version>"}` | — |
| `"stdlibRead"` | `{"path": "fmt/print.go", "stdlibRoot": ""}` | `{"content": "<utf8>", "size": <int>}` | `UsageError` on invalid JSON or invalid/missing path; `stdlibRoot` non-empty constructs a temporary `stdlibfs.New(nil, stdlibRoot)` |
| `"evictCaches"` | `{"dir": "/tmp/..."}` | `{"evicted": true}` | `UsageError` if `dir` empty; calls `opts.EvictUnder(dir)` when non-nil |

#### E. Sync + Async Node Worker Bridge (`test/unit/go-bridge-worker.js` & `test/unit/go-bridge.js`)
Why a helper worker thread: `test/unit/helpers.js` callers are synchronous (`compile()`, `compileWasm()`, `compileDts()`, `compileDir()`). Blocking the main test worker with `Atomics.wait` while a sibling `go-bridge-worker.js` thread handles async child-process stdio keeps the daemon alive across calls with zero event-loop deadlock and zero API breakage.

`test/unit/go-bridge-worker.js` (messages from parent via `parentPort`):
- `{ type: "call", id, method, params, sab?, port? }`:
  - Lazily spawns `gofront --daemon` (using `binPath` passed in `workerData`).
  - Buffers `child.stdout` by `\n`, parses JSON response, routes by `id`.
  - If `sab` + `port` provided (sync call): `port.postMessage(resp); port.close(); Atomics.store(new Int32Array(sab), 0, 1); Atomics.notify(new Int32Array(sab), 0);`.
  - Otherwise (async call): `parentPort.postMessage({ type: "response", id, resp })`.
  - If child exits or errors unexpectedly: flush all pending sync + async callers with `{ error: { kind: "InternalCompilerError", message: "go daemon exited (...)" } }` and reset `child = null` so the next call respawns automatically.
- `{ type: "close" }`: closes `child.stdin`, waits briefly for exit (SIGTERM fallback), replies `{ type: "closed" }`, exits worker.
- Request ids start at `1` (the daemon uses `id: 0` only for `ProtocolError`). A response with `id: 0` cannot be routed, so it fails every pending caller with that `ProtocolError` instead of leaving them to time out.

Sync call mechanics (`callGoSync`): create a `MessageChannel` and a 4-byte `SharedArrayBuffer`, post `{ type: "call", id, method, params, sab, port: port2 }` with `port2` in the transfer list, `Atomics.wait(int32, 0, 0, timeoutMs)`, then read the reply with `receiveMessageOnPort(port1)` (the blocked thread's event loop never runs, so `port1.on("message")` would never fire).

Lifetime: the bridge `Worker` and the daemon child (plus its stdio pipes) are `unref()`'d whenever no async call is pending and `ref()`'d while one is, so a test file run directly (`node <file>`) still reaches the main-thread `beforeExit` hook (`test/unit/helpers.js:932-945`) and exits. When `run.js` `terminate()`s a test worker, the daemon sees `stdin` EOF and exits on its own.

`test/unit/go-bridge.js` (exact exports):
```js
export function resolveGoBinary({ forceRebuild = false } = {})
export function isGoBridgeActive()
export function callGoSync(method, params = {}, { timeoutMs = 30_000 } = {})
export function callGoAsync(method, params = {}, { timeoutMs = 30_000 } = {})
export function evictGoCachesUnder(dir)
export async function closeGoBridge()
```
`resolveGoBinary()` rules:
1. If `process.env.GOFRONT_GO_BIN` is set: verify file exists (throw clear error naming `GOFRONT_GO_BIN` if not) and return it.
2. Otherwise compute `cacheBin = join(ROOT, "node_modules/.cache/gofront", process.platform === "win32" ? "gofront-dev.exe" : "gofront-dev")`.
3. Compute `latestSrcMtime` across `go.mod`, `stdlib_embed.go`, `cmd/**/*.go`, `internal/**/*.go`, `stdlib/**/*`.
4. If `!forceRebuild && existsSync(cacheBin) && statSync(cacheBin).mtimeMs >= latestSrcMtime`, return `cacheBin`.
5. Otherwise run `go build -o <tmp> ./cmd/gofront` where `<tmp> = "${cacheBin}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp"` (ensure parent dir exists), then `renameSync(tmp, cacheBin)` (atomic across parallel worker threads; clean up `<tmp>` on failure). Run `go build` with `env: { ...process.env, GOTOOLCHAIN: "local" }` like the fuzz scripts. On `ENOENT` for `go`, throw `Error("the Go toolchain (\`go\`) is not on PATH: install Go 1.26 or set GOFRONT_GO_BIN")`.

`test/unit/worker.js` line 26: call `await closeGoBridge();` inside `if (msg.done)` before `process.exit(0)`.

#### F. Dual-Compiler Harness Switch (`test/unit/helpers.js`)
Exact new exports:
```js
export function getCompilerMode() // reads process.env.GOFRONT_COMPILER ?? "js"; valid: "js" | "go" | "both"
export function reconstructGoError(rpcErr) // CompileError | InternalCompilerError | Error
export function diffCompileResults(jsOut, goOut, label, { testFile, testName, stage, divergences } = {}) // returns null if equal (or allowlisted in go-divergences.json), else concise diff string
```
Single dispatch point (root fix for the 7 direct call sites in Verified Gaps): `helpers.js` stops binding `compileFiles`, `compileDir`, and `compileWasm as compileWasmSource` from `src/compiler.js` to its call sites. It imports them as `jsCompileFiles`, `jsCompileDir`, and `jsCompileWasm` and defines three module-local wrappers under the old names (`compileFiles`, `compileDir`, `compileWasmSource`) with identical signatures and return/throw contracts. Each wrapper reads `getCompilerMode()` per call (so tests can toggle `process.env.GOFRONT_COMPILER` in-process) and dispatches to JS, Go, or both. Every existing call site (`:126`, `:142`, `:176`, `:632`, `:657`, `:695`, `:812`) and the public `compileDir` re-export then route through the switch without being edited one by one, and `compileDts` reaches Go via `compileDir`.

Behavior:
- `"js"` (default): exact existing code path; `go-bridge.js` is never started.
- `"go"`: the wrappers call `callGoSync("compileFiles" | "compileDir" | "compileWasm", { files | dir | source, options })` and map an `RPCError` through `reconstructGoError` before throwing. Until Plans 02–13 register those handlers, the daemon returns `MethodNotFound`, which surfaces clearly via `reconstructGoError`.
- `"both"`: runs JS first, runs Go, compares verdict/diagnostics/output via `diffCompileResults` (consulting `findDivergence` from `test/unit/go-divergences.js` before failing, and calling `markDivergenceUsed` on a hit), throws an `Error` with the diff for any unregistered divergence, and returns (or rethrows) the JS result so downstream runtime tests still execute. `testFile` comes from `globalThis.__GOFRONT_TEST_FILE` (set by `test/unit/worker.js:34`), `testName` from the running test, `stage` from the entry point (`compileWasm` → `"wasm"`, else `"js"`) or from `GOFRONT_PARITY_STAGE` below.

**Parity stage (`GOFRONT_PARITY_STAGE=check|lower|emit`, default `emit`; only meaningful with `GOFRONT_COMPILER=both`).** Until Plan 09 registers `compileFiles`/`compileDir`, Go cannot answer a helper's full compile, so `both` alone would fail every test with `MethodNotFound`. The stage tells the wrappers how far down the pipeline to compare; the JS result is always returned:
- `"check"` (Plan 05 onward): the wrapper runs the JS compile with `{ keepSideTables: true }` (Plan 00), then calls Go `check` with the same inputs (`{ files | dir | source, options }`), and diffs the verdict, the diagnostics (file, line, UTF-16 col, message, in order), and each package's `Info` serialized by `test/unit/side-tables-json.js` (Plan 00 format). Divergence `stage` is `"checker"`.
- `"lower"` (Plan 07 onward): as `"check"`, plus Go `lower` returns each package's lowered AST (`MarshalParityJSON`) and `LowerResult` in the same format; both are diffed. Divergence `stage` is `"lower"`.
- `"emit"`: the full-output comparison above (Plans 09 and 13 onward).
- With `GOFRONT_COMPILER=go`, any stage other than `emit` throws `Error("GOFRONT_PARITY_STAGE=<s> needs GOFRONT_COMPILER=both")`. An invalid value throws `Error("invalid GOFRONT_PARITY_STAGE='<s>' (expected check, lower, or emit)")`.

`reconstructGoError(rpcErr)` mapping: `CompileError` → `new CompileError(diagnostics)` using the `src/compiler.js` class, so `toCompileResult`'s `instanceof` check (`helpers.js:111-118`) keeps working; `InternalCompilerError` → `new InternalCompilerError(new Error(rpcErr.message))` (the class adds the prefix and issues URL); any other kind → `new Error(\`${kind}: ${message}\`)`.
- `withTempDir` `cleanup()`: adds `if (isGoBridgeActive()) evictGoCachesUnder(dir);` right next to the existing JS evictions.

#### G. Intentional Divergence Allowlist (`test/unit/go-divergences.{js,json}`)
`test/unit/go-divergences.json` starts as `[]`. Each entry has shape:
```json
{
	"id": "const-float64-pow",
	"testFile": "types/constants.test.js",
	"testName": "exact untyped float conversion",
	"stage": "checker",
	"reason": "go/constant rational arithmetic matches go1.26.0",
	"goExpected": "..."
}
```
Valid `stage` values: `"checker" | "lower" | "js" | "wasm"`.

`test/unit/go-divergences.js` (exact exports):
```js
export const DEFAULT_DIVERGENCES_PATH = ...; // resolves to test/unit/go-divergences.json
export function loadDivergences(path = DEFAULT_DIVERGENCES_PATH) // parses JSON; throws if any entry misses required string fields, has invalid stage, or repeats an id
export function findDivergence(list, { testFile, testName, stage }) // returns matching entry or null
export function markDivergenceUsed(id)
export function unusedDivergences(list) // returns entries whose id was never marked used
```

### 2. Invariants & Safety Bounds

#### Source positions
`Pos` and `Diagnostic` columns count UTF-16 code units (matching JS `src/lexer/lexer.js:688`), not UTF-8 bytes or runes, so line:col diagnostics stay identical on non-ASCII inputs across Plans 02–15.

#### Deterministic output
Go randomizes map iteration order. Every Go package in Plans 01–15 treats Go maps as lookup-only; all emitted lists, diagnostics, reachability sets, mangled names, helper preambles, WASM indices/exports, and facade members iterate source-ordered or sorted slices (verified with `go test -count=5`).

#### JS semantics the Go port must reproduce (`internal/jscompat`, Task 1.5)
Byte-identical output depends on JS behaviour that Go does differently. Plans 02–15 use these helpers instead of the Go defaults, and a port that uses the Go default where the JS code relied on JS behaviour is a bug:
- **Insertion order:** `src/` has 370 `new Map` and 522 `new Set` (grep on `ff333997`), which iterate in insertion order. Where JS iterates a `Map`/`Set` (or `Object.keys`, 88 sites: integer-like keys first, then insertion order) and the order reaches output or diagnostics, Go uses `jscompat.OrderedMap[K, V]` / `jscompat.OrderedSet[K]`, not a sorted slice. Sorting is allowed only where the JS code sorts.
- **Number text:** `jscompat.FormatNumber(float64) string` implements ECMAScript `Number::toString` (shortest round-trip digits; exponent form from `1e21` and below `1e-6`; `-0` → `"0"`; `NaN`, `Infinity`), plus `ToFixed`, `ToPrecision`, `ToExponential` for the 7 call sites in `src/backend`/`src/lower`. Go's `strconv.FormatFloat` gives different text (e.g. `1e+21`, `1e-07`) and is never used for emitted JS/WAT numbers.
- **JSON text:** `jscompat.Stringify(string) string` matches `JSON.stringify` on a string (84 calls in `src/backend`/`src/lower`): it escapes only `"`, `\`, and control characters below U+0020, never `<`, `>`, `&`, U+2028/U+2029. Go's `encoding/json` escapes all of those by default (`SetEscapeHTML(false)` still escapes U+2028/U+2029), so it is never used for emitted code.
- **Sorting and string order:** JS `Array.prototype.sort` is stable and compares strings by UTF-16 code units. Go ports of the 37 `.sort(` sites use `slices.SortStableFunc` and `jscompat.CompareUTF16(a, b)` (differs from Go's byte order for code points above U+FFFF versus U+E000–U+FFFF).
- **Regexes:** Go's `regexp` (RE2) has no lookaround or backreferences. Known sites: `src/backend/wasm/boundary.js:3362` lookbehind (Plan 13) and `src/lexer/templ-lexer.js:88` `HTML_TAG_START` negative lookahead `(?![>=])` (Plan 02). Each plan re-greps its files with `grep -nE '\(\?[=!<]|\\[1-9]'` and replaces matches with explicit scans.

#### Port freeze
Once Plan 00 lands (after v2.3.0; Plan 01 itself does not touch `src/`), `src/` is frozen against new features and refactors until Plan 16 deletes it. Emergency bug fixes apply to both JS and Go, and any intentional Go-vs-JS difference (such as exact `go/constant` rational arithmetic or user-signed-off golden WAT) must be recorded in `test/unit/go-divergences.json` backed by real Go (`go1.26.0`).

#### Go package pattern
Always pass `. ./cmd/... ./internal/...` (never `./...`) to `go list`, `go vet`, and `go test` at the repo root so Go does not try to load GoFront source files under `example/`, `stdlib/`, or `test/unit/fixtures/`.

- `GOFRONT_COMPILER=js` adds zero child processes and zero overhead to existing tests.
- Daemon stdout carries **strictly** NDJSON response frames; all logs/diagnostics go to stderr.
- `scripts/check-go-layers.js` rejects any unknown package under `github.com/seriva/gofront`, so new packages cannot bypass layering.
- Only `cmd/gofront` imports the root package `github.com/seriva/gofront` in production code (`check-go-layers.js` rule 5); any other importer makes Sentrux report a false cycle and fails `npm run check`.
- Pre-commit Go hooks and `gofmt` touch only `cmd/`, `internal/`, and root `.go` files: the 582 tracked GoFront `.go` files under `example/`, `stdlib/`, and `test/` are not Go and must never be formatted or vetted as Go.
- `stdlib/` virtual paths use POSIX `/` everywhere; disk paths use native `path`/`filepath` (Windows-safe from day one).
- Parallel `test/unit/run.js` workers never corrupt `gofront-dev` thanks to temp-file + atomic `renameSync`.

### 3. Edge Cases & Error Handling
- Payload >1 MB (large compiled JS/WASM base64) → handled cleanly by `bufio.Reader.ReadBytes('\n')` in Go and chunk accumulation in `go-bridge-worker.js`.
- Sync call timeout (`Atomics.wait` returns `"timed-out"`) → throws `Error("go daemon RPC '<method>' timed out after <ms>ms")` and terminates/resets the hung daemon worker so subsequent tests recover.
- Daemon crash mid-request → pending sync & async callers immediately fail with `InternalCompilerError` (never hang until timeout!), and the next call spawns a fresh daemon.
- Trailing request line without `\n` before EOF → still parsed and replied to before daemon exits `0`.
- SIGINT/SIGTERM while `stdin` is open and idle → `ctx` cancels, `Serve` returns `nil`, daemon exits `0`.
- A unit test file run directly (`node test/unit/compiler/go-bridge.test.js`) → the unref'd bridge lets the process reach `beforeExit`, print its summary, and exit.
- `go` not on `PATH` (e.g. a zsh shell where only `~/.bashrc` adds `/usr/local/go/bin`) → `check-go-layers.js` and `resolveGoBinary` fail with the pinned "not on PATH" message instead of a raw `spawn go ENOENT`.
- `GOFRONT_COMPILER=invalid` → throws `Error("invalid GOFRONT_COMPILER='invalid' (expected js, go, or both)")`.
- `stdlib_embed.go` with nested directories (`stdlib/crypto/sha256/`, `stdlib/gofront/webgpu/`) → `//go:embed all:stdlib` embeds every file; verified by walking disk `stdlib/`.

---

## Implementation Tasks

### Phase 1: Go module, `cmd/gofront` entry point, embedded `stdlib/` & Go layer guard
- [ ] Task 1.1: Create `go.mod` and `cmd/gofront/main.go`
  - Files: `go.mod`, `cmd/gofront/main.go`
  - Test: `cmd/gofront/main_test.go` calling `run(...)` in-process (`--version`, `-v`, `--help`, `-h`, empty args, unknown flag exit `2`) plus one `-ldflags` check that runs `go build -ldflags "-X main.version=1.2.3-test" -o <t.TempDir()>/gofront ./cmd/gofront` and asserts `--version` prints `gofront 1.2.3-test`
  - Done when: `go test -v ./cmd/gofront` passes and `go build ./cmd/gofront` succeeds
- [ ] Task 1.2: Create `stdlib_embed.go` and `internal/stdlibfs/stdlibfs.go`
  - Files: `stdlib_embed.go`, `internal/stdlibfs/stdlibfs.go`
  - Test: `internal/stdlibfs/stdlibfs_test.go` (imports the root package, which test files may: walks every file under `stdlib/` on disk and asserts byte-identical contents via `New(gofront.EmbeddedStdlibFS(), "")`; tests `rootOverride`, `GOFRONT_STDLIB_ROOT`, `New(nil, "")` error, invalid/traversal path rejections incl. `\` and `C:`)
  - Done when: `go test -v ./internal/stdlibfs` passes for all 68 `.go` and 5 `.d.ts` files, and `internal/stdlibfs/stdlibfs.go` imports no `github.com/seriva/gofront` package (`sentrux check && sentrux gate` pass)
- [ ] Task 1.3: Add `scripts/check-go-layers.js`, wire it into `npm run check`, and install Go in CI
  - Files: `scripts/check-go-layers.js`, `package.json`, `.github/workflows/ci.yml` (Go before the `Check` step: from this commit `npm run check` runs `go list`, and Phase 3 makes `npm test` build the Go binary. v2.3.0 [05-hardening-plan.md](../v2.3.0/05-hardening-plan.md) already adds `actions/setup-go` with `go-version-file: test/fuzz/gocheck/go.mod` and `GOFRONT_REQUIRE_GO=1` to the test job (Node 26.x) — switch that step to `go-version-file: go.mod` and add the same step to the `node-floor` job (Node 22.13) if it runs `npm run check`; add a new step only if the hardening step is absent)
  - Test: `test/unit/compiler/go-bridge.test.js` (initial section testing `findGoLayerViolations`: valid graph, upward import, same-layer edge (`internal/ast` → `internal/token`, `internal/compiler` → `internal/link`) passes, cycle (including a same-layer cycle), `backend/js` ↔ `backend/wasm` crossing, `backend/shared` importing `js`, `internal/stdlibfs` importing the root package fails while `cmd/gofront` importing it passes, unknown package, `internal/backend/wasm/a/b` (two levels) unknown; CLI spawned with `PATH` stripped exits `1` with the "not on PATH" message)
  - Done when: `node scripts/check-go-layers.js` prints `check-go-layers: N packages OK`, `node test/unit/run.js compiler/go-bridge.test.js` passes, and `npm run check` invokes it and passes
- [ ] Task 1.4: Create `test/unit/go-divergences.json` and `test/unit/go-divergences.js`
  - Files: `test/unit/go-divergences.json`, `test/unit/go-divergences.js`
  - Test: `test/unit/compiler/go-bridge.test.js` (empty `[]` default loads cleanly, valid entries match by `{ testFile, testName, stage }`, missing required field / invalid `stage` / duplicate `id` throws, `markDivergenceUsed` / `unusedDivergences` tracks hits)
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 1.5: Create `internal/jscompat` (see *JS semantics the Go port must reproduce*)
  - Files: `internal/jscompat/ordered.go` (`OrderedMap`, `OrderedSet`, plus `ObjectKeysOrder` for `Object.keys`-shaped iteration), `internal/jscompat/number.go` (`FormatNumber`, `ToFixed`, `ToPrecision`, `ToExponential`), `internal/jscompat/strings.go` (`Stringify`, `CompareUTF16`)
  - Test: `internal/jscompat/*_test.go` with tables generated from Node and checked in as `internal/jscompat/testdata/node-cases.json` (regenerated by `node internal/jscompat/testdata/gen.mjs`): numbers `0`, `-0`, `1e21`, `1e-7`, `0.000001`, `5e-324`, `1.7976931348623157e308`, `0.1+0.2`, `NaN`, `±Infinity`, integers up to `2**53`; strings with `"`, `\`, `\n`, U+0000–U+001F, `<`, `&`, U+2028, U+2029, astral runes; `CompareUTF16` on U+E000 vs U+10000; `ObjectKeysOrder` with `"2"`, `"10"`, `"a"`, `"1"` inserted in that order → `1, 2, 10, a`
  - Done when: `go test -race ./internal/jscompat` passes and every case equals the Node-generated value

### Phase 2: NDJSON daemon protocol, server & baseline RPC handlers
- [ ] Task 2.1: Implement `internal/daemon/protocol.go` and `internal/daemon/server.go`
  - Files: `internal/daemon/protocol.go`, `internal/daemon/server.go`
  - Test: `internal/daemon/server_test.go` (>1 MB request/response line, malformed JSON line keeps loop alive, unknown method returns `MethodNotFound`, handler panic becomes `InternalCompilerError` with message `fmt.Sprint(r)` (no prefix) and loop continues, trailing line without `\n`, EOF returns `nil`, cancelling `ctx` while `stdin` is an open idle `io.Pipe` returns `nil`)
  - Done when: `go test -race -v ./internal/daemon` passes
- [ ] Task 2.2: Implement `internal/daemon/handlers.go` baseline RPCs
  - Files: `internal/daemon/handlers.go`
  - Test: `internal/daemon/handlers_test.go` (`ping`, `version`, `stdlibRead` embedded + `stdlibRoot` override + bad path `UsageError`, `evictCaches` calls callback + empty `dir` `UsageError`)
  - Done when: `go test -race -v ./internal/daemon` passes
- [ ] Task 2.3: Wire `--daemon` (and `--stdlib-root`) into `cmd/gofront/main.go`
  - Files: `cmd/gofront/main.go`
  - Test: `cmd/gofront/main_test.go` (pipes NDJSON `ping`/`version`/`stdlibRead` through `run([]string{"--daemon"}, ...)` and `run([]string{"--daemon", "--stdlib-root=<tmp>"}, ...)` and checks stdout has only valid NDJSON lines, `stdlibRead` serves the override root, and exit code `0`)
  - Done when: `go test -race -v ./cmd/gofront ./internal/daemon` passes and `npm run check` passes (first commit with the full `cmd/gofront → internal/daemon → internal/stdlibfs` chain plus `cmd/gofront → root`; `node scripts/check-go-layers.js`, `sentrux check`, and `sentrux gate` all green)

### Phase 3: Persistent sync/async Node worker bridge
- [ ] Task 3.1: Create `test/unit/go-bridge-worker.js` (happy path: lazy spawn, line framing, id routing, sync + async replies, `close`)
  - Files: `test/unit/go-bridge-worker.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: `test/unit/compiler/go-bridge.test.js` section that builds the daemon with `go build -o <withTempDir dir>/gofront ./cmd/gofront` and drives the worker directly via `new Worker(go-bridge-worker.js, { workerData: { binPath } })`: async `ping` routed by id, sync `ping` via `SharedArrayBuffer` + `Atomics.wait` + `MessageChannel` + `receiveMessageOnPort`, two interleaved async calls resolve to their own ids, `close` → `{ type: "closed" }` and the child has exited
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes with zero orphan `gofront` child processes
- [ ] Task 3.2: Create `test/unit/go-bridge.js` and hook `test/unit/worker.js` teardown
  - Files: `test/unit/go-bridge.js`, `test/unit/worker.js`
  - Test: `resolveGoBinary` (`GOFRONT_GO_BIN` override, missing binary error, atomic temp-rename auto-build in `node_modules/.cache/gofront/gofront-dev`, cache hit when newer than sources, "not on PATH" error with `PATH` stripped), `callGoSync`/`callGoAsync` `ping`/`version`, `stdlibRead` byte-for-byte parity for `stdlib/fmt/print.go` and `stdlib/gofront/dom/dom.d.ts`, `evictGoCachesUnder` → `evictCaches` OK, `isGoBridgeActive`, `closeGoBridge`, 50 sequential sync `ping`s in <50 ms after one warm-up call, and `node test/unit/compiler/go-bridge.test.js` run directly as a child process exits on its own with its summary (unref'd bridge)
  - Done when: `test/unit/worker.js` calls `await closeGoBridge()` before `process.exit(0)`, bridge exports match the pinned API, and `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 3.3: Bridge failure handling: crash flush + respawn, sync timeout reset, `id: 0` protocol errors, >1 MB frames
  - Files: `test/unit/go-bridge-worker.js`, `test/unit/go-bridge.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: daemon killed with pending sync and async calls → both fail at once with `InternalCompilerError` → next call respawns; sync call against a hung daemon (a `GOFRONT_GO_BIN` stub script written into a `withTempDir` dir that never replies) throws the pinned timeout error and the next call recovers; `id: 0` `ProtocolError` fails pending callers; >1 MB `stdlibRead`-style round-trip reassembled across stdout chunks; unknown-method `RPCError`; zero leftover child processes
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%

### Phase 4: Dual-compiler switch & differential helper in `test/unit/helpers.js`
- [ ] Task 4.1: Add `getCompilerMode`, `reconstructGoError`, and `diffCompileResults` to `test/unit/helpers.js`
  - Files: `test/unit/helpers.js`
  - Test: `test/unit/compiler/go-bridge.test.js` (default `"js"`, valid `"go"`/`"both"`, invalid value throws; `reconstructGoError` yields an `instanceof CompileError` with `errors` = diagnostics, an `InternalCompilerError` whose message has the prefix exactly once, and `Error("<kind>: …")` otherwise; table-driven `diffCompileResults`: matching OK, matching `CompileError`, verdict mismatch (`ok` vs `CompileError`), message mismatch, JS/WASM byte mismatch, and an allowlisted `test/unit/go-divergences.js` entry returning `null`)
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 4.2: Route every helper compile through one mode-selected entry point (`go` mode) and add `withTempDir` eviction
  - Files: `test/unit/helpers.js`
  - Test: default `GOFRONT_COMPILER=js` leaves `isGoBridgeActive() === false` after `compile`, both `compileWasm` paths (non-stdlib fast path and Go-source-stdlib path), `compileDts`, the re-exported `compileDir`, and `runProgram`; `GOFRONT_COMPILER=go` makes each of those raise `MethodNotFound` through `reconstructGoError` (no direct `src/compiler.js` call reached) until Plans 02–13 register compile handlers; `withTempDir` triggers `evictGoCachesUnder` when the bridge is active
  - Done when: `GOFRONT_COMPILER=js npm test` passes with zero regressions and `node test/unit/run.js compiler/go-bridge.test.js` passes
- [ ] Task 4.3: `both` mode: run JS then Go, diff, consult divergences, return the JS result
  - Files: `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: with `GOFRONT_GO_BIN` pointed at a stub daemon script written into a `withTempDir` dir (answers `compileFiles`/`compileDir`/`compileWasm` with canned results): identical result → JS result returned; differing output with no divergence entry → throws an `Error` carrying the diff; differing output matched by a divergence entry (by `testFile` from `globalThis.__GOFRONT_TEST_FILE`, `testName`, `stage`) → JS result returned and `unusedDivergences` no longer lists it; JS `CompileError` vs Go `CompileError` with equal diagnostics → JS error rethrown
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%
- [ ] Task 4.4: `GOFRONT_PARITY_STAGE=check|lower|emit` in the `both` wrappers
  - Files: `test/unit/helpers.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: with the stub daemon from Task 4.3 answering `check`/`lower`: `check` stage calls only Go `check` (never `compileFiles`) and diffs verdict, ordered diagnostics and `Info` JSON; `lower` stage additionally diffs lowered AST + `LowerResult` JSON; matched divergence entries with stage `"checker"`/`"lower"` are honoured; `GOFRONT_COMPILER=go` with `check` throws the pinned message; invalid stage throws. Until Plan 00 lands, `keepSideTables` is absent: the `check` stage then diffs verdict and diagnostics only and the test asserts that fallback
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%

### Phase 5: CI Go checks, 6-target cross-compile check & pre-commit hook
- [ ] Task 5.1: Add `gofmt`, `go vet`, `go test -race`, and 6-target `CGO_ENABLED=0` cross-compile check to `.github/workflows/ci.yml` (Go 1.26 itself is installed by Task 1.3)
  - Files: `.github/workflows/ci.yml`
  - Test: run locally: `gofmt -l cmd internal stdlib_embed.go` (empty), `go vet . ./cmd/... ./internal/...`, `go test -race . ./cmd/... ./internal/...`, and `CGO_ENABLED=0 GOOS=<os> GOARCH=<arch> go build -o /dev/null ./cmd/gofront` for all 6 tuples (`linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64`, `windows/amd64`, `windows/arm64`)
  - Done when: all 6 static cross-compiles exit `0` and `.github/workflows/ci.yml` contains the steps
- [ ] Task 5.2: Add `gofmt` and `go vet` pre-commit checks in `lefthook.yml`
  - Files: `lefthook.yml`
  - Test: run `lefthook run pre-commit` with only a `stdlib/fmt/print.go` (GoFront) change staged → the Go commands are skipped; with a `cmd/gofront/main.go` change staged → `gofmt -w {staged_files}` (`stage_fixed: true`) and `go vet . ./cmd/... ./internal/...` run. Scoping uses `glob: "*.go"` + `exclude: ["stdlib/**", "example/**", "test/**"]`: lefthook 2.3.2's `*` matches `/`, so a bare `*.go` (or a glob list containing it) also selects GoFront sources (see Verified Gaps)
  - Done when: `lefthook.yml` formats/vets only staged `cmd/`, `internal/`, and root `.go` files and `npm run check` passes
- [ ] Task 5.3: Keep gopls off GoFront sources
  - Files: `.vscode/settings.json` (new; `"gopls": { "build.directoryFilters": ["-stdlib", "-example", "-test", "-node_modules", "-npm", "-dist"] }`), `docs/architecture.md` (one line for other editors: the same `directoryFilters` in the editor's gopls config)
  - Test: open `stdlib/fmt/print.go` and `internal/stdlibfs/stdlibfs.go` in VS Code with gopls: the first shows no Go diagnostics, the second is analysed; `gopls check internal/stdlibfs/stdlibfs.go` exits `0`
  - Done when: the root module's 582 GoFront `.go` files under `stdlib/`, `example/`, `test/` produce no gopls diagnostics (they are inside the root module because `//go:embed` cannot reach outside it)
