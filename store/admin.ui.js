(function (root) {
  'use strict';

  const D = root.KhuttaDashboard;
  const { esc, kpi, duration, plansLabel, arabicCount } = D;
  const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  let bridge = null;
  let data = null;
  let range = 14;
  let query = '';
  let sort = 'active';
  let loadId = 0;

  const $ = (id) => document.getElementById(id);
  const ms = (v) => Date.parse(v || '') || 0;
  const usersLabel = (n) => n === 0 ? 'ولا مستخدم' : arabicCount(n, 'مستخدم واحد', 'مستخدمين', 'مستخدمين', 'مستخدم');

  function dateText(value, withTime) {
    const t = ms(value);
    if (!t) return '—';
    const d = new Date(t);
    const base = `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
    if (!withTime) return base;
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return `${base} · ${hh}:${mm}`;
  }

  function ago(value) {
    const t = ms(value);
    if (!t) return '—';
    const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
    if (mins < 1) return 'الحين';
    if (mins < 60) return `قبل ${arabicCount(mins, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة')}`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `قبل ${arabicCount(hours, 'ساعة', 'ساعتين', 'ساعات', 'ساعة')}`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `قبل ${arabicCount(days, 'يوم', 'يومين', 'أيام', 'يوم')}`;
    return dateText(value);
  }

  function dayLabel(key) {
    const [, m, d] = key.split('-').map(Number);
    return `${d} ${MONTHS[m - 1]}`;
  }

  function uniqueUsers(days) {
    return new Set(days.flatMap(d => d.userIds)).size;
  }

  function chart(items, format) {
    const max = Math.max(1, ...items.map(i => i.count));
    return `<div class="dash-chart admin-chart">${items.map(i => {
      const h = i.count ? Math.max(8, Math.round((i.count / max) * 116)) : 3;
      const cls = i.count ? (i.current ? ' is-now' : '') : ' is-zero';
      return `<div class="dash-bar-col${cls}" title="${esc(i.title || i.label)}: ${esc(format(i.count))}">
        <span class="dash-bar-count">${i.count}</span>
        <span class="dash-bar" style="height:${h}px"></span>
        <span class="dash-bar-label">${esc(i.label)}</span>
      </div>`;
    }).join('')}</div>`;
  }

  function dailyChart() {
    const days = data.daily.slice(-range);
    const every = range > 14 ? 5 : 1;
    return chart(days.map((d, i) => {
      const fromEnd = days.length - 1 - i;
      return {
        count: d.users,
        label: fromEnd % every === 0 ? String(Number(d.date.slice(8))) : '',
        title: dayLabel(d.date),
        current: fromEnd === 0
      };
    }), usersLabel);
  }

  function dailyTable() {
    const names = new Map(data.users.map(u => [u.id, u.name || u.email]));
    const rows = data.daily.slice(-range).reverse().map(d => `<tr>
      <td>${esc(dayLabel(d.date))}</td>
      <td><strong>${d.users}</strong></td>
      <td>${d.logins}</td>
      <td>${d.plans}</td>
      <td>${d.signups}</td>
      <td class="admin-names">${esc(d.userIds.map(id => names.get(id)).filter(Boolean).join('، ') || '—')}</td>
    </tr>`).join('');
    return `<div class="admin-table-wrap admin-scroll"><table class="admin-table">
      <thead><tr><th>اليوم</th><th>المستخدمين النشطين</th><th>مرات الدخول</th><th>خطط جديدة</th><th>حسابات جديدة</th><th>مين استخدم خُطّة</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  function userRows() {
    const q = query.trim().toLowerCase();
    const list = data.users.filter(u => !q || `${u.name} ${u.email} ${u.role}`.toLowerCase().includes(q));
    const sorters = {
      active: (a, b) => ms(b.lastActiveAt) - ms(a.lastActiveAt),
      plans: (a, b) => b.planCount - a.planCount,
      newest: (a, b) => ms(b.createdAt) - ms(a.createdAt),
      name: (a, b) => a.name.localeCompare(b.name, 'ar')
    };
    list.sort(sorters[sort]);
    if (!list.length) return '<tr><td colspan="8" class="admin-none">ما فيه نتائج مطابقة.</td></tr>';
    const today = new Set(data.daily[data.daily.length - 1].userIds);
    return list.map(u => `<tr>
      <td><span class="admin-user"><span class="admin-avatar${today.has(u.id) ? ' is-today' : ''}" aria-hidden="true">${esc((u.name || u.email).charAt(0))}</span>
        <span><strong>${esc(u.name || '—')}</strong>${u.isAdmin ? ' <em class="admin-tag">إدارة</em>' : ''}${u.disabled ? ' <em class="admin-tag is-off">موقوف</em>' : ''}${u.emailVerified ? ' <em class="admin-tag is-ok" title="إيميل مؤكَّد">✓</em>' : ''}<small dir="ltr">${esc(u.email)}</small></span></span></td>
      <td>${esc(u.role || '—')}</td>
      <td><strong>${u.planCount}</strong></td>
      <td title="${esc(dateText(u.lastActiveAt, true))}">${esc(ago(u.lastActiveAt))}</td>
      <td title="${esc(dateText(u.lastLoginAt, true))}">${esc(ago(u.lastLoginAt))}</td>
      <td>${u.loginCount}</td>
      <td>${esc(dateText(u.createdAt))}</td>
      <td class="admin-actions">${u.isAdmin ? '—' : `<button type="button" data-admin-toggle="${esc(u.id)}">${u.disabled ? 'تفعيل' : 'إيقاف'}</button>${u.disabled ? '' : `<button type="button" data-admin-reset="${esc(u.id)}">رمز استرجاع</button>`}`}</td>
    </tr>`).join('');
  }

  function render() {
    const body = $('adminBody');
    const s = D.computeStats(data.plans, new Date());
    const users = data.users;
    const daily = data.daily;
    const today = daily[daily.length - 1];
    const week = daily.slice(-7);
    const withPlans = users.filter(u => u.planCount > 0).length;
    const newThisMonth = daily.reduce((n, d) => n + d.signups, 0);
    const avgDaily = (daily.slice(-7).reduce((n, d) => n + d.users, 0) / 7).toFixed(1).replace(/\.0$/, '');
    const top = [...users].filter(u => u.planCount).sort((a, b) => b.planCount - a.planCount).slice(0, 5);
    const names = new Map(users.map(u => [u.id, u.name || u.email]));
    const recentPlans = [...data.plans].sort((a, b) => ms(b.createdAt) - ms(a.createdAt)).slice(0, 6);
    const row = (label, value) => `<li><span>${esc(label)}</span><strong>${esc(value)}</strong></li>`;
    const list = (items, empty) => items.length ? `<ul class="dash-list">${items.join('')}</ul>` : `<p class="admin-none">${esc(empty)}</p>`;

    $('adminSub').textContent = `${usersLabel(users.length)} · ${plansLabel(s.total)} · آخر تحديث ${dateText(data.generatedAt, true)}`;

    body.innerHTML = `
      <div class="dash-kpis">
        ${kpi('إجمالي المستخدمين', users.length, `${newThisMonth} جديد في آخر 30 يوم`, 'is-primary')}
        ${kpi('نشطين اليوم', today.users, `متوسط آخر 7 أيام: ${avgDaily}`)}
        ${kpi('نشطين آخر 7 أيام', uniqueUsers(week), `آخر 30 يوم: ${uniqueUsers(daily)}`)}
        ${kpi('إجمالي الخطط', s.total, `عند ${usersLabel(withPlans)}`, 'is-primary')}
        ${kpi('متوسط الخطط للمستخدم', withPlans ? (s.total / withPlans).toFixed(1).replace(/\.0$/, '') : 0, 'للي عندهم خطط')}
        ${kpi('إجمالي وقت التخطيط', duration(s.totalSeconds), `متوسط الخطة: ${duration(s.avgSeconds)}`, 'is-time')}
      </div>
      <div class="dash-kpis admin-kpis-2">
        ${kpi('خطط اليوم', today.plans, `آخر 7 أيام: ${week.reduce((n, d) => n + d.plans, 0)}`)}
        ${kpi('خطط هذا الشهر', s.month, D.monthTrend(s))}
        ${kpi('آخر شهرين', s.twoMonths, `${s.prevMonthName} و${s.monthName}`)}
        ${kpi('هذا الربع', s.quarter, `الربع ${s.quarterName}`)}
        ${kpi('البنود المخططة', s.items, 'في كل الخطط')}
        ${kpi('أيام العمل المخططة', s.workDays, 'في كل الخطط')}
      </div>

      <div class="dash-box admin-section">
        <div class="admin-section-head">
          <h3>المستخدمين النشطين كل يوم</h3>
          <div class="admin-range" role="group" aria-label="الفترة">
            ${[7, 14, 30].map(n => `<button type="button" data-admin-range="${n}" aria-pressed="${n === range}">${n} ${n > 10 ? 'يوم' : 'أيام'}</button>`).join('')}
          </div>
        </div>
        <div id="adminDaily">${dailyChart()}${dailyTable()}</div>
      </div>

      <div class="dash-grid admin-grid">
        <div class="dash-box"><h3>الخطط في آخر 6 شهور</h3>${chart(s.chart, plansLabel)}</div>
        <div class="dash-box"><h3>الأكثر تخطيطًا</h3>${list(top.map(u => row(u.name || u.email, plansLabel(u.planCount))), 'ما فيه خطط للحين.')}</div>
        <div class="dash-box"><h3>آخر عمليات الدخول</h3>${list(data.recentLogins.slice(0, 6).map(l => row(l.name || l.email, ago(l.at))), 'ما فيه عمليات دخول مسجلة للحين.')}</div>
        <div class="dash-box"><h3>أحدث الخطط</h3>${list(recentPlans.map(p => row(p.projectName || 'خطة بدون اسم', names.get(p.userId) || '')), 'ما فيه خطط للحين.')}</div>
      </div>

      <div class="dash-box admin-section">
        <div class="admin-section-head">
          <h3>كل مستخدمي خُطّة (${users.length})</h3>
          <div class="admin-filters">
            <input type="search" id="adminSearch" value="${esc(query)}" placeholder="بحث بالاسم أو الإيميل أو الدور" aria-label="بحث في المستخدمين">
            <select id="adminSort" aria-label="ترتيب المستخدمين">
              ${[['active', 'آخر نشاط'], ['plans', 'عدد الخطط'], ['newest', 'الأحدث تسجيلًا'], ['name', 'الاسم']].map(([v, t]) => `<option value="${v}"${v === sort ? ' selected' : ''}>${t}</option>`).join('')}
            </select>
            <button type="button" class="profile-btn" data-admin-export>تصدير CSV</button>
          </div>
        </div>
        <div class="admin-table-wrap"><table class="admin-table">
          <thead><tr><th>المستخدم</th><th>الدور</th><th>الخطط</th><th>آخر نشاط</th><th>آخر دخول</th><th>مرات الدخول</th><th>تاريخ التسجيل</th><th>إجراءات</th></tr></thead>
          <tbody id="adminUsers">${userRows()}</tbody></table></div>
      </div>
      <div class="dash-box admin-section">
        <div class="admin-section-head"><h3>إعلان لكل المستخدمين</h3></div>
        <form class="admin-broadcast" id="adminBroadcast">
          <textarea id="adminBroadcastText" maxlength="300" rows="2" placeholder="نص الإعلان اللي يظهر أعلى الصفحة لكل المستخدمين" aria-label="نص الإعلان">${esc(data.announcement ? data.announcement.text : '')}</textarea>
          <div class="admin-head-actions">
            <button type="submit" class="profile-btn is-primary">${data.announcement ? 'تحديث الإعلان' : 'نشر الإعلان'}</button>
            ${data.announcement ? '<button type="button" class="profile-btn" data-admin-unpublish>إيقاف الإعلان</button>' : ''}
          </div>
        </form>
      </div>
      <p class="dash-foot">النشاط اليومي محسوب بتوقيت الرياض من فتح خُطّة وتسجيل الدخول وإنشاء الخطط وتعديلها. تسجيل عمليات الدخول يبدأ من تاريخ تفعيل لوحة الإدارة.</p>`;
  }

  function csvCell(value) {
    let text = String(value == null ? '' : value);
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replace(/"/g, '""')}"`;
  }

  function exportCsv() {
    const head = ['الاسم', 'الإيميل', 'الدور', 'عدد الخطط', 'آخر نشاط', 'آخر دخول', 'مرات الدخول', 'تاريخ التسجيل', 'إيميل مؤكد', 'الحالة'];
    const rows = data.users.map(u => [u.name, u.email, u.role, u.planCount, u.lastActiveAt, u.lastLoginAt, u.loginCount, u.createdAt, u.emailVerified ? 'نعم' : 'لا', u.disabled ? 'موقوف' : 'نشط']);
    const csv = '\ufeff' + [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `khutta-users-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function act(btn, fn) {
    btn.disabled = true;
    try {
      await fn();
    } catch (err) {
      window.alert(err.message || 'تعذّر تنفيذ الإجراء.');
    } finally {
      btn.disabled = false;
    }
  }

  async function publish(text) {
    const result = await bridge.post('admin/announcement', { text });
    data.announcement = result.announcement;
    if (root.KhuttaInbox) root.KhuttaInbox.setAnnouncement(result.announcement);
    render();
    bridge.toast(result.announcement ? 'تم نشر الإعلان ✓' : 'تم إيقاف الإعلان');
  }

  async function open() {
    const id = ++loadId;
    const body = $('adminBody');
    const refresh = $('adminRefresh');
    refresh.disabled = true;
    if (!data) body.innerHTML = '<p class="admin-none">جاري تحميل بيانات الإدارة…</p>';
    try {
      const result = await bridge.load();
      if (id !== loadId) return;
      data = result;
      render();
    } catch (err) {
      if (id !== loadId) return;
      data = null;
      $('adminSub').textContent = '';
      body.innerHTML = `<div class="dash-empty"><p>${esc((err && err.message) || 'تعذّر تحميل بيانات الإدارة.')}</p></div>`;
    } finally {
      if (id === loadId) refresh.disabled = false;
    }
  }

  function sync(user) {
    if (!bridge) return;
    const allowed = !!(user && user.isAdmin);
    $('profileAdminLink').hidden = !allowed;
    if (!allowed) {
      loadId += 1;
      data = null;
      query = '';
      $('adminBody').innerHTML = '';
      $('adminSub').textContent = '';
      $('adminRefresh').disabled = false;
      if (document.body.classList.contains('is-admin-view')) D.showView('planner');
    }
  }

  function init(nextBridge) {
    bridge = nextBridge;
    const body = $('adminBody');
    $('adminRefresh').addEventListener('click', open);
    $('adminBack').addEventListener('click', () => D.showView('profile'));
    body.addEventListener('click', (event) => {
      if (!data) return;
      const t = event.target;
      if (t.closest('[data-admin-export]')) return exportCsv();
      const off = t.closest('[data-admin-unpublish]');
      if (off) return act(off, () => publish(''));
      const toggle = t.closest('[data-admin-toggle]');
      if (toggle) {
        const u = data.users.find(x => x.id === toggle.dataset.adminToggle);
        if (!u) return;
        const disabled = !u.disabled;
        if (!window.confirm(`${disabled ? 'إيقاف' : 'تفعيل'} حساب ${u.name || u.email}؟`)) return;
        return act(toggle, async () => {
          await bridge.post('admin/user/disable', { userId: u.id, disabled });
          u.disabled = disabled;
          $('adminUsers').innerHTML = userRows();
          bridge.toast(disabled ? 'تم إيقاف الحساب' : 'تم تفعيل الحساب ✓');
        });
      }
      const reset = t.closest('[data-admin-reset]');
      if (reset) {
        const u = data.users.find(x => x.id === reset.dataset.adminReset);
        if (!u || !window.confirm(`إنشاء رمز استرجاع كلمة المرور لـ ${u.name || u.email}؟`)) return;
        return act(reset, async () => {
          const { code } = await bridge.post('admin/user/reset', { userId: u.id });
          window.prompt(`رمز الاسترجاع لـ ${u.email} (صالح 24 ساعة). يُستخدم من «نسيت كلمة المرور؟»:`, code);
        });
      }
      const btn = event.target.closest('[data-admin-range]');
      if (!btn || !data) return;
      range = Number(btn.dataset.adminRange);
      body.querySelectorAll('[data-admin-range]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
      $('adminDaily').innerHTML = dailyChart() + dailyTable();
    });
    body.addEventListener('submit', (event) => {
      if (event.target.id !== 'adminBroadcast') return;
      event.preventDefault();
      const text = $('adminBroadcastText').value.trim();
      if (!text) return $('adminBroadcastText').focus();
      act(event.target.querySelector('[type=submit]'), () => publish(text));
    });
    body.addEventListener('input', (event) => {
      if (event.target.id !== 'adminSearch' || !data) return;
      query = event.target.value;
      $('adminUsers').innerHTML = userRows();
    });
    body.addEventListener('change', (event) => {
      if (event.target.id !== 'adminSort' || !data) return;
      sort = event.target.value;
      $('adminUsers').innerHTML = userRows();
    });
  }

  root.KhuttaAdmin = { init, open, sync };
})(typeof globalThis !== 'undefined' ? globalThis : this);
