package storage

import (
	"bytes"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

// Crash stage proof tests. A child copy of the test binary runs one write
// with crashFaultHook set. When the named stage boundary is reached, the
// child signals readiness and blocks. The parent kills the child process,
// then proves reopening returns the complete old state or the complete new
// state, recovery needs no manual cleanup, and one further write and read
// succeed. Stage names mark boundaries between operations. A kill inside a
// single operating system call, such as the rename call itself, cannot be
// staged cleanly from outside the process, so the boundaries on both sides
// of that call are killed instead and the report says so plainly.

const (
	crashStageEnv = "RIZZBASE_CRASH_STAGE"
	crashModeEnv  = "RIZZBASE_CRASH_MODE"
	crashPathEnv  = "RIZZBASE_CRASH_PATH"
	crashReadyEnv = "RIZZBASE_CRASH_READY"
)

var (
	crashOldState = bytes.Repeat([]byte("old-state-"), 15000)
	crashNewState = bytes.Repeat([]byte("new-state-"), 20000)
)

func TestCrashStageHelper(t *testing.T) {
	stage := os.Getenv(crashStageEnv)
	if stage == "" {
		return
	}
	path := os.Getenv(crashPathEnv)
	readyPath := os.Getenv(crashReadyEnv)
	fired := false
	crashFaultHook = func(current string) {
		if current != stage || fired {
			return
		}
		fired = true
		if err := os.WriteFile(readyPath, []byte(current), 0600); err != nil {
			panic(err)
		}
		for {
			time.Sleep(time.Hour)
		}
	}
	sidecar := func(target string) func() error {
		return func() error {
			return WriteAuxiliaryAtomic(target, bytes.Repeat([]byte("sidecar-state-"), 8000))
		}
	}
	var err error
	switch os.Getenv(crashModeEnv) {
	case "v1-modify":
		err = ModifyWithCommitHook(path, "passphrase", func([]byte) ([]byte, error) {
			return append([]byte(nil), crashNewState...), nil
		}, sidecar(path+".indexes"))
	case "v1-create":
		err = Create(path, "passphrase", crashNewState)
	case "paged-modify":
		err = ModifyWithCommitHook(path, "passphrase", func([]byte) ([]byte, error) {
			return append([]byte(nil), crashNewState...), nil
		}, sidecar(filepath.Join(path, "indexes.rizz")))
	case "paged-create":
		err = CreatePaged(path, "passphrase", crashNewState)
	default:
		t.Fatal("unknown crash mode")
	}
	if err != nil {
		t.Fatal(err)
	}
	t.Fatal("crash stage was never reached")
}

func killAtCrashStage(t *testing.T, mode, path, stage string) {
	t.Helper()
	readyPath := path + ".crash-ready"
	if err := os.Remove(readyPath); err != nil && !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	command := exec.Command(os.Args[0], "-test.run=^TestCrashStageHelper$")
	command.Env = append(os.Environ(),
		crashStageEnv+"="+stage,
		crashModeEnv+"="+mode,
		crashPathEnv+"="+path,
		crashReadyEnv+"="+readyPath,
	)
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	waited := make(chan error, 1)
	go func() { waited <- command.Wait() }()
	deadline := time.Now().Add(30 * time.Second)
	for {
		if _, err := os.Stat(readyPath); err == nil {
			break
		} else if !errors.Is(err, os.ErrNotExist) {
			_ = command.Process.Kill()
			<-waited
			t.Fatalf("inspect crash readiness: %v", err)
		}
		select {
		case err := <-waited:
			t.Fatalf("writer exited before crash stage %s: %v", stage, err)
		default:
		}
		if time.Now().After(deadline) {
			_ = command.Process.Kill()
			<-waited
			t.Fatalf("writer did not reach crash stage %s", stage)
		}
		time.Sleep(time.Millisecond)
	}
	if err := command.Process.Kill(); err != nil {
		<-waited
		t.Fatalf("kill writer at crash stage %s: %v", stage, err)
	}
	if err := <-waited; err == nil {
		t.Fatalf("writer unexpectedly exited cleanly at crash stage %s", stage)
	}
	if err := os.Remove(readyPath); err != nil {
		t.Fatal(err)
	}
}

func assertCrashState(t *testing.T, path string, want []byte) {
	t.Helper()
	got, err := Read(path, "passphrase")
	if err != nil {
		t.Fatalf("reopen after crash failed: %v", err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("reopened state is neither complete old nor complete new state: got %d bytes, want %d", len(got), len(want))
	}
}

func assertRecoveryWrite(t *testing.T, path string) {
	t.Helper()
	if err := Modify(path, "passphrase", func([]byte) ([]byte, error) {
		return []byte("recovered"), nil
	}); err != nil {
		t.Fatalf("recovery write needed manual cleanup or failed: %v", err)
	}
	got, err := Read(path, "passphrase")
	if err != nil || string(got) != "recovered" {
		t.Fatalf("unexpected contents after recovery write: %q, %v", got, err)
	}
	if report := Diagnose(path); report.Lock.Present {
		t.Fatalf("lock remained after recovery write: %#v", report.Lock)
	}
}

func assertNoTempFiles(t *testing.T, dirs ...string) {
	t.Helper()
	for _, dir := range dirs {
		matches, err := filepath.Glob(filepath.Join(dir, ".rizzbase-*"))
		if err != nil {
			t.Fatal(err)
		}
		if len(matches) != 0 {
			t.Fatalf("temporary files remained in %s after recovery: %v", dir, matches)
		}
	}
}

func TestV1ModifyCrashStages(t *testing.T) {
	stages := []struct {
		stage string
		want  []byte
	}{
		{"lock-directory-created", crashOldState},
		{"lock-metadata-temp-created", crashOldState},
		{"lock-metadata-partial-write", crashOldState},
		{"lock-metadata-written-before-sync", crashOldState},
		{"lock-metadata-synced-before-close", crashOldState},
		{"lock-metadata-closed-before-rename", crashOldState},
		{"lock-metadata-renamed", crashOldState},
		{"v1-temp-created", crashOldState},
		{"v1-partial-write", crashOldState},
		{"v1-written-before-sync", crashOldState},
		{"v1-synced-before-close", crashOldState},
		{"v1-closed-before-publish", crashOldState},
		{"v1-before-publish", crashOldState},
		{"v1-published", crashNewState},
		{"sidecar-temp-created", crashNewState},
		{"sidecar-partial-write", crashNewState},
		{"sidecar-written-before-sync", crashNewState},
		{"sidecar-synced-before-close", crashNewState},
		{"sidecar-closed-before-publish", crashNewState},
		{"sidecar-before-publish", crashNewState},
		{"sidecar-published", crashNewState},
		{"sidecar-directory-sync-before", crashNewState},
		{"sidecar-directory-sync-after", crashNewState},
		{"v1-directory-sync-before", crashNewState},
		{"v1-directory-sync-after", crashNewState},
		{"lock-release-before-metadata-remove", crashNewState},
		{"lock-release-after-metadata-remove", crashNewState},
		{"lock-release-after-directory-remove", crashNewState},
	}
	for _, test := range stages {
		t.Run(test.stage, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "project.rizz")
			if err := Create(path, "passphrase", crashOldState); err != nil {
				t.Fatal(err)
			}
			killAtCrashStage(t, "v1-modify", path, test.stage)
			assertCrashState(t, path, test.want)
			assertRecoveryWrite(t, path)
			assertNoTempFiles(t, dir)
		})
	}
}

func TestV1CreateCrashStages(t *testing.T) {
	stages := []struct {
		stage   string
		created bool
	}{
		{"v1-create-temp-created", false},
		{"v1-create-partial-write", false},
		{"v1-create-written-before-sync", false},
		{"v1-create-synced-before-close", false},
		{"v1-create-closed-before-publish", false},
		{"v1-create-before-publish", false},
		{"v1-create-published", true},
		{"v1-create-directory-sync-before", true},
		{"v1-create-directory-sync-after", true},
	}
	for _, test := range stages {
		t.Run(test.stage, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "project.rizz")
			killAtCrashStage(t, "v1-create", path, test.stage)
			if test.created {
				assertCrashState(t, path, crashNewState)
			} else {
				if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
					t.Fatalf("unpublished create left a project behind: %v", err)
				}
				if err := Create(path, "passphrase", crashNewState); err != nil {
					t.Fatalf("create retry after crash failed: %v", err)
				}
				assertCrashState(t, path, crashNewState)
			}
			assertRecoveryWrite(t, path)
			assertNoTempFiles(t, dir)
		})
	}
}

func TestPagedModifyCrashStages(t *testing.T) {
	stages := []struct {
		stage string
		want  []byte
	}{
		{"page-temp-created", crashOldState},
		{"page-partial-write", crashOldState},
		{"page-written-before-sync", crashOldState},
		{"page-synced-before-close", crashOldState},
		{"page-closed-before-link", crashOldState},
		{"page-linked-before-temp-remove", crashOldState},
		{"page-temp-removed", crashOldState},
		{"paged-between-pages", crashOldState},
		{"paged-pages-directory-sync-before", crashOldState},
		{"paged-pages-directory-sync-after", crashOldState},
		{"paged-manifest-temp-created", crashOldState},
		{"paged-manifest-written-before-sync", crashOldState},
		{"paged-manifest-synced-before-close", crashOldState},
		{"paged-manifest-closed-before-publish", crashOldState},
		{"paged-manifest-before-publish", crashOldState},
		{"paged-manifest-published", crashNewState},
		{"sidecar-temp-created", crashNewState},
		{"sidecar-partial-write", crashNewState},
		{"sidecar-written-before-sync", crashNewState},
		{"sidecar-synced-before-close", crashNewState},
		{"sidecar-closed-before-publish", crashNewState},
		{"sidecar-before-publish", crashNewState},
		{"sidecar-published", crashNewState},
		{"sidecar-directory-sync-before", crashNewState},
		{"sidecar-directory-sync-after", crashNewState},
		{"paged-manifest-directory-sync-before", crashNewState},
		{"paged-manifest-directory-sync-after", crashNewState},
		{"paged-cleanup-before", crashNewState},
		{"paged-cleanup-after-first-removal", crashNewState},
		{"paged-cleanup-directory-sync-before", crashNewState},
		{"paged-cleanup-directory-sync-after", crashNewState},
		{"paged-guard-before-close", crashNewState},
		{"lock-release-before-metadata-remove", crashNewState},
		{"lock-release-after-metadata-remove", crashNewState},
		{"lock-release-after-directory-remove", crashNewState},
	}
	for _, test := range stages {
		t.Run(test.stage, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "project.rizz")
			if err := CreatePaged(path, "passphrase", crashOldState); err != nil {
				t.Fatal(err)
			}
			killAtCrashStage(t, "paged-modify", path, test.stage)
			assertCrashState(t, path, test.want)
			assertRecoveryWrite(t, path)
			assertNoTempFiles(t, dir, path, filepath.Join(path, pagedPagesDirectory))
			assertPagedPageCount(t, path, 1)
		})
	}
}

func TestPagedCreateCrashStages(t *testing.T) {
	stages := []struct {
		stage   string
		created bool
	}{
		{"paged-create-marker-created", false},
		{"paged-create-marker-sync-before", false},
		{"paged-create-marker-sync-after", false},
		{"paged-create-project-directory-created", false},
		{"paged-create-project-sync-before", false},
		{"paged-create-project-sync-after", false},
		{"paged-create-pages-directory-created", false},
		{"page-temp-created", false},
		{"page-partial-write", false},
		{"page-written-before-sync", false},
		{"page-synced-before-close", false},
		{"page-closed-before-link", false},
		{"page-linked-before-temp-remove", false},
		{"page-temp-removed", false},
		{"paged-between-pages", false},
		{"paged-pages-directory-sync-before", false},
		{"paged-pages-directory-sync-after", false},
		{"paged-create-manifest-temp-created", false},
		{"paged-create-manifest-written-before-sync", false},
		{"paged-create-manifest-synced-before-close", false},
		{"paged-create-manifest-closed-before-publish", false},
		{"paged-create-manifest-before-publish", false},
		{"paged-create-manifest-published", true},
		{"paged-create-manifest-directory-sync-before", true},
		{"paged-create-manifest-directory-sync-after", true},
		{"paged-create-manifest-published-before-marker-remove", true},
		{"paged-create-marker-removed", true},
		{"paged-create-final-sync-before", true},
		{"paged-create-final-sync-after", true},
	}
	for _, test := range stages {
		t.Run(test.stage, func(t *testing.T) {
			t.Parallel()
			dir := t.TempDir()
			path := filepath.Join(dir, "project.rizz")
			killAtCrashStage(t, "paged-create", path, test.stage)
			if test.created {
				assertCrashState(t, path, crashNewState)
				// A retry must refuse to replace the published project and
				// must clear any leftover creation marker on the way.
				if err := CreatePaged(path, "passphrase", crashOldState); err == nil {
					t.Fatal("create retry replaced a published paged project")
				}
				assertCrashState(t, path, crashNewState)
			} else {
				if err := CreatePaged(path, "passphrase", crashNewState); err != nil {
					t.Fatalf("create retry after crash needed manual cleanup or failed: %v", err)
				}
				assertCrashState(t, path, crashNewState)
			}
			assertRecoveryWrite(t, path)
			assertNoTempFiles(t, dir, path, filepath.Join(path, pagedPagesDirectory))
			if _, err := os.Stat(path + pagedCreatingSuffix); !errors.Is(err, os.ErrNotExist) {
				t.Fatalf("creation marker remained after recovery: %v", err)
			}
		})
	}
}
