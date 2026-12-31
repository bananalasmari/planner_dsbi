'use strict';

const { handleMcp } = require('../store/mcp.service');

function tokenFromPath(pathname) {
  return String(pathname || '')
    .replace(/^\/\.netlify\/functions\/mcp\/?/, '')
    .replace(/^\/api\/mcp\/?/, '')
    .replace(/\/$/, '');
}

async function handleMcpEvent({ method, pathname, headers, rawBody, origin }) {
  let body = null;
  if (rawBody) {
    try {
      body = JSON.parse(rawBody);
    } catch (_err) {
      return { status: 400, body: { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } } };
    }
  }
  try {
    return await handleMcp({ method, pathToken: tokenFromPath(pathname), headers, body, origin });
  } catch (err) {
    console.error('mcp failed', err);
    return { status: 500, body: { jsonrpc: '2.0', id: null, error: { code: -32603, message: 'Internal error' } } };
  }
}

async function handleMcpRequest(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const host = req.headers.host || 'localhost';
  const proto = req.headers['x-forwarded-proto'] || 'http';
  const result = await handleMcpEvent({
    method: req.method,
    pathname: String(req.url || '').split('?')[0],
    headers: req.headers,
    rawBody: Buffer.concat(chunks).toString('utf8'),
    origin: `${proto}://${host}`
  });
  const headers = { 'Cache-Control': 'no-store' };
  if (result.status === 405) headers.Allow = 'POST';
  if (result.body) headers['Content-Type'] = 'application/json; charset=utf-8';
  res.writeHead(result.status, headers);
  res.end(result.body ? JSON.stringify(result.body) : '');
}

module.exports = { handleMcpRequest, handleMcpEvent };
