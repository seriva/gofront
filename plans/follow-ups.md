# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->

- **fmt:** one `.d.ts` object has one fmt type tag, so the last boxing wins. Repro: `var a any = el; var n dom.Node = el; var b any = n; fmt.Sprintf("%T %T", a, b)` → got `dom.Node dom.Node`, want `dom.Element dom.Node` (base: two empty strings). A `.d.ts` value in an `any` is the same JS reference with no box, so a per-box tag needs a wrapper that breaks `==` and DOM calls; user chose to record it as a known limitation. (PR #354, web-and-ui-fixes Phase 2) — deferred (user, PR #354; re-confirmed 2026-12-01 in v2.1.0 `type-names-fmt-json`): a per-box tag needs a wrapper that breaks `==` and DOM calls, so this stays a known limitation.
- **wasm panics:** comparing an uncomparable dynamic type in an `any` panics without naming the type. Repro: `x := any([]int{1}); x == x` (also `map[int]int{}`, `struct{ X []int }`) on `wasm` → got `runtime error: comparing uncomparable type`, want `runtime error: comparing uncomparable type []int`. (plan review 2026-12-01, js-dynamic-types S-eq2 sibling)
