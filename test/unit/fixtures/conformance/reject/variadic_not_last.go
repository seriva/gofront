package main

func f(a ...int, b int) {} // ERROR "can only use ... with final parameter"

func main() {
	g := func(a ...int, b int) {} // ERROR "can only use ... with final parameter"
	var h func(a ...int, b int) // ERROR "can only use ... with final parameter"
	_, _ = g, h
}