# Full Page Snap

A Chrome extension that captures a screenshot of the entire page in one click, lets you crop and annotate it, and saves it as PNG, JPEG or PDF. Everything happens in your browser; nothing is uploaded.

![The editor with a rectangle and an arrow drawn on a captured page](docs/editor.jpg)

## Install

The extension is not on the Chrome Web Store, so load it from this folder:

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and choose the repository folder.
5. Click the puzzle icon in the toolbar and pin **Full Page Snap**.

Chrome 116 or newer is needed.

## Capture a page

1. Open the page you want to capture.
2. Click the Full Page Snap icon, or press **Alt+Shift+P**.
3. Keep the tab in front while the page scrolls. A small panel under the icon shows the progress. If the page is too tall for one image, the panel says how many images it will be split into.
4. The screenshot opens in a new tab, ready to edit or download.

To stop a capture that is taking too long (an endless feed, for example), click **Cancel capture** in the panel. The page is put back as it was and nothing is saved. If the panel was closed, click the icon again to bring it back.

Chrome does not let extensions capture its own pages (`chrome://…`) or the Chrome Web Store.

## Edit the screenshot

The editor is laid out like an image editor: a tool strip on the left, and a bar above the image with the settings of the active tool. The screenshot opens fitted to the window, and the image on screen is exactly what will be saved.

| Tool | What it does | Key |
|---|---|---|
| Select | Click a shape to select it, drag to move it, drag its handles to resize it, press Delete to remove it | V |
| Crop | Shows a crop box around the whole image. Drag any edge or corner, or drag inside to move the box. Enter applies, Escape cancels | C |
| Rectangle, Ellipse, Arrow, Line | Drag to draw. The new shape stays selected so you can adjust it straight away | R, E, A, L |
| Text | Click where the text should start, type, press Enter | T |

![The crop box with one edge dragged in; the part outside is dimmed](docs/crop.jpg)

The bar above the image holds:

| Control | What it does | Key |
|---|---|---|
| Colour, Thin / Medium / Thick | Colour and size of new shapes, or of the selected shape | |
| Apply, Cancel, Reset crop | Shown with the Crop tool, next to the size of the crop box | Enter, Escape |
| Frame | Adds white padding, a border, and a line with the page URL and capture date | |
| Undo, Redo | Step back and forward through your changes | Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z |
| − / + / Fit | Zoom the view; the saved image keeps its full size. Ctrl/Cmd + mouse wheel also zooms | -, +, 0 (fit), 1 (100%) |

A crop is never destructive: choose the Crop tool again to drag the box back out.

![A cropped screenshot with padding, a border and the URL line turned on in the Frame panel, in the light theme](docs/frame.jpg)

Edits are kept if you reload the tab. The last four captures are stored; older ones are removed automatically.

## Save or copy

- **Download PNG / Download JPEG** saves the image. The highlighted button uses the format chosen in the options.
- **Download PDF** saves a PDF, as one long page or split across paper-sized pages.
- **Copy image** puts the image on the clipboard.

The trash icon deletes the screenshot, closes its tab and returns to the page it was taken from. It asks first, because a deleted screenshot cannot be restored.

Very long pages are split into several images, because browsers cannot build a single image that tall. When that happens:

- The result tab opens on an overview that shows every image side by side. Scroll inside an image to see all of it.
- **Edit image 1**, **Edit image 2** and so on open one image in the editor. Each image has its own edits and its own undo history.
- In the editor, **All images** returns to the overview and the **Image 1**, **Image 2** buttons switch between images.
- Downloads always save every image (one file each, or one PDF with all of them). **Copy image** copies the image being edited.

## Options

Click the sliders icon at the top of the editor: the options open in a dialog over the screenshot, so you stay on the same page. Right-clicking the extension icon and choosing **Options** opens the same options as a page. The icon beside the sliders switches the theme. Changes save automatically.

![The options page in the light theme](docs/options.jpg)

| Option | Effect |
|---|---|
| Image format | PNG or JPEG for the main download button and automatic downloads |
| Paper size | "Fit to screenshot", A4 or US Letter, portrait or landscape, for PDF export |
| Folder | A folder inside your downloads folder to save into |
| Ask where to save | Shows a "Save as" dialog for each download |
| Download automatically | Saves the screenshot as soon as the capture finishes, without opening the editor |
| Fit copies to the Google Docs limit | Shrinks a copied image to 25,000,000 pixels so it can be pasted into Google Docs |
| Theme | System (default), Dark or Light |

## How it captures

- The page is scrolled one screen at a time and each screen is captured, then the pieces are joined.
- Fixed headers are kept only in the first screen and fixed footers only in the last, so they do not repeat down the image. Sticky elements are returned to their normal place during the capture.
- When a page scrolls inside one panel instead of the whole document, only that panel is stitched down the image. The header, side panels and footer around it are drawn once.
- If the page itself does not scroll but a large area inside it does (common in web apps), that area is scrolled instead.
- Pages that keep growing as they scroll are stopped after 120 screens, and the editor says so.

## Permissions

| Permission | Why |
|---|---|
| `activeTab`, `scripting` | Scroll and capture the tab you clicked the icon on, and only that tab |
| `storage` | Remember your options |
| `downloads` | Save files into the folder you chose, with or without a "Save as" dialog |

## Project layout

| File | Role |
|---|---|
| `manifest.json` | Extension manifest (Manifest V3) |
| `background.js` | Service worker: drives the capture and stores the frames |
| `popup.html`, `popup.js`, `popup.css` | Progress panel under the toolbar icon; starts the capture |
| `limits.js` | Size limits that decide when a page is split into several images |
| `content.js` | Runs in the page: scrolls it and hides repeating fixed elements |
| `result.html`, `result.js`, `result.css` | The editor tab: stitching, editing and export |
| `shapes.js` | Annotation shapes, drawn as SVG while editing and on canvas when saving |
| `pdf.js` | Small PDF writer |
| `options.html`, `options.js`, `options.css`, `settings.js` | Options page and stored settings |
| `ui.css`, `theme.js` | Shared design tokens, components and the light/dark theme |
| `db.js` | IndexedDB storage for captures |
| `tools/make_icons.py` | Draws the icons; run `python3 tools/make_icons.py` after changing it |

The screenshots in this README show a sample page made for the documentation.
