package h2fp

import (
	"bytes"
	"testing"

	"golang.org/x/net/http2"
	"golang.org/x/net/http2/hpack"
)

type client struct {
	buf bytes.Buffer
	fr  *http2.Framer
}

func newClient() *client {
	c := &client{}
	c.buf.WriteString(preface)
	c.fr = http2.NewFramer(&c.buf, nil)
	return c
}

func block(names ...string) []byte {
	var b bytes.Buffer
	enc := hpack.NewEncoder(&b)
	for _, n := range names {
		enc.WriteField(hpack.HeaderField{Name: n, Value: "x"})
	}
	return b.Bytes()
}

// chrome writes what Chrome sends before its first request.
func chrome() *client {
	c := newClient()
	c.fr.WriteSettings(
		http2.Setting{ID: http2.SettingHeaderTableSize, Val: 65536},
		http2.Setting{ID: http2.SettingEnablePush, Val: 0},
		http2.Setting{ID: http2.SettingInitialWindowSize, Val: 6291456},
		http2.Setting{ID: http2.SettingMaxHeaderListSize, Val: 262144},
	)
	c.fr.WriteWindowUpdate(0, 15663105)
	c.fr.WriteHeaders(http2.HeadersFrameParam{
		StreamID:      1,
		BlockFragment: block(":method", ":authority", ":scheme", ":path", "user-agent", "accept"),
		EndHeaders:    true,
		EndStream:     true,
		Priority:      http2.PriorityParam{Exclusive: true, Weight: 255},
	})
	return c
}

const chromeFP = "1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p"

func TestChrome(t *testing.T) {
	var p Parser
	p.Write(chrome().buf.Bytes())
	if fp, ok := p.Fingerprint(); !ok || fp != chromeFP {
		t.Fatalf("got %q %v, want %q", fp, ok, chromeFP)
	}
	if !p.Done() {
		t.Error("parser still wants bytes after the first request")
	}
}

// The result must not depend on how the bytes are split across reads.
func TestByteAtATime(t *testing.T) {
	var p Parser
	for _, b := range chrome().buf.Bytes() {
		if _, ok := p.Fingerprint(); ok {
			t.Fatal("fingerprint ready before the headers ended")
		}
		p.Write([]byte{b})
	}
	if fp, _ := p.Fingerprint(); fp != chromeFP {
		t.Fatalf("got %q, want %q", fp, chromeFP)
	}
}

// Firefox-style: SETTINGS order differs, PRIORITY frames come first, and the
// pseudo-headers are in another order.
func TestPriorityFramesAndOrder(t *testing.T) {
	c := newClient()
	c.fr.WriteSettings(
		http2.Setting{ID: http2.SettingHeaderTableSize, Val: 65536},
		http2.Setting{ID: http2.SettingInitialWindowSize, Val: 131072},
		http2.Setting{ID: http2.SettingMaxFrameSize, Val: 16384},
	)
	c.fr.WriteWindowUpdate(0, 12517377)
	c.fr.WritePriority(3, http2.PriorityParam{StreamDep: 0, Weight: 200})
	c.fr.WritePriority(5, http2.PriorityParam{StreamDep: 3, Weight: 0, Exclusive: true})
	c.fr.WriteHeaders(http2.HeadersFrameParam{
		StreamID:      7,
		BlockFragment: block(":method", ":path", ":authority", ":scheme", "te"),
		EndHeaders:    true,
	})
	var p Parser
	p.Write(c.buf.Bytes())
	want := "1:65536;4:131072;5:16384|12517377|3:0:0:201,5:1:3:1|m,p,a,s"
	if fp, ok := p.Fingerprint(); !ok || fp != want {
		t.Fatalf("got %q %v, want %q", fp, ok, want)
	}
}

func TestContinuationPaddingAndNoWindowUpdate(t *testing.T) {
	c := newClient()
	c.fr.WriteSettings(http2.Setting{ID: http2.SettingMaxConcurrentStreams, Val: 100})
	c.fr.WriteSettingsAck()
	hb := block(":method", ":scheme", ":authority", ":path")
	c.fr.WriteHeaders(http2.HeadersFrameParam{StreamID: 1, BlockFragment: hb[:3], PadLength: 7})
	c.fr.WriteContinuation(1, true, hb[3:])
	// Anything after the first request is ignored.
	c.fr.WriteWindowUpdate(0, 999)
	var p Parser
	p.Write(c.buf.Bytes())
	want := "3:100|00|0|m,s,a,p"
	if fp, ok := p.Fingerprint(); !ok || fp != want {
		t.Fatalf("got %q %v, want %q", fp, ok, want)
	}
}

func TestNotHTTP2(t *testing.T) {
	for _, in := range []string{
		"GET / HTTP/1.1\r\nHost: example.com\r\n\r\n",
		"PRI * HTTP/2.0\r\n\r\nXX\r\n\r\n",
	} {
		var p Parser
		p.Write([]byte(in))
		if _, ok := p.Fingerprint(); ok || !p.Done() {
			t.Errorf("%q: got a fingerprint or parser not done", in)
		}
	}
}

// A client that never finishes its headers can't make the parser hold more
// than the cap.
func TestBounded(t *testing.T) {
	c := newClient()
	c.fr.WriteSettings()
	c.fr.WriteHeaders(http2.HeadersFrameParam{StreamID: 1, BlockFragment: make([]byte, 16000)})
	for i := 0; i < 40; i++ {
		c.fr.WriteContinuation(1, false, make([]byte, 16000))
	}
	var p Parser
	p.Write(c.buf.Bytes())
	if _, ok := p.Fingerprint(); ok || !p.Done() {
		t.Fatal("oversized header block was not dropped")
	}
	if p.pending != nil || p.block != nil {
		t.Fatal("buffers kept after giving up")
	}
}

func FuzzParser(f *testing.F) {
	f.Add(chrome().buf.Bytes())
	f.Fuzz(func(t *testing.T, b []byte) {
		var p Parser
		p.Write(b)
		p.Fingerprint()
	})
}
