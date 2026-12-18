package readout

import (
	"bytes"
	"context"
	"net/http/httptest"
	"net/netip"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/wiiveai/miiror/edge/trace"
)

type fixedRoute []trace.Probe

func (f fixedRoute) Trace(context.Context, netip.Addr) ([]trace.Probe, error) { return f, nil }

func contractCheck(t *testing.T, body []byte) error {
	t.Helper()
	s, err := jsonschema.NewCompiler().Compile("../../contract/readout.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(body))
	if err != nil {
		t.Fatalf("not JSON: %v\n%s", err, body)
	}
	return s.Validate(doc)
}

// What GET /api/trace returns is the contract's route field, full or bare.
func TestRouteMatchesContract(t *testing.T) {
	for name, probes := range map[string]fixedRoute{
		"reached": {
			{TTL: 1, Addr: netip.MustParseAddr("192.0.2.1"), RTT: 900 * time.Microsecond},
			{TTL: 3, Addr: netip.MustParseAddr("2001:db8:1:2::3"), RTT: 4 * time.Millisecond},
			{TTL: 4, You: true, RTT: 9 * time.Millisecond},
		},
		"not reached": {{TTL: 2, Addr: netip.MustParseAddr("192.0.2.1")}},
		"nothing":     nil,
	} {
		h := &trace.Handler{Tracer: probes, Limiter: trace.NewLimiter(), Locate: func(netip.Addr) (string, string) {
			return "Example Net", "Dallas"
		}}
		r := httptest.NewRequest("GET", "https://miiror.com/api/trace", nil)
		r.RemoteAddr = "203.0.113.77:50000"
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != 200 {
			t.Fatalf("%s: status %d", name, w.Code)
		}
		if err := contractCheck(t, w.Body.Bytes()); err != nil {
			t.Errorf("%s: route breaks the contract: %v\n%s", name, err, w.Body)
		}
	}
}

// The contract itself refuses an address on the "you" hop, and anything
// it doesn't name.
func TestContractRefusesAddressOnYou(t *testing.T) {
	for _, body := range []string{
		`{"v":1,"ms":1,"route":{"reached":true,"hops":[{"n":2,"you":true,"addrMasked":"203.0.113.x"}]}}`,
		`{"v":1,"ms":1,"route":{"hops":[{"n":1,"addr":"203.0.113.77"}]}}`,
		`{"v":1,"ms":1,"route":{"hops":[{"n":1,"you":false}]}}`,
	} {
		if contractCheck(t, []byte(body)) == nil {
			t.Errorf("the contract accepts %s", body)
		}
	}
}

// Hops are masked exactly as the readout masks the visitor.
func TestRouteMaskIsTheReadoutMask(t *testing.T) {
	for _, a := range []string{"203.0.113.77", "::ffff:203.0.113.77", "2001:db8:1234:5678:9abc:def0:1234:5678", "2001:db8::1"} {
		if got, want := trace.Mask(netip.MustParseAddr(a)), maskAddr(a).Masked; got != want {
			t.Errorf("%s: trace masks to %s, readout to %s", a, got, want)
		}
	}
}
