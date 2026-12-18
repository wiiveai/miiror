package server

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"golang.org/x/crypto/acme"

	"github.com/wiiveai/miiror/edge/reqlog"
)

func selfSigned(t *testing.T) tls.Certificate {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(1),
		Subject:      pkix.Name{CommonName: "edge.test"},
		NotBefore:    time.Now().Add(-time.Hour),
		NotAfter:     time.Now().Add(time.Hour),
		DNSNames:     []string{"edge.test"},
		IPAddresses:  []net.IP{net.ParseIP("127.0.0.1")},
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}
}

type edge struct {
	url     string
	logPath string
	dist    string
}

// start runs the real stack on a loopback port: peek listener, TLS, the
// HTTP server, the handler and a log file.
func start(t *testing.T) *edge {
	t.Helper()
	dir := t.TempDir()
	e := &edge{logPath: filepath.Join(dir, "requests.log"), dist: filepath.Join(dir, "dist")}
	os.MkdirAll(filepath.Join(e.dist, "assets"), 0o755)
	os.MkdirAll(filepath.Join(e.dist, "empty"), 0o755)
	os.WriteFile(filepath.Join(e.dist, "index.html"), []byte("<!doctype html><title>miiror</title>"), 0o644)
	os.WriteFile(filepath.Join(e.dist, "assets", "index-BfXk3a9d.js"), []byte("console.log(1)"), 0o644)
	os.WriteFile(filepath.Join(e.dist, "assets", "plain.js"), []byte("console.log(2)"), 0o644)
	os.WriteFile(filepath.Join(e.dist, ".env"), []byte("SECRET=1"), 0o644)
	os.WriteFile(filepath.Join(dir, "outside.txt"), []byte("outside"), 0o644)
	os.Symlink(filepath.Join(dir, "outside.txt"), filepath.Join(e.dist, "link.txt"))

	lg, err := reqlog.Open(e.logPath, 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cfg := &tls.Config{
		Certificates: []tls.Certificate{selfSigned(t)},
		MinVersion:   tls.VersionTLS12,
		NextProtos:   []string{"h2", "http/1.1"},
	}
	srv := HTTPS(Handler(Config{StaticDir: e.dist, LogTTLHours: 24}, lg))
	go srv.Serve(Listen(ln, cfg))
	t.Cleanup(func() { srv.Close(); lg.Close() })
	e.url = "https://" + ln.Addr().String()
	return e
}

func client(h2 bool) *http.Client {
	tr := &http.Transport{
		TLSClientConfig:   &tls.Config{InsecureSkipVerify: true}, // self-signed test certificate
		ForceAttemptHTTP2: h2,
	}
	if !h2 {
		tr.TLSClientConfig.NextProtos = []string{"http/1.1"}
		tr.TLSNextProto = map[string]func(string, *tls.Conn) http.RoundTripper{}
	}
	return &http.Client{Transport: tr, Timeout: 10 * time.Second}
}

func get(t *testing.T, c *http.Client, url string, hdr map[string]string) (*http.Response, []byte) {
	t.Helper()
	req, _ := http.NewRequest("GET", url, nil)
	for k, v := range hdr {
		req.Header.Set(k, v)
	}
	res, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, _ := io.ReadAll(res.Body)
	return res, body
}

func schema(t *testing.T) *jsonschema.Schema {
	t.Helper()
	s, err := jsonschema.NewCompiler().Compile("../../contract/readout.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func validate(t *testing.T, body []byte) map[string]any {
	t.Helper()
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(body))
	if err != nil {
		t.Fatalf("not JSON: %v\n%s", err, body)
	}
	if err := schema(t).Validate(doc); err != nil {
		t.Fatalf("readout breaks the contract: %v\n%s", err, body)
	}
	var m map[string]any
	json.Unmarshal(body, &m)
	return m
}

func field(t *testing.T, m map[string]any, path string) any {
	t.Helper()
	var cur any = m
	for _, k := range strings.Split(path, ".") {
		obj, ok := cur.(map[string]any)
		if !ok || obj[k] == nil {
			t.Fatalf("readout has no %s: %v", path, m)
		}
		cur = obj[k]
	}
	return cur
}

func TestReadoutOverHTTP2(t *testing.T) {
	e := start(t)
	res, body := get(t, client(true), e.url+"/api/readout", map[string]string{
		"User-Agent":         "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
		"Accept-Language":    "en-GB,en;q=0.9",
		"Sec-GPC":            "1",
		"Sec-CH-UA":          `"Chromium";v="131", "Not_A Brand";v="24"`,
		"Sec-CH-UA-Platform": `"Linux"`,
		"Referer":            "https://example.org/a",
	})
	if res.ProtoMajor != 2 {
		t.Fatalf("spoke %s, want HTTP/2", res.Proto)
	}
	if got := res.Header.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control = %q, want no-store", got)
	}
	m := validate(t, body)

	if got := field(t, m, "ip.masked"); got != "127.0.0.x" {
		t.Errorf("ip.masked = %v", got)
	}
	// Go's client: TLS 1.3, SNI absent for an IP, ALPN h2.
	if ja4 := field(t, m, "tls.ja4").(string); !strings.HasPrefix(ja4, "t13i") || !strings.Contains(ja4, "h2_") {
		t.Errorf("tls.ja4 = %s", ja4)
	}
	if got := field(t, m, "tls.claimed"); got != "Chrome" {
		t.Errorf("tls.claimed = %v", got)
	}
	// Go's client: SETTINGS starting with ENABLE_PUSH off, a window update,
	// no PRIORITY frames and the 4 request pseudo-headers.
	fp := field(t, m, "h2.fingerprint").(string)
	parts := strings.Split(fp, "|")
	if len(parts) != 4 || !strings.HasPrefix(parts[0], "2:0;") || parts[1] == "00" || parts[2] != "0" || len(parts[3]) != len("m,a,s,p") {
		t.Errorf("h2.fingerprint = %s", fp)
	}
	if got := field(t, m, "logTtlHours"); got != float64(24) {
		t.Errorf("logTtlHours = %v", got)
	}
	field(t, m, "ms")
	if got := field(t, m, "headers.languages").([]any); len(got) != 2 || got[0] != "en-GB" {
		t.Errorf("headers.languages = %v", got)
	}
	if field(t, m, "headers.gpc") != true || field(t, m, "headers.referrerHost") != "example.org" ||
		field(t, m, "headers.platform") != "Linux" || field(t, m, "headers.browser") != "Chromium 131" {
		t.Errorf("headers = %v", m["headers"])
	}
	// The handshake is Go's, which is no browser family: the edge doesn't
	// name one, and so doesn't say whether it matches the claim.
	tlsObj := m["tls"].(map[string]any)
	if _, ok := tlsObj["real"]; ok {
		t.Errorf("tls.real = %v for a Go client", tlsObj["real"])
	}
	if _, ok := tlsObj["match"]; ok {
		t.Errorf("tls.match set without tls.real")
	}
	// Fields the edge can't fill yet are absent, not empty.
	for _, k := range []string{"geo", "network", "anonymizer", "tcp", "dns"} {
		if _, ok := m[k]; ok {
			t.Errorf("readout has %s, which the edge can't know yet", k)
		}
	}
}

func TestReadoutOverHTTP1(t *testing.T) {
	e := start(t)
	res, body := get(t, client(false), e.url+"/api/readout", nil)
	if res.ProtoMajor != 1 {
		t.Fatalf("spoke %s, want HTTP/1.1", res.Proto)
	}
	m := validate(t, body)
	if _, ok := m["h2"]; ok {
		t.Errorf("h2 present on an HTTP/1.1 connection: %v", m["h2"])
	}
	if ja4 := field(t, m, "tls.ja4").(string); !strings.Contains(ja4, "h1_") {
		t.Errorf("tls.ja4 = %s, want ALPN h1", ja4)
	}
	res, _ = get(t, client(false), e.url+"/api/nope", nil)
	if res.StatusCode != 404 {
		t.Errorf("/api/nope = %d, want 404", res.StatusCode)
	}
}

// One line per connection, holding the address and the two handshake
// fingerprints. No path, no header, no user agent.
func TestRequestLog(t *testing.T) {
	e := start(t)
	c := client(true)
	hdr := map[string]string{"User-Agent": "secret-agent/1.0", "Referer": "https://example.org/private"}
	_, body := get(t, c, e.url+"/api/readout", hdr)
	get(t, c, e.url+"/", hdr)
	get(t, c, e.url+"/assets/plain.js?token=abc", hdr)
	m := validate(t, body)

	raw, err := os.ReadFile(e.logPath)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 1 {
		t.Fatalf("want 1 line for 3 requests on 1 connection, got %d:\n%s", len(lines), raw)
	}
	var got map[string]any
	if err := json.Unmarshal([]byte(lines[0]), &got); err != nil {
		t.Fatal(err)
	}
	want := map[string]any{
		"t":    got["t"],
		"addr": "127.0.0.1",
		"ja4":  field(t, m, "tls.ja4"),
		"h2":   field(t, m, "h2.fingerprint"),
	}
	if len(got) != len(want) {
		t.Fatalf("log line has other fields: %s", lines[0])
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("log %s = %v, want %v", k, got[k], v)
		}
	}
	for _, leak := range []string{"secret-agent", "example.org", "token", "plain.js", "readout"} {
		if strings.Contains(string(raw), leak) {
			t.Errorf("log holds %q:\n%s", leak, raw)
		}
	}
}

func TestStatic(t *testing.T) {
	e := start(t)
	c := client(true)
	for _, tc := range []struct {
		path   string
		status int
		cache  string
		body   string
	}{
		{"/", 200, "no-cache", "<!doctype html><title>miiror</title>"},
		{"/index.html", 200, "no-cache", "<!doctype html><title>miiror</title>"},
		{"/assets/index-BfXk3a9d.js", 200, "public, max-age=31536000, immutable", "console.log(1)"},
		{"/assets/plain.js", 200, "no-cache", "console.log(2)"},
		{"/assets/", 404, "", ""},        // no directory listing
		{"/empty/", 404, "", ""},         // no directory listing
		{"/missing.js", 404, "", ""},     //
		{"/.env", 404, "", ""},           // dotfiles are never served
		{"/link.txt", 404, "", ""},       // symlink out of the directory
		{"/../outside.txt", 404, "", ""}, // cleaned to /outside.txt
		{"/assets/..%2f..%2foutside.txt", 404, "", ""},
	} {
		res, body := get(t, c, e.url+tc.path, nil)
		if res.StatusCode != tc.status {
			t.Errorf("%s = %d, want %d", tc.path, res.StatusCode, tc.status)
			continue
		}
		if tc.status != 200 {
			if strings.Contains(string(body), "outside") || strings.Contains(string(body), "SECRET") {
				t.Errorf("%s leaked a file: %s", tc.path, body)
			}
			continue
		}
		if string(body) != tc.body {
			t.Errorf("%s body = %q", tc.path, body)
		}
		if got := res.Header.Get("Cache-Control"); got != tc.cache {
			t.Errorf("%s Cache-Control = %q, want %q", tc.path, got, tc.cache)
		}
		if res.Header.Get("Strict-Transport-Security") == "" {
			t.Errorf("%s has no HSTS header", tc.path)
		}
	}
}

func TestRedirect(t *testing.T) {
	for _, tc := range []struct{ host, want string }{
		{"miiror.com", "https://miiror.com/a/b?c=d"},
		{"miiror.com:80", "https://miiror.com/a/b?c=d"},
		{"evil.example", "https://miiror.com/a/b?c=d"},
	} {
		r := httptest.NewRequest("GET", "http://"+tc.host+"/a/b?c=d", nil)
		w := httptest.NewRecorder()
		Redirect([]string{"miiror.com"}, nil).Handler.ServeHTTP(w, r)
		if w.Code != http.StatusMovedPermanently || w.Header().Get("Location") != tc.want {
			t.Errorf("Host %s: %d %s, want 301 %s", tc.host, w.Code, w.Header().Get("Location"), tc.want)
		}
	}
}

type countingTransport struct{ n *atomic.Int64 }

func (c countingTransport) RoundTrip(*http.Request) (*http.Response, error) {
	c.n.Add(1)
	return nil, errors.New("outbound request during a visit")
}

// Serving a visit makes no outbound request: nothing goes through the
// default HTTP transport and nothing asks the resolver.
func TestNoOutboundWhileServing(t *testing.T) {
	var calls atomic.Int64
	oldT, oldR := http.DefaultTransport, net.DefaultResolver
	http.DefaultTransport = countingTransport{&calls}
	net.DefaultResolver = &net.Resolver{PreferGo: true, Dial: func(context.Context, string, string) (net.Conn, error) {
		calls.Add(1)
		return nil, errors.New("DNS lookup during a visit")
	}}
	defer func() { http.DefaultTransport, net.DefaultResolver = oldT, oldR }()

	e := start(t)
	for _, c := range []*http.Client{client(true), client(false)} {
		_, body := get(t, c, e.url+"/api/readout", map[string]string{"Referer": "https://example.org/"})
		validate(t, body)
		get(t, c, e.url+"/", nil)
		get(t, c, e.url+"/api/trace", nil)
	}
	if n := calls.Load(); n != 0 {
		t.Fatalf("%d outbound calls while serving", n)
	}
}

// In ACME mode a visitor's handshake never reaches the ACME server: until
// the certificate has been loaded in the background, the handshake fails.
func TestVisitorHandshakeNeverOrdersACertificate(t *testing.T) {
	var hits atomic.Int64
	acmeSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		http.Error(w, "no", 404) // a 5xx would make the ACME client retry for minutes
	}))
	defer acmeSrv.Close()
	gate := newCertGate(Config{
		ACMEHosts:        []string{"miiror.com"},
		ACMEDirectoryURL: acmeSrv.URL,
		ACMECacheDir:     t.TempDir(),
	})
	_, err := gate.GetCertificate(&tls.ClientHelloInfo{
		ServerName:      "miiror.com",
		SupportedProtos: []string{"h2", "http/1.1"},
	})
	if !errors.Is(err, errNotReady) {
		t.Fatalf("err = %v, want errNotReady", err)
	}
	if n := hits.Load(); n != 0 {
		t.Fatalf("visitor handshake made %d ACME requests", n)
	}
	// The background warm-up is what talks to the directory that was set.
	ctx, cancel := context.WithCancel(context.Background())
	cancel() // one pass, no retry
	gate.warm(ctx)
	if hits.Load() == 0 {
		t.Fatal("warm-up never contacted the configured ACME directory")
	}
	if gate.isReady("miiror.com") {
		t.Fatal("host marked ready without a certificate")
	}
	// The ACME server's own validation handshake is let through.
	if _, err := gate.GetCertificate(&tls.ClientHelloInfo{
		ServerName:      "miiror.com",
		SupportedProtos: []string{acme.ALPNProto},
	}); errors.Is(err, errNotReady) {
		t.Fatal("tls-alpn-01 challenge was blocked by the gate")
	}
}

func TestFromEnv(t *testing.T) {
	t.Setenv("LOG_TTL_HOURS", "6")
	t.Setenv("ACME_DIRECTORY_URL", LetsEncryptStaging)
	t.Setenv("ACME_HOSTS", "miiror.com, www.miiror.com")
	c, err := FromEnv()
	if err != nil {
		t.Fatal(err)
	}
	if c.LogTTLHours != 6 || c.ACMEDirectoryURL != LetsEncryptStaging || len(c.ACMEHosts) != 2 || c.Addr != ":443" || c.RedirectAddr != ":80" {
		t.Errorf("config = %+v", c)
	}
	for _, bad := range []string{"0", "-1", "soon", "1.5"} {
		t.Setenv("LOG_TTL_HOURS", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("LOG_TTL_HOURS=%s accepted", bad)
		}
	}
}
