chrome.runtime.onMessage.addListener((message, sender) => {
  const tab = sender.tab;
  if (!tab) return;
  if (message.gesture === "newTab") chrome.tabs.create({ windowId: tab.windowId, index: tab.index + 1 });
  if (message.gesture === "close") chrome.tabs.remove(tab.id);
});
