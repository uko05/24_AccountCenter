// script.js
import { app, db } from './firebaseConfig.js';
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword, onAuthStateChanged,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  doc, setDoc, collection, addDoc, serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { getDoc } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import { genshinChars } from 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/01_Genshin/chara_data/genshin_chars.js';
import { starrailChars } from 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/02_Starrail/chara_data/starrail_chars.js';

const LS_OMIKUJI_UID = 'genshinOmikuji_userId';
const AUTH_EMAIL_SUFFIX = '@uko05.internal';
// admin/admin.js, firestore.rules と同じ値にすること
const ADMIN_UID = 'UPInlRxp2eM8OI3p18UU1d3OzNc2';

const auth = getAuth(app);

const GENSHIN_ICON_BASE  = 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/01_Genshin/chara_icon/';
const STARRAIL_ICON_BASE = 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/02_Starrail/chara_icon/';
const DEFAULT_AVATAR_URL = 'https://cdn.jsdelivr.net/gh/uko05/99_SharedImage@main/00_common/image/sonota.png';

// ===== i18n =====
const i18n = {
  ja: {
    pageTitle: 'アカウント管理',
    headerSub: 'おみくじ等の記録の確認・引き継ぎはこちらから',
    introTitle: 'このページについて（登録は任意です）',
    introDesc: 'うーこの部屋ではアカウント登録せずに全ての機能を利用することができます。ただし原神おみくじなど一部ページでは情報を端末に保存しており、機種変更や別端末で開いた場合、異なるデータとして扱われます。当画面で事前にIDとパスワードを設定しておくことで、データの引継ぎが可能となります。',
    uidTitle: '現在のUID',
    uidDesc: 'この端末でおみくじサイトなどを使うと自動的に発行されるIDです。通常はこの値を覚えておく必要はありません。',
    uidLoading: '読み込み中…',
    uidNone: 'この端末ではまだ発行されていません（登録するか、うーこの部屋のサイトを使うと自動で発行されます）',
    linkModeTitle: '他サイトへのリンクの開き方',
    linkModeDesc: 'うーこの部屋の他のサイト（メニューのリンクなど）を新しいタブで開くか、同じタブで開くか選べます。登録不要でこの端末・IDに反映されます。',
    linkModeNewTab: '新しいタブで開く（既定）',
    linkModeSameTab: '同じタブで開く（画面がそのまま切り替わる）',
    linkModeSaveOk: '設定しました。',
    linkModeSaveFail: '設定に失敗しました。時間をおいて再度お試しください。',
    feedDupeTitle: 'おみくじ：持っている裏面を「みんなの結果」に出す',
    feedDupeDesc: 'UP交換所で交換した品のオン・オフです。オフにしても交換した品はなくならないので、いつでもまたオンにできます。',
    feedDupeDaily: '持っている裏面も「みんなの結果」に出す（1日5件まで）',
    feedDupeMilestone: '5枚ごとに「○枚目」を「みんなの結果」に出す',
    feedDupeUntil: (d) => `（${d}まで）`,
    registerTitle: 'アカウント登録（任意）',
    authTitle: 'ログイン・アカウント登録（任意）',
    registerTabTitle: '新規登録',
    registerDesc: 'ID・パスワードを設定すると、機種変した際もログインするだけで今までのデータを引き継げます。登録しなくても今まで通り使えます。',
    labelId: 'ID',
    labelPassword: 'パスワード',
    idPlaceholder: '半角英数字など',
    pwPlaceholder: '6文字以上',
    registerBtn: '登録する',
    loginTitle: 'ログイン',
    loginDesc: '登録済みの方はこちら。ログインすると、この端末に今までのデータが引き継がれます。',
    loginBtn: 'ログインする',
    openOmikuji: '原神おみくじを開く',
    mergeTitle: 'アカウント未登録のまま機種変した方へ',
    mergeDesc: 'アカウント登録している方は、上の「ログイン」からIDとパスワードでログインするだけで引き継げます（申請は不要です）。\n\n登録しないまま機種変・ブラウザの変更などをした方は、ここから引き継ぎを申請できます。原神おみくじで入力していた「名前」と「誕生日」を入力してください。管理者が確認したうえで、この端末にデータを引き継ぎます（すぐには反映されません）。\n\n引き継げるのは、原神おみくじのデータ（占いの記録・UP・裏面デザイン・アチーブメントなど）です。フレンド承認板などほかのサイトのデータは引き継げません。\n\n引き継ぎが終わったら、次に備えてアカウント登録しておくのがおすすめです。',
    labelMergeName: 'おみくじ時に入力した名前',
    labelBirthday: '誕生日',
    mergeBtn: '申請する',
    mergeContactDesc: '原神おみくじで名前を入力していなかった方や、うまく申請できない方は、下のX（Twitter）かDiscordからご連絡ください。',
    sadLabel: '＜友達ください…',
    adminPanelLink: '管理者画面を開く',

    avatarTitle: 'アバターアイコン設定',
    avatarDesc: '原神・スタレのキャラクターを選んで、おみくじサイトなどで表示される丸型アイコンを設定できます。',
    avatarGenshinTab: '原神',
    avatarStarrailTab: 'スタレ',
    avatarSaveOk: 'アイコンを設定しました。',

    msgFillIdPw: 'IDとパスワードを入力してください。',
    msgNeedOmikujiFirst: '先におみくじサイトを一度使ってから登録してください。',
    msgRegisterOk: '登録が完了し、そのままログインしました。この端末には今まで通りのデータが残っています。',
    msgLoginOk: 'ログインしました。この端末に今までのデータを引き継ぎました。',
    msgLoginNoLink: 'ログインは成功しましたが、紐づくデータが見つかりませんでした。お手数ですが連絡してください。',
    msgFillMerge: '名前と誕生日を入力してください。',
    msgNeedOmikujiFirstMerge: '先にこの端末でおみくじサイトを一度開いてから申請してください。',
    msgMergeOk: '申請を受け付けました。管理者が確認後、データを引き継ぎます。',
    msgMergeFail: '送信に失敗しました',
    msgMergeDaily: '申請は1日1回までです。管理者の確認をお待ちください。',
    errUsedId: 'そのIDは既に使われています。別のIDを選んでください。',
    errWeakPw: 'パスワードは6文字以上にしてください。',
    errInvalidId: 'IDに使えない文字が含まれています。',
    errWrongLogin: 'IDまたはパスワードが違います。',
    errGeneric: 'エラーが発生しました',
  },
  en: {
    pageTitle: 'Account Center',
    headerSub: 'Check and transfer your omikuji records here',
    introTitle: 'About this page (registration is optional)',
    introDesc: 'You can use every feature of Uko\'s Room without creating an account. That said, some pages — like Genshin Omikuji — store your data on the device itself, so switching devices or opening the site on a different device will look like a different, blank account. Setting an ID and password here in advance lets you carry that data over.',
    uidTitle: 'Your current UID',
    uidDesc: 'This ID is issued automatically on this device when you use a site like the omikuji. You usually do not need to remember it.',
    uidLoading: 'Loading…',
    uidNone: 'Not issued on this device yet (it is issued automatically when you register or use one of the sites).',
    linkModeTitle: 'How links to other sites open',
    linkModeDesc: 'Choose whether links to other うーこの部屋 sites (like the menu) open in a new tab or the same tab. No registration needed — this applies to this device/ID.',
    linkModeNewTab: 'Open in a new tab (default)',
    linkModeSameTab: 'Open in the same tab (navigates away)',
    linkModeSaveOk: 'Saved.',
    linkModeSaveFail: 'Failed to save. Please try again later.',
    feedDupeTitle: 'Omikuji: owned backs in the feed',
    feedDupeDesc: 'Turn the items you redeemed at the UP Exchange on or off. Turning them off does not remove them; you can turn them back on anytime.',
    feedDupeDaily: 'Post owned backs to the feed (up to 5 per day)',
    feedDupeMilestone: 'Post every 5th copy ("copy #N") to the feed',
    feedDupeUntil: (d) => `(until ${d})`,
    registerTitle: 'Register an account (optional)',
    authTitle: 'Log in / Register (optional)',
    registerTabTitle: 'Register',
    registerDesc: 'Set an ID and password to keep your data even after switching devices — just log in on the new device. Everything still works fine without registering.',
    labelId: 'ID',
    labelPassword: 'Password',
    idPlaceholder: 'letters/numbers, etc.',
    pwPlaceholder: '6+ characters',
    registerBtn: 'Register',
    loginTitle: 'Log in',
    loginDesc: 'Already registered? Log in here to bring your data to this device.',
    loginBtn: 'Log in',
    openOmikuji: 'Open Genshin Omikuji',
    mergeTitle: 'Switched devices without an account?',
    mergeDesc: 'If you have an account, just log in with your ID and password above to bring your data over (no request needed).\n\nIf you switched devices or browsers without registering, you can request a transfer here. Enter the name and birthday you used in Genshin Omikuji. The admin will verify and transfer your data to this device (not instant).\n\nOnly your Genshin Omikuji data can be transferred (fortune history, UP, card backs, achievements, etc.). Data from other sites such as the Friend Board cannot be transferred.\n\nAfter the transfer, we recommend registering an account so you won\'t need to request again.',
    labelMergeName: 'Name used on the omikuji site',
    labelBirthday: 'Birthday',
    mergeBtn: 'Submit request',
    mergeContactDesc: 'If you didn\'t enter a name in Genshin Omikuji, or the request doesn\'t work for you, please contact us via X (Twitter) or Discord below.',
    sadLabel: '< Follow me on X!',
    adminPanelLink: 'Open admin panel',

    avatarTitle: 'Avatar icon',
    avatarDesc: 'Pick a Genshin or Star Rail character to use as your round avatar icon, shown on the omikuji site and others.',
    avatarGenshinTab: 'Genshin',
    avatarStarrailTab: 'Star Rail',
    avatarSaveOk: 'Avatar saved.',

    msgFillIdPw: 'Please enter an ID and password.',
    msgNeedOmikujiFirst: 'Please use the omikuji site once before registering.',
    msgRegisterOk: 'Registration complete — you are now logged in. Your data on this device is unchanged.',
    msgLoginOk: 'Logged in. Your data has been transferred to this device.',
    msgLoginNoLink: 'Login succeeded, but no linked data was found. Please contact us.',
    msgFillMerge: 'Please enter your name and birthday.',
    msgNeedOmikujiFirstMerge: 'Please open the omikuji site on this device once before submitting.',
    msgMergeOk: 'Request received. The admin will transfer your data after verifying.',
    msgMergeFail: 'Failed to send',
    msgMergeDaily: 'You can submit only once a day. Please wait for the admin to check it.',
    errUsedId: 'That ID is already taken. Please choose another.',
    errWeakPw: 'Password must be at least 6 characters.',
    errInvalidId: 'That ID contains characters that cannot be used.',
    errWrongLogin: 'Incorrect ID or password.',
    errGeneric: 'An error occurred',
  },
};

let currentLang = 'ja';
function t(key) { return i18n[currentLang][key] ?? key; }

function applyLang(lang) {
  currentLang = (lang === 'en') ? 'en' : 'ja';
  document.documentElement.lang = currentLang;
  localStorage.setItem('lang', currentLang);

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (i18n[currentLang][key] !== undefined) el.textContent = i18n[currentLang][key];
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.dataset.i18nPlaceholder;
    if (i18n[currentLang][key] !== undefined) el.placeholder = i18n[currentLang][key];
  });

  uidBox.textContent = getCurrentOmikujiUid() || t('uidNone');
  if (!avatarSection.classList.contains('hidden')) { renderElemTabs(); renderCharList(); }
}

function initLangSwitch() {
  const saved = localStorage.getItem('lang') || 'ja';
  const radio = document.querySelector(`input[name="lang"][value="${saved}"]`);
  if (radio) radio.checked = true;

  document.querySelectorAll('input[name="lang"]').forEach((r) => {
    r.addEventListener('change', (e) => applyLang(e.target.value));
  });

  applyLang(saved);
}

// ===== 共通ヘルパー =====
function getCurrentOmikujiUid() {
  return localStorage.getItem(LS_OMIKUJI_UID) || '';
}

// 共有IDがまだこの端末に無ければ、ここで発行する(2026-10-04)。以前は「先におみくじサイトを
// 一度使ってから」と案内していたが、IDの形式は各サイト共通(14_GenshinOmikuji/userData.js と同じ)
// なので、アカウント管理で発行しても同じように使える
function ensureOmikujiUid() {
  let id = getCurrentOmikujiUid();
  if (!id) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    id = 'u_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(LS_OMIKUJI_UID, id);
    uidBox.textContent = id;
  }
  return id;
}

function toAuthEmail(loginId) {
  return `${loginId.trim()}${AUTH_EMAIL_SUFFIX}`;
}

function showMsg(el, text, isError) {
  el.textContent = text;
  el.classList.toggle('error', !!isError);
  el.classList.toggle('ok', !isError);
}

// ブラウザのパスワード保存プロンプトを明示的に呼び出す(対応ブラウザのみ)
async function offerSaveCredential(id, pw) {
  if (!('PasswordCredential' in window)) return;
  try {
    await navigator.credentials.store(new PasswordCredential({ id, password: pw, name: id }));
  } catch { /* 対応していない・拒否された場合は無視 */ }
}

function authErrorMessage(e) {
  switch (e.code) {
    case 'auth/email-already-in-use': return t('errUsedId');
    case 'auth/weak-password':        return t('errWeakPw');
    case 'auth/invalid-email':        return t('errInvalidId');
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':       return t('errWrongLogin');
    default:                          return `${t('errGeneric')}（${e.code || e.message}）`;
  }
}

// ===== UID表示 =====
const uidBox = document.getElementById('current-uid');

// ===== リンクの開き方設定(2026-09-21追加) =====
// omikujiUsers/{uid}.linkOpenMode('newTab'(既定)|'sameTab')。登録(ログイン)は
// 不要で、匿名UIDだけで保存・反映される。実際にリンクのtargetを出し分ける処理は
// 00_TopPage/shared/sidebar.js(および18_gazou/17_storageのベンダー版)側にある
// (uko05.github.io宛リンクをdocument全体から自動検出して適用する仕組み)。
// このページ自身もsidebar.jsを読み込んでいるため、window.UkoLinkMode.apply()を
// 呼んで変更直後にこのページ内のリンクにも即反映させる。
const linkModeRadios = document.querySelectorAll('input[name="link-mode"]');
const linkModeMsg = document.getElementById('link-mode-msg');

async function loadLinkModePref() {
  const uidNow = getCurrentOmikujiUid();
  if (!uidNow) return; // 未発行ならHTML側の既定(newTab)のまま
  try {
    const snap = await getDoc(doc(db, 'omikujiUsers', uidNow));
    const mode = snap.exists() && snap.data().linkOpenMode === 'sameTab' ? 'sameTab' : 'newTab';
    linkModeRadios.forEach((r) => { r.checked = r.value === mode; });
  } catch (e) {
    console.error('[account] link mode load failed', e);
  }
}

linkModeRadios.forEach((radio) => {
  radio.addEventListener('change', async () => {
    const uidNow = ensureOmikujiUid();
    const mode = radio.value;
    try {
      await setDoc(doc(db, 'omikujiUsers', uidNow), { linkOpenMode: mode }, { merge: true });
      try { localStorage.setItem('ukoLinkOpenMode', mode); } catch (e) {}
      if (window.UkoLinkMode) window.UkoLinkMode.apply(mode);
      showMsg(linkModeMsg, t('linkModeSaveOk'), false);
    } catch (e) {
      console.error('[account] link mode save failed', e);
      showMsg(linkModeMsg, t('linkModeSaveFail'), true);
    }
  });
});

loadLinkModePref();

// ===== おみくじ：持っている裏面のフィード(2026-12-11) =====
// UP交換所の品(sitePerks.omikuji.dupeFeedUntil=30日券 / dupeFeedMilestone=5枚ごと)を持っている人だけに出す。
// オフは omikujiUsers.feedSettings.dupeDailyOff / dupeMilestoneOff(おみくじの feed.js drawGachaTransaction が読む)
const feedDupeSection = document.getElementById('feed-dupe-section');
const feedDupeMsg = document.getElementById('feed-dupe-msg');
const feedDupeDaily = document.getElementById('feed-dupe-daily');
const feedDupeMilestone = document.getElementById('feed-dupe-milestone');

async function loadFeedDupePref() {
  const uidNow = getCurrentOmikujiUid();
  if (!uidNow || !feedDupeSection) return;
  try {
    const snap = await getDoc(doc(db, 'omikujiUsers', uidNow));
    if (!snap.exists()) return;
    const data = snap.data();
    const perks = data.sitePerks?.omikuji || {};
    const fs = data.feedSettings || {};
    const untilMs = perks.dupeFeedUntil?.toMillis?.() || 0;
    const hasDaily = untilMs > Date.now();
    const hasMilestone = perks.dupeFeedMilestone === true;
    document.getElementById('feed-dupe-daily-row').classList.toggle('hidden', !hasDaily);
    document.getElementById('feed-dupe-milestone-row').classList.toggle('hidden', !hasMilestone);
    feedDupeDaily.checked = !fs.dupeDailyOff;
    feedDupeMilestone.checked = !fs.dupeMilestoneOff;
    if (hasDaily) {
      const d = new Date(untilMs);
      document.getElementById('feed-dupe-daily-until').textContent =
        t('feedDupeUntil')(`${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`);
    }
    feedDupeSection.classList.toggle('hidden', !(hasDaily || hasMilestone));
  } catch (e) {
    console.error('[account] feed dupe load failed', e);
  }
}

[[feedDupeDaily, 'dupeDailyOff'], [feedDupeMilestone, 'dupeMilestoneOff']].forEach(([box, key]) => {
  box?.addEventListener('change', async () => {
    const uidNow = getCurrentOmikujiUid();
    if (!uidNow) return;
    try {
      await setDoc(doc(db, 'omikujiUsers', uidNow), { feedSettings: { [key]: !box.checked } }, { merge: true });
      showMsg(feedDupeMsg, t('linkModeSaveOk'), false);
    } catch (e) {
      console.error('[account] feed dupe save failed', e);
      showMsg(feedDupeMsg, t('linkModeSaveFail'), true);
    }
  });
});

loadFeedDupePref();

// ===== ログイン・新規登録のタブ(2026-10-04、1つのグループにまとめた) =====
document.querySelectorAll('[data-auth-tab]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const tab = btn.dataset.authTab;
    document.querySelectorAll('[data-auth-tab]').forEach((b) => b.classList.toggle('active', b === btn));
    document.querySelectorAll('[data-auth-panel]').forEach((p) => p.classList.toggle('hidden', p.dataset.authPanel !== tab));
  });
});

// ===== 登録 =====
const registerForm = document.getElementById('register-form');
const registerBtn = document.getElementById('register-btn');
const registerMsg = document.getElementById('register-msg');

registerForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('reg-id').value.trim();
  const pw = document.getElementById('reg-pw').value;

  if (!id || !pw) { showMsg(registerMsg, t('msgFillIdPw'), true); return; }

  const uidNow = ensureOmikujiUid();

  registerBtn.disabled = true;
  try {
    const cred = await createUserWithEmailAndPassword(auth, toAuthEmail(id), pw);
    await setDoc(doc(db, 'accountLinks', cred.user.uid), {
      omikujiUserId: uidNow,
      loginId: id,
      createdAt: serverTimestamp(),
    });
    // createUserWithEmailAndPassword の時点でログイン状態になっている
    // (onAuthStateChanged は accountLinks を書く前に発火するので、アイコン設定などはここで読み直す)
    showMsg(registerMsg, t('msgRegisterOk'), false);
    uidBox.textContent = uidNow;
    loadAvatarSection(cred.user.uid);
    await offerSaveCredential(id, pw);
  } catch (e) {
    showMsg(registerMsg, authErrorMessage(e), true);
  } finally {
    registerBtn.disabled = false;
  }
});

// ===== ログイン =====
const loginForm = document.getElementById('login-form');
const loginBtn = document.getElementById('login-btn');
const loginMsg = document.getElementById('login-msg');

loginForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = document.getElementById('login-id').value.trim();
  const pw = document.getElementById('login-pw').value;

  if (!id || !pw) { showMsg(loginMsg, t('msgFillIdPw'), true); return; }

  loginBtn.disabled = true;
  try {
    const cred = await signInWithEmailAndPassword(auth, toAuthEmail(id), pw);
    const linkSnap = await getDoc(doc(db, 'accountLinks', cred.user.uid));

    if (linkSnap.exists() && linkSnap.data().omikujiUserId) {
      localStorage.setItem(LS_OMIKUJI_UID, linkSnap.data().omikujiUserId);
      uidBox.textContent = linkSnap.data().omikujiUserId;
      showMsg(loginMsg, t('msgLoginOk'), false);
      await offerSaveCredential(id, pw);
    } else {
      showMsg(loginMsg, t('msgLoginNoLink'), true);
    }
  } catch (e) {
    showMsg(loginMsg, authErrorMessage(e), true);
  } finally {
    loginBtn.disabled = false;
  }
});

// ===== 機種変申請 =====
const mergeBtn = document.getElementById('merge-btn');
const mergeMsg = document.getElementById('merge-msg');

mergeBtn.addEventListener('click', async () => {
  const name = document.getElementById('merge-name').value.trim();
  const birthday = document.getElementById('merge-birthday').value;

  if (!name || !birthday) { showMsg(mergeMsg, t('msgFillMerge'), true); return; }

  const uidNow = ensureOmikujiUid();
  // 1日1回まで: IDは「UID_日本時間の日数」(ルールでサーバーの時刻と照合する)
  const dayNo = Math.floor((Date.now() + 9 * 3600000) / 86400000);
  const lsKey = 'accountMergeRequestDay';
  try {
    if (localStorage.getItem(lsKey) === String(dayNo)) { showMsg(mergeMsg, t('msgMergeDaily'), true); return; }
  } catch (_) { /* 読めなくてもサーバー側で弾く */ }

  mergeBtn.disabled = true;
  try {
    await setDoc(doc(db, 'mergeRequests', `${uidNow}_${dayNo}`), {
      name, birthday,
      newUserId: uidNow,
      status: 'pending',
      createdAt: serverTimestamp(),
    });
    showMsg(mergeMsg, t('msgMergeOk'), false);
    try { localStorage.setItem(lsKey, String(dayNo)); } catch (_) { /* 無視 */ }
    document.getElementById('merge-name').value = '';
    document.getElementById('merge-birthday').value = '';
  } catch (e) {
    if (e.code === 'permission-denied') {
      // 今日すでに申請済み(同じIDが既にある)。日付の変わり目で端末の時計がずれている時もここに来る
      try { localStorage.setItem(lsKey, String(dayNo)); } catch (_) { /* 無視 */ }
      showMsg(mergeMsg, t('msgMergeDaily'), true);
    } else {
      showMsg(mergeMsg, `${t('msgMergeFail')}（${e.code || e.message}）`, true);
    }
  } finally {
    mergeBtn.disabled = false;
  }
});

// ===== アバターアイコン設定 =====
const ELEM_LABELS = {
  ja: { hi: '炎', mizu: '水', koori: '氷', kaminari: '雷', kusa: '草', kaze: '風', iwa: '岩', kyosuu: '虚数', ryoushi: '量子', butsuri: '物理' },
  en: { hi: 'Fire', mizu: 'Hydro', koori: 'Ice', kaminari: 'Lightning', kusa: 'Dendro', kaze: 'Wind', iwa: 'Geo', kyosuu: 'Imaginary', ryoushi: 'Quantum', butsuri: 'Physical' },
};
const GAME_ELEMS = {
  genshin:  ['hi', 'mizu', 'koori', 'kaminari', 'kusa', 'kaze', 'iwa'],
  starrail: ['hi', 'koori', 'kaze', 'kaminari', 'kyosuu', 'ryoushi', 'butsuri'],
};
const GAME_CHARS = { genshin: genshinChars, starrail: starrailChars };
const GAME_ICON_BASE = { genshin: GENSHIN_ICON_BASE, starrail: STARRAIL_ICON_BASE };

const avatarSection  = document.getElementById('avatar-section');
const avatarPreview  = document.getElementById('avatar-current-preview');
const avatarGameTabs = document.getElementById('avatar-game-tabs');
const avatarElemTabs = document.getElementById('avatar-elem-tabs');
const avatarCharList = document.getElementById('avatar-char-list');
const avatarMsg      = document.getElementById('avatar-msg');

let avatarGame = 'genshin';
let avatarElem = GAME_ELEMS.genshin[0];
let avatarOmikujiUid = null;

function avatarIconUrl(game, icon) {
  return `${GAME_ICON_BASE[game]}${icon}`;
}

function setAvatarPreview(game, icon) {
  avatarPreview.src = (game && icon) ? avatarIconUrl(game, icon) : DEFAULT_AVATAR_URL;
}

function renderElemTabs() {
  avatarElemTabs.innerHTML = '';
  GAME_ELEMS[avatarGame].forEach((elem, i) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'avatar-elem-tab-btn' + (i === 0 ? ' active' : '');
    btn.dataset.elem = elem;
    btn.textContent = ELEM_LABELS[currentLang][elem];
    btn.addEventListener('click', () => {
      avatarElemTabs.querySelectorAll('.avatar-elem-tab-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      avatarElem = elem;
      renderCharList();
    });
    avatarElemTabs.appendChild(btn);
  });
  avatarElem = GAME_ELEMS[avatarGame][0];
}

function renderCharList() {
  avatarCharList.innerHTML = '';
  const chars = GAME_CHARS[avatarGame].filter((c) => c.element === avatarElem);
  chars.forEach((c) => {
    const name = c.name || c.icon.replace(/\.\w+$/, '');
    const thumb = document.createElement('button');
    thumb.type = 'button';
    thumb.className = 'avatar-char-thumb';
    thumb.title = name;
    const img = document.createElement('img');
    img.src = avatarIconUrl(avatarGame, c.icon);
    img.alt = name;
    img.loading = 'lazy';
    thumb.appendChild(img);
    thumb.addEventListener('click', () => selectAvatar(avatarGame, c.icon));
    avatarCharList.appendChild(thumb);
  });
}

avatarGameTabs.querySelectorAll('.avatar-game-tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    avatarGameTabs.querySelectorAll('.avatar-game-tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    avatarGame = btn.dataset.game;
    renderElemTabs();
    renderCharList();
  });
});

async function selectAvatar(game, icon) {
  if (!avatarOmikujiUid) return;
  try {
    await setDoc(doc(db, 'userAvatars', avatarOmikujiUid), {
      game, icon, updatedAt: serverTimestamp(),
    });
    setAvatarPreview(game, icon);
    showMsg(avatarMsg, t('avatarSaveOk'), false);
  } catch (e) {
    showMsg(avatarMsg, `${t('errGeneric')}（${e.code || e.message}）`, true);
  }
}

async function loadAvatarSection(authUid) {
  const linkSnap = await getDoc(doc(db, 'accountLinks', authUid));
  if (!linkSnap.exists() || !linkSnap.data().omikujiUserId) {
    avatarSection.classList.add('hidden');
    avatarOmikujiUid = null;
    return;
  }
  avatarOmikujiUid = linkSnap.data().omikujiUserId;
  avatarSection.classList.remove('hidden');

  const avatarSnap = await getDoc(doc(db, 'userAvatars', avatarOmikujiUid));
  if (avatarSnap.exists()) {
    setAvatarPreview(avatarSnap.data().game, avatarSnap.data().icon);
  } else {
    setAvatarPreview(null, null);
  }
  renderElemTabs();
  renderCharList();
}

// 固定UID、または sharedUserRoles で管理者ロールが付与されたアカウントを管理者として扱う（admin.js, firestore.rulesと合わせること）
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

// ===== 管理者ログイン中のみ管理画面リンクを表示、ログイン中はアバター設定を表示 =====
const adminPanelLink = document.getElementById('admin-panel-link');
onAuthStateChanged(auth, async (user) => {
  adminPanelLink.classList.toggle('hidden', !(await isEffectiveAdmin(user)));
  if (user) {
    loadAvatarSection(user.uid);
  } else {
    avatarSection.classList.add('hidden');
    avatarOmikujiUid = null;
  }
});

initLangSwitch();
