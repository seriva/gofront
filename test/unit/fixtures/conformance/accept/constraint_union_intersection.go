package main


func F[T interface {
	~int | ~string
	~int
}](a, b T) T {
	return a + b
}

func main() {
	println(F(1, 2))
}

// Output:
// 3
