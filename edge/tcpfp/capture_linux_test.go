//go:build linux

package tcpfp

import (
	"errors"
	"net"
	"syscall"
	"testing"
	"time"

	"golang.org/x/net/bpf"
)

// The kernel filter, run in x/net's BPF machine. That machine has no
// "protocol" extension, so the first instruction is swapped for the value
// the kernel would have loaded.
func TestFilter(t *testing.T) {
	run := func(proto uint32, pkt []byte) bool {
		t.Helper()
		prog := synProgram(443)
		prog[0] = bpf.LoadConstant{Dst: bpf.RegA, Val: proto}
		vm, err := bpf.NewVM(prog)
		if err != nil {
			t.Fatal(err)
		}
		n, err := vm.Run(pkt)
		if err != nil {
			t.Fatal(err)
		}
		return n > 0
	}
	mut := func(b []byte, f func(b []byte)) []byte {
		b = append([]byte(nil), b...)
		f(b)
		return b
	}
	v4, v6 := recorded(t, "linux"), recorded(t, "ios")
	for _, tc := range []struct {
		name  string
		proto uint32
		pkt   []byte
		keep  bool
	}{
		{"v4 SYN", ethPIP, v4, true},
		{"v6 SYN", ethPIPv6, v6, true},
		{"v4 SYN with IP options", ethPIP, append(append(mut(v4[:20], func(b []byte) { b[0] = 0x46 }), 1, 1, 1, 1), v4[20:]...), true},
		{"v4 SYN-ACK", ethPIP, mut(v4, func(b []byte) { b[33] = 0x12 }), false},
		{"v4 ACK", ethPIP, mut(v4, func(b []byte) { b[33] = 0x10 }), false},
		{"v4 other port", ethPIP, mut(v4, func(b []byte) { b[23] = 80 }), false},
		{"v4 UDP", ethPIP, mut(v4, func(b []byte) { b[9] = 17 }), false},
		{"v4 fragment", ethPIP, mut(v4, func(b []byte) { b[7] = 8 }), false},
		{"v6 ACK", ethPIPv6, mut(v6, func(b []byte) { b[53] = 0x10 }), false},
		{"v6 other port", ethPIPv6, mut(v6, func(b []byte) { b[43] = 80 }), false},
		{"v6 UDP", ethPIPv6, mut(v6, func(b []byte) { b[6] = 17 }), false},
		{"ARP", 0x0806, v4, false},
	} {
		if got := run(tc.proto, tc.pkt); got != tc.keep {
			t.Errorf("%s: kept = %v, want %v", tc.name, got, tc.keep)
		}
	}
	if _, err := synFilter(443); err != nil {
		t.Error(err)
	}
}

// The real thing over loopback: a packet socket, this kernel's own SYN,
// and TCP_INFO, once over IPv4 and once over IPv6. Skipped where the test
// may not open a packet socket.
func TestLiveCapture(t *testing.T) {
	if snapLen != snapLenForTest {
		t.Fatalf("snapLen = %d, the fuzz test assumes %d", snapLen, snapLenForTest)
	}
	for _, host := range []string{"127.0.0.1", "[::1]"} {
		t.Run(host, func(t *testing.T) { liveCapture(t, host) })
	}
}

func liveCapture(t *testing.T, host string) {
	ln, err := net.Listen("tcp", host+":0")
	if err != nil {
		t.Skipf("no %s here: %v", host, err)
	}
	defer ln.Close()
	s, err := Start(ln.Addr())
	if errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES) || errors.Is(err, syscall.EAFNOSUPPORT) {
		t.Skipf("no packet socket here: %v", err)
	}
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	wrapped := s.Listener(ln)

	// A connection to another port must not show up.
	elsewhere, err := net.Listen("tcp", host+":0")
	if err != nil {
		t.Fatal(err)
	}
	defer elsewhere.Close()
	if c, err := net.Dial("tcp", elsewhere.Addr().String()); err == nil {
		defer c.Close()
	}

	client, err := net.Dial("tcp", ln.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	server, err := wrapped.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()

	var got *Readout
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); time.Sleep(5 * time.Millisecond) {
		if got = s.Lookup(server.RemoteAddr().String()); got != nil && got.Hops != nil {
			break
		}
	}
	if got == nil || got.OS != Linux || got.Hops == nil || *got.Hops != 0 {
		t.Fatalf("readout = %+v, want Linux at 0 hops", got)
	}
	if got.RTTMs <= 0 || got.RTTMs > 1000 || got.DistanceKm <= 0 {
		t.Errorf("rtt = %v ms, distance = %v km", got.RTTMs, got.DistanceKm)
	}
	s.t.mu.Lock()
	n := len(s.t.pending)
	s.t.mu.Unlock()
	if n != 0 {
		t.Errorf("%d SYNs pending, want 0: the other port leaked in", n)
	}
	s.Close()
}
