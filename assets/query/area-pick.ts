// ─── Area pick: the ids of the drawn features in a shape ────────────────────
// Role: applies shape-pick.ts's relate() to every drawn piece of each layer and
//       combines the pieces per id: touching if any piece touches, inside only
//       if all pieces are inside. A layer that cannot be read, or whose ids a
//       selection refuses, is named in `failed`. No cap here.
//
// Deps: dataset-query.ts (drawnPieces), shape-pick.ts (relate), feature-id.ts
//       (featureId), src/registry/view-validate.ts (selectionIdsError).

import { selectionIdsError } from '../../src/registry/view-validate.js';
import { featureId, type FeatureId } from '../feature-id.js';
import { drawnPieces } from './dataset-query.js';
import { relate, type PickRule, type XY } from './shape-pick.js';

export interface PickResult { ids: Record<string, FeatureId[]>; total: number; failed: string[] }   // failed: layer ids not read

export async function pickInRings(rings: XY[][], rule: PickRule, layerIds: readonly string[]): Promise<PickResult> {
  const out: PickResult = { ids: {}, total: 0, failed: [] };
  const touching = rule === 'touching';
  for (const layerId of layerIds) {
    try {
      const pieces = await drawnPieces(layerId);
      if (!pieces.ok) { out.failed.push(layerId); continue; }
      const hit = new Map<FeatureId, boolean>();
      for (const f of pieces.result) {
        const id = featureId(layerId, f);
        // One touching piece settles "touching"; one piece outside settles "inside".
        if (id === undefined || hit.get(id) === touching) continue;
        hit.set(id, relate(rings, f.geometry)[touching ? 'touches' : 'inside']);
      }
      const ids = [...hit].filter(([, yes]) => yes).map(([id]) => id);
      if (!ids.length) continue;
      if (selectionIdsError(layerId, ids)) { out.failed.push(layerId); continue; }
      out.ids[layerId] = ids;
      out.total += ids.length;
    } catch {
      out.failed.push(layerId);
    }
  }
  return out;
}
