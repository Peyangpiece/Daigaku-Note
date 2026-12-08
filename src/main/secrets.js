// 秘密の保管（DESIGN-M0 §7）。Electron の safeStorage で暗号化し、userData/secrets.json に置く。
// Mac の safeStorage の鍵はキーチェーンの「<アプリ名> Safe Storage」にあり、読めるのは許可したアプリの署名だけ。
// v0.18.0 でアプリ名を「大学ノート」から「パレットノート」に変えたので、前の版で保存したログインは Mac では読めなくなる（もう一度ログインする）。
// 署名が変わった版やキーチェーンの確認で「拒否」したときは復号できない。そのときも暗号文は消さない（許可すれば読める）
import {readFileSync, writeFileSync, mkdirSync, renameSync, copyFileSync} from 'node:fs';
import path from 'node:path';

export function createSecrets(file, log, safeStorageImpl = null) {
  const ss = safeStorageImpl ?? (async () => (await import('electron')).safeStorage);
  let broken = false; // 読めない（壊れた）ファイル：書き直す前に写しを残す
  const load = () => {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      return {}; // まだない
    }
    try {
      return JSON.parse(text);
    } catch {
      // 前は空として扱い、次に書いたときにほかの秘密（ログイン・ドライブの鍵）ごと消していた（v0.32.9）
      if (!broken) log?.warn?.('秘密のファイルを読めません。写しを残して作り直します');
      broken = true;
      return {};
    }
  };
  // 書き終えてから入れ替える：書いている途中で落ちても、前のファイルが残る（v0.32.9）
  const save = (all) => {
    mkdirSync(path.dirname(file), {recursive: true});
    if (broken) {
      try {
        copyFileSync(file, `${file}.broken`);
      } catch {
        // 写しを残せなくても続ける
      }
      broken = false;
    }
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, JSON.stringify(all), {mode: 0o600});
    renameSync(tmp, file);
  };
  const storage = async () => (typeof ss === 'function' ? ss() : ss);
  const locked = new Set(); // 保存してあるのに復号できなかった鍵
  return {
    async available() {
      const s = await storage();
      return s.isEncryptionAvailable();
    },
    async get(key) {
      const all = load();
      if (!all[key]) return null;
      try {
        const s = await storage();
        const value = JSON.parse(s.decryptString(Buffer.from(all[key], 'base64')));
        locked.delete(key);
        return value;
      } catch {
        locked.add(key);
        log?.warn?.(`秘密を復号できません: ${key}`);
        return null;
      }
    },
    async set(key, value) {
      const s = await storage();
      if (!s.isEncryptionAvailable()) throw new Error('この環境では秘密を保存できません');
      const all = load();
      all[key] = s.encryptString(JSON.stringify(value)).toString('base64');
      save(all);
      locked.delete(key);
    },
    async remove(key) {
      const all = load();
      delete all[key];
      save(all);
      locked.delete(key);
    },
    async removeByPrefix(prefix) {
      const all = load();
      for (const k of Object.keys(all)) if (k.startsWith(prefix)) delete all[k];
      save(all);
      for (const k of [...locked]) if (k.startsWith(prefix)) locked.delete(k);
    },
    /** 保存してあるのに復号できなかったか（prefix で始まる鍵のどれか。get を試したあとで分かる） */
    isLocked(prefix) {
      return [...locked].some((k) => k.startsWith(prefix));
    },
    keys() {
      return Object.keys(load());
    }
  };
}
