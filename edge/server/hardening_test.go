package server

import (
	"crypto/tls"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func shortFirstBytes(t *testing.T) {
	t.Helper()
	old := firstBytesTimeout
	firstBytesTimeout = 300 * time.Millisecond
	t.Cleanup(func() { firstBytesTimeout = old })
}

// closedBy reports whether the server hangs up on c within d.
func closedBy(c net.Conn, d time.Duration) bool {
	c.SetReadDeadline(time.Now().Add(d))
	_, err := io.Copy(io.Discard, c)
	if ne, ok := err.(net.Error); ok && ne.Timeout() {
		return false
	}
	return true
}

func dialTLS(t *testing.T, e *edge, protos ...string) *tls.Conn {
	t.Helper()
	c, err := tls.Dial("tcp", strings.TrimPrefix(e.url, "https://"), &tls.Config{
		InsecureSkipVerify: true, // self-signed test certificate
		NextProtos:         protos,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.Close() })
	return c
}

// A client that connects and then stalls is dropped, wherever it stalls:
// before the hello, after the handshake, or part way into the HTTP/2
// preface. net/http sets no deadline of its own for any of these.
func TestSilentClientIsDropped(t *testing.T) {
	shortFirstBytes(t)
	e := start(t)

	t.Run("no hello", func(t *testing.T) {
		c, err := net.Dial("tcp", strings.TrimPrefix(e.url, "https://"))
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		if !closedBy(c, 3*time.Second) {
			t.Fatal("connection that sent nothing is still open")
		}
	})
	t.Run("half a hello", func(t *testing.T) {
		c, err := net.Dial("tcp", strings.TrimPrefix(e.url, "https://"))
		if err != nil {
			t.Fatal(err)
		}
		defer c.Close()
		c.Write([]byte{22, 3, 1, 2, 0, 1, 0, 1})
		if !closedBy(c, 3*time.Second) {
			t.Fatal("connection that stalled inside its hello is still open")
		}
	})
	t.Run("handshake then nothing", func(t *testing.T) {
		if c := dialTLS(t, e, "h2"); !closedBy(c, 3*time.Second) {
			t.Fatal("connection that sent no request is still open")
		}
	})
	t.Run("part of the preface", func(t *testing.T) {
		c := dialTLS(t, e, "h2")
		c.Write([]byte("PRI * HTTP/2.0\r\n"))
		if !closedBy(c, 3*time.Second) {
			t.Fatal("connection that stalled inside the HTTP/2 preface is still open")
		}
	})
	t.Run("part of a request line", func(t *testing.T) {
		c := dialTLS(t, e, "http/1.1")
		c.Write([]byte("GET"))
		if !closedBy(c, 3*time.Second) {
			t.Fatal("connection that stalled inside its request line is still open")
		}
	})
}

// The first-bytes deadline must not outlive its purpose: a connection that
// did send its request stays usable after the deadline has passed.
func TestConnectionOutlivesFirstBytesDeadline(t *testing.T) {
	shortFirstBytes(t)
	e := start(t)
	for _, h2 := range []bool{true, false} {
		c := client(h2)
		res, _ := get(t, c, e.url+"/", nil)
		if res.StatusCode != 200 {
			t.Fatalf("h2=%v: first request = %d", h2, res.StatusCode)
		}
		time.Sleep(2 * firstBytesTimeout)
		res, _ = get(t, c, e.url+"/api/readout", nil)
		if res.StatusCode != 200 {
			t.Fatalf("h2=%v: request after the deadline = %d", h2, res.StatusCode)
		}
	}
	raw, _ := os.ReadFile(e.logPath)
	if n := strings.Count(string(raw), "\n"); n != 2 {
		t.Fatalf("want 2 connections (each reused after the deadline), log has %d lines", n)
	}
}

func TestSecurityHeaders(t *testing.T) {
	e := start(t)
	for _, h2 := range []bool{true, false} {
		for _, path := range []string{"/", "/assets/index-BfXk3a9d.js", "/api/readout", "/missing"} {
			res, _ := get(t, client(h2), e.url+path, nil)
			for k, want := range map[string]string{
				"Strict-Transport-Security": "max-age=63072000",
				"X-Content-Type-Options":    "nosniff",
				"Referrer-Policy":           "no-referrer",
				"Content-Security-Policy":   csp,
			} {
				if got := res.Header.Get(k); got != want {
					t.Errorf("%s (h2=%v) %s = %q, want %q", path, h2, k, got, want)
				}
			}
		}
	}
}

// The policy allows this origin plus what the client needs, and names no
// other host.
func TestCSP(t *testing.T) {
	dirs := map[string]string{}
	for _, d := range strings.Split(csp, ";") {
		name, val, _ := strings.Cut(strings.TrimSpace(d), " ")
		dirs[name] = val
	}
	for name, want := range map[string]string{
		"default-src":     "'self'",
		"img-src":         "'self' data: blob:",
		"style-src":       "'self' 'unsafe-inline'",
		"object-src":      "'none'",
		"base-uri":        "'none'",
		"form-action":     "'none'",
		"frame-ancestors": "'none'",
	} {
		if dirs[name] != want {
			t.Errorf("%s = %q, want %q", name, dirs[name], want)
		}
	}
	if _, ok := dirs["script-src"]; ok {
		t.Error("script-src is set: scripts must stay on default-src 'self'")
	}
	for _, bad := range []string{"http:", "https:", "*", "unsafe-eval", "."} {
		if strings.Contains(csp, bad) {
			t.Errorf("policy contains %q: %s", bad, csp)
		}
	}
}

// The address comes from the TCP connection. A header that claims another
// one changes neither the readout nor the log.
func TestForwardedHeadersAreIgnored(t *testing.T) {
	e := start(t)
	for _, h2 := range []bool{true, false} {
		_, body := get(t, client(h2), e.url+"/api/readout", map[string]string{
			"X-Forwarded-For":  "203.0.113.9",
			"X-Real-IP":        "203.0.113.9",
			"Forwarded":        "for=203.0.113.9",
			"True-Client-IP":   "203.0.113.9",
			"CF-Connecting-IP": "203.0.113.9",
		})
		m := validate(t, body)
		if got := field(t, m, "ip.masked"); got != "127.0.0.x" {
			t.Errorf("h2=%v: ip.masked = %v, want the socket's address", h2, got)
		}
	}
	raw, err := os.ReadFile(e.logPath)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(raw), "203.0.113") || strings.Count(string(raw), `"addr":"127.0.0.1"`) != 2 {
		t.Errorf("log took an address from a header:\n%s", raw)
	}
}

func TestOnlyHashedNamesAreCachedForever(t *testing.T) {
	for p, want := range map[string]bool{
		"/assets/index-BfXk3a9d.js":      true,
		"/assets/index-DiwrgTda.css":     true,
		"/assets/chunks/map-C_x9-kQ2.js": true,
		"/assets/particle-renderer.js":   false, // a word, not a hash
		"/assets/share-cardimage.png":    false,
		"/assets/plain.js":               false,
		"/assets/logo.abcdefgh1.svg":     false,
		"/index-BfXk3a9d.js":             false, // not under /assets/
		"/fonts/ApercuPro-Regular.otf":   false,
	} {
		if got := hashed(p); got != want {
			t.Errorf("hashed(%s) = %v, want %v", p, got, want)
		}
	}
	e := start(t)
	os.WriteFile(filepath.Join(e.dist, "assets", "particle-renderer.js"), []byte("1"), 0o644)
	res, _ := get(t, client(true), e.url+"/assets/particle-renderer.js", nil)
	if got := res.Header.Get("Cache-Control"); got != "no-cache" {
		t.Errorf("unhashed file Cache-Control = %q, want no-cache", got)
	}
}

func TestLogTTLUpperBound(t *testing.T) {
	t.Setenv("LOG_TTL_HOURS", "8760")
	if _, err := FromEnv(); err != nil {
		t.Errorf("a year refused: %v", err)
	}
	for _, bad := range []string{"8761", "2562048", "9223372036854775807"} {
		t.Setenv("LOG_TTL_HOURS", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("LOG_TTL_HOURS=%s accepted", bad)
		}
	}
}
