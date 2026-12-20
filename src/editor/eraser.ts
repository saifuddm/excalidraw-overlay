import { newElementWith } from "@excalidraw/excalidraw";
import type { ExcalidrawElement, ExcalidrawFreeDrawElement } from "@excalidraw/excalidraw/element/types";
import type { Point } from "../shared/protocol";

// The partial eraser's radius, in scene pixels: the scene is at zoom 1.
export const ERASER_RADIUS = 10;
// Strokes are resampled to points this far apart, so a cut lands where the
// eraser touched even between the points the pen recorded.
const STEP = 2;

interface Sample {
  x: number;
  y: number;
  pressure: number;
  // One of the points the pen recorded, not one added between them.
  recorded: boolean;
}

/** A stroke's points in scene coordinates, with its rotation applied. */
function samplesOf(element: ExcalidrawFreeDrawElement): Sample[] {
  const xs = element.points.map(([x]) => x);
  const ys = element.points.map(([, y]) => y);
  const cx = element.x + (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = element.y + (Math.min(...ys) + Math.max(...ys)) / 2;
  const cos = Math.cos(element.angle);
  const sin = Math.sin(element.angle);
  const scene = element.points.map(([px, py], i) => {
    const dx = element.x + px - cx;
    const dy = element.y + py - cy;
    return {
      x: cx + dx * cos - dy * sin,
      y: cy + dx * sin + dy * cos,
      pressure: element.pressures[i] ?? 0.5,
      recorded: true,
    };
  });
  const samples: Sample[] = scene.slice(0, 1);
  for (let i = 1; i < scene.length; i++) {
    const a = scene[i - 1];
    const b = scene[i];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / STEP));
    for (let s = 1; s <= steps; s++) {
      const t = s / steps;
      samples.push(
        s === steps
          ? b
          : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, pressure: a.pressure + (b.pressure - a.pressure) * t, recorded: false },
      );
    }
  }
  return samples;
}

/** Distance from p to the segment from a to b. */
function toSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = dx * dx + dy * dy;
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** One piece of a cut stroke, unrotated: its points already are where they show. */
function piece(element: ExcalidrawFreeDrawElement, samples: Sample[], id: string): ExcalidrawFreeDrawElement {
  // The recorded points and the ends of the cut: without pen pressure, the
  // stroke's width comes from its points' spacing, so added points would
  // thicken it.
  const run = samples.filter((sample, i) => sample.recorded || i === 0 || i === samples.length - 1);
  const { x, y } = run[0];
  const points = run.map((sample) => [sample.x - x, sample.y - y] as const);
  const xs = points.map(([px]) => px);
  const ys = points.map(([, py]) => py);
  const fields = {
    x,
    y,
    angle: 0,
    points,
    pressures: element.simulatePressure ? [] : run.map((sample) => sample.pressure),
    width: Math.max(...xs) - Math.min(...xs),
    height: Math.max(...ys) - Math.min(...ys),
    lastCommittedPoint: null,
  } as unknown as Partial<ExcalidrawFreeDrawElement>;
  if (id === element.id) return newElementWith(element, fields as never);
  return {
    ...element,
    ...fields,
    id,
    // Placed right after the stroke it came from when the scene renumbers it.
    index: null,
    boundElements: null,
    version: 1,
    versionNonce: Math.floor(Math.random() * 2 ** 31),
    updated: Date.now(),
  } as ExcalidrawFreeDrawElement;
}

/**
 * Cuts the parts of pen strokes the eraser touched as it moved from one
 * point to the next, splitting a stroke where the cut crosses it. Other
 * elements are left alone. Returns the new scene, or null when nothing changed.
 */
export function cutStrokes(elements: readonly ExcalidrawElement[], from: Point, to: Point, radius = ERASER_RADIUS) {
  let changed = false;
  const next: ExcalidrawElement[] = [];
  for (const element of elements) {
    next.push(element);
    if (element.type !== "freedraw" || element.isDeleted || element.locked || element.points.length === 0) continue;
    // The stroke's outline is about 4.25 stroke widths across.
    const reach = radius + element.strokeWidth * 2.125;
    const samples = samplesOf(element);
    const keep = samples.map((sample) => toSegment(sample, from, to) > reach);
    if (keep.every(Boolean)) continue;
    changed = true;
    const runs: Sample[][] = [];
    samples.forEach((sample, i) => {
      if (!keep[i]) return;
      if (i > 0 && keep[i - 1]) runs.at(-1)!.push(sample);
      else runs.push([sample]);
    });
    // A lone point would draw a dot the eraser just went over.
    const pieces = runs.filter((run) => run.length > 1);
    next.pop();
    if (pieces.length === 0) {
      next.push(newElementWith(element, { isDeleted: true }));
      continue;
    }
    // The first piece keeps the stroke's id, so its annotation keeps it.
    pieces.forEach((run, i) => next.push(piece(element, run, i === 0 ? element.id : crypto.randomUUID())));
  }
  return changed ? next : null;
}
