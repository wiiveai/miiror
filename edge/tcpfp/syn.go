// Package tcpfp reads what a visitor's TCP stack gives away before any
// byte of TLS: the operating system family (from the SYN's TTL, window,
// MSS and option order, the way p0f does), how many hops away they are,
// and the handshake's round-trip time.
//
// Nothing here is written anywhere. A SYN is held in memory for 30
// seconds, or for as long as its connection stays open, and then dropped.
package tcpfp

import (
	"encoding/binary"
	"net/netip"
	"strings"
)

// SYN is the part of a connection's first packet that differs between
// operating systems.
type SYN struct {
	Src     netip.AddrPort
	DstPort uint16
	TTL     uint8  // as it arrived (hop limit on IPv6)
	Window  uint16 // unscaled
	MSS     uint16 // 0 if the option is absent
	WScale  int    // -1 if the option is absent
	Options string // option kinds in order, p0f names: "mss,nop,ws,nop,nop,sok"
}

const (
	protoTCP = 6
	flagSYN  = 0x02
	flagACK  = 0x10
	flagRST  = 0x04
	flagFIN  = 0x01
)

// Parse reads a packet that starts at its IP header. It reports false for
// anything that is not the first SYN of a TCP connection.
func Parse(p []byte) (SYN, bool) {
	var s SYN
	if len(p) < 1 {
		return s, false
	}
	var tcp []byte
	switch p[0] >> 4 {
	case 4:
		ihl := int(p[0]&0x0f) * 4
		if ihl < 20 || len(p) < ihl || p[9] != protoTCP {
			return s, false
		}
		if binary.BigEndian.Uint16(p[6:])&0x3fff != 0 { // a fragment
			return s, false
		}
		s.TTL = p[8]
		src, _ := netip.AddrFromSlice(p[12:16])
		s.Src = netip.AddrPortFrom(src, 0)
		tcp = p[ihl:]
	case 6:
		// A SYN behind an extension header is not something a browser sends.
		if len(p) < 40 || p[6] != protoTCP {
			return s, false
		}
		s.TTL = p[7]
		src, _ := netip.AddrFromSlice(p[8:24])
		s.Src = netip.AddrPortFrom(src.Unmap(), 0)
		tcp = p[40:]
	default:
		return s, false
	}
	if len(tcp) < 20 {
		return s, false
	}
	if tcp[13]&(flagSYN|flagACK|flagRST|flagFIN) != flagSYN {
		return s, false
	}
	off := int(tcp[12]>>4) * 4
	if off < 20 || len(tcp) < off {
		return s, false
	}
	s.Src = netip.AddrPortFrom(s.Src.Addr(), binary.BigEndian.Uint16(tcp[0:]))
	s.DstPort = binary.BigEndian.Uint16(tcp[2:])
	s.Window = binary.BigEndian.Uint16(tcp[14:])
	s.WScale = -1

	var names []string
	opts := tcp[20:off]
	for len(opts) > 0 {
		kind := opts[0]
		if kind == 0 { // end of list: what follows is padding
			names = append(names, "eol")
			break
		}
		if kind == 1 {
			names = append(names, "nop")
			opts = opts[1:]
			continue
		}
		if len(opts) < 2 || opts[1] < 2 || int(opts[1]) > len(opts) {
			return s, false
		}
		body := opts[2:opts[1]]
		switch kind {
		case 2:
			if len(body) != 2 {
				return s, false
			}
			s.MSS = binary.BigEndian.Uint16(body)
			names = append(names, "mss")
		case 3:
			if len(body) != 1 {
				return s, false
			}
			s.WScale = int(body[0])
			names = append(names, "ws")
		case 4:
			names = append(names, "sok")
		case 8:
			names = append(names, "ts")
		default:
			names = append(names, "?")
		}
		opts = opts[opts[1]:]
	}
	s.Options = strings.Join(names, ",")
	return s, true
}
