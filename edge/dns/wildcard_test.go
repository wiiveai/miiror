package dns

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"golang.org/x/net/dns/dnsmessage"
)

// fakeCA is just enough of an ACME server to order one certificate with
// dns-01. It checks the challenge the way a CA does: by asking the DNS
// server for the TXT record.
type fakeCA struct {
	t      *testing.T
	dns    *fixture
	srv    *httptest.Server
	key    *ecdsa.PrivateKey
	valid  atomic.Bool
	orders atomic.Int64
	csr    *x509.CertificateRequest
}

func (ca *fakeCA) payload(r *http.Request, v any) {
	var jws struct{ Payload string }
	body, _ := io.ReadAll(r.Body)
	json.Unmarshal(body, &jws)
	raw, _ := base64.RawURLEncoding.DecodeString(jws.Payload)
	if v != nil && len(raw) > 0 {
		json.Unmarshal(raw, v)
	}
}

func newFakeCA(t *testing.T, f *fixture) *fakeCA {
	ca := &fakeCA{t: t, dns: f}
	ca.key, _ = ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	reply := func(w http.ResponseWriter, code int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(code)
		json.NewEncoder(w).Encode(v)
	}
	mux := http.NewServeMux()
	u := func(p string) string { return ca.srv.URL + p }
	order := func(status string) map[string]any {
		return map[string]any{
			"status":         status,
			"identifiers":    []map[string]string{{"type": "dns", "value": "*.d.miiror.com"}},
			"authorizations": []string{u("/authz")},
			"finalize":       u("/finalize"),
			"certificate":    u("/cert"),
		}
	}
	mux.HandleFunc("/dir", func(w http.ResponseWriter, r *http.Request) {
		reply(w, 200, map[string]string{"newNonce": u("/nonce"), "newAccount": u("/acct"), "newOrder": u("/order")})
	})
	mux.HandleFunc("/nonce", func(w http.ResponseWriter, r *http.Request) {})
	mux.HandleFunc("/acct", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Location", u("/acct/1"))
		reply(w, 201, map[string]string{"status": "valid"})
	})
	mux.HandleFunc("/order", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ Identifiers []struct{ Value string } }
		ca.payload(r, &req)
		if len(req.Identifiers) == 1 && req.Identifiers[0].Value == "*.d.miiror.com" {
			ca.orders.Add(1)
		}
		w.Header().Set("Location", u("/order/1"))
		reply(w, 201, order("pending"))
	})
	mux.HandleFunc("/order/1", func(w http.ResponseWriter, r *http.Request) {
		if ca.valid.Load() {
			reply(w, 200, order("ready"))
		} else {
			reply(w, 200, order("pending"))
		}
	})
	mux.HandleFunc("/authz", func(w http.ResponseWriter, r *http.Request) {
		status := "pending"
		if ca.valid.Load() {
			status = "valid"
		}
		reply(w, 200, map[string]any{
			"status":     status,
			"identifier": map[string]string{"type": "dns", "value": "d.miiror.com"},
			"wildcard":   true,
			"challenges": []map[string]string{
				{"type": "http-01", "url": u("/nope"), "token": "tok-http", "status": "pending"},
				{"type": "dns-01", "url": u("/chal"), "token": "tok-dns", "status": "pending"},
			},
		})
	})
	mux.HandleFunc("/chal", func(w http.ResponseWriter, r *http.Request) {
		m, _ := exchange(t, "udp", f.addr, query("_acme-challenge.d.miiror.com.", dnsmessage.TypeTXT, true))
		// The record is base64url of a SHA-256: 43 characters.
		if len(m.Answers) == 1 && len(m.Answers[0].Body.(*dnsmessage.TXTResource).TXT[0]) == 43 {
			ca.valid.Store(true)
		} else {
			t.Errorf("the CA found no challenge record: %+v", m.Answers)
		}
		reply(w, 200, map[string]string{"type": "dns-01", "url": u("/chal"), "token": "tok-dns", "status": "processing"})
	})
	mux.HandleFunc("/finalize", func(w http.ResponseWriter, r *http.Request) {
		var req struct{ CSR string }
		ca.payload(r, &req)
		der, _ := base64.RawURLEncoding.DecodeString(req.CSR)
		csr, err := x509.ParseCertificateRequest(der)
		if err != nil || !ca.valid.Load() {
			t.Errorf("finalize: csr %v, authorized %v", err, ca.valid.Load())
			reply(w, 403, map[string]string{"type": "urn:ietf:params:acme:error:unauthorized"})
			return
		}
		ca.csr = csr
		w.Header().Set("Location", u("/order/1"))
		reply(w, 200, order("valid"))
	})
	mux.HandleFunc("/cert", func(w http.ResponseWriter, r *http.Request) {
		now := time.Now()
		tmpl := &x509.Certificate{
			SerialNumber: big.NewInt(now.UnixNano()),
			Subject:      pkix.Name{CommonName: "fake CA"},
			DNSNames:     ca.csr.DNSNames,
			NotBefore:    now.Add(-time.Minute), NotAfter: now.Add(90 * 24 * time.Hour),
		}
		der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, ca.csr.PublicKey, ca.key)
		if err != nil {
			t.Error(err)
		}
		w.Header().Set("Content-Type", "application/pem-certificate-chain")
		pem.Encode(w, &pem.Block{Type: "CERTIFICATE", Bytes: der})
	})
	ca.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Replay-Nonce", "nonce")
		mux.ServeHTTP(w, r)
	}))
	t.Cleanup(ca.srv.Close)
	return ca
}

func TestWildcardCertificateOverDNS01(t *testing.T) {
	f := start(t, nil)
	ca := newFakeCA(t, f)
	dir := t.TempDir()
	w := &Wildcard{Server: f.Server, DirectoryURL: ca.srv.URL + "/dir", CacheDir: dir}
	if w.Certificate("abc.d.miiror.com") != nil {
		t.Fatal("a certificate before one was ordered")
	}
	if err := w.Obtain(context.Background()); err != nil {
		t.Fatal(err)
	}
	cert := w.Certificate("ABC.d.miiror.com")
	if cert == nil || cert.Leaf == nil || cert.Leaf.VerifyHostname("abc.d.miiror.com") != nil {
		t.Fatalf("certificate = %+v", cert)
	}
	// It is for one-time names only.
	for _, name := range []string{"miiror.com", "d.miiror.com", "a.b.d.miiror.com", "abc.d.miiror.com.example.org", ""} {
		if w.Certificate(name) != nil {
			t.Errorf("certificate offered for %q", name)
		}
	}
	// The challenge record is taken down afterwards.
	if m := ask(t, f, "udp", "_acme-challenge.d.miiror.com.", dnsmessage.TypeTXT); len(m.Answers) != 0 {
		t.Errorf("challenge record left behind: %+v", m.Answers)
	}

	// A restart finds it in the cache and orders nothing.
	again := &Wildcard{Server: f.Server, DirectoryURL: ca.srv.URL + "/dir", CacheDir: dir}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { again.Run(ctx); close(done) }()
	deadline := time.Now().Add(5 * time.Second)
	for again.Certificate("abc.d.miiror.com") == nil && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	<-done
	if again.Certificate("abc.d.miiror.com") == nil {
		t.Fatal("the cached certificate was not loaded")
	}
	if n := ca.orders.Load(); n != 1 {
		t.Fatalf("%d orders, want 1", n)
	}
	if again.due(time.Now()) || !again.due(time.Now().Add(61*24*time.Hour)) {
		t.Error("renewal is not due in the last third of the certificate's life")
	}
}
