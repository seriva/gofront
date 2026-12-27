// Builds every example under example/ that has a src/ directory:
//   node src/index.js example/<name>/src -o example/<name>/app.js
// A new example is picked up without editing package.json.
//
// It then builds each example a second time the way `gofront build` ships it
// (minified) into a temporary directory and parse-checks every emitted `.js`
// file, so a minifier bug that produces invalid JavaScript fails the build.
//
// Run: node scripts/build-examples.js   (exit code of the first failing build)
//
// With GOFRONT_OUTPUT_SNAPSHOT=record|verify it also hashes every emitted
// artifact of both build phases into the shared snapshot file, so a refactor
// that changes any emitted byte fails the build (see "Output snapshot" below).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Names of the example directories under <root>/example that have a src/ dir.
export function listExamples(root) {
	const dir = join(root, "example");
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => {
			const p = join(dir, name);
			return statSync(p).isDirectory() && existsSync(join(p, "src"));
		})
		.sort();
}

// Parses `source` as an ES module with `node --check`. Returns null when it
// parses, else the `SyntaxError: ...` line. The source is written to a temp
// `.mjs` so `import`/`export` are accepted exactly as a browser accepts them.
export function checkSyntax(source, name = "bundle") {
	const dir = mkdtempSync(join(tmpdir(), "gofront-syntax-"));
	try {
		const file = join(dir, `${name}.mjs`);
		writeFileSync(file, source);
		// stderr goes to a file: node echoes the whole offending source line and a
		// piped stderr can be cut short when the process exits.
		const errFile = join(dir, "stderr.txt");
		const fd = openSync(errFile, "w");
		let status;
		try {
			status = spawnSync(process.execPath, ["--check", file], {
				stdio: ["ignore", "ignore", fd],
			}).status;
		} finally {
			closeSync(fd);
		}
		if (status === 0) return null;
		const err = /^SyntaxError:.*$/m.exec(readFileSync(errFile, "utf8"));
		return err ? err[0] : "SyntaxError: unknown";
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// Parse-checks every `.js` file below `dir`. Returns the checked file paths and
// throws on the first file that does not parse, naming the file and the error.
export function checkBundle(dir) {
	const checked = [];
	const walk = (d) => {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const p = join(d, entry.name);
			if (entry.isDirectory()) walk(p);
			else if (entry.name.endsWith(".js")) {
				const err = checkSyntax(readFileSync(p, "utf8"), "bundle");
				if (err) throw new Error(`${p}: ${err}`);
				checked.push(p);
			}
		}
	};
	walk(dir);
	return checked;
}

function run(args) {
	const res = spawnSync(
		process.execPath,
		[join(ROOT, "src/index.js"), ...args],
		{
			cwd: ROOT,
			stdio: "inherit",
		},
	);
	if (res.status !== 0) process.exit(res.status ?? 1);
}

// ── Output snapshot (examples section) ───────────────────────
//
// GOFRONT_OUTPUT_SNAPSHOT=record|verify hashes every artifact the example
// builds emit — the unminified `example/<name>/app.*` files and every file of
// the minified `gofront build` output — keyed by
// `example/<name>/<unminified|minified>/<relPath>`, so a refactor that changes
// any emitted byte fails the build.  The entries live in the `examples`
// section of the same snapshot file as the unit-test `unit` section and are
// written atomically with sorted keys, so neither run clobbers the other.
// This script stays self-contained: test/unit/helpers.js imports this file,
// so it cannot import the helpers back.

function invalidSnapshotModeError(mode) {
	return new Error(
		`GOFRONT_OUTPUT_SNAPSHOT must be "record" or "verify" (or unset), got ${JSON.stringify(mode)}`,
	);
}

// The snapshot mode from the environment; anything other than "", "record"
// or "verify" fails immediately, before any build runs.
export function exampleSnapshotMode() {
	const mode = process.env.GOFRONT_OUTPUT_SNAPSHOT ?? "";
	if (mode !== "" && mode !== "record" && mode !== "verify") {
		throw invalidSnapshotModeError(mode);
	}
	return mode;
}

// The snapshot file, shared with the unit-test harness; overridable via
// GOFRONT_OUTPUT_SNAPSHOT_FILE so self-tests never touch the real cache.
export function exampleSnapshotPath() {
	return (
		process.env.GOFRONT_OUTPUT_SNAPSHOT_FILE ??
		join(ROOT, "node_modules/.cache/gofront/output-snapshot.json")
	);
}

// SHA-256 hex digest of a file's bytes (binary-safe for app.wasm).
export function hashFile(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

const examplesSectionCache = new Map();

// The `examples` section of the snapshot file, read once per path; a missing
// file or section fails with instructions to record first.
function loadExamplesSectionAt(path) {
	const key = resolve(path);
	if (examplesSectionCache.has(key)) return examplesSectionCache.get(key);
	let doc;
	try {
		doc = JSON.parse(readFileSync(path, "utf8"));
	} catch (e) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify cannot read the snapshot file ${path}: ${e.message}. Run GOFRONT_OUTPUT_SNAPSHOT=record first.`,
		);
	}
	const examples = doc?.examples;
	if (!examples || typeof examples !== "object" || Array.isArray(examples)) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify: the snapshot file ${path} has no examples section. Run GOFRONT_OUTPUT_SNAPSHOT=record first.`,
		);
	}
	examplesSectionCache.set(key, examples);
	return examples;
}

// One snapshot step for one emitted file: record `hash` under `key`, or
// verify it against the snapshot file at `path`.  `store` accumulates
// recorded entries in memory until writeExamplesSection flushes them.  An
// empty mode (GOFRONT_OUTPUT_SNAPSHOT unset) is a no-op, mirroring the unit
// harness's `if (!mode) return run()` guard, so a plain build never snapshots.
export function exampleSnapshotStep(mode, path, key, hash, store) {
	if (!mode) return;
	if (mode === "record") {
		store[key] = hash;
		return;
	}
	if (mode !== "verify") throw invalidSnapshotModeError(mode);
	const expected = loadExamplesSectionAt(path)[key];
	if (!expected) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify: no recorded output for ${key}. Run GOFRONT_OUTPUT_SNAPSHOT=record first.`,
		);
	}
	if (expected !== hash) {
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify: ${key} changed: recorded ${expected}, got ${hash}. Re-record with GOFRONT_OUTPUT_SNAPSHOT=record if the change is intended.`,
		);
	}
}

// Record or verify one build phase's artifacts, then (verify) check that no
// recorded artifact of the phase disappeared — a vanished emitted file is a
// changed output too.  An empty mode (GOFRONT_OUTPUT_SNAPSHOT unset) is a
// no-op, mirroring the unit harness's `if (!mode) return run()` guard.
export function snapshotPhase(mode, path, prefix, artifacts, store) {
	if (!mode) return;
	for (const { key, hash } of artifacts) {
		exampleSnapshotStep(mode, path, key, hash, store);
	}
	if (mode !== "verify") return;
	const section = loadExamplesSectionAt(path);
	const current = new Set(artifacts.map((a) => a.key));
	for (const key of Object.keys(section)) {
		if (!key.startsWith(prefix) || current.has(key)) continue;
		throw new Error(
			`GOFRONT_OUTPUT_SNAPSHOT=verify: ${key} changed: recorded ${section[key]}, got <absent>. Re-record with GOFRONT_OUTPUT_SNAPSHOT=record if the change is intended.`,
		);
	}
}

// The unminified build's emitted artifacts: every `app.*` file in `dir` —
// app.js, plus app.wasm/app.wasm.map/app.wat when the project links wasm
// packages — keyed by `<prefix><name>` and sorted.
export function collectAppArtifacts(dir, prefix) {
	return readdirSync(dir)
		.filter((f) => f.startsWith("app.") && statSync(join(dir, f)).isFile())
		.sort()
		.map((f) => ({ key: `${prefix}${f}`, hash: hashFile(join(dir, f)) }));
}

// Every file below `dir`, keyed by `<prefix><relPath>` with forward-slash
// relative paths and sorted — the minified build's output directory holds
// only emitted files.
export function collectDirArtifacts(dir, prefix) {
	const out = [];
	const walk = (d, relBase) => {
		for (const entry of readdirSync(d, { withFileTypes: true })) {
			const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
			const full = join(d, entry.name);
			if (entry.isDirectory()) walk(full, rel);
			else out.push({ key: `${prefix}${rel}`, hash: hashFile(full) });
		}
	};
	walk(dir, "");
	out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	return out;
}

function sortKeysDeep(value) {
	if (Array.isArray(value)) return value.map(sortKeysDeep);
	if (value && typeof value === "object") {
		const out = {};
		for (const key of Object.keys(value).sort()) {
			out[key] = sortKeysDeep(value[key]);
		}
		return out;
	}
	return value;
}

// Writes the `examples` section into the snapshot file, keeping the file's
// other sections (the unit-test `unit` section), with sorted keys and an
// atomic temp-file + rename.  The section is replaced, not merged per key:
// this script builds every example on every run, so stale keys from renamed
// or removed artifacts are cleaned up automatically.
export function writeExamplesSection(entries, path = exampleSnapshotPath()) {
	let doc = {};
	try {
		const parsed = JSON.parse(readFileSync(path, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
			doc = parsed;
		}
	} catch {}
	doc.examples = entries;
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(sortKeysDeep(doc), null, 2)}\n`);
	renameSync(tmp, path);
	examplesSectionCache.delete(resolve(path));
}

function main() {
	const mode = exampleSnapshotMode();
	const path = exampleSnapshotPath();
	const recorded = {};
	const names = listExamples(ROOT);
	for (const name of names) {
		run([`example/${name}/src`, "-o", `example/${name}/app.js`]);
		snapshotPhase(
			mode,
			path,
			`example/${name}/unminified/`,
			collectAppArtifacts(
				join(ROOT, "example", name),
				`example/${name}/unminified/`,
			),
			recorded,
		);
	}
	const tmp = mkdtempSync(join(tmpdir(), "gofront-examples-"));
	try {
		for (const name of names) {
			const out = join(tmp, name);
			mkdirSync(out, { recursive: true });
			run(["build", `example/${name}`, "-o", out]);
			try {
				checkBundle(out);
			} catch (e) {
				console.error(
					`minified build of example/${name} is invalid: ${e.message}`,
				);
				process.exit(1);
			}
			snapshotPhase(
				mode,
				path,
				`example/${name}/minified/`,
				collectDirArtifacts(out, `example/${name}/minified/`),
				recorded,
			);
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
	if (mode === "record") writeExamplesSection(recorded, path);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	try {
		main();
	} catch (e) {
		// Snapshot failures are user-facing gate errors; print the message and
		// exit non-zero instead of dumping a stack.
		console.error(String(e?.message ?? e));
		process.exit(1);
	}
}
