// Package readout builds the one JSON document the edge returns per visit,
// described by contract/readout.schema.json. Every value comes from the
// request itself: its address, its handshake and its headers. Nothing is
// looked up, so answering makes no outbound request, and a signal that
// isn't there is left out.
package readout

import (
	"encoding/json"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/wiiveai/miiror/edge/counts"
	"github.com/wiiveai/miiror/edge/geo"
	"github.com/wiiveai/miiror/edge/ja4"
	"github.com/wiiveai/miiror/edge/peek"
	"github.com/wiiveai/miiror/edge/tcpfp"
)

// Readout mirrors the contract. Fields the edge can't fill yet
// (tls.library) are not declared, so they can't be sent by accident.
type Readout struct {
	V           int      `json:"v"`
	Ms          float64  `json:"ms"`
	IP          *IP      `json:"ip,omitempty"`
	TLS         *TLS     `json:"tls,omitempty"`
	H2          *H2      `json:"h2,omitempty"`
	Headers     *Headers `json:"headers,omitempty"`
	DNS         *DNS     `json:"dns,omitempty"`
	LogTTLHours int      `json:"logTtlHours"`

	// From edge/geo, filled in geo.go.
	Geo        *Geo           `json:"geo,omitempty"`
	Network    *Network       `json:"network,omitempty"`
	Anonymizer *Anonymizer    `json:"anonymizer,omitempty"`
	TCP        *tcpfp.Readout `json:"tcp,omitempty"`
	Rarity     *counts.Salt   `json:"rarity,omitempty"`
}

type IP struct {
	Masked  string `json:"masked"`
	Version int    `json:"version"`
}

type TLS struct {
	JA4     string `json:"ja4,omitempty"`
	Claimed string `json:"claimed,omitempty"`
	Real    string `json:"real,omitempty"`
	Match   *bool  `json:"match,omitempty"`
}

// DNS carries the one-time label. The provider is not known yet when the
// readout is built: the page asks GET /api/dns/<token> for it.
type DNS struct {
	Token string `json:"token"`
}

type H2 struct {
	Fingerprint string `json:"fingerprint"`
}

type Headers struct {
	Languages    []string `json:"languages,omitempty"`
	ReferrerHost string   `json:"referrerHost,omitempty"`
	GPC          bool     `json:"gpc"`
	Platform     string   `json:"platform,omitempty"`
	Model        string   `json:"model,omitempty"`
	Browser      string   `json:"browser,omitempty"`
}

// Handler answers GET /api/readout.
type Handler struct {
	LogTTLHours int
	Geo         *geo.DB       // nil: no geo, network or anonymizer
	DNSToken    func() string // makes a one-time DNS label, nil when the edge runs no DNS

	// TCP is nil when the edge may not capture packets: tcp is then left out.
	TCP *tcpfp.Sniffer

	Counts *counts.Store // nil leaves rarity out
}

func (h Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	start := time.Now()
	out := Build(r, peek.FromContext(r.Context()))
	h.lookup(r, out)
	out.LogTTLHours = h.LogTTLHours
	out.TCP = h.TCP.Lookup(r.RemoteAddr)
	if h.DNSToken != nil {
		out.DNS = &DNS{Token: h.DNSToken()}
	}
	out.Rarity = h.Counts.Salt()
	out.Ms = float64(time.Since(start).Microseconds()) / 1000
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	json.NewEncoder(w).Encode(out)
}

// Build reads everything but the timing and the log TTL off one request.
// info is nil when the request did not arrive over the edge's own TLS.
func Build(r *http.Request, info *peek.Info) *Readout {
	out := &Readout{V: 1, IP: maskAddr(r.RemoteAddr), Headers: headers(r)}
	ua := r.UserAgent()
	claimed, family := claimedBrowser(ua)
	t := &TLS{Claimed: claimed}
	if info != nil {
		t.JA4 = info.JA4()
		t.Real = info.Family()
		if fp := info.H2(); fp != "" {
			out.H2 = &H2{Fingerprint: fp}
		}
	}
	// Say whether the two agree only when both sides are known.
	if t.Real != "" && family != "" {
		m := t.Real == family
		t.Match = &m
	}
	if *t != (TLS{}) {
		out.TLS = t
	}
	return out
}

// maskAddr hides the last octet of an IPv4 address or the last 80 bits of
// an IPv6 one, as the contract asks: 203.0.113.x, 2001:db8:1234:x:x:x:x:x.
func maskAddr(remote string) *IP {
	host, _, err := net.SplitHostPort(remote)
	if err != nil {
		host = remote
	}
	a, err := netip.ParseAddr(host)
	if err != nil {
		return nil
	}
	a = a.Unmap().WithZone("")
	if a.Is4() {
		b := a.As4()
		return &IP{Masked: strconv.Itoa(int(b[0])) + "." + strconv.Itoa(int(b[1])) + "." + strconv.Itoa(int(b[2])) + ".x", Version: 4}
	}
	b := a.As16()
	parts := make([]string, 0, 8)
	for i := 0; i < 6; i += 2 {
		parts = append(parts, strconv.FormatUint(uint64(b[i])<<8|uint64(b[i+1]), 16))
	}
	return &IP{Masked: strings.Join(parts, ":") + ":x:x:x:x:x", Version: 6}
}

func headers(r *http.Request) *Headers {
	ua := r.UserAgent()
	h := &Headers{
		Languages: languages(r.Header.Get("Accept-Language")),
		GPC:       r.Header.Get("Sec-GPC") == "1",
		Platform:  unquote(r.Header.Get("Sec-CH-UA-Platform")),
		Model:     unquote(r.Header.Get("Sec-CH-UA-Model")),
		Browser:   brand(r.Header.Get("Sec-CH-UA")),
	}
	if h.Platform == "" {
		h.Platform = uaPlatform(ua)
	}
	if h.Browser == "" {
		h.Browser = uaBrowser(ua)
	}
	if ref, err := url.Parse(r.Header.Get("Referer")); err == nil {
		own, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			own = r.Host
		}
		if host := ref.Hostname(); host != "" && !strings.EqualFold(host, own) && len(host) <= 253 {
			h.ReferrerHost = strings.ToLower(host)
		}
	}
	return h
}

var langTag = regexp.MustCompile(`^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$`)

// languages returns the Accept-Language tags, most preferred first.
func languages(header string) []string {
	type pref struct {
		tag string
		q   float64
	}
	var prefs []pref
	for _, part := range strings.Split(header, ",") {
		tag, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		tag = strings.TrimSpace(tag)
		if !langTag.MatchString(tag) {
			continue
		}
		q := 1.0
		if v, ok := strings.CutPrefix(strings.TrimSpace(params), "q="); ok {
			if f, err := strconv.ParseFloat(v, 64); err == nil {
				q = f
			}
		}
		if q > 0 {
			prefs = append(prefs, pref{tag, q})
		}
		if len(prefs) == 16 {
			break
		}
	}
	sort.SliceStable(prefs, func(i, j int) bool { return prefs[i].q > prefs[j].q })
	var out []string
	for _, p := range prefs {
		out = append(out, p.tag)
	}
	return out
}

func unquote(s string) string {
	s = strings.Trim(strings.TrimSpace(s), `"`)
	if len(s) > 64 {
		return ""
	}
	return s
}

var (
	brandRe  = regexp.MustCompile(`"([^"]{1,64})";\s*v="([^"]{1,16})"`)
	greaseRe = regexp.MustCompile(`(?i)not.?a.?brand`)
)

// brand picks the browser's own name out of Sec-CH-UA, skipping the
// deliberately fake entry and preferring a product name over "Chromium".
func brand(header string) string {
	best := ""
	for _, m := range brandRe.FindAllStringSubmatch(header, 8) {
		if greaseRe.MatchString(m[1]) {
			continue
		}
		if best == "" || strings.HasPrefix(best, "Chromium ") {
			best = m[1] + " " + m[2]
		}
	}
	return best
}

type uaRule struct {
	token  string // what to look for in the User-Agent
	name   string
	family string
}

// noBrowser marks a client that says it is not a browser. It never equals a
// handshake family, so a browser handshake behind it reads as a mismatch.
const noBrowser = "none"

// Order matters: Edge, Opera and Samsung Internet also say "Chrome", and
// Chrome also says "Safari".
var uaRules = []uaRule{
	{"Edg/", "Edge", ja4.FamilyChromium},
	{"EdgA/", "Edge", ja4.FamilyChromium},
	{"EdgiOS/", "Edge", ja4.FamilySafari},
	{"OPR/", "Opera", ja4.FamilyChromium},
	{"SamsungBrowser/", "Samsung Internet", ja4.FamilyChromium},
	{"FxiOS/", "Firefox", ja4.FamilySafari},
	{"Firefox/", "Firefox", ja4.FamilyFirefox},
	{"CriOS/", "Chrome", ja4.FamilySafari},
	{"Chrome/", "Chrome", ja4.FamilyChromium},
	{"Chromium/", "Chrome", ja4.FamilyChromium},
	{"Version/", "Safari", ja4.FamilySafari},
	{"curl/", "curl", noBrowser},
}

func matchUA(ua string) (uaRule, string, bool) {
	for _, r := range uaRules {
		i := strings.Index(ua, r.token)
		if i < 0 {
			continue
		}
		if r.name == "Safari" && !strings.Contains(ua, "Safari/") {
			continue
		}
		v := ua[i+len(r.token):]
		if end := strings.IndexAny(v, " ;)"); end >= 0 {
			v = v[:end]
		}
		return r, v, true
	}
	return uaRule{}, "", false
}

// claimedBrowser is the browser the User-Agent names and the handshake
// family that browser has. Every browser on iOS is Safari underneath.
func claimedBrowser(ua string) (name, family string) {
	r, _, ok := matchUA(ua)
	if !ok {
		return "", ""
	}
	return r.name, r.family
}

var versionRe = regexp.MustCompile(`^\d{1,4}(\.\d{1,4})?`)

// uaBrowser is the name and version the User-Agent gives, for browsers
// that send no Sec-CH-UA.
func uaBrowser(ua string) string {
	r, v, ok := matchUA(ua)
	if !ok {
		return ""
	}
	v = versionRe.FindString(v)
	if r.name != "Safari" && r.name != "curl" {
		v, _, _ = strings.Cut(v, ".") // major version is all these browsers reveal
	}
	return strings.TrimSpace(r.name + " " + v)
}

func uaPlatform(ua string) string {
	for _, p := range []struct{ token, name string }{
		{"iPhone", "iOS"}, {"iPad", "iOS"}, {"iPod", "iOS"},
		{"Android", "Android"},
		{"Windows", "Windows"},
		{"CrOS", "Chrome OS"},
		{"Mac OS X", "macOS"},
		{"Linux", "Linux"},
	} {
		if strings.Contains(ua, p.token) {
			return p.name
		}
	}
	return ""
}
