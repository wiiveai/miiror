// Package server wires the edge together: its own TLS on one port, a
// redirect on another, the readout, the static client and the request log.
package server

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"slices"
	"time"

	"github.com/wiiveai/miiror/edge/counts"
	"github.com/wiiveai/miiror/edge/geo"
	"github.com/wiiveai/miiror/edge/peek"
	"github.com/wiiveai/miiror/edge/readout"
	"github.com/wiiveai/miiror/edge/reqlog"
	"github.com/wiiveai/miiror/edge/tcpfp"
	"github.com/wiiveai/miiror/edge/trace"
)

// csp is the policy for every response. The client is one script, one
// stylesheet and the fonts, all from this origin, and it calls /api/readout,
// /api/trace, /api/dns/<token> and /api/count/<event> here, plus the one-time
// name that dnsHandler adds when the DNS server is on. On top of 'self' it needs: data: images (the noise texture
// is an inline SVG in the stylesheet, the favicon is a data: URL), blob:
// images (the share card leaves the canvas through toBlob) and style
// attributes in the markup. WebGL needs no directive. No other host is
// named, so the browser refuses a request to one even if the code tried.
const csp = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; " +
	"object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// Handler routes /api/readout and the static client, and writes one log
// line for each connection.
func Handler(c Config, lg *reqlog.Log) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/api/readout", readout.Handler{LogTTLHours: c.LogTTLHours, Geo: c.Geo, DNSToken: c.dnsToken(), TCP: c.TCP, Counts: c.Store})
	// Owner and city of each hop come from the files edge/geo holds in
	// memory. Locate asks nobody: no reverse DNS, no socket.
	mux.Handle("/api/trace", trace.New(c.Geo.Locate))
	c.Store.Register(mux)
	mux.Handle("/api/", http.NotFoundHandler())
	mux.Handle(trackersPrefix, trackers(c.TrackersDir))
	mux.Handle(mapPath, mapArchive(c.MapFile))
	mux.Handle("/", static(c.StaticDir))
	policy, next := c.dnsHandler(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if info := peek.FromContext(r.Context()); info != nil && lg != nil && info.FirstUse() {
			addr, _, err := net.SplitHostPort(r.RemoteAddr)
			if err != nil {
				addr = r.RemoteAddr
			}
			lg.Write(addr, info.JA4(), info.H2())
		}
		h := w.Header()
		h.Set("Strict-Transport-Security", "max-age=63072000")
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("Content-Security-Policy", policy)
		next.ServeHTTP(w, r)
	})
}

// HTTPS returns the server for connections accepted by a peek.Listener.
// Those connections are already decrypted, so the server speaks HTTP/1.1
// or prior-knowledge HTTP/2 over them, whichever ALPN chose.
func HTTPS(h http.Handler) *http.Server {
	p := new(http.Protocols)
	p.SetHTTP1(true)
	p.SetUnencryptedHTTP2(true)
	return &http.Server{
		Handler:   h,
		Protocols: p,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return counts.ConnContext(peek.ConnContext(ctx, c), c)
		},
		ReadHeaderTimeout: firstBytesTimeout,
		// No handler reads a body and the largest response is a font file,
		// so these only ever cut off a client that stalls on purpose.
		ReadTimeout:    30 * time.Second,
		WriteTimeout:   60 * time.Second,
		IdleTimeout:    2 * time.Minute,
		MaxHeaderBytes: 64 << 10,
		// net/http logs client addresses with connection errors. The edge
		// keeps addresses in the request log only.
		ErrorLog: log.New(io.Discard, "", 0),
	}
}

// Redirect returns the plain-HTTP server: it sends everything to HTTPS on
// a host the edge serves, after letting next (the ACME challenge handler)
// take what it wants.
func Redirect(hosts []string, wrap func(http.Handler) http.Handler) *http.Server {
	var h http.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.Host)
		if err != nil {
			host = r.Host
		}
		if len(hosts) > 0 && !slices.Contains(hosts, host) {
			host = hosts[0]
		}
		w.Header().Set("Connection", "close")
		http.Redirect(w, r, "https://"+host+r.URL.RequestURI(), http.StatusMovedPermanently)
	})
	if wrap != nil {
		h = wrap(h)
	}
	return &http.Server{
		Handler:           h,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       10 * time.Second,
		WriteTimeout:      10 * time.Second,
		ErrorLog:          log.New(io.Discard, "", 0),
	}
}

// firstBytesTimeout is how long a client has to finish the TLS handshake
// and send its first bytes, and then to finish its request headers.
var firstBytesTimeout = 10 * time.Second

// Listen wraps a TCP listener so its connections end TLS here.
func Listen(ln net.Listener, cfg *tls.Config) net.Listener {
	return &peek.Listener{Listener: ln, Config: cfg, FirstBytes: firstBytesTimeout}
}

// openCounts opens the counters. If it can't (the file is damaged, the disk
// is full), the edge still serves the page and the readout, with counting
// off: the count routes are 404 and the readout carries no rarity salt. The
// file is left as it is for a person to look at. The numbers are not worth
// the only server staying down.
func openCounts(c counts.Config) *counts.Store {
	st, err := counts.Open(c)
	if err != nil {
		log.Printf("counting is off until this is fixed and the edge restarts: %v", err)
		return nil
	}
	return st
}

// Run serves until ctx ends.
func Run(ctx context.Context, c Config) error {
	tlsCfg, gate, err := tlsConfig(c)
	if err != nil {
		return err
	}
	lg, err := reqlog.Open(c.LogFile, time.Duration(c.LogTTLHours)*time.Hour)
	if err != nil {
		return err
	}
	defer lg.Close()
	go lg.Run(ctx, time.Minute)
	if c.Store = openCounts(c.Counts); c.Store != nil {
		defer c.Store.Flush()
		go c.Store.Run(ctx, time.Minute)
	}

	ln, err := net.Listen("tcp", c.Addr)
	if err != nil {
		return err
	}
	plain, err := net.Listen("tcp", c.RedirectAddr)
	if err != nil {
		ln.Close()
		return err
	}

	// The SYN capture needs CAP_NET_RAW. Without it the edge serves all the
	// same and the readout has no tcp.
	sniff, serr := tcpfp.Start(ln.Addr())
	if serr != nil {
		log.Printf("tcp readout off: %v", serr)
	}
	defer sniff.Close()
	c.TCP = sniff

	c.Geo = geo.Open(c.GeoDir, c.ReverseDNS)

	if err := c.startDNS(ctx, gate); err != nil {
		return err
	}
	https := HTTPS(Handler(c, lg))
	var redirect *http.Server
	if gate != nil {
		redirect = Redirect(c.ACMEHosts, gate.manager.HTTPHandler)
		go gate.warm(ctx)
	} else {
		redirect = Redirect(nil, nil)
	}

	errc := make(chan error, 2)
	go func() { errc <- https.Serve(Listen(sniff.Listener(ln), tlsCfg)) }()
	go func() { errc <- redirect.Serve(plain) }()
	log.Printf("edge listening on %s (https) and %s (redirect), log TTL %dh", c.Addr, c.RedirectAddr, c.LogTTLHours)

	select {
	case err = <-errc:
	case <-ctx.Done():
	}
	stop, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	https.Shutdown(stop)
	redirect.Shutdown(stop)
	if errors.Is(err, http.ErrServerClosed) {
		err = nil
	}
	return err
}
