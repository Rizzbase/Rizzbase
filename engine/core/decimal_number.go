package core

import (
	"encoding/json"
	"strconv"
	"strings"
)

// decimalNumber is an exact JSON number held as sign, digit string and
// adjusted exponent, where the value equals
// sign * 0.digits * 10^adjustedExponent. Comparison never materialises
// the value, so a stored number such as 1e999999999, or one with a very
// long digit string, costs work linear in its text instead of forcing
// an enormous big number allocation during a query.
type decimalNumber struct {
	sign             int
	digits           string
	adjustedExponent string
}

func parseDecimalNumber(number json.Number) (decimalNumber, bool) {
	text := string(number)
	position := 0
	sign := 1
	if position < len(text) && text[position] == '-' {
		sign = -1
		position++
	}
	intStart := position
	for position < len(text) && text[position] >= '0' && text[position] <= '9' {
		position++
	}
	intPart := text[intStart:position]
	if intPart == "" || (len(intPart) > 1 && intPart[0] == '0') {
		return decimalNumber{}, false
	}
	fracPart := ""
	if position < len(text) && text[position] == '.' {
		position++
		fracStart := position
		for position < len(text) && text[position] >= '0' && text[position] <= '9' {
			position++
		}
		fracPart = text[fracStart:position]
		if fracPart == "" {
			return decimalNumber{}, false
		}
	}
	exponent := "0"
	if position < len(text) && (text[position] == 'e' || text[position] == 'E') {
		position++
		expStart := position
		if position < len(text) && (text[position] == '+' || text[position] == '-') {
			position++
		}
		digitsStart := position
		for position < len(text) && text[position] >= '0' && text[position] <= '9' {
			position++
		}
		if digitsStart == position {
			return decimalNumber{}, false
		}
		exponent = text[expStart:position]
	}
	if position != len(text) {
		return decimalNumber{}, false
	}

	digits := strings.TrimLeft(intPart+fracPart, "0")
	if digits == "" {
		return decimalNumber{sign: 0, digits: "", adjustedExponent: "0"}, true
	}
	// value = digits * 10^(exponent - len(fracPart)) as an integer
	// digit string, and that integer equals 0.digits * 10^len(digits),
	// so the adjusted exponent is exponent - len(fracPart) + len(digits)
	// with leading zeros already stripped.
	adjusted := addSmallToSignedDecimal(
		exponent, len(digits)-len(fracPart))
	// Trailing zeros carry no value in 0.digits form.
	digits = strings.TrimRight(digits, "0")
	return decimalNumber{
		sign:             sign,
		digits:           digits,
		adjustedExponent: adjusted,
	}, true
}

func compareDecimalNumbers(left, right decimalNumber) int {
	if left.sign != right.sign {
		if left.sign < right.sign {
			return -1
		}
		return 1
	}
	if left.sign == 0 {
		return 0
	}
	order := compareSignedDecimalStrings(
		left.adjustedExponent, right.adjustedExponent)
	if order == 0 {
		order = compareDigitStrings(left.digits, right.digits)
	}
	if left.sign < 0 {
		return -order
	}
	return order
}

// compareJSONNumbers compares exactly for every JSON number, with no
// exponent or length guard and no big number materialisation.
func compareJSONNumbers(a, b json.Number) (int, bool) {
	// Plain integers keep their fast path. The grammar check keeps
	// non JSON forms ParseInt would accept, such as 01 or +1, on the
	// exact path that rejects them.
	if isJSONInteger(string(a)) && isJSONInteger(string(b)) {
		left, leftErr := strconv.ParseInt(string(a), 10, 64)
		right, rightErr := strconv.ParseInt(string(b), 10, 64)
		if leftErr == nil && rightErr == nil {
			switch {
			case left < right:
				return -1, true
			case left > right:
				return 1, true
			default:
				return 0, true
			}
		}
	}
	left, ok := parseDecimalNumber(a)
	if !ok {
		return 0, false
	}
	right, ok := parseDecimalNumber(b)
	if !ok {
		return 0, false
	}
	return compareDecimalNumbers(left, right), true
}

func isJSONInteger(text string) bool {
	if text == "" {
		return false
	}
	digits := text
	if digits[0] == '-' {
		digits = digits[1:]
	}
	if digits == "" || (len(digits) > 1 && digits[0] == '0') {
		return false
	}
	for i := 0; i < len(digits); i++ {
		if digits[i] < '0' || digits[i] > '9' {
			return false
		}
	}
	return true
}

func compareDigitStrings(left, right string) int {
	length := max(len(left), len(right))
	for i := 0; i < length; i++ {
		var l, r byte = '0', '0'
		if i < len(left) {
			l = left[i]
		}
		if i < len(right) {
			r = right[i]
		}
		if l != r {
			if l < r {
				return -1
			}
			return 1
		}
	}
	return 0
}

// compareSignedDecimalStrings compares two signed decimal integer
// strings of any length, such as a JSON exponent with a million
// digits, in linear time.
func compareSignedDecimalStrings(left, right string) int {
	leftSign, leftMag := splitSignedDecimal(left)
	rightSign, rightMag := splitSignedDecimal(right)
	if leftSign != rightSign {
		if leftSign < rightSign {
			return -1
		}
		return 1
	}
	if leftSign == 0 {
		return 0
	}
	order := 0
	switch {
	case len(leftMag) < len(rightMag):
		order = -1
	case len(leftMag) > len(rightMag):
		order = 1
	default:
		order = strings.Compare(leftMag, rightMag)
	}
	if leftSign < 0 {
		return -order
	}
	return order
}

func splitSignedDecimal(text string) (int, string) {
	sign := 1
	if strings.HasPrefix(text, "-") {
		sign = -1
		text = text[1:]
	} else if strings.HasPrefix(text, "+") {
		text = text[1:]
	}
	text = strings.TrimLeft(text, "0")
	if text == "" {
		return 0, "0"
	}
	return sign, text
}

// addSmallToSignedDecimal adds a machine sized integer to a signed
// decimal string of any length, digit by digit.
func addSmallToSignedDecimal(text string, delta int) string {
	sign, magnitude := splitSignedDecimal(text)
	if sign == 0 {
		return strconv.Itoa(delta)
	}
	if delta == 0 {
		if sign < 0 {
			return "-" + magnitude
		}
		return magnitude
	}
	// Work on the magnitude: adding a same sign delta grows it,
	// an opposite sign delta shrinks it and may flip the sign.
	if (delta > 0) == (sign > 0) {
		magnitude = addSmallToMagnitude(magnitude, absInt(delta))
	} else {
		var flipped bool
		magnitude, flipped = subtractSmallFromMagnitude(magnitude, absInt(delta))
		if magnitude == "0" {
			return "0"
		}
		if flipped {
			sign = -sign
		}
	}
	if sign < 0 {
		return "-" + magnitude
	}
	return magnitude
}

func absInt(value int) int {
	if value < 0 {
		return -value
	}
	return value
}

func addSmallToMagnitude(magnitude string, delta int) string {
	digits := []byte(magnitude)
	carry := delta
	for i := len(digits) - 1; i >= 0 && carry > 0; i-- {
		sum := int(digits[i]-'0') + carry%10
		carry = carry/10 + sum/10
		digits[i] = byte('0' + sum%10)
	}
	if carry > 0 {
		return strconv.Itoa(carry) + string(digits)
	}
	return string(digits)
}

// subtractSmallFromMagnitude returns magnitude minus delta. When delta
// is larger, it returns delta minus magnitude with flipped set.
func subtractSmallFromMagnitude(magnitude string, delta int) (string, bool) {
	deltaText := strconv.Itoa(delta)
	if len(magnitude) < len(deltaText) ||
		(len(magnitude) == len(deltaText) && magnitude < deltaText) {
		rest, _ := subtractSmallFromMagnitude(deltaText, magnitudeAsSmall(magnitude))
		return rest, true
	}
	digits := []byte(magnitude)
	borrow := delta
	for i := len(digits) - 1; i >= 0 && borrow > 0; i-- {
		diff := int(digits[i]-'0') - borrow%10
		borrow /= 10
		if diff < 0 {
			diff += 10
			borrow++
		}
		digits[i] = byte('0' + diff)
	}
	result := strings.TrimLeft(string(digits), "0")
	if result == "" {
		result = "0"
	}
	return result, false
}

// magnitudeAsSmall reads a magnitude known to fit the delta it was
// compared against, so it always fits in an int.
func magnitudeAsSmall(magnitude string) int {
	value, _ := strconv.Atoi(magnitude)
	return value
}
