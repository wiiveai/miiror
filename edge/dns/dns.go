// Package dns is the edge's own authoritative DNS server for miiror.com.
//
// It exists for one line on the page: "[Provider] sees every site you
// visit". The readout hands the browser a one-time name under d.miiror.com.
// The browser asks its resolver for that name, the resolver asks this
// server, and the address the question came from is the visitor's DNS
// provider. The server remembers which resolver asked for which one-time
// label for 60 seconds, in memory, and writes it nowhere.
//
// The same server answers the zone's ordinary records (SOA, NS, A, AAAA,
// CAA) and the _acme-challenge TXT records the TLS listener needs for the
// *.d.miiror.com certificate.
package dns

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

const (
	// SightingTTL is how long the server remembers which resolver asked
	// for a one-time label.
	SightingTTL = 60 * time.Second
	// tokenTTL is how long after the readout a label is still accepted.
	tokenTTL = 5 * time.Minute
	// maxSightings bounds the memory a flood of readouts can take.
	maxSightings = 100_000

	recordTTL    = 300 // seconds, for the zone's fixed records
	probeTTL     = 60  // one-time names: nobody asks twice
	negativeTTL  = 60
	challengeTTL = 1

	maxUDPPayload = 1232 // the size that fits one packet on any path
	maxTCPConns   = 128
	tcpIdle       = 5 * time.Second
	tcpQueries    = 16 // per connection

	typeCAA   dnsmessage.Type = 257
	typeIXFR  dnsmessage.Type = 251
	typeAXFR  dnsmessage.Type = 252
	typeMAILB dnsmessage.Type = 253
	typeMAILA dnsmessage.Type = 254
)

// Config describes the zone.
type Config struct {
	Zone  string     // "miiror.com"
	NS    []string   // name servers, the first is the SOA's primary
	A     netip.Addr // the VM's IPv4 address, or the zero Addr
	AAAA  netip.Addr // the VM's IPv6 address, or the zero Addr
	Hosts []string   // other names in the zone that point at the VM, such as www.miiror.com
	CAA   []string   // CAs allowed to issue, such as letsencrypt.org

	// Rate and Burst limit UDP responses per second to one /24 (IPv4) or
	// /56 (IPv6). Zero means 20 and 40.
	Rate, Burst float64
}

type sighting struct {
	addr netip.Addr
	at   time.Time
}

// Server answers the zone and records lookups of one-time labels.
type Server struct {
	zone   string // lowercase, with the trailing dot
	probe  string // ".d." + zone
	cfg    Config
	ns     []dnsmessage.Name
	hosts  map[string]bool // lowercase FQDNs that have the VM's address
	rname  dnsmessage.Name
	serial uint32
	key    [32]byte
	rrl    *limiter
	lookup atomic.Pointer[asnHolder]

	// Wait is how long GET /api/dns/<token> holds on for the lookup.
	Wait time.Duration

	now func() time.Time

	mu   sync.Mutex
	seen map[string]sighting
	txt  map[string][]string
}

func fqdn(s string) string {
	return strings.ToLower(strings.TrimSuffix(strings.TrimSpace(s), ".")) + "."
}

// New checks the configuration and returns a server that is not yet
// listening.
func New(cfg Config) (*Server, error) {
	if strings.Trim(cfg.Zone, ". ") == "" {
		return nil, errors.New("dns: no zone")
	}
	if len(cfg.NS) == 0 {
		return nil, errors.New("dns: no name servers")
	}
	if !cfg.A.IsValid() && !cfg.AAAA.IsValid() {
		return nil, errors.New("dns: no address to answer with")
	}
	if cfg.A.IsValid() && !cfg.A.Is4() || cfg.AAAA.IsValid() && !(cfg.AAAA.Is6() && !cfg.AAAA.Is4In6()) {
		return nil, errors.New("dns: A must be an IPv4 address and AAAA an IPv6 address")
	}
	if cfg.Rate <= 0 {
		cfg.Rate = 20
	}
	if cfg.Burst <= 0 {
		cfg.Burst = 2 * cfg.Rate
	}
	s := &Server{
		zone:   fqdn(cfg.Zone),
		cfg:    cfg,
		hosts:  map[string]bool{},
		serial: uint32(time.Now().Unix()),
		rrl:    newLimiter(cfg.Rate, cfg.Burst),
		Wait:   3 * time.Second,
		now:    time.Now,
		seen:   map[string]sighting{},
		txt:    map[string][]string{},
	}
	s.probe = ".d." + s.zone
	var err error
	if s.rname, err = dnsmessage.NewName("hostmaster." + s.zone); err != nil {
		return nil, fmt.Errorf("dns: zone %q: %v", cfg.Zone, err)
	}
	for _, n := range cfg.NS {
		name, err := dnsmessage.NewName(fqdn(n))
		if err != nil {
			return nil, fmt.Errorf("dns: name server %q: %v", n, err)
		}
		s.ns = append(s.ns, name)
		s.hosts[fqdn(n)] = true
	}
	for _, h := range cfg.Hosts {
		s.hosts[fqdn(h)] = true
	}
	if _, err := rand.Read(s.key[:]); err != nil {
		return nil, err
	}
	return s, nil
}

// ProbeSuffix is the suffix every one-time name has: ".d.miiror.com".
func (s *Server) ProbeSuffix() string { return strings.TrimSuffix(s.probe, ".") }

// Token returns a new one-time label for the readout. It is random and
// signed with a key that lives only in this process, so the server records
// lookups for labels it handed out and for no others.
func (s *Server) Token() string {
	var b [20]byte
	binary.BigEndian.PutUint32(b[:4], uint32(s.now().Unix()))
	rand.Read(b[4:12])
	copy(b[12:], s.mac(b[:12]))
	return hex.EncodeToString(b[:])
}

func (s *Server) mac(b []byte) []byte {
	m := hmac.New(sha256.New, s.key[:])
	m.Write(b)
	return m.Sum(nil)[:8]
}

// valid reports whether tok is a label this process issued in the last
// few minutes.
func (s *Server) valid(tok string) bool {
	if len(tok) != 40 {
		return false
	}
	var b [20]byte
	if _, err := hex.Decode(b[:], []byte(tok)); err != nil {
		return false
	}
	if !hmac.Equal(b[12:], s.mac(b[:12])) {
		return false
	}
	age := s.now().Sub(time.Unix(int64(binary.BigEndian.Uint32(b[:4])), 0))
	return age > -time.Minute && age < tokenTTL
}

// see records the first resolver that asked for a label.
func (s *Server) see(tok string, addr netip.Addr) {
	if !s.valid(tok) {
		return
	}
	now := s.now()
	s.mu.Lock()
	defer s.mu.Unlock()
	if old, ok := s.seen[tok]; ok && now.Sub(old.at) < SightingTTL {
		return
	}
	if len(s.seen) >= maxSightings {
		s.sweepLocked(now)
		if len(s.seen) >= maxSightings {
			return
		}
	}
	s.seen[tok] = sighting{addr.Unmap().WithZone(""), now}
}

// Resolver returns the address that asked for tok, if one did in the last
// 60 seconds.
func (s *Server) Resolver(tok string) (netip.Addr, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	got, ok := s.seen[tok]
	if !ok || s.now().Sub(got.at) >= SightingTTL {
		delete(s.seen, tok)
		return netip.Addr{}, false
	}
	return got.addr, true
}

func (s *Server) sweepLocked(now time.Time) {
	for k, v := range s.seen {
		if now.Sub(v.at) >= SightingTTL {
			delete(s.seen, k)
		}
	}
}

// SetTXT publishes TXT values at name, which must be an _acme-challenge
// name in the zone. No values removes the record.
func (s *Server) SetTXT(name string, values ...string) error {
	name = fqdn(name)
	if !strings.HasPrefix(name, "_acme-challenge.") || !strings.HasSuffix("."+name, "."+s.zone) {
		return fmt.Errorf("dns: %s is not an _acme-challenge name in %s", name, s.zone)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(values) == 0 {
		delete(s.txt, name)
	} else {
		s.txt[name] = values
	}
	return nil
}

func (s *Server) challenge(name string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.txt[name]
}

// answer finds the records for one question. name is lowercase. ok is
// false when the question is not for this zone or is one the server
// refuses outright.
func (s *Server) answer(q dnsmessage.Question, name string, src netip.Addr) (rcode dnsmessage.RCode, out []dnsmessage.Resource, ok bool) {
	switch q.Type {
	case dnsmessage.TypeALL, typeAXFR, typeIXFR, typeMAILA, typeMAILB:
		// ANY is the amplifier's favourite question. Nothing real needs it.
		return dnsmessage.RCodeRefused, nil, false
	}
	if q.Class != dnsmessage.ClassINET || !strings.HasSuffix("."+name, "."+s.zone) {
		return dnsmessage.RCodeRefused, nil, false
	}
	add := func(ttl uint32, body dnsmessage.ResourceBody) {
		out = append(out, dnsmessage.Resource{
			Header: dnsmessage.ResourceHeader{Name: q.Name, Class: dnsmessage.ClassINET, TTL: ttl},
			Body:   body,
		})
	}
	address := func(ttl uint32) {
		if q.Type == dnsmessage.TypeA && s.cfg.A.IsValid() {
			add(ttl, &dnsmessage.AResource{A: s.cfg.A.As4()})
		}
		if q.Type == dnsmessage.TypeAAAA && s.cfg.AAAA.IsValid() {
			add(ttl, &dnsmessage.AAAAResource{AAAA: s.cfg.AAAA.As16()})
		}
	}
	txt := s.challenge(name)
	if q.Type == dnsmessage.TypeTXT && txt != nil {
		for _, v := range txt {
			add(challengeTTL, &dnsmessage.TXTResource{TXT: []string{v}})
		}
		return dnsmessage.RCodeSuccess, out, true
	}
	switch {
	case name == s.zone:
		switch q.Type {
		case dnsmessage.TypeSOA:
			add(recordTTL, s.soa())
		case dnsmessage.TypeNS:
			for _, n := range s.ns {
				add(recordTTL, &dnsmessage.NSResource{NS: n})
			}
		case typeCAA:
			for _, ca := range s.cfg.CAA {
				// flags 0, tag "issue", then the CA's domain
				add(recordTTL, &dnsmessage.UnknownResource{Type: typeCAA, Data: append([]byte{0, 5, 'i', 's', 's', 'u', 'e'}, ca...)})
			}
		default:
			address(recordTTL)
		}
	case s.hosts[name]:
		address(recordTTL)
	case strings.HasSuffix(name, s.probe):
		// *.d.<zone>: a one-time name. Note who asked, then answer.
		if label := strings.TrimSuffix(name, s.probe); !strings.Contains(label, ".") {
			s.see(label, src)
		}
		address(probeTTL)
	case name == s.probe[1:], txt != nil:
		// d.<zone> itself and a published challenge name exist, with
		// nothing of this type.
	default:
		return dnsmessage.RCodeNameError, nil, true
	}
	return dnsmessage.RCodeSuccess, out, true
}

func (s *Server) soa() *dnsmessage.SOAResource {
	return &dnsmessage.SOAResource{
		NS: s.ns[0], MBox: s.rname, Serial: s.serial,
		Refresh: 3600, Retry: 600, Expire: 604800, MinTTL: negativeTTL,
	}
}

// handle turns one query into one response. It returns nil when the
// packet deserves no answer at all.
func (s *Server) handle(req []byte, src netip.Addr, udp bool) []byte {
	var p dnsmessage.Parser
	h, err := p.Start(req)
	if err != nil || h.Response {
		return nil // never answer an answer: that is how two servers get made to talk forever
	}
	resp := dnsmessage.Message{Header: dnsmessage.Header{
		ID: h.ID, Response: true, OpCode: h.OpCode, RecursionDesired: h.RecursionDesired,
	}}
	limit, edns := 512, false
	func() {
		if h.OpCode != 0 {
			resp.RCode = dnsmessage.RCodeNotImplemented
			return
		}
		qs, err := p.AllQuestions()
		if err != nil || len(qs) != 1 {
			resp.RCode = dnsmessage.RCodeFormatError
			return
		}
		q := qs[0]
		resp.Questions = qs
		if p.SkipAllAnswers() != nil || p.SkipAllAuthorities() != nil {
			resp.RCode = dnsmessage.RCodeFormatError
			return
		}
		for {
			ah, err := p.AdditionalHeader()
			if err == dnsmessage.ErrSectionDone {
				break
			}
			if err != nil || p.SkipAdditional() != nil {
				resp.RCode = dnsmessage.RCodeFormatError
				return
			}
			if ah.Type == dnsmessage.TypeOPT {
				edns = true
				limit = min(max(int(ah.Class), 512), maxUDPPayload)
			}
		}
		// Resolvers mix the case of a name to make answers harder to
		// forge. Match in lowercase, answer with the name as it was asked.
		rcode, answers, ours := s.answer(q, strings.ToLower(q.Name.String()), src)
		resp.RCode = rcode
		resp.Authoritative = ours
		resp.Answers = answers
		if ours && len(answers) == 0 {
			zone := q.Name
			// The zone is the tail of the question, so slice it out of
			// there and keep the asker's spelling.
			zone.Length = uint8(len(s.zone))
			copy(zone.Data[:], q.Name.Data[int(q.Name.Length)-len(s.zone):q.Name.Length])
			resp.Authorities = []dnsmessage.Resource{{
				Header: dnsmessage.ResourceHeader{Name: zone, Class: dnsmessage.ClassINET, TTL: negativeTTL},
				Body:   s.soa(),
			}}
		}
	}()
	if edns {
		var oh dnsmessage.ResourceHeader
		oh.SetEDNS0(maxUDPPayload, 0, false)
		resp.Additionals = []dnsmessage.Resource{{Header: oh, Body: &dnsmessage.OPTResource{}}}
	}
	if !udp {
		limit = 65535
	}
	// Response rate limiting. A source over its limit gets the question
	// back with the truncated bit and no records: nothing to amplify, and
	// a real resolver retries over TCP, which a forged source can't do.
	slip := udp && !s.rrl.allow(src, s.now())
	var out []byte
	if !slip {
		out, err = resp.Pack()
	}
	if slip || err != nil || len(out) > limit {
		if !udp {
			return nil
		}
		resp.Answers, resp.Authorities = nil, nil
		resp.Truncated = true
		if out, err = resp.Pack(); err != nil {
			return nil
		}
	}
	return out
}

// Serve answers on both sockets until ctx ends.
func (s *Server) Serve(ctx context.Context, udp *net.UDPConn, tcp net.Listener) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	go func() {
		<-ctx.Done()
		udp.Close()
		tcp.Close()
	}()
	go func() {
		t := time.NewTicker(SightingTTL / 4)
		defer t.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case now := <-t.C:
				s.mu.Lock()
				s.sweepLocked(now)
				s.mu.Unlock()
				s.rrl.sweep(now)
			}
		}
	}()
	errc := make(chan error, 2)
	go func() { errc <- s.serveUDP(udp) }()
	go func() { errc <- s.serveTCP(ctx, tcp) }()
	err := <-errc
	if ctx.Err() != nil {
		return nil
	}
	return err
}

func (s *Server) serveUDP(c *net.UDPConn) error {
	buf := make([]byte, 4096)
	for {
		n, from, err := c.ReadFromUDPAddrPort(buf)
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return err
			}
			continue
		}
		// Port 0 can't be answered, and a source port below 1024 is
		// another service being aimed at, not a resolver.
		if from.Port() < 1024 {
			continue
		}
		if out := s.handle(buf[:n], from.Addr().Unmap(), true); out != nil {
			c.WriteToUDPAddrPort(out, from)
		}
	}
}

func (s *Server) serveTCP(ctx context.Context, ln net.Listener) error {
	slots := make(chan struct{}, maxTCPConns)
	for {
		c, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) || ctx.Err() != nil {
				return err
			}
			time.Sleep(10 * time.Millisecond)
			continue
		}
		select {
		case slots <- struct{}{}:
		default:
			c.Close() // full: a resolver will try again
			continue
		}
		go func() {
			defer func() { c.Close(); <-slots }()
			s.serveConn(c)
		}()
	}
}

func (s *Server) serveConn(c net.Conn) {
	ap, err := netip.ParseAddrPort(c.RemoteAddr().String())
	if err != nil {
		return
	}
	var size [2]byte
	buf := make([]byte, 0, 512)
	for i := 0; i < tcpQueries; i++ {
		c.SetDeadline(time.Now().Add(tcpIdle))
		if _, err := io.ReadFull(c, size[:]); err != nil {
			return
		}
		n := int(binary.BigEndian.Uint16(size[:]))
		if n < 12 || n > 1024 { // no question for this zone is longer
			return
		}
		buf = buf[:n]
		if _, err := io.ReadFull(c, buf); err != nil {
			return
		}
		out := s.handle(buf, ap.Addr().Unmap(), false)
		if out == nil {
			return
		}
		msg := append(binary.BigEndian.AppendUint16(make([]byte, 0, len(out)+2), uint16(len(out))), out...)
		if _, err := c.Write(msg); err != nil {
			return
		}
	}
}
