package main

func main() {
	x := 1
	switch x {
	case 1:
		fallthrough // ERROR "fallthrough statement out of place"
		fallthrough
	case 2:
	}
	switch x {
	case 1:
		if x > 0 {
			fallthrough // ERROR "fallthrough statement out of place"
		}
	case 2:
	}
	switch x {
	case 1:
		for x > 0 {
			fallthrough // ERROR "fallthrough statement out of place"
		}
	case 2:
	}
	switch x {
	case 1:
		fallthrough // ERROR "fallthrough statement out of place"
		{}
	case 2:
	}
}