// Package dem downloads, caches, and samples real-world elevation from AWS Terrarium PNG tiles.
package dem

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"io"
	"math"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const (
	terrariumURLTemplate = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/%d/%d/%d.png"
	tileSize             = 256
	maxFetchWorkers      = 24
	maxMercatorLat       = 85.0
)

// Sampler returns real-world elevation in meters (negative below sea level) at (lat, lon).
type Sampler interface {
	ElevationMeters(lat, lon float64) float64
}

type tileKey struct {
	x, y int
}

// TerrariumSampler samples elevation from locally cached AWS Terrarium Web Mercator PNG tiles.
type TerrariumSampler struct {
	zoom     int
	cacheDir string
	tiles    map[tileKey]image.Image
}

// NewTerrariumSampler preloads all Terrarium tiles covering [minLat..maxLat, minLon..maxLon] at zoom concurrently.
func NewTerrariumSampler(ctx context.Context, zoom int, cacheDir string, minLat, maxLat, minLon, maxLon float64) (*TerrariumSampler, error) {
	if zoom < 0 || zoom > 15 {
		return nil, fmt.Errorf("invalid terrarium zoom %d", zoom)
	}
	if err := os.MkdirAll(cacheDir, 0o750); err != nil {
		return nil, fmt.Errorf("create DEM cache dir: %w", err)
	}

	minTX, maxTY := latLonToTile(minLat, minLon, zoom)
	maxTX, minTY := latLonToTile(maxLat, maxLon, zoom)

	var keys []tileKey
	for tx := minTX; tx <= maxTX; tx++ {
		for ty := minTY; ty <= maxTY; ty++ {
			keys = append(keys, tileKey{x: tx, y: ty})
		}
	}

	s := &TerrariumSampler{
		zoom:     zoom,
		cacheDir: cacheDir,
		tiles:    make(map[tileKey]image.Image, len(keys)),
	}

	client := &http.Client{Timeout: 30 * time.Second}
	jobs := make(chan tileKey, len(keys))
	for _, k := range keys {
		jobs <- k
	}
	close(jobs)

	var (
		mu       sync.Mutex
		wg       sync.WaitGroup
		firstErr error
	)

	workers := min(maxFetchWorkers, max(1, len(keys)))
	for range workers {
		wg.Go(func() {
			for k := range jobs {
				mu.Lock()
				failed := firstErr != nil
				mu.Unlock()
				if failed {
					return
				}
				img, err := s.loadOrFetchTile(ctx, client, k.x, k.y)
				mu.Lock()
				if err != nil {
					if firstErr == nil {
						firstErr = err
					}
				} else {
					s.tiles[k] = img
				}
				mu.Unlock()
			}
		})
	}
	wg.Wait()

	if firstErr != nil {
		return nil, firstErr
	}
	return s, nil
}

func (s *TerrariumSampler) loadOrFetchTile(ctx context.Context, client *http.Client, tx, ty int) (image.Image, error) {
	localPath := filepath.Join(s.cacheDir, fmt.Sprintf("%d", s.zoom), fmt.Sprintf("%d", tx), fmt.Sprintf("%d.png", ty))
	//nolint:gosec // Local cache path is constructed strictly from numeric tile coordinates.
	if raw, err := os.ReadFile(localPath); err == nil {
		img, decErr := png.Decode(bytes.NewReader(raw))
		if decErr != nil {
			return nil, fmt.Errorf("decode cached tile %s: %w", localPath, decErr)
		}
		return img, nil
	}

	url := fmt.Sprintf(terrariumURLTemplate, s.zoom, tx, ty)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("create request %s: %w", url, err)
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("fetch terrarium tile %s: %w", url, err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("fetch terrarium tile %s: HTTP %d", url, resp.StatusCode)
	}

	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, fmt.Errorf("read terrarium tile %s: %w", url, err)
	}

	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		return nil, fmt.Errorf("decode terrarium tile %s: %w", url, err)
	}

	if err := os.MkdirAll(filepath.Dir(localPath), 0o750); err != nil {
		return nil, fmt.Errorf("mkdir cache %s: %w", localPath, err)
	}
	if err := os.WriteFile(localPath, raw, 0o600); err != nil {
		return nil, fmt.Errorf("write cache %s: %w", localPath, err)
	}

	return img, nil
}

// ElevationMeters returns bilinearly interpolated elevation in meters at (lat, lon).
func (s *TerrariumSampler) ElevationMeters(lat, lon float64) float64 {
	fx, fy := latLonToTileFloat(lat, lon, s.zoom)
	gx := fx * tileSize
	gy := fy * tileSize

	x0 := int(math.Floor(gx))
	y0 := int(math.Floor(gy))
	dx := gx - float64(x0)
	dy := gy - float64(y0)

	e00 := s.sampleGlobalPixel(x0, y0)
	e10 := s.sampleGlobalPixel(x0+1, y0)
	e01 := s.sampleGlobalPixel(x0, y0+1)
	e11 := s.sampleGlobalPixel(x0+1, y0+1)

	top := e00*(1-dx) + e10*dx
	bot := e01*(1-dx) + e11*dx
	return top*(1-dy) + bot*dy
}

func (s *TerrariumSampler) sampleGlobalPixel(gx, gy int) float64 {
	n := 1 << s.zoom
	maxPx := n*tileSize - 1
	gx = min(max(gx, 0), maxPx)
	gy = min(max(gy, 0), maxPx)

	tx := gx / tileSize
	ty := gy / tileSize
	px := gx % tileSize
	py := gy % tileSize

	img, ok := s.tiles[tileKey{x: tx, y: ty}]
	if !ok {
		return 0
	}
	r16, g16, b16, _ := img.At(px, py).RGBA()
	r := float64(r16 >> 8)
	g := float64(g16 >> 8)
	b := float64(b16 >> 8)
	return (r*256.0 + g + b/256.0) - 32768.0
}

func latLonToTileFloat(lat, lon float64, zoom int) (fx, fy float64) {
	clampedLat := min(max(lat, -maxMercatorLat), maxMercatorLat)
	clampedLon := min(max(lon, -180.0), 179.9999)
	n := math.Exp2(float64(zoom))
	fx = ((clampedLon + 180.0) / 360.0) * n
	latRad := clampedLat * math.Pi / 180.0
	fy = (1.0 - math.Log(math.Tan(latRad)+1.0/math.Cos(latRad))/math.Pi) / 2.0 * n
	return fx, fy
}

func latLonToTile(lat, lon float64, zoom int) (tx, ty int) {
	fx, fy := latLonToTileFloat(lat, lon, zoom)
	n := 1 << zoom
	tx = min(max(int(math.Floor(fx)), 0), n-1)
	ty = min(max(int(math.Floor(fy)), 0), n-1)
	return tx, ty
}
