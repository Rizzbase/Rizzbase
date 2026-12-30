package core

import (
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// Session write methods mirror the path based APIs exactly, but apply
// the mutation to the resident project and publish durably through
// modify. Constraint validation runs inside modify for every write.

func (s *ProjectSession) CreateLobby(name string, lockWait ...time.Duration) (Lobby, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > 256 {
		return Lobby{}, errors.New("lobby name must be between 1 and 256 bytes")
	}
	var created Lobby
	err := s.modify(func(project *Project) error {
		id, err := newID()
		if err != nil {
			return err
		}
		created = Lobby{ID: id, Name: name, CreatedAt: time.Now().UTC(), Yaps: map[string]json.RawMessage{}}
		project.Lobbies[id] = created
		return recordProjectSyncMutation(project, lobbyOperationKey(id), created, false)
	}, lockWait...)
	return created, err
}

func (s *ProjectSession) DeleteLobby(lobbyID string, lockWait ...time.Duration) error {
	if !validID(lobbyID) {
		return errors.New("invalid lobby ID")
	}
	return s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[lobbyID]
		if !exists {
			return ErrLobbyNotFound
		}
		if isRelationalLobby(lobby) {
			return ErrConstraintViolation
		}
		delete(project.Lobbies, lobbyID)
		return recordProjectSyncMutation(project, lobbyOperationKey(lobbyID), nil, true)
	}, lockWait...)
}

func (s *ProjectSession) CreateYap(lobbyID, yapID string, value any, lockWait ...time.Duration) error {
	if !validID(lobbyID) || !validID(yapID) {
		return errors.New("lobby and yap IDs must be between 1 and 128 bytes")
	}
	data, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("encode yap: %w", err)
	}
	return s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[lobbyID]
		if !exists {
			return ErrLobbyNotFound
		}
		if _, exists := lobby.Yaps[yapID]; exists {
			return ErrYapExists
		}
		lobby.Yaps[yapID] = json.RawMessage(data)
		project.Lobbies[lobbyID] = lobby
		return recordProjectSyncMutation(project, yapOperationKey(lobbyID, yapID), json.RawMessage(data), false)
	}, lockWait...)
}

func (s *ProjectSession) CreateYaps(lobbyID string, yaps []YapInput, lockWait ...time.Duration) ([]Yap, error) {
	if !validID(lobbyID) {
		return nil, errors.New("invalid lobby ID")
	}
	if len(yaps) == 0 {
		return nil, ErrYapBatchEmpty
	}
	if len(yaps) > MaxBulkYaps {
		return nil, fmt.Errorf("a Yap batch cannot exceed %d items", MaxBulkYaps)
	}
	seen := make(map[string]struct{}, len(yaps))
	for _, yap := range yaps {
		if !validID(yap.ID) {
			return nil, errors.New("yap IDs must be between 1 and 128 bytes")
		}
		if !json.Valid(yap.Data) {
			return nil, errors.New("each batch Yap requires valid JSON data")
		}
		if _, exists := seen[yap.ID]; exists {
			return nil, ErrYapExists
		}
		seen[yap.ID] = struct{}{}
	}
	created := make([]Yap, len(yaps))
	err := s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[lobbyID]
		if !exists {
			return ErrLobbyNotFound
		}
		for _, yap := range yaps {
			if _, exists := lobby.Yaps[yap.ID]; exists {
				return ErrYapExists
			}
		}
		for i, yap := range yaps {
			lobby.Yaps[yap.ID] = append(json.RawMessage(nil), yap.Data...)
			created[i] = Yap{ID: yap.ID, Data: append(json.RawMessage(nil), yap.Data...)}
		}
		project.Lobbies[lobbyID] = lobby
		for _, yap := range yaps {
			if err := recordProjectSyncMutation(project, yapOperationKey(lobbyID, yap.ID), yap.Data, false); err != nil {
				return err
			}
		}
		return nil
	}, lockWait...)
	if err != nil {
		return nil, err
	}
	return created, nil
}

func (s *ProjectSession) UpdateYap(lobbyID, yapID string, value any, lockWait ...time.Duration) error {
	if !validID(lobbyID) || !validID(yapID) {
		return errors.New("lobby and yap IDs must be between 1 and 128 bytes")
	}
	data, err := json.Marshal(value)
	if err != nil {
		return fmt.Errorf("encode yap: %w", err)
	}
	return s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[lobbyID]
		if !exists {
			return ErrLobbyNotFound
		}
		if _, exists := lobby.Yaps[yapID]; !exists {
			return ErrYapNotFound
		}
		lobby.Yaps[yapID] = json.RawMessage(data)
		project.Lobbies[lobbyID] = lobby
		return recordProjectSyncMutation(project, yapOperationKey(lobbyID, yapID), json.RawMessage(data), false)
	}, lockWait...)
}

func (s *ProjectSession) DeleteYap(lobbyID, yapID string, lockWait ...time.Duration) error {
	if !validID(lobbyID) || !validID(yapID) {
		return errors.New("lobby and yap IDs must be between 1 and 128 bytes")
	}
	return s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[lobbyID]
		if !exists {
			return ErrLobbyNotFound
		}
		if _, exists := lobby.Yaps[yapID]; !exists {
			return ErrYapNotFound
		}
		delete(lobby.Yaps, yapID)
		project.Lobbies[lobbyID] = lobby
		return recordProjectSyncMutation(project, yapOperationKey(lobbyID, yapID), nil, true)
	}, lockWait...)
}

func (s *ProjectSession) AppendEvent(kind, source string, data any, lockWait ...time.Duration) (Event, error) {
	kind = strings.TrimSpace(kind)
	source = strings.TrimSpace(source)
	if kind == "" || len(kind) > 256 {
		return Event{}, errors.New("event kind must be between 1 and 256 bytes")
	}
	if len(source) > 256 {
		return Event{}, errors.New("event source must be at most 256 bytes")
	}
	encoded, err := json.Marshal(data)
	if err != nil {
		return Event{}, fmt.Errorf("encode event: %w", err)
	}
	id, err := newID()
	if err != nil {
		return Event{}, err
	}
	event := Event{ID: id, Kind: kind, Source: source, CreatedAt: time.Now().UTC(), Data: encoded}
	err = s.modify(func(project *Project) error {
		project.Events = append(project.Events, event)
		return nil
	}, lockWait...)
	if err != nil {
		return Event{}, err
	}
	return event, nil
}

func (s *ProjectSession) ApplyBatch(mutations []BatchMutation, lockWait ...time.Duration) error {
	if len(mutations) == 0 || len(mutations) > MaxProjectBatchMutations {
		return fmt.Errorf("%w: batch must contain 1 to %d mutations", ErrInvalidProjectMutation, MaxProjectBatchMutations)
	}
	for _, mutation := range mutations {
		if err := validateBatchMutation(mutation); err != nil {
			return err
		}
	}
	return s.modify(func(project *Project) error {
		return applyBatchMutations(project, mutations)
	}, lockWait...)
}

func (s *ProjectSession) SetRelationalSchema(schema RelationalSchema, lockWait ...time.Duration) (RelationalSchema, error) {
	schema = normalizeRelationalSchema(schema)
	if err := validateRelationalSchemaShape(schema); err != nil {
		return RelationalSchema{}, err
	}
	err := s.modify(func(project *Project) error {
		if _, ok := project.Lobbies[schema.LobbyID]; !ok {
			return ErrLobbyNotFound
		}
		for _, fk := range schema.ForeignKeys {
			if _, ok := project.Lobbies[fk.ReferencedLobbyID]; !ok {
				return ErrLobbyNotFound
			}
		}
		for _, rel := range schema.Relations {
			if _, ok := project.Lobbies[rel.FromLobbyID]; !ok {
				return ErrLobbyNotFound
			}
			if _, ok := project.Lobbies[rel.ToLobbyID]; !ok {
				return ErrLobbyNotFound
			}
		}
		doc := relationalSchemas(project)
		replaced := false
		for i := range doc.Schemas {
			if doc.Schemas[i].LobbyID == schema.LobbyID {
				doc.Schemas[i] = schema
				replaced = true
			}
		}
		if !replaced {
			doc.Schemas = append(doc.Schemas, schema)
		}
		if err := writeRelationalSchemas(project, doc); err != nil {
			return err
		}
		return validateRelationalConstraints(project)
	}, lockWait...)
	return schema, err
}

func (s *ProjectSession) DeleteRelationalSchema(lobbyID string, lockWait ...time.Duration) error {
	return s.modify(func(project *Project) error {
		doc := relationalSchemas(project)
		found := false
		kept := doc.Schemas[:0]
		for _, schema := range doc.Schemas {
			if schema.LobbyID == lobbyID {
				found = true
				continue
			}
			kept = append(kept, schema)
		}
		if !found {
			return ErrRelationalSchemaNotFound
		}
		doc.Schemas = kept
		return writeRelationalSchemas(project, doc)
	}, lockWait...)
}

func (s *ProjectSession) CreateTimeSeries(name string, retentionMs int64, lockWait ...time.Duration) (TimeSeriesCollection, error) {
	name = strings.TrimSpace(name)
	if name == "" || len(name) > maxTimeSeriesNameLen || retentionMs < 0 {
		return TimeSeriesCollection{}, ErrInvalidTimeSeries
	}
	var created TimeSeriesCollection
	err := s.modify(func(project *Project) error {
		for _, lobby := range project.Lobbies {
			if meta, ok := decodeTimeSeriesMeta(lobby); ok && strings.EqualFold(meta.Name, name) {
				return ErrTimeSeriesExists
			}
		}
		id, err := newID()
		if err != nil {
			return err
		}
		now := time.Now().UTC()
		meta := timeSeriesMeta{Kind: timeSeriesKind, Version: 1, Name: name, CreatedAt: now, RetentionMs: retentionMs}
		encoded, err := json.Marshal(meta)
		if err != nil {
			return err
		}
		lobby := Lobby{ID: id, Name: name, CreatedAt: now, Yaps: map[string]json.RawMessage{timeSeriesMetaID: encoded}}
		project.Lobbies[id] = lobby
		if err := recordProjectSyncMutation(project, lobbyOperationKey(id), lobby, false); err != nil {
			return err
		}
		if err := recordProjectSyncMutation(project, yapOperationKey(id, timeSeriesMetaID), json.RawMessage(encoded), false); err != nil {
			return err
		}
		created = TimeSeriesCollection{ID: id, Name: name, CreatedAt: now, RetentionMs: retentionMs}
		return nil
	}, lockWait...)
	return created, err
}

func (s *ProjectSession) DeleteTimeSeries(collectionID string, lockWait ...time.Duration) error {
	if !validID(collectionID) {
		return ErrInvalidTimeSeries
	}
	return s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[collectionID]
		if !exists {
			return ErrTimeSeriesNotFound
		}
		if _, ok := decodeTimeSeriesMeta(lobby); !ok {
			return ErrTimeSeriesNotFound
		}
		delete(project.Lobbies, collectionID)
		return recordProjectSyncMutation(project, lobbyOperationKey(collectionID), nil, true)
	}, lockWait...)
}

func (s *ProjectSession) AppendTimeSeriesPoints(collectionID string, points []TimeSeriesPoint, lockWait ...time.Duration) ([]TimeSeriesPoint, error) {
	if !validID(collectionID) || len(points) == 0 || len(points) > MaxTimeSeriesPoints {
		return nil, ErrInvalidTimeSeries
	}
	normalized := make([]TimeSeriesPoint, len(points))
	for i, point := range points {
		clean, err := normalizeTimeSeriesPoint(point)
		if err != nil {
			return nil, err
		}
		normalized[i] = clean
	}
	err := s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[collectionID]
		if !exists {
			return ErrTimeSeriesNotFound
		}
		meta, ok := decodeTimeSeriesMeta(lobby)
		if !ok {
			return ErrTimeSeriesNotFound
		}
		if lobby.Yaps == nil {
			lobby.Yaps = map[string]json.RawMessage{}
		}
		for _, point := range normalized {
			encoded, err := json.Marshal(point)
			if err != nil {
				return err
			}
			id := timeSeriesPointID(point)
			lobby.Yaps[id] = encoded
			if err := recordProjectSyncMutation(project, yapOperationKey(collectionID, id), json.RawMessage(encoded), false); err != nil {
				return err
			}
		}
		project.Lobbies[collectionID] = lobby
		if meta.RetentionMs > 0 {
			stored, err := decodeTimeSeriesPoints(lobby)
			if err != nil {
				return err
			}
			if len(stored) > 0 {
				newest := stored[len(stored)-1].Timestamp
				cutoff := newest.Add(-time.Duration(meta.RetentionMs) * time.Millisecond)
				if _, err := pruneTimeSeriesLobby(project, collectionID, cutoff); err != nil {
					return err
				}
			}
		}
		return nil
	}, lockWait...)
	if err != nil {
		return nil, err
	}
	sortTimeSeriesPoints(normalized, "asc")
	return normalized, nil
}

func (s *ProjectSession) PruneTimeSeries(collectionID string, before time.Time, lockWait ...time.Duration) (int, error) {
	if !validID(collectionID) || before.IsZero() {
		return 0, ErrInvalidTimeSeries
	}
	pruned := 0
	err := s.modify(func(project *Project) error {
		lobby, exists := project.Lobbies[collectionID]
		if !exists {
			return ErrTimeSeriesNotFound
		}
		if _, ok := decodeTimeSeriesMeta(lobby); !ok {
			return ErrTimeSeriesNotFound
		}
		count, err := pruneTimeSeriesLobby(project, collectionID, before.UTC())
		pruned = count
		return err
	}, lockWait...)
	return pruned, err
}
