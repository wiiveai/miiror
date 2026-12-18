package geo

import (
	"bufio"
	"fmt"
	"net/netip"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// ranges is a set of address blocks, kept as sorted spans that don't
// overlap, so a lookup is one binary search.
type ranges struct {
	spans []span
}

type span struct{ first, last netip.Addr }

// maxRanges stops a runaway file from eating the VM's memory. The largest
// list today, Apple's relay ranges, is under 400,000 lines.
const maxRanges = 2_000_000

// loadRanges reads one address or CIDR block per line. Blank lines and
// lines that start with # are skipped. One bad line fails the whole file:
// half a list would answer "not on it" for addresses that are.
func loadRanges(path string) (*ranges, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	var spans []span
	sc := bufio.NewScanner(f)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSpace(sc.Text())
		if line == "" || line[0] == '#' {
			continue
		}
		s, err := parseSpan(line)
		if err != nil {
			return nil, fmt.Errorf("%s line %d: not an address or a CIDR block", filepath.Base(path), n)
		}
		if spans = append(spans, s); len(spans) > maxRanges {
			return nil, fmt.Errorf("%s: more than %d lines", filepath.Base(path), maxRanges)
		}
	}
	if err := sc.Err(); err != nil {
		return nil, fmt.Errorf("%s: %w", filepath.Base(path), err)
	}
	return newRanges(spans), nil
}

func parseSpan(s string) (span, error) {
	if !strings.Contains(s, "/") {
		a, err := netip.ParseAddr(s)
		if err != nil || a.Zone() != "" {
			return span{}, fmt.Errorf("bad address")
		}
		a = a.Unmap()
		return span{a, a}, nil
	}
	p, err := netip.ParsePrefix(s)
	if err != nil {
		return span{}, err
	}
	if p.Addr().Is4In6() {
		if p.Bits() < 96 {
			return span{}, fmt.Errorf("bad block")
		}
		p = netip.PrefixFrom(p.Addr().Unmap(), p.Bits()-96)
	}
	p = p.Masked()
	return span{p.Addr(), lastAddr(p)}, nil
}

// lastAddr is the highest address in p.
func lastAddr(p netip.Prefix) netip.Addr {
	b := p.Addr().AsSlice()
	for i := p.Bits(); i < len(b)*8; i++ {
		b[i/8] |= 1 << (7 - i%8)
	}
	a, _ := netip.AddrFromSlice(b)
	return a
}

// newRanges sorts the spans and joins the ones that overlap. IPv4 sorts
// before IPv6, and the two never join.
func newRanges(spans []span) *ranges {
	sort.Slice(spans, func(i, j int) bool { return spans[i].first.Less(spans[j].first) })
	out := spans[:0]
	for _, s := range spans {
		if n := len(out); n > 0 && out[n-1].first.Is4() == s.first.Is4() && !out[n-1].last.Less(s.first) {
			if out[n-1].last.Less(s.last) {
				out[n-1].last = s.last
			}
			continue
		}
		out = append(out, s)
	}
	return &ranges{spans: out}
}

func (r *ranges) contains(a netip.Addr) bool {
	if r == nil {
		return false
	}
	// The first span that starts after a. The one before it is the only
	// span that can hold a.
	i := sort.Search(len(r.spans), func(i int) bool { return a.Less(r.spans[i].first) })
	if i == 0 {
		return false
	}
	s := r.spans[i-1]
	return s.first.Is4() == a.Is4() && !s.last.Less(a)
}

func (r *ranges) len() int {
	if r == nil {
		return 0
	}
	return len(r.spans)
}
