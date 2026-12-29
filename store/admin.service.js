'use strict';

const fs = require('fs');
const path = require('path');
const storeService = require('./store.service');
const accountService = require('./account.service');
const { createKv, fail } = require('./kv');

const kv = createKv('admin');

const { DATA_DIR, useNetlifyBlobs, getBlobStore, getPlans, listUsers, findUserById, saveUser } = storeService.storage;
const ACTIVITY_DIR = path.join(DATA_DIR, 'activity');
const ACTIVITY_STORE = 'khutta-activity';
const SEEN_THROTTLE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const RIYADH_OFFSET_MS = 3 * 60 * 60 * 1000;
const HISTORY_DAYS = 30;
const lastSeenCache = new Map();

function toMs(value) {
  const ms = Date.parse(value || '');
  return Number.isFinite(ms) ? ms : 0;
}

function dayKey(ms) {
  return new Date(ms + RIYADH_OFFSET_MS).toISOString().slice(0, 10);
}

function iso(ms) {
  return ms ? new Date(ms).toISOString() : '';
}

function emptyActivity() {
  return { days: new Set(), logins: [], lastSeen: 0 };
}

function activityFile(userId) {
  return path.join(ACTIVITY_DIR, `${encodeURIComponent(userId)}.json`);
}

function readLocal(userId) {
  try {
    return JSON.parse(fs.readFileSync(activityFile(userId), 'utf8')) || {};
  } catch (_err) {
    return {};
  }
}

async function writeActivity(userId, isLogin) {
  const now = Date.now();
  const day = dayKey(now);
  if (useNetlifyBlobs()) {
    const store = await getBlobStore(ACTIVITY_STORE);
    const id = encodeURIComponent(userId);
    const writes = [
      store.set(`seen/${day}/${id}`, '1'),
      store.setJSON(`last/${id}`, { at: now })
    ];
    if (isLogin) writes.push(store.set(`login/${now}/${id}`, '1'));
    await Promise.all(writes);
    return;
  }
  const prev = readLocal(userId);
  const days = new Set(prev.days || []);
  days.add(day);
  const logins = Array.isArray(prev.logins) ? prev.logins : [];
  if (isLogin) logins.push(now);
  fs.mkdirSync(ACTIVITY_DIR, { recursive: true });
  fs.writeFileSync(activityFile(userId), JSON.stringify({ days: [...days], logins, lastSeen: now }), 'utf8');
}

// Usage tracking must never block signing in or saving plans.
async function track(userId, isLogin) {
  if (!userId) return;
  const now = Date.now();
  const prev = lastSeenCache.get(userId) || 0;
  if (!isLogin && now - prev < SEEN_THROTTLE_MS && dayKey(prev) === dayKey(now)) return;
  lastSeenCache.set(userId, now);
  try {
    await writeActivity(userId, isLogin);
  } catch (err) {
    lastSeenCache.delete(userId);
    console.warn('activity tracking failed', err && err.message);
  }
}

async function readAllActivity(userIds) {
  const map = new Map(userIds.map(id => [id, emptyActivity()]));
  if (useNetlifyBlobs()) {
    const store = await getBlobStore(ACTIVITY_STORE);
    const listed = await store.list();
    const lasts = [];
    for (const blob of listed.blobs || []) {
      const parts = blob.key.split('/');
      const entry = map.get(decodeURIComponent(parts[parts.length - 1]));
      if (!entry) continue;
      if (parts[0] === 'seen') entry.days.add(parts[1]);
      else if (parts[0] === 'login') entry.logins.push(Number(parts[1]) || 0);
      else if (parts[0] === 'last') {
        lasts.push(store.get(blob.key, { type: 'json' }).then(v => { entry.lastSeen = (v && Number(v.at)) || 0; }));
      }
    }
    await Promise.all(lasts);
    return map;
  }
  for (const [id, entry] of map) {
    const data = readLocal(id);
    (data.days || []).forEach(d => entry.days.add(d));
    entry.logins = Array.isArray(data.logins) ? data.logins : [];
    entry.lastSeen = Number(data.lastSeen) || 0;
  }
  return map;
}

function planSummary(plan) {
  const scope = Array.isArray(plan.scope) ? plan.scope : ((plan.form && plan.form.reqItems) || []);
  const items = Array.isArray(scope) ? scope.filter(item => item && String(item.text || '').trim()).length : 0;
  return {
    id: String(plan.id || ''),
    projectName: String(plan.projectName || plan.projectNameEn || ''),
    createdAt: plan.createdAt || plan.generatedDate || plan.updatedAt || '',
    updatedAt: plan.updatedAt || plan.createdAt || '',
    currentVersion: Number(plan.currentVersion) || 1,
    teamCount: Number(plan.teamCount) || 0,
    duration: Number(plan.duration) || 0,
    buildTimeSec: Number(plan.buildTimeSec) || 0,
    buildTimeEstimatedSec: Number(plan.buildTimeEstimatedSec) || 0,
    itemCount: items
  };
}

async function requireAdmin(token) {
  const viewer = await storeService.me(token);
  if (!viewer.isAdmin) {
    const err = new Error('هذي الصفحة خاصة بالإدارة.');
    err.status = 403;
    err.code = 'FORBIDDEN';
    throw err;
  }
  return viewer;
}

async function getAnnouncement() {
  const value = await kv.get('announcement');
  return value && value.text ? value : null;
}

async function setAnnouncement(token, text) {
  await requireAdmin(token);
  const body = String(text || '').trim();
  if (!body) {
    await kv.remove('announcement');
    return { announcement: null };
  }
  if (body.length > 300) throw fail(400, 'الإعلان لازم يكون 300 حرف أو أقل.');
  const announcement = { id: Date.now().toString(36), text: body, createdAt: new Date().toISOString() };
  await kv.set('announcement', announcement);
  return { announcement };
}

async function managedUser(token, userId) {
  const admin = await requireAdmin(token);
  const user = await findUserById(userId);
  if (!user) throw fail(404, 'المستخدم غير موجود.');
  if (user.id === admin.id || storeService.isAdminEmail(user.email)) throw fail(400, 'ما يمكن تنفيذ هذا الإجراء على حساب الإدارة.');
  return user;
}

async function setUserDisabled(token, userId, disabled) {
  const user = await managedUser(token, userId);
  const next = !!disabled;
  await saveUser({ ...user, disabled: next, tokenVersion: (Number(user.tokenVersion) || 0) + (next ? 1 : 0) });
  return { ok: true, disabled: next };
}

async function issueResetCode(token, userId) {
  const user = await managedUser(token, userId);
  if (user.disabled) throw fail(400, 'الحساب موقوف.');
  return { code: await accountService.adminResetCode(user.id) };
}

async function getAdminOverview(token) {
  await requireAdmin(token);

  const accounts = (await listUsers()).filter(u => u && u.id);
  const [activity, planLists] = await Promise.all([
    readAllActivity(accounts.map(u => u.id)),
    Promise.all(accounts.map(u => getPlans(u.id)))
  ]);

  const now = Date.now();
  const daily = new Map();
  for (let i = HISTORY_DAYS - 1; i >= 0; i--) {
    const key = dayKey(now - i * DAY_MS);
    daily.set(key, { date: key, users: new Set(), logins: 0, plans: 0, signups: 0 });
  }
  const mark = (key, userId) => {
    const d = daily.get(key);
    if (d) d.users.add(userId);
  };

  const plans = [];
  const logins = [];
  const users = accounts.map((account, index) => {
    const act = activity.get(account.id);
    const created = toMs(account.createdAt);
    const userPlans = planLists[index].filter(p => p && typeof p === 'object').map(planSummary);
    const lastLogin = act.logins.reduce((m, at) => Math.max(m, at), 0);
    let lastActive = Math.max(act.lastSeen, created, lastLogin);

    act.days.forEach(key => mark(key, account.id));
    if (created) {
      const d = daily.get(dayKey(created));
      if (d) {
        d.signups += 1;
        d.users.add(account.id);
      }
    }
    act.logins.forEach(at => {
      const d = daily.get(dayKey(at));
      if (d) {
        d.logins += 1;
        d.users.add(account.id);
      }
      logins.push({ userId: account.id, name: account.name, email: account.email, at: iso(at) });
    });
    userPlans.forEach(plan => {
      const c = toMs(plan.createdAt);
      const u = toMs(plan.updatedAt);
      lastActive = Math.max(lastActive, c, u);
      if (c) {
        const d = daily.get(dayKey(c));
        if (d) {
          d.plans += 1;
          d.users.add(account.id);
        }
      }
      if (u) mark(dayKey(u), account.id);
      plans.push({ ...plan, userId: account.id });
    });

    return {
      id: account.id,
      name: account.name || '',
      email: account.email || '',
      role: account.role || '',
      isAdmin: storeService.isAdminEmail(account.email),
      disabled: !!account.disabled,
      emailVerified: !!account.emailVerified,
      createdAt: account.createdAt || '',
      lastLoginAt: iso(lastLogin),
      loginCount: act.logins.length,
      lastActiveAt: iso(lastActive),
      planCount: userPlans.length
    };
  });

  logins.sort((a, b) => toMs(b.at) - toMs(a.at));
  return {
    generatedAt: iso(now),
    users,
    plans,
    daily: [...daily.values()].map(d => ({ date: d.date, users: d.users.size, userIds: [...d.users], logins: d.logins, plans: d.plans, signups: d.signups })),
    recentLogins: logins.slice(0, 15),
    announcement: await getAnnouncement()
  };
}

module.exports = {
  trackLogin: (userId) => track(userId, true),
  trackSeen: (userId) => track(userId, false),
  getAdminOverview,
  getAnnouncement,
  setAnnouncement,
  setUserDisabled,
  issueResetCode
};
