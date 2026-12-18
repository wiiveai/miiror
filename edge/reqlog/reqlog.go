// Package reqlog is the edge's only log: one file, one line per connection,
// holding the client's address and its handshake fingerprints and nothing
// else. Lines are deleted once they are older than the TTL.
package reqlog

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"log"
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
	size int64 // bytes in the file
	max  int64
	// Now is the clock. Tests replace it.
	Now func() time.Time
}

// Open opens or creates the log file and drops lines already past the TTL.
func Open(path string, ttl time.Duration) (*Log, error) {
	l := &Log{path: path, ttl: ttl, max: MaxBytes, Now: time.Now}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	if err := l.Prune(0); err != nil {
		return nil, err
	}
	return l, nil
}

// MaxBytes is the most the log file may hold. Anyone can open connections,
// so without a cap a flood inside one TTL fills the disk. At the cap new
// lines are dropped until a prune makes room.
const MaxBytes = 64 << 20

// Write appends one line.
func (l *Log) Write(addr, ja4, h2 string) error {
	b, err := json.Marshal(Line{T: l.Now().Unix(), Addr: addr, JA4: ja4, H2: h2})
	if err != nil {
		return err
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.f == nil {
		return os.ErrClosed
	}
	if l.size+int64(len(b))+1 > l.max {
		return ErrFull
	}
	n, err := l.f.Write(append(b, '\n'))
	l.size += int64(n)
	return err
}

// ErrFull means the log is at its size cap and the line was not written.
var ErrFull = errors.New("reqlog: log is full")

// Prune rewrites the file without the lines older than the TTL less early.
// A line that can't be read as a Line is dropped too. If the rewrite fails
// the file is emptied instead: losing young lines is better than keeping
// old ones past the TTL.
func (l *Log) Prune(early time.Duration) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	err := l.prune(l.Now().Add(-l.ttl + early).Unix())
	if err != nil {
		if terr := os.Truncate(l.path, 0); terr == nil || os.IsNotExist(terr) {
			l.size = 0
		}
		os.Remove(l.path + ".tmp")
	}
	if l.f == nil {
		f, oerr := os.OpenFile(l.path, os.O_APPEND|os.O_WRONLY|os.O_CREATE, 0o600)
		if oerr != nil {
			return errors.Join(err, oerr)
		}
		l.f = f
	}
	return err
}

// prune streams the file through a filter, so memory stays flat however
// big the file is.
func (l *Log) prune(cutoff int64) error {
	var oldSize, kept int64
	tmp := l.path + ".tmp"
	out, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	defer out.Close()
	w := bufio.NewWriter(out)
	in, err := os.Open(l.path)
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	if err == nil {
		defer in.Close()
		if st, err := in.Stat(); err == nil {
			oldSize = st.Size()
		}
		sc := bufio.NewScanner(in)
		sc.Buffer(make([]byte, 0, 4096), 1<<16)
		for sc.Scan() {
			var line Line
			if json.Unmarshal(sc.Bytes(), &line) == nil && line.T > cutoff {
				w.Write(sc.Bytes())
				w.WriteByte('\n')
				kept += int64(len(sc.Bytes())) + 1
			}
		}
		// A scan error (a line too long to be one of ours) drops the
		// rest of the file, which errs on the side of deleting.
	}
	if l.f != nil && kept == oldSize {
		os.Remove(tmp)
		return nil // nothing expired
	}
	if err := w.Flush(); err != nil {
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, l.path); err != nil {
		return err
	}
	if l.f != nil {
		l.f.Close()
		l.f = nil
	}
	l.size = kept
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
			if err := l.Prune(min(every, l.ttl)); err != nil {
				// The error names the log file, never a line in it.
				log.Printf("request log prune failed, log emptied: %v", err)
			}
		}
	}
}

// Close closes the file.
func (l *Log) Close() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.f == nil {
		return nil
	}
	err := l.f.Close()
	l.f = nil
	return err
}
