// Cloudflare Workers の入口（server/plan-worker。docs/PLAN.md「サブスクリプション」）。
/* global WebSocketPair, WebSocketRequestResponsePair -- Cloudflare Workers の組み込み */
// 秘密（wrangler secret）：STRIPE_KEY（Stripe の制限付きキー）・SIGNING_KEY（Ed25519 の秘密鍵。PKCS8 の DER を base64）
//   APPLE_KEY・APPLE_KEY_ID・APPLE_ISSUER_ID（ライト。App Store に購入を確かめる。apple.js）
// KV：CLAIMS（支払いのあと、アプリが取りに来るまでの 7 日だけ「番号 → サブスクリプション」を置く）
// 同期（docs/SYNC.md §18）：Durable Object の SYNC（1 アカウントに 1 つ）と R2 の FILES（暗号化したものを置く）
// 管理者ページ（docs/ADMIN.md）：/admin。Durable Object の REGISTRY（会員の台帳。1 つだけ）。
//   入口は Cloudflare Access。設定（vars）：ACCESS_TEAM（チームのドメイン）・ACCESS_AUD（AUD タグ）
import {DurableObject} from 'cloudflare:workers';
import {HttpError, createPlanServer} from './plan.js';
import {
  LIVE_PROTOCOL,
  createSyncAccount,
  errorResponse,
  handleAccount,
  json as corsJson,
  planVerifier,
  preflight,
  routeOf
} from './sync.js';
import {createAppStore} from './apple.js';
import {createRegistry, monthOf, prevMonth} from './registry.js';
import {accessVerifier, createAdmin} from './admin.js';
import {createCatalog} from './catalog.js';
import {SUBMIT_MAX, cleanLayout, validClient, validDomain} from '../../../src/shared/course-catalog.js';
import {validSchoolCode} from '../../../src/shared/university-search.js';
import {PLAN_PUBLIC_KEY, PLAN_SERVER_PUBLIC_KEY} from '../../../src/shared/plan.js';
import ADMIN_HTML from './admin/index.html';
import ADMIN_JS from './admin/app.js';

const RETURN_URL = 'https://daigakunote.com/';

function stripeClient(key) {
  return async (method, path, form) => {
    const res = await fetch(`https://api.stripe.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        ...(form ? {'Content-Type': 'application/x-www-form-urlencoded'} : {})
      },
      body: form ? new URLSearchParams(form).toString() : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      console.log(`stripe ${method} ${path.split('?')[0]} ${res.status} ${data?.error?.code ?? ''}`);
      throw new HttpError(res.status === 404 ? 404 : 502, '支払いの確認に失敗しました');
    }
    return data;
  };
}

let signKey = null;
async function signer(env) {
  signKey ??= await crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(env.SIGNING_KEY), (c) => c.charCodeAt(0)),
    {name: 'Ed25519'},
    false,
    ['sign']
  );
  return async (bytes) => new Uint8Array(await crypto.subtle.sign({name: 'Ed25519'}, signKey, bytes));
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store'}
  });

const page = (title, body) =>
  new Response(
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} — パレットノート</title>
<style>body{font-family:system-ui,-apple-system,"Hiragino Sans","Yu Gothic UI",sans-serif;max-width:32em;margin:15vh auto;padding:0 16px;line-height:1.8;color:#333;background:#fffdf7}h1{font-size:1.4em}</style></head>
<body><h1>${title}</h1>${body}<p><a href="https://daigakunote.com/">パレットノートのホームページ</a></p></body></html>`,
    {headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}}
  );

const verifyPlan = planVerifier([PLAN_PUBLIC_KEY, PLAN_SERVER_PUBLIC_KEY]);

/** 会員の台帳（Durable Object の RPC を、ふつうの関数のように呼ぶ） */
const registryOf = (env) => {
  const stub = env.REGISTRY.get(env.REGISTRY.idFromName('main'));
  return new Proxy(
    {},
    {
      get:
        (_, name) =>
        (...args) =>
          stub.call(String(name), ...args)
    }
  );
};

/** 会員の台帳（1 つだけ。名前 main） */
export class Registry extends DurableObject {
  call(name, ...args) {
    this.registry ??= createRegistry({sql: this.ctx.storage.sql});
    const fn = this.registry[name];
    if (typeof fn !== 'function') throw new Error(`no such method: ${name}`);
    return fn(...args);
  }
}

/** 同じ大学の授業の候補（docs/SPEC.md §8.9）。大学のサイトのドメインごとに 1 つ */
export class Catalog extends DurableObject {
  call(name, ...args) {
    this.catalog ??= createCatalog({sql: this.ctx.storage.sql});
    const fn = this.catalog[name];
    if (typeof fn !== 'function') throw new Error(`no such method: ${name}`);
    return fn(...args);
  }
}

/**
 * 候補の口：POST /catalog/submit {school, client, entries}・GET /catalog/suggest?school=…&q=…
 * 時間割の型（v0.43.0）：POST /catalog/layout {school, client, layout}・GET /catalog/layout?school=…
 * school は学校コード（v0.43.0〜）。前の版は school の代わりに大学のサイトのドメイン（domain）を送る
 */
async function catalog(request, env) {
  if (request.method === 'OPTIONS') return preflight();
  try {
    const url = new URL(request.url);
    const isSubmit = request.method === 'POST' && url.pathname === '/catalog/submit';
    const isSuggest = request.method === 'GET' && url.pathname === '/catalog/suggest';
    const isLayoutPost = request.method === 'POST' && url.pathname === '/catalog/layout';
    const isLayoutGet = request.method === 'GET' && url.pathname === '/catalog/layout';
    if (!isSubmit && !isSuggest && !isLayoutPost && !isLayoutGet) throw new HttpError(404, 'not found');
    const post = isSubmit || isLayoutPost;
    const body = post ? await request.json().catch(() => ({})) : {};
    // 大学の見分け：学校コード（v0.43.0〜）か、前の版の大学のサイトのドメイン（v0.42.x）。Durable Object の名前を分ける
    const school = String((post ? body.school : url.searchParams.get('school')) ?? '');
    const domain = String((post ? body.domain : url.searchParams.get('domain')) ?? '').toLowerCase();
    if (!validSchoolCode(school) && !validDomain(domain)) throw new HttpError(400, '大学が違います');
    const place = validSchoolCode(school) ? `school:${school}` : domain;
    // 確かめはここで（Durable Object の中で投げた HttpError は、外では 500 になるため）
    if (post && !validClient(body.client)) throw new HttpError(400, '端末の番号が違います');
    if (isSubmit && (!Array.isArray(body.entries) || body.entries.length > SUBMIT_MAX))
      throw new HttpError(400, '組の数が多すぎます');
    if (isLayoutPost && !cleanLayout(body.layout)) throw new HttpError(400, '時間割の型が違います');
    const stub = env.CATALOG.get(env.CATALOG.idFromName(place));
    if (isSubmit) return corsJson(await stub.call('submit', {client: body.client, entries: body.entries}));
    if (isLayoutPost) return corsJson(await stub.call('submitLayout', {client: body.client, layout: body.layout}));
    if (isLayoutGet) return corsJson(await stub.call('layout'));
    return corsJson(await stub.call('suggest', String(url.searchParams.get('q') ?? '')));
  } catch (e) {
    return errorResponse(e);
  }
}

/** 1 つのアカウント（名前はメールアドレスのハッシュ） */
export class SyncAccount extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // 端末が 30 秒ごとに送る ping には、起こさずに答える（休んでいるあいだは費用がかからない）
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }
  /** すぐ知らせる口を開く（端末の番号を札にする。送った端末には知らせないため） */
  live(device) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [device || '-']);
    return new Response(null, {status: 101, webSocket: client, headers: {'Sec-WebSocket-Protocol': LIVE_PROTOCOL}});
  }
  /** 行ごとの変更が届いた：ほかの端末へ知らせる */
  changed(device) {
    for (const ws of this.ctx.getWebSockets()) {
      if (this.ctx.getTags(ws).includes(device)) continue;
      try {
        ws.send('{"t":"changed"}');
      } catch {
        // 閉じかけ：次につなぎ直したときに受ける
      }
    }
  }
  closeAll() {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, 'bye');
      } catch {
        // もう閉じている
      }
    }
  }
  async webSocketMessage() {
    // 端末からは ping しか来ない（自動で答える）。ほかは読まない
  }
  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 ? 1000 : code, '');
    } catch {
      // もう閉じている
    }
  }
  accountOf(acct) {
    this.account ??= createSyncAccount({
      sql: this.ctx.storage.sql,
      bucket: this.env.FILES,
      acct,
      verifyPlan,
      registry: registryOf(this.env),
      appStore: createAppStore({
        key: this.env.APPLE_KEY,
        keyId: this.env.APPLE_KEY_ID,
        issuerId: this.env.APPLE_ISSUER_ID
      })
    });
    return this.account;
  }
  async fetch(request) {
    try {
      const route = await routeOf(request.clone());
      return await handleAccount(request, this.accountOf(route.acct), route, {
        onDestroy: async () => {
          this.closeAll();
          await this.ctx.storage.deleteAll();
          this.account = null;
        },
        onLive: (device) => this.live(device),
        onChanged: (device) => this.changed(device)
      });
    } catch (e) {
      return errorResponse(e);
    }
  }
  /** 管理者ページから（RPC。外の頼みからは届かない） */
  async admin(acct, op, ...args) {
    const a = this.accountOf(acct);
    if (op === 'info') return a.info();
    if (op === 'logoutAll') {
      this.closeAll();
      return a.logoutAll();
    }
    if (op === 'unlock') return a.unlock();
    if (op === 'grant') return a.grant(...args);
    if (op === 'revoke') return a.revoke(...args);
    if (op === 'destroy') {
      this.closeAll();
      await a.destroy();
      await this.ctx.storage.deleteAll();
      this.account = null;
      return {ok: true};
    }
    throw new Error(`no such op: ${op}`);
  }
}

async function sync(request, env) {
  if (request.method === 'OPTIONS') return preflight();
  try {
    const {acct} = await routeOf(request.clone());
    return await env.SYNC.get(env.SYNC.idFromName(acct)).fetch(request);
  } catch (e) {
    return errorResponse(e);
  }
}

/** R2 にあるアカウントの番号（台帳を埋めるため） */
async function listAccts(env) {
  const out = [];
  let cursor;
  do {
    const l = await env.FILES.list({delimiter: '/', cursor});
    for (const p of l.delimitedPrefixes ?? []) {
      const a = p.replace(/\/$/, '');
      if (/^[0-9a-f]{32}$/.test(a)) out.push(a);
    }
    cursor = l.truncated ? l.cursor : undefined;
  } while (cursor);
  return out;
}

async function adminOf(env) {
  const accountStub = (acct) => {
    const stub = env.SYNC.get(env.SYNC.idFromName(acct));
    return {
      info: () => stub.admin(acct, 'info'),
      logoutAll: () => stub.admin(acct, 'logoutAll'),
      unlock: () => stub.admin(acct, 'unlock'),
      grant: (code, opts) => stub.admin(acct, 'grant', code, opts),
      revoke: (id) => stub.admin(acct, 'revoke', id),
      destroy: () => stub.admin(acct, 'destroy')
    };
  };
  return createAdmin({
    verifyAccess: accessVerifier({team: env.ACCESS_TEAM, aud: env.ACCESS_AUD}),
    registry: registryOf(env),
    account: accountStub,
    sign: await signer(env),
    randomId: () => crypto.getRandomValues(new Uint32Array(1))[0],
    stripe: stripeClient(env.STRIPE_KEY),
    verifyPlan,
    listAccts: () => listAccts(env),
    html: ADMIN_HTML,
    js: ADMIN_JS
  });
}

export default {
  /** 毎日 00:10（日本時間）：前の月のレポートがなければ作って残す */
  async scheduled(_event, env) {
    const registry = registryOf(env);
    const month = prevMonth(monthOf(Date.now()));
    if (await registry.report(month)) return;
    const admin = await adminOf(env);
    const r = await admin.buildReport(month);
    await registry.saveReport(month, r);
    await registry.log('cron', 'report.build', month, '');
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/sync/')) return sync(request, env);
    if (url.pathname.startsWith('/catalog/')) return catalog(request, env);
    if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')) return (await adminOf(env)).fetch(request);
    // アプリが招待コードを止められていないか確かめる（1 日に 1 度）
    if (url.pathname === '/code/status' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const v = await verifyPlan(String(body.code ?? ''));
      if (!v.ok) return json({error: '正しいコードではありません'}, 400);
      return json({revoked: !!(await registryOf(env).isRevoked(v.id))});
    }
    const server = createPlanServer({
      stripe: stripeClient(env.STRIPE_KEY),
      kv: env.CLAIMS,
      sign: await signer(env),
      randomId: () => crypto.getRandomValues(new Uint32Array(1))[0],
      returnUrl: RETURN_URL
    });
    try {
      if (request.method === 'GET' && url.pathname === '/done') {
        await server.done(url.searchParams.get('session_id'));
        return page(
          'ご購入ありがとうございます',
          '<p>パレットノートのアプリに戻ってください。数秒で有料版になります。</p><p>解約やカードの変更は、アプリの 設定 → 情報 →「プラン」の「サブスクリプションを管理」からできます。</p>'
        );
      }
      if (request.method === 'POST') {
        const body = await request.json().catch(() => ({}));
        if (url.pathname === '/claim') return json(await server.claim(body.ref));
        if (url.pathname === '/renew') return json(await server.renew(body.sub, body.key));
        if (url.pathname === '/portal') return json(await server.portal(body.sub, body.key));
      }
      if (url.pathname === '/') return json({ok: true});
      return json({error: 'not found'}, 404);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.log(`error ${url.pathname}: ${e?.message}`);
      if (url.pathname === '/done')
        return page(
          '支払いを確かめられませんでした',
          `<p>${status === 409 ? '支払いがまだ終わっていないか、別の画面から開かれました。' : '時間をおいて、このページを開き直してください。'}</p><p>支払いが済んでいるのに有料版にならないときは、GitHub の Peyangpiece/Daigaku-Note（Issues）か、領収書のメールへの返信でお知らせください。</p>`
        );
      return json({error: e instanceof HttpError ? e.message : '失敗しました', ...(e.extra ?? {})}, status);
    }
  }
};
