// Package config loads shared planet configuration (config/planets.json) and provides coordinate projection.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
)

// Vec3 is a 3D world coordinate.
type Vec3 struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

// PlanetBounds defines the inclusive surface block range of a planet map.
type PlanetBounds struct {
	MinX float64 `json:"minX"`
	MaxX float64 `json:"maxX"`
	MinZ float64 `json:"minZ"`
	MaxZ float64 `json:"maxZ"`
}

// GeoBounds defines the geographic latitude/longitude window mapped to PlanetBounds.
type GeoBounds struct {
	MinLat float64 `json:"minLat"`
	MaxLat float64 `json:"maxLat"`
	MinLon float64 `json:"minLon"`
	MaxLon float64 `json:"maxLon"`
}

// OrbitBodyConfig defines how a planet appears in the Orbit dimension.
type OrbitBodyConfig struct {
	EntityID      string  `json:"entityId"`
	Center        Vec3    `json:"center"`
	Radius        float64 `json:"radius"`
	CaptureRadius float64 `json:"captureRadius"`
}

// PlanetDefinition describes a single planet shared between Add-On and worldgen.
type PlanetDefinition struct {
	ID                 string          `json:"id"`
	DimensionID        string          `json:"dimensionId"`
	DimensionNumericID int32           `json:"dimensionNumericId,omitempty"`
	Bounds             PlanetBounds    `json:"bounds"`
	GeoBounds          GeoBounds       `json:"geoBounds"`
	AtmosphereTopY     float64         `json:"atmosphereTopY"`
	LandingY           float64         `json:"landingY"`
	Gravity            float64         `json:"gravity"`
	Breathable         bool            `json:"breathable"`
	Orbit              OrbitBodyConfig `json:"orbit"`
}

// OrbitDimensionConfig describes the Orbit dimension settings.
type OrbitDimensionConfig struct {
	DimensionID        string `json:"dimensionId"`
	DimensionNumericID int32  `json:"dimensionNumericId,omitempty"`
	Spawn              Vec3   `json:"spawn"`
	FogID              string `json:"fogId"`
	FogUserID          string `json:"fogUserId"`
}

// PlanetsConfig mirrors config/planets.json.
type PlanetsConfig struct {
	Orbit   OrbitDimensionConfig `json:"orbit"`
	Planets []PlanetDefinition   `json:"planets"`
}

// LandmarkDefinition describes a named world landmark/city at real geographic coordinates.
type LandmarkDefinition struct {
	ID         string  `json:"id"`
	Name       string  `json:"name"`
	NameRu     string  `json:"nameRu,omitempty"`
	Region     string  `json:"region,omitempty"`
	PlanetID   string  `json:"planetId"`
	Lat        float64 `json:"lat"`
	Lon        float64 `json:"lon"`
	Kind       string  `json:"kind"`
	CityStyle  string  `json:"cityStyle,omitempty"`
	CityRadius int     `json:"cityRadius,omitempty"`
}

// LandmarksConfig mirrors config/landmarks.json.
type LandmarksConfig struct {
	Landmarks []LandmarkDefinition `json:"landmarks"`
}

// LoadLandmarks reads a landmarks.json file.
func LoadLandmarks(path string) ([]LandmarkDefinition, error) {
	//nolint:gosec // Config path is an explicit CLI/caller argument.
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read landmarks config %s: %w", path, err)
	}
	var cfg LandmarksConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse landmarks config %s: %w", path, err)
	}
	return cfg.Landmarks, nil
}

// Load reads and validates a planets.json file.
func Load(path string) (*PlanetsConfig, error) {
	//nolint:gosec // Config path is an explicit CLI/caller argument.
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read planets config %s: %w", path, err)
	}
	var cfg PlanetsConfig
	if err := json.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse planets config %s: %w", path, err)
	}
	if cfg.Orbit.DimensionID == "" {
		return nil, errors.New("invalid planets config: orbit.dimensionId is empty")
	}
	if len(cfg.Planets) == 0 {
		return nil, errors.New("invalid planets config: planets list is empty")
	}
	for _, p := range cfg.Planets {
		if p.Bounds.MinX >= p.Bounds.MaxX || p.Bounds.MinZ >= p.Bounds.MaxZ {
			return nil, fmt.Errorf("invalid planet %q: bounds min >= max", p.ID)
		}
		if p.GeoBounds.MinLat >= p.GeoBounds.MaxLat || p.GeoBounds.MinLon >= p.GeoBounds.MaxLon {
			return nil, fmt.Errorf("invalid planet %q: geoBounds min >= max", p.ID)
		}
	}
	return &cfg, nil
}

// PlanetByID finds a planet definition by ID.
func (c *PlanetsConfig) PlanetByID(id string) (*PlanetDefinition, error) {
	for i := range c.Planets {
		if c.Planets[i].ID == id {
			return &c.Planets[i], nil
		}
	}
	return nil, fmt.Errorf("planet %q not found in config", id)
}

func isGlobalLon(p *PlanetDefinition) bool {
	return math.Abs(p.GeoBounds.MinLon+180) < 1e-6 && math.Abs(p.GeoBounds.MaxLon-180) < 1e-6
}

func clamp(v, lo, hi float64) float64 {
	return math.Max(lo, math.Min(hi, v))
}

func wrapRange(v, lo, hi float64) float64 {
	span := hi - lo
	shifted := math.Mod(math.Mod(v-lo, span)+span, span)
	return lo + shifted
}

// SurfaceToGeo converts flat block coordinates (x, z) to geographic (lat, lon).
// Matches addon/scripts/core/projection.ts.
func SurfaceToGeo(p *PlanetDefinition, x, z float64) (lat, lon float64) {
	var normX float64
	if isGlobalLon(p) {
		normX = (wrapRange(x, p.Bounds.MinX, p.Bounds.MaxX) - p.Bounds.MinX) / (p.Bounds.MaxX - p.Bounds.MinX)
	} else {
		normX = clamp((x-p.Bounds.MinX)/(p.Bounds.MaxX-p.Bounds.MinX), 0, 1)
	}
	normZ := clamp((z-p.Bounds.MinZ)/(p.Bounds.MaxZ-p.Bounds.MinZ), 0, 1)

	lon = p.GeoBounds.MinLon + normX*(p.GeoBounds.MaxLon-p.GeoBounds.MinLon)
	lat = p.GeoBounds.MaxLat - normZ*(p.GeoBounds.MaxLat-p.GeoBounds.MinLat)
	if lon == 180 {
		lon = -180
	}
	return clamp(lat, -90, 90), lon
}

// GeoToSurface converts geographic (lat, lon) to flat block coordinates (x, z).
// Matches addon/scripts/core/projection.ts.
func GeoToSurface(p *PlanetDefinition, lat, lon float64) (x, z float64) {
	var normLon float64
	if isGlobalLon(p) {
		normLon = (wrapRange(lon, -180, 180) - p.GeoBounds.MinLon) / (p.GeoBounds.MaxLon - p.GeoBounds.MinLon)
	} else {
		normLon = clamp((lon-p.GeoBounds.MinLon)/(p.GeoBounds.MaxLon-p.GeoBounds.MinLon), 0, 1)
	}
	clampedLat := clamp(lat, p.GeoBounds.MinLat, p.GeoBounds.MaxLat)
	normLat := (p.GeoBounds.MaxLat - clampedLat) / (p.GeoBounds.MaxLat - p.GeoBounds.MinLat)

	x = p.Bounds.MinX + normLon*(p.Bounds.MaxX-p.Bounds.MinX)
	z = p.Bounds.MinZ + normLat*(p.Bounds.MaxZ-p.Bounds.MinZ)
	return x, z
}
