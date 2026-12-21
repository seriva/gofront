package main

func main() {
	_ = make(map[int]int, -1) // ERROR "must not be negative"
}
