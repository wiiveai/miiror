package geo

import (
	"context"
	"net"
	"net/netip"
	"regexp"
	"strings"
	"time"
)

// RDNSTimeout is all the time a reverse DNS answer gets. A slow name server
// costs the visitor this much and no more, and then the name is left out.
const RDNSTimeout = 150 * time.Millisecond

type lookupAddrFunc func(ctx context.Context, addr string) ([]string, error)

// The resolver is Go's own, so the static binary needs no libc. It asks
// the resolver in /etc/resolv.conf, which on the VM is the cloud's own.
// That resolver, and the name servers of whoever owns the address, see the
// question. Nobody else is asked, and nothing is asked when REVERSE_DNS is
// off.
var resolver = &net.Resolver{PreferGo: true}

func systemLookupAddr(ctx context.Context, addr string) ([]string, error) {
	return resolver.LookupAddr(ctx, addr)
}

// reverse starts the PTR lookup and returns at once. The channel always
// gets exactly one value, within the timeout: the name, or "" for no name,
// a bad name, or too slow. The lookup runs on its own goroutine, so a
// resolver that ignores its deadline still can't hold the readout.
func (db *DB) reverse(ctx context.Context, addr netip.Addr) <-chan string {
	out := make(chan string, 1)
	if db.rdns == nil || !routable(addr) {
		out <- ""
		return out
	}
	ctx, cancel := context.WithTimeout(ctx, db.rdnsTimeout)
	found := make(chan string, 1)
	go func() {
		names, err := db.rdns(ctx, addr.String())
		if err != nil || len(names) == 0 {
			found <- ""
			return
		}
		found <- hostname(names[0])
	}()
	go func() {
		defer cancel()
		select {
		case name := <-found:
			out <- name
		case <-ctx.Done():
			out <- ""
		}
	}()
	return out
}

// routable is false for addresses that have no public reverse name: the
// health check on localhost, private networks, link-local.
func routable(a netip.Addr) bool {
	return a.IsGlobalUnicast() && !a.IsPrivate() && !a.IsLoopback()
}

var hostnameRe = regexp.MustCompile(`^([a-z0-9_]([a-z0-9_-]{0,61}[a-z0-9_])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$`)

// hostname returns a PTR answer in lowercase without its last dot, or ""
// if it isn't a plain host name. Whoever runs the reverse zone writes this
// text, so anything else is dropped.
func hostname(s string) string {
	s = strings.ToLower(strings.TrimSuffix(s, "."))
	if len(s) > 253 || !hostnameRe.MatchString(s) {
		return ""
	}
	return s
}
