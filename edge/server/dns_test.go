package server

import (
	"context"
	"crypto/tls"
	"encoding/binary"
	"encoding/json"
	"net"
	"net/http"
	"net/netip"
	"strings"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"

	"github.com/wiiveai/miiror/edge/dns"
)

// startWithDNS runs the HTTPS stack with a DNS server behind it, both on
// loopback.
func startWithDNS(t *testing.T) (e *edge, dnsAddr string) {
	t.Helper()
	srv, err := dns.New(dns.Config{Zone: "miiror.com", NS: []string{"ns1.miiror.com"}, A: netip.MustParseAddr("203.0.113.10")})
	if err != nil {
		t.Fatal(err)
	}
	srv.Wait = 100 * time.Millisecond
	tbl, err := dns.LoadASNTable(strings.NewReader("127.0.0.0\t127.255.255.255\t64500\tZZ\tExample Broadband\n"))
	if err != nil {
		t.Fatal(err)
	}
	srv.SetLookup(tbl)
	tcp, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	udp, err := net.ListenPacket("udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	go srv.Serve(ctx, udp.(*net.UDPConn), tcp)

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg := &tls.Config{Certificates: []tls.Certificate{selfSigned(t)}, NextProtos: []string{"h2", "http/1.1"}}
	c := Config{StaticDir: t.TempDir(), LogTTLHours: 24}
	c.DNS.srv = srv
	https := HTTPS(Handler(c, nil))
	go https.Serve(Listen(ln, cfg))
	t.Cleanup(func() { https.Close(); cancel() })
	return &edge{url: "https://" + ln.Addr().String()}, tcp.Addr().String()
}

// The whole path: readout, a resolver's lookup of the one-time name, then
// the provider.
func TestDNSProviderEndToEnd(t *testing.T) {
	e, dnsAddr := startWithDNS(t)
	c := client(true)
	res, body := get(t, c, e.url+"/api/readout", nil)
	tok, _ := field(t, validate(t, body), "dns.token").(string)
	if tok == "" {
		t.Fatalf("no dns.token: %s", body)
	}
	if _, again := get(t, c, e.url+"/api/readout", nil); field(t, validate(t, again), "dns.token") == tok {
		t.Fatal("two readouts got the same token")
	}
	want := csp + "; connect-src 'self' https://*.d.miiror.com"
	if got := res.Header.Get("Content-Security-Policy"); got != want {
		t.Errorf("policy = %q, want %q", got, want)
	}

	if res, _ := get(t, c, e.url+"/api/dns/"+tok, nil); res.StatusCode != http.StatusNoContent {
		t.Fatalf("before the lookup: %d, want 204", res.StatusCode)
	}
	if res, _ := get(t, c, e.url+"/api/dns/nope", nil); res.StatusCode != http.StatusNotFound {
		t.Fatalf("made-up token: %d, want 404", res.StatusCode)
	}

	// The stub resolver asks over TCP, as one does after a truncated answer.
	q := dnsmessage.Message{Questions: []dnsmessage.Question{{
		Name: dnsmessage.MustNewName(tok + ".d.miiror.com."), Type: dnsmessage.TypeA, Class: dnsmessage.ClassINET,
	}}}
	pkt, _ := q.Pack()
	conn, err := net.Dial("tcp", dnsAddr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(3 * time.Second))
	conn.Write(append(binary.BigEndian.AppendUint16(nil, uint16(len(pkt))), pkt...))
	buf := make([]byte, 514)
	n, err := conn.Read(buf)
	var m dnsmessage.Message
	if err != nil || m.Unpack(buf[2:n]) != nil || len(m.Answers) != 1 {
		t.Fatalf("dns answer: %v %+v", err, m)
	}

	res, body = get(t, c, e.url+"/api/dns/"+tok, nil)
	var out map[string]string
	json.Unmarshal(body, &out)
	if res.StatusCode != 200 || len(out) != 2 || out["provider"] != "Example Broadband" || out["resolverMasked"] != "127.0.0.x" {
		t.Fatalf("result = %d %s", res.StatusCode, body)
	}
	if res.Header.Get("Cache-Control") != "no-store" {
		t.Error("result is cacheable")
	}
	// One read per token.
	if res, _ := get(t, c, e.url+"/api/dns/"+tok, nil); res.StatusCode != http.StatusNotFound {
		t.Fatalf("second read: %d, want 404", res.StatusCode)
	}

	// The one-time name itself answers with nothing, whatever the path.
	req, _ := http.NewRequest("GET", e.url+"/x", nil)
	req.Host = tok + ".d.miiror.com"
	probe, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	probe.Body.Close()
	if probe.StatusCode != http.StatusNoContent {
		t.Fatalf("probe = %d, want 204", probe.StatusCode)
	}
}

// With the DNS server off nothing about it shows: no field, no route, the
// policy as it was.
func TestDNSOff(t *testing.T) {
	e := start(t)
	res, body := get(t, client(true), e.url+"/api/readout", nil)
	if m := validate(t, body); m["dns"] != nil {
		t.Errorf("dns in the readout: %s", body)
	}
	if got := res.Header.Get("Content-Security-Policy"); got != csp {
		t.Errorf("policy = %q", got)
	}
	if res, _ := get(t, client(true), e.url+"/api/dns/abc", nil); res.StatusCode != http.StatusNotFound {
		t.Errorf("/api/dns/abc = %d", res.StatusCode)
	}
}

func TestDNSFromEnv(t *testing.T) {
	c, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if c.DNS.A.IsValid() || c.DNS.AAAA.IsValid() || c.DNS.Addr != ":53" || c.DNS.Zone != "miiror.com" ||
		strings.Join(c.DNS.NS, ",") != "ns1.miiror.com,ns2.miiror.com" || strings.Join(c.DNS.CAA, ",") != "letsencrypt.org" {
		t.Errorf("defaults = %+v", c.DNS)
	}
	// Off by default: starting it binds nothing.
	if err := c.startDNS(context.Background(), nil); err != nil || c.DNS.srv != nil {
		t.Errorf("DNS started with no address: %v", err)
	}
	t.Setenv("DNS_A", "203.0.113.10")
	t.Setenv("DNS_AAAA", "2001:db8::10")
	t.Setenv("DNS_ZONE", "example.org")
	t.Setenv("DNS_ADDR", "127.0.0.1:0")
	t.Setenv("ASN_FILE", "/var/lib/miiror/ip2asn.tsv.gz")
	if c, err = FromEnv(); err != nil {
		t.Fatal(err)
	}
	if c.DNS.A.String() != "203.0.113.10" || c.DNS.AAAA.String() != "2001:db8::10" || c.DNS.NS[0] != "ns1.example.org" || c.DNS.ASNFile == "" {
		t.Errorf("config = %+v", c.DNS)
	}
	for k, bad := range map[string]string{"DNS_A": "2001:db8::10", "DNS_AAAA": "203.0.113.10"} {
		t.Setenv(k, bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("%s=%s accepted", k, bad)
		}
		t.Setenv(k, "")
	}
}

// A handshake for a one-time name gets the wildcard certificate and never
// reaches autocert.
func TestGateServesExtraCertificate(t *testing.T) {
	gate := newCertGate(Config{ACMEHosts: []string{"miiror.com"}, ACMEDirectoryURL: "http://127.0.0.1:1", ACMECacheDir: t.TempDir()})
	cert := selfSigned(t)
	gate.extra = func(name string) *tls.Certificate {
		if strings.HasSuffix(name, ".d.miiror.com") {
			return &cert
		}
		return nil
	}
	got, err := gate.GetCertificate(&tls.ClientHelloInfo{ServerName: "abc.d.miiror.com", SupportedProtos: []string{"h2"}})
	if err != nil || got != &cert {
		t.Fatalf("got %v, %v", got, err)
	}
	if _, err := gate.GetCertificate(&tls.ClientHelloInfo{ServerName: "miiror.com", SupportedProtos: []string{"h2"}}); err != errNotReady {
		t.Fatalf("err = %v, want errNotReady", err)
	}
}
