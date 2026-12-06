/* 首页、课程库、生词本、学习数据、设置 */
const Pages = {};

/* ---------------- 首页 ---------------- */
Pages.renderHome = async function () {
  let data;
  try {
    data = await api.get("/api/overview");
  } catch (e) {
    toast(e.message);
    return;
  }
  App.state.overview = data;
  const hero = $("#homeHero");
  const rec = data.recommend;
  const streak = data.streak || 0;
  if (rec) {
    hero.innerHTML = `
      <div class="hero-inner">
        <div class="hero-kicker">Today · ${new Date().toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" })}</div>
        <div class="hero-title">${escapeHtml(rec.title)}</div>
        <div class="hero-sub">${escapeHtml(rec.intro || "今天推荐这一课，用几分钟把真实语速听清。")}</div>
        <div class="hero-actions">
          <button class="btn primary" data-open="${escapeHtml(rec.id)}">▶ 开始精听</button>
          <button class="btn ghost" data-goto="library">浏览课程库</button>
        </div>
      </div>
      <div class="hero-side">
        <div class="hero-streak">${streak}</div>
        <div class="hero-streak-label">连续打卡 / 天</div>
      </div>`;
  } else {
    hero.innerHTML = `
      <div class="hero-inner">
        <div class="hero-kicker">Welcome</div>
        <div class="hero-title">先导入一节课，开始磨耳朵</div>
        <div class="hero-sub">支持本地音频与字幕，所有内容只保存在这台电脑上。</div>
        <div class="hero-actions"><button class="btn primary" data-goto="library">去课程库</button></div>
      </div>`;
  }

  const minutes = Math.round((data.today_seconds || 0) / 60);
  $("#homeKpis").innerHTML = `
    <div class="kpi"><div class="kpi-val">${minutes}<span>分钟</span></div><div class="kpi-label">今日学习</div></div>
    <div class="kpi"><div class="kpi-val">${data.streak || 0}<span>天</span></div><div class="kpi-label">连续打卡</div></div>
    <div class="kpi"><div class="kpi-val">${data.totals.lessons_done}<span>/ ${data.totals.lessons_total}</span></div><div class="kpi-label">已完成课程</div></div>
    <div class="kpi"><div class="kpi-val">${data.totals.vocab_total}<span>个</span></div><div class="kpi-label">生词本</div></div>`;

  const cont = data.continue;
  $("#homeContinue").innerHTML = cont ? `
      <div class="cover" style="${coverStyle(cont.cover)}">▶</div>
      <div class="continue-info">
        <h3>${escapeHtml(cont.title)}</h3>
        <p>${escapeHtml(cont.series || "综合")} · ${cont.cue_count} 句 · 上次听到第 ${Math.min(cont.last_cue + 1, cont.cue_count || 1)} 句</p>
        <div class="progress-line"><i style="width:${cont.completed ? 100 : Math.min(99, Math.round((cont.listened || 0) / Math.max(1, cont.duration || 1) * 100))}%"></i></div>
      </div>
      <div class="continue-actions"><button class="btn primary" data-open="${escapeHtml(cont.id)}">继续</button></div>`
    : `<div class="continue-info"><h3>还没有学习记录</h3><p>从课程库里选一节，开始第一次精听。</p></div>`;

  $("#homeRecent").innerHTML = (data.recent || []).slice(0, 4).map((l) => lessonCard(l)).join("");
  $("#homeRecentCount").textContent = `${data.totals.lessons_total} 节课 · ${data.totals.lessons_done} 节完成`;

  const goal = Math.max(5, data.daily_goal || 20);
  const pct = Math.min(100, Math.round((minutes / goal) * 100));
  $("#homeGoalPill").textContent = `目标 ${goal} 分钟`;
  $("#homeGoal").innerHTML = `
    <div class="goal-ring">
      <svg viewBox="0 0 100 100">
        <circle cx="50" cy="50" r="42" fill="none" stroke="var(--line)" stroke-width="9"/>
        <circle cx="50" cy="50" r="42" fill="none" stroke="var(--accent)" stroke-width="9"
          stroke-linecap="round" stroke-dasharray="${(pct / 100) * 264} 264"
          transform="rotate(-90 50 50)"/>
      </svg>
      <div class="ring-val">${pct}%</div>
    </div>
    <div class="goal-meta">
      <b>${minutes} / ${goal} 分钟</b>
      今日已学习 · 累计 ${fmtDuration(data.totals.total_seconds)}
      <div class="muted small" style="margin-top:6px">最长连续 ${data.best_streak} 天</div>
    </div>`;
};

/* ---------------- 课程库 ---------------- */
let libTimer = null;
Pages.renderLibrary = async function () {
  $("#libSearch").value = $("#libSearch").value || "";
  let data;
  try {
    data = await api.get(`/api/lessons?q=${encodeURIComponent($("#libSearch").value)}&series=${encodeURIComponent($("#libSeries").value)}&level=${encodeURIComponent($("#libLevel").value)}&sort=${$("#libSort").value}`);
  } catch (e) {
    toast(e.message);
    return;
  }
  const current = $("#libSeries").value;
  $("#libSeries").innerHTML = `<option value="">全部系列</option>` +
    data.series.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join("");
  $("#libSeries").value = current;

  $("#libGrid").innerHTML = data.lessons.map((l) => lessonCard(l)).join("");
  $("#libCount").textContent = `${data.lessons.length} 节课`;
  $("#libEmpty").hidden = data.lessons.length > 0;
};

Pages.initLibrary = function () {
  $("#libSearch").addEventListener("input", () => {
    clearTimeout(libTimer);
    libTimer = setTimeout(Pages.renderLibrary, 260);
  });
  ["libSeries", "libLevel", "libSort"].forEach((id) => $("#" + id).addEventListener("change", Pages.renderLibrary));
  $("#btnImport").addEventListener("click", Pages.openImport);
  $("#btnBatchImport").addEventListener("click", Pages.batchImport);
  $("#btnTextImport").addEventListener("click", Pages.openTextImport);
};

Pages.openTextImport = async function () {
  let voices = App.state.voices || [];
  if (!voices.length) {
    try {
      const data = await api.get("/api/voices");
      voices = App.state.voices = data.voices || [];
    } catch (e) { /* noop */ }
  }
  const usable = voices;
  const current = (App.state.settings && App.state.settings.voice) || "";
  openModal(`
    <h2>文字生成课程</h2>
    <p class="modal-sub">选一个文字文档，或直接粘贴英文。系统会自动分句、合成发音，生成可逐句跟读的课程。</p>
    <div class="field">
      <label>文字文档</label>
      <div class="file-drop" id="dropDoc"><strong>点击选择文档</strong>或拖到这里 · 支持 TXT / Markdown / Word</div>
      <input type="file" id="fileDoc" accept=".txt,.md,.markdown,.docx" hidden>
      <div class="hint" id="docName"></div>
    </div>
    <div class="field">
      <label>或直接粘贴文字</label>
      <textarea id="docText" style="min-height:130px" placeholder="每行一句英文。&#10;中英对照可写：Hello, everyone. | 大家好。&#10;也可以英文一行、中文一行交替。"></textarea>
    </div>
    <div class="field"><label>课程标题</label><input class="input" id="docTitle" placeholder="留空则自动取文档标题或文件名"></div>
    <div class="field"><label>所属系列</label><input class="input" id="docSeries" value="我的课程"></div>
    <div class="field"><label>难度</label>
      <select class="input" id="docLevel"><option>入门</option><option>进阶</option><option>高阶</option></select>
    </div>
    <div class="field"><label>音色</label>
      <select class="input" id="docVoice">${usable.map((v) => `<option value="${v.key}">${v.name} · ${v.accent}${v.gender}｜${v.desc}</option>`).join("")}</select>
      <div class="hint" id="docVoiceDesc"></div>
    </div>
    <div class="hint">生成时会逐句合成后拼接，通常几十秒；联网使用神经网络发音，断网自动改用系统语音。</div>
    <div class="modal-foot">
      <button class="btn ghost" id="docCancel">取消</button>
      <button class="btn primary" id="docSubmit">生成课程</button>
    </div>`);
  const fileInput = $("#fileDoc");
  const drop = $("#dropDoc");
  const voiceSel = $("#docVoice");
  if (current && usable.some((v) => v.key === current)) voiceSel.value = current;
  const updateVoice = () => {
    const picked = usable.find((v) => v.key === voiceSel.value);
    $("#docVoiceDesc").textContent = picked ? picked.desc : "";
  };
  voiceSel.onchange = updateVoice;
  updateVoice();
  drop.onclick = () => fileInput.click();
  fileInput.onchange = () => {
    const f = fileInput.files[0];
    $("#docName").textContent = f ? `${f.name} · ${(f.size / 1024).toFixed(0)} KB` : "";
    if (f && !$("#docTitle").value) $("#docTitle").value = f.name.replace(/\.[^.]+$/, "");
  };
  ["dragover", "dragleave", "drop"].forEach((ev) => {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.toggle("over", ev === "dragover");
      if (ev === "drop" && e.dataTransfer.files[0]) {
        fileInput.files = e.dataTransfer.files;
        fileInput.onchange();
      }
    });
  });
  $("#docCancel").onclick = closeModal;
  $("#docSubmit").onclick = async () => {
    const file = fileInput.files[0];
    const raw = $("#docText").value.trim();
    if (!file && !raw) return toast("请选择文字文档，或先粘贴一段英文");
    const form = new FormData();
    if (file) form.append("document", file); else form.append("text", raw);
    form.append("title", $("#docTitle").value.trim());
    form.append("series", $("#docSeries").value.trim() || "我的课程");
    form.append("level", $("#docLevel").value);
    form.append("voice", voiceSel.value);
    const btn = $("#docSubmit");
    btn.disabled = true;
    btn.textContent = "正在读取文字…";
    let res;
    try {
      res = await api.upload("/api/lessons/from-text", form);
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
      btn.textContent = "生成课程";
      return;
    }
    closeModal();
    Pages.watchJob(res.job, `正在生成《${res.title}》`, async (result) => {
      toast(`生成完成：${result.count} 句 · ${fmtDuration(result.duration)}`);
      await Pages.renderLibrary();
      if (result.lesson_id) Study.open(result.lesson_id);
    }, "语音逐句合成后拼接，通常几十秒，请保持程序窗口打开。");
  };
};

Pages.openImport = function () {
  openModal(`
    <h2>导入课程</h2>
    <p class="modal-sub">已有音频？在这里导入；<button class="link" id="impToText">只有文字稿？用文字自动生成 →</button></p>
    <div class="field">
      <label>音频文件 *</label>
      <div class="file-drop" id="dropAudio"><strong>点击选择音频</strong>或把文件拖到这里</div>
      <input type="file" id="fileAudio" accept=".mp3,.wav,.m4a,.ogg,.oga,.flac,.aac,.webm,.mp4,.wma" hidden>
      <div class="hint" id="audioName"></div>
    </div>
    <div class="field"><label>课程标题</label><input class="input" id="impTitle" placeholder="默认使用文件名"></div>
    <div class="field"><label>所属系列</label><input class="input" id="impSeries" placeholder="如：日常口语 / 职场英语" value="我的课程"></div>
    <div class="field"><label>难度</label>
      <select class="input" id="impLevel"><option>入门</option><option>进阶</option><option>高阶</option></select>
    </div>
    <div class="field"><label>课程简介</label><textarea id="impIntro" placeholder="一句话说明这节练什么"></textarea></div>
    <div class="field"><label>字幕文件（可选，SRT / LRC）</label>
      <div class="file-drop" id="dropSub"><strong>点击选择字幕</strong>；没有也可以稍后自动生成</div>
      <input type="file" id="fileSub" accept=".srt,.lrc,.txt" hidden>
      <div class="hint" id="subName"></div>
    </div>
    <div class="modal-foot">
      <button class="btn ghost" id="impCancel">取消</button>
      <button class="btn primary" id="impSubmit">开始导入</button>
    </div>`);
  const audioInput = $("#fileAudio");
  const subInput = $("#fileSub");
  const drop = $("#dropAudio");
  drop.onclick = () => audioInput.click();
  $("#dropSub").onclick = () => subInput.click();
  audioInput.onchange = () => {
    const f = audioInput.files[0];
    $("#audioName").textContent = f ? `${f.name} · ${(f.size / 1024 / 1024).toFixed(1)} MB` : "";
    if (f && !$("#impTitle").value) $("#impTitle").value = f.name.replace(/\.[^.]+$/, "");
  };
  subInput.onchange = () => {
    const f = subInput.files[0];
    $("#subName").textContent = f ? f.name : "";
  };
  ["dragover", "dragleave", "drop"].forEach((ev) => {
    drop.addEventListener(ev, (e) => {
      e.preventDefault();
      drop.classList.toggle("over", ev === "dragover");
      if (ev === "drop" && e.dataTransfer.files[0]) {
        audioInput.files = e.dataTransfer.files;
        audioInput.onchange();
      }
    });
  });
  $("#impCancel").onclick = closeModal;
  $("#impToText").onclick = Pages.openTextImport;
  $("#impSubmit").onclick = async () => {
    const file = audioInput.files[0];
    if (!file) return toast("请先选择音频文件");
    const form = new FormData();
    form.append("audio", file);
    if (subInput.files[0]) form.append("subtitle", subInput.files[0]);
    form.append("title", $("#impTitle").value.trim());
    form.append("series", $("#impSeries").value.trim());
    form.append("level", $("#impLevel").value);
    form.append("intro", $("#impIntro").value.trim());
    const btn = $("#impSubmit");
    btn.disabled = true;
    btn.textContent = "正在解析音频…";
    try {
      const res = await api.upload("/api/lessons/import", form);
      closeModal();
      toast("导入成功");
      await Pages.renderLibrary();
      if (!res.has_subtitle) {
        Pages.offerGenerate(res.lesson.id, res.lesson.title);
      }
    } catch (e) {
      toast(e.message);
      btn.disabled = false;
      btn.textContent = "开始导入";
    }
  };
};

Pages.offerGenerate = async function (lessonId, title) {
  if (!App.state.asr || !App.state.asr.available) {
    toast("未安装离线识别模型，可手动导入字幕或到设置里查看说明");
    return;
  }
  const yes = await confirmDialog("生成字幕", `用离线识别为《${title}》生成英文字幕？音频越长耗时越久。`, "开始生成");
  if (yes) Pages.startGenerate(lessonId);
};

Pages.startGenerate = async function (lessonId) {
  let job;
  try {
    job = await api.post(`/api/lesson/${lessonId}/generate`, {});
  } catch (e) {
    return toast(e.message);
  }
  Pages.watchJob(job.job, "正在离线识别字幕", async () => {
    toast("字幕生成完成");
    if (App.state.route === "library") Pages.renderLibrary();
    if (App.state.lesson && App.state.lesson.lesson.id === lessonId) window.Study.reload();
  });
};

Pages.watchJob = function (jobId, title, onDone, hint = "识别在本机完成，请保持程序窗口打开。") {
  openModal(`
    <h2>${escapeHtml(title)}</h2>
    <p class="modal-sub" id="jobMsg">准备中…</p>
    <div class="job-bar"><i id="jobBar"></i></div>
    <div class="hint">${escapeHtml(hint)}</div>`, { closable: false });
  const timer = setInterval(async () => {
    try {
      const job = await api.get(`/api/jobs/${jobId}`);
      const bar = $("#jobBar");
      if (bar) bar.style.width = `${job.progress || 0}%`;
      if ($("#jobMsg")) $("#jobMsg").textContent = `${job.message || ""} ${job.progress || 0}%`;
      if (job.status === "done") {
        clearInterval(timer);
        closeModal();
        if (onDone) onDone(job.result);
      } else if (job.status === "failed") {
        clearInterval(timer);
        closeModal();
        toast(`处理失败：${job.message}`);
      }
    } catch (e) {
      clearInterval(timer);
      closeModal();
      toast(e.message);
    }
  }, 700);
};

Pages.batchImport = function () {
  const input = document.createElement("input");
  input.type = "file";
  input.multiple = true;
  input.accept = ".mp3,.wav,.m4a,.ogg,.oga,.flac,.aac,.webm,.mp4,.wma";
  input.onchange = async () => {
    const files = Array.from(input.files || []);
    if (!files.length) return;
    toast(`开始导入 ${files.length} 个音频…`);
    let ok = 0;
    for (const file of files) {
      const form = new FormData();
      form.append("audio", file);
      form.append("title", file.name.replace(/\.[^.]+$/, ""));
      form.append("series", "我的课程");
      form.append("level", "入门");
      try {
        await api.upload("/api/lessons/import", form);
        ok += 1;
      } catch (e) {
        toast(`${file.name} 导入失败：${e.message}`);
      }
    }
    toast(`完成：成功 ${ok} / ${files.length}`);
    Pages.renderLibrary();
  };
  input.click();
};

/* ---------------- 生词本 ---------------- */
Pages.renderVocab = async function () {
  let data;
  try {
    data = await api.get(`/api/vocab?q=${encodeURIComponent($("#vocabSearch").value)}`);
  } catch (e) {
    return toast(e.message);
  }
  App.state.vocab = data.vocab;
  $("#vocabCount").textContent = `${data.vocab.length} 个词`;
  $("#vocabEmpty").hidden = data.vocab.length > 0;
  $("#vocabList").innerHTML = data.vocab.map((v) => `
    <article class="vocab-card">
      <h3>${escapeHtml(v.word)}<span class="ph">${escapeHtml(v.phonetic || "")}</span><span class="pos">${escapeHtml(v.pos || "")}</span></h3>
      <div class="meaning">${escapeHtml(v.meaning || "（未填写释义）")}</div>
      ${v.sentence ? `<div class="sentence">${escapeHtml(v.sentence)}</div>` : ""}
      <div class="vc-foot">
        <div class="mastery">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= (v.mastery || 0) ? "on" : ""}"></i>`).join("")}</div>
        <div class="vc-actions">
          <button class="link" data-vreview="${v.id}">复习 +1</button>
          <button class="link" data-vdel="${v.id}">删除</button>
        </div>
      </div>
    </article>`).join("");
};

Pages.initVocab = function () {
  let timer = null;
  $("#vocabSearch").addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(Pages.renderVocab, 280);
  });
  $("#vocabList").addEventListener("click", async (e) => {
    const rv = e.target.closest("[data-vreview]");
    const del = e.target.closest("[data-vdel]");
    if (rv) {
      try { await api.post(`/api/vocab/${rv.dataset.vreview}/review`, { delta: 1 }); Pages.renderVocab(); } catch (err) { toast(err.message); }
    }
    if (del) {
      const ok = await confirmDialog("删除生词", "从生词本移除这个词？", "删除", true);
      if (!ok) return;
      try { await api.del(`/api/vocab/${del.dataset.vdel}`); Pages.renderVocab(); } catch (err) { toast(err.message); }
    }
  });
  $("#btnFlash").addEventListener("click", Pages.flashCards);
};

Pages.flashCards = async function () {
  const list = (await api.get("/api/vocab")).vocab;
  if (!list.length) return toast("生词本为空，先去学习页点几个词");
  let index = 0;
  let revealed = false;
  const pick = () => {
    index = index % list.length;
    return list[index];
  };
  const render = () => {
    const item = pick();
    openModal(`
      <h2>翻卡复习</h2>
      <p class="modal-sub">第 ${index + 1} / ${list.length} 个 · 点击卡片显示释义</p>
      <div class="flash-card ${revealed ? "reveal" : ""}" id="fc">
        <div class="fc-word">${escapeHtml(item.word)}</div>
        <div class="fc-ph">${escapeHtml(item.phonetic || "")} ${escapeHtml(item.pos || "")}</div>
        <div class="fc-mean">${escapeHtml(item.meaning || "（暂无释义）")}</div>
        <div class="muted small">${revealed ? "" : "点击卡片翻面"}</div>
      </div>
      <div class="modal-foot">
        <button class="btn ghost" id="fcExit">结束</button>
        <button class="btn ghost" id="fcNext">下一个</button>
        <button class="btn primary" id="fcKnow">记住了</button>
      </div>`);
    $("#fc").onclick = () => { revealed = !revealed; render(); };
    $("#fcExit").onclick = closeModal;
    $("#fcNext").onclick = () => { index += 1; revealed = false; render(); };
    $("#fcKnow").onclick = async () => {
      try { await api.post(`/api/vocab/${item.id}/review`, { delta: 1 }); } catch (e) {}
      index += 1; revealed = false; render();
    };
  };
  render();
};

/* ---------------- 学习数据 ---------------- */
Pages.renderStats = async function () {
  let data;
  try {
    data = await api.get("/api/stats");
  } catch (e) {
    return toast(e.message);
  }
  const totalMin = Math.round((data.totals.total_seconds || 0) / 60);
  $("#statsKpis").innerHTML = `
    <div class="kpi"><div class="kpi-val">${totalMin}<span>分钟</span></div><div class="kpi-label">累计学习</div></div>
    <div class="kpi"><div class="kpi-val">${data.streak}<span>天</span></div><div class="kpi-label">连续打卡 / 最长 ${data.best_streak} 天</div></div>
    <div class="kpi"><div class="kpi-val">${data.totals.lessons_done}<span>/ ${data.totals.lessons_total}</span></div><div class="kpi-label">完成课程</div></div>
    <div class="kpi"><div class="kpi-val">${data.totals.vocab_total}<span>个</span></div><div class="kpi-label">生词本</div></div>`;

  // 日历热力：最近 70 天，按周排列
  const cells = [];
  const now = new Date();
  for (let i = 69; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const mins = Math.round(((data.daily || {})[key] || 0) / 60);
    const level = mins <= 0 ? 0 : mins < 10 ? 1 : mins < 20 ? 2 : mins < 35 ? 3 : 4;
    cells.push(`<div class="hm-cell ${level ? "l" + level : ""} ${key === todayStr() ? "today" : ""}" title="${key} · ${mins} 分钟"></div>`);
  }
  $("#heatmap").innerHTML = cells.join("");

  // 近 14 天柱状
  const bars = [];
  const maxVal = Math.max(data.goal, ...Object.values(data.daily || {}).slice(-14), 1);
  for (let i = 13; i >= 0; i -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const key = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
    const mins = Math.round(((data.daily || {})[key] || 0) / 60);
    const h = Math.max(3, Math.round((mins / maxVal) * 100));
    bars.push(`<div class="bar-col"><div class="bar-val">${mins || ""}</div><div class="bar" style="height:${h}%"></div><div class="bar-day">${`${d.getMonth() + 1}/${d.getDate()}`}</div></div>`);
  }
  $("#barChart").innerHTML = bars.join("");
  $("#statsGoal").textContent = `每日目标 ${data.goal} 分钟`;

  $("#seriesList").innerHTML = data.series.length ? data.series.map((s) => {
    const pct = Math.round((s.done / Math.max(1, s.total)) * 100);
    return `<div class="series-item">
      <strong>${escapeHtml(s.series)}</strong>
      <div class="progress-line"><i style="width:${pct}%"></i></div>
      <span class="muted">${s.done}/${s.total} 节 · ${pct}%</span>
    </div>`;
  }).join("") : `<p class="muted">还没有课程数据。</p>`;
};

/* ---------------- 设置 ---------------- */
Pages.renderSettings = async function () {
  let data;
  try {
    data = await api.get("/api/settings");
  } catch (e) {
    return toast(e.message);
  }
  const s = data.settings || {};
  App.state.settings = s;
  $("#setSpeed").value = s.default_speed || "1";
  $("#setLoopCount").value = s.loop_count || "2";
  $("#setLoopGap").value = s.loop_gap || "1.2";
  $("#setSubMode").value = s.subtitle_mode || "bilingual";
  $("#setGoal").value = s.daily_goal || "20";
  $("#dataPath").textContent = `数据目录：${data.data_dir}`;
  Pages.renderVoices(s.voice);
  Pages.renderAsr(data.asr);
};

Pages.renderVoices = async function (current) {
  let data;
  try {
    data = await api.get("/api/voices");
  } catch (e) {
    return;
  }
  App.state.voices = data.voices || [];
  const sel = $("#setVoice");
  if (!sel) return;
  const usable = App.state.voices.filter((v) => v.available);
  sel.innerHTML = usable
    .map((v) => `<option value="${v.key}">${v.name} · ${v.accent}${v.gender}｜${v.desc}</option>`)
    .join("");
  sel.value = current || data.current || data.default;
  Pages.updateVoiceDesc();
};

Pages.updateVoiceDesc = function () {
  const sel = $("#setVoice");
  const v = (App.state.voices || []).find((x) => x.key === sel.value);
  if (v) $("#voiceDesc").textContent = `${v.desc}。切换后新打开的课程使用该音色，已打开的课程可在学习页右上角切换。`;
};

Pages.renderAsr = function (asr) {
  App.state.asr = asr || {};
  const pill = $("#asrPill");
  if (!asr || !asr.available) {
    pill.textContent = "未安装模型";
    pill.classList.add("bad");
    pill.classList.remove("ok");
    $("#asrPath").textContent = "把 vosk-model-small-en-us-0.15 放入 models/ 后点击“重新检测”。";
  } else {
    pill.textContent = "可用";
    pill.classList.add("ok");
    pill.classList.remove("bad");
    $("#asrPath").textContent = `${asr.path} · ${asr.size_mb} MB`;
  }
};

Pages.initSettings = function () {
  $("#btnSaveSettings").addEventListener("click", async () => {
    try {
      await api.post("/api/settings", {
        default_speed: $("#setSpeed").value,
        loop_count: $("#setLoopCount").value,
        loop_gap: $("#setLoopGap").value,
        subtitle_mode: $("#setSubMode").value,
        daily_goal: $("#setGoal").value,
        voice: $("#setVoice").value,
      });
      toast("设置已保存");
      App.state.settings = (await api.get("/api/settings")).settings;
    } catch (e) { toast(e.message); }
  });
  $("#setVoice").addEventListener("change", Pages.updateVoiceDesc);
  $("#btnVoicePreview").addEventListener("click", async () => {
    try {
      const key = $("#setVoice").value;
      const list = await api.get("/api/lessons");
      const first = (list.lessons || [])[0];
      if (!first) return toast("还没有课程可试听");
      const data = await api.get(`/api/lesson/${first.id}?voice=${encodeURIComponent(key)}`);
      const cue = (data.lesson.cues || [])[0];
      if (!cue) return toast("这节课程还没有字幕");
      if (App.state.previewAudio) {
        try { App.state.previewAudio.pause(); } catch (e) { /* noop */ }
      }
      const audio = new Audio(data.audio_url);
      App.state.previewAudio = audio;
      audio.currentTime = cue.start;
      audio.play().catch(() => toast("浏览器拦截了自动播放，请手动再点一次"));
      const stopAt = cue.end + 0.15;
      const timer = setInterval(() => {
        if (audio.paused || audio.currentTime >= stopAt) {
          audio.pause();
          clearInterval(timer);
        }
      }, 80);
      const picked = (App.state.voices || []).find((v) => v.key === key);
      toast(`试听：${picked ? `${picked.name} · ${picked.accent}${picked.gender}` : key}`);
    } catch (e) { toast(e.message); }
  });
  $("#btnRefreshAsr").addEventListener("click", async () => {
    try {
      const asr = await api.get("/api/asr/status");
      Pages.renderAsr(asr);
      toast(asr.available ? "离线识别模型可用" : "未检测到模型");
    } catch (e) { toast(e.message); }
  });
  $("#btnBackup").addEventListener("click", () => { window.location.href = "/api/backup"; });
  $("#btnRestore").addEventListener("click", () => $("#restoreFile").click());
  $("#restoreFile").addEventListener("change", async () => {
    const file = $("#restoreFile").files[0];
    if (!file) return;
    const ok = await confirmDialog("导入备份", "导入会覆盖当前课程与学习记录，是否继续？", "覆盖导入", true);
    if (!ok) { $("#restoreFile").value = ""; return; }
    const form = new FormData();
    form.append("backup", file);
    try {
      const res = await api.upload("/api/restore", form);
      toast(`已恢复 ${res.lessons} 节课程`);
      Pages.renderSettings();
    } catch (e) { toast(e.message); }
    $("#restoreFile").value = "";
  });
  $("#btnResetProgress").addEventListener("click", async () => {
    const ok = await confirmDialog("清空学习记录", "会删除所有学习时长、连续打卡和课程进度，课程本身保留。", "清空", true);
    if (!ok) return;
    await api.post("/api/reset", { scope: "progress" });
    toast("学习记录已清空");
    Pages.renderSettings();
  });
  $("#btnResetAll").addEventListener("click", async () => {
    const ok = await confirmDialog("恢复演示课程", "会删除所有课程（包括导入的音频）与生词，并重新载入 8 节演示课。", "确认恢复", true);
    if (!ok) return;
    await api.post("/api/reset", { scope: "all" });
    toast("已恢复演示课程");
    Pages.renderSettings();
  });
};

/* ---------------- 注册 ---------------- */
App.renderers.home = Pages.renderHome;
App.renderers.library = Pages.renderLibrary;
App.renderers.vocab = Pages.renderVocab;
App.renderers.stats = Pages.renderStats;
App.renderers.settings = Pages.renderSettings;

document.addEventListener("DOMContentLoaded", () => {
  Pages.initLibrary();
  Pages.initVocab();
  Pages.initSettings();
});
