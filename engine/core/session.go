package core

import (
	"encoding/json"
	"errors"
	"os"
	"sort"
	"sync"

	rizzcrypto "rizzbase/engine/crypto"
	"rizzbase/engine/storage"
	rizzsync "rizzbase/engine/sync"
)

// ErrSessionClosed is returned by ProjectSession methods after Close.
var ErrSessionClosed = errors.New("project session is closed")

// ProjectSession is an explicitly unlocked, in-process read cache for one
// project. Opening pays the passphrase KDF and full decode once; reads then
// serve from memory after checking the published snapshot stamp, so
// an external write is picked up on the next read without paying the KDF
// when nothing changed.
//
// A session holds decrypted project data and the passphrase for as long as
// it is open. That is the trade it makes for speed, so it is opt-in only:
// nothing caches plaintext implicitly, and Close clears both. Writes keep
// going through the ordinary path-based APIs; the next session read sees
// the new stamp and reopens.
type ProjectSession struct {
	mu         sync.Mutex
	path       string
	passphrase []byte
	// key and salt are the derived V1 envelope key from unlock. Session
	// writes seal with them and a fresh random nonce, so a write pays no
	// second PBKDF2 run. Paged projects leave both empty and session
	// writes take the ordinary path based route.
	key     []byte
	salt    []byte
	project *Project
	stamp   os.FileInfo
	closed  bool
}

// OpenProjectSession unlocks a project once and caches the decoded result.
func OpenProjectSession(path, passphrase string) (*ProjectSession, error) {
	session := &ProjectSession{path: path, passphrase: []byte(passphrase)}
	if err := session.reload(); err != nil {
		clear(session.passphrase)
		return nil, err
	}
	return session, nil
}

// reload opens the project and records the stamp of the snapshot it
// decoded. The stamp is read on both sides of the open so a write landing
// mid-open cannot leave the cache labelled with a stamp that describes
// different contents. Engine writes publish by atomic rename, so identity,
// size, and modification time detect every new snapshot.
func (s *ProjectSession) reload() error {
	for attempt := 0; attempt < 3; attempt++ {
		before, err := storage.SnapshotInfo(s.path)
		if err != nil {
			return err
		}
		project, key, salt, err := s.openSnapshot()
		if err != nil {
			return err
		}
		after, err := storage.SnapshotInfo(s.path)
		if err != nil {
			clearProjectYaps(project)
			clear(key)
			clear(salt)
			return err
		}
		if !sameStamp(before, after) {
			clearProjectYaps(project)
			clear(key)
			clear(salt)
			continue
		}
		if s.project != nil {
			clearProjectYaps(s.project)
		}
		clear(s.key)
		clear(s.salt)
		s.project = project
		s.key = key
		s.salt = salt
		s.stamp = after
		return nil
	}
	return errors.New("project changed repeatedly while opening the session")
}

// openSnapshot unlocks the project and, for V1 files, keeps the derived
// key and salt for session writes. Paged projects return no key.
func (s *ProjectSession) openSnapshot() (*Project, []byte, []byte, error) {
	info, err := os.Stat(s.path)
	if err != nil {
		return nil, nil, nil, err
	}
	if info.IsDir() {
		project, err := OpenProject(s.path, string(s.passphrase))
		if err != nil {
			return nil, nil, nil, err
		}
		if err := loadProjectSyncIdentity(project, string(s.passphrase)); err != nil {
			clearProjectYaps(project)
			return nil, nil, nil, err
		}
		return project, nil, nil, nil
	}
	snapshot, err := storage.ReadSnapshot(s.path, string(s.passphrase), false)
	if err != nil {
		return nil, nil, nil, err
	}
	defer clear(snapshot.Plaintext)
	if len(snapshot.Key) == 0 {
		// The snapshot read fell back to a plain open and kept no key.
		// Derive the session key from the public envelope salt once.
		salt, err := storage.EnvelopeSalt(s.path)
		if err != nil {
			return nil, nil, nil, err
		}
		key, err := rizzcrypto.DeriveKey(string(s.passphrase), salt)
		if err != nil {
			clear(salt)
			return nil, nil, nil, err
		}
		snapshot.Key = key
		snapshot.Salt = salt
	}
	project, err := decodeProject(snapshot.Plaintext)
	if err != nil {
		clear(snapshot.Key)
		clear(snapshot.Salt)
		return nil, nil, nil, err
	}
	if err := loadProjectSyncIdentity(project, string(s.passphrase)); err != nil {
		clearProjectYaps(project)
		clear(snapshot.Key)
		clear(snapshot.Salt)
		return nil, nil, nil, err
	}
	return project, snapshot.Key, snapshot.Salt, nil
}

func sameStamp(a, b os.FileInfo) bool {
	return a != nil && b != nil && os.SameFile(a, b) &&
		a.Size() == b.Size() && a.ModTime().Equal(b.ModTime())
}

// refreshLocked reopens only when the published snapshot changed.
func (s *ProjectSession) refreshLocked() error {
	if s.closed {
		return ErrSessionClosed
	}
	stamp, err := storage.SnapshotInfo(s.path)
	if err != nil {
		return err
	}
	if sameStamp(stamp, s.stamp) {
		return nil
	}
	return s.reload()
}

// Refresh picks up external writes. It is a stamp check, not a
// reopen, when nothing changed.
func (s *ProjectSession) Refresh() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.refreshLocked()
}

// Project returns a copy of the cached project. Mutating the copy does not
// affect the cache or the stored project.
func (s *ProjectSession) Project() (*Project, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	clone := cloneProject(s.project)
	if clone.Sync != nil {
		clone.Sync.localIdentity = nil
	}
	return clone, nil
}

// GetYap returns one Yap from the cached project.
func (s *ProjectSession) GetYap(lobbyID, yapID string) (json.RawMessage, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	lobby, err := s.lobbyLocked(lobbyID)
	if err != nil {
		return nil, err
	}
	data, exists := lobby.Yaps[yapID]
	if !exists {
		return nil, ErrYapNotFound
	}
	return append(json.RawMessage(nil), data...), nil
}

// ListYaps returns every Yap in one Lobby from the cached project.
func (s *ProjectSession) ListYaps(lobbyID string) ([]Yap, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	lobby, err := s.lobbyLocked(lobbyID)
	if err != nil {
		return nil, err
	}
	yaps := make([]Yap, 0, len(lobby.Yaps))
	for id, data := range lobby.Yaps {
		yaps = append(yaps, Yap{ID: id, Data: append(json.RawMessage(nil), data...)})
	}
	sort.Slice(yaps, func(i, j int) bool { return yaps[i].ID < yaps[j].ID })
	return yaps, nil
}

// ListLobbies returns the cached project's user Lobbies.
func (s *ProjectSession) ListLobbies() ([]Lobby, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	lobbies := make([]Lobby, 0, len(s.project.Lobbies))
	for _, lobby := range s.project.Lobbies {
		if _, isTimeSeries := decodeTimeSeriesMeta(lobby); isTimeSeries || isRelationalLobby(lobby) {
			continue
		}
		lobbies = append(lobbies, cloneLobby(lobby))
	}
	sort.Slice(lobbies, func(i, j int) bool { return lobbies[i].ID < lobbies[j].ID })
	return lobbies, nil
}

// ListEvents returns the cached project's events.
func (s *ProjectSession) ListEvents() ([]Event, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	events := make([]Event, len(s.project.Events))
	for i, event := range s.project.Events {
		event.Data = append(json.RawMessage(nil), event.Data...)
		events[i] = event
	}
	return events, nil
}

func (s *ProjectSession) lobbyLocked(lobbyID string) (Lobby, error) {
	if !validID(lobbyID) {
		return Lobby{}, errors.New("invalid lobby ID")
	}
	if hasProjectSyncConflictForLobby(s.project.Sync, lobbyID) {
		return Lobby{}, ErrProjectSyncConflict
	}
	lobby, exists := s.project.Lobbies[lobbyID]
	if !exists {
		return Lobby{}, ErrLobbyNotFound
	}
	return lobby, nil
}

// Close clears the cached plaintext and passphrase. It is idempotent.
func (s *ProjectSession) Close() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return
	}
	s.closed = true
	if s.project != nil {
		clearProjectYaps(s.project)
		s.project = nil
	}
	clear(s.passphrase)
	s.passphrase = nil
	clear(s.key)
	s.key = nil
	clear(s.salt)
	s.salt = nil
	s.stamp = nil
}

func cloneLobby(lobby Lobby) Lobby {
	clone := lobby
	clone.Yaps = make(map[string]json.RawMessage, len(lobby.Yaps))
	for id, data := range lobby.Yaps {
		clone.Yaps[id] = append(json.RawMessage(nil), data...)
	}
	return clone
}

func cloneProject(project *Project) *Project {
	clone := &Project{
		Version:   project.Version,
		ProjectID: project.ProjectID,
		Name:      project.Name,
		CreatedAt: project.CreatedAt,
		Lobbies:   make(map[string]Lobby, len(project.Lobbies)),
	}
	for id, lobby := range project.Lobbies {
		clone.Lobbies[id] = cloneLobby(lobby)
	}
	if len(project.Events) > 0 {
		clone.Events = make([]Event, len(project.Events))
		for i, event := range project.Events {
			event.Data = append(json.RawMessage(nil), event.Data...)
			clone.Events[i] = event
		}
	}
	if project.Sync != nil {
		syncClone := *project.Sync
		syncClone.OwnerPublicKey = append([]byte(nil), project.Sync.OwnerPublicKey...)
		syncClone.MembershipHistory = append([]rizzsync.MembershipManifest(nil), project.Sync.MembershipHistory...)
		syncClone.Operations = append([]rizzsync.Operation(nil), project.Sync.Operations...)
		syncClone.Conflicts = append([]rizzsync.Conflict(nil), project.Sync.Conflicts...)
		syncClone.identityEnvelope = append([]byte(nil), project.Sync.identityEnvelope...)
		clone.Sync = &syncClone
	}
	return clone
}
