// Package h2fp builds an HTTP/2 client fingerprint by watching the bytes a
// client sends at the start of a connection. It only reads: the real HTTP/2
// server gets the same bytes and never knows.
//
// The fingerprint uses the Akamai layout, S|WU|P|PS:
//
//	S   the SETTINGS the client sent, id:value joined by ";" in wire order
//	WU  the connection-level WINDOW_UPDATE increment, or 00
//	P   PRIORITY frames as stream:exclusive:dependency:weight joined by ",", or 0
//	PS  first letters of the pseudo-headers of the first request, in order
//
// Chrome gives 1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p.
//
// Only frames up to the end of the first request's header block count, so
// the value is fixed by the time the first request reaches a handler.
package h2fp

import (
	"encoding/binary"
	"fmt"
	"strings"

	"golang.org/x/net/http2/hpack"
)

const preface = "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"

const (
	frameHeaders      = 0x1
	framePriority     = 0x2
	frameSettings     = 0x4
	frameWindowUpdate = 0x8
	frameContinuation = 0x9

	flagAck        = 0x1
	flagEndHeaders = 0x4
	flagPadded     = 0x8
	flagPriority   = 0x20

	frameHeaderLen = 9
	// maxPending bounds what a client can make the parser hold. A frame or
	// header block bigger than this ends parsing without a fingerprint.
	maxPending = 1 << 18
	// maxSeen bounds how many bytes the parser looks at in all. A client
	// that never sends a request, only frame after frame, gets no
	// fingerprint and costs nothing more.
	maxSeen = 1 << 18
	// No browser comes near these. They keep the fingerprint, and so the
	// log line and the readout, a few hundred bytes at most.
	maxSettings   = 32
	maxPriorities = 32
	maxPseudo     = 8
)

// Parser consumes the client's side of an HTTP/2 connection. It is not safe
// for concurrent use.
type Parser struct {
	seen       int
	pending    []byte
	prefaced   bool
	done       bool
	ok         bool
	inHeaders  bool
	block      []byte
	settings   []string
	gotSetting bool
	window     uint32
	priorities []string
	pseudo     []string
}

// Done reports whether the parser needs no more bytes.
func (p *Parser) Done() bool { return p.done }

// Fingerprint returns the fingerprint once the first request's headers have
// been seen. ok is false before that, or if the bytes were not HTTP/2.
func (p *Parser) Fingerprint() (fp string, ok bool) {
	if !p.ok {
		return "", false
	}
	wu := "00"
	if p.window != 0 {
		wu = fmt.Sprint(p.window)
	}
	pr := "0"
	if len(p.priorities) > 0 {
		pr = strings.Join(p.priorities, ",")
	}
	return strings.Join(p.settings, ";") + "|" + wu + "|" + pr + "|" + strings.Join(p.pseudo, ","), true
}

// Write feeds the next bytes read from the client. It never fails: bytes
// that don't parse just end the fingerprint.
func (p *Parser) Write(b []byte) (int, error) {
	if p.done {
		return len(b), nil
	}
	if p.seen += len(b); p.seen > maxSeen {
		p.finish(false)
		return len(b), nil
	}
	p.pending = append(p.pending, b...)
	p.parse()
	if !p.done && len(p.pending)+len(p.block) > maxPending {
		p.finish(false)
	}
	return len(b), nil
}

func (p *Parser) finish(ok bool) {
	p.done, p.ok = true, ok
	p.pending, p.block = nil, nil
}

func (p *Parser) parse() {
	if !p.prefaced {
		if len(p.pending) < len(preface) {
			if !strings.HasPrefix(preface, string(p.pending)) {
				p.finish(false)
			}
			return
		}
		if string(p.pending[:len(preface)]) != preface {
			p.finish(false)
			return
		}
		p.prefaced = true
		p.pending = p.pending[len(preface):]
	}
	for !p.done && len(p.pending) >= frameHeaderLen {
		length := int(p.pending[0])<<16 | int(p.pending[1])<<8 | int(p.pending[2])
		if length > maxPending {
			p.finish(false)
			return
		}
		if len(p.pending) < frameHeaderLen+length {
			return
		}
		typ, flags := p.pending[3], p.pending[4]
		stream := binary.BigEndian.Uint32(p.pending[5:9]) & 0x7fffffff
		payload := p.pending[frameHeaderLen : frameHeaderLen+length]
		p.frame(typ, flags, stream, payload)
		if !p.done {
			p.pending = p.pending[frameHeaderLen+length:]
		}
	}
}

func (p *Parser) frame(typ, flags byte, stream uint32, b []byte) {
	if p.inHeaders {
		// Only CONTINUATION may follow HEADERS without END_HEADERS.
		if typ != frameContinuation {
			p.finish(false)
			return
		}
		p.block = append(p.block, b...)
		if flags&flagEndHeaders != 0 {
			p.headers()
		}
		return
	}
	switch typ {
	case frameSettings:
		if flags&flagAck != 0 || p.gotSetting {
			return
		}
		p.gotSetting = true
		if len(b)/6 > maxSettings {
			p.finish(false)
			return
		}
		for ; len(b) >= 6; b = b[6:] {
			p.settings = append(p.settings, fmt.Sprintf("%d:%d",
				binary.BigEndian.Uint16(b), binary.BigEndian.Uint32(b[2:])))
		}
	case frameWindowUpdate:
		if stream == 0 && p.window == 0 && len(b) == 4 {
			p.window = binary.BigEndian.Uint32(b) & 0x7fffffff
		}
	case framePriority:
		if len(b) == 5 {
			if len(p.priorities) == maxPriorities {
				p.finish(false)
				return
			}
			dep := binary.BigEndian.Uint32(b)
			p.priorities = append(p.priorities, fmt.Sprintf("%d:%d:%d:%d",
				stream, dep>>31, dep&0x7fffffff, int(b[4])+1))
		}
	case frameHeaders:
		if flags&flagPadded != 0 {
			if len(b) < 1 || int(b[0]) > len(b)-1 {
				p.finish(false)
				return
			}
			b = b[1 : len(b)-int(b[0])]
		}
		if flags&flagPriority != 0 {
			if len(b) < 5 {
				p.finish(false)
				return
			}
			b = b[5:]
		}
		p.block = append(p.block[:0], b...)
		if flags&flagEndHeaders != 0 {
			p.headers()
		} else {
			p.inHeaders = true
		}
	}
}

func (p *Parser) headers() {
	dec := hpack.NewDecoder(4096, func(f hpack.HeaderField) {
		if len(f.Name) > 1 && f.Name[0] == ':' && len(p.pseudo) <= maxPseudo {
			p.pseudo = append(p.pseudo, f.Name[1:2])
		}
	})
	if _, err := dec.Write(p.block); err != nil {
		p.finish(false)
		return
	}
	p.finish(p.gotSetting && len(p.pseudo) > 0 && len(p.pseudo) <= maxPseudo)
}
