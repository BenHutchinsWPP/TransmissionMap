# Service library hosts

Written by `node scripts/check_service_library.mjs`: each library entry is re-probed (layer metadata, a map
export, a capabilities document, a tile or a GeoJSON head, by kind) with `Origin: https://example.org`, and the
response must allow that origin (CORS).

| Host | Entries | Last checked | Status |
|---|---|---|---|
| apps.fs.usda.gov | usfs-forest-boundaries, usfs-ownership, usfs-roadless-areas, usfs-wui-2020, usfs-wild-scenic-rivers | 2026-12-04 | ok |
| arcgis.netl.doe.gov | netl-coal-closure, netl-energy-communities-msa, cejst-disadvantaged, netl-co2-pipelines, doe-ccus-projects, usgs-co2-storage | 2026-12-04 | ok |
| basemap.nationalmap.gov | usgs-hydro, usgs-topo, usgs-imagery, usgs-imagery-topo, usgs-shaded-relief | 2026-12-04 | FAIL — usgs-imagery-topo: HTTP 404 |
| bio.discomap.eea.europa.eu | eea-natura-2000 | 2026-12-04 | FAIL — eea-natura-2000: HTTP 503 |
| coast.noaa.gov | noaa-slr-2ft, noaa-radar-impact-zones, noaa-submarine-cables, noaa-danger-zones, noaa-marine-sanctuaries | 2026-12-04 | ok |
| earthquake.usgs.gov | usgs-qfaults, usgs-quakes-day, usgs-nshm-faults | 2026-12-04 | ok |
| elevation.nationalmap.gov | usgs-3dep-hillshade | 2026-12-04 | FAIL — usgs-3dep-hillshade: HTTP 502 |
| energy.usgs.gov | usgs-uspvdb | 2026-12-04 | ok |
| fsapps.nwcg.gov | nifc-7-day-fire-potential, nifc-monthly-fire-potential | 2026-12-04 | ok |
| fwspublicservices.wim.usgs.gov | nwi-wetlands | 2026-12-04 | ok |
| geoappext.nrcan.gc.ca | nacei-power-plants, nrcan-clean-generation | 2026-12-04 | ok |
| geodata.epa.gov | epa-nonattainment-ozone-2015, epa-nonattainment-pm25-2012, epa-class1-areas, epa-nonattainment-so2-2010, epa-nonattainment-ozone-2008 | 2026-12-04 | ok |
| gibs.earthdata.nasa.gov | nasa-black-marble, goes-west-color, goes-west-fire-temp | 2026-12-04 | ok |
| gis.blm.gov | blm-surface-management, blm-acec, blm-wilderness-study-areas, blm-plss-townships, blm-pfyc | 2026-12-04 | ok |
| hazards.fema.gov | fema-flood-zones | 2026-12-04 | ok |
| hydro.nationalmap.gov | nhd-flowlines, usgs-wbd-huc8 | 2026-12-04 | ok |
| image.discomap.eea.europa.eu | corine-2018 | 2026-12-04 | FAIL — corine-2018: HTTP 503 |
| imagery.geoplatform.gov | usfs-burn-probability, usfs-flame-length, usfs-suppression-difficulty, usfs-control-locations | 2026-12-04 | ok |
| index.nationalmap.gov | usgs-3dep-lidar | 2026-12-04 | ok |
| maps-cartes.ec.gc.ca | eccc-cpcad | 2026-12-04 | ok |
| mapservices.nps.gov | nps-wilderness, nps-nrhp | 2026-12-04 | ok |
| mapservices.weather.noaa.gov | spc-outlook-day1, nhc-outlook, spc-fire-weather-day1, cpc-8-14-day-temp, wpc-winter-storm-severity, cpc-seasonal-temp, cpc-seasonal-drought, cpc-hazards-temp-3-7-day, wpc-river-flood-outlook, spc-dry-thunderstorms-day1, spc-dry-thunderstorms-day2 | 2026-12-04 | ok |
| mesonet.agron.iastate.edu | goes-east-visible | 2026-12-04 | ok |
| mrdata.usgs.gov | usgs-geology | 2026-12-04 | ok |
| nowcoast.noaa.gov | nowcoast-cyclone-cone, nowcoast-sea-surface-temp, nowcoast-lightning, nowcoast-water-vapor | 2026-12-04 | ok |
| sdmdataaccess.sc.egov.usda.gov | ssurgo-soils | 2026-12-04 | ok |
| services.arcgis.com | epa-repowering, uswtdb, epa-cleanups, federal-lands-2017, faa-airports, national-highway-system, dot-military-bases, fws-refuges, epa-lmop-landfill-gas, dot-alt-fuel-stations, dot-alt-fuel-corridors, hud-opportunity-zones, epa-sole-source-aquifers, airnow-pm25 | 2026-12-04 | ok |
| services1.arcgis.com | blm-section-368, blm-solar-zones, ut-energy-corridors, blm-national-monuments | 2026-12-04 | ok |
| services2.arcgis.com | eia-crude-pipelines, eia-product-pipelines, conanp-protected-areas, usace-nid-dams | 2026-12-04 | ok |
| services3.arcgis.com | cdc-svi-2022-tracts, nifc-fire-history, nifc-fire-perimeters-2020, nifc-fires-last-24h, nifc-fire-danger | 2026-12-04 | ok |
| services5.arcgis.com | drought-monitor | 2026-12-04 | ok |
| services6.arcgis.com | faa-obstacles, faa-class-airspace, faa-uas-facility-map, faa-military-training-routes, faa-special-use-airspace | 2026-12-04 | ok |
| services7.arcgis.com | eia-sedimentary-basins, boem-wind-turbines, boem-export-cables, boem-gom-wells, boem-cable-interconnections, boem-offshore-substations, boem-cable-landings, eia-tight-oil-shale-plays, boem-ocs-withdrawals, eia-padd, usace-principal-ports, usace-navigation-channels, usace-regulatory-districts | 2026-12-04 | ok |
| storage.googleapis.com | jrc-surface-water | 2026-12-04 | ok |
| tigerweb.geo.census.gov | census-tracts, census-urban-areas, census-congressional-districts, census-places, census-county-subdivisions | 2026-12-04 | ok |
| wms.gebco.net | gebco-bathymetry | 2026-12-04 | ok |
| www.mrlc.gov | nlcd-2021 | 2026-12-04 | ok |

## Whole-host vetted hosts

These entries in `src/registry/service-hosts.json` vet every service on the host, not only the library
entries above (the other entries name a path prefix or an exact service root):

apps.fs.usda.gov, arcgis.netl.doe.gov, basemap.nationalmap.gov, bio.discomap.eea.europa.eu, coast.noaa.gov,
earthquake.usgs.gov, elevation.nationalmap.gov, energy.usgs.gov, enviroatlas.epa.gov,
fwspublicservices.wim.usgs.gov, geoappext.nrcan.gc.ca, geodata.epa.gov, gibs.earthdata.nasa.gov, gis.blm.gov,
hazards.fema.gov, hydro.nationalmap.gov, image.discomap.eea.europa.eu, index.nationalmap.gov,
maps-cartes.ec.gc.ca, mapservices.nps.gov, mapservices.weather.noaa.gov, mesonet.agron.iastate.edu,
mrdata.usgs.gov, nowcoast.noaa.gov, sdmdataaccess.sc.egov.usda.gov, tigerweb.geo.census.gov, wms.gebco.net,
www.mrlc.gov.
