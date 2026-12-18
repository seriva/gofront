// Architecture layer guard.
//
// Sentrux only supports a linear layer order, and a source file that no layer
// lists is never checked. This script closes both gaps without adding a TOML
// dependency:
//   1. Every src/**/*.js and stdlib/**/*.go file must match a layer glob in
//      .sentrux/rules.toml, and every glob must match at least one file.
//   2. src/backend/js and src/backend/wasm are peers, so neither may import
//      the other, and src/backend/shared (code both use) may import neither
//      (Sentrux cannot express that).
//   3. Every ALLOW and cross-backend allowlist entry is still needed.
//   4. Every export in src/ is imported by another src/, test/ or scripts/
//      file (an EXPORT_ALLOW entry exempts a name).
//
// Run: node scripts/check-layers.js [root]   (exit 1 on any finding)

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

// Unlayered files that are allowed, with the reason.
export const ALLOW = {};

// Cross-backend imports that are allowed by design: [importer, imported].
export const PERMANENT_CROSS = [];

// Known edges that are scheduled for removal. Delete an entry when the move
// that fixes it lands.
export const PENDING_CROSS = [];

export const ALLOW_CROSS = [...PERMANENT_CROSS, ...PENDING_CROSS];

// ── Layer coverage ───────────────────────────────────────────

export function parseLayerGlobs(tomlText) {
	const globs = [];
	for (const chunk of tomlText.split("[[layers]]").slice(1)) {
		const m = chunk.match(/^\s*paths\s*=\s*\[([^\]]*)\]/m);
		if (!m) continue;
		for (const s of m[1].matchAll(/"([^"]+)"/g)) globs.push(s[1]);
	}
	return globs;
}

// `*` matches one path segment, `**` any depth (including none).
export function globToRegExp(glob) {
	let re = "";
	for (let i = 0; i < glob.length; i++) {
		const c = glob[i];
		if (c === "*") {
			if (glob[i + 1] === "*") {
				re += ".*";
				i++;
			} else {
				re += "[^/]*";
			}
		} else {
			re += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
		}
	}
	return new RegExp(`^${re}$`);
}

export function findLayerGaps(tomlText, files, allow = ALLOW) {
	const globs = parseLayerGlobs(tomlText).map((g) => [g, globToRegExp(g)]);
	const used = new Set();
	const unlayered = [];
	for (const file of files) {
		let layered = false;
		for (const [g, re] of globs) {
			if (re.test(file)) {
				used.add(g);
				layered = true;
			}
		}
		if (!layered && !(file in allow)) unlayered.push(file);
	}
	const dead = globs.map(([g]) => g).filter((g) => !used.has(g));
	return { unlayered: unlayered.sort(), dead };
}

// ── Cross-backend imports ────────────────────────────────────

const JS_DIR = "src/backend/js/";
const WASM_DIR = "src/backend/wasm/";
const SHARED_DIR = "src/backend/shared/";
// Quoted or template-literal (``import(`../x.js`)``) module specifiers.
const SPEC_RE =
	/(?:\bfrom\s*|\bimport\s*\(?\s*)(["'`])([^"'`]+)\1|\bimport\s*\(\s*(["'`])([^"'`]+)\3/g;

function backendOf(path) {
	if (path.startsWith(JS_DIR)) return "js";
	if (path.startsWith(WASM_DIR)) return "wasm";
	if (path.startsWith(SHARED_DIR)) return "shared";
	return null;
}

// js and wasm may import shared code; nothing else crosses a backend line.
function isCrossing(own, other) {
	return other !== null && other !== own && other !== "shared";
}

// sources: { "src/backend/js/x.js": "<file text>" }
export function findCrossBackendImports(sources, allow = ALLOW_CROSS) {
	const found = [];
	for (const [from, text] of Object.entries(sources)) {
		const own = backendOf(from);
		if (!own) continue;
		for (const m of text.matchAll(SPEC_RE)) {
			const spec = m[2] ?? m[4];
			if (!spec.startsWith(".")) continue;
			const to = posix.normalize(posix.join(posix.dirname(from), spec));
			if (!isCrossing(own, backendOf(to))) continue;
			if (allow.some(([a, b]) => a === from && b === to)) continue;
			found.push({ from, to });
		}
	}
	return found;
}

// ── Stray exports ──────────────────────────────────────────

// Export names that are deliberately not imported by another file, with the
// reason (the CLI entry surface).
export const EXPORT_ALLOW = {};

// The names a file exports: `export function/const/class NAME` declarations
// and the entries of `export { … }` lists (the alias is the exported name).
// `export *` re-exports everything and declares no name of its own. Text
// inside template literals can look like a declaration; non-identifier
// matches are dropped.
export function parseExportNames(text) {
	const names = new Set();
	for (const m of text.matchAll(
		/export\s+(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/g,
	))
		names.add(m[1]);
	for (const m of text.matchAll(/export\s+class\s+([A-Za-z_$][\w$]*)/g))
		names.add(m[1]);
	for (const m of text.matchAll(
		/export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/g,
	))
		names.add(m[1]);
	for (const m of text.matchAll(/export\s*\{([^}]*)\}/g)) {
		for (const part of m[1].split(",")) {
			const t = part.trim();
			if (!t || t.startsWith("default")) continue;
			const pieces = t.split(/\s+as\s+/);
			const name = (pieces[1] ?? pieces[0]).trim();
			if (/^[A-Za-z_$][\w$]*$/.test(name)) names.add(name);
		}
	}
	return [...names];
}

// A string-literal module specifier (no `${…}`), captured as group 1.
const SPEC = String.raw`["'\`]([^"'\`$]+)["'\`]`;
const NAME = String.raw`[A-Za-z_$][\w$]*`;

// The repo-relative file a relative specifier in `from` names (a `?query` or
// `#hash` suffix dropped); bare and computed specifiers give null.
function resolveSpec(from, spec) {
	if (!spec.startsWith(".")) return null;
	const path = spec.replace(/[?#].*$/, "");
	return posix.normalize(posix.join(posix.dirname(from), path));
}

// The names an import or export list takes from its module: `a`, `a as b`,
// `type a` all take `a`.
function listedNames(list, sep = /\s+as\s+/) {
	const names = [];
	for (const part of list.split(",")) {
		const t = part.trim().replace(/^type\s+/, "");
		const name = t.split(sep)[0].trim();
		if (new RegExp(`^${NAME}$`).test(name)) names.push(name);
	}
	return names;
}

// How the files in `users` reach other files' exports. `named`: file → the
// export names imported by name (`import { … }`, `export { … } from`, a
// destructured `await import(…)`, a namespace import's `ns.x` reads and the
// string literals beside it, for `"x" in ns`). `whole`: files re-exported
// with `export *`, which uses every export. `loaded`: files loaded as a value
// (`await import(…)` or a `createRequire` function) whose exports count as
// used when any user file reads them as a member (`.x`). Full-line `//`
// comments are skipped, so a commented-out import is no use.
export function findExportUses(users) {
	const named = new Map();
	const whole = new Set();
	const loaded = new Set();
	const members = new Set();
	const use = (file, name) => {
		if (!named.has(file)) named.set(file, new Set());
		named.get(file).add(name);
	};
	for (const [from, raw] of Object.entries(users)) {
		const text = raw.replace(/^[ \t]*\/\/.*$/gm, "");
		for (const m of text.matchAll(new RegExp(`\\.(${NAME})`, "g")))
			members.add(m[1]);
		const each = (re, fn) => {
			for (const m of text.matchAll(re)) {
				const file = resolveSpec(from, m[m.length - 1]);
				if (file) fn(file, m);
			}
		};
		each(
			new RegExp(
				`(?:import|export)\\s+(?:${NAME}\\s*,\\s*)?(?:type\\s+)?\\{([^}]*)\\}\\s*from\\s*${SPEC}`,
				"g",
			),
			(file, m) => {
				for (const n of listedNames(m[1])) use(file, n);
			},
		);
		each(
			new RegExp(`export\\s*\\*\\s*(?:as\\s+${NAME}\\s+)?from\\s*${SPEC}`, "g"),
			(file) => whole.add(file),
		);
		each(
			new RegExp(`import\\s*\\*\\s*as\\s+(${NAME})\\s+from\\s*${SPEC}`, "g"),
			(file, m) => {
				const ns = m[1].replace(/\$/g, "\\$");
				for (const r of text.matchAll(new RegExp(`\\b${ns}\\.(${NAME})`, "g")))
					use(file, r[1]);
				for (const r of text.matchAll(new RegExp(`["'\`](${NAME})["'\`]`, "g")))
					use(file, r[1]);
			},
		);
		each(
			new RegExp(
				`\\{([^}]*)\\}\\s*=\\s*await\\s+import\\(\\s*${SPEC}\\s*\\)`,
				"g",
			),
			(file, m) => {
				for (const n of listedNames(m[1], /\s*:\s*/)) use(file, n);
			},
		);
		each(new RegExp(`import\\(\\s*${SPEC}\\s*\\)`, "g"), (file, m) => {
			const before = text.slice(Math.max(0, m.index - 200), m.index);
			if (!/\}\s*=\s*await\s*$/.test(before)) loaded.add(file);
		});
		const reqs = [
			...text.matchAll(
				new RegExp(
					`(?:const|let|var)\\s+(${NAME})\\s*=\\s*createRequire\\(`,
					"g",
				),
			),
		].map((m) => m[1].replace(/\$/g, "\\$"));
		const callees = ["createRequire\\([^)]*\\)", ...reqs.map((r) => `\\b${r}`)];
		for (const callee of callees)
			each(new RegExp(`${callee}\\(\\s*${SPEC}\\s*\\)`, "g"), (file) =>
				loaded.add(file),
			);
	}
	return { named, whole, loaded, members };
}

// sources: { "src/x.js": "<file text>" } — the files whose exports are
// checked. users: { "<path>": "<file text>" } — every src/, test/ and
// scripts/ file searched for uses, as `findExportUses` reads them: an export
// counts as used only when another file imports it from this file, so a
// comment, a string or a same-named local elsewhere does not hide it.
export function findStrayExports(sources, users, allow = EXPORT_ALLOW) {
	const { named, whole, loaded, members } = findExportUses(users);
	const found = [];
	for (const [file, text] of Object.entries(sources)) {
		if (whole.has(file)) continue;
		for (const name of parseExportNames(text)) {
			if (name in allow) continue;
			const used =
				named.get(file)?.has(name) || (loaded.has(file) && members.has(name));
			if (!used) found.push({ file, name });
		}
	}
	return found.sort(
		(a, b) => a.file.localeCompare(b.file) || a.name.localeCompare(b.name),
	);
}

// ── Stale exemptions ─────────────────────────────────────────

// An ALLOW key must name an existing file no layer covers, and an allowlisted
// cross-backend pair must match a real import.
export function findStaleExemptions({
	tomlText,
	files,
	sources,
	allow = ALLOW,
	allowCross = ALLOW_CROSS,
}) {
	const stale = [];
	const present = new Set(files);
	const { unlayered } = findLayerGaps(tomlText, files, {});
	for (const file of Object.keys(allow)) {
		if (!present.has(file))
			stale.push(`ALLOW entry for a missing file: ${file}`);
		else if (!unlayered.includes(file))
			stale.push(`ALLOW entry for a file a layer already covers: ${file}`);
	}
	const edges = new Set(
		findCrossBackendImports(sources, []).map((x) => `${x.from} -> ${x.to}`),
	);
	for (const [a, b] of allowCross) {
		if (!edges.has(`${a} -> ${b}`))
			stale.push(
				`cross-backend allowlist entry with no matching import: ${a} -> ${b}`,
			);
	}
	return stale;
}

// ── CLI ──────────────────────────────────────────────────────

function walk(dir, exts, out = []) {
	if (!existsSync(dir)) return out;
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		const p = join(dir, e.name);
		if (e.isDirectory()) walk(p, exts, out);
		else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
	}
	return out;
}

// The rules file path as the user typed the root.
function rulesPath(root) {
	const shown = process.argv[2] ?? root;
	return `${shown.replace(/[\\/]+$/, "")}/.sentrux/rules.toml`;
}

function main(root = REPO_ROOT) {
	const rel = (p) => relative(root, p).split("\\").join("/");
	let rules;
	try {
		rules = readFileSync(join(root, ".sentrux/rules.toml"), "utf8");
	} catch {
		console.error(`check-layers: cannot read ${rulesPath(root)}`);
		process.exit(1);
	}
	const files = [
		...walk(join(root, "src"), [".js"]),
		...walk(join(root, "stdlib"), [".go"]),
	].map(rel);
	const problems = [];

	const gaps = findLayerGaps(rules, files);
	for (const f of gaps.unlayered)
		problems.push(`unlayered file (add it to .sentrux/rules.toml): ${f}`);
	for (const g of gaps.dead)
		problems.push(`dead layer glob (matches no file): ${g}`);

	const sources = Object.fromEntries(
		files
			.filter((f) => backendOf(f))
			.map((f) => [f, readFileSync(join(root, f), "utf8")]),
	);
	for (const x of findCrossBackendImports(sources))
		problems.push(`cross-backend import: ${x.from} -> ${x.to}`);
	for (const s of findStaleExemptions({ tomlText: rules, files, sources }))
		problems.push(`stale exemption: ${s}`);

	const userFiles = [
		...walk(join(root, "src"), [".js", ".mjs", ".cjs"]),
		...walk(join(root, "test"), [".js", ".mjs", ".cjs"]),
		...walk(join(root, "scripts"), [".js", ".mjs", ".cjs"]),
	].map(rel);
	const srcTexts = Object.fromEntries(
		files
			.filter((f) => f.startsWith("src/"))
			.map((f) => [f, readFileSync(join(root, f), "utf8")]),
	);
	const userTexts = Object.fromEntries(
		userFiles.map((f) => [f, readFileSync(join(root, f), "utf8")]),
	);
	for (const x of findStrayExports(srcTexts, userTexts))
		problems.push(
			`stray export (import it or drop the export keyword): ${x.file} ${x.name}`,
		);

	if (problems.length > 0) {
		console.error(`check-layers: ${problems.length} problem(s)`);
		for (const p of problems) console.error(`  ${p}`);
		process.exit(1);
	}
	console.log(`check-layers: ${files.length} files OK`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
	main(process.argv[2] ? resolve(process.argv[2]) : REPO_ROOT);
