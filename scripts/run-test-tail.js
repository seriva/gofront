// Runs post-unit checks for `npm test`: zero-alloc and the growth gate first,
// each alone so their measurements stay noise-free, then the remaining
// independent checks in parallel.

import { spawn } from "node:child_process";

// Child env without the output snapshot variables: the tail scripts (perf
// gates and the example test runner) never record into or verify against the
// real snapshot.
const childEnv = { ...process.env };
delete childEnv.GOFRONT_OUTPUT_SNAPSHOT;
delete childEnv.GOFRONT_OUTPUT_SNAPSHOT_FILE;

function runStep(cmd, args, { inherit = false } = {}) {
	return new Promise((resolve) => {
		const child = spawn(cmd, args, {
			stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
			env: childEnv,
		});
		let out = "";
		let err = "";
		if (!inherit) {
			child.stdout.on("data", (c) => {
				out += c;
			});
			child.stderr.on("data", (c) => {
				err += c;
			});
		}
		child.on("close", (code, signal) => {
			resolve({
				code: code ?? (signal ? 1 : 0),
				out,
				err,
			});
		});
	});
}

const zeroAlloc = await runStep(process.execPath, ["test/perf/zero-alloc.js"], {
	inherit: true,
});
if (zeroAlloc.code !== 0) process.exit(zeroAlloc.code);

const growth = await runStep(process.execPath, ["test/perf/growth.js"], {
	inherit: true,
});
if (growth.code !== 0) process.exit(growth.code);

const parallelSteps = [
	[process.execPath, ["test/perf/bce-mathx.js"]],
	[process.execPath, ["test/perf/bundle-size.js"]],
	[process.execPath, ["src/index.js", "test", "--dom", "example/..."]],
];

const results = await Promise.all(
	parallelSteps.map(([cmd, args]) => runStep(cmd, args)),
);

let exitCode = 0;
for (const res of results) {
	if (res.out) process.stdout.write(res.out);
	if (res.err) process.stderr.write(res.err);
	if (res.code !== 0 && exitCode === 0) exitCode = res.code;
}
process.exit(exitCode);
