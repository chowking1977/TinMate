/* 听伴手机版 · 跟读录音、听写批改、整段复盘 */
"use strict";

/* ---------------- 跟读 ---------------- */
function renderShadowPanel() {
  $("#shadowPanel").innerHTML = `
    <div class="panel-card">
      <h3>跟读当前句</h3>
      <p class="tip" id="shadowTarget"></p>
      <p class="tip">录音后与这句原声做本地声学对比，给出音形相似、节奏与完整度评分。</p>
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
  const started = Date.now();
  Study.rec = {
    kind, recorder, chunks: [], stream, started, maxSec, cueIndex: Study.idx,
    timer: null, timeout: null, stopping: false, discard: false,
  };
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

function stopRecording(silent) {
  const rec = Study.rec;
  if (!rec || rec.stopping) return;
  rec.stopping = true;
  rec.discard = !!silent;
  clearInterval(rec.timer);
  clearTimeout(rec.timeout);
  if (!silent) setRecUI(rec.kind, false);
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
  if (rec.kind === "shadow") runShadowAnalysis(blob, rec.cueIndex, url, seconds);
  else runReviewAnalysis(blob, url, seconds);
}

function runShadowAnalysis(blob, cueIndex, url, seconds) {
  const box = $("#recResult");
  if (!box) return;
  box.innerHTML = `<div class="score-box"><p>正在与本地原声对比评分…</p></div>
    <audio class="mine" controls src="${url}"></audio>`;
  if (!window.TMScore) {
    showShadowResult(url, seconds, null, cueIndex, "当前版本缺少评分模块，请重新安装 APP");
    return;
  }
  window.TMScore.analyzeShadow(Study.lesson, Study.voice, cueIndex, blob)
    .then((res) => showShadowResult(url, seconds, res, cueIndex, ""))
    .catch((err) => showShadowResult(url, seconds, null, cueIndex, (err && err.message) || "评分失败"));
}

function showShadowResult(url, seconds, res, cueIndex, error) {
  if (Study.shadowUrl && Study.shadowUrl !== url) URL.revokeObjectURL(Study.shadowUrl);
  Study.shadowUrl = url;
  const box = $("#recResult");
  if (!box || !Study.lesson) return;
  const cue = Study.cues[cueIndex] || Study.cues[Study.idx];
  let html = "";
  if (res && res.ok) {
    const pr = progressOf(Study.lesson.id);
    pr.bestShadow = Math.max(pr.bestShadow || 0, res.score);
    saveState();
    html = `
      <div class="score-box">
        <div class="score">${res.score}<small>分 · 历史最佳 ${Math.round(pr.bestShadow || 0)}</small></div>
        ${dimsHtml(res.dims)}
        ${segmentsHtml(res.segments)}
        <p>录音 ${fmtTime(seconds)} · 音形相似 ${Math.round(res.meanSim * 100)}% · 内容覆盖 ${Math.round(res.coverage * 100)}%</p>
        ${tipsHtml(res.tips)}
      </div>`;
  } else {
    html = `
      <div class="score-box">
        <div class="score">—<small>暂未评分</small></div>
        <p>${esc(error || "评分失败")}</p>
        <p>可以回放录音${cue ? `，对照「${esc(cue.en)}」检查读音` : "与原句对比"}。</p>
      </div>`;
  }
  box.innerHTML = `${html}<audio class="mine" controls src="${url}"></audio>`;
}

function runReviewAnalysis(blob, url, seconds) {
  const box = $("#reviewResult");
  if (!box) return;
  box.innerHTML = `<div class="score-box"><p>正在与整段原声对比，长录音需要几秒…</p></div>
    <audio class="mine" controls src="${url}"></audio>`;
  if (!window.TMScore) {
    showReviewResult(url, seconds, null, "当前版本缺少评分模块，请重新安装 APP");
    return;
  }
  window.TMScore.analyzeReview(Study.lesson, Study.voice, blob)
    .then((res) => {
      if (!Study.lesson) return;
      const pr = progressOf(Study.lesson.id);
      pr.completed = true;
      pr.listened = Math.max(pr.listened || 0, Study.lesson.duration || 0);
      pr.bestShadow = Math.max(pr.bestShadow || 0, res.score);
      saveState();
      showReviewResult(url, seconds, res, "");
      toast("整段复盘完成，本课已标记完成");
      renderHome();
    })
    .catch((err) => showReviewResult(url, seconds, null, (err && err.message) || "评分失败"));
}

function showReviewResult(url, seconds, res, error) {
  if (Study.reviewUrl && Study.reviewUrl !== url) URL.revokeObjectURL(Study.reviewUrl);
  Study.reviewUrl = url;
  const box = $("#reviewResult");
  if (!box) return;
  let html = "";
  if (res && res.ok) {
    const weak = res.cue_coverage
      .filter((c) => c.coverage < 70)
      .sort((a, b) => a.coverage - b.coverage)
      .slice(0, 3);
    html = `
      <div class="score-box">
        <div class="score">${res.score}<small>分 · 历史最佳 ${Math.round(progressOf(Study.lesson.id).bestShadow || 0)}</small></div>
        ${dimsHtml(res.dims)}
        <p>录音 ${fmtTime(seconds)} · 整段内容覆盖率 ${res.avgCoverage}% · 音形相似 ${Math.round(res.meanSim * 100)}%</p>
        ${tipsHtml(res.tips)}
        ${weak.length ? `<div class="rv-weak">${weak.map((c) => `
          <div class="rv-weak-item">
            <span class="rv-cov">${c.coverage}%</span>
            <span class="rv-text">${esc(c.text)}</span>
            <button class="link" data-review-jump="${c.idx}">去练这句</button>
          </div>`).join("")}</div>` : `<p>每一句都覆盖得很好，可以换下一课了。</p>`}
      </div>`;
  } else {
    html = `
      <div class="score-box">
        <div class="score">—<small>暂未评分</small></div>
        <p>${esc(error || "评分失败")}</p>
        <p>可以回放录音，对照逐句字幕检查卡顿和连读。</p>
      </div>`;
  }
  box.innerHTML = `${html}<audio class="mine" controls src="${url}"></audio>`;
  $$("#reviewResult [data-review-jump]").forEach((btn) => {
    btn.onclick = () => {
      seekCue(Number(btn.dataset.reviewJump), false);
      setStep(1);
    };
  });
}

/* ---------------- 评分结果小部件 ---------------- */
function dimsHtml(dims) {
  if (!dims) return "";
  return `<div class="score-bars">
    ${scoreBar("音形相似", dims.similarity)}
    ${scoreBar("节奏匹配", dims.rhythm)}
    ${scoreBar("完整度", dims.completeness)}
    ${dims.content == null ? "" : scoreBar("内容匹配", dims.content)}
  </div>`;
}
function scoreBar(label, value) {
  const v = Math.max(0, Math.min(100, Number(value) || 0));
  return `<div class="sbar"><span>${label}</span><div class="track"><i style="width:${v}%"></i></div><span>${v}</span></div>`;
}
function segmentsHtml(segments) {
  if (!segments || !segments.length) return "";
  return `<div class="sim-strip" title="按句中顺序比较与原声的相似度">${segments.map((v) => {
    const pct = Math.max(6, Math.min(100, Number(v) || 0));
    return `<i style="opacity:${(0.18 + pct / 125).toFixed(2)}"></i>`;
  }).join("")}</div>`;
}
function tipsHtml(tips) {
  if (!tips || !tips.length) return "";
  return `<div class="score-tips">${tips.map((t) => `<p>· ${esc(t)}</p>`).join("")}</div>`;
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
      <p class="tip">停止后与整段原声做本地对齐，按句给出真实内容覆盖率。</p>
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
