# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **bench:** The JS dev-rebuild cases of `npm run bench` exceed their 35 ms gate (pre-existing; JS build path, not the wasm path). Repro: `node test/perf/dev-rebuild.js --only gom` → got 40.7 ms, want <= 35 ms (`simple`: 40.8 ms). (PR #429, build-and-test-speed Phase 1)
- **WASM boundary:** Non-struct values and wasm-only structs passed through `any` cross raw, so wasm-side type assertions on them fail (`collectAnyBoxes` covers `both` structs only). Repro: `w` (`wasm`) `func FromI(a any) int { return a.(int) }`; `println(w.FromI(5))` → got `interface conversion: interface {} is interface {}, not int`, want `5`; same for `w.Q{9}`/`&q` and a nil map/slice sentinel (`a.(map[string]int)` comma-ok gives `false`, want `true`). (PR #437, follow-ups-2026-12-11 Phase 3)
- **WASM boundary:** A failed struct type assertion through `any` does not name the dynamic type (`emit-builtins.js` `__ta_fail` names the static interface type). Repro: `w.FromPtr(sh.P{5})` with `func FromPtr(a any) int { return a.(*sh.P).X }` → got `interface conversion: interface {} is interface {}, not *sh.P`, want `... is sh.P, not *sh.P`. (PR #437, follow-ups-2026-12-11 Phase 3)
- **JS backend:** Aggregate argument copies are not decided when the callee arrives through a function-typed parameter (the call is dynamic — `_calleeBodiesOf` in `src/backend/js/expressions.js` decides nothing), so a field-write callee observes the caller's in-place write instead of Go's value copy. Repro: `func call(f func(s S, xs []S), s S, xs []S) { f(s, xs) }; func fw(s S, xs []S) { xs[0].A = 9; fmt.Println(s) }`; `main` calls `call(fw, xs[0], xs)` → prints `{9}`, want `{1}` (js and both); the same root reaches cross-package callees (`mypkg.Fw(xs[0], xs)` with `Fw` in another package) → prints `{9}`, want `{1}`; the same root also reaches a binding from a call returning a method value (`func do() func(S, []S) { t := T{}; return t.fw }`; `mv := do(); mv(xs[0], xs)`) → prints `{9}`, want `{1}`. (PR #443, follow-ups-2026-12-11 Phase 9)
