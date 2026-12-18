package server

import (
	"crypto/tls"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/wiiveai/miiror/edge/counts"
)

// The count routes are wired into the edge's handler, the readout hands
// out the salt they accept, and anything else under /api/ is still 404.
func TestCountRoutes(t *testing.T) {
	const token = "test-token-0123456789abcdef"
	file := filepath.Join(t.TempDir(), "counts.json")
	st, err := counts.Open(counts.Config{File: file, Token: token, SaltDays: 30})
	if err != nil {
		t.Fatal(err)
	}
	h := Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24, Store: st}, nil)
	do := func(method, path, body, auth string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "https://miiror.com"+path, strings.NewReader(body))
		if auth != "" {
			r.Header.Set("Authorization", auth)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}

	if w := do("POST", "/api/count/visit", "", ""); w.Code != http.StatusNoContent {
		t.Fatalf("beacon: status %d", w.Code)
	}
	var out struct {
		Rarity counts.Salt `json:"rarity"`
	}
	json.Unmarshal(do("GET", "/api/readout", "", "").Body.Bytes(), &out)
	if out.Rarity.Salt == "" || out.Rarity.RotatesDays != 30 {
		t.Fatalf("readout rarity = %+v", out.Rarity)
	}
	body := `{"salt":"` + out.Rarity.Salt + `","hash":"` + strings.Repeat("ab", 32) + `"}`
	if w := do("POST", "/api/rarity", body, ""); w.Code != 200 || strings.TrimSpace(w.Body.String()) != `{"same":1,"total":1}` {
		t.Errorf("rarity: status %d body %s", w.Code, w.Body)
	}
	if w := do("GET", "/api/stats", "", ""); w.Code != http.StatusUnauthorized {
		t.Errorf("stats without a token: status %d", w.Code)
	}
	w := do("GET", "/api/stats", "", "Bearer "+token)
	if w.Code != 200 || !strings.Contains(w.Body.String(), `"visits":1`) {
		t.Errorf("stats: status %d body %s", w.Code, w.Body)
	}
	if w.Header().Get("Content-Security-Policy") == "" {
		t.Error("count routes skip the edge's security headers")
	}
	if w := do("GET", "/api/other", "", ""); w.Code != http.StatusNotFound {
		t.Errorf("/api/other: status %d", w.Code)
	}

	// Without a store the routes don't exist.
	h = Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24}, nil)
	for _, p := range []string{"/api/count/visit", "/api/rarity", "/api/stats"} {
		if w := do("POST", p, "", "Bearer "+token); w.Code != http.StatusNotFound {
			t.Errorf("%s without a store: status %d", p, w.Code)
		}
	}
	// Flush first: until then the file holds only what Open wrote, and
	// this check would pass whatever the handlers kept.
	if err := st.Flush(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(file)
	if err != nil || !strings.Contains(string(b), `"visits":1`) {
		t.Fatalf("the counts were not saved: %s, %v", b, err)
	}
	if strings.Contains(string(b), "192.0.2.") {
		t.Errorf("counts file holds the client address: %s", b)
	}
}

// One connection gets counts.ConnBurst posts and then 429, over the real
// listener, on HTTP/2 and HTTP/1.1. A new connection starts a new budget.
func TestCountLimitPerConnection(t *testing.T) {
	for _, h2 := range []bool{true, false} {
		st, err := counts.Open(counts.Config{File: filepath.Join(t.TempDir(), "counts.json"), SaltDays: 30})
		if err != nil {
			t.Fatal(err)
		}
		ln, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		cfg := &tls.Config{Certificates: []tls.Certificate{selfSigned(t)}, NextProtos: []string{"h2", "http/1.1"}}
		srv := HTTPS(Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24, Store: st}, nil))
		go srv.Serve(Listen(ln, cfg))
		t.Cleanup(func() { srv.Close() })
		url := "https://" + ln.Addr().String()

		post := func(c *http.Client, path string) int {
			res, err := c.Post(url+path, "", nil)
			if err != nil {
				t.Fatal(err)
			}
			io.Copy(io.Discard, res.Body)
			res.Body.Close()
			return res.StatusCode
		}
		c := client(h2)
		for i := 0; i < counts.ConnBurst; i++ {
			if code := post(c, "/api/count/visit"); code != http.StatusNoContent {
				t.Fatalf("h2=%v post %d: status %d", h2, i, code)
			}
		}
		for _, p := range []string{"/api/count/visit", "/api/rarity", "/api/count/nope"} {
			if code := post(c, p); code != http.StatusTooManyRequests {
				t.Errorf("h2=%v %s past the budget: status %d, want 429", h2, p, code)
			}
		}
		// The readout is not a count and is not limited.
		if res, _ := get(t, c, url+"/api/readout", nil); res.StatusCode != 200 {
			t.Errorf("h2=%v readout past the budget: status %d", h2, res.StatusCode)
		}
		if n := st.Stats().Days[0].Visits; n != counts.ConnBurst {
			t.Errorf("h2=%v: %d visits counted, want %d", h2, n, counts.ConnBurst)
		}
		if code := post(client(h2), "/api/count/visit"); code != http.StatusNoContent {
			t.Errorf("h2=%v a new connection: status %d", h2, code)
		}
	}
}

// A counts file that can't be read turns counting off. It doesn't stop the
// edge, and it doesn't overwrite the file.
func TestDamagedCountsFileTurnsCountingOff(t *testing.T) {
	file := filepath.Join(t.TempDir(), "counts.json")
	os.WriteFile(file, nil, 0o600) // what a lost write leaves behind
	st := openCounts(counts.Config{File: file, SaltDays: 30})
	if st != nil {
		t.Fatal("an empty counts file opened")
	}
	if b, _ := os.ReadFile(file); len(b) != 0 {
		t.Errorf("the damaged file was overwritten: %s", b)
	}
	if err := st.Flush(); err != nil { // Run defers this on a nil store
		t.Error(err)
	}
	h := Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24, Store: st}, nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "https://miiror.com/api/readout", nil))
	if w.Code != 200 || strings.Contains(w.Body.String(), "rarity") {
		t.Errorf("readout with counting off: status %d body %s", w.Code, w.Body)
	}
	w = httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("POST", "https://miiror.com/api/count/visit", nil))
	if w.Code != http.StatusNotFound {
		t.Errorf("count with counting off: status %d", w.Code)
	}
}

func TestFromEnvReadsCounts(t *testing.T) {
	t.Setenv("STATS_TOKEN", "short")
	if _, err := FromEnv(); err == nil {
		t.Error("a short STATS_TOKEN was accepted")
	}
	t.Setenv("STATS_TOKEN", "")
	t.Setenv("RARITY_SALT_DAYS", "14")
	c, err := FromEnv()
	if err != nil || c.Counts.SaltDays != 14 || c.Counts.File != "/var/lib/miiror/counts.json" {
		t.Errorf("got %+v, %v", c.Counts, err)
	}
}
