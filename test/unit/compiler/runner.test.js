// GoFront test suite — test discovery in test/unit/discover.js and the
// runner's filtering, timeouts and reporting

import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import {
	assertHeaviestPresent,
	discoverTestFiles,
	HEAVIEST_TEST_FILES,
	mergeTimings,
	readTimings,
	scheduleOrder,
	TEST_FILES,
} from "../discover.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertThrows,
	DEFAULT_FILE_TIMEOUT_MS,
	DEFAULT_TEST_TIMEOUT_MS,
	FIXTURES,
	fileTimeoutMs,
	ROOT,
	section,
	test,
	testTimeoutMs,
	withTempDir,
} from "../helpers.js";

section("Test runner — discovery");

test("TEST_FILES is every *.test.js under test/unit, sorted, without fixtures", () => {
	const found = execFileSync(
		"find",
		["test/unit", "-name", "*.test.js", "-not", "-path", "*/fixtures/*"],
		{ cwd: ROOT, encoding: "utf8" },
	)
		.split("\n")
		.filter(Boolean)
		.map((p) => `./${p.slice("test/unit/".length)}`)
		.sort();
	assertEqual(TEST_FILES.join("\n"), found.join("\n"));
});

test("discoverTestFiles walks nested directories and skips fixtures", () => {
	withTempDir((dir) => {
		for (const sub of ["b", "a/deep", "fixtures", "a/fixtures"]) {
			mkdirSync(join(dir, sub), { recursive: true });
		}
		for (const f of [
			"b/two.test.js",
			"a/deep/one.test.js",
			"a/zero.test.js",
			"a/helper.js",
			"fixtures/skipped.test.js",
			"a/fixtures/skipped.test.js",
		]) {
			writeFileSync(join(dir, f), "");
		}
		assertEqual(
			discoverTestFiles(dir).join(","),
			"./a/deep/one.test.js,./a/zero.test.js,./b/two.test.js",
		);
	});
});

test("discoverTestFiles sorts what the file system lists in any order", () => {
	withTempDir(
		{
			"a/one.test.js": "",
			"a/two.test.js": "",
			"b/three.test.js": "",
			"c.test.js": "",
		},
		(dir) => {
			const reversed = (p, o) =>
				readdirSync(p, o).sort((x, y) => (x.name < y.name ? 1 : -1));
			assertEqual(
				discoverTestFiles(dir, reversed).join(","),
				"./a/one.test.js,./a/two.test.js,./b/three.test.js,./c.test.js",
			);
		},
	);
});

section("Test runner — scheduling hint");

test("every HEAVIEST_TEST_FILES entry is a discovered test file", () => {
	for (const f of HEAVIEST_TEST_FILES) {
		assert(TEST_FILES.includes(f), `${f} is not in TEST_FILES`);
	}
});

test("a missing heaviest entry throws at startup", () => {
	assertThrows(
		() =>
			assertHeaviestPresent(["./a.test.js"], ["./a.test.js", "./gone.test.js"]),
		"HEAVIEST_TEST_FILES entry not found: ./gone.test.js",
	);
	assertHeaviestPresent(["./a.test.js"], ["./a.test.js"]);
});

test("scheduleOrder starts recorded files slowest first, then hinted, then the rest", () => {
	const files = ["./a.js", "./b.js", "./c.js", "./d.js", "./e.js", "./f.js"];
	const order = scheduleOrder(files, ["./e.js", "./d.js", "./gone.js"], {
		"./b.js": 5,
		"./f.js": 50,
		"./d.js": 20,
		"./stale.js": 999,
	});
	assertEqual(order.join(","), "./f.js,./d.js,./b.js,./e.js,./a.js,./c.js");
	assertEqual(
		scheduleOrder(files, ["./e.js", "./d.js"], {}).join(","),
		"./e.js,./d.js,./a.js,./b.js,./c.js,./f.js",
	);
});

test("a missing or corrupt timings cache yields the static order", () => {
	withTempDir({ "bad.json": "{nope", "list.json": "[1]" }, (dir) => {
		assertEqual(Object.keys(readTimings(join(dir, "missing.json"))).length, 0);
		assertEqual(Object.keys(readTimings(join(dir, "bad.json"))).length, 0);
		assertEqual(Object.keys(readTimings(join(dir, "list.json"))).length, 0);
		const files = ["./a.js", "./b.js"];
		assertEqual(
			scheduleOrder(
				files,
				["./b.js"],
				readTimings(join(dir, "bad.json")),
			).join(),
			"./b.js,./a.js",
		);
	});
});

test("mergeTimings keeps earlier entries and leaves no temp file", () => {
	withTempDir((dir) => {
		const path = join(dir, "sub", "t.json");
		mergeTimings({ "./a.js": 1, "./b.js": 2 }, path);
		mergeTimings({ "./b.js": 9, "./c.js": 3 }, path);
		assertEqual(
			JSON.stringify(readTimings(path)),
			JSON.stringify({ "./a.js": 1, "./b.js": 9, "./c.js": 3 }),
		);
		assertEqual(readdirSync(join(dir, "sub")).join(), "t.json");
	});
});

section("Test runner — filtering, timeouts and reporting");

const RUN_JS = fileURLToPath(new URL("../run.js", import.meta.url));
const HARNESS = join(FIXTURES, "harness");
const strip = stripVTControlCharacters;

// Runs `node <args>` with a clean TEST_* environment and a 30 s kill switch.
// Nested runs record into their own cache, never the real one.
function node(args, env = {}) {
	const clean = { ...process.env };
	for (const k of Object.keys(clean)) {
		if (k.startsWith("TEST_")) delete clean[k];
	}
	const r = spawnSync(process.execPath, args, {
		cwd: ROOT,
		encoding: "utf8",
		timeout: 30_000,
		env: {
			...clean,
			TEST_TIMINGS_FILE: join(
				ROOT,
				"node_modules/.cache/gofront/runner-test-timings.json",
			),
			...env,
		},
	});
	return {
		status: r.status,
		out: strip(r.stdout ?? ""),
		err: strip(r.stderr ?? ""),
	};
}

const count = (text, needle) => text.split(needle).length - 1;

test("a file argument runs only that file", () => {
	const r = node([RUN_JS, "fixtures/harness/pass.test.js"]);
	assertEqual(r.status, 0);
	assertContains(r.out, "alpha passes");
	assertContains(r.out, "2 tests: 2 passed");
	assert(!r.out.includes("gamma"), "fail.test.js must not run");
});

test("file arguments resolve from the cwd as well as test/unit", () => {
	const r = node([RUN_JS, "test/unit/fixtures/harness/pass.test.js"]);
	assertEqual(r.status, 0);
	assertContains(r.out, "2 tests: 2 passed");
});

test("an unknown file argument exits 2", () => {
	const r = node([RUN_JS, "fixtures/harness/nope.test.js"]);
	assertEqual(r.status, 2);
	assertContains(r.err, "test file not found: fixtures/harness/nope.test.js");
});

test("--grep and TEST_GREP run only matching tests and count the rest as skipped", () => {
	const file = "fixtures/harness/pass.test.js";
	for (const r of [
		node([RUN_JS, "--grep", "alpha", file]),
		node([RUN_JS, file], { TEST_GREP: "alpha" }),
	]) {
		assertEqual(r.status, 0);
		assertContains(r.out, "alpha passes");
		assert(!r.out.includes("beta passes"), "beta must be skipped");
		assertContains(r.out, "1 tests: 1 passed, 1 skipped");
	}
});

test("a filter that matches nothing exits 1", () => {
	const r = node([
		RUN_JS,
		"--grep",
		"zzz-no-such-test",
		"fixtures/harness/pass.test.js",
	]);
	assertEqual(r.status, 1);
	assertContains(r.err, "no tests matched zzz-no-such-test");
});

test("the failure summary names the file, in parallel and sequential mode", () => {
	for (const env of [{}, { TEST_PARALLEL: "0" }]) {
		const r = node([RUN_JS, "fixtures/harness/fail.test.js"], env);
		assertEqual(r.status, 1);
		assertContains(
			r.out,
			"  • fixtures/harness/fail.test.js › delta fails on purpose",
		);
	}
});

test("a hung async test fails after TEST_TIMEOUT_MS and the rest still report", () => {
	const r = node([RUN_JS, "fixtures/harness/hang-async.test.js"], {
		TEST_TIMEOUT_MS: "200",
	});
	assertEqual(r.status, 1);
	assertContains(r.out, "✓ still reports");
	assertContains(r.out, "timed out after 200ms");
	assertContains(r.out, "› async hangs");
});

test("async tests in one file never overlap and keep registration order", () => {
	for (const env of [{}, { TEST_PARALLEL: "0" }]) {
		const r = node([RUN_JS, "fixtures/harness/async-order.test.js"], env);
		assertEqual(r.status, 0);
		assertContains(r.out, "3 tests: 3 passed");
		const at = (n) => r.out.indexOf(n);
		assert(
			at("async one") < at("sync between") &&
				at("sync between") < at("async two"),
			"output must follow registration order",
		);
	}
});

test("a hung async test times out without taking the next one with it", () => {
	for (const env of [{}, { TEST_PARALLEL: "0" }]) {
		const r = node([RUN_JS, "fixtures/harness/hang-async.test.js"], {
			...env,
			TEST_TIMEOUT_MS: "200",
		});
		assertEqual(r.status, 1);
		assertContains(r.out, "✓ still reports");
		assertContains(r.out, "1 passed, 1 failed");
	}
});

test("each timeout starts when its test starts, not at registration", () => {
	for (const env of [{}, { TEST_PARALLEL: "0" }]) {
		const r = node([RUN_JS, "fixtures/harness/busy-async.test.js"], {
			...env,
			TEST_TIMEOUT_MS: "200",
		});
		assertEqual(r.status, 0);
		assertContains(r.out, "2 tests: 2 passed");
	}
});

test("timeouts default to 30 s per test and 300 s per file, and env overrides win", () => {
	const saved = {
		t: process.env.TEST_TIMEOUT_MS,
		f: process.env.TEST_FILE_TIMEOUT_MS,
	};
	const restore = (k, v) => {
		if (v === undefined) delete process.env[k];
		else process.env[k] = v;
	};
	try {
		delete process.env.TEST_TIMEOUT_MS;
		delete process.env.TEST_FILE_TIMEOUT_MS;
		assertEqual(DEFAULT_TEST_TIMEOUT_MS, 30_000);
		assertEqual(DEFAULT_FILE_TIMEOUT_MS, 300_000);
		assertEqual(testTimeoutMs(), 30_000);
		assertEqual(fileTimeoutMs(), 300_000);
		process.env.TEST_TIMEOUT_MS = "123";
		process.env.TEST_FILE_TIMEOUT_MS = "456";
		assertEqual(testTimeoutMs(), 123);
		assertEqual(fileTimeoutMs(), 456);
	} finally {
		restore("TEST_TIMEOUT_MS", saved.t);
		restore("TEST_FILE_TIMEOUT_MS", saved.f);
	}
});

test("a parallel run records file durations, a --grep run does not", () => {
	withTempDir((dir) => {
		const cache = join(dir, "timings.json");
		const files = [
			"fixtures/harness/pass.test.js",
			"fixtures/harness/async-order.test.js",
		];
		const r = node([RUN_JS, "--grep", "alpha", ...files], {
			TEST_TIMINGS_FILE: cache,
		});
		assertEqual(r.status, 0);
		assertEqual(Object.keys(readTimings(cache)).length, 0);
		assertEqual(
			node([RUN_JS, ...files], { TEST_TIMINGS_FILE: cache }).status,
			0,
		);
		const timings = JSON.parse(readFileSync(cache, "utf8"));
		for (const f of files) {
			assert(timings[`./${f}`] >= 0, `no duration recorded for ${f}`);
		}
	});
});

test("--quiet and -q hide passes and sections but keep the summary", () => {
	for (const flag of ["--quiet", "-q"]) {
		for (const env of [{}, { TEST_PARALLEL: "0" }]) {
			const r = node([RUN_JS, flag, "fixtures/harness/pass.test.js"], env);
			assertEqual(r.status, 0);
			assert(!r.out.includes("✓"), "passing tests must stay hidden");
			assert(!r.out.includes("harness pass"), "section title must stay hidden");
			assertContains(r.out, "2 tests: 2 passed");
		}
	}
});

test("--quiet and -q print each failing test and the summary", () => {
	for (const flag of ["--quiet", "-q"]) {
		for (const env of [{}, { TEST_PARALLEL: "0" }]) {
			const r = node([RUN_JS, flag, "fixtures/harness/fail.test.js"], env);
			assertEqual(r.status, 1);
			assert(!r.out.includes("✓"), "passing tests must stay hidden");
			assertContains(r.out, "✗ delta fails on purpose");
			assertContains(
				r.out,
				"  • fixtures/harness/fail.test.js › delta fails on purpose",
			);
		}
	}
});

test("a file stuck in a sync loop is reported as timed out after TEST_FILE_TIMEOUT_MS", () => {
	const r = node([RUN_JS, "fixtures/harness/hang-sync.test.js"], {
		TEST_FILE_TIMEOUT_MS: "1000",
		HARNESS_HANG: "1",
	});
	assertEqual(r.status, 1);
	assertContains(r.out, "  • fixtures/harness/hang-sync.test.js › timed out");
});

test("a failing file run directly exits 1 and prints the summary once", () => {
	for (const f of ["fail", "fail-footer", "fail-bare"]) {
		const r = node([join(HARNESS, `${f}.test.js`)]);
		assertEqual(r.status, 1);
		assertEqual(count(r.out, " tests: "), 1);
		assertContains(r.out, "Failed tests:");
	}
});

test("a passing file run directly exits 0", () => {
	const r = node([join(HARNESS, "pass.test.js")]);
	assertEqual(r.status, 0);
	assertEqual(count(r.out, " tests: "), 1);
});

test("run.js prints one summary in sequential mode", () => {
	const r = node([RUN_JS, "fixtures/harness/fail.test.js"], {
		TEST_PARALLEL: "0",
	});
	assertEqual(count(r.out, " tests: "), 1);
});

test("a script that imports the helpers but never calls test() stays silent", () => {
	const r = node([join(HARNESS, "import-only.js")]);
	assertEqual(r.status, 0);
	assertEqual(r.out, "compiled with 0 errors\n");
});

section("Test runner — fast tier selection");

// A manifest in the committed shape (`tests`: file → test names).
const manifest = (tests) => JSON.stringify({ tests });

test("--fast selection runs exactly the manifest's tests and reports stale entries", () => {
	const m = manifest({
		"./fixtures/harness/pass.test.js": ["alpha passes", "gone away"],
	});
	for (const env of [{}, { TEST_PARALLEL: "0" }]) {
		withTempDir({ "manifest.json": m }, (dir) => {
			const r = node([RUN_JS, "fixtures/harness/pass.test.js"], {
				TEST_SELECT: join(dir, "manifest.json"),
				...env,
			});
			assertEqual(r.status, 0);
			assertContains(r.out, "alpha passes");
			assert(!r.out.includes("beta passes"), "unlisted tests must be skipped");
			assertContains(r.out, "1 tests: 1 passed, 1 skipped");
			assertContains(r.out, "1 stale manifest entries");
		});
	}
});

test("--fast selection skips every test of a file the manifest does not list", () => {
	withTempDir({ "manifest.json": manifest({}) }, (dir) => {
		const r = node([RUN_JS, "fixtures/harness/pass.test.js"], {
			TEST_SELECT: join(dir, "manifest.json"),
		});
		assertEqual(r.status, 0);
		assertContains(r.out, "0 tests: 0 passed, 2 skipped");
		assertContains(r.out, "0 stale manifest entries");
	});
});

test("--fast with explicit files counts only those files' entries as stale", () => {
	const m = manifest({
		"./fixtures/harness/pass.test.js": ["alpha passes"],
		"./fixtures/harness/fail.test.js": ["listed but never scheduled"],
	});
	withTempDir({ "manifest.json": m }, (dir) => {
		const r = node([RUN_JS, "fixtures/harness/pass.test.js"], {
			TEST_SELECT: join(dir, "manifest.json"),
		});
		assertEqual(r.status, 0);
		assertContains(r.out, "0 stale manifest entries");
	});
});

test("an unreadable TEST_SELECT manifest is a usage error", () => {
	const r = node([RUN_JS, "fixtures/harness/pass.test.js"], {
		TEST_SELECT: join(HARNESS, "no-such-manifest.json"),
	});
	assertEqual(r.status, 2);
	assertContains(r.err, "cannot read fast-tier manifest");
});
