package main

func f() (err error) {
	if err := 1; err > 0 {
		return // ERROR "result parameter err not in scope at return"
	}
	return nil
}

func g() (n int, err error) {
	{
		n := 1
		_ = n
		return // ERROR "result parameter n not in scope at return"
	}
	return 0, nil
}

func h() (r int) {
	{
		type r int
		var x r
		_ = x
		return // ERROR "result parameter r not in scope at return"
	}
	return 0
}

func main() {
	f()
	g()
	h()
}