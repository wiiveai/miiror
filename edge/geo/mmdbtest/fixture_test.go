package mmdbtest

import (
	"bytes"
	"compress/gzip"
	"flag"
	"io"
	"os"
	"path/filepath"
	"testing"
)

var update = flag.Bool("update", false, "rewrite the fixtures jobs/geo-refresh tests download")

// jobs/geo-refresh is tested against the same 2 databases the edge's tests
// build, gzipped the way DB-IP serves them. They are committed, because the
// job is Node and this writer is Go. This test holds the two together:
//
//	go test ./geo/mmdbtest -update
func TestJobFixtures(t *testing.T) {
	dir := filepath.Join("..", "..", "..", "jobs", "geo-refresh", "test", "fixture")
	for name, want := range map[string][]byte{
		"dbip-city-lite-2026-12.mmdb.gz": City().Bytes(),
		"dbip-asn-lite-2026-12.mmdb.gz":  ASN().Bytes(),
	} {
		path := filepath.Join(dir, name)
		if *update {
			var buf bytes.Buffer
			zw, _ := gzip.NewWriterLevel(&buf, gzip.BestCompression)
			zw.Write(want)
			zw.Close()
			if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		f, err := os.Open(path)
		if err != nil {
			t.Fatal(err)
		}
		zr, err := gzip.NewReader(f)
		if err != nil {
			t.Fatal(err)
		}
		got, err := io.ReadAll(zr)
		f.Close()
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got, want) {
			t.Errorf("%s is not what this package writes. Run: go test ./geo/mmdbtest -update", name)
		}
	}
}
