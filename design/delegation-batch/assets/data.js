/* 委派批量展示 · 共享示例数据与工具
   字段与 GroupThread 一致：targetBotId / requesterBotId / parentThreadId / batchId / status / title / createdAt / endedAt / stepCount。
   原型里 createdAt/endedAt 用「当天分钟数」简写。 */
(function () {
  const BOTS = {
    pm: { name: "产品总管", short: "产", h: 215 },
    tl: { name: "技术总管", short: "技", h: 262 },
    be: { name: "后端工程师", short: "后", h: 188 },
    fe: { name: "前端工程师", short: "前", h: 28 },
    qa: { name: "审查与测试员", short: "测", h: 330 },
    rs: { name: "技术与竞品调研员", short: "研", h: 150 },
    ui: { name: "UI/原型设计师", short: "设", h: 290 },
  };

  const ST = {
    running: { label: "进行中", rank: 2 },
    permission: { label: "待审批", rank: 1 },
    error: { label: "失败", rank: 0 },
    finished: { label: "已完成", rank: 3 },
    canceled: { label: "已取消", rank: 4 },
  };

  // t(id, 执行者, 发起人, 父线程, 批次, 状态, 标题, 开始, 结束, 步数)
  const t = (id, target, requester, parent, batch, status, title, created, ended, steps) =>
    ({ id, targetBotId: target, requesterBotId: requester, parentThreadId: parent, batchId: batch, status, title, createdAt: created, endedAt: ended, stepCount: steps });
  const H = (h, m) => h * 60 + m;

  // 真实例：产品总管 → 技术总管 → 后端/前端/测试，前端又拉后端协同
  const real8 = (over = {}) => [
    t("t1", "tl", "pm", null, "b1", "finished", "billing-subscriptions：提交 M2+M3 并拆解 M3 研发任务", H(13, 2), H(13, 20), 41),
    t("t2", "be", "tl", "t1", "b2", "finished", "【实现】M3 服务端：订阅核对、通知与每日备份", H(13, 21), H(14, 5), 96),
    t("t3", "fe", "tl", "t1", "b2", "running", "【实现】M3 前端：订阅、总览、草稿箱与个人设置", H(13, 21), null, 138),
    t("t4", "be", "fe", "t3", "b3", "finished", "【实现协同】M3 前端联调与全仓格式检查", H(14, 10), H(14, 31), 37),
    t("t5", "fe", "tl", "t1", "b4", "finished", "【联调】M3 前端格式检查提醒", H(14, 33), H(14, 40), 9),
    t("t6", "fe", "tl", "t1", "b5", "finished", "【联调】M3 最终格式检查仍有并行冲突", H(14, 45), H(14, 58), 22),
    t("t7", "be", "fe", "t3", "b6", "finished", "【实现协同】seed:m3 的前端隔离种子数据", H(15, 2), H(15, 15), 30),
    t("t8", "qa", "tl", "t1", "b7", "finished", "【验收】M3 种子脚本 be/fe 白名单校验", H(15, 18), H(15, 30), 26),
  ].map((x) => (over[x.id] ? { ...x, status: over[x.id], endedAt: over[x.id] === "running" || over[x.id] === "permission" ? null : x.endedAt } : x));

  const big = (() => {
    const rows = [t("t1", "tl", "pm", null, "b1", "finished", "billing-subscriptions：M3 研发拆解与全程编排", H(10, 2), H(10, 18), 52)];
    const c = (i, who, req, parent, batch, status, title, start, dur, steps) =>
      rows.push(t("c" + i, who, req, parent, batch, status, title, start, status === "running" || status === "permission" ? null : start + dur, steps));
    c(1, "be", "tl", "t1", "b2", "finished", "【实现】订阅扣费核对任务", H(10, 20), 40, 64);
    c(2, "fe", "tl", "t1", "b2", "finished", "【实现】订阅列表与详情页", H(10, 20), 52, 88);
    c(3, "rs", "tl", "t1", "b2", "finished", "【调研】Telegram Bot API 限频与 Bark 推送格式", H(10, 20), 18, 21);
    c(4, "be", "tl", "t1", "b3", "finished", "【实现】Telegram / Bark 模拟通知接口", H(11, 15), 30, 45);
    c(5, "be", "tl", "t1", "b3", "finished", "【实现】每日 03:00 自动备份，保留 14 份", H(11, 15), 26, 39);
    c(6, "fe", "tl", "t1", "b3", "finished", "【实现】个人设置页：资料、密码、通知", H(11, 15), 48, 77);
    c(21, "be", "fe", "c6", "b4", "finished", "【实现协同】通知设置接口字段对齐", H(11, 40), 12, 14);
    c(22, "ui", "fe", "c6", "b4", "finished", "【设计协同】通知记录的空状态与失败态", H(11, 40), 15, 11);
    c(7, "fe", "tl", "t1", "b5", "finished", "【实现】总览页订阅卡片", H(12, 10), 24, 36);
    c(8, "qa", "tl", "t1", "b6", "finished", "【验收】首轮 QA：订阅核对与通知", H(12, 40), 35, 58);
    c(9, "be", "tl", "t1", "b7", "finished", "【修复】QA-01 千分位服务费解析", H(13, 20), 14, 17);
    c(10, "fe", "tl", "t1", "b7", "finished", "【修复】QA-02 总览漏掉缺汇率的旧交易", H(13, 20), 19, 23);
    c(11, "be", "tl", "t1", "b7", "finished", "【修复】QA-03 坏行错误原因被覆盖", H(13, 20), 11, 12);
    c(12, "qa", "tl", "t1", "b8", "finished", "【复验】QA-01～03", H(13, 45), 16, 19);
    c(13, "fe", "tl", "t1", "b9", "finished", "【实现】草稿箱 iCloud 导入", H(14, 5), 33, 49);
    c(23, "be", "fe", "c13", "b10", "finished", "【实现协同】iCloud CSV 字段映射", H(14, 15), 13, 16);
    c(14, "be", "tl", "t1", "b11", "canceled", "【实现】管理页：通知通道真实推送测试", H(14, 40), 4, 3);
    c(15, "fe", "tl", "t1", "b12", "finished", "【联调】订阅详情的扣费时间轴", H(14, 50), 21, 27);
    c(16, "qa", "tl", "t1", "b13", "finished", "【验收】Docker 构建与 compose 健康检查", H(15, 15), 18, 22);
    c(20, "rs", "tl", "t1", "b13", "finished", "【调研】SQLite 在线备份 API 的一致性保证", H(15, 15), 15, 14);
    c(17, "fe", "tl", "t1", "b14", "running", "【修复】个人设置页窄屏横向滚动", H(15, 40), 0, 18);
    c(18, "be", "tl", "t1", "b14", "permission", "【实现】备份恢复演练脚本", H(15, 40), 0, 24);
    c(19, "qa", "tl", "t1", "b14", "running", "【验收】M3 全量回归", H(15, 42), 0, 31);
    return rows.sort((a, b) => a.createdAt - b.createdAt);
  })();

  const SCENES = {
    s1: {
      label: "1 个",
      cap: "1 个委派",
      user: "顺手核一下 Paseo 深浅主题的状态色和消息列宽，回头给设计用。",
      bot: "pm",
      text: "好的，交给调研员去核对 client/native.ts 里的状态色和消息区最大宽度，结果会写进 docs/research/。",
      threads: [t("r1", "rs", "pm", null, "b1", "running", "核对 Paseo 主题状态色与消息列宽", H(9, 12), null, 6)],
    },
    s3: {
      label: "3 并行",
      cap: "3 个并行委派（同批次、同一发起人）",
      user: "委派胶囊一多就很乱，出几个方向看看。",
      bot: "pm",
      text: "拆成三件事同时做：调研员核对 Linear 和 Slack 怎么折叠子任务，设计师出 3 套小样，技术总管评估把委派做成树需要改多少。",
      threads: [
        t("p1", "rs", "pm", null, "b1", "running", "【调研】Linear / Slack 子任务折叠方式核验", H(9, 30), null, 12),
        t("p2", "ui", "pm", null, "b1", "running", "【设计】委派批量展示 3 套小样", H(9, 30), null, 27),
        t("p3", "tl", "pm", null, "b1", "finished", "【评估】按 parentThreadId 组树的改动面", H(9, 30), H(9, 41), 15),
      ],
    },
    s8: {
      label: "8 多层",
      cap: "8 个多层委派（照真实例：7 已完成、1 进行中）",
      user: "M2 的问题修完了吗？M3 什么时候开工？",
      bot: "pm",
      text: "M2 首轮 QA 查出的 3 个问题已经全部关闭，测试 176 个通过。M3 已经开工，范围是订阅扣费核对、Telegram/Bark 提醒、每日备份和个人设置页，技术总管在拆任务给各位。",
      threads: real8(),
    },
    s8x: {
      label: "含审批+失败",
      cap: "8 个多层委派，含 1 待审批、1 失败",
      user: "M3 现在卡在哪？",
      bot: "pm",
      text: "前端还在做个人设置页。后端要跑一次重置种子数据的命令，需要你批准；测试员的白名单校验失败了，我先看日志再决定要不要回退。",
      threads: real8({ t7: "permission", t8: "error" }),
    },
    s23: {
      label: "24 项",
      cap: "24 个委派（2 进行中、1 待审批、1 已取消）",
      user: "M3 一整天的进度汇总一下。",
      bot: "pm",
      text: "M3 从上午开始一共派了 24 次任务：实现、联调、首轮 QA、修复和复验都走完了。现在还剩个人设置页窄屏修复和全量回归在跑，备份恢复演练脚本等你批准。",
      threads: big,
    },
  };
  const SCENE_ORDER = ["s1", "s3", "s8", "s8x", "s23"];

  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const clock = (m) => (m == null ? "" : `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
  const isAttention = (s) => s === "permission" || s === "error";
  const isActive = (s) => s === "running" || isAttention(s);
  const byRank = (a, b) => ST[a.status].rank - ST[b.status].rank || a.createdAt - b.createdAt;

  function counts(threads) {
    const c = { running: 0, permission: 0, error: 0, finished: 0, canceled: 0 };
    threads.forEach((x) => c[x.status]++);
    return c;
  }
  // 只有「同一发起人 + 同一批次 + 彼此无父子关系」才叫并行
  function isParallel(threads) {
    if (threads.length < 2) return false;
    const ids = new Set(threads.map((x) => x.id));
    return threads.every((x) => x.batchId === threads[0].batchId && x.requesterBotId === threads[0].requesterBotId && !ids.has(x.parentThreadId));
  }
  function headline(threads) {
    if (threads.length === 1) return "委派任务";
    return isParallel(threads) ? `并行委派 ${threads.length} 项` : `委派 ${threads.length} 项`;
  }
  // 状态计数片段（只出现非零项，异常在前）
  function countParts(threads, { short = false } = {}) {
    const c = counts(threads);
    const out = [];
    if (c.error) out.push({ s: "error", n: c.error, text: `${c.error} 失败` });
    if (c.permission) out.push({ s: "permission", n: c.permission, text: `${c.permission} 待审批` });
    if (c.running) out.push({ s: "running", n: c.running, text: `${c.running} 进行中` });
    if (c.finished) out.push({ s: "finished", n: c.finished, text: short ? `${c.finished} 完成` : `${c.finished} 已完成` });
    if (c.canceled) out.push({ s: "canceled", n: c.canceled, text: `${c.canceled} 已取消` });
    return out;
  }

  const ICON = {
    ext: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17 17 7M8 7h9v9"/></svg>',
    chev: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
    check: '<svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
    arrow: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  };
  function marker(status, size = 14) {
    const s = size;
    if (status === "running")
      return `<span class="mk st-running" style="width:${s}px;height:${s}px"><svg class="spin" width="${s - 2}" height="${s - 2}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><circle cx="12" cy="12" r="9" opacity=".25"/><path d="M21 12a9 9 0 0 0-9-9"/></svg></span>`;
    if (status === "permission")
      return `<span class="mk st-permission" style="width:${s}px;height:${s}px"><svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 19.5 6v5.5c0 4.3-3.1 7.9-7.5 9.5-4.4-1.6-7.5-5.2-7.5-9.5V6z"/><path d="M12 8.5v4M12 15.8h.01"/></svg></span>`;
    if (status === "error")
      return `<span class="mk st-error" style="width:${s}px;height:${s}px"><svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5h.01"/></svg></span>`;
    if (status === "canceled") return `<span class="mk st-canceled" style="width:${s}px;height:${s}px"><span class="ring"></span></span>`;
    return `<span class="mk st-finished" style="width:${s}px;height:${s}px"><span class="dot"></span></span>`;
  }
  const avatar = (key, size = 20) => {
    const b = BOTS[key];
    return `<span class="av" style="--s:${size}px;--h:${b.h}" aria-hidden="true">${b.short}</span>`;
  };
  const stText = (s) => `<span class="st-text st-${s}">${ST[s].label}</span>`;
  const aria = (x) => `${BOTS[x.targetBotId].name}：${x.title}，${ST[x.status].label}，由${BOTS[x.requesterBotId].name}派发。点击打开该成员会话`;

  // 模拟 onOpenAgentSession(botId, agentId)
  let toastTimer;
  function openSession(thread) {
    let el = document.querySelector(".toast");
    if (!el) {
      el = document.createElement("div");
      el.className = "toast";
      el.setAttribute("role", "status");
      document.body.appendChild(el);
    }
    el.textContent = `打开「${BOTS[thread.targetBotId].name}」的会话：${thread.title}`;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  /* 页面骨架：读 URL 参数（scene/theme/embed），渲染聊天流，委派区交给各方向的 render */
  function boot({ name, sub, render }) {
    const q = new URLSearchParams(location.search);
    const state = { scene: q.get("scene") || "s8", theme: q.get("theme") || "dark", opts: Object.fromEntries(q) };
    if (q.get("embed") === "1") document.body.classList.add("embed");
    const bar = document.createElement("div");
    bar.className = "proto-bar";
    const stage = document.createElement("main");
    stage.className = "stage";
    document.body.prepend(stage);
    document.body.prepend(bar);

    const all = new Map(); // 每个场景的线程表，按 id 查找
    const draw = () => {
      document.documentElement.setAttribute("data-theme", state.theme);
      const scenes = state.scene === "all" ? SCENE_ORDER : [state.scene];
      bar.innerHTML = `<span class="name">${esc(name)}<small>${esc(sub)}</small></span>
        <span class="seg" role="group" aria-label="场景">${[...SCENE_ORDER, "all"]
          .map((k) => `<button data-scene="${k}" aria-pressed="${state.scene === k}">${k === "all" ? "全部场景" : SCENES[k].label}</button>`)
          .join("")}</span>
        <span class="seg" role="group" aria-label="主题"><button data-theme-btn="dark" aria-pressed="${state.theme === "dark"}">深色</button><button data-theme-btn="light" aria-pressed="${state.theme === "light"}">浅色</button></span>`;
      stage.innerHTML = scenes
        .map((k) => {
          const sc = SCENES[k];
          const b = BOTS[sc.bot];
          return `${scenes.length > 1 ? `<div class="scene-cap">${esc(sc.cap)}</div>` : ""}
          <div class="msg-user">${esc(sc.user)}</div>
          <div class="msg-bot">${avatar(sc.bot, 28)}<div class="msg-body">
            <div class="who">${b.name}<time>${clock(Math.max(...sc.threads.map((x) => x.createdAt)) - 1)}</time></div>
            <div class="bubble">${esc(sc.text)}</div>
            <div class="deleg" data-deleg="${k}"></div>
          </div></div>`;
        })
        .join("");
      scenes.forEach((k) => {
        const host = stage.querySelector(`[data-deleg="${k}"]`);
        all.set(k, new Map(SCENES[k].threads.map((x) => [x.id, x])));
        render(host, SCENES[k].threads, { key: k, opts: state.opts });
      });
    };
    bar.addEventListener("click", (e) => {
      const s = e.target.closest("[data-scene]");
      const th = e.target.closest("[data-theme-btn]");
      if (s) state.scene = s.dataset.scene;
      if (th) state.theme = th.dataset.themeBtn;
      if (s || th) {
        const u = new URL(location.href);
        u.searchParams.set("scene", state.scene);
        u.searchParams.set("theme", state.theme);
        history.replaceState(null, "", u);
        draw();
      }
    });
    // 所有带 data-open 的元素都是「打开该成员会话」入口
    stage.addEventListener("click", (e) => {
      const o = e.target.closest("[data-open]");
      if (!o) return;
      const host = o.closest("[data-deleg]");
      const th = all.get(host.dataset.deleg).get(o.dataset.open);
      if (th) openSession(th);
    });
    window.addEventListener("message", (e) => {
      if (e.data && e.data.type === "set-theme") {
        state.theme = e.data.theme;
        draw();
      }
    });
    draw();
  }

  window.DB = { BOTS, ST, SCENES, SCENE_ORDER, esc, clock, isAttention, isActive, byRank, counts, isParallel, headline, countParts, ICON, marker, avatar, stText, aria, openSession, boot };
})();
