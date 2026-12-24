package core

import (
	"bytes"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	rizzcrypto "rizzbase/engine/crypto"
	"rizzbase/engine/encoding"
	"rizzbase/engine/storage"
)

const (
	MaxProjectIndexes      = 16
	MaxIndexNameBytes      = 64
	MaxIndexFieldPathBytes = 256
	MaxIndexPathDepth      = 8
	MaxIndexSegmentBytes   = 64
	MaxIndexEntries        = 50_000
	MaxIndexScalarBytes    = 512
	indexCatalogVersion    = 1
	indexLockWait          = time.Second
)

var (
	ErrIndexNotFound = errors.New("Project index not found.")
	ErrIndexExists   = errors.New("Project index already exists.")
	ErrIndexLimit    = errors.New("Project index exceeds the supported size limits.")
	indexNamePattern = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_-]*$`)
)

type IndexDefinition struct {
	Name      string `json:"name"`
	FieldPath string `json:"fieldPath"`
}

type indexCatalog struct {
	Version  int           `json:"version"`
	Snapshot string        `json:"snapshot"`
	Ready    bool          `json:"ready"`
	Indexes  []storedIndex `json:"indexes"`
}

type storedIndex struct {
	Name      string       `json:"name"`
	FieldPath string       `json:"fieldPath"`
	Usable    bool         `json:"usable"`
	Entries   []indexEntry `json:"entries"`
}

type indexEntry struct {
	LobbyID     string          `json:"lobbyId"`
	YapID       string          `json:"yapId"`
	Value       json.RawMessage `json:"value,omitempty"`
	Unsupported bool            `json:"unsupported,omitempty"`
}

// indexCandidatePlan narrows one query to the Yap IDs that could match a
// single indexed equality or range filter. It is only a candidate set: every
// candidate is verified against its real document before it can match, and
// the document alone decides every filter and the ordering value. A nil plan
// means scan fallback, which is used for anything the index cannot prove:
// no usable index for a filter, a non-scalar or oversize filter value, a
// range over a non-ordered type, !=, or duplicate indexes on one field that
// disagree.
//
// The proof that non-candidates cannot match rests on the catalog invariants
// enforced elsewhere: the catalog is authenticated, its snapshot fingerprint
// matches the project snapshot being queried (rechecked after the query in
// QueryYapPage), and a usable index holds an entry for every document where
// the field is present, because any present non-scalar or oversize value
// marks the index unusable at build time. Missing fields have no entry and
// never match, including !=, so they are correctly excluded. If verification
// ever contradicts the index (a candidate whose document value differs from
// the indexed value, a candidate ID absent from the Lobby, or a cursor
// document that matches despite being excluded), the query falls back to a
// full scan instead of trusting the plan.
type indexCandidatePlan struct {
	field       string
	filterIndex int
	expected    map[string]any
	seen        map[string]struct{}
}

// errIndexCandidateMismatch signals that the index contradicts the documents
// being queried. It never reaches callers: the query reruns as a full scan.
var errIndexCandidateMismatch = errors.New("index candidate does not match its document")

func (plan *indexCandidatePlan) allows(yapID string) bool {
	if plan == nil {
		return true
	}
	_, ok := plan.expected[yapID]
	return ok
}

func (plan *indexCandidatePlan) markSeen(yapID string) {
	if plan == nil {
		return
	}
	if _, ok := plan.expected[yapID]; ok {
		plan.seen[yapID] = struct{}{}
	}
}

func (plan *indexCandidatePlan) complete() bool {
	return plan == nil || len(plan.seen) == len(plan.expected)
}

// verify reports whether the document value for the narrowed field is the
// indexed value. A missing or different document value means the index does
// not describe this snapshot, so the caller must fall back to a scan.
func (plan *indexCandidatePlan) verify(yapID string, value any, present bool) bool {
	expected, ok := plan.expected[yapID]
	if !ok {
		return true
	}
	return present && equalIndexScalar(expected, value)
}

func CreateProjectIndex(path, passphrase, name, fieldPath string) error {
	definition := IndexDefinition{Name: name, FieldPath: fieldPath}
	if err := validateIndexDefinition(definition); err != nil {
		return err
	}
	release, err := storage.AcquireProjectLock(path, indexLockWait)
	if err != nil {
		return err
	}
	defer func() { _ = release() }()

	data, err := storage.Read(path, passphrase)
	if err != nil {
		return err
	}
	defer clear(data)
	project, err := decodeProject(data)
	if err != nil {
		return err
	}
	fingerprint, err := storage.SnapshotFingerprint(path)
	if err != nil {
		return err
	}
	catalog, found, err := readIndexCatalog(path, passphrase)
	if err != nil {
		return err
	}
	definitions := []IndexDefinition{}
	if found {
		definitions = indexDefinitions(catalog)
	}
	replaced := false
	for i := range definitions {
		if definitions[i].Name != name {
			continue
		}
		if definitions[i].FieldPath != fieldPath {
			return ErrIndexExists
		}
		replaced = true
	}
	if !replaced {
		if len(definitions) >= MaxProjectIndexes {
			return fmt.Errorf("%w: at most %d indexes are allowed", ErrIndexLimit, MaxProjectIndexes)
		}
		definitions = append(definitions, definition)
	}
	next, err := buildIndexCatalog(project, definitions, fingerprint)
	if err != nil {
		return err
	}
	if !next.Ready {
		return ErrIndexLimit
	}
	return writeIndexCatalog(path, passphrase, next)
}

func ListProjectIndexes(path, passphrase string) ([]IndexDefinition, error) {
	catalog, _, found, err := loadCurrentIndexCatalog(path, passphrase)
	if err != nil || !found {
		return []IndexDefinition{}, err
	}
	return indexDefinitions(catalog), nil
}

func DropProjectIndex(path, passphrase, name string) error {
	if !indexNamePattern.MatchString(name) || len(name) > MaxIndexNameBytes {
		return errors.New("index name must be 1-64 ASCII letters, digits, underscores, or hyphens and start with a letter")
	}
	release, err := storage.AcquireProjectLock(path, indexLockWait)
	if err != nil {
		return err
	}
	defer func() { _ = release() }()

	data, err := storage.Read(path, passphrase)
	if err != nil {
		return err
	}
	defer clear(data)
	project, err := decodeProject(data)
	if err != nil {
		return err
	}
	fingerprint, err := storage.SnapshotFingerprint(path)
	if err != nil {
		return err
	}
	catalog, found, err := readIndexCatalog(path, passphrase)
	if err != nil {
		return err
	}
	if !found {
		return ErrIndexNotFound
	}
	definitions := indexDefinitions(catalog)
	nextDefinitions := definitions[:0]
	dropped := false
	for _, definition := range definitions {
		if definition.Name == name {
			dropped = true
			continue
		}
		nextDefinitions = append(nextDefinitions, definition)
	}
	if !dropped {
		return ErrIndexNotFound
	}
	next, err := buildIndexCatalog(project, nextDefinitions, fingerprint)
	if err != nil {
		return err
	}
	if !next.Ready {
		next = disabledIndexCatalog(nextDefinitions, fingerprint)
	}
	return writeIndexCatalog(path, passphrase, next)
}

func validateIndexDefinition(definition IndexDefinition) error {
	if len(definition.Name) == 0 || len(definition.Name) > MaxIndexNameBytes || !indexNamePattern.MatchString(definition.Name) {
		return errors.New("index name must be 1-64 ASCII letters, digits, underscores, or hyphens and start with a letter")
	}
	if len(definition.FieldPath) == 0 || len(definition.FieldPath) > MaxIndexFieldPathBytes {
		return fmt.Errorf("index field path must be 1-%d bytes", MaxIndexFieldPathBytes)
	}
	segments := strings.Split(definition.FieldPath, ".")
	if len(segments) > MaxIndexPathDepth {
		return fmt.Errorf("index field path must have at most %d segments", MaxIndexPathDepth)
	}
	for _, segment := range segments {
		if len(segment) == 0 || len(segment) > MaxIndexSegmentBytes || strings.TrimSpace(segment) != segment {
			return fmt.Errorf("each index field-path segment must be 1-%d bytes without surrounding whitespace", MaxIndexSegmentBytes)
		}
	}
	return nil
}

func buildIndexCatalog(project *Project, definitions []IndexDefinition, fingerprint string) (*indexCatalog, error) {
	catalog := &indexCatalog{
		Version: indexCatalogVersion, Snapshot: fingerprint, Ready: true,
		Indexes: make([]storedIndex, len(definitions)),
	}
	for i, definition := range definitions {
		if err := validateIndexDefinition(definition); err != nil {
			return nil, err
		}
		index := storedIndex{
			Name: definition.Name, FieldPath: definition.FieldPath,
			Usable: true, Entries: make([]indexEntry, 0),
		}
		for lobbyID, lobby := range project.Lobbies {
			for yapID, raw := range lobby.Yaps {
				value, exists, err := indexFieldValue(raw, definition.FieldPath)
				if err != nil {
					return nil, err
				}
				if !exists {
					continue
				}
				if !isIndexScalar(value) || len(value) > MaxIndexScalarBytes {
					index.Usable = false
					continue
				}
				index.Entries = append(index.Entries, indexEntry{
					LobbyID: lobbyID, YapID: yapID, Value: append(json.RawMessage(nil), value...),
				})
				if len(index.Entries) > MaxIndexEntries {
					return nil, ErrIndexLimit
				}
			}
		}
		sort.Slice(index.Entries, func(i, j int) bool {
			if index.Entries[i].LobbyID != index.Entries[j].LobbyID {
				return index.Entries[i].LobbyID < index.Entries[j].LobbyID
			}
			return index.Entries[i].YapID < index.Entries[j].YapID
		})
		if !index.Usable {
			for i := range index.Entries {
				clear(index.Entries[i].Value)
			}
			index.Entries = []indexEntry{}
		}
		catalog.Indexes[i] = index
	}
	serialized, err := encodeIndexCatalog(catalog)
	if err != nil {
		return nil, err
	}
	defer clear(serialized)
	if len(serialized) > storage.MaxFileSize/2 {
		return nil, ErrIndexLimit
	}
	return catalog, nil
}

func disabledIndexCatalog(definitions []IndexDefinition, fingerprint string) *indexCatalog {
	catalog := &indexCatalog{
		Version: indexCatalogVersion, Snapshot: fingerprint, Ready: false,
		Indexes: make([]storedIndex, len(definitions)),
	}
	for i, definition := range definitions {
		catalog.Indexes[i] = storedIndex{
			Name: definition.Name, FieldPath: definition.FieldPath,
			Usable: false, Entries: []indexEntry{},
		}
	}
	return catalog
}

func indexFieldValue(data []byte, path string) (json.RawMessage, bool, error) {
	value, err := decodeValue(data)
	if err != nil {
		return nil, false, err
	}
	for _, segment := range strings.Split(path, ".") {
		object, ok := value.(map[string]any)
		if !ok {
			return nil, false, nil
		}
		value, ok = object[segment]
		if !ok {
			return nil, false, nil
		}
	}
	raw, err := json.Marshal(value)
	return raw, true, err
}

func isIndexScalar(raw []byte) bool {
	// Fast path for the common stored scalars. json.Valid proves the
	// syntax; length checks mirror the decoded checks below because a
	// decoded string is never longer than its raw form.
	if len(raw) > 0 && len(raw) <= MaxIndexScalarBytes {
		switch raw[0] {
		case 't':
			return string(raw) == "true"
		case 'f':
			return string(raw) == "false"
		case 'n':
			return string(raw) == "null"
		case '"':
			return json.Valid(raw)
		default:
			// Number syntax is rechecked when a plan decodes the
			// value; an invalid number there abandons narrowing.
			return len(raw) <= 128
		}
	}
	var value any
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(&value); err != nil {
		return false
	}
	switch item := value.(type) {
	case nil, bool:
		return true
	case string:
		return len(item) <= MaxIndexScalarBytes
	case json.Number:
		return len(item) <= 128
	default:
		return false
	}
}

func indexDefinitions(catalog *indexCatalog) []IndexDefinition {
	definitions := make([]IndexDefinition, len(catalog.Indexes))
	for i, index := range catalog.Indexes {
		definitions[i] = IndexDefinition{Name: index.Name, FieldPath: index.FieldPath}
	}
	return definitions
}

func readIndexCatalog(path, passphrase string) (*indexCatalog, bool, error) {
	return readIndexCatalogWithKey(path, passphrase, nil, nil)
}

// readIndexCatalogWithKey opens the sidecar with an already derived key
// when the sidecar was sealed with the same salt as the project, avoiding
// a second PBKDF2 run in one operation. A mismatched salt falls back to
// deriving from the passphrase, so older sidecars keep working.
func readIndexCatalogWithKey(path, passphrase string, key, salt []byte) (*indexCatalog, bool, error) {
	envelope, found, err := readIndexCatalogEnvelope(path)
	if err != nil || !found {
		return nil, found, err
	}
	return decodeIndexCatalogEnvelope(envelope, passphrase, key, salt)
}

// readIndexCatalogEnvelope reads and Brainrot decodes the sidecar without
// needing the project key, so a query can run it beside the project read.
func readIndexCatalogEnvelope(path string) ([]byte, bool, error) {
	sidecar := indexSidecarPath(path)
	info, err := os.Lstat(sidecar)
	if errors.Is(err, os.ErrNotExist) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	if !info.Mode().IsRegular() || info.Size() > storage.MaxFileSize {
		return nil, false, errors.New("encrypted index sidecar is invalid or too large")
	}
	text, err := os.ReadFile(sidecar)
	if err != nil {
		return nil, false, err
	}
	defer clear(text)
	envelope, err := encoding.DecodeBytes(text)
	if err != nil {
		return nil, false, fmt.Errorf("decode encrypted index sidecar: %w", err)
	}
	return envelope, true, nil
}

func decodeIndexCatalogEnvelope(envelope []byte, passphrase string, key, salt []byte) (*indexCatalog, bool, error) {
	var plaintext []byte
	var err error
	if key != nil {
		if sidecarSalt, saltErr := rizzcrypto.EnvelopeSalt(envelope); saltErr == nil && bytes.Equal(sidecarSalt, salt) {
			plaintext, err = rizzcrypto.OpenWithKey(envelope, key)
		}
	}
	if plaintext == nil && err == nil {
		plaintext, err = rizzcrypto.Open(envelope, passphrase)
	}
	clear(envelope)
	if err != nil {
		return nil, false, fmt.Errorf("authenticate encrypted index sidecar: %w", err)
	}
	defer clear(plaintext)
	if bytes.HasPrefix(plaintext, indexCatalogMagic) {
		catalog, err := decodeIndexCatalog(plaintext)
		if err != nil {
			return nil, false, err
		}
		if err := validateIndexCatalog(catalog); err != nil {
			return nil, false, err
		}
		return catalog, true, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(plaintext))
	decoder.DisallowUnknownFields()
	var catalog indexCatalog
	if err := decoder.Decode(&catalog); err != nil {
		return nil, false, fmt.Errorf("decode encrypted index catalog: %w", err)
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		return nil, false, errors.New("encrypted index catalog has trailing data")
	}
	if err := validateIndexCatalog(&catalog); err != nil {
		return nil, false, err
	}
	return &catalog, true, nil
}

// Compact binary catalog format v2. The JSON form repeated field names
// for every entry, making the encrypted sidecar several times larger and
// slower to decode than the lookup data itself. V1 JSON catalogs remain
// readable; new writes use v2. Layout is length prefixed throughout and
// decode enforces the same limits as validateIndexCatalog.
var indexCatalogMagic = []byte("RZIX2\n")

func encodeIndexCatalog(catalog *indexCatalog) ([]byte, error) {
	snapshot, err := hex.DecodeString(catalog.Snapshot)
	if err != nil || len(snapshot) != 32 {
		return nil, errors.New("encrypted index catalog has an invalid snapshot")
	}
	out := append([]byte(nil), indexCatalogMagic...)
	out = append(out, snapshot...)
	if catalog.Ready {
		out = append(out, 1)
	} else {
		out = append(out, 0)
	}
	out = binary.AppendUvarint(out, uint64(len(catalog.Indexes)))
	appendString := func(value string) {
		out = binary.AppendUvarint(out, uint64(len(value)))
		out = append(out, value...)
	}
	for _, index := range catalog.Indexes {
		appendString(index.Name)
		appendString(index.FieldPath)
		if index.Usable {
			out = append(out, 1)
		} else {
			out = append(out, 0)
		}
		out = binary.AppendUvarint(out, uint64(len(index.Entries)))
		for _, entry := range index.Entries {
			appendString(entry.LobbyID)
			appendString(entry.YapID)
			appendString(string(entry.Value))
			if entry.Unsupported {
				out = append(out, 1)
			} else {
				out = append(out, 0)
			}
		}
	}
	return out, nil
}

func decodeIndexCatalog(data []byte) (*indexCatalog, error) {
	rest := data[len(indexCatalogMagic):]
	if len(rest) < 33 {
		return nil, errors.New("encrypted index catalog is truncated")
	}
	catalog := &indexCatalog{
		Version:  indexCatalogVersion,
		Snapshot: hex.EncodeToString(rest[:32]),
		Ready:    rest[32] == 1,
	}
	if rest[32] > 1 {
		return nil, errors.New("encrypted index catalog has an invalid ready flag")
	}
	rest = rest[33:]
	readUvarint := func() (uint64, error) {
		value, n := binary.Uvarint(rest)
		if n <= 0 {
			return 0, errors.New("encrypted index catalog is truncated")
		}
		rest = rest[n:]
		return value, nil
	}
	readString := func(limit int) (string, error) {
		length, err := readUvarint()
		if err != nil || length > uint64(limit) || length > uint64(len(rest)) {
			return "", errors.New("encrypted index catalog has an invalid string")
		}
		value := string(rest[:length])
		rest = rest[length:]
		return value, nil
	}
	indexCount, err := readUvarint()
	if err != nil || indexCount > MaxProjectIndexes {
		return nil, errors.New("encrypted index catalog exceeds the index count limit")
	}
	totalEntries := 0
	for i := uint64(0); i < indexCount; i++ {
		var index storedIndex
		if index.Name, err = readString(MaxIndexNameBytes); err != nil {
			return nil, err
		}
		if index.FieldPath, err = readString(MaxIndexFieldPathBytes); err != nil {
			return nil, err
		}
		if len(rest) < 1 || rest[0] > 1 {
			return nil, errors.New("encrypted index catalog has an invalid usable flag")
		}
		index.Usable = rest[0] == 1
		rest = rest[1:]
		entryCount, err := readUvarint()
		if err != nil || entryCount > MaxIndexEntries {
			return nil, errors.New("encrypted index catalog exceeds the lookup-entry limit")
		}
		totalEntries += int(entryCount)
		if totalEntries > MaxIndexEntries {
			return nil, errors.New("encrypted index catalog exceeds the lookup-entry limit")
		}
		index.Entries = make([]indexEntry, 0, entryCount)
		previousLobbyID := ""
		for j := uint64(0); j < entryCount; j++ {
			var entry indexEntry
			if entry.LobbyID, err = readString(128); err != nil {
				return nil, err
			}
			if entry.LobbyID == previousLobbyID {
				entry.LobbyID = previousLobbyID
			} else {
				previousLobbyID = entry.LobbyID
			}
			if entry.YapID, err = readString(128); err != nil {
				return nil, err
			}
			valueLength, err := readUvarint()
			if err != nil || valueLength > MaxIndexScalarBytes+2 || valueLength > uint64(len(rest)) {
				return nil, errors.New("encrypted index catalog has an invalid string")
			}
			entry.Value = append(json.RawMessage(nil), rest[:valueLength]...)
			rest = rest[valueLength:]
			if len(rest) < 1 || rest[0] > 1 {
				return nil, errors.New("encrypted index catalog has an invalid entry flag")
			}
			entry.Unsupported = rest[0] == 1
			rest = rest[1:]
			index.Entries = append(index.Entries, entry)
		}
		catalog.Indexes = append(catalog.Indexes, index)
	}
	if len(rest) != 0 {
		return nil, errors.New("encrypted index catalog has trailing data")
	}
	if catalog.Indexes == nil {
		catalog.Indexes = []storedIndex{}
	}
	return catalog, nil
}

func validateIndexCatalog(catalog *indexCatalog) error {
	if catalog.Version != indexCatalogVersion || len(catalog.Snapshot) != 64 {
		return errors.New("encrypted index catalog has an unsupported version or snapshot")
	}
	if _, err := hex.DecodeString(catalog.Snapshot); err != nil {
		return errors.New("encrypted index catalog has an invalid snapshot")
	}
	if len(catalog.Indexes) > MaxProjectIndexes {
		return errors.New("encrypted index catalog exceeds the index count limit")
	}
	seen := map[string]struct{}{}
	totalEntries := 0
	for _, index := range catalog.Indexes {
		definition := IndexDefinition{Name: index.Name, FieldPath: index.FieldPath}
		if err := validateIndexDefinition(definition); err != nil {
			return fmt.Errorf("encrypted index catalog has an invalid definition: %w", err)
		}
		if _, exists := seen[index.Name]; exists {
			return errors.New("encrypted index catalog has duplicate names")
		}
		seen[index.Name] = struct{}{}
		if !catalog.Ready && (index.Usable || len(index.Entries) != 0) {
			return errors.New("disabled encrypted index catalog contains lookup data")
		}
		totalEntries += len(index.Entries)
		if totalEntries > MaxIndexEntries {
			return errors.New("encrypted index catalog exceeds the lookup-entry limit")
		}
		// Entries are built in Lobby and Yap ID order, so strictly
		// increasing IDs prove there are no duplicates without a map.
		// Out of order catalogs take the exact map check.
		ordered := true
		for i, entry := range index.Entries {
			if !validID(entry.LobbyID) || !validID(entry.YapID) ||
				entry.Unsupported || !isIndexScalar(entry.Value) {
				return errors.New("encrypted index catalog contains invalid lookup data")
			}
			if i > 0 {
				previous := index.Entries[i-1]
				if entry.LobbyID < previous.LobbyID ||
					(entry.LobbyID == previous.LobbyID && entry.YapID <= previous.YapID) {
					ordered = false
				}
			}
		}
		if !ordered {
			ids := make(map[string]struct{}, len(index.Entries))
			for _, entry := range index.Entries {
				key := entry.LobbyID + "\x00" + entry.YapID
				if _, exists := ids[key]; exists {
					return errors.New("encrypted index catalog contains duplicate lookup IDs")
				}
				ids[key] = struct{}{}
			}
		}
	}
	return nil
}

func writeIndexCatalog(path, passphrase string, catalog *indexCatalog) error {
	if err := validateIndexCatalog(catalog); err != nil {
		return err
	}
	plaintext, err := encodeIndexCatalog(catalog)
	if err != nil {
		return err
	}
	defer clear(plaintext)
	// Seal the sidecar with the project salt so a query can open both
	// envelopes with one derived key. The nonce remains fresh random.
	var envelope []byte
	if salt, saltErr := storage.EnvelopeSalt(path); saltErr == nil {
		if key, keyErr := rizzcrypto.DeriveKey(passphrase, salt); keyErr == nil {
			envelope, err = rizzcrypto.SealWithKeyAndSalt(plaintext, key, salt)
			clear(key)
		}
		clear(salt)
	}
	if envelope == nil && err == nil {
		envelope, err = rizzcrypto.Seal(plaintext, passphrase)
	}
	if err != nil {
		return err
	}
	text := append(encoding.EncodeBytes(envelope), '\n')
	clear(envelope)
	defer clear(text)
	if len(text) > storage.MaxFileSize {
		return ErrIndexLimit
	}
	return storage.WriteAuxiliaryAtomic(indexSidecarPath(path), text)
}

func indexSidecarPath(path string) string {
	if info, err := os.Stat(path); err == nil && info.IsDir() {
		return filepath.Join(path, "indexes.rizz")
	}
	return path + ".indexes"
}

func loadCurrentIndexCatalog(
	path, passphrase string,
) (*indexCatalog, string, bool, error) {
	for attempt := 0; attempt < 3; attempt++ {
		catalog, found, err := readIndexCatalog(path, passphrase)
		if err != nil || !found {
			return catalog, "", found, err
		}
		fingerprint, err := storage.SnapshotFingerprint(path)
		if err != nil {
			return nil, "", false, err
		}
		if catalog.Snapshot == fingerprint {
			return catalog, fingerprint, true, nil
		}
		data, err := storage.Read(path, passphrase)
		if err != nil {
			return nil, "", false, err
		}
		project, decodeErr := decodeProject(data)
		clear(data)
		if decodeErr != nil {
			return nil, "", false, decodeErr
		}
		afterRead, err := storage.SnapshotFingerprint(path)
		if err != nil {
			return nil, "", false, err
		}
		if afterRead != fingerprint {
			continue
		}
		rebuilt, buildErr := buildIndexCatalog(project, indexDefinitions(catalog), fingerprint)
		if errors.Is(buildErr, ErrIndexLimit) {
			rebuilt = disabledIndexCatalog(indexDefinitions(catalog), fingerprint)
		} else if buildErr != nil {
			return nil, "", false, buildErr
		}
		// Persist the rebuilt sidecar only under the project lock. Cleanup
		// under that lock removes orphaned sidecar temporary files, so an
		// unlocked rebuild could lose its temporary file to a writer that
		// starts while it is writing. When the lock is busy, serve the
		// rebuilt catalog from memory and leave persistence to a later call.
		release, lockErr := storage.AcquireProjectLock(path, 0)
		if lockErr == nil {
			writeErr := writeIndexCatalog(path, passphrase, rebuilt)
			releaseErr := release()
			if err := errors.Join(writeErr, releaseErr); err != nil {
				return nil, "", false, err
			}
		} else if !errors.Is(lockErr, storage.ErrBusy) {
			return nil, "", false, lockErr
		}
		current, err := storage.SnapshotFingerprint(path)
		if err != nil {
			return nil, "", false, err
		}
		if current == fingerprint {
			return rebuilt, fingerprint, true, nil
		}
	}
	return nil, "", false, errors.New("Project changed while rebuilding its index sidecar")
}

// makeIndexCandidatePlan picks the provable indexed filter with the fewest
// candidates in the target Lobby. It returns nil when no filter can be
// narrowed provably, which the caller treats as a full scan.
func makeIndexCandidatePlan(
	catalog *indexCatalog,
	lobbyID string,
	options QueryOptions,
	values []any,
) *indexCandidatePlan {
	if catalog == nil || !catalog.Ready || len(options.Where) == 0 {
		return nil
	}
	usable := make(map[string]*storedIndex, len(catalog.Indexes))
	seen := make(map[string]*storedIndex, len(catalog.Indexes))
	ambiguous := make(map[string]struct{})
	for i := range catalog.Indexes {
		index := &catalog.Indexes[i]
		if existing, ok := seen[index.FieldPath]; ok {
			if existing.Usable != index.Usable ||
				!indexEntriesEqual(existing.Entries, index.Entries) {
				ambiguous[index.FieldPath] = struct{}{}
			}
			continue
		}
		seen[index.FieldPath] = index
		if index.Usable {
			usable[index.FieldPath] = index
		}
	}
	var best *indexCandidatePlan
	for i, filter := range options.Where {
		index, ok := usable[filter.Field]
		if !ok {
			continue
		}
		if _, bad := ambiguous[filter.Field]; bad {
			continue
		}
		if !indexFilterProvable(filter.Operator, values[i]) {
			continue
		}
		expected := make(map[string]any)
		provable := true
		for _, entry := range index.Entries {
			if entry.LobbyID != lobbyID {
				continue
			}
			value, ok := decodeIndexScalar(entry.Value)
			if !ok {
				provable = false
				break
			}
			matches, ok := indexCandidateMatches(value, filter.Operator, values[i])
			if !ok {
				provable = false
				break
			}
			if matches {
				if _, duplicate := expected[entry.YapID]; duplicate {
					provable = false
					break
				}
				expected[entry.YapID] = value
			}
		}
		if !provable {
			continue
		}
		if best == nil || len(expected) < len(best.expected) {
			best = &indexCandidatePlan{
				field: filter.Field, filterIndex: i,
				expected: expected, seen: make(map[string]struct{}, len(expected)),
			}
			if len(expected) == 0 {
				break
			}
		}
	}
	return best
}

func indexEntriesEqual(a, b []indexEntry) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i].LobbyID != b[i].LobbyID || a[i].YapID != b[i].YapID ||
			a[i].Unsupported != b[i].Unsupported || !bytes.Equal(a[i].Value, b[i].Value) {
			return false
		}
	}
	return true
}

// indexFilterProvable reports whether the index domain can decide this
// filter. Equality is provable for scalars inside the stored size limits.
// Ranges are provable only over the ordered types, numbers and strings.
// Everything else, including != and non-scalar equality, scans.
func indexFilterProvable(operator string, value any) bool {
	switch operator {
	case "==":
		switch item := value.(type) {
		case nil, bool:
			return true
		case string:
			return len(item) <= MaxIndexScalarBytes
		case json.Number:
			return len(item) <= 128
		default:
			return false
		}
	case ">", ">=", "<", "<=":
		switch item := value.(type) {
		case string:
			return len(item) <= MaxIndexScalarBytes
		case json.Number:
			return len(item) <= 128
		default:
			return false
		}
	default:
		return false
	}
}

// indexCandidateMatches applies the filter to an indexed scalar with the
// same semantics as compare. The second result is false when the comparison
// cannot be decided safely, which abandons narrowing for that filter.
func indexCandidateMatches(entry any, operator string, filter any) (bool, bool) {
	entryNumber, entryIsNumber := entry.(json.Number)
	filterNumber, filterIsNumber := filter.(json.Number)
	if entryIsNumber && filterIsNumber {
		order, ok := compareJSONNumbers(entryNumber, filterNumber)
		if !ok {
			return false, false
		}
		switch operator {
		case "==":
			return order == 0, true
		case ">":
			return order > 0, true
		case ">=":
			return order >= 0, true
		case "<":
			return order < 0, true
		case "<=":
			return order <= 0, true
		}
		return false, false
	}
	if operator == "==" {
		return entry == filter, true
	}
	entryString, entryIsString := entry.(string)
	filterString, filterIsString := filter.(string)
	if entryIsString && filterIsString {
		order := strings.Compare(entryString, filterString)
		switch operator {
		case ">":
			return order > 0, true
		case ">=":
			return order >= 0, true
		case "<":
			return order < 0, true
		case "<=":
			return order <= 0, true
		}
		return false, false
	}
	// Mixed types never satisfy a range comparison, with no coercion.
	return false, true
}

func equalIndexScalar(a, b any) bool {
	aNumber, aIsNumber := a.(json.Number)
	bNumber, bIsNumber := b.(json.Number)
	if aIsNumber || bIsNumber {
		if !aIsNumber || !bIsNumber {
			return false
		}
		order, ok := compareJSONNumbers(aNumber, bNumber)
		return ok && order == 0
	}
	return a == b
}

// compareJSONNumbers compares exactly. Plain integers take a fast path;
// anything else goes through big.Rat, with a guard on the decimal exponent
// so a value such as 1e999999999 cannot force a huge allocation during
// candidate selection. Guarded values abandon narrowing and scan instead.
func compareJSONNumbers(a, b json.Number) (int, bool) {
	if left, err := strconv.ParseInt(string(a), 10, 64); err == nil {
		if right, err := strconv.ParseInt(string(b), 10, 64); err == nil {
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
	left, ok := parseIndexNumber(a)
	if !ok {
		return 0, false
	}
	right, ok := parseIndexNumber(b)
	if !ok {
		return 0, false
	}
	return left.Cmp(right), true
}

func parseIndexNumber(number json.Number) (*big.Rat, bool) {
	text := string(number)
	if index := strings.IndexAny(text, "eE"); index >= 0 {
		exponent, err := strconv.Atoi(text[index+1:])
		if err != nil || exponent > 10_000 || exponent < -10_000 {
			return nil, false
		}
	}
	value, ok := new(big.Rat).SetString(text)
	return value, ok
}

// decodeIndexScalar decodes a stored entry value. Catalog validation has
// already proven every entry is a scalar inside the size limits.
func decodeIndexScalar(raw json.RawMessage) (any, bool) {
	if len(raw) == 0 {
		return nil, false
	}
	switch raw[0] {
	case '"':
		var value string
		if err := json.Unmarshal(raw, &value); err != nil {
			return nil, false
		}
		return value, true
	case 't':
		if string(raw) == "true" {
			return true, true
		}
	case 'f':
		if string(raw) == "false" {
			return false, true
		}
	case 'n':
		if string(raw) == "null" {
			return nil, true
		}
	default:
		if json.Valid(raw) {
			return json.Number(raw), true
		}
	}
	return nil, false
}
