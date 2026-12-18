package readout

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"testing"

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
	return geo.Open(dir, false)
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
	sameJSON(t, "network", out["network"], `{"asn":64497,"owner":"Example Hosting LLC","kind":"hosting"}`)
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

	// An owner and no place: geo is left out whole.
	out, _ = serve(t, db, "192.0.2.130:40000")
	if _, ok := out["geo"]; ok {
		t.Errorf("geo for an address the city database doesn't know: %v", out["geo"])
	}
	sameJSON(t, "network", out["network"], `{"asn":64499,"owner":"Example Motors, Inc.","kind":"company"}`)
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
