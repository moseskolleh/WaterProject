"""Bundle the toolkit's reference data into the standalone web app.

The browser app carries the same editable reference tables the Python
package does - WHO/national guideline values, the RWSN cost catalogue,
the supervision checklists, separation distances, district and chiefdom
populations and the map layers - plus the three sample datasets, so
every page works offline with one click.

Nothing here is transcribed by hand: the CSVs, the GeoJSON and the
sentence catalogue (``text/*.yaml``) under ``src/groundwater/data`` are
the single source of truth and this script
mechanically re-emits them as ``docs/js/gwt-data.js`` and the two
bundles beside it. Run it whenever that data changes:

    python web/build_webapp_data.py

The sample workbooks are embedded as the original .xlsx bytes rather
than as pre-parsed records, so loading a sample exercises exactly the
same reader an uploaded file does.

The map layers and the sample workbooks are most of the data by weight,
about 830 KB of what was one 910 KB file, and the first screen uses
neither. On a phone signal every one of those bytes stood between the
user and a page that answers, so they are written to scripts of their
own, ``gwt-geo.js`` and ``gwt-samples.js``, which the app fetches the
first time a map or a sample is wanted. ``gwt-data.js`` keeps the rest,
each sample's label, site and file names included, so the Overview can
offer the samples before their bytes have arrived.
"""

from __future__ import annotations

import base64
import csv
import io
import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "src"))
DATA = REPO / "src" / "groundwater" / "data"
OUT = REPO / "docs" / "js" / "gwt-data.js"

# The scripts loaded on demand, by the name the app asks for each by, and
# relative to gwt-data.js. web/build_offline.py reads them out of the
# generated file to precache them with the rest of the shell.
BUNDLES = {
    "geo": "gwt-geo.js",
    "samples": "gwt-samples.js",
}
BUNDLE_OUT = {name: OUT.parent / file for name, file in BUNDLES.items()}


def toolkit_version() -> str:
    """The version pyproject.toml declares, which the About page shows.

    Read from the file rather than from the installed package, so a bundle
    built from a checkout names the release that checkout is, not whatever
    was last pip-installed. A regex rather than tomllib, which Python 3.10
    does not have.
    """
    import re

    text = (REPO / "pyproject.toml").read_text(encoding="utf-8")
    match = re.search(r'^version\s*=\s*"([^"]+)"', text, re.MULTILINE)
    if not match:
        raise ValueError("pyproject.toml declares no version")
    return match.group(1)



def engine_digest() -> str:
    """The SHA-256 of the browser engine's source, gwt-core.js.

    The browser's inversion cache names the engine that computed a result
    by the release and this digest, so a change to the engine between two
    releases is a different engine and finds none of the old one's results.
    Line endings are normalised, so a Windows checkout builds the same
    bundle.

    The configuration defaults and the sentence catalogue that this bundle
    carries beside the engine are not in the digest. A reworded sentence is
    not a different inversion, and the cache key already holds the whole VES
    configuration an inversion ran with, so a changed VES default is a
    different key without it.
    """
    import hashlib

    source = (REPO / "docs" / "js" / "gwt-core.js").read_bytes().replace(b"\r\n", b"\n")
    return hashlib.sha256(source).hexdigest()


# CSV tables, emitted as arrays of row objects keyed by the header row.
CSV_TABLES = {
    "whoGuidelines": "who_guidelines.csv",
    "costItems": "borehole_cost_items.csv",
    "supervisionChecklists": "supervision_checklists.csv",
    "separationDistances": "site_separation_distances.csv",
    "districts": "sl_districts.csv",
    "chiefdomDistrict": "sl_chiefdom_district.csv",
    "populationDistrict": "sl_population_district.csv",
    "populationChiefdom": "sl_population_chiefdom.csv",
    "censusCrosswalk": "sl_census_crosswalk.csv",
    # the fixed scale the coverage map is coloured by, so both engines class
    # the same number the same way rather than each rescaling to its own figure
    "coverageServiceClasses": "coverage_service_classes.csv",
    # what each bundled example file actually contains, so the browser's
    # certification gate can say so on the reports it writes from them
    "sampleProvenance": "sample_provenance.csv",
    # what the coarse USGS geology classes are actually made of, so the
    # browser's map key names the rock rather than repeating an age that is
    # wrong for the one polygon anybody in this country reads first
    "lithologyCrosswalk": "sl_lithology_usgs_crosswalk.csv",
    # the other ways a chiefdom is written: as the census spells it, as an
    # older boundary file cut it short, or as it was called before it was
    # split in 2017, so a sheet that says "Makari Gbanti" still gets its map
    "chiefdomNames": "sl_chiefdom_names.csv",
}

# Map layers. Coordinates are rounded to 5 decimal places (about 1 m at the
# equator, far finer than the source boundaries) which roughly halves the
# payload with no visible difference at any zoom the app offers.
GEOJSON_LAYERS = {
    "geology": "sl_geology_usgs.geojson",
    "hydrogeology": "sl_hydrogeology_bgs.geojson",
}

# The layers that are stored as whole numbers, and go into the bundle as they
# are. The browser adds the steps up and multiplies by the scale exactly as
# the package does, so both engines hold the same coordinates to the last bit:
# gwt-core.js unpacks the boundaries, gwt-charts.js the ground of the maps.
PACKED_LAYERS = {
    "boundaries": "sl_boundaries_cod_ab.topojson",
    "basemap": "sl_basemap_osm.json",
}

COORD_DECIMALS = 5

# The bundled sample datasets, transcribed from real survey and completion
# reports. Keyed by the project the app offers on the Overview page.
#
# The ``site`` block here is only the fallback. The header block on the
# workbook is the source of truth and is read out of it below: a hand-copied
# district drifts from the sheet the app then parses, and the browser and the
# Python engine end up disagreeing about where the same borehole is.
SAMPLE_PROJECTS = {
    "rokel": {
        "label": "Rokel - geophysical survey",
        "note": "Two Schlumberger soundings from a Living Water International "
                "siting survey; drives the VES, maps and geophysical report pages.",
        # Only the roles the browser engine actually reads. It has no
        # IPI2Win model reader - the Python package does, and
        # examples/run_rokel_geophysics.py uses it - so shipping
        # rokel_ipi2win_models.xlsx here put a workbook in the bundle that
        # nothing could open. The file stays under examples/data for the
        # Python example.
        "files": {
            "ves": "rokel/rokel_ves.xlsx",
        },
        "site": {
            "client": "Living Water International", "community": "Rokel",
            # the sheet says "Western Area", which is not one of the sixteen
            # districts; the recorded position settles it as Western Area Rural
            "district": "Western Area Rural", "project": "Geophysical Survey",
        },
    },
    "kuntolo": {
        "label": "Kuntoloh - step drawdown test",
        "note": "A three-step test whose discharges were never written on the "
                "sheet; shows the pending-yield path and the manual entry that "
                "resolves it.",
        "files": {"pumping": "kuntolo/kuntolo_step_test.xlsx"},
        "site": {
            "client": "ACF", "community": "Kuntoloh",
            "district": "Port Loko",
        },
    },
    "dr_timbo": {
        "label": "Dr Timbo - drilling to handover",
        "note": "A complete borehole: drilling log, constant discharge test and "
                "water quality analysis, enough for the completion, pumping "
                "test, quality and handover reports.",
        "files": {
            "drilling": "dr_timbo/dr_timbo_drilling_log.xlsx",
            "pumping": "dr_timbo/dr_timbo_constant_test.xlsx",
            "quality": "dr_timbo/dr_timbo_water_quality.xlsx",
        },
        "site": {
            "client": "Dr. Timbo", "community": "Dr. Timbo's Residence",
            "district": "Western Area Rural",
        },
    },
}

BRAND_ASSETS = {"icon": "brand/icon.svg"}


# The readers the app itself uses, in the order the header block is most
# likely to be complete: a drilling log carries the fullest one.
_SITE_READERS = ("drilling", "pumping", "quality", "ves")

_SITE_FIELDS = (
    "client", "project", "community", "chiefdom", "district", "project_ref",
    "easting", "northing", "utm_zone", "elevation_m", "date", "supervisor",
    "contractor",
)


def site_from_workbooks(sources: dict[str, Path], fallback: dict) -> dict:
    """Read the sample's header block out of its own workbooks.

    The app parses these files on load, so anything written here by hand is
    a second copy that can disagree with the first. Values found on a sheet
    win; the hand-written block only fills what no sheet carries.
    """
    from groundwater.ingestion import (
        read_drilling_workbook,
        read_pumping_workbook,
        read_quality_workbook,
        read_ves_workbook,
    )

    readers = {
        "drilling": read_drilling_workbook,
        "pumping": read_pumping_workbook,
        "quality": read_quality_workbook,
        "ves": read_ves_workbook,
    }
    site = dict(fallback)
    known_districts = {row["district"] for row in read_csv_rows("sl_districts.csv")}
    for role in _SITE_READERS:
        source = sources.get(role)
        if source is None:
            continue
        try:
            read = readers[role](source)
            # the VES reader hands back one record per sounding; they share
            # the sheet's header block, so the first one carries it
            parsed = (read[0] if isinstance(read, list) else read).site
        except Exception as exc:  # noqa: BLE001 - a bad sheet is the app's problem
            print(f"  ! could not read the header block from {source.name}: {exc}")
            continue
        if parsed is None:
            continue
        for field in _SITE_FIELDS:
            value = getattr(parsed, field, None)
            if value in (None, ""):
                continue
            # A field sheet is filled in by hand and the administrative
            # name is the field most often written loosely - "Western Area"
            # is not one of the sixteen districts. A name the country does
            # not have is not evidence, so it does not overwrite anything.
            if field == "district" and value not in known_districts:
                print(f"  ! {source.name}: district {value!r} is not one of "
                      f"the sixteen; keeping {site.get(field)!r}")
                continue
            if site.get(field) in (None, ""):
                site[field] = value
            elif str(site[field]) != str(value):
                print(f"  ! {source.name}: {field} is {value!r} on the sheet "
                      f"but {site[field]!r} in build_webapp_data.py; "
                      f"using the sheet")
                site[field] = value

    # A recorded position beats any name written on a sheet: it is the one
    # field that can be checked against the boundaries.
    if site.get("easting") is not None and site.get("northing") is not None:
        from groundwater.geo import infer_zone_for_sierra_leone, utm_to_geographic
        from groundwater.mapping import chiefdom_of

        zone = site.get("utm_zone") or infer_zone_for_sierra_leone(
            float(site["easting"]))
        lat, lon = utm_to_geographic(float(site["easting"]),
                                     float(site["northing"]), int(zone))
        chiefdom, district = chiefdom_of(lat, lon)
        for field, found in (("chiefdom", chiefdom), ("district", district)):
            if not found:
                continue
            if site.get(field) not in (None, "", found):
                print(f"  ! {field} is {site[field]!r} on the sheet but the "
                      f"recorded position falls in {found!r}; using the position")
            site[field] = found
    return site


def read_csv_rows(name: str) -> list[dict]:
    """Rows of a bundled CSV, with any ``#`` header block stripped.

    The lithology crosswalk carries its argument in comments above the
    header - which source says what, which classes are deliberately not
    annotated and why. That belongs in the repository, not in a 900 KB
    bundle the browser parses on every load, so it is dropped here.
    """
    with open(DATA / name, encoding="utf-8-sig", newline="") as fh:
        body = "".join(
            line for line in fh if not line.lstrip().startswith("#")
        )
    return [dict(row) for row in csv.DictReader(io.StringIO(body))]


def round_coords(node):
    """Round every coordinate pair in a GeoJSON geometry, in place."""
    if isinstance(node, list):
        if node and all(isinstance(v, (int, float)) for v in node):
            return [round(float(v), COORD_DECIMALS) for v in node]
        return [round_coords(v) for v in node]
    return node


def read_text_catalogue() -> dict:
    """The shared words, ``data/text/*.yaml``, by namespace."""
    from groundwater.text import text_catalogue

    return text_catalogue()


def read_geojson(name: str) -> dict:
    with open(DATA / name, encoding="utf-8") as fh:
        layer = json.load(fh)
    for feature in layer.get("features", []):
        geometry = feature.get("geometry") or {}
        if "coordinates" in geometry:
            geometry["coordinates"] = round_coords(geometry["coordinates"])
    return layer


def read_json(name: str) -> dict:
    return json.loads((DATA / name).read_text(encoding="utf-8"))


def encode_file(path: Path) -> str:
    return base64.b64encode(path.read_bytes()).decode("ascii")


def map_layers() -> dict:
    """What gwt-geo.js holds: every layer a map is drawn from.

    The two relief pictures the basemap file names go in as they are stored,
    JPEG in base64, because a page opened from disk cannot fetch a picture
    beside it and read it back.
    """
    geo = {key: read_geojson(name) for key, name in GEOJSON_LAYERS.items()}
    geo.update((key, read_json(name)) for key, name in PACKED_LAYERS.items())
    relief = geo["basemap"]["relief"]
    geo["relief"] = {part: encode_file(DATA / relief[part]) for part in ("shade", "tint")}
    return geo


def bundle_texts() -> dict[Path, str]:
    """What each generated script should hold, by where it is written."""
    payload: dict[str, object] = {"version": toolkit_version(),
                                  "engineDigest": engine_digest()}

    for key, name in CSV_TABLES.items():
        payload[key] = read_csv_rows(name)
    # the sentences both engines write, from data/text/*.yaml, read through
    # the package's own loader so the browser gets exactly what it parses
    payload["text"] = read_text_catalogue()
    # the translations of them, data/text/<language>/*.yaml, as the package
    # parses them; an empty table where none is bundled (PLAN.md step 9.2)
    from groundwater.text import translations

    payload["translations"] = translations()
    # the configuration defaults, which config.py reads from the same file
    payload["defaults"] = json.loads((DATA / "defaults.json").read_text(encoding="utf-8"))
    # the geological symbols every log, section and drawing is filled with
    payload["patterns"] = json.loads((DATA / "lithology_patterns.json").read_text(encoding="utf-8"))
    # the co-pilots' and the field kit's schedules, data/field.yaml, as the
    # package parses it
    from groundwater.field_kit import field_schedules

    payload["field"] = field_schedules()
    # the prior and the likelihood ratios of the chance of a working
    # borehole, data/success_prior.csv and success_evidence.yaml, as the
    # package parses them
    from groundwater.siting.odds import odds_tables

    payload["odds"] = odds_tables()
    # the sanitary inspection form, its score bands, the E. coli grades and
    # the risk-to-health matrix, data/sanitary_inspection.csv and
    # sanitary_risk.yaml, as the package parses them (PLAN.md step 7.5)
    from groundwater.sanitary import sanitary_tables

    payload["sanitary"] = sanitary_tables()

    # the colours, widths and type sizes both engines draw a map with
    payload["mapStyle"] = read_json("map_style.json")

    geo = map_layers()

    samples = {}
    sample_bytes: dict[str, dict[str, str]] = {}
    for key, spec in SAMPLE_PROJECTS.items():
        files = {}
        sources: dict[str, Path] = {}
        sample_bytes[key] = {}
        for role, rel in spec["files"].items():
            source = REPO / "examples" / "data" / rel
            if not source.exists():
                raise FileNotFoundError(
                    f"{source} is missing; run examples/build_sample_data.py first"
                )
            sources[role] = source
            # ``path`` is the marker the certification gate reads: it is the
            # same relative path the Streamlit picker records, so a project
            # started in either app says the same thing about where its data
            # came from. The bytes go in the samples bundle.
            files[role] = {"name": source.name, "path": rel}
            sample_bytes[key][role] = encode_file(source)
        samples[key] = {
            "label": spec["label"], "note": spec["note"],
            "site": site_from_workbooks(sources, spec["site"]), "files": files,
        }
    payload["samples"] = samples

    brand = {}
    for key, rel in BRAND_ASSETS.items():
        path = DATA / rel
        if path.exists():
            mime = "image/svg+xml" if path.suffix == ".svg" else "image/png"
            brand[key] = f"data:{mime};base64,{encode_file(path)}"
    payload["brand"] = brand

    return {
        OUT: render_data(payload),
        BUNDLE_OUT["geo"]: render_geo(geo),
        BUNDLE_OUT["samples"]: render_samples(sample_bytes),
    }


def build() -> Path:
    texts = bundle_texts()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    for path, text in texts.items():
        path.write_text(text, encoding="utf-8")
        print(f"wrote {path} ({path.stat().st_size / 1024:.0f} KB)")
    print(f"  tables: {', '.join(CSV_TABLES)}")
    print(f"  layers: {', '.join([*GEOJSON_LAYERS, *PACKED_LAYERS, 'relief'])}")
    print(f"  samples: {', '.join(SAMPLE_PROJECTS)}")
    return OUT


def _dumps(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _header(name: str, what: str) -> str:
    return (
        f"/* {name} - {what}\n"
        " *\n"
        " * GENERATED FILE - do not edit. The source of truth is the CSV,\n"
        " * GeoJSON and YAML under src/groundwater/data and the workbooks under\n"
        " * examples/data; regenerate with:\n"
        " *\n"
        " *     python web/build_webapp_data.py\n"
        " */\n"
    )


# The loader both of the app's threads use. It lives in gwt-data.js because
# that is the one script the page and the engine worker both load before any
# other of the app's, and because the bundles it fetches are written here.
LOADER = """
  /* The scripts fetched on demand, by name, relative to this file. A script
   * loaded after this one may add its own. web/build_offline.py reads every
   * GWT.bundles assignment in the shell and precaches what it names, so a
   * bundle is on the device before it is first wanted, network or not. */
  GWT.bundles = Object.assign(GWT.bundles || {}, __BUNDLES__);

  /* Beside this script, wherever the app is served from: a domain root, a
   * Pages project path, or a copy opened from disk. */
  var here = (typeof document !== 'undefined' && document.currentScript &&
    /** @type {HTMLScriptElement} */ (document.currentScript).src) ||
    (global.location && global.location.href) || '';
  var loaded = GWT.loadedBundles || (GWT.loadedBundles = {});
  var pending = {};

  function bundleUrl(name) {
    if (!Object.prototype.hasOwnProperty.call(GWT.bundles, name)) {
      throw new Error('The app has no bundle called ' + name);
    }
    return here ? new URL(GWT.bundles[name], here).href : GWT.bundles[name];
  }

  /* Whether a bundle has run. */
  GWT.hasBundle = function (name) { return loaded[name] === true; };

  /* A promise that the named bundle has run. On the page it is a script
   * element, which a copy opened from file:// can load where a fetch
   * cannot. A load that fails is forgotten, so asking again tries again. */
  GWT.load = function (name) {
    if (loaded[name]) return Promise.resolve();
    if (pending[name]) return pending[name];
    if (typeof document === 'undefined') {
      try { GWT.loadNow(name); } catch (e) { return Promise.reject(e); }
      return Promise.resolve();
    }
    var url;
    try { url = bundleUrl(name); } catch (e) { return Promise.reject(e); }
    pending[name] = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      script.src = url;
      script.onload = function () {
        delete pending[name];
        loaded[name] = true;
        resolve();
      };
      script.onerror = function () {
        delete pending[name];
        script.remove();
        reject(new Error('Could not load ' + GWT.bundles[name] + '. Open the ' +
          'app once with a network and it is kept for use without one.'));
      };
      document.head.appendChild(script);
    });
    return pending[name];
  };

  /* A worker can import a bundle part way through a task, synchronously, so
   * the engine never computes without the data it reads. The page has no
   * such call: it loads what a view needs before it draws the view. */
  if (typeof document === 'undefined' && typeof global.importScripts === 'function') {
    GWT.loadNow = function (name) {
      if (loaded[name]) return;
      global.importScripts(bundleUrl(name));
      loaded[name] = true;
    };
  }
"""


def render_data(payload: dict) -> str:
    """gwt-data.js: the tables, the sample index and the bundle loader."""
    return (
        _header("gwt-data.js", "reference tables and sample index for the "
                "Groundwater Toolkit web app.")
        + "(function (global) {\n"
        "  'use strict';\n"
        "  /** @type {GWTNamespace} */\n"
        "  var GWT = global.GWT || (global.GWT = {});\n"
        "  GWT.data = " + _dumps(payload) + ";\n"
        + LOADER.replace("__BUNDLES__", json.dumps(BUNDLES))
        + "}(typeof window !== 'undefined' ? window : globalThis));\n"
    )


def render_geo(geo: dict) -> str:
    """gwt-geo.js: the geology, the boundaries, the basemap and the relief."""
    return (
        _header("gwt-geo.js", "the map layers of the Groundwater Toolkit web "
                "app,\n * loaded the first time a map is drawn.")
        + "(function (global) {\n"
        "  'use strict';\n"
        "  /** @type {GWTNamespace} */\n"
        "  var GWT = global.GWT || (global.GWT = {});\n"
        "  GWT.data.geo = " + _dumps(geo) + ";\n"
        "  (GWT.loadedBundles || (GWT.loadedBundles = {})).geo = true;\n"
        "}(typeof window !== 'undefined' ? window : globalThis));\n"
    )


def render_samples(sample_bytes: dict) -> str:
    """gwt-samples.js: each sample workbook's bytes, set beside its name in
    GWT.data.samples, which gwt-data.js carries."""
    return (
        _header("gwt-samples.js", "the sample workbooks of the Groundwater "
                "Toolkit web app,\n * loaded the first time a sample is opened.")
        + "(function (global) {\n"
        "  'use strict';\n"
        "  /** @type {GWTNamespace} */\n"
        "  var GWT = global.GWT || (global.GWT = {});\n"
        "  var bytes = " + _dumps(sample_bytes) + ";\n"
        "  Object.keys(bytes).forEach(function (key) {\n"
        "    Object.keys(bytes[key]).forEach(function (role) {\n"
        "      GWT.data.samples[key].files[role].b64 = bytes[key][role];\n"
        "    });\n"
        "  });\n"
        "  (GWT.loadedBundles || (GWT.loadedBundles = {})).samples = true;\n"
        "}(typeof window !== 'undefined' ? window : globalThis));\n"
    )


if __name__ == "__main__":
    build()
