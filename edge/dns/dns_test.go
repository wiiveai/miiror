package dns

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// The fixture table uses documentation ranges, plus loopback because that
// is where the stub resolver's packets come from.
const table = "127.0.0.0\t127.255.255.255\t13335\tUS\tCLOUDFLARENET\n" +
	"192.0.2.0\t192.0.2.255\t15169\tUS\tGOOGLE\n" +
	"198.51.100.0\t198.51.100.127\t19281\tUS\tQUAD9-AS-1\n" +
	"198.51.100.128\t198.51.100.191\t36692\tUS\tOPENDNS\n" +
	"198.51.100.192\t198.51.100.255\t34939\tFR\tNEXTDNS\n" +
	"203.0.113.0\t203.0.113.255\t64500\tZZ\tExample Broadband\n" +
	"203.0.114.0\t203.0.114.255\t0\tNone\tNot routed\n" +
	"2001:db8::\t2001:db8:ffff:ffff:ffff:ffff:ffff:ffff\t64501\tZZ\tExample Fibre\n"

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}

func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type fixture struct {
	*Server
	addr  string
	clock *clock
}

func start(t *testing.T, mod func(*Config)) *fixture {
	t.Helper()
	cfg := Config{
		Zone:  "miiror.com",
		NS:    []string{"ns1.miiror.com", "ns2.miiror.com"},
		A:     netip.MustParseAddr("203.0.113.10"),
		AAAA:  netip.MustParseAddr("2001:db8::10"),
		Hosts: []string{"miiror.com", "www.miiror.com"},
		CAA:   []string{"letsencrypt.org"},
		Rate:  1000,
	}
	if mod != nil {
		mod(&cfg)
	}
	s, err := New(cfg)
	if err != nil {
		t.Fatal(err)
	}
	tbl, err := LoadASNTable(strings.NewReader(table))
	if err != nil {
		t.Fatal(err)
	}
	s.SetLookup(tbl)
	s.Wait = 100 * time.Millisecond
	c := &clock{t: time.Now()}
	s.now = c.now
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	pc, err := net.ListenPacket("udp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { s.Serve(ctx, pc.(*net.UDPConn), ln); close(done) }()
	t.Cleanup(func() { cancel(); <-done })
	return &fixture{s, ln.Addr().String(), c}
}

func query(name string, typ dnsmessage.Type, edns bool) []byte {
	m := dnsmessage.Message{
		Header:    dnsmessage.Header{ID: 0x1234, RecursionDesired: true},
		Questions: []dnsmessage.Question{{Name: dnsmessage.MustNewName(name), Type: typ, Class: dnsmessage.ClassINET}},
	}
	if edns {
		var h dnsmessage.ResourceHeader
		h.SetEDNS0(4096, 0, true)
		m.Additionals = []dnsmessage.Resource{{Header: h, Body: &dnsmessage.OPTResource{}}}
	}
	b, err := m.Pack()
	if err != nil {
		panic(err)
	}
	return b
}

// exchange is the stub resolver: one packet out, one back.
func exchange(t *testing.T, network, addr string, q []byte) (dnsmessage.Message, int) {
	t.Helper()
	c, err := net.Dial(network, addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	buf := make([]byte, 65535)
	var n int
	if network == "tcp" {
		c.Write(append(binary.BigEndian.AppendUint16(nil, uint16(len(q))), q...))
		if _, err := io.ReadFull(c, buf[:2]); err != nil {
			t.Fatalf("tcp read: %v", err)
		}
		n = int(binary.BigEndian.Uint16(buf))
		if _, err := io.ReadFull(c, buf[:n]); err != nil {
			t.Fatal(err)
		}
	} else {
		c.Write(q)
		if n, err = c.Read(buf); err != nil {
			t.Fatalf("udp read: %v", err)
		}
	}
	var m dnsmessage.Message
	if err := m.Unpack(buf[:n]); err != nil {
		t.Fatalf("response does not parse: %v", err)
	}
	return m, n
}

func ask(t *testing.T, f *fixture, network, name string, typ dnsmessage.Type) dnsmessage.Message {
	t.Helper()
	m, _ := exchange(t, network, f.addr, query(name, typ, true))
	if !m.Response || m.ID != 0x1234 || m.RecursionAvailable {
		t.Fatalf("bad header: %+v", m.Header)
	}
	return m
}

func TestZoneRecords(t *testing.T) {
	f := start(t, nil)
	for _, network := range []string{"udp", "tcp"} {
		m := ask(t, f, network, "miiror.com.", dnsmessage.TypeSOA)
		soa, ok := m.Answers[0].Body.(*dnsmessage.SOAResource)
		if !m.Authoritative || len(m.Answers) != 1 || !ok || soa.NS.String() != "ns1.miiror.com." || soa.MBox.String() != "hostmaster.miiror.com." {
			t.Errorf("%s SOA: %+v", network, m)
		}

		m = ask(t, f, network, "miiror.com.", dnsmessage.TypeNS)
		if len(m.Answers) != 2 || m.Answers[1].Body.(*dnsmessage.NSResource).NS.String() != "ns2.miiror.com." {
			t.Errorf("%s NS: %+v", network, m.Answers)
		}

		for _, name := range []string{"miiror.com.", "www.miiror.com.", "ns1.miiror.com.", "ns2.miiror.com.", "anything.d.miiror.com."} {
			m = ask(t, f, network, name, dnsmessage.TypeA)
			if len(m.Answers) != 1 || m.Answers[0].Body.(*dnsmessage.AResource).A != [4]byte{203, 0, 113, 10} {
				t.Errorf("%s A %s: %+v", network, name, m.Answers)
			}
			m = ask(t, f, network, name, dnsmessage.TypeAAAA)
			if len(m.Answers) != 1 || netip.AddrFrom16(m.Answers[0].Body.(*dnsmessage.AAAAResource).AAAA) != netip.MustParseAddr("2001:db8::10") {
				t.Errorf("%s AAAA %s: %+v", network, name, m.Answers)
			}
		}

		m = ask(t, f, network, "miiror.com.", typeCAA)
		caa, ok := m.Answers[0].Body.(*dnsmessage.UnknownResource)
		if len(m.Answers) != 1 || !ok || string(caa.Data) != "\x00\x05issueletsencrypt.org" {
			t.Errorf("%s CAA: %+v", network, m.Answers)
		}

		// A name that exists with no record of that type: no error, the
		// SOA says how long to remember that.
		for _, name := range []string{"miiror.com.", "d.miiror.com.", "x.d.miiror.com."} {
			m = ask(t, f, network, name, dnsmessage.TypeMX)
			if m.RCode != dnsmessage.RCodeSuccess || len(m.Answers) != 0 || len(m.Authorities) != 1 || m.Authorities[0].Header.Name.String() != "miiror.com." {
				t.Errorf("%s NODATA %s: %+v", network, name, m)
			}
		}

		m = ask(t, f, network, "nope.miiror.com.", dnsmessage.TypeA)
		if m.RCode != dnsmessage.RCodeNameError || !m.Authoritative || len(m.Authorities) != 1 {
			t.Errorf("%s NXDOMAIN: %+v", network, m)
		}

		// Not this zone, including a name that only ends the same way.
		for _, name := range []string{"example.org.", "notmiiror.com.", "com.", "."} {
			m = ask(t, f, network, name, dnsmessage.TypeA)
			if m.RCode != dnsmessage.RCodeRefused || m.Authoritative || len(m.Answers)+len(m.Authorities) != 0 {
				t.Errorf("%s %s: %+v", network, name, m)
			}
		}
	}
}

func TestANYAndTransfersRefused(t *testing.T) {
	f := start(t, nil)
	for _, network := range []string{"udp", "tcp"} {
		for _, typ := range []dnsmessage.Type{dnsmessage.TypeALL, typeAXFR, typeIXFR} {
			for _, name := range []string{"miiror.com.", "x.d.miiror.com.", "example.org."} {
				q := query(name, typ, true)
				m, n := exchange(t, network, f.addr, q)
				if m.RCode != dnsmessage.RCodeRefused || len(m.Answers)+len(m.Authorities) != 0 {
					t.Errorf("%s %v %s: %+v", network, typ, name, m)
				}
				if n > len(q) {
					t.Errorf("%s %v %s: %d bytes back for %d sent", network, typ, name, n, len(q))
				}
			}
		}
	}
}

func getResult(t *testing.T, f *fixture, tok string) (int, result) {
	t.Helper()
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, httptest.NewRequest("GET", "/api/dns/"+tok, nil))
	var r result
	if rec.Code == 200 {
		if err := json.Unmarshal(rec.Body.Bytes(), &r); err != nil {
			t.Fatal(err)
		}
		if rec.Header().Get("Cache-Control") != "no-store" {
			t.Error("result is cacheable")
		}
	}
	return rec.Code, r
}

func TestLookupNamesTheResolver(t *testing.T) {
	f := start(t, nil)
	tok := f.Token()
	if len(tok) > 63 || tok != strings.ToLower(tok) {
		t.Fatalf("token %q is not a lowercase DNS label", tok)
	}
	if code, _ := getResult(t, f, tok); code != http.StatusNoContent {
		t.Fatalf("before the lookup: %d, want 204", code)
	}
	// Resolvers mix the case of the name. The answer keeps their spelling.
	name := strings.ToUpper(tok[:20]) + tok[20:] + ".D.miiror.COM."
	m := ask(t, f, "udp", name, dnsmessage.TypeA)
	if len(m.Answers) != 1 || m.Answers[0].Header.Name.String() != name || m.Answers[0].Header.TTL != probeTTL {
		t.Fatalf("answer: %+v", m.Answers)
	}
	code, r := getResult(t, f, tok)
	if code != 200 || r.Provider != "Cloudflare" || r.ResolverMasked != "127.0.0.x" {
		t.Fatalf("result = %d %+v", code, r)
	}

	// The label is good for one read. The entry that stays behind holds
	// no address.
	if code, _ := getResult(t, f, tok); code != http.StatusNotFound {
		t.Fatalf("second read: %d, want 404", code)
	}
	if _, ok := f.Resolver(tok); ok {
		t.Fatal("the address was kept after it was read")
	}
	f.mu.Lock()
	kept := f.seen[tok].addr
	f.mu.Unlock()
	if kept.IsValid() {
		t.Fatalf("the table still holds %v", kept)
	}
	// And for one sighting: a later lookup of the same name, which is
	// what a resolver's retry or the AAAA question is, records nothing.
	ask(t, f, "tcp", name, dnsmessage.TypeAAAA)
	if code, _ := getResult(t, f, tok); code != http.StatusNotFound {
		t.Fatalf("read after a second lookup: %d, want 404", code)
	}
}

// An unread sighting is gone after 60 seconds, and so is its label.
func TestSightingExpires(t *testing.T) {
	f := start(t, nil)
	tok := f.Token()
	ask(t, f, "udp", tok+".d.miiror.com.", dnsmessage.TypeA)
	if _, ok := f.Resolver(tok); !ok {
		t.Fatal("not recorded")
	}
	f.clock.add(SightingTTL + time.Second)
	if _, ok := f.Resolver(tok); ok {
		t.Fatal("still readable after 60 s")
	}
	if code, _ := getResult(t, f, tok); code != http.StatusNotFound {
		t.Fatalf("after 60 s: %d, want 404", code)
	}
	// The label can't be recorded a second time either.
	ask(t, f, "udp", tok+".d.miiror.com.", dnsmessage.TypeA)
	f.mu.Lock()
	f.sweepLocked(f.clock.now())
	n := len(f.seen)
	f.mu.Unlock()
	if n != 0 {
		t.Fatalf("%d sightings kept past 60 s", n)
	}
}

// The table is bounded, and a full table costs a packet nothing.
func TestSightingTableIsBounded(t *testing.T) {
	f := start(t, nil)
	f.mu.Lock()
	for i := 0; i < maxSightings; i++ {
		f.seen[strconv.Itoa(i)] = sighting{netip.MustParseAddr("192.0.2.1"), f.clock.now()}
	}
	f.mu.Unlock()
	tok := f.Token()
	f.see(tok, netip.MustParseAddr("192.0.2.2"))
	f.mu.Lock()
	n := len(f.seen)
	f.mu.Unlock()
	if n != maxSightings {
		t.Fatalf("table holds %d, want %d", n, maxSightings)
	}
	if _, ok := f.Resolver(tok); ok {
		t.Fatal("recorded into a full table")
	}
}

func TestLookupOverTCPAndOtherTypes(t *testing.T) {
	f := start(t, nil)
	for _, typ := range []dnsmessage.Type{dnsmessage.TypeAAAA, 65 /* HTTPS, what browsers ask first */} {
		tok := f.Token()
		ask(t, f, "tcp", tok+".d.miiror.com.", typ)
		if code, r := getResult(t, f, tok); code != 200 || r.ResolverMasked != "127.0.0.x" {
			t.Errorf("type %v: %d %+v", typ, code, r)
		}
	}
}

// Only labels this process handed out are remembered, so the table can't
// be filled by asking for made-up names.
func TestOnlyIssuedLabelsAreRecorded(t *testing.T) {
	f := start(t, nil)
	tok := f.Token()
	forged := "00" + tok[2:]
	if tok[:2] == "00" {
		forged = "11" + tok[2:]
	}
	other, err := New(f.cfg)
	if err != nil {
		t.Fatal(err)
	}
	for _, label := range []string{forged, "hello", strings.Repeat("a", 40), other.Token(), "x." + tok} {
		m := ask(t, f, "udp", label+".d.miiror.com.", dnsmessage.TypeA)
		if len(m.Answers) != 1 {
			t.Errorf("%s: the wildcard did not answer", label)
		}
		rec := httptest.NewRecorder()
		f.ServeHTTP(rec, httptest.NewRequest("GET", "/api/dns/"+label, nil))
		if rec.Code != http.StatusNotFound {
			t.Errorf("GET /api/dns/%s = %d, want 404", label, rec.Code)
		}
	}
	// A label is only good for a minute after the readout.
	f.clock.add(tokenTTL + time.Second)
	ask(t, f, "udp", tok+".d.miiror.com.", dnsmessage.TypeA)
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.seen) != 0 {
		t.Fatalf("recorded %d lookups nobody was issued", len(f.seen))
	}
}

func TestResultMethods(t *testing.T) {
	f := start(t, nil)
	// HEAD would use the label up and show nothing for it.
	for _, method := range []string{"POST", "HEAD"} {
		tok := f.Token()
		f.see(tok, netip.MustParseAddr("192.0.2.1"))
		rec := httptest.NewRecorder()
		f.ServeHTTP(rec, httptest.NewRequest(method, "/api/dns/"+tok, nil))
		if rec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s = %d", method, rec.Code)
		}
		if _, ok := f.Resolver(tok); !ok {
			t.Fatalf("%s used the label up", method)
		}
	}
}

func TestProvider(t *testing.T) {
	tbl, err := LoadASNTable(strings.NewReader(table))
	if err != nil {
		t.Fatal(err)
	}
	for addr, want := range map[string]string{
		"127.0.0.1":           "Cloudflare",
		"192.0.2.53":          "Google",
		"198.51.100.9":        "Quad9",
		"198.51.100.130":      "OpenDNS",
		"198.51.100.200":      "NextDNS",
		"203.0.113.53":        "Example Broadband", // not a public resolver: the ISP's own name
		"2001:db8:1::53":      "Example Fibre",
		"::ffff:203.0.113.53": "Example Broadband",
		"203.0.114.1":         "", // nobody announces it
		"198.18.0.1":          "", // not in the table
		"2001:db9::1":         "",
	} {
		if got := Provider(tbl, netip.MustParseAddr(addr)); got != want {
			t.Errorf("Provider(%s) = %q, want %q", addr, got, want)
		}
	}
	if Provider(nil, netip.MustParseAddr("192.0.2.53")) != "" {
		t.Error("a provider was named with no table")
	}
	if _, err := LoadASNTable(strings.NewReader("junk\n")); err == nil {
		t.Error("an empty table loaded")
	}
}

// With no table the page still gets the masked resolver, and no provider.
func TestNoTableNoProvider(t *testing.T) {
	f := start(t, nil)
	f.SetLookup(nil)
	tok := f.Token()
	ask(t, f, "udp", tok+".d.miiror.com.", dnsmessage.TypeA)
	rec := httptest.NewRecorder()
	f.ServeHTTP(rec, httptest.NewRequest("GET", "/api/dns/"+tok, nil))
	if got := strings.TrimSpace(rec.Body.String()); got != `{"resolverMasked":"127.0.0.x"}` {
		t.Fatalf("body = %s", got)
	}
}

func TestMask(t *testing.T) {
	for in, want := range map[string]string{
		"203.0.113.77":                       "203.0.113.x",
		"::ffff:203.0.113.77":                "203.0.113.x",
		"2001:db8:1234:5678:9abc:def0:1:2":   "2001:db8:1234:x:x:x:x:x",
		"2001:db8::1":                        "2001:db8:0:x:x:x:x:x",
		"2001:db8:1234:5678:9abc:def0:1:2%e": "2001:db8:1234:x:x:x:x:x",
	} {
		if got := Mask(netip.MustParseAddr(in)); got != want {
			t.Errorf("Mask(%s) = %q, want %q", in, got, want)
		}
	}
}

// Over its limit, a source gets back nothing bigger than it sent, and a
// real resolver can still get through over TCP.
func TestResponseRateLimit(t *testing.T) {
	f := start(t, func(c *Config) { c.Rate, c.Burst = 0.001, 5 })
	q := query("miiror.com.", dnsmessage.TypeNS, true)
	me := netip.MustParseAddr("127.0.0.1")
	full, slipped, dropped := 0, 0, 0
	for i := 0; i < 31; i++ {
		out := f.handle(q, me, true)
		if out == nil {
			dropped++
			continue
		}
		var m dnsmessage.Message
		if err := m.Unpack(out); err != nil {
			t.Fatal(err)
		}
		switch {
		case !m.Truncated && len(m.Answers) == 2:
			full++
		case m.Truncated && len(m.Answers)+len(m.Authorities) == 0 && len(out) <= len(q):
			slipped++
		default:
			t.Fatalf("query %d: %d bytes, %+v", i, len(out), m)
		}
	}
	// Over the limit, every second packet gets the truncated bit and the
	// others get nothing.
	if full != 5 || slipped != 13 || dropped != 13 {
		t.Fatalf("full = %d, slipped = %d, dropped = %d, want 5, 13 and 13", full, slipped, dropped)
	}
	// On the wire: the next packet over the limit is one that is answered.
	if m, n := exchange(t, "udp", f.addr, q); !m.Truncated || len(m.Answers) != 0 || n > len(q) {
		t.Fatalf("udp while limited: %d bytes, %+v", n, m)
	}
	if m := ask(t, f, "tcp", "miiror.com.", dnsmessage.TypeNS); len(m.Answers) != 2 {
		t.Fatalf("tcp while limited: %+v", m)
	}
	// The limit is per network: a neighbour in the /24 is limited too,
	// another network is not.
	limited := func(addr string) bool {
		a, b := f.handle(q, netip.MustParseAddr(addr), true), f.handle(q, netip.MustParseAddr(addr), true)
		return (a == nil || a[2]&0x02 != 0) && (b == nil || b[2]&0x02 != 0)
	}
	if !limited("127.0.0.200") {
		t.Error("a neighbour in the same /24 was not limited")
	}
	if limited("192.0.2.1") {
		t.Error("another network was limited")
	}
	// And it refills.
	f.clock.add(2000 * time.Second)
	if m, _ := exchange(t, "udp", f.addr, q); m.Truncated {
		t.Error("still limited after the bucket refilled")
	}
}

// A flood of forged sources fills the limiter's table. That must not
// reset anyone's limit, and a source the table has no room for is treated
// as over the limit, not as unlimited.
func TestLimiterFullTableFailsClosed(t *testing.T) {
	l := newLimiter(1, 2)
	now := time.Now()
	victim := netip.MustParseAddr("203.0.113.9")
	for l.allow(victim, now) == verdictAnswer {
	}
	for i := 0; len(l.buckets) < maxBuckets; i++ {
		a := netip.AddrFrom4([4]byte{10, byte(i >> 16), byte(i >> 8), byte(i)})
		l.allow(netip.PrefixFrom(a, 24).Masked().Addr(), now)
		l.allow(a, now)
		i += 255
	}
	if got := l.allow(victim, now); got == verdictAnswer {
		t.Fatal("the flood reset the victim's limit")
	}
	answered := 0
	for i := 0; i < 100; i++ {
		if l.allow(netip.AddrFrom4([4]byte{198, 51, byte(i), 1}), now) == verdictAnswer {
			answered++
		}
	}
	if answered != 0 {
		t.Fatalf("%d untracked sources got full answers from a full table", answered)
	}
	if len(l.buckets) > maxBuckets {
		t.Fatalf("table grew to %d", len(l.buckets))
	}
	// Buckets refill in seconds, so the table makes room by itself.
	later := now.Add(5 * time.Second)
	if l.allow(netip.MustParseAddr("198.51.100.1"), later) != verdictAnswer {
		t.Fatal("no room after the flood ended")
	}
}

func TestLimiterForgetsQuietSources(t *testing.T) {
	l := newLimiter(10, 10)
	now := time.Now()
	for i := 0; i < 10; i++ {
		l.allow(netip.MustParseAddr("192.0.2.1"), now)
	}
	l.allow(netip.MustParseAddr("2001:db8:0:1::1"), now)
	if l.allow(netip.MustParseAddr("192.0.2.99"), now) == verdictAnswer {
		t.Fatal("not limited")
	}
	l.sweep(now.Add(time.Minute))
	if len(l.buckets) != 0 {
		t.Fatalf("%d buckets kept", len(l.buckets))
	}
}

func TestBadPackets(t *testing.T) {
	f := start(t, nil)
	src := netip.MustParseAddr("192.0.2.1")
	q := query("miiror.com.", dnsmessage.TypeA, false)

	resp := append([]byte(nil), q...)
	resp[2] |= 0x80 // QR: this is an answer
	for name, pkt := range map[string][]byte{"response": resp, "short": q[:5], "empty": nil} {
		if out := f.handle(pkt, src, true); out != nil {
			t.Errorf("%s packet was answered", name)
		}
	}

	rcode := func(pkt []byte) dnsmessage.RCode {
		var m dnsmessage.Message
		if err := m.Unpack(f.handle(pkt, src, true)); err != nil {
			t.Fatal(err)
		}
		return m.RCode
	}
	update := append([]byte(nil), q...)
	update[2] |= 5 << 3 // opcode UPDATE
	if got := rcode(update); got != dnsmessage.RCodeNotImplemented {
		t.Errorf("UPDATE: %v", got)
	}
	if got := rcode(q[:12]); got != dnsmessage.RCodeFormatError { // says 1 question, has none
		t.Errorf("cut off: %v", got)
	}
	none := append([]byte(nil), q[:12]...)
	none[5] = 0
	if got := rcode(none); got != dnsmessage.RCodeFormatError {
		t.Errorf("no question: %v", got)
	}
	chaos := query("miiror.com.", dnsmessage.TypeTXT, false)
	chaos[len(chaos)-1] = 3 // class CH
	if got := rcode(chaos); got != dnsmessage.RCodeRefused {
		t.Errorf("class CH: %v", got)
	}
}

func TestChallengeTXTAndTruncation(t *testing.T) {
	f := start(t, nil)
	const name = "_acme-challenge.d.miiror.com."
	if m := ask(t, f, "udp", name, dnsmessage.TypeTXT); m.RCode != dnsmessage.RCodeSuccess || len(m.Answers) != 0 {
		t.Fatalf("before: %+v", m)
	}
	if m := ask(t, f, "udp", "_acme-challenge.miiror.com.", dnsmessage.TypeTXT); m.RCode != dnsmessage.RCodeNameError {
		t.Fatalf("apex challenge before: %+v", m)
	}
	for _, bad := range []string{"miiror.com", "www.miiror.com", "_acme-challenge.example.org", "_acme-challenge.notmiiror.com"} {
		if f.SetTXT(bad, "v") == nil {
			t.Errorf("SetTXT(%s) accepted", bad)
		}
	}
	if err := f.SetTXT("_acme-challenge.D.miiror.com", "one", "two"); err != nil {
		t.Fatal(err)
	}
	m := ask(t, f, "udp", name, dnsmessage.TypeTXT)
	if len(m.Answers) != 2 || m.Answers[0].Body.(*dnsmessage.TXTResource).TXT[0] != "one" || m.Answers[0].Header.TTL != challengeTTL {
		t.Fatalf("TXT: %+v", m.Answers)
	}

	// An answer that doesn't fit is cut, not sent big. Without EDNS the
	// limit is 512 bytes, and TCP carries the whole thing.
	var many []string
	for i := 0; i < 12; i++ {
		many = append(many, strings.Repeat("x", 60))
	}
	f.SetTXT(name, many...)
	m, n := exchange(t, "udp", f.addr, query(name, dnsmessage.TypeTXT, false))
	if !m.Truncated || len(m.Answers) != 0 || n > 512 {
		t.Fatalf("no EDNS: %d bytes, %+v", n, m.Header)
	}
	m, n = exchange(t, "udp", f.addr, query(name, dnsmessage.TypeTXT, true))
	if m.Truncated || len(m.Answers) != 12 || n > maxUDPPayload {
		t.Fatalf("EDNS: %d bytes, %+v", n, m.Header)
	}
	if m = ask(t, f, "tcp", name, dnsmessage.TypeTXT); len(m.Answers) != 12 {
		t.Fatalf("tcp: %d answers", len(m.Answers))
	}

	f.SetTXT(name)
	if m := ask(t, f, "udp", name, dnsmessage.TypeTXT); len(m.Answers) != 0 {
		t.Fatalf("after: %+v", m.Answers)
	}
}

func TestProbeHost(t *testing.T) {
	f := start(t, nil)
	h := f.Probe(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(418) }))
	for host, want := range map[string]int{
		"abc.d.miiror.com":      204,
		"ABC.D.MIIROR.COM:443":  204,
		"miiror.com":            418,
		"d.miiror.com":          418,
		"abc.d.miiror.com.evil": 418,
		"[2001:db8::1]:443":     418,
	} {
		rec := httptest.NewRecorder()
		r := httptest.NewRequest("GET", "/x", nil)
		r.Host = host
		h.ServeHTTP(rec, r)
		if rec.Code != want {
			t.Errorf("%s: %d, want %d", host, rec.Code, want)
		}
	}
}

func TestNewRejectsBadConfig(t *testing.T) {
	good := Config{Zone: "miiror.com", NS: []string{"ns1.miiror.com"}, A: netip.MustParseAddr("203.0.113.10")}
	if _, err := New(good); err != nil {
		t.Fatal(err)
	}
	for name, mod := range map[string]func(*Config){
		"no zone":    func(c *Config) { c.Zone = "" },
		"no ns":      func(c *Config) { c.NS = nil },
		"no address": func(c *Config) { c.A = netip.Addr{} },
		"v6 as A":    func(c *Config) { c.A = netip.MustParseAddr("2001:db8::1") },
		"v4 as AAAA": func(c *Config) { c.AAAA = netip.MustParseAddr("203.0.113.10") },
	} {
		c := good
		mod(&c)
		if _, err := New(c); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
