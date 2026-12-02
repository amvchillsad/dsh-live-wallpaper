# Live app background

Puts your own image, GIF animation or looping video behind the whole DeepSeek
Harness window, and makes the interface see-through so the background is actually
visible.

## Where to find it

Settings, then App background. The section sits at the end of the list.

## What you can set

- Show the background: turns the layer off without discarding the chosen file.
- Media: pick a file, drop it on the panel, or paste a direct http(s) or data
  address. A link is opened before it is applied, so a dead address is reported
  instead of leaving a black screen.
- Fit: fill the screen, fit inside, tile, or centre at original size. Video
  supports the first two.
- Picture treatment: strength, blur, darkening, saturation.
- Interface opacity: how much surface the columns keep. Cards for your own
  messages and for the answers can be switched separately; inline code gets a
  faint chip, code blocks stay solid.
- Veil and veil blur: a layer of the theme colour between the background and the
  interface. This is the contrast safety net over a busy picture.
- Hero whale: the ASCII whale on an empty session, from shipped look to hidden.
- Window buttons: the plate under minimize, restore and close follows the
  interface opacity.

## Storage and privacy

The media file lives in this page's IndexedDB, the sliders in localStorage; in
Desktop the page keeps a stable origin, so the choice survives restarts. The
plugin makes no network requests, except when a direct address is set. Files are
limited to 128 MB, and nothing is written to the DSH configuration.

## Limitations

Video plays muted, because browsers only autoplay muted media. Interface
transparency is bound to the shell's class names, so another DSH build may need
the selectors re-checked. The plugin assumes no other wallpaper plugin is active.
