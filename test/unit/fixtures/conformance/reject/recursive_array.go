package main

type A [2]A // ERROR "invalid recursive type: A refers to itself"

type B [1]struct{ a B } // ERROR "invalid recursive type: B refers to itself"

func main() {}