package config

import (
	"math"
	"path/filepath"
	"testing"
)

func TestLoadAndProjectionRoundTrip(t *testing.T) {
	cfgPath := filepath.Join("..", "..", "..", "..", "config", "planets.json")
	cfg, err := Load(cfgPath)
	if err != nil {
		t.Fatalf("Load real planets.json: %v", err)
	}

	earth, err := cfg.PlanetByID("earth")
	if err != nil {
		t.Fatalf("PlanetByID(earth): %v", err)
	}

	// Tokyo Tower coordinates must map cleanly inside Earth's mini-polygon bounds and round-trip.
	x, z := GeoToSurface(earth, 35.6586, 139.7454)
	if x < earth.Bounds.MinX || x > earth.Bounds.MaxX || z < earth.Bounds.MinZ || z > earth.Bounds.MaxZ {
		t.Fatalf("Tokyo Tower mapped out of bounds: (%f, %f)", x, z)
	}
	lat, lon := SurfaceToGeo(earth, x, z)
	if math.Abs(lat-35.6586) > 1e-6 || math.Abs(lon-139.7454) > 1e-6 {
		t.Fatalf("round-trip mismatch: got (%f, %f)", lat, lon)
	}
}
