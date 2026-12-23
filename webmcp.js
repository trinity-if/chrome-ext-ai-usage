// AI Usage WebMCP tools (runs in the page main world).
// Registers tools when document.modelContext is available (Chrome origin trial / testing flag).
// Falls back silently: the visible panel and JSON tag still work without WebMCP.
(function () {
  const modelContext = document.modelContext || navigator.modelContext;
  if (!modelContext || typeof modelContext.registerTool !== "function") {
    document.documentElement.dataset.aipmWebmcp = "unavailable";
    return;
  }

  function readData() {
    const tag = document.getElementById("aipm-usage-data");
    if (!tag) return { usage: null, strings: [], prompt: "" };
    try { return JSON.parse(tag.textContent); } catch (e) { return { usage: null, strings: [], prompt: "" }; }
  }

  const tools = [
    {
      name: "get_ai_usage",
      description: "Get the user's AI usage: used percent, remaining percent, reset time, and extra tokens remaining.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        const data = readData();
        return { usage: data.usage || null };
      }
    },
    {
      name: "get_agent_prompt",
      description: "Get the user's note/prompt with current usage and string records filled in.",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: async () => {
        const data = readData();
        return { prompt: data.prompt || "", strings: data.strings || [] };
      }
    },
    {
      name: "write_agent_string",
      description: "Write one string record (key and value) into the user's AI Usage agent notebook stored by the extension.",
      inputSchema: {
        type: "object",
        properties: {
          key: { type: "string", description: "Record key, for example today-focus" },
          value: { type: "string", description: "Record content" }
        },
        required: ["key", "value"]
      },
      annotations: { readOnlyHint: false, consequentialHint: false },
      execute: async ({ key, value }) => {
        window.postMessage({ source: "aipm-webmcp", type: "write-string", key: String(key || ""), value: String(value || "") }, location.origin);
        return { ok: true, key: String(key || "") };
      }
    }
  ];

  Promise.allSettled(tools.map((tool) => modelContext.registerTool(tool))).then((results) => {
    const ok = results.some((r) => r.status === "fulfilled");
    document.documentElement.dataset.aipmWebmcp = ok ? "available" : "failed";
    window.postMessage({ source: "aipm-webmcp", type: "status", status: ok ? "available" : "failed" }, location.origin);
  });
})();
