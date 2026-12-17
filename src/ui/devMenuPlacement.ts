export interface DevMenuPoint {
  x: number;
  y: number;
}

export interface DevMenuRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface DevMenuCircle {
  x: number;
  y: number;
  radius: number;
}

export interface DevMenuPlacementInput {
  preferred: DevMenuPoint;
  viewport: { width: number; height: number };
  size: { width: number; height: number };
  circles: readonly DevMenuCircle[];
  blockers: readonly DevMenuRect[];
  margin?: number;
  step?: number;
}

function positions(min: number, max: number, preferred: number, step: number): number[] {
  const values = new Set<number>([preferred, min, max]);
  for (let value = min; value <= max; value += step) values.add(value);
  return [...values].filter((value) => value >= min && value <= max);
}

function overlapsCircle(
  left: number,
  top: number,
  width: number,
  height: number,
  circle: DevMenuCircle,
  margin: number,
): boolean {
  const dx = Math.max(left - circle.x, 0, circle.x - (left + width));
  const dy = Math.max(top - circle.y, 0, circle.y - (top + height));
  const radius = circle.radius + margin;
  return dx * dx + dy * dy < radius * radius;
}

function overlapsRect(left: number, top: number, width: number, height: number, rect: DevMenuRect, margin: number): boolean {
  return (
    left < rect.right + margin &&
    left + width > rect.left - margin &&
    top < rect.bottom + margin &&
    top + height > rect.top - margin
  );
}

export function findDevMenuPlacement(input: DevMenuPlacementInput): DevMenuPoint | null {
  const margin = input.margin ?? 8;
  const step = Math.max(1, input.step ?? 8);
  const minLeft = margin;
  const minTop = Math.max(margin, input.preferred.y);
  const maxLeft = input.viewport.width - input.size.width - margin;
  const maxTop = input.viewport.height - input.size.height - margin;
  if (maxLeft < minLeft || maxTop < minTop) return null;

  const lefts = positions(minLeft, maxLeft, input.preferred.x, step);
  const tops = positions(minTop, maxTop, input.preferred.y, step);
  let best: DevMenuPoint | null = null;
  let bestCost = Number.POSITIVE_INFINITY;

  for (const y of tops) {
    for (const x of lefts) {
      if (input.circles.some((circle) => overlapsCircle(x, y, input.size.width, input.size.height, circle, margin))) {
        continue;
      }
      if (input.blockers.some((rect) => overlapsRect(x, y, input.size.width, input.size.height, rect, margin))) {
        continue;
      }
      const cost = Math.abs(x - input.preferred.x) + Math.abs(y - input.preferred.y) * 2;
      if (cost < bestCost) {
        best = { x, y };
        bestCost = cost;
      }
    }
  }
  return best;
}
