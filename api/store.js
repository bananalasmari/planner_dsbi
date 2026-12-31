'use strict';

const storeService = require('../store/store.service');
const collabService = require('../store/collab.service');
const adminService = require('../store/admin.service');
const accountService = require('../store/account.service');
const mcpService = require('../store/mcp.service');

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  if (typeof res.status === 'function' && typeof res.json === 'function') {
    res.status(status).json(body);
    return;
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (_err) {
    const error = new Error('بيانات الإرسال غير صالحة.');
    error.status = 400;
    throw error;
  }
}

function routeNameFromPath(pathname, search) {
  const fromPath = String(pathname || '')
    .replace(/^\/\.netlify\/functions\/store\/?/, '')
    .replace(/^\/api\/store\/?/, '')
    .replace(/\/$/, '');
  const params = new URLSearchParams(search || '');
  return fromPath || params.get('action') || '';
}

function routeName(req) {
  const host = (req.headers && req.headers.host) || 'localhost';
  const url = new URL(req.url, `http://${host}`);
  return routeNameFromPath(url.pathname, url.search);
}

function getBearerToken(headers, body) {
  const auth = (headers && (headers.authorization || headers.Authorization)) || '';
  const match = String(auth).match(/^Bearer\s+(.+)$/i);
  if (match) return match[1].trim();
  if (body && body.token) return String(body.token).trim();
  return '';
}

async function handleStoreEvent({ method, route, body, headers, query }) {
  const verb = String(method || 'GET').toUpperCase();
  const action = String(route || '').replace(/\/$/, '');
  const params = new URLSearchParams(query || '');
  const token = getBearerToken(headers, body);
  const data = body || {};
  const queryTarget = { shareId: params.get('shareId'), planId: params.get('planId') };
  const bodyTarget = { shareId: data.shareId, planId: data.planId };

  if (verb === 'OPTIONS') {
    return { status: 204, body: {} };
  }

  if ((action === 'health' || action === '') && verb === 'GET') {
    return {
      status: 200,
      body: { ok: true, cloud: true }
    };
  }

  if (action === 'register' && verb === 'POST') {
    const result = await storeService.register({
      name: body && body.name,
      email: body && body.email,
      password: body && body.password
    });
    await adminService.trackLogin(result.user.id);
    let verificationSent = false;
    if (accountService.mailAvailable()) {
      try {
        await accountService.sendVerification(result.user);
        verificationSent = true;
      } catch (err) {
        console.warn('verification mail failed', err && err.message);
      }
    }
    return { status: 201, body: { ...result, verificationSent } };
  }

  if (action === 'login' && verb === 'POST') {
    const result = await storeService.login({
      email: body && body.email,
      password: body && body.password
    });
    await adminService.trackLogin(result.user.id);
    return { status: 200, body: result };
  }

  if (action === 'me' && verb === 'GET') {
    const token = getBearerToken(headers, body);
    const user = await storeService.me(token);
    return { status: 200, body: { user } };
  }

  if (action === 'me' && verb === 'PUT') {
    const user = await storeService.updateProfile(token, { role: data.role });
    return { status: 200, body: { user } };
  }

  if (action === 'plans' && verb === 'GET') {
    const token = getBearerToken(headers, body);
    const result = await storeService.listPlansForToken(token);
    await adminService.trackSeen(result.user.id);
    return { status: 200, body: result };
  }

  if (action === 'plans' && verb === 'PUT') {
    const token = getBearerToken(headers, body);
    const result = await storeService.putPlansForToken(token, body && body.plans, body && body.deletedPlanIds);
    await adminService.trackSeen(result.user.id);
    return { status: 200, body: result };
  }

  if (action === 'account/config' && verb === 'GET') {
    return { status: 200, body: { mail: accountService.mailAvailable() } };
  }
  if (action === 'mcp/connector' && verb === 'GET') {
    return { status: 200, body: await mcpService.connectorStatus(token) };
  }
  if (verb === 'POST') {
    switch (action) {
      case 'mcp/connector':
        return { status: 201, body: await mcpService.createConnector(token) };
      case 'mcp/connector/revoke':
        return { status: 200, body: await mcpService.revokeConnector(token) };
      case 'account/verify/send':
        return { status: 200, body: await accountService.requestVerification(token) };
      case 'account/verify':
        return { status: 200, body: await accountService.verifyEmail(token, data.code) };
      case 'account/reset/request':
        return { status: 200, body: await accountService.requestReset(data.email) };
      case 'account/reset': {
        const result = await accountService.resetPassword(data.email, data.code, data.password);
        await adminService.trackLogin(result.user.id);
        return { status: 200, body: result };
      }
      case 'account/password':
        return { status: 200, body: await accountService.changePassword(token, data.currentPassword, data.newPassword) };
      case 'notifications/read':
        return { status: 200, body: await collabService.markNotificationsRead(token) };
      case 'admin/announcement':
        return { status: 200, body: await adminService.setAnnouncement(token, data.text) };
      case 'admin/user/disable':
        return { status: 200, body: await adminService.setUserDisabled(token, data.userId, data.disabled === true) };
      case 'admin/user/reset':
        return { status: 200, body: await adminService.issueResetCode(token, data.userId) };
      default:
        break;
    }
  }
  if (action === 'notifications' && verb === 'GET') {
    return { status: 200, body: await collabService.getNotifications(token) };
  }
  if (action === 'announcement' && verb === 'GET') {
    return { status: 200, body: { announcement: await adminService.getAnnouncement() } };
  }

  if (action === 'admin' && verb === 'GET') {
    return { status: 200, body: await adminService.getAdminOverview(token) };
  }

  if (action === 'share' && verb === 'GET') {
    return { status: 200, body: await collabService.getShareStatus(token, params.get('planId')) };
  }
  if (action === 'share' && verb === 'POST') {
    return { status: 200, body: await collabService.createShare(token, data.planId, data.plan) };
  }
  if (action === 'share/revoke' && verb === 'POST') {
    return { status: 200, body: await collabService.revokeShare(token, data.planId) };
  }
  if (action === 'shared' && verb === 'GET') {
    return { status: 200, body: await collabService.getSharedPlan(params.get('id'), token) };
  }
  if (action === 'comments' && verb === 'GET') {
    return { status: 200, body: await collabService.getComments(token, queryTarget) };
  }
  if (action === 'comments' && verb === 'POST') {
    return { status: 201, body: await collabService.addComment(token, bodyTarget, data.text, data.parentId) };
  }
  if (action === 'comments/delete' && verb === 'POST') {
    return { status: 200, body: await collabService.deleteComment(token, bodyTarget, data.commentId) };
  }
  if (action === 'collab/delete' && verb === 'POST') {
    return { status: 200, body: await collabService.deleteCollab(token, data.planId) };
  }

  return {
    status: 404,
    body: {
      error: 'not_found',
      message: 'مسار التخزين غير معروف.'
    }
  };
}

async function handleStoreRequest(req, res) {
  try {
    const method = String(req.method || 'GET').toUpperCase();
    const body = method === 'POST' || method === 'PUT' || method === 'PATCH'
      ? await readJsonBody(req)
      : {};
    const result = await handleStoreEvent({
      method,
      route: routeName(req),
      query: String(req.url || '').split('?')[1] || '',
      body,
      headers: req.headers || {}
    });
    sendJson(res, result.status, result.body);
  } catch (err) {
    const status = Number(err && err.status) || 500;
    sendJson(res, status, {
      error: (err && err.code) || 'store_error',
      message: (err && err.message) || 'تعذر إكمال طلب التخزين.'
    });
  }
}

module.exports = handleStoreRequest;
module.exports.handleStoreRequest = handleStoreRequest;
module.exports.handleStoreEvent = handleStoreEvent;
module.exports.routeNameFromPath = routeNameFromPath;
