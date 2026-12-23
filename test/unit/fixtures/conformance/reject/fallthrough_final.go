package main

func main() {
	x := 1
	switch x {
	case 1:
	case 2:
		fallthrough // ERROR "cannot fallthrough final case in switch"
	}
	switch x {
	case 1:
	case 2:
	default:
		fallthrough // ERROR "cannot fallthrough final case in switch"
	}
	switch x {
	case 1:
		fallthrough // ERROR "cannot fallthrough final case in switch"
		_ = 0
	}
}