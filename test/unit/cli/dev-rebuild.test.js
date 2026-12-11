// GoFront test suite — dev-rebuild benchmark (test/perf/dev-rebuild.js)
//
// Checks the exported benchmark structure: the declared-target `wasm` case
// next to the JS cases, and the `--only` selection.

import { CASES, parseArgs } from "../../../test/perf/dev-rebuild.js";
import {
	assert,
	assertEqual,
	assertThrows,
	section,
	test,
} from "../helpers.js";

section("Dev rebuild benchmark — case list");

test("declared-target hybrid case carries the 180 ms wasm gate", () => {
	const wasmCases = CASES.filter((c) => c.forceTarget === undefined);
	assertEqual(
		wasmCases.map((c) => c.name).join(","),
		"hybrid",
		"exactly one case builds the declared targets",
	);
	assertEqual(wasmCases[0].gateMs, 180);
});

test("the JS cases keep forceTarget js and the 35 ms gate", () => {
	const jsCases = CASES.filter((c) => c.forceTarget === "js");
	assertEqual(jsCases.map((c) => c.name).join(","), "gom,simple");
	for (const c of jsCases) assertEqual(c.gateMs, 35);
});

section("Dev rebuild benchmark — parseArgs");

test("--only selects exactly one case", () => {
	assertEqual(parseArgs(["--only", "hybrid"]).only, "hybrid");
	const selected = CASES.filter(
		(c) =>
			parseArgs(["--only", "hybrid"]).only === undefined || c.name === "hybrid",
	);
	assertEqual(selected.length, 1);
	assertEqual(selected[0].name, "hybrid");
});

test("an unknown --only name is a usage error", () => {
	assertThrows(
		() => parseArgs(["--only", "nope"]),
		"--only: unknown example 'nope'",
	);
	assertThrows(() => parseArgs(["--only"]), "--only needs a case name");
});

test("default and --json parsing still work", () => {
	assertEqual(parseArgs([]).only, undefined);
	assert(parseArgs(["--json"]).json, "--json is parsed");
	assertEqual(parseArgs(["--runs", "5"]).runs, 5);
});
