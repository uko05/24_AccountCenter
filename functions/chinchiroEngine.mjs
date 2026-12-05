// chinchiroEngine.mjs — UPチンチロ(28_UpChinchiro)のサイコロの物理計算と、役・精算の決まり(2026-12-05)
//
// 出目のずるを防ぐため、サイコロの転がり方はすべてサーバーで計算する。画面は返した転がり方を再生するだけ。
// 物理の作りは試作(Downloads/チンチロ試作/チンチロ縦画面試作.html)と同じ cannon-es。
// 座標はどんぶりの中心が原点(画面はどんぶりの位置をずらして描く)。
//
// 面の番号と目: BoxGeometry と同じ順(+x, -x, +y, -y, +z, -z)に [3, 4, 1, 6, 2, 5](向かい合う面の合計が7)。
// 画面側も同じ並びで目を貼るので、ここで決めた目と画面の目が一致する。
import * as CANNON from 'cannon-es';

export const ENGINE_VERSION = 1;

// どんぶり: 底は平ら(半径 RF まで)、そこから外は y = K (r-RF)^2
export const RF = 1.0, K = 0.62, RB = 2.75;
export const bowlY = (r) => (r <= RF ? 0 : K * (r - RF) * (r - RF));
export const RIM_Y = bowlY(RB);
export const SZ = 0.6, HALF = SZ / 2;
export const HAND_Y = RIM_Y + 1.9;     // 手に持ったサイコロの高さ
export const HAND_GAP = 1.0;           // 手に持った3つの間隔
export const FENCE = 5.0;              // どんぶりの中心から、台の見えない柵までの距離(四角)
const BASE_VALUES = [3, 4, 1, 6, 2, 5];
const FACE_NORMALS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];

function buildWorld() {
  const world = new CANNON.World({ gravity: new CANNON.Vec3(0, -32, 0) });
  world.allowSleep = true;
  world.broadphase = new CANNON.NaiveBroadphase();
  world.solver.iterations = 12;
  const bowlMat = new CANNON.Material('bowl'), diceMat = new CANNON.Material('dice');
  world.addContactMaterial(new CANNON.ContactMaterial(bowlMat, diceMat, { friction: 0.12, restitution: 0.56 }));
  world.addContactMaterial(new CANNON.ContactMaterial(diceMat, diceMat, { friction: 0.15, restitution: 0.4 }));
  // どんぶりの内側を、傾けた薄い板の輪で作る
  const bowl = new CANNON.Body({ mass: 0, material: bowlMat });
  const BANDS = 8, SEG = 32, TH = 0.3;
  bowl.addShape(new CANNON.Cylinder(RF + 0.05, RF + 0.05, TH, 32), new CANNON.Vec3(0, -TH / 2, 0));
  for (let b = 0; b < BANDS; b++) {
    const r0 = RF + (b / BANDS) * (RB - RF), r1 = RF + ((b + 1) / BANDS) * (RB - RF), rm = (r0 + r1) / 2;
    const y0 = bowlY(r0), y1 = bowlY(r1), ym = (y0 + y1) / 2;
    const slope = Math.atan2(y1 - y0, r1 - r0), len = Math.hypot(r1 - r0, y1 - y0) * 1.08;
    const w = (2 * Math.PI * rm / SEG) * 1.15;
    for (let s = 0; s < SEG; s++) {
      const th = (s / SEG) * Math.PI * 2;
      const q = new CANNON.Quaternion();
      new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -th)
        .mult(new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 0, 1), slope), q);
      const nx = -Math.sin(slope) * Math.cos(th), ny = Math.cos(slope), nz = -Math.sin(slope) * Math.sin(th);
      bowl.addShape(new CANNON.Box(new CANNON.Vec3(len / 2, TH / 2, w / 2)),
        new CANNON.Vec3(rm * Math.cos(th) - nx * TH / 2, ym - ny * TH / 2, rm * Math.sin(th) - nz * TH / 2), q);
    }
  }
  // 縁の上(乗るとションベン)と、どんぶりの外側の面
  {
    const RIM_W = 0.24, O0 = { x: RB + 0.22, y: RIM_Y - 0.08 }, O1 = { x: 1.12, y: -0.36 };
    const oSlope = Math.atan2(O0.y - O1.y, O0.x - O1.x), oLen = Math.hypot(O0.x - O1.x, O0.y - O1.y);
    const oMid = { x: (O0.x + O1.x) / 2, y: (O0.y + O1.y) / 2 };
    for (let s = 0; s < SEG; s++) {
      const th = (s / SEG) * Math.PI * 2;
      const qy = new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 1, 0), -th);
      const rr = RB + RIM_W / 2, w = (2 * Math.PI * rr / SEG) * 1.15;
      bowl.addShape(new CANNON.Box(new CANNON.Vec3(RIM_W / 2, 0.06, w / 2)), new CANNON.Vec3(rr * Math.cos(th), RIM_Y, rr * Math.sin(th)), qy);
      const q = new CANNON.Quaternion();
      qy.mult(new CANNON.Quaternion().setFromAxisAngle(new CANNON.Vec3(0, 0, 1), oSlope), q);
      const px = oMid.x - Math.sin(oSlope) * 0.1, py = oMid.y + Math.cos(oSlope) * 0.1;
      bowl.addShape(new CANNON.Box(new CANNON.Vec3(oLen / 2, 0.1, (2 * Math.PI * oMid.x / SEG) * 0.6)), new CANNON.Vec3(px * Math.cos(th), py, px * Math.sin(th)), q);
    }
  }
  world.addBody(bowl);
  const table = new CANNON.Body({ mass: 0, material: bowlMat, shape: new CANNON.Plane() });
  table.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  table.position.set(0, -0.36, 0);
  world.addBody(table);
  const fence = new CANNON.Body({ mass: 0, material: bowlMat });
  const FH = 4;
  fence.addShape(new CANNON.Box(new CANNON.Vec3(0.2, FH, FENCE + 0.4)), new CANNON.Vec3(-FENCE - 0.2, FH - 0.36, 0));
  fence.addShape(new CANNON.Box(new CANNON.Vec3(0.2, FH, FENCE + 0.4)), new CANNON.Vec3(FENCE + 0.2, FH - 0.36, 0));
  fence.addShape(new CANNON.Box(new CANNON.Vec3(FENCE + 0.4, FH, 0.2)), new CANNON.Vec3(0, FH - 0.36, -FENCE - 0.2));
  fence.addShape(new CANNON.Box(new CANNON.Vec3(FENCE + 0.4, FH, 0.2)), new CANNON.Vec3(0, FH - 0.36, FENCE + 0.2));
  world.addBody(fence);
  const dice = [0, 1, 2].map(() => {
    const b = new CANNON.Body({ mass: 1, material: diceMat, shape: new CANNON.Box(new CANNON.Vec3(HALF, HALF, HALF)) });
    b.sleepSpeedLimit = 0.08; b.sleepTimeLimit = 0.35;
    b.linearDamping = 0.03; b.angularDamping = 0.1;
    world.addBody(b);
    return b;
  });
  return { world, dice, bowl };
}

// 四元数 q で法線 n を回したときの y(上向きの度合い)。v' = v + w*t + q×t、t = 2(q×v)
function upY(q, n) {
  const [x, y, z] = n;
  const tx = 2 * (q.y * z - q.z * y), ty = 2 * (q.z * x - q.x * z), tz = 2 * (q.x * y - q.y * x);
  return y + q.w * ty + (q.z * tx - q.x * tz);
}
const r3 = (v) => Math.round(v * 1000) / 1000;

/**
 * 1投を最後まで計算する。
 * hand: { x, z, sx, sz } 手の位置(どんぶり基準)と、3つを並べる向き(単位ベクトル)
 * dir: { x, z } 投げる向き(単位ベクトル)、power: 0〜1、rnd: () => 0〜1 の乱数
 * noSpill: true なら、こぼれない転がり方が出るまで計算し直す(途中退出の自動の振り)
 * 返す: { f: 30コマ/秒の [x,y,z,qx,qy,qz,qw]×3 を並べた数の列, n: コマ数, s: 音 [[コマ, 強さ, 種類]], faces, out }
 */
export function simulate(hand, dir, power, rnd, noSpill = false) {
  const speed = 1.5 + power * 15;
  const base = [0, 1, 2].map((i) => ({
    p: [hand.x + hand.sx * (i - 1) * HAND_GAP, HAND_Y, hand.z + hand.sz * (i - 1) * HAND_GAP],
    q: randomQuat(rnd),
    v: [dir.x * speed * (0.92 + rnd() * 0.16), 0.5 + power * 2.5, dir.z * speed * (0.92 + rnd() * 0.16)],
    w: [(rnd() - 0.5) * 34, (rnd() - 0.5) * 34, (rnd() - 0.5) * 34],
  }));
  let best = null;
  for (let attempt = 0; attempt < (noSpill ? 24 : 10); attempt++) {
    const { world, dice, bowl } = buildWorld();
    const j = attempt === 0 ? 0 : 0.04 * Math.min(attempt, 10);
    dice.forEach((b, i) => {
      const t = base[i];
      b.position.set(t.p[0], t.p[1], t.p[2]);
      b.quaternion.set(t.q[0], t.q[1], t.q[2], t.q[3]);
      // 自動の振りでこぼれた時は、少しずつ弱めて投げ直す
      const soft = noSpill && attempt > 0 ? Math.max(0.35, 1 - attempt * 0.06) : 1;
      b.velocity.set(t.v[0] * soft * (1 + (rnd() - 0.5) * j), t.v[1], t.v[2] * soft * (1 + (rnd() - 0.5) * j));
      b.angularVelocity.set(t.w[0] + (rnd() - 0.5) * j * 40, t.w[1], t.w[2] + (rnd() - 0.5) * j * 40);
    });
    const frames = [], sounds = [];
    let frame = 0;
    const onCollide = (e) => {
      const v = Math.abs(e.contact.getImpactVelocityAlongNormal());
      if (v > 1.2) {
        const kind = (e.body === bowl || e.target === bowl) ? 0 : (e.body.mass === 0 || e.target.mass === 0 ? 2 : 1);   // 0どんぶり 1サイコロどうし 2台
        sounds.push([frame, Math.round(Math.min(1, v / 9) * 100) / 100, kind]);
      }
    };
    dice.forEach((b) => b.addEventListener('collide', onCollide));
    const MAX = 30 * 8;
    for (; frame < MAX; frame++) {
      for (let k = 0; k < 4; k++) world.step(1 / 120);
      for (const b of dice) frames.push(r3(b.position.x), r3(b.position.y), r3(b.position.z), r3(b.quaternion.x), r3(b.quaternion.y), r3(b.quaternion.z), r3(b.quaternion.w));
      if (frame > 15 && dice.every((b) => b.sleepState !== CANNON.Body.AWAKE)) { frame++; break; }
    }
    const faces = [], out = [];
    let ok = frame < MAX;
    for (const b of dice) {
      let bi = 0, by = -2;
      FACE_NORMALS.forEach((n, i) => { const y = upY(b.quaternion, n); if (y > by) { by = y; bi = i; } });
      const sp = Math.hypot(b.position.x, b.position.z) > RB - 0.05 || b.position.y < -0.05;
      if (!sp && by < 0.95) ok = false;   // 中で斜めに立てかかった → 少しずらして計算し直す
      faces.push(BASE_VALUES[bi]); out.push(sp);
    }
    if (noSpill && out.some(Boolean)) ok = false;
    best = { f: frames, n: frame, s: sounds, faces, out };
    if (ok) return best;
  }
  return best;
}

function randomQuat(rnd) {
  // 一様に散らばる向き
  const u1 = rnd(), u2 = rnd(), u3 = rnd();
  const a = Math.sqrt(1 - u1), b = Math.sqrt(u1);
  return [a * Math.sin(2 * Math.PI * u2), a * Math.cos(2 * Math.PI * u2), b * Math.sin(2 * Math.PI * u3), b * Math.cos(2 * Math.PI * u3)];
}

// ===== 役と精算 =====
// kind: pin / zoro / 456 / me / menashi / 123、rank: 強さ(大きいほど強い)、mult: 勝った時の倍率
export function judge(faces, spilled) {
  if (spilled) return { kind: 'menashi', rank: -5, mult: 1, label: 'ションベン', done: false, spill: true };
  const [a, b, c] = [...faces].sort((x, y) => x - y);
  if (a === b && b === c) return a === 1 ? { kind: 'pin', rank: 99, mult: 5, label: 'ピンゾロ', done: true }
    : { kind: 'zoro', rank: 90 + a, mult: 3, label: `${a}のゾロ目`, done: true };
  if (a === 4 && b === 5 && c === 6) return { kind: '456', rank: 80, mult: 2, label: 'シゴロ', done: true };
  if (a === 1 && b === 2 && c === 3) return { kind: '123', rank: -10, mult: 2, label: 'ヒフミ', done: true };
  if (a === b) return { kind: 'me', rank: c, mult: 1, label: `${c}の目`, done: true };
  if (b === c) return { kind: 'me', rank: a, mult: 1, label: `${a}の目`, done: true };
  return { kind: 'menashi', rank: -5, mult: 1, label: '目なし', done: false };
}
// a から見た b との勝負の倍率(+なら a の勝ち)。同じ強さは引き分け。勝った役の倍率×(負けた側がヒフミなら2)。最大10倍
export function settle(a, b) {
  if (a.rank === b.rank) return 0;
  if (a.rank > b.rank) return a.mult * (b.kind === '123' ? 2 : 1);
  return -b.mult * (a.kind === '123' ? 2 : 1);
}

// CPU・自動の振り: 自分の席の側から、どんぶりの真ん中あたりへ。CPUはたまに強すぎてこぼす
export function autoThrow(seatDir, rnd, { allowSpill = true } = {}) {
  const ux = seatDir.x, uz = seatDir.z;
  const hand = { x: ux * (RB + 0.35), z: uz * (RB + 0.35), sx: -uz, sz: ux };
  const ang = Math.atan2(-uz, -ux) + (rnd() - 0.5) * 0.5;
  const power = allowSpill && rnd() < 0.06 ? 0.75 + rnd() * 0.2 : 0.28 + rnd() * 0.25;
  return { hand, dir: { x: Math.cos(ang), z: Math.sin(ang) }, power };
}
