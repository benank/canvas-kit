# Canvas Kit

Storyboarding on Obsidian Canvas with an iPad and Apple Pencil.

This is a fork of [Canvas Kit by yaye.work](https://github.com/yaye-work/canvas-kit), rebuilt around drawing in shot frames. The drawing tools appear **on iPad only**. On a Mac, PC or phone there are no extra buttons, but frames and drawings are shown and can be selected, moved, recolored and deleted like any other canvas item.

Everything is saved inside the `.canvas` file: no separate drawing files.

## Tools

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

## Older drawings

Ink, washi tape, text and tables made with Canvas Kit 0.x still show and can be selected, moved and erased. Tables can still be edited. There are no buttons for making new tables or tape.

## Install

Build it (below) and copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/canvas-kit/`, then turn on **Canvas Kit** in *Settings → Community plugins*.

It uses the same plugin id as the original, so it replaces it. **Don't press Update** on Canvas Kit in Obsidian's plugin list: that would bring the original back.

## Good to know

- Obsidian has no official Canvas API. This relies on internals and may need a fix after an Obsidian update.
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
