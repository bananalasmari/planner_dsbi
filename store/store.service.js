'use strict';

const fs = require('fs');
const path = require('path');
const cryptoUtil = require('./store.crypto');

const DATA_DIR = path.join(__dirname, '..', 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const PLANS_DIR = path.join(DATA_DIR, 'plans');
const DELETED_PLANS_DIR = path.join(DATA_DIR, 'deleted-plans');
const DELETED_PLANS_STORE = 'khutta-deleted-plans';
const ADMIN_EMAILS = new Set(['benoswaggy@gmail.com']);

function ensureLocalDirs() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(PLANS_DIR)) fs.mkdirSync(PLANS_DIR, { recursive: true });
  if (!fs.existsSync(USERS_FILE)) fs.writeFileSync(USERS_FILE, '[]', 'utf8');
}

function readJsonFile(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    const raw = fs.readFileSync(file, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw);
  } catch (_err) {
    return fallback;
  }
}

function writeJsonFile(file, value) {
  ensureLocalDirs();
  fs.writeFileSync(file, JSON.stringify(value, null, 2), 'utf8');
}

function useNetlifyBlobs() {
  return !!(
    process.env.NETLIFY ||
    process.env.NETLIFY_DEV ||
    process.env.NETLIFY_BLOBS_CONTEXT ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.env.AWS_EXECUTION_ENV ||
    process.env.LAMBDA_TASK_ROOT
  );
}

async function getBlobStore(name) {
  const { getStore } = require('@netlify/blobs');
  return getStore(name);
}

async function listUsers() {
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-users');
    const listed = await store.list();
    const keys = (listed.blobs || []).map(blob => blob.key).filter(key => !key.startsWith('id:'));
    const users = await Promise.all(keys.map(key => store.get(key, { type: 'json' })));
    return users.filter(user => user && user.id);
  }
  ensureLocalDirs();
  const users = readJsonFile(USERS_FILE, []);
  return Array.isArray(users) ? users : [];
}

async function saveUser(user) {
  if (!user || !user.id || !user.email) {
    const err = new Error('بيانات المستخدم غير مكتملة.');
    err.status = 400;
    throw err;
  }
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-users');
    await store.setJSON(user.email, user);
    await store.setJSON(`id:${user.id}`, { email: user.email });
    return user;
  }
  const users = await listUsers();
  const idx = users.findIndex(item => item.id === user.id || item.email === user.email);
  if (idx >= 0) users[idx] = user;
  else users.push(user);
  writeJsonFile(USERS_FILE, users);
  return user;
}

async function findUserByEmail(email) {
  const needle = String(email || '').trim().toLowerCase();
  if (!needle) return null;
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-users');
    return (await store.get(needle, { type: 'json' })) || null;
  }
  const users = await listUsers();
  return users.find(user => user.email === needle) || null;
}

async function findUserById(id) {
  const userId = String(id || '').trim();
  if (!userId) return null;
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-users');
    const pointer = await store.get(`id:${userId}`, { type: 'json' });
    if (!pointer || !pointer.email) return null;
    return (await store.get(pointer.email, { type: 'json' })) || null;
  }
  const users = await listUsers();
  return users.find(user => user.id === userId) || null;
}

function plansFileFor(userId) {
  return path.join(PLANS_DIR, `${userId}.json`);
}

function cleanPlanIds(ids) {
  if (!Array.isArray(ids)) return [];
  const clean = ids
    .filter(value => typeof value === 'string' || typeof value === 'number')
    .map(value => String(value).trim())
    .filter(value => value && value.length <= 120);
  return [...new Set(clean)];
}

function deletedPlansFileFor(userId) {
  return path.join(DELETED_PLANS_DIR, `${userId}.json`);
}

// One blob per deleted plan, so a stale read can never drop an earlier deletion.
function deletedPlanPrefix(userId) {
  return `${encodeURIComponent(userId)}/`;
}

async function getDeletedPlanIds(userId) {
  const id = String(userId || '').trim();
  if (!id) return [];
  if (useNetlifyBlobs()) {
    const store = await getBlobStore(DELETED_PLANS_STORE);
    const prefix = deletedPlanPrefix(id);
    const listed = await store.list({ prefix });
    return cleanPlanIds((listed.blobs || []).map(blob => {
      try {
        return decodeURIComponent(blob.key.slice(prefix.length));
      } catch (_err) {
        return '';
      }
    }));
  }
  return cleanPlanIds(readJsonFile(deletedPlansFileFor(id), []));
}

async function addDeletedPlanIds(userId, ids) {
  const existing = await getDeletedPlanIds(userId);
  const known = new Set(existing);
  const added = cleanPlanIds(ids).filter(planId => !known.has(planId));
  if (!added.length) return existing;
  const all = existing.concat(added);
  if (useNetlifyBlobs()) {
    const store = await getBlobStore(DELETED_PLANS_STORE);
    const prefix = deletedPlanPrefix(userId);
    const deletedAt = new Date().toISOString();
    await Promise.all(added.map(planId => store.setJSON(prefix + encodeURIComponent(planId), { deletedAt })));
    return all;
  }
  fs.mkdirSync(DELETED_PLANS_DIR, { recursive: true });
  fs.writeFileSync(deletedPlansFileFor(userId), JSON.stringify(all, null, 2), 'utf8');
  return all;
}

function withoutDeletedPlans(plans, deletedIds) {
  const list = Array.isArray(plans) ? plans : [];
  if (!deletedIds.length) return list;
  const deleted = new Set(deletedIds);
  return list.filter(plan => !(plan && deleted.has(String(plan.id))));
}

async function readStoredPlans(userId) {
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-plans');
    const plans = await store.get(userId, { type: 'json' });
    return Array.isArray(plans) ? plans : [];
  }
  ensureLocalDirs();
  const plans = readJsonFile(plansFileFor(userId), []);
  return Array.isArray(plans) ? plans : [];
}

async function getPlans(userId) {
  const id = String(userId || '').trim();
  if (!id) return [];
  const [plans, deletedIds] = await Promise.all([readStoredPlans(id), getDeletedPlanIds(id)]);
  return withoutDeletedPlans(plans, deletedIds);
}

async function savePlans(userId, plans) {
  const id = String(userId || '').trim();
  if (!id) {
    const err = new Error('معرّف المستخدم مطلوب.');
    err.status = 400;
    throw err;
  }
  const list = Array.isArray(plans) ? plans : [];
  if (useNetlifyBlobs()) {
    const store = await getBlobStore('khutta-plans');
    await store.setJSON(id, list);
    return list;
  }
  writeJsonFile(plansFileFor(id), list);
  return list;
}

function isAdminEmail(email) {
  return ADMIN_EMAILS.has(String(email || '').trim().toLowerCase());
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role || '',
    isAdmin: isAdminEmail(user.email),
    emailVerified: !!user.emailVerified
  };
}

const MAX_LOGIN_ATTEMPTS = 8;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const loginAttempts = new Map();

function issueToken(user) {
  return cryptoUtil.signToken({ userId: user.id, email: user.email, v: Number(user.tokenVersion) || 0 });
}

async function register({ name, email, password }) {
  const cleanName = String(name || '').trim();
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!cleanName) {
    const err = new Error('اكتب اسمك');
    err.status = 400;
    throw err;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    const err = new Error('الإيميل غير صحيح');
    err.status = 400;
    throw err;
  }
  if (String(password || '').length < 6) {
    const err = new Error('كلمة المرور لازم 6 خانات على الأقل');
    err.status = 400;
    throw err;
  }
  if (await findUserByEmail(cleanEmail)) {
    const err = new Error('هذا الإيميل مسجّل مسبقًا');
    err.status = 409;
    throw err;
  }
  const { salt, passwordHash } = cryptoUtil.hashPassword(password);
  const user = {
    id: cryptoUtil.randomId('usr'),
    name: cleanName,
    email: cleanEmail,
    passwordHash,
    salt,
    createdAt: new Date().toISOString()
  };
  await saveUser(user);
  return { token: issueToken(user), user: publicUser(user) };
}

async function login({ email, password }) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  const attempt = loginAttempts.get(cleanEmail);
  if (attempt && attempt.count >= MAX_LOGIN_ATTEMPTS && Date.now() - attempt.at < LOGIN_LOCK_MS) {
    const err = new Error('محاولات دخول كثيرة. المحاولة متاحة بعد 15 دقيقة.');
    err.status = 429;
    throw err;
  }
  const user = await findUserByEmail(cleanEmail);
  if (!user || !cryptoUtil.verifyPassword(password, user.salt, user.passwordHash)) {
    const fresh = attempt && Date.now() - attempt.at < LOGIN_LOCK_MS;
    loginAttempts.set(cleanEmail, { count: fresh ? attempt.count + 1 : 1, at: Date.now() });
    const err = new Error('الإيميل أو كلمة المرور غير صحيحة');
    err.status = 401;
    throw err;
  }
  loginAttempts.delete(cleanEmail);
  if (user.disabled) {
    const err = new Error('هذا الحساب موقوف. الرجاء التواصل مع إدارة خُطّة.');
    err.status = 403;
    err.code = 'ACCOUNT_DISABLED';
    throw err;
  }
  return { token: issueToken(user), user: publicUser(user) };
}

async function me(token) {
  const payload = cryptoUtil.verifyToken(token);
  if (!payload) {
    const err = new Error('انتهت الجلسة. سجّل دخولك مرة ثانية.');
    err.status = 401;
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  const user = await findUserById(payload.userId);
  if (!user) {
    const err = new Error('الحساب غير موجود.');
    err.status = 401;
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  if (user.disabled || (Number(payload.v) || 0) !== (Number(user.tokenVersion) || 0)) {
    const err = new Error(user.disabled ? 'هذا الحساب موقوف.' : 'انتهت الجلسة. سجّل دخولك مرة ثانية.');
    err.status = 401;
    err.code = 'UNAUTHORIZED';
    throw err;
  }
  return publicUser(user);
}

async function updateProfile(token, { role }) {
  const current = await me(token);
  const user = await findUserById(current.id);
  const cleanRole = String(role || '').replace(/\s+/g, ' ').trim();
  if (cleanRole.length > 80) {
    const err = new Error('الدور الوظيفي لازم يكون 80 حرف أو أقل.');
    err.status = 400;
    throw err;
  }
  const updated = { ...user, role: cleanRole };
  await saveUser(updated);
  return publicUser(updated);
}

async function requireUser(token) {
  const user = await me(token);
  return user;
}

async function listPlansForToken(token) {
  const user = await requireUser(token);
  const [stored, deletedPlanIds] = await Promise.all([readStoredPlans(user.id), getDeletedPlanIds(user.id)]);
  return { user, plans: withoutDeletedPlans(stored, deletedPlanIds), deletedPlanIds };
}

const planTime = (plan) => Date.parse((plan && (plan.updatedAt || plan.createdAt)) || '') || 0;

// A browser tab that was open before an MCP write must not overwrite that write.
function keepMcpPlans(incoming, stored) {
  const byId = new Map(incoming.filter(Boolean).map(plan => [String(plan.id), plan]));
  const result = incoming.slice();
  for (const plan of stored) {
    if (!plan || !plan.mcpUpdatedAt) continue;
    const local = byId.get(String(plan.id));
    if (!local) result.unshift(plan);
    else if (planTime(plan) > planTime(local)) result[result.indexOf(local)] = plan;
  }
  return result;
}

async function putPlansForToken(token, plans, deletedIds) {
  const user = await requireUser(token);
  const deletedPlanIds = await addDeletedPlanIds(user.id, deletedIds);
  const incoming = withoutDeletedPlans(plans, deletedPlanIds);
  const stored = withoutDeletedPlans(await readStoredPlans(user.id), deletedPlanIds);
  const saved = await savePlans(user.id, keepMcpPlans(incoming, stored));
  return { user, plans: saved, deletedPlanIds };
}

module.exports = {
  register,
  login,
  me,
  updateProfile,
  listPlansForToken,
  putPlansForToken,
  isAdminEmail,
  issueToken,
  publicUser,
  clearLoginAttempts: (email) => loginAttempts.delete(email),
  verifyToken: cryptoUtil.verifyToken,
  storage: { DATA_DIR, useNetlifyBlobs, getBlobStore, getPlans, findUserById, findUserByEmail, saveUser, listUsers, savePlans }
};
