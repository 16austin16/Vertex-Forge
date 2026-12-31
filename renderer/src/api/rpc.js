// RPC endpoint used by the MCP server (via main-process HTTP bridge).
// Methods:  ping | list_commands | run {command, params} | execute_js {code}
export function startRpc(app) {
  if (!app.native?.onRpc) return;
  // while a batch runs, other calls to this tab wait, so they can't change things between its steps
  let gate = Promise.resolve();
  const turn = async () => {
    const late = Symbol(), limit = new Promise((r) => setTimeout(r, 100000, late)); // the caller gives up after 120 s
    for (let g; g !== gate;) {
      g = gate;
      if (await Promise.race([g, limit]) === late) { const j = app.batchJob; throw new Error(`A batch is still running in this tab${j ? ` (step ${j.done + 1} of ${j.of}). Nothing was done. Wait for it with batch {job: "${j.id}"}` : ''}.`); }
    }
  };
  const run = async (name, params) => {
    if (name === 'batch' && params?.job != null) return app.commands.run(name, params); // asks about the running one
    await turn();
    if (name !== 'batch') return app.commands.run(name, params);
    let open;
    gate = new Promise((r) => { open = r; });
    try { return await app.commands.run(name, params); } finally { if (app.batchJob) app.batchJob.promise.then(open, open); else open(); }
  };
  app.native.onRpc(async ({ id, method, params }) => {
    try {
      let result;
      if (method === 'ping') result = { ok: true, app: 'vertex-forge' };
      else if (method === 'list_commands') result = app.commands.list();
      else if (method === 'run') result = await run(params.command, params.params || {});
      else if (method === 'execute_js') { await turn(); result = await executeJs(app, params.code); }
      else if (method === 'restore_tab') result = await app.restoreTab(params); // main.js only: a tab from before a restart
      else if (method === 'roblox_link') { if (!app.robloxLink?.active) throw new Error('The Studio link is off'); result = await app.robloxLink.handle(params); }
      else result = await run(method, params); // direct command name
      app.native.rpcResult({ id, result: toJSONSafe(result) });
    } catch (err) {
      app.native.rpcResult({ id, error: String(err?.stack || err?.message || err) });
    }
  });
}

async function executeJs(app, code) {
  const logs = [];
  const log = (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : safeStringify(x))).join(' '));
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const fn = new AsyncFunction('app', 'THREE', 'log', code);
  const value = await fn(app, app.THREE, log);
  return { value: toJSONSafe(value), logs };
}

function safeStringify(x) {
  try { return JSON.stringify(toJSONSafe(x)); } catch { return String(x); }
}

/** Convert results to plain JSON (handles THREE vectors, objects, typed arrays, cycles). */
export function toJSONSafe(v, depth = 0, seen = new WeakSet()) {
  if (v == null || typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return v ?? null;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'function') return '[function]';
  if (depth > 8) return '[depth]';
  if (typeof v === 'object') {
    if (seen.has(v)) return '[cycle]';
    seen.add(v);
    if (v.isVector2 || v.isVector3 || v.isVector4 || v.isQuaternion || v.isEuler) return v.toArray().slice(0, v.isEuler ? 3 : undefined);
    if (v.isObject3D && v.userData?.vf) return { id: v.userData.vf.id, name: v.name };
    if (ArrayBuffer.isView(v)) return Array.from(v.slice ? v.slice(0, 10000) : v);
    if (Array.isArray(v)) return v.map((x) => toJSONSafe(x, depth + 1, seen));
    if (v instanceof Set) return [...v].map((x) => toJSONSafe(x, depth + 1, seen));
    if (v instanceof Map) return Object.fromEntries([...v].map(([k, x]) => [k, toJSONSafe(x, depth + 1, seen)]));
    const out = {};
    for (const k of Object.keys(v)) out[k] = toJSONSafe(v[k], depth + 1, seen);
    return out;
  }
  return String(v);
}
