# Map Layers

TransmissionMap groups its layers into eight panel sections. This page introduces what each
section covers and why it's useful — follow the links for field references, processing
details, and caveats per layer.

For a license and attribution index see [../data-sources.md](../data-sources.md). Full source
details, download origins, and field references are in each layer's own doc.

---

## 〰 Transmission

The backbone of the map: high-voltage lines and substations from two complementary datasets.

**OSM** ([lines](osm-transmission-lines.md) · [substations](osm-substations.md)) is community-maintained and often more current than federal data — useful for spotting recently-built infrastructure and for the richest attribute coverage on named facilities. **HIFLD** ([lines](hifld-transmission-lines.md) · [substations](hifld-substations.md)) is the US public-domain dataset maintained by DHS/CISA from national laboratory sources; it fills gaps where OSM mapping is sparse, especially at distribution voltages (69–138 kV) in rural areas. Running both together shows where the datasets agree, where one is ahead of the other, and where infrastructure genuinely differs.

**[Planned transmission](ogf-planned-transmission.md)** (Our Grid Future) overlays proposed and under-construction projects from the national database — useful context for transmission siting and interconnection analysis.

**[WECC Paths](wecc-paths.md)** marks each active WECC transmission path by its catalog number, with rating type, directional transfer limits, and the defining line list from the 2026 WECC Path Rating Catalog — context for West-wide transfer capability and interface analysis.

**[WestTEC 10 Yr](westtec-10yr.md)** overlays the transmission portfolio from the WestTEC West-Wide Transmission Study, 10-Year Horizon Report (Western Transmission Expansion Coalition, a Western Power Pool initiative) — planned projects plus the upgrades WestTEC identified to serve the Western Interconnection through 2035. Colorable by scenario (Base Case, SRA, IDA, Congestion) or by project type (planned vs. identified).

---

## ⚡ Generators

Power plant data at two levels of detail.

**EIA Form 860** ([eia-generators](eia-generators.md)) is the authoritative US regulatory dataset: every utility-scale plant ≥1 MW with nameplate capacity, fuel type, NERC region, and balancing authority. Updated annually. **OSM generators** ([generators](osm-generators.md) · [plants](osm-plants.md)) adds unit-level granularity (individual turbines and panel arrays) and international coverage, at the cost of less consistent attribute fill.

---

## ⛽ Fuel Delivery

Pipelines and rail — the corridors that move fuel to and between facilities.

**OSM pipelines** ([osm-pipelines](osm-pipelines.md)) covers routes and feature points (compressor stations, valves) globally. **HIFLD natural gas & petroleum** ([hifld-natgas](hifld-natgas.md)) provides the US-authoritative dataset: interstate and intrastate gas pipelines, HGL pipelines, and several thousand facility points across nine facility types (LNG terminals, underground storage, processing plants, petroleum terminals, trading hubs, SPR sites, border crossings, peak shaving, and above-ground LNG storage). **Railroads** ([railroads](railroads.md)) is the BTS/FRA North American Rail Network — included as a fuel-logistics and siting-context layer: rail corridors carry coal and other fuels and are often co-located with or adjacent to transmission rights-of-way.

---

## 🌱 Potential

Raster and point layers showing where renewable energy potential is highest.

**Wind** ([nlr-wind-100m](nlr-wind-100m.md)) is the NREL/NLR WIND Toolkit multi-year average at 100 m hub height — the standard resource layer for US wind project screening. **Solar** ([gsa-solar-pvout](gsa-solar-pvout.md)) is the Global Solar Atlas PVOUT (specific PV yield, kWh/kWp/day) — a direct proxy for panel output. **Geothermal heat flow** ([ihfc-geo-heatflow](ihfc-geo-heatflow.md)) is an IDW-gridded raster of surface heat flux (mW/m²) from tens of thousands of IHFC measurements — useful for identifying Basin and Range, Cascades, and Yellowstone corridor geothermal potential. **Hydrothermal systems** ([nrel-hydrothermal-points](nrel-hydrothermal-points.md)) places ~1,200 named low-temperature springs and wells as points, colored by reservoir temperature. **Offshore wind leases** ([boem-wind-leases](boem-wind-leases.md)) draws the BOEM offshore wind lease polygons — where offshore wind projects are actually permitted to be built.

The three raster layers (wind, solar, geothermal heat flow) support a cursor hover readout that shows the value at the pointer.

---

## 🏙 Load

Where electricity demand concentrates.

**Data centers** ([osm-datacenters](osm-datacenters.md)) maps OSM-tagged data center facilities — a location-concentrated source of grid load. **Data center moratoriums** ([dc-moratoriums](dc-moratoriums.md)) maps the local and statewide measures pausing or banning new data centers, with a change log for each. **Population density** ([worldpop-pop-density](worldpop-pop-density.md)) is the WorldPop 2020 raster (people/km², log-colored), a proxy for residential and commercial demand; it also supports a cursor hover readout. **Large mines** ([mines](mines.md)) plots ~2.3k active and retired US mines with peak quarterly employment ≥ 50, from the MSHA mine registry. **Grid Operations** ([ba-interchange](ba-interchange.md)) shows any hour since July 2015 of EIA-930: each balancing authority's load, generation, net interchange and fuel mix as a bubble, and the interchange between neighbours as arrows, with an hour bar that plays the hours in order. It reads PUDL's published tables directly; nothing is hosted here.

---

## 🏞 Land

Layers that show where land-use constraints affect transmission siting.

**PAD-US** ([padus-protected-lands](padus-protected-lands.md)) is the USGS authoritative inventory of US protected and managed lands — national forests, wilderness areas, BLM land, state parks, conservation areas, and more. Filtered to GAP status 1–3 (excludes city parks with no protection mandate). **Tribal lands** ([tribal-lands](tribal-lands.md) & [bia-tribal-lands](bia-tribal-lands.md)) shows American Indian, Alaska Native, and Native Hawaiian Areas from the Census TIGER/Line dataset, as well as the BIA AIAN-LAR dataset. **Critical Habitat** ([crithab](crithab.md)) is the USFWS national critical-habitat polygons (pre-baked to PMTiles) — threatened and endangered species designations under the Endangered Species Act. **Routing constraints** ([route-constraints](route-constraints.md)) reads the route cube's bands back as a map, one concern at a time: the strongest constraint per cell, the land manager, or one entry per routing-method row (critical habitat, land cover, slope, existing lines from OpenStreetMap, and more).

---

## 🗺 Regions

Administrative and operational boundaries for understanding grid organization.

**HIFLD regions** ([hifld-regions](hifld-regions.md)) covers NERC reliability regions, balancing-authority / control areas, and retail electricity territories — the three boundary sets that define how the US grid is operated and regulated. **EIA Balancing Authorities** ([eia-ba](eia-ba.md)) provides an independent dataset of US balancing-authority boundaries with annual net generation — coexists with HIFLD control areas from a different source and vintage, useful for comparing boundary interpretations or as an alternative for workflows that prefer EIA's generalization.

Administrative boundaries give the electrical layers geographic footing. **Census Counties** ([boundaries](boundaries.md)) draws the Census TIGER county tileset that county-keyed data layers (outages, weather alerts) also join onto by `GEOID`. **Census States** ([us-states](us-states.md)) and **Census ZIP Codes (ZCTA)** ([us-zcta](us-zcta.md)) add the two other Census cartographic-boundary tiers. **Countries** ([countries](countries.md)) and **States / Provinces** ([admin1](admin1.md)) extend that same administrative context worldwide, from geoBoundaries CGAZ.

---

## 🌡 Conditions

Physical-risk layers for siting and resilience analysis.

**Seismic hazard** ([seismic-hazard](seismic-hazard.md)) is the USGS 2023 50-State National Seismic Hazard Model peak ground acceleration (2% probability of exceedance in 50 years), a baked-color raster with a hover readout. **Wildfire hazard** ([wildfire-hazard](wildfire-hazard.md)) is the USFS RMRS Fire Lab Wildfire Hazard Potential 2023 — a categorized raster of relative wildfire risk. **Live wildfire** ([wildfire-live](wildfire-live.md)) adds three hourly-refreshed layers — active perimeters + VIIRS hotspots, named incidents, and NOAA HMS smoke — served off the orphan `data` branch. **Live weather alerts** ([nws-alerts](nws-alerts.md)) is a curated, frequently-refreshed feed of polygon-bearing NOAA/NWS active alerts (tornado, severe thunderstorm, flash flood, fire weather, heat, high wind, winter storm, tropical), colored by alert group and served off the same orphan `data` branch pattern. **Natural hazard risk** ([fema-nri](fema-nri.md)) is FEMA's National Risk Index by county — the composite index or any one of 18 hazards, picked from a drop-down — joined onto the same county-boundary tiles by feature-state. **Power outages** ([outages](outages.md)) is a live county-level ODIN choropleth (customers affected) joined onto the shared county-boundary tiles by MapLibre feature-state — the data file carries no geometry. **Weather: Radar** ([weather-radar](weather-radar.md)) is a live NEXRAD composite reflectivity raster from the Iowa Environmental Mesonet — ships disabled (registry entry commented out). **Weather** ([weather-live](weather-live.md)) is a live multi-variable forecast field (temperature, wind, humidity, pressure, cloud cover) from NOAA/NCEP GFS 0.25° — rebuilt every ~3 h with hourly forecast steps, baked to per-variable color images with Int16 hover LUTs, served off the orphan `data` branch.

**Wildfire: Past** ([fire-history-lines](fire-history-lines.md)), a development draft, shows the stretches of mapped US lines inside recorded past fire perimeters, from MTBS and, for 2025 and 2026 (preliminary), NIFC WFIGS.

---

## Adding a layer

See [../adding-a-layer.md](../adding-a-layer.md) for the step-by-step guide.
