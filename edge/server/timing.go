package server

import (
	"fmt"
	"os"
	"regexp"
	"strings"
)

// TimingTarget is where every timing name points. Cloud Run serves a mapped
// domain from this one Google name and picks the region by the Host header.
const TimingTarget = "ghs.googlehosted.com"

// A timing name is t-<region> directly under the zone. The pattern is strict
// because each name is written into the Content-Security-Policy header.
var timingLabel = regexp.MustCompile(`^t-[a-z]+-[a-z]+[0-9]+$`)

// timingFromEnv reads TIMING_HOSTS: the names of the timing servers
// (infra/run.tf), comma separated. The page's browser times a request to
// each, so the policy has to allow them and the zone has to resolve them.
// Empty means no timing servers, and the policy names none.
func timingFromEnv(zone string) ([]string, error) {
	hosts := list(os.Getenv("TIMING_HOSTS"))
	for _, h := range hosts {
		label, ok := strings.CutSuffix(h, "."+zone)
		if !ok || !timingLabel.MatchString(label) {
			return nil, fmt.Errorf("TIMING_HOSTS: %q is not t-<region>.%s", h, zone)
		}
	}
	return hosts, nil
}

// policy is csp plus the one directive that lets the page call beyond its
// own origin: its one-time DNS names (probe, when the DNS server is on) and
// the timing servers. Each is named exactly. With neither, csp stands as it
// is and default-src 'self' covers every request.
func (c Config) policy(probe string) string {
	var srcs []string
	if probe != "" {
		srcs = append(srcs, probe)
	}
	for _, h := range c.TimingHosts {
		srcs = append(srcs, "https://"+h)
	}
	if len(srcs) == 0 {
		return csp
	}
	return csp + "; connect-src 'self' " + strings.Join(srcs, " ")
}

// timingCNAMEs is the zone's record for each timing name.
func (c Config) timingCNAMEs() map[string]string {
	if len(c.TimingHosts) == 0 {
		return nil
	}
	m := make(map[string]string, len(c.TimingHosts))
	for _, h := range c.TimingHosts {
		m[h] = TimingTarget
	}
	return m
}
