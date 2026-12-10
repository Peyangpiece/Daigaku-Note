// 管理者ページ（https://api.daigakunote.com/admin。docs/ADMIN.md）。
// 入口は Cloudflare Access が守る（決めたメールアドレスだけが通れる）。ここでも Access の署名（JWT）を確かめる（二重の守り）。
// できること：招待コードの発行・止める、会員の一覧・様子・有料版を付ける・ログアウト・ロックの解除・消す、
//   Stripe のサブスクリプションの一覧、月次レポート、管理者の操作の記録。
// worker.js が Cloudflare の入口で、ここは外とのやりとり（registry・account・stripe・sign）を受け取って動く（テストで差し替える）
import {HttpError} from './plan.js';
import {ACCT} from './sync.js';
import {monthOf, monthRange, prevMonth} from './registry.js';
import {CODE_PREFIX, encodePayload, toBase32} from '../../../src/shared/plan.js';

const DAY = 86_400_000;
const SNAPSHOT = ['paidMembers', 'storage', 'files', 'liveCodes'];
const enc = new TextEncoder();
const b64urlDecode = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

/**
 * Cloudflare Access の署名（Cf-Access-Jwt-Assertion）を確かめる関数を作る。
 *   team：チームのドメイン（例 xxx.cloudflareaccess.com）・aud：アプリケーションの AUD タグ
 * 戻りの関数：(request) → {email}。違えば HttpError（403）。設定がなければ 503
 */
export function accessVerifier({team, aud, fetch: fetchFn = globalThis.fetch, now = () => Date.now()}) {
  let cache = null; // {at, keys: Map(kid → CryptoKey)}
  async function keys(force = false) {
    if (!force && cache && now() - cache.at < 3_600_000) return cache.keys;
    const res = await fetchFn(`https://${team}/cdn-cgi/access/certs`);
    if (!res.ok) throw new HttpError(503, 'Access の鍵を読めませんでした');
    const data = await res.json();
    const m = new Map();
    for (const jwk of data.keys ?? []) {
      if (jwk.kty !== 'RSA') continue;
      m.set(
        jwk.kid,
        await crypto.subtle.importKey('jwk', jwk, {name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256'}, false, ['verify'])
      );
    }
    cache = {at: now(), keys: m};
    return m;
  }
  return async (request) => {
    if (!team || !aud) throw new HttpError(503, '管理者ページはまだ設定されていません（docs/ADMIN.md）');
    const jwt = request.headers.get('Cf-Access-Jwt-Assertion') ?? '';
    const parts = jwt.split('.');
    if (parts.length !== 3) throw new HttpError(403, 'Cloudflare Access を通っていません');
    let header, payload;
    try {
      header = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
      payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
    } catch {
      throw new HttpError(403, '署名の形が違います');
    }
    if (header.alg !== 'RS256') throw new HttpError(403, '署名の形が違います');
    let key = (await keys()).get(header.kid);
    if (!key) key = (await keys(true)).get(header.kid);
    if (!key) throw new HttpError(403, '署名の鍵が分かりません');
    const ok = await crypto.subtle.verify(
      {name: 'RSASSA-PKCS1-v1_5'},
      key,
      b64urlDecode(parts[2]),
      enc.encode(`${parts[0]}.${parts[1]}`)
    );
    if (!ok) throw new HttpError(403, '署名が違います');
    const auds = [payload.aud].flat();
    const t = now() / 1000;
    if (!auds.includes(aud)) throw new HttpError(403, '別のアプリケーションの署名です');
    if (payload.iss !== `https://${team}`) throw new HttpError(403, '別のチームの署名です');
    if (!(payload.exp > t) || (payload.nbf && payload.nbf > t + 60))
      throw new HttpError(403, '署名の期限が切れています');
    if (!payload.email) throw new HttpError(403, 'メールアドレスがありません');
    return {email: String(payload.email).toLowerCase()};
  };
}

/** 招待コードを作る（サーバーの鍵で署名。アプリは v0.37.0 から受け付ける） */
export async function makeCode({id, expDays}, sign) {
  const payload = encodePayload({id, expDays});
  const sig = await sign(payload);
  const bytes = new Uint8Array(payload.length + sig.length);
  bytes.set(payload);
  bytes.set(sig, payload.length);
  return CODE_PREFIX + toBase32(bytes);
}
/** 期限：days（今日から何日）か until（YYYY-MM-DD。その日の終わり UTC まで） → 1970 からの日数 */
export function expDaysOf({days, until}, now) {
  if (until) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(until));
    if (!m) throw new HttpError(400, '期限の形が違います（YYYY-MM-DD）');
    const d = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / DAY;
    if (!(d >= Math.floor(now / DAY))) throw new HttpError(400, '期限が過ぎています');
    if (d > Math.floor(now / DAY) + 3660) throw new HttpError(400, '期限は 10 年以内にしてください');
    return d;
  }
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 3660) throw new HttpError(400, '日数は 1〜3660 にしてください');
  return Math.floor(now / DAY) + n;
}

/** Stripe から月の数を読む（金額は円。JPY は小数のない通貨） */
export async function stripeStats(stripe, {start, end}, now = Date.now()) {
  const s = Math.floor(start / 1000);
  const e = Math.floor(end / 1000);
  async function all(path) {
    const out = [];
    let after = null;
    for (let i = 0; i < 50; i++) {
      const sep = path.includes('?') ? '&' : '?';
      const page = await stripe('GET', `${path}${sep}limit=100${after ? `&starting_after=${after}` : ''}`);
      out.push(...(page.data ?? []));
      if (!page.has_more || !page.data?.length) break;
      after = page.data[page.data.length - 1].id;
    }
    return out;
  }
  const invoices = await all(`/v1/invoices?status=paid&created[gte]=${s}&created[lt]=${e}`);
  const refunds = await all(`/v1/refunds?created[gte]=${s}&created[lt]=${e}`);
  let fees = null;
  try {
    const bt = await all(`/v1/balance_transactions?type=charge&created[gte]=${s}&created[lt]=${e}`);
    fees = bt.reduce((a, b) => a + Number(b.fee ?? 0), 0);
  } catch {
    // 残高の読み取りの権限がない：手数料は出さない
  }
  const subs = await all('/v1/subscriptions?status=all');
  const counted = (x) => !['incomplete', 'incomplete_expired'].includes(x.status);
  const activeAt = (t) =>
    subs.filter((x) => counted(x) && x.created * 1000 < t && (!x.ended_at || x.ended_at * 1000 >= t));
  const monthly = (x) =>
    (x.items?.data ?? []).reduce((a, it) => {
      const p = it.price ?? {};
      const amt = Number(p.unit_amount ?? 0) * Number(it.quantity ?? 1);
      const iv = p.recurring?.interval;
      const n = Number(p.recurring?.interval_count ?? 1);
      return (
        a + (iv === 'year' ? amt / (12 * n) : iv === 'month' ? amt / n : iv === 'week' ? (amt * 52) / (12 * n) : 0)
      );
    }, 0);
  const at = Math.min(end, now);
  const atStart = activeAt(start).length;
  const ended = subs.filter((x) => x.ended_at && x.ended_at >= s && x.ended_at < e).length;
  const gross = invoices.reduce((a, b) => a + Number(b.amount_paid ?? 0), 0);
  const refunded = refunds.filter((r) => r.status === 'succeeded').reduce((a, b) => a + Number(b.amount ?? 0), 0);
  return {
    currency: invoices[0]?.currency ?? 'jpy',
    gross,
    refunded,
    fees,
    net: gross - refunded - (fees ?? 0),
    invoices: invoices.length,
    subsAtStart: atStart,
    subsAtEnd: activeAt(at).length,
    newSubs: subs.filter((x) => counted(x) && x.created >= s && x.created < e).length,
    endedSubs: ended,
    cancelScheduled: activeAt(at).filter((x) => x.cancel_at_period_end).length,
    churn: atStart ? ended / atStart : null,
    mrr: Math.round(activeAt(at).reduce((a, x) => a + monthly(x), 0))
  };
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    }
  });
const SEC = {
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer'
};

/**
 * deps：
 *   verifyAccess(request) → {email}
 *   registry：registry.js の関数（Durable Object の RPC。どれも await してよい）
 *   account(acct)：そのアカウントへの操作（info()・logoutAll()・unlock()・grant(code, {id, until})・revoke(id)・destroy()）
 *   sign(bytes) → 署名・randomId() → uint32
 *   stripe(method, path) → JSON
 *   verifyPlan(code) → {ok, id, until}
 *   listAccts() → R2 にあるアカウントの番号
 *   html・js：ページ（src/admin/）
 *   now() → ミリ秒
 */
export function createAdmin(deps) {
  const {verifyAccess, registry, account, sign, randomId, stripe, verifyPlan, listAccts, html, js} = deps;
  const now = deps.now ?? (() => Date.now());

  async function buildReport(month) {
    const range = monthRange(month);
    const base = await registry.stats(month);
    let s;
    try {
      s = await stripeStats(stripe, range, now());
    } catch (e) {
      s = {
        error: `Stripe から読めませんでした（${e?.message ?? e}）。制限付きキーに Invoices・Subscriptions・Refunds の読み取りの権限があるか確かめてください`
      };
    }
    const r = {...base, stripe: s, partial: range.end > now()};
    // 「その時の数」（有料版・量・使えるコード）は、月が終わって日がたつと分からない：保存してあった数を残す
    const saved = await registry.report(month);
    for (const k of SNAPSHOT) if (r[k] == null && saved?.[k] != null) r[k] = saved[k];
    return r;
  }

  async function issue({days, until, memo, acct, by}) {
    const expDays = expDaysOf({days, until}, now());
    const id = randomId();
    const code = await makeCode({id, expDays}, sign);
    const untilMs = (expDays + 1) * DAY;
    await registry.addCode({id, kind: 'admin', text: code, memo, until: untilMs, by, acct: acct ?? null});
    return {id, code, until: new Date(untilMs).toISOString(), untilMs};
  }

  async function revoke(id, by) {
    const r = await registry.revokeCode(id, by);
    if (!r) throw new HttpError(404, 'そのコードはありません');
    const failed = [];
    for (const a of r.accts) {
      try {
        await account(a).revoke(id);
      } catch {
        failed.push(a);
      }
    }
    await registry.log(by, 'code.revoke', String(id), {accts: r.accts.length, failed: failed.length});
    return {...r, failed};
  }

  async function api(request, url, admin) {
    const path = url.pathname.replace(/^\/admin\/api/, '');
    const method = request.method;
    const q = Object.fromEntries(url.searchParams);
    let body = {};
    if (method === 'POST') {
      // 別のサイトからの送り込み（CSRF）を断る：決まったヘッダーと JSON だけ受ける
      if (request.headers.get('X-Admin-Request') !== '1') throw new HttpError(403, '管理者ページから送ってください');
      const site = request.headers.get('Sec-Fetch-Site');
      if (site && site !== 'same-origin') throw new HttpError(403, '管理者ページから送ってください');
      body = await request.json().catch(() => ({}));
    }
    const by = admin.email;

    if (method === 'GET' && path === '/me') return {email: admin.email};

    if (method === 'GET' && path === '/summary') {
      const month = monthOf(now());
      const prev = prevMonth(month);
      return {
        month: await registry.stats(month),
        prev: (await registry.report(prev)) ?? (await registry.stats(prev)),
        recent: (await registry.audit({limit: 10})) ?? []
      };
    }

    // ---- 会員 ----
    if (method === 'GET' && path === '/members') return await registry.members(q);
    if (method === 'POST' && path === '/members/adopt') {
      const r = await registry.adopt(await listAccts());
      await registry.log(by, 'member.adopt', '', r);
      return r;
    }
    let m = path.match(/^\/members\/([0-9a-f]{32})(?:\/(\w+))?$/);
    if (m) {
      const acct = m[1];
      if (!ACCT.test(acct)) throw new HttpError(400, '番号の形が違います');
      const member = await registry.member(acct);
      if (!member) throw new HttpError(404, 'その会員はいません');
      const stub = account(acct);
      if (method === 'GET' && !m[2]) {
        let info = null;
        try {
          info = await stub.info();
        } catch (e) {
          info = {error: e?.message ?? '読めませんでした'};
        }
        return {member, info, codes: await registry.codesOf(acct)};
      }
      if (method === 'POST' && m[2] === 'logout') {
        await stub.logoutAll();
        await registry.log(by, 'member.logout', acct, member.email ?? '');
        return {ok: true};
      }
      if (method === 'POST' && m[2] === 'unlock') {
        await stub.unlock();
        await registry.log(by, 'member.unlock', acct, member.email ?? '');
        return {ok: true};
      }
      if (method === 'POST' && m[2] === 'grant') {
        const c = await issue({
          days: body.days,
          until: body.until,
          memo: body.memo || `会員 ${member.email ?? acct}`,
          acct,
          by
        });
        const plan = await stub.grant(c.code, {id: c.id, until: c.untilMs});
        await registry.log(by, 'member.grant', acct, {id: c.id, until: c.until, email: member.email});
        return {code: c, plan};
      }
      if (method === 'POST' && m[2] === 'delete') {
        // 取り違えを防ぐ：メールアドレス（なければ番号）を打ち直してもらう
        const want = member.email ?? acct;
        if (
          String(body.confirm ?? '')
            .trim()
            .toLowerCase() !== want
        )
          throw new HttpError(400, '確認の文字が合いません');
        await stub.destroy();
        await registry.deleted(acct);
        await registry.log(by, 'member.delete', acct, member.email ?? '');
        return {ok: true};
      }
    }

    // ---- 招待コード ----
    if (method === 'GET' && path === '/codes') return await registry.codes(q);
    if (method === 'POST' && path === '/codes') {
      const count = Number(body.count ?? 1);
      if (!Number.isInteger(count) || count < 1 || count > 100)
        throw new HttpError(400, '枚数は 1〜100 にしてください');
      const out = [];
      for (let i = 0; i < count; i++) out.push(await issue({days: body.days, until: body.until, memo: body.memo, by}));
      await registry.log(by, 'code.issue', out.map((c) => c.id).join(','), {
        count,
        until: out[0].until,
        memo: body.memo ?? ''
      });
      return {codes: out.map(({untilMs: _u, ...c}) => c)};
    }
    if (method === 'POST' && path === '/codes/revoke-text') {
      // 開発者の Mac で作ったコードなど、ここで発行していないものを止める
      const v = await verifyPlan(String(body.code ?? ''));
      if (!v.ok) throw new HttpError(400, '正しいコードではありません');
      if (!(await registry.code(v.id)))
        await registry.addCode({
          id: v.id,
          kind: 'other',
          memo: body.memo || 'ほかで発行したコード',
          until: v.until,
          by
        });
      return await revoke(v.id, by);
    }
    m = path.match(/^\/codes\/(\d{1,10})(?:\/(\w+))?$/);
    if (m) {
      const id = Number(m[1]);
      if (method === 'GET' && !m[2]) {
        const c = await registry.code(id);
        if (!c) throw new HttpError(404, 'そのコードはありません');
        return {code: c, redeemers: await registry.redeemers(id)};
      }
      if (method === 'POST' && m[2] === 'revoke') return await revoke(id, by);
    }

    // ---- サブスクリプション ----
    if (method === 'GET' && path === '/subs') {
      const status = ['active', 'past_due', 'canceled', 'all', 'trialing', 'unpaid'].includes(q.status)
        ? q.status
        : 'all';
      const after = /^sub_[A-Za-z0-9]+$/.test(q.after ?? '') ? `&starting_after=${q.after}` : '';
      const page = await stripe('GET', `/v1/subscriptions?status=${status}&limit=50&expand[]=data.customer${after}`);
      const subs = [];
      for (const s of page.data ?? []) {
        const email = (typeof s.customer === 'object' ? s.customer?.email : null)?.toLowerCase() ?? null;
        const it = s.items?.data?.[0];
        subs.push({
          id: s.id,
          status: s.status,
          email,
          customer: typeof s.customer === 'object' ? s.customer?.id : s.customer,
          created: new Date(s.created * 1000).toISOString(),
          periodEnd:
            (it?.current_period_end ?? s.current_period_end)
              ? new Date((it?.current_period_end ?? s.current_period_end) * 1000).toISOString()
              : null,
          cancelAtPeriodEnd: !!s.cancel_at_period_end,
          endedAt: s.ended_at ? new Date(s.ended_at * 1000).toISOString() : null,
          amount: it?.price?.unit_amount ?? null,
          currency: it?.price?.currency ?? null,
          livemode: !!s.livemode,
          member: email
            ? ((await registry.members({q: email, limit: 1})).members.find((x) => x.email === email)?.acct ?? null)
            : null
        });
      }
      return {subs, hasMore: !!page.has_more};
    }

    // ---- 月次レポート ----
    if (method === 'GET' && path === '/reports') return {reports: await registry.reports(), month: monthOf(now())};
    m = path.match(/^\/reports\/(\d{4}-\d{2})(?:\/(build))?$/);
    if (m) {
      const month = m[1];
      monthRange(month);
      if (method === 'GET' && !m[2]) {
        const saved = await registry.report(month);
        if (saved) return saved;
        return await buildReport(month);
      }
      if (method === 'POST' && m[2] === 'build') {
        const r = await buildReport(month);
        if (!r.partial) await registry.saveReport(month, r);
        await registry.log(by, 'report.build', month, r.partial ? '途中の月（保存しない）' : '');
        return r;
      }
    }

    if (method === 'GET' && path === '/audit') return {audit: await registry.audit({before: q.before, limit: 100})};
    throw new HttpError(404, 'ありません');
  }

  return {
    buildReport,
    /** /admin で始まる頼み */
    async fetch(request) {
      const url = new URL(request.url);
      let admin;
      try {
        admin = await verifyAccess(request);
      } catch (e) {
        const status = e instanceof HttpError ? e.status : 403;
        return new Response(e instanceof HttpError ? e.message : '入れません', {
          status,
          headers: {'Content-Type': 'text/plain; charset=utf-8', ...SEC}
        });
      }
      if (request.method === 'GET' && (url.pathname === '/admin' || url.pathname === '/admin/'))
        return new Response(html, {
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Security-Policy':
              "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            ...SEC
          }
        });
      if (request.method === 'GET' && url.pathname === '/admin/app.js')
        return new Response(js, {headers: {'Content-Type': 'text/javascript; charset=utf-8', ...SEC}});
      if (url.pathname.startsWith('/admin/api/')) {
        try {
          return json(await api(request, url, admin));
        } catch (e) {
          const status = e instanceof HttpError ? e.status : 500;
          if (status === 500) console.log(`admin error ${url.pathname}: ${e?.message}`);
          return json(
            {error: e instanceof HttpError || status === 500 ? (e?.message ?? '失敗しました') : '失敗しました'},
            status
          );
        }
      }
      return new Response('ありません', {status: 404, headers: {'Content-Type': 'text/plain; charset=utf-8', ...SEC}});
    }
  };
}
