package main

func main() {
	_ = make([]int, 3, 1) // ERROR "length and capacity swapped"
}
