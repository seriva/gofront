package main

func main() {
	s := []int{1, 2, 3}
	_ = s[1<<70] // ERROR "overflows int"
}
