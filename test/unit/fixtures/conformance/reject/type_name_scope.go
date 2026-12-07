package main

type T struct{ A int }

func f(T int) {
	var x T // ERROR "T (parameter) is not a type"
	_ = x
}

func g() (T int) {
	var x T // ERROR "T (result variable) is not a type"
	_ = x
	return
}

func main() {
	int32 := 1
	var x int32 = 2 // ERROR "int32 (local variable) is not a type"
	_, _ = x, int32
	f(1)
	g()
}

const K = 1

type S struct {
	a K // ERROR "K (constant) is not a type"
}
