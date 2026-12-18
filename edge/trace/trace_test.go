package trace

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"
)

// fake is a Tracer that records what it was asked to trace.
type fake struct {
	mu      sync.Mutex
	targets []netip.Addr
	probes  []Probe
	err     error
	block   chan struct{} // when set, Trace waits for it or for ctx
	started chan struct{}
}

func (f *fake) Trace(ctx context.Context, target netip.Addr) ([]Probe, error) {
	f.mu.Lock()
	f.targets = append(f.targets, target)
	f.mu.Unlock()
	if f.started != nil {
		f.started <- struct{}{}
	}
	if f.block != nil {
		select {
		case <-f.block:
		case <-ctx.Done():
		}
	}
	return f.probes, f.err
}

func (f *fake) seen() []netip.Addr {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]netip.Addr(nil), f.targets...)
}

func handler(f *fake) *Handler {
	return &Handler{Tracer: f, Limiter: NewLimiter()}
}

func do(h http.Handler, method, remote, url string, hdr map[string]string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, url, strings.NewReader("target=198.51.100.7"))
	r.RemoteAddr = remote
	for k, v := range hdr {
		r.Header.Set(k, v)
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	return w
}

func decode(t *testing.T, w *httptest.ResponseRecorder) Response {
	t.Helper()
	if w.Code != 200 {
		t.Fatalf("status %d: %s", w.Code, w.Body)
	}
	var out Response
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil {
		t.Fatal(err)
	}
	return out
}

// The target check: whatever the request says, the trace goes to the
// address the connection came from.
func TestTargetIsTheConnectionOnly(t *testing.T) {
	other := "198.51.100.7"
	for _, tc := range []struct{ remote, want string }{
		{"203.0.113.9:50000", "203.0.113.9"},
		{"[::ffff:203.0.113.10]:50000", "203.0.113.10"},
		{"[2001:db8:1:2::9]:50000", "2001:db8:1:2::9"},
	} {
		f := &fake{}
		w := do(handler(f), "GET", tc.remote,
			"https://"+other+"/api/trace?target="+other+"&ip="+other+"&host="+other+"&addr="+other+"&to="+other,
			map[string]string{
				"X-Forwarded-For":  other,
				"X-Real-IP":        other,
				"Forwarded":        "for=" + other,
				"True-Client-IP":   other,
				"CF-Connecting-IP": other,
				"Host":             other,
				"Content-Type":     "application/x-www-form-urlencoded",
			})
		decode(t, w)
		got := f.seen()
		if len(got) != 1 || got[0] != netip.MustParseAddr(tc.want) {
			t.Errorf("remote %s: traced %v, want only %s", tc.remote, got, tc.want)
		}
	}
}

func TestOnlyGet(t *testing.T) {
	for _, m := range []string{"POST", "PUT", "HEAD", "DELETE"} {
		f := &fake{}
		if w := do(handler(f), m, "203.0.113.9:50000", "/api/trace", nil); w.Code != 405 {
			t.Errorf("%s: status %d, want 405", m, w.Code)
		}
		if len(f.seen()) != 0 {
			t.Errorf("%s started a trace", m)
		}
	}
}

func TestNoAddressNoTrace(t *testing.T) {
	f := &fake{}
	if w := do(handler(f), "GET", "not an address", "/api/trace?target=198.51.100.7", nil); w.Code != 400 {
		t.Errorf("status %d, want 400", w.Code)
	}
	if len(f.seen()) != 0 {
		t.Error("traced without a connection address")
	}
}

// A caller that is not on the public internet gets "you" and no probes.
func TestPrivateAddressIsNotProbed(t *testing.T) {
	for _, remote := range []string{"127.0.0.1:1", "10.1.2.3:1", "192.168.1.5:1", "169.254.169.254:1", "[::1]:1", "[fe80::1%eth0]:1", "[fd00::1]:1",
		// carrier-grade NAT, "this network", benchmarking, reserved, broadcast, multicast
		"100.64.0.1:1", "100.127.255.254:1", "0.1.2.3:1", "198.18.0.1:1", "192.0.0.8:1", "240.0.0.1:1", "255.255.255.255:1", "224.0.0.1:1",
		"[::ffff:10.1.2.3]:1", "[::ffff:100.64.0.1]:1", "[::]:1", "[ff02::1]:1", "[64:ff9b::a01:203]:1", "[fec0::1]:1"} {
		f := &fake{}
		out := decode(t, do(handler(f), "GET", remote, "/api/trace", nil))
		if len(f.seen()) != 0 {
			t.Errorf("%s was probed", remote)
		}
		if out.Route.Reached || len(out.Route.Hops) != 1 || out.Route.Hops[0] != (Hop{You: true}) {
			t.Errorf("%s: got %+v", remote, out.Route)
		}
	}
}

func TestRateLimitPerAddress(t *testing.T) {
	f := &fake{}
	h := handler(f)
	now := time.Unix(1_800_000_000, 0)
	h.Limiter.now = func() time.Time { return now }

	if w := do(h, "GET", "203.0.113.9:50000", "/api/trace", nil); w.Code != 200 {
		t.Fatalf("first trace: status %d", w.Code)
	}
	// Same address, another connection, 9 minutes 59 seconds later.
	now = now.Add(Window - time.Second)
	w := do(h, "GET", "203.0.113.9:50001", "/api/trace", nil)
	if w.Code != 429 {
		t.Fatalf("second trace inside the window: status %d, want 429", w.Code)
	}
	if got := w.Header().Get("Retry-After"); got != "1" {
		t.Errorf("Retry-After = %q, want 1", got)
	}
	// Another address is not held back.
	if w := do(h, "GET", "203.0.113.10:50000", "/api/trace", nil); w.Code != 200 {
		t.Errorf("other address: status %d", w.Code)
	}
	now = now.Add(time.Second)
	if w := do(h, "GET", "203.0.113.9:50002", "/api/trace", nil); w.Code != 200 {
		t.Errorf("after the window: status %d", w.Code)
	}
	if n := len(f.seen()); n != 3 {
		t.Errorf("%d traces ran, want 3", n)
	}
}

// One IPv6 network is one visitor.
func TestRateLimitIPv6Network(t *testing.T) {
	h := handler(&fake{})
	if w := do(h, "GET", "[2001:db8:1:2::1]:1", "/api/trace", nil); w.Code != 200 {
		t.Fatalf("status %d", w.Code)
	}
	if w := do(h, "GET", "[2001:db8:1:2:ffff::2]:1", "/api/trace", nil); w.Code != 429 {
		t.Errorf("same /64: status %d, want 429", w.Code)
	}
	if w := do(h, "GET", "[2001:db8:1:3::1]:1", "/api/trace", nil); w.Code != 200 {
		t.Errorf("other /64: status %d", w.Code)
	}
}

func TestRateLimitRunning(t *testing.T) {
	f := &fake{block: make(chan struct{}), started: make(chan struct{}, MaxRunning)}
	h := handler(f)
	var wg sync.WaitGroup
	for i := 0; i < MaxRunning; i++ {
		remote := netip.AddrPortFrom(netip.AddrFrom4([4]byte{203, 0, 113, byte(i + 1)}), 4000).String()
		wg.Add(1)
		go func() {
			defer wg.Done()
			if w := do(h, "GET", remote, "/api/trace", nil); w.Code != 200 {
				t.Errorf("%s: status %d", remote, w.Code)
			}
		}()
	}
	for i := 0; i < MaxRunning; i++ {
		<-f.started
	}
	// Trace 21 is refused while 20 run.
	w := do(h, "GET", "198.51.100.1:4000", "/api/trace", nil)
	if w.Code != 429 || w.Header().Get("Retry-After") == "" {
		t.Errorf("trace %d: status %d, Retry-After %q, want 429", MaxRunning+1, w.Code, w.Header().Get("Retry-After"))
	}
	close(f.block)
	wg.Wait()
	// Being refused for load did not use up that address's turn.
	f.started = nil
	if w := do(h, "GET", "198.51.100.1:4001", "/api/trace", nil); w.Code != 200 {
		t.Errorf("after the others finished: status %d", w.Code)
	}
}

func TestLimiterForgets(t *testing.T) {
	l := NewLimiter()
	now := time.Unix(1_800_000_000, 0)
	l.now = func() time.Time { return now }
	for i := 0; i < 5; i++ {
		release, _ := l.Acquire(netip.AddrFrom4([4]byte{203, 0, 113, byte(i)}))
		release()
		release() // twice is harmless
	}
	now = now.Add(Window + time.Minute)
	release, _ := l.Acquire(netip.MustParseAddr("198.51.100.1"))
	release()
	if len(l.until) != 1 || l.running != 0 {
		t.Errorf("limiter holds %d addresses and %d running, want 1 and 0", len(l.until), l.running)
	}
}

func TestLastHopIsYou(t *testing.T) {
	target := netip.MustParseAddr("203.0.113.9")
	f := &fake{probes: []Probe{
		{TTL: 3, Addr: netip.MustParseAddr("2001:db8:aa:bb:cc::1"), RTT: 3210 * time.Microsecond},
		{TTL: 1, Addr: netip.MustParseAddr("192.0.2.1"), RTT: 400 * time.Microsecond},
		{TTL: 5, You: true, RTT: 12 * time.Millisecond},
		{TTL: 6, Addr: netip.MustParseAddr("192.0.2.99")}, // past the visitor: dropped
	}}
	h := handler(f)
	var located []netip.Addr
	h.Locate = func(a netip.Addr) (string, string) {
		located = append(located, a)
		if a.Is4() {
			return "Example Net", "Dallas"
		}
		return "", ""
	}
	out := decode(t, do(h, "GET", "203.0.113.9:1", "/api/trace", nil))
	want := []Hop{
		{N: 1, AddrMasked: "192.0.2.x", Owner: "Example Net", City: "Dallas", RttMs: 0.4},
		{N: 3, AddrMasked: "2001:db8:aa:x:x:x:x:x", RttMs: 3.21},
		{N: 5, RttMs: 12, You: true},
	}
	if !out.Route.Reached || len(out.Route.Hops) != len(want) {
		t.Fatalf("got %+v", out.Route)
	}
	for i := range want {
		if out.Route.Hops[i] != want[i] {
			t.Errorf("hop %d = %+v, want %+v", i, out.Route.Hops[i], want[i])
		}
	}
	for _, a := range located {
		if a == target {
			t.Error("the visitor's address was looked up for the route")
		}
	}
	if body := w2s(do(handler(f), "GET", "203.0.113.9:1", "/api/trace", nil)); strings.Contains(body, "203.0.113") {
		t.Errorf("response carries the visitor's address: %s", body)
	}
}

func w2s(w *httptest.ResponseRecorder) string { return w.Body.String() }

// A router that answers from the visitor's own address is the visitor.
func TestTargetAddressNeverListed(t *testing.T) {
	f := &fake{probes: []Probe{
		{TTL: 1, Addr: netip.MustParseAddr("192.0.2.1")},
		{TTL: 2, Addr: netip.MustParseAddr("203.0.113.9")},
	}}
	out := decode(t, do(handler(f), "GET", "203.0.113.9:1", "/api/trace", nil))
	last := out.Route.Hops[len(out.Route.Hops)-1]
	if len(out.Route.Hops) != 2 || last != (Hop{N: 2, You: true}) || !out.Route.Reached {
		t.Errorf("got %+v", out.Route)
	}
}

// Out of time: the hops found so far come back, well inside 4 seconds.
func TestBudgetReturnsWhatItHas(t *testing.T) {
	f := &fake{block: make(chan struct{}), probes: []Probe{{TTL: 2, Addr: netip.MustParseAddr("192.0.2.1"), RTT: time.Millisecond}}}
	h := handler(f)
	h.Budget = 50 * time.Millisecond
	start := time.Now()
	out := decode(t, do(h, "GET", "203.0.113.9:1", "/api/trace", nil))
	if d := time.Since(start); d > time.Second {
		t.Errorf("took %v", d)
	}
	if out.Route.Reached || len(out.Route.Hops) != 2 || out.Route.Hops[0].N != 2 || out.Route.Hops[1] != (Hop{You: true}) {
		t.Errorf("got %+v", out.Route)
	}
	if Budget >= 4*time.Second || retryAfter+quiet >= Budget {
		t.Errorf("default budget %v leaves no room under 4 s", Budget)
	}
}

func TestTracerFailure(t *testing.T) {
	f := &fake{err: context.DeadlineExceeded}
	w := do(handler(f), "GET", "203.0.113.9:1", "/api/trace", nil)
	if w.Code != 503 || strings.Contains(w.Body.String(), "203.0.113") {
		t.Errorf("status %d body %q", w.Code, w.Body)
	}
}

func TestMask(t *testing.T) {
	for in, want := range map[string]string{
		"203.0.113.77":                           "203.0.113.x",
		"::ffff:203.0.113.77":                    "203.0.113.x",
		"2001:db8:1234:5678:9abc:def0:1234:5678": "2001:db8:1234:x:x:x:x:x",
	} {
		if got := Mask(netip.MustParseAddr(in)); got != want {
			t.Errorf("Mask(%s) = %s, want %s", in, got, want)
		}
	}
}
