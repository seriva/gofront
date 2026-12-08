# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **Typechecker / duplicate names:** duplicate or conflicting names are accepted in short var declarations, range headers, function types, interface methods, type-parameter lists, and package-level `var`/`type`. Repro: `func main() { x, x := 1, 2; _ = x }`, `for i, i := range []int{1} {}`, `var f func(x int, x int)`, `type I interface { m(x int, x int) }`, `func f[P, P any]() {}`, `var T = 1; type T int` → got accepted, want `redeclared in this block`. (PR #381, checker-generics-and-scopes Phase 1)
- **encoding/json / cross-package `any`:** a package's dynamic decoder only knows its own types, so decoding through another package's `func(b []byte, v any)` cannot reach a `main` type (`genDecAny`, `registerOnly` packages have no decoder registration like `RegisterEncoder`). Repro: `pkg.Decode(b []byte, v any)` calls `json.Unmarshal(b, v)`; `type P struct{ X int }` in `main`; `pkg.Decode([]byte(`{"X":3}`), &p)` → got `json: Unmarshal(nil)`, want `<nil> 3`. (PR #390, type-names-fmt-json Phase 3)
- **Test helpers / compileWasm:** the `compileWasm` helper drops `options.filename` on the Go-source-stdlib path (it calls `compileSourceFile` without `fileName`). Repro: `compileWasm('package main\nimport "fmt"\nfunc F() int32 { _ = fmt.Sprintf; return "s" }', { filename: "named.go" })` → got `Type error in main.go`, want `named.go`. (PR #393, test-suite-hardening Phase 1)
- **Typechecker / `.d.ts` type-and-value of one name:** a `.d.ts` that declares both a type and a value of the same name where both resolve to the same shared basic type object binds the name as a type (`types.get(name) === type` in `src/typechecker/index.js`). Repro: `compileDts("type N = string; declare const N: string;", "...func main(){ println(N) }")` → got `N (type) is not an expression`, want it compiles (the value binds). (PR #401, post-2.0-cleanup Phase 3)
