package server

import (
	"context"
	"crypto/tls"
	"errors"
	"log"
	"slices"
	"sync"
	"time"

	"golang.org/x/crypto/acme"
	"golang.org/x/crypto/acme/autocert"
)

// errNotReady fails a handshake for a name whose certificate isn't loaded.
var errNotReady = errors.New("edge: certificate not ready")

// certGate keeps certificate issuance out of the visit path. autocert, left
// alone, asks the ACME server for a certificate inside the first handshake
// that needs one. The gate only lets a visitor's handshake reach autocert
// once warm has put both of a host's certificates (ECDSA and RSA) in
// memory, where autocert answers without touching the network. Renewal
// runs on autocert's own timer, not in a handshake.
type certGate struct {
	manager *autocert.Manager
	hosts   []string
	mu      sync.RWMutex
	ready   map[string]bool
	extra   func(serverName string) *tls.Certificate // certificates kept outside autocert, set before serving
}

func newCertGate(c Config) *certGate {
	return &certGate{
		hosts: c.ACMEHosts,
		ready: map[string]bool{},
		manager: &autocert.Manager{
			Prompt:     autocert.AcceptTOS,
			Cache:      autocert.DirCache(c.ACMECacheDir),
			HostPolicy: autocert.HostWhitelist(c.ACMEHosts...),
			Email:      c.ACMEEmail,
			Client:     &acme.Client{DirectoryURL: c.ACMEDirectoryURL},
		},
	}
}

func (g *certGate) GetCertificate(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
	// The ACME server's own validation handshake carries no visitor.
	if len(hello.SupportedProtos) == 1 && hello.SupportedProtos[0] == acme.ALPNProto {
		return g.manager.GetCertificate(hello)
	}
	if g.extra != nil {
		if cert := g.extra(hello.ServerName); cert != nil {
			return cert, nil
		}
	}
	g.mu.RLock()
	ok := g.ready[hello.ServerName]
	g.mu.RUnlock()
	if !ok {
		return nil, errNotReady
	}
	return g.manager.GetCertificate(hello)
}

// The two shapes of client autocert tells apart when it picks a key type.
var warmHellos = []tls.ClientHelloInfo{
	{
		SignatureSchemes: []tls.SignatureScheme{tls.ECDSAWithP256AndSHA256},
		SupportedCurves:  []tls.CurveID{tls.CurveP256},
		CipherSuites:     []uint16{tls.TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256},
	},
	{
		SignatureSchemes: []tls.SignatureScheme{tls.PSSWithSHA256},
		CipherSuites:     []uint16{tls.TLS_ECDHE_RSA_WITH_AES_128_GCM_SHA256},
	},
}

// warm loads or orders every host's certificates, retrying until it has
// them all or ctx ends. This is the only place the edge calls out.
func (g *certGate) warm(ctx context.Context) {
	wait := 5 * time.Second
	for {
		pending := 0
		for _, host := range g.hosts {
			if g.isReady(host) {
				continue
			}
			var err error
			for _, h := range warmHellos {
				h.ServerName = host
				if _, err = g.manager.GetCertificate(&h); err != nil {
					break
				}
			}
			if err != nil {
				pending++
				log.Printf("certificate for %s: %v", host, err)
				continue
			}
			g.mu.Lock()
			g.ready[host] = true
			g.mu.Unlock()
			log.Printf("certificate for %s ready", host)
		}
		if pending == 0 {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
		wait = min(wait*2, 10*time.Minute)
	}
}

func (g *certGate) isReady(host string) bool {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return g.ready[host]
}

// tlsConfig returns the server TLS settings and, in ACME mode, the gate.
func tlsConfig(c Config) (*tls.Config, *certGate, error) {
	cfg := &tls.Config{
		MinVersion: tls.VersionTLS12,
		NextProtos: []string{"h2", "http/1.1"},
		// No session tickets. A browser that holds one adds a pre_shared_key
		// extension to its next hello, which changes tls.ja4, and the page
		// hashes tls.ja4 into the device ID: the ID would differ between a
		// first visit, a later visit and a private window. A ticket is also
		// a way to recognise a returning browser, which this site must not
		// hold. Every connection pays for a full handshake.
		SessionTicketsDisabled: true,
	}
	if c.CertFile != "" {
		cert, err := tls.LoadX509KeyPair(c.CertFile, c.KeyFile)
		if err != nil {
			return nil, nil, err
		}
		cfg.Certificates = []tls.Certificate{cert}
		return cfg, nil, nil
	}
	gate := newCertGate(c)
	cfg.GetCertificate = gate.GetCertificate
	if !slices.Contains(cfg.NextProtos, acme.ALPNProto) {
		cfg.NextProtos = append(cfg.NextProtos, acme.ALPNProto)
	}
	return cfg, gate, nil
}
