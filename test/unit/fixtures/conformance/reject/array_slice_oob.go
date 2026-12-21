package main

func main() {
	a := [3]int{1, 2, 3}
	_ = a[1:5] // ERROR "out of bounds"
}
