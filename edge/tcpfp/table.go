package tcpfp

import (
	"math"
	"net"
	"net/netip"
	"sync"
	"time"
)

// synTTL is how long a SYN waits for its connection to be accepted.
const synTTL = 30 * time.Second

// maxPending bounds the memory a flood of SYNs can take: about 100 bytes
// each. When the table is full, new SYNs are not kept.
const maxPending = 1 << 16

// Readout is the contract's tcp object. A value that could not be read is
// left out.
type Readout struct {
	OS         string  `json:"os,omitempty"`
	Hops       *int    `json:"hops,omitempty"`
	RTTMs      float64 `json:"rttMs,omitempty"`
	DistanceKm float64 `json:"distanceKm,omitempty"`
}

type pending struct {
	syn  SYN
	seen time.Time
}

type live struct {
	syn    SYN
	hasSYN bool
	rtt    time.Duration
}

// table holds SYNs by source address and port until their connection is
// accepted, and then for as long as that connection is open.
type table struct {
	mu      sync.Mutex
	pending map[netip.AddrPort]pending
	conns   map[netip.AddrPort]*live
	swept   time.Time
	now     func() time.Time
}

func newTable() *table {
	return &table{pending: map[netip.AddrPort]pending{}, conns: map[netip.AddrPort]*live{}, now: time.Now}
}

func (t *table) add(s SYN) {
	t.mu.Lock()
	defer t.mu.Unlock()
	now := t.now()
	if now.Sub(t.swept) > synTTL/6 {
		t.sweepLocked(now)
	}
	if _, ok := t.pending[s.Src]; !ok && len(t.pending) >= maxPending {
		return
	}
	t.pending[s.Src] = pending{s, now}
}

// sweep drops every SYN that has waited synTTL. add does this as SYNs
// arrive, and the Sniffer's timer does it when none do, so a SYN whose
// connection never came is gone within synTTL + synTTL/6 on a quiet edge
// too.
func (t *table) sweep() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.sweepLocked(t.now())
}

func (t *table) sweepLocked(now time.Time) {
	t.swept = now
	for k, p := range t.pending {
		if now.Sub(p.seen) >= synTTL {
			delete(t.pending, k)
		}
	}
}

// take removes and returns the SYN for key. Callers hold t.mu.
func (t *table) take(key netip.AddrPort) (SYN, bool) {
	p, ok := t.pending[key]
	if !ok {
		return SYN{}, false
	}
	delete(t.pending, key)
	if t.now().Sub(p.seen) >= synTTL {
		return SYN{}, false
	}
	return p.syn, true
}

func (t *table) open(key netip.AddrPort, rtt time.Duration) *live {
	t.mu.Lock()
	defer t.mu.Unlock()
	l := &live{rtt: rtt}
	l.syn, l.hasSYN = t.take(key)
	t.conns[key] = l
	return l
}

// close forgets the connection open returned l for. If the visitor's
// address and port have since been taken by a newer connection, that one
// is left alone.
func (t *table) close(key netip.AddrPort, l *live) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.conns[key] == l {
		delete(t.conns, key)
	}
}

func (t *table) lookup(key netip.AddrPort) *Readout {
	t.mu.Lock()
	defer t.mu.Unlock()
	l := t.conns[key]
	if l == nil {
		return nil
	}
	// The capture runs beside the accept loop, so on a very short path the
	// connection can be accepted before its SYN has been read.
	if !l.hasSYN {
		l.syn, l.hasSYN = t.take(key)
	}
	out := &Readout{}
	if l.hasSYN {
		out.OS = Classify(l.syn)
		if h, ok := l.syn.Hops(); ok {
			out.Hops = &h
		}
	}
	if l.rtt > 0 {
		// Never 0: a 0 would be dropped from the JSON and leave a distance
		// with no round-trip time beside it.
		out.RTTMs = math.Max(math.Round(float64(l.rtt.Microseconds())/10)/100, 0.01)
		out.DistanceKm = DistanceKm(l.rtt)
	}
	if *out == (Readout{}) {
		return nil
	}
	return out
}

// kmPerRTTMs turns round-trip time into distance. Light in fibre covers
// about 200 km in a millisecond. Half the round trip is one way, and a
// route is about 1.5 times as long as the straight line between its ends:
// 200 / 2 / 1.5. The last mile adds delay that is not distance, so this
// runs high on slow access links. It is rough, and the page says so.
const kmPerRTTMs = 200.0 / 2 / 1.5

// maxKm is half the Earth's circumference: nothing is farther away.
const maxKm = 20000

// DistanceKm is a rough distance for a round-trip time, to 2 significant
// figures so it does not look more exact than it is.
func DistanceKm(rtt time.Duration) float64 {
	km := float64(rtt.Microseconds()) / 1000 * kmPerRTTMs
	if km <= 0 {
		return 0
	}
	if km > maxKm {
		return maxKm
	}
	mag := math.Pow(10, math.Floor(math.Log10(km))-1)
	if mag < 1 {
		mag = 1
	}
	km = math.Round(km/mag) * mag
	if km < 1 {
		km = 1
	}
	return km
}

func addrKey(a net.Addr) (netip.AddrPort, bool) {
	if ta, ok := a.(*net.TCPAddr); ok {
		ap := ta.AddrPort()
		return netip.AddrPortFrom(ap.Addr().Unmap().WithZone(""), ap.Port()), ap.IsValid()
	}
	return netip.AddrPort{}, false
}

func parseKey(remote string) (netip.AddrPort, bool) {
	ap, err := netip.ParseAddrPort(remote)
	if err != nil {
		return netip.AddrPort{}, false
	}
	return netip.AddrPortFrom(ap.Addr().Unmap().WithZone(""), ap.Port()), true
}
