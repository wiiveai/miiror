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
	swept       time.Time
	over        uint8 // packets from sources the full table can't track
}

type bucket struct {
	tokens float64
	at     time.Time
	over   uint8 // packets over the limit, to answer every second one
}

const maxBuckets = 50_000

type verdict int

const (
	verdictAnswer verdict = iota // under the limit
	verdictSlip                  // over: send the truncated bit and nothing else
	verdictDrop                  // over: send nothing
)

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

func (l *limiter) allow(a netip.Addr, now time.Time) verdict {
	key := network(a)
	l.mu.Lock()
	defer l.mu.Unlock()
	b := l.buckets[key]
	if b == nil {
		if len(l.buckets) >= maxBuckets && now.Sub(l.swept) >= time.Second {
			l.sweepLocked(now)
		}
		if len(l.buckets) >= maxBuckets {
			// Too many sources to track. Forgetting them would hand every
			// source a fresh burst, which a flood of forged addresses
			// could then do on purpose. A source that can't be tracked is
			// treated as over its limit instead: it is told to use TCP.
			l.over++
			return over(l.over)
		}
		b = &bucket{tokens: l.burst, at: now}
		l.buckets[key] = b
	}
	b.tokens = min(l.burst, b.tokens+now.Sub(b.at).Seconds()*l.rate)
	b.at = now
	if b.tokens < 1 {
		b.over++
		return over(b.over)
	}
	b.tokens--
	b.over = 0
	return verdictAnswer
}

// over picks what the nth packet over the limit gets: the first is told
// to retry over TCP, the second is dropped, and so on. Half the packets
// aimed at a victim never leave, and a real resolver still hears back.
func over(n uint8) verdict {
	if n%2 == 1 {
		return verdictSlip
	}
	return verdictDrop
}

// sweep drops buckets that have refilled, which hold nothing worth keeping.
func (l *limiter) sweep(now time.Time) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sweepLocked(now)
}

func (l *limiter) sweepLocked(now time.Time) {
	l.swept = now
	for k, b := range l.buckets {
		if b.tokens+now.Sub(b.at).Seconds()*l.rate >= l.burst {
			delete(l.buckets, k)
		}
	}
}
