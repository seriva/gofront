// GoFront test suite — structs, embedded structs, methods

import { fileURLToPath } from "node:url";
import {
	assert,
	assertAllTargetsOutput,
	assertEqual,
	assertErrorContains,
	assertJsTargetsOutput,
	assertOutput,
	assertProgramOutput,
	compile,
	compileHybrid,
	compileHybridProject,
	runJs,
	section,
	summarize,
	test,
} from "../helpers.js";

section("new of struct types");

test("new of an alias of an anonymous struct returns the struct (V5.2, V5.3)", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T = struct{ A [2]int }
type U = struct{ N int }

func main() {
	p := new(T)
	fmt.Println(p.A[0])
	fmt.Println(new(U).N)
	q := new(U)
	*q = U{N: 7}
	q.N++
	fmt.Println(q.N, *q)
	*p = T{A: [2]int{3, 4}}
	fmt.Println(p.A, *p)
}
`,
		"0\n0\n8 {8}\n[3 4] {[3 4]}\n",
	);
});

test("new of a defined type over a struct returns the struct", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ N int }
type D S
type E struct{ S }

func main() {
	d := new(D)
	d.N = 4
	e := new(E)
	e.N = 5
	fmt.Println(*d, *e, new(D).N)
}
`,
		"{4} {{5}} 0\n",
	);
});

section("Pointer receivers");

test("new(T) zero-initialises struct fields", () => {
	const { js } = compile(`package main
type Counter struct { n int }
func main() {
  c := new(Counter)
  console.log(c.value.n)
}`);
	assertEqual(runJs(js), "0");
});

test("pointer receiver mutates through new(T)", () => {
	const { js } = compile(`package main
type Counter struct { N int }
func (c *Counter) Inc() { c.N = c.N + 1 }
func (c *Counter) Get() int { return c.N }
func main() {
  c := new(Counter)
  c.Inc()
  c.Inc()
  c.Inc()
  console.log(c.Get())
}`);
	assertEqual(runJs(js), "3");
});

test("pointer receiver is typed *T: appending it to []*T does not clone", () => {
	const { js, errors } = compile(`package main
type Node struct { N int }
func (n *Node) Push(q []*Node) []*Node {
  q = append(q, n)
  return q
}
func main() {
  n := &Node{N: 1}
  q := n.Push(nil)
  n.N = 2
  console.log(q[0].N, q[0] == n)
}`);
	assertEqual(errors.length, 0);
	assert(!js.includes("n.__clone()"), "pointer receiver must not be cloned");
	assertEqual(runJs(js), "2 true");
});

test("field named after its own struct type does not shadow the class", () => {
	const { js } = compile(`package main
type Project struct { Title string }
type View struct { Project Project; Other Project }
func main() {
  v := View{}
  console.log(v.Project.Title == "", v.Other.Title == "")
  w := View{Project: Project{Title: "x"}}
  console.log(w.Project.Title)
}`);
	assertEqual(runJs(js), "true true\nx");
});

// ═════════════════════════════════════════════════════════════
// Store functions (example app logic)
// ═════════════════════════════════════════════════════════════

section("Store functions (moveTodo / removeTodo / filters)");

test("moveTodo reorders the list", () => {
	const { js, errors } = compile(`package main
type Todo struct { id int; text string; done bool; priority int }
var todos []Todo
var nextId int
func addTodo(text string, priority int) {
  todos = append(todos, Todo{id: nextId, text: text, done: false, priority: priority})
  nextId++
}
func moveTodo(fromId int, toId int) {
  if fromId == toId { return }
  var item Todo
  var rest []Todo
  for _, t := range todos {
    if t.id == fromId { item = t } else { rest = append(rest, t) }
  }
  var result []Todo
  inserted := false
  for _, t := range rest {
    if t.id == toId { result = append(result, item); inserted = true }
    result = append(result, t)
  }
  if !inserted { result = append(result, item) }
  todos = result
}
func main() {
  addTodo("a", 0)
  addTodo("b", 0)
  addTodo("c", 0)
  moveTodo(0, 2)
  for _, t := range todos { console.log(t.text) }
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "b\na\nc");
});

test("moveTodo to end when target not found", () => {
	const { js } = compile(`package main
type Todo struct { id int; text string; done bool; priority int }
var todos []Todo
var nextId int
func addTodo(text string, priority int) {
  todos = append(todos, Todo{id: nextId, text: text, done: false, priority: priority})
  nextId++
}
func moveTodo(fromId int, toId int) {
  if fromId == toId { return }
  var item Todo
  var rest []Todo
  for _, t := range todos {
    if t.id == fromId { item = t } else { rest = append(rest, t) }
  }
  var result []Todo
  inserted := false
  for _, t := range rest {
    if t.id == toId { result = append(result, item); inserted = true }
    result = append(result, t)
  }
  if !inserted { result = append(result, item) }
  todos = result
}
func main() {
  addTodo("a", 0)
  addTodo("b", 0)
  addTodo("c", 0)
  moveTodo(0, 99)
  for _, t := range todos { console.log(t.text) }
}`);
	assertEqual(runJs(js), "b\nc\na");
});

test("removeTodo removes by id", () => {
	const { js } = compile(`package main
type Todo struct { id int; text string; done bool; priority int }
var todos []Todo
var nextId int
func addTodo(text string, priority int) {
  todos = append(todos, Todo{id: nextId, text: text, done: false, priority: priority})
  nextId++
}
func removeTodo(id int) {
  var next []Todo
  for _, t := range todos {
    if t.id != id { next = append(next, t) }
  }
  todos = next
}
func main() {
  addTodo("a", 0)
  addTodo("b", 0)
  addTodo("c", 0)
  removeTodo(1)
  for _, t := range todos { console.log(t.text) }
}`);
	assertEqual(runJs(js), "a\nc");
});

test("clearCompleted removes only done todos", () => {
	const { js } = compile(`package main
type Todo struct { id int; text string; done bool; priority int }
var todos []Todo
var nextId int
func addTodo(text string, priority int) {
  todos = append(todos, Todo{id: nextId, text: text, done: false, priority: priority})
  nextId++
}
func clearCompleted() {
  var next []Todo
  for _, t := range todos {
    if !t.done { next = append(next, t) }
  }
  todos = next
}
func main() {
  addTodo("a", 0)
  addTodo("b", 0)
  addTodo("c", 0)
  todos[1].done = true
  clearCompleted()
  for _, t := range todos { console.log(t.text) }
}`);
	assertEqual(runJs(js), "a\nc");
});

test("visibleTodos FilterActive returns only incomplete", () => {
	const { js } = compile(`package main
const (
  FilterAll = iota
  FilterActive
  FilterCompleted
)
type Todo struct { id int; text string; done bool; priority int }
var todos []Todo
var nextId int
var currentFilter int
func addTodo(text string, priority int) {
  todos = append(todos, Todo{id: nextId, text: text, done: false, priority: priority})
  nextId++
}
func visibleTodos() []Todo {
  switch currentFilter {
  case FilterActive:
    var out []Todo
    for _, t := range todos { if !t.done { out = append(out, t) } }
    return out
  case FilterCompleted:
    var out []Todo
    for _, t := range todos { if t.done { out = append(out, t) } }
    return out
  default:
    return todos
  }
}
func main() {
  addTodo("a", 0)
  addTodo("b", 0)
  addTodo("c", 0)
  todos[0].done = true
  currentFilter = FilterActive
  for _, t := range visibleTodos() { console.log(t.text) }
}`);
	assertEqual(runJs(js), "b\nc");
});

// ═════════════════════════════════════════════════════════════
// CLI flags
// ═════════════════════════════════════════════════════════════

section("Embedded structs");

test("embedded struct fields accessible on outer struct", () => {
	const { js, errors } = compile(`package main
type Animal struct {
  Name string
}
type Dog struct {
  Animal
  Breed string
}
func main() {
  d := Dog{Breed: "Lab"}
  d.Name = "Rex"
  console.log(d.Name)
  console.log(d.Breed)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Rex\nLab");
});

test("embedded struct initialised via type key in composite literal", () => {
	const { js, errors } = compile(`package main
type Animal struct {
  Name string
}
type Dog struct {
  Animal
  Breed string
}
func main() {
  d := Dog{Animal: Animal{Name: "Rex"}, Breed: "Lab"}
  console.log(d.Name)
  console.log(d.Breed)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Rex\nLab");
});

test("embedded struct methods promoted to outer struct", () => {
	const { js, errors } = compile(`package main
type Greeter struct {
  prefix string
}
func (g Greeter) Greet(name string) string {
  return g.prefix + name
}
type Bot struct {
  Greeter
}
func main() {
  b := Bot{Greeter: Greeter{prefix: "Hello, "}}
  console.log(b.Greet("world"))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Hello, world");
});

test("unknown field on embedded struct errors", () => {
	const { errors } = compile(`package main
type Animal struct { Name string }
type Dog struct { Animal }
func main() {
  _ := Dog{BadField: "x"}
}`);
	assertErrorContains(errors, "BadField");
});

test("outer method overrides promoted embedded method", () => {
	const { js, errors } = compile(`package main
type Base struct {}
func (b Base) Speak() string { return "base" }
type Child struct {
  Base
}
func (c Child) Speak() string { return "child" }
func main() {
  c := Child{}
  console.log(c.Speak())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "child");
});

test("embedded struct zero-value initialisation", () => {
	const { js, errors } = compile(`package main
type Animal struct {
  Name string
  Age  int
}
type Dog struct {
  Animal
  Breed string
}
func main() {
  d := Dog{}
  console.log(d.Name)
  console.log(d.Age)
  console.log(d.Breed)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "\n0\n");
});

test("multiple embedded structs in one type", () => {
	const { js, errors } = compile(`package main
type Walker struct { Speed int }
type Talker struct { Volume int }
type Person struct {
  Walker
  Talker
  Name string
}
func main() {
  p := Person{Walker: Walker{Speed: 5}, Talker: Talker{Volume: 8}, Name: "Bob"}
  console.log(p.Speed)
  console.log(p.Volume)
  console.log(p.Name)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "5\n8\nBob");
});

const EMBED_PKG = `package pkga

type T struct{ N int }
type Inner struct{ K int }
type W struct{ In Inner }
type Arr struct{ Q [2]int }
type G[V any] struct{ V V }
`;

async function runWithPkga(body, imports = "") {
	const { lines } = await compileHybridProject({
		"pkga/a.go": EMBED_PKG,
		"main.go": `package main

import (
	"fmt"${imports}

	"./pkga"
)

${body}`,
	});
	return lines.join("\n");
}

test("anonymous struct embedding another package's type is copied by its field name", async () => {
	const got = await runWithPkga(`func main() {
	var v any = struct{ pkga.T; X []int }{}
	fmt.Println(v)
	switch x := v.(type) {
	case struct{ pkga.T; X []int }:
		x.N = 5
		x.T.N++
		fmt.Println(x, v, x.T)
	}
	var h any = struct{ S struct{ pkga.T }; X []int }{}
	switch x := h.(type) {
	case struct{ S struct{ pkga.T }; X []int }:
		x.S.N = 7
		fmt.Println(x, h)
	}
	a := struct{ pkga.W; X int }{}
	b := a
	b.In.K = 3
	fmt.Println(a, b)
	c := struct{ pkga.Arr; F float64 }{}
	d := c
	d.Q[0] = 1
	fmt.Println(c, d, c == d)
}`);
	assertEqual(
		got,
		"{{0} []}\n{{6} []} {{0} []} {6}\n{{{7}} []} {{{0}} []}\n{{{0}} 0} {{{3}} 0}\n{{[0 0]} 0} {{[1 0]} 0} false",
	);
});

test("copies of anonymous structs embedding package types compare equal to literals", async () => {
	const got = await runWithPkga(`type L struct{ N int }

func param(s struct{ pkga.T; F float64; Z [2]int }) bool {
	s.Z[0] = 1
	s.Z[0] = 0
	return s == struct{ pkga.T; F float64; Z [2]int }{}
}

func ptr(t struct{ *pkga.T; Z [2]int }) int {
	t.Z[0] = 1
	return t.N
}

func main() {
	var v any = struct{ pkga.T; F float64 }{}
	switch x := v.(type) {
	case struct{ pkga.T; F float64 }:
		fmt.Println(x == struct{ pkga.T; F float64 }{}, x)
	}
	var p any = struct{ *L; A [2]int }{&L{N: 4}, [2]int{1, 2}}
	switch x := p.(type) {
	case struct{ *L; A [2]int }:
		x.A[0] = 9
		fmt.Println(x.N, x.A, p.(struct{ *L; A [2]int }).A)
	}
	var g any = struct{ pkga.G[int]; X []int }{}
	switch x := g.(type) {
	case struct{ pkga.G[int]; X []int }:
		x.V = 4
		fmt.Println(x, g)
	}
	fmt.Println(param(struct{ pkga.T; F float64; Z [2]int }{}))
	fmt.Println(ptr(struct{ *pkga.T; Z [2]int }{&pkga.T{N: 6}, [2]int{}}))
}`);
	assertEqual(got, "true {{0} 0}\n4 [9 2] [1 2]\n{{4} []} {{0} []}\ntrue\n6");
});

test("a copy of an anonymous struct embedding a qualified generic struct clones the embedded value", async () => {
	const got =
		await runWithPkga(`func paramG(a struct{ pkga.G[int]; F float64 }) int {
	a.V = 99
	return a.V
}

func main() {
	a := struct{ pkga.G[int]; F float64 }{pkga.G[int]{V: 1}, 1}
	fmt.Println(paramG(a), a.V, a.F)
}`);
	assertEqual(got, "99 1 1");
});

test("JSON round trip of an anonymous struct embedding another package's type", async () => {
	const got = await runWithPkga(
		`func main() {
	b, err := json.Marshal(struct{ pkga.T; X []int }{})
	fmt.Println(string(b), err)
	v := struct{ pkga.T; X []int }{}
	fmt.Println(json.Unmarshal([]byte(\`{"N":4,"X":[1]}\`), &v), v)
	var a any = v
	fmt.Printf("%v %+v\\n", a, a)
}`,
		'\n\t"encoding/json"',
	);
	assertEqual(
		got,
		'{"N":0,"X":null} <nil>\n<nil> {{4} [1]}\n{{4} [1]} {T:{N:4} X:[1]}',
	);
});

// ═════════════════════════════════════════════════════════════
// String formatting (fmt package)
// ═════════════════════════════════════════════════════════════

section("Struct tags");

test("struct tag is parsed and ignored", () => {
	const js = compile(`package main
type User struct {
	Name string \`json:"name"\`
	Age  int    \`json:"age"\`
}
func main() {
	u := User{Name: "Alice", Age: 30}
	console.log(u.Name)
	console.log(u.Age)
}`).js;
	assertEqual(runJs(js), "Alice\n30");
});

test("struct with mixed tagged and untagged fields", () => {
	const js = compile(`package main
type Point struct {
	X int \`json:"x"\`
	Y int
}
func main() {
	p := Point{X: 3, Y: 4}
	console.log(p.X + p.Y)
}`).js;
	assertEqual(runJs(js), "7");
});

// ── Bitwise compound assignments ──────────────────────────────

section("Struct tags — edge cases");

test("struct tag on embedded struct field", () => {
	const js = compile(`package main
type Base struct {
	ID int \`json:"id"\`
}
type User struct {
	Base
	Name string \`json:"name"\`
}
func main() {
	u := User{Base: Base{ID: 1}, Name: "Alice"}
	console.log(u.ID)
	console.log(u.Name)
}`).js;
	assertEqual(runJs(js), "1\nAlice");
});

test("multiple fields sharing a line with tag", () => {
	const js = compile(`package main
type T struct {
	X int \`json:"x"\`
	Y int \`json:"y"\`
	Z int \`json:"z"\`
}
func main() {
	t := T{X: 1, Y: 2, Z: 3}
	console.log(t.X + t.Y + t.Z)
}`).js;
	assertEqual(runJs(js), "6");
});

// ── recover() — additional scenarios ─────────────────────────

section("new() for struct types");

test("new(T) pointer — field access via .value", () => {
	// Pointer to struct is modelled as { value: T }; access fields via ptr.value.Field
	const js = compile(`package main
type Box struct { N int }
func main() {
	p := new(Box)
	p.value.N = 42
	console.log(p.value.N)
}`).js;
	assertEqual(runJs(js), "42");
});

test("new(T) pointer — multiple fields", () => {
	const js = compile(`package main
type Vec struct { X int; Y int }
func main() {
	p := new(Vec)
	p.value.X = 3
	p.value.Y = 4
	console.log(p.value.X + p.value.Y)
}`).js;
	assertEqual(runJs(js), "7");
});

// ── Local type declarations ───────────────────────────────────

section("Address-of & and dereference *");

test("& (address-of) is transparent — wraps as {value: T}", () => {
	// In GoFront, & on a variable is syntactically accepted; field access through
	// the pointer variable compiles and runs correctly.
	const { js, errors } = compile(`package main
type Box struct { N int }
func main() {
	b := Box{N: 42}
	p := &b
	console.log(p.N)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("* (dereference) in expression is transparent", () => {
	const { js, errors } = compile(`package main
type Node struct { Val int }
func (n *Node) Get() int { return n.Val }
func main() {
	n := Node{Val: 7}
	console.log(n.Get())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7");
});

// ── Positional (unkeyed) struct literals ─────────────────────

section("Positional (unkeyed) struct literals");

test("Point{1, 2} generates correct struct fields", () => {
	const { js, errors } = compile(`package main
type Point struct {
  X int
  Y int
}
func main() {
  p := Point{1, 2}
  println(p.X, p.Y)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2");
});

test("positional struct literal in slice []Point{{1,2},{3,4}}", () => {
	const { js, errors } = compile(`package main
type Point struct { X int; Y int }
func main() {
  pts := []Point{{1, 2}, {3, 4}}
  for _, p := range pts {
    println(p.X, p.Y)
  }
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "1 2\n3 4");
});

test("three-field struct positional literal", () => {
	const { js, errors } = compile(`package main
type RGB struct { R int; G int; B int }
func main() {
  c := RGB{255, 128, 0}
  println(c.R, c.G, c.B)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "255 128 0");
});

test("positional struct literal rejects wrong count", () => {
	const { errors } = compile(`package main
type Point struct { X int; Y int }
func main() {
  _ = Point{1, 2, 3}
}`);
	assertErrorContains(errors, "too many values");
});

// ── Method values (.bind) ─────────────────────────────────────

section("Method values (.bind)");

test("bound method value retains receiver", () => {
	const { js, errors } = compile(`package main
type Counter struct { N int }
func (c Counter) Value() int { return c.N }
func main() {
  c := Counter{N: 42}
  f := c.Value
  println(f())
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "42");
});

test("bound method passed to higher-order function", () => {
	const { js, errors } = compile(`package main
type Greeter struct { Name string }
func (g Greeter) Greet() string { return "Hello " + g.Name }
func call(f func() string) string { return f() }
func main() {
  g := Greeter{Name: "World"}
  println(call(g.Greet))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "Hello World");
});

// ── Struct and array equality ─────────────────────────────────

section("Struct and array equality");

test("two structs with same fields are equal", () => {
	const { js, errors } = compile(`package main
type Point struct { X int; Y int }
func main() {
  a := Point{X: 1, Y: 2}
  b := Point{X: 1, Y: 2}
  println(a == b)
  println(a != b)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true\nfalse");
});

test("two structs with different fields are not equal", () => {
	const { js, errors } = compile(`package main
type Point struct { X int; Y int }
func main() {
  a := Point{X: 1, Y: 2}
  b := Point{X: 1, Y: 3}
  println(a == b)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "false");
});

test("slice == nil is still valid (not struct equality)", () => {
	const { js, errors } = compile(`package main
func main() {
  var s []int
  println(s == nil)
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "true");
});

test("comparing two non-nil slices is a type error", () => {
	const { errors } = compile(`package main
func main() {
  a := []int{1, 2}
  b := []int{1, 2}
  println(a == b)
}`);
	assertErrorContains(errors, "slice can only be compared to nil");
});

// ── Method expressions (T.Method) ────────────────────────────

section("Method expressions (T.Method)");

test("T.Method produces a function taking a receiver", () => {
	const { js, errors } = compile(`package main
type Point struct { X int; Y int }
func (p Point) Sum() int { return p.X + p.Y }
func main() {
  f := Point.Sum
  p := Point{X: 3, Y: 4}
  println(f(p))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "7");
});

test("method expression passed to higher-order function", () => {
	const { js, errors } = compile(`package main
type Counter struct { N int }
func (c Counter) Value() int { return c.N }
func apply(f func(Counter) int, c Counter) int { return f(c) }
func main() {
  c := Counter{N: 10}
  println(apply(Counter.Value, c))
}`);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "10");
});

section("Struct literals and embedded fields in JS (Task 0.27)");

test("elided &T in slice and map literals builds the pointer (P14)", () => {
	const res = compileHybrid(`package main

type P struct{ A int }

func Main() int {
	xs := []*P{{1}, {2}}
	m := map[string]*P{"a": {7}}
	xs[0].A += 10
	return xs[1].A*100 + xs[0].A*10 + m["a"].A
}
`).run("Main");
	assertEqual(res.jsRes, 2 * 100 + 11 * 10 + 7);
	assertEqual(Number(res.wasmRes), 317);
});

test("a write through a promoted field reaches the embedded value (P70)", () => {
	const res = compileHybrid(`package main

type In struct{ A int }
type Out struct{ In }

func Main() int {
	o := Out{}
	o.A = 5
	o.A += 47
	p := &o
	p.A++
	return o.A*100 + o.In.A
}
`).run("Main");
	assertEqual(res.jsRes, 5353);
	assertEqual(Number(res.wasmRes), 5353);
});

test("a promoted pointer-receiver method mutates the embedded value", () => {
	const res = compileHybrid(`package main

type In struct{ A int }

func (i *In) Inc() { i.A++ }

type Out struct{ In }

func Main() int {
	o := Out{}
	o.Inc()
	o.Inc()
	return o.A*10 + o.In.A
}
`).run("Main");
	assertEqual(res.jsRes, 22);
	assertEqual(Number(res.wasmRes), 22);
});

test("fmt prints struct map keys as Go does (P15)", () => {
	const res = compileHybrid(`package main

import "fmt"

type P struct{ A int }

func Main() string {
	m := map[P]int{P{1}: 2}
	m[P{3}] = 4
	return fmt.Sprint(map[P]int{P{1}: 2}, len(m), m[P{3}], m[P{1}])
}
`).run("Main");
	assertEqual(res.jsRes, "map[{1}:2] 2 4 2");
	assertEqual(res.wasmRes, res.jsRes);
});

test("struct map keys sort field by field", () => {
	const { js, errors } = compile(`package main

import "fmt"

type P struct{ A, B int }

func main() {
	m := map[P]int{P{10, 1}: 1, P{2, 5}: 2, P{2, 3}: 3}
	fmt.Println(m)
}
`);
	assertEqual(errors.length, 0, errors.join("\n"));
	assertEqual(runJs(js), "map[{2 3}:3 {2 5}:2 {10 1}:1]");
});

section("Positional embedded literal inside a keyed literal");

test("a positional struct literal as a keyed field value", async () => {
	const src = `package main


type In struct{ X int }
type Out struct {
	A In
	B int
}
type Base struct{ n int }
type Outer struct {
	Base
	v string
}

func main() {
	o := Out{A: In{3}}
	println(o.A.X)
	x := Outer{Base: Base{7}, v: "x"}
	println(x.n, x.v)
}
`;
	const { js, errors } = compile(src);
	assertEqual(errors.length, 0);
	assertEqual(runJs(js), "3\n7 x");
	await assertProgramOutput(src, "3\n7 x\n");
});

section("Fields and methods named like runtime properties");

test("fields named __clone, __t and __ref keep their own values", async () => {
	await assertAllTargetsOutput(
		`package main


type T struct{ __clone, __t, __ref int }

func main() {
	a := T{1, 2, 3}
	b := a
	b.__clone = 9
	println(a.__clone, b.__clone, any(a).(T).__t, a.__ref)
}
`,
		"1 9 2 3\n",
	);
});

test("a method named __clone is called, not the generated copy", async () => {
	await assertAllTargetsOutput(
		`package main


type T struct{ N int }

func (t T) __clone() int { return t.N * 10 }

func main() {
	a := T{1}
	b := a
	b.N = 2
	println(a.__clone(), b.__clone())
}
`,
		"10 20\n",
	);
});

test("a field named __x copies, prints, compares and keys a map", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type T struct {
	__x int
	Y   [2]int
}

func main() {
	a := T{__x: 1}
	b := a
	b.Y[0] = 5
	fmt.Printf("%+v %+v\\n", a, b)
	fmt.Println(a == b, a == T{__x: 1})
	m := map[T]int{a: 1, b: 2}
	fmt.Println(len(m), m[a], m[b])
}
`,
		"{__x:1 Y:[0 0]} {__x:1 Y:[5 0]}\nfalse true\n2 1 2\n",
	);
});

test("a promoted __clone field goes through the embedded struct", async () => {
	await assertAllTargetsOutput(
		`package main


type In struct{ __clone, V int }
type Out struct {
	In
	W int
}

func main() {
	o := Out{In{1, 2}, 3}
	p := o
	p.__clone = 8
	p.V = 9
	println(o.__clone, p.__clone, o.V, p.V, o.W)
}
`,
		"1 8 2 9 3\n",
	);
});

test("a __clone method value and an interface method dispatch", async () => {
	await assertAllTargetsOutput(
		`package main


type I interface{ __clone() int }

type T struct{ N int }

func (t T) __clone() int { return t.N + 1 }

type P struct{ N int }

func (p *P) __clone() int { return p.N + 100 }

func main() {
	a := T{4}
	f := a.__clone
	a.N = 10
	var i I = a
	var j I = &P{1}
	println(f(), i.__clone(), j.__clone())
}
`,
		"5 11 101\n",
	);
});

test("an anonymous struct with a __t field", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func main() {
	a := struct{ __t int }{3}
	b := a
	b.__t = 4
	c := struct{ __t, N int }{__t: 1, N: 2}
	var z struct {
		__t int
		A   [2]int
	}
	z2 := z
	z2.__t = 5
	z2.A[1] = 1
	var arr [2]struct{ __t int }
	arr[1] = struct{ __t int }{7}
	p := &arr[0]
	*p = arr[1]
	fmt.Printf("%v %v %+v %v\\n", a.__t, b.__t, c, a == b)
	fmt.Println(z.__t, z2.__t, z2.A, arr)
}
`,
		"3 4 {__t:1 N:2} false\n0 5 [0 1] [{7} {7}]\n",
	);
});

test("a __clone method satisfies an inline interface assertion", async () => {
	await assertAllTargetsOutput(
		`package main


type T struct{ N int }

func (t T) __clone() int { return t.N }

type N int

func (n N) __ref() int { return int(n) }

func main() {
	var v any = T{1}
	_, ok1 := v.(interface{ __clone() int })
	_, ok2 := v.(interface{ __nope() int })
	var w any = N(2)
	x, ok3 := w.(interface{ __ref() int })
	println(ok1, ok2, ok3, x.__ref())
}
`,
		"true false true 2\n",
	);
});

test("a pointer to a named non-struct type with __ methods boxes into an interface", async () => {
	await assertProgramOutput(
		`package main


type I interface{ __ref() int }

type N int

func (n N) __ref() int { return int(n) }

type PN int

func (n *PN) __ref() int {
	*n += 1
	return int(*n)
}

func main() {
	n := N(4)
	var i I = &n
	println(i.__ref())
	p := PN(7)
	var j I = &p
	println(j.__ref(), p)
}
`,
		"4\n8 8\n",
	);
});

test("a __ pointer field of a boxed struct keeps its pointer methods", async () => {
	await assertProgramOutput(
		`package main


type S struct{ N int }

func (s *S) M() int {
	s.N++
	return s.N
}

type M interface{ M() int }

type T struct{ __t *S }
type Inner struct{ __in *S }
type Outer struct{ Mid Inner }

func main() {
	s := &S{1}
	var v any = T{s}
	t := v.(T)
	var m M = t.__t
	println(m.M(), s.N)
	_, ok := any(t.__t).(M)
	println(ok)
	o := Outer{Inner{&S{10}}}
	var w any = o
	oo := w.(Outer)
	var m2 M = oo.Mid.__in
	println(m2.M())
	_, ok2 := any(oo.Mid.__in).(M)
	println(ok2)
}
`,
		"2 2\ntrue\n11\ntrue\n",
	);
});

test("a both-package struct with a __t field crosses to a wasm package", async () => {
	const { mod } = await compileHybridProject(
		{
			"lib/lib.go": `//gofront:target both
package lib

type Rec struct {
	__t   int
	__ref int
	N     int
}

func New(t, ref, n int) Rec { return Rec{t, ref, n} }

func Add(r Rec, t, ref int) Rec {
	r.__t += t
	r.__ref += ref
	return r
}

func (r Rec) T() int { return r.__t }

func (r Rec) Ref() int { return r.__ref }
`,
			"calc/calc.go": `//gofront:target wasm
package calc

import "../lib"

func Bump(r lib.Rec) lib.Rec {
	r = lib.Add(r, 10, 20)
	r.N += 1
	return r
}
`,
			"main.go": `package main

import (
	"./calc"
	"./lib"
)

func Main() string {
	r := calc.Bump(lib.New(1, 2, 3))
	return string(rune('a'+r.T())) + string(rune('a'+r.Ref())) + string(rune('a'+r.N))
}
`,
		},
		{ exports: ["Main"] },
	);
	assertEqual(mod.Main(), "lwe");
});

// A struct field or method named `value` read through a pointer is that
// field or method, not the pointer box (a struct without a `value` member
// keeps the box read; see "new(T) pointer — field access via .value").

test("a struct field named value read through a pointer is the field", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

func show(s string) { fmt.Println(s) }

type attr struct{ name, value string }

func (a *attr) M() { show(a.value) }

func main() {
	a := &attr{name: "n", value: "v"}
	a.M()
	fmt.Println(a.value)
}
`,
		"v\nv\n",
	);
});

test("a method named value called through a pointer is the method", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type attr struct{ name string }

func (a *attr) value() string { return a.name }

func main() {
	a := &attr{name: "v"}
	fmt.Println(a.value())
}
`,
		"v\n",
	);
});

test("a value field of a defined pointer type reads through the pointer", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type S struct{ value string }
type PS *S

func main() {
	s := &S{value: "v"}
	var ps PS = s
	fmt.Println(ps.value)
}
`,
		"v\n",
	);
});

test("methods and fields named constructor compile and run on all targets", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type E struct{ N int }
func (e E) constructor() string { return "c" }

type Other struct{}

type M int
func (m M) constructor() string { return "m" }

type C struct{ constructor int }

func main() {
	e := E{5}
	var i interface{ constructor() string } = e
	_, ok := any(Other{}).(interface{ constructor() string })
	m := M(1)
	c := C{constructor: 4}
	fmt.Println(e.constructor(), i.constructor(), ok, m.constructor(), c, c.constructor)
}
`,
		"c c false m {4} 4\n",
	);
});

section("Typed nil pointers and __ methods");

test("typed nil pointer panics calling a value __ method", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type V struct{ N int }

func (v V) __ref() int { return v.N }

type I interface{ __ref() int }

func main() {
	defer func() { fmt.Println(recover()) }()
	var vp *V = nil
	var i I = vp
	fmt.Println(i.__ref())
}
`,
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

test("typed nil pointer passes nil to a pointer __ method", async () => {
	await assertAllTargetsOutput(
		`package main


type V struct{ N int }

func (v *V) __isNil() bool { return v == nil }

type I interface{ __isNil() bool }

func main() {
	var vp *V = nil
	var i I = vp
	println(i.__isNil())
}
`,
		"true\n",
	);
});

test("typed nil pointer panics for a __ value method that reads no field", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type I interface{ __ref() int }

type V struct{ N int }

func (v V) __ref() int { return 42 }

func main() {
	defer func() { fmt.Println(recover()) }()
	var p *V
	var i I = p
	fmt.Println(i.__ref())
}
`,
		"runtime error: invalid memory address or nil pointer dereference\n",
	);
});

for (const name of ["yield", "undefined"]) {
	test(`pointer methods of struct ${name} work as expression, value and nil call`, async () => {
		await assertJsTargetsOutput(
			`package main

import "fmt"

type ${name} struct{ X int }

func (y *${name}) M() int { return y.X + 1 }
func (y *${name}) IsNil() bool { return y == nil }

type Outer struct{ *${name} }

func main() {
	fn := (*${name}).M
	fmt.Println(fn(&${name}{5}))
	y := &${name}{5}
	g := y.M
	fmt.Println(g())
	var n *${name}
	fmt.Println(n.IsNil())
	var o Outer
	fmt.Println(o.IsNil())
}
`,
			"6\n6\ntrue\ntrue\n",
		);
	});
}

// ── Unnamed function params & embedded anon-struct zero values ──
test("function literal with multiple unnamed parameters compiles and runs", async () => {
	await assertAllTargetsOutput(
		`package main


func f(_, _ int) int { return 42 }

func main() {
	g := func(int, string) {}
	h := func(_, _ int, _ ...string) int { return 7 }
	println(g != nil, f(1, 2), h(1, 2, "a"))
}
`,
		"true 42 7\n",
	);
});

test("zero value of anonymous struct initializes embedded fields", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type L struct{ N int }

func main() {
	var v struct {
		L
		X []int
	}
	v.N = 1
	var x any = 0
	z, ok := x.(struct{ L })
	z.N = 2
	fmt.Println(v, z, ok)
}
`,
		"{{1} []} {{2}} false\n",
	);
});

section("A field shadows a promoted method of the same name");

test("a func field shadowing a promoted method is called on every target", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Inner struct{ N int }

func (i *Inner) Get() int { return i.N }

type MidF struct {
	Get func() string
	*Inner
}

type OuterF struct{ MidF }

type Num int

func (n Num) Get() int { return int(n) }

type NumF struct {
	Get func() string
	Num
}

type WrapF struct{ NumF }

type Str struct{}

func (Str) String() string { return "method" }

type IfF struct {
	String func() string
	fmt.Stringer
}

func main() {
	mf := MidF{func() string { return "mf" }, &Inner{1}}
	fmt.Println(mf.Get(), mf.Inner.Get())
	of := OuterF{MidF{func() string { return "of" }, &Inner{2}}}
	fmt.Println(of.Get(), of.Inner.Get())
	p := &of
	fmt.Println(p.Get(), p.MidF.Get())
	nf := NumF{func() string { return "nf" }, 3}
	w := WrapF{nf}
	fmt.Println(nf.Get(), w.Get(), w.Num.Get())
	ifc := IfF{func() string { return "if" }, Str{}}
	fmt.Println(ifc.String(), ifc.Stringer.String())
}
`,
		"mf 1\nof 2\nof of\nnf nf 3\nif method\n",
	);
});

test("a non-func field shadowing a promoted method reads and writes as before", async () => {
	await assertAllTargetsOutput(
		`package main


type Inner struct{ X int }

func (i Inner) Name() string { return "method" }

type MidI struct {
	Name string
	Inner
}

type OuterI struct{ MidI }

func main() {
	mi := MidI{Name: "a"}
	println(mi.Name, mi.Inner.Name())
	mi.Name = "b"
	pm := &mi
	pm.Name = "c"
	println(mi.Name, pm.Name)
	oi := OuterI{mi}
	oi.Name = "d"
	po := &oi
	po.Name += "e"
	println(oi.Name, po.Name, mi.Name)
}
`,
		"a method\nc c\nde de c\n",
	);
});

test("fmt does not format through a method a field hides", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Named struct{}

func (Named) String() string { return "named" }

type StrF struct {
	String string
	Named
}

func main() {
	sf := StrF{String: "x"}
	_, ok := any(sf).(fmt.Stringer)
	fmt.Println(ok, sf, &sf)
	fmt.Printf("%v %s\\n", sf, sf.Named)
}
`,
		"false {x named} &{x named}\n{x named} named\n",
	);
});

// JS checks a method by name at run time, so a func field passes there.
test("a type assertion does not find a method a field hides (wasm)", async () => {
	await assertOutput(
		`package main


type Inner struct{ N int }

func (i *Inner) Get() int { return i.N }

type MidF struct {
	Get func() string
	*Inner
}

type OuterF struct{ MidF }

func main() {
	mf := MidF{func() string { return "mf" }, &Inner{1}}
	_, ok := any(&mf).(interface{ Get() int })
	_, okOuter := any(&OuterF{mf}).(interface{ Get() int })
	switch any(&mf).(type) {
	case interface{ Get() int }:
		println("method")
	default:
		println("field")
	}
	println(ok, okOuter)
}
`,
		"field\nfalse false\n",
		{ targets: ["wasm"] },
	);
});

test("a type is not given a method every one of whose promotions a field hides", async () => {
	await assertAllTargetsOutput(
		`package main


type Inner struct{ N int }

func (i *Inner) Get() int { return i.N }

type MidS struct {
	Get string
	*Inner
}

type OuterS struct{ MidS }

type Num int

func (n Num) Get() int { return int(n) }

type NumS struct {
	Get string
	Num
}

type Getter interface{ Get() int }

type IfS struct {
	Get string
	Getter
}

type Extra struct{ N int }

func (e *Extra) Get() int  { return e.N }
func (e *Extra) Name() int { return 1 }

type PartS struct {
	Get string
	*Extra
}

type G = interface{ Get() int }

func main() {
	var p *MidS
	_, ok1 := any(p).(G)
	_, ok2 := any(&OuterS{}).(G)
	_, ok3 := any(NumS{}).(G)
	_, ok4 := any(&NumS{}).(G)
	_, ok5 := any(IfS{}).(G)
	_, ok6 := any(&PartS{}).(G)
	_, ok7 := any(&PartS{}).(interface{ Name() int })
	println(ok1, ok2, ok3, ok4, ok5, ok6, ok7)
	// A nil pointer has no fields to look at: only the method set decides.
	var po *OuterS
	var pn *NumS
	var pi *IfS
	var pp *PartS
	_, nil1 := any(po).(G)
	_, nil2 := any(pn).(G)
	_, nil3 := any(pi).(G)
	_, nil4 := any(pp).(G)
	_, nil5 := any(pp).(interface{ Name() int })
	println(nil1, nil2, nil3, nil4, nil5)
}
`,
		"false false false false false false true\nfalse false false false true\n",
	);
});

test("fmt formats through only the methods the method set promotes", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type In struct{}

func (In) String() string { return "in" }

type HasF struct{ String string }

type Deep struct{ In }

type Hid struct {
	HasF
	Deep
}

type A struct{}

func (A) String() string { return "A" }

type B struct{}

func (B) String() string { return "B" }

type Amb struct {
	A
	B
}

func main() {
	fmt.Println(Hid{HasF{"f"}, Deep{}}, &Hid{}, Amb{})
	var s fmt.Stringer
	_, ok := any(Hid{}).(fmt.Stringer)
	fmt.Println(s == nil, ok)
}
`,
		"{{f} in} &{{} in} {A B}\ntrue false\n",
	);
});

section("Declared method versus promoted field");

test("a method declared on the struct hides a promoted field of the same name (value and pointer receiver)", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type HasP struct{ Put string }
type OuterP struct{ HasP }

func (o *OuterP) Put() int { return 7 }

type Getter interface{ Get() int }

func main() {
	o := Outer{HasF{"x"}}
	println(o.Get(), o.HasF.Get)
	f := o.Get
	println(f())
	var g Getter = o
	println(g.Get())
	p := &OuterP{HasP{"y"}}
	println(p.Put(), p.HasP.Put)
}
`,
		"42 x\n42\n42\n7 y\n",
	);
});

test("a declared method hides a promoted field through pointer embeds, deep embeds and generics", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type OuterPtr struct{ *HasF }

func (OuterPtr) Get() int { return 1 }

type Deep struct{ Get string }
type Mid struct{ Deep }

func (Mid) Get() int { return 2 }

type Top struct{ Mid }

type Gen[T any] struct {
	HasF
	v T
}

func (g Gen[T]) Get() T {
	var z T
	return z
}

func main() {
	a := OuterPtr{&HasF{"p"}}
	println(a.Get(), a.HasF.Get)
	t := Top{Mid{Deep{"d"}}}
	println(t.Get(), t.Mid.Deep.Get)
	gg := Gen[int]{HasF{"g"}, 5}
	println(gg.Get(), gg.HasF.Get, gg.v)
	var c Gen[int]
	println(c.v, c.Get(), Gen[int]{v: 5}.v)
}
`,
		"1 p\n2 d\n0 g 5\n0 0 5\n",
	);
});

test("a declared method hides a promoted field in ==, copies and String()", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type HasS struct{ String string }
type OuterS struct{ HasS }

func (OuterS) String() string { return "S!" }

func main() {
	a := Outer{HasF{"x"}}
	b := Outer{HasF{"x"}}
	c := a
	c.HasF.Get = "y"
	fmt.Println(a == b, a == c, a.Get(), c.Get(), c.HasF.Get)
	fmt.Println(OuterS{HasS{"f"}})
}
`,
		"true false 42 42 y\nS!\n",
	);
});

test("a declared method hides a promoted field in struct assignment and copy", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type S struct {
	Outer
	N int
}

func main() {
	p := &Outer{HasF{"p"}}
	*p = Outer{HasF{"q"}}
	println(*p == Outer{HasF{"q"}}, p.Get())
	s := S{Outer{HasF{"s"}}, 1}
	s2 := S{}
	s2 = s
	println(s2 == s, s2.Get())
	pp := &s2
	*pp = S{Outer{HasF{"t"}}, 2}
	println(*pp == S{Outer{HasF{"t"}}, 2})
	xs := []Outer{{HasF{"m"}}}
	ys := make([]Outer, 1)
	copy(ys, xs)
	println(ys[0] == xs[0], ys[0].Get())
}
`,
		"true 42\ntrue 42\ntrue\ntrue 42\n",
	);
});

test("converting to a struct whose method hides a promoted field keeps the method", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type Other struct{ HasF }

func main() {
	o := Other{HasF{"o"}}
	q := Outer(o)
	println(q.Get(), q.HasF.Get, q == Outer{HasF{"o"}})
	back := Other(q)
	println(back.Get, back == o)
}
`,
		"42 o true\no true\n",
	);
});

test("converting between a struct whose method hides a promoted field and an anonymous struct", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type A = struct{ HasF }

func main() {
	q := Outer{HasF{"o"}}
	b2 := A{HasF{"o"}}
	back := struct{ HasF }(q)
	println(back == b2, back.Get, back.HasF.Get)
	o := Outer(struct{ HasF }{HasF{"o"}})
	println(o == q, o.Get(), o.HasF.Get)
	println(A(A(q)) == b2, A(b2) == b2, Outer(A(q)) == q)
}
`,
		"true o o\ntrue 42 o\ntrue true true\n",
	);
});

test("an anonymous struct converted from a struct whose method hides a promoted field works as a key and element", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type A = struct{ HasF }

func main() {
	q := Outer{HasF{"o"}}
	b2 := A{HasF{"o"}}
	m := map[A]int{b2: 1}
	println(m[A(q)], len(m))
	m[A(q)] = 2
	println(m[b2], len(m))
	arr := [2]A{A(q), b2}
	println(arr == [2]A{b2, b2}, arr[0] == arr[1])
	s := []A{A(q)}
	println(s[0] == b2)
	var x, y any = A(q), b2
	println(x == y)
}
`,
		"1 1\n2 1\ntrue true\ntrue\ntrue\n",
	);
});

test("defined pointer type keeps selecting the embedded field (control)", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type Outer struct{ HasF }

func (Outer) Get() int { return 42 }

type P *Outer

func main() {
	var p P = &Outer{HasF{"x"}}
	println(p.HasF.Get)
}
`,
		"x\n",
	);
});

section("Promoted fields live in the embedded value");

test("keyed and positional literals of a struct with an embedded struct are equal", async () => {
	await assertAllTargetsOutput(
		`package main


type HasF struct{ Get string }
type P struct {
	V int
	HasF
}

type Base struct{ X, Y int }
type Pair struct {
	Base
	B string
}

func main() {
	println(P{V: 3, HasF: HasF{"g"}} == P{3, HasF{"g"}})
	println(Pair{Base: Base{X: 7, Y: 8}, B: "hi!"} == Pair{Base{7, 8}, "hi!"})
	n := 0
	mk := func() Base { n++; return Base{n, 8} }
	k := Pair{Base: mk(), B: "x"}
	println(n, k.X, k.Y)
}
`,
		"true\ntrue\n1 1 8\n",
	);
});

test("a write through a promoted field keeps ==, map keys and interfaces consistent", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Base struct{ X, Y int }
type Pair struct {
	Base
	B string
}
type Mid struct {
	Base
	M int
}
type Deep struct {
	A int
	Mid
	B string
}

func main() {
	a := Pair{Base: Base{X: 7, Y: 8}, B: "hi!"}
	a.X = 99
	b := Pair{Base{99, 8}, "hi!"}
	fmt.Println(a == b, a.X, b.X)
	m := map[Pair]int{b: 1}
	fmt.Println(m[a], len(m))
	m[a] = 2
	fmt.Println(m[b], len(m))
	pa := &a
	pa.Y = 5
	fmt.Println(a == Pair{Base{99, 5}, "hi!"})
	var x, y any = a, Pair{Base{99, 5}, "hi!"}
	fmt.Println(x == y)
	d := Deep{A: 1, Mid: Mid{Base: Base{X: 2}, M: 3}, B: "d"}
	d.Y = 4
	e := Deep{1, Mid{Base{2, 4}, 3}, "d"}
	fmt.Println(d == e, d.X, d.Y)
	c := d
	c.X = 9
	fmt.Println(c == d, d.X, c.X)
	pp := &a
	*pp = Pair{Base: Base{X: 3}, B: "c"}
	a.Y = 4
	fmt.Println(a == Pair{Base{3, 4}, "c"})
	fmt.Printf("%v %+v\\n", a, d)
}
`,
		"true 99 99\n1 1\n2 1\ntrue\ntrue\ntrue 2 4\nfalse 2 9\ntrue\n{{3 4} c} {A:1 Mid:{Base:{X:2 Y:4} M:3} B:d}\n",
	);
});

test("a struct embedding a nil pointer copies and compares through its embedded field", async () => {
	await assertAllTargetsOutput(
		`package main


type Base struct{ X, Y int }
type Q struct {
	*Base
	N int
}

func main() {
	var q Q
	r := q
	println(r == q, r.Base == nil)
	pq := &q
	*pq = Q{N: 1}
	println(q.N, q.Base == nil)
	bb := &Base{1, 2}
	*pq = Q{Base: bb, N: 2}
	q.X = 5
	println(bb.X, q == Q{bb, 2})
}
`,
		"true true\n1 true\n5 true\n",
	);
});

test("an anonymous struct with an embedded struct compares by its fields", async () => {
	await assertAllTargetsOutput(
		`package main

import "fmt"

type Base struct{ X, Y int }
type Pair struct {
	Base
	B string
}
type Anon = struct {
	Base
	B string
}

func main() {
	a := Pair{Base{3, 4}, "c"}
	an := Anon(a)
	an2 := Anon{Base: Base{3, 4}, B: "c"}
	fmt.Println(an == an2, Pair(an2) == a)
	an.X = 6
	an2.X = 6
	var zero Anon
	zero.Base = Base{6, 4}
	zero.B = "c"
	fmt.Println(an == an2, zero == an, Anon(Pair(an)) == an)
	am := map[Anon]int{an: 1}
	fmt.Println(am[zero], am[Anon(Pair{Base{6, 4}, "c"})])
	fmt.Printf("%v\\n", an)
}
`,
		"true true\ntrue true true\n1 1\n{{6 4} c}\n",
	);
});

// ── Entry point ───────────────────────────────────────────────
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	process.exit((await summarize()) > 0 ? 1 : 0);
}
