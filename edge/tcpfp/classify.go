package tcpfp

// The names Classify returns. Every current macOS and iOS release sends
// the same SYN (both are the XNU kernel), so the packet alone says "an
// Apple device" and no more. The split is left to signals that can make
// it. The older layouts that p0f does tell apart keep their own names.
const (
	Windows = "Windows"
	Linux   = "Linux"
	Android = "Android"
	MacOS   = "macOS"
	IOS     = "iOS"
	Apple   = "macOS or iOS"
)

// Option layouts, in p0f's notation.
const (
	layoutNT    = "mss,nop,ws,nop,nop,sok"        // Windows 7 to 11
	layoutNTts  = "mss,nop,ws,sok,ts"             // Windows with timestamps turned on
	layoutLinux = "mss,sok,ts,nop,ws"             // Linux 2.6 and later, Android
	layoutXNU   = "mss,nop,ws,nop,nop,ts,sok,eol" // macOS, iOS
)

// maxHops is the longest path believed. p0f uses the same limit: past it
// the initial TTL guess is more likely wrong than the path that long.
const maxHops = 35

// InitialTTL guesses the TTL the sender started with: the smallest of the
// values operating systems use that the observed one fits under.
func InitialTTL(observed uint8) int {
	switch {
	case observed <= 64:
		return 64
	case observed <= 128:
		return 128
	}
	return 255
}

// Hops is the initial TTL guess minus the observed TTL: the number of
// routers that each took 1 off on the way. It reports false when the
// answer is not believable.
func (s SYN) Hops() (int, bool) {
	h := InitialTTL(s.TTL) - int(s.TTL)
	if s.TTL == 0 || h > maxHops {
		return 0, false
	}
	return h, true
}

// Classify names the operating system family whose TCP stack wrote the
// SYN, or "" when the SYN fits none of the signatures. It never falls
// back to a nearest match.
//
// The signatures, as p0f would write them (ttl:window,scale:layout):
//
//	Windows       128:*,*:mss,nop,ws,nop,nop,sok   and   128:*,*:mss,nop,ws,sok,ts
//	Linux         64:mss*n,*:mss,sok,ts,nop,ws
//	Android       64:65535,*:mss,sok,ts,nop,ws
//	macOS or iOS  64:65535,*:mss,nop,ws,nop,nop,ts,sok,eol
//	iOS (to 6)    64:65535,2:<same layout>
//	macOS (10.x)  64:65535,1 or 3:<same layout>
//
// Linux rounds its first window down to a multiple of the MSS. Android is
// the same kernel but opens with a larger first window, which the 16-bit
// field caps at 65535, and that is no multiple of any MSS in use.
func Classify(s SYN) string {
	hops, ok := s.Hops()
	if !ok || s.MSS == 0 || s.WScale < 0 || s.WScale > 14 {
		return ""
	}
	initial := int(s.TTL) + hops
	switch s.Options {
	case layoutNT, layoutNTts:
		if initial == 128 {
			return Windows
		}
	case layoutLinux:
		if initial != 64 {
			return ""
		}
		if s.Window%s.MSS == 0 {
			return Linux
		}
		if s.Window == 65535 {
			return Android
		}
	case layoutXNU:
		if initial != 64 || s.Window != 65535 {
			return ""
		}
		switch s.WScale {
		case 2:
			return IOS
		case 1, 3:
			return MacOS
		}
		return Apple
	}
	return ""
}
