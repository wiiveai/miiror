package dns

import (
	"testing"

	"golang.org/x/net/dns/dnsmessage"
)

// A timing name is an alias for Google's front door. Whatever type is
// asked, the answer is the alias, and the resolver follows it.
func TestCNAME(t *testing.T) {
	f := start(t, func(c *Config) {
		c.CNAME = map[string]string{"T-us-west1.miiror.com": "ghs.googlehosted.com"}
	})
	for _, network := range []string{"udp", "tcp"} {
		for _, typ := range []dnsmessage.Type{dnsmessage.TypeA, dnsmessage.TypeAAAA, dnsmessage.TypeCNAME, typeCAA} {
			m := ask(t, f, network, "t-us-west1.miiror.com.", typ)
			if m.RCode != dnsmessage.RCodeSuccess || !m.Authoritative || len(m.Answers) != 1 {
				t.Fatalf("%s %v: %+v", network, typ, m)
			}
			c, ok := m.Answers[0].Body.(*dnsmessage.CNAMEResource)
			if !ok || c.CNAME.String() != "ghs.googlehosted.com." || m.Answers[0].Header.TTL != recordTTL {
				t.Errorf("%s %v: %+v", network, typ, m.Answers[0])
			}
		}
		// A region nobody configured does not exist.
		if m := ask(t, f, network, "t-us-east1.miiror.com.", dnsmessage.TypeA); m.RCode != dnsmessage.RCodeNameError {
			t.Errorf("%s unknown region: %+v", network, m)
		}
	}
}

func TestCNAMERejectsNamesThatHoldOtherRecords(t *testing.T) {
	for _, alias := range []string{"miiror.com", "ns1.miiror.com", "www.miiror.com", "x.d.miiror.com", "_acme-challenge.miiror.com", "t-us-west1.example.org", "notmiiror.com"} {
		_, err := New(Config{
			Zone: "miiror.com", NS: []string{"ns1.miiror.com"}, A: start(t, nil).cfg.A,
			Hosts: []string{"www.miiror.com"}, CNAME: map[string]string{alias: "ghs.googlehosted.com"},
		})
		if err == nil {
			t.Errorf("alias %s accepted", alias)
		}
	}
}
