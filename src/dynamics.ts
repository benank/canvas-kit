import { Point2 } from "./canvas";
import { Brush } from "./ink";

/** Turning raw Pencil readings into line width and a steadier path. */

/** An Apple Pencil's pressure is a share of the hardest press it can measure.
 *  Ordinary writing is around a quarter of that, and a firm line about half. */
const FIRM = 0.5;

/** Pencil width as a share of the brush size, from pressure (0..1) and altitude
 *  (radians; upright is PI/2). Laid flat, the pencil shades with its side. */
export function pencilWidth(pressure: number, altitude: number): number {
	const press = Math.pow(Math.min(1, Math.max(0, pressure) / FIRM), 0.9);
	const flat = Math.min(1, Math.max(0, (0.8 - altitude) / 0.4));
	return (0.14 + 0.86 * press) * (1 + 3.5 * flat * flat);
}

export function brushWidth(brush: Brush, e: PointerEvent): number {
	if (brush !== "pencil") return 1;
	if (e.pointerType !== "pen") return 0.6;
	return pencilWidth(e.pressure, altitudeOf(e));
}

export function altitudeOf(e: PointerEvent): number {
	const direct = (e as { altitudeAngle?: number }).altitudeAngle;
	if (typeof direct === "number") return direct;
	const tx = Math.tan((e.tiltX * Math.PI) / 180);
	const ty = Math.tan((e.tiltY * Math.PI) / 180);
	return Math.atan(1 / Math.hypot(tx, ty)); // upright when both tilts are 0
}

/**
 * Damps hand tremor by letting the line trail the pen by a few milliseconds.
 * Works on time rather than on sample count, so 60Hz and 240Hz pens feel alike.
 */
export class Steady {
	private at: Point2 | null = null;
	private time = 0;

	/** `amount` 0..1; 1 trails by about 60ms. */
	constructor(private amount: number) {}

	next(p: Point2, time: number): Point2 {
		if (!this.at || this.amount <= 0) {
			this.at = p;
		} else {
			const dt = Math.min(50, Math.max(1, time - this.time));
			const follow = 1 - Math.exp(-dt / (this.amount * 60));
			this.at = { x: this.at.x + (p.x - this.at.x) * follow, y: this.at.y + (p.y - this.at.y) * follow };
		}
		this.time = time;
		return this.at;
	}
}
