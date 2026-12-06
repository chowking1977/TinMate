/* 听伴手机版 · 跟读录音、听写批改、整段复盘 */
"use strict";

/* ---------------- 跟读 ---------------- */
function renderShadowPanel() {
  $("#shadowPanel").innerHTML = `
    <div class="panel-card">
      <h3>跟读当前句</h3>
      <p class="tip" id="shadowTarget"></p>
      <div class="rec-wrap">
        <button class="rec-btn" id="recBtn">录音</button>
        <div>
          <div class="rec-time" id="recTime">0:00</div>
          <div class="rec-hint" id="recHint">最长 15 秒 · 点击开始</div>
        </div>
      </div>
      <div id="recResult"></div>
    </div>`;
  $("#recBtn").onclick = () => toggleRecording("shadow", 15);
  syncPanels();
}

function toggleRecording(kind, maxSec) {
  if (Study.rec && Study.rec.kind === kind) {
    stopRecording(false);
    return;
  }
  if (Study.rec) stopRecording(true);
  startRecording(kind, maxSec);
}

function startRecording(kind, maxSec) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    toast("当前设备不支持录音，请确认使用最新的系统或浏览器");
    return;
  }
  navigator.mediaDevices.getUserMedia({ audio: true }).then(function (stream) {
    beginRecording(stream, kind, maxSec);
  }).catch(function () {
    toast("无法使用麦克风，请在系统设置中允许录音权限");
  });
}

function beginRecording(stream, kind, maxSec) {
  if (typeof MediaRecorder === "undefined") {
    stream.getTracks().forEach((t) => t.stop());
    toast("当前设备不支持录音");
    return;
  }
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4"].find((t) => MediaRecorder.isTypeSupported(t));
  let recorder;
  try {
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    toast("录音初始化失败");
    return;
  }
  Study.transcript = "";
  Study.recognition = startRecognition();
  const started = Date.now();
  Study.rec = { kind, recorder, chunks: [], stream, started, maxSec, timer: null, timeout: null, stopping: false, discard: false };
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) Study.rec.chunks.push(e.data); };
  recorder.onstop = () => finishRecording();
  recorder.start(500);
  setRecUI(kind, true);
  Study.rec.timer = setInterval(() => {
    const sec = (Date.now() - started) / 1000;
    const el = $(kind === "shadow" ? "#recTime" : "#reviewTime");
    if (el) el.textContent = fmtTime(sec);
    if (sec >= maxSec) stopRecording(false);
  }, 200);
  hint(kind === "shadow" ? "录音中：读完再点一次停止" : "整段录音中，最长 90 秒");
}

function setRecUI(kind, recording) {
  if (kind === "shadow") {
    const btn = $("#recBtn");
    const hintEl = $("#recHint");
    if (btn) {
      btn.textContent = recording ? "停止" : "重录";
      btn.classList.toggle("recording", recording);
    }
    if (hintEl) hintEl.textContent = recording ? "录音中…再次点击停止" : "已录音，可回放对比";
  } else {
    const btn = $("#reviewBtn");
    const hintEl = $("#reviewHint");
    if (btn) {
      btn.textContent = recording ? "停止" : "重录";
      btn.classList.toggle("recording", recording);
    }
    if (hintEl) hintEl.textContent = recording ? "录音中…再次点击停止" : "已录音，可回放";
  }
}

function startRecognition() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) return null;
  try {
    const rec = new SR();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      try { Study.transcript = (e.results[0][0].transcript || "").trim(); } catch (err) { /* noop */ }
    };
    rec.onerror = () => { /* 识别不可用时退回人工对比 */ };
    rec.start();
    return rec;
  } catch (e) {
    return null;
  }
}

function stopRecording(silent) {
  const rec = Study.rec;
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  rec.discard = !!silent;
  clearInterval(rec.timer);
  clearTimeout(rec.timeout);
  if (!silent) setRecUI(rec.kind, false);
  if (Study.recognition) {
    try { Study.recognition.stop(); } catch (e) { /* noop */ }
    Study.recognition = null;
  }
  try {
    if (rec.recorder.state !== "inactive") rec.recorder.stop();
    else finishRecording();
  } catch (e) {
    finishRecording();
  }
}

function finishRecording() {
  const rec = Study.rec;
  if (!rec) return;
  if (rec.stream) rec.stream.getTracks().forEach((t) => t.stop());
  clearInterval(rec.timer);
  clearTimeout(rec.timeout);
  if (rec.discard || !Study.lesson) { Study.rec = null; return; }
  const seconds = Math.max(0, (Date.now() - rec.started) / 1000);
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  const url = URL.createObjectURL(blob);
  Study.rec = null;
  setTimeout(() => waitTranscript((transcript) => {
    if (rec.kind === "shadow") showShadowResult(url, seconds, transcript);
    else showReviewResult(url, seconds);
  }), 500);
}

function waitTranscript(done) {
  let tries = 0;
  const timer = setInterval(() => {
    tries += 1;
    if (Study.transcript || tries >= 8) {
      clearInterval(timer);
      done(Study.transcript || "");
    }
  }, 250);
}

function showShadowResult(url, seconds, transcript) {
  if (Study.shadowUrl) URL.revokeObjectURL(Study.shadowUrl);
  Study.shadowUrl = url;
  const cue = Study.cues[Study.idx];
  if (!cue) return;
  const target = normalizeWords(cue.en);
  let score = null;
  let feedback = "";
  if (transcript) {
    const items = alignWords(target, normalizeWords(transcript));
    score = scoreItems(items, target.length);
    feedback = feedbackHtml(items);
    const pr = progressOf(Study.lesson.id);
    pr.bestShadow = Math.max(pr.bestShadow || 0, score);
    saveState();
  }
  $("#recResult").innerHTML = `
    <div class="score-box">
      <div class="score">${score == null ? "—" : score}<small>${score == null ? "" : "分"}</small></div>
      <p>${score == null
        ? "没有获取到语音识别结果，可回放自己的录音与原句对比。"
        : `录音 ${fmtTime(seconds)} · 目标句 ${target.length} 个词`}</p>
      ${feedback}
    </div>
    <audio class="mine" controls src="${url}"></audio>`;
}

function showReviewResult(url, seconds) {
  if (Study.reviewUrl) URL.revokeObjectURL(Study.reviewUrl);
  Study.reviewUrl = url;
  const total = Math.max(1, Study.lesson ? Study.lesson.duration : 1);
  const coverage = Math.min(100, Math.round((seconds / total) * 100));
  $("#reviewResult").innerHTML = `
    <div class="score-box">
      <div class="score">${fmtTime(seconds)}<small>录音时长</small></div>
      <p>整段覆盖率约 ${coverage}%（录音时长 / 原音时长估算）</p>
      <p>回放时可以对照逐句字幕，找出卡顿和连读问题。</p>
    </div>
    <audio class="mine" controls src="${url}"></audio>`;
}

/* ---------------- 听写 ---------------- */
function renderDictationPanel() {
  $("#dictationPanel").innerHTML = `
    <div class="panel-card">
      <h3>听写这一句</h3>
      <p class="tip" id="dictTarget"></p>
      <textarea id="dictInput" placeholder="点播放听原句，然后写下完整句子…"></textarea>
      <div class="row">
        <button class="btn primary" id="dictCheck">检查</button>
        <button class="btn" id="dictShow">显示答案</button>
        <button class="btn" id="dictNext">下一句</button>
      </div>
      <div id="dictResult"></div>
    </div>`;
  $("#dictCheck").onclick = checkDictation;
  $("#dictShow").onclick = showDictationAnswer;
  $("#dictNext").onclick = () => {
    seekCue(Study.idx + 1, true);
    const input = $("#dictInput");
    if (input) input.value = "";
    const result = $("#dictResult");
    if (result) result.innerHTML = "";
  };
  syncPanels();
}

function checkDictation() {
  const input = $("#dictInput");
  if (!input) return;
  const raw = input.value.trim();
  if (!raw) return toast("先写下你听到的句子");
  const cue = Study.cues[Study.idx];
  if (!cue) return;
  const target = normalizeWords(cue.en);
  const items = alignWords(target, normalizeWords(raw));
  const score = scoreItems(items, target.length);
  const pr = progressOf(Study.lesson.id);
  pr.bestDictation = Math.max(pr.bestDictation || 0, score);
  saveState();
  $("#dictResult").innerHTML = `
    <div class="score-box">
      <div class="score">${score}<small>分</small></div>
      ${feedbackHtml(items)}
      <div class="answer">标准答案：<b>${esc(cue.en)}</b></div>
    </div>`;
  hint(`本句听写 ${score} 分`);
}

function showDictationAnswer() {
  const cue = Study.cues[Study.idx];
  if (!cue) return;
  $("#dictResult").innerHTML = `<div class="score-box"><div class="answer">标准答案：<b>${esc(cue.en)}</b></div></div>`;
}

/* ---------------- 复盘 ---------------- */
function renderReviewPanel() {
  $("#reviewPanel").innerHTML = `
    <div class="panel-card">
      <h3>整段复盘</h3>
      <p class="tip" id="reviewInfo"></p>
      <div class="rec-wrap">
        <button class="rec-btn" id="reviewBtn">录音</button>
        <div>
          <div class="rec-time" id="reviewTime">0:00</div>
          <div class="rec-hint" id="reviewHint">最长 90 秒 · 录完整段</div>
        </div>
      </div>
      <div id="reviewResult"></div>
      <button class="btn primary" id="btnComplete" style="width:100%;margin-top:12px">标记本课完成</button>
    </div>`;
  $("#reviewBtn").onclick = () => toggleRecording("review", 90);
  $("#btnComplete").onclick = () => {
    const pr = progressOf(Study.lesson.id);
    pr.completed = true;
    pr.listened = Math.max(pr.listened || 0, Study.lesson.duration || 0);
    saveState();
    toast("已标记本课完成");
    renderHome();
  };
  syncPanels();
}

/* ---------------- 词对齐与评分 ---------------- */
function normalizeWords(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9' ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function charLev(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n) return m;
  if (!m) return n;
  const dp = Array.from({ length: n + 1 }, (_, i) => [i]);
  for (let j = 1; j <= m; j += 1) dp[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return dp[n][m];
}

function nearWord(a, b) {
  if (!a || !b || a === b) return false;
  const distance = charLev(a, b);
  if (a.length <= 2 || b.length <= 2) return distance <= 1;
  return distance <= 2 && distance / Math.max(a.length, b.length) <= 0.45;
}

function alignWords(target, got) {
  const n = target.length;
  const m = got.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = 1; i <= n; i += 1) dp[i][0] = i;
  for (let j = 1; j <= m; j += 1) dp[0][j] = j;
  for (let i = 1; i <= n; i += 1) {
    for (let j = 1; j <= m; j += 1) {
      const same = target[i - 1] === got[j - 1];
      const near = !same && nearWord(target[i - 1], got[j - 1]);
      const cost = same ? 0 : near ? 0.4 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  const items = [];
  let i = n;
  let j = m;
  while (i > 0 || j > 0) {
    const same = i > 0 && j > 0 && target[i - 1] === got[j - 1];
    const near = i > 0 && j > 0 && !same && nearWord(target[i - 1], got[j - 1]);
    if (i > 0 && j > 0 && (same || near) && dp[i][j] <= dp[i - 1][j - 1] + (same ? 0 : 0.4) + 0.001) {
      items.unshift({ word: target[i - 1], status: same ? "ok" : "near" });
      i -= 1;
      j -= 1;
    } else if (j > 0 && (i === 0 || dp[i][j] === dp[i][j - 1] + 1)) {
      j -= 1;
    } else if (i > 0 && (j === 0 || dp[i][j] === dp[i - 1][j] + 1)) {
      items.unshift({ word: target[i - 1], status: "miss" });
      i -= 1;
    } else if (i > 0 && j > 0) {
      items.unshift({ word: target[i - 1], status: "bad" });
      i -= 1;
      j -= 1;
    } else {
      break;
    }
  }
  return items;
}

function scoreItems(items, total) {
  if (!total) return 0;
  const points = items.reduce((sum, item) => sum + (item.status === "ok" ? 1 : item.status === "near" ? 0.6 : 0), 0);
  return Math.round((points / total) * 100);
}

function feedbackHtml(items) {
  return `<div class="word-feedback">${items.map((item) => `<span class="${item.status}">${esc(item.word)}</span>`).join("")}</div>`;
}
