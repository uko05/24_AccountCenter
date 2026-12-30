// admin.js
import { app, db } from '../firebaseConfig.js';
import {
  getAuth, onAuthStateChanged, signInWithEmailAndPassword, signOut, updatePassword,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc, setDoc, addDoc, updateDoc, deleteDoc, deleteField, collection, collectionGroup, query, where, orderBy, limit, serverTimestamp, Timestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getDoc, getDocs, getCountFromServer, getAggregateFromServer, sum } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";

// 一覧は件数無制限で全件取得し、表示だけこの件数単位でページ分割する
// (1ページに全件出すと縦に長くなりすぎるため)。
const ACCOUNTS_PAGE_SIZE = 30;
// オークション履歴・UP取得履歴系(2026-09-20追加)の1ページあたりの表示件数。
// ユーザー一覧と違ってこちらは監視用途で件数が多くなりがちなので、デフォルトで
// 折りたたんでおき(index.html側の<details>にopenを付けない)、ページも小さめにする。
const HISTORY_PAGE_SIZE = 30;
import { ACHIEVEMENT_GROUPS, ALL_ACHIEVEMENTS } from "https://uko05.github.io/14_GenshinOmikuji/achievements.js";
import { ACHIEVEMENT_GROUPS as CONNECT10_ACHIEVEMENT_GROUPS } from "https://uko05.github.io/10_connect/public/scripts/achievements.js";
import { ALL_CARD_DESIGNS } from "https://uko05.github.io/14_GenshinOmikuji/gachaBacks.js?v=10"; // 原神+スタレ裏面
import { VISIBILITY_FIELDS, fieldLabel, formatFieldValue } from "https://uko05.github.io/25_FriendBoard/fields.js";
import { formatSavedAt } from '../saved-image.js';

const RARITY_BY_ID = new Map(ALL_ACHIEVEMENTS.map((a) => [a.id, a.rarity]));
const GACHA_DESIGN_BY_ID = new Map(ALL_CARD_DESIGNS.map((d) => [d.id, d]));

// saved-image.js を使って画像を保存している「画像メーカー系」サイト一覧。
// savedProfileImages/{sharedUserId} は { [siteId]: {url, updatedAt} } という
// 1ドキュメントにまとまっているので、ここでは一覧表示するだけでよい。
const SAVED_IMAGE_SITES = [
  { id: 'genshinRanking', label: '推しキャラランキング【原神】' },
  { id: 'starrailRankingPath', label: '推しキャラランキング【スタレ・運命】' },
  { id: 'starrailRankingElement', label: '推しキャラランキング【スタレ・属性】' },
  { id: 'genshinCheck', label: '#原神チェックシート' },
  { id: 'starrailCheck', label: '#スタレチェックシート' },
  { id: 'genshinFreeFormat', label: '#原神フリーフォーマット' },
  { id: 'starrailFreeFormat', label: '#スタレフリーフォーマット' },
  { id: 'soukanzu', label: '相関図メーカー' },
  { id: 'bunpuzu', label: '分布図メーカー' },
  { id: 'randomSelect', label: 'ランダムピックシート' },
  { id: 'playMakerGenshin', label: '画面メーカー【原神】' },
  { id: 'playMakerStarrail', label: '画面メーカー【スタレ】' },
  { id: 'playMakerMajokai', label: '画面メーカー【魔女会】' },
];

// cardBacksは新形式{デザインID: 所持数}だが、omikuji側のuserData.jsと同様、
// 旧形式(所持デザインIDの配列)がまだ残っている場合に備えて正規化する。
function normalizeCardBacks(cardBacks) {
  if (!cardBacks) return {};
  if (Array.isArray(cardBacks)) {
    const result = {};
    cardBacks.forEach((id) => { result[id] = 1; });
    return result;
  }
  return cardBacks;
}

function countByRarity(achievementIds) {
  const counts = { bronze: 0, silver: 0, gold: 0, legend: 0 };
  (achievementIds || []).forEach((id) => {
    const rarity = RARITY_BY_ID.get(id);
    if (rarity && rarity in counts) counts[rarity]++;
  });
  return counts;
}

const ADMIN_UID = 'UPInlRxp2eM8OI3p18UU1d3OzNc2';
const AUTH_EMAIL_SUFFIX = '@uko05.internal';

const auth = getAuth(app);

const gateEl    = document.getElementById('admin-gate');
const contentEl = document.getElementById('admin-content');
const whoamiEl  = document.getElementById('admin-whoami');

// 固定UID、または sharedUserRoles で管理者ロールが付与されたアカウントを管理者として扱う（firestore.rulesと合わせること）
async function isEffectiveAdmin(user) {
  if (!user) return false;
  if (user.uid === ADMIN_UID) return true;
  try {
    const linkSnap = await getDoc(doc(db, 'accountLinks', user.uid));
    if (!linkSnap.exists() || !linkSnap.data().omikujiUserId) return false;
    const roleSnap = await getDoc(doc(db, 'sharedUserRoles', linkSnap.data().omikujiUserId));
    return roleSnap.exists() && roleSnap.data().role === 'admin';
  } catch {
    return false;
  }
}

onAuthStateChanged(auth, async (user) => {
  const isAdmin = await isEffectiveAdmin(user);
  gateEl.classList.toggle('hidden', isAdmin);
  contentEl.classList.toggle('hidden', !isAdmin);
  if (isAdmin) {
    whoamiEl.textContent = user.email;
    loadRequests();
    loadFbImageReviews(); // 確認待ちだけを読む(件数は少ない)
    // ユーザー一覧は開いた時だけ読む(2026-10-27): 全件で約1.7万件の読み取りになるため、
    // 管理画面を開いただけでは読まない。下の accounts-details の toggle で初回だけ読み込む。
    // オークション履歴・UP取得履歴系はデフォルトで折りたたんでいるので、ここでは
    // 読み込まない(該当の<details>を初めて開いた時に遅延読み込みする。toggleイベント
    // リスナー側を参照)。無駄なFirestore読み取りを避けるため。
    loadCampaigns();
  }
});

document.getElementById('admin-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('admin-email').value.trim();
  const pw = document.getElementById('admin-pw').value;
  const msgEl = document.getElementById('admin-login-msg');
  try {
    await signInWithEmailAndPassword(auth, `${id}${AUTH_EMAIL_SUFFIX}`, pw);
    msgEl.textContent = '';
    if ('PasswordCredential' in window) {
      try { await navigator.credentials.store(new PasswordCredential({ id, password: pw, name: id })); } catch { /* noop */ }
    }
  } catch (err) {
    msgEl.textContent = `ログインに失敗しました（${err.code || err.message}）`;
    msgEl.classList.add('error');
  }
});

document.getElementById('admin-logout-btn').addEventListener('click', () => signOut(auth));

// ===== パスワード変更 =====
document.getElementById('change-pw-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const newPw = document.getElementById('change-pw-new').value;
  const newPwConfirm = document.getElementById('change-pw-confirm').value;
  const msgEl = document.getElementById('change-pw-msg');
  msgEl.classList.remove('ok', 'error');

  if (newPw !== newPwConfirm) {
    msgEl.textContent = '確認用パスワードが一致しません。';
    msgEl.classList.add('error');
    return;
  }
  if (newPw.length < 6) {
    msgEl.textContent = 'パスワードは6文字以上にしてください。';
    msgEl.classList.add('error');
    return;
  }

  try {
    await updatePassword(auth.currentUser, newPw);
    msgEl.textContent = 'パスワードを変更しました。';
    msgEl.classList.add('ok');
    document.getElementById('change-pw-form').reset();
  } catch (err) {
    if (err.code === 'auth/requires-recent-login') {
      msgEl.textContent = 'セッションが古いため変更できません。一度ログアウトしてから、現在のパスワードで再ログインした直後にもう一度お試しください。';
    } else {
      msgEl.textContent = `変更に失敗しました（${err.code || err.message}）`;
    }
    msgEl.classList.add('error');
  }
});

// ===== メール配信（原神おみくじ・プレゼントボックス） =====
const MAIL_TARGET_LABELS = { all: '全員', role: '特定ロール', users: '特定の個人' };

function updateMailTargetVisibility() {
  const type = getRadioValue('mail-target-type') || 'all';
  document.getElementById('mail-target-role-group').classList.toggle('hidden', type !== 'role');
  document.getElementById('mail-target-users-group').classList.toggle('hidden', type !== 'users');
}
document.querySelectorAll('input[name="mail-target-type"]').forEach((r) => {
  r.addEventListener('change', updateMailTargetVisibility);
});
updateMailTargetVisibility();

// ===== メールの受け取り期限（デフォルト1週間後、無期限も選べる。2026-10-09に1か月後から変更） =====
function setDefaultMailExpireDate() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  const pad = (n) => String(n).padStart(2, '0');
  document.getElementById('mail-expire-date').value = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function updateMailExpireVisibility() {
  const type = getRadioValue('mail-expire-type') || 'date';
  document.getElementById('mail-expire-date').disabled = type !== 'date';
}
document.querySelectorAll('input[name="mail-expire-type"]').forEach((r) => {
  r.addEventListener('change', updateMailExpireVisibility);
});
setDefaultMailExpireDate();
updateMailExpireVisibility();

document.getElementById('mail-broadcast-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const titleEl   = document.getElementById('mail-title');
  const messageEl = document.getElementById('mail-message');
  const ticketsEl = document.getElementById('mail-gacha-tickets');
  const usersEl   = document.getElementById('mail-target-users');
  const msgEl     = document.getElementById('mail-broadcast-msg');
  msgEl.classList.remove('ok', 'error');

  const title = titleEl.value.trim();
  const message = messageEl.value.trim();
  const gachaTickets = Math.max(0, Math.floor(Number(ticketsEl.value) || 0));
  const wishCrystals = Math.max(0, Math.floor(Number(document.getElementById('mail-wish-crystals').value) || 0));
  const streakGuards = Math.max(0, Math.floor(Number(document.getElementById('mail-streak-guards')?.value) || 0));
  const ukoPoints = Math.max(0, Math.floor(Number(document.getElementById('mail-uko-points').value) || 0));
  const targetType = getRadioValue('mail-target-type') || 'all';
  const expireType = getRadioValue('mail-expire-type') || 'date';

  if (!title) {
    msgEl.textContent = 'タイトルを入力してください。';
    msgEl.classList.add('error');
    return;
  }

  let expiresAt = null;
  if (expireType === 'date') {
    const expireDateEl = document.getElementById('mail-expire-date');
    if (!expireDateEl.value) {
      msgEl.textContent = '受け取り期限の日付を入力してください（無期限にする場合は「無期限」を選んでください）。';
      msgEl.classList.add('error');
      return;
    }
    // その日の終わり(23:59:59)まで受け取り可能にする
    const [y, m, d] = expireDateEl.value.split('-').map(Number);
    expiresAt = Timestamp.fromDate(new Date(y, m - 1, d, 23, 59, 59));
  }

  let target = { type: 'all' };
  if (targetType === 'role') {
    target = { type: 'role', role: getRadioValue('mail-target-role') || 'general' };
  } else if (targetType === 'users') {
    const userIds = usersEl.value.split('\n').map((s) => s.trim()).filter(Boolean);
    if (userIds.length === 0) {
      msgEl.textContent = '対象UIDを1件以上入力してください。';
      msgEl.classList.add('error');
      return;
    }
    target = { type: 'users', userIds };
  }

  const targetDesc = target.type === 'all'
    ? '全員'
    : target.type === 'role'
      ? `ロール「${ROLE_LABELS[target.role] || target.role}」`
      : `指定した${target.userIds.length}人`;
  const expireDesc = expiresAt ? `${fmtTimestamp(expiresAt)}まで` : '無期限';
  // 無期限も 2099年末 の日付で保存する(2026-10-25)。おみくじ側は「期限が今より後のメール」だけを
  // 読むようにしたため(期限切れを含めて毎回50通読んでいた)。期限なし(null)だと読まれなくなる
  if (!expiresAt) expiresAt = Timestamp.fromDate(new Date(2099, 11, 31, 23, 59, 59));
  // rewards は claimMail(feed.js)がドット区切りのフィールドパスへそのままincrementするための
  // 汎用形式。2026-12-24: ガチャ券に加えて願いの結晶とUPも贈れるようにした。
  const rewards = [];
  const giftDesc = [];
  if (gachaTickets > 0) { rewards.push({ field: 'sitePerks.omikuji.gachaTickets', amount: gachaTickets }); giftDesc.push(`ガチャ券${gachaTickets}枚`); }
  if (wishCrystals > 0) { rewards.push({ field: 'sitePerks.omikuji.wishCrystals', amount: wishCrystals }); giftDesc.push(`願いの結晶${wishCrystals}個`); }
  // 2026-12-31: 継続のお守りも贈れるようにした(UP交換所の「3個まで」は贈り物には効かない)
  if (streakGuards > 0) { rewards.push({ field: 'sitePerks.omikuji.streakGuards', amount: streakGuards }); giftDesc.push(`継続のお守り${streakGuards}個`); }
  if (ukoPoints > 0) { rewards.push({ field: 'ukoPoints', amount: ukoPoints }); giftDesc.push(`${ukoPoints}UP`); }
  const giftText = giftDesc.length ? `プレゼント：${giftDesc.join('・')}` : 'プレゼントなし（メッセージのみ）';
  if (!confirm(`「${title}」を${targetDesc}のメールボックスに配信します。\n${giftText}\n受け取り期限：${expireDesc}\nよろしいですか？`)) return;

  try {
    await addDoc(collection(db, 'omikujiMailBroadcasts'), {
      title, message, rewards, target, expiresAt, createdAt: serverTimestamp(),
    });
    msgEl.textContent = '配信しました。';
    msgEl.classList.add('ok');
    document.getElementById('mail-broadcast-form').reset();
    setDefaultMailExpireDate();
    updateMailTargetVisibility();
    updateMailExpireVisibility();
  } catch (err) {
    msgEl.textContent = `配信に失敗しました（${err.code || err.message}）`;
    msgEl.classList.add('error');
  }
});

// ===== 日付表示 =====
function fmtTimestamp(ts) {
  if (!ts) return '-';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleString('ja-JP');
}

// ===== ページ送りUI(オークション履歴・UP取得履歴系で共通利用) =====
// ユーザー一覧(renderAccounts)は導入時期が別で独自実装のままだが、考え方は同じ。
function buildPagerControls(currentPage, totalPages, onChange) {
  if (totalPages <= 1) return null;
  const pager = document.createElement('div');
  pager.style.cssText = 'display:flex; align-items:center; justify-content:center; gap:12px; margin-top:10px;';

  const prevBtn = document.createElement('button');
  prevBtn.className = 'secondary-btn';
  prevBtn.style.cssText = 'width:auto; padding:6px 16px;';
  prevBtn.textContent = '前のページ';
  prevBtn.disabled = currentPage <= 1;
  prevBtn.addEventListener('click', () => onChange(currentPage - 1));

  const pageLabel = document.createElement('span');
  pageLabel.style.cssText = 'font-size:0.82rem;';
  pageLabel.textContent = `${currentPage} / ${totalPages}`;

  const nextBtn = document.createElement('button');
  nextBtn.className = 'secondary-btn';
  nextBtn.style.cssText = 'width:auto; padding:6px 16px;';
  nextBtn.textContent = '次のページ';
  nextBtn.disabled = currentPage >= totalPages;
  nextBtn.addEventListener('click', () => onChange(currentPage + 1));

  pager.appendChild(prevBtn);
  pager.appendChild(pageLabel);
  pager.appendChild(nextBtn);
  return pager;
}

// ===== フレンド承認板 画像の確認(2026-11-24) =====
// 25_FriendBoard の「画像保管庫の画像を公開する」で選ばれた画像(friendBoardImageReviews)のうち、
// 確認待ち(status=='pending')のものを目視して「表示OK/表示NG」を付ける。
// ルール側で、管理者は status/reviewedAt だけ書き換えられる。
const fbImageReviewListEl = document.getElementById('fb-image-review-list');
document.getElementById('reload-fb-image-review-btn')?.addEventListener('click', loadFbImageReviews);

async function loadFbImageReviews() {
  if (!fbImageReviewListEl) return;
  fbImageReviewListEl.textContent = '読み込み中…';
  let docs;
  try {
    // 複合インデックスを増やさないよう、並べ替えはブラウザ側で行う
    const snap = await getDocs(query(collection(db, 'friendBoardImageReviews'), where('status', '==', 'pending')));
    docs = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (a.requestedAt?.toMillis?.() || 0) - (b.requestedAt?.toMillis?.() || 0));
  } catch (e) {
    console.error('[admin] fb image reviews load failed', e);
    fbImageReviewListEl.textContent = '読み込みに失敗しました。';
    return;
  }
  if (!docs.length) {
    fbImageReviewListEl.textContent = '確認待ちの画像はありません。';
    return;
  }
  fbImageReviewListEl.innerHTML = '';
  for (const r of docs) {
    const card = document.createElement('div');
    card.className = 'request-card';
    card.innerHTML = `
      <h4 data-role="name">${escapeHtml(r.userId)}</h4>
      <div style="font-size:0.78rem; color:var(--muted);">申請日時: ${fmtTimestamp(r.requestedAt)}／共有ID: ${escapeHtml(r.userId)}</div>
      <div style="margin:10px 0; text-align:center;">
        <img data-role="img" src="${escapeHtml(r.viewUrl)}" alt="" style="max-width:100%; max-height:360px; border-radius:6px; cursor:zoom-in;">
        <div data-role="missing" class="section-desc hidden" style="margin:0;">画像を読み込めません（保管庫から削除された可能性があります）。</div>
      </div>
      <div class="btn-row">
        <button class="primary-btn" style="width:auto; padding:8px 16px;" data-action="approve">表示OK</button>
        <button class="danger-btn" data-action="reject">表示NG</button>
        <button class="secondary-btn" data-action="open">このユーザーを開く</button>
      </div>
    `;
    const img = card.querySelector('[data-role="img"]');
    img.addEventListener('click', () => openAdminLightbox(r.viewUrl));
    img.addEventListener('error', () => {
      img.remove();
      card.querySelector('[data-role="missing"]').classList.remove('hidden');
    });
    const decide = async (status) => {
      card.querySelectorAll('button').forEach((b) => { b.disabled = true; });
      try {
        await updateDoc(doc(db, 'friendBoardImageReviews', r.id), { status, reviewedAt: serverTimestamp() });
        card.remove();
        if (!fbImageReviewListEl.children.length) fbImageReviewListEl.textContent = '確認待ちの画像はありません。';
      } catch (e) {
        console.error('[admin] fb image review update failed', e);
        alert('更新に失敗しました。');
        card.querySelectorAll('button').forEach((b) => { b.disabled = false; });
      }
    };
    card.querySelector('[data-action="approve"]').addEventListener('click', () => decide('approved'));
    card.querySelector('[data-action="reject"]').addEventListener('click', () => decide('rejected'));
    card.querySelector('[data-action="open"]').addEventListener('click', () => openEditorByOmikujiId(r.userId));
    fbImageReviewListEl.appendChild(card);

    // 名前はフレンド承認板のプロフィールから(無ければ共有IDのまま)
    getDoc(doc(db, 'friendBoardProfiles', r.userId)).then((snap) => {
      const name = snap.exists() ? snap.data().displayName : '';
      if (name) card.querySelector('[data-role="name"]').textContent = name;
    }).catch(() => {});
  }
}

// ===== 機種変申請キュー =====
const requestsListEl = document.getElementById('requests-list');

document.getElementById('reload-requests-btn').addEventListener('click', loadRequests);

async function loadRequests() {
  requestsListEl.textContent = '読み込み中…';
  const snap = await getDocs(query(collection(db, 'mergeRequests'), where('status', '==', 'pending')));

  if (snap.empty) {
    requestsListEl.textContent = '未処理の申請はありません。';
    return;
  }

  requestsListEl.innerHTML = '';
  for (const reqDoc of snap.docs) {
    const req = reqDoc.data();
    const card = document.createElement('div');
    card.className = 'request-card';
    card.innerHTML = `
      <h4>${escapeHtml(req.name)}（${escapeHtml(req.birthday)}）</h4>
      <div style="font-size:0.78rem; color:var(--muted);">
        申請日時: ${fmtTimestamp(req.createdAt)}／申請元の現在UID: ${escapeHtml(req.newUserId)}
      </div>
      <div class="candidate-list" data-role="candidates">検索中…</div>
      <div class="btn-row">
        <button class="danger-btn" data-action="reject">この申請を却下</button>
      </div>
    `;
    card.querySelector('[data-action="reject"]').addEventListener('click', async () => {
      await setDoc(doc(db, 'mergeRequests', reqDoc.id), { status: 'rejected', resolvedAt: serverTimestamp() }, { merge: true });
      loadRequests();
    });
    requestsListEl.appendChild(card);

    const candidatesEl = card.querySelector('[data-role="candidates"]');
    renderCandidates(candidatesEl, req, reqDoc.id);
  }
}

async function renderCandidates(container, req, requestId) {
  const snap = await getDocs(query(collection(db, 'omikujiUsers'), where('name', '==', req.name)));

  if (snap.empty) {
    container.textContent = '同じ名前のデータが見つかりませんでした。無記名の可能性があります。';
    return;
  }

  container.innerHTML = '';
  snap.forEach((userDoc) => {
    const u = userDoc.data();
    const birthdayMatch = u.birthday === req.birthday;
    const item = document.createElement('div');
    item.className = 'candidate-item';
    item.innerHTML = `
      <div class="candidate-info">
        <div><b>UID:</b> ${escapeHtml(userDoc.id)}</div>
        <div><b>誕生日:</b> ${escapeHtml(u.birthday || '-')} ${birthdayMatch ? '✅一致' : ''}</div>
        <div><b>累計回数:</b> ${u.achStats?.totalCount ?? '-'}／<b>最大連続:</b> ${u.achStats?.maxStreak ?? '-'}／<b>アチーブ数:</b> ${(u.achievements || []).length}</div>
        <div><b>最終更新:</b> ${fmtTimestamp(u.updatedAt)}</div>
      </div>
      <button class="primary-btn" style="width:auto; padding:8px 16px;" data-action="merge">このデータで引き継ぐ</button>
    `;
    item.querySelector('[data-action="merge"]').addEventListener('click', async () => {
      if (!confirm(`UID ${userDoc.id} のデータを ${req.newUserId} に引き継ぎます。よろしいですか？`)) return;
      await setDoc(doc(db, 'omikujiUsers', req.newUserId), { ...u, updatedAt: serverTimestamp() });
      await setDoc(doc(db, 'mergeRequests', requestId), {
        status: 'done', resolvedAt: serverTimestamp(), mergedFrom: userDoc.id,
      }, { merge: true });
      loadRequests();
    });
    container.appendChild(item);
  });
}

// ===== オークション履歴（落札成立分のみ。流札(unsold)は対象外） =====
// 取得件数の上限は撤廃済み(2026-09-22)。以前は直近200件だけを取得していたため、
// キャンペーンで取引量が急増した結果、200件より前の落札(例: 1750UPの取引)が
// 管理画面から見えなくなっていた。ユーザー一覧・26_UkoAuction本体の出品一覧と
// 同じ理由・同じ対応。
const auctionHistoryListEl = document.getElementById('auction-history-list');
const auctionHistoryCountEl = document.getElementById('auction-history-count');
const auctionHistoryFilterEl = document.getElementById('auction-history-filter');
const auctionHistoryFilterBidEl = document.getElementById('auction-history-filter-bid');
const auctionHistoryFilterBuyNowEl = document.getElementById('auction-history-filter-buynow');
const AUCTION_SOLD_VIA_LABELS = { bid: '入札', buyNow: '即決購入' };
// 取得済みの履歴をここに保持し、絞り込みはこの配列をその場でフィルターするだけ
// (通信は発生しない。ユーザー一覧セクションと同じ方式)。
let latestAuctionHistory = [];
// 列名クリックでのソート状態(ユーザー一覧セクションのaccountsSortKey/Dirと同じ方式)。
let auctionHistorySortKey = null;
let auctionHistorySortDir = 1; // 1=昇順, -1=降順
let auctionHistoryCurrentPage = 1;
let auctionHistoryLoaded = false; // <details>を初めて開いた時だけ読み込む(デフォルト折りたたみのため)
// 列定義: key(データ属性・ソートキーに使う)/label(見出し)/get(row)(ソート用の比較値)。
// rowはitem本体に加え、解決済みのsellerName/buyerName/soldViaLabelを持たせたもの
// (毎回lookupOmikujiNameを呼び直さずソート・表示の両方で使い回すため)。
const AUCTION_HISTORY_SORT_COLUMNS = {
  itemName: { label: 'アイテム', get: (r) => (r.item.itemName || r.item.itemId || '').toLowerCase() },
  sellerName: { label: '出品者', get: (r) => r.sellerName.toLowerCase() },
  buyerName: { label: '落札者', get: (r) => r.buyerName.toLowerCase() },
  soldPrice: { label: '価格', get: (r) => r.item.soldPrice ?? 0 },
  soldVia: { label: '方式', get: (r) => r.soldViaLabel },
  soldAt: { label: '落札日時', get: (r) => r.item.soldAt?.toMillis?.() ?? 0 },
};

document.getElementById('reload-auction-history-btn')?.addEventListener('click', loadAuctionHistory);
auctionHistoryFilterEl?.addEventListener('input', () => { auctionHistoryCurrentPage = 1; renderAuctionHistory(); });
auctionHistoryFilterBidEl?.addEventListener('change', () => { auctionHistoryCurrentPage = 1; renderAuctionHistory(); });
auctionHistoryFilterBuyNowEl?.addEventListener('change', () => { auctionHistoryCurrentPage = 1; renderAuctionHistory(); });
// デフォルトで折りたたんでいるので、初めて開いた時だけ読み込む(それまでFirestoreに
// アクセスしない)。以後は「再読み込み」ボタンで明示的に更新する。
document.getElementById('auction-history-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !auctionHistoryLoaded) { auctionHistoryLoaded = true; loadAuctionHistory(); }
});

async function loadAuctionHistory() {
  if (!auctionHistoryListEl) return;
  auctionHistoryListEl.innerHTML = '読み込み中…';
  try {
    const snap = await getDocs(query(
      collection(db, 'ukoMarketListings'),
      where('status', '==', 'sold'),
      orderBy('soldAt', 'desc'),
    ));
    latestAuctionHistory = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderAuctionHistory();
    // 入札時の名前が残っていない落札者・名前の無い出品者だけ読む
    resolveOmikujiNames([
      ...latestAuctionHistory.filter((i) => !(i.soldTo && i.soldTo === i.currentBidderId && i.currentBidderName)).map((i) => i.soldTo),
      ...latestAuctionHistory.filter((i) => !i.sellerName).map((i) => i.sellerId),
    ], renderAuctionHistory);
  } catch (e) {
    console.error('[admin] auction history load failed', e);
    auctionHistoryListEl.innerHTML = '読み込みに失敗しました。';
  }
}

// 落札者(soldTo)はomikuji IDしか出品ドキュメントに残っていないため、ユーザー一覧の読み込みで
// 作った「全ユーザーのID→名前」(omikujiNameById)から名前を逆引きする。
// 2026-11-01: 以前は allAccounts(実績1件以上の人だけ)から探していたため、実績0件の人や
// ユーザー一覧の読み込み前は落札者がIDのまま表示されていた。fallback は見つからないときに出す名前。
// ユーザー一覧は欄を開いたときしか読まない(全員分で読み取りが多い)ので、各履歴を読んだあとに
// resolveOmikujiNames で「名前が分からない人だけ」を1人1回ずつ読んで埋める(名前が無い人は '' を入れて読み直さない)。
const omikujiNameById = new Map();
function lookupOmikujiName(omikujiUserId, fallback = '') {
  return omikujiNameById.get(omikujiUserId) || fallback || omikujiUserId || '';
}
const NAME_RESOLVE_MAX = 200; // 1回で読む人数の上限(読み取りが膨らみすぎないように)
const nameResolveInFlight = new Set();
async function resolveOmikujiNames(ids, rerender) {
  const missing = [...new Set(ids)]
    .filter((id) => id && !omikujiNameById.has(id) && !nameResolveInFlight.has(id))
    .slice(0, NAME_RESOLVE_MAX);
  if (!missing.length) return;
  missing.forEach((id) => nameResolveInFlight.add(id));
  await Promise.all(missing.map(async (id) => {
    try {
      const snap = await getDoc(doc(db, 'omikujiUsers', id));
      omikujiNameById.set(id, snap.exists() ? (snap.data().name || '') : '');
    } catch (e) {
      console.warn('[admin] name lookup failed', id, e);
    } finally {
      nameResolveInFlight.delete(id);
    }
  }));
  rerender();
}

// オークション履歴の出品者/落札者名クリック用: 下のユーザー一覧セクションと同じ
// openEditor()を呼んで詳細を開く(scrollIntoViewも既存の挙動のまま活きる)。
// allAccountsはachStats.totalCount>0のユーザーだけなので(loadAccounts参照)、
// 実績0件のユーザーがオークションに関わっているレアケースに備えてFirestoreへの
// 直接フォールバックも用意しておく。
async function openEditorByOmikujiId(omikujiUserId) {
  if (!omikujiUserId) return;
  const account = allAccounts.find((a) => a.omikujiUserId === omikujiUserId);
  if (account) {
    openEditor(account.omikujiUserId, account.omikujiData, account);
    return;
  }
  const snap = await getDoc(doc(db, 'omikujiUsers', omikujiUserId));
  if (snap.exists()) {
    openEditor(snap.id, snap.data());
  } else {
    alert('ユーザー情報が見つかりませんでした。');
  }
}

// アイテム名・出品者名・落札者名の部分一致(大文字小文字区別なし)と、方式
// (入札/即決購入)のチェックボックスを組み合わせてlatestAuctionHistoryを絞り込む。
// 列名クリックでのソートにも対応(AUCTION_HISTORY_SORT_COLUMNS参照)。
function renderAuctionHistory() {
  const keyword = (auctionHistoryFilterEl?.value || '').trim().toLowerCase();
  const showBid = auctionHistoryFilterBidEl ? auctionHistoryFilterBidEl.checked : true;
  const showBuyNow = auctionHistoryFilterBuyNowEl ? auctionHistoryFilterBuyNowEl.checked : true;

  // sellerName/buyerNameはlookupOmikujiNameの呼び直しを避けるため、フィルター・
  // ソート・表示のどの段階でも使い回せるようここで1回だけ解決しておく。
  let rows = latestAuctionHistory.map((item) => ({
    item,
    sellerName: item.sellerName || lookupOmikujiName(item.sellerId),
    // 入札で落札された物は、入札時に記録された名前(currentBidderName)を予備に使う
    buyerName: lookupOmikujiName(item.soldTo, item.soldTo && item.soldTo === item.currentBidderId ? item.currentBidderName : ''),
    soldViaLabel: AUCTION_SOLD_VIA_LABELS[item.soldVia] || item.soldVia || '',
  })).filter((r) => {
    if (r.item.soldVia === 'bid' && !showBid) return false;
    if (r.item.soldVia === 'buyNow' && !showBuyNow) return false;
    if (!keyword) return true;
    const haystack = `${r.item.itemName || r.item.itemId || ''} ${r.sellerName} ${r.buyerName}`.toLowerCase();
    return haystack.includes(keyword);
  });

  if (auctionHistorySortKey) {
    const getter = AUCTION_HISTORY_SORT_COLUMNS[auctionHistorySortKey].get;
    rows = rows.slice().sort((x, y) => {
      const vx = getter(x), vy = getter(y);
      if (vx < vy) return -1 * auctionHistorySortDir;
      if (vx > vy) return 1 * auctionHistorySortDir;
      return 0;
    });
  }

  // 全件取得済みなので、表示だけHISTORY_PAGE_SIZE単位でページ分割する。
  const totalPages = Math.max(1, Math.ceil(rows.length / HISTORY_PAGE_SIZE));
  auctionHistoryCurrentPage = Math.min(Math.max(1, auctionHistoryCurrentPage), totalPages);
  const pageStart = (auctionHistoryCurrentPage - 1) * HISTORY_PAGE_SIZE;
  const pageRows = rows.slice(pageStart, pageStart + HISTORY_PAGE_SIZE);

  if (auctionHistoryCountEl) {
    const totalLabel = `${latestAuctionHistory.length}件中`;
    auctionHistoryCountEl.textContent = rows.length === 0
      ? `${totalLabel}0件を表示`
      : `${totalLabel}${rows.length}件が該当（${pageStart + 1}〜${pageStart + pageRows.length}件目を表示、${auctionHistoryCurrentPage}/${totalPages}ページ）`;
  }

  if (!auctionHistoryListEl) return;
  if (rows.length === 0) {
    auctionHistoryListEl.innerHTML = latestAuctionHistory.length === 0
      ? '落札履歴はまだありません。'
      : '条件に一致する履歴がありません。';
    return;
  }

  const sortArrow = (key) => (auctionHistorySortKey === key ? (auctionHistorySortDir === 1 ? ' ▲' : ' ▼') : '');
  const headerCells = Object.entries(AUCTION_HISTORY_SORT_COLUMNS).map(([key, col]) => `
    <th data-sort-key="${key}" style="white-space:nowrap; cursor:pointer; user-select:none;">${col.label}${sortArrow(key)}</th>
  `).join('');

  const table = document.createElement('table');
  table.className = 'user-table';
  table.innerHTML = `
    <thead>
      <tr>
        <th style="width:1%;"></th>
        ${headerCells}
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector('tbody');

  // 出品者/落札者は名前が長いと方式・日時列を押し出して見えなくなるため、
  // 最大幅+省略記号で切り詰める(フルネームはtitle属性でホバー時に確認できる)。
  const nameCellStyle = 'white-space:nowrap; max-width:90px; overflow:hidden; text-overflow:ellipsis;';

  // 出品者/落札者名はクリックで下のユーザー一覧セクションの詳細編集を開けるように
  // リンク風にする(openEditorByOmikujiId)。IDが無い(古いデータ等)場合はただのテキスト。
  const userLinkStyle = 'cursor:pointer; color:#2a6fdb; text-decoration:underline;';
  const userLinkCell = (name, omikujiId) => (omikujiId
    ? `<span class="admin-user-link" data-omikuji-id="${escapeHtml(omikujiId)}" style="${userLinkStyle}">${escapeHtml(name)}</span>`
    : escapeHtml(name));

  pageRows.forEach((r) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${r.item.itemImageUrl ? `<img src="${escapeHtml(r.item.itemImageUrl)}" alt="" data-zoomable="${escapeHtml(r.item.itemImageUrl)}" style="width:36px; height:36px; object-fit:cover; border-radius:4px; display:block;">` : ''}</td>
      <td style="white-space:nowrap;">${escapeHtml(r.item.itemName || r.item.itemId || '')}</td>
      <td style="${nameCellStyle}" title="${escapeHtml(r.sellerName)}">${userLinkCell(r.sellerName, r.item.sellerId)}</td>
      <td style="${nameCellStyle}" title="${escapeHtml(r.buyerName)}">${userLinkCell(r.buyerName, r.item.soldTo)}</td>
      <td style="white-space:nowrap;">${r.item.soldPrice ?? ''}UP</td>
      <td style="white-space:nowrap;">${escapeHtml(r.soldViaLabel)}</td>
      <td style="white-space:nowrap;">${escapeHtml(formatSavedAt(r.item.soldAt))}</td>
    `;
    tbody.appendChild(tr);
  });

  table.querySelectorAll('[data-omikuji-id]').forEach((el) => {
    el.addEventListener('click', () => openEditorByOmikujiId(el.dataset.omikujiId));
  });

  table.querySelectorAll('th[data-sort-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sortKey;
      if (auctionHistorySortKey === key) {
        auctionHistorySortDir *= -1;
      } else {
        auctionHistorySortKey = key;
        auctionHistorySortDir = 1;
      }
      auctionHistoryCurrentPage = 1;
      renderAuctionHistory();
    });
  });

  auctionHistoryListEl.innerHTML = '';
  auctionHistoryListEl.appendChild(table);
  enableThumbnailZoom(auctionHistoryListEl);

  const pager = buildPagerControls(auctionHistoryCurrentPage, totalPages, (p) => {
    auctionHistoryCurrentPage = p;
    renderAuctionHistory();
  });
  if (pager) auctionHistoryListEl.appendChild(pager);
}

// ===== UP取得履歴（いいね、2026-09-19追加） =====
// omikujiFeed/{feedId}/likes/{likerUserId}をcollectionGroupで横断取得する。1件=1いいねの
// 生ログのままだと量が多く見づらいので、「誰が・どちら方向(あげた/もらった)で・何日に」
// 何件、合計何UP動いたかにまとめてから表示する(自演いいね連発やいつもと違う相手からの
// 集中いいねのような不自然な偏りを見つけやすくする狙い。買い切り即決の自演発覚と同じ
// 動機、[[project_uko_auction]]参照)。
const LIKE_UP_HISTORY_FETCH_LIMIT = 500;
const likeUpHistoryListEl = document.getElementById('like-up-history-list');
const likeUpHistoryCountEl = document.getElementById('like-up-history-count');
const likeUpHistoryFilterEl = document.getElementById('like-up-history-filter');
const likeUpHistoryFilterGivenEl = document.getElementById('like-up-history-filter-given');
const likeUpHistoryFilterReceivedEl = document.getElementById('like-up-history-filter-received');
const LIKE_UP_DIRECTION_LABELS = { given: 'あげた（アゲ）', received: 'もらった（モラ）' };
let latestLikeDocs = [];
let likeUpHistorySortKey = 'latestAt';
let likeUpHistorySortDir = -1; // 1=昇順, -1=降順
let likeUpHistoryCurrentPage = 1;
let likeUpHistoryLoaded = false; // <details>を初めて開いた時だけ読み込む(デフォルト折りたたみのため)
const LIKE_UP_HISTORY_SORT_COLUMNS = {
  userName:  { label: '名前',   get: (r) => r.userName.toLowerCase() },
  direction: { label: '方向',   get: (r) => LIKE_UP_DIRECTION_LABELS[r.direction] },
  count:     { label: '件数',   get: (r) => r.count },
  totalUp:   { label: '合計UP', get: (r) => r.totalUp },
  day:       { label: '日付',   get: (r) => r.day },
  latestAt:  { label: '最新',   get: (r) => r.latestAtMs },
};

document.getElementById('reload-like-up-history-btn')?.addEventListener('click', loadLikeUpHistory);
likeUpHistoryFilterEl?.addEventListener('input', () => { likeUpHistoryCurrentPage = 1; renderLikeUpHistory(); });
likeUpHistoryFilterGivenEl?.addEventListener('change', () => { likeUpHistoryCurrentPage = 1; renderLikeUpHistory(); });
likeUpHistoryFilterReceivedEl?.addEventListener('change', () => { likeUpHistoryCurrentPage = 1; renderLikeUpHistory(); });
document.getElementById('like-up-history-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !likeUpHistoryLoaded) { likeUpHistoryLoaded = true; loadLikeUpHistory(); }
});

async function loadLikeUpHistory() {
  if (!likeUpHistoryListEl) return;
  likeUpHistoryListEl.innerHTML = '読み込み中…';
  try {
    const snap = await getDocs(query(
      collectionGroup(db, 'likes'),
      orderBy('likedAt', 'desc'),
      limit(LIKE_UP_HISTORY_FETCH_LIMIT),
    ));
    latestLikeDocs = snap.docs.map((d) => d.data());
    renderLikeUpHistory();
    resolveOmikujiNames(aggregateLikeUpHistory().map((g) => g.userId), renderLikeUpHistory);
  } catch (e) {
    console.error('[admin] like history load failed', e);
    likeUpHistoryListEl.innerHTML = '読み込みに失敗しました。';
  }
}

// ローカル日付(YYYY-MM-DD)・ユーザー・方向ごとに集計する。giveAmount/receiveAmountは
// 2026-09-19の時限ブースト機能追加時に付けたフィールドなので、それより前のいいねには
// 無い(その場合は基準値の1/2とみなす)。receiverUserIdも同時期の追加なので、それより前の
// いいねはreceiver側の集計に出てこない(集計不能。件数として無視する)。
function aggregateLikeUpHistory() {
  const groups = new Map();
  latestLikeDocs.forEach((d) => {
    const likedAtMs = d.likedAt?.toMillis?.() || 0;
    if (!likedAtMs) return;
    const dayStr = new Date(likedAtMs).toLocaleDateString('sv-SE'); // YYYY-MM-DD
    [
      { userId: d.likerUserId, direction: 'given', amount: d.giveAmount ?? 1 },
      { userId: d.receiverUserId, direction: 'received', amount: d.receiveAmount ?? 2 },
    ].forEach(({ userId, direction, amount }) => {
      if (!userId) return;
      const key = `${userId}_${direction}_${dayStr}`;
      const g = groups.get(key) || { userId, direction, day: dayStr, count: 0, totalUp: 0, latestAtMs: 0 };
      g.count += 1;
      g.totalUp += amount;
      g.latestAtMs = Math.max(g.latestAtMs, likedAtMs);
      groups.set(key, g);
    });
  });
  return [...groups.values()];
}

function renderLikeUpHistory() {
  const keyword = (likeUpHistoryFilterEl?.value || '').trim().toLowerCase();
  const showGiven = likeUpHistoryFilterGivenEl ? likeUpHistoryFilterGivenEl.checked : true;
  const showReceived = likeUpHistoryFilterReceivedEl ? likeUpHistoryFilterReceivedEl.checked : true;

  const grouped = aggregateLikeUpHistory();
  let rows = grouped.map((g) => ({ ...g, userName: lookupOmikujiName(g.userId) })).filter((r) => {
    if (r.direction === 'given' && !showGiven) return false;
    if (r.direction === 'received' && !showReceived) return false;
    if (!keyword) return true;
    return r.userName.toLowerCase().includes(keyword);
  });

  const getter = LIKE_UP_HISTORY_SORT_COLUMNS[likeUpHistorySortKey].get;
  rows = rows.slice().sort((x, y) => {
    const vx = getter(x), vy = getter(y);
    if (vx < vy) return -1 * likeUpHistorySortDir;
    if (vx > vy) return 1 * likeUpHistorySortDir;
    return 0;
  });

  // 集計後の行を表示だけHISTORY_PAGE_SIZE単位でページ分割する。
  const totalPages = Math.max(1, Math.ceil(rows.length / HISTORY_PAGE_SIZE));
  likeUpHistoryCurrentPage = Math.min(Math.max(1, likeUpHistoryCurrentPage), totalPages);
  const pageStart = (likeUpHistoryCurrentPage - 1) * HISTORY_PAGE_SIZE;
  const pageRows = rows.slice(pageStart, pageStart + HISTORY_PAGE_SIZE);

  if (likeUpHistoryCountEl) {
    const totalLabel = latestLikeDocs.length >= LIKE_UP_HISTORY_FETCH_LIMIT
      ? `直近${LIKE_UP_HISTORY_FETCH_LIMIT}件のいいねを`
      : `${latestLikeDocs.length}件のいいねを`;
    likeUpHistoryCountEl.textContent = rows.length === 0
      ? `${totalLabel}${grouped.length}行に集計、うち0行を表示`
      : `${totalLabel}${grouped.length}行に集計、うち${rows.length}行が該当（${pageStart + 1}〜${pageStart + pageRows.length}行目を表示、${likeUpHistoryCurrentPage}/${totalPages}ページ）`;
  }

  if (!likeUpHistoryListEl) return;
  if (rows.length === 0) {
    likeUpHistoryListEl.innerHTML = latestLikeDocs.length === 0
      ? 'いいねの履歴はまだありません。'
      : '条件に一致する履歴がありません。';
    return;
  }

  const sortArrow = (key) => (likeUpHistorySortKey === key ? (likeUpHistorySortDir === 1 ? ' ▲' : ' ▼') : '');
  const headerCells = Object.entries(LIKE_UP_HISTORY_SORT_COLUMNS).map(([key, col]) => `
    <th data-sort-key="${key}" style="white-space:nowrap; cursor:pointer; user-select:none;">${col.label}${sortArrow(key)}</th>
  `).join('');

  const table = document.createElement('table');
  table.className = 'user-table';
  table.innerHTML = `<thead><tr>${headerCells}</tr></thead><tbody></tbody>`;
  const tbody = table.querySelector('tbody');

  const nameCellStyle = 'white-space:nowrap; max-width:120px; overflow:hidden; text-overflow:ellipsis;';

  pageRows.forEach((r) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="${nameCellStyle}" title="${escapeHtml(r.userName)}">
        <span class="admin-user-link" data-omikuji-id="${escapeHtml(r.userId)}" style="cursor:pointer; color:#2a6fdb; text-decoration:underline;">${escapeHtml(r.userName)}</span>
      </td>
      <td style="white-space:nowrap;">${escapeHtml(LIKE_UP_DIRECTION_LABELS[r.direction] || r.direction)}</td>
      <td style="white-space:nowrap;">${r.count}件</td>
      <td style="white-space:nowrap;">${r.totalUp}UP</td>
      <td style="white-space:nowrap;">${escapeHtml(r.day)}</td>
      <td style="white-space:nowrap;">${escapeHtml(fmtTimestamp(r.latestAtMs))}</td>
    `;
    tbody.appendChild(tr);
  });

  table.querySelectorAll('[data-omikuji-id]').forEach((el) => {
    el.addEventListener('click', () => openEditorByOmikujiId(el.dataset.omikujiId));
  });

  table.querySelectorAll('th[data-sort-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sortKey;
      if (likeUpHistorySortKey === key) {
        likeUpHistorySortDir *= -1;
      } else {
        likeUpHistorySortKey = key;
        likeUpHistorySortDir = 1;
      }
      likeUpHistoryCurrentPage = 1;
      renderLikeUpHistory();
    });
  });

  likeUpHistoryListEl.innerHTML = '';
  likeUpHistoryListEl.appendChild(table);

  const pager = buildPagerControls(likeUpHistoryCurrentPage, totalPages, (p) => {
    likeUpHistoryCurrentPage = p;
    renderLikeUpHistory();
  });
  if (pager) likeUpHistoryListEl.appendChild(pager);
}

// ===== 願いの結晶の履歴(2026-11-01追加) =====
// 誰が願いの結晶を交換したか(wishCrystalBuy、08_UPoint)・どの裏面に使ったか(wishCrystalUse、
// 14_GenshinOmikuji/wishCrystal.js)を ukoPointsLog から読んで新しい順に並べる。
// UP取得履歴は直近300件しか読まないので埋もれないよう、種類で絞って別に読む(開いたときだけ)。
// 2026-12-01: UP宝くじの当選で結晶をもらった人(lotteryWin の meta.crystals > 0)も出す。
const WISH_LOG_FETCH_LIMIT = 500;
const wishLogListEl = document.getElementById('wish-log-list');
const wishLogCountEl = document.getElementById('wish-log-count');
let wishLogLoaded = false;
let latestWishLogRows = [];
// 2026-12-04: すべて / 交換(宝くじの当選も含む=入手) / 使用 のタブで切り替える(読み直しはしない)
let wishLogTab = 'all';
document.querySelectorAll('.wish-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    wishLogTab = btn.dataset.wishTab;
    document.querySelectorAll('.wish-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderWishLog(latestWishLogRows);
  });
});
document.getElementById('reload-wish-log-btn')?.addEventListener('click', loadWishLog);
document.getElementById('wish-log-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !wishLogLoaded) { wishLogLoaded = true; loadWishLog(); }
});

async function loadWishLog() {
  if (!wishLogListEl) return;
  wishLogListEl.innerHTML = '読み込み中…';
  try {
    // createdAt で並べる複合インデックスを増やさないよう、種類だけで絞ってブラウザ側で並べ替える
    const snap = await getDocs(query(
      collection(db, 'ukoPointsLog'),
      where('type', 'in', ['wishCrystalBuy', 'wishCrystalUse', 'lotteryWin']),
      limit(WISH_LOG_FETCH_LIMIT),
    ));
    const rows = snap.docs.map((d) => d.data())
      .filter((d) => d.type !== 'lotteryWin' || (d.meta?.crystals || 0) > 0)
      .map((d) => ({ ...d, createdAtMs: d.createdAt?.toMillis?.() ?? 0 }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    renderWishLog(rows);
    resolveOmikujiNames(rows.filter((r) => !r.meta?.userName).map((r) => r.userId), () => renderWishLog(latestWishLogRows));
  } catch (e) {
    console.error('[admin] wish log load failed', e);
    wishLogListEl.innerHTML = '読み込みに失敗しました。';
  }
}

function renderWishLog(rows) {
  latestWishLogRows = rows;
  const buys = rows.filter((r) => r.type === 'wishCrystalBuy').length;
  const uses = rows.filter((r) => r.type === 'wishCrystalUse').length;
  const wins = rows.filter((r) => r.type === 'lotteryWin').length;
  if (wishLogCountEl) wishLogCountEl.textContent = `交換 ${buys}件 ／ 宝くじ ${wins}件 ／ 使用 ${uses}件`;
  rows = rows.filter((r) => wishLogTab === 'all'
    || (wishLogTab === 'use' ? r.type === 'wishCrystalUse' : r.type !== 'wishCrystalUse'));
  if (!rows.length) { wishLogListEl.innerHTML = 'まだ履歴はありません。'; return; }
  const designById = new Map(ALL_CARD_DESIGNS.map((d) => [d.id, d]));
  const table = document.createElement('table');
  table.className = 'user-table';
  table.innerHTML = '<thead><tr><th>日時</th><th>名前</th><th>内容</th><th>裏面</th></tr></thead><tbody></tbody>';
  const tbody = table.querySelector('tbody');
  rows.forEach((r) => {
    // 記録したときの名前(meta.userName)を、ユーザー一覧から見つからないときの予備にする
    const name = lookupOmikujiName(r.userId, r.meta?.userName);
    const isUse = r.type === 'wishCrystalUse';
    const design = isUse ? designById.get(r.meta?.itemId) : null;
    const backCell = isUse
      ? `${design ? `<img src="${escapeHtml(design.url)}" alt="" loading="lazy" style="width:28px; height:47px; object-fit:cover; border-radius:3px; vertical-align:middle; margin-right:6px;">` : ''}${escapeHtml(r.meta?.itemName || r.meta?.itemId || '')}`
      : '';
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="white-space:nowrap;">${escapeHtml(fmtTimestamp(r.createdAtMs))}</td>
      <td style="white-space:nowrap; max-width:140px; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(name)}">
        <span class="admin-user-link" data-omikuji-id="${escapeHtml(r.userId)}" style="cursor:pointer; color:#2a6fdb; text-decoration:underline;">${escapeHtml(name)}</span>
      </td>
      <td style="white-space:nowrap;">${isUse ? '使用'
        : r.type === 'lotteryWin' ? `宝くじ ${escapeHtml(String(r.meta?.drawId || '').replace(/-/g, '/'))} ${escapeHtml(String(r.meta?.tier ?? ''))}等（${r.meta?.crystals}個）`
        : `交換（${-(r.amount || 0)}UP）`}</td>
      <td style="white-space:nowrap;">${backCell}</td>
    `;
    tbody.appendChild(tr);
  });
  table.querySelectorAll('[data-omikuji-id]').forEach((el) => {
    el.addEventListener('click', () => openEditorByOmikujiId(el.dataset.omikujiId));
  });
  wishLogListEl.innerHTML = '';
  wishLogListEl.appendChild(table);
}

// ===== 継続のお守りの履歴(2026-12-31追加) =====
// 願いの結晶の履歴と同じ作り。UP交換所で交換した(streakGuardBuy、08_UPoint)・
// おみくじの引き忘れで自動で使った(streakGuardUse、14_GenshinOmikuji/streakGuard.js)を新しい順に並べる。
// 開いたときだけ読む。
const guardLogListEl = document.getElementById('guard-log-list');
const guardLogCountEl = document.getElementById('guard-log-count');
let guardLogLoaded = false;
let latestGuardLogRows = [];
let guardLogTab = 'all';
document.querySelectorAll('.guard-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    guardLogTab = btn.dataset.guardTab;
    document.querySelectorAll('.guard-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    renderGuardLog(latestGuardLogRows);
  });
});
document.getElementById('reload-guard-log-btn')?.addEventListener('click', loadGuardLog);
document.getElementById('guard-log-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !guardLogLoaded) { guardLogLoaded = true; loadGuardLog(); }
});

async function loadGuardLog() {
  if (!guardLogListEl) return;
  guardLogListEl.innerHTML = '読み込み中…';
  try {
    const snap = await getDocs(query(
      collection(db, 'ukoPointsLog'),
      where('type', 'in', ['streakGuardBuy', 'streakGuardUse']),
      limit(WISH_LOG_FETCH_LIMIT),
    ));
    const rows = snap.docs.map((d) => d.data())
      .map((d) => ({ ...d, createdAtMs: d.createdAt?.toMillis?.() ?? 0 }))
      .sort((a, b) => b.createdAtMs - a.createdAtMs);
    renderGuardLog(rows);
    resolveOmikujiNames(rows.filter((r) => !r.meta?.userName).map((r) => r.userId), () => renderGuardLog(latestGuardLogRows));
  } catch (e) {
    console.error('[admin] streak guard log load failed', e);
    guardLogListEl.innerHTML = '読み込みに失敗しました。';
  }
}

function renderGuardLog(rows) {
  latestGuardLogRows = rows;
  const buys = rows.filter((r) => r.type === 'streakGuardBuy').length;
  const uses = rows.filter((r) => r.type === 'streakGuardUse').length;
  if (guardLogCountEl) guardLogCountEl.textContent = `交換 ${buys}件 ／ 使用 ${uses}件`;
  rows = rows.filter((r) => guardLogTab === 'all'
    || (guardLogTab === 'use' ? r.type === 'streakGuardUse' : r.type !== 'streakGuardUse'));
  if (!rows.length) { guardLogListEl.innerHTML = 'まだ履歴はありません。'; return; }
  const table = document.createElement('table');
  table.className = 'user-table';
  table.innerHTML = '<thead><tr><th>日時</th><th>名前</th><th>内容</th><th>つないだ期間</th></tr></thead><tbody></tbody>';
  const tbody = table.querySelector('tbody');
  rows.forEach((r) => {
    const name = lookupOmikujiName(r.userId, r.meta?.userName);
    const isUse = r.type === 'streakGuardUse';
    const m = r.meta || {};
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="white-space:nowrap;">${escapeHtml(fmtTimestamp(r.createdAtMs))}</td>
      <td style="white-space:nowrap; max-width:140px; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(name)}">
        <span class="admin-user-link" data-omikuji-id="${escapeHtml(r.userId)}" style="cursor:pointer; color:#2a6fdb; text-decoration:underline;">${escapeHtml(name)}</span>
      </td>
      <td style="white-space:nowrap;">${isUse ? `使用（${escapeHtml(String(m.qty || 1))}個）` : `交換（${-(r.amount || 0)}UP）`}</td>
      <td style="white-space:nowrap;">${isUse ? `${escapeHtml(String(m.from || '?'))} → ${escapeHtml(String(m.to || '?'))}（${escapeHtml(String(m.streak || '?'))}日目）` : ''}</td>
    `;
    tbody.appendChild(tr);
  });
  table.querySelectorAll('[data-omikuji-id]').forEach((el) => {
    el.addEventListener('click', () => openEditorByOmikujiId(el.dataset.omikujiId));
  });
  guardLogListEl.innerHTML = '';
  guardLogListEl.appendChild(table);
}

// ===== UP取得履歴（オークション・ミッション、2026-09-19追加） =====
// ukoPointsLog(26_UkoAuction/14_GenshinOmikuji/08_UPointがukoPointsを増やす
// トランザクションと同時に書き込む監査ログ)をそのまま一覧表示する。いいねと違って
// 件数がそこまで多くないので、集計せず1件=1行のまま出す(UP取得履歴（いいね）とは対照的)。
const UP_LOG_HISTORY_FETCH_LIMIT = 300;
const upLogHistoryListEl = document.getElementById('up-log-history-list');
const upLogHistoryCountEl = document.getElementById('up-log-history-count');
const upLogHistoryFilterEl = document.getElementById('up-log-history-filter');
const UP_LOG_TYPE_LABELS = {
  auctionSale: 'オークション売上',
  auctionSaleBonus: '出品者ボーナス(キャンペーン)',
  auctionCashback: '落札キャッシュバック',
  auctionListingBonus: '出品ボーナス',
  missionClaim: 'ミッション報酬',
  auctionListingFee: 'オークション出品手数料', // 1件5UP(2026-10-14追加、金額はマイナス)
  cardSell: '裏面のまとめて売却', // おみくじのダブり売却(2026-10-14追加、1枚10UP)
  adminPenalty: '管理者による差し引き', // サブアカウント対応などで管理者が減らした分(2026-10-10追加、金額はマイナス)
  wishCrystalBuy: '願いの結晶の交換', // UP交換所で願いの結晶を交換(2026-11-01追加、金額はマイナス)
  wishCrystalUse: '願いの結晶の使用', // 願いの結晶で裏面を入手(2026-11-01追加、金額は0)
  streakGuardBuy: '継続のお守りの交換', // UP交換所で継続のお守りを交換(2026-12-30追加、金額はマイナス)
  streakGuardUse: '継続のお守りの使用', // おみくじの引き忘れで自動で使った(2026-12-30追加、金額は0)
  chinchiroFee: 'チンチロ入場料', // UPチンチロ(2026-12-06追加、金額はマイナス。UP取得履歴では最初はチェックを外して表示しない)
  chinchiroResult: 'チンチロ勝ち負け',
  chinchiroPenalty: 'チンチロ途中退出',
  chinchiroItemBuy: 'チンチロの品の交換', // UP交換所のカスタムレート・オート・排出率アップ(2026-12-06追加、金額はマイナス)
};
const upLogTypeFilterEls = Object.fromEntries(
  Object.keys(UP_LOG_TYPE_LABELS).map((type) => [type, document.getElementById(`up-log-history-filter-${type}`)])
);
let latestUpLogDocs = [];
let upLogHistorySortKey = 'createdAt';
let upLogHistorySortDir = -1; // 1=昇順, -1=降順
let upLogHistoryCurrentPage = 1;
let upLogHistoryLoaded = false; // <details>を初めて開いた時だけ読み込む(デフォルト折りたたみのため)
const UP_LOG_HISTORY_SORT_COLUMNS = {
  userName:  { label: '名前',   get: (r) => r.userName.toLowerCase() },
  type:      { label: '種類',   get: (r) => UP_LOG_TYPE_LABELS[r.type] || r.type },
  amount:    { label: '金額',   get: (r) => r.amount },
  detail:    { label: '詳細',   get: (r) => r.detail },
  createdAt: { label: '日時',   get: (r) => r.createdAtMs },
};

document.getElementById('reload-up-log-history-btn')?.addEventListener('click', loadUpLogHistory);
upLogHistoryFilterEl?.addEventListener('input', () => { upLogHistoryCurrentPage = 1; renderUpLogHistory(); });
Object.values(upLogTypeFilterEls).forEach((el) => el?.addEventListener('change', () => { upLogHistoryCurrentPage = 1; renderUpLogHistory(); }));
document.getElementById('up-log-history-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !upLogHistoryLoaded) { upLogHistoryLoaded = true; loadUpLogHistory(); }
});

async function loadUpLogHistory() {
  if (!upLogHistoryListEl) return;
  upLogHistoryListEl.innerHTML = '読み込み中…';
  try {
    const snap = await getDocs(query(
      collection(db, 'ukoPointsLog'),
      orderBy('createdAt', 'desc'),
      limit(UP_LOG_HISTORY_FETCH_LIMIT),
    ));
    latestUpLogDocs = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderUpLogHistory();
    resolveOmikujiNames(latestUpLogDocs.map((d) => d.userId), renderUpLogHistory);
  } catch (e) {
    console.error('[admin] up log history load failed', e);
    upLogHistoryListEl.innerHTML = '読み込みに失敗しました。';
  }
}

// meta(種類ごとに形が違う)から表示用の一言を作る。オークション系はアイテム名、
// ミッションは達成キー(mission.claimKeyそのまま。MISSION_GROUPSをこの画面に
// importしていないため文言化はせず、キー名をそのまま出す)。
function upLogDetailText(d) {
  const meta = d.meta || {};
  if (d.type === 'missionClaim') return meta.claimKey || '';
  if (d.type === 'adminPenalty') return meta.reason || '';
  if (d.type === 'streakGuardUse') return `${meta.qty || 1}個使用（${meta.from || '?'} → ${meta.to || '?'}、${meta.streak || '?'}日目）`;
  if (d.type && d.type.startsWith('chinchiro')) return meta.rate ? `${meta.rate}UP卓` : '';
  return meta.itemName || meta.itemId || '';
}

function renderUpLogHistory() {
  const keyword = (upLogHistoryFilterEl?.value || '').trim().toLowerCase();

  let rows = latestUpLogDocs.map((d) => ({
    userId: d.userId,
    userName: lookupOmikujiName(d.userId),
    type: d.type,
    amount: d.amount || 0,
    detail: upLogDetailText(d),
    createdAtMs: d.createdAt?.toMillis?.() ?? 0,
  })).filter((r) => {
    const typeEl = upLogTypeFilterEls[r.type];
    if (typeEl && !typeEl.checked) return false;
    if (!keyword) return true;
    return r.userName.toLowerCase().includes(keyword);
  });

  const getter = UP_LOG_HISTORY_SORT_COLUMNS[upLogHistorySortKey].get;
  rows = rows.slice().sort((x, y) => {
    const vx = getter(x), vy = getter(y);
    if (vx < vy) return -1 * upLogHistorySortDir;
    if (vx > vy) return 1 * upLogHistorySortDir;
    return 0;
  });

  // 全件取得済みなので、表示だけHISTORY_PAGE_SIZE単位でページ分割する。
  const totalPages = Math.max(1, Math.ceil(rows.length / HISTORY_PAGE_SIZE));
  upLogHistoryCurrentPage = Math.min(Math.max(1, upLogHistoryCurrentPage), totalPages);
  const pageStart = (upLogHistoryCurrentPage - 1) * HISTORY_PAGE_SIZE;
  const pageRows = rows.slice(pageStart, pageStart + HISTORY_PAGE_SIZE);

  if (upLogHistoryCountEl) {
    const totalLabel = latestUpLogDocs.length >= UP_LOG_HISTORY_FETCH_LIMIT
      ? `直近${UP_LOG_HISTORY_FETCH_LIMIT}件中`
      : `${latestUpLogDocs.length}件中`;
    upLogHistoryCountEl.textContent = rows.length === 0
      ? `${totalLabel}0件を表示`
      : `${totalLabel}${rows.length}件が該当（${pageStart + 1}〜${pageStart + pageRows.length}件目を表示、${upLogHistoryCurrentPage}/${totalPages}ページ）`;
  }

  if (!upLogHistoryListEl) return;
  if (rows.length === 0) {
    upLogHistoryListEl.innerHTML = latestUpLogDocs.length === 0
      ? 'UP取得履歴はまだありません。'
      : '条件に一致する履歴がありません。';
    return;
  }

  const sortArrow = (key) => (upLogHistorySortKey === key ? (upLogHistorySortDir === 1 ? ' ▲' : ' ▼') : '');
  const headerCells = Object.entries(UP_LOG_HISTORY_SORT_COLUMNS).map(([key, col]) => `
    <th data-sort-key="${key}" style="white-space:nowrap; cursor:pointer; user-select:none;">${col.label}${sortArrow(key)}</th>
  `).join('');

  const table = document.createElement('table');
  table.className = 'user-table';
  table.innerHTML = `<thead><tr>${headerCells}</tr></thead><tbody></tbody>`;
  const tbody = table.querySelector('tbody');

  const nameCellStyle = 'white-space:nowrap; max-width:120px; overflow:hidden; text-overflow:ellipsis;';
  const detailCellStyle = 'white-space:nowrap; max-width:160px; overflow:hidden; text-overflow:ellipsis;';

  pageRows.forEach((r) => {
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="${nameCellStyle}" title="${escapeHtml(r.userName)}">
        <span class="admin-user-link" data-omikuji-id="${escapeHtml(r.userId)}" style="cursor:pointer; color:#2a6fdb; text-decoration:underline;">${escapeHtml(r.userName)}</span>
      </td>
      <td style="white-space:nowrap;">${escapeHtml(UP_LOG_TYPE_LABELS[r.type] || r.type)}</td>
      <td style="white-space:nowrap;">${r.amount}UP</td>
      <td style="${detailCellStyle}" title="${escapeHtml(r.detail)}">${escapeHtml(r.detail)}</td>
      <td style="white-space:nowrap;">${escapeHtml(fmtTimestamp(r.createdAtMs))}</td>
    `;
    tbody.appendChild(tr);
  });

  table.querySelectorAll('[data-omikuji-id]').forEach((el) => {
    el.addEventListener('click', () => openEditorByOmikujiId(el.dataset.omikujiId));
  });

  table.querySelectorAll('th[data-sort-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sortKey;
      if (upLogHistorySortKey === key) {
        upLogHistorySortDir *= -1;
      } else {
        upLogHistorySortKey = key;
        upLogHistorySortDir = 1;
      }
      upLogHistoryCurrentPage = 1;
      renderUpLogHistory();
    });
  });

  upLogHistoryListEl.innerHTML = '';
  upLogHistoryListEl.appendChild(table);

  const pager = buildPagerControls(upLogHistoryCurrentPage, totalPages, (p) => {
    upLogHistoryCurrentPage = p;
    renderUpLogHistory();
  });
  if (pager) upLogHistoryListEl.appendChild(pager);
}

// ===== うーこオークション キャンペーン管理(2026-09-18追加) =====
// ukoAuctionCampaignsコレクションを直接CRUDする。26_UkoAuction(落札/即決時の
// sellerBonus/bidderBonus)・14_GenshinOmikuji/auction.js(出品時のlistingBonus/
// listingCountBonus)の両方がこのコレクションを読んで自動適用するので、ここでの
// 作成・停止・削除がそのまま両サイトの挙動に反映される(即時反映、両サイトとも
// onSnapshotで購読しているため)。
const CAMPAIGN_TYPE_LABELS = {
  sellerBonus: '出品者ボーナス(落札額×倍率)',
  listingBonus: '出品ボーナス(定額)',
  listingCountBonus: '出品数ボーナス(段階制)',
  bidderBonus: '落札者キャッシュバック(落札額の%還元)',
};
// 種類ごとの既定バナー(99_SharedImage、2026-09-20追加)。26_UkoAuction/script.jsの
// 同名の定数と内容を揃えること(画像を差し替えたら両方直す)。ここではプレビュー表示にだけ使う。
const CAMPAIGN_TYPE_BANNER_URLS = {
  listingBonus: 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/01_Genshin/auction/%E5%87%BA%E5%93%81%E5%8D%B3%E6%99%82%E3%83%9C%E3%83%BC%E3%83%8A%E3%82%B9.png',
  sellerBonus: 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/01_Genshin/auction/%E8%90%BD%E6%9C%AD%E6%99%82%E3%83%9C%E3%83%BC%E3%83%8A%E3%82%B9.png',
  listingCountBonus: 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/01_Genshin/auction/%E5%87%BA%E5%93%81%E6%95%B0%E3%83%9C%E3%83%BC%E3%83%8A%E3%82%B9.png',
  bidderBonus: 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/01_Genshin/auction/%E8%90%BD%E6%9C%AD%E6%99%82%E3%82%AD%E3%83%A3%E3%83%83%E3%82%B7%E3%83%A5%E3%83%90%E3%83%83%E3%82%AF.png',
};
const campaignListEl = document.getElementById('campaign-list');
let latestCampaignsAdmin = [];

// 種類はチェックボックス化してあり(複数選択可)、チェックしたものだけその場で
// 詳細入力欄を出す(1つの<select>で1種類だけ選ぶ方式から2026-09-20に変更)。
// 併せて、チェックした種類の既定バナー(CAMPAIGN_TYPE_BANNER_URLS)もその場で
// プレビュー表示する(バナーURLの個別指定は「変えることがないから」2026-09-20に廃止、
// 種類ごとの既定バナー固定)。
function updateCampaignBannerPreviews() {
  Object.keys(CAMPAIGN_TYPE_LABELS).forEach((type) => {
    const img = document.getElementById(`campaign-banner-preview-${type}`);
    const cb = document.querySelector(`.campaign-type-checkbox[value="${type}"]`);
    if (!img || !cb) return;
    if (cb.checked && CAMPAIGN_TYPE_BANNER_URLS[type]) {
      img.src = CAMPAIGN_TYPE_BANNER_URLS[type];
      img.style.display = 'block';
    } else {
      img.style.display = 'none';
    }
  });
}
document.querySelectorAll('.campaign-type-checkbox').forEach((cb) => {
  cb.addEventListener('change', () => {
    document.getElementById(`campaign-field-${cb.value}`)?.classList.toggle('hidden', !cb.checked);
    updateCampaignBannerPreviews();
  });
});

document.getElementById('reload-campaigns-btn')?.addEventListener('click', loadCampaigns);

async function loadCampaigns() {
  if (!campaignListEl) return;
  campaignListEl.textContent = '読み込み中…';
  try {
    const snap = await getDocs(query(collection(db, 'ukoAuctionCampaigns'), orderBy('createdAt', 'desc')));
    latestCampaignsAdmin = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    renderCampaigns();
  } catch (e) {
    console.error('[admin] campaigns load failed', e);
    campaignListEl.textContent = '読み込みに失敗しました。';
  }
}

function campaignDetailText(c) {
  if (c.type === 'sellerBonus') return `×${c.multiplier}`;
  if (c.type === 'listingBonus') return `+${c.bonusAmount}UP`;
  if (c.type === 'listingCountBonus') return (c.tiers || []).map((t) => `${t.count}件→+${t.bonus}UP`).join(' / ');
  if (c.type === 'bidderBonus') return `${c.rate}%還元`;
  return '';
}

function isCampaignCurrentlyActive(c) {
  if (!c.enabled) return false;
  const now = Date.now();
  return c.startsAt?.toMillis() <= now && now <= c.endsAt?.toMillis();
}

function renderCampaigns() {
  if (!campaignListEl) return;
  if (latestCampaignsAdmin.length === 0) {
    campaignListEl.textContent = 'まだキャンペーンはありません。';
    return;
  }
  campaignListEl.innerHTML = '';
  latestCampaignsAdmin.forEach((c) => {
    const active = isCampaignCurrentlyActive(c);
    const card = document.createElement('div');
    card.className = 'request-card';
    if (!c.enabled) card.style.opacity = '0.55';
    const typeLabel = CAMPAIGN_TYPE_LABELS[c.type] || c.type;
    card.innerHTML = `
      <h4>${escapeHtml(typeLabel)}${active ? '（開催中）' : ''}${c.adminOnly ? '（管理者のみ）' : ''}</h4>
      <div style="font-size:0.78rem; color:var(--muted);">
        ${escapeHtml(campaignDetailText(c))}<br>
        ${fmtTimestamp(c.startsAt)} 〜 ${fmtTimestamp(c.endsAt)}
        ${c.recapMailSentAt ? `<br>✅集計メール送信済み（${fmtTimestamp(c.recapMailSentAt)}、${c.recapMailSentToCount ?? '?'}人）` : ''}
      </div>
      ${CAMPAIGN_TYPE_BANNER_URLS[c.type] ? `<img src="${escapeHtml(CAMPAIGN_TYPE_BANNER_URLS[c.type])}" alt="" style="max-width:200px; max-height:80px; object-fit:contain; margin-top:6px; border:1px solid var(--border); border-radius:4px;">` : ''}
      <div class="btn-row">
        <button class="secondary-btn" data-action="toggle">${c.enabled ? '停止する' : '有効化する'}</button>
        <button class="secondary-btn" data-action="mail">集計メール送信</button>
        <button class="danger-btn" data-action="delete">削除</button>
      </div>
    `;
    card.querySelector('[data-action="toggle"]').addEventListener('click', async () => {
      try {
        await updateDoc(doc(db, 'ukoAuctionCampaigns', c.id), { enabled: !c.enabled });
        loadCampaigns();
      } catch (e) {
        console.error('[admin] campaign toggle failed', e);
        alert('操作に失敗しました。');
      }
    });
    card.querySelector('[data-action="mail"]')?.addEventListener('click', () => sendCampaignRecapMail(c));
    card.querySelector('[data-action="delete"]').addEventListener('click', async () => {
      if (!confirm(`キャンペーン「${typeLabel}」（${campaignDetailText(c)}、${fmtTimestamp(c.startsAt)}〜${fmtTimestamp(c.endsAt)}）を削除しますか？（元に戻せません）`)) return;
      try {
        await deleteDoc(doc(db, 'ukoAuctionCampaigns', c.id));
        loadCampaigns();
      } catch (e) {
        console.error('[admin] campaign delete failed', e);
        alert('削除に失敗しました。');
      }
    });
    campaignListEl.appendChild(card);
  });
}

// ===== キャンペーンごとの集計メール送信(2026-09-20追加) =====
// 「今回」= このキャンペーン(campaignId)由来のukoPointsLogだけをuserIdごとに合計。
// 「累計」= 同じtype(例: sellerBonus)の過去〜現在の全開催分を合わせてuserIdごとに
// 合計したもの(同じキャンペーン種類を何度も開催する運用のため、稼いだ実感を
// 「今回いくら」だけでなく「このボーナスで通算いくら」でも伝えたい、という要望から)。
// **UPの実際の付与はこのメールが担う(2026-09-20変更)**: 4種類とも出品/落札確定の
// 時点ではukoPointsLogに記録するだけでukoPointsは増やしておらず、このメールの
// rewardsフィールド(claimMail/feed.jsが「受け取る」操作でincrementする)で初めて
// 加算される。そのため同じキャンペーンに対してこの関数を2回送ると二重付与になる
// ——campaign doc側にrecapMailSentAt/recapMailSentToCountを記録し、送信済みなら
// 強めの警告を出してから確認を取る(誤操作防止。完全なブロックはしない=本当に
// 追加分だけ再送したいケースもあり得るため)。
async function sendCampaignRecapMail(c) {
  const typeLabel = CAMPAIGN_TYPE_LABELS[c.type] || c.type;
  try {
    const thisSnap = await getDocs(query(collection(db, 'ukoPointsLog'), where('meta.campaignId', '==', c.id)));
    const thisTotals = new Map(); // userId -> amount
    thisSnap.docs.forEach((d) => {
      const { userId, amount } = d.data();
      thisTotals.set(userId, (thisTotals.get(userId) || 0) + (amount || 0));
    });

    if (thisTotals.size === 0) {
      alert('このキャンペーンで獲得したUPの記録がまだありません。');
      return;
    }

    const cumSnap = await getDocs(query(collection(db, 'ukoPointsLog'), where('meta.campaignType', '==', c.type)));
    const cumTotals = new Map();
    cumSnap.docs.forEach((d) => {
      const { userId, amount } = d.data();
      cumTotals.set(userId, (cumTotals.get(userId) || 0) + (amount || 0));
    });

    const confirmMsg = c.recapMailSentAt
      ? `⚠️このキャンペーンは${fmtTimestamp(c.recapMailSentAt)}に集計メールを送信済みです。再送すると対象者に二重にUPが付与されます。本当に「${typeLabel}」の結果メールを${thisTotals.size}人に再送しますか？`
      : `「${typeLabel}」の結果メールを${thisTotals.size}人に送信します。メールの「受け取る」操作でUPが実際に付与されます。よろしいですか？`;
    if (!confirm(confirmMsg)) return;

    const expiresAt = Timestamp.fromMillis(Date.now() + 30 * 24 * 60 * 60 * 1000);
    const period = `${fmtTimestamp(c.startsAt)} 〜 ${fmtTimestamp(c.endsAt)}`;

    await Promise.all([...thisTotals.entries()].map(([userId, thisAmt]) => {
      const cumAmt = cumTotals.get(userId) || thisAmt;
      const message = `『${typeLabel}』キャンペーン（${period}）の結果、+${thisAmt}UP獲得しました！\n（このタイプのボーナス累計: +${cumAmt}UP）\n下の「受け取る」ボタンからUPを受け取ってください。`;
      return addDoc(collection(db, 'omikujiMailBroadcasts'), {
        title: `🎉 ${typeLabel}キャンペーン結果`,
        message,
        rewards: [{ field: 'ukoPoints', amount: thisAmt }],
        target: { type: 'users', userIds: [userId] },
        expiresAt,
        createdAt: serverTimestamp(),
      });
    }));

    await updateDoc(doc(db, 'ukoAuctionCampaigns', c.id), {
      recapMailSentAt: serverTimestamp(),
      recapMailSentToCount: thisTotals.size,
    });
    loadCampaigns();

    alert(`${thisTotals.size}人に送信しました。`);
  } catch (e) {
    console.error('[admin] campaign recap mail failed', e);
    alert('送信に失敗しました。');
  }
}

// 種類はチェックボックスで複数選択できる(2026-09-20〜)。チェックした種類の数だけ
// キャンペーンを作成する(名前・開始日時・開催日数・バナー・管理者限定は全種類共通、
// 倍率/定額/段階/還元率だけ種類ごとに個別入力)。どれか1つでも入力不備があれば
// その場でエラーにして全体を中断する(一部だけ作成される中途半端な状態を避ける)。
document.getElementById('campaign-create-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msgEl = document.getElementById('campaign-create-msg');
  msgEl.classList.remove('ok', 'error');

  const checkedTypes = [...document.querySelectorAll('.campaign-type-checkbox:checked')].map((cb) => cb.value);
  const startsRaw = document.getElementById('campaign-starts').value;
  const days = Number(document.getElementById('campaign-days').value);
  const startsAtMs = startsRaw ? new Date(startsRaw).getTime() : NaN;

  if (checkedTypes.length === 0) {
    msgEl.textContent = '種類を1つ以上チェックしてください。';
    msgEl.classList.add('error');
    return;
  }
  if (!Number.isFinite(startsAtMs) || !Number.isFinite(days) || days < 1) {
    msgEl.textContent = '開始日時・開催日数を入力してください。';
    msgEl.classList.add('error');
    return;
  }
  const endsAtMs = startsAtMs + days * 24 * 60 * 60 * 1000;

  const adminOnly = document.getElementById('campaign-admin-only').checked;

  const campaignDataList = [];
  for (const type of checkedTypes) {
    const data = {
      type, enabled: true,
      startsAt: Timestamp.fromMillis(startsAtMs),
      endsAt: Timestamp.fromMillis(endsAtMs),
      adminOnly,
      createdAt: serverTimestamp(),
    };

    if (type === 'sellerBonus') {
      const multiplier = Number(document.getElementById('campaign-multiplier').value);
      if (!Number.isFinite(multiplier) || multiplier <= 1) {
        msgEl.textContent = '出品者ボーナス: 倍率は1より大きい数値を入力してください。';
        msgEl.classList.add('error');
        return;
      }
      data.multiplier = multiplier;
    } else if (type === 'listingBonus') {
      const bonusAmount = Number(document.getElementById('campaign-bonusAmount').value);
      if (!Number.isInteger(bonusAmount) || bonusAmount < 1) {
        msgEl.textContent = '出品ボーナス: 出品時にもらえるUPを入力してください。';
        msgEl.classList.add('error');
        return;
      }
      data.bonusAmount = bonusAmount;
    } else if (type === 'listingCountBonus') {
      const tiers = [];
      for (let i = 1; i <= 5; i++) {
        const count = Number(document.getElementById(`campaign-tier-count-${i}`).value);
        const bonus = Number(document.getElementById(`campaign-tier-bonus-${i}`).value);
        if (Number.isInteger(count) && count > 0 && Number.isInteger(bonus) && bonus > 0) tiers.push({ count, bonus });
      }
      if (!tiers.length) {
        msgEl.textContent = '出品数ボーナス: 段階設定を1つ以上入力してください。';
        msgEl.classList.add('error');
        return;
      }
      tiers.sort((a, b) => a.count - b.count);
      data.tiers = tiers;
    } else if (type === 'bidderBonus') {
      const rate = Number(document.getElementById('campaign-rate').value);
      if (!Number.isFinite(rate) || rate <= 0) {
        msgEl.textContent = '落札者キャッシュバック: 還元率を入力してください。';
        msgEl.classList.add('error');
        return;
      }
      data.rate = rate;
    }

    campaignDataList.push(data);
  }

  try {
    await Promise.all(campaignDataList.map((data) => addDoc(collection(db, 'ukoAuctionCampaigns'), data)));
    msgEl.textContent = campaignDataList.length > 1
      ? `キャンペーンを${campaignDataList.length}件作成しました！`
      : 'キャンペーンを作成しました！';
    msgEl.classList.add('ok');
    document.getElementById('campaign-create-form').reset();
    Object.keys(CAMPAIGN_TYPE_LABELS).forEach((t) => {
      document.getElementById(`campaign-field-${t}`)?.classList.add('hidden');
    });
    updateCampaignBannerPreviews();
    loadCampaigns();
  } catch (err) {
    console.error('[admin] campaign create failed', err);
    msgEl.textContent = `作成に失敗しました（${err.code || err.message}）`;
    msgEl.classList.add('error');
  }
});

// ===== ユーザー一覧（最終更新順、登録・未登録どちらも） =====
const accountsListEl = document.getElementById('accounts-list');
const accountsCountEl = document.getElementById('accounts-count');
const accountsFilterEl = document.getElementById('accounts-filter');
const accountsFilterRegisteredEl = document.getElementById('accounts-filter-registered');
const accountsFilterUnregisteredEl = document.getElementById('accounts-filter-unregistered');
const accountsFilterCardBackEl = document.getElementById('accounts-filter-cardback');
const accountsFilterStorageEl = document.getElementById('accounts-filter-storage');
const accountsFilterSavedAnyEl = document.getElementById('accounts-filter-savedimage-any');
const accountsFilterFbRegisteredEl = document.getElementById('accounts-filter-fb-registered');
const accountsFilterFbMatchedEl = document.getElementById('accounts-filter-fb-matched');
const accountsFilterFbWantPartnerEl = document.getElementById('accounts-filter-fb-want-partner');
let allAccounts = [];
let accountsSortKey = null;
let accountsSortDir = 1; // 1=昇順, -1=降順
let accountsCurrentPage = 1;

const ROLE_LABELS = { general: '一般', debugger: 'デバッガー', admin: '管理者' };

// 列ごとに「ソート用の値(get)」と「セルの表示HTML(render)」を持たせる。
// renderを省略した列はgetの値をそのままエスケープして表示する。
const ACCOUNTS_SORT_COLUMNS = {
  name:      { label: '名前',         width: '20%',  get: (r) => r.u.name || '', render: (r) => escapeHtml(r.u.name || '(無記名)') },
  loginId:   { label: '登録ID',       width: '18%',  get: (r) => r.a.loginId || '', render: (r) => escapeHtml(r.a.loginId || '-') },
  role:      { label: 'ロール',       width: '1%',   get: (r) => r.a.role || 'general', render: (r) => escapeHtml(ROLE_LABELS[r.a.role] || r.a.role) },
  birthday:  { label: '誕生日',       width: '20%',  get: (r) => r.u.birthday || '', render: (r) => escapeHtml(r.u.birthday || '-') },
  updatedAt: { label: '最終更新日時', width: '1%',   get: (r) => r.u.updatedAt?.toMillis?.() ?? 0, render: (r) => fmtTimestamp(r.u.updatedAt) },
  bronze:    { label: '銅',           width: '1%',   get: (r) => r.counts.bronze },
  silver:    { label: '銀',           width: '1%',   get: (r) => r.counts.silver },
  gold:      { label: '金',           width: '1%',   get: (r) => r.counts.gold },
  legend:    { label: '虹',           width: '1%',   get: (r) => r.counts.legend },
  given:     { label: 'アゲ',         width: '1%',   get: (r) => r.u.totalLikesGiven ?? 0 },
  received:  { label: 'モラ',         width: '1%',   get: (r) => r.u.totalLikesReceived ?? 0 },
  cardBackCount: {
    label: '裏面所持数', width: '1%',
    get: (r) => Object.values(normalizeCardBacks(r.u.cardBacks)).reduce((sum, n) => sum + (n || 0), 0),
  },
  cardBackEquipped: {
    label: '裏面設定中', width: '1%',
    get: (r) => (r.u.equippedCardBackId ? 1 : 0),
    render: (r) => (r.u.equippedCardBackId ? '✅' : ''),
  },
  savedImages: {
    label: '画像保存', width: '1%',
    get: (r) => (r.hasSavedImages ? 1 : 0),
    render: (r) => (r.hasSavedImages ? '✅' : ''),
  },
  storageImageCount: {
    label: '画像保管庫', width: '1%',
    get: (r) => r.storageImageCount || 0,
  },
  friendBoardPost: {
    label: 'FB登録', width: '1%',
    get: (r) => (r.hasFriendBoardPost ? 1 : 0),
    render: (r) => (r.hasFriendBoardPost ? '✅' : ''),
  },
  friendBoardName: {
    label: 'FB名前', width: '14%',
    get: (r) => r.friendBoardName || '',
    render: (r) => escapeHtml(r.friendBoardName || '-'),
  },
  friendBoardGenshinUid: {
    label: 'FB原神UID', width: '10%',
    get: (r) => r.friendBoardGenshinUid || '',
    render: (r) => escapeHtml(r.friendBoardGenshinUid || '-'),
  },
  campaignUp: {
    label: 'キャンペーン取得UP', width: '1%',
    get: (r) => r.campaignUp || 0,
  },
  friendBoardMatchCount: {
    label: 'マッチング数', width: '1%',
    get: (r) => r.friendBoardMatchCount || 0,
  },
  friendBoardWantPartner: {
    label: '恋人希望', width: '1%',
    get: (r) => (r.friendBoardWantPartner ? 1 : 0),
    render: (r) => (r.friendBoardWantPartner ? '✅' : ''),
  },
  friendBoardGender: {
    label: 'FB性別', width: '1%',
    get: (r) => r.friendBoardGender || '',
    render: (r) => escapeHtml(r.friendBoardGender ? formatFieldValue('gender', r.friendBoardGender, 'ja') : '-'),
  },
};

// 表示する列の選択状態(この管理画面を開いているブラウザだけのローカル設定)。
// 列が増えて表が窮屈になってきたため、使わない列を個別に隠せるようにしてある。
const ACCOUNTS_VISIBLE_COLS_KEY = 'adminAccountsVisibleColumns';
// 追加時点では表が窮屈にならないよう、初期状態は非表示にしておきたい列。
// (ローカル設定で明示的にON/OFFされれば以後はそちらが優先される)
const ACCOUNTS_DEFAULT_HIDDEN_COLUMNS = new Set(['cardBackEquipped']);
function loadVisibleColumns() {
  try {
    const saved = JSON.parse(localStorage.getItem(ACCOUNTS_VISIBLE_COLS_KEY) || '{}');
    const result = {};
    Object.keys(ACCOUNTS_SORT_COLUMNS).forEach((key) => {
      if (key in saved) { result[key] = saved[key] !== false; return; }
      result[key] = !ACCOUNTS_DEFAULT_HIDDEN_COLUMNS.has(key);
    });
    return result;
  } catch (e) {
    const result = {};
    Object.keys(ACCOUNTS_SORT_COLUMNS).forEach((key) => { result[key] = !ACCOUNTS_DEFAULT_HIDDEN_COLUMNS.has(key); });
    return result;
  }
}
function saveVisibleColumns(cols) {
  try { localStorage.setItem(ACCOUNTS_VISIBLE_COLS_KEY, JSON.stringify(cols)); } catch (e) {}
}
let accountsVisibleColumns = loadVisibleColumns();

const columnTogglesEl = document.getElementById('accounts-column-toggles');
function renderColumnToggles() {
  columnTogglesEl.innerHTML = Object.entries(ACCOUNTS_SORT_COLUMNS).map(([key, col]) => `
    <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.82rem;">
      <input type="checkbox" data-col-key="${key}" ${accountsVisibleColumns[key] ? 'checked' : ''}>
      ${escapeHtml(col.label)}
    </label>
  `).join('');
  columnTogglesEl.querySelectorAll('input[data-col-key]').forEach((cb) => {
    cb.addEventListener('change', () => {
      accountsVisibleColumns[cb.dataset.colKey] = cb.checked;
      saveVisibleColumns(accountsVisibleColumns);
      renderAccounts(accountsFilterEl.value);
    });
  });
}
renderColumnToggles();

// ===== 詳細フィルター: ロール・画像メーカー系(個別) =====
// どちらも「未選択(空)=絞り込みなし」を基本にしたいが、ロールだけは
// 3種とも触っていない初期状態で「全ロール表示」にしたいので、初期値は全チェック済みにする。
let accountsFilterRoleSet = new Set(Object.keys(ROLE_LABELS));
let accountsFilterSavedSiteSet = new Set();

// フィルターのチェックボックスでは画面メーカー(原神/スタレ/魔女会)を1つにまとめる
// (編集画面の内訳表示(renderSavedImages)ではSAVED_IMAGE_SITESをそのまま使うので、
// そちらは3サイトのまま個別表示される)。
const PLAY_MAKER_SITE_IDS = ['playMakerGenshin', 'playMakerStarrail', 'playMakerMajokai'];
const SAVED_IMAGE_FILTER_OPTIONS = [
  ...SAVED_IMAGE_SITES.filter((site) => !PLAY_MAKER_SITE_IDS.includes(site.id))
    .map((site) => ({ id: site.id, label: site.label, siteIds: [site.id] })),
  { id: 'playMaker', label: '画面メーカー', siteIds: PLAY_MAKER_SITE_IDS },
];
const SAVED_IMAGE_FILTER_OPTION_BY_ID = new Map(SAVED_IMAGE_FILTER_OPTIONS.map((o) => [o.id, o]));

const filterRolesEl = document.getElementById('accounts-filter-roles');
function renderFilterRoleToggles() {
  filterRolesEl.innerHTML = Object.entries(ROLE_LABELS).map(([key, label]) => `
    <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.82rem;">
      <input type="checkbox" data-role-key="${key}" ${accountsFilterRoleSet.has(key) ? 'checked' : ''}>
      ${escapeHtml(label)}
    </label>
  `).join('');
  filterRolesEl.querySelectorAll('input[data-role-key]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) accountsFilterRoleSet.add(cb.dataset.roleKey);
      else accountsFilterRoleSet.delete(cb.dataset.roleKey);
      accountsCurrentPage = 1;
      renderAccounts(accountsFilterEl.value);
    });
  });
}
renderFilterRoleToggles();

const filterSavedSitesEl = document.getElementById('accounts-filter-savedimage-sites');
function renderFilterSavedSiteToggles() {
  filterSavedSitesEl.innerHTML = SAVED_IMAGE_FILTER_OPTIONS.map((opt) => `
    <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.82rem;">
      <input type="checkbox" data-site-key="${opt.id}" ${accountsFilterSavedSiteSet.has(opt.id) ? 'checked' : ''}>
      ${escapeHtml(opt.label)}
    </label>
  `).join('');
  filterSavedSitesEl.querySelectorAll('input[data-site-key]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) accountsFilterSavedSiteSet.add(cb.dataset.siteKey);
      else accountsFilterSavedSiteSet.delete(cb.dataset.siteKey);
      accountsCurrentPage = 1;
      renderAccounts(accountsFilterEl.value);
    });
  });
}
renderFilterSavedSiteToggles();

// フレンド承認板の性別フィルター(未選択=絞り込みなし、savedImageサイトと同じ考え方)。
// 選択肢のラベルはfields.jsのformatFieldValueをそのまま使い、'male'/'female'という
// キー自体はfields.js側のOPTION_LABELSを直接importせず、値渡しで文言だけ借りる。
const FB_GENDER_FILTER_OPTIONS = ['male', 'female'].map((key) => ({ id: key, label: formatFieldValue('gender', key, 'ja') }));
let accountsFilterFbGenderSet = new Set();
const filterFbGendersEl = document.getElementById('accounts-filter-fb-genders');
function renderFilterFbGenderToggles() {
  filterFbGendersEl.innerHTML = FB_GENDER_FILTER_OPTIONS.map((opt) => `
    <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.82rem;">
      <input type="checkbox" data-fb-gender-key="${opt.id}" ${accountsFilterFbGenderSet.has(opt.id) ? 'checked' : ''}>
      ${escapeHtml(opt.label)}（FB）
    </label>
  `).join('');
  filterFbGendersEl.querySelectorAll('input[data-fb-gender-key]').forEach((cb) => {
    cb.addEventListener('change', () => {
      if (cb.checked) accountsFilterFbGenderSet.add(cb.dataset.fbGenderKey);
      else accountsFilterFbGenderSet.delete(cb.dataset.fbGenderKey);
      accountsCurrentPage = 1;
      renderAccounts(accountsFilterEl.value);
    });
  });
}
renderFilterFbGenderToggles();

[accountsFilterFbRegisteredEl, accountsFilterFbMatchedEl, accountsFilterFbWantPartnerEl].forEach((el) => {
  el.addEventListener('change', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });
});

document.getElementById('reload-accounts-btn').addEventListener('click', loadAccounts);
// 「ユーザー一覧」を初めて開いた時だけ読み込む(以後は「再読み込み」ボタンで更新)
let accountsLoaded = false;
document.getElementById('accounts-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !accountsLoaded) { accountsLoaded = true; loadAccounts(); }
});
accountsFilterEl.addEventListener('input', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });
accountsFilterRegisteredEl.addEventListener('change', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });
accountsFilterUnregisteredEl.addEventListener('change', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });
accountsFilterCardBackEl.addEventListener('change', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });
accountsFilterStorageEl.addEventListener('change', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });
accountsFilterSavedAnyEl.addEventListener('change', () => { accountsCurrentPage = 1; renderAccounts(accountsFilterEl.value); });

async function loadAccounts() {
  accountsLoaded = true;
  accountsListEl.innerHTML = '読み込み中…';
  accountsCurrentPage = 1;

  const [usersSnap, linkSnap, roleSnap, savedImagesSnap, storageImagesSnap, friendBoardPostsSnap, friendBoardProfilesSnap, friendBoardApplicationsSnap, upLogSnap] = await Promise.all([
    getDocs(query(collection(db, 'omikujiUsers'), orderBy('updatedAt', 'desc'))),
    getDocs(collection(db, 'accountLinks')),
    getDocs(collection(db, 'sharedUserRoles')),
    getDocs(collection(db, 'savedProfileImages')),
    getDocs(collection(db, 'screenshotStorageImages')),
    getDocs(collection(db, 'friendBoardPosts')),
    getDocs(collection(db, 'friendBoardProfiles')),
    getDocs(collection(db, 'friendBoardApplications')),
    // 一覧で使うのはキャンペーン由来のUP合計だけなので、その種類の履歴だけ読む(2026-10-27)
    getDocs(query(collection(db, 'ukoPointsLog'), where('type', 'in', ['auctionSaleBonus', 'auctionCashback', 'auctionListingBonus']))),
  ]);

  // キャンペーン取得UP(2026-09-20追加) = ukoPointsLogのうちmeta.campaignTypeを持つ
  // エントリ(auctionSaleBonus/auctionCashback/auctionListingBonus、いずれもキャンペーン
  // 由来)をuserIdごとに合計した、全期間・全キャンペーン種類を通算した値。種類ごとの
  // 内訳(今回/累計)は編集画面のUP獲得方法欄で見られるので、一覧ではまとめた合計だけ出す。
  const campaignUpByOmikujiId = new Map();
  upLogSnap.docs.forEach((d) => {
    const { userId, amount, meta } = d.data();
    if (!meta?.campaignType) return;
    campaignUpByOmikujiId.set(userId, (campaignUpByOmikujiId.get(userId) || 0) + (amount || 0));
  });

  const linkByOmikujiId = new Map();
  linkSnap.docs.forEach((linkDoc) => {
    const link = linkDoc.data();
    if (link.omikujiUserId) linkByOmikujiId.set(link.omikujiUserId, { ...link, authUid: linkDoc.id });
  });

  const roleByOmikujiId = new Map();
  roleSnap.docs.forEach((roleDoc) => roleByOmikujiId.set(roleDoc.id, roleDoc.data().role || 'general'));

  // 原神フレンド承認板(25_FriendBoard)。friendBoardPosts/{userId}はomikujiUsersと同じ
  // 共有匿名ID(genshinOmikuji_userId)をドキュメントIDにしているので、そのまま存在確認
  // だけで「登録あり」列を出せる(詳細な中身は編集画面を開いた時に個別取得する)。
  const hasFriendBoardPostSet = new Set(friendBoardPostsSnap.docs.map((d) => d.id));

  // friendBoardProfiles/{userId}(可視性設定に関係ない生データ)からニックネーム・性別・
  // 「恋人がほしい」希望の有無を拾う。いずれも編集画面の「フレンド承認板」タブと
  // 同じデータソース(生のgender/friendPreference配列, wantPartnerキー)。
  const friendBoardNameByOmikujiId = new Map();
  const friendBoardGenderByOmikujiId = new Map();
  const friendBoardGenshinUidByOmikujiId = new Map();
  const friendBoardWantPartnerSet = new Set();
  friendBoardProfilesSnap.docs.forEach((d) => {
    const data = d.data() || {};
    if (data.displayName) friendBoardNameByOmikujiId.set(d.id, data.displayName);
    if (data.gender) friendBoardGenderByOmikujiId.set(d.id, data.gender);
    if (data.genshinUid) friendBoardGenshinUidByOmikujiId.set(d.id, data.genshinUid);
    if (Array.isArray(data.friendPreference) && data.friendPreference.includes('wantPartner')) {
      friendBoardWantPartnerSet.add(d.id);
    }
  });

  // マッチング数 = 承認済み(accepted)の申請に、出品者・申請者どちらかとして関わった件数
  // (25_FriendBoardの「やり取り」タブに出てくる相手の数と同じ数え方)。
  const friendBoardMatchCountByOmikujiId = new Map();
  friendBoardApplicationsSnap.docs.forEach((d) => {
    const app = d.data() || {};
    if (app.status !== 'accepted') return;
    [app.postOwnerUserId, app.applicantUserId].forEach((uid) => {
      if (!uid) return;
      friendBoardMatchCountByOmikujiId.set(uid, (friendBoardMatchCountByOmikujiId.get(uid) || 0) + 1);
    });
  });

  // savedProfileImages/{omikujiUserId}は{ [siteId]: {url, updatedAt} }なので、
  // 一覧の列自体は「1つでも画像メーカー系サイトに保存しているか」だけ見せる
  // (サイトごとの内訳は個別編集画面の「画像メーカー」タブで見られるため)。
  // フィルターではサイト個別の絞り込みも使いたいので、サイトIDのSetも持っておく。
  const hasSavedImagesSet = new Set();
  const savedImageSitesByOmikujiId = new Map();
  savedImagesSnap.docs.forEach((d) => {
    const data = d.data() || {};
    if (Object.keys(data).length > 0) hasSavedImagesSet.add(d.id);
    const siteIds = new Set(
      SAVED_IMAGE_SITES.map((site) => site.id).filter((id) => data[id] && data[id].url)
    );
    if (siteIds.size > 0) savedImageSitesByOmikujiId.set(d.id, siteIds);
  });

  // 17_storage(画像保管庫)。screenshotStorageImages/{imageId}はownerUid(=Firebase Authのuid)
  // 単位のドキュメントなので、accountLinksのauthUidをキーに件数を集計する。
  const storageImageCountByAuthUid = new Map();
  storageImagesSnap.docs.forEach((d) => {
    const ownerUid = d.data()?.ownerUid;
    if (!ownerUid) return;
    storageImageCountByAuthUid.set(ownerUid, (storageImageCountByAuthUid.get(ownerUid) || 0) + 1);
  });

  // 名前の逆引き用(実績0件の人も含めた全員分)。読み込み済みの履歴は名前を出し直す
  omikujiNameById.clear();
  usersSnap.docs.forEach((userDoc) => {
    const name = userDoc.data().name;
    if (name) omikujiNameById.set(userDoc.id, name);
  });
  if (latestAuctionHistory.length) renderAuctionHistory();
  if (latestUpLogDocs.length) renderUpLogHistory();
  if (latestLikeDocs.length) renderLikeUpHistory();
  if (latestWishLogRows.length) renderWishLog(latestWishLogRows);
  if (latestGuardLogRows.length) renderGuardLog(latestGuardLogRows);

  allAccounts = usersSnap.docs
    .filter((userDoc) => (userDoc.data().achStats?.totalCount || 0) > 0)
    .map((userDoc) => {
      const link = linkByOmikujiId.get(userDoc.id);
      return {
        omikujiUserId: userDoc.id,
        authUid: link?.authUid || null,
        loginId: link?.loginId || '',
        isRegistered: !!link,
        role: roleByOmikujiId.get(userDoc.id) || 'general',
        omikujiData: userDoc.data(),
        hasSavedImages: hasSavedImagesSet.has(userDoc.id),
        savedImageSiteIds: savedImageSitesByOmikujiId.get(userDoc.id) || new Set(),
        storageImageCount: link?.authUid ? (storageImageCountByAuthUid.get(link.authUid) || 0) : 0,
        hasFriendBoardPost: hasFriendBoardPostSet.has(userDoc.id),
        friendBoardName: friendBoardNameByOmikujiId.get(userDoc.id) || '',
        friendBoardGender: friendBoardGenderByOmikujiId.get(userDoc.id) || '',
        friendBoardGenshinUid: friendBoardGenshinUidByOmikujiId.get(userDoc.id) || '',
        campaignUp: campaignUpByOmikujiId.get(userDoc.id) || 0,
        friendBoardMatchCount: friendBoardMatchCountByOmikujiId.get(userDoc.id) || 0,
        friendBoardWantPartner: friendBoardWantPartnerSet.has(userDoc.id),
      };
    });

  renderAccounts(accountsFilterEl.value);
}

function renderAccounts(filterText) {
  const needle = (filterText || '').trim().toLowerCase();
  const showRegistered = accountsFilterRegisteredEl.checked;
  const showUnregistered = accountsFilterUnregisteredEl.checked;

  const filtered = allAccounts.filter((a) => {
    if (a.isRegistered && !showRegistered) return false;
    if (!a.isRegistered && !showUnregistered) return false;
    if (!accountsFilterRoleSet.has(a.role)) return false;
    if (accountsFilterCardBackEl.checked && !a.omikujiData?.equippedCardBackId) return false;
    if (accountsFilterStorageEl.checked && !(a.storageImageCount > 0)) return false;
    if (accountsFilterSavedAnyEl.checked && !a.hasSavedImages) return false;
    if (accountsFilterSavedSiteSet.size > 0) {
      const hasAnySelectedSite = [...accountsFilterSavedSiteSet].some((optionId) => {
        const opt = SAVED_IMAGE_FILTER_OPTION_BY_ID.get(optionId);
        return opt && opt.siteIds.some((siteId) => a.savedImageSiteIds.has(siteId));
      });
      if (!hasAnySelectedSite) return false;
    }
    if (accountsFilterFbRegisteredEl.checked && !a.hasFriendBoardPost) return false;
    if (accountsFilterFbMatchedEl.checked && !(a.friendBoardMatchCount > 0)) return false;
    if (accountsFilterFbWantPartnerEl.checked && !a.friendBoardWantPartner) return false;
    if (accountsFilterFbGenderSet.size > 0 && !accountsFilterFbGenderSet.has(a.friendBoardGender)) return false;
    if (!needle) return true;
    return a.loginId.toLowerCase().includes(needle)
      || (a.omikujiData?.name || '').toLowerCase().includes(needle)
      || (a.friendBoardName || '').toLowerCase().includes(needle);
  });

  if (filtered.length === 0) {
    accountsCountEl.textContent = `0 / ${allAccounts.length} 件（最終更新が新しい順）`;
    accountsListEl.innerHTML = '該当するユーザーがいません。';
    return;
  }

  let rows = filtered.map((a) => ({
    a, u: a.omikujiData, counts: countByRarity(a.omikujiData.achievements), hasSavedImages: a.hasSavedImages,
    storageImageCount: a.storageImageCount, hasFriendBoardPost: a.hasFriendBoardPost,
    friendBoardName: a.friendBoardName, friendBoardMatchCount: a.friendBoardMatchCount,
    friendBoardWantPartner: a.friendBoardWantPartner, friendBoardGender: a.friendBoardGender,
    friendBoardGenshinUid: a.friendBoardGenshinUid, campaignUp: a.campaignUp,
  }));

  if (accountsSortKey) {
    const getter = ACCOUNTS_SORT_COLUMNS[accountsSortKey].get;
    rows = rows.slice().sort((x, y) => {
      const vx = getter(x), vy = getter(y);
      if (vx < vy) return -1 * accountsSortDir;
      if (vx > vy) return 1 * accountsSortDir;
      return 0;
    });
  }

  // 全件無制限で読み込んでいるので、表示だけACCOUNTS_PAGE_SIZE単位でページ分割する
  const totalPages = Math.max(1, Math.ceil(rows.length / ACCOUNTS_PAGE_SIZE));
  accountsCurrentPage = Math.min(Math.max(1, accountsCurrentPage), totalPages);
  const pageStart = (accountsCurrentPage - 1) * ACCOUNTS_PAGE_SIZE;
  const pageRows = rows.slice(pageStart, pageStart + ACCOUNTS_PAGE_SIZE);

  accountsCountEl.textContent = `${filtered.length} / ${allAccounts.length} 件（最終更新が新しい順、${pageStart + 1}〜${pageStart + pageRows.length}件目を表示、${accountsCurrentPage}/${totalPages}ページ）`;

  const sortArrow = (key) => (accountsSortKey === key ? (accountsSortDir === 1 ? ' ▲' : ' ▼') : '');
  const visibleColumnEntries = Object.entries(ACCOUNTS_SORT_COLUMNS).filter(([key]) => accountsVisibleColumns[key]);
  const headerCells = visibleColumnEntries.map(([key, col]) => `
    <th data-sort-key="${key}" style="width:${col.width}; white-space:nowrap; cursor:pointer; user-select:none;">${col.label}${sortArrow(key)}</th>
  `).join('');

  const table = document.createElement('table');
  table.className = 'user-table';
  table.innerHTML = `
    <thead>
      <tr>
        ${headerCells}
        <th style="width:1%; white-space:nowrap;"></th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector('tbody');

  pageRows.forEach((row) => {
    const { a, u } = row;
    const tr = document.createElement('tr');
    const actionBtnStyle = 'width:auto; display:inline-block; box-sizing:border-box; padding:4px 12px; font-size:0.74rem; font-weight:normal; line-height:1.4; border-radius:20px;';
    const dataCells = visibleColumnEntries.map(([key, col]) => `
      <td style="white-space:nowrap;">${col.render ? col.render(row) : escapeHtml(String(col.get(row)))}</td>
    `).join('');
    const actionsCell = `
      <td style="white-space:nowrap;">
        <button class="primary-btn" style="${actionBtnStyle}" data-action="edit">編集</button>
      </td>
    `;
    tr.innerHTML = dataCells + actionsCell;
    tr.querySelector('[data-action="edit"]').addEventListener('click', () => openEditor(a.omikujiUserId, u, a));
    tbody.appendChild(tr);
  });

  table.querySelectorAll('th[data-sort-key]').forEach((th) => {
    th.addEventListener('click', () => {
      const key = th.dataset.sortKey;
      if (accountsSortKey === key) {
        accountsSortDir *= -1;
      } else {
        accountsSortKey = key;
        accountsSortDir = 1;
      }
      accountsCurrentPage = 1;
      renderAccounts(accountsFilterEl.value);
    });
  });

  accountsListEl.innerHTML = '';
  accountsListEl.appendChild(table);

  if (totalPages > 1) {
    const pager = document.createElement('div');
    pager.style.cssText = 'display:flex; align-items:center; justify-content:center; gap:12px; margin-top:10px;';
    const prevBtn = document.createElement('button');
    prevBtn.className = 'secondary-btn';
    prevBtn.style.cssText = 'width:auto; padding:6px 16px;';
    prevBtn.textContent = '前のページ';
    prevBtn.disabled = accountsCurrentPage <= 1;
    prevBtn.addEventListener('click', () => {
      accountsCurrentPage -= 1;
      renderAccounts(accountsFilterEl.value);
    });

    const pageLabel = document.createElement('span');
    pageLabel.style.cssText = 'font-size:0.82rem;';
    pageLabel.textContent = `${accountsCurrentPage} / ${totalPages}`;

    const nextBtn = document.createElement('button');
    nextBtn.className = 'secondary-btn';
    nextBtn.style.cssText = 'width:auto; padding:6px 16px;';
    nextBtn.textContent = '次のページ';
    nextBtn.disabled = accountsCurrentPage >= totalPages;
    nextBtn.addEventListener('click', () => {
      accountsCurrentPage += 1;
      renderAccounts(accountsFilterEl.value);
    });

    pager.appendChild(prevBtn);
    pager.appendChild(pageLabel);
    pager.appendChild(nextBtn);
    accountsListEl.appendChild(pager);
  }
}

async function deleteAccountLink(a) {
  if (!confirm(`登録ID「${a.loginId}」の登録を解除します。\n\n※ Firebase Authのアカウントやomikujiのデータ自体は消えません。この登録情報(accountLinks)だけを削除します。\n\nよろしいですか？`)) return;
  await deleteDoc(doc(db, 'accountLinks', a.authUid));
  a.authUid = null;
  a.loginId = '';
  a.isRegistered = false;
  renderAccounts(accountsFilterEl.value);
}

// ===== ユーザー検索 =====
const searchResultsEl = document.getElementById('search-results');

document.getElementById('search-btn').addEventListener('click', async () => {
  const value = document.getElementById('search-input').value.trim();
  if (!value) return;
  searchResultsEl.innerHTML = '検索中…';

  // uid -> { data, viaLoginId }
  const results = new Map();

  const byIdSnap = await getDoc(doc(db, 'omikujiUsers', value));
  if (byIdSnap.exists()) results.set(byIdSnap.id, { data: byIdSnap.data(), viaLoginId: null });

  const byNameSnap = await getDocs(query(collection(db, 'omikujiUsers'), where('name', '==', value)));
  byNameSnap.forEach((d) => {
    if (!results.has(d.id)) results.set(d.id, { data: d.data(), viaLoginId: null });
  });

  // 登録済みアカウントのID(accountLinks.loginId)からの検索
  const byLoginIdSnap = await getDocs(query(collection(db, 'accountLinks'), where('loginId', '==', value)));
  for (const linkDoc of byLoginIdSnap.docs) {
    const omikujiUserId = linkDoc.data().omikujiUserId;
    if (!omikujiUserId) continue;
    if (results.has(omikujiUserId)) {
      results.get(omikujiUserId).viaLoginId = value;
      continue;
    }
    const userSnap = await getDoc(doc(db, 'omikujiUsers', omikujiUserId));
    if (userSnap.exists()) results.set(userSnap.id, { data: userSnap.data(), viaLoginId: value });
  }

  // 完全一致だけでなく部分一致・前方一致でも見つけられるように、既に読み込み済みの
  // allAccounts(ユーザー一覧)に対しても大文字小文字を区別しない部分一致でヒットさせる
  // (Firestoreのwhere('==')は完全一致にしか使えないため、こちらはクライアント側で判定)。
  // allAccountsはachStats.totalCount>0のユーザーのみを含む(loadAccounts参照)ので、
  // 実績0件のユーザーを完全一致で見つける経路は上のFirestore直接クエリのままにしてある。
  const needle = value.toLowerCase();
  allAccounts.forEach((a) => {
    if (results.has(a.omikujiUserId)) return;
    const name = (a.omikujiData?.name || '').toLowerCase();
    const loginId = (a.loginId || '').toLowerCase();
    const uid = a.omikujiUserId.toLowerCase();
    if (name.includes(needle) || loginId.includes(needle) || uid.includes(needle)) {
      results.set(a.omikujiUserId, { data: a.omikujiData, viaLoginId: loginId.includes(needle) ? a.loginId : null });
    }
  });

  if (results.size === 0) {
    searchResultsEl.innerHTML = allAccounts.length
      ? '該当するユーザーが見つかりませんでした。'
      : '該当するユーザーが見つかりませんでした（完全一致のみで検索しました。部分一致で探すには、先に下の「ユーザー一覧」を開いてください）。';
    return;
  }

  searchResultsEl.innerHTML = '';
  results.forEach(({ data: u, viaLoginId }, id) => {
    const item = document.createElement('div');
    item.className = 'candidate-item';
    item.innerHTML = `
      <div class="candidate-info">
        <div><b>UID:</b> ${escapeHtml(id)}</div>
        <div><b>名前:</b> ${escapeHtml(u.name || '(無記名)')}／<b>誕生日:</b> ${escapeHtml(u.birthday || '-')}</div>
        <div><b>アチーブ数:</b> ${(u.achievements || []).length}</div>
        ${viaLoginId ? `<div><b>登録ID:</b> ${escapeHtml(viaLoginId)} で一致</div>` : ''}
      </div>
      <button class="primary-btn" style="width:auto; padding:8px 16px;" data-action="edit">編集</button>
    `;
    item.querySelector('[data-action="edit"]').addEventListener('click', () => openEditor(id, u));
    searchResultsEl.appendChild(item);
  });
});

// ===== 編集フォーム =====
const editSection   = document.getElementById('edit-section');
let currentEditUid     = null;
let currentEditData    = null;
let currentEditAccount = null;
let currentConnect10DocId = null;

// ===== 編集フォームのタブ切り替え =====
function switchEditTab(tabKey) {
  document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabKey);
  });
  document.querySelectorAll('.admin-tab-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.dataset.tabPanel !== tabKey);
  });
}
document.querySelectorAll('.admin-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchEditTab(btn.dataset.tab));
});

// 一覧側でどの詳細フィルターを使っているかによって、編集画面を開いた時の
// デフォルトタブを変える(画面メーカー系→画像メーカー、裏面設定中→おみくじ、
// 画像保管庫→画像保管庫)。複数該当する場合はこの並び(後勝ち)で優先度をつける。
function defaultEditTabForCurrentFilter() {
  let tab = 'basic';
  if (accountsFilterSavedAnyEl.checked || accountsFilterSavedSiteSet.size > 0) tab = 'images';
  if (accountsFilterCardBackEl.checked) tab = 'omikuji';
  if (accountsFilterStorageEl.checked) tab = 'storage17';
  if (accountsFilterFbRegisteredEl.checked || accountsFilterFbMatchedEl.checked
    || accountsFilterFbWantPartnerEl.checked || accountsFilterFbGenderSet.size > 0) tab = 'friendboard';
  return tab;
}

// ===== UP獲得方法の内訳(ユーザー編集画面「原神おみくじ」タブ用、2026-09-19追加) =====
// 全ユーザー横断の「UP取得履歴」セクション2つ(いいね/オークション・ミッション)と
// 同じデータソースを、このユーザー1人分だけに絞って合計する。openEditor()内から
// awaitせず呼ぶ(読み込みが多少遅れても他の項目の表示をブロックしないため)。
const UP_EARNINGS_LOG_TYPE_LABELS = {
  auctionSale: 'オークション売上',
  missionClaim: 'ミッション報酬',
};
// キャンペーン由来のUP(auctionSaleBonus/auctionCashback/auctionListingBonus、いずれも
// meta.campaignType/campaignIdを持つ、2026-09-20追加)は、種類ごとの単純な合計ではなく
// 「今回(直近/開催中のキャンペーン分だけ)」と「累計(このtypeを何度開催した分も含む
// 通算)」の2本立てで見せる。同じ種類のキャンペーンを繰り返し開催する運用のため、
// 前回までの結果に埋もれて「今回いくら稼いだか」が分からなくならないようにするため。
const CAMPAIGN_EARNINGS_TYPE_LABELS = {
  sellerBonus: '出品者ボーナス(キャンペーン)',
  bidderBonus: '落札キャッシュバック(キャンペーン)',
  listingBonus: '出品ボーナス(キャンペーン)',
  listingCountBonus: '出品数ボーナス(キャンペーン)',
};
// 「今回」の基準となるキャンペーンを1つ選ぶ: 開催中のものがあればそれを、無ければ
// 直近に開始したものを採用する(終了直後にユーザー詳細を見た時も結果が拾えるように)。
// latestCampaignsAdminはキャンペーン管理セクションのloadCampaigns()が読み込む
// (ページ初期化時に呼ばれるため、通常はこの関数が呼ばれる時点で読み込み済み)。
function latestCampaignOfType(type) {
  const matches = latestCampaignsAdmin.filter((c) => c.type === type);
  if (!matches.length) return null;
  const active = matches.filter(isCampaignCurrentlyActive);
  const pool = active.length ? active : matches;
  return pool.reduce((best, c) => ((c.startsAt?.toMillis?.() || 0) > (best.startsAt?.toMillis?.() || 0) ? c : best));
}
// withLikeUp=false(既定、2026-10-08): いいねは件数だけ数える(getCountFromServer、読み取りほぼなし)。
// いいねの多い人は全件で数万件あり、1人開くだけで数万件の読み取りになっていたため。
// UP合計は「いいねのUPを集計する」ボタン(withLikeUp=true)を押した時だけ全件を読んで出す。
async function renderUpEarningsBreakdown(uid, totalLikesReceived, withLikeUp = false) {
  const container = document.getElementById('edit-up-earnings');
  if (!container) return;
  container.textContent = '読み込み中…';

  try {
    const givenQ = query(collectionGroup(db, 'likes'), where('likerUserId', '==', uid));
    const receivedQ = query(collectionGroup(db, 'likes'), where('receiverUserId', '==', uid));
    const logSnap = await getDocs(query(collection(db, 'ukoPointsLog'), where('userId', '==', uid)));

    let givenCount, givenUp = null, receivedTaggedCount, receivedUpTagged = null;
    if (withLikeUp) {
      const [givenSnap, receivedSnap] = await Promise.all([getDocs(givenQ), getDocs(receivedQ)]);
      // あげいいね: giveAmount未設定=2026-09-19のブースト機能より前のいいねは基準値1UPとみなす
      givenUp = 0;
      givenSnap.docs.forEach((d) => { givenUp += d.data().giveAmount ?? 1; });
      givenCount = givenSnap.size;
      receivedUpTagged = 0;
      receivedSnap.docs.forEach((d) => { receivedUpTagged += d.data().receiveAmount ?? 2; });
      receivedTaggedCount = receivedSnap.size;
    } else {
      const [g, r] = await Promise.all([getCountFromServer(givenQ), getCountFromServer(receivedQ)]);
      givenCount = g.data().count;
      receivedTaggedCount = r.data().count;
    }

    // もらいいね: receiverUserIdは2026-09-19に追加したフィールドなので、それより前の
    // いいねには付いていない。そちらはtotalLikesReceived(ユーザードキュメントの
    // 累計カウンター)との差分で件数を逆算し、ブースト機能が無かった時代=基準値2UP
    // 確定として合算する(推測ではなく、ブースト自体が存在しなかった期間なので確定できる)。
    const legacyReceivedCount = Math.max(0, (totalLikesReceived || 0) - receivedTaggedCount);
    const receivedUp = receivedUpTagged === null ? null : receivedUpTagged + legacyReceivedCount * 2;
    const receivedCount = receivedTaggedCount + legacyReceivedCount;

    // オークション・ミッション: ukoPointsLog(種類ごとに件数・合計を集計するだけ)。
    // キャンペーン由来分(meta.campaignTypeを持つもの)は別途campaignTotalsへ集計する。
    const logTotals = {};
    const campaignTotals = {}; // campaignType -> { cumulative, byCampaignId: Map<campaignId, amount> }
    logSnap.docs.forEach((d) => {
      const { type, amount, meta } = d.data();
      if (!logTotals[type]) logTotals[type] = { count: 0, totalUp: 0 };
      logTotals[type].count += 1;
      logTotals[type].totalUp += amount || 0;

      const campaignType = meta?.campaignType;
      if (!campaignType) return;
      if (!campaignTotals[campaignType]) campaignTotals[campaignType] = { cumulative: 0, byCampaignId: new Map() };
      campaignTotals[campaignType].cumulative += amount || 0;
      if (meta.campaignId) {
        const map = campaignTotals[campaignType].byCampaignId;
        map.set(meta.campaignId, (map.get(meta.campaignId) || 0) + (amount || 0));
      }
    });

    const rows = [
      { label: 'あげいいね', count: givenCount, totalUp: givenUp },
      { label: 'もらいいね', count: receivedCount, totalUp: receivedUp },
      ...Object.entries(UP_EARNINGS_LOG_TYPE_LABELS).map(([type, label]) => ({
        label, count: logTotals[type]?.count || 0, totalUp: logTotals[type]?.totalUp || 0,
      })),
    ];
    const campaignRows = Object.entries(CAMPAIGN_EARNINGS_TYPE_LABELS).map(([type, label]) => {
      const t = campaignTotals[type];
      const latest = latestCampaignOfType(type);
      const thisTime = (t && latest) ? (t.byCampaignId.get(latest.id) || 0) : 0;
      return { label, thisTime, cumulative: t?.cumulative || 0 };
    });
    const likeUpKnown = givenUp !== null;
    const grandTotal = rows.reduce((sum, r) => sum + (r.totalUp || 0), 0)
      + campaignRows.reduce((sum, r) => sum + r.cumulative, 0);

    container.innerHTML = rows.map((r) => `
      <div style="display:flex; justify-content:space-between; gap:10px;">
        <span>${escapeHtml(r.label)}${r.count > 0 ? `（${r.count}件）` : ''}</span>
        <span>${r.totalUp === null ? '（UPは未集計）' : `+${r.totalUp}UP`}</span>
      </div>
    `).join('') + campaignRows.map((r) => `
      <div style="display:flex; justify-content:space-between; gap:10px;">
        <span>${escapeHtml(r.label)}</span>
        <span>今回 +${r.thisTime}UP／累計 +${r.cumulative}UP</span>
      </div>
    `).join('') + `
      <div style="display:flex; justify-content:space-between; gap:10px; margin-top:4px; padding-top:4px; border-top:1px solid var(--border); font-weight:bold;">
        <span>獲得合計（消費分は含まない目安）${likeUpKnown ? '' : '※いいね分を除く'}</span>
        <span>+${grandTotal}UP</span>
      </div>
    ` + (likeUpKnown ? '' : `
      <button type="button" class="secondary-btn" id="edit-like-up-btn" style="margin-top:6px;">いいねのUPを集計する（読み取り多め）</button>
    `);
    document.getElementById('edit-like-up-btn')?.addEventListener('click', () => {
      renderUpEarningsBreakdown(uid, totalLikesReceived, true);
    });
  } catch (e) {
    console.error('[admin] up earnings breakdown load failed', e);
    container.textContent = '読み込みに失敗しました。';
  }
}

// UP交換所(08_UPoint/script.js の UPOINT_ITEMS)のアイテム一覧。交換したかどうかをチェックボックスで見るだけ(2026-11-18)。
// UP交換所にアイテムを足したら、ここにも1行足すこと(max: 生涯の上限、null は無制限)
const UPOINT_ITEMS_FOR_ADMIN = [
  { id: 'genshinRanking_nation_mode', name: '推しキャラランキング「国別」タブを解放', max: 1 },
  { id: 'omikuji_achievement_display', name: 'アチーブメント表示を解放', max: 1 },
  { id: 'omikuji_gacha_ticket', name: 'ガチャ券 ×1', max: null },
  { id: 'omikuji_dupe_feed_pass', name: '持っている裏面も「みんなの結果」に（30日）', max: null },
  { id: 'omikuji_dupe_feed_milestone', name: '5枚ごとに「○枚目」を「みんなの結果」に', max: 1 },
  { id: 'omikuji_listing_like_unlock', name: 'オークション出品へのいいねを解放', max: 1 },
  { id: 'omikuji_starrail_gacha_unlock', name: 'スタレ裏面ガチャ解放', max: 1 },
  { id: 'omikuji_new_backs_ticker', name: '新着裏面の帯', max: 1 },
  { id: 'omikuji_wish_crystal', name: '願いの結晶（毎月1回）', max: null, monthly: true },
  { id: 'omikuji_streak_guard', name: '継続のお守り（毎月1回）', max: null, monthly: true },
  { id: 'omikuji_like_give_boost', name: 'アゲいいねUPアップ（24時間）', max: 5 },
  { id: 'omikuji_like_receive_boost', name: 'モラいいねUPアップ（24時間）', max: 5 },
  { id: 'accountcenter_achievement_setting', name: 'アチーブメント設定を解放', max: 1 },
  { id: 'accountcenter_title_regular', name: 'ゴールド称号「うーこの部屋常連」', max: 1 },
  { id: 'accountcenter_title_up_champion', name: 'レジェンド称号「UP覇者」', max: 1 },
  { id: 'storage17_extra_daily_upload', name: '1日のアップロード上限 ＋1枚', max: 10 },
  { id: 'connect_aventurine_unlock', name: 'アベンチュリン解放', max: 1 },
  { id: 'friendboard_chat_plus5', name: 'チャット送信可能数 ＋5', max: null },
];

function renderUpRedemptions(counts, monthly) {
  const box = document.getElementById('edit-up-redemptions');
  box.innerHTML = '';
  const nowMonth = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
  for (const item of UPOINT_ITEMS_FOR_ADMIN) {
    const n = counts[item.id] || 0;
    const row = document.createElement('label');
    row.style.cssText = 'display:flex; align-items:center; gap:6px;';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = n > 0;
    cb.disabled = true;
    const text = document.createElement('span');
    let note = n > 0 ? `${n}回` : '未交換';
    if (item.max != null && item.max > 1) note += ` / 上限${item.max}`;
    if (item.monthly) {
      const m = monthly[item.id];
      note += m && m.month === nowMonth && m.count > 0 ? '（今月 交換済み）' : '（今月 まだ）';
    }
    text.textContent = `${item.name}　${note}`;
    if (n === 0) text.style.color = '#999';
    row.append(cb, text);
    box.appendChild(row);
  }
  const known = new Set(UPOINT_ITEMS_FOR_ADMIN.map((i) => i.id));
  const others = Object.entries(counts).filter(([id, n]) => !known.has(id) && n > 0);
  if (others.length) {
    const p = document.createElement('div');
    p.style.cssText = 'font-size:0.8rem; color:#888;';
    p.textContent = 'その他: ' + others.map(([id, n]) => `${id} ${n}回`).join('、');
    box.appendChild(p);
  }
}

async function openEditor(uid, data, account = null) {
  currentEditUid = uid;
  currentEditData = data;
  currentEditAccount = account;
  currentConnect10DocId = null;
  switchEditTab(defaultEditTabForCurrentFilter());

  document.getElementById('unregister-btn').classList.toggle('hidden', !account?.isRegistered);

  document.getElementById('edit-uid').textContent = uid;
  document.getElementById('edit-name').value = data.name || '';
  document.getElementById('edit-birthday').value = data.birthday || '';
  setRadioValue('edit-gender', data.gender || '');
  setRadioValue('edit-lang', data.lang || 'ja');
  document.getElementById('edit-total-count').value = data.achStats?.totalCount ?? 0;
  document.getElementById('edit-max-streak').value = data.achStats?.maxStreak ?? 0;
  document.getElementById('edit-likes-received').value = data.totalLikesReceived ?? 0;
  document.getElementById('edit-likes-given').value = data.totalLikesGiven ?? 0;
  renderUpEarningsBreakdown(uid, data.totalLikesReceived ?? 0);
  document.getElementById('edit-collection').value = (data.collection || []).join('\n');
  renderEquippedCardBack(data.equippedCardBackId);
  renderOwnedCardBacks(data.cardBacks);

  document.getElementById('edit-uko-points').value = data.ukoPoints ?? 0;
  const perks = data.sitePerks || {};
  document.getElementById('edit-perk-chat-bonus').value = perks.friendBoard?.permanentExtraChat ?? 0;
  document.getElementById('perk-ach-setting').checked = !!perks.accountCenter?.achievementSettingUnlocked;
  document.getElementById('perk-title-regular').checked = !!perks.accountCenter?.titleRegularUnlocked;
  document.getElementById('perk-title-up-champion').checked = !!perks.accountCenter?.titleUpChampionUnlocked;
  document.getElementById('perk-ach-display').checked = !!perks.omikuji?.achievementDisplayUnlocked;
  document.getElementById('perk-title-fate-observer').checked = !!perks.omikuji?.titleFateObserverUnlocked;
  renderUpRedemptions(data.redemptionCounts || {}, data.monthlyRedemptions || {});

  const badge = data.equippedBadge;
  document.getElementById('edit-equipped-badge-display').textContent = badge
    ? `${badge.name}（${badge.rarity || 'bronze'} / ${badge.site}）`
    : '未設定';
  document.getElementById('edit-clear-badge').checked = false;

  renderAchievementCheckboxesInto('edit-achievements', ACHIEVEMENT_GROUPS, new Set(data.achievements || []));

  const notFoundMsg = document.getElementById('connect10-not-found-msg');
  const connect10Snap = await getDocs(query(collection(db, 'connectUsers'), where('sharedUserId', '==', uid)));
  if (!connect10Snap.empty) {
    currentConnect10DocId = connect10Snap.docs[0].id;
    notFoundMsg.classList.add('hidden');
    renderAchievementCheckboxesInto('edit-connect10-achievements', CONNECT10_ACHIEVEMENT_GROUPS, new Set(connect10Snap.docs[0].data().achievements || []));
  } else {
    notFoundMsg.classList.remove('hidden');
    document.getElementById('edit-connect10-achievements').innerHTML = '';
  }

  // 原神フレンド承認板(25_FriendBoard)。friendBoardPosts/{uid}が「現在掲載中のプロフィール」、
  // friendBoardProfiles/{uid}が可視性設定に関係なく全項目そのままの生データ(25_FriendBoard
  // 自身の管理者フィルターと同じデータソース)。両方揃わないと表示に必要な情報が欠けるため、
  // 並行取得してrenderFriendBoardTabにまとめて渡す。
  const [fbPostSnap, fbProfileSnap] = await Promise.all([
    getDoc(doc(db, 'friendBoardPosts', uid)),
    getDoc(doc(db, 'friendBoardProfiles', uid)),
  ]);
  renderFriendBoardTab(
    fbPostSnap.exists() ? fbPostSnap.data() : null,
    fbProfileSnap.exists() ? fbProfileSnap.data() : null,
  );

  const savedImagesSnap = await getDoc(doc(db, 'savedProfileImages', uid));
  renderSavedImages(savedImagesSnap.exists() ? savedImagesSnap.data() : {});

  // 17_storage(画像保管庫)。ownerUid(=Firebase Authのuid)単位のコレクションなので、
  // AccountCenter未登録(authUid無し)のユーザーはそもそも利用できない。
  const storage17NotRegisteredMsg = document.getElementById('storage17-not-registered-msg');
  if (account?.authUid) {
    storage17NotRegisteredMsg.classList.add('hidden');
    const storage17Snap = await getDocs(query(collection(db, 'screenshotStorageImages'), where('ownerUid', '==', account.authUid)));
    renderStorageImages(storage17Snap.docs.map((d) => d.data()));
  } else {
    storage17NotRegisteredMsg.classList.remove('hidden');
    renderStorageImages([]);
  }

  const roleSnap = await getDoc(doc(db, 'sharedUserRoles', uid));
  const roleData = roleSnap.exists() ? roleSnap.data() : {};
  setRadioValue('edit-role', roleData.role || 'general');
  document.getElementById('edit-debug-connect').checked = !!roleData.debugConnect;
  updateRoleDebugOptionsVisibility();

  editSection.classList.remove('hidden');
  editSection.scrollIntoView({ behavior: 'smooth' });
}

function updateRoleDebugOptionsVisibility() {
  const isDebugger = getRadioValue('edit-role') === 'debugger';
  document.getElementById('edit-role-debug-options').classList.toggle('hidden', !isDebugger);
}

document.querySelectorAll('input[name="edit-role"]').forEach((r) => {
  r.addEventListener('change', updateRoleDebugOptionsVisibility);
});

// 原神おみくじ・コネクトバトルどちらの実績一覧も同じ形(groups[].items[].{id,name,condition})
// なので、対象のコンテナと実績グループを渡すだけで両方に使い回せるようにしている。
function renderAchievementCheckboxesInto(containerId, groups, achievedSet) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';
  groups.forEach((group) => {
    const groupEl = document.createElement('div');
    groupEl.className = 'ach-group';
    const rows = group.items.map((item) => `
      <label class="ach-check-row">
        <input type="checkbox" value="${escapeHtml(item.id)}" ${achievedSet.has(item.id) ? 'checked' : ''}>
        <span>${escapeHtml(item.name)}<span class="ach-cond"> — ${escapeHtml(item.condition)}</span></span>
      </label>
    `).join('');
    groupEl.innerHTML = `<h5>${escapeHtml(group.name)}</h5>${rows}`;
    container.appendChild(groupEl);
  });
}

// 現在使用中の裏面デザイン(gachaBacks.jsのGACHA_DESIGNSと突き合わせてサムネ表示)。
// equippedCardBackIdが未設定(null)なら通常のback.png扱いなので、その旨を表示するだけでよい。
function renderEquippedCardBack(equippedCardBackId) {
  const container = document.getElementById('edit-equipped-cardback-display');
  if (!container) return;
  if (!equippedCardBackId) {
    container.innerHTML = '通常（未設定）';
    return;
  }
  const design = GACHA_DESIGN_BY_ID.get(equippedCardBackId);
  if (!design) {
    container.innerHTML = escapeHtml(`不明なID: ${equippedCardBackId}`);
    return;
  }
  container.innerHTML = `
    <div style="display:flex; align-items:center; gap:10px;">
      <img src="${escapeHtml(design.url)}" alt="${escapeHtml(design.name)}" data-zoomable="${escapeHtml(design.url)}" style="width:60px; border-radius:8px; border:1px solid var(--border); display:block;">
      <span>${escapeHtml(design.name)}</span>
    </div>
  `;
  enableThumbnailZoom(container);
}

// cardBacksは{ デザインID: 所持数 }。gachaBacks.jsのGACHA_DESIGNSと突き合わせて
// サムネ＋所持数を一覧表示する(所持数が多い順)。
function renderOwnedCardBacks(cardBacks) {
  const container = document.getElementById('edit-owned-cardbacks');
  const emptyMsg = document.getElementById('owned-cardbacks-empty-msg');
  container.innerHTML = '';

  const entries = Object.entries(normalizeCardBacks(cardBacks))
    .filter(([, count]) => count > 0)
    .map(([id, count]) => ({ design: GACHA_DESIGN_BY_ID.get(id), id, count }))
    .sort((x, y) => y.count - x.count);

  emptyMsg.classList.toggle('hidden', entries.length > 0);

  entries.forEach(({ design, id, count }) => {
    const card = document.createElement('div');
    card.style.cssText = 'width:100px;';
    card.innerHTML = design
      ? `
        <img src="${escapeHtml(design.url)}" alt="${escapeHtml(design.name)}" data-zoomable="${escapeHtml(design.url)}" style="width:100%; border-radius:8px; border:1px solid var(--border); display:block;">
        <p style="font-size:0.72rem; margin-top:4px;">${escapeHtml(design.name)} ×${count}</p>
      `
      : `<p style="font-size:0.72rem;">不明なID: ${escapeHtml(id)} ×${count}</p>`;
    container.appendChild(card);
  });
  enableThumbnailZoom(container);
}

// 原神フレンド承認板(25_FriendBoard)。読み取り専用の情報表示のみ(このタブに編集項目は
// 無いので、「保存」ボタンを押しても他タブの内容だけが反映され、ここは変わらない)。
// ラベル・値の文言は25_FriendBoard/fields.jsをそのままimportして使う(このタブ独自に
// 選択肢の文言を複製すると、向こうで選択肢が増減した時にズレるため)。値は可視性設定
// (公開/承認後に公開/非公開)に関係なくfriendBoardProfilesの生データをそのまま出す
// (25_FriendBoard自身の管理者用フィルターも同じ生データを見ているのと同じ考え方)。
function renderFriendBoardTab(postData, profileData) {
  const notFoundMsg = document.getElementById('friendboard-not-found-msg');
  const container = document.getElementById('edit-friendboard');
  container.innerHTML = '';

  if (!postData) {
    notFoundMsg.classList.remove('hidden');
    return;
  }
  notFoundMsg.classList.add('hidden');

  const addRow = (label, value) => {
    const row = document.createElement('div');
    row.className = 'input-group';
    row.innerHTML = `<label>${escapeHtml(label)}</label><div class="uid-box">${escapeHtml(value)}</div>`;
    container.appendChild(row);
  };

  addRow('掲載状況', '掲載中（friendBoardPostsにドキュメントあり）');
  addRow('なんでも一言', postData.comment || '（未記入）');
  addRow('承認制の項目あり', postData.requiresApproval ? 'あり（一部項目は承認後にだけ公開）' : 'なし');
  addRow('最終更新日時', fmtTimestamp(postData.lastActiveAt));

  if (profileData) {
    VISIBILITY_FIELDS.forEach((key) => {
      const text = formatFieldValue(key, profileData[key], 'ja');
      if (!text) return;
      addRow(fieldLabel(key, 'ja'), text);
    });
  }
}

// savedProfileImages/{uid} は { [siteId]: {url, updatedAt} } という1ドキュメントに
// 全サイト分まとまっているので、SAVED_IMAGE_SITES一覧に沿って並べるだけでよい
// (削除機能は無し。閲覧専用)。
function renderSavedImages(savedImagesData) {
  const container = document.getElementById('edit-saved-images');
  const emptyMsg = document.getElementById('saved-images-empty-msg');
  container.innerHTML = '';

  const entries = SAVED_IMAGE_SITES
    .map((site) => ({ site, entry: savedImagesData[site.id] }))
    .filter(({ entry }) => entry && entry.url);

  emptyMsg.classList.toggle('hidden', entries.length > 0);

  entries.forEach(({ site, entry }) => {
    const card = document.createElement('div');
    card.style.cssText = 'width:160px;';
    card.innerHTML = `
      <img src="${escapeHtml(entry.url)}" alt="${escapeHtml(site.label)}" data-zoomable="${escapeHtml(entry.url)}" style="width:100%; border-radius:8px; border:1px solid var(--border); display:block;">
      <p style="font-size:0.78rem; font-weight:bold; margin-top:6px;">${escapeHtml(site.label)}</p>
      <p style="font-size:0.72rem; color:var(--muted);">${escapeHtml(formatSavedAt(entry.updatedAt))}</p>
    `;
    container.appendChild(card);
  });
  enableThumbnailZoom(container);
}

// 17_storage(画像保管庫)。screenshotStorageImages/{imageId}を1人分まとめて渡す想定
// (呼び出し側でownerUidフィルタ済み)。新しい順に並べ、モデレーション状況も添える。
const STORAGE17_STATUS_LABELS = { pending: '審査中', approved: '承認済み', removed: '削除済み' };
function renderStorageImages(images) {
  const container = document.getElementById('edit-storage17-images');
  const emptyMsg = document.getElementById('storage17-empty-msg');
  container.innerHTML = '';

  const sorted = images
    .filter((img) => img.thumbUrl)
    .slice()
    .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));

  emptyMsg.classList.toggle('hidden', sorted.length > 0);

  sorted.forEach((img) => {
    const card = document.createElement('div');
    card.style.cssText = 'width:160px;';
    const statusLabel = STORAGE17_STATUS_LABELS[img.moderationStatus] || img.moderationStatus || '';
    const zoomUrl = img.viewUrl || img.thumbUrl;
    card.innerHTML = `
      <img src="${escapeHtml(img.thumbUrl)}" alt="" data-zoomable="${escapeHtml(zoomUrl)}" style="width:100%; border-radius:8px; border:1px solid var(--border); display:block;">
      <p style="font-size:0.72rem; color:var(--muted);">${escapeHtml(formatSavedAt(img.createdAt))}</p>
      <p style="font-size:0.72rem;">${escapeHtml(statusLabel)}${img.shareEnabled ? ' / 共有ON' : ''}</p>
    `;
    container.appendChild(card);
  });
  enableThumbnailZoom(container);
}

document.getElementById('cancel-edit-btn').addEventListener('click', () => {
  editSection.classList.add('hidden');
  currentEditUid = null;
  currentEditData = null;
  currentEditAccount = null;
  currentConnect10DocId = null;
});

document.getElementById('unregister-btn').addEventListener('click', async () => {
  if (!currentEditAccount) return;
  await deleteAccountLink(currentEditAccount);
  editSection.classList.add('hidden');
  currentEditUid = null;
  currentEditData = null;
  currentEditAccount = null;
  currentConnect10DocId = null;
});

document.getElementById('save-edit-btn').addEventListener('click', async () => {
  if (!currentEditUid) return;
  const msgEl = document.getElementById('edit-msg');

  const achievements = Array.from(
    document.querySelectorAll('#edit-achievements input[type="checkbox"]:checked'),
  ).map((el) => el.value);

  const collectionIds = document.getElementById('edit-collection').value
    .split('\n').map((s) => s.trim()).filter(Boolean);

  const payload = {
    name: document.getElementById('edit-name').value.trim(),
    birthday: document.getElementById('edit-birthday').value,
    gender: getRadioValue('edit-gender'),
    lang: getRadioValue('edit-lang') || 'ja',
    collection: collectionIds,
    achievements,
    achStats: {
      ...(currentEditData.achStats || {}),
      totalCount: Number(document.getElementById('edit-total-count').value) || 0,
      maxStreak: Number(document.getElementById('edit-max-streak').value) || 0,
    },
    totalLikesReceived: Number(document.getElementById('edit-likes-received').value) || 0,
    totalLikesGiven: Number(document.getElementById('edit-likes-given').value) || 0,
    ukoPoints: Number(document.getElementById('edit-uko-points').value) || 0,
    // sitePerksは他にも今後増えていくフィールドなので、ここに無いキーを
    // うっかり消さないようドット区切りのフィールドパスで1つずつ更新する
    // (nested objectをまるごと渡すとsitePerks全体を上書きしてしまうため)。
    'sitePerks.friendBoard.permanentExtraChat': Number(document.getElementById('edit-perk-chat-bonus').value) || 0,
    'sitePerks.accountCenter.achievementSettingUnlocked': document.getElementById('perk-ach-setting').checked,
    'sitePerks.accountCenter.titleRegularUnlocked': document.getElementById('perk-title-regular').checked,
    'sitePerks.accountCenter.titleUpChampionUnlocked': document.getElementById('perk-title-up-champion').checked,
    'sitePerks.omikuji.achievementDisplayUnlocked': document.getElementById('perk-ach-display').checked,
    'sitePerks.omikuji.titleFateObserverUnlocked': document.getElementById('perk-title-fate-observer').checked,
    updatedAt: serverTimestamp(),
  };

  if (document.getElementById('edit-clear-badge').checked) {
    payload.equippedBadge = deleteField();
  }

  const role = getRadioValue('edit-role') || 'general';
  const debugConnect = document.getElementById('edit-debug-connect').checked;

  const connect10Achievements = Array.from(
    document.querySelectorAll('#edit-connect10-achievements input[type="checkbox"]:checked'),
  ).map((el) => el.value);

  try {
    await setDoc(doc(db, 'omikujiUsers', currentEditUid), payload, { merge: true });
    await setDoc(doc(db, 'sharedUserRoles', currentEditUid), {
      role,
      debugConnect: role === 'debugger' && debugConnect,
      debugOmikuji: false, // おみくじのデバッガー設定は廃止(2026-10-02、デバッガーはコネクトバトル専用)
      updatedAt: serverTimestamp(),
    });
    if (role === 'debugger' && debugConnect) {
      await grantConnectDebugAchievement(currentEditUid);
    }
    if (currentConnect10DocId) {
      await setDoc(doc(db, 'connectUsers', currentConnect10DocId), { achievements: connect10Achievements }, { merge: true });
    }
    msgEl.textContent = '保存しました。';
    msgEl.classList.remove('error');
    msgEl.classList.add('ok');
  } catch (e) {
    msgEl.textContent = `保存に失敗しました（${e.code || e.message}）`;
    msgEl.classList.add('error');
  }
});

// コネクトバトルのデバッグ権限を付与した相手に「デバッグ担当」実績を付与する。
// 一度付いたら、後でデバッガーを解除しても実績は消さない(ここでは追加しかしない)。
async function grantConnectDebugAchievement(sharedUserId) {
  const snap = await getDocs(query(collection(db, 'connectUsers'), where('sharedUserId', '==', sharedUserId)));
  for (const connectDoc of snap.docs) {
    const achievements = connectDoc.data().achievements || [];
    if (achievements.includes('debug_test')) continue;
    await setDoc(doc(db, 'connectUsers', connectDoc.id), {
      achievements: [...achievements, 'debug_test'],
    }, { merge: true });
  }
}

function setRadioValue(name, value) {
  document.querySelectorAll(`input[name="${name}"]`).forEach((r) => { r.checked = r.value === value; });
}

function getRadioValue(name) {
  return document.querySelector(`input[name="${name}"]:checked`)?.value ?? '';
}

function escapeHtml(str) {
  return String(str ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

// ===== サムネイル拡大表示(ユーザー編集画面の各種画像サムネ共通) =====
const adminLightboxEl = document.getElementById('admin-lightbox');
const adminLightboxImgEl = document.getElementById('admin-lightbox-img');
function openAdminLightbox(url) {
  if (!url || !adminLightboxEl || !adminLightboxImgEl) return;
  adminLightboxImgEl.src = url;
  adminLightboxEl.style.display = 'flex';
}
function closeAdminLightbox() {
  if (!adminLightboxEl) return;
  adminLightboxEl.style.display = 'none';
  adminLightboxImgEl.src = '';
}
adminLightboxEl?.addEventListener('click', closeAdminLightbox);

// 上記renderXxx系はimg要素をinnerHTMLで生成するため、生成後にこれで一括して
// クリック→拡大を仕込む(サムネのstyleにcursor:zoom-inを付けた要素だけが対象)。
function enableThumbnailZoom(container) {
  if (!container) return;
  container.querySelectorAll('img[data-zoomable]').forEach((img) => {
    img.style.cursor = 'zoom-in';
    img.addEventListener('click', () => openAdminLightbox(img.dataset.zoomable));
  });
}

// ===== コネクトバトル 対戦の偏り(2026-10-11追加) =====
// サブアカウントを使った勝ち譲り対策。connectMatches(ランク戦1試合=1件、サーバーが記録)を
// 2人の組み合わせごとにまとめ、同じ相手との対戦の多さ・勝ちの偏り・切断/時間切れ決着の多さを見る。
// 名前はconnectUsers/{uid}.sharedUserId → omikujiUsers/{id}.name で引く(人数が少ないので個別に読む)。
const connectPairListEl = document.getElementById('connect-pair-list');
const connectLoserListEl = document.getElementById('connect-loser-list');
const connectPairSummaryEl = document.getElementById('connect-pair-summary');
let connectPairLoaded = false;
const connectNameCache = new Map(); // connectのuid -> { name, sharedUserId }

document.getElementById('connect-pair-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !connectPairLoaded) { connectPairLoaded = true; loadConnectPairs(); }
});
document.getElementById('reload-connect-pair-btn')?.addEventListener('click', loadConnectPairs);
document.getElementById('connect-pair-days')?.addEventListener('change', loadConnectPairs);

async function connectPlayerInfo(uid) {
  if (connectNameCache.has(uid)) return connectNameCache.get(uid);
  let info = { name: uid.slice(0, 8), sharedUserId: null };
  try {
    const cSnap = await getDoc(doc(db, 'connectUsers', uid));
    const sharedUserId = cSnap.exists() ? cSnap.data().sharedUserId : null;
    if (sharedUserId) {
      const oSnap = await getDoc(doc(db, 'omikujiUsers', sharedUserId));
      const name = oSnap.exists() ? (oSnap.data().name || '') : '';
      info = { name: name || `(名前なし)${sharedUserId.slice(0, 8)}`, sharedUserId };
    }
  } catch (e) { console.error('[admin] connect player lookup failed', uid, e); }
  connectNameCache.set(uid, info);
  return info;
}

async function loadConnectPairs() {
  if (!connectPairListEl) return;
  connectPairListEl.innerHTML = '読み込み中…';
  if (connectLoserListEl) connectLoserListEl.innerHTML = '';
  try {
    const days = Number(document.getElementById('connect-pair-days')?.value || 30);
    const q = days > 0
      ? query(collection(db, 'connectMatches'), where('createdAt', '>=', Timestamp.fromMillis(Date.now() - days * 24 * 60 * 60 * 1000)))
      : collection(db, 'connectMatches');
    const snap = await getDocs(q);
    const matches = snap.docs.map((d) => d.data()).filter((m) => m.p1Uid && m.p2Uid);

    const pairs = new Map();
    const losses = new Map(); // 負けた人 -> Map(勝った人 -> 回数)
    matches.forEach((m) => {
      const [a, b] = [m.p1Uid, m.p2Uid].sort();
      const key = `${a}__${b}`;
      const p = pairs.get(key) || { a, b, count: 0, winsA: 0, winsB: 0, rated: 0, quick: 0, lastMs: 0 };
      p.count += 1;
      if (m.winnerUid === a) p.winsA += 1;
      if (m.winnerUid === b) p.winsB += 1;
      if (m.rated) p.rated += 1;
      if (m.resultType === 'leave' || m.resultType === 'timeout') p.quick += 1;
      p.lastMs = Math.max(p.lastMs, m.createdAt?.toMillis?.() || 0);
      pairs.set(key, p);
      if (m.winnerUid) {
        const loser = m.winnerUid === m.p1Uid ? m.p2Uid : m.p1Uid;
        const lm = losses.get(loser) || new Map();
        lm.set(m.winnerUid, (lm.get(m.winnerUid) || 0) + 1);
        losses.set(loser, lm);
      }
    });

    const uids = new Set();
    pairs.forEach((p) => { uids.add(p.a); uids.add(p.b); });
    await Promise.all([...uids].map(connectPlayerInfo));
    const nameLink = (uid) => {
      const info = connectNameCache.get(uid) || { name: uid.slice(0, 8) };
      return info.sharedUserId
        ? `<span class="admin-user-link" data-omikuji-id="${escapeHtml(info.sharedUserId)}" style="cursor:pointer; color:#2a6fdb; text-decoration:underline;">${escapeHtml(info.name)}</span>`
        : escapeHtml(info.name);
    };

    // 目安: 同じ2人で6回以上 / 5回以上で片方が8割以上勝っている / 切断・時間切れ決着が3回以上
    const rows = [...pairs.values()].map((p) => {
      const flags = [];
      if (p.count >= 6) flags.push('対戦が多い');
      if (p.count >= 5 && Math.max(p.winsA, p.winsB) / p.count >= 0.8) flags.push('勝ちが片方に偏り');
      if (p.quick >= 3) flags.push('切断・時間切れが多い');
      return { ...p, flags };
    }).sort((x, y) => (y.flags.length - x.flags.length) || (y.count - x.count));

    if (connectPairSummaryEl) {
      const flagged = rows.filter((r) => r.flags.length).length;
      connectPairSummaryEl.textContent = `${matches.length}試合・${rows.length}組${flagged ? `（⚠ ${flagged}組）` : ''}`;
    }
    if (rows.length === 0) {
      connectPairListEl.innerHTML = 'この期間のランク戦の記録はありません。';
    } else {
      const table = document.createElement('table');
      table.className = 'user-table';
      table.innerHTML = `<thead><tr>
        <th style="white-space:nowrap;">プレイヤー1</th><th style="white-space:nowrap;">プレイヤー2</th>
        <th style="white-space:nowrap;">対戦数</th><th style="white-space:nowrap;">勝敗</th>
        <th style="white-space:nowrap;">レート対象</th><th style="white-space:nowrap;">切断・時間切れ</th>
        <th style="white-space:nowrap;">最終対戦</th><th style="white-space:nowrap;">目安</th>
      </tr></thead><tbody></tbody>`;
      const tbody = table.querySelector('tbody');
      rows.forEach((r) => {
        const tr = document.createElement('tr');
        tr.innerHTML = `
          <td style="white-space:nowrap;">${nameLink(r.a)}</td>
          <td style="white-space:nowrap;">${nameLink(r.b)}</td>
          <td style="white-space:nowrap;">${r.count}回</td>
          <td style="white-space:nowrap;">${r.winsA}勝 - ${r.winsB}勝</td>
          <td style="white-space:nowrap;">${r.rated}回</td>
          <td style="white-space:nowrap;">${r.quick}回</td>
          <td style="white-space:nowrap;">${escapeHtml(fmtTimestamp(r.lastMs))}</td>
          <td style="white-space:nowrap; color:#c0392b; font-weight:bold;">${r.flags.length ? '⚠ ' + escapeHtml(r.flags.join('・')) : ''}</td>`;
        tbody.appendChild(tr);
      });
      connectPairListEl.innerHTML = '';
      connectPairListEl.appendChild(table);
    }

    // 負けの6割以上が同じ相手(5敗以上)= 勝ち譲りの「負け役」の可能性
    const loserRows = [];
    losses.forEach((m, loser) => {
      const total = [...m.values()].reduce((s, n) => s + n, 0);
      const [top, n] = [...m.entries()].sort((x, y) => y[1] - x[1])[0];
      if (total >= 5 && n / total >= 0.6) loserRows.push({ loser, top, n, total });
    });
    await Promise.all(loserRows.flatMap((r) => [connectPlayerInfo(r.loser), connectPlayerInfo(r.top)]));
    if (connectLoserListEl) {
      connectLoserListEl.innerHTML = loserRows.length === 0
        ? '<p class="section-desc" style="margin:0;">該当なし</p>'
        : loserRows.map((r) => `<div style="font-size:0.85rem; margin:4px 0;">⚠ ${nameLink(r.loser)} は負け${r.total}回のうち<b>${r.n}回</b>が ${nameLink(r.top)} への負け</div>`).join('');
    }

    [connectPairListEl, connectLoserListEl].forEach((el) => el?.querySelectorAll('[data-omikuji-id]').forEach((link) => {
      link.addEventListener('click', () => openEditorByOmikujiId(link.dataset.omikujiId));
    }));
  } catch (e) {
    console.error('[admin] connect pairs load failed', e);
    connectPairListEl.innerHTML = '読み込みに失敗しました。';
  }
}


// ===== UPチンチロ(2026-12-06追加) =====
// 人ごと: omikujiUsers の chinchiro(勝ち負け・回数・今月)を勝ち負けの順に読む(読み取り＝遊んだ人数)。
// 全体の入場料・ペナルティ・勝ち負けの合計は集計(sum)で数える(1,000件ごとに1読み取り)。
// 履歴: ukoPointsLog を種類で絞って新しい順に300件(索引 type+createdAt)。開いたときだけ読む。
const CHIN_TYPES = ['chinchiroFee', 'chinchiroResult', 'chinchiroPenalty'];
const CHIN_LOG_LIMIT = 300;
const chinListEl = document.getElementById('chinchiro-list');
const chinSummaryEl = document.getElementById('chinchiro-summary');
let chinLoaded = false;
let chinTab = 'users';
let chinUsers = [];
let chinLogs = null;   // 履歴タブを初めて開いた時に読む
document.querySelectorAll('.chin-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    chinTab = btn.dataset.chinTab;
    document.querySelectorAll('.chin-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
    if (chinTab === 'log' && !chinLogs) loadChinchiroLogs(); else renderChinchiro();
  });
});
document.getElementById('reload-chinchiro-btn')?.addEventListener('click', () => { chinLogs = null; loadChinchiro(); });
document.getElementById('chinchiro-details')?.addEventListener('toggle', function onToggle() {
  if (this.open && !chinLoaded) { chinLoaded = true; loadChinchiro(); }
});

const fmtUp = (n) => `${n > 0 ? '+' : ''}${Number(n || 0).toLocaleString()}`;

async function loadChinchiro() {
  if (!chinListEl) return;
  chinListEl.innerHTML = '読み込み中…';
  try {
    const sumOf = (type) => getAggregateFromServer(
      query(collection(db, 'ukoPointsLog'), where('type', '==', type)), { total: sum('amount') },
    ).then((r) => r.data().total || 0).catch((e) => { console.warn('[admin] chinchiro sum failed', type, e); return null; });   // 合計が出せなくても一覧は出す
    const [snap, fee, result, penalty] = await Promise.all([
      getDocs(query(collection(db, 'omikujiUsers'), orderBy('chinchiro.net', 'desc'))),
      sumOf('chinchiroFee'), sumOf('chinchiroResult'), sumOf('chinchiroPenalty'),
    ]);
    const mk = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 7);
    chinUsers = snap.docs.map((d) => {
      const u = d.data(); const c = u.chinchiro || {};
      return {
        id: d.id, name: u.name || d.id, up: u.ukoPoints || 0,
        net: c.net || 0, games: c.games || 0,
        month: c.monthKey === mk ? (c.monthNet || 0) : 0,
        lastMs: c.lastPlayedAt?.toMillis?.() ?? 0,
      };
    });
    const games = chinUsers.reduce((a, u) => a + u.games, 0);
    const playedMonth = chinUsers.filter((u) => u.lastMs && new Date(u.lastMs + 9 * 3600e3).toISOString().slice(0, 7) === mk).length;
    const n = (v) => (v == null ? '—' : (-v).toLocaleString());
    if (chinSummaryEl && (fee == null || penalty == null || result == null)) {
      chinSummaryEl.innerHTML = `遊んだ人 <b>${chinUsers.length}</b>人（今月 ${playedMonth}人） ／ 遊ばれた回数 <b>${games.toLocaleString()}</b>回<br>`
        + `入場料 ${n(fee)} ／ ペナルティ ${n(penalty)} ／ 勝ち負けの合計 ${result == null ? '—' : fmtUp(result)}（合計の一部が読み込めませんでした）`;
    } else if (chinSummaryEl) {
      chinSummaryEl.innerHTML = `遊んだ人 <b>${chinUsers.length}</b>人（今月 ${playedMonth}人） ／ 遊ばれた回数 <b>${games.toLocaleString()}</b>回<br>`
        + `入場料で減ったUP <b>${(-fee).toLocaleString()}</b> ／ 途中退出のペナルティで減ったUP <b>${(-penalty).toLocaleString()}</b> ／ 全員の勝ち負けの合計 <b>${fmtUp(result)}</b>（CPUとの勝負なので0の近くになるはず）<br>`
        + `UPが減った合計（入場料＋ペナルティ＋勝ち負け） <b>${(-(fee + penalty + result)).toLocaleString()}</b>`;
    }
    if (chinTab === 'log') await loadChinchiroLogs(); else renderChinchiro();
  } catch (e) {
    console.error('[admin] chinchiro load failed', e);
    chinListEl.innerHTML = '読み込みに失敗しました。';
  }
}

async function loadChinchiroLogs() {
  chinListEl.innerHTML = '読み込み中…';
  try {
    const snap = await getDocs(query(
      collection(db, 'ukoPointsLog'), where('type', 'in', CHIN_TYPES), orderBy('createdAt', 'desc'), limit(CHIN_LOG_LIMIT),
    ));
    chinLogs = snap.docs.map((d) => { const r = d.data(); return { ...r, createdAtMs: r.createdAt?.toMillis?.() ?? 0 }; });
    renderChinchiro();
    resolveOmikujiNames(chinLogs.map((r) => r.userId), renderChinchiro);
  } catch (e) {
    console.error('[admin] chinchiro log load failed', e);
    chinListEl.innerHTML = '読み込みに失敗しました。';
  }
}

function renderChinchiro() {
  if (!chinListEl) return;
  const nameCell = (id, name) => `<td style="white-space:nowrap; max-width:140px; overflow:hidden; text-overflow:ellipsis;" title="${escapeHtml(name)}">
    <span class="admin-user-link" data-omikuji-id="${escapeHtml(id)}" style="cursor:pointer; color:#2a6fdb; text-decoration:underline;">${escapeHtml(name)}</span></td>`;
  const color = (n) => (n > 0 ? 'color:#1a8a3a;' : n < 0 ? 'color:#c0392b;' : '');
  const table = document.createElement('table');
  table.className = 'user-table';
  if (chinTab === 'users') {
    if (!chinUsers.length) { chinListEl.innerHTML = 'まだ遊んだ人はいません。'; return; }
    table.innerHTML = '<thead><tr><th>順位</th><th>名前</th><th>勝ち負け(累計)</th><th>今月</th><th>回数</th><th>持ちUP</th><th>最後に遊んだ日時</th></tr></thead><tbody></tbody>';
    const tb = table.querySelector('tbody');
    chinUsers.forEach((u, i) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td>${i + 1}</td>${nameCell(u.id, u.name)}
        <td style="text-align:right; ${color(u.net)}">${fmtUp(u.net)}</td>
        <td style="text-align:right; ${color(u.month)}">${fmtUp(u.month)}</td>
        <td style="text-align:right;">${u.games.toLocaleString()}</td>
        <td style="text-align:right;">${u.up.toLocaleString()}</td>
        <td style="white-space:nowrap;">${u.lastMs ? escapeHtml(fmtTimestamp(u.lastMs)) : ''}</td>`;
      tb.appendChild(tr);
    });
  } else {
    const rows = chinLogs || [];
    if (!rows.length) { chinListEl.innerHTML = 'まだ履歴はありません。'; return; }
    table.innerHTML = '<thead><tr><th>日時</th><th>名前</th><th>種類</th><th>卓</th><th>UP</th></tr></thead><tbody></tbody>';
    const tb = table.querySelector('tbody');
    rows.forEach((r) => {
      const tr = document.createElement('tr');
      tr.innerHTML = `<td style="white-space:nowrap;">${escapeHtml(fmtTimestamp(r.createdAtMs))}</td>${nameCell(r.userId, lookupOmikujiName(r.userId))}
        <td style="white-space:nowrap;">${escapeHtml(UP_LOG_TYPE_LABELS[r.type] || r.type)}</td>
        <td style="white-space:nowrap;">${r.meta?.rate ? `${r.meta.rate}UP卓` : ''}</td>
        <td style="text-align:right; ${color(r.amount)}">${fmtUp(r.amount)}</td>`;
      tb.appendChild(tr);
    });
  }
  table.querySelectorAll('[data-omikuji-id]').forEach((el) => {
    el.addEventListener('click', () => openEditorByOmikujiId(el.dataset.omikujiId));
  });
  chinListEl.innerHTML = '';
  chinListEl.appendChild(table);
}
