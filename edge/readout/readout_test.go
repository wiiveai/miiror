package readout

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"os"
	"reflect"
	"strconv"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"
)

const (
	uaChrome  = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
	uaEdge    = uaChrome + " Edg/131.0.0.0"
	uaFirefox = "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0"
	uaSafari  = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15"
	uaCriOS   = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1"
	uaAndroid = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
)

func TestMaskAddr(t *testing.T) {
	for _, tc := range []struct {
		in, masked string
		version    int
	}{
		{"203.0.113.77:51234", "203.0.113.x", 4},
		{"[::ffff:203.0.113.77]:443", "203.0.113.x", 4},
		{"[2001:db8:1234:5678:9abc:def0:1234:5678]:443", "2001:db8:1234:x:x:x:x:x", 6},
		{"[2001:db8::1%eth0]:443", "2001:db8:0:x:x:x:x:x", 6},
	} {
		got := maskAddr(tc.in)
		if got == nil || got.Masked != tc.masked || got.Version != tc.version {
			t.Errorf("maskAddr(%q) = %+v, want %s v%d", tc.in, got, tc.masked, tc.version)
		}
	}
	if got := maskAddr("not an address"); got != nil {
		t.Errorf("maskAddr(garbage) = %+v, want nil", got)
	}
}

func TestClaimedBrowser(t *testing.T) {
	for _, tc := range []struct{ ua, name, family, browser, platform string }{
		{uaChrome, "Chrome", "Chromium", "Chrome 131", "Windows"},
		{uaEdge, "Edge", "Chromium", "Edge 131", "Windows"},
		{uaFirefox, "Firefox", "Firefox", "Firefox 133", "Linux"},
		{uaSafari, "Safari", "Safari", "Safari 17.6", "macOS"},
		{uaCriOS, "Chrome", "Safari", "Chrome 131", "iOS"},
		{uaAndroid, "Chrome", "Chromium", "Chrome 131", "Android"},
		{"curl/8.5.0", "curl", noBrowser, "curl 8.5", ""},
		{"something else", "", "", "", ""},
		{"", "", "", "", ""},
	} {
		name, family := claimedBrowser(tc.ua)
		if name != tc.name || family != tc.family {
			t.Errorf("claimedBrowser(%q) = %q, %q, want %q, %q", tc.ua, name, family, tc.name, tc.family)
		}
		if got := uaBrowser(tc.ua); got != tc.browser {
			t.Errorf("uaBrowser(%q) = %q, want %q", tc.ua, got, tc.browser)
		}
		if got := uaPlatform(tc.ua); got != tc.platform {
			t.Errorf("uaPlatform(%q) = %q, want %q", tc.ua, got, tc.platform)
		}
	}
}

func TestHeaders(t *testing.T) {
	r := httptest.NewRequest("GET", "https://miiror.com/api/readout", nil)
	r.Header.Set("User-Agent", uaChrome)
	r.Header.Set("Accept-Language", "en-GB;q=0.8, fr-CH, *;q=0.1, de;q=0.9, bad tag, en;q=0")
	r.Header.Set("Referer", "https://News.Example.org/some/path?q=secret")
	r.Header.Set("Sec-GPC", "1")
	r.Header.Set("Sec-CH-UA", `"Chromium";v="131", "Google Chrome";v="131", "Not_A Brand";v="24"`)
	r.Header.Set("Sec-CH-UA-Platform", `"macOS"`)
	r.Header.Set("Sec-CH-UA-Model", `""`)
	want := &Headers{
		Languages:    []string{"fr-CH", "de", "en-GB"},
		ReferrerHost: "news.example.org",
		GPC:          true,
		Platform:     "macOS",
		Browser:      "Google Chrome 131",
	}
	if got := headers(r); !reflect.DeepEqual(got, want) {
		t.Errorf("got  %+v\nwant %+v", got, want)
	}
}

// A referrer from the site itself is not "where you came from".
func TestOwnReferrerHidden(t *testing.T) {
	r := httptest.NewRequest("GET", "https://miiror.com/api/readout", nil)
	r.Header.Set("Referer", "https://miiror.com/")
	if got := headers(r); got.ReferrerHost != "" || got.GPC || got.Languages != nil {
		t.Errorf("got %+v, want no referrer, no gpc, no languages", got)
	}
}

// Without the edge's own TLS there is no handshake to report, and the
// readout says nothing about one.
func TestNoHandshake(t *testing.T) {
	r := httptest.NewRequest("GET", "https://miiror.com/api/readout", nil)
	r.RemoteAddr = "203.0.113.5:4000"
	r.Header.Set("User-Agent", uaFirefox)
	out := Build(r, nil)
	if out.H2 != nil || out.TLS == nil || out.TLS.JA4 != "" || out.TLS.Real != "" || out.TLS.Match != nil {
		t.Errorf("got tls=%+v h2=%+v", out.TLS, out.H2)
	}
	if out.TLS.Claimed != "Firefox" {
		t.Errorf("claimed = %q", out.TLS.Claimed)
	}
}

// The dns field is in the readout only when the edge runs its DNS, holds
// only the token, and fits the contract either way.
func TestDNSTokenFitsTheContract(t *testing.T) {
	sch, err := jsonschema.NewCompiler().Compile("../../contract/readout.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	token := func() string { n++; return "0123456789abcdef0123456789abcdef0123456" + strconv.Itoa(n) }
	for _, h := range []Handler{{LogTTLHours: 24}, {LogTTLHours: 24, DNSToken: token}, {LogTTLHours: 24, DNSToken: token}} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("GET", "/api/readout", nil))
		doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(rec.Body.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		if err := sch.Validate(doc); err != nil {
			t.Fatalf("readout breaks the contract: %v\n%s", err, rec.Body)
		}
		got, has := doc.(map[string]any)["dns"]
		if h.DNSToken == nil {
			if has {
				t.Errorf("dns sent with no DNS server: %s", rec.Body)
			}
			continue
		}
		want := map[string]any{"token": "0123456789abcdef0123456789abcdef0123456" + strconv.Itoa(n)}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("dns = %v, want %v", got, want)
		}
	}
	if n != 2 {
		t.Errorf("token made %d times for 2 readouts", n)
	}
	// The contract documents every dns field.
	raw, _ := os.ReadFile("../../contract/readout.schema.json")
	var s struct {
		Properties struct {
			DNS struct {
				Properties map[string]struct{ Description string }
			}
		}
	}
	json.Unmarshal(raw, &s)
	for _, f := range []string{"token", "provider", "resolverMasked"} {
		if s.Properties.DNS.Properties[f].Description == "" {
			t.Errorf("dns.%s has no description in the contract", f)
		}
	}
}
