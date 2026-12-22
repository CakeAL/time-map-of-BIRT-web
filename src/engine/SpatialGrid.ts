import type { StationInfo } from '../core/types';

/** O(1) uniform grid spatial hash for zero-allocation station picking */
export class StationSpatialGrid {
  private readonly cellSize: number;
  private readonly cols: number;
  private readonly rows: number;
  private readonly buckets: Int32Array[];
  private readonly xs: Float32Array;
  private readonly ys: Float32Array;

  constructor(stations: StationInfo[], width: number, height: number, cellSize = 48) {
    this.cellSize = cellSize;
    this.cols = Math.max(1, Math.ceil(width / cellSize));
    this.rows = Math.max(1, Math.ceil(height / cellSize));
    this.xs = new Float32Array(stations.length);
    this.ys = new Float32Array(stations.length);

    const tmp: number[][] = Array.from({ length: this.cols * this.rows }, () => []);
    for (let i = 0; i < stations.length; i++) {
      const s = stations[i];
      this.xs[i] = s.x;
      this.ys[i] = s.y;
      const cx = Math.max(0, Math.min(this.cols - 1, Math.floor(s.x / cellSize)));
      const cy = Math.max(0, Math.min(this.rows - 1, Math.floor(s.y / cellSize)));
      tmp[cy * this.cols + cx].push(s.id);
    }
    this.buckets = tmp.map((arr) => Int32Array.from(arr));
  }

  findNearest(worldX: number, worldY: number, maxRadiusWorld: number): number {
    const minCx = Math.max(0, Math.floor((worldX - maxRadiusWorld) / this.cellSize));
    const maxCx = Math.min(this.cols - 1, Math.floor((worldX + maxRadiusWorld) / this.cellSize));
    const minCy = Math.max(0, Math.floor((worldY - maxRadiusWorld) / this.cellSize));
    const maxCy = Math.min(this.rows - 1, Math.floor((worldY + maxRadiusWorld) / this.cellSize));

    let bestId = -1;
    let bestDistSq = maxRadiusWorld * maxRadiusWorld;

    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOff = cy * this.cols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.buckets[rowOff + cx];
        for (let i = 0; i < bucket.length; i++) {
          const id = bucket[i];
          const dx = this.xs[id] - worldX;
          const dy = this.ys[id] - worldY;
          const d2 = dx * dx + dy * dy;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestId = id;
          }
        }
      }
    }
    return bestId;
  }
}
