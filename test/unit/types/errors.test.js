// GoFront test suite — type errors and type assertions

import { fileURLToPath } from "node:url";
import { Lexer } from "../../../src/lexer/lexer.js";
import { Parser } from "../../../src/parser/index.js";
import { TypeChecker } from "../../../src/typechecker/index.js";
import {
	assertContains,
	assertEqual,
	assertErrorContains,
	assertThrows,
	compile,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

section("Type errors");

const typeErrorCases = [
	[
		"undefined variable",
		`package main
func main() { console.log(notDefined) }`,
		"notDefined",
	],
	[
		"wrong argument count",
		`package main
func add(a int, b int) int { return a + b }
func main() { add(1) }`,
		"argument",
	],
	[
		"too many arguments",
		`package main
func id(x int) int { return x }
func main() { id(1, 2, 3) }`,
		"Too many arguments",
	],
	[
		"return type mismatch",
		`package main
func getNum() int { return "oops" }`,
		'cannot use "oops" (untyped string constant) as int value in return statement',
	],
	[
		"field access on unknown type",
		`package main
type Box struct { W float64 }
func main() {
  b := Box{W: 1.0}
  console.log(b.Height)
}`,
		"Height",
	],
	[
		"calling non-function",
		`package main
func main() {
  x := 42
  x()
}`,
		"Cannot call non-function",
	],
	[
		"duplicate function declaration",
		`package main
func foo() {}
func foo() {}`,
		"foo",
	],
	[
		"field access on int variable",
		`package main
func main() {
  x := 42
  console.log(x.Foo)
}`,
		"Foo",
	],
	[
		"field access on string variable",
		`package main
func main() {
  s := "hello"
  console.log(s.Length)
}`,
		"Length",
	],
	[
		"field access on bool variable",
		`package main
func main() {
  b := true
  console.log(b.Value)
}`,
		"has no field",
	],
	[
		"field access on slice",
		`package main
func main() {
  xs := []int{1, 2, 3}
  console.log(xs.Missing)
}`,
		"has no field",
	],
	[
		"type mismatch in assign",
		`package main
func main() {
  var x int = "not an int"
}`,
		'cannot use "not an int" (untyped string constant) as int value in variable declaration',
	],
	[
		"wrong return type from function",
		`package main
func name() string {
  return 42
}`,
		"cannot use 42 (untyped int constant) as string value in return statement",
	],
	[
		"calling result of non-function expression",
		`package main
func main() {
  s := "hello"
  s()
}`,
		"Cannot call non-function",
	],
	[
		"undefined field on struct",
		`package main
type Rect struct { W int; H int }
func main() {
  r := Rect{W: 10, H: 5}
  console.log(r.Depth)
}`,
		"Depth",
	],
	[
		"wrong number of values in multi-assign",
		`package main
func pair() (int, int) { return 1, 2 }
func main() {
  a, b, c := pair()
}`,
		"not used",
	],
	[
		"defer non-call expression is rejected",
		`package main
func main() {
  defer 42
}`,
		"defer",
	],
	[
		"error.Error field access on non-error is rejected",
		`package main
func main() {
  x := 42
  console.log(x.Error)
}`,
		"has no field",
	],
	[
		"wrong argument type to function",
		`package main
func double(n int) int { return n * 2 }
func main() { double("hello") }`,
		'cannot use "hello" (untyped string constant) as int value in argument to double',
	],
	[
		"wrong field type in struct literal",
		`package main
type Point struct { X int; Y int }
func main() { _ := Point{X: "not an int", Y: 2} }`,
		'cannot use "not an int" (untyped string constant) as int value in struct literal',
	],
	[
		"undefined type in var declaration",
		`package main
func main() { var x Phantom; _ = x }`,
		"Phantom",
	],
	[
		"undefined type in function parameter",
		`package main
func greet(x Ghost) {}`,
		"Ghost",
	],
	[
		"calling non-existent method on struct",
		`package main
type Rect struct { W int }
func main() {
  r := Rect{W: 10}
  r.Fly()
}`,
		"Fly",
	],
	[
		"interface not satisfied when method has wrong return type",
		`package main
type Runner interface { Speed() int }
type Dog struct{}
func (d Dog) Speed() string { return "fast" }
func race(r Runner) {}
func main() { race(Dog{}) }`,
		"does not implement",
	],
	[
		"assigning wrong type to struct field",
		`package main
type Box struct { Count int }
func main() {
  b := Box{}
  b.Count = "five"
}`,
		'cannot use "five" (untyped string constant) as int value in assignment',
	],
	[
		"undefined type in struct field definition",
		`package main
type Widget struct { Child Ghost }`,
		"Ghost",
	],
];

for (const [name, code, expected] of typeErrorCases) {
	test(name, () => {
		const { errors } = compile(code);
		assertErrorContains(errors, expected);
	});
}

// ═════════════════════════════════════════════════════════════
// Edge case tests
// ═════════════════════════════════════════════════════════════

section("Type assertions");

test("type assertion extracts concrete value", () => {
	const { js } = compile(`package main
type Animal interface { Sound() string }
type Dog struct {}
func (d Dog) Sound() string { return "woof" }
func speak(a Animal) string {
  d := a.(Dog)
  return d.Sound()
}
func main() {
  console.log(speak(Dog{}))
}`);
	assertEqual(runJs(js), "woof");
});

test("comma-ok type assertion — success", () => {
	const { js } = compile(`package main
func main() {
  var x any = 42
  n, ok := x.(int)
  console.log(n, ok)
}`);
	assertEqual(runJs(js), "42 true");
});

test("comma-ok type assertion — failure is safe", () => {
	const { js } = compile(`package main
func main() {
  var x any = "hello"
  _, ok := x.(int)
  console.log(ok)
}`);
	assertEqual(runJs(js), "false");
});

test("type assertion on non-interface source is a compile error", () => {
	const { errors } = compile(`package main
func main() {
  x := 42
  _ = x.(string)
}`);
	assertErrorContains(errors, "is not an interface");
});

test("type assertion on interface source is allowed", () => {
	const { js, errors } = compile(`package main
type Animal interface { Sound() string }
type Dog struct {}
func (d Dog) Sound() string { return "woof" }
func main() {
  var a Animal = Dog{}
  d := a.(Dog)
  console.log(d.Sound())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "woof");
});

test("type assertion on any source is allowed", () => {
	const { js, errors } = compile(`package main
func main() {
  var x any = 42
  v := x.(int)
  console.log(v)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("plain type assertion panics on type mismatch", () => {
	const { js, errors } = compile(`package main
func main() {
  var x any = "hello"
  v := x.(int)
  console.log(v)
}`);
	assertEqual(errors.length, 0);
	assertThrows(() => runJs(js), "interface conversion");
});

test("comma-ok assertion returns zero value on failure", () => {
	const { js, errors } = compile(`package main
func main() {
  var x any = "hello"
  v, ok := x.(int)
  console.log(v, ok)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "0 false");
});

test("comma-ok assertion returns value on success", () => {
	const { js, errors } = compile(`package main
func main() {
  var x any = 42
  v, ok := x.(int)
  console.log(v, ok)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42 true");
});

test("comma-ok assertion on struct returns zero on failure", () => {
	const { js, errors } = compile(`package main
type Dog struct { Name string }
func main() {
  var x any = 42
  d, ok := x.(Dog)
  console.log(d, ok)
}`);
	assertEqual(errors.length, 0);
	assertContains(runJs(js), "false");
});

// ═════════════════════════════════════════════════════════════
// Scoping and closures
// ═════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════
// Error values — richer error types (v0.0.5)
// ═════════════════════════════════════════════════════════════

section("Error as interface type");

test("error type has Error() method", () => {
	const { js, errors } = compile(`package main
func main() {
  var e error = error("hello")
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "hello");
});

test("error is assignable from struct with Error() string", () => {
	const { js, errors } = compile(`package main
type MyErr struct { Msg string }
func (e MyErr) Error() string { return e.Msg }
func main() {
  var e error = MyErr{Msg: "custom"}
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "custom");
});

test("error is not assignable from struct without Error()", () => {
	const { errors } = compile(`package main
type Plain struct { X int }
func main() {
  var e error = Plain{X: 1}
  _ = e
}`);
	assertErrorContains(errors, "does not implement");
});

test("error return type accepts nil", () => {
	const { js, errors } = compile(`package main
func ok() error { return nil }
func main() {
  e := ok()
  console.log(e == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("error return type accepts custom error struct", () => {
	const { js, errors } = compile(`package main
type AppErr struct { Code int }
func (e AppErr) Error() string { return "app error" }
func fail() error { return AppErr{Code: 42} }
func main() {
  e := fail()
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "app error");
});

section("Runtime error objects");

test("error(msg) creates object with .Error() method", () => {
	const { js, errors } = compile(`package main
func main() {
  e := error("bad input")
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "bad input");
});

test("errors.New(msg) creates object with .Error() method", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  e := errors.New("not found")
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "not found");
});

test("fmt.Errorf creates error object", () => {
	const { js, errors } = compile(`package main
func main() {
  e := fmt.Errorf("code %d", 42)
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "code 42");
});

test("error toString() works in string context", () => {
	const { js, errors } = compile(`package main
func main() {
  e := error("oops")
  console.log(fmt.Sprintf("err: %s", e))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "err: oops");
});

test("error comparison with nil works", () => {
	const { js, errors } = compile(`package main
func mayFail(fail bool) error {
  if fail { return error("failed") }
  return nil
}
func main() {
  e1 := mayFail(false)
  e2 := mayFail(true)
  console.log(e1 == nil)
  console.log(e2 == nil)
  console.log(e2 != nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true\nfalse\ntrue");
});

section("Custom error types");

test("struct with Error() string satisfies error interface", () => {
	const { js, errors } = compile(`package main
type NotFoundError struct { Name string }
func (e NotFoundError) Error() string { return "not found: " + e.Name }
func main() {
  var e error = NotFoundError{Name: "item"}
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "not found: item");
});

test("return custom error from function returning error", () => {
	const { js, errors } = compile(`package main
type ValidationError struct { Field string; Message string }
func (e ValidationError) Error() string { return e.Field + ": " + e.Message }
func validate(name string) error {
  if len(name) == 0 { return ValidationError{Field: "name", Message: "required"} }
  return nil
}
func main() {
  err := validate("")
  if err != nil { console.log(err.Error()) }
  err2 := validate("ok")
  console.log(err2 == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "name: required\ntrue");
});

test("custom error .Error() method called correctly", () => {
	const { js, errors } = compile(`package main
type TimeoutError struct { Seconds int }
func (e TimeoutError) Error() string { return fmt.Sprintf("timeout after %d seconds", e.Seconds) }
func main() {
  e := TimeoutError{Seconds: 30}
  console.log(e.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "timeout after 30 seconds");
});

section("Type assertions on errors");

test("type assertion on error to concrete type", () => {
	const { js, errors } = compile(`package main
type MyErr struct { Code int }
func (e MyErr) Error() string { return "err" }
func getErr() error { return MyErr{Code: 42} }
func main() {
  e := getErr()
  me := e.(MyErr)
  console.log(me.Code)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("type assertion comma-ok on error", () => {
	const { js, errors } = compile(`package main
type MyErr struct { Code int }
func (e MyErr) Error() string { return "err" }
func getErr() error { return MyErr{Code: 7} }
func main() {
  e := getErr()
  me, ok := e.(MyErr)
  console.log(ok)
  console.log(me.Code)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true\n7");
});

test("type assertion fails for non-matching error type", () => {
	const { js, errors } = compile(`package main
type ErrA struct {}
func (e ErrA) Error() string { return "a" }
type ErrB struct {}
func (e ErrB) Error() string { return "b" }
func getErr() error { return ErrA{} }
func main() {
  e := getErr()
  _, ok := e.(ErrB)
  console.log(ok)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "false");
});

section("errors.Is / errors.Unwrap");

test("errors.Unwrap returns wrapped error", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  inner := errors.New("disk full")
  outer := fmt.Errorf("write failed: %w", inner)
  unwrapped := errors.Unwrap(outer)
  console.log(unwrapped.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "disk full");
});

test("errors.Unwrap returns nil for non-wrapped error", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  e := errors.New("plain")
  u := errors.Unwrap(e)
  console.log(u == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("errors.Is matches sentinel error", () => {
	const { js, errors } = compile(`package main
import "errors"
var ErrNotFound = errors.New("not found")
func lookup() error { return ErrNotFound }
func main() {
  err := lookup()
  console.log(errors.Is(err, ErrNotFound))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("errors.Is walks error chain", () => {
	const { js, errors } = compile(`package main
import "errors"
var ErrNotFound = errors.New("not found")
func main() {
  wrapped := fmt.Errorf("lookup: %w", ErrNotFound)
  console.log(errors.Is(wrapped, ErrNotFound))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("errors.Is returns false for different sentinel", () => {
	const { js, errors } = compile(`package main
import "errors"
var ErrNotFound = errors.New("not found")
var ErrTimeout = errors.New("timeout")
func main() {
  console.log(errors.Is(ErrNotFound, ErrTimeout))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "false");
});

section("fmt.Errorf with %w");

test("fmt.Errorf with %w wraps error", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  inner := errors.New("file not found")
  outer := fmt.Errorf("read config: %w", inner)
  console.log(outer.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "read config: file not found");
});

test("fmt.Errorf with %w: Unwrap returns original", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  inner := errors.New("disk full")
  outer := fmt.Errorf("write: %w", inner)
  u := errors.Unwrap(outer)
  console.log(u.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "disk full");
});

test("fmt.Errorf without %w does not wrap", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  e := fmt.Errorf("error %d", 42)
  u := errors.Unwrap(e)
  console.log(u == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

section("Sentinel errors");

test("package-level error vars as sentinels", () => {
	const { js, errors } = compile(`package main
import "errors"
var ErrAuth = errors.New("unauthorized")
func check(ok bool) error {
  if !ok { return ErrAuth }
  return nil
}
func main() {
  err := check(false)
  console.log(errors.Is(err, ErrAuth))
  err2 := check(true)
  console.log(err2 == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true\ntrue");
});

test("errors.Is with sentinel across function call", () => {
	const { js, errors } = compile(`package main
import "errors"
var ErrNotFound = errors.New("not found")
func find(name string) error {
  if name == "" { return ErrNotFound }
  return nil
}
func process() error {
  return fmt.Errorf("process: %w", find(""))
}
func main() {
  err := process()
  console.log(errors.Is(err, ErrNotFound))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

section("Error backward compatibility");

test("error toString() in string concatenation", () => {
	const { js, errors } = compile(`package main
import "errors"
func main() {
  e := errors.New("bad")
  s := "error: " + e.Error()
  console.log(s)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "error: bad");
});

test("(value, error) return pattern still works", () => {
	const { js, errors } = compile(`package main
func divide(a int, b int) (int, error) {
  if b == 0 { return 0, error("division by zero") }
  return a / b, nil
}
func main() {
  r, e := divide(10, 2)
  console.log(r, e == nil)
  _, e2 := divide(1, 0)
  console.log(e2.Error())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5 true\ndivision by zero");
});

section("Multi-value returns and assignment mismatch");

test("assigning multi-value return to single variable with := fails typecheck", () => {
	const { errors } = compile(`package main
func getPair() (int, string) { return 1, "ok" }
func main() {
  x := getPair()
}`);
	assertErrorContains(
		errors,
		"assignment mismatch: 1 variable but returns 2 values",
	);
});

test("assigning multi-value return to too many variables with := fails typecheck", () => {
	const { errors } = compile(`package main
func getPair() (int, string) { return 1, "ok" }
func main() {
  a, b, c := getPair()
}`);
	assertErrorContains(
		errors,
		"assignment mismatch: 3 variables but returns 2 values",
	);
});

test("assigning multi-value return to single variable with var fails typecheck", () => {
	const { errors } = compile(`package main
func getPair() (int, string) { return 1, "ok" }
func main() {
  var x = getPair()
}`);
	assertErrorContains(
		errors,
		"assignment mismatch: 1 variable but returns 2 values",
	);
});

test("assigning multi-value return to single variable with = fails typecheck", () => {
	const { errors } = compile(`package main
func getPair() (int, string) { return 1, "ok" }
func main() {
  var x int
  x = getPair()
}`);
	assertErrorContains(
		errors,
		"assignment mismatch: 1 variable but returns 2 values",
	);
});

test(".d.ts tuple return maps to multi-value return and enforces assignment count", () => {
	// Valid tuple destructuring
	const { js, errors } = compile(`package main
import "js:tuple_test.d.ts"
func main() {
  count, setCount := useState(0)
  setCount(1)
  console.log(count)
}`);
	assertEqual(errors.length, 0);
	assertContains(js, "let [count, setCount] = useState(0);");

	// Invalid single-variable assignment
	const { errors: errs } = compile(`package main
import "js:tuple_test.d.ts"
func main() {
  x := useState(0)
}`);
	assertErrorContains(
		errs,
		"assignment mismatch: 1 variable but returns 2 values",
	);

	// Variadic call to h with 0, 1, and 2 children
	const { errors: hErrors } = compile(`package main
import "js:tuple_test.d.ts"
func main() {
  h("div", nil)
  h("div", nil, "child1")
  h("div", nil, "child1", "child2")
}`);
	assertEqual(hErrors.length, 0);
});

test("assignment mismatch arity checks on scalars (:=, =, var, excess values)", () => {
	const c1 = compile(`package main
func main() {
  a, b := 1
  _, _ = a, b
}`);
	assertErrorContains(
		c1.errors,
		"assignment mismatch: 2 variables but 1 value",
	);

	const c2 = compile(`package main
func main() {
  var a, b int
  a, b = 1
  _, _ = a, b
}`);
	assertErrorContains(
		c2.errors,
		"assignment mismatch: 2 variables but 1 value",
	);

	const c3 = compile(`package main
func main() {
  var a, b = 1
  _, _ = a, b
}`);
	assertErrorContains(
		c3.errors,
		"assignment mismatch: 2 variables but 1 value",
	);

	const c4 = compile(`package main
func main() {
  a := 1, 2
  _ = a
}`);
	assertErrorContains(
		c4.errors,
		"assignment mismatch: 1 variable but 2 values",
	);
});

test("comma-ok map assignment typechecking and const assertions", () => {
	const c1 = compile(`package main
func main() {
	m := map[string]int{"k": 1}
	var v string
	var ok int
	v, ok = m["k"]
	_ = v
	_ = ok
}`);
	assertErrorContains(
		c1.errors,
		'cannot use m["k"] (value of type int) as string value in assignment',
	);
	assertErrorContains(
		c1.errors,
		'cannot use m["k"] (value of type bool) as int value in assignment',
	);

	const c2 = compile(`package main
func main() {
	m := map[string]int{"k": 1}
	const ok = true
	var v int
	v, ok = m["k"]
	_ = v
}`);
	assertErrorContains(c2.errors, "cannot assign to ok (neither addressable");

	const c3 = compile(`package main
func main() {
	m := map[string]int{"k": 1}
	var v int
	var ok bool
	v, ok = m["k"]
	console.log(v, ok)
}`);
	assertEqual(c3.errors.length, 0);
	assertEqual(runJs(c3.js), "1 true");
});

test("one diagnostic per root cause", () => {
	const unknown = compile(`package main
func F(x Foo) {}
func main() {}`);
	assertEqual(unknown.errors.length, 1);
	assertErrorContains(unknown.errors, "Unknown type 'Foo'");

	const pkg = compile(`package main
import "reflect"
func main() { _ = reflect.TypeOf(1) }`);
	assertEqual(pkg.errors.length, 1);
	assertErrorContains(pkg.errors, "package 'reflect' is not available");

	const member = compile(`package main
import "os"
func main() { _, _ = os.ReadFile("x") }`);
	assertEqual(member.errors.length, 1);
	assertErrorContains(member.errors, "os.ReadFile is not available");

	const real = compile(`package main
func two() (int, int) { return 1, 2 }
func main() { _, _ = 1 }`);
	assertEqual(real.errors.length, 1);
	assertErrorContains(
		real.errors,
		"assignment mismatch: 2 variables but 1 value",
	);
});

test("a bare checker reports an undefined identifier", () => {
	const tc = new TypeChecker();
	tc.checkExpr({ kind: "Ident", name: "foo" }, tc.globals);
	assertErrorContains(tc.errors, "Undefined: 'foo'");
});

test("i += f reports one mismatched-types error", () => {
	const { errors } = compile(`package main
func main() {
	i := 1
	f := 2.0
	i += f
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"invalid operation: i += f (mismatched types int and float64)",
	);
});

test("dereferencing an undefined name reports only the undefined name", () => {
	const { errors } = compile(`package main
func main() {
	v := missingVar
	_ = *v
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(errors, "missingVar");
});

test("a forwarded call argument of the wrong type reports the call and its position", () => {
	const { errors } = compile(`package main
func f() (float64, float64) { return 1, 2 }
func g(a int, b float64) {}
func main() {
	g(f())
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"cannot use f() (value of type float64) as int value in argument to g",
	);
	assertEqual(errors[0].line, 5);
	assertEqual(errors[0].col, 4);
});

test("a forwarded call yielding an any needs an assertion for a concrete parameter", () => {
	const { errors } = compile(`package main
func f() (any, int) { return "oops", 2 }
func g(a int, b int) {}
func main() {
	g(f())
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"cannot use f() (value of type any) as int value in argument to g: need type assertion",
	);
	assertEqual(errors[0].line, 5);
});

test("a forwarded call yielding an any needs an assertion for a method interface", () => {
	const { errors } = compile(`package main
type I interface{ M() }
func f() (any, int) { return nil, 1 }
func g(a I, b int) {}
func main() {
	g(f())
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"cannot use f() (value of type any) as I value in argument to g: need type assertion",
	);
});

test("a forwarded call yielding an any is accepted for any parameters", () => {
	const { errors } = compile(`package main
func f() (any, int) { return "ok", 2 }
func g(a any, b int) {}
func main() {
	g(f())
}`);
	assertEqual(errors.length, 0);
});

test("a forwarded call returned from a func with no results reports the tuple", () => {
	const { errors } = compile(`package main
func g() (int, string) { return 1, "a" }
func f() {
	return g()
}
func main() { f() }`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"too many return values (have (int, string), want ())",
	);
	assertEqual(errors[0].line, 4);
});

section("Type errors — positions of bindings and range operands");

test("ranging over a non-iterator func reports the range operand's position", () => {
	const { errors } = compile(`package main

func fn(int) {}

func main() {
	for _ = range fn {
	}
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"cannot range over func: not an iterator function",
	);
	assertErrorContains(errors, "at line 6:16");
});

test("a := range over a non-iterator func reports the range operand's position", () => {
	const { errors } = compile(`package main

func fn(int) {}

func main() {
	for x := range fn {
		_ = x
	}
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(
		errors,
		"cannot range over func: not an iterator function",
	);
	assertErrorContains(errors, "at line 6:17");
});

test("a bare range over a non-iterator func reports the range operand's position", () => {
	const { errors } = compile(`package main

func fn(int) {}

func main() {
	for range fn {
	}
}`);
	assertEqual(errors.length, 1);
	assertErrorContains(errors, "at line 6:12");
});

test("a type-switch binding records its declaring identifier in each clause", () => {
	const source = `package main

func f(v any) {
	switch x := v.(type) {
	case int:
		_ = x
	default:
		_ = x
	}
}

func main() { f(1) }`;
	const ast = new Parser(
		new Lexer(source, "t.go").tokenize(),
		"t.go",
		source,
	).parse();
	const checker = new TypeChecker();
	const seen = [];
	const report = checker._reportUnused.bind(checker);
	checker._reportUnused = (scope, node) => {
		// The switch header scope (its init) is reported too, with no `x`.
		const binding = scope.localNode("x");
		if (node?.kind === "TypeSwitchStmt" && binding) seen.push(binding);
		return report(scope, node);
	};
	checker.check(ast);
	assertEqual(checker.errors.length, 0);
	assertEqual(seen.length, 2);
	for (const n of seen) {
		assertEqual(n?.kind, "Ident");
		assertEqual(`${n._line}:${n._col}`, "4:9");
	}
});

test("too many range-over-iterator variables are reported at the extra variable", () => {
	for (const [head, at] of [
		["a, b := range iter", "at line 5:9"],
		["a, b = range iter", "at line 5:9"],
	]) {
		const { errors } = compile(`package main

func main() {
	iter := func(yield func(int) bool) { yield(1) }
	for ${head} {
	}
}`);
		assertErrorContains(errors, "range over iterator: too many loop variables");
		assertErrorContains(errors, at);
	}
});

test("an assignment mismatch in a for, if or switch header is positioned", () => {
	for (const [head, at] of [
		["for a := f(); false; {\n\t}", "at line 6:6"],
		["if a := f(); false {\n\t}", "at line 6:5"],
		["switch a := f(); a {\n\t}", "at line 6:9"],
		["for a, b := 1; false; {\n\t}", "at line 6:6"],
		["for a := 0; false; a, b = 1 {\n\t}", "at line 6:21"],
	]) {
		const { errors } = compile(`package main

func f() (int, int) { return 1, 2 }

func main() {
	${head}
}`);
		assertErrorContains(errors, "assignment mismatch");
		assertErrorContains(errors, at);
	}
});

test("a comparison of mismatched operands reports one error", () => {
	const { errors } = compile(`package main

func main() {
	var s []int
	_ = s == 1
}`);
	assertErrorContains(errors, "mismatched types []int and untyped int");
	assertEqual(errors.length, 1);
});

test("an interface compared with a slice type reports Go's comparable cause", () => {
	const { errors } = compile(`package main

type I interface{ M() }
type S []int

func (S) M() {}

func main() {
	var i I
	var s S
	_ = i == s
}`);
	assertErrorContains(errors, "i == s (slice can only be compared to nil)");
	assertEqual(errors.length, 1);
});

test("an operator an operand's kind lacks is reported once, as Go words it", () => {
	for (const [stmt, msg] of [
		["_ = b < b", "b < b (operator < not defined on bool)"],
		["_ = c < c", "c < c (operator < not defined on complex128)"],
		["_ = b - b", "operator - not defined on b (variable of type bool)"],
		["_ = x && x", "operator && not defined on x (variable of type int)"],
		["_ = x && x && x", "operator && not defined on x (variable of type int)"],
		["_ = x || x || x", "operator || not defined on x (variable of type int)"],
		["_ = f % 2 + s", "operator % not defined on f (variable of type float64)"],
		["_ = ^f", "operator ^ not defined on f (variable of type float64)"],
		["_ = !x", "operator ! not defined on x (variable of type int)"],
		["_ = -b", "operator - not defined on b (variable of type bool)"],
		["_ = x + s", "x + s (mismatched types int and string)"],
	]) {
		const { errors } = compile(`package main

func main() {
	var b bool
	var c complex128
	var x int
	var f float64
	var s string
	${stmt}
	_, _, _, _, _ = b, c, x, f, s
}`);
		assertErrorContains(errors, msg);
		assertEqual(errors.length, 1);
	}
});

test("a slice, map or func compared with a JS-dynamic value is accepted in both operand orders", () => {
	for (const dyn of ["JSON.foo", "JSON.foo.bar", 'JSON.parse("1")']) {
		for (const v of ["s", "m", "f"]) {
			for (const expr of [`${v} == ${dyn}`, `${dyn} == ${v}`]) {
				const { errors } = compile(`package main

func main() {
	var s []int
	var m map[string]int
	var f func()
	_, _, _ = s, m, f
	_ = ${expr}
}`);
				assertEqual(errors.length, 0);
			}
		}
	}
});

test("a compound shift of a float with a bad count reports one error", () => {
	const { errors } = compile(`package main

func main() {
	var f float64 = 1.0
	f <<= 1.5
}`);
	assertErrorContains(
		errors,
		"shifted operand f (variable of type float64) must be integer",
	);
	assertEqual(errors.length, 1);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
