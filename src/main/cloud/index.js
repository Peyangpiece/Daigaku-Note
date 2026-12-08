// Google ドライブでそろえる（docs/SYNC.md）：連携する・外す・送る。連携しているあいだは 30 分ごとに変わったものを送る。
// トークンと鍵は secrets.js（OS の仕組みで暗号化）に置く：cloud.google（更新用のトークン）・cloud.key（中身を包む元の鍵）
import os from 'node:os';
import {GOOGLE_DESKTOP, googleReady} from '../../shared/google-client.js';
import {fromB64, toB64} from '../../shared/mobile-wire.js';
import {createDrive, loginLoopback, refreshAccess, revoke} from './google.js';
import {deriveKeys, fingerprint, newMasterKey} from './keys.js';
import {createRelay} from '../../shared/relay.js';
import {LAN_NAME, verifyRing} from '../../shared/doorbell.js';
import {sealJson} from '../../shared/vault.js';
import {createPusher} from './sync.js';
import {ADOPTED, adoptDrive} from './adopt.js';
import {loadClientSecret} from './client-secret.js';
import {KEYRING, keyringBytes, makeKeyring, openKeyring, readKeyringBytes} from '../../shared/keyring.js';

export const PUSH_EVERY_MS = 30 * 60 * 1000;
/** 行ごとの変更を受け渡す間隔（docs/SYNC.md §16）。iPad で書いたものが、だいたいこの間隔で届く */
export const RELAY_EVERY_MS = 15 * 1000;
const CLEANUP_EVERY_MS = 6 * 3600 * 1000;

/**
 * @param {{repo, secrets, exportDb, materials, readMaterial, userData, openExternal, rootDir?, openDb?, maxVersion?,
 *   log?, fetch?, config?, onChange?}} deps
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
  openExternal,
  rootDir = () => userData,
  openDb = null,
  maxVersion = Infinity,
  contentHash = null,
  onIpad = () => {},
  log = () => {},
  fetch = globalThis.fetch,
  config = {...GOOGLE_DESKTOP, clientSecret: GOOGLE_DESKTOP.clientSecret || loadClientSecret()},
  onChange = () => {},
  now = () => new Date(),
  // 行ごとの変更の受け渡し（docs/SYNC.md §16）：{db, device, readFile, hasFile, placeFile, localValues, onRemote}。なければしない
  relayDeps = null
}) {
  let access = null; // {accessToken, expiresAt}
  let busy = null; // 送っている最中の Promise
  let timer = null;
  let first = null;

  const account = () => repo.getSetting('cloud.account', null);
  const masterKey = async () => {
    const k = await secrets.get('cloud.key');
    return k ? fromB64(k) : null;
  };
  const getToken = async (fresh = false) => {
    if (!fresh && access && access.expiresAt - Date.now() > 60_000) return access.accessToken;
    const saved = await secrets.get('cloud.google');
    if (!saved?.refreshToken) throw new Error('Google と連携していません');
    access = await refreshAccess({...config, refreshToken: saved.refreshToken, fetch});
    return access.accessToken;
  };
  const drive = createDrive({getToken, fetch});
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
    if (!relayDeps || !account() || !googleReady(config) || (busy && !inPush)) return null;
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
        log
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
      const master = await masterKey().catch(() => null);
      return {
        ready: googleReady(config),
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

    /** ブラウザで Google にログインして連携する。ドライブにほかの鍵で作ったものがあれば conflict（消すかどうかは画面で聞く） */
    async link() {
      if (!googleReady(config)) throw new Error('Google との連携は準備中です');
      const r = await loginLoopback({...config, openExternal, fetch});
      await secrets.set('cloud.google', {refreshToken: r.refreshToken});
      access = {accessToken: r.accessToken, expiresAt: r.expiresAt};
      // 鍵があるのに復号できない（キーチェーンで拒否した・署名が変わった）ときは作り直さない。作り直すと、許可すれば読めた鍵を
      // 上書きし、ドライブのデータを読めなくなる（v0.32.9）
      if (!(await masterKey())) {
        if (secrets.isLocked?.('cloud.key'))
          throw new Error(
            'ドライブの鍵を読めませんでした。キーチェーンの確認で「許可」してから、もう一度連携してください'
          );
        await secrets.set('cloud.key', toB64(newMasterKey()));
      }
      repo.setSetting('cloud.account', {email: r.email, linkedAt: now().toISOString()});
      // ほかの端末（iPad だけで始めた・ほかのパソコン）が合言葉で鍵を置いていたら、その鍵を使う（合言葉を聞く）
      const remote = await remoteKeyring().catch(() => null);
      const mine = await masterKey();
      if (remote && (!mine || fingerprint(mine) !== remote.ring.fp)) {
        repo.setSetting('cloud.keyring', {at: remote.ring.at, fp: remote.ring.fp});
        if (mine) await secrets.remove('cloud.key');
        onChange();
        return {ok: true, email: r.email, needPassphrase: true};
      }
      if (remote) repo.setSetting('cloud.keyring', {at: remote.ring.at, fp: remote.ring.fp});
      onChange();
      try {
        await (await pusher()).status();
      } catch (e) {
        if (/鍵が違う|暗号化した中身ではありません/.test(e.message)) return {ok: true, conflict: true, email: r.email};
        throw e;
      }
      api.push().catch(() => {}); // 最初の送り出しは裏で
      return {ok: true, email: r.email};
    },

    /** 合言葉を決める・変える（鍵を合言葉で包んでドライブに置く。iPad は Google のログインと合言葉だけで使える） */
    async setPassphrase(passphrase) {
      if (!account()) throw new Error('Google と連携していません');
      const master = await masterKey();
      if (!master) throw new Error('暗号化の鍵がありません。合言葉を入れるか、連携し直してください');
      const ring = await makeKeyring(master, passphrase, {device: os.hostname(), now: now()});
      const old = await remoteKeyring().catch(() => null);
      await drive.put(KEYRING, keyringBytes(ring), old?.id ?? null);
      repo.setSetting('cloud.keyring', {at: ring.at, fp: ring.fp});
      onChange();
      return {ok: true};
    },

    /** 合言葉でドライブの鍵を開き、このパソコンで使う */
    async unlock(passphrase) {
      if (!account()) throw new Error('Google と連携していません');
      const remote = await remoteKeyring();
      if (!remote) throw new Error('ドライブに合言葉の鍵がありません');
      const master = await openKeyring(remote.ring, passphrase);
      await secrets.set('cloud.key', toB64(master));
      onChange();
      api.push().catch(() => {});
      return {ok: true};
    },

    /** 連携を外す（ドライブのデータと鍵は残す。同じアカウントで連携し直せば続きから） */
    async unlink() {
      const saved = await secrets.get('cloud.google').catch(() => null);
      if (saved?.refreshToken) await revoke(saved.refreshToken, fetch);
      await secrets.remove('cloud.google');
      repo.removeSetting('cloud.account');
      access = null;
      onChange();
      return {ok: true};
    },

    /** 送る（送っている最中なら、それが終わるのを待つ） */
    push({force = false} = {}) {
      if (!account()) return Promise.reject(new Error('Google と連携していません'));
      busy ??= (async () => {
        onChange();
        const at = now().toISOString();
        try {
          // 先に行ごとの変更を受ける：iPad で入れた資料の中身を、写しの目録に入れてから送る（目録にない中身は消すため）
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
      if (!account()) throw new Error('Google と連携していません');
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
      if (!account()) throw new Error('Google と連携していません');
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
      clearInterval(timer);
      clearTimeout(first);
      first = setTimeout(() => {
        if (account() && googleReady(config)) api.push().catch(() => {});
      }, firstMs);
      first.unref?.();
      timer = setInterval(() => {
        if (account() && googleReady(config)) api.push().catch(() => {});
      }, everyMs);
      timer.unref?.();
      clearInterval(relayTimer);
      if (relayDeps) {
        relayTimer = setInterval(() => api.relay(), RELAY_EVERY_MS);
        relayTimer.unref?.();
      }
    },
    stop() {
      clearTimeout(first);
      clearInterval(timer);
      clearInterval(relayTimer);
      timer = null;
    }
  };
  return api;
}
