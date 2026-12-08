import {accountRequest} from "./api.js";

const title = document.querySelector("#title");
const intro = document.querySelector("#intro");
const status = document.querySelector("#status");
const passkey = document.querySelector("#passkey");
const line = document.querySelector("#line");
const authorize = document.querySelector("#authorize");
const register = document.querySelector("#register");
const logout = document.querySelector("#logout");
let helper;
let application;
const query = new URLSearchParams(location.search);
const linking = query.size > 0;
const verifyingDatabase = query.get("client_id") === "file-database";


function show(profile) {
  document.body.classList.remove("is-checking");
  title.textContent = profile?.name || (profile ? "アカウント" : "ログイン");
  intro.textContent = profile ? "裏方アカウントにログインしています。" : "パスキーでログインできます。";
  passkey.hidden = Boolean(profile) || !window.PublicKeyCredential;
  line.hidden = Boolean(profile) || verifyingDatabase;
  authorize.hidden = !profile || !application;
  if (application) intro.textContent = application.name + "に裏方アカウントでログインします。";
  if(verifyingDatabase){title.textContent="本人確認";intro.textContent="端末の指紋・顔認証などで、データベースを閲覧する本人確認を行います。";passkey.textContent="パスキーで本人確認";}
  register.hidden = !profile || linking || !window.PublicKeyCredential;
  logout.hidden = !profile;
  status.textContent = "";
}

function webauthn() {
  helper ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "/assets/webauthn-13.js";
    script.onload = () => window.SimpleWebAuthnBrowser ? resolve(window.SimpleWebAuthnBrowser) : reject(new Error("passkey_unavailable"));
    script.onerror = () => reject(new Error("passkey_unavailable"));
    document.head.append(script);
  }).catch(error => {
    helper = undefined;
    throw error;
  });
  return helper;
}

async function perform(action) {
  document.body.classList.add("is-busy");
  for (const control of [passkey, authorize, register, logout]) control.disabled = true;
  status.textContent = "確認しています…";
  try { await action(); }
  catch (error) {
    if (error.message === "application_access_denied") {
      status.textContent = "このアカウントでは、連携先のアプリを利用できません。";
      return;
    }
    status.textContent = error.message === "recent_login_required" ?
      "もう一度ログインしてからパスキーを追加してください。" :
      "操作を完了できませんでした。時間をおいてお試しください。";
  } finally { document.body.classList.remove("is-busy"); for (const control of [passkey, authorize, register, logout]) control.disabled = false; }
}

passkey.onclick = () => perform(async () => {
  const [browser, {options, ticket}] = await Promise.all([webauthn(), accountRequest("passkeys/login/options", {})]);
  const response = await browser.startAuthentication({optionsJSON: options});
  const profile = await accountRequest("passkeys/login/finish", {ticket, response});
  if (linking) await continueToApp(); else show(profile);
});
register.onclick = () => perform(async () => {
  const [browser, {options, ticket}] = await Promise.all([webauthn(), accountRequest("passkeys/register/options", {})]);
  const response = await browser.startRegistration({optionsJSON: options});
  await accountRequest("passkeys/register/finish", {ticket, response});
  status.textContent = "パスキーを追加しました。";
});
async function continueToApp() {
  const result = await accountRequest("authorize", Object.fromEntries(query));
  status.textContent = "アプリへ移動しています…";
  location.replace(result.redirect);
}
authorize.onclick = () => perform(continueToApp);
line.addEventListener("click", event => {
  try {
    if (application) sessionStorage.setItem("account-return", location.search);
    else sessionStorage.removeItem("account-return");
  } catch {
    if (application) {
      event.preventDefault();
      status.textContent = "ブラウザの設定を確認して、もう一度お試しください。";
    }
  }
});
logout.onclick = () => perform(async () => {
  await accountRequest("session/logout", {});
  show(null);
});
if (location.origin !== "https://account.urakatabu.com") {
  show(null);
  passkey.disabled = true;
  status.textContent = "プレビューです。ログインは account.urakatabu.com で利用できます。";
 } else {
  async function initialize() {
    if (linking) {
      try { if(!verifyingDatabase){await continueToApp(); return;} }
      catch (error) { if (error.status !== 401) throw error; }
      application = await accountRequest("authorize?" + query);
      show(null);
    } else {
      const profile = await accountRequest("session").catch(error => {
        if (error.status !== 401) throw error;
        return null;
      });
      show(profile);
    }
  }
  initialize().catch(error => {
    document.body.classList.remove("is-checking");
    title.textContent = "ログインを確認できませんでした";
    intro.textContent = "元のアプリからもう一度お試しください。";
    status.textContent = error.message === "application_access_denied"
      ? "このアカウントでは、連携先のアプリを利用できません。"
      : error.message === "invalid_authorization_request" ? "連携情報が正しくありません。元のアプリからログインをやり直してください。" : "通信状況を確認して、再読み込みしてください。";
    logout.hidden = false;
  });
}
