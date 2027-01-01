// ─── addAllLayers orchestrator ────────────────────────────────────────────────
// Collects every builder's LayerPlan in z-order and applies them in one
// applyLayerPlan() call (layer-plan.ts); then runs the few non-layer side
// effects (hatch and Grid Operations arrow images first, then the radar poll (../live/nexrad-radar.ts),
// the Wildfire board's lit stretches, the Past outlines' filter (fire-history-outlines.ts), the Near-term labels and the data-centre and WECC tap wiring) and starts the data
// fetches for layers already on. Imports from layer-plan.ts (applyLayerPlan),
// layer-data.ts (ensureLayerData), map-layers-*.ts, wildfire-stretches.ts and wildfire-ahead-labels.ts (builders) and
// ../live/nexrad-radar.ts (startNexradRadar), ../grid-ops/grid-ops.ts (addGridOpsImages).
// Isolated here so layer-init.ts has no back-imports from map-layers-*.ts.
// >>> ADD-LAYER: add-all-layers — see docs/adding-a-layer.md §7

import { state } from '../state.js';
import { LAYERS } from '../../src/registry/index.js';
import { planPadus, planCritHab, planRouteConstraints } from './map-layers-land.js';
import { applyLayerPlan } from './layer-plan.js';
import { ensureLayerData } from './layer-data.js';
import { RASTER_PROBES, ensureRasterLut } from '../raster-probes.js';
import {
  planOsmTransmission, planOsmSubstationPoints, planOsmSubstationPolygons,
  planOsmPlantPolygons, planOsmPlants, planOsmGenerators, planPipelineLines, planPipelinePoints,
} from './map-layers-osm.js';
import {
  planHifldTransmission, planHifldSubstationPoints, planTribalLands, planBiaTribalLands,
  planHifldNatgasLines, planHifldNatgasPts, planNercRegions, planControlAreas,
  planOGFPlannedTransmission, planRetailTerritories,
} from './map-layers-hifld.js';
import { planWindResource, planSolarResource, planGeoResource, planGeoHydroPts, planBoemWindLeases } from './map-layers-renewable.js';
import { planEiaGenerators, planEiaBalancingAuthorities } from './map-layers-eia.js';
import {
  planPopDensity, planOsmDataCenters, planDcMoratoriumAreas, planDcMoratoriumPoints,
  addDcmHatchImages, wireOsmDataCenters, planGridOps, planGridOpsZones,
} from './map-layers-load.js';
import { planRailroads } from './map-layers-rail.js';
import { planWeccPaths, wireWeccPaths } from './map-layers-wecc.js';
import { planPetroleumPipelines } from './map-layers-petroleum.js';
import { planWestTEC } from './map-layers-westtec.js';
import {
  planWildfireHazard, planWildfireLiveAreas, planWildfireLivePoints, planSeismicHazard, planOdinOutages,
  planFemaNri, planNwsAlerts, planNexradRadar, planWeatherLive, planWildfireBoard, planWildfireAhead,
  planFireHistoryLines, planFireHistoryFires,
} from './map-layers-conditions.js';
import { planWildfireStretches, startWildfireStretches } from './wildfire-stretches.js';
import { startFireHistoryOutlines } from './fire-history-outlines.js';
import { planWildfireAheadLabels, startWildfireAheadLabels } from './wildfire-ahead-labels.js';
import { planMines } from './map-layers-mines.js';
import { startNexradRadar } from '../live/nexrad-radar.js';
import { addGridOpsImages } from '../grid-ops/grid-ops.js';
import { planCountries, planAdmin1, planUsStates, planUsCounties, planUsZcta } from './map-layers-admin.js';
import { addHighlightLayers } from '../highlights.js';

// >>> ADD-LAYER: add-all-layers
export function addAllLayers() {
  const map = state.map;
  if (!map) return;
  addDcmHatchImages(map);
  addGridOpsImages(map);
  applyLayerPlan(map, [
    // Bottom-most: the temperature mosaic is a full-coverage wash — anywhere higher
    // in the stack it would veil every polygon layer under it.
    ...planWeatherLive(),    // live raster — ~3-hourly GFS weather fields
    ...planPopDensity(),
    ...planSolarResource(),
    ...planWindResource(),
    ...planGeoResource(),
    ...planSeismicHazard(),   // raster — sits low so vector infra draws on top
    ...planWildfireHazard(),  // raster — sits low so vector infra draws on top
    ...planRouteConstraints(), // raster — Routing constraints

    ...planRetailTerritories(),
    ...planEiaBalancingAuthorities(),
    ...planControlAreas(),
    ...planNercRegions(),
    ...planGridOpsZones(),

    // Administrative reference boundaries: broadest first so more detailed
    // outlines draw on top. us-counties mounts on the shared county_boundaries
    // source ahead of planOdinOutages() below, so the live outage choropleth
    // paints over these plain outlines rather than under them.
    ...planCountries(),
    ...planAdmin1(),
    ...planUsStates(),
    ...planUsCounties(),
    ...planUsZcta(),

    ...planPadus(),
    ...planTribalLands(),
    ...planBiaTribalLands(),
    ...planCritHab(),
    ...planBoemWindLeases(),
    ...planDcMoratoriumAreas(),  // state/county moratorium fills — with the static context fills

    // Live-conditions fills sit above static context fills (land/regions):
    // "what's happening now" beats "what's always there".
    ...planFireHistoryFires(),   // past fire perimeters (development builds)
    ...planFemaNri(),            // FEMA NRI county risk choropleth — under the live outages
    ...planOdinOutages(),        // live county-outage choropleth
    ...planNwsAlerts(),          // live GeoJSON — weather alert polygons; above land fills, below infra vectors
    ...planWildfireAhead(),      // Near-term warning and watch areas (development builds)
    ...planWildfireLiveAreas(),  // live GeoJSON — smoke + perimeter POLYGONS; above NWS, below infra vectors
    ...planWildfireStretches(),  // the lines the Wildfire table names (development builds)
    ...planNexradRadar(),        // live raster — external IEM tiles; above all area polygons, below infra vectors

    ...planOsmSubstationPolygons(),
    ...planOsmPlantPolygons(),

    // Line stack: rail is context (bottom), pipelines mid, transmission is the
    // star of the map so it wins line-crossing overlaps (top).
    ...planRailroads(),

    ...planHifldNatgasLines(),
    ...planPetroleumPipelines(),
    ...planPipelineLines(),

    ...planHifldTransmission(),
    ...planOsmTransmission(),
    ...planOGFPlannedTransmission(),
    ...planWestTEC(),
    ...planFireHistoryLines(),  // stretches inside past fire perimeters, over their lines (development builds)

    ...planOsmSubstationPoints(),
    ...planHifldSubstationPoints(),

    // Point layers below draw above substation dots: gas points, generators,
    // data centers, mines — smaller/sparser markers stay clickable on top.
    ...planPipelinePoints(),
    ...planHifldNatgasPts(),
    ...planGeoHydroPts(),

    ...planOsmPlants(),
    ...planEiaGenerators(),
    ...planOsmGenerators(),
    ...planOsmDataCenters(),
    ...planDcMoratoriumPoints(), // city/town/township moratorium points, above the data centers

    ...planMines(),           // above lines + substations

    ...planWildfireAheadLabels(), // Near-term labels: under the flames, so a flame's name wins (development builds)
    ...planWildfireLivePoints(),  // hotspot heat/circles + incident POINTS — stay above infra like other markers
    ...planWildfireBoard(),       // Wildfire table flames (development builds)

    ...planWeccPaths(),   // path-number markers sit on top of infrastructure

    ...planGridOps(),     // EIA-930 BA bubbles + interchange arrows: an overview drawn over everything
  ]);
  startNexradRadar();
  startWildfireStretches();
  startFireHistoryOutlines();
  startWildfireAheadLabels();
  wireOsmDataCenters();
  wireWeccPaths();

  addHighlightLayers();

  for (const layer of LAYERS) {
    if (state.layerVisibility[layer.id]) {
      ensureLayerData(layer.id);
      if (RASTER_PROBES[layer.id]) ensureRasterLut(layer.id);
    }
  }
}
