package server

import (
	"fmt"
	"os"
	"strconv"
	"strings"

	"github.com/wiiveai/miiror/edge/counts"
	"github.com/wiiveai/miiror/edge/geo"
	"github.com/wiiveai/miiror/edge/tcpfp"
)

// ACME directories. Use staging while testing a deploy, so mistakes don't
// burn the production rate limit.
const (
	LetsEncryptProduction = "https://acme-v02.api.letsencrypt.org/directory"
	LetsEncryptStaging    = "https://acme-staging-v02.api.letsencrypt.org/directory"
)

// Config is everything the edge is told from outside.
type Config struct {
	Addr         string // HTTPS listener, LISTEN_ADDR
	RedirectAddr string // plain HTTP listener that redirects, REDIRECT_ADDR
	StaticDir    string // built client, STATIC_DIR
	TrackersDir  string // the tracker snapshot behind /data/trackers/, TRACKERS_DIR. Empty: the route is a 404
	MapFile      string // the PMTiles archive behind /data/map/streets.pmtiles, MAP_FILE. Empty: the route is a 404
	LogFile      string // the one request log, LOG_FILE
	LogTTLHours  int    // LOG_TTL_HOURS
	GeoDir       string // location, ASN and anonymizer files, GEO_DIR. Empty: no lookups
	ReverseDNS   bool   // REVERSE_DNS=on asks for the visitor address's PTR name
	// Geo is not read from the environment: Run opens GeoDir into it. Nil
	// leaves geo, network and anonymizer out, and the trace and the DNS
	// provider line without owner and city.
	Geo *geo.DB

	// Certificates come from ACME for these hosts...
	ACMEHosts        []string // ACME_HOSTS, comma separated
	TimingHosts      []string // TIMING_HOSTS, comma separated, see timing.go
	ACMEDirectoryURL string   // ACME_DIRECTORY_URL
	ACMECacheDir     string   // ACME_CACHE_DIR
	ACMEEmail        string   // ACME_EMAIL, optional

	// ...unless a certificate is given on disk (local runs and tests).
	CertFile string // TLS_CERT_FILE
	KeyFile  string // TLS_KEY_FILE

	DNS DNSConfig // DNS_* and ASN_FILE, see dns.go
	// TCP is not read from the environment: Run sets it when the SYN
	// capture starts. Nil leaves tcp out of the readout.
	TCP    *tcpfp.Sniffer
	Counts counts.Config // COUNTS_FILE, STATS_TOKEN, RARITY_SALT_DAYS
	Store  *counts.Store // opened by Run. nil turns counting off
}

// maxLogTTLHours is a year. Far past it the TTL overflows a time.Duration
// and the log would be pruned on a different schedule than the readout says.
const maxLogTTLHours = 8760

func env(key, def string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return def
}

// FromEnv reads the configuration from the environment.
func FromEnv() (Config, error) {
	c := Config{
		Addr:             env("LISTEN_ADDR", ":443"),
		RedirectAddr:     env("REDIRECT_ADDR", ":80"),
		StaticDir:        env("STATIC_DIR", "web/dist"),
		TrackersDir:      os.Getenv("TRACKERS_DIR"),
		MapFile:          os.Getenv("MAP_FILE"),
		LogFile:          env("LOG_FILE", "/var/log/miiror/requests.log"),
		ACMEDirectoryURL: env("ACME_DIRECTORY_URL", LetsEncryptProduction),
		ACMECacheDir:     env("ACME_CACHE_DIR", "/var/lib/miiror/acme"),
		ACMEEmail:        os.Getenv("ACME_EMAIL"),
		CertFile:         os.Getenv("TLS_CERT_FILE"),
		KeyFile:          os.Getenv("TLS_KEY_FILE"),
		GeoDir:           os.Getenv("GEO_DIR"),
	}
	switch v := env("REVERSE_DNS", "off"); v {
	case "on", "off":
		c.ReverseDNS = v == "on"
	default:
		return c, fmt.Errorf("REVERSE_DNS must be on or off")
	}
	for _, h := range strings.Split(env("ACME_HOSTS", "miiror.com"), ",") {
		if h = strings.ToLower(strings.TrimSpace(h)); h != "" {
			c.ACMEHosts = append(c.ACMEHosts, h)
		}
	}
	ttl, err := strconv.Atoi(env("LOG_TTL_HOURS", "24"))
	if err != nil || ttl < 1 {
		return c, fmt.Errorf("LOG_TTL_HOURS must be a whole number of hours, 1 or more")
	}
	if ttl > maxLogTTLHours {
		return c, fmt.Errorf("LOG_TTL_HOURS must be %d or less", maxLogTTLHours)
	}
	c.LogTTLHours = ttl
	if (c.CertFile == "") != (c.KeyFile == "") {
		return c, fmt.Errorf("set both TLS_CERT_FILE and TLS_KEY_FILE, or neither")
	}
	if c.DNS, err = dnsFromEnv(); err != nil {
		return c, err
	}
	if c.TimingHosts, err = timingFromEnv(c.DNS.Zone); err != nil {
		return c, err
	}
	if c.CertFile == "" && len(c.ACMEHosts) == 0 {
		return c, fmt.Errorf("ACME_HOSTS is empty and no certificate file is set")
	}
	c.Counts, err = counts.FromEnv()
	return c, err
}
