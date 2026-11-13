'use strict';

const { createHash } = require('node:crypto');
const { PROJECT, STATE_BUCKET } = require('./betaScope.cjs');
const { isManagedOwnerPath } = require('./ebayDeletionStore.cjs');
const { getObjectBackendIdentity } = require('./googleObjectBackend.cjs');

const schema = 'pot.legacy-owner-hold.v2';
const scope = Object.freeze({ project: PROJECT, bucket: STATE_BUCKET, namespace: 'beta-v1' });
const digest = /^[a-f0-9]{64}$/;
const maxPaths = 200;
const sha256 = value => createHash('sha256').update(value).digest('hex');
const pathHash = name => sha256('pot.legacy-owner-hold.v1\0' + name);
const validEpoch = epoch => Number.isSafeInteger(epoch) && epoch >= 0;

function invalid() {
  throw Object.assign(new Error('invalid_legacy_hold'), { code: 'invalid_legacy_hold' });
}

function manifestForPaths(paths, openRestoreEpoch) {
  if (!validEpoch(openRestoreEpoch) || !Array.isArray(paths) || !paths.length || paths.length > maxPaths ||
      new Set(paths).size !== paths.length || paths.some(name => !isManagedOwnerPath(name))) invalid();
  const json = JSON.stringify({ schema, ...scope, openRestoreEpoch, pathHashes: paths.map(pathHash).sort() });
  return Object.freeze({ json, sha256: sha256(json) });
}

function parseLegacyOwnerHold(manifestJson, expectedSha256, configuredScope) {
  if (!configuredScope || Object.keys(scope).some(key => configuredScope[key] !== scope[key]) ||
      typeof manifestJson !== 'string' || Buffer.byteLength(manifestJson) > 16384 ||
      typeof expectedSha256 !== 'string' || !digest.test(expectedSha256) || expectedSha256 !== sha256(manifestJson)) invalid();
  let body;
  try { body = JSON.parse(manifestJson); } catch { invalid(); }
  if (!body || Array.isArray(body) || !validEpoch(body.openRestoreEpoch) || !Array.isArray(body.pathHashes) ||
      !body.pathHashes.length || body.pathHashes.length > maxPaths ||
      body.pathHashes.some((value, i) => typeof value !== 'string' || !digest.test(value) ||
        (i > 0 && body.pathHashes[i - 1] >= value)) ||
      manifestJson !== JSON.stringify({ schema, ...scope, openRestoreEpoch: body.openRestoreEpoch, pathHashes: body.pathHashes })) invalid();
  return body;
}

function withLegacyOwnerHold(backend, manifestJson, expectedSha256, configuredScope) {
  const identity = getObjectBackendIdentity(backend);
  if (identity?.provider !== 'gcs' || identity.bucket !== scope.bucket ||
      identity.endpoint !== 'https://storage.googleapis.com') invalid();
  const body = parseLegacyOwnerHold(manifestJson, expectedSha256, configuredScope);
  const held = new Set(body.pathHashes);
  const isHeld = name => isManagedOwnerPath(name) && held.has(pathHash(name));
  const visible = names => names.filter(name => !isHeld(name));
  const assertWritable = name => {
    if (isHeld(name)) throw Object.assign(new Error('state_unavailable'),
      { code: 'state_unavailable', reason: 'legacy_owner_hold' });
  };
  // App only. Worker and replay keep their raw backend and full scan scope.
  const appBackend = Object.freeze({
    async read(name, deadline) {
      return isHeld(name) ? null : backend.read(name, deadline);
    },
    async write(name, value, generation, deadline) {
      assertWritable(name);
      return backend.write(name, value, generation, deadline);
    },
    async remove(name, generation, deadline) {
      assertWritable(name);
      return backend.remove(name, generation, deadline);
    },
    async list(prefix, deadline) {
      return visible(await backend.list(prefix, deadline));
    },
    // A held name reads as absent, so its generation is absent too. Offered only when the backend has it.
    ...(typeof backend.generation === 'function' ? {
      async generation(name, deadline) {
        return isHeld(name) ? null : backend.generation(name, deadline);
      },
    } : {}),
    async listPage(prefix, cursor, deadline) {
      const page = await backend.listPage(prefix, cursor, deadline);
      return { ...page, names: visible(page.names) };
    },
  });
  return Object.freeze({ backend: appBackend, openRestoreEpoch: body.openRestoreEpoch });
}

module.exports = { manifestForPaths, parseLegacyOwnerHold, withLegacyOwnerHold };
