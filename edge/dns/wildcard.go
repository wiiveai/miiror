package dns

import (
	"context"
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"log"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"time"

	"golang.org/x/crypto/acme"
)

// Wildcard keeps a certificate for *.d.<zone>, so the page's fetch of a
// one-time name completes instead of failing its handshake. A wildcard can
// only be proved over DNS, and this process is the DNS: it publishes the
// _acme-challenge TXT record itself. Everything here runs in the
// background, never inside a visitor's handshake.
type Wildcard struct {
	Server       *Server
	DirectoryURL string
	Email        string // optional contact
	CacheDir     string

	cert atomic.Pointer[tls.Certificate]
}

func (w *Wildcard) name() string { return "*" + w.Server.ProbeSuffix() }

// Certificate returns the certificate when serverName is a one-time name
// and one is loaded, and nil otherwise.
func (w *Wildcard) Certificate(serverName string) *tls.Certificate {
	suffix := w.Server.ProbeSuffix()
	name := strings.ToLower(serverName)
	if !strings.HasSuffix(name, suffix) || strings.Contains(strings.TrimSuffix(name, suffix), ".") {
		return nil
	}
	return w.cert.Load()
}

// due reports whether the certificate is missing or in the last third of
// its life.
func (w *Wildcard) due(now time.Time) bool {
	c := w.cert.Load()
	if c == nil || c.Leaf == nil {
		return true
	}
	life := c.Leaf.NotAfter.Sub(c.Leaf.NotBefore)
	return now.After(c.Leaf.NotAfter.Add(-life / 3))
}

// Run loads the certificate from the cache, orders one when it is missing
// or close to expiry, and keeps doing that until ctx ends.
func (w *Wildcard) Run(ctx context.Context) {
	if c, err := tls.LoadX509KeyPair(w.path("cert"), w.path("cert")); err == nil {
		w.cert.Store(&c)
	}
	wait := 5 * time.Minute
	for {
		next := time.Hour
		if w.due(time.Now()) {
			if err := w.Obtain(ctx); err != nil {
				log.Printf("certificate for %s: %v", w.name(), err)
				next = wait
				wait = min(wait*2, 6*time.Hour)
			} else {
				log.Printf("certificate for %s ready", w.name())
				wait = 5 * time.Minute
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(next):
		}
	}
}

func (w *Wildcard) path(kind string) string {
	return filepath.Join(w.CacheDir, "wildcard"+w.Server.ProbeSuffix()+"."+kind+".pem")
}

// accountKey reads the ACME account key from the cache or makes and stores one.
func (w *Wildcard) accountKey() (crypto.Signer, error) {
	p := w.path("account")
	if b, err := os.ReadFile(p); err == nil {
		if blk, _ := pem.Decode(b); blk != nil {
			if k, err := x509.ParseECPrivateKey(blk.Bytes); err == nil {
				return k, nil
			}
		}
	}
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	der, err := x509.MarshalECPrivateKey(k)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(w.CacheDir, 0o700); err != nil {
		return nil, err
	}
	return k, os.WriteFile(p, pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: der}), 0o600)
}

// Obtain orders one certificate with the dns-01 challenge.
func (w *Wildcard) Obtain(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	acct, err := w.accountKey()
	if err != nil {
		return err
	}
	client := &acme.Client{Key: acct, DirectoryURL: w.DirectoryURL}
	a := &acme.Account{}
	if w.Email != "" {
		a.Contact = []string{"mailto:" + w.Email}
	}
	if _, err := client.Register(ctx, a, acme.AcceptTOS); err != nil && !errors.Is(err, acme.ErrAccountAlreadyExists) {
		return err
	}
	order, err := client.AuthorizeOrder(ctx, acme.DomainIDs(w.name()))
	if err != nil {
		return err
	}
	record := "_acme-challenge" + w.Server.ProbeSuffix()
	defer w.Server.SetTXT(record)
	for _, u := range order.AuthzURLs {
		authz, err := client.GetAuthorization(ctx, u)
		if err != nil {
			return err
		}
		if authz.Status == acme.StatusValid {
			continue
		}
		var chal *acme.Challenge
		for _, c := range authz.Challenges {
			if c.Type == "dns-01" {
				chal = c
			}
		}
		if chal == nil {
			return errors.New("the CA offered no dns-01 challenge")
		}
		val, err := client.DNS01ChallengeRecord(chal.Token)
		if err != nil {
			return err
		}
		if err := w.Server.SetTXT(record, val); err != nil {
			return err
		}
		if _, err := client.Accept(ctx, chal); err != nil {
			return err
		}
		if _, err := client.WaitAuthorization(ctx, authz.URI); err != nil {
			return err
		}
	}
	if order, err = client.WaitOrder(ctx, order.URI); err != nil {
		return err
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return err
	}
	csr, err := x509.CreateCertificateRequest(rand.Reader, &x509.CertificateRequest{DNSNames: []string{w.name()}}, key)
	if err != nil {
		return err
	}
	chain, _, err := client.CreateOrderCert(ctx, order.FinalizeURL, csr, true)
	if err != nil {
		return err
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		return err
	}
	out := pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
	for _, der := range chain {
		out = append(out, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der})...)
	}
	cert, err := tls.X509KeyPair(out, out)
	if err != nil {
		return err
	}
	w.cert.Store(&cert)
	// The cache is a convenience: without it the next start orders again.
	tmp := w.path("cert") + ".tmp"
	if err := os.WriteFile(tmp, out, 0o600); err == nil {
		os.Rename(tmp, w.path("cert"))
	}
	return nil
}
