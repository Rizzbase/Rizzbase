package core

import (
	"encoding/json"
	"errors"
	"sort"
	"strings"
	"time"

	"rizzbase/engine/storage"
)

// modify applies one mutation to the resident project and publishes it
// durably before returning. V1 session writes seal with the unlock key
// and a fresh random nonce, so they pay no second PBKDF2 run. An
// external write landing before publish refuses the stale snapshot,
// reloads, and retries the mutation once against fresh state. Paged
// projects take the ordinary path based route and reload after.
func (s *ProjectSession) modify(change func(*Project) error, lockWait ...time.Duration) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return err
	}
	if len(s.key) == 0 {
		if err := modifyProject(s.path, s.passphraseString(), change, lockWait...); err != nil {
			return err
		}
		s.stamp = nil
		return s.refreshLocked()
	}
	for attempt := 0; attempt < 2; attempt++ {
		next := cloneProject(s.project)
		if err := change(next); err != nil {
			clearProjectYaps(next)
			return err
		}
		if err := validateRelationalConstraints(next); err != nil {
			clearProjectYaps(next)
			return err
		}
		plaintext, err := marshalProject(next)
		if err != nil {
			clearProjectYaps(next)
			return err
		}
		catalog, sidecarExists, err := readIndexCatalogWithKey(s.path, s.passphraseString(), s.key, s.salt)
		if err != nil {
			clear(plaintext)
			clearProjectYaps(next)
			return err
		}
		var definitions []IndexDefinition
		if sidecarExists {
			definitions = indexDefinitions(catalog)
		}
		afterCommit := func() error {
			if !sidecarExists {
				return nil
			}
			fingerprint, err := storage.SnapshotFingerprint(s.path)
			if err != nil {
				return err
			}
			rebuilt, err := buildIndexCatalog(next, definitions, fingerprint)
			if errors.Is(err, ErrIndexLimit) {
				rebuilt = disabledIndexCatalog(definitions, fingerprint)
			} else if err != nil {
				return err
			}
			return writeIndexCatalogWithKey(s.path, s.passphraseString(), s.key, s.salt, rebuilt)
		}
		err = storage.PublishWithKey(s.path, s.key, s.salt, plaintext, s.stamp, afterCommit, lockWait...)
		clear(plaintext)
		if errors.Is(err, storage.ErrSnapshotChanged) && attempt == 0 {
			clearProjectYaps(next)
			if err := s.reload(); err != nil {
				return err
			}
			continue
		}
		if err != nil {
			clearProjectYaps(next)
			// The publish may have landed before a later hook failed.
			// Force the next read to reload rather than trust the cache.
			s.stamp = nil
			return err
		}
		clearProjectYaps(s.project)
		s.project = next
		stamp, err := storage.SnapshotInfo(s.path)
		if err != nil {
			s.stamp = nil
			return nil
		}
		s.stamp = stamp
		return nil
	}
	return storage.ErrSnapshotChanged
}

func (s *ProjectSession) passphraseString() string { return string(s.passphrase) }

// Invalidate forces the next session read to reload from disk. The
// session command uses it after legacy path based operations.
func (s *ProjectSession) Invalidate() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.stamp = nil
}

// QueryYapPage serves a filtered page from the resident project.
func (s *ProjectSession) QueryYapPage(lobbyID string, options QueryOptions) (QueryPage, error) {
	values, err := validateQueryOptions(options)
	if err != nil {
		return QueryPage{}, err
	}
	var cursor queryCursor
	if options.Cursor != "" {
		cursor, err = decodeCursor(options.Cursor, s.path, lobbyID, options)
		if err != nil {
			return QueryPage{}, err
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return QueryPage{}, err
	}
	lobby, err := s.lobbyLocked(lobbyID)
	if err != nil {
		return QueryPage{}, err
	}
	yaps := make([]Yap, 0, len(lobby.Yaps))
	for id, data := range lobby.Yaps {
		yaps = append(yaps, Yap{ID: id, Data: append(json.RawMessage(nil), data...)})
	}
	sort.Slice(yaps, func(i, j int) bool { return yaps[i].ID < yaps[j].ID })
	return queryV1YapPage(s.path, lobbyID, options, values, cursor, nil, yaps, true)
}

// AggregateYaps groups resident Yaps without another unlock.
func (s *ProjectSession) AggregateYaps(lobbyID string, options AggregateOptions) ([]AggregateResult, error) {
	agg := strings.ToLower(strings.TrimSpace(options.Aggregate))
	switch agg {
	case "count", "sum", "avg", "min", "max":
	default:
		return nil, ErrInvalidRelationalSchema
	}
	if agg != "count" && !validFieldPath(options.Field) {
		return nil, ErrInvalidRelationalSchema
	}
	if options.GroupBy != "" && !validFieldPath(options.GroupBy) {
		return nil, ErrInvalidRelationalSchema
	}
	page, err := s.QueryYapPage(lobbyID, QueryOptions{Where: options.Where})
	if err != nil {
		return nil, err
	}
	return aggregateYaps(page.Yaps, options, agg)
}

// JoinYaps joins resident collections without another unlock.
func (s *ProjectSession) JoinYaps(options JoinOptions) ([]JoinRow, error) {
	s.mu.Lock()
	if err := s.refreshLocked(); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	relation, joinType, err := resolveRelation(s.project, options)
	project := s.project
	s.mu.Unlock()
	if err != nil {
		return nil, err
	}
	page, err := s.QueryYapPage(relation.FromLobbyID, QueryOptions{Where: options.Query.Where, OrderBy: options.Query.OrderBy})
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	if s.project != project {
		relation, joinType, err = resolveRelation(s.project, options)
		if err != nil {
			return nil, err
		}
	}
	return joinYaps(s.project, relation, joinType, page.Yaps, options)
}

// ListRelationalSchemas returns resident schemas.
func (s *ProjectSession) ListRelationalSchemas() ([]RelationalSchema, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	return listRelationalSchemas(s.project), nil
}

// GetRelationalSchema returns one resident schema.
func (s *ProjectSession) GetRelationalSchema(lobbyID string) (RelationalSchema, error) {
	schemas, err := s.ListRelationalSchemas()
	if err != nil {
		return RelationalSchema{}, err
	}
	for _, schema := range schemas {
		if schema.LobbyID == lobbyID {
			return schema, nil
		}
	}
	return RelationalSchema{}, ErrRelationalSchemaNotFound
}

// ListTimeSeries returns resident collections.
func (s *ProjectSession) ListTimeSeries() ([]TimeSeriesCollection, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	return listTimeSeries(s.project), nil
}

func (s *ProjectSession) matchingPoints(collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	if !validID(collectionID) || query.Limit < 0 || query.BucketMs < 0 {
		return nil, ErrInvalidTimeSeries
	}
	if query.Order != "" && query.Order != "asc" && query.Order != "desc" {
		return nil, ErrInvalidTimeSeries
	}
	if query.From != nil && query.To != nil && query.To.Before(*query.From) {
		return nil, ErrInvalidTimeSeries
	}
	if len(query.Tags) > maxTimeSeriesTags {
		return nil, ErrInvalidTimeSeries
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.refreshLocked(); err != nil {
		return nil, err
	}
	return matchingTimeSeriesPointsInProject(s.project, collectionID, query)
}

// QueryTimeSeries returns resident points in query order.
func (s *ProjectSession) QueryTimeSeries(collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	points, err := s.matchingPoints(collectionID, query)
	if err != nil {
		return nil, err
	}
	order := query.Order
	if order == "" {
		order = "asc"
	}
	sortTimeSeriesPoints(points, order)
	if query.Limit > 0 && len(points) > query.Limit {
		points = points[:query.Limit]
	}
	return points, nil
}

// LatestTimeSeries returns the newest resident point per series.
func (s *ProjectSession) LatestTimeSeries(collectionID string, query TimeSeriesQuery) ([]TimeSeriesPoint, error) {
	points, err := s.matchingPoints(collectionID, query)
	if err != nil {
		return nil, err
	}
	latest := map[string]TimeSeriesPoint{}
	for _, point := range points {
		key := timeSeriesSeriesKey(point)
		if current, exists := latest[key]; !exists || point.Timestamp.After(current.Timestamp) {
			latest[key] = point
		}
	}
	result := make([]TimeSeriesPoint, 0, len(latest))
	for _, point := range latest {
		result = append(result, point)
	}
	order := query.Order
	if order == "" {
		order = "desc"
	}
	sortTimeSeriesPoints(result, order)
	if query.Limit > 0 && len(result) > query.Limit {
		result = result[:query.Limit]
	}
	return result, nil
}

// AggregateTimeSeries aggregates resident points.
func (s *ProjectSession) AggregateTimeSeries(collectionID string, query TimeSeriesQuery) (TimeSeriesAggregate, error) {
	aggregate := strings.ToLower(strings.TrimSpace(query.Aggregate))
	if aggregate == "" {
		aggregate = "avg"
	}
	if !validTimeSeriesAggregate(aggregate) {
		return TimeSeriesAggregate{}, ErrInvalidTimeSeries
	}
	points, err := s.matchingPoints(collectionID, query)
	if err != nil {
		return TimeSeriesAggregate{}, err
	}
	result := TimeSeriesAggregate{Aggregate: aggregate, Count: len(points)}
	if len(points) == 0 {
		return result, nil
	}
	sortTimeSeriesPoints(points, "asc")
	first := points[0].Timestamp
	last := points[len(points)-1].Timestamp
	result.FirstAt = &first
	result.LastAt = &last
	value := aggregateTimeSeriesValue(points, aggregate)
	result.Value = &value
	return result, nil
}

// DownsampleTimeSeries buckets resident points.
func (s *ProjectSession) DownsampleTimeSeries(collectionID string, query TimeSeriesQuery) ([]TimeSeriesBucket, error) {
	aggregate := strings.ToLower(strings.TrimSpace(query.Aggregate))
	if aggregate == "" {
		aggregate = "avg"
	}
	if !validTimeSeriesAggregate(aggregate) || query.BucketMs <= 0 {
		return nil, ErrInvalidTimeSeries
	}
	points, err := s.matchingPoints(collectionID, query)
	if err != nil {
		return nil, err
	}
	bucketDuration := time.Duration(query.BucketMs) * time.Millisecond
	grouped := map[int64][]TimeSeriesPoint{}
	for _, point := range points {
		start := point.Timestamp.Truncate(bucketDuration).UnixMilli()
		grouped[start] = append(grouped[start], point)
	}
	starts := make([]int64, 0, len(grouped))
	for start := range grouped {
		starts = append(starts, start)
	}
	sort.Slice(starts, func(i, j int) bool { return starts[i] < starts[j] })
	buckets := make([]TimeSeriesBucket, 0, len(starts))
	for _, startMs := range starts {
		group := grouped[startMs]
		sortTimeSeriesPoints(group, "asc")
		start := time.UnixMilli(startMs).UTC()
		buckets = append(buckets, TimeSeriesBucket{
			Start: start, End: start.Add(bucketDuration), Aggregate: aggregate,
			Count: len(group), Value: aggregateTimeSeriesValue(group, aggregate),
		})
	}
	if query.Limit > 0 && len(buckets) > query.Limit {
		buckets = buckets[:query.Limit]
	}
	return buckets, nil
}

// QueryEvents pages resident events.
func (s *ProjectSession) QueryEvents(options EventQueryOptions) (EventPage, error) {
	events, err := s.ListEvents()
	if err != nil {
		return EventPage{}, err
	}
	return queryEventsFrom(events, s.path, options)
}
