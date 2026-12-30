# Third-party notices

The toolkit's own source code is MIT licensed (see `LICENSE`). The datasets
and documents distributed with it are not: they keep their own terms, and two
of them are copyleft. This file lists each one, what it is used for, and what
its licence requires.

Where a licence could not be evidenced from the material in this repository,
the entry says **unverified — needs confirmation** rather than assuming a
permissive one. Those entries are work to do, not statements of fact.

The machine-readable version of this table is
[`data_provenance.yaml`](data_provenance.yaml); it carries a SHA-256 for each
committed file so a silent substitution is detectable.

## Bundled data

### BGS Africa Groundwater Atlas — Sierra Leone hydrogeology · **CC BY-SA 4.0**

| | |
|---|---|
| **Files** | `WaterProjectFiles/SierraLeone_BGS_Hydrogeology/SierraLeone_HG.{shp,shx,dbf,prj,cpg}`; derived: `src/groundwater/data/sl_hydrogeology_bgs.geojson`; embedded in `docs/js/gwt-geo.js` and `docs/wasm/index.html` |
| **Source** | Africa Groundwater Atlas country hydrogeology maps, v1.2 user guide; Ó Dochartaigh, B. 2021, BGS Open Report OR/21/063 |
| **Licence** | CC BY-SA 4.0 — evidenced by the licence text committed at `WaterProjectFiles/SierraLeone_BGS_Hydrogeology/AfricaGroundwaterAtlasCountryMap-LicenceInformation_V1.2.txt` |
| **Required attribution** | "British Geological Survey. 2019/2021. Africa Groundwater Atlas Country Hydrogeology Maps. Africa Groundwater Atlas (https://www2.bgs.ac.uk/africagroundwateratlas/index.cfm)" — the wording the licence prescribes |
| **Changes made** | Reprojected and converted to GeoJSON, clipped to the Sierra Leone window, line-simplified and reclassified by `web/build_geodata.py`. The licence requires changes to be indicated; they are, here and in the file's own `description` field. |

> **ShareAlike propagates.** The derived GeoJSON declares itself CC BY-SA 4.0
> in its own `description` field, and anything built from it inherits that.
> That includes the two published web bundles, which embed it verbatim. Do not
> relicense them, and do not add terms that restrict what CC BY-SA 4.0 permits.

### OpenStreetMap — shore, water, rivers, roads and places · **ODbL 1.0**

| | |
|---|---|
| **Files** | `src/groundwater/data/sl_basemap_osm.json`; embedded in `docs/js/gwt-geo.js` and `docs/wasm/index.html` |
| **Source** | OpenStreetMap, read from the Protomaps daily build of 22 December 2026 (https://build.protomaps.com/20261222.pmtiles) |
| **Licence** | Open Database License 1.0, https://www.openstreetmap.org/copyright |
| **Required attribution** | "© OpenStreetMap contributors", with the licence named. Every map drawn from it carries the line. |
| **Changes made** | Land, inland water, rivers, roads, towns, protected areas and peaks cut to Sierra Leone and its surroundings, joined across tiles, simplified to about 30 m and river names spelt one way, by `web/build_basemap.py`. |

> **The ODbL is share-alike for the data.** This extract is a derived
> database, so it stays under the ODbL: whoever changes the file and gives it
> to others offers the changed file under the same licence. A map or a report
> made with it is not a database; it owes the attribution and nothing more.

### OCHA COD-AB — Sierra Leone administrative boundaries · **CC BY 3.0 IGO**

| | |
|---|---|
| **Files** | `src/groundwater/data/sl_boundaries_cod_ab.topojson`, `src/groundwater/data/sl_chiefdom_district.csv`; embedded in `docs/js/gwt-geo.js` and `docs/wasm/index.html` |
| **Source** | Sierra Leone - Subnational Administrative Boundaries, Common Operational Dataset v01, https://data.humdata.org/dataset/cod-ab-sle, dataset date 17 January 2023, file updated 18 December 2026 |
| **Licence** | CC BY 3.0 IGO, from the dataset's own page |
| **Required attribution** | "Administrative boundaries: OCHA COD-AB (Statistics Sierra Leone, revised by the World Food Programme), CC BY 3.0 IGO" |
| **Changes made** | Simplified so that neighbours still share their borders and stored with each border once. 99.98% of the length of the borders is within 50 m of the release, and the worst place, on the shore of Sittia in Bonthe, is 128 m off. The smallest islets, none over 5 hectares, and the narrowest creeks and spits left out. Sixteen chiefdoms respelt, the two districts of the Western Area written in full, and the two pairs of chiefdoms that share a name told apart by their district. Mara and Wollay Barawa are placed in Bombali and Falaba, where the 2015 census counts them, instead of Tonkolili and Koinadugu. |

### AWS Terrain Tiles — the shaded relief pictures · **public domain sources**

| | |
|---|---|
| **Files** | `src/groundwater/data/sl_relief_shade.jpg`, `src/groundwater/data/sl_relief_tint.jpg`; embedded in `docs/js/gwt-geo.js` and `docs/wasm/index.html` |
| **Source** | Terrain Tiles on the Registry of Open Data on AWS, https://registry.opendata.aws/terrain-tiles/: SRTM on land, ETOPO1 at sea |
| **Licence** | Public domain (NASA and USGS; NOAA), from the attribution page of Joerd, which makes the tiles |
| **Credit used** | "Relief: SRTM (NASA/USGS)" |
| **Changes made** | Shaded and tinted into two pictures by `web/build_basemap.py`, the tint on cells of about 1 km. They are not an elevation model: a rough height can be worked back out of the tint, but nothing in the toolkit is calculated from either, and they are too coarse to site a borehole by. |

### USGS Geologic Map of Africa · **US Government work, public domain**

| | |
|---|---|
| **Files** | `src/groundwater/data/sl_geology_usgs.geojson` |
| **Source** | `geo2_7g`, USGS Open-File Report 97-470A, 1:5,000,000, obtained via the github.com/Heed725/Africa_Geology_Data_Shapefile mirror |
| **Licence** | Public domain as a work of the US Government — asserted at `web/build_geodata.py`. **The mirror's own terms are unverified;** prefer re-retrieval from pubs.usgs.gov to remove the dependency on a third party. |
| **Required attribution** | "United States Geological Survey (1997). Geologic Map of Africa, Open-File Report 97-470A." |
| **Changes made** | Clipped to the Sierra Leone window and line-simplified. |

### Statistics Sierra Leone — 2015 Population and Housing Census · **unverified — needs confirmation**

| | |
|---|---|
| **Files** | `src/groundwater/data/sl_population_district.csv`, `sl_population_chiefdom.csv`, and the derived `sl_census_crosswalk.csv` |
| **Source** | 2015 PHC, "Distribution of Total Population by Regions, Districts and Chiefdoms"; the chiefdom table via the github.com/timothy-horton/SL_Map mirror |
| **Licence** | **Unverified.** Official government statistics; no licence statement was found in this repository or asserted upstream. Confirm with Statistics Sierra Leone before redistributing. |
| **Required attribution** | "Statistics Sierra Leone (2015). Population and Housing Census." |
| **Notes** | District totals sum to the official 7,092,113, which the build asserts. The intermediary mirror's terms are separately unverified. |

### WHO Guidelines for Drinking-water Quality · **values only, see notes**

| | |
|---|---|
| **Files** | `src/groundwater/data/who_guidelines.csv` |
| **Source** | WHO Guidelines for Drinking-water Quality, 4th edition incorporating the 1st and 2nd addenda |
| **Licence** | The table holds guideline *values*, transcribed as short factual figures, not WHO text. The publication itself is CC BY-NC-SA 3.0 IGO. **Confirm before redistributing any WHO prose.** |
| **Required attribution** | "World Health Organization. Guidelines for Drinking-water Quality, 4th edition." |
| **Notes** | The `sl_standard` column is marked `provisional` wherever it is a WHO figure carried across rather than a confirmed Sierra Leone Standards Bureau value; see `QUESTIONS.md`. |

### WHO sanitary inspection form - tubewell with handpump · **unverified — needs confirmation**

| | |
|---|---|
| **Files** | `src/groundwater/data/sanitary_inspection.csv`, `src/groundwater/data/sanitary_risk.yaml` |
| **Source** | WHO Guidelines for Drinking-water Quality, 2nd edition, Volume 3: Surveillance and Control of Community Supplies (1997) |
| **Licence** | Unverified. No copy of the volume is committed here. The ten questions were written from the form as field manuals commonly reproduce it, not checked against the volume, and the bands and grades are short factual figures. Confirm the wording and the terms before the form is printed under WHO's name. |
| **Required attribution** | "After World Health Organization, Guidelines for Drinking-water Quality, 2nd edition, Volume 3 (1997)." |
| **Notes** | The cells of the risk-to-health matrix in `sanitary_risk.yaml` are this toolkit's choice (the worse of the two sides' own WHO risk words), not a copy of WHO's figure. `QUESTIONS.md` item 12 asks for the checks. |

### Water Point Data Exchange (WPdx+) · **CC BY 4.0 (nothing committed)**

| | |
|---|---|
| **Files** | none — fetched at runtime from `data.waterpointdata.org`, or supplied by the user as CSV |
| **Licence** | CC BY 4.0, as asserted at `src/groundwater/waterpoints.py`. **Not independently verified against wpdx.org's terms.** |
| **Required attribution** | "Water Point Data Exchange (WPdx+), CC BY 4.0, https://www.waterpointdata.org" |
| **Notes** | Nothing is redistributed, so there is no obligation on this repository; the notice is for downstream users of exported data. |

### Copernicus DEM – GLO-30 Public · **Copernicus WorldDEM-30 licence (operator supplied, nothing committed)**

| | |
|---|---|
| **Files** | none — the operator supplies the tiles; no elevation model is bundled or downloaded (the bundled relief is a picture, see AWS Terrain Tiles above) |
| **Licence** | The licence each GLO-30 tile folder carries as `INFO/eula_F.pdf` ("Licence for the use of the Copernicus WorldDEM-30", 117,522 bytes, MD5 `cbe4c15f0b316b4ba78addc2eee88022`), read for PLAN.md step 4.1. |
| **Notice for the data shown unchanged** (Art. 6(a)) | "© DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved." |
| **Notice for data adapted or modified** (Art. 6(b)) | "produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved" |
| **Liability notice** (Art. 6(c)) | "The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30" |
| **Notes** | Every figure the toolkit draws from an elevation model is a modified product (cropped, shaded, contoured, filled), so the figures carry the 6(b) notice, and the 6(c) sentence goes wherever a set holding a Copernicus tile is shown or downloaded. Art. 6(d) forbids implying endorsement: the toolkit uses the wording only, never a logo. Art. 6(e) passes these obligations on to anyone the outputs are given to. A tile is recognised by its published file name together with its georeferencing; a renamed tile is credited only when the operator says what it is. GLO-90 and FABDEM carry other licences and are not recognised. |

### SRTM elevation tiles · **public domain, unverified (operator supplied, nothing committed)**

| | |
|---|---|
| **Files** | none — the operator supplies the tiles |
| **Licence** | **Unverified.** USGS states that SRTM products are in the public domain; the terms of any particular distribution have not been checked. |
| **Credit used** | "NASA/USGS, public domain", only when an EarthExplorer SRTM file name is recognised or the operator states the source. A `.hgt` tile is otherwise credited as an SRTM-format tile of unstated source, because NASADEM and void-filled compilations use the same format. |

### Geology of Sierra Leone lithology crosswalk

`src/groundwater/data/sl_lithology_usgs_crosswalk.csv` carries the formation
names and lithologies from the *Geology of Sierra Leone* map (Fileccia, A.,
Teatini, P., Walther, C. and Mastrocola, P., 2017; Hydro Nova, New Braunfels,
Texas, for the Sierra Leone Water Company on behalf of the Ministry of Water
Resources; 1:600,000; base after Keyser and Mansaray 2004 at 1:250,000). The
sheet is committed at
`WaterProjectFiles/Geology of Sierra Leone (MoWR-SALWACO 2017).pdf`.

The sheet states that its material "is provided under license by the Ministry
of Water Resources" without naming the licence, so the licence here is
recorded as **unverified**: nobody has checked what it permits, and that must
not be read as permission. What the toolkit bundles is a transcription of the
sheet's own legend - formation codes, names and lithologies - keyed to the
coarse USGS classes the maps are actually drawn from. No geometry is taken
from the sheet. The polygons on every map remain the USGS Geologic Map of
Africa ones at 1:5,000,000, and the figures say so.


### RWSN water well drilling practice guides - costing and supervision tables · **unverified — needs confirmation**

`src/groundwater/data/borehole_cost_items.csv` and
`src/groundwater/data/supervision_checklists.csv` were built from the Rural
Water Supply Network guides committed under `WaterProjectFiles/`: the costing
and pricing guide's worked example became a unit-rate table with a quantity
basis the toolkit can compute against, and the supervision and procurement
guides became one checklist row per check.

No redistribution grant has been established for those guides, and none is
claimed for these tables; the licence is recorded as **unverified**. The unit
costs are the guides' example figures, not a market survey of Sierra Leone. A
project should replace them with quoted rates before they reach a tender.

### Sphere Handbook - water supply service levels · **unverified — needs confirmation**

`src/groundwater/data/coverage_service_classes.csv` holds the people-per-point
class boundaries the coverage map is coloured by, attributed to the Sphere
Handbook. The handbook is not bundled here and the figures have not been
checked against it in this repository; the table's own basis column says so.
Treat the boundaries as indicative until somebody confirms them.

### Project Wycheproof - ECDSA P-256 signature test vectors · **Apache-2.0**

`tests/webapp/fixtures/wycheproof/ecdsa_secp256r1_sha256_p1363_test.json` is
Project Wycheproof's set of 262 signatures a P-256 check must take or refuse
(https://github.com/C2SP/wycheproof, `testvectors_v1/`, retrieved 30 December
2026 at commit `cb2308f`). It is committed as retrieved, with the
repository's `LICENSE` beside it, and both engines' signature checks are put
to every one of them (PLAN.md step 8.2).

- **Test-only.** Nothing the toolkit ships reads it: it is in neither the
  wheel nor the browser app.
- **Attribution.** Test vectors from Project Wycheproof, licensed under the
  Apache License, Version 2.0.

### Toolkit-authored reference tables · **this repository's own licence**

`sample_provenance.csv`, `sl_districts.csv` and
`site_separation_distances.csv` in `src/groundwater/data/` were written here.
No external dataset stands behind them, and they are listed so that a reader
can tell which bundled numbers are somebody's published dataset and which are
the toolkit's own working assumptions.

One of them carries a warning. The separation distances have **no recorded
source at all** - they are common field practice as written down here, not a
cited standard - so a project should replace them with its regulator's
figures. The district file is now just the sixteen districts and their
provinces; it used to carry hand-drawn longitude and latitude boxes that the
district consistency check was judged against, and that check reads the
boundary polygons now.

### Chiefdom name crosswalk - other spellings and former names · **this repository's own licence**

`src/groundwater/data/sl_chiefdom_names.csv` lists the other ways a chiefdom is
written: as the OCHA boundary file spells it, as the 2015 census tables spell
it, and under the name it had before the chiefdoms were divided in 2017, so a
field sheet that says "Makari Gbanti" is still understood. The table is written
here. The ground of the former chiefdoms was read once from geoBoundaries
(gbOpen SLE ADM3, CC BY 4.0; Runfola, D. et al. (2020). PLoS ONE 15(4):
e0231866), none of which is bundled any more.


## Reference documents

`WaterProjectFiles/` holds nine third-party publications (about 23 MB) that
the toolkit's methods are grounded in — RWSN/Skat drilling and supervision
guides, a UNICEF procurement toolkit, and the MoWR-SALWACO geology map.

**No redistribution grant for any of them has been established.** Unlike the
BGS folder, none carries a licence file, and nothing in this repository states
a right to republish them. Being the source of a method is provenance, not
permission.

Until each one is checked against its publisher's terms, treat this directory
as unverified for redistribution. The options, in rough order of preference:

1. Replace each PDF with a citation and a link, keeping the bibliography in
   `src/groundwater/reporting/citations.py` (which already carries most of
   them) and dropping the binaries. This also removes 23 MB from every clone.
2. Obtain and commit written permission or the applicable licence per document.
3. Keep them in a private working repository rather than a published one.

| Document | Apparent publisher | Redistribution right |
|---|---|---|
| Borehole Drilling – Planning, Contracting & Management: Introduction | RWSN / Skat | unverified |
| Professional Water Well Drilling | RWSN / Skat | unverified |
| Supervising Water Well Drilling: A guide for supervisors | RWSN / Skat | unverified |
| Procurement and Contract Management of Drilled Well Construction | UNICEF / RWSN | unverified |
| Costing and Pricing: A Guide for Water Well Drilling Enterprises | RWSN / Skat | unverified |
| Borehole Costing Model V2.8 BETA & Quick Start Guide | RWSN / Skat | unverified |
| WASH Funders Infrastructure Checklists: Boreholes and Handpumps | unattributed in file | unverified |
| Geology of Sierra Leone (MoWR-SALWACO 2017) | Government of Sierra Leone | unverified |
| Africa Groundwater Atlas Country Maps User Guide (OR/21/063) | British Geological Survey | **CC BY-SA 4.0** — the one document whose licence is evidenced |

## Fonts

The browser app, the Streamlit app and the Depth Spine workspace set their
text in faces shipped with the repository as Latin subsets
(`src/groundwater/data/brand/fonts/`, copied to `docs/fonts/` for the browser
app, inlined into the Streamlit stylesheet, and built into the Depth Spine's
component and single-file pages), so no page needs a request to a third party:

- **Space Grotesk** (Florian Karsten) · SIL Open Font License 1.1
- **Inter** (Rasmus Andersson) · SIL Open Font License 1.1
- **IBM Plex Mono** (IBM) · SIL Open Font License 1.1
- **IBM Plex Sans** (IBM) · SIL Open Font License 1.1 · Depth Spine only

The licence text is at `src/groundwater/data/brand/fonts/LICENSE-OFL.txt`
(and `docs/fonts/LICENSE-OFL.txt` for the three the browser app carries).
Space Grotesk, Inter and IBM Plex Mono 400 and 500 are the subsets built for
`moseskolleh/sustaintheworld`, whose design language this project's
interfaces follow. IBM Plex Sans 400, 500, 600 and 700 and IBM Plex Mono 600
are the Latin files of `@fontsource/ibm-plex-sans` and
`@fontsource/ibm-plex-mono` 5.3.0 from the npm registry (OFL-1.1), copied
unmodified. `manifest.json` in the fonts folder records the source and
SHA-256 of every file, and the test suite compares them.

## Software dependencies

Runtime dependencies are declared in `pyproject.toml` and installed from PyPI;
they are not vendored here and keep their own licences (numpy, scipy,
matplotlib, openpyxl, python-docx, PyYAML: BSD or MIT; streamlit: Apache-2.0).
The browser app vendors no third-party JavaScript: `docs/js/*.js` is written
for this project, and the Depth Spine workspace bundles React (MIT) into
`src/groundwater/depth_spine/frontend/` and `static/workspace.html` at build
time.

### Test-only tools

Two npm packages run the browser checks and nothing else. Neither is
committed, vendored, bundled into a page or shipped in a release: they are
installed into `node_modules/` beside the checkout with
`npm install --no-save`, at the versions `.github/workflows/ci.yml` pins, and
`node_modules/` is ignored by git.

- **Playwright** 1.56.1 (Microsoft) · Apache-2.0 · drives headless Chromium
  for `tests/webapp/*.mjs`.
- **axe-core** 4.10.3 (Deque Systems) · MPL-2.0 · the accessibility checker
  `tests/webapp/a11y.mjs` reads from `node_modules/axe-core/axe.min.js` and
  injects, unmodified, into each page under test (PLAN.md step 9.4).
