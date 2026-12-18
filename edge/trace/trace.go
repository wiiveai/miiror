// Package trace answers GET /api/trace: the hops between the edge and the
// visitor who asked. The target is the address of the TCP connection the
// request arrived on and nothing else. No query parameter, header or body
// is read, so no request can point a trace at another address.
//
// A trace is rate limited (see Limiter), finishes inside Budget with the
// hops it has, and is written to no log.
//
// The edge's rule is "no outbound request to a third-party service while
// serving a visit". A trace sends packets, so this is how it keeps the rule:
//
//   - Every probe is addressed to the visitor's own address, the one their
//     connection came from. No probe is addressed to anyone else. Routers
//     on the way see it for the same reason they see the page being sent
//     back: they carry the edge's traffic to that address.
//   - A probe is an ICMP echo request with a fixed payload. It carries
//     nothing the visitor sent and nothing the edge knows about them.
//   - No service is asked about a hop. There is no reverse DNS and no whois
//     lookup. Owner and city come from Locate, which must answer from a
//     dataset on this machine (edge/geo) and must not use the network.
package trace

import (
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"
)

// Budget is how long one trace may probe. The ticket's limit is 4 s for
// the whole answer. The rest is left for lookups and the write.
const Budget = 3500 * time.Millisecond

// Probe is one answer from the path: the router that answered a probe
// sent with this TTL, or the visitor's own address (You).
type Probe struct {
	TTL  int
	Addr netip.Addr
	RTT  time.Duration
	You  bool
}

// Tracer finds the hops to target. When ctx ends it returns what it has.
type Tracer interface {
	Trace(ctx context.Context, target netip.Addr) ([]Probe, error)
}

// Locate names the network that owns an address and the city it is in.
// It is the seam for edge/geo. Either answer may be "", and is then left
// out of the response.
type Locate func(netip.Addr) (owner, city string)

// Response is the body of GET /api/trace. It is a readout with only
// route filled, so it validates against contract/readout.schema.json.
type Response struct {
	V     int     `json:"v"`
	Ms    float64 `json:"ms"`
	Route Route   `json:"route"`
}

type Route struct {
	Reached bool  `json:"reached"`
	Hops    []Hop `json:"hops"`
}

type Hop struct {
	N          int     `json:"n,omitempty"`
	AddrMasked string  `json:"addrMasked,omitempty"`
	Owner      string  `json:"owner,omitempty"`
	City       string  `json:"city,omitempty"`
	RttMs      float64 `json:"rttMs,omitempty"`
	You        bool    `json:"you,omitempty"`
}

// Handler answers GET /api/trace.
type Handler struct {
	Tracer  Tracer
	Limiter *Limiter
	Locate  Locate        // edge/geo's local lookup. nil: no owner or city
	Budget  time.Duration // 0 means Budget
}

// New returns the handler the edge serves: ICMP probes, the ticket's
// limits, and locate (which may be nil) for owner and city.
func New(locate Locate) *Handler {
	return &Handler{Tracer: &ICMP{}, Limiter: NewLimiter(), Locate: locate}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	start := time.Now()
	w.Header().Set("Cache-Control", "no-store")
	// The one place the target comes from: the connection's own address.
	ap, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		http.Error(w, "no address to trace", http.StatusBadRequest)
		return
	}
	target := ap.Addr().Unmap().WithZone("")

	var probes []Probe
	// Only an address on the public internet is probed. A loopback or
	// private caller (a local run) gets the "you" row and no probes.
	if public(target) {
		release, wait := h.Limiter.Acquire(target)
		if release == nil {
			w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
			http.Error(w, "too many traces", http.StatusTooManyRequests)
			return
		}
		budget := h.Budget
		if budget <= 0 {
			budget = Budget
		}
		ctx, cancel := context.WithTimeout(r.Context(), budget)
		probes, err = h.Tracer.Trace(ctx, target)
		cancel()
		release()
		if err != nil && len(probes) == 0 {
			http.Error(w, "trace unavailable", http.StatusServiceUnavailable)
			return
		}
	}

	out := Response{V: 1, Route: h.route(target, probes)}
	out.Ms = float64(time.Since(start).Microseconds()) / 1000
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(out)
}

// route turns probes into the hops the page shows. The last hop is always
// the visitor, and it never carries an address, an owner or a city.
func (h *Handler) route(target netip.Addr, probes []Probe) Route {
	sort.SliceStable(probes, func(i, j int) bool { return probes[i].TTL < probes[j].TTL })
	you := Hop{You: true}
	var rt Route
	seen := map[int]bool{}
	for _, p := range probes {
		if p.You || p.Addr == target {
			rt.Reached = true
			you.N, you.RttMs = p.TTL, ms(p.RTT)
			break
		}
		if p.TTL < 1 || seen[p.TTL] || !p.Addr.IsValid() {
			continue
		}
		seen[p.TTL] = true
		hop := Hop{N: p.TTL, AddrMasked: Mask(p.Addr), RttMs: ms(p.RTT)}
		if h.Locate != nil {
			hop.Owner, hop.City = h.Locate(p.Addr)
		}
		rt.Hops = append(rt.Hops, hop)
	}
	rt.Hops = append(rt.Hops, you)
	return rt
}

// notPublic lists the IPv4 ranges that IsGlobalUnicast lets through but
// that are not on the public internet: "this network", carrier-grade NAT
// (100.64.0.0/10), protocol assignments, benchmarking and reserved space.
// A connection from one of them came from inside the edge's own network.
var notPublic = []netip.Prefix{
	netip.MustParsePrefix("0.0.0.0/8"),
	netip.MustParsePrefix("100.64.0.0/10"),
	netip.MustParsePrefix("192.0.0.0/24"),
	netip.MustParsePrefix("198.18.0.0/15"),
	netip.MustParsePrefix("240.0.0.0/4"),
}

// global is the IPv6 space that is routed on the public internet.
var global = netip.MustParsePrefix("2000::/3")

// public reports whether a may be probed: it is an address on the public
// internet, not a loopback, link-local, private, shared or reserved one.
func public(a netip.Addr) bool {
	if !a.IsValid() || !a.IsGlobalUnicast() || a.IsPrivate() {
		return false
	}
	if a.Is6() {
		return global.Contains(a)
	}
	for _, p := range notPublic {
		if p.Contains(a) {
			return false
		}
	}
	return true
}

func ms(d time.Duration) float64 {
	return math.Round(float64(d.Microseconds())/10) / 100
}

// Mask hides the last octet of an IPv4 address or the last 80 bits of an
// IPv6 one, the same way the readout masks ip.masked.
func Mask(a netip.Addr) string {
	a = a.Unmap().WithZone("")
	if a.Is4() {
		b := a.As4()
		return strconv.Itoa(int(b[0])) + "." + strconv.Itoa(int(b[1])) + "." + strconv.Itoa(int(b[2])) + ".x"
	}
	b := a.As16()
	parts := make([]string, 0, 3)
	for i := 0; i < 6; i += 2 {
		parts = append(parts, strconv.FormatUint(uint64(b[i])<<8|uint64(b[i+1]), 16))
	}
	return strings.Join(parts, ":") + ":x:x:x:x:x"
}
