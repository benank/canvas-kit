import assert from "node:assert/strict";
import test from "node:test";
import { load } from "./load.mjs";

const { PalmFilter, AFTER_PEN_MS, AFTER_PEN_UI_MS, PALM_SIZE } = await load("src/palm.ts");

test("a finger on its own is trusted", () => {
	const f = new PalmFilter();
	assert.equal(f.touchDown(1, 30, 0), false);
	assert.equal(f.isPalm(1), false);
});

test("a hand that lands before the Pencil is caught when the Pencil lands", () => {
	const f = new PalmFilter();
	f.touchDown(1, 40, 0);
	f.touchDown(2, 40, 5);
	assert.deepEqual(f.penDown(), [1, 2]);
	assert.ok(f.isPalm(1) && f.isPalm(2));
	assert.deepEqual(f.penDown(), [], "already caught");
});

test("a hand resting through several strokes stays rejected until it lifts", () => {
	const f = new PalmFilter();
	f.penDown();
	assert.equal(f.touchDown(1, 30, 10), true);
	f.penUp(100);
	assert.equal(f.isPalm(1), true);
	assert.equal(f.isPalm(1), true, "still down long after the pen lifted");
	f.touchUp(1);
	assert.equal(f.isPalm(1), false);
});

test("touches just after the Pencil lifts are the hand; later ones are fingers", () => {
	const f = new PalmFilter();
	f.penDown();
	f.penUp(1000);
	assert.equal(f.touchDown(1, 30, 1000 + AFTER_PEN_MS - 1), true);
	assert.equal(f.touchDown(2, 30, 1000 + AFTER_PEN_MS), false);
	assert.equal(f.touchDown(3, 30, 1000 + AFTER_PEN_UI_MS - 1, true), true);
	assert.equal(f.touchDown(4, 30, 1000 + AFTER_PEN_UI_MS, true), false, "buttons work sooner");
});

test("a contact that is, or grows, too big for a finger is a palm", () => {
	const f = new PalmFilter();
	assert.equal(f.touchDown(1, PALM_SIZE + 1, 0), true);
	assert.equal(f.touchDown(2, 20, 0), false);
	assert.equal(f.touchMove(2, PALM_SIZE), false);
	assert.equal(f.touchMove(2, PALM_SIZE + 1), true);
	assert.equal(f.touchMove(2, PALM_SIZE + 1), false, "reported once");
	assert.equal(f.isPalm(2), true);
});

test("a hovering Pencil means the hand is near", () => {
	const f = new PalmFilter();
	assert.equal(f.handIsNear(5000), false);
	f.penHover(5000);
	assert.equal(f.handIsNear(5100), true);
	assert.equal(f.handIsNear(6000), false);
});
