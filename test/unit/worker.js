// test/unit/worker.js
// Persistent worker thread for parallel test execution.
import { relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parentPort } from "node:worker_threads";
import {
	getTestStats,
	resetTestStats,
	takeSnapshotEntries,
	waitForPending,
} from "./helpers.js";

const UNIT_DIR = fileURLToPath(new URL(".", import.meta.url));

// Intercept stdout and stderr so each test file's output is buffered per test file
let capturedStdout = "";
let capturedStderr = "";

process.stdout.write = (chunk, _enc, cb) => {
	capturedStdout += typeof chunk === "string" ? chunk : chunk.toString();
	if (typeof cb === "function") cb();
	return true;
};

process.stderr.write = (chunk, _enc, cb) => {
	capturedStderr += typeof chunk === "string" ? chunk : chunk.toString();
	if (typeof cb === "function") cb();
	return true;
};

parentPort.on("message", async (msg) => {
	if (msg.done) {
		process.exit(0);
	}

	const { file } = msg;
	// The coverage recorder (TEST_COVERAGE_OUT) names each record with the
	// test file it belongs to, relative to test/unit.
	globalThis.__GOFRONT_TEST_FILE = `./${relative(UNIT_DIR, file).split("\\").join("/")}`;
	capturedStdout = "";
	capturedStderr = "";
	resetTestStats();

	try {
		await import(pathToFileURL(file).href);
		await waitForPending();
		const stats = getTestStats();
		parentPort.postMessage({
			ok: true,
			file,
			stdout: capturedStdout,
			stderr: capturedStderr,
			// Output-snapshot entries recorded in this file, for run.js to merge.
			snapshot: takeSnapshotEntries(),
			...stats,
		});
	} catch (error) {
		parentPort.postMessage({
			ok: false,
			file,
			stdout: capturedStdout,
			stderr: `${capturedStderr + (error?.stack || String(error))}\n`,
			snapshot: takeSnapshotEntries(),
			passed: 0,
			failed: 1,
			failures: [
				{ name: "failed to load", error: error?.stack || String(error) },
			],
		});
	}
});
