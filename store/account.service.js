'use strict';

const crypto = require('crypto');
const storeService = require('./store.service');
const cryptoUtil = require('./store.crypto');
const { createKv, fail } = require('./kv');

const { useNetlifyBlobs, findUserById, findUserByEmail, saveUser } = storeService.storage;
const kv = createKv('account');
const CODE_TTL_MS = 15 * 60 * 1000;
const ADMIN_CODE_TTL_MS = 24 * 60 * 60 * 1000;
const RESEND_MS = 60 * 1000;
const MAX_TRIES = 5;

function mailConfigured() {
  return !!(process.env.RESEND_API_KEY && process.env.MAIL_FROM);
}

// Locally, codes are printed to the server console when no mail provider is set.
function mailAvailable() {
  return mailConfigured() || !useNetlifyBlobs();
}

async function sendMail(to, subject, text) {
  if (!mailConfigured()) {
    if (useNetlifyBlobs()) throw fail(503, 'خدمة الإيميل غير مفعّلة حاليًا.', 'MAIL_UNAVAILABLE');
    console.log(`[mail:dev] to=${to} ${subject}: ${text}`);
    return;
  }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: process.env.MAIL_FROM, to: [to], subject, text })
  });
  if (!res.ok) {
    console.error('mail failed', res.status, await res.text().catch(() => ''));
    throw fail(502, 'تعذّر إرسال الإيميل. نرجو المحاولة بعد شوي.');
  }
}

const codeKey = (kind, userId) => `codes/${kind}/${userId}`;
const hashCode = (userId, code) => crypto.createHash('sha256').update(`${userId}:${code}`).digest('hex');

async function createCode(kind, userId, ttl = CODE_TTL_MS, byAdmin = false) {
  const key = codeKey(kind, userId);
  const prev = await kv.get(key);
  if (!byAdmin && prev && Date.now() - prev.createdAt < RESEND_MS) {
    throw fail(429, 'تم إرسال رمز قبل شوي. يمكن طلب رمز جديد بعد دقيقة.');
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const now = Date.now();
  await kv.set(key, { hash: hashCode(userId, code), createdAt: now, expiresAt: now + ttl, tries: 0, byAdmin });
  return code;
}

async function consumeCode(kind, userId, input) {
  const key = codeKey(kind, userId);
  const record = await kv.get(key);
  const invalid = () => fail(400, 'الرمز غير صحيح أو منتهي.', 'INVALID_CODE');
  if (!record || record.expiresAt < Date.now() || record.tries >= MAX_TRIES) throw invalid();
  const code = String(input || '').replace(/\s+/g, '');
  const ok = crypto.timingSafeEqual(Buffer.from(hashCode(userId, code), 'hex'), Buffer.from(record.hash, 'hex'));
  if (!ok) {
    await kv.set(key, { ...record, tries: record.tries + 1 });
    throw invalid();
  }
  await kv.remove(key);
}

function checkPassword(password) {
  const value = String(password || '');
  if (value.length < 6) throw fail(400, 'كلمة المرور لازم 6 خانات على الأقل');
  if (value.length > 200) throw fail(400, 'كلمة المرور طويلة جدًا.');
  return value;
}

async function setPassword(user, password, extra = {}) {
  const { salt, passwordHash } = cryptoUtil.hashPassword(checkPassword(password));
  const updated = { ...user, ...extra, salt, passwordHash, tokenVersion: (Number(user.tokenVersion) || 0) + 1 };
  await saveUser(updated);
  storeService.clearLoginAttempts(user.email);
  return { token: storeService.issueToken(updated), user: storeService.publicUser(updated) };
}

async function sendVerification(user) {
  const code = await createCode('verify', user.id);
  await sendMail(user.email, 'تأكيد إيميلك في خُطّة', `رمز تأكيد الإيميل: ${code}\nالرمز صالح لمدة 15 دقيقة.`);
}

async function requestVerification(token) {
  const user = await storeService.me(token);
  if (user.emailVerified) return { ok: true, verified: true };
  if (!mailAvailable()) throw fail(503, 'خدمة الإيميل غير مفعّلة حاليًا.', 'MAIL_UNAVAILABLE');
  await sendVerification(user);
  return { ok: true };
}

async function verifyEmail(token, code) {
  const current = await storeService.me(token);
  await consumeCode('verify', current.id, code);
  const user = { ...(await findUserById(current.id)), emailVerified: true };
  await saveUser(user);
  return { user: storeService.publicUser(user) };
}

async function requestReset(email) {
  if (!mailAvailable()) return { ok: true, mail: false };
  const user = await findUserByEmail(email);
  if (user && !user.disabled) {
    try {
      const code = await createCode('reset', user.id);
      await sendMail(user.email, 'استرجاع كلمة المرور في خُطّة', `رمز استرجاع كلمة المرور: ${code}\nالرمز صالح لمدة 15 دقيقة. إذا ما كان الطلب منك، تجاهل هالرسالة.`);
    } catch (err) {
      if (err.status !== 429) throw err;
    }
  }
  return { ok: true, mail: true };
}

async function resetPassword(email, code, password) {
  checkPassword(password);
  const user = await findUserByEmail(email);
  if (!user || user.disabled) throw fail(400, 'الرمز غير صحيح أو منتهي.', 'INVALID_CODE');
  const record = await kv.get(codeKey('reset', user.id));
  await consumeCode('reset', user.id, code);
  // A code delivered by email also proves ownership of the address.
  const extra = record && !record.byAdmin ? { emailVerified: true } : {};
  return setPassword(user, password, extra);
}

async function changePassword(token, currentPassword, newPassword) {
  const current = await storeService.me(token);
  const user = await findUserById(current.id);
  if (!cryptoUtil.verifyPassword(currentPassword, user.salt, user.passwordHash)) {
    throw fail(400, 'كلمة المرور الحالية غير صحيحة.');
  }
  return setPassword(user, newPassword);
}

async function adminResetCode(userId) {
  return createCode('reset', userId, ADMIN_CODE_TTL_MS, true);
}

module.exports = {
  mailAvailable,
  sendVerification,
  requestVerification,
  verifyEmail,
  requestReset,
  resetPassword,
  changePassword,
  adminResetCode
};
