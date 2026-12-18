package ja4

import (
	"encoding/hex"
	"errors"
	"os"
	"strings"
	"testing"
)

// recorded reads a hello from testdata. Each file says where it came from.
func recorded(t *testing.T, name string) []byte {
	t.Helper()
	raw, err := os.ReadFile("testdata/" + name + ".hex")
	if err != nil {
		t.Fatal(err)
	}
	var sb strings.Builder
	for _, line := range strings.Split(string(raw), "\n") {
		if !strings.HasPrefix(line, "#") {
			sb.WriteString(strings.TrimSpace(line))
		}
	}
	b, err := hex.DecodeString(sb.String())
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestRecordedHellos(t *testing.T) {
	for _, tc := range []struct{ name, ja4, family string }{
		{"chrome", "t13d1516h2_8daaf6152771_e5627efa2ab1", FamilyChromium},
		{"firefox", "t13d1715h2_5b57614c22b0_3d5424432f57", FamilyFirefox},
		{"safari", "t13d2014h2_a09f3c656075_14788d8d241b", FamilySafari},
		{"curl", "t13d3112h2_e8f1e7e78f70_b26ce05bbdd6", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h, err := Parse(recorded(t, tc.name))
			if err != nil {
				t.Fatal(err)
			}
			if got := h.JA4(); got != tc.ja4 {
				t.Errorf("JA4 = %s, want %s", got, tc.ja4)
			}
			if got := h.Family(); got != tc.family {
				t.Errorf("Family = %q, want %q", got, tc.family)
			}
		})
	}
}

// Chromium shuffles its extensions and puts a fresh GREASE value in several
// lists on every connection. The fingerprint must not move with them.
func TestChromiumStableAcrossConnections(t *testing.T) {
	a, err := Parse(recorded(t, "chromium158-a"))
	if err != nil {
		t.Fatal(err)
	}
	b, err := Parse(recorded(t, "chromium158-b"))
	if err != nil {
		t.Fatal(err)
	}
	if a.JA4() != b.JA4() {
		t.Errorf("JA4 differs between connections: %s, %s", a.JA4(), b.JA4())
	}
	if !strings.HasPrefix(a.JA4(), "t13d1516h2_8daaf6152771_") {
		t.Errorf("JA4 = %s, want Chromium's t13d1516h2_8daaf6152771 prefix", a.JA4())
	}
	if a.Family() != FamilyChromium || b.Family() != FamilyChromium {
		t.Errorf("Family = %q, %q, want Chromium", a.Family(), b.Family())
	}
}

func TestIncompleteAndGarbage(t *testing.T) {
	full := recorded(t, "chromium158-a")
	for _, n := range []int{0, 3, 5, 6, 100, len(full) - 1} {
		if _, err := Parse(full[:n]); !errors.Is(err, ErrIncomplete) {
			t.Errorf("Parse(%d bytes) = %v, want ErrIncomplete", n, err)
		}
	}
	if _, err := Parse([]byte("GET / HTTP/1.1\r\nHost: example.com\r\n\r\n")); !errors.Is(err, ErrNotHello) {
		t.Errorf("Parse(plain HTTP) = %v, want ErrNotHello", err)
	}
	// Bytes after the hello are ignored.
	if _, err := Parse(append(append([]byte{}, full...), 0x17, 3, 3, 0, 1, 0)); err != nil {
		t.Errorf("Parse with trailing record: %v", err)
	}
}

// A hello split across two TLS records parses the same as in one.
func TestHelloAcrossRecords(t *testing.T) {
	full := recorded(t, "curl")
	body := full[5:]
	split := 100
	rec := func(p []byte) []byte {
		return append([]byte{22, 3, 1, byte(len(p) >> 8), byte(len(p))}, p...)
	}
	two := append(rec(body[:split]), rec(body[split:])...)
	if _, err := Parse(two[:len(two)-1]); !errors.Is(err, ErrIncomplete) {
		t.Fatalf("short split hello: %v, want ErrIncomplete", err)
	}
	h, err := Parse(two)
	if err != nil {
		t.Fatal(err)
	}
	if got, want := h.JA4(), "t13d3112h2_e8f1e7e78f70_b26ce05bbdd6"; got != want {
		t.Errorf("JA4 = %s, want %s", got, want)
	}
}

func TestALPNField(t *testing.T) {
	for _, tc := range []struct {
		alpn []string
		want string
	}{
		{nil, "00"},
		{[]string{"h2", "http/1.1"}, "h2"},
		{[]string{"http/1.1"}, "h1"},
		{[]string{"\xab\xcd"}, "ad"},
	} {
		if got := (&Hello{ALPN: tc.alpn}).alpn(); got != tc.want {
			t.Errorf("alpn(%q) = %s, want %s", tc.alpn, got, tc.want)
		}
	}
}

func FuzzParse(f *testing.F) {
	f.Add([]byte{22, 3, 1, 0, 4, 1, 0, 0, 0})
	f.Fuzz(func(t *testing.T, b []byte) {
		if h, err := Parse(b); err == nil {
			h.JA4()
			h.Family()
		}
	})
}
