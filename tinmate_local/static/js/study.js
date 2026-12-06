/* 学习页：播放器、逐句循环、字幕联动、跟读评分、字幕编辑 */
const Study = {
  lesson: null,
  cues: [],
  idx: 0,
  playing: false,
  speed: 1,
  step: 0,
  loopCue: false,
  loopAll: false,
  loopCount: 2,
  loopGap: 1.2,
  ab: { a: null, b: null },
  subMode: "bilingual",
  repeats: 0,
  looping: false,
  sleepTimer: null,
  sleepMinutes: 0,
  sessionAcc: 0,
  lastTick: 0,
  lastCueSaved: -1,
  recorder: null,
  chunks: [],
  shadowing: false,
  restored: false,
  mode: "single",
  modeManual: false,
  holdTimer: null,
};

const audio = $("#audio");
const waveCanvas = $("#wave");

Study.open = async function (lessonId) {
  $("#study").hidden = false;
  document.body.style.overflow = "hidden";
  await Study.load(lessonId);
};

Study.reload = function () {
  if (Study.lesson) Study.load(Study.lesson.id);
};

Study.load = async function (lessonId, voice) {
  try {
    const saved = localStorage.getItem("xq_playmode");
    if (saved === "single" || saved === "continue") {
      Study.mode = saved;
      Study.modeManual = true;
    }
  } catch (e) { /* noop */ }
  const pref = voice || Study.voice || (App.state.settings && App.state.settings.voice) || "";
  const qs = pref ? `?voice=${encodeURIComponent(pref)}` : "";
  let data;
  try {
    data = await api.get(`/api/lesson/${lessonId}${qs}`);
  } catch (e) {
    toast(e.message);
    return;
  }
  Study.voice = data.lesson.voice || pref || "";
  const voiceSel = $("#studyVoice");
  if (voiceSel && data.lesson.voice_options) {
    voiceSel.innerHTML = data.lesson.voice_options
      .map((v) => `<option value="${v.key}">${v.name} · ${v.accent}${v.gender}</option>`)
      .join("");
    voiceSel.value = Study.voice;
  }
  Study.flushSession();
  Study.lesson = data.lesson;
  Study.cues = data.lesson.cues || [];
  Study.idx = 0;
  Study.repeats = 0;
  Study.looping = false;
  Study.ab = { a: null, b: null };
  Study.restored = false;
  Study.sessionAcc = 0;
  Study.lastTick = 0;
  Study.lastCueSaved = -1;
  Study.loopAll = false;
  Study.loopCue = false;
  Study.closing = false;
  Study.shadowBlobUrl = null;
  Study.dict = { mode: "blank", idx: 0, results: {}, started: false, rendered: false, startTs: 0, blanks: [] };
  Study.review = { blobUrl: null, result: null, rendered: false };
  Study.rec.mode = null;
  Study.rec.starting = false;
  Study.stopMeter();
  Study.resetRecUI();
  $("#dictPanel").hidden = true;
  $("#reviewPanel").hidden = true;
  $("#dictSummary").hidden = true;
  $("#dictFeedback").innerHTML = "";
  $("#reviewResult").innerHTML = "";
  $("#dictLine").innerHTML = "";
  $("#dictFullWrap").hidden = true;
  $("#dictFullInput").value = "";
  $("#dictFullInput").disabled = false;
  $("#dictNext").disabled = true;
  $("#dictSubmit").disabled = false;
  $("#dictRestart").hidden = true;
  $("#btnPlayMine").disabled = true;
  $("#rvPlayMine").disabled = true;
  $("#rvRecord").disabled = false;
  $("#rvLoop").classList.remove("on");
  $("#mine").removeAttribute("src");
  $$("#dictModes .chip-btn").forEach((btn) => btn.classList.toggle("on", btn.dataset.mode === "blank"));

  audio.src = data.audio_url;
  audio.playbackRate = Study.speed = Number(App.state.settings.default_speed || 1);
  audio.loop = false;

  const s = App.state.settings || {};
  Study.loopCount = Math.max(1, Number(s.loop_count || 2));
  Study.loopGap = Math.max(0, Number(s.loop_gap || 1.2));
  Study.subMode = s.subtitle_mode || "bilingual";

  $("#studyTitle").textContent = Study.lesson.title;
  $("#studyMeta").textContent = `${Study.lesson.series || "综合"} · ${Study.lesson.level || "入门"} · ${Study.cues.length} 句 · ${fmtDuration(Study.lesson.duration)}`;
  Study.updateBestLine();
  $("#studyStar").textContent = Study.lesson.favorite ? "★" : "☆";
  $("#studyStar").classList.toggle("on", !!Study.lesson.favorite);
  $("#btnSpeed").textContent = `${Study.speed.toFixed(1)}x`;
  Study.applyMode(Study.mode);
  $("#btnLoopCue").classList.toggle("on", false);
  $("#btnLoopAll").classList.toggle("on", false);
  $("#btnAB").classList.remove("on");
  $("#btnAB").textContent = "A-B";
  $("#loopHint").textContent = "";
  $("#shadowPanel").hidden = true;
  $("#shadowResult").innerHTML = "";
  $("#shadowTarget").textContent = "当前句：—";
  $("#cueCount").textContent = `${Study.cues.length} 句`;
  $("#infoIntro").textContent = Study.lesson.intro || "本课暂无简介。";
  const seen = new Set();
  const keywords = [];
  Study.cues.forEach((c) => (c.keywords || []).forEach((k) => {
    const key = String(k.word || "").toLowerCase();
    if (key && !seen.has(key)) { seen.add(key); keywords.push(k); }
  }));
  $("#infoKeywords").innerHTML = keywords.slice(0, 12)
    .map((k) => `<span class="kw" data-w="${escapeHtml(String(k.word || "").toLowerCase())}">${escapeHtml(k.word)}</span>`)
    .join("") || '<span class="muted small">本课暂无关键词</span>';
  $("#cueList").className = "cue-list";
  Study.applySubMode(Study.subMode);
  Study.setStep(1);

  Study.buildCueList();
  Study.resizeWave();
  Study.drawWave();
  $("#curTime").textContent = "0:00";
  $("#durTime").textContent = fmtTime(Study.lesson.duration || 0);
  $("#nowEn").textContent = "";
  $("#nowZh").textContent = "";
  $("#nowNote").textContent = "";
  $("#nowNote").classList.remove("show");
  $("#nowBadge").textContent = Study.cues.length ? "正在播放" : "本课暂无字幕";

  if (!Study.cues.length) {
    $("#nowEn").textContent = "这节课还没有字幕";
    $("#nowZh").textContent = "可用“编辑”导入字幕，或用离线识别自动生成。";
    $("#studyPct").textContent = "0%";
    return;
  }
  const startIdx = Math.min(Math.max(0, Number(Study.lesson.last_cue) || 0), Study.cues.length - 1);
  Study.idx = startIdx;
  audio.currentTime = Study.cues[startIdx].start;
  Study.syncNow(startIdx, false);
  Study.updateProgress();
  // 元数据加载后再次校准
  audio.onloadedmetadata = () => {
    $("#durTime").textContent = fmtTime(audio.duration || Study.lesson.duration || 0);
    if (!Study.restored) {
      Study.restored = true;
      audio.currentTime = Study.cues[Study.idx].start;
    }
  };
  if (Study.lesson.transcript_status === "pending" && App.state.asr && App.state.asr.available) {
    setTimeout(() => Pages.offerGenerate(Study.lesson.id, Study.lesson.title), 400);
  }
};

Study.close = function () {
  Study.pause();
  Study.flushSession();
  Study.closing = true;
  Study.stopRecording();
  Study.resetRecUI();
  $("#countdown").hidden = true;
  const mine = $("#mine");
  try { mine.pause(); } catch (e) {}
  if (Study.shadowBlobUrl) URL.revokeObjectURL(Study.shadowBlobUrl);
  if (Study.review.blobUrl) URL.revokeObjectURL(Study.review.blobUrl);
  Study.shadowBlobUrl = null;
  Study.review.blobUrl = null;
  mine.removeAttribute("src");
  $("#study").hidden = true;
  document.body.style.overflow = "";
  Study.lesson = null;
  audio.removeAttribute("src");
  audio.load();
  if (App.state.route === "home") Pages.renderHome();
  if (App.state.route === "library") Pages.renderLibrary();
};

/* ---------- 字幕列表 ---------- */
Study.buildCueList = function () {
  $("#cueList").innerHTML = Study.cues.map((cue, i) => `
    <div class="cue" data-idx="${i}">
      ${cue.starred ? '<span class="c-star">★</span>' : ""}
      <div class="c-en">${Study.wordSpans(cue.en)}</div>
      ${cue.zh ? `<div class="c-zh">${escapeHtml(cue.zh)}</div>` : ""}
    </div>`).join("");
  $("#cueList").querySelectorAll(".cue").forEach((el) => {
    el.addEventListener("click", (e) => {
      if (e.target.closest(".w, .kw")) return;
      Study.seekCue(Number(el.dataset.idx), true);
    });
  });
};

Study.wordSpans = function (text) {
  if (!text) return "";
  return String(text).split(/(\s+)/).map((part) => {
    if (/^\s+$/.test(part) || part === "") return part;
    const clean = part.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, "");
    if (!clean) return escapeHtml(part);
    return `<span class="w" data-w="${escapeHtml(clean.toLowerCase())}">${escapeHtml(part)}</span>`;
  }).join("");
};

Study.applySubMode = function (mode) {
  Study.subMode = mode;
  const label = { bilingual: "双语", en: "仅英文", zh: "仅中文", hidden: "隐藏" }[mode] || "双语";
  $("#btnSub").textContent = label;
  const list = $("#cueList");
  list.className = "cue-list";
  if (mode === "en") list.classList.add("hide-zh");
  if (mode === "zh") list.classList.add("hide-en");
  if (mode === "hidden") list.classList.add("hidden");
  const showEn = mode === "bilingual" || mode === "en";
  const showZh = mode === "bilingual" || mode === "zh";
  $("#nowEn").style.display = showEn || Study.step === 0 ? "" : "none";
  $("#nowZh").style.display = showZh || Study.step === 0 ? "" : "none";
  if (mode === "hidden" || Study.step === 0) {
    $("#nowEn").style.display = "none";
    $("#nowZh").style.display = "none";
  }
};

Study.cycleSubMode = function () {
  const modes = ["bilingual", "en", "zh", "hidden"];
  const next = modes[(modes.indexOf(Study.subMode) + 1) % modes.length];
  Study.applySubMode(next);
  toast(`字幕：${$("#btnSub").textContent}`);
};

/* ---------- 步骤 ---------- */
Study.setStep = function (step) {
  const prev = Study.step;
  Study.step = step;
  $$("#steps .step").forEach((btn) => {
    const value = Number(btn.dataset.step);
    btn.classList.toggle("active", value === step);
    btn.classList.remove("done");
  });
  $(".study-body").classList.toggle("dict-mode", step === 3);
  $("#shadowPanel").hidden = step !== 2;
  $("#dictPanel").hidden = step !== 3;
  $("#reviewPanel").hidden = step !== 4;
  $("#shadowTarget").textContent = Study.cues[Study.idx] ? `当前句：${Study.cues[Study.idx].en}` : "当前句：—";
  if (step === 0) {
    Study.applySubMode("hidden");
    $("#nowBadge").textContent = "盲听模式 · 字幕已隐藏";
    $("#nowNote").classList.remove("show");
  } else if (step === 3) {
    Study.applySubMode("bilingual");
    $("#cueList").classList.add("hidden");
    $("#nowBadge").textContent = "听写模式 · 字幕已隐藏";
    $("#nowEn").textContent = "听写进行中";
    $("#nowZh").textContent = "字幕已隐藏，根据听到的句子填写下方空缺";
    $("#nowNote").classList.remove("show");
    Study.enterDictation();
  } else if (step === 4) {
    if (prev === 3) Study.syncNow(Study.idx, false);
    Study.applySubMode("bilingual");
    $("#nowBadge").textContent = "复盘模式 · 整段录音";
    $("#nowNote").classList.remove("show");
    Study.enterReview();
  } else {
    if (prev === 3) Study.syncNow(Study.idx, false);
    Study.applySubMode(Study.subMode === "hidden" ? "bilingual" : Study.subMode);
    $("#nowBadge").textContent = step === 2 ? "跟读模式 · 录音对比" : "正在播放";
  }
  Study.postProgress({ step });
  if (!Study.modeManual) Study.applyMode(step === 0 || step === 4 ? "continue" : "single");
  else Study.applyMode(Study.mode);
  Study.holdNote();
};

Study.applyMode = function (mode, manual) {
  Study.mode = mode === "continue" ? "continue" : "single";
  if (manual) {
    Study.modeManual = true;
    try { localStorage.setItem("xq_playmode", Study.mode); } catch (e) { /* noop */ }
  }
  const btn = $("#btnHold");
  if (!btn) return;
  btn.textContent = Study.mode === "single" ? "单句停" : "连播";
  btn.classList.toggle("on", Study.mode === "single");
  btn.title = Study.mode === "single"
    ? "单句播放：这一句播完自动暂停，再按播放重听这句"
    : "连播：一直播放到课程结束";
};

Study.toggleMode = function () {
  Study.applyMode(Study.mode === "single" ? "continue" : "single", true);
  $("#loopHint").textContent = Study.mode === "single" ? "单句播放：播完自动暂停" : "连播模式：播到课程结束";
  clearTimeout(Study.holdTimer);
  Study.holdTimer = setTimeout(() => {
    const text = $("#loopHint").textContent;
    if (text.startsWith("单句播放") || text.startsWith("连播")) $("#loopHint").textContent = "";
  }, 2200);
};

Study.holdNote = function () {
  if (!Study.mode || Study.mode !== "single") return;
  const btn = $("#btnHold");
  if (btn) btn.title = "单句播放：这一句播完自动暂停，再按播放重听这句";
};

/* ---------- 波形 ---------- */
Study.resizeWave = function () {
  const dpr = window.devicePixelRatio || 1;
  const box = $("#waveBox");
  waveCanvas.width = Math.max(1, box.clientWidth * dpr);
  waveCanvas.height = 96 * dpr;
  waveCanvas.style.width = "100%";
  waveCanvas.style.height = "96px";
  Study._dpr = dpr;
};

Study.drawWave = function () {
  if (!Study.lesson) return;
  if (!waveCanvas.width || waveCanvas.width < 2) Study.resizeWave();
  const ctx = waveCanvas.getContext("2d");
  const dpr = Study._dpr || 1;
  const w = waveCanvas.width;
  const h = waveCanvas.height;
  ctx.clearRect(0, 0, w, h);
  const peaks = Study.lesson.peaks && Study.lesson.peaks.length ? Study.lesson.peaks : new Array(180).fill(0.02);
  const barW = Math.max(2, Math.floor(w / peaks.length));
  const gap = Math.max(1, Math.floor(barW / 3));
  const mid = h * 0.52;
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--line").trim() || "#ddd";
  peaks.forEach((p, i) => {
    const x = i * barW;
    const bh = Math.max(2, p * (h * 0.8));
    ctx.fillRect(x + gap / 2, mid - bh / 2, Math.max(1, barW - gap), bh);
  });
};

Study.updateCursor = function (t) {
  if (!Study.lesson) return;
  const ratio = Math.min(1, Math.max(0, t / Math.max(1, Study.lesson.duration || audio.duration || 1)));
  $("#waveCursor").style.left = `${ratio * 100}%`;
  $("#curTime").textContent = fmtTime(t);
};

/* ---------- 字幕同步 ---------- */
Study.cueAt = function (t) {
  for (let i = 0; i < Study.cues.length; i += 1) {
    const c = Study.cues[i];
    if (t >= c.start - 0.05 && t < c.end + 0.12) return i;
  }
  // 落在句子间隙时，归到前一句
  for (let i = Study.cues.length - 1; i >= 0; i -= 1) {
    if (t >= Study.cues[i].start) return i;
  }
  return 0;
};

Study.syncNow = function (index, scroll = true) {
  const cue = Study.cues[index];
  if (!cue) return;
  Study.idx = index;
  $("#nowEn").textContent = cue.en || "";
  $("#nowZh").textContent = cue.zh || "";
  $("#nowEn").innerHTML = Study.wordSpans(cue.en);
  $("#nowZh").innerHTML = escapeHtml(cue.zh || "");
  const note = cue.note || "";
  const kws = (cue.keywords || []).map((k) => `<span class="kw" data-w="${escapeHtml(k.word)}">${escapeHtml(k.word)}</span>`).join(" ");
  $("#nowNote").innerHTML = `${escapeHtml(note)}${kws ? `<div class="kw-row">${kws}</div>` : ""}`;
  $("#nowNote").classList.toggle("show", !!note && Study.step !== 0 && Study.step !== 3);
  if (Study.step === 0) {
    $("#nowEn").style.display = "none";
    $("#nowZh").style.display = "none";
  } else {
    Study.applySubMode(Study.subMode);
  }
  $$("#cueList .cue").forEach((el, i) => el.classList.toggle("active", i === index));
  if (scroll) {
    const active = $("#cueList .cue.active");
    if (active) active.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  $("#shadowTarget").textContent = `当前句：${cue.en}`;
  $("#studyPct").textContent = `${Math.round(((index + 1) / Study.cues.length) * 100)}%`;
  if (index !== Study.lastCueSaved) {
    Study.lastCueSaved = index;
    Study.postProgress({ last_cue: index });
  }
};

Study.updateProgress = function () {
  if (!Study.cues.length) return;
  $("#studyPct").textContent = `${Math.round(((Study.idx + 1) / Study.cues.length) * 100)}%`;
};

/* ---------- 播放 ---------- */
Study.play = function () {
  if (!Study.lesson) return;
  if (Study.cues.length && audio.currentTime < Study.cues[Study.idx].start - 0.1) {
    audio.currentTime = Study.cues[Study.idx].start;
  }
  if (Study.mode === "single" && Study.cues.length) {
    const cue = Study.cues[Study.idx];
    if (cue && audio.currentTime >= cue.end - 0.05) audio.currentTime = cue.start + 0.01;
  }
  audio.play().then(() => {
    Study.playing = true;
    $("#btnPlay").textContent = "⏸";
    Study.lastTick = performance.now();
    Study.tick();
  }).catch((e) => toast(`无法播放：${e.message}`));
};

Study.pause = function () {
  audio.pause();
  Study.playing = false;
  $("#btnPlay").textContent = "▶";
  Study.flushSession();
};

Study.toggle = function () {
  if (Study.playing) Study.pause();
  else Study.play();
};

Study.seek = function (t) {
  audio.currentTime = Math.max(0, Math.min(t, audio.duration || Study.lesson.duration || t));
  Study.updateCursor(audio.currentTime);
  if (Study.step !== 3) Study.syncNow(Study.cueAt(audio.currentTime), false);
};

Study.seekCue = function (index, play) {
  if (!Study.cues.length) return;
  Study.idx = Math.max(0, Math.min(index, Study.cues.length - 1));
  Study.repeats = 0;
  Study.looping = false;
  audio.currentTime = Study.cues[Study.idx].start + 0.01;
  Study.syncNow(Study.idx);
  Study.updateCursor(audio.currentTime);
  if (play && !Study.playing) Study.play();
};

Study.nextCue = function () { Study.seekCue(Study.idx + 1, true); };
Study.prevCue = function () { Study.seekCue(Study.idx - 1, true); };

Study.tick = function () {
  if (!Study.lesson) return;
  const now = performance.now();
  if (Study.playing) {
    const delta = (now - Study.lastTick) / 1000;
    Study.lastTick = now;
    if (delta > 0 && delta < 2) Study.sessionAcc += delta;
    if (Study.sessionAcc >= 15) Study.flushSession();
  }
  Study.updateCursor(audio.currentTime);
  Study.checkHold();
  const idx = Study.cueAt(audio.currentTime);
  if (idx !== Study.idx && !Study.looping && Study.step !== 3) Study.syncNow(idx);
  Study.checkLoop();
  if (Study.playing) requestAnimationFrame(Study.tick);
};

Study.checkHold = function () {
  if (!Study.playing || Study.mode !== "single") return;
  if (Study.loopCue || Study.loopAll) return;
  if (Study.ab.a != null && Study.ab.b != null) return;
  const cue = Study.cues[Study.idx];
  if (!cue) return;
  if (audio.currentTime >= cue.end - 0.02) {
    audio.pause();
    audio.currentTime = Math.max(cue.start, cue.end - 0.02);
    Study.syncNow(Study.idx);
    $("#loopHint").textContent = "单句播放：已停在句尾，再按播放重听";
    clearTimeout(Study.holdTimer);
    Study.holdTimer = setTimeout(() => {
      if ($("#loopHint").textContent.startsWith("单句播放")) $("#loopHint").textContent = "";
    }, 2600);
  }
};

Study.checkLoop = function () {
  if (!Study.playing || Study.step === 3) return;
  const t = audio.currentTime;
  // A-B 循环
  if (Study.ab.a != null && Study.ab.b != null && t >= Study.ab.b - 0.02) {
    audio.currentTime = Study.ab.a;
    return;
  }
  // 单句循环
  if (Study.loopCue && !Study.looping && Study.cues.length) {
    const cue = Study.cues[Study.idx];
    if (cue && t >= cue.end - 0.02) {
      Study.looping = true;
      if (Study.repeats + 1 < Study.loopCount) {
        Study.repeats += 1;
        $("#loopHint").textContent = `单句循环 ${Study.repeats + 1}/${Study.loopCount}`;
        audio.pause();
        setTimeout(() => {
          Study.looping = false;
          if (!Study.loopCue || !Study.playing) return;
          audio.currentTime = cue.start + 0.01;
          Study.play();
          $("#loopHint").textContent = `单句循环 ${Study.repeats + 1}/${Study.loopCount}`;
        }, Study.loopGap * 1000);
      } else {
        Study.repeats = 0;
        Study.looping = false;
        $("#loopHint").textContent = "";
        Study.seekCue(Study.idx + 1, true);
      }
    }
  }
};

Study.toggleLoopCue = function () {
  Study.loopCue = !Study.loopCue;
  Study.repeats = 0;
  $("#btnLoopCue").classList.toggle("on", Study.loopCue);
  $("#loopHint").textContent = Study.loopCue ? `单句循环 ${Study.loopCount} 次` : "";
  if (Study.loopCue) Study.setStep(1);
};

Study.toggleLoopAll = function (force) {
  Study.loopAll = typeof force === "boolean" ? force : !Study.loopAll;
  $("#btnLoopAll").classList.toggle("on", Study.loopAll);
  $("#rvLoop").classList.toggle("on", Study.loopAll);
  audio.loop = false;
  if (Study.loopAll) $("#loopHint").textContent = "整课循环";
  else if (!Study.loopCue) $("#loopHint").textContent = "";
};

Study.toggleAB = function () {
  const t = audio.currentTime;
  if (Study.ab.a == null) {
    Study.ab = { a: t, b: null };
    $("#btnAB").classList.add("on");
    $("#btnAB").textContent = `A ${fmtTime(t)}`;
    toast(`A 点已设：${fmtTime(t)}，再点一次设 B 点`);
  } else if (Study.ab.b == null) {
    if (t <= Study.ab.a + 0.5) return toast("B 点需要晚于 A 点");
    Study.ab.b = t;
    $("#btnAB").textContent = `A-B ${fmtTime(Study.ab.a)}-${fmtTime(t)}`;
    toast("A-B 循环已开启，再点一次关闭");
  } else {
    Study.ab = { a: null, b: null };
    $("#btnAB").classList.remove("on");
    $("#btnAB").textContent = "A-B";
    toast("已关闭 A-B 循环");
  }
};

Study.cycleSpeed = function () {
  const speeds = [0.6, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75];
  const i = speeds.indexOf(Number(Study.speed));
  Study.speed = speeds[(i + 1) % speeds.length];
  audio.playbackRate = Study.speed;
  $("#btnSpeed").textContent = `${Study.speed.toFixed(2).replace(/0$/, "")}x`;
};

Study.cycleSleep = function () {
  const values = [0, 15, 30, 60];
  const i = (values.indexOf(Study.sleepMinutes) + 1) % values.length;
  Study.sleepMinutes = values[i];
  clearTimeout(Study.sleepTimer);
  $("#btnSleep").classList.toggle("on", Study.sleepMinutes > 0);
  $("#btnSleep").textContent = Study.sleepMinutes ? `⏱ ${Study.sleepMinutes} 分` : "⏱ 定时";
  if (Study.sleepMinutes) {
    Study.sleepTimer = setTimeout(() => {
      Study.pause();
      toast("定时结束，已暂停播放");
      Study.sleepMinutes = 0;
      $("#btnSleep").textContent = "⏱ 定时";
      $("#btnSleep").classList.remove("on");
    }, Study.sleepMinutes * 60000);
    toast(`将在 ${Study.sleepMinutes} 分钟后自动暂停`);
  }
};

/* ---------- 进度上报 ---------- */
Study.postProgress = function (payload) {
  if (!Study.lesson) return;
  api.post(`/api/lesson/${Study.lesson.id}/progress`, payload).catch(() => {});
};

Study.flushSession = function () {
  if (!Study.lesson || Study.sessionAcc < 1) { Study.sessionAcc = 0; return; }
  const seconds = Math.round(Study.sessionAcc);
  Study.sessionAcc = 0;
  // /progress 接口会同时累计时长并写入学习记录，避免重复计数
  Study.postProgress({ listened_add: seconds });
};

Study.markComplete = async function (ping, silent) {
  Study.postProgress({ completed: true, step: 4 });
  if (!silent) {
    toast("本课已完成");
    Study.setStep(4);
  }
};

/* ---------- 收藏 ---------------- */
Study.toggleStar = function () {
  if (!Study.lesson) return;
  const fav = Study.lesson.favorite ? 0 : 1;
  Study.lesson.favorite = fav;
  $("#studyStar").textContent = fav ? "★" : "☆";
  $("#studyStar").classList.toggle("on", !!fav);
  api.post(`/api/lesson/${Study.lesson.id}/meta`, { favorite: fav }).catch(() => {});
};

/* ---------- 单词弹窗 ---------- */
let wordPopEl = null;
function closeWordPop() {
  if (wordPopEl) { wordPopEl.remove(); wordPopEl = null; }
}
document.addEventListener("click", (e) => {
  const w = e.target.closest(".w, .kw");
  if (w) {
    e.stopPropagation();
    Study.showWord(w.dataset.w, e.clientX, e.clientY);
    return;
  }
  if (!e.target.closest(".word-pop")) closeWordPop();
});
window.addEventListener("scroll", closeWordPop, true);

Study.showWord = async function (word, x, y) {
  closeWordPop();
  const cue = Study.cues[Study.idx] || {};
  const pop = document.createElement("div");
  pop.className = "word-pop";
  pop.style.left = `${Math.min(window.innerWidth - 320, Math.max(12, x - 150))}px`;
  pop.style.top = `${Math.min(window.innerHeight - 220, y + 14)}px`;
  pop.innerHTML = `<h3>${escapeHtml(word)}</h3><div class="wp-ph">查询中…</div>`;
  document.body.appendChild(pop);
  wordPopEl = pop;
  let entry;
  try {
    entry = await api.get(`/api/dict/${encodeURIComponent(word)}`);
  } catch (e) {
    pop.innerHTML = `<h3>${escapeHtml(word)}</h3><div class="wp-mean">本地词典查询失败</div>`;
    return;
  }
  pop.innerHTML = `
    <h3>${escapeHtml(word)}</h3>
    <div class="wp-ph">${escapeHtml(entry.phonetic || "")} ${entry.pos ? "· " + escapeHtml(entry.pos) : ""}</div>
    <div class="wp-mean">${entry.found ? escapeHtml(entry.meaning) : "本地词典暂未收录，可先加入生词本再手动补释义。"}</div>
    <div class="wp-actions">
      <button class="btn ghost" id="wpSpeak">🔊 朗读</button>
      <button class="btn primary" id="wpAdd">加入生词本</button>
    </div>`;
  $("#wpSpeak").onclick = (ev) => {
    ev.stopPropagation();
    try {
      const u = new SpeechSynthesisUtterance(word);
      u.lang = "en-US";
      u.rate = 0.9;
      speechSynthesis.cancel();
      speechSynthesis.speak(u);
    } catch (e) { toast("系统朗读不可用"); }
  };
  $("#wpAdd").onclick = async (ev) => {
    ev.stopPropagation();
    try {
      await api.post("/api/vocab", {
        word,
        phonetic: entry.phonetic || "",
        pos: entry.pos || "",
        meaning: entry.meaning || "",
        sentence: cue.en || "",
        lesson_id: Study.lesson ? Study.lesson.id : "",
        lesson_title: Study.lesson ? Study.lesson.title : "",
      });
      toast(`已加入生词本：${word}`);
      closeWordPop();
    } catch (e) { toast(e.message); }
  };
};

/* ---------- 录音引擎（跟读 / 整段复盘共用） ---------- */
Study.rec = {
  stream: null, recorder: null, chunks: [], mode: null, timer: null, raf: null,
  ctx: null, analyser: null, startedAt: 0, max: 15, blobUrl: null, starting: false,
};

Study.canRecord = function () {
  if (!App.state.asr || !App.state.asr.available) {
    toast("未安装离线识别模型，无法评分");
    return false;
  }
  return true;
};

Study.countdownThen = function (callback) {
  const overlay = $("#countdown");
  const num = $("#countdownNum");
  let n = 3;
  overlay.hidden = false;
  num.textContent = "3";
  const timer = setInterval(() => {
    n -= 1;
    if (n <= 0) {
      clearInterval(timer);
      num.textContent = "GO";
      setTimeout(() => { overlay.hidden = true; callback(); }, 320);
    } else {
      num.textContent = n;
      num.style.animation = "none";
      void num.offsetWidth;
      num.style.animation = "";
    }
  }, 800);
};

Study.startRecording = async function (mode) {
  if (Study.rec.mode) return;
  if (!Study.canRecord()) return;
  const cue = Study.cues[Study.idx];
  if (mode === "sentence" && !cue) return toast("当前没有可跟读的句子");
  Study.pause();
  Study.rec.starting = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const options = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? { mimeType: "audio/webm;codecs=opus" } : {};
    const recorder = new MediaRecorder(stream, options);
    Study.rec.stream = stream;
    Study.rec.recorder = recorder;
    Study.rec.chunks = [];
    Study.rec.mode = mode;
    Study.rec.max = mode === "review" ? 90 : 15;
    recorder.ondataavailable = (e) => { if (e.data.size) Study.rec.chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      Study.stopMeter();
      const elapsed = Math.max(0, (Date.now() - Study.rec.startedAt) / 1000);
      const blob = new Blob(Study.rec.chunks, { type: "audio/webm" });
      const finishedMode = Study.rec.mode;
      Study.rec.mode = null;
      Study.rec.starting = false;
      Study.onRecordingDone(blob, finishedMode, elapsed);
    };
    $("#countdownNum").textContent = "3";
    Study.countdownThen(() => {
      if (!Study.rec.starting || Study.rec.recorder !== recorder) return;
      try {
        recorder.start();
      } catch (e) {
        toast(`无法开始录音：${e.message}`);
        Study.resetRecUI();
        return;
      }
      Study.rec.starting = false;
      Study.rec.startedAt = Date.now();
      Study.startMeter(mode);
      Study.setRecUI(mode, true);
    });
  } catch (e) {
    Study.rec.starting = false;
    toast(`无法使用麦克风：${e.message}`);
  }
};

Study.stopRecording = function () {
  if (Study.rec.starting) {
    // 倒计时阶段取消：直接释放麦克风
    Study.rec.starting = false;
    $("#countdown").hidden = true;
    if (Study.rec.stream) Study.rec.stream.getTracks().forEach((t) => t.stop());
    Study.rec.mode = null;
    Study.rec.recorder = null;
    Study.resetRecUI();
    return;
  }
  if (Study.rec.recorder && Study.rec.recorder.state === "recording") {
    try { Study.rec.recorder.stop(); } catch (e) {}
  }
};

Study.startMeter = function (mode) {
  Study.stopMeter();
  const canvas = mode === "review" ? $("#reviewWave") : $("#shadowWave");
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const source = ctx.createMediaStreamSource(Study.rec.stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.connect(analyser);
  Study.rec.ctx = ctx;
  Study.rec.analyser = analyser;
  const buf = new Uint8Array(analyser.fftSize);
  const draw = () => {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || 300;
    const h = 46;
    if (canvas.width !== Math.floor(w * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    analyser.getByteTimeDomainData(buf);
    const barW = 4;
    const count = Math.floor(w / barW);
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#dd6430";
    g.fillStyle = accent;
    for (let i = 0; i < count; i += 1) {
      const v = buf[Math.floor(i * buf.length / count)] / 128 - 1;
      const bh = Math.max(2, Math.abs(v) * h * 0.9);
      g.fillRect(i * barW, (h - bh) / 2, barW - 1, bh);
    }
    Study.rec.raf = requestAnimationFrame(draw);
  };
  draw();
  const timerEl = mode === "review" ? $("#reviewTimer") : $("#shadowTimer");
  timerEl.classList.add("recording");
  Study.rec.timer = setInterval(() => {
    const elapsed = (Date.now() - Study.rec.startedAt) / 1000;
    timerEl.textContent = `${fmtTime(elapsed)} / ${fmtTime(Study.rec.max)}`;
    if (elapsed >= Study.rec.max) Study.stopRecording();
  }, 200);
};

Study.stopMeter = function () {
  if (Study.rec.raf) cancelAnimationFrame(Study.rec.raf);
  if (Study.rec.timer) clearInterval(Study.rec.timer);
  if (Study.rec.ctx) { try { Study.rec.ctx.close(); } catch (e) {} }
  Study.rec.raf = null;
  Study.rec.timer = null;
  Study.rec.ctx = null;
  Study.rec.analyser = null;
  $$(".rec-timer").forEach((el) => el.classList.remove("recording"));
};

Study.setRecUI = function (mode, recording) {
  if (mode === "review") {
    $("#rvRecord").textContent = recording ? "■ 停止并评分" : "● 开始整段录音";
    $("#rvRecord").classList.toggle("recording", recording);
    $("#rvRecord").disabled = false;
  } else {
    $("#btnRecord").textContent = recording ? "■ 停止并评分" : "● 重新录音";
    $("#btnRecord").classList.toggle("recording", recording);
    $("#btnRecord").disabled = false;
  }
};

Study.resetRecUI = function () {
  Study.rec.mode = null;
  Study.rec.starting = false;
  $("#countdown").hidden = true;
  $("#btnRecord").textContent = "● 开始录音";
  $("#btnRecord").classList.remove("recording");
  $("#rvRecord").textContent = "● 开始整段录音";
  $("#rvRecord").classList.remove("recording");
  $("#shadowTimer").textContent = "待录音 · 上限 15 秒";
  $("#reviewTimer").textContent = "待录音 · 上限 90 秒";
};

Study.onRecordingDone = function (blob, mode, elapsed) {
  Study.resetRecUI();
  if (elapsed) {
    const timerEl = mode === "review" ? $("#reviewTimer") : $("#shadowTimer");
    timerEl.textContent = `已录制 ${fmtTime(elapsed)}`;
  }
  if (!Study.lesson || Study.closing) return;
  const url = URL.createObjectURL(blob);
  if (mode === "review") {
    if (Study.review.blobUrl) URL.revokeObjectURL(Study.review.blobUrl);
    Study.review.blobUrl = url;
    $("#mine").src = url;
    $("#rvPlayMine").disabled = false;
  } else {
    if (Study.shadowBlobUrl) URL.revokeObjectURL(Study.shadowBlobUrl);
    Study.shadowBlobUrl = url;
    $("#mine").src = url;
    $("#btnPlayMine").disabled = false;
  }
  if (mode === "review") Study.submitReview(blob);
  else Study.submitShadow(blob);
};

Study.toggleMine = function () {
  const mine = $("#mine");
  if (!mine.src) return toast("还没有录音");
  if (mine.paused) {
    if (mine.ended) mine.currentTime = 0;
    mine.play().catch((e) => toast(`无法播放录音：${e.message}`));
  } else {
    mine.pause();
  }
};

/* ---------- 跟读评分 ---------- */
Study.submitShadow = async function (blob) {
  const cue = Study.cues[Study.idx];
  if (!cue) return;
  $("#shadowResult").innerHTML = `<div class="muted small">正在本地识别与评分…</div>`;
  const form = new FormData();
  form.append("audio", blob, "rec.webm");
  form.append("target", cue.en);
  form.append("lesson_id", Study.lesson.id);
  form.append("cue_id", cue.id || "");
  form.append("mode", "sentence");
  try {
    const res = await api.upload("/api/shadow", form);
    if (!res.ok) throw new Error(res.error || "评分失败");
    const words = (res.word_feedback || [])
      .map((w) => `<span class="wb-${w.status === "ok" ? "ok" : w.status === "wrong" ? "wrong" : "miss"}" title="识别信心 ${w.conf ?? 0}">${escapeHtml(w.w)}</span>`)
      .join(" ");
    Study.lesson.best_shadow = Math.max(Study.lesson.best_shadow || 0, res.best || 0);
    Study.updateBestLine();
    $("#shadowResult").innerHTML = `
      <div class="score-hero">
        <div class="score-num">${res.score}<small>分 · 历史最佳 ${Math.round(res.best || res.score)}</small></div>
        <div class="score-bars">
          ${Study.sbar("准确度", res.accuracy)}
          ${Study.sbar("流利度", res.fluency)}
          ${Study.sbar("完整度", res.completeness)}
        </div>
      </div>
      ${words ? `<div class="heard">词级反馈：<b>${words}</b></div>` : ""}
      <div class="heard">识别结果：<b>${escapeHtml(res.heard || "（未识别到语音）")}</b></div>
      <div class="heard">平均发音信心 <b>${res.avg_conf ?? 0}%</b> · 停顿 ${res.pauses ?? 0} 次 · 语速 ${res.rate} 词/秒</div>
      ${(res.tips || []).map((t) => `<div class="tip-line">· ${escapeHtml(t)}</div>`).join("")}`;
    Study.postProgress({ step: 2 });
  } catch (e) {
    $("#shadowResult").innerHTML = `<div class="tip-line">评分失败：${escapeHtml(e.message)}</div>`;
  }
};

Study.sbar = function (label, value) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return `<div class="sbar"><span>${label}</span><div class="track"><i style="width:${v}%"></i></div><span>${v}</span></div>`;
};

/* ---------- 听写 ---------- */
Study.dict = { mode: "blank", idx: 0, results: {}, started: false, rendered: false, startTs: 0, blanks: [] };

Study.enterDictation = function () {
  if (!Study.cues.length) {
    $("#dictLine").textContent = "本课暂无字幕，无法听写。";
    $("#dictPlay").disabled = true;
    $("#dictSubmit").disabled = true;
    return;
  }
  $("#dictPlay").disabled = false;
  $("#dictSubmit").disabled = false;
  if (!Study.dict.started) {
    Study.dict.started = true;
    Study.dict.idx = 0;
    Study.dict.results = {};
    Study.dict.rendered = false;
  }
  if (!Study.dict.rendered) Study.renderDictation();
};

Study.pickBlanks = function (cue) {
  const words = (cue.keywords || []).map((k) => String(k.word || "").toLowerCase()).filter((w) => {
    return w && new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(cue.en);
  });
  if (words.length) return words.slice(0, 2);
  const tokens = String(cue.en).replace(/[^A-Za-z ]/g, " ").split(/\s+/).filter(Boolean);
  tokens.sort((a, b) => b.length - a.length);
  return tokens.slice(0, 1).map((w) => w.toLowerCase());
};

Study.renderDictation = function () {
  const cue = Study.cues[Study.dict.idx];
  if (!cue) return;
  Study.dict.rendered = true;
  Study.dict.blanks = Study.dict.mode === "blank" ? Study.pickBlanks(cue) : [];
  Study.dict.startTs = Date.now();
  $("#dictIndex").textContent = `第 ${Study.dict.idx + 1} / ${Study.cues.length} 句`;
  const done = Object.values(Study.dict.results);
  const avg = done.length ? Math.round(done.reduce((a, b) => a + b, 0) / done.length) : 0;
  $("#dictScore").textContent = `已完成 ${done.length} 句 · 平均 ${avg} 分`;
  $("#dictFeedback").innerHTML = "";
  $("#dictSummary").hidden = true;
  $("#dictSubmit").disabled = false;
  $("#dictNext").disabled = true;
  $("#dictRestart").hidden = true;
  $("#dictFullInput").value = "";
  $("#dictFullInput").disabled = false;
  $("#dictFullInput").classList.remove("ok", "wrong");
  $("#dictHint").textContent = Study.dict.mode === "blank"
    ? "先点播放，听到空出的词再填写"
    : "先点播放，然后把整句写下来，拼写接近算半分";
  if (Study.dict.mode === "full") {
    $("#dictLine").innerHTML = `<span class="muted" style="font-family:var(--sans);font-size:14px">听写模式：整句输入，提交后显示逐词批改</span>`;
    $("#dictFullWrap").hidden = false;
    $("#dictFullInput").focus();
  } else {
    $("#dictFullWrap").hidden = true;
    $("#dictLine").innerHTML = Study.buildBlankLine(cue);
    const first = $("#dictLine .dict-blank");
    if (first) first.focus();
  }
  Study.seekDictCue(Study.dict.idx);
};

Study.seekDictCue = function (idx) {
  const cue = Study.cues[idx];
  if (!cue) return;
  Study.idx = idx;
  Study.repeats = 0;
  Study.looping = false;
  audio.currentTime = cue.start + 0.01;
  Study.updateCursor(audio.currentTime);
};

Study.buildBlankLine = function (cue) {
  const blanks = Study.dict.blanks;
  const tokens = String(cue.en).split(/(\s+)/);
  let html = "";
  let blankIndex = 0;
  tokens.forEach((token) => {
    if (/^\s+$/.test(token) || !token) { html += " "; return; }
    const m = token.match(/^([^A-Za-z']*)([A-Za-z']+)(.*)$/);
    if (!m) { html += `<span class="dw">${escapeHtml(token)}</span>`; return; }
    const word = m[2].toLowerCase();
    if (blanks.includes(word)) {
      html += `${escapeHtml(m[1])}<input class="dict-blank" data-word="${escapeHtml(word)}" data-i="${blankIndex}" autocomplete="off" spellcheck="false" aria-label="填空 ${blankIndex + 1}">${escapeHtml(m[3])}`;
      blankIndex += 1;
    } else {
      html += `<span class="dw">${escapeHtml(m[1] + m[2] + m[3])}</span>`;
    }
  });
  return html;
};

Study.dictPlay = function () {
  Study.seekDictCue(Study.dict.idx);
  Study.play();
};

Study.submitDictation = async function () {
  const cue = Study.cues[Study.dict.idx];
  if (!cue) return;
  let target = "";
  let answer = "";
  if (Study.dict.mode === "blank") {
    const inputs = $$("#dictLine .dict-blank");
    if (!inputs.length) return toast("本句没有可填空的词");
    const values = inputs.map((el) => el.value.trim());
    if (values.some((v) => !v)) return toast("请把空都填上");
    target = inputs.map((el) => el.dataset.word).join(" ");
    answer = values.join(" ");
  } else {
    answer = $("#dictFullInput").value.trim();
    if (!answer) return toast("先写下你听到的内容");
    target = cue.en;
  }
  const seconds = Math.round((Date.now() - Study.dict.startTs) / 1000);
  $("#dictSubmit").disabled = true;
  try {
    const res = await api.post("/api/dictation", {
      lesson_id: Study.lesson.id,
      cue_id: cue.id,
      target,
      answer,
      seconds,
    });
    if (!res.ok) throw new Error(res.error || "批改失败");
    Study.dict.results[Study.dict.idx] = res.score;
    Study.lesson.best_dictation = Math.max(Study.lesson.best_dictation || 0, res.best || 0);
    Study.updateBestLine();
    Study.showDictFeedback(res, cue);
    $("#dictNext").disabled = false;
    $("#dictSubmit").disabled = true;
    Study.postProgress({ step: 3 });
    const done = Object.values(Study.dict.results);
    const avg = Math.round(done.reduce((a, b) => a + b, 0) / done.length);
    $("#dictScore").textContent = `已完成 ${done.length} 句 · 平均 ${avg} 分`;
  } catch (e) {
    toast(e.message);
    $("#dictSubmit").disabled = false;
  }
};

Study.showDictFeedback = function (res, cue) {
  if (Study.dict.mode === "blank") {
    $$("#dictLine .dict-blank").forEach((el, i) => {
      const word = el.dataset.word;
      const item = (res.feedback || []).find((f) => f.w === word);
      el.classList.add(item && item.status === "ok" ? "ok" : "wrong");
      el.disabled = true;
    });
    const colored = (res.feedback || []).map((f) => {
      const cls = f.status === "ok" ? "wb-ok" : f.status === "close" ? "wb-close" : "wb-wrong";
      return `<span class="${cls}">${escapeHtml(f.w)}</span>`;
    }).join(" ");
    $("#dictFeedback").innerHTML = `
      <div class="fb-title">${res.score >= 90 ? "全对，很好" : res.score >= 60 ? "接近了，再听一遍细节" : "再回去精听这句"}</div>
      <div class="fb-line">${colored}</div>
      <div class="fb-tip">本句 ${res.score} 分 · 拼写接近 ${res.close} 个 · 写错/漏写 ${res.wrong} 个</div>`;
  } else {
    $("#dictFullInput").classList.add(res.score >= 60 ? "ok" : "wrong");
    $("#dictFullInput").disabled = true;
    const colored = (res.feedback || []).map((f) => {
      const cls = f.status === "ok" ? "wb-ok" : f.status === "close" ? "wb-close" : f.status === "miss" ? "wb-miss" : "wb-wrong";
      return `<span class="${cls}">${escapeHtml(f.w)}</span>`;
    }).join(" ");
    $("#dictFeedback").innerHTML = `
      <div class="fb-title">本句 ${res.score} 分 · 对 ${res.correct} · 接近 ${res.close} · 错/漏 ${res.wrong}</div>
      <div class="fb-line">${colored}</div>
      <div class="fb-tip">标准答案：${escapeHtml(res.expected)}${res.answer ? `　你的答案：${escapeHtml(res.answer)}` : ""}</div>`;
  }
};

Study.nextDictation = function () {
  if (Study.dict.idx + 1 >= Study.cues.length) return Study.showDictSummary();
  Study.dict.idx += 1;
  Study.renderDictation();
};

Study.showDictSummary = function () {
  const scores = Object.entries(Study.dict.results);
  const avg = scores.length ? Math.round(scores.reduce((a, b) => a + b[1], 0) / scores.length) : 0;
  const wrong = scores.filter(([, s]) => s < 90).map(([i]) => Number(i));
  const best = Math.max(0, ...scores.map(([, s]) => s));
  $("#dictSummary").hidden = false;
  $("#dictSummary").innerHTML = `
    <div class="ds-score">${avg} 分</div>
    <div class="muted small">完成 ${scores.length} / ${Study.cues.length} 句 · 最高 ${best} 分 · 历史最佳 ${Math.round(Study.lesson.best_dictation || 0)} 分</div>
    ${wrong.length ? `<div class="tip-line">还需要再听的句子：${wrong.map((i) => i + 1).join("、")}</div>` : `<div class="tip-line">全部句子都达标了。</div>`}`;
  $("#dictRestart").hidden = false;
  $("#dictNext").disabled = true;
  $("#dictSubmit").disabled = true;
};

Study.restartDictation = function () {
  Study.dict.idx = 0;
  Study.dict.results = {};
  Study.dict.rendered = false;
  Study.renderDictation();
};

/* ---------- 整段复盘 ---------- */
Study.review = { blobUrl: null, result: null, rendered: false };

Study.enterReview = function () {
  if (!Study.cues.length) {
    $("#reviewResult").innerHTML = `<div class="muted small">本课暂无字幕，无法整段评分。</div>`;
    $("#rvRecord").disabled = true;
    return;
  }
  $("#rvRecord").disabled = false;
  if (!Study.review.rendered) {
    Study.review.rendered = true;
    $("#reviewResult").innerHTML = `
      <div class="muted small">建议先完成精听和跟读再录音。录音上限 90 秒，停止后自动评分。</div>`;
  }
  $("#reviewTimer").textContent = `上限 ${Math.min(90, Math.round((Study.lesson.duration || 90) + 10))} 秒`;
};

Study.startReviewRecording = function () {
  if (Study.rec.mode) return Study.stopRecording();
  Study.startRecording("review");
};

Study.submitReview = async function (blob) {
  const cues = Study.cues.map((c) => c.en);
  const target = cues.join(" ");
  $("#reviewResult").innerHTML = `<div class="muted small">正在本地识别整段录音，长录音需要十几秒…</div>`;
  const form = new FormData();
  form.append("audio", blob, "review.webm");
  form.append("target", target);
  form.append("lesson_id", Study.lesson.id);
  form.append("mode", "full");
  form.append("cues", JSON.stringify(cues));
  try {
    const res = await api.upload("/api/shadow", form);
    if (!res.ok) throw new Error(res.error || "评分失败");
    Study.review.result = res;
    Study.lesson.best_shadow = Math.max(Study.lesson.best_shadow || 0, res.best || 0);
    Study.updateBestLine();
    Study.markComplete(true, true);
    Study.showReviewResult(res);
  } catch (e) {
    $("#reviewResult").innerHTML = `<div class="tip-line">评分失败：${escapeHtml(e.message)}</div>`;
  }
};

Study.showReviewResult = function (res) {
  const coverage = res.cue_coverage || [];
  const avgCov = coverage.length ? Math.round(coverage.reduce((a, c) => a + c.coverage, 0) / coverage.length) : 0;
  const weak = [...coverage].sort((a, b) => a.coverage - b.coverage).filter((c) => c.coverage < 90).slice(0, 3);
  $("#reviewResult").innerHTML = `
    <div class="rv-score">
      <div class="rv-num">${res.score}<small>分 · 历史最佳 ${Math.round(res.best || res.score)}</small></div>
      <div class="score-bars">
        ${Study.sbar("准确度", res.accuracy)}
        ${Study.sbar("流利度", res.fluency)}
        ${Study.sbar("完整度", res.completeness)}
      </div>
    </div>
    <div class="heard">整段覆盖率 <b>${avgCov}%</b> · 语速 ${res.rate} 词/秒 · 识别 ${(res.words || []).length} 词</div>
    ${weak.length ? `<div class="rv-weak">${weak.map((c) => `
      <div class="rv-weak-item">
        <span class="rv-cov">${c.coverage}%</span>
        <span class="rv-text">${escapeHtml(c.text)}</span>
        <button class="link" data-review-jump="${c.idx}">去练这句</button>
      </div>`).join("")}</div>` : `<div class="tip-line">每一句都覆盖得很好，可以换下一课了。</div>`}
    ${(res.tips || []).map((t) => `<div class="tip-line">· ${escapeHtml(t)}</div>`).join("")}`;
  $("#reviewResult").querySelectorAll("[data-review-jump]").forEach((btn) => {
    btn.addEventListener("click", () => {
      Study.seekCue(Number(btn.dataset.reviewJump), false);
      Study.setStep(1);
    });
  });
  toast("整段复盘完成，本课已标记完成");
};

Study.updateBestLine = function () {
  if (!Study.lesson) return;
  const bestS = Math.round(Study.lesson.best_shadow || 0);
  const bestD = Math.round(Study.lesson.best_dictation || 0);
  if (bestS || bestD) {
    const base = `${Study.lesson.series || "综合"} · ${Study.lesson.level || "入门"} · ${Study.cues.length} 句`;
    const parts = [base];
    if (bestS) parts.push(`最佳跟读 ${bestS}`);
    if (bestD) parts.push(`听写 ${bestD}`);
    $("#studyMeta").textContent = parts.join(" · ");
  }
};

/* ---------- 字幕 / 元信息编辑 ---------- */
Study.openEditor = function () {
  if (!Study.lesson) return;
  const l = Study.lesson;
  const rows = Study.cues.map((c, i) => `
    <div class="cue-edit" data-i="${i}">
      <div class="ce-time">${fmtTime(c.start)} → ${fmtTime(c.end)}</div>
      <textarea class="ce-en" rows="2" placeholder="英文">${escapeHtml(c.en || "")}</textarea>
      <textarea class="ce-zh" rows="2" placeholder="中文">${escapeHtml(c.zh || "")}</textarea>
      <textarea class="ce-note" rows="2" placeholder="讲解（可选）">${escapeHtml(c.note || "")}</textarea>
    </div>`).join("");
  openModal(`
    <h2>编辑课程</h2>
    <p class="modal-sub">元信息与字幕都会保存在本地数据库。</p>
    <div class="field"><label>标题</label><input class="input" id="edTitle" value="${escapeHtml(l.title)}"></div>
    <div class="field"><label>系列</label><input class="input" id="edSeries" value="${escapeHtml(l.series || "")}"></div>
    <div class="field"><label>难度</label>
      <select class="input" id="edLevel">
        ${["入门", "进阶", "高阶"].map((v) => `<option ${v === l.level ? "selected" : ""}>${v}</option>`).join("")}
      </select>
    </div>
    <div class="field"><label>简介</label><textarea id="edIntro">${escapeHtml(l.intro || "")}</textarea></div>
    <div class="field"><label>字幕（${Study.cues.length} 句）</label>
      <div class="cue-editor" id="cueEditor">${rows || '<p class="muted">暂无字幕，可先用离线识别生成。</p>'}</div>
    </div>
    <div class="modal-foot" style="justify-content:space-between">
      <div class="btn-row" style="margin:0">
        <a class="btn ghost" href="/api/lesson/${l.id}/srt">导出 SRT</a>
        <button class="btn ghost" id="edGen">离线生成字幕</button>
        <button class="btn danger" id="edDelete">删除课程</button>
      </div>
      <div class="btn-row" style="margin:0">
        <button class="btn ghost" id="edCancel">取消</button>
        <button class="btn primary" id="edSave">保存</button>
      </div>
    </div>`);
  $("#edCancel").onclick = closeModal;
  $("#edDelete").onclick = async () => {
    const ok = await confirmDialog("删除课程", `删除《${l.title}》及其音频文件？生词本中已添加的词会保留。`, "删除", true);
    if (!ok) return;
    try {
      await api.del(`/api/lesson/${l.id}`);
      closeModal();
      toast("课程已删除");
      Study.close();
      if (App.state.route === "library") Pages.renderLibrary();
    } catch (e) { toast(e.message); }
  };
  $("#edGen").onclick = () => {
    closeModal();
    Pages.startGenerate(l.id);
  };
  $("#edSave").onclick = async () => {
    try {
      await api.post(`/api/lesson/${l.id}/meta`, {
        title: $("#edTitle").value.trim() || l.title,
        series: $("#edSeries").value.trim(),
        level: $("#edLevel").value,
        intro: $("#edIntro").value.trim(),
      });
      const cues = $$("#cueEditor .cue-edit").map((row) => {
        const i = Number(row.dataset.i);
        return {
          ...Study.cues[i],
          en: row.querySelector(".ce-en").value.trim(),
          zh: row.querySelector(".ce-zh").value.trim(),
          note: row.querySelector(".ce-note").value.trim(),
        };
      });
      if (cues.length) await api.post(`/api/lesson/${l.id}/cues`, { cues });
      closeModal();
      toast("已保存");
      await Study.load(l.id);
    } catch (e) { toast(e.message); }
  };
};

/* ---------- 事件绑定 ---------- */
$("#studyBack").addEventListener("click", Study.close);
$("#studyStar").addEventListener("click", Study.toggleStar);
$("#studyEdit").addEventListener("click", Study.openEditor);
$("#studyVoice").addEventListener("change", async (ev) => {
  const keep = Study.idx || 0;
  const id = Study.lesson && Study.lesson.id;
  if (!id) return;
  await Study.load(id, ev.target.value);
  if (Study.cues.length) Study.seekCue(Math.min(keep, Study.cues.length - 1), false);
  App.state.settings = { ...(App.state.settings || {}), voice: ev.target.value };
  api.post("/api/settings", { voice: ev.target.value }).catch(() => {});
  toast(`已切换到 ${ev.target.selectedOptions[0]?.textContent || "新音色"}`);
});
$("#btnPlay").addEventListener("click", Study.toggle);
$("#btnPrev").addEventListener("click", Study.prevCue);
$("#btnNext").addEventListener("click", Study.nextCue);
$("#btnSpeed").addEventListener("click", Study.cycleSpeed);
$("#btnHold").addEventListener("click", Study.toggleMode);
$("#btnLoopCue").addEventListener("click", Study.toggleLoopCue);
$("#btnLoopAll").addEventListener("click", Study.toggleLoopAll);
$("#btnAB").addEventListener("click", Study.toggleAB);
$("#btnSleep").addEventListener("click", Study.cycleSleep);
$("#btnSub").addEventListener("click", Study.cycleSubMode);
$("#btnRecord").addEventListener("click", () => {
  if (Study.rec.mode || Study.rec.starting) Study.stopRecording();
  else Study.startRecording("sentence");
});
$("#btnPlayMine").addEventListener("click", Study.toggleMine);
$("#btnPlayCue").addEventListener("click", () => {
  if (!Study.cues[Study.idx]) return;
  Study.seekCue(Study.idx, true);
});
$("#dictPlay").addEventListener("click", Study.dictPlay);
$("#dictSubmit").addEventListener("click", Study.submitDictation);
$("#dictNext").addEventListener("click", Study.nextDictation);
$("#dictRestart").addEventListener("click", Study.restartDictation);
$("#dictModes").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-mode]");
  if (!btn) return;
  $$("#dictModes .chip-btn").forEach((b) => b.classList.toggle("on", b === btn));
  Study.dict.mode = btn.dataset.mode;
  Study.dict.rendered = false;
  if (Study.cues[Study.dict.idx]) Study.renderDictation();
});
$("#dictFullInput").addEventListener("keydown", (e) => {
  if (e.key === "Enter") Study.submitDictation();
});
$("#rvRecord").addEventListener("click", () => {
  if (Study.rec.mode || Study.rec.starting) Study.stopRecording();
  else Study.startReviewRecording();
});
$("#rvPlayMine").addEventListener("click", Study.toggleMine);
$("#rvPlayAll").addEventListener("click", () => {
  if (!Study.lesson) return;
  audio.currentTime = 0;
  Study.play();
});
$("#rvLoop").addEventListener("click", () => Study.toggleLoopAll());
$("#btnEditCues").addEventListener("click", Study.openEditor);
$("#waveBox").addEventListener("click", (e) => {
  if (!Study.lesson) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
  Study.seek(ratio * (audio.duration || Study.lesson.duration || 0));
});
$$("#steps .step").forEach((btn) => btn.addEventListener("click", () => Study.setStep(Number(btn.dataset.step))));

audio.addEventListener("ended", () => {
  if (!Study.lesson) return;
  Study.playing = false;
  $("#btnPlay").textContent = "▶";
  Study.flushSession();
  if (Study.loopAll) {
    audio.currentTime = 0;
    Study.play();
    return;
  }
  Study.markComplete(true, true);
  $("#studyPct").textContent = "100%";
});
audio.addEventListener("pause", () => {
  if (!Study.lesson) return;
  if (Study.looping) return; // 单句循环的句间停顿，不算用户暂停
  Study.playing = false;
  $("#btnPlay").textContent = "▶";
  Study.flushSession();
});
window.addEventListener("resize", () => { if (Study.lesson) { Study.resizeWave(); Study.drawWave(); } });
window.addEventListener("beforeunload", () => { Study.flushSession(); });

/* 键盘快捷键 */
document.addEventListener("keydown", (e) => {
  if ($("#study").hidden) return;
  if (e.target.matches("input, textarea, select")) return;
  if (!$("#modalMask").hidden) return;
  if (e.code === "Space") { e.preventDefault(); Study.toggle(); }
  else if (e.code === "ArrowRight") { e.preventDefault(); Study.nextCue(); }
  else if (e.code === "ArrowLeft") { e.preventDefault(); Study.prevCue(); }
  else if (e.key === "l" || e.key === "L") { e.preventDefault(); Study.toggleLoopCue(); }
  else if (e.key === "Escape") { Study.close(); }
});

/* Media Session：支持系统媒体键与后台播放 */
if ("mediaSession" in navigator) {
  navigator.mediaSession.setActionHandler("play", () => Study.play());
  navigator.mediaSession.setActionHandler("pause", () => Study.pause());
  navigator.mediaSession.setActionHandler("previoustrack", () => Study.prevCue());
  navigator.mediaSession.setActionHandler("nexttrack", () => Study.nextCue());
}
window.Study = Study;
