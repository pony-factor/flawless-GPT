(() => {
  "use strict";
  const model = globalThis.__ghrcWebsiteShortcuts;
  const root = document.getElementById("website-shortcuts-settings");
  if (!root || !model || globalThis.__ghrcSettingsContext?.active() === false) return;
  const list = root.querySelector("#website-shortcuts-list");
  const urlInput = root.querySelector("#website-shortcut-url");
  const labelInput = root.querySelector("#website-shortcut-label");
  const addButton = root.querySelector("#add-website-shortcut");
  const status = root.querySelector("#website-shortcuts-status");
  let shortcuts = [];
  let busy = true;

  function button(label, action, disabled = false) {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "secondary";
    item.textContent = label;
    item.disabled = disabled || busy;
    item.addEventListener("click", action);
    return item;
  }

  function render() {
    addButton.disabled = busy || shortcuts.length >= model.MAX_SHORTCUTS;
    list.replaceChildren();
    for (const [index, entry] of shortcuts.entries()) {
      const row = document.createElement("div");
      row.className = "website-shortcut-setting";
      const label = document.createElement("input");
      label.type = "text";
      label.maxLength = 80;
      label.value = entry.label;
      label.placeholder = model.displayLabel(entry);
      label.setAttribute("aria-label", `Label for ${entry.url}`);
      label.disabled = busy;
      label.addEventListener("change", () => {
        const next = [...shortcuts];
        next[index] = { ...entry, label: label.value };
        void save(next);
      });
      const url = document.createElement("small");
      url.textContent = entry.url;
      const copy = document.createElement("div");
      copy.append(label, url);
      const move = (direction) => {
        const next = [...shortcuts];
        [next[index], next[index + direction]] = [next[index + direction], next[index]];
        void save(next);
      };
      const up = button("↑", () => move(-1), index === 0);
      up.setAttribute("aria-label", `Move ${model.displayLabel(entry)} up`);
      const down = button("↓", () => move(1), index === shortcuts.length - 1);
      down.setAttribute("aria-label", `Move ${model.displayLabel(entry)} down`);
      const remove = button("Remove", () => { void save(shortcuts.filter((_, i) => i !== index)); });
      remove.setAttribute("aria-label", `Remove ${model.displayLabel(entry)}`);
      row.append(copy, up, down, remove);
      list.append(row);
    }
    if (!shortcuts.length) list.textContent = "No website shortcuts yet.";
  }

  async function save(next, success = "Shortcuts saved.") {
    if (busy) return false;
    busy = true;
    render();
    try {
      const normalized = model.normalizedShortcuts(next);
      await chrome.storage.local.set({ [model.KEY]: normalized });
      shortcuts = normalized;
      status.textContent = success;
      return true;
    } catch (error) {
      status.textContent = `Could not save shortcuts: ${error.message}`;
      return false;
    } finally {
      busy = false;
      render();
    }
  }

  async function add() {
    if (busy || shortcuts.length >= model.MAX_SHORTCUTS) return;
    let url;
    try {
      url = model.parseUrl(urlInput.value);
      if (shortcuts.some(entry => entry.url === url.href)) throw new Error("That website is already saved.");
    } catch (error) {
      status.textContent = error.message;
      return;
    }
    busy = true;
    render();
    const label = labelInput.value.trim().slice(0, 80);
    status.textContent = "Looking up the website icon…";
    let icon = "";
    try {
      const access = { origins: [`${url.protocol}//${url.hostname}/*`] };
      if (await chrome.permissions.contains(access) || await chrome.permissions.request(access)) {
        icon = await model.loadFavicon(url.href);
      }
    } catch {
      // Saving the link is still useful without an icon or host permission.
    }
    busy = false;
    if (await save([...shortcuts, { url: url.href, label, icon }], icon ? "Shortcut added." : "Shortcut added with a letter icon.")) {
      urlInput.value = "";
      labelInput.value = "";
    }
  }

  addButton.addEventListener("click", () => { void add(); });
  for (const input of [urlInput, labelInput]) input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      void add();
    }
  });
  render();
  void chrome.storage.local.get({ [model.KEY]: [] }).then(stored => {
    shortcuts = model.normalizedShortcuts(stored[model.KEY]);
    busy = false;
    render();
  }).catch(error => { status.textContent = error.message; });
})();
