(function (root) {
  'use strict';

  const POLL_MS = 45000;
  const DISMISS_KEY = 'khutta_announcement_dismissed';
  let bridge = null;
  let items = [];
  let unread = 0;
  let userId = '';
  let timer = null;
  let announcement = null;

  const $ = (id) => document.getElementById(id);
  const api = () => root.KhuttaStoreClient;

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  function renderBadge() {
    const badge = $('inboxBadge');
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.hidden = !unread;
    $('inboxBtn').setAttribute('aria-label', unread ? `الإشعارات، ${unread} جديدة` : 'الإشعارات');
  }

  function renderList() {
    const list = $('inboxList');
    list.replaceChildren();
    if (!items.length) {
      list.appendChild(el('p', 'inbox-empty', 'ما فيه إشعارات للحين.'));
      return;
    }
    items.forEach(n => {
      const btn = el('button', n.unread ? 'inbox-item is-unread' : 'inbox-item');
      btn.type = 'button';
      const title = el('span', 'inbox-title');
      title.appendChild(el('strong', '', n.authorName || ''));
      title.appendChild(document.createTextNode(n.type === 'reply' ? ' رد على تعليقك' : ' علّق على خطتك'));
      if (n.planName) title.appendChild(el('bdi', 'inbox-plan', ` · ${n.planName}`));
      btn.append(title, el('span', 'inbox-text', n.text), el('span', 'inbox-date', bridge.formatDate(n.createdAt)));
      btn.addEventListener('click', () => openItem(n));
      list.appendChild(btn);
    });
  }

  function openItem(n) {
    close();
    if (n.planId) bridge.openPlanComments(n.planId);
    else if (n.shareId) {
      const url = new URL(location.href);
      url.search = '';
      url.hash = '';
      url.searchParams.set('share', n.shareId);
      location.href = url.toString();
    }
  }

  async function load() {
    const token = bridge.getToken();
    if (!token) return;
    try {
      const result = await api().get('notifications', token);
      if (bridge.getToken() !== token) return;
      items = result.notifications || [];
      unread = result.unread || 0;
      if (!$('inboxPanel').hidden && unread) {
        renderList();
        markRead();
      }
      renderBadge();
    } catch (_err) { /* keep the last state */ }
  }

  function markRead() {
    if (!unread) return;
    unread = 0;
    renderBadge();
    api().post('notifications/read', {}, bridge.getToken()).catch(() => {});
  }

  function open() {
    renderList();
    $('inboxPanel').hidden = false;
    $('inboxBtn').setAttribute('aria-expanded', 'true');
    markRead();
    items = items.map(n => ({ ...n, unread: false }));
  }

  function close() {
    $('inboxPanel').hidden = true;
    $('inboxBtn').setAttribute('aria-expanded', 'false');
  }

  function renderAnnouncement() {
    const bar = $('broadcastBar');
    const show = !!announcement && localStorage.getItem(DISMISS_KEY) !== announcement.id;
    bar.hidden = !show;
    $('broadcastText').textContent = show ? announcement.text : '';
  }

  function setAnnouncement(value) {
    announcement = value || null;
    renderAnnouncement();
  }

  async function loadAnnouncement() {
    try {
      setAnnouncement((await api().get('announcement')).announcement);
    } catch (_err) { /* ignore */ }
  }

  function sync(user) {
    if (!bridge) return;
    const next = user ? user.id : '';
    $('inboxWrap').hidden = !next;
    if (next === userId) return;
    userId = next;
    items = [];
    unread = 0;
    close();
    renderBadge();
    clearInterval(timer);
    if (next) {
      load();
      timer = setInterval(() => {
        if (document.hidden) return;
        load();
        loadAnnouncement();
      }, POLL_MS);
    }
  }

  function init(nextBridge) {
    bridge = nextBridge;
    $('inboxBtn').addEventListener('click', () => ($('inboxPanel').hidden ? open() : close()));
    document.addEventListener('click', (e) => {
      if (!$('inboxPanel').hidden && !e.composedPath().includes($('inboxWrap'))) close();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !$('inboxPanel').hidden) {
        close();
        $('inboxBtn').focus();
      }
    });
    $('broadcastClose').addEventListener('click', () => {
      if (announcement) localStorage.setItem(DISMISS_KEY, announcement.id);
      renderAnnouncement();
    });
    loadAnnouncement();
  }

  root.KhuttaInbox = { init, sync, setAnnouncement };
})(window);
