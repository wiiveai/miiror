package readout

import (
	"net"
	"net/http"
	"net/netip"

	"github.com/wiiveai/miiror/edge/geo"
)

// Geo, Network and Anonymizer mirror the contract. All three come from
// edge/geo: files on this machine, plus one reverse DNS question when that
// is switched on.
type Geo struct {
	City      string   `json:"city,omitempty"`
	Region    string   `json:"region,omitempty"`
	Country   string   `json:"country,omitempty"`
	Lat       *float64 `json:"lat,omitempty"`
	Lon       *float64 `json:"lon,omitempty"`
	RadiusKm  float64  `json:"radiusKm,omitempty"`
	Source    string   `json:"source"`
	SourceURL string   `json:"sourceUrl,omitempty"`
}

type Network struct {
	ASN   uint     `json:"asn,omitempty"`
	Owner string   `json:"owner,omitempty"`
	Kind  geo.Kind `json:"kind,omitempty"`
	RDNS  string   `json:"rdns,omitempty"`
}

// Anonymizer: tor is true or false whenever the exit list is loaded. The
// other three are sent only when true, because "not on a list" is not "not
// a VPN".
type Anonymizer struct {
	VPN        bool  `json:"vpn,omitempty"`
	Proxy      bool  `json:"proxy,omitempty"`
	Tor        *bool `json:"tor,omitempty"`
	Datacenter bool  `json:"datacenter,omitempty"`
}

// lookup fills geo, network and anonymizer from the address the TCP
// connection came from. Nothing it finds is logged.
func (h Handler) lookup(r *http.Request, out *Readout) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	addr, err := netip.ParseAddr(host)
	if err != nil || h.Geo == nil {
		return
	}
	res := h.Geo.Lookup(r.Context(), addr)
	if res.Source != "" {
		g := &Geo{City: res.City, Region: res.Region, Country: res.Country, RadiusKm: res.RadiusKm, Source: res.Source, SourceURL: res.SourceURL}
		if res.HasPosition {
			g.Lat, g.Lon = &res.Lat, &res.Lon
		}
		out.Geo = g
	}
	if n := (Network{ASN: res.ASN, Owner: res.Owner, Kind: res.Kind, RDNS: res.RDNS}); n != (Network{}) {
		out.Network = &n
	}
	if res.Tor != nil || res.VPN || res.Proxy || res.Datacenter {
		out.Anonymizer = &Anonymizer{VPN: res.VPN, Proxy: res.Proxy, Tor: res.Tor, Datacenter: res.Datacenter}
	}
}
