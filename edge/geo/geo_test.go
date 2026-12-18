package geo

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/wiiveai/miiror/edge/geo/mmdbtest"
)

func fixture(t *testing.T) *DB {
	t.Helper()
	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	db := OpenAt(dir, false, mmdbtest.FixtureNow)
	if db.city == nil || db.asn == nil || db.tor == nil || db.vpn == nil || db.proxy == nil || db.datacenter == nil {
		t.Fatalf("the fixture did not load whole: %+v", db)
	}
	return db
}

const credit2026 = "IP Geolocation by DB-IP, December 2026"

// The one lookup, against the tiny fixture database.
func TestLookup(t *testing.T) {
	db := fixture(t)
	yes, no := true, false
	for _, tc := range []struct {
		addr string
		want Result
	}{
		{"203.0.113.9", Result{City: "Zurich", Region: "Zurich", Country: "CH", CountryName: "Switzerland",
			Lat: 47.3769, Lon: 8.5417, HasPosition: true, Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64496, Owner: "Example Broadband Ltd", Kind: KindISP, Tor: &no}},
		// The same network, the half that is on the relay list.
		{"203.0.113.200", Result{City: "Zurich", Region: "Zurich", Country: "CH", CountryName: "Switzerland",
			Lat: 47.3769, Lon: 8.5417, HasPosition: true, Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64496, Owner: "Example Broadband Ltd", Kind: KindISP, Tor: &no, Proxy: true}},
		// On the VPN list and the datacenter list.
		{"198.51.100.70", Result{City: "Ashburn", Region: "Virginia", Country: "US", CountryName: "United States",
			Lat: 39.0438, Lon: -77.4874, HasPosition: true, Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64497, Owner: "Example Hosting LLC", Kind: KindHosting, Tor: &no, VPN: true, Datacenter: true}},
		// On no list. A hosting word in the owner's name is a guess, and is not enough for "datacenter".
		{"198.51.100.200", Result{City: "Ashburn", Region: "Virginia", Country: "US", CountryName: "United States",
			Lat: 39.0438, Lon: -77.4874, HasPosition: true, Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64497, Owner: "Example Hosting LLC", Kind: KindHosting, Tor: &no}},
		// A Tor exit in a row that knows the country and nothing closer: no city, no position.
		{"192.0.2.77", Result{Country: "JP", CountryName: "Japan", Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64498, Owner: "Example Mobile S.A.", Kind: KindMobile, Tor: &yes}},
		// An owner but no place: the owner is DB-IP's data too, so the credit line is still there.
		{"192.0.2.130", Result{Source: credit2026, SourceURL: "https://db-ip.com", ASN: 64499, Owner: "Example Motors, Inc.", Kind: KindCompany, Tor: &no}},
		{"2001:db8:1000::1", Result{City: "Lisbon", Region: "Lisbon", Country: "PT", CountryName: "Portugal",
			Lat: 38.7223, Lon: -9.1393, HasPosition: true, Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64500, Owner: "University of Example", Kind: KindUniversity, Tor: &no}},
		{"2001:db8:1000:beef::5", Result{City: "Lisbon", Region: "Lisbon", Country: "PT", CountryName: "Portugal",
			Lat: 38.7223, Lon: -9.1393, HasPosition: true, Source: credit2026, SourceURL: "https://db-ip.com",
			ASN: 64500, Owner: "University of Example", Kind: KindUniversity, Tor: &no, VPN: true}},
		// A name that says nothing is "unknown", and the datacenter list still applies.
		{"2001:db8:2000::7", Result{Source: credit2026, SourceURL: "https://db-ip.com", ASN: 64501, Owner: "Example", Kind: KindUnknown, Tor: &no, Datacenter: true}},
		// IPv4 that arrived on an IPv6 socket is still IPv4.
		{"::ffff:192.0.2.130", Result{Source: credit2026, SourceURL: "https://db-ip.com", ASN: 64499, Owner: "Example Motors, Inc.", Kind: KindCompany, Tor: &no}},
		// In neither database.
		{"2001:db8:f000::1", Result{Tor: &no}},
	} {
		got := db.Lookup(context.Background(), netip.MustParseAddr(tc.addr))
		if !same(got, tc.want) {
			t.Errorf("Lookup(%s)\n got  %s\n want %s", tc.addr, show(got), show(tc.want))
		}
	}
}

func same(a, b Result) bool {
	if (a.Tor == nil) != (b.Tor == nil) || (a.Tor != nil && *a.Tor != *b.Tor) {
		return false
	}
	a.Tor, b.Tor = nil, nil
	return a == b
}

func show(r Result) string {
	tor := "nil"
	if r.Tor != nil {
		tor = fmt.Sprint(*r.Tor)
	}
	r.Tor = nil
	return fmt.Sprintf("%+v tor=%s", r, tor)
}

// With no directory, a missing directory or broken files the edge still
// starts, and the lookup says nothing rather than something wrong.
func TestOpenNeverFails(t *testing.T) {
	addr := netip.MustParseAddr("203.0.113.9")
	var none *DB
	if got := none.Lookup(context.Background(), addr); !same(got, Result{}) {
		t.Errorf("nil DB: %s", show(got))
	}
	for _, dir := range []string{"", filepath.Join(t.TempDir(), "nothing-here")} {
		if got := Open(dir, false).Lookup(context.Background(), addr); !same(got, Result{}) {
			t.Errorf("Open(%q): %s", dir, show(got))
		}
	}

	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(filepath.Join(dir, CityFile), []byte("not a database"), 0o644)
	os.WriteFile(filepath.Join(dir, TorFile), []byte("192.0.2.1\nnot an address\n"), 0o644)
	os.Remove(filepath.Join(dir, VPNFile))
	// The hashes are right, so this is the parsers refusing the files.
	if err := mmdbtest.WriteMeta(dir, mmdbtest.FixtureDay); err != nil {
		t.Fatal(err)
	}
	got := OpenAt(dir, false, mmdbtest.FixtureNow).Lookup(context.Background(), netip.MustParseAddr("198.51.100.70"))
	want := Result{Source: credit2026, SourceURL: "https://db-ip.com", ASN: 64497, Owner: "Example Hosting LLC", Kind: KindHosting, Datacenter: true}
	if !same(got, want) {
		t.Errorf("broken city, broken tor list, no vpn list\n got  %s\n want %s", show(got), show(want))
	}
}

// A file that is not the one the refresh job wrote down is not loaded: a
// copy cut short, a database with bytes flipped in the middle, a list
// somebody edited. Without _meta.json nothing is loaded at all.
func TestHashChecked(t *testing.T) {
	addr := netip.MustParseAddr("198.51.100.70")
	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	city, _ := os.ReadFile(filepath.Join(dir, CityFile))
	flipped := append([]byte(nil), city...)
	for i := len(flipped) / 3; i < len(flipped)/3+16; i++ {
		flipped[i] ^= 0xff
	}
	os.WriteFile(filepath.Join(dir, CityFile), flipped, 0o644)
	asn, _ := os.ReadFile(filepath.Join(dir, ASNFile))
	os.WriteFile(filepath.Join(dir, ASNFile), asn[:len(asn)-40], 0o644)
	os.WriteFile(filepath.Join(dir, TorFile), []byte("198.51.100.70\n"), 0o644)
	db := OpenAt(dir, false, mmdbtest.FixtureNow)
	if db.city != nil || db.asn != nil || db.tor != nil {
		t.Fatalf("a file that does not match its hash was loaded: city=%t asn=%t tor=%t", db.city != nil, db.asn != nil, db.tor != nil)
	}
	// The files that do match still answer.
	if got, want := db.Lookup(context.Background(), addr), (Result{VPN: true, Datacenter: true}); !same(got, want) {
		t.Errorf("got %s, want %s", show(got), show(want))
	}

	// A damaged database that does carry a matching hash must not take the
	// edge down either: the lookup answers, with or without the row.
	if err := mmdbtest.WriteMeta(dir, mmdbtest.FixtureDay); err != nil {
		t.Fatal(err)
	}
	db = OpenAt(dir, false, mmdbtest.FixtureNow)
	for _, a := range []string{"203.0.113.9", "198.51.100.70", "192.0.2.77", "2001:db8:1000::1", "2001:db8:f000::1"} {
		db.Lookup(context.Background(), netip.MustParseAddr(a))
		db.Locate(netip.MustParseAddr(a))
		db.ASN(netip.MustParseAddr(a))
	}

	os.Remove(filepath.Join(dir, MetaFile))
	if got := OpenAt(dir, false, mmdbtest.FixtureNow).Lookup(context.Background(), addr); !same(got, Result{}) {
		t.Errorf("no _meta.json, and still: %s", show(got))
	}
	os.WriteFile(filepath.Join(dir, MetaFile), []byte(`{"generated":"soon"}`), 0o644)
	if got := OpenAt(dir, false, mmdbtest.FixtureNow).Lookup(context.Background(), addr); !same(got, Result{}) {
		t.Errorf("a _meta.json with no day, and still: %s", show(got))
	}
}

// Old files are treated as missing, and the check runs on every lookup, so
// an edge that has been up for months stops answering from them. The flags
// are left out. They are never turned into false.
func TestStaleDataLeftOut(t *testing.T) {
	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	now := mmdbtest.FixtureNow()
	db := OpenAt(dir, false, func() time.Time { return now })
	exit, relay := netip.MustParseAddr("192.0.2.77"), netip.MustParseAddr("203.0.113.200")
	built := time.Unix(int64(mmdbtest.FixtureEpoch), 0)
	yes := true

	if got := db.Lookup(context.Background(), exit); got.Tor == nil || !*got.Tor {
		t.Fatalf("fresh: %s", show(got))
	}
	// 8 days and a bit after the lists were fetched: Tor can't be said either way.
	now = mmdbtest.FixtureNow().Add(MaxTorAge + 10*time.Hour)
	if got := db.Lookup(context.Background(), exit); got.Tor != nil || got.Country != "JP" {
		t.Errorf("old exit list: %s", show(got))
	}
	if got := db.Lookup(context.Background(), relay); got.Tor != nil || !got.Proxy {
		t.Errorf("old exit list, relay list still good: %s", show(got))
	}
	// Past 45 days the other lists go too.
	now = mmdbtest.FixtureNow().Add(MaxListAge + 10*time.Hour)
	if got := db.Lookup(context.Background(), relay); got.Tor != nil || got.Proxy || got.VPN || got.Datacenter || got.City != "Zurich" {
		t.Errorf("old lists: %s", show(got))
	}
	// Past 100 days from the databases' own build time, nothing is left.
	now = built.Add(MaxDatabaseAge + time.Hour)
	for _, a := range []netip.Addr{exit, relay} {
		if got := db.Lookup(context.Background(), a); !same(got, Result{}) {
			t.Errorf("old databases: %s", show(got))
		}
		if owner, city := db.Locate(a); owner != "" || city != "" {
			t.Errorf("old databases, Locate: %q %q", owner, city)
		}
		if _, _, ok := db.ASN(a); ok {
			t.Errorf("old databases, ASN answered")
		}
	}
	now = mmdbtest.FixtureNow()
	if got := db.Lookup(context.Background(), exit); got.Tor == nil || *got.Tor != yes {
		t.Errorf("the clock went back and the data did not come back: %s", show(got))
	}
}

// What the trace and the DNS provider line get: owner and city from memory.
// Reverse DNS is never asked, even when it is on, because these addresses
// are routers and resolvers, not the visitor. An owner the rules can't
// place is not named.
func TestLocateAndASNAreLocal(t *testing.T) {
	db := withRDNS(fixture(t), func(context.Context, string) ([]string, error) {
		t.Error("a local lookup asked for reverse DNS")
		return nil, nil
	})
	for addr, want := range map[string][2]string{
		"203.0.113.9":      {"Example Broadband Ltd", "Zurich"},
		"2001:db8:1000::1": {"University of Example", "Lisbon"},
		"192.0.2.77":       {"Example Mobile S.A.", ""},
		"2001:db8:2000::7": {"", ""}, // kind unknown: no name
		"2001:db8:f000::1": {"", ""},
	} {
		if owner, city := db.Locate(netip.MustParseAddr(addr)); owner != want[0] || city != want[1] {
			t.Errorf("Locate(%s) = %q, %q, want %q, %q", addr, owner, city, want[0], want[1])
		}
	}
	if asn, owner, ok := db.ASN(netip.MustParseAddr("::ffff:203.0.113.9")); asn != 64496 || owner != "Example Broadband Ltd" || !ok {
		t.Errorf("ASN = %d, %q, %t", asn, owner, ok)
	}
	if asn, owner, ok := db.ASN(netip.MustParseAddr("2001:db8:2000::7")); asn != 64501 || owner != "" || !ok {
		t.Errorf("ASN of an owner of unknown kind = %d, %q, %t", asn, owner, ok)
	}
	if _, _, ok := db.ASN(netip.MustParseAddr("2001:db8:f000::1")); ok {
		t.Error("ASN answered for an address the database doesn't hold")
	}
	var none *DB
	if owner, city := none.Locate(netip.MustParseAddr("203.0.113.9")); owner != "" || city != "" || none.HasASN() {
		t.Error("a nil DB answered")
	}
}

// Every lookup is local. With reverse DNS off (the default, and what infra
// sets) a lookup opens no socket: the resolver's dialer is swapped for one
// that counts. With it on, the same dialer is reached, which shows the
// count would catch a lookup that did go out.
func TestNoOutboundRequest(t *testing.T) {
	dials := 0
	old := resolver.Dial
	resolver.Dial = func(context.Context, string, string) (net.Conn, error) {
		dials++
		return nil, errors.New("no network in this test")
	}
	defer func() { resolver.Dial = old }()

	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	addr := netip.MustParseAddr("203.0.113.9")
	off := OpenAt(dir, false, mmdbtest.FixtureNow)
	if got := off.Lookup(context.Background(), addr); got.City != "Zurich" || got.RDNS != "" {
		t.Fatalf("lookup with reverse DNS off: %s", show(got))
	}
	off.Locate(addr)
	off.ASN(addr)
	if dials != 0 {
		t.Fatalf("a lookup with reverse DNS off opened %d connections", dials)
	}
	on := OpenAt(dir, true, mmdbtest.FixtureNow)
	on.Locate(addr)
	on.ASN(addr)
	if dials != 0 {
		t.Fatalf("Locate and ASN opened %d connections with reverse DNS on", dials)
	}
	on.Lookup(context.Background(), addr)
	if dials == 0 {
		t.Skip("this machine has no resolver configured, so the dialer was never reached")
	}
}

// The only file in the package that may touch the network is rdns.go, and
// nothing in it speaks HTTP or runs a program.
func TestOnlyReverseDNSImportsNet(t *testing.T) {
	files, _ := filepath.Glob("*.go")
	for _, f := range files {
		if strings.HasSuffix(f, "_test.go") {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		for _, imp := range []string{`"net"`, `"net/http"`, `"os/exec"`, `"syscall"`} {
			if strings.Contains(string(b), "\t"+imp+"\n") && !(f == "rdns.go" && imp == `"net"`) {
				t.Errorf("%s imports %s", f, imp)
			}
		}
	}
}

// A database with no known credit line is not used: the licence needs the
// credit on the page, and "a named public dataset" needs the name.
func TestUnknownDatabaseRefused(t *testing.T) {
	dir := t.TempDir()
	d := &mmdbtest.DB{Type: "Somebody-Elses-City", BuildEpoch: mmdbtest.FixtureEpoch}
	d.Insert("203.0.113.0/24", map[string]any{"city": map[string]any{"names": map[string]any{"en": "Zurich"}}})
	os.WriteFile(filepath.Join(dir, CityFile), d.Bytes(), 0o644)
	os.WriteFile(filepath.Join(dir, ASNFile), d.Bytes(), 0o644)
	if err := mmdbtest.WriteMeta(dir, mmdbtest.FixtureDay); err != nil {
		t.Fatal(err)
	}
	db := OpenAt(dir, false, mmdbtest.FixtureNow)
	if db.city != nil || db.asn != nil {
		t.Fatal("a database of an unknown type was loaded")
	}
}

// A database that carries an accuracy radius has it passed on. One that carries none gets no radius: it is never made up.
func TestAccuracyRadius(t *testing.T) {
	dir := t.TempDir()
	d := &mmdbtest.DB{Type: "DBIP-City", BuildEpoch: mmdbtest.FixtureEpoch}
	d.Insert("203.0.113.0/24", map[string]any{
		"city":     map[string]any{"names": map[string]any{"en": "Zurich"}},
		"location": map[string]any{"latitude": 47.3769, "longitude": 8.5417, "accuracy_radius": uint16(20)},
	})
	os.WriteFile(filepath.Join(dir, CityFile), d.Bytes(), 0o644)
	if err := mmdbtest.WriteMeta(dir, mmdbtest.FixtureDay); err != nil {
		t.Fatal(err)
	}
	got := OpenAt(dir, false, mmdbtest.FixtureNow).Lookup(context.Background(), netip.MustParseAddr("203.0.113.9"))
	if got.RadiusKm != 20 || got.Source != credit2026 {
		t.Errorf("got %s", show(got))
	}
	if r := fixture(t).Lookup(context.Background(), netip.MustParseAddr("203.0.113.9")); r.RadiusKm != 0 {
		t.Errorf("DB-IP Lite has no radius, got %v", r.RadiusKm)
	}
}

func TestRanges(t *testing.T) {
	var spans []span
	for _, s := range []string{"198.51.100.0/25", "198.51.100.64/26", "198.51.100.128/26", "203.0.113.7", "2001:db8:1::/48", "::ffff:192.0.2.0/120", "198.51.100.224/27"} {
		sp, err := parseSpan(s)
		if err != nil {
			t.Fatalf("%s: %v", s, err)
		}
		spans = append(spans, sp)
	}
	r := newRanges(spans)
	// 198.51.100.64/26 is inside 198.51.100.0/25 and joins it. 198.51.100.128/26 only touches, and stays apart.
	if r.len() != 6 {
		t.Errorf("%d spans, want 6", r.len())
	}
	for addr, want := range map[string]bool{
		"198.51.100.0": true, "198.51.100.127": true, "198.51.100.128": true, "198.51.100.191": true, "198.51.100.192": false, "198.51.100.223": false, "198.51.100.224": true,
		"203.0.113.7": true, "203.0.113.6": false, "203.0.113.8": false,
		"192.0.2.255": true, "192.0.2.0": true,
		"2001:db8:1::": true, "2001:db8:1:ffff:ffff:ffff:ffff:ffff": true, "2001:db8:2::": false, "2001:db8::ffff": false,
	} {
		if got := r.contains(netip.MustParseAddr(addr)); got != want {
			t.Errorf("contains(%s) = %t, want %t", addr, got, want)
		}
	}
	for _, bad := range []string{"", "203.0.113.300", "203.0.113.0/33", "example.com", "2001:db8::1%eth0", "::ffff:192.0.2.0/64"} {
		if _, err := parseSpan(bad); err == nil {
			t.Errorf("parseSpan(%q) passed", bad)
		}
	}
	var none *ranges
	if none.contains(netip.MustParseAddr("203.0.113.7")) || none.len() != 0 {
		t.Error("a list that isn't loaded holds nothing")
	}
}

func TestKindOf(t *testing.T) {
	for _, tc := range []struct {
		asn   uint
		owner string
		want  Kind
	}{
		{64496, "Example Broadband Ltd", KindISP},
		{64496, "Example Telecom S.A.", KindISP},
		{64496, "EXAMPLENET", KindISP},
		{64496, "Example Cable Communications, LLC", KindISP},
		{64496, "Example Hosting LLC", KindHosting},
		{64496, "ExampleHost", KindHosting},
		{64496, "Example Cloud Services", KindHosting},
		{64496, "Example Data Center GmbH", KindHosting},
		{64496, "Example Mobile S.A.", KindMobile},
		{64496, "Example Cellular", KindMobile},
		{64496, "University of Example", KindUniversity},
		{64496, "Universidad de Ejemplo", KindUniversity},
		{64496, "Example College", KindUniversity},
		{64496, "Example Institute of Technology", KindUniversity},
		{64496, "Example Motors, Inc.", KindCompany},
		{64496, "Example Bank", KindCompany},
		{64496, "Example s.r.o.", KindCompany},
		{64496, "Example AS", KindCompany},
		{64496, "user-A trading as Example", KindUnknown},
		{64496, "Example", KindUnknown},
		{64496, "City of Example", KindUnknown},
		{64496, "", KindUnknown},
		// The hand-checked list wins over the name.
		{3, "Massachusetts Institute of Technology", KindUniversity},
		{7922, "Example Motors, Inc.", KindISP},
	} {
		if got := kindOf(tc.asn, tc.owner); got != tc.want {
			t.Errorf("kindOf(%d, %q) = %s, want %s", tc.asn, tc.owner, got, tc.want)
		}
	}
	allowed := map[Kind]bool{KindISP: true, KindCompany: true, KindUniversity: true, KindHosting: true, KindMobile: true, KindUnknown: true}
	for asn, k := range knownKinds {
		if !allowed[k] || k == KindUnknown {
			t.Errorf("knownKinds[%d] = %q", asn, k)
		}
	}
}

func withRDNS(db *DB, f lookupAddrFunc) *DB {
	db.rdns = f
	return db
}

func TestReverseDNS(t *testing.T) {
	asked := ""
	db := withRDNS(fixture(t), func(_ context.Context, addr string) ([]string, error) {
		asked = addr
		return []string{"Host-9.Example.NET.", "second.example.net."}, nil
	})
	got := db.Lookup(context.Background(), netip.MustParseAddr("::ffff:203.0.113.9"))
	if got.RDNS != "host-9.example.net" || asked != "203.0.113.9" {
		t.Errorf("rdns = %q, asked for %q", got.RDNS, asked)
	}
	if got.City != "Zurich" || got.ASN != 64496 {
		t.Errorf("the rest of the lookup went missing: %s", show(got))
	}

	// No name, an error, and names that are not host names all come out empty.
	for _, answer := range []string{"", "localhost", "a b.example.net", "<script>.example.net", "x.example.net/..", strings.Repeat("a", 64) + ".example.net", "203.0.113.9"} {
		db.rdns = func(context.Context, string) ([]string, error) {
			if answer == "" {
				return nil, errors.New("no such host")
			}
			return []string{answer}, nil
		}
		if got := db.Lookup(context.Background(), netip.MustParseAddr("203.0.113.9")); got.RDNS != "" {
			t.Errorf("answer %q gave rdns %q", answer, got.RDNS)
		}
	}
}

// A resolver that never answers costs 150 ms and no more, even one that
// ignores its deadline, and the rest of the lookup is still returned.
func TestReverseDNSTimesOut(t *testing.T) {
	if RDNSTimeout != 150*time.Millisecond {
		t.Fatalf("RDNSTimeout = %v, the ticket says 150 ms", RDNSTimeout)
	}
	release := make(chan struct{})
	defer close(release)
	db := withRDNS(fixture(t), func(context.Context, string) ([]string, error) {
		<-release // ignores the context on purpose
		return []string{"late.example.net."}, nil
	})
	start := time.Now()
	got := db.Lookup(context.Background(), netip.MustParseAddr("203.0.113.9"))
	took := time.Since(start)
	if got.RDNS != "" {
		t.Errorf("rdns = %q from a resolver that never answered", got.RDNS)
	}
	if took < 140*time.Millisecond || took > 400*time.Millisecond {
		t.Errorf("lookup took %v, want about 150 ms", took)
	}
	if got.City != "Zurich" || got.Owner != "Example Broadband Ltd" {
		t.Errorf("a slow resolver lost the rest of the lookup: %s", show(got))
	}

	// A request that is already gone doesn't wait at all.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start = time.Now()
	db.Lookup(ctx, netip.MustParseAddr("203.0.113.9"))
	if took := time.Since(start); took > 100*time.Millisecond {
		t.Errorf("a cancelled request waited %v", took)
	}
}

// Nothing is asked when reverse DNS is off, or for an address that can't
// have a public name.
func TestReverseDNSNotAsked(t *testing.T) {
	db := fixture(t)
	if db.rdns != nil {
		t.Fatal("Open(dir, false) turned reverse DNS on")
	}
	if Open("", true).rdns == nil {
		t.Fatal("Open(dir, true) left reverse DNS off")
	}
	asked := 0
	withRDNS(db, func(context.Context, string) ([]string, error) {
		asked++
		return []string{"host.example.net."}, nil
	})
	for _, a := range []netip.Addr{
		netip.AddrFrom4([4]byte{127, 0, 0, 1}), netip.IPv6Loopback(),
		netip.AddrFrom4([4]byte{10, 1, 2, 3}), netip.AddrFrom4([4]byte{169, 254, 1, 1}),
		netip.AddrFrom16([16]byte{0xfe, 0x80, 15: 1}), netip.AddrFrom16([16]byte{0xfd, 15: 1}), {},
	} {
		if got := db.Lookup(context.Background(), a); got.RDNS != "" || asked != 0 {
			t.Errorf("%v: rdns %q, asked %d times", a, got.RDNS, asked)
		}
	}
}

var (
	v4Re  = regexp.MustCompile(`\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b`)
	v6Re  = regexp.MustCompile(`"((?:::ffff:)?[0-9a-f]{1,4}:[0-9a-f:.]*[0-9a-f:])[/%"]`)
	doc4  = regexp.MustCompile(`^(192\.0\.2|198\.51\.100|203\.0\.113)\.\d{1,3}$`)
	doc6  = regexp.MustCompile(`^(2001:db8:|::ffff:(192\.0\.2|198\.51\.100|203\.0\.113)\.)`)
	asnRe = regexp.MustCompile(`\b6[45]\d{3}\b`)
)

// Tests and fixtures name documentation addresses and documentation ASNs
// only: 192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24, 2001:db8::/32 and
// AS64496 to AS64511, plus localhost. The 2 hand-checked ASNs in TestKindOf are the list's
// own entries.
func TestOnlyDocumentationAddresses(t *testing.T) {
	files, _ := filepath.Glob("*_test.go")
	more, _ := filepath.Glob("mmdbtest/*.go")
	also, _ := filepath.Glob("../readout/geo_test.go")
	for _, f := range append(append(files, more...), also...) {
		b, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		src := string(b)
		for _, m := range v4Re.FindAllString(src, -1) {
			if !doc4.MatchString(m) && m != "203.0.113.300" && m != "127.0.0.1" { // one is a bad address on purpose, one is localhost
				t.Errorf("%s: %s is not a documentation address", f, m)
			}
		}
		for _, m := range v6Re.FindAllStringSubmatch(src, -1) {
			if !doc6.MatchString(m[1]) {
				t.Errorf("%s: %s is not a documentation address", f, m[1])
			}
		}
		for _, m := range asnRe.FindAllString(src, -1) {
			if m < "64496" || m > "64511" {
				t.Errorf("%s: AS%s is not a documentation ASN", f, m)
			}
		}
	}
}
