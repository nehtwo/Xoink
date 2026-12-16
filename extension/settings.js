import { copyDefaults, getCopyOptions, normalizePercent } from "./copy-options.js";

const tabs = [...document.querySelectorAll('[role="tab"]')];
const fields = [...document.querySelectorAll("#settings-panel input")];
const sliders = fields.filter(field => field.type === "range");
const border = document.querySelector("#post-border");
const amount = document.querySelector("#post-dither-amount");
const status = document.querySelector("#settings-status");
const savedOptions = { ...copyDefaults };

function updateSliders() {
  amount.disabled = border.disabled || !border.checked;
  for (const slider of sliders) {
    const value = `${slider.value}%`;
    document.querySelector(`output[for="${slider.id}"]`).value = value;
    slider.setAttribute("aria-valuetext", value);
  }
}

function fieldValue(field) {
  return field.type === "range" ? field.valueAsNumber : field.checked;
}

function setField(field, value) {
  if (field.type === "range") field.value = normalizePercent(value, copyDefaults[field.name]);
  else field.checked = value !== false;
}

function selectTab(selected) {
  for (const tab of tabs) {
    const active = tab === selected;
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
    document.getElementById(tab.getAttribute("aria-controls")).hidden = !active;
  }
}

for (const [index, tab] of tabs.entries()) {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", event => {
    const target = {
      ArrowLeft: tabs[(index + tabs.length - 1) % tabs.length],
      ArrowRight: tabs[(index + 1) % tabs.length],
      Home: tabs[0],
      End: tabs.at(-1),
    }[event.key];
    if (!target) return;
    event.preventDefault();
    selectTab(target);
    target.focus();
  });
}

getCopyOptions().then(saved => {
  Object.assign(savedOptions, saved);
  for (const field of fields) setField(field, saved[field.name]);
}).catch(() => { status.textContent = "Couldn’t load settings."; }).finally(() => {
  for (const field of fields) field.disabled = false;
  updateSliders();
});

for (const slider of sliders) slider.addEventListener("input", updateSliders);
let saveSequence = 0;
for (const field of fields) {
  field.addEventListener("change", async () => {
    const version = ++saveSequence;
    const value = fieldValue(field);
    updateSliders();
    try {
      await chrome.storage.local.set({ [field.name]: value });
      savedOptions[field.name] = value;
      if (saveSequence === version) status.textContent = "[ SAVED ]";
    } catch {
      if (fieldValue(field) === value) setField(field, savedOptions[field.name]);
      updateSliders();
      if (saveSequence === version) status.textContent = "Couldn’t save the setting.";
    }
  });
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  for (const field of fields) {
    if (!Object.hasOwn(changes, field.name)) continue;
    setField(field, changes[field.name].newValue ?? copyDefaults[field.name]);
    savedOptions[field.name] = fieldValue(field);
  }
  updateSliders();
});
