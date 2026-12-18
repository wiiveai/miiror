package server

import (
	"context"
	"fmt"
	"log"
	"net"
	"net/http"
	"net/netip"
	"os"
	"strings"
	"time"

	"github.com/wiiveai/miiror/edge/dns"
	"github.com/wiiveai/miiror/edge/geo"
)

// DNSConfig is the authoritative DNS server's part of Config. The server
// runs when DNS_A or DNS_AAAA is set.
type DNSConfig struct {
	Addr    string     // 53/udp and 53/tcp, DNS_ADDR
	Zone    string     // DNS_ZONE
	NS      []string   // DNS_NS, comma separated
	A       netip.Addr // the VM's public IPv4 address, DNS_A
	AAAA    netip.Addr // the VM's public IPv6 address, DNS_AAAA
	CAA     []string   // DNS_CAA, comma separated
	ASNFile string     // address-to-network table, ASN_FILE. Only read when GEO_DIR has no ASN database

	srv *dns.Server
}

func list(s string) []string {
	var out []string
	for _, v := range strings.Split(s, ",") {
		if v = strings.ToLower(strings.TrimSpace(v)); v != "" {
			out = append(out, v)
		}
	}
	return out
}

func dnsFromEnv() (DNSConfig, error) {
	d := DNSConfig{
		Addr:    env("DNS_ADDR", ":53"),
		Zone:    strings.ToLower(env("DNS_ZONE", "miiror.com")),
		CAA:     list(env("DNS_CAA", "letsencrypt.org")),
		ASNFile: os.Getenv("ASN_FILE"),
	}
	d.NS = list(env("DNS_NS", "ns1."+d.Zone+",ns2."+d.Zone))
	var err error
	if v := os.Getenv("DNS_A"); v != "" {
		if d.A, err = netip.ParseAddr(v); err != nil || !d.A.Is4() {
			return d, fmt.Errorf("DNS_A must be an IPv4 address")
		}
	}
	if v := os.Getenv("DNS_AAAA"); v != "" {
		if d.AAAA, err = netip.ParseAddr(v); err != nil || !d.AAAA.Is6() || d.AAAA.Is4In6() {
			return d, fmt.Errorf("DNS_AAAA must be an IPv6 address")
		}
	}
	return d, nil
}

// dnsToken is what the readout calls for a one-time label, or nil when the
// DNS server is off and the readout should carry no dns field.
func (c Config) dnsToken() func() string {
	if c.DNS.srv == nil {
		return nil
	}
	return c.DNS.srv.Token
}

// dnsHandler adds the DNS routes to the mux when the DNS server is on. It
// returns the policy to send and the handler to serve. The policy grows by
// one directive: the page may fetch its own one-time names under
// d.<zone> and the timing servers (see policy), and nothing else.
func (c Config) dnsHandler(mux *http.ServeMux) (policy string, h http.Handler) {
	s := c.DNS.srv
	if s == nil {
		return c.policy(""), mux
	}
	mux.Handle("/api/dns/", s)
	return c.policy("https://*" + s.ProbeSuffix()), s.Probe(mux)
}

// startDNS binds the DNS sockets and serves them until ctx ends. With an
// ACME gate it also keeps the *.d.<zone> certificate.
func (c *Config) startDNS(ctx context.Context, gate *certGate) error {
	d := &c.DNS
	if !d.A.IsValid() && !d.AAAA.IsValid() {
		return nil
	}
	srv, err := dns.New(dns.Config{Zone: d.Zone, NS: d.NS, A: d.A, AAAA: d.AAAA, Hosts: c.ACMEHosts, CAA: d.CAA, CNAME: c.timingCNAMEs()})
	if err != nil {
		return err
	}
	pc, err := net.ListenPacket("udp", d.Addr)
	if err != nil {
		return err
	}
	ln, err := net.Listen("tcp", d.Addr)
	if err != nil {
		pc.Close()
		return err
	}
	d.srv = srv
	go func() {
		if err := srv.Serve(ctx, pc.(*net.UDPConn), ln); err != nil {
			log.Printf("dns: %v", err)
		}
	}()
	c.networkTable(ctx, srv)
	if gate != nil {
		w := &dns.Wildcard{Server: srv, DirectoryURL: c.ACMEDirectoryURL, Email: c.ACMEEmail, CacheDir: c.ACMECacheDir}
		gate.extra = w.Certificate
		go w.Run(ctx)
	}
	log.Printf("dns for %s listening on %s (udp and tcp)", d.Zone, d.Addr)
	return nil
}

// The ASN database edge/geo holds is the DNS server's network table too.
var _ dns.ASNLookup = (*geo.DB)(nil)

// networkTable gives the DNS server the table it names a resolver's
// provider from, and returns it. There is one for the whole edge: the ASN
// database edge/geo has already loaded from GEO_DIR, so the readout, the
// trace and the provider line can't disagree and one job refreshes all 3.
// ASN_FILE is only for a run with no ASN database in GEO_DIR. It is loaded
// in the background, and nil is returned.
func (c *Config) networkTable(ctx context.Context, srv *dns.Server) dns.ASNLookup {
	if c.Geo.HasASN() {
		srv.SetLookup(c.Geo)
		if c.DNS.ASNFile != "" {
			log.Printf("dns: ASN_FILE is not read, the provider is named from the ASN database in GEO_DIR")
		}
		return c.Geo
	}
	if c.DNS.ASNFile != "" {
		go watchASN(ctx, srv, c.DNS.ASNFile)
	}
	return nil
}

// watchASN loads the network table and loads it again when the file
// changes, so the job that refreshes it needs no restart. A problem is
// logged when it starts and when it changes, not every time round.
func watchASN(ctx context.Context, srv *dns.Server, path string) {
	var loaded time.Time
	said := ""
	for {
		err := func() error {
			st, err := os.Stat(path)
			if err != nil || st.ModTime().Equal(loaded) {
				return err
			}
			f, err := os.Open(path)
			if err != nil {
				return err
			}
			defer f.Close()
			t, err := dns.LoadASNTable(f)
			if err != nil {
				return err
			}
			srv.SetLookup(t)
			loaded = st.ModTime()
			return nil
		}()
		msg := ""
		if err != nil {
			msg = err.Error()
		}
		if msg != said {
			if said = msg; msg != "" {
				log.Printf("dns: network table: %s. No provider is named until it loads.", msg)
			} else {
				log.Printf("dns: network table loaded")
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(10 * time.Minute):
		}
	}
}
