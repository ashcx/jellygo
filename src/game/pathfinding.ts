import type { BuildingEntity, Point2D, WallSegment, WaypointNode } from './types';

/** Exact port of package_7/class_259.method_452 segment-segment intersection. */
export function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const abx = bx - ax;
  const aby = by - ay;
  const cdx = dx - cx;
  const cdy = dy - cy;
  const denom = abx * cdy - cdx * aby;
  if (denom === 0) {
    return false;
  }
  const t = (-aby * (ax - cx) + abx * (ay - cy)) / denom;
  const u = (cdx * (ay - cy) - cdy * (ax - cx)) / denom;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

export function dist2D(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

export function buildingStrength(b: BuildingEntity, secs = 5): number {
  const prod = b.baseProduction + b.bonusProduction;
  const def = b.baseDefense + b.bonusDefense;
  const base = b.owner === 'neutral' ? b.n : Math.min(b.capacity, b.n + prod * secs);
  return base * def;
}

/** Floyd-Warshall waypoint pathfinder matching package_11/class_170.as. */
export class PathFinder {
  private readonly walls: WallSegment[];
  private readonly nodes: WaypointNode[] = [];
  private readonly nodeIndex = new Map<string, number>();
  private readonly distMatrix: number[][] = [];
  private readonly nextMatrix: number[][] = [];
  private readonly centrality: number[] = [];
  public readonly hasWalls: boolean;

  constructor(buildings: BuildingEntity[], waypoints: Point2D[], walls: WallSegment[]) {
    this.walls = walls;
    this.hasWalls = walls.length > 0;

    for (const b of buildings) {
      this.nodeIndex.set(b.id, this.nodes.length);
      this.nodes.push({ id: b.id, x: b.x, y: b.y, isBuilding: true });
    }
    for (let i = 0; i < waypoints.length; i++) {
      const wp = waypoints[i];
      const id = `wp_${i}`;
      this.nodeIndex.set(id, this.nodes.length);
      this.nodes.push({ id, x: wp.x, y: wp.y, isBuilding: false });
    }

    this.computeCentrality();
    if (this.hasWalls) {
      this.buildGraph();
    }
  }

  private computeCentrality(): void {
    const n = this.nodes.length;
    for (let i = 0; i < n; i++) {
      let sum = 0;
      for (let j = 0; j < n; j++) {
        if (i === j) continue;
        const a = this.nodes[i];
        const b = this.nodes[j];
        sum += this.isLineClear(a.x, a.y, b.x, b.y) ? dist2D(a.x, a.y, b.x, b.y) : 100000;
      }
      this.centrality[i] = sum;
    }
  }

  public centralitySum(nodeId: string): number {
    const i = this.nodeIndex.get(nodeId);
    return i === undefined ? 0 : this.centrality[i];
  }

  public sortByCentrality(list: BuildingEntity[], descending = false): BuildingEntity[] {
    const sign = descending ? -1 : 1;
    return [...list].sort((a, b) => sign * (this.centralitySum(a.id) - this.centralitySum(b.id)));
  }

  public isLineClear(ax: number, ay: number, bx: number, by: number): boolean {
    if (!this.hasWalls) {
      return true;
    }
    for (const w of this.walls) {
      if (segmentsIntersect(ax, ay, bx, by, w.x1, w.y1, w.x2, w.y2)) {
        return false;
      }
    }
    return true;
  }

  private buildGraph(): void {
    const n = this.nodes.length;
    const INF = 1e9;
    for (let i = 0; i < n; i++) {
      this.distMatrix[i] = new Array<number>(n).fill(INF);
      this.nextMatrix[i] = new Array<number>(n).fill(-1);
      this.distMatrix[i][i] = 0;
    }

    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = this.nodes[i];
        const b = this.nodes[j];
        if (this.isLineClear(a.x, a.y, b.x, b.y)) {
          const d = dist2D(a.x, a.y, b.x, b.y);
          this.distMatrix[i][j] = d;
          this.distMatrix[j][i] = d;
          this.nextMatrix[i][j] = j;
          this.nextMatrix[j][i] = i;
        }
      }
    }

    for (let k = 0; k < n; k++) {
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          const ik = this.distMatrix[i][k];
          const kj = this.distMatrix[k][j];
          if (ik + kj < this.distMatrix[i][j]) {
            this.distMatrix[i][j] = ik + kj;
            this.nextMatrix[i][j] = this.nextMatrix[i][k];
          }
        }
      }
    }
  }

  public getDistance(from: BuildingEntity, to: BuildingEntity): number {
    return this.getDistanceByNodeId(from.id, to.id);
  }

  public getDistanceByNodeId(fromId: string, toId: string): number {
    const i = this.nodeIndex.get(fromId);
    const j = this.nodeIndex.get(toId);
    if (i === undefined || j === undefined) {
      return 0;
    }
    const a = this.nodes[i];
    const b = this.nodes[j];
    if (!this.hasWalls) {
      return dist2D(a.x, a.y, b.x, b.y);
    }
    const d = this.distMatrix[i][j];
    return d >= 1e8 ? dist2D(a.x, a.y, b.x, b.y) : d;
  }

  /** Returns intermediate path nodes (excluding source and final destination). */
  public getWaypoints(from: BuildingEntity, to: BuildingEntity): WaypointNode[] {
    if (!this.hasWalls || this.isLineClear(from.x, from.y, to.x, to.y)) {
      return [];
    }
    const i = this.nodeIndex.get(from.id);
    const j = this.nodeIndex.get(to.id);
    if (i === undefined || j === undefined || this.nextMatrix[i]?.[j] === -1) {
      return [];
    }
    const result: WaypointNode[] = [];
    let cur = i;
    let guard = 0;
    while (cur !== j && guard++ < this.nodes.length + 2) {
      cur = this.nextMatrix[cur][j];
      if (cur === -1 || cur === j) {
        break;
      }
      result.push(this.nodes[cur]);
    }
    return result;
  }
}
