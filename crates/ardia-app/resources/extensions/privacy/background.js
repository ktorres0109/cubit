// Security levels, applied browser-wide. Standard: WebRTC only on the default public route, so local and VPN
// addresses never reach pages. Strict adds third-party cookie blocking and no WebRTC outside a proxy. Maximum adds
// JavaScript off everywhere except the origins allowed from the popup.
const LEVELS = ["standard", "strict", "maximum"];
const quiet = () => void chrome.runtime.lastError;

async function apply() {
  const stored = await chrome.storage.local.get(["level", "allowed"]);
  const level = LEVELS.includes(stored.level) ? stored.level : "standard";
  const allowed = Array.isArray(stored.allowed) ? stored.allowed : [];
  const strict = level !== "standard";
  chrome.privacy.network.webRTCIPHandlingPolicy.set(
    { value: strict ? "disable_non_proxied_udp" : "default_public_interface_only" }, quiet);
  if (strict) chrome.privacy.websites.thirdPartyCookiesAllowed.set({ value: false }, quiet);
  else chrome.privacy.websites.thirdPartyCookiesAllowed.clear({}, quiet);
  await new Promise((done) => chrome.contentSettings.javascript.clear({}, () => { quiet(); done(); }));
  if (level !== "maximum") return;
  chrome.contentSettings.javascript.set({ primaryPattern: "<all_urls>", setting: "block" }, quiet);
  for (const origin of allowed) {
    chrome.contentSettings.javascript.set({ primaryPattern: origin + "/*", setting: "allow" }, quiet);
  }
}

chrome.runtime.onStartup.addListener(apply);
chrome.runtime.onInstalled.addListener(apply);
chrome.runtime.onMessage.addListener((message, _sender, reply) => {
  if (!message || !message.apply) return;
  apply().then(() => reply(true));
  return true;
});
apply();
