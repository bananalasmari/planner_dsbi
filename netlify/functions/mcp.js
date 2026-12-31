'use strict';

const { connectLambda } = require('@netlify/blobs');
const { handleMcpEvent } = require('../../api/mcp');

exports.handler = async (event) => {
  connectLambda(event);
  const headers = event.headers || {};
  const rawBody = event.body
    ? (event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString('utf8') : event.body)
    : '';
  const result = await handleMcpEvent({
    method: event.httpMethod,
    pathname: event.path,
    headers,
    rawBody,
    origin: `https://${headers.host}`
  });
  const out = { 'Cache-Control': 'no-store' };
  if (result.status === 405) out.Allow = 'POST';
  if (result.body) out['Content-Type'] = 'application/json; charset=utf-8';
  return { statusCode: result.status, headers: out, body: result.body ? JSON.stringify(result.body) : '' };
};
