// GoFront test suite — the output snapshot harness (GOFRONT_OUTPUT_SNAPSHOT)
//
// The harness hashes every artifact a helper-routed compile emits, keyed by
// test file, test name and a per-test call ordinal, so a refactor that changes
// any emitted byte fails `GOFRONT_OUTPUT_SNAPSHOT=verify`.  These tests drive
// the seam directly — explicit identities and isolated snapshot files — so
// they never touch the real `node_modules/.cache` snapshot, whatever mode the
// surrounding suite runs in.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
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
