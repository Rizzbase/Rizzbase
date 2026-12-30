package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"io"
	"time"

	"rizzbase/engine/core"
	"rizzbase/engine/storage"
)

// Session protocol version one: newline delimited JSON over stdin and
// stdout. The first frame is session.hello, the second session.unlock
// carrying path and passphrase through the pipe only. Later frames are
// ordinary operations without path or passphrase. Requests run serially
// for one project. Standard error is never used for protocol data.
const (
	sessionProtocolVersion = 1
	maxSessionRequestBytes = 64 << 10
	maxSessionResponseByte = 64 << 20
	defaultIdleTimeoutMs   = 5 * 60 * 1000
)

type sessionFrame struct {
	ID int64 `json:"id"`
	request
	IdleTimeoutMs int `json:"idleTimeoutMs,omitempty"`
}

type sessionInfo struct {
	ProtocolVersion      int    `json:"protocolVersion"`
	EngineVersion        string `json:"engineVersion"`
	ProjectFormatVersion int    `json:"projectFormatVersion"`
	MaxRequestBytes      int    `json:"maxRequestBytes"`
	MaxResponseBytes     int    `json:"maxResponseBytes"`
}

type sessionResponse struct {
	ID int64 `json:"id"`
	response
	Session *sessionInfo `json:"session,omitempty"`
}

var sessionAllowedFields = map[string]bool{
	"id": true, "operation": true, "path": true, "indexName": true,
	"fieldPath": true, "destinationPath": true, "backupPath": true,
	"lobbyId": true, "yapId": true, "name": true, "data": true,
	"yaps": true, "passphrase": true, "lockWaitMs": true, "query": true,
	"identityPassphrase": true, "identityEnvelope": true,
	"trustedOwner": true, "operationKey": true, "deleted": true,
	"members": true, "membership": true, "operations": true,
	"kind": true, "source": true, "eventQuery": true, "mutations": true,
	"timeSeriesId": true, "retentionMs": true, "points": true,
	"timeSeriesQuery": true, "before": true, "schema": true,
	"aggregateOptions": true, "joinOptions": true, "idleTimeoutMs": true,
}

func runSession(input io.Reader, output io.Writer) int {
	lines := make(chan []byte, 1)
	go func() {
		reader := bufio.NewReaderSize(input, 4096)
		for {
			line, err := readBoundedLine(reader, maxSessionRequestBytes)
			if len(line) > 0 {
				lines <- line
			}
			if err != nil {
				close(lines)
				return
			}
		}
	}()
	encoder := json.NewEncoder(output)
	var session *core.ProjectSession
	var projectPath, passphrase string
	idleTimeout := time.Duration(defaultIdleTimeoutMs) * time.Millisecond
	helloSeen := false
	defer func() {
		if session != nil {
			session.Close()
		}
	}()
	for {
		var line []byte
		var ok bool
		if session == nil {
			line, ok = <-lines
		} else {
			timer := time.NewTimer(idleTimeout)
			select {
			case line, ok = <-lines:
				timer.Stop()
			case <-timer.C:
				// Idle expiry clears key material and decoded state.
				session.Close()
				session = nil
				passphrase = ""
				return 0
			}
		}
		if !ok {
			return 0
		}
		frame, code, err := decodeSessionFrame(line)
		clear(line)
		if err != nil {
			// Malformed protocol frames close the session.
			_ = encoder.Encode(sessionResponse{ID: frame.ID, response: response{OK: false, Error: err.Error(), ErrorCode: code}})
			return 1
		}
		res, closeSession := handleSessionFrame(frame, &session, &projectPath, &passphrase, &idleTimeout, &helloSeen)
		if err := encoder.Encode(res); err != nil {
			return 1
		}
		if closeSession {
			return 0
		}
	}
}

func readBoundedLine(reader *bufio.Reader, limit int) ([]byte, error) {
	line := make([]byte, 0, 4096)
	for {
		chunk, err := reader.ReadSlice('\n')
		line = append(line, chunk...)
		if len(line) > limit+1 {
			return line, errors.New("session frame exceeds size limit")
		}
		if err == bufio.ErrBufferFull {
			continue
		}
		return line, err
	}
}

func decodeSessionFrame(line []byte) (sessionFrame, string, error) {
	var frame sessionFrame
	if len(line) > maxSessionRequestBytes+1 {
		return frame, "SESSION_FRAME_TOO_LARGE", errors.New("session frame exceeds 64 KiB")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(line, &fields); err != nil {
		return frame, "SESSION_PROTOCOL_ERROR", errors.New("invalid session frame")
	}
	for field := range fields {
		if !sessionAllowedFields[field] {
			return frame, "SESSION_PROTOCOL_ERROR", errors.New("unknown session frame field")
		}
	}
	if err := json.Unmarshal(line, &frame); err != nil {
		return frame, "SESSION_PROTOCOL_ERROR", errors.New("invalid session frame")
	}
	if frame.LockWaitMs < 0 || frame.LockWaitMs > 60_000 {
		return frame, "INVALID_ARGUMENT", errors.New("lockWaitMs must be between 0 and 60000")
	}
	return frame, "", nil
}

func sessionError(id int64, code, message string) sessionResponse {
	return sessionResponse{ID: id, response: response{OK: false, Error: message, ErrorCode: code}}
}

func handleSessionFrame(
	frame sessionFrame,
	session **core.ProjectSession,
	projectPath, passphrase *string,
	idleTimeout *time.Duration,
	helloSeen *bool,
) (sessionResponse, bool) {
	req := frame.request
	switch req.Operation {
	case "session.hello":
		*helloSeen = true
		return sessionResponse{ID: frame.ID, response: response{OK: true}, Session: &sessionInfo{
			ProtocolVersion: sessionProtocolVersion, EngineVersion: version,
			ProjectFormatVersion: projectFormatVersion,
			MaxRequestBytes:      maxSessionRequestBytes, MaxResponseBytes: maxSessionResponseByte,
		}}, false
	case "session.close":
		if *session != nil {
			(*session).Close()
			*session = nil
		}
		*passphrase = ""
		return sessionResponse{ID: frame.ID, response: response{OK: true}}, true
	case "session.unlock":
		if !*helloSeen {
			return sessionError(frame.ID, "SESSION_PROTOCOL_ERROR", "session.hello must come before session.unlock"), false
		}
		if *session != nil {
			return sessionError(frame.ID, "SESSION_ALREADY_UNLOCKED", "session is already unlocked for one project"), false
		}
		if req.Path == "" || req.Passphrase == "" {
			return sessionError(frame.ID, "INVALID_ARGUMENT", "session.unlock requires path and passphrase"), false
		}
		if frame.IdleTimeoutMs < 0 || frame.IdleTimeoutMs > 24*60*60*1000 {
			return sessionError(frame.ID, "INVALID_ARGUMENT", "idleTimeoutMs is out of range"), false
		}
		unlocked, err := core.OpenProjectSession(req.Path, req.Passphrase)
		if err != nil {
			return sessionOpError(frame.ID, err), false
		}
		*session = unlocked
		*projectPath = req.Path
		*passphrase = req.Passphrase
		if frame.IdleTimeoutMs > 0 {
			*idleTimeout = time.Duration(frame.IdleTimeoutMs) * time.Millisecond
		}
		return sessionResponse{ID: frame.ID, response: response{OK: true}}, false
	case "create", "create.paged":
		if *session != nil {
			return sessionError(frame.ID, "SESSION_ALREADY_UNLOCKED", "create a project before unlocking the session"), false
		}
		res, err := executeRequest(req)
		if err != nil {
			return sessionOpError(frame.ID, err), false
		}
		return sessionResponse{ID: frame.ID, response: res}, false
	}
	if *session == nil {
		return sessionError(frame.ID, "SESSION_NOT_UNLOCKED", "session.unlock must come before operations"), false
	}
	if req.Path != "" && req.Path != *projectPath {
		return sessionError(frame.ID, "SESSION_PROJECT_MISMATCH", "session is bound to a different project"), false
	}
	if req.Passphrase != "" {
		return sessionError(frame.ID, "SESSION_PROTOCOL_ERROR", "passphrase is accepted only in session.unlock"), false
	}
	res, err := executeSessionOperation(*session, req, *projectPath, *passphrase)
	if err != nil {
		return sessionOpError(frame.ID, err), false
	}
	return sessionResponse{ID: frame.ID, response: res}, false
}

func sessionOpError(id int64, err error) sessionResponse {
	res := sessionError(id, errorCode(err), err.Error())
	var busy *storage.BusyError
	if errors.As(err, &busy) {
		res.ErrorContext = &busy.Lock
	}
	if errors.Is(err, storage.ErrSnapshotChanged) {
		res.ErrorCode = "SESSION_SNAPSHOT_CHANGED"
	}
	if errors.Is(err, core.ErrSessionClosed) {
		res.ErrorCode = "SESSION_CLOSED"
	}
	return res
}

func executeSessionOperation(session *core.ProjectSession, req request, path, passphrase string) (response, error) {
	res := response{OK: true}
	lockWait := time.Duration(req.LockWaitMs) * time.Millisecond
	var err error
	switch req.Operation {
	case "open":
		res.Project, err = session.Project()
	case "lobby.create":
		var lobby core.Lobby
		lobby, err = session.CreateLobby(req.Name, lockWait)
		res.Lobby = &lobby
	case "lobby.list":
		res.Lobbies, err = session.ListLobbies()
	case "lobby.delete":
		err = session.DeleteLobby(req.LobbyID, lockWait)
	case "project.batch":
		err = session.ApplyBatch(req.Mutations, lockWait)
	case "event.append":
		if len(req.Data) == 0 || !json.Valid(req.Data) {
			return response{}, errors.New("event.append requires valid JSON data")
		}
		var event core.Event
		event, err = session.AppendEvent(req.Kind, req.Source, req.Data, lockWait)
		if err == nil {
			res.Event = &event
		}
	case "event.list":
		res.Events, err = session.ListEvents()
	case "event.query":
		var page core.EventPage
		page, err = session.QueryEvents(req.EventQuery)
		if err == nil {
			res.Events = page.Events
			res.EventPage = &page
		}
	case "yap.create":
		if len(req.Data) == 0 || !json.Valid(req.Data) {
			return response{}, errors.New("yap.create requires valid JSON data")
		}
		err = session.CreateYap(req.LobbyID, req.YapID, req.Data, lockWait)
		if err == nil {
			res.Yap = &core.Yap{ID: req.YapID, Data: req.Data}
		}
	case "yap.bulkCreate":
		res.Yaps, err = session.CreateYaps(req.LobbyID, req.Yaps, lockWait)
	case "yap.get":
		res.Data, err = session.GetYap(req.LobbyID, req.YapID)
	case "yap.list":
		res.Yaps, err = session.ListYaps(req.LobbyID)
	case "yap.query":
		var page core.QueryPage
		page, err = session.QueryYapPage(req.LobbyID, req.Query)
		if err == nil {
			res.Yaps = page.Yaps
			res.Page = &page
		}
	case "yap.update":
		if len(req.Data) == 0 || !json.Valid(req.Data) {
			return response{}, errors.New("yap.update requires valid JSON data")
		}
		err = session.UpdateYap(req.LobbyID, req.YapID, req.Data, lockWait)
		if err == nil {
			res.Yap = &core.Yap{ID: req.YapID, Data: req.Data}
		}
	case "yap.delete":
		err = session.DeleteYap(req.LobbyID, req.YapID, lockWait)
	case "relation.schema.set":
		if req.Schema == nil {
			return response{}, errors.New("relation.schema.set requires schema")
		}
		var schema core.RelationalSchema
		schema, err = session.SetRelationalSchema(*req.Schema, lockWait)
		if err == nil {
			res.Schema = &schema
		}
	case "relation.schema.get":
		var schema core.RelationalSchema
		schema, err = session.GetRelationalSchema(req.LobbyID)
		if err == nil {
			res.Schema = &schema
		}
	case "relation.schema.list":
		res.Schemas, err = session.ListRelationalSchemas()
	case "relation.schema.delete":
		err = session.DeleteRelationalSchema(req.LobbyID, lockWait)
	case "yap.aggregate":
		res.Aggregates, err = session.AggregateYaps(req.LobbyID, req.AggregateOptions)
	case "yap.join":
		res.JoinRows, err = session.JoinYaps(req.JoinOptions)
	case "timeseries.create":
		var collection core.TimeSeriesCollection
		collection, err = session.CreateTimeSeries(req.Name, req.RetentionMs, lockWait)
		if err == nil {
			res.TimeSeries = &collection
		}
	case "timeseries.list":
		res.TimeSeriesList, err = session.ListTimeSeries()
	case "timeseries.delete":
		err = session.DeleteTimeSeries(req.TimeSeriesID, lockWait)
	case "timeseries.append":
		res.Points, err = session.AppendTimeSeriesPoints(req.TimeSeriesID, req.Points, lockWait)
	case "timeseries.query":
		res.Points, err = session.QueryTimeSeries(req.TimeSeriesID, req.TimeSeriesQuery)
	case "timeseries.latest":
		res.Points, err = session.LatestTimeSeries(req.TimeSeriesID, req.TimeSeriesQuery)
	case "timeseries.aggregate":
		var aggregate core.TimeSeriesAggregate
		aggregate, err = session.AggregateTimeSeries(req.TimeSeriesID, req.TimeSeriesQuery)
		if err == nil {
			res.Aggregate = &aggregate
		}
	case "timeseries.downsample":
		res.Buckets, err = session.DownsampleTimeSeries(req.TimeSeriesID, req.TimeSeriesQuery)
	case "timeseries.prune":
		if req.Before == nil {
			return response{}, errors.New("timeseries.prune requires before")
		}
		var pruned int
		pruned, err = session.PruneTimeSeries(req.TimeSeriesID, *req.Before, lockWait)
		if err == nil {
			res.Pruned = &pruned
		}
	default:
		// Doctor, index, sync, import and migrate keep the ordinary
		// path based route inside the session process. The resident
		// cache reloads on the next read.
		legacy := req
		legacy.Path = path
		legacy.Passphrase = passphrase
		res, err = executeRequest(legacy)
		session.Invalidate()
		return res, err
	}
	if err != nil {
		return response{}, err
	}
	return res, nil
}
