# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **Generics / type aliases:** `_genericTypeRef` rejects method expressions on a generic type alias. Repro: `type Box[T any] struct{ v T }; func (b Box[T]) Get() T { return b.v }; type A[T any] = Box[T]; _ = A[int].Get(Box[int]{1})` → got `A (type) is not an expression`, want it to compile as in Go. (PR #361, parser-type-syntax Phase 1)
- **Parser / results:** `parseReturnType` accepts a result list that mixes named and unnamed entries. Repro: `func f() (a int, string) { return 0, "" }` → got compiles, want `missing parameter name` (same on the plan base). (PR #362, parser-type-syntax Phase 2)
- **Declarations / `.d.ts` namespaces:** two local `.d.ts` files declaring the same namespace and type name share `_scope`, so their types are identical across files. Repro: `a.d.ts` `declare namespace N { interface Foo { a: number; } function getA(): Foo; }`, `b.d.ts` `declare namespace N { interface Foo { b: string; } function takeB(f: Foo): void; }`, `N.takeB(N.getA())` → got compiles, want a type mismatch (a top-level `interface Foo` in both files collides the same way on the plan base). (PR #364, tooling-dts-templ Phase 1)
- **Declarations / `.d.ts` namespaces:** a `.d.ts` declaring both `type mat4 = number[]` and `namespace mat4 { function create(): mat4 }` overwrites the type alias with the namespace. Repro: `m := mat4.create(); _ = m[0] + 1` → got `Cannot index type mat4`, want it to compile (same on the plan base). (PR #364, tooling-dts-templ Phase 1)
