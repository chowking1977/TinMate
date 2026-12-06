/* 听伴本地版 · 基础工具、路由、主题、弹窗 */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const App = {
  state: {
    route: "home",
    overview: null,
    lessons: [],
    series: [],
    settings: {},
    asr: {},
    lesson: null,
    vocab: [],
  },
  renderers: {},
};

const api = {
  async request(path, options = {}) {
    const opts = { ...options };
    if (opts.body && !(opts.body instanceof FormData)) {
      opts.headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
      opts.body = JSON.stringify(opts.body);
    }
    let res;
    try {
      res = await fetch(path, opts);
    } catch (e) {
      throw new Error("无法连接本地服务，请确认程序窗口仍在运行");
    }
    const ct = res.headers.get("content-type") || "";
    const data = ct.includes("application/json") ? await res.json() : await res.text();
    if (!res.ok) {
      const msg = (data && data.error) || (typeof data === "string" ? data : "") || `请求失败（${res.status}）`;
      throw new Error(msg);
    }
    return data;
  },
  get(path) { return this.request(path); },
  post(path, body) { return this.request(path, { method: "POST", body }); },
  del(path) { return this.request(path, { method: "DELETE" }); },
  upload(path, form) { return this.request(path, { method: "POST", body: form }); },
};

const escapeHtml = (value) =>
  String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

const pad2 = (n) => String(n).padStart(2, "0");
const fmtTime = (sec) => {
  sec = Math.max(0, Number(sec) || 0);
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${pad2(s)}`;
};
const fmtDuration = (sec) => {
  sec = Number(sec) || 0;
  if (sec < 60) return `${Math.round(sec)} 秒`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${m} 分钟`;
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
};
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/* ---------------- 提示 ---------------- */
let toastTimer = null;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  el.style.animation = "none";
  void el.offsetWidth;
  el.style.animation = "";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

/* ---------------- 弹窗 ---------------- */
function openModal(html, { closable = true } = {}) {
  const mask = $("#modalMask");
  $("#modalBox").innerHTML = html;
  mask.hidden = false;
  mask.dataset.closable = closable ? "1" : "0";
  return $("#modalBox");
}
function closeModal() {
  const mask = $("#modalMask");
  mask.hidden = true;
  $("#modalBox").innerHTML = "";
}
$("#modalMask").addEventListener("click", (e) => {
  if (e.target.id === "modalMask" && $("#modalMask").dataset.closable !== "0") closeModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("#modalMask").hidden) closeModal();
});

function confirmDialog(title, message, okText = "确定", danger = false) {
  return new Promise((resolve) => {
    openModal(`
      <h2>${escapeHtml(title)}</h2>
      <p class="modal-sub">${escapeHtml(message)}</p>
      <div class="modal-foot">
        <button class="btn ghost" id="cfCancel">取消</button>
        <button class="btn ${danger ? "danger" : "primary"}" id="cfOk">${escapeHtml(okText)}</button>
      </div>`);
    $("#cfCancel").onclick = () => { closeModal(); resolve(false); };
    $("#cfOk").onclick = () => { closeModal(); resolve(true); };
  });
}

/* ---------------- 主题 ---------------- */
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("tingmate_theme", theme); } catch (e) {}
  $$("#themeDots .dot").forEach((d) => d.classList.toggle("active", d.dataset.theme === theme));
}
$$("#themeDots .dot").forEach((dot) => {
  dot.addEventListener("click", () => setTheme(dot.dataset.theme));
});

/* ---------------- 路由 ---------------- */
function go(route) {
  if (!["home", "library", "vocab", "stats", "settings"].includes(route)) route = "home";
  App.state.route = route;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${route}`));
  $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.nav === route));
  const renderer = App.renderers[route];
  if (renderer) renderer();
  window.scrollTo({ top: 0, behavior: "instant" });
}
$$(".nav-item").forEach((btn) => btn.addEventListener("click", () => go(btn.dataset.nav)));
document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-goto]");
  if (el) go(el.dataset.goto);
});

/* ---------------- 课程卡 ---------------- */
function coverStyle(cover) {
  const colors = String(cover || "").split(",").map((c) => c.trim()).filter(Boolean);
  if (colors.length >= 2) return `background:linear-gradient(135deg,${colors[0]},${colors[1]})`;
  if (colors.length === 1) return `background:${colors[0]}`;
  return "background:linear-gradient(135deg,#7c8aa5,#aab4c8)";
}

function lessonCard(lesson, { compact = false } = {}) {
  const pct = lesson.completed ? 100 : Math.min(99, Math.round((Number(lesson.listened) || 0) / Math.max(1, Number(lesson.duration) || 1) * 100));
  const status = lesson.completed ? "已完成" : pct > 0 ? `学习 ${pct}%` : "未开始";
  return `
    <article class="lesson-card" data-open="${escapeHtml(lesson.id)}">
      <div class="lesson-cover" style="${coverStyle(lesson.cover)}">
        <span class="lv">${escapeHtml(lesson.level || "入门")}</span>
        <span class="play-hint">▶</span>
      </div>
      <div class="lesson-body">
        <h3>${escapeHtml(lesson.title)}</h3>
        <div class="lesson-meta">
          <span>${escapeHtml(lesson.series || "综合")}</span><span>·</span>
          <span>${lesson.cue_count || 0} 句</span><span>·</span>
          <span>${fmtTime(lesson.duration || 0)}</span>
        </div>
        <div class="lesson-tags">
          <span class="tag">${status}</span>
          ${lesson.transcript_status === "pending" ? '<span class="tag">待生成字幕</span>' : ""}
        </div>
        ${compact ? "" : `<div class="lesson-foot"><div class="progress-line"><i style="width:${pct}%"></i></div></div>`}
      </div>
    </article>`;
}

document.addEventListener("click", (e) => {
  const card = e.target.closest("[data-open]");
  if (card) window.Study.open(card.dataset.open);
});

/* ---------------- 初始化 ---------------- */
async function boot() {
  let theme = "light";
  try { theme = localStorage.getItem("tingmate_theme") || "light"; } catch (e) {}
  setTheme(theme);
  try {
    const data = await api.get("/api/settings");
    App.state.settings = data.settings;
    App.state.asr = data.asr;
  } catch (e) {
    toast(e.message);
  }
  go("home");
}
document.addEventListener("DOMContentLoaded", boot);
