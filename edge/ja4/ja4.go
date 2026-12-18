package ja4

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
)

// JA4 returns the fingerprint of a ClientHello seen over TCP, in the
// standard a_b_c form, for example t13d1516h2_8daaf6152771_02713d6af862.
func (h *Hello) JA4() string {
	var ciphers, exts []uint16
	for _, c := range h.CipherSuites {
		if !IsGREASE(c) {
			ciphers = append(ciphers, c)
		}
	}
	nExt := 0
	for _, e := range h.Extensions {
		if IsGREASE(e) {
			continue
		}
		nExt++ // the count keeps SNI and ALPN, the hash drops them
		if e != extServerName && e != extALPN {
			exts = append(exts, e)
		}
	}
	slices.Sort(ciphers)
	slices.Sort(exts)

	sni := "i"
	if h.HasSNI {
		sni = "d"
	}
	a := fmt.Sprintf("t%s%s%02d%02d%s", h.version(), sni, min(len(ciphers), 99), min(nExt, 99), h.alpn())

	c := hexList(exts)
	if len(h.SignatureAlgorithms) > 0 {
		var sigs []uint16
		for _, s := range h.SignatureAlgorithms {
			if !IsGREASE(s) {
				sigs = append(sigs, s)
			}
		}
		c += "_" + hexList(sigs) // signature algorithms keep wire order
	}
	return a + "_" + hash12(hexList(ciphers)) + "_" + hash12(c)
}

func (h *Hello) version() string {
	v := h.LegacyVersion
	if len(h.SupportedVersions) > 0 {
		v = 0
		for _, s := range h.SupportedVersions {
			if !IsGREASE(s) && s > v {
				v = s
			}
		}
	}
	switch v {
	case 0x0304:
		return "13"
	case 0x0303:
		return "12"
	case 0x0302:
		return "11"
	case 0x0301:
		return "10"
	case 0x0300:
		return "s3"
	case 0x0002:
		return "s2"
	}
	return "00"
}

func alnum(b byte) bool {
	return b >= '0' && b <= '9' || b >= 'a' && b <= 'z' || b >= 'A' && b <= 'Z'
}

// alpn is the first and last character of the first ALPN value, or of its
// hex form when either is not alphanumeric, or 00 when there is none.
func (h *Hello) alpn() string {
	if len(h.ALPN) == 0 || h.ALPN[0] == "" {
		return "00"
	}
	p := h.ALPN[0]
	first, last := p[0], p[len(p)-1]
	if alnum(first) && alnum(last) {
		return string([]byte{first, last})
	}
	x := hex.EncodeToString([]byte(p))
	return string([]byte{x[0], x[len(x)-1]})
}

func hexList(v []uint16) string {
	parts := make([]string, len(v))
	for i, x := range v {
		parts[i] = fmt.Sprintf("%04x", x)
	}
	return strings.Join(parts, ",")
}

func hash12(s string) string {
	if s == "" {
		return "000000000000"
	}
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])[:12]
}
