package main

type L[T any] struct{ next L[T] } // ERROR "invalid recursive type: L refers to itself"

func main() {}