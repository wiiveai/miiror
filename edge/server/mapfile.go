package server

import (
	"net/http"
	"os"
	"regexp"
	"strconv"
)

// mapPath is where the page asks for the map under section 02: one PMTiles
// archive, read a few thousand bytes at a time.
const mapPath = "/data/map/streets.pmtiles"

// maxMapRange is the most one request may ask for. The page's first request
// is 16 KiB and its largest tile is well under this. The archive is the
// whole planet, so a request for all of it is refused.
const maxMapRange = 8 << 20

// oneRange is the only Range header the page sends: one first and last byte.
var oneRange = regexp.MustCompile(`^bytes=([0-9]{1,15})-([0-9]{1,15})$`)

// mapArchive serves byte ranges of the archive at file, which lives outside
// the release like the tracker snapshot. With no file every request is a
// plain 404 and the page keeps its made-up particle streets.
//
// The bytes asked for say which map tiles a visitor's page drew. The page
// picks them from the network circle this edge put in the readout, never
// from the browser's own position, so a range says nothing the edge did not
// already work out. The handler keeps nothing and the request log has no
// path and no header in it.
func mapArchive(file string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", cacheCheck)
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		if file == "" {
			http.NotFound(w, r)
			return
		}
		f, err := os.Open(file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil || !info.Mode().IsRegular() {
			http.NotFound(w, r)
			return
		}
		// One short range and nothing else: no whole file, no list of
		// ranges, no open end. net/http answers a list it finds too long
		// with the whole file, so a list never reaches it.
		m := oneRange.FindStringSubmatch(r.Header.Get("Range"))
		if r.Method == http.MethodGet && !shortRange(m) {
			w.Header().Set("Content-Range", "bytes */"+strconv.FormatInt(info.Size(), 10))
			http.Error(w, "ask for one range of bytes, 8 MiB or less", http.StatusRequestedRangeNotSatisfiable)
			return
		}
		w.Header().Set("Content-Type", "application/octet-stream")
		http.ServeContent(w, r, "", info.ModTime(), f)
	})
}

func shortRange(m []string) bool {
	if m == nil {
		return false
	}
	first, _ := strconv.ParseInt(m[1], 10, 64)
	last, _ := strconv.ParseInt(m[2], 10, 64)
	return last >= first && last-first < maxMapRange
}
