package rizzbase

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const defaultCloudURL = "https://api.rizzbase.tech"

// Cloudflare refuses unsigned script signatures at the edge, so the SDK
// always introduces itself properly.
const cloudUserAgent = "rizzbase-go/1.3.0"

var cloudServerCodes = map[string]ErrorCode{
	"MISSING_API_KEY":       CodeMissingAPIKey,
	"INVALID_API_KEY":       CodeInvalidAPIKey,
	"NOT_FOUND":             CodeNotFound,
	"VERSION_CONFLICT":      CodeVersionConflict,
	"PROJECT_LIMIT_REACHED": CodeProjectLimitReached,
	"STORAGE_LIMIT_REACHED": CodeStorageLimitReached,
	"VALIDATION_FAILED":     CodeValidationFailed,
}

// CloudProject is one project record as the cloud knows it. The file itself
// stays local or in cloud storage; this is only the record.
type CloudProject struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	SizeBytes int64  `json:"sizeBytes"`
	Version   int    `json:"version"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
	Role      string `json:"role"`
}

// CloudKey is one API key record. The plain key exists only on the value
// CreateKey returns, in the moment it is created, and never again.
type CloudKey struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	APIKey     string  `json:"apiKey"`
	CreatedAt  string  `json:"createdAt"`
	LastUsedAt *string `json:"lastUsedAt"`
	RevokedAt  *string `json:"revokedAt"`
}

// CloudUsage is account usage against the current allowance.
type CloudUsage struct {
	ProjectCount      int   `json:"projectCount"`
	ProjectLimit      int   `json:"projectLimit"`
	StorageBytes      int64 `json:"storageBytes"`
	StorageLimitBytes int64 `json:"storageLimitBytes"`
}

// CloudPack is one encrypted change pack as the cloud orders it. The pack
// bytes are ciphertext sealed on the sending device. The cloud holds
// routing facts only and never record content.
type CloudPack struct {
	ID          string `json:"id"`
	ProjectID   string `json:"projectId"`
	BaseVersion int    `json:"baseVersion"`
	Version     int    `json:"version"`
	DeviceID    string `json:"deviceId"`
	SizeBytes   int64  `json:"sizeBytes"`
	CreatedAt   string `json:"createdAt"`
}

// CloudPackList holds packs newer than a version, oldest first, with the
// current project version so a device knows when it has caught up.
type CloudPackList struct {
	CurrentVersion int         `json:"currentVersion"`
	Packs          []CloudPack `json:"packs"`
}

// CloudObject is one encrypted storage object record. Bytes are
// ciphertext sealed on the device; the record holds an opaque id, size
// and timestamps only.
type CloudObject struct {
	ID        string `json:"id"`
	ProjectID string `json:"projectId"`
	SizeBytes int64  `json:"sizeBytes"`
	CreatedAt string `json:"createdAt"`
	UpdatedAt string `json:"updatedAt"`
}

// CloudMember is one project member. Role is owner, editor or viewer.
type CloudMember struct {
	UserID    string `json:"userId"`
	Email     string `json:"email"`
	Role      string `json:"role"`
	CreatedAt string `json:"createdAt"`
}

// CloudSyncWork describes the local file handed to a sync callback.
type CloudSyncWork struct {
	Path    string
	Version int
	Pulled  bool
}

// CloudSyncResult records the versions involved in one completed sync.
type CloudSyncResult struct {
	StartingVersion int
	Pulled          bool
	Version         int
}

type cloudConfig struct {
	baseURL string
	timeout time.Duration
}

// CloudOption configures a CloudClient.
type CloudOption func(*cloudConfig) error

// WithCloudBaseURL overrides the API base URL. It takes precedence over the
// RIZZBASE_CLOUD_URL environment variable.
func WithCloudBaseURL(url string) CloudOption {
	return func(c *cloudConfig) error {
		if strings.TrimSpace(url) == "" {
			return invalid("baseUrl must not be empty.")
		}
		c.baseURL = url
		return nil
	}
}

// WithCloudTimeout sets the per request timeout. Default: 60 seconds.
func WithCloudTimeout(timeout time.Duration) CloudOption {
	return func(c *cloudConfig) error {
		if timeout <= 0 {
			return invalid("timeout must be positive.")
		}
		c.timeout = timeout
		return nil
	}
}

// CloudClient is a client for the Mini Cloud API. One client acts for one
// account, using one API key. Cloud mode moves the encrypted Project file
// between the local machine and the cloud, nothing more: pull the file down,
// work on it with the local engine exactly as before, then push it back. The
// server only ever holds ciphertext, and every push carries the version the
// writer started from, so a stale copy can never overwrite fresh work.
type CloudClient struct {
	apiKey  string
	baseURL string
	http    *http.Client
}

// NewCloud builds a CloudClient. An empty apiKey falls back to the
// RIZZBASE_CLOUD_API_KEY environment variable.
func NewCloud(apiKey string, options ...CloudOption) (*CloudClient, error) {
	key := apiKey
	if key == "" {
		key = os.Getenv("RIZZBASE_CLOUD_API_KEY")
	}
	if key == "" {
		return nil, &Error{
			Code:    CodeMissingAPIKey,
			Message: "No cloud API key. Pass apiKey or set the RIZZBASE_CLOUD_API_KEY environment variable.",
		}
	}
	cfg := cloudConfig{baseURL: os.Getenv("RIZZBASE_CLOUD_URL"), timeout: 60 * time.Second}
	if cfg.baseURL == "" {
		cfg.baseURL = defaultCloudURL
	}
	for _, option := range options {
		if err := option(&cfg); err != nil {
			return nil, err
		}
	}
	return &CloudClient{
		apiKey:  key,
		baseURL: strings.TrimRight(cfg.baseURL, "/"),
		http:    &http.Client{Timeout: cfg.timeout},
	}, nil
}

// segment encodes one id as a single path segment. An id such as
// ../../keys, if it ever arrives from untrusted input, must never
// retarget the call to another API route under the caller's key.
func segment(id string) string {
	return url.PathEscape(id)
}

func (c *CloudClient) request(ctx context.Context, method, path string, body io.Reader, headers map[string]string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return nil, sdkError(CodeCloudUnreachable, "The cloud request could not be built.", err)
	}
	req.Header.Set("X-Api-Key", c.apiKey)
	req.Header.Set("User-Agent", cloudUserAgent)
	for name, value := range headers {
		req.Header.Set(name, value)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, sdkError(CodeCloudUnreachable, "The cloud could not be reached.", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		defer resp.Body.Close()
		return nil, cloudHTTPError(resp)
	}
	return resp, nil
}

func cloudHTTPError(resp *http.Response) error {
	code := CodeCloudHTTPError
	message := fmt.Sprintf("The cloud answered with status %d.", resp.StatusCode)
	var payload struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20)); err == nil {
		if json.Unmarshal(raw, &payload) == nil {
			if known, ok := cloudServerCodes[payload.Error.Code]; ok {
				code = known
			}
			if payload.Error.Message != "" {
				message = payload.Error.Message
			}
		}
	}
	return &Error{Code: code, Message: message, Context: map[string]any{"status": resp.StatusCode}}
}

func (c *CloudClient) json(ctx context.Context, method, path string, body any, headers map[string]string, out any) error {
	var reader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return sdkError(CodeInvalidArgument, "The request body could not be encoded.", err)
		}
		reader = bytes.NewReader(raw)
		if headers == nil {
			headers = map[string]string{}
		}
		headers["Content-Type"] = "application/json"
	}
	resp, err := c.request(ctx, method, path, reader, headers)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if out == nil {
		_, err := io.Copy(io.Discard, resp.Body)
		return err
	}
	return json.NewDecoder(resp.Body).Decode(out)
}

// ListProjects returns the account projects, newest update first.
func (c *CloudClient) ListProjects(ctx context.Context) ([]CloudProject, error) {
	var payload struct {
		Projects []CloudProject `json:"projects"`
	}
	if err := c.json(ctx, http.MethodGet, "/projects", nil, nil, &payload); err != nil {
		return nil, err
	}
	return payload.Projects, nil
}

// CreateProject creates an empty cloud project at version 1, ready for its
// first push with expected version 1.
func (c *CloudClient) CreateProject(ctx context.Context, name string) (CloudProject, error) {
	if strings.TrimSpace(name) == "" {
		return CloudProject{}, invalid("A project name must be a non empty string.")
	}
	var payload struct {
		Project CloudProject `json:"project"`
	}
	err := c.json(ctx, http.MethodPost, "/projects", map[string]string{"name": name}, nil, &payload)
	return payload.Project, err
}

// Pull downloads the encrypted project file to destination and returns the
// version pulled. The write lands through a temp file in the same folder,
// so a failed pull never truncates a good local copy.
func (c *CloudClient) Pull(ctx context.Context, projectID, destination string) (int, error) {
	if strings.TrimSpace(projectID) == "" {
		return 0, invalid("projectID must be a non empty string.")
	}
	resp, err := c.request(ctx, http.MethodGet, "/projects/"+segment(projectID)+"/file", nil, nil)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	versionHeader := resp.Header.Get("X-Project-Version")
	if versionHeader == "" {
		return 0, &Error{Code: CodeCloudHTTPError, Message: "The cloud answered without a project version."}
	}
	version, err := strconv.Atoi(versionHeader)
	if err != nil {
		return 0, &Error{Code: CodeCloudHTTPError, Message: "The cloud answered with an unreadable project version."}
	}
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, sdkError(CodeCloudUnreachable, "The download broke partway.", err)
	}
	target, err := filepath.Abs(destination)
	if err != nil {
		return 0, err
	}
	dir := filepath.Dir(target)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return 0, err
	}
	temp, err := os.CreateTemp(dir, filepath.Base(target)+".*.part")
	if err != nil {
		return 0, err
	}
	tempName := temp.Name()
	if _, err := temp.Write(data); err != nil {
		temp.Close()
		os.Remove(tempName)
		return 0, err
	}
	if err := temp.Close(); err != nil {
		os.Remove(tempName)
		return 0, err
	}
	if err := os.Rename(tempName, target); err != nil {
		os.Remove(tempName)
		return 0, err
	}
	return version, nil
}

// Push uploads the encrypted project file from source. expectedVersion is
// the version the work started from, normally the one Pull returned. It
// returns the new version. A stale start fails with CodeVersionConflict and
// nothing is written on the server.
func (c *CloudClient) Push(ctx context.Context, projectID, source string, expectedVersion int) (int, error) {
	if strings.TrimSpace(projectID) == "" {
		return 0, invalid("projectID must be a non empty string.")
	}
	if expectedVersion < 1 {
		return 0, invalid("expectedVersion must be the integer version the work started from.")
	}
	data, err := os.ReadFile(source)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, &Error{Code: CodeFileNotFound, Message: fmt.Sprintf("There is no file to push at %s.", source), Cause: err}
		}
		return 0, err
	}
	resp, err := c.request(ctx, http.MethodPut, "/projects/"+segment(projectID)+"/file", bytes.NewReader(data), map[string]string{
		"X-Expected-Version": strconv.Itoa(expectedVersion),
	})
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	var payload struct {
		Project struct {
			Version int `json:"version"`
		} `json:"project"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return 0, sdkError(CodeCloudHTTPError, "The cloud answered with an unreadable push result.", err)
	}
	return payload.Project.Version, nil
}

// Sync pulls, runs local work, then pushes with the pulled version. If
// another writer wins during the work, the changed local file is copied
// aside, the fresh cloud copy is pulled back to localPath, and
// CodeVersionConflict is returned with conflictPath and freshVersion in
// Error.Context. Nothing is overwritten on the server.
func (c *CloudClient) Sync(ctx context.Context, projectID, localPath string, work func(context.Context, CloudSyncWork) error) (CloudSyncResult, error) {
	if strings.TrimSpace(projectID) == "" {
		return CloudSyncResult{}, invalid("projectID must be a non empty string.")
	}
	if strings.TrimSpace(localPath) == "" {
		return CloudSyncResult{}, invalid("localPath must be a non empty string.")
	}
	if work == nil {
		return CloudSyncResult{}, invalid("work must not be nil.")
	}
	projects, err := c.ListProjects(ctx)
	if err != nil {
		return CloudSyncResult{}, err
	}
	var project *CloudProject
	for i := range projects {
		if projects[i].ID == projectID {
			project = &projects[i]
			break
		}
	}
	if project == nil {
		return CloudSyncResult{}, &Error{Code: CodeNotFound, Message: "That project does not exist."}
	}
	target, err := filepath.Abs(localPath)
	if err != nil {
		return CloudSyncResult{}, err
	}
	startingVersion := project.Version
	pulled := false
	version, err := c.Pull(ctx, projectID, target)
	if err == nil {
		startingVersion = version
		pulled = true
	} else {
		if !isErrorCode(err, CodeNotFound) || project.SizeBytes != 0 {
			return CloudSyncResult{}, err
		}
	}
	if err := work(ctx, CloudSyncWork{Path: target, Version: startingVersion, Pulled: pulled}); err != nil {
		return CloudSyncResult{}, err
	}
	version, err = c.Push(ctx, projectID, target, startingVersion)
	if err == nil {
		return CloudSyncResult{StartingVersion: startingVersion, Pulled: pulled, Version: version}, nil
	}
	if !isErrorCode(err, CodeVersionConflict) {
		return CloudSyncResult{}, err
	}
	conflictPath := fmt.Sprintf("%s.conflict-%d", target, time.Now().UnixMilli())
	data, readErr := os.ReadFile(target)
	if readErr != nil {
		return CloudSyncResult{}, readErr
	}
	if writeErr := os.WriteFile(conflictPath, data, 0o600); writeErr != nil {
		return CloudSyncResult{}, writeErr
	}
	freshVersion, pullErr := c.Pull(ctx, projectID, target)
	context := map[string]any{
		"conflictPath":    conflictPath,
		"localPath":       target,
		"startingVersion": startingVersion,
	}
	if pullErr == nil {
		context["freshVersion"] = freshVersion
	}
	return CloudSyncResult{}, &Error{
		Code:    CodeVersionConflict,
		Message: "The project changed while you worked. Your copy was saved aside and the fresh copy was pulled. Reapply your changes, then sync again.",
		Context: context,
		Cause:   err,
	}
}

func validDeviceID(deviceID string) bool {
	if len(deviceID) < 1 || len(deviceID) > 64 {
		return false
	}
	for _, r := range deviceID {
		if (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '.' && r != '_' && r != '-' {
			return false
		}
	}
	return true
}

// PushPack uploads one encrypted change pack for real time sync. The
// caller seals the pack with the project key first; this client moves
// ciphertext only. expectedVersion is the version the changes started
// from. A stale start fails with CodeVersionConflict, the pack is not
// stored, and the local copy stays untouched for reapply. It returns the
// stored pack, whose version is the new project version.
func (c *CloudClient) PushPack(ctx context.Context, projectID string, pack []byte, expectedVersion int, deviceID string) (CloudPack, error) {
	if strings.TrimSpace(projectID) == "" {
		return CloudPack{}, invalid("projectID must be a non empty string.")
	}
	if len(pack) == 0 {
		return CloudPack{}, invalid("pack must be non empty ciphertext bytes.")
	}
	if expectedVersion < 1 {
		return CloudPack{}, invalid("expectedVersion must be the integer version the work started from.")
	}
	if !validDeviceID(deviceID) {
		return CloudPack{}, invalid("deviceID must be a plain label of letters, digits, dots, underscores or dashes.")
	}
	resp, err := c.request(ctx, http.MethodPost, "/projects/"+segment(projectID)+"/packs", bytes.NewReader(pack), map[string]string{
		"X-Expected-Version": strconv.Itoa(expectedVersion),
		"X-Device-Id":        deviceID,
	})
	if err != nil {
		return CloudPack{}, err
	}
	defer resp.Body.Close()
	var payload struct {
		Pack CloudPack `json:"pack"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return CloudPack{}, sdkError(CodeCloudHTTPError, "The cloud answered with an unreadable pack result.", err)
	}
	return payload.Pack, nil
}

// ListPacks lists packs newer than sinceVersion, oldest first, so a
// device can catch up in order. Metadata only; fetch bytes with PullPack.
func (c *CloudClient) ListPacks(ctx context.Context, projectID string, sinceVersion int) (CloudPackList, error) {
	if strings.TrimSpace(projectID) == "" {
		return CloudPackList{}, invalid("projectID must be a non empty string.")
	}
	if sinceVersion < 0 {
		return CloudPackList{}, invalid("sinceVersion must be a non negative integer.")
	}
	var payload CloudPackList
	err := c.json(ctx, http.MethodGet, "/projects/"+segment(projectID)+"/packs?since="+strconv.Itoa(sinceVersion), nil, nil, &payload)
	return payload, err
}

// PullPack downloads one pack as ciphertext bytes. Decrypt and apply
// locally; the cloud never sees plain records.
func (c *CloudClient) PullPack(ctx context.Context, projectID, packID string) ([]byte, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, invalid("projectID must be a non empty string.")
	}
	if strings.TrimSpace(packID) == "" {
		return nil, invalid("packID must be a non empty string.")
	}
	resp, err := c.request(ctx, http.MethodGet, "/projects/"+segment(projectID)+"/packs/"+segment(packID), nil, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, sdkError(CodeCloudUnreachable, "The download broke partway.", err)
	}
	return data, nil
}

func validObjectID(objectID string) bool {
	if len(objectID) < 1 || len(objectID) > 128 || strings.Contains(objectID, "..") {
		return false
	}
	for i, r := range objectID {
		plain := (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9')
		if i == 0 && !plain {
			return false
		}
		if !plain && r != '.' && r != '_' && r != '-' {
			return false
		}
	}
	return true
}

// PutObject stores one encrypted object beside a project. Seal the
// bytes on the device first and choose an opaque object id, never a
// plain file name.
func (c *CloudClient) PutObject(ctx context.Context, projectID, objectID string, data []byte) (CloudObject, error) {
	if strings.TrimSpace(projectID) == "" {
		return CloudObject{}, invalid("projectID must be a non empty string.")
	}
	if !validObjectID(objectID) {
		return CloudObject{}, invalid("objectID must be an opaque label of letters, digits, dots, underscores or dashes.")
	}
	if len(data) == 0 {
		return CloudObject{}, invalid("data must be non empty ciphertext bytes.")
	}
	resp, err := c.request(ctx, http.MethodPut, "/projects/"+segment(projectID)+"/objects/"+segment(objectID), bytes.NewReader(data), nil)
	if err != nil {
		return CloudObject{}, err
	}
	defer resp.Body.Close()
	var payload struct {
		Object CloudObject `json:"object"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return CloudObject{}, sdkError(CodeCloudHTTPError, "The cloud answered with an unreadable object result.", err)
	}
	return payload.Object, nil
}

// ListObjects lists storage object records for a project. Metadata only.
func (c *CloudClient) ListObjects(ctx context.Context, projectID string) ([]CloudObject, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, invalid("projectID must be a non empty string.")
	}
	var payload struct {
		Objects []CloudObject `json:"objects"`
	}
	err := c.json(ctx, http.MethodGet, "/projects/"+segment(projectID)+"/objects", nil, nil, &payload)
	return payload.Objects, err
}

// GetObject downloads one object as ciphertext bytes. Decrypt locally.
func (c *CloudClient) GetObject(ctx context.Context, projectID, objectID string) ([]byte, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, invalid("projectID must be a non empty string.")
	}
	if strings.TrimSpace(objectID) == "" {
		return nil, invalid("objectID must be a non empty string.")
	}
	resp, err := c.request(ctx, http.MethodGet, "/projects/"+segment(projectID)+"/objects/"+segment(objectID), nil, nil)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, sdkError(CodeCloudUnreachable, "The download broke partway.", err)
	}
	return data, nil
}

// DeleteObject deletes one storage object and frees its allowance.
func (c *CloudClient) DeleteObject(ctx context.Context, projectID, objectID string) error {
	if strings.TrimSpace(projectID) == "" {
		return invalid("projectID must be a non empty string.")
	}
	if strings.TrimSpace(objectID) == "" {
		return invalid("objectID must be a non empty string.")
	}
	return c.json(ctx, http.MethodDelete, "/projects/"+segment(projectID)+"/objects/"+segment(objectID), nil, nil, nil)
}

func isErrorCode(err error, code ErrorCode) bool {
	type causer interface{ Unwrap() error }
	for err != nil {
		if sdkErr, ok := err.(*Error); ok && sdkErr.Code == code {
			return true
		}
		unwrapper, ok := err.(causer)
		if !ok {
			return false
		}
		err = unwrapper.Unwrap()
	}
	return false
}

// ListMembers lists project members. Any member may read the list.
func (c *CloudClient) ListMembers(ctx context.Context, projectID string) ([]CloudMember, error) {
	if strings.TrimSpace(projectID) == "" {
		return nil, invalid("projectID must be a non empty string.")
	}
	var payload struct {
		Members []CloudMember `json:"members"`
	}
	err := c.json(ctx, http.MethodGet, "/projects/"+segment(projectID)+"/members", nil, nil, &payload)
	return payload.Members, err
}

// AddMember adds or updates a member by email. Owner only. Role is
// editor or viewer; ownership never moves by invite.
func (c *CloudClient) AddMember(ctx context.Context, projectID, email, role string) (CloudMember, error) {
	if strings.TrimSpace(projectID) == "" {
		return CloudMember{}, invalid("projectID must be a non empty string.")
	}
	if role != "editor" && role != "viewer" {
		return CloudMember{}, invalid("role must be editor or viewer.")
	}
	body, err := json.Marshal(map[string]string{"email": email, "role": role})
	if err != nil {
		return CloudMember{}, err
	}
	var payload struct {
		Member CloudMember `json:"member"`
	}
	err = c.json(ctx, http.MethodPost, "/projects/"+segment(projectID)+"/members", bytes.NewReader(body), map[string]string{"content-type": "application/json"}, &payload)
	return payload.Member, err
}

// RemoveMember removes a member at once. Owner only.
func (c *CloudClient) RemoveMember(ctx context.Context, projectID, userID string) error {
	if strings.TrimSpace(projectID) == "" {
		return invalid("projectID must be a non empty string.")
	}
	if strings.TrimSpace(userID) == "" {
		return invalid("userID must be a non empty string.")
	}
	return c.json(ctx, http.MethodDelete, "/projects/"+segment(projectID)+"/members/"+segment(userID), nil, nil, nil)
}

// ListKeys returns account key records. Plain keys are never returned.
func (c *CloudClient) ListKeys(ctx context.Context) ([]CloudKey, error) {
	var payload struct {
		Keys []CloudKey `json:"keys"`
	}
	if err := c.json(ctx, http.MethodGet, "/keys", nil, nil, &payload); err != nil {
		return nil, err
	}
	return payload.Keys, nil
}

// Usage returns account usage against the current allowance.
func (c *CloudClient) Usage(ctx context.Context) (CloudUsage, error) {
	var usage CloudUsage
	err := c.json(ctx, http.MethodGet, "/usage", nil, nil, &usage)
	return usage, err
}

// CreateKey creates a new API key on the account. The plain key rides on
// the returned value once and is never shown again.
func (c *CloudClient) CreateKey(ctx context.Context, name string) (CloudKey, error) {
	body := map[string]string{}
	if name != "" {
		body["name"] = name
	}
	var payload struct {
		Key CloudKey `json:"key"`
	}
	err := c.json(ctx, http.MethodPost, "/keys", body, nil, &payload)
	return payload.Key, err
}

// RevokeKey revokes one of the account keys. Revoking takes effect at once.
func (c *CloudClient) RevokeKey(ctx context.Context, keyID string) error {
	if strings.TrimSpace(keyID) == "" {
		return invalid("keyID must be a non empty string.")
	}
	return c.json(ctx, http.MethodDelete, "/keys/"+segment(keyID), nil, nil, nil)
}
