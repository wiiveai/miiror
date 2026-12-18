package server

import (
	"net/http"
	"strings"
	"testing"
)

func TestTimingHostsFromEnv(t *testing.T) {
	c, err := FromEnv()
	if err != nil || len(c.TimingHosts) != 0 {
		t.Fatalf("default: %v %v", c.TimingHosts, err)
	}
	// With no timing server and no DNS the policy is csp, untouched.
	if policy, _ := c.dnsHandler(http.NewServeMux()); policy != csp {
		t.Errorf("policy = %q", policy)
	}

	t.Setenv("TIMING_HOSTS", "t-us-west1.miiror.com, T-europe-north1.miiror.com")
	if c, err = FromEnv(); err != nil {
		t.Fatal(err)
	}
	if strings.Join(c.TimingHosts, ",") != "t-us-west1.miiror.com,t-europe-north1.miiror.com" {
		t.Errorf("hosts = %v", c.TimingHosts)
	}
	// Each timing server is named exactly. Nothing else is let in.
	policy, _ := c.dnsHandler(http.NewServeMux())
	if want := csp + "; connect-src 'self' https://t-us-west1.miiror.com https://t-europe-north1.miiror.com"; policy != want {
		t.Errorf("policy = %q, want %q", policy, want)
	}
	if got := c.policy("https://*.d.miiror.com"); got != csp+"; connect-src 'self' https://*.d.miiror.com https://t-us-west1.miiror.com https://t-europe-north1.miiror.com" {
		t.Errorf("policy with DNS = %q", got)
	}
	if m := c.timingCNAMEs(); len(m) != 2 || m["t-us-west1.miiror.com"] != "ghs.googlehosted.com" {
		t.Errorf("aliases = %v", m)
	}

	// The names follow the zone.
	t.Setenv("DNS_ZONE", "example.org")
	if _, err := FromEnv(); err == nil {
		t.Error("a miiror.com timing name accepted in example.org")
	}
	t.Setenv("DNS_ZONE", "")

	// Every name goes into a response header, so nothing loose gets through.
	for _, bad := range []string{
		"miiror.com", "www.miiror.com", "t-us-west1.example.org", "t-us-west1.miiror.com.example.org",
		"*.miiror.com", "t-*.miiror.com", "t-us-west1.miiror.com; script-src *", "t-us-west1.miiror.com https://example.org",
		"t-us-west1.x.miiror.com", "https://t-us-west1.miiror.com", "t-us-west1.miiror.com:8443",
	} {
		t.Setenv("TIMING_HOSTS", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("TIMING_HOSTS=%q accepted", bad)
		}
	}
}
