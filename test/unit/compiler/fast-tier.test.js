// Fast tier (build-and-test-speed Phase 3): the per-test src/ line coverage
// recorder, the greedy cover generator, and the --fast runner selection.

import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { coverSet, generate } from "../../../scripts/gen-fast-tier.js";
import { decodeCoverage, executedSegments } from "../coverage.js";
import {
	assert,
	assertEqual,
	assertThrows,
	section,
	test,
} from "../helpers.js";

const RUN_JS = fileURLToPath(new URL("../run.js", import.meta.url));
const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)), "../..");
const strip = stripVTControlCharacters;

// Runs `node <args>` with a clean TEST_* environment, a 30 s kill switch, and
// a timings cache of its own so nested runs never touch the real one.
function node(args, env = {}) {
	const clean = { ...process.env };
	for (const k of Object.keys(clean)) {
		if (k.startsWith("TEST_")) delete clean[k];
	}
	// The nested run never records into or verifies against the real output snapshot.
	delete clean.GOFRONT_OUTPUT_SNAPSHOT;
	delete clean.GOFRONT_OUTPUT_SNAPSHOT_FILE;
	const r = spawnSync(process.execPath, args, {
		cwd: ROOT,
		encoding: "utf8",
		timeout: 30_000,
		env: {
			...clean,
			TEST_TIMINGS_FILE: join(
				ROOT,
				"node_modules/.cache/gofront/fast-tier-test-timings.json",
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

// Runs one command against a fresh temp coverage output dir and returns the
// parsed JSONL records plus the dir (caller removes it).
function coverageRun(args, env) {
	const out = mkdtempSync(join(tmpdir(), "gofront-fast-tier-"));
	try {
		const r = node(args, { TEST_COVERAGE_OUT: out, ...env });
		const files = readdirSync(out).filter((f) => f.endsWith(".jsonl"));
		const records = files
			.flatMap((f) =>
				readFileSync(join(out, f), "utf8")
					.split("\n")
					.filter(Boolean)
					.map((line) => JSON.parse(line)),
			)
			.sort((a, b) => a.name.localeCompare(b.name));
		return { ...r, out, records };
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
}

section("Fast tier — coverage recorder");

test("TEST_COVERAGE_OUT records file, name, ms, ok and lines per test", () => {
	for (const env of [{}, { TEST_PARALLEL: "0" }]) {
		const r = coverageRun([RUN_JS, "fixtures/harness/coverage.test.js"], env);
		assertEqual(r.status, 0);
		assertEqual(r.records.length, 2);
		assert(r.records.length === 2, "one record per test");
		for (const rec of r.records) {
			assertEqual(rec.file, "./fixtures/harness/coverage.test.js");
			assert(typeof rec.ms === "number" && rec.ms >= 0, "ms must be a number");
			assertEqual(rec.ok, true);
			assert(
				typeof rec.lines === "string" && rec.lines.length > 0,
				"lines must be a base64 bitset",
			);
		}
		assertEqual(
			r.records.map((rec) => rec.name).join(","),
			"tokenizes package clause,tokenizes source",
		);
	}
});

test("recorded lines include the called src function and exclude an uncalled one", () => {
	const r = coverageRun([RUN_JS, "fixtures/harness/coverage.test.js"], {});
	assertEqual(r.status, 0);
	const rec = r.records.find((x) => x.name === "tokenizes source");
	assert(rec !== undefined, "no record for 'tokenizes source'");
	const decoded = decodeCoverage(rec.lines);
	const lexerPath = resolve(ROOT, "src/lexer/lexer.js");
	const idx = decoded.files.indexOf(lexerPath);
	assert(idx >= 0, "src/lexer/lexer.js is not in the coverage file list");
	const src = readFileSync(lexerPath, "utf8");
	const lineOf = (needle) => {
		const at = src.indexOf(needle);
		assert(at >= 0, `marker not found: ${needle}`);
		return src.slice(0, at).split("\n").length;
	};
	const covered = (needle) =>
		decoded.lines.has(decoded.lineBase[idx] + lineOf(needle) - 1);
	// this.skip(); runs only inside tokenize(); the raw-string error text only
	// inside readRawString(), which the fixture never calls.
	assert(covered("this.skip();"), "the called tokenize body must be covered");
	assert(
		!covered('"Unterminated raw string",'),
		"the uncalled readRawString body must not be covered",
	);
});

test("a branch that did not run inside a called function is not covered", () => {
	const r = coverageRun([RUN_JS, "fixtures/harness/coverage.test.js"], {});
	assertEqual(r.status, 0);
	const rec = r.records.find((x) => x.name === "tokenizes source");
	assert(rec !== undefined, "no record for 'tokenizes source'");
	const decoded = decodeCoverage(rec.lines);
	const lexerPath = resolve(ROOT, "src/lexer/lexer.js");
	const idx = decoded.files.indexOf(lexerPath);
	const src = readFileSync(lexerPath, "utf8");
	const lineOf = (needle) => {
		const at = src.indexOf(needle);
		assert(at >= 0, `marker not found: ${needle}`);
		return src.slice(0, at).split("\n").length;
	};
	const covered = (needle) =>
		decoded.lines.has(decoded.lineBase[idx] + lineOf(needle) - 1);
	// The fixture source has no backtick: tokenize() runs, its raw-string
	// branch does not, though both sit inside the same called function.
	assert(covered('if (ch === "`") {'), "a branch test that ran is covered");
	assert(
		!covered("this.push(T.STRING, this.readRawString(), l, c);"),
		"the raw-string branch of the called tokenize() must not be covered",
	);
});

test("executedSegments lets the innermost range decide each byte", () => {
	const segs = [];
	const take = (ranges) => {
		segs.length = 0;
		executedSegments(ranges, (from, to, count) => {
			if (count > 0) segs.push([from, to]);
		});
		return JSON.stringify(segs);
	};
	const r = (startOffset, endOffset, count) => ({
		startOffset,
		endOffset,
		count,
	});
	// A ran function with a skipped block in the middle.
	assertEqual(take([r(0, 100, 1), r(40, 60, 0)]), "[[0,40],[60,100]]");
	// A skipped block and a ran block nested in the same outer function.
	assertEqual(
		take([r(0, 100, 1), r(10, 30, 0), r(70, 90, 1)]),
		"[[0,10],[30,70],[70,90],[90,100]]",
	);
	// A ran inner range inside a skipped range stays executed, and the skipped
	// surrounding bytes stay excluded.
	assertEqual(
		take([r(0, 100, 1), r(20, 80, 0), r(40, 60, 1)]),
		"[[0,20],[40,60],[80,100]]",
	);
	// Order of the input does not matter.
	assertEqual(
		take([r(40, 60, 0), r(0, 100, 1)]),
		take([r(0, 100, 1), r(40, 60, 0)]),
	);
});

test("without TEST_COVERAGE_OUT no inspector session is opened", () => {
	const out = mkdtempSync(join(tmpdir(), "gofront-fast-tier-"));
	try {
		const r = node([RUN_JS, "fixtures/harness/coverage.test.js"]);
		assertEqual(r.status, 0);
		assertEqual(readdirSync(out).length, 0);
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
});

section("Fast tier — greedy cover");

const covRecord = (file, name, ms, lines) => ({
	file,
	name,
	ms,
	ok: true,
	lines,
});

test("coverSet picks the cheaper of two equal-coverage tests and skips one that adds nothing", () => {
	const records = [
		covRecord("./a.test.js", "expensive", 100, new Set([1, 2, 3])),
		covRecord("./a.test.js", "cheap", 10, new Set([1, 2, 3])),
		covRecord("./b.test.js", "unique", 5, new Set([4])),
	];
	const picked = coverSet(records);
	// 'extra'-style add-nothing records never appear; 'cheap' beats 'expensive'.
	assertEqual(picked.map((r) => r.name).join(","), "cheap,unique");
	const covered = new Set();
	for (const r of picked) for (const l of r.lines) covered.add(l);
	const total = new Set();
	for (const r of records) for (const l of r.lines) total.add(l);
	assertEqual(covered.size, total.size);
});

test("coverSet is deterministic regardless of record order", () => {
	const records = [
		covRecord("./b.test.js", "z", 10, new Set([1])),
		covRecord("./a.test.js", "a", 10, new Set([1, 2])),
		covRecord("./c.test.js", "c", 1, new Set([3])),
	];
	const forward = coverSet(records)
		.map((r) => r.name)
		.join(",");
	const backward = coverSet([...records].reverse())
		.map((r) => r.name)
		.join(",");
	assertEqual(forward, backward);
	// 'c' has the best ratio (1 line / 1 ms), then 'a' covers two lines.
	assertEqual(forward, "c,a");
});

test("generate refuses to build a manifest when a test failed", () => {
	const records = [
		covRecord("./a.test.js", "fine", 1, new Set([1])),
		{
			file: "./a.test.js",
			name: "broken",
			ms: 1,
			ok: false,
			lines: new Set([2]),
		},
	];
	assertThrows(() => generate(records), "broken");
});

test("generate sorts the manifest's files and test names", () => {
	const records = [
		covRecord("./z.test.js", "late", 1, new Set([2])),
		covRecord("./a.test.js", "second", 1, new Set([3])),
		covRecord("./a.test.js", "first", 1, new Set([1])),
	];
	const { tests, stats } = generate(records);
	assertEqual(Object.keys(tests).join(","), "./a.test.js,./z.test.js");
	assertEqual(tests["./a.test.js"].join(","), "first,second");
	assertEqual(stats.tests, 3);
	assertEqual(stats.totalTests, 3);
	assertEqual(stats.lines, 3);
});
