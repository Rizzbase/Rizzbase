package core

import (
	"bytes"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"rizzbase/engine/storage"
	"sort"
	"strings"
)

// Filter compares a dot-separated object field with a JSON value.
type Filter struct {
	Field    string          `json:"field"`
	Operator string          `json:"operator"`
	Value    json.RawMessage `json:"value"`
}

// QueryOptions combines filters with AND. Nil Limit means unlimited.
type QueryOptions struct {
	Where   []Filter `json:"where,omitempty"`
	OrderBy *OrderBy `json:"orderBy,omitempty"`
	Limit   *int     `json:"limit,omitempty"`
	Cursor  string   `json:"cursor,omitempty"`
}

// OrderBy sorts matching Yaps by a JSON number or string field.
type OrderBy struct {
	Field     string `json:"field"`
	Direction string `json:"direction"`
}

type QueryPage struct {
	Yaps       []Yap  `json:"yaps"`
	NextCursor string `json:"nextCursor"`
}

var ErrInvalidCursor = errors.New("invalid or expired query cursor")

// QueryYaps filters and sorts a snapshot without changing the file.
// Missing fields never match, including !=. Ordering comparisons are only
// defined between two numbers or two strings, with no type coercion. Missing
// and unsupported values sort last; equal values retain Yap-ID order.
func QueryYaps(path, passphrase, lobbyID string, options QueryOptions) ([]Yap, error) {
	page, err := QueryYapPage(path, passphrase, lobbyID, options)
	return page.Yaps, err
}

func QueryYapPage(path, passphrase, lobbyID string, options QueryOptions) (QueryPage, error) {
	if options.Limit != nil && *options.Limit < 0 {
		return QueryPage{}, errors.New("query limit must be non-negative")
	}
	if options.OrderBy != nil {
		if strings.TrimSpace(options.OrderBy.Field) == "" {
			return QueryPage{}, errors.New("orderBy field must not be empty")
		}
		for _, part := range strings.Split(options.OrderBy.Field, ".") {
			if strings.TrimSpace(part) == "" {
				return QueryPage{}, errors.New("orderBy field must have non-empty path segments")
			}
		}
		if options.OrderBy.Direction != "asc" && options.OrderBy.Direction != "desc" {
			return QueryPage{}, errors.New("orderBy direction must be asc or desc")
		}
	}
	values := make([]any, len(options.Where))
	for i, filter := range options.Where {
		for _, part := range strings.Split(filter.Field, ".") {
			if strings.TrimSpace(part) == "" {
				return QueryPage{}, errors.New("query field must have non-empty path segments")
			}
		}
		switch filter.Operator {
		case "==", "!=", ">", ">=", "<", "<=":
		default:
			return QueryPage{}, fmt.Errorf("invalid query operator %q; use ==, !=, >, >=, <, or <=", filter.Operator)
		}
		value, err := decodeValue(filter.Value)
		if err != nil {
			return QueryPage{}, errors.New("query filter requires valid JSON value")
		}
		values[i] = value
	}
	var cursor queryCursor
	if options.Cursor != "" {
		var err error
		cursor, err = decodeCursor(options.Cursor, path, lobbyID, options)
		if err != nil {
			return QueryPage{}, err
		}
	}
	info, err := os.Stat(path)
	if err != nil {
		return QueryPage{}, err
	}
	if !info.IsDir() {
		return queryV1SnapshotYapPage(path, passphrase, lobbyID, options, values, cursor)
	}
	runQuery := func(plan *indexCandidatePlan) (QueryPage, error) {
		return queryPagedYapPage(path, passphrase, lobbyID, options, values, cursor, plan)
	}
	catalog, fingerprint, foundCatalog, err := loadCurrentIndexCatalog(path, passphrase)
	if err != nil {
		return QueryPage{}, err
	}
	if !foundCatalog || catalog == nil || !catalog.Ready {
		return runQuery(nil)
	}
	plan := makeIndexCandidatePlan(catalog, lobbyID, options, values)
	for attempt := 0; attempt < 3; attempt++ {
		page, err := runQuery(plan)
		if err != nil {
			return QueryPage{}, err
		}
		current, err := storage.SnapshotFingerprint(path)
		if err != nil {
			clearQueryPage(page)
			return QueryPage{}, err
		}
		if current == fingerprint {
			return page, nil
		}
		clearQueryPage(page)
		catalog, fingerprint, foundCatalog, err = loadCurrentIndexCatalog(path, passphrase)
		if err != nil {
			return QueryPage{}, err
		}
		if !foundCatalog || catalog == nil || !catalog.Ready {
			return runQuery(nil)
		}
		plan = makeIndexCandidatePlan(catalog, lobbyID, options, values)
	}
	return QueryPage{}, errors.New("Project changed repeatedly during indexed query")
}

// queryV1SnapshotYapPage reads the project exactly once. The catalog is
// trusted only when its snapshot fingerprint equals the hash of the exact
// encoded bytes decrypted here, so no before or after hash pass and no
// second KDF are needed: the sidecar shares the project salt and key.
// With a candidate plan, only candidate documents are copied out of the
// plaintext; anything unprovable falls back to decoding the full project.
// A stale catalog is rebuilt from this snapshot and persisted only under
// the project lock, matching loadCurrentIndexCatalog behaviour.
func queryV1SnapshotYapPage(
	path, passphrase, lobbyID string,
	options QueryOptions,
	values []any,
	cursor queryCursor,
) (QueryPage, error) {
	if !validID(lobbyID) {
		return QueryPage{}, errors.New("invalid lobby ID")
	}
	_, sidecarErr := os.Lstat(indexSidecarPath(path))
	hasSidecar := sidecarErr == nil
	type envelopeResult struct {
		envelope []byte
		found    bool
		err      error
	}
	envelopeDone := make(chan envelopeResult, 1)
	if hasSidecar {
		go func() {
			envelope, found, err := readIndexCatalogEnvelope(path)
			envelopeDone <- envelopeResult{envelope, found, err}
		}()
	}
	snapshot, err := storage.ReadSnapshot(path, passphrase, hasSidecar)
	if err != nil && hasSidecar {
		result := <-envelopeDone
		clear(result.envelope)
	}
	if err != nil {
		return QueryPage{}, err
	}
	defer clear(snapshot.Plaintext)
	defer clear(snapshot.Key)
	defer clear(snapshot.Salt)

	fullScan := func() (QueryPage, error) {
		project, err := decodeProject(snapshot.Plaintext)
		if err != nil {
			return QueryPage{}, err
		}
		if hasProjectSyncConflictForLobby(project.Sync, lobbyID) {
			return QueryPage{}, ErrProjectSyncConflict
		}
		lobby, exists := project.Lobbies[lobbyID]
		if !exists {
			return QueryPage{}, ErrLobbyNotFound
		}
		yaps := make([]Yap, 0, len(lobby.Yaps))
		for id, data := range lobby.Yaps {
			yaps = append(yaps, Yap{ID: id, Data: append(json.RawMessage(nil), data...)})
		}
		sort.Slice(yaps, func(i, j int) bool { return yaps[i].ID < yaps[j].ID })
		return queryV1YapPage(path, lobbyID, options, values, cursor, nil, yaps, true)
	}
	if !hasSidecar {
		return fullScan()
	}
	envelopeResultValue := <-envelopeDone
	if envelopeResultValue.err != nil || !envelopeResultValue.found {
		if envelopeResultValue.err != nil {
			return QueryPage{}, envelopeResultValue.err
		}
		return fullScan()
	}
	catalog, found, err := decodeIndexCatalogEnvelope(envelopeResultValue.envelope, passphrase, snapshot.Key, snapshot.Salt)
	if err != nil {
		return QueryPage{}, err
	}
	if !found || catalog == nil {
		return fullScan()
	}
	if catalog.Snapshot != snapshot.Fingerprint {
		project, err := decodeProject(snapshot.Plaintext)
		if err != nil {
			return QueryPage{}, err
		}
		rebuilt, buildErr := buildIndexCatalog(project, indexDefinitions(catalog), snapshot.Fingerprint)
		if errors.Is(buildErr, ErrIndexLimit) {
			rebuilt = disabledIndexCatalog(indexDefinitions(catalog), snapshot.Fingerprint)
		} else if buildErr != nil {
			return QueryPage{}, buildErr
		}
		catalog = rebuilt
		if release, lockErr := storage.AcquireProjectLock(path, 0); lockErr == nil {
			if current, fpErr := storage.SnapshotFingerprint(path); fpErr == nil && current == snapshot.Fingerprint {
				writeErr := writeIndexCatalog(path, passphrase, catalog)
				releaseErr := release()
				if err := errors.Join(writeErr, releaseErr); err != nil {
					return QueryPage{}, err
				}
			} else {
				_ = release()
			}
		} else if !errors.Is(lockErr, storage.ErrBusy) {
			return QueryPage{}, lockErr
		}
	}
	if !catalog.Ready {
		return fullScan()
	}
	plan := makeIndexCandidatePlan(catalog, lobbyID, options, values)
	if plan == nil {
		return fullScan()
	}
	keep := func(id string) bool {
		return plan.allows(id) || (options.Cursor != "" && id == cursor.ID)
	}
	yaps, foundLobby, fallback, err := extractCandidateYaps(snapshot.Plaintext, lobbyID, keep)
	if err != nil {
		return QueryPage{}, err
	}
	if fallback {
		return fullScan()
	}
	if !foundLobby {
		return QueryPage{}, ErrLobbyNotFound
	}
	page, err := queryV1YapPage(path, lobbyID, options, values, cursor, plan, yaps, false)
	if errors.Is(err, errIndexCandidateMismatch) {
		return fullScan()
	}
	return page, err
}

// extractCandidateYaps copies only kept Yap documents out of a V1 project
// plaintext with a byte scanner, avoiding a full project decode and the
// token allocations of a streaming decoder. Any shape it cannot prove
// equivalent to decodeProject reports fallback, and the caller scans fully.
func extractCandidateYaps(data []byte, lobbyID string, keep func(string) bool) ([]Yap, bool, bool, error) {
	if !json.Valid(data) {
		return nil, false, true, nil
	}
	var yaps []Yap
	found := false
	fallback := false
	seenTop := map[string]struct{}{}
	err := iterateJSONObject(data, func(key string, value []byte) error {
		if _, dup := seenTop[key]; dup {
			fallback = true
			return nil
		}
		seenTop[key] = struct{}{}
		switch key {
		case "version":
			var version int
			if json.Unmarshal(value, &version) != nil || version != 1 {
				fallback = true
			}
		case "projectId":
			var id string
			if json.Unmarshal(value, &id) != nil || (id != "" && !validID(id)) {
				fallback = true
			}
		case "name":
			var name string
			if json.Unmarshal(value, &name) != nil || strings.TrimSpace(name) == "" || len(name) > 256 {
				fallback = true
			}
		case "createdAt":
			var created string
			if json.Unmarshal(value, &created) != nil || created == "" {
				fallback = true
			}
		case "events":
			// Event validation stays with the full scan when present.
			if string(value) != "[]" && string(value) != "null" {
				fallback = true
			}
		case "sync":
			if string(value) != "null" {
				fallback = true
			}
		case "lobbies":
			seenLobby := map[string]struct{}{}
			return iterateJSONObject(value, func(id string, lobbyValue []byte) error {
				if _, dup := seenLobby[id]; dup || !validID(id) {
					fallback = true
					return nil
				}
				seenLobby[id] = struct{}{}
				if id != lobbyID {
					return nil
				}
				found = true
				seenField := map[string]struct{}{}
				var lobbyIDValue, lobbyName, lobbyCreated string
				return iterateJSONObject(lobbyValue, func(field string, fieldValue []byte) error {
					if _, dup := seenField[field]; dup {
						fallback = true
						return nil
					}
					seenField[field] = struct{}{}
					switch field {
					case "id":
						_ = json.Unmarshal(fieldValue, &lobbyIDValue)
					case "name":
						_ = json.Unmarshal(fieldValue, &lobbyName)
					case "createdAt":
						_ = json.Unmarshal(fieldValue, &lobbyCreated)
					case "yaps":
						if string(fieldValue) == "null" {
							return nil
						}
						previousYapID := ""
						return iterateJSONObject(fieldValue, func(yapID string, yapValue []byte) error {
							// Engine written projects have Yap IDs in
							// canonical order. Anything else falls back
							// to the full decode, which also handles
							// duplicate keys exactly as before.
							if yapID <= previousYapID || !validID(yapID) {
								fallback = true
								return nil
							}
							previousYapID = yapID
							if keep(yapID) {
								yaps = append(yaps, Yap{ID: yapID, Data: append(json.RawMessage(nil), yapValue...)})
							}
							return nil
						})
					default:
						fallback = true
					}
					if lobbyIDValue != "" && lobbyIDValue != lobbyID {
						fallback = true
					}
					_ = lobbyName
					_ = lobbyCreated
					return nil
				})
			})
		default:
			fallback = true
		}
		return nil
	})
	if err != nil {
		return nil, false, true, nil
	}
	if _, ok := seenTop["version"]; !ok {
		fallback = true
	}
	if _, ok := seenTop["name"]; !ok {
		fallback = true
	}
	if _, ok := seenTop["createdAt"]; !ok {
		fallback = true
	}
	sort.Slice(yaps, func(i, j int) bool { return yaps[i].ID < yaps[j].ID })
	return yaps, found, fallback, nil
}

func iterateJSONObject(data []byte, visit func(key string, value []byte) error) error {
	start := skipJSONWhitespace(data, 0)
	if start >= len(data) || data[start] != '{' {
		return errors.New("expected JSON object")
	}
	position := start + 1
	for {
		position = skipJSONWhitespace(data, position)
		if position < len(data) && data[position] == '}' {
			return nil
		}
		keyEnd, err := jsonStringEnd(data, position)
		if err != nil {
			return err
		}
		rawKey := data[position:keyEnd]
		key := string(rawKey[1 : len(rawKey)-1])
		if bytes.IndexByte(rawKey, '\\') >= 0 {
			if err := json.Unmarshal(rawKey, &key); err != nil {
				return err
			}
		}
		position = skipJSONWhitespace(data, keyEnd)
		if position >= len(data) || data[position] != ':' {
			return errors.New("expected JSON colon")
		}
		valueStart := skipJSONWhitespace(data, position+1)
		valueEnd, err := jsonValueEnd(data, valueStart)
		if err != nil {
			return err
		}
		if err := visit(key, data[valueStart:valueEnd]); err != nil {
			return err
		}
		position = skipJSONWhitespace(data, valueEnd)
		if position < len(data) && data[position] == '}' {
			return nil
		}
		if position >= len(data) || data[position] != ',' {
			return errors.New("expected JSON comma")
		}
		position++
	}
}

func clearQueryPage(page QueryPage) {
	for i := range page.Yaps {
		clear(page.Yaps[i].Data)
	}
}

func queryV1YapPage(
	path, lobbyID string,
	options QueryOptions,
	values []any,
	cursor queryCursor,
	plan *indexCandidatePlan,
	yaps []Yap,
	completeSet bool,
) (QueryPage, error) {
	var err error
	if plan != nil {
		// A candidate ID with no document proves the index does not
		// describe this snapshot. Yaps are ID sorted, so each candidate
		// is checked by binary search before any narrowing is trusted.
		for yapID := range plan.expected {
			index := sort.Search(len(yaps), func(i int) bool { return yaps[i].ID >= yapID })
			if index >= len(yaps) || yaps[index].ID != yapID {
				if !completeSet {
					return QueryPage{}, errIndexCandidateMismatch
				}
				plan = nil
				break
			}
		}
	}
	evaluate := func(plan *indexCandidatePlan) ([]Yap, map[string]orderedValue, bool, error) {
		result := make([]Yap, 0)
		orderValues := make(map[string]orderedValue)
		exhausted := true
		for _, yap := range yaps {
			if options.Cursor == "" && options.OrderBy == nil && options.Limit != nil && len(result) > *options.Limit {
				exhausted = false
				break
			}
			candidate := plan.allows(yap.ID)
			isCursor := options.Cursor != "" && yap.ID == cursor.ID
			if !candidate && !isCursor {
				continue
			}
			document, err := decodeValue(yap.Data)
			if err != nil {
				return nil, nil, false, err
			}
			if plan != nil && candidate {
				plan.markSeen(yap.ID)
				value, exists := fieldValue(document, plan.field)
				if !plan.verify(yap.ID, value, exists) {
					return nil, nil, false, errIndexCandidateMismatch
				}
			}
			matches := true
			for i, filter := range options.Where {
				value, exists := fieldValue(document, filter.Field)
				if !exists || !compare(value, filter.Operator, values[i]) {
					matches = false
					break
				}
			}
			if matches && !candidate {
				// The cursor document matches but the index excluded
				// it, so the index cannot be trusted for this query.
				return nil, nil, false, errIndexCandidateMismatch
			}
			if matches {
				result = append(result, yap)
				if options.OrderBy != nil {
					value, exists := fieldValue(document, options.OrderBy.Field)
					class, comparable := orderValue(value, exists)
					orderValues[yap.ID] = orderedValue{class: class, value: comparable}
				}
			}
		}
		return result, orderValues, exhausted, nil
	}
	result, orderValues, exhausted, err := evaluate(plan)
	if errors.Is(err, errIndexCandidateMismatch) || (err == nil && exhausted && !plan.complete()) {
		if !completeSet {
			return QueryPage{}, errIndexCandidateMismatch
		}
		result, orderValues, _, err = evaluate(nil)
	}
	if err != nil {
		return QueryPage{}, err
	}
	if options.OrderBy != nil {
		orderBy := options.OrderBy
		sort.Slice(result, func(i, j int) bool {
			left := orderValues[result[i].ID]
			right := orderValues[result[j].ID]
			if left.class != right.class {
				return left.class < right.class
			}
			if left.class == 2 {
				return result[i].ID < result[j].ID
			}
			comparison := compareOrder(left.value, right.value)
			if orderBy.Direction == "desc" {
				if comparison != 0 {
					return comparison > 0
				}
				return result[i].ID < result[j].ID
			}
			if comparison == 0 {
				return result[i].ID < result[j].ID
			}
			return comparison < 0
		})
	}
	if options.Cursor != "" {
		cursorIndex := -1
		for i := range result {
			if result[i].ID == cursor.ID {
				cursorIndex = i
				break
			}
		}
		if cursorIndex < 0 {
			return QueryPage{}, ErrInvalidCursor
		}
		result = result[cursorIndex+1:]
	}
	page := QueryPage{Yaps: result, NextCursor: ""}
	if options.Limit != nil && len(result) > *options.Limit {
		page.Yaps = result[:*options.Limit]
		if *options.Limit > 0 {
			page.NextCursor, err = encodeCursor(page.Yaps[len(page.Yaps)-1].ID, path, lobbyID, options)
			if err != nil {
				return QueryPage{}, err
			}
		}
	} else if options.Limit != nil {
		page.Yaps = result
	}
	return page, nil
}

type queryCursor struct {
	Version   int    `json:"v"`
	QueryHash string `json:"q"`
	ID        string `json:"id"`
}

func encodeCursor(id, path, lobbyID string, options QueryOptions) (string, error) {
	absolutePath, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	query, err := json.Marshal(struct {
		Version int      `json:"version"`
		Path    string   `json:"path"`
		LobbyID string   `json:"lobbyId"`
		Where   []Filter `json:"where,omitempty"`
		OrderBy *OrderBy `json:"orderBy,omitempty"`
	}{Version: 1, Path: filepath.Clean(absolutePath), LobbyID: lobbyID, Where: options.Where, OrderBy: options.OrderBy})
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(query)
	token, err := json.Marshal(queryCursor{Version: 1, QueryHash: hex.EncodeToString(hash[:]), ID: id})
	if err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(token), nil
}

func decodeCursor(token, path, lobbyID string, options QueryOptions) (queryCursor, error) {
	if len(token) > 4096 {
		return queryCursor{}, ErrInvalidCursor
	}
	data, err := base64.RawURLEncoding.DecodeString(token)
	if err != nil {
		return queryCursor{}, ErrInvalidCursor
	}
	var cursor queryCursor
	if err := json.Unmarshal(data, &cursor); err != nil || cursor.Version != 1 || cursor.ID == "" || cursor.QueryHash == "" {
		return queryCursor{}, ErrInvalidCursor
	}
	expected, err := encodeCursor(cursor.ID, path, lobbyID, options)
	if err != nil {
		return queryCursor{}, err
	}
	expectedData, err := base64.RawURLEncoding.DecodeString(expected)
	if err != nil {
		return queryCursor{}, err
	}
	var expectedCursor queryCursor
	if err := json.Unmarshal(expectedData, &expectedCursor); err != nil || cursor.QueryHash != expectedCursor.QueryHash {
		return queryCursor{}, ErrInvalidCursor
	}
	return cursor, nil
}

type orderedValue struct {
	class int
	value any
}

func orderValue(value any, exists bool) (int, any) {
	if !exists {
		return 2, nil
	}
	switch value.(type) {
	case json.Number:
		return 0, value
	case string:
		return 1, value
	default:
		return 2, nil
	}
}

func compareOrder(a, b any) int {
	switch left := a.(type) {
	case json.Number:
		right, ok := b.(json.Number)
		if !ok {
			return 0
		}
		order, ok := compareJSONNumbers(left, right)
		if !ok {
			return 0
		}
		return order
	case string:
		right, ok := b.(string)
		if !ok {
			return 0
		}
		return strings.Compare(left, right)
	default:
		return 0
	}
}

func decodeValue(data []byte) (any, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	var value any
	err := decoder.Decode(&value)
	return value, err
}

func fieldValue(value any, field string) (any, bool) {
	for _, segment := range strings.Split(field, ".") {
		object, ok := value.(map[string]any)
		if !ok {
			return nil, false
		}
		value, ok = object[segment]
		if !ok {
			return nil, false
		}
	}
	return value, true
}

func compare(a any, operator string, b any) bool {
	if operator == "==" {
		return equalJSON(a, b)
	}
	if operator == "!=" {
		return !equalJSON(a, b)
	}
	var order int
	switch left := a.(type) {
	case json.Number:
		right, ok := b.(json.Number)
		if !ok {
			return false
		}
		fast, ok := compareJSONNumbers(left, right)
		if ok {
			order = fast
		} else {
			l, lok := new(big.Rat).SetString(string(left))
			r, rok := new(big.Rat).SetString(string(right))
			if !lok || !rok {
				return false
			}
			order = l.Cmp(r)
		}
	case string:
		right, ok := b.(string)
		if !ok {
			return false
		}
		order = strings.Compare(left, right)
	default:
		return false
	}
	switch operator {
	case ">":
		return order > 0
	case ">=":
		return order >= 0
	case "<":
		return order < 0
	case "<=":
		return order <= 0
	}
	return false
}

func equalJSON(a, b any) bool {
	switch left := a.(type) {
	case json.Number:
		right, ok := b.(json.Number)
		if !ok {
			return false
		}
		order, ok := compareJSONNumbers(left, right)
		if ok {
			return order == 0
		}
		return compare(a, ">=", b) && compare(a, "<=", b)
	case map[string]any:
		right, ok := b.(map[string]any)
		if !ok || len(left) != len(right) {
			return false
		}
		for key, value := range left {
			other, exists := right[key]
			if !exists || !equalJSON(value, other) {
				return false
			}
		}
		return true
	case []any:
		right, ok := b.([]any)
		if !ok || len(left) != len(right) {
			return false
		}
		for i, value := range left {
			if !equalJSON(value, right[i]) {
				return false
			}
		}
		return true
	default:
		return a == b
	}
}
