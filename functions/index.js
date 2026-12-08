"use strict";

const {initializeApp} = require("firebase-admin/app");
const {getAuth} = require("firebase-admin/auth");
const {FieldValue, Timestamp, getFirestore} = require("firebase-admin/firestore");
const {logger} = require("firebase-functions");
const {onRequest} = require("firebase-functions/v2/https");
const {onSchedule} = require("firebase-functions/v2/scheduler");
const {onDocumentCreated, onDocumentWritten} = require("firebase-functions/v2/firestore");
const {defineSecret} = require("firebase-functions/params");
const {randomBytes} = require("node:crypto");
const {
  CHAT_CLIENT_ID,
  CHAT_REDIRECT_URI,
  chatProfile,
  safeEqual,
  sha256Base64Url,
  validPkceChallenge,
  validPkceVerifier,
} = require("./chat-auth");
const {
  calculateLottery,
  configuredTimeMatches,
  targetDateKey,
  tokyoDateParts,
  tokyoDayBounds,
} = require("./lottery");
const {
  discordActivityWebhookUrl,
  discordErrorWebhookUrl,
  notifyDiscordActivity,
  notifyDiscordAlert,
  withDiscordErrorAlert,
} = require("./discord-alerts");

initializeApp();
const db = getFirestore();
const chatApiToken = defineSecret("CHAT_API_TOKEN");

const LINE_CHANNEL_ID = "2008162165";
const LMC_APP_ORIGINS = new Set([
  "https://app.urakatabu.com",
  "https://lmc-mobile.sorairosystem.com",
]);
const ALLOWED_ORIGINS = new Set([
  "https://lmc-mobile.sorairosystem.com",
  "https://app.urakatabu.com",
  "https://urakata-lmc-admin.web.app",
  "https://urakata-lmc-admin.firebaseapp.com",
  "https://liff.line.me",
  "http://localhost",
  "http://localhost:5000",
]);
const authAttempts = new Map();

function authRateLimited(request) {
  const forwarded = (request.get("x-forwarded-for") || "").split(",")[0].trim();
  const key = forwarded || request.ip || "unknown";
  const now = Date.now();
  const previous = authAttempts.get(key) || [];
  const recent = previous.filter((timestamp) => now - timestamp < 60_000);
  recent.push(now);
  authAttempts.set(key, recent);
  if (authAttempts.size > 5000) {
    for (const [candidate, timestamps] of authAttempts) {
      if (!timestamps.some((timestamp) => now - timestamp < 60_000)) authAttempts.delete(candidate);
    }
  }
  return recent.length > 20;
}

function roleValues(value) {
  if (!value) return [];
  if (typeof value === "string") return value.split(/[\s,]+/).filter(Boolean);
  if (Array.isArray(value)) return value.flatMap(roleValues);
  if (typeof value === "object") {
    return Object.entries(value)
        .filter(([, enabled]) => enabled === true || enabled === "true")
        .map(([role]) => role);
  }
  return [];
}

function hasAdminAccess(userData = {}) {
  const roles = [
    ...roleValues(userData.role),
    ...roleValues(userData.roll),
  ].map((role) => role.toLowerCase());
  return roles.some((role) => {
    if (["admin", "lmc_all", "lmc_admin", "urakata_all"].includes(role)) return true;
    if (!role.startsWith("lmc_limit_")) return false;
    const expiresAt = Number.parseInt(role.replace("lmc_limit_", ""), 10);
    return Number.isFinite(expiresAt) && expiresAt > Date.now();
  });
}

function eventIncludesDate(eventData, dateKey) {
  const startDate = eventData?.startDate || eventData?.date;
  const endDate = eventData?.endDate || startDate;
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
  return validDate(startDate) && validDate(endDate) && endDate >= startDate &&
    dateKey >= startDate && dateKey <= endDate;
}

function eventCycleStart(activeEventData, eventSnapshots, targetStart) {
  const validDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value || ""));
  const explicitStart = activeEventData?.bookingStartDate ||
    activeEventData?.reservationStartDate || activeEventData?.registrationStartDate;
  if (validDate(explicitStart)) return tokyoDayBounds(explicitStart).start;

  const activeStart = activeEventData?.startDate || activeEventData?.date;
  if (validDate(activeStart)) {
    const previousEnds = eventSnapshots
        .map((snapshot) => snapshot.data() || {})
        .map((item) => item.endDate || item.startDate || item.date)
        .filter((dateKey) => validDate(dateKey) && dateKey < activeStart)
        .sort();
    if (previousEnds.length > 0) return tokyoDayBounds(previousEnds.at(-1)).end;
  }

  // 過去イベントが未登録の場合も、無制限に全予約を読まない。
  return new Date(targetStart.getTime() - 180 * 24 * 60 * 60 * 1000);
}

async function activityProfile(uid, fallback = {}) {
  const profile = {
    uid: typeof uid === "string" ? uid : "",
    userName: fallback.userName || "",
    userIcon: fallback.userIcon || "",
  };
  if (!profile.uid || profile.uid === "scheduled-lottery" || profile.uid === "admin") return profile;
  try {
    const snapshot = await db.doc(`users/${profile.uid}`).get();
    if (!snapshot.exists) return profile;
    const data = snapshot.data() || {};
    return {
      uid: profile.uid,
      userName: data.name || data.lineDisplayName || data.displayName || profile.userName,
      userIcon: data.icon || data.pictureUrl || profile.userIcon,
    };
  } catch (error) {
    logger.warn("Activity profile lookup failed", {uid: profile.uid, message: error.message});
    return profile;
  }
}

function lotteryStatusLabel(status) {
  return ({
    completed: "完了",
    no_candidates: "候補なし",
    blocked_event: "イベント開催日のためブロック",
  })[status] || status || "不明";
}

exports.logLotteryRun = onDocumentWritten({
  document: "lotteryRuns/{dateKey}",
  region: "asia-northeast1",
  memory: "256MiB",
  maxInstances: 5,
  secrets: [discordActivityWebhookUrl],
}, async (event) => {
  const before = event.data?.before;
  const after = event.data?.after;
  if (!after?.exists) return;
  const beforeExecutedAt = before?.exists ? before.get("executedAt")?.toMillis?.() : null;
  const afterExecutedAt = after.get("executedAt")?.toMillis?.() ?? null;
  if (before?.exists && beforeExecutedAt === afterExecutedAt) return;
  const data = after.data() || {};
  const isAutomatic = data.executionMode === "auto" || data.executedBy === "scheduled-lottery";
  const profile = await activityProfile(data.executedBy, {
    userName: data.executedByName || (isAutomatic ? "自動実行" : "管理者"),
    userIcon: data.executedByIcon || "",
  });
  await notifyDiscordActivity({
    kind: "lottery",
    description: `${isAutomatic ? "自動" : "手動"}抽選の実行結果です。`,
    uid: isAutomatic ? "" : profile.uid,
    userName: profile.userName,
    userIcon: profile.userIcon,
    fields: [
      {name: "実行方法", value: isAutomatic ? "自動" : "手動", inline: true},
      {name: "対象日", value: data.targetDate || event.params.dateKey, inline: true},
      {name: "結果", value: lotteryStatusLabel(data.status), inline: true},
      {name: "抽選候補", value: `${Number(data.candidateCount) || 0}件`, inline: true},
      {name: "対象バンド", value: `${Number(data.bandCount) || 0}組`, inline: true},
      {name: "予約確定", value: `${Number(data.successCount) || 0}組`, inline: true},
      {name: "落選・未確定", value: `${Array.isArray(data.failedBandIds) ? data.failedBandIds.length : 0}組`, inline: true},
      {name: "確定枠", value: data.durationMinutes ? `${data.durationMinutes}分` : "なし", inline: true},
      {name: "イベント", value: data.activeEventName || "なし", inline: true},
    ],
  });
});

exports.logNewUserRegistration = onDocumentCreated({
  document: "users/{userId}",
  region: "asia-northeast1",
  memory: "256MiB",
  maxInstances: 5,
  secrets: [discordActivityWebhookUrl],
}, async (event) => {
  const data = event.data?.data() || {};
  await notifyDiscordActivity({
    kind: "registration",
    uid: event.params.userId,
    userName: data.name || data.lineDisplayName || data.displayName || "名前未設定",
    userIcon: data.icon || data.pictureUrl || "",
    fields: [
      {name: "学年", value: data.year || data.grade || "未設定", inline: true},
      {name: "パート", value: data.part || data.partName || "未設定", inline: true},
    ],
  });
});

exports.logCueSheetRevision = onDocumentCreated({
  document: "cuesheets/{cueSheetId}/revisions/{revisionId}",
  region: "asia-northeast1",
  memory: "256MiB",
  maxInstances: 5,
  secrets: [discordActivityWebhookUrl],
}, async (event) => {
  const data = event.data?.data() || {};
  const profile = await activityProfile(data.savedBy, {
    userName: data.savedByName || "提出者不明",
    userIcon: data.savedByIcon || "",
  });
  await notifyDiscordActivity({
    kind: "cue_sheet",
    description: "デジタルCueシートが提出・更新されました。",
    uid: profile.uid,
    userName: profile.userName,
    userIcon: profile.userIcon,
    fields: [
      {name: "形式", value: "デジタル", inline: true},
      {name: "バンド", value: data.bandName || "不明", inline: true},
      {name: "イベントID", value: data.eventId || "未設定", inline: true},
      {name: "CueシートID", value: event.params.cueSheetId, inline: false},
      {name: "履歴ID", value: event.params.revisionId, inline: false},
    ],
  });
});

exports.logUploadedCueSheet = onDocumentCreated({
  document: "cuesheets/{cueSheetId}",
  region: "asia-northeast1",
  memory: "256MiB",
  maxInstances: 5,
  secrets: [discordActivityWebhookUrl],
}, async (event) => {
  const data = event.data?.data() || {};
  if (!data.fileUrl) return;
  const profile = await activityProfile(data.submittedBy, {
    userName: data.submittedByName || "管理者",
    userIcon: data.submittedByIcon || "",
  });
  await notifyDiscordActivity({
    kind: "cue_sheet",
    description: "画像またはPDFのCueシートが提出されました。",
    uid: profile.uid,
    userName: profile.userName,
    userIcon: profile.userIcon,
    fields: [
      {name: "形式", value: "画像・PDF", inline: true},
      {name: "バンド", value: data.bandName || "不明", inline: true},
      {name: "イベントID", value: data.eventId || "未設定", inline: true},
      {name: "CueシートID", value: event.params.cueSheetId, inline: false},
    ],
  });
});

exports.createLineFirebaseToken = onRequest({
  region: "asia-northeast1",
  memory: "256MiB",
  timeoutSeconds: 30,
  maxInstances: 10,
  secrets: [discordErrorWebhookUrl],
}, async (request, response) => {
  const origin = request.get("origin");
  if (origin && (ALLOWED_ORIGINS.has(origin) || /^http:\/\/localhost:\d+$/.test(origin))) {
    response.set("Access-Control-Allow-Origin", origin);
    response.set("Vary", "Origin");
  }
  response.set("Access-Control-Allow-Headers", "Content-Type");
  response.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  response.set("Cache-Control", "no-store");

  if (request.method === "OPTIONS") {
    response.status(204).send("");
    return;
  }
  if (request.method !== "POST") {
    response.status(405).json({error: "method_not_allowed"});
    return;
  }
  if (authRateLimited(request)) {
    response.set("Retry-After", "60");
    response.status(429).json({error: "rate_limited"});
    return;
  }
  if (origin && !ALLOWED_ORIGINS.has(origin) && !/^http:\/\/localhost:\d+$/.test(origin)) {
    response.status(403).json({error: "origin_not_allowed"});
    return;
  }

  const idToken = typeof request.body?.idToken === "string" ? request.body.idToken : "";
  const accessToken = typeof request.body?.accessToken === "string" ? request.body.accessToken : "";
  if ((!idToken && !accessToken) || idToken.length > 10000 || accessToken.length > 10000) {
    response.status(400).json({error: "invalid_line_token"});
    return;
  }

  try {
    let lineUserId = "";
    if (idToken) {
      const verificationResponse = await fetch("https://api.line.me/oauth2/v2.1/verify", {
        method: "POST",
        headers: {"Content-Type": "application/x-www-form-urlencoded"},
        body: new URLSearchParams({id_token: idToken, client_id: LINE_CHANNEL_ID}),
      });
      const lineIdentity = await verificationResponse.json();
      if (verificationResponse.ok && typeof lineIdentity.sub === "string") {
        lineUserId = lineIdentity.sub;
      } else {
        logger.warn("LINE ID token verification failed; trying access token", {
          status: verificationResponse.status,
          reason: lineIdentity.error || "unknown",
        });
      }
    }

    if (!lineUserId && accessToken) {
      const profileResponse = await fetch("https://api.line.me/v2/profile", {
        headers: {Authorization: `Bearer ${accessToken}`},
      });
      const lineProfile = await profileResponse.json();
      if (profileResponse.ok && typeof lineProfile.userId === "string") {
        lineUserId = lineProfile.userId;
      } else {
        logger.warn("LINE access token verification failed", {status: profileResponse.status});
      }
    }

    if (!lineUserId) {
      response.status(401).json({error: "line_verification_failed"});
      return;
    }

    const userSnapshot = await db.doc(`users/${lineUserId}`).get();
    const userData = userSnapshot.exists ? userSnapshot.data() : {};
    const customToken = await getAuth().createCustomToken(lineUserId, {
      line: true,
      registered: userSnapshot.exists,
      admin: hasAdminAccess(userData),
    });
    response.status(200).json({customToken});
  } catch (error) {
    logger.error("LINE Firebase authentication failed", {message: error.message});
    await notifyDiscordAlert({
      source: "createLineFirebaseToken",
      kind: "server",
      page: "/auth/line",
      message: error.message,
      stack: error.stack,
    });
    response.status(500).json({error: "authentication_failed"});
  }
});

exports.syncUserAuthorization = onDocumentWritten({
  document: "users/{userId}",
  region: "asia-northeast1",
  memory: "256MiB",
  maxInstances: 5,
  secrets: [discordErrorWebhookUrl],
}, withDiscordErrorAlert("syncUserAuthorization", async (event) => {
  const before = event.data?.before?.exists ? event.data.before.data() : null;
  const after = event.data?.after?.exists ? event.data.after.data() : null;
  const beforeState = JSON.stringify({role: before?.role ?? null, roll: before?.roll ?? null});
  const afterState = JSON.stringify({role: after?.role ?? null, roll: after?.roll ?? null});
  if (beforeState === afterState && before !== null) return;
  const uid = event.params.userId;
  try {
    await getAuth().setCustomUserClaims(uid, {
      line: true,
      registered: after !== null,
      admin: after ? hasAdminAccess(after) : false,
    });
    await getAuth().revokeRefreshTokens(uid);
  } catch (error) {
    if (error.code === "auth/user-not-found") return;
    throw error;
  }
}));

exports.createChatAuthorizationCode = onRequest({
  region: "asia-northeast1",
  memory: "256MiB",
  timeoutSeconds: 30,
  maxInstances: 10,
}, async (request, response) => {
  const origin = request.get("origin");
  if (LMC_APP_ORIGINS.has(origin)) {
    response.set("Access-Control-Allow-Origin", origin);
    response.set("Vary", "Origin");
  }
  response.set("Access-Control-Allow-Headers", "Content-Type");
  response.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  response.set("Cache-Control", "no-store");
  if (request.method === "OPTIONS") {
    response.status(LMC_APP_ORIGINS.has(origin) ? 204 : 403).send("");
    return;
  }
  if (request.method !== "POST") {
    response.status(405).json({error: "method_not_allowed"});
    return;
  }
  if (!LMC_APP_ORIGINS.has(origin)) {
    response.status(403).json({error: "origin_not_allowed"});
    return;
  }

  const {firebaseIdToken, clientId, redirectUri, codeChallenge, codeChallengeMethod} = request.body || {};
  if (typeof firebaseIdToken !== "string" || firebaseIdToken.length > 10000 ||
      clientId !== CHAT_CLIENT_ID || redirectUri !== CHAT_REDIRECT_URI ||
      codeChallengeMethod !== "S256" || !validPkceChallenge(codeChallenge)) {
    response.status(400).json({error: "invalid_request"});
    return;
  }

  try {
    const identity = await getAuth().verifyIdToken(firebaseIdToken, true);
    if (identity.line !== true || identity.registered !== true) {
      response.status(403).json({error: "registered_lmc_account_required"});
      return;
    }
    const userSnapshot = await db.doc(`users/${identity.uid}`).get();
    const profile = userSnapshot.exists ? chatProfile(identity.uid, userSnapshot.data()) : null;
    if (!profile?.chatAccess) {
      response.status(403).json({error: "chat_access_denied"});
      return;
    }
    const code = randomBytes(32).toString("base64url");
    const codeHash = sha256Base64Url(code);
    await db.doc(`chatAuthorizationCodes/${codeHash}`).create({
      uid: identity.uid,
      clientId,
      redirectUri,
      codeChallenge,
      createdAt: FieldValue.serverTimestamp(),
      expiresAt: Timestamp.fromMillis(Date.now() + 60_000),
    });
    response.status(200).json({code});
  } catch (error) {
    logger.warn("Chat authorization code creation failed", {code: error.code || "unknown"});
    response.status(401).json({error: "authentication_failed"});
  }
});

exports.lmcChatApi = onRequest({
  region: "asia-northeast1",
  memory: "256MiB",
  timeoutSeconds: 30,
  maxInstances: 10,
  secrets: [chatApiToken, discordErrorWebhookUrl],
}, async (request, response) => {
  response.set("Cache-Control", "no-store");
  response.set("Content-Type", "application/json; charset=utf-8");
  const suppliedToken = (request.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!safeEqual(suppliedToken, chatApiToken.value())) {
    response.status(401).json({error: "unauthorized"});
    return;
  }

  try {
    if (request.method === "POST" && request.path === "/auth/chat/exchange") {
      const {code, codeVerifier, redirectUri, clientId} = request.body || {};
      if (typeof code !== "string" || code.length > 128 || !validPkceVerifier(codeVerifier) ||
          clientId !== CHAT_CLIENT_ID || redirectUri !== CHAT_REDIRECT_URI) {
        response.status(400).json({error: "invalid_request"});
        return;
      }
      const codeRef = db.doc(`chatAuthorizationCodes/${sha256Base64Url(code)}`);
      const uid = await db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(codeRef);
        if (!snapshot.exists || snapshot.get("clientId") !== clientId ||
            snapshot.get("redirectUri") !== redirectUri ||
            snapshot.get("expiresAt")?.toMillis() < Date.now() ||
            !safeEqual(sha256Base64Url(codeVerifier), snapshot.get("codeChallenge"))) {
          throw new Error("invalid_authorization_code");
        }
        transaction.delete(codeRef);
        return snapshot.get("uid");
      });
      const userSnapshot = await db.doc(`users/${uid}`).get();
      const profile = userSnapshot.exists ? chatProfile(uid, userSnapshot.data()) : null;
      if (!profile?.chatAccess) {
        response.status(403).json({error: "chat_access_denied"});
        return;
      }
      response.status(200).json(profile);
      return;
    }

    const match = request.method === "GET" ? request.path.match(/^\/users\/([A-Za-z0-9_-]{1,128})$/) : null;
    if (match) {
      const userSnapshot = await db.doc(`users/${match[1]}`).get();
      const profile = userSnapshot.exists ? chatProfile(match[1], userSnapshot.data()) : null;
      if (!profile?.chatAccess) {
        response.status(404).json({error: "user_not_found"});
        return;
      }
      response.status(200).json(profile);
      return;
    }
    response.status(404).json({error: "not_found"});
  } catch (error) {
    if (error.message === "invalid_authorization_code") {
      response.status(401).json({error: "invalid_authorization_code"});
      return;
    }
    logger.error("LMC chat API failed", {message: error.message});
    await notifyDiscordAlert({
      source: "lmcChatApi",
      kind: "server",
      page: request.path,
      message: error.message,
      stack: error.stack,
    });
    response.status(500).json({error: "internal_error"});
  }
});

exports.runScheduledLottery = onSchedule({
  schedule: "* * * * *",
  timeZone: "Asia/Tokyo",
  region: "asia-northeast1",
  memory: "256MiB",
  timeoutSeconds: 120,
  maxInstances: 1,
  retryCount: 3,
  minBackoffSeconds: 60,
  maxBackoffSeconds: 300,
  secrets: [discordErrorWebhookUrl],
}, withDiscordErrorAlert("runScheduledLottery", async (event) => {
  const now = event.scheduleTime ? new Date(event.scheduleTime) : new Date();
  const settingsSnapshot = await db.doc("system/settings").get();
  if (!settingsSnapshot.exists) {
    logger.warn("Lottery skipped: system/settings does not exist");
    return;
  }

  const settings = settingsSnapshot.data();
  const lotteryConfig = settings.lotteryConfig || {};
  const bookingMode = settings.reservationMode || settings.bookingMode || "first_come";
  const nowInTokyo = tokyoDateParts(now);
  if (bookingMode !== "lottery" || lotteryConfig.mode !== "auto" ||
      !configuredTimeMatches(lotteryConfig.time, nowInTokyo)) {
    return;
  }

  const daysBefore = Math.max(0, Number.parseInt(lotteryConfig.daysBefore, 10) || 0);
  const dateKey = targetDateKey(now, daysBefore);
  const runRef = db.doc(`lotteryRuns/${dateKey}`);
  if ((await runRef.get()).exists) {
    logger.info("Lottery skipped: already processed", {dateKey});
    return;
  }

  const {start, end} = tokyoDayBounds(dateKey);
  let activeEvent = null;
  let activeEventBlock = null;
  if (typeof settings.activeEventId === "string" && settings.activeEventId) {
    const eventSnapshot = await db.doc(`events/${settings.activeEventId}`).get();
    const eventData = eventSnapshot.data() || {};
    if (eventSnapshot.exists) {
      activeEvent = {
        id: settings.activeEventId,
        name: eventData.event || eventData.name || "定期演奏会",
        data: eventData,
      };
      if (eventIncludesDate(eventData, dateKey)) activeEventBlock = activeEvent;
    }
  }
  const bookingSnapshot = await db.collection("bookings")
      .where("startTime", ">=", Timestamp.fromDate(start))
      .where("startTime", "<", Timestamp.fromDate(end))
      .get();
  const bookings = bookingSnapshot.docs.map((snapshot) => {
    const data = snapshot.data();
    return {
      id: snapshot.id,
      ...data,
      startTime: data.startTime.toDate(),
      endTime: data.endTime.toDate(),
    };
  });
  if (activeEventBlock) {
    bookings.push({
      id: `active-event-${activeEventBlock.id}`,
      type: "event",
      status: "confirmed",
      startTime: start,
      endTime: end,
    });
  }
  const bandBookingCounts = {};
  if (activeEvent && !activeEventBlock) {
    const eventsSnapshot = await db.collection("events").get();
    const historyStart = eventCycleStart(activeEvent.data, eventsSnapshot.docs, start);
    const historySnapshot = await db.collection("bookings")
        .where("startTime", ">=", Timestamp.fromDate(historyStart))
        .where("startTime", "<", Timestamp.fromDate(start))
        .get();
    const addConfirmedBooking = (data) => {
      if (data.type === "event" || data.status !== "confirmed" || !data.bandId) return;
      if (data.eventId && data.eventId !== activeEvent.id) return;
      bandBookingCounts[data.bandId] = (bandBookingCounts[data.bandId] || 0) + 1;
    };
    historySnapshot.docs.forEach((snapshot) => addConfirmedBooking(snapshot.data() || {}));
    bookings.forEach(addConfirmedBooking);
  }
  const result = calculateLottery(bookings, Math.random, {bandBookingCounts});
  const operationCount = 1 + result.assignments.length + result.candidateDocIds.length;
  if (operationCount > 500) {
    throw new Error(`Lottery requires ${operationCount} writes; Firestore batch limit is 500`);
  }

  const batch = db.batch();
  batch.create(runRef, {
    targetDate: dateKey,
    executionMode: "auto",
    executedBy: "scheduled-lottery",
    executedByName: "自動実行",
    status: activeEventBlock ? "blocked_event" : (result.candidateCount === 0 ? "no_candidates" : "completed"),
    activeEventId: activeEvent?.id || null,
    activeEventName: activeEvent?.name || null,
    durationMinutes: result.duration,
    hasMixedDurations: result.assignments.some((assignment) => assignment.durationMinutes === 30) &&
      result.assignments.some((assignment) => assignment.durationMinutes === 60),
    candidateCount: result.candidateCount,
    bandCount: result.bandCount,
    successCount: result.assignments.length,
    failedBandIds: result.failedBands.map((band) => band.id),
    bandIds: [...new Set([
      ...result.assignments.map((assignment) => assignment.bandId),
      ...result.failedBands.map((band) => band.id),
    ])],
    assignments: result.assignments.map((assignment) => ({
      bandId: assignment.bandId,
      bandName: assignment.bandName,
      creatorId: assignment.creatorId || null,
      userName: assignment.userName || null,
      winningRequestId: assignment.requestDocId || null,
      startTime: Timestamp.fromDate(assignment.start),
      endTime: Timestamp.fromDate(assignment.end),
      durationMinutes: assignment.durationMinutes,
      previousBookingCount: assignment.previousBookingCount || 0,
    })),
    executedAt: FieldValue.serverTimestamp(),
    scheduleTime: event.scheduleTime || null,
  });

  for (const assignment of result.assignments) {
    const confirmedRef = db.doc(`bookings/lottery_${dateKey}_${assignment.bandId}`);
    batch.create(confirmedRef, {
      bandId: assignment.bandId,
      bandName: assignment.bandName,
      creatorId: assignment.creatorId || "scheduled-lottery",
      userName: assignment.userName || "自動抽選",
      isCustomBand: assignment.isCustomBand === true,
      startTime: Timestamp.fromDate(assignment.start),
      endTime: Timestamp.fromDate(assignment.end),
      type: "normal",
      status: "confirmed",
      source: "lottery",
      eventId: activeEvent?.id || null,
      lotteryDate: dateKey,
      winningRequestId: assignment.requestDocId || null,
      originalRequestIds: assignment.originalDocIds,
      requestedAt: assignment.requestedAt || null,
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  for (const candidateId of result.candidateDocIds) {
    batch.delete(db.doc(`bookings/${candidateId}`));
  }

  try {
    await batch.commit();
  } catch (error) {
    if (error.code === 6 || error.code === "already-exists") {
      logger.info("Lottery skipped: another invocation completed it", {dateKey});
      return;
    }
    throw error;
  }
  logger.info("Scheduled lottery completed", {
    dateKey,
    candidates: result.candidateCount,
    successes: result.assignments.length,
    failures: result.failedBands.length,
    durationMinutes: result.duration,
  });
}));

// 日程調整専用のAPI。既存のチャット認証・予約機能から独立。
exports.lmcScheduleApi = require("./schedule-api").lmcScheduleApi;

// LIFF本体の機密データ・招待・予約・メール認証を検証するAPI。
exports.lmcAppApi = require("./app-api").lmcAppApi;

// LINE公式アカウントのユーザー別リッチメニューを同期する。
const richMenuFunctions = require("./rich-menu");
exports.syncLineRichMenus = richMenuFunctions.syncLineRichMenus;
exports.syncLineRichMenuForUser = richMenuFunctions.syncLineRichMenuForUser;
exports.syncLineRichMenusForBooking = richMenuFunctions.syncLineRichMenusForBooking;
exports.syncLineRichMenusForBand = richMenuFunctions.syncLineRichMenusForBand;

exports.accountApi = require("./account-api").accountApi;
