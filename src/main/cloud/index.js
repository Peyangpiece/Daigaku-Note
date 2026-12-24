// 同期のサーバーでそろえる（docs/SYNC.md §18）：ログインする・外す・送る。ログインしているあいだは 30 分ごとに変わったものを送る。
// ログインの印と鍵は secrets.js（OS の仕組みで暗号化）に置く：cloud.session（ログインの印）・cloud.key（中身を包む元の鍵）
import os from 'node:os';
import {fromB64, toB64} from '../../shared/mobile-wire.js';
import {
  authKey,
  connectLive,
  createSyncServer,
  emailProblem,
  fetchHttp,
  normalizeEmail
} from '../../shared/cloud-server.js';
import {deriveKeys, fingerprint, newMasterKey} from './keys.js';
import {createRelay} from '../../shared/relay.js';
import {LAN_NAME, verifyRing} from '../../shared/doorbell.js';
import {sealJson} from '../../shared/vault.js';
import {createPusher} from './sync.js';
import {offThreadCrypto} from './crypto-thread.js';
import {ADOPTED, adoptDrive} from './adopt.js';
import {
  KEYRING,
  keyringBytes,
  makeKeyring,
  openKeyring,
  passphraseProblem,
  readKeyringBytes
} from '../../shared/keyring.js';

export const PUSH_EVERY_MS = 30 * 60 * 1000;
/** 行ごとの変更を受け渡す間隔（docs/SYNC.md §16）。iPad で書いたものが、だいたいこの間隔で届く */
export const RELAY_EVERY_MS = 15 * 1000;
const CLEANUP_EVERY_MS = 6 * 3600 * 1000;
/** このパソコンで書いたものがあるか見る間隔（あれば、すぐ行ごとに送る。docs/SYNC.md §19） */
export const LOCAL_CHECK_MS = 2000;

/**
 * @param {{repo, secrets, exportDb, materials, readMaterial, userData, openExternal, rootDir?, openDb?, maxVersion?,
 *   log?, fetch?, serverUrl?, onChange?}} deps
 *   onChange：状態が変わった（画面に出し直す）
 *   rootDir・openDb・maxVersion：iPad のデータを取り込むとき（adopt.js）の資料の保存先・データベースを開く関数・知っている版
 *   contentHash：いまのデータベースの中身の印（content.js。iPad で書いたものを、パソコンの変更を消さずに取り込めるかを見る）
 *   onIpad({kind, device, at})：ドライブに iPad で書いたものが届いた（kind：'safe' はそのまま取り込める、'both' はどちらを残すか聞く）
 */
/** ドライブに iPad が送ったデータがあって、まだ取り込んでいないので送らない（画面で「取り込む」を出す） */
export const IPAD_HELD =
  'ドライブには iPad で書いたデータがあります。上書きしないように、このパソコンからは送りません。「iPad のデータを取り込む」で、このパソコンに取り込めます';

/**
 * ドライブに、このパソコンが送ったのではないデータ（ほかのパソコン・入れ直す前のこのパソコン）があるので送らない。
 * 入れ直したばかりの空のパソコンが、合言葉を入れた直後にドライブのデータを空で上書きして消さないため（画面で「取り込む」「置き換える」を出す）
 */
export const OTHER_HELD =
  'ドライブには、このパソコンが送ったのではないデータがあります（ほかのパソコン・入れ直す前のデータ）。上書きしないように、このパソコンからは送りません。「ドライブのデータを取り込む」でこのパソコンに取り込むか、「このパソコンのデータで置き換える」を選んでください';
/** このパソコンが最後に送った（確かめた）目録の時刻。ドライブの目録がこれと違えば、ほかの端末が送ったもの */
export const BASE = 'cloud.base';
/** 「どうしますか」を聞いた iPad の目録の時刻（同じものは 1 度だけ聞く。あとは 設定 → データ に出す） */
export const ASKED = 'cloud.asked';

export function createCloud({
  repo,
  secrets,
  exportDb,
  materials,
  readMaterial,
  userData,
  rootDir = () => userData,
  openDb = null,
  maxVersion = Infinity,
  contentHash = null,
  onIpad = () => {},
  log = () => {},
  fetch = globalThis.fetch,
  serverUrl = undefined,
  // 有料版の証明（PN1-…。招待コード・サブスクリプションの証明）の並び。アカウントに渡すと置ける量が 5 GB になる
  planProofs = () => [],
  // 管理者がアカウントに付けた招待コード（/sync/me の grant）を受け取る（docs/ADMIN.md）
  onGrant = () => {},
  onChange = () => {},
  now = () => new Date(),
  // 行ごとの変更の受け渡し（docs/SYNC.md §16）：{db, device, readFile, hasFile, placeFile, localValues, onRemote}。なければしない
  relayDeps = null,
  // すぐ知らせる口（docs/SYNC.md §19）。なければ 15 秒ごとに受けるだけ
  WebSocket = globalThis.WebSocket
}) {
  let busy = null; // 送っている最中の Promise
  let timer = null;
  let first = null;

  const account = () => repo.getSetting('cloud.account', null);
  const masterKey = async () => {
    const k = await secrets.get('cloud.key');
    return k ? fromB64(k) : null;
  };
  const getToken = async () => (await secrets.get('cloud.session'))?.token ?? null;
  /**
   * ログインの印がないのにログインしていることになっている（v0.35 までの Google ドライブの連携の記録が残っている）・
   * サーバーがログインを外した（401）：ログインしていないことにする（ログインの欄を出す。鍵とデータはそのまま）
   */
  const dropLogin = async () => {
    await secrets.remove('cloud.session').catch(() => {});
    repo.removeSetting('cloud.account');
    repo.removeSetting('cloud.last');
    onChange();
  };
  const checkLogin = async () => {
    if (!account() || (await getToken()) || secrets.isLocked?.('cloud.session')) return;
    log('cloud: ログインの印がないので、ログインしていないことにします（前の版の連携の記録）');
    await dropLogin();
  };
  // サーバーの置き場（ドライブと同じ形：list・get・put・remove）
  const drive = createSyncServer({http: fetchHttp(fetch), getToken, ...(serverUrl ? {base: serverUrl} : {})});
  /** ドライブの今の目録（prev）は、このパソコンが送ったもの・取り込んだものか */
  const mine = (prev) => {
    const base = repo.getSetting(BASE, null);
    if (prev.at === base || prev.at === repo.getSetting(ADOPTED, null)) return true;
    // 前の版（印を残していなかった）で送ったことのあるパソコンは、最初の 1 回だけ自分のものと見なす
    return base === null && repo.getSetting('cloud.last', null)?.ok === true;
  };
  const content = () => {
    try {
      return contentHash?.() ?? null;
    } catch (e) {
      log(`cloud: データベースの印を作れませんでした：${e.message}`);
      return null;
    }
  };
  /**
   * iPad が送ったもの（prev）を、どう扱うか（docs/SYNC.md §14）。
   * 'safe'：iPad が始めたデータの中身の印（baseContent）が、このパソコンのいまの中身の印と同じ。このパソコンが送ったものに
   *   iPad で書き足したもので、このパソコンではそのあと何も書いていない（取り込んでも何も消えない）。
   * 'both'：それ以外（両方で書いた・iPad だけで始めた）。どちらを残すか聞く
   */
  const ipadKind = (prev) => (prev.baseContent && prev.baseContent === content() ? 'safe' : 'both');
  let held = null; // 止めた iPad の目録 {kind, device, at}
  let relayedNow = false; // この送り出しの前に、行ごとの変更を受けられた
  const pusher = async ({force = false} = {}) => {
    const master = await masterKey();
    if (!master) throw new Error('暗号化の鍵がありません。連携し直してください');
    return createPusher({
      drive,
      master,
      exportDb,
      materials,
      readMaterial,
      userData,
      device: os.hostname(),
      root: rootDir,
      contentOf: content, // 中身の印を目録に書く（iPad は、これが変わっていなければパソコンの変更を消さずに送れる）
      log,
      now,
      crypto: offThreadCrypto, // 資料・データベースの写しの名前と包むことは別のスレッドで（v0.43.4）
      // iPad が送ったデータ（iPad だけで始めたなど）があるときは、取り込むまでパソコンからは送らない（上書きして消さない。docs/SYNC.md §12）。
      // ほかのパソコンが送ったデータも、取り込むか、置き換えると決める（force）まで送らない（docs/SYNC.md §13）
      allow: (prev) => {
        held = null;
        if (!prev) return null;
        if (prev.origin === 'ipad') {
          if (force || repo.getSetting(ADOPTED, null) === prev.at) return null;
          // 行ごとに受け渡している iPad の写しで、いまその iPad の変更を受けた：上書きしても何も消えない
          // （iPad で「この iPad のもので置き換える」と決めたものは除く）
          if (!prev.replace && relayedNow && relayingWith(prev.device)) return null;
          held = {kind: ipadKind(prev), device: prev.device ?? null, at: prev.at};
          return IPAD_HELD;
        }
        return force || mine(prev) ? null : OTHER_HELD;
      }
    });
  };
  /** ドライブの合言葉で包んだ鍵（なければ null）：{id, ring} */
  const remoteKeyring = async () => {
    const f = (await drive.list()).find((x) => x.name === KEYRING);
    if (!f) return null;
    return {id: f.id, ring: readKeyringBytes(await drive.get(f.id))};
  };
  const sentProofs = new Set(); // このあいだに渡した証明（同じものは 1 度だけ）
  let grantAt = 0; // 付けられたコードを最後に聞いた時刻（1 時間に 1 度）
  async function syncPlan() {
    if (now().getTime() - grantAt > 3600_000) {
      grantAt = now().getTime();
      const me = await drive.me().catch(() => null);
      if (me?.grant) await Promise.resolve(onGrant(me.grant)).catch((e) => log(`cloud grant: ${e.message}`));
    }
    for (const code of planProofs() ?? []) {
      if (!code || sentProofs.has(code)) continue;
      await drive
        .linkPlan(code)
        .then(() => sentProofs.add(code))
        .catch((e) => log(`cloud plan: ${e.message}`));
    }
  }
  const record = (last) => {
    repo.setSetting('cloud.last', last);
    onChange();
  };

  // ---- 行ごとの変更の受け渡し（docs/SYNC.md §16）----
  // 目録とデータベースの写しを送れた（ドライブのデータがこのパソコンのもの・取り込んだあと）ときだけ受け渡す。
  // iPad・ほかのパソコンのデータを取り込むまで止めている間は、受け渡さない（混ぜない）。
  // ただし、止めた写しが、このパソコンと行ごとに受け渡している iPad のものなら止めない（v0.30.2。その iPad で書いたものは
  // 行ごとに届いている。止めると、送るを押すまで何も届かなくなっていた）
  /** この iPad（端末の番号）から、行ごとの変更を受けたことがあるか */
  const relayingWith = (dev) =>
    !!dev && !!relayDeps?.db.prepare('SELECT 1 AS x FROM sync_meta WHERE k = ?').get(`cur:${dev}`);
  /** 止めずに受け渡してよいか（最後に送れた・止めたのが受け渡している iPad の写し） */
  const relayAllowed = () => {
    const last = repo.getSetting('cloud.last', null);
    return last?.ok === true || (last?.ipad === true && relayingWith(last.device));
  };
  let relay = null;
  let relayKey = null;
  let relaying = null;
  let relayTimer = null;
  let cleaned = 0;
  // ---- 同じ Wi-Fi の呼び鈴（docs/SYNC.md §17）----
  let ringKey = null; // 呼び鈴の鍵（合言葉の鍵から作る）
  let version = 0; // このパソコンが変更を送った回数（iPad が待つ）
  const waiters = new Set();
  const rung = new Map(); // 使った呼び鈴の番号
  let lanSaid = null; // ドライブに置いた入口（変わったら置き直す）
  let lanAt = 0;
  const wake = () => {
    version++;
    for (const w of waiters) w();
  };
  /** この端末の LAN の入口をドライブに置く（暗号化。iPad が読んで、呼び鈴を鳴らす先にする） */
  async function sayLan(keys) {
    const lan = await relayDeps.lan?.().catch(() => null);
    if (!lan?.port || !lan.hosts?.length) return;
    const text = JSON.stringify({hosts: lan.hosts, port: lan.port});
    if (text === lanSaid && Date.now() - lanAt < 3600 * 1000) return;
    const old = (await drive.list()).find((f) => f.name === LAN_NAME);
    await drive.put(
      LAN_NAME,
      sealJson(keys.enc, {...lan, dev: relay.device, at: Date.now()}, LAN_NAME),
      old?.id ?? null
    );
    lanSaid = text;
    lanAt = Date.now();
  }
  async function relayOnce({inPush = false} = {}) {
    if (!relayDeps || !account() || (busy && !inPush)) return null;
    if (!relayAllowed()) return null;
    const master = await masterKey();
    if (!master) return null;
    const k = toB64(master);
    if (!relay || relayKey !== k) {
      const {db, device, readFile, hasFile, placeFile, localValues} = relayDeps;
      relay = createRelay({
        db,
        device,
        drive,
        keys: deriveKeys(master),
        readFile,
        hasFile,
        placeFile,
        localValues,
        log,
        crypto: offThreadCrypto // 書き込んだ PDF の名前と包むことは別のスレッドで（ペンの入力を止めない。v0.43.4）
      });
      relayKey = k;
      ringKey = deriveKeys(master).ring;
      lanSaid = null;
    }
    // この端末で初めて受け渡す（ほかの端末の写しを取り込んだときも）：写しに入っている分は読まない
    const db = relayDeps.db;
    const startedKey = `started:${relay.device}`;
    if (!db.prepare('SELECT v FROM sync_meta WHERE k = ?').get(startedKey)) {
      await relay.startFrom();
      db.prepare('INSERT INTO sync_meta (k, v) VALUES (?, ?)').run(startedKey, new Date().toISOString());
    }
    const sent = await relay.send();
    if (sent.sent) wake(); // 待っている iPad に、すぐ読んでもらう
    const r = await relay.receive();
    if (r.touched.length) relayDeps.onRemote?.(r);
    await sayLan(deriveKeys(master)).catch((e) => log(`cloud lan: ${e.message}`));
    if (Date.now() - cleaned > CLEANUP_EVERY_MS) {
      cleaned = Date.now();
      await relay.cleanup().catch(() => 0);
    }
    return r;
  }

  // ---- すぐ知らせる口（docs/SYNC.md §19）：ほかの端末が送ったら、すぐ受ける ----
  let live = null;
  let localSeq = null; // このパソコンの変更の記録の最後の番号（増えたら、すぐ送る）
  let localTimer = null;
  const ensureLive = () => {
    const want = !!relayDeps && !!WebSocket && !!account() && relayAllowed();
    if (want && !live)
      live = connectLive({
        getToken,
        device: relayDeps.device,
        onChange: () => api.ring.poke(), // いま受け渡している最中なら、終わってからもう 1 度
        WebSocket,
        log,
        ...(serverUrl ? {base: serverUrl} : {})
      });
    else if (!want && live) {
      live.close();
      live = null;
    }
  };
  const checkLocal = () => {
    ensureLive();
    if (!relayDeps || !account()) return;
    let seq = null;
    try {
      seq = relayDeps.db.prepare('SELECT MAX(seq) AS s FROM change_log').get()?.s ?? null;
    } catch {
      return;
    }
    if (seq != null && seq !== localSeq) api.relay();
    localSeq = seq;
  };

  const api = {
    /** 呼び鈴を受ける（mobile/server.js の ring）。鍵がない・連携していないときは受けない */
    ring: {
      check: (msg, purpose) => !!ringKey && verifyRing(ringKey, msg, {purpose, seen: rung}),
      poke: () => {
        // iPad が送った：すぐ受ける（いま受け渡していれば、終わってからもう 1 度）
        Promise.resolve(relaying)
          .catch(() => null)
          .then(() => api.relay());
      },
      wait: (after, ms) =>
        new Promise((resolve) => {
          if (version > after) return resolve({v: version});
          const done = () => {
            clearTimeout(t);
            waiters.delete(done);
            resolve({v: version});
          };
          const t = setTimeout(done, ms);
          waiters.add(done);
        })
    },
    /** 行ごとの変更を、いま受け渡す（重ねて呼ばれても 1 つずつ） */
    relay() {
      relaying ??= relayOnce()
        .catch((e) => {
          log(`cloud relay: ${e.message}`);
          return null;
        })
        .finally(() => {
          relaying = null;
        });
      return relaying;
    },
    async status() {
      await checkLogin();
      const master = await masterKey().catch(() => null);
      return {
        ready: true,
        linked: !!account(),
        // 鍵がない（ドライブの合言葉で包んだ鍵を、合言葉で開く前）
        locked: !!account() && !master,
        passphrase: !!repo.getSetting('cloud.keyring', null),
        email: account()?.email ?? null,
        linkedAt: account()?.linkedAt ?? null,
        last: repo.getSetting('cloud.last', null),
        busy: !!busy,
        fingerprint: master ? fingerprint(master) : null
      };
    },

    /**
     * メールアドレスと合言葉でログインする（create：アカウントがなければ作る。なければ {unknown: true} を返す）。
     * 合言葉は、暗号化の鍵を包む合言葉（§9）と同じ。サーバーに鍵があれば同じ合言葉で開き、なければこのパソコンの鍵を包んで置く
     */
    async link({email, passphrase, create = false} = {}) {
      const bad = emailProblem(email);
      if (bad) throw new Error(bad);
      if (create) {
        const weak = passphraseProblem(passphrase);
        if (weak) throw new Error(weak);
      }
      email = normalizeEmail(email);
      const auth = await authKey(email, passphrase);
      let r;
      try {
        r = await drive.login(email, auth, {create});
      } catch (e) {
        if (e.unknown) return {ok: false, unknown: true, email};
        throw e;
      }
      await secrets.set('cloud.session', {token: r.token});
      // 鍵があるのに復号できない（キーチェーンで拒否した・署名が変わった）ときは作り直さない。作り直すと、許可すれば読めた鍵を
      // 上書きし、サーバーのデータを読めなくなる（v0.32.9）
      if (!(await masterKey())) {
        if (secrets.isLocked?.('cloud.key'))
          throw new Error(
            '同期の鍵を読めませんでした。キーチェーンの確認で「許可」してから、もう一度ログインしてください'
          );
        await secrets.set('cloud.key', toB64(newMasterKey()));
      }
      repo.setSetting('cloud.account', {email, linkedAt: now().toISOString()});
      const remote = await remoteKeyring().catch(() => null);
      const mine = await masterKey();
      if (remote) {
        repo.setSetting('cloud.keyring', {at: remote.ring.at, fp: remote.ring.fp});
        if (fingerprint(mine) !== remote.ring.fp) {
          // ほかの端末が置いた鍵を、同じ合言葉で開いて使う
          try {
            await secrets.set('cloud.key', toB64(await openKeyring(remote.ring, passphrase)));
          } catch {
            // 鍵の合言葉が、ログインの合言葉と違う（前の版で別々に決めた）：鍵の合言葉を聞く
            await secrets.remove('cloud.key');
            onChange();
            return {ok: true, email, created: r.created, needPassphrase: true};
          }
        }
      } else {
        // 初めての端末：このパソコンの鍵を合言葉で包んで置く（ほかの端末は同じメールアドレスと合言葉で使える）
        const ring = await makeKeyring(mine, passphrase, {device: os.hostname(), now: now()});
        await drive.put(KEYRING, keyringBytes(ring), null);
        repo.setSetting('cloud.keyring', {at: ring.at, fp: ring.fp});
      }
      onChange();
      try {
        await (await pusher()).status();
      } catch (e) {
        if (/鍵が違う|暗号化した中身ではありません/.test(e.message))
          return {ok: true, conflict: true, email, created: r.created};
        throw e;
      }
      sentProofs.clear();
      grantAt = 0;
      await syncPlan();
      api.push().catch(() => {}); // 最初の送り出しは裏で
      return {ok: true, email, created: r.created};
    },

    /** 合言葉を変える（鍵を包み直してサーバーに置き、ログインの合言葉も替える） */
    async setPassphrase(passphrase) {
      if (!account()) throw new Error('同期のアカウントにログインしていません');
      const weak = passphraseProblem(passphrase);
      if (weak) throw new Error(weak);
      const master = await masterKey();
      if (!master) throw new Error('暗号化の鍵がありません。合言葉を入れるか、ログインし直してください');
      const ring = await makeKeyring(master, passphrase, {device: os.hostname(), now: now()});
      const old = await remoteKeyring().catch(() => null);
      await drive.put(KEYRING, keyringBytes(ring), old?.id ?? null);
      repo.setSetting('cloud.keyring', {at: ring.at, fp: ring.fp});
      // ログインの合言葉も同じものにする（ほかの端末のログインは外れる。新しい合言葉でログインし直す）
      await drive.setAuth(await authKey(account().email, passphrase));
      onChange();
      return {ok: true};
    },

    /** 合言葉でドライブの鍵を開き、このパソコンで使う */
    async unlock(passphrase) {
      if (!account()) throw new Error('同期のアカウントにログインしていません');
      const remote = await remoteKeyring();
      if (!remote) throw new Error('ドライブに合言葉の鍵がありません');
      const master = await openKeyring(remote.ring, passphrase);
      await secrets.set('cloud.key', toB64(master));
      onChange();
      api.push().catch(() => {});
      return {ok: true};
    },

    /** ログアウトする（サーバーのデータと鍵は残す。同じメールアドレスと合言葉でログインし直せば続きから） */
    async unlink() {
      await drive.logout().catch(() => {});
      await secrets.remove('cloud.session');
      repo.removeSetting('cloud.account');
      onChange();
      return {ok: true};
    },

    /** アカウントを消す（サーバーに置いたものもすべて消える。このパソコンのデータはそのまま） */
    async deleteAccount() {
      if (!account()) throw new Error('同期のアカウントにログインしていません');
      await busy?.catch(() => {});
      await drive.deleteAccount();
      await secrets.remove('cloud.session');
      for (const k of ['cloud.account', 'cloud.last', BASE, 'cloud.keyring']) repo.removeSetting(k);
      onChange();
      return {ok: true};
    },

    /** 使っている量・置ける量（サーバーに聞く）：{paid, until, quota, count, used} */
    usage: () => (account() ? drive.me() : null),
    /** ライト：App Store の取引の番号をサーバーに渡す（main/lite.js） */
    linkLite: (transaction) => drive.linkLite(transaction),

    /** 有料版の証明（PN1-…）をアカウントに渡す（置ける量が 5 GB になる。iPad も同じアカウントで使える） */
    async linkPlan(code) {
      if (!account() || !code) return null;
      return drive.linkPlan(code);
    },
    /** 有料版になった・証明を更新した：アカウントに渡す（main.js がプランを確かめたあとに呼ぶ） */
    syncPlan: () => (account() ? syncPlan() : Promise.resolve()),

    /** 送る（送っている最中なら、それが終わるのを待つ） */
    push({force = false} = {}) {
      if (!account()) return Promise.reject(new Error('同期のアカウントにログインしていません'));
      busy ??= (async () => {
        onChange();
        const at = now().toISOString();
        try {
          // 先に行ごとの変更を受ける：iPad で入れた資料の中身を、写しの目録に入れてから送る（目録にない中身は消すため）
          await syncPlan(); // 有料版になっていれば先に渡す（置ける量が増える）
          if (!force) await relaying?.catch(() => null);
          relayedNow = false;
          if (!force) relayedNow = !!(await relayOnce({inPush: true}).catch((e) => log(`cloud relay: ${e.message}`)));
          const r = await (await pusher({force})).push();
          repo.setSetting(BASE, r.at);
          record({at, ok: true, uploaded: r.uploaded, bytes: r.bytes, removed: r.removed});
          if (r.uploaded) log(`cloud: ${r.uploaded} 件を送りました（${r.bytes} バイト）`);
          return r;
        } catch (e) {
          record({
            at,
            ok: false,
            message: e.message,
            ...(e.message === IPAD_HELD
              ? {ipad: true, ...(held ? {kind: held.kind, device: held.device, ipadAt: held.at} : {})}
              : {}),
            ...(e.message === OTHER_HELD ? {other: true} : {})
          });
          log(`cloud: 送れませんでした：${e.message}`);
          if (e.status === 401) await dropLogin();
          // iPad で書いたものが届いた：同じものは 1 度だけ知らせる（main.js が「取り込みますか」を聞く）
          if (e.message === IPAD_HELD && held && repo.getSetting(ASKED, null) !== held.at) {
            repo.setSetting(ASKED, held.at);
            Promise.resolve()
              .then(() => onIpad({...held}))
              .catch(() => {});
          }
          throw e;
        } finally {
          busy = null;
          onChange();
        }
      })();
      return busy;
    },

    /** ドライブのほかのパソコンのデータを、このパソコンのデータで置き換える（本人が画面で決めたときだけ。docs/SYNC.md §13） */
    async replace() {
      await busy?.catch(() => {});
      return api.push({force: true});
    },

    /**
     * ドライブのデータ（iPad・ほかのパソコンが送ったもの）を、このパソコンに取り込む準備をする
     * （データベースは次の起動で入れ替わる。docs/SYNC.md §12・§13）
     */
    async adoptIpad() {
      if (!account()) throw new Error('同期のアカウントにログインしていません');
      if (!openDb) throw new Error('ドライブのデータを取り込めません');
      const master = await masterKey();
      if (!master) throw new Error('暗号化の鍵がありません。合言葉を入れてください');
      await busy?.catch(() => {});
      const r = await adoptDrive({
        drive,
        origins: ['ipad', 'pc'],
        master,
        userData,
        root: rootDir(),
        settings: repo.listSettings(),
        open: openDb,
        maxVersion,
        log
      });
      log(
        `cloud: ドライブ（${r.origin}・${r.device ?? '?'}・${r.at}）のデータを取り込みます。資料 ${r.materials}・ファイル ${r.files}`
      );
      return {ok: true, ...r};
    },

    /** ドライブのこのアプリの中身を消し、鍵を作り直す（ほかの鍵で作ったものがあって読めないとき・やり直すとき） */
    async wipe() {
      if (!account()) throw new Error('同期のアカウントにログインしていません');
      await busy?.catch(() => {});
      for (const f of await drive.list()) await drive.remove(f.id);
      await secrets.set('cloud.key', toB64(newMasterKey()));
      repo.removeSetting('cloud.last');
      repo.removeSetting(BASE);
      repo.removeSetting('cloud.keyring'); // 合言葉の鍵も消えた（決め直す）
      onChange();
      return {ok: true};
    },

    /** 連携しているあいだ、30 分ごとに送る（起動してすぐにも 1 度確かめる：iPad で書いたものが届いていれば知らせる） */
    start(everyMs = PUSH_EVERY_MS, firstMs = 20_000) {
      checkLogin().catch(() => {});
      clearInterval(timer);
      clearTimeout(first);
      first = setTimeout(() => {
        if (account()) api.push().catch(() => {});
      }, firstMs);
      first.unref?.();
      timer = setInterval(() => {
        if (account()) api.push().catch(() => {});
      }, everyMs);
      timer.unref?.();
      clearInterval(relayTimer);
      clearInterval(localTimer);
      if (relayDeps) {
        relayTimer = setInterval(() => api.relay(), RELAY_EVERY_MS);
        relayTimer.unref?.();
        localTimer = setInterval(checkLocal, LOCAL_CHECK_MS);
        localTimer.unref?.();
      }
    },
    stop() {
      clearTimeout(first);
      clearInterval(timer);
      clearInterval(relayTimer);
      clearInterval(localTimer);
      live?.close();
      live = null;
      timer = null;
    }
  };
  return api;
}
