// compile-only
package main

type T struct {
	p *T
	s []T
	m map[string]T
	f func() T
}

type I interface{ M() I }

type L[T any] struct{ next *L[T] }

func main() {}