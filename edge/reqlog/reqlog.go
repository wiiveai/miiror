// Package reqlog is the edge's only log: one file, one line per connection,
// holding the client's address and its handshake fingerprints and nothing
// else. Lines are deleted once they are older than the TTL.
package reqlog

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"sync"
	"time"
)

// Line is everything a log line holds. Adding a field here widens what the
// edge keeps about a visitor, which AGENTS.md guardrail 2 does not allow.
type Line struct {
	T    int64  `json:"t"` // unix seconds, needed to expire the line
	Addr string `json:"addr"`
	JA4  string `json:"ja4,omitempty"`
	H2   string `json:"h2,omitempty"`
}

// Log appends lines to one file and prunes old ones.
type Log struct {
	mu   sync.Mutex
	path string
	f    *os.File
	ttl  time.Duration
	// Now is the clock. Tests replace it.
	Now func() time.Time
}

// Open opens or creates the log file and drops lines already past the TTL.
func Open(path string, ttl time.Duration) (*Log, error) {
	l := &Log{path: path, ttl: ttl, Now: time.Now}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if err := l.Prune(0); err != nil {
		return nil, err
	}
	return l, nil
}

// Write appends one line.
func (l *Log) Write(addr, ja4, h2 string) error {
	b, err := json.Marshal(Line{T: l.Now().Unix(), Addr: addr, JA4: ja4, H2: h2})
	if err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	_, err = l.f.Write(append(b, '\n'))
	return err
}

// Prune rewrites the file without the lines older than the TTL less early.
// A line that can't be read as a Line is dropped too.
func (l *Log) Prune(early time.Duration) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutoff := l.Now().Add(-l.ttl + early).Unix()

	old, err := os.ReadFile(l.path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	var keep bytes.Buffer
	sc := bufio.NewScanner(bytes.NewReader(old))
	sc.Buffer(make([]byte, 0, 4096), 1<<20)
	for sc.Scan() {
		var line Line
		if json.Unmarshal(sc.Bytes(), &line) == nil && line.T > cutoff {
			keep.Write(sc.Bytes())
			keep.WriteByte('\n')
		}
	}
	if l.f != nil && keep.Len() == len(old) {
		return nil // nothing expired
	}
	tmp := l.path + ".tmp"
	if err := os.WriteFile(tmp, keep.Bytes(), 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, l.path); err != nil {
		return err
	}
	f, err := os.OpenFile(l.path, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o600)
	if err != nil {
		return err
	}
	if l.f != nil {
		l.f.Close()
	}
	l.f = f
	return nil
}

// Run prunes on a timer until ctx ends. Each pass removes lines that would
// pass the TTL before the next one, so no line is ever on disk past it.
func (l *Log) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			l.Prune(min(every, l.ttl))
		}
	}
}

// Close closes the file.
func (l *Log) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.f.Close()
}
