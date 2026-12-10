package rizzbase

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// releaseServer serves a fake v1.2.3 release: the platform asset, its
// SHA256SUMS manifest, and a latest-release API response. checksumFor is
// the payload the manifest entry is computed over, so passing different
// bytes than asset produces a mismatch.
func releaseServer(t *testing.T, asset, checksumFor []byte) *httptest.Server {
	t.Helper()
	assetName, err := installAssetName(runtime.GOOS, runtime.GOARCH)
	if err != nil {
		t.Skipf("no release asset for this platform: %v", err)
	}
	digest := sha256.Sum256(checksumFor)
	manifest := fmt.Sprintf("%s  %s\n%s  rizzbase-other-platform\n",
		hex.EncodeToString(digest[:]), assetName,
		strings.Repeat("0", 64))
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/latest":
			w.Header().Set("Content-Type", "application/json")
			fmt.Fprint(w, `{"tag_name":"v1.2.3"}`)
		case "/v1.2.3/" + assetName:
			_, _ = w.Write(asset)
		case "/v1.2.3/SHA256SUMS":
			fmt.Fprint(w, manifest)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	return server
}

func assertNoInstallTemporaries(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".rizzbase-install-") {
			t.Errorf("temporary install file left behind: %s", entry.Name())
		}
	}
}

func TestInstallEngineExplicitVersion(t *testing.T) {
	asset := []byte("fake engine binary bytes")
	server := releaseServer(t, asset, asset)
	installDir := filepath.Join(t.TempDir(), "nested", "bin")

	installed, err := InstallEngine(context.Background(), InstallOptions{
		Version:        "1.2.3",
		InstallDir:     installDir,
		ReleaseBaseURL: server.URL,
	})
	if err != nil {
		t.Fatalf("InstallEngine() = %v", err)
	}
	want := filepath.Join(installDir, installBinaryName(runtime.GOOS))
	if installed != want {
		t.Fatalf("InstallEngine() = %q, want %q", installed, want)
	}
	contents, err := os.ReadFile(installed)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(contents, asset) {
		t.Fatalf("installed contents = %q, want %q", contents, asset)
	}
	if runtime.GOOS != "windows" {
		info, err := os.Stat(installed)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode().Perm() != 0o755 {
			t.Fatalf("installed mode = %o, want 755", info.Mode().Perm())
		}
	}
	assertNoInstallTemporaries(t, installDir)
}

func TestInstallEngineLatestViaAPI(t *testing.T) {
	asset := []byte("latest engine bytes")
	server := releaseServer(t, asset, asset)
	installDir := t.TempDir()

	installed, err := InstallEngine(context.Background(), InstallOptions{
		InstallDir:     installDir,
		ReleaseBaseURL: server.URL,
		ReleaseAPIURL:  server.URL + "/latest",
		HTTPClient:     server.Client(),
	})
	if err != nil {
		t.Fatalf("InstallEngine(latest) = %v", err)
	}
	contents, err := os.ReadFile(installed)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(contents, asset) {
		t.Fatalf("installed contents = %q, want %q", contents, asset)
	}
}

func TestInstallEngineChecksumMismatchPreservesExisting(t *testing.T) {
	asset := []byte("tampered engine bytes")
	server := releaseServer(t, asset, []byte("the bytes the manifest vouches for"))
	installDir := t.TempDir()
	destination := filepath.Join(installDir, installBinaryName(runtime.GOOS))
	existing := []byte("existing trusted engine")
	if err := os.WriteFile(destination, existing, 0o600); err != nil {
		t.Fatal(err)
	}

	_, err := InstallEngine(context.Background(), InstallOptions{
		Version:        "v1.2.3",
		InstallDir:     installDir,
		ReleaseBaseURL: server.URL,
	})
	if !hasCode(err, CodeBinaryUnavailable) {
		t.Fatalf("InstallEngine(mismatch) error = %v, want BINARY_UNAVAILABLE", err)
	}
	contents, readErr := os.ReadFile(destination)
	if readErr != nil {
		t.Fatal(readErr)
	}
	if !bytes.Equal(contents, existing) {
		t.Fatalf("existing engine changed on mismatch: %q", contents)
	}
	if runtime.GOOS != "windows" {
		info, statErr := os.Stat(destination)
		if statErr != nil {
			t.Fatal(statErr)
		}
		if info.Mode().Perm() != 0o600 {
			t.Fatalf("existing engine mode changed on mismatch: %o", info.Mode().Perm())
		}
	}
	assertNoInstallTemporaries(t, installDir)
}

func TestInstallEngineRejectsInsecureAndInvalidOptions(t *testing.T) {
	ctx := context.Background()
	for _, test := range []struct {
		name    string
		options InstallOptions
	}{
		{"http base", InstallOptions{Version: "1.2.3", InstallDir: t.TempDir(), ReleaseBaseURL: "http://example.com/releases"}},
		{"http api", InstallOptions{InstallDir: t.TempDir(), ReleaseAPIURL: "http://example.com/latest"}},
		{"ftp base", InstallOptions{Version: "1.2.3", InstallDir: t.TempDir(), ReleaseBaseURL: "ftp://example.com/releases"}},
		{"credentials", InstallOptions{Version: "1.2.3", InstallDir: t.TempDir(), ReleaseBaseURL: "https://user:pass@example.com/releases"}},
		{"prerelease", InstallOptions{Version: "1.2.3-beta.1", InstallDir: t.TempDir(), ReleaseBaseURL: "https://example.com/releases"}},
		{"build metadata", InstallOptions{Version: "1.2.3+build", InstallDir: t.TempDir(), ReleaseBaseURL: "https://example.com/releases"}},
		{"leading zero", InstallOptions{Version: "01.2.3", InstallDir: t.TempDir(), ReleaseBaseURL: "https://example.com/releases"}},
		{"partial version", InstallOptions{Version: "1.2", InstallDir: t.TempDir(), ReleaseBaseURL: "https://example.com/releases"}},
		{"blank dir", InstallOptions{Version: "1.2.3", InstallDir: "  ", ReleaseBaseURL: "https://example.com/releases"}},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := InstallEngine(ctx, test.options); !hasCode(err, CodeInvalidArgument) {
				t.Fatalf("InstallEngine() error = %v, want INVALID_ARGUMENT", err)
			}
		})
	}
	if _, err := InstallEngine(nil, InstallOptions{}); !hasCode(err, CodeInvalidArgument) {
		t.Fatalf("InstallEngine(nil ctx) error = %v, want INVALID_ARGUMENT", err)
	}
}

func TestInstallEngineRedirectToInsecureHostIsBlocked(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "http://example.com/v1.2.3/SHA256SUMS", http.StatusFound)
	}))
	t.Cleanup(server.Close)
	_, err := InstallEngine(context.Background(), InstallOptions{
		Version:        "1.2.3",
		InstallDir:     t.TempDir(),
		ReleaseBaseURL: server.URL,
	})
	if err == nil {
		t.Fatal("InstallEngine() followed a redirect to plain HTTP on a non-local host")
	}
}

func TestInstallAssetNameMapping(t *testing.T) {
	for _, test := range []struct{ goos, goarch, want string }{
		{"linux", "amd64", "rizzbase-linux-amd64"},
		{"linux", "arm64", "rizzbase-linux-arm64"},
		{"darwin", "amd64", "rizzbase-darwin-amd64"},
		{"darwin", "arm64", "rizzbase-darwin-arm64"},
		{"windows", "amd64", "rizzbase-windows-amd64.exe"},
		{"windows", "arm64", "rizzbase-windows-arm64.exe"},
	} {
		got, err := installAssetName(test.goos, test.goarch)
		if err != nil || got != test.want {
			t.Errorf("installAssetName(%s, %s) = %q, %v; want %q", test.goos, test.goarch, got, err, test.want)
		}
	}
	for _, test := range []struct{ goos, goarch string }{
		{"freebsd", "amd64"},
		{"linux", "386"},
		{"windows", "arm"},
	} {
		if _, err := installAssetName(test.goos, test.goarch); !hasCode(err, CodeBinaryUnavailable) {
			t.Errorf("installAssetName(%s, %s) error = %v, want BINARY_UNAVAILABLE", test.goos, test.goarch, err)
		}
	}
}

func TestExpectedInstallChecksumExactUnique(t *testing.T) {
	digest := sha256.Sum256([]byte("asset"))
	hexDigest := hex.EncodeToString(digest[:])
	other := strings.Repeat("a", 64)

	got, err := expectedInstallChecksum([]byte(
		other+"  rizzbase-linux-arm64\n"+hexDigest+" *rizzbase-linux-amd64\n"), "rizzbase-linux-amd64")
	if err != nil || !bytes.Equal(got, digest[:]) {
		t.Fatalf("expectedInstallChecksum() = %x, %v", got, err)
	}
	for _, test := range []struct{ name, manifest string }{
		{"missing", other + "  rizzbase-linux-arm64\n"},
		{"duplicate", hexDigest + "  rizzbase-linux-amd64\n" + hexDigest + "  rizzbase-linux-amd64\n"},
		{"prefixed name is not exact", hexDigest + "  ./rizzbase-linux-amd64\n"},
		{"malformed line", "not a checksum line at all\n" + hexDigest + "  rizzbase-linux-amd64\n"},
		{"malformed digest", "zzzz  rizzbase-linux-amd64\n"},
		{"short digest", "abcd  rizzbase-linux-amd64\n"},
	} {
		t.Run(test.name, func(t *testing.T) {
			if _, err := expectedInstallChecksum([]byte(test.manifest), "rizzbase-linux-amd64"); !hasCode(err, CodeBinaryUnavailable) {
				t.Fatalf("expectedInstallChecksum() error = %v, want BINARY_UNAVAILABLE", err)
			}
		})
	}
}

func TestInstallDownloadSizeCaps(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, strings.Repeat("x", 64))
	}))
	t.Cleanup(server.Close)
	client := installHTTPClient(server.Client())

	var sink bytes.Buffer
	if _, _, err := downloadInstallAsset(context.Background(), client, server.URL, &sink, 16); !hasCode(err, CodeBinaryUnavailable) {
		t.Fatalf("downloadInstallAsset(over cap) error = %v, want BINARY_UNAVAILABLE", err)
	}
	if _, err := readInstallBody(strings.NewReader(strings.Repeat("x", 64)), 16, "SHA256SUMS"); !hasCode(err, CodeBinaryUnavailable) {
		t.Fatalf("readInstallBody(over cap) error = %v, want BINARY_UNAVAILABLE", err)
	}
}

func TestNormalizeStableVersion(t *testing.T) {
	for input, want := range map[string]string{
		"1.2.3":  "1.2.3",
		"v1.2.3": "1.2.3",
		"0.0.0":  "0.0.0",
	} {
		got, err := normalizeStableVersion(input)
		if err != nil || got != want {
			t.Errorf("normalizeStableVersion(%q) = %q, %v; want %q", input, got, err, want)
		}
	}
	for _, input := range []string{"", "v", "1.2.3.4", "1.2.x", "1.2.3-rc1", "1.2.3+meta", "01.2.3", "1..3", "latest"} {
		if _, err := normalizeStableVersion(input); !hasCode(err, CodeInvalidArgument) {
			t.Errorf("normalizeStableVersion(%q) error = %v, want INVALID_ARGUMENT", input, err)
		}
	}
}
