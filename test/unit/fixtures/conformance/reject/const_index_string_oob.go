package main

const cs = "abc"

func main() {
	_ = "abc"[5] // ERROR "out of bounds"
	_ = cs[3] // ERROR "out of bounds"
	_ = "abc"[1:5] // ERROR "out of bounds"
}
