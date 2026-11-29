"""
Pre-render the El Niño / La Niña rainfall map on sea.html and the city
sentences (map panel on sea.html, History pages).

Source: IRI ENSO teleconnection probabilities, version 1951–2022 (Lenssen,
Goddard & Mason 2020; earlier method Mason & Goddard 2001), from the IRI Data
Library: for each 0.5° land cell, ENSO phase and 3-month season, how often
seasonal rainfall (CRU TS) fell in its wettest or driest third of years.
Normally that's 1 year in 3. Cells are already masked where the shift isn't
statistically significant (hypergeometric test); we read the 95% level.
IRI's browse pages now ask users to sign in, but this dataset still downloads
without an account.

Why 95% and not 99%: with few events in some seasons (El Niño is rarely
present in spring), 99% can't be reached at all, and five phase-season pairs
come out empty worldwide, including La Niña's wet Indian monsoon. "No clear
effect" there would be wrong.

Extra filters, so the map shows effects a general reader can trust:
  - at least 5.5 in 10 events (PMIN), well above the usual 3.3 in 10;
  - patches smaller than ~40,000 km² (about the Netherlands) are dropped:
    real teleconnections are regional, chance hits are small and scattered.
    Rainfall in neighbouring cells is correlated, so chance can still make
    larger blobs (mid-latitudes in summer); the city panel gives the numbers;
  - dry seasons (under 45 mm in the 3 months, GPCC 1991–2020 climatology from
    NOAA PSL) are not judged: "wettest third" means little there.

Every view (map, panel, History page) shows one phase and one season, so a
city gets one test per view. Don't build a "strongest season of the year"
sentence from these values: picking the best of 24 phase-season pairs finds a
chance hit almost everywhere (28 of 40 European cities at 95%).

Output:
  data/enso-contours.json  24 layers (El Niño seasons 0–11, then La Niña;
      season 0 = Dec–Feb, 1 = Jan–Mar, …). Each layer has "w" and "d" (wetter
      / drier area, from 5.5 in 10 events) and "W" and "D" (inner line, from
      INNER = 7 in 10). Each is a list of polygons, a polygon a list of rings
      (outer first, then holes), a ring a list of [lat, lon] (0.1°). The
      outlines follow the 0.5° cells, blurred and simplified here; the browser
      rounds the remaining corners (Chaikin) so they read as contours. At the
      map's maximum zoom (js/enso-impacts.js) they don't claim more precision
      than the data has.
  data/enso-cities.json  per city in js/config.js: 24 values in the same
      layer order, or null if there's no data near the city (north of 72°N).
      0 no data, 1 no clear effect, 2 dry season, 10 + p wetter, 130 + p
      drier (p = % of past events). Read by js/city-summary.js.

Re-run after adding cities to js/config.js (the city file is keyed by name),
or when IRI publishes a new version of the dataset.

Usage:
    pip install netCDF4 numpy contourpy
    python scripts/build_enso_impacts.py
(on python.org macOS installs: SSL_CERT_FILE=/etc/ssl/cert.pem python …)
"""

import json
import os
import re
import tempfile
import urllib.request

import contourpy
import netCDF4
import numpy as np

IRI_URL = ("https://iridl.ldeo.columbia.edu/SOURCES/.IRI/.Analyses/.ENSO-RP/"
           ".ver1951-2022/.prob/significance/95/VALUE/data.nc")
GPCC_URL = "https://downloads.psl.noaa.gov/Datasets/gpcc/full_v2020/precip.mon.ltm.v2020.nc"
PMIN = 0.55          # minimum share of events in the wet / dry third
INNER = 0.70         # inner contour line
MIN_KM2 = 40000      # smallest patch kept
DRY_MM = 45          # 3-month total below which a season counts as dry
LAT_N, LAT_S = 72, -56
SIMPLIFY_DEG = 0.12  # Douglas-Peucker tolerance for the outlines
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.join(HERE, "..")
CACHE = os.path.join(tempfile.gettempdir(), "climalens-enso")

Y = np.arange(-89.75, 90, 0.5)      # IRI grid: rows south → north
X = np.arange(-179.75, 180, 0.5)
CELL_KM2 = (111.2 * 0.5) ** 2 * np.cos(np.radians(Y))[:, None] * np.ones((1, 720))
IN_BAND = (Y > LAT_S) & (Y < LAT_N)


def fetch(url, name):
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, name)
    if not os.path.exists(path):
        print("downloading", url)
        with urllib.request.urlopen(url, timeout=600) as r, open(path + ".part", "wb") as f:
            f.write(r.read())
        os.replace(path + ".part", path)
    with open(path, "rb") as f:
        if f.read(4) not in (b"CDF\x01", b"CDF\x02", b"\x89HDF"):
            os.remove(path)
            raise SystemExit(f"{url} did not return NetCDF (sign-in page?)")
    return netCDF4.Dataset(path)


def load():
    d = fetch(IRI_URL, "iri-enso-sig95.nc")
    dims = d["prob"].dimensions
    if dims != ("significance", "anomaly", "ENSO", "T", "Y", "X"):
        raise SystemExit(f"unexpected IRI layout {dims}")
    p = np.ma.filled(d["prob"][0].astype(float), np.nan)   # anomaly, ENSO, T, Y, X
    p[p > 1.5] = np.nan
    land = np.isfinite(p).any(axis=(0, 1, 2))

    g = fetch(GPCC_URL, "gpcc-ltm.nc")                       # rows north → south, lon 0..360
    pr = np.ma.filled(g["precip"][:].astype(float), np.nan)[:, ::-1, :]
    pr = np.concatenate([pr[:, :, 360:], pr[:, :, :360]], axis=2)
    seasonal = np.stack([pr[[(t - 1) % 12, t, (t + 1) % 12]].sum(0) for t in range(12)])
    return p, land, seasonal


def small_patches(mask):
    """8-connected patches (wrapping in longitude) smaller than MIN_KM2."""
    lab = np.zeros(mask.shape, int)
    out = np.zeros(mask.shape, bool)
    H, W = mask.shape
    n = 0
    for j, i in zip(*np.nonzero(mask)):
        if lab[j, i]:
            continue
        n += 1
        stack, cells = [(j, i)], []
        lab[j, i] = n
        while stack:
            y, x = stack.pop()
            cells.append((y, x))
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    yy, xx = y + dy, (x + dx) % W
                    if 0 <= yy < H and mask[yy, xx] and not lab[yy, xx]:
                        lab[yy, xx] = n
                        stack.append((yy, xx))
        ys, xs = map(list, zip(*cells))
        if CELL_KM2[ys, xs].sum() < MIN_KM2:
            out[ys, xs] = True
    return out


def layer(p, land, seasonal, e, t):
    """Encoded values for ENSO phase e (0 El Niño, 1 La Niña), season t."""
    wet = np.nan_to_num(p[0, e, t])
    dry = np.nan_to_num(p[1, e, t])
    sign = np.where((wet >= PMIN) & (wet > dry), 1, np.where((dry >= PMIN) & (dry > wet), -1, 0))
    drys = land & ~(seasonal[t] >= DRY_MM)        # missing rainfall counts as dry
    sign[~land | drys | ~IN_BAND[:, None]] = 0
    for s in (1, -1):
        sign[(sign == s) & small_patches(sign == s)] = 0
    v = np.zeros(land.shape, np.uint8)
    v[land] = 1
    v[drys] = 2
    v[sign == 1] = 10 + np.round(wet[sign == 1] * 100).astype(np.uint8)
    v[sign == -1] = 130 + np.round(dry[sign == -1] * 100).astype(np.uint8)
    return v


# ── Outlines ─────────────────────────────────────────────────────────────────

def blur(a):
    """[1 2 1] / 4 in both directions, twice; wraps in longitude."""
    for _ in range(2):
        a = (np.roll(a, 1, 1) + 2 * a + np.roll(a, -1, 1)) / 4
        a = np.vstack([a[:1], a, a[-1:]])
        a = (a[:-2] + 2 * a[1:-1] + a[2:]) / 4
    return a


def simplify(ring, tol):
    """Douglas-Peucker on a closed ring of (lon, lat)."""
    if len(ring) < 5:
        return ring
    keep = np.zeros(len(ring), bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(ring) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        seg = ring[b] - ring[a]
        rel = ring[a + 1:b] - ring[a]
        n = np.hypot(*seg)
        d = np.abs(seg[0] * rel[:, 1] - seg[1] * rel[:, 0]) / n if n else np.hypot(rel[:, 0], rel[:, 1])
        k = int(np.argmax(d))
        if d[k] > tol:
            keep[a + 1 + k] = True
            stack += [(a, a + 1 + k), (a + 1 + k, b)]
    return ring[keep]


def outlines(mask):
    """Filled contour of a cell mask → polygons of [lat, lon] rings."""
    if not mask.any():
        return []
    field = blur(mask.astype(float))
    gen = contourpy.contour_generator(X, Y, field, fill_type=contourpy.FillType.OuterOffset)
    points, offsets = gen.filled(0.5, 10)
    polys = []
    for pts, offs in zip(points, offsets):
        rings = []
        for k in range(len(offs) - 1):
            ring = simplify(pts[offs[k]:offs[k + 1]], SIMPLIFY_DEG)
            if len(ring) < 4:
                continue
            rings.append([[round(float(lat), 1), round(float(lon), 1)] for lon, lat in ring[:-1]])
        if rings:
            polys.append(rings)
    return polys


# ── Cities ───────────────────────────────────────────────────────────────────

def cities():
    src = open(os.path.join(ROOT, "js", "config.js"), encoding="utf-8").read()
    found = re.findall(r"\{\s*name:\s*'([^']+)',\s*lat:\s*(-?[\d.]+),\s*lon:\s*(-?[\d.]+)", src)
    if not found:
        raise SystemExit("no cities found in js/config.js")
    return [(n, float(a), float(o)) for n, a, o in found]


def city_cell(land, lat, lon):
    """The city's cell, or the nearest land cell within 1° (coastal cities)."""
    j0, i0 = int(np.abs(Y - lat).argmin()), int(np.abs(X - lon).argmin())
    best = None
    for dj in range(-2, 3):
        for di in range(-2, 3):
            j, i = j0 + dj, (i0 + di) % 720
            if 0 <= j < 360 and IN_BAND[j] and land[j, i]:
                d = dj * dj + di * di
                if best is None or d < best[0]:
                    best = (d, j, i)
    return best and best[1:]


def main():
    p, land, seasonal = load()
    layers = [layer(p, land, seasonal, e, t) for e in (0, 1) for t in range(12)]

    contours = []
    for v in layers:
        pct = np.where(v >= 130, v - 130, np.where(v >= 10, v - 10, 0)) / 100
        wet, dry = (v >= 10) & (v < 130), v >= 130
        contours.append({
            "w": outlines(wet), "W": outlines(wet & (pct >= INNER)),
            "d": outlines(dry), "D": outlines(dry & (pct >= INNER)),
        })
    out_c = os.path.join(ROOT, "data", "enso-contours.json")
    with open(out_c, "w") as f:
        json.dump(contours, f, separators=(",", ":"))
    print(out_c, os.path.getsize(out_c) // 1024, "KB")

    out = {}
    for name, lat, lon in cities():
        cell = city_cell(land, lat, lon)
        out[name] = [int(v[cell]) for v in layers] if cell else None
    out_j = os.path.join(ROOT, "data", "enso-cities.json")
    with open(out_j, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    print(out_j, len(out), "cities,", sum(v is None for v in out.values()), "without data")


if __name__ == "__main__":
    main()
