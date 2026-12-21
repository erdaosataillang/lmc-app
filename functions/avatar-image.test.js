"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {allowedAvatarUrl, downloadAvatar, MAX_AVATAR_BYTES} = require("./avatar-image");
const allowed = "https://profile.line-scdn.net/profile";

test("画像取得先は許可したプロフィール配信元と自分の画像ストレージだけ", () => {
  for (const url of ["http://profile.line-scdn.net/a", "https://127.0.0.1/a", "https://169.254.169.254/a", "https://example.com/a", "https://profile.line-scdn.net.attacker.example/a", "https://profile.line-scdn.net:444/a", "https://user:pass@profile.line-scdn.net/a", "https://firebasestorage.googleapis.com/v0/b/other-bucket/o/user-images%2Fa"]) {
    assert.equal(allowedAvatarUrl(url), null);
  }
  assert.equal(allowedAvatarUrl(allowed), allowed);
  assert.ok(allowedAvatarUrl("https://firebasestorage.googleapis.com/v0/b/urakata-app.firebasestorage.app/o/user-images%2Fa.jpg?token=x").includes("alt=media"));
});

test("許可していない宛先には通信しない", async () => {
  const result = await downloadAvatar("https://example.com/a", {fetchImpl: () => { throw Error("must not fetch"); }});
  assert.equal(result, null);
});

test("リダイレクトは禁止し、受信中に上限超過を中断する", async () => {
  let canceled = false;
  let reads = 0;
  const body = new ReadableStream({
    pull(controller) { reads++; controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { canceled = true; },
  }, {highWaterMark: 0});
  const result = await downloadAvatar(allowed, {fetchImpl: async (_url, options) => {
    assert.equal(options.redirect, "error");
    assert.ok(options.signal instanceof AbortSignal);
    return new Response(body, {headers: {"content-type": "image/png"}});
  }});
  assert.equal(result, null);
  assert.equal(canceled, true);
  assert.equal(reads, 4);
});

test("サイズ申告が小さくても実サイズを検査し、非画像を拒否する", async () => {
  assert.equal(await downloadAvatar(allowed, {fetchImpl: async () => new Response(new Uint8Array(MAX_AVATAR_BYTES + 1), {headers: {"content-type": "image/jpeg", "content-length": "1"}})}), null);
  assert.equal(await downloadAvatar(allowed, {fetchImpl: async () => new Response("<svg/>", {headers: {"content-type": "image/svg+xml"}})}), null);
  const bytes = await downloadAvatar(allowed, {fetchImpl: async () => new Response(new Uint8Array([1, 2, 3]), {headers: {"content-type": "image/jpeg"}})});
  assert.deepEqual([...bytes], [1, 2, 3]);
});
