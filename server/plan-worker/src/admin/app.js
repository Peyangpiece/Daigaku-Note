// 管理者ページの画面（https://api.daigakunote.com/admin。docs/ADMIN.md）。
// ブラウザで動く。worker が文字列としてそのまま返す（モジュールではない）。
// 会員のメールアドレスやメモは、textContent で入れる（HTML として読ませない）
(() => {
  const $ = (sel) => document.querySelector(sel);
  /** 要素を作る：h('td', {class: 'n'}, '12') */
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs ?? {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }

  async function api(path, body) {
    const res = await fetch(`/admin/api${path}`, {
      method: body ? 'POST' : 'GET',
      headers: body ? {'Content-Type': 'application/json', 'X-Admin-Request': '1'} : {},
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `失敗しました（${res.status}）`);
    return data;
  }

  // ---- 表し方 ----
  const fmtNum = (n) => (n == null ? '—' : Number(n).toLocaleString('ja-JP'));
  const fmtYen = (n) => (n == null ? '—' : `¥${Math.round(Number(n)).toLocaleString('ja-JP')}`);
  const fmtPct = (n) => (n == null ? '—' : `${(Number(n) * 100).toFixed(1)}%`);
  function fmtBytes(n) {
    n = Number(n ?? 0);
    if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
    if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
    if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`;
    return `${n} B`;
  }
  function fmtDate(iso, withTime = false) {
    if (!iso) return '—';
    const d = new Date(iso);
    const opt = {timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit'};
    if (withTime) Object.assign(opt, {hour: '2-digit', minute: '2-digit'});
    return d.toLocaleString('ja-JP', opt);
  }
  const monthLabel = (m) => `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`;
  function diff(cur, prev, fmt = fmtNum) {
    if (cur == null || prev == null) return null;
    const d = Number(cur) - Number(prev);
    if (!d) return h('span', {class: 'muted'}, '前の月と同じ');
    return h('span', {class: d > 0 ? 'up' : 'down'}, `前の月より ${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`);
  }
  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.style.display = 'block';
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => (t.style.display = 'none'), 2600);
  }
  async function copy(text) {
    try {
      await navigator.clipboard.writeText(text);
      toast('写しました');
    } catch {
      toast('写せませんでした。選んで写してください');
    }
  }
  const errBox = (e) => h('p', {class: 'err'}, e?.message ?? String(e));
  const card = (k, v, d) =>
    h('div', {class: 'card'}, h('div', {class: 'k'}, k), h('div', {class: 'v'}, v), h('div', {class: 'd'}, d ?? ''));
  const chip = (text, cls = '') => h('span', {class: `chip ${cls}`}, text);
  function table(headers, rows) {
    return h(
      'div',
      {class: 'scroll'},
      h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            headers.map((x) => (typeof x === 'string' ? h('th', {}, x) : h('th', {class: x.cls}, x.t)))
          )
        ),
        h(
          'tbody',
          {},
          rows.length ? rows : h('tr', {}, h('td', {colspan: headers.length, class: 'muted'}, 'ありません'))
        )
      )
    );
  }
  function busy(btn, fn) {
    return async (...a) => {
      btn.disabled = true;
      try {
        await fn(...a);
      } catch (e) {
        alert(e.message);
      } finally {
        btn.disabled = false;
      }
    };
  }
  /** 中身を入れ替える（null・false は飛ばし、配列はならす） */
  const fill = (el, ...kids) => el.replaceChildren(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  const dlg = $('#dlg');
  function openDialog(...kids) {
    dlg.replaceChildren(
      ...kids.flat(Infinity).filter((x) => x != null && x !== false),
      h(
        'div',
        {class: 'row', style: 'justify-content:flex-end;margin-top:16px'},
        h('button', {class: 'b', onclick: () => dlg.close()}, '閉じる')
      )
    );
    if (!dlg.open) dlg.showModal();
  }

  // ---- 画面 ----
  const TABS = [
    ['dash', 'ダッシュボード'],
    ['members', '会員'],
    ['codes', '招待コード'],
    ['subs', 'サブスクリプション'],
    ['reports', '月次レポート'],
    ['audit', '操作の記録']
  ];
  const views = {};
  let current = null;
  function go(name) {
    current = name;
    location.hash = name;
    $('#tabs').replaceChildren(
      ...TABS.map(([k, label]) => h('button', {class: k === name ? 'on' : '', onclick: () => go(k)}, label))
    );
    const main = $('#main');
    fill(main, h('p', {class: 'muted'}, '読んでいます…'));
    views[name](main).catch((e) => fill(main, errBox(e)));
  }

  // ダッシュボード
  views.dash = async (main) => {
    const s = await api('/summary');
    const m = s.month;
    const p = s.prev ?? {};
    fill(
      main,
      h('h2', {}, `${monthLabel(m.month)}（今月・途中）`),
      h(
        'div',
        {class: 'cards'},
        card('会員', fmtNum(m.members), diff(m.members, p.members)),
        card('今月の新しい会員', fmtNum(m.newMembers), diff(m.newMembers, p.newMembers)),
        card('今月使った会員', fmtNum(m.activeMembers), diff(m.activeMembers, p.activeMembers)),
        card('有料版（同期のサーバー）', fmtNum(m.paidMembers), '招待コード・サブスクリプション'),
        card('同期のサーバーの量', fmtBytes(m.storage), `${fmtNum(m.files)} 個`),
        card(
          '使える招待コード',
          fmtNum(m.liveCodes),
          `今月の発行 ${fmtNum(m.codesIssued)}・使用 ${fmtNum(m.codesRedeemed)}`
        )
      ),
      h('p', {class: 'muted'}, '売上やサブスクリプションの数は「月次レポート」に出ます（Stripe から読みます）。'),
      h('h3', {}, '最近の操作'),
      auditTable(s.recent)
    );
  };

  // 会員
  const memberState = {q: '', filter: '', sort: 'seen', offset: 0};
  views.members = async (main) => {
    const qIn = h('input', {
      type: 'search',
      placeholder: 'メールアドレス・番号で探す',
      value: memberState.q,
      style: 'min-width:260px'
    });
    const fSel = h(
      'select',
      {},
      [
        ['', 'すべて'],
        ['paid', '有料版'],
        ['free', '無料版'],
        ['nomail', 'メール未登録'],
        ['deleted', '消したアカウント']
      ].map(([v, t]) => h('option', {value: v, selected: v === memberState.filter}, t))
    );
    const sSel = h(
      'select',
      {},
      [
        ['seen', '最後に使った順'],
        ['created', '作った順'],
        ['used', '量の多い順'],
        ['email', 'メールアドレス順']
      ].map(([v, t]) => h('option', {value: v, selected: v === memberState.sort}, t))
    );
    const list = h('div', {});
    const load = async () => {
      memberState.q = qIn.value;
      memberState.filter = fSel.value;
      memberState.sort = sSel.value;
      const qs = new URLSearchParams({...memberState, limit: 50});
      const r = await api(`/members?${qs}`);
      fill(
        list,
        h(
          'p',
          {class: 'muted'},
          `${fmtNum(r.total)} 人${r.total > 50 ? `（${memberState.offset + 1}〜${Math.min(memberState.offset + 50, r.total)}）` : ''}`
        ),
        table(
          ['メールアドレス', '作った日', '最後に使った日', {t: '量', cls: 'n'}, '有料版'],
          r.members.map((m) =>
            h(
              'tr',
              {class: 'click', onclick: () => showMember(m.acct)},
              h(
                'td',
                {},
                m.email ?? h('span', {class: 'muted'}, `（未登録）${m.acct.slice(0, 8)}…`),
                m.deleted ? [' ', chip('消した', 'bad')] : null
              ),
              h('td', {}, fmtDate(m.created)),
              h('td', {}, fmtDate(m.seen)),
              h('td', {class: 'n'}, fmtBytes(m.used)),
              h('td', {}, m.paid ? chip(`${fmtDate(m.planUntil)} まで`, 'good') : chip('無料版'))
            )
          )
        ),
        h(
          'div',
          {class: 'row', style: 'margin-top:12px'},
          h(
            'button',
            {
              class: 'b',
              disabled: memberState.offset === 0,
              onclick: () => ((memberState.offset = Math.max(0, memberState.offset - 50)), load())
            },
            '前へ'
          ),
          h(
            'button',
            {
              class: 'b',
              disabled: memberState.offset + 50 >= r.total,
              onclick: () => ((memberState.offset += 50), load())
            },
            '次へ'
          )
        )
      );
    };
    const search = () => {
      memberState.offset = 0;
      load().catch((e) => fill(list, errBox(e)));
    };
    qIn.addEventListener('keydown', (e) => e.key === 'Enter' && search());
    fSel.addEventListener('change', search);
    sSel.addEventListener('change', search);
    const adoptBtn = h(
      'button',
      {class: 'b', title: 'v0.36 のころに作られ、まだ台帳にないアカウントを、同期のサーバーの置き場から取り込みます'},
      '置き場から台帳に取り込む'
    );
    adoptBtn.addEventListener(
      'click',
      busy(adoptBtn, async () => {
        const r = await api('/members/adopt', {});
        toast(`${r.added} 件取り込みました`);
        await load();
      })
    );
    fill(
      main,
      h('h2', {}, '会員'),
      h(
        'div',
        {class: 'row'},
        qIn,
        h('button', {class: 'b', onclick: search}, '探す'),
        fSel,
        sSel,
        h('span', {style: 'flex:1'}),
        adoptBtn
      ),
      list
    );
    await load();
  };

  async function showMember(acct) {
    openDialog(h('p', {class: 'muted'}, '読んでいます…'));
    let r;
    try {
      r = await api(`/members/${acct}`);
    } catch (e) {
      openDialog(errBox(e));
      return;
    }
    const m = r.member;
    const i = r.info ?? {};
    const daysIn = h('input', {type: 'number', min: 1, max: 3660, value: 30, style: 'width:90px'});
    const untilIn = h('input', {type: 'date'});
    const memoIn = h('input', {type: 'text', placeholder: 'メモ（任意）', style: 'min-width:200px'});
    const grantBtn = h('button', {class: 'b primary'}, '有料版を付ける');
    grantBtn.addEventListener(
      'click',
      busy(grantBtn, async () => {
        const body = untilIn.value
          ? {until: untilIn.value, memo: memoIn.value}
          : {days: Number(daysIn.value), memo: memoIn.value};
        const g = await api(`/members/${acct}/grant`, body);
        toast(`${fmtDate(g.code.until)} まで有料版にしました`);
        showMember(acct);
      })
    );
    const act = (label, op, confirmText, cls = 'b') => {
      const b = h('button', {class: cls}, label);
      b.addEventListener(
        'click',
        busy(b, async () => {
          if (confirmText && !confirm(confirmText)) return;
          await api(`/members/${acct}/${op}`, {});
          toast('しました');
          showMember(acct);
        })
      );
      return b;
    };
    const delBtn = h('button', {class: 'b danger'}, 'アカウントを消す…');
    delBtn.addEventListener(
      'click',
      busy(delBtn, async () => {
        const want = m.email ?? m.acct;
        const typed = prompt(
          `このアカウントと、同期のサーバーに置いたものをすべて消します。元に戻せません。\n確かめるため、次を打ってください：\n${want}`
        );
        if (typed == null) return;
        await api(`/members/${acct}/delete`, {confirm: typed});
        toast('消しました');
        dlg.close();
        if (current === 'members') go('members');
      })
    );
    openDialog(
      h('h2', {}, m.email ?? '（メールアドレス未登録）'),
      h(
        'div',
        {class: 'grid2'},
        h('span', {class: 'muted'}, '番号'),
        h('span', {class: 'mono'}, m.acct),
        h('span', {class: 'muted'}, '作った日'),
        h('span', {}, fmtDate(m.created, true)),
        h('span', {class: 'muted'}, '最後に使った日'),
        h('span', {}, fmtDate(i.lastSeen ?? m.seen, true)),
        h('span', {class: 'muted'}, '同期のサーバー'),
        h(
          'span',
          {},
          i.error
            ? h('span', {class: 'err'}, i.error)
            : `${fmtBytes(i.used ?? m.used)}（${fmtNum(i.count ?? m.count)} 個）／ 置ける量 ${fmtBytes(i.quota)}`
        ),
        h('span', {class: 'muted'}, '有料版'),
        h('span', {}, (i.paid ?? m.paid) ? chip(`${fmtDate(i.until ?? m.planUntil)} まで`, 'good') : chip('無料版')),
        h('span', {class: 'muted'}, 'ログインしている端末'),
        h('span', {}, i.sessions == null ? '—' : `${i.sessions} 台`),
        h('span', {class: 'muted'}, '合言葉の間違い'),
        h('span', {}, i.lockedUntil ? chip(`${fmtDate(i.lockedUntil, true)} までロック`, 'bad') : `${i.fails ?? 0} 回`),
        m.deleted ? [h('span', {class: 'muted'}, '消した日'), h('span', {}, fmtDate(m.deleted, true))] : null
      ),
      m.deleted
        ? null
        : [
            h('h3', {}, '有料版を付ける（招待コードを発行して、このアカウントに付けます）'),
            h(
              'div',
              {class: 'row'},
              daysIn,
              '日',
              h('span', {class: 'muted'}, 'または'),
              untilIn,
              'まで',
              memoIn,
              grantBtn
            ),
            h(
              'p',
              {class: 'muted'},
              '同期のサーバーの量はすぐ 5 GB になります。アプリ（パソコン v0.37.0 から）は次に同期したときに受け取ります。'
            ),
            h('h3', {}, '操作'),
            h(
              'div',
              {class: 'row'},
              act(
                'すべての端末をログアウト',
                'logout',
                'このアカウントのすべての端末のログインを外します。よいですか？'
              ),
              act('ロックを外す', 'unlock'),
              delBtn
            )
          ],
      h('h3', {}, 'このアカウントの招待コード'),
      codesTable(r.codes, () => showMember(acct))
    );
  }

  // 招待コード
  const codeState = {q: '', state: '', offset: 0};
  function codeStatus(c) {
    if (c.revoked) return chip('止めた', 'bad');
    if (c.expired) return chip('期限切れ', 'warn');
    return chip('使える', 'good');
  }
  function codesTable(codes, reload) {
    return table(
      ['番号', 'メモ', '期限', {t: '使った数', cls: 'n'}, '状態', '発行', ''],
      codes.map((c) => {
        const rv = h('button', {class: 'b danger'}, '止める');
        rv.addEventListener(
          'click',
          busy(rv, async () => {
            if (
              !confirm(
                `番号 ${c.id} のコードを止めます。使っている人は、アプリが次に確かめたとき無料版に戻ります。よいですか？`
              )
            )
              return;
            const r = await api(`/codes/${c.id}/revoke`, {});
            toast(`止めました（使っていたアカウント ${r.accts.length}）`);
            reload();
          })
        );
        return h(
          'tr',
          {},
          h('td', {class: 'mono'}, String(c.id)),
          h(
            'td',
            {},
            c.memo || h('span', {class: 'muted'}, '—'),
            c.kind !== 'admin' ? [' ', chip('ほかで発行')] : null
          ),
          h('td', {}, fmtDate(c.until)),
          h(
            'td',
            {class: 'n'},
            h('a', {href: '#', onclick: (e) => (e.preventDefault(), showRedeemers(c.id))}, fmtNum(c.redeemed))
          ),
          h('td', {}, codeStatus(c)),
          h('td', {class: 'muted'}, fmtDate(c.created)),
          h(
            'td',
            {},
            c.code ? h('button', {class: 'b', onclick: () => copy(c.code)}, '写す') : null,
            ' ',
            c.revoked ? null : rv
          )
        );
      })
    );
  }
  async function showRedeemers(id) {
    const r = await api(`/codes/${id}`).catch((e) => ({error: e}));
    if (r.error) return openDialog(errBox(r.error));
    openDialog(
      h('h2', {}, `番号 ${id} を使ったアカウント`),
      r.code.code ? h('p', {class: 'mono'}, r.code.code) : null,
      table(
        ['メールアドレス', '使った日'],
        r.redeemers.map((x) =>
          h(
            'tr',
            {class: 'click', onclick: () => showMember(x.acct)},
            h('td', {}, x.email ?? `（未登録）${x.acct.slice(0, 8)}…`),
            h('td', {}, fmtDate(x.at, true))
          )
        )
      )
    );
  }
  views.codes = async (main) => {
    const daysIn = h('input', {type: 'number', min: 1, max: 3660, value: 30, style: 'width:90px'});
    const untilIn = h('input', {type: 'date'});
    const countIn = h('input', {type: 'number', min: 1, max: 100, value: 1, style: 'width:70px'});
    const memoIn = h('input', {type: 'text', placeholder: 'メモ（だれに渡すか など）', style: 'min-width:240px'});
    const out = h('div', {});
    const issueBtn = h('button', {class: 'b primary'}, '発行する');
    const list = h('div', {});
    const qIn = h('input', {type: 'search', placeholder: 'メモ・番号で探す', value: codeState.q});
    const stSel = h(
      'select',
      {},
      [
        ['', 'すべて'],
        ['live', '使える'],
        ['expired', '期限切れ'],
        ['revoked', '止めた']
      ].map(([v, t]) => h('option', {value: v, selected: v === codeState.state}, t))
    );
    const load = async () => {
      codeState.q = qIn.value;
      codeState.state = stSel.value;
      const r = await api(`/codes?${new URLSearchParams({...codeState, limit: 50})}`);
      fill(
        list,
        codesTable(r.codes, load),
        h(
          'div',
          {class: 'row', style: 'margin-top:12px'},
          h(
            'button',
            {
              class: 'b',
              disabled: codeState.offset === 0,
              onclick: () => ((codeState.offset = Math.max(0, codeState.offset - 50)), load())
            },
            '前へ'
          ),
          h(
            'button',
            {class: 'b', disabled: r.codes.length < 50, onclick: () => ((codeState.offset += 50), load())},
            '次へ'
          )
        )
      );
    };
    issueBtn.addEventListener(
      'click',
      busy(issueBtn, async () => {
        const body = {count: Number(countIn.value), memo: memoIn.value};
        if (untilIn.value) body.until = untilIn.value;
        else body.days = Number(daysIn.value);
        const r = await api('/codes', body);
        const all = r.codes.map((c) => c.code).join('\n');
        fill(
          out,
          h(
            'div',
            {class: 'panel'},
            h(
              'p',
              {},
              `${r.codes.length} 枚発行しました（${fmtDate(r.codes[0].until)} まで使えます。日本時間では翌日の 9 時まで）`
            ),
            h(
              'textarea',
              {readonly: true, rows: Math.min(r.codes.length, 8) + 1, style: 'width:100%', class: 'mono'},
              all
            ),
            h(
              'div',
              {class: 'row', style: 'margin-top:8px'},
              h('button', {class: 'b', onclick: () => copy(all)}, 'すべて写す')
            ),
            h(
              'p',
              {class: 'muted'},
              '入れる場所：アプリの 設定 → 情報 →「プラン」の招待コード（パソコン v0.37.0 から。それより前の版では入りません）'
            )
          )
        );
        codeState.offset = 0;
        await load();
      })
    );
    const revokeIn = h('input', {
      type: 'text',
      placeholder: 'PN1-…（開発者の Mac で作ったコードなど）',
      style: 'min-width:320px',
      class: 'mono'
    });
    const revokeBtn = h('button', {class: 'b danger'}, '止める');
    revokeBtn.addEventListener(
      'click',
      busy(revokeBtn, async () => {
        if (!revokeIn.value.trim()) return;
        if (!confirm('このコードを止めます。よいですか？')) return;
        const r = await api('/codes/revoke-text', {code: revokeIn.value});
        toast(`止めました（使っていたアカウント ${r.accts.length}）`);
        revokeIn.value = '';
        await load();
      })
    );
    qIn.addEventListener('keydown', (e) => e.key === 'Enter' && ((codeState.offset = 0), load()));
    stSel.addEventListener('change', () => ((codeState.offset = 0), load()));
    fill(
      main,
      h('h2', {}, '招待コード'),
      h(
        'div',
        {class: 'panel'},
        h('h3', {style: 'margin-top:0'}, '発行する'),
        h(
          'div',
          {class: 'row'},
          daysIn,
          '日',
          h('span', {class: 'muted'}, 'または'),
          untilIn,
          'まで ×',
          countIn,
          '枚',
          memoIn,
          issueBtn
        ),
        h(
          'p',
          {class: 'muted'},
          'コードは人に渡すと、渡された人も使えます。止めると、使っている人はアプリが次に確かめたとき（1 日に 1 度）無料版に戻ります。'
        )
      ),
      out,
      h(
        'div',
        {class: 'row'},
        qIn,
        h('button', {class: 'b', onclick: () => ((codeState.offset = 0), load())}, '探す'),
        stSel
      ),
      list,
      h(
        'div',
        {class: 'panel', style: 'margin-top:16px'},
        h('h3', {style: 'margin-top:0'}, 'ここで発行していないコードを止める'),
        h('div', {class: 'row'}, revokeIn, revokeBtn)
      )
    );
    await load();
  };

  // サブスクリプション
  views.subs = async (main) => {
    const stSel = h(
      'select',
      {},
      [
        ['all', 'すべて'],
        ['active', '有効'],
        ['past_due', '支払いの遅れ'],
        ['canceled', '解約済み']
      ].map(([v, t]) => h('option', {value: v}, t))
    );
    const list = h('div', {});
    let after = null;
    const STATUS = {
      active: ['有効', 'good'],
      trialing: ['お試し', 'good'],
      past_due: ['支払いの遅れ', 'warn'],
      unpaid: ['未払い', 'bad'],
      canceled: ['解約済み', ''],
      incomplete: ['未完了', 'warn'],
      incomplete_expired: ['未完了（期限切れ）', ''],
      paused: ['停止中', 'warn']
    };
    const load = async (append = false) => {
      const qs = new URLSearchParams({status: stSel.value});
      if (append && after) qs.set('after', after);
      const r = await api(`/subs?${qs}`);
      after = r.subs.at(-1)?.id ?? null;
      const rows = r.subs.map((s) => {
        const [label, cls] = STATUS[s.status] ?? [s.status, ''];
        const dash = `https://dashboard.stripe.com/${s.livemode ? '' : 'test/'}subscriptions/${s.id}`;
        return h(
          'tr',
          {},
          h(
            'td',
            {},
            s.email ?? '—',
            s.member
              ? [' ', h('a', {href: '#', onclick: (e) => (e.preventDefault(), showMember(s.member))}, '会員')]
              : null
          ),
          h(
            'td',
            {},
            chip(label, cls),
            s.cancelAtPeriodEnd ? [' ', chip('期間の終わりで解約', 'warn')] : null,
            s.livemode ? null : [' ', chip('テスト')]
          ),
          h('td', {}, fmtDate(s.created)),
          h('td', {}, s.endedAt ? `終了 ${fmtDate(s.endedAt)}` : fmtDate(s.periodEnd)),
          h('td', {class: 'n'}, s.amount == null ? '—' : fmtYen(s.amount)),
          h('td', {}, h('a', {href: dash, target: '_blank', rel: 'noopener noreferrer'}, 'Stripe で開く'))
        );
      });
      const tbl = table(['メールアドレス', '状態', '始めた日', '次の更新', {t: '月額', cls: 'n'}, ''], rows);
      if (append) list.querySelector('tbody').append(...rows);
      else fill(list, tbl);
      more.style.display = r.hasMore ? '' : 'none';
    };
    const more = h('button', {class: 'b', style: 'margin-top:12px;display:none'}, 'もっと見る');
    more.addEventListener(
      'click',
      busy(more, () => load(true))
    );
    stSel.addEventListener('change', () => load().catch((e) => fill(list, errBox(e))));
    fill(
      main,
      h('h2', {}, 'サブスクリプション'),
      h(
        'div',
        {class: 'row'},
        stSel,
        h('span', {class: 'muted'}, '返金・カードの変更・解約の取り消しは、Stripe の画面でします。')
      ),
      list,
      more
    );
    await load();
  };

  // 月次レポート
  const REPORT_ROWS = [
    [
      '会員',
      [
        ['会員（月末）', (r) => r.members, fmtNum],
        ['新しい会員', (r) => r.newMembers, fmtNum],
        ['消したアカウント', (r) => r.deletedMembers, fmtNum],
        ['その月に使った会員', (r) => r.activeMembers, fmtNum],
        ['有料版（同期のサーバー）', (r) => r.paidMembers, fmtNum]
      ]
    ],
    [
      '売上（Stripe）',
      [
        ['売上', (r) => r.stripe?.gross, fmtYen],
        ['返金', (r) => r.stripe?.refunded, fmtYen],
        ['Stripe の手数料', (r) => r.stripe?.fees, fmtYen],
        ['差し引き', (r) => r.stripe?.net, fmtYen],
        ['支払われた請求', (r) => r.stripe?.invoices, fmtNum],
        ['MRR（月の定期収入）', (r) => r.stripe?.mrr, fmtYen]
      ]
    ],
    [
      'サブスクリプション（Stripe）',
      [
        ['月初', (r) => r.stripe?.subsAtStart, fmtNum],
        ['月末', (r) => r.stripe?.subsAtEnd, fmtNum],
        ['新しい契約', (r) => r.stripe?.newSubs, fmtNum],
        ['終わった契約', (r) => r.stripe?.endedSubs, fmtNum],
        ['解約率', (r) => r.stripe?.churn, fmtPct],
        ['解約の予約（月末）', (r) => r.stripe?.cancelScheduled, fmtNum]
      ]
    ],
    [
      '招待コード',
      [
        ['発行', (r) => r.codesIssued, fmtNum],
        ['初めて使われた', (r) => r.codesRedeemed, fmtNum],
        ['止めた', (r) => r.codesRevoked, fmtNum],
        ['使える（月末）', (r) => r.liveCodes, fmtNum]
      ]
    ],
    [
      '同期のサーバー',
      [
        ['置いている量', (r) => r.storage, fmtBytes],
        ['置いている数', (r) => r.files, fmtNum]
      ]
    ]
  ];
  function csv(reports) {
    const cols = [['月', (r) => r.month], ...REPORT_ROWS.flatMap(([, rows]) => rows.map(([k, f]) => [k, f]))];
    const esc = (v) => (v == null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    return (
      '﻿' +
      [cols.map(([k]) => esc(k)).join(','), ...reports.map((r) => cols.map(([, f]) => esc(f(r))).join(','))].join(
        '\r\n'
      )
    );
  }
  views.reports = async (main) => {
    const r = await api('/reports');
    const months = new Set([r.month, ...r.reports.map((x) => x.month)]);
    // 前の 12 か月も選べるように（保存していなければ、その場で数える）
    let m = r.month;
    for (let i = 0; i < 12; i++) {
      const [y, mo] = m.split('-').map(Number);
      m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, '0')}`;
      months.add(m);
    }
    const sorted = [...months].sort().reverse();
    const sel = h(
      'select',
      {},
      sorted.map((x) =>
        h(
          'option',
          {value: x},
          `${monthLabel(x)}${x === r.month ? '（今月）' : r.reports.some((y) => y.month === x) ? '' : '（未保存）'}`
        )
      )
    );
    const body = h('div', {});
    const buildBtn = h('button', {class: 'b'}, '数え直して保存');
    const show = async () => {
      fill(body, h('p', {class: 'muted'}, '数えています…'));
      const month = sel.value;
      const [cur, prev] = await Promise.all([
        api(`/reports/${month}`),
        api(`/reports/${sorted[sorted.indexOf(month) + 1] ?? month}`).catch(() => null)
      ]);
      buildBtn.disabled = !!cur.partial;
      fill(
        body,
        cur.partial
          ? h('p', {class: 'muted'}, '今月は途中の数です（保存しません）。')
          : h(
              'p',
              {class: 'muted'},
              cur.saved ? `保存した日時：${fmtDate(cur.saved, true)}` : 'まだ保存していません（その場で数えました）。'
            ),
        cur.stripe?.error ? h('p', {class: 'err'}, cur.stripe.error) : null,
        ...REPORT_ROWS.map(([title, rows]) =>
          h(
            'div',
            {class: 'panel'},
            h('h3', {style: 'margin-top:0'}, title),
            table(
              ['', {t: monthLabel(month), cls: 'n'}, {t: '前の月', cls: 'n'}, {t: '差', cls: 'n'}],
              rows.map(([k, f, fmt]) => {
                const a = f(cur);
                const b = prev && prev !== cur ? f(prev) : null;
                const d = a != null && b != null ? Number(a) - Number(b) : null;
                return h(
                  'tr',
                  {},
                  h('td', {}, k),
                  h('td', {class: 'n'}, fmt(a)),
                  h('td', {class: 'n muted'}, fmt(b)),
                  h(
                    'td',
                    {class: `n ${d > 0 ? 'up' : d < 0 ? 'down' : 'muted'}`},
                    d == null ? '—' : d === 0 ? '±0' : `${d > 0 ? '+' : '−'}${fmt(Math.abs(d))}`
                  )
                );
              })
            )
          )
        ),
        h(
          'p',
          {class: 'muted'},
          '会員の数は日本時間の月で数えます。「有料版」「置いている量」「使える（月末）」は月末の数です（月が終わって 3 日より後に初めて数えた月は「—」）。売上は Stripe の請求（支払い済み）の合計で、手数料は Stripe の残高の記録から読みます。'
        )
      );
    };
    buildBtn.addEventListener(
      'click',
      busy(buildBtn, async () => {
        await api(`/reports/${sel.value}/build`, {});
        toast('保存しました');
        await show();
      })
    );
    const csvBtn = h('button', {class: 'b'}, '保存したレポートを CSV で書き出す');
    csvBtn.addEventListener('click', async () => {
      const all = (await api('/reports')).reports;
      const blob = new Blob([csv(all.sort((a, b) => a.month.localeCompare(b.month)))], {type: 'text/csv'});
      const a = h('a', {href: URL.createObjectURL(blob), download: `daigaku-note-monthly-${r.month}.csv`});
      document.body.append(a);
      a.click();
      a.remove();
    });
    sel.addEventListener('change', () => show().catch((e) => fill(body, errBox(e))));
    fill(
      main,
      h('h2', {}, '月次レポート'),
      h('div', {class: 'row'}, sel, buildBtn, csvBtn),
      h('p', {class: 'muted'}, '毎月 1 日の 0 時 10 分（日本時間）に、前の月のレポートを自動で作って保存します。'),
      body
    );
    await show();
  };

  // 操作の記録
  const ACTIONS = {
    'code.issue': '招待コードを発行',
    'code.revoke': '招待コードを止めた',
    'member.grant': '有料版を付けた',
    'member.logout': 'すべての端末をログアウト',
    'member.unlock': 'ロックを外した',
    'member.delete': 'アカウントを消した',
    'member.adopt': '置き場から台帳に取り込んだ',
    'report.build': 'レポートを保存'
  };
  function auditTable(rows) {
    return table(
      ['日時', 'だれが', '何を', '対象', '詳しく'],
      rows.map((a) =>
        h(
          'tr',
          {},
          h('td', {}, fmtDate(a.at, true)),
          h('td', {}, a.admin ?? '—'),
          h('td', {}, ACTIONS[a.action] ?? a.action),
          h(
            'td',
            {class: 'mono'},
            /^[0-9a-f]{32}$/.test(a.target)
              ? h(
                  'a',
                  {href: '#', onclick: (e) => (e.preventDefault(), showMember(a.target))},
                  `${a.target.slice(0, 8)}…`
                )
              : a.target.length > 40
                ? `${a.target.slice(0, 40)}…`
                : a.target
          ),
          h('td', {class: 'muted mono'}, a.detail ?? '')
        )
      )
    );
  }
  views.audit = async (main) => {
    let before = null;
    const holder = h('div', {});
    const more = h('button', {class: 'b', style: 'margin-top:12px'}, 'もっと見る');
    const load = async () => {
      const r = await api(`/audit${before ? `?before=${before}` : ''}`);
      if (!before) fill(holder, auditTable(r.audit));
      else if (r.audit.length)
        holder.querySelector('tbody').append(...auditTable(r.audit).querySelectorAll('tbody tr'));
      before = r.audit.at(-1)?.seq ?? before;
      more.style.display = r.audit.length < 100 ? 'none' : '';
    };
    more.addEventListener('click', busy(more, load));
    fill(main, h('h2', {}, '操作の記録'), holder, more);
    await load();
  };

  // はじめ
  api('/me')
    .then((me) => ($('#who').textContent = me.email))
    .catch(() => {});
  const start = location.hash.slice(1);
  go(views[start] ? start : 'dash');
})();
