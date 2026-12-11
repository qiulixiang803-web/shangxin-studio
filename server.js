/* 本地演示服务：静态文件 + /api/copy（大模型文案，失败时前端降级本地模板） */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 8081;
const HOST = "127.0.0.1";
const MAX_BODY = 128 * 1024;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

function provider() {
  if (process.env.ANTHROPIC_API_KEY) {
    return { name: "anthropic", model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5" };
  }
  if (process.env.LLM_BASE_URL && process.env.LLM_API_KEY) {
    return { name: "openai", model: process.env.LLM_MODEL || "deepseek-chat" };
  }
  return { name: "none", model: "" };
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("body_too_large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function cleanText(v, max) {
  return String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
}

function normalizeInput(raw) {
  if (!raw || typeof raw !== "object") throw new Error("invalid_body");
  const info = {
    name: cleanText(raw.name, 80),
    brand: cleanText(raw.brand, 40) || "本店",
    price: Number(raw.price),
    cat: cleanText(raw.cat, 20) || "家居日用",
    tone: cleanText(raw.tone, 20) || "活泼种草",
    points: Array.isArray(raw.points) ? raw.points.map((p) => cleanText(p, 60)).filter(Boolean).slice(0, 6) : [],
    platforms: Array.isArray(raw.platforms) ? raw.platforms.map((p) => cleanText(p, 20)).filter(Boolean).slice(0, 4) : []
  };
  if (!info.name) throw new Error("missing_name");
  if (!isFinite(info.price) || info.price < 0 || info.price > 1e7) info.price = 0;
  if (!info.points.length) throw new Error("missing_points");
  return info;
}

function buildPrompt(info) {
  return `请为下面这款商品写一套中文电商上新素材。

商品名称：${info.name}
品牌：${info.brand}
售价：${info.price} 元
类目：${info.cat}
文案风格：${info.tone}
卖点（必须全部用到）：
${info.points.map((p, i) => `${i + 1}. ${p}`).join("\n")}
目标平台：${info.platforms.join("、") || "淘宝/天猫、抖音、小红书"}

要求：
1. 标题 5 条，每条不超过 60 个字符（汉字按 2 个字符计），不要堆叠关键词，不要用“顶级、最好、第一、100%、永久、根治、治疗、消炎”等广告法禁用词或医疗宣称。
2. 详情页文案 350–600 字，分“先说结论 / 具体卖点 / 适合谁 / 购买提示”四段，每个卖点都要出现。
3. 小红书笔记 2 篇，每篇标题 20 字以内、正文 120–220 字、3 个话题标签；像真人分享，不要硬广。如为商业合作，正文需含“合作”字样。
4. 抖音短视频脚本 6 段，每段 5–8 秒，包含时间、画面、口播。
5. 只用商品信息里给出的事实，不要编造认证、销量、成分浓度、医疗功效。
6. 只输出 JSON，不要 markdown 代码块，不要解释。

JSON 结构：
{"titles":["标题1","标题2","标题3","标题4","标题5"],"detail":"详情页文案","notes":[{"title":"笔记标题","body":"笔记正文","tags":["#标签1","#标签2","#标签3"]},{"title":"笔记标题","body":"笔记正文","tags":["#标签1","#标签2","#标签3"]}],"script":[{"sec":"0–5s","shot":"画面描述","line":"口播"},{"sec":"5–10s","shot":"画面描述","line":"口播"},{"sec":"10–16s","shot":"画面描述","line":"口播"},{"sec":"16–22s","shot":"画面描述","line":"口播"},{"sec":"22–28s","shot":"画面描述","line":"口播"},{"sec":"28–32s","shot":"画面描述","line":"口播"}]}`;
}

async function callAnthropic(p, prompt) {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: p.model,
      max_tokens: 4096,
      temperature: 0.7,
      system: "你是电商内容运营，熟悉淘宝、抖音、小红书的文案规范与广告法。只输出严格 JSON。",
      messages: [{ role: "user", content: prompt }]
    }),
    signal: AbortSignal.timeout(60000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error("anthropic_" + res.status + ": " + text.slice(0, 300));
  const data = JSON.parse(text);
  const out = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  if (!out) throw new Error("anthropic_empty");
  return out;
}

async function callOpenAI(p, prompt) {
  const base = process.env.LLM_BASE_URL.replace(/\/+$/, "");
  const url = /\/v\d+$/.test(base) ? base + "/chat/completions" : base + "/v1/chat/completions";
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: "Bearer " + process.env.LLM_API_KEY
    },
    body: JSON.stringify({
      model: p.model,
      temperature: 0.7,
      max_tokens: 4096,
      messages: [
        { role: "system", content: "你是电商内容运营，熟悉淘宝、抖音、小红书的文案规范与广告法。只输出严格 JSON。" },
        { role: "user", content: prompt }
      ]
    }),
    signal: AbortSignal.timeout(60000)
  });
  const text = await res.text();
  if (!res.ok) throw new Error("llm_" + res.status + ": " + text.slice(0, 300));
  const data = JSON.parse(text);
  const out = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!out) throw new Error("llm_empty");
  return out;
}

function parseJsonBlock(text) {
  let s = String(text || "").trim();
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) throw new Error("no_json");
  return JSON.parse(s.slice(a, b + 1));
}

function validateCopy(raw) {
  if (!raw || typeof raw !== "object") throw new Error("copy_not_object");
  const titles = Array.isArray(raw.titles) ? raw.titles.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()).slice(0, 5) : [];
  const detail = typeof raw.detail === "string" ? raw.detail.trim() : "";
  const notes = Array.isArray(raw.notes) ? raw.notes.filter((n) => n && typeof n.title === "string" && typeof n.body === "string").slice(0, 2).map((n) => ({
    title: n.title.trim(),
    body: n.body.trim(),
    tags: Array.isArray(n.tags) ? n.tags.filter((t) => typeof t === "string").slice(0, 6) : []
  })) : [];
  const script = Array.isArray(raw.script) ? raw.script.filter((s) => s && typeof s.line === "string").slice(0, 8).map((s) => ({
    sec: String(s.sec || "").slice(0, 20),
    shot: String(s.shot || "").slice(0, 120),
    line: String(s.line || "").slice(0, 200)
  })) : [];
  if (titles.length < 5) throw new Error("titles_incomplete");
  if (detail.length < 80) throw new Error("detail_too_short");
  if (notes.length < 2) throw new Error("notes_incomplete");
  if (script.length < 4) throw new Error("script_incomplete");
  return { titles, detail, notes, script, model: "llm" };
}

async function handleCopy(req, res) {
  const p = provider();
  if (p.name === "none") {
    sendJson(res, 503, { error: "no_key", message: "未配置大模型 API key，前端会使用本地模板" });
    return;
  }
  let info;
  try {
    const body = await readBody(req);
    info = normalizeInput(JSON.parse(body));
  } catch (e) {
    sendJson(res, 400, { error: "bad_request", message: e.message });
    return;
  }
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const text = p.name === "anthropic" ? await callAnthropic(p, buildPrompt(info)) : await callOpenAI(p, buildPrompt(info));
      const copy = validateCopy(parseJsonBlock(text));
      copy.model = p.model;
      sendJson(res, 200, { copy, model: p.model, provider: p.name });
      return;
    } catch (e) {
      lastError = e;
      console.error(`[copy] attempt ${attempt} failed:`, e.message);
    }
  }
  sendJson(res, 502, { error: "llm_failed", message: "大模型调用失败，请在前端使用本地模板" });
}

function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname); } catch (e) { res.writeHead(400); res.end("bad request"); return; }
  if (decoded === "/" || decoded === "") decoded = "/index.html";
  const target = path.normalize(path.join(ROOT, decoded));
  if (!target.startsWith(ROOT + path.sep)) { res.writeHead(403); res.end("forbidden"); return; }
  const base = path.basename(target);
  if (base === "server.js" || base.startsWith(".")) { res.writeHead(403); res.end("forbidden"); return; }
  fs.stat(target, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("not found"); return; }
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": st.size,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff"
    });
    fs.createReadStream(target).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  let pathname = "/";
  try { pathname = new URL(req.url, "http://127.0.0.1").pathname; } catch (e) { res.writeHead(400); res.end("bad request"); return; }
  if (pathname === "/api/status") {
    const p = provider();
    sendJson(res, 200, { ok: true, copy: p.name !== "none", provider: p.name, model: p.model });
    return;
  }
  if (pathname === "/api/copy" && req.method === "POST") { handleCopy(req, res); return; }
  if (req.method !== "GET" && req.method !== "HEAD") { res.writeHead(405); res.end("method not allowed"); return; }
  serveStatic(req, res, pathname);
});

server.listen(PORT, HOST, () => {
  const p = provider();
  console.log(`电商素材 demo: http://${HOST}:${PORT}`);
  console.log(`文案模式: ${p.name === "none" ? "本地模板（未配置 API key）" : "大模型 " + p.model}`);
});
