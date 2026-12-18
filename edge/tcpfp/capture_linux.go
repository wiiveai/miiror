//go:build linux

package tcpfp

import (
	"fmt"
	"io"
	"net"
	"os"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/net/bpf"
)

const (
	ethPAll  = 0x0003
	ethPIP   = 0x0800
	ethPIPv6 = 0x86dd
)

// snapLen is the most of one packet the capture reads.
const snapLen = 256

func htons(v uint16) uint16 { return v<<8 | v>>8 }

// synFilter is the classic BPF program the kernel runs on every packet
// before copying it to the socket: keep TCP segments to port with SYN set
// and ACK clear, drop the rest. The socket is SOCK_DGRAM, so offsets
// start at the IP header on every kind of interface.
func synProgram(port uint16) []bpf.Instruction {
	// keep is how many bytes of a matching packet the kernel copies: the
	// longest IP and TCP headers are 60 bytes each, so 256 holds every
	// SYN's headers, and a flood of SYNs padded with data costs no more
	// socket buffer than a flood of bare ones.
	const keep, drop = snapLen, 0
	return []bpf.Instruction{
		/* 0 */ bpf.LoadExtension{Num: bpf.ExtProto},
		/* 1 */ bpf.JumpIf{Cond: bpf.JumpEqual, Val: ethPIP, SkipTrue: 1},
		/* 2 */ bpf.JumpIf{Cond: bpf.JumpEqual, Val: ethPIPv6, SkipTrue: 10, SkipFalse: 18},
		// IPv4: protocol, not a fragment, then the TCP header after IHL.
		/* 3 */ bpf.LoadAbsolute{Off: 9, Size: 1},
		/* 4 */ bpf.JumpIf{Cond: bpf.JumpNotEqual, Val: protoTCP, SkipTrue: 16},
		/* 5 */ bpf.LoadAbsolute{Off: 6, Size: 2},
		/* 6 */ bpf.JumpIf{Cond: bpf.JumpBitsSet, Val: 0x3fff, SkipTrue: 14},
		/* 7 */ bpf.LoadMemShift{Off: 0},
		/* 8 */ bpf.LoadIndirect{Off: 2, Size: 2},
		/* 9 */ bpf.JumpIf{Cond: bpf.JumpNotEqual, Val: uint32(port), SkipTrue: 11},
		/* 10 */ bpf.LoadIndirect{Off: 13, Size: 1},
		/* 11 */ bpf.ALUOpConstant{Op: bpf.ALUOpAnd, Val: flagSYN | flagACK},
		/* 12 */ bpf.JumpIf{Cond: bpf.JumpEqual, Val: flagSYN, SkipTrue: 7, SkipFalse: 8},
		// IPv6: next header straight after the fixed 40 bytes.
		/* 13 */ bpf.LoadAbsolute{Off: 6, Size: 1},
		/* 14 */ bpf.JumpIf{Cond: bpf.JumpNotEqual, Val: protoTCP, SkipTrue: 6},
		/* 15 */ bpf.LoadAbsolute{Off: 42, Size: 2},
		/* 16 */ bpf.JumpIf{Cond: bpf.JumpNotEqual, Val: uint32(port), SkipTrue: 4},
		/* 17 */ bpf.LoadAbsolute{Off: 53, Size: 1},
		/* 18 */ bpf.ALUOpConstant{Op: bpf.ALUOpAnd, Val: flagSYN | flagACK},
		/* 19 */ bpf.JumpIf{Cond: bpf.JumpEqual, Val: flagSYN, SkipFalse: 1},
		/* 20 */ bpf.RetConstant{Val: keep},
		/* 21 */ bpf.RetConstant{Val: drop},
	}
}

func synFilter(port uint16) ([]syscall.SockFilter, error) {
	raw, err := bpf.Assemble(synProgram(port))
	if err != nil {
		return nil, err
	}
	out := make([]syscall.SockFilter, len(raw))
	for i, r := range raw {
		out[i] = syscall.SockFilter{Code: r.Op, Jt: r.Jt, Jf: r.Jf, K: r.K}
	}
	return out, nil
}

// capture opens an AF_PACKET socket and calls fn with each inbound SYN to
// port until the returned Closer is closed.
func capture(port uint16, fn func(pkt []byte)) (io.Closer, error) {
	filter, err := synFilter(port)
	if err != nil {
		return nil, err
	}
	// Protocol 0 means the socket receives nothing until it is bound, so
	// no packet slips in ahead of the filter.
	fd, err := syscall.Socket(syscall.AF_PACKET, syscall.SOCK_DGRAM|syscall.SOCK_CLOEXEC|syscall.SOCK_NONBLOCK, 0)
	if err != nil {
		return nil, fmt.Errorf("tcpfp: packet socket (needs CAP_NET_RAW): %w", err)
	}
	prog := syscall.SockFprog{Len: uint16(len(filter)), Filter: &filter[0]}
	if _, _, errno := syscall.Syscall6(syscall.SYS_SETSOCKOPT, uintptr(fd), syscall.SOL_SOCKET, syscall.SO_ATTACH_FILTER,
		uintptr(unsafe.Pointer(&prog)), unsafe.Sizeof(prog), 0); errno != 0 {
		syscall.Close(fd)
		return nil, fmt.Errorf("tcpfp: attach filter: %w", errno)
	}
	if err := syscall.Bind(fd, &syscall.SockaddrLinklayer{Protocol: htons(ethPAll)}); err != nil {
		syscall.Close(fd)
		return nil, fmt.Errorf("tcpfp: bind packet socket: %w", err)
	}
	f := os.NewFile(uintptr(fd), "tcpfp")
	rc, err := f.SyscallConn()
	if err != nil {
		f.Close()
		return nil, err
	}
	go func() {
		buf := make([]byte, snapLen) // a SYN is 60 to 80 bytes
		for {
			var n int
			var from syscall.Sockaddr
			var rerr error
			err := rc.Read(func(fd uintptr) bool {
				n, from, rerr = syscall.Recvfrom(int(fd), buf, syscall.MSG_TRUNC)
				return rerr != syscall.EAGAIN
			})
			if err != nil {
				return // closed
			}
			if rerr != nil {
				continue
			}
			// A SYN that carries data (TCP Fast Open) is longer than the
			// buffer. Its headers are all there: read those.
			if n > len(buf) {
				n = len(buf)
			}
			// Leave out what this machine sends: its own calls to port 443.
			if ll, ok := from.(*syscall.SockaddrLinklayer); ok && ll.Pkttype == syscall.PACKET_OUTGOING {
				continue
			}
			fn(buf[:n])
		}
	}()
	return f, nil
}

// tcpInfoRTT is the kernel's round-trip time for a connection that has
// just been accepted. At that moment it has one sample: the time from the
// edge's SYN-ACK to the visitor's ACK. It is 0 when the kernel has none
// (a SYN cookie, or a retransmitted SYN-ACK without timestamps).
func tcpInfoRTT(c net.Conn) time.Duration {
	tc, ok := c.(*net.TCPConn)
	if !ok {
		return 0
	}
	rc, err := tc.SyscallConn()
	if err != nil {
		return 0
	}
	var info syscall.TCPInfo
	size := uint32(unsafe.Sizeof(info))
	var errno syscall.Errno
	if rc.Control(func(fd uintptr) {
		_, _, errno = syscall.Syscall6(syscall.SYS_GETSOCKOPT, fd, syscall.IPPROTO_TCP, syscall.TCP_INFO,
			uintptr(unsafe.Pointer(&info)), uintptr(unsafe.Pointer(&size)), 0)
	}) != nil || errno != 0 {
		return 0
	}
	return time.Duration(info.Rtt) * time.Microsecond
}
