import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { handleBuild, handleCheck } from "../../../src/cli/cli-core.js";
import { TemplLexer } from "../../../src/lexer/templ-lexer.js";
import { TemplParser } from "../../../src/parser/templ.js";
import {
	assert,
	assertContains,
	assertEqual,
	assertThrows,
	compileDir,
	ROOT,
	runInDom,
	section,
	summarize,
	test,
	withTempDir,
} from "../helpers.js";

// Helper: creates a temp dir with given files, compiles it, and cleans up
function compilePkg(files) {
	return withTempDir(files, (dir) => compileDir(dir));
}

// ── Basic element rendering ───────────────────────────────────

section("templ — basic elements");

test("simple div element", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Hello())
}`,
		"hello.templ": `package main
templ Hello() {
	<div>hello world</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "hello world");
});

test("nested elements", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Card())
}`,
		"card.templ": `package main
templ Card() {
	<div class="card">
		<h1>Title</h1>
		<p>Body</p>
	</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app h1").textContent, "Title");
	assertEqual(document.querySelector("#app p").textContent, "Body");
});

// ── Expression interpolation ──────────────────────────────────

section("templ — expression interpolation");

test("string expression interpolation", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Greeting("World"))
}`,
		"greet.templ": `package main
templ Greeting(name string) {
	<p>Hello, { name }!</p>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertContains(document.querySelector("#app p").textContent, "Hello,");
	assertContains(document.querySelector("#app p").textContent, "World");
});

test("non-string expression interpolation uses String()", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", ShowCount(42))
}`,
		"count.templ": `package main
templ ShowCount(n int) {
	<span>{ n }</span>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "42");
});

// ── Static attributes ─────────────────────────────────────────

section("templ — attributes");

test("static string attribute", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", MyLink())
}`,
		"link.templ": `package main
templ MyLink() {
	<a href="https://example.com">click</a>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(
		document.querySelector("#app a").getAttribute("href"),
		"https://example.com",
	);
});

test("expression attribute", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Classed("highlight"))
}`,
		"classed.templ": `package main
templ Classed(cls string) {
	<div class={ cls }>content</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").className, "highlight");
});

test("boolean attribute", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", DisabledInput())
}`,
		"disabled.templ": `package main
templ DisabledInput() {
	<input disabled/>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assert(
		document.querySelector("#app input").hasAttribute("disabled"),
		"input should be disabled",
	);
});

test("svg subtree uses the SVG namespace and class attribute", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Icon("icon big"))
}`,
		"icon.templ": `package main
templ Icon(cls string) {
	<div>
		<svg class={ cls } viewBox="0 0 24 24">
			<path class="stroke" d="M0 0h24v24H0z"></path>
		</svg>
		<span class="after">x</span>
	</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const svg = document.querySelector("#app svg");
	const path = document.querySelector("#app path");
	const span = document.querySelector("#app span");
	assertEqual(svg.namespaceURI, "http://www.w3.org/2000/svg");
	assertEqual(path.namespaceURI, "http://www.w3.org/2000/svg");
	assertEqual(svg.getAttribute("class"), "icon big");
	assertEqual(path.getAttribute("class"), "stroke");
	assertEqual(span.namespaceURI, "http://www.w3.org/1999/xhtml");
	assertEqual(span.className, "after");
});

test("self-closing tag", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", MyInput())
}`,
		"input.templ": `package main
templ MyInput() {
	<input type="text"/>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app input").type, "text");
});

// ── @component calls ──────────────────────────────────────────

section("templ — @component calls");

test("@component call with no args", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Page())
}`,
		"page.templ": `package main
templ Inner() {
	<span>inner</span>
}
templ Page() {
	<div>
		@Inner()
	</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "inner");
});

test("@component call with args", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Wrapper())
}`,
		"wrapper.templ": `package main
templ Item(label string) {
	<li>{ label }</li>
}
templ Wrapper() {
	<ul>
		@Item("alpha")
		@Item("beta")
	</ul>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const items = document.querySelectorAll("#app li");
	assertEqual(items.length, 2);
	assertEqual(items[0].textContent, "alpha");
	assertEqual(items[1].textContent, "beta");
});

// ── Control flow ──────────────────────────────────────────────

section("templ — if/for control flow");

test("if/else control flow", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Cond(true))
}`,
		"cond.templ": `package main
templ Cond(show bool) {
	if show {
		<p>visible</p>
	} else {
		<p>hidden</p>
	}
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app p").textContent, "visible");
});

test("for range loop", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", List([]string{"a", "b", "c"}))
}`,
		"list.templ": `package main
templ List(items []string) {
	<ul>
		for _, item := range items {
			<li>{ item }</li>
		}
	</ul>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const lis = document.querySelectorAll("#app li");
	assertEqual(lis.length, 3);
	assertEqual(lis[0].textContent, "a");
	assertEqual(lis[2].textContent, "c");
});

// ── children slot ─────────────────────────────────────────────

section("templ — children slot");

test("children pass-through slot", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Layout(gom.El("p", gom.Text("child content"))))
}`,
		"layout.templ": `package main
templ Layout(children ...gom.Node) {
	<div class="layout">
		{ children... }
	</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(
		document.querySelector("#app .layout p").textContent,
		"child content",
	);
});

const variadicWrapper = `package main
templ V() {
	<p>v</p>
}
templ W(children ...gom.Node) {
	<div>{ children... }</div>
}
templ X(ns []gom.Node) {
	@W(ns...)
}
templ Y() {
	@W(V(), V())
}
templ Z() {
	@W()
}`;

for (const [name, call] of [
	["templ→templ spread @W(ns...)", "X([]gom.Node{V(), V()})"],
	["Go→templ spread W(ns...)", "W([]gom.Node{V(), V()}...)"],
	["plain @W(V(), V())", "Y()"],
]) {
	test(`variadic children: ${name}`, () => {
		const { js } = compilePkg({
			"main.go": `package main
func main() {
	gom.Mount("#app", ${call})
}`,
			"w.templ": variadicWrapper,
		});
		const { document } = runInDom(js, '<div id="app"></div>');
		assertEqual(
			document.querySelector("#app").innerHTML,
			"<div><p>v</p><p>v</p></div>",
		);
	});
}

test("variadic children: @W() with no args renders an empty wrapper", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Z())
}`,
		"w.templ": variadicWrapper,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app").innerHTML, "<div></div>");
});

// ── Multi-file package ────────────────────────────────────────

section("templ — multi-file packages");

test("mixed .go and .templ files in same package", () => {
	const { js } = compilePkg({
		"main.go": `package main
func greeting() string {
	return "hi from go"
}
func main() {
	gom.Mount("#app", Hello())
}`,
		"hello.templ": `package main
templ Hello() {
	<p>{ greeting() }</p>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app p").textContent, "hi from go");
});

// ── else if chains ────────────────────────────────────────────

section("templ — else if chains");

test("else if chain with 3 branches picks correct branch", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Status(2))
}`,
		"status.templ": `package main
templ Status(n int) {
	if n == 1 {
		<span>one</span>
	} else if n == 2 {
		<span>two</span>
	} else if n == 3 {
		<span>three</span>
	} else {
		<span>other</span>
	}
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "two");
});

test("else if chain falls through to else", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Status(99))
}`,
		"status.templ": `package main
templ Status(n int) {
	if n == 1 {
		<span>one</span>
	} else if n == 2 {
		<span>two</span>
	} else {
		<span>other</span>
	}
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "other");
});

// ── switch ────────────────────────────────────────────────────

section("templ — switch");

test("switch matches correct case", () => {
	const switchTempl = [
		"package main",
		"templ Tab(s string) {",
		"\tswitch s {",
		'\tcase "a":',
		"\t\t<span>Alpha</span>",
		'\tcase "b":',
		"\t\t<span>Beta</span>",
		"\tdefault:",
		"\t\t<span>Other</span>",
		"\t}",
		"}",
	].join("\n");
	const { js } = compilePkg({
		"main.go": `package main\nfunc main() { gom.Mount("#app", Tab("b")) }`,
		"tab.templ": switchTempl,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "Beta");
});

test("switch default branch", () => {
	const switchTempl = [
		"package main",
		"templ Tab(s string) {",
		"\tswitch s {",
		'\tcase "a":',
		"\t\t<span>Alpha</span>",
		"\tdefault:",
		"\t\t<span>Other</span>",
		"\t}",
		"}",
	].join("\n");
	const { js } = compilePkg({
		"main.go": `package main\nfunc main() { gom.Mount("#app", Tab("x")) }`,
		"tab.templ": switchTempl,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "Other");
});

test("switch renders HTML elements per case", () => {
	const switchTempl = [
		"package main",
		"templ Badge(n int) {",
		"\tswitch n {",
		"\tcase 1:",
		'\t\t<span class="low">low</span>',
		"\tcase 2:",
		'\t\t<span class="mid">mid</span>',
		"\tcase 3:",
		'\t\t<span class="high">high</span>',
		"\t}",
		"}",
	].join("\n");
	const { js } = compilePkg({
		"main.go": `package main\nfunc main() { gom.Mount("#app", Badge(2)) }`,
		"badge.templ": switchTempl,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").className, "mid");
	assertEqual(document.querySelector("#app span").textContent, "mid");
});

// ── @templ.Raw() ──────────────────────────────────────────────

section("templ — @templ.Raw()");

test("@templ.Raw() injects raw HTML", () => {
	const rawTempl = [
		"package main",
		"templ RawHtml() {",
		"\t<div>",
		'\t\t@templ.Raw("<strong>bold</strong>")',
		"\t</div>",
		"}",
	].join("\n");
	const { js } = compilePkg({
		"main.go": `package main\nfunc main() { gom.Mount("#app", RawHtml()) }`,
		"raw.templ": rawTempl,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assert(
		document.querySelector("#app strong") !== null,
		"strong element should exist",
	);
	assertEqual(document.querySelector("#app strong").textContent, "bold");
});

test("@templ.Raw() with dynamic expression", () => {
	const rawTempl = [
		"package main",
		"templ RawHtml(html string) {",
		"\t<div>",
		"\t\t@templ.Raw(html)",
		"\t</div>",
		"}",
	].join("\n");
	const { js } = compilePkg({
		"main.go": `package main\nfunc main() { gom.Mount("#app", RawHtml("<em>italic</em>")) }`,
		"raw.templ": rawTempl,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assert(document.querySelector("#app em") !== null, "em element should exist");
	assertEqual(document.querySelector("#app em").textContent, "italic");
});

// ── Conditional bool attribute ────────────────────────────────

section("templ — conditional bool attribute");

test("?= sets attribute when true", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", MyCheck(true))
}`,
		"check.templ": `package main
templ MyCheck(checked bool) {
	<input type="checkbox" checked?={ checked }/>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assert(
		document.querySelector("#app input").hasAttribute("checked"),
		"checked attribute should be set",
	);
});

test("?= omits attribute when false", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", MyCheck(false))
}`,
		"check.templ": `package main
templ MyCheck(checked bool) {
	<input type="checkbox" checked?={ checked }/>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assert(
		!document.querySelector("#app input").hasAttribute("checked"),
		"checked attribute should be absent",
	);
});

// ── Void elements ─────────────────────────────────────────────

section("templ — void elements");

test("void element without self-close slash", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Rule())
}`,
		"rule.templ": `package main
templ Rule() {
	<div>
		<hr>
		<br>
	</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assert(document.querySelector("#app hr") !== null, "hr should exist");
	assert(document.querySelector("#app br") !== null, "br should exist");
});

// ── else if without trailing else ─────────────────────────────

section("templ — else if without else");

test("else if chain with no final else renders nothing when unmatched", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Label(99))
}`,
		"label.templ": `package main
templ Label(n int) {
	<div>
		if n == 1 {
			<span>one</span>
		} else if n == 2 {
			<span>two</span>
		}
	</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelectorAll("#app span").length, 0);
});

// ── Error cases ───────────────────────────────────────────────

section("templ — error cases");

test("tagless switch with a non-bool case is rejected", () => {
	assertThrows(
		() =>
			compilePkg({
				"main.go": "package main\nfunc main() {}",
				"bad.templ": `package main
templ Bad(n int) {
	switch {
	case 5:
		<span>x</span>
	}
}`,
			}),
		"invalid case 5 in switch",
	);
});

test("mismatched close tag throws parse error", () => {
	assertThrows(
		() =>
			compilePkg({
				"main.go": "package main\nfunc main() {}",
				"bad.templ": `package main
templ Bad() {
	<div><span></div>
}`,
			}),
		"unclosed",
	);
});

test("unclosed tag throws parse error", () => {
	assertThrows(
		() =>
			compilePkg({
				"main.go": "package main\nfunc main() {}",
				"bad.templ": `package main
templ Bad() {
	<div>
		<p>unclosed
}`,
			}),
		"unclosed",
	);
});

// ── css declarations ──────────────────────────────────────────

section("templ — css declarations");

test("parameterized css declaration is a CompileError, not an internal error", () => {
	let err = null;
	try {
		compilePkg({
			"main.go": `package main
func main() {
	gom.Mount("#app", Card())
}`,
			"card.templ": `package main

css bad(x string) {
	color: red;
}

templ Card() {
	<div class={ bad("a") }>hi</div>
}
`,
		});
	} catch (e) {
		err = e;
	}
	assert(err !== null, "expected an error");
	assertEqual(err.name, "CompileError");
	assertContains(
		err.message,
		"parameterized css declarations are not yet supported",
	);
});

test("basic css declaration generates scoped class and function", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Card())
}`,
		"card.templ": `package main

css cardStyle() {
	background: #111;
	color: #eee;
}

templ Card() {
	<div class={ cardStyle() }>Card content</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const el = document.querySelector("#app div");
	assert(el.className.startsWith("gfc_cardStyle_"));
	assertEqual(el.textContent, "Card content");
	const style = document.getElementById("gofront-styles");
	assert(style !== null);
	assertContains(style.textContent, el.className);
	assertContains(style.textContent, "background: #111;");
});

test("css declaration with CSS nesting and pseudo selectors", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Btn())
}`,
		"btn.templ": `package main

css btnStyle() {
	background: red;
	&:hover {
		background: blue;
	}
	@media (max-width: 600px) {
		padding: 4px;
	}
}

templ Btn() {
	<button class={ btnStyle() }>Click</button>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const el = document.querySelector("#app button");
	assert(el.className.startsWith("gfc_btnStyle_"));
	const style = document.getElementById("gofront-styles");
	assertContains(style.textContent, "&:hover");
	assertContains(style.textContent, "@media (max-width: 600px)");
});

test("css declaration preserves strings with braces and comments", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Box())
}`,
		"box.templ": `package main

css boxStyle() {
	/* comment with { nested } braces */
	content: "{ hello }";
	color: 'white';
}

templ Box() {
	<div class={ boxStyle() }>Box</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const el = document.querySelector("#app div");
	assert(el.className.startsWith("gfc_boxStyle_"));
	const style = document.getElementById("gofront-styles");
	assertContains(style.textContent, 'content: "{ hello }";');
});

test("css declaration can be combined with other classes", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Item())
}`,
		"item.templ": `package main

css itemStyle() {
	border: 1px solid green;
}

templ Item() {
	<div class={ "custom-item " + itemStyle() }>Item</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const el = document.querySelector("#app div");
	assert(el.className.includes("custom-item"));
	assert(el.className.includes("gfc_itemStyle_"));
});

test("css declaration exported across packages", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Card())
}`,
		"ui/theme.templ": `package ui

css CardStyle() {
	padding: 16px;
}`,
		"card.templ": `package main
import "./ui"

templ Card() {
	<div class={ ui.CardStyle() }>Card</div>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const el = document.querySelector("#app div");
	assert(el.className.startsWith("gfc_CardStyle_"));
	const style = document.getElementById("gofront-styles");
	assertContains(style.textContent, "padding: 16px;");
});

test("unclosed css block throws parse error", () => {
	assertThrows(
		() =>
			compilePkg({
				"main.go": "package main\nfunc main() {}",
				"bad.templ": `package main
css broken() {
	color: red;
`,
			}),
		"unclosed",
	);
});

// ── Syntax errors in templ expressions (pinned output) ────────

section("templ — expression syntax errors");

const CLI = join(ROOT, "src", "index.js");

function cli(args) {
	const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8" });
	return {
		stdout: r.stdout ?? "",
		stderr: r.stderr ?? "",
		code: r.status ?? 1,
	};
}

function formatCliError(e) {
	return `gofront: ERROR\n  ${e.message.split("\n").join("\n  ")}\n`;
}

async function runCliLike(fn) {
	try {
		await fn();
		return { stderr: "", code: 0 };
	} catch (e) {
		return { stderr: formatCliError(e), code: 1 };
	}
}

// Runs `handleBuild` and `handleCheck` in-process on a package holding `files`.
function runBoth(files) {
	return withTempDir(files, async (dir) => ({
		build: await runCliLike(() =>
			handleBuild(dir, { outDir: join(dir, "out"), minify: false }),
		),
		check: await runCliLike(() => handleCheck(dir)),
	}));
}

const EOF_PARSE_ERROR =
	"Parse error at 1:1: Unexpected token in expression: '' (got EOF \"\")";

const MAIN_GO = "package main\nfunc main() {}\n";

test("CLI build and check subprocesses report templ errors on stderr with exit code 1", () => {
	withTempDir(
		{
			"main.go": MAIN_GO,
			"bad.templ": `package main\ntempl Bad(a int) {\n\t<p>{ a + }</p>\n}`,
		},
		(dir) => {
			for (const args of [
				["build", dir, "-o", join(dir, "out")],
				["check", dir],
			]) {
				const r = cli(args);
				assertEqual(r.code, 1);
				assertEqual(r.stderr, `gofront: ERROR\n  ${EOF_PARSE_ERROR}\n`);
			}
		},
	);
});

for (const [name, body] of [
	["text expression", "<p>{ a + }</p>"],
	["attribute expression", "<p class={ a + }>x</p>"],
	["conditional attribute", "<p disabled?={ a + }>x</p>"],
	["if condition", "if a + {\n\t\t<p>x</p>\n\t}"],
	["switch expression", "switch a + {\n\tcase 1:\n\t\t<p>x</p>\n\t}"],
]) {
	test(`malformed ${name} fails build and check with the synthetic EOF position`, async () => {
		const { build, check } = await runBoth({
			"main.go": MAIN_GO,
			"bad.templ": `package main
templ Bad(a int) {
	${body}
}
templ Other(a int) {
	<i>x</i>
}`,
		});
		for (const r of [build, check]) {
			assertEqual(r.code, 1);
			assertEqual(r.stderr, `gofront: ERROR\n  ${EOF_PARSE_ERROR}\n`);
		}
	});
}

for (const [name, body] of [
	["if", "if {\n\t\t<p>a</p>\n\t} else {\n\t\t<p>b</p>\n\t}"],
	["else if", "if a {\n\t\t<p>a</p>\n\t} else if {\n\t\t<p>b</p>\n\t}"],
	[
		"chained else if",
		"if a {\n\t\t<p>a</p>\n\t} else if a {\n\t\t<p>b</p>\n\t} else if {\n\t\t<p>c</p>\n\t} else {\n\t\t<p>d</p>\n\t}",
	],
]) {
	test(`empty ${name} condition fails build and check with the synthetic EOF position`, async () => {
		const { build, check } = await runBoth({
			"main.go": MAIN_GO,
			"bad.templ": `package main
templ Bad(a bool) {
	${body}
}`,
		});
		for (const r of [build, check]) {
			assertEqual(r.code, 1);
			assertEqual(r.stderr, `gofront: ERROR\n  ${EOF_PARSE_ERROR}\n`);
		}
	});
}

test("malformed component call fails build and check at the real token position", async () => {
	const { build, check } = await runBoth({
		"main.go": MAIN_GO,
		"bad.templ": `package main
templ Bad(a int) {
	@Other(a +)
}
templ Other(a int) {
	<i>x</i>
}`,
	});
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertEqual(
			r.stderr,
			"gofront: ERROR\n  Parse error at 3:12: Unexpected token in expression: ')' (got ) \")\")\n",
		);
	}
});

test("malformed for header fails build and check with a parse error", async () => {
	const { build, check } = await runBoth({
		"main.go": MAIN_GO,
		"bad.templ": `package main
templ Bad(xs []int) {
	for x := range {
		<p>hi</p>
	}
}`,
	});
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "Parse error");
	}
});

test("malformed expression inside a for body fails build and check", async () => {
	const { build, check } = await runBoth({
		"main.go": MAIN_GO,
		"bad.templ": `package main
templ Bad(xs []int) {
	for _, x := range xs {
		<p>{ x + }</p>
	}
}`,
	});
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertEqual(r.stderr, `gofront: ERROR\n  ${EOF_PARSE_ERROR}\n`);
	}
});

test("valid for loops still build: range forms and a condition loop", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", L([]string{"a", "b"}))
}`,
		"l.templ": `package main
templ L(xs []string) {
	for i, x := range xs {
		<p>{ i }{ x }</p>
	}
	for _, x := range xs {
		<i>{ x }</i>
	}
	for false {
		<s>never</s>
	}
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	const ps = [...document.querySelectorAll("#app p")].map((e) => e.textContent);
	assertEqual(ps.join(","), "0a,1b");
	assertEqual(document.querySelectorAll("#app i").length, 2);
	assertEqual(document.querySelectorAll("#app s").length, 0);
});

test("a type error is reported before a malformed templ expression", async () => {
	const { build, check } = await runBoth({
		"main.go": 'package main\nfunc main() { var x int = "s"; _ = x }\n',
		"bad.templ": `package main
templ Bad(a int) {
	<p>{ a + }</p>
}`,
	});
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "Type error in main.go at line 2:27");
		assert(!r.stderr.includes("Parse error"), r.stderr);
	}
});

test("a malformed templ expression is not reported by the parser", () => {
	const src = `package main
templ Bad(a int) {
	<p>{ a + }</p>
}
`;
	const tokens = new TemplLexer(src, "bad.templ").tokenize();
	const ast = new TemplParser(tokens, "bad.templ", src).parse();
	assertEqual(ast.decls[0].kind, "TemplDecl");
});

// ── Parsed expressions on the templ AST ───────────────────────

section("templ — parsed expressions");

function parseTempl(body) {
	const src = `package main
templ V(name string, xs []int) {
${body}
}
`;
	const tokens = new TemplLexer(src, "v.templ").tokenize();
	const ast = new TemplParser(tokens, "v.templ", src).parse();
	return ast.decls[0].body;
}

test("{ name } carries its parsed expression", () => {
	const [node] = parseTempl("<p>{ name }</p>")[0].children;
	assertEqual(node.kind, "TemplExpr");
	assertEqual(node.expr.kind, "Ident");
	assertEqual(node.expr.name, "name");
});

test("attribute expressions are parsed on the attribute", () => {
	const [el] = parseTempl(
		'<p class={ name } hidden?={ name != "" } id="a">x</p>',
	);
	const [cls, hidden, id] = el.attrs;
	assertEqual(cls.expr.kind, "Ident");
	assertEqual(hidden.expr.kind, "BinaryExpr");
	assertEqual(id.expr, undefined);
});

test("if, switch, case and component expressions are parsed", () => {
	const nodes = parseTempl(
		'if name != "" {\n<p>x</p>\n}\nswitch name {\ncase "a":\n<p>a</p>\ndefault:\n<p>b</p>\n}\n@V(name, xs)\n@templ.Raw(name)',
	);
	const [ifNode, sw, comp, raw] = nodes;
	assertEqual(ifNode.expr.kind, "BinaryExpr");
	assertEqual(sw.expr.kind, "Ident");
	assertEqual(sw.cases[0].expr.kind, "BasicLit");
	assertEqual(sw.cases[1].expr, null);
	assertEqual(comp.expr.kind, "CallExpr");
	assertEqual(comp.raw, false);
	assertEqual(raw.raw, true);
	assertEqual(raw.expr.kind, "Ident");
});

test("for headers are parsed into forStmt", () => {
	const [loop] = parseTempl("for i, x := range xs {\n<p>{ x }</p>\n}");
	assertEqual(loop.kind, "TemplFor");
	assertEqual(loop.forStmt.kind, "ForStmt");
	assertEqual(loop.forStmt.init.rhs[0].kind, "RangeExpr");
	const [bad] = parseTempl("for x := range {\n<p>hi</p>\n}");
	assertEqual(bad.forStmt, null);
	assertContains(bad.forError.message, "Parse error");
});

test("a malformed expression is kept on the node, not thrown", () => {
	const [node] = parseTempl("<p>{ name + }</p>")[0].children;
	assertEqual(node.expr, null);
	assertContains(node.exprError.message, "Unexpected token in expression");
});

test("parsed expressions are invisible to generic AST walkers", () => {
	const [node] = parseTempl("<p>{ name }</p>")[0].children;
	assert(!Object.keys(node).includes("expr"), "expr must not be enumerable");
});

test("the JS code generator does not import the parser", () => {
	const src = readFileSync(
		join(ROOT, "src", "backend", "js", "templ.js"),
		"utf8",
	);
	assert(!/from\s+["'][^"']*parser\//.test(src), "templ.js imports parser/");
	assert(!src.includes("new Parser"), "templ.js builds a Parser");
	assert(!src.includes("parseExpr"), "templ.js calls parseExpr");
});

test("compiling the same templ package twice gives the same output", () => {
	const files = {
		"main.go": MAIN_GO,
		"v.templ": `package main
templ V(xs []int, name string) {
	<ul class={ name }>
		for _, x := range xs {
			<li>{ x }</li>
		}
	</ul>
}`,
	};
	assertEqual(compilePkg(files).js, compilePkg(files).js);
});

// ── Reserved-name parameters ──────────────────────────────────

section("templ — reserved-name parameters");

for (const name of ["class", "function", "delete", "let", "this", "typeof"]) {
	test(`a parameter named ${name} is renamed in the templ body`, () => {
		const { js } = compilePkg({
			"main.go": 'package main\nfunc main() { _ = V("x") }\n',
			"v.templ": `package main
templ V(${name} string) {
	<p class={ ${name} }>{ ${name} }</p>
}`,
		});
		assertContains(js, `String(${name}$)`);
		assert(!js.includes(`String(${name})`), `raw ${name} in body`);
		new Function(js);
	});
}

test("reserved-name parameters render in the DOM", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", V("c", []string{"a", "b"}))
}`,
		"v.templ": `package main
templ V(class string, function []string) {
	<p class={ class }>{ class }</p>
	if class != "" {
		for _, let := range function {
			<i>{ let }</i>
		}
	}
	switch class {
	case "c":
		<b>{ class }</b>
	}
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app p").className, "c");
	assertEqual(document.querySelector("#app p").textContent, "c");
	const items = [...document.querySelectorAll("#app i")].map(
		(e) => e.textContent,
	);
	assertEqual(items.join(","), "a,b");
	assertEqual(document.querySelector("#app b").textContent, "c");
});

// ── Type checking templ expressions ───────────────────────────

section("templ — type checking");

function checkTempl(templBody, params = "name string, xs []int") {
	return runBoth({
		"main.go": MAIN_GO,
		"v.templ": `package main
templ V(${params}) {
	${templBody}
}`,
	});
}

test("an undefined name in a templ expression is a type error", async () => {
	const { build, check } = await checkTempl("<p>{ name + undefinedVar }</p>");
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "Undefined: 'undefinedVar'");
	}
});

test("a Go any is not a boolean templ condition", async () => {
	for (const body of ["if v {\n\t\t<p>x</p>\n\t}", "<p hidden?={ v }>x</p>"]) {
		const { build, check } = await checkTempl(body, "v any");
		for (const r of [build, check]) {
			assertEqual(r.code, 1);
			assertContains(r.stderr, "non-boolean condition");
		}
	}
});

test("mismatched operand types in a templ expression are a type error", async () => {
	const { build, check } = await checkTempl("<p>{ name + 5 }</p>");
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(
			r.stderr,
			"name + 5 (mismatched types string and untyped int)",
		);
	}
});

for (const [where, body] of [
	["an attribute", "<p class={ nope }>x</p>"],
	["a conditional attribute", "<p hidden?={ nope }>x</p>"],
	["an if condition", "if nope {\n\t\t<p>x</p>\n\t}"],
	["a switch expression", "switch nope {\n\tcase 1:\n\t\t<p>x</p>\n\t}"],
	["a case expression", "switch name {\n\tcase nope:\n\t\t<p>x</p>\n\t}"],
	["a component call", "@V(nope, xs)"],
	["templ.Raw", "@templ.Raw(nope)"],
	["a for header", "for _, x := range nope {\n\t\t<p>{ x }</p>\n\t}"],
	["a for body", "for _, x := range xs {\n\t\t<p>{ x + nope }</p>\n\t}"],
]) {
	test(`an undefined name in ${where} is a type error`, async () => {
		const { build, check } = await checkTempl(body);
		for (const r of [build, check]) {
			assertEqual(r.code, 1);
			assertContains(r.stderr, "Undefined: 'nope'");
		}
	});
}

test("a templ switch case of the wrong type is a type error", async () => {
	const { build, check } = await checkTempl(
		"switch name {\n\tcase 5:\n\t\t<p>x</p>\n\t}",
	);
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(
			r.stderr,
			"cannot convert 5 (untyped int constant) to type string",
		);
	}
});

test("a non-bool if condition is a type error", async () => {
	const { build, check } = await checkTempl("if name {\n\t\t<p>x</p>\n\t}");
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "non-boolean condition in if statement");
	}
});

test("a wrong component argument type is a type error", async () => {
	const { build, check } = await checkTempl("@V(5, xs)");
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "Type error");
	}
});

test("loop variables are scoped to the templ for body", async () => {
	const { build, check } = await checkTempl(
		"for _, x := range xs {\n\t\t<p>{ x }</p>\n\t}\n\t<p>{ x }</p>",
	);
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "Undefined: 'x'");
	}
});

test("an unused templ loop variable is reported as in Go", async () => {
	const { build, check } = await checkTempl(
		"for i, x := range xs {\n\t\t<p>{ x }</p>\n\t}",
	);
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(r.stderr, "declared and not used");
	}
});

test("well-typed templ expressions check clean", async () => {
	const { build, check } = await runBoth({
		"main.go": `package main
type Item struct{ Name string; N int }
func label(i Item) string { return i.Name }
func main() {}`,
		"v.templ": `package main
templ Row(it Item) {
	<li class={ label(it) } data-n={ it.N } hidden?={ it.N == 0 }>{ it.Name }{ it.N * 2 }</li>
}
templ V(items []Item, title string, children ...gom.Node) {
	@templ.Raw("<b>" + title + "</b>")
	if len(items) == 0 {
		<p>none</p>
	} else if title != "" {
		for i, it := range items {
			<span>{ i }</span>
			@Row(it)
		}
	}
	switch len(items) {
	case 0:
		<p>zero</p>
	default:
		<p>{ len(items) }</p>
	}
	{ children... }
}`,
	});
	for (const r of [build, check]) {
		assertEqual(r.code, 0);
		assert(!r.stderr.includes("ERROR"), r.stderr);
	}
});

test("example/templ checks clean", async () => {
	const r = await runCliLike(() => handleCheck(join(ROOT, "example", "templ")));
	assertEqual(r.code, 0);
	assert(!r.stderr.includes("ERROR"), r.stderr);
});

// ── Go `for` forms, tagless switch, positions and variadic slots ─────

section("templ — every Go for form");

// Compiles `templ V(<params>) { <body> }` and returns the HTML of `<call>`.
function renderV(params, body, call, extra = "") {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", ${call})
}`,
		"v.templ": `package main
${extra}
templ V(${params}) {
${body}
}`,
	});
	return runInDom(js, '<div id="app"></div>').document.querySelector("#app")
		.innerHTML;
}

for (const [name, params, body, call, want] of [
	[
		"range over a map",
		"m map[string]int",
		"for k := range m {\n<b>{ k }</b>\n}",
		'V(map[string]int{"a": 1})',
		"<b>a</b>",
	],
	[
		"three-clause loop",
		"n int",
		"for i := 0; i < n; i++ {\n<p>{ i }</p>\n}",
		"V(3)",
		"<p>0</p><p>1</p><p>2</p>",
	],
	[
		"a composite literal in the header",
		"",
		"for _, x := range []int{1} {\n<p>{ x }</p>\n}",
		"V()",
		"<p>1</p>",
	],
	[
		"a map literal in the header",
		"",
		'for k, v := range map[string][]int{"a": {2}} {\n<p>{ k }{ v[0] }</p>\n}',
		"V()",
		"<p>a2</p>",
	],
	[
		"a slice expression in the header",
		"xs []int",
		"for _, x := range xs[1:] {\n<p>{ x }</p>\n}",
		"V([]int{1, 2})",
		"<p>2</p>",
	],
	[
		"range without variables",
		"xs []string",
		"for range xs {\n<p>x</p>\n}",
		'V([]string{"a", "b"})',
		"<p>x</p><p>x</p>",
	],
	[
		"range over an int",
		"n int",
		"for i := range n {\n<p>{ i }</p>\n}",
		"V(3)",
		"<p>0</p><p>1</p><p>2</p>",
	],
	[
		"range over an int that is not positive",
		"n int",
		"for i := range n {\n<p>{ i }</p>\n}",
		"V(0)",
		"",
	],
	[
		"range over a string",
		"s string",
		"for i, r := range s {\n<p>{ i }:{ r }</p>\n}",
		'V("aé")',
		"<p>0:97</p><p>1:233</p>",
	],
	[
		"range with the index only",
		"xs []string",
		"for i := range xs {\n<p>{ i }</p>\n}",
		'V([]string{"a", "b"})',
		"<p>0</p><p>1</p>",
	],
	[
		"range with a blank value",
		"xs []string",
		"for i, _ := range xs {\n<p>{ i + 1 }</p>\n}",
		'V([]string{"a", "b"})',
		"<p>1</p><p>2</p>",
	],
	[
		"a loop variable does not leak into the next loop",
		"xs []string",
		"for range xs {\n<p>x</p>\n}\nfor i := range xs {\n<i>{ i }</i>\n}",
		'V([]string{"a"})',
		"<p>x</p><i>0</i>",
	],
]) {
	test(`for: ${name}`, () => {
		assertEqual(renderV(params, body, call), want);
	});
}

section("templ — tagless switch and conditional attributes");

test("tagless switch picks the first true case", () => {
	const body = "switch {\ncase n > 3:\n<p>big</p>\ndefault:\n<p>small</p>\n}";
	assertEqual(renderV("n int", body, "V(5)"), "<p>big</p>");
	assertEqual(renderV("n int", body, "V(1)"), "<p>small</p>");
});

test("a conditional attribute needs a bool", () => {
	assertThrows(
		() => renderV("name string", "<p hidden?={ name }>x</p>", 'V("a")'),
		"must be bool",
	);
	assertEqual(
		renderV("on bool", "<p hidden?={ on }>x</p>", "V(true)"),
		'<p hidden="">x</p>',
	);
});

section("templ — expression positions and trailing tokens");

test("a type error reports its line in the .templ file", () => {
	assertThrows(
		() => renderV("name string", "<p>{ name + undefinedVar }</p>", 'V("a")'),
		"v.templ at line 4:",
	);
});

test("tokens after an expression are a parse error", () => {
	assertThrows(
		() => renderV("name string", "<p>{ name ) }</p>", 'V("a")'),
		"unexpected ')' after expression",
	);
});

section("templ — variadic slots");

const SLOT_EXTRA = `templ I() {
	<i>x</i>
}
templ W(items ...gom.Node) {
	<div>{ items... }</div>
}
templ C(children ...gom.Node) {
	<div>{ children... }</div>
}`;

test("a variadic slot spread with nil mounts nothing", () => {
	assertEqual(
		renderV("ns []gom.Node", "@C(ns...)", "V(nil)", SLOT_EXTRA),
		"<div></div>",
	);
});

test("a Go call spreading a nil slice mounts nothing", () => {
	assertEqual(
		renderV("", "<span>s</span>", "C(nil...)", SLOT_EXTRA),
		"<div></div>",
	);
});

test("a variadic slot may have any name", () => {
	assertEqual(
		renderV("", "@W(I(), I())", "V()", SLOT_EXTRA),
		"<div><i>x</i><i>x</i></div>",
	);
});

test("a slot that names no parameter is an error", () => {
	assertThrows(
		() => renderV("", "<div>{ nope... }</div>", "V()"),
		"Undefined: 'nope'",
	);
});

section("templ — multi-value case and inline struct in for header");

test("case with several values matches any of them", () => {
	const body = "switch n {\ncase 1, 2:\n<p>x</p>\ndefault:\n<p>d</p>\n}";
	assertEqual(renderV("n int", body, "V(2)"), "<p>x</p>");
	assertEqual(renderV("n int", body, "V(1)"), "<p>x</p>");
	assertEqual(renderV("n int", body, "V(3)"), "<p>d</p>");
});

test("case values may be calls with commas", () => {
	const body =
		'switch s {\ncase f("A", "a"), f("b", "b"):\n<p>x</p>\ndefault:\n<p>d</p>\n}';
	const extra = "func f(a, b string) string { return a + b }";
	assertEqual(renderV("s string", body, 'V("bb")', extra), "<p>x</p>");
	assertEqual(renderV("s string", body, 'V("c")', extra), "<p>d</p>");
});

test("a multi-value case with a mismatched value is a type error", async () => {
	const { build, check } = await checkTempl(
		'switch name {\n\tcase "a", 1:\n\t\t<p>x</p>\n\t}',
	);
	for (const r of [build, check]) {
		assertEqual(r.code, 1);
		assertContains(
			r.stderr,
			"cannot convert 1 (untyped int constant) to type string",
		);
	}
});

test("for header may range over an inline struct literal", () => {
	assertEqual(
		renderV(
			"",
			"for _, s := range []struct{ A int }{{1}, {2}} {\n<p>{ s.A }</p>\n}",
			"V()",
		),
		"<p>1</p><p>2</p>",
	);
	assertEqual(
		renderV(
			"",
			"for _, v := range []interface{}{1, 2} {\n<p>{ v }</p>\n}",
			"V()",
		),
		"<p>1</p><p>2</p>",
	);
});

section("templ — fmt formatters");

test("fmt.Sprintf in a templ expression formats a float32 like Go", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Row(1))
}`,
		"row.templ": `package main
import "fmt"
templ Row(g float32) {
	<span>{ fmt.Sprintf("%0.1f", g) }</span>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app span").textContent, "1.0");
});

test("fmt.Sprint in a templ expression prints an int64 exactly", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Big(9007199254740993))
}`,
		"big.templ": `package main
import "fmt"
templ Big(n int64) {
	<span>{ fmt.Sprint(n) }</span>
}`,
	});
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(
		document.querySelector("#app span").textContent,
		"9007199254740993",
	);
});

function mountCase(arg, body) {
	return compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Case(${arg}))
}`,
		"case.templ": `package main
import "fmt"
${body}`,
	}).js;
}

test("fmt calls in every value of a templ case list get typed formatters", () => {
	const cases = [
		[
			`"1.0", 1`,
			`templ Case(s string, g float32) {
	switch s {
		case "a", fmt.Sprintf("%0.1f", g):
			<span>ok</span>
	}
}`,
		],
		[
			`"1.0", 1`,
			`templ Case(s string, g float32) {
	switch s {
		case "a", "b", fmt.Sprintf("%0.1f", g):
			<span>ok</span>
	}
}`,
		],
		[
			`"9007199254740993", 9007199254740993`,
			`templ Case(s string, n int64) {
	switch s {
		case "a", fmt.Sprint(n):
			<span>ok</span>
	}
}`,
		],
	];
	for (const [arg, body] of cases) {
		const js = mountCase(arg, body);
		const { document } = runInDom(js, '<div id="app"></div>');
		assertEqual(document.querySelector("#app").innerHTML, "<span>ok</span>");
		// One wrapper per fmt call: the case list does not duplicate it.  The
		// ensure() registration function is not a formatter and is not counted.
		assertEqual((js.match(/function gff_(?!\w*ensure\b)/g) ?? []).length, 1);
	}
});

test("a fmt call as the first templ case value gets one formatter", () => {
	const js = mountCase(
		`"1.0", 1`,
		`templ Case(s string, g float32) {
	switch s {
		case fmt.Sprintf("%0.1f", g), "a":
			<span>ok</span>
	}
}`,
	);
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app").innerHTML, "<span>ok</span>");
	// One wrapper per fmt call; the ensure() registration function is not a
	// formatter and is not counted.
	assertEqual((js.match(/function gff_(?!\w*ensure\b)/g) ?? []).length, 1);
});

// ── Inline whitespace ─────────────────────────────────────────

section("templ — inline whitespace");

// Renders View() with the given extra Go decls and returns #app's document.
function renderInline(body, decls = "") {
	const { js } = compilePkg({
		"main.go": `package main
${decls}
func main() {
	gom.Mount("#app", View())
}`,
		"view.templ": `package main
templ Badge() {
	<b>badge</b>
}
templ View() {
${body}
}`,
	});
	return runInDom(js, '<div id="app"></div>').document;
}

const INLINE_DECLS = `var x = 0
var a = 1
var b = 2
var name = "World"`;

for (const [title, body, want] of [
	["text around { expr }", "<p>Clicks: { x } times</p>", "Clicks: 0 times"],
	["expr then punctuation", "<p>Hello, { name }!</p>", "Hello, World!"],
	["expr then text", "<p>{ x } items</p>", "0 items"],
	["text then expr", "<p>Count: { x }</p>", "Count: 0"],
	[
		"text around inline tag",
		"<p>Before <span>mid</span> after</p>",
		"Before mid after",
	],
	[
		"space between inline tags",
		"<p><em>hi</em> <strong>there</strong></p>",
		"hi there",
	],
	["space between exprs", "<p>{ a } { b }</p>", "1 2"],
	["no space between exprs", "<p>{ a }-{ b }</p>", "1-2"],
	[
		"text around component",
		"<p>Before @Badge() after</p>",
		"Before badge after",
	],
	["void element then text", '<p><img src="a"> caption</p>', " caption"],
	["self-closed void then text", '<p><img src="a"/> caption</p>', " caption"],
	["multiline text then expr", "<p>\n  Hello { name }\n</p>", "Hello World"],
	[
		"newline before expr drops indent",
		"<p>\n  Hello\n  { name }\n</p>",
		"HelloWorld",
	],
	["indented line", "<p>\n  Indented line\n</p>", "Indented line"],
]) {
	test(`inline spacing: ${title}`, () => {
		const document = renderInline(body, INLINE_DECLS);
		assertEqual(document.querySelector("#app p").textContent, want);
	});
}

for (const [title, body, want] of [
	["space before a closing tag", "<p><b>Note: </b>text</p>", "Note: text"],
	["space after an opening tag", "<p>Hello<b> World</b></p>", "Hello World"],
	[
		"expr then space before a closing tag",
		"<p><b>{ name } </b>text</p>",
		"World text",
	],
	["one space across two tags", "<p>Hello <b> World</b></p>", "Hello World"],
	["spaces inside a lone tag", "<p><b> x </b></p>", "x"],
	["space before a closing tag at the end", "<p>a <b>b </b></p>", "a b"],
	["text around an if block", "<p>x if a == 1 { <b>y</b> } z</p>", "x y z"],
	// Both outer spaces stay; a browser shows them as one, as in HTML.
	["false if block", "<p>x if a == 2 { <b>y</b> } z</p>", "x  z"],
	[
		"text after an if block",
		"<p>if a == 1 { <b>y</b> } tail { name }</p>",
		"y tail World",
	],
	[
		"text after an else block",
		"<p>if a == 2 { <b>y</b> } else { <i>n</i> } tail</p>",
		"n tail",
	],
	[
		"text around a for block",
		"<p>x for _, v := range []int{1, 2} { <b>{ v }</b> } z</p>",
		"x 12 z",
	],
	[
		"text around a switch block",
		"<p>x switch a { case 1: <b>y</b> } z</p>",
		"x y z",
	],
	[
		"newline around an if block",
		"<p>\n  x\n  if a == 1 {\n    <b>y</b>\n  }\n  z\n</p>",
		"xyz",
	],
	[
		"non-breaking spaces next to { expr }",
		"<p>a\u00a0{ name }\u00a0b</p>",
		"a\u00a0World\u00a0b",
	],
	["non-breaking space before a tag", "<p>a\u00a0<b>b</b></p>", "a\u00a0b"],
]) {
	test(`inline spacing: ${title}`, () => {
		const document = renderInline(body, INLINE_DECLS);
		assertEqual(document.querySelector("#app p").textContent, want);
	});
}

test("inline spacing: children slot keeps surrounding spaces", () => {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", Outer())
}`,
		"view.templ": `package main
templ Wrap(children ...gom.Node) {
	<p>Before { children... } after</p>
}
templ Outer() {
	@Wrap(gom.Text("kid"))
}`,
	});
	const document = runInDom(js, '<div id="app"></div>').document;
	assertEqual(document.querySelector("#app p").textContent, "Before kid after");
});

test("inline spacing: multiline siblings stay element-only", () => {
	const document = renderInline(
		"<div>\n  <span>a</span>\n  <span>b</span>\n</div>",
	);
	assertEqual(document.querySelector("#app div").childNodes.length, 2);
});

test("inline spacing: comment across lines emits no text node", () => {
	const document = renderInline(
		"<div>\n  <span>a</span>\n  <!-- c --> <span>b</span>\n</div>",
	);
	assertEqual(document.querySelector("#app div").childNodes.length, 2);
});

test("inline spacing: switch case bodies keep inline spaces", () => {
	const document = renderInline(
		`<p>
	switch a {
		case 1:
			<b>one</b> then { name }
		default:
			x
	}
</p>`,
		INLINE_DECLS,
	);
	assertEqual(document.querySelector("#app p").textContent, "one then World");
});

// ── text, raw bodies and case headers ─────────────────────────

section("templ — text keywords, raw bodies, case headers");

function renderTempl(body, extra = "", mountArgs = "View()") {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", ${mountArgs})
}
${extra}`,
		"view.templ": `package main
templ View(${mountArgs === "View()" ? "" : "n int"}) {
${body}
}`,
	});
	return runInDom(js, '<div id="app"></div>').document;
}

for (const [name, text] of [
	["what if x", "what if x"],
	["motif x", "motif x"],
	["wait for it", "wait for it"],
	["flip the switch now", "flip the switch now"],
	["in case of fire", "in case of fire"],
	["the default value", "the default value"],
]) {
	test(`templ text containing keyword: ${name}`, () => {
		const document = renderTempl(`\t<p>${text}</p>`);
		assertEqual(document.querySelector("#app p").textContent, text);
	});
}

test("templ text: expression then 'if you want'", () => {
	const document = renderTempl(`\t<p>{ "n" } if you want</p>`);
	assertEqual(document.querySelector("#app p").textContent, "n if you want");
});

test("templ text: keyword alone on a line without brace is text", () => {
	const document = renderTempl("\t<p>\n\t\tif you want\n\t</p>");
	assertEqual(document.querySelector("#app p").textContent, "if you want");
});

test("templ control block `if x == 1 {` still renders", () => {
	const document = renderTempl(
		"\tif n == 1 {\n\t\t<b>one</b>\n\t}",
		"",
		"View(1)",
	);
	assertEqual(document.querySelector("#app b").textContent, "one");
});

test("templ <style> body is raw text", () => {
	const document = renderTempl("\t<style>.a { color: red }</style>");
	assertEqual(
		document.querySelector("#app style").textContent,
		".a { color: red }",
	);
});

test("templ <script> body is raw text", () => {
	const document = renderTempl(
		"\t<script>if (1) { var a = 1; }</script>\n\t<p>after</p>",
	);
	assertEqual(
		document.querySelector("#app script").textContent,
		"if (1) { var a = 1; }",
	);
	assertEqual(document.querySelector("#app p").textContent, "after");
});

test("templ switch: text bodies end at the next case, keywords inside stay text", () => {
	const document = renderTempl(
		"\tswitch n {\n\tcase 1:\n\t\tin case of fire\n\tcase 2:\n\t\ttwo\n\tdefault:\n\t\tthe default value\n\t}",
		"",
		"View(1)",
	);
	assertEqual(document.querySelector("#app").textContent, "in case of fire");
});

const CASE_DECLS = `
type Box[T any] struct{ V T }
func (b Box[T]) Get() T { return b.V }
`;

function renderCase(caseExpr, tag = "n", n = 1) {
	const { js } = compilePkg({
		"main.go": `package main
func main() {
	gom.Mount("#app", View(${n}))
}
${CASE_DECLS}`,
		"view.templ": `package main
templ View(n int) {
	switch ${tag} {
		case ${caseExpr}:
			<b>hit</b>
		default:
			<i>miss</i>
	}
}`,
	});
	return runInDom(js, '<div id="app"></div>').document;
}

test("templ case with composite literal and ':' (F85)", () => {
	const document = renderCase("Box[int]{V: 1}.Get()");
	assertEqual(document.querySelector("#app b").textContent, "hit");
});

test("templ case with slice expression", () => {
	const document = renderCase("[]int{5, 6, 7}[1:2][0] - 5", "n", 1);
	assertEqual(document.querySelector("#app b").textContent, "hit");
});

test("templ case with map literal index", () => {
	const document = renderCase('map[string]int{"k": 1}["k"]');
	assertEqual(document.querySelector("#app b").textContent, "hit");
});

test("templ case control `case 1:`", () => {
	const document = renderCase("1");
	assertEqual(document.querySelector("#app b").textContent, "hit");
});

test("templ case header with a comment holding ':'", () => {
	const document = renderTempl(
		"\tswitch n { case /* a:b */ 1: <span>one</span> }",
		"",
		"View(1)",
	);
	assertEqual(document.querySelector("#app span").textContent, "one");
});

test("templ case header with a line comment holding ':'", () => {
	const document = renderTempl(
		"\tswitch n {\n\tcase 3, // a: b\n\t\t1:\n\t\t<span>one</span>\n\t}",
		"",
		"View(1)",
	);
	assertEqual(document.querySelector("#app span").textContent, "one");
});

// Text of the `#app` root with runs of whitespace collapsed.
function appText(document) {
	return document.querySelector("#app").textContent.replace(/\s+/g, " ").trim();
}

for (const [name, body] of [
	[
		"if block",
		"\tswitch n {\n\tcase 1:\n\t\tif n == 1 {\n\t\t\tdefault: something\n\t\t}\n\t}",
	],
	[
		"inline if block",
		"\tswitch n { case 1: if n == 1 { default: something } }",
	],
	[
		"for block",
		"\tswitch n {\n\tcase 1:\n\t\tfor i := 0; i < 1; i++ {\n\t\t\tdefault: something\n\t\t}\n\t}",
	],
	[
		"element",
		"\tswitch n {\n\tcase 1:\n\t\t<p>\n\t\t\tdefault: something\n\t\t</p>\n\t}",
	],
]) {
	test(`templ switch: 'default:' inside a nested ${name} is text`, () => {
		const document = renderTempl(body, "", "View(1)");
		assertEqual(appText(document), "default: something");
	});
}

test("templ switch: 'case 2:' inside a nested if block is text", () => {
	const document = renderTempl(
		"\tswitch n { case 1: if n == 1 { case 2: foo } }",
		"",
		"View(1)",
	);
	assertEqual(appText(document), "case 2: foo");
});

test("templ switch: 'case 2:' inside an element is text", () => {
	const document = renderTempl(
		"\tswitch n { case 1:\n\t\t<p>x\n\t\t\tcase 2: y\n\t\t</p>\n\t}",
		"",
		"View(1)",
	);
	assertEqual(appText(document), "x case 2: y");
});

test("templ switch: 'case:' inside an element is text", () => {
	const document = renderTempl(
		"\tswitch n { case 1:\n\t\t<p>\n\t\t\tcase: something\n\t\t</p>\n\t}",
		"",
		"View(1)",
	);
	assertEqual(appText(document), "case: something");
});

test("templ switch: a void element does not hide the next case", () => {
	const document = renderTempl(
		"\tswitch n {\n\tcase 1:\n\t\tone<br>\n\tdefault:\n\t\t<i>d</i>\n\t}",
		"",
		"View(2)",
	);
	assertEqual(document.querySelector("#app").innerHTML, "<i>d</i>");
});

test("templ switch: <style> in a case body keeps 'case 1:'", () => {
	const document = renderTempl(
		"\tswitch n {\n\tcase 1:\n\t\t<style>case 1: x</style>\n\t}",
		"",
		"View(1)",
	);
	assertEqual(document.querySelector("#app style").textContent, "case 1: x");
});

test("templ switch: the next case still ends a body after a nested block", () => {
	const document = renderTempl(
		"\tswitch n {\n\tcase 1:\n\t\tif n == 1 {\n\t\t\t<b>one</b>\n\t\t}\n\tcase 2:\n\t\t<i>two</i>\n\t}",
		"",
		"View(2)",
	);
	assertEqual(document.querySelector("#app").innerHTML, "<i>two</i>");
});

for (const [name, line, want] of [
	["case study", "\tcase study", "case study"],
	["default option", "\tdefault option", "default option"],
	[
		"element then default option",
		"\t<b>hi</b>\n\tdefault option",
		"hidefault option",
	],
	["element then case study", "\t<b>hi</b>\n\tcase study", "hicase study"],
]) {
	test(`templ switch: case body text '${name}' without ':'`, () => {
		const document = renderTempl(
			`\tswitch n {\n\tcase 1:\n\t${line}\n\tcase 2:\n\t\ttwo\n\t}`,
			"",
			"View(1)",
		);
		assertEqual(appText(document), want);
	});
}

for (const [name, body, n, want] of [
	[
		"inline text bodies",
		"\t<p>x switch n { case 1: one case 2: two } z</p>",
		2,
		"x two z",
	],
	[
		"case after an element on the same line",
		"\tswitch n {\n\tcase 1:\n\t\t<b>one</b> case 2: <i>two</i>\n\t}",
		2,
		"two",
	],
]) {
	test(`templ switch: ${name}`, () => {
		const document = renderTempl(body, "", `View(${n})`);
		assertEqual(appText(document), want);
	});
}

for (const [name, body, want] of [
	["if before a tag", '\t<p>what if <span>{ "x" }</span></p>', "what if x"],
	[
		"for before a tag",
		'\t<p>click for <a href={ "/x" }>info</a></p>',
		"click for info",
	],
	[
		"switch before an expression",
		'\t<p>flip the switch { "x" }</p>',
		"flip the switch x",
	],
	["for before an expression", '\t<p>wait for { "x" }</p>', "wait for x"],
	["if before an expression", '\t<p>what if { "x" }</p>', "what if x"],
]) {
	test(`templ text: ${name} stays text`, () => {
		const document = renderTempl(body);
		assertEqual(document.querySelector("#app p").textContent, want);
	});
}

for (const [name, body, want] of [
	["if n<a", "\t<p>x if n<a { <b>y</b> } z</p>", "<p>x <b>y</b> z</p>"],
	[
		"for i<a",
		"\t<p>x for i := 0; i<a; i++ { <b>y</b> } z</p>",
		"<p>x <b>y</b><b>y</b> z</p>",
	],
]) {
	test(`templ block: '${name}' comparison after text is a block`, () => {
		const document = renderTempl(body, "var a = 2", "View(1)");
		assertEqual(document.querySelector("#app").innerHTML, want);
	});
}

test("templ text: link after 'for' keeps its href", () => {
	const document = renderTempl('\t<p>click for <a href={ "/x" }>info</a></p>');
	assertEqual(document.querySelector("#app a").getAttribute("href"), "/x");
});

for (const [name, body, want] of [
	[
		"tagless switch after text",
		"\t<p>x switch { case n == 1: <b>y</b> } z</p>",
		"x y z",
	],
	["if with '<' after text", "\t<p>a if n<2 { <b>y</b> } b</p>", "a y b"],
	["if at a tag start", "\t<p>if n == 1 { y }</p>", "y"],
	[
		"tagless switch at a line start",
		"\t<p>\n\t\tswitch {\n\t\tcase n == 1:\n\t\t\t<b>y</b>\n\t\t}\n\t</p>",
		"y",
	],
]) {
	test(`templ block: ${name}`, () => {
		const document = renderTempl(body, "", "View(1)");
		assertEqual(document.querySelector("#app p").textContent, want);
	});
}

for (const [name, body, n, want] of [
	[
		"case header continued after a comma",
		"switch n { case 1:\n\t<b>one</b>\ncase 2,\n\t3:\n\t<b>two3</b>\n}",
		3,
		"two3",
	],
	[
		"case header with a multi-line struct literal",
		"switch n { case 0:\n\t<b>zero</b>\ncase struct{ V int }{\n\tV: 1,\n}.V:\n\t<b>one</b>\n}",
		1,
		"one",
	],
	[
		"case header with a multi-line comment holding ':'",
		"switch n { case 0:\n\t<b>zero</b>\ncase /* a\n\t: b */ 1:\n\t<b>one</b>\n}",
		1,
		"one",
	],
	[
		"mid-line 'case …:' in text",
		"switch n { case 1:\n\tin case of fire: run\ncase 2:\n\ttwo\n}",
		1,
		"in case of fire: run",
	],
	[
		"mid-line 'case …:' in text, next case",
		"switch n { case 1:\n\tin case of fire: run\ncase 2:\n\ttwo\n}",
		2,
		"two",
	],
	[
		"mid-line 'default:' in text",
		"switch n { case 1:\n\tthe default: run\n}",
		1,
		"the default: run",
	],
	[
		"mid-line 'default:' in text, no match",
		"switch n { case 1:\n\tthe default: run\n}",
		2,
		"",
	],
	[
		"mid-line 'case' before a string holding ':'",
		'switch n { case 1:\n\tsee case "a:b" here\ncase 2:\n\ttwo\n}',
		1,
		'see case "a:b" here',
	],
	[
		"comment in a default header",
		"switch n {\n\tcase 2:\n\t\t<b>two</b>\n\tdefault /* c */ :\n\t\t<span>def</span>\n\t}",
		1,
		"def",
	],
	[
		"case study line then next case",
		"switch n {\n\tcase 1:\n\t\tone\n\t\tcase study\n\tcase 2:\n\t\ttwo\n\t}",
		2,
		"two",
	],
]) {
	test(`templ switch: ${name}`, () => {
		const document = renderTempl(`\t${body}`, "", `View(${n})`);
		assertEqual(appText(document), want);
	});
}

test("templ switch: a header without ':' at the switch level is an error", () => {
	assertThrows(
		() =>
			new TemplLexer(
				"templ V(n int) {\n\tswitch n {\n\tcase study\n\t}\n}",
			).tokenize(),
		"expected ':' after case",
	);
});

// Each case lexes `for`/`if` as text: a `for` block there would loop forever
// at run time, so the tokens are checked before rendering.
for (const [name, body, want] of [
	[
		"if after an element, before a tag",
		'<p><b>hi</b> if <span>{ "x" }</span></p>',
		"hi if x",
	],
	[
		"for after an element, before a tag",
		'<p><b>hi</b> for <a href={ "/x" }>info</a></p>',
		"hi for info",
	],
	[
		"if after an expression, before a tag",
		'<p>{ "a" } if <span>{ "x" }</span></p>',
		"a if x",
	],
	[
		"for after an expression, before an expression",
		'<p>{ "a" } for { "x" }</p>',
		"a for x",
	],
	[
		"for after an element, before an expression",
		'<p><b>wait</b> for { "x" }</p>',
		"wait for x",
	],
	[
		"for at a line start, before a tag",
		'<p>\n\t\tfor <a href={ "/x" }>details</a>\n\t</p>',
		"for details",
	],
	[
		"if at a line start, before a tag",
		'<p>\n\t\ttext\n\t\tif <span>{ "x" }</span>\n\t</p>',
		"text if x",
	],
	[
		"if before an HTML comment",
		'<p>what if <!-- c --> { "x" }</p>',
		"what if x",
	],
]) {
	test(`templ text: ${name} stays text`, () => {
		const src = `templ View() {\n\t${body}\n}`;
		const blocks = new TemplLexer(src)
			.tokenize()
			.filter((t) => t.type === "TEMPL_IF" || t.type === "TEMPL_FOR");
		assertEqual(blocks.length, 0);
		const document = renderTempl(`\t${body}`);
		assertEqual(appText(document), want);
	});
}

for (const [name, body, want] of [
	[
		"if n<a/1 at a line start",
		"\t<p>\n\t\tif n<a/1 { <b>y</b> }\n\t</p>",
		"<p><b>y</b></p>",
	],
	[
		"if n<a/1 after text",
		"\t<p>x if n<a/1 { <b>y</b> } z</p>",
		"<p>x<b>y</b>z</p>",
	],
	[
		"for at a line start before an element body",
		"\t<p>\n\t\tfor i := 0; i<a; i++ { <b>y</b> }\n\t</p>",
		"<p><b>y</b><b>y</b></p>",
	],
]) {
	test(`templ block: ${name}`, () => {
		const document = renderTempl(body, "var a = 2", "View(1)");
		assertEqual(
			document.querySelector("#app").innerHTML.replace(/\s+/g, ""),
			want,
		);
	});
}

// A tag with whitespace before its `>` or `/>` is still a tag, so a keyword
// before it stays text, as it does before `<br/>` or `<span>`.
for (const [name, body, want] of [
	[
		"if before <br />",
		'\t<p>what if <br /> { "x" }</p>',
		"<p>what if <br> x</p>",
	],
	[
		"if before <span >",
		'\t<p>what if <span >{ "x" }</span></p>',
		"<p>what if <span>x</span></p>",
	],
	[
		"for before <i >",
		'\t<p>wait for <i >{ "x" }</i></p>',
		"<p>wait for <i>x</i></p>",
	],
	[
		"switch before <br\t/>",
		'\t<p>flip the switch <br\t/> { "x" }</p>',
		"<p>flip the switch <br> x</p>",
	],
]) {
	test(`templ text: ${name} stays text`, () => {
		const document = renderTempl(body);
		assertEqual(document.querySelector("#app").innerHTML, want);
	});
}

for (const [name, body] of [
	["mid-line", "\tswitch n { case 1: one case <br />: foo }"],
	["own line", "\tswitch n {\n\tcase 1:\n\t\tone\n\t\tcase <br />: foo\n\t}"],
	[
		"own line, <hr >",
		"\tswitch n {\n\tcase 1:\n\t\tone\n\t\tcase <hr >: foo\n\t}",
	],
]) {
	test(`templ switch: 'case <br />:' ${name} is text like 'case <br/>:'`, () => {
		const spaced = renderTempl(body, "", "View(1)");
		const tight = renderTempl(
			body.replace(/<(\w+) \/?>/, "<$1/>"),
			"",
			"View(1)",
		);
		assertEqual(appText(spaced), "one case : foo");
		assertEqual(
			spaced.querySelector("#app").innerHTML.replace(/\s+/g, " "),
			tight.querySelector("#app").innerHTML.replace(/\s+/g, " "),
		);
	});
}

// A Go shift or `>=` after `n<a ` is not a tag with a spaced `>`.
for (const [name, body, want] of [
	["if n<a >> 1", "\t<p>x if n<a >> 1 { <b>y</b> } z</p>", "<p>x<b>y</b>z</p>"],
	[
		"case n<a >> 1",
		"\tswitch {\n\tcase n<a >> 1:\n\t\t<b>y</b>\n\t}",
		"<b>y</b>",
	],
]) {
	test(`templ block: '${name}' is Go`, () => {
		const document = renderTempl(body, "var a = 4", "View(1)");
		assertEqual(
			document.querySelector("#app").innerHTML.replace(/\s+/g, ""),
			want,
		);
	});
}

test("templ block: a spaced shift in a Go header is type-checked as Go", () => {
	assertThrows(
		() => renderTempl("\t<p>x if n<b >> 1 { <i>y</i> } z</p>", "", "View(1)"),
		"Undefined: 'b'",
	);
	assertThrows(
		() =>
			renderTempl(
				"\tswitch {\n\tcase n<b >= 1:\n\t\t<i>y</i>\n\t}",
				"",
				"View(1)",
			),
		"Undefined: 'b'",
	);
});

section("templ — boxing of address-taken variables");

test("a parameter whose address a handler takes is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Hello(1))
}`,
		"hello.templ": `package main

templ Hello(x int) {
	<div onclick={func() { p := &x; *p++ }}>{ x }</div>
}`,
	});
	assertContains(js, "x = { value: x }");
	// The mount still renders the parameter's value through the box.
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "1");
});

test("a range for variable whose address a handler takes is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Rows([]int{1, 2}))
}`,
		"rows.templ": `package main

templ Rows(xs []int) {
	for _, x := range xs {
		<div onclick={func() { p := &x; *p++ }}>{ x }</div>
	}
}`,
	});
	assertContains(js, "x = { value:");
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelectorAll("#app div").length, 2);
	assertEqual(document.querySelector("#app div").textContent, "1");
});

test("a three-clause for variable whose address a handler takes is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Count(3))
}`,
		"count.templ": `package main

templ Count(n int) {
	for i := 0; i < n; i++ {
		<div onclick={func() { p := &i; *p++ }}>{ i }</div>
	}
}`,
	});
	assertContains(js, "i = { value:");
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelectorAll("#app div").length, 3);
});

test("a global whose address a handler takes is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Hello())
}`,
		"hello.templ": `package main

var g int

templ Hello() {
	<div onclick={func() { p := &g; *p++ }()}>{ g }</div>
}`,
	});
	// The declaration is a { value } box, so the handler's write is visible.
	assertContains(js, "let g = { value: 0 }");
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "1");
});

test("a global addr-taken by one of several handlers is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Two())
}`,
		"two.templ": `package main

var g int

templ Two() {
	<div onclick={func() { p := &g; *p++ }()}>{ g }</div>
	<span onclick={func() { q := &g; *q++ }()}>{ g }</span>
}`,
	});
	assertContains(js, "let g = { value: 0 }");
	const { document } = runInDom(js, '<div id="app"></div>');
	// Each handler runs during emission, before its element's text reads.
	assertEqual(document.querySelector("#app div").textContent, "1");
	assertEqual(document.querySelector("#app span").textContent, "2");
});

test("a global addr-taken alongside a boxed parameter is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Both(5))
}`,
		"both.templ": `package main

var g int

templ Both(x int) {
	<div onclick={func() { p := &g; *p++ }()}>{ g }</div>
	<span onclick={func() { q := &x; *q++ }()}>{ x }</span>
}`,
	});
	assertContains(js, "let g = { value: 0 }");
	assertContains(js, "x = { value: x }");
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "1");
	assertEqual(document.querySelector("#app span").textContent, "6");
});

test("a global not addr-taken stays unboxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Hello())
}`,
		"hello.templ": `package main

var g = 5

templ Hello() {
	<div>{ g }</div>
}`,
	});
	assert(!js.includes("g = { value"), `global was boxed:\n${js}`);
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "5");
});

test("two globals both addr-taken by handlers are boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

func main() {
	gom.Mount("#app", Two())
}`,
		"two.templ": `package main

var a int
var b int

templ Two() {
	<div onclick={func() { p := &a; *p++ }()}>{ a }</div>
	<span onclick={func() { q := &b; *q++ }()}>{ b }</span>
}`,
	});
	assertContains(js, "let a = { value: 0 }");
	assertContains(js, "let b = { value: 0 }");
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "1");
	assertEqual(document.querySelector("#app span").textContent, "1");
});

test("a global addr-taken in a templ and read in a Go func is boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

var g int

func bump() {
	g = g + 1
}

func main() {
	bump()
	gom.Mount("#app", Hello())
}`,
		"hello.templ": `package main

templ Hello() {
	<div onclick={func() { p := &g; *p++ }()}>{ g }</div>
}`,
	});
	assertContains(js, "let g = { value: 0 }");
	const { document } = runInDom(js, '<div id="app"></div>');
	// bump() runs before the mount and the handler during it: both writes
	// land in the box.
	assertEqual(document.querySelector("#app div").textContent, "2");
});

test("a templ parameter and for variable of a defined array type calling a pointer-receiver method in a handler are boxed", () => {
	const { js } = compilePkg({
		"main.go": `package main

type Arr [2]int

func (a *Arr) Bump() { a[0]++ }

func main() {
	gom.Mount("#app", ArrBox(Arr{1, 2}, []Arr{{10, 20}}))
}`,
		"arr.templ": `package main

import "strconv"

templ ArrBox(a Arr, xs []Arr) {
	<div onclick={func() { a.Bump() }()}>{ strconv.Itoa(a[0]) }</div>
	for _, x := range xs {
		<span onclick={func() { x.Bump() }()}>{ strconv.Itoa(x[0]) }</span>
	}
}`,
	});
	assertContains(js, "a = { value:");
	assertContains(js, "x = { value:");
	const { document } = runInDom(js, '<div id="app"></div>');
	assertEqual(document.querySelector("#app div").textContent, "2");
	assertEqual(document.querySelector("#app span").textContent, "11");
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
