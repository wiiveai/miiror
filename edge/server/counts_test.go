package server

import (
	"encoding/json"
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
	if b, _ := os.ReadFile(file); strings.Contains(string(b), "192.0.2.") {
		t.Errorf("counts file holds the client address: %s", b)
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
