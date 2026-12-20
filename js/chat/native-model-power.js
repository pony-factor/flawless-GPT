(() => {
  "use strict";
  const context = globalThis.__ghrcExtensionContext;
  if (!context?.active()) return;
  const setting = "nativeModelPowerDefault";
  const themeKeys = {
    nativePowerDisplayText: "--ghrc-native-power-display-text",
    nativePowerDisplayBorder: "--ghrc-native-power-display-border",
    nativePowerPopoutText: "--ghrc-native-power-popout-text",
    nativePowerPopoutBorder: "--ghrc-native-power-popout-border",
  };
  const theme = {};
  let themedTrigger, themedMenu;
  function styleTarget(node, key, names) {
    if (!node) return;
    for (const name of names) {
      const value = theme[name];
      const property = themeKeys[name];
      if (typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) {
        if (node.style.getPropertyValue(property) !== value) node.style.setProperty(property, value);
      } else if (node.style.getPropertyValue(property)) {
        node.style.removeProperty(property);
      }
    }
    const enabled = names.some(name => node.style.getPropertyValue(themeKeys[name]));
    node.toggleAttribute(key, enabled);
  }
  function clearTheme(node, key, names) {
    if (!node) return;
    node.removeAttribute(key);
    for (const name of names) node.style.removeProperty(themeKeys[name]);
  }
  function applyTheme(current) {
    const display = ["nativePowerDisplayText", "nativePowerDisplayBorder"];
    const popout = ["nativePowerPopoutText", "nativePowerPopoutBorder"];
    if (location.search || location.hash || (current && current.trigger !== themedTrigger)) {
      clearTheme(themedTrigger, "data-ghrc-native-power-display-theme", display);
      themedTrigger = current?.trigger;
    }
    if (current?.menu !== themedMenu) {
      clearTheme(themedMenu, "data-ghrc-native-power-popout-theme", popout);
      themedMenu = current?.menu;
    }
    styleTarget(themedTrigger, "data-ghrc-native-power-display-theme", display);
    styleTarget(themedMenu, "data-ghrc-native-power-popout-theme", popout);
  }

  const triggerQuery = 'button[aria-expanded="true"][aria-label="Select ChatGPT model"], button[aria-expanded="true"][aria-label="Select model"]';
  const powerQuery = '[aria-label="Power"], [role="slider"][aria-labelledby]';
  const activeMenus = '[role="menu"], [role="dialog"], [role="listbox"]';
  const normalize = value => String(value || "").replace(/\s+/g, " ").trim();
  const home = () => location.pathname === "/" && !location.search && !location.hash;
  const visible = node => Boolean(node?.isConnected && node.getClientRects().length &&
    !node.closest('[hidden], [inert], [aria-hidden="true"]'));
  const references = (node, attribute) => (node.getAttribute(attribute) || "").split(/\s+/)
    .filter(Boolean).map(id => document.getElementById(id)).filter(Boolean);
  const named = node => normalize(node.getAttribute("aria-label") ||
    references(node, "aria-labelledby").map(label => label.textContent).join(" "));
  function announced(power, menu) {
    const descriptions = references(power, "aria-describedby");
    // ChatGPT communicates position and keyboard help as separate references.
    if (descriptions.length === 2) {
      const position = /^(.{1,48}), ([1-9]\d*) of ([1-9]\d*)\.?$/i.exec(normalize(descriptions[0].textContent));
      const help = /^Use Left and Right arrow keys to adjust power\.?$/i.test(normalize(descriptions[1].textContent));
      if (position && help) {
        const [, label, index, count] = position;
        return +index <= +count && +count <= 10 ? { label, position: +index, count: +count } : null;
      }
    }
    const nodes = [...descriptions, ...menu.querySelectorAll('[aria-live], [role="status"]')];
    const found = new Map();
    for (const node of nodes) {
      const match = /^(.{1,48}), ([1-9]\d*) of ([1-9]\d*)\. Use Left and Right arrow keys to adjust power\.?$/i.exec(normalize(node.textContent));
      if (!match) continue;
      const [, label, position, count] = match;
      if (+position <= +count && +count <= 10) found.set(match[0], { label, position: +position, count: +count });
    }
    return found.size === 1 ? found.values().next().value : null;
  }
  function picker() {
    if (location.search || location.hash) return null;
    const triggers = [...document.querySelectorAll(triggerQuery)].filter(visible);
    if (triggers.length !== 1) return null;
    const [trigger] = triggers;
    const controlled = references(trigger, "aria-controls");
    const menus = controlled.length ?
      controlled.filter(node => node.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"]')) :
      [...document.querySelectorAll(activeMenus)]
        .filter(menu => visible(menu) && /^Select (ChatGPT )?model$/i.test(named(menu)));
    if (menus.length !== 1) return null;
    const [menu] = menus;
    const matchesPower = node => visible(node) && named(node) === "Power"
      && !node.matches('[aria-disabled="true"], :disabled');
    const powers = [...menu.querySelectorAll(powerQuery)].filter(matchesPower);
    // Native ChatGPT can portal the Power menu item and its description
    // outside the trigger's controlled shell. Require the focused, explicitly
    // described native control on first observation; never guess another menu.
    if (!powers.length && controlled.length === 1) {
      const candidate = marker || document.activeElement;
      if (candidate?.matches('[role="menuitem"][aria-label="Power"][aria-describedby]') &&
          matchesPower(candidate) &&
          [...document.querySelectorAll('[role="menuitem"][aria-label="Power"][aria-describedby]')]
            .filter(matchesPower).length === 1) powers.push(candidate);
    }
    if (powers.length !== 1) return null;
    const [power] = powers;
    const surface = power.closest(activeMenus) || (menu.contains(power) ? menu : power.parentElement);
    const state = announced(power, surface);
    return state ? { trigger, menu: surface, power, state } : null;
  }
  let saved, marker, button, armed = false, tried = false, manual = false, running = false;
  let generation = 0;
  const same = (a, b) => a && b && a.count === b.count && a.position === b.position && a.label === b.label;
  const valid = value => value && typeof value.label === "string" && value.label.length <= 48 &&
    Number.isInteger(value.position) && Number.isInteger(value.count) && value.position >= 1 &&
    value.position <= value.count && value.count <= 10;
  function mark(current) {
    if (marker === current?.power && (!button || button.isConnected)) return;
    marker?.removeAttribute("data-ghrc-native-model-power");
    button?.remove();
    marker = current?.power;
    button = null;
    if (!marker) return;
    marker.setAttribute("data-ghrc-native-model-power", "");
    if (!home()) return;
    button = document.createElement("button");
    button.type = "button";
    button.className = "ghrc-native-power-default";
    button.addEventListener("click", event => {
      if (!event.isTrusted || !home()) return;
      event.preventDefault();
      const current = picker();
      if (!current || current.power !== marker) return;
      saved = same(saved, current.state) ? null : current.state;
      void chrome.storage.local.set({ [setting]: saved }).catch(() => {});
      check();
    });
    current.menu.append(button);
  }
  function delay() { return new Promise(resolve => setTimeout(resolve, 40)); }
  async function apply(current, target) {
    running = true;
    const token = generation;
    const original = current.state;
    const read = () => {
      if (manual || !home() || token !== generation || !context.active()) return null;
      const candidate = picker();
      return candidate?.power === current.power ? candidate.state : null;
    };
    async function go(position) {
      for (let remaining = original.count; remaining > 0; remaining--) {
        const before = read();
        if (!before || before.count !== original.count) return null;
        if (before.position === position) return before;
        const key = position > before.position ? "ArrowRight" : "ArrowLeft";
        current.power.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        let next = read();
        for (let n = 0; next?.position === before.position && n < 5; n++) {
          await delay();
          next = read();
        }
        if (!next || next.position !== before.position + (key === "ArrowRight" ? 1 : -1)) return null;
      }
      return read();
    }
    try {
      const final = await go(target.position);
      if (!same(final, target) && read()) await go(original.position);
    } finally {
      running = false;
      check();
    }
  }
  function check() {
    if (!context.active()) return;
    const current = picker();
    mark(current);
    applyTheme(current);
    if (!current) return;
    if (button) {
      const text = same(saved, current.state) ? "Forget default power" : "Use this power by default";
      if (button.textContent !== text) button.textContent = text;
    }
    if (!armed || tried || manual || running || !home() || !valid(saved)) return;
    tried = true;
    if (saved.count === current.state.count && !same(saved, current.state)) void apply(current, saved);
  }
  function interact(event) {
    if (!event.isTrusted) return;
    if (event.target?.closest?.('button[aria-label="Select ChatGPT model"], button[aria-label="Select model"]')) {
      if (event.type === "pointerdown" || ["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) armed = true;
      return;
    }
    const current = picker();
    if (current?.menu.contains(event.target) && !button?.contains(event.target)) { manual = true; generation++; }
  }
  const storage = (changes, area) => {
    if (area !== "local") return;
    if (changes[setting]) saved = changes[setting].newValue;
    for (const key of Object.keys(themeKeys)) if (changes[key]) theme[key] = changes[key].newValue;
    check();
  };
  void chrome.storage.local.get({ [setting]: null, ...Object.fromEntries(Object.keys(themeKeys).map(key => [key, null])) })
    .then(value => { saved = value[setting]; Object.assign(theme, value); check(); }).catch(() => {});
  chrome.storage.onChanged.addListener(storage);
  for (const event of ["pointerdown", "keydown"]) document.addEventListener(event, interact, true);
  document.addEventListener("focusin", check, true);
  const observer = new MutationObserver(check);
  observer.observe(document, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeFilter: ["aria-expanded", "aria-controls", "aria-hidden", "hidden", "aria-describedby"] });
  context.onStop(() => {
    generation++;
    observer.disconnect();
    document.removeEventListener("focusin", check, true);
    chrome.storage.onChanged.removeListener(storage);
    for (const event of ["pointerdown", "keydown"]) document.removeEventListener(event, interact, true);
    mark(null);
    clearTheme(themedTrigger, "data-ghrc-native-power-display-theme", ["nativePowerDisplayText", "nativePowerDisplayBorder"]);
    clearTheme(themedMenu, "data-ghrc-native-power-popout-theme", ["nativePowerPopoutText", "nativePowerPopoutBorder"]);
  });
  check();
})();
