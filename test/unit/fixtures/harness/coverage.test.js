// Harness fixture: calls one src/ function (Lexer.tokenize) so the coverage
// recorder in helpers.js has a called function to mark, beside readRawString
// in the same file, which the fixture never calls.
import { Lexer } from "../../../../src/lexer/lexer.js";
import { assert, section, test } from "../../helpers.js";

section("harness coverage");

test("tokenizes source", () => {
	const tokens = new Lexer(
		"package main\nfunc main() {}",
		"main.go",
	).tokenize();
	assert(tokens.length > 0, "tokenize must produce tokens");
});

test("tokenizes package clause", () => {
	const tokens = new Lexer("package main\n", "main.go").tokenize();
	assert(tokens.length > 0, "tokenize must produce tokens");
});
