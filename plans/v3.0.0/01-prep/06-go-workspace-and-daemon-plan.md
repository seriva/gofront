# Go Workspace, Embedded Stdlib, Daemon & Node Bridge — Design Plan

**Version:** v3.0.0  
**Status:** Draft  
**Related:** First Go plan of v3.0.0; followed by [07-dual-compiler-harness-and-ci-plan.md](07-dual-compiler-harness-and-ci-plan.md). Runs after v2.3.0 (`383e69e2`) and [01-side-tables-scaffolding-plan.md](01-side-tables-scaffolding-plan.md) (completed on `main` at `754583fb`; no shared files). Prerequisite for [07-dual-compiler-harness-and-ci-plan.md](07-dual-compiler-harness-and-ci-plan.md) and Stages `02-frontend`–`08-release`. User decisions 2026-12-20: compiler + CLI core in Go, 6-platform `optionalDependencies` npm distribution, hybrid Node+Go test suite. Refined 2026-12-20 (re-audited 2026-12-27 on `971e3f21`) with verbatim Go interfaces, NDJSON wire schemas, and sync/async worker bridge contract so every task is ≤150 Go prod LOC / ≤100 JS LOC and directly executable. **Model tier:** Frontier.  
**Release note:** None — internal Go workspace, embedded stdlib, persistent daemon, and Node worker bridge with no user-visible change until the Go compiler ships in v3.0.0.  

---

## Goal

Before porting compiler stages, the repository needs a clean Go module layout, an embedded `stdlib/` loader, an architecture layer guard mirroring `.sentrux/rules.toml`, `internal/jscompat` helpers for JS-identical formatting/ordering, a fast persistent daemon protocol, and a Node bridge that supports **both synchronous and asynchronous calls** because `test/unit/helpers.js` exposes synchronous `compile()`, `compileWasm()`, `compileDts()`, `compileDir()`, and `withTempDir()` functions called across all 222 unit test files.

This plan builds that Go workspace, daemon, and worker bridge with zero third-party Go dependencies (Go 1.26 standard library only), leaving the shipped Node.js compiler untouched and green throughout. Wiring the `GOFRONT_COMPILER` harness switch in `test/unit/helpers.js`, CI cross-compile checks, pre-commit Go hooks, and gopls settings follows immediately in [07-dual-compiler-harness-and-ci-plan.md](07-dual-compiler-harness-and-ci-plan.md).

**Done means:**
- `go test -race . ./cmd/... ./internal/...` and `go vet . ./cmd/... ./internal/...` pass locally.
- `node scripts/check-go-layers.js` enforces no upward and no cyclic imports across `.`, `cmd/`, and `internal/` (plus peer isolation across `internal/backend/{js,wasm,shared}` and "only `cmd/gofront` imports the root package") inside `npm run check`, and `sentrux check && sentrux gate` stay green with the new Go packages present.
- `test/unit/go-divergences.json` and `test/unit/go-divergences.js` exist and validate cleanly (empty `[]` at start, ready for Stages `02-frontend/04`–`08-release/01`).
- `internal/jscompat` reproduces JS insertion order, number text, `JSON.stringify` string text and UTF-16 string order, checked against Node-generated cases.
- `cmd/gofront --daemon` serves NDJSON RPC requests (`ping`, `version`, `stdlibRead`, `evictCaches`) over stdio, recovers handler panics into `InternalCompilerError`, and shuts down cleanly on EOF/SIGINT/SIGTERM.
- `node test/unit/run.js compiler/go-bridge.test.js` passes, verifying sync + async round-trips (<50 ms for 50 sequential `ping`s after one warm-up call), >1 MB payloads, crash recovery, cache eviction, atomic auto-build caching, and byte-identical reads between `EmbeddedStdlibFS()` and `stdlib/` on disk.

---

## Scope Rule & Boundary Matrix

| Category | Rule | Examples / Members | Reason (Excluded rows) |
|---|---|---|---|
| **In scope: core** | Go module, embedded `stdlib/`, downward layer guard, divergence allowlist, `internal/jscompat`, persistent NDJSON daemon, sync+async Node worker bridge, worker & runner teardown hooks, CI Go setup for `npm run check`, `plan-paths.test.js` exemption cleanup | `go.mod`, `stdlib_embed.go`, `cmd/gofront/main.go`, `internal/stdlibfs/`, `internal/jscompat/`, `internal/daemon/`, `scripts/check-go-layers.js`, `test/unit/go-divergences.{js,json}`, `test/unit/go-bridge-worker.js`, `test/unit/go-bridge.js`, `test/unit/worker.js`, `test/unit/run.js`, `test/unit/compiler/{go-bridge,plan-paths}.test.js`, `.github/workflows/ci.yml`, `package.json` | |
| **Excluded: runtime / platform** | Third-party Go dependencies or CGo | Pure Go 1.26 stdlib only; Linux binaries stay static across glibc and musl/Alpine (only the test-time `go test -race` uses the host C toolchain: `CGO_ENABLED=1`, `gcc` at `/usr/bin/gcc` locally and on `ubuntu-latest`) | Matches GoFront's zero-dependency invariant and simplifies cross-compilation |
| **Excluded: deferred** | Dual-compiler `GOFRONT_COMPILER` switch in `test/unit/helpers.js`, CI 6-target cross-compile check, `lefthook.yml` Go hooks, `.vscode/settings.json` gopls filters | [07-dual-compiler-harness-and-ci-plan.md](07-dual-compiler-harness-and-ci-plan.md) | Split so each plan stays ≤15 tasks with one reviewable PR |
| **Excluded: deferred** | Porting lexer, parser, checker, lowerer, backends, CLI subcommands, and npm packaging | Handled in Stages `02-frontend`–`08-release` | Foundation must land and be verified first |

---

## Verified Gaps & Baseline Audit

Baseline commit: `main` `971e3f21` (post-`01-prep/01`, 2026-12-27; original probes 2026-12-20 on `ff333997`, re-audited 2026-12-26 on `383e69e2` and 2026-12-27 on `754583fb`/`971e3f21`).

| Area | Finding | Evidence & Probe Reference |
|---|---|---|
| Go workspace | Repository has no `go.mod`, `cmd/`, or `internal/` yet; `go version go1.26.0 linux/amd64` is installed at `/usr/local/go/bin/go`, `CGO_ENABLED=1`, `GOTOOLCHAIN=auto`. It is on `PATH` only via `~/.bashrc:124` (after the interactive-shell guard at `~/.bashrc:6-9`), not in zsh or non-interactive bash shells, so `go` is `command not found` in those environments | `ls go.mod cmd internal`; `/usr/local/go/bin/go version`; `go env CGO_ENABLED GOTOOLCHAIN`; `command -v go` in zsh and non-interactive bash |
| Go package pattern | With a root `go.mod`, `go list ./...` / `go vet ./...` fail on GoFront fixtures (`test/unit/fixtures/multifile/withimport/main.go:3:8: local import "./mathpkg" in non-local package`); `go list . ./cmd/... ./internal/...` lists exactly the 3 real packages and `go vet` on that pattern passes. Control: `test/fuzz/gocheck/` has its own `go.mod` (nested module `gofront/test/fuzz/gocheck`), so the root module does not swallow it | Probe 2026-12-20: scratch module copy of `stdlib/`, `example/`, `test/unit/fixtures/` + root `go.mod`, `stdlib_embed.go`, stub `cmd/gofront` + `internal/stdlibfs`; `go list -m` inside `test/fuzz/gocheck` on a checkout with root `go.mod` |
| Sync test-helper API | `compileWasm`, `compile`, `compileDts`, `compileFile`, and `withTempDir` in `test/unit/helpers.js` are **synchronous** functions called synchronously across 222 test files; a purely async daemon bridge would break every caller. Node allows `Atomics.wait` on both main and worker threads | `grep` of `test/unit/helpers.js:303,388,406,428,437`; `find test/unit -name '*.test.js' \| wc -l` → 222; Node `Atomics.wait` main-thread probe |
| Worker & runner exit (root: bridge resources outlive the test thread) | `test/unit/worker.js:33-35` calls `process.exit(0)` directly on `{ done: true }` without tearing down child processes. Siblings: (1) `test/unit/run.js:322-329` posts `{ done: true }` and calls `finish()` → `process.exit(...)` (`:158`) immediately without awaiting worker exit, so `worker.js`'s `await closeGoBridge()` never runs (confirmed by Node 25.2.0 probe); (2) `TEST_PARALLEL=0` (`test/unit/run.js:194-212`) runs test files in the main thread and calls `finish()` directly without `closeGoBridge()`; (3) `run.js:311-315` `worker.terminate()`s a timed-out/dead worker (Node 25.2.0 probes confirmed `outer.terminate()` delivers stdin EOF to a responsive daemon inside a nested worker, while a hung daemon stays alive, so sync timeout must also `SIGKILL` the child PID via a shared `pidSab`); (4) a file run directly (`node <file>`) finishes through the main-thread `beforeExit` hook (`helpers.js:1186-1202`), which never fires while a ref'd bridge `Worker` or daemon child holds the event loop | Read of `test/unit/worker.js:32-36`, `test/unit/run.js:158,194-212,311-329`, `test/unit/helpers.js:1186-1202`; Node 25.2.0 exit-race, nested-worker-terminate, and hung-child probes |
| CLI version contract | `src/index.js:39-43` prints `gofront <version>` to stdout and exits `0` for `--version` / `-v` | Read of `src/index.js:39-43` |
| Embedded `stdlib/` | 68 `.go` files + 5 `.d.ts` files (`stdlib/gofront/{canvas,dom,fetch,webgpu,websocket}/*.d.ts`), 73 files, 1.2 MB total, no nested `go.mod`; `//go:embed all:stdlib` in a root `package gofront` builds and a walk of `fs.Sub(…, "stdlib")` counts all 73 files | `find stdlib -type f`, `du -sh stdlib/`, `find stdlib -name go.mod`; scratch-module probe (`go run ./cmd/gofront` → `73`) |
| Layer enforcement | `scripts/check-layers.js` and `.sentrux/rules.toml` (`sentrux 0.5.7`) guard JS `src/` and `stdlib/` only; nothing enforces Go package layer order yet. `check-layers.js` exports `globToRegExp` (`*` = one segment, `**` = any depth) and its CLI is guarded (`:391`), so it is importable. Sentrux layers allow same-layer imports (e.g. all `src/parser/*` in one layer) | Read of `scripts/check-layers.js:1-60,391` and `.sentrux/rules.toml` |
| Sentrux sees the new Go packages (root: sentrux suffix-resolves Go import paths) | `sentrux check`/`gate` scan every `git ls-files` file, Go included. With the planned shape (`internal/stdlibfs` importing the root package `github.com/seriva/gofront`, `cmd/gofront` → `internal/daemon` → `internal/stdlibfs`), sentrux resolves the root import by its last segment to `cmd/gofront/`: `sentrux check` → `✗ max_cycles: Found 1 circular dependencies` (`cmd/gofront/main.go`, `internal/daemon/server.go`, `internal/stdlibfs/stdlibfs.go`); `sentrux gate` → quality `0.58 → 0.51`, cycles `0 → 1`, `DEGRADED`; so `npm run check` (and the pre-commit hook) would fail from Task 2. Controls: only `cmd/gofront` imports the root package → check `0`, gate `0` (quality 5824 → 5832); nobody imports it → same; a `_test.go` in `internal/stdlibfs` importing the root package → still green (sentrux skips test files). Base: check/gate `0` | Probe 2026-12-20 on a `bs worktree` base checkout with stub Go files added via `git add -N`, running `sentrux check; sentrux gate` per variant |
| Later plans' same-layer imports | `02-frontend/01` pins `internal/ast` → `internal/token` (`Pos() token.Pos`, both layer 8); `04-lowering/02` pins `compiler → link` (both layer 2); `07-wasm-backend/03` adds `internal/backend/wasm/stdlib` beside `internal/backend/wasm` (both layer 3). Same-layer edges are allowed (user decision 2026-12-20); cycles stay banned by rule 4 | Read of `02-frontend/01`, `04-lowering/02`, `07-wasm-backend/03` |
| CI Go setup | `.github/workflows/ci.yml:33-36` (post-`05-hardening`) already installs Go via `actions/setup-go@v7` with `go-version-file: test/fuzz/gocheck/go.mod` in the `test` job (Node 26.x, before `Check` and `Run tests` with `GOFRONT_REQUIRE_GO: "1"`). The `node-floor` job (Node 22.13) runs only `npm run test:pack` (not `npm run check`). Task 3 simply switches `go-version-file` to `go.mod` | Read of `.github/workflows/ci.yml:17-100` |
| `plan-paths.test.js` exemptions & Biome formatting | `test/unit/compiler/plan-paths.test.js` exempts `scripts/check-go-layers.js` (17 plans), `test/unit/compiler/go-bridge.test.js` (3 plans), `test/unit/go-divergences.{js,json}` (10 plans), `test/unit/go-bridge-worker.js`, and `test/unit/go-bridge.js` (2 plans); creating any file without deleting its now-stale `EXEMPT` entries fails `npm test`. `biome.json` checks `**/*` (tabs, double quotes), so `go-divergences.json`, `gen.mjs`, and `node-cases.json` must be Biome-formatted | Read of `test/unit/compiler/plan-paths.test.js:123-249`, `biome.json:8-30` |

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
- `args[0] == "--daemon"` (optional `--stdlib-root <dir>` / `--stdlib-root=<dir>` after it; unknown flag or missing `--stdlib-root` value writes to `stderr` and returns `2`) → build `stdlibfs.New(gofront.EmbeddedStdlibFS(), stdlibRoot)` (the only production import of the root package; loader error writes to `stderr` and returns `1`), create `s := daemon.NewServer()`, call `daemon.RegisterBaseline(s, daemon.Options{Version: version, Stdlib: loader})`, then run `s.Serve(ctx, stdin, stdout, stderr)` with `signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)`; return `0` on clean EOF/signal, `1` on I/O error.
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
**Only `cmd/gofront` imports the root package** (production code; `_test.go` files may). Sentrux resolves the import path `github.com/seriva/gofront` by its last segment to `cmd/gofront/`, so any other importer creates a false cycle (`cmd/gofront → … → importer → cmd/gofront`) and fails `sentrux check`/`gate` (see Verified Gaps). `internal/stdlibfs` therefore receives the embedded FS as a parameter instead of importing it, and `scripts/check-go-layers.js` rule 5 enforces this.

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
2. Intra-module import `from -> to`: fail if `from.order > to.order` (upward import; lower order = higher in the stack, as in `.sentrux/rules.toml`, so `cmd/gofront` (0) may import every other layer); if an intra-module `to` matches no layer, report it as an unknown package without dereferencing a missing layer. Same-layer edges are allowed (user decision 2026-12-20, mirroring Sentrux; e.g. `internal/ast` → `internal/token`, `internal/compiler` → `internal/link`, `internal/backend/wasm` → `internal/backend/wasm/stdlib`); rule 4 keeps them acyclic. No allowlist.
3. Peer isolation inside layer 3 (`backendPeer(rel)` matches both `internal/backend/<peer>` and `internal/backend/<peer>/*`, returning `"js"`, `"wasm"`, or `"shared"`): `js` and `wasm` may import `shared`, NEVER each other; `shared` may import neither `js` nor `wasm`.
4. Cycle check: DFS over intra-module import graph; fail on any cycle regardless of layer order.
5. Root package: only `cmd/gofront` may import the root package (`rel === ""`); any other importer fails with a message naming the Sentrux suffix-resolution false cycle. Uses `Imports` only (`go list -json` keeps test imports in `TestImports`/`XTestImports`, which are not checked).
6. CLI entry (guarded by `import.meta.url === pathToFileURL(process.argv[1]).href`): runs `go list -json . ./cmd/... ./internal/...` with `env: { ...process.env, GOTOOLCHAIN: "local" }` (as `test/fuzz/checkfuzz.js` does), handles concatenated JSON objects from `go list -json`, prints violations to stderr, exits `1` on violations or `0` with `check-go-layers: N packages OK`. `go` missing (`ENOENT`) → stderr `check-go-layers: the Go toolchain (\`go\`) is not on PATH (install Go 1.26)` and exit `1`; never skip the check.

#### D. Persistent NDJSON Daemon Protocol (`internal/daemon`)
Transport: UTF-8 JSON, one compact single-line object terminated by `\n` on `stdin` → one compact single-line object terminated by `\n` on `stdout`. Read using `bufio.NewReaderSize(stdin, 64*1024)` + `ReadBytes('\n')` (never `bufio.Scanner`, which fails at 64 KB). Write each response under a `sync.Mutex` followed by `Flush()`.

`internal/daemon/protocol.go`:
```go
package daemon

const (
	ErrKindCompile        = "CompileError"
	ErrKindInternal       = "InternalCompilerError"
	ErrKindUsage          = "UsageError"
	ErrKindProtocol       = "ProtocolError"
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
- Every handler call runs inside `defer recover()` → panic becomes `RPCError{Kind: ErrKindInternal, Message: fmt.Sprint(r)}` (no `internal compiler error: ` prefix: the Node side wraps it in `InternalCompilerError`, which adds the prefix and issues URL itself, `src/compiler.js:155-165`) and the loop continues.
- `io.EOF` with empty trailing buffer returns `nil` cleanly. If `stdin` ends mid-line without `\n`, process that final line and then return `nil`.
- `ReadBytes` cannot observe `ctx`: `Serve` reads lines in a goroutine and selects on `ctx.Done()`, returning `nil` on cancellation (SIGINT/SIGTERM via `signal.NotifyContext`) even while `stdin` stays open. The reader goroutine must also select on `ctx.Done()` when sending line results on its channel so it exits cleanly without leaking under `-race`.
- Handlers run sequentially in read order; the write mutex keeps any future concurrent handler from interleaving frames.

`internal/daemon/handlers.go`:
```go
type Options struct {
	Version    string
	Stdlib     *stdlibfs.Loader
	EvictUnder func(dir string) // optional; nil = no-op until `04-lowering/02` registers caches
}

func RegisterBaseline(s *Server, opts Options)
```
Exact baseline methods:
| Method | Params JSON | Result JSON | Errors |
|---|---|---|---|
| `"ping"` | `{}` (or omitted) | `{"pong": true}` | — |
| `"version"` | `{}` (or omitted) | `{"version": "<opts.Version>"}` | — |
| `"stdlibRead"` | `{"path": "fmt/print.go", "stdlibRoot": ""}` | `{"content": "<utf8>", "size": <int>}` | `UsageError` on invalid JSON, invalid/missing path, or `stdlibRoot == ""` with `opts.Stdlib == nil`; `stdlibRoot` non-empty constructs a temporary `stdlibfs.New(nil, stdlibRoot)` |
| `"evictCaches"` | `{"dir": "/tmp/..."}` | `{"evicted": true}` | `UsageError` on invalid JSON or empty `dir`; calls `opts.EvictUnder(dir)` when non-nil |

#### E. Sync + Async Node Worker Bridge (`test/unit/go-bridge-worker.js` & `test/unit/go-bridge.js`)
Why a helper worker thread: `test/unit/helpers.js` callers are synchronous (`compile()`, `compileWasm()`, `compileDts()`, `compileDir()`). Blocking the main test worker with `Atomics.wait` while a sibling `go-bridge-worker.js` thread handles async child-process stdio keeps the daemon alive across calls with zero event-loop deadlock and zero API breakage.

`test/unit/go-bridge-worker.js` (messages from parent via `parentPort`):
- Receives `{ binPath, pidSab }` in `workerData` (`pidSab` is a 4-byte `SharedArrayBuffer` backed by `Int32Array`).
- `{ type: "call", id, method, params, sab?, port? }`:
  - Lazily spawns `gofront --daemon` (using `binPath` passed in `workerData`) and immediately records `Atomics.store(pidI32, 0, child.pid)` (resetting to `0` on exit).
  - Buffers `child.stdout` by `\n`, parses JSON response, routes by `id`. Continuously drains `child.stderr` into a bounded tail buffer (e.g. 4–8 KB) so daemon logs never fill the OS pipe buffer and deadlock, and appends any stderr tail to unexpected-exit error messages.
  - If `sab` + `port` provided (sync call): `port.postMessage(resp); port.close(); Atomics.store(new Int32Array(sab), 0, 1); Atomics.notify(new Int32Array(sab), 0);`.
  - Otherwise (async call): `parentPort.postMessage({ type: "response", id, resp })`.
  - If child exits or errors unexpectedly: flush all pending sync + async callers with `{ error: { kind: "InternalCompilerError", message: "go daemon exited (...)" } }` and reset `child = null` so the next call respawns automatically.
- `{ type: "close" }`: if `child` is running, closes `child.stdin` and waits briefly for exit (SIGTERM fallback); replies `{ type: "closed" }` (immediately if `child` is `null`), exits worker.
- Request ids start at `1` (the daemon uses `id: 0` only for `ProtocolError`). A response with `id: 0` cannot be routed, so it fails every pending caller with that `ProtocolError` instead of leaving them to time out.

Sync call mechanics (`callGoSync`): create a `MessageChannel` and a 4-byte `SharedArrayBuffer`, post `{ type: "call", id, method, params, sab, port: port2 }` with `port2` in the transfer list, `Atomics.wait(int32, 0, 0, timeoutMs)`, then read the reply with `receiveMessageOnPort(port1)` (the blocked thread's event loop never runs, so `port1.on("message")` would never fire) and always `port1.close()` in `finally` so ports never leak. On `"timed-out"`, read `Atomics.load(pidI32, 0)` and send `SIGKILL` to that PID alongside `worker.terminate()` (because `worker.terminate()` alone leaves a hung daemon child alive) and reset bridge state so the next call respawns cleanly.

Return / error contract (`callGoSync` & `callGoAsync`): on success (`!resp.error`), return (or resolve to) `resp.result` directly. On `resp.error`, throw (or reject with) an `Error` instance carrying `err.kind = resp.error.kind`, `err.message = resp.error.message`, and `err.diagnostics = resp.error.diagnostics ?? []` (so `07-dual-compiler-harness-and-ci-plan.md`'s `reconstructGoError(err)` can map `CompileError` / `InternalCompilerError` / `MethodNotFound` cleanly).

Lifetime: `go-bridge.js` spawns `go-bridge-worker.js` lazily on the first `callGoSync`/`callGoAsync` call, and `closeGoBridge()` is an idempotent fast no-op when inactive (so importing `closeGoBridge` in `test/unit/worker.js` and `test/unit/run.js` adds zero startup cost in `js` mode); when active it waits for `{ type: "closed" }` (with a short fallback `SIGKILL` of `pidI32` + `worker.terminate()`) and resets module state so subsequent calls or `GOFRONT_GO_BIN` swaps respawn fresh. The bridge `Worker` and the daemon child (plus its stdio pipes) are `unref()`'d whenever no async call is pending and `ref()`'d while one is, so a test file run directly (`node <file>`) still reaches the main-thread `beforeExit` hook (`test/unit/helpers.js:1186-1202`) and exits. When `run.js` `terminate()`s a timed-out test worker, the daemon sees `stdin` EOF and exits on its own.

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
5. Otherwise run `go build -o <tmp> ./cmd/gofront` with `cwd: ROOT` where `<tmp> = "${cacheBin}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp"` (ensure parent dir exists), then `renameSync(tmp, cacheBin)` (atomic across parallel worker threads; clean up `<tmp>` on failure). Run `go build` with `env: { ...process.env, GOTOOLCHAIN: "local" }` like the fuzz scripts. On `ENOENT` for `go`, throw `Error("the Go toolchain (\`go\`) is not on PATH: install Go 1.26 or set GOFRONT_GO_BIN")`.

`test/unit/worker.js` line 33: call `await closeGoBridge();` inside `if (msg.done)` before `process.exit(0)`.
`test/unit/run.js`: in `runWorkerLoop` (`:322-324`), await the worker's `"exit"` event (bounded by a short fallback timeout, e.g. 2000 ms) after `worker.postMessage({ done: true })` so `worker.js`'s `await closeGoBridge()` finishes before `finish()` calls `process.exit(...)`; in `TEST_PARALLEL=0` mode (`:194-212`), call `await closeGoBridge()` before `finish()`.

#### F. Intentional Divergence Allowlist (`test/unit/go-divergences.{js,json}`)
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
export function findDivergence(list, { testFile, testName, stage }) // returns matching entry or null (normalizes testFile: `\` → `/` and strips leading `./` so worker.js's "./types/..." matches "types/...")
export function markDivergenceUsed(id)
export function unusedDivergences(list) // returns entries whose id was never marked used
```

### 2. Invariants & Safety Bounds

#### Source positions
`Pos` and `Diagnostic` columns count UTF-16 code units (matching JS `src/lexer/lexer.js:247-255,527,736-744`), not UTF-8 bytes or runes, so line:col diagnostics stay identical on non-ASCII inputs across Stages `02-frontend`–`08-release`.

#### Deterministic output
Go randomizes map iteration order. Every Go package in Stages `01-prep`–`08-release` treats Go maps as lookup-only; all emitted lists, diagnostics, reachability sets, mangled names, helper preambles, WASM indices/exports, and facade members iterate source-ordered or sorted slices (verified with `go test -count=5`).

#### JS semantics the Go port must reproduce (`internal/jscompat`, Tasks 5–7)
Byte-identical output depends on JS behaviour that Go does differently. Stages `02-frontend`–`08-release` use these helpers instead of the Go defaults, and a port that uses the Go default where the JS code relied on JS behaviour is a bug:
- **Insertion order:** `src/` has 381 `new Map` and 555 `new Set` (grep on `754583fb`), which iterate in insertion order. Where JS iterates a `Map`/`Set` (or `Object.keys(`, 57 sites: integer-like keys first, then insertion order) and the order reaches output or diagnostics, Go uses `jscompat.OrderedMap[K, V]` / `jscompat.OrderedSet[K]`, not a sorted slice. Sorting is allowed only where the JS code sorts. Read methods (`Get`, `Has`, `Len`, `Keys`, `Entries`/`Values`) on `*OrderedMap`/`*OrderedSet` are nil-receiver safe (treating `nil` as empty, required by `02-frontend/02` zero-valued structs).
- **Number text:** `jscompat.FormatNumber(float64) string` implements ECMAScript `Number::toString` (shortest round-trip digits; exponent form from `1e21` and below `1e-6`; `-0` → `"0"`; `NaN`, `Infinity`), plus `ToFixed`, `ToPrecision`, `ToExponential` for the 6 call sites in `src/backend`/`src/lower`. Go's `strconv.FormatFloat` gives different text (e.g. `1e+06`, `1e+20`, `1e-07` vs JS `1000000`, `100000000000000000000`, `1e-7`) and is never used for emitted JS/WAT numbers.
- **JSON text:** `jscompat.Stringify(string) string` matches `JSON.stringify` on a string (91 calls in `src/backend`/`src/lower`): it escapes only `"`, `\`, and control characters below U+0020, never `<`, `>`, `&`, U+2028/U+2029. Go's `encoding/json` escapes all of those by default (`SetEscapeHTML(false)` still escapes U+2028/U+2029), so it is never used for emitted code.
- **Sorting and string order:** JS `Array.prototype.sort` is stable and compares strings by UTF-16 code units. Go ports of the 38 `.sort(` sites use `slices.SortStableFunc` and `jscompat.CompareUTF16(a, b)` (differs from Go's byte order for code points above U+FFFF versus U+E000–U+FFFF).
- **Regexes:** Go's `regexp` (RE2) has no lookaround, backreferences, or sticky `/y` flag. Known compiler-side sites: `src/backend/wasm/boundary.js:4487` lookbehind (`07-wasm-backend/04`), `src/lexer/templ-lexer.js:88` `HTML_TAG_START` negative lookahead `(?![>=])` (`02-frontend/05`), `src/lexer/lexer.js:679` `/^0+(?=\d)/` (`02-frontend/04`), and `src/lexer/lexer.js:183` `GO_STRING_PIECE` `/gy` sticky flag (`02-frontend/04`; `src/backend/js/runtime.js:1276` is emitted JS runtime text, not executed in Go). Each plan re-greps its files with `grep -nE '\(\?[=!<]|\\[1-9]'` and replaces matches with explicit scans.

#### Port freeze
Once `01-prep/01–05` lands (after v2.3.0; `01-prep/06` and `01-prep/07` themselves do not touch `src/`), `src/` is frozen against new features and refactors until `08-release/03` deletes it. Emergency bug fixes apply to both JS and Go, and any intentional Go-vs-JS difference (such as exact `go/constant` rational arithmetic or user-signed-off golden WAT) must be recorded in `test/unit/go-divergences.json` backed by real Go (`go1.26.0`).

#### Go package pattern
Always pass `. ./cmd/... ./internal/...` (never `./...`) to `go list`, `go vet`, and `go test` at the repo root so Go does not try to load GoFront source files under `example/`, `stdlib/`, or `test/unit/fixtures/`.

- Daemon stdout carries **strictly** NDJSON response frames; all logs/diagnostics go to stderr.
- `scripts/check-go-layers.js` rejects any unknown package under `github.com/seriva/gofront`, so new packages cannot bypass layering.
- Only `cmd/gofront` imports the root package `github.com/seriva/gofront` in production code (`check-go-layers.js` rule 5); any other importer makes Sentrux report a false cycle and fails `npm run check`.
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
- `stdlib_embed.go` with nested directories (`stdlib/crypto/sha256/`, `stdlib/gofront/webgpu/`) → `//go:embed all:stdlib` embeds every file; verified by walking disk `stdlib/`.

---

## Implementation Tasks

- [ ] Task 1: Create `go.mod` and `cmd/gofront/main.go`
  - Files: `go.mod`, `cmd/gofront/main.go`
  - Test: `cmd/gofront/main_test.go` calling `run(...)` in-process (`--version`, `-v`, `--help`, `-h`, empty args, unknown flag exit `2`) plus one `-ldflags` check that runs `filepath.Join(runtime.GOROOT(), "bin", "go")` `build -ldflags "-X main.version=1.2.3-test" -o <t.TempDir()>/gofront ./cmd/gofront` and asserts `--version` prints `gofront 1.2.3-test`
  - Done when: `go test -v ./cmd/gofront` passes and `go build ./cmd/gofront` succeeds
- [ ] Task 2: Create `stdlib_embed.go` and `internal/stdlibfs/stdlibfs.go`
  - Files: `stdlib_embed.go`, `internal/stdlibfs/stdlibfs.go`
  - Test: `internal/stdlibfs/stdlibfs_test.go` (imports the root package, which test files may: walks every file under `stdlib/` on disk and asserts byte-identical contents via `New(gofront.EmbeddedStdlibFS(), "")`; tests `rootOverride`, `GOFRONT_STDLIB_ROOT`, `New(nil, "")` error, invalid/traversal path rejections incl. `\` and `C:`)
  - Done when: `go test -v ./internal/stdlibfs` passes for all 68 `.go` and 5 `.d.ts` files, and `internal/stdlibfs/stdlibfs.go` imports no `github.com/seriva/gofront` package (`sentrux check && sentrux gate` pass)
- [ ] Task 3: Add `scripts/check-go-layers.js`, wire it into `npm run check`, and point CI Go setup at root `go.mod`
  - Files: `scripts/check-go-layers.js`, `package.json`, `.github/workflows/ci.yml` (switch `test` job's existing `actions/setup-go@v7` `go-version-file: test/fuzz/gocheck/go.mod` → `go-version-file: go.mod`; `node-floor` does not run `npm run check`), `test/unit/compiler/plan-paths.test.js` (remove `scripts/check-go-layers.js` and `test/unit/compiler/go-bridge.test.js` from all `EXEMPT` lists)
  - Test: `test/unit/compiler/go-bridge.test.js` (initial section testing `findGoLayerViolations`: valid graph, upward import, same-layer edge (`internal/ast` → `internal/token`, `internal/compiler` → `internal/link`) passes, cycle (including a same-layer cycle), `backend/js` ↔ `backend/wasm` crossing, `backend/shared` importing `js`, `internal/stdlibfs` importing the root package fails while `cmd/gofront` importing it passes, unknown package, `internal/backend/wasm/a/b` (two levels) unknown; CLI spawned with `PATH` stripped exits `1` with the "not on PATH" message)
  - Done when: `node scripts/check-go-layers.js` prints `check-go-layers: N packages OK`, `node test/unit/run.js compiler/go-bridge.test.js compiler/plan-paths.test.js` passes, and `npm run check` invokes it and passes
- [ ] Task 4: Create `test/unit/go-divergences.json` and `test/unit/go-divergences.js`
  - Files: `test/unit/go-divergences.json` (Biome-formatted `[]\n`), `test/unit/go-divergences.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/go-divergences.{js,json}` and `test/unit/go-divergences.js`/`json` from all `EXEMPT` lists)
  - Test: `test/unit/compiler/go-bridge.test.js` (empty `[]` default loads cleanly, valid entries match by `{ testFile, testName, stage }` including `"./types/..."` matching `"types/..."`, missing required field / invalid `stage` / duplicate `id` throws, `markDivergenceUsed` / `unusedDivergences` tracks hits)
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js compiler/plan-paths.test.js` and `npm run check` pass
- [ ] Task 5: Create `internal/jscompat` ordered collections (`OrderedMap`, `OrderedSet`, `ObjectKeysOrder`)
  - Files: `internal/jscompat/ordered.go`
  - Test: `internal/jscompat/ordered_test.go` (`OrderedMap`/`OrderedSet` insertion/update/delete order and nil-receiver read safety; `ObjectKeysOrder` with `"2"`, `"10"`, `"a"`, `"1"`, `"0"`, `"01"`, `"-0"`, `"-1"`, `"4294967294"`, `"4294967295"` matching JS `Object.keys` integer-index-first rule)
  - Done when: `go test -race ./internal/jscompat` passes
- [ ] Task 6: Create `internal/jscompat` JS number formatting (`FormatNumber`, `ToFixed`, `ToPrecision`, `ToExponential`) and Node parity fixture generator
  - Files: `internal/jscompat/number.go`, `internal/jscompat/testdata/gen.mjs` (emits Biome tab-indented JSON), `internal/jscompat/testdata/node-cases.json`
  - Test: `internal/jscompat/number_test.go` against `testdata/node-cases.json` (generated by `node internal/jscompat/testdata/gen.mjs`): `0`, `-0`, `1e21`, `1e20`, `1e-7`, `0.000001`, `5e-324`, `1.7976931348623157e308`, `0.1+0.2`, `NaN`, `±Infinity`, integers up to `2**53`, plus `ToFixed`/`ToPrecision`/`ToExponential` edge cases
  - Done when: `go test -race ./internal/jscompat` and `npm run check` pass and every case equals the Node-generated value
- [ ] Task 7: Create `internal/jscompat` JS string helpers (`Stringify`, `CompareUTF16`)
  - Files: `internal/jscompat/strings.go`, `internal/jscompat/testdata/gen.mjs`, `internal/jscompat/testdata/node-cases.json`
  - Test: `internal/jscompat/strings_test.go` against `testdata/node-cases.json`: strings with `"`, `\`, `\n`, U+0000–U+001F, `<`, `&`, U+2028, U+2029, astral runes; `CompareUTF16` on U+E000 vs U+10000 and surrogate-pair boundaries
  - Done when: `go test -race ./internal/jscompat` and `npm run check` pass and every case equals the Node-generated value
- [ ] Task 8: Implement `internal/daemon/protocol.go` and `internal/daemon/server.go`
  - Files: `internal/daemon/protocol.go`, `internal/daemon/server.go`
  - Test: `internal/daemon/server_test.go` (>1 MB request/response line, malformed JSON line keeps loop alive, unknown method returns `MethodNotFound`, handler panic becomes `InternalCompilerError` with message `fmt.Sprint(r)` (no prefix) and loop continues, trailing line without `\n`, EOF returns `nil`, cancelling `ctx` while `stdin` is an open idle `io.Pipe` returns `nil` and — after closing `pw.Close()` to unblock `ReadBytes` — leaves zero leaked goroutines)
  - Done when: `go test -race -v ./internal/daemon` passes
- [ ] Task 9: Implement `internal/daemon/handlers.go` baseline RPCs
  - Files: `internal/daemon/handlers.go`
  - Test: `internal/daemon/handlers_test.go` (`ping`, `version`, `stdlibRead` embedded + `stdlibRoot` override + bad path `UsageError`, `evictCaches` calls callback + empty `dir` `UsageError`)
  - Done when: `go test -race -v ./internal/daemon` passes
- [ ] Task 10: Wire `--daemon` (and `--stdlib-root`) into `cmd/gofront/main.go`
  - Files: `cmd/gofront/main.go`
  - Test: `cmd/gofront/main_test.go` (pipes NDJSON `ping`/`version`/`stdlibRead` through `run([]string{"--daemon"}, ...)` and `run([]string{"--daemon", "--stdlib-root=<tmp>"}, ...)` and checks stdout has only valid NDJSON lines, `stdlibRead` serves the override root, and exit code `0`)
  - Done when: `go vet . ./cmd/... ./internal/... && go test -race . ./cmd/... ./internal/...` passes and `npm run check` passes (first commit with the full `cmd/gofront → internal/daemon → internal/stdlibfs` chain plus `cmd/gofront → root`; `node scripts/check-go-layers.js`, `sentrux check`, and `sentrux gate` all green)
- [ ] Task 11: Create `test/unit/go-bridge-worker.js` (happy path: lazy spawn, line framing, `pidSab` PID tracking, id routing, sync + async replies, `close`)
  - Files: `test/unit/go-bridge-worker.js`, `test/unit/compiler/go-bridge.test.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/go-bridge-worker.js` from `EXEMPT`)
  - Test: `test/unit/compiler/go-bridge.test.js` section that builds the daemon with `go build -o <withTempDir dir>/gofront ./cmd/gofront` and drives the worker directly via `new Worker(go-bridge-worker.js, { workerData: { binPath, pidSab } })`: async `ping` routed by id, sync `ping` via `SharedArrayBuffer` + `Atomics.wait` + `MessageChannel` + `receiveMessageOnPort`, two interleaved async calls resolve to their own ids, `close` → `{ type: "closed" }` and the child has exited
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js compiler/plan-paths.test.js` passes with zero orphan `gofront` child processes
- [ ] Task 12: Create `test/unit/go-bridge.js` and hook `test/unit/worker.js` and `test/unit/run.js` teardown
  - Files: `test/unit/go-bridge.js`, `test/unit/worker.js`, `test/unit/run.js`, `test/unit/compiler/plan-paths.test.js` (remove `test/unit/go-bridge.js` from all `EXEMPT` lists)
  - Test: `test/unit/compiler/go-bridge.test.js` (`resolveGoBinary` (`GOFRONT_GO_BIN` override, missing binary error, atomic temp-rename auto-build in `node_modules/.cache/gofront/gofront-dev`, cache hit when newer than sources, "not on PATH" error with `PATH` stripped), `callGoSync`/`callGoAsync` `ping`/`version`, `stdlibRead` byte-for-byte parity for `stdlib/fmt/print.go` and `stdlib/gofront/dom/dom.d.ts`, `evictGoCachesUnder` → `evictCaches` OK, `isGoBridgeActive`, `closeGoBridge` (idempotent fast no-op when inactive; resets state when active), 50 sequential sync `ping`s in <50 ms after one warm-up call, and `node test/unit/compiler/go-bridge.test.js` run directly as a child process with `TEST_GREP` scoped to a single `callGoSync("ping")` test (avoiding self-recursion) exits on its own with its summary via the unref'd bridge); also verify `TEST_PARALLEL=0 node test/unit/run.js compiler/go-bridge.test.js` exits cleanly with zero orphan processes
  - Done when: `test/unit/worker.js` calls `await closeGoBridge()` before `process.exit(0)`, `test/unit/run.js` awaits worker exit after `{ done: true }` and calls `await closeGoBridge()` in `TEST_PARALLEL=0` mode, bridge exports match the pinned API, and `node test/unit/run.js compiler/go-bridge.test.js compiler/plan-paths.test.js` passes
- [ ] Task 13: Bridge failure handling: crash flush + respawn, sync timeout `SIGKILL` + worker reset, `id: 0` protocol errors, >1 MB frames
  - Files: `test/unit/go-bridge-worker.js`, `test/unit/go-bridge.js`, `test/unit/compiler/go-bridge.test.js`
  - Test: daemon killed with pending sync and async calls → both fail at once with `InternalCompilerError` (including any stderr tail) → next call respawns; sync call against a hung daemon (a `chmod 0o755` `GOFRONT_GO_BIN` stub script written into a `withTempDir` dir that never replies; call `await closeGoBridge()` before and in `finally` after restoring `GOFRONT_GO_BIN`) throws the pinned timeout error, `SIGKILL`s the child PID from `pidSab`, and the next call recovers; `id: 0` `ProtocolError` fails pending callers; >1 MB `stdlibRead` round-trip against the real Go daemon (`stdlibRoot: dir` with a >1 MB temp file) reassembled across stdout chunks; unknown-method `RPCError`; zero leftover child processes
  - Done when: `node test/unit/run.js compiler/go-bridge.test.js` passes 100%
