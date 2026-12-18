package dns

import (
	"net/netip"
	"sync"
	"time"
)

// limiter is response rate limiting: a token bucket per source network.
// DNS over UDP answers whatever address the packet claims to be from, so
// without a limit the server can be pointed at a victim.
type limiter struct {
	rate, burst float64
	mu          sync.Mutex
	buckets     map[netip.Prefix]*bucket
}

type bucket struct {
	tokens float64
	at     time.Time
}

const maxBuckets = 50_000

func newLimiter(rate, burst float64) *limiter {
	return &limiter{rate: rate, burst: burst, buckets: map[netip.Prefix]*bucket{}}
}

// network is the unit that is limited: a victim is a network, not one
// address in it.
func network(a netip.Addr) netip.Prefix {
	bits := 24
	if a.Is6() {
		bits = 56
	}
	p, _ := a.Prefix(bits)
	return p
}

func (l *limiter) allow(a netip.Addr, now time.Time) bool {
	key := network(a)
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.buckets[key]
	if b == nil {
		if len(l.buckets) >= maxBuckets {
			// Too many sources to track: forget them all rather than grow.
			clear(l.buckets)
		}
		b = &bucket{tokens: l.burst, at: now}
		l.buckets[key] = b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.at).Seconds()*l.rate)
	b.at = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// sweep drops buckets that have refilled, which hold nothing worth keeping.
func (l *limiter) sweep(now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	for k, b := range l.buckets {
		if b.tokens+now.Sub(b.at).Seconds()*l.rate >= l.burst {
			delete(l.buckets, k)
		}
	}
}
