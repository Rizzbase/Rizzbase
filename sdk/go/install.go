package rizzbase

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

const (
	defaultReleaseBaseURL = "https://github.com/Rizzbase/Rizzbase/releases/download"
	defaultReleaseAPIURL  = "https://api.github.com/repos/Rizzbase/Rizzbase/releases/latest"

	maxInstallAPIResponseSize = 1 << 20
	maxInstallChecksumSize    = 1 << 20
	maxInstallAssetSize       = 128 << 20
)

// InstallOptions configures InstallEngine. The zero value installs the
// latest stable release into ~/.rizzbase/bin.
type InstallOptions struct {
	// Version is a stable semantic version such as "1.3.0" or "v1.3.0".
	// Empty and "latest" resolve the latest release through ReleaseAPIURL.
	// Pre-release and build-metadata versions are rejected.
	Version string

	// InstallDir is the directory that receives the rizzbase executable
	// (rizzbase.exe on Windows). Empty means ~/.rizzbase/bin.
	InstallDir string

	// ReleaseBaseURL is the base under which release assets live at
	// v<version>/<asset> and v<version>/SHA256SUMS. Empty means the
	// Rizzbase/Rizzbase GitHub releases download base.
	ReleaseBaseURL string

	// ReleaseAPIURL is the endpoint queried for the latest release when
	// Version is empty or "latest". It must return GitHub-style release
	// JSON with a tag_name field. Empty means the Rizzbase/Rizzbase GitHub
	// API latest-release endpoint.
	ReleaseAPIURL string

	// HTTPClient performs the downloads. Nil means a default client with
	// a two minute timeout. InstallEngine clones the client before adding
	// its redirect policy, so the caller's client is never modified.
	HTTPClient *http.Client
}

// InstallEngine explicitly downloads and installs the Rizzbase engine
// executable, returning the installed path. It is strictly opt-in: no other
// SDK operation calls it, and New never downloads anything.
//
// The release asset for the current platform and the release SHA256SUMS
// manifest are downloaded with size caps. The asset is written to a
// temporary file in the install directory, its SHA-256 is checked against
// the manifest's single exact entry for that asset, and only then is it
// atomically renamed over any existing executable. On any failure the
// temporary file is removed and an existing executable is left untouched.
//
// Release URLs must use HTTPS, except that plain HTTP is allowed for
// localhost and 127.0.0.1 so tests can use a local server. The same rule
// is enforced on every redirect.
func InstallEngine(ctx context.Context, options InstallOptions) (string, error) {
	if ctx == nil {
		return "", invalid("InstallEngine requires a non-nil context.")
	}
	if err := ctx.Err(); err != nil {
		return "", sdkError(CodeBinaryUnavailable, "Engine install was canceled before it started.", err)
	}

	assetName, err := installAssetName(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		return "", err
	}
	installDir, err := resolveInstallDir(options.InstallDir)
	if err != nil {
		return "", err
	}

	baseURL, err := parseInstallURL(options.ReleaseBaseURL, defaultReleaseBaseURL, "ReleaseBaseURL")
	if err != nil {
		return "", err
	}
	if baseURL.RawQuery != "" {
		return "", invalid("ReleaseBaseURL must not contain a query string.")
	}
	apiURL, err := parseInstallURL(options.ReleaseAPIURL, defaultReleaseAPIURL, "ReleaseAPIURL")
	if err != nil {
		return "", err
	}

	client := installHTTPClient(options.HTTPClient)

	version, err := resolveInstallVersion(ctx, client, apiURL, options.Version)
	if err != nil {
		return "", err
	}

	assetURL := releaseAssetURL(baseURL, version, assetName)
	checksumURL := releaseAssetURL(baseURL, version, "SHA256SUMS")

	expected, err := downloadExpectedChecksum(ctx, client, checksumURL, assetName)
	if err != nil {
		return "", err
	}

	if err := os.MkdirAll(installDir, 0o755); err != nil {
		return "", sdkError(CodeBinaryUnavailable, "Could not create the engine install directory.", err)
	}
	destination := filepath.Join(installDir, installBinaryName(runtime.GOOS))

	temporary, err := os.CreateTemp(installDir, ".rizzbase-install-*")
	if err != nil {
		return "", sdkError(CodeBinaryUnavailable, "Could not create a temporary file in the engine install directory.", err)
	}
	temporaryPath := temporary.Name()
	installed := false
	defer func() {
		if !installed {
			_ = os.Remove(temporaryPath)
		}
	}()

	actual, size, err := downloadInstallAsset(ctx, client, assetURL, temporary, maxInstallAssetSize)
	if err != nil {
		_ = temporary.Close()
		return "", err
	}
	if size == 0 {
		_ = temporary.Close()
		return "", sdkError(CodeBinaryUnavailable, "Downloaded engine asset is empty; nothing was installed.", nil)
	}
	if subtle.ConstantTimeCompare(actual, expected) != 1 {
		_ = temporary.Close()
		return "", sdkError(CodeBinaryUnavailable,
			fmt.Sprintf("SHA-256 mismatch for %s; nothing was installed and any existing engine was left untouched.", assetName), nil)
	}
	if runtime.GOOS != "windows" {
		if err := temporary.Chmod(0o755); err != nil {
			_ = temporary.Close()
			return "", sdkError(CodeBinaryUnavailable, "Could not make the downloaded engine executable.", err)
		}
	}
	if err := temporary.Sync(); err != nil {
		_ = temporary.Close()
		return "", sdkError(CodeBinaryUnavailable, "Could not flush the downloaded engine to disk.", err)
	}
	if err := temporary.Close(); err != nil {
		return "", sdkError(CodeBinaryUnavailable, "Could not finish writing the downloaded engine.", err)
	}
	if err := os.Rename(temporaryPath, destination); err != nil {
		return "", sdkError(CodeBinaryUnavailable, "Could not move the verified engine into place; any existing engine was left untouched.", err)
	}
	installed = true
	return destination, nil
}

func installAssetName(goos, goarch string) (string, error) {
	switch goos {
	case "linux", "darwin", "windows":
	default:
		return "", errorf(CodeBinaryUnavailable, "No Rizzbase engine release is published for %s/%s.", goos, goarch)
	}
	switch goarch {
	case "amd64", "arm64":
	default:
		return "", errorf(CodeBinaryUnavailable, "No Rizzbase engine release is published for %s/%s.", goos, goarch)
	}
	name := "rizzbase-" + goos + "-" + goarch
	if goos == "windows" {
		name += ".exe"
	}
	return name, nil
}

func installBinaryName(goos string) string {
	if goos == "windows" {
		return "rizzbase.exe"
	}
	return "rizzbase"
}

func resolveInstallDir(dir string) (string, error) {
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil || home == "" {
			return "", sdkError(CodeBinaryUnavailable, "Could not determine the home directory for the default engine install directory.", err)
		}
		dir = filepath.Join(home, ".rizzbase", "bin")
	} else if strings.TrimSpace(dir) == "" {
		return "", invalid("InstallDir must not be blank.")
	}
	absolute, err := filepath.Abs(dir)
	if err != nil {
		return "", sdkError(CodeInvalidArgument, "InstallDir is not a usable path.", err)
	}
	return absolute, nil
}

// parseInstallURL parses a configured release URL (or its default) and
// enforces the HTTPS rule.
func parseInstallURL(raw, fallback, field string) (*url.URL, error) {
	if raw == "" {
		raw = fallback
	} else if strings.TrimSpace(raw) != raw {
		return nil, invalid(field + " must not contain surrounding whitespace.")
	}
	parsed, err := url.Parse(raw)
	if err != nil {
		return nil, sdkError(CodeInvalidArgument, field+" is not a valid URL.", err)
	}
	if err := validateInstallURL(parsed); err != nil {
		return nil, err
	}
	return parsed, nil
}

func validateInstallURL(parsed *url.URL) error {
	if parsed == nil || parsed.Host == "" {
		return invalid("Release URLs must be absolute URLs with a host.")
	}
	if parsed.User != nil {
		return invalid("Release URLs must not contain credentials.")
	}
	if parsed.Fragment != "" {
		return invalid("Release URLs must not contain a fragment.")
	}
	switch strings.ToLower(parsed.Scheme) {
	case "https":
		return nil
	case "http":
		host := strings.ToLower(parsed.Hostname())
		if host == "localhost" || host == "127.0.0.1" {
			return nil
		}
		return invalid("Release URLs must use HTTPS; plain HTTP is allowed only for localhost and 127.0.0.1.")
	default:
		return invalid("Release URLs must use HTTPS; plain HTTP is allowed only for localhost and 127.0.0.1.")
	}
}

func installHTTPClient(configured *http.Client) *http.Client {
	client := &http.Client{Timeout: 2 * time.Minute}
	if configured != nil {
		clone := *configured
		client = &clone
	}
	previous := client.CheckRedirect
	client.CheckRedirect = func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		if err := validateInstallURL(req.URL); err != nil {
			return err
		}
		if previous != nil {
			return previous(req, via)
		}
		return nil
	}
	return client
}

// normalizeStableVersion validates a stable semantic version, accepting an
// optional leading v, and returns it without the v.
func normalizeStableVersion(version string) (string, error) {
	trimmed := strings.TrimSpace(version)
	trimmed = strings.TrimPrefix(trimmed, "v")
	parts := strings.Split(trimmed, ".")
	if len(parts) != 3 {
		return "", invalid("Version must be a stable semantic version such as 1.3.0.")
	}
	for _, part := range parts {
		if part == "" || len(part) > 9 {
			return "", invalid("Version must be a stable semantic version such as 1.3.0.")
		}
		if len(part) > 1 && part[0] == '0' {
			return "", invalid("Version must be a stable semantic version without leading zeros.")
		}
		for _, r := range part {
			if r < '0' || r > '9' {
				return "", invalid("Version must be a stable semantic version such as 1.3.0; pre-release and build metadata are not accepted.")
			}
		}
	}
	return trimmed, nil
}

func resolveInstallVersion(ctx context.Context, client *http.Client, apiURL *url.URL, requested string) (string, error) {
	if requested != "" && !strings.EqualFold(strings.TrimSpace(requested), "latest") {
		return normalizeStableVersion(requested)
	}
	response, err := installGet(ctx, client, apiURL.String(), "application/vnd.github+json")
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	body, err := readInstallBody(response.Body, maxInstallAPIResponseSize, "release metadata")
	if err != nil {
		return "", err
	}
	var release struct {
		TagName string `json:"tag_name"`
	}
	if err := json.Unmarshal(body, &release); err != nil || release.TagName == "" {
		return "", sdkError(CodeBinaryUnavailable, "Latest-release metadata did not contain a usable tag_name.", err)
	}
	version, err := normalizeStableVersion(release.TagName)
	if err != nil {
		return "", sdkError(CodeBinaryUnavailable, "Latest release tag is not a stable semantic version; nothing was installed.", err)
	}
	return version, nil
}

func releaseAssetURL(base *url.URL, version, name string) string {
	joined := *base
	joined.Path = strings.TrimRight(base.Path, "/") + "/v" + version + "/" + name
	joined.RawPath = ""
	joined.RawQuery = ""
	joined.Fragment = ""
	return joined.String()
}

func installGet(ctx context.Context, client *http.Client, rawURL, accept string) (*http.Response, error) {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, sdkError(CodeInvalidArgument, "Release URL is not usable.", err)
	}
	request.Header.Set("Accept", accept)
	request.Header.Set("User-Agent", cloudUserAgent)
	request.Header.Set("X-GitHub-Api-Version", "2022-11-28")
	response, err := client.Do(request)
	if err != nil {
		return nil, sdkError(CodeBinaryUnavailable, "Engine release download failed.", err)
	}
	if response.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 64<<10))
		_ = response.Body.Close()
		return nil, errorf(CodeBinaryUnavailable, "Engine release download failed with HTTP status %d.", response.StatusCode)
	}
	return response, nil
}

func readInstallBody(body io.Reader, limit int64, what string) ([]byte, error) {
	data, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, sdkError(CodeBinaryUnavailable, "Could not read the downloaded "+what+".", err)
	}
	if int64(len(data)) > limit {
		return nil, errorf(CodeBinaryUnavailable, "Downloaded %s exceeds the %d byte limit; nothing was installed.", what, limit)
	}
	return data, nil
}

func downloadExpectedChecksum(ctx context.Context, client *http.Client, checksumURL, assetName string) ([]byte, error) {
	response, err := installGet(ctx, client, checksumURL, "text/plain")
	if err != nil {
		return nil, err
	}
	defer response.Body.Close()
	if response.ContentLength > maxInstallChecksumSize {
		return nil, errorf(CodeBinaryUnavailable, "Downloaded SHA256SUMS exceeds the %d byte limit; nothing was installed.", maxInstallChecksumSize)
	}
	manifest, err := readInstallBody(response.Body, maxInstallChecksumSize, "SHA256SUMS")
	if err != nil {
		return nil, err
	}
	return expectedInstallChecksum(manifest, assetName)
}

// expectedInstallChecksum returns the checksum from the manifest's single
// exact entry for assetName. A missing entry, a duplicate entry, or any
// malformed line is an error.
func expectedInstallChecksum(manifest []byte, assetName string) ([]byte, error) {
	var expected []byte
	matches := 0
	for _, line := range strings.Split(string(manifest), "\n") {
		line = strings.TrimRight(line, "\r")
		if strings.TrimSpace(line) == "" {
			continue
		}
		fields := strings.Fields(line)
		if len(fields) != 2 {
			return nil, sdkError(CodeBinaryUnavailable, "SHA256SUMS contains a malformed line; nothing was installed.", nil)
		}
		digest, err := hex.DecodeString(fields[0])
		if err != nil || len(digest) != sha256.Size {
			return nil, sdkError(CodeBinaryUnavailable, "SHA256SUMS contains a malformed checksum; nothing was installed.", nil)
		}
		name := strings.TrimPrefix(fields[1], "*")
		if name != assetName {
			continue
		}
		matches++
		expected = digest
	}
	if matches == 0 {
		return nil, errorf(CodeBinaryUnavailable, "SHA256SUMS has no entry for %s; nothing was installed.", assetName)
	}
	if matches > 1 {
		return nil, errorf(CodeBinaryUnavailable, "SHA256SUMS has duplicate entries for %s; nothing was installed.", assetName)
	}
	return expected, nil
}

// downloadInstallAsset streams the asset into destination while hashing it,
// enforcing the size cap. It returns the SHA-256 digest and byte count.
func downloadInstallAsset(ctx context.Context, client *http.Client, assetURL string, destination io.Writer, limit int64) ([]byte, int64, error) {
	response, err := installGet(ctx, client, assetURL, "application/octet-stream")
	if err != nil {
		return nil, 0, err
	}
	defer response.Body.Close()
	if response.ContentLength > limit {
		return nil, 0, errorf(CodeBinaryUnavailable, "Downloaded engine asset exceeds the %d byte limit; nothing was installed.", limit)
	}
	hash := sha256.New()
	size, err := io.Copy(io.MultiWriter(destination, hash), io.LimitReader(response.Body, limit+1))
	if err != nil {
		return nil, size, sdkError(CodeBinaryUnavailable, "Engine asset download broke partway; nothing was installed.", err)
	}
	if size > limit {
		return nil, size, errorf(CodeBinaryUnavailable, "Downloaded engine asset exceeds the %d byte limit; nothing was installed.", limit)
	}
	return hash.Sum(nil), size, nil
}
