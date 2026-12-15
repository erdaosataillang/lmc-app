"use strict";

const {createHash, createHmac, randomBytes, timingSafeEqual} = require("node:crypto");
const {getAuth} = require("firebase-admin/auth");
const {getFirestore, Timestamp} = require("firebase-admin/firestore");
const {defineSecret} = require("firebase-functions/params");
const {authorizationRequest, allowsClient} = require("./account-clients");
const {onRequest} = require("firebase-functions/v2/https");

const {googleRoutes}=require("./account-google");

const origin = "https://account.urakatabu.com";
const lineChannelId = "2008162165";
const ticketSecret = defineSecret("ACCOUNT_PASSKEY_TICKET_KEY");
const rpID = new URL(origin).hostname;
const sessionAge = 7 * 86400;
const freshAge = 10 * 60;
const challengeAge = 5 * 60_000;
const random = () => randomBytes(32).toString("base64url");
const digest = value => createHash("sha256").update(value).digest("base64url");
const validToken = value => typeof value === "string" && /^[\w-]{43}$/.test(value);
const handle = uid => Buffer.from(digest("urakata-account:" + uid), "base64url");

class AccountError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function requireValue(condition, status, code) {
  if (!condition) throw new AccountError(status, code);
}

function signedChallenge(challenge, secret, now = Date.now()) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("ticket_key_unavailable");
  const body = Buffer.from(JSON.stringify({challenge, nonce: random(), expires: now + challengeAge})).toString("base64url");
  const mac = createHmac("sha256", secret).update(body).digest("base64url");
  return body + "." + mac;
}

function readChallenge(ticket, secret, now = Date.now()) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("ticket_key_unavailable");
  requireValue(typeof ticket === "string" && /^[\w-]{1,512}\.[\w-]{43}$/.test(ticket), 400, "invalid_ticket");
  const [body, mac] = ticket.split(".");
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  requireValue(timingSafeEqual(Buffer.from(mac), Buffer.from(expected)), 400, "invalid_ticket");
  const result = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  requireValue(result.expires > now && result.expires <= now + challengeAge && validToken(result.nonce), 400, "invalid_ticket");
  return result;
}

function activeTicket(ticket, kind, now = Date.now()) {
  return ticket?.kind === kind && ticket.expiresAt?.toMillis() > now;
}

function makeAccountApi({db, auth, key = () => ticketSecret.value(), lineFetch = fetch, loadWebAuthn = () => import("@simplewebauthn/server")}) {
  const record = (type, id) => db.collection("account" + type).doc(id);
  const expiry = ms => Timestamp.fromMillis(Date.now() + ms);

  async function profile(uid) {
    const row = await db.collection("users").doc(uid).get();
    requireValue(row.exists, 403, "registration_required");
    const name = row.get("name");
    return {uid, name: typeof name === "string" ? name.slice(0, 160) : ""};
  }

  async function bearer(request) {
    const value = request.get("authorization") || "";
    const token = /^Bearer ([^\s]+)$/.exec(value)?.[1];
    requireValue(token && token.length < 10000, 401, "login_required");
    let identity;
    try { identity = await auth.verifyIdToken(token, true); }
    catch { throw new AccountError(401, "login_required"); }
    requireValue(identity.line === true && identity.registered === true, 403, "registration_required");
    return identity.uid;
  }

  function readSession(request) {
    const token = /(?:^|;\s*)__session=([\w-]{43})(?:;|$)/.exec(request.get("cookie") || "")?.[1];
    return token ? record("Sessions", digest(token)) : null;
  }

  function setCookie(response, token, age) {
    response.set("Set-Cookie", `__session=${token}; Max-Age=${age}; Path=/; Secure; HttpOnly; SameSite=Lax`);
  }

  async function createSession(response, uid, method,extra={}) {
    const user = await auth.getUser(uid);
    requireValue(!user.disabled, 403, "account_unavailable");
    const token = random();
    await record("Sessions", digest(token)).create({
      uid, method,...extra, createdAt: Timestamp.now(), expiresAt: expiry(sessionAge * 1000),
    });
    setCookie(response, token, sessionAge);
  }

  async function session(request, withProfile = false) {
    const data = (await readSession(request)?.get())?.data();
    requireValue(data?.expiresAt?.toMillis() > Date.now(), 401, "login_required");
    const [user, account] = await Promise.all([auth.getUser(data.uid), withProfile ? profile(data.uid) : undefined]);
    requireValue(!user.disabled && Date.parse(user.tokensValidAfterTime) < data.createdAt.toMillis(), 401, "login_required");
    if(data.method==="google"){
      const link=(await record("GoogleLinks",data.googleKey||"invalid").get()).data();
      requireValue(link?.uid===data.uid&&link.version===data.googleLinkVersion,401,"login_required");
    }
    return {...data, account};
  }

  async function issue(kind, fields) {
    const id = random();
    await record("Tickets", digest(id)).create({kind, ...fields, expiresAt: expiry(challengeAge)});
    return id;
  }

  async function inspect(id, kind, tx) {
    requireValue(validToken(id), 400, "invalid_ticket");
    const ref = record("Tickets", digest(id));
    const data = (await (tx ? tx.get(ref) : ref.get())).data();
    requireValue(activeTicket(data, kind), 400, "invalid_ticket");
    return {ref, data};
  }

  const routes = {
    ...googleRoutes({db,auth,record,session,profile,createSession,requireValue,digest,random,Timestamp}),
    async "GET /api/v1/session"(req) {
      return (await session(req, true)).account;
    },
    async "GET /api/v1/identity"(req) {
      return profile(await bearer(req));
    },
    async "GET /api/v1/authorize"(req) {
      const link = authorizationRequest(req.query);
      requireValue(link, 400, "invalid_authorization_request");
      return {name: link.entry.label};
    },
    async "POST /api/v1/authorize"(req) {
      const link = authorizationRequest(req.body);
      requireValue(link, 400, "invalid_authorization_request");
      const verifiedSession = await session(req);
      const {uid} = verifiedSession;
      const row = await db.collection("users").doc(uid).get();
      requireValue(row.exists && allowsClient(link, uid, row.data()), 403, "application_access_denied");
      if(link.id === "file-database") requireValue(verifiedSession.method === "passkey" && verifiedSession.createdAt.toMillis() > Date.now()-120000, 401, "passkey_verification_required");
      const code = random();
      await db.collection(link.entry.collection).doc(digest(code)).create({
        uid, clientId: link.id, redirectUri: link.redirect, expiresAt: expiry(60_000),
        ...(link.id === "file-database" ? {authMethod:"passkey",authTime:verifiedSession.createdAt} : {}),
        [link.entry.collection === "receiptAuthorizationCodes" ? "challenge" : "codeChallenge"]: link.challenge,
      });
      const destination = new URL(link.redirect);
      destination.searchParams.set(["lmc-schedule", "backstage-chat"].includes(link.id) ? "lmc_code" : "auth_code", code);
      destination.searchParams.set("state", link.state);
      return {redirect: destination.href};
    },
    async "POST /api/v1/session/logout"(req, res) {
      await readSession(req)?.delete();
      setCookie(res, "", 0);
      return {ok: true};
    },
    async "POST /api/v1/line/sign-in"(req, res) {
      const idToken = req.body?.idToken;
      requireValue(typeof idToken === "string" && idToken.length > 0 && idToken.length < 10000, 400, "invalid_line_token");
      const result = await lineFetch("https://api.line.me/oauth2/v2.1/verify", {
        method: "POST",
        body: new URLSearchParams({id_token: idToken, client_id: lineChannelId}),
        signal: AbortSignal.timeout(8000),
      });
      const identity = await result.json();
      requireValue(result.ok && identity.aud === lineChannelId && /^U[0-9a-f]{32}$/i.test(identity.sub), 401, "invalid_line_token");
      const account = await profile(identity.sub);
      await createSession(res, identity.sub, "line");
      return account;
    },
    async "POST /api/v1/passkeys/register/options"(req) {
      const current = await session(req);
      requireValue(current.createdAt.toMillis() > Date.now() - freshAge * 1000, 403, "recent_login_required");
      const account = await profile(current.uid);
      const webauthn = await loadWebAuthn();
      const options = await webauthn.generateRegistrationOptions({
        rpName: "裏方部アカウント", rpID, userID: handle(current.uid), userName: account.name || current.uid,
        attestationType: "none", authenticatorSelection: {residentKey: "required", userVerification: "required"},
      });
      return {options, ticket: await issue("register", {uid: current.uid, challenge: options.challenge})};
    },
    async "POST /api/v1/passkeys/register/finish"(req) {
      const current = await session(req);
      requireValue(current.createdAt.toMillis() > Date.now() - freshAge * 1000, 403, "recent_login_required");
      await profile(current.uid);
      const {ticket, response} = req.body || {};
      const webauthn = await loadWebAuthn();
      await db.runTransaction(async tx => {
        const {ref, data} = await inspect(ticket, "register", tx);
        requireValue(data.uid === current.uid, 403, "invalid_ticket");
        const result = await webauthn.verifyRegistrationResponse({
          response, expectedChallenge: data.challenge, expectedOrigin: origin, expectedRPID: rpID,
          requireUserVerification: true,
        });
        requireValue(result.verified && result.registrationInfo, 400, "invalid_passkey");
        const {credential} = result.registrationInfo;
        const owner = record("PasskeyOwners", digest(current.uid));
        const count = (await tx.get(owner)).get("count") || 0;
        requireValue(count < 10, 409, "passkey_limit");
        tx.create(record("Passkeys", digest(credential.id)), {
          uid: current.uid, id: credential.id, counter: credential.counter,
          publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        });
        tx.set(owner, {count: count + 1});
        tx.delete(ref);
      });
      return {ok: true};
    },
    async "POST /api/v1/passkeys/login/options"() {
      const webauthn = await loadWebAuthn();
      const options = await webauthn.generateAuthenticationOptions({rpID, userVerification: "required"});
      return {options, ticket: signedChallenge(options.challenge, key())};
    },
    async "POST /api/v1/passkeys/login/finish"(req, res) {
      const {ticket, response} = req.body || {};
      requireValue(typeof response?.id === "string" && /^[\w-]{1,2048}$/.test(response.id), 400, "invalid_passkey");
      const webauthn = await loadWebAuthn();
      const data = readChallenge(ticket, key());
      const uid = await db.runTransaction(async tx => {
        const used = record("Tickets", digest(data.nonce));
        const credentialRef = record("Passkeys", digest(response.id));
        const key = (await tx.get(credentialRef)).data();
        requireValue(key?.id === response.id && response.response?.userHandle === handle(key.uid).toString("base64url"), 400, "invalid_passkey");
        const result = await webauthn.verifyAuthenticationResponse({
          response, expectedChallenge: data.challenge, expectedOrigin: origin, expectedRPID: rpID,
          requireUserVerification: true,
          credential: {id: key.id, publicKey: Buffer.from(key.publicKey, "base64url"), counter: key.counter},
        });
        requireValue(result.verified, 400, "invalid_passkey");
        tx.update(credentialRef, {counter: result.authenticationInfo.newCounter});
        tx.create(used, {kind: "used", expiresAt: Timestamp.fromMillis(data.expires)});
        return key.uid;
      });
      const account = await profile(uid);
      await createSession(res, uid, "passkey");
      return account;
    },
  };

  return async (request, response) => {
    const from = request.get("origin");
    response.set("Cache-Control", "private, no-store");
    response.set("X-Content-Type-Options", "nosniff");
    try {
      if (request.method === "POST") {
        requireValue(from === origin && request.is("application/json"), 403, "request_not_allowed");
        requireValue((request.rawBody?.length || 0) <= 24000, 413, "request_too_large");
      }
      const route = routes[request.method + " " + request.path];
      requireValue(route, 404, "not_found");
      response.json(await route(request, response));
    } catch (error) {
      response.status(error instanceof AccountError ? error.status : 400)
          .json({error: error instanceof AccountError ? error.message : "account_request_failed"});
    }
  };
}

let handler;
const accountApi = onRequest({region: "asia-northeast1", memory: "256MiB", timeoutSeconds: 20, maxInstances: 5, secrets: [ticketSecret]}, (req, res) => {
  handler ??= makeAccountApi({db: getFirestore(), auth: getAuth()});
  return handler(req, res);
});

module.exports = {accountApi, makeAccountApi, signedChallenge, readChallenge, activeTicket};
