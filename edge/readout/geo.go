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

// Anonymizer: tor is true or false whenever a fresh exit list is loaded. The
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
	// geo is sent whenever the place or the network came from the dataset,
	// because geo.source is the credit its licence asks the page to print.
	if res.Source != "" {
		g := &Geo{City: res.City, Region: res.Region, Country: res.Country, RadiusKm: res.RadiusKm, Source: res.Source, SourceURL: res.SourceURL}
		if res.HasPosition {
			g.Lat, g.Lon = &res.Lat, &res.Lon
		}
		out.Geo = g
	}
	n := Network{ASN: res.ASN, Kind: res.Kind, RDNS: res.RDNS}
	// The owner's name is sent only when the page may print it: a company
	// or a university ("You're on ___'s network"). For any other kind the
	// name stays here. An owner of unknown kind can be a person's name.
	if res.Kind == geo.KindCompany || res.Kind == geo.KindUniversity {
		n.Owner = res.Owner
	}
	if n != (Network{}) {
		out.Network = &n
	}
	if res.Tor != nil || res.VPN || res.Proxy || res.Datacenter {
		out.Anonymizer = &Anonymizer{VPN: res.VPN, Proxy: res.Proxy, Tor: res.Tor, Datacenter: res.Datacenter}
	}
}
