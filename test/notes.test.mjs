import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const anchor = await load("src/notes/anchor.ts");
const { pairText } = await load("src/notes/align.ts");
const marks = await load("src/notes/marks.ts");
const fit = await load("src/notes/fit.ts");
const { targetOf } = await load("src/notes/classify.ts");
const ink = await load("src/ink.ts");
const zoom = await load("src/notes/zoom.ts");

const NOTE = "# Opening\n\nA car arrives at the house in the rain.\n\nThe door is already open. Nobody answers when she calls.\n\n- lamp\n- glass of water\n";
const at = (text, part) => text.indexOf(part);
const span = (text, part, whole) => ({
	from: { pos: at(text, part), side: 1 }, to: { pos: at(text, part) + part.length, side: -1 }, ...(whole ? { whole } : {}),
});
const held = (s, text) => text.slice(s.from.pos, s.to.pos);
const both = (s) => [s.from, s.to];

// ---------- anchors ----------

test("anchors follow edits before, inside and after their words", () => {
	const s = span(NOTE, "already open");
	const before = NOTE.replace("# Opening", "# Opening scene, night");
	anchor.trackAnchors(both(s), NOTE, before);
	assert.equal(held(s, before), "already open");
	const inside = before.replace("already open", "already wide open");
	anchor.trackAnchors(both(s), before, inside);
	assert.equal(held(s, inside), "already wide open");
	const after = inside.replace("she calls", "she calls out");
	anchor.trackAnchors(both(s), inside, after);
	assert.equal(held(s, after), "already wide open");
});

test("typing right next to a marked word leaves the mark alone", () => {
	const s = span(NOTE, "door");
	const next = NOTE.replace("door", "big door frame");
	anchor.trackAnchors(both(s), NOTE, next);
	assert.equal(held(s, next), "door");
});

test("deleted text brings its mark back when undone or pasted elsewhere", () => {
	const para = "The door is already open. Nobody answers when she calls.";
	const s = span(NOTE, para);
	const cut = NOTE.replace(para, "");
	anchor.trackAnchors(both(s), NOTE, cut);
	assert.equal(held(s, cut), "");
	const pasted = para + "\n\n" + cut;
	anchor.trackAnchors(both(s), cut, pasted);
	assert.equal(held(s, pasted), para);
	assert.ok(!s.from.lost && !s.to.lost);
});

test("quotes find their place after edits made elsewhere, or say they're lost", () => {
	const pos = at(NOTE, "answers when");
	const quote = anchor.quoteAt(NOTE, pos);
	const edited = "Added on the phone.\n\n" + NOTE.replace("A car", "An old car");
	const a = { pos, side: 1 };
	anchor.settleAnchor(a, quote, edited);
	assert.equal(edited.slice(a.pos, a.pos + 12), "answers when");
	const b = { pos, side: 1 };
	anchor.settleAnchor(b, quote, "Something else entirely, with nothing in common.");
	assert.deepEqual(b.lost, quote);
});

test("the nearest of several identical places is chosen", () => {
	const text = "same words here\n".repeat(9);
	const quote = anchor.quoteAt(text, 64);
	assert.equal(anchor.findQuote(text, quote, 1, 70).pos, 64);
});

// ---------- rendered text ----------

test("rendered words are paired with their source", () => {
	const source = "**Bold start** then a [link here](https://example.com/a) and `code`, done.";
	const shown = "Bold start then a link here and code, done.";
	const pairs = pairText(shown, source);
	for (const p of pairs) assert.equal(shown.substr(p.shown, p.length), source.substr(p.source, p.length));
	assert.deepEqual(pairs.map((p) => shown.substr(p.shown, p.length)), ["Bold", "start", "then", "a", "link", "here", "and", "code", "done."]);
});

test("words only one side has don't upset the rest", () => {
	const pairs = pairText("Embedded card text goes here. After it all.", "![[Card]] After it all.");
	assert.equal(pairs.at(-1).source, "![[Card]] After it ".length);
	assert.equal(pairText("你好世界", "**你好**世界").length, 4);
});

// ---------- the file ----------

const stroke = ink.makeStroke("pen", "#d4523b", 36, [{ x: 0, y: 0, w: 1 }, { x: 400, y: 90, w: 1 }, { x: 800, y: 0, w: 1 }]);
const circle = (id, part) => ({
	id, kind: "ink", fit: "box", span: span(NOTE, part), width: 1200, height: 360, em: 16, strokes: [stroke], at: [120.5, 300],
});
const yellow = (id, part) => ({ id, kind: "text", span: span(NOTE, part), color: "#f7ee7f", at: [10, 20, 80, 18] });

test("marks survive being saved and loaded", () => {
	const all = [circle("aaaaaaaa", "door"), yellow("bbbbbbbb", "Nobody answers"), { ...circle("cccccccc", "lamp"), span: null, on: 'image 1 a "b" <c>.png' }];
	const file = marks.serializeMarks(all, NOTE);
	assert.deepEqual(marks.parseMarks(file, NOTE), all);
	assert.equal(marks.serializeMarks(marks.parseMarks(file, NOTE), NOTE), file);
});

test("a saved mark finds its words in a note that changed since", () => {
	const file = marks.serializeMarks([circle("aaaaaaaa", "Nobody"), yellow("bbbbbbbb", "glass of water")], NOTE);
	const now = "Intro added.\n\n" + NOTE.replace("- lamp\n", "");
	const [a, b] = marks.parseMarks(file, now);
	assert.equal(held(a.span, now), "Nobody");
	assert.equal(held(b.span, now), "glass of water");
});

test("whole-line marks grow with their paragraph", () => {
	const s = span(NOTE, "The door is already open. Nobody answers when she calls.", true);
	const next = NOTE.replace("she calls.", "she calls. She steps in.").replace("The door", "Then the door");
	anchor.trackAnchors(both(s), NOTE, next);
	marks.settleSpan(s, next);
	assert.equal(held(s, next), "Then the door is already open. Nobody answers when she calls. She steps in.");
});

test("undoing words added at the end of a marked section leaves it whole", () => {
	const s = span(NOTE, "The door is already open. Nobody answers when she calls.", true);
	const step = (was, now) => {
		anchor.trackAnchors(both(s), was, now);
		marks.settleSpan(s, now);
		return now;
	};
	const more = step(NOTE, NOTE.replace("she calls.", "she calls. More words at the end."));
	step(more, NOTE);
	assert.equal(held(s, NOTE), "The door is already open. Nobody answers when she calls.");
	assert.ok(!marks.isGone(s));
	const again = step(NOTE, NOTE.replace("she calls.", "she calls. Again."));
	assert.equal(held(s, again), "The door is already open. Nobody answers when she calls. Again.");
	// Without its last paragraph a section is shorter, and whole again after undo.
	const wide = span(NOTE, NOTE.slice(at(NOTE, "A car"), at(NOTE, "\n\n- lamp")), true);
	const cut = NOTE.replace("The door is already open. Nobody answers when she calls.", "");
	anchor.trackAnchors(both(wide), NOTE, cut);
	marks.settleSpan(wide, cut);
	assert.ok(held(wide, cut).startsWith("A car") && held(wide, cut).trim().endsWith("rain."));
	anchor.trackAnchors(both(wide), cut, NOTE);
	marks.settleSpan(wide, NOTE);
	assert.ok(held(wide, NOTE).endsWith("she calls."));
});

test("changes from two devices are combined", () => {
	const [a, b, c] = [circle("aaaaaaaa", "door"), circle("bbbbbbbb", "lamp"), circle("cccccccc", "rain")];
	const base = new Map([a, b, c].map((m) => [m.id, m]));
	const recoloured = { ...c, strokes: [{ ...stroke, color: "#3065c9" }] };
	const mine = [a, recoloured, circle("mine0000", "house")]; // deleted b
	const theirs = [b, c, circle("theirs00", "car")].map((m) => ({ ...m })); // deleted a
	const out = marks.mergeMarks(base, mine, theirs);
	assert.deepEqual(out.map((m) => m.id), ["cccccccc", "theirs00", "mine0000"]);
	assert.equal(out[0], recoloured);
});

// ---------- fitting ----------

test("a circle keeps its margins round a paragraph that wraps differently", () => {
	const loop = Array.from({ length: 41 }, (_, i) => ({ x: 7000 + Math.cos(i / 6.366) * 7400, y: 700 + Math.sin(i / 6.366) * 1000, w: 1 }));
	const m = { ...circle("aaaaaaaa", "door"), width: 14000, height: 1400, strokes: [ink.makeStroke("pen", null, 36, loop)] };
	const same = fit.placeInk(m, { box: { left: 50, top: 100, right: 750, bottom: 170 }, rows: [], em: 16 });
	assert.equal(same.strokes, m.strokes);
	const narrow = fit.placeInk(m, { box: { left: 20, top: 100, right: 360, bottom: 260 }, rows: [], em: 16 });
	const b = ink.boundsOf(narrow.strokes);
	const px = [b.minX, b.minY, b.maxX, b.maxY].map((v) => Math.round(v / 20));
	// The same 20 and 15 pixels outside, plus half the line.
	[-21, -16, 361, 176].forEach((v, i) => assert.ok(Math.abs(px[i] - v) <= 1, String(px)));
});

test("an underline wraps along with its words", () => {
	const m = { ...circle("aaaaaaaa", "door"), fit: "line", width: 6000, height: 360, strokes: [ink.makeStroke("pen", null, 36, [{ x: 0, y: 400, w: 1 }, { x: 6000, y: 400, w: 1 }])] };
	const rows = [{ left: 200, top: 0, right: 300, bottom: 18 }, { left: 0, top: 24, right: 200, bottom: 42 }];
	const placed = fit.placeInk(m, { box: { left: 0, top: 0, right: 320, bottom: 42 }, rows, em: 16 });
	assert.equal(placed.strokes.length, 2);
	const [a, b] = placed.strokes.map(ink.strokeBounds);
	assert.ok(a.minX >= 3900 && a.maxX <= 6100 && a.maxY < 480, JSON.stringify(a));
	assert.ok(b.minX >= -100 && b.maxX <= 4100 && b.minY > 800, JSON.stringify(b));
});

// ---------- what a stroke is about ----------

/** Lay text out in rows of 10px characters, 24px apart, starting at x 100. */
function layOut(text, perRow = 40) {
	const words = [];
	let y = 100;
	let from = 0;
	for (const line of text.split("\n")) {
		let x = 0;
		for (const m of line.matchAll(/\S+/g)) {
			if (x + m[0].length > perRow) {
				x = 0;
				y += 24;
			}
			words.push({ from: from + m.index, to: from + m.index + m[0].length, box: { left: 100 + x * 10, right: 100 + (x + m[0].length) * 10, top: y, bottom: y + 18 } });
			x += m[0].length + 1;
		}
		from += line.length + 1;
		y += 24;
	}
	return words;
}
const words = layOut(NOTE);
const boxOf = (part) => {
	const [a, b] = [at(NOTE, part), at(NOTE, part) + part.length];
	const w = words.filter((x) => x.from < b && x.to > a).map((x) => x.box);
	return [Math.min(...w.map((r) => r.left)), Math.min(...w.map((r) => r.top)), Math.max(...w.map((r) => r.right)), Math.max(...w.map((r) => r.bottom))];
};
const draw = (pts) => ink.makeStroke("pen", null, 36, pts.map(([x, y]) => ({ x: x * 20, y: y * 20, w: 1 })));
const round = ([l, t, r, b], pad) => draw(Array.from({ length: 41 }, (_, i) => {
	const a = (i / 40) * Math.PI * 2;
	return [(l + r) / 2 + Math.cos(a) * ((r - l) / 2 + pad) * 1.2, (t + b) / 2 + Math.sin(a) * ((b - t) / 2 + pad) * 1.2];
}));
const COLUMN = { left: 100, right: Math.max(...words.map((w) => w.box.right)) };
const about = (s, solids) => {
	const t = targetOf(s, words, NOTE, 16, COLUMN, solids);
	return [t.fit, NOTE.slice(t.from, t.to), t.whole];
};

test("a circle holds on to the words, paragraph or section inside it", () => {
	assert.deepEqual(about(round(boxOf("arrives"), 4)), ["box", "arrives", false]);
	const para = "The door is already open. Nobody answers when she calls.";
	assert.deepEqual(about(round(boxOf(para), 8)), ["box", para, true]);
	const section = NOTE.slice(0, at(NOTE, "\n\n- lamp"));
	assert.deepEqual(about(round(boxOf(section), 8)), ["box", section, true]);
});

test("an underline holds on to the words above it", () => {
	const [l, , r, b] = boxOf("at the house");
	assert.deepEqual(about(draw([[l, b + 3], [(l + r) / 2, b + 4], [r, b + 3]])), ["line", "at the house", false]);
});

test("a line down the side holds on to the paragraph beside it", () => {
	const para = "The door is already open. Nobody answers when she calls.";
	const [l, t, , b] = boxOf(para);
	assert.deepEqual(about(draw([[l - 14, t], [l - 15, (t + b) / 2], [l - 14, b]])), ["box", para, true]);
});

test("a bracket with long arms still belongs to its paragraph", () => {
	const section = "A car arrives at the house in the rain.\n\nThe door is already open. Nobody answers when she calls.";
	const [, t, , b] = boxOf(section);
	const x = COLUMN.right + 8;
	const [fits, held] = about(draw([[x - 30, t + 4], [x + 28, t - 6], [x + 28, b], [x - 20, b + 8]]));
	assert.deepEqual([fits, held], ["box", section]);
});

test("a steep arrow in the margin isn't taken for a bracket", () => {
	const para = "A car arrives at the house in the rain.";
	const [, t, r] = boxOf(para);
	for (const x of [r + 4, COLUMN.right + 4]) {
		const [fits, held] = about(draw([[x + 70, t + 98], [x + 40, t + 50], [x, t + 8]]));
		assert.notEqual(fits, "box");
		assert.equal(held, para);
	}
});

test("an arrow holds on loosely to the paragraph it points at", () => {
	const para = "A car arrives at the house in the rain.";
	const [, t, r] = boxOf(para);
	assert.deepEqual(about(draw([[r + 160, t + 60], [r + 90, t + 40], [r + 12, t + 8]])).slice(1), [para, true]);
});

test("ink in the margin goes with what it's level with, however short that is", () => {
	const x = COLUMN.right + 60;
	for (const part of ["# Opening", "A car arrives at the house in the rain.", "- lamp"]) {
		const [, t, , b] = boxOf(part);
		const y = (t + b) / 2;
		assert.deepEqual(about(draw([[x, y], [x + 8, y - 5], [x + 14, y + 4]])), ["margin", part, true]);
	}
});

test("ink beside a picture goes with the picture", () => {
	const last = Math.max(...words.map((w) => w.box.bottom));
	const picture = { from: 3, to: 5, box: { left: 0, top: last + 20, right: 200, bottom: last + 320 } };
	const t = targetOf(draw([[COLUMN.right + 50, last + 60], [COLUMN.right + 60, last + 66]]), words, NOTE, 16, COLUMN, [picture]);
	assert.deepEqual([t.fit, t.from], ["margin", 0]); // the source line the picture is on
});

test("ink in the margin keeps its distance to the column when the text beside it grows", () => {
	const note = draw([[740, 10], [760, 14]]);
	const m = { kind: "ink", fit: "margin", span: {}, em: 16, strokes: [note], width: 700 * 20, height: 24 * 20 };
	const placed = (width, height) =>
		fit.placeInk(m, { box: { left: 50, top: 100, right: 50 + width, bottom: 100 + height }, rows: [], em: 16 });
	const [as, grown] = [placed(700, 24), placed(700, 48)];
	assert.equal(grown.x, as.x);
	assert.ok(grown.y > as.y && grown.y < as.y + 24);
	// A narrower column takes it along, off the edge of the pane if need be.
	assert.ok(Math.abs(as.x - placed(400, 48).x - 300) < 0.01);
});

// ---------- moving the page ----------

test("the page moves sideways just far enough to see the ink", () => {
	const { roomFor, GAP } = zoom;
	assert.deepEqual(roomFor({ left: 0, right: 0 }, 700), { left: 0, right: 0 });
	assert.deepEqual(roomFor({ left: 5, right: 700 }, 700), { left: 0, right: 0 });
	assert.deepEqual(roomFor({ left: -300, right: 750 }, 700), { left: 300 + GAP, right: 50 + GAP });
	// zoomed out, the view shows it all and stays in the middle
	assert.deepEqual(zoom.limits({ left: 100, right: 100 }, 400, 1), [-100, 100]);
	assert.deepEqual(zoom.limits({ left: 100, right: 100 }, 400, 0.5), [-200, -200]);
});

test("the view moves as little as it can to show what's selected", () => {
	const { shiftToShow } = zoom;
	assert.equal(shiftToShow(0, 500, 5, 495, 24), 0); // in view, if only just
	assert.equal(shiftToShow(0, 500, -40, 100, 24), -64);
	assert.equal(shiftToShow(0, 500, 450, 520, 24), 44);
	assert.equal(shiftToShow(1000, 1500, 100, 200, 24), -924);
	assert.equal(shiftToShow(0, 500, 20, 510, 24), 15); // room only as far as it fits
	// too big: fill the view with it
	assert.equal(shiftToShow(0, 500, 300, 1500, 24), 300);
	assert.equal(shiftToShow(400, 900, 300, 1500, 24), 0);
});
