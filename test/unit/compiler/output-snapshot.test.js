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
	collectAppArtifacts,
	collectDirArtifacts,
	exampleSnapshotMode,
	exampleSnapshotPath,
	exampleSnapshotStep,
	hashFile,
	snapshotPhase,
	writeExamplesSection,
} from "../../../scripts/build-examples.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertThrows,
	outputSnapshotMode,
	outputSnapshotPath,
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

test("in-process unit writes invalidate the verify read cache", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const e1 = entry({ artifacts: { js: sha256("v1") } });
		const e2 = entry({ artifacts: { js: sha256("v2") } });
		const store1 = {};
		const store2 = {};
		outputSnapshotStep("record", path, e1, store1);
		writeUnitSection(store1, path);
		outputSnapshotStep("verify", path, e1);
		outputSnapshotStep("record", path, e2, store2);
		writeUnitSection(store2, path);
		outputSnapshotStep("verify", path, e2);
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

section("Output snapshot — example builds");

// The example builds hash every emitted artifact of both the unminified
// `example/<name>/app.*` compile and the minified `gofront build` output,
// keyed by `example/<name>/<unminified|minified>/<relPath>`, in the same
// snapshot file as the unit section.  These tests drive the seam directly
// with isolated snapshot files, so they never touch the real cache.

test("the examples snapshot path matches the unit harness path", () => {
	assertEqual(exampleSnapshotPath(), outputSnapshotPath());
});

test("hashFile digests a file's bytes", () => {
	withTempDir({ "f.txt": "bundle" }, (dir) => {
		assertEqual(hashFile(join(dir, "f.txt")), sha256("bundle"));
	});
});

test("collectAppArtifacts hashes sorted app.* files and skips the rest", () => {
	withTempDir(
		{
			"app.js": "bundle",
			"app.wasm": "wasm-bytes",
			"index.html": "<html>",
			"src/main.go": "package main",
		},
		(dir) => {
			const arts = collectAppArtifacts(dir, "example/x/unminified/");
			assertEqual(
				arts.map((a) => a.key).join(","),
				"example/x/unminified/app.js,example/x/unminified/app.wasm",
			);
			assertEqual(arts[0].hash, sha256("bundle"));
			assertEqual(arts[1].hash, sha256("wasm-bytes"));
		},
	);
});

test("collectDirArtifacts walks recursively with sorted rel paths", () => {
	withTempDir(
		{
			"app.js": "bundle",
			"index.html": "<html>",
			"sub/app.wasm": "wasm",
		},
		(dir) => {
			const arts = collectDirArtifacts(dir, "example/x/minified/");
			assertEqual(
				arts.map((a) => a.key).join(","),
				"example/x/minified/app.js,example/x/minified/index.html,example/x/minified/sub/app.wasm",
			);
			assertEqual(arts[2].hash, sha256("wasm"));
		},
	);
});

test("example snapshot record and verify pass on unchanged output", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const store = {};
		snapshotPhase(
			"record",
			path,
			"example/simple/unminified/",
			[
				{
					key: "example/simple/unminified/app.js",
					hash: sha256("bundle"),
				},
				{
					key: "example/simple/unminified/app.wasm",
					hash: sha256("wasm"),
				},
			],
			store,
		);
		writeExamplesSection(store, path);
		const doc = JSON.parse(readFileSync(path, "utf8"));
		assertEqual(
			doc.examples["example/simple/unminified/app.js"],
			sha256("bundle"),
		);
		snapshotPhase(
			"verify",
			path,
			"example/simple/unminified/",
			[
				{
					key: "example/simple/unminified/app.js",
					hash: sha256("bundle"),
				},
				{
					key: "example/simple/unminified/app.wasm",
					hash: sha256("wasm"),
				},
			],
			{},
		);
	});
});

test("in-process example writes invalidate the verify read cache", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const key = "example/simple/unminified/app.js";
		const h1 = sha256("v1");
		const h2 = sha256("v2");
		writeExamplesSection({ [key]: h1 }, path);
		exampleSnapshotStep("verify", path, key, h1, {});
		writeExamplesSection({ [key]: h2 }, path);
		exampleSnapshotStep("verify", path, key, h2, {});
		snapshotPhase(
			"verify",
			path,
			"example/simple/unminified/",
			[{ key, hash: h2 }],
			{},
		);
	});
});

test("a mutated example artifact fails verify naming the example and file", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const store = {};
		exampleSnapshotStep(
			"record",
			path,
			"example/simple/unminified/app.js",
			sha256("bundle"),
			store,
		);
		writeExamplesSection(store, path);
		let message = "";
		try {
			exampleSnapshotStep(
				"verify",
				path,
				"example/simple/unminified/app.js",
				sha256("changed"),
				{},
			);
		} catch (e) {
			message = e.message;
		}
		assert(message !== "", "verify must fail on a changed byte");
		assertContains(message, "example/simple");
		assertContains(message, "app.js");
	});
});

test("a recorded example artifact that disappeared fails verify", () => {
	withTempDir({}, (dir) => {
		const path = join(dir, "snap.json");
		const store = {};
		snapshotPhase(
			"record",
			path,
			"example/simple/unminified/",
			[
				{
					key: "example/simple/unminified/app.js",
					hash: sha256("bundle"),
				},
				{
					key: "example/simple/unminified/app.wasm",
					hash: sha256("wasm"),
				},
			],
			store,
		);
		writeExamplesSection(store, path);
		let message = "";
		try {
			snapshotPhase(
				"verify",
				path,
				"example/simple/unminified/",
				[
					{
						key: "example/simple/unminified/app.js",
						hash: sha256("bundle"),
					},
				],
				{},
			);
		} catch (e) {
			message = e.message;
		}
		assert(message !== "", "verify must fail on a disappeared artifact");
		assertContains(message, "app.wasm");
		assertContains(message, "<absent>");
	});
});

test("writing the examples section preserves the existing unit section", () => {
	withTempDir(
		{
			"snap.json": JSON.stringify({
				unit: { "./a.test.js": { "a test": { 0: { js: sha256("a") } } } },
			}),
		},
		(dir) => {
			const path = join(dir, "snap.json");
			writeExamplesSection(
				{ "example/simple/unminified/app.js": sha256("bundle") },
				path,
			);
			const doc = JSON.parse(readFileSync(path, "utf8"));
			assertEqual(doc.unit["./a.test.js"]["a test"]["0"].js, sha256("a"));
			assertEqual(
				doc.examples["example/simple/unminified/app.js"],
				sha256("bundle"),
			);
		},
	);
});

test("example verify without a snapshot file fails with record instructions", () => {
	withTempDir({}, (dir) => {
		assertThrows(
			() =>
				exampleSnapshotStep(
					"verify",
					join(dir, "gone.json"),
					"example/simple/unminified/app.js",
					sha256("x"),
					{},
				),
			"GOFRONT_OUTPUT_SNAPSHOT=record",
		);
	});
});

test("example verify on a file without an examples section fails clearly", () => {
	withTempDir({ "snap.json": JSON.stringify({ unit: {} }) }, (dir) => {
		assertThrows(
			() =>
				exampleSnapshotStep(
					"verify",
					join(dir, "snap.json"),
					"example/simple/unminified/app.js",
					sha256("x"),
					{},
				),
			"no examples section",
		);
	});
});

test("an invalid example snapshot mode fails listing the valid modes", () => {
	const prev = process.env.GOFRONT_OUTPUT_SNAPSHOT;
	process.env.GOFRONT_OUTPUT_SNAPSHOT = "bogus";
	try {
		assertThrows(() => exampleSnapshotMode(), "record");
		assertThrows(() => exampleSnapshotMode(), "verify");
	} finally {
		if (prev === undefined) delete process.env.GOFRONT_OUTPUT_SNAPSHOT;
		else process.env.GOFRONT_OUTPUT_SNAPSHOT = prev;
	}
	assertThrows(
		() =>
			exampleSnapshotStep(
				"bogus",
				"/nonexistent/snap.json",
				"example/simple/unminified/app.js",
				sha256("x"),
				{},
			),
		"record",
	);
});

// GOFRONT_OUTPUT_SNAPSHOT unset is the plain `npm run build` path: the mode
// seam must be a no-op, never an error.  The unit harness guards this with
// `if (!mode) return run()` in withOutputSnapshot; the example seam mirrors it.
test("an unset snapshot mode is a no-op for an example snapshot step", () => {
	withTempDir({}, (dir) => {
		const store = {};
		exampleSnapshotStep(
			"",
			join(dir, "snap.json"),
			"example/simple/unminified/app.js",
			sha256("bundle"),
			store,
		);
		assertEqual(Object.keys(store).length, 0);
	});
});

test("an unset snapshot mode is a no-op for a whole example phase", () => {
	withTempDir({}, (dir) => {
		const store = {};
		// A nonexistent snapshot path proves the no-op never reads or writes it.
		snapshotPhase(
			"",
			join(dir, "gone.json"),
			"example/simple/unminified/",
			[{ key: "example/simple/unminified/app.js", hash: sha256("bundle") }],
			store,
		);
		assertEqual(Object.keys(store).length, 0);
	});
});
