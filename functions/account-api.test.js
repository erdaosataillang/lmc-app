"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {makeAccountApi, signedChallenge, readChallenge} = require("./account-api");
const key = "a".repeat(64);
const origin = "https://account.urakatabu.com";

function response() {
  return {
    statusCode: 200,
    headers: {},
    set(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; },
  };
}

function request(path, method = "GET", headers = {}, body) {
  return {method, path, body, get: name => headers[name], is: type => type === "application/json"};
}

test("チャレンジの改変・期限切れ・別の鍵を拒否する", () => {
  const ticket = signedChallenge("challenge", key, 1000);
  assert.equal(readChallenge(ticket, key, 2000).challenge, "challenge");
  assert.throws(() => readChallenge("A" + ticket, key, 2000), /invalid_ticket/);
  assert.throws(() => readChallenge(ticket, key, 301000), /invalid_ticket/);
  assert.throws(() => readChallenge(ticket, "b".repeat(64), 2000), /invalid_ticket/);
});

test("セッションなしの表示とパスキーの開始でデータベースにアクセスしない", async () => {
  const handler = makeAccountApi({
    db: null, auth: null, key: () => key,
    loadWebAuthn: async () => ({generateAuthenticationOptions: async () => ({challenge: "test"})}),
  });
  const initial = response();
  await handler(request("/api/v1/session"), initial);
  assert.equal(initial.statusCode, 401);
  assert.equal(initial.headers["Cache-Control"], "private, no-store");
  const start = response();
  await handler(request("/api/v1/passkeys/login/options", "POST", {origin}, {}), start);
  assert.equal(start.statusCode, 200);
  assert.equal(readChallenge(start.body.ticket, key).challenge, "test");
});

test("別オリジンからの操作と、別チャネルのLINEトークンを拒否する", async () => {
  const handler = makeAccountApi({
    db: null, auth: null,
    lineFetch: async () => ({ok: true, json: async () => ({aud: "other", sub: "U" + "a".repeat(32)})}),
  });
  const foreign = response();
  await handler(request("/api/v1/line/sign-in", "POST", {origin: "https://other.example"}, {idToken: "token"}), foreign);
  assert.equal(foreign.statusCode, 403);
  const wrongChannel = response();
  await handler(request("/api/v1/line/sign-in", "POST", {origin}, {idToken: "token"}), wrongChannel);
  assert.equal(wrongChannel.statusCode, 401);
});

test("共通入口は登録済みの戻り先だけを許可し、既存アプリが交換できるコードを発行する", async () => {
  const query = {
    client_id: "invoice", redirect_uri: "https://app.urakatabu.com/invoice/",
    response_type: "code", code_challenge_method: "S256",
    code_challenge: "a".repeat(43), state: "b".repeat(43),
  };
  const writes = [];
  let profile = {name: "利用者"};
  const now = Date.now();
  const db = {collection: collection => ({doc: () => ({
    get: async () => collection === "accountSessions" ? {data: () => ({
      uid: "user", expiresAt: {toMillis: () => now + 60_000}, createdAt: {toMillis: () => now},
    })} : {exists: true, data: () => profile},
    create: async data => writes.push({collection, data}),
  })})};
  const auth = {getUser: async () => ({disabled: false, tokensValidAfterTime: new Date(now - 10000).toISOString()})};
  const handler = makeAccountApi({db, auth});
  const forged = response();
  const metadata = request("/api/v1/authorize");
  metadata.query = {...query, redirect_uri: "https://app.urakatabu.com/recipt/"};
  await handler(metadata, forged);
  assert.equal(forged.statusCode, 400);
  const headers = {origin, cookie: "__session=" + "a".repeat(43)};
  const success = response();
  await handler(request("/api/v1/authorize", "POST", headers, query), success);
  const destination = new URL(success.body.redirect);
  assert.equal(destination.pathname, "/invoice/");
  assert.equal(destination.searchParams.get("state"), query.state);
  assert.match(destination.searchParams.get("auth_code"), /^[\w-]{43}$/);
  assert.equal(writes[0].collection, "receiptAuthorizationCodes");
  assert.equal(writes[0].data.challenge, query.code_challenge);
  profile = {...profile, receiptAccess: false};
  const denied = response();
  await handler(request("/api/v1/authorize", "POST", headers, query), denied);
  assert.equal(denied.statusCode, 403);
  assert.equal(writes.length, 1);
});

test('データ閲覧用コードはadminの直近パスキー認証だけに発行する',async()=>{
 const now=Date.now(),writes=[];let method='line',createdAt=now,role='admin';
 const db={collection:collection=>({doc:()=>({get:async()=>collection==='accountSessions'?{data:()=>({uid:'admin',method,createdAt:{toMillis:()=>createdAt},expiresAt:{toMillis:()=>now+1000000}})}:{exists:true,data:()=>({name:'管理者',role})},create:async data=>writes.push({collection,data})})})};
 const handler=makeAccountApi({db,auth:{getUser:async()=>({disabled:false,tokensValidAfterTime:new Date(now-1000000).toISOString()})}}),query={client_id:'file-database',redirect_uri:'https://file.urakatabu.com/?database_auth=1',response_type:'code',state:'s'.repeat(43),code_challenge:'c'.repeat(43),code_challenge_method:'S256'},headers={origin,cookie:'__session='+'x'.repeat(43)};
 let res=response();await handler(request('/api/v1/authorize','POST',headers,query),res);assert.equal(res.statusCode,401);assert.equal(writes.length,0);
 method='passkey';createdAt=now-180000;res=response();await handler(request('/api/v1/authorize','POST',headers,query),res);assert.equal(res.statusCode,401);
 createdAt=now;role='urakata_all';res=response();await handler(request('/api/v1/authorize','POST',headers,query),res);assert.equal(res.statusCode,403);assert.equal(writes.length,0);
 role='admin';res=response();await handler(request('/api/v1/authorize','POST',headers,query),res);assert.equal(res.statusCode,200);assert.equal(writes[0].collection,'fileDatabaseAuthorizationCodes');assert.equal(writes[0].data.authMethod,'passkey');assert.equal(writes[0].data.authTime.toMillis(),now);
});
