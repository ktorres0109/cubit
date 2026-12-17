// claude.ai. User messages: [data-testid='user-message'] (confirmed by a
// logged-in user report 2026-10-14). Assistant: .font-claude-response, the
// selector four independently maintained 2026 projects use (rdrr 2026-04,
// notebooklm-jetpack 2026-04, Claude-Usage-Tracker 2026-07, prompt-copilot
// 2026-07). Not verified here: claude.ai blocks automated browsers.
globalThis.__asd.registerAdapter({
  id: "claude",
  label: "Claude",
  newChatPath: "/new",
  match: (h) => h === "claude.ai",
  sel: {
    // Sidebar entries for File > Open, and the site's own "new chat" control.
    chats: ["a[href^='/chat/']"],
    fileInput: ["input[data-testid='file-upload']", "input[type='file']"],
    newChat: ["a[href='/new']"],
    input: [
      "[data-testid='chat-input'][contenteditable='true']",
      "div[enterkeyhint][contenteditable='true']",
      "div.ProseMirror[contenteditable='true']",
      "fieldset [contenteditable='true']",
      "fieldset textarea",
    ],
    send: [
      "button[aria-label='Send message']",
      "button[aria-label*='Send' i]",
      "fieldset button[type='submit']",
      "fieldset div[data-state] button[type='button'].font-medium",
    ],
    stop: [
      "button[aria-label='Stop response']",
      "button[aria-label*='Stop' i]",
    ],
    user: ["[data-testid='user-message']", "[data-testid*='user-message']"],
    assistant: [
      ".font-claude-response",
      "[class*='font-claude-response']",
      "[data-testid='assistant-message']",
      ".font-claude-message",
      "[data-is-streaming]",
      "[data-testid*='assistant-message']",
      "div[class*='font-claude']",
    ],
  },
  content(el, role) {
    if (role === "user") return [el];
    // A response can be split into several markdown blocks around tool use.
    const parts = globalThis.__asd.all(
      [".standard-markdown", ".progressive-markdown", "[class*='markdown']"],
      el
    );
    return parts.length ? parts : [el];
  },
  cleanTitle: globalThis.__asd.titleCleaner(/\s*[-|]\s*Claude\s*$/i, /^(Claude|New chat)?$/i),
  junk: ["[data-testid='action-bar-copy']", "[data-testid*='action-bar']"],
});
