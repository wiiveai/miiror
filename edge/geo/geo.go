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
// A file that is missing or broken is skipped and its fields are left out.
// The edge still starts.
package geo

import (
	"context"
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

	// Tor is nil when no exit list is loaded. The Tor Project lists every
	// exit, so false means "not Tor".
	Tor *bool
	// The other three are true when the address is on a loaded list. False
	// means "not on a list", never "not a VPN": most VPNs publish nothing.
	VPN        bool
	Proxy      bool
	Datacenter bool
}

// DB holds the loaded files. A nil *DB is valid and knows nothing.
type DB struct {
	city, asn         *maxminddb.Reader
	source, sourceURL string
	tor, vpn, proxy   *ranges
	datacenter        *ranges
	rdns              lookupAddrFunc // nil: reverse DNS is off
	rdnsTimeout       time.Duration
}

// Open loads whatever dir holds. dir may be empty: then nothing is loaded.
// reverseDNS turns the PTR lookup on. Problems are logged by file name and
// are never fatal.
func Open(dir string, reverseDNS bool) *DB {
	db := &DB{rdnsTimeout: RDNSTimeout}
	if reverseDNS {
		db.rdns = systemLookupAddr
	}
	if dir == "" {
		return db
	}
	var err error
	if db.city, err = openMMDB(filepath.Join(dir, CityFile)); err != nil {
		log.Printf("geo: no city lookup: %v", err)
	} else if db.source, db.sourceURL, err = credit(db.city.Metadata); err != nil {
		// No credit line, no data: the licence needs one on the page.
		log.Printf("geo: no city lookup: %s: %v", CityFile, err)
		db.city = nil
	}
	if db.asn, err = openMMDB(filepath.Join(dir, ASNFile)); err != nil {
		log.Printf("geo: no network owner lookup: %v", err)
	} else if _, _, err = credit(db.asn.Metadata); err != nil {
		log.Printf("geo: no network owner lookup: %s: %v", ASNFile, err)
		db.asn = nil
	}
	for _, l := range []struct {
		set  **ranges
		file string
	}{{&db.tor, TorFile}, {&db.vpn, VPNFile}, {&db.proxy, ProxyFile}, {&db.datacenter, DatacenterFile}} {
		if *l.set, err = loadRanges(filepath.Join(dir, l.file)); err != nil {
			log.Printf("geo: no %s list: %v", strings.TrimSuffix(l.file, ".txt"), err)
		}
	}
	log.Printf("geo: loaded from %s: city=%t asn=%t tor=%d vpn=%d proxy=%d datacenter=%d ranges, reverse DNS %t",
		dir, db.city != nil, db.asn != nil, db.tor.len(), db.vpn.len(), db.proxy.len(), db.datacenter.len(), reverseDNS)
	return db
}

// The databases are read into memory whole rather than mapped. A deploy
// replaces the files while the edge that is live still uses them, and a
// mapped file that shrinks takes the process down with it.
func openMMDB(path string) (*maxminddb.Reader, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	r, err := maxminddb.OpenBytes(b)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	return r, nil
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
	case strings.HasPrefix(m.DatabaseType, "GeoLite2-"):
		return "This product includes GeoLite2 data created by MaxMind, " + month, "https://www.maxmind.com", nil
	}
	return "", "", fmt.Errorf("database type %q has no known credit line", m.DatabaseType)
}

// The records as DB-IP Lite and GeoLite2 both lay them out.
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
	var res Result
	addr = addr.Unmap().WithZone("")
	if db == nil || !addr.IsValid() {
		return res
	}
	// Ask first, so the answer has the whole of the local work to arrive in.
	name := db.reverse(ctx, addr)

	if db.city != nil {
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
	if db.asn != nil {
		var rec asnRecord
		if r := db.asn.Lookup(addr); r.Found() && r.Decode(&rec) == nil && rec.Number != 0 {
			res.ASN = rec.Number
			res.Owner = clean(rec.Org)
			res.Kind = kindOf(rec.Number, res.Owner)
		}
	}
	if db.tor != nil {
		t := db.tor.contains(addr)
		res.Tor = &t
	}
	res.VPN = db.vpn.contains(addr)
	res.Proxy = db.proxy.contains(addr)
	res.Datacenter = db.datacenter.contains(addr) || res.Kind == KindHosting

	res.RDNS = <-name
	return res
}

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
