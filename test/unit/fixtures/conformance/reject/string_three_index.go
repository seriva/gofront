package main

func main() {
	s := "abc"
	_ = s[1:2:3] // ERROR "3-index slice of string"
}
