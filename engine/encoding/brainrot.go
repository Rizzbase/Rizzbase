// Package encoding provides the version-one Brainrot wire encoding.
// Encoding is reversible presentation, not encryption.
package encoding

import (
	"bytes"
	"fmt"
	"runtime"
	"strings"
	"sync"
	"unicode"
	"unicode/utf8"
	"unsafe"
)

// Each byte becomes two words (high nibble, then low nibble).
// This vocabulary and its ordering are part of the V1 file format.
var words = [...]string{
	"rizz", "skibidi", "gyatt", "sigma",
	"ohio", "aura", "delulu", "bussin",
	"yeet", "sus", "based", "slay",
	"drip", "mewing", "goated", "bet",
}

// encodePairs holds the joined two word token for every byte value,
// high nibble first. Precomputed once at package load.
var encodePairs = buildEncodePairs()

// decodeTable maps each vocabulary word to its nibble value, grouped
// by word length so a lookup is a few short string comparisons instead
// of a hashed map access. It is built once at package load; Decode
// never rebuilds it.
var decodeTable = buildDecodeTable()

type decodeEntry struct {
	word  string
	value byte
}

func buildEncodePairs() [256]string {
	var pairs [256]string
	for b := 0; b < 256; b++ {
		pairs[b] = words[b>>4] + " " + words[b&15]
	}
	return pairs
}

func buildDecodeTable() [8][]decodeEntry {
	var table [8][]decodeEntry
	for i, word := range words {
		table[len(word)] = append(table[len(word)], decodeEntry{word, byte(i)})
	}
	return table
}

// nibbleValue returns the nibble value of a vocabulary word. Length plus
// first letter is unique across the sixteen words, so one candidate check
// replaces scanning every word of the same length. The full comparison
// still rejects invalid words that share the prefix shape.
func nibbleValue(token string) (byte, bool) {
	if len(token) == 0 {
		return 0, false
	}
	var candidate byte
	switch len(token)<<8 | int(token[0]) {
	case 4<<8 | 'r':
		candidate = 0
	case 7<<8 | 's':
		candidate = 1
	case 5<<8 | 'g':
		candidate = 2
	case 5<<8 | 's':
		candidate = 3
	case 4<<8 | 'o':
		candidate = 4
	case 4<<8 | 'a':
		candidate = 5
	case 6<<8 | 'd':
		candidate = 6
	case 6<<8 | 'b':
		candidate = 7
	case 4<<8 | 'y':
		candidate = 8
	case 3<<8 | 's':
		candidate = 9
	case 5<<8 | 'b':
		candidate = 10
	case 4<<8 | 's':
		candidate = 11
	case 4<<8 | 'd':
		candidate = 12
	case 6<<8 | 'm':
		candidate = 13
	case 6<<8 | 'g':
		candidate = 14
	case 3<<8 | 'b':
		candidate = 15
	default:
		return 0, false
	}
	if token != words[candidate] {
		return 0, false
	}
	return candidate, true
}

func Encode(data []byte) string {
	if len(data) == 0 {
		return ""
	}
	if len(data) >= parallelEncodeThreshold && parallelWorkers() > 1 {
		return string(EncodeBytes(data))
	}
	size := len(data) - 1
	for _, b := range data {
		size += len(encodePairs[b])
	}
	var sb strings.Builder
	sb.Grow(size)
	for i, b := range data {
		if i > 0 {
			sb.WriteByte(' ')
		}
		sb.WriteString(encodePairs[b])
	}
	return sb.String()
}

const (
	parallelEncodeThreshold = 256 << 10
	parallelDecodeThreshold = 1 << 20
)

func parallelWorkers() int {
	return min(runtime.GOMAXPROCS(0), 8)
}

// EncodeBytes is Encode without the string copy, for callers writing the
// encoded text straight to a file. Large inputs encode in parallel
// segments at exact precomputed offsets, so output bytes are identical
// to the serial form.
func EncodeBytes(data []byte) []byte {
	return AppendEncode(nil, data)
}

// AppendEncode appends the encoded form of data to dst.
func AppendEncode(dst, data []byte) []byte {
	if len(data) == 0 {
		return dst
	}
	workers := parallelWorkers()
	if len(data) < parallelEncodeThreshold || workers <= 1 {
		size := len(data) - 1
		for _, b := range data {
			size += len(encodePairs[b])
		}
		start := len(dst)
		dst = append(dst, make([]byte, size+1)...)
		dst = dst[:start+size]
		out := dst[start:]
		pos := 0
		for i, b := range data {
			if i > 0 {
				out[pos] = ' '
				pos++
			}
			pos += copy(out[pos:], encodePairs[b])
		}
		return dst
	}
	chunk := (len(data) + workers - 1) / workers
	sizes := make([]int, workers)
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		lo, hi := w*chunk, min((w+1)*chunk, len(data))
		if lo >= hi {
			continue
		}
		wg.Add(1)
		go func(w, lo, hi int) {
			defer wg.Done()
			size := hi - lo - 1
			if lo > 0 {
				size++
			}
			for _, b := range data[lo:hi] {
				size += len(encodePairs[b])
			}
			sizes[w] = size
		}(w, lo, hi)
	}
	wg.Wait()
	total := 0
	offsets := make([]int, workers)
	for w, size := range sizes {
		offsets[w] = total
		total += size
	}
	start := len(dst)
	dst = append(dst, make([]byte, total+1)...)
	dst = dst[:start+total]
	out := dst[start:]
	for w := 0; w < workers; w++ {
		lo, hi := w*chunk, min((w+1)*chunk, len(data))
		if lo >= hi {
			continue
		}
		wg.Add(1)
		go func(w, lo, hi int) {
			defer wg.Done()
			segment := out[offsets[w] : offsets[w]+sizes[w]]
			pos := 0
			if lo > 0 {
				segment[pos] = ' '
				pos++
			}
			for i := lo; i < hi; i++ {
				if i > lo {
					segment[pos] = ' '
					pos++
				}
				pos += copy(segment[pos:], encodePairs[data[i]])
			}
		}(w, lo, hi)
	}
	wg.Wait()
	return dst
}

// DecodeBytes is Decode without copying the encoded text into a string.
// The slice is only read during the call.
func DecodeBytes(text []byte) ([]byte, error) {
	if len(text) == 0 {
		return Decode("")
	}
	return Decode(unsafe.String(&text[0], len(text)))
}

func Decode(text string) ([]byte, error) {
	// Fast path for the canonical form Encode produces: vocabulary
	// words joined by single spaces, nothing else. Any deviation bails
	// out to the general path below, which reproduces the original
	// strings.Fields behaviour exactly, so the fast path can only ever
	// turn a certain success into a success.
	if data, ok := decodeCanonical(text); ok {
		return data, nil
	}
	// Count first so the pair check fires before any word validation,
	// exactly as the original strings.Fields based implementation did.
	count := countTokens(text)
	if count%2 != 0 {
		return nil, fmt.Errorf("brainrot: expected pairs of words")
	}
	data := make([]byte, count/2)
	sc := tokenScanner{s: text}
	for i := 0; i < count; i += 2 {
		hiToken, _ := sc.next()
		hi, ok := nibbleValue(hiToken)
		if !ok {
			return nil, fmt.Errorf("brainrot: invalid word at token %d", i)
		}
		loToken, _ := sc.next()
		lo, ok := nibbleValue(loToken)
		if !ok {
			return nil, fmt.Errorf("brainrot: invalid word at token %d", i+1)
		}
		data[i/2] = hi<<4 | lo
	}
	return data, nil
}

// decodeCanonical decodes text that consists solely of vocabulary
// words separated by single spaces, with optional trailing ASCII
// whitespace (project files end with a newline). It reports false on
// any other deviation (interior non-space whitespace, empty or unknown
// tokens, an odd token count) without judging which error applies; the
// general path in Decode makes that call. Large inputs decode in
// parallel segments split on even token boundaries into one exact
// output buffer, so a single record update no longer pays a serial
// scan of the whole encoded file.
func decodeCanonical(text string) ([]byte, bool) {
	for len(text) > 0 {
		switch text[len(text)-1] {
		case ' ', '\t', '\r', '\n':
			text = text[:len(text)-1]
		default:
			goto trimmed
		}
	}
trimmed:
	n := len(text)
	if n == 0 {
		return nil, false
	}
	if n >= parallelDecodeThreshold && parallelWorkers() > 1 {
		if data, ok := decodeCanonicalParallel(text); ok {
			return data, true
		}
		// Fall through to the serial check so invalid large input gets
		// the same verdict, then the general path for its error.
	}
	out := make([]byte, 0, (n+1)/8)
	i := 0
	var hi byte
	haveHi := false
	for {
		j := i
		for j < n && text[j] != ' ' {
			j++
		}
		value, ok := nibbleValue(text[i:j])
		if !ok {
			return nil, false
		}
		if haveHi {
			out = append(out, hi<<4|value)
			haveHi = false
		} else {
			hi = value
			haveHi = true
		}
		if j >= n {
			break
		}
		i = j + 1
		if i >= n || text[i] == ' ' {
			return nil, false
		}
	}
	if haveHi {
		return nil, false
	}
	return out, true
}

func decodeCanonicalParallel(text string) ([]byte, bool) {
	workers := parallelWorkers()
	raw := unsafe.Slice(unsafe.StringData(text), len(text))
	spaces := bytes.Count(raw, []byte{' '})
	tokens := spaces + 1
	if tokens%2 != 0 {
		return nil, false
	}
	type segment struct {
		start, end int
		outOffset  int
	}
	segments := make([]segment, 0, workers)
	target := len(text) / workers
	segStart, segTokens := 0, 0
	for len(segments) < workers-1 {
		probe := segStart + target
		if probe >= len(text) {
			break
		}
		// Advance to a space, then check pair parity with a SIMD space
		// count over this segment only. Segment counts partition the
		// text, so total counting stays one fast pass.
		for probe < len(text) && text[probe] != ' ' {
			probe++
		}
		if probe >= len(text) {
			break
		}
		segSpaces := bytes.Count(raw[segStart:probe], []byte{' '})
		if (segTokens+segSpaces+1)%2 != 0 {
			// Odd token count ended here; move one token further.
			probe++
			for probe < len(text) && text[probe] != ' ' {
				probe++
			}
			if probe >= len(text) {
				break
			}
			segSpaces++
		}
		ended := segTokens + segSpaces + 1
		segments = append(segments, segment{segStart, probe, segTokens / 2})
		segTokens = ended
		segStart = probe + 1
	}
	segments = append(segments, segment{segStart, len(text), segTokens / 2})
	if len(segments) <= 1 {
		return nil, false
	}
	out := make([]byte, tokens/2)
	oks := make([]bool, len(segments))
	var wg sync.WaitGroup
	for index, seg := range segments {
		wg.Add(1)
		go func(index int, seg segment) {
			defer wg.Done()
			oks[index] = decodeCanonicalSegment(text[seg.start:seg.end], out[seg.outOffset:])
		}(index, seg)
	}
	wg.Wait()
	for _, ok := range oks {
		if !ok {
			clear(out)
			return nil, false
		}
	}
	return out, true
}

// decodeCanonicalSegment decodes one canonical segment into out, which
// must be exactly the segment pair count long.
func decodeCanonicalSegment(text string, out []byte) bool {
	pos := 0
	i := 0
	n := len(text)
	for i < n {
		j := i
		for j < n && text[j] != ' ' {
			j++
		}
		hi, ok := nibbleValue(text[i:j])
		if !ok || j >= n {
			return false
		}
		i = j + 1
		j = i
		for j < n && text[j] != ' ' {
			j++
		}
		lo, ok := nibbleValue(text[i:j])
		if !ok || pos >= len(out) {
			return false
		}
		out[pos] = hi<<4 | lo
		pos++
		i = j + 1
		if j < n && (i >= n || text[i] == ' ') {
			return false
		}
	}
	return pos == len(out)
}

// countTokens counts the whitespace separated tokens in text with the
// same splitting semantics as strings.Fields.
func countTokens(text string) int {
	sc := tokenScanner{s: text}
	n := 0
	for {
		if _, ok := sc.next(); !ok {
			return n
		}
		n++
	}
}

// asciiSpace marks the ASCII whitespace bytes, the only Unicode
// space characters below U+0080.
var asciiSpace = [256]bool{
	' ': true, '\t': true, '\n': true, '\v': true, '\f': true, '\r': true,
}

// tokenScanner splits a string into whitespace separated tokens using
// unicode.IsSpace, matching strings.Fields, without allocating a
// token slice. The ASCII fast path is inlined byte checks; non ASCII
// runes fall back to utf8 decoding. Invalid UTF-8 bytes decode to
// utf8.RuneError with width 1 and are never whitespace, exactly as
// strings.Fields treats them.
type tokenScanner struct {
	s string
	i int
}

func (sc *tokenScanner) next() (string, bool) {
	s := sc.s
	i := sc.i
	for i < len(s) {
		if c := s[i]; c < utf8.RuneSelf {
			if !asciiSpace[c] {
				break
			}
			i++
		} else {
			r, size := utf8.DecodeRuneInString(s[i:])
			if !unicode.IsSpace(r) {
				break
			}
			i += size
		}
	}
	if i >= len(s) {
		sc.i = i
		return "", false
	}
	start := i
	for i < len(s) {
		if c := s[i]; c < utf8.RuneSelf {
			if asciiSpace[c] {
				break
			}
			i++
		} else {
			r, size := utf8.DecodeRuneInString(s[i:])
			if unicode.IsSpace(r) {
				break
			}
			i += size
		}
	}
	sc.i = i
	return s[start:i], true
}
