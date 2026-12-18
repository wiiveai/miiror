package mmdbtest

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"time"
)

// FixtureEpoch is the build time written into both fixture databases.
var FixtureEpoch = uint64(time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC).Unix())

func names(en string) map[string]any { return map[string]any{"names": map[string]any{"en": en}} }

func place(city, region, iso, country string, lat, lon float64) map[string]any {
	rec := map[string]any{
		"country": map[string]any{"iso_code": iso, "names": map[string]any{"en": country}},
	}
	if city != "" {
		rec["city"] = names(city)
		rec["subdivisions"] = []any{names(region)}
		rec["location"] = map[string]any{"latitude": lat, "longitude": lon}
	}
	return rec
}

// City is a database shaped like DB-IP's "IP to City Lite". Like the real
// one it has no accuracy radius.
func City() *DB {
	d := &DB{Type: "DBIP-City-Lite", BuildEpoch: FixtureEpoch}
	d.Insert("203.0.113.0/24", place("Zurich", "Zurich", "CH", "Switzerland", 47.3769, 8.5417))
	d.Insert("198.51.100.0/24", place("Ashburn", "Virginia", "US", "United States", 39.0438, -77.4874))
	d.Insert("192.0.2.0/25", place("", "", "JP", "Japan", 0, 0)) // a row that knows the country only
	d.Insert("2001:db8:1000::/36", place("Lisbon", "Lisbon", "PT", "Portugal", 38.7223, -9.1393))
	return d
}

func owner(asn int, org string) map[string]any {
	return map[string]any{"autonomous_system_number": asn, "autonomous_system_organization": org}
}

// ASN is a database shaped like DB-IP's "IP to ASN Lite". The numbers are
// from the range kept for documentation, AS64496 to AS64511.
func ASN() *DB {
	d := &DB{Type: "DBIP-ASN-Lite (compat=GeoLite2-ASN)", BuildEpoch: FixtureEpoch}
	d.Insert("203.0.113.0/24", owner(64496, "Example Broadband Ltd"))
	d.Insert("198.51.100.0/24", owner(64497, "Example Hosting LLC"))
	d.Insert("192.0.2.0/25", owner(64498, "Example Mobile S.A."))
	d.Insert("192.0.2.128/25", owner(64499, "Example Motors, Inc."))
	d.Insert("2001:db8:1000::/36", owner(64500, "University of Example"))
	d.Insert("2001:db8:2000::/36", owner(64501, "Example"))
	return d
}

// Lists are the 4 range files, by file name.
var Lists = map[string]string{
	"tor.txt":        "# one exit\n192.0.2.77\n",
	"vpn.txt":        "198.51.100.64/26\n2001:db8:1000:beef::/64\n",
	"proxy.txt":      "203.0.113.128/25\n",
	"datacenter.txt": "198.51.100.0/25\n2001:db8:2000::/40\n",
}

// FixtureDay is the day the fixture's _meta.json says the refresh job ran,
// and FixtureNow is a clock a little later that day. Tests open the fixture
// with that clock, so they don't start failing when the fixture grows old.
const FixtureDay = "2026-12-18"

func FixtureNow() time.Time { return time.Date(2026, 12, 18, 9, 0, 0, 0, time.UTC) }

// WriteDir fills dir the way jobs/geo-refresh does: 2 databases and 4
// lists, under the names edge/geo opens, and the _meta.json that carries
// the day and every file's SHA-256.
func WriteDir(dir string) error {
	files := map[string][]byte{
		"dbip-city-lite.mmdb": City().Bytes(),
		"dbip-asn-lite.mmdb":  ASN().Bytes(),
	}
	for name, text := range Lists {
		files[name] = []byte(text)
	}
	for name, b := range files {
		if err := os.WriteFile(filepath.Join(dir, name), b, 0o644); err != nil {
			return err
		}
	}
	return WriteMeta(dir, FixtureDay)
}

// WriteMeta writes _meta.json for the files that are in dir now, as if the
// refresh job had run on day.
func WriteMeta(dir, day string) error {
	type sum struct {
		SHA256 string `json:"sha256"`
	}
	m := struct {
		Generated string         `json:"generated"`
		Databases map[string]sum `json:"databases"`
		Lists     map[string]sum `json:"lists"`
	}{day, map[string]sum{}, map[string]sum{}}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		b, err := os.ReadFile(filepath.Join(dir, e.Name()))
		if err != nil {
			return err
		}
		h := sha256.Sum256(b)
		switch filepath.Ext(e.Name()) {
		case ".mmdb":
			m.Databases[e.Name()] = sum{hex.EncodeToString(h[:])}
		case ".txt":
			m.Lists[e.Name()] = sum{hex.EncodeToString(h[:])}
		}
	}
	b, _ := json.Marshal(m)
	return os.WriteFile(filepath.Join(dir, "_meta.json"), b, 0o644)
}
