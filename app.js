/* 电商上新素材 AI 生成 — 前端逻辑（无外部依赖） */
(function () {
  "use strict";

  // ---------------- 基础工具 ----------------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const money = (n) => (Math.round(n * 100) / 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmt = (n, d = 2) => Number(n).toLocaleString("zh-CN", { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

  let toastTimer = 0;
  function toast(msg) {
    const el = $("#toast");
    if (!el) return;
    el.textContent = msg;
    el.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.style.display = "none"; }, 2600);
  }

  function storeGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function storeSet(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* 隐私模式忽略 */ } }

  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  function cx2d(c) { return c.getContext("2d", { willReadFrequently: true }); }
  function rr(ctx, x, y, w, h, r) {
    const rad = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function titleLen(s) {
    let n = 0;
    for (const ch of String(s || "")) n += /[^\x00-\xff]/.test(ch) ? 2 : 1;
    return n;
  }
  function truncateTitle(s, max = 60) {
    let out = "", n = 0;
    for (const ch of String(s || "")) {
      const w = /[^\x00-\xff]/.test(ch) ? 2 : 1;
      if (n + w > max - 2) break;
      out += ch; n += w;
    }
    return out + "…";
  }

  // ---------------- 规则词表 ----------------
  const BANNED = [
    { term: "顶级", to: "高品质" }, { term: "极品", to: "优质" },
    { term: "最好", to: "较好" }, { term: "最佳", to: "合适" },
    { term: "最强", to: "较强" }, { term: "最高级", to: "高阶" },
    { term: "第一品牌", to: "知名品牌" }, { term: "国家级", to: "行业认证" },
    { term: "世界级", to: "广受认可" }, { term: "绝对", to: "相对" },
    { term: "100%", to: "高比例" }, { term: "永久", to: "长效" },
    { term: "万能", to: "多用途" }, { term: "无副作用", to: "温和" },
    { term: "纯天然", to: "植物来源" }, { term: "特供", to: "专供款" }
  ];
  const MEDICAL = [
    { term: "治疗", to: "护理" }, { term: "消炎", to: "舒缓" },
    { term: "根治", to: "改善" }, { term: "抗炎", to: "舒缓" },
    { term: "杀菌", to: "清洁" }, { term: "药用", to: "护理" },
    { term: "医美", to: "美容护理" }, { term: "去疤", to: "淡化外观" },
    { term: "抗癌", to: "日常护理" }
  ];
  const CAT_TAG = { "家居日用": "家居好物", "美妆个护": "护肤分享", "服饰箱包": "穿搭日常", "食品饮料": "吃货日记", "数码配件": "数码好物" };
  const TONE_WORD = { "活泼种草": "真心安利", "专业可信": "实测下来", "高端质感": "细节见质感", "促销冲量": "这波价格可以" };

  // ---------------- 状态 ----------------
  const state = {
    sample: -1,
    image: null,          // { src, cut, ratio, name, bgRemoved }
    info: null,
    result: null,         // { info, copy, images, poster, mode, model, generatedAt }
    review: {},           // id -> ok|edit|bad
    assumptions: {
      perMonth: 10, scenePrice: 50, posterPrice: 80, copyHours: 2, hourly: 30,
      imagePrice: 0.2, retry: 1.5, reviewMin: 20, tokensIn: 1500, tokensOut: 2500,
      priceIn: 2, priceOut: 8, sub: 199, tradDays: 3, aiDays: 0.5, scenes: 6
    },
    busy: false,
    stale: false,
    api: { available: false, model: "" },
    progress: [],
    compliance: null
  };

  // ---------------- 示例商品图（canvas 手绘） ----------------
  const SAMPLES = [
    {
      key: "cup", label: "保温杯", brand: "山野", name: "316不锈钢保温杯 500ml", price: 129,
      cat: "家居日用", tone: "专业可信",
      points: ["316不锈钢内胆", "12小时保温", "一键开盖单手喝", "480g轻量杯身"],
      paint(ctx, S) {
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, S, S);
        const cx = S / 2, top = S * 0.24, bw = S * 0.30, bh = S * 0.52;
        const x = cx - bw / 2, y = top;
        const body = ctx.createLinearGradient(x, 0, x + bw, 0);
        body.addColorStop(0, "#245f5b"); body.addColorStop(0.18, "#3f807a");
        body.addColorStop(0.42, "#8ec9bf"); body.addColorStop(0.62, "#5a9d94");
        body.addColorStop(1, "#1f4f4c");
        ctx.fillStyle = body; rr(ctx, x, y + S * 0.06, bw, bh, S * 0.045); ctx.fill();
        // 杯盖
        const cap = ctx.createLinearGradient(x, 0, x + bw, 0);
        cap.addColorStop(0, "#20262b"); cap.addColorStop(0.35, "#4a555c");
        cap.addColorStop(0.7, "#2b3339"); cap.addColorStop(1, "#171c20");
        ctx.fillStyle = cap; rr(ctx, x - S * 0.012, y, bw + S * 0.024, S * 0.075, S * 0.022); ctx.fill();
        ctx.fillStyle = "#0e1215"; rr(ctx, x + bw * 0.18, y - S * 0.012, bw * 0.64, S * 0.018, S * 0.009); ctx.fill();
        // 高光
        const hl = ctx.createLinearGradient(x, 0, x + bw, 0);
        hl.addColorStop(0, "rgba(255,255,255,0)"); hl.addColorStop(0.22, "rgba(255,255,255,.55)");
        hl.addColorStop(0.32, "rgba(255,255,255,.08)"); hl.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = hl; rr(ctx, x + bw * 0.08, y + S * 0.08, bw * 0.22, bh - S * 0.06, S * 0.02); ctx.fill();
        // 标签带
        ctx.fillStyle = "#e9dfcb"; ctx.fillRect(x + bw * 0.04, y + bh * 0.52, bw * 0.92, S * 0.075);
        ctx.fillStyle = "#245f5b"; ctx.font = `600 ${S * 0.026}px "PingFang SC", sans-serif`; ctx.textAlign = "center";
        ctx.fillText("山野 · 316", cx, y + bh * 0.52 + S * 0.049);
        ctx.fillStyle = "#d8e9e6"; ctx.fillRect(x + bw * 0.15, y + S * 0.055, bw * 0.7, S * 0.012);
      }
    },
    {
      key: "serum", label: "精华液", brand: "素研", name: "玻色因紧致精华液 30ml", price: 269,
      cat: "美妆个护", tone: "高端质感",
      points: ["顶级玻色因配方", "2周淡纹", "敏感肌可用", "无香精无酒精"],
      paint(ctx, S) {
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, S, S);
        const cx = S / 2, bw = S * 0.235, bh = S * 0.42, x = cx - bw / 2, y = S * 0.30;
        // 瓶身
        const g = ctx.createLinearGradient(x, 0, x + bw, 0);
        g.addColorStop(0, "#8a5a17"); g.addColorStop(0.2, "#c99433");
        g.addColorStop(0.45, "#f3d98b"); g.addColorStop(0.68, "#c08a2c"); g.addColorStop(1, "#6f4510");
        ctx.fillStyle = g; rr(ctx, x, y, bw, bh, S * 0.045); ctx.fill();
        // 肩部与瓶颈
        ctx.fillStyle = "#b98426"; rr(ctx, cx - bw * 0.30, y - S * 0.045, bw * 0.60, S * 0.055, S * 0.015); ctx.fill();
        ctx.fillStyle = "#2a2a2e"; rr(ctx, cx - bw * 0.22, y - S * 0.115, bw * 0.44, S * 0.075, S * 0.012); ctx.fill();
        ctx.fillStyle = "#111114"; rr(ctx, cx - bw * 0.26, y - S * 0.135, bw * 0.52, S * 0.028, S * 0.01); ctx.fill();
        // 标签
        ctx.fillStyle = "#fbf9f4"; ctx.fillRect(x + bw * 0.06, y + bh * 0.30, bw * 0.88, S * 0.16);
        ctx.fillStyle = "#2b2620"; ctx.textAlign = "center";
        ctx.font = `600 ${S * 0.030}px "PingFang SC", sans-serif`;
        ctx.fillText("素研", cx, y + bh * 0.39);
        ctx.font = `400 ${S * 0.017}px "PingFang SC", sans-serif`; ctx.fillStyle = "#6b6155";
        ctx.fillText("B5 FIRMING SERUM", cx, y + bh * 0.435);
        ctx.fillStyle = "#b98426"; ctx.fillRect(cx - bw * 0.18, y + bh * 0.285, bw * 0.36, S * 0.006);
        // 高光
        const hl = ctx.createLinearGradient(x, 0, x + bw, 0);
        hl.addColorStop(0, "rgba(255,255,255,0)"); hl.addColorStop(0.28, "rgba(255,255,255,.6)");
        hl.addColorStop(0.4, "rgba(255,255,255,.05)"); hl.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = hl; rr(ctx, x + bw * 0.10, y + S * 0.02, bw * 0.20, bh - S * 0.04, S * 0.02); ctx.fill();
      }
    },
    {
      key: "bag", label: "帆布包", brand: "日常制所", name: "加厚帆布托特包 大容量", price: 79,
      cat: "服饰箱包", tone: "活泼种草",
      points: ["16安加厚帆布", "可装14寸电脑", "肩带加固不勒肩", "内袋分层"],
      paint(ctx, S) {
        ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, S, S);
        const cx = S / 2, top = S * 0.36, bw = S * 0.46, bh = S * 0.38;
        const x = cx - bw / 2, y = top;
        // 提手
        ctx.strokeStyle = "#c9b48d"; ctx.lineWidth = S * 0.022; ctx.lineCap = "round";
        ctx.beginPath(); ctx.moveTo(cx - bw * 0.28, y + S * 0.01);
        ctx.quadraticCurveTo(cx - bw * 0.22, y - S * 0.17, cx, y - S * 0.17);
        ctx.quadraticCurveTo(cx + bw * 0.22, y - S * 0.17, cx + bw * 0.28, y + S * 0.01); ctx.stroke();
        // 包身
        const g = ctx.createLinearGradient(x, 0, x + bw, 0);
        g.addColorStop(0, "#cdbb98"); g.addColorStop(0.25, "#f0e4c9");
        g.addColorStop(0.55, "#e3d3b1"); g.addColorStop(1, "#b9a47e");
        ctx.fillStyle = g; ctx.beginPath();
        ctx.moveTo(x + S * 0.018, y); ctx.lineTo(x + bw - S * 0.018, y);
        ctx.lineTo(x + bw, y + bh); ctx.lineTo(x, y + bh); ctx.closePath(); ctx.fill();
        // 侧边阴影
        const sh = ctx.createLinearGradient(x + bw * 0.72, 0, x + bw, 0);
        sh.addColorStop(0, "rgba(90,70,40,0)"); sh.addColorStop(1, "rgba(90,70,40,.20)");
        ctx.fillStyle = sh; ctx.fillRect(x + bw * 0.72, y, bw * 0.28, bh);
        // 缝线
        ctx.strokeStyle = "rgba(120,95,58,.55)"; ctx.lineWidth = S * 0.004; ctx.setLineDash([S * 0.012, S * 0.010]);
        ctx.beginPath(); ctx.moveTo(x + S * 0.03, y + S * 0.028); ctx.lineTo(x + bw - S * 0.03, y + S * 0.028); ctx.stroke();
        ctx.setLineDash([]);
        // 内袋
        ctx.fillStyle = "rgba(255,255,255,.55)"; rr(ctx, cx - bw * 0.16, y + bh * 0.34, bw * 0.32, bh * 0.42, S * 0.01); ctx.fill();
        ctx.strokeStyle = "rgba(120,95,58,.45)"; ctx.lineWidth = S * 0.003; ctx.stroke();
        // 小标
        ctx.fillStyle = "#6b5a3e"; ctx.textAlign = "center";
        ctx.font = `600 ${S * 0.026}px "PingFang SC", sans-serif`;
        ctx.fillText("日常制所", cx, y + bh * 0.24);
        ctx.font = `400 ${S * 0.015}px "PingFang SC", sans-serif`; ctx.fillStyle = "#8b7856";
        ctx.fillText("DAILY STUDIO", cx, y + bh * 0.285);
      }
    }
  ];

  function buildSamples() {
    const wrap = $("#samples");
    wrap.innerHTML = "";
    SAMPLES.forEach((s, i) => {
      if (!s.canvas) {
        s.canvas = makeCanvas(640, 640);
        s.paint(cx2d(s.canvas), 640);
        s.cutInfo = cutout(s.canvas);
      }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.innerHTML = '<canvas width="70" height="70"></canvas><span>' + esc(s.label) + "</span>";
      cx2d(btn.querySelector("canvas")).drawImage(s.canvas, 0, 0, 70, 70);
      btn.addEventListener("click", () => applySample(i));
      wrap.appendChild(btn);
    });
  }

  // ---------------- 白底抠图 ----------------
  function cutout(srcCanvas) {
    const max = 720;
    const scale = Math.min(1, max / Math.max(srcCanvas.width, srcCanvas.height));
    const w = Math.max(1, Math.round(srcCanvas.width * scale));
    const h = Math.max(1, Math.round(srcCanvas.height * scale));
    const work = makeCanvas(w, h);
    const wctx = cx2d(work);
    wctx.drawImage(srcCanvas, 0, 0, w, h);
    const img = wctx.getImageData(0, 0, w, h);
    const d = img.data;
    const bg = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    let head = 0, tail = 0;
    const nearWhite = (p) => {
      const r = d[p], g = d[p + 1], b = d[p + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      return mn >= 230 && mx - mn <= 22;
    };
    const push = (x, y) => {
      const i = y * w + x;
      if (!bg[i] && nearWhite(i * 4)) { bg[i] = 1; queue[tail++] = i; }
    };
    for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
    for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
    while (head < tail) {
      const i = queue[head++];
      const x = i % w, y = (i / w) | 0;
      if (x > 0) push(x - 1, y);
      if (x < w - 1) push(x + 1, y);
      if (y > 0) push(x, y - 1);
      if (y < h - 1) push(x, y + 1);
    }
    const alpha = new Uint8ClampedArray(w * h);
    let bgCount = 0;
    for (let i = 0; i < w * h; i++) {
      if (bg[i]) { alpha[i] = 0; bgCount++; } else alpha[i] = 255;
    }
    // 边缘羽化：贴着背景的一圈半透明，第二圈轻微透明
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (bg[i]) continue;
        let n1 = 0, n2 = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            if (bg[yy * w + xx]) { if (Math.abs(dx) + Math.abs(dy) === 1) n1++; else n2++; }
          }
        }
        if (n1) alpha[i] = 150;
        else if (n2) alpha[i] = 215;
      }
    }
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (alpha[y * w + x] > 12) {
          if (x < x0) x0 = x; if (x > x1) x1 = x;
          if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
      }
    }
    if (x1 < 0) return { canvas: srcCanvas, ratio: 1, bgRemoved: 0 };
    const pad = 2;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
    x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    for (let i = 0; i < w * h; i++) d[i * 4 + 3] = alpha[i];
    const tmp = makeCanvas(w, h);
    cx2d(tmp).putImageData(img, 0, 0);
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const out = makeCanvas(bw, bh);
    cx2d(out).drawImage(tmp, x0, y0, bw, bh, 0, 0, bw, bh);
    return { canvas: out, ratio: (bw * bh) / (w * h), bgRemoved: bgCount / (w * h) };
  }

  function drawFit(canvas, source) {
    const ctx = cx2d(canvas);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const s = Math.min(canvas.width / source.width, canvas.height / source.height) * 0.92;
    const w = source.width * s, h = source.height * s;
    ctx.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
  }

  function renderPreview() {
    if (!state.image) return;
    $("#preview").style.display = "flex";
    drawFit($("#pvSrc"), state.image.src);
    drawFit($("#pvCut"), state.image.cut);
    const pct = Math.round(state.image.ratio * 100);
    $("#cutInfo").textContent = state.image.bgRemoved < 0.02
      ? "未检测到纯白背景，已保留整张图"
      : `商品占比 ${pct}%`;
  }

  function applySample(i) {
    const s = SAMPLES[i];
    if (!s || !s.cutInfo) return;
    state.sample = i;
    state.image = { src: s.canvas, cut: s.cutInfo.canvas, ratio: s.cutInfo.ratio, bgRemoved: s.cutInfo.bgRemoved, name: s.label };
    $("#inName").value = s.name;
    $("#inBrand").value = s.brand;
    $("#inPrice").value = s.price;
    $("#inCat").value = s.cat;
    $("#inTone").value = s.tone;
    $("#inPoints").value = s.points.join("\n");
    $$("#samples button").forEach((b, j) => b.classList.toggle("on", j === i));
    renderPreview();
    updateWarn();
    if (state.result) setStale(true);
  }

  // ---------------- 输入 ----------------
  function readInfo() {
    const points = $("#inPoints").value.split(/\n+/).map((s) => s.trim()).filter(Boolean).slice(0, 6);
    return {
      name: $("#inName").value.trim(),
      brand: $("#inBrand").value.trim() || "本店",
      price: Number($("#inPrice").value) || 0,
      cat: $("#inCat").value,
      tone: $("#inTone").value,
      points,
      platforms: $$("#inPlat input:checked").map((x) => x.value)
    };
  }

  function setStale(v) {
    state.stale = !!v;
    $("#stale").style.display = v ? "block" : "none";
  }

  function updateWarn() {
    const info = readInfo();
    const text = [info.name].concat(info.points).join(" ");
    const hits = [];
    BANNED.forEach((r) => { if (text.includes(r.term)) hits.push(r.term + "→" + r.to); });
    if (info.cat === "美妆个护") MEDICAL.forEach((r) => { if (text.includes(r.term)) hits.push(r.term + "→" + r.to); });
    $("#inWarn").innerHTML = hits.length
      ? '<div class="warnline">检测到广告法/医疗宣称风险：' + esc(hits.join("；")) + "。生成后可在“合规质检”里一键替换。</div>"
      : "";
  }

  // ---------------- 文案生成 ----------------
  function localCopy(info, seed) {
    const rnd = mulberry32(seed || Date.now() % 100000);
    const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
    const p = info.points.length ? info.points : ["用料扎实", "日常好用"];
    const brand = info.brand || "本店";
    const shortName = info.name.length > 18 ? info.name.slice(0, 18) + "…" : info.name;
    const price = info.price ? "¥" + info.price : "好价";
    const tw = TONE_WORD[info.tone] || "值得看";
    const scene = {
      "家居日用": "家里那些用久了才知道差别的东西",
      "美妆个护": "每天都要上脸的东西",
      "服饰箱包": "每天出门都要带的东西",
      "食品饮料": "嘴馋时来一口的东西",
      "数码配件": "每天都用得上的小配件"
    }[info.cat] || "日常要用的东西";
    const titlePool = [
      `${brand} ${shortName}｜${p[0]}，${p[1] || p[0]}`,
      `【${info.cat}】${shortName} ${p[1] || p[0]} ${price}到手`,
      `${tw}：${shortName}，${p[2] || p[0]}这点很加分`,
      `${shortName}怎么选？看这${p.length}点就够了`,
      `${brand}${shortName} ${p[0]} ${p[2] || p[1] || ""} ${price}`
    ];
    const titles = [];
    for (let i = 0; i < 5; i++) {
      let t = titlePool[(i + Math.floor(rnd() * 2)) % titlePool.length];
      if (i > 1 && rnd() > 0.55) t += " " + pick(["亲测", "回购款", "新手友好", "不踩雷"]);
      t = t.replace(/\s+/g, " ").trim();
      if (titleLen(t) > 60) t = truncateTitle(t, 60); // 本地模板保证不超长；大模型/手改仍会走长度校验
      titles.push(t);
    }
    const detail = [
      "【先说结论】",
      `${brand}这款${shortName}，${p[0]}是它最实在的地方。${price}这个价位，适合想先买一件试试、又不想在质量上将就的人。`,
      "",
      `【${p.length}个具体的地方】`,
      ...p.map((pt, i) => `${i + 1}. ${pt}：${[
        "这一点在日常使用里最容易被感知，不需要额外学习成本。",
        "不是堆参数，而是直接影响用起来的顺手程度。",
        "买之前最容易忽略、用一周后最容易觉得值的一项。",
        "同价位里不常见，建议下单前对照自己的使用场景确认。",
        "细节做得到位，长期用下来差别会越来越明显。"
      ][i % 5]}`),
      "",
      "【适合谁】",
      `适合正在挑${scene}、希望一次买对的人。${info.price >= 200 ? "预算充足的话可以直接入；预算紧就先收藏，等有活动再下手。" : "价格不高，作为日常替换或送人都合适。"}`,
      "",
      "【购买提示】",
      `品牌：${brand}｜类目：${info.cat}｜售价：${price}。下单前确认规格与库存，收到后按说明使用。`
    ].join("\n");
    const notes = [
      {
        title: `${pick(["用了两周才敢说", "真心话", "回购第二次"])}｜${shortName}`,
        body: `最近在找${scene}，挑了很久最后留下这个。最打动我的是${p[0]}，${p[1] ? p[1] + "也很实用，" : ""}日常用起来不用小心翼翼。${price}这个价格，我觉得对得起用料。用了一段时间没有出现糟心的小毛病，属于会推荐给朋友的那类。`,
        tags: ["#好物分享", "#" + (CAT_TAG[info.cat] || "日常好物"), "#真实体验"]
      },
      {
        title: `${brand}这个${shortName.split(" ")[0]}，${pick(["买完没后悔", "比想象中好用", "适合懒人"])}`,
        body: `一开始是被${p[0]}吸引，到手后发现${p[p.length - 1]}也做得很到位。${info.tone === "高端质感" ? "整体质感比图片更稳，放在家里不突兀。" : "用起来很顺手，不用研究半天说明书。"}如果你也在纠结要不要买，我的建议是先想清楚使用频率：用得勤就值，用不上再便宜也是浪费。`,
        tags: ["#" + (CAT_TAG[info.cat] || "日常好物"), "#开箱", "#购物分享"]
      }
    ];
    const script = [
      { sec: "0–3s", shot: "手持商品靠近镜头，背景干净", line: `还在为${scene}发愁？看这个${shortName}。` },
      { sec: "3–8s", shot: "商品旋转展示，给细节特写", line: `${p[0]}，这是它最直观的卖点。` },
      { sec: "8–15s", shot: "上手使用，拍真实动作", line: `${p[1] || p[0]}，用起来不用额外适应。` },
      { sec: "15–22s", shot: "对比普通款，指出差别", line: `${p[2] || p[1] || p[0]}，同价位里不常见。` },
      { sec: "22–28s", shot: "价格与规格同框", line: `${price}，品牌是${brand}，规格和库存看下方。` },
      { sec: "28–32s", shot: "商品定格，字幕提示", line: "想换的可以先收藏，活动期再下单。" }
    ];
    return { titles, detail, notes, script, model: "local" };
  }

  async function fetchCopy(info) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const res = await fetch("/api/copy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(info),
        signal: ctrl.signal
      });
      if (!res.ok) throw new Error("HTTP " + res.status);
      const data = await res.json();
      if (!data || !data.copy) throw new Error("返回格式不正确");
      return { copy: data.copy, model: data.model || "大模型" };
    } finally {
      clearTimeout(timer);
    }
  }

  function reviewHTML(id) {
    const v = state.review[id];
    return `<div class="review" data-review-group="${esc(id)}">
      <button type="button" data-review="ok" class="${v === "ok" ? "sel-ok" : ""}">直接可用</button>
      <button type="button" data-review="edit" class="${v === "edit" ? "sel-edit" : ""}">改后可用</button>
      <button type="button" data-review="bad" class="${v === "bad" ? "sel-bad" : ""}">不可用</button>
    </div>`;
  }

  function renderCopy() {
    const panel = $("#p-copy");
    if (!state.result || !state.result.copy) {
      panel.innerHTML = '<div class="empty">生成后在这里查看和修改文案。</div>';
      return;
    }
    const c = state.result.copy;
    const titleRows = c.titles.map((t, i) => {
      const len = titleLen(t);
      return `<div class="title-item" style="flex-wrap:wrap">
        <input type="text" data-copy="title" data-i="${i}" value="${esc(t)}" aria-label="标题 ${i + 1}" style="flex:1 1 100%">
        <div class="row" style="width:100%;justify-content:space-between">
          <span class="len ${len > 60 ? "badc" : "muted"}">${len}/60</span>
          <div class="row">${reviewHTML("t" + i)}<button type="button" class="mini" data-regen="t${i}">换一条</button></div>
        </div>
      </div>`;
    }).join("");
    const noteHTML = c.notes.map((n, i) => `<div class="card">
      <div class="asset-head"><b>小红书笔记 ${i + 1}</b><div class="row">${reviewHTML("note" + i)}<button type="button" class="mini" data-regen="note${i}">重新生成</button></div></div>
      <label class="f">标题</label>
      <input type="text" data-copy="note-title" data-i="${i}" value="${esc(n.title)}">
      <label class="f">正文</label>
      <textarea rows="5" data-copy="note-body" data-i="${i}">${esc(n.body)}</textarea>
      <label class="f">话题标签</label>
      <input type="text" data-copy="note-tags" data-i="${i}" value="${esc(n.tags.join(" "))}">
    </div>`).join("");
    const scriptRows = c.script.map((s, i) => `<tr>
      <td><input type="text" data-copy="script" data-i="${i}" data-field="sec" value="${esc(s.sec)}"></td>
      <td><input type="text" data-copy="script" data-i="${i}" data-field="shot" value="${esc(s.shot)}"></td>
      <td><textarea rows="2" data-copy="script" data-i="${i}" data-field="line">${esc(s.line)}</textarea></td>
    </tr>`).join("");
    panel.innerHTML = `
      <div class="card">
        <div class="asset-head"><b>商品标题（5 条，淘宝按 60 字符计，汉字算 2）</b></div>
        ${titleRows}
        <div class="small muted" style="margin-top:8px">每条标题单独审核；可点“换一条”重写。</div>
      </div>
      <div class="card">
        <div class="asset-head"><b>详情页文案</b><div class="row">${reviewHTML("detail")}<button type="button" class="mini" data-regen="detail">重新生成</button></div></div>
        <textarea rows="16" data-copy="detail">${esc(c.detail)}</textarea>
        <div class="small muted" style="margin-top:6px">可以直接修改。合规质检会读取这里的内容，卖点缺失、禁用词都会重新检查。</div>
      </div>
      ${noteHTML}
      <div class="card">
        <div class="asset-head"><b>抖音短视频脚本</b><div class="row">${reviewHTML("script")}<button type="button" class="mini" data-regen="script">重新生成</button></div></div>
        <table><thead><tr><th style="width:78px">时间</th><th style="width:190px">画面</th><th>口播</th></tr></thead><tbody>${scriptRows}</tbody></table>
      </div>
      <div class="small muted">提示：文案改动后会自动重新质检；如果改了左侧商品信息，需要重新生成整套素材。</div>`;
  }

  function replaceScript(kind, i) {
    const info = readInfo();
    const fresh = localCopy(info, (state.result.copy.seed || 1) + 101 + i);
    if (kind === "detail") state.result.copy.detail = fresh.detail;
    else if (kind === "script") state.result.copy.script = fresh.script;
    else if (kind.indexOf("note") === 0) state.result.copy.notes[Number(kind.slice(4))] = fresh.notes[0];
    else if (kind[0] === "t") state.result.copy.titles[Number(kind.slice(1))] = fresh.titles[0];
    if (state.result.mode !== "local") { state.result.mode = "mixed"; updateModeBadge(); }
    renderCopy();
    scanCompliance();
    renderCompliance();
    toast("已换一版，可继续修改或审核");
  }

  function updateModeBadge() {
    const badge = $("#modeBadge");
    if (!state.result) {
      badge.textContent = state.api.available ? `文案：大模型(${state.api.model})` : "文案：本地模板";
      badge.className = "badge";
      return;
    }
    const m = state.result.mode;
    if (m === "local") { badge.textContent = "文案：本地模板"; badge.className = "badge"; }
    else if (m === "mixed") { badge.textContent = "文案：大模型 + 本地改写"; badge.className = "badge on"; }
    else { badge.textContent = `文案：大模型(${state.result.model || "已连接"})`; badge.className = "badge on"; }
  }

  // ---------------- 图片：场景与海报 ----------------
  const SCENES = [
    { name: "极简棚拍", y: 0.56, max: 0.58, draw(ctx, w, h, rnd) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#fcfcfd"); g.addColorStop(0.55, "#eef0f4");
      g.addColorStop(0.56, "#e4e7ec"); g.addColorStop(1, "#d5d9e0");
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      const light = ctx.createRadialGradient(w * 0.3, h * 0.2, 0, w * 0.3, h * 0.2, w * 0.75);
      light.addColorStop(0, "rgba(255,255,255,.9)"); light.addColorStop(0.5, "rgba(255,255,255,.25)"); light.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = light; ctx.fillRect(0, 0, w, h);
      const v = ctx.createRadialGradient(w * 0.5, h * 0.52, w * 0.3, w * 0.5, h * 0.52, w * 0.78);
      v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(20,24,30,.18)");
      ctx.fillStyle = v; ctx.fillRect(0, 0, w, h);
    } },
    { name: "木质桌面", y: 0.60, max: 0.56, draw(ctx, w, h, rnd) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#a9784c"); g.addColorStop(0.5, "#8a5c36"); g.addColorStop(1, "#6f4527");
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      for (let y = 0; y < h; y += h / 6) {
        ctx.fillStyle = `rgba(40,24,12,${0.05 + rnd() * 0.06})`;
        ctx.fillRect(0, y, w, 2);
        ctx.fillStyle = `rgba(255,220,180,${0.03 + rnd() * 0.04})`;
        ctx.fillRect(0, y + 2, w, 1);
      }
      for (let i = 0; i < 38; i++) {
        ctx.strokeStyle = `rgba(50,28,12,${0.04 + rnd() * 0.07})`;
        ctx.lineWidth = 1 + rnd() * 2;
        ctx.beginPath();
        const y = rnd() * h;
        ctx.moveTo(-20, y);
        for (let x = 0; x <= w + 20; x += 60) ctx.lineTo(x, y + Math.sin(x / 90 + i) * 7 + rnd() * 3);
        ctx.stroke();
      }
      const light = ctx.createLinearGradient(0, 0, w, h);
      light.addColorStop(0, "rgba(255,240,210,.26)"); light.addColorStop(0.55, "rgba(255,240,210,0)");
      light.addColorStop(1, "rgba(30,15,5,.22)");
      ctx.fillStyle = light; ctx.fillRect(0, 0, w, h);
    } },
    { name: "大理石台面", y: 0.59, max: 0.56, draw(ctx, w, h, rnd) {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "#f7f6f4"); g.addColorStop(0.5, "#eceaea"); g.addColorStop(1, "#dcd9db");
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      for (let i = 0; i < 16; i++) {
        ctx.strokeStyle = `rgba(${100 + rnd() * 40},${100 + rnd() * 40},${110 + rnd() * 40},${0.08 + rnd() * 0.14})`;
        ctx.lineWidth = 0.8 + rnd() * 2.4;
        ctx.beginPath();
        let x = rnd() * w, y = -20;
        ctx.moveTo(x, y);
        while (y < h + 20) {
          x += (rnd() - 0.5) * 130; y += 40 + rnd() * 50;
          ctx.lineTo(x, y);
        }
        ctx.stroke();
      }
      const light = ctx.createRadialGradient(w * 0.28, h * 0.18, 0, w * 0.28, h * 0.18, w * 0.8);
      light.addColorStop(0, "rgba(255,255,255,.7)"); light.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = light; ctx.fillRect(0, 0, w, h);
    } },
    { name: "户外自然光", y: 0.66, max: 0.46, draw(ctx, w, h, rnd) {
      const sky = ctx.createLinearGradient(0, 0, 0, h * 0.72);
      sky.addColorStop(0, "#bfe0f3"); sky.addColorStop(0.55, "#dceff5"); sky.addColorStop(1, "#eef6e9");
      ctx.fillStyle = sky; ctx.fillRect(0, 0, w, h * 0.72);
      const sun = ctx.createRadialGradient(w * 0.76, h * 0.16, 0, w * 0.76, h * 0.16, w * 0.4);
      sun.addColorStop(0, "rgba(255,250,220,.95)"); sun.addColorStop(0.25, "rgba(255,245,200,.45)"); sun.addColorStop(1, "rgba(255,245,200,0)");
      ctx.fillStyle = sun; ctx.fillRect(0, 0, w, h);
      // 远景绿植
      for (let i = 0; i < 26; i++) {
        ctx.fillStyle = `rgba(${50 + rnd() * 40},${90 + rnd() * 50},${45 + rnd() * 35},${0.25 + rnd() * 0.35})`;
        ctx.beginPath();
        ctx.ellipse(rnd() * w, h * (0.5 + rnd() * 0.2), 40 + rnd() * 90, 30 + rnd() * 60, rnd() * 3, 0, 7);
        ctx.fill();
      }
      const ground = ctx.createLinearGradient(0, h * 0.68, 0, h);
      ground.addColorStop(0, "#b9cf9a"); ground.addColorStop(1, "#8aa56f");
      ctx.fillStyle = ground; ctx.fillRect(0, h * 0.68, w, h * 0.32);
      for (let i = 0; i < 220; i++) {
        ctx.strokeStyle = `rgba(${60 + rnd() * 40},${100 + rnd() * 40},${50 + rnd() * 30},${0.15 + rnd() * 0.25})`;
        ctx.lineWidth = 1;
        const x = rnd() * w, y = h * (0.7 + rnd() * 0.3);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rnd() - 0.5) * 8, y - 6 - rnd() * 12); ctx.stroke();
      }
    } },
    { name: "居家生活", y: 0.63, max: 0.50, draw(ctx, w, h, rnd) {
      ctx.fillStyle = "#efe7db"; ctx.fillRect(0, 0, w, h);
      // 窗光
      const win = ctx.createLinearGradient(w * 0.1, 0, w * 0.62, h);
      win.addColorStop(0, "rgba(255,252,235,.95)"); win.addColorStop(1, "rgba(255,252,235,0)");
      ctx.fillStyle = win;
      ctx.beginPath(); ctx.moveTo(w * 0.06, h * 0.08); ctx.lineTo(w * 0.40, h * 0.02);
      ctx.lineTo(w * 0.72, h * 0.76); ctx.lineTo(w * 0.30, h * 0.86); ctx.closePath(); ctx.fill();
      // 桌面
      const table = ctx.createLinearGradient(0, h * 0.68, 0, h);
      table.addColorStop(0, "#c9a37b"); table.addColorStop(1, "#a9805a");
      ctx.fillStyle = table; ctx.fillRect(0, h * 0.68, w, h * 0.32);
      ctx.fillStyle = "rgba(255,255,255,.18)"; ctx.fillRect(0, h * 0.68, w, 2);
      // 植物
      ctx.fillStyle = "#b98a63"; rr(ctx, w * 0.80, h * 0.55, w * 0.10, h * 0.14, 8); ctx.fill();
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = `rgba(${55 + rnd() * 30},${105 + rnd() * 40},${60 + rnd() * 25},.85)`;
        ctx.beginPath();
        ctx.ellipse(w * 0.85 + (rnd() - 0.5) * w * 0.13, h * 0.52 - rnd() * h * 0.09, 14 + rnd() * 16, 7 + rnd() * 9, rnd() * 3, 0, 7);
        ctx.fill();
      }
      // 暖色光晕
      const glow = ctx.createRadialGradient(w * 0.3, h * 0.3, 0, w * 0.3, h * 0.3, w * 0.7);
      glow.addColorStop(0, "rgba(255,235,200,.35)"); glow.addColorStop(1, "rgba(255,235,200,0)");
      ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
    } },
    { name: "节日促销", y: 0.57, max: 0.54, draw(ctx, w, h, rnd) {
      const g = ctx.createLinearGradient(0, 0, w, h);
      g.addColorStop(0, "#a8171b"); g.addColorStop(0.5, "#d62f24"); g.addColorStop(1, "#8f1015");
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      // 光斑
      for (let i = 0; i < 46; i++) {
        const r = 8 + rnd() * 55;
        const x = rnd() * w, y = rnd() * h;
        const b = ctx.createRadialGradient(x, y, 0, x, y, r);
        b.addColorStop(0, `rgba(255,220,140,${0.10 + rnd() * 0.22})`); b.addColorStop(1, "rgba(255,220,140,0)");
        ctx.fillStyle = b; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
      }
      // 金色缎带
      ctx.strokeStyle = "rgba(255,214,130,.55)"; ctx.lineWidth = 12;
      ctx.beginPath(); ctx.moveTo(-40, h * 0.22);
      ctx.bezierCurveTo(w * 0.3, h * 0.08, w * 0.6, h * 0.42, w + 40, h * 0.26); ctx.stroke();
      ctx.strokeStyle = "rgba(255,240,190,.28)"; ctx.lineWidth = 3; ctx.stroke();
      // 纸屑
      for (let i = 0; i < 90; i++) {
        ctx.save();
        ctx.translate(rnd() * w, rnd() * h); ctx.rotate(rnd() * 6.28);
        ctx.fillStyle = ["#ffd97a", "#ffe9b0", "#ffb45c", "#fff3d6"][Math.floor(rnd() * 4)];
        ctx.globalAlpha = 0.35 + rnd() * 0.5;
        ctx.fillRect(0, 0, 4 + rnd() * 8, 2 + rnd() * 4);
        ctx.restore();
      }
      const v = ctx.createRadialGradient(w * 0.5, h * 0.5, w * 0.2, w * 0.5, h * 0.5, w * 0.8);
      v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(60,0,0,.3)");
      ctx.fillStyle = v; ctx.fillRect(0, 0, w, h);
    } }
  ];

  function softShadow(ctx, cx, cy, rx, ry, alpha) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rx);
    g.addColorStop(0, `rgba(0,0,0,${alpha})`);
    g.addColorStop(0.55, `rgba(0,0,0,${alpha * 0.55})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(0, 0, rx, 0, 7); ctx.fill();
    ctx.restore();
  }

  function drawReflection(ctx, cut, x, y, w, h, alpha) {
    const tmp = makeCanvas(w, h);
    const t = cx2d(tmp);
    t.save(); t.translate(0, h); t.scale(1, -1);
    t.drawImage(cut, 0, 0, w, h); t.restore();
    const g = t.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, `rgba(0,0,0,${alpha})`);
    g.addColorStop(0.45, `rgba(0,0,0,${alpha * 0.35})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    t.globalCompositeOperation = "destination-in";
    t.fillStyle = g; t.fillRect(0, 0, w, h);
    ctx.drawImage(tmp, x, y, w, h);
  }

  function drawBadge(ctx, w, h, small) {
    const text = "AI生成";
    const fs = small ? 18 : 20;
    ctx.save();
    ctx.font = `600 ${fs}px "PingFang SC", sans-serif`;
    const tw = ctx.measureText(text).width;
    const bw = tw + 34, bh = fs + 16;
    const x = w - bw - 16, y = h - bh - 16;
    ctx.fillStyle = "rgba(0,0,0,.46)";
    rr(ctx, x, y, bw, bh, bh / 2); ctx.fill();
    ctx.fillStyle = "#fff"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText(text, x + bw / 2, y + bh / 2 + 1);
    ctx.restore();
  }

  function measureConsistency(scene, cut, x, y, w, h) {
    try {
      const x0 = Math.max(0, Math.round(x));
      const y0 = Math.max(0, Math.round(y));
      const bw = Math.min(scene.width - x0, Math.round(w));
      const bh = Math.min(scene.height - y0, Math.round(h));
      if (bw < 8 || bh < 8) return 1;
      // 用同样整数尺寸、同样位置单独画一遍商品，避免缩放相位和边缘羽化造成误判
      const ref = makeCanvas(bw, bh);
      cx2d(ref).drawImage(cut, 0, 0, bw, bh);
      const a = cx2d(scene).getImageData(x0, y0, bw, bh).data;
      const b = cx2d(ref).getImageData(0, 0, bw, bh).data;
      const inset = Math.max(3, Math.round(Math.min(bw, bh) * 0.04));
      let total = 0, same = 0;
      for (let yy = inset; yy < bh - inset; yy += 2) {
        for (let xx = inset; xx < bw - inset; xx += 2) {
          const i = (yy * bw + xx) * 4;
          if (b[i + 3] < 250) continue; // 只比不透明内部像素，跳过羽化边和背景
          total++;
          const d = Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
          if (d <= 18) same++;
        }
      }
      return total ? same / total : 1;
    } catch (e) { return 0; }
  }

  function composeScene(index, cut, seed) {
    const w = 640, h = 640;
    const canvas = makeCanvas(w, h);
    const ctx = cx2d(canvas);
    const rnd = mulberry32(seed * 97 + index * 31 + 7);
    const sc = SCENES[index];
    sc.draw(ctx, w, h, rnd);
    const maxW = w * sc.max, maxH = h * (sc.max + 0.04);
    const s = Math.min(maxW / cut.width, maxH / cut.height) * (0.92 + rnd() * 0.14);
    const dw = Math.max(1, Math.round(cut.width * s)), dh = Math.max(1, Math.round(cut.height * s));
    const px = w * (0.47 + (rnd() - 0.5) * 0.06);
    const py = h * sc.y;
    const dx = Math.round(px - dw / 2), dy = Math.round(py - dh / 2);
    softShadow(ctx, dx + dw / 2, dy + dh * 0.97, Math.max(56, dw * 0.46), Math.max(12, dh * 0.055), 0.34);
    if (index === 0 || index === 2) drawReflection(ctx, cut, dx, dy + dh, dw, dh * 0.55, 0.22);
    ctx.drawImage(cut, dx, dy, dw, dh);
    const consistency = measureConsistency(canvas, cut, dx, dy, dw, dh);
    drawBadge(ctx, w, h);
    return { canvas, consistency, scene: index };
  }

  function wrapText(ctx, text, maxWidth) {
    const lines = [];
    let line = "";
    for (const ch of String(text)) {
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) { lines.push(line); line = ch; }
      else line = test;
    }
    if (line) lines.push(line);
    return lines;
  }

  function composePoster(info, cut, seed) {
    const w = 750, h = 1000;
    const canvas = makeCanvas(w, h);
    const ctx = cx2d(canvas);
    const rnd = mulberry32(seed * 53 + 11);
    const tone = info.tone;
    const themes = {
      "活泼种草": ["#fff6ec", "#ffe3c2", "#ff5a1f"],
      "专业可信": ["#eef5f3", "#d6e7e2", "#1f5f57"],
      "高端质感": ["#f7f4ee", "#e6ddcf", "#2a2724"],
      "促销冲量": ["#fff0ee", "#ffd4cc", "#c81e1e"]
    };
    const th = themes[tone] || themes["活泼种草"];
    const g = ctx.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, th[0]); g.addColorStop(0.55, th[1]);
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    // 顶部光晕与圆点
    const glow = ctx.createRadialGradient(w * 0.22, h * 0.12, 0, w * 0.22, h * 0.12, w * 0.7);
    glow.addColorStop(0, "rgba(255,255,255,.8)"); glow.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
    for (let i = 0; i < 16; i++) {
      ctx.fillStyle = `rgba(255,255,255,${0.18 + rnd() * 0.2})`;
      ctx.beginPath(); ctx.arc(rnd() * w, rnd() * h * 0.55, 6 + rnd() * 22, 0, 7); ctx.fill();
    }
    // 商品
    const maxW = 430, maxH = 390;
    const s = Math.min(maxW / cut.width, maxH / cut.height);
    const dw = cut.width * s, dh = cut.height * s;
    const px = w / 2, py = 330;
    const dwR = Math.max(1, Math.round(dw)), dhR = Math.max(1, Math.round(dh));
    const dx = Math.round(px - dwR / 2), dy = Math.round(py - dhR / 2);
    softShadow(ctx, dx + dwR / 2, dy + dhR * 0.98, dwR * 0.5, 20, 0.26);
    ctx.drawImage(cut, dx, dy, dwR, dhR);
    const consistency = measureConsistency(canvas, cut, dx, dy, dwR, dhR);
    // 底部白色内容区
    ctx.fillStyle = "rgba(255,255,255,.94)";
    rr(ctx, 36, 590, w - 72, h - 626, 26); ctx.fill();
    ctx.fillStyle = th[2];
    ctx.font = '600 22px "PingFang SC", sans-serif';
    ctx.textAlign = "left";
    ctx.fillText(info.brand || "本店", 76, 644);
    ctx.fillStyle = "#1f2329";
    ctx.font = '700 44px "PingFang SC", sans-serif';
    const lines = wrapText(ctx, info.name, w - 152).slice(0, 2);
    lines.forEach((ln, i) => ctx.fillText(ln, 76, 688 + i * 52));
    const startY = 688 + lines.length * 52 + 24;
    ctx.font = '400 24px "PingFang SC", sans-serif';
    ctx.fillStyle = "#4a4f57";
    info.points.slice(0, 3).forEach((pt, i) => {
      const y = startY + i * 36;
      ctx.fillStyle = th[2];
      ctx.beginPath(); ctx.arc(88, y - 8, 5, 0, 7); ctx.fill();
      ctx.fillStyle = "#3f444b";
      ctx.fillText(pt.length > 16 ? pt.slice(0, 16) + "…" : pt, 106, y);
    });
    // 价格
    ctx.fillStyle = th[2];
    ctx.font = '700 50px "PingFang SC", sans-serif';
    ctx.fillText("¥" + (info.price || "—"), 76, 926);
    ctx.font = '400 20px "PingFang SC", sans-serif';
    ctx.fillStyle = "#8a8f98";
    ctx.fillText("限时上新价", 78, 956);
    // 按钮
    ctx.fillStyle = th[2];
    rr(ctx, w - 280, 878, 204, 62, 31); ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = '600 24px "PingFang SC", sans-serif';
    ctx.textAlign = "center";
    ctx.fillText("立即抢购", w - 178, 918);
    drawBadge(ctx, w, h, true);
    return { canvas, consistency, price: info.price };
  }

  // 在 PNG 中写入 tEXt 元数据（AI 生成隐式标识）
  let CRC_TABLE = null;
  function crc32(bytes) {
    if (!CRC_TABLE) {
      CRC_TABLE = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        CRC_TABLE[n] = c >>> 0;
      }
    }
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  function u32At(buf, off) {
    return ((buf[off] << 24) | (buf[off + 1] << 16) | (buf[off + 2] << 8) | buf[off + 3]) >>> 0;
  }
  function writeU32(buf, off, v) {
    buf[off] = (v >>> 24) & 255; buf[off + 1] = (v >>> 16) & 255;
    buf[off + 2] = (v >>> 8) & 255; buf[off + 3] = v & 255;
  }
  function insertPngText(buf, key, value) {
    try {
      let off = 8, iend = -1;
      while (off + 12 <= buf.length) {
        const len = u32At(buf, off);
        const type = String.fromCharCode(buf[off + 4], buf[off + 5], buf[off + 6], buf[off + 7]);
        if (type === "IEND") { iend = off; break; }
        off += 12 + len;
      }
      if (iend < 0) return buf;
      const data = new Uint8Array(key.length + 1 + value.length);
      for (let i = 0; i < key.length; i++) data[i] = key.charCodeAt(i) & 255;
      data[key.length] = 0;
      for (let i = 0; i < value.length; i++) data[key.length + 1 + i] = value.charCodeAt(i) & 255;
      const chunk = new Uint8Array(12 + data.length);
      writeU32(chunk, 0, data.length);
      chunk[4] = 116; chunk[5] = 69; chunk[6] = 88; chunk[7] = 116; // tEXt
      chunk.set(data, 8);
      const crc = crc32(chunk.subarray(4, 8 + data.length));
      writeU32(chunk, 8 + data.length, crc);
      const out = new Uint8Array(buf.length + chunk.length);
      out.set(buf.subarray(0, iend), 0);
      out.set(chunk, iend);
      out.set(buf.subarray(iend), iend + chunk.length);
      return out;
    } catch (e) { return buf; }
  }

  function canvasToPngDataUrl(canvas) {
    return new Promise((resolve) => {
      let settled = false, timer = 0;
      const done = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };
      timer = setTimeout(() => done(canvas.toDataURL("image/png")), 8000);
      try {
        canvas.toBlob(async (blob) => {
          if (!blob) { done(canvas.toDataURL("image/png")); return; }
          try {
            const buf = new Uint8Array(await blob.arrayBuffer());
            const withMeta = insertPngText(buf, "AIGC", "AI-generated");
            const fr = new FileReader();
            fr.onload = () => done(String(fr.result));
            fr.onerror = () => done(canvas.toDataURL("image/png"));
            fr.readAsDataURL(new Blob([withMeta], { type: "image/png" }));
          } catch (e) { done(canvas.toDataURL("image/png")); }
        }, "image/png");
      } catch (e) { done(canvas.toDataURL("image/png")); }
    });
  }

  async function buildImages(info, seed) {
    const images = [];
    for (let i = 0; i < SCENES.length; i++) {
      if (state.progress[2]) { state.progress[2].state = "doing"; state.progress[2].note = `${i}/6`; renderProgress(); }
      await sleep(0); // 让出主线程，进度条先刷新
      const comp = composeScene(i, state.image.cut, seed);
      const dataUrl = await canvasToPngDataUrl(comp.canvas);
      images.push({
        id: "img" + i, scene: i, name: SCENES[i].name, canvas: comp.canvas,
        dataUrl, consistency: comp.consistency, badge: true, meta: true, seed
      });
      if (state.progress[2]) { state.progress[2].note = `${i + 1}/6`; renderProgress(); }
      await sleep(0);
    }
    const pcomp = composePoster(info, state.image.cut, seed);
    const pUrl = await canvasToPngDataUrl(pcomp.canvas);
    const poster = {
      id: "poster", name: "促销海报", canvas: pcomp.canvas, dataUrl: pUrl,
      consistency: pcomp.consistency, badge: true, meta: true, seed, price: pcomp.price
    };
    return { images, poster };
  }

  function downloadUrl(url, name) {
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function safeName(s) {
    return String(s || "素材").replace(/[\\/:*?"<>|\s]+/g, "_").slice(0, 40);
  }

  function renderImages() {
    const panel = $("#p-images");
    if (!state.result || !state.result.images.length) {
      panel.innerHTML = '<div class="empty">生成后在这里查看场景图和海报。</div>';
      return;
    }
    const imgs = state.result.images.map((im) => `<div class="imgcard">
      <img src="${im.dataUrl}" alt="${esc(im.name)}">
      <div class="meta"><span>${esc(im.name)}</span><span>一致率 ${(im.consistency * 100).toFixed(1)}%</span></div>
      <div class="acts">
        <div class="row"><button type="button" class="mini" data-regen-img="${im.id}">换一版</button><button type="button" class="mini" data-dl-img="${im.id}">下载 PNG</button></div>
        ${reviewHTML(im.id)}
      </div>
    </div>`).join("");
    const p = state.result.poster;
    panel.innerHTML = `
      <div class="card">
        <div class="asset-head"><b>场景图（6 张，浏览器本地合成）</b><span class="small muted">商品像素保持原样，右下角带“AI生成”标识</span></div>
        <div class="imgs">${imgs}</div>
      </div>
      <div class="card">
        <div class="asset-head"><b>促销海报（750×1000）</b><span class="small muted">价格与商品信息取自左侧输入</span></div>
        <div class="postercard">
          <img src="${p.dataUrl}" alt="促销海报">
          <div>
            <p class="small muted">海报包含品牌、商品名、3 个卖点、价格和“立即抢购”按钮。下载的 PNG 内写入 AI 生成元数据，页面右下角有显式标识。</p>
            <div class="row"><button type="button" class="mini" data-regen-img="poster">换一版</button><button type="button" class="mini" data-dl-img="poster">下载 PNG</button></div>
            <div style="margin-top:10px">${reviewHTML("poster")}</div>
          </div>
        </div>
      </div>
      <div class="small muted">“换一版”会换背景纹理和商品位置，不改变商品本身；每张图单独审核、单独下载。</div>`;
  }

  async function regenImage(id) {
    if (!state.result || state.busy) return;
    const im = id === "poster" ? state.result.poster : state.result.images.find((x) => x.id === id);
    if (!im) return;
    const seed = (im.seed || 1) + 37;
    if (id === "poster") {
      const comp = composePoster(state.result.info, state.image.cut, seed);
      im.canvas = comp.canvas; im.consistency = comp.consistency; im.seed = seed; im.price = comp.price;
      im.dataUrl = await canvasToPngDataUrl(comp.canvas);
    } else {
      const comp = composeScene(im.scene, state.image.cut, seed);
      im.canvas = comp.canvas; im.consistency = comp.consistency; im.seed = seed;
      im.dataUrl = await canvasToPngDataUrl(comp.canvas);
    }
    renderImages();
    scanCompliance();
    renderCompliance();
    toast("已换一版");
  }

  // ---------------- 合规质检 ----------------
  function allTextTargets() {
    if (!state.result || !state.result.copy) return [];
    const c = state.result.copy;
    const arr = [
      { id: "in:name", label: "商品名称", get: () => $("#inName").value, set: (v) => { $("#inName").value = v; } },
      { id: "in:points", label: "卖点", get: () => $("#inPoints").value, set: (v) => { $("#inPoints").value = v; } },
      { id: "in:brand", label: "品牌", get: () => $("#inBrand").value, set: (v) => { $("#inBrand").value = v; } }
    ];
    c.titles.forEach((t, i) => arr.push({ id: "t" + i, label: "标题 " + (i + 1), get: () => c.titles[i], set: (v) => { c.titles[i] = v; } }));
    arr.push({ id: "detail", label: "详情页文案", get: () => c.detail, set: (v) => { c.detail = v; } });
    c.notes.forEach((n, i) => {
      arr.push({ id: `note${i}-title`, label: `笔记 ${i + 1} 标题`, get: () => n.title, set: (v) => { n.title = v; } });
      arr.push({ id: `note${i}-body`, label: `笔记 ${i + 1} 正文`, get: () => n.body, set: (v) => { n.body = v; } });
      arr.push({ id: `note${i}-tags`, label: `笔记 ${i + 1} 标签`, get: () => n.tags.join(" "), set: (v) => { n.tags = v.split(/[\s,，]+/).filter(Boolean).map((t) => t.startsWith("#") ? t : "#" + t); } });
    });
    c.script.forEach((s, i) => arr.push({ id: "s" + i, label: `脚本 ${i + 1}`, get: () => s.line, set: (v) => { s.line = v; } }));
    return arr;
  }

  function scanTextHits(text, rules) {
    const hits = [];
    for (const r of rules) {
      let idx = text.indexOf(r.term);
      while (idx >= 0) {
        const start = Math.max(0, idx - 14);
        const end = Math.min(text.length, idx + r.term.length + 14);
        hits.push({ term: r.term, to: r.to, snippet: (start > 0 ? "…" : "") + text.slice(start, end).replace(/\n/g, " ") + (end < text.length ? "…" : "") });
        idx = text.indexOf(r.term, idx + r.term.length);
        if (hits.length > 40) return hits;
      }
    }
    return hits;
  }

  function scanCompliance() {
    const groups = [];
    if (!state.result) { state.compliance = { groups: [], count: 0 }; return state.compliance; }
    const targets = allTextTargets();
    const cat = state.result.info.cat;

    // 1 广告法
    const bannedHits = [];
    targets.forEach((t) => {
      scanTextHits(t.get(), BANNED).forEach((h) => bannedHits.push(Object.assign({ where: t.label, textId: t.id }, h)));
    });
    groups.push({
      key: "banned", label: "广告法绝对化用语", level: bannedHits.length ? "fail" : "pass",
      summary: bannedHits.length ? `命中 ${bannedHits.length} 处，建议替换后再导出` : "未发现绝对化用语",
      hits: bannedHits.slice(0, 10), total: bannedHits.length,
      fix: bannedHits.length ? "banned" : ""
    });

    // 2 美妆医疗宣称
    const medHits = [];
    if (cat === "美妆个护") {
      targets.forEach((t) => {
        scanTextHits(t.get(), MEDICAL).forEach((h) => medHits.push(Object.assign({ where: t.label, textId: t.id }, h)));
      });
    }
    groups.push({
      key: "medical", label: "美妆医疗宣称", level: medHits.length ? "fail" : "pass",
      summary: cat !== "美妆个护" ? "非美妆类目，不适用" : (medHits.length ? `命中 ${medHits.length} 处医疗功效表述` : "未发现治疗、消炎、根治等表述"),
      hits: medHits.slice(0, 8), total: medHits.length, fix: medHits.length ? "medical" : ""
    });

    // 3 标题超长
    const longTitles = [];
    state.result.copy.titles.forEach((t, i) => {
      const len = titleLen(t);
      if (len > 60) longTitles.push({ i, len, text: t, where: "标题 " + (i + 1), snippet: t, term: "", to: "" });
    });
    groups.push({
      key: "title", label: "标题长度", level: longTitles.length ? "fail" : "pass",
      summary: longTitles.length ? `${longTitles.length} 条超过 60 字符（汉字算 2）` : "5 条标题均在 60 字符以内",
      hits: longTitles, total: longTitles.length, fix: longTitles.length ? "title" : ""
    });

    // 4 价格一致性
    const curPrice = Number($("#inPrice").value) || 0;
    const posterPrice = state.result.poster ? Number(state.result.poster.price) : null;
    const priceBad = posterPrice !== null && Math.abs(posterPrice - curPrice) > 0.001;
    groups.push({
      key: "price", label: "价格一致性", level: priceBad ? "fail" : "pass",
      summary: priceBad ? `海报价格 ¥${posterPrice} 与当前售价 ¥${curPrice} 不一致，需重新生成` : `海报价格与输入一致（¥${curPrice}）`,
      hits: priceBad ? [{ term: "", to: "", where: "海报", snippet: `海报 ¥${posterPrice} ≠ 当前 ¥${curPrice}` }] : [],
      total: priceBad ? 1 : 0, fix: ""
    });

    // 5 卖点覆盖
    const detail = state.result.copy.detail;
    const missing = state.result.info.points.filter((p) => !detail.includes(p));
    groups.push({
      key: "cover", label: "卖点覆盖", level: missing.length ? "fail" : "pass",
      summary: missing.length ? `详情页缺少 ${missing.length} 个卖点` : `详情页覆盖全部 ${state.result.info.points.length} 个卖点`,
      hits: missing.map((m) => ({ term: "", to: "", where: "详情页", snippet: m })),
      total: missing.length, fix: ""
    });

    // 6 商品一致性
    const allImgs = state.result.images.concat(state.result.poster ? [state.result.poster] : []);
    const avgCons = allImgs.length ? allImgs.reduce((s, x) => s + x.consistency, 0) / allImgs.length : 1;
    const consBad = avgCons < 0.98;
    groups.push({
      key: "consistency", label: "商品一致性", level: consBad ? "fail" : "pass",
      summary: `合成图中商品区域与抠图原像素一致率 ${(avgCons * 100).toFixed(1)}%`,
      hits: [], total: consBad ? 1 : 0, fix: ""
    });

    // 7 AI 标识
    const markBad = allImgs.filter((x) => !x.badge || !x.meta).length;
    groups.push({
      key: "aimark", label: "AI 生成标识", level: markBad ? "fail" : "pass",
      summary: markBad ? `${markBad} 张图缺少角标或元数据` : `${allImgs.length} 张图均有“AI生成”角标，PNG 内写入 tEXt 元数据`,
      hits: [], total: markBad, fix: ""
    });

    // 8 商业合作标注
    const noteHits = [];
    state.result.copy.notes.forEach((n, i) => {
      const all = n.title + n.body + n.tags.join(" ");
      if (!/广告|合作|赞助|#ad/i.test(all)) noteHits.push({ i, where: `笔记 ${i + 1}`, snippet: n.title, term: "", to: "" });
    });
    groups.push({
      key: "ad", label: "商业合作标注", level: noteHits.length ? "tip" : "pass",
      summary: noteHits.length ? `${noteHits.length} 篇笔记未标注商业合作；如为合作笔记，发布时需按平台要求标注` : "笔记已包含商业合作标注",
      hits: noteHits, total: noteHits.length, fix: noteHits.length ? "ad" : ""
    });

    const failCount = groups.filter((g) => g.level === "fail").reduce((s, g) => s + g.total, 0);
    const tipCount = groups.filter((g) => g.level === "tip").reduce((s, g) => s + g.total, 0);
    const count = failCount;
    state.compliance = { groups, count, tipCount };
    return state.compliance;
  }

  function replaceEverywhere(term, to) {
    if (!state.result) return;
    allTextTargets().forEach((t) => {
      const cur = t.get();
      if (cur && cur.indexOf(term) >= 0) t.set(cur.split(term).join(to));
    });
    // 替换词可能比原词长，替换后把超长标题收回 60 字符，避免修一个词又冒出新问题
    if (state.result && state.result.copy) {
      state.result.copy.titles = state.result.copy.titles.map((t) => titleLen(t) > 60 ? truncateTitle(t, 60) : t);
    }
    // 保持生成时的商品快照与替换后的输入一致，避免卖点覆盖误报
    if (state.result.info) {
      ["name", "brand"].forEach((k) => {
        if (String(state.result.info[k] || "").indexOf(term) >= 0) state.result.info[k] = String(state.result.info[k]).split(term).join(to);
      });
      state.result.info.points = (state.result.info.points || []).map((p) => p.split(term).join(to));
    }
    updateWarn();
    renderCopy();
    scanCompliance();
    renderCompliance();
    renderOverview();
    toast(`已替换「${term}」为「${to}」`);
  }

  function trimOneTitle(i) {
    if (!state.result) return;
    state.result.copy.titles[i] = truncateTitle(state.result.copy.titles[i], 60);
    renderCopy(); scanCompliance(); renderCompliance(); renderOverview();
    toast("已精简到 60 字符以内");
  }

  function addNoteAd(i) {
    if (!state.result) return;
    const n = state.result.copy.notes[i];
    if (!/广告|合作|赞助/i.test(n.body)) n.body += "\n\n（本文为商业合作内容，已按平台要求标注。）";
    if (!n.tags.some((t) => /广告|合作/.test(t))) n.tags.push("#广告");
    renderCopy(); scanCompliance(); renderCompliance(); renderOverview();
    toast("已加上商业合作标注");
  }

  function renderCompliance() {
    const panel = $("#p-compliance");
    if (!state.result) {
      panel.innerHTML = '<div class="empty">生成后自动做合规质检。</div>';
      $("#cntIssues").style.display = "none";
      return;
    }
    const data = state.compliance || scanCompliance();
    const cnt = $("#cntIssues");
    cnt.textContent = data.count;
    cnt.style.display = data.count ? "inline-block" : "none";
    const failCount = data.count || 0;
    const tipCount = data.tipCount || 0;
    const cards = data.groups.map((g) => {
      const cls = g.level === "pass" ? "pass" : g.level === "fail" ? "fail" : "tip";
      const icon = g.level === "pass" ? "✓" : "!";
      let hits = "";
      if (g.hits && g.hits.length) {
        hits = g.hits.map((h) => {
          let btn = "";
          if (g.fix === "banned") btn = `<button type="button" class="mini" data-fix-term="${esc(h.term)}" data-fix-to="${esc(h.to)}">替换为「${esc(h.to)}」</button>`;
          else if (g.fix === "medical") btn = `<button type="button" class="mini" data-fix-med="${esc(h.term)}" data-fix-to="${esc(h.to)}">改为「${esc(h.to)}」</button>`;
          else if (g.fix === "title") btn = `<button type="button" class="mini" data-fix-title="${h.i}">自动精简</button>`;
          else if (g.fix === "ad") btn = `<button type="button" class="mini" data-fix-ad="${h.i}">加标注</button>`;
          return `<div class="hit"><span>${esc(h.where || "")}：${h.term ? "<mark>" + esc(h.term) + "</mark> " : ""}${esc(h.snippet)}</span>${btn}</div>`;
        }).join("");
        if (g.total > g.hits.length) hits += `<div class="small muted" style="margin-top:6px">另有 ${g.total - g.hits.length} 处未展开，替换会一次处理全部。</div>`;
      }
      return `<div class="chk">
        <div class="ic ${cls}">${icon}</div>
        <div class="body">
          <div class="row" style="justify-content:space-between"><b>${esc(g.label)}</b><span class="small ${g.level === "pass" ? "good" : g.level === "fail" ? "badc" : "mid"}">${g.level === "pass" ? "通过" : g.level === "fail" ? "需处理" : "提醒"}</span></div>
          <div class="small muted" style="margin-top:2px">${esc(g.summary)}</div>
          ${hits}
        </div>
      </div>`;
    }).join("");
    panel.innerHTML = `
      <div class="card">
        <div class="row" style="justify-content:space-between">
          <b>合规质检结果</b>
          <span class="small ${failCount ? "badc" : tipCount ? "mid" : "good"}">${failCount ? failCount + " 个问题" : tipCount ? "无阻断问题，" + tipCount + " 条提醒" : "全部通过"}</span>
        </div>
        <div class="small muted" style="margin-top:4px">检查依据：广告法绝对化用语、美妆医疗宣称、标题长度、价格一致性、卖点覆盖、商品一致性、AI 标识、商业合作标注。结果随文案修改实时更新。</div>
      </div>
      <div class="card">${cards}</div>
      <div class="card small muted">
        <b style="color:#1f2329">关于 AI 标识</b><br>
        页面图片右下角有“AI生成”显式标识；下载的 PNG 文件内写入 tEXt 元数据（AIGC=AI-generated），属于隐式标识。正式上线前请按《人工智能生成合成内容标识办法》（2025 年 9 月 1 日施行）补齐平台侧元数据和服务提供者信息。
      </div>`;
  }

  // ---------------- 总览与审核 ----------------
  function reviewLabel(id) {
    const v = state.review[id];
    return v === "ok" ? "直接可用" : v === "edit" ? "改后可用" : v === "bad" ? "不可用" : "待审核";
  }
  function allAssetIds() {
    if (!state.result) return [];
    const ids = ["t0", "t1", "t2", "t3", "t4", "detail", "note0", "note1", "script"];
    state.result.images.forEach((x) => ids.push(x.id));
    ids.push("poster");
    return ids;
  }

  function setReview(id, v) {
    if (!state.result) return;
    if (state.review[id] === v) delete state.review[id];
    else state.review[id] = v;
    $$(".review[data-review-group]").forEach((g) => {
      if (g.getAttribute("data-review-group") !== id) return;
      $$("button", g).forEach((b) => {
        b.className = b.getAttribute("data-review") === state.review[id]
          ? "sel-" + (state.review[id] === "ok" ? "ok" : state.review[id] === "edit" ? "edit" : "bad") : "";
      });
    });
    renderOverview();
  }

  function renderOverview() {
    if (!state.result) {
      $("#emptyState").style.display = "block";
      $("#overview").style.display = "none";
      return;
    }
    $("#emptyState").style.display = "none";
    const ov = $("#overview");
    ov.style.display = "block";
    const ids = allAssetIds();
    const total = ids.length;
    const ok = ids.filter((id) => state.review[id] === "ok").length;
    const edit = ids.filter((id) => state.review[id] === "edit").length;
    const bad = ids.filter((id) => state.review[id] === "bad").length;
    const pending = total - ok - edit - bad;
    const comp = state.compliance || scanCompliance();
    const statusRows = [
      ["商品标题", ["t0", "t1", "t2", "t3", "t4"]],
      ["详情页文案", ["detail"]],
      ["小红书笔记", ["note0", "note1"]],
      ["短视频脚本", ["script"]],
      ["场景图", state.result.images.map((x) => x.id)],
      ["促销海报", ["poster"]]
    ].map(([name, list]) => `<tr><td>${name}</td><td>${list.length}</td><td>${list.map((id) => `<span class="small ${state.review[id] === "ok" ? "good" : state.review[id] === "edit" ? "mid" : state.review[id] === "bad" ? "badc" : "muted"}">${reviewLabel(id)}</span>`).join("、")}</td></tr>`).join("");
    ov.innerHTML = `
      <div class="cards">
        <div class="card kpi"><div class="small muted">素材总数</div><div class="v">${total}</div><div class="d">文案 9 件 + 图片 7 张</div></div>
        <div class="card kpi"><div class="small muted">直接可用率</div><div class="v good">${Math.round((ok / total) * 100)}%</div><div class="d">${ok} 件已标记直接可用</div></div>
        <div class="card kpi"><div class="small muted">改后可用率</div><div class="v mid">${Math.round(((ok + edit) / total) * 100)}%</div><div class="d">直接可用 + 改后可用</div></div>
        <div class="card kpi"><div class="small muted">待审核</div><div class="v">${pending}</div><div class="d">不可用 ${bad} 件</div></div>
      </div>
      <div class="split">
        <div class="card">
          <div class="asset-head"><b>这套素材</b><span class="small muted">${new Date(state.result.generatedAt).toLocaleString("zh-CN")}</span></div>
          <table>
            <tr><th>素材</th><th>数量</th><th>审核状态</th></tr>
            ${statusRows}
          </table>
        </div>
        <div class="card">
          <b>下一步</b>
          <ol class="small" style="line-height:2;padding-left:18px;margin:8px 0 0">
            ${comp.count ? `<li>合规质检还有 <b class="badc">${comp.count}</b> 个问题，去“合规质检”处理。</li>` : comp.tipCount ? `<li>有 <b class="mid">${comp.tipCount}</b> 条合规提醒（如商业合作标注），不阻断导出。</li>` : "<li>合规质检已全部通过。</li>"}
            ${pending ? `<li>还有 <b>${pending}</b> 件素材没审核，逐条标记“直接可用 / 改后可用 / 不可用”。</li>` : "<li>素材已全部审核。</li>"}
            <li>确认后点右上角“导出素材包”，得到一个含全部文案和图片的 HTML 文件。</li>
          </ol>
        </div>
      </div>
      <div class="card">
        <b>生成说明</b>
        <div class="small muted" style="margin-top:6px;line-height:1.9">
          文案模式：${state.result.mode === "local" ? "本地模板" : state.result.mode === "mixed" ? "大模型 + 本地改写" : "大模型（" + esc(state.result.model || "") + "）"}；
          场景图与海报由浏览器 canvas 本地合成，不联网、不上传商品图；
          每张图右下角带“AI生成”角标，下载的 PNG 内写入 AI 生成元数据。
        </div>
      </div>`;
  }

  // ---------------- 导出素材包 ----------------
  function exportPack() {
    if (!state.result) { toast("先生成一套素材"); return; }
    const info = state.result.info;
    const c = state.result.copy;
    const comp = state.compliance || scanCompliance();
    const revRows = allAssetIds().map((id) => {
      const name = id[0] === "t" ? "标题 " + (Number(id.slice(1)) + 1)
        : id === "detail" ? "详情页" : id === "note0" ? "笔记 1" : id === "note1" ? "笔记 2"
        : id === "script" ? "短视频脚本" : id === "poster" ? "海报" : "场景图 " + (Number(id.slice(3)) + 1);
      return `<tr><td>${esc(name)}</td><td>${reviewLabel(id)}</td></tr>`;
    }).join("");
    const compRows = comp.groups.map((g) => `<tr><td>${esc(g.label)}</td><td>${g.level === "pass" ? "通过" : g.level === "fail" ? "需处理" : "提醒"}</td><td>${esc(g.summary)}</td></tr>`).join("");
    const imgs = state.result.images.map((im) => `<figure><img src="${im.dataUrl}" alt="${esc(im.name)}"><figcaption>${esc(im.name)} · 一致率 ${(im.consistency * 100).toFixed(1)}%</figcaption></figure>`).join("");
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>素材包 · ${esc(info.name)}</title>
<style>
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:980px;margin:0 auto;padding:32px 24px;color:#1f2329;line-height:1.7;background:#fff}
h1{font-size:24px;margin:0 0 4px}h2{font-size:17px;margin:26px 0 10px;border-left:3px solid #ff5a1f;padding-left:8px}
.muted{color:#7a8291;font-size:13px}table{width:100%;border-collapse:collapse;font-size:13px;margin:8px 0}th,td{border:1px solid #e3e6eb;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f7f8fa}
pre{white-space:pre-wrap;background:#fafbfc;border:1px solid #e3e6eb;border-radius:8px;padding:12px;font-family:inherit;font-size:13px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}figure{margin:0}figure img{width:100%;border:1px solid #e3e6eb;border-radius:8px;display:block}figcaption{font-size:12px;color:#7a8291;margin-top:4px}
.tag{display:inline-block;background:#f0f2f5;border-radius:10px;padding:1px 8px;font-size:12px;margin-right:4px}
</style></head><body>
<h1>${esc(info.name)}</h1>
<div class="muted">${esc(info.brand)} · ${esc(info.cat)} · ¥${info.price} · ${esc(info.tone)} · 生成于 ${new Date(state.result.generatedAt).toLocaleString("zh-CN")}</div>
<h2>商品标题</h2><table><tr><th>#</th><th>标题</th><th>字符数</th><th>审核</th></tr>
${c.titles.map((t, i) => `<tr><td>${i + 1}</td><td>${esc(t)}</td><td>${titleLen(t)}/60</td><td>${reviewLabel("t" + i)}</td></tr>`).join("")}</table>
<h2>详情页文案</h2><pre>${esc(c.detail)}</pre>
<h2>小红书笔记</h2>
${c.notes.map((n, i) => `<h3>${esc(n.title)}</h3><pre>${esc(n.body)}\n\n${esc(n.tags.join(" "))}</pre><div class="muted">审核：${reviewLabel("note" + i)}</div>`).join("")}
<h2>抖音短视频脚本</h2><table><tr><th>时间</th><th>画面</th><th>口播</th></tr>
${c.script.map((s) => `<tr><td>${esc(s.sec)}</td><td>${esc(s.shot)}</td><td>${esc(s.line)}</td></tr>`).join("")}</table>
<h2>场景图（6 张）</h2><div class="grid">${imgs}</div>
<h2>促销海报</h2><figure><img src="${state.result.poster.dataUrl}" alt="海报"><figcaption>海报</figcaption></figure>
<h2>合规质检</h2><table><tr><th>检查项</th><th>结果</th><th>说明</th></tr>${compRows}</table>
<h2>审核记录</h2><table><tr><th>素材</th><th>状态</th></tr>${revRows}</table>
<p class="muted">图片由浏览器本地合成，商品像素取自上传的白底图；每张图带“AI生成”角标，PNG 内含 AI 生成元数据。</p>
</body></html>`;
    const blob = new Blob([html], { type: "text/html;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    downloadUrl(url, `素材包_${safeName(info.name)}.html`);
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast("素材包已导出");
  }

  // ---------------- 进度 ----------------
  function renderProgress() {
    const el = $("#progress");
    if (!el) return;
    el.innerHTML = state.progress.map((s) => `<span class="${s.state === "done" ? "done" : s.state === "doing" ? "doing" : ""}">${esc(s.label)}${s.note ? " · " + esc(s.note) : ""}</span>`).join("");
  }
  function setStep(i, st, note) {
    if (!state.progress[i]) return;
    state.progress[i].state = st;
    if (note) state.progress[i].note = note;
    renderProgress();
  }

  // ---------------- 主流程 ----------------
  async function generate() {
    if (state.busy) return;
    if (!state.image) { toast("先点一个示例商品，或上传自己的白底图"); return; }
    const info = readInfo();
    if (!info.name) { toast("先填商品名称"); $("#inName").focus(); return; }
    if (!info.points.length) { toast("至少填 1 个卖点"); $("#inPoints").focus(); return; }
    state.busy = true;
    $("#btnGen").disabled = true;
    $("#btnExport").disabled = true;
    setStale(false);
    state.review = {};
    state.progress = [
      { label: "读取商品图", state: "done" },
      { label: "生成文案", state: "doing" },
      { label: "生成场景图", state: "wait" },
      { label: "生成海报", state: "wait" },
      { label: "合规质检", state: "wait" }
    ];
    renderProgress();
    const seed = Date.now() % 100000;
    let copy = null, mode = "local", model = "";
    try {
      if (state.api.available) {
        try {
          const r = await fetchCopy(info);
          copy = r.copy;
          model = r.model;
          mode = "llm";
        } catch (e) {
          console.warn("文案接口调用失败，改用本地模板", e);
          toast("大模型不可用，已改用本地模板");
        }
      }
      if (!copy) { copy = localCopy(info, seed); copy.seed = seed; }
      setStep(1, "done", mode === "llm" ? model : "本地模板");
      setStep(2, "doing");
      const pack = await buildImages(info, seed);
      setStep(2, "done", "6/6");
      setStep(3, "done", "750×1000");
      setStep(4, "doing");
      state.result = {
        info, copy, images: pack.images, poster: pack.poster,
        mode, model, generatedAt: Date.now()
      };
      state.compliance = scanCompliance();
      setStep(4, "done", state.compliance.count ? state.compliance.count + " 个问题" : "通过");
      renderCopy();
      renderImages();
      renderCompliance();
      renderOverview();
      updateModeBadge();
      $("#btnExport").disabled = false;
      toast("整套素材已生成，可以逐条审核了");
    } catch (err) {
      console.error(err);
      toast("生成失败：" + (err && err.message ? err.message : "未知错误"));
    } finally {
      state.busy = false;
      $("#btnGen").disabled = false;
    }
  }

  let scanTimer = 0;
  function scheduleScan() {
    clearTimeout(scanTimer);
    scanTimer = setTimeout(() => {
      if (!state.result) return;
      scanCompliance();
      renderCompliance();
      renderOverview();
    }, 280);
  }

  function bindEvents() {
    $("#guideOk").addEventListener("click", () => {
      $("#guide").hidden = true;
      storeSet("ecom_guide_v1", "1");
    });
    $("#btnGuide").addEventListener("click", () => { $("#guide").hidden = false; });
    $("#guide").addEventListener("click", (e) => {
      if (e.target === $("#guide")) { $("#guide").hidden = true; storeSet("ecom_guide_v1", "1"); }
    });

    $("#btnGen").addEventListener("click", generate);
    $("#btnExport").addEventListener("click", exportPack);
    $("#btnUpload").addEventListener("click", () => $("#file").click());

    $("#file").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        try {
          const max = 900;
          const s = Math.min(1, max / Math.max(img.width, img.height));
          const canvas = makeCanvas(img.width * s, img.height * s);
          cx2d(canvas).drawImage(img, 0, 0, canvas.width, canvas.height);
          const cut = cutout(canvas);
          state.image = { src: canvas, cut: cut.canvas, ratio: cut.ratio, bgRemoved: cut.bgRemoved, name: f.name };
          state.sample = -1;
          $$("#samples button").forEach((b) => b.classList.remove("on"));
          renderPreview();
          if (state.result) setStale(true);
          toast(cut.bgRemoved < 0.02 ? "未检测到纯白背景，已保留整张图" : "已抠图，检查右侧边缘是否干净");
        } catch (err) {
          console.error(err);
          toast("图片读取失败，换一张 PNG 或 JPG 试试");
        }
        URL.revokeObjectURL(url);
      };
      img.onerror = () => { toast("图片读取失败，换一张试试"); URL.revokeObjectURL(url); };
      img.src = url;
      e.target.value = "";
    });

    ["inName", "inBrand", "inPrice", "inCat", "inTone", "inPoints"].forEach((id) => {
      const el = $("#" + id);
      if (!el) return;
      const handler = () => {
        updateWarn();
        if (state.result) setStale(true);
      };
      el.addEventListener("input", handler);
      el.addEventListener("change", handler);
    });
    $("#inPlat").addEventListener("change", () => { if (state.result) setStale(true); });

    $$("#tabs button").forEach((b) => {
      b.addEventListener("click", () => {
        $$("#tabs button").forEach((x) => x.classList.remove("on"));
        b.classList.add("on");
        $$(".panel").forEach((p) => p.classList.remove("on"));
        const p = $("#p-" + b.dataset.tab);
        if (p) p.classList.add("on");
        if (b.dataset.tab === "compliance" && state.result) { scanCompliance(); renderCompliance(); }
        if (b.dataset.tab === "overview") renderOverview();
      });
    });

    document.addEventListener("click", (e) => {
      const rb = e.target.closest("[data-review]");
      if (rb) {
        const g = rb.closest(".review");
        if (g) { setReview(g.getAttribute("data-review-group"), rb.getAttribute("data-review")); return; }
      }
      const rg = e.target.closest("[data-regen]");
      if (rg) { replaceScript(rg.getAttribute("data-regen"), 0); return; }
      const ri = e.target.closest("[data-regen-img]");
      if (ri) { regenImage(ri.getAttribute("data-regen-img")); return; }
      const dl = e.target.closest("[data-dl-img]");
      if (dl) {
        if (!state.result) return;
        const id = dl.getAttribute("data-dl-img");
        const im = id === "poster" ? state.result.poster : state.result.images.find((x) => x.id === id);
        if (im) downloadUrl(im.dataUrl, `${safeName(state.result.info.name)}_${safeName(im.name)}.png`);
        return;
      }
      const ft = e.target.closest("[data-fix-term]");
      if (ft) { replaceEverywhere(ft.getAttribute("data-fix-term"), ft.getAttribute("data-fix-to")); return; }
      const fm = e.target.closest("[data-fix-med]");
      if (fm) { replaceEverywhere(fm.getAttribute("data-fix-med"), fm.getAttribute("data-fix-to")); return; }
      const ti = e.target.closest("[data-fix-title]");
      if (ti) { trimOneTitle(Number(ti.getAttribute("data-fix-title"))); return; }
      const fa = e.target.closest("[data-fix-ad]");
      if (fa) { addNoteAd(Number(fa.getAttribute("data-fix-ad"))); return; }
    });

    document.addEventListener("input", (e) => {
      const el = e.target;
      const kind = el.getAttribute && el.getAttribute("data-copy");
      if (!kind || !state.result || !state.result.copy) return;
      const c = state.result.copy;
      const i = Number(el.getAttribute("data-i"));
      if (kind === "title") {
        c.titles[i] = el.value;
        const len = titleLen(el.value);
        const span = el.closest(".title-item") && el.closest(".title-item").querySelector(".len");
        if (span) { span.textContent = len + "/60"; span.className = "len " + (len > 60 ? "badc" : "muted"); }
      } else if (kind === "detail") {
        c.detail = el.value;
      } else if (kind === "note-title") {
        c.notes[i].title = el.value;
      } else if (kind === "note-body") {
        c.notes[i].body = el.value;
      } else if (kind === "note-tags") {
        c.notes[i].tags = el.value.split(/[\s,，]+/).filter(Boolean).map((t) => t.startsWith("#") ? t : "#" + t);
      } else if (kind === "script") {
        c.script[i][el.getAttribute("data-field")] = el.value;
      }
      scheduleScan();
    });

  }

  async function loadStatus() {
    try {
      const res = await fetch("/api/status", { cache: "no-store" });
      if (!res.ok) throw new Error("status " + res.status);
      const j = await res.json();
      state.api = { available: !!j.copy, model: j.model || "大模型" };
    } catch (e) {
      state.api = { available: false, model: "" };
    }
    updateModeBadge();
  }

  function init() {
    buildSamples();
    bindEvents();
    renderProgress();
    if (storeGet("ecom_guide_v1") === "1") $("#guide").hidden = true;
    updateModeBadge();
    loadStatus();
  }

  // ---------------- 测试钩子 ----------------
  window.__ecom = {
    loadSample(i) {
      if (!SAMPLES[i]) return false;
      applySample(i);
      return { sample: SAMPLES[i].label, info: readInfo(), image: !!state.image };
    },
    async generate() {
      await generate();
      return this.state();
    },
    state() {
      const r = state.result;
        return {
        hasResult: !!r,
        mode: r ? r.mode : null,
        info: r ? r.info : readInfo(),
        counts: r ? { titles: r.copy.titles.length, notes: r.copy.notes.length, script: r.copy.script.length, images: r.images.length, poster: !!r.poster } : null,
        reviews: Object.assign({}, state.review),
        issues: state.compliance ? state.compliance.count : null,
        tips: state.compliance ? state.compliance.tipCount : null,
        consistencies: r ? { images: r.images.map((x) => Number(x.consistency.toFixed(4))), poster: Number(r.poster.consistency.toFixed(4)) } : null,
        groups: state.compliance ? state.compliance.groups.map((g) => ({ key: g.key, level: g.level, total: g.total })) : [],
        cost: { aiVar: v.aiVar, trad: v.trad, savePer: v.savePer, monthlyNet: v.monthlyNet, roi: v.roi, payback: v.payback }
      };
    },
    setReview(id, v) { setReview(id, v); return Object.assign({}, state.review); },
    setAssumptions(obj) {
      Object.keys(obj || {}).forEach((k) => { if (k in state.assumptions) state.assumptions[k] = Number(obj[k]); });
      if (state.result) { renderOverview(); }
      return Object.assign({}, state.assumptions);
    },
    scan() {
      const c = scanCompliance();
      return { count: c.count, groups: c.groups.map((g) => ({ key: g.key, level: g.level, total: g.total, summary: g.summary })) };
    },
    exportPack() { exportPack(); return true; }
  };

  init();
})();
