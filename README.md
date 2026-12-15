# Moinen's Custom Cursor Autoscale

[![Foundry VTT v13-v14](https://img.shields.io/badge/Foundry_VTT-v13--v14-f06a2f)](https://foundryvtt.com)
[![Latest release](https://img.shields.io/github/v/release/Hexnen/custom-cursor-autoscale?label=release)](https://github.com/Hexnen/custom-cursor-autoscale/releases/latest)

Custom mouse cursors for Foundry VTT that always show. Any image you pick is scaled down in the browser to a size the
browser accepts, so a big PNG never silently falls back to the system arrow. Three cursor packs are included, and a
visual editor sets the exact pixel that clicks.

![The three bundled cursor packs, large and at 32 px](docs/images/cursor-packs.webp)
<sub>The bundled packs (Knight, Superhero, Superhero brutal ink), rendered from the module's own files. Right: the same cursors at 32 px.</sub>

## Features

| | |
|---|---|
| **Four cursors** | Default, Pointer, Grab and Grabbing (held); the last one is optional and reuses Grab when empty |
| **Automatic downscale** | Images larger than the maximum size are shrunk in the browser before use; smaller ones stay as they are |
| **Bundled packs** | Knight, Superhero and Superhero brutal ink; or **Custom** with your own image paths |
| **Hotspot editor** | Click the image to place the click point, rotate or flip it, test it live, then save |
| **Covers the edge cases** | Also applies where other CSS forces a bare system cursor, and while you drag a Dice So Nice die |
| **Debug badge** | A keybinding shows which cursor the element under the mouse uses |

## Hotspot editor

![The Cursor Hotspot Editor with the Knight pack](docs/images/hotspot-editor.webp)
<sub>Click a cursor image to set its active point, then hover the strip under it to test. Reset and Save are at the bottom.</sub>

Hotspots are stored as fractions of the image, so they stay right whatever size the cursor is scaled to.

## Settings

![The module's settings](docs/images/settings.webp)
<sub>Pick a pack, or choose Custom and set your own images. All settings are world settings, set by the GM.</sub>

**Why 32 px?** Chromium (Chrome, Edge and the Foundry desktop app) hides custom cursors larger than 32 x 32 CSS pixels
whenever they would stick out past the window edge, for example over the hotbar. The module therefore caps the
effective size at 32 px in those browsers, whatever **Maximum cursor size** says, and also respects the browser's
128-pixel limit on high-DPI screens.

## Installation

In Foundry: **Add-on Modules → Install Module**, paste this manifest URL and click **Install**:

```
https://github.com/Hexnen/custom-cursor-autoscale/releases/latest/download/module.json
```

Then enable **Moinen's Custom Cursor Autoscale** in your world.

**Requirements**

- Foundry VTT **v13** or **v14**.

## Getting started

1. Open **Configure Settings → Moinen's Custom Cursor Autoscale**.
2. Pick a **Cursor pack**. The cursors change at once for everyone in the world.
3. For your own art: choose **Custom (use paths below)** and pick an image for each cursor.
4. Open the **hotspot editor**, click the tip of each cursor, and press **Save**.

**Keybindings** (Configure Controls): **Ctrl+Alt+D** toggles the cursor debug badge, **Ctrl+Alt+H** copies its
history to the clipboard while it is on.

## For module developers

The module sets Foundry's `--cursor-*` CSS variables itself (Foundry's `CONFIG.cursors` does not accept the `data:`
URLs the downscaled images become) and re-applies them whenever Foundry rebuilds its cursors. Interface languages:
English and Polish.

## Credits

Inspired by SignatorySea's Custom Cursor module. The cursor art in `cursors/` was generated for this module
with OpenAI and Google image models. Made by Hexnen. Bugs and ideas:
[issues](https://github.com/Hexnen/custom-cursor-autoscale/issues).
