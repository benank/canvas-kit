/** Hold the pen still at the end of a stroke and it snaps to a clean shape. */

export type Point = [number, number, number];

/** How long the pen must sit still (ms) before lifting to trigger a snap. */
export const QUICKSHAPE_HOLD_MS = 150;

/** Client-pixel wiggle allowed while "holding still" (hand-held pencil jitter
 * on glass easily exceeds a few px even when the user feels perfectly still). */
export const QUICKSHAPE_JITTER_PX = 10;

const shapeSampleLine = (a: [number, number], b: [number, number], n: number): Point[] => {
	const pts: Point[] = [];
	for (let i = 0; i <= n; i++) {
		const t = i / n;
		pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, 0.5]);
	}
	return pts;
};

/** Uniform arc-length resample of a closed loop (the closing segment counts). */
function resampleClosed(pts: Point[], n: number): [number, number][] {
	const src: [number, number][] = pts.map((p) => [p[0], p[1]]);
	src.push([pts[0][0], pts[0][1]]);
	const cum = [0];
	for (let i = 1; i < src.length; i++) {
		cum.push(cum[i - 1] + Math.hypot(src[i][0] - src[i - 1][0], src[i][1] - src[i - 1][1]));
	}
	const total = cum[cum.length - 1];
	const out: [number, number][] = [];
	let j = 0;
	for (let i = 0; i < n; i++) {
		const d = (i / n) * total;
		while (j < src.length - 2 && cum[j + 1] < d) j++;
		const t = (d - cum[j]) / Math.max(1e-9, cum[j + 1] - cum[j]);
		out.push([
			src[j][0] + (src[j + 1][0] - src[j][0]) * t,
			src[j][1] + (src[j + 1][1] - src[j][1]) * t,
		]);
	}
	return out;
}

/**
 * Count sharp turning-angle peaks (physical corners) on the resampled loop.
 * When exactly three, and their vertex polygon covers about the same area as
 * the stroke (a circle with three noise spikes triangulates to only ~0.4 of
 * its area), also return the triangle's corners in stroke order.
 */
function strokeCorners(pts: Point[], area: number): { count: number; tri: [number, number][] | null } {
	const N = 128;
	const K = 5; // turning measured over ±K samples; a circle's base turn at
	// this window is 2π·2K/N ≈ 0.49 rad, safely under the 0.7 corner threshold
	const rs = resampleClosed(pts, N);
	const turn: number[] = new Array<number>(N);
	for (let i = 0; i < N; i++) {
		const p0 = rs[(i - K + N) % N];
		const p1 = rs[i];
		const p2 = rs[(i + K) % N];
		const a1 = Math.atan2(p1[1] - p0[1], p1[0] - p0[0]);
		const a2 = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]);
		let d = a2 - a1;
		while (d > Math.PI) d -= 2 * Math.PI;
		while (d < -Math.PI) d += 2 * Math.PI;
		turn[i] = Math.abs(d);
	}
	// Greedy peak pick with non-max suppression: strongest corners first, each
	// suppressing an N/8 neighborhood so one physical corner counts once.
	const byStrength = [...turn.keys()].sort((x, y) => turn[y] - turn[x]);
	const picked: number[] = [];
	const MINSEP = N / 8;
	for (const i of byStrength) {
		if (turn[i] < 0.7) break;
		const clear = picked.every((p) => {
			const d = Math.abs(p - i);
			return Math.min(d, N - d) > MINSEP;
		});
		if (clear) picked.push(i);
	}
	if (picked.length !== 3) return { count: picked.length, tri: null };
	picked.sort((x, y) => x - y);
	const tri = picked.map((i) => rs[i]);
	let area2 = 0;
	for (let i = 0; i < 3; i++) {
		const [x1, y1] = tri[i];
		const [x2, y2] = tri[(i + 1) % 3];
		area2 += x1 * y2 - x2 * y1;
	}
	const triArea = Math.abs(area2) / 2;
	if (triArea < 0.72 * area || triArea > 1.35 * area) return { count: 3, tri: null };
	return { count: 3, tri };
}

/**
 * Classify a freehand stroke as a clean line, triangle, ellipse, or rectangle
 * and return replacement points, or null when it doesn't confidently match any
 * shape. Rotation-aware: tilted shapes snap at their drawn angle.
 */
export function quickShapeFor(raw: Point[]): { pts: Point[]; closed: boolean } | null {
	if (raw.length < 8) return null;
	// Drop the dwell tail: points bunched where the pen sat still would skew fits.
	const pts = raw.slice();
	while (
		pts.length > 8 &&
		Math.hypot(
			pts[pts.length - 1][0] - pts[pts.length - 2][0],
			pts[pts.length - 1][1] - pts[pts.length - 2][1]
		) < 0.5
	) {
		pts.pop();
	}
	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const [x, y] of pts) {
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
	}
	const w = maxX - minX;
	const h = maxY - minY;
	if (Math.hypot(w, h) < 24) return null; // too small to mean anything

	let pathLen = 0;
	for (let i = 1; i < pts.length; i++) {
		pathLen += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
	}
	if (pathLen <= 0) return null;
	const [sx, sy] = pts[0];
	const [ex, ey] = pts[pts.length - 1];
	const chord = Math.hypot(ex - sx, ey - sy);

	// --- line: barely any detour, every point near the start→end chord ---
	if (chord / pathLen > 0.9) {
		let maxDev = 0;
		for (const [x, y] of pts) {
			// perpendicular distance to the chord
			const d = Math.abs((ey - sy) * x - (ex - sx) * y + ex * sy - ey * sx) / chord;
			if (d > maxDev) maxDev = d;
		}
		if (maxDev / chord < 0.08) {
			return { pts: shapeSampleLine([sx, sy], [ex, ey], 16), closed: false };
		}
		return null;
	}

	// --- closed loop? (came back near the start) ---
	if (chord > 0.25 * pathLen) return null;

	// Enclosed area (shoelace) — orientation-independent.
	let area2 = 0;
	for (let i = 0; i < pts.length; i++) {
		const [x1, y1] = pts[i];
		const [x2, y2] = pts[(i + 1) % pts.length];
		area2 += x1 * y2 - x2 * y1;
	}
	const area = Math.abs(area2) / 2;

	// --- triangle: three sharp corners joined by straight-ish sides ---
	const { count: cornerPeaks, tri } = strokeCorners(pts, area);
	if (cornerPeaks >= 5) return null; // pentagon+ — leave it freehand
	if (tri) {
		const n = 16;
		return {
			pts: [
				...shapeSampleLine(tri[0], tri[1], n).slice(0, -1),
				...shapeSampleLine(tri[1], tri[2], n).slice(0, -1),
				...shapeSampleLine(tri[2], tri[0], n).slice(0, -1),
			],
			closed: true,
		};
	}

	// Find the MINIMUM-AREA rotated bounding box (brute force over 2° steps —
	// cheap, and rotation-aware so a tilted rectangle still reads as one).
	// Against its own min box, a rectangle covers ≈1 of the area and an ellipse
	// covers π/4 ≈ 0.785, at any tilt. The axis-aligned box misses tilted rects
	// (a 10° tilt already drops them to ~0.73, straight into ellipse range).
	let bestArea = Infinity;
	let bestTheta = 0;
	let bU = 0, bV = 0, bMinU = 0, bMinV = 0; // half extents + mins in best frame
	for (let deg = 0; deg < 90; deg += 2) {
		const t = (deg * Math.PI) / 180;
		const c = Math.cos(t);
		const s = Math.sin(t);
		let mnU = Infinity, mxU = -Infinity, mnV = Infinity, mxV = -Infinity;
		for (const [x, y] of pts) {
			const u = x * c + y * s;
			const v = -x * s + y * c;
			if (u < mnU) mnU = u;
			if (u > mxU) mxU = u;
			if (v < mnV) mnV = v;
			if (v > mxV) mxV = v;
		}
		const boxArea = (mxU - mnU) * (mxV - mnV);
		if (boxArea < bestArea) {
			bestArea = boxArea;
			bestTheta = t;
			bU = (mxU - mnU) / 2;
			bV = (mxV - mnV) / 2;
			bMinU = mnU;
			bMinV = mnV;
		}
	}
	if (bestArea <= 0) return null;
	const areaRatio = area / bestArea;
	const cos = Math.cos(bestTheta);
	const sin = Math.sin(bestTheta);
	// box center in the rotated frame → world
	const cu = bMinU + bU;
	const cv = bMinV + bV;
	const toWorld = (u: number, v: number): [number, number] => [
		u * cos - v * sin,
		u * sin + v * cos,
	];

	if (areaRatio < 0.62) return null; // too hollow to be a rect OR an ellipse

	// Radial spread in the box frame: an ellipse's points sit at a ~constant
	// normalized radius (spread ≈ 0.01–0.05 even drawn sloppily); a rectangle's
	// corners spike to ~1.41 while its edge midpoints sit at 1 (spread ≈ 0.1).
	// Blobs/beans scatter far wider. This breaks the tie in the ambiguous
	// area-ratio band where sloppy rects and ellipses overlap.
	const a = Math.max(1e-6, bU);
	const b = Math.max(1e-6, bV);
	const rr = pts.map(([x, y]) => {
		const u = x * cos + y * sin;
		const v = -x * sin + y * cos;
		return Math.hypot((u - cu) / a, (v - cv) / b);
	});
	let mean = 0;
	for (const r of rr) mean += r;
	mean /= rr.length;
	let variance = 0;
	for (const r of rr) variance += (r - mean) * (r - mean);
	const spread = Math.sqrt(variance / rr.length) / mean;

	// Edge hug: mean distance (normalized box units) from each point to the
	// nearest box edge. A rectangle's points ride the edges the whole way
	// (≈0.02 even drawn sloppily); an ellipse pulls away from them between the
	// four axis touch-points (ideal circle ≈ 0.10). Unlike corner-occupancy
	// counting, one wobbly bulge can't flip the verdict — the whole stroke votes.
	let edgeGap = 0;
	for (const [x, y] of pts) {
		const nu = Math.abs((x * cos + y * sin - cu) / a);
		const nv = Math.abs((-x * sin + y * cos - cv) / b);
		edgeGap += 1 - Math.min(1, Math.max(nu, nv));
	}
	edgeGap /= pts.length;

	const isEllipse =
		cornerPeaks < 4 && spread < 0.12 && edgeGap > 0.065 && areaRatio < 0.88;
	const isRect = !isEllipse && edgeGap < 0.055 && areaRatio > 0.72;

	if (isRect) {
		// rectangle: snap to the min-area box (keeps the drawn tilt)
		const n = 12;
		const c1 = toWorld(bMinU, bMinV);
		const c2 = toWorld(bMinU + 2 * bU, bMinV);
		const c3 = toWorld(bMinU + 2 * bU, bMinV + 2 * bV);
		const c4 = toWorld(bMinU, bMinV + 2 * bV);
		// Drop each edge's duplicated endpoint (next edge starts there) and the
		// final point (Z closes back to the start; a zero-length closing segment
		// would spoil the miter at the first corner).
		return {
			pts: [
				...shapeSampleLine(c1, c2, n).slice(0, -1),
				...shapeSampleLine(c2, c3, n).slice(0, -1),
				...shapeSampleLine(c3, c4, n).slice(0, -1),
				...shapeSampleLine(c4, c1, n).slice(0, -1),
			],
			closed: true,
		};
	}

	if (isEllipse) {
		const out: Point[] = [];
		for (let i = 0; i < 64; i++) {
			const t = (i / 64) * Math.PI * 2;
			const [x, y] = toWorld(cu + a * Math.cos(t), cv + b * Math.sin(t));
			out.push([x, y, 0.5]);
		}
		return { pts: out, closed: true };
	}
	return null;
}
