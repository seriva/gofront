package main

type List[T any] struct{ v T }

var x List // ERROR "cannot use generic type List[T any] without instantiation"

func f(l List) {} // ERROR "cannot use generic type List[T any] without instantiation"

type Holder struct{ l List } // ERROR "cannot use generic type List[T any] without instantiation"

func (l List) M() {} // ERROR "cannot use generic type List[T any] without instantiation"

func main() {
	_ = List(nil) // ERROR "cannot use generic type List"
}