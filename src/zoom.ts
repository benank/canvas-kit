import { BBox, CanvasLike } from "./canvas";
import { Patches } from "./patch";

/** Zoom is log2(scale). Obsidian allows -4..1 (0.06x to 2x). */
const NATIVE_MIN = -4;
const NATIVE_MAX = 1;
export const MIN_ZOOM = -6; // 0.016x
export const MAX_ZOOM = 5; // 32x

export const clampZoom = (zoom: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));

type Clamp = (value: number, min: number, max: number) => number;

/** "Zoom to selection" also clamps with (-4, 1), but there the value is a scale. */
let fittingScaleLimit: number | null = null;

/**
 * Lift the zoom limits. They are literals inside the canvas render loop, so the
 * only seam is `Math.clamp`, a helper Obsidian adds. Exactly three calls in the
 * app pass (-4, 1), all of them canvas zoom.
 */
export function patchZoomLimits(patches: Patches) {
	const math = Math as unknown as { clamp?: Clamp };
	if (typeof math.clamp !== "function") return;
	patches.wrap(math as { clamp: Clamp }, "clamp", (original) => (value, min, max) => {
		if (min !== NATIVE_MIN || max !== NATIVE_MAX) return original(value, min, max);
		if (fittingScaleLimit !== null) return original(value, min, fittingScaleLimit);
		return original(value, MIN_ZOOM, MAX_ZOOM);
	});
}

const fitsAGroup = (canvas: CanvasLike, b: BBox) =>
	(canvas.getIntersectingNodes?.(b) ?? []).some(
		(n) =>
			n.getData?.().type === "group" &&
			n.x === b.minX && n.y === b.minY && n.x! + n.width! === b.maxX && n.y! + n.height! === b.maxY
	);

/** Per canvas class: keep "zoom to fit" native, and the dot grid light when far out. */
export function patchZoomHelpers(patches: Patches, canvas: CanvasLike) {
	const proto = Object.getPrototypeOf(canvas) as CanvasLike;
	patches.wrap(proto, "zoomToBbox", (original) => function (this: CanvasLike, bbox: BBox) {
		// Cards still stop at 100%; a small frame may fill the screen.
		fittingScaleLimit = fitsAGroup(this, bbox) ? 2 ** MAX_ZOOM : NATIVE_MAX;
		try {
			original!.call(this, bbox);
		} finally {
			fittingScaleLimit = null;
		}
	});

	const spacing = Object.getOwnPropertyDescriptor(proto, "gridSpacing");
	if (spacing?.get && spacing.configurable) {
		const native = spacing.get;
		Object.defineProperty(proto, "gridSpacing", {
			...spacing,
			get(this: CanvasLike) {
				const zoom = this.zoom ?? 0;
				if (zoom < -5) return 640;
				if (zoom < -4.2) return 320;
				return native.call(this) as number;
			},
		});
		patches.add(() => Object.defineProperty(proto, "gridSpacing", spacing));
	}
}
