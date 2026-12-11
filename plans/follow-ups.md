# Follow-ups

Bugs noticed outside the task at hand, each with a repro so it can be re-checked later. Written by `/bs-loop` reviewers and by any agent session. Open items only: `/bs-plan follow-ups` re-probes them and moves each into a plan (as a fix task or a deferred row), deleting it here.

A defect with the same root as the task being fixed is part of that task and never lands here (`/bs-loop` **Follow-ups**).

<!-- Entry format (one line each):
- **<Area>:** <defect in one sentence>. Repro: `<snippet or command>` → got `<actual>`, want `<expected>`. (<PR #N or branch>)
-->
- **bench:** The JS dev-rebuild cases of `npm run bench` exceed their 35 ms gate (pre-existing; JS build path, not the wasm path). Repro: `node test/perf/dev-rebuild.js --only gom` → got 40.7 ms, want <= 35 ms (`simple`: 40.8 ms). (PR #429, build-and-test-speed Phase 1)
- **bench:** The `hybrid` dev rebuild exceeds Task 1.3's 200 ms gate; accepted as a phase boundary, the remaining ~35% speedup belongs to Phase 2's `reflective-walk` work (Task 2.4 tightens the gate to 180 ms). Repro: `node test/perf/dev-rebuild.js --only hybrid` → got 303.7 ms, want <= 200 ms (base: 373.8-411.3 ms). (PR #429, build-and-test-speed Phase 1)