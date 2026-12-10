// テストで使う同期のサーバー（server/plan-worker/src/sync.js をメモリの上で動かす）。fetch の形で受ける
import {DatabaseSync} from 'node:sqlite';
import {createSyncAccount, handleAccount, routeOf} from '../server/plan-worker/src/sync.js';

export function memSyncServer({verifyPlan = async () => ({ok: false}), now = () => Date.now()} = {}) {
  const objects = new Map(); // R2 の代わり
  const bucket = {
    get: async (k) => (objects.has(k) ? {body: objects.get(k)} : null),
    put: async (k, v) => void objects.set(k, v),
    delete: async (keys) => {
      for (const k of [keys].flat()) objects.delete(k);
    },
    list: async ({prefix}) => ({
      objects: [...objects.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({key})),
      truncated: false
    })
  };
  const accounts = new Map();
  const calls = [];
  const fetch = async (url, init = {}) => {
    const req = new Request(url, init);
    calls.push(`${req.method} ${new URL(req.url).pathname}`);
    let route;
    try {
      route = await routeOf(req.clone());
    } catch (e) {
      return new Response(JSON.stringify({error: e.message}), {status: e.status ?? 500});
    }
    if (!accounts.has(route.acct)) {
      const db = new DatabaseSync(':memory:');
      const sql = {exec: (q, ...a) => ({toArray: () => db.prepare(q).all(...a)})};
      accounts.set(route.acct, createSyncAccount({sql, bucket, acct: route.acct, verifyPlan, now}));
    }
    return handleAccount(req, accounts.get(route.acct), route);
  };
  return {fetch, objects, accounts, calls};
}
