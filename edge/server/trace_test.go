package server

import (
	"testing"
)

// /api/trace is served by the real stack. The test client is on loopback,
// which is never probed, so the answer is the bare route: just "you".
func TestTraceRoute(t *testing.T) {
	e := start(t)
	res, body := get(t, client(true), e.url+"/api/trace?target=198.51.100.7", map[string]string{"X-Forwarded-For": "198.51.100.7"})
	if res.StatusCode != 200 || res.Header.Get("Cache-Control") != "no-store" {
		t.Fatalf("status %d, Cache-Control %q: %s", res.StatusCode, res.Header.Get("Cache-Control"), body)
	}
	m := validate(t, body)
	hops := field(t, m, "route.hops").([]any)
	if len(hops) != 1 || hops[0].(map[string]any)["you"] != true || len(hops[0].(map[string]any)) != 1 {
		t.Errorf("got %s", body)
	}
	if res, _ := get(t, client(true), e.url+"/api/trace/198.51.100.7", nil); res.StatusCode != 404 {
		t.Errorf("/api/trace/<address>: status %d, want 404", res.StatusCode)
	}
}
