import fs from 'node:fs';
import { PNG } from 'pngjs';

/**
 * Tile-based pixel diff. Cheap, deterministic, no external service.
 * Both images must share dimensions; otherwise the caller resizes or reports BLOCKED.
 */
export function diffPng(aPath, bPath, tile = 24) {
  const a = PNG.sync.read(fs.readFileSync(aPath));
  const b = PNG.sync.read(fs.readFileSync(bPath));
  if (a.width !== b.width || a.height !== b.height) {
    return { comparable: false, reason: `размеры не совпадают: ${a.width}×${a.height} vs ${b.width}×${b.height}`, changed_tiles_pct: 0 };
  }
  const cols = Math.ceil(a.width / tile);
  const rows = Math.ceil(a.height / tile);
  let changed = 0;
  let totalTiles = 0;
  let changedPixels = 0;
  for (let ty = 0; ty < rows; ty++) {
    for (let tx = 0; tx < cols; tx++) {
      totalTiles++;
      let tileChanged = 0;
      let pixels = 0;
      for (let y = ty * tile; y < Math.min((ty + 1) * tile, a.height); y++) {
        for (let x = tx * tile; x < Math.min((tx + 1) * tile, a.width); x++) {
          const i = (y * a.width + x) * 4;
          const dr = Math.abs(a.data[i] - b.data[i]);
          const dg = Math.abs(a.data[i + 1] - b.data[i + 1]);
          const db = Math.abs(a.data[i + 2] - b.data[i + 2]);
          pixels++;
          if (dr + dg + db > 30) tileChanged++;
        }
      }
      if (pixels && tileChanged / pixels > 0.02) { changed++; changedPixels += tileChanged; }
    }
  }
  return {
    comparable: true,
    width: a.width,
    height: a.height,
    changed_tiles_pct: totalTiles ? Number(((changed / totalTiles) * 100).toFixed(2)) : 0,
    changed_pixels: changedPixels,
  };
}

export function diffPercent(aPath, bPath) {
  const d = diffPng(aPath, bPath);
  return d.comparable ? d.changed_tiles_pct : null;
}
