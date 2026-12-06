/* 听伴手机版 · 离线声学对比评分（跟读 / 整段复盘）
 *
 * WebView 里没有可用的语音识别接口，因此不依赖 SpeechRecognition：
 * 把录音和原声都转成 MFCC 帧序列，用 DTW 做时间对齐，根据音形相似度、
 * 节奏与覆盖情况给出 0-100 分。原声特征由 tools/build_ref_features.py
 * 预先生成到 ref-features.js，录音只在内存中处理，不上传。
 */
(function () {
  "use strict";

  var SR = 16000;
  var WIN = 400;
  var HOP = 400;
  var NFFT = 512;
  var NMELS = 26;
  var NFEAT = 12;
  var FMIN = 80;
  var FMAX = 7600;
  var VOICE_ENERGY = 12; // 0-100，约 -39dB
  var SIM_GOOD = 0.4;

  var FB = null;
  var WIN_TABLE = null;
  var DCT_TABLE = null;
  var refCache = {};

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function hzToMel(f) {
    return 2595 * Math.log10(1 + f / 700);
  }

  function melToHz(m) {
    return 700 * (Math.pow(10, m / 2595) - 1);
  }

  function buildTables() {
    if (FB) return;
    var bins = new Array(NMELS + 2);
    var lo = hzToMel(FMIN);
    var hi = hzToMel(FMAX);
    for (var i = 0; i < NMELS + 2; i += 1) {
      var hz = melToHz(lo + (hi - lo) * i / (NMELS + 1));
      bins[i] = clamp(Math.floor((NFFT + 1) * hz / SR), 0, NFFT / 2);
    }
    var nBins = NFFT / 2 + 1;
    FB = new Float32Array(NMELS * nBins);
    for (var m = 1; m <= NMELS; m += 1) {
      var left = bins[m - 1];
      var center = Math.max(bins[m], left + 1);
      var right = Math.max(bins[m + 1], center + 1);
      for (var k = left; k < Math.min(center, nBins); k += 1) {
        FB[(m - 1) * nBins + k] = (k - left) / Math.max(1, center - left);
      }
      for (k = center; k < Math.min(right, nBins); k += 1) {
        FB[(m - 1) * nBins + k] = (right - k) / Math.max(1, right - center);
      }
    }
    WIN_TABLE = new Float32Array(WIN);
    for (i = 0; i < WIN; i += 1) {
      WIN_TABLE[i] = 0.54 - 0.46 * Math.cos(2 * Math.PI * i / (WIN - 1));
    }
    DCT_TABLE = new Float32Array(NFEAT * NMELS);
    for (var c = 1; c <= NFEAT; c += 1) {
      for (var n = 0; n < NMELS; n += 1) {
        var value = Math.cos(Math.PI / NMELS * (n + 0.5) * c);
        value *= c === 0 ? Math.sqrt(1 / NMELS) : Math.sqrt(2 / NMELS);
        DCT_TABLE[(c - 1) * NMELS + n] = value;
      }
    }
  }

  function fft(re, im) {
    var n = re.length;
    for (var i = 1, j = 0; i < n; i += 1) {
      var bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        var tr = re[i]; re[i] = re[j]; re[j] = tr;
        var ti = im[i]; im[i] = im[j]; im[j] = ti;
      }
    }
    for (var len = 2; len <= n; len <<= 1) {
      var ang = -2 * Math.PI / len;
      var wr = Math.cos(ang);
      var wi = Math.sin(ang);
      var half = len >> 1;
      for (i = 0; i < n; i += len) {
        var cr = 1;
        var ci = 0;
        for (var k = 0; k < half; k += 1) {
          var ur = re[i + k];
          var ui = im[i + k];
          var vr = re[i + k + half] * cr - im[i + k + half] * ci;
          var vi = re[i + k + half] * ci + im[i + k + half] * cr;
          re[i + k] = ur + vr;
          im[i + k] = ui + vi;
          re[i + k + half] = ur - vr;
          im[i + k + half] = ui - vi;
          var ncr = cr * wr - ci * wi;
          ci = cr * wi + ci * wr;
          cr = ncr;
        }
      }
    }
  }

  function computeFeatures(input) {
    buildTables();
    var x = input;
    if (!x || !x.length) {
      return { frames: new Float32Array(0), energy: new Uint8Array(0), count: 0, hop: HOP, voiced: 0, peakRms: 0 };
    }
    if (x.length < WIN) {
      var padded = new Float32Array(WIN);
      padded.set(x);
      x = padded;
    }
    var count = 1 + Math.floor((x.length - WIN) / HOP);
    var feat = new Float32Array(count * NFEAT);
    var energy = new Uint8Array(count);
    var db = new Float32Array(count);
    var raw = new Float32Array(count);
    var re = new Float32Array(NFFT);
    var im = new Float32Array(NFFT);
    var power = new Float32Array(NFFT / 2 + 1);
    var logmel = new Float32Array(NMELS);
    var nBins = NFFT / 2 + 1;
    var maxDb = -Infinity;
    var peakRms = 0;
    var f;
    var i;
    var m;
    var k;

    for (f = 0; f < count; f += 1) {
      var off = f * HOP;
      var sumSq = 0;
      for (i = 0; i < WIN; i += 1) {
        var sample = x[off + i];
        sumSq += sample * sample;
        re[i] = sample * WIN_TABLE[i];
      }
      var rms = Math.sqrt(sumSq / WIN);
      raw[f] = rms;
      if (rms > peakRms) peakRms = rms;
      for (i = WIN; i < NFFT; i += 1) re[i] = 0;
      for (i = 0; i < NFFT; i += 1) im[i] = 0;
      fft(re, im);
      for (k = 0; k < nBins; k += 1) {
        power[k] = re[k] * re[k] + im[k] * im[k];
      }
      for (m = 0; m < NMELS; m += 1) {
        var acc = 0;
        var base = m * nBins;
        for (k = 0; k < nBins; k += 1) acc += power[k] * FB[base + k];
        logmel[m] = Math.log(acc + 1e-8);
      }
      for (var c = 0; c < NFEAT; c += 1) {
        acc = 0;
        base = c * NMELS;
        for (m = 0; m < NMELS; m += 1) acc += logmel[m] * DCT_TABLE[base + m];
        feat[f * NFEAT + c] = acc;
      }
    }

    // 倒谱均值归一化，去掉说话人和录音设备带来的整体偏移
    for (c = 0; c < NFEAT; c += 1) {
      var mean = 0;
      for (f = 0; f < count; f += 1) mean += feat[f * NFEAT + c];
      mean /= count || 1;
      for (f = 0; f < count; f += 1) feat[f * NFEAT + c] -= mean;
    }
    // 每帧单位化，之后用余弦相似度比较
    for (f = 0; f < count; f += 1) {
      var norm = 0;
      var start = f * NFEAT;
      for (c = 0; c < NFEAT; c += 1) norm += feat[start + c] * feat[start + c];
      norm = Math.sqrt(norm);
      if (norm > 1e-6) {
        for (c = 0; c < NFEAT; c += 1) feat[start + c] /= norm;
      }
    }
    for (f = 0; f < count; f += 1) {
      var value = raw[f] > 0 ? 20 * Math.log10(raw[f] + 1e-9) : -90;
      db[f] = value;
      if (value > maxDb) maxDb = value;
    }
    var voiced = 0;
    for (f = 0; f < count; f += 1) {
      var rel = maxDb > -Infinity ? db[f] - maxDb : -90;
      var e = Math.round(clamp((rel + 45) / 45, 0, 1) * 100);
      energy[f] = e;
      if (e >= VOICE_ENERGY) voiced += 1;
    }
    return { frames: feat, energy: energy, count: count, hop: HOP, voiced: voiced, peakRms: peakRms };
  }

  function countVoiced(energy) {
    var n = 0;
    for (var i = 0; i < energy.length; i += 1) if (energy[i] >= VOICE_ENERGY) n += 1;
    return n;
  }

  function sliceFeatures(obj, a, b) {
    a = clamp(a | 0, 0, obj.count);
    b = clamp(b | 0, a, obj.count);
    var frames = new Float32Array((b - a) * NFEAT);
    frames.set(obj.frames.subarray(a * NFEAT, b * NFEAT));
    var energy = obj.energy.slice(a, b);
    return {
      frames: frames, energy: energy, count: b - a, hop: obj.hop,
      voiced: countVoiced(energy), peakRms: obj.peakRms || 0,
    };
  }

  function trimFeatures(obj, threshold) {
    var thr = threshold == null ? VOICE_ENERGY : threshold;
    var a = 0;
    var b = obj.count;
    while (a < b && obj.energy[a] < thr) a += 1;
    while (b > a && obj.energy[b - 1] < thr) b -= 1;
    if (a >= b) return { features: sliceFeatures(obj, 0, 0), start: a, end: b };
    return { features: sliceFeatures(obj, a, b), start: a, end: b };
  }

  function poolFeatures(obj, factor) {
    if (factor <= 1 || obj.count < factor * 2) return obj;
    var n = Math.floor(obj.count / factor);
    var frames = new Float32Array(n * NFEAT);
    var energy = new Uint8Array(n);
    for (var f = 0; f < n; f += 1) {
      var norm = 0;
      for (var c = 0; c < NFEAT; c += 1) {
        var acc = 0;
        for (var k = 0; k < factor; k += 1) acc += obj.frames[(f * factor + k) * NFEAT + c];
        acc /= factor;
        frames[f * NFEAT + c] = acc;
        norm += acc * acc;
      }
      norm = Math.sqrt(norm);
      if (norm > 1e-6) {
        for (c = 0; c < NFEAT; c += 1) frames[f * NFEAT + c] /= norm;
      }
      var maxE = 0;
      for (k = 0; k < factor; k += 1) maxE = Math.max(maxE, obj.energy[f * factor + k]);
      energy[f] = maxE;
    }
    return {
      frames: frames, energy: energy, count: n, hop: obj.hop * factor,
      voiced: countVoiced(energy), peakRms: obj.peakRms || 0,
    };
  }

  function dotAt(a, b, ai, bi) {
    var sum = 0;
    var a0 = ai * NFEAT;
    var b0 = bi * NFEAT;
    for (var c = 0; c < NFEAT; c += 1) sum += a[a0 + c] * b[b0 + c];
    return sum;
  }

  function dtw(ref, got) {
    var n = (ref.length / NFEAT) | 0;
    var m = (got.length / NFEAT) | 0;
    if (!n || !m) return null;
    var cols = m + 1;
    var dist = new Float32Array((n + 1) * cols);
    dist.fill(Infinity);
    dist[0] = 0;
    for (var i = 1; i <= n; i += 1) {
      var row = i * cols;
      var prev = (i - 1) * cols;
      for (var j = 1; j <= m; j += 1) {
        var d = 1 - dotAt(ref, got, i - 1, j - 1);
        var best = dist[prev + j - 1];
        if (dist[prev + j] < best) best = dist[prev + j];
        if (dist[row + j - 1] < best) best = dist[row + j - 1];
        dist[row + j] = d + best;
      }
    }
    var refIdx = [];
    var gotIdx = [];
    var sims = [];
    i = n;
    var j = m;
    while (i > 0 && j > 0) {
      refIdx.push(i - 1);
      gotIdx.push(j - 1);
      sims.push(dotAt(ref, got, i - 1, j - 1));
      var diag = dist[(i - 1) * cols + (j - 1)];
      var up = dist[(i - 1) * cols + j];
      var left = dist[i * cols + (j - 1)];
      if (diag <= up && diag <= left) { i -= 1; j -= 1; }
      else if (up <= left) { i -= 1; }
      else { j -= 1; }
    }
    refIdx.reverse();
    gotIdx.reverse();
    sims.reverse();
    return { n: n, m: m, refIdx: refIdx, gotIdx: gotIdx, sims: sims };
  }

  function summarize(refObj, gotObj, path) {
    var refEnergy = refObj.energy;
    var sum = 0;
    var voicedFrames = 0;
    var good = 0;
    for (var k = 0; k < path.sims.length; k += 1) {
      var ri = path.refIdx[k];
      if (refEnergy[ri] < VOICE_ENERGY) continue;
      var s = path.sims[k];
      voicedFrames += 1;
      sum += s;
      if (s >= SIM_GOOD) good += 1;
    }
    if (!voicedFrames) {
      voicedFrames = path.sims.length || 1;
      good = 0;
      sum = 0;
      for (k = 0; k < path.sims.length; k += 1) sum += path.sims[k];
    }
    var meanSim = sum / voicedFrames;
    var coverage = good / voicedFrames;
    var refVoiced = Math.max(1, refObj.voiced || countVoiced(refEnergy));
    var gotVoiced = Math.max(0, gotObj.voiced || countVoiced(gotObj.energy));
    var ratio = gotVoiced / refVoiced;
    var durScore = ratio < 0.6 ? clamp(ratio / 0.6, 0, 1)
      : ratio > 1.8 ? clamp(1 - (ratio - 1.8) / 1.7, 0, 1) : 1;
    var simScore = clamp((meanSim - 0.18) / 0.64, 0, 1);
    var covScore = clamp(coverage / 0.85, 0, 1);
    var score = Math.round(simScore * 100 * (0.7 + 0.3 * covScore) * (0.75 + 0.25 * durScore));
    return {
      score: clamp(score, 0, 100),
      meanSim: meanSim,
      coverage: coverage,
      ratio: ratio,
      dims: {
        similarity: Math.round(simScore * 100),
        rhythm: Math.round(durScore * 100),
        completeness: Math.round(covScore * 100),
      },
    };
  }

  function buildTips(m, gotObj) {
    var tips = [];
    if (gotObj && gotObj.peakRms && gotObj.peakRms < 0.012) {
      tips.push("录音音量偏低，靠近麦克风再读一遍。");
    }
    if (m.meanSim < 0.42) {
      tips.push("与原声的音形差异较大，可先跟读慢速原声，注意元音和词尾辅音。");
    }
    if (m.coverage < 0.6) {
      tips.push("有较多时间没有对上原声，试着一句一句完整读完，不要跳句。");
    }
    if (m.dims && m.dims.content < 45) {
      tips.push("这段录音与当前句的匹配度偏低，确认跟读的是当前句，并尽量读完整。");
    }
    if (m.ratio < 0.55) {
      tips.push("录音明显短于原句，可能漏读了后半部分。");
    } else if (m.ratio > 1.8) {
      tips.push("停顿偏多或语速偏慢，试着把句子连起来读。");
    }
    if (m.score >= 85) {
      tips.push("完成度很好，可以尝试下一句或提高语速。");
    }
    if (!tips.length) {
      tips.push("整体不错，再对照原声把弱读和连读磨一磨。");
    }
    return tips;
  }

  function segmentSimilarity(path, parts) {
    var out = [];
    var len = path.sims.length;
    if (!len) return out;
    var size = Math.max(1, Math.ceil(len / parts));
    for (var start = 0; start < len; start += size) {
      var sum = 0;
      var end = Math.min(len, start + size);
      for (var k = start; k < end; k += 1) sum += path.sims[k];
      var avg = sum / (end - start);
      out.push(Math.round(clamp((avg - 0.15) / 0.7, 0, 1) * 100));
    }
    return out;
  }

  function b64ToBytes(text) {
    var bin = atob(text);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function loadRef(lessonId, voiceKey) {
    var cacheKey = lessonId + "|" + voiceKey;
    if (refCache[cacheKey]) return refCache[cacheKey];
    var root = window.TM_REF;
    var lesson = root && root.lessons && root.lessons[lessonId];
    var voice = lesson && lesson.voicings && lesson.voicings[voiceKey];
    if (!voice || !voice.feat || !voice.frames) return null;
    var bytes = b64ToBytes(voice.feat);
    var signed = new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length);
    var frames = new Float32Array(signed.length);
    for (var i = 0; i < signed.length; i += 1) frames[i] = signed[i] / 127;
    var energy = b64ToBytes(voice.energy || "");
    var obj = {
      frames: frames,
      energy: energy,
      count: voice.frames,
      hop: root.hop || HOP,
      voiced: countVoiced(energy),
      peakRms: 1,
    };
    refCache[cacheKey] = obj;
    return obj;
  }

  var lessonMap = null;
  var cuePoolCache = {};
  var lessonPoolCache = {};

  function getLesson(lessonId) {
    if (!lessonMap) {
      lessonMap = {};
      var lessons = (window.TM_DATA && window.TM_DATA.lessons) || [];
      for (var i = 0; i < lessons.length; i += 1) lessonMap[lessons[i].id] = lessons[i];
    }
    return lessonMap[lessonId] || null;
  }

  function pooledCue(lessonId, voiceKey, index, factor) {
    var key = lessonId + "|" + voiceKey + "|" + index + "|" + factor;
    if (cuePoolCache[key]) return cuePoolCache[key];
    var ref = loadRef(lessonId, voiceKey);
    var lesson = getLesson(lessonId);
    if (!ref || !lesson) return null;
    var range = cueFrameRange(lesson, voiceKey, index, ref.count, ref.hop);
    var cue = trimFeatures(sliceFeatures(ref, range[0], range[1])).features;
    if (cue.count < 2) return null;
    var pooled = poolFeatures(cue, factor);
    cuePoolCache[key] = pooled;
    return pooled;
  }

  function pooledLesson(lessonId, voiceKey, factor) {
    var key = lessonId + "|" + voiceKey + "|" + factor;
    if (lessonPoolCache[key]) return lessonPoolCache[key];
    var ref = loadRef(lessonId, voiceKey);
    if (!ref) return null;
    var pooled = poolFeatures(ref, factor);
    lessonPoolCache[key] = pooled;
    return pooled;
  }

  function dtwMean(refFrames, gotFrames) {
    var path = dtw(refFrames, gotFrames);
    if (!path || !path.sims.length) return -1;
    var sum = 0;
    for (var i = 0; i < path.sims.length; i += 1) sum += path.sims[i];
    return sum / path.sims.length;
  }

  /* 同一音色下，找出“最像用户这段录音”的其他句子。
     如果目标句不是最像的，说明读的内容可能不对，后续会扣分。 */
  function bestDistractorSim(lessonId, voiceKey, cueIndex, userPooled) {
    var root = window.TM_REF;
    var best = -1;
    if (!root || !root.lessons) return 0;
    var ids = Object.keys(root.lessons);
    for (var i = 0; i < ids.length; i += 1) {
      var lesson = getLesson(ids[i]);
      if (!lesson) continue;
      var cues = lesson.cues || [];
      for (var idx = 0; idx < cues.length; idx += 1) {
        if (ids[i] === lessonId && idx === cueIndex) continue;
        var cue = pooledCue(ids[i], voiceKey, idx, 2);
        if (!cue) continue;
        var sim = dtwMean(cue.frames, userPooled.frames);
        if (sim > best) best = sim;
      }
    }
    return best < 0 ? 0 : best;
  }

  function bestOtherLessonSim(lessonId, voiceKey, userPooled) {
    var root = window.TM_REF;
    var best = -1;
    if (!root || !root.lessons) return 0;
    var ids = Object.keys(root.lessons);
    for (var i = 0; i < ids.length; i += 1) {
      if (ids[i] === lessonId) continue;
      var ref = pooledLesson(ids[i], voiceKey, 4);
      if (!ref) continue;
      var sim = dtwMean(ref.frames, userPooled.frames);
      if (sim > best) best = sim;
    }
    return best < 0 ? 0 : best;
  }

  function pickVoice(ref, wanted) {
    if (!ref) return null;
    if (ref.voicings[wanted]) return wanted;
    var keys = Object.keys(ref.voicings);
    return keys.length ? keys[0] : null;
  }

  function readArrayBuffer(blob) {
    if (blob.arrayBuffer) return blob.arrayBuffer();
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(new Error("读取录音失败")); };
      reader.readAsArrayBuffer(blob);
    });
  }

  function mono(buffer) {
    var channels = buffer.numberOfChannels || 1;
    var length = buffer.length;
    var out = new Float32Array(length);
    for (var c = 0; c < channels; c += 1) {
      var data = buffer.getChannelData(c);
      for (var i = 0; i < length; i += 1) out[i] += data[i] / channels;
    }
    if (buffer.sampleRate && Math.abs(buffer.sampleRate - SR) > 1) {
      out = resample(out, buffer.sampleRate, SR);
    }
    return out;
  }

  function resample(input, from, to) {
    var ratio = from / to;
    var length = Math.max(1, Math.floor(input.length / ratio));
    var out = new Float32Array(length);
    for (var i = 0; i < length; i += 1) {
      var pos = i * ratio;
      var idx = Math.floor(pos);
      var frac = pos - idx;
      var a = input[idx] || 0;
      var b = input[idx + 1] == null ? a : input[idx + 1];
      out[i] = a * (1 - frac) + b * frac;
    }
    return out;
  }

  function decodeWithOffline(buffer) {
    return new Promise(function (resolve, reject) {
      var OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OAC) { reject(new Error("no offline audio")); return; }
      var ctx;
      try { ctx = new OAC(1, SR, SR); } catch (e) { reject(e); return; }
      var done = false;
      function ok(buf) { if (!done) { done = true; resolve(mono(buf)); } }
      function fail(err) { if (!done) { done = true; reject(err || new Error("解码失败")); } }
      try {
        var maybe = ctx.decodeAudioData(buffer.slice(0), ok, fail);
        if (maybe && typeof maybe.then === "function") maybe.then(ok, fail);
      } catch (e) {
        fail(e);
      }
    });
  }

  function decodeWithLive(buffer) {
    return new Promise(function (resolve, reject) {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) { reject(new Error("当前环境不支持音频分析")); return; }
      var ctx;
      try { ctx = new AC(); } catch (e) { reject(e); return; }
      var done = false;
      function ok(buf) {
        if (done) return;
        done = true;
        try { resolve(mono(buf)); } finally { if (ctx.close) ctx.close(); }
      }
      function fail(err) {
        if (done) return;
        done = true;
        if (ctx.close) ctx.close();
        reject(err || new Error("解码失败"));
      }
      try {
        var maybe = ctx.decodeAudioData(buffer.slice(0), ok, fail);
        if (maybe && typeof maybe.then === "function") maybe.then(ok, fail);
      } catch (e) {
        fail(e);
      }
    });
  }

  function decodeAudio(blob) {
    return readArrayBuffer(blob).then(function (buffer) {
      return decodeWithOffline(buffer).catch(function () {
        return decodeWithLive(buffer);
      });
    });
  }

  function cueFrameRange(lesson, voiceKey, index, count, hop) {
    var voicings = lesson && lesson.voicings || {};
    var info = voicings[voiceKey] || {};
    var times = info.times || [];
    var t = times[index] || [0, 0];
    var a = clamp(Math.floor(Number(t[0]) * SR / hop), 0, count);
    var b = clamp(Math.ceil(Number(t[1]) * SR / hop), a + 1, count);
    return [a, b];
  }

  function analyzeShadow(lesson, voiceKey, cueIndex, blob) {
    return decodeAudio(blob).then(function (samples) {
      var user = computeFeatures(samples);
      if (user.voiced < 3) {
        throw new Error("没有检测到有效语音，请靠近麦克风重录");
      }
      var ref = loadRef(lesson.id, voiceKey);
      if (!ref) throw new Error("缺少本课原声特征，请重新打包 APP");
      var range = cueFrameRange(lesson, voiceKey, cueIndex, ref.count, ref.hop);
      var refCue = trimFeatures(sliceFeatures(ref, range[0], range[1])).features;
      var userTrim = trimFeatures(user).features;
      if (refCue.count < 2 || userTrim.count < 2) {
        throw new Error("录音太短，请完整读出当前句");
      }
      var path = dtw(refCue.frames, userTrim.frames);
      if (!path) throw new Error("评分失败，请重录");
      var m = summarize(refCue, userTrim, path);

      // 与同音色的其他句子比较，目标句应当“最像”。读错内容时目标句会被别的句子压过。
      var userPool = poolFeatures(userTrim, 2);
      var targetSim = dtwMean(poolFeatures(refCue, 2).frames, userPool.frames);
      var bestOther = bestDistractorSim(lesson.id, voiceKey, cueIndex, userPool);
      var margin = targetSim - bestOther;
      var content = clamp(0.5 + margin / 0.15, 0, 1);
      m.score = Math.round(m.score * (0.3 + 0.7 * content));
      m.dims.content = Math.round(content * 100);

      return {
        ok: true,
        score: clamp(m.score, 0, 100),
        dims: m.dims,
        meanSim: m.meanSim,
        coverage: m.coverage,
        ratio: m.ratio,
        contentMargin: margin,
        segments: segmentSimilarity(path, 10),
        tips: buildTips(m, user),
        seconds: userTrim.count * userTrim.hop / SR,
      };
    });
  }

  function analyzeReview(lesson, voiceKey, blob) {
    return decodeAudio(blob).then(function (samples) {
      var user = computeFeatures(samples);
      if (user.voiced < 4) {
        throw new Error("没有检测到有效语音，请靠近麦克风重录");
      }
      var ref = loadRef(lesson.id, voiceKey);
      if (!ref) throw new Error("缺少本课原声特征，请重新打包 APP");
      var refPooled = poolFeatures(ref, 2);
      var userTrim = trimFeatures(user).features;
      var userPooled = poolFeatures(userTrim, 2);
      var path = dtw(refPooled.frames, userPooled.frames);
      if (!path) throw new Error("评分失败，请重录");
      var m = summarize(refPooled, userPooled, path);

      var simAt = new Float32Array(refPooled.count);
      var gotAt = new Int32Array(refPooled.count);
      simAt.fill(-1);
      gotAt.fill(-1);
      for (var k = 0; k < path.sims.length; k += 1) {
        var ri = path.refIdx[k];
        simAt[ri] = path.sims[k];
        gotAt[ri] = path.gotIdx[k];
      }
      var cues = lesson.cues || [];
      var coverage = [];
      for (var idx = 0; idx < cues.length; idx += 1) {
        var range = cueFrameRange(lesson, voiceKey, idx, refPooled.count, refPooled.hop);
        var voiced = 0;
        var good = 0;
        var minGot = 1e9;
        var maxGot = -1;
        for (var i = range[0]; i < range[1]; i += 1) {
          if (refPooled.energy[i] < VOICE_ENERGY) continue;
          voiced += 1;
          var sim = simAt[i] >= 0 ? simAt[i] : -1;
          if (sim >= SIM_GOOD) good += 1;
          var g = gotAt[i];
          if (g >= 0) {
            if (g < minGot) minGot = g;
            if (g > maxGot) maxGot = g;
          }
        }
        var cov = 100;
        if (voiced >= 3) {
          var span = maxGot >= minGot && maxGot >= 0 ? maxGot - minGot + 1 : 0;
          var spanRatio = span / voiced;
          var timeFactor = clamp(spanRatio / 0.55, 0, 1);
          cov = Math.round(100 * (good / voiced) * timeFactor);
        }
        coverage.push({ idx: idx, text: cues[idx] ? cues[idx].en : "", coverage: clamp(cov, 0, 100) });
      }
      var avg = coverage.length
        ? Math.round(coverage.reduce(function (a, c) { return a + c.coverage; }, 0) / coverage.length)
        : 0;

      // 整段录音与各课原声比较，确认读的是本课内容而不是别的课。
      var userPool4 = poolFeatures(userTrim, 4);
      var targetSim = dtwMean(poolFeatures(ref, 4).frames, userPool4.frames);
      var bestOther = bestOtherLessonSim(lesson.id, voiceKey, userPool4);
      var margin = targetSim - bestOther;
      var content = clamp(0.5 + margin / 0.2, 0, 1);
      m.score = Math.round(m.score * (0.35 + 0.65 * content));
      m.dims.content = Math.round(content * 100);

      return {
        ok: true,
        score: clamp(m.score, 0, 100),
        dims: m.dims,
        meanSim: m.meanSim,
        coverage: m.coverage,
        ratio: m.ratio,
        contentMargin: margin,
        avgCoverage: avg,
        cue_coverage: coverage,
        tips: buildTips(m, user),
        seconds: userTrim.count * userTrim.hop / SR,
      };
    });
  }

  window.TMScore = {
    analyzeShadow: analyzeShadow,
    analyzeReview: analyzeReview,
    computeFeatures: computeFeatures,
    _loadRef: loadRef,
    _slice: sliceFeatures,
    _trim: trimFeatures,
    _pool: poolFeatures,
    _cueRange: cueFrameRange,
    _dtw: dtw,
    _dtwMean: dtwMean,
    _bestDistractorSim: bestDistractorSim,
    _bestOtherLessonSim: bestOtherLessonSim,
    _summarize: summarize,
    _internal: { SR: SR, WIN: WIN, HOP: HOP, NFFT: NFFT, NMELS: NMELS, NFEAT: NFEAT, VOICE_ENERGY: VOICE_ENERGY },
  };
})();
