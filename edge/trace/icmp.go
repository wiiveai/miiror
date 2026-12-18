package trace

import (
	"context"
	"crypto/rand"
	"encoding/binary"
	"net"
	"net/netip"
	"syscall"
	"time"
)

const (
	maxHops    = 30
	gap        = 20 * time.Millisecond   // between two probes
	retryAfter = 1000 * time.Millisecond // unanswered TTLs get one more probe
	grace      = 400 * time.Millisecond  // wait for slow routers once the visitor answered
	quiet      = 1000 * time.Millisecond // give up when nothing is left to send and nothing arrives
)

// payload rides in every probe, so whoever captures one can see what sent it.
var payload = []byte("miiror.com/trace")

// ICMP traces with echo requests, one per TTL, sent a few milliseconds
// apart instead of waiting for each answer. Routers on the path answer
// "time exceeded" and the visitor's address answers the echo. It needs
// CAP_NET_RAW and no other privilege.
//
// Every probe goes to the target and nowhere else: the address is fixed
// when Trace is called and Send is never given another one. A probe
// carries the fixed payload above and nothing about the visitor. Trace
// resolves no name and calls no service.
type ICMP struct {
	open func(v6 bool) (packetConn, error) // nil means a raw socket
}

// packetConn is the raw ICMP socket as the trace uses it.
type packetConn interface {
	Send(ttl int, msg []byte, dst netip.Addr) error
	Recv(buf []byte) (n int, from netip.Addr, err error)
	Close() error
}

type rawConn struct {
	*net.IPConn
	v6 bool
}

func openRaw(v6 bool) (packetConn, error) {
	network, local := "ip4:icmp", "0.0.0.0"
	if v6 {
		network, local = "ip6:ipv6-icmp", "::"
	}
	pc, err := net.ListenPacket(network, local)
	if err != nil {
		return nil, err
	}
	return &rawConn{pc.(*net.IPConn), v6}, nil
}

func (c *rawConn) Send(ttl int, msg []byte, dst netip.Addr) error {
	raw, err := c.SyscallConn()
	if err != nil {
		return err
	}
	level, opt := syscall.IPPROTO_IP, syscall.IP_TTL
	if c.v6 {
		level, opt = syscall.IPPROTO_IPV6, syscall.IPV6_UNICAST_HOPS
	}
	var serr error
	if err := raw.Control(func(fd uintptr) { serr = syscall.SetsockoptInt(int(fd), level, opt, ttl) }); err != nil {
		return err
	}
	if serr != nil {
		return serr
	}
	_, err = c.WriteToIP(msg, &net.IPAddr{IP: dst.AsSlice()})
	return err
}

func (c *rawConn) Recv(buf []byte) (int, netip.Addr, error) {
	n, from, err := c.ReadFromIP(buf)
	if err != nil {
		return 0, netip.Addr{}, err
	}
	addr, _ := netip.AddrFromSlice(from.IP)
	return n, addr.Unmap(), nil
}

const (
	kindHop  = iota // a router: time exceeded
	kindWall        // a router that refuses to pass the probe on: unreachable
	kindYou         // the echo reply
)

type reply struct {
	seq  uint16
	kind int
	from netip.Addr
	at   time.Time
}

func (t *ICMP) Trace(ctx context.Context, target netip.Addr) ([]Probe, error) {
	target = target.Unmap().WithZone("")
	v6 := target.Is6()
	open := t.open
	if open == nil {
		open = openRaw
	}
	pc, err := open(v6)
	if err != nil {
		return nil, err
	}
	defer pc.Close()
	// A random id for each trace, so someone off the path can't work out
	// which id to put in a forged answer from the ones they were given.
	var idb [2]byte
	rand.Read(idb[:])
	id := binary.BigEndian.Uint16(idb[:])

	// The reader ends when pc is closed on return.
	replies := make(chan reply, 4*maxHops)
	go func() {
		buf := make([]byte, 1500)
		for {
			n, addr, err := pc.Recv(buf)
			if err != nil {
				return
			}
			at := time.Now()
			if seq, kind, ok := parse(v6, buf[:n], addr, target, id); ok {
				select {
				case replies <- reply{seq, kind, addr, at}:
				default:
				}
			}
		}
	}()

	var (
		sent     = map[uint16]time.Time{}
		got      = map[int]Probe{}
		horizon  = maxHops // no point probing past this TTL
		dest     int       // TTL at which the visitor answered, 0 if not yet
		destRTT  time.Duration
		destAt   time.Time
		wall     Probe // the lowest TTL answered with "unreachable", if any
		queue    []uint16
		retried  bool
		sends    int
		lastSeen = time.Now()
	)
	for ttl := 1; ttl <= maxHops; ttl++ {
		queue = append(queue, uint16(ttl))
	}
	tick := time.NewTicker(gap)
	defer tick.Stop()
	retry := time.NewTimer(retryAfter)
	defer retry.Stop()

loop:
	for {
		if dest > 0 {
			missing := false
			for ttl := 1; ttl < dest; ttl++ {
				if _, ok := got[ttl]; !ok {
					missing = true
					break
				}
			}
			if !missing {
				break
			}
		}
		select {
		case <-ctx.Done():
			break loop
		case <-retry.C:
			for ttl := 1; ttl <= horizon; ttl++ {
				if _, ok := got[ttl]; !ok && ttl != dest && ttl != wall.TTL {
					queue = append(queue, 1<<8|uint16(ttl))
				}
			}
			retried = true
		case now := <-tick.C:
			for len(queue) > 0 {
				seq := queue[0]
				queue = queue[1:]
				ttl := int(seq & 0xff)
				if _, ok := got[ttl]; ok || ttl > horizon || (dest > 0 && ttl >= dest) {
					continue
				}
				sent[seq] = time.Now()
				if err := pc.Send(ttl, echo(v6, id, seq), target); err != nil {
					// No way out at all (no route, no IPv6, a local
					// filter): say so now instead of waiting out the
					// budget for answers to probes that never left.
					if sends == 0 {
						return nil, err
					}
					delete(sent, seq)
				} else {
					sends++
				}
				lastSeen = now
				break
			}
			if dest > 0 && now.Sub(destAt) > grace {
				break loop
			}
			if len(queue) == 0 && retried && now.Sub(lastSeen) > quiet {
				break loop
			}
		case r := <-replies:
			at, ok := sent[r.seq]
			ttl := int(r.seq & 0xff)
			if !ok || ttl < 1 || ttl > maxHops {
				continue
			}
			lastSeen = r.at
			rtt := r.at.Sub(at)
			if r.kind == kindYou || r.from == target {
				if dest == 0 || ttl < dest {
					dest, destRTT, destAt = ttl, rtt, r.at
				}
				horizon = min(horizon, ttl)
				continue
			}
			if r.kind == kindWall {
				// The router that refuses one probe refuses every probe
				// with a higher TTL too, so only the lowest TTL says
				// where it is. The rest are the same router again.
				if wall.TTL == 0 || ttl < wall.TTL {
					wall = Probe{TTL: ttl, Addr: r.from, RTT: rtt}
				}
				horizon = min(horizon, ttl)
				continue
			}
			if _, dup := got[ttl]; !dup {
				got[ttl] = Probe{TTL: ttl, Addr: r.from, RTT: rtt}
			}
		}
	}

	// Nothing past the visitor, and nothing past a router that refused to
	// pass the probes on: an answer from out there is not a hop on the way.
	last := maxHops
	if dest > 0 {
		last = dest - 1
	} else if wall.TTL > 0 {
		last = wall.TTL - 1
	}
	var out []Probe
	for ttl := 1; ttl <= last; ttl++ {
		if p, ok := got[ttl]; ok {
			out = append(out, p)
		}
	}
	switch {
	case dest > 0:
		out = append(out, Probe{TTL: dest, RTT: destRTT, You: true})
	case wall.TTL > 0 && (len(out) == 0 || out[len(out)-1].Addr != wall.Addr):
		// Listed once, and not at all when it is the hop just listed.
		out = append(out, wall)
	}
	return out, nil
}

// ICMP message types, v4 and v6.
const (
	v4EchoReply, v4Unreachable, v4Echo, v4Exceeded = 0, 3, 8, 11
	v6Unreachable, v6Exceeded, v6Echo, v6EchoReply = 1, 3, 128, 129
)

// echo builds an echo request. The kernel fills in the ICMPv6 checksum.
func echo(v6 bool, id, seq uint16) []byte {
	b := make([]byte, 8, 8+len(payload))
	b[0] = v4Echo
	if v6 {
		b[0] = v6Echo
	}
	binary.BigEndian.PutUint16(b[4:], id)
	binary.BigEndian.PutUint16(b[6:], seq)
	b = append(b, payload...)
	if !v6 {
		var sum uint32
		for i := 0; i+1 < len(b); i += 2 {
			sum += uint32(b[i])<<8 | uint32(b[i+1])
		}
		for sum>>16 != 0 {
			sum = sum&0xffff + sum>>16
		}
		binary.BigEndian.PutUint16(b[2:], ^uint16(sum))
	}
	return b
}

// parse decides whether an ICMP message (no IP header) from from answers
// one of this trace's probes: an echo reply from the target, or an error
// that quotes an echo request this trace sent to the target. The socket
// sees every ICMP message the host receives, so anything else is dropped.
func parse(v6 bool, b []byte, from, target netip.Addr, id uint16) (seq uint16, kind int, ok bool) {
	if len(b) < 8 {
		return 0, 0, false
	}
	echoReply, unreachable, exceeded, request := v4EchoReply, v4Unreachable, v4Exceeded, v4Echo
	if v6 {
		echoReply, unreachable, exceeded, request = v6EchoReply, v6Unreachable, v6Exceeded, v6Echo
	}
	switch int(b[0]) {
	case echoReply:
		if from != target || binary.BigEndian.Uint16(b[4:]) != id {
			return 0, 0, false
		}
		return binary.BigEndian.Uint16(b[6:]), kindYou, true
	case exceeded:
		kind = kindHop
	case unreachable:
		kind = kindWall
	default:
		return 0, 0, false
	}
	// The error quotes the packet that caused it: IP header, then at least
	// the first 8 bytes of our echo request.
	q := b[8:]
	var inner []byte
	var quoted netip.Addr
	if v6 {
		if len(q) < 48 || q[6] != 58 {
			return 0, 0, false
		}
		quoted, inner = netip.AddrFrom16([16]byte(q[24:40])), q[40:]
	} else {
		if len(q) < 20 || q[0]>>4 != 4 || q[9] != 1 {
			return 0, 0, false
		}
		ihl := int(q[0]&0xf) * 4
		if ihl < 20 || len(q) < ihl+8 {
			return 0, 0, false
		}
		quoted, inner = netip.AddrFrom4([4]byte(q[16:20])), q[ihl:]
	}
	if quoted != target || int(inner[0]) != request || binary.BigEndian.Uint16(inner[4:]) != id {
		return 0, 0, false
	}
	return binary.BigEndian.Uint16(inner[6:]), kind, true
}
