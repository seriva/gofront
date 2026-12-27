// GoFront test suite — orchestrator
// Runs unit tests across worker threads in parallel (or sequentially if TEST_PARALLEL=0).
//
// Test files are discovered by ./discover.js: every *.test.js below this
// directory except fixtures/. The default queue starts the slowest files first:
// recorded durations from node_modules/.cache/gofront/test-timings.json
// (override: TEST_TIMINGS_FILE), then HEAVIEST_TEST_FILES from ./discover.js.
//
// Test directories:
//   language/ — core language features, control flow, declarations, expressions, structs
//   types/    — type errors, type checks, type inference, generics, typed arrays
//   builtins/ — built-in functions, operators, stdlib shims, bytes, gom, dom
//   compiler/ — multi-file packages, imports, targets, templ, lexer-parser, lower, link, minifier, layers, runner
//   parser/   — parser and AST shapes, directives and constraint elements
//   stdlib/   — Go-source standard library packages (fmt, time, strings, …)
//   cli/      — CLI, cli-core, dev server, test-runner, prep, pwa, assets, example build
//   wasm/     — WebAssembly backend, GC semantics, stdlib parity, optimizations

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import {
	HEAVIEST_TEST_FILES,
	mergeTimings,
	readTimings,
	scheduleOrder,
	TEST_FILES,
} from "./discover.js";
import {
	getTestStats,
	mergeSnapshotEntries,
	resetTestStats,
	fileTimeoutMs as resolveFileTimeoutMs,
	takeSnapshotEntries,
	waitForPending,
	writeUnitSection,
} from "./helpers.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

export { HEAVIEST_TEST_FILES, TEST_FILES };

// helpers.js checks this when it fires its standalone exit hook.
globalThis.__GOFRONT_TEST_RUNNER = true;

// Usage: node test/unit/run.js [--quiet|-q] [--grep <re>] [--fast] [file...]
// --quiet hides passing tests and section titles; failures and the summary stay.
// --fast runs the tests listed in the fast-tier manifest (TEST_SELECT,
// default test/unit/fast-tier.json) and reports stale manifest entries.
// Files are relative to the cwd or to test/unit/. TEST_GREP is the env form
// of --grep. TEST_TIMEOUT_MS bounds one async test and TEST_FILE_TIMEOUT_MS
// one file (parallel mode only).
function parseArgs(argv) {
	const files = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--grep") {
			if (i + 1 >= argv.length) usageError("--grep needs a pattern");
			process.env.TEST_GREP = argv[++i];
		} else if (arg === "--quiet" || arg === "-q") {
			process.env.TEST_QUIET = "1";
		} else if (arg === "--fast") {
			if (!process.env.TEST_SELECT) {
				process.env.TEST_SELECT = resolve(__dirname, "fast-tier.json");
			}
		} else if (arg.startsWith("--grep=")) {
			process.env.TEST_GREP = arg.slice("--grep=".length);
		} else if (arg.startsWith("-")) {
			usageError(`unknown option ${arg}`);
		} else {
			const found = [resolve(arg), resolve(__dirname, arg)].find(existsSync);
			if (!found) usageError(`test file not found: ${arg}`);
			files.push(found);
		}
	}
	return files;
}

function usageError(message) {
	process.stderr.write(`run.js: ${message}\n`);
	process.exit(2);
}

const requestedFiles = parseArgs(process.argv.slice(2));
const fileTimeoutMs = resolveFileTimeoutMs();

const displayName = (path) => relative(__dirname, path).split("\\").join("/");

let totalPassed = 0;
let totalFailed = 0;
let totalSkipped = 0;
let totalSelected = 0;
const allFailures = [];
const fileTimings = [];
// Output-snapshot entries recorded by the workers (GOFRONT_OUTPUT_SNAPSHOT=record);
// merged into the snapshot file's `unit` section once in finish(), so a partial
// run never wipes the entries of files it did not run.
const snapshotUnit = {};
// Only parallel runs time files without contending with each other, and a
// filtered run times only the tests that matched.
let recordTimings = false;

function recordFailures(file, failures = []) {
	for (const f of failures) allFailures.push({ ...f, file });
}

function finish() {
	if (process.env.GOFRONT_OUTPUT_SNAPSHOT === "record") {
		// Sequential runs record in-process; parallel runs get entries from workers.
		mergeSnapshotEntries(snapshotUnit, takeSnapshotEntries());
		if (Object.keys(snapshotUnit).length > 0) {
			writeUnitSection(snapshotUnit);
		}
	}
	const total = totalPassed + totalFailed;
	process.stdout.write(
		`\n${total} tests: \x1b[32m${totalPassed} passed\x1b[0m`,
	);
	if (totalFailed > 0) {
		process.stdout.write(`, \x1b[31m${totalFailed} failed\x1b[0m`);
	}
	if (totalSkipped > 0) process.stdout.write(`, ${totalSkipped} skipped`);
	if (totalFailed > 0) {
		process.stdout.write("\n\nFailed tests:\n");
		for (const f of allFailures) {
			process.stdout.write(`  • ${f.file} › ${f.name}\n`);
		}
	}
	process.stdout.write("\n");

	if (process.env.DEBUG_TIMINGS) {
		fileTimings.sort((a, b) => b.ms - a.ms);
		process.stdout.write("\nSlowest test files:\n");
		for (const t of fileTimings.slice(0, 10)) {
			process.stdout.write(`  ${t.ms}ms: ${t.file}\n`);
		}
	}

	if (recordTimings && !process.env.TEST_GREP && !process.env.TEST_SELECT) {
		mergeTimings(
			Object.fromEntries(fileTimings.map((t) => [`./${t.file}`, t.ms])),
		);
	}

	if (total === 0 && process.env.TEST_GREP) {
		process.stderr.write(`no tests matched ${process.env.TEST_GREP}\n`);
		process.exit(1);
	}
	// Stale manifest entries are reported, never failed: a renamed or removed
	// test only means the manifest needs regenerating.
	if (process.env.TEST_SELECT) {
		process.stdout.write(
			`${manifestTotal - totalSelected} stale manifest entries\n`,
		);
	}
	process.exit(totalFailed > 0 ? 1 : 0);
}

// Fast tier (TEST_SELECT): the manifest decides which tests run.  Its files
// are scheduled like a full run's; entries whose file is gone count as stale.
let manifestTotal = 0;
let manifestPaths = null;
if (process.env.TEST_SELECT) {
	let manifest;
	try {
		manifest = JSON.parse(readFileSync(process.env.TEST_SELECT, "utf8"));
	} catch {
		usageError(`cannot read fast-tier manifest: ${process.env.TEST_SELECT}`);
	}
	// With explicit file arguments only the entries of those files can match,
	// so only they can be stale; a full `--fast` run counts every entry.
	const requested = new Set(requestedFiles.map((p) => `./${displayName(p)}`));
	const files = Object.keys(manifest.tests ?? {});
	manifestTotal = files
		.filter((f) => requested.size === 0 || requested.has(f))
		.reduce((n, f) => n + manifest.tests[f].length, 0);
	manifestPaths = scheduleOrder(
		files
			.filter((f) => existsSync(resolve(__dirname, f)))
			.map((f) => resolve(__dirname, f)),
		HEAVIEST_TEST_FILES,
		readTimings(),
	);
}

const queue =
	requestedFiles.length > 0
		? requestedFiles
		: (manifestPaths ??
			scheduleOrder(TEST_FILES, HEAVIEST_TEST_FILES, readTimings()).map((f) =>
				resolve(__dirname, f),
			));

// Sequential fallback for debugging or constrained single-thread environments
if (process.env.TEST_PARALLEL === "0") {
	for (const path of queue) {
		const file = displayName(path);
		// The coverage recorder (TEST_COVERAGE_OUT) names each record with the
		// test file it belongs to, relative to test/unit.
		globalThis.__GOFRONT_TEST_FILE = `./${file}`;
		resetTestStats();
		await import(path);
		await waitForPending();
		const stats = getTestStats();
		totalPassed += stats.passed;
		totalFailed += stats.failed;
		totalSkipped += stats.skipped;
		totalSelected += stats.selected || 0;
		recordFailures(file, stats.failures);
	}
	finish();
}

// Parallel execution across CPU cores via a persistent worker pool
recordTimings = true;
const workerPath = resolve(__dirname, "worker.js");
const concurrency = Math.max(
	1,
	os.availableParallelism?.() ?? os.cpus().length,
);

const workers = Array.from(
	{ length: Math.min(concurrency, queue.length) },
	() => {
		return new Worker(workerPath);
	},
);

async function runWorkerLoop(initialWorker) {
	let worker = initialWorker;
	while (queue.length > 0) {
		const fullPath = queue.shift();
		const file = displayName(fullPath);

		const t0 = performance.now();
		let workerDied = false;

		await new Promise((resolveTask) => {
			let timer;
			const cleanup = () => {
				clearTimeout(timer);
				worker.off("message", onMessage);
				worker.off("error", onError);
				worker.off("exit", onExit);
			};

			const die = (name, error, stderr) => {
				cleanup();
				workerDied = true;
				totalFailed++;
				allFailures.push({ file, name, error });
				if (stderr) process.stderr.write(stderr);
				resolveTask();
			};

			const onMessage = (msg) => {
				cleanup();

				if (msg.stdout) process.stdout.write(msg.stdout);
				if (msg.stderr) process.stderr.write(msg.stderr);

				fileTimings.push({ file, ms: Math.round(performance.now() - t0) });

				totalPassed += msg.ok ? msg.passed : 0;
				totalFailed += msg.ok ? msg.failed : msg.failed || 1;
				totalSkipped += msg.skipped || 0;
				totalSelected += msg.selected || 0;
				if (msg.snapshot) mergeSnapshotEntries(snapshotUnit, msg.snapshot);
				recordFailures(file, msg.failures);
				resolveTask();
			};

			const onError = (err) =>
				die(
					"worker error",
					err?.stack || String(err),
					`Worker error in ${file}: ${err?.message}\n`,
				);

			const onExit = (code) => {
				if (code === 0) {
					cleanup();
					resolveTask();
					return;
				}
				die(
					"worker crashed",
					`Worker exited with code ${code}`,
					`Worker exited with code ${code} in ${file}\n`,
				);
			};

			timer = setTimeout(
				() =>
					die(
						"timed out",
						`file ran longer than ${fileTimeoutMs}ms`,
						`Timed out after ${fileTimeoutMs}ms in ${file}\n`,
					),
				fileTimeoutMs,
			);

			worker.on("message", onMessage);
			worker.on("error", onError);
			worker.on("exit", onExit);
			worker.postMessage({ file: fullPath });
		});

		if (workerDied) {
			try {
				worker.terminate();
			} catch {}
			if (queue.length > 0) {
				worker = new Worker(workerPath);
			} else {
				return;
			}
		}
	}
	try {
		worker.postMessage({ done: true });
	} catch {}
}

await Promise.all(workers.map(runWorkerLoop));

finish();
