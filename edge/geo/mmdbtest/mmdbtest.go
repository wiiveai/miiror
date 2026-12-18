// Package mmdbtest writes tiny MaxMind-format databases for tests. Real
// databases are licensed files that are never committed (.gitignore blocks
// *.mmdb), so the tests build their own, with documentation addresses.
//
// It writes the simplest file a reader accepts: an IPv6 tree with 24-bit
// records, IPv4 under ::/96, no pointers in the data section.
package mmdbtest

import (
	"encoding/binary"
	"fmt"
	"math"
	"net/netip"
	"sort"
)

// DB is a database being built.
type DB struct {
	Type       string // metadata database_type, "DBIP-City-Lite"
	BuildEpoch uint64
	root       *node
	data       []byte
}

type node struct {
	child [2]*node
	leaf  bool
	off   int // leaf: where its record starts in the data section
}

// Insert maps every address in prefix to record. Values may be string,
// float64, bool, uint16, uint32, uint64, int (written as uint32),
// map[string]any and []any.
func (d *DB) Insert(prefix string, record map[string]any) {
	p := netip.MustParsePrefix(prefix).Masked()
	bits, b := p.Bits(), p.Addr().As16()
	if p.Addr().Is4() {
		bits += 96
		b = [16]byte{}
		v4 := p.Addr().As4()
		copy(b[12:], v4[:])
	}
	if d.root == nil {
		d.root = &node{}
	}
	n := d.root
	for i := 0; i < bits; i++ {
		bit := b[i/8] >> (7 - i%8) & 1
		if n.child[bit] == nil {
			n.child[bit] = &node{}
		}
		n = n.child[bit]
	}
	n.leaf, n.off = true, len(d.data)
	d.data = encode(d.data, record)
}

// Bytes returns the finished file.
func (d *DB) Bytes() []byte {
	if d.root == nil {
		d.root = &node{}
	}
	// Number the inner nodes breadth first. The root is node 0.
	var inner []*node
	index := map[*node]int{}
	for queue := []*node{d.root}; len(queue) > 0; queue = queue[1:] {
		n := queue[0]
		index[n] = len(inner)
		inner = append(inner, n)
		for _, c := range n.child {
			if c != nil && !c.leaf {
				queue = append(queue, c)
			}
		}
	}
	count := len(inner)
	out := make([]byte, 0, count*6+16+len(d.data)+256)
	for _, n := range inner {
		for _, c := range n.child {
			v := count // no data
			switch {
			case c == nil:
			case c.leaf:
				v = count + 16 + c.off
			default:
				v = index[c]
			}
			if v >= 1<<24 {
				panic("mmdbtest: database too large for 24-bit records")
			}
			out = append(out, byte(v>>16), byte(v>>8), byte(v))
		}
	}
	out = append(out, make([]byte, 16)...)
	out = append(out, d.data...)
	out = append(out, "\xab\xcd\xefMaxMind.com"...)
	return encode(out, map[string]any{
		"binary_format_major_version": uint16(2),
		"binary_format_minor_version": uint16(0),
		"build_epoch":                 d.BuildEpoch,
		"database_type":               d.Type,
		"description":                 map[string]any{"en": "miiror test fixture, documentation addresses only"},
		"ip_version":                  uint16(6),
		"languages":                   []any{"en"},
		"node_count":                  uint32(count),
		"record_size":                 uint16(24),
	})
}

// MaxMind DB data types.
const (
	tString = 2
	tDouble = 3
	tUint16 = 5
	tUint32 = 6
	tMap    = 7
	tUint64 = 9
	tArray  = 11
	tBool   = 14
)

func control(out []byte, typ, size int) []byte {
	var first byte
	var ext []byte
	if typ <= 7 {
		first = byte(typ) << 5
	} else {
		ext = []byte{byte(typ - 7)}
	}
	switch {
	case size < 29:
		out = append(out, first|byte(size))
		out = append(out, ext...)
	case size < 285:
		out = append(out, first|29)
		out = append(out, ext...)
		out = append(out, byte(size-29))
	default:
		panic("mmdbtest: value too long")
	}
	return out
}

func uintBytes(v uint64) []byte {
	var b [8]byte
	binary.BigEndian.PutUint64(b[:], v)
	i := 0
	for i < 8 && b[i] == 0 {
		i++
	}
	return b[i:]
}

func encode(out []byte, v any) []byte {
	switch v := v.(type) {
	case string:
		return append(control(out, tString, len(v)), v...)
	case float64:
		return binary.BigEndian.AppendUint64(control(out, tDouble, 8), math.Float64bits(v))
	case bool:
		size := 0
		if v {
			size = 1
		}
		return control(out, tBool, size)
	case uint16:
		b := uintBytes(uint64(v))
		return append(control(out, tUint16, len(b)), b...)
	case uint32:
		b := uintBytes(uint64(v))
		return append(control(out, tUint32, len(b)), b...)
	case int:
		return encode(out, uint32(v))
	case uint64:
		b := uintBytes(v)
		return append(control(out, tUint64, len(b)), b...)
	case []any:
		out = control(out, tArray, len(v))
		for _, e := range v {
			out = encode(out, e)
		}
		return out
	case map[string]any:
		keys := make([]string, 0, len(v))
		for k := range v {
			keys = append(keys, k)
		}
		sort.Strings(keys) // the same bytes on every run
		out = control(out, tMap, len(v))
		for _, k := range keys {
			out = encode(encode(out, k), v[k])
		}
		return out
	}
	panic(fmt.Sprintf("mmdbtest: can't write a %T", v))
}
