package trace

import (
	"context"
	"encoding/binary"
	"errors"
	"net/netip"
	"sync"
	"testing"
	"time"
)

type packet struct {
	b    []byte
	from netip.Addr
}

// path is a pretend network: routers at TTL 1 to dest-1, then the target.
// silent says how many probes each TTL ignores before it answers.
type path struct {
	target netip.Addr
	dest   int // 0: the target never answers
	silent map[int]int
	wall   int   // a router at this TTL refuses to pass probes on
	fail   error // every Send fails with this

	stray []netip.Addr // destinations other than the target

	mu     sync.Mutex
	sent   []int
	in     chan packet
	closed chan struct{}
}

func newPath(target string, dest int, silent map[int]int) *path {
	return &path{target: netip.MustParseAddr(target), dest: dest, silent: silent,
		in: make(chan packet, 256), closed: make(chan struct{})}
}

func router(ttl int) netip.Addr { return netip.AddrFrom4([4]byte{192, 0, 2, byte(ttl)}) }

func (p *path) Send(ttl int, msg []byte, dst netip.Addr) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.sent = append(p.sent, ttl)
	if dst != p.target {
		p.stray = append(p.stray, dst)
		return errors.New("probe sent to another address")
	}
	if p.fail != nil {
		return p.fail
	}
	if p.wall > 0 && ttl >= p.wall {
		// Like a real router: "time exceeded" to the probe that dies
		// there, "unreachable" to every probe that would go further.
		typ := byte(v4Unreachable)
		if ttl == p.wall {
			typ = v4Exceeded
			if p.silent[ttl] > 0 {
				p.silent[ttl]--
				return nil
			}
		}
		p.in <- packet{quote4(typ, p.target, binary.BigEndian.Uint16(msg[4:]), binary.BigEndian.Uint16(msg[6:]), 0), router(p.wall)}
		return nil
	}
	hop := ttl
	if p.dest > 0 && ttl >= p.dest {
		hop = p.dest
	}
	if p.silent[hop] > 0 {
		p.silent[hop]--
		return nil
	}
	id, seq := binary.BigEndian.Uint16(msg[4:]), binary.BigEndian.Uint16(msg[6:])
	switch {
	case p.dest > 0 && ttl >= p.dest:
		b := echo(false, id, seq)
		b[0] = v4EchoReply
		p.in <- packet{b, p.target}
	case p.dest == 0 && ttl > 4:
		// past the last router that answers, nothing comes back
	default:
		p.in <- packet{quote4(v4Exceeded, p.target, id, seq, 0), router(ttl)}
	}
	return nil
}

func (p *path) Recv(buf []byte) (int, netip.Addr, error) {
	select {
	case pk := <-p.in:
		return copy(buf, pk.b), pk.from, nil
	case <-p.closed:
		return 0, netip.Addr{}, errors.New("closed")
	}
}

func (p *path) Close() error { close(p.closed); return nil }

func run(t *testing.T, p *path, budget time.Duration) ([]Probe, time.Duration) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), budget)
	defer cancel()
	start := time.Now()
	tr := &ICMP{open: func(bool) (packetConn, error) { return p, nil }}
	probes, err := tr.Trace(ctx, p.target)
	if err != nil {
		t.Fatal(err)
	}
	took := time.Since(start)
	// Trace does not report a failed Send, so the target check is made
	// here: no probe may have been addressed to anyone but the target.
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.stray) > 0 {
		t.Fatalf("probes were sent to %v, want only %v", p.stray, p.target)
	}
	if len(p.sent) > 2*maxHops {
		t.Errorf("sent %d probes, want at most %d", len(p.sent), 2*maxHops)
	}
	return probes, took
}

func ttls(probes []Probe) (out []int) {
	for _, p := range probes {
		out = append(out, p.TTL)
	}
	return out
}

func equal(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestTraceReachesTheVisitor(t *testing.T) {
	t.Parallel()
	p := newPath("203.0.113.9", 6, nil)
	probes, took := run(t, p, Budget)
	if !equal(ttls(probes), []int{1, 2, 3, 4, 5, 6}) {
		t.Fatalf("got %+v", probes)
	}
	for i, pr := range probes {
		if last := i == len(probes)-1; pr.You != last || pr.Addr.IsValid() == last || (!last && pr.Addr != router(pr.TTL)) {
			t.Errorf("hop %d = %+v", i, pr)
		}
	}
	if took > time.Second {
		t.Errorf("took %v", took)
	}
	// Once the visitor answers, nothing is sent past them.
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.sent) > 10 {
		t.Errorf("sent %d probes to a visitor 6 hops away: %v", len(p.sent), p.sent)
	}
}

// A router that drops the first probe gets a second one.
func TestTraceRetries(t *testing.T) {
	t.Parallel()
	p := newPath("203.0.113.9", 6, map[int]int{3: 1})
	probes, took := run(t, p, Budget)
	// The grace period ends before the retry, so hop 3 is simply missing.
	if !equal(ttls(probes), []int{1, 2, 4, 5, 6}) || !probes[len(probes)-1].You {
		t.Errorf("got %+v", probes)
	}
	if took > time.Second {
		t.Errorf("took %v", took)
	}

	// With the visitor silent the trace runs long enough to ask again.
	p = newPath("203.0.113.9", 0, map[int]int{3: 1})
	probes, took = run(t, p, Budget)
	if !equal(ttls(probes), []int{1, 2, 3, 4}) {
		t.Errorf("got %+v", probes)
	}
	for _, pr := range probes {
		if pr.You {
			t.Errorf("a silent visitor was reported as reached: %+v", pr)
		}
	}
	if took >= Budget {
		t.Errorf("took %v, want it to give up before the %v budget", took, Budget)
	}
}

// Out of time with the visitor silent: the routers found so far come back.
func TestTraceOutOfTime(t *testing.T) {
	t.Parallel()
	probes, took := run(t, newPath("203.0.113.9", 0, nil), 300*time.Millisecond)
	if !equal(ttls(probes), []int{1, 2, 3, 4}) {
		t.Errorf("got %+v", probes)
	}
	if took > time.Second {
		t.Errorf("took %v with a 300 ms budget", took)
	}
}

// A router that answers "unreachable" answers every probe sent past it.
// It is one hop, listed once, and nothing is listed after it.
func TestTraceStopsAtARouterThatRefuses(t *testing.T) {
	t.Parallel()
	p := newPath("203.0.113.9", 0, nil)
	p.wall = 4
	probes, took := run(t, p, Budget)
	if !equal(ttls(probes), []int{1, 2, 3, 4}) {
		t.Fatalf("got %+v, want hops 1 to 4 and no more", probes)
	}
	for _, pr := range probes {
		if pr.You || pr.Addr != router(pr.TTL) {
			t.Errorf("hop %+v", pr)
		}
	}
	if took >= Budget {
		t.Errorf("took %v", took)
	}

	// The same when the probe that should die at that router was lost and
	// only its refusals arrive: it is listed once, at the lowest TTL.
	p = newPath("203.0.113.9", 0, map[int]int{4: 2})
	p.wall = 4
	probes, _ = run(t, p, Budget)
	if !equal(ttls(probes), []int{1, 2, 3, 5}) || probes[3].Addr != router(4) {
		t.Errorf("got %+v, want hops 1 to 3 and the refusing router once", probes)
	}
}

// With no way out (no route, no IPv6 on the machine) the trace fails at
// once. It does not wait out its budget and then answer with an empty
// route as if the path had been silent.
func TestTraceFailsWhenNothingCanBeSent(t *testing.T) {
	t.Parallel()
	p := newPath("203.0.113.9", 0, nil)
	p.fail = errors.New("network is unreachable")
	ctx, cancel := context.WithTimeout(context.Background(), Budget)
	defer cancel()
	start := time.Now()
	probes, err := (&ICMP{open: func(bool) (packetConn, error) { return p, nil }}).Trace(ctx, p.target)
	if err == nil || len(probes) != 0 {
		t.Errorf("got %+v, %v, want an error and no hops", probes, err)
	}
	if d := time.Since(start); d > 500*time.Millisecond {
		t.Errorf("took %v to notice", d)
	}
}

// quote4 is an ICMPv4 error from a router, quoting an echo request.
func quote4(typ byte, dst netip.Addr, id, seq uint16, options int) []byte {
	ip := make([]byte, 20+options)
	ip[0] = 0x40 | byte((20+options)/4)
	ip[9] = 1
	d := dst.As4()
	copy(ip[16:], d[:])
	b := append([]byte{typ, 0, 0, 0, 0, 0, 0, 0}, ip...)
	return append(b, echo(false, id, seq)[:8]...)
}

func quote6(typ byte, dst netip.Addr, id, seq uint16) []byte {
	ip := make([]byte, 40)
	ip[0], ip[6] = 0x60, 58
	d := dst.As16()
	copy(ip[24:], d[:])
	b := append([]byte{typ, 0, 0, 0, 0, 0, 0, 0}, ip...)
	return append(b, echo(true, id, seq)[:8]...)
}

func TestParse(t *testing.T) {
	t4, r4, o4 := netip.MustParseAddr("203.0.113.9"), netip.MustParseAddr("192.0.2.1"), netip.MustParseAddr("198.51.100.7")
	t6, r6 := netip.MustParseAddr("2001:db8::9"), netip.MustParseAddr("2001:db8:ffff::1")
	const id, seq = 0x1234, 1<<8 | 7
	reply4 := echo(false, id, seq)
	reply4[0] = v4EchoReply
	reply6 := echo(true, id, seq)
	reply6[0] = v6EchoReply

	for _, tc := range []struct {
		name   string
		v6     bool
		b      []byte
		from   netip.Addr
		target netip.Addr
		kind   int
		ok     bool
	}{
		{"v4 time exceeded", false, quote4(v4Exceeded, t4, id, seq, 0), r4, t4, kindHop, true},
		{"v4 time exceeded, quoted options", false, quote4(v4Exceeded, t4, id, seq, 8), r4, t4, kindHop, true},
		{"v4 unreachable", false, quote4(v4Unreachable, t4, id, seq, 0), r4, t4, kindWall, true},
		{"v4 echo reply", false, reply4, t4, t4, kindYou, true},
		{"v4 echo reply from someone else", false, reply4, o4, t4, 0, false},
		{"v4 another trace's probe", false, quote4(v4Exceeded, t4, id+1, seq, 0), r4, t4, 0, false},
		{"v4 error about another target", false, quote4(v4Exceeded, o4, id, seq, 0), r4, t4, 0, false},
		{"v4 echo request", false, echo(false, id, seq), t4, t4, 0, false},
		{"v4 short", false, quote4(v4Exceeded, t4, id, seq, 0)[:30], r4, t4, 0, false},
		{"v4 empty", false, nil, r4, t4, 0, false},
		{"v6 time exceeded", true, quote6(v6Exceeded, t6, id, seq), r6, t6, kindHop, true},
		{"v6 unreachable", true, quote6(v6Unreachable, t6, id, seq), r6, t6, kindWall, true},
		{"v6 echo reply", true, reply6, t6, t6, kindYou, true},
		{"v6 echo reply from someone else", true, reply6, r6, t6, 0, false},
		{"v6 error about another target", true, quote6(v6Exceeded, r6, id, seq), r6, t6, 0, false},
		{"v6 short", true, quote6(v6Exceeded, t6, id, seq)[:50], r6, t6, 0, false},
	} {
		gotSeq, kind, ok := parse(tc.v6, tc.b, tc.from, tc.target, id)
		if ok != tc.ok || (ok && (kind != tc.kind || gotSeq != seq)) {
			t.Errorf("%s: seq %#x kind %d ok %v", tc.name, gotSeq, kind, ok)
		}
	}
}

func TestEchoChecksum(t *testing.T) {
	b := echo(false, 0xbeef, 0x0105)
	var sum uint32
	for i := 0; i < len(b); i += 2 {
		sum += uint32(binary.BigEndian.Uint16(b[i:]))
	}
	for sum>>16 != 0 {
		sum = sum&0xffff + sum>>16
	}
	if sum != 0xffff {
		t.Errorf("checksum does not verify: %#x", sum)
	}
}

// The real thing, against this machine. It needs CAP_NET_RAW, so it is
// skipped where the test runner has none.
func TestICMPLoopback(t *testing.T) {
	for _, addr := range []string{"127.0.0.1", "::1"} {
		ctx, cancel := context.WithTimeout(context.Background(), Budget)
		start := time.Now()
		probes, err := new(ICMP).Trace(ctx, netip.MustParseAddr(addr))
		cancel()
		if err != nil {
			t.Logf("%s: no raw ICMP socket here: %v", addr, err)
			continue
		}
		if len(probes) == 0 {
			t.Logf("%s: no echo reply on this machine", addr)
			continue
		}
		if len(probes) != 1 || !probes[0].You || probes[0].TTL != 1 || probes[0].Addr.IsValid() {
			t.Errorf("%s: got %+v, want one hop: you at TTL 1", addr, probes)
		}
		if d := time.Since(start); d > time.Second {
			t.Errorf("%s: a reached trace took %v", addr, d)
		}
	}
}

// With nobody answering, the trace still ends inside its budget.
func TestICMPGivesUp(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	// 192.0.2.0/24 is a documentation range: nothing routes there.
	_, err := new(ICMP).Trace(ctx, netip.MustParseAddr("192.0.2.1"))
	if err != nil {
		t.Skipf("no raw ICMP socket here: %v", err)
	}
	if d := time.Since(start); d > time.Second {
		t.Errorf("took %v with a 300 ms budget", d)
	}
}
