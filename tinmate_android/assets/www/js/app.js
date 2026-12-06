/* 听伴手机版 · 基础、路由、首页、课程库、生词、统计、设置 */
"use strict";

const IS_ANDROID_APP = !!(window.TMApp && window.TMApp.platform && window.TMApp.platform() === "android");
const D = window.TM_DATA;
const LESSONS = D.lessons;
const VOICES = D.voices;
const DICT = D.dict;
const LESSON_BY_ID = {};
LESSONS.forEach((item) => { LESSON_BY_ID[item.id] = item; });
const VOICE_BY_KEY = {};
VOICES.forEach((item) => { VOICE_BY_KEY[item.key] = item; });

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (value) => String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[c]));
const pad2 = (n) => (Number(n) < 10 ? "0" : "") + Number(n);
const fmtTime = (sec) => {
  sec = Math.max(0, Number(sec) || 0);
  return `${Math.floor(sec / 60)}:${pad2(Math.floor(sec % 60))}`;
};
const fmtDuration = (sec) => {
  sec = Number(sec) || 0;
  if (sec < 60) return `${Math.round(sec)} 秒`;
  const m = Math.round(sec / 60);
  return m < 60 ? `${m} 分钟` : `${Math.floor(m / 60)} 小时 ${m % 60} 分`;
};
const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

/* ---------------- 本地状态 ---------------- */
const STORE_KEY = "tingmate_mobile_v1";
const DEFAULT_STATE = {
  progress: {},
  daily: {},
  vocab: {},
  settings: { theme: "light", speed: 1, voice: "aria", sub: "both" },
};

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return JSON.parse(JSON.stringify(DEFAULT_STATE));
    const data = JSON.parse(raw);
    return {
      progress: data.progress || {},
      daily: data.daily || {},
      vocab: data.vocab || {},
      settings: { ...DEFAULT_STATE.settings, ...(data.settings || {}) },
    };
  } catch (e) {
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }
}
let P = loadState();
function saveState() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(P)); } catch (e) { /* noop */ }
}
function progressOf(id) {
  if (!P.progress[id]) {
    P.progress[id] = { lastCue: 0, listened: 0, completed: false, bestShadow: 0, bestDictation: 0, step: 1 };
  }
  return P.progress[id];
}
function addSeconds(sec) {
  if (sec <= 0) return;
  const day = todayStr();
  P.daily[day] = (P.daily[day] || 0) + sec;
  saveState();
}

/* ---------------- 提示与弹层 ---------------- */
let toastTimer = null;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
}
function showSheet(html) {
  $("#sheet").innerHTML = html;
  $("#sheetMask").hidden = false;
  document.body.style.overflow = "hidden";
}
function closeSheet() {
  $("#sheetMask").hidden = true;
  $("#sheet").innerHTML = "";
  if ($("#study").hidden) document.body.style.overflow = "";
}
$("#sheetMask").addEventListener("click", (e) => {
  if (e.target.id === "sheetMask") closeSheet();
});

/* ---------------- 主题 ---------------- */
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  P.settings.theme = theme;
  saveState();
  const colors = { light: "#f5f3ee", warm: "#f3e8d5", dark: "#0f1317" };
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", colors[theme] || colors.light);
  if (IS_ANDROID_APP) {
    try { window.TMApp.setTheme(theme); } catch (e) { /* noop */ }
  }
}
function cycleTheme() {
  const order = ["light", "warm", "dark"];
  applyTheme(order[(order.indexOf(P.settings.theme) + 1) % order.length]);
  toast(`主题：${{ light: "纸白", warm: "暖沙", dark: "深夜" }[P.settings.theme]}`);
}

/* ---------------- 单词与词典 ---------------- */
function wordSpans(text) {
  return String(text || "").split(/(\s+)/).map((part) => {
    if (!part.trim()) return part;
    const clean = part.toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, "");
    if (!clean) return esc(part);
    return `<span class="w" data-w="${esc(clean)}">${esc(part)}</span>`;
  }).join("");
}
function speak(text) {
  if (!("speechSynthesis" in window)) return toast("当前浏览器不支持朗读");
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = "en-US";
  utter.rate = 0.95;
  speechSynthesis.cancel();
  speechSynthesis.speak(utter);
}
function openWord(word, sentence, lesson) {
  const key = String(word || "").toLowerCase().replace(/^[^a-z']+|[^a-z']+$/g, "");
  if (!key) return;
  const entry = DICT[key];
  App.wordCtx = { sentence: sentence || "", lessonId: lesson || "" };
  showSheet(`
    <button class="close" onclick="closeSheet()">✕</button>
    <h3>${esc(key)}</h3>
    ${entry ? `<span class="ph">/${esc(entry.phonetic)}/</span><span class="pos">${esc(entry.pos)}</span>` : '<span class="ph">本地词典暂无收录</span>'}
    <div class="mean">${entry ? esc(entry.meaning) : "加入生词本后，可在编辑释义时补充。"}</div>
    <div class="actions">
      <button class="btn" data-say="${esc(key)}">朗读</button>
      <button class="btn primary" data-add-word="${esc(key)}">加入生词本</button>
    </div>`);
}
function addVocab(word, entry, sentence, lessonId) {
  const lesson = LESSON_BY_ID[lessonId];
  P.vocab[word] = {
    word,
    phonetic: (entry && entry.phonetic) || "",
    pos: (entry && entry.pos) || "",
    meaning: (entry && entry.meaning) || "",
    sentence: sentence || "",
    lessonTitle: lesson ? lesson.title : "",
    createdAt: Date.now(),
  };
  saveState();
  toast(`已加入生词本：${word}`);
  if (App.route === "vocab") renderVocab();
  if (App.route === "stats") renderStats();
}

/* ---------------- 课程卡 ---------------- */
function coverStyle(cover) {
  const colors = String(cover || "").split(",").map((c) => c.trim()).filter(Boolean);
  if (colors.length >= 2) return `background:linear-gradient(135deg,${colors[0]},${colors[1]})`;
  if (colors.length === 1) return `background:${colors[0]}`;
  return "";
}
function coverText(lesson) {
  return lesson.series && lesson.series.startsWith("高中") ? "高" : "初";
}
function lessonProgress(lesson) {
  const pr = progressOf(lesson.id);
  if (pr.completed) return 100;
  if (!pr.listened) return 0;
  return Math.min(99, Math.round((pr.listened / Math.max(1, lesson.duration)) * 100));
}
function lessonCard(lesson) {
  const pct = lessonProgress(lesson);
  return `
    <article class="lesson" data-open="${lesson.id}">
      <div class="cover" style="${coverStyle(lesson.cover)}">${coverText(lesson)}</div>
      <div class="info">
        <h3>${esc(lesson.title)}</h3>
        <p>${esc(lesson.series)} · ${esc(lesson.level)} · ${lesson.cues.length} 句 · ${fmtDuration(lesson.duration)}</p>
        <div class="bar"><i style="width:${pct}%"></i></div>
      </div>
      <span class="go">${pct >= 100 ? "✓" : "▶"}</span>
    </article>`;
}

/* ---------------- 路由 ---------------- */
const App = { route: "home", vocabQuery: "", series: "", wordCtx: null };

function go(route) {
  if (!["home", "library", "vocab", "stats", "settings"].includes(route)) route = "home";
  App.route = route;
  $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${route}`));
  $$(".tab").forEach((b) => b.classList.toggle("active", b.dataset.nav === route));
  const render = { home: renderHome, library: renderLibrary, vocab: renderVocab, stats: renderStats, settings: renderSettings }[route];
  if (render) render();
  window.scrollTo({ top: 0, behavior: "instant" });
  const nav = $("#tabbar");
  if (nav) nav.style.display = route === "home" ? "" : "";
}
$$(".tab").forEach((btn) => btn.addEventListener("click", () => go(btn.dataset.nav)));

document.addEventListener("click", (e) => {
  const open = e.target.closest("[data-open]");
  if (open) {
    e.preventDefault();
    Study.open(open.dataset.open);
    return;
  }
  const word = e.target.closest(".w");
  if (word) {
    const wrap = word.closest(".cue, .now-en");
    const idx = wrap && wrap.dataset.idx != null ? Number(wrap.dataset.idx) : null;
    const sentence = idx != null && Study.cues[idx] ? Study.cues[idx].en : "";
    openWord(word.dataset.w, sentence, Study.lesson ? Study.lesson.id : "");
    return;
  }
  const addWord = e.target.closest("[data-add-word]");
  if (addWord) {
    const key = addWord.dataset.addWord;
    const ctx = App.wordCtx || {};
    addVocab(key, DICT[key], ctx.sentence || "", ctx.lessonId || "");
    closeSheet();
    return;
  }
  const del = e.target.closest("[data-del-vocab]");
  if (del) {
    delete P.vocab[del.dataset.delVocab];
    saveState();
    renderVocab();
    toast("已删除");
    return;
  }
  const say = e.target.closest("[data-say]");
  if (say) {
    speak(say.dataset.say);
    return;
  }
});

/* ---------------- 首页 ---------------- */
function renderHome() {
  const today = P.daily[todayStr()] || 0;
  const streak = computeStreak();
  const continueLesson = pickContinue();
  const watched = Object.keys(P.progress).map((k) => P.progress[k]).filter((p) => p.listened > 0 && !p.completed).length;
  const heroTitle = continueLesson && continueLesson.id
    ? `继续练《${continueLesson.title}》`
    : "今天，先磨一磨耳朵";
  $("#view-home").innerHTML = `
    <section class="hero">
      <p class="kicker">TINGMATE MOBILE · 离线精听</p>
      <h2>${esc(heroTitle)}</h2>
      <div class="hero-stats">
        <div><b>${Math.round(today / 60)}</b><span>今日分钟</span></div>
        <div><b>${streak}</b><span>连续天数</span></div>
        <div><b>${Object.keys(P.vocab).length}</b><span>生词</span></div>
      </div>
    </section>
    ${continueLesson ? `
      <div class="continue" data-open="${continueLesson.id}">
        <div class="cover" style="${coverStyle(continueLesson.cover)}">${coverText(continueLesson)}</div>
        <div class="info">
          <h3>${esc(continueLesson.title)}</h3>
          <p>上次学到第 ${Math.min(continueLesson.cues.length, progressOf(continueLesson.id).lastCue + 1)} 句 · ${watched ? "继续精听" : "从头开始"}</p>
        </div>
        <button class="go" aria-label="继续学习">▶</button>
      </div>` : ""}
    <div class="section-head"><h2>全部课程</h2><span class="muted">${LESSONS.length} 节</span></div>
    <div class="lesson-list">${LESSONS.map(lessonCard).join("")}</div>`;
  bindWordSheet();
}
function pickContinue() {
  const started = LESSONS.filter((l) => {
    const pr = P.progress[l.id];
    return pr && pr.listened > 0 && !pr.completed;
  });
  if (started.length) {
    started.sort((a, b) => (P.progress[b.id].listened || 0) - (P.progress[a.id].listened || 0));
    return started[0];
  }
  return LESSONS[0];
}
function computeStreak() {
  const active = new Set(Object.keys(P.daily).map(function (d) { return [d, P.daily[d]]; }).filter(function (pair) { return pair[1] >= 60; }).map(function (pair) { return pair[0]; }));
  const cursor = new Date();
  if (!active.has(todayStr())) cursor.setDate(cursor.getDate() - 1);
  let streak = 0;
  while (true) {
    const key = `${cursor.getFullYear()}-${pad2(cursor.getMonth() + 1)}-${pad2(cursor.getDate())}`;
    if (!active.has(key)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/* ---------------- 课程库 ---------------- */
function renderLibrary() {
  const series = ["全部", ...new Set(LESSONS.map((l) => l.series))];
  const list = LESSONS.filter((l) => !App.series || l.series === App.series);
  $("#view-library").innerHTML = `
    <div class="section-head"><h2>课程库</h2><span class="muted">内置 8 节初高中同步课</span></div>
    <div class="filter-row">
      ${series.map((s) => `<button class="chip ${(!App.series && s === "全部") || App.series === s ? "on" : ""}" data-series="${esc(s === "全部" ? "" : s)}">${esc(s)}</button>`).join("")}
    </div>
    <div class="lib-meta"><span class="muted">${list.length} 节 · 点击开始学习</span><span class="muted">离线可用</span></div>
    <div class="lesson-list">${list.map(lessonCard).join("")}</div>`;
  $$("#view-library [data-series]").forEach((btn) => btn.onclick = () => {
    App.series = btn.dataset.series;
    renderLibrary();
  });
}

/* ---------------- 生词本 ---------------- */
function renderVocab() {
  const q = App.vocabQuery.trim().toLowerCase();
  const words = Object.keys(P.vocab).map(function (k) { return P.vocab[k]; })
    .filter((v) => !q || v.word.includes(q) || (v.meaning || "").toLowerCase().includes(q))
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  $("#view-vocab").innerHTML = `
    <div class="section-head"><h2>生词本</h2><span class="muted">${Object.keys(P.vocab).length} 个词</span></div>
    <input class="search" id="vocabSearch" placeholder="搜索单词或释义" value="${esc(App.vocabQuery)}">
    ${words.length ? `<div class="vocab-list">${words.map((v) => `
      <article class="vocab">
        <div class="vw-head"><h3>${esc(v.word)}</h3><span class="ph">${esc(v.phonetic ? "/" + v.phonetic + "/" : "")}</span><span class="pos">${esc(v.pos || "")}</span></div>
        <div class="mean">${esc(v.meaning || "（未填写释义）")}</div>
        ${v.sentence ? `<div class="sent">${esc(v.sentence)}</div>` : ""}
        <div class="actions">
          <button class="btn ghost" data-say="${esc(v.word)}">朗读</button>
          <button class="btn danger" data-del-vocab="${esc(v.word)}">删除</button>
        </div>
      </article>`).join("")}</div>` : `<div class="empty"><div class="icon">📒</div><p>生词本还是空的<br>学习时点击任意英文单词即可查询并加入</p></div>`}`;
  const input = $("#vocabSearch");
  if (input) input.oninput = () => {
    App.vocabQuery = input.value;
    renderVocab();
    const again = $("#vocabSearch");
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  };
}

/* ---------------- 学习数据 ---------------- */
function renderStats() {
  const totalSec = Object.keys(P.daily).map(function (k) { return P.daily[k]; }).reduce((a, b) => a + b, 0);
  const today = P.daily[todayStr()] || 0;
  const completed = LESSONS.filter((l) => progressOf(l.id).completed).length;
  const days = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    days.push({ key, label: `${d.getMonth() + 1}/${d.getDate()}`, sec: P.daily[key] || 0 });
  }
  const maxSec = Math.max(1, ...days.map((d) => d.sec));
  $("#view-stats").innerHTML = `
    <div class="section-head"><h2>学习数据</h2><span class="muted">记录保存在本机</span></div>
    <div class="kpis">
      <div class="kpi"><b>${Math.round(today / 60)}</b><span>今日分钟</span></div>
      <div class="kpi"><b>${computeStreak()}</b><span>连续天数</span></div>
      <div class="kpi"><b>${Math.round(totalSec / 60)}</b><span>累计分钟</span></div>
      <div class="kpi"><b>${completed}</b><span>已完成课程</span></div>
    </div>
    <div class="section-head"><h3>最近 7 天</h3><span class="muted">分钟</span></div>
    <div class="card"><div class="bars">
      ${days.map((d) => `<div class="bar-col" title="${d.key}"><i style="height:${Math.max(3, Math.round(d.sec / 60 / Math.max(1, maxSec / 60) * 100))}%"></i><span>${d.label}</span></div>`).join("")}
    </div></div>
    <div class="section-head"><h3>课程进度</h3></div>
    <div class="set-group">
      ${LESSONS.map((l) => {
        const pr = progressOf(l.id);
        const pct = lessonProgress(l);
        return `<div class="done-row"><span>${esc(l.title)}</span><span class="${pr.completed ? "ok" : "muted"}">${pr.completed ? "已完成" : pct ? pct + "%" : "未开始"}</span></div>`;
      }).join("")}
    </div>
    <div class="section-head"><h3>最近跟读 / 听写</h3></div>
    <div class="set-group">
      ${LESSONS.filter((l) => progressOf(l.id).bestShadow || progressOf(l.id).bestDictation).map((l) => {
        const pr = progressOf(l.id);
        return `<div class="done-row"><span>${esc(l.title)}</span><span class="muted">跟读 ${Math.round(pr.bestShadow || 0)} · 听写 ${Math.round(pr.bestDictation || 0)}</span></div>`;
      }).join("") || '<div class="done-row"><span class="muted">还没有评分记录</span></div>'}
    </div>`;
}

/* ---------------- 设置 ---------------- */
let deferredPrompt = null;
function renderSettings() {
  const standalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone;
  const fileMode = location.protocol === "file:";
  const speedOpts = [0.6, 0.75, 0.9, 1, 1.1, 1.25, 1.5];
  const subOpts = { both: "双语", en: "仅英文", zh: "仅中文", hidden: "隐藏" };
  const installCard = IS_ANDROID_APP
    ? `<div class="install-card"><h3>Android 安装版</h3><p>已安装到手机：课程与音频全部在本机，断网可用。首次录音时请允许麦克风权限。</p></div>`
    : standalone
    ? `<div class="install-card"><h3>已安装到手机</h3><p>断网也能打开；关闭电脑不影响使用。</p></div>`
    : fileMode
      ? `<div class="install-card"><h3>离线文件夹模式</h3><p>当前直接打开本地文件：播放、字幕、跟读录音、听写、生词都能离线使用，不需要电脑。想要桌面图标，可把整个文件夹放到支持 HTTPS 的静态空间后安装，或用手机文件管理器创建快捷方式。</p></div>`
      : deferredPrompt
        ? `<div class="install-card"><h3>添加到手机主屏幕</h3><p>安装后即可离线使用，之后不再需要电脑。</p><button class="btn primary" id="btnInstall">立即安装</button></div>`
        : location.protocol === "http:"
          ? `<div class="install-card"><h3>局域网预览模式</h3><p>可以播放、看字幕、做听写；录音和“添加到主屏幕”需要 HTTPS，普通局域网 http 不支持。把文件夹拷到手机直接打开即可离线使用。</p></div>`
          : `<div class="install-card"><h3>添加到手机主屏幕</h3><p>Android Chrome：菜单 → 添加到主屏幕；iPhone Safari：分享 → 添加到主屏幕。安装后即可离线使用。</p></div>`;
  $("#view-settings").innerHTML = `
    <div class="section-head"><h2>设置</h2><span class="muted">全部保存在本机</span></div>
    ${installCard}
    <div class="set-group">
      <div class="set-row"><label>主题</label><div class="seg" id="themeSeg">
        ${["light", "warm", "dark"].map((t) => `<button data-theme="${t}" class="${P.settings.theme === t ? "on" : ""}">${{ light: "纸白", warm: "暖沙", dark: "深夜" }[t]}</button>`).join("")}
      </div></div>
      <div class="set-row"><label>默认倍速</label>
        <select id="setSpeed">${speedOpts.map((s) => `<option value="${s}" ${Number(P.settings.speed) === s ? "selected" : ""}>${s}x</option>`).join("")}</select>
      </div>
      <div class="set-row"><label>默认音色</label>
        <select id="setVoice">${VOICES.map((v) => `<option value="${v.key}" ${P.settings.voice === v.key ? "selected" : ""}>${v.name} · ${v.accent}${v.gender}</option>`).join("")}</select>
      </div>
      <div class="set-row"><label>字幕显示</label>
        <select id="setSub">${Object.keys(subOpts).map(function (k) { return `<option value="${k}" ${P.settings.sub === k ? "selected" : ""}>${subOpts[k]}</option>`; }).join("")}</select>
      </div>
    </div>
    <div class="set-group">
      <div class="set-row"><label>导出学习数据</label><button class="btn" id="btnExportBackup">导出备份</button></div>
      <div class="set-row"><label>导入备份</label><button class="btn" id="btnImportBackup">选择文件</button></div>
      <div class="set-row"><label>生词本</label><span class="muted">${Object.keys(P.vocab).length} 个词</span></div>
      <div class="set-row"><label>清空学习记录</label><button class="btn danger" id="btnClear">清空</button></div>
    </div>
    <div class="install-card">
      <h3>备份说明</h3>
      <p>备份包含课程进度、学习时长、生词本和设置，不含音频文件。导入备份会覆盖当前数据。</p>
    </div>
    <div class="install-card">
      <h3>关于</h3>
      <p>听伴 · 手机版，与电脑版共用同一套原创演示课程与 6 套母语音色。语音与字幕均随 APP 离线打包；跟读与整段复盘使用本地声学对比评分，录音不上传。</p>
    </div>`;
  $$("#themeSeg [data-theme]").forEach((btn) => btn.onclick = () => {
    applyTheme(btn.dataset.theme);
    renderSettings();
  });
  $("#setSpeed").onchange = (e) => {
    P.settings.speed = Number(e.target.value);
    saveState();
    toast("已保存默认倍速");
  };
  $("#setVoice").onchange = (e) => {
    P.settings.voice = e.target.value;
    saveState();
    toast(`默认音色：${VOICE_BY_KEY[e.target.value].name}`);
  };
  $("#setSub").onchange = (e) => {
    P.settings.sub = e.target.value;
    saveState();
    toast("已保存字幕偏好");
  };
  $("#btnClear").onclick = () => {
    if (!confirm("确定清空全部课程进度、学习数据和生词本？此操作不可恢复。")) return;
    P.progress = {};
    P.daily = {};
    P.vocab = {};
    saveState();
    toast("已清空学习记录");
    renderSettings();
  };
  $("#btnExportBackup").onclick = exportBackup;
  $("#btnImportBackup").onclick = importBackup;
  const install = $("#btnInstall");
  if (install) install.onclick = () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    deferredPrompt.userChoice.then((result) => {
      deferredPrompt = null;
      toast(result.outcome === "accepted" ? "已开始安装" : "已取消安装");
      renderSettings();
    });
  };
}

/* ---------------- 备份与恢复 ---------------- */
function backupName() {
  const d = new Date();
  return `听伴手机版_备份_${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}_${pad2(d.getHours())}${pad2(d.getMinutes())}.json`;
}

function exportBackup() {
  const payload = {
    app: "tingmate-mobile",
    version: 1,
    exportedAt: new Date().toISOString(),
    state: P,
  };
  const text = JSON.stringify(payload, null, 1);
  const name = backupName();
  if (IS_ANDROID_APP && window.TMApp && window.TMApp.exportBackup) {
    try {
      window.TMApp.exportBackup(text, name);
      return;
    } catch (e) { /* 回退到浏览器下载 */ }
  }
  try {
    const blob = new Blob([text], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1200);
    toast("已导出备份文件");
  } catch (e) {
    toast(`导出失败：${e.message}`);
  }
}

function importBackup() {
  if (IS_ANDROID_APP && window.TMApp && window.TMApp.importBackup) {
    try {
      window.TMApp.importBackup();
      return;
    } catch (e) { /* 回退到文件选择 */ }
  }
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = () => {
    const file = input.files && input.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => applyBackupText(String(reader.result || ""));
    reader.onerror = () => toast("读取备份失败");
    reader.readAsText(file);
  };
  input.click();
}

function readBackupState(payload) {
  const src = payload && payload.state ? payload.state : payload;
  if (!src || typeof src !== "object") return null;
  const settings = { ...DEFAULT_STATE.settings, ...(src.settings && typeof src.settings === "object" ? src.settings : {}) };
  if (!["light", "warm", "dark"].includes(settings.theme)) settings.theme = "light";
  if (!["both", "en", "zh", "hidden"].includes(settings.sub)) settings.sub = "both";
  if (!Object.prototype.hasOwnProperty.call(VOICE_BY_KEY, settings.voice)) settings.voice = "aria";
  const speed = Number(settings.speed);
  settings.speed = [0.6, 0.75, 0.9, 1, 1.1, 1.25, 1.5].includes(speed) ? speed : 1;
  return {
    progress: src.progress && typeof src.progress === "object" ? src.progress : {},
    daily: src.daily && typeof src.daily === "object" ? src.daily : {},
    vocab: src.vocab && typeof src.vocab === "object" ? src.vocab : {},
    settings,
  };
}

function applyBackupText(text) {
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (e) {
    toast("备份文件不是有效的 JSON");
    return;
  }
  const state = readBackupState(payload);
  if (!state) {
    toast("备份格式不正确");
    return;
  }
  if (!confirm("导入备份会覆盖当前课程进度、学习数据和生词本，是否继续？")) return;
  P = state;
  saveState();
  applyTheme(P.settings.theme || "light");
  toast("备份已导入");
  go("settings");
  renderSettings();
  renderHome();
}

window.TMBackupResult = function (kind, message) {
  if (kind === "imported") {
    let text = "";
    try { text = window.TMApp.takeImportedBackup(); } catch (e) { /* noop */ }
    if (text) applyBackupText(text);
    else toast("没有读取到备份内容");
  } else if (kind === "exported") {
    toast("备份已导出");
  } else if (kind === "failed") {
    toast(message || "备份操作未完成");
  }
};

/* ---------------- 初始化 ---------------- */
function bindWordSheet() { /* 事件已委托，无需单独绑定 */ }

window.addEventListener("beforeinstallprompt", (e) => {
  e.preventDefault();
  deferredPrompt = e;
  if (App.route === "settings") renderSettings();
});
window.addEventListener("appinstalled", () => {
  deferredPrompt = null;
  toast("已安装到主屏幕");
  if (App.route === "settings") renderSettings();
});

applyTheme(P.settings.theme);
renderHome();
$("#themeBtn").addEventListener("click", cycleTheme);

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => { /* 离线打开时忽略 */ });
  });
}
