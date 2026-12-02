# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **Generics / type aliases:** `_genericTypeRef` rejects method expressions on a generic type alias. Repro: `type Box[T any] struct{ v T }; func (b Box[T]) Get() T { return b.v }; type A[T any] = Box[T]; _ = A[int].Get(Box[int]{1})` → got `A (type) is not an expression`, want it to compile as in Go. (PR #361, parser-type-syntax Phase 1)
