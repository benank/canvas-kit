import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const out = await build({
	entryPoints: ["src/ink.ts"], bundle: true, format: "esm", write: false, external: ["obsidian"], logLevel: "silent",
});
const ink = await import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].contents).toString("base64"));

const line = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const wave = line(400, (i) => ({ x: i * 20, y: Math.sin(i / 30) * 1500, w: 0.2 + 0.6 * Math.abs(Math.sin(i / 50)) }));
const view = { x: 0, y: 0, width: 38400, height: 21600 };

test("a drawing survives being saved and loaded", () => {
	const strokes = [
		ink.makeStroke("pen", "#D4523B", 60, wave),
		ink.makeStroke("pencil", null, 120, wave),
		ink.makeStroke("highlighter", "#f7ee7f", 400, wave),
		ink.makeStroke("pen", null, 60, [{ x: 0, y: 0, w: 1 }, { x: 500, y: -20, w: 1 }, { x: 500, y: 900, w: 1 }], "closed"),
		ink.makeStroke("pen", null, 60, [{ x: -7, y: 9, w: 1 }]),
	];
	const text = ink.serializeDrawing({ view, strokes });
	assert.deepEqual(ink.parseDrawing(text), { view, strokes });
	assert.equal(ink.serializeDrawing(ink.parseDrawing(text)), text);
	assert.ok(!text.includes("\n"));
});

test("only hex colours are read back from a file", () => {
	const text = ink.serializeDrawing({ view, strokes: [ink.makeStroke("pen", "#112233", 60, wave)] });
	assert.equal(ink.parseDrawing(text.replace("#112233", "url(javascript:1)")).strokes[0].color, null);
});

test("simplifying stays within tolerance and keeps the ends", () => {
	const kept = ink.simplify(wave, 5, 300, 60);
	assert.ok(kept.length < wave.length / 3, `kept ${kept.length}`);
	assert.deepEqual([kept[0], kept.at(-1)], [wave[0], wave.at(-1)]);
	const s = { brush: "pen", color: null, width: 1, pts: kept.flatMap((p) => [p.x, p.y]) };
	for (const p of wave) assert.ok(ink.distanceToStroke(s, p.x, p.y) <= 5.5);
	for (let i = 1; i < kept.length; i++) assert.ok(Math.hypot(kept[i].x - kept[i - 1].x, kept[i].y - kept[i - 1].y) <= 320);
});

test("erasing the middle of a line leaves both ends", () => {
	const s = ink.makeStroke("pen", null, 20, [{ x: 0, y: 0, w: 1 }, { x: 1000, y: 0, w: 1 }]);
	const left = ink.eraseCircle(s, 500, 0, 100);
	assert.deepEqual(left.map((p) => p.pts), [[0, 0, 400, 0], [600, 0, 1000, 0]]);
	assert.equal(ink.eraseCircle(s, 500, 300, 100), null);
	assert.deepEqual(ink.eraseCircle(ink.makeStroke("pen", null, 20, [{ x: 5, y: 5, w: 1 }]), 0, 0, 100), []);
});

test("erasing a pencil line keeps a width for every point", () => {
	const s = ink.makeStroke("pencil", null, 120, wave);
	for (const p of ink.eraseCircle(s, s.pts[200], s.pts[201], 300)) {
		assert.equal(p.widths.length * 2, p.pts.length);
		assert.ok(p.widths.every((w) => Number.isInteger(w) && w >= 0 && w <= 35));
	}
});

test("moving a stroke moves its bounds", () => {
	const s = ink.makeStroke("pen", null, 20, wave);
	const a = ink.strokeBounds(s), b = ink.strokeBounds(ink.transformStroke(s, 100, -50));
	assert.equal(b.minX - a.minX, 100);
	assert.equal(b.maxY - a.maxY, -50);
});

test("pencil outlines are as wide as recorded", () => {
	const s = ink.makeStroke("pencil", null, 200, line(50, (i) => ({ x: i * 40, y: 0, w: 0.5 })));
	const ys = [...ink.strokePath(s).matchAll(/Q-?[\d.]+ (-?[\d.]+)/g)].map((m) => +m[1]);
	const span = Math.max(...ys) - Math.min(...ys);
	assert.ok(Math.abs(span - 100) < 12, `span ${span}`);
});

test("reloading reuses unchanged strokes and never shares a duplicate", () => {
	const a = ink.makeStroke("pen", null, 60, wave), b = ink.makeStroke("pen", "#112233", 60, wave);
	const next = ink.parseDrawing(ink.serializeDrawing({ view, strokes: [a, a, b] }), [a]).strokes;
	assert.equal(next[0], a);
	assert.notEqual(next[1], a);
	assert.deepEqual(next[1], a);
	assert.equal(next.length, 3);
});
