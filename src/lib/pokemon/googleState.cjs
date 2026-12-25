"use strict";
const { PRIVATE_WORK_MS, PRIVATE_HARD_MS, PRIVATE_LEASE_MS } = require("./requestBudgets.cjs");
const { AsyncLocalStorage } = require("node:async_hooks");
const { cloudTestScope, TEST_BUCKET } = require("./cloudTestScope.cjs");
const { createHash, randomUUID } = require("node:crypto");
const { createGoogleObjectBackend } = require("./googleObjectBackend.cjs");
const { betaScope, RETENTION_MS } = require("./betaScope.cjs");
const { chatSummary } = require("./conversationNavigation.cjs");
const { stripSeal } = require("./ebayStateProvenance.cjs");
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};
const hash = (value) => createHash("sha256").update(value).digest("hex");
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
    value,
  );
// Runs read(item, index) for every item, at most `limit` at once, and returns the results in item order. After a
// failure no further item starts; once the started ones settle, the failure of the earliest item is thrown, the same
// error a one-at-a-time loop would have thrown.
async function inOrder(items, read, limit = 8) {
  const results = new Array(items.length), failures = [];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (failures.length === 0 && next < items.length) {
      const index = next++;
      try {
        results[index] = await read(items[index], index);
      } catch (error) {
        failures.push({ index, error });
      }
    }
  }));
  if (failures.length) throw failures.reduce((a, b) => (b.index < a.index ? b : a)).error;
  return results;
}
const BUCKET = "pivota-staging-pokemon-creator-demo-184498324954";
function stateConfiguration(env = process.env, now = Date.now()) {
  const beta=betaScope(env);
  if(beta)return {scope:"beta",bucket:beta.bucket,namespace:beta.namespace,
    expiresAt:Infinity,retentionMs:beta.retentionMs,ioMs:8000,rateLimitRetryMs:1000,mutationIntervalMs:1000};
  const driver = env.POKEMON_CREATOR_STATE_DRIVER || "local";
  if (driver === "local") {
    if (env.K_SERVICE) fail("invalid_state_configuration");
    return null;
  }
  const started = Date.parse(env.POKEMON_CREATOR_STATE_STARTED_AT),
    expires = Date.parse(env.POKEMON_CREATOR_STATE_EXPIRES_AT);
  if (
    !Number.isFinite(started) ||
    !Number.isFinite(expires) ||
    expires <= started ||
    expires - started > 86400000 ||
    started > now ||
    expires <= now ||
    !/^[a-z0-9-]{3,60}$/.test(env.POKEMON_CREATOR_STATE_NAMESPACE || "")
  )
    fail("invalid_state_configuration");
  const testScope = cloudTestScope(env, now);
  const bucket = testScope ? TEST_BUCKET : BUCKET;
  if (env.POKEMON_CREATOR_STATE_BUCKET !== bucket)
    fail("invalid_state_configuration");
  if (driver === "gcs") {
    if (
      (env.K_SERVICE !== "pokemon-commerce-index" && !testScope) ||
      env.POKEMON_CREATOR_GOOGLE_ONLY !== "true" ||
      env.GOOGLE_CLOUD_PROJECT !== "pivota-staging" ||
      env.POKEMON_CREATOR_STATE_ENDPOINT
    )
      fail("invalid_state_configuration");
    return {
      bucket,
      namespace: env.POKEMON_CREATOR_STATE_NAMESPACE,
      startedAt: started,
      expiresAt: expires,
      ...(testScope
        ? { rateLimitRetryMs: 1000, mutationIntervalMs: 1000, ioMs: 8000 }
        : {}),
    };
  }
  if (
    driver === "mock-gcs" &&
    env.POKEMON_CREATOR_LOCAL_TEST === "true" &&
    !env.K_SERVICE
  ) {
    let url;
    try {
      url = new URL(env.POKEMON_CREATOR_STATE_ENDPOINT);
    } catch {
      fail("invalid_state_configuration");
    }
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.pathname !== "/" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      fail("invalid_state_configuration");
    return {
      bucket: BUCKET,
      namespace: env.POKEMON_CREATOR_STATE_NAMESPACE,
      startedAt: started,
      expiresAt: expires,
      endpoint: url.origin,
      mock: true,
    };
  }
  fail("invalid_state_configuration");
}
function createDurableState({
  config,
  backend,
  onStorageFailure,
  now = Date.now,
  workMs = PRIVATE_WORK_MS,
  hardMs = PRIVATE_HARD_MS,
  leaseMs = PRIVATE_LEASE_MS,
  pollMs = 250,
}) {
  if (!(workMs < hardMs && hardMs + 2000 < leaseMs))
    fail("invalid_state_configuration");
  backend =
    backend ||
    createGoogleObjectBackend({
      ...config,
      onFailure: onStorageFailure,
      ...(config.mock ? { getToken: async () => null } : {}),
    });
  const env=process.env;
  const manifest=env.EBAY_DELETION_LEGACY_HOLD_MANIFEST,manifestSha=env.EBAY_DELETION_LEGACY_HOLD_SHA256;
  const legacyHoldConfigured=manifest!==undefined||manifestSha!==undefined;
  if(legacyHoldConfigured&&env.EBAY_DELETION_STATE_GUARD_ENABLED!=='true')fail('invalid_state_configuration');
  if(env.EBAY_DELETION_STATE_GUARD_ENABLED==='true'){
    if(config.scope!=='beta'||!env.EBAY_DELETION_HASH_KEY||env.EBAY_DELETION_HASH_KEY.length<32||
      env.EBAY_DELETION_QUEUE_BUCKET!=='pivota-prod-pot-ebay-deletion-388293626878'||
      !['true','false'].includes(env.POKEMON_CREATOR_STATE_MAINTENANCE))fail('invalid_state_configuration');
    const hold=legacyHoldConfigured?require('./legacyOwnerHold.cjs').withLegacyOwnerHold(backend,manifest,manifestSha,{
      project:env.GOOGLE_CLOUD_PROJECT,bucket:config.bucket,namespace:config.namespace,
    }):null;
    backend=require('./ebayDeletionStore.cjs').withDeletionGuard(hold?.backend??backend,{
      queue:createGoogleObjectBackend({bucket:env.EBAY_DELETION_QUEUE_BUCKET,ioMs:8000}),
      indexed:require('./ebayDeletionRuntime.cjs').createRuntimeDeletionLedger(env),
      hashKey:env.EBAY_DELETION_HASH_KEY,now,maintenance:()=>env.POKEMON_CREATOR_STATE_MAINTENANCE==='true',
      expectedRestoreEpoch:hold?.openRestoreEpoch,
    });
  }
  const scope = new AsyncLocalStorage(),
    active = new Map();
  const root = config.namespace + "/";
  const alive = () => {
    if (now() >= config.expiresAt) fail("state_expired");
  };
  const ownerFor = (session) => hash("owner-local-demo:" + session);
  const keyFor = (owner, kind, id) => {
    if (
      !/^[a-f0-9]{64}$/.test(owner) ||
      ![
        "workspaces",
        "chats",
        "bookmarks",
        "collection_items",
        "price_alerts",
        "shopify_choices",
      ].includes(kind) ||
      !uuid(id)
    )
      fail("invalid_private_workspace_request");
    return root + "owners/" + owner + "/" + kind + "/" + id + ".json";
  };
  const leaseKey = (owner) => root + "owners/" + owner + "/lease.json";
  async function fence() {
    const held = scope.getStore();
    if (!held) fail("state_lease_lost");
    // A lease-free read holds no lease: any write makes it retry under one (readSnapshot).
    if (held.readOnly) fail("state_read_only_write");
    alive();
    if (now() >= held.deadline) fail("state_timeout");
    const record = await backend.read(leaseKey(held.owner), held.deadline);
    if (
      !record ||
      record.value.id !== held.id ||
      record.value.expiresAt <= now()
    )
      fail("state_lease_lost");
    held.generation = record.generation;
    if (record.value.cancelled) {
      held.controller.abort();
      held.cancelled = true;
    }
    return held;
  }
  function store(kind) {
    async function read(owner, selected, id) {
      alive();
      const held = scope.getStore();
      if (!held || held.owner !== owner) fail("state_lease_lost");
      const key = keyFor(owner, selected, id),
        record = await backend.read(key, held.deadline);
      if (
        record &&
        ["collection_items", "price_alerts", "shopify_choices"].includes(selected) &&
        record.value?.id !== id
      )
        fail("state_unavailable");
      if(record&&selected==="shopify_choices")require("./shopifyBuyingServer.cjs").validateStored(record.value,id);
      if (held.readOnly) note(held, held.seen, key, record?.generation || "0");
      else held.seen.set(key, record?.generation || "0");
      // The proof is storage-internal. Business services and public bookmark /
      // personal DTOs never receive it; guarded writes verify the raw old row.
      return record ? stripSeal(record.value) : null;
    }
    async function write(owner, selected, id, value, provenanceHint) {
      const held = await fence();
      if (held.owner !== owner) fail("state_lease_lost");
      const choiceWithdrawal=held.cancelled&&selected==="shopify_choices"&&
        require("./shopifyBuyingServer.cjs").isWithdrawal(await read(owner,selected,id),value,id);
      // Cancelled work can write only its withdrawal/failure compensation.
      if (
        held.cancelled &&
        ((selected === "workspaces" &&
          (value.result ||
            value.session ||
            value.savedDecision ||
            !value.needsReconfirmation)) ||
          (selected === "chats" && !value.requiresReconfirmation) ||
          ["bookmarks", "collection_items", "price_alerts"].includes(selected) ||
          (selected === "shopify_choices" && !choiceWithdrawal))
      )
        fail("catalog_cancelled");
      if (
        Buffer.byteLength(JSON.stringify(value)) >
        (selected === "shopify_choices" ? 16384 : selected === "workspaces" ? 1048576 : 2097152)
      )
        fail("state_storage_limit");
      const key = keyFor(owner, selected, id);
      if (!held.seen.has(key)) await read(owner, selected, id);
      // Match the JSON representation written by the real object backend,
      // including omission of optional undefined fields, for guarded records.
      // Shopify choices keep their existing strict validation before serialization.
      const copy = selected === "shopify_choices"
        ? structuredClone(value)
        : JSON.parse(JSON.stringify(value));
      if (selected === "shopify_choices")
        require("./shopifyBuyingServer.cjs").validateStored(copy, id);
      if (Number.isFinite(copy.expiresAt))
        copy.expiresAt = Math.min(copy.expiresAt, config.expiresAt);
      held.dirty = true;
      const generation = await backend.write(
        key,
        copy,
        held.seen.get(key),
        held.deadline,
        provenanceHint,
      );
      held.seen.set(key, generation);
    }
    async function list(owner, selected) {
      alive();
      const held = scope.getStore();
      if (!held || held.owner !== owner) fail("state_lease_lost");
      const prefix = root + "owners/" + owner + "/" + selected + "/",
        keys = await backend.list(prefix, held.deadline),
        values = [];
      if (held.readOnly) note(held, held.lists, prefix, [...keys].sort().join("\n"));
      if (
        keys.length >
        (["bookmarks", "collection_items", "price_alerts"].includes(selected)
          ? 100
          : 50)
      )
        fail("state_storage_limit");
      const ids = keys.map((key) => {
        const id = key.slice(prefix.length, -5);
        if (key !== keyFor(owner, selected, id)) fail("state_unavailable");
        return id;
      });
      // Saved cards, alerts and collection rows are independent reads: read up to 8 at once, as chats are. One after
      // another, every Watch paid one storage read per saved card, twice (walkthrough 3, 2026-12-09: 2.6 s to save).
      // Order and failure stay as before: see inOrder.
      for (const value of await inOrder(ids, (id) => read(owner, selected, id))) if (value) values.push(value);
      return values;
    }
    // How many records there are, by their names alone: one storage call.
    async function count(owner, selected) {
      alive();
      const held = scope.getStore();
      if (!held || held.owner !== owner) fail("state_lease_lost");
      const prefix = root + "owners/" + owner + "/" + selected + "/", keys = await backend.list(prefix, held.deadline);
      if (held.readOnly) note(held, held.lists, prefix, [...keys].sort().join("\n"));
      return keys.length;
    }
    async function remove(owner, selected, id) {
      const held = await fence();
      if (held.owner !== owner) fail("state_lease_lost");
      const key = keyFor(owner, selected, id);
      if (!held.seen.has(key)) await read(owner, selected, id);
      held.dirty = true;
      if (held.seen.get(key) !== "0")
        await backend.remove(key, held.seen.get(key), held.deadline);
      held.seen.set(key, "0");
      held.dirty = true;
    }
    async function listChatNavigation(owner) {
      alive();
      const held = scope.getStore();
      if (!held || held.owner !== owner) fail("state_lease_lost");
      const prefix = root + "owners/" + owner + "/chats/";
      const keys = await backend.list(prefix, held.deadline), values = [];
      if (held.readOnly) note(held, held.lists, prefix, [...keys].sort().join("\n"));
      if (keys.length > 50) fail("state_storage_limit");
      // Every name is checked before any chat is read; a bad name fails the whole list, as before.
      const ids = keys.map((key) => {
        const id = key.slice(prefix.length, -5);
        if (key !== keyFor(owner, "chats", id)) fail("state_unavailable");
        return id;
      });
      // Chats are independent reads (each about three storage calls), so read up to 8 at once (L5: 30 chats one
      // after another took about a second). Order and failure stay as before: see inOrder. Cost: up to 8 whole chats
      // in memory per list instead of 1 (a chat may be 2 MiB; stored chats were 13 KB median, 63 KB max on
      // 2026-11-13, against 1 GiB per instance), and the guard's ledger lookups for those chats arrive together.
      const summaries = await inOrder(keys, async (key, index) => {
        if (backend.readChatNavigation) {
          // The navigation DTO carries no generation: take it first, so a later change shows as a different one.
          if (held.readOnly) note(held, held.seen, key, (await backend.generation(key, held.deadline)) || "0");
          return backend.readChatNavigation(key, held.deadline);
        }
        const record = await backend.read(key, held.deadline);
        if (held.readOnly) note(held, held.seen, key, record?.generation || "0");
        return chatSummary(record?.value, ids[index]);
      });
      for (const summary of summaries) if (summary) values.push(summary);
      // Deliberately do not set held.seen under a lease: a later mutation must read the full
      // guarded document and obtain its own generation. Recovery uses raw list. A lease-free
      // read records it only to check its snapshot; it never writes.
      return values;
    }
    return kind
      ? {
          get: (o, id) => read(o, kind, id),
          put: (o, id, v) => write(o, kind, id, v),
          putCatalog: (o, id, v) => write(o, kind, id, v, {origin:"catalog",sources:["catalog"]}),
          list: (o) => list(o, kind),
          count: (o) => count(o, kind),
          delete: (o, id) => remove(o, kind, id),
        }
      : {
          get: read, put: write, list, count, delete: remove, listChatNavigation,
          putCatalog: (o, selected, id, v) => {
            if (selected !== "bookmarks") fail("invalid_chat_request");
            return write(o, selected, id, v, {origin:"catalog",sources:["catalog"]});
          },
          putCatalogChat: (o, id, v) => write(o, "chats", id, v, {origin:"catalog",sources:["catalog"]}),
          putCommerceChat: (o, id, v, origin) => write(o, "chats", id, v,
            origin?.trusted === true ? {origin:"non-ebay-commerce",sources:origin.sources} : undefined),
          putUserReported: (o, selected, id, v) => {
            if (!["collection_items", "price_alerts"].includes(selected)) fail("invalid_personal_request");
            return write(o, selected, id, v, {origin:"user-reported",sources:["user_reported"]});
          },
        };
  }
  const workspaceStore = store("workspaces"),
    conversationStore = store();
  async function withdraw(owner) {
    if (typeof backend.withdrawAuthority === "function") {
      const checkedLease = async () => {
        const held = await fence();
        if (held.owner !== owner) fail("state_lease_lost");
        return held;
      };
      const repairs = [];
      for (const kind of ["workspaces", "chats"]) {
        const held = await checkedLease();
        const prefix = root + "owners/" + owner + "/" + kind + "/";
        const keys = await backend.list(prefix, held.deadline);
        await checkedLease();
        if (!Array.isArray(keys)) fail("state_unavailable");
        if (keys.length > 50) fail("state_storage_limit");
        if (new Set(keys).size !== keys.length) fail("state_unavailable");
        for (const key of keys) {
          if (typeof key !== "string") fail("state_unavailable");
          const id = key.slice(prefix.length, -5);
          if (!uuid(id) || key !== keyFor(owner, kind, id))
            fail("state_unavailable");
          repairs.push(key);
        }
      }
      for (const key of repairs) {
        const held = await checkedLease();
        held.dirty = true;
        // The backend repairs or quarantines the latest row using CAS. It
        // returns metadata only, never an unguarded body or a navigation DTO.
        await backend.withdrawAuthority(key, held.deadline);
        await checkedLease();
      }
    } else {
      // Recovery never deletes bookmarks or message history. Withdraw authority.
      for (const value of await workspaceStore.list(owner))
        await workspaceStore.put(owner, value.id, {
          ...value,
          version: value.version + 1,
          session: null,
          result: null,
          next_step: null,
          savedDecision: null,
          needsReconfirmation: true,
          confirmationInvalidatedByFailure: true,
        });
      for (const value of await conversationStore.list(owner, "chats"))
        await conversationStore.put(owner, "chats", value.id, {
          ...value,
          version: value.version + 1,
          requiresReconfirmation: true,
          commerceAnchor: null,
        });
    }
    for (const value of await conversationStore.list(owner, "shopify_choices"))
      await conversationStore.put(owner,"shopify_choices",value.id,
        require("./shopifyBuyingServer.cjs").withdrawReference(value));
  }
  async function run(
    owner,
    conversationId,
    operation,
    signal,
    requestDeadline = Infinity,
    cancellable = true,
  ) {
    alive();
    runsStarted.set(owner, (runsStarted.get(owner) || 0) + 1);
    if (active.has(owner)) fail("logical_turn_in_progress");
    const deadline = Math.min(
      now() + hardMs,
      config.expiresAt,
      requestDeadline,
    );
    if (deadline <= now()) fail("state_timeout");
    const key = leaseKey(owner),
      old = await backend.read(key, deadline);
    if (deadline <= now()) fail("state_timeout");
    if (
      old &&
      (!uuid(old.value.id) ||
        !Number.isFinite(old.value.expiresAt) ||
        !["working", "committed"].includes(old.value.phase))
    )
      fail("state_unavailable");
    // A leftover committed lease can be an acknowledged write whose response was lost.
    // Keep all live leases exclusive; repair every expired leftover before exposing authority.
    if (old && old.value.expiresAt > now()) fail("logical_turn_in_progress");
    const held = {
      id: randomUUID(),
      owner,
      conversationId: uuid(conversationId) ? conversationId : null,
      controller: new AbortController(),
      seen: new Map(),
      deadline,
      cancelled: false,
    };
    const lease = {
      id: held.id,
      conversationId: held.conversationId,
      phase: "working",
      expiresAt: now() + leaseMs,
      cancelled: false,
      cancellable,
    };
    try {
      held.generation = await backend.write(
        key,
        lease,
        old?.generation || "0",
        held.deadline,
      );
    } catch (error) {
      if (error.code === "state_version_conflict")
        fail("logical_turn_in_progress");
      throw error;
    }
    active.set(owner, held);
    let timer,
      poll,
      stopped = false,
      polling;
    const abort = () => {
      held.cancelled = true;
      held.controller.abort();
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    const execute = () => scope.run(held, async () => {
      let clean = false,
        initialRepair = false;
      try {
        if (old) {
          held.dirty = true;
          initialRepair = true;
          await withdraw(owner);
          initialRepair = false;
        }
        timer = setTimeout(
          abort,
          Math.max(1, Math.min(workMs, held.deadline - now() - 3000)),
        );
        const tick = () => {
          if (stopped) return;
          polling = fence()
            .catch(abort)
            .finally(() => {
              if (!stopped) poll = setTimeout(tick, pollMs);
            });
        };
        poll = setTimeout(tick, pollMs);
        const result = await operation(held.controller.signal);
        if (held.controller.signal.aborted) fail("catalog_cancelled");
        const latest = await backend.read(key, held.deadline);
        if (!latest || latest.value.id !== held.id) fail("state_lease_lost");
        if (latest.value.cancelled) fail("catalog_cancelled");
        // The committed mark only settles a race with cancel(). An operation cancel() can never target (not
        // cancellable), or one that wrote nothing and names no conversation to match, has no race to settle,
        // and skipping the mark saves one paced write of the lease object (about a second, L5). Nothing else
        // reads the phase: a leftover lease is repaired the same way whether it says working or committed.
        // Walkthrough 4 (2026-12-09): a Watch (a saved-card write, now not cancellable) took 2.5 s on the server.
        if (!cancellable || (!held.dirty && held.conversationId === null)) {
          clean = true;
          return result;
        }
        // A remote cancellation either wins this CAS, or observes committed and returns false.
        try {
          held.generation = await backend.write(
            key,
            { ...latest.value, phase: "committed" },
            latest.generation,
            held.deadline,
          );
        } catch (error) {
          if (error.code === "state_version_conflict")
            fail("catalog_cancelled");
          throw error;
        }
        clean = true;
        return result;
      } catch (error) {
        abort();
        // A failed repair must leave its lease for a fresh recovery attempt.
        // Retrying here could hide a CAS conflict or an unknown write outcome.
        if (initialRepair) throw error;
        if (held.dirty) await withdraw(owner);
        clean = true;
        throw error;
      } finally {
        stopped = true;
        clearTimeout(timer);
        clearTimeout(poll);
        await polling;
        signal?.removeEventListener("abort", abort);
        active.delete(owner);
        // An unsuccessful repair leaves a working lease for next-owner recovery.
        if (clean) {
          try {
            const latest = await backend.read(key, held.deadline);
            if (latest?.value.id === held.id)
              await backend.remove(key, latest.generation, held.deadline);
          } catch {
            /* Expired lease still causes repair on the next operation. */
          }
        }
      }
    });
    return typeof backend.withDeletionAccessScope === "function"
      ? backend.withDeletionAccessScope(execute)
      : execute();
  }
  // Lease-free read (L5). Taking the lease costs two paced writes of one object (about a second each). A read that
  // writes nothing can instead check that no write overlapped it, by collecting twice:
  //   1. the lease is absent; 2. run the operation, recording every listing and every object generation it saw;
  //   3. the lease is still absent; 4. every listing and generation is unchanged; 5. the lease is still absent,
  //   less than a second after step 3.
  // Cloud Storage generations are never reused, and reads and listings are strongly consistent. Turns write owner
  // data while they hold the lease, so a turn running at step 1, 3 or 5 fails the check, and a turn wholly between
  // 1 and 3 changed a generation the operation saw, or touched nothing it read. Step 5 closes the gap an absent
  // object leaves (created and removed again): a turn holds the lease at least a second, because its lease write
  // and lease delete are paced a second apart, so none can start and finish between 3 and 5. Writes made without
  // the lease (the eBay state eraser, the reviewed migration under maintenance, a timed-out write landing late)
  // still change a generation, and locked readers never excluded them either. A locked operation on this instance
  // during the attempt (cancel, a Shopify choice) can change in-memory state the operation consulted, so it also
  // fails the check. Any write attempt, error, change, or overrun of half the budget runs the ordinary locked path,
  // which reruns the operation.
  const runsStarted = new Map(), lockedReads = new Map();
  const note = (held, map, key, value) => {
    // Two reads of one name that disagree cannot both be part of one snapshot.
    if (map.has(key) && map.get(key) !== value) held.conflict = true;
    map.set(key, value);
  };
  async function readSnapshot(owner, operation, signal, deadline) {
    if (typeof backend.generation !== "function") return null;
    // An attempt that fails only because a locked run of this owner overlapped it says so: the read may retry once.
    if (active.has(owner)) return { overlap: true };
    const key = leaseKey(owner), started = runsStarted.get(owner) || 0;
    const held = {
      id: null, owner, conversationId: null, controller: new AbortController(),
      seen: new Map(), lists: new Map(), deadline, cancelled: false, readOnly: true, conflict: false,
    };
    const abort = () => held.controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
    // The attempt gets at most half of the remaining budget; the locked path keeps the rest.
    const timer = setTimeout(abort, Math.max(1, Math.floor((deadline - now()) / 2)));
    const leaseAbsent = async () => (await backend.generation(key, deadline)) === null;
    try {
      if (!(await leaseAbsent())) return null;
      const value = await scope.run(held, () => operation(held.controller.signal));
      if (held.controller.signal.aborted || held.conflict) return null;
      if (active.has(owner) || (runsStarted.get(owner) || 0) !== started) return { overlap: true };
      if (!(await leaseAbsent())) return null;
      const settled = now();
      const checks = [
        ...[...held.lists].map(([prefix, names]) => async () =>
          [...(await backend.list(prefix, deadline))].sort().join("\n") === names),
        ...[...held.seen].map(([name, generation]) => async () =>
          ((await backend.generation(name, deadline)) || "0") === generation),
      ];
      let next = 0, unchanged = true;
      await Promise.all(Array.from({ length: Math.min(8, checks.length) }, async () => {
        while (unchanged && next < checks.length) if (!(await checks[next++]())) unchanged = false;
      }));
      if (!unchanged || held.controller.signal.aborted) return null;
      if (!(await leaseAbsent()) || now() - settled >= 900) return null;
      return { value };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  async function runRead(owner, conversationId, operation, signal, requestDeadline = Infinity, cancellable = true) {
    alive();
    const deadline = Math.min(now() + hardMs, config.expiresAt, requestDeadline);
    const lockFree = async () => {
      if (deadline <= now()) return null;
      const attempt = () => readSnapshot(owner, operation, signal, deadline);
      const snapshot = await (typeof backend.withDeletionAccessScope === "function"
        ? backend.withDeletionAccessScope(attempt) : attempt());
      if (!Object.hasOwn(snapshot || {}, "value") && signal?.aborted) fail("catalog_cancelled");
      return snapshot;
    };
    const has = (result) => !!result && Object.hasOwn(result, "value");
    const first = await lockFree();
    if (has(first)) return first.value;
    // List reads can run together (stateRequestAdmission), so several may fall back at once: one read's locked run
    // makes the others' snapshots fail. Their locked runs on this instance go one after another, so none fails
    // "logical_turn_in_progress" on another, and a read whose attempt a locked run overlapped tries lease-free once
    // more before taking the lease (that run was often the only reason it fell back). Shopify choice steps and commerce
    // begin/finish wait in the same admission line (withOwnerTurn). Cancel and the order budget check skip it, and still
    // fail "logical_turn_in_progress" while one of these runs.
    const previous = lockedReads.get(owner);
    const mine = (async () => {
      if (previous) await waitTurn(previous, signal, deadline);
      // An attempt that failed only because a locked run overlapped it tries once more, now that the reads ahead are
      // done; any other failure goes straight to the lease.
      if (first?.overlap) {
        const retry = await lockFree();
        if (has(retry)) return retry.value;
      }
      return run(owner, conversationId, operation, signal, requestDeadline, cancellable);
    })();
    // The next read waits for this one and for every read ahead of it, even when this one gives up early.
    const tail = Promise.allSettled([previous, mine]).then(() => {});
    lockedReads.set(owner, tail);
    try {
      return await mine;
    } finally {
      if (lockedReads.get(owner) === tail) lockedReads.delete(owner);
    }
  }
  // Waits for the reads ahead; a cancelled request or the request deadline ends the wait at once.
  function waitTurn(previous, signal, deadline) {
    return new Promise((resolve, reject) => {
      const settle = (error) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        if (error) reject(Object.assign(new Error(error), { code: error }));
        else resolve();
      };
      const abort = () => settle("catalog_cancelled");
      const timer = setTimeout(() => settle("state_timeout"), Math.max(1, deadline - now()));
      signal?.addEventListener("abort", abort, { once: true });
      if (signal?.aborted) abort();
      previous.then(() => settle());
    });
  }
  async function cancel(session, id, deadline = Infinity) {
    alive();
    if (!uuid(id)) fail("invalid_chat_request");
    const owner = ownerFor(session),
      key = leaseKey(owner),
      record = await backend.read(key, deadline);
    if (
      !record ||
      record.value.phase !== "working" ||
      record.value.cancellable === false ||
      record.value.expiresAt <= now() ||
      record.value.conversationId !== id
    )
      return { cancellation_requested: false };
    try {
      await backend.write(
        key,
        { ...record.value, cancelled: true },
        record.generation,
        deadline,
      );
    } catch (error) {
      if (error.code === "state_version_conflict")
        return { cancellation_requested: false };
      throw error;
    }
    active.get(owner)?.controller.abort();
    return { cancellation_requested: true };
  }
  // A session's record only says when it ends, and nothing ends it sooner. Each request read it three to six times, one
  // after another (two storage calls each, live 2026-12-24: about 35 ms): once a minute is enough.
  const sessions = new Map(), SESSION_KNOWN_MS = 60000;
  async function validSession(id, deadline = Infinity) {
    if (!uuid(id)) return false;
    alive();
    deadline = Math.min(deadline, scope.getStore()?.deadline || Infinity);
    if (deadline <= now()) fail("state_timeout");
    const name = hash(id);
    if (sessions.get(name) > now()) return true;
    const record = await backend.read(root + "sessions/" + name + ".json", deadline);
    const valid = (
      !!record &&
      Number.isFinite(record.value.expiresAt) &&
      record.value.expiresAt > now() &&
      record.value.expiresAt <= config.expiresAt
    );
    sessions.delete(name);
    if (valid) sessions.set(name, Math.min(record.value.expiresAt, now() + SESSION_KNOWN_MS));
    if (sessions.size > 512) sessions.delete(sessions.keys().next().value);
    return valid;
  }
  async function createSession(deadline = Infinity, accountSession) {
    alive();
    if (deadline <= now()) fail("state_timeout");
    if(accountSession!==undefined&&(config.scope!=="beta"||!uuid(accountSession)))fail("collector_caller_denied");
    const id = accountSession || randomUUID();
    const key=root + "sessions/" + hash(id) + ".json";
    const old=accountSession?await backend.read(key,deadline):null;
    if(old&&(!old.value||Object.keys(old.value).join(",")!=="expiresAt"||!Number.isFinite(old.value.expiresAt)))fail("state_unavailable");
    if(old&&Number.isFinite(old.value?.expiresAt)&&old.value.expiresAt>now())return id;
    try{await backend.write(
      key,
      { expiresAt: Math.min(now() + (config.scope==="beta"?RETENTION_MS:86400000), config.expiresAt) },
      old?.generation || "0",
      deadline,
    );}catch(error){
      if(!accountSession||error.code!=="state_version_conflict")throw error;
      if(!(await validSession(id,deadline)))throw error;
    }
    return id;
  }
  const READS = new Set(["list", "get", "bookmarkList"]);
  function wrap(chats) {
    return Object.fromEntries(
      Object.entries(chats).map(([name, fn]) => [
        name,
        async (ctx, payload, options = {}) => {
          if (!(await validSession(ctx?.demoSession, options.deadline)))
            fail("collector_caller_denied");
          if (name === "cancel") {
            if (
              !payload ||
              Object.keys(payload).length !== 1 ||
              !Object.hasOwn(payload, "id")
            )
              fail("invalid_chat_request");
            const result=await cancel(ctx.demoSession, payload.id, options.deadline);
            if(result.cancellation_requested)return result;
            try{return await run(ownerFor(ctx.demoSession),payload.id,()=>fn(ctx,payload),options.signal,options.deadline,false);}catch(error){if(error.code==='logical_turn_in_progress')return {cancellation_requested:false};throw error;}
          }
          if (name === "withLocalFixture") {
            if (typeof options !== "function") fail("invalid_chat_request");
            return run(ownerFor(ctx.demoSession), payload?.id, (signal) =>
              fn(ctx, payload, (chat, localSignal) =>
                options(chat, AbortSignal.any([signal, localSignal])),
              ),
            );
          }
          return (READS.has(name) ? runRead : run)(
            ownerFor(ctx.demoSession),
            payload?.id || payload?.conversation_id,
            (signal) => fn(ctx, payload, { signal, ...(options.onAccepted ? { onAccepted: options.onAccepted } : {}) }),
            options.signal,
            options.deadline,
            // Saving or removing a card is not part of a chat turn: stopping a turn in that chat must not undo a Watch.
            // Nor is a new chat, which nobody can name to stop it before it is made, or a note, which is one short write.
            !['beginCommerce','finishCommerce','get','checkOrderBudget','bookmarkAdd','bookmarkRemove','create'].includes(name) &&
              !(name === 'action' && payload?.action?.type === 'note'),
          );
        },
      ]),
    );
  }
  async function claimPartnerOrder(session, origin, claim, review) {
    alive();
    if (config.scope!=="beta") fail("partner_claim_unavailable");
    return require("./partnerOrderAdmission.cjs").admitPartnerOrder({
      backend,prefix:root,owner:ownerFor(session),origin,claim,review,deadline:now()+8000,
    });
  }
  return {
    claimPartnerOrder,
    workspaceStore,
    conversationStore,
    validSession,
    createSession,
    wrap,
    run,
    runRead,
    cancel,
    ownerFor,
  };
}
module.exports = { createDurableState, stateConfiguration, BUCKET };
