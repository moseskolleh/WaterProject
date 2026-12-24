# Contributing

Use a branch and a pull request. Keep raw observations, computed results,
assumptions and approval records distinct. Never add illustrative coordinates to
make an example pass a readiness gate: the report that comes out says nothing
about where the number came from, and a stamped cover is the honest result.

## Development and checks

`noxfile.py` holds the whole sequence below as sessions, and CI calls the
same sessions step by step, so `nox -s check` passing here means CI passes:

```bash
python -m pip install -e '.[dev,app,extract]'
npm install --no-save playwright@1.56.1 axe-core@4.10.3
npx playwright install chromium
nox -s check      # lint, types, tests, bundles, parity, fuzz, browser, depth_spine, js
nox -s build      # regenerate every generated file, in order
nox -s examples   # rerun the worked examples and rewrite their index
nox -s release    # wheel, sdist and example packs in dist/
```

The sessions run in the current environment rather than in virtualenvs of
their own: the install above is what they test, the matrix in CI installs
the same way on each Python version, and the browser suites need
Playwright from `node_modules` beside the checkout. axe-core, the
accessibility checker `tests/webapp/a11y.mjs` puts into every page, is
installed beside it, in the same command: a second `npm install --no-save`
removes what the first put there. Both are test tools, never shipped; the
browser session refuses any axe-core but the version CI pins
(`AXE_CORE_VERSION` in `.github/workflows/ci.yml`), since a newer one knows
more rules. `check` also needs npm,
for the Depth Spine: it runs `npm ci`, the TypeScript check, `oxlint` and
both Vite builds in `ui/depth-spine`, then fails if the result differs
from what is committed under `src/groundwater/depth_spine/`. Those
comparisons, like CI's, are against the git index, so stage a file you
regenerated before checking it. The same install serves `js`, which
type-checks and lints the browser app in `docs/js` with the TypeScript and
`oxlint` the Depth Spine pins; the app is served as it is written, with
nothing compiled, minified or rewritten (its three largest scripts are joined
from parts, as below, and that is all), and its types
are JSDoc comments it ignores. `gwt-core.js` is held to TypeScript's strict
mode and every function on `GWT.core` carries a type for each parameter;
the other scripts are checked loosely (`web/jscheck/` says what each level
means). The test run reports line coverage, with no threshold.

The tests that take ten seconds or more - the Streamlit AppTests, the
example regeneration and a few report builds - are marked `slow`, and a
new test as slow as that should be marked too. Pull request CI runs them
on Python 3.12 only; `nox -s tests -- -m "not slow"` is the quick loop
while working.

What the sessions run, in order:

```bash
# check: lint, types, tests
python -m ruff check .    # the ruff pinned in the dev extra
python -m pyright         # likewise pinned; basic mode, see pyproject.toml
# then the modules on its exclude list, on their own: each must still fail
python -m pytest -q --cov=groundwater --cov-report=term
# check: bundles - the bundled data must match the source tables
python web/build_js.py --check    # the three large scripts are the join of their parts
python web/build_webapp_data.py
python web/build_offline.py
git diff --exit-code -- docs/js/gwt-core.js docs/js/gwt-app.js \
    docs/js/gwt-charts.js docs/js/gwt-data.js docs/js/gwt-geo.js \
    docs/js/gwt-samples.js docs/sw.js
# check: parity, browser
python tests/webapp/make_reference.py --check
node tests/webapp/parity.mjs
node tests/webapp/offline.mjs
node tests/webapp/review.mjs
node tests/webapp/smoke.mjs
node tests/webapp/section.mjs    # a screen moved by finger, mouse and key, in both apps
node tests/webapp/copilot.mjs
node tests/webapp/fieldkit.mjs
node tests/webapp/a11y.mjs    # axe-core on every page; fails on serious or critical
node tests/webapp/figures.mjs    # no key, line or label over another on any chart
node tests/webapp/maps.mjs    # every map on real ground, its names and key in their place
# check: depth_spine
(cd ui/depth-spine && npm ci && npx tsc -b && npm run lint && npm run build:all)
git diff --exit-code -- src/groundwater/depth_spine/frontend \
    src/groundwater/depth_spine/static/workspace.html
git ls-files --others --exclude-standard \
    -- src/groundwater/depth_spine/frontend    # must print nothing
# check: js - the browser app's types and lint, with ui/depth-spine's tools
npm --prefix ui/depth-spine exec -- tsc -p web/jscheck/tsconfig.core.json
npm --prefix ui/depth-spine exec -- tsc -p web/jscheck/tsconfig.json
node web/jscheck/public-api.mjs
npm --prefix ui/depth-spine exec -- oxlint -c web/jscheck/oxlintrc.json \
    --deny-warnings docs/js

# build: every generated file, in dependency order
(cd ui/depth-spine && npm ci && npm run build:all)
python web/build_js.py
python web/build_webapp_data.py
python web/build_demo.py
python web/build_offline.py
```

Regenerate the browser bundles in that order after Python or data changes.
The Depth Spine goes first because `build_demo.py` inlines the Python
package, and the package carries the Depth Spine build; any change under
`src/` or `app/` changes `docs/wasm/index.html`, which the test suite holds
to a fresh build. `build_js.py` goes before `build_webapp_data.py`, which
hashes `gwt-core.js` into `gwt-data.js` as the engine's digest.
`build_offline.py` goes last: it hashes the whole app
shell, `gwt-data.js` and its bundles included, so running it before the bundle it is meant
to describe produces a release identifier for a shell that no longer
exists. `build_js.py` and `build_offline.py` take `--check`. `tests/webapp/reference.json` is not in `build`: it moves only
when numbers are meant to, so run `python tests/webapp/make_reference.py`
by hand when they are.

Three scripts of the browser app are too long to read, or to review a change
in, as one file each: `gwt-core.js` is forty thousand lines, `gwt-app.js` ten
thousand and `gwt-charts.js` seven thousand. Each is one closure whose
sections call each other by bare name, so it cannot become several scripts,
but it can be written as several files. Its parts are in `web/src/<name>/`,
one for each banner section - a Python module's port in the engine, a page in
the app, a family of figures in the charts - named `NNN-name.js`, and
`python web/build_js.py` joins them in the order of their numbers into
`docs/js/<name>.js`. Edit the part, run it, and commit the part and the joined
file together. `docs/js` is still what Pages serves and what every test, `tsc`
and `oxlint` read, so they report lines of the joined file;
`python web/build_js.py --where docs/js/gwt-core.js:12345` gives the part and
the line in it. An edit made to one of the three in `docs/js` is overwritten
by the next join, and before that `nox -s bundles` and
`tests/test_web_build.py` fail on it, naming the line and the part it belongs
in. The join is a concatenation: nothing is added between two parts and
nothing is transformed or minified, so the browser still runs exactly
the text a person wrote. Every other script in `docs/js` is edited where it
is. The numbers go up in tens so that a new part can take one between its
neighbours'; nothing else may sit in a parts folder.

A release is all of its files or none of them. A precache that cannot complete
fails the install and leaves the device on the release it already had; an open
tab finishes on the release it started with, so close every app tab and reopen
to pick up a waiting update.

Nothing but `install` may write to the versioned cache. Serving a precached
file and quietly revalidating it back into that cache is what makes a
half-uploaded deploy become the app a file at a time, under the old release's
identifier, with no install having succeeded - which is the exact failure the
`addAll` is there to refuse. Anything in scope the release does not carry goes
in the separate runtime cache instead.

### The user guide and its pictures

`docs/user_guide.md` is the field team's guide, and `web/build_guide.py`
builds the page that is published, `docs/user_guide.html`, from it. Edit
the Markdown, run `python web/build_guide.py` and then
`python web/build_offline.py` (`nox -s build` runs both), and commit the
guide, the page and `docs/sw.js`: the service worker's release is a hash of
the files it carries, and the page is one of them. `nox -s bundles` fails
on a page that is not what the guide builds to, and on a worker that is not
current.

A picture in the guide is a line in `SHOTS` in `web/guide_shots.mjs`: a
page of the browser app, a worked example to load, a laptop or a phone.
To add one, add the line, show it in the guide as
`![what is on the page, for a reader who cannot see it](guide/<name>.png "the caption")`
in a paragraph of its own, and run `nox -s guide`. Nobody takes a
screenshot by hand, and nobody has to remember to retake one: `nox -s
browser` opens each page a picture shows and compares its words with the
words the picture was taken of (`web/guide/<name>.txt`), so a change that
rewords a page fails until `nox -s guide` has been run, and the diff of
that `.txt` file is what the page now says differently. Numbers are not
compared, only that there is one: an inversion's count of iterations and
the last digit of a fitted value differ from one browser version to the
next. The release workflow covers those, by asking that every picture
was retaken since the app, its fonts or the script last changed. That
check runs at a tag, and the site is published from `main`, so between
releases a picture can show a number or a look that has since moved,
though never a word; run `nox -s guide -- --all` in a change where that
matters. Commit
`docs/guide`, `web/guide`, the page and `docs/sw.js` together.

## Two engines, one answer

`src/groundwater/` and `docs/js/gwt-core.js` compute the same results, and
`tests/webapp/parity.mjs` holds them to each other against
`tests/webapp/reference.json`. It covers prose the two engines both write, not
only numbers: the handover works list is compared bullet for bullet, because
that list is what an interim payment is argued from and four of its seven
bullets once differed - a quantity surveyor reading one document got the screen
run, one reading the other got the casing size, and neither got the seal.

So a sentence both engines write is not worded twice: it is kept once, in
`src/groundwater/data/text/*.yaml`, and both engines read it. The water
quality recommendations are in `quality.yaml`, the handover works list in
`handover.yaml` and the works the reports cite in `references.yaml` (where
an id ending in `_web` is the browser's wording of a work the Python reports
cite in other words: settling each pair changes one app's reports, so it is
a change of its own). The package reads an entry
with `groundwater.text.phrase("quality.treat_health", parameters=...)`; the
browser reads the same files, which `web/build_webapp_data.py` emits into
`gwt-data.js`, with `C.phrase('quality.treat_health', {parameters: ...})`.
The two renderers are one grammar, written out in `groundwater/text.py`:
`{name}` takes a string, a number always names its format (`{depth:num}` as
`fmt_num` writes it, `{d:g}`, `{mm:.0f}`), `{n:plural:limit|limits}` agrees
with a count, and anything else - a missing value, a spare one, a bare
number, a lone brace - is an error rather than a sentence with a hole in it.
An entry that is a mapping rather than a string is a table, looked up by a
value from the data (`phrase_table` / `C.phraseTable`).

To add a sentence: put it in the file for its report under a lower-case key,
call it from both engines by its quoted id, run
`python web/build_webapp_data.py`, then `python tests/webapp/make_reference.py`
and the parity suite. `tests/test_text.py` fails if an entry is read by only
one engine, if the bundle carries another catalogue, or if either engine
still spells out a catalogued sentence for itself. A sentence not yet in the
catalogue is still worded once in each engine, and the same in both.

### Adding a language

English is the working language, and the files above are the English. What a
community reads can be said in another language (PLAN.md step 9.2). Today
that is the community handover sheet; the reports, and every note to whoever
builds a document, stay in English. PLAN.md asks that such text be translated
and checked by native speakers and forbids a machine translation, so **no
translation is bundled, and one written by a machine, this toolkit's own
assistants included, must not be added.**

A translation is a folder beside the English files, named for the language
with two to eight small letters (`src/groundwater/data/text/kri` for Krio):

- `language.yaml` says what it is and whose it is:

  ```yaml
  name: Krio
  translated_by: the person or body who translated it
  checked_by: the native speaker or body who checked it
  ```

  A folder that does not give all three is not offered by either app,
  whatever else it holds.
- `community_sheet.yaml` holds the sentences, under the same keys as the
  English file. A translation can go in a part at a time: an entry that is
  not in the file is printed in English, and whoever builds a sheet is told
  how many parts were. The entries that are said to the builder and never
  printed (`about`, `too_many_contacts`, `in_language`, `not_translated`,
  `translation_refused`, `builder_notes`) need no translation.

The English file is the place to start from, with three things to know.

- **Take out what is not translated yet.** A sentence left as the English
  has it reads, to both apps, as a translation that happens to say the same,
  and is not counted as English. Delete the entry, or leave its key with
  nothing after the colon (`water_heading:`). A key left with `>-` and no
  words under it, or with `''`, is a blank sentence, and a translation with
  a blank sentence is refused.
- **Keep the quotes.** A sentence that begins with `{`, or has `: ` or ` #`
  in it, has to be in quotes, as `quality_found` and `keep_metres` are in
  the English file. Without them YAML reads something else: a sentence cut
  off at ` #`, or a file that cannot be read at all, which refuses the
  language with the line and column of the slip.
- **Keep every number.** A sentence keeps every `{value}` its English has,
  written the same way: `{cans:num}` stays `{cans:num}`, wherever in the
  sentence it now falls. The two words of a plural are the translation's own
  (`{cans:plural:glorp|glorps}`, with the language's own two words), and a
  language with no use for them may leave the plural out; the number itself
  may not be left out, added to, or written another way. A row of a table
  (`quality`, `hour_words`, `keep_structures` and the like) is plain text
  with no braces.

A long dash, a short dash and doubled spaces in a translation are written as
they are for typed text (a hyphen, one space), and a no-break space is
printed as a space, so that the two apps print the same words.

Check it before it goes in, from a checkout or an installed package:

```
groundwater translation kri --folder src/groundwater/data/text
```

says either every reason it cannot be offered (a file that cannot be read, a
number dropped or reformatted, an entry or a row English does not have, a
blank sentence, a missing `checked_by`), or which parts of the sheet it has
no words for yet and which it words exactly as the English does. The last
list is for a person to judge: a unit or a name may rightly be the same, and
a sentence that was copied and not yet translated should be taken out.
`groundwater translation` with no code checks every translation the package
holds. A fault in one translation refuses that one alone: the others, and
the English sheet, are untouched, and both Handover pages say that a
translation is installed and not offered.

Then, for a translation that is going into the package:

1. `python web/build_webapp_data.py`, so that the browser app carries it (as
   `GWT.data.translations`); `python tests/webapp/make_reference.py`, since
   the English sheet no longer tells its builder that no translation exists;
   and the parity suite. Both engines read the same folders by the same
   rules (`groundwater/text.py`; `translationProblems` and `speaker` in
   `web/src/gwt-core/185-text-languages.js`).
2. `nox -s guide`: the Handover page now shows a choice of language, so the
   guide's pictures of it are retaken. Then `python web/build_demo.py` and
   `python web/build_offline.py`.
3. The words that say there is no translation: the last paragraph of section
   9g of `docs/user_guide.md`, the `english_only` note and the header of
   `community_sheet.yaml`, and QUESTIONS.md item 31(d).
4. The whole suite. `tests/test_text_languages.py` fails on a bundled
   translation that cannot be offered; no other test depends on what is
   bundled.
5. Build the sheet in the language, with the longest committee and a report
   address, and print it. Every word in the picture is measured before it is
   drawn (the key's rows, the distances, the name at the centre, the label
   under the square), and one too long for its place is broken or set
   smaller rather than left to run into the square or off the edge. Whether
   the page still reads well at that size, and still fits one page in Word,
   is for a person to see.

Once a translation is offered, both Handover pages show a "Language of the
sheet" choice on the community sheet's card. With none, they show no choice
and the sheet is English.

What stays English on a translated sheet, and is not in the catalogue: a
committee member's role as it was typed, the names of what a water test
found (they are the standards table's), the word "Figure" before the
picture's caption and the line at the foot that carries the document's code.

To have other community-facing text translated, say it through a speaker
(`Speaker(language)` in Python, `C.speaker(language)` in the browser) where
it now uses `phrase`, and list in the module, as `community_sheet.py` does
with `BUILDER_ENTRIES`, which entries are the builder's. A table one row of
which is printed is asked for with `row`, so that only what is printed is
counted as English. A table spoken through a speaker should not be keyed by
whole numbers: the browser hands such rows back in number order.

The configuration defaults are kept the same way, in
`src/groundwater/data/defaults.json`: `config.py` builds every field's
default from it and keeps the reason for each value beside the field, and the
browser's `C.defaultConfig()` is a copy of the same file out of `gwt-data.js`.
Change a default there, regenerate the bundle, and both apps move together. A
new setting is a field in `config.py` and a key in the file;
`tests/test_text.py` holds the two to the same names and types. Neither the
defaults nor the sentences are part of the engine digest in `gwt-data.js`:
the inversion cache key already carries the whole VES configuration, and a
reworded sentence is not a different inversion.

Document-level assertions - what reaches the `.docx` a user downloads - belong
in `tests/webapp/review.mjs`, not in parity.

## The changelog

`CHANGELOG.md` is an index and `changelog/` holds the text: one file per
version, and `changelog/unreleased.md` for what has not been released. Write
an entry at the top of `changelog/unreleased.md` under a `### ` heading, then
add that heading, character for character, as the first bullet under
"Unreleased" in `CHANGELOG.md`. The heading is the only summary the index
gives and the only line of the entry a release's notes carry, so make it a
sentence a reader can use without the text. Below it, say what changed and
why in plain declarative sentences, with the exact names and numbers.
`tests/test_changelog.py` fails if the bullets and the headings differ, in
wording or in order.

To cut a release, rename `changelog/unreleased.md` to
`changelog/<version>.md`, change its title and the sentence under it to name
the version, rename the "Unreleased" section and its link in `CHANGELOG.md`
to match, and start a new `changelog/unreleased.md` under a new "Unreleased"
section. Change the version in `pyproject.toml` first, run `nox -s build`,
and only then `nox -s guide -- --all`, and commit `docs/guide`, `web/guide`,
`docs/user_guide.html` and `docs/sw.js` before tagging: the version is
written into `docs/js/gwt-data.js`, one of the files the release workflow's
check of the guide's pictures hashes, so pictures retaken before the version
changed are refused at the tag. `node web/guide_shots.mjs --release` says
beforehand whether the tag will pass. The release workflow refuses a tag whose `changelog/<version>.md`
does not exist, or whose section does not begin with the link to that file.
The notes it publishes are the section's list of headings and a link to the
file at the tag, because GitHub refuses a release body over 125,000
characters and one version's text has run to 357,000.

## Data corrections

Give the source URL, release date, licence, affected identifiers and a small
reproduction. Record the new checksum in `data_provenance.yaml`; the test suite
compares it, so a dataset quietly replaced with a different vintage shows up as
a mismatch rather than as numbers that changed for no reason.

The coast, the borders, the rivers, the roads, the towns and the shaded relief
under every map are made by `web/build_basemap.py` from three published
sources: the OCHA COD-AB boundaries, one Protomaps build of OpenStreetMap, and
the AWS Terrain Tiles. The downloads (about 60 MB) are not committed. The
districts, the chiefdoms, the census crosswalk and the table of other
spellings are all written from the same boundary file, and the build refuses
one whose chiefdoms overlap, leave a gap, or do not add up to their district, or
whose borders are drawn too far from the release. `--check` measures the bundled
file and writes nothing; `data_provenance.yaml` quotes the figures it prints.
The relief is a coloured picture of about 1 km a cell and not an elevation
model. A rough height can be worked back out of its colours, and it is too coarse
to site a borehole by: do not calculate anything from it, so that the rule that no
elevation model is bundled still holds. How the maps look - the colours, the
widths, what is drawn at which scale - is one table,
`src/groundwater/data/map_style.json`, which both engines read.

Do not assign uncertain geometry by proximity alone. Two pieces of ground, in
Port Loko and in Bombali, are still filed under the chiefdom that was divided in
2017 (`NOT_DIVIDED` in `web/build_basemap.py`). A point there is placed in its
district and in no chiefdom of today. Saying which of today's chiefdoms each
belongs to is a data correction somebody with a source should make.

`coverage_service_classes.csv` is the fixed scale both engines colour the
coverage map by. It is a display convention, not a dataset: where the breaks
fall is a judgement whichever way it is made, so each row carries the basis it
rests on. The two lowest are the Sphere handbook's figures for a tapstand and a
handpump, and the table says in the file that no copy of that standard is
committed here - read them as a stated basis, not as a standard this project
holds. Change the breaks and both engines follow; regenerate the bundle
afterwards so the browser sees the same table.

`sample_provenance.csv` says what each bundled example file actually holds:
`transcribed` verbatim from a real document, `reconstructed` (real
measurements with a column the original left blank filled in illustratively),
or `synthetic` (the readings were invented). The certification gate reads it,
so adding a sample file means adding its row - an unlisted file is treated as
the analyst's own work and its reports come out unmarked. Be strict about
`synthetic`: it is the class that keeps a report from stating results for a
sample nobody took. Regenerate the bundle afterwards so the browser sees the
same table.

`sl_boundaries_cod_ab.topojson` stores each border once, as a line both
neighbours use, so the sixteen districts are exactly their chiefdoms and the
country is exactly its districts. Mara and Wollay Barawa are placed in the
districts the 2015 census counts them in, which are not the ones the boundary
release files them under; `QUESTIONS.md` item 7 says why.

## Examples and reports

```bash
python examples/run_rokel_geophysics.py
python examples/run_kuntolo_step_test.py
python examples/run_dr_timbo_completion.py
python examples/build_catalogue.py
python examples/build_catalogue.py --check
```

`nox -s examples` runs those five in that order.

`build_catalogue.py` writes `examples/CATALOGUE.md` from the files themselves -
counts out of the workbook readers, verdicts off each report's own cover - and
packs each case into `examples/packs/`. The packs are built rather than
committed; the index is committed and `--check` keeps it honest, so regenerate
it in the same change as any example output.

`--previews` also renders each report to PDF, which is the quickest way to
review page breaks, maps, captions and units. It needs LibreOffice
(`soffice`/`libreoffice`, or the path in `GWT_SOFFICE`) and is skipped with a
reason where there is none. Nothing depends on its output.

Commit an example's inputs and its regenerated outputs together. Report
contents are byte-reproducible, so a stale committed report shows up as a diff
rather than as a surprise later.
