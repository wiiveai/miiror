package dns

import (
	"encoding/binary"
	"io"
	"net"
	"net/netip"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// padded is a query with an EDNS option that makes it exactly size bytes.
func padded(t testing.TB, name string, size int) []byte {
	t.Helper()
	base := len(query(name, dnsmessage.TypeA, true))
	m := dnsmessage.Message{
		Header:    dnsmessage.Header{ID: 0x1234},
		Questions: []dnsmessage.Question{{Name: dnsmessage.MustNewName(name), Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET}},
	}
	var h dnsmessage.ResourceHeader
	h.SetEDNS0(1232, 0, false)
	opt := &dnsmessage.OPTResource{Options: []dnsmessage.Option{{Code: 12, Data: make([]byte, size-base-4)}}}
	m.Additionals = []dnsmessage.Resource{{Header: h, Body: opt}}
	b, err := m.Pack()
	if err != nil || len(b) != size {
		t.Fatalf("padded query: %d bytes, %v", len(b), err)
	}
	return b
}

// A TCP question between 513 and 1024 bytes used to index past a 512-byte
// buffer and take the whole process down.
func TestTCPQuerySizes(t *testing.T) {
	f := start(t, nil)
	for _, size := range []int{512, 513, 700, maxTCPQuery} {
		m, _ := exchange(t, "tcp", f.addr, padded(t, "miiror.com.", size))
		if len(m.Answers) != 1 {
			t.Errorf("%d bytes: %+v", size, m)
		}
	}
	// Anything longer closes the connection and nothing else.
	c, err := net.Dial("tcp", f.addr)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(3 * time.Second))
	c.Write(binary.BigEndian.AppendUint16(nil, maxTCPQuery+1))
	c.Write(make([]byte, maxTCPQuery+1))
	if n, err := c.Read(make([]byte, 16)); err == nil {
		t.Fatalf("an oversized question got %d bytes back", n)
	}
	if m := ask(t, f, "tcp", "miiror.com.", dnsmessage.TypeA); len(m.Answers) != 1 {
		t.Fatal("the server did not survive an oversized question")
	}
}

// One network can't hold every TCP slot.
func TestTCPConnectionsPerNetwork(t *testing.T) {
	f := start(t, nil)
	var held []net.Conn
	defer func() {
		for _, c := range held {
			c.Close()
		}
	}()
	q := query("miiror.com.", dnsmessage.TypeA, false)
	msg := append(binary.BigEndian.AppendUint16(nil, uint16(len(q))), q...)
	answered := func(c net.Conn) bool {
		c.SetDeadline(time.Now().Add(3 * time.Second))
		c.Write(msg)
		_, err := io.ReadFull(c, make([]byte, 2))
		return err == nil
	}
	for i := 0; i < maxTCPPerNet; i++ {
		c, err := net.Dial("tcp", f.addr)
		if err != nil {
			t.Fatal(err)
		}
		held = append(held, c)
		if !answered(c) {
			t.Fatalf("connection %d was refused", i)
		}
	}
	extra, err := net.Dial("tcp", f.addr)
	if err != nil {
		t.Fatal(err)
	}
	held = append(held, extra)
	if answered(extra) {
		t.Fatalf("connection %d from one /24 was served", maxTCPPerNet+1)
	}
	// A slot comes back when a connection ends.
	held[0].Close()
	deadline := time.Now().Add(3 * time.Second)
	for {
		c, err := net.Dial("tcp", f.addr)
		if err != nil {
			t.Fatal(err)
		}
		ok := answered(c)
		c.Close()
		if ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the slot never came back")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// DNS compares names in ASCII. A name that only becomes the zone under
// Unicode case folding is somebody else's name.
func TestNamesFoldInASCIIOnly(t *testing.T) {
	f := start(t, nil)
	src := netip.MustParseAddr("192.0.2.1")
	for _, name := range []string{"m\u0130\u0130ror.com.", "www.m\u0130iror.com.", "x.d.mi\u0130ror.com."} {
		var m dnsmessage.Message
		if err := m.Unpack(f.handle(query(name, dnsmessage.TypeA, false), src, false)); err != nil {
			t.Fatal(err)
		}
		if m.RCode != dnsmessage.RCodeRefused || m.Authoritative || len(m.Answers)+len(m.Authorities) != 0 {
			t.Errorf("%q: %+v", name, m)
		}
	}
	// The negative answer's SOA is owned by the zone, in the asker's spelling.
	var m dnsmessage.Message
	if err := m.Unpack(f.handle(query("Nope.MIIROR.com.", dnsmessage.TypeA, false), src, false)); err != nil {
		t.Fatal(err)
	}
	if m.RCode != dnsmessage.RCodeNameError || len(m.Authorities) != 1 || m.Authorities[0].Header.Name.String() != "MIIROR.com." {
		t.Fatalf("NXDOMAIN: %+v", m)
	}
}

// Compression pointers are how a short packet claims a long name. Over
// UDP nothing but a real answer from the zone may be bigger than what was
// sent, so a pointer trick buys nothing.
func TestNonAnswersAreNeverBiggerThanTheQuestion(t *testing.T) {
	f := start(t, nil)
	src := netip.MustParseAddr("192.0.2.1")
	// 1 label of 30 bytes, then a pointer back to it.
	loop := []byte{0x12, 0x34, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 30}
	for i := 0; i < 30; i++ {
		loop = append(loop, 'a')
	}
	loop = append(loop, 0xC0, 12, 0, 1, 0, 1)
	for name, q := range map[string][]byte{
		"pointer loop": loop,
		"refused":      query("example.org.", dnsmessage.TypeA, false),
		"refused edns": query("example.org.", dnsmessage.TypeA, true),
		"any":          query("miiror.com.", dnsmessage.TypeALL, true),
		"cut off":      query("miiror.com.", dnsmessage.TypeA, false)[:14],
	} {
		if out := f.handle(q, src, true); len(out) > len(q) {
			t.Errorf("%s: %d bytes in, %d bytes out", name, len(q), len(out))
		}
	}
}

func TestEDNSVersion(t *testing.T) {
	f := start(t, nil)
	q := query("miiror.com.", dnsmessage.TypeA, true)
	q[len(q)-5] = 1 // the version byte of the OPT record's TTL
	var p dnsmessage.Parser
	out := f.handle(q, netip.MustParseAddr("192.0.2.1"), true)
	h, err := p.Start(out)
	if err != nil {
		t.Fatal(err)
	}
	p.SkipAllQuestions()
	if _, err := p.AnswerHeader(); err != dnsmessage.ErrSectionDone {
		t.Fatal("an unknown EDNS version was answered")
	}
	p.SkipAllAuthorities()
	oh, err := p.AdditionalHeader()
	if err != nil || oh.Type != dnsmessage.TypeOPT {
		t.Fatalf("no OPT in the reply: %v", err)
	}
	if full := uint32(h.RCode) | oh.TTL>>24<<4; full != 16 {
		t.Fatalf("rcode = %d, want 16 (BADVERS)", full)
	}
}

// A panic in the handler costs one answer, not the process.
func TestHandlerPanicIsContained(t *testing.T) {
	f := start(t, nil)
	f.now = func() time.Time { panic("boom") }
	if out := f.safeHandle(query("miiror.com.", dnsmessage.TypeA, false), netip.MustParseAddr("192.0.2.1"), true); out != nil {
		t.Fatal("got an answer from a handler that panicked")
	}
}

// FuzzHandle feeds the handler arbitrary packets, as UDP and as TCP. It
// must not panic, and what it sends back must hold to the rules that keep
// the server from being used against someone else.
func FuzzHandle(f *testing.F) {
	tok := ""
	seeds := [][]byte{
		nil, {0}, make([]byte, 12),
		query("miiror.com.", dnsmessage.TypeA, false),
		query("miiror.com.", dnsmessage.TypeNS, true),
		query("miiror.com.", dnsmessage.TypeSOA, true),
		query("miiror.com.", typeCAA, true),
		query("miiror.com.", dnsmessage.TypeALL, true),
		query("miiror.com.", typeAXFR, false),
		query("Nope.MIIROR.com.", dnsmessage.TypeAAAA, true),
		query("_acme-challenge.d.miiror.com.", dnsmessage.TypeTXT, true),
		query("example.org.", dnsmessage.TypeA, true),
		query("m\u0130\u0130ror.com.", dnsmessage.TypeA, false),
		query(".", dnsmessage.TypeNS, false),
		{0x12, 0x34, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0xC0, 12, 0, 1, 0, 1},
	}
	for _, s := range seeds {
		f.Add(s, true)
		f.Add(s, false)
	}
	s, err := New(Config{
		Zone: "miiror.com", NS: []string{"ns1.miiror.com", "ns2.miiror.com"},
		A: netip.MustParseAddr("203.0.113.10"), AAAA: netip.MustParseAddr("2001:db8::10"),
		Hosts: []string{"www.miiror.com"}, CAA: []string{"letsencrypt.org"}, Rate: 1e9,
	})
	if err != nil {
		f.Fatal(err)
	}
	s.SetTXT("_acme-challenge.d.miiror.com", "one", "two")
	tok = s.Token()
	f.Add(query(tok+".d.miiror.com.", dnsmessage.TypeA, true), true)
	src := netip.MustParseAddr("192.0.2.1")
	f.Fuzz(func(t *testing.T, pkt []byte, udp bool) {
		in := append([]byte(nil), pkt...)
		out := s.handle(in, src, udp)
		if out == nil {
			return
		}
		var p dnsmessage.Parser
		h, err := p.Start(out)
		if err != nil {
			t.Fatalf("the reply does not parse: %v", err)
		}
		if len(pkt) < 12 || pkt[2]&0x80 != 0 {
			t.Fatal("answered a packet that is no question")
		}
		if !h.Response || h.RecursionAvailable || h.ID != binary.BigEndian.Uint16(pkt) {
			t.Fatalf("bad header: %+v", h)
		}
		p.SkipAllQuestions()
		answers := 0
		for {
			ah, err := p.AnswerHeader()
			if err != nil {
				break
			}
			answers++
			if !h.Authoritative || ah.Type == dnsmessage.TypeALL {
				t.Fatalf("answer %+v under header %+v", ah, h)
			}
			p.SkipAnswer()
		}
		if !udp {
			return
		}
		if len(out) > maxUDPPayload {
			t.Fatalf("%d bytes over UDP", len(out))
		}
		if (!h.Authoritative || h.Truncated) && len(out) > len(pkt) {
			t.Fatalf("%d bytes in, %d bytes of non-answer out", len(pkt), len(out))
		}
		// Even a real answer stays small next to its question: nothing in
		// the zone is worth aiming at anyone.
		if len(out) > len(pkt)+400 {
			t.Fatalf("%d bytes in, %d bytes out", len(pkt), len(out))
		}
	})
}
