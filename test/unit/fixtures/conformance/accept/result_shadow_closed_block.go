package main

func f() (err error) {
	{
		err := 1
		_ = err
	}
	return
}

func main() {
	f()
	println("ok")
}

// Output:
// ok