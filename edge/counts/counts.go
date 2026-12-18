// Package counts keeps the edge's aggregate numbers: how many times each of
// five events happened per UTC day, and, for visitors who press the rarity
// button, how many times each salted fingerprint hash was sent.
//
// It holds counters and nothing else. No handler here reads the client's
// address, a cookie, a header that names the visitor, or the handshake, and
// none sets a cookie. A count can't be traced back to a visit.
package counts

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Events are the only names POST /api/count/<name> takes, in the order the
// ticket lists them: a visit, reaching section 07, a tap on the share
// button, a click through to wiive, and a visit that came from a shared
// link.
var Events = []string{"visit", "section07", "share", "wiive", "shared"}

// Day is one UTC day's counters.
type Day struct {
	Visits       uint64 `json:"visits"`
	Section07    uint64 `json:"section07"`
	ShareTaps    uint64 `json:"shareTaps"`
	WiiveClicks  uint64 `json:"wiiveClicks"`
	SharedVisits uint64 `json:"sharedVisits"`
}

func (d *Day) counter(event string) *uint64 {
	switch event {
	case "visit":
		return &d.Visits
	case "section07":
		return &d.Section07
	case "share":
		return &d.ShareTaps
	case "wiive":
		return &d.WiiveClicks
	case "shared":
		return &d.SharedVisits
	}
	return nil
}

const (
	// KeepDays is how many daily rows are kept. Older rows are deleted.
	KeepDays = 400
	// MaxHashes caps the distinct rarity hashes held in one salt period.
	// Anyone can post a hash, so without a cap a flood fills memory and
	// the disk. At the cap a new hash is refused and known ones still count.
	MaxHashes = 100_000

	dayLayout = "2006-01-02"
	saltBytes = 16
	hashHex   = 64 // SHA-256 in lowercase hex
)

// Config is what the package is told from outside.
type Config struct {
	File     string // where the counters are saved, COUNTS_FILE
	Token    string // bearer token for GET /api/stats, STATS_TOKEN. Empty turns the endpoint off
	SaltDays int    // days one rarity salt lives, RARITY_SALT_DAYS
}

// minTokenLen refuses a token short enough to guess.
const minTokenLen = 24

// FromEnv reads the configuration from the environment.
func FromEnv() (Config, error) {
	c := Config{File: os.Getenv("COUNTS_FILE"), Token: os.Getenv("STATS_TOKEN"), SaltDays: 30}
	if c.File == "" {
		c.File = "/var/lib/miiror/counts.json"
	}
	if v := os.Getenv("RARITY_SALT_DAYS"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > 365 {
			return c, fmt.Errorf("RARITY_SALT_DAYS must be a whole number of days, 1 to 365")
		}
		c.SaltDays = n
	}
	if c.Token != "" && len(c.Token) < minTokenLen {
		return c, fmt.Errorf("STATS_TOKEN must be %d characters or more", minTokenLen)
	}
	return c, nil
}

// Salt is the readout's rarity field: what the page needs to build the
// hash it may send after the visitor presses the button.
type Salt struct {
	Salt        string `json:"salt"`
	RotatesDays int    `json:"rotatesDays"`
}

// state is the whole file. Hashes maps a salted hash to how many times it
// was sent. There is no list of visits and no time on a hash.
type state struct {
	Days   map[string]*Day `json:"days"`
	Rarity rarity          `json:"rarity"`
}

type rarity struct {
	Period int64             `json:"period"` // unix day / SaltDays
	Salt   string            `json:"salt"`
	Total  uint64            `json:"total"`
	Hashes map[string]uint32 `json:"hashes"`
}

// Store holds the counters in memory and saves them to one file.
type Store struct {
	mu    sync.Mutex
	cfg   Config
	st    state
	dirty bool
	// saveMu orders the disk writes. It is taken before mu is let go, so
	// two saves reach the disk in the order they were encoded, and no
	// request waits on the disk.
	saveMu sync.Mutex
	// Now is the clock. Tests replace it.
	Now func() time.Time
}

// Open loads the counters, or starts empty when the file isn't there.
func Open(c Config) (*Store, error) {
	if c.SaltDays < 1 {
		return nil, errors.New("counts: SaltDays must be 1 or more")
	}
	s := &Store{cfg: c, Now: time.Now}
	s.st.Days = map[string]*Day{}
	if err := os.MkdirAll(filepath.Dir(c.File), 0o700); err != nil {
		return nil, err
	}
	b, err := os.ReadFile(c.File)
	switch {
	case os.IsNotExist(err):
	case err != nil:
		return nil, err
	default:
		if err := json.Unmarshal(b, &s.st); err != nil {
			return nil, fmt.Errorf("counts: %s is not a counts file: %w", c.File, err)
		}
		if s.st.Days == nil {
			s.st.Days = map[string]*Day{}
		}
	}
	s.mu.Lock()
	if err := s.rotate(); err != nil {
		s.mu.Unlock()
		return nil, err
	}
	s.dirty = true
	return s, s.saveAndUnlock()
}

// rotate replaces the salt and drops every hash once the period the salt
// was made for is over. A hash made with the old salt could never match a
// new one, so keeping it would only keep data. Callers hold mu.
func (s *Store) rotate() error {
	period := s.Now().Unix() / 86400 / int64(s.cfg.SaltDays)
	r := &s.st.Rarity
	if r.Period == period && len(r.Salt) == 2*saltBytes && r.Hashes != nil {
		return nil
	}
	b := make([]byte, saltBytes)
	if _, err := rand.Read(b); err != nil {
		return err
	}
	*r = rarity{Period: period, Salt: hex.EncodeToString(b), Hashes: map[string]uint32{}}
	s.dirty = true
	return nil
}

// Count adds one to today's counter for event. It reports false for a name
// that isn't in Events.
func (s *Store) Count(event string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	now := s.Now().UTC()
	key := now.Format(dayLayout)
	d := s.st.Days[key]
	if d == nil {
		d = &Day{}
	}
	n := d.counter(event)
	if n == nil {
		return false
	}
	*n++
	if s.st.Days[key] == nil {
		s.st.Days[key] = d
		oldest := now.AddDate(0, 0, -KeepDays).Format(dayLayout)
		for k := range s.st.Days {
			if k <= oldest {
				delete(s.st.Days, k)
			}
		}
	}
	s.dirty = true
	return true
}

// Salt returns the current salt for the readout. It is nil on a nil Store,
// which leaves the field out.
func (s *Store) Salt() *Salt {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.rotate() != nil {
		return nil
	}
	return &Salt{Salt: s.st.Rarity.Salt, RotatesDays: s.cfg.SaltDays}
}

// Errors from Add.
var (
	ErrStaleSalt = errors.New("counts: the salt has rotated")
	ErrBadHash   = errors.New("counts: not a lowercase hex SHA-256")
	ErrFull      = errors.New("counts: too many distinct hashes this period")
)

// Add counts one opted-in hash made with salt. It returns how many times
// that hash has now been sent and how many hashes were sent in all, both
// within the current salt period.
func (s *Store) Add(salt, hash string) (same uint32, total uint64, err error) {
	if !isHex(hash, hashHex) {
		return 0, 0, ErrBadHash
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if err := s.rotate(); err != nil {
		return 0, 0, err
	}
	r := &s.st.Rarity
	if subtle.ConstantTimeCompare([]byte(salt), []byte(r.Salt)) != 1 {
		return 0, 0, ErrStaleSalt
	}
	n, known := r.Hashes[hash]
	if !known && len(r.Hashes) >= MaxHashes {
		return 0, 0, ErrFull
	}
	if n < ^uint32(0) {
		n++
	}
	r.Hashes[hash] = n
	r.Total++
	s.dirty = true
	return n, r.Total, nil
}

func isHex(s string, n int) bool {
	if len(s) != n {
		return false
	}
	for i := 0; i < len(s); i++ {
		if c := s[i]; (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return false
		}
	}
	return true
}

// Stats is the body of GET /api/stats. It carries counts only: no hash
// leaves the edge.
type Stats struct {
	Days   []StatsDay  `json:"days"`
	Rarity StatsRarity `json:"rarity"`
}

type StatsDay struct {
	Date string `json:"day"`
	Day
}

type StatsRarity struct {
	Total       uint64 `json:"total"`       // hashes sent this salt period
	Distinct    int    `json:"distinct"`    // different hashes among them
	RotatesDays int    `json:"rotatesDays"` // how long one salt lives
	NextSalt    string `json:"nextSalt"`    // UTC day the salt next rotates and these two reset
}

// Stats returns every day held, oldest first, and the rarity totals.
func (s *Store) Stats() Stats {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.rotate()
	out := Stats{Days: make([]StatsDay, 0, len(s.st.Days))}
	for k, d := range s.st.Days {
		out.Days = append(out.Days, StatsDay{Date: k, Day: *d})
	}
	sort.Slice(out.Days, func(i, j int) bool { return out.Days[i].Date < out.Days[j].Date })
	r := &s.st.Rarity
	next := time.Unix((r.Period+1)*int64(s.cfg.SaltDays)*86400, 0).UTC()
	out.Rarity = StatsRarity{Total: r.Total, Distinct: len(r.Hashes), RotatesDays: s.cfg.SaltDays, NextSalt: next.Format(dayLayout)}
	return out
}

// Flush saves the counters if they changed since the last save.
func (s *Store) Flush() error {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	if err := s.rotate(); err != nil {
		s.mu.Unlock()
		return err
	}
	return s.saveAndUnlock()
}

// saveAndUnlock writes the file whole, syncs it and renames it into place,
// so a crash or a power cut leaves the old file or the new one, never an
// empty or half-written one. Callers hold mu, and it is released here before
// the disk is touched: only the encoding happens under it.
func (s *Store) saveAndUnlock() error {
	if !s.dirty {
		s.mu.Unlock()
		return nil
	}
	b, err := json.Marshal(&s.st)
	if err != nil {
		s.mu.Unlock()
		return err
	}
	s.dirty = false
	s.saveMu.Lock()
	s.mu.Unlock()
	err = writeFileSynced(s.cfg.File, b)
	s.saveMu.Unlock()
	if err != nil {
		s.mu.Lock()
		s.dirty = true
		s.mu.Unlock()
	}
	return err
}

func writeFileSynced(file string, b []byte) error {
	tmp := file + ".tmp"
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	_, err = f.Write(b)
	if err == nil {
		err = f.Sync()
	}
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		return err
	}
	if err := os.Rename(tmp, file); err != nil {
		return err
	}
	// Sync the folder too, or the rename itself can be lost.
	if d, err := os.Open(filepath.Dir(file)); err == nil {
		d.Sync()
		d.Close()
	}
	return nil
}

// Run saves on a timer until ctx ends, then once more.
func (s *Store) Run(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			if err := s.Flush(); err != nil {
				log.Printf("counts not saved: %v", err)
			}
			return
		case <-t.C:
			if err := s.Flush(); err != nil {
				log.Printf("counts not saved: %v", err)
			}
		}
	}
}

// Register adds the three routes to mux. A nil Store adds none.
func (s *Store) Register(mux *http.ServeMux) {
	if s == nil {
		return
	}
	mux.HandleFunc("/api/count/", s.serveCount)
	mux.HandleFunc("/api/rarity", s.serveRarity)
	mux.HandleFunc("/api/stats", s.serveStats)
}

// ownPage reports whether a POST came from the page itself. Browsers mark
// every request with Sec-Fetch-Site, so another site can't push the
// counters up from its visitors' browsers. A client that sends no such
// header is let through: the header says nothing about who the visitor is
// and nothing from it is kept.
func ownPage(r *http.Request) bool {
	v := r.Header.Get("Sec-Fetch-Site")
	return v == "" || v == "same-origin"
}

// A page load sends at most 5 beacons and 1 or 2 rarity posts. One
// connection gets ConnBurst posts at once and one more every ConnRefill, and
// 429 past that, so one HTTP/2 connection can't drive the counters or the
// hash table at the speed of its streams. The budget lives with the
// connection and is gone when it closes: it is not keyed by address and
// nothing about it is written anywhere.
const (
	ConnBurst  = 12
	ConnRefill = 5 * time.Second
)

type budget struct {
	mu     sync.Mutex
	tokens int
	last   time.Time
}

func (b *budget) take(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if n := int(now.Sub(b.last) / ConnRefill); n > 0 {
		b.tokens = min(ConnBurst, b.tokens+n)
		b.last = b.last.Add(time.Duration(n) * ConnRefill)
	}
	if b.tokens <= 0 {
		return false
	}
	b.tokens--
	return true
}

type budgetKey struct{}

// ConnContext is an http.Server.ConnContext that gives each connection its
// own budget of count and rarity posts. A request with no budget in its
// context (a handler called directly in a test) is not limited.
func ConnContext(ctx context.Context, _ net.Conn) context.Context {
	return context.WithValue(ctx, budgetKey{}, &budget{tokens: ConnBurst, last: time.Now()})
}

func post(w http.ResponseWriter, r *http.Request) bool {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return false
	}
	if b, _ := r.Context().Value(budgetKey{}).(*budget); b != nil && !b.take(time.Now()) {
		w.Header().Set("Retry-After", strconv.Itoa(int(ConnRefill/time.Second)))
		http.Error(w, "too many requests", http.StatusTooManyRequests)
		return false
	}
	if !ownPage(r) {
		http.Error(w, "forbidden", http.StatusForbidden)
		return false
	}
	return true
}

// serveCount answers POST /api/count/<event>, the target of the page's
// navigator.sendBeacon calls. The event name in the path is the whole
// message. The body is never read and the query is ignored.
func (s *Store) serveCount(w http.ResponseWriter, r *http.Request) {
	if !post(w, r) {
		return
	}
	if !s.Count(strings.TrimPrefix(r.URL.Path, "/api/count/")) {
		http.NotFound(w, r)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type rarityRequest struct {
	Salt string `json:"salt"`
	Hash string `json:"hash"`
}

// RarityResponse is the body of a counted POST /api/rarity.
type RarityResponse struct {
	Same  uint32 `json:"same"`  // times this hash was sent this period, this one included
	Total uint64 `json:"total"` // hashes sent this period
}

// serveRarity answers POST /api/rarity with {"salt","hash"}. The page
// sends it only after the visitor presses the opt-in button.
func (s *Store) serveRarity(w http.ResponseWriter, r *http.Request) {
	if !post(w, r) {
		return
	}
	var req rarityRequest
	b, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 256))
	if err != nil || json.Unmarshal(b, &req) != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	same, total, err := s.Add(req.Salt, req.Hash)
	switch {
	case errors.Is(err, ErrBadHash):
		http.Error(w, "bad request", http.StatusBadRequest)
	case errors.Is(err, ErrStaleSalt):
		// The page fetches the readout again for the new salt.
		http.Error(w, "salt rotated", http.StatusConflict)
	case err != nil:
		http.Error(w, "not counting right now", http.StatusServiceUnavailable)
	default:
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(RarityResponse{Same: same, Total: total})
	}
}

// serveStats answers GET /api/stats for a caller holding the token. With
// no token configured the route does not exist.
func (s *Store) serveStats(w http.ResponseWriter, r *http.Request) {
	if s.cfg.Token == "" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", "GET")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	// Compare digests, so the time taken says nothing about the token's
	// length or how much of it matched.
	a, b := sha256.Sum256([]byte(got)), sha256.Sum256([]byte(s.cfg.Token))
	if !ok || subtle.ConstantTimeCompare(a[:], b[:]) != 1 {
		w.Header().Set("WWW-Authenticate", "Bearer")
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(s.Stats())
}
