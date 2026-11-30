// functions/connectSeason.js
// 10_connect(コネバト)のランク戦シーズン制(2026-11-30)。
//
// - シーズンは日本時間の3か月ごと: 冬1〜3月(Q1)・春4〜6月(Q2)・夏7〜9月(Q3)・秋10〜12月(Q4)。キーは "2027Q1" の形。
// - シーズン中にランク戦(対人・CPU)を1回でも行った人には、終了時に「期間中の最高ランク」のバッジを渡す。
//   最高ランクは試合後のレートの最大値(seasonPeak)。リセット直後のレートだけでは数えない。
// - シーズンが変わったらゆるいリセット: 新レート = 1500 + (旧レート - 1500) / 2
// - 最初のシーズンは SEASON_FIRST。それより前はバッジもリセットもない。
//   10_connect/public/scripts/seasons.js の SEASON_FIRST と同じ値にすること。
//
// connectUsers/{uid} に書く項目(どれもサーバーだけが書ける):
//   season:       いまのレートが属するシーズン
//   seasonPeak:   そのシーズンの試合後レートの最大値(試合をしていなければ無い)
//   seasonBadges: { "2027Q1": { tier: "legend", peak: 2234 } }  tier は rankConfig.js の id
// 本人が書ける項目: equippedSeasonBadge(付けているバッジのシーズンキー。null で外す)
//
// 切り替えは2か所で行う(どちらも同じ rollSeason を使う):
//   1. 毎日0:05の定期処理(connectSeasonSweep)。season が今より前の人だけを読む(普段は0件=読み取り1回)
//   2. 試合の計算(connect.js / connectCpu.js)の中。定期処理より先に試合が来た場合の保険

const { onSchedule } = require('firebase-functions/v2/scheduler');
const admin = require('firebase-admin');

const SEASON_FIRST = '2027Q1';
const INITIAL_RATING = 1500;
const RATING_FLOOR = 100;

// 10_connect/public/scripts/rankConfig.js と同じ閾値
const RANK_TIERS = [
  [2500, 'bakata', 'Bakata L'], [2200, 'legend', 'Legend'], [2000, 'diamond', 'Diamond'],
  [1800, 'platinum', 'Platinum'], [1600, 'gold', 'Gold'], [1400, 'silver', 'Silver'], [0, 'bronze', 'Bronze'],
];
function tierIdOf(rating) {
  for (const [min, id] of RANK_TIERS) if (rating >= min) return id;
  return 'bronze';
}
function tierNameOf(rating) {
  for (const [min, , name] of RANK_TIERS) if (rating >= min) return name;
  return 'Bronze';
}

// ミリ秒 → 日本時間のシーズンキー
function seasonKeyOf(ms) {
  const d = new Date(ms + 9 * 3600 * 1000);
  return `${d.getUTCFullYear()}Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}
function nextSeason(key) {
  const y = Number(key.slice(0, 4));
  const q = Number(key.slice(5));
  return q === 4 ? `${y + 1}Q1` : `${y}Q${q + 1}`;
}
function softReset(rating) {
  return Math.max(RATING_FLOOR, Math.round(INITIAL_RATING + (rating - INITIAL_RATING) / 2));
}

// u(connectUsers の中身)を現在のシーズンまで進める。
// 戻り値: { changed, rating, fields }  fields は書き込む項目(changed のときだけ意味がある)
function rollSeason(u, nowMs) {
  const cur = seasonKeyOf(nowMs);
  if (cur < SEASON_FIRST) return { changed: false, rating: u.rating ?? INITIAL_RATING, fields: {} };
  let season = u.season;
  let rating = u.rating ?? INITIAL_RATING;
  if (!season) {
    // シーズン制が始まる前のユーザー・まだ試合をしていないユーザー: リセットせず今のシーズンに入れる
    return { changed: true, rating, fields: { season: cur } };
  }
  if (season >= cur) return { changed: false, rating, fields: {} };

  const badges = { ...(u.seasonBadges || {}) };
  let peak = u.seasonPeak;
  let guard = 0;
  while (season < cur && guard++ < 100) {
    if (season >= SEASON_FIRST) {
      if (typeof peak === 'number') badges[season] = { tier: tierIdOf(peak), peak };
      rating = softReset(rating);
    }
    season = nextSeason(season);
    peak = undefined;
  }
  return {
    changed: true,
    rating,
    fields: {
      season: cur,
      rating,
      seasonBadges: badges,
      seasonPeak: admin.firestore.FieldValue.delete(),
    },
  };
}

// 試合後に書く項目(シーズン中の最高レートを更新する)。u は rollSeason 後の状態を想定
function peakFields(u, newRating, nowMs) {
  const cur = seasonKeyOf(nowMs);
  if (cur < SEASON_FIRST) return {};
  const prev = u.season === cur && typeof u.seasonPeak === 'number' ? u.seasonPeak : -Infinity;
  return { season: cur, seasonPeak: Math.max(prev, newRating) };
}

// 試合の計算の中で使う: u を今のシーズンに進めた内容と、書き込みに足す項目を返す
function applyRoll(u, nowMs) {
  const r = rollSeason(u, nowMs);
  if (!r.changed) return { u, extra: {} };
  const extra = { ...r.fields };
  delete extra.seasonPeak; // 試合後の peakFields が上書きする(delete と値を同時に書かない)
  const nu = { ...u, ...extra, rating: r.rating };
  delete nu.seasonPeak;
  return { u: nu, extra };
}

exports.connectSeasonSweep = onSchedule(
  { schedule: '5 0 * * *', timeZone: 'Asia/Tokyo', region: 'asia-northeast1', timeoutSeconds: 540 },
  async () => {
    const nowMs = Date.now();
    const cur = seasonKeyOf(nowMs);
    if (cur < SEASON_FIRST) return;
    const db = admin.firestore();
    const snap = await db.collection('connectUsers').where('season', '<', cur).get();
    let done = 0;
    for (const d of snap.docs) {
      await db.runTransaction(async (tx) => {
        const s = await tx.get(d.ref);
        if (!s.exists) return;
        const r = rollSeason(s.data(), nowMs);
        if (r.changed) tx.update(d.ref, r.fields);
      });
      done++;
    }
    console.log(`[connectSeasonSweep] ${cur}: ${done} users rolled over`);
  },
);

module.exports.SEASON_FIRST = SEASON_FIRST;
module.exports.seasonKeyOf = seasonKeyOf;
module.exports.rollSeason = rollSeason;
module.exports.peakFields = peakFields;
module.exports.applyRoll = applyRoll;
module.exports.tierNameOf = tierNameOf;
