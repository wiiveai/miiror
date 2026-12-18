package server

import (
	"crypto/ecdsa"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/wiiveai/miiror/edge/reqlog"
)

// The page hashes tls.ja4 into the device ID. A resumed handshake carries a
// pre_shared_key extension a first one doesn't, so with session tickets on,
// the same browser would get 2 values of tls.ja4 and 2 device IDs. This
// connects 2 times with a client that keeps tickets, through the settings
// the edge really serves with, and wants one ja4 and no resumption.
func TestJA4IsTheSameOnAReturnVisit(t *testing.T) {
	dir := t.TempDir()
	cert := selfSigned(t)
	keyDER, err := x509.MarshalECPrivateKey(cert.PrivateKey.(*ecdsa.PrivateKey))
	if err != nil {
		t.Fatal(err)
	}
	certFile, keyFile := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	os.WriteFile(certFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}), 0o600)
	os.WriteFile(keyFile, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER}), 0o600)

	cfg, _, err := tlsConfig(Config{CertFile: certFile, KeyFile: keyFile})
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.SessionTicketsDisabled {
		t.Error("the edge hands out session tickets")
	}

	lg, err := reqlog.Open(filepath.Join(dir, "requests.log"), time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	srv := HTTPS(Handler(Config{LogTTLHours: 24}, lg))
	go srv.Serve(Listen(ln, cfg))
	t.Cleanup(func() { srv.Close(); lg.Close() })

	// One ticket cache across both connections, and no keep-alive, so the
	// second request is a new handshake that would resume if it could.
	c := &http.Client{Timeout: 10 * time.Second, Transport: &http.Transport{
		DisableKeepAlives: true,
		ForceAttemptHTTP2: true,
		TLSClientConfig: &tls.Config{
			InsecureSkipVerify: true, // self-signed test certificate
			ClientSessionCache: tls.NewLRUClientSessionCache(4),
		},
	}}
	var seen []string
	for i := 0; i < 2; i++ {
		res, body := get(t, c, "https://"+ln.Addr().String()+"/api/readout", nil)
		if res.TLS == nil || res.TLS.DidResume {
			t.Fatalf("connection %d resumed a session", i+1)
		}
		seen = append(seen, field(t, validate(t, body), "tls.ja4").(string))
	}
	if seen[0] != seen[1] {
		t.Errorf("tls.ja4 changed between 2 visits from one client: %s then %s", seen[0], seen[1])
	}
}
