# dsh-live-wallpaper

**English** | [Русский](README.md)

A plugin for **DeepSeek Harness**: puts your own image, GIF animation or looping
video behind the whole app and makes the interface see-through, so the background
is actually visible.

- Version: **1.0.11**
- Tested on: DSH Desktop **0.2.2-rc.5**, Windows
- No dependencies: a bundle with a Client half (background layer + settings page)
  and an empty Host half
- License: MIT

## Installation

### 1. From GitHub (no build step)

```powershell
dsh plugin --profile desktop add github:amvchillsad/dsh-live-wallpaper
```

Or in the app: **Settings → Plugins → Add plugin** and paste
`amvchillsad/dsh-live-wallpaper`.

### 2. From an archive

Build the `.tgz` (see Development) and install it as a file - the profile then
holds a real copy, so the archive folder can be deleted afterwards:

```powershell
dsh plugin --profile desktop add "C:\path\to\dsh-live-wallpaper-1.0.11.tgz"
```

### 3. From a folder (for development)

Point the same field or command at this folder. The profile keeps a link: edits
apply after a reload, but the folder must not be moved or deleted.

After installing, restart the app (or reload the page with Ctrl+F5). The settings
section is **Settings → "App background"**.

## What it does

| Source | How to set it |
|---|---|
| Image (PNG, JPEG, WebP, AVIF, BMP, SVG) | pick a file, drop it on the panel, or paste a direct address |
| GIF animation | same; frames are never re-encoded, so the animation survives |
| Video (MP4, WebM, OGV, MOV) | pick a file or paste an address; plays muted and loops by default |
| Direct link | the "Address" field - `http(s)://` or `data:`; the address is opened first and applied only if the media really loads |

## Settings

- **Show the background** - hides the layer without discarding the chosen file.
- **Fit** - fill the screen, fit inside, tile, centre at original size (video
  supports the first two).
- **Background strength**, **Blur**, **Darken**, **Saturation** - treatment of the
  picture itself.
- **Interface opacity** - how much surface the app columns keep: the chat panel,
  the right column, the sidebar and the bottom status strip.
- **Chat cards opacity** - the message bubble, tool cards, attachments, approval
  cards and the composer. Inline code chips keep ~40 % of that value; code blocks
  stay opaque so code keeps its contrast.
- **Card for my messages** and **Card for answers** - turn the surface behind your
  own and the assistant's side of the conversation on or off separately.
- **Veil** and **Veil blur** - a layer of the theme colour between the background
  and the interface: raises text contrast and smooths busy areas. This is the
  "frosted glass" treatment.
- **Hero whale** - the ASCII whale behind an empty session headline: as shipped,
  fainter, more visible (in colour), or hidden.
- **Window buttons** - the plate under minimize/restore/close on Windows gets the
  same translucency as the interface.
- **Reset the background look** - restores defaults without deleting the file.
  **Remove** - a two-step removal of the stored file.

## Storage and privacy

- The media file lives in the page's **IndexedDB** (`dsh-live-wallpaper`),
  preferences in `localStorage` (`dsh.live-wallpaper/v1`). In Desktop the page
  runs on the stable `dsh-app://app` origin, so the choice survives restarts.
- The plugin makes no network requests, except when a direct address is set: the
  browser then loads the image or clip itself.
- Free space is checked before writing; a file is limited to 128 MB.
- Nothing is written to the DSH configuration and nothing is sent anywhere.

## Limitations

- Video plays without sound: browsers allow autoplay only for muted media.
- Interface transparency is bound to DSH shell class names (`_frame`,
  `_centerCol`, `_rightbarCol`, `_sidebarCol`, `_tabHost`, `_bottomRow`,
  `_root[data-phase]`, `_bubble_`, `_markdown_`, `_card`, `_ioCard`,
  `_composerSeat`, `_scrollFade`) and to the `data-phase`, `data-home-whale`,
  `data-ds-dark-theme`, `data-windows-titlebar` attributes. On another shell
  version they have to be re-checked: `tools/check-bundle.js` compares the list
  with the installed build.
- The plugin assumes no other wallpaper plugin is active. With
  `dsh-ui-wallpaper` installed its layer paints above this one; the settings page
  shows a warning - disable the other plugin.
- The appearance was verified against the installed build's CSS, not by eye:
  the development environment had no browser control.

## Development

```
index.js            Host half (empty)
client.js           background layer, settings page, storage
cordis.patch.yml    inserts the plugin row
locale/*.json       title and description for the plugin list
tools/              build and verification
```

```powershell
# build the installable archive (dist/dsh-live-wallpaper-<version>.tgz)
powershell -NoProfile -ExecutionPolicy Bypass -File tools\repack.ps1

# check manifest, locale, icon, syntax and selector agreement with the shell
powershell -NoProfile -ExecutionPolicy Bypass -File tools\asar-run.ps1 -Script tools\check-bundle.js

# run the Client half in a fake browser
powershell -NoProfile -ExecutionPolicy Bypass -File tools\asar-run.ps1 -Script tools\smoke-client.js
```

`asar-run.ps1` runs a script through the installed DSH Electron in Node mode:
that is the only way to read files inside `app.asar`, where the shell styles live.

## License

MIT, see [LICENSE](LICENSE).
