// Dev rebuild benchmark
//
// Measures what `gofront dev` does on a save: one file of the example's
// package is edited and the build reruns against the cache the earlier builds
// filled.  Gate: every case's median warm rebuild stays under its own gate.
// The `gom`/`simple` cases build the JS target (`forceTarget: "js"`, 35 ms);
// the `hybrid` case builds the example's declared targets (`sim` is `wasm`),
// gated at 200 ms.
//
// Usage:
//   node test/perf/dev-rebuild.js [--runs 20] [--json] [--only <name>]

import {
	appendFileSync,
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { runDevBuild } from "../../src/cli/cli-core.js";
import { PackageCache } from "../../src/link/package-cache.js";

// One benchmark case. `forceTarget: undefined` builds the example's declared
// targets (the WASM path); the JS cases pin `forceTarget: "js"`.
export const CASES = [
	{ name: "gom", forceTarget: "js", gateMs: 35 },
	{ name: "simple", forceTarget: "js", gateMs: 35 },
	{ name: "hybrid", forceTarget: undefined, gateMs: 200 },
];

const exampleDir = (name) =>
	fileURLToPath(new URL(`../../example/${name}/`, import.meta.url));

export function parseArgs(argv) {
	const flag = (name, dflt) => {
		const i = argv.indexOf(`--${name}`);
		return i === -1 ? dflt : argv[i + 1];
	};
	const runs = Number(flag("runs", 20));
	const json = argv.includes("--json");
	const onlyIndex = argv.indexOf("--only");
	if (onlyIndex !== -1) {
		const name = argv[onlyIndex + 1];
		if (!name || name.startsWith("--"))
			throw new Error("--only needs a case name");
		if (!CASES.some((c) => c.name === name))
			throw new Error(`--only: unknown example '${name}'`);
		return { runs, json, only: name };
	}
	return { runs, json, only: undefined };
}

const median = (xs) => {
	const s = [...xs].sort((a, b) => a - b);
	return s[Math.floor(s.length / 2)];
};

const WARMUP = 3;

// Rebuilds a copy of the example after appending a comment to `main.go`, the
// way a save changes a file: new size and a new modification time.
function measure({ name, forceTarget, gateMs }, runs) {
	const work = mkdtempSync(join(tmpdir(), "gofront-dev-rebuild-"));
	try {
		const srcDir = join(work, "src");
		cpSync(join(exampleDir(name), "src"), srcDir, { recursive: true });
		const edited = join(srcDir, "main.go");
		const config = {
			srcDir,
			isDir: true,
			outputFile: join(work, "app.js"),
			sourceMap: true,
			minify: false,
			mangle: false,
			forceTarget,
			packageCache: new PackageCache(),
		};
		const coldStart = performance.now();
		runDevBuild(config);
		const coldMs = performance.now() - coldStart;
		const times = [];
		let clock = Date.now() + 10_000;
		for (let i = 0; i < WARMUP + runs; i++) {
			appendFileSync(edited, `\n// edit ${i}\n`);
			clock += 1000;
			utimesSync(edited, new Date(clock), new Date(clock));
			const start = performance.now();
			runDevBuild(config, "main.go");
			const ms = performance.now() - start;
			if (i >= WARMUP) times.push(ms);
		}
		const warm = readFileSync(config.outputFile, "utf8");
		return {
			name,
			coldMs,
			medianMs: median(times),
			bytes: warm.length,
			gateMs,
		};
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

export function run(argv = process.argv.slice(2)) {
	const { runs, json, only } = parseArgs(argv);
	const cases = CASES.filter((c) => only === undefined || c.name === only);
	const results = cases.map((c) => measure(c, runs));
	if (json) {
		console.log(JSON.stringify(results));
	} else {
		console.log("Dev rebuild (median of warm rebuilds)");
		for (const r of results)
			console.log(
				`  ${r.name.padEnd(8)} ${r.medianMs.toFixed(1).padStart(6)} ms  (cold ${r.coldMs.toFixed(0)} ms, gate ${r.gateMs} ms)`,
			);
	}
	const slow = results.filter((r) => r.medianMs >= r.gateMs);
	if (slow.length > 0) {
		console.error(
			`FAIL: median rebuild must stay under its gate: ${slow.map((r) => `${r.name} ${r.medianMs.toFixed(1)} ms (gate ${r.gateMs})`).join(", ")}`,
		);
		process.exitCode = 1;
	}
}

// Direct run: `node test/perf/dev-rebuild.js …`.
if (
	process.argv[1]?.endsWith("dev-rebuild.js") &&
	import.meta.url === `file://${process.argv[1]}`
) {
	run();
}
