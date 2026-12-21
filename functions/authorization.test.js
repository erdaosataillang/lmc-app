"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {authorizationClaims, authorizationState, synchronizeAuthorization} = require("./authorization");

test("停止・無効化・未登録のアカウントに管理権限を与えない", () => {
  for (const user of [null, {role: "admin", disabled: true}, {role: "admin", active: false}]) {
    assert.deepEqual(authorizationClaims(user), {line: true, registered: false, admin: false, adminRole: ""});
  }
  assert.equal(authorizationClaims({role: "lmc_normal"}).registered, true);
});

test("現在の役割と期限に対応する管理ロールを発行する", () => {
  const now = 1800000000000;
  for (const user of [{role: "LMC_ADMIN"}, {role: ["normal", "lmc_admin"]}, {roll: {admin: "true"}}]) {
    assert.equal(authorizationClaims(user, now).admin, true);
    assert.ok(authorizationClaims(user, now).adminRole);
  }
  const future = `lmc_limit_${now + 60000}`;
  assert.equal(authorizationClaims({role: [future]}, now).adminRole, future);
  for (const role of [`lmc_limit_${now}`, `lmc_limit_${now}suffix`, "not_admin"]) {
    assert.equal(authorizationClaims({role}, now).admin, false);
  }
});

test("停止と再有効化を権限変更として検知し、プロフィール編集では失効しない", () => {
  const base = {role: "lmc_admin", name: "before"};
  assert.notEqual(authorizationState(base), authorizationState({...base, disabled: true}));
  assert.notEqual(authorizationState(base), authorizationState({...base, active: false}));
  assert.notEqual(authorizationState(base), authorizationState({...base, role: "lmc_normal"}));
  assert.equal(authorizationState(base), authorizationState({...base, name: "after", authValidAfter: 123}));
});

test("停止フラグを変更すると権限とセッションを失効し、遅延イベントでも現時点の状態を使う", async () => {
  const calls = [];
  const current = {role: "lmc_admin", disabled: true, authValidAfter: 10};
  const ref = {get: async () => ({exists: true, data: () => current, get: key => current[key], ref})};
  const db = {doc: () => ref, runTransaction: async callback => callback({get: () => ref.get(), update: (_ref, values) => {Object.assign(current, values);}})};
  const auth = {setCustomUserClaims: async (_uid, claims) => calls.push(claims), revokeRefreshTokens: async uid => calls.push(uid)};
  const before = {role: "lmc_admin", disabled: false};
  const after = {role: "lmc_admin", disabled: true};
  assert.equal(await synchronizeAuthorization({db, auth}, {uid: "member", before, after}, 200000), true);
  assert.equal(calls[0].admin, false);
  assert.equal(calls[0].registered, false);
  assert.equal(current.authValidAfter, 200);
  assert.equal(calls[1], "member");
  calls.length = 0;
  await synchronizeAuthorization({db, auth}, {uid: "member", before: {role: "normal"}, after: {role: "admin"}}, 190000);
  assert.equal(calls[0].admin, false);
  assert.equal(current.authValidAfter, 200);
  calls.length = 0;
  assert.equal(await synchronizeAuthorization({db, auth}, {uid: "member", before: current, after: {...current, name: "updated"}}), false);
  assert.equal(calls.length, 0);
});
