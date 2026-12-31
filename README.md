# Full Page Snap

A Chrome extension that captures a screenshot of the entire page in one click, lets you crop and annotate it, and saves it as PNG, JPEG or PDF. Everything happens in your browser; nothing is uploaded.

![The editor with a rectangle, an arrow and a text note drawn on a captured page](docs/editor.jpg)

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
3. Keep the tab in front while the page scrolls. The icon shows the progress as a percentage.
4. The screenshot opens in a new tab, ready to edit or download.

Chrome does not let extensions capture its own pages (`chrome://…`) or the Chrome Web Store.

## Edit the screenshot

The toolbar above the screenshot holds every tool. The image on screen is exactly what will be saved.

| Tool | What it does | Key |
|---|---|---|
| Select | Click a shape to select it, drag to move it, press Delete to remove it | V |
| Crop | Drag over the part to keep, then click **Apply crop** or press Enter | C |
| Rectangle, Ellipse, Arrow, Line | Drag to draw | R, E, A, L |
| Text | Click where the text should start, type, press Enter | T |
| Colour, Thin / Medium / Thick | Set the colour and size of new shapes, or of the selected shape | |
| Frame | Add white padding, a border, and a line with the page URL and capture date | |
| Undo, Redo | Step back and forward through your changes | Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z |
| − / + | Zoom the view; the saved image keeps its full size | |

![A cropped screenshot with padding, a border and the URL line turned on in the Frame panel](docs/frame.jpg)

Edits are kept if you reload the tab. The last four captures are stored; older ones are removed automatically.

## Save or copy

- **Download PNG / Download JPEG** saves the image. The highlighted button uses the format chosen in the options.
- **Download PDF** saves a PDF, as one long page or split across paper-sized pages.
- **Copy image** puts the image on the clipboard.

Very long pages are saved as several image files, because browsers cannot build a single image that tall.

## Options

Click **Options** in the editor, or right-click the extension icon and choose **Options**. Changes save automatically.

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
| `content.js` | Runs in the page: scrolls it and hides repeating fixed elements |
| `result.html`, `result.js`, `result.css` | The editor tab: stitching, editing and export |
| `shapes.js` | Annotation shapes, drawn as SVG while editing and on canvas when saving |
| `pdf.js` | Small PDF writer |
| `options.html`, `options.js`, `options.css`, `settings.js` | Options page and stored settings |
| `ui.css`, `theme.js` | Shared design tokens, components and the light/dark theme |
| `db.js` | IndexedDB storage for captures |
| `tools/make_icons.py` | Draws the icons; run `python3 tools/make_icons.py` after changing it |

The screenshots in this README show a sample page made for the documentation.
