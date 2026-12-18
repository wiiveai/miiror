package server

import (
	"io"
	"io/fs"
	"net/http"
	"os"
	"path"
	"regexp"
	"strings"
)

// hashed matches the files Vite names after their content, such as
// /assets/index-BfXk3a9d.js. Their bytes never change under that name.
// Vite's hash is 8 base64url characters after the last "-". A plain word in
// that place (/assets/particle-renderer.js) is not a hash, so the hash must
// also hold a digit, a capital, "_" or "-". The rare all-lowercase hash is
// revalidated instead, which costs a request and breaks nothing.
var hashedName = regexp.MustCompile(`^/assets/(?:[^/]+/)*[^/]+-([A-Za-z0-9_-]{8})\.[A-Za-z0-9]+$`)

func hashed(p string) bool {
	m := hashedName.FindStringSubmatch(p)
	return m != nil && strings.ContainsAny(m[1], "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_-")
}

const (
	cacheForever = "public, max-age=31536000, immutable"
	cacheCheck   = "no-cache"
)

// static serves the built client from dir. Hashed assets are cached for a
// year; everything else is revalidated on each visit. It never lists a
// directory and never leaves dir.
func static(dir string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		p := path.Clean("/" + r.URL.Path)
		for _, seg := range strings.Split(p, "/") {
			if strings.HasPrefix(seg, ".") {
				http.NotFound(w, r)
				return
			}
		}
		// os.Root refuses any path or symlink that leads out of dir.
		root, err := os.OpenRoot(dir)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer root.Close()
		f, info, err := open(root, strings.TrimPrefix(p, "/"))
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		if hashed(p) {
			w.Header().Set("Cache-Control", cacheForever)
		} else {
			w.Header().Set("Cache-Control", cacheCheck)
		}
		http.ServeContent(w, r, info.Name(), info.ModTime(), f.(io.ReadSeeker))
	})
}

func open(root *os.Root, name string) (fs.File, fs.FileInfo, error) {
	if name == "" {
		name = "index.html"
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, nil, err
	}
	info, err := f.Stat()
	if err == nil && info.IsDir() {
		f.Close()
		return open(root, path.Join(name, "index.html"))
	}
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, nil, fs.ErrNotExist
	}
	return f, info, nil
}
