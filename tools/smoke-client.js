/**
 * Runtime smoke test for the client half.
 *
 * Runs the real `client.js` against a minimal fake browser (DOM, localStorage,
 * IndexedDB, object URLs, React stub) and checks the observable contract:
 *
 *   - no media: nothing is painted, the app keeps its stock look;
 *   - image/GIF media: a fixed media layer plus veil are inserted behind the
 *     app, the root carries the marker attribute and the CSS variables;
 *   - video media: the layer holds a muted, looping <video> element;
 *   - unload: every injected node, attribute and variable is removed again.
 *
 * These checks cannot prove visual quality - only that the plumbing runs.
 */
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

// The bundle sits next to this tools directory in a working copy, and at the
// repository root in a published repo; both layouts are accepted.
const clientPath = fs.existsSync(path.resolve(__dirname, '..', 'dsh-live-wallpaper', 'client.js'))
  ? path.resolve(__dirname, '..', 'dsh-live-wallpaper', 'client.js')
  : path.resolve(__dirname, '..', 'client.js')
const source = fs.readFileSync(clientPath, 'utf8')

const problems = []
function check(condition, message) {
  if (!condition) problems.push(message)
}

/* ---------------------------------------------------------------- fake DOM */

function createStyle() {
  const style = {}
  style.setProperty = (name, value) => { style[name] = String(value) }
  style.removeProperty = (name) => { delete style[name] }
  return style
}

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase()
    this.children = []
    this.parent = null
    this.style = createStyle()
    this.dataset = {}
    this.attributes = {}
    this.id = ''
    this.textContent = ''
    this._listeners = {}
    this._played = 0
    this.readyState = 0
    this.playbackRate = 1
    this.muted = false
    this.autoplay = false
    this.loop = false
  }

  get nextSibling() {
    if (this.parent === null) return null
    const index = this.parent.children.indexOf(this)
    return index === -1 ? null : this.parent.children[index + 1] ?? null
  }

  appendChild(child) {
    child.parent = this
    this.children.push(child)
    return child
  }

  insertBefore(child, reference) {
    if (reference === null || reference === undefined) return this.appendChild(child)
    const index = this.children.indexOf(reference)
    child.parent = this
    this.children.splice(index === -1 ? this.children.length : index, 0, child)
    return child
  }

  prepend(child) {
    return this.insertBefore(child, this.children[0] ?? null)
  }

  remove() {
    if (this.parent !== null) {
      const index = this.parent.children.indexOf(this)
      if (index !== -1) this.parent.children.splice(index, 1)
      this.parent = null
    }
    return this
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value)
    if (name === 'id') this.id = String(value)
  }

  removeAttribute(name) {
    delete this.attributes[name]
    if (name === 'id') this.id = ''
  }

  getAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
  }

  walk(result = []) {
    for (const child of this.children) {
      result.push(child)
      child.walk(result)
    }
    return result
  }

  matches(selector) {
    if (selector === 'video') return this.tagName === 'VIDEO'
    return false
  }

  querySelector(selector) {
    return this.walk().find((element) => element.matches(selector)) ?? null
  }

  querySelectorAll(selector) {
    return this.walk().filter((element) => element.matches(selector))
  }

  addEventListener(type, listener) {
    if (this._listeners[type] === undefined) this._listeners[type] = []
    this._listeners[type].push(listener)
  }

  removeEventListener(type, listener) {
    const list = this._listeners[type] ?? []
    this._listeners[type] = list.filter((entry) => entry !== listener)
  }

  dispatch(type) {
    for (const listener of [...(this._listeners[type] ?? [])]) listener({ type })
    this._listeners[type] = []
  }

  play() {
    this._played += 1
    return Promise.resolve()
  }

  click() {}

  focus() {}
}

function createDocument() {
  const document = {
    documentElement: new FakeElement('html'),
    head: new FakeElement('head'),
    visibilityState: 'visible',
    listeners: {},
    createElement: (tagName) => new FakeElement(tagName),
    getElementById(id) {
      if (document.documentElement.id === id) return document.documentElement
      return document.head.walk().find((element) => element.id === id)
        ?? document.body.walk().find((element) => element.id === id)
        ?? null
    },
    addEventListener(type, listener) {
      if (document.listeners[type] === undefined) document.listeners[type] = []
      document.listeners[type].push(listener)
    },
    removeEventListener(type, listener) {
      document.listeners[type] = (document.listeners[type] ?? []).filter((entry) => entry !== listener)
    },
  }
  document.body = new FakeElement('body')
  document.documentElement.appendChild(document.head)
  document.documentElement.appendChild(document.body)
  return document
}

/* -------------------------------------------------------- fake browser APIs */

function createLocalStorage(initial) {
  const data = new Map(Object.entries(initial ?? {}))
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)) },
    removeItem: (key) => { data.delete(key) },
    data,
  }
}

function createIndexedDb(initialRecords) {
  const data = new Map(Object.entries(initialRecords ?? {}))
  const database = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => {},
    close: () => {},
    transaction() {
      const transaction = { oncomplete: null, onerror: null, onabort: null }
      transaction.objectStore = () => ({
        get: (key) => {
          const request = { result: data.get(key) }
          queueMicrotask(() => transaction.oncomplete?.({}))
          return request
        },
        put: (value, key) => {
          data.set(key, value)
          const request = { result: undefined }
          queueMicrotask(() => transaction.oncomplete?.({}))
          return request
        },
        delete: (key) => {
          data.delete(key)
          const request = { result: undefined }
          queueMicrotask(() => transaction.oncomplete?.({}))
          return request
        },
      })
      return transaction
    },
  }
  return {
    data,
    open() {
      const request = { result: database, error: null, onsuccess: null, onupgradeneeded: null, onerror: null }
      queueMicrotask(() => request.onsuccess?.({}))
      return request
    },
  }
}

function createRuntime(options) {
  const document = createDocument()
  const localStorage = createLocalStorage(options.preferences)
  const indexedDb = createIndexedDb(options.records)
  let objectUrlCount = 0
  const revoked = []
  const registered = []
  const effects = []
  let loaderCall = null

  const window = {
    localStorage,
    indexedDB: indexedDb,
    document,
    listeners: {},
    addEventListener(type, listener) {
      if (window.listeners[type] === undefined) window.listeners[type] = []
      window.listeners[type].push(listener)
    },
    removeEventListener(type, listener) {
      window.listeners[type] = (window.listeners[type] ?? []).filter((entry) => entry !== listener)
    },
    __ModuleLoader__: {
      load(definition) {
        loaderCall = definition
      },
    },
  }

  const context = vm.createContext({
    window,
    document,
    localStorage,
    indexedDB: indexedDb,
    console: { log() {}, warn() {}, error() {} },
    // The palette check reads the sidebar fill; the desktop preload reads the
    // same value from the same element.
    getComputedStyle: (element) => ({
      getPropertyValue: (name) => {
        if (name === '--dsw-specific-sidebar-fill') return ' rgb(19, 24, 32) '
        return ''
      },
      backgroundColor: 'rgb(19, 24, 32)',
      color: 'rgb(249, 250, 251)',
      element,
    }),
    URL: {
      createObjectURL: () => `blob:fake/${++objectUrlCount}`,
      revokeObjectURL: (url) => revoked.push(url),
    },
    Blob: global.Blob,
    queueMicrotask,
    Promise,
    Number,
    Math,
    Object,
    Array,
    JSON,
    Date,
    Error,
    String,
    RegExp,
    Set,
    Map,
    isNaN,
    parseInt,
    parseFloat,
    setTimeout,
    clearTimeout,
  })
  context.globalThis = context
  context.__registered = registered
  context.__effects = effects
  context.__catcher = (definition) => { loaderCall = definition }

  vm.runInContext(`window.__ModuleLoader__.load = __catcher;`, context)

  const require = (name) => {
    if (name !== 'react') throw new Error(`unexpected require(${name})`)
    return {
      createElement: () => ({ type: 'stub' }),
      useState: () => { throw new Error('hooks must not run in the smoke test') },
      useEffect: () => { throw new Error('hooks must not run in the smoke test') },
      useMemo: () => { throw new Error('hooks must not run in the smoke test') },
      useCallback: () => { throw new Error('hooks must not run in the smoke test') },
      useRef: () => { throw new Error('hooks must not run in the smoke test') },
      useSyncExternalStore: () => { throw new Error('hooks must not run in the smoke test') },
    }
  }

  // A locale service that behaves like the real one: an active language that can
  // be flipped, bind() reading it at call time, and register() refusing a
  // language the namespace already carries.
  let activeLocale = 'ru'
  const localeListeners = new Set()
  const localeRegistry = new Map()
  const fakeLocale = {
    register(ns, localeOrDicts, dict) {
      const pairs = typeof localeOrDicts === 'string' ? [[localeOrDicts, dict]] : Object.entries(localeOrDicts)
      let languages = localeRegistry.get(ns)
      if (languages === undefined) {
        languages = new Map()
        localeRegistry.set(ns, languages)
      }
      for (const [locale] of pairs) {
        if (languages.has(locale)) throw new Error(`locale namespace "${ns}" already has locale "${locale}"`)
      }
      for (const [locale, entries] of pairs) languages.set(locale, entries)
      return () => {
        for (const [locale, entries] of pairs) {
          if (languages.get(locale) === entries) languages.delete(locale)
        }
      }
    },
    bind(ns) {
      return (key) => {
        const languages = localeRegistry.get(ns)
        const value = languages?.get(activeLocale)?.[key] ?? languages?.get('en')?.[key]
        return value !== undefined ? value : key
      }
    },
    subscribe(listener) {
      localeListeners.add(listener)
      return () => localeListeners.delete(listener)
    },
    getSnapshot() {
      return { active: activeLocale, locales: [], revision: 0 }
    },
  }

  const ctx = {
    effect(callback) {
      const cleanup = callback()
      if (typeof cleanup === 'function') effects.push(cleanup)
      return () => {}
    },
    slots: {
      inject(key, register) {
        if (key !== 'settings.section') throw new Error(`unexpected slot inject: ${key}`)
        // The injection owns the callback's cleanup, exactly like the real slot
        // service: collapsing the slot (or unloading the plugin) disposes it.
        const cleanup = register()
        if (typeof cleanup === 'function') effects.push(cleanup)
      },
      register(options, component) {
        const entry = { options, component }
        registered.push(entry)
        return () => {
          const index = registered.indexOf(entry)
          if (index !== -1) registered.splice(index, 1)
        }
      },
    },
    locale: fakeLocale,
    get(name) {
      return name === 'locale' ? fakeLocale : undefined
    },
  }

  vm.runInContext(source, context, { filename: 'client.js' })

  // Simulate a page where this namespace already carries both languages: the
  // module is re-applied without its earlier dictionaries being disposed, so
  // every register() call throws. The plugin must still bind the translator.
  if (options.seedDictionaries === true) {
    fakeLocale.register('dsh-live-wallpaper', 'en', { 'section.nav': 'App background' })
    fakeLocale.register('dsh-live-wallpaper', 'ru', { 'section.nav': 'Фон приложения' })
  }

  return {
    document,
    localStorage,
    indexedDb,
    revoked,
    registered,
    effects,
    mountedCount: objectUrlCount,
    mount() {
      if (loaderCall === null) throw new Error('the client half did not call the module loader')
      if (loaderCall.id !== 'dsh-live-wallpaper') throw new Error(`unexpected module id: ${loaderCall.id}`)
      const plugin = loaderCall.factory(require)
      plugin.apply(ctx)
      return plugin
    },
    setLocale(id) {
      activeLocale = id
      for (const listener of [...localeListeners]) listener()
    },
    dictionariesFor(language) {
      return localeRegistry.get('dsh-live-wallpaper')?.get(language) ?? {}
    },
    dispose() {
      for (const cleanup of [...effects]) cleanup()
      effects.length = 0
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20))

/* ------------------------------------------------------------------- checks */

async function main() {
  /* 1. Nothing configured: the app must keep its stock look. */
  {
    const runtime = createRuntime({})
    runtime.mount()
    await flush()
    const document = runtime.document
    check(!document.documentElement.hasAttribute('data-dshw'), 'empty state: marker attribute must stay absent')
    check(document.getElementById('dshw-media-layer') === null, 'empty state: no media layer may be inserted')
    check(document.getElementById('dshw-style') !== null, 'stylesheet must be inserted once')
    check(runtime.registered.length === 1, 'exactly one settings section must be registered')
    const options = runtime.registered[0]?.options ?? {}
    check(options.id === 'app-wallpaper', `settings section id must be app-wallpaper, got ${options.id}`)
    check(options.name === 'settings.section', 'settings registration must target settings.section')
    check(typeof options.label === 'function' && options.label() === 'Фон приложения', 'section label must be localized')
    check(typeof runtime.registered[0].component === 'function', 'the section must register a component')

    /* A language switch must re-register the section, because the shell caches
       the projected label and does not follow locale state itself. */
    const firstEntry = runtime.registered[0]
    runtime.setLocale('en')
    check(runtime.registered.length === 1, 'locale switch must leave exactly one settings section')
    check(runtime.registered[0] !== firstEntry, 'locale switch must replace the registration, not reuse it')
    const switched = runtime.registered[0]?.options ?? {}
    check(switched.id === 'app-wallpaper', 'the re-registered section must keep its id')
    check(typeof switched.label === 'function' && switched.label() === 'App background',
      'section label must follow the active locale after a switch')
    runtime.setLocale('ru')
    check(runtime.registered[0]?.options?.label?.() === 'Фон приложения', 'switching back must restore the Russian label')
  }

  /* 1b. Hot reload: the module is applied again in the same page, so the
     dictionaries are already registered and re-registering throws. The bound
     translator must survive that, otherwise the whole page falls back to the
     built-in copy in the wrong language. */
  {
    const runtime = createRuntime({})
    runtime.mount()
    await flush()
    runtime.setLocale('en')
    check(runtime.registered[0]?.options?.label?.() === 'App background', 'hot reload: label must be English before the reload')
    runtime.dispose()
    runtime.mount()
    await flush()
    check(runtime.registered.length === 1, 'hot reload: exactly one section after re-applying')
    check(runtime.registered[0]?.options?.label?.() === 'App background',
      'hot reload: the label must still resolve through the locale service, not the fallback')
    runtime.setLocale('ru')
    check(runtime.registered[0]?.options?.label?.() === 'Фон приложения', 'hot reload: switching back must still work')
  }

  /* 1c. Dictionaries already present: register() throws, and the translator must
     still be bound to the service instead of the built-in copy. */
  {
    const runtime = createRuntime({ seedDictionaries: true })
    runtime.mount()
    await flush()
    runtime.setLocale('en')
    check(runtime.registered[0]?.options?.label?.() === 'App background',
      'pre-registered dictionaries: the label must still come from the locale service')
    runtime.setLocale('ru')
    check(runtime.registered[0]?.options?.label?.() === 'Фон приложения',
      'pre-registered dictionaries: switching back must still work')
  }

  /* 1d. Both dictionaries must carry exactly the same keys, otherwise a language
     silently shows raw keys where the other one has text. */
  {
    const runtime = createRuntime({})
    runtime.mount()
    await flush()
    const english = runtime.dictionariesFor('en')
    const russian = runtime.dictionariesFor('ru')
    const englishKeys = Object.keys(english).sort()
    const russianKeys = Object.keys(russian).sort()
    check(englishKeys.length > 40, `the English dictionary must be complete, got ${englishKeys.length} keys`)
    const onlyEnglish = englishKeys.filter((key) => !(key in russian))
    const onlyRussian = russianKeys.filter((key) => !(key in english))
    check(onlyEnglish.length === 0, `keys missing in the Russian dictionary: ${onlyEnglish.join(', ')}`)
    check(onlyRussian.length === 0, `keys missing in the English dictionary: ${onlyRussian.join(', ')}`)
    check(english['section.nav'] === 'App background', 'English must name the section in English')
    check(russian['section.nav'] === 'Фон приложения', 'Russian must name the section in Russian')
    const untranslated = englishKeys.filter((key) => /[\u0400-\u04FF]/.test(String(english[key])))
    check(untranslated.length === 0, `English dictionary still has Russian text in: ${untranslated.join(', ')}`)
  }

  /* 2. Stored image: layer, veil, marker and variables appear. */
  {
    const preferences = JSON.stringify({
      enabled: true,
      source: 'file',
      mediaKind: 'gif',
      mediaName: 'sparkles.gif',
      mediaSize: 2048,
      fit: 'cover',
      surface: 40,
      veil: 25,
      veilBlur: 10,
    })
    const blob = new Blob([new Uint8Array([71, 73, 70])], { type: 'image/gif' })
    const runtime = createRuntime({
      preferences: { 'dsh.live-wallpaper/v1': preferences },
      records: { current: { blob, name: 'sparkles.gif', kind: 'gif', mime: 'image/gif', size: 2048, savedAt: 1 } },
    })
    runtime.mount()
    await flush()

    const document = runtime.document
    const layer = document.getElementById('dshw-media-layer')
    const veil = document.getElementById('dshw-veil-layer')
    check(document.documentElement.getAttribute('data-dshw') === 'on', 'image state: marker attribute must be "on"')
    check(layer !== null, 'image state: the media layer must exist')
    check(veil !== null, 'image state: the veil must exist')
    check(layer !== null && veil !== null && layer.nextSibling === veil, 'the veil must sit directly after the media layer')
    check(document.body.children[0] === layer, 'the media layer must be the first body child')
    check(layer?.style.backgroundImage?.includes('blob:'), 'image state: the layer must use the object URL')
    check(layer?.style.backgroundSize === 'cover', 'image state: fit=cover must reach background-size')
    check(document.documentElement.style['--dshw-surface'] === '40%', 'surface preference must reach the root variable')
    check(document.documentElement.style['--dshw-veil'] === '25%', 'veil preference must reach the root variable')
    check(document.documentElement.style['--dshw-veil-blur'] === '10px', 'veil blur must reach the root variable')
    check(document.documentElement.style['--dshw-chat'] === '78%', 'chat card opacity must reach the root variable')
    check(document.documentElement.style['--dshw-chip'] === '31%', 'inline code chips must follow a fraction of the chat opacity')
    check(document.documentElement.style['--dshw-fade'] === '16%', 'sidebar list fade must derive from the surface value')
    check(document.documentElement.style['--dshw-sidebar'] === 'rgb(19, 24, 32)', 'the captured sidebar palette must reach the column rules')
    check(
      typeof document.body.style['--dsw-specific-sidebar-fill'] === 'string'
        && document.body.style['--dsw-specific-sidebar-fill'].includes('color-mix'),
      'the window-control plate must be told the translucent sidebar fill',
    )
    check(document.documentElement.getAttribute('data-dshw-whale') === 'default', 'the hero whale must keep its shipped presence by default')
    check(document.documentElement.getAttribute('data-dshw-card-user') === 'on', 'the user message card must be on by default')
    check(document.documentElement.getAttribute('data-dshw-card-assistant') === 'on', 'the answer card must be on by default')
    check(document.documentElement.style['--dshw-whale-opacity'] === '0.18', 'the whale opacity preset must reach the root variable')
    check(layer?.style.opacity === '1', 'wallpaper opacity 100 must map to opacity 1')
    check(layer.querySelector('video') === null, 'image state: no video element may exist')

    /* Unload must restore the stock appearance. */
    for (const cleanup of runtime.effects) cleanup()
    check(!document.documentElement.hasAttribute('data-dshw'), 'unload: the marker attribute must be removed')
    check(document.getElementById('dshw-media-layer') === null, 'unload: the media layer must be removed')
    check(document.getElementById('dshw-veil-layer') === null, 'unload: the veil must be removed')
    check(document.getElementById('dshw-style') === null, 'unload: the stylesheet must be removed')
    check(document.documentElement.style['--dshw-surface'] === undefined, 'unload: root variables must be cleared')
    check(document.body.style['--dsw-specific-sidebar-fill'] === undefined, 'unload: the window-control override must be removed')
    check(!document.documentElement.hasAttribute('data-dshw-whale'), 'unload: the whale marker must be removed')
    check(!document.documentElement.hasAttribute('data-dshw-card-user'), 'unload: the user card marker must be removed')
    check(runtime.revoked.length === 1, 'unload: the object URL must be revoked')
  }

  /* 3. Video media: a muted looping video inside the layer. */
  {
    const preferences = JSON.stringify({
      enabled: true,
      source: 'file',
      mediaKind: 'video',
      mediaName: 'aurora.mp4',
      mediaSize: 4096,
      fit: 'contain',
      videoLoop: true,
      videoSpeed: 150,
    })
    const blob = new Blob([new Uint8Array([0, 1, 2])], { type: 'video/mp4' })
    const runtime = createRuntime({
      preferences: { 'dsh.live-wallpaper/v1': preferences },
      records: { current: { blob, name: 'aurora.mp4', kind: 'video', mime: 'video/mp4', size: 4096, savedAt: 1 } },
    })
    runtime.mount()
    await flush()

    const layer = runtime.document.getElementById('dshw-media-layer')
    const video = layer?.querySelector('video')
    check(video !== null && video !== undefined, 'video state: a <video> element must be created')
    check(video?.muted === true, 'video state: the element must be muted for autoplay')
    check(video?.loop === true, 'video state: loop must follow the preference')
    check(Math.abs((video?.playbackRate ?? 0) - 1.5) < 1e-9, 'video state: speed 150% must map to playbackRate 1.5')
    check(video?.style.objectFit === 'contain', 'video state: fit=contain must map to object-fit')
    check(layer?.style.backgroundImage === 'none', 'video state: the image background must be cleared')
    /* A freshly created element has no decoded data yet, so playback starts on
       `loadeddata`; simulate that event the way the browser reports it. */
    video?.dispatch('loadeddata')
    check((video?._played ?? 0) >= 1, 'video state: playback must be started once data arrives')
  }

  /* 4. URL media: no stored bytes are needed. */
  {
    const preferences = JSON.stringify({ enabled: true, source: 'url', url: 'https://example.com/loop.mp4' })
    const runtime = createRuntime({ preferences: { 'dsh.live-wallpaper/v1': preferences } })
    runtime.mount()
    await flush()
    const layer = runtime.document.getElementById('dshw-media-layer')
    const video = layer?.querySelector('video')
    check(video !== null && video !== undefined, 'url state: a .mp4 address must use the video path')
    check(video?.getAttribute('src') === null && (video?.src ?? '').includes('example.com'), 'url state: the video must point at the remote address')
  }

  /* 5. Disabled toggle: no layer even with stored media. */
  {
    const preferences = JSON.stringify({ enabled: false, source: 'file', mediaKind: 'image' })
    const blob = new Blob([new Uint8Array([1])], { type: 'image/png' })
    const runtime = createRuntime({
      preferences: { 'dsh.live-wallpaper/v1': preferences },
      records: { current: { blob, name: 'a.png', kind: 'image', mime: 'image/png', size: 1, savedAt: 1 } },
    })
    runtime.mount()
    await flush()
    check(runtime.document.getElementById('dshw-media-layer') === null, 'disabled state: no layer may be painted')
    check(!runtime.document.documentElement.hasAttribute('data-dshw'), 'disabled state: the marker must stay absent')
  }

  if (problems.length === 0) {
    console.log('SMOKE PASSED: layer lifecycle, image, GIF, video, URL and disabled states behave')
    process.exitCode = 0
  } else {
    for (const problem of problems) console.log('FAIL: ' + problem)
    process.exitCode = 1
  }
}

main().catch((error) => {
  console.log('FAIL: smoke test crashed: ' + (error && error.stack ? error.stack : error))
  process.exitCode = 1
})
