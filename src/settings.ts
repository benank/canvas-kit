import { Brush } from "./ink";

/** Sizes are canvas units on a full-size (1920x1080) frame, and shrink with smaller
 *  frames, so a line looks the same in any frame that fills the screen. */
export const BRUSH_SIZES: Record<Brush | "eraser", number[]> = {
	pen: [3, 5, 8, 14, 24],
	pencil: [4, 8, 14, 26, 50],
	highlighter: [24, 40, 64, 100, 160],
	eraser: [16, 32, 60, 110, 200],
};

/** On a note, sizes are screen pixels next to ordinary text. */
export const NOTE_SIZES: Record<Brush | "eraser", number[]> = {
	pen: [1.2, 1.8, 2.6, 4, 7],
	pencil: [2, 3, 5, 9, 16],
	highlighter: [10, 16, 22, 32, 48],
	eraser: [8, 16, 30, 56, 100],
};

/** null follows the theme: black on light, white on dark. */
export const INK_COLORS: (string | null)[] = [
	null, "#8e8e93", "#d4523b", "#e08a2e", "#e1c63b", "#6f9b32", "#3065c9", "#cb73c4",
];
export const HIGHLIGHT_COLORS: (string | null)[] = ["#f7ee7f", "#f5b266", "#f2a7dd", "#85efe4", "#b6f08c", "#8e8e93"];

export interface BrushSettings {
	color: string | null;
	size: number;
}

export interface CanvasKitSettings {
	brushes: Record<Brush, BrushSettings>;
	/** Brushes for drawing on notes, where everything is smaller. */
	note: { brushes: Record<Brush, BrushSettings>; eraser: { size: number; whole: boolean } };
	/** Folder that keeps the ink drawn on notes. */
	inkFolder: string;
	/** Last colour picked from the wheel, kept as an extra swatch. */
	customColor: string | null;
	eraser: { size: number; whole: boolean };
	/** Ratio of the next frame, such as "16:9". */
	frameRatio: string;
	/** Ratios typed in by hand, newest first. */
	customRatios: string[];
	/** 0 = exactly as drawn, 1 = very steady. */
	steadiness: number;
	/** Hold the pen still at the end of a stroke to straighten it into a shape. */
	snapShapes: boolean;
}

export const DEFAULT_SETTINGS: CanvasKitSettings = {
	brushes: {
		pen: { color: null, size: 5 },
		pencil: { color: null, size: 8 },
		highlighter: { color: "#f7ee7f", size: 64 },
	},
	note: {
		brushes: {
			pen: { color: "#d4523b", size: 1.8 },
			pencil: { color: null, size: 3 },
			highlighter: { color: "#f7ee7f", size: 22 },
		},
		eraser: { size: 16, whole: false },
	},
	inkFolder: "Ink",
	customColor: null,
	eraser: { size: 60, whole: false },
	frameRatio: "16:9",
	customRatios: [],
	steadiness: 0.2,
	snapShapes: true,
};

/** Fill in whatever a saved file lacks. Settings from Canvas Kit 0.x are left out. */
export function mergeSettings(saved: Partial<CanvasKitSettings> | null): CanvasKitSettings {
	const d = DEFAULT_SETTINGS;
	const s = saved ?? {};
	const brushes = (base: Record<Brush, BrushSettings>, own?: Partial<Record<Brush, BrushSettings>>) => ({
		pen: { ...base.pen, ...own?.pen },
		pencil: { ...base.pencil, ...own?.pencil },
		highlighter: { ...base.highlighter, ...own?.highlighter },
	});
	return {
		brushes: brushes(d.brushes, s.brushes),
		note: { brushes: brushes(d.note.brushes, s.note?.brushes), eraser: { ...d.note.eraser, ...s.note?.eraser } },
		inkFolder: s.inkFolder || d.inkFolder,
		customColor: s.customColor ?? d.customColor,
		eraser: { ...d.eraser, ...s.eraser },
		frameRatio: s.frameRatio ?? d.frameRatio,
		customRatios: s.customRatios ?? [],
		steadiness: s.steadiness ?? d.steadiness,
		snapShapes: s.snapShapes ?? d.snapShapes,
	};
}
