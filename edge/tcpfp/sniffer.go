package tcpfp

import (
	"errors"
	"fmt"
	"io"
	"net"
	"sync"
	"time"
)

// ErrUnsupported is returned by Start where the capture is not built:
// anywhere but Linux.
var ErrUnsupported = errors.New("tcpfp: SYN capture needs Linux")

// Sniffer captures the SYN of each new connection to one port and joins
// it to the connection the listener accepts. A nil *Sniffer is valid and
// reads nothing: its Listener returns the listener unchanged and its
// Lookup returns nil, so a caller need not care whether Start worked.
type Sniffer struct {
	t      *table
	closer io.Closer
	stop   chan struct{}
	once   sync.Once
}

// sweepEvery is how often the timer drops SYNs that have waited synTTL.
var sweepEvery = synTTL / 6

// openCapture and handshakeRTT are the two things only Linux provides.
// They are variables so tests can stand in for them.
var (
	openCapture  = capture
	handshakeRTT = tcpInfoRTT
)

// Start begins capturing SYNs sent to the port addr names, on every
// interface. It needs CAP_NET_RAW. Without it Start returns an error and
// the caller carries on with a nil Sniffer.
func Start(addr net.Addr) (*Sniffer, error) {
	ta, ok := addr.(*net.TCPAddr)
	if !ok || ta.Port <= 0 || ta.Port > 65535 {
		return nil, fmt.Errorf("tcpfp: %v is not a TCP address with a port", addr)
	}
	s := &Sniffer{t: newTable()}
	port := uint16(ta.Port)
	c, err := openCapture(port, func(pkt []byte) {
		if syn, ok := Parse(pkt); ok && syn.DstPort == port {
			s.t.add(syn)
		}
	})
	if err != nil {
		return nil, err
	}
	s.closer = c
	s.stop = make(chan struct{})
	tick := time.NewTicker(sweepEvery)
	go func() {
		defer tick.Stop()
		for {
			select {
			case <-s.stop:
				return
			case <-tick.C:
				s.t.sweep()
			}
		}
	}()
	return s, nil
}

// Close stops the capture.
func (s *Sniffer) Close() error {
	if s == nil || s.closer == nil {
		return nil
	}
	s.once.Do(func() { close(s.stop) })
	return s.closer.Close()
}

// Lookup returns what is known about the open connection from remote, a
// "host:port" as in http.Request.RemoteAddr, or nil.
func (s *Sniffer) Lookup(remote string) *Readout {
	if s == nil {
		return nil
	}
	key, ok := parseKey(remote)
	if !ok {
		return nil
	}
	return s.t.lookup(key)
}

// Listener wraps ln so each accepted connection claims its SYN and has
// its handshake round-trip time read. Wrap the TCP listener itself,
// underneath anything that does TLS.
func (s *Sniffer) Listener(ln net.Listener) net.Listener {
	if s == nil {
		return ln
	}
	return &listener{Listener: ln, s: s}
}

type listener struct {
	net.Listener
	s *Sniffer
}

func (l *listener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	key, ok := addrKey(c.RemoteAddr())
	if !ok {
		return c, nil
	}
	entry := l.s.t.open(key, handshakeRTT(c))
	return &conn{Conn: c, forget: func() { l.s.t.close(key, entry) }}, nil
}

// conn forgets its entry when it closes.
type conn struct {
	net.Conn
	once   sync.Once
	forget func()
}

func (c *conn) Close() error {
	c.once.Do(c.forget)
	return c.Conn.Close()
}
