// Loaded before darkreader.js. Its API build wraps chrome.runtime.sendMessage and drops the returned promise,
// and in Firefox content scripts browser.runtime is the same object, so dark.js keeps the original here.
var ztSend = browser.runtime.sendMessage.bind(browser.runtime);
