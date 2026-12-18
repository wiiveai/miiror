package reqlog

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func read(t *testing.T, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// A line older than the TTL is gone after a prune; a younger one stays.
func TestLineOlderThanTTLIsDeleted(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	l, err := Open(path, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	now := time.Date(2026, 1, 2, 12, 0, 0, 0, time.UTC)
	l.Now = func() time.Time { return now }

	l.Write("203.0.113.7", "old-ja4", "old-h2")
	now = now.Add(23 * time.Hour)
	l.Write("2001:db8::7", "new-ja4", "")
	if err := l.Prune(0); err != nil {
		t.Fatal(err)
	}
	if got := read(t, path); !strings.Contains(got, "203.0.113.7") || !strings.Contains(got, "2001:db8::7") {
		t.Fatalf("lines inside the TTL were dropped:\n%s", got)
	}

	now = now.Add(2 * time.Hour) // first line is 25h old, second is 2h old
	if err := l.Prune(0); err != nil {
		t.Fatal(err)
	}
	got := read(t, path)
	if strings.Contains(got, "203.0.113.7") || strings.Contains(got, "old-ja4") {
		t.Fatalf("line older than the TTL is still on disk:\n%s", got)
	}
	if !strings.Contains(got, "2001:db8::7") {
		t.Fatalf("line inside the TTL was dropped:\n%s", got)
	}

	// The file still takes writes after being rewritten.
	l.Write("203.0.113.9", "x", "")
	if !strings.Contains(read(t, path), "203.0.113.9") {
		t.Fatal("write after prune was lost")
	}
}

// The timer does the same without anyone calling Prune.
func TestTimerDeletes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	l, err := Open(path, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	l.Write("203.0.113.7", "a", "b")
	l.mu.Lock()
	l.Now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	l.mu.Unlock()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go l.Run(ctx, 5*time.Millisecond)
	deadline := time.Now().Add(5 * time.Second)
	for read(t, path) != "" {
		if time.Now().After(deadline) {
			t.Fatalf("timer never deleted the expired line:\n%s", read(t, path))
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// Lines left by an earlier run are checked when the file is opened.
func TestOpenPrunes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	os.WriteFile(path, []byte(`{"t":1,"addr":"203.0.113.7"}`+"\nnot json\n"), 0o600)
	l, err := Open(path, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	if got := read(t, path); got != "" {
		t.Fatalf("stale lines survived Open:\n%s", got)
	}
}

func TestLineHoldsAddressAndHandshakeOnly(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	l, err := Open(path, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	l.Now = func() time.Time { return time.Unix(1700000000, 0) }
	l.Write("203.0.113.7", "t13d1516h2_8daaf6152771_02713d6af862", "1:65536|00|0|m,a,s,p")
	want := `{"t":1700000000,"addr":"203.0.113.7","ja4":"t13d1516h2_8daaf6152771_02713d6af862","h2":"1:65536|00|0|m,a,s,p"}` + "\n"
	if got := read(t, path); got != want {
		t.Fatalf("got  %swant %s", got, want)
	}
}

// The file stops growing at its cap, and takes lines again once a prune
// has made room.
func TestSizeCap(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	l, err := Open(path, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	now := time.Unix(1700000000, 0)
	l.Now = func() time.Time { return now }
	l.max = 1000
	var full bool
	for i := 0; i < 100; i++ {
		if err := l.Write("203.0.113.7", "ja4", "h2"); err == ErrFull {
			full = true
		} else if err != nil {
			t.Fatal(err)
		}
	}
	if !full {
		t.Fatal("no write was refused")
	}
	if n := len(read(t, path)); n == 0 || n > 1000 {
		t.Fatalf("file is %d bytes, cap is 1000", n)
	}
	now = now.Add(2 * time.Hour)
	if err := l.Prune(0); err != nil {
		t.Fatal(err)
	}
	if err := l.Write("203.0.113.9", "ja4", ""); err != nil {
		t.Fatalf("write after prune made room: %v", err)
	}
	if got := read(t, path); !strings.Contains(got, "203.0.113.9") || strings.Contains(got, "203.0.113.7") {
		t.Fatalf("after prune:\n%s", got)
	}
}

// If the file can't be rewritten, expired lines still must not stay: the
// log is emptied.
func TestFailedPruneEmptiesTheLog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "requests.log")
	l, err := Open(path, time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	now := time.Unix(1700000000, 0)
	l.Now = func() time.Time { return now }
	l.Write("203.0.113.7", "old", "")
	now = now.Add(2 * time.Hour)
	// A directory where the temporary file goes makes the rewrite fail.
	if err := os.Mkdir(path+".tmp", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := l.Prune(0); err == nil {
		t.Fatal("prune reported success without rewriting")
	}
	if got := read(t, path); got != "" {
		t.Fatalf("expired line survived a failed prune:\n%s", got)
	}
	os.Remove(path + ".tmp")
	if err := l.Write("203.0.113.9", "new", ""); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(read(t, path), "203.0.113.9") {
		t.Fatal("log takes no writes after a failed prune")
	}
}
