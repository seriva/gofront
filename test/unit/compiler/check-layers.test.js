// GoFront test suite — architecture layer guard (scripts/check-layers.js)

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import {
	ALLOW,
	findCrossBackendImports,
	findLayerGaps,
	findStaleExemptions,
	findStrayExports,
	PENDING_CROSS,
} from "../../../scripts/check-layers.js";
import {
	assert,
	assertContains,
	assertEqual,
	ROOT,
	section,
	test,
	withTempDir,
} from "../helpers.js";

const TOML = `
[[layers]]
name  = "top"
paths = ["src/a.js", "src/pkg/*"]
order = 1

[[layers]]
name  = "deep"
paths = ["stdlib/enc/**", "stdlib/flat/*"]
order = 2
`;

// ── findLayerGaps ────────────────────────────────────────────

section("Layer guard — findLayerGaps");

test("a fully layered file list has no gaps", () => {
	const gaps = findLayerGaps(TOML, [
		"src/a.js",
		"src/pkg/b.js",
		"stdlib/enc/x/y.go",
		"stdlib/flat/z.go",
	]);
	assertEqual(gaps.unlayered.length, 0);
	assertEqual(gaps.dead.length, 0);
});

test("flags an unlayered file", () => {
	const gaps = findLayerGaps(TOML, ["src/a.js", "src/orphan.js"]);
	assertEqual(gaps.unlayered.join(","), "src/orphan.js");
});

test("flags a dead glob", () => {
	const gaps = findLayerGaps(TOML, ["src/a.js", "src/pkg/b.js"]);
	assert(gaps.dead.includes("stdlib/enc/**"), "stdlib/enc/** is dead");
	assert(gaps.dead.includes("stdlib/flat/*"), "stdlib/flat/* is dead");
	assert(!gaps.dead.includes("src/a.js"), "src/a.js matches a file");
});

test("a single * matches one directory level only", () => {
	const files = ["src/a.js", "src/pkg/b.js", "src/pkg/sub/c.js"];
	const gaps = findLayerGaps(TOML, files);
	assertEqual(gaps.unlayered.join(","), "src/pkg/sub/c.js");
});

test("** matches nested directories", () => {
	const gaps = findLayerGaps(TOML, [
		"stdlib/enc/a.go",
		"stdlib/enc/b/c.go",
		"stdlib/enc/b/d/e.go",
		"stdlib/flat/f.go",
		"src/a.js",
		"src/pkg/b.js",
	]);
	assertEqual(gaps.unlayered.length, 0);
});

test("ALLOW exempts an unlayered file", () => {
	const gaps = findLayerGaps(
		TOML,
		["src/a.js", "src/pkg/b.js", "stdlib/math/extra.go"],
		{ "stdlib/math/extra.go": "imports math/bits" },
	);
	assertEqual(gaps.unlayered.length, 0);
});

test("a glob only matches the exact path, not a substring", () => {
	const gaps = findLayerGaps(TOML, ["src/a.js", "src/a.jsx", "xsrc/a.js"]);
	assertEqual(gaps.unlayered.sort().join(","), "src/a.jsx,xsrc/a.js");
});

// ── findCrossBackendImports ──────────────────────────────────

section("Layer guard — findCrossBackendImports");

test("flags a js to wasm import", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/js/x.js": 'import { f } from "../wasm/y.js";\n',
		},
		[],
	);
	assertEqual(found.length, 1);
	assertEqual(found[0].from, "src/backend/js/x.js");
	assertEqual(found[0].to, "src/backend/wasm/y.js");
});

test("flags a wasm to js import that is not allowlisted", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/wasm/stdlib/q.js":
				'import { f } from "../../js/other.js";\n',
		},
		[],
	);
	assertEqual(found.length, 1);
	assertEqual(found[0].to, "src/backend/js/other.js");
});

// An allowlisted pair: the mechanism stays tested while the real list is empty.
const ALLOW_CROSS = [
	["src/backend/wasm/boundary.js", "src/backend/js/runtime.js"],
];

test("passes an allowlisted cross-backend edge", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/wasm/boundary.js": 'import { H } from "../js/runtime.js";\n',
		},
		ALLOW_CROSS,
	);
	assertEqual(found.length, 0);
});

test("only the exact allowlisted pair passes", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/wasm/boundary.js": 'import { H } from "../js/emit.js";\n',
		},
		ALLOW_CROSS,
	);
	assertEqual(found.length, 1);
});

test("shared and same-backend imports are fine", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/js/a.js":
				'import { x } from "./b.js";\nimport { y } from "../shared/z.js";\n',
			"src/backend/wasm/a.js":
				'export { q } from "./b.js";\nimport("../shared/z.js");\n',
			"src/lower/a.js": 'import { x } from "../backend/wasm/b.js";\n',
		},
		[],
	);
	assertEqual(found.length, 0);
});

test("detects re-exports and dynamic imports", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/js/a.js": 'export * from "../wasm/b.js";\n',
			"src/backend/wasm/a.js": 'const m = await import("../js/b.js");\n',
		},
		[],
	);
	assertEqual(found.length, 2);
});

test("bare package specifiers are ignored", () => {
	const found = findCrossBackendImports(
		{ "src/backend/js/a.js": 'import fs from "node:fs";\n' },
		[],
	);
	assertEqual(found.length, 0);
});

test("flags a dynamic import written as a template literal", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/js/a.js": "const m = await import(`../wasm/emit.js`);\n",
		},
		[],
	);
	assertEqual(found.length, 1);
	assertEqual(found[0].to, "src/backend/wasm/emit.js");
});

test("flags shared code that imports a backend", () => {
	const found = findCrossBackendImports(
		{
			"src/backend/shared/x.js": 'import { H } from "../js/runtime.js";\n',
			"src/backend/shared/y.js": 'export { E } from "../wasm/emit.js";\n',
		},
		[],
	);
	assertEqual(
		found.map((x) => `${x.from} -> ${x.to}`).join(","),
		"src/backend/shared/x.js -> src/backend/js/runtime.js,src/backend/shared/y.js -> src/backend/wasm/emit.js",
	);
});

test("shared code may import shared code", () => {
	const found = findCrossBackendImports(
		{ "src/backend/shared/x.js": 'import { y } from "./y.js";\n' },
		[],
	);
	assertEqual(found.length, 0);
});

// ── findStaleExemptions ──────────────────────────────────────

section("Layer guard — findStaleExemptions");

test("an ALLOW key for a missing file is stale", () => {
	const stale = findStaleExemptions({
		tomlText: TOML,
		files: ["src/a.js"],
		sources: {},
		allow: { "stdlib/gone.go": "reason" },
		allowCross: [],
	});
	assertEqual(
		stale.join("\n"),
		"ALLOW entry for a missing file: stdlib/gone.go",
	);
});

test("an ALLOW key for a file a layer now covers is stale", () => {
	const stale = findStaleExemptions({
		tomlText: TOML,
		files: ["src/a.js"],
		sources: {},
		allow: { "src/a.js": "reason" },
		allowCross: [],
	});
	assertEqual(
		stale.join("\n"),
		"ALLOW entry for a file a layer already covers: src/a.js",
	);
});

test("a PENDING_CROSS pair with no matching import is stale", () => {
	const stale = findStaleExemptions({
		tomlText: TOML,
		files: [],
		sources: { "src/backend/js/a.js": 'import { x } from "./b.js";\n' },
		allow: {},
		allowCross: [["src/backend/js/a.js", "src/backend/wasm/b.js"]],
	});
	assertEqual(
		stale.join("\n"),
		"cross-backend allowlist entry with no matching import: src/backend/js/a.js -> src/backend/wasm/b.js",
	);
});

test("used exemptions are not stale", () => {
	const stale = findStaleExemptions({
		tomlText: TOML,
		files: ["src/a.js", "stdlib/math/extra.go"],
		sources: {
			"src/backend/wasm/boundary.js": 'import { H } from "../js/runtime.js";\n',
		},
		allow: { "stdlib/math/extra.go": "reason" },
		allowCross: [["src/backend/wasm/boundary.js", "src/backend/js/runtime.js"]],
	});
	assertEqual(stale.length, 0);
});

// ── findStrayExports ────────────────────────────────────────

section("Layer guard — findStrayExports");

const STRAY_SRC = { "src/m.js": "export const f = 1;\n" };

test("flags an export used in no other file", () => {
	const found = findStrayExports(STRAY_SRC, { ...STRAY_SRC });
	assertEqual(found.map((x) => `${x.file} ${x.name}`).join(","), "src/m.js f");
});

test("an import in another src file counts as a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		...STRAY_SRC,
		"src/n.js": 'import { f } from "./m.js";\n',
	});
	assertEqual(found.length, 0);
});

test("an import in a test counts as a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"test/m.test.js": 'import { f } from "../src/m.js";\n',
	});
	assertEqual(found.length, 0);
});

test("a re-export through an export list counts as a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/bar.js": 'export { f } from "./m.js";\n',
	});
	assertEqual(found.length, 0);
});

test("a destructured dynamic import counts as a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"test/x.test.js": 'const { f } = await import("../src/m.js");\n',
	});
	assertEqual(found.length, 0);
});

test("createRequire member access counts as a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"test/x.test.js":
			'const m = createRequire(import.meta.url)("../src/m.js");\nm.f;\n',
	});
	assertEqual(found.length, 0);
});

test("a mention in a comment or string is not a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/n.js": '// see `f` in m.js\nconst s = "f";\n',
	});
	assertEqual(found.map((x) => x.name).join(","), "f");
});

test("a local of the same name in another file is not a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/n.js": "const f = 2;\nexport const g = f;\n",
	});
	assertEqual(found.map((x) => x.name).join(","), "f");
});

test("an import from a different file is not a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/n.js": 'import { f } from "./other.js";\n',
	});
	assertEqual(found.map((x) => x.name).join(","), "f");
});

test("a commented-out import is not a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/n.js": '// import { f } from "./m.js";\n',
	});
	assertEqual(found.map((x) => x.name).join(","), "f");
});

test("a namespace import counts the members it reads", () => {
	const src = { "src/m.js": "export const f = 1;\nexport const g = 2;\n" };
	const found = findStrayExports(src, {
		"test/x.test.js": 'import * as m from "../src/m.js";\nm.f;\n',
	});
	assertEqual(found.map((x) => x.name).join(","), "g");
});

test("a namespace import counts names it looks up by string", () => {
	const found = findStrayExports(STRAY_SRC, {
		"test/x.test.js":
			'import * as m from "../src/m.js";\nfor (const n of ["f"]) n in m;\n',
	});
	assertEqual(found.length, 0);
});

test("an export-star re-export counts every export as used", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/all.js": 'export * from "./m.js";\n',
	});
	assertEqual(found.length, 0);
});

test("a module loaded through a createRequire-bound function counts its read members", () => {
	const src = { "src/m.js": "export const f = 1;\nexport const g = 2;\n" };
	const found = findStrayExports(src, {
		"src/l.js":
			'const req = createRequire(import.meta.url);\nexport function load() { return req("./m.js"); }\n',
		"src/u.js": "load().f;\n",
	});
	assertEqual(found.map((x) => x.name).join(","), "g");
});

test("a query suffix on the specifier still resolves", () => {
	const found = findStrayExports(STRAY_SRC, {
		"test/x.test.js": 'const { f } = await import("../src/m.js?fresh");\n',
	});
	assertEqual(found.length, 0);
});

test("an EXPORT_ALLOW entry suppresses the finding", () => {
	const found = findStrayExports(STRAY_SRC, { ...STRAY_SRC }, { f: "kept" });
	assertEqual(found.length, 0);
});

test("a name inside another identifier is not a use", () => {
	const found = findStrayExports(STRAY_SRC, {
		"src/n.js": "const foo = 2;\nlet xf = 3;\n",
	});
	assertEqual(found.map((x) => x.name).join(","), "f");
});

test("an exported alias must be imported under its alias", () => {
	const src = { "src/m.js": "function inner() {}\nexport { inner as f };\n" };
	const byOld = findStrayExports(src, {
		"src/n.js": 'import { inner } from "./m.js";\n',
	});
	assertEqual(byOld.map((x) => x.name).join(","), "f");
	const byAlias = findStrayExports(src, {
		"src/n.js": 'import { f } from "./m.js";\n',
	});
	assertEqual(byAlias.length, 0);
});

// ── Real repository ──────────────────────────────────────────

section("Layer guard — real repository");

function walk(dir, exts, out = []) {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) walk(p, exts, out);
		else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
	}
	return out;
}

const rel = (p) => relative(ROOT, p).split("\\").join("/");
const rules = readFileSync(join(ROOT, ".sentrux/rules.toml"), "utf8");
const repoFiles = [
	...walk(join(ROOT, "src"), [".js"]),
	...walk(join(ROOT, "stdlib"), [".go"]),
].map(rel);

test("every src and stdlib file is in a Sentrux layer", () => {
	const gaps = findLayerGaps(rules, repoFiles);
	assertEqual(gaps.unlayered.join("\n"), "");
});

test("no Sentrux layer glob is dead", () => {
	const gaps = findLayerGaps(rules, repoFiles);
	assertEqual(gaps.dead.join("\n"), "");
});

test("only documented files are exempt from layering", () => {
	assertEqual(Object.keys(ALLOW).join(","), "");
});

// With fmt-types.js in src/backend/shared/ and the wasm error helper gone, no
// cross-backend import is left in the repo.
test("cross-backend imports: none remain", () => {
	const sources = Object.fromEntries(
		repoFiles
			.filter((f) => f.startsWith("src/backend/"))
			.map((f) => [f, readFileSync(join(ROOT, f), "utf8")]),
	);
	const found = findCrossBackendImports(sources, []);
	assertEqual(found.map((x) => `${x.from} -> ${x.to}`).join("\n"), "");
	assertEqual(findCrossBackendImports(sources).length, 0);
	assertEqual(PENDING_CROSS.length, 0);
});

test("no exemption in the real repository is stale", () => {
	const sources = Object.fromEntries(
		repoFiles
			.filter((f) => f.startsWith("src/backend/"))
			.map((f) => [f, readFileSync(join(ROOT, f), "utf8")]),
	);
	const stale = findStaleExemptions({
		tomlText: rules,
		files: repoFiles,
		sources,
	});
	assertEqual(stale.join("\n"), "");
});

test("the guard script fails on each fixture and passes on the real tree", () => {
	const run = (root) =>
		spawnSync(
			process.execPath,
			[join(ROOT, "scripts", "check-layers.js"), ...(root ? [root] : [])],
			{ encoding: "utf8" },
		);
	const real = run();
	assertEqual(real.status, 0);
	const base = {
		".sentrux/rules.toml":
			'[[layers]]\nname = "all"\npaths = ["src/**", "stdlib/**"]\norder = 1\n',
		"src/backend/js/ok.js": 'import { y } from "../shared/y.js";\n',
		"src/backend/shared/y.js": "export const y = 1;\n",
		"stdlib/a/a.go": "package a\n",
	};
	for (const [name, extra, needle] of [
		[
			"template-literal import",
			{ "src/backend/js/t.js": "await import(`../wasm/emit.js`);\n" },
			"cross-backend import: src/backend/js/t.js -> src/backend/wasm/emit.js",
		],
		[
			"shared importing a backend",
			{ "src/backend/shared/x.js": 'import { H } from "../js/runtime.js";\n' },
			"cross-backend import: src/backend/shared/x.js -> src/backend/js/runtime.js",
		],
	]) {
		withTempDir({ ...base, ...extra }, (dir) => {
			const r = run(dir);
			assertEqual(r.status, 1, name);
			assertContains(r.stderr, needle);
		});
	}
});

test("the guard script flags a stray export and passes a fixture whose exports are used", () => {
	const run = (root) =>
		spawnSync(
			process.execPath,
			[join(ROOT, "scripts", "check-layers.js"), ...(root ? [root] : [])],
			{ encoding: "utf8" },
		);
	const rules = '[[layers]]\nname = "all"\npaths = ["src/**"]\norder = 1\n';
	withTempDir(
		{
			".sentrux/rules.toml": rules,
			"src/m.js": "export const stray = 1;\n",
		},
		(dir) => {
			const r = run(dir);
			assertEqual(r.status, 1);
			assertContains(r.stderr, "stray export");
			assertContains(r.stderr, "src/m.js stray");
		},
	);
	withTempDir(
		{
			".sentrux/rules.toml": rules,
			"src/m.js": "export const f = 1;\n",
			"src/bar.js": 'export { f } from "./m.js";\n',
			"src/consumer.js": 'import { f } from "./bar.js";\nconsole.log(f);\n',
			"test/m.test.js": 'import { f } from "../src/m.js";\n',
			"test/d.test.js": 'const { f } = await import("../src/m.js");\n',
			"test/r.test.js":
				'import { createRequire } from "node:module";\nconst m = createRequire(import.meta.url)("../src/m.js");\nm.f;\n',
		},
		(dir) => {
			assertEqual(run(dir).status, 0);
		},
	);
});

test("a missing root reports the rules file and exits 1 without a stack trace", () => {
	const r = spawnSync(
		process.execPath,
		[join(ROOT, "scripts", "check-layers.js"), "no-such-dir"],
		{ encoding: "utf8" },
	);
	assertEqual(r.status, 1);
	assertEqual(
		r.stderr.trim(),
		"check-layers: cannot read no-such-dir/.sentrux/rules.toml",
	);
});
