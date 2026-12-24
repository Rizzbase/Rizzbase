package rizzbase

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
)

const cloudSeedKey = "rzb_seed_test_key"

// An in memory stand in for the Mini Cloud API, faithful to the contract in
// cloud/API.md: key auth, version guarded uploads, one time keys.
type fakeCloud struct {
	mu            sync.Mutex
	keys          map[string]*fakeKey
	projects      map[string]*fakeProject
	files         map[string][]byte
	packs         map[string][]*fakePack
	counter       int
	lastUserAgent string
}

type fakeKey struct {
	user    string
	plain   string
	revoked bool
	name    string
}

type fakePack struct {
	id          string
	projectID   string
	baseVersion int
	version     int
	deviceID    string
	data        []byte
}

type fakeProject struct {
	id      string
	user    string
	name    string
	version int
}

func newFakeCloud() *fakeCloud {
	return &fakeCloud{
		keys:     map[string]*fakeKey{"key-seed": {user: "user-1", plain: cloudSeedKey, name: "Seed"}},
		projects: map[string]*fakeProject{},
		files:    map[string][]byte{},
		packs:    map[string][]*fakePack{},
	}
}

func (f *fakeCloud) nextID(prefix string) string {
	f.counter++
	return fmt.Sprintf("%s-%d", prefix, f.counter)
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	raw, _ := json.Marshal(payload)
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	w.Write(raw)
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": code, "message": message}})
}

func (f *fakeCloud) projectJSON(p *fakeProject) map[string]any {
	return map[string]any{
		"id": p.id, "name": p.name, "sizeBytes": len(f.files[p.id]),
		"version": p.version, "createdAt": "2026-12-02 00:00:00", "updatedAt": "2026-12-02 00:00:00",
	}
}

func (f *fakeCloud) auth(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := r.Header.Get("X-Api-Key")
	if key == "" {
		writeError(w, 401, "MISSING_API_KEY", "Send your API key in the X-Api-Key header.")
		return "", false
	}
	for _, record := range f.keys {
		if record.plain == key && !record.revoked {
			return record.user, true
		}
	}
	writeError(w, 401, "INVALID_API_KEY", "That API key is not active.")
	return "", false
}

func (f *fakeCloud) owned(user, id string) *fakeProject {
	p := f.projects[id]
	if p == nil || p.user != user {
		return nil
	}
	return p
}

func (f *fakeCloud) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/projects", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		switch r.Method {
		case http.MethodGet:
			f.lastUserAgent = r.Header.Get("User-Agent")
			user, ok := f.auth(w, r)
			if !ok {
				return
			}
			list := []map[string]any{}
			for _, p := range f.projects {
				if p.user == user {
					list = append(list, f.projectJSON(p))
				}
			}
			writeJSON(w, 200, map[string]any{"projects": list})
		case http.MethodPost:
			user, ok := f.auth(w, r)
			if !ok {
				return
			}
			var body struct {
				Name string `json:"name"`
			}
			json.NewDecoder(r.Body).Decode(&body)
			p := &fakeProject{id: f.nextID("project"), user: user, name: body.Name, version: 1}
			f.projects[p.id] = p
			writeJSON(w, 201, map[string]any{"project": f.projectJSON(p)})
		default:
			writeError(w, 404, "NOT_FOUND", "No route matches that path.")
		}
	})
	mux.HandleFunc("/projects/", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
		user, ok := f.auth(w, r)
		if !ok {
			return
		}
		if (len(parts) == 3 || len(parts) == 4) && parts[2] == "packs" {
			p := f.owned(user, parts[1])
			if p == nil {
				writeError(w, 404, "NOT_FOUND", "That project does not exist.")
				return
			}
			packJSON := func(pack *fakePack) map[string]any {
				return map[string]any{
					"id": pack.id, "projectId": pack.projectID, "baseVersion": pack.baseVersion,
					"version": pack.version, "deviceId": pack.deviceID, "sizeBytes": len(pack.data),
					"createdAt": "2026-12-11 00:00:00",
				}
			}
			if len(parts) == 3 && r.Method == http.MethodPost {
				data, _ := io.ReadAll(r.Body)
				expected, err := strconv.Atoi(r.Header.Get("X-Expected-Version"))
				if err != nil || expected != p.version {
					writeJSON(w, 409, map[string]any{"error": map[string]any{"code": "VERSION_CONFLICT", "message": "The project changed since you pulled it.", "currentVersion": p.version}})
					return
				}
				pack := &fakePack{id: f.nextID("pack"), projectID: p.id, baseVersion: p.version, version: p.version + 1, deviceID: r.Header.Get("X-Device-Id"), data: data}
				p.version++
				f.packs[p.id] = append(f.packs[p.id], pack)
				writeJSON(w, 201, map[string]any{"pack": packJSON(pack)})
				return
			}
			if len(parts) == 3 && r.Method == http.MethodGet {
				since, _ := strconv.Atoi(r.URL.Query().Get("since"))
				listed := []map[string]any{}
				for _, pack := range f.packs[p.id] {
					if pack.version > since {
						listed = append(listed, packJSON(pack))
					}
				}
				writeJSON(w, 200, map[string]any{"currentVersion": p.version, "packs": listed})
				return
			}
			if len(parts) == 4 && r.Method == http.MethodGet {
				for _, pack := range f.packs[p.id] {
					if pack.id == parts[3] {
						w.Header().Set("X-Pack-Version", strconv.Itoa(pack.version))
						w.Header().Set("X-Base-Version", strconv.Itoa(pack.baseVersion))
						w.WriteHeader(200)
						w.Write(pack.data)
						return
					}
				}
				writeError(w, 404, "NOT_FOUND", "That pack does not exist.")
				return
			}
		}
		if len(parts) == 3 && parts[2] == "file" && r.Method == http.MethodGet {
			p := f.owned(user, parts[1])
			data, has := f.files[parts[1]]
			if p == nil || !has {
				writeError(w, 404, "NOT_FOUND", "That project does not exist.")
				return
			}
			w.Header().Set("X-Project-Version", strconv.Itoa(p.version))
			w.WriteHeader(200)
			w.Write(data)
			return
		}
		if len(parts) == 3 && parts[2] == "file" && r.Method == http.MethodPut {
			p := f.owned(user, parts[1])
			if p == nil {
				writeError(w, 404, "NOT_FOUND", "That project does not exist.")
				return
			}
			expected, err := strconv.Atoi(r.Header.Get("X-Expected-Version"))
			if err != nil {
				writeError(w, 400, "VALIDATION_FAILED", "Send the version you started from.")
				return
			}
			if expected != p.version {
				writeError(w, 409, "VERSION_CONFLICT", "The project changed since you pulled it.")
				return
			}
			data, _ := io.ReadAll(r.Body)
			f.files[p.id] = data
			p.version++
			writeJSON(w, 200, map[string]any{"project": map[string]any{"id": p.id, "version": p.version, "sizeBytes": len(data)}})
			return
		}
		writeError(w, 404, "NOT_FOUND", "No route matches that path.")
	})
	mux.HandleFunc("/usage", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		user, ok := f.auth(w, r)
		if !ok {
			return
		}
		count := 0
		storage := 0
		for _, p := range f.projects {
			if p.user == user {
				count++
				storage += len(f.files[p.id])
			}
		}
		writeJSON(w, 200, map[string]any{"projectCount": count, "projectLimit": 3, "storageBytes": storage, "storageLimitBytes": 100 * 1024 * 1024})
	})
	mux.HandleFunc("/keys", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.Method == http.MethodGet {
			user, ok := f.auth(w, r)
			if !ok {
				return
			}
			keys := []map[string]any{}
			for id, record := range f.keys {
				if record.user == user {
					var revokedAt any
					if record.revoked {
						revokedAt = "2026-12-02 01:00:00"
					}
					keys = append(keys, map[string]any{"id": id, "name": record.name, "createdAt": "2026-12-02 00:00:00", "lastUsedAt": nil, "revokedAt": revokedAt})
				}
			}
			writeJSON(w, 200, map[string]any{"keys": keys})
			return
		}
		if r.Method != http.MethodPost {
			writeError(w, 404, "NOT_FOUND", "No route matches that path.")
			return
		}
		user, ok := f.auth(w, r)
		if !ok {
			return
		}
		var body struct {
			Name string `json:"name"`
		}
		json.NewDecoder(r.Body).Decode(&body)
		plain := "rzb_" + f.nextID("plain")
		keyID := f.nextID("key")
		name := body.Name
		f.keys[keyID] = &fakeKey{user: user, plain: plain, name: name}
		if name == "" {
			name = "Untitled key"
			f.keys[keyID].name = name
		}
		writeJSON(w, 201, map[string]any{"key": map[string]any{"id": keyID, "name": name, "apiKey": plain, "createdAt": "2026-12-02 00:00:00"}})
	})
	mux.HandleFunc("/keys/", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.Method != http.MethodDelete {
			writeError(w, 404, "NOT_FOUND", "No route matches that path.")
			return
		}
		user, ok := f.auth(w, r)
		if !ok {
			return
		}
		keyID := strings.TrimPrefix(r.URL.Path, "/keys/")
		record := f.keys[keyID]
		if record == nil || record.user != user {
			writeError(w, 404, "NOT_FOUND", "That API key does not exist.")
			return
		}
		record.revoked = true
		writeJSON(w, 200, map[string]any{"key": map[string]any{"id": keyID, "revoked": true}})
	})
	return mux
}

func cloudTestClient(t *testing.T) (*CloudClient, *fakeCloud) {
	t.Helper()
	fake := newFakeCloud()
	server := httptest.NewServer(fake.handler())
	t.Cleanup(server.Close)
	client, err := NewCloud(cloudSeedKey, WithCloudBaseURL(server.URL))
	if err != nil {
		t.Fatalf("NewCloud: %v", err)
	}
	return client, fake
}

func expectCloudCode(t *testing.T, err error, code ErrorCode) {
	t.Helper()
	if err == nil {
		t.Fatalf("expected error %s, got nil", code)
	}
	var sdkErr *Error
	if !errors.As(err, &sdkErr) {
		t.Fatalf("expected *Error, got %T: %v", err, err)
	}
	if sdkErr.Code != code {
		t.Fatalf("expected code %s, got %s (%v)", code, sdkErr.Code, err)
	}
}

func TestCloudMissingKeyIsACleanError(t *testing.T) {
	t.Setenv("RIZZBASE_CLOUD_API_KEY", "")
	_, err := NewCloud("")
	expectCloudCode(t, err, CodeMissingAPIKey)
}

func TestCloudKeyCanComeFromTheEnvironment(t *testing.T) {
	fake := newFakeCloud()
	server := httptest.NewServer(fake.handler())
	defer server.Close()
	t.Setenv("RIZZBASE_CLOUD_API_KEY", cloudSeedKey)
	client, err := NewCloud("", WithCloudBaseURL(server.URL))
	if err != nil {
		t.Fatalf("NewCloud: %v", err)
	}
	if _, err := client.ListProjects(context.Background()); err != nil {
		t.Fatalf("ListProjects: %v", err)
	}
}

func TestCloudSendsAnSDKUserAgent(t *testing.T) {
	client, fake := cloudTestClient(t)
	if _, err := client.ListProjects(context.Background()); err != nil {
		t.Fatalf("ListProjects: %v", err)
	}
	if !strings.HasPrefix(fake.lastUserAgent, "rizzbase-go") {
		t.Fatalf("user agent = %q", fake.lastUserAgent)
	}
}

func TestCloudWrongKeyMapsToInvalidAPIKey(t *testing.T) {
	_, fake := cloudTestClient(t)
	_ = fake
	server := httptest.NewServer(fake.handler())
	defer server.Close()
	bad, err := NewCloud("rzb_nope", WithCloudBaseURL(server.URL))
	if err != nil {
		t.Fatalf("NewCloud: %v", err)
	}
	_, err = bad.ListProjects(context.Background())
	expectCloudCode(t, err, CodeInvalidAPIKey)
}

func TestCloudUnreachableMapsToCloudUnreachable(t *testing.T) {
	client, err := NewCloud(cloudSeedKey, WithCloudBaseURL("http://127.0.0.1:1"))
	if err != nil {
		t.Fatalf("NewCloud: %v", err)
	}
	_, err = client.ListProjects(context.Background())
	expectCloudCode(t, err, CodeCloudUnreachable)
}

func TestCloudRoundTrip(t *testing.T) {
	ctx := context.Background()
	client, _ := cloudTestClient(t)
	dir := t.TempDir()
	local := filepath.Join(dir, "notes.rizz")

	project, err := client.CreateProject(ctx, "Field Notes")
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	if project.Version != 1 {
		t.Fatalf("version = %d, want 1", project.Version)
	}
	list, err := client.ListProjects(ctx)
	if err != nil || len(list) != 1 || list[0].ID != project.ID {
		t.Fatalf("ListProjects = %v, %v", list, err)
	}

	_, err = client.Pull(ctx, project.ID, local)
	expectCloudCode(t, err, CodeNotFound)

	if err := os.WriteFile(local, []byte("encrypted-bytes-one"), 0o600); err != nil {
		t.Fatal(err)
	}
	version, err := client.Push(ctx, project.ID, local, 1)
	if err != nil || version != 2 {
		t.Fatalf("Push = %d, %v", version, err)
	}

	pulled := filepath.Join(dir, "pulled.rizz")
	version, err = client.Pull(ctx, project.ID, pulled)
	if err != nil || version != 2 {
		t.Fatalf("Pull = %d, %v", version, err)
	}
	data, _ := os.ReadFile(pulled)
	if string(data) != "encrypted-bytes-one" {
		t.Fatalf("pulled bytes = %q", data)
	}
}

func TestCloudStalePushConflicts(t *testing.T) {
	ctx := context.Background()
	client, _ := cloudTestClient(t)
	dir := t.TempDir()
	local := filepath.Join(dir, "draft.rizz")

	project, err := client.CreateProject(ctx, "Shared Draft")
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	os.WriteFile(local, []byte("draft-one"), 0o600)
	if version, err := client.Push(ctx, project.ID, local, 1); err != nil || version != 2 {
		t.Fatalf("Push = %d, %v", version, err)
	}
	os.WriteFile(local, []byte("draft-two-from-a-stale-copy"), 0o600)
	_, err = client.Push(ctx, project.ID, local, 1)
	expectCloudCode(t, err, CodeVersionConflict)

	version, err := client.Pull(ctx, project.ID, local)
	if err != nil || version != 2 {
		t.Fatalf("Pull = %d, %v", version, err)
	}
	data, _ := os.ReadFile(local)
	if string(data) != "draft-one" {
		t.Fatalf("local after pull = %q", data)
	}
	os.WriteFile(local, []byte("draft-two"), 0o600)
	if version, err := client.Push(ctx, project.ID, local, 2); err != nil || version != 3 {
		t.Fatalf("Push = %d, %v", version, err)
	}
}

func TestCloudPushMissingFile(t *testing.T) {
	ctx := context.Background()
	client, _ := cloudTestClient(t)
	project, err := client.CreateProject(ctx, "Ghost")
	if err != nil {
		t.Fatalf("CreateProject: %v", err)
	}
	_, err = client.Push(ctx, project.ID, filepath.Join(t.TempDir(), "nope.rizz"), 1)
	expectCloudCode(t, err, CodeFileNotFound)
}

func TestCloudKeyCreateAndRevoke(t *testing.T) {
	ctx := context.Background()
	client, fake := cloudTestClient(t)
	server := httptest.NewServer(fake.handler())
	defer server.Close()
	owner, err := NewCloud(cloudSeedKey, WithCloudBaseURL(server.URL))
	if err != nil {
		t.Fatalf("NewCloud: %v", err)
	}
	_ = client
	created, err := owner.CreateKey(ctx, "laptop")
	if err != nil {
		t.Fatalf("CreateKey: %v", err)
	}
	if !strings.HasPrefix(created.APIKey, "rzb_") {
		t.Fatalf("plain key = %q", created.APIKey)
	}
	other, err := NewCloud(created.APIKey, WithCloudBaseURL(server.URL))
	if err != nil {
		t.Fatalf("NewCloud other: %v", err)
	}
	if _, err := other.ListProjects(ctx); err != nil {
		t.Fatalf("ListProjects with new key: %v", err)
	}
	if err := owner.RevokeKey(ctx, created.ID); err != nil {
		t.Fatalf("RevokeKey: %v", err)
	}
	_, err = other.ListProjects(ctx)
	expectCloudCode(t, err, CodeInvalidAPIKey)
}

func TestCloudKeyListingUsageAndSync(t *testing.T) {
	ctx := context.Background()
	client, _ := cloudTestClient(t)
	local := filepath.Join(t.TempDir(), "sync.rizz")
	project, err := client.CreateProject(ctx, "Sync Notes")
	if err != nil {
		t.Fatal(err)
	}
	first, err := client.Sync(ctx, project.ID, local, func(ctx context.Context, state CloudSyncWork) error {
		if state.Pulled || state.Version != 1 {
			t.Fatalf("state = %+v", state)
		}
		return os.WriteFile(local, []byte("sync-one"), 0o600)
	})
	if err != nil || first.Version != 2 || first.Pulled {
		t.Fatalf("first = %+v, %v", first, err)
	}
	second, err := client.Sync(ctx, project.ID, local, func(ctx context.Context, state CloudSyncWork) error {
		if !state.Pulled {
			t.Fatalf("state = %+v", state)
		}
		data, _ := os.ReadFile(local)
		if string(data) != "sync-one" {
			t.Fatalf("data = %q", data)
		}
		return os.WriteFile(local, []byte("sync-two"), 0o600)
	})
	if err != nil || second.Version != 3 {
		t.Fatalf("second = %+v, %v", second, err)
	}
	keys, err := client.ListKeys(ctx)
	if err != nil || len(keys) != 1 || keys[0].Name != "Seed" || keys[0].APIKey != "" {
		t.Fatalf("keys = %+v, %v", keys, err)
	}
	usage, err := client.Usage(ctx)
	if err != nil || usage.ProjectCount != 1 || usage.ProjectLimit != 3 || usage.StorageBytes != int64(len("sync-two")) {
		t.Fatalf("usage = %+v, %v", usage, err)
	}
}

func TestCloudSyncConflictSavesLocalCopyAndPullsFresh(t *testing.T) {
	ctx := context.Background()
	client, _ := cloudTestClient(t)
	dir := t.TempDir()
	local := filepath.Join(dir, "conflict.rizz")
	other := filepath.Join(dir, "other.rizz")
	project, err := client.CreateProject(ctx, "Conflict Notes")
	if err != nil {
		t.Fatal(err)
	}
	os.WriteFile(local, []byte("base"), 0o600)
	if _, err := client.Push(ctx, project.ID, local, 1); err != nil {
		t.Fatal(err)
	}
	_, err = client.Sync(ctx, project.ID, local, func(ctx context.Context, state CloudSyncWork) error {
		os.WriteFile(local, []byte("my-change"), 0o600)
		os.WriteFile(other, []byte("fresh-change"), 0o600)
		_, pushErr := client.Push(ctx, project.ID, other, 2)
		return pushErr
	})
	expectCloudCode(t, err, CodeVersionConflict)
	var sdkErr *Error
	if !errors.As(err, &sdkErr) {
		t.Fatalf("err = %T", err)
	}
	conflictPath, _ := sdkErr.Context["conflictPath"].(string)
	data, _ := os.ReadFile(conflictPath)
	if string(data) != "my-change" {
		t.Fatalf("conflict data = %q", data)
	}
	if sdkErr.Context["freshVersion"] != 3 {
		t.Fatalf("context = %+v", sdkErr.Context)
	}
	data, _ = os.ReadFile(local)
	if string(data) != "fresh-change" {
		t.Fatalf("local data = %q", data)
	}
}

func TestCloudPackPushListPullAndStaleConflict(t *testing.T) {
	ctx := context.Background()
	client, _ := cloudTestClient(t)
	project, err := client.CreateProject(ctx, "Live Notes")
	if err != nil {
		t.Fatal(err)
	}
	first, err := client.PushPack(ctx, project.ID, []byte("sealed-one"), 1, "phone-1")
	if err != nil || first.BaseVersion != 1 || first.Version != 2 || first.DeviceID != "phone-1" || first.SizeBytes != 10 {
		t.Fatalf("first = %+v, %v", first, err)
	}
	second, err := client.PushPack(ctx, project.ID, []byte("sealed-two"), 2, "laptop.2")
	if err != nil || second.Version != 3 {
		t.Fatalf("second = %+v, %v", second, err)
	}
	listed, err := client.ListPacks(ctx, project.ID, 1)
	if err != nil || listed.CurrentVersion != 3 || len(listed.Packs) != 2 || listed.Packs[0].ID != first.ID || listed.Packs[1].ID != second.ID {
		t.Fatalf("listed = %+v, %v", listed, err)
	}
	data, err := client.PullPack(ctx, project.ID, first.ID)
	if err != nil || string(data) != "sealed-one" {
		t.Fatalf("data = %q, %v", data, err)
	}
	data, err = client.PullPack(ctx, project.ID, second.ID)
	if err != nil || string(data) != "sealed-two" {
		t.Fatalf("data = %q, %v", data, err)
	}
	_, err = client.PushPack(ctx, project.ID, []byte("sealed-stale"), 1, "phone-1")
	expectCloudCode(t, err, CodeVersionConflict)
	listed, err = client.ListPacks(ctx, project.ID, 0)
	if err != nil || len(listed.Packs) != 2 {
		t.Fatalf("listed after conflict = %+v, %v", listed, err)
	}
	_, err = client.PushPack(ctx, project.ID, nil, 3, "phone-1")
	expectCloudCode(t, err, CodeInvalidArgument)
	_, err = client.PushPack(ctx, project.ID, []byte("x"), 0, "phone-1")
	expectCloudCode(t, err, CodeInvalidArgument)
	_, err = client.PushPack(ctx, project.ID, []byte("x"), 3, "bad device")
	expectCloudCode(t, err, CodeInvalidArgument)
	_, err = client.ListPacks(ctx, project.ID, -1)
	expectCloudCode(t, err, CodeInvalidArgument)
	_, err = client.PullPack(ctx, project.ID, "")
	expectCloudCode(t, err, CodeInvalidArgument)
}

func TestCloudIDsAreOneEncodedPathSegment(t *testing.T) {
	var seen []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.EscapedPath())
		writeError(w, 404, "NOT_FOUND", "no")
	}))
	defer server.Close()
	client, err := NewCloud(cloudSeedKey, WithCloudBaseURL(server.URL))
	if err != nil {
		t.Fatal(err)
	}
	_, err = client.Pull(context.Background(), "../keys?x=1", filepath.Join(t.TempDir(), "x.rizz"))
	expectCloudCode(t, err, CodeNotFound)
	// PathEscape leaves "=" alone; it is inert inside a segment once
	// "/" and "?" are encoded, so the id cannot leave its segment.
	if len(seen) != 1 || seen[0] != "/projects/..%2Fkeys%3Fx=1/file" {
		t.Fatalf("seen = %v", seen)
	}
	err = client.RevokeKey(context.Background(), "")
	expectCloudCode(t, err, CodeInvalidArgument)
	if len(seen) != 1 {
		t.Fatalf("empty id reached the server: %v", seen)
	}
}
