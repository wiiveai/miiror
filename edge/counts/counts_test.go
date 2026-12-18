package counts

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

const token = "test-token-0123456789abcdef"

// clock is a settable time for a Store.
type clock struct{ t time.Time }

func (c *clock) now() time.Time { return c.t }

func open(t *testing.T, file string, ck *clock) *Store {
	t.Helper()
	// Open ran on the wall clock. Start the salt period again on the
	// test's clock.
	s, err := Open(Config{File: file, Token: token, SaltDays: 30})
	if err != nil {
		t.Fatal(err)
	}
	s.Now = ck.now
	s.mu.Lock()
	s.st.Rarity = rarity{}
	if err := s.rotate(); err != nil {
		t.Fatal(err)
	}
	s.mu.Unlock()
	return s
}

func newStore(t *testing.T) (*Store, *clock, string) {
	t.Helper()
	ck := &clock{time.Date(2026, 12, 18, 23, 59, 0, 0, time.UTC)}
	file := filepath.Join(t.TempDir(), "state", "counts.json")
	return open(t, file, ck), ck, file
}

func mux(s *Store) http.Handler {
	m := http.NewServeMux()
	s.Register(m)
	return m
}

func do(h http.Handler, method, path, body string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://miiror.com"+path, strings.NewReader(body))
	r.RemoteAddr = "203.0.113.77:51234"
	r.Header.Set("User-Agent", "Mozilla/5.0 test-agent")
	r.Header.Set("Cookie", "id=user-A")
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func hashOf(salt, fp string) string {
	sum := sha256.Sum256([]byte(salt + ":" + fp))
	return hex.EncodeToString(sum[:])
}

func TestCountPerDay(t *testing.T) {
	s, ck, _ := newStore(t)
	h := mux(s)
	for _, e := range Events {
		if w := do(h, "POST", "/api/count/"+e, "", map[string]string{"Sec-Fetch-Site": "same-origin"}); w.Code != http.StatusNoContent {
			t.Fatalf("%s: status %d", e, w.Code)
		}
	}
	do(h, "POST", "/api/count/visit", "", nil)
	ck.t = ck.t.Add(2 * time.Minute) // past midnight UTC
	do(h, "POST", "/api/count/visit", "", nil)

	got := s.Stats().Days
	want := []StatsDay{
		{"2026-12-18", Day{Visits: 2, Section07: 1, ShareTaps: 1, WiiveClicks: 1, SharedVisits: 1}},
		{"2026-12-19", Day{Visits: 1}},
	}
	if len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
		t.Errorf("got %+v\nwant %+v", got, want)
	}
}

func TestCountRefusals(t *testing.T) {
	s, _, _ := newStore(t)
	h := mux(s)
	for _, tc := range []struct {
		method, path string
		hdr          map[string]string
		want         int
	}{
		{"GET", "/api/count/visit", nil, http.StatusMethodNotAllowed},
		{"POST", "/api/count/nope", nil, http.StatusNotFound},
		{"POST", "/api/count/", nil, http.StatusNotFound},
		{"POST", "/api/count/visit/extra", nil, http.StatusNotFound},
		{"POST", "/api/count/visit", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
		{"POST", "/api/count/visit", map[string]string{"Sec-Fetch-Site": "same-site"}, http.StatusForbidden},
		{"POST", "/api/rarity", map[string]string{"Sec-Fetch-Site": "cross-site"}, http.StatusForbidden},
	} {
		if w := do(h, tc.method, tc.path, "", tc.hdr); w.Code != tc.want {
			t.Errorf("%s %s %v: status %d, want %d", tc.method, tc.path, tc.hdr, w.Code, tc.want)
		}
	}
	if days := s.Stats().Days; len(days) != 0 {
		t.Errorf("a refused request was counted: %+v", days)
	}
}

// The guardrail: counters only. Nothing about the request that made a
// count reaches the file, and no response sets a cookie.
func TestNothingAboutTheVisitorIsKept(t *testing.T) {
	s, _, file := newStore(t)
	h := mux(s)
	salt := s.Salt().Salt
	hash := hashOf(salt, "fp-A")
	body := `{"salt":"` + salt + `","hash":"` + hash + `"}`
	for _, w := range []*httptest.ResponseRecorder{
		do(h, "POST", "/api/count/visit?who=user-A", "payload-user-A", nil),
		do(h, "POST", "/api/rarity", body, nil),
	} {
		if w.Code >= 300 {
			t.Fatalf("status %d", w.Code)
		}
		if c := w.Header().Get("Set-Cookie"); c != "" {
			t.Errorf("response sets a cookie: %q", c)
		}
	}
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	b, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	for _, leak := range []string{"203.0.113", "test-agent", "user-A", "payload", "fp-A"} {
		if strings.Contains(string(b), leak) {
			t.Errorf("counts file holds %q: %s", leak, b)
		}
	}
	// The file is exactly: days of counters, and the salt period's counts.
	var st map[string]json.RawMessage
	if err := json.Unmarshal(b, &st); err != nil || len(st) != 2 {
		t.Fatalf("file has keys other than days and rarity: %s", b)
	}
	var r map[string]json.RawMessage
	json.Unmarshal(st["rarity"], &r)
	if len(r) != 4 {
		t.Errorf("rarity holds more than period, salt, total, hashes: %s", st["rarity"])
	}
	var hashes map[string]uint32
	json.Unmarshal(r["hashes"], &hashes)
	if len(hashes) != 1 || hashes[hash] != 1 {
		t.Errorf("hashes = %v, want one count", hashes)
	}
	if st, _ := os.Stat(file); st.Mode().Perm() != 0o600 {
		t.Errorf("file mode %v, want 0600", st.Mode().Perm())
	}
}

func TestRarity(t *testing.T) {
	s, _, _ := newStore(t)
	h := mux(s)
	salt := s.Salt()
	if len(salt.Salt) != 32 || salt.RotatesDays != 30 {
		t.Fatalf("salt = %+v", salt)
	}
	send := func(fp string) (int, RarityResponse) {
		b, _ := json.Marshal(rarityRequest{Salt: salt.Salt, Hash: hashOf(salt.Salt, fp)})
		w := do(h, "POST", "/api/rarity", string(b), nil)
		var out RarityResponse
		json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out
	}
	send("fp-A")
	send("fp-B")
	code, got := send("fp-A")
	if code != 200 || got != (RarityResponse{Same: 2, Total: 3}) {
		t.Errorf("status %d, got %+v, want same 2 of total 3", code, got)
	}

	good := hashOf(salt.Salt, "fp-A")
	for name, tc := range map[string]struct {
		body string
		want int
	}{
		"not json":       {"fp-A", 400},
		"short hash":     {`{"salt":"` + salt.Salt + `","hash":"abc"}`, 400},
		"uppercase hash": {`{"salt":"` + salt.Salt + `","hash":"` + strings.ToUpper(good) + `"}`, 400},
		"wrong salt":     {`{"salt":"` + strings.Repeat("0", 32) + `","hash":"` + good + `"}`, 409},
		"no salt":        {`{"hash":"` + good + `"}`, 409},
		"too long":       {`{"salt":"` + salt.Salt + `","hash":"` + good + `","pad":"` + strings.Repeat("x", 300) + `"}`, 400},
	} {
		if w := do(h, "POST", "/api/rarity", tc.body, nil); w.Code != tc.want {
			t.Errorf("%s: status %d, want %d", name, w.Code, tc.want)
		}
	}
	if w := do(h, "GET", "/api/rarity", "", nil); w.Code != http.StatusMethodNotAllowed {
		t.Errorf("GET: status %d", w.Code)
	}
	if r := s.Stats().Rarity; r.Total != 3 || r.Distinct != 2 {
		t.Errorf("refused requests changed the counts: %+v", r)
	}
}

func TestSaltRotates(t *testing.T) {
	s, ck, file := newStore(t)
	old := s.Salt().Salt
	hash := hashOf(old, "fp-A")
	if _, _, err := s.Add(old, hash); err != nil {
		t.Fatal(err)
	}
	st := s.Stats().Rarity
	next, _ := time.Parse(dayLayout, st.NextSalt)
	if d := next.Sub(ck.t); d <= 0 || d > 30*24*time.Hour {
		t.Fatalf("next rotation %s is not within 30 days of %s", st.NextSalt, ck.t)
	}

	ck.t = next.Add(-time.Second)
	if s.Salt().Salt != old {
		t.Fatal("salt changed before its period ended")
	}
	ck.t = next
	fresh := s.Salt().Salt
	if fresh == old {
		t.Fatal("salt did not rotate")
	}
	if _, _, err := s.Add(old, hash); err != ErrStaleSalt {
		t.Errorf("old salt: err = %v, want ErrStaleSalt", err)
	}
	if r := s.Stats().Rarity; r.Total != 0 || r.Distinct != 0 {
		t.Errorf("counts survived the rotation: %+v", r)
	}
	// The old hashes are gone from disk at the next save, not just from memory.
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(file); strings.Contains(string(b), hash) || strings.Contains(string(b), old) {
		t.Errorf("old salt or hash still on disk: %s", b)
	}
	// Rotation doesn't touch the daily counters.
	s.Count("visit")
	if same, total, err := s.Add(fresh, hashOf(fresh, "fp-A")); err != nil || same != 1 || total != 1 {
		t.Errorf("after rotation: same %d total %d err %v", same, total, err)
	}
}

func TestPersistsAcrossRestart(t *testing.T) {
	s, ck, file := newStore(t)
	s.Count("visit")
	s.Count("share")
	salt := s.Salt().Salt
	s.Add(salt, hashOf(salt, "fp-A"))
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}

	s2, err := Open(Config{File: file, SaltDays: 30})
	if err != nil {
		t.Fatal(err)
	}
	s2.Now = ck.now
	// Open ran on the wall clock, which is a later salt period than the
	// test clock's, so only the daily counters are expected back.
	days := s2.Stats().Days
	if len(days) != 1 || days[0].Visits != 1 || days[0].ShareTaps != 1 {
		t.Errorf("days after reopen = %+v", days)
	}

	os.WriteFile(file, []byte("not json"), 0o600)
	if _, err := Open(Config{File: file, SaltDays: 30}); err == nil {
		t.Error("a corrupt file opened without an error")
	}
}

func TestSamePeriodSurvivesRestart(t *testing.T) {
	file := filepath.Join(t.TempDir(), "counts.json")
	s, err := Open(Config{File: file, SaltDays: 365})
	if err != nil {
		t.Fatal(err)
	}
	salt := s.Salt().Salt
	s.Add(salt, hashOf(salt, "fp-A"))
	s.Flush()
	s2, err := Open(Config{File: file, SaltDays: 365})
	if err != nil {
		t.Fatal(err)
	}
	if s2.Salt().Salt != salt {
		t.Skip("the year-long salt period rolled over between two calls")
	}
	if same, total, _ := s2.Add(salt, hashOf(salt, "fp-A")); same != 2 || total != 2 {
		t.Errorf("same %d total %d, want 2 and 2", same, total)
	}
}

func TestOldDaysAreDropped(t *testing.T) {
	s, ck, _ := newStore(t)
	s.Count("visit")
	ck.t = ck.t.AddDate(0, 0, KeepDays-1)
	s.Count("visit")
	if n := len(s.Stats().Days); n != 2 {
		t.Fatalf("%d days, want 2", n)
	}
	ck.t = ck.t.AddDate(0, 0, 1)
	s.Count("visit")
	days := s.Stats().Days
	if len(days) != 2 || days[0].Date == "2026-12-18" {
		t.Errorf("the day %d days back was kept: %+v", KeepDays, days)
	}
}

func TestHashCap(t *testing.T) {
	s, _, _ := newStore(t)
	salt := s.Salt().Salt
	known := hashOf(salt, "known")
	s.Add(salt, known)
	s.mu.Lock()
	for i := len(s.st.Rarity.Hashes); i < MaxHashes; i++ {
		s.st.Rarity.Hashes[strconv.Itoa(i)] = 1
	}
	s.mu.Unlock()
	if _, _, err := s.Add(salt, hashOf(salt, "new")); err != ErrFull {
		t.Errorf("new hash at the cap: err = %v, want ErrFull", err)
	}
	if same, _, err := s.Add(salt, known); err != nil || same != 2 {
		t.Errorf("known hash at the cap: same %d err %v", same, err)
	}
	b, _ := json.Marshal(rarityRequest{Salt: salt, Hash: hashOf(salt, "new")})
	if w := do(mux(s), "POST", "/api/rarity", string(b), nil); w.Code != http.StatusServiceUnavailable {
		t.Errorf("status %d, want 503", w.Code)
	}
}

func TestStatsNeedsTheToken(t *testing.T) {
	s, _, _ := newStore(t)
	h := mux(s)
	s.Count("visit")
	salt := s.Salt().Salt
	hash := hashOf(salt, "fp-A")
	s.Add(salt, hash)

	for name, auth := range map[string]string{
		"none":         "",
		"wrong":        "Bearer wrong-token-0123456789abcdef",
		"prefix":       "Bearer " + token[:len(token)-1],
		"longer":       "Bearer " + token + "x",
		"wrong scheme": "Basic " + token,
		"bare":         token,
	} {
		hdr := map[string]string{}
		if auth != "" {
			hdr["Authorization"] = auth
		}
		w := do(h, "GET", "/api/stats", "", hdr)
		if w.Code != http.StatusUnauthorized || strings.Contains(w.Body.String(), "visits") {
			t.Errorf("%s: status %d body %q", name, w.Code, w.Body)
		}
	}
	// The token is not taken from the URL, where it would end up in
	// browser history and proxies.
	if w := do(h, "GET", "/api/stats?token="+token, "", nil); w.Code != http.StatusUnauthorized {
		t.Errorf("token in the query: status %d", w.Code)
	}
	if w := do(h, "POST", "/api/stats", "", map[string]string{"Authorization": "Bearer " + token}); w.Code != http.StatusMethodNotAllowed {
		t.Errorf("POST: status %d", w.Code)
	}

	w := do(h, "GET", "/api/stats", "", map[string]string{"Authorization": "Bearer " + token})
	if w.Code != 200 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, cache-control %q", w.Code, w.Header().Get("Cache-Control"))
	}
	var got Stats
	if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Days) != 1 || got.Days[0].Date != "2026-12-18" || got.Days[0].Visits != 1 ||
		got.Rarity.Total != 1 || got.Rarity.Distinct != 1 || got.Rarity.RotatesDays != 30 {
		t.Errorf("got %+v", got)
	}
	if body := w.Body.String(); strings.Contains(body, hash) || strings.Contains(body, salt) {
		t.Errorf("stats carries a hash or the salt: %s", body)
	}
}

func TestStatsOffWithoutAToken(t *testing.T) {
	s, err := Open(Config{File: filepath.Join(t.TempDir(), "counts.json"), SaltDays: 30})
	if err != nil {
		t.Fatal(err)
	}
	for _, auth := range []string{"", "Bearer ", "Bearer x"} {
		if w := do(mux(s), "GET", "/api/stats", "", map[string]string{"Authorization": auth}); w.Code != http.StatusNotFound {
			t.Errorf("auth %q: status %d, want 404", auth, w.Code)
		}
	}
}

func TestNilStore(t *testing.T) {
	var s *Store
	if s.Salt() != nil {
		t.Error("nil store returned a salt")
	}
	s.Register(http.NewServeMux()) // must not panic
}

func TestFromEnv(t *testing.T) {
	for _, k := range []string{"COUNTS_FILE", "STATS_TOKEN", "RARITY_SALT_DAYS"} {
		t.Setenv(k, "")
	}
	c, err := FromEnv()
	if err != nil || c != (Config{File: "/var/lib/miiror/counts.json", SaltDays: 30}) {
		t.Errorf("defaults = %+v, %v", c, err)
	}
	t.Setenv("COUNTS_FILE", "/tmp/c.json")
	t.Setenv("STATS_TOKEN", token)
	t.Setenv("RARITY_SALT_DAYS", "7")
	c, err = FromEnv()
	if err != nil || c != (Config{File: "/tmp/c.json", Token: token, SaltDays: 7}) {
		t.Errorf("got %+v, %v", c, err)
	}
	for _, bad := range []string{"0", "-1", "366", "seven"} {
		t.Setenv("RARITY_SALT_DAYS", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("RARITY_SALT_DAYS=%s accepted", bad)
		}
	}
	t.Setenv("RARITY_SALT_DAYS", "")
	t.Setenv("STATS_TOKEN", "short")
	if _, err := FromEnv(); err == nil {
		t.Error("a short STATS_TOKEN was accepted")
	}
}

func TestConnBudget(t *testing.T) {
	s, _, _ := newStore(t)
	h := mux(s)
	ctx := ConnContext(context.Background(), nil)
	post := func(path string) int {
		r := httptest.NewRequest("POST", "https://miiror.com"+path, nil).WithContext(ctx)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w.Code
	}
	for i := 0; i < ConnBurst; i++ {
		if code := post("/api/count/visit"); code != http.StatusNoContent {
			t.Fatalf("post %d: status %d", i, code)
		}
	}
	if code := post("/api/count/visit"); code != http.StatusTooManyRequests {
		t.Errorf("past the budget: status %d", code)
	}
	if code := post("/api/rarity"); code != http.StatusTooManyRequests {
		t.Errorf("rarity past the budget: status %d", code)
	}
	if n := s.Stats().Days[0].Visits; n != ConnBurst {
		t.Errorf("%d visits, want %d", n, ConnBurst)
	}

	// It refills one post per ConnRefill, up to ConnBurst and no further.
	t0 := time.Unix(1_800_000_000, 0)
	b := &budget{last: t0}
	if b.take(t0.Add(ConnRefill - time.Millisecond)) {
		t.Error("a post was allowed before the refill")
	}
	if !b.take(t0.Add(ConnRefill)) || b.take(t0.Add(ConnRefill)) {
		t.Error("one refill should allow exactly one post")
	}
	n := 0
	for b.take(t0.Add(1000 * ConnRefill)) {
		n++
	}
	if n != ConnBurst {
		t.Errorf("after a long idle: %d posts, want %d", n, ConnBurst)
	}
}

// A save that fails keeps the counts in memory and tries again, and the
// file on disk is never a partial one.
func TestFailedSaveIsRetried(t *testing.T) {
	s, _, file := newStore(t)
	s.Count("visit")
	before, _ := os.ReadFile(file)
	// A folder where the temporary file goes makes the write fail.
	if err := os.Mkdir(file+".tmp", 0o700); err != nil {
		t.Fatal(err)
	}
	if err := s.Flush(); err == nil {
		t.Fatal("the save did not fail")
	}
	if after, _ := os.ReadFile(file); string(after) != string(before) {
		t.Errorf("a failed save changed the file: %s", after)
	}
	os.Remove(file + ".tmp")
	if err := s.Flush(); err != nil {
		t.Fatal(err)
	}
	if b, _ := os.ReadFile(file); !strings.Contains(string(b), `"visits":1`) {
		t.Errorf("the count was dropped after a failed save: %s", b)
	}
	var nilStore *Store
	if err := nilStore.Flush(); err != nil {
		t.Error(err)
	}
}
