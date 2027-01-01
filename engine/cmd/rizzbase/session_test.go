package main

import (
	"bytes"
	"encoding/json"
	"io"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func runSessionFrames(t *testing.T, frames []string) []map[string]any {
	t.Helper()
	var output bytes.Buffer
	code := runSession(strings.NewReader(strings.Join(frames, "\n")+"\n"), &output)
	if code != 0 {
		t.Fatalf("runSession code = %d, output = %s", code, output.String())
	}
	responses := []map[string]any{}
	for _, line := range strings.Split(strings.TrimSpace(output.String()), "\n") {
		var response map[string]any
		if err := json.Unmarshal([]byte(line), &response); err != nil {
			t.Fatalf("decode session response %q: %v", line, err)
		}
		responses = append(responses, response)
	}
	return responses
}

func TestSessionProtocolHelloUnlockOperateClose(t *testing.T) {
	path := filepath.Join(t.TempDir(), "protocol.rizz")
	responses := runSessionFrames(t, []string{
		`{"id":1,"operation":"session.hello"}`,
		`{"id":2,"operation":"create","path":"` + path + `","name":"protocol","passphrase":"test-only"}`,
		`{"id":3,"operation":"session.unlock","path":"` + path + `","passphrase":"test-only","idleTimeoutMs":60000}`,
		`{"id":4,"operation":"lobby.create","name":"notes"}`,
		`{"id":5,"operation":"session.unlock","path":"` + path + `","passphrase":"test-only"}`,
		`{"id":6,"operation":"yap.get","lobbyId":"missing","yapId":"one","passphrase":"test-only"}`,
		`{"id":7,"operation":"session.close"}`,
	})
	if responses[0]["ok"] != true {
		t.Fatalf("hello = %v", responses[0])
	}
	info, _ := responses[0]["session"].(map[string]any)
	if info["protocolVersion"] != float64(1) {
		t.Fatalf("hello session info = %v", info)
	}
	if responses[2]["ok"] != true || responses[3]["ok"] != true {
		t.Fatalf("unlock or lobby.create failed: %v", responses)
	}
	if responses[4]["errorCode"] != "SESSION_ALREADY_UNLOCKED" {
		t.Fatalf("second unlock = %v", responses[4])
	}
	if responses[5]["errorCode"] != "SESSION_PROTOCOL_ERROR" {
		t.Fatalf("passphrase in operation frame = %v", responses[5])
	}
}

func TestSessionProtocolWrongPassphraseAndIdleExpiry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "expiry.rizz")
	responses := runSessionFrames(t, []string{
		`{"id":1,"operation":"session.hello"}`,
		`{"id":2,"operation":"create","path":"` + path + `","name":"expiry","passphrase":"test-only"}`,
		`{"id":3,"operation":"session.unlock","path":"` + path + `","passphrase":"wrong"}`,
		`{"id":4,"operation":"session.close"}`,
	})
	if responses[2]["ok"] != false || responses[2]["errorCode"] != "AUTHENTICATION_FAILED" {
		t.Fatalf("wrong passphrase unlock = %v", responses[2])
	}

	// Idle expiry exits the session process cleanly with no more frames.
	var output bytes.Buffer
	reader, writer := io.Pipe()
	defer writer.Close()
	go func() {
		_, _ = writer.Write([]byte(`{"id":1,"operation":"session.hello"}` + "\n"))
		_, _ = writer.Write([]byte(`{"id":2,"operation":"session.unlock","path":"` + path + `","passphrase":"test-only","idleTimeoutMs":50}` + "\n"))
	}()
	done := make(chan int, 1)
	go func() { done <- runSession(reader, &output) }()
	select {
	case code := <-done:
		if code != 0 {
			t.Fatalf("idle expiry code = %d", code)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("session did not expire on idle timeout")
	}
}
