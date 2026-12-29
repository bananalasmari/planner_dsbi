'use strict';

const fs = require('fs');
const path = require('path');
const { DATA_DIR, useNetlifyBlobs, getBlobStore } = require('./store.service').storage;

function createKv(name) {
  const dir = path.join(DATA_DIR, name);
  const file = (key) => path.join(dir, ...key.split('/')) + '.json';
  const blobs = () => getBlobStore(`khutta-${name}`);

  async function get(key) {
    if (useNetlifyBlobs()) return (await (await blobs()).get(key, { type: 'json' })) || null;
    try {
      return JSON.parse(fs.readFileSync(file(key), 'utf8'));
    } catch (_err) {
      return null;
    }
  }

  async function set(key, value) {
    if (useNetlifyBlobs()) {
      await (await blobs()).setJSON(key, value);
      return;
    }
    const target = file(key);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, JSON.stringify(value, null, 2), 'utf8');
  }

  async function remove(key) {
    if (useNetlifyBlobs()) {
      await (await blobs()).delete(key);
      return;
    }
    fs.rmSync(file(key), { force: true });
  }

  async function list(prefix) {
    if (useNetlifyBlobs()) {
      const store = await blobs();
      const listed = await store.list({ prefix });
      const values = await Promise.all((listed.blobs || []).map(b => store.get(b.key, { type: 'json' })));
      return values.filter(Boolean);
    }
    let names = [];
    try {
      names = fs.readdirSync(path.join(dir, ...prefix.split('/').filter(Boolean)));
    } catch (_err) {
      return [];
    }
    const values = await Promise.all(names.filter(n => n.endsWith('.json')).map(n => get(prefix + n.slice(0, -5))));
    return values.filter(Boolean);
  }

  return { get, set, remove, list };
}

function fail(status, message, code) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  return err;
}

module.exports = { createKv, fail };
