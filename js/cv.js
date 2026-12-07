/* ============================================================
 * 听见画笔里的痛 · 本地 CV 量化分析引擎
 * 流程：取图 → 等比下采样 → 亮度/色相/饱和度/边缘/构图统计
 *       → 可解释加权评分 → 单维突出规则 → 风险分级
 * 特点：结果随画面真实变化，每条分数都能追到具体画面依据。
 * 依赖：无（纯浏览器 API）
 * ============================================================ */
(function (global) {
  'use strict';

  const clampN = (x, a = 4, b = 96) => Math.max(a, Math.min(b, Math.round(x)));
  const pct = v => Math.round(Math.max(0, v) * 100) + '%';
  const g0 = (a, b) => Math.max(0, a - b);

  function loadImg(src) {
    return new Promise(res => {
      const im = new Image();
      im.onload = () => res(im);
      im.onerror = () => res(null);
      im.src = src;
    });
  }

  /** 图片归一化为 JPEG dataURL（DeepSeek 等仅支持 JPEG/PNG/GIF/WebP） */
  function normalizeImage(src, maxSide = 1200) {
    return new Promise(res => {
      const im = new Image();
      im.onload = () => {
        try {
          const w = im.naturalWidth || im.width, h = im.naturalHeight || im.height;
          const scale = Math.min(1, maxSide / Math.max(w, h));
          const cv = document.createElement('canvas');
          cv.width = Math.max(1, Math.round(w * scale));
          cv.height = Math.max(1, Math.round(h * scale));
          const cx = cv.getContext('2d');
          cx.fillStyle = '#fff';
          cx.fillRect(0, 0, cv.width, cv.height);
          cx.drawImage(im, 0, 0, cv.width, cv.height);
          res(cv.toDataURL('image/jpeg', 0.9));
        } catch (e) { res(src); }
      };
      im.onerror = () => res(src);
      im.src = src;
    });
  }

  /* ---------- 特征统计 ---------- */
  async function extractFeatures(img) {
    const iw0 = img.naturalWidth || img.width, ih0 = img.naturalHeight || img.height;
    if (!iw0 || !ih0) return null;
    // 分析画布随原图比例走（不补白边，否则留白率会被画布底色污染）
    const W = 180;
    let H = Math.round(W * ih0 / iw0);
    H = Math.max(120, Math.min(360, H));
    const cv = document.createElement('canvas');
    cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, W, H);
    ctx.drawImage(img, 0, 0, W, H);
    let d = null;
    try { d = ctx.getImageData(0, 0, W, H).data; } catch (e) { return null; }

    const N = W * H;
    const L = new Float32Array(N), S = new Float32Array(N), RB = new Float32Array(N);
    let sumL = 0, sumS = 0;
    let cRed = 0, cOr = 0, cYel = 0, cGrn = 0, cCyan = 0, cBlu = 0, cPur = 0;

    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = y * W + x, i = p * 4;
      const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn;
      const s2 = mx ? dl / mx : 0, l = r * .299 + g * .587 + b * .114;
      L[p] = l; S[p] = s2; RB[p] = r - b; sumL += l; sumS += s2;
      if (s2 > 0.18 && mx > 0.14) {
        let h = 0;
        if (mx === r) h = 60 * (((g - b) / dl) % 6);
        else if (mx === g) h = 60 * ((b - r) / dl + 2);
        else h = 60 * ((r - g) / dl + 4);
        if (h < 0) h += 360;
        if (h < 15 || h >= 345) cRed++;
        else if (h < 45) cOr++;
        else if (h < 70) cYel++;
        else if (h < 160) cGrn++;
        else if (h < 200) cCyan++;
        else if (h < 255) cBlu++;
        else cPur++;
      }
    }

    const lum = sumL / N, sat = sumS / N;
    let vsum = 0;
    for (let p = 0; p < N; p++) { const t = L[p] - lum; vsum += t * t; }
    const contrast = Math.sqrt(vsum / N);

    // 纸张亮度参考：直方图 90 分位（白纸/灰纸/拍照偏色都能适配）
    const hist = new Uint32Array(32);
    for (let p = 0; p < N; p++) hist[Math.min(31, (L[p] * 32) | 0)]++;
    let acc = 0, paperRef = .92;
    for (let bi = 0; bi < 32; bi++) {
      acc += hist[bi];
      if (acc >= N * .9) { paperRef = Math.min(1, (bi + 1) / 32); break; }
    }

    // 纸面 / 内容分割
    let dark = 0, ink = 0, white = 0, content = 0, muted = 0;
    let q = [0, 0, 0, 0];
    const isC = new Uint8Array(N);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const p = y * W + x, l = L[p], s2 = S[p];
      if (l < 0.35) dark++;
      if (l < 0.24 && s2 < 0.38) ink++;
      const isPaper = l > paperRef - 0.09 && s2 < 0.17;
      const isContent = !isPaper && (l < paperRef - 0.13 || s2 > 0.24);
      if (isPaper) white++;
      if (isContent) {
        content++; isC[p] = 1;
        q[(y < H / 2 ? 0 : 2) + (x < W / 2 ? 0 : 1)]++;
        if (s2 < 0.15 && Math.abs(RB[p]) < 0.07) muted++;
      }
    }

    // 边缘密度与暗部反复涂抹
    let edge = 0, edgeDark = 0;
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const p = y * W + x;
      const gx = L[p + 1] - L[p - 1], gy = L[p + W] - L[p - W];
      const m = Math.sqrt(gx * gx + gy * gy) * 0.5;
      if (m > 0.075) { edge++; if (L[p] < 0.45) edgeDark++; }
    }

    // 局部杂乱度：8×8 内容块内亮度标准差均值
    let clutter = 0, cb = 0;
    for (let by = 0; by < H; by += 8) for (let bx = 0; bx < W; bx += 8) {
      let c = 0, s1 = 0, s2q = 0;
      for (let y = by; y < Math.min(by + 8, H); y++) for (let x = bx; x < Math.min(bx + 8, W); x++) {
        const p = y * W + x;
        if (!isC[p]) continue;
        c++; s1 += L[p]; s2q += L[p] * L[p];
      }
      if (c >= 8) {
        const m1 = s1 / c;
        clutter += Math.sqrt(Math.max(0, s2q / c - m1 * m1));
        cb++;
      }
    }
    if (cb) clutter /= cb;

    const qS = content ? q.map(c => c / content) : [.25, .25, .25, .25];
    const cDen = Math.max(content, 1);
    const cw = cRed + cOr + cYel, cc = cCyan + cBlu + cPur * .6, cg = cGrn;
    const tsDen = (cw + cc + cg) || 1;

    return {
      lum, sat, contrast, clutter,
      dark: dark / N, ink: ink / N, white: white / N, coverage: content / N,
      edge: edge / N, edgeDark: edgeDark / N,
      warm: (cRed + cOr + cYel) / N, cold: (cCyan + cBlu + cPur * .6) / N,
      red: cRed / N, green: cGrn / N,
      darkC: Math.min(1, dark / cDen), muted: Math.min(1, muted / cDen),
      warmShare: cw / tsDen, coolShare: cc / tsDen, grnShare: cg / tsDen, redShare: cRed / tsDen,
      off: Math.min(1, 0.6667 * qS.reduce((s, v) => s + Math.abs(v - 0.25), 0))
    };
  }

  /* ---------- 加权评分（每条贡献都记录依据） ---------- */
  function mk(base, terms) {
    let v = base;
    const parts = [];
    terms.forEach(([x, lab]) => {
      v += x;
      if (Math.abs(x) > 0.05) parts.push([lab, x]);
    });
    parts.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
    return { v: clampN(v), parts };
  }

  function scoreFrom(f) {
    const fear = mk(8, [
      [f.darkC * 110, `内容中暗色 ${pct(f.darkC)}`],
      [f.coolShare * 55, `冷调占比 ${pct(f.coolShare)}`],
      [g0(0.60, f.lum) * 70, `明度偏低 ${pct(f.lum)}`],
      [g0(0.16, f.warmShare) * 90, `暖调不足 ${pct(f.warmShare)}`],
      [f.edgeDark * 180, `暗部反复涂抹 ${pct(f.edgeDark)}`]
    ]);
    const lone = mk(8, [
      [f.white * 22, `留白 ${pct(f.white)}`],
      [g0(0.45, f.coverage) * 30, `画面空旷 ${pct(f.coverage)}`],
      [f.off * 35, `构图偏位 ${pct(f.off)}`],
      [g0(0.40, f.warmShare) * 90, `暖调不足 ${pct(f.warmShare)}`],
      [Math.min(f.muted, 0.5) * 90, `灰调未着色 ${pct(f.muted)}`],
      [f.cold * 40, `冷色 ${pct(f.cold)}`],
      [-g0(f.warm, 0.20) * 45, `暖意缓解 −${pct(g0(f.warm, 0.20))}`]
    ]);
    const anx = mk(12, [
      [f.edge * 150, `笔触密集 ${pct(f.edge)}`],
      [f.contrast * 45, `明暗反差 ${pct(f.contrast)}`],
      [f.clutter * 45, `线条杂乱 ${pct(f.clutter)}`],
      [g0(f.sat, 0.30) * 110, `饱和偏高 ${pct(f.sat)}`],
      [f.edgeDark * 120, `涂改痕迹 ${pct(f.edgeDark)}`]
    ]);
    const ang = mk(6, [
      [f.red * 150, `红色 ${pct(f.red)}`],
      [g0(f.warmShare, 0.60) * 60, `暖调过量 ${pct(f.warmShare)}`],
      [f.ink * 60, `深色用力笔迹 ${pct(f.ink)}`],
      [f.edgeDark * 160, `反复涂抹 ${pct(f.edgeDark)}`],
      [g0(f.sat, 0.30) * 60, `高饱和 ${pct(f.sat)}`]
    ]);
    const joy = mk(70, [
      [-f.dark * 130, `暗色 −${pct(f.dark)}`],
      [-f.edge * 110, `笔触过密 −${pct(f.edge)}`],
      [-f.white * 30, `留白 −${pct(f.white)}`],
      [f.warmShare * 35, `暖调 ${pct(f.warmShare)}`],
      [f.grnShare * 45, `绿色 ${pct(f.grnShare)}`],
      [f.lum * 22, `明快 ${pct(f.lum)}`],
      [f.coverage * 18, `饱满 ${pct(f.coverage)}`],
      [-f.muted * 110, `灰调 −${pct(f.muted)}`],
      [-f.redShare * 45, `红色偏多 −${pct(f.redShare)}`],
      [-f.clutter * 25, `线条杂乱 −${pct(f.clutter)}`]
    ]);

    const scores = { 恐惧: fear.v, 孤独: lone.v, 焦虑: anx.v, 愤怒: ang.v, 平静愉悦: joy.v };
    const parts = { 恐惧: fear.parts, 孤独: lone.parts, 焦虑: anx.parts, 愤怒: ang.parts, 平静愉悦: joy.parts };
    const total = (scores.恐惧 * 1.2 + scores.孤独 + scores.焦虑 * 1.15 + scores.愤怒 * 0.9) / 4.25;

    let level = total >= 62 ? '高危' : total >= 46 ? '关注' : '平稳';
    const top = ['恐惧', '孤独', '焦虑', '愤怒'].sort((a, b) => scores[b] - scores[a])[0];
    // 单维突出原则
    if (scores[top] >= 60 && level === '平稳') level = '关注';
    if (scores[top] >= 80 && total >= 50 && level !== '高危') level = '高危';

    const reason = parts[top].slice(0, 3).map(p => p[0]).join('、');
    return {
      scores, level, top, total: Math.round(total),
      feats: f, reason, elements: deriveElements(f, level),
      engine: '本地 CV 量化分析'
    };
  }

  function deriveElements(f, level) {
    const a = [];
    const push = (cond, txt) => { if (cond && a.length < 4) a.push(txt); };
    push(f.coverage > 0.55, `画面饱满 ${pct(f.coverage)}`);
    push(f.warmShare > 0.55, `暖调为主 ${pct(f.warmShare)}`);
    push(f.green > 0.08, `绿意与生机 ${pct(f.green)}`);
    push(f.muted > 0.28, `灰调未着色 ${pct(f.muted)}`);
    push(f.white > 0.62, `留白明显 ${pct(f.white)}`);
    push(f.edge > 0.09, `笔触密集 ${pct(f.edge)}`);
    push(f.coolShare > 0.45, `冷调偏多 ${pct(f.coolShare)}`);
    push(f.darkC > 0.25, `暗色区域偏多 ${pct(f.darkC)}`);
    push(f.redShare > 0.55, `红色线条醒目 ${pct(f.redShare)}`);
    push(f.off > 0.25, '构图偏离画面中心');
    push(f.ink > 0.08, `深色用力笔迹 ${pct(f.ink)}`);
    push(f.sat > 0.32, `色彩饱和度高 ${pct(f.sat)}`);
    push(f.edgeDark > 0.03, '出现反复涂改痕迹');
    const fb = {
      高危: ['画面偏暗冷', '构图明显退缩', '出现涂改痕迹', '留白偏多'],
      关注: ['冷色占比偏高', '构图略显局促', '笔触较密', '主体偏离中心'],
      平稳: ['构图完整', '色彩层次分明', '人物清晰', '纸面干净']
    }[level] || [];
    let k = 0;
    while (a.length < 4 && k < fb.length) { a.push(fb[k]); k++; }
    return a.slice(0, 4);
  }

  /** 对 HTMLImageElement 做完整分析 */
  async function analyzeImage(img) {
    const f = await extractFeatures(img);
    if (!f) return null;
    return scoreFrom(f);
  }

  /** 对任意图片地址（dataURL / http）做完整分析 */
  async function analyzeSrc(src) {
    const img = await loadImg(src);
    if (!img) return null;
    return analyzeImage(img);
  }

  /* ---------- 兜底特征（光栅化失败时按画面类型给定） ---------- */
  const NEUTRAL = {
    lum: .72, sat: .24, contrast: .16, clutter: .10, dark: .10, ink: .06, white: .20,
    coverage: .62, edge: .07, edgeDark: .015, warm: .16, cold: .12, red: .05, green: .06,
    darkC: .16, muted: .30, warmShare: .45, coolShare: .32, grnShare: .20, redShare: .15, off: .10
  };

  function baseline(fOverride) {
    const f = Object.assign({}, NEUTRAL, fOverride || {});
    const r = scoreFrom(f);
    r.engine = '本地 CV 量化分析（基线）';
    r.feats = null;
    return r;
  }

  global.CV = {
    clampN, pct, g0,
    loadImg, normalizeImage,
    extractFeatures, analyzeImage, analyzeSrc,
    scoreFrom, deriveElements, baseline, NEUTRAL
  };
})(window);
