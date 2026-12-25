"use strict";
const key = Symbol.for("pivota.pokemon.state.request-admission.v1");
const fail = (code) => Object.assign(new Error(code), { code });

// Coordinate complete owner-state operations, including lease cleanup. This
// queues the original request once; it never replays a write or retains a result.
// Jobs start in arrival order. A shared job (a list read that takes no in-memory lock and tries the lease-free path,
// L5) runs alongside the shared jobs started with it; any other job runs alone. A shared job never starts ahead of
// an earlier job that is still waiting, so a write is not held back by reads that arrive after it.
// maxQueuedPerOwner bounds waiting jobs only; running shared jobs are bounded by the server's request concurrency.
const SHARED_OPERATIONS = new Set(["chat-list", "bookmark-list", "collection-list", "alert-list"]);
function createStateRequestAdmission({
  maxQueuedPerOwner = 8,
  maxOwners = 128,
  now = Date.now,
} = {}) {
  if (
    !Number.isSafeInteger(maxQueuedPerOwner) ||
    maxQueuedPerOwner < 1 ||
    maxQueuedPerOwner > 8 ||
    !Number.isSafeInteger(maxOwners) ||
    maxOwners < 1 ||
    maxOwners > 128
  )
    throw fail("invalid_state_admission");
  const owners = new Map();
  const clear = (job) => {
    clearTimeout(job.timer);
    job.signal?.removeEventListener("abort", job.abort);
  };
  function drain(owner, gate) {
    for (;;) {
      const job = gate.queue[0];
      if (!job) {
        if (!gate.active) owners.delete(owner);
        return;
      }
      // An exclusive job waits for every running job; a shared job waits only for a running exclusive one.
      if (gate.exclusive || (!job.shared && gate.active)) return;
      gate.queue.shift();
      clear(job);
      gate.active++;
      if (!job.shared) gate.exclusive = true;
      void (async () => {
        try {
          if (job.signal?.aborted) throw fail("catalog_cancelled");
          if (job.deadline <= now()) throw fail("state_timeout");
          job.resolve(await job.operation());
        } catch (error) {
          job.reject(error);
        } finally {
          gate.active--;
          if (!job.shared) gate.exclusive = false;
          drain(owner, gate);
        }
      })();
    }
  }
  return {
    run(owner, operation, signal, deadline, { shared = false } = {}) {
      if (
        !/^[a-f0-9]{64}$/.test(owner) ||
        typeof operation !== "function" ||
        !Number.isFinite(deadline)
      )
        return Promise.reject(fail("invalid_state_admission"));
      if (signal?.aborted) return Promise.reject(fail("catalog_cancelled"));
      if (deadline <= now()) return Promise.reject(fail("state_timeout"));
      let gate = owners.get(owner);
      if (!gate) {
        if (owners.size >= maxOwners)
          return Promise.reject(fail("logical_turn_in_progress"));
        gate = { active: 0, exclusive: false, queue: [] };
        owners.set(owner, gate);
      }
      if (gate.queue.length >= maxQueuedPerOwner)
        return Promise.reject(fail("logical_turn_in_progress"));
      return new Promise((resolve, reject) => {
        const job = { operation, signal, deadline, resolve, reject, shared: shared === true };
        const remove = (code) => {
          const index = gate.queue.indexOf(job);
          if (index < 0) return;
          gate.queue.splice(index, 1);
          clear(job);
          reject(fail(code));
          if (!gate.active && !gate.queue.length) owners.delete(owner);
          // A waiting exclusive job may have been the only thing holding shared jobs behind it.
          else drain(owner, gate);
        };
        job.abort = () => remove("catalog_cancelled");
        job.timer = setTimeout(
          () => remove("state_timeout"),
          Math.max(1, deadline - now()),
        );
        gate.queue.push(job);
        signal?.addEventListener("abort", job.abort, { once: true });
        if (signal?.aborted) job.abort();
        drain(owner, gate);
      });
    },
  };
}
function withStateRequestAdmission(owner, operation, signal, deadline, options) {
  const admission =
    globalThis[key] || (globalThis[key] = createStateRequestAdmission());
  return admission.run(owner, operation, signal, deadline, options);
}
// The short owner-state writes that run outside the chat route: a price check's begin and finish, and each step of a
// saved Shopify choice. They wait in the same line as the chat's own requests. Live 2026-12-16: a new chat's price
// check and its saved-choice read arrived together, and the check was refused ("A turn is still running") although
// the read ahead of it took a fraction of a second.
// Waiting and working have their own time: the work's clock starts at its turn. A write that waited out most of its
// time was cut off part way, which withdraws the shopper's saved choices in every chat (review 2026-12-24). For the
// same reason one that has too little of the request left (until) doesn't start. A write that never got its turn says
// so with the code it always had; the work itself runs at most once.
// reads: work that writes nothing and tries the lease-free path (googleState runRead) runs beside the list reads. It has
// twice the time, as its lease-free attempt may use half: the locked run behind it keeps what a write gets.
const TURN_WAIT_MS = 8000, TURN_RUN_MS = 8000, TURN_MIN_MS = 5000;
async function withOwnerTurn(owner, work, { signal, until = Infinity, reads = false } = {}) {
  let started = false;
  const clock = Date.now();
  try {
    return await withStateRequestAdmission(owner, () => {
      const at = Date.now();
      if (until - at < TURN_MIN_MS) throw fail("state_timeout");
      started = true;
      return work(Math.min(at + (reads ? 2 : 1) * TURN_RUN_MS, until));
    }, signal, Math.min(clock + TURN_WAIT_MS, until), { shared: reads });
  } catch (error) {
    if (!started && error?.code === "state_timeout") throw fail("logical_turn_in_progress");
    throw error;
  }
}
module.exports = { createStateRequestAdmission, withStateRequestAdmission, withOwnerTurn, TURN_WAIT_MS, TURN_RUN_MS, TURN_MIN_MS, SHARED_OPERATIONS };
