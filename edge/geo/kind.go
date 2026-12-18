package geo

import (
	"regexp"
	"strings"
)

// Kind says what sort of organisation runs a network. It is one of the six
// values contract/readout.schema.json allows.
type Kind string

const (
	KindISP        Kind = "isp"
	KindCompany    Kind = "company"
	KindUniversity Kind = "university"
	KindHosting    Kind = "hosting"
	KindMobile     Kind = "mobile"
	KindUnknown    Kind = "unknown"
)

// The ASN database gives a number and a name and nothing else, so the kind
// is worked out here, in 2 steps:
//
//  1. knownKinds, a short list of large networks checked by hand.
//  2. Words in the owner's name, in the order below. The first rule that
//     matches wins.
//
// "as" counts as a company ending (Norway, Denmark) only as the last word:
// "trading as" is not one.
//
// Step 2 is a guess and the README says how often it is wrong. A name that
// matches no rule is "unknown": the edge would sooner say nothing than call
// a home provider someone's employer.
var kindRules = []struct {
	kind Kind
	re   *regexp.Regexp
}{
	{KindUniversity, regexp.MustCompile(`\b(universit\w*|universi[dt]a\w*|uniwersytet\w*|univerzit\w*|univ|college|colegio|polytechnic\w*|politecnic\w*|institute of technology|school|schools|schule\w*|hochschule\w*|academy|akadem\w*|education\w*|educacion\w*|educacao|k-?12)\b`)},
	{KindMobile, regexp.MustCompile(`\b(mobile|mobil|movil|moviles|movistar|cellular|celular|cellco|mobilfunk|gsm)\b`)},
	{KindHosting, regexp.MustCompile(`host|\b(cloud\w*|data ?cent(er|re)s?|servers?|vps|colo|colocation|dedicated|cdn|web ?services|hosting|rechenzentrum)\b`)},
	{KindISP, regexp.MustCompile(`tele[ck]om|telekom|tele[fp]on|broadband|\w(net|link|com|tel)\b|\b(tele\w*|communications?|comunicac\w*|comunicaz\w*|kommunikation\w*|cable\w*|kabel\w*|fib(er|re|ra)\w*|internet|isp|wisp|networks?|net|online|wireless|wi-?fi|dsl|provedor\w*|provider|connect\w*|link|datacom\w*|infocom\w*|multimedia)\b`)},
	{KindCompany, regexp.MustCompile(`\b(inc|incorporated|llc|ltd|ltda|limited|gmbh|ag|corp|corporation|co|company|sa|sas|srl|sarl|spa|bv|nv|plc|pty|oy|ab|kg|llp|lp|group|holdings?|bank|banco|insurance|kk|sdn|bhd|pvt|pt|ooo|jsc|pjsc|cjsc|eood|ood|doo|sro|zoo|z oo)\b|\bas\s*$`)},
}

// punct is stripped before the rules run, so "S.A." and "s.r.o." read as
// "sa" and "sro", and "Co., Ltd." as "co ltd".
var punct = strings.NewReplacer(".", "", ",", " ", "(", " ", ")", " ", "/", " ", "_", " ", `"`, " ")

func kindOf(asn uint, owner string) Kind {
	if k, ok := knownKinds[asn]; ok {
		return k
	}
	name := punct.Replace(strings.ToLower(owner))
	for _, r := range kindRules {
		if r.re.MatchString(name) {
			return r.kind
		}
	}
	return KindUnknown
}

// knownKinds are networks large enough that getting them wrong would be
// wrong for a lot of visitors, or whose names fool the rules. Each was
// checked against the name the ASN database gives it.
var knownKinds = map[uint]Kind{
	// Hosting and cloud.
	16509: KindHosting, 14618: KindHosting, // Amazon
	15169: KindHosting, 396982: KindHosting, // Google
	8075:   KindHosting,                     // Microsoft
	13335:  KindHosting,                     // Cloudflare
	14061:  KindHosting,                     // DigitalOcean
	16276:  KindHosting,                     // OVH
	24940:  KindHosting,                     // Hetzner
	63949:  KindHosting,                     // Akamai Connected Cloud (Linode)
	20473:  KindHosting,                     // The Constant Company (Vultr)
	31898:  KindHosting,                     // Oracle
	45102:  KindHosting,                     // Alibaba
	132203: KindHosting,                     // Tencent
	60781:  KindHosting,                     // LeaseWeb
	12876:  KindHosting,                     // Scaleway
	51167:  KindHosting,                     // Contabo
	9009:   KindHosting,                     // M247
	60068:  KindHosting,                     // Datacamp
	20940:  KindHosting, 16625: KindHosting, // Akamai
	54113: KindHosting, // Fastly

	// Home and office providers.
	7922:  KindISP, // Comcast
	7018:  KindISP, // AT&T
	701:   KindISP, // Verizon
	20115: KindISP, // Charter
	22773: KindISP, // Cox
	209:   KindISP, // Lumen
	3320:  KindISP, // Deutsche Telekom
	3215:  KindISP, // Orange
	12322: KindISP, // Free
	2856:  KindISP, // BT
	5607:  KindISP, // Sky UK
	5089:  KindISP, // Virgin Media
	3352:  KindISP, // Telefonica de Espana
	3269:  KindISP, // Telecom Italia
	1136:  KindISP, // KPN
	3303:  KindISP, // Swisscom
	4713:  KindISP, // NTT
	4134:  KindISP, // China Telecom
	4837:  KindISP, // China Unicom
	9829:  KindISP, // BSNL
	1221:  KindISP, // Telstra
	812:   KindISP, // Rogers
	577:   KindISP, // Bell Canada
	852:   KindISP, // Telus

	// Phone networks.
	21928: KindMobile,                   // T-Mobile USA
	22394: KindMobile, 6167: KindMobile, // Verizon Wireless
	20057: KindMobile, // AT&T Mobility
	45609: KindMobile, // Bharti Airtel mobility

	// Companies whose own offices sit on their own network.
	714: KindCompany, 6185: KindCompany, // Apple
	32934: KindCompany, // Meta

	// Universities whose names the rules would miss.
	3:  KindUniversity, // MIT
	25: KindUniversity, // UC Berkeley
}
