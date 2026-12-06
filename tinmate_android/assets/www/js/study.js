/* 听伴手机版 · 学习页：播放、单句停、跟读录音、听写、复盘 */
"use strict";

const audio = $("#audio");

const Study = {
  lesson: null,
  cues: [],
  idx: 0,
  playing: false,
  speed: 1,
  step: 1,
  mode: "single",
  modeManual: false,
  loopCue: false,
  sub: "both",
  voice: "aria",
  pending: 0,
  saveTick: 0,
  lastTs: 0,
  raf: null,
  hintTimer: null,
  rec: null,
  recognition: null,
  transcript: "",
  shadowUrl: null,
  reviewUrl: null,
};

/* ---------------- 打开 / 关闭 ---------------- */
Study.open = function (lessonId) {
  const lesson = LESSON_BY_ID[lessonId];
  if (!lesson) return;
  Study.lesson = lesson;
  Study.voice = usableVoice(lesson, P.settings.voice);
  Study.sub = P.settings.sub || "both";
  Study.speed = Number(P.settings.speed) || 1;
  Study.mode = "single";
  Study.modeManual = false;
  Study.loopCue = false;
  Study.playing = false;
  Study.pending = 0;
  Study.saveTick = 0;
  Study.rec = null;
  Study.recognition = null;
  Study.transcript = "";
  applyVoice(Study.voice, false);
  const pr = progressOf(lesson.id);
  Study.idx = Math.min(Math.max(0, Number(pr.lastCue) || 0), Study.cues.length - 1);

  $("#study").hidden = false;
  document.body.style.overflow = "hidden";
  $("#stTitle").textContent = lesson.title;
  $("#stMeta").textContent = `${lesson.series || "综合"} · ${lesson.level || "入门"} · ${Study.cues.length} 句 · ${fmtDuration(lesson.duration)}`;
  $("#stStar").textContent = pr.favorite ? "★" : "☆";
  $("#stStar").classList.toggle("on", !!pr.favorite);
  $("#btnSpeed").textContent = `${Study.speed.toFixed(1)}x`;
  $("#btnHold").textContent = Study.mode === "single" ? "单句停" : "连播";
  $("#btnHold").classList.toggle("on", Study.mode === "single");
  $("#btnLoop").classList.remove("on");
  $("#nowBadge").textContent = "正在播放";
  $("#stHint").textContent = "";
  $("#btnSub").textContent = subLabel(Study.sub);
  updateVoiceButton();
  buildCueList();
  audio.src = currentAudio();
  audio.playbackRate = Study.speed;
  audio.load();
  setStep(1);
  seekCue(Study.idx, false);
  Study.raf = requestAnimationFrame(loop);
};

Study.close = function () {
  pause();
  const pr = Study.lesson ? progressOf(Study.lesson.id) : null;
  if (pr) {
    pr.lastCue = Study.idx;
    saveState();
  }
  stopRecording(true);
  if (Study.shadowUrl) URL.revokeObjectURL(Study.shadowUrl);
  if (Study.reviewUrl) URL.revokeObjectURL(Study.reviewUrl);
  Study.shadowUrl = null;
  Study.reviewUrl = null;
  $("#study").hidden = true;
  document.body.style.overflow = "";
  if (Study.raf) cancelAnimationFrame(Study.raf);
  Study.raf = null;
  audio.pause();
  audio.removeAttribute("src");
  audio.load();
  Study.lesson = null;
  const route = App.route;
  if (route === "library") renderLibrary();
  else if (route === "vocab") renderVocab();
  else if (route === "stats") renderStats();
  else if (route === "settings") renderSettings();
  else renderHome();
};

function usableVoice(lesson, wanted) {
  if (lesson.voicings[wanted]) return wanted;
  return Object.keys(lesson.voicings)[0] || "aria";
}
function currentAudio() {
  const v = Study.lesson.voicings[Study.voice];
  return v ? v.audio : "";
}
function applyVoice(key, keepPos = true) {
  if (!Study.lesson) return;
  Study.voice = key;
  const v = Study.lesson.voicings[key];
  const times = (v && v.times) || [];
  const wasPlaying = Study.playing;
  const oldIdx = Study.idx;
  Study.cues = Study.lesson.cues.map((cue, i) => ({
    ...cue,
    start: times[i] ? Number(times[i][0]) : 0,
    end: times[i] ? Number(times[i][1]) : 0,
  }));
  if (keepPos) {
    Study.idx = Math.min(oldIdx, Study.cues.length - 1);
    audio.src = currentAudio();
    audio.load();
    seekCue(Study.idx, false);
    if (wasPlaying) setTimeout(() => play(), 120);
  }
  P.settings.voice = key;
  saveState();
}

/* ---------------- 步骤 ---------------- */
function setStep(step) {
  Study.step = step;
  $$("#steps .step").forEach((btn) => btn.classList.toggle("active", Number(btn.dataset.step) === step));
  $("#shadowPanel").hidden = step !== 2;
  $("#dictationPanel").hidden = step !== 3;
  $("#reviewPanel").hidden = step !== 4;
  $("#cueList").classList.toggle("hidden", step === 3);
  $(".list-head").classList.toggle("hidden", step === 3);
  $("#btnLoop").classList.toggle("on", Study.loopCue);
  if (step === 2) renderShadowPanel();
  if (step === 3) renderDictationPanel();
  if (step === 4) renderReviewPanel();
  if (!Study.modeManual) {
    applyMode(step === 0 || step === 4 ? "continue" : "single");
  } else {
    applyMode(Study.mode);
  }
  applySub();
  syncNow(Study.idx, false);
  $("#nowBadge").textContent = ["盲听模式 · 字幕隐藏", "精听 · 逐句讲解", "跟读 · 录音对比", "听写 · 听音填空", "复盘 · 整段录音"][step];
  if (Study.lesson) {
    const pr = progressOf(Study.lesson.id);
    pr.step = step;
    saveState();
  }
}
$$("#steps .step").forEach((btn) => btn.addEventListener("click", () => {
  stopRecording(true);
  setStep(Number(btn.dataset.step));
}));

function applyMode(mode) {
  Study.mode = mode;
  $("#btnHold").textContent = mode === "single" ? "单句停" : "连播";
  $("#btnHold").classList.toggle("on", mode === "single");
}
function toggleMode() {
  Study.modeManual = true;
  applyMode(Study.mode === "single" ? "continue" : "single");
  hint(Study.mode === "single" ? "单句播放：播完停在句尾" : "连播：一句接一句");
}

/* ---------------- 字幕 ---------------- */
function subLabel(mode) {
  return { both: "双语", en: "仅英文", zh: "仅中文", hidden: "隐藏" }[mode] || "双语";
}
function applySub() {
  $("#btnSub").textContent = subLabel(Study.sub);
  const list = $("#cueList");
  list.classList.remove("hide-zh", "hide-en");
  if (Study.sub === "en") list.classList.add("hide-zh");
  if (Study.sub === "zh") list.classList.add("hide-en");
  const hold = Study.step === 0 || Study.step === 3;
  $("#nowEn").style.visibility = hold || Study.sub === "hidden" ? "hidden" : "";
  $("#nowEn").style.display = Study.sub === "zh" ? "none" : "";
  $("#nowZh").style.display = hold || Study.sub === "hidden" || Study.sub === "en" ? "none" : "";
  $("#nowNote").classList.toggle("show", Study.step !== 0 && Study.step !== 3 && Study.sub !== "hidden");
  const hideList = Study.step === 0 || Study.step === 3;
  list.classList.toggle("hidden", hideList);
  $(".list-head").classList.toggle("hidden", hideList);
}

/* ---------------- 字幕列表 ---------------- */
function buildCueList() {
  $("#cueList").innerHTML = Study.cues.map((cue, i) => `
    <div class="cue" data-idx="${i}">
      <div class="c-en">${wordSpans(cue.en)}</div>
      ${cue.zh ? `<div class="c-zh">${esc(cue.zh)}</div>` : ""}
      ${cue.note ? `<div class="c-note">${esc(cue.note)}</div>` : ""}
    </div>`).join("");
  $$("#cueList .cue").forEach((el) => el.addEventListener("click", (e) => {
    if (e.target.closest(".w")) return;
    seekCue(Number(el.dataset.idx), true);
  }));
  $("#cueCount").textContent = `${Study.cues.length} 句`;
}

function syncNow(index, scroll = true) {
  const cue = Study.cues[index];
  if (!cue) return;
  $("#nowEn").dataset.idx = index;
  $("#nowEn").innerHTML = wordSpans(cue.en);
  $("#nowZh").textContent = cue.zh || "";
  $("#nowNote").textContent = cue.note || "";
  $("#nowNote").classList.toggle("show", !!cue.note && Study.step !== 0 && Study.step !== 3 && Study.sub !== "hidden");
  $$("#cueList .cue").forEach((el, i) => el.classList.toggle("active", i === index));
  if (scroll) {
    const active = $("#cueList .cue.active");
    if (active) active.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }
  syncPanels();
  if (Study.lesson) progressOf(Study.lesson.id).lastCue = index;
}

function syncPanels() {
  const cue = Study.cues[Study.idx];
  if (!cue) return;
  const target = $("#shadowTarget");
  if (target) target.textContent = `当前句：${cue.en}`;
  const dt = $("#dictTarget");
  if (dt) dt.textContent = `第 ${Study.idx + 1} 句 / 共 ${Study.cues.length} 句 · 点播放听原句`;
  const rv = $("#reviewInfo");
  if (rv) rv.textContent = `整段跟读（最长 90 秒）· 原音 ${fmtDuration(Study.lesson ? Study.lesson.duration : 0)}`;
}

/* ---------------- 播放 ---------------- */
function play() {
  if (!Study.lesson) return;
  const cue = Study.cues[Study.idx];
  if (Study.mode === "single" && !Study.loopCue && cue && audio.currentTime >= cue.end - 0.05) {
    audio.currentTime = cue.start + 0.01;
  }
  const attempt = audio.play();
  if (attempt && attempt.catch) attempt.catch(() => toast("请再点一次播放（浏览器拦截了自动播放）"));
}
function pause() {
  audio.pause();
}
function seekCue(index, shouldPlay) {
  if (!Study.cues.length) return;
  const idx = Math.max(0, Math.min(Study.cues.length - 1, index));
  Study.idx = idx;
  const cue = Study.cues[idx];
  try { audio.currentTime = Math.max(0, cue.start + 0.01); } catch (e) { /* 元数据未加载时等待 */ }
  $("#seek").value = audio.currentTime || cue.start;
  $("#curTime").textContent = fmtTime(cue.start);
  syncNow(idx);
  if (shouldPlay) play();
  Study.lastTs = 0;
}
function cueAt(time) {
  let index = 0;
  for (let i = 0; i < Study.cues.length; i += 1) {
    if (time >= Study.cues[i].start - 0.02) index = i;
    if (time < Study.cues[i].end) break;
  }
  return index;
}
function hint(message) {
  $("#stHint").textContent = message;
  clearTimeout(Study.hintTimer);
  Study.hintTimer = setTimeout(() => {
    if ($("#stHint") && $("#stHint").textContent === message) $("#stHint").textContent = "";
  }, 2600);
}

$("#btnPlay").addEventListener("click", () => {
  if (Study.playing) pause(); else play();
});
$("#btnPrev").addEventListener("click", () => seekCue(Study.idx - 1, Study.playing));
$("#btnNext").addEventListener("click", () => seekCue(Study.idx + 1, Study.playing));
$("#btnHold").addEventListener("click", toggleMode);
$("#btnLoop").addEventListener("click", () => {
  Study.loopCue = !Study.loopCue;
  $("#btnLoop").classList.toggle("on", Study.loopCue);
  hint(Study.loopCue ? "循环本句已开启" : "循环本句已关闭");
});
$("#btnSpeed").addEventListener("click", () => {
  const list = [0.6, 0.75, 0.9, 1, 1.1, 1.25, 1.5];
  const next = list[(list.indexOf(Study.speed) + 1) % list.length] || 1;
  Study.speed = next;
  audio.playbackRate = next;
  P.settings.speed = next;
  saveState();
  $("#btnSpeed").textContent = `${next.toFixed(1)}x`;
});
$("#btnSub").addEventListener("click", () => {
  const order = ["both", "en", "zh", "hidden"];
  Study.sub = order[(order.indexOf(Study.sub) + 1) % order.length];
  P.settings.sub = Study.sub;
  saveState();
  applySub();
  toast(`字幕：${subLabel(Study.sub)}`);
});
$("#btnVoice").addEventListener("click", () => {
  showSheet(`
    <button class="close" onclick="closeSheet()">✕</button>
    <h3>选择原音音色</h3>
    <p class="muted" style="margin-bottom:12px">每套音色都有独立时间轴，切换后仍停在当前句。</p>
    <div class="actions" style="flex-direction:column">
      ${VOICES.map((v) => `<button class="btn ${v.key === Study.voice ? "primary" : ""}" data-voice="${v.key}" style="flex:auto">${v.name} · ${v.accent}${v.gender}｜${esc(v.desc)}</button>`).join("")}
    </div>`);
  $$("#sheet [data-voice]").forEach((btn) => btn.onclick = () => {
    closeSheet();
    if (btn.dataset.voice === Study.voice) return;
    applyVoice(btn.dataset.voice, true);
    updateVoiceButton();
    hint("已切换音色，当前句保持不变");
  });
});
function updateVoiceButton() {
  const v = VOICE_BY_KEY[Study.voice];
  $("#btnVoice").textContent = v ? `${v.name} · ${v.accent}` : Study.voice;
}

$("#study").addEventListener("click", (e) => {
  if (e.target.id === "studyBack") Study.close();
  if (e.target.id === "stStar" && Study.lesson) {
    const pr = progressOf(Study.lesson.id);
    pr.favorite = pr.favorite ? 0 : 1;
    saveState();
    $("#stStar").textContent = pr.favorite ? "★" : "☆";
    $("#stStar").classList.toggle("on", !!pr.favorite);
  }
});

const seekEl = $("#seek");
seekEl.addEventListener("input", () => {
  audio.currentTime = Math.max(0, Number(seekEl.value) || 0);
  $("#curTime").textContent = fmtTime(audio.currentTime);
  Study.idx = cueAt(audio.currentTime);
  syncNow(Study.idx, false);
  Study.lastTs = 0;
});
seekEl.addEventListener("change", () => {
  if (Study.playing) play();
  Study.lastTs = 0;
});

audio.addEventListener("play", () => {
  Study.playing = true;
  $("#btnPlay").textContent = "❚❚";
  $("#nowBadge").textContent = "正在播放";
  Study.lastTs = 0;
});
audio.addEventListener("pause", () => {
  Study.playing = false;
  $("#btnPlay").textContent = "▶";
  Study.lastTs = 0;
});
audio.addEventListener("loadedmetadata", () => {
  $("#durTime").textContent = fmtTime(audio.duration || (Study.lesson ? Study.lesson.duration : 0));
  $("#seek").max = String(audio.duration || 1);
  if (Study.lesson) {
    const cue = Study.cues[Study.idx];
    if (cue && (!audio.currentTime || audio.currentTime < cue.start)) {
      try { audio.currentTime = cue.start + 0.01; } catch (e) { /* noop */ }
    }
  }
});
audio.addEventListener("ended", () => {
  Study.playing = false;
  $("#btnPlay").textContent = "▶";
});

function loop(ts) {
  if (!Study.lesson || $("#study").hidden) { Study.raf = null; return; }
  if (Study.playing) {
    const t = audio.currentTime;
    seekEl.value = t;
    $("#curTime").textContent = fmtTime(t);
    trackStudyTime(ts);
    const cue = Study.cues[Study.idx];
    if (cue) {
      if (Study.loopCue) {
        if (t >= cue.end - 0.02) {
          audio.currentTime = cue.start + 0.01;
          if (!Study.playing) play();
        }
      } else if (Study.mode === "single") {
        if (t >= cue.end - 0.02) {
          audio.pause();
          audio.currentTime = Math.max(cue.start, cue.end - 0.02);
          hint("单句播放：已停在句尾，再按播放重听");
        }
      } else {
        const index = cueAt(t);
        if (index !== Study.idx) {
          Study.idx = index;
          syncNow(index);
        }
      }
    }
  }
  Study.raf = requestAnimationFrame(loop);
}

function trackStudyTime(ts) {
  if (!Study.lastTs) { Study.lastTs = ts; return; }
  const delta = (ts - Study.lastTs) / 1000;
  Study.lastTs = ts;
  if (delta <= 0 || delta > 1.5) return;
  Study.pending += delta;
  if (Study.pending >= 1) {
    const whole = Math.floor(Study.pending);
    Study.pending -= whole;
    addSeconds(whole);
    const pr = progressOf(Study.lesson.id);
    pr.listened = (pr.listened || 0) + whole;
    Study.saveTick += whole;
    if (Study.saveTick >= 5) {
      saveState();
      Study.saveTick = 0;
    }
  }
}