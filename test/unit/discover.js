// GoFront test suite — test file discovery
// Kept apart from run.js so a test can import the list without starting the suite.

import {
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const UNIT_DIR = fileURLToPath(new URL(".", import.meta.url));

// Every *.test.js below `dir` (skipping fixtures/ directories), as sorted
// "./relative/path.test.js" specifiers.  `readdir` is replaceable so a test
// can feed entries in an order the file system would not.
export function discoverTestFiles(dir = UNIT_DIR, readdir = readdirSync) {
	const found = [];
	const walk = (rel) => {
		for (const entry of readdir(join(dir, rel), { withFileTypes: true })) {
			if (entry.isDirectory()) {
				if (entry.name !== "fixtures") walk(posix.join(rel, entry.name));
			} else if (entry.name.endsWith(".test.js")) {
				found.push(`./${posix.join(rel, entry.name)}`);
			}
		}
	};
	walk("");
	return found.sort();
}

export function assertHeaviestPresent(testFiles, heaviest) {
	for (const f of heaviest) {
		if (!testFiles.includes(f)) {
			throw new Error(`HEAVIEST_TEST_FILES entry not found: ${f}`);
		}
	}
}

export const TEST_FILES = discoverTestFiles();

// Static scheduling hint for files with no recorded duration: the ten slowest
// files of a DEBUG_TIMINGS=1 run, slowest first. An entry that no longer exists fails at startup instead
// of silently losing its slot.
export const HEAVIEST_TEST_FILES = [
	"./builtins/json.test.js",
	"./language/value-semantics.test.js",
	"./types/shadowing.test.js",
	"./compiler/packages.test.js",
	"./types/dynamic-types.test.js",
	"./types/generics.test.js",
	"./wasm/generics.test.js",
	"./types/conformance.test.js",
	"./wasm/defer_recover.test.js",
	"./language/local-types.test.js",
];

// Where run.js keeps the per-file durations of its last parallel runs.
export function timingsFile(env = process.env) {
	return (
		env.TEST_TIMINGS_FILE ||
		resolve(UNIT_DIR, "../../node_modules/.cache/gofront/test-timings.json")
	);
}

// `{ "./a.test.js": ms }`; a missing or corrupt cache is an empty one.
export function readTimings(path = timingsFile()) {
	try {
		const data = JSON.parse(readFileSync(path, "utf8"));
		if (!data || typeof data !== "object" || Array.isArray(data)) return {};
		const timings = {};
		for (const [file, ms] of Object.entries(data)) {
			if (Number.isFinite(ms) && ms >= 0) timings[file] = ms;
		}
		return timings;
	} catch {
		return {};
	}
}

// Merges `fresh` into the cache with a rename, so a reader or a concurrent
// run never sees a half-written file. A cache that cannot be written is only a
// lost hint, never a test failure.
export function mergeTimings(fresh, path = timingsFile()) {
	try {
		mkdirSync(dirname(path), { recursive: true });
		const tmp = `${path}.${process.pid}.tmp`;
		writeFileSync(tmp, JSON.stringify({ ...readTimings(path), ...fresh }));
		renameSync(tmp, path);
	} catch {}
}

// Recorded files slowest first, then the unrecorded heaviest ones in their
// listed order, then everything else in `testFiles` order.
export function scheduleOrder(testFiles, heaviest, timings = {}) {
	const recorded = testFiles
		.filter((f) => f in timings)
		.sort((a, b) => timings[b] - timings[a] || (a < b ? -1 : a > b ? 1 : 0));
	const seen = new Set(recorded);
	const hinted = heaviest.filter((f) => testFiles.includes(f) && !seen.has(f));
	for (const f of hinted) seen.add(f);
	return [...recorded, ...hinted, ...testFiles.filter((f) => !seen.has(f))];
}

assertHeaviestPresent(TEST_FILES, HEAVIEST_TEST_FILES);
