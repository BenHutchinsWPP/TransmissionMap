# =============================================================================
# TransmissionMap — single entry point.
#
# Quick start (host with osmium + gdal + tippecanoe installed):
#   make install      # create venv, install Python deps
#   make pipeline     # OSM PBF → SHPs/CSVs in data/build/
#   make tiles        # data/build/* → data/{transmission,substations,...}/* PMTiles
#   make web          # serve the static site on http://localhost:8000
# =============================================================================

# Tweak by setting on the command line: `make pipeline PYTHON=python3.12`
PYTHON      ?= python3
VENV        ?= venv
# Windows venvs put the interpreter in Scripts/; Unix uses bin/.
# $(OS) is "Windows_NT" under Git Bash/cmd and empty on Linux/macOS/WSL.
ifeq ($(OS),Windows_NT)
  PY        := $(VENV)/Scripts/python.exe
else
  PY        := $(VENV)/bin/python
endif
SCRIPTS     := scripts
RAW_OSM     := data/raw/osm
BUILD       := data/build
PORT        ?= 8000

# Tile builds write tens of GB of temp files (Python tempfile, tippecanoe -t);
# keep them on the project disk rather than a small tmpfs /tmp.
BUILD_TMP   := $(CURDIR)/tmp/build-tmp
pipeline region-tags continental-osm continental-all global-tiles tiles: export TMPDIR := $(BUILD_TMP)
$(shell mkdir -p $(BUILD_TMP))

# Files used to detect that a stage has run; let `make` skip work intelligently.
PBF_GLOB    := $(RAW_OSM)/*.osm.pbf
HIFLD_DIR   := data/raw/hifld
EIA_DIR     := data/raw/eia

.PHONY: help install pipeline region-tags continental-osm continental-all global-tiles land regions natgas wind solar geo hydro-pts popden mines wildfire-dev wildfire-samples wildfire-line-index fire-history nws-alerts-dev weather-live-dev outages-dev seismic boundaries fema-nri nws-zones boem-wind validate stable-ids route-cube route-structures route-buildings route-buildings-national route-wetland route-cube-assemble route-constraints line-parquet columns-parquet columns-check geometry-check region-domains eia930-bas test-pipeline admin-lines census-boundaries world-boundaries tiles releases data-manifest publish-r2 web clean clean-build distclean check

help:
	@echo "TransmissionMap targets:"
	@echo "  make install     create venv + install Python deps + verify system tools"
	@echo "  make pipeline    OSM PBF → SHP/CSV in $(BUILD)/"
	@echo "  make continental-osm REGION=<region>  build all OSM layers for a continent (e.g. REGION=eu / REGION=oceania)"
	@echo "  make continental-all build all OSM layers for all 8 continental extracts"
	@echo "  make global-tiles    merge and dedupe the continental intermediates into one world tileset per layer"
	@echo "  make land        build PAD-US + Tribal land layers → $(BUILD)/{padus,tribal_lands}.gpkg (no OSM needed)"
	@echo "  make regions     build NERC/BA/Retail region layers → $(BUILD)/ (manual parquet input)"
	@echo "  make natgas      build HIFLD natural gas pipelines + points → $(BUILD)/ (manual parquet input)"
	@echo "  make wind        build NREL/NLR Wind Resource raster → data/layers/nlr_wind_100m.pmtiles + COG in data/build/"
	@echo "  make solar       build Global Solar Atlas PVOUT raster → data/layers/gsa_solar_pvout.pmtiles + COG in data/build/"
	@echo "  make geo         build IHFC heat flow raster → data/layers/ihfc_geo_heatflow.pmtiles + COG in data/build/"
	@echo "  make region-tags tag the US intermediates in $(BUILD)/ with the regions they fall in (needs the boundary files)"
	@echo "  make region-domains rebuild the region code/label tables in src/registry/ from the boundary files (commit both)"
	@echo "  make eia930-bas  rebuild src/registry/eia930-bas.json (Grid Operations BA names + bubble positions; needs eia_ba.gpkg + network; commit it)"
	@echo "  make hydro-pts   build NREL/DOE hydrothermal points → data/layers/nrel_hydrothermal_pts.geojson.gz"
	@echo "  make popden      build WorldPop 2020 population density → data/layers/worldpop_pop_density.pmtiles + COG in data/build/"
	@echo "  make boundaries  build shared county-boundary PMTiles (Census TIGER) → data/layers/county_boundaries.pmtiles"
	@echo "  make fema-nri    fetch FEMA National Risk Index (counties) → data/layers/fema_nri.json (joined onto county_boundaries)"
	@echo "  make nws-zones   build shared NWS zone PMTiles (public + fire weather zones) → data/layers/nws_zones.pmtiles"
	@echo "  make boem-wind   build BOEM offshore wind leases → data/layers/boem_wind_leases.geojson.gz"
	@echo "  make wildfire-samples  write the invented sample of every wildfire view → data/layers/ (development only; replaces real builds)"
	@echo "  make wildfire-line-index  power lines the wildfire feed measures distances to → $(BUILD)/job/wildfire_lines_<YYYYMMDD>.json.gz (after global-tiles)"
	@echo "  make fire-history  miles of US power line inside past fire perimeters; counts only, ARGS=\"-o OUT\" writes, --recent FILE... adds 2025-2026 (after global-tiles)"
	@echo "  make admin-lines build Natural Earth border lines (weather overlay) → data/layers/admin_lines.geojson.gz"
	@echo "  make census-boundaries build US states + ZCTA boundaries (Census) → $(BUILD)/{us_states,us_zcta}.gpkg"
	@echo "  make world-boundaries  build countries + admin-1 boundaries (geoBoundaries CGAZ) → $(BUILD)/{countries,admin1_boundaries}.gpkg"
	@echo "  make validate    sanity-check build inputs (rows/CRS) + data/layers outputs vs constants.ts + tile/release manifest agreement"
	@echo "  make stable-ids  check every served layer's stable feature ids: 0 missing, 0 duplicate (ARGS=\"--only <id> --max-tiles N\"; ARGS=--lines checks data/analysis/; ARGS=--attrs holds tile attributes to the build input)"
	@echo "  make route-cube  routing cube: bands, restrict, slope, flags, costbands, structures, wetland, observed buildings, aviation, nfhl, then 19 pd / 3 osm bands (staged before activation; heavy; log in tmp/logs/route-cube.log)"
	@echo "  make route-buildings  observed footprint bands from a completed regional cache; first run ARGS='--fetch --bbox WEST SOUTH EAST NORTH' (log in tmp/logs/route-buildings.log)"
	@echo "  make route-buildings-national ARGS='--source-dir PATH --work-dir PATH'  observed footprint shares from all 49 CONUS state archives (log in tmp/logs/route-buildings-national.log)"
	@echo "  make route-screening  national aviation observations for route reports: NTAD JSON into an immutable generation in the route cache (ARGS=\"--output-dir PATH\" for a trial, --link to point data/route/report/screening at it; log in tmp/logs/route-screening.log)"
	@echo "  make route-wetland  pd b14 wetland (NWI wetland share per cell) from the state zips in data/raw/route/nwi/ (NWI_DIR=..., NWI_WORK=...; log in tmp/logs/route-wetland.log)"
	@echo "  make route-structures  pd b13 bldg (homes per cell) from the USA Structures zips (fetch_route_inputs.py structures; STRUCTURES_DIR=...; log in tmp/logs/route-structures.log)"
	@echo "  make route-cube-assemble  assemble the cube only, from the built bands in data/build/route/250m/ (log in tmp/logs/route-cube-assemble.log)"
	@echo "  make line-parquet  exact-geometry GeoParquet (transmission and gas lines, OSM polygons, regions, critical habitat, PAD-US) → data/analysis/, dev-only (ARGS=\"--only <ds>\"; log in tmp/logs/line-parquet.log)"
	@echo "  make columns-parquet  attribute-only Parquet of the 11 tiled datasets → data/analysis/columns/, dev-only (ARGS=\"--only <ds>\" or \"--scan-types\"; log in tmp/logs/columns-parquet.log)"
	@echo "  make columns-check  hold the columns Parquet files to the tiles and IDX (ARGS=\"--only <ds>\", \"--mutate\" or \"--emit-reference DIR\"; log in tmp/logs/columns-check.log)"
	@echo "  make geometry-check  hold data/analysis geometry files to the kept inputs and the tiles (ARGS=\"--only <ds>\" or \"--mutate\"; log in tmp/logs/geometry-check.log)"
	@echo "  make route-constraints  route constraints layer: data/route/constraints/<concern>.pmtiles from the cube's pd_ files (ARGS=\"--only id1,id2 --force\"; log in tmp/logs/route-constraints.log)"
	@echo "  make test-pipeline run pipeline smoke tests (scripts/test_*.py, stdlib-only pass then with PyYAML; no data/ needed)"
	@echo "  make tiles       $(BUILD)/ → PMTiles + GeoJSON + ZIPs for the web app"
	@echo "  make releases    build per-layer download ZIPs → data/releases/"
	@echo "  make data-manifest  build per-layer provenance → data/layers/manifest.json (Data Credits page)"
	@echo "  make publish-r2   copy layers, pack zips and data/analysis to the R2 bucket data-wpptx-org (ARGS=--dry-run first; needs rclone + .env.r2)"
	@echo "  make web         serve the static site on http://localhost:$(PORT)"
	@echo "  make clean-build remove $(BUILD)/ (keep data/layers + data/releases)"
	@echo "  make clean       remove $(BUILD)/ AND data/layers + data/releases"
	@echo "  make distclean   clean + remove venv"
	@echo "  make check       verify external tools (osmium, ogr2ogr, tippecanoe, pandoc, pmtiles, zip)"

# ── Install ─────────────────────────────────────────────────────────────────
# Combines system-tool install (apt/dnf/brew) with venv + pip.  Idempotent.
install: $(VENV)/.installed

$(VENV)/.installed: requirements.txt
	@echo "── Installing system tools (osmium-tool, gdal-bin) ──"
	@if command -v apt-get >/dev/null 2>&1; then \
	    sudo apt-get install -y -qq osmium-tool gdal-bin libgdal-dev pandoc 2>/dev/null || \
	        echo "  ⚠ apt install failed (try manually)"; \
	elif command -v dnf >/dev/null 2>&1; then \
	    sudo dnf install -y -q osmium-tool gdal gdal-devel pandoc 2>/dev/null || \
	        echo "  ⚠ dnf install failed"; \
	elif command -v brew >/dev/null 2>&1; then \
	    brew install osmium-tool gdal pandoc 2>/dev/null || \
	        echo "  ⚠ brew install failed"; \
	else \
	    echo "  ⚠ Unknown package manager — install osmium-tool + gdal-bin + pandoc manually."; \
	fi
	@echo ""
	@echo "── Creating virtualenv ($(VENV)) ──"
	@$(PYTHON) -m venv $(VENV)
	@$(PY) -m pip install --upgrade pip -q
	@$(PY) -m pip install -r requirements.txt -q
	@mkdir -p $(RAW_OSM) $(HIFLD_DIR) $(EIA_DIR) $(BUILD)
	@touch $(RAW_OSM)/.gitkeep
	@touch $@
	@echo ""
	@echo "Done. Next: place a .osm.pbf in $(RAW_OSM)/ and run 'make pipeline'."

check:
	@for t in osmium ogr2ogr tippecanoe-decode tile-join pandoc pmtiles zip; do \
	    if command -v $$t >/dev/null 2>&1; then \
	        echo "  ✓ $$t"; \
	    else \
	        echo "  ✗ $$t  MISSING"; \
	    fi; \
	done
	@$(PYTHON) -S $(SCRIPTS)/toolchain.py

# ── Pipeline: PBF → SHP/CSV in data/build/ ─────────────────────────────────
# Each step writes its primary output to $(BUILD).  The final SHP renames
# (power_line_lines_processed → transmission_lines, etc.) happen at the end.
pipeline:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@if ! ls $(PBF_GLOB) >/dev/null 2>&1; then \
	    echo "ERROR: no .osm.pbf in $(RAW_OSM)/."; \
	    echo "Download from https://download.geofabrik.de/ and drop it there."; \
	    exit 1; \
	fi
	@mkdir -p $(BUILD)
	@echo "=== 1/9  OSM extraction (power lines + pipelines) ==="
	@$(PY) $(SCRIPTS)/extract_osm_lines.py --all-na
	@echo "=== 2/9  Enrich OSM tags (other_tags → columns) ==="
	@$(PY) $(SCRIPTS)/enrich_osm_tags.py $(BUILD)
	@echo "=== 3/9  OSM substations ==="
	@$(PY) $(SCRIPTS)/extract_osm_substations.py
	@echo "=== 4/9  OSM generators ==="
	@$(PY) $(SCRIPTS)/extract_osm_generators.py
	@echo "=== 4b/9 OSM data centers ==="
	@$(PY) $(SCRIPTS)/extract_osm_datacenters.py
	@echo "=== 5/9  OSM plants (with polygon hulls) ==="
	@$(PY) $(SCRIPTS)/extract_osm_plants.py --poly-shp $(BUILD)/plant_polygons.gpkg
	@echo "=== 6/9  HIFLD substations ==="
	@$(PY) $(SCRIPTS)/extract_hifld_substations.py
	@echo "=== 7/9  EIA generators ==="
	@$(PY) $(SCRIPTS)/extract_eia_generators.py --year 2025
	@echo "=== 8/9  HIFLD transmission lines ==="
	@$(PY) $(SCRIPTS)/extract_hifld_lines.py
	@echo "=== 9/9  Land layers (Census TIGER Tribal + USGS PAD-US) ==="
	$(call with_input,extract_tribal_lands.py,tribal lands,data/raw/aiannh/tl_2026_us_aiannh.zip)
	$(call with_input,extract_bia_tribal.py,bia tribal lands,data/raw/bia/bia_aian_national_lar.geojson)
	$(call with_input,extract_padus.py,PAD-US,data/raw/padus/PADUS4_1Geodatabase.gdb)
	$(call with_input,extract_crithab.py,crithab,$(CRITHAB_SHP))
	@echo "=== Natural gas pipelines (HIFLD) ==="
	$(call with_input,extract_hifld_natgas.py,natgas,$(NATGAS_IN))
	@echo "=== Petroleum pipelines (EIA) ==="
	@$(PY) $(SCRIPTS)/extract_petroleum_pipelines.py || \
	    echo "  [skip] petroleum pipelines — EIA download failed (see script header)"
	@echo "=== Region boundaries (HIFLD) ==="
	$(call with_input,extract_regions.py,regions,$(REGIONS_IN))
	@echo "=== Balancing Authorities (EIA) ==="
	@$(PY) $(SCRIPTS)/extract_eia_ba.py || \
	    echo "  [skip] eia-ba — ArcGIS download failed (see script header)"
	@echo "=== Planned transmission (Our Grid Future) ==="
	$(call with_input,extract_ogf.py,OGF,data/raw/ogf/OurGridFuture_PlannedTx_Detailed_08202026.zip $(BUILD)/nerc_regions.gpkg)
	@echo "=== WestTEC 10-Year Horizon (West-Wide Transmission Study) ==="
	@$(PY) $(SCRIPTS)/extract_westtec.py || \
	    echo "  [skip] WestTEC — place ZIPs at data/raw/westtec/ (see script header)"
	@echo "=== US states + ZCTA boundaries (Census) ==="
	@$(PY) $(SCRIPTS)/extract_us_census_boundaries.py || \
	    echo "  [skip] census boundaries — download failed (see script header)"
	@echo "=== Countries + admin-1 boundaries (geoBoundaries CGAZ) ==="
	@$(PY) $(SCRIPTS)/extract_cgaz_boundaries.py || \
	    echo "  [skip] world boundaries — download failed (see script header)"
	@echo "── Renaming intermediate SHPs → final snake_case names ──"
	@$(MAKE) _rename
	@$(MAKE) region-tags
	@echo ""
	@echo "Done. Outputs in $(BUILD)/:"
	@ls -lh $(BUILD)/ 2>/dev/null | awk 'NR>1 {print "  " $$NF "  (" $$5 ")"}'

# ── Continental OSM Pipeline: generate all OSM layers per region ──────────
# Usage:
#   make continental-osm REGION=eu
#   make continental-osm REGION=oceania
#   make continental-all
continental-osm:
	@if [ -z "$(REGION)" ]; then \
	    echo "ERROR: REGION is required. Example: make continental-osm REGION=eu"; \
	    echo "Run '$(PY) $(SCRIPTS)/process_continental_osm.py --list' to see all regions."; \
	    exit 1; \
	fi
	@$(PY) $(SCRIPTS)/process_continental_osm.py --region $(REGION)

continental-all:
	@$(PY) $(SCRIPTS)/process_continental_osm.py --all

# ── One world tileset per layer ────────────────────────────────────────────
# Merges and dedupes the continental intermediates and tiles each layer once
# into the planet-wide archives the map reads.
# Download packs stay per-continent. See docs/hosting-plan.md.
#   make global-tiles
#   make global-tiles LAYER=osm_substations_points
global-tiles:
	@$(PY) $(SCRIPTS)/build_global_tiles.py $(if $(LAYER),--only $(LAYER))

# Helper: copy a GeoPackage from one stem to another.
# Usage: $(call cp_shp,src_stem,dst_stem)
define cp_shp
@if [ -f "$(BUILD)/$(1).gpkg" ]; then cp "$(BUILD)/$(1).gpkg" "$(BUILD)/$(2).gpkg" \
    && echo "  $(1).gpkg -> $(2).gpkg"; fi
endef

# Helper: run a script when every path it needs exists, else print a [skip] line.
# A script that fails stops make.
# Usage: $(call with_input,script.py,label,path path ...)
define with_input
@missing=; for f in $(3); do [ -e "$$f" ] || { missing=$$f; break; }; done; \
if [ -n "$$missing" ]; then echo "  [skip] $(2) — input absent: $$missing (see script header)"; \
else $(PY) $(SCRIPTS)/$(1); fi
endef
CRITHAB_SHP := data/raw/crithab/crithab_poly.shp
NATGAS_IN := $(patsubst %,data/raw/hifld/natgas/%.parquet, \
    natural-gas-interstate-and-intrastate-pipelines hydrocarbon-gas-liquid-pipelines \
    liquified-natural-gas-lng-import-and-export-terminals natural-gas-trading-hubs \
    strategic-petroleum-reserves natural-gas-underground-storage natural-gas-processing-plants \
    pol-terminals above-ground-lng-storage-facilities peak-shaving-facilities \
    border-crossings---natural-gas)
REGIONS_IN := $(patsubst %,data/raw/hifld/regions/%.parquet, \
    nerc-regions control-areas retail-service-territories)

_rename:
	$(call cp_shp,power_line_lines_processed,transmission_lines)
	$(call cp_shp,pipeline_lines_processed,pipeline_routes)
	@if [ -f $(BUILD)/pipeline_feature_points_processed.csv ]; then \
	    cp $(BUILD)/pipeline_feature_points_processed.csv $(BUILD)/pipeline_points.csv && \
	    echo "  pipeline_feature_points_processed.csv -> pipeline_points.csv"; \
	elif [ -f $(BUILD)/pipeline_feature_points.csv ]; then \
	    cp $(BUILD)/pipeline_feature_points.csv $(BUILD)/pipeline_points.csv && \
	    echo "  pipeline_feature_points.csv -> pipeline_points.csv"; \
	fi

# ── Land layers only (independent of OSM PBF; inputs in data/raw/padus + aiannh)
land:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p $(BUILD)
	@$(PY) $(SCRIPTS)/extract_tribal_lands.py
	@$(PY) $(SCRIPTS)/extract_bia_tribal.py
	@$(PY) $(SCRIPTS)/extract_padus.py
	$(call with_input,extract_crithab.py,crithab,$(CRITHAB_SHP))

# ── Region boundary layers (NERC, Balancing Authorities, Retail Territories) ───
# Inputs: data/raw/hifld/regions/*.parquet (download from SeerAI/HIFLD)
regions:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p $(BUILD)
	@$(PY) $(SCRIPTS)/extract_regions.py

# ── Natural gas pipelines + points (HIFLD) ─────────────────────────────────
# Inputs: data/raw/hifld/natgas/*.parquet (manual download — see script header)
natgas:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p $(BUILD)
	@$(PY) $(SCRIPTS)/extract_hifld_natgas.py

# ── Wind resource raster (NREL/NLR WIND Toolkit, 100 m) ────────────────────
# Self-contained raster pipeline (gdal + pmtiles, no venv): the three regional
# zips in data/raw/wind/ → data/layers/nlr_wind_100m.pmtiles + data/build/nlr_wind_100m.tif
# See docs/data-sources.md for the Wayback URLs of the source zips.
wind:
	@bash $(SCRIPTS)/build_wind_resource.sh

# ── Solar resource raster (Global Solar Atlas PVOUT) ───────────────────────
# Self-contained raster pipeline (gdal + pmtiles, no venv). Auto-downloads the
# global GSA PVOUT zip to data/raw/solar/ → data/layers/gsa_solar_pvout.pmtiles +
# data/build/gsa_solar_pvout.tif. License CC BY 4.0 (attribution required).
solar:
	@bash $(SCRIPTS)/build_solar_resource.sh

# ── Geothermal resource raster (IHFC Global Heat Flow Database 2024) ───────
# Self-contained raster pipeline (gdal + pmtiles, no venv). Auto-downloads the
# IHFC 2024 zip (~18 MB) → IDW grid → data/layers/ihfc_geo_heatflow.pmtiles +
# data/build/ihfc_geo_heatflow.tif. License CC BY 4.0 (attribution required).
# NOTE: gdal_grid IDW step takes ~5-15 minutes for 33K NA points.
geo:
	@bash $(SCRIPTS)/build_geothermal_resource.sh

# ── Hydrothermal systems point layer (NREL/DOE GDR) ─────────────────────────
# Self-contained pipeline (ogr2ogr + python3, no venv). Auto-downloads 952 KB zip
# from gdr.openei.org → 1,214 circle points → data/layers/nrel_hydrothermal_pts.geojson.gz.
# Public domain (federal work, 17 U.S.C. § 105).
hydro-pts:
	@bash $(SCRIPTS)/build_hydrothermal_pts.sh

# ── Population density raster (WorldPop 2020, 1 km) ─────────────────────────
# Self-contained raster pipeline (gdal + pmtiles, no venv). Auto-downloads three
# ~50-70 MB GeoTIFFs (USA, CAN, MEX) from WorldPop → log-scale color → PMTiles +
# hover LUT + COG download. License CC BY 4.0 (attribution required).
popden:
	@bash $(SCRIPTS)/build_population_density.sh

# ── Region tags: states / counties / BA / NERC / retail on the US intermediates ──
# Runs after every boundary file exists (the last step of `make pipeline`) and
# tags each intermediate in place; a re-run gives the same result.
# Tagged: the assets people filter on. Points carry states, counties, ba, nerc
# and retail; lines carry the same without retail (the owner field already
# names whose line it is). Context layers (PAD-US, critical habitat, tribal
# lands, BOEM leases, railroads) are backdrops and carry no region tags.
# `make mines` tags in extract_mines.py. See docs/pipeline.md § Region tags.
REGION_TAG_FILES := generator_eia.csv substation_hifld.csv hifld_natgas_points.csv \
    hifld_natgas_lines.gpkg transmission_hifld.gpkg \
    ogf_planned_transmission.gpkg westtec_10yr.gpkg \
    hydrothermal/nrel_hydrothermal_points.geojson
region-tags:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@missing=0; for pair in countries.gpkg:world-boundaries admin1_boundaries.gpkg:world-boundaries \
	    us_states.gpkg:census-boundaries county_boundaries.geojson:boundaries \
	    eia_ba.gpkg:pipeline nerc_regions.gpkg:regions retail_territories.gpkg:regions; do \
	    f=$${pair%%:*}; t=$${pair##*:}; \
	    if [ ! -f "$(BUILD)/$$f" ]; then echo "ERROR: missing $(BUILD)/$$f (make $$t)"; missing=1; fi; \
	done; [ $$missing -eq 0 ] || exit 1
	@for f in $(REGION_TAG_FILES); do \
	    echo "=== Region tags: $$f ==="; \
	    case $$f in \
	        generator_eia.csv) opts="--prefer state=states --prefer ba_code=ba --prefer nerc_region=nerc";; \
	        hifld_natgas_lines.gpkg|transmission_hifld.gpkg|ogf_planned_transmission.gpkg|westtec_10yr.gpkg) \
	            opts="--fields states,counties,ba,nerc";; \
	        *) opts="";; \
	    esac; \
	    $(PY) $(SCRIPTS)/region_join.py tag --scope usa $(BUILD)/$$f $$opts || exit 1; \
	done
	@gzip -9 -c $(BUILD)/hydrothermal/nrel_hydrothermal_points.geojson > data/layers/nrel_hydrothermal_points.geojson.gz
	@echo "[done] region tags; data/layers/nrel_hydrothermal_points.geojson.gz"

# ── Region domains: the frontend's region code + label tables ──────────────
# Reads the same boundary files as region-tags and writes the committed
# src/registry/region-codes.ts and src/registry/region-labels.json. Re-run
# after a boundary refresh and commit both.
region-domains:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@missing=0; for pair in countries.gpkg:world-boundaries us_states.gpkg:census-boundaries \
	    county_boundaries.geojson:boundaries eia_ba.gpkg:pipeline generator_eia.csv:pipeline \
	    nerc_regions.gpkg:regions retail_territories.gpkg:regions; do \
	    f=$${pair%%:*}; t=$${pair##*:}; \
	    if [ ! -f "$(BUILD)/$$f" ]; then echo "ERROR: missing $(BUILD)/$$f (make $$t)"; missing=1; fi; \
	done; [ $$missing -eq 0 ] || exit 1
	@$(PY) $(SCRIPTS)/build_region_domains.py

# ── Grid Operations BA table (EIA-930 bubble positions) ─────────────────────
# Reads data/build/eia_ba.gpkg and PUDL's BA code table (network); writes the
# committed src/registry/eia930-bas.json. Re-run after a BA boundary refresh or
# a PUDL_VERSION bump.
eia930-bas:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@if [ ! -f "$(BUILD)/eia_ba.gpkg" ]; then echo "ERROR: missing $(BUILD)/eia_ba.gpkg (make pipeline)"; exit 1; fi
	@$(PY) $(SCRIPTS)/build_eia930_bas.py

# ── Large active/retired mines (MSHA, filtered) ─────────────────────────────
# Extract → filtered GeoJSON (peak employment >= 50), then gzip for serving.
# Inputs: unzip Mines.zip + MinesProdQuarterly.zip into data/raw/mines/ from
# https://arlweb.msha.gov/opengovernmentdata/ogimsha.asp
mines:
	@$(PY) $(SCRIPTS)/extract_mines.py
	@gzip -9 -f data/layers/mines.geojson
	@echo "[done] data/layers/mines.geojson.gz"

whp:
	@bash $(SCRIPTS)/build_wildfire_hazard.sh

# ── Active wildfire live layer (local dev) ───────────────────────────────────
# Fetches everything live (VIIRS hotspots + NIFC perimeters/incidents + NOAA
# HMS smoke) → data/layers/wildfire_live.geojson.gz (single file, all _types).
# Pass pre-downloaded CSVs to the script directly for offline use. In
# production this runs via .github/workflows/wildfire-data.yml.
wildfire-dev:
	@$(PY) $(SCRIPTS)/fetch_wildfire_live.py \
		-o data/layers/wildfire_live.geojson.gz

# ── Wildfire samples (local dev) ─────────────────────────────────────────────
# Development only, run by a person. Writes the invented sample of every
# wildfire view in scripts/fixtures/ to data/layers/, live times moved to now.
# Overwrites real builds of the same names there, wildfire_live.geojson.gz
# included; `make wildfire-dev` fetches the live feed again.
wildfire-samples:
	@$(PY) $(SCRIPTS)/wildfire_samples.py

# ── Wildfire line index: an input of the feed job, not a map layer ───────────
# Reads the merged world transmission input `make global-tiles` keeps. Stdlib only.
wildfire-line-index:
	@$(PY) $(SCRIPTS)/build_wildfire_line_index.py $(ARGS)

# ── Fire history: line miles inside past fire perimeters ─────────────────────
# Counts first; ARGS="-o data/layers/fire_history_lines.geojson.gz" writes, and --fires-out adds the fire outlines.
# --recent FILE... in ARGS adds the preliminary fires of 2025 and 2026 from NIFC WFIGS perimeter files.
fire-history:
	@$(PY) $(SCRIPTS)/build_wildfire_history_lines.py $(ARGS)

# ── Active NWS weather alerts live layer (local dev) ─────────────────────────
# Fetches api.weather.gov active alerts, curates to an allowlisted set of
# polygon-bearing events (see scripts/fetch_nws_alerts.py) →
# data/layers/nws_alerts.geojson. Pass --input to the script directly for
# offline use. In production this runs via .github/workflows/alerts-outages.yml.
nws-alerts-dev:
	@$(PY) $(SCRIPTS)/fetch_nws_alerts.py \
		-o data/layers/nws_alerts.geojson

# ── ODIN county power outages live layer (local dev) ─────────────────────────
# Fetches the ORNL ODIN county aggregates → data/layers/odin_outages.json, which
# the map joins onto county_boundaries by FIPS (see assets/live/odin-outages.ts).
# In production this runs via .github/workflows/alerts-outages.yml.
outages-dev:
	@$(PY) $(SCRIPTS)/fetch_odin_outages.py \
		-o data/layers/odin_outages.json

# ── Live weather fields (local dev) ────────────────────────────────────────────
# NOAA/NCEP GFS 0.25° forecasts (temperature, wind, humidity, etc.) via byte-range
# GETs off .idx → data/layers/weather_live/{temp.webp,wind.webp,...,meta.json}.
# Needs eccodes + numpy + scipy + pillow in the venv. In production via .github/workflows/weather-data.yml.
weather-live-dev:
	@$(PY) $(SCRIPTS)/fetch_weather_live.py \
		-o data/layers/weather_live

# ── Seismic hazard raster (USGS 2023 NSHM, PGA 2% in 50yr) ──────────────────
# Self-contained raster pipeline (gdal + pmtiles, no venv). Fetches the USGS 2023
# NSHM contour-band shapefile into data/raw/usgs/nshm2023/ → rasterise at 0.05° →
# baked color PMTiles + hover LUT + COG download. Public domain (US Government work).
seismic:
	@bash $(SCRIPTS)/build_seismic_hazard.sh

# ── Shared county boundaries (Census TIGER cartographic, join infra) ────────
# Self-contained vector pipeline (gdal + tippecanoe, no venv). Downloads the
# cb_2025_us_county_500k cartographic boundary zip → data/build/county_boundaries.geojson
# → data/layers/county_boundaries.pmtiles (source layer `county_boundaries`). Draws nothing
# on its own — future county-keyed layers (outages, risk indices) join onto it
# via feature-state. Public domain (US Government work).
boundaries:
	@bash $(SCRIPTS)/build_boundaries.sh

# ── FEMA National Risk Index (county level) ─────────────────────────────────
# scripts/extract_fema_nri.py downloads the county attribute table from FEMA's
# ArcGIS FeatureServer into data/raw/fema_nri/ (delete it to refetch) and writes
# the geometry-less FIPS → [score, rating]×hazard table the map joins onto
# county_boundaries by feature-state (assets/fema-nri.ts). Reports join coverage
# against data/build/county_boundaries.geojson when `make boundaries` has run.
# FEMA NRI Terms & Conditions — see docs/layers/fema-nri.md.
fema-nri:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/extract_fema_nri.py

# ── Shared NWS zones (public forecast + fire weather zones, join infra) ─────
# scripts/extract_nws_zones.py auto-downloads the WSOM shapefiles (scraping
# www.weather.gov/gis/{PublicZones,FireZones} for the current zip) into
# data/raw/nws_zones/, dissolves multipart (ugc,type) rows, writes
# data/build/nws_zones.geojson, then build_tiles.py --only nws_zones tiles it
# to data/layers/nws_zones.pmtiles (source layer `nws_zones`). Draws nothing
# on its own — the NWS weather-alerts layer's phase-2 zone join attaches
# feature-state onto it. Public domain (US Government work).
nws-zones:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/extract_nws_zones.py
	@$(PY) $(SCRIPTS)/build_tiles.py --only nws_zones

# ── BOEM offshore wind leases ───────────────────────────────────────────────
boem-wind:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/extract_boem_wind.py
	@$(PY) $(SCRIPTS)/build_tiles.py --only boem_wind_leases

# ── Natural Earth admin border lines (weather overlay) ──────────────────────
admin-lines:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/extract_admin_lines.py
	@$(PY) $(SCRIPTS)/build_tiles.py --only admin_lines

# ── US states + ZCTA boundaries (Census TIGER cartographic) ─────────────────
# Auto-downloads cb_2025_us_state_500k (3.2 MB) + cb_2020_us_zcta520_500k
# (66 MB) to data/raw/census_boundaries/ → data/build/{us_states,us_zcta}.gpkg.
# Background context layers under Regions — see docs/layers/us-states.md /
# docs/layers/us-zcta.md. Public domain (US Government work).
census-boundaries:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/extract_us_census_boundaries.py

# ── Countries + admin-1 boundaries (geoBoundaries CGAZ) ──────────────────────
# Auto-downloads geoBoundariesCGAZ_ADM0 + ADM1 shapefile zips (~104 MB each)
# to data/raw/geoboundaries/ → data/build/{countries,admin1_boundaries}.gpkg.
# Background context layers under Regions — see docs/layers/countries.md /
# docs/layers/admin1.md. License CC BY 4.0 (attribution required).
world-boundaries:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/extract_cgaz_boundaries.py

# ── Validate: build inputs + layer outputs ──────────────────────────────────
# Run after `make pipeline` (checks data/build/ shapefiles) and again after
# `make tiles` (checks data/layers/ outputs match constants.ts; flags orphans).
# Depends on data-manifest so data/layers/manifest.json — one of the
# constants.ts-declared outputs the check above looks for — is always
# current before that check runs, rather than reported absent.
validate: data-manifest
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/validate_build.py

# ── Pipeline smoke tests ─────────────────────────────────────────────────────
# Pure-function tests over the fetch/parse scripts; stdlib unittest, no
# network, no data/ inputs. Same command CI runs (pipeline-tests.yml).
# ── Stable feature ids: missing/duplicate check over data/layers/ ──────────
# Reads each layer's `id_field` from tile_manifest.yaml; exits non-zero on any
# missing or duplicate id. A full pass decodes every world archive at its max
# zoom; ARGS="--max-tiles 500" samples instead.
# ARGS="--attrs" instead compares every sampled tile feature's attributes with
# its build input row by id, at every zoom (500 tiles a zoom; --all-tiles,
# --zooms 9,10,11); run it after any tile rebuild.
stable-ids:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/stable_ids.py $(ARGS)

route-cube:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/route_band.py > tmp/logs/route-cube.log 2>&1; rc=$$?; head -20 tmp/logs/route-cube.log; echo ...; tail -20 tmp/logs/route-cube.log; exit $$rc

route-buildings:
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 /usr/bin/python3 $(SCRIPTS)/build_route_buildings.py $(ARGS) > tmp/logs/route-buildings.log 2>&1; rc=$$?; head -20 tmp/logs/route-buildings.log; echo ...; tail -40 tmp/logs/route-buildings.log; exit $$rc

route-buildings-national:
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/build_route_buildings_national.py $(ARGS) > tmp/logs/route-buildings-national.log 2>&1; rc=$$?; head -20 tmp/logs/route-buildings-national.log; echo ...; tail -40 tmp/logs/route-buildings-national.log; exit $$rc

ROUTE_TMP ?= tmp/route
.PHONY: route-screening
route-screening:
	@mkdir -p tmp/logs $(ROUTE_TMP)
	@systemd-run --user --scope -q -E TMPDIR=$(ROUTE_TMP) -E CPL_TMPDIR=$(ROUTE_TMP) $(PY) $(SCRIPTS)/build_route_screening.py $(ARGS) > tmp/logs/route-screening.log 2>&1; rc=$$?; head -20 tmp/logs/route-screening.log; echo ...; tail -40 tmp/logs/route-screening.log; exit $$rc

route-structures:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 sh -c '$(PY) $(SCRIPTS)/build_route_structures.py' > tmp/logs/route-structures.log 2>&1; rc=$$?; head -20 tmp/logs/route-structures.log; echo ...; tail -40 tmp/logs/route-structures.log; exit $$rc

route-wetland:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 sh -c '$(PY) $(SCRIPTS)/build_route_wetland.py' > tmp/logs/route-wetland.log 2>&1; rc=$$?; head -20 tmp/logs/route-wetland.log; echo ...; tail -70 tmp/logs/route-wetland.log; exit $$rc

route-cube-assemble:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/build_route_cube.py $(ARGS) > tmp/logs/route-cube-assemble.log 2>&1; rc=$$?; head -20 tmp/logs/route-cube-assemble.log; echo ...; tail -20 tmp/logs/route-cube-assemble.log; exit $$rc

route-constraints:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=16G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/build_route_constraints.py $(ARGS) > tmp/logs/route-constraints.log 2>&1; rc=$$?; head -20 tmp/logs/route-constraints.log; echo ...; tail -40 tmp/logs/route-constraints.log; exit $$rc

# ── Line geometry: transmission lines as GeoParquet → data/analysis/ ──────
# OSM reads the merged world input `make global-tiles` keeps, so run that first.
# publish_r2.sh ships data/analysis/. docs/pipeline.md § Line geometry.
line-parquet:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=14G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/build_line_parquet.py $(ARGS) > tmp/logs/line-parquet.log 2>&1; rc=$$?; head -20 tmp/logs/line-parquet.log; echo ...; tail -40 tmp/logs/line-parquet.log; exit $$rc

columns-parquet:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=14G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/build_columns_parquet.py $(ARGS) > tmp/logs/columns-parquet.log 2>&1; rc=$$?; head -20 tmp/logs/columns-parquet.log; echo ...; tail -40 tmp/logs/columns-parquet.log; exit $$rc

columns-check:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=14G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/check_columns_parquet.py $(ARGS) > tmp/logs/columns-check.log 2>&1; rc=$$?; head -20 tmp/logs/columns-check.log; echo ...; tail -40 tmp/logs/columns-check.log; exit $$rc

geometry-check:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@mkdir -p tmp/logs tmp/build-tmp
	@systemd-run --user --scope -q -E TMPDIR=$(CURDIR)/tmp/build-tmp -E CPL_TMPDIR=$(CURDIR)/tmp/build-tmp -p MemoryMax=14G -p MemorySwapMax=0 $(PY) $(SCRIPTS)/check_geometry_parquet.py $(ARGS) > tmp/logs/geometry-check.log 2>&1; rc=$$?; head -20 tmp/logs/geometry-check.log; echo ...; tail -40 tmp/logs/geometry-check.log; exit $$rc

test-pipeline:
	@echo "stdlib only (what CI's runners see):"
	@python3 -S -m unittest discover -s scripts -p "test_*.py"
	@echo "with PyYAML (the manifest checks):"
	@python3 -m unittest discover -s scripts -p "test_*.py"
	@echo "with the venv (numpy/scipy/pandas pins):"
	@if [ -x venv/bin/python ]; then venv/bin/python -m unittest scripts/test_dedup_points.py scripts/test_route_band.py scripts/test_wildfire_*.py; fi

# ── Tiles: data/build/ → data/layers/ ──────────────────────────────────────
tiles: validate
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/build_tiles.py

# ── Release ZIPs ───────────────────────────────────────────────────────────
releases:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/build_releases.py

# ── Data manifest: per-layer provenance → data/layers/manifest.json ────────
# Reads scripts/tile_manifest.yaml `src` — data/build/ extraction output —
# so it needs `make pipeline`/`make continental-all` to have run, but not
# `make tiles`; it degrades to null facts for anything still missing.
data-manifest:
	@if [ ! -d "$(VENV)" ]; then echo "ERROR: venv missing. Run 'make install' first."; exit 1; fi
	@$(PY) $(SCRIPTS)/build_data_manifest.py

# Static data → R2 (data.wpptx.org); keys and dashboard steps in local/r2-deploy.md.
publish-r2: data-manifest
	@bash $(SCRIPTS)/publish_r2.sh $(ARGS)

# ── Serve static site ──────────────────────────────────────────────────────
web:
	@npx serve -l $(PORT)

# ── Cleanup ────────────────────────────────────────────────────────────────
clean-build:
	@rm -rf $(BUILD)

clean: clean-build
	@rm -rf data/layers/* data/releases/* data/downloads

distclean: clean
	@rm -rf $(VENV)
