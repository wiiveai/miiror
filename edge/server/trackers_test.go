package server

import (
	"crypto/tls"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/wiiveai/miiror/edge/reqlog"
)

// startWithTrackers runs the real stack like start, with a snapshot folder
// next to the client instead of inside it. An empty dir leaves TRACKERS_DIR
// unset.
func startWithTrackers(t *testing.T, dir string) *edge {
	t.Helper()
	tmp := t.TempDir()
	e := &edge{logPath: filepath.Join(tmp, "requests.log"), dist: filepath.Join(tmp, "dist")}
	os.MkdirAll(e.dist, 0o755)
	os.WriteFile(filepath.Join(e.dist, "index.html"), []byte("<!doctype html><title>miiror</title>"), 0o644)
	lg, err := reqlog.Open(e.logPath, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg := &tls.Config{Certificates: []tls.Certificate{selfSigned(t)}, MinVersion: tls.VersionTLS12, NextProtos: []string{"h2", "http/1.1"}}
	srv := HTTPS(Handler(Config{StaticDir: e.dist, TrackersDir: dir, LogTTLHours: 24}, lg))
	go srv.Serve(Listen(ln, cfg))
	t.Cleanup(func() { srv.Close(); lg.Close() })
	e.url = "https://" + ln.Addr().String()
	return e
}

// snapshot writes a small snapshot in the shape jobs/trackers writes, plus
// files that must never be served.
func snapshot(t *testing.T) string {
	t.Helper()
	base := t.TempDir()
	dir := filepath.Join(base, "trackers")
	for name, body := range map[string]string{
		"_meta.json":           `{"line":"Tracker data: Example, CC BY 4.0."}`,
		"_sites.json":          `["news.example","x.example"]`,
		"_top.json":            `{"news":{"site":"news.example","companies":[]}}`,
		"ne/news.example.json": `{"site":"news.example","companies":[]}`,
		"x./x.example.json":    `{"site":"x.example","companies":[]}`,
		"ne/notes.txt":         "not json",
		".hidden.json":         `{"hidden":true}`,
		"_other.json":          `{"other":true}`,
		"ab/zz.example.json":   `{"wrong":"folder"}`,
	} {
		p := filepath.Join(dir, name)
		os.MkdirAll(filepath.Dir(p), 0o755)
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	os.WriteFile(filepath.Join(base, "outside.json"), []byte(`{"outside":true}`), 0o644)
	os.MkdirAll(filepath.Join(dir, "ou"), 0o755)
	os.Symlink(filepath.Join(base, "outside.json"), filepath.Join(dir, "ou", "outside.example.json"))
	os.MkdirAll(filepath.Join(dir, "di", "dir.example.json"), 0o755)
	return dir
}

func TestTrackers(t *testing.T) {
	e := startWithTrackers(t, snapshot(t))
	c := client(true)
	for _, tc := range []struct {
		path   string
		status int
		body   string
	}{
		{"/data/trackers/_meta.json", 200, `{"line":"Tracker data: Example, CC BY 4.0."}`},
		{"/data/trackers/_sites.json", 200, `["news.example","x.example"]`},
		{"/data/trackers/_top.json", 200, `{"news":{"site":"news.example","companies":[]}}`},
		{"/data/trackers/ne/news.example.json", 200, `{"site":"news.example","companies":[]}`},
		{"/data/trackers/x./x.example.json", 200, `{"site":"x.example","companies":[]}`},
		{"/data/trackers/ne/gone.example.json", 404, ""}, // on no list, or its file is gone
		{"/data/trackers/", 404, ""},                          // no directory listing
		{"/data/trackers/ne/", 404, ""},                       //
		{"/data/trackers/ne", 404, ""},                        //
		{"/data/trackers/ne/notes.txt", 404, ""},              // only .json
		{"/data/trackers/.hidden.json", 404, ""},              // only the 3 index names
		{"/data/trackers/_other.json", 404, ""},               //
		{"/data/trackers/ab/zz.example.json", 404, ""},        // the folder must be the site's first 2 characters
		{"/data/trackers/ne/NEWS.example.json", 404, ""},      // names are lowercase
		{"/data/trackers/ou/outside.example.json", 404, ""},   // a symlink out of the folder
		{"/data/trackers/di/dir.example.json", 404, ""},       // a folder with a file's name
		{"/data/trackers/ne/..%2f..%2foutside.json", 404, ""}, //
		{"/data/trackers/ne/news.example.json/x", 404, ""},    //
		{"/data/trackers/ne/a..example.json", 404, ""},        //
	} {
		res, body := get(t, c, e.url+tc.path, nil)
		if res.StatusCode != tc.status {
			t.Errorf("%s = %d, want %d", tc.path, res.StatusCode, tc.status)
			continue
		}
		if got := res.Header.Get("Cache-Control"); got != "no-cache" {
			t.Errorf("%s Cache-Control = %q, want no-cache", tc.path, got)
		}
		if res.Header.Get("Content-Security-Policy") == "" || res.Header.Get("X-Content-Type-Options") != "nosniff" {
			t.Errorf("%s is missing the security headers", tc.path)
		}
		if tc.status != 200 {
			if strings.Contains(string(body), "outside") || strings.Contains(string(body), "{") {
				t.Errorf("%s leaked a file: %s", tc.path, body)
			}
			continue
		}
		if string(body) != tc.body {
			t.Errorf("%s body = %q", tc.path, body)
		}
		if got := res.Header.Get("Content-Type"); got != "application/json" {
			t.Errorf("%s Content-Type = %q", tc.path, got)
		}
		if res.Header.Get("Last-Modified") == "" {
			t.Errorf("%s has no Last-Modified, so no-cache can't revalidate", tc.path)
		}
	}

	// A browser that has the file revalidates and gets 304 with no body.
	res, _ := get(t, c, e.url+"/data/trackers/_meta.json", nil)
	res, body := get(t, c, e.url+"/data/trackers/_meta.json", map[string]string{"If-Modified-Since": res.Header.Get("Last-Modified")})
	if res.StatusCode != http.StatusNotModified || len(body) != 0 {
		t.Errorf("revalidation = %d with %d bytes, want 304 and none", res.StatusCode, len(body))
	}

	req, _ := http.NewRequest("POST", e.url+"/data/trackers/_meta.json", strings.NewReader("x"))
	pres, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	pres.Body.Close()
	if pres.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("POST = %d, want 405", pres.StatusCode)
	}
}

// With no snapshot the route is a clean 404: not the page, not a listing,
// not a 500. The page then shows no company.
func TestTrackersAbsent(t *testing.T) {
	empty := t.TempDir()
	for name, dir := range map[string]string{
		"TRACKERS_DIR unset":        "",
		"folder not there yet":      filepath.Join(empty, "trackers"),
		"folder there and empty":    empty,
		"TRACKERS_DIR names a file": filepath.Join(snapshot(t), "_meta.json"),
	} {
		e := startWithTrackers(t, dir)
		c := client(true)
		for _, p := range []string{"/data/trackers/_meta.json", "/data/trackers/_sites.json", "/data/trackers/_top.json", "/data/trackers/ne/news.example.json", "/data/trackers/"} {
			res, body := get(t, c, e.url+p, nil)
			if res.StatusCode != 404 {
				t.Errorf("%s: %s = %d, want 404", name, p, res.StatusCode)
			}
			if strings.Contains(string(body), "miiror") || strings.Contains(res.Header.Get("Content-Type"), "json") {
				t.Errorf("%s: %s answered with a page or JSON: %q", name, p, body)
			}
			if got := res.Header.Get("Cache-Control"); got != "no-cache" {
				t.Errorf("%s: %s Cache-Control = %q, want no-cache", name, p, got)
			}
		}
		// The page itself is still served.
		if res, _ := get(t, c, e.url+"/", nil); res.StatusCode != 200 {
			t.Errorf("%s: / = %d", name, res.StatusCode)
		}
	}
}

// The path of a site file names the site the visitor came from. It must not
// reach the request log, whether the file is there or not.
func TestTrackerPathIsNotLogged(t *testing.T) {
	e := startWithTrackers(t, snapshot(t))
	c := client(true)
	get(t, c, e.url+"/data/trackers/ne/news.example.json", nil)
	get(t, c, e.url+"/data/trackers/se/secret-site.example.json", nil)
	get(t, c, e.url+"/data/trackers/_sites.json", nil)
	raw, err := os.ReadFile(e.logPath)
	if err != nil {
		t.Fatal(err)
	}
	if n := strings.Count(strings.TrimSpace(string(raw)), "\n") + 1; n != 1 {
		t.Fatalf("want 1 line for 3 requests on 1 connection, got %d:\n%s", n, raw)
	}
	for _, leak := range []string{"news.example", "secret-site", "trackers", ".json", "/data"} {
		if strings.Contains(string(raw), leak) {
			t.Errorf("log holds %q:\n%s", leak, raw)
		}
	}
}

func TestTrackersDirFromEnv(t *testing.T) {
	c, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if c.TrackersDir != "" {
		t.Errorf("TrackersDir = %q with TRACKERS_DIR unset, want none", c.TrackersDir)
	}
	t.Setenv("TRACKERS_DIR", "/opt/miiror/datasets/trackers")
	if c, _ = FromEnv(); c.TrackersDir != "/opt/miiror/datasets/trackers" {
		t.Errorf("TrackersDir = %q", c.TrackersDir)
	}
}
