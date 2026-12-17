// chatgpt.com / chat.openai.com. Two layouts exist side by side (checked
// 2026-10-14): the newer "octane" UI (textarea[name=prompt],
// li[data-message-role]) served to logged-out visitors, and the older
// ProseMirror UI (#prompt-textarea, [data-message-author-role]). Each chain
// lists the newer selector first and falls back to the older one.
globalThis.__asd.registerAdapter({
  id: "chatgpt",
  label: "ChatGPT",
  newChatPath: "/",
  match: (h) => h === "chatgpt.com" || h === "chat.openai.com",
  sel: {
    // Sidebar entries for File > Open, and the site's own "new chat" control.
    chats: ["nav a[href^='/c/']", "a[href^='/c/']"],
    fileInput: ["input[type='file']"],
    newChat: ["a[data-testid='create-new-chat-button']", "nav a[href='/']"],
    input: [
      "textarea[name='prompt']",
      "#prompt-textarea[contenteditable='true']",
      "#prompt-textarea",
      "form div.ProseMirror[contenteditable='true']",
      "form textarea",
    ],
    send: [
      "button[aria-label='Send message']",
      "#composer-submit-button",
      "button[data-testid='send-button']",
      "form button[aria-label*='Send' i]",
    ],
    stop: [
      "button[aria-label='Stop generating']",
      "button[data-testid='stop-button']",
      "button[aria-label*='Stop' i]",
    ],
    user: ["li[data-message-role='user']", "[data-message-author-role='user']"],
    assistant: ["li[data-message-role='assistant']", "[data-message-author-role='assistant']"],
  },
  content(el, role) {
    const asd = globalThis.__asd;
    if (role === "user") {
      const t = asd.all(["[data-user-message-copy]", "[data-user-message-bubble]", ".whitespace-pre-wrap"], el);
      return t.length ? t : [el];
    }
    const parts = asd.all(["[data-assistant-markdown-root]", ".markdown"], el);
    return parts.length ? parts : [el];
  },
  cleanTitle: globalThis.__asd.titleCleaner(/\s*[-|]\s*ChatGPT\s*$/i, /^(ChatGPT|New chat)?(:.*)?$/i),
  junk: ["[data-message-attribution]", "[data-message-actions]", "[role='status']", "[data-assistant-placeholder-slot]"],
});
