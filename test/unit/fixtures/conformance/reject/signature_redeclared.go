package main

type T int

type Box[V any] struct{ v V }

func f(x int) (x int) { return 1 } // ERROR "x redeclared in this block"

func g(a int, a int) {} // ERROR "a redeclared in this block"

func h[P any](P int) {} // ERROR "P redeclared in this block"

func (r T) m(r int) {} // ERROR "r redeclared in this block"

func (T) n(y int) (y int) { return } // ERROR "y redeclared in this block"

func (b Box[V]) o(V int) {} // ERROR "V redeclared in this block"

func main() {
	_ = f(1)
	g(1, 2)
	h[int](1)
	_ = func(z int) (z int) { return 1 } // ERROR "z redeclared in this block"
}
