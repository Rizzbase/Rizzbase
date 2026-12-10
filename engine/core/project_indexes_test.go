package core

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"rizzbase/engine/storage"
)

func TestProjectIndexesPersistUpdateAndQuery(t *testing.T) {
	for _, paged := range []bool{false, true} {
		t.Run(map[bool]string{false: "v1", true: "v2"}[paged], func(t *testing.T) {
			path, passphrase, lobbyID := createIndexedTestProject(t, paged)
			if err := CreateProjectIndex(path, passphrase, "status", "meta.status"); err != nil {
				t.Fatal(err)
			}
			indexes, err := ListProjectIndexes(path, passphrase)
			if err != nil || len(indexes) != 1 || indexes[0] != (IndexDefinition{Name: "status", FieldPath: "meta.status"}) {
				t.Fatalf("ListProjectIndexes() = %+v, %v", indexes, err)
			}

			page, err := QueryYapPage(path, passphrase, lobbyID, QueryOptions{
				Where:   []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(`"open"`)}},
				OrderBy: &OrderBy{Field: "meta.rank", Direction: "asc"},
			})
			if err != nil || len(page.Yaps) != 3 ||
				page.Yaps[0].ID != "second" || page.Yaps[1].ID != "third" || page.Yaps[2].ID != "first" {
				t.Fatalf("indexed query = %+v, %v", page, err)
			}

			if err := ApplyProjectBatch(path, passphrase, []BatchMutation{
				{Operation: "yap.update", LobbyID: lobbyID, YapID: "first", Data: json.RawMessage(`{"meta":{"status":"closed","rank":9}}`)},
				{Operation: "yap.delete", LobbyID: lobbyID, YapID: "third"},
			}); err != nil {
				t.Fatal(err)
			}
			page, err = QueryYapPage(path, passphrase, lobbyID, QueryOptions{
				Where: []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(`"open"`)}},
			})
			if err != nil || len(page.Yaps) != 1 || page.Yaps[0].ID != "second" {
				t.Fatalf("post-batch indexed query = %+v, %v", page, err)
			}

			project, err := OpenProject(path, passphrase)
			if err != nil || len(project.Lobbies[lobbyID].Yaps) != 2 {
				t.Fatalf("index metadata changed Project payload: project=%+v err=%v", project, err)
			}
			sidecar := indexSidecarPath(path)
			encoded, err := os.ReadFile(sidecar)
			if err != nil {
				t.Fatal(err)
			}
			if string(encoded) == "" || containsBytes(encoded, []byte("open")) || containsBytes(encoded, []byte(passphrase)) {
				t.Fatal("index sidecar is empty or exposes plaintext")
			}
		})
	}
}

func TestIndexCatalogRebuildsAfterLegacyWriterAndRejectsCorruption(t *testing.T) {
	path, passphrase, lobbyID := createIndexedTestProject(t, false)
	if err := CreateProjectIndex(path, passphrase, "status", "meta.status"); err != nil {
		t.Fatal(err)
	}
	before, err := storage.SnapshotFingerprint(path)
	if err != nil {
		t.Fatal(err)
	}

	err = storage.Modify(path, passphrase, func(data []byte) ([]byte, error) {
		project, err := decodeProject(data)
		if err != nil {
			return nil, err
		}
		lobby := project.Lobbies[lobbyID]
		lobby.Yaps["first"] = json.RawMessage(`{"meta":{"status":"legacy","rank":1}}`)
		project.Lobbies[lobbyID] = lobby
		return marshalProject(project)
	})
	if err != nil {
		t.Fatal(err)
	}
	page, err := QueryYapPage(path, passphrase, lobbyID, QueryOptions{
		Where: []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(`"legacy"`)}},
	})
	if err != nil || len(page.Yaps) != 1 || page.Yaps[0].ID != "first" {
		t.Fatalf("query after legacy write = %+v, %v", page, err)
	}
	after, err := storage.SnapshotFingerprint(path)
	if err != nil || before == after {
		t.Fatalf("snapshot fingerprint did not change: %q %q %v", before, after, err)
	}
	catalog, found, err := readIndexCatalog(path, passphrase)
	if err != nil || !found || catalog.Snapshot != after {
		t.Fatalf("legacy write did not rebuild the sidecar: found=%v catalog=%+v err=%v", found, catalog, err)
	}

	if err := os.WriteFile(indexSidecarPath(path), []byte("corrupt"), 0600); err != nil {
		t.Fatal(err)
	}
	if _, err := ListProjectIndexes(path, passphrase); err == nil {
		t.Fatal("corrupt index sidecar was silently ignored")
	}
	if _, err := QueryYapPage(path, passphrase, lobbyID, QueryOptions{}); err == nil {
		t.Fatal("query silently ignored a corrupt index sidecar")
	}
	if err := CreateYap(path, passphrase, lobbyID, "new", map[string]any{"meta": map[string]any{"status": "open"}}); err == nil {
		t.Fatal("write silently ignored a corrupt index sidecar")
	}
}

// A stale sidecar rebuild on the read path must not write its temporary
// file outside the project lock, where cleanup under the lock could remove
// it mid write. While the lock is held it serves the rebuilt catalog from
// memory and leaves the stale sidecar untouched.
func TestIndexRebuildDoesNotWriteSidecarWhileProjectLocked(t *testing.T) {
	path, passphrase, lobbyID := createIndexedTestProject(t, false)
	if err := CreateProjectIndex(path, passphrase, "status", "meta.status"); err != nil {
		t.Fatal(err)
	}
	if err := storage.Modify(path, passphrase, func(data []byte) ([]byte, error) {
		project, err := decodeProject(data)
		if err != nil {
			return nil, err
		}
		lobby := project.Lobbies[lobbyID]
		lobby.Yaps["first"] = json.RawMessage(`{"meta":{"status":"legacy","rank":1}}`)
		project.Lobbies[lobbyID] = lobby
		return marshalProject(project)
	}); err != nil {
		t.Fatal(err)
	}
	stale, err := os.ReadFile(indexSidecarPath(path))
	if err != nil {
		t.Fatal(err)
	}
	release, err := storage.AcquireProjectLock(path, 0)
	if err != nil {
		t.Fatal(err)
	}
	page, err := QueryYapPage(path, passphrase, lobbyID, QueryOptions{
		Where: []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(`"legacy"`)}},
	})
	if err != nil || len(page.Yaps) != 1 || page.Yaps[0].ID != "first" {
		t.Fatalf("query while locked = %+v, %v", page, err)
	}
	current, err := os.ReadFile(indexSidecarPath(path))
	if err != nil {
		t.Fatal(err)
	}
	if string(current) != string(stale) {
		t.Fatal("sidecar was rewritten while the project lock was held")
	}
	if err := release(); err != nil {
		t.Fatal(err)
	}
	if _, err := ListProjectIndexes(path, passphrase); err != nil {
		t.Fatal(err)
	}
	fingerprint, err := storage.SnapshotFingerprint(path)
	if err != nil {
		t.Fatal(err)
	}
	catalog, found, err := readIndexCatalog(path, passphrase)
	if err != nil || !found || catalog.Snapshot != fingerprint {
		t.Fatalf("sidecar was not persisted after lock release: found=%v catalog=%+v err=%v", found, catalog, err)
	}
}

func TestIndexValidationAndDrop(t *testing.T) {
	path, passphrase, _ := createIndexedTestProject(t, false)
	for _, definition := range []IndexDefinition{
		{Name: "", FieldPath: "x"},
		{Name: "two words", FieldPath: "x"},
		{Name: "valid", FieldPath: "a..b"},
		{Name: "valid", FieldPath: "a.b.c.d.e.f.g.h.i"},
	} {
		if err := CreateProjectIndex(path, passphrase, definition.Name, definition.FieldPath); err == nil {
			t.Fatalf("accepted invalid index definition %+v", definition)
		}
	}
	if err := CreateProjectIndex(path, passphrase, "status", "meta.status"); err != nil {
		t.Fatal(err)
	}
	if err := DropProjectIndex(path, passphrase, "missing"); !errors.Is(err, ErrIndexNotFound) {
		t.Fatalf("DropProjectIndex(missing) = %v", err)
	}
	if err := DropProjectIndex(path, passphrase, "status"); err != nil {
		t.Fatal(err)
	}
	indexes, err := ListProjectIndexes(path, passphrase)
	if err != nil || len(indexes) != 0 {
		t.Fatalf("indexes after drop = %+v, %v", indexes, err)
	}
}

func createIndexedTestProject(t *testing.T, paged bool) (string, string, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "indexed.rizz")
	passphrase := "index-test-passphrase"
	var err error
	if paged {
		_, err = CreateProjectPaged(path, "index test", passphrase)
	} else {
		_, err = CreateProject(path, "index test", passphrase)
	}
	if err != nil {
		t.Fatal(err)
	}
	lobby, err := CreateLobby(path, passphrase, "general")
	if err != nil {
		t.Fatal(err)
	}
	for _, yap := range []YapInput{
		{ID: "first", Data: json.RawMessage(`{"meta":{"status":"open","rank":3}}`)},
		{ID: "second", Data: json.RawMessage(`{"meta":{"status":"open","rank":1}}`)},
		{ID: "third", Data: json.RawMessage(`{"meta":{"status":"open","rank":2}}`)},
	} {
		if err := CreateYap(path, passphrase, lobby.ID, yap.ID, yap.Data); err != nil {
			t.Fatal(err)
		}
	}
	return path, passphrase, lobby.ID
}

func containsBytes(haystack, needle []byte) bool {
	for i := 0; i+len(needle) <= len(haystack); i++ {
		match := true
		for j := range needle {
			if haystack[i+j] != needle[j] {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

// Candidate narrowing must return exactly what a scan returns: same Yaps in
// the same order with the same cursor, across operators, missing fields,
// non-scalar values, mutation, drop and rebuild, on both storage formats.
func TestIndexedQueryMatchesScan(t *testing.T) {
	for _, paged := range []bool{false, true} {
		t.Run(map[bool]string{false: "v1", true: "v2"}[paged], func(t *testing.T) {
			path, passphrase, lobbyID := createCandidateTestProject(t, paged)
			queries := candidateTestQueries()

			scan := runCandidateQueries(t, path, passphrase, lobbyID, queries)
			scanWalk := walkCandidatePages(t, path, passphrase, lobbyID)

			createCandidateIndexes(t, path, passphrase)
			assertCandidatePlans(t, path, passphrase, lobbyID)
			assertPagesEqual(t, "indexed", runCandidateQueries(t, path, passphrase, lobbyID, queries), scan)
			assertPagesEqual(t, "indexed walk", walkCandidatePages(t, path, passphrase, lobbyID), scanWalk)

			// Mutation through the normal write path rebuilds the sidecar.
			if err := UpdateYap(path, passphrase, lobbyID, "a", json.RawMessage(
				`{"score":7,"group":"beta","active":true,"note":null,"meta":{"status":"open","rank":3},"tags":["x"],"big":"small"}`,
			)); err != nil {
				t.Fatal(err)
			}
			if err := DeleteYap(path, passphrase, lobbyID, "g"); err != nil {
				t.Fatal(err)
			}
			if err := CreateYap(path, passphrase, lobbyID, "i", json.RawMessage(
				`{"score":2,"group":"alpha","active":true,"meta":{"status":"open","rank":8}}`,
			)); err != nil {
				t.Fatal(err)
			}
			indexed := runCandidateQueries(t, path, passphrase, lobbyID, queries)
			indexedWalk := walkCandidatePages(t, path, passphrase, lobbyID)
			dropCandidateIndexes(t, path, passphrase)
			assertPagesEqual(t, "scan after mutation", runCandidateQueries(t, path, passphrase, lobbyID, queries), indexed)
			assertPagesEqual(t, "scan walk after mutation", walkCandidatePages(t, path, passphrase, lobbyID), indexedWalk)
			createCandidateIndexes(t, path, passphrase)
			assertPagesEqual(t, "rebuilt after mutation", runCandidateQueries(t, path, passphrase, lobbyID, queries), indexed)

			// A field that becomes non-scalar, and one that goes missing,
			// must fall back or exclude exactly as a scan does.
			if err := UpdateYap(path, passphrase, lobbyID, "b", json.RawMessage(
				`{"score":{"x":1},"group":"beta","active":false,"meta":{"status":"closed","rank":1},"tags":["y"],"big":"small"}`,
			)); err != nil {
				t.Fatal(err)
			}
			if err := UpdateYap(path, passphrase, lobbyID, "i", json.RawMessage(
				`{"group":"alpha","active":true,"meta":{"status":"open","rank":8}}`,
			)); err != nil {
				t.Fatal(err)
			}
			indexed = runCandidateQueries(t, path, passphrase, lobbyID, queries)
			dropCandidateIndexes(t, path, passphrase)
			assertPagesEqual(t, "scan after non-scalar mutation", runCandidateQueries(t, path, passphrase, lobbyID, queries), indexed)
			createCandidateIndexes(t, path, passphrase)
			assertPagesEqual(t, "rebuilt after non-scalar mutation", runCandidateQueries(t, path, passphrase, lobbyID, queries), indexed)

			// A writer that bypasses index maintenance leaves a stale
			// sidecar; the next query rebuilds it from the snapshot.
			if err := storage.Modify(path, passphrase, func(data []byte) ([]byte, error) {
				project, err := decodeProject(data)
				if err != nil {
					return nil, err
				}
				lobby := project.Lobbies[lobbyID]
				lobby.Yaps["a"] = json.RawMessage(
					`{"score":42,"group":"beta","active":true,"note":null,"meta":{"status":"open","rank":3},"tags":["x"],"big":"small"}`,
				)
				project.Lobbies[lobbyID] = lobby
				return marshalProject(project)
			}); err != nil {
				t.Fatal(err)
			}
			page, err := QueryYapPage(path, passphrase, lobbyID, QueryOptions{
				Where: []Filter{{Field: "score", Operator: "==", Value: json.RawMessage(`42`)}},
			})
			if err != nil || len(page.Yaps) != 1 || page.Yaps[0].ID != "a" {
				t.Fatalf("query after legacy write = %+v, %v", page, err)
			}
		})
	}
}

// An authenticated sidecar that contradicts the documents must never change
// results: verification failure, an absent candidate ID, and a matching
// cursor document excluded by the index all fall back to a scan.
func TestIndexedQueryFallsBackWhenSidecarContradictsDocuments(t *testing.T) {
	for _, paged := range []bool{false, true} {
		t.Run(map[bool]string{false: "v1", true: "v2"}[paged], func(t *testing.T) {
			path, passphrase, lobbyID := createIndexedTestProject(t, paged)
			if err := CreateProjectIndex(path, passphrase, "status", "meta.status"); err != nil {
				t.Fatal(err)
			}
			writeCatalog := func(entries []indexEntry) {
				t.Helper()
				fingerprint, err := storage.SnapshotFingerprint(path)
				if err != nil {
					t.Fatal(err)
				}
				catalog := &indexCatalog{
					Version: indexCatalogVersion, Snapshot: fingerprint, Ready: true,
					Indexes: []storedIndex{{
						Name: "status", FieldPath: "meta.status", Usable: true, Entries: entries,
					}},
				}
				if err := writeIndexCatalog(path, passphrase, catalog); err != nil {
					t.Fatal(err)
				}
			}
			entry := func(yapID, value string) indexEntry {
				return indexEntry{LobbyID: lobbyID, YapID: yapID, Value: json.RawMessage(value)}
			}
			query := func(value string) QueryPage {
				t.Helper()
				page, err := QueryYapPage(path, passphrase, lobbyID, QueryOptions{
					Where: []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(value)}},
				})
				if err != nil {
					t.Fatal(err)
				}
				return page
			}

			// Wrong indexed value for first, plus a candidate with no
			// document. Neither query may trust the plan.
			writeCatalog([]indexEntry{
				entry("first", `"closed"`), entry("second", `"open"`),
				entry("third", `"open"`), entry("ghost", `"open"`),
			})
			if page := query(`"closed"`); len(page.Yaps) != 0 {
				t.Fatalf("mismatched candidate matched: %+v", page)
			}
			if page := query(`"open"`); len(page.Yaps) != 3 {
				t.Fatalf("absent candidate changed results: %+v", page)
			}

			// The cursor document matches but the index omits it.
			writeCatalog([]indexEntry{entry("second", `"open"`), entry("third", `"open"`)})
			limit := 1
			options := QueryOptions{
				Where: []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(`"open"`)}},
				Limit: &limit,
			}
			cursor, err := encodeCursor("first", path, lobbyID, options)
			if err != nil {
				t.Fatal(err)
			}
			options.Cursor = cursor
			page, err := QueryYapPage(path, passphrase, lobbyID, options)
			if err != nil || len(page.Yaps) != 1 || page.Yaps[0].ID != "second" || page.NextCursor == "" {
				t.Fatalf("excluded cursor document = %+v, %v", page, err)
			}
		})
	}
}

func createCandidateTestProject(t *testing.T, paged bool) (string, string, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "candidates.rizz")
	passphrase := "candidate-test-passphrase"
	var err error
	if paged {
		_, err = CreateProjectPaged(path, "candidate test", passphrase)
	} else {
		_, err = CreateProject(path, "candidate test", passphrase)
	}
	if err != nil {
		t.Fatal(err)
	}
	lobby, err := CreateLobby(path, passphrase, "general")
	if err != nil {
		t.Fatal(err)
	}
	other, err := CreateLobby(path, passphrase, "other")
	if err != nil {
		t.Fatal(err)
	}
	if err := CreateYap(path, passphrase, other.ID, "a", json.RawMessage(`{"score":2,"group":"alpha"}`)); err != nil {
		t.Fatal(err)
	}
	big := strings.Repeat("x", MaxIndexScalarBytes+100)
	for _, yap := range []YapInput{
		{ID: "a", Data: json.RawMessage(`{"score":2,"group":"alpha","active":true,"note":null,"meta":{"status":"open","rank":3},"tags":["x"],"big":"small"}`)},
		{ID: "b", Data: json.RawMessage(`{"score":2.0,"group":"beta","active":false,"meta":{"status":"closed","rank":1},"tags":["y"],"big":"small"}`)},
		{ID: "c", Data: json.RawMessage(`{"score":5,"group":"alpha","active":true,"note":"hi","meta":{"status":"open","rank":2},"tags":["x","y"],"big":"` + big + `"}`)},
		{ID: "d", Data: json.RawMessage(`{"group":"gamma","active":true,"meta":{"status":"open","rank":4}}`)},
		{ID: "e", Data: json.RawMessage(`{"score":"alpha","group":"alpha","active":false,"note":null,"meta":{"rank":5}}`)},
		{ID: "f", Data: json.RawMessage(`null`)},
		{ID: "g", Data: json.RawMessage(`{"score":-1,"group":"beta","active":true,"note":null,"meta":{"status":"closed","rank":6},"tags":[],"big":"small"}`)},
		{ID: "h", Data: json.RawMessage(`{"score":9007199254740993,"group":"delta","active":false,"meta":{"status":"open","rank":7}}`)},
	} {
		if err := CreateYap(path, passphrase, lobby.ID, yap.ID, yap.Data); err != nil {
			t.Fatal(err)
		}
	}
	return path, passphrase, lobby.ID
}

var candidateIndexDefinitions = []IndexDefinition{
	{Name: "score", FieldPath: "score"},
	{Name: "group", FieldPath: "group"},
	{Name: "active", FieldPath: "active"},
	{Name: "note", FieldPath: "note"},
	{Name: "status", FieldPath: "meta.status"},
	{Name: "tags", FieldPath: "tags"},
	{Name: "big", FieldPath: "big"},
	{Name: "meta", FieldPath: "meta"},
}

func createCandidateIndexes(t *testing.T, path, passphrase string) {
	t.Helper()
	for _, definition := range candidateIndexDefinitions {
		if err := CreateProjectIndex(path, passphrase, definition.Name, definition.FieldPath); err != nil {
			t.Fatalf("CreateProjectIndex(%s): %v", definition.Name, err)
		}
	}
}

func dropCandidateIndexes(t *testing.T, path, passphrase string) {
	t.Helper()
	for _, definition := range candidateIndexDefinitions {
		if err := DropProjectIndex(path, passphrase, definition.Name); err != nil {
			t.Fatalf("DropProjectIndex(%s): %v", definition.Name, err)
		}
	}
}

func candidateTestQueries() []QueryOptions {
	filter := func(field, operator, value string) []Filter {
		return []Filter{{Field: field, Operator: operator, Value: json.RawMessage(value)}}
	}
	zero, one, two := 0, 1, 2
	return []QueryOptions{
		{},
		{Where: filter("score", "==", `2`)},
		{Where: filter("score", "==", `2.0`)},
		{Where: filter("score", "!=", `2`)},
		{Where: filter("score", ">", `2`)},
		{Where: filter("score", ">=", `2`)},
		{Where: filter("score", "<", `3`)},
		{Where: filter("score", "<=", `2`)},
		{Where: filter("score", "==", `"2"`)},
		{Where: filter("score", ">", `"alpha"`)},
		{Where: filter("score", "==", `9007199254740993`)},
		{Where: filter("score", ">", `9007199254740992`)},
		{Where: filter("group", "==", `"alpha"`)},
		{Where: filter("group", ">", `"alpha"`)},
		{Where: filter("group", "<=", `"beta"`)},
		{Where: filter("active", "==", `true`)},
		{Where: filter("active", "!=", `true`)},
		{Where: filter("active", ">", `false`)},
		{Where: filter("note", "==", `null`)},
		{Where: filter("note", "!=", `null`)},
		{Where: filter("missing", "==", `null`)},
		{Where: filter("missing", "!=", `null`)},
		{Where: filter("meta.status", "==", `"open"`)},
		{Where: filter("meta", "==", `{"status":"open","rank":3}`)},
		{Where: filter("tags", "==", `["x"]`)},
		{Where: filter("tags", "==", `"x"`)},
		{Where: filter("big", "==", `"small"`)},
		{Where: []Filter{
			{Field: "score", Operator: ">=", Value: json.RawMessage(`2`)},
			{Field: "group", Operator: "==", Value: json.RawMessage(`"alpha"`)},
		}},
		{Where: []Filter{
			{Field: "group", Operator: "==", Value: json.RawMessage(`"alpha"`)},
			{Field: "meta.rank", Operator: ">", Value: json.RawMessage(`2`)},
		}},
		{Where: filter("group", "==", `"alpha"`), OrderBy: &OrderBy{Field: "score", Direction: "asc"}},
		{Where: filter("group", "==", `"alpha"`), OrderBy: &OrderBy{Field: "score", Direction: "desc"}},
		{OrderBy: &OrderBy{Field: "score", Direction: "asc"}},
		{OrderBy: &OrderBy{Field: "score", Direction: "desc"}},
		{OrderBy: &OrderBy{Field: "group", Direction: "asc"}},
		{Where: filter("score", ">=", `0`), Limit: &zero},
		{Where: filter("score", ">=", `0`), Limit: &one},
		{Where: filter("group", "==", `"alpha"`), OrderBy: &OrderBy{Field: "score", Direction: "desc"}, Limit: &two},
	}
}

func runCandidateQueries(t *testing.T, path, passphrase, lobbyID string, queries []QueryOptions) []QueryPage {
	t.Helper()
	pages := make([]QueryPage, len(queries))
	for i, options := range queries {
		page, err := QueryYapPage(path, passphrase, lobbyID, options)
		if err != nil {
			t.Fatalf("query %d (%+v): %v", i, options, err)
		}
		pages[i] = page
	}
	return pages
}

func walkCandidatePages(t *testing.T, path, passphrase, lobbyID string) []QueryPage {
	t.Helper()
	limit := 2
	options := QueryOptions{
		Where:   []Filter{{Field: "meta.status", Operator: "==", Value: json.RawMessage(`"open"`)}},
		OrderBy: &OrderBy{Field: "meta.rank", Direction: "desc"},
		Limit:   &limit,
	}
	var pages []QueryPage
	for {
		page, err := QueryYapPage(path, passphrase, lobbyID, options)
		if err != nil {
			t.Fatal(err)
		}
		pages = append(pages, page)
		if page.NextCursor == "" {
			return pages
		}
		options.Cursor = page.NextCursor
		if len(pages) > 20 {
			t.Fatal("cursor walk did not terminate")
		}
	}
}

func assertPagesEqual(t *testing.T, label string, got, want []QueryPage) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		for i := range want {
			if i >= len(got) || !reflect.DeepEqual(got[i], want[i]) {
				t.Fatalf("%s page %d = %+v, want %+v", label, i, got[i], want[i])
			}
		}
		t.Fatalf("%s = %+v, want %+v", label, got, want)
	}
}

// Narrowing must actually engage for provable filters and refuse the rest,
// otherwise the equality checks above could pass by scanning everywhere.
func assertCandidatePlans(t *testing.T, path, passphrase, lobbyID string) {
	t.Helper()
	catalog, _, found, err := loadCurrentIndexCatalog(path, passphrase)
	if err != nil || !found {
		t.Fatalf("loadCurrentIndexCatalog() found=%v err=%v", found, err)
	}
	planFor := func(field, operator, value string) *indexCandidatePlan {
		t.Helper()
		decoded, err := decodeValue([]byte(value))
		if err != nil {
			t.Fatal(err)
		}
		options := QueryOptions{Where: []Filter{{Field: field, Operator: operator, Value: json.RawMessage(value)}}}
		return makeIndexCandidatePlan(catalog, lobbyID, options, []any{decoded})
	}
	plan := planFor("score", "==", `2`)
	if plan == nil || len(plan.expected) != 2 || !plan.allows("a") || !plan.allows("b") || plan.allows("e") {
		t.Fatalf("score == 2 plan = %+v", plan)
	}
	if plan := planFor("group", ">", `"alpha"`); plan == nil || len(plan.expected) != 4 {
		t.Fatalf("group > alpha plan = %+v", plan)
	}
	if plan := planFor("note", "==", `null`); plan == nil || len(plan.expected) != 3 {
		t.Fatalf("note == null plan = %+v", plan)
	}
	for _, tc := range []struct{ field, operator, value string }{
		{"score", "!=", `2`},
		{"active", ">", `false`},
		{"tags", "==", `["x"]`},
		{"big", "==", `"small"`},
		{"meta", "==", `{"status":"open","rank":3}`},
		{"meta.rank", "==", `3`},
	} {
		if plan := planFor(tc.field, tc.operator, tc.value); plan != nil {
			t.Fatalf("%s %s %s unexpectedly narrowed: %+v", tc.field, tc.operator, tc.value, plan)
		}
	}
}
