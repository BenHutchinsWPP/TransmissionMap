// ─── My Data store: the `tm-user-data` payload and its save lifecycle ─────────
// No DOM, no map: storage arrives as a `getItem`/`setItem` adapter, so tests
// run it over an in-memory Map. user-data.ts builds the one production store
// over window.localStorage.
// Payload shape: { v: 2, userLayers: [{filename, geojson, color, visible}], drawnFeatures }.
// `v: 2` marks a page that takes over other tabs' saves. `load()` reads a payload
// without it (saved by an older page) alike; in `sync()` such a payload adds and
// changes, and removes nothing, since the older page may never have seen the rest.
// `parsePayload` is a trust boundary: bad JSON yields an empty payload, and a
// malformed layer entry is skipped (console.warn) while the rest load.
// Lifecycle: a save before `load()` has read the stored payload is held back,
// so it cannot overwrite data not yet read; `load()` hands the payload to its
// restore callback, then flushes a held-back save once, from a fresh snapshot,
// so the stored data and the earlier edits are written together. A failed read
// still flushes. A failed write goes to `onError`.
// Also keeps the last-known drawn features: a snapshot without drawings (the
// lazy draw chunk not loaded yet) saves these instead of wiping them.
// `sync()` takes over what another tab saved: it reads the payload again and,
// when the text is not the one this tab last read or wrote, hands it over with
// the drawings as they were before. It never writes, and does nothing before
// `load()`. A half that cannot be read counts as unchanged. While this tab's
// last save failed, it also hands over the layers of the earlier text, so the
// caller can tell an edit that was never stored and keep it.
// Deps: none.

export interface StoredLayer {
  filename: string;
  geojson: GeoJSON.FeatureCollection;
  color?: string;
  visible: boolean;
}

export interface UserDataPayload {
  layers: StoredLayer[];
  drawn: GeoJSON.FeatureCollection;
}

const emptyFC = (): GeoJSON.FeatureCollection => ({ type: 'FeatureCollection', features: [] });

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFeatureCollection(v: unknown): v is GeoJSON.FeatureCollection {
  return isObject(v) && v.type === 'FeatureCollection' && Array.isArray(v.features);
}

function parseLayer(l: unknown): StoredLayer | null {
  if (!isObject(l) || typeof l.filename !== 'string' || !isFeatureCollection(l.geojson)) return null;
  if (l.color !== undefined && typeof l.color !== 'string') return null;
  if (l.visible !== undefined && typeof l.visible !== 'boolean') return null;
  return {
    filename: l.filename,
    geojson: l.geojson,
    color: l.color,
    visible: l.visible ?? true,
  };
}

// `marked` is false without `v: 2`. `allLayers` is false when the stored list is
// missing or an entry was skipped; `drawn` is null when there is no readable
// FeatureCollection.
function readPayload(raw: string | null): { marked: boolean; layers: StoredLayer[]; allLayers: boolean; drawn: GeoJSON.FeatureCollection | null } {
  const nothing = { marked: false, layers: [], allLayers: false, drawn: null };
  if (!raw) return nothing;
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch (e: unknown) {
    console.warn('[TransmissionMap] user data parse failed:', (e as Error).message);
    return nothing;
  }
  if (!isObject(payload)) {
    console.warn('[TransmissionMap] user data payload is not an object; ignored');
    return nothing;
  }

  const layers: StoredLayer[] = [];
  let allLayers = false;
  if (Array.isArray(payload.userLayers)) {
    allLayers = true;
    for (const l of payload.userLayers) {
      const layer = parseLayer(l);
      if (layer) { layers.push(layer); continue; }
      allLayers = false;
      console.warn('[TransmissionMap] skipped a malformed stored layer:', l);
    }
  } else if (payload.userLayers != null) {
    console.warn('[TransmissionMap] stored userLayers is not an array; ignored');
  }

  let drawn: GeoJSON.FeatureCollection | null = null;
  if (isFeatureCollection(payload.drawnFeatures)) drawn = payload.drawnFeatures;
  else if (payload.drawnFeatures !== undefined) {
    console.warn('[TransmissionMap] stored drawnFeatures is not a FeatureCollection; ignored');
  }
  return { marked: payload.v === 2, layers, allLayers, drawn };
}

export function parsePayload(raw: string | null): UserDataPayload {
  const { layers, drawn } = readPayload(raw);
  return { layers, drawn: drawn ?? emptyFC() };
}

export function serializePayload(layers: readonly StoredLayer[], drawn: GeoJSON.FeatureCollection): string {
  return JSON.stringify({
    v: 2,
    userLayers: layers.map(l => ({
      filename: l.filename,
      geojson:  l.geojson,
      color:    l.color,
      visible:  l.visible,
    })),
    drawnFeatures: drawn,
  });
}

// `now`, then the features of `before` whose id it lacks.
function withMissing(now: GeoJSON.FeatureCollection, before: GeoJSON.FeatureCollection): GeoJSON.FeatureCollection {
  const ids = new Set(now.features.map(f => String(f?.id)));
  return { ...now, features: [...now.features, ...before.features.filter(f => !ids.has(String(f?.id)))] };
}

export const STORAGE_KEY = 'tm-user-data';

// What a save writes; `drawn: null` means drawings are not loaded yet.
export interface UserDataSnapshot {
  layers: readonly StoredLayer[];
  drawn: GeoJSON.FeatureCollection | null;
}

export type ApplySync = (
  now: UserDataPayload, before: GeoJSON.FeatureCollection, allLayers: boolean, saved: StoredLayer[] | null,
) => void;

export interface UserDataStore {
  // Reads the stored payload (once read, saves write through), hands it to
  // `restore`, then flushes a save held back before the read.
  load(restore: (payload: UserDataPayload) => void): void;
  // Writes the current snapshot, or holds it back until `load()` has run.
  // False only when the write threw; a held-back save is true.
  save(): boolean;
  // Takes over another tab's save: when the stored text is not the one this tab
  // last read or wrote, calls `apply` with it. `before` is the drawings as last
  // read or saved. `allLayers` false: `now.layers` may lack some, remove none.
  // `saved` is null after a good save. After a failed one it is the layers as
  // last read or saved: a layer here that is not among them is an unsaved edit.
  sync(apply: ApplySync): void;
  // The last-known drawn features (stored, or from the latest good save).
  drawn(): GeoJSON.FeatureCollection;
}

export function createUserDataStore(
  storage: Pick<Storage, 'getItem' | 'setItem'>,
  snapshot: () => UserDataSnapshot,
  onError: (e: unknown) => void = () => {},
): UserDataStore {
  let read = false;
  let pending = false;
  let drawn = emptyFC();
  let last: string | null = null;   // the stored text as this tab last read or wrote it
  let failed = false;               // the last save threw

  function save(): boolean {
    if (!read) { pending = true; return true; }
    try {
      const snap = snapshot();
      const nowDrawn = snap.drawn ?? drawn;
      const text = serializePayload(snap.layers, nowDrawn);
      storage.setItem(STORAGE_KEY, text);
      last = text;
      drawn = nowDrawn;
      failed = false;
    } catch (e: unknown) {
      failed = true;
      console.warn('[TransmissionMap] saveUserData failed:', (e as Error).message);
      onError(e);
      return false;
    }
    return true;
  }

  function load(restore: (payload: UserDataPayload) => void) {
    read = true;
    const held = pending;
    pending = false;
    let raw: string | null = null;
    let ok = true;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (e: unknown) {
      console.warn('[TransmissionMap] loadUserData read failed:', (e as Error).message);
      ok = false;
    }
    if (ok) {
      last = raw;
      const payload = parsePayload(raw);
      drawn = payload.drawn;
      restore(payload);
    }
    if (held) save();
  }

  function sync(apply: ApplySync) {
    if (!read) return;
    let raw: string | null;
    try {
      raw = storage.getItem(STORAGE_KEY);
    } catch (e: unknown) {
      console.warn('[TransmissionMap] user data sync read failed:', (e as Error).message);
      return;
    }
    if (raw === last) return;
    const saved = failed ? readPayload(last).layers : null;
    last = raw;
    const now = readPayload(raw);
    const before = drawn;
    drawn = now.drawn ?? before;
    if (!now.marked) drawn = withMissing(drawn, before);
    apply({ layers: now.layers, drawn }, before, now.marked && now.allLayers, saved);
  }

  return { load, save, sync, drawn: () => drawn };
}
