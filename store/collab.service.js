'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const storeService = require('./store.service');
const cryptoUtil = require('./store.crypto');

const { DATA_DIR, useNetlifyBlobs, getBlobStore, getPlans, findUserById } = storeService.storage;
const COLLAB_DIR = path.join(DATA_DIR, 'collab');
const MAX_COMMENT_LENGTH = 2000;
const MAX_COMMENTS = 300;
const MAX_HTML_LENGTH = 4 * 1024 * 1024;

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

function cleanId(value) {
  const id = String(value || '').trim();
  return /^[A-Za-z0-9_-]{1,80}$/.test(id) ? id : '';
}

function requireId(value) {
  const id = cleanId(value);
  if (!id) throw fail(400, 'معرّف غير صالح.');
  return id;
}

// ---- key/value storage (Netlify Blobs in production, JSON files locally) ----

function localFile(key) {
  return path.join(COLLAB_DIR, ...key.split('/')) + '.json';
}

async function kvGet(key) {
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-collab');
    return (await store.get(key, { type: 'json' })) || null;
  }
  try {
    return JSON.parse(fs.readFileSync(localFile(key), 'utf8'));
  } catch (_err) {
    return null;
  }
}

async function kvSet(key, value) {
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-collab');
    await store.setJSON(key, value);
    return;
  }
  const file = localFile(key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

async function kvDelete(key) {
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-collab');
    await store.delete(key);
    return;
  }
  fs.rmSync(localFile(key), { force: true });
}

async function kvList(prefix) {
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-collab');
    const listed = await store.list({ prefix });
    const keys = (listed.blobs || []).map(blob => blob.key);
    const values = await Promise.all(keys.map(key => store.get(key, { type: 'json' })));
    return values.filter(Boolean);
  }
  const dir = path.join(COLLAB_DIR, ...prefix.split('/').filter(Boolean));
  let names = [];
  try {
    names = fs.readdirSync(dir);
  } catch (_err) {
    return [];
  }
  const values = await Promise.all(
    names.filter(name => name.endsWith('.json')).map(name => kvGet(prefix + name.slice(0, -5)))
  );
  return values.filter(Boolean);
}

const planKey = (ownerId, planId) => `plans/${ownerId}/${planId}`;
const shareKey = (shareId) => `shares/${shareId}`;
const commentsPrefix = (ownerId, planId) => `comments/${ownerId}/${planId}/`;
const notificationsPrefix = (userId) => `notifications/${userId}/`;
const readKey = (userId) => `notifications-read/${userId}`;
const MAX_NOTIFICATIONS = 50;

// ---- helpers ----

async function optionalUser(token) {
  if (!token) return null;
  try {
    return await storeService.me(token);
  } catch (err) {
    if (err && err.status === 401) return null;
    throw err;
  }
}

function snapshotOf(plan) {
  const form = plan.form || {};
  const html = typeof plan.planHtml === 'string' ? plan.planHtml : '';
  if (html.length > MAX_HTML_LENGTH) throw fail(413, 'حجم الخطة كبير للمشاركة.');
  return {
    projectName: String(plan.projectName || form.productNameValue || ''),
    projectNameEn: String(plan.projectNameEn || form.projectName || ''),
    projectCode: String(plan.projectCode || ''),
    teamTag: String(form.teamTag || (plan.team && plan.team.tag) || ''),
    version: Number(plan.currentVersion) || 1,
    updatedAt: String(plan.updatedAt || plan.createdAt || new Date().toISOString()),
    planHtml: html
  };
}

function timeOf(iso) {
  return Date.parse(iso || '') || 0;
}

async function loadShare(shareId) {
  const id = cleanId(shareId);
  const share = id ? await kvGet(shareKey(id)) : null;
  if (!share || !share.ownerId || !share.planId) {
    throw fail(404, 'رابط المشاركة غير صالح أو تم إيقافه.', 'SHARE_NOT_FOUND');
  }
  return share;
}

async function currentSharedPlan(share) {
  const plans = await getPlans(share.ownerId);
  const live = plans.find(plan => plan && plan.id === share.planId);
  if (live && live.planHtml && timeOf(live.updatedAt) >= timeOf(share.snapshot && share.snapshot.updatedAt)) {
    return snapshotOf(live);
  }
  return share.snapshot;
}

async function listComments(ownerId, planId, viewer) {
  const comments = await kvList(commentsPrefix(ownerId, planId));
  return comments
    .sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt))
    .map(comment => publicComment(comment, ownerId, viewer));
}

function publicComment(comment, ownerId, viewer) {
  return {
    id: comment.id,
    authorName: comment.authorName,
    isOwner: comment.authorId === ownerId,
    text: comment.text,
    parentId: comment.parentId || null,
    createdAt: comment.createdAt,
    canDelete: !!viewer && (viewer.id === comment.authorId || viewer.id === ownerId)
  };
}

async function resolveTarget({ shareId, planId }, token, requireAuth) {
  if (shareId) {
    const share = await loadShare(shareId);
    const viewer = requireAuth ? await storeService.me(token) : await optionalUser(token);
    return { ownerId: share.ownerId, planId: share.planId, viewer, share };
  }
  const viewer = await storeService.me(token);
  return { ownerId: viewer.id, planId: requireId(planId), viewer };
}

// ---- sharing ----

async function getShareStatus(token, planId) {
  const user = await storeService.me(token);
  const id = requireId(planId);
  const record = await kvGet(planKey(user.id, id));
  return { shareId: (record && record.shareId) || null };
}

async function createShare(token, planId, plan) {
  const user = await storeService.me(token);
  const id = requireId(planId);
  const stored = (await getPlans(user.id)).find(item => item && item.id === id);
  const provided = plan && typeof plan === 'object' ? plan : null;
  let source = stored || provided;
  if (stored && provided && timeOf(provided.updatedAt) >= timeOf(stored.updatedAt)) source = provided;
  if (!source) throw fail(404, 'الخطة غير موجودة.');
  const snapshot = snapshotOf(source);
  if (!snapshot.planHtml) throw fail(400, 'ولّد الخطة أول قبل المشاركة.');

  const key = planKey(user.id, id);
  const record = await kvGet(key);
  const shareId = (record && record.shareId) || crypto.randomBytes(16).toString('hex');
  await kvSet(shareKey(shareId), {
    shareId,
    ownerId: user.id,
    ownerName: user.name,
    planId: id,
    createdAt: (record && record.createdAt) || new Date().toISOString(),
    snapshot
  });
  await kvSet(key, {
    ownerId: user.id,
    planId: id,
    shareId,
    createdAt: (record && record.createdAt) || new Date().toISOString()
  });
  return { shareId };
}

async function revokeShare(token, planId) {
  const user = await storeService.me(token);
  const id = requireId(planId);
  await dropShare(user.id, id);
  return { shareId: null };
}

async function dropShare(ownerId, planId) {
  const key = planKey(ownerId, planId);
  const record = await kvGet(key);
  if (record && record.shareId) await kvDelete(shareKey(record.shareId));
  await kvDelete(key);
}

async function getSharedPlan(shareId, token) {
  const share = await loadShare(shareId);
  const viewer = await optionalUser(token);
  const [plan, comments, owner] = await Promise.all([
    currentSharedPlan(share),
    listComments(share.ownerId, share.planId, viewer),
    findUserById(share.ownerId)
  ]);
  const isOwner = !!viewer && viewer.id === share.ownerId;
  return {
    shareId: share.shareId,
    ownerName: (owner && owner.name) || share.ownerName || '',
    isOwner,
    planId: isOwner ? share.planId : null,
    plan,
    comments
  };
}

// ---- comments ----

async function getComments(token, target) {
  const { ownerId, planId, viewer } = await resolveTarget(target, token, false);
  return { comments: await listComments(ownerId, planId, viewer) };
}

async function notifyComment({ ownerId, planId, viewer, share, comment, parent }) {
  const recipients = new Set([ownerId]);
  if (parent) recipients.add(parent.authorId);
  recipients.delete(viewer.id);
  if (!recipients.size) return;
  let planName = share && share.snapshot ? (share.snapshot.projectName || share.snapshot.projectNameEn) : '';
  if (!share) {
    const record = await kvGet(planKey(ownerId, planId));
    share = record && record.shareId ? await kvGet(shareKey(record.shareId)) : null;
    if (!share) return;
    planName = share.snapshot ? (share.snapshot.projectName || share.snapshot.projectNameEn) : '';
  }
  await Promise.all([...recipients].map(async (userId) => {
    const prefix = notificationsPrefix(userId);
    const id = cryptoUtil.randomId('ntf');
    await kvSet(prefix + id, {
      id,
      type: parent && parent.authorId === userId ? 'reply' : 'comment',
      authorName: viewer.name,
      planName: planName || '',
      planId: userId === ownerId ? planId : null,
      shareId: userId === ownerId ? null : share.shareId,
      commentId: comment.id,
      text: comment.text.slice(0, 140),
      createdAt: comment.createdAt
    });
    const all = (await kvList(prefix)).sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
    await Promise.all(all.slice(MAX_NOTIFICATIONS).map(n => kvDelete(prefix + n.id)));
  }));
}

async function getNotifications(token) {
  const user = await storeService.me(token);
  const [list, read] = await Promise.all([kvList(notificationsPrefix(user.id)), kvGet(readKey(user.id))]);
  const readAt = timeOf(read && read.readAt);
  const items = list
    .sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt))
    .slice(0, MAX_NOTIFICATIONS)
    .map(n => ({ ...n, unread: timeOf(n.createdAt) > readAt }));
  return { notifications: items, unread: items.filter(n => n.unread).length };
}

async function markNotificationsRead(token) {
  const user = await storeService.me(token);
  await kvSet(readKey(user.id), { readAt: new Date().toISOString() });
  return { ok: true };
}

async function addComment(token, target, text, parentId) {
  const { ownerId, planId, viewer, share } = await resolveTarget(target, token, true);
  const body = String(text || '').trim();
  if (!body) throw fail(400, 'اكتب تعليقك أول.');
  if (body.length > MAX_COMMENT_LENGTH) throw fail(400, `التعليق أطول من ${MAX_COMMENT_LENGTH} حرف.`);
  const prefix = commentsPrefix(ownerId, planId);
  const existing = await kvList(prefix);
  if (existing.length >= MAX_COMMENTS) throw fail(400, 'وصلت الخطة للحد الأقصى من التعليقات.');
  let parent = null;
  if (parentId) {
    parent = existing.find(c => c.id === cleanId(parentId)) || null;
    if (!parent) throw fail(404, 'التعليق الأصلي غير موجود.');
  }
  const comment = {
    id: cryptoUtil.randomId('cmt'),
    authorId: viewer.id,
    authorName: viewer.name,
    text: body,
    parentId: parent ? (parent.parentId || parent.id) : null,
    createdAt: new Date().toISOString()
  };
  await kvSet(prefix + comment.id, comment);
  try {
    await notifyComment({ ownerId, planId, viewer, share, comment, parent });
  } catch (err) {
    console.warn('notification failed', err && err.message);
  }
  return { comment: publicComment(comment, ownerId, viewer) };
}

async function deleteComment(token, target, commentId) {
  const { ownerId, planId, viewer } = await resolveTarget(target, token, true);
  const key = commentsPrefix(ownerId, planId) + requireId(commentId);
  const comment = await kvGet(key);
  if (!comment) throw fail(404, 'التعليق غير موجود.');
  if (comment.authorId !== viewer.id && viewer.id !== ownerId) {
    throw fail(403, 'ما تقدر تحذف هذا التعليق.');
  }
  await kvDelete(key);
  return { ok: true };
}

async function deleteCollab(token, planId) {
  const user = await storeService.me(token);
  const id = requireId(planId);
  await dropShare(user.id, id);
  const prefix = commentsPrefix(user.id, id);
  const comments = await kvList(prefix);
  await Promise.all(comments.map(comment => kvDelete(prefix + comment.id)));
  return { ok: true };
}

module.exports = {
  getShareStatus,
  createShare,
  revokeShare,
  getSharedPlan,
  getComments,
  addComment,
  deleteComment,
  deleteCollab,
  getNotifications,
  markNotificationsRead
};
