package server

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

func TestMapArchive(t *testing.T) {
	dir := t.TempDir()
	archive := bytes.Repeat([]byte("0123456789abcdef"), 2048) // 32 KiB
	file := filepath.Join(dir, "streets.pmtiles")
	if err := os.WriteFile(file, archive, 0o644); err != nil {
		t.Fatal(err)
	}
	h := Handler(Config{StaticDir: t.TempDir(), MapFile: file, LogTTLHours: 24}, nil)
	do := func(h http.Handler, method, path, rng string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, path, nil)
		if rng != "" {
			r.Header.Set("Range", rng)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	// The page's first request: the first 16 KiB.
	w := do(h, "GET", mapPath, "bytes=0-16383")
	if w.Code != http.StatusPartialContent || !bytes.Equal(w.Body.Bytes(), archive[:16384]) {
		t.Fatalf("first 16 KiB: status %d, %d bytes", w.Code, w.Body.Len())
	}
	for k, want := range map[string]string{
		"Content-Range":           "bytes 0-16383/32768",
		"Content-Type":            "application/octet-stream",
		"Cache-Control":           "no-cache",
		"Content-Security-Policy": csp,
		"X-Content-Type-Options":  "nosniff",
	} {
		if got := w.Header().Get(k); got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	// A tile from the middle, and a range that runs past the end of a small archive.
	if w := do(h, "GET", mapPath, "bytes=20000-20015"); w.Code != http.StatusPartialContent || w.Body.String() != string(archive[20000:20016]) {
		t.Errorf("middle: status %d body %q", w.Code, w.Body)
	}
	if w := do(h, "GET", mapPath, "bytes=32760-49143"); w.Code != http.StatusPartialContent || w.Body.Len() != 8 {
		t.Errorf("past the end: status %d, %d bytes", w.Code, w.Body.Len())
	}

	// Never the whole file, a list of ranges, an open end or a long range.
	for _, rng := range []string{
		"", "bytes=0-", "bytes=-500", "bytes=0-10,20-30", "bytes=0-0,0-0,0-0", "bytes=10-5", "bytes= 0-10", "items=0-10",
		"bytes=0-" + strconv.Itoa(maxMapRange), "bytes=0-99999999999999999999",
	} {
		w := do(h, "GET", mapPath, rng)
		if w.Code != http.StatusRequestedRangeNotSatisfiable || w.Body.Len() > 100 {
			t.Errorf("Range %q: status %d, %d bytes", rng, w.Code, w.Body.Len())
		}
		if got := w.Header().Get("Content-Range"); got != "bytes */32768" {
			t.Errorf("Range %q: Content-Range %q", rng, got)
		}
	}
	if w := do(h, "GET", mapPath, "bytes=0-"+strconv.Itoa(maxMapRange-1)); w.Code != http.StatusPartialContent {
		t.Errorf("a range of exactly the limit: status %d", w.Code)
	}
	if w := do(h, "GET", mapPath, "bytes=40000-40010"); w.Code != http.StatusRequestedRangeNotSatisfiable {
		t.Errorf("a range that starts past the end: status %d", w.Code)
	}
	if w := do(h, "HEAD", mapPath, ""); w.Code != http.StatusOK || w.Body.Len() != 0 || w.Header().Get("Content-Length") != "32768" {
		t.Errorf("HEAD: status %d, %d bytes, length %q", w.Code, w.Body.Len(), w.Header().Get("Content-Length"))
	}
	if w := do(h, "POST", mapPath, "bytes=0-10"); w.Code != http.StatusMethodNotAllowed || w.Header().Get("Allow") != "GET, HEAD" {
		t.Errorf("POST: status %d", w.Code)
	}
	// Only the one name. Nothing else under /data/map/ is looked for.
	for _, p := range []string{"/data/map/", "/data/map/other.pmtiles", "/data/map/streets.pmtiles/x", "/data/map/../map/streets.pmtiles.bak"} {
		if w := do(h, "GET", p, "bytes=0-10"); w.Code == http.StatusPartialContent || w.Code == http.StatusOK {
			t.Errorf("%s: status %d", p, w.Code)
		}
	}

	// No MAP_FILE, a missing file, a folder: a plain 404, and the page keeps its particle streets.
	for name, c := range map[string]Config{
		"unset":   {StaticDir: t.TempDir(), LogTTLHours: 24},
		"missing": {StaticDir: t.TempDir(), MapFile: filepath.Join(dir, "gone.pmtiles"), LogTTLHours: 24},
		"folder":  {StaticDir: t.TempDir(), MapFile: dir, LogTTLHours: 24},
	} {
		if w := do(Handler(c, nil), "GET", mapPath, "bytes=0-16383"); w.Code != http.StatusNotFound {
			t.Errorf("%s: status %d", name, w.Code)
		}
	}
}

func TestMapFileFromEnv(t *testing.T) {
	t.Setenv("MAP_FILE", "/opt/miiror/datasets/map/streets.pmtiles")
	c, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if c.MapFile != "/opt/miiror/datasets/map/streets.pmtiles" {
		t.Errorf("MapFile = %q", c.MapFile)
	}
}
