// Runs inside a plugin's sandboxed frame, before its code. The frame has no access to Nib: all it
// can do is send the messages below, and the other side decides which of them it may.
(() => {
  // Peer connections are the one way out that the page's policy does not cover
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
    delete globalThis[name];
  }
  document.currentScript.remove();

  let port;
  let nextId = 0;
  const waiting = new Map();
  const functions = new Map();
  const listeners = new Set();
  const commands = new Map();
  const containers = new Map();
  const openViews = new Map();

  const call = (method, ...args) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      waiting.set(id, { resolve, reject });
      port.postMessage({ type: "call", id, method, args });
    });

  /** Functions cannot cross over, so they stay here and a number goes instead. */
  const encode = (value, owned) => {
    if (typeof value === "function") {
      const id = ++nextId;
      functions.set(id, value);
      owned.push(id);
      return { $fn: id };
    }
    if (Array.isArray(value)) return value.map((item) => encode(item, owned));
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) => [key, encode(item, owned)]),
      );
    }
    return value;
  };
  const release = (owned) => owned.splice(0).forEach((id) => functions.delete(id));

  const ui = {
    list: (children) => ({ kind: "list", children }),
    group: (title, children) => ({ kind: "group", title, children }),
    row: (text, options = {}) => ({ kind: "row", text, ...options }),
    text: (text) => ({ kind: "text", text }),
    heading: (text) => ({ kind: "heading", text }),
    button: (text, onTap) => ({ kind: "button", text, onTap }),
    toggle: (text, value, onChange) => ({ kind: "toggle", text, value, onChange }),
    input: (options) => ({ kind: "input", ...options }),
    table: (columns, rows) => ({ kind: "table", columns, rows }),
    toast: (message) => void call("ui.toast", String(message)),
  };

  const contextFor = (kind, refresh) => ({
    settings: {
      get: (key) => call("settings.get", kind, key),
      set: (key, value) => call("settings.set", kind, key, value),
    },
    refresh,
  });

  const nib = Object.freeze({
    version: 1,
    ui,
    commands: {
      register: ({ run, ...command }) => {
        commands.set(command.id, run);
        return call("commands.register", command);
      },
    },
    containers: {
      register: ({ view, mount, actions = [], ...definition }) => {
        containers.set(definition.kind, { view, mount, actions });
        return call("containers.register", {
          ...definition,
          actions: actions.map(({ run: _run, ...action }) => action),
          surface: view ? "view" : "web",
        });
      },
    },
    notes: {
      active: () => call("notes.active"),
      list: (filter) => call("notes.list", filter ?? {}),
      read: (path) => call("notes.read", path),
      write: (path, text) => call("notes.write", path, text),
      create: (path, text = "") => call("notes.create", path, text),
      open: (path, line) => call("notes.open", path, line),
      onChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    storage: {
      get: (key) => call("storage.get", key),
      set: (key, value) => call("storage.set", key, value),
    },
  });

  const renderView = async (viewId) => {
    const open = openViews.get(viewId);
    if (!open) return;
    const turn = ++open.turn;
    const owned = [];
    let tree;
    try {
      tree = encode(await containers.get(open.kind)?.view(open.context), owned);
    } catch (error) {
      tree = { kind: "text", text: String(error) };
    }
    // A newer drawing has started meanwhile, or the panel was closed
    if (openViews.get(viewId) !== open || open.turn !== turn) return release(owned);
    const previous = open.owned;
    open.owned = owned;
    port.postMessage({ type: "view", viewId, tree });
    setTimeout(() => release(previous), 1000);
  };

  let redraw;
  const handlers = {
    result: ({ id, value, error }) => {
      const promise = waiting.get(id);
      waiting.delete(id);
      if (error === undefined) promise?.resolve(value);
      else promise?.reject(new Error(error));
    },
    run: ({ id }) => commands.get(id)?.(),
    action: ({ kind, id }) =>
      containers.get(kind)?.actions.find((action) => action.id === id)?.run?.(),
    callback: ({ id, args }) => functions.get(id)?.(...args),
    changed: () => {
      for (const listener of listeners) listener();
      clearTimeout(redraw);
      redraw = setTimeout(() => [...openViews.keys()].forEach(renderView), 120);
    },
    openView: ({ viewId, kind }) => {
      openViews.set(viewId, {
        kind,
        context: contextFor(kind, () => renderView(viewId)),
        owned: [],
        turn: 0,
      });
      void renderView(viewId);
    },
    redrawView: ({ viewId }) => void renderView(viewId),
    closeView: ({ viewId }) => {
      release(openViews.get(viewId)?.owned ?? []);
      openViews.delete(viewId);
    },
    theme: ({ values }) => {
      for (const [name, value] of Object.entries(values)) {
        document.documentElement.style.setProperty(name, value);
      }
    },
  };

  const start = async ({ code, role, kind, theme }) => {
    handlers.theme({ values: theme });
    try {
      const url = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
      const plugin = await import(url);
      URL.revokeObjectURL(url);
      const activate = plugin.default?.activate ?? plugin.activate;
      if (typeof activate !== "function") throw new Error("main.js does not export activate()");
      await activate(nib);
      if (role === "web") {
        await containers.get(kind)?.mount?.(document.body, contextFor(kind, () => {}));
      }
      port.postMessage({ type: "ready" });
    } catch (error) {
      port.postMessage({ type: "failed", error: String(error?.message ?? error) });
    }
  };

  const report = (event) =>
    port?.postMessage({ type: "error", error: String(event.reason ?? event.message) });
  addEventListener("error", report);
  addEventListener("unhandledrejection", report);

  addEventListener(
    "message",
    (event) => {
      port = event.ports[0];
      port.onmessage = ({ data }) => handlers[data.type]?.(data);
      void start(event.data);
    },
    { once: true },
  );
})();
