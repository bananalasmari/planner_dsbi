(function (root) {
  'use strict';

  const POLL_MS = 20000;
  const PENDING_MS = 90000;
  const MAX_COMMENT = 2000;

  let app = null;
  let els = {};
  let sharedId = '';
  let sharedData = null;

  let sharePlanId = null;
  let shareLinkId = null;
  let shareSeq = 0;
  let shareLastFocus = null;

  let replyTo = null;
  let target = null;
  let targetKey = '';
  let comments = [];
  let commentsLoaded = false;
  let commentsError = '';
  let loadSeq = 0;
  let pollTimer = null;
  let pendingAdded = new Map();
  let pendingDeleted = new Map();
  const knownShares = new Map();

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function client() {
    return root.KhuttaStoreClient;
  }

  function token() {
    return app.getToken();
  }

  function shareUrl(id) {
    const url = new URL(root.location.href);
    url.search = '';
    url.hash = '';
    url.searchParams.set('share', id);
    return url.toString();
  }

  function homeUrl() {
    const url = new URL(root.location.href);
    url.search = '';
    url.hash = '';
    return url.toString();
  }

  function handleAuthError(err) {
    if (err && (err.status === 401 || err.code === 'UNAUTHORIZED')) {
      app.expireSession();
      syncComposer();
      return true;
    }
    return false;
  }

  // ---- sanitizing shared plan HTML ----

  const ALLOWED_TAGS = new Set([
    'DIV', 'SPAN', 'H1', 'H2', 'H3', 'P', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'TH', 'TD',
    'UL', 'OL', 'LI', 'IMG', 'BR', 'STRONG', 'B', 'EM', 'I'
  ]);
  const ALLOWED_ATTRS = new Set(['class', 'colspan', 'rowspan', 'alt', 'style', 'src']);
  const SAFE_STYLE_PROPS = new Set([
    'width', 'height', 'font-size', 'font-weight', 'text-align', 'margin', 'margin-top',
    'margin-bottom', 'margin-left', 'margin-right', 'padding', 'color', 'background', 'background-color'
  ]);

  function cleanStyle(value) {
    return String(value).split(';').map(part => {
      const idx = part.indexOf(':');
      if (idx < 0) return '';
      const prop = part.slice(0, idx).trim().toLowerCase();
      const val = part.slice(idx + 1).trim();
      if (!SAFE_STYLE_PROPS.has(prop) || !/^[#a-zA-Z0-9.%\s,-]+$/.test(val)) return '';
      return `${prop}:${val}`;
    }).filter(Boolean).join(';');
  }

  function sanitizePlanHtml(html) {
    const parsed = new DOMParser().parseFromString(`<body>${String(html || '')}</body>`, 'text/html');
    const fragment = document.createDocumentFragment();
    const copy = (from, to) => {
      from.childNodes.forEach(node => {
        if (node.nodeType === Node.TEXT_NODE) {
          to.appendChild(document.createTextNode(node.textContent));
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE || !ALLOWED_TAGS.has(node.tagName)) return;
        const next = document.createElement(node.tagName);
        Array.from(node.attributes).forEach(attr => {
          const name = attr.name.toLowerCase();
          if (!ALLOWED_ATTRS.has(name)) return;
          if (name === 'src') {
            if (node.tagName === 'IMG' && /^data:image\/(png|jpe?g|gif|webp|svg\+xml)[;,]/i.test(attr.value)) {
              next.setAttribute('src', attr.value);
            }
          } else if (name === 'style') {
            const style = cleanStyle(attr.value);
            if (style) next.setAttribute('style', style);
          } else if (name === 'colspan' || name === 'rowspan') {
            if (/^\d{1,3}$/.test(attr.value)) next.setAttribute(name, attr.value);
          } else {
            next.setAttribute(name, attr.value);
          }
        });
        copy(node, next);
        to.appendChild(next);
      });
    };
    copy(parsed.body, fragment);
    return fragment;
  }

  // ---- DOM ----

  function buildDom() {
    const toolbar = document.querySelector('.preview-wrap .toolbar');
    els.shareBtn = el('button', '', 'مشاركة');
    els.shareBtn.type = 'button';
    els.shareBtn.id = 'planShareBtn';
    els.shareBtn.hidden = true;
    els.commentsBtn = el('button', '', 'التعليقات');
    els.commentsBtn.type = 'button';
    els.commentsBtn.id = 'planCommentsBtn';
    els.commentsBtn.hidden = true;
    els.count = el('span', 'share-count');
    els.count.hidden = true;
    els.commentsBtn.appendChild(els.count);
    toolbar.insertBefore(els.commentsBtn, document.getElementById('planEmailBtn'));
    toolbar.insertBefore(els.shareBtn, els.commentsBtn);

    els.shareOverlay = el('div', 'plan-email-overlay');
    els.shareOverlay.id = 'planShareOverlay';
    els.shareOverlay.setAttribute('role', 'dialog');
    els.shareOverlay.setAttribute('aria-modal', 'true');
    els.shareOverlay.setAttribute('aria-labelledby', 'planShareTitle');
    els.shareOverlay.hidden = true;
    els.shareOverlay.innerHTML = `
      <div class="plan-email-modal share-modal">
        <button type="button" class="plan-email-close" data-share="close" aria-label="إغلاق">×</button>
        <h2 id="planShareTitle">مشاركة الخطة</h2>
        <p class="plan-email-lead" data-share="lead"></p>
        <div data-share="off" hidden>
          <div class="share-actions">
            <button type="button" class="share-btn primary" data-share="create">إنشاء رابط مشاركة</button>
          </div>
        </div>
        <div data-share="on" hidden>
          <div class="share-link-row">
            <input type="text" readonly data-share="link" aria-label="رابط الخطة">
            <button type="button" class="share-btn primary" data-share="copy">نسخ</button>
          </div>
          <div class="share-actions">
            <a class="share-btn secondary" data-share="open" target="_blank" rel="noopener noreferrer">فتح الرابط</a>
            <button type="button" class="share-btn danger" data-share="revoke">إيقاف المشاركة</button>
          </div>
        </div>
        <p class="share-status" data-share="status" role="status" aria-live="polite"></p>
      </div>`;
    document.body.appendChild(els.shareOverlay);
    els.shareOverlay.querySelectorAll('[data-share]').forEach(node => {
      els['share_' + node.dataset.share] = node;
    });

    els.panel = el('aside', 'comments-panel is-drawer');
    els.panel.id = 'planCommentsPanel';
    els.panel.setAttribute('aria-labelledby', 'planCommentsTitle');
    els.panel.hidden = true;
    els.panel.innerHTML = `
      <div class="comments-head">
        <h2 id="planCommentsTitle">التعليقات</h2>
        <button type="button" class="comments-close" data-c="close" aria-label="إغلاق التعليقات">×</button>
      </div>
      <div class="comments-list" data-c="list" aria-live="polite"></div>
      <form class="comments-form" data-c="form">
        <div class="comments-replying" data-c="replying" hidden><span data-c="replyLabel"></span><button type="button" data-c="replyCancel" aria-label="إلغاء الرد">×</button></div>
        <textarea data-c="input" maxlength="${MAX_COMMENT}" placeholder="اكتب تعليقك على الخطة..." aria-label="تعليق جديد"></textarea>
        <div class="comments-form-row">
          <span class="comments-error" data-c="error" role="alert"></span>
          <button type="submit" class="share-btn primary" data-c="submit">إضافة تعليق</button>
        </div>
      </form>
      <div class="comments-guest" data-c="guest" hidden>
        <p>سجّل دخولك عشان تقدر تعلّق على الخطة.</p>
        <button type="button" class="share-btn primary" data-c="login">دخول / إنشاء حساب</button>
      </div>`;
    document.body.appendChild(els.panel);
    els.panel.querySelectorAll('[data-c]').forEach(node => {
      els['c_' + node.dataset.c] = node;
    });
  }

  function bind() {
    els.shareBtn.addEventListener('click', () => openShare(app.getActivePlanId()));
    els.commentsBtn.addEventListener('click', openComments);
    els.share_close.addEventListener('click', closeShare);
    els.shareOverlay.addEventListener('click', (e) => {
      if (e.target === els.shareOverlay) closeShare();
    });
    els.share_create.addEventListener('click', createShare);
    els.share_copy.addEventListener('click', copyShare);
    els.share_revoke.addEventListener('click', revokeShare);
    els.share_link.addEventListener('focus', () => els.share_link.select());

    els.c_close.addEventListener('click', closeComments);
    els.c_form.addEventListener('submit', submitComment);
    els.c_input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        els.c_form.requestSubmit();
      }
    });
    els.c_login.addEventListener('click', () => app.openAuth('comment'));
    els.c_replyCancel.addEventListener('click', () => setReply(null));
    els.c_list.addEventListener('click', (e) => {
      const reply = e.target.closest('[data-reply-comment]');
      if (reply) {
        setReply(comments.find(c => c.id === reply.dataset.replyComment) || null);
        els.c_input.focus();
        return;
      }
      const btn = e.target.closest('[data-delete-comment]');
      if (btn) removeComment(btn.dataset.deleteComment, btn);
    });
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (!els.shareOverlay.hidden) closeShare();
      else if (!sharedId && !els.panel.hidden) closeComments();
    });
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && target && !els.panel.hidden) loadComments();
    });
  }

  // ---- share modal ----

  function setShareStatus(message, isError) {
    els.share_status.textContent = message || '';
    els.share_status.classList.toggle('is-error', !!isError);
  }

  function renderShare(state) {
    els.share_off.hidden = state !== 'off';
    els.share_on.hidden = state !== 'on';
    if (state === 'loading') {
      els.share_lead.textContent = 'جاري التحقق من حالة المشاركة...';
    } else if (state === 'off') {
      els.share_lead.textContent = 'أنشئ رابط للخطة. أي شخص عنده الرابط يقدر يشوف آخر نسخة منها ويعلّق عليها بعد تسجيل الدخول.';
    } else {
      const url = shareUrl(shareLinkId);
      els.share_lead.textContent = 'المشاركة مفعّلة. أي شخص عنده الرابط يقدر يشوف آخر نسخة من الخطة ويعلّق عليها بعد تسجيل الدخول.';
      els.share_link.value = url;
      els.share_open.href = url;
    }
  }

  async function openShare(planId) {
    if (!planId) return;
    if (!token()) {
      app.openAuth('share');
      return;
    }
    const seq = ++shareSeq;
    sharePlanId = planId;
    shareLinkId = null;
    shareLastFocus = document.activeElement;
    setShareStatus('');
    renderShare('loading');
    els.shareOverlay.hidden = false;
    els.shareOverlay.classList.add('open');
    els.share_close.focus();
    try {
      const known = knownShares.get(planId);
      const result = known && Date.now() - known.at < PENDING_MS
        ? { shareId: known.id }
        : await client().getShare(token(), planId);
      if (seq !== shareSeq) return;
      shareLinkId = result.shareId || null;
      renderShare(shareLinkId ? 'on' : 'off');
      (shareLinkId ? els.share_copy : els.share_create).focus();
    } catch (err) {
      if (seq !== shareSeq) return;
      if (handleAuthError(err)) {
        closeShare();
        app.openAuth('share');
        return;
      }
      els.share_lead.textContent = 'تعذّر جلب حالة المشاركة.';
      setShareStatus(err.message, true);
    }
  }

  function closeShare() {
    shareSeq++;
    els.shareOverlay.classList.remove('open');
    els.shareOverlay.hidden = true;
    sharePlanId = null;
    if (shareLastFocus && typeof shareLastFocus.focus === 'function') shareLastFocus.focus();
  }

  async function createShare() {
    const planId = sharePlanId;
    const plan = app.getPlan(planId);
    if (!plan) return;
    const seq = shareSeq;
    els.share_create.disabled = true;
    setShareStatus('جاري إنشاء الرابط...');
    try {
      await app.flushPlans();
      const result = await client().createShare(token(), planId, {
        projectName: plan.projectName,
        projectNameEn: plan.projectNameEn,
        projectCode: plan.projectCode,
        currentVersion: plan.currentVersion,
        updatedAt: plan.updatedAt,
        createdAt: plan.createdAt,
        form: { teamTag: (plan.form && plan.form.teamTag) || '' },
        planHtml: app.resolveHtml(plan)
      });
      knownShares.set(planId, { id: result.shareId, at: Date.now() });
      if (seq !== shareSeq) return;
      shareLinkId = result.shareId;
      renderShare('on');
      setShareStatus('تم إنشاء الرابط ✓');
      els.share_copy.focus();
    } catch (err) {
      if (seq !== shareSeq) return;
      if (handleAuthError(err)) {
        closeShare();
        app.openAuth('share');
        return;
      }
      setShareStatus(err.message, true);
    } finally {
      els.share_create.disabled = false;
    }
  }

  async function copyShare() {
    const ok = await app.copyText(els.share_link.value);
    setShareStatus(ok ? 'تم نسخ الرابط ✓' : 'ما قدرنا ننسخ — انسخه يدويًا.', !ok);
  }

  async function revokeShare() {
    const planId = sharePlanId;
    if (!planId) return;
    if (!root.confirm('نوقف مشاركة الخطة؟ الرابط الحالي ما راح يشتغل بعدها.')) return;
    const seq = shareSeq;
    els.share_revoke.disabled = true;
    try {
      await client().revokeShare(token(), planId);
      knownShares.set(planId, { id: null, at: Date.now() });
      if (seq !== shareSeq) return;
      shareLinkId = null;
      renderShare('off');
      setShareStatus('تم إيقاف المشاركة. التعليقات باقية عندك.');
    } catch (err) {
      if (seq !== shareSeq) return;
      setShareStatus(err.message, true);
    } finally {
      els.share_revoke.disabled = false;
    }
  }

  // ---- comments ----

  function mergeComments(list) {
    const now = Date.now();
    const byId = new Map((list || []).map(c => [c.id, c]));
    pendingAdded.forEach((entry, id) => {
      if (byId.has(id) || now - entry.at > PENDING_MS) pendingAdded.delete(id);
      else byId.set(id, entry.comment);
    });
    pendingDeleted.forEach((at, id) => {
      if (now - at > PENDING_MS) pendingDeleted.delete(id);
      else byId.delete(id);
    });
    return [...byId.values()].sort((a, b) => (Date.parse(a.createdAt) || 0) - (Date.parse(b.createdAt) || 0));
  }

  function setTarget(next) {
    const key = next ? JSON.stringify(next) : '';
    if (key === targetKey) return false;
    target = next;
    targetKey = key;
    loadSeq++;
    comments = [];
    commentsLoaded = false;
    commentsError = '';
    pendingAdded = new Map();
    pendingDeleted = new Map();
    els.c_input.value = '';
    els.c_error.textContent = '';
    setReply(null);
    renderComments();
    return true;
  }

  async function loadComments() {
    if (!target) return;
    const seq = ++loadSeq;
    try {
      const result = await client().getComments(token(), target);
      if (seq !== loadSeq) return;
      comments = mergeComments(result.comments);
      commentsLoaded = true;
      commentsError = '';
    } catch (err) {
      if (seq !== loadSeq) return;
      if (err && err.code === 'SHARE_NOT_FOUND' && sharedId) {
        showSharedError(err.message);
        return;
      }
      handleAuthError(err);
      commentsError = err.message || 'تعذّر جلب التعليقات.';
    }
    renderComments();
  }

  function renderComments() {
    els.count.textContent = String(comments.length);
    els.count.hidden = !comments.length;
    if (els.jumpCount) {
      els.jumpCount.textContent = String(comments.length);
      els.jumpCount.hidden = !comments.length;
    }
    const list = els.c_list;
    list.replaceChildren();
    if (!comments.length) {
      const text = commentsError || (commentsLoaded ? 'ما فيه تعليقات للحين.' : 'جاري تحميل التعليقات...');
      list.appendChild(el('p', 'comments-empty', text));
      return;
    }
    const ids = new Set(comments.map(c => c.id));
    const replies = new Map();
    comments.forEach(c => {
      if (c.parentId && ids.has(c.parentId)) {
        if (!replies.has(c.parentId)) replies.set(c.parentId, []);
        replies.get(c.parentId).push(c);
      }
    });
    const ordered = [];
    comments.forEach(c => {
      if (c.parentId && ids.has(c.parentId)) return;
      ordered.push(c, ...(replies.get(c.id) || []));
    });
    ordered.forEach(comment => {
      const isReply = !!(comment.parentId && ids.has(comment.parentId));
      const item = el('article', isReply ? 'comment-item is-reply' : 'comment-item');
      const top = el('div', 'comment-top');
      const name = String(comment.authorName || '؟');
      top.appendChild(el('span', 'comment-avatar', name.trim().charAt(0) || '؟'));
      const meta = el('div', 'comment-meta');
      const author = el('div', 'comment-author', name);
      if (comment.isOwner) author.appendChild(el('span', 'comment-badge', 'صاحب الخطة'));
      meta.appendChild(author);
      meta.appendChild(el('div', 'comment-date', app.formatDate(comment.createdAt)));
      top.appendChild(meta);
      if (comment.canDelete) {
        const del = el('button', 'comment-delete', 'حذف');
        del.type = 'button';
        del.dataset.deleteComment = comment.id;
        del.setAttribute('aria-label', 'حذف التعليق');
        top.appendChild(del);
      }
      item.appendChild(top);
      item.appendChild(el('p', 'comment-text', comment.text));
      if (token()) {
        const reply = el('button', 'comment-reply', 'رد');
        reply.type = 'button';
        reply.dataset.replyComment = comment.id;
        item.appendChild(reply);
      }
      list.appendChild(item);
    });
  }

  function setReply(comment) {
    replyTo = comment;
    els.c_replying.hidden = !comment;
    els.c_replyLabel.textContent = comment ? `رد على ${comment.authorName || ''}` : '';
    els.c_submit.textContent = comment ? 'إرسال الرد' : 'إضافة تعليق';
  }

  function syncComposer() {
    const signedIn = !!token();
    els.c_form.hidden = !signedIn;
    els.c_guest.hidden = signedIn;
  }

  function startPolling() {
    clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!document.hidden && target) loadComments();
    }, POLL_MS);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  function openComments() {
    if (!target) return;
    syncComposer();
    els.panel.hidden = false;
    renderComments();
    loadComments();
    startPolling();
    if (token()) els.c_input.focus();
  }

  function closeComments() {
    if (sharedId) return;
    els.panel.hidden = true;
    stopPolling();
  }

  async function submitComment(e) {
    e.preventDefault();
    const text = els.c_input.value.trim();
    els.c_error.textContent = '';
    if (!text) {
      els.c_error.textContent = 'اكتب تعليقك أول.';
      return;
    }
    if (!target || els.c_submit.disabled) return;
    const key = targetKey;
    els.c_submit.disabled = true;
    try {
      const result = await client().addComment(token(), target, text, replyTo && replyTo.id);
      if (key !== targetKey) return;
      loadSeq++;
      pendingAdded.set(result.comment.id, { comment: result.comment, at: Date.now() });
      comments = mergeComments(comments);
      commentsLoaded = true;
      els.c_input.value = '';
      const wasReply = !!replyTo;
      setReply(null);
      renderComments();
      if (!wasReply) els.c_list.scrollTop = els.c_list.scrollHeight;
    } catch (err) {
      if (key !== targetKey) return;
      if (handleAuthError(err)) {
        app.openAuth('comment');
        return;
      }
      els.c_error.textContent = err.message || 'تعذّر إضافة التعليق.';
    } finally {
      els.c_submit.disabled = false;
    }
  }

  async function removeComment(id, btn) {
    if (!target || !root.confirm('نحذف هذا التعليق؟')) return;
    const key = targetKey;
    btn.disabled = true;
    try {
      await client().deleteComment(token(), target, id);
      if (key !== targetKey) return;
      loadSeq++;
      pendingAdded.delete(id);
      pendingDeleted.set(id, Date.now());
      comments = mergeComments(comments);
      renderComments();
    } catch (err) {
      if (key !== targetKey) return;
      btn.disabled = false;
      if (handleAuthError(err)) {
        app.openAuth('comment');
        return;
      }
      els.c_error.textContent = err.message || 'تعذّر حذف التعليق.';
    }
  }

  // ---- shared view ----

  function buildSharedBanner() {
    const wrap = document.querySelector('.preview-wrap');
    els.banner = el('div', 'shared-banner');
    const copy = el('div');
    els.bannerTitle = el('h2', '', 'خطة مشتركة');
    els.bannerText = el('p', '', 'جاري تحميل الخطة...');
    copy.append(els.bannerTitle, els.bannerText);
    els.bannerActions = el('div', 'shared-banner-actions');
    els.banner.append(copy, els.bannerActions);
    wrap.insertBefore(els.banner, wrap.firstChild);

    els.panel.classList.remove('is-drawer');
    els.panel.classList.add('is-inline');
    els.c_close.hidden = true;
    document.querySelector('.app').prepend(els.panel);
  }

  function homeLink(label) {
    const link = el('a', 'share-btn secondary', label);
    link.href = homeUrl();
    return link;
  }

  function renderBanner() {
    const plan = sharedData.plan || {};
    els.bannerTitle.textContent = plan.projectName || plan.projectNameEn || 'خطة مشتركة';
    const parts = [];
    if (sharedData.ownerName) parts.push(`مشاركة من ${sharedData.ownerName}`);
    parts.push(`v${plan.version || 1}`);
    if (plan.updatedAt) parts.push(`آخر تحديث: ${app.formatDate(plan.updatedAt)}`);
    els.bannerText.textContent = parts.join(' · ');
    els.bannerActions.replaceChildren();
    if (sharedData.isOwner && sharedData.planId) {
      const edit = el('a', 'share-btn primary', 'تعديل الخطة');
      const url = new URL(homeUrl());
      url.searchParams.set('open', sharedData.planId);
      edit.href = url.toString();
      els.bannerActions.appendChild(edit);
    } else {
      els.bannerActions.appendChild(homeLink('الذهاب إلى خُطّة'));
    }
    const jump = el('button', 'share-btn secondary shared-jump', 'التعليقات');
    jump.type = 'button';
    els.jumpCount = el('span', 'share-count');
    els.jumpCount.hidden = true;
    jump.appendChild(els.jumpCount);
    jump.addEventListener('click', () => els.panel.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    els.bannerActions.prepend(jump);
  }

  function showSharedError(message) {
    stopPolling();
    setTarget(null);
    els.panel.hidden = true;
    document.body.classList.add('is-shared-error');
    els.bannerTitle.textContent = 'تعذّر فتح الخطة';
    els.bannerText.textContent = message || 'رابط المشاركة غير صالح.';
    els.bannerActions.replaceChildren(homeLink('الذهاب إلى خُطّة'));
    const preview = document.getElementById('docPreview');
    preview.replaceChildren(el('div', 'placeholder-msg', message || 'رابط المشاركة غير صالح.'));
    preview.style.minHeight = '';
    document.getElementById('downloadBtn').disabled = true;
  }

  async function loadShared() {
    const preview = document.getElementById('docPreview');
    if (!sharedData) preview.replaceChildren(el('div', 'placeholder-msg', 'جاري تحميل الخطة...'));
    try {
      const data = await client().getSharedPlan(sharedId, token());
      sharedData = data;
      const plan = data.plan || {};
      document.body.classList.remove('is-shared-error');
      preview.replaceChildren(sanitizePlanHtml(plan.planHtml));
      app.onSharedRendered(plan);
      document.title = `${plan.projectName || plan.projectNameEn || 'خطة'} — خُطّة`;
      renderBanner();
      setTarget({ shareId: sharedId });
      loadSeq++;
      comments = mergeComments(data.comments);
      commentsLoaded = true;
      commentsError = '';
      els.panel.hidden = false;
      syncComposer();
      renderComments();
      startPolling();
    } catch (err) {
      showSharedError(err.message);
    }
  }

  // ---- public ----

  function sync() {
    if (!app) return;
    if (sharedId) {
      syncComposer();
      return;
    }
    const planId = app.getActivePlanId();
    const ready = !!(planId && token() && app.hasPlan());
    els.shareBtn.hidden = !ready;
    els.commentsBtn.hidden = !ready;
    const changed = setTarget(ready ? { planId } : null);
    if (!ready) {
      closeComments();
      return;
    }
    syncComposer();
    if (changed) loadComments();
  }

  function onAuthChanged() {
    if (!app) return;
    if (sharedId) {
      pendingAdded.clear();
      loadShared();
      return;
    }
    sync();
  }

  function focusComposer() {
    if (els.panel.hidden && !sharedId) openComments();
    if (!els.c_form.hidden) els.c_input.focus();
  }

  function forgetPlan(planId) {
    knownShares.delete(planId);
    if (!token() || !client()) return;
    client().deleteCollab(token(), planId).catch(err => console.warn('تعذّر حذف بيانات المشاركة', err));
  }

  function init(options) {
    app = options;
    sharedId = new URLSearchParams(root.location.search).get('share') || '';
    buildDom();
    bind();
    if (sharedId) {
      document.body.classList.add('is-shared-view');
      buildSharedBanner();
      loadShared();
    } else {
      sync();
    }
  }

  root.KhuttaShareUI = {
    init,
    sync,
    openShare,
    openComments,
    onAuthChanged,
    focusComposer,
    forgetPlan,
    isSharedView: () => !!new URLSearchParams(root.location.search).get('share')
  };
})(window);
