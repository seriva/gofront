package main

func main() {
	_ = make([]int, -1) // ERROR "must not be negative"
}
