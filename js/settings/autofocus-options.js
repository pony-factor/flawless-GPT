(() => {
  if (globalThis.__ghrcSettingsContext?.active() === false) return;
  const AUTO_FOCUS_SETTING_KEY = "autoFocusComposer";
  const FORCE_HIGH_SETTING_KEY = "forceHighThinking";
  const CLIPBOARD_SEND_SETTING_KEY = "showClipboardSendButton";
  const MESSAGE_QUEUE_BUTTON_SETTING_KEY = "showMessageQueueButton";
  const HOVER_REVEAL_SIDEBAR_SETTING_KEY = "hoverRevealSidebar";

  function bindCheckbox(input, settingKey, defaultValue) {
    if (!input) return;

    void chrome.storage.local.get({ [settingKey]: defaultValue }).then((settings) => {
      input.checked = Boolean(settings[settingKey]);
    }).catch((globalThis.__ghrcSettingsContext?.report || console.error));

    input.addEventListener("change", () => {
      void chrome.storage.local.set({ [settingKey]: input.checked }).catch((globalThis.__ghrcSettingsContext?.report || console.error));
    });
  }

  function bindInvertedCheckbox(input, settingKey, defaultValue) {
    if (!input) return;

    void chrome.storage.local.get({ [settingKey]: defaultValue }).then((settings) => {
      input.checked = !Boolean(settings[settingKey]);
    }).catch((globalThis.__ghrcSettingsContext?.report || console.error));

    input.addEventListener("change", () => {
      void chrome.storage.local.set({ [settingKey]: !input.checked }).catch((globalThis.__ghrcSettingsContext?.report || console.error));
    });
  }

  const autoFocusInput = document.getElementById("auto-focus-composer");
  bindCheckbox(autoFocusInput, AUTO_FOCUS_SETTING_KEY, true);
  bindCheckbox(document.getElementById("restore-spellcheck-drafts"), "restoreSpellcheckDrafts", false);
  bindCheckbox(document.getElementById("monthly-chat-projects"), "monthlyChatProjects", false);
  bindCheckbox(document.getElementById("block-voice-prompts"), "blockVoicePrompts", false);
  bindInvertedCheckbox(document.getElementById("hide-message-queue-button"), MESSAGE_QUEUE_BUTTON_SETTING_KEY, false);

  const chatInteractionFieldset = document.getElementById("chatgpt-interaction-settings")
    || autoFocusInput?.closest("fieldset");
  const chatDisplayFieldset = document.getElementById("chatgpt-display-settings")
    || chatInteractionFieldset;
  const disableWorkPreference = document.getElementById("disable-work-mode")?.closest("label.preference");

  let sidebarHoverInput = document.getElementById("hover-reveal-sidebar");
  if (!sidebarHoverInput && chatDisplayFieldset) {
    const preference = document.createElement("label");
    preference.className = "preference";
    preference.innerHTML = `
      <input id="hover-reveal-sidebar" type="checkbox" />
      <span>
        <strong>Reveal sidebar on hover</strong>
        <small>Hover along the left rail to reveal the sidebar. On layouts with Library, hover below it. The sidebar stays open while you use it or its menus, then collapses when you move away.</small>
      </span>
    `;
    const dictationPreference = document.getElementById("hide-dictation-button")?.closest("label.preference");
    if (dictationPreference) dictationPreference.insertAdjacentElement("afterend", preference);
    else chatDisplayFieldset.append(preference);
    sidebarHoverInput = preference.querySelector("input");
  }
  bindCheckbox(sidebarHoverInput, HOVER_REVEAL_SIDEBAR_SETTING_KEY, false);

  let highInput = document.getElementById("force-high-thinking");
  if (!highInput && chatInteractionFieldset) {
    const preference = document.createElement("label");
    preference.className = "preference";
    preference.innerHTML = `
      <input id="force-high-thinking" type="checkbox" />
      <span>
        <strong id="use-preferred-thinking-level">Use latest GPT at High</strong>
        <small>Checks the newest available numbered GPT model and your selected reasoning level before ordinary sends.</small>
      </span>
    `;
    if (disableWorkPreference) disableWorkPreference.insertAdjacentElement("afterend", preference);
    else chatInteractionFieldset.append(preference);
    highInput = preference.querySelector("input");
  }
  bindCheckbox(highInput, FORCE_HIGH_SETTING_KEY, false);

  if (highInput && !document.getElementById("preferred-thinking-level")) {
    const preference = document.createElement("label");
    preference.className = "preference";
    preference.innerHTML = `
      <input id="preferred-thinking-level" type="range" min="0" max="1" step="1" value="1" />
      <span><strong>Thinking level: <output for="preferred-thinking-level">High</output></strong>
      <small>Standard or High for ordinary sends. Extra High remains a separate one-shot action.</small></span>
    `;
    highInput.closest("label.preference").after(preference);
    const slider = preference.querySelector("input"), output = preference.querySelector("output");
    const render = () => {
      output.textContent = slider.value === "0" ? "Standard" : "High";
      slider.setAttribute("aria-valuetext", output.textContent);
      const toggleTitle = document.getElementById("use-preferred-thinking-level");
      if (toggleTitle) toggleTitle.textContent = "Use latest GPT at " + output.textContent;
    };
    slider.setAttribute("aria-label", "Preferred thinking level");
    render();
    const report = globalThis.__ghrcSettingsContext?.report || console.error;
    void chrome.storage.local.get({ preferredThinkingLevel: "high" }).then(settings => {
      slider.value = settings.preferredThinkingLevel === "standard" ? "0" : "1";
      render();
    }).catch(report);
    slider.addEventListener("input", render);
    slider.addEventListener("change", () => {
      void chrome.storage.local.set({ preferredThinkingLevel: slider.value === "0" ? "standard" : "high" }).catch(report);
    });
  }

  if (chatInteractionFieldset && !document.getElementById("show-extra-high-send-button")) {
    const preference = document.createElement("label");
    preference.className = "preference";
    preference.innerHTML = `
      <input id="show-extra-high-send-button" type="checkbox" />
      <span>
        <strong>Show Extra High Send button</strong>
        <small>Send a single message with Extra High using an icon beside Send. Ordinary sends return to your selected thinking level while this is enabled.</small>
      </span>
    `;
    if (highInput) (document.getElementById("preferred-thinking-level") || highInput).closest("label.preference").after(preference);
    else chatInteractionFieldset.append(preference);
    bindCheckbox(preference.querySelector("input"), "showExtraHighSendButton", false);
  }

  let clipboardSendInput = document.getElementById("show-clipboard-send-button");
  if (!clipboardSendInput && chatInteractionFieldset) {
    const preference = document.createElement("label");
    preference.className = "preference";
    preference.innerHTML = `
      <input id="show-clipboard-send-button" type="checkbox" />
      <span>
        <strong>Show clipboard queue button</strong>
        <small>Adds a button that queues clipboard text without interrupting the response or replacing your draft.</small>
      </span>
    `;
    const queuePreference = document.getElementById("hide-message-queue-button")?.closest("label.preference");
    const highPreference = highInput?.closest("label.preference");
    const anchor = queuePreference || highPreference || disableWorkPreference;
    if (anchor) anchor.insertAdjacentElement("afterend", preference);
    else chatInteractionFieldset.append(preference);
    clipboardSendInput = preference.querySelector("input");
  }
  bindCheckbox(clipboardSendInput, CLIPBOARD_SEND_SETTING_KEY, false);
})();
