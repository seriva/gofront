// GoFront test suite — the Node and Go toolchain gates
//
// The toolchain policy: `engines.node` is the floor for compiling and for
// JavaScript output, WebAssembly builds need the Node whose V8 loads the
// backend's exception handling, CI runs that line with the LTS default, every
// job installs from the lockfile, and the Go-backed tests fail loudly when CI
// hides a missing Go toolchain.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_WASM_NODE_MAJOR } from "../../../src/compiler.js";
import {
	assert,
	assertContains,
	assertEqual,
	ROOT,
	section,
	test,
	withTempDir,
} from "../helpers.js";

const CI_PATH = join(ROOT, ".github", "workflows", "ci.yml");
const FUZZ_PATH = join(ROOT, ".github", "workflows", "fuzz.yml");
const RUN_JS = join(ROOT, "test", "unit", "run.js");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));

// ── Minimal semver range check (the compiler has no dependencies) ──

function parseVersion(v) {
	const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(v);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function cmpVersion(a, b) {
	for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
	return 0;
}

// One comparator (`>=22.13.0`, `>2.0.0`, `=1.2.3`, a bare version).
function satisfiesComparator(version, comparator) {
	const v = parseVersion(version);
	if (!v) throw new Error(`cannot parse version ${version}`);
	const m = /^(>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+)*)$/.exec(comparator);
	if (!m) throw new Error(`cannot parse comparator ${comparator}`);
	const target = parseVersion(m[2]);
	if (!target) throw new Error(`cannot parse version in ${comparator}`);
	const c = cmpVersion(v, target);
	switch (m[1]) {
		case ">=":
			return c >= 0;
		case "<=":
			return c <= 0;
		case ">":
			return c > 0;
		case "<":
			return c < 0;
		case "=":
			return c === 0;
		default:
			// A bare version is an exact match on major.minor.patch.
			return c === 0;
	}
}

// A range is `||`-joined clauses of space-separated (AND) comparators.
function satisfiesRange(version, range) {
	return range.split("||").some((clause) =>
		clause
			.trim()
			.split(/\s+/)
			.filter(Boolean)
			.every((cmp) => satisfiesComparator(version, cmp)),
	);
}

// The lowest version a `>=` range accepts, as `major.minor`.
function enginesMinimum(range) {
	const m = />=\s*v?(\d+\.\d+)/.exec(range);
	return m ? m[1] : null;
}

// ── Workflow parsing (line-based; the workflows are ours) ──

// The body of one job of a workflow file: from `  <name>:` up to the next
// two-space-indented key.
function jobSource(text, name) {
	const lines = text.split("\n");
	const start = lines.indexOf(`  ${name}:`);
	assert(start !== -1, `no job ${name}`);
	const body = [];
	for (let i = start + 1; i < lines.length; i++) {
		if (/^ {2}\S/.test(lines[i])) break; // the next job (or a top-level key)
		body.push(lines[i]);
	}
	return body.join("\n");
}

// The `node-version` a job pins, quotes stripped (`26.x`, `22.13`).
function nodeVersionOf(jobText) {
	const m = /node-version:\s*["']?([\d.]+x?)["']?/.exec(jobText);
	return m ? m[1] : null;
}

section("toolchain — engines floor");

test("engines.node accepts 22.13.0 and rejects 22.12.0 and 20.19.0", () => {
	const range = PKG.engines.node;
	assert(
		satisfiesRange("22.13.0", range),
		`22.13.0 must satisfy engines.node ${range}`,
	);
	assert(
		!satisfiesRange("22.12.0", range),
		`22.12.0 must not satisfy engines.node ${range}`,
	);
	assert(
		!satisfiesRange("20.19.0", range),
		`20.19.0 must not satisfy engines.node ${range}`,
	);
	assertContains(range, "22.13");
});

section("toolchain — CI jobs");

test("the test job runs a Node at least the WASM floor needs", () => {
	const ci = readFileSync(CI_PATH, "utf8");
	const pinned = nodeVersionOf(jobSource(ci, "test"));
	assert(pinned, "the test job pins no node-version");
	const major = Number.parseInt(pinned, 10);
	assert(
		major >= MIN_WASM_NODE_MAJOR,
		`the test job runs Node ${pinned}, below the WASM floor ${MIN_WASM_NODE_MAJOR}`,
	);
});

test("every job installs dependencies with the lockfile", () => {
	const ci = readFileSync(CI_PATH, "utf8");
	assert(
		!/run: npm install\b/.test(ci),
		"a job still runs the unlocked `npm install`",
	);
	for (const job of ["test", "publish", "build-pages", "node-floor"]) {
		assert(
			/run: npm ci\b/.test(jobSource(ci, job)),
			`the ${job} job does not run \`npm ci\``,
		);
	}
});

test("the test job smoke-tests the tarball after the unit tests", () => {
	const ci = readFileSync(CI_PATH, "utf8");
	const job = jobSource(ci, "test");
	const testsAt = job.indexOf("run: npm test && npm run test:e2e");
	const packAt = job.indexOf("run: npm run test:pack");
	assert(
		testsAt !== -1 && packAt !== -1 && testsAt < packAt,
		"the test job does not run `npm run test:pack` after the unit tests",
	);
	assertEqual(
		PKG.scripts["test:pack"],
		"node scripts/pack-smoke.js",
		"package.json has no test:pack script",
	);
});

test("the node-floor job pins the engines minimum and runs the pack smoke", () => {
	const ci = readFileSync(CI_PATH, "utf8");
	const job = jobSource(ci, "node-floor");
	const pinned = nodeVersionOf(job);
	assert(pinned, "the node-floor job pins no node-version");
	const minimum = enginesMinimum(PKG.engines.node);
	assert(
		minimum,
		`engines.node ${PKG.engines.node} has no >= minimum to pin against`,
	);
	assert(
		pinned === minimum,
		`the node-floor job pins ${pinned}, the engines minimum is ${minimum}`,
	);
	assert(
		/run: npm run test:pack\b/.test(job),
		"the node-floor job does not run `npm run test:pack`",
	);
});

section("toolchain — the Go-backed tests fail when the toolchain is hidden");

// One run of the checkfuzz tests on a PATH with no `go` in it: the Go-backed
// tests cannot register, so `GOFRONT_REQUIRE_GO=1` must fail the run and
// naming the toolchain, while the plain run passes as it always did.
function runCheckfuzzTestsWithoutGo(env) {
	return withTempDir({}, (dir) => {
		const childEnv = { ...process.env, PATH: dir, ...env };
		// The nested run never records into or verifies against the real output snapshot.
		delete childEnv.GOFRONT_OUTPUT_SNAPSHOT;
		delete childEnv.GOFRONT_OUTPUT_SNAPSHOT_FILE;
		return spawnSync(process.execPath, [RUN_JS, "cli/checkfuzz.test.js"], {
			encoding: "utf8",
			timeout: 120_000,
			env: childEnv,
		});
	});
}

test("GOFRONT_REQUIRE_GO=1 fails the run when the Go toolchain is missing", () => {
	const r = runCheckfuzzTestsWithoutGo({ GOFRONT_REQUIRE_GO: "1" });
	assertEqual(r.status, 1, r.stderr);
	assertContains(r.stdout + r.stderr, "Go toolchain required");
});

test("without the variable the run passes when Go is missing, as it always did", () => {
	const r = runCheckfuzzTestsWithoutGo({ GOFRONT_REQUIRE_GO: "" });
	assertEqual(r.status, 0, r.stderr);
});

section("toolchain — the nightly fuzz workflow");

test("fuzz.yml runs nightly, on demand, and on fuzz-touching PRs", () => {
	const text = readFileSync(FUZZ_PATH, "utf8");
	assert(
		/schedule:\n\s+- cron:/.test(text),
		"the schedule trigger has no cron",
	);
	assert(/^\s+workflow_dispatch:/m.test(text), "no workflow_dispatch trigger");
	const paths = /pull_request:\n\s+paths:\n((?:\s+- .+\n)+)/.exec(text);
	assert(paths, "no pull_request trigger limited to paths");
	assert(
		paths[1].includes(".github/workflows/fuzz.yml"),
		"the PR trigger does not cover the workflow itself",
	);
	assert(
		paths[1].includes("test/fuzz/**"),
		"the PR trigger does not cover the fuzz tooling",
	);
});

test("fuzz.yml installs Go and runs every fuzzer against the baseline", () => {
	const text = readFileSync(FUZZ_PATH, "utf8");
	assert(
		text.includes("go-version-file: test/fuzz/gocheck/go.mod"),
		"Go is not installed from the gocheck module",
	);
	assert(/run: npm ci\b/.test(text), "the job does not run `npm ci`");
	assert(text.includes("npm run fuzz:check"), "fuzz:check does not run");
	assert(
		text.includes("npm run conformance:go"),
		"conformance:go does not run",
	);
	for (const mode of ["order", "stores", "arith"]) {
		assert(
			text.includes(`npm run fuzz -- --mode ${mode}`),
			`the fuzzer does not run --mode ${mode}`,
		);
		assert(
			new RegExp(
				`if: github\\.event_name != 'pull_request'\\n\\s+run: npm run fuzz -- --mode ${mode}\\b`,
			).test(text),
			`--mode ${mode} is not scoped to the nightly runs (a random-seed finding must not block a PR)`,
		);
	}
	assert(
		/if: failure\(\)/.test(text),
		"the shrunk repros are not uploaded when a run fails",
	);
});
