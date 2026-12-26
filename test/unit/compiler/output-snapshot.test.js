// GoFront test suite — the output snapshot harness (GOFRONT_OUTPUT_SNAPSHOT)
//
// The harness hashes every artifact a helper-routed compile emits, keyed by
// test file, test name and a per-test call ordinal, so a refactor that changes
// any emitted byte fails `GOFRONT_OUTPUT_SNAPSHOT=verify`.  These tests drive
// the seam directly — explicit identities and isolated snapshot files — so
// they never touch the real `node_modules/.cache` snapshot, whatever mode the
// surrounding suite runs in.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	assert,
	assertContains,
	assertEqual,
	assertThrows,
	outputSnapshotMode,
	outputSnapshotStep,
	section,
	snapshotArtifacts,
	test,
	withTempDir,
	writeSnapshotSection,
	writeUnitSection,
} from "../helpers.js";

const sha256 = (text) =>
	createHash("sha256").update(text, "utf8").digest("hex");

// One synthetic snapshot entry: the seam keys entries by exactly these fields.
const entry = (overrides = {}) => ({
	file: "./compiler/output-snapshot.test.js",
	name: "a compile",
	ordinal: 0,
	artifacts: { js: sha256("package main") },
	...overrides,
});

section("Output snapshot — recording");

test("snapshotArtifacts hashes present artifacts and skips absent ones", () => {
	const arts = snapshotArtifacts({
		js: "hello",
		css: "",
		wasm: null,
		wat: undefined,
		wasmSourceMap: null,
		facade: "fac",
	});
	assertEqual(arts.js, sha256("hello"));
	assertEqual(arts.css, sha256(""));
	assertEqual(arts.facade, sha256("fac"));
	assert(!("wasm" in arts), "null wasm is not an emitted artifact");
	assert(!("wat" in arts), "absent wat is not an emitted artifact");
});

test("record writes deterministic hashes to the snapshot file", () => {
	withTempDir({}, (dir) => {
		const e = entry();
		const storeA = {};
		const storeB = {};
		outputSnapshotStep("record", join(dir, "a.json"), e, storeA);
		outputSnapshotStep("record", join(dir, "b.json"), e, storeB);
		writeSnapshotSection("unit", storeA, join(dir, "a.json"));
		writeSnapshotSection("unit", storeB, join(dir, "b.json"));
		const textA = readFileSync(join(dir, "a.json"), "utf8");
		assertEqual(textA, readFileSync(join(dir, "b.json"), "utf8"));
		const doc = JSON.parse(textA);
		assertEqual(
			doc.unit["./compiler/output-snapshot.test.js"]["a compile"]["0"].js,
			sha256("package main"),
		);
	});
});

test("record sorts keys so the file is stable across runs", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		writeSnapshotSection(
			"unit",
			{
				"./b.test.js": { "z test": { 0: { js: sha256("b") } } },
				"./a.test.js": { "a test": { 0: { js: sha256("a") } } },
			},
			path,
		);
		const text = readFileSync(path, "utf8");
		assert(
			text.indexOf('"./a.test.js"') < text.indexOf('"./b.test.js"'),
			"keys are sorted lexicographically",
		);
	});
});

test("writing the unit section preserves the other sections", () => {
	withTempDir(
		{
			"snap.json": JSON.stringify({
				examples: { "example/simple": { js: "x" } },
			}),
		},
		(dir) => {
			const path = join(dir, "snap.json");
			writeSnapshotSection(
				"unit",
				{ "./a.test.js": { "a test": { 0: { js: sha256("a") } } } },
				path,
			);
			const doc = JSON.parse(readFileSync(path, "utf8"));
			assertEqual(doc.examples["example/simple"].js, "x");
			assert(doc.unit, "the unit section was written");
		},
	);
});

section("Output snapshot — merging partial runs");

// A record run that only ran part of the suite (one file argument, --grep,
// --fast) must merge into the file's existing unit section, never replace it:
// nothing says a partial run re-baselines the whole suite.
test("record merges a partial run into the existing unit section", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		writeUnitSection(
			{ "./a.test.js": { "a test": { 0: { js: sha256("a") } } } },
			path,
		);
		writeUnitSection(
			{ "./b.test.js": { "b test": { 0: { js: sha256("b") } } } },
			path,
		);
		const doc = JSON.parse(readFileSync(path, "utf8"));
		assertEqual(doc.unit["./a.test.js"]["a test"]["0"].js, sha256("a"));
		assertEqual(doc.unit["./b.test.js"]["b test"]["0"].js, sha256("b"));
	});
});

test("re-recording an entry overwrites its stored hashes", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		writeUnitSection(
			{ "./a.test.js": { "a test": { 0: { js: sha256("old") } } } },
			path,
		);
		writeUnitSection(
			{ "./a.test.js": { "a test": { 0: { js: sha256("new") } } } },
			path,
		);
		const doc = JSON.parse(readFileSync(path, "utf8"));
		assertEqual(doc.unit["./a.test.js"]["a test"]["0"].js, sha256("new"));
	});
});

test("verify passes for entries recorded by separate partial runs", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const eA = entry({ file: "./a.test.js", name: "a test" });
		const eB = entry({ file: "./b.test.js", name: "b test" });
		const storeA = {};
		const storeB = {};
		outputSnapshotStep("record", path, eA, storeA);
		outputSnapshotStep("record", path, eB, storeB);
		writeUnitSection(storeA, path);
		writeUnitSection(storeB, path);
		outputSnapshotStep("verify", path, eA);
		outputSnapshotStep("verify", path, eB);
	});
});

section("Output snapshot — direct file runs");

// A direct file run ends either with `process.exit((await summarize()) > 0 ? 1 : 0)`
// — the convention most test files use — or by letting the event loop drain
// into the beforeExit hook.  process.exit() never fires beforeExit, so both
// paths must flush; each child records one compile into an isolated snapshot.
function runDirectChild(dir, tail) {
	const childPath = join(dir, "direct-run.test.js");
	writeFileSync(
		childPath,
		`import { compile, summarize, test } from ${JSON.stringify(new URL("../helpers.js", import.meta.url).href)};
const { errors } = compile("package main\\n\\nfunc main() {}\\n");
if (errors.length > 0) process.exit(1);
test("noop", () => {});
${tail}`,
	);
	const clean = { ...process.env };
	for (const k of Object.keys(clean)) {
		if (k.startsWith("TEST_")) delete clean[k];
	}
	return spawnSync(process.execPath, [childPath], {
		encoding: "utf8",
		timeout: 30_000,
		env: {
			...clean,
			GOFRONT_OUTPUT_SNAPSHOT: "record",
			GOFRONT_OUTPUT_SNAPSHOT_FILE: join(dir, "snap.json"),
		},
	});
}

function recordedChildEntry(dir) {
	const doc = JSON.parse(readFileSync(join(dir, "snap.json"), "utf8"));
	return doc.unit["./direct-run.test.js"]["<top-level>"]["0"];
}

test("a direct run exiting through summarize records its entries", () => {
	withTempDir({}, (dir) => {
		const res = runDirectChild(
			dir,
			"process.exit((await summarize()) > 0 ? 1 : 0);",
		);
		assertEqual(res.status, 0);
		const recorded = recordedChildEntry(dir);
		assert(
			recorded && /^[0-9a-f]{64}$/.test(recorded.js),
			"the compile was recorded before the process exited",
		);
	});
});

test("a direct run that drains its event loop records via the exit hook", () => {
	withTempDir({}, (dir) => {
		const res = runDirectChild(dir, "");
		assertEqual(res.status, 0);
		const recorded = recordedChildEntry(dir);
		assert(
			recorded && /^[0-9a-f]{64}$/.test(recorded.js),
			"the compile was recorded when the event loop drained",
		);
	});
});

section("Output snapshot — verifying");

test("verify passes on unchanged output", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const e = entry();
		const store = {};
		outputSnapshotStep("record", path, e, store);
		writeSnapshotSection("unit", store, path);
		outputSnapshotStep("verify", path, e);
	});
});

test("a changed byte fails verify naming file, test, ordinal and artifact", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const store = {};
		outputSnapshotStep("record", path, entry(), store);
		writeSnapshotSection("unit", store, path);
		let message = "";
		try {
			outputSnapshotStep(
				"verify",
				path,
				entry({ artifacts: { js: sha256("changed") } }),
			);
		} catch (e) {
			message = e.message;
		}
		assert(message !== "", "verify must fail on a changed byte");
		assertContains(message, "./compiler/output-snapshot.test.js");
		assertContains(message, "a compile");
		assertContains(message, "#0");
		assertContains(message, "js");
	});
});

test("an artifact that disappeared fails verify", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const store = {};
		outputSnapshotStep(
			"record",
			path,
			entry({ artifacts: { js: sha256("a"), wasm: sha256("w") } }),
			store,
		);
		writeSnapshotSection("unit", store, path);
		let message = "";
		try {
			outputSnapshotStep(
				"verify",
				path,
				entry({ artifacts: { js: sha256("a") } }),
			);
		} catch (e) {
			message = e.message;
		}
		assert(message !== "", "verify must fail on a missing artifact");
		assertContains(message, "wasm");
	});
});

test("a missing snapshot file fails with instructions to record first", () => {
	withTempDir({}, (dir) => {
		assertThrows(
			() => outputSnapshotStep("verify", join(dir, "gone.json"), entry()),
			"GOFRONT_OUTPUT_SNAPSHOT=record",
		);
	});
});

test("an invalid mode fails with a clear error listing the valid modes", () => {
	const prev = process.env.GOFRONT_OUTPUT_SNAPSHOT;
	process.env.GOFRONT_OUTPUT_SNAPSHOT = "bogus";
	try {
		assertThrows(() => outputSnapshotMode(), "record");
		assertThrows(() => outputSnapshotMode(), "verify");
	} finally {
		if (prev === undefined) delete process.env.GOFRONT_OUTPUT_SNAPSHOT;
		else process.env.GOFRONT_OUTPUT_SNAPSHOT = prev;
	}
	assertThrows(
		() => outputSnapshotStep("bogus", "/nonexistent/snap.json", entry(), {}),
		"record",
	);
});
