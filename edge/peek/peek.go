// Package peek wraps a TCP listener so that each connection ends TLS here
// and remembers two things about the client: the raw ClientHello, and the
// first HTTP/2 frames it sent. crypto/tls and net/http expose neither in
// full, so the connection keeps a copy of the bytes as they pass.
package peek

import (
	"context"
	"crypto/tls"
	"net"
	"sync"
	"time"

	"github.com/wiiveai/miiror/edge/h2fp"
	"github.com/wiiveai/miiror/edge/ja4"
)

// maxHello is the most handshake bytes kept while waiting for a full hello.
const maxHello = 1 << 17

// prefaceLen is the length of the HTTP/2 client preface. net/http reads
// that many bytes, with no deadline of its own, to tell HTTP/2 from
// HTTP/1.1 on a connection that is not a *tls.Conn.
const prefaceLen = 24

// Info is what the edge learned from one connection's handshake.
type Info struct {
	mu     sync.Mutex
	ja4    string
	family string
	h2     h2fp.Parser
	logged bool
}

// JA4 returns the connection's TLS fingerprint, or "" if the hello could
// not be parsed.
func (i *Info) JA4() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.ja4
}

// Family returns the browser family the hello matches, or "".
func (i *Info) Family() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	return i.family
}

// H2 returns the HTTP/2 fingerprint, or "" on HTTP/1.1.
func (i *Info) H2() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	fp, _ := i.h2.Fingerprint()
	return fp
}

// FirstUse reports true the first time it is called for a connection.
func (i *Info) FirstUse() bool {
	i.mu.Lock()
	defer i.mu.Unlock()
	first := !i.logged
	i.logged = true
	return first
}

type ctxKey struct{}

// ConnContext is an http.Server.ConnContext that makes a connection's Info
// available to its requests.
func ConnContext(ctx context.Context, c net.Conn) context.Context {
	if pc, ok := c.(*Conn); ok {
		return context.WithValue(ctx, ctxKey{}, pc.info)
	}
	return ctx
}

// FromContext returns the Info of the connection a request arrived on.
func FromContext(ctx context.Context) *Info {
	i, _ := ctx.Value(ctxKey{}).(*Info)
	return i
}

// Listener hands out connections that do their own TLS.
type Listener struct {
	net.Listener
	Config *tls.Config
	// FirstBytes is how long a client has to finish the handshake and send
	// enough for the HTTP server to tell which protocol it speaks. Zero
	// means no limit, which lets a silent client hold a connection forever.
	FirstBytes time.Duration
}

// Accept never blocks on the handshake: it runs on the connection's first
// Read. net/http sets no deadline for that Read on a connection that is
// not a *tls.Conn, so the connection starts with one of its own. It stays
// until the HTTP server sets a read deadline itself (HTTP/1.1) or the
// HTTP/2 preface has been read (the HTTP/2 server then runs its own
// timers).
func (l *Listener) Accept() (net.Conn, error) {
	raw, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	rec := &recorder{Conn: raw, on: true}
	c := &Conn{tls: tls.Server(rec, l.Config), rec: rec, info: &Info{}}
	if l.FirstBytes > 0 {
		c.armed = true
		raw.SetReadDeadline(time.Now().Add(l.FirstBytes))
	}
	return c, nil
}

// recorder keeps a copy of what is read from the socket until told to stop.
type recorder struct {
	net.Conn
	on  bool
	buf []byte
}

func (r *recorder) Read(p []byte) (int, error) {
	n, err := r.Conn.Read(p)
	if r.on && n > 0 {
		if len(r.buf)+n > maxHello {
			r.on, r.buf = false, nil
		} else {
			r.buf = append(r.buf, p[:n]...)
		}
	}
	return n, err
}

// Conn is a server-side TLS connection that serves plaintext to its reader.
// It is deliberately not a *tls.Conn and has no ConnectionState method:
// net/http then treats it as a plain connection, reads HTTP/1.1 or the
// HTTP/2 preface straight from it, and every byte passes through Read.
type Conn struct {
	tls   *tls.Conn
	rec   *recorder
	info  *Info
	shook bool
	h2    bool

	dmu   sync.Mutex
	armed bool // the Listener's first-bytes read deadline is still in force
	plain int  // plaintext bytes handed to the reader while armed
}

// Info returns what has been learned about the client so far.
func (c *Conn) Info() *Info { return c.info }

func (c *Conn) Read(p []byte) (int, error) {
	n, err := c.tls.Read(p)
	if !c.shook {
		st := c.tls.ConnectionState()
		if st.HandshakeComplete {
			c.shook = true
			c.h2 = st.NegotiatedProtocol == "h2"
			// Fingerprint once and drop the hello: a client chooses how
			// long its lists are, and the readout asks on every request.
			var fp, family string
			if hello, _ := ja4.Parse(c.rec.buf); hello != nil {
				fp, family = hello.JA4(), hello.Family()
			}
			c.rec.on, c.rec.buf = false, nil
			c.info.mu.Lock()
			c.info.ja4, c.info.family = fp, family
			c.info.mu.Unlock()
		}
	}
	if n > 0 {
		c.dmu.Lock()
		if c.armed {
			if c.plain += n; c.plain >= prefaceLen {
				c.armed = false
				c.tls.SetReadDeadline(time.Time{})
			}
		}
		c.dmu.Unlock()
	}
	if n > 0 && c.h2 {
		c.info.mu.Lock()
		c.info.h2.Write(p[:n])
		if c.info.h2.Done() {
			c.h2 = false
		}
		c.info.mu.Unlock()
	}
	return n, err
}

func (c *Conn) Write(p []byte) (int, error) { return c.tls.Write(p) }
func (c *Conn) Close() error                { return c.tls.Close() }
func (c *Conn) LocalAddr() net.Addr         { return c.tls.LocalAddr() }
func (c *Conn) RemoteAddr() net.Addr        { return c.tls.RemoteAddr() }

// SetDeadline and SetReadDeadline hand the read deadline over to the
// caller: the first-bytes deadline no longer applies once it has set one.
func (c *Conn) SetDeadline(t time.Time) error {
	c.dmu.Lock()
	defer c.dmu.Unlock()
	c.armed = false
	return c.tls.SetDeadline(t)
}

func (c *Conn) SetReadDeadline(t time.Time) error {
	c.dmu.Lock()
	defer c.dmu.Unlock()
	c.armed = false
	return c.tls.SetReadDeadline(t)
}

func (c *Conn) SetWriteDeadline(t time.Time) error { return c.tls.SetWriteDeadline(t) }
