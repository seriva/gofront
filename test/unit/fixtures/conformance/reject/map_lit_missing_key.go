package main

func main() {
	_ = map[string]int{1} // ERROR "missing key in map literal"
	_ = map[string][]int{"a": {1}, {2}} // ERROR "missing key in map literal"
}
