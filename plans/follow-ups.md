# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **Generics / type aliases:** `_genericTypeRef` rejects method expressions on a generic type alias. Repro: `type Box[T any] struct{ v T }; func (b Box[T]) Get() T { return b.v }; type A[T any] = Box[T]; _ = A[int].Get(Box[int]{1})` → got `A (type) is not an expression`, want it to compile as in Go. (PR #361, parser-type-syntax Phase 1)
- **Parser / results:** `parseReturnType` accepts a result list that mixes named and unnamed entries. Repro: `func f() (a int, string) { return 0, "" }` → got compiles, want `missing parameter name` (same on the plan base). (PR #362, parser-type-syntax Phase 2)
- **Constants / typed complex:** a typed complex constant is rejected where Go accepts it, and typed complex arithmetic does not fold. Repro: `const c complex128 = 3 + 0i; _ = int(c)` → got `cannot convert c (constant (3 + 0i) of type complex128) to type int`, want compiles; also `const c complex128 = 3 + 0i; const x = 1 << c` and `const f float64 = 3; const x = 1 << f` → got `invalid shift count`, want compiles; `const a complex64 = 3e38 + 0i; const b = a + a` → got no overflow error, want `overflows`; `const c complex128 = 3 + 4i; const d = c + 1; var a [int(real(d))]int` → got `cannot use any as complex in real()`, want `3`. (PR #365, checker-constants-and-statements Phase 1)
- **Constants / complex range:** untyped complex constants keep JS Numbers, so they lose exactness past float64 range. Repro: `const k = 1e500; const c = complex(k, 0); fmt.Println(real(c) / 1e400)` → got `NaN`, want `1e+100`. (PR #365, checker-constants-and-statements Phase 1)
- **Constants / later package variable:** `len`/`cap` of a later package variable does not fold when its initializer is a named-type conversion. Repro: `type MyArr [4]int; var arr [4]int; var later = MyArr(arr); const C = len(later)` → got `is not constant`, want `4` (`_earlyCallType` handles `new(T)` and calls, not conversions). (PR #365, checker-constants-and-statements Phase 1)
- **JS backend / typed complex constant:** a typed complex constant with a real initializer prints NaN on js and both. Repro: `const c complex128 = 2; fmt.Println(c)` → got `(NaN+NaNi)`, want `(2+0i)` (`complexConstParts`, `src/backend/js/expressions.js`; same on the plan base). (PR #365, checker-constants-and-statements Phase 1)
- **Lexer / hex floats:** hex float literals past float64 range are tokenised as `0` or `Infinity` before constant folding. Repro: `int(0x1p-6000)` → got accepted, want truncation error; `float64(0x1p6000)` → got `Infinitye+NaN`, want overflow error. (PR #365, checker-constants-and-statements Phase 1)
