package dns

import (
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"
)

// ASNLookup names the network an address is announced from. The table in
// this file is one implementation. The location database is another.
type ASNLookup interface {
	ASN(netip.Addr) (asn uint32, owner string, ok bool)
}

type asnHolder struct{ ASNLookup }

// SetLookup sets or replaces the address-to-network table. Without one the
// server still reports the resolver's masked address, and no provider.
func (s *Server) SetLookup(l ASNLookup) {
	if l == nil {
		s.lookup.Store(nil)
		return
	}
	s.lookup.Store(&asnHolder{l})
}

// public are the resolvers people choose. Each runs its own network, so
// the network number is enough to name it. Anything else is named by its
// network's owner, which for most visitors is their ISP.
var public = map[uint32]string{
	13335: "Cloudflare",
	15169: "Google",
	19281: "Quad9",
	36692: "OpenDNS",
	34939: "NextDNS",
}

// Provider names who runs the resolver at addr, or returns "" when the
// table doesn't know. It never guesses.
func Provider(l ASNLookup, addr netip.Addr) string {
	if l == nil {
		return ""
	}
	asn, owner, ok := l.ASN(addr)
	if !ok {
		return ""
	}
	if name := public[asn]; name != "" {
		return name
	}
	owner = strings.TrimSpace(owner)
	if len(owner) > 64 {
		owner = strings.TrimSpace(owner[:64])
	}
	return owner
}

// Mask hides the last octet of an IPv4 address or the last 80 bits of an
// IPv6 one, the same way the readout masks the visitor's own address.
func Mask(a netip.Addr) string {
	a = a.Unmap().WithZone("")
	if !a.IsValid() {
		return ""
	}
	if a.Is4() {
		b := a.As4()
		return strconv.Itoa(int(b[0])) + "." + strconv.Itoa(int(b[1])) + "." + strconv.Itoa(int(b[2])) + ".x"
	}
	b := a.As16()
	parts := make([]string, 0, 3)
	for i := 0; i < 6; i += 2 {
		parts = append(parts, strconv.FormatUint(uint64(b[i])<<8|uint64(b[i+1]), 16))
	}
	return strings.Join(parts, ":") + ":x:x:x:x:x"
}

// result is the body of GET /api/dns/<token>: the dns object of the
// contract without the token.
type result struct {
	Provider       string `json:"provider,omitempty"`
	ResolverMasked string `json:"resolverMasked"`
}

// ServeHTTP answers GET /api/dns/<token>. It waits a few seconds for the
// lookup to arrive, then answers 200 with the provider, or 204 when no
// resolver has asked yet. A token this process didn't issue, one that has
// expired and one that has already been read are all a 404.
//
// The token is the only credential. It is 64 random bits and a 64-bit
// signature, sent to one visitor over TLS, so nobody else can ask for
// that visitor's result by guessing. The visitor's resolver and network do
// see the label in the DNS question, and what they could read with it is
// the resolver's own masked address.
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	tok := strings.TrimPrefix(r.URL.Path, "/api/dns/")
	if !s.valid(tok) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	deadline := time.NewTimer(s.Wait)
	defer deadline.Stop()
	tick := time.NewTicker(50 * time.Millisecond)
	defer tick.Stop()
	for {
		addr, ok, used := s.take(tok)
		if used {
			http.NotFound(w, r)
			return
		}
		if ok {
			out := result{ResolverMasked: Mask(addr)}
			if h := s.lookup.Load(); h != nil {
				out.Provider = Provider(h, addr)
			}
			w.Header().Set("Content-Type", "application/json")
			json.NewEncoder(w).Encode(out)
			return
		}
		select {
		case <-tick.C:
			continue
		case <-deadline.C:
		case <-r.Context().Done():
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}
}

// Probe answers requests for the one-time names themselves. The page's
// fetch of https://<token>.d.miiror.com/x only has to make the browser
// resolve the name, so the answer is empty.
func (s *Server) Probe(next http.Handler) http.Handler {
	suffix := s.ProbeSuffix()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if i := strings.LastIndexByte(host, ':'); i >= 0 && !strings.Contains(host[i:], "]") {
			host = host[:i]
		}
		if strings.HasSuffix(strings.ToLower(strings.TrimSuffix(host, ".")), suffix) {
			w.Header().Set("Cache-Control", "no-store")
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// ASNTable is an address-to-network table held in memory, read from the
// tab-separated file iptoasn.com publishes (ip2asn-combined.tsv): range
// start, range end, AS number, country, AS description.
type ASNTable struct {
	v4    []range4
	v6    []range6
	names map[uint32]string
}

type range4 struct{ lo, hi, asn uint32 }

type range6 struct {
	lo, hi netip.Addr
	asn    uint32
}

// LoadASNTable reads the table, gzipped or not.
func LoadASNTable(r io.Reader) (*ASNTable, error) {
	br := bufio.NewReaderSize(r, 1<<16)
	if magic, _ := br.Peek(2); bytes.Equal(magic, []byte{0x1f, 0x8b}) {
		zr, err := gzip.NewReader(br)
		if err != nil {
			return nil, err
		}
		defer zr.Close()
		br = bufio.NewReaderSize(zr, 1<<16)
	}
	t := &ASNTable{names: map[uint32]string{}}
	sc := bufio.NewScanner(br)
	for sc.Scan() {
		f := strings.Split(sc.Text(), "\t")
		if len(f) < 3 {
			continue
		}
		lo, err1 := netip.ParseAddr(f[0])
		hi, err2 := netip.ParseAddr(f[1])
		asn, err3 := strconv.ParseUint(f[2], 10, 32)
		if err1 != nil || err2 != nil || err3 != nil || asn == 0 || lo.Is4() != hi.Is4() {
			continue // asn 0 is how the file marks space nobody announces
		}
		if len(f) >= 5 && f[4] != "" {
			t.names[uint32(asn)] = f[4]
		}
		if lo.Is4() {
			l, h := lo.As4(), hi.As4()
			t.v4 = append(t.v4, range4{binary.BigEndian.Uint32(l[:]), binary.BigEndian.Uint32(h[:]), uint32(asn)})
		} else {
			t.v6 = append(t.v6, range6{lo, hi, uint32(asn)})
		}
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if len(t.v4)+len(t.v6) == 0 {
		return nil, errors.New("dns: the network table has no rows")
	}
	sort.Slice(t.v4, func(i, j int) bool { return t.v4[i].lo < t.v4[j].lo })
	sort.Slice(t.v6, func(i, j int) bool { return t.v6[i].lo.Less(t.v6[j].lo) })
	return t, nil
}

// ASN implements ASNLookup.
func (t *ASNTable) ASN(a netip.Addr) (uint32, string, bool) {
	a = a.Unmap()
	var asn uint32
	if a.Is4() {
		b := a.As4()
		v := binary.BigEndian.Uint32(b[:])
		i := sort.Search(len(t.v4), func(i int) bool { return t.v4[i].lo > v })
		if i == 0 || t.v4[i-1].hi < v {
			return 0, "", false
		}
		asn = t.v4[i-1].asn
	} else {
		i := sort.Search(len(t.v6), func(i int) bool { return a.Less(t.v6[i].lo) })
		if i == 0 || t.v6[i-1].hi.Less(a) {
			return 0, "", false
		}
		asn = t.v6[i-1].asn
	}
	return asn, t.names[asn], true
}
