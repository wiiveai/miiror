package trace

import (
	"net/netip"
	"sync"
	"time"
)

const (
	// Window is how long an address waits between traces.
	Window = 10 * time.Minute
	// MaxRunning is how many traces may run at once.
	MaxRunning = 20
	// maxTracked caps the table of recent addresses. At 20 traces at once
	// it can't fill in practice. If it does, new addresses wait.
	maxTracked = 1 << 16
)

// Limiter allows one trace per address per Window and MaxRunning at once.
// It remembers an address for Window, in memory only, and then forgets it.
// An IPv6 address counts as its /64, so one visitor can't cycle through
// the addresses of their own network.
type Limiter struct {
	mu      sync.Mutex
	until   map[netip.Addr]time.Time
	running int
	swept   time.Time
	now     func() time.Time
}

func NewLimiter() *Limiter {
	return &Limiter{until: map[netip.Addr]time.Time{}, now: time.Now}
}

func key(a netip.Addr) netip.Addr {
	a = a.Unmap().WithZone("")
	if a.Is6() {
		if p, err := a.Prefix(64); err == nil {
			return p.Addr()
		}
	}
	return a
}

// Acquire reports whether a may be traced now. If so it returns a release
// func to call when the trace ends. If not, release is nil and wait says
// how long until it is worth asking again. A refused request does not use
// up the address's turn.
func (l *Limiter) Acquire(a netip.Addr) (release func(), wait time.Duration) {
	k := key(a)
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if now.Sub(l.swept) >= time.Minute {
		for addr, t := range l.until {
			if !now.Before(t) {
				delete(l.until, addr)
			}
		}
		l.swept = now
	}
	if t, ok := l.until[k]; ok && now.Before(t) {
		return nil, t.Sub(now)
	}
	if l.running >= MaxRunning || len(l.until) >= maxTracked {
		return nil, Budget
	}
	l.until[k] = now.Add(Window)
	l.running++
	var once sync.Once
	return func() {
		once.Do(func() {
			l.mu.Lock()
			l.running--
			l.mu.Unlock()
		})
	}, 0
}
