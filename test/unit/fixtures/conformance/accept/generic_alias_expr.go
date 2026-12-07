package main

import "fmt"

type B[T any] struct{ V T }

func (b B[T]) Get() T     { return b.V }
func (b *B[T]) Set(v T) { b.V = v }

type Alias[T any] = B[T]

func G[T any](v T) T { return v }

func main() {
	b := B[int]{5}
	fmt.Println(Alias[int](b))
	fmt.Println(Alias[int].Get(B[int]{6}))
	f := Alias[int].Get
	fmt.Println(f(B[int]{1}))
	p := &B[int]{}
	(*Alias[int]).Set(p, 4)
	fmt.Println(p.V, G[Alias[int]](b))
	var x any = Alias[int]{5}
	_, ok := x.(Alias[int])
	fmt.Println(ok)
}

// Output:
// {5}
// 6
// 1
// 4 {5}
// true
