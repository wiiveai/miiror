package readout

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/wiiveai/miiror/edge/tcpfp"
)

func contract(t *testing.T) *jsonschema.Schema {
	t.Helper()
	s, err := jsonschema.NewCompiler().Compile("../../contract/readout.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func fits(t *testing.T, out *Readout) (string, error) {
	t.Helper()
	body, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	return string(body), contract(t).Validate(doc)
}

// Every shape of tcp the edge can send fits the contract, 0 hops is sent
// and not dropped as empty, and values the edge would never send don't fit.
func TestTCPFitsContract(t *testing.T) {
	hops := func(n int) *int { return &n }
	for _, tc := range []struct {
		tcp  *tcpfp.Readout
		want string
	}{
		{&tcpfp.Readout{OS: tcpfp.Apple, Hops: hops(9), RTTMs: 38.5, DistanceKm: 2600}, `"tcp":{"os":"macOS or iOS","hops":9,"rttMs":38.5,"distanceKm":2600}}`},
		{&tcpfp.Readout{OS: tcpfp.Linux, Hops: hops(0)}, `"tcp":{"os":"Linux","hops":0}`},
		{&tcpfp.Readout{Hops: hops(12)}, `"tcp":{"hops":12}`},
		{&tcpfp.Readout{RTTMs: 0.04, DistanceKm: 3}, `"tcp":{"rttMs":0.04,"distanceKm":3}`},
	} {
		out := &Readout{V: 1, LogTTLHours: 24, TCP: tc.tcp}
		body, err := fits(t, out)
		if err != nil {
			t.Errorf("%s breaks the contract: %v", body, err)
		}
		if !bytes.Contains([]byte(body), []byte(tc.want)) {
			t.Errorf("got %s, want it to hold %s", body, tc.want)
		}
	}
	if body, err := fits(t, &Readout{V: 1, TCP: &tcpfp.Readout{Hops: hops(-1)}}); err == nil {
		t.Errorf("the contract took negative hops: %s", body)
	}
}

// With no capture (no CAP_NET_RAW) the handler leaves tcp out entirely.
func TestNoCaptureNoTCP(t *testing.T) {
	w := httptest.NewRecorder()
	r := httptest.NewRequest("GET", "https://miiror.com/api/readout", nil)
	r.RemoteAddr = "203.0.113.5:4000"
	Handler{LogTTLHours: 24}.ServeHTTP(w, r)
	var m map[string]any
	if err := json.Unmarshal(w.Body.Bytes(), &m); err != nil {
		t.Fatal(err)
	}
	if _, ok := m["tcp"]; ok || m["v"] != 1.0 {
		t.Errorf("readout = %s, want v 1 and no tcp", w.Body)
	}
}
