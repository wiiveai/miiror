package server

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"testing"
	"time"

	"github.com/wiiveai/miiror/edge/dns"
	"github.com/wiiveai/miiror/edge/geo"
	"github.com/wiiveai/miiror/edge/geo/mmdbtest"
	"github.com/wiiveai/miiror/edge/trace"
)

func geoFixture(t *testing.T) *geo.DB {
	t.Helper()
	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	return geo.OpenAt(dir, false, mmdbtest.FixtureNow)
}

// The handler the edge serves gets its lookups from Config.Geo.
func TestReadoutUsesConfigGeo(t *testing.T) {
	h := Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24, Geo: geoFixture(t)}, nil)
	r := httptest.NewRequest("GET", "https://miiror.com/api/readout", nil)
	r.RemoteAddr = "192.0.2.130:40000"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var out struct {
		Network struct {
			ASN   int
			Owner string
		}
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || out.Network.ASN != 64499 || out.Network.Owner != "Example Motors, Inc." {
		t.Fatalf("readout: %v %s", err, w.Body)
	}
	// With no database the same handler still answers, and says nothing.
	w = httptest.NewRecorder()
	Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24}, nil).ServeHTTP(w, r)
	var bare map[string]any
	if json.Unmarshal(w.Body.Bytes(), &bare); w.Code != 200 || bare["network"] != nil || bare["geo"] != nil {
		t.Fatalf("no database: %d %s", w.Code, w.Body)
	}
}

type fixedTrace []trace.Probe

func (f fixedTrace) Trace(context.Context, netip.Addr) ([]trace.Probe, error) { return f, nil }

// The trace gets each hop's owner and city from edge/geo's local lookup.
// The visitor's own row never carries either.
func TestTraceHopsGetOwnerAndCity(t *testing.T) {
	h := trace.New(geoFixture(t).Locate)
	h.Tracer = fixedTrace{
		{TTL: 1, Addr: netip.MustParseAddr("198.51.100.1"), RTT: time.Millisecond},
		{TTL: 2, Addr: netip.MustParseAddr("192.0.2.200"), RTT: 2 * time.Millisecond},
		{TTL: 3, Addr: netip.MustParseAddr("203.0.113.1"), RTT: 3 * time.Millisecond},
		{TTL: 4, Addr: netip.MustParseAddr("203.0.113.9"), RTT: 4 * time.Millisecond, You: true},
	}
	r := httptest.NewRequest("GET", "https://miiror.com/api/trace", nil)
	r.RemoteAddr = "203.0.113.9:40000"
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	var out trace.Response
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 || len(out.Route.Hops) != 4 {
		t.Fatalf("trace: %d %v %s", w.Code, err, w.Body)
	}
	hops := out.Route.Hops
	if hops[0].Owner != "Example Hosting LLC" || hops[0].City != "Ashburn" {
		t.Errorf("hop 1: %+v", hops[0])
	}
	if hops[1].Owner != "Example Motors, Inc." || hops[1].City != "" {
		t.Errorf("hop 2, an owner with no place: %+v", hops[1])
	}
	if hops[2].Owner != "Example Broadband Ltd" || hops[2].City != "Zurich" {
		t.Errorf("hop 3: %+v", hops[2])
	}
	if !hops[3].You || hops[3].Owner != "" || hops[3].City != "" {
		t.Errorf("the visitor's row: %+v", hops[3])
	}
}

// One network table for the whole edge. With an ASN database in GEO_DIR the
// DNS server names providers from it and ASN_FILE is not read. With none,
// ASN_FILE is the fallback.
func TestDNSSharesGeoASNDatabase(t *testing.T) {
	srv, err := dns.New(dns.Config{Zone: "miiror.com", NS: []string{"ns1.miiror.com"}, A: netip.MustParseAddr("203.0.113.10")})
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	c := Config{Geo: geoFixture(t)}
	c.DNS.ASNFile = filepath.Join(t.TempDir(), "not-there.tsv.gz")
	tbl := c.networkTable(ctx, srv)
	if tbl != dns.ASNLookup(c.Geo) {
		t.Fatalf("the DNS server was not given the geo database: %v", tbl)
	}
	if got := dns.Provider(tbl, netip.MustParseAddr("203.0.113.53")); got != "Example Broadband Ltd" {
		t.Errorf("provider = %q", got)
	}
	// An owner the rules can't place is not named, and nor is an address the database lacks.
	for _, a := range []string{"2001:db8:2000::53", "2001:db8:f000::53"} {
		if got := dns.Provider(tbl, netip.MustParseAddr(a)); got != "" {
			t.Errorf("provider for %s = %q", a, got)
		}
	}
	c.Geo = nil
	if c.networkTable(ctx, srv) != nil {
		t.Error("with no geo database the table must come from ASN_FILE")
	}
}

// The lookups are off until the environment turns them on, so a local run
// or a VM with no datasets asks nobody anything.
func TestGeoFromEnv(t *testing.T) {
	t.Setenv("GEO_DIR", "")
	t.Setenv("REVERSE_DNS", "")
	c, err := FromEnv()
	if err != nil || c.GeoDir != "" || c.ReverseDNS {
		t.Fatalf("defaults: %+v, %v", c, err)
	}
	t.Setenv("GEO_DIR", "/opt/miiror/datasets/geo")
	t.Setenv("REVERSE_DNS", "on")
	c, err = FromEnv()
	if err != nil || c.GeoDir != "/opt/miiror/datasets/geo" || !c.ReverseDNS {
		t.Fatalf("set: %+v, %v", c, err)
	}
	t.Setenv("REVERSE_DNS", "off")
	if c, err = FromEnv(); err != nil || c.ReverseDNS {
		t.Fatalf("off: %+v, %v", c, err)
	}
	for _, bad := range []string{"yes", "1", "ON", "true"} {
		t.Setenv("REVERSE_DNS", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("REVERSE_DNS=%q passed", bad)
		}
	}
}
