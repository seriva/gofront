package main

func main() {
	s := []int{1, 2, 3}
	_ = s[-1] // ERROR "must not be negative"
	_ = s[-1:] // ERROR "must not be negative"
}
