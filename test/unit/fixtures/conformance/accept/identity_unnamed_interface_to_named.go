package main


type Fooer interface{ Foo() int }

type T struct{}

func (T) Foo() int { return 7 }

func main() {
	var a interface{ Foo() int } = T{}
	var b Fooer = a
	println(b.Foo())
}

// Output:
// 7
