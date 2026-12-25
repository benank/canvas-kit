/**
 * Palm rejection. iPadOS reports a resting hand as ordinary touches, before,
 * during and after a Pencil stroke, so every touch is judged by when it arrived
 * relative to the Pencil and by how big it is. A touch once judged to be a palm
 * stays one until it lifts, however it moves.
 */

/** Touches this soon after the Pencil lifts are the hand still settling. */
export const AFTER_PEN_MS = 300;
/** Shorter for buttons: after a stroke the other hand goes straight to them. */
export const AFTER_PEN_UI_MS = 150;
/** A Pencil hovering this recently means the hand is close to the glass. */
export const HOVER_MS = 250;
/** Contact diameter in CSS pixels. Fingertips report under 45, a resting palm over 80. */
export const PALM_SIZE = 72;

export class PalmFilter {
	private penIsDown = false;
	private penUpAt = -Infinity;
	private hoverAt = -Infinity;
	/** Every touch on the glass, and whether it's a palm. */
	private touches = new Map<number, boolean>();

	/** Returns the touches that were trusted until now and turn out to be the hand. */
	penDown(): number[] {
		this.penIsDown = true;
		const caught: number[] = [];
		for (const [id, palm] of this.touches) {
			if (!palm) caught.push(id);
			this.touches.set(id, true);
		}
		return caught;
	}

	penUp(now: number) {
		this.penIsDown = false;
		this.penUpAt = now;
	}

	penHover(now: number) {
		this.hoverAt = now;
	}

	/** Returns true if the touch is a palm. */
	touchDown(id: number, size: number, now: number, onButton = false): boolean {
		const settling = onButton ? AFTER_PEN_UI_MS : AFTER_PEN_MS;
		const palm = this.penIsDown || now - this.penUpAt < settling || size > PALM_SIZE;
		this.touches.set(id, palm);
		return palm;
	}

	/** Returns true if this touch has just grown into a palm. */
	touchMove(id: number, size: number): boolean {
		if (size <= PALM_SIZE || this.touches.get(id) !== false) return false;
		this.touches.set(id, true);
		return true;
	}

	touchUp(id: number) {
		this.touches.delete(id);
	}

	isPalm(id: number): boolean {
		return this.touches.get(id) === true;
	}

	/** Whether a lone tap is more likely the hand brushing the glass. */
	handIsNear(now: number): boolean {
		return this.penIsDown || now - this.penUpAt < AFTER_PEN_MS || now - this.hoverAt < HOVER_MS;
	}
}
