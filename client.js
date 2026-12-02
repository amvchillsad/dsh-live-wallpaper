/**
 * Client half of `dsh-live-wallpaper`.
 *
 * Paints a full-frame media layer behind the whole application and adds one
 * Settings page that owns every preference:
 *
 *   - image, GIF animation or looping video as the app background;
 *   - the file is kept as a Blob in IndexedDB (a GIF stays untouched, so it
 *     keeps animating) and the scalar preferences in `localStorage`;
 *   - the shell containers become see-through through the theme's own
 *     background tokens, so the wallpaper shows without flattening panels,
 *     bubbles or menus, which keep their opaque surfaces.
 *
 * Everything the layer needs is registered through `apply` and removed again on
 * unload, so disabling or removing the plugin restores the stock appearance.
 */
window.__ModuleLoader__.load({
  id: 'dsh-live-wallpaper',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const PLUGIN_ID = 'dsh-live-wallpaper'
    const NS = 'dsh-live-wallpaper'

    /** Preferences document. Bumping the version starts users from defaults. */
    const STORAGE_KEY = 'dsh.live-wallpaper/v1'
    /** Media bytes live in the page's own database, never in the preferences. */
    const DB_NAME = 'dsh-live-wallpaper'
    const DB_STORE = 'media'
    const DB_KEY = 'current'

    const LAYER_ID = 'dshw-media-layer'
    const VEIL_ID = 'dshw-veil-layer'
    const STYLE_ID = 'dshw-style'
    /** Marker attribute that switches every wallpaper-aware CSS rule on. */
    const MARK_ATTR = 'data-dshw'
    /** Marker attribute carrying the chosen presence of the hero whale. */
    const WHALE_ATTR = 'data-dshw-whale'
    /** Marker attributes carrying whether each side of the chat shows a card. */
    const CARD_USER_ATTR = 'data-dshw-card-user'
    const CARD_ASSISTANT_ATTR = 'data-dshw-card-assistant'
    /** Marker attribute of the community wallpaper plugin; both at once clash. */
    const FOREIGN_ATTR = 'data-dsh-wallpaper'
    const FOREIGN_LAYER_ID = 'dsh-wallpaper-layer'

    /** Guard against filling the whole storage quota with one clip. */
    const MAX_BYTES = 128 * 1024 * 1024
    /** Refuse a write that would leave less than this much headroom. */
    const QUOTA_HEADROOM = 1.2

    const FIT_MODES = ['cover', 'contain', 'tile', 'center']
    const VIDEO_FIT_MODES = ['cover', 'contain']
    /** Presence options for the hero whale canvas behind the headline. */
    const WHALE_MODES = ['default', 'soft', 'strong', 'hidden']
    const PRELOAD_TIMEOUT = 20000

    const DEFAULTS = Object.freeze({
      enabled: true,
      source: 'none',
      url: '',
      mediaName: '',
      mediaKind: '',
      mediaSize: 0,
      fit: 'cover',
      opacity: 100,
      blur: 0,
      dim: 0,
      saturate: 100,
      surface: 55,
      veil: 32,
      veilBlur: 14,
      chat: 78,
      videoLoop: true,
      videoSpeed: 100,
      /** Show a card behind the user's own messages. */
      cardUser: true,
      /** Show a card behind the assistant's answers. */
      cardAssistant: true,
      /**
       * The blank-session hero paints an ASCII whale on a canvas behind the
       * headline; it plays only when the empty area is clicked.
       * `default` keeps the shipped look, `soft`/`strong` retune its presence,
       * `hidden` removes it while the wallpaper is on.
       */
      whale: 'default',
    })

    /* ------------------------------------------------------------------ *
     * Preferences
     * ------------------------------------------------------------------ */

    /**
     * Clamp one numeric preference into its supported band.
     * @param value - candidate value from storage or a control.
     * @param min - lowest accepted value.
     * @param max - highest accepted value.
     * @param fallback - value used when the candidate is not a number.
     * @returns the clamped integer.
     */
    function clampInt(value, min, max, fallback) {
      const number = Math.round(Number(value))
      if (!Number.isFinite(number)) return fallback
      return Math.min(max, Math.max(min, number))
    }

    /**
     * Coerce arbitrary stored JSON into the current preference shape.
     * @param raw - parsed storage value.
     * @returns a complete, validated preference object.
     */
    function normalize(raw) {
      const source = raw !== null && typeof raw === 'object' ? raw : {}
      const mediaKind = source.mediaKind === 'video' || source.mediaKind === 'gif' || source.mediaKind === 'image'
        ? source.mediaKind
        : ''
      const fit = FIT_MODES.indexOf(source.fit) === -1 ? DEFAULTS.fit : source.fit
      const kindOfSource = source.source === 'file' || source.source === 'url' ? source.source : 'none'
      return {
        enabled: typeof source.enabled === 'boolean' ? source.enabled : DEFAULTS.enabled,
        source: kindOfSource,
        url: typeof source.url === 'string' ? source.url : DEFAULTS.url,
        mediaName: typeof source.mediaName === 'string' ? source.mediaName : DEFAULTS.mediaName,
        mediaKind,
        mediaSize: clampInt(source.mediaSize, 0, Number.MAX_SAFE_INTEGER, DEFAULTS.mediaSize),
        fit: mediaKind === 'video' && VIDEO_FIT_MODES.indexOf(fit) === -1 ? DEFAULTS.fit : fit,
        opacity: clampInt(source.opacity, 0, 100, DEFAULTS.opacity),
        blur: clampInt(source.blur, 0, 40, DEFAULTS.blur),
        dim: clampInt(source.dim, 0, 80, DEFAULTS.dim),
        saturate: clampInt(source.saturate, 0, 150, DEFAULTS.saturate),
        surface: clampInt(source.surface, 0, 100, DEFAULTS.surface),
        veil: clampInt(source.veil, 0, 80, DEFAULTS.veil),
        veilBlur: clampInt(source.veilBlur, 0, 40, DEFAULTS.veilBlur),
        chat: clampInt(source.chat, 0, 100, DEFAULTS.chat),
        videoLoop: typeof source.videoLoop === 'boolean' ? source.videoLoop : DEFAULTS.videoLoop,
        videoSpeed: clampInt(source.videoSpeed, 25, 200, DEFAULTS.videoSpeed),
        whale: WHALE_MODES.indexOf(source.whale) === -1 ? DEFAULTS.whale : source.whale,
        cardUser: typeof source.cardUser === 'boolean' ? source.cardUser : DEFAULTS.cardUser,
        cardAssistant: typeof source.cardAssistant === 'boolean' ? source.cardAssistant : DEFAULTS.cardAssistant,
      }
    }

    /**
     * Read the stored preferences, falling back to defaults on any failure.
     * @returns normalized preferences.
     */
    function loadPreferences() {
      try {
        const stored = window.localStorage.getItem(STORAGE_KEY)
        return normalize(stored === null ? {} : JSON.parse(stored))
      } catch (error) {
        console.warn('[live-wallpaper] preferences are unreadable, using defaults:', error)
        return normalize({})
      }
    }

    /**
     * Persist the current preferences. A full quota or a restricted page keeps
     * the session working; only the reload survival is lost.
     * @param preferences - complete preference object.
     * @returns true when the write succeeded.
     */
    function savePreferences(preferences) {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences))
        return true
      } catch (error) {
        console.warn('[live-wallpaper] preferences could not be saved:', error)
        return false
      }
    }

    /* ------------------------------------------------------------------ *
     * Controller: the single source of truth for the page and the layer
     * ------------------------------------------------------------------ */

    function createStore() {
      let state = loadPreferences()
      /** Problem code shown above the controls; not persisted. */
      let problem = ''
      let persistFailure = false
      let persistTimer = null
      const listeners = new Set()

      const notify = () => {
        for (const listener of [...listeners]) listener()
      }

      const persistNow = () => {
        if (persistTimer !== null) {
          clearTimeout(persistTimer)
          persistTimer = null
        }
        persistFailure = !savePreferences(state)
      }

      return {
        /** Current immutable preference object. */
        get() {
          return state
        },
        /** Subscribe to changes; returns the disposer. */
        subscribe(listener) {
          listeners.add(listener)
          return () => listeners.delete(listener)
        },
        /** True when the last write could not be persisted. */
        hasPersistFailure() {
          return persistFailure
        },
        /** Current problem code, or an empty string. */
        getProblem() {
          return problem
        },
        /** Show one problem; an empty code clears it. */
        reportProblem(code) {
          const next = typeof code === 'string' ? code : ''
          if (next === problem) return
          problem = next
          notify()
        },
        /** Write the preferences immediately instead of on the next tick. */
        flush() {
          if (persistTimer !== null) persistNow()
        },
        /**
         * Merge a patch into the preferences and repaint.
         * Dragging a slider fires this on every step, so the storage write is
         * coalesced; the layer still follows the pointer immediately.
         * @param patch - changed fields only.
         * @returns the new preferences.
         */
        patch(patch) {
          const next = normalize({ ...state, ...patch })
          const changed = Object.keys(next).some((key) => next[key] !== state[key])
          state = next
          if (changed) {
            if (persistTimer !== null) clearTimeout(persistTimer)
            persistTimer = setTimeout(persistNow, 250)
            if (typeof persistTimer === 'object' && persistTimer !== null && typeof persistTimer.unref === 'function') persistTimer.unref()
          }
          notify()
          return next
        },
      }
    }

    /* ------------------------------------------------------------------ *
     * Media storage (IndexedDB: Blobs, so GIF animation survives)
     * ------------------------------------------------------------------ */

    /** Bumped whenever the stored media is replaced, so a slow read cannot win. */
    let mediaGeneration = 0

    /**
     * Open the plugin's media database.
     * @returns promise of the database handle.
     */
    function openDatabase() {
      return new Promise((resolve, reject) => {
        const request = window.indexedDB.open(DB_NAME, 1)
        request.onupgradeneeded = () => {
          const database = request.result
          if (!database.objectStoreNames.contains(DB_STORE)) database.createObjectStore(DB_STORE)
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    }

    /**
     * Run one transaction against the media store.
     * @param mode - `readonly` or `readwrite`.
     * @param action - receives the object store.
     * @returns the request result once the transaction completes.
     */
    async function withStore(mode, action) {
      const database = await openDatabase()
      try {
        return await new Promise((resolve, reject) => {
          const transaction = database.transaction(DB_STORE, mode)
          const request = action(transaction.objectStore(DB_STORE))
          transaction.oncomplete = () => resolve(request === undefined ? undefined : request.result)
          transaction.onerror = () => reject(transaction.error)
          transaction.onabort = () => reject(transaction.error)
        })
      } finally {
        database.close()
      }
    }

    /**
     * Read the stored media record.
     * @returns the record, or null when nothing is stored or storage fails.
     */
    async function readMediaRecord() {
      try {
        const record = await withStore('readonly', (store) => store.get(DB_KEY))
        if (record === undefined || record === null || typeof record !== 'object') return null
        if (!(record.blob instanceof Blob)) return null
        return record
      } catch (error) {
        console.warn('[live-wallpaper] stored media is unreadable:', error)
        return null
      }
    }

    /**
     * Store one media file, replacing the previous one.
     * @param record - blob plus its descriptive fields.
     * @returns promise that settles when the transaction committed.
     */
    function writeMediaRecord(record) {
      return withStore('readwrite', (store) => store.put(record, DB_KEY))
    }

    /**
     * Drop the stored media bytes.
     * @returns promise that settles when the transaction committed.
     */
    function clearMediaRecord() {
      return withStore('readwrite', (store) => store.delete(DB_KEY))
    }

    /**
     * Check that the origin has room for one more file.
     * @param size - bytes about to be written.
     * @returns promise that rejects when the write would exhaust the quota.
     */
    async function assertQuota(size) {
      const storage = navigator.storage
      if (storage === undefined || typeof storage.estimate !== 'function') return
      try {
        const estimate = await storage.estimate()
        if (typeof estimate.quota !== 'number' || typeof estimate.usage !== 'number') return
        if (estimate.quota - estimate.usage < size * QUOTA_HEADROOM) {
          throw Object.assign(new Error('not enough room'), { code: 'storage' })
        }
      } catch (error) {
        if (error !== null && typeof error === 'object' && error.code === 'storage') throw error
        // An estimate that cannot be read must not block the feature.
      }
    }

    /**
     * Classify a picked file into the three supported media kinds.
     * @param file - the picked file.
     * @returns `image`, `gif`, `video` or an empty string when unsupported.
     */
    function detectKind(file) {
      const type = typeof file.type === 'string' ? file.type.toLowerCase() : ''
      const name = typeof file.name === 'string' ? file.name.toLowerCase() : ''
      if (type === 'image/gif' || (type === '' && name.endsWith('.gif'))) return 'gif'
      if (type.startsWith('video/') || /\.(mp4|webm|ogv|ogg|mov|m4v)$/.test(name)) return 'video'
      if (type.startsWith('image/') || /\.(png|jpe?g|webp|avif|bmp|svg)$/.test(name)) return 'image'
      return ''
    }

    /**
     * Guess the kind of a remote address by its extension.
     * @param url - pasted address.
     * @returns `video` for clip extensions, otherwise `image`.
     */
    function kindOfUrl(url) {
      return /\.(mp4|webm|ogv|ogg|mov|m4v)([?#]|$)/i.test(url) ? 'video' : 'image'
    }

    /**
     * Load an address into an image before it is used as the wallpaper.
     * @param url - direct media address.
     * @returns promise that rejects when the image cannot load.
     */
    function preloadImage(url) {
      return new Promise((resolve, reject) => {
        const image = new Image()
        const timer = setTimeout(() => reject(new Error('timeout')), PRELOAD_TIMEOUT)
        image.onload = () => {
          clearTimeout(timer)
          resolve()
        }
        image.onerror = () => {
          clearTimeout(timer)
          reject(new Error('image error'))
        }
        image.src = url
      })
    }

    /**
     * Read an address's metadata before it is used as the wallpaper.
     * @param url - direct media address.
     * @returns promise that rejects when the clip cannot be decoded or fetched.
     */
    function preloadVideo(url) {
      return new Promise((resolve, reject) => {
        const video = document.createElement('video')
        let settled = false
        const finish = (error) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          video.removeAttribute('src')
          if (typeof video.load === 'function') video.load()
          if (error === undefined) resolve()
          else reject(error)
        }
        const timer = setTimeout(() => finish(new Error('timeout')), PRELOAD_TIMEOUT)
        video.muted = true
        video.preload = 'metadata'
        video.onloadedmetadata = () => finish()
        video.onerror = () => finish(new Error('video error'))
        video.src = url
      })
    }

    /* ------------------------------------------------------------------ *
     * Backdrop layer
     * ------------------------------------------------------------------ */

    /** Object URL of the stored Blob; `null` until hydration finishes. */
    let mediaUrl = null
    /** Sink for problems detected by the layer itself (a refused playback). */
    let reportProblem = () => {}
    /**
     * Palette colour of the sidebar fill, read from the theme before this plugin
     * overrides it. `--dshw-sidebar` carries it so the column rules can mix it
     * once, while `<body>` overrides the original token for the window controls.
     */
    let sidebarPalette = ''
    /** Whether `<body>` currently carries this plugin's overlay override. */
    let overlayOverridden = false

    /**
     * Read the theme's sidebar fill as a resolved colour.
     *
     * The palette declares `--dsw-specific-sidebar-fill` on `<body>` (and on
     * `body[data-ds-dark-theme]` for the dark palette), which is exactly the
     * element this plugin overrides for the window controls. The inline value is
     * therefore lifted for the duration of one synchronous read - no paint can
     * happen in between, so nothing flashes - and restored right after.
     * @returns the colour, or an empty string when it cannot be read.
     */
    function readSidebarPalette() {
      const body = document.body
      if (body === null || typeof body.style === 'undefined') return ''
      if (typeof getComputedStyle !== 'function') return ''
      const style = body.style
      const hadGetter = typeof style.getPropertyValue === 'function'
      const previous = hadGetter ? style.getPropertyValue('--dsw-specific-sidebar-fill') : ''
      const restore = previous !== ''
      if (restore) style.removeProperty('--dsw-specific-sidebar-fill')
      let value = ''
      try {
        value = getComputedStyle(body).getPropertyValue('--dsw-specific-sidebar-fill')
      } catch (error) {
        value = ''
      }
      if (restore) style.setProperty('--dsw-specific-sidebar-fill', previous)
      return typeof value === 'string' ? value.trim() : ''
    }

    /**
     * Hand the window-control plate the same translucency as the interface.
     *
     * The desktop preload reads the computed `--dsw-specific-sidebar-fill` from a
     * probe inside `<body>` and forwards it to `setTitleBarOverlay`, so an inline
     * value on `<body>` is exactly the signal it listens for. The var stays off
     * `<root>` on purpose: the sidebar rules mix `--dshw-sidebar` themselves, and
     * a second inherited override would be mixed twice.
     * @param state - current preferences.
     * @returns void
     */
    function applyOverlayTint(state) {
      const body = document.body
      if (body === null) return
      try {
        body.style.setProperty(
          '--dsw-specific-sidebar-fill',
          `color-mix(in srgb, var(--dshw-sidebar, var(--dsw-alias-bg-base)) ${state.surface}%, transparent)`,
        )
        overlayOverridden = true
      } catch (error) {
        overlayOverridden = false
      }
    }

    /**
     * Restore the palette value the desktop shell expects when the wallpaper is off.
     * @returns void
     */
    function clearOverlayTint() {
      if (!overlayOverridden) return
      const body = document.body
      overlayOverridden = false
      if (body === null) return
      try {
        body.style.removeProperty('--dsw-specific-sidebar-fill')
      } catch (error) {
        // A page without inline style support keeps the last plate; harmless.
      }
    }

    /**
     * Create the stylesheet once.
     * @returns void
     */
    function ensureStyles() {
      if (document.getElementById(STYLE_ID) !== null) return
      const style = document.createElement('style')
      style.id = STYLE_ID
      style.dataset.plugin = PLUGIN_ID
      style.textContent = `
#${LAYER_ID} {
  position: fixed;
  inset: 0;
  z-index: -2;
  pointer-events: none;
  background-color: #0b0b0d;
  background-position: center center;
  background-repeat: no-repeat;
  background-size: cover;
  filter: blur(var(--dshw-blur, 0px)) saturate(var(--dshw-saturate, 1)) brightness(var(--dshw-brightness, 1));
  /* Overscan only while blurring: it keeps the blurred sampling away from the
     viewport edge, and must not shrink a fitted or centred image. */
  transform: scale(var(--dshw-scale, 1));
}
#${LAYER_ID} > video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
  object-position: center center;
}
#${VEIL_ID} {
  position: fixed;
  inset: 0;
  z-index: -1;
  pointer-events: none;
  /* Theme-aware veil: the base color at a user-chosen strength. It sets the
     contrast floor for text that sits directly on the wallpaper. */
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #ffffff) var(--dshw-veil, 32%), transparent);
  backdrop-filter: blur(var(--dshw-veil-blur, 14px));
  -webkit-backdrop-filter: blur(var(--dshw-veil-blur, 14px));
  transform: scale(1.03);
}
/* The canvas must let the layer through: the shell paints the app base color
   on the root element and on the body. */
html[${MARK_ATTR}="on"],
html[${MARK_ATTR}="on"] body {
  background-color: transparent !important;
  background-image: none !important;
}
/* Transparency is applied exactly once per region, on the container that owns
   that region's fill: the frame and the column bases are cleared instead,
   because every one of them would otherwise multiply its own alpha on top of
   the next and turn "55 %" into "91 %".

   The bottom row is the exception: nothing paints over it, and leaving it
   transparent put bare wallpaper next to the tinted column above it, which
   showed up as a hard horizontal seam above the status strip.

   The selectors match class-name suffixes, because every shell stylesheet is a
   CSS module with a build-specific prefix: _frame / _centerCol / _rightbarCol /
   _bottomRow come from the layout package, _tabHost from the web shell,
   _sidebarCol and _root from the layout and sidebar packages. */
html[${MARK_ATTR}="on"] [class*="_frame"],
html[${MARK_ATTR}="on"] [class*="_centerCol"],
html[${MARK_ATTR}="on"] [class*="_sidebarCol"] [class*="_root"] {
  background: transparent !important;
}
html[${MARK_ATTR}="on"] [class*="_tabHost"],
html[${MARK_ATTR}="on"] [class*="_rightbarCol"],
html[${MARK_ATTR}="on"] [class*="_bottomRow"] {
  background: color-mix(in srgb, var(--dsw-alias-bg-base) var(--dshw-surface, 55%), transparent) !important;
}
html[${MARK_ATTR}="on"] [class*="_sidebarCol"] {
  background: color-mix(in srgb, var(--dshw-sidebar, var(--dsw-alias-bg-base)) var(--dshw-surface, 55%), transparent) !important;
}
/* The Windows title bar strip is a pseudo-element of the frame, painted with
   the sidebar fill; without this rule it stays an opaque band at the top. It
   also carries the native window buttons: Electron paints their plate from the
   sidebar fill, so the plate follows the same translucency. */
[data-windows-titlebar] [class*="_frame"]::before {
  background: color-mix(in srgb, var(--dshw-sidebar, var(--dsw-alias-bg-base)) var(--dshw-surface, 55%), transparent) !important;
}
/* The conversation panel paints its own solid plate in the stock theme. Making
   it transparent hands the tint to the column behind it, and the veil's blur
   keeps the wallpaper smooth underneath, so text stays readable. The root
   always carries its phase attribute, which keeps this rule off other _root
   containers (the sidebar, chat rows, popovers).

   No backdrop-filter here on purpose: it would turn the panel into the
   containing block of every position: fixed descendant, and the chat hosts
   anchor-positioned menus. The veil already blurs the wallpaper globally. */
html[${MARK_ATTR}="on"] [class*="_root"][data-phase] {
  background: transparent !important;
}
/* Cards inside the chat follow the chat opacity: the composer card, tool cards,
   attachments and the message bubble.

   Fenced code blocks carry the same _card suffix, so they are excluded by
   content (a code block always renders a <pre>) and keep their own solid fill;
   the tool output cards keep their code-block colour and only lose their
   opacity. */
html[${MARK_ATTR}="on"] [class*="_root"][data-phase] [class*="_card"]:not(:has(pre)),
html[${MARK_ATTR}="on"] [class*="_root"][data-phase] [class*="_fileCard"] {
  background: color-mix(in srgb, var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1)) var(--dshw-chat, 78%), transparent) !important;
}
html[${MARK_ATTR}="on"] [class*="_root"][data-phase] [class*="_ioCard"] {
  background: color-mix(in srgb, var(--dsw-alias-markdown-code-block, var(--dsw-alias-bg-layer-1)) var(--dshw-chat, 78%), transparent) !important;
}
/* The message bubble is the surface a person reads as "the chat card"; it keeps
   its own tint and only becomes translucent.
   The selector ends with an underscore after "bubble" on purpose: the real bubble
   class is the shell's own bubble-hash class, while wrappers such as the
   bubbleWidth container and the plain question-reply bubble have no rounded
   background of their own - painting those drew a square box around the text. */
html[${MARK_ATTR}="on"] [class*="_bubble_"] {
  background: color-mix(in srgb, var(--dsw-specific-bubble, var(--dsw-alias-bg-layer-1)) var(--dshw-chat, 78%), transparent) !important;
}
/* "No card" for the reader's own messages: the bubble keeps its place in the
   flow but paints nothing. */
html[${MARK_ATTR}="on"][${CARD_USER_ATTR}="off"] [class*="_bubble_"] {
  background: transparent !important;
}
/* Pages with a sticky header (the plugin list is one) paint an opaque plate
   behind it, so the wallpaper stops right under the title bar. The plate is
   removed completely: the wallpaper runs under the header, and scrolled content
   is visible through it by design. */
html[${MARK_ATTR}="on"] [class*="_pageBar"][data-natural]::before {
  background: transparent !important;
  backdrop-filter: none !important;
}
/* The assistant answers are flat in the stock theme. Turning their card on wraps
   the rendered markdown body in the same tint, so both sides read alike; nested
   markdown inside another card or bubble is left alone to avoid a card in a card. */
html[${MARK_ATTR}="on"][${CARD_ASSISTANT_ATTR}="on"] [class*="_root"][data-phase] [class*="_markdown_"]:not([class*="_card"] *):not([class*="_bubble_"] *) {
  background: color-mix(in srgb, var(--dsw-specific-bubble, var(--dsw-alias-bg-layer-1)) var(--dshw-chat, 78%), transparent) !important;
  border-radius: var(--dsw-radius-lg, 12px);
  padding: 10px 14px !important;
  box-sizing: border-box;
  max-width: 100%;
}
/* Inline code is a solid chip in the stock theme (a dark grey fill). Over a
   wallpaper that fill turns every backticked fragment into a floating box, so
   the chip follows a fraction of the chat opacity: still visible as code, no
   longer a slab. Set the chat opacity to 0 and the chips disappear entirely. */
html[${MARK_ATTR}="on"] [class*="_root"][data-phase] :not(pre) > code {
  background-color: color-mix(in srgb, var(--dsw-alias-markdown-inline-code) var(--dshw-chip, 30%), transparent) !important;
}
/* The composer seat is a scrim that fades the scrolling conversation out under
   the composer card; the shipped version ends in the solid base colour, which
   painted a full-width dark slab over the wallpaper, and even a faint version of
   it left a visible seam. It is removed completely: the composer card itself is
   the only surface there. */
html[${MARK_ATTR}="on"] [class*="_composerSeat"] {
  background: transparent !important;
}
/* The list-to-footer fade in the sidebar ends in the raw sidebar colour, which
   paints an opaque strip over the wallpaper; fade into a fraction of the
   column's own translucency so the hint stays without the dark bar. */
html[${MARK_ATTR}="on"] [class*="_scrollFade"] {
  background: linear-gradient(to bottom, transparent, color-mix(in srgb, var(--dshw-sidebar, var(--dsw-alias-bg-base)) var(--dshw-fade, 22%), transparent)) !important;
}
/* The blank-session hero paints an ASCII whale on a canvas that carries a
   stable data attribute: it sits behind the headline and only plays on a blank
   click. Its opacity and grayscale are plain CSS, so they are retuned here. */
html[${MARK_ATTR}="on"] canvas[data-home-whale] {
  opacity: var(--dshw-whale-opacity, 0.18);
  filter: var(--dshw-whale-filter, grayscale());
}
html[${MARK_ATTR}="on"][data-dshw-whale="hidden"] canvas[data-home-whale] {
  display: none !important;
}
.dshw-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 2px 2px 24px;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif);
  font-size: 14px;
  line-height: 22px;
}
.dshw-lead { margin: 0; color: var(--dsw-alias-label-secondary); font-size: 13px; line-height: 20px; }
.dshw-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border: .5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 60%, transparent);
}
.dshw-cardTitle { font-size: 13px; font-weight: 600; line-height: 20px; }
.dshw-row { display: flex; align-items: center; justify-content: space-between; gap: 16px; }
.dshw-rowText { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.dshw-label { font-size: 13px; line-height: 20px; }
.dshw-hint { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 18px; }
.dshw-warn { color: var(--dsw-alias-state-warn-primary); font-size: 12px; line-height: 18px; }
.dshw-error { color: var(--dsw-alias-state-error-primary); font-size: 12px; line-height: 18px; }
.dshw-ok { color: var(--dsw-alias-state-success-primary); font-size: 12px; line-height: 18px; }
.dshw-drop {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 132px;
  padding: 14px;
  border: 1px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md, 10px);
  background: color-mix(in srgb, var(--dsw-alias-bg-base) 45%, transparent);
  cursor: pointer;
  text-align: center;
  transition: border-color .15s ease, background .15s ease;
}
.dshw-drop:hover, .dshw-drop[data-active="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 8%, transparent);
}
.dshw-drop:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dshw-drop[aria-busy="true"] { cursor: progress; opacity: .75; }
.dshw-drop img { max-width: 100%; max-height: 96px; border-radius: var(--dsw-radius-sm, 6px); }
.dshw-dropStrong { font-size: 13px; font-weight: 600; }
.dshw-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.dshw-button {
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  padding: 5px 12px;
  border: .5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 6px);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2) 70%, transparent);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}
.dshw-button:hover:not(:disabled) { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.dshw-button:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
.dshw-button:disabled { opacity: .5; cursor: default; }
.dshw-button[data-danger="true"]:hover:not(:disabled) { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dshw-button[data-armed="true"] { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.dshw-field { display: flex; flex-direction: column; gap: 6px; }
.dshw-urlRow { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.dshw-input, .dshw-select {
  font-family: inherit;
  font-size: 13px;
  line-height: 20px;
  min-width: 0;
  padding: 5px 8px;
  border: .5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm, 6px);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}
.dshw-input { flex: 1 1 200px; }
.dshw-input:focus-visible, .dshw-select:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 1px; }
.dshw-sliderRow { display: grid; grid-template-columns: minmax(96px, 1fr) auto; align-items: center; gap: 10px; flex: 0 1 200px; }
.dshw-slider { width: 100%; min-width: 96px; accent-color: var(--dsw-alias-brand-primary); }
.dshw-value { text-align: right; font-size: 12px; color: var(--dsw-alias-label-secondary); min-width: 38px; }
.dshw-switch {
  position: relative;
  flex: 0 0 auto;
  width: 40px;
  height: 24px;
  padding: 0;
  border: .5px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 30%, transparent);
  cursor: pointer;
  transition: background .15s ease;
}
.dshw-switch[aria-checked="true"] { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.dshw-switch::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #fff;
  transition: transform .15s ease;
}
.dshw-switch[aria-checked="true"]::after { transform: translateX(16px); }
.dshw-switch:focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
@media (max-width: 520px) {
  .dshw-row { flex-direction: column; align-items: stretch; gap: 8px; }
  .dshw-sliderRow { flex: 1 1 auto; grid-template-columns: minmax(0, 1fr) auto; }
  .dshw-urlRow .dshw-button { flex: 1 1 100%; }
}
`
      document.head.appendChild(style)
    }

    /**
     * Write the numeric preferences as CSS custom properties on the root.
     * Values are written in exactly one place: an intermediate layer declaring
     * them would shadow the root value and silently break the sliders.
     * @param root - document root element.
     * @param state - current preferences.
     * @returns void
     */
    function writeVariables(root, state) {
      root.style.setProperty('--dshw-surface', `${state.surface}%`)
      root.style.setProperty('--dshw-veil', `${state.veil}%`)
      root.style.setProperty('--dshw-veil-blur', `${state.veilBlur}px`)
      root.style.setProperty('--dshw-blur', `${state.blur}px`)
      root.style.setProperty('--dshw-saturate', String(state.saturate / 100))
      root.style.setProperty('--dshw-brightness', String((100 - state.dim) / 100))
      root.style.setProperty('--dshw-scale', state.blur > 0 ? '1.04' : '1')
      root.style.setProperty('--dshw-chat', `${state.chat}%`)
      // Inline code chips only need a hint of their stock fill over a wallpaper.
      root.style.setProperty('--dshw-chip', `${Math.round(state.chat * 0.4)}%`)
      // The sidebar list fade only hints at hidden content; at the column's own
      // opacity it reads as an opaque bar, so it stays well below it.
      root.style.setProperty('--dshw-fade', `${Math.min(60, Math.round(state.surface * 0.4))}%`)
      if (sidebarPalette !== '') root.style.setProperty('--dshw-sidebar', sidebarPalette)
      // The hero whale is already faint; the presets move it between barely
      // there and clearly readable, and "hidden" is handled by an attribute.
      root.style.setProperty('--dshw-whale-opacity', state.whale === 'soft' ? '0.1' : state.whale === 'strong' ? '0.4' : '0.18')
      root.style.setProperty('--dshw-whale-filter', state.whale === 'strong' ? 'none' : 'grayscale()')
    }

    /**
     * Remove every variable this plugin owns from the root.
     * @param root - document root element.
     * @returns void
     */
    function clearVariables(root) {
      for (const name of ['--dshw-surface', '--dshw-veil', '--dshw-veil-blur', '--dshw-blur', '--dshw-saturate', '--dshw-brightness', '--dshw-scale', '--dshw-chat', '--dshw-chip', '--dshw-fade', '--dshw-sidebar', '--dshw-whale-opacity', '--dshw-whale-filter']) {
        root.style.removeProperty(name)
      }
    }

    /**
     * Create the media layer as the first body child.
     * @param body - document body.
     * @returns the layer element.
     */
    function ensureLayer(body) {
      let layer = document.getElementById(LAYER_ID)
      if (layer !== null) return layer
      layer = document.createElement('div')
      layer.id = LAYER_ID
      layer.setAttribute('aria-hidden', 'true')
      if (typeof body.prepend === 'function') body.prepend(layer)
      else body.insertBefore(layer, body.firstChild)
      return layer
    }

    /**
     * Create the veil directly after the media layer: it must sit above the
     * media and below the interface, which equal negative z-index values
     * resolve by DOM order.
     * @param body - document body.
     * @param layer - the media layer.
     * @returns the veil element.
     */
    function ensureVeil(body, layer) {
      let veil = document.getElementById(VEIL_ID)
      if (veil !== null) return veil
      veil = document.createElement('div')
      veil.id = VEIL_ID
      veil.setAttribute('aria-hidden', 'true')
      body.insertBefore(veil, layer.nextSibling)
      return veil
    }

    /**
     * Attach or reuse the `<video>` inside the media layer.
     * @param layer - the media layer.
     * @returns the video element.
     */
    function ensureVideo(layer) {
      let video = layer.querySelector('video')
      if (video !== null) return video
      video = document.createElement('video')
      video.muted = true
      video.defaultMuted = true
      video.autoplay = true
      video.playsInline = true
      video.setAttribute('muted', '')
      video.setAttribute('playsinline', '')
      video.setAttribute('aria-hidden', 'true')
      video.preload = 'auto'
      // A codec the engine refuses is the one failure the layer can detect on
      // its own; without this the frame would simply stay black.
      video.addEventListener('error', () => reportProblem('playback'))
      layer.appendChild(video)
      return video
    }

    /**
     * Point the video at its source and keep it playing.
     * @param video - the layer's video element.
     * @param src - object URL or remote address.
     * @param state - current preferences.
     * @returns void
     */
    function applyVideo(video, src, state) {
      if (video.dataset.dshwSrc !== src) {
        video.dataset.dshwSrc = src
        video.src = src
      }
      video.loop = state.videoLoop
      const rate = Math.min(2, Math.max(0.25, state.videoSpeed / 100))
      try {
        video.playbackRate = rate
      } catch (error) {
        // A rate the engine refuses keeps the previous playback speed.
      }
      const start = () => {
        if (video.paused === false && video.ended !== true) return
        const attempt = video.play()
        if (attempt !== undefined && typeof attempt.catch === 'function') attempt.catch(() => {})
      }
      if (video.readyState >= 2) start()
      else if (video.dataset.dshwStart !== '1') {
        // One pending listener per element: the layer repaints on every slider
        // move, and stacking listeners there would leak.
        video.dataset.dshwStart = '1'
        video.addEventListener('loadeddata', () => {
          delete video.dataset.dshwStart
          start()
        }, { once: true })
      }
    }

    /**
     * Resolve the active media for the current preferences.
     * @param state - current preferences.
     * @returns `{ kind, src }` or null when nothing is displayable yet.
     */
    function resolveMedia(state) {
      if (state.source === 'file') {
        if (mediaUrl === null) return null
        return { kind: state.mediaKind === 'video' ? 'video' : 'image', src: mediaUrl }
      }
      if (state.source === 'url') {
        const url = state.url.trim()
        if (url === '') return null
        return { kind: kindOfUrl(url), src: url }
      }
      return null
    }

    /**
     * Paint the current preferences, creating or removing the layer as needed.
     * @param state - current preferences.
     * @returns void
     */
    function paint(state) {
      const root = document.documentElement
      const body = document.body
      if (root === null || body === null) return

      const media = resolveMedia(state)
      const active = state.enabled && media !== null

      if (!active) {
        root.removeAttribute(MARK_ATTR)
        root.removeAttribute(WHALE_ATTR)
        root.removeAttribute(CARD_USER_ATTR)
        root.removeAttribute(CARD_ASSISTANT_ATTR)
        clearVariables(root)
        document.getElementById(LAYER_ID)?.remove()
        document.getElementById(VEIL_ID)?.remove()
        clearOverlayTint()
        return
      }

      root.setAttribute(MARK_ATTR, 'on')
      root.setAttribute(WHALE_ATTR, state.whale)
      root.setAttribute(CARD_USER_ATTR, state.cardUser ? 'on' : 'off')
      root.setAttribute(CARD_ASSISTANT_ATTR, state.cardAssistant ? 'on' : 'off')
      writeVariables(root, state)
      applyOverlayTint(state)

      const layer = ensureLayer(body)
      ensureVeil(body, layer)

      if (media.kind === 'video') {
        layer.style.backgroundImage = 'none'
        const video = ensureVideo(layer)
        video.style.objectFit = state.fit === 'contain' ? 'contain' : 'cover'
        applyVideo(video, media.src, state)
      } else {
        for (const video of layer.querySelectorAll('video')) video.remove()
        layer.style.backgroundImage = `url("${media.src.replace(/"/g, '%22')}")`
        layer.style.backgroundRepeat = state.fit === 'tile' ? 'repeat' : 'no-repeat'
        layer.style.backgroundSize = state.fit === 'cover' ? 'cover' : state.fit === 'contain' ? 'contain' : 'auto'
      }
      layer.style.opacity = String(state.opacity / 100)
    }

    /* ------------------------------------------------------------------ *
     * Locale
     * ------------------------------------------------------------------ */

    const DICTIONARY = {
      en: {
        'section.nav': 'App background',
        lead: 'Use your own image, GIF animation or looping video behind the whole app.',
        enable: 'Show the background',
        enableHint: 'Turn off to return to the stock appearance without losing the chosen media.',
        'source.title': 'Media',
        'source.choose': 'Choose a file',
        'source.remove': 'Remove',
        'source.removeConfirm': 'Remove the background?',
        'source.empty': 'Drop an image, GIF or video here, or click to choose one',
        'source.emptyHint': 'Stored on this computer only. Images and GIFs up to 128 MB; videos play muted and looped.',
        'source.file': 'Current media',
        'source.url': 'Address',
        'source.apply': 'Apply address',
        'source.urlHint': 'A direct http://, https:// or data: address also works. The address is opened before it is applied.',
        'kind.image': 'image',
        'kind.gif': 'GIF animation',
        'kind.video': 'video',
        'look.title': 'Look of the background',
        fit: 'Fit',
        'fit.cover': 'Fill the screen',
        'fit.contain': 'Fit inside',
        'fit.tile': 'Tile',
        'fit.center': 'Center at original size',
        'fit.videoHint': 'A video fills the screen or fits inside; tiling does not apply.',
        opacity: 'Background strength',
        blur: 'Blur',
        dim: 'Darken',
        saturate: 'Saturation',
        'view.title': 'Interface',
        surface: 'Interface opacity',
        'surface.hint': 'Lower values show more of the background. Panels, bubbles and menus keep their own surfaces.',
        'veil': 'Veil',
        'veil.hint': 'A layer of the theme colour between the background and the interface; it keeps text readable.',
        'veilBlur': 'Veil blur',
        'chat': 'Chat cards opacity',
        'chat.hint': 'How much surface the composer, the tool cards and the inline code chips keep. The chat panel itself is already see-through.',
        cardUser: 'Card for my messages',
        'cardUser.hint': 'The bubble behind what you write. Turn it off to leave the text without a card.',
        cardAssistant: 'Card for answers',
        'cardAssistant.hint': 'Paints the assistant answers on the same card, so both sides read alike.',
        whale: 'Hero whale',
        'whale.hint': 'The ASCII whale behind the headline of an empty session; it plays when you click the empty area.',
        'whale.default': 'As shipped',
        'whale.soft': 'Fainter',
        'whale.strong': 'More visible, in colour',
        'whale.hidden': 'Hide it',
        'video.title': 'Playback',
        'video.loop': 'Loop the video',
        'video.speed': 'Speed',
        'action.reset': 'Reset the background look',
        'status.saved': 'Saved',
        'status.saving': 'Saving…',
        'status.removed': 'Background removed',
        'error.tooLarge': 'That file is larger than 128 MB. Pick a smaller one.',
        'error.unsupported': 'That file type is not supported. Use an image, a GIF or a video.',
        'error.storage': 'The file could not be stored locally: no room left or storage is blocked.',
        'error.url': 'That address could not be opened. Check the link or use the file picker.',
        'error.playback': 'The video does not play: the engine refused autoplay or the codec is unsupported.',
        'error.missing': 'The stored background file is gone. Choose the media again.',
        'error.persist': 'Preferences could not be saved; they hold until the page reloads.',
        'contrast.warn': 'Very transparent: text on the background can be hard to read. Raise the interface opacity or the veil.',
        'conflict.warn': 'Another wallpaper plugin is installed and paints over this one. Disable it in Settings → Plugins.',
      },
      ru: {
        'section.nav': 'Фон приложения',
        lead: 'Своё изображение, GIF-анимация или зацикленное видео позади всего интерфейса.',
        enable: 'Показывать фон',
        enableHint: 'Выключи - и вернётся штатный вид, а выбранный файл останется на месте.',
        'source.title': 'Медиа',
        'source.choose': 'Выбрать файл',
        'source.remove': 'Убрать',
        'source.removeConfirm': 'Убрать фон?',
        'source.empty': 'Перетащи сюда картинку, GIF или видео либо нажми, чтобы выбрать файл',
        'source.emptyHint': 'Хранится только на этом компьютере. Изображения и GIF до 128 МБ, видео играет без звука и по кругу.',
        'source.file': 'Текущий файл',
        'source.url': 'Адрес',
        'source.apply': 'Применить адрес',
        'source.urlHint': 'Подойдёт и прямая ссылка http://, https:// или data:. Адрес сначала открывается и только потом применяется.',
        'kind.image': 'изображение',
        'kind.gif': 'GIF-анимация',
        'kind.video': 'видео',
        'look.title': 'Вид фона',
        fit: 'Заполнение',
        'fit.cover': 'Заполнить экран',
        'fit.contain': 'Вписать целиком',
        'fit.tile': 'Мозаикой',
        'fit.center': 'По центру без масштаба',
        'fit.videoHint': 'Видео заполняет экран или вписывается целиком; мозаика к нему не применяется.',
        opacity: 'Насыщенность фона',
        blur: 'Размытие',
        dim: 'Затемнение',
        saturate: 'Насыщенность цвета',
        'view.title': 'Интерфейс',
        surface: 'Непрозрачность интерфейса',
        'surface.hint': 'Чем меньше, тем сильнее виден фон. Панели, пузыри сообщений и меню сохраняют свою подложку.',
        veil: 'Дымка',
        'veil.hint': 'Слой цвета темы между фоном и интерфейсом - держит текст читаемым.',
        'veilBlur': 'Размытие дымки',
        chat: 'Непрозрачность карточек чата',
        'chat.hint': 'Сколько подложки оставляют композер, карточки инструментов и плашки инлайн-кода. Сама панель чата уже прозрачная.',
        cardUser: 'Карточка моих сообщений',
        'cardUser.hint': 'Подложка-пузырь под тем, что пишешь ты. Выключи - текст останется без карточки.',
        cardAssistant: 'Карточка ответов',
        'cardAssistant.hint': 'Кладёт ответы ассистента на такую же карточку, чтобы обе стороны выглядели одинаково.',
        whale: 'Кит на главном экране',
        'whale.hint': 'ASCII-кит за заголовком пустой сессии; он «выныривает» при клике по пустому месту.',
        'whale.default': 'Как в штатной теме',
        'whale.soft': 'Тише',
        'whale.strong': 'Заметнее, в цвете',
        'whale.hidden': 'Скрыть',
        'video.title': 'Воспроизведение',
        'video.loop': 'Повторять видео',
        'video.speed': 'Скорость',
        'action.reset': 'Сбросить вид фона',
        'status.saved': 'Сохранено',
        'status.saving': 'Сохраняю…',
        'status.removed': 'Фон убран',
        'error.tooLarge': 'Файл больше 128 МБ. Возьми поменьше.',
        'error.unsupported': 'Такой тип файла не поддерживается. Нужна картинка, GIF или видео.',
        'error.storage': 'Файл не удалось сохранить локально: кончилось место или хранилище заблокировано.',
        'error.url': 'Адрес не открылся. Проверь ссылку или выбери файл.',
        'error.playback': 'Видео не играет: движок отклонил автозапуск или кодек не поддержан.',
        'error.missing': 'Сохранённый файл фона пропал. Выбери медиа заново.',
        'error.persist': 'Настройки не сохранились, но работают до перезагрузки страницы.',
        'contrast.warn': 'Слишком прозрачно: текст на фоне может читаться хуже. Подними непрозрачность интерфейса или дымку.',
        'conflict.warn': 'Установлен другой плагин обоев, и его слой перекрывает этот. Отключи его в «Настройки → Плагины».',
      },
    }

    /**
     * Register the namespace and return its translator. A missing locale service
     * falls back to the built-in Russian dictionary.
     * @param ctx - client plugin context.
     * @returns translator function.
     */
    /**
     * Register this plugin's dictionaries and bind a translator.
     *
     * `locale.register` throws when the namespace already carries that language,
     * which happens whenever the module is applied a second time in the same page
     * (a hot reload). Each language is therefore registered on its own, and the
     * failure to re-register must never cost us `bind`: without the bound
     * translator the whole page falls back to the built-in copy instead of the
     * active language.
     * @param ctx - client plugin context.
     * @returns the translator and a disposer removing the registered dictionaries.
     */
    function bindLocale(ctx) {
      const emergency = (key) => DICTIONARY.ru[key] ?? DICTIONARY.en[key] ?? key
      const locale = ctx.locale
      if (locale === undefined || typeof locale.bind !== 'function') {
        return { translate: emergency, dispose: () => {} }
      }
      const disposers = []
      if (typeof locale.register === 'function') {
        for (const language of ['en', 'ru']) {
          try {
            const dispose = locale.register(NS, language, DICTIONARY[language])
            if (typeof dispose === 'function') disposers.push(dispose)
          } catch (error) {
            // Already registered by a previous application of this module.
          }
        }
      }
      let translate = emergency
      try {
        translate = locale.bind(NS)
      } catch (error) {
        console.warn('[live-wallpaper] locale service refused to bind, using built-in copy:', error)
      }
      return {
        translate,
        dispose: () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch (error) {
              // A dictionary already gone is not an error worth reporting.
            }
          }
        },
      }
    }

    /* ------------------------------------------------------------------ *
     * Settings page
     * ------------------------------------------------------------------ */

    /**
     * Format a byte count for the media summary line.
     * @param bytes - file size.
     * @returns human readable size.
     */
    function formatSize(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) return ''
      if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    }

    /**
     * Is the other wallpaper plugin painting right now?
     * @returns true when its marker or layer is present.
     */
    function foreignWallpaperActive() {
      if (document.getElementById(FOREIGN_LAYER_ID) !== null) return true
      return document.documentElement.hasAttribute(FOREIGN_ATTR)
    }

    function createPage(store, t, actions) {
      /**
       * One labelled slider row.
       */
      function Slider(props) {
        const { id, label, hint, value, min, max, step, suffix, onChange } = props
        return h('div', { className: 'dshw-row' },
          h('div', { className: 'dshw-rowText' },
            h('label', { className: 'dshw-label', htmlFor: id }, label),
            hint === '' ? null : h('div', { className: 'dshw-hint' }, hint)),
          h('div', { className: 'dshw-sliderRow' },
            h('input', {
              id,
              className: 'dshw-slider',
              type: 'range',
              min,
              max,
              step,
              value,
              'aria-valuetext': `${value}${suffix}`,
              onChange: (event) => onChange(Number(event.target.value)),
            }),
            h('div', { className: 'dshw-value', 'aria-hidden': 'true' }, `${value}${suffix}`)))
      }

      /**
       * The Settings page itself.
       */
      return function WallpaperPage() {
        const state = useSyncExternalStore(store.subscribe, store.get, store.get)
        const [busy, setBusy] = useState(false)
        const [error, setError] = useState('')
        const [notice, setNotice] = useState('')
        const [dragging, setDragging] = useState(false)
        const [armed, setArmed] = useState(false)
        const [conflict, setConflict] = useState(false)
        const [urlDraft, setUrlDraft] = useState(state.source === 'url' ? state.url : '')
        const fileInput = useRef(null)

        const mediaKind = state.source === 'url'
          ? (state.url === '' ? '' : kindOfUrl(state.url))
          : state.mediaKind
        const isVideo = mediaKind === 'video'
        const problem = store.getProblem()

        // The panel owns the draft address only while the user is typing it.
        useEffect(() => {
          setUrlDraft(state.source === 'url' ? state.url : '')
        }, [state.source, state.url])

        // A clip cannot be tiled: keep the stored fit valid for the media.
        useEffect(() => {
          if (isVideo && VIDEO_FIT_MODES.indexOf(state.fit) === -1) store.patch({ fit: 'cover' })
        }, [isVideo, state.fit])

        // The other wallpaper plugin, if present, paints above this layer.
        useEffect(() => {
          setConflict(foreignWallpaperActive())
          const observer = new MutationObserver(() => setConflict(foreignWallpaperActive()))
          observer.observe(document.documentElement, { attributes: true, attributeFilter: [FOREIGN_ATTR] })
          return () => observer.disconnect()
        }, [state.enabled, store])

        useEffect(() => {
          if (notice === '') return undefined
          const timer = setTimeout(() => setNotice(''), 2600)
          return () => clearTimeout(timer)
        }, [notice])

        useEffect(() => {
          if (!armed) return undefined
          const timer = setTimeout(() => setArmed(false), 4000)
          return () => clearTimeout(timer)
        }, [armed])

        const run = useCallback(async (task) => {
          setBusy(true)
          setError('')
          setNotice('')
          store.reportProblem('')
          try {
            await task()
          } catch (failure) {
            const code = failure !== null && typeof failure === 'object' && typeof failure.code === 'string'
              ? failure.code
              : 'storage'
            setError(code)
          } finally {
            setBusy(false)
          }
        }, [])

        const chooseFile = useCallback((file) => {
          if (file === undefined || file === null) return
          return run(async () => {
            if (file.size > MAX_BYTES) throw Object.assign(new Error('too large'), { code: 'tooLarge' })
            const kind = detectKind(file)
            if (kind === '') throw Object.assign(new Error('unsupported'), { code: 'unsupported' })
            await assertQuota(file.size)
            try {
              await writeMediaRecord({
                blob: file,
                name: typeof file.name === 'string' ? file.name : '',
                kind,
                mime: typeof file.type === 'string' ? file.type : '',
                size: file.size,
                savedAt: Date.now(),
              })
            } catch (failure) {
              console.warn('[live-wallpaper] media could not be stored:', failure)
              throw Object.assign(new Error('storage'), { code: 'storage' })
            }
            actions.adoptMedia(file, kind)
            store.patch({
              source: 'file',
              enabled: true,
              mediaName: typeof file.name === 'string' ? file.name : '',
              mediaKind: kind,
              mediaSize: file.size,
            })
            setNotice(t('status.saved'))
          })
        }, [run, t])

        const removeMedia = useCallback(() => {
          if (!armed) {
            setArmed(true)
            return
          }
          setArmed(false)
          return run(async () => {
            await actions.forgetMedia()
            store.patch({ source: 'none', url: '', mediaName: '', mediaKind: '', mediaSize: 0 })
            setNotice(t('status.removed'))
          })
        }, [armed, run, t])

        const applyUrl = useCallback(() => run(async () => {
          const url = urlDraft.trim()
          if (url === '') {
            // An empty field only clears the address, never the stored file.
            store.patch({ source: state.source === 'file' ? 'file' : 'none', url: '' })
            setNotice(t('status.saved'))
            return
          }
          if (!/^(https?:\/\/|data:)/i.test(url)) throw Object.assign(new Error('bad address'), { code: 'url' })
          try {
            if (kindOfUrl(url) === 'video') await preloadVideo(url)
            else await preloadImage(url)
          } catch (failure) {
            console.warn('[live-wallpaper] the address did not load:', failure)
            throw Object.assign(new Error('unreachable address'), { code: 'url' })
          }
          // The stored file stays: switching to an address must not destroy it.
          store.patch({ source: 'url', url, enabled: true, mediaKind: '', mediaSize: 0 })
          setNotice(t('status.saved'))
        }), [run, urlDraft, state.source, t])

        const resetControls = useCallback(() => {
          store.patch({
            fit: DEFAULTS.fit,
            opacity: DEFAULTS.opacity,
            blur: DEFAULTS.blur,
            dim: DEFAULTS.dim,
            saturate: DEFAULTS.saturate,
            surface: DEFAULTS.surface,
            veil: DEFAULTS.veil,
            veilBlur: DEFAULTS.veilBlur,
            chat: DEFAULTS.chat,
            videoLoop: DEFAULTS.videoLoop,
            videoSpeed: DEFAULTS.videoSpeed,
            whale: DEFAULTS.whale,
            cardUser: DEFAULTS.cardUser,
            cardAssistant: DEFAULTS.cardAssistant,
          })
          setNotice(t('status.saved'))
        }, [t])

        const hasMedia = state.source === 'url'
          ? state.url !== ''
          : state.source === 'file'
        const persistWarning = store.hasPersistFailure()
        const contrastWarning = state.enabled && state.surface < 30 && state.veil < 15
        const message = error !== '' ? t(`error.${error}`) : problem !== '' ? t(`error.${problem}`) : ''

        const previewImage = mediaKind !== 'video' && state.source === 'file' && mediaUrlAvailable()
          ? mediaUrlForPreview()
          : mediaKind !== 'video' && state.source === 'url' && state.url !== ''
            ? state.url
            : ''

        const dropZone = h('div', {
          className: 'dshw-drop',
          role: 'button',
          tabIndex: 0,
          'aria-busy': busy ? 'true' : 'false',
          'data-active': dragging ? 'true' : 'false',
          onClick: () => { if (!busy) fileInput.current?.click() },
          onKeyDown: (event) => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            if (!busy) fileInput.current?.click()
          },
          onDragOver: (event) => {
            event.preventDefault()
            event.stopPropagation()
            setDragging(true)
          },
          onDragLeave: (event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            setDragging(false)
          },
          onDrop: (event) => {
            event.preventDefault()
            // The shell owns a frame-wide file-drop handler; a file dropped on
            // this panel belongs to the wallpaper, not to the chat composer.
            event.stopPropagation()
            setDragging(false)
            if (busy) return
            const file = event.dataTransfer?.files?.[0]
            chooseFile(file)
          },
        },
        previewImage === '' ? null : h('img', {
          src: previewImage,
          alt: '',
          onError: () => setError('url'),
        }),
        h('div', { className: 'dshw-dropStrong' }, hasMedia ? t('source.file') : t('source.empty')),
        hasMedia
          ? h('div', { className: 'dshw-hint' },
            `${state.source === 'url' ? state.url : state.mediaName || t('source.file')} · ${t(`kind.${mediaKind === 'video' ? 'video' : mediaKind === 'gif' ? 'gif' : 'image'}`)}${state.source === 'file' && state.mediaSize > 0 ? ` · ${formatSize(state.mediaSize)}` : ''}`)
          : h('div', { className: 'dshw-hint' }, t('source.emptyHint')))

        return h('div', { className: 'dshw-page' },
          h('p', { className: 'dshw-lead' }, t('lead')),

          conflict ? h('div', { className: 'dshw-warn', role: 'status' }, t('conflict.warn')) : null,

          h('section', { className: 'dshw-card' },
            h('div', { className: 'dshw-row' },
              h('div', { className: 'dshw-rowText' },
                h('div', { className: 'dshw-label' }, t('enable')),
                h('div', { className: 'dshw-hint' }, t('enableHint'))),
              h('button', {
                type: 'button',
                className: 'dshw-switch',
                role: 'switch',
                'aria-checked': state.enabled ? 'true' : 'false',
                'aria-label': t('enable'),
                onClick: () => store.patch({ enabled: !state.enabled }),
              }))),

          h('section', { className: 'dshw-card' },
            h('div', { className: 'dshw-cardTitle' }, t('source.title')),
            dropZone,
            h('input', {
              ref: fileInput,
              type: 'file',
              accept: 'image/*,video/*',
              style: { display: 'none' },
              onChange: (event) => {
                const file = event.target.files?.[0]
                chooseFile(file)
                event.target.value = ''
              },
            }),
            h('div', { className: 'dshw-actions' },
              h('button', {
                type: 'button',
                className: 'dshw-button',
                disabled: busy,
                onClick: () => fileInput.current?.click(),
              }, t('source.choose')),
              h('button', {
                type: 'button',
                className: 'dshw-button',
                'data-danger': 'true',
                'data-armed': armed ? 'true' : 'false',
                disabled: busy || !hasMedia,
                onClick: removeMedia,
              }, armed ? t('source.removeConfirm') : t('source.remove'))),
            h('div', { className: 'dshw-field' },
              h('label', { className: 'dshw-label', htmlFor: 'dshw-url-field' }, t('source.url')),
              h('div', { className: 'dshw-urlRow' },
                h('input', {
                  id: 'dshw-url-field',
                  className: 'dshw-input',
                  type: 'text',
                  spellCheck: false,
                  placeholder: 'https://example.com/loop.mp4',
                  value: urlDraft,
                  onChange: (event) => setUrlDraft(event.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'dshw-button',
                  disabled: busy,
                  onClick: applyUrl,
                }, t('source.apply'))),
              h('div', { className: 'dshw-hint' }, t('source.urlHint'))),
            h('div', { 'aria-live': 'polite', role: 'status' },
              message !== '' ? h('div', { className: 'dshw-error' }, message) : null,
              busy ? h('div', { className: 'dshw-hint' }, t('status.saving')) : null,
              notice === '' ? null : h('div', { className: 'dshw-ok' }, notice),
              persistWarning ? h('div', { className: 'dshw-warn' }, t('error.persist')) : null)),

          h('section', { className: 'dshw-card' },
            h('div', { className: 'dshw-cardTitle' }, t('look.title')),
            h('div', { className: 'dshw-row' },
              h('label', { className: 'dshw-label', htmlFor: 'dshw-fit' }, t('fit')),
              h('select', {
                id: 'dshw-fit',
                className: 'dshw-select',
                value: state.fit,
                onChange: (event) => store.patch({ fit: event.target.value }),
              }, (isVideo ? VIDEO_FIT_MODES : FIT_MODES).map((mode) =>
                h('option', { key: mode, value: mode }, t(`fit.${mode}`))))),
            isVideo ? h('div', { className: 'dshw-hint' }, t('fit.videoHint')) : null,
            h(Slider, {
              id: 'dshw-opacity',
              label: t('opacity'),
              hint: '',
              value: state.opacity,
              min: 0,
              max: 100,
              step: 1,
              suffix: '%',
              onChange: (value) => store.patch({ opacity: value }),
            }),
            h(Slider, {
              id: 'dshw-blur',
              label: t('blur'),
              hint: '',
              value: state.blur,
              min: 0,
              max: 40,
              step: 1,
              suffix: 'px',
              onChange: (value) => store.patch({ blur: value }),
            }),
            h(Slider, {
              id: 'dshw-dim',
              label: t('dim'),
              hint: '',
              value: state.dim,
              min: 0,
              max: 80,
              step: 1,
              suffix: '%',
              onChange: (value) => store.patch({ dim: value }),
            }),
            h(Slider, {
              id: 'dshw-saturate',
              label: t('saturate'),
              hint: '',
              value: state.saturate,
              min: 0,
              max: 150,
              step: 1,
              suffix: '%',
              onChange: (value) => store.patch({ saturate: value }),
            })),

          h('section', { className: 'dshw-card' },
            h('div', { className: 'dshw-cardTitle' }, t('view.title')),
            h(Slider, {
              id: 'dshw-surface',
              label: t('surface'),
              hint: t('surface.hint'),
              value: state.surface,
              min: 0,
              max: 100,
              step: 1,
              suffix: '%',
              onChange: (value) => store.patch({ surface: value }),
            }),
            h(Slider, {
              id: 'dshw-veil',
              label: t('veil'),
              hint: t('veil.hint'),
              value: state.veil,
              min: 0,
              max: 80,
              step: 1,
              suffix: '%',
              onChange: (value) => store.patch({ veil: value }),
            }),
            h(Slider, {
              id: 'dshw-veil-blur',
              label: t('veilBlur'),
              hint: '',
              value: state.veilBlur,
              min: 0,
              max: 40,
              step: 1,
              suffix: 'px',
              onChange: (value) => store.patch({ veilBlur: value }),
            }),
            h(Slider, {
              id: 'dshw-chat',
              label: t('chat'),
              hint: t('chat.hint'),
              value: state.chat,
              min: 0,
              max: 100,
              step: 1,
              suffix: '%',
              onChange: (value) => store.patch({ chat: value }),
            }),
            h('div', { className: 'dshw-row' },
              h('div', { className: 'dshw-rowText' },
                h('div', { className: 'dshw-label' }, t('cardUser')),
                h('div', { className: 'dshw-hint' }, t('cardUser.hint'))),
              h('button', {
                type: 'button',
                className: 'dshw-switch',
                role: 'switch',
                'aria-checked': state.cardUser ? 'true' : 'false',
                'aria-label': t('cardUser'),
                onClick: () => store.patch({ cardUser: !state.cardUser }),
              })),
            h('div', { className: 'dshw-row' },
              h('div', { className: 'dshw-rowText' },
                h('div', { className: 'dshw-label' }, t('cardAssistant')),
                h('div', { className: 'dshw-hint' }, t('cardAssistant.hint'))),
              h('button', {
                type: 'button',
                className: 'dshw-switch',
                role: 'switch',
                'aria-checked': state.cardAssistant ? 'true' : 'false',
                'aria-label': t('cardAssistant'),
                onClick: () => store.patch({ cardAssistant: !state.cardAssistant }),
              })),
            h('div', { className: 'dshw-row' },
              h('label', { className: 'dshw-label', htmlFor: 'dshw-whale' }, t('whale')),
              h('select', {
                id: 'dshw-whale',
                className: 'dshw-select',
                value: state.whale,
                onChange: (event) => store.patch({ whale: event.target.value }),
              }, WHALE_MODES.map((mode) => h('option', { key: mode, value: mode }, t(`whale.${mode}`))))),
            h('div', { className: 'dshw-hint' }, t('whale.hint')),
            contrastWarning ? h('div', { className: 'dshw-warn', role: 'status' }, t('contrast.warn')) : null),

          isVideo
            ? h('section', { className: 'dshw-card' },
              h('div', { className: 'dshw-cardTitle' }, t('video.title')),
              h('div', { className: 'dshw-row' },
                h('div', { className: 'dshw-label' }, t('video.loop')),
                h('button', {
                  type: 'button',
                  className: 'dshw-switch',
                  role: 'switch',
                  'aria-checked': state.videoLoop ? 'true' : 'false',
                  'aria-label': t('video.loop'),
                  onClick: () => store.patch({ videoLoop: !state.videoLoop }),
                })),
              h(Slider, {
                id: 'dshw-video-speed',
                label: t('video.speed'),
                hint: '',
                value: state.videoSpeed,
                min: 25,
                max: 200,
                step: 5,
                suffix: '%',
                onChange: (value) => store.patch({ videoSpeed: value }),
              }))
            : null,

          h('div', { className: 'dshw-actions' },
            h('button', {
              type: 'button',
              className: 'dshw-button',
              onClick: resetControls,
            }, t('action.reset'))))
      }
    }

    /** Object URL currently backing the layer, for the page's own preview. */
    function mediaUrlAvailable() {
      return mediaUrl !== null
    }

    /** The object URL of the stored file, for the page's own thumbnail. */
    function mediaUrlForPreview() {
      return mediaUrl
    }

    /* ------------------------------------------------------------------ *
     * Plugin
     * ------------------------------------------------------------------ */

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ensureStyles()
        const store = createStore()
        reportProblem = (code) => store.reportProblem(code)

        const actions = {
          /** Replace the stored media and the live object URL. */
          adoptMedia(file, kind) {
            mediaGeneration += 1
            if (mediaUrl !== null) URL.revokeObjectURL(mediaUrl)
            mediaUrl = URL.createObjectURL(file)
            paint({ ...store.get(), mediaKind: kind, source: 'file' })
          },
          /** Drop the stored bytes and the object URL. */
          async forgetMedia() {
            mediaGeneration += 1
            if (mediaUrl !== null) {
              URL.revokeObjectURL(mediaUrl)
              mediaUrl = null
            }
            store.reportProblem('')
            try {
              await clearMediaRecord()
            } catch (error) {
              console.warn('[live-wallpaper] stored media could not be cleared:', error)
            }
          },
        }

        const { translate: t, dispose: disposeDictionaries } = bindLocale(ctx)
        ctx.effect(() => disposeDictionaries)

        // The window-control plate and the sidebar column both need the theme's
        // sidebar colour, so read it once before any override exists.
        sidebarPalette = readSidebarPalette()
        paint(store.get())
        ctx.effect(() => store.subscribe(() => paint(store.get())))

        // A light/dark switch changes the palette behind that colour: recapture
        // it and repaint, otherwise the sidebar and the title bar keep the old
        // theme's tint. The desktop preload watches the same attribute. The
        // filter avoids every attribute this plugin itself writes (body style,
        // root style), so the observer cannot feed its own repaint.
        ctx.effect(() => {
          if (typeof MutationObserver !== 'function') return undefined
          const observer = new MutationObserver(() => {
            sidebarPalette = readSidebarPalette()
            paint(store.get())
          })
          observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class'] })
          observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-ds-dark-theme', 'class', 'lang'] })
          return () => observer.disconnect()
        })

        // The palette itself arrives as a stylesheet; if this plugin activated
        // before that sheet landed, the first read is empty. Watch the head for
        // it and retry, then stop caring.
        ctx.effect(() => {
          if (typeof MutationObserver !== 'function') return undefined
          const observer = new MutationObserver(() => {
            if (sidebarPalette !== '') return
            const captured = readSidebarPalette()
            if (captured === '') return
            sidebarPalette = captured
            paint(store.get())
          })
          observer.observe(document.head, { childList: true, subtree: true })
          return () => observer.disconnect()
        })

        // Hydrate the stored Blob once, then repaint. A user choice made while
        // the read is in flight wins: it increments the generation counter.
        const hydration = mediaGeneration
        readMediaRecord()
          .then((record) => {
            if (mediaGeneration !== hydration) return
            if (record === null) {
              if (store.get().source === 'file') {
                // The preferences remember a file the database no longer has.
                store.patch({ source: 'none', mediaName: '', mediaKind: '', mediaSize: 0 })
                store.reportProblem('missing')
              }
              return
            }
            mediaUrl = URL.createObjectURL(record.blob)
            store.patch({
              mediaKind: record.kind === 'video' || record.kind === 'gif' ? record.kind : 'image',
              mediaName: typeof record.name === 'string' ? record.name : '',
              mediaSize: clampInt(record.size, 0, Number.MAX_SAFE_INTEGER, 0),
            })
          })
          .catch((error) => console.warn('[live-wallpaper] media hydration failed:', error))
          .finally(() => paint(store.get()))

        // Chromium pauses muted autoplay in a hidden window; resume on return.
        ctx.effect(() => {
          const onVisibility = () => {
            if (document.visibilityState !== 'visible') return
            const video = document.getElementById(LAYER_ID)?.querySelector('video')
            if (video === null || video === undefined) return
            if (video.paused === false) return
            const attempt = video.play()
            if (attempt !== undefined && typeof attempt.catch === 'function') attempt.catch(() => {})
          }
          document.addEventListener('visibilitychange', onVisibility)
          return () => document.removeEventListener('visibilitychange', onVisibility)
        })

        // A coalesced preference write must land before the page goes away.
        ctx.effect(() => {
          const flush = () => store.flush()
          window.addEventListener('pagehide', flush)
          window.addEventListener('beforeunload', flush)
          return () => {
            window.removeEventListener('pagehide', flush)
            window.removeEventListener('beforeunload', flush)
          }
        })

        ctx.effect(() => () => {
          mediaGeneration += 1
          if (mediaUrl !== null) {
            URL.revokeObjectURL(mediaUrl)
            mediaUrl = null
          }
          store.flush()
          document.getElementById(LAYER_ID)?.remove()
          document.getElementById(VEIL_ID)?.remove()
          document.getElementById(STYLE_ID)?.remove()
          const root = document.documentElement
          root.removeAttribute(MARK_ATTR)
          root.removeAttribute(WHALE_ATTR)
          root.removeAttribute(CARD_USER_ATTR)
          root.removeAttribute(CARD_ASSISTANT_ATTR)
          clearVariables(root)
          clearOverlayTint()
        })

        const Page = createPage(store, t, actions)

        /* The Settings navigation caches the projected label, and the shell does
           not subscribe to locale state itself: a section that wants its title to
           follow the language has to re-register with fresh text. The translate
           function reads the active locale at call time, so re-registering only
           when the text actually changed keeps the churn to one switch. */
        let disposeSection = null
        let shownLabel = null
        let slotReady = false
        const syncSection = () => {
          if (!slotReady) return
          const label = t('section.nav')
          if (label === shownLabel) return
          shownLabel = label
          disposeSection?.()
          disposeSection = ctx.slots.register(
            {
              name: 'settings.section',
              id: 'app-wallpaper',
              // 65 keeps this page after the stock sections and apart from the
              // community wallpaper plugin, which claims 60.
              order: 65,
              label: () => t('section.nav'),
              locale: NS,
            },
            Page,
          )
        }

        ctx.slots.inject('settings.section', () => {
          slotReady = true
          syncSection()
          return () => {
            slotReady = false
            disposeSection?.()
            disposeSection = null
            shownLabel = null
          }
        })

        ctx.effect(() => {
          const locale = ctx.get('locale')
          if (locale === undefined || typeof locale.subscribe !== 'function') return undefined
          return locale.subscribe(() => syncSection())
        })
      },
    }
  },
})
