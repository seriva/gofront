// GoFront test suite — repository paths cited in the design plans
//
// Every backticked `src/…`, `stdlib/…`, `test/…` and `scripts/…` path in a
// plan must exist, except paths the plan creates itself (listed per plan,
// with the reason).  Keeps plans from drifting away from the source tree.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assert, assertEqual, section, test, withTempDir } from "../helpers.js";

// Repo root from this file's location, never from the working directory.
const REPO_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

const ROOTS = ["src", "stdlib", "test", "scripts"];

// Pinned files checked even though they are not plans with a Status line.
const PINNED = ["plans/roadmap.md"];

// Every active plan (see discoverActivePlans) plus the pinned files is checked
// against the real tree.  EXEMPT lists, per plan, the paths it cites that do
// not exist yet; each entry is a glob (braces allowed) matched against the
// normalized path, with the reason.  Keep each list as small as the plan allows.
const EXEMPT = {
	"plans/roadmap.md": [
		["src/backend/wasm/stdlib/{core,io}.js", "dissolved by runtime-pruning"],
		["src/backend/js/stdlib/{shared,simd}.js", "dissolved by runtime-pruning"],
		[
			"src/typechecker/stdlib/{core,extended}.js",
			"collapsed into stdlib/index.js",
		],
	],
	"plans/v2.2.0/js-codegen-semantics-plan.md": [
		["src/backend/shared/elided-ptr.js", "created by this plan"],
	],
	"plans/v2.2.0/test-suite-hardening-plan.md": [
		[
			"src/backend/shared/elided-ptr.js",
			"created by js-codegen-semantics-plan.md; cited here",
		],
		[
			"test/unit/compiler/dead-exports.test.js",
			"created by post-2.0-cleanup-plan.md; cited here",
		],
	],
};

const PLANS = discoverActivePlans(REPO_ROOT, PINNED);

// ── Path extraction ──────────────────────────────────────────

function expandBraces(s) {
	const m = s.match(/\{([^{}]*)\}/);
	if (!m) return [s];
	return m[1]
		.split(",")
		.flatMap((alt) =>
			expandBraces(s.slice(0, m.index) + alt + s.slice(m.index + m[0].length)),
		);
}

// Normalized path candidates from the inline code spans of a markdown text.
// A span may hold a command (`git mv a b`), so it is split on whitespace.
// Fenced code blocks are skipped: they hold commands and sample output, not
// references.  Handled forms: trailing punctuation, `./` prefix, `:12` or
// `#L12` suffixes (also ranges, comma lists and symbol names), `{a,b}` alternatives and `<name>` placeholders (both
// become wildcards).  Excluded on purpose: tokens that do not start with one
// of ROOTS (`*/stdlib/`, bare `wasm/index.js` shorthand) and `…`/`...`
// elisions, which are not paths.  Arguments of a `node test/unit/run.js`
// span are mapped under `test/unit/`.
export function extractPlanPaths(markdown) {
	const prose = markdown.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, "");
	const out = new Set();
	for (const span of prose.matchAll(/`([^`\n]+)`/g)) {
		const words = span[1].split(/\s+/);
		const runner = words.some((w) => w.endsWith("test/unit/run.js"));
		for (const word of words) {
			const cleaned = cleanWord(word);
			const rel =
				runner && isRunnerArg(cleaned) ? `test/unit/${cleaned}` : cleaned;
			if (!ROOTS.some((r) => rel === r || rel.startsWith(`${r}/`))) continue;
			if (rel.includes("…") || rel.includes("...")) continue;
			for (const p of expandBraces(rel)) out.add(p.replace(/<[^>/]+>/g, "*"));
		}
	}
	return [...out].sort();
}

// Strip quoting, trailing punctuation, `./` and any line or symbol suffix:
// `:10,20-25`, `:508–559`, `:~425-460`, `:emitBinaryExpr`, `#L5-L9`.
function cleanWord(word) {
	return word
		.replace(/^[("'[]+/, "")
		.replace(/[)"',;.\]]+$/, "")
		.replace(/^\.\//, "")
		.replace(/(:[~\d][\d,~–-]*|:[A-Za-z_]\w*|#L\d+.*)$/, "");
}

// An argument of `node test/unit/run.js`: a test file path relative to test/unit/.
function isRunnerArg(word) {
	return word.endsWith(".test.js") && !word.startsWith("test/");
}

// ── Matching ─────────────────────────────────────────────────

function globToRegExp(glob) {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*") {
			if (glob[i + 1] === "*") {
				i++;
				if (glob[i + 1] === "/") {
					i++;
					re += "(?:.*/)?"; // `**/` also matches zero directories
				} else {
					re += ".*";
				}
			} else {
				re += "[^/]*";
			}
		} else {
			re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`^${re}$`);
}

// Every file and directory below the roots, as repo-relative posix paths.
function listTree(root) {
	const all = [];
	const walk = (rel) => {
		for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
			if (e.name === "node_modules" || e.name === ".git") continue;
			const p = `${rel}/${e.name}`;
			all.push(e.isDirectory() ? `${p}/` : p);
			if (e.isDirectory()) walk(p);
		}
	};
	for (const r of ROOTS) if (existsSync(join(root, r))) walk(r);
	return all;
}

// Paths from `paths` that do not exist under `root` and are not exempt.
export function findMissingPaths(paths, root, exempt = []) {
	const exemptRes = exempt.flatMap(expandBraces).map(globToRegExp);
	const tree = paths.some((p) => p.includes("*")) ? listTree(root) : [];
	return paths.filter((p) => {
		if (exemptRes.some((re) => re.test(p))) return false;
		if (p.includes("*")) {
			const re = globToRegExp(p);
			return !tree.some((t) => re.test(t) || re.test(t.replace(/\/$/, "")));
		}
		const full = join(root, p);
		if (!existsSync(full)) return true;
		return p.endsWith("/") && !statSync(full).isDirectory();
	});
}

// Exempt entries (brace-expanded) that are no longer needed: the entry cites
// nothing in `paths`, or every path it cites now exists under `root`.
export function findStaleExempt(paths, root, exempt) {
	const stale = [];
	for (const e of exempt.flatMap(expandBraces)) {
		const re = globToRegExp(e);
		const cited = paths.filter((p) => re.test(p));
		if (cited.length === 0) stale.push(`${e} (cites nothing)`);
		else if (findMissingPaths(cited, root).length === 0)
			stale.push(`${e} (every cited path exists)`);
	}
	return stale;
}

// Active plans under `<root>/plans/` (Draft or In Progress, never `archive/`)
// plus the `pinned` files, as sorted repo-relative paths.
export function discoverActivePlans(root, pinned = []) {
	const found = new Set(pinned);
	const walk = (rel) => {
		if (!existsSync(join(root, rel))) return;
		for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
			const p = `${rel}/${e.name}`;
			if (e.isDirectory()) {
				if (e.name !== "archive") walk(p);
			} else if (e.name.endsWith(".md") && isActivePlan(join(root, p))) {
				found.add(p);
			}
		}
	};
	walk("plans");
	return [...found].sort();
}

function isActivePlan(file) {
	return /^\*\*Status:\*\*\s*(?:Draft|In Progress)\b(?!\s*\|)/m.test(
		readFileSync(file, "utf8"),
	);
}

// EXEMPT keys naming a plan that is not among the `checked` plan files.
export function findStaleExemptKeys(checked, keys) {
	return keys.filter((k) => !checked.includes(k));
}

// ── Extraction ───────────────────────────────────────────────

section("Plan paths — extraction");

test("picks backticked repo paths and ignores other spans", () => {
	const md = "See `src/a.js`, `npm run build`, `docs/x.md` and `test/unit/`.";
	assertEqual(extractPlanPaths(md).join(","), "src/a.js,test/unit/");
});

test("splits commands, strips punctuation, line numbers and ./", () => {
	const md =
		"`git mv test/e2e/perf test/perf`, `./scripts/x.js:12-14`, `(src/y.js)`.";
	assertEqual(
		extractPlanPaths(md).join(","),
		"scripts/x.js,src/y.js,test/e2e/perf,test/perf",
	);
});

test("normalizes every line and symbol suffix form to the bare file", () => {
	const md = [
		"`src/compiler.js:10,20-25,30`",
		"`src/backend/js/index.js:508–559`",
		"`src/backend/wasm/monomorph.js:~425-460`",
		"`src/backend/wasm/emit-exprs.js:emitBinaryExpr`",
		"`src/link/x.js#L5-L9`",
	].join(" ");
	assertEqual(
		extractPlanPaths(md).join(","),
		"src/backend/js/index.js,src/backend/wasm/emit-exprs.js,src/backend/wasm/monomorph.js,src/compiler.js,src/link/x.js",
	);
});

test("maps run.js shorthand arguments to test/unit and leaves other spans alone", () => {
	const md =
		"`node test/unit/run.js stdlib/fmt.test.js wasm/simd.test.js` `stdlib/fmt/print.go` `node test/unit/run.js --grep foo test/unit/cli/a.test.js`";
	assertEqual(
		extractPlanPaths(md).join(","),
		"stdlib/fmt/print.go,test/unit/cli/a.test.js,test/unit/run.js,test/unit/stdlib/fmt.test.js,test/unit/wasm/simd.test.js",
	);
});

test("expands braces and turns placeholders into wildcards", () => {
	const md = "`src/b/{js,wasm}/n.js` `stdlib/<pkg>/*.go`";
	assertEqual(
		extractPlanPaths(md).join(","),
		"src/b/js/n.js,src/b/wasm/n.js,stdlib/*/*.go",
	);
});

test("skips fenced blocks, elisions and non-root shorthand", () => {
	const md = "```\n`src/in-fence.js`\n```\n`src/…` `*/stdlib/` `wasm/index.js`";
	assertEqual(extractPlanPaths(md).length, 0);
});

// ── Existence ────────────────────────────────────────────────

section("Plan paths — existence");

const FILES = {
	"src/a.js": "",
	"src/cli/x.js": "",
	"stdlib/m/m.go": "",
	"test/unit/t.test.js": "",
};

test("reports a missing file, accepts files and directories", () => {
	withTempDir(FILES, (dir) => {
		const missing = findMissingPaths(
			["src/a.js", "src/cli/", "src/gone.js", "src/cli-core.js"],
			dir,
		);
		assertEqual(missing.join(","), "src/gone.js,src/cli-core.js");
	});
});

test("a trailing slash needs a directory, not a file", () => {
	withTempDir(FILES, (dir) => {
		assertEqual(findMissingPaths(["src/a.js/"], dir).join(","), "src/a.js/");
	});
});

test("globs need at least one match; ** crosses directories", () => {
	withTempDir(FILES, (dir) => {
		const missing = findMissingPaths(
			["src/cli/*", "src/*.js", "stdlib/**/*.go", "src/none/*", "test/*/*.rs"],
			dir,
		);
		assertEqual(missing.join(","), "src/none/*,test/*/*.rs");
	});
});

test("exempt globs hide paths a plan creates itself", () => {
	withTempDir(FILES, (dir) => {
		const missing = findMissingPaths(
			["src/new.js", "test/unit/s/a.test.js", "test/unit/s/h.js", "src/x.js"],
			dir,
			["src/new.js", "test/unit/s/*"],
		);
		assertEqual(missing.join(","), "src/x.js");
	});
});

test("the root comes from the test file, not the working directory", () => {
	assert(existsSync(join(REPO_ROOT, "package.json")), "REPO_ROOT is the repo");
	assert(
		existsSync(join(REPO_ROOT, "test/unit/compiler/plan-paths.test.js")),
		"REPO_ROOT holds this test",
	);
});

test("an exempt entry is stale once every path it cites exists", () => {
	const paths = ["src/a.js", "src/new.js", "test/unit/s/a.test.js"];
	const exempt = ["src/new.js", "test/unit/s/*"];
	withTempDir(FILES, (dir) => {
		assertEqual(findStaleExempt(paths, dir, exempt).join(","), "");
	});
	withTempDir({ ...FILES, "src/new.js": "" }, (dir) => {
		assertEqual(
			findStaleExempt(paths, dir, exempt).join(","),
			"src/new.js (every cited path exists)",
		);
	});
	withTempDir({ ...FILES, "test/unit/s/a.test.js": "" }, (dir) => {
		assertEqual(
			findStaleExempt(paths, dir, exempt).join(","),
			"test/unit/s/* (every cited path exists)",
		);
	});
});

test("an exempt entry that cites nothing is stale", () => {
	withTempDir(FILES, (dir) => {
		assertEqual(
			findStaleExempt(["src/a.js"], dir, ["src/{x,a}.js"]).join(","),
			"src/x.js (cites nothing),src/a.js (every cited path exists)",
		);
	});
});

// ── Plan discovery ───────────────────────────────────────────

section("Plan paths — discovery");

const planDoc = (status) => `# P\n\n**Version:** v9\n**Status:** ${status}  \n`;

test("discoverActivePlans returns Draft and In Progress plans plus pinned files", () => {
	withTempDir(
		{
			"plans/roadmap.md": "# Roadmap\n",
			"plans/template.md": planDoc(
				"Draft | In Progress | Completed (YYYY-MM-DD)",
			),
			"plans/v9/a-plan.md": planDoc("Draft"),
			"plans/v9/b-plan.md": planDoc("In Progress"),
			"plans/v9/c-plan.md": planDoc("Completed (2026-01-01)"),
			"plans/archive/d-plan.md": planDoc("Draft"),
			"plans/v9/notes.txt": "**Status:** Draft\n",
		},
		(dir) => {
			assertEqual(
				discoverActivePlans(dir, ["plans/roadmap.md"]).join(","),
				"plans/roadmap.md,plans/v9/a-plan.md,plans/v9/b-plan.md",
			);
		},
	);
});

test("discoverActivePlans tolerates a missing plans directory and pinned duplicates", () => {
	withTempDir((dir) => {
		assertEqual(
			discoverActivePlans(dir, ["plans/roadmap.md"]).join(","),
			"plans/roadmap.md",
		);
	});
	withTempDir({ "plans/roadmap.md": planDoc("Draft") }, (dir) => {
		assertEqual(
			discoverActivePlans(dir, ["plans/roadmap.md"]).join(","),
			"plans/roadmap.md",
		);
	});
});

test("an exempt key for a plan that is not checked is stale", () => {
	const checked = ["plans/a.md", "plans/b.md"];
	assertEqual(
		findStaleExemptKeys(checked, ["plans/b.md", "plans/gone.md"]).join(","),
		"plans/gone.md",
	);
	assertEqual(findStaleExemptKeys(checked, ["plans/a.md"]).join(","), "");
});

// ── The real plans ───────────────────────────────────────────

for (const file of PLANS) {
	const exempt = (EXEMPT[file] ?? []).map(([glob]) => glob);
	section(`Plan paths — ${file}`);

	test(`every path cited in ${file} exists`, () => {
		const paths = extractPlanPaths(readFileSync(join(REPO_ROOT, file), "utf8"));
		assert(paths.length > 0, `${file} cites no repo paths`);
		const missing = findMissingPaths(paths, REPO_ROOT, exempt);
		assert(missing.length === 0, `missing in ${file}: ${missing.join(", ")}`);
	});

	test(`${file}: every exempt entry is still needed`, () => {
		const paths = extractPlanPaths(readFileSync(join(REPO_ROOT, file), "utf8"));
		const stale = findStaleExempt(paths, REPO_ROOT, exempt);
		assert(
			stale.length === 0,
			`stale exempt entries in ${file}: ${stale.join(", ")}`,
		);
	});
}

section("Plan paths — exempt keys");

test("every EXEMPT key names a plan that is checked", () => {
	const stale = findStaleExemptKeys(PLANS, Object.keys(EXEMPT));
	assert(
		stale.length === 0,
		`EXEMPT keys for unchecked plans: ${stale.join(", ")}`,
	);
});
