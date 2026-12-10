// Package crypto encrypts authenticated, versioned project envelopes.
package crypto

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"fmt"
)

const (
	// DefaultIterations is the PBKDF2 cost for V1 project files. The format
	// fixes the KDF cost rather than accepting attacker controlled costs.
	DefaultIterations = 600_000
	saltSize          = 16
	nonceSize         = 12
	headerSize        = 8 + saltSize + nonceSize
)

// Iterations is the PBKDF2 cost Seal and Open derive keys with. Production
// code must leave it at DefaultIterations. Tests may lower it so suites that
// open many projects stay fast; the file format stores no iteration count,
// so a file sealed at one cost opens only while the same cost is set.
var Iterations = DefaultIterations

var (
	magic             = [8]byte{'R', 'I', 'Z', 'Z', 1, 1, 0, 0}
	ErrAuthentication = errors.New("incorrect passphrase or damaged project")
	ErrFormat         = errors.New("unsupported or invalid project format")
)

func makeGCM(passphrase string, salt []byte) (cipher.AEAD, error) {
	key, err := DeriveKey(passphrase, salt)
	if err != nil {
		return nil, err
	}
	defer clear(key)
	return makeGCMWithKey(key)
}

func makeGCMWithKey(key []byte) (cipher.AEAD, error) {
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCM(block)
}

// DeriveKey runs the envelope KDF once so callers opening a project and a
// companion envelope sealed with the same salt can share the derived key
// within one operation instead of paying PBKDF2 twice. Caller clears it.
func DeriveKey(passphrase string, salt []byte) ([]byte, error) {
	if passphrase == "" {
		return nil, errors.New("passphrase must not be empty")
	}
	return pbkdf2.Key(sha256.New, passphrase, salt, Iterations, 32)
}

// EnvelopeSalt returns the public salt from a valid envelope header.
func EnvelopeSalt(envelope []byte) ([]byte, error) {
	if len(envelope) < headerSize+16 ||
		binary.BigEndian.Uint64(envelope[:8]) != binary.BigEndian.Uint64(magic[:]) {
		return nil, ErrFormat
	}
	return append([]byte(nil), envelope[8:8+saltSize]...), nil
}

// SealWithKeyAndSalt seals with a caller derived key and an existing salt.
// The nonce is still fresh random per envelope, so sharing a key and salt
// with a companion envelope never reuses an AES GCM nonce.
func SealWithKeyAndSalt(plaintext, key, salt []byte) ([]byte, error) {
	if len(salt) != saltSize {
		return nil, ErrFormat
	}
	header := make([]byte, headerSize)
	copy(header, magic[:])
	copy(header[8:8+saltSize], salt)
	if _, err := rand.Read(header[8+saltSize:]); err != nil {
		return nil, fmt.Errorf("generate encryption randomness: %w", err)
	}
	gcm, err := makeGCMWithKey(key)
	if err != nil {
		return nil, err
	}
	return gcm.Seal(header, header[8+saltSize:], plaintext, header), nil
}

// OpenWithKey opens an envelope with a key derived from its salt.
func OpenWithKey(envelope, key []byte) ([]byte, error) {
	if len(envelope) < headerSize+16 ||
		binary.BigEndian.Uint64(envelope[:8]) != binary.BigEndian.Uint64(magic[:]) {
		return nil, ErrFormat
	}
	header := envelope[:headerSize]
	gcm, err := makeGCMWithKey(key)
	if err != nil {
		return nil, err
	}
	plaintext, err := gcm.Open(nil, header[8+saltSize:], envelope[headerSize:], header)
	if err != nil {
		return nil, ErrAuthentication
	}
	return plaintext, nil
}

// Seal stores a random salt and nonce in a public, authenticated header.
// The file-format and KDF identifiers are authenticated along with that header.
func Seal(plaintext []byte, passphrase string) ([]byte, error) {
	header := make([]byte, headerSize)
	copy(header, magic[:])
	if _, err := rand.Read(header[8:]); err != nil {
		return nil, fmt.Errorf("generate encryption randomness: %w", err)
	}
	gcm, err := makeGCM(passphrase, header[8:8+saltSize])
	if err != nil {
		return nil, err
	}
	nonce := header[8+saltSize:]
	return gcm.Seal(header, nonce, plaintext, header), nil
}

func Open(envelope []byte, passphrase string) ([]byte, error) {
	if len(envelope) < headerSize+16 ||
		binary.BigEndian.Uint64(envelope[:8]) != binary.BigEndian.Uint64(magic[:]) {
		return nil, ErrFormat
	}
	header := envelope[:headerSize]
	gcm, err := makeGCM(passphrase, header[8:8+saltSize])
	if err != nil {
		return nil, err
	}
	plaintext, err := gcm.Open(nil, header[8+saltSize:], envelope[headerSize:], header)
	if err != nil {
		return nil, ErrAuthentication
	}
	return plaintext, nil
}

func Inspect(envelope []byte) (int, error) {
	if len(envelope) < headerSize+16 || string(envelope[:4]) != string(magic[:4]) {
		return 0, ErrFormat
	}
	formatVersion := int(envelope[4])
	if envelope[5] != magic[5] || envelope[6] != magic[6] || envelope[7] != magic[7] {
		return formatVersion, ErrFormat
	}
	return formatVersion, nil
}
