package core

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestCompareJSONNumbersExactWithoutBigNumbers(t *testing.T) {
	cases := []struct {
		left, right string
		want        int
	}{
		{"0", "-0", 0},
		{"0.000", "0e999999999", 0},
		{"1.0", "1", 0},
		{"1.2300", "1.23", 0},
		{"0.001", "1e-3", 0},
		{"1000", "1e3", 0},
		{"123.456", "123.4560", 0},
		{"2", "10", -1},
		{"-2", "-10", 1},
		{"-1", "0", -1},
		{"0.5", "0.25", 1},
		{"1e999999999", "2e999999999", -1},
		{"9e999999999", "1e1000000000", -1},
		{"1e-999999999", "2e-999999999", -1},
		{"-1e999999999", "-2e999999999", 1},
		{"1e999999999", "1", 1},
		{"1e-999999999", "0", 1},
		{"-1e-999999999", "0", -1},
		// Exponents longer than any machine integer.
		{"1e" + strings.Repeat("9", 100), "2e" + strings.Repeat("9", 100), -1},
		{"1e1" + strings.Repeat("0", 100), "9e" + strings.Repeat("9", 100), 1},
		{"1e-" + strings.Repeat("9", 100), "0", 1},
		// Long digit strings compare exactly, digit by digit.
		{strings.Repeat("1", 5000) + "2", strings.Repeat("1", 5000) + "1", 1},
		{"0." + strings.Repeat("0", 5000) + "1", "0." + strings.Repeat("0", 5000) + "2", -1},
		{"9007199254740993", "9007199254740992", 1},
		{"1.7976931348623157e308", "1.7976931348623159e308", -1},
	}
	for _, test := range cases {
		got, ok := compareJSONNumbers(json.Number(test.left), json.Number(test.right))
		if !ok || got != test.want {
			t.Errorf("compare(%s, %s) = %d, %v; want %d", test.left, test.right, got, ok, test.want)
		}
		reverse, ok := compareJSONNumbers(json.Number(test.right), json.Number(test.left))
		if !ok || reverse != -test.want {
			t.Errorf("compare(%s, %s) = %d, %v; want %d", test.right, test.left, reverse, ok, -test.want)
		}
	}
	for _, invalid := range []string{"", "-", "01", "1.", ".5", "1e", "1e+", "abc", "1a", "+1", "1.2.3"} {
		if _, ok := compareJSONNumbers(json.Number(invalid), json.Number("1")); ok {
			t.Errorf("invalid number %q compared successfully", invalid)
		}
	}
}

func TestCompareHugeExponentThroughQueryComparison(t *testing.T) {
	huge := json.Number("1e999999999")
	if !compare(huge, ">", json.Number("1")) {
		t.Fatal("huge exponent did not compare above 1")
	}
	if !compare(huge, "==", json.Number("10e999999998")) {
		t.Fatal("huge exponent equality failed")
	}
	if compare(huge, "<", json.Number("1")) {
		t.Fatal("huge exponent compared below 1")
	}
}
