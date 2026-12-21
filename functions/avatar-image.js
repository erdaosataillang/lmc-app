"use strict";

const MAX_AVATAR_BYTES = 3 * 1024 * 1024;
const BUCKETS = new Set(["urakata-app.firebasestorage.app", "urakata-app.appspot.com"]);
const PROFILE_HOSTS = new Set(["profile.line-scdn.net", "obs.line-scdn.net", "sprofile.line-scdn.net", "lh3.googleusercontent.com"]);

function allowedAvatarUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) return null;
    if (PROFILE_HOSTS.has(url.hostname)) return url.href;
    const parts = url.pathname.split("/");
    if (url.hostname === "firebasestorage.googleapis.com" && parts[1] === "v0" && parts[2] === "b" &&
        BUCKETS.has(parts[3]) && parts[4] === "o" && decodeURIComponent(parts.slice(5).join("/")).startsWith("user-images/")) {
      url.searchParams.set("alt", "media");
      return url.href;
    }
    if (url.hostname === "storage.googleapis.com" && BUCKETS.has(parts[1]) && parts[2] === "user-images") return url.href;
    return null;
  } catch (_) { return null; }
}

async function downloadAvatar(value, {fetchImpl = fetch} = {}) {
  const url = allowedAvatarUrl(value);
  if (!url) return null;
  const response = await fetchImpl(url, {redirect: "error", signal: AbortSignal.timeout(5000)});
  const cancel = async () => { await response.body?.cancel().catch(() => {}); };
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_AVATAR_BYTES ||
      !/^image\/(jpeg|png|webp)(?:;|$)/i.test(response.headers.get("content-type") || "")) {
    await cancel();
    return null;
  }
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const {done, value: chunk} = await reader.read();
      if (done) break;
      length += chunk.byteLength;
      if (length > MAX_AVATAR_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks, length);
  } finally { reader.releaseLock(); }
}

module.exports = {allowedAvatarUrl, downloadAvatar, MAX_AVATAR_BYTES};
