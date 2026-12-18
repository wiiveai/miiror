// Package geo answers one question from files on this machine: what does a
// network address say about the visitor behind it. City, network owner and
// the kind of owner come from 2 MaxMind-format databases. The Tor, VPN,
// relay and datacenter flags come from lists of address ranges. All of them
// are read once, at start, from one directory that jobs/geo-refresh fills.
//
// Nothing here sends the address to another company's lookup service. The
// one thing that leaves the machine is the reverse DNS question, and only
// when that is switched on: see rdns.go.
//
// A file that is missing, broken, too old or not the one the refresh job
// wrote is skipped and its fields are left out. The edge still starts.
package geo

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/oschwald/maxminddb-golang/v2"
)

// File names inside the directory. jobs/geo-refresh writes exactly these.
const (
	CityFile       = "dbip-city-lite.mmdb"
	ASNFile        = "dbip-asn-lite.mmdb"
	TorFile        = "tor.txt"
	VPNFile        = "vpn.txt"
	ProxyFile      = "proxy.txt"
	DatacenterFile = "datacenter.txt"
)

// Result is everything one address gives away. A zero field means the data
// had nothing to say, and the readout leaves it out.
type Result struct {
	City        string
	Region      string
	Country     string // ISO 3166-1 code, "CH"
	CountryName string // English name, "Switzerland"
	Lat, Lon    float64
	HasPosition bool
	RadiusKm    float64 // the database's own accuracy radius. DB-IP Lite has none
	Source      string  // the credit the licence asks for, with the dataset's month
	SourceURL   string  // where that credit has to link

	ASN   uint
	Owner string
	Kind  Kind   // empty when the ASN database has no row for the address
	RDNS  string // the address's reverse DNS name, when it answered in time

	// Tor is nil when no exit list is loaded or the list is more than
	// MaxTorAge old. The Tor Project lists every exit, so with a fresh list
	// false means "not Tor".
	Tor *bool
	// The other three are true when the address is on a loaded list. False
	// means "not on a list", never "not a VPN": most VPNs publish nothing.
	VPN        bool
	Proxy      bool
	Datacenter bool
}

// How old a file may be before it is treated as missing. Each lookup checks
// it, so an edge that stays up for months stops answering from old files.
const (
	// The databases carry their own build time. DB-IP publishes monthly, so
	// this allows for 2 refreshes that didn't happen.
	MaxDatabaseAge = 100 * 24 * time.Hour
	// The relay and datacenter ranges, from the day the refresh job ran.
	MaxListAge = 45 * 24 * time.Hour
	// Tor exits change every day. A list older than this can't say "not
	// Tor", and an address on it may no longer be an exit.
	MaxTorAge = 8 * 24 * time.Hour
)

// MetaFile is written by jobs/geo-refresh next to the data: the day it ran
// and the SHA-256 of every file. A file that doesn't match its hash is not
// loaded. With no meta file nothing is loaded, because nothing says how old
// the lists are or whether a copy was cut short.
const MetaFile = "_meta.json"

type fileMeta struct {
	SHA256 string `json:"sha256"`
}

type meta struct {
	Generated string              `json:"generated"` // 2026-12-18
	Databases map[string]fileMeta `json:"databases"`
	Lists     map[string]fileMeta `json:"lists"`
}

// DB holds the loaded files. A nil *DB is valid and knows nothing.
type DB struct {
	city, asn               *maxminddb.Reader
	cityBuilt, asnBuilt     time.Time
	source, sourceURL       string // the city database's credit
	asnSource, asnSourceURL string // the ASN database's credit
	tor, vpn, proxy         *ranges
	datacenter              *ranges
	listsFrom               time.Time      // the day the refresh job fetched the lists
	rdns                    lookupAddrFunc // nil: reverse DNS is off
	rdnsTimeout             time.Duration
	now                     func() time.Time
}

// Open loads whatever dir holds. dir may be empty: then nothing is loaded.
// reverseDNS turns the PTR lookup on. Problems are logged by file name and
// are never fatal.
func Open(dir string, reverseDNS bool) *DB {
	return OpenAt(dir, reverseDNS, time.Now)
}

// OpenAt is Open with the clock the age checks read. Tests pass a fixed one.
func OpenAt(dir string, reverseDNS bool, now func() time.Time) *DB {
	db := &DB{rdnsTimeout: RDNSTimeout, now: now}
	if reverseDNS {
		db.rdns = systemLookupAddr
	}
	if dir == "" {
		return db
	}
	m, err := readMeta(filepath.Join(dir, MetaFile))
	if err != nil {
		log.Printf("geo: nothing loaded from %s: %v", dir, err)
		return db
	}
	db.listsFrom, _ = time.Parse("2006-01-02", m.Generated)

	if db.city, err = openMMDB(dir, CityFile, m.Databases); err != nil {
		log.Printf("geo: no city lookup: %v", err)
	} else if db.source, db.sourceURL, err = credit(db.city.Metadata); err != nil {
		// No credit line, no data: the licence needs one on the page.
		log.Printf("geo: no city lookup: %s: %v", CityFile, err)
		db.city = nil
	} else {
		db.cityBuilt = db.city.Metadata.BuildTime()
	}
	if db.asn, err = openMMDB(dir, ASNFile, m.Databases); err != nil {
		log.Printf("geo: no network owner lookup: %v", err)
	} else if db.asnSource, db.asnSourceURL, err = credit(db.asn.Metadata); err != nil {
		log.Printf("geo: no network owner lookup: %s: %v", ASNFile, err)
		db.asn = nil
	} else {
		db.asnBuilt = db.asn.Metadata.BuildTime()
	}
	for _, l := range []struct {
		set  **ranges
		file string
	}{{&db.tor, TorFile}, {&db.vpn, VPNFile}, {&db.proxy, ProxyFile}, {&db.datacenter, DatacenterFile}} {
		b, err := readChecked(dir, l.file, m.Lists)
		if err == nil {
			*l.set, err = parseRanges(l.file, b)
		}
		if err != nil {
			log.Printf("geo: no %s list: %v", strings.TrimSuffix(l.file, ".txt"), err)
		}
	}
	log.Printf("geo: loaded from %s, fetched %s: city=%t asn=%t tor=%d vpn=%d proxy=%d datacenter=%d ranges, reverse DNS %t",
		dir, m.Generated, db.city != nil, db.asn != nil, db.tor.len(), db.vpn.len(), db.proxy.len(), db.datacenter.len(), reverseDNS)
	return db
}

func readMeta(path string) (meta, error) {
	var m meta
	b, err := os.ReadFile(path)
	if err != nil {
		return m, err
	}
	if err := json.Unmarshal(b, &m); err != nil {
		return m, fmt.Errorf("%s: %w", MetaFile, err)
	}
	if _, err := time.Parse("2006-01-02", m.Generated); err != nil {
		return m, fmt.Errorf("%s: no day in \"generated\"", MetaFile)
	}
	return m, nil
}

// readChecked reads one file and holds it to the hash the refresh job wrote
// down. A copy that was cut short, or a file that was swapped, is refused.
func readChecked(dir, name string, want map[string]fileMeta) ([]byte, error) {
	b, err := os.ReadFile(filepath.Join(dir, name))
	if err != nil {
		return nil, err
	}
	sum := sha256.Sum256(b)
	if w := want[name].SHA256; w == "" || !strings.EqualFold(w, hex.EncodeToString(sum[:])) {
		return nil, fmt.Errorf("%s does not match its SHA-256 in %s", name, MetaFile)
	}
	return b, nil
}

// The databases are read into memory whole rather than mapped. A deploy
// replaces the files while the edge that is live still uses them, and a
// mapped file that shrinks takes the process down with it.
func openMMDB(dir, name string, want map[string]fileMeta) (*maxminddb.Reader, error) {
	b, err := readChecked(dir, name, want)
	if err != nil {
		return nil, err
	}
	r, err := maxminddb.OpenBytes(b)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return r, nil
}

// fresh is true while a file from day t is no older than max.
func (db *DB) fresh(t time.Time, max time.Duration) bool {
	return !t.IsZero() && db.now().Sub(t) <= max
}

// credit is the attribution a database's licence asks for. A database this
// package can't credit is not used.
func credit(m maxminddb.Metadata) (line, url string, err error) {
	month := m.BuildTime().UTC().Format("January 2006")
	switch {
	case strings.HasPrefix(m.DatabaseType, "DBIP-"):
		// CC BY 4.0. DB-IP asks for this text, linked to db-ip.com, on any
		// page that shows results from the database.
		return "IP Geolocation by DB-IP, " + month, "https://db-ip.com", nil
	}
	return "", "", fmt.Errorf("database type %q has no known credit line", m.DatabaseType)
}

// The records as DB-IP Lite lays them out (the same layout GeoLite2 uses).
type cityRecord struct {
	City struct {
		Names map[string]string `maxminddb:"names"`
	} `maxminddb:"city"`
	Country struct {
		ISOCode string            `maxminddb:"iso_code"`
		Names   map[string]string `maxminddb:"names"`
	} `maxminddb:"country"`
	Subdivisions []struct {
		Names map[string]string `maxminddb:"names"`
	} `maxminddb:"subdivisions"`
	Location struct {
		Latitude       *float64 `maxminddb:"latitude"`
		Longitude      *float64 `maxminddb:"longitude"`
		AccuracyRadius uint16   `maxminddb:"accuracy_radius"`
	} `maxminddb:"location"`
}

type asnRecord struct {
	Number uint   `maxminddb:"autonomous_system_number"`
	Org    string `maxminddb:"autonomous_system_organization"`
}

// Lookup returns what addr gives away. It reads memory only, except for the
// reverse DNS question, which gets RDNSTimeout and is then dropped: Lookup
// never takes longer than that.
func (db *DB) Lookup(ctx context.Context, addr netip.Addr) Result {
	addr = addr.Unmap().WithZone("")
	if db == nil || !addr.IsValid() {
		return Result{}
	}
	// Ask first, so the answer has the whole of the local work to arrive in.
	name := db.reverse(ctx, addr)
	res := db.local(addr)
	res.RDNS = <-name
	return res
}

// local is the part of Lookup that never leaves this machine. The trace and
// the DNS provider line use it for addresses that are not the visitor's, so
// it must not ask anyone anything: no reverse DNS, no socket.
func (db *DB) local(addr netip.Addr) (res Result) {
	addr = addr.Unmap().WithZone("")
	if db == nil || !addr.IsValid() {
		return res
	}
	// A damaged database is caught by its hash at start. If one gets past
	// that and the reader trips over it, the answer is nothing, not a crash.
	defer func() {
		if recover() != nil {
			res = Result{}
		}
	}()
	if db.city != nil && db.fresh(db.cityBuilt, MaxDatabaseAge) {
		var rec cityRecord
		if r := db.city.Lookup(addr); r.Found() && r.Decode(&rec) == nil {
			res.City = clean(rec.City.Names["en"])
			if len(rec.Subdivisions) > 0 {
				res.Region = clean(rec.Subdivisions[0].Names["en"])
			}
			res.Country = clean(rec.Country.ISOCode)
			res.CountryName = clean(rec.Country.Names["en"])
			if lat, lon := rec.Location.Latitude, rec.Location.Longitude; lat != nil && lon != nil &&
				*lat >= -90 && *lat <= 90 && *lon >= -180 && *lon <= 180 {
				res.Lat, res.Lon, res.HasPosition = *lat, *lon, true
				res.RadiusKm = float64(rec.Location.AccuracyRadius)
			}
			if res.City != "" || res.Country != "" || res.HasPosition {
				res.Source, res.SourceURL = db.source, db.sourceURL
			}
		}
	}
	if db.asn != nil && db.fresh(db.asnBuilt, MaxDatabaseAge) {
		var rec asnRecord
		if r := db.asn.Lookup(addr); r.Found() && r.Decode(&rec) == nil && rec.Number != 0 {
			res.ASN = rec.Number
			res.Owner = clean(rec.Org)
			res.Kind = kindOf(rec.Number, res.Owner)
			// The owner and its number are DB-IP's data too. They carry the
			// credit even when the city database had nothing.
			if res.Source == "" {
				res.Source, res.SourceURL = db.asnSource, db.asnSourceURL
			}
		}
	}
	if db.tor != nil && db.fresh(db.listsFrom, MaxTorAge) {
		t := db.tor.contains(addr)
		res.Tor = &t
	}
	if db.fresh(db.listsFrom, MaxListAge) {
		res.VPN = db.vpn.contains(addr)
		res.Proxy = db.proxy.contains(addr)
		res.Datacenter = db.datacenter.contains(addr)
	}
	// A hosting network from the hand-checked table counts as a datacenter.
	// One that only has a hosting word in its name does not: that kind is a
	// guess, and this flag is sent as a fact.
	if res.ASN != 0 && knownKinds[res.ASN] == KindHosting {
		res.Datacenter = true
	}
	return res
}

// Locate names the network that owns addr and the city it is in, from the
// files on this machine and nothing else. It is what the trace calls for
// each hop. The owner is left out when its kind is unknown: a name the
// rules can't place may be a person's.
func (db *DB) Locate(addr netip.Addr) (owner, city string) {
	res := db.local(addr)
	if res.Kind != "" && res.Kind != KindUnknown {
		owner = res.Owner
	}
	return owner, res.City
}

// ASN names the network addr is announced from, for the DNS provider line.
// Like Locate it reads memory only and hides an owner of unknown kind.
func (db *DB) ASN(addr netip.Addr) (asn uint32, owner string, ok bool) {
	res := db.local(addr)
	if res.ASN == 0 || res.ASN > 1<<32-1 {
		return 0, "", false
	}
	if res.Kind != KindUnknown {
		owner = res.Owner
	}
	return uint32(res.ASN), owner, true
}

// HasASN is true when the ASN database is loaded.
func (db *DB) HasASN() bool { return db != nil && db.asn != nil }

// clean keeps a database string printable and short. The page escapes what
// it shows. This is the second lock on the same door.
func clean(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == '<' || r == '>' {
			return -1
		}
		return r
	}, strings.TrimSpace(s))
	if len(s) > 120 {
		return ""
	}
	return s
}
