'use strict';

const crypto = require('crypto');
const storeService = require('./store.service');
const collabService = require('./collab.service');
const catalog = require('./catalog.json');
const { createKv, fail } = require('./kv');

const { getPlans, savePlans, findUserById } = storeService.storage;
const kv = createKv('mcp');
const PLAN_LIMIT = 40;
const VERSION_LIMIT = 30;
const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// ---- connector tokens ----

const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');

async function connectorStatus(token) {
  const user = await storeService.me(token);
  const record = await kv.get(`users/${user.id}`);
  return { connected: !!record, createdAt: record ? record.createdAt : '' };
}

async function dropConnector(userId) {
  const record = await kv.get(`users/${userId}`);
  if (record) await kv.remove(`tokens/${record.hash}`);
  await kv.remove(`users/${userId}`);
}

async function createConnector(token) {
  const current = await storeService.me(token);
  const user = await findUserById(current.id);
  await dropConnector(user.id);
  const secret = 'kht_' + crypto.randomBytes(24).toString('base64url');
  const h = hash(secret);
  const createdAt = new Date().toISOString();
  await kv.set(`tokens/${h}`, { userId: user.id, v: Number(user.tokenVersion) || 0, createdAt });
  await kv.set(`users/${user.id}`, { hash: h, createdAt });
  return { token: secret, createdAt };
}

async function revokeConnector(token) {
  const user = await storeService.me(token);
  await dropConnector(user.id);
  return { connected: false };
}

async function userForConnector(secret) {
  if (!/^kht_[A-Za-z0-9_-]{20,}$/.test(String(secret || ''))) return null;
  const h = hash(secret);
  const record = await kv.get(`tokens/${h}`);
  if (!record) return null;
  const [owner, user] = await Promise.all([kv.get(`users/${record.userId}`), findUserById(record.userId)]);
  if (!owner || owner.hash !== h || !user || user.disabled) return null;
  if ((Number(record.v) || 0) !== (Number(user.tokenVersion) || 0)) return null;
  return user;
}

// ---- plan helpers ----

const norm = (v) => String(v || '').trim().toLowerCase();
const text = (v, max = 500) => String(v == null ? '' : v).trim().slice(0, max);

function findIn(list, value) {
  const q = norm(value);
  if (!q) return null;
  const exact = list.find(i => norm(i.ar) === q || norm(i.en) === q);
  if (exact) return exact;
  const partial = list.filter(i => norm(i.ar).includes(q) || norm(i.en).includes(q));
  return partial.length === 1 ? partial[0] : null;
}

function employee(value) {
  const found = findIn(catalog.employees, value);
  if (!found) throw fail(400, `Unknown or ambiguous employee "${value}". Use list_catalog to see valid names.`);
  return found.ar;
}

function team(value) {
  if (!value) return '';
  const found = findIn(catalog.teams, value);
  if (!found) throw fail(400, `Unknown team "${value}". Valid teams: ${catalog.teams.map(t => t.en).join(', ')}.`);
  return found.ar;
}

function date(value, field) {
  const v = text(value, 20);
  if (!v) return '';
  const d = new Date(v + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || isNaN(d) || d.toISOString().slice(0, 10) !== v) {
    throw fail(400, `${field} must be a date in YYYY-MM-DD format.`);
  }
  return v;
}

function workingDays(start, end, holidays) {
  if (!start || !end || end < start) return null;
  let count = 0;
  for (let d = new Date(start + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const day = d.getUTCDay();
    if (day !== 5 && day !== 6 && !holidays.includes(d.toISOString().slice(0, 10))) count++;
  }
  return count;
}

function today() {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

function tasksFrom(list) {
  if (!Array.isArray(list) || !list.length) throw fail(400, 'tasks must contain at least one task.');
  if (list.length > 100) throw fail(400, 'A plan can have at most 100 tasks.');
  return list.map((raw, i) => {
    const t = typeof raw === 'string' ? { title: raw } : (raw || {});
    const title = text(t.title, 300);
    if (!title) throw fail(400, `Task ${i + 1} needs a title.`);
    const startDate = date(t.start_date, `task ${i + 1} start_date`);
    const endDate = date(t.end_date, `task ${i + 1} end_date`);
    if (startDate && endDate && endDate < startDate) throw fail(400, `Task ${i + 1} ends before it starts.`);
    const features = Number(t.features) > 0 ? String(Math.round(Number(t.features))) : '';
    return { text: title, features, startDate, endDate, sprintId: '', assignee: t.assignee ? employee(t.assignee) : '' };
  });
}

function buildForm(args, base = {}) {
  const form = {
    logoDataUrl: null, teamTag: '', ticketNum: '', sprintNum: '', includeSprintFields: false, sprintItems: [],
    productNameValue: '', projectName: '', reqItems: [], includeFeaturesToggle: false, includeFeatures: false,
    includeTaskDatesToggle: false, includeTaskDates: false, startDate: today(), endDate: '', tbdEnd: false,
    includeLeave: false, includeReleasePhases: false, selectedHolidays: [], selectedAssignees: [],
    assigneeGrades: {}, feedbackDays: '', dependencies: '', releasePhases: [],
    ...base
  };
  if (args.project_name !== undefined) {
    const name = text(args.project_name, 150);
    if (!name) throw fail(400, 'project_name is required.');
    const product = catalog.products.find(p => norm(p.ar) === norm(name) || norm(p.en) === norm(name));
    form.productNameValue = product ? product.ar : name;
    form.projectName = product ? product.en : name;
  }
  if (args.project_name_en !== undefined && text(args.project_name_en)) form.projectName = text(args.project_name_en, 150);
  if (args.team !== undefined) form.teamTag = team(args.team);
  if (args.ticket_number !== undefined) form.ticketNum = text(args.ticket_number, 30).replace(/^DSBI-/i, '');
  if (args.sprint !== undefined) form.sprintNum = text(args.sprint, 60);
  if (args.start_date !== undefined) form.startDate = date(args.start_date, 'start_date') || today();
  if (args.end_date !== undefined) {
    form.endDate = date(args.end_date, 'end_date');
    form.tbdEnd = !form.endDate;
  }
  if (args.tasks !== undefined) {
    form.reqItems = tasksFrom(args.tasks);
    form.includeFeatures = form.includeFeaturesToggle = form.reqItems.some(t => t.features);
    form.includeTaskDates = form.includeTaskDatesToggle = form.reqItems.some(t => t.startDate || t.endDate);
  }
  if (args.assignees !== undefined) {
    if (!Array.isArray(args.assignees)) throw fail(400, 'assignees must be a list of names.');
    form.selectedAssignees = [...new Set(args.assignees.map(employee))];
  }
  form.selectedAssignees = [...new Set([...form.selectedAssignees, ...form.reqItems.map(t => t.assignee).filter(Boolean)])];
  form.assigneeGrades = Object.fromEntries(form.selectedAssignees.map(n => [n, (form.assigneeGrades || {})[n] || '']));
  if (args.holidays !== undefined) {
    if (!Array.isArray(args.holidays)) throw fail(400, 'holidays must be a list of dates.');
    form.selectedHolidays = [...new Set(args.holidays.map(h => date(h, 'holiday')).filter(Boolean))];
    form.includeLeave = form.selectedHolidays.length > 0;
  }
  if (args.feedback_days !== undefined) form.feedbackDays = Number(args.feedback_days) > 0 ? String(Math.round(Number(args.feedback_days))) : '';
  if (args.dependencies !== undefined) form.dependencies = text(args.dependencies, 2000);
  if (!form.endDate) form.tbdEnd = true;
  if (form.endDate && form.endDate < form.startDate) throw fail(400, 'end_date must be on or after start_date.');
  return form;
}

function payloadFrom(userId, form, now, previous = {}) {
  const items = form.reqItems.filter(t => String(t.text || '').trim());
  const includeFeatures = !!form.includeFeaturesToggle;
  const holidays = form.includeLeave ? form.selectedHolidays : [];
  return {
    userId,
    projectName: form.productNameValue || form.projectName || 'خطة بدون اسم',
    projectNameEn: form.projectName,
    projectCode: form.ticketNum ? 'DSBI-' + form.ticketNum : '',
    generatedDate: now,
    startDate: form.startDate,
    targetDate: form.tbdEnd ? '' : form.endDate,
    tbdEnd: !!form.tbdEnd,
    featureCount: includeFeatures ? items.reduce((s, t) => s + (Number(t.features) > 0 ? Number(t.features) : 1), 0) : 0,
    includeFeatures,
    teamCount: form.selectedAssignees.length,
    duration: form.tbdEnd ? null : workingDays(form.startDate, form.endDate, holidays),
    sprints: form.sprintNum || '',
    scope: form.reqItems,
    team: { tag: form.teamTag, assignees: form.selectedAssignees.slice(), grades: { ...form.assigneeGrades } },
    vacations: form.selectedHolidays.slice(),
    dependencies: form.dependencies,
    risks: Array.isArray(previous.risks) ? previous.risks : [],
    cost: previous.cost == null ? '' : previous.cost,
    status: 'جاهزة',
    planHtml: '',
    form,
    mcpUpdatedAt: now
  };
}

function snapshot(p, version, now, changeSummary) {
  return {
    version, createdAt: now, updatedAt: now, changeSummary,
    projectName: p.projectName, projectCode: p.projectCode, projectNameEn: p.projectNameEn,
    scope: p.scope || [], team: p.team || { tag: '', assignees: [], grades: {} },
    estimations: { featureCount: p.featureCount || 0, feedbackDays: (p.form && p.form.feedbackDays) || '', duration: p.duration == null ? null : p.duration, sprints: p.sprints || '' },
    vacations: p.vacations || [], dependencies: p.dependencies || '', risks: p.risks || [],
    startDate: p.startDate || '', targetDate: p.targetDate || '', tbdEnd: !!p.tbdEnd,
    duration: p.duration == null ? null : p.duration,
    sprints: Array.isArray(p.sprints) ? p.sprints : (p.sprints ? [p.sprints] : []),
    cost: p.cost, form: p.form || {}
  };
}

function summary(p, origin) {
  const form = p.form || {};
  const items = (p.scope || form.reqItems || []).filter(t => t && String(t.text || '').trim());
  return {
    id: p.id,
    project_name: p.projectName || '',
    project_name_en: p.projectNameEn || '',
    ticket: p.projectCode || '',
    team: form.teamTag || (p.team && p.team.tag) || '',
    start_date: p.startDate || '',
    end_date: p.tbdEnd ? 'TBD' : (p.targetDate || ''),
    working_days: p.duration == null ? null : p.duration,
    task_count: items.length,
    version: p.currentVersion || 1,
    updated_at: p.updatedAt || '',
    url: `${origin}/?open=${encodeURIComponent(p.id)}`
  };
}

function details(p, origin) {
  const form = p.form || {};
  return {
    ...summary(p, origin),
    sprint: form.sprintNum || '',
    tasks: (p.scope || form.reqItems || []).filter(t => t && String(t.text || '').trim()).map(t => ({
      title: t.text, assignee: t.assignee || '', start_date: t.startDate || '', end_date: t.endDate || '', features: t.features || ''
    })),
    assignees: (p.team && p.team.assignees) || form.selectedAssignees || [],
    holidays: p.vacations || form.selectedHolidays || [],
    feedback_days: form.feedbackDays || '',
    dependencies: p.dependencies || form.dependencies || '',
    created_at: p.createdAt || ''
  };
}

async function loadPlan(user, id) {
  const plans = await getPlans(user.id);
  const plan = plans.find(p => p && p.id === String(id || ''));
  if (!plan) throw fail(404, `Plan "${id}" was not found. Use list_plans to see available plans.`);
  return { plans, plan };
}

// ---- tools ----

const str = (description) => ({ type: 'string', description });
const dateProp = (description) => ({ type: 'string', description: `${description} (YYYY-MM-DD)` });
const planProps = {
  project_name: str('Project or product name, Arabic or English. Known Elm products are matched automatically.'),
  project_name_en: str('Optional English name shown on the plan document.'),
  team: str('Team: UX/UI Team, Web Development, Mobile Development, or Quality.'),
  ticket_number: str('Optional ticket number, e.g. 12345 or DSBI-12345.'),
  sprint: str('Optional sprint label, e.g. Sprint 3.'),
  start_date: dateProp('Plan start date. Defaults to today'),
  end_date: dateProp('Plan end date. Omit or leave empty for TBD'),
  tasks: {
    type: 'array',
    description: 'Work items. The plan document is in English, so prefer English task titles.',
    items: {
      type: 'object',
      properties: {
        title: str('Task title'),
        assignee: str('Employee name (Arabic or English) from list_catalog'),
        start_date: dateProp('Task start'),
        end_date: dateProp('Task end'),
        features: { type: 'number', description: 'Optional feature count' }
      },
      required: ['title']
    }
  },
  assignees: { type: 'array', items: { type: 'string' }, description: 'Team members on the plan' },
  holidays: { type: 'array', items: { type: 'string' }, description: 'Leave days excluded from working days (YYYY-MM-DD)' },
  feedback_days: { type: 'number', description: 'Feedback time in days' },
  dependencies: str('Known dependencies')
};
const obj = (properties, required = []) => ({ type: 'object', properties, required });
const planId = str('Plan id from list_plans');

const TOOLS = [
  {
    name: 'list_plans',
    description: 'List the signed-in user\'s Khutta (خُطّة) plans, newest first.',
    inputSchema: obj({ query: str('Optional search text') }),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      const q = norm(a.query);
      const plans = (await getPlans(ctx.user.id)).filter(Boolean)
        .sort((x, y) => String(y.updatedAt || '').localeCompare(String(x.updatedAt || '')))
        .map(p => summary(p, ctx.origin))
        .filter(p => !q || norm(`${p.project_name} ${p.project_name_en} ${p.ticket} ${p.team}`).includes(q));
      return { count: plans.length, plans };
    }
  },
  {
    name: 'get_plan',
    description: 'Read the full details of one Khutta plan.',
    inputSchema: obj({ plan_id: planId }, ['plan_id']),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      return details((await loadPlan(ctx.user, a.plan_id)).plan, ctx.origin);
    }
  },
  {
    name: 'list_catalog',
    description: 'List valid Khutta teams, employees, and products.',
    inputSchema: obj({ query: str('Optional filter') }),
    annotations: { readOnlyHint: true },
    async run(a) {
      const q = norm(a.query);
      const f = (list) => list.filter(i => !q || norm(i.ar).includes(q) || norm(i.en).includes(q));
      return { teams: catalog.teams, employees: f(catalog.employees), products: f(catalog.products) };
    }
  },
  {
    name: 'create_plan',
    description: 'Create and save a new Khutta plan in the user\'s account. Working days (Sunday to Thursday) are calculated automatically.',
    inputSchema: obj(planProps, ['project_name', 'tasks']),
    async run(a, ctx) {
      if (!a.project_name) throw fail(400, 'project_name is required.');
      if (!a.tasks) throw fail(400, 'tasks is required.');
      const plans = await getPlans(ctx.user.id);
      if (plans.length >= PLAN_LIMIT) throw fail(400, `Khutta keeps at most ${PLAN_LIMIT} plans. Delete an old plan in Khutta first.`);
      const now = new Date().toISOString();
      const payload = payloadFrom(ctx.user.id, buildForm(a), now);
      const plan = {
        id: `plan_${Date.now().toString(36)}_${crypto.randomBytes(6).toString('hex')}`,
        createdAt: now, updatedAt: now, currentVersion: 1,
        versions: [snapshot(payload, 1, now, 'أول نسخة (Claude)')],
        ...payload
      };
      await savePlans(ctx.user.id, [plan, ...plans]);
      return { created: true, plan: details(plan, ctx.origin) };
    }
  },
  {
    name: 'update_plan',
    description: 'Update a Khutta plan and save it as a new version. Only provided fields change; tasks replaces the whole task list.',
    inputSchema: obj({ plan_id: planId, ...planProps }, ['plan_id']),
    async run(a, ctx) {
      const { plans, plan } = await loadPlan(ctx.user, a.plan_id);
      const base = { ...(plan.form || {}) };
      if (!base.reqItems && Array.isArray(plan.scope)) base.reqItems = plan.scope;
      if (!base.projectName) base.projectName = plan.projectNameEn || plan.projectName || '';
      if (!base.productNameValue) base.productNameValue = plan.projectName || base.projectName;
      if (base.includeFeaturesToggle == null) base.includeFeaturesToggle = !!(base.includeFeatures || plan.includeFeatures);
      if (base.includeTaskDatesToggle == null) base.includeTaskDatesToggle = !!base.includeTaskDates;
      const form = buildForm(a, base);
      const now = new Date().toISOString();
      const payload = payloadFrom(ctx.user.id, form, now, plan);
      const versions = Array.isArray(plan.versions) && plan.versions.length
        ? plan.versions.slice()
        : [snapshot(plan, 1, plan.createdAt || plan.updatedAt || now, 'أول نسخة')];
      const next = Math.max(...versions.map(v => Number(v.version) || 1)) + 1;
      versions.push(snapshot(payload, next, now, 'تم تحديث الخطة عبر Claude'));
      const updated = {
        ...plan, ...payload, id: plan.id, createdAt: plan.createdAt || now, updatedAt: now,
        currentVersion: next, versions: versions.slice(-VERSION_LIMIT)
      };
      await savePlans(ctx.user.id, plans.map(p => (p && p.id === plan.id ? updated : p)));
      return { updated: true, plan: details(updated, ctx.origin) };
    }
  },
  {
    name: 'list_comments',
    description: 'Read the comments on a Khutta plan.',
    inputSchema: obj({ plan_id: planId }, ['plan_id']),
    annotations: { readOnlyHint: true },
    async run(a, ctx) {
      await loadPlan(ctx.user, a.plan_id);
      const { comments } = await collabService.getComments(storeService.issueToken(ctx.user), { planId: a.plan_id });
      return { comments: comments.map(c => ({ id: c.id, author: c.authorName, text: c.text, reply_to: c.parentId, created_at: c.createdAt })) };
    }
  },
  {
    name: 'add_comment',
    description: 'Add a comment to a Khutta plan, optionally as a reply to another comment.',
    inputSchema: obj({ plan_id: planId, text: str('Comment text'), reply_to: str('Optional comment id to reply to') }, ['plan_id', 'text']),
    async run(a, ctx) {
      await loadPlan(ctx.user, a.plan_id);
      const { comment } = await collabService.addComment(storeService.issueToken(ctx.user), { planId: a.plan_id }, a.text, a.reply_to);
      return { added: true, id: comment.id };
    }
  }
];

// ---- JSON-RPC ----

const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id == null ? null : id, error: { code, message } });

async function handleMessage(msg, ctx) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return rpcError(msg && msg.id, -32600, 'Invalid Request');
  if (msg.id === undefined || msg.id === null) return null;
  const params = msg.params || {};
  const ok = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  switch (msg.method) {
    case 'initialize':
      return ok({
        protocolVersion: PROTOCOLS.includes(params.protocolVersion) ? params.protocolVersion : PROTOCOLS[1],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'khutta', title: 'خُطّة', version: '1.0.0' },
        instructions: 'Khutta (خُطّة) is a project plan generator. Use list_catalog for valid teams and employees. After creating or updating a plan, share its url with the user.'
      });
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: TOOLS.map(({ run, ...tool }) => tool) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params.name);
      if (!tool) return rpcError(msg.id, -32602, `Unknown tool: ${params.name}`);
      try {
        const result = await tool.run(params.arguments || {}, ctx);
        return ok({ content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] });
      } catch (err) {
        if (!err.status) console.error('mcp tool failed', err);
        return ok({ content: [{ type: 'text', text: err.status ? err.message : 'Internal error' }], isError: true });
      }
    }
    default:
      return rpcError(msg.id, -32601, `Method not found: ${msg.method}`);
  }
}

async function handleMcp({ method, pathToken, headers, body, origin }) {
  const auth = String((headers && (headers.authorization || headers.Authorization)) || '');
  const bearer = (auth.match(/^Bearer\s+(.+)$/i) || [])[1];
  const user = await userForConnector(bearer || pathToken);
  if (!user) return { status: 401, body: rpcError(null, -32001, 'Invalid or revoked Khutta connector token.') };
  if (String(method).toUpperCase() !== 'POST') return { status: 405, body: rpcError(null, -32000, 'Method not allowed') };
  const ctx = { user, origin: String(origin || '').replace(/\/$/, '') };
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map(m => handleMessage(m, ctx)))).filter(Boolean);
    return out.length ? { status: 200, body: out } : { status: 202, body: null };
  }
  const out = await handleMessage(body, ctx);
  return out ? { status: 200, body: out } : { status: 202, body: null };
}

module.exports = { connectorStatus, createConnector, revokeConnector, handleMcp };
