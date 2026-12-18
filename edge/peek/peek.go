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

// Info is what the edge learned from one connection's handshake.
type Info struct {
	mu     sync.Mutex
	hello  *ja4.Hello
	h2     h2fp.Parser
	logged bool
}

// JA4 returns the connection's TLS fingerprint, or "" if the hello could
// not be parsed.
func (i *Info) JA4() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.hello == nil {
		return ""
	}
	return i.hello.JA4()
}

// Family returns the browser family the hello matches, or "".
func (i *Info) Family() string {
	i.mu.Lock()
	defer i.mu.Unlock()
	if i.hello == nil {
		return ""
	}
	return i.hello.Family()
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
}

// Accept never blocks on the handshake: it runs on the connection's first
// Read, under whatever deadline the HTTP server has set.
func (l *Listener) Accept() (net.Conn, error) {
	raw, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	rec := &recorder{Conn: raw, on: true}
	return &Conn{tls: tls.Server(rec, l.Config), rec: rec, info: &Info{}}, nil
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
			hello, _ := ja4.Parse(c.rec.buf)
			c.rec.on, c.rec.buf = false, nil
			c.info.mu.Lock()
			c.info.hello = hello
			c.info.mu.Unlock()
		}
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

func (c *Conn) Write(p []byte) (int, error)        { return c.tls.Write(p) }
func (c *Conn) Close() error                       { return c.tls.Close() }
func (c *Conn) LocalAddr() net.Addr                { return c.tls.LocalAddr() }
func (c *Conn) RemoteAddr() net.Addr               { return c.tls.RemoteAddr() }
func (c *Conn) SetDeadline(t time.Time) error      { return c.tls.SetDeadline(t) }
func (c *Conn) SetReadDeadline(t time.Time) error  { return c.tls.SetReadDeadline(t) }
func (c *Conn) SetWriteDeadline(t time.Time) error { return c.tls.SetWriteDeadline(t) }
