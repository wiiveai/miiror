package server

import (
	"crypto/tls"
	"net"
	"testing"

	"github.com/wiiveai/miiror/edge/tcpfp"
)

// serveWith runs the stack the way Run does, over a listener the sniffer
// has wrapped. A nil sniffer is the edge without CAP_NET_RAW.
func serveWith(t *testing.T, ln net.Listener, sniff *tcpfp.Sniffer) string {
	t.Helper()
	cfg := &tls.Config{Certificates: []tls.Certificate{selfSigned(t)}, NextProtos: []string{"h2", "http/1.1"}}
	srv := HTTPS(Handler(Config{StaticDir: t.TempDir(), LogTTLHours: 24, TCP: sniff}, nil))
	go srv.Serve(Listen(sniff.Listener(ln), cfg))
	t.Cleanup(func() { srv.Close() })
	return "https://" + ln.Addr().String() + "/api/readout"
}

// Without the capability the edge still serves, and says nothing of tcp.
func TestReadoutWithoutCapture(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	res, body := get(t, client(true), serveWith(t, ln, nil), nil)
	m := validate(t, body)
	if _, ok := m["tcp"]; ok || res.StatusCode != 200 {
		t.Errorf("status %d, readout %s, want 200 and no tcp", res.StatusCode, body)
	}
}

// With it, a visitor on this machine is read as Linux, 0 hops away, over
// both protocols and through the TLS wrapper. Skipped where the test may
// not open a packet socket.
func TestReadoutTCP(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	sniff, err := tcpfp.Start(ln.Addr())
	if err != nil {
		ln.Close()
		t.Skipf("no packet socket here: %v", err)
	}
	t.Cleanup(func() { sniff.Close() })
	url := serveWith(t, ln, sniff)
	for _, h2 := range []bool{true, false} {
		c := client(h2)
		// The second request reuses the connection: the answer has to last
		// as long as the connection does.
		for i := 0; i < 2; i++ {
			_, body := get(t, c, url, nil)
			m := validate(t, body)
			if got := field(t, m, "tcp.os"); got != "Linux" {
				t.Errorf("h2=%v: tcp.os = %v, want Linux", h2, got)
			}
			if got := m["tcp"].(map[string]any)["hops"]; got != 0.0 {
				t.Errorf("h2=%v: tcp.hops = %v, want 0", h2, got)
			}
			if got := field(t, m, "tcp.rttMs").(float64); got <= 0 || got > 1000 {
				t.Errorf("h2=%v: tcp.rttMs = %v", h2, got)
			}
			field(t, m, "tcp.distanceKm")
		}
	}
}
