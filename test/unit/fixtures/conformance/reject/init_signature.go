package main

func init() int { return 0 } // ERROR "func init must have no arguments and no return values"

func init(x int) {} // ERROR "func init must have no arguments and no return values"

func main() {}