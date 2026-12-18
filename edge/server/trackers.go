package server

import (
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
)

// trackersPrefix is where the page asks for the tracker snapshot.
const trackersPrefix = "/data/trackers/"

// trackerFile matches the only names jobs/trackers writes: the three index
// files, and <first 2 chars>/<site>.json where the site is a plain hostname.
// Nothing else is looked for on disk, so no "..", no dotfile and no other
// kind of file can be asked for.
var trackerFile = regexp.MustCompile(`^(?:_(?:top|sites|meta)\.json|([a-z0-9][a-z0-9.-])/([a-z0-9][a-z0-9.-]{0,252})\.json)$`)

func trackerName(p string) (string, bool) {
	name, ok := strings.CutPrefix(p, trackersPrefix)
	if !ok {
		return "", false
	}
	m := trackerFile.FindStringSubmatch(name)
	if m == nil || strings.Contains(name, "..") {
		return "", false
	}
	if m[2] != "" && !strings.HasPrefix(m[2], m[1]) {
		return "", false
	}
	return name, true
}

// trackers serves the snapshot jobs/trackers builds, from dir. The directory
// lives outside the release: a job refreshes it, a deploy doesn't. Every
// answer is revalidated, so a new snapshot shows on the next visit. With no
// dir, or no snapshot in it yet, every path is a plain 404 and the page
// shows no company.
//
// The path of a site file names the site a visitor came from. The handler
// reads the file and keeps nothing: the request log has no path in it.
func trackers(dir string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", cacheCheck)
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		name, ok := trackerName(r.URL.Path)
		if !ok || dir == "" {
			http.NotFound(w, r)
			return
		}
		// os.Root refuses any path or symlink that leads out of dir.
		root, err := os.OpenRoot(dir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer root.Close()
		f, err := root.Open(name)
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
		w.Header().Set("Content-Type", "application/json")
		http.ServeContent(w, r, "", info.ModTime(), io.ReadSeeker(f))
	})
}
