// Cloudflare Workers の入口（server/plan-worker。docs/PLAN.md「サブスクリプション」）。
// 秘密（wrangler secret）：STRIPE_KEY（Stripe の制限付きキー）・SIGNING_KEY（Ed25519 の秘密鍵。PKCS8 の DER を base64）
// KV：CLAIMS（支払いのあと、アプリが取りに来るまでの 7 日だけ「番号 → サブスクリプション」を置く）
import {HttpError, createPlanServer} from './plan.js';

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

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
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
