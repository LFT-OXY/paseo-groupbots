/* v6.5 小样共享工具：URL 参数、主题、像素头像、图标、toast、动效开关。
   这是探索草稿，不是已上线代码。 */
(function () {
  const q = new URLSearchParams(location.search);
  const P = {
    theme: q.get("theme") || "light",       // light | dark
    screen: q.get("screen") || "bot",       // bot | team | map
    state: q.get("state") || "template",    // bot：custom | template | caps ；team：new | edit
    step: q.get("step") || "1",             // 手机两步式：1 选起点 | 2 填配置
    motion: q.get("motion") || "on",        // on | off（模拟 prefers-reduced-motion）
    embed: q.get("embed") === "1",
  };
  V65.params = P;
  V65.q = q;
  const root = document.documentElement;
  root.dataset.theme = P.theme;
  root.dataset.screen = P.screen;
  if (P.embed) root.classList.add("embed");
  /** 系统减少动效或 ?motion=off 时为 true；CSS 用 html.reduce-motion 关闭动效 */
  V65.reduceMotion = P.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (V65.reduceMotion) root.classList.add("reduce-motion");

  /* ---------- 种子随机 ---------- */
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rng(seed) { let a = hash(seed); return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
  V65.hue = (seed) => hash(seed + "h") % 360;

  /** 像素头像（近似 client/Avatar.tsx 的像素精灵）：7×7 左右对称，种子决定色相 */
  V65.avatar = function (seed, size = 32, opts = {}) {
    const r = rng(seed), h = V65.hue(seed), dark = root.dataset.theme === "dark";
    const g = 7, cells = [];
    for (let y = 1; y < g - 1; y++) for (let x = 0; x < 4; x++) if (r() > 0.48) { cells.push([x + 0, y]); if (x !== 3) cells.push([6 - x, y]); }
    const bg = dark ? `hsl(${h} 45% 22%)` : `hsl(${h} 80% 92%)`;
    const fg = dark ? `hsl(${h} 75% 70%)` : `hsl(${h} 65% 42%)`;
    const rad = opts.square ? 22 : 50;
    const rects = cells.map(([x, y]) => `<rect x="${x + 1.5}" y="${y + 1.5}" width="1.02" height="1.02"/>`).join("");
    return `<svg class="px-av" width="${size}" height="${size}" viewBox="0 0 10 10" aria-hidden="true" style="border-radius:${rad}%;background:${bg}"><g fill="${fg}" shape-rendering="crispEdges">${rects}</g></svg>`;
  };
  /** 团队队徽：圆角方块 + 对称像素图形 */
  V65.logo = function (seed, size = 28) { return V65.avatar(seed, size, { square: true }); };

  /* ---------- 图标（lucide 路径，stroke 1.5） ---------- */
  const I = {
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    crown: '<path d="M2 18h20M3 7l4.5 4L12 4l4.5 7L21 7l-2 11H5z"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    chevronDown: '<path d="m6 9 6 6 6-6"/>',
    shuffle: '<path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
    upload: '<path d="M12 15V3m0 0-4 4m4-4 4 4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
    fileJson: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1M14 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    bot: '<rect x="4" y="8" width="16" height="12" rx="2"/><path d="M12 8V4M9 13v2M15 13v2"/>',
    pencil: '<path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/>',
    arrowLeft: '<path d="M19 12H5m7 7-7-7 7-7"/>',
    cpu: '<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3"/>',
    brain: '<path d="M12 5a3 3 0 0 0-5.9.8A3 3 0 0 0 4 11a3 3 0 0 0 1 5.2A3 3 0 0 0 12 18zM12 5a3 3 0 0 1 5.9.8A3 3 0 0 1 20 11a3 3 0 0 1-1 5.2A3 3 0 0 1 12 18z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    puzzle: '<path d="M19.4 14.6a2 2 0 1 0 0-3.2V7a1 1 0 0 0-1-1h-4.4a2 2 0 1 0-3.2 0H6a1 1 0 0 0-1 1v4.4a2 2 0 1 1 0 3.2V19a1 1 0 0 0 1 1h4.4a2 2 0 1 1 3.2 0h4.8a1 1 0 0 0 1-1z"/>',
    plug: '<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8z"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    message: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
    fileText: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    bookmark: '<path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    alert: '<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>',
    play: '<path d="M6 4l14 8-14 8z"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    folder: '<path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z"/>',
    sliders: '<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
    replay: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  };
  V65.icon = (name, size = 16, cls = "") => `<svg class="ic ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || ""}</svg>`;

  /* ---------- toast：原型里代替真实副作用（创建、打开设置等） ---------- */
  V65.toast = function (text) {
    let el = document.getElementById("v65-toast");
    if (!el) { el = document.createElement("div"); el.id = "v65-toast"; el.className = "v65-toast"; el.setAttribute("role", "status"); document.body.appendChild(el); }
    el.textContent = text; el.classList.add("show");
    clearTimeout(V65._tt); V65._tt = setTimeout(() => el.classList.remove("show"), 1800);
  };

  V65.esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  V65.isNarrow = () => innerWidth < 720;

  /** 独立打开时的原型控制条：切换界面 / 状态 / 主题 / 动效（嵌入 index 时隐藏） */
  V65.protoBar = function (title) {
    const bar = document.createElement("div");
    bar.className = "proto-bar";
    const link = (k, v) => { const n = new URLSearchParams(location.search); n.set(k, v); if (k === "screen") n.delete("state"); return "?" + n.toString(); };
    const seg = (k, opts, cur) => `<span class="pb-seg">${opts.map(([v, l]) => `<a href="${link(k, v)}" aria-current="${v === cur}">${l}</a>`).join("")}</span>`;
    const st = P.screen === "bot" ? seg("state", [["custom", "自定义"], ["template", "选模板"], ["caps", "能力多选"]], P.state)
      : P.screen === "team" ? seg("state", [["new", "新建"], ["edit", "编辑"]], P.state === "edit" ? "edit" : "new") : seg("motion", [["on", "动效开"], ["off", "减少动效"]], P.motion);
    bar.innerHTML = `<b>${title}</b><small>探索草稿</small>${seg("screen", [["bot", "新建 Bot"], ["team", "团队弹窗"], ["map", "团队视图"]], P.screen)}${st}${seg("theme", [["light", "浅色"], ["dark", "深色"]], P.theme)}`;
    document.body.prepend(bar);
  };
})();
