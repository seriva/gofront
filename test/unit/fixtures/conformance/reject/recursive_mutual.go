package main

type A struct{ b B } // ERROR "invalid recursive type A"
type B struct{ a A }

func main() {}