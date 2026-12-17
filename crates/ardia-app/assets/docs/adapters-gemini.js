// gemini.google.com. Selectors checked against the live site 2026-10-14
// (model-response > model-response-content / structured-content-container).
globalThis.__asd.registerAdapter({
  id: "gemini",
  label: "Gemini",
  newChatPath: "/app",
  match: (h) => h === "gemini.google.com",
  sel: {
    // Sidebar entries for File > Open, and the site's own "new chat" control.
    chats: ["a[href^='/app/']", "[data-test-id='conversation']", ".conversation-items-container .conversation"],
    fileInput: ["input[type='file']"],
    newChat: ["[data-test-id='new-chat-button'] a", "[data-test-id='new-chat-button'] button", "a[href='/app']"],
    input: [
      "rich-textarea .ql-editor[contenteditable='true']",
      ".ql-editor[contenteditable='true']",
      "[contenteditable='true'][role='textbox']",
      "textarea",
    ],
    send: [
      "button.send-button:not(.stop)",
      "button[aria-label='Send message']",
      "button[aria-label*='Send' i]",
    ],
    stop: [
      "button.send-button.stop",
      "button[aria-label='Stop response']",
      "button[aria-label*='Stop' i]",
    ],
    user: ["user-query"],
    assistant: ["model-response"],
  },
  content(el, role) {
    const asd = globalThis.__asd;
    if (role === "user") {
      const lines = asd.all([".query-text-line", ".query-text"], el);
      return lines.length ? lines : [el];
    }
    const parts = asd.all(
      [
        "model-response-content .markdown",
        "structured-content-container .markdown",
        "message-content .markdown",
        "model-response-content",
        "message-content",
      ],
      el
    );
    return parts.length ? parts : [el];
  },
  cleanTitle: globalThis.__asd.titleCleaner(/\s*[-|]\s*(Google\s+)?Gemini\s*$/i, /^((Google\s+)?Gemini|New chat)?$/i),
  junk: [
    "model-thoughts",
    "thinking-overlay",
    ".response-container-header",
    ".response-footer",
    "sources-list",
    "source-footnote",
  ],
});
