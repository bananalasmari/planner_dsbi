(function (root) {
  'use strict';

  const AGENT_URL = 'https://app.clickup.com/1100390000016745/ai/agents/z8tj1h1fb9-16078';
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const QUARTERS = ['الأول', 'الثاني', 'الثالث', 'الرابع'];
  const IDLE_MS = 2 * 60 * 1000;
  const AWARDS = [
    { count: 5, name: 'سرعة البرق', tier: 'bronze', desc: 'تنفتح بعد 5 خطط. معناها إن انطلاقتك كانت سريعة، وترتيب مشاريعك ماشي بثقة.' },
    { count: 10, name: 'مدير التخطيط', tier: 'silver', desc: 'تنفتح بعد 10 خطط. معناها إن إدارة مشاريعك صارت احترافية، والتخطيط صار عادة عندك.' },
    { count: 20, name: 'أسطورة التخطيط', tier: 'gold', desc: 'تنفتح بعد 20 خطة. معناها إن مستواك في التنظيم صار عالي، وخططك صارت مرجع لفريقك.' },
    { count: 26, name: 'مؤسس التخطيط', tier: 'platinum', desc: 'تنفتح بعد أكثر من 25 خطة. وقتها استخدامك لخُطّة صار كافي، والخطوة الجاية مساعد خُطّة في ClickUp، وهناك مجال للإبداع والإشراف على مساعد خُطّة الذكي.', agent: true },
    { count: 31, name: 'مخططاتي', tier: 'diamond', desc: 'تنفتح بعد أكثر من 30 خطة. وقتها بنسلّمك إدارة خُطّة، وهذي مسؤولية كبيرة جدًا. الله يعينك، وإن شاء الله قدها.' }
  ];
  const TROPHY_COLORS = {
    diamond: { main: '#38bdf8', dark: '#0369a1', light: '#e0f2fe' },
    platinum: { main: '#a78bfa', dark: '#6d28d9', light: '#ede9fe' },
    bronze: { main: '#e08a45', dark: '#a9561f', light: '#f8c79c' },
    silver: { main: '#c3ccd8', dark: '#7d8999', light: '#f1f5f9' },
    gold: { main: '#f5b82e', dark: '#b97a0c', light: '#fde68a' }
  };

  function trophySvg(tier) {
    const c = TROPHY_COLORS[tier] || TROPHY_COLORS.gold;
    return `<svg class="trophy-svg" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false">
      <path d="M18 13H9c0 10 4 16 12 17M46 13h9c0 10-4 16-12 17" fill="none" stroke="${c.dark}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M17 7h30v13c0 10-6.5 17-15 17s-15-7-15-17z" fill="${c.main}"/>
      <path d="M36 7h11v13c0 10-6.5 17-15 17 5-4 7-10 7-17 0-5-1-9-3-13z" fill="${c.dark}" opacity=".35"/>
      <path d="M22 12v8c0 4 1.5 7 3.5 9" fill="none" stroke="${c.light}" stroke-width="3" stroke-linecap="round"/>
      <path d="M32 13l2.2 4.5 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5-3.6-3.5 5-.7z" fill="${c.light}"/>
      <path d="M28.5 36h7v9h-7z" fill="${c.dark}"/>
      <path d="M23 45h18l2 5H21z" fill="${c.main}"/>
      <rect x="18" y="50" width="28" height="8" rx="2" fill="${c.dark}"/>
      <rect x="26" y="52.5" width="12" height="3" rx="1" fill="${c.light}"/>
    </svg>`;
  }

  let bridge = null;
  let pendingMs = 0;
  let creationMs = null;
  let startedAt = 0;
  let lastActivity = 0;

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---- build-time tracking ----

  function tick() {
    const now = Date.now();
    if (!startedAt) startedAt = now;
    if (lastActivity) {
      const gap = now - lastActivity;
      if (gap > 0 && gap <= IDLE_MS) pendingMs += gap;
    }
    lastActivity = now;
  }

  function resetTimer() {
    pendingMs = 0;
    lastActivity = 0;
    startedAt = 0;
  }

  function takeTime() {
    if (lastActivity) tick();
    const seconds = Math.floor(pendingMs / 1000);
    pendingMs -= seconds * 1000;
    return seconds;
  }

  function scopeCount(plan) {
    if (typeof plan.itemCount === 'number') return plan.itemCount;
    const scope = Array.isArray(plan.scope) ? plan.scope : ((plan.form && plan.form.reqItems) || []);
    return scope.filter(item => item && String(item.text || '').trim()).length;
  }

  function estimateSeconds(plan) {
    const versions = Math.max(1, Number(plan.currentVersion) || 1);
    const minutes = 3 + scopeCount(plan) * 1.5 + (Number(plan.teamCount) || 0) * 0.5 + (versions - 1);
    return Math.round(Math.min(45, minutes) * 60);
  }

  function hasMeasured(plan) {
    return Number(plan.buildTimeSec) > 0;
  }

  function planSeconds(plan) {
    if (!hasMeasured(plan)) return estimateSeconds(plan);
    return Number(plan.buildTimeSec) + (Number(plan.buildTimeEstimatedSec) || 0);
  }

  function isEstimated(plan) {
    return !hasMeasured(plan) || Number(plan.buildTimeEstimatedSec) > 0;
  }

  // Returns the timing fields to store on a plan after a save.
  function timingFor(existing) {
    if (lastActivity) tick();
    creationMs = !existing && startedAt ? Math.max(1, Date.now() - startedAt) : null;
    startedAt = 0;
    const spent = takeTime();
    if (!existing) return { buildTimeSec: Math.max(1, spent) };
    if (!spent) return {};
    if (hasMeasured(existing)) return { buildTimeSec: Number(existing.buildTimeSec) + spent };
    return { buildTimeSec: spent, buildTimeEstimatedSec: estimateSeconds(existing) };
  }

  function bindTimer() {
    const onActivity = (event) => {
      if (!event.isTrusted || !event.target || !event.target.closest) return;
      if (event.target.closest('.panel, #rangePickerPop')) tick();
    };
    ['pointerdown', 'keydown', 'input', 'change'].forEach(type => {
      document.addEventListener(type, onActivity, true);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && lastActivity) {
        tick();
        lastActivity = 0;
      }
    });
  }

  // ---- formatting ----

  function arabicCount(n, one, two, few, many) {
    if (n === 1) return one;
    if (n === 2) return two;
    if (n >= 3 && n <= 10) return `${n} ${few}`;
    return `${n} ${many}`;
  }

  function plansLabel(n) {
    if (n === 0) return 'ولا خطة';
    return arabicCount(n, 'خطة وحدة', 'خطتين', 'خطط', 'خطة');
  }

  function duration(seconds) {
    const total = Math.max(0, Math.round(seconds));
    if (total < 60) return total ? arabicCount(total, 'ثانية', 'ثانيتين', 'ثواني', 'ثانية') : '0 دقيقة';
    const minutes = Math.round(total / 60);
    const minLabel = m => arabicCount(m, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة');
    if (minutes < 60) return minLabel(minutes);
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const hourLabel = arabicCount(hours, 'ساعة', 'ساعتين', 'ساعات', 'ساعة');
    return rest ? `${hourLabel} و${minLabel(rest)}` : hourLabel;
  }

  function planDate(plan) {
    const d = new Date(plan.createdAt || plan.generatedDate || plan.updatedAt || '');
    return isNaN(d) ? null : d;
  }

  function planName(plan) {
    return plan.projectName || plan.projectNameEn || 'خطة بدون اسم';
  }

  // ---- stats ----

  function computeStats(plans, now) {
    const year = now.getFullYear();
    const month = now.getMonth();
    const quarter = Math.floor(month / 3);
    const monthStart = new Date(year, month, 1);
    const twoMonthStart = new Date(year, month - 1, 1);
    const quarterStart = new Date(year, quarter * 3, 1);

    const rows = plans.map(plan => ({ plan, date: planDate(plan), seconds: planSeconds(plan) }));
    const since = (start) => rows.filter(row => row.date && row.date >= start).length;

    const chart = [];
    for (let i = 5; i >= 0; i--) {
      const start = new Date(year, month - i, 1);
      const end = new Date(year, month - i + 1, 1);
      chart.push({
        label: MONTHS[start.getMonth()],
        count: rows.filter(row => row.date && row.date >= start && row.date < end).length,
        current: i === 0
      });
    }

    const byMonth = new Map();
    rows.forEach(row => {
      if (!row.date) return;
      const key = `${row.date.getFullYear()}-${row.date.getMonth()}`;
      const entry = byMonth.get(key) || { date: row.date, count: 0 };
      entry.count += 1;
      byMonth.set(key, entry);
    });
    const busiest = [...byMonth.values()].sort((a, b) => b.count - a.count || b.date - a.date)[0] || null;

    const totalSeconds = rows.reduce((sum, row) => sum + row.seconds, 0);
    const sorted = [...rows].sort((a, b) => b.seconds - a.seconds);

    return {
      total: rows.length,
      month: since(monthStart),
      prevMonth: rows.filter(row => row.date && row.date >= twoMonthStart && row.date < monthStart).length,
      twoMonths: since(twoMonthStart),
      quarter: since(quarterStart),
      monthName: MONTHS[month],
      prevMonthName: MONTHS[(month + 11) % 12],
      quarterName: QUARTERS[quarter],
      totalSeconds,
      avgSeconds: rows.length ? totalSeconds / rows.length : 0,
      longest: sorted[0] || null,
      fastest: sorted.filter(row => row.seconds >= 10).pop() || null,
      busiest,
      chart,
      items: plans.reduce((sum, plan) => sum + scopeCount(plan), 0),
      workDays: plans.reduce((sum, plan) => sum + (Number(plan.duration) || 0), 0),
      estimated: plans.filter(isEstimated).length
    };
  }

  // ---- rendering ----

  function kpi(label, value, note, variant) {
    return `<div class="dash-kpi${variant ? ' ' + variant : ''}">
      <span class="dash-kpi-label">${esc(label)}</span>
      <span class="dash-kpi-value">${esc(value)}</span>
      <span class="dash-kpi-note">${esc(note)}</span>
    </div>`;
  }

  function agentLink(text) {
    return `<a class="dash-nudge-link" href="${AGENT_URL}" target="_blank" rel="noopener noreferrer">${esc(text)} ←</a>`;
  }

  function monthTrend(s) {
    const diff = s.month - s.prevMonth;
    if (!s.month && !s.prevMonth) return `${s.monthName} · ننتظر أول خطة`;
    if (diff > 0) return `أكثر بـ${diff} من ${s.prevMonthName}`;
    if (diff < 0) return `${s.prevMonthName}: ${s.prevMonth}`;
    return `نفس وتيرة ${s.prevMonthName}`;
  }

  function nudgeText(s) {
    if (s.total > 25) {
      return `${s.total > 30 ? 'مخططاتي' : 'مؤسس التخطيط'}! خلاص عاد، استخدامك لخُطّة صار كافي. يلا نروح لمساعد خُطّة في ClickUp، وهناك مجال للإبداع والإشراف على مساعد خُطّة الذكي.`;
    }
    if (s.month === 0) {
      return 'خلّينا نخلي هالشهر بداية جديدة. مساعد خُطّة في ClickUp يعطيك خطة تنفيذ جاهزة من قائمتك مباشرة.';
    }
    if (s.avgSeconds >= 5 * 60) {
      return `الخطة تاخذ منك تقريبًا ${duration(s.avgSeconds)}. المساعد في ClickUp يقدر يجهّز لك خطتك الجاية من قائمتك، ويبقى تركيزك على الأهم.`;
    }
    if (s.quarter >= 5) {
      return `وتيرتك ممتازة هذا الربع! نرفعها لمستوى أعلى مع مساعد خُطّة في ClickUp، اللي يحوّل قوائمك لخطط تنفيذ بخطوات أقل.`;
    }
    return 'بداية حلوة! مساعد خُطّة في ClickUp يقدر يبني لك خطتك الجاية من قائمتك، أسرع وأسهل.';
  }

  function renderAwards(plans) {
    const total = plans.length;
    const dates = plans.map(planDate).filter(Boolean).sort((a, b) => a - b);
    const earned = AWARDS.filter(a => total >= a.count).length;
    const cards = AWARDS.map(a => {
      const unlocked = total >= a.count;
      const pct = Math.min(100, Math.round((total / a.count) * 100));
      const when = unlocked && dates.length === total ? dates[a.count - 1] : null;
      const status = unlocked
        ? `تم الحصول عليها${when ? ` في ${when.getDate()} ${MONTHS[when.getMonth()]} ${when.getFullYear()}` : ''} ✓`
        : `باقي ${plansLabel(a.count - total)}`;
      return `<div class="dash-award is-${a.tier} ${unlocked ? 'is-earned' : 'is-locked'}">
        <div class="dash-award-head">
          <span class="dash-award-icon">${trophySvg(a.tier)}</span>
          <div>
            <strong>${esc(a.name)}</strong>
            <span class="dash-award-goal">${Math.min(total, a.count)} / ${a.count}</span>
          </div>
        </div>
        <p>${esc(a.desc)}</p>
        <span class="dash-award-track"><span style="width:${pct}%"></span></span>
        <span class="dash-award-status">${esc(status)}</span>
      </div>`;
    }).join('');
    return `<div class="dash-box dash-awards">
      <h3>جوائزي <span class="dash-awards-count">${earned} من ${AWARDS.length}</span></h3>
      <div class="dash-award-grid">${cards}</div>
    </div>`;
  }

  function renderStats(s, plans) {
    const max = Math.max(1, ...s.chart.map(c => c.count));
    const bars = s.chart.map(c => {
      const height = c.count ? Math.max(8, Math.round((c.count / max) * 116)) : 3;
      const cls = c.count ? (c.current ? ' is-now' : '') : ' is-zero';
      return `<div class="dash-bar-col${cls}" title="${esc(c.label)}: ${esc(plansLabel(c.count))}">
        <span class="dash-bar-count">${c.count}</span>
        <span class="dash-bar" style="height:${height}px"></span>
        <span class="dash-bar-label">${esc(c.label)}</span>
      </div>`;
    }).join('');

    const insight = (label, value, title) =>
      `<li><span>${esc(label)}</span><strong${title ? ` title="${esc(title)}"` : ''}>${esc(value)}</strong></li>`;

    const insights = [
      insight('أطول وقت لخطة', duration(s.longest.seconds), planName(s.longest.plan)),
      s.fastest && s.fastest !== s.longest ? insight('أسرع خطة', duration(s.fastest.seconds), planName(s.fastest.plan)) : '',
      s.busiest ? insight('أنشط شهر', `${MONTHS[s.busiest.date.getMonth()]} ${s.busiest.date.getFullYear()} (${s.busiest.count})`) : '',
      insight('البنود المخططة', String(s.items)),
      s.workDays ? insight('أيام العمل المخططة', String(s.workDays)) : ''
    ].join('');

    const foot = s.estimated
      ? `الوقت محسوب من نشاطك أثناء تجهيز الخطة. وقت الخطط القديمة (${s.estimated}) تقديري حسب حجمها.`
      : 'الوقت محسوب من نشاطك الفعلي أثناء تجهيز كل خطة.';

    return `<div class="dash-kpis">
      ${kpi('إجمالي خططك', s.total, 'كل الخطط المحفوظة', 'is-primary')}
      ${kpi('هذا الشهر', s.month, monthTrend(s))}
      ${kpi('آخر شهرين', s.twoMonths, `${s.prevMonthName} و${s.monthName}`)}
      ${kpi('هذا الربع', s.quarter, `الربع ${s.quarterName}`)}
      ${kpi('إجمالي وقت التخطيط', duration(s.totalSeconds), 'على كل خططك', 'is-time')}
      ${kpi('متوسط وقت الخطة', duration(s.avgSeconds), 'لتجهيز الخطة الواحدة', 'is-time')}
    </div>
    ${renderAwards(plans)}
    <div class="dash-grid">
      <div class="dash-box">
        <h3>خططك في آخر 6 شهور</h3>
        <div class="dash-chart">${bars}</div>
      </div>
      <div class="dash-box">
        <h3>لمحة عن أسلوبك</h3>
        <ul class="dash-list">${insights}</ul>
      </div>
      <div class="dash-box dash-nudge">
        <h3>خطتك الجاية أسرع مع المساعد</h3>
        <p>${esc(nudgeText(s))}</p>
        ${agentLink('يلا نبدأ مع المساعد في ClickUp')}
      </div>
    </div>
    <p class="dash-foot">${esc(foot)}</p>`;
  }

  let openAward = null;
  let awardsTotal = 0;

  function awardDetail(a, total) {
    const unlocked = total >= a.count;
    const pct = Math.min(100, Math.round((total / a.count) * 100));
    const status = unlocked ? 'هالجائزة صارت لك ✓' : `باقي ${plansLabel(a.count - total)} وتنفتح`;
    return `<div class="award-detail" id="awardDetail" role="dialog" aria-label="${esc(a.name)}">
      <button type="button" class="award-detail-close" data-award-close aria-label="إغلاق">×</button>
      <div class="award-detail-head">
        <span class="award-detail-icon">${trophySvg(a.tier)}</span>
        <strong>${esc(a.name)}</strong>
      </div>
      <p>${esc(a.desc)}</p>
      <span class="award-detail-track"><span style="width:${pct}%"></span></span>
      <span class="award-detail-status${unlocked ? ' is-earned' : ''}">${esc(status)}</span>
      ${a.agent ? agentLink('إلى المساعد في ClickUp') : ''}
    </div>`;
  }

  function renderAwardDetail() {
    const wrap = document.getElementById('headerAwards');
    if (!wrap) return;
    const old = document.getElementById('awardDetail');
    if (old) old.remove();
    wrap.querySelectorAll('[data-award]').forEach(btn => {
      btn.setAttribute('aria-expanded', String(Number(btn.dataset.award) === openAward));
    });
    const a = AWARDS.find(item => item.count === openAward);
    if (!a) return;
    wrap.insertAdjacentHTML('beforeend', awardDetail(a, awardsTotal));
    const detail = document.getElementById('awardDetail');
    const btn = wrap.querySelector(`[data-award="${a.count}"]`);
    const box = wrap.getBoundingClientRect();
    const r = btn.getBoundingClientRect();
    const width = detail.offsetWidth;
    const left = Math.max(10, Math.min(box.width - width - 10, r.left - box.left + r.width / 2 - width / 2));
    detail.style.left = `${left}px`;
  }

  function closeAwardDetail(focus) {
    if (openAward == null) return;
    const count = openAward;
    openAward = null;
    renderAwardDetail();
    if (focus) {
      const btn = document.querySelector(`[data-award="${count}"]`);
      if (btn) btn.focus();
    }
  }

  function bindHeaderAwards() {
    const wrap = document.getElementById('headerAwards');
    if (!wrap) return;
    wrap.addEventListener('click', (event) => {
      if (event.target.closest('[data-award-close]')) {
        closeAwardDetail(true);
        return;
      }
      const btn = event.target.closest('[data-award]');
      if (!btn) return;
      const count = Number(btn.dataset.award);
      openAward = openAward === count ? null : count;
      renderAwardDetail();
    });
    document.addEventListener('click', (event) => {
      if (openAward != null && !event.composedPath().includes(wrap)) closeAwardDetail(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeAwardDetail(true);
    });
    window.addEventListener('resize', () => {
      if (openAward != null) renderAwardDetail();
    });
  }

  function renderHeaderAwards(user, total) {
    const wrap = document.getElementById('headerAwards');
    if (!wrap) return;
    wrap.hidden = !user;
    if (!user) {
      openAward = null;
      awardsTotal = 0;
      wrap.innerHTML = '';
      return;
    }
    awardsTotal = total;
    const earned = AWARDS.filter(a => total >= a.count).length;
    const next = AWARDS.find(a => total < a.count) || null;
    const items = AWARDS.map(a => {
      const unlocked = total >= a.count;
      const isNext = a === next;
      const pct = Math.min(100, Math.round((total / a.count) * 100));
      const state = unlocked ? '✓' : `${total}/${a.count}`;
      const cls = unlocked ? 'is-earned' : isNext ? 'is-next' : 'is-locked';
      return `<li><button type="button" class="header-award is-${a.tier} ${cls}" data-award="${a.count}" aria-haspopup="dialog" aria-expanded="false">
        <span class="header-award-icon" aria-hidden="true">${trophySvg(a.tier)}</span>
        <span class="header-award-name">${esc(a.name)}</span>
        <span class="header-award-state">${state}</span>
        ${isNext ? `<span class="header-award-bar" style="width:${pct}%"></span>` : ''}
      </button></li>`;
    }).join('');
    let hint;
    wrap.classList.toggle('is-empty', total === 0);
    if (total === 0) hint = 'رصيدك صفر كؤوس 🏆 يلا نبدأ نجمع الكؤوس، وأول خطة هي البداية!';
    else if (next) hint = `باقي ${plansLabel(next.count - total)} لـ«${next.name}»`;
    else hint = 'كل الجوائز صارت لك 👑';
    wrap.innerHTML = `<div class="header-awards-inner">
      <span class="header-awards-label">جوائزي <b>${earned}/${AWARDS.length}</b></span>
      <ul class="header-awards-list">${items}</ul>
      <span class="header-awards-hint">${esc(hint)}</span>
    </div>`;
    if (openAward != null) renderAwardDetail();
  }

  function render() {
    const el = document.getElementById('khuttaDashboard');
    if (!el || !bridge) return;
    const user = bridge.getUser();
    const plans = user ? (bridge.getPlans() || []) : [];
    renderHeaderAwards(user, plans.length);
    if (root.KhuttaAdmin) root.KhuttaAdmin.sync(user);
    el.hidden = false;
    const title = document.getElementById('dashTitle');
    const sub = document.getElementById('dashSub');
    const body = document.getElementById('dashBody');

    if (!user) {
      title.textContent = 'لوحة إنجازك';
      sub.textContent = 'إنجازك في التخطيط شهر بشهر.';
      body.innerHTML = `<div class="dash-empty">
        <p>هنا يظهر عدد خططك والوقت اللي أخذته منك، ومساعد خُطّة في ClickUp يجهّز لك خططك بسرعة.</p>
        <button type="button" class="dash-empty-btn" data-dash-login>دخول</button>
      </div>`;
      return;
    }

    const first = String(user.name || '').trim().split(/\s+/)[0];
    title.textContent = first ? `لوحة إنجازك يا ${first}` : 'لوحة إنجازك';

    if (!plans.length) {
      sub.textContent = 'أول خطة لك بتبدأ لوحتك.';
      body.innerHTML = `<div class="dash-empty">
        <p>ما عندك خطط للحين. أول خطة تبدأ من هنا، أو يبنيها لك مساعد خُطّة في ClickUp من قائمتك.</p>
        ${agentLink('إلى المساعد في ClickUp')}
      </div>${renderAwards(plans)}`;
      return;
    }

    const stats = computeStats(plans, new Date());
    sub.textContent = `${plansLabel(stats.total)} · ${duration(stats.totalSeconds)} من التخطيط`;
    body.innerHTML = renderStats(stats, plans);
  }

  const ROUTES = ['planner', 'dashboard', 'profile', 'admin'];
  let pendingRoute = null;

  function routeFromHash() {
    const name = location.hash.replace(/^#\/?/, '');
    return ROUTES.includes(name) ? name : 'planner';
  }

  function writeRoute(view, replace) {
    const hash = view === 'planner' ? '' : `#/${view}`;
    if (location.hash === hash) return;
    const url = location.pathname + location.search + hash;
    history[replace ? 'replaceState' : 'pushState'](null, '', url);
  }

  function applyRoute(initial) {
    const view = routeFromHash();
    const user = bridge.getUser();
    if (initial === true && view === 'admin' && user && !user.isAdmin) {
      pendingRoute = view;
      showView('planner', true);
      return;
    }
    pendingRoute = null;
    showView(view, true);
  }

  function resumeRoute() {
    if (!pendingRoute) return;
    const view = pendingRoute;
    pendingRoute = null;
    showView(view, true);
  }

  function showView(view, fromRoute) {
    const panel = document.getElementById('dashboardView');
    if (!panel || !bridge) return;
    const profile = document.getElementById('profileView');
    const admin = document.getElementById('adminView');
    const user = bridge.getUser();
    let current = 'planner';
    if (view === 'dashboard') current = view;
    else if (view === 'profile' && profile && user) current = view;
    else if (view === 'admin' && admin && user && user.isAdmin) current = view;
    const isDash = current === 'dashboard';
    const isProfile = current === 'profile';
    const isAdmin = current === 'admin';
    let changed = false;
    [[panel, isDash], [profile, isProfile], [admin, isAdmin]].forEach(([el, on]) => {
      if (!el) return;
      if (el.hidden === on) changed = true;
      el.hidden = !on;
    });
    document.body.classList.toggle('is-dashboard-view', isDash);
    document.body.classList.toggle('is-profile-view', isProfile);
    document.body.classList.toggle('is-admin-view', isAdmin);
    document.querySelectorAll('.header-tab').forEach(tab => {
      const on = tab.dataset.view === current;
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on || ((isProfile || isAdmin) && tab.dataset.view === 'planner') ? 0 : -1;
    });
    if (!fromRoute) pendingRoute = null;
    if (!pendingRoute) writeRoute(current, !!fromRoute);
    if (isDash) render();
    if (isProfile && root.KhuttaProfile) root.KhuttaProfile.open();
    if (isAdmin && root.KhuttaAdmin) root.KhuttaAdmin.open();
    if (changed) window.scrollTo(0, 0);
  }

  function bindTabs() {
    const tabs = [...document.querySelectorAll('.header-tab')];
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => showView(tab.dataset.view));
      tab.addEventListener('keydown', (event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const step = event.key === 'ArrowLeft' ? 1 : -1;
        const visible = tabs.filter(t => !t.hidden);
        const at = visible.indexOf(tab);
        const next = visible[(at + step + visible.length) % visible.length];
        showView(next.dataset.view);
        next.focus();
      });
    });
  }

  function init(nextBridge) {
    bridge = nextBridge;
    const el = document.getElementById('khuttaDashboard');
    if (!el) return;
    el.addEventListener('click', (event) => {
      if (event.target.closest('[data-dash-login]')) bridge.openAuth();
    });
    bindTabs();
    bindHeaderAwards();
    bindTimer();
    render();
    window.addEventListener('hashchange', applyRoute);
  }

  function takeCreationMs() {
    const ms = creationMs;
    creationMs = null;
    return ms;
  }

  root.KhuttaDashboard = { trophySvg, init, render, showView, applyRoute, resumeRoute, timingFor, resetTimer, takeCreationMs, computeStats, esc, kpi, duration, plansLabel, arabicCount, monthTrend };
})(typeof globalThis !== 'undefined' ? globalThis : this);
