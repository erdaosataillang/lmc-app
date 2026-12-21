"use strict";

const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {after, before, beforeEach} = test;
const {assertFails, assertSucceeds, initializeTestEnvironment} = require("@firebase/rules-unit-testing");
const {collection, deleteDoc, doc, getDoc, getDocs, setDoc, updateDoc} = require("firebase/firestore");

let environment;
const projectId = "demo-lmc-security";

before(async () => {
  environment = await initializeTestEnvironment({
    projectId,
    firestore: {rules: fs.readFileSync(path.join(__dirname, "..", "firestore.rules"), "utf8")},
  });
});

beforeEach(async () => {
  await environment.clearFirestore();
  await environment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(doc(db, "users", "admin"), {name: "管理", role: "lmc_admin", lineUserId: "admin"});
    await setDoc(doc(db, "users", "member"), {name: "一般", role: "lmc_normal", lineUserId: "member"});
    await setDoc(doc(db, "users", "other"), {name: "他人", tel: "09000000000", role: "lmc_normal", lineUserId: "other"});
    await setDoc(doc(db, "userAdminMemos", "member"), {memo: "管理者専用"});
    await setDoc(doc(db, "bands", "band-a"), {name: "A", creatorId: "other", memberIds: ["other"], memberNames: ["他人"]});
  });
});

after(async () => environment?.cleanup());

function userDb(uid = "member", extra = {}) {
  return environment.authenticatedContext(uid, {line: true, registered: true, admin: false, ...extra}).firestore();
}

test("一般ユーザーは自分を管理者へ昇格できない", async () => {
  await assertFails(updateDoc(doc(userDb(), "users", "member"), {role: "admin"}));
});

test("一般ユーザーは個人情報を含むユーザー一覧を取得できない", async () => {
  await assertFails(getDocs(collection(userDb(), "users")));
});

test("管理メモは管理者だけが読み書きできる", async () => {
  await assertFails(getDoc(doc(userDb(), "userAdminMemos", "member")));
  await assertFails(setDoc(doc(userDb(), "userAdminMemos", "member"), {memo: "改ざん"}));

  const adminDb = environment.authenticatedContext("admin", {line: true, registered: true, admin: true, adminRole: "lmc_admin"}).firestore();
  await assertSucceeds(getDoc(doc(adminDb, "userAdminMemos", "member")));
  await assertSucceeds(setDoc(doc(adminDb, "userAdminMemos", "member"), {memo: "更新"}));
});

test("一般ユーザーは招待処理を迂回してバンドへ参加できない", async () => {
  await assertFails(updateDoc(doc(userDb(), "bands", "band-a"), {memberIds: ["other", "member"]}));
});

test("いいねは自分の追加・削除だけ許可する", async () => {
  const db = userDb();
  await assertSucceeds(updateDoc(doc(db, "bands", "band-a"), {likes: ["member"]}));
  await assertFails(updateDoc(doc(db, "bands", "band-a"), {likes: ["member", "someone-else"]}));
  await assertSucceeds(updateDoc(doc(db, "bands", "band-a"), {likes: []}));
});

test("一般ユーザーは予約を直接確定できない", async () => {
  await assertFails(setDoc(doc(userDb(), "bookings", "attack"), {
    creatorId: "member", bandId: "band-a", status: "confirmed",
  }));
});

test("管理者は管理画面から予約を保存できる", async () => {
  const db = environment.authenticatedContext("admin", {line: true, registered: true, admin: true, adminRole: "lmc_admin"}).firestore();
  await assertSucceeds(setDoc(doc(db, "bookings", "admin-entry"), {type: "event", status: "confirmed"}));
});

test("Cueシートの改訂履歴はメンバーが追加でき、追加後は変更・削除できない", async () => {
  const db = userDb("other");
  await assertSucceeds(setDoc(doc(db, "cuesheets", "band-a_event-a"), {
    bandId: "band-a", eventId: "event-a", bandName: "A",
  }));
  const revision = doc(db, "cuesheets", "band-a_event-a", "revisions", "revision-1");
  await assertSucceeds(setDoc(revision, {
    bandId: "band-a", eventId: "event-a", cueSheetId: "band-a_event-a", bandName: "A",
  }));
  await assertFails(updateDoc(revision, {bandName: "改ざん"}));
  await assertFails(deleteDoc(revision));
});

test("未登録LINEユーザーは安全な初期プロフィールだけ作成できる", async () => {
  const db = environment.authenticatedContext("new-user", {line: true, registered: false, admin: false}).firestore();
  const safe = {
    affiliations: ["urakata", "lmc"], lineUserId: "new-user", role: "lmc_normal", name: "新規",
  };
  await assertSucceeds(setDoc(doc(db, "users", "new-user"), safe));
  await environment.clearFirestore();
  await assertFails(setDoc(doc(db, "users", "new-user"), {...safe, role: "admin"}));
});

test("Cueシートは所属メンバーと管理者だけが読み、所属やイベントの識別子を固定する", async () => {
  const owner = userDb("other");
  const id = "band-a_event-a";
  const sheet = doc(owner, "cuesheets", id);
  await assertSucceeds(getDoc(sheet));
  await assertSucceeds(setDoc(sheet, {bandId: "band-a", eventId: "event-a", bandName: "A"}));
  await assertSucceeds(getDoc(sheet));
  await assertSucceeds(updateDoc(sheet, {bandName: "A2"}));
  await assertFails(getDoc(doc(userDb(), "cuesheets", id)));
  await assertFails(updateDoc(sheet, {eventId: "event-b"}));
  await assertSucceeds(getDoc(doc(userDb("admin", {admin: true, adminRole: "lmc_admin"}), "cuesheets", id)));
});

async function changeUser(uid, values) {
  await environment.withSecurityRulesDisabled(async context => updateDoc(doc(context.firestore(), "users", uid), values));
}

test("古い管理者トークンは降格・停止・削除後に管理情報へアクセスできない", async () => {
  const db = userDb("admin", {admin: true, adminRole: "lmc_admin"});
  const target = doc(db, "userAdminMemos", "member");
  await assertSucceeds(getDoc(target));
  await changeUser("admin", {role: "lmc_normal"});
  await assertFails(getDoc(target));
  await assertFails(setDoc(target, {memo: "denied"}));
  await changeUser("admin", {role: "lmc_admin", disabled: true});
  await assertFails(getDocs(collection(db, "users")));
  await assertFails(getDoc(doc(db, "bands", "band-a")));
  await environment.withSecurityRulesDisabled(async context => deleteDoc(doc(context.firestore(), "users", "admin")));
  await assertFails(getDoc(target));
});

test("利用停止と失効時刻は一般利用者の自己編集にも即時適用する", async () => {
  const db = userDb();
  await changeUser("member", {active: false});
  await assertFails(getDoc(doc(db, "bands", "band-a")));
  await assertFails(updateDoc(doc(db, "users", "member"), {name: "blocked"}));
  await changeUser("member", {active: true, authValidAfter: 100});
  await assertFails(getDoc(doc(userDb("member", {auth_time: 100}), "bands", "band-a")));
  await assertSucceeds(getDoc(doc(userDb("member", {auth_time: 101}), "bands", "band-a")));
});

test("現在の役割だけを認め、通常・配列・マップ・期限付き管理権限を扱う", async () => {
  for (const role of ["LMC_ADMIN", ["lmc_normal", "lmc_admin"], {lmc_admin: "true"}]) {
    await changeUser("admin", {role});
    await assertSucceeds(getDoc(doc(userDb("admin", {admin: true, adminRole: "lmc_admin"}), "userAdminMemos", "member")));
  }
  const future = `lmc_limit_${Date.now() + 60000}`;
  await changeUser("admin", {role: [future]});
  await assertSucceeds(getDoc(doc(userDb("admin", {admin: true, adminRole: future}), "userAdminMemos", "member")));
  const expired = `lmc_limit_${Date.now() - 60000}`;
  await changeUser("admin", {role: expired});
  await assertFails(getDoc(doc(userDb("admin", {admin: true, adminRole: expired}), "userAdminMemos", "member")));
  await changeUser("admin", {role: "lmc_admin"});
  await assertFails(getDoc(doc(userDb("admin", {admin: true}), "userAdminMemos", "member")));
});

test("CueリンクIDに属性やコードを含む値は新規作成と更新の両方で拒否する", async () => {
  const db = userDb("other");
  await assertSucceeds(updateDoc(doc(db, "bands", "band-a"), {latestCueSheetId: "band-a_event-1"}));
  await assertFails(updateDoc(doc(db, "bands", "band-a"), {latestCueSheetId: 'invalid"attribute'}));
  await assertFails(updateDoc(doc(db, "bands", "band-a"), {cueSheetId: "invalid/path"}));
  await assertFails(setDoc(doc(db, "bands", "band-new"), {name: "New", creatorId: "other", memberIds: ["other"], latestCueSheetId: 'invalid"attribute'}));
});
