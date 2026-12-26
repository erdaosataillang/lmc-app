"use strict";

const {chatProfile, CHAT_REDIRECT_URI} = require("./chat-auth");
const {profileForSchedule} = require("./schedule-validation");

const app = "https://app.urakatabu.com";
const client = (label, redirect, collection, permission) => ({
  label, redirects: Array.isArray(redirect) ? redirect : [redirect], collection, permission,
});

const clients = new Map(Object.entries({
  "lumiscore-ios": client("LumiScore", "lumiscore-next://auth/callback", "lumiScoreAuthorizationCodes", "lumiScoreAccess"),
  "lumiscore-web": client("LumiScore 歌詞ライブラリ", "https://asia-northeast1-urakata-app.cloudfunctions.net/lumiScoreApi/web", "lumiScoreAuthorizationCodes", "lumiScoreAccess"),
  "file-database": client("データベースの本人確認", ["https://file.urakatabu.com/?database_auth=1", "https://urakata-files.web.app/?database_auth=1", "https://urakata-files.firebaseapp.com/?database_auth=1"], "fileDatabaseAuthorizationCodes", "fileAccess"),
  "file-service": client("ファイル", ["https://file.urakatabu.com/", "https://urakata-files.web.app/", "https://urakata-files.firebaseapp.com/"], "fileAuthorizationCodes", "fileAccess"),
  receipt: client("領収書", app + "/recipt/", "receiptAuthorizationCodes", "receiptAccess"),
  invoice: client("請求書", app + "/invoice/", "receiptAuthorizationCodes", "receiptAccess"),
  stage: client("舞台図面", app + "/stage-plan/", "receiptAuthorizationCodes", "stagePlanAccess"),
  "stage-hosted": client("舞台図面", "https://urakata-stage-plan.web.app/stage-plan/", "receiptAuthorizationCodes", "stagePlanAccess"),
  "festival-radio": client("無線機管理", [
    app + "/festival-radios/",
    "https://erdaosataillang.github.io/festival-radios/",
    "https://lmc-festival-radios.brisk-puppy-2157.chatgpt.site/",
  ], "radioAuthorizationCodes", "radioAccess"),
  "backstage-chat": client("バックステージチャット", CHAT_REDIRECT_URI, "chatAuthorizationCodes"),
  "lmc-schedule": client("日程調整", [app + "/schedule/", "https://erdaosataillang.github.io/lmc-schedule/", "https://urakata-lmc-schedule.web.app/"], "scheduleAuthorizationCodes"),
}));

function authorizationRequest(query) {
  const {client_id: id, redirect_uri: redirect, state, code_challenge: challenge} = query || {};
  const entry = clients.get(id);
  if (!entry?.redirects.includes(redirect) || query.response_type !== "code" ||
      query.code_challenge_method !== "S256" || typeof state !== "string" || !/^[\w-]{20,128}$/.test(state) ||
      typeof challenge !== "string" || !/^[\w-]{43}$/.test(challenge)) return null;
  return {id, redirect, state, challenge, entry};
}

function allowsClient(request, uid, data) {
  if (!data || data.disabled === true || data.active === false || typeof data.name !== "string" || !data.name.trim()) return false;
  if (["file-service", "file-database"].includes(request.id)) {
    const roleValues=value=>typeof value==="string"?value.split(/[\s,]+/).map(v=>v.toLowerCase()):Array.isArray(value)?value.flatMap(roleValues):value&&typeof value==="object"?Object.keys(value).filter(k=>value[k]===true||value[k]==="true").map(v=>v.toLowerCase()):[];
    const roles=[...roleValues(data.role),...roleValues(data.roll)];
    if(request.id==="file-database"&&!roles.includes("admin"))return false;
    return data.fileAccess!==false&&(data.fileAccess===true||roles.some(r=>["admin","urakata_all","urakata_normal"].includes(r)));
  }
  if (request.id === "backstage-chat") return chatProfile(uid, data)?.chatAccess === true;
  if (request.id === "lmc-schedule") return Boolean(profileForSchedule(uid, data));
  return data[request.entry.permission] !== false;
}

module.exports = {authorizationRequest, allowsClient};
