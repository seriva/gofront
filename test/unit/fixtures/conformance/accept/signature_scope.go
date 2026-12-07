package main

import "fmt"

type T int

type Box[V any] struct{ v V }

func (b Box[V]) get() (v V) { v = b.v; return }

func pair(a, b int) (c, d int) { return a, b }

func blanks(_ int, _ int) (_ int, _ int) { return 1, 2 }

func main() {
	g := func(T int) (r T) {
		r = 1
		_ = T
		return
	}
	fmt.Println(g(5))
	fmt.Println(pair(3, 4))
	fmt.Println(blanks(0, 0))
	fmt.Println(Box[string]{v: "x"}.get())
	x := 1
	{
		var x = 2
		const y = 3
		type z int
		fmt.Println(x, y, z(4))
	}
	{
		Box := 5
		fmt.Println(Box)
	}
	var b Box[int]
	fmt.Println(x, b.v)
}

// Output:
// 1
// 3 4
// 1 2
// x
// 2 3 4
// 5
// 1 0
