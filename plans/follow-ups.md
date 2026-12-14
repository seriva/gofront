# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **bench:** The JS dev-rebuild cases of `npm run bench` exceed their 35 ms gate (pre-existing; JS build path, not the wasm path). Repro: `node test/perf/dev-rebuild.js --only gom` → got 40.7 ms, want <= 35 ms (`simple`: 40.8 ms). (PR #429, build-and-test-speed Phase 1)
- **Typechecker:** Package-level `init` kind is not validated — Go rejects `var init` outright (`cannot declare init - must be func`); GoFront accepts it. Repro: `compile("package main\nvar init = 1\nfunc main() {}")` → got accepted, want rejected. (PR #435, follow-ups-2026-12-11 Phase 1)
- **Generics:** `m == nil` returns `false` on JS for a union-constrained nil-map type parameter (the checker records `_coreType` only for a single-map core, so JS compares the nil-map sentinel against `null`). Repro: `func isNil[T interface{ ~map[string]int | ~[]int }](m T) bool { return m == nil }; var m map[string]int; fmt.Println(isNil(m))` → got `false` on js/both, want `true` (wasm prints `true`). (PR #436, follow-ups-2026-12-11 Phase 2)
- **WASM boundary:** Non-struct values and wasm-only structs passed through `any` cross raw, so wasm-side type assertions on them fail (`collectAnyBoxes` covers `both` structs only). Repro: `w` (`wasm`) `func FromI(a any) int { return a.(int) }`; `println(w.FromI(5))` → got `interface conversion: interface {} is interface {}, not int`, want `5`; same for `w.Q{9}`/`&q` and a nil map/slice sentinel (`a.(map[string]int)` comma-ok gives `false`, want `true`). (PR #437, follow-ups-2026-12-11 Phase 3)
- **WASM boundary:** A failed struct type assertion through `any` does not name the dynamic type (`emit-builtins.js` `__ta_fail` names the static interface type). Repro: `w.FromPtr(sh.P{5})` with `func FromPtr(a any) int { return a.(*sh.P).X }` → got `interface conversion: interface {} is interface {}, not *sh.P`, want `... is sh.P, not *sh.P`. (PR #437, follow-ups-2026-12-11 Phase 3)
