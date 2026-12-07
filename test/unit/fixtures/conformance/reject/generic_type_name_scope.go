package main

type Box[T any] struct{ V T }

const K = 1

func f(Box int) {
	var x Box[int] // ERROR "Box (parameter) is not a type"
	_ = x
}

func main() {
	var k K[int] // ERROR "K (constant) is not a type"
	_ = k
	Box := 1
	var x Box[int] // ERROR "Box (local variable) is not a type"
	_ = Box[int]{} // ERROR "Box (local variable) is not a type"
	_, _ = x, Box
	f(1)
}
