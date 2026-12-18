// Package ja4 parses a raw TLS ClientHello and computes its JA4 fingerprint
// (https://github.com/FoxIO-LLC/ja4/blob/main/technical_details/JA4.md).
//
// It works on the bytes the client put on the wire, not on crypto/tls's
// parsed view, so the result is the same one any passive observer would get.
package ja4

import (
	"encoding/binary"
	"errors"
)

// Extension IDs the fingerprint or the family rules look at.
const (
	extServerName          = 0
	extSupportedGroups     = 10
	extSignatureAlgorithms = 13
	extALPN                = 16
	extCompressCertificate = 27
	extRecordSizeLimit     = 28
	extDelegatedCredential = 34
	extSupportedVersions   = 43
	extALPSOld             = 17513
	extALPSNew             = 17613
)

// Hello is the part of a ClientHello that fingerprinting needs. Lists keep
// wire order and still include GREASE values.
type Hello struct {
	LegacyVersion       uint16
	CipherSuites        []uint16
	Extensions          []uint16
	SupportedVersions   []uint16
	SignatureAlgorithms []uint16
	ALPN                []string
	CertCompression     []uint16
	HasSNI              bool
}

var (
	// ErrIncomplete means the bytes end before the ClientHello does.
	ErrIncomplete = errors.New("ja4: incomplete ClientHello")
	// ErrNotHello means the bytes are not a TLS ClientHello.
	ErrNotHello = errors.New("ja4: not a TLS ClientHello")
)

const (
	recordHeaderLen  = 5
	recordHandshake  = 22
	handshakeHello   = 1
	maxHandshakeSize = 1 << 16
)

// Message pulls the ClientHello handshake message out of the first TLS
// records of a connection. The hello may span several records. It returns
// ErrIncomplete while more bytes are needed.
func Message(stream []byte) ([]byte, error) {
	var msg []byte
	want := -1
	for {
		if want >= 0 && len(msg) >= want {
			return msg[:want], nil
		}
		if len(stream) < recordHeaderLen {
			return nil, ErrIncomplete
		}
		if stream[0] != recordHandshake || stream[1] != 3 {
			return nil, ErrNotHello
		}
		n := int(binary.BigEndian.Uint16(stream[3:5]))
		if n == 0 || n > 1<<14+256 {
			return nil, ErrNotHello
		}
		if len(stream) < recordHeaderLen+n {
			// Enough of the first fragment to reject a non-hello early.
			if want < 0 && len(stream) > recordHeaderLen && stream[recordHeaderLen] != handshakeHello {
				return nil, ErrNotHello
			}
			return nil, ErrIncomplete
		}
		msg = append(msg, stream[recordHeaderLen:recordHeaderLen+n]...)
		stream = stream[recordHeaderLen+n:]
		if want < 0 && len(msg) >= 4 {
			if msg[0] != handshakeHello {
				return nil, ErrNotHello
			}
			want = 4 + (int(msg[1])<<16 | int(msg[2])<<8 | int(msg[3]))
			if want > maxHandshakeSize {
				return nil, ErrNotHello
			}
		}
	}
}

// Parse reads the first TLS records of a connection and returns the
// ClientHello in them.
func Parse(stream []byte) (*Hello, error) {
	msg, err := Message(stream)
	if err != nil {
		return nil, err
	}
	return parseMessage(msg)
}

type reader struct {
	b   []byte
	bad bool
}

func (r *reader) take(n int) []byte {
	if r.bad || n < 0 || len(r.b) < n {
		r.bad = true
		return nil
	}
	out := r.b[:n]
	r.b = r.b[n:]
	return out
}

func (r *reader) u8() int {
	b := r.take(1)
	if b == nil {
		return 0
	}
	return int(b[0])
}

func (r *reader) u16() uint16 {
	b := r.take(2)
	if b == nil {
		return 0
	}
	return binary.BigEndian.Uint16(b)
}

func u16list(b []byte) []uint16 {
	out := make([]uint16, 0, len(b)/2)
	for ; len(b) >= 2; b = b[2:] {
		out = append(out, binary.BigEndian.Uint16(b))
	}
	return out
}

func parseMessage(msg []byte) (*Hello, error) {
	r := &reader{b: msg}
	r.take(4) // type and length, checked by Message
	h := &Hello{LegacyVersion: r.u16()}
	r.take(32)     // random
	r.take(r.u8()) // session id
	h.CipherSuites = u16list(r.take(int(r.u16())))
	r.take(r.u8()) // compression methods
	if r.bad {
		return nil, ErrNotHello
	}
	if len(r.b) == 0 {
		return h, nil // no extensions block at all
	}
	exts := &reader{b: r.take(int(r.u16()))}
	if r.bad {
		return nil, ErrNotHello
	}
	for len(exts.b) > 0 {
		id := exts.u16()
		data := exts.take(int(exts.u16()))
		if exts.bad {
			return nil, ErrNotHello
		}
		h.Extensions = append(h.Extensions, id)
		d := &reader{b: data}
		switch id {
		case extServerName:
			h.HasSNI = true
		case extSupportedVersions:
			h.SupportedVersions = u16list(d.take(d.u8()))
		case extSignatureAlgorithms:
			h.SignatureAlgorithms = u16list(d.take(int(d.u16())))
		case extCompressCertificate:
			h.CertCompression = u16list(d.take(d.u8()))
		case extALPN:
			list := &reader{b: d.take(int(d.u16()))}
			for len(list.b) > 0 && !list.bad {
				if p := list.take(list.u8()); p != nil {
					h.ALPN = append(h.ALPN, string(p))
				}
			}
		}
	}
	return h, nil
}

// IsGREASE reports whether v is one of the RFC 8701 reserved values.
func IsGREASE(v uint16) bool {
	return v&0x0f0f == 0x0a0a && v>>8 == v&0xff
}

func (h *Hello) hasExt(id uint16) bool {
	for _, e := range h.Extensions {
		if e == id {
			return true
		}
	}
	return false
}

func hasGREASE(list []uint16) bool {
	for _, v := range list {
		if IsGREASE(v) {
			return true
		}
	}
	return false
}
