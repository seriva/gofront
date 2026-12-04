# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **Declarations / `.d.ts` interfaces:** a pointer to a `.d.ts` interface value has no fields. Repro: `interface N { Foo: number; } declare const x: N;` with `y := &x; _ = y.Foo` → got `*N has no field or method 'Foo'`, want it to compile (same on the plan base). (PR #364, tooling-dts-templ Phase 1)
- **Declarations / embedding:** a function-local or anonymous struct does not promote its embedded type's methods. Repro: `type Inner struct{ N int }; func (i Inner) Get() int { return i.N }; func main() { type Local struct{ Inner }; _ = Local{}.Get() }` → got `No field 'Get' on Local`, want it to compile and return `0` (same on the plan base; `struct{ Inner }{}.Get()` fails the same way). (PR #372, tooling-dts-templ Phase 5)
- **WASM boundary:** a wasm struct that implements an interface only through promoted methods fails the interface assertion in JS. Repro: wasm `lib.go` `type Inner struct{ N int }; func (i *Inner) Name() string { return "inner" }; type OuterS struct{ *Inner }; func MakeAny() any { return &OuterS{&Inner{42}} }`, js `main.go` `_, ok := lib.MakeAny().(interface{ Name() string })` → got `false`, want `true` (same on the plan base; `concreteCandidates` in `boundary.js`). (PR #372, tooling-dts-templ Phase 5)
