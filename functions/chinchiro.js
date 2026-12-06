// functions/chinchiro.js — UPチンチロ(28_UpChinchiro)のサーバー側(2026-12-05)
//
// 遊び方: あなた＋CPU3人(シュバルン・アッシャ・クラバー)の4人卓。親は1局ごとに回り、親が一周(4局)で1回。
// 決まり: ションベンは目なし扱い(3投まで)／親が役を出しても子は全員振る／同じ強さは引き分け／
//         倍率は 勝った役×(負けた側がヒフミなら2) で最大10倍／持ちUPが0になったらその局で退場。
// 卓: 10UP卓(入場ライン100・入場料5)、100UP卓(入場ライン1,000・入場料50)。
// 途中退出: 「退出」を押す→残りはサーバーが自動で振る(ションベンなし)＋ペナルティ レート×3。
//           閉じたまま1時間たったら同じ扱い(1時間ごとの chinchiroSweep)。
// ランキング: 勝ち負けの合計(入場料は入れない。ペナルティは入れる)。累計と今月。トップ5は4時間ごと(chinchiroRanking)。
//
// 本人の確かめ方: AccountCenter のログイン(req.auth.uid)→ accountLinks/{uid}.omikujiUserId(オークションと同じ)。
// 出目のずる防止: サイコロの転がり方はすべてここで計算する(chinchiroEngine.mjs)。画面は方向と勢いだけ送る。
//
// 読み書きを減らす作り: 途中経過(st)は署名付きの「札」(token)にして画面に預ける。振るたびに読み直さず、
// 札の署名を確かめ、前回の書き込み時刻が同じ時だけ書き込む(lastUpdateTime の条件付き更新)。
// これで、古い札を送り直してやり直す・二重に送る、はできない。途中から再開する時だけ読み直す。
// 読み書き(1回=親一周): 開始 読み4(ログイン・管理者の確認・ユーザー・途中のゲーム)・書き3、振るたびに 書き1、
//                       終わり 書き3〜4(ユーザー・UP取得履歴・ゲームの片付け)。
//
// 試しの期間: CHINCHIRO_PUBLIC が false の間は、管理者(sharedUserRoles の role=admin)だけが遊べる。

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');
const crypto = require('crypto');

const CHINCHIRO_PUBLIC = true;   // 2026-12-06 公開
const REGION = 'asia-northeast1';
// 入場料は 2026-12-06 になし(0)にした。0の時は持ちUPの書き込みと入場料の記録をしない
const TABLES = { 10: { rate: 10, line: 100, fee: 0 }, 100: { rate: 100, line: 1000, fee: 0 } };
// カスタムレート(2026-12-06): UP交換所で解放(omikujiUsers.sitePerks.chinchiro.customRate=true)した人だけ、200〜500(100刻み)。
// 入場ラインはレート×10。はじめてのボーナス・排出率アップは効かない
const CUSTOM_RATES = [200, 300, 400, 500];
function tableFor(rate, user) {
  if (TABLES[rate]) return TABLES[rate];
  if (CUSTOM_RATES.includes(rate) && user.sitePerks?.chinchiro?.customRate === true) return { rate, line: rate * 10, fee: 0, custom: true };
  return null;
}
const PENALTY_X = 3;
const ABANDON_MS = 60 * 60 * 1000;
// はじめてのボーナス(2026-12-06): 最初の3回(12局)は、あなたの振りを2回ためして良いほうの役を採用する。
// 画面には絶対に出さない(ユーザーの指示)。publicState にも入れない
const BOOST_GAMES = 3;
// 計算の力: 2GiB にすると CPU が1つ分になり、512MiB(CPU 1/3)より約3倍速い。2026-12-05〜1週間ためして様子を見る(費用は無料の範囲の見込み)
const CALL_MEMORY = '2GiB';
const GAMES = 'chinchiroGames';
const META = 'chinchiroMeta';
// 席の向き(どんぶりから見た席の方向)の既定。画面から送られた向きがおかしい時に使う。0=あなた(手前) 1=右 2=奥 3=左
const DEFAULT_DIRS = [{ x: 0, z: 1 }, { x: 1, z: 0 }, { x: 0, z: -1 }, { x: -1, z: 0 }];

async function engine() { return import('./chinchiroEngine.mjs'); }
const db = () => admin.firestore();
const FV = admin.firestore.FieldValue;

// 日本時間の「今月」(例 2026-12)
function monthKeyOf(ms = Date.now()) {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// ===== 札(途中経過)の署名 =====
let secretCache = null;
async function secret() {
  if (secretCache) return secretCache;
  const ref = db().collection(META).doc('secret');
  const snap = await ref.get();
  if (snap.exists && snap.data().key) { secretCache = snap.data().key; return secretCache; }
  const key = crypto.randomBytes(32).toString('hex');
  await ref.set({ key, createdAt: FV.serverTimestamp() });
  secretCache = key;
  return key;
}
async function makeToken(st, writeTime) {
  const body = Buffer.from(JSON.stringify({ st, ut: [writeTime.seconds, writeTime.nanoseconds] })).toString('base64url');
  const sig = crypto.createHmac('sha256', await secret()).update(body).digest('base64url');
  return body + '.' + sig;
}
async function readToken(token) {
  if (typeof token !== 'string' || token.length > 200000) throw new HttpsError('invalid-argument', 'bad token');
  const [body, sig] = token.split('.');
  const want = crypto.createHmac('sha256', await secret()).update(body || '').digest('base64url');
  if (!sig || sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) {
    throw new HttpsError('permission-denied', 'bad token');
  }
  const { st, ut } = JSON.parse(Buffer.from(body, 'base64url').toString());
  return { st, ut: new admin.firestore.Timestamp(ut[0], ut[1]) };
}

// ===== 本人 =====
async function whoAmI(req) {
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'login required');
  const link = await db().collection('accountLinks').doc(uid).get();
  const oid = link.exists ? link.data().omikujiUserId : null;
  if (!oid) throw new HttpsError('failed-precondition', 'no omikuji link');
  return { uid, oid };
}
// 試し期間に、管理者でなくても遊べるアカウント(スマホ確認用の ahahato。2026-12-06)
const CHINCHIRO_TESTERS = [];   // 2026-12-06 公開したので空に
async function assertAllowed(oid) {
  if (CHINCHIRO_PUBLIC || CHINCHIRO_TESTERS.includes(oid)) return;
  const r = await db().collection('sharedUserRoles').doc(oid).get();
  if (!(r.exists && r.data().role === 'admin')) throw new HttpsError('permission-denied', 'not open yet');
}

// ===== 進行 =====
// st: 途中経過。res は今の局の各席の役(まだなら null)。net は各席のこの回の勝ち負け(UP)。balance はあなたの持ちUP(入場料を引いた後)
function newState(E, { gameId, uid, oid, table, startUp, seatDirs, monthKey, rnd, boost = false }) {
  return {
    v: E.ENGINE_VERSION, gameId, uid, oid, rate: table.rate, fee: table.fee, startUp, balance: startUp - table.fee,
    seatDirs, monthKey, oyaStart: Math.floor(rnd() * 4), k: 0, n: 0, tries: 0, res: [null, null, null, null],
    net: [0, 0, 0, 0], rounds: [], busted: false, done: false, startedAt: Date.now(), boost: !!boost,
  };
}
const handPublic = (h) => (h ? { label: h.label, kind: h.kind, rank: h.rank, mult: h.mult } : null);

// プレイヤーの振りの入力を安全な値にする
function cleanInput(E, inp) {
  const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const lim = E.FENCE - 0.6;
  const hx = Math.max(-lim, Math.min(lim, num(inp?.hx))), hz = Math.max(-lim, Math.min(lim, num(inp?.hz)));
  let sx = num(inp?.sx, 1), sz = num(inp?.sz, 0), sl = Math.hypot(sx, sz) || 1; sx /= sl; sz /= sl;
  let dx = num(inp?.dx, 0), dz = num(inp?.dz, -1), dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
  // 2026-12-06: 人の振りはCPUよりこぼれやすく不利だった(勢い0.5超で急にこぼれる)。
  // 0.45 を超えた分は効き目を0.35倍にして、黄色の範囲ではほぼこぼれず、真っ赤まで引いた時だけこぼれやすくする
  const raw = Math.max(0, Math.min(1, num(inp?.power, 0.4)));
  const power = raw <= 0.45 ? raw : 0.45 + (raw - 0.45) * 0.35;
  return { hand: { x: hx, z: hz, sx, sz }, dir: { x: dx, z: dz }, power };
}

// 次にあなたが振る番になるか、ゲームが終わるまで進める。auto=true なら、あなたの番も自動で振る(ションベンなし)
function advance(E, st, input, auto, rnd) {
  const ev = [];
  while (!st.done) {
    const oya = (st.oyaStart + st.k) % 4;
    // 局の始めに1回だけ「親」の知らせ。あなたが親の時は、知らせのあとに振りを待つので、振った後の呼び出しで2回目を出さない(2026-12-05)
    if (st.oyaShownK !== st.k) { st.oyaShownK = st.k; ev.push({ t: 'oya', k: st.k, seat: oya }); }
    const seat = (oya + st.n) % 4;
    let sim;
    if (seat === 0 && !auto) {
      if (!input) return ev;   // あなたの番: 画面からの振りを待つ(オートモードでも、1回ごとに画面から呼んでもらう)
      const given = input; input = null;
      if (st.autoPlay) {   // オートモード(UP交換所): あなたの代わりにCPUと同じ振り(こぼれあり)
        const a = E.autoThrow(st.seatDirs[0], rnd, { allowSpill: true });
        sim = E.simulate(a.hand, a.dir, a.power, rnd);
        if (st.boost) sim = boostPick(E, st, sim, a, rnd);
      } else {
        const inp = cleanInput(E, given);
        sim = E.simulate(inp.hand, inp.dir, inp.power, rnd);
        if (st.boost) sim = boostPick(E, st, sim, inp, rnd);
      }
    } else {
      const a = E.autoThrow(st.seatDirs[seat], rnd, { allowSpill: seat !== 0 });   // 退出・放置の自動は、あなたの席はこぼさない
      sim = E.simulate(a.hand, a.dir, a.power, rnd, seat === 0);
    }
    st.tries += 1;
    const h = E.judge(sim.faces, sim.out.some(Boolean));
    ev.push({ t: 'throw', k: st.k, seat, try: st.tries, sim, hand: handPublic(h), done: h.done || st.tries >= 3 });
    if (h.done || st.tries >= 3) {
      st.res[seat] = h; st.n += 1; st.tries = 0;
    }
    if (st.n === 4) ev.push(settleRound(E, st, oya));
  }
  return ev;
}

// はじめてのボーナス: 同じ振りを少しだけずらしてもう1回ためし、役が強いほう(こぼれは弱い扱い)を採用する。
// 見た目は採用したほうの転がり方をそのまま出すので、なぞった向き・勢いとほぼ同じに見える
function boostPick(E, st, sim, inp, rnd) {
  const ang = (rnd() - 0.5) * 0.12, c = Math.cos(ang), s = Math.sin(ang);
  const dir = { x: inp.dir.x * c - inp.dir.z * s, z: inp.dir.x * s + inp.dir.z * c };
  const power = Math.max(0, Math.min(1, inp.power + (rnd() - 0.5) * 0.06));
  const alt = E.simulate(inp.hand, dir, power, rnd);
  const score = (x) => E.judge(x.faces, x.out.some(Boolean)).rank;
  return score(alt) > score(sim) ? alt : sim;
}

// 局の精算: 子それぞれと親。あなたの持ちUPが足りなければ、払える分だけ払って退場
function settleRound(E, st, oya) {
  const transfers = [];
  for (let i = 1; i < 4; i++) {
    const c = (oya + i) % 4;
    let m = E.settle(st.res[c], st.res[oya]) * st.rate;   // 子から見た額
    if (c === 0 && m < 0 && -m > st.balance) { m = -st.balance; st.busted = true; }
    if (oya === 0 && m > 0 && m > st.balance) { m = st.balance; st.busted = true; }
    if (c === 0) st.balance += m;
    if (oya === 0) st.balance -= m;
    st.net[c] += m; st.net[oya] -= m;
    if (m > 0) transfers.push({ from: oya, to: c, amount: m });
    else if (m < 0) transfers.push({ from: c, to: oya, amount: -m });
  }
  const round = { k: st.k, oya, res: st.res.map(handPublic), transfers };
  st.rounds.push({ k: st.k, oya, res: st.res.map((h) => h && h.label) });
  st.k += 1; st.n = 0; st.tries = 0; st.res = [null, null, null, null];
  if (st.k >= 4 || st.busted || st.balance <= 0) st.done = true;
  return { t: 'settle', ...round, net: [...st.net], balance: st.balance, done: st.done, busted: st.busted };
}

// 画面に渡す今の状態(札とは別に、表示に使う分だけ)
function publicState(st) {
  const oya = (st.oyaStart + Math.min(st.k, 3)) % 4;
  return {
    gameId: st.gameId, rate: st.rate, fee: st.fee, k: st.k, oya, n: st.n, tries: st.tries, auto: !!st.autoPlay,
    res: st.res.map(handPublic), net: st.net, balance: st.balance, startUp: st.startUp, done: st.done, busted: st.busted,
  };
}

// ゲームを終わらせる書き込み: 持ちUP・勝ち負けの記録・UP取得履歴・ゲームの片付け(1つのまとめ書き)
function finalizeBatch(batch, st, gameRef, ut, penalty) {
  const userRef = db().collection('omikujiUsers').doc(st.oid);
  const delta = st.net[0] - penalty;               // 入場料は開始時に引き済み
  const rankNet = st.net[0] - penalty;             // ランキングの勝ち負け(入場料は入れない。ペナルティは入れる)
  const mk = monthKeyOf();
  const upd = {
    ukoPoints: FV.increment(delta),
    'chinchiro.net': FV.increment(rankNet),
    'chinchiro.games': FV.increment(1),
    // 卓ごとの回数(はじめてのボーナスを10UP卓・100UP卓で別々に3試合ずつ数える。2026-12-06)
    ...(st.rate === 10 || st.rate === 100 ? { [`chinchiro.games${st.rate}`]: FV.increment(1) } : {}),
    'chinchiro.lastPlayedAt': FV.serverTimestamp(),
  };
  if (st.monthKey === mk) upd['chinchiro.monthNet'] = FV.increment(rankNet);
  else { upd['chinchiro.monthNet'] = rankNet; upd['chinchiro.monthKey'] = mk; }
  batch.update(userRef, upd);
  batch.set(db().collection('ukoPointsLog').doc(), {
    userId: st.oid, amount: st.net[0], type: 'chinchiroResult',
    meta: { rate: st.rate, rounds: st.rounds.length, busted: st.busted, gameId: st.gameId }, createdAt: FV.serverTimestamp(),
  });
  if (penalty > 0) {
    batch.set(db().collection('ukoPointsLog').doc(), {
      userId: st.oid, amount: -penalty, type: 'chinchiroPenalty', meta: { rate: st.rate, gameId: st.gameId }, createdAt: FV.serverTimestamp(),
    });
  }
  if (ut) batch.delete(gameRef, { lastUpdateTime: ut }); else batch.delete(gameRef);
  return { delta, rankNet };
}

// 途中のゲームを、残りを自動で振って終わらせる(退出・放置)。ペナルティ レート×3(持ちUPを超えない)
function autoFinish(E, st, rnd) {
  const ev = advance(E, st, null, true, rnd);
  const penalty = Math.max(0, Math.min(st.rate * PENALTY_X, st.balance));
  st.balance -= penalty;
  return { ev, penalty };
}

// ===== 窓口 =====
// 開始(または途中から再開)。data: { rate: 10|100, seatDirs: [{x,z}×4] }
// data.resumeOnly: true なら、途中のゲームがあれば続きを返し、なければ { none: true }(ページを開いた時に使う。読み2)
exports.chinchiroStart = onCall({ region: REGION, timeoutSeconds: 60, memory: CALL_MEMORY }, async (req) => {
  const E = await engine();
  const { uid, oid } = await whoAmI(req);
  const gameRef = db().collection(GAMES).doc(oid);
  if (req.data?.resumeOnly) {
    const g = await gameRef.get();
    if (g.exists && Date.now() - g.updateTime.toMillis() < ABANDON_MS && g.data().st.uid === uid) {
      const st = g.data().st;
      return { resume: true, state: publicState(st), token: await makeToken(st, g.updateTime), events: [] };
    }
    return { none: true };
  }
  await assertAllowed(oid);
  const userRef = db().collection('omikujiUsers').doc(oid);
  const [gSnap, uSnap] = await db().getAll(gameRef, userRef);
  const user = uSnap.exists ? uSnap.data() : {};
  // 途中のゲームがある: 1時間以内なら続きから。過ぎていれば、退出と同じ扱いで終わらせてから始める
  if (gSnap.exists) {
    const st = gSnap.data().st;
    if (Date.now() - gSnap.updateTime.toMillis() < ABANDON_MS && st.uid === uid) {
      return { resume: true, state: publicState(st), token: await makeToken(st, gSnap.updateTime), events: [] };
    }
    const { penalty } = autoFinish(E, st, Math.random);
    const b = db().batch();
    finalizeBatch(b, st, gameRef, gSnap.updateTime, penalty);
    await b.commit();
    user.ukoPoints = (user.ukoPoints || 0) + st.net[0] - penalty;
  }
  const table = tableFor(Number(req.data?.rate), user);
  if (!table) throw new HttpsError('invalid-argument', 'bad rate');
  const up = Number(user.ukoPoints) || 0;
  if (up < table.line) throw new HttpsError('failed-precondition', 'not enough UP', { need: table.line - up });
  const dirs = Array.isArray(req.data?.seatDirs) && req.data.seatDirs.length === 4
    ? req.data.seatDirs.map((d, i) => { const x = Number(d?.x), z = Number(d?.z), l = Math.hypot(x, z); return l > 0.1 ? { x: x / l, z: z / l } : DEFAULT_DIRS[i]; })
    : DEFAULT_DIRS;
  // UP交換所の品(sitePerks.chinchiro): オートモードの残り試合・排出率アップの残り試合(10UP卓/100UP卓)
  const perks = user.sitePerks?.chinchiro || {};
  const wantAuto = req.data?.auto === true;
  if (wantAuto && !((Number(perks.autoGames) || 0) > 0)) throw new HttpsError('failed-precondition', 'no auto games');
  // はじめてのボーナス(画面には出さない): 10UP卓・100UP卓それぞれ最初の3試合(chinchiro.games10 / games100)
  const beginner = !table.custom && (Number(user.chinchiro?.[`games${table.rate}`]) || 0) < BOOST_GAMES;
  const boostKey = table.rate === 10 ? 'boost10' : table.rate === 100 ? 'boost100' : null;
  const bought = !beginner && !!boostKey && (Number(perks[boostKey]) || 0) > 0;           // 買った排出率アップ(はじめての間は減らさない)
  const st = newState(E, { gameId: 'cc_' + crypto.randomBytes(8).toString('hex'), uid, oid, table, startUp: up, seatDirs: dirs, monthKey: user.chinchiro?.monthKey || null, rnd: Math.random,
    boost: beginner || bought });
  if (wantAuto) st.autoPlay = true;
  const batch = db().batch();
  const perkUpd = {};
  if (bought) perkUpd[`sitePerks.chinchiro.${boostKey}`] = FV.increment(-1);
  if (wantAuto) perkUpd['sitePerks.chinchiro.autoGames'] = FV.increment(-1);
  const events = advance(E, st, null, false, Math.random);   // あなたの番の前のCPUの振り
  batch.create(gameRef, { st, oid, updatedAt: FV.serverTimestamp() });
  if (Object.keys(perkUpd).length) batch.update(userRef, perkUpd);
  if (table.fee > 0) {
    batch.update(userRef, { ukoPoints: FV.increment(-table.fee) });
    batch.set(db().collection('ukoPointsLog').doc(), {
      userId: oid, amount: -table.fee, type: 'chinchiroFee', meta: { rate: table.rate, gameId: st.gameId }, createdAt: FV.serverTimestamp(),
    });
  }
  const results = await batch.commit();
  return { resume: false, state: publicState(st), token: await makeToken(st, results[0].writeTime), events, name: user.name || '' };
});

// 振る。data: { token, hx, hz, sx, sz, dx, dz, power }
exports.chinchiroThrow = onCall({ region: REGION, timeoutSeconds: 60, memory: CALL_MEMORY }, async (req) => {
  const E = await engine();
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'login required');
  const { st, ut } = await readToken(req.data?.token);
  if (st.uid !== uid || st.done) throw new HttpsError('permission-denied', 'bad game');
  const events = advance(E, st, req.data, false, Math.random);
  const gameRef = db().collection(GAMES).doc(st.oid);
  try {
    if (st.done) {
      const b = db().batch();
      const r = finalizeBatch(b, st, gameRef, ut, 0);
      await b.commit();
      return { state: publicState(st), events, finished: { ...r, penalty: 0 } };
    }
    const w = await gameRef.update({ st, updatedAt: FV.serverTimestamp() }, { lastUpdateTime: ut });
    return { state: publicState(st), token: await makeToken(st, w.writeTime), events };
  } catch (e) {
    // 前回の書き込みと時刻が合わない = 古い札(二重送信・やり直し)。続きは開始(再開)からやり直してもらう
    if (e.code === 9 || e.code === 5 || /FAILED_PRECONDITION|NOT_FOUND/i.test(String(e.message))) throw new HttpsError('aborted', 'stale');
    throw e;
  }
});

// 退出: 残りを自動で振って、ペナルティ込みで精算する。data: { token }
exports.chinchiroLeave = onCall({ region: REGION, timeoutSeconds: 60, memory: CALL_MEMORY }, async (req) => {
  const E = await engine();
  const uid = req.auth?.uid;
  if (!uid) throw new HttpsError('unauthenticated', 'login required');
  const { st, ut } = await readToken(req.data?.token);
  if (st.uid !== uid || st.done) throw new HttpsError('permission-denied', 'bad game');
  const { penalty } = autoFinish(E, st, Math.random);
  const b = db().batch();
  const r = finalizeBatch(b, st, db().collection(GAMES).doc(st.oid), ut, penalty);
  try { await b.commit(); } catch (e) { throw new HttpsError('aborted', 'stale'); }
  return { state: publicState(st), finished: { ...r, penalty } };
});

// 放置されたゲーム(1時間たっても進んでいない)を、退出と同じ扱いで終わらせる(1時間ごと)
exports.chinchiroSweep = onSchedule({ schedule: 'every 60 minutes', region: REGION, timeoutSeconds: 300, memory: '512MiB' }, async () => {
  const E = await engine();
  const cut = admin.firestore.Timestamp.fromMillis(Date.now() - ABANDON_MS);
  const snap = await db().collection(GAMES).where('updatedAt', '<', cut).limit(50).get();
  for (const d of snap.docs) {
    try {
      const st = d.data().st;
      const { penalty } = autoFinish(E, st, Math.random);
      const b = db().batch();
      finalizeBatch(b, st, d.ref, d.updateTime, penalty);
      await b.commit();
    } catch (e) {
      console.error('[chinchiro] sweep failed', d.id, e);
    }
  }
});

// ランキング(トップ5)を作る(4時間ごと)。累計と今月を chinchiroMeta/ranking に入れる
async function buildRanking() {
  const users = db().collection('omikujiUsers');
  const mk = monthKeyOf();
  const [all, month] = await Promise.all([
    users.orderBy('chinchiro.net', 'desc').limit(5).get(),
    users.where('chinchiro.monthKey', '==', mk).orderBy('chinchiro.monthNet', 'desc').limit(5).get(),
  ]);
  // アイコンはおみくじと同じ userAvatars/{id}(game・icon)
  const ids = [...new Set([...all.docs, ...month.docs].map((d) => d.id))];
  const av = {};
  if (ids.length) (await db().getAll(...ids.map((id) => db().collection('userAvatars').doc(id)))).forEach((a) => { av[a.id] = a.exists ? a.data() : {}; });
  const row = (d, key) => {
    const u = d.data();
    return { id: d.id, name: u.name || '', game: av[d.id]?.game || null, icon: av[d.id]?.icon || null, v: key === 'all' ? u.chinchiro.net : u.chinchiro.monthNet };
  };
  await db().collection(META).doc('ranking').set({
    all: all.docs.map((d) => row(d, 'all')), month: month.docs.map((d) => row(d, 'month')), monthKey: mk, updatedAt: FV.serverTimestamp(),
  });
}
// 日本時間の 0・4・8・12・16・20時ちょうど(2026-12-05。'every 4 hours' だとデプロイした時刻から数えるので中途半端だった)
exports.chinchiroRanking = onSchedule({ schedule: '0 */4 * * *', timeZone: 'Asia/Tokyo', region: REGION, timeoutSeconds: 120 }, buildRanking);
exports.buildChinchiroRanking = buildRanking;   // 手で作り直す用

// テストから使う
exports._test = { boostPick, advance, settleRound, publicState, newState, cleanInput, monthKeyOf, TABLES, PENALTY_X, engine };
