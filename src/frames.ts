/** Aspect ratios and shot names. */

export interface RatioPreset {
	id: string;
	/** Size of a new frame in canvas units: the ratio's usual Full HD pixel size. */
	width: number;
	height: number;
}

export const RATIOS: RatioPreset[] = [
	{ id: "16:9", width: 1920, height: 1080 },
	{ id: "2.39:1", width: 1920, height: 803 },
	{ id: "1.85:1", width: 1920, height: 1038 },
	{ id: "4:3", width: 1440, height: 1080 },
	{ id: "1:1", width: 1080, height: 1080 },
	{ id: "4:5", width: 1080, height: 1350 },
	{ id: "9:16", width: 1080, height: 1920 },
];

/** "16:9" -> 1.777...; undefined or malformed -> 0, meaning free. */
export function ratioValue(ratio: string | undefined): number {
	const [w, h] = (ratio ?? "").split(":").map(Number);
	return w > 0 && h > 0 ? w / h : 0;
}

/** The full-size box for any ratio; custom ones get the area of a 16:9 frame. */
export function standardSize(ratio: string): { width: number; height: number } {
	const preset = RATIOS.find((r) => r.id === ratio);
	if (preset) return { width: preset.width, height: preset.height };
	const value = ratioValue(ratio) || 16 / 9;
	const height = Math.sqrt((1920 * 1080) / value);
	return { width: Math.round(height * value), height: Math.round(height) };
}

/** Switch ratio but keep the frame's scale, so switching back restores its size. */
export function resizeToRatio(
	size: { width: number; height: number }, from: string | undefined, to: string
): { width: number; height: number } {
	const next = standardSize(to);
	const scale = ratioValue(from)
		? size.width / standardSize(from!).width
		: Math.sqrt((size.width * size.height) / (next.width * next.height));
	return { width: Math.round(next.width * scale), height: Math.round(next.height * scale) };
}

export const SHOT_NAME = /^Shot (\d+)$/;

/** One more than the highest "Shot N" in use, so names never repeat or shift. */
export function nextShotName(labels: Iterable<string>): string {
	let highest = 0;
	for (const label of labels) highest = Math.max(highest, Number(label.match(SHOT_NAME)?.[1] ?? 0));
	return `Shot ${highest + 1}`;
}
