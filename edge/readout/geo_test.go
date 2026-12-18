package readout

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/wiiveai/miiror/edge/geo"
	"github.com/wiiveai/miiror/edge/geo/mmdbtest"
)

// serve answers one readout for a visitor at remote and checks it against
// the contract.
func serve(t *testing.T, db *geo.DB, remote string) (map[string]any, string) {
	t.Helper()
	r := httptest.NewRequest("GET", "https://miiror.com/api/readout", nil)
	r.RemoteAddr = remote
	w := httptest.NewRecorder()
	Handler{LogTTLHours: 24, Geo: db}.ServeHTTP(w, r)
	body := w.Body.String()

	schema, err := jsonschema.NewCompiler().Compile("../../contract/readout.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.Validate(doc); err != nil {
		t.Fatalf("the readout breaks the contract: %v\n%s", err, body)
	}
	var out map[string]any
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	return out, body
}

func fixtureDB(t *testing.T) *geo.DB {
	t.Helper()
	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	return geo.OpenAt(dir, false, mmdbtest.FixtureNow)
}

func sameJSON(t *testing.T, what string, got any, want string) {
	t.Helper()
	g, _ := json.Marshal(got)
	var w any
	if err := json.Unmarshal([]byte(want), &w); err != nil {
		t.Fatal(err)
	}
	wb, _ := json.Marshal(w)
	if !bytes.Equal(g, wb) {
		t.Errorf("%s\n got  %s\n want %s", what, g, wb)
	}
}

// geo, network and anonymizer, as the contract spells them, including the
// new geo.sourceUrl.
func TestGeoInReadout(t *testing.T) {
	db := fixtureDB(t)

	out, _ := serve(t, db, "198.51.100.70:40000")
	sameJSON(t, "geo", out["geo"], `{"city":"Ashburn","region":"Virginia","country":"US","lat":39.0438,"lon":-77.4874,
		"source":"IP Geolocation by DB-IP, December 2026","sourceUrl":"https://db-ip.com"}`)
	sameJSON(t, "network", out["network"], `{"asn":64497,"kind":"hosting"}`)
	sameJSON(t, "anonymizer", out["anonymizer"], `{"vpn":true,"tor":false,"datacenter":true}`)

	out, _ = serve(t, db, "[2001:db8:1000::1]:40000")
	sameJSON(t, "geo", out["geo"], `{"city":"Lisbon","region":"Lisbon","country":"PT","lat":38.7223,"lon":-9.1393,
		"source":"IP Geolocation by DB-IP, December 2026","sourceUrl":"https://db-ip.com"}`)
	sameJSON(t, "network", out["network"], `{"asn":64500,"owner":"University of Example","kind":"university"}`)
	sameJSON(t, "anonymizer", out["anonymizer"], `{"tor":false}`)

	// A Tor exit where the database knows the country only: no city, and
	// no lat or lon rather than 0, 0.
	out, _ = serve(t, db, "192.0.2.77:40000")
	sameJSON(t, "geo", out["geo"], `{"country":"JP","source":"IP Geolocation by DB-IP, December 2026","sourceUrl":"https://db-ip.com"}`)
	sameJSON(t, "anonymizer", out["anonymizer"], `{"tor":true}`)

	// An owner and no place: geo carries the credit and nothing else,
	// because the owner's name is the dataset's too.
	out, _ = serve(t, db, "192.0.2.130:40000")
	sameJSON(t, "geo", out["geo"], `{"source":"IP Geolocation by DB-IP, December 2026","sourceUrl":"https://db-ip.com"}`)
	sameJSON(t, "network", out["network"], `{"asn":64499,"owner":"Example Motors, Inc.","kind":"company"}`)
}

// network.owner is the employer line. It is sent for a company or a
// university and for no other kind: not a home provider, not a phone
// network, not a hosting company, and not an owner the rules can't place,
// whose name may be a person's.
func TestOwnerOnlyForCompanyOrUniversity(t *testing.T) {
	db := fixtureDB(t)
	for remote, want := range map[string]string{
		"203.0.113.9:40000":        `{"asn":64496,"kind":"isp"}`,
		"198.51.100.200:40000":     `{"asn":64497,"kind":"hosting"}`,
		"192.0.2.77:40000":         `{"asn":64498,"kind":"mobile"}`,
		"[2001:db8:2000::7]:40000": `{"asn":64501,"kind":"unknown"}`,
		"192.0.2.130:40000":        `{"asn":64499,"owner":"Example Motors, Inc.","kind":"company"}`,
		"[2001:db8:1000::1]:40000": `{"asn":64500,"owner":"University of Example","kind":"university"}`,
	} {
		out, body := serve(t, db, remote)
		sameJSON(t, "network for "+remote, out["network"], want)
		kind := out["network"].(map[string]any)["kind"]
		if kind != "company" && kind != "university" && strings.Contains(body, "Example") {
			t.Errorf("%s: an owner's name is in the readout of a %s network: %s", remote, kind, body)
		}
		// The credit goes with any network answer.
		if g, _ := out["geo"].(map[string]any); g == nil || g["source"] == nil || g["sourceUrl"] != "https://db-ip.com" {
			t.Errorf("%s: network data with no credit line: %s", remote, body)
		}
	}
}

// The flags are sent when the data says yes, tor also when a fresh list
// says no, and otherwise not at all. No flag is ever false by default.
func TestFlagsLeftOutWhenTheDataCantSay(t *testing.T) {
	dir := t.TempDir()
	if err := mmdbtest.WriteDir(dir); err != nil {
		t.Fatal(err)
	}
	// On no list, lists fresh: only tor, which a fresh exit list can deny.
	out, _ := serve(t, geo.OpenAt(dir, false, mmdbtest.FixtureNow), "203.0.113.9:40000")
	sameJSON(t, "fresh lists", out["anonymizer"], `{"tor":false}`)
	// The same visitor 20 days on: the exit list is too old to deny Tor.
	later := func() time.Time { return mmdbtest.FixtureNow().Add(20 * 24 * time.Hour) }
	out, body := serve(t, geo.OpenAt(dir, false, later), "203.0.113.9:40000")
	if _, ok := out["anonymizer"]; ok {
		t.Errorf("an old exit list still answered: %s", body)
	}
	out, _ = serve(t, geo.OpenAt(dir, false, later), "203.0.113.200:40000")
	sameJSON(t, "old exit list, on the relay list", out["anonymizer"], `{"proxy":true}`)
	// No lists at all.
	for _, f := range []string{geo.TorFile, geo.VPNFile, geo.ProxyFile, geo.DatacenterFile} {
		os.Remove(filepath.Join(dir, f))
	}
	out, body = serve(t, geo.OpenAt(dir, false, mmdbtest.FixtureNow), "203.0.113.200:40000")
	if _, ok := out["anonymizer"]; ok {
		t.Errorf("no lists, and a flag was sent: %s", body)
	}
}

// A missing signal is hidden: with no files, or an address no file knows,
// none of the three objects is sent.
func TestGeoLeftOut(t *testing.T) {
	for name, db := range map[string]*geo.DB{"no database": nil, "empty directory": geo.Open(t.TempDir(), false)} {
		out, body := serve(t, db, "203.0.113.9:40000")
		for _, k := range []string{"geo", "network", "anonymizer"} {
			if _, ok := out[k]; ok {
				t.Errorf("%s: %s was sent: %s", name, k, body)
			}
		}
	}
	// The health check asks from localhost. It gets a readout and no lookups.
	out, body := serve(t, fixtureDB(t), "127.0.0.1:40000")
	if out["geo"] != nil || out["network"] != nil {
		t.Errorf("localhost: %s", body)
	}
}
