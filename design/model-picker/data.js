// Paseo GroupBots 模型选择器原型共享数据与主题 Token
// 数据结构对齐 client/chat/composer/ModelPicker.tsx 与 client/panel/AgentSections.tsx

window.PASEO_DATA = (() => {
  const THINKING_STANDARD = [
    { id: "low", label: "Low", short: "Low", level: 1, desc: "快速响应，浅层推理" },
    { id: "medium", label: "Medium", short: "Med", level: 2, desc: "日常均衡推理", isDefault: true },
    { id: "high", label: "High", short: "High", level: 3, desc: "复杂任务深度推演" },
    { id: "xhigh", label: "XHigh", short: "XHigh", level: 4, desc: "最高算力长链思考" },
  ];

  const THINKING_CLAUDE = [
    { id: "low", label: "Low", short: "Low", level: 1, desc: "轻量思考" },
    { id: "medium", label: "Medium", short: "Med", level: 2, desc: "标准思考", isDefault: true },
    { id: "high", label: "High", short: "High", level: 3, desc: "深度扩展思考" },
  ];

  const PROVIDERS = [
    {
      provider: "magpie",
      label: "Magpie",
      monogram: "M",
      status: "ready",
      defaultModeId: "default",
      models: [
        {
          id: "magpie/gemini-4-neon-gemini-check-2026",
          label: "Gemini 4 Neon · gemini-check-2026",
          isDefault: true,
          isSelectable: true,
          thinkingOptions: THINKING_STANDARD,
        },
        {
          id: "magpie/gemini-4-flash-preview-202608",
          label: "Gemini 4 Flash · preview-202608",
          isSelectable: true,
          thinkingOptions: THINKING_STANDARD,
        },
        {
          id: "magpie/gemini-3.5-pro-ultra-long-context",
          label: "Gemini 3.5 Pro · ultra-long-context",
          isSelectable: true,
          thinkingOptions: THINKING_STANDARD,
        },
        {
          id: "magpie/deepseek-r2-reasoner-2026",
          label: "DeepSeek R2 Reasoner · 2026",
          isSelectable: true,
          thinkingOptions: THINKING_CLAUDE,
        },
      ],
    },
    {
      provider: "claude",
      label: "Claude",
      monogram: "C",
      status: "ready",
      defaultModeId: "bypassPermissions",
      models: [
        {
          id: "claude-opus-4-6-20261101",
          label: "Claude Opus 4.6",
          isDefault: true,
          isSelectable: true,
          thinkingOptions: THINKING_CLAUDE,
        },
        {
          id: "claude-sonnet-4-6-20261101",
          label: "Claude Sonnet 4.6",
          isSelectable: true,
          thinkingOptions: THINKING_CLAUDE,
        },
        {
          id: "claude-haiku-4-5-20260915",
          label: "Claude Haiku 4.5",
          isSelectable: true,
          thinkingOptions: [],
        },
      ],
    },
    {
      provider: "codex",
      label: "Codex",
      monogram: "X",
      status: "ready",
      defaultModeId: "full-auto",
      models: [
        {
          id: "gpt-5.3-codex-high-throughput",
          label: "GPT-5.3 Codex · high-throughput",
          isDefault: true,
          isSelectable: true,
          thinkingOptions: THINKING_STANDARD,
        },
        {
          id: "gpt-5.2-codex-mini",
          label: "GPT-5.2 Codex Mini",
          isSelectable: true,
          thinkingOptions: THINKING_CLAUDE,
        },
      ],
    },
    {
      provider: "opencode",
      label: "OpenCode",
      monogram: "O",
      status: "idle",
      defaultModeId: "default",
      models: [
        {
          id: "opencode/qwen-3-coder-480b-instruct",
          label: "Qwen 3 Coder 480B · instruct",
          isDefault: true,
          isSelectable: true,
          thinkingOptions: THINKING_CLAUDE,
        },
      ],
    },
  ];

  // Bot 持久化默认配置（右侧 ModelSection 修改此项）
  const INITIAL_BOT = {
    id: "bot-ui-designer",
    name: "UI/原型设计师",
    provider: "magpie",
    model: "magpie/gemini-4-neon-gemini-check-2026",
    thinkingOptionId: "medium",
    hostId: "",
    profileId: "prof-design",
  };

  // 当前已有会话的初始运行时状态（刻意演示「当前会话已临时覆盖思考档位为 XHigh」+ 超长模型名）
  const INITIAL_SESSION = {
    chatId: "chat-paseo-9182",
    provider: "magpie",
    model: "magpie/gemini-4-neon-gemini-check-2026",
    thinkingOptionId: "xhigh",
  };

  const HOSTS = [
    { id: "", label: "本机 (MacBook Pro)", status: "online", isLocal: true },
    { id: "srv-tokyo", label: "Tokyo-Lab-01", status: "online", isLocal: false },
    { id: "srv-gpu", label: "GPU-Runner-02", status: "offline", isLocal: false },
  ];

  const PROFILES = [
    {
      id: "prof-design",
      name: "设计打磨 · Gemini Neon",
      provider: "magpie",
      model: "magpie/gemini-4-neon-gemini-check-2026",
      thinkingOptionId: "medium",
    },
    {
      id: "prof-code",
      name: "工程研发 · Claude Opus",
      provider: "claude",
      model: "claude-opus-4-6-20261101",
      thinkingOptionId: "high",
    },
    {
      id: "prof-fast",
      name: "轻量速答 · Gemini Flash",
      provider: "magpie",
      model: "magpie/gemini-4-flash-preview-202608",
      thinkingOptionId: "low",
    },
  ];

  /** 将超长模型名结构化拆分为主名 + 副标识，避免截断成残缺省略号 */
  function splitModelLabel(label) {
    const raw = (label || "").trim();
    const parts = raw.split(/\s*·\s*/);
    if (parts.length >= 2) {
      return { primary: parts[0], secondary: parts.slice(1).join(" · ") };
    }
    return { primary: raw, secondary: "" };
  }

  function findProvider(providerId) {
    return PROVIDERS.find((p) => p.provider === providerId) || PROVIDERS[0];
  }

  function findModel(providerId, modelId) {
    const p = findProvider(providerId);
    if (!modelId) return p.models.find((m) => m.isDefault) || p.models[0];
    return p.models.find((m) => m.id === modelId) || p.models[0];
  }

  function findThinking(model, thinkingId) {
    if (!thinkingId) return null;
    return (model?.thinkingOptions || []).find((t) => t.id === thinkingId) || null;
  }

  function isSessionBotDefault(bot, session) {
    return (
      session.provider === bot.provider &&
      (session.model || null) === (bot.model || null) &&
      (session.thinkingOptionId || null) === (bot.thinkingOptionId || null)
    );
  }

  /** 统一浅/深主题管理：支持 URL ?theme=dark、localStorage 与父页面 postMessage 同步 */
  function initThemeSync(onThemeChange) {
    const params = new URLSearchParams(window.location.search);
    const initial = params.get("theme") || localStorage.getItem("paseo-picker-theme") || "dark";
    applyTheme(initial);

    window.addEventListener("message", (event) => {
      if (event.data && event.data.type === "paseo-theme" && (event.data.theme === "light" || event.data.theme === "dark")) {
        applyTheme(event.data.theme);
      }
    });

    function applyTheme(theme) {
      document.documentElement.setAttribute("data-theme", theme);
      try {
        localStorage.setItem("paseo-picker-theme", theme);
      } catch (_) {}
      if (typeof onThemeChange === "function") onThemeChange(theme);
    }

    return {
      getTheme: () => document.documentElement.getAttribute("data-theme") || "dark",
      setTheme: applyTheme,
      toggleTheme: () => {
        const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
        applyTheme(next);
        return next;
      },
    };
  }

  /** 共享 Paseo 语义色 CSS（直接注入，确保三套方向严格遵循同一套宿主 Token） */
  const SHARED_CSS = `
    :root, [data-theme="dark"] {
      --surface0: #141416;
      --surface1: #1a1a1d;
      --surface2: #232327;
      --surface3: #2d2d32;
      --surface-sidebar: #101012;
      --border: rgba(237, 237, 239, 0.09);
      --border-accent: rgba(237, 237, 239, 0.17);
      --foreground: #ededef;
      --foreground-muted: #9a9aa2;
      --foreground-extra-muted: #6e6e77;
      --accent: #5b9cf6;
      --accent-fg: #0b1220;
      --accent-subtle: rgba(91, 156, 246, 0.13);
      --accent-border: rgba(91, 156, 246, 0.34);
      --status-success: #35c264;
      --status-warning: #db932e;
      --status-warning-bg: rgba(219, 147, 46, 0.11);
      --status-warning-border: rgba(219, 147, 46, 0.28);
      --shadow-popover: 0 12px 32px rgba(0, 0, 0, 0.46), 0 2px 6px rgba(0, 0, 0, 0.28);
      --inset-highlight: inset 0 1px 0 rgba(255, 255, 255, 0.07);
    }
    [data-theme="light"] {
      --surface0: #f7f7f8;
      --surface1: #ffffff;
      --surface2: #f1f1f3;
      --surface3: #e6e6ea;
      --surface-sidebar: #f1f1f3;
      --border: rgba(23, 23, 26, 0.09);
      --border-accent: rgba(23, 23, 26, 0.17);
      --foreground: #17171a;
      --foreground-muted: #5c5c64;
      --foreground-extra-muted: #8a8a93;
      --accent: #2563eb;
      --accent-fg: #ffffff;
      --accent-subtle: rgba(37, 99, 235, 0.08);
      --accent-border: rgba(37, 99, 235, 0.28);
      --status-success: #299f51;
      --status-warning: #b37824;
      --status-warning-bg: rgba(179, 120, 36, 0.08);
      --status-warning-border: rgba(179, 120, 36, 0.24);
      --shadow-popover: 0 10px 28px rgba(0, 0, 0, 0.09), 0 1px 3px rgba(0, 0, 0, 0.06);
      --inset-highlight: inset 0 1px 0 rgba(255, 255, 255, 0.8);
    }
    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--surface0);
      color: var(--foreground);
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      font-size: 13px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
    }
    .mono {
      font-family: SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
      font-variant-numeric: tabular-nums;
    }
    .ease {
      transition: background-color 150ms cubic-bezier(0.22, 1, 0.36, 1),
                  border-color 150ms cubic-bezier(0.22, 1, 0.36, 1),
                  color 150ms cubic-bezier(0.22, 1, 0.36, 1),
                  opacity 150ms cubic-bezier(0.22, 1, 0.36, 1),
                  transform 150ms cubic-bezier(0.22, 1, 0.36, 1);
    }
    .popover-enter {
      animation: popIn 170ms cubic-bezier(0.22, 1, 0.36, 1) forwards;
    }
    @keyframes popIn {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    /* 克制细滚动条 */
    .thin-scroll::-webkit-scrollbar { width: 5px; height: 5px; }
    .thin-scroll::-webkit-scrollbar-track { background: transparent; }
    .thin-scroll::-webkit-scrollbar-thumb { background: var(--border-accent); border-radius: 99px; }
  `;

  function injectSharedCss() {
    const style = document.createElement("style");
    style.textContent = SHARED_CSS;
    document.head.appendChild(style);
  }

  /** 生成克制的 4 档思考阶梯 SVG（替代 Sparkles） */
  function thinkingBarsSvg(level, activeColor = "currentColor") {
    const lv = level || 0;
    const heights = [4, 6.5, 9, 11.5];
    const bars = heights
      .map((h, i) => {
        const y = 13 - h;
        const opacity = lv === 0 ? 0.42 : i < lv ? 1 : 0.22;
        return `<rect x="${1.5 + i * 3.2}" y="${y}" width="2" height="${h}" rx="0.8" fill="${activeColor}" opacity="${opacity}"/>`;
      })
      .join("");
    return `<svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">${bars}</svg>`;
  }

  return {
    PROVIDERS,
    INITIAL_BOT,
    INITIAL_SESSION,
    HOSTS,
    PROFILES,
    splitModelLabel,
    findProvider,
    findModel,
    findThinking,
    isSessionBotDefault,
    initThemeSync,
    injectSharedCss,
    thinkingBarsSvg,
  };
})();
