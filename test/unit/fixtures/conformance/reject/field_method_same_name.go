package main

type A struct{ X int }

func (a A) X() int { return 0 } // ERROR "field and method with the same name X"

type B struct{ X int }

func (b *B) X() int { return 0 } // ERROR "field and method with the same name X"

type L[T any] struct{ X int }

func (l L[T]) X() int { return 0 } // ERROR "field and method with the same name X"

func main() {}