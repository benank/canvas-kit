# Canvas Kit

Storyboarding on Obsidian Canvas, and marking up notes, with an iPad and Apple Pencil.

This is a fork of [Canvas Kit by yaye.work](https://github.com/yaye-work/canvas-kit), rebuilt around drawing in shot frames. The drawing tools appear **on iPad only**. On a Mac, PC or phone there are no extra buttons, but frames and drawings are shown and can be selected, moved, recolored and deleted like any other canvas item.

Canvas drawings are saved inside the `.canvas` file. Ink on notes goes in an SVG file of its own, so the notes themselves are never changed.

## Tools on Canvas

The bar sits at the bottom of the canvas. Tap a tool to pick it and see its options; tap it again to hide them.

| Tool | Key | What it does |
| --- | --- | --- |
| **Select** | `V` | Tap anything to select it, including a frame's body or a drawing. Drag a selected item to move it. |
| **Lasso** | `L` | Circle strokes to move, resize, duplicate, recolor or delete them, within a frame or across frames. |
| **Pen** | `P` | A line of even width. |
| **Pencil** | `B` | Gets wider with pressure and when you tilt the Pencil. |
| **Highlighter** | `H` | Wide and see-through, drawn behind your lines. |
| **Eraser** | `E` | Rubs out part of a line, or whole lines. |
| **Frame** | `F` | Pick an aspect ratio, then tap to place a frame or drag to size it. |
| **Text** | `T` | Tap and type. Resize the text to scale it. |
| **Image** | `I` | From Photos, Files or your vault. It goes into the selected frame. |
| **Card or note** | `C` | An Obsidian card, or a note from your vault. |
| **Undo, Redo** | | Dimmed when there's nothing to undo or redo. |

Hold the Pencil still at the end of a stroke to straighten it into a line, rectangle, triangle or ellipse.

### Frames

- Frames are named **Shot 1**, **Shot 2** and so on. Tap a name to change it.
- Whatever is inside a frame moves with it. Each frame's drawing is a single layer that you can select by itself.
- With a frame selected, the menu above it has **Frame settings** (aspect ratio, and whether the drawing is cropped to the frame) and **Add next shot**.
- The **Renumber shots** command renames the numbered shots in reading order. Names you typed yourself stay as they are.

### Fingers and Pencil

- With a drawing tool out, only the Pencil draws. One finger taps to select and never moves the canvas.
- Two fingers pan and zoom. Tap with two fingers to undo, three to redo.
- A resting palm is ignored, and any movement it caused before the Pencil touched down is taken back.
- If your palm lands well before the Pencil gets near, iPadOS itself can block the Pencil until you lift your hand. On iPads with Pencil hover, the ring under the tip shows that the Pencil is being picked up.

Canvas normally stops zooming in at 2×. This raises the limit to 32×, and ink is vector, so it stays sharp.

## Ink on notes

On iPad, tap the pen button at the top of a note to draw on it, and **Done** (or the same button) to stop. It works while editing and in Reading view. The bar has the lasso, pen, pencil, highlighter, eraser, undo and redo.

Ink holds on to what it's about, and moves along when you edit the note, turn the iPad or open the note on a phone:

- **Arrows, handwriting and notes in the margin** stay with the paragraph, heading, picture or table row they're next to, and keep their shape. In a narrow window, what's in the margin runs off the edge rather than over the text.
- **Circles, boxes and brackets** stretch to stay around the section, paragraph or words you drew them around.
- **Underlines** stay under their words, also when those wrap onto another line.
- **The highlighter** snaps to whole words. Away from text it draws freely.

On iPhone and iPad, two fingers zoom any note and move it sideways to show its margins, however narrow the screen is. The text doesn't wrap differently. Scroll with one finger, or start typing, and the note goes back to normal.

On a trackpad, scroll sideways to see ink in the margins of a note. The page moves as far as there's ink, stops at its usual place on the way back, and returns there by itself when you type.

While drawing, one finger scrolls without leaving the margin you're writing in, and **Done** brings back the usual view. Tap with two fingers to undo, three to redo. The keyboard and Scribble stay out of the way until you're done.

On **any device**, tap or click ink to select it, then recolor or delete it. If part of it is out of view, the page moves to show all of it, or as much as fits. On a touch screen, a second tap reaches the text underneath. The command **Delete all ink in this note** clears a note.

### Where it's kept

`Folder/Note.md` has its ink in `Ink/Folder/Note.svg`. Renaming or moving a note in Obsidian takes its ink along, and you can rename or move the `Ink` folder too. If a note was renamed outside Obsidian, its ink is found again by the words it's on. Deleting a note leaves its ink file behind.

Ink isn't shown yet in PDF exports, in embedded notes, or in note cards on a canvas.

## Older drawings

Ink, washi tape, text and tables made with Canvas Kit 0.x still show and can be selected, moved and erased. Tables can still be edited. There are no buttons for making new tables or tape.

## Install

Build it (below) and copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/canvas-kit/`, then turn on **Canvas Kit** in *Settings → Community plugins*.

It uses the same plugin id as the original, so it replaces it. **Don't press Update** on Canvas Kit in Obsidian's plugin list: that would bring the original back.

## Good to know

- Obsidian has no official Canvas API. This relies on internals, also for Reading view, and may need a fix after an Obsidian update.
- On a device without the plugin, a drawing shows as SVG markup or a plain image. Nothing is lost.

## Development

```sh
npm install
npm test
npm run build
```

To copy each build into a vault, put the vault's path in a file called `.vault-path` (ignored by git), or set `CANVAS_KIT_VAULT`. When a synced device receives a new build, it offers to load it.

## License

[MIT](LICENSE) © yaye.work. If you find it useful, you can [support the original author](https://buymeacoffee.com/yaye.work).
