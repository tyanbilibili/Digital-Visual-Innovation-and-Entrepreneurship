/* ============================================================
 * 听见画笔里的痛 · 应用逻辑
 * 架构：hash 路由 + localStorage 本地优先存储
 * 角色：患儿端（采集） / 医护端（管理），可互相切换
 * 依赖：CV（js/cv.js）
 * ============================================================ */
(function () {
  'use strict';

  /* ================= 工具 ================= */
  const $ = s => document.querySelector(s);
  const $$ = s => [...document.querySelectorAll(s)];
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const fmtDate = ts => {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fmtDay = ts => {
    const d = new Date(ts);
    return `${d.getMonth() + 1}/${pad(d.getDate())}`;
  };
  const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  let toastTimer;
  function toast(msg, type) {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'on ' + (type || '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.className = ''), 2600);
  }

  /* ================= 数据层 ================= */
  const KEY = { patients: 'mp_patients', records: 'mp_records', config: 'mp_config' };
  const DEF_CFG = {
    mode: 'cv', base: '', key: '', model: '',
    pin: '1234', lastRole: '', curPatient: '', sampleOpen: false
  };

  const DB = {
    patients: [],
    records: [],
    cfg: Object.assign({}, DEF_CFG),
    load() {
      try {
        const p = localStorage.getItem(KEY.patients);
        const r = localStorage.getItem(KEY.records);
        const c = localStorage.getItem(KEY.config);
        this.patients = p ? JSON.parse(p) : [];
        this.records = r ? JSON.parse(r) : [];
        if (c) this.cfg = Object.assign({}, DEF_CFG, JSON.parse(c));
      } catch (e) {
        this.patients = []; this.records = [];
      }
    },
    save() {
      try {
        localStorage.setItem(KEY.patients, JSON.stringify(this.patients));
        localStorage.setItem(KEY.records, JSON.stringify(this.records));
        localStorage.setItem(KEY.config, JSON.stringify(this.cfg));
      } catch (e) {
        // 空间不足：先丢缩略图
        this.records.forEach(r => { r.thumb = null; });
        try {
          localStorage.setItem(KEY.records, JSON.stringify(this.records));
          toast('本地存储空间有限，画作缩略图未保存', 'err');
        } catch (e2) {
          toast('本地存储已满，请清理后重试', 'err');
        }
      }
    },
    /* --- 患儿 --- */
    addPatient(p) {
      if (!p.id) return null;
      if (this.patients.some(x => x.id === p.id)) return null;
      p.createdAt = Date.now();
      this.patients.push(p);
      this.save();
      return p;
    },
    updatePatient(id, patch) {
      const p = this.patients.find(x => x.id === id);
      if (!p) return null;
      Object.assign(p, patch);
      this.save();
      return p;
    },
    removePatient(id) {
      this.patients = this.patients.filter(x => x.id !== id);
      this.records = this.records.filter(r => r.patientId !== id);
      if (this.cfg.curPatient === id) this.cfg.curPatient = '';
      this.save();
    },
    getPatient(id) { return this.patients.find(x => x.id === id) || null; },
    /* --- 记录 --- */
    addRecord(rec) {
      rec.id = uid('R');
      rec.ts = rec.ts || Date.now();
      this.records.push(rec);
      while (this.records.length > 80) this.records.shift();
      this.save();
      return rec;
    },
    getRecord(id) { return this.records.find(r => r.id === id) || null; },
    recordsOf(pid) {
      return this.records.filter(r => r.patientId === pid).sort((a, b) => a.ts - b.ts);
    },
    removeRecords(ids) {
      this.records = this.records.filter(r => !ids.includes(r.id));
      this.save();
    }
  };

  /* ================= 统计口径 ================= */
  const DIMS = ['恐惧', '孤独', '焦虑', '愤怒', '平静愉悦'];
  const levelCls = lv => lv === '高危' ? 'red' : lv === '关注' ? 'amber' : 'green';
  const levelTagCls = lv => lv === '高危' ? 'r' : lv === '关注' ? 'a' : 'g';
  const levelOf = score => score >= 62 ? '高危' : score >= 46 ? '关注' : '平稳';
  const riskOf = rep => (typeof rep.total === 'number') ? rep.total
    : Math.round(['恐惧', '孤独', '焦虑', '愤怒'].reduce((s, d) => s + (rep.scores[d] || 0), 0) / 4);
  const dominantOf = sc => DIMS.slice().sort((a, b) => (sc[b] || 0) - (sc[a] || 0))[0];
  const topNegOf = sc => ['恐惧', '孤独', '焦虑', '愤怒'].sort((a, b) => (sc[b] || 0) - (sc[a] || 0))[0];

  /* ================= 干预话术库 ================= */
  const ADVICE = {
    高危: t => `今日重点访视：该患儿画面呈现明显${t}倾向。建议责任护士增加一次床边陪伴，先共情再治疗，暂缓非必要操作，必要时请心理科会诊。`,
    关注: t => `画面提示轻中度${t}信号。建议今日查房时放慢语速、先聊画再治疗，用绘画延续话题，观察明日画作变化。`,
    平稳: () => '情绪状态平稳，画作色彩与构图积极。可将画作贴于床头作为正向激励，延续每日一画的采集习惯。'
  };
  const SCRIPTS = {
    高危: ['“这幅画里颜色有点暗，可以和姐姐说说，是有什么担心的事吗？”', '“不管发生什么，姐姐都会陪着你，我们慢慢来，不着急。”'],
    关注: ['“你画了这么多线条呀，能给我讲讲画里发生了什么吗？”', '“今天想不想换个亮一点的颜色试试？姐姐陪你一起画。”'],
    平稳: ['“你的画里有太阳还有房子，看起来今天心情不错呀！”', '“把它贴在床头好不好？明天再画一幅给姐姐看好吗？”']
  };
  const TIPS = {
    高危: '孩子近期情绪压力较大，请多用拥抱和陪伴代替追问，今晚可一起读一本轻松的绘本，避免讨论病情。',
    关注: '建议今晚放下手机，陪孩子画 10 分钟画，多问“画里发生了什么”，少问“你今天疼不疼”。',
    平稳: '孩子状态不错，可将今日画作拍照留存，一周后对比情绪变化，继续保持每日亲子共画的习惯。'
  };
  const ELEM_FB = {
    高危: ['画面偏暗冷', '人物较小且靠边', '出现涂改痕迹', '留白偏多'],
    关注: ['冷色占比偏高', '构图略显局促', '笔触较密', '主体偏离中心'],
    平稳: ['色彩明快温暖', '房树人结构完整', '人物手拉手', '画面饱满']
  };

  /* ================= 示例画作（练习用） ================= */
  const ART = {
    a: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 400'><rect width='300' height='400' fill='#fffdf6'/><circle cx='238' cy='62' r='32' fill='#ffd54f'/><g stroke='#ffd54f' stroke-width='4' stroke-linecap='round'><line x1='238' y1='14' x2='238' y2='24'/><line x1='238' y1='100' x2='238' y2='110'/><line x1='190' y1='62' x2='200' y2='62'/><line x1='276' y1='62' x2='286' y2='62'/></g><rect x='42' y='152' width='108' height='88' rx='6' fill='#ffcc80' stroke='#8d6e63' stroke-width='4'/><path d='M32 156 L96 108 L160 156 Z' fill='#ef5350' stroke='#8d6e63' stroke-width='4'/><rect x='84' y='196' width='28' height='44' fill='#8d6e63'/><rect x='54' y='170' width='24' height='22' fill='#81d4fa' stroke='#8d6e63' stroke-width='3'/><rect x='118' y='170' width='24' height='22' fill='#81d4fa' stroke='#8d6e63' stroke-width='3'/><circle cx='208' cy='186' r='32' fill='#66bb6a'/><rect x='203' y='214' width='10' height='38' fill='#8d6e63'/><g stroke='#5d4037' stroke-width='4' fill='none' stroke-linecap='round'><circle cx='72' cy='300' r='15' fill='#ffab91'/><line x1='72' y1='315' x2='72' y2='352'/><line x1='72' y1='327' x2='55' y2='340'/><line x1='72' y1='327' x2='89' y2='340'/><line x1='72' y1='352' x2='61' y2='378'/><line x1='72' y1='352' x2='83' y2='378'/></g><g stroke='#5d4037' stroke-width='4' fill='none' stroke-linecap='round'><circle cx='126' cy='305' r='13' fill='#ffcc80'/><line x1='126' y1='318' x2='126' y2='350'/><line x1='126' y1='329' x2='112' y2='340'/><line x1='126' y1='329' x2='140' y2='340'/><line x1='126' y1='350' x2='117' y2='375'/><line x1='126' y1='350' x2='135' y2='375'/></g><path d='M0 386 Q75 368 150 384 T300 380 L300 400 L0 400 Z' fill='#a5d6a7'/></svg>`,
    b: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 400'><rect width='300' height='400' fill='#f4f7fb'/><circle cx='72' cy='58' r='24' fill='#b3e5fc'/><g fill='#7986cb' opacity='.55'><ellipse cx='44' cy='22' rx='24' ry='8'/><ellipse cx='96' cy='34' rx='20' ry='7'/><ellipse cx='248' cy='26' rx='26' ry='9'/></g><g stroke='#9fa8da' stroke-width='3' stroke-linecap='round' opacity='.7'><line x1='22' y1='62' x2='36' y2='86'/><line x1='62' y1='72' x2='76' y2='96'/><line x1='102' y1='62' x2='116' y2='86'/><line x1='142' y1='52' x2='156' y2='76'/><line x1='222' y1='56' x2='236' y2='80'/></g><rect x='0' y='330' width='300' height='70' fill='#c5e1a5'/><rect x='96' y='170' width='108' height='158' fill='#d7ccc8' stroke='#6d4c41' stroke-width='4'/><path d='M86 174 L150 118 L214 174 Z' fill='#8d6e63' stroke='#5d4037' stroke-width='4'/><rect x='133' y='250' width='34' height='78' fill='#4e342e'/><rect x='108' y='196' width='28' height='28' fill='#ffe082' stroke='#6d4c41' stroke-width='3'/><rect x='164' y='196' width='28' height='28' fill='#ffe082' stroke='#6d4c41' stroke-width='3'/><g><circle cx='56' cy='292' r='12' fill='#ffcc80'/><line x1='56' y1='304' x2='56' y2='334' stroke='#5d4037' stroke-width='4' stroke-linecap='round'/><line x1='56' y1='314' x2='44' y2='324' stroke='#5d4037' stroke-width='4' stroke-linecap='round'/><line x1='56' y1='314' x2='68' y2='324' stroke='#5d4037' stroke-width='4' stroke-linecap='round'/></g><g opacity='.5'><circle cx='246' cy='300' r='11' fill='#cfd8dc'/><line x1='246' y1='311' x2='246' y2='340' stroke='#78909c' stroke-width='3' stroke-linecap='round'/><line x1='246' y1='320' x2='236' y2='330' stroke='#78909c' stroke-width='3' stroke-linecap='round'/><line x1='246' y1='320' x2='256' y2='330' stroke='#78909c' stroke-width='3' stroke-linecap='round'/></g></svg>`,
    c: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 400'><rect width='300' height='400' fill='#fff8f2'/><rect x='0' y='322' width='300' height='78' fill='#ffcc80'/><circle cx='150' cy='208' r='50' fill='#ff8a80' stroke='#c62828' stroke-width='4'/><path d='M128 198 q8 10 16 0 M156 198 q8 10 16 0' stroke='#c62828' stroke-width='4' fill='none' stroke-linecap='round'/><path d='M132 230 q18 15 36 0' stroke='#c62828' stroke-width='4' fill='none' stroke-linecap='round'/><g stroke='#c62828' stroke-width='5' stroke-linecap='round'><line x1='150' y1='130' x2='150' y2='110'/><line x1='204' y1='158' x2='221' y2='144'/><line x1='96' y1='158' x2='79' y2='144'/><line x1='210' y1='222' x2='230' y2='229'/><line x1='90' y1='222' x2='70' y2='229'/></g><circle cx='150' cy='104' r='8' fill='#ffd54f' stroke='#c62828' stroke-width='3'/><g fill='#a1887f'><rect x='32' y='252' width='68' height='68' rx='8'/><rect x='200' y='252' width='68' height='68' rx='8'/></g><g stroke='#6d4c41' stroke-width='3' fill='none'><rect x='44' y='264' width='19' height='19'/><rect x='70' y='264' width='19' height='19'/><rect x='44' y='291' width='45' height='19'/><rect x='212' y='264' width='44' height='17'/><rect x='212' y='289' width='19' height='21'/><rect x='239' y='289' width='17' height='21'/></g></svg>`,
    d: `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 300 400'><rect width='300' height='400' fill='#eef2f7'/><g fill='#5c6b7a' opacity='.85'><ellipse cx='82' cy='52' rx='56' ry='25'/><ellipse cx='152' cy='38' rx='64' ry='23'/><ellipse cx='228' cy='58' rx='52' ry='21'/><ellipse cx='112' cy='72' rx='46' ry='17'/></g><g stroke='#7e93a8' stroke-width='3.5' stroke-linecap='round' opacity='.8'><line x1='32' y1='102' x2='18' y2='140'/><line x1='74' y1='110' x2='60' y2='148'/><line x1='120' y1='100' x2='106' y2='138'/><line x1='166' y1='114' x2='152' y2='152'/><line x1='214' y1='102' x2='200' y2='140'/><line x1='260' y1='114' x2='246' y2='152'/><line x1='48' y1='152' x2='34' y2='190'/><line x1='98' y1='160' x2='84' y2='198'/><line x1='150' y1='152' x2='136' y2='190'/><line x1='202' y1='164' x2='188' y2='202'/></g><rect x='38' y='238' width='116' height='118' fill='#b0bec5' stroke='#607d8b' stroke-width='4'/><rect x='54' y='254' width='38' height='34' fill='#eceff1' stroke='#607d8b' stroke-width='3'/><rect x='102' y='254' width='38' height='34' fill='#eceff1' stroke='#607d8b' stroke-width='3'/><rect x='54' y='300' width='38' height='34' fill='#cfd8dc' stroke='#607d8b' stroke-width='3'/><rect x='102' y='300' width='38' height='34' fill='#cfd8dc' stroke='#607d8b' stroke-width='3'/><g><circle cx='234' cy='318' r='12' fill='#c8b8a8'/><path d='M222 330 h24 v26 h-24 z' fill='#8d8079'/><line x1='226' y1='356' x2='222' y2='380' stroke='#8d8079' stroke-width='4' stroke-linecap='round'/><line x1='239' y1='356' x2='243' y2='380' stroke='#8d8079' stroke-width='4' stroke-linecap='round'/><line x1='222' y1='337' x2='210' y2='348' stroke='#8d8079' stroke-width='4' stroke-linecap='round'/><line x1='245' y1='337' x2='257' y2='348' stroke='#8d8079' stroke-width='4' stroke-linecap='round'/></g><path d='M0 382 L300 376 L300 400 L0 400 Z' fill='#90a4ae'/></svg>`
  };

  /* ================= 图形绘制 ================= */
  function drawRadar(svg, scores) {
    const vb = (svg.getAttribute('viewBox') || '0 0 300 212').split(/\s+/).map(Number);
    const cx = vb[2] / 2, cy = vb[3] / 2 - 2, R = Math.min(vb[2], vb[3]) * 0.352;
    const fs = 10.5 * (vb[2] / 300);
    const pt = (i, r) => {
      const a = -Math.PI / 2 + i * 2 * Math.PI / 5;
      return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    };
    let g = '';
    [0.25, 0.5, 0.75, 1].forEach(k => {
      const p = DIMS.map((_, i) => pt(i, R * k).join(',')).join(' ');
      g += `<polygon points="${p}" fill="none" stroke="#E5EDF5" stroke-width="1"/>`;
    });
    DIMS.forEach((_, i) => {
      const [x, y] = pt(i, R);
      g += `<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#E5EDF5"/>`;
    });
    DIMS.forEach((d, i) => {
      const [x, y] = pt(i, R + R * 0.26);
      const anch = Math.abs(x - cx) < 8 ? 'middle' : (x > cx ? 'start' : 'end');
      g += `<text x="${x}" y="${y + 4}" text-anchor="${anch}" font-size="${fs}">${d}</text>`;
    });
    const vp = DIMS.map((d, i) => pt(i, R * Math.max(6, (scores[d] || 0)) / 100).join(',')).join(' ');
    g += `<polygon class="poly" points="${vp}" fill="rgba(47,184,154,.28)" stroke="#1E9B80" stroke-width="2.5" stroke-linejoin="round"/>`;
    DIMS.forEach((d, i) => {
      const v = scores[d] || 0;
      const [x, y] = pt(i, R * v / 100);
      g += `<circle class="poly" cx="${x}" cy="${y}" r="3.5" fill="#1E9B80" stroke="#fff" stroke-width="1.5"/>`;
    });
    DIMS.forEach((d, i) => {
      const v = scores[d] || 0;
      const [x, y] = pt(i, R + R * 0.26);
      const anch = Math.abs(x - cx) < 8 ? 'middle' : (x > cx ? 'start' : 'end');
      g += `<text class="val" x="${x}" y="${y + fs * 1.6}" text-anchor="${anch}" font-size="${fs * 0.95}">${v}</text>`;
    });
    svg.innerHTML = g;
    svg.classList.remove('go');
    requestAnimationFrame(() => setTimeout(() => svg.classList.add('go'), 50));
  }

  function drawTrend(svg, data, labels, lv) {
    if (!svg) return;
    const pts = (data && data.length) ? data.slice() : [30, 30];
    const n = pts.length;
    const vb = (svg.getAttribute('viewBox') || '0 0 640 216').split(/\s+/).map(Number);
    const W = vb[2], H = vb[3], k = W / 640;
    const L = 40 * k + 8, R = 14 * k + 6, T = 18 * k + 8, B = 30 * k + 12;
    const X = i => n === 1 ? (L + W - L - R) / 2 : L + i * (W - L - R) / (n - 1);
    const Y = v => T + (100 - v) / 100 * (H - T - B);
    const lineC = lv === '高危' ? '#E5484D' : lv === '关注' ? '#F5A524' : '#2F7FBF';
    const fs = Math.max(8, 11 * k);
    let g = `<defs>
      <linearGradient id="tg" x1="0" y1="0" x2="1" y2="0">
        <stop offset="0%" stop-color="#9FE8D8"/><stop offset="100%" stop-color="${lineC}"/>
      </linearGradient>
      <linearGradient id="ta" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="rgba(47,184,154,.30)"/><stop offset="100%" stop-color="rgba(47,184,154,0)"/>
      </linearGradient>
    </defs>`;
    [0, 50, 100].forEach(v => {
      g += `<line class="tgrid" x1="${L}" y1="${Y(v)}" x2="${W - R}" y2="${Y(v)}"/>`;
      g += `<text class="tax" x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="${fs}">${v}</text>`;
    });
    g += `<line class="tthr" stroke="#F5A524" x1="${L}" y1="${Y(46)}" x2="${W - R}" y2="${Y(46)}"/>`;
    g += `<line class="tthr" stroke="#E5484D" x1="${L}" y1="${Y(62)}" x2="${W - R}" y2="${Y(62)}"/>`;
    if (n >= 2) {
      let d = `M${X(0).toFixed(1)},${Y(pts[0]).toFixed(1)}`;
      for (let i = 1; i < n; i++) {
        const mx = ((X(i - 1) + X(i)) / 2).toFixed(1);
        d += ` C${mx},${Y(pts[i - 1]).toFixed(1)} ${mx},${Y(pts[i]).toFixed(1)} ${X(i).toFixed(1)},${Y(pts[i]).toFixed(1)}`;
      }
      g += `<path d="${d} L${X(n - 1).toFixed(1)},${Y(0)} L${X(0).toFixed(1)},${Y(0)} Z" fill="url(#ta)" opacity="0" style="animation:fadeIn .9s 1s forwards"/>`;
      g += `<path d="${d}" fill="none" stroke="url(#tg)" stroke-width="${3 * Math.max(.7, k)}" stroke-linecap="round" stroke-linejoin="round" style="stroke-dasharray:1600;stroke-dashoffset:1600;animation:tdraw 1.5s .2s forwards cubic-bezier(.4,0,.2,1)"/>`;
    }
    const showEvery = n > 7 ? Math.ceil(n / 6) : 1;
    pts.forEach((v, i) => {
      const last = i === n - 1;
      const col = v >= 62 ? '#E5484D' : v >= 46 ? '#F5A524' : '#2F7FBF';
      const lab = (labels && labels[i]) || (i + 1);
      g += `<circle class="tdot ${last ? 'tlast' : ''}" cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="${(last ? 6 : 4.5) * Math.max(.75, k)}" fill="${col}" style="animation-delay:${(0.8 + i * 0.1).toFixed(2)}s"><title>${esc(lab)} · 风险分 ${v}</title></circle>`;
      if (last || n <= 5) g += `<text class="tval" x="${X(i).toFixed(1)}" y="${(Y(v) - 11 * k).toFixed(1)}" font-size="${fs}" style="animation-delay:${(1 + i * 0.1).toFixed(2)}s">${v}</text>`;
      if (i % showEvery === 0 || last) g += `<text class="tax" x="${X(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="${fs}">${esc(lab)}</text>`;
    });
    svg.innerHTML = g;
    // 动画关键帧
    if (!document.getElementById('trendKF')) {
      const st = document.createElement('style');
      st.id = 'trendKF';
      st.textContent = '@keyframes tdraw{to{stroke-dashoffset:0}}';
      document.head.appendChild(st);
    }
  }

  /* ================= 路由 ================= */
  const VIEWS = {
    role: 'v-role', patient: 'v-patient', doctor: 'v-doctor',
    analyze: 'v-analyze', report: 'v-report', patdetail: 'v-patdetail', cam: 'v-cam'
  };
  function showView(id) {
    $$('.view').forEach(v => v.classList.toggle('on', v.id === id));
  }
  function showPage(viewId, pageId) {
    $$('#' + viewId + ' .page').forEach(p => p.classList.toggle('on', p.id === pageId));
    const bar = $('#' + viewId + ' .tabbar');
    if (bar) [...bar.children].forEach(b => b.classList.toggle('on', b.dataset.page === pageId));
  }
  function navTo(hash) {
    if (location.hash === hash) route();
    else location.hash = hash;
  }

  let curReportId = '', curReportFrom = 'p', curPatId = '';

  function route() {
    const segs = (location.hash || '#/').replace(/^#\/?/, '').split('/').filter(Boolean);

    if (segs.length === 0) {
      showView(VIEWS.role);
      document.body.classList.remove('role-patient', 'role-doctor');
      return;
    }
    const side = segs[0];

    if (side === 'p') {
      enterPatient();
      if (segs[1] === 'report' && segs[2]) {
        curReportId = segs[2]; curReportFrom = 'p';
        renderReportView(DB.getRecord(segs[2]), 'p');
        showView(VIEWS.report);
        return;
      }
      const page = segs[1] === 'archive' ? 'p-archive' : segs[1] === 'me' ? 'p-me' : 'p-home';
      if (page === 'p-home') renderPatientHome();
      if (page === 'p-archive') renderArchive();
      if (page === 'p-me') renderPatientMe();
      showPage(VIEWS.patient, page);
      showView(VIEWS.patient);
      return;
    }

    if (side === 'd') {
      if (!authDoctor()) return;
      enterDoctor();
      if (segs[1] === 'report' && segs[2]) {
        curReportId = segs[2]; curReportFrom = 'd';
        renderReportView(DB.getRecord(segs[2]), 'd');
        showView(VIEWS.report);
        return;
      }
      if (segs[1] === 'patient' && segs[2]) {
        curPatId = segs[2];
        renderPatientDetail(segs[2]);
        showView(VIEWS.patdetail);
        return;
      }
      const page = segs[1] === 'patients' ? 'd-patients' : segs[1] === 'settings' ? 'd-settings' : 'd-board';
      if (page === 'd-board') renderBoard();
      if (page === 'd-patients') renderPatients();
      if (page === 'd-settings') renderSettings();
      showPage(VIEWS.doctor, page);
      showView(VIEWS.doctor);
      return;
    }
    showView(VIEWS.role);
  }

  function enterPatient() {
    document.body.classList.add('role-patient');
    document.body.classList.remove('role-doctor');
    if (DB.cfg.lastRole !== 'patient') { DB.cfg.lastRole = 'patient'; DB.save(); }
  }
  function enterDoctor() {
    document.body.classList.add('role-doctor');
    document.body.classList.remove('role-patient');
    if (DB.cfg.lastRole !== 'doctor') { DB.cfg.lastRole = 'doctor'; DB.save(); }
  }

  /* ================= 医护端 PIN ================= */
  let doctorAuthed = false;
  function authDoctor() {
    if (doctorAuthed) return true;
    openPin();
    return false;
  }
  let pinBuf = '';
  function openPin() {
    pinBuf = '';
    openSheet(`
      <h3>🩺 医护工作台</h3>
      <p class="desc">请输入医护端口令以查看患儿情绪档案。<br>默认口令 <code>1234</code>，可在医护端设置中修改。</p>
      <div class="pin-dots" id="pinDots"><i></i><i></i><i></i><i></i></div>
      <div class="pin-pad" id="pinPad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-k="${n}">${n}</button>`).join('')}
        <button data-k="clear" class="wide">清空</button>
        <button data-k="0">0</button>
        <button data-k="del" class="wide">删除</button>
      </div>
      <div class="sheet-btns">
        <button class="btn btn-ghost" onclick="App.closeSheet()">返回</button>
      </div>
    `);
    $('#pinPad').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      const k = b.dataset.k;
      if (k === 'clear') pinBuf = '';
      else if (k === 'del') pinBuf = pinBuf.slice(0, -1);
      else if (pinBuf.length < 4) pinBuf += k;
      renderPinDots();
      if (pinBuf.length === 4) {
        if (pinBuf === DB.cfg.pin) {
          doctorAuthed = true;
          closeSheet();
          toast('欢迎回来', 'ok');
          navTo('#/d');
        } else {
          toast('口令不正确', 'err');
          pinBuf = '';
          setTimeout(renderPinDots, 350);
        }
      }
    });
  }
  function renderPinDots() {
    const dots = $('#pinDots');
    if (!dots) return;
    [...dots.children].forEach((d, i) => d.classList.toggle('on', i < pinBuf.length));
  }

  /* ================= 通用弹层 ================= */
  function openSheet(html) {
    $('#sheetBody').innerHTML = html;
    $('#sheetMask').classList.add('on');
  }
  function closeSheet() {
    $('#sheetMask').classList.remove('on');
  }
  $('#sheetMask').addEventListener('click', e => {
    if (e.target.id === 'sheetMask') closeSheet();
  });

  function confirmSheet(title, desc, okText, onOk, danger) {
    openSheet(`
      <h3>${esc(title)}</h3>
      <p class="desc">${desc}</p>
      <div class="sheet-btns">
        <button class="btn btn-ghost" id="cfCancel">取消</button>
        <button class="btn ${danger ? 'btn-danger-ghost' : 'btn-primary'}" id="cfOk">${esc(okText)}</button>
      </div>
    `);
    $('#cfCancel').onclick = closeSheet;
    $('#cfOk').onclick = () => { closeSheet(); onOk && onOk(); };
  }

  /* ================= 画作选择状态 ================= */
  let selArt = { type: 'none', artKey: null, dataURL: null };

  function setSelArt(patch) {
    selArt = Object.assign({ type: 'none', artKey: null, dataURL: null }, patch);
  }
  function artHTML() {
    if (selArt.dataURL) return `<img src="${selArt.dataURL}" alt="">`;
    if (selArt.artKey && ART[selArt.artKey]) return ART[selArt.artKey];
    return '';
  }

  /* ================= 患儿端 · 首页 ================= */
  function renderPatientHome() {
    const pats = DB.patients;
    const curId = DB.cfg.curPatient;
    const cur = DB.getPatient(curId);
    if (cur) {
      $('#pBarTitle').textContent = cur.alias || cur.id;
      $('#pBarSub').textContent = `${cur.id} · ${cur.age ? cur.age + '岁 · ' : ''}${cur.ward || '血液科'}`;
    } else {
      $('#pBarTitle').textContent = '小画家';
      $('#pBarSub').textContent = '今天也要开心画画呀';
    }

    const picker = pats.length ? `
      <div class="sec-title">这是谁的画呀？</div>
      <div class="picker-row" id="pickerRow">
        ${pats.map(p => `<button class="p-chip ${p.id === curId ? 'on' : ''}" data-pid="${esc(p.id)}">${esc(p.id)}${p.alias ? ' · ' + esc(p.alias) : ''}</button>`).join('')}
        <button class="p-chip add" id="addPatQuick">＋ 新增</button>
      </div>` : `
      <div class="sec-title">这是谁的画呀？</div>
      <div class="card">
        <h3><span class="sq"></span>先登记一位小画家</h3>
        <p>还没有登记任何患儿。可以在这里<b>快速新建</b>，或让护士在医护工作台登记完整档案。</p>
        <button class="btn btn-mint sm" id="addPatQuick" style="margin-top:12px">＋ 快速新建小画家</button>
      </div>`;

    const preview = selArt.type !== 'none' ? `
      <div class="card" style="display:flex;gap:12px;align-items:center">
        <div class="arch-thumb" style="width:72px;height:92px">${artHTML()}</div>
        <div style="flex:1;min-width:0">
          <b style="font-size:14px">已选好画作</b>
          <p style="font-size:11.5px;color:var(--sub);margin-top:4px">
            ${selArt.type === 'cam' ? '拍照采集' : selArt.type === 'album' ? '相册导入' : '示例练习'}
            · 将按真实画面分析
          </p>
        </div>
        <button class="btn btn-ghost sm" id="clearArt">更换</button>
      </div>` : '';

    $('#p-home').innerHTML = `
      <div class="hi-card">
        <div class="glow g1"></div><div class="glow g2"></div>
        <h2>今天，<br>把心里的感觉<em>画出来</em></h2>
        <p>不用说话，不用害怕。画完之后，小助手会悄悄读懂你的画，告诉爸爸妈妈和护士姐姐你现在需要什么。</p>
      </div>
      ${picker}
      <div class="sec-title">把画交给小助手</div>
      <div class="src-grid">
        <button class="src-card" id="srcCam">
          <div class="ic">📷</div><b>拍照</b><small>现场拍下真实画作</small>
        </button>
        <button class="src-card" id="srcAlbum">
          <div class="ic">🖼</div><b>相册选择</b><small>手机里已有的照片</small>
        </button>
      </div>
      <div class="sample-wrap">
        <button class="sample-toggle" id="sampleToggle">
          ${DB.cfg.sampleOpen ? '▾' : '▸'} 没有画纸？用示例试一试
        </button>
        <div class="sample-grid ${DB.cfg.sampleOpen ? 'on' : ''}" id="sampleGrid">
          ${Object.keys(ART).map(k => `
            <button class="samp ${selArt.artKey === k ? 'on' : ''}" data-art="${k}">
              ${ART[k]}<span class="cap">示例 ${k.toUpperCase()}</span>
            </button>`).join('')}
        </div>
      </div>
      ${preview}
      <button class="btn btn-primary" id="startAnalyze" style="margin-top:6px">开始分析这幅画 →</button>
      <p class="note">分析过程完全在本机完成 · 画作不上传服务器</p>
    `;

    $('#pickerRow') && $('#pickerRow').addEventListener('click', e => {
      const b = e.target.closest('.p-chip');
      if (!b) return;
      if (b.id === 'addPatQuick') { openPatientForm(null, renderPatientHome); return; }
      DB.cfg.curPatient = b.dataset.pid;
      DB.save();
      renderPatientHome();
    });
    $('#addPatQuick') && ($('#addPatQuick').onclick = () => openPatientForm(null, renderPatientHome));
    $('#srcCam').onclick = openCam;
    $('#srcAlbum').onclick = () => $('#fileIn').click();
    $('#sampleToggle').onclick = () => {
      DB.cfg.sampleOpen = !DB.cfg.sampleOpen;
      DB.save();
      renderPatientHome();
    };
    $('#sampleGrid').addEventListener('click', e => {
      const b = e.target.closest('.samp');
      if (!b) return;
      setSelArt({ type: 'sample', artKey: b.dataset.art });
      renderPatientHome();
      toast('已选择示例画作 ' + b.dataset.art.toUpperCase(), 'ok');
    });
    $('#clearArt') && ($('#clearArt').onclick = () => {
      setSelArt({});
      renderPatientHome();
    });
    $('#startAnalyze').onclick = startAnalyze;
  }

  /* ================= 患者表单（新建 / 编辑） ================= */
  function openPatientForm(pid, after) {
    const p = pid ? DB.getPatient(pid) : null;
    openSheet(`
      <h3>${p ? '编辑小画家' : '登记小画家'}</h3>
      <p class="desc">用于把画作与情绪档案归属到具体患儿。编号在病区内唯一，例如 <code>B-07</code>。</p>
      <div class="field-row">
        <div class="field">
          <label>患儿编号 *</label>
          <input id="fPid" placeholder="如 B-07" value="${p ? esc(p.id) : ''}" ${p ? 'disabled' : ''}>
        </div>
        <div class="field">
          <label>昵称 / 姓名</label>
          <input id="fAlias" placeholder="如 小太阳" value="${p ? esc(p.alias || '') : ''}">
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label>年龄</label>
          <input id="fAge" type="number" min="1" max="18" placeholder="5" value="${p && p.age ? p.age : ''}">
        </div>
        <div class="field">
          <label>床号</label>
          <input id="fBed" placeholder="如 12 床" value="${p ? esc(p.bed || '') : ''}">
        </div>
      </div>
      <div class="field">
        <label>病区</label>
        <input id="fWard" placeholder="如 血液科三病房" value="${p ? esc(p.ward || '') : ''}">
      </div>
      <div class="sheet-btns">
        <button class="btn btn-ghost" id="pfCancel">取消</button>
        <button class="btn btn-mint" id="pfSave">${p ? '保存修改' : '登记'}</button>
      </div>
    `);
    $('#pfCancel').onclick = closeSheet;
    $('#pfSave').onclick = () => {
      const id = $('#fPid').value.trim();
      const alias = $('#fAlias').value.trim();
      const age = parseInt($('#fAge').value, 10) || 0;
      const bed = $('#fBed').value.trim();
      const ward = $('#fWard').value.trim();
      if (!id) { toast('请填写患儿编号', 'err'); return; }
      if (p) {
        DB.updatePatient(p.id, { alias, age, bed, ward });
        toast('已保存', 'ok');
      } else {
        const r = DB.addPatient({ id, alias, age, bed, ward });
        if (!r) { toast('该编号已存在', 'err'); return; }
        DB.cfg.curPatient = id;
        DB.save();
        toast('已登记 ' + id, 'ok');
      }
      closeSheet();
      after && after();
    };
  }

  /* ================= 相机 ================= */
  let camStream = null;
  function openCamView() { showView(VIEWS.cam); }
  async function openCam() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast('当前环境不支持摄像头，已为你打开相册选择', 'err');
      $('#fileIn').click();
      return;
    }
    try {
      camStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false
      });
    } catch (err) {
      const why = err && err.name === 'NotAllowedError' ? '摄像头权限被拒绝'
        : err && err.name === 'NotFoundError' ? '未检测到摄像头'
          : err && err.name === 'NotReadableError' ? '摄像头被其他程序占用'
            : ((err && err.message) || '未知错误');
      toast('无法打开摄像头（' + why + '），可改用相册选择', 'err');
      return;
    }
    const v = $('#camVideo');
    v.srcObject = camStream;
    try { await v.play(); } catch (e) { }
    openCamView();
  }
  function closeCam() {
    const v = $('#camVideo');
    if (v) { try { v.pause(); } catch (e) { } v.srcObject = null; }
    if (camStream) { camStream.getTracks().forEach(t => t.stop()); camStream = null; }
    navTo('#/p');
  }
  async function shoot() {
    const v = $('#camVideo');
    if (!camStream || !v.videoWidth || !v.videoHeight) {
      toast('摄像头尚未就绪，请稍候再按快门', 'err');
      return;
    }
    const cv = document.createElement('canvas');
    cv.width = v.videoWidth; cv.height = v.videoHeight;
    cv.getContext('2d').drawImage(v, 0, 0, cv.width, cv.height);
    const raw = cv.toDataURL('image/jpeg', 0.92);
    const norm = await CV.normalizeImage(raw, 1400);
    setSelArt({ type: 'cam', dataURL: norm });
    closeCam();
    toast('拍照成功，将按这张照片做真实画面分析', 'ok');
    renderPatientHome();
  }
  $('#camClose').onclick = closeCam;
  $('#camShot').onclick = shoot;
  $('#camAlt').onclick = () => { closeCam(); $('#fileIn').click(); };

  $('#fileIn').addEventListener('change', e => {
    const f = e.target.files[0];
    if (!f) return;
    const rd = new FileReader();
    rd.onload = async () => {
      const norm = await CV.normalizeImage(rd.result, 1400);
      setSelArt({ type: 'album', dataURL: norm });
      renderPatientHome();
      toast('画作已载入，将按真实画面分析', 'ok');
    };
    rd.readAsDataURL(f);
    e.target.value = '';
    navTo('#/p');
  });

  /* ================= 分析流程 ================= */
  async function startAnalyze() {
    if (!DB.cfg.curPatient || !DB.getPatient(DB.cfg.curPatient)) {
      toast('请先选择或登记小画家', 'err');
      return;
    }
    if (selArt.type === 'none') {
      toast('请先拍照、选择相册，或用示例试一试', 'err');
      return;
    }
    const btn = $('#startAnalyze');
    if (btn) btn.disabled = true;

    $('#anaArt').innerHTML = artHTML();
    const useApi = DB.cfg.mode === 'api' && DB.cfg.base && DB.cfg.key && DB.cfg.model;
    $('#anaEngine').textContent = useApi ? '调用多模态大模型进行推理' : '本地 CV 特征 → 情绪词库映射';
    showView(VIEWS.analyze);

    const steps = $$('#anaSteps .ana-step');
    steps.forEach(s => s.classList.remove('on', 'done'));
    $('#anaBar').style.width = '0%';

    const t0 = performance.now();
    let report = null, apiErr = null;
    const featP = (async () => {
      const img = await CV.loadImg(selArt.dataURL || ('data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
        (ART[selArt.artKey] || ART.a).replace(/^<svg(\s)/, '<svg width="600" height="800"$1'))));
      return img ? await CV.analyzeImage(img) : null;
    })().catch(() => null);

    for (let i = 0; i < steps.length; i++) {
      if (i > 0) steps[i - 1].classList.add('done');
      steps[i].classList.add('on');
      $('#anaBar').style.width = ((i + 1) / steps.length * 100) + '%';
      if (i === 3 && useApi) {
        apiAnalysis().then(r => { report = r; }).catch(e => { apiErr = e; });
      }
      await new Promise(r => setTimeout(r, 1000));
    }
    if (useApi) {
      const waitStart = performance.now();
      while (report === null && apiErr === null && performance.now() - waitStart < 42000) {
        if (performance.now() - waitStart > 5000) $('#anaEngine').textContent = '大模型推理中，请稍候…';
        await new Promise(r => setTimeout(r, 300));
      }
    }
    steps[steps.length - 1].classList.add('done');

    const pack = await featP;
    if (report === null && apiErr !== null) {
      toast('API 调用失败（' + String(apiErr.message).slice(0, 32) + '），已回退本地分析', 'err');
    }
    if (report === null) report = pack || CV.baseline();
    else if (pack) {
      report.feats = pack.feats;
      report.reason = pack.reason;
      report.reasonTop = pack.top;
      report.total = pack.total;
      if (!report.elements || !report.elements.length) report.elements = pack.elements;
    }

    const cost = ((performance.now() - t0) / 1000).toFixed(1);
    // 归一化报告字段
    report.elements = report.elements || [];
    report.script = report.script || [];
    report.advice = report.advice || (ADVICE[report.level] ? ADVICE[report.level](report.top) : '');
    report.parentTip = report.parentTip || (TIPS[report.level] || '');
    report.engine = report.engine || '本地 CV 量化分析';

    const rec = DB.addRecord({
      patientId: DB.cfg.curPatient,
      artKey: selArt.type === 'sample' ? selArt.artKey : null,
      thumb: selArt.dataURL || null,
      cost,
      report
    });
    if (btn) btn.disabled = false;
    curReportId = rec.id;
    curReportFrom = 'p';
    renderReportView(rec, 'p');
    showView(VIEWS.report);
  }

  /* ================= 报告视图（双端共用） ================= */
  function renderReportView(rec, from) {
    if (!rec) {
      toast('未找到该记录', 'err');
      navTo(from === 'd' ? '#/d' : '#/p');
      return;
    }
    const rep = rec.report;
    const pat = DB.getPatient(rec.patientId);
    const lv = rep.level;
    const badge = $('#repBadge');
    badge.textContent = lv;
    badge.className = 'badge ' + levelCls(lv);
    $('#repTitle').textContent = from === 'd' ? '患儿情绪报告' : '画作情绪分析报告';
    $('#repSub').textContent =
      `${pat ? (pat.alias ? pat.alias + ' · ' : '') + pat.id : rec.patientId}` +
      `${pat && pat.age ? ' · ' + pat.age + '岁' : ''}` +
      `${pat && pat.ward ? ' · ' + pat.ward : ''} · ${fmtDate(rec.ts)}`;

    // 与上次对比
    const hist = DB.recordsOf(rec.patientId);
    const earlier = hist.filter(r => r.ts < rec.ts);
    const prev = earlier.length ? earlier[earlier.length - 1] : null;
    let deltaHTML = '';
    if (prev) {
      const rNow = riskOf(rep), rPrev = riskOf(prev.report);
      const dR = rNow - rPrev;
      const jNow = rep.scores['平静愉悦'] || 0, jPrev = prev.report.scores['平静愉悦'] || 0;
      const dJ = jNow - jPrev;
      deltaHTML = `
        <div class="delta-row">
          <span class="delta ${dR < 0 ? 'good' : dR > 0 ? 'bad' : 'flat'}">风险分 较上次 ${dR > 0 ? '↑' : dR < 0 ? '↓' : '→'} ${Math.abs(dR)}</span>
          <span class="delta ${dJ > 0 ? 'good' : dJ < 0 ? 'bad' : 'flat'}">平静愉悦 较上次 ${dJ > 0 ? '↑' : dJ < 0 ? '↓' : '→'} ${Math.abs(dJ)}</span>
          <span class="delta flat">上次 ${fmtDate(prev.ts)}</span>
        </div>`;
    } else {
      deltaHTML = `<div class="delta-row"><span class="delta flat">首次采集 · 已建立情绪档案基线</span></div>`;
    }

    // 关键词
    const kws = DIMS.map(d => ({ d, v: rep.scores[d] || 0 })).sort((a, b) => b.v - a.v).slice(0, 3);
    const kwHTML = kws.map(k => {
      const c = (k.d !== '平静愉悦') && k.v >= 60 ? 'r' : (k.d !== '平静愉悦') && k.v >= 40 ? 'w' : 'g';
      return `<span class="kw chip ${c}">${k.d} ${k.v}</span>`;
    }).join('');

    // 特征卡
    let featHTML = '';
    if (rep.feats) {
      const f = rep.feats;
      const rows = [
        ['内容暗色比', f.darkC, 2.0], ['灰调未着色', f.muted, 1.6], ['留白比例', f.white, 1.25],
        ['暖调占比', f.warmShare, 1.25], ['冷调占比', f.coolShare, 1.6], ['笔触密度', f.edge, 4.0]
      ];
      featHTML = `
        <div class="card">
          <h3><span class="sq" style="background:var(--blue)"></span>画面量化特征</h3>
          <div class="feat-list">
            ${rows.map(([lab, v, k]) => `
              <div class="feat">
                <span>${lab}</span>
                <span class="bar"><i data-w="${Math.max(2, Math.min(100, Math.round(v * k * 100)))}"></i></span>
                <span class="v">${CV.pct(v)}</span>
              </div>`).join('')}
          </div>
          ${rep.reason ? `<div class="feat-reason">主要依据（${esc(rep.reasonTop || rep.top || '综合')}）：${esc(rep.reason)}。<br>口径：按原图比例下采样 → 亮度/色相/边缘/构图统计 → 加权映射五维情绪。</div>` : ''}
        </div>`;
    }

    const els = (rep.elements && rep.elements.length) ? rep.elements : (ELEM_FB[lv] || []);
    const scripts = (rep.script && rep.script.length) ? rep.script : (SCRIPTS[lv] || []);
    const advice = rep.advice || (ADVICE[lv] ? ADVICE[lv](rep.top) : '');
    const tip = rep.parentTip || TIPS[lv] || '';

    $('#repBody').innerHTML = `
      ${deltaHTML}
      <div class="kw-row">${kwHTML}</div>
      <div class="radar-card">
        <h4>情绪雷达 · 五维画像</h4>
        <svg class="radar" id="radarSvg" width="300" height="212" viewBox="0 0 300 212"></svg>
      </div>
      ${featHTML}
      <div class="card">
        <h3><span class="sq"></span>画面元素解读</h3>
        <div style="display:flex;flex-wrap:wrap;gap:8px">
          ${els.map(e => `<span class="chip ${levelTagCls(lv) === 'r' ? 'r' : levelTagCls(lv) === 'a' ? 'w' : 'g'}">${esc(e)}</span>`).join('')}
        </div>
      </div>
      <div class="card" style="background:linear-gradient(135deg,#EFFAF6,#EEF6FE);border-color:#D5EDE4">
        <h3><span class="sq" style="background:var(--mint)"></span>给医护的建议</h3>
        <p><b>【${lv}】</b>${esc(advice)}</p>
      </div>
      <div class="card">
        <h3><span class="sq" style="background:var(--yellow)"></span>查房话术（可直接照说）</h3>
        ${scripts.map(s => `<div class="script-line">${esc(s)}</div>`).join('')}
      </div>
      <div class="card">
        <h3><span class="sq" style="background:var(--coral)"></span>给家长的小贴士</h3>
        <div class="tip-line">${esc(tip)}</div>
      </div>
      <div class="act-grid">
        <button class="btn btn-mint" id="repPrint">🖨 导出报告</button>
        ${from === 'd'
        ? `<button class="btn btn-blue" id="repToPat">👶 查看患儿档案</button>`
        : `<button class="btn btn-blue" id="repToArch">📁 查看画册</button>`}
      </div>
      <div class="act-grid" style="margin-top:0">
        ${from === 'd'
        ? `<button class="btn btn-ghost" id="repBack2">← 返回工作台</button>`
        : `<button class="btn btn-ghost" id="repAgain">🎨 再画一幅</button>`}
        <button class="btn btn-ghost" id="repDel">🗑 删除记录</button>
      </div>
      <p class="note">本报告为非医疗诊断类情绪观察工具，仅供临床辅助参考，<br>最终判断与干预方案由主管医护决定。</p>
    `;

    drawRadar($('#radarSvg'), rep.scores);
    requestAnimationFrame(() => {
      $$('#repBody .feat .bar i').forEach(el => { el.style.width = el.dataset.w + '%'; });
    });

    $('#repPrint').onclick = () => printReport(rep, rec, pat);
    $('#repDel').onclick = () => confirmSheet(
      '删除这条记录？',
      '删除后不可恢复，该画作与情绪报告将从档案中移除。',
      '确认删除',
      () => {
        DB.removeRecords([rec.id]);
        toast('已删除', 'ok');
        navTo(from === 'd' ? '#/d/patient/' + rec.patientId : '#/p/archive');
      },
      true
    );
    if (from === 'd') {
      $('#repToPat').onclick = () => navTo('#/d/patient/' + rec.patientId);
      $('#repBack2').onclick = () => navTo('#/d');
    } else {
      $('#repToArch').onclick = () => navTo('#/p/archive');
      $('#repAgain').onclick = () => { setSelArt({}); navTo('#/p'); };
    }
    $('#repBack').onclick = () => navTo(from === 'd' ? '#/d' : '#/p');
  }

  /* ================= 患儿端 · 画册 ================= */
  function renderArchive() {
    const pid = DB.cfg.curPatient;
    const pat = DB.getPatient(pid);
    const recs = pid ? DB.recordsOf(pid).slice().reverse() : [];
    $('#pBarTitle').textContent = '绘画疗愈档案';
    $('#pBarSub').textContent = pat ? (pat.alias ? pat.alias + ' · ' : '') + pat.id : '未选择小画家';

    if (!pat) {
      $('#p-archive').innerHTML = `
        <div class="empty">
          <div class="eIcon">📁</div>
          <h4>还没有选择小画家</h4>
          <p>先在首页选择或登记一位小画家，<br>TA 的情绪档案会出现在这里。</p>
          <button class="btn btn-mint" onclick="App.navTo('#/p')">去首页</button>
        </div>`;
      return;
    }
    if (!recs.length) {
      $('#p-archive').innerHTML = `
        <div class="empty">
          <div class="eIcon">🎨</div>
          <h4>画册还是空的</h4>
          <p>画一幅画并完成分析后，<br>每次的情绪报告都会自动存进这里。</p>
          <button class="btn btn-primary" onclick="App.navTo('#/p')">去画一幅</button>
        </div>`;
      return;
    }

    const last = recs[0];
    const tags = archTags(last.report);
    const labels = recs.slice(0, 7).reverse().map(r => fmtDay(r.ts));

    $('#p-archive').innerHTML = `
      <div class="arch-hero">
        <div class="t">最近一幅 <span>${fmtDate(last.ts)}</span></div>
        <div class="body">
          <div class="arch-thumb">${last.thumb ? `<img src="${last.thumb}">` : (last.artKey && ART[last.artKey] ? ART[last.artKey] : '<div style="width:100%;height:100%;display:grid;place-items:center;font-size:28px;background:#F2F7F5">🎨</div>')}</div>
          <div class="arch-tags">
            ${tags.map(t => `<div class="arch-tag ${t.c}"><i></i>${esc(t.t)}</div>`).join('')}
          </div>
        </div>
      </div>
      <div class="chart-card">
        <div class="chart-head">
          <span class="t">📈 情绪变化</span>
          <span class="who">综合风险分 · 近 ${Math.min(7, recs.length)} 次</span>
        </div>
        <svg class="trend-svg" id="archTrend" viewBox="0 0 320 150"></svg>
      </div>
      <div class="sec-title">历次采集记录（${recs.length}）</div>
      ${recs.map(r => recItemHTML(r)).join('')}
      <button class="btn btn-ghost" id="clearArch" style="margin-top:8px">🗑 清空本画册</button>
      <p class="note">档案仅保存在本机浏览器，不上传服务器</p>
    `;
    drawTrend($('#archTrend'), recs.slice(0, 7).reverse().map(r => riskOf(r.report)), labels, last.report.level);
    $('#p-archive').querySelectorAll('.rec-item').forEach(el => {
      el.onclick = () => navTo('#/p/report/' + el.dataset.id);
    });
    $('#clearArch').onclick = () => confirmSheet(
      '清空画册？',
      `将删除 ${pat.id} 的全部 ${recs.length} 条采集记录，此操作不可恢复。`,
      '确认清空',
      () => {
        DB.removeRecords(recs.map(r => r.id));
        toast('画册已清空', 'ok');
        renderArchive();
      },
      true
    );
  }

  function recItemHTML(r) {
    const rep = r.report;
    return `
      <div class="rec-item" data-id="${r.id}">
        <div class="th">${r.thumb ? `<img src="${r.thumb}">` : (r.artKey && ART[r.artKey] ? ART[r.artKey] : '<div style="width:100%;height:100%;display:grid;place-items:center;font-size:18px">🎨</div>')}</div>
        <div class="info">
          <b>${fmtDate(r.ts)}<span class="badge ${levelCls(rep.level)}" style="font-size:10px;padding:2px 8px">${rep.level}</span></b>
          <p>${dominantOf(rep.scores)}主导 · 风险分 ${riskOf(rep)} · ${esc(rep.engine || '')}</p>
        </div>
        <span class="arr">›</span>
      </div>`;
  }

  function archTags(rep) {
    const f = rep.feats;
    const out = [];
    if (f) {
      out.push({ c: '', t: f.edge > 0.09 ? '笔触较为密集' : '线条平稳' });
      out.push({ c: 'y', t: f.warmShare > 0.5 ? '色彩偏暖明亮' : (f.coolShare > 0.45 ? '色调偏冷' : '色彩均衡') });
    } else {
      out.push({ c: '', t: (rep.elements && rep.elements[0]) || '画面已解析' });
    }
    out.push({ c: 'b', t: '情绪倾向：' + rep.level });
    return out;
  }

  /* ================= 患儿端 · 我的 ================= */
  function renderPatientMe() {
    const pat = DB.getPatient(DB.cfg.curPatient);
    $('#pBarTitle').textContent = '我的';
    $('#pBarSub').textContent = '关于与设置';
    $('#p-me').innerHTML = `
      <div class="card">
        <h3><span class="sq"></span>当前小画家</h3>
        ${pat ? `
          <p><b>${esc(pat.alias || pat.id)}</b>　${esc(pat.id)}</p>
          <p style="font-size:12px;color:var(--sub);margin-top:6px">
            ${pat.age ? pat.age + '岁 · ' : ''}${esc(pat.ward || '—')}${pat.bed ? ' · ' + esc(pat.bed) : ''}
          </p>
          <div style="display:flex;gap:10px;margin-top:13px">
            <button class="btn btn-ghost sm" id="meEdit">编辑资料</button>
            <button class="btn btn-ghost sm" onclick="App.navTo('#/p/archive')">查看画册</button>
          </div>`
        : `<p>还没有选择小画家。去首页选择或登记一位吧。</p>
           <button class="btn btn-mint sm" style="margin-top:12px" onclick="App.navTo('#/p')">去首页</button>`}
      </div>

      <div class="sec-title">身份</div>
      <div class="card">
        <p>当前身份：<b>患儿端（小画家）</b></p>
        <p style="font-size:12px;margin-top:6px">切换到医护工作台需要输入口令，保护患儿隐私。</p>
        <button class="btn btn-blue sm" id="meSwitch" style="margin-top:12px">切换到医护工作台</button>
      </div>

      <div class="sec-title">关于</div>
      <div class="card">
        <div class="about-list">
          <b>听见画笔里的痛</b> · 儿童绘画情绪识别系统 v1.0<br>
          湖南省儿童医院 · 血液科艺术疗愈方案<br><br>
          <b>技术路径</b><br>
          非结构化图像（绘画）→ 结构化数据（五维情绪 + 风险分级）→ 可执行干预建议<br><br>
          <b>框架依据</b><br>
          房树人（HTP）投射测验 · 色彩心理学 · 发展心理学<br><br>
          <b>免责声明</b><br>
          本系统为非医疗诊断类情绪观察工具，输出结果仅供临床辅助参考，不构成诊断或治疗建议。
          画作与分析数据默认仅存于本机浏览器，不上传、不入库。
        </div>
      </div>
      <div class="sec-title">数据</div>
      <div class="card">
        <p style="font-size:12px">如需彻底清除本机所有数据（患儿档案 + 采集记录 + 配置），请在医护工作台设置中操作。</p>
      </div>
    `;
    $('#meEdit') && ($('#meEdit').onclick = () => openPatientForm(pat.id, renderPatientMe));
    $('#meSwitch').onclick = () => {
      doctorAuthed = false;
      navTo('#/d');
    };
  }

  /* ================= 医护端 · 看板 ================= */
  function latestOf(pid) {
    const recs = DB.recordsOf(pid);
    return recs.length ? recs[recs.length - 1] : null;
  }
  function isToday(ts) {
    const a = new Date(ts), b = new Date();
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  }

  function renderBoard() {
    $('#dBarTitle').textContent = '医护工作台';
    $('#dBarSub').textContent = '血液科情绪风险看板';

    const pats = DB.patients;
    const todayRecs = DB.records.filter(r => isToday(r.ts));
    const riskCnt = { 高危: 0, 关注: 0, 平稳: 0 };
    pats.forEach(p => {
      const l = latestOf(p.id);
      if (l) riskCnt[l.report.level]++;
    });

    // 五维均值（最近 20 条）
    const recent = DB.records.slice(-20);
    const avg = {};
    DIMS.forEach(d => {
      avg[d] = recent.length
        ? Math.round(recent.reduce((s, r) => s + (r.report.scores[d] || 0), 0) / recent.length)
        : 0;
    });

    const recentList = DB.records.slice().sort((a, b) => b.ts - a.ts).slice(0, 8);

    $('#d-board').innerHTML = `
      <div class="kpi-grid">
        <div class="kpi"><b>${pats.length}</b><span>登记患儿</span></div>
        <div class="kpi"><b>${todayRecs.length}</b><span>今日采集</span></div>
        <div class="kpi red"><b>${riskCnt['高危']}</b><span>高危关注</span></div>
        <div class="kpi amber"><b>${riskCnt['关注']}</b><span>需要关注</span></div>
      </div>

      <div class="chart-card">
        <div class="chart-head">
          <span class="t">科室情绪均值 · 五维</span>
          <span class="who">基于最近 ${recent.length} 条采集</span>
        </div>
        ${recent.length ? `
          <div class="emo-grid">
            ${DIMS.map(d => `
              <div class="emo-row ${d === '平静愉悦' ? '' : 'neg'}">
                <span>${d}</span>
                <span class="bar"><i data-w="${avg[d]}"></i></span>
                <span class="v">${avg[d]}</span>
              </div>`).join('')}
          </div>` : `
          <div class="empty" style="padding:22px">
            <div class="eIcon">📊</div>
            <h4>暂无数据</h4>
            <p>采集记录会自动汇总到这里</p>
          </div>`}
      </div>

      <div class="sec-title">最近采集</div>
      ${recentList.length ? recentList.map(r => {
        const p = DB.getPatient(r.patientId);
        return `
          <div class="pat-item ${levelCls(r.report.level) === 'red' ? 'red' : levelCls(r.report.level) === 'amber' ? 'amber' : ''}" data-rid="${r.id}">
            <div class="ava">🎨</div>
            <div class="info">
              <b>${esc(p ? (p.alias ? p.alias + ' · ' : '') + p.id : r.patientId)}
                <span class="badge ${levelCls(r.report.level)}" style="font-size:10px;padding:2px 8px;margin-left:6px">${r.report.level}</span>
              </b>
              <p>${fmtDate(r.ts)} · ${dominantOf(r.report.scores)}主导 · 风险分 ${riskOf(r.report)}</p>
            </div>
            <span class="arr">›</span>
          </div>`;
      }).join('') : `
        <div class="empty">
          <div class="eIcon">🌱</div>
          <h4>今日暂无采集记录</h4>
          <p>让小画家在患儿端画一幅画并完成分析，<br>数据会实时出现在这里。</p>
          <button class="btn btn-mint" onclick="App.navTo('#/p')">前往患儿端采集</button>
        </div>`}
    `;

    requestAnimationFrame(() => {
      $$('#d-board .emo-row .bar i').forEach(el => { el.style.width = el.dataset.w + '%'; });
    });
    $$('#d-board .pat-item').forEach(el => {
      el.onclick = () => navTo('#/d/report/' + el.dataset.rid);
    });
  }

  /* ================= 医护端 · 患儿列表 ================= */
  let patFilter = 'all', patSearch = '';
  function renderPatients() {
    $('#dBarTitle').textContent = '患儿档案';
    $('#dBarSub').textContent = `共 ${DB.patients.length} 位`;

    const list = DB.patients
      .map(p => ({ p, last: latestOf(p.id), n: DB.recordsOf(p.id).length }))
      .filter(x => {
        if (patFilter !== 'all') {
          const lv = x.last ? x.last.report.level : '';
          if (lv !== patFilter) return false;
        }
        if (patSearch) {
          const s = patSearch.toLowerCase();
          const hay = (x.p.id + ' ' + (x.p.alias || '') + ' ' + (x.p.ward || '')).toLowerCase();
          if (!hay.includes(s)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const la = a.last ? riskOf(a.last.report) : -1;
        const lb = b.last ? riskOf(b.last.report) : -1;
        return lb - la;
      });

    $('#d-patients').innerHTML = `
      <div class="search-box">
        <span>🔍</span>
        <input id="patSearch" placeholder="搜索编号 / 昵称 / 病区" value="${esc(patSearch)}">
      </div>
      <div class="filter-row" id="patFilterRow">
        ${[['all', '全部'], ['高危', '高危'], ['关注', '关注'], ['平稳', '平稳']].map(([k, t]) =>
      `<button data-f="${k}" class="${patFilter === k ? 'on' : ''}">${t}</button>`).join('')}
      </div>
      ${DB.patients.length === 0 ? `
        <div class="empty">
          <div class="eIcon">👶</div>
          <h4>还没有登记患儿</h4>
          <p>登记后，采集的每一幅画都会自动归档到对应患儿名下。</p>
          <button class="btn btn-mint" id="addPatFirst">＋ 登记第一位患儿</button>
        </div>`
        : list.length === 0 ? `
        <div class="empty">
          <div class="eIcon">🔍</div>
          <h4>没有匹配的患儿</h4>
          <p>换个关键词或筛选条件试试</p>
        </div>`
        : list.map(({ p, last, n }) => {
          const lv = last ? last.report.level : '';
          return `
            <div class="pat-item ${levelCls(lv) === 'red' ? 'red' : levelCls(lv) === 'amber' ? 'amber' : ''}" data-pid="${esc(p.id)}">
              <div class="ava">${last ? '🎨' : '👶'}</div>
              <div class="info">
                <b>${esc(p.id)}<span class="age">${p.age ? p.age + '岁' : ''}${p.alias ? ' · ' + esc(p.alias) : ''}</span>
                  ${lv ? `<span class="badge ${levelCls(lv)}" style="font-size:10px;padding:2px 8px;margin-left:6px">${lv}</span>` : ''}
                </b>
                <p>${esc(p.ward || '—')}${p.bed ? ' · ' + esc(p.bed) : ''} · ${n} 次采集
                  ${last ? ' · 风险分 ' + riskOf(last.report) : ' · 尚未采集'}</p>
              </div>
              <span class="arr">›</span>
            </div>`;
        }).join('')}
      ${DB.patients.length ? `<button class="btn btn-mint" id="addPatMore" style="margin-top:10px">＋ 登记新患儿</button>` : ''}
    `;

    const si = $('#patSearch');
    if (si) {
      si.oninput = e => {
        patSearch = e.target.value;
        renderPatients();
        const s2 = $('#patSearch');
        if (s2) { s2.focus(); s2.setSelectionRange(patSearch.length, patSearch.length); }
      };
    }
    $('#patFilterRow').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      patFilter = b.dataset.f;
      renderPatients();
    });
    $$('#d-patients .pat-item').forEach(el => {
      el.onclick = () => navTo('#/d/patient/' + el.dataset.pid);
    });
    $('#addPatFirst') && ($('#addPatFirst').onclick = () => openPatientForm(null, renderPatients));
    $('#addPatMore') && ($('#addPatMore').onclick = () => openPatientForm(null, renderPatients));
  }

  /* ================= 医护端 · 患儿详情 ================= */
  function renderPatientDetail(pid) {
    const p = DB.getPatient(pid);
    if (!p) { toast('未找到该患儿', 'err'); navTo('#/d/patients'); return; }
    const recs = DB.recordsOf(pid);
    const last = recs.length ? recs[recs.length - 1] : null;
    $('#pdTitle').textContent = p.alias ? `${p.alias} · ${p.id}` : p.id;
    $('#pdSub').textContent = [p.age ? p.age + '岁' : '', p.ward, p.bed].filter(Boolean).join(' · ') || '—';

    $('#pdBody').innerHTML = `
      <div class="kpi-grid" style="grid-template-columns:repeat(3,1fr)">
        <div class="kpi"><b>${recs.length}</b><span>累计采集</span></div>
        <div class="kpi"><b>${last ? riskOf(last.report) : '—'}</b><span>最新风险分</span></div>
        <div class="kpi"><b style="font-size:16px;padding-top:6px">${last ? dominantOf(last.report.scores) : '—'}</b><span>主导情绪</span></div>
      </div>

      ${recs.length ? `
        <div class="chart-card">
          <div class="chart-head">
            <span class="t">📈 情绪风险趋势</span>
            <span class="who">共 ${recs.length} 次采集</span>
          </div>
          <svg class="trend-svg" id="pdTrend" viewBox="0 0 640 216"></svg>
        </div>
        <div class="sec-title">历次采集</div>
        ${recs.slice().reverse().map(r => recItemHTML(r)).join('')}
      ` : `
        <div class="empty">
          <div class="eIcon">🎨</div>
          <h4>还没有采集记录</h4>
          <p>在患儿端为 ${esc(p.id)} 画一幅画并分析后，<br>记录会自动归档到这里。</p>
          <button class="btn btn-primary" onclick="App.navTo('#/p')">前往患儿端</button>
        </div>`}

      <div class="sec-title">操作</div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn btn-ghost sm" id="pdEdit2">✏️ 编辑资料</button>
        <button class="btn btn-ghost sm" id="pdPrintAll">🖨 打印汇总</button>
        <button class="btn btn-danger-ghost sm" id="pdDel">🗑 删除患儿及档案</button>
      </div>
      <p class="note">删除患儿会同时删除其全部采集记录，操作不可恢复</p>
    `;

    if (recs.length) {
      drawTrend($('#pdTrend'),
        recs.map(r => riskOf(r.report)),
        recs.map(r => fmtDay(r.ts)),
        last.report.level);
    }
    $('#pdBody').querySelectorAll('.rec-item').forEach(el => {
      el.onclick = () => navTo('#/d/report/' + el.dataset.id);
    });
    $('#pdEdit2').onclick = () => openPatientForm(pid, () => renderPatientDetail(pid));
    $('#pdPrintAll').onclick = () => printPatientSummary(p, recs);
    $('#pdDel').onclick = () => confirmSheet(
      '删除患儿 ' + p.id + '？',
      `将删除该患儿资料及其全部 ${recs.length} 条采集记录，操作不可恢复。`,
      '确认删除',
      () => {
        DB.removePatient(pid);
        toast('已删除', 'ok');
        navTo('#/d/patients');
      },
      true
    );
  }

  /* ================= 医护端 · 设置 ================= */
  function renderSettings() {
    $('#dBarTitle').textContent = '设置';
    $('#dBarSub').textContent = '分析引擎 · 数据 · 关于';
    const c = DB.cfg;
    $('#d-settings').innerHTML = `
      <div class="sec-title">分析引擎</div>
      <div class="card">
        <div class="mode-row" id="modeRow">
          <button data-m="cv" class="${c.mode !== 'api' ? 'on' : ''}">本地 CV 分析（离线可用）</button>
          <button data-m="api" class="${c.mode === 'api' ? 'on' : ''}">多模态大模型 API</button>
        </div>
        <div class="field">
          <label>Base URL（OpenAI 兼容，通常以 /v1 结尾）</label>
          <input id="fBase" placeholder="https://api.deepseek.com/v1" value="${esc(c.base)}">
        </div>
        <div class="field">
          <label>API Key</label>
          <input id="fKey" type="password" placeholder="sk-..." value="${esc(c.key)}">
        </div>
        <div class="field">
          <label>模型 ID（需支持图片输入）</label>
          <input id="fModel" placeholder="如 glm-4v-flash / qwen-vl-plus / gpt-4o-mini" value="${esc(c.model)}">
          <div class="hint">请求格式 <code>POST {base}/chat/completions</code>，messages 含 image_url（base64）。Key 仅保存在本机浏览器。</div>
        </div>
        <div style="display:flex;gap:10px">
          <button class="btn btn-ghost sm" id="apiTest">🔍 测试连接</button>
          <button class="btn btn-mint sm" id="apiSave">保存配置</button>
        </div>
        <div id="apiRes" style="margin-top:12px;font-size:12px;line-height:1.8;display:none;white-space:pre-wrap;word-break:break-all;padding:11px 13px;border-radius:12px;max-height:150px;overflow:auto"></div>
      </div>

      <div class="sec-title">医护端口令</div>
      <div class="card">
        <div class="field">
          <label>口令（4 位数字）</label>
          <input id="fPin" type="password" inputmode="numeric" maxlength="4" value="${esc(c.pin)}">
          <div class="hint">进入医护工作台需要验证口令，保护患儿隐私。默认 1234。</div>
        </div>
        <button class="btn btn-mint sm" id="pinSave">保存口令</button>
      </div>

      <div class="sec-title">数据管理</div>
      <div class="card">
        <p style="font-size:12.5px">数据仅保存在本机浏览器（localStorage），不上传服务器。可导出 JSON 做备份或跨设备迁移。</p>
        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:13px">
          <button class="btn btn-ghost sm" id="dataExport">⬇ 导出全部数据</button>
          <button class="btn btn-ghost sm" id="dataImport">⬆ 导入数据</button>
          <button class="btn btn-danger-ghost sm" id="dataClear">🗑 清空全部数据</button>
        </div>
      </div>

      <div class="sec-title">身份</div>
      <div class="card">
        <p>当前身份：<b>医护工作台</b></p>
        <button class="btn btn-blue sm" id="setSwitch" style="margin-top:12px">切换到患儿端</button>
      </div>

      <div class="sec-title">关于</div>
      <div class="card">
        <div class="about-list">
          <b>听见画笔里的痛</b> · 儿童绘画情绪识别系统 v1.0<br>
          湖南省儿童医院 · 血液科艺术疗愈方案<br><br>
          <b>技术路径</b>：非结构化图像（绘画）→ 结构化数据（五维情绪 + 风险分级）→ 可执行干预建议<br>
          <b>框架依据</b>：房树人（HTP）投射测验 · 色彩心理学 · 发展心理学<br><br>
          <b>免责声明</b>：本系统为非医疗诊断类情绪观察工具，输出结果仅供临床辅助参考，不构成诊断或治疗建议。
        </div>
      </div>
    `;

    $('#modeRow').addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b) return;
      $$('#modeRow button').forEach(x => x.classList.toggle('on', x === b));
    });
    $('#apiSave').onclick = () => {
      DB.cfg.mode = $('#modeRow button.on').dataset.m;
      DB.cfg.base = $('#fBase').value.trim().replace(/\/+$/, '');
      DB.cfg.key = $('#fKey').value.trim();
      DB.cfg.model = $('#fModel').value.trim();
      DB.save();
      if (DB.cfg.mode === 'api' && (!DB.cfg.base || !DB.cfg.key || !DB.cfg.model)) {
        toast('已选 API 模式但配置不全，将回退本地分析', 'err');
      } else toast('配置已保存', 'ok');
    };
    $('#apiTest').onclick = testApi;
    $('#pinSave').onclick = () => {
      const v = $('#fPin').value.trim();
      if (!/^\d{4}$/.test(v)) { toast('口令须为 4 位数字', 'err'); return; }
      DB.cfg.pin = v;
      DB.save();
      toast('口令已更新', 'ok');
    };
    $('#dataExport').onclick = exportData;
    $('#dataImport').onclick = importData;
    $('#dataClear').onclick = () => confirmSheet(
      '清空全部本地数据？',
      '将删除所有患儿档案、采集记录与配置（含 API Key、口令），操作不可恢复。',
      '确认清空',
      () => {
        localStorage.removeItem(KEY.patients);
        localStorage.removeItem(KEY.records);
        localStorage.removeItem(KEY.config);
        DB.load();
        doctorAuthed = false;
        toast('全部数据已清空', 'ok');
        navTo('#/');
      },
      true
    );
    $('#setSwitch').onclick = () => navTo('#/p');
  }

  /* ================= API 分析 / 测试 ================= */
  async function apiAnalysis() {
    const imgSrc = selArt.dataURL || await CV.normalizeImage(
      'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(
        (ART[selArt.artKey] || ART.a).replace(/^<svg(\s)/, '<svg width="600" height="800"$1')))), 900);
    const system = `你是"听见画笔里的痛"儿童绘画情绪分析助手，服务于湖南省儿童医院血液科，帮助医护理解 5-12 岁住院患儿画作背后的真实情绪。你基于房树人（HTP）投射测验、色彩心理学与发展心理学框架工作。
按以下框架依次观察这幅画：
1. 内容元素：房/树/人是否出现；人物大小、位置（居中/角落/边缘）、完整性；有无家庭成员、太阳、花朵、雨等象征物。
2. 色彩：冷暖色比例、明暗、饱和度；大面积黑灰紫常与压力低落相关，高饱和暖色多与积极情绪相关。
3. 笔触：力度（轻淡/用力涂刻）、方向（杂乱/反复涂抹/犹豫断续）、有无涂改擦除痕迹。
4. 构图：留白比例、画面饱满度、主体是否退缩偏离。
风险分级标准：
- 平稳：色彩明快、构图饱满、人物完整且位置居中，无明显压力信号。
- 关注：出现 1-2 项压力信号（冷色暗色偏多、人物偏小靠边、留白明显、笔触杂乱、涂改痕迹）。
- 高危：多项信号叠加，或出现明确警示（大面积暗色反复涂抹、人物残缺或消失、尖锐攻击性线条、画面被覆盖破坏）。
硬性约束：只依据画面可见信息推断情绪倾向；禁止使用"诊断、病症、抑郁、精神病"等临床词汇；不说孩子"有病"；语言温和、给医护的建议必须具体可执行；若画面信息不足，宁可给"平稳"也不夸大风险。
只输出一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。`;
    const user = `请分析这幅画，输出严格 JSON，字段如下：
{"scores":{"恐惧":0-100,"孤独":0-100,"焦虑":0-100,"愤怒":0-100,"平静愉悦":0-100},"level":"平稳|关注|高危","top":"四个负面维度中分值最高者","elements":["画面元素解读 3-4 条，每条不超过14字"],"advice":"给医护的建议，60字以内","script":["查房话术 2 条，每条25字以内"],"parentTip":"给家长的小贴士，40字以内"}`;
    const body = {
      model: DB.cfg.model,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: [{ type: 'text', text: user }, { type: 'image_url', image_url: { url: imgSrc } }] }
      ],
      temperature: .4, max_tokens: 2400
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 45000);
    try {
      const r = await fetch(DB.cfg.base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + DB.cfg.key },
        body: JSON.stringify(body), signal: ctrl.signal
      });
      clearTimeout(timer);
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + (await r.text()).slice(0, 120));
      const j = await r.json();
      let txt = (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '';
      if (!txt) throw new Error('模型返回空内容');
      txt = txt.replace(/```json|```/g, '').trim();
      const m = txt.match(/\{[\s\S]*\}/);
      if (!m) throw new Error('返回内容不含 JSON');
      const o = JSON.parse(m[0]);
      if (!o.scores || !o.level) throw new Error('JSON 字段缺失');
      o.engine = '多模态大模型 · ' + DB.cfg.model;
      return o;
    } catch (err) { clearTimeout(timer); throw err; }
  }

  async function testApi() {
    const base = $('#fBase').value.trim().replace(/\/+$/, '');
    const key = $('#fKey').value.trim();
    const model = $('#fModel').value.trim();
    const box = $('#apiRes'), btn = $('#apiTest');
    if (!base || !key || !model) {
      box.style.display = 'block';
      box.style.background = '#FDECEC'; box.style.color = '#A83232';
      box.textContent = '请先填写 Base URL、API Key 和模型 ID。';
      return;
    }
    btn.disabled = true;
    box.style.display = 'block';
    box.style.background = '#F4F8FC'; box.style.color = 'var(--sub)';
    box.textContent = '⏳ 正在连接 ' + base + '\n发送带图测试请求…';
    const testImg = selArt.dataURL || await CV.normalizeImage(
      'data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(ART.a))), 800);
    const body = {
      model,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '这是一幅儿童画。请只回复两个字：正常' },
          { type: 'image_url', image_url: { url: testImg } }
        ]
      }],
      max_tokens: 200, temperature: 0
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30000);
    const t0 = performance.now();
    try {
      const r = await fetch(base + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
        body: JSON.stringify(body), signal: ctrl.signal
      });
      clearTimeout(timer);
      const raw = await r.text();
      const ms = Math.round(performance.now() - t0);
      if (!r.ok) {
        let why = '';
        if (r.status === 401 || r.status === 403) why = 'API Key 无效或已过期';
        else if (r.status === 404) why = '路径或模型不存在，检查 Base URL 是否以 /v1 结尾';
        else if (r.status === 400) why = '模型 ID 错误，或该模型不支持图片输入';
        else if (r.status === 429) why = '触发限流';
        else if (r.status >= 500) why = '服务端错误';
        box.style.background = '#FDECEC'; box.style.color = '#A83232';
        box.textContent = '❌ 连接失败 · HTTP ' + r.status + '（' + why + '）· ' + ms + 'ms\n' + raw.slice(0, 400);
        return;
      }
      let j;
      try { j = JSON.parse(raw); } catch (e) {
        box.style.background = '#FDECEC'; box.style.color = '#A83232';
        box.textContent = '❌ 返回的不是 JSON：\n' + raw.slice(0, 400);
        return;
      }
      const reply = (j.choices && j.choices[0] && j.choices[0].message &&
        (j.choices[0].message.content || j.choices[0].message.reasoning_content)) || JSON.stringify(j).slice(0, 160);
      box.style.background = '#EAF8F2'; box.style.color = '#1E7A5B';
      box.textContent = '✅ 连接成功 · 模型 ' + (j.model || model) + ' · ' + ms + 'ms\n回复：' + reply;
    } catch (err) {
      clearTimeout(timer);
      box.style.background = '#FDECEC'; box.style.color = '#A83232';
      box.textContent = err.name === 'AbortError'
        ? '❌ 30 秒超时，服务器无响应'
        : '❌ 请求失败：' + err.message + '\n常见原因：Base URL 错误 / 网络不通 / 服务未开放浏览器跨域(CORS)';
    } finally { btn.disabled = false; }
  }

  /* ================= 打印 / 导出 ================= */
  function printReport(rep, rec, pat) {
    const lv = rep.level;
    const who = pat ? `${pat.id}${pat.alias ? ' · ' + pat.alias : ''}${pat.age ? ' · ' + pat.age + '岁' : ''}${pat.ward ? ' · ' + pat.ward : ''}` : rec.patientId;
    const rows = DIMS.map(d =>
      `<tr><td>${d}</td><td class="num">${rep.scores[d] || 0}</td><td><div class="bar"><i style="width:${rep.scores[d] || 0}%"></i></div></td></tr>`
    ).join('');
    const els = (rep.elements && rep.elements.length) ? rep.elements : (ELEM_FB[lv] || []);
    const scripts = (rep.script && rep.script.length) ? rep.script : (SCRIPTS[lv] || []);
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>画作情绪分析报告</title><style>
      body{font-family:"Microsoft YaHei",sans-serif;color:#2B3A4A;padding:32px;max-width:760px;margin:0 auto}
      h1{font-size:22px;margin-bottom:4px}h2{font-size:15px;margin:22px 0 8px;border-left:4px solid #2FB89A;padding-left:10px}
      .meta{color:#7A8B9C;font-size:13px;margin-bottom:16px}
      .badge{display:inline-block;padding:6px 16px;border-radius:99px;color:#fff;font-weight:700}
      table{width:100%;border-collapse:collapse;font-size:14px}
      td,th{border-bottom:1px solid #E9E2D6;padding:9px 8px;text-align:left}
      .num{font-weight:700;color:#1E9B80;width:64px}
      .bar{background:#EEF3F8;height:9px;border-radius:99px;overflow:hidden}
      .bar i{display:block;height:100%;background:linear-gradient(90deg,#2FB89A,#2F7FBF)}
      .box{background:#F6FAFD;border:1px solid #E2E9F1;border-radius:12px;padding:12px 14px;font-size:13.5px;line-height:1.85;margin:8px 0}
      .line{border-left:3px solid #FFC94D;background:#FFFDF6;padding:8px 12px;margin:7px 0;border-radius:0 8px 8px 0;font-size:13.5px}
      .tag{display:inline-block;background:#EAF4FC;color:#2F7FBF;padding:5px 11px;border-radius:9px;margin:3px 5px 3px 0;font-size:12.5px}
      .note{margin-top:28px;font-size:11.5px;color:#94A6B8;line-height:1.8;border-top:1px solid #E9E2D6;padding-top:12px}
    </style></head><body>
      <h1>听见画笔里的痛 · 画作情绪分析报告</h1>
      <div class="meta">${esc(who)} ｜ ${new Date(rec.ts).toLocaleString('zh-CN')} ｜ 引擎：${esc(rep.engine || '本地 CV')}</div>
      <div class="badge" style="background:${lv === '高危' ? '#E5484D' : lv === '关注' ? '#F5A524' : '#3FB27F'}">风险分级：${lv} ｜ 综合风险分 ${riskOf(rep)}</div>
      <h2>五维情绪画像</h2><table>${rows}</table>
      <h2>画面元素解读</h2><div>${els.map(e => '<span class="tag">' + esc(e) + '</span>').join('')}</div>
      ${rep.reason ? '<h2>量化依据</h2><div class="box">' + esc(rep.reason) + '</div>' : ''}
      <h2>给医护的建议</h2><div class="box">${esc(rep.advice || '')}</div>
      <h2>查房话术</h2>${scripts.map(s => '<div class="line">' + esc(s) + '</div>').join('')}
      <h2>给家长的小贴士</h2><div class="box">${esc(rep.parentTip || '')}</div>
      <div class="note">本报告为非医疗诊断类情绪观察工具，仅供临床辅助参考，最终判断与干预方案由主管医护决定。<br>
      「听见画笔里的痛」儿童绘画情绪识别系统 v1.0 · 湖南省儿童医院血液科艺术疗愈方案。</div>
    </body></html>`;
    const w = window.open('', '_blank', 'width=820,height=920');
    if (!w) { toast('浏览器拦截了弹窗，请允许后重试', 'err'); return; }
    w.document.write(html);
    w.document.close();
    setTimeout(() => { try { w.print(); } catch (e) { } }, 450);
    toast('已生成打印视图，可另存为 PDF', 'ok');
  }

  function printPatientSummary(p, recs) {
    const rows = recs.slice().reverse().map(r =>
      `<tr><td>${new Date(r.ts).toLocaleString('zh-CN')}</td><td>${riskOf(r.report)}</td><td>${r.report.level}</td><td>${dominantOf(r.report.scores)}</td></tr>`
    ).join('');
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>患儿情绪档案汇总</title><style>
      body{font-family:"Microsoft YaHei",sans-serif;color:#2B3A4A;padding:32px;max-width:760px;margin:0 auto}
      h1{font-size:22px}.meta{color:#7A8B9C;font-size:13px;margin:6px 0 18px}
      table{width:100%;border-collapse:collapse;font-size:13.5px}
      td,th{border-bottom:1px solid #E9E2D6;padding:9px 8px;text-align:left}
      .note{margin-top:24px;font-size:11.5px;color:#94A6B8;border-top:1px solid #E9E2D6;padding-top:12px;line-height:1.8}
    </style></head><body>
      <h1>患儿情绪档案汇总</h1>
      <div class="meta">${esc(p.id)}${p.alias ? ' · ' + esc(p.alias) : ''}${p.age ? ' · ' + p.age + '岁' : ''}${p.ward ? ' · ' + esc(p.ward) : ''}${p.bed ? ' · ' + esc(p.bed) : ''} ｜ 共 ${recs.length} 次采集 ｜ ${new Date().toLocaleString('zh-CN')}</div>
      <table><tr><th>采集时间</th><th>风险分</th><th>分级</th><th>主导情绪</th></tr>${rows || '<tr><td colspan="4">暂无记录</td></tr>'}</table>
      <div class="note">本汇总为非医疗诊断类情绪观察记录，仅供临床辅助参考。<br>「听见画笔里的痛」v1.0 · 湖南省儿童医院血液科。</div>
    </body></html>`;
    const w = window.open('', '_blank', 'width=820,height=900');
    if (!w) { toast('浏览器拦截了弹窗，请允许后重试', 'err'); return; }
    w.document.write(html);
    w.document.close();
    setTimeout(() => { try { w.print(); } catch (e) { } }, 450);
  }

  function exportData() {
    const data = {
      app: '听见画笔里的痛', version: '1.0',
      exportedAt: new Date().toISOString(),
      patients: DB.patients, records: DB.records
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = '情绪档案备份_' + new Date().toISOString().slice(0, 10) + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast('数据已导出', 'ok');
  }

  function importData() {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'application/json,.json';
    inp.onchange = () => {
      const f = inp.files[0];
      if (!f) return;
      const rd = new FileReader();
      rd.onload = () => {
        try {
          const j = JSON.parse(rd.result);
          if (!j.patients || !j.records) throw new Error('格式不正确');
          confirmSheet(
            '导入数据？',
            `将导入 ${j.patients.length} 位患儿、${j.records.length} 条记录。<b>同编号患儿将被跳过</b>，记录按 ID 去重合并。`,
            '确认导入',
            () => {
              let np = 0, nr = 0;
              j.patients.forEach(p => {
                if (!DB.getPatient(p.id)) { DB.patients.push(p); np++; }
              });
              j.records.forEach(r => {
                if (!DB.getRecord(r.id)) { DB.records.push(r); nr++; }
              });
              DB.save();
              toast(`已导入 ${np} 位患儿、${nr} 条记录`, 'ok');
              renderSettings();
            }
          );
        } catch (e) {
          toast('导入失败：' + e.message, 'err');
        }
      };
      rd.readAsText(f);
    };
    inp.click();
  }

  /* ================= 角色入口 ================= */
  $('#goPatient').onclick = () => navTo('#/p');
  $('#goDoctor').onclick = () => {
    doctorAuthed = false;
    navTo('#/d');
  };
  $('#pSwitchRole').onclick = () => navTo('#/');
  $('#dSwitchRole').onclick = () => navTo('#/');
  $('#pdBack').onclick = () => navTo('#/d/patients');

  /* Tab 切换 */
  $('#pTabs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    navTo(b.dataset.page === 'p-archive' ? '#/p/archive' : b.dataset.page === 'p-me' ? '#/p/me' : '#/p');
  });
  $('#dTabs').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    navTo(b.dataset.page === 'd-patients' ? '#/d/patients' : b.dataset.page === 'd-settings' ? '#/d/settings' : '#/d');
  });

  /* ================= 初始化 ================= */
  DB.load();
  window.addEventListener('hashchange', route);

  // 若上次以某身份退出，回到该身份首页；否则显示角色入口
  if (!location.hash) {
    location.replace(DB.cfg.lastRole === 'doctor' ? '#/d' : DB.cfg.lastRole === 'patient' ? '#/p' : '#/');
  }
  route();

  window.App = { closeSheet, openSheet, navTo, toast, DB };
})();
