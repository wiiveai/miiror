package trace

import (
	"go/parser"
	"go/token"
	"os"
	"strconv"
	"strings"
	"testing"
)

// Nothing about a route is logged, written to disk or sent to a service:
// the package has no way to do any of it. A new import of one of these
// packages has to be argued for in review, against guardrail 2.
func TestPackageCannotLogOrCallOut(t *testing.T) {
	banned := map[string]string{
		"log": "logs", "log/slog": "logs", "fmt": "prints", "os": "writes files",
		"io/ioutil": "writes files", "net/http/httputil": "calls out", "net/rpc": "calls out",
		"github.com/wiiveai/miiror/edge/reqlog": "writes the request log",
	}
	files, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	checked := 0
	for _, f := range files {
		if !strings.HasSuffix(f.Name(), ".go") || strings.HasSuffix(f.Name(), "_test.go") {
			continue
		}
		src, err := os.ReadFile(f.Name())
		if err != nil {
			t.Fatal(err)
		}
		parsed, err := parser.ParseFile(token.NewFileSet(), f.Name(), src, parser.ImportsOnly)
		if err != nil {
			t.Fatal(err)
		}
		checked++
		for _, im := range parsed.Imports {
			path, _ := strconv.Unquote(im.Path.Value)
			if why, bad := banned[path]; bad {
				t.Errorf("%s imports %q, which %s", f.Name(), path, why)
			}
		}
		// The handler serves requests with net/http. It must not make any,
		// and must not resolve a name.
		for _, call := range []string{"http.Get", "http.Post", "http.Head", "http.Client", "http.DefaultClient", "http.NewRequest", "net.Lookup", "net.Dial", "net.Resolver", "println("} {
			if strings.Contains(string(src), call) {
				t.Errorf("%s uses %s", f.Name(), call)
			}
		}
	}
	if checked < 3 {
		t.Fatalf("checked %d source files, want the whole package", checked)
	}
}
