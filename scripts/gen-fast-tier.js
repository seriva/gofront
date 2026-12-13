// scripts/gen-fast-tier.js — `npm run gen:fast-tier`
//
// Runs the full unit suite under the per-test coverage recorder (Task 3.1),
// refuses to write when any test failed, picks a lazy-greedy cover by new
// lines per ms, and writes test/unit/fast-tier.json — the manifest
// `node test/unit/run.js --fast` selects from.  The fast tier never replaces
// the full suite: `npm test`, CI and the pre-commit gate keep running
// everything.
//
// The measurement run is ~3× slower than a plain suite (precise coverage
// instrumentation), so the generator gives its own run generous timeouts;
// those knobs bound the measurement run only, never a gate run.

import { execFileSync, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { decodeCoverage } from "../test/unit/coverage.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MANIFEST_PATH = join(ROOT, "test/unit/fast-tier.json");

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byFileThenName = (a, b) => cmp(a.file, b.file) || cmp(a.name, b.name);

// Counts the lines of `lines` not yet set in the flat-line-index bitset `bits`.
function countFresh(lines, bits) {
	let fresh = 0;
	for (let k = 0; k < lines.length; k++) {
		const l = lines[k];
		if ((bits[l >> 3] & (1 << (l & 7))) === 0) fresh++;
	}
	return fresh;
}

// Sets every line of `lines` in `bits`; returns how many were newly set.
function markCovered(lines, bits) {
	let added = 0;
	for (let k = 0; k < lines.length; k++) {
		const l = lines[k];
		if ((bits[l >> 3] & (1 << (l & 7))) === 0) {
			bits[l >> 3] |= 1 << (l & 7);
			added++;
		}
	}
	return added;
}

// Index of the record with the most new lines per ms among the candidates
// that can still win; -1 when no candidate adds a line.
function pickBest(linesOf, staticScore, msOf, order, taken, covered) {
	let bestIdx = -1;
	let bestScore = -1;
	for (const i of order) {
		if (taken[i]) continue;
		if (staticScore[i] <= bestScore) break;
		const fresh = countFresh(linesOf[i], covered);
		if (fresh === 0) continue;
		const score = fresh / msOf[i];
		if (score > bestScore) {
			bestScore = score;
			bestIdx = i;
		}
	}
	return bestIdx;
}

// Lazy greedy cover: repeatedly pick the record with the most new lines per
// ms until every line some record covers is covered.  Records add nothing
// once their lines are all covered and are never picked.
//
// Candidates are scanned in static-ratio (all lines / ms) order — an upper
// bound on their fresh ratio at any step — and the scan breaks once a
// candidate's bound cannot beat the running best, so later candidates (all
// with a lower bound) cannot win either.  The pick is therefore the same
// exact greedy pick an unpruned scan would make; ratios tie to the earlier
// record in (file, name) order, so the same records always yield the same
// cover.
export function coverSet(records) {
	const sorted = [...records].sort(byFileThenName);
	const linesOf = sorted.map((r) => Int32Array.from(r.lines));
	let maxLine = -1;
	for (const lines of linesOf)
		for (const l of lines) if (l > maxLine) maxLine = l;
	const words = Math.ceil((maxLine + 1) / 8);
	// The union of every line some record covers.
	const union = new Uint8Array(words);
	let unionCount = 0;
	for (const lines of linesOf) unionCount += markCovered(lines, union);
	const covered = new Uint8Array(words);
	const taken = new Uint8Array(sorted.length);
	const staticScore = sorted.map(
		(r, i) => linesOf[i].length / Math.max(r.ms, 0.001),
	);
	const msOf = sorted.map((r) => Math.max(r.ms, 0.001));
	const order = sorted
		.map((_, i) => i)
		.sort((a, b) => staticScore[b] - staticScore[a] || a - b);
	const picked = [];
	let coveredCount = 0;
	while (coveredCount < unionCount) {
		const best = pickBest(linesOf, staticScore, msOf, order, taken, covered);
		if (best === -1) throw new Error("coverSet: no record adds new lines");
		taken[best] = 1;
		picked.push(sorted[best]);
		coveredCount += markCovered(linesOf[best], covered);
	}
	return picked;
}

// The manifest's sorted `tests` map: file → sorted test names.
function testsByFile(picked) {
	const byFile = new Map();
	for (const r of picked) {
		if (!byFile.has(r.file)) byFile.set(r.file, []);
		byFile.get(r.file).push(r.name);
	}
	const tests = {};
	for (const file of [...byFile.keys()].sort())
		tests[file] = byFile.get(file).sort();
	return tests;
}

// Builds the manifest object from decoded records (`lines` are flat line
// indices).  Refuses when any record has `ok: false`, so a failing suite
// never produces a manifest.
export function generate(records) {
	const failed = records.filter((r) => !r.ok);
	if (failed.length > 0) {
		const named = failed
			.slice(0, 5)
			.map((r) => `${r.file} › ${r.name}`)
			.join(", ");
		throw new Error(
			`refusing to write ${MANIFEST_PATH}: ${failed.length} failing test(s): ${named}${failed.length > 5 ? ", …" : ""}`,
		);
	}
	const picked = coverSet(records);
	const tests = testsByFile(picked);
	const totalMs = records.reduce((sum, r) => sum + r.ms, 0);
	const pickedMs = picked.reduce((sum, r) => sum + r.ms, 0);
	const totalLines = new Set();
	for (const r of records) for (const l of r.lines) totalLines.add(l);
	const share = (n, d) => (d > 0 ? Math.round((n / d) * 10000) / 10000 : 0);
	return {
		tests,
		stats: {
			files: Object.keys(tests).length,
			tests: picked.length,
			totalTests: records.length,
			testShare: share(picked.length, records.length),
			timeShare: share(pickedMs, totalMs),
			lines: totalLines.size,
		},
	};
}

// Every record in the JSONL files the suite wrote under `dir`.  Passing
// records carry their decoded line indices as an Int32Array; failing ones
// carry no lines and make `generate` refuse.
function collectRecords(dir) {
	const records = [];
	for (const f of readdirSync(dir)
		.filter((x) => x.endsWith(".jsonl"))
		.sort()) {
		for (const line of readFileSync(join(dir, f), "utf8").split("\n")) {
			if (!line.trim()) continue;
			const rec = JSON.parse(line);
			records.push(
				rec.ok
					? {
							file: rec.file,
							name: rec.name,
							ms: rec.ms,
							ok: true,
							lines: Int32Array.from(decodeCoverage(rec.lines).lines),
						}
					: {
							file: rec.file,
							name: rec.name,
							ms: rec.ms,
							ok: false,
							lines: [],
						},
			);
		}
	}
	return records;
}

function main() {
	const out = mkdtempSync(join(tmpdir(), "gofront-fast-tier-"));
	try {
		const env = { ...process.env };
		for (const k of Object.keys(env)) if (k.startsWith("TEST_")) delete env[k];
		env.TEST_COVERAGE_OUT = out;
		env.TEST_TIMINGS_FILE = join(out, "timings.json");
		// The recorder makes the suite ~3× slower; a plain-suite timeout would
		// fail tests that only the measurement run slows down.
		env.TEST_TIMEOUT_MS = "300000";
		env.TEST_FILE_TIMEOUT_MS = "900000";
		console.log("Running the full unit suite under the coverage recorder…");
		const run = spawnSync(
			process.execPath,
			[join(ROOT, "test/unit/run.js"), "--quiet"],
			{ cwd: ROOT, env, stdio: "inherit" },
		);
		if (run.status !== 0) {
			throw new Error(
				`suite run failed (exit ${run.status}); manifest not written`,
			);
		}
		const records = collectRecords(out);
		if (records.length === 0) {
			throw new Error(
				"the coverage run recorded no tests; manifest not written",
			);
		}
		const { tests, stats } = generate(records);
		const commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
			cwd: ROOT,
			encoding: "utf8",
		}).trim();
		const manifest = {
			generated: new Date().toISOString(),
			commit,
			tests,
			stats,
		};
		writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, "\t")}\n`);
		const biome = join(ROOT, "node_modules/.bin/biome");
		if (existsSync(biome)) {
			execFileSync(biome, ["format", "--write", MANIFEST_PATH], {
				cwd: ROOT,
				stdio: "pipe",
			});
		}
		console.log(`\nWrote ${MANIFEST_PATH}`);
		console.log(
			`  ${stats.tests}/${stats.totalTests} tests (${(stats.testShare * 100).toFixed(1)}%), ` +
				`${(stats.timeShare * 100).toFixed(1)}% of recorded time, ` +
				`${stats.lines} src lines covered`,
		);
	} finally {
		rmSync(out, { recursive: true, force: true });
	}
}

const invokedDirectly =
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main();
