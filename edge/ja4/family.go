package ja4

// Browser families a handshake can be matched to.
const (
	FamilyChromium = "Chromium"
	FamilyFirefox  = "Firefox"
	FamilySafari   = "Safari"
)

// Family names the browser family whose TLS stack wrote this hello, or ""
// when no rule matches. Each rule is a trait of that stack that the others
// don't share, so an unknown client gets no answer instead of a guess:
//
//   - Chromium (BoringSSL): GREASE values plus the application_settings
//     extension (ALPS, 17513 or 17613), which only Chromium sends.
//   - Safari (Apple's TLS): GREASE values, no ALPS, and certificate
//     compression offering zlib only.
//   - Firefox (NSS): no GREASE values, with both delegated_credentials (34)
//     and record_size_limit (28).
func (h *Hello) Family() string {
	grease := hasGREASE(h.CipherSuites) && hasGREASE(h.Extensions)
	alps := h.hasExt(extALPSOld) || h.hasExt(extALPSNew)
	switch {
	case grease && alps:
		return FamilyChromium
	case grease && len(h.CertCompression) == 1 && h.CertCompression[0] == 1:
		return FamilySafari
	case !hasGREASE(h.CipherSuites) && !hasGREASE(h.Extensions) &&
		h.hasExt(extDelegatedCredential) && h.hasExt(extRecordSizeLimit):
		return FamilyFirefox
	}
	return ""
}
