(() => {
  "use strict";
  const context = globalThis.__ghrcSettingsContext;
  if (context?.active() === false) return;
  const anchor = document.getElementById("hide-model-controls")?.closest("label.preference");
  if (!anchor) return;

  const fields = [
    ["nativePowerDisplayText", "Composer model display", "Text color"],
    ["nativePowerDisplayBorder", "Composer model display", "Border color"],
    ["nativePowerPopoutText", "Model picker popout", "Text color"],
    ["nativePowerPopoutBorder", "Model picker popout", "Border color"],
  ];
  const hex = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
  let previous = anchor;
  for (const [key, surface, name] of fields) {
    const row = document.createElement("div");
    row.className = "preference";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.setAttribute("aria-label", "Override " + surface + " " + name);
    const label = document.createElement("label");
    const title = document.createElement("strong");
    title.textContent = surface + " · " + name;
    const help = document.createElement("small");
    help.textContent = "Turn off to use the existing theme.";
    const input = document.createElement("input");
    input.type = "color";
    input.id = key;
    input.setAttribute("aria-label", surface + " " + name);
    input.value = name === "Border color" ? "#0969da" : "#202124";
    input.disabled = true;
    label.htmlFor = key;
    label.append(title, help, input);
    row.append(toggle, label);
    previous.after(row);
    previous = row;
    void chrome.storage.local.get({ [key]: null }).then(value => {
      if (!hex(value[key])) return;
      toggle.checked = true;
      input.value = value[key];
      input.disabled = false;
    }).catch(context?.report || console.error);
    function save() {
      input.disabled = !toggle.checked;
      void chrome.storage.local.set({ [key]: toggle.checked && hex(input.value) ? input.value : null })
        .catch(context?.report || console.error);
    }
    toggle.addEventListener("change", save);
    input.addEventListener("change", save);
  }
})();
