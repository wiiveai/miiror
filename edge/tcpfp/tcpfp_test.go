package tcpfp

import (
	"encoding/hex"
	"errors"
	"io"
	"net"
	"net/netip"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"
)

// recorded reads a SYN from testdata. Each file says where it came from.
func recorded(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + name + ".hex")
	if err != nil {
		t.Fatal(err)
	}
	var sb strings.Builder
	for _, line := range strings.Split(string(raw), "\n") {
		if !strings.HasPrefix(line, "#") {
			sb.WriteString(strings.TrimSpace(line))
		}
	}
	b, err := hex.DecodeString(sb.String())
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestReplay(t *testing.T) {
	for _, tc := range []struct {
		file, os, src, options string
		hops, mss, wscale      int
		window                 uint16
	}{
		{"windows", Windows, "203.0.113.24:52114", "mss,nop,ws,nop,nop,sok", 12, 1460, 8, 64240},
		{"macos", Apple, "203.0.113.77:61022", "mss,nop,ws,nop,nop,ts,sok,eol", 9, 1460, 6, 65535},
		{"ios", Apple, "[2001:db8:4c2:91::1f]:49731", "mss,nop,ws,nop,nop,ts,sok,eol", 14, 1220, 6, 65535},
		{"android", Android, "198.51.100.142:40718", "mss,sok,ts,nop,ws", 13, 1400, 9, 65535},
		{"linux", Linux, "203.0.113.9:38214", "mss,sok,ts,nop,ws", 7, 1460, 7, 64240},
		{"linux-loopback", Linux, "127.0.0.1:47508", "mss,sok,ts,nop,ws", 0, 65495, 10, 65495},
	} {
		s, ok := Parse(recorded(t, tc.file))
		if !ok {
			t.Errorf("%s: not parsed as a SYN", tc.file)
			continue
		}
		if s.Src != netip.MustParseAddrPort(tc.src) || s.DstPort != 443 && tc.file != "linux-loopback" {
			t.Errorf("%s: from %v to port %d", tc.file, s.Src, s.DstPort)
		}
		if s.Options != tc.options || int(s.MSS) != tc.mss || s.WScale != tc.wscale || s.Window != tc.window {
			t.Errorf("%s: parsed %+v", tc.file, s)
		}
		if got := Classify(s); got != tc.os {
			t.Errorf("%s: os = %q, want %q", tc.file, got, tc.os)
		}
		if h, ok := s.Hops(); !ok || h != tc.hops {
			t.Errorf("%s: hops = %d, %v, want %d", tc.file, h, ok, tc.hops)
		}
	}
}

func TestClassify(t *testing.T) {
	const xnu, lin, nt = "mss,nop,ws,nop,nop,ts,sok,eol", "mss,sok,ts,nop,ws", "mss,nop,ws,nop,nop,sok"
	for _, tc := range []struct {
		name string
		s    SYN
		want string
	}{
		{"p0f iOS", SYN{TTL: 60, Window: 65535, MSS: 1460, WScale: 2, Options: xnu}, IOS},
		{"p0f Mac OS X 10.x", SYN{TTL: 60, Window: 65535, MSS: 1460, WScale: 3, Options: xnu}, MacOS},
		{"p0f Mac OS X 10.9, sometimes iPhone", SYN{TTL: 60, Window: 65535, MSS: 1460, WScale: 4, Options: xnu}, Apple},
		{"Windows with timestamps", SYN{TTL: 120, Window: 8192, MSS: 1460, WScale: 8, Options: "mss,nop,ws,sok,ts"}, Windows},
		{"Linux 3.x, MSS*20", SYN{TTL: 50, Window: 29200, MSS: 1460, WScale: 7, Options: lin}, Linux},
		{"Linux behind a tunnel", SYN{TTL: 50, Window: 64400, MSS: 1400, WScale: 7, Options: lin}, Linux},
		// A fit on some traits and not others is no fit.
		{"Windows layout, Linux TTL", SYN{TTL: 60, Window: 64240, MSS: 1460, WScale: 8, Options: nt}, ""},
		{"Linux layout, Windows TTL", SYN{TTL: 120, Window: 64240, MSS: 1460, WScale: 7, Options: lin}, ""},
		{"Linux layout, odd window", SYN{TTL: 60, Window: 5000, MSS: 1460, WScale: 7, Options: lin}, ""},
		{"Apple layout, small window", SYN{TTL: 60, Window: 32768, MSS: 1460, WScale: 6, Options: xnu}, ""},
		{"no options", SYN{TTL: 60, Window: 65535, WScale: -1}, ""},
		{"unknown layout", SYN{TTL: 60, Window: 65535, MSS: 1460, WScale: 6, Options: "mss,ws,sok"}, ""},
		{"too far to believe", SYN{TTL: 20, Window: 64240, MSS: 1460, WScale: 7, Options: lin}, ""},
	} {
		if got := Classify(tc.s); got != tc.want {
			t.Errorf("%s: %q, want %q", tc.name, got, tc.want)
		}
	}
}

func TestHops(t *testing.T) {
	for _, tc := range []struct {
		ttl  uint8
		hops int
		ok   bool
	}{
		{64, 0, true}, {52, 12, true}, {128, 0, true}, {113, 15, true}, {255, 0, true}, {243, 12, true},
		{29, 35, true}, {28, 0, false}, {80, 0, false}, {0, 0, false},
	} {
		if h, ok := (SYN{TTL: tc.ttl}).Hops(); h != tc.hops || ok != tc.ok {
			t.Errorf("ttl %d: hops = %d, %v, want %d, %v", tc.ttl, h, ok, tc.hops, tc.ok)
		}
	}
}

func TestParseRejects(t *testing.T) {
	syn := recorded(t, "linux")
	mut := func(f func(b []byte)) []byte {
		b := append([]byte(nil), syn...)
		f(b)
		return b
	}
	for name, pkt := range map[string][]byte{
		"empty":            nil,
		"SYN-ACK":          mut(func(b []byte) { b[33] = 0x12 }),
		"ACK":              mut(func(b []byte) { b[33] = 0x10 }),
		"UDP":              mut(func(b []byte) { b[9] = 17 }),
		"fragment":         mut(func(b []byte) { b[7] = 1 }),
		"cut short":        syn[:30],
		"options cut":      syn[:44],
		"bad option size":  mut(func(b []byte) { b[41] = 0 }),
		"option overruns":  mut(func(b []byte) { b[58] = 9 }),
		"bad IHL":          mut(func(b []byte) { b[0] = 0x41 }),
		"not IP":           mut(func(b []byte) { b[0] = 0x25 }),
		"v6 with ext head": append([]byte{0x60, 0, 0, 0, 0, 20, 0, 64}, make([]byte, 60)...),
	} {
		if s, ok := Parse(pkt); ok {
			t.Errorf("%s: parsed as %+v", name, s)
		}
	}
}

func TestDistance(t *testing.T) {
	for _, tc := range []struct {
		rtt time.Duration
		km  float64
	}{
		{0, 0}, {5 * time.Microsecond, 1}, {time.Millisecond, 67}, {12 * time.Millisecond, 800},
		{38500 * time.Microsecond, 2600}, {150 * time.Millisecond, 10000}, {2 * time.Second, 20000},
	} {
		if got := DistanceKm(tc.rtt); got != tc.km {
			t.Errorf("DistanceKm(%v) = %v, want %v", tc.rtt, got, tc.km)
		}
	}
}

func synFrom(t *testing.T, file, src string) SYN {
	s, ok := Parse(recorded(t, file))
	if !ok {
		t.Fatal(file)
	}
	s.Src = netip.MustParseAddrPort(src)
	return s
}

// A SYN waits 30 seconds for its connection and no longer, and what is
// known about a connection goes when the connection does.
func TestTable(t *testing.T) {
	now := time.Unix(1000, 0)
	tb := newTable()
	tb.now = func() time.Time { return now }
	a, b, c := "203.0.113.1:1000", "203.0.113.1:1001", "203.0.113.2:1000"
	key := netip.MustParseAddrPort

	tb.add(synFrom(t, "windows", a))
	tb.add(synFrom(t, "android", b))
	if tb.lookup(key(a)) != nil {
		t.Error("a SYN alone, with no accepted connection, was reported")
	}
	now = now.Add(29 * time.Second)
	la := tb.open(key(a), 40*time.Millisecond)
	got := tb.lookup(key(a))
	if got == nil || got.OS != Windows || got.Hops == nil || *got.Hops != 12 || got.RTTMs != 40 || got.DistanceKm != 2700 {
		t.Errorf("a = %+v", got)
	}
	now = now.Add(time.Second)
	tb.open(key(b), 0)
	if got := tb.lookup(key(b)); got != nil {
		t.Errorf("b claimed a SYN 30 s old: %+v", got)
	}
	// Still there long after, while the connection is open.
	now = now.Add(time.Hour)
	if got := tb.lookup(key(a)); got == nil || got.OS != Windows {
		t.Errorf("a after an hour = %+v", got)
	}
	tb.close(key(a), la)
	if tb.lookup(key(a)) != nil {
		t.Error("a outlived its connection")
	}

	// Accepted before the capture delivered the SYN: found on lookup.
	tb.open(key(c), time.Millisecond)
	if got := tb.lookup(key(c)); got == nil || got.OS != "" || got.Hops != nil || got.RTTMs != 1 {
		t.Errorf("c before its SYN = %+v", got)
	}
	tb.add(synFrom(t, "linux", c))
	if got := tb.lookup(key(c)); got == nil || got.OS != Linux {
		t.Errorf("c after its SYN = %+v", got)
	}

	// Expired SYNs are swept, and a flood can't grow the table past its cap.
	tb.add(synFrom(t, "linux", "203.0.113.3:1"))
	now = now.Add(31 * time.Second)
	tb.add(synFrom(t, "linux", "203.0.113.3:2"))
	if len(tb.pending) != 1 {
		t.Errorf("%d pending after the sweep, want 1", len(tb.pending))
	}
	s := synFrom(t, "linux", "203.0.113.3:2")
	for i := 0; i < maxPending+10; i++ {
		s.Src = netip.AddrPortFrom(netip.AddrFrom4([4]byte{198, 51, byte(i >> 8), byte(i)}), uint16(i>>16)+1)
		tb.add(s)
	}
	if len(tb.pending) != maxPending {
		t.Errorf("%d pending, want the cap %d", len(tb.pending), maxPending)
	}
}

type fakeCapture struct{ closed bool }

func (f *fakeCapture) Close() error { f.closed = true; return nil }

func swap[T any](t *testing.T, p *T, v T) {
	old := *p
	*p = v
	t.Cleanup(func() { *p = old })
}

// The whole join with a stand-in capture: a SYN for the port arrives, the
// connection is accepted, the readout is there until the connection ends.
func TestSniffer(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	var feed func([]byte)
	var gotPort uint16
	fc := &fakeCapture{}
	swap(t, &openCapture, func(port uint16, fn func([]byte)) (io.Closer, error) {
		gotPort, feed = port, fn
		return fc, nil
	})
	swap(t, &handshakeRTT, func(net.Conn) time.Duration { return 21 * time.Millisecond })

	s, err := Start(ln.Addr())
	if err != nil {
		t.Fatal(err)
	}
	port := uint16(ln.Addr().(*net.TCPAddr).Port)
	if gotPort != port {
		t.Fatalf("captured port %d, want %d", gotPort, port)
	}
	wrapped := s.Listener(ln)

	client, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	local := client.LocalAddr().(*net.TCPAddr)

	// The visitor's SYN, as if from a Windows machine, and one for another
	// port that must be ignored.
	pkt := recorded(t, "windows")
	copy(pkt[12:16], local.IP.To4())
	pkt[20], pkt[21] = byte(local.Port>>8), byte(local.Port)
	other := append([]byte(nil), pkt...)
	pkt[22], pkt[23] = byte(port>>8), byte(port)
	feed(other)
	feed(pkt)

	server, err := wrapped.Accept()
	if err != nil {
		t.Fatal(err)
	}
	got := s.Lookup(server.RemoteAddr().String())
	if got == nil || got.OS != Windows || got.Hops == nil || *got.Hops != 12 || got.RTTMs != 21 || got.DistanceKm != 1400 {
		t.Errorf("readout = %+v", got)
	}
	if len(s.t.pending) != 0 {
		t.Errorf("%d pending, want 0: the SYN for another port was kept", len(s.t.pending))
	}
	if s.Lookup("203.0.113.5:1") != nil || s.Lookup("garbage") != nil {
		t.Error("a readout for a connection that is not open")
	}
	server.Close()
	server.Close()
	if s.Lookup(server.RemoteAddr().String()) != nil {
		t.Error("readout outlived the connection")
	}
	s.Close()
	if !fc.closed {
		t.Error("capture left open")
	}
}

// Without CAP_NET_RAW the capture can't open. Start says so, and the nil
// Sniffer the caller is left with changes nothing and reports nothing.
func TestNoCapability(t *testing.T) {
	swap(t, &openCapture, func(uint16, func([]byte)) (io.Closer, error) {
		return nil, syscall.EPERM
	})
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	s, err := Start(ln.Addr())
	if s != nil || !errors.Is(err, syscall.EPERM) {
		t.Fatalf("Start = %v, %v", s, err)
	}
	if s.Listener(ln) != ln {
		t.Error("a nil Sniffer wrapped the listener")
	}
	if s.Lookup("203.0.113.5:1") != nil {
		t.Error("a nil Sniffer reported something")
	}
	if err := s.Close(); err != nil {
		t.Error(err)
	}
	if _, err := Start(&net.UnixAddr{Name: "x"}); err == nil {
		t.Error("Start took a non-TCP address")
	}
}

// A visitor's address and port can be taken by a new connection before
// the server has closed the old one. The late close of the old one must
// not wipe what is known about the new one.
func TestCloseAfterPortReuse(t *testing.T) {
	tb := newTable()
	key := netip.MustParseAddrPort("203.0.113.1:1000")
	old := tb.open(key, time.Millisecond)
	tb.add(synFrom(t, "windows", key.String()))
	fresh := tb.open(key, 2*time.Millisecond)
	tb.close(key, old)
	if got := tb.lookup(key); got == nil || got.OS != Windows || got.RTTMs != 2 {
		t.Fatalf("the newer connection after the older one closed = %+v", got)
	}
	tb.close(key, fresh)
	if tb.lookup(key) != nil || len(tb.conns) != 0 {
		t.Error("the newer connection outlived its own close")
	}
}

// A SYN whose connection never comes is dropped by the timer, with no
// later SYN needed to trigger the sweep.
func TestQuietSweep(t *testing.T) {
	swap(t, &sweepEvery, 5*time.Millisecond)
	var feed func([]byte)
	swap(t, &openCapture, func(_ uint16, fn func([]byte)) (io.Closer, error) {
		feed = fn
		return &fakeCapture{}, nil
	})
	s, err := Start(&net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 443})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	// The table reads its clock with its lock held, so the test sets and
	// moves the clock under the same lock.
	now := time.Unix(1000, 0)
	s.t.mu.Lock()
	s.t.now = func() time.Time { return now }
	s.t.mu.Unlock()
	pending := func() int { s.t.mu.Lock(); defer s.t.mu.Unlock(); return len(s.t.pending) }

	feed(recorded(t, "windows"))
	time.Sleep(30 * time.Millisecond)
	if pending() != 1 {
		t.Fatalf("%d pending before 30 s, want 1", pending())
	}
	s.t.mu.Lock()
	now = now.Add(synTTL)
	s.t.mu.Unlock()
	for deadline := time.Now().Add(3 * time.Second); pending() != 0; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("a SYN with no connection was still held after 30 s with no other SYN arriving")
		}
	}
	// Close twice: the timer stops once.
	s.Close()
	s.Close()
}

// A SYN that carries data is cut at the capture's 256 bytes. The headers
// are whole, so it still reads.
func TestParseCutSYNWithData(t *testing.T) {
	pkt := append(recorded(t, "windows"), make([]byte, 1400)...)
	s, ok := Parse(pkt[:256])
	if !ok || Classify(s) != Windows {
		t.Errorf("a SYN with data, cut at 256 bytes = %+v, %v", s, ok)
	}
}

// A round-trip time too small to print is never sent as 0, which would
// drop rttMs and leave distanceKm alone.
func TestTinyRTT(t *testing.T) {
	tb := newTable()
	key := netip.MustParseAddrPort("203.0.113.1:1000")
	tb.open(key, 2*time.Microsecond)
	if got := tb.lookup(key); got == nil || got.RTTMs != 0.01 || got.DistanceKm != 1 {
		t.Errorf("readout = %+v, want rttMs 0.01 and distanceKm 1", got)
	}
}

// Parse takes bytes straight off the wire from anyone who can send a
// packet. Whatever they are it must not panic or read out of bounds, and
// what it accepts must stay small and well formed.
func FuzzParse(f *testing.F) {
	for _, name := range []string{"windows", "macos", "ios", "android", "linux", "linux-loopback"} {
		raw, err := os.ReadFile("testdata/" + name + ".hex")
		if err != nil {
			f.Fatal(err)
		}
		var sb strings.Builder
		for _, line := range strings.Split(string(raw), "\n") {
			if !strings.HasPrefix(line, "#") {
				sb.WriteString(strings.TrimSpace(line))
			}
		}
		b, err := hex.DecodeString(sb.String())
		if err != nil {
			f.Fatal(err)
		}
		f.Add(b)
		f.Add(b[:len(b)-3])
	}
	f.Add([]byte{0x4f})
	f.Add([]byte{0x60, 0, 0, 0, 0, 20, 6, 64})
	f.Fuzz(func(t *testing.T, p []byte) {
		if len(p) > snapLenForTest {
			p = p[:snapLenForTest]
		}
		s, ok := Parse(p)
		if !ok {
			return
		}
		if !s.Src.Addr().IsValid() || s.Src.Addr().Is4In6() {
			t.Errorf("source %v", s.Src)
		}
		// 40 bytes of options at most, each named in 3 letters or fewer.
		if len(s.Options) > 40*4 {
			t.Errorf("%d bytes of option names", len(s.Options))
		}
		if s.WScale < -1 || s.WScale > 255 {
			t.Errorf("window scale %d", s.WScale)
		}
		if h, ok := s.Hops(); ok && (h < 0 || h > maxHops) {
			t.Errorf("hops %d", h)
		}
		switch Classify(s) {
		case "", Windows, Linux, Android, MacOS, IOS, Apple:
		default:
			t.Errorf("os %q", Classify(s))
		}
	})
}

// snapLenForTest is the capture's snapLen, repeated here because that
// constant is in a Linux-only file and this test runs everywhere.
const snapLenForTest = 256
