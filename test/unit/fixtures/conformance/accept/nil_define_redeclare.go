package main


func main() {
	var p *int
	p, x := nil, 1
	println(p == nil, x)
}

// Output:
// true 1
