package readout

import (
	"bytes"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/wiiveai/miiror/edge/counts"
)

// The readout with the optional rarity field validates against the
// contract, and without a counts store the field is left out.
func TestRarityFieldMatchesContract(t *testing.T) {
	schema, err := jsonschema.NewCompiler().Compile("../../contract/readout.schema.json")
	if err != nil {
		t.Fatal(err)
	}
	store, err := counts.Open(counts.Config{File: filepath.Join(t.TempDir(), "counts.json"), SaltDays: 30})
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		h    Handler
		want bool
	}{
		{"with counts", Handler{LogTTLHours: 24, Counts: store}, true},
		{"without counts", Handler{LogTTLHours: 24}, false},
	} {
		w := httptest.NewRecorder()
		tc.h.ServeHTTP(w, httptest.NewRequest("GET", "https://miiror.com/api/readout", nil))
		doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(w.Body.Bytes()))
		if err != nil {
			t.Fatal(err)
		}
		if err := schema.Validate(doc); err != nil {
			t.Errorf("%s: %v\n%s", tc.name, err, w.Body)
		}
		r, has := doc.(map[string]any)["rarity"].(map[string]any)
		if has != tc.want {
			t.Errorf("%s: rarity present = %v, want %v", tc.name, has, tc.want)
		}
		if has && (r["salt"] != store.Salt().Salt || len(r) != 2) {
			t.Errorf("rarity = %v", r)
		}
	}

	// The contract refuses a rarity object that carries anything else.
	for _, bad := range []string{
		`{"v":1,"ms":1,"rarity":{"salt":"00112233445566778899aabbccddeeff","rotatesDays":30,"hash":"x"}}`,
		`{"v":1,"ms":1,"rarity":{"salt":"short","rotatesDays":30}}`,
		`{"v":1,"ms":1,"rarity":{"salt":"00112233445566778899aabbccddeeff"}}`,
	} {
		doc, _ := jsonschema.UnmarshalJSON(bytes.NewReader([]byte(bad)))
		if schema.Validate(doc) == nil {
			t.Errorf("contract accepted %s", bad)
		}
	}
}
