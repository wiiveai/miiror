package server

import "testing"

// The lookups are off until the environment turns them on, so a local run
// or a VM with no datasets asks nobody anything.
func TestGeoFromEnv(t *testing.T) {
	t.Setenv("GEO_DIR", "")
	t.Setenv("REVERSE_DNS", "")
	c, err := FromEnv()
	if err != nil || c.GeoDir != "" || c.ReverseDNS {
		t.Fatalf("defaults: %+v, %v", c, err)
	}
	t.Setenv("GEO_DIR", "/opt/miiror/datasets/geo")
	t.Setenv("REVERSE_DNS", "on")
	c, err = FromEnv()
	if err != nil || c.GeoDir != "/opt/miiror/datasets/geo" || !c.ReverseDNS {
		t.Fatalf("set: %+v, %v", c, err)
	}
	t.Setenv("REVERSE_DNS", "off")
	if c, err = FromEnv(); err != nil || c.ReverseDNS {
		t.Fatalf("off: %+v, %v", c, err)
	}
	for _, bad := range []string{"yes", "1", "ON", "true"} {
		t.Setenv("REVERSE_DNS", bad)
		if _, err := FromEnv(); err == nil {
			t.Errorf("REVERSE_DNS=%q passed", bad)
		}
	}
}
