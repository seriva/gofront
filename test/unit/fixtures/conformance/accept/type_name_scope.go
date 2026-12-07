package main

import "fmt"

type T int

func f(T T, x T) T { return T + x }

func g(a int) (r T) { r = T(a); return }

func main() {
	fmt.Println(f(1, 2), g(4))
	T := func(x int) int { return x }
	fmt.Println(T(2))
}

// Output:
// 3 4
// 2
