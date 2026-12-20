# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->

- **Fuzz/order (tuple assignment):** a multi-assignment whose left side mixes a `*p` deref with an indexed write miscompiles on js, both and wasm — `p, *p = &b, X` then `*p, xs[i] = …` does not evaluate/alias like Go. Repro: `node test/fuzz/difffuzz.js --mode order --stmts 12 --case 608945571:10` → go prints `xs=[2 1]`, GoFront prints `xs=[-1 2]` on every target; second instance `--case 608945569:23` → go `{[6 -4] 7 {5}}`, GoFront `{[-2 6] 7 {5}}`. Fails identically on `feat/hardening` (pre-existing, untouched by the Phase 1 diff); found by the fuzz workflow's PR run. (#467)
- **Imports:** two imports that bind the same name (e.g. `gofront/simd` and a local `./simd`) compile, with the built-in namespace silently winning; Go rejects the redeclaration, and the same silent win exists on `<BASE>` (name-text dispatch), so it lies outside this task's binding mechanism. Repro: `import ("gofront/simd"; "./simd"); println(simd.Splat(2))` → got `2,2,2,2` (builtin vector), want compile error `simd redeclared in this block`. (feat/hardening-phase-2)
- **Checker:** a map-literal element with no key (`map[int]string{"a"}` — invalid Go) is accepted and compiles to invalid JS `let m = { "a" };`. Repro: `node src/index.js /tmp/sight/main.go` with `m := map[int]string{"a"}` → got `let m = { "a" };` (no diagnostic, broken JS), want a positioned error at the literal. Reproduces identically on `<BASE>` (`origin/feat/hardening` base checkout), and the diff touches neither the checker nor JS literal lowering, so it lies outside this task. (feat/hardening-phase-6)
- **fmt:** `%T` of a `json.Number` that was not decoded prints the runtime's internal name. Repro: `var a any = json.Number("1"); fmt.Printf("%T\n", a)` → got `jsonrt.Number`, want `json.Number` (both backends). Reproduces identically on a `feat/hardening` base checkout; a different mechanism (type-name derivation, not the fmt lookup this phase adds). Not documented as a boundary in `docs/go-compatibility.md`. (feat/hardening-phase-10)
