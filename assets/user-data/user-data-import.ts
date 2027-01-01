// ─── File import (GeoJSON / KML / KMZ) ───────────────────────────────────────
// A .json that is a view file (view-file.ts) is applied as a view first.
// A file saved by My Data opens as drawings; what Draw refuses (mixed geometry) opens as a loaded file.
// Deps: togeojson, jszip, state, utils, user-data (addImportedLayer, commitUserData), view-file

import * as toGeoJSON from '@tmcw/togeojson';
import JSZip from 'jszip';
import { state } from '../state.js';
import { ensureGeoJsonFeatureUids } from '../utils/utils-uid.js';
import { commitUserData, addImportedLayer } from './user-data.js';
import { openViewFile } from './view-file.js';

export function handleFileOpen(file: File) {
  const ext = (file.name.split('.').pop() ?? '').toLowerCase();
  if (ext === 'geojson' || ext === 'json') {
    file.text().then((text: string) => {
      let json: unknown;
      let parseErr: unknown;
      try { json = JSON.parse(text); } catch (e) { parseErr = e; }
      if (openViewFile(json, file.name)) return;
      if (parseErr) throw parseErr;
      loadGeoJSON(json as GeoJSON.GeoJSON, file.name);
    })
      .catch(err => alert(`Could not import ${file.name}: ${(err as Error).message}`));
  } else if (ext === 'kml') {
    file.text().then((text: string) => loadKML(text, file.name))
      .catch(err => alert(`Could not import ${file.name}: ${(err as Error).message}`));
  } else if (ext === 'kmz') {
    loadKMZ(file);
  } else if (ext === 'csv') {
    import('./user-data-csv.js').then(m => m.handleCSV(file));
  }
}

// The first feature with an id keeps it, so opening the file again replaces its
// drawing; a later one with the same id gets a new id. Draw compares ids as text.
function openSavedFile(fc: GeoJSON.FeatureCollection, filename: string) {
  const seen = new Set<string>();
  const refused: GeoJSON.Feature[] = [];
  for (const f of fc.features) {
    const id = f.id ?? f.properties?.__uid;
    if (id != null && !seen.has(String(id))) {
      f.id = String(id);
      seen.add(f.id);
    } else {
      delete f.id;
      delete f.properties?.__uid;
    }
    try { state.draw!.add(f); } catch { refused.push(f); }
  }
  if (refused.length) addImportedLayer(filename, { type: 'FeatureCollection', features: refused });
  else commitUserData();
}

function loadGeoJSON(geojson: GeoJSON.GeoJSON & { _tmSource?: string }, filename: string) {
  if (geojson._tmSource === 'TransmissionMap' && geojson.type === 'FeatureCollection') {
    if (state.draw) openSavedFile(geojson, filename);
    return;
  }
  let fc: GeoJSON.FeatureCollection;
  if (geojson.type === 'Feature') {
    fc = { type: 'FeatureCollection', features: [geojson] };
  } else if (geojson.type === 'FeatureCollection') {
    fc = geojson;
  } else {
    return; // Ignore other GeoJSON types for now or handle them
  }
  ensureGeoJsonFeatureUids(fc, filename);
  addImportedLayer(filename, fc);
}

function loadKML(text: string, filename: string) {
  const dom = new DOMParser().parseFromString(text, 'text/xml');
  const geojson = toGeoJSON.kml(dom);
  ensureGeoJsonFeatureUids(geojson as unknown as GeoJSON.GeoJSON, filename);
  addImportedLayer(filename, geojson as GeoJSON.FeatureCollection);
}

function loadKMZ(file: File) {
  JSZip.loadAsync(file).then(zip => {
    const kmlEntry = zip.files['doc.kml'] ?? Object.values(zip.files).find(f => f.name.endsWith('.kml'));
    if (!kmlEntry) { alert('No KML found inside KMZ'); return; }
    kmlEntry.async('string').then(text => loadKML(text, file.name))
      .catch(err => alert(`Could not import ${file.name}: ${(err as Error).message}`));
  }).catch(err => alert(`Could not import ${file.name}: ${(err as Error).message}`));
}

