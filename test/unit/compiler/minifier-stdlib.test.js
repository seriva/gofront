// GoFront test suite — minified output of programs that import the Go-source
// standard library must parse and behave like the unminified output.

import { minify } from "../../../src/cli/minifier.js";
import {
	assertContains,
	assertEqual,
	checkSyntax,
	compile,
	runJs,
	section,
	test,
} from "../helpers.js";

section("Minifier — stdlib-importing programs");

const PROGRAMS = {
	fmt: `package main

import "fmt"

func main() {
	fmt.Println("hello", 42, 3.5)
	fmt.Println(fmt.Sprintf("%05d|%x|%q", 42, 255, "hi"))
}`,
	strings: `package main

import (
	"fmt"
	"strings"
)

func main() {
	fmt.Println(strings.ToUpper("abc"), strings.Split("a,b,c", ","))
	fmt.Println(strings.Repeat("ab", 3), strings.Contains("hello", "ell"))
}`,
	strconv: `package main

import (
	"fmt"
	"strconv"
)

func main() {
	n, err := strconv.Atoi("123")
	fmt.Println(n, err)
	fmt.Println(strconv.Itoa(-45), strconv.FormatFloat(1.5, 'f', 2, 64))
}`,
	"unicode/utf8": `package main

import (
	"fmt"
	"unicode/utf8"
)

func main() {
	s := "héllo, 世界"
	fmt.Println(utf8.RuneCountInString(s), utf8.ValidString(s))
	r, size := utf8.DecodeRuneInString("世")
	fmt.Println(r, size)
}`,
	"encoding/json": `package main

import (
	"encoding/json"
	"fmt"
)

type P struct {
	Name string \`json:"name"\`
	Age  int    \`json:"age"\`
}

func main() {
	b, _ := json.Marshal(P{"Ann", 30})
	fmt.Println(string(b))
	var p P
	err := json.Unmarshal([]byte(\`{"name":"Bob","age":7}\`), &p)
	fmt.Println(p.Name, p.Age, err)
}`,
	sort: `package main

import (
	"fmt"
	"sort"
)

func main() {
	xs := []int{3, 1, 2}
	sort.Ints(xs)
	fmt.Println(xs)
}`,
	time: `package main

import (
	"fmt"
	"time"
)

func main() {
	d := 90 * time.Second
	fmt.Println(d.Minutes(), d)
}`,
	bytes: `package main

import (
	"bytes"
	"fmt"
)

func main() {
	var b bytes.Buffer
	b.WriteString("hello ")
	b.WriteString("world")
	fmt.Println(b.String(), b.Len())
}`,
};

for (const [pkg, source] of Object.entries(PROGRAMS)) {
	test(`minified ${pkg} program parses and matches unminified output`, () => {
		const { js, errors } = compile(source);
		assertEqual(errors.length, 0);
		const expected = runJs(js);
		for (const mangle of [false, true]) {
			const out = minify(js, { mangle });
			const syntax = checkSyntax(out, pkg.replace("/", "-"));
			assertEqual(syntax, null);
			assertEqual(runJs(out), expected);
		}
	});
}

section("Minifier — non-ASCII classification");

// The tokenizer classifies characters by char code. These outputs pin what
// the per-character regex classification produced, so the table stays
// output-neutral: non-ASCII letters are not identifier characters (they scan
// as single-character operators) and non-ASCII whitespace is whitespace.
test("non-ASCII whitespace and identifiers tokenize unchanged", () => {
	assertEqual(minify("let a =\u00A01;"), "let a=1;");
	assertEqual(minify("let a\u3000= 2;"), "let a=2;");
	assertEqual(minify("let a\u00fc = 1;"), "let a\u00fc=1;");
	assertEqual(minify("const \u00fc=1;"), "const\u00fc=1;");
	assertEqual(
		minify('let s = "h\u00e9llo \u4e16\u754c";'),
		'let s="h\u00e9llo \u4e16\u754c";',
	);
	assertEqual(minify("let s = `\u00A0x`;"), "let s=`\u00A0x`;");
	assertEqual(minify("let a = 1; // \u00fc\nlet b = 2;"), "let a=1;let b=2;");
});

test("stdlib bundle minifies deterministically and keeps non-ASCII content", () => {
	const { js, errors } = compile(PROGRAMS["unicode/utf8"]);
	assertEqual(errors.length, 0);
	const out = minify(js);
	assertEqual(minify(js), out);
	assertEqual(checkSyntax(out, "unicode-utf8"), null);
	assertContains(out, "h\u00e9llo, \u4e16\u754c");
});
