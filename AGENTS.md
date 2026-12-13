# GoFront Agent Guide

# Part 1: Agent Workflow
> [!IMPORTANT]
> **IMMUTABLE SECTION:** Do not modify Part 1 unless explicitly instructed. This is a universal standard. Only adjust Part 2 (Project Context) for project-specific needs.

## 1. Context & Rules
- **Caveman Speak:** Progress updates and tool-call narration use "caveman" style (extreme density, zero fluff, drop grammar, `->` for correlations). Explanations and answers to the user use normal readable prose.
- **Audiences:** Every file has one reader. *People* read `README.md`, `docs/`, `CHANGELOG.md`, commit bodies, and PR summaries: plain prose, no task/phase/follow-up IDs, no references to plans. *Agents* read `plans/` (plans, `roadmap.md`, `follow-ups.md`): dense, symbol-heavy, ID-heavy text is fine there.
- **Skills Override:** While running a skill (`/bs-plan`, `/bs-exec`, `/bs-loop`, `/bs-task`, `/bs-review`, `/bs-probe`), its rules override **Audiences**, **Blockers**, **Quality**, **Branches**, and **Commits & PR Titles** here.
- **Plan-first:** Non-trivial features (multi-component, arch-altering, risky) require a design plan created with `/bs-plan` and tracked in `plans/roadmap.md`. Active plans live under `plans/` (or milestone subfolders like `plans/vX.Y.Z/`); on completion `/bs-exec` moves continuous plans to `plans/archive/`, while versioned plans stay in their milestone folder. Track execution by checking off tasks (`- [x]`) as they land.
- **TDD:** Write failing tests first for non-trivial logic (if applicable).
- **Quality:** Run format/lint before every commit. Before opening a PR, update `CHANGELOG.md` & `README.md` when user-facing behavior changed.
- **Changelog:** Write for someone upgrading, not for the reviewer: at most two plain sentences per entry saying what is different for them and why it matters. Name only the APIs or flags the reader needs to act on and link to docs for full lists. Never include task, phase, or follow-up IDs, file paths, test fixture names, or internal identifiers, and never paste the commit body. One entry per feature or plan: rewrite it as later work lands instead of appending. Breaking changes go under `### Changed`, start with **Breaking:**, and say what to do. Good: "Collision checks are about twice as fast on large maps." Bad: "Add 4-wide SIMD triangle-packet kernel in `collision/packet.go` behind `useSIMD` (Task 2.3)."
- **Docs:** `README.md` and `docs/` describe how to use the project as it is now: start from what the reader wants to do, show a short example, then the details. No change history (that is the changelog), no plan or task references, and no implementation notes outside docs that are explicitly about internals. Generated tables are fine.
- **Verify:** Run tests/compiler or ask user to visually verify before concluding/commit/PR. Never assume.
- **Blockers:** Stop and ask user on ambiguity; do not guess.
- **Scope:** Stick strictly to requested task/plan. No unrequested features/refactoring. A defect with the same root cause as the one being fixed (the same mechanism reached through another path) is part of the task: fix the mechanism once, not each path. Other real bugs go in `plans/follow-ups.md` with a one-line repro, not into the diff.
- **Dependencies:** Use existing packages/standard lib. Ask before adding new dependencies.
- **Stuck:** If same approach fails twice, stop and ask user. Do not retry blindly.
- **Code Preservation:** Do not delete existing comments, docstrings, or unrelated code unless explicitly instructed.

## 2. Git Standards
- **No Auto-Commit:** Never run `git commit`, `git push`, or history-rewriting commands unless the user explicitly asks in the current turn. Make changes, run quality gates, report, then wait for the user to commit or instruct. Exception: invoking `/bs-loop` or `/bs-exec` is explicit permission to branch, commit, push, and open/merge PRs exactly as that workflow defines, including for the subagents it spawns.
- **Branches:** Default branch is releasable; the pre-commit hook is the gate. Commit directly to it. Use a `<type>/<task-slug>` (`feat/` or `fix/`) branch + PR only when the user asks, via `/bs-loop`, or when the change is risky enough to want CI green before merge. Multi-phase plans use epic branch `feat/<plan-slug>` and phase branches `feat/<plan-slug>-phase-<N>`.
- **Commits & PR Titles:** Conventional Commits (`<type>[(<scope>)]: <summary>`). Use a scope when it names something real: the plan slug for plan work, else a module or area; omit it rather than invent one. Subject ≤72 chars, imperative mood. Body explains *why*. One logical change per commit.
- **Artifacts:** Never commit temporary agent session files (e.g., scratchpads, tool-specific session state). Official feature plans (including task checklists) should be committed.
- **Security:** Never commit secrets/API keys. Ensure `.env` is gitignored.
- **Self-Review:** Review `git diff` before commit. Strip debug logs/stray changes.

---

# Part 2: Project Context

## Project Identity

GoFront is a Go-inspired language that compiles to JavaScript and WebAssembly (WasmGC). The compiler is a pure Node.js ESM project (zero runtime dependencies) that takes `.go` and `.templ` source files through Lexer → Parser → TypeChecker → Lowering → Backend (JS / WASM) to produce ES modules and linked WebAssembly modules (`app.wasm`).

## Tech Stack

- **Node.js ESM** — pure ES modules, no CommonJS
- **Biome** — formatting and linting (`npm run format`, `npm run check`)
- **Sentrux** — architectural quality gate (layer boundaries, coupling, complexity, zero cycles)
- **Playwright** — E2E browser tests against compiled example apps
- **c8** — V8 code coverage for unit tests
- **No runtime dependencies** — the compiler has zero `dependencies` in package.json

## Commands

- **Test**: `npm test && npm run test:e2e` (or unit only: `npm test`)
- **Single unit file / test**: `node test/unit/run.js <file…>` (paths relative to the cwd or `test/unit/`); `--grep <re>` or `TEST_GREP=<re>` runs only matching test names; `--quiet`/`-q` hides passing tests and section titles. A file also runs directly with `node <file>` and exits 1 on failure.
- **Fast tier**: `node test/unit/run.js --fast` runs only the tests listed in `test/unit/fast-tier.json` (a coverage-selected ~14% subset of the suite) and reports stale manifest entries; `npm run gen:fast-tier` regenerates the manifest from a full-suite coverage run (slow, refuses on any failing test). The fast tier is for local iteration only — `npm test`, CI and the pre-commit gate always run everything.
- **Timeouts**: `TEST_TIMEOUT_MS` fails one async test that does not settle (default 30000); `TEST_FILE_TIMEOUT_MS` stops a worker stuck on one file (default 300000).
- **Lint**: `npm run check`
- **Format**: `npm run format`
- **Build**: `npm run build`
- **Pre-commit gate**: `lefthook run pre-commit && npm test`

## Architecture

The compiler pipeline lives in `src/` and flows strictly downward: `index.js` (CLI entry) → `cli/` (`cli-core.js` and the dev server, test runner, asset, vendor, PWA and minifier modules) → `compiler.js` (with `link/` for source maps, WASM unit linking and the Go-source stdlib) → `lexer/` / `parser/` → `typechecker/` → `lower/` → `backend/` (`backend/js/`, `backend/wasm/`, with `backend/shared/` for code both use). `parser/`, `typechecker/`, `lower/`, and `backend/js/` split concerns across declarations, types, statements, and expressions. The WebAssembly backend in `backend/wasm/` includes generics monomorphisation (`monomorph.js`), the module emitter (`module-emitter.js`), a dependency-free binary encoder (`encode.js`), Binaryen optimizer wrapper (`optimize.js`), WAT emitter (`wat.js`), and runtime boundary facade generator (`boundary.js`). Standard library type knowledge lives in `typechecker/stdlib/`, package resolution in `resolver.js`, and `.d.ts` support in `dts-parser.js`. Tests live in `test/unit/` (organized by domain: `language/`, `types/`, `builtins/`, `compiler/`, `cli/`, `wasm/`; `run.js` discovers every `*.test.js`), `test/e2e/` (Playwright specs) and `test/perf/` (benchmarks). Examples in `example/` (simple, preact, gom, templ, webgl, hybrid) serve as E2E fixtures and documentation.

## Core Rules & Anti-Patterns

- **Pipeline Stages:** Every language feature must touch Lexer → Parser → TypeChecker → Lowering → Backend (JS and/or WASM). Add the AST node, type-check it, lower it, emit code for it, and throw on unhandled kinds. Never skip a stage or use partial implementations.
- **Dual Targets:** Respect package targets (`//gofront:target js | wasm | both`). Packages targeted for `both` or `wasm` must obey strict numeric wrapping and WASM boundary rules.
- **Negative Tests Verify Messages:** Use `assertErrorContains(errors, "substring")` — never just `assert(errors.length > 0)`. Always write failing positive + negative tests first.
- **Never modify `src/index.js` for logic.** It is the CLI entry point only — business logic belongs in `cli-core.js` or deeper.
- **Never add runtime dependencies.** The compiler must remain zero-dependency; all stdlib support compiles to inline JS or WASM opcodes.
- **Follow-up bar:** Before logging an item in `plans/follow-ups.md` (or flagging it in review), check `docs/go-compatibility.md` (*What's not implemented* and *Semantic differences*). Documented no-runtime, JS-representation, and erased-JS-generic boundaries are known limitations, not bugs — do not log them as follow-ups. Only record regressions, realistic Go failures, or clean structural defects.
- **Never commit without `npm run check` passing.** This runs Biome lint, Sentrux quality gate, and GoFront type-checks on the examples.


