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
let currentProfile=null,googlePending=false;
let prepared;
let preparing;
let application;
const query = new URLSearchParams(location.search);
const linking = query.size > 0;
const verifyingDatabase = query.get("client_id") === "file-database";


function show(profile) {
  currentProfile=profile;
  document.querySelector("#google-login").hidden=Boolean(profile)||verifyingDatabase;
  document.querySelector("#google-settings").hidden=!profile||linking;
  if(profile&&!linking)refreshGoogleLink();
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
  status.textContent = window.PublicKeyCredential ? "" : "このブラウザはパスキー認証に対応していません。ChromeまたはSafariで元のアプリを開き直してください。";
  prepared = undefined;
  if (window.PublicKeyCredential && (!profile || !linking)) preparePasskey(profile ? "register" : "login").catch(showError);
}

function webauthn() {
  if (window.SimpleWebAuthnBrowser) return Promise.resolve(window.SimpleWebAuthnBrowser);
  helper ??= new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("passkey_unavailable")), 10000);
    const script = document.createElement("script");
    script.src = "/assets/webauthn-13.js";
    script.onload = () => { clearTimeout(timer); window.SimpleWebAuthnBrowser ? resolve(window.SimpleWebAuthnBrowser) : reject(new Error("passkey_unavailable")); };
    script.onerror = () => { clearTimeout(timer); reject(new Error("passkey_unavailable")); };
    document.head.append(script);
  }).catch(error => {
    helper = undefined;
    throw error;
  });
  return helper;
}

function showError(error) {
  const messages = {
    application_access_denied: "このアカウントでは、連携先のアプリを利用できません。",
    recent_login_required: "もう一度ログインしてから操作してください。",
    google_not_linked:"このGoogleアカウントは未連携です。先にLINEまたはパスキーでログインして連携してください。",
    google_already_linked:"このGoogleアカウントは別の裏方アカウントに連携されています。",
    google_unlink_first:"登録済みのGoogleアカウントの連携を解除してから操作してください。",
    invalid_google_token:"Googleの本人確認が期限切れです。もう一度お試しください。",
    "auth/popup-blocked":"ポップアップがブロックされました。このサイトのポップアップを許可してください。",
    "auth/popup-closed-by-user":"Google認証を中止しました。",
    "auth/unauthorized-domain":"この接続元ではGoogle認証を利用できません。",
    passkey_unavailable: "パスキーの準備ができませんでした。再読み込みしてお試しください。",
    passkey_timeout: "認証画面が開かないか、時間切れになりました。アプリ内ブラウザの場合はChromeまたはSafariで元のアプリを開き直してください。",
    NotAllowedError: "パスキー認証が中断されたか、利用できませんでした。画面が出ない場合はChromeまたはSafariで元のアプリを開き直してください。未登録の場合は先にLINEでログインし、パスキーを追加してください。",
    AbortError: "パスキー認証を中止しました。もう一度お試しください。",
    SecurityError: "このブラウザでは認証を開始できません。ChromeまたはSafariで元のアプリを開き直してください。",
    InvalidStateError: "このパスキーは登録済みです。パスキーでログインしてください。",
    invalid_ticket: "認証の有効時間を過ぎました。もう一度お試しください。",
  };
  status.textContent = messages[error.message] || messages[error.name] || (error.name === "TimeoutError" ? "サーバーへの接続が時間切れになりました。もう一度お試しください。" : "操作を完了できませんでした。もう一度お試しください。");
}

let googleSdk,googleReady;
async function loadGoogle(){
 googleSdk??=Promise.all([
  import("https://www.gstatic.com/firebasejs/11.0.2/firebase-app.js"),
  import("https://www.gstatic.com/firebasejs/11.0.2/firebase-auth.js"),
 ]).then(async([app,sdk])=>{
  const firebase=app.initializeApp({apiKey:"AIzaSyAWtITnn5uMOPBgOY0Bd7Rt5IN1ry8XoJI",authDomain:"urakata-app.firebaseapp.com",projectId:"urakata-app",appId:"1:407777765696:web:045c2d94729022b4eab2a5"},"account-google");
  const auth=sdk.getAuth(firebase);
  await sdk.setPersistence(auth,sdk.inMemoryPersistence);
  googleReady={auth,sdk};return googleReady;
 }).catch(error=>{googleSdk=null;throw error;});
 return googleSdk;
}
async function refreshGoogleLink(){
 try{
  const result=await accountRequest("google/link");
  if(!currentProfile)return;
  document.querySelector("#google-state").textContent=result.linked?result.email:"Googleアカウントは未連携です。";
  document.querySelector("#google-link").hidden=result.linked;
  document.querySelector("#google-unlink").hidden=!result.linked;
 }catch(error){showError(error);}
}
async function googleAction(action){
 if(googlePending||document.body.classList.contains("is-busy"))return;
 googlePending=true;
 const buttons=["google-login","google-link","google-unlink"].map(id=>document.getElementById(id));
 buttons.forEach(button=>{button.disabled=true;});
 let temporaryAuth;
 try{
  if(!googleReady){await loadGoogle();status.textContent="Google認証の準備ができました。もう一度ボタンを押してください。";return;}
  const {auth,sdk}=googleReady;temporaryAuth=auth;
  const provider=new sdk.GoogleAuthProvider();
  provider.setCustomParameters({prompt:"select_account"});
  const result=await sdk.signInWithPopup(auth,provider);
  const idToken=await result.user.getIdToken();
  const response=await accountRequest(action==="link"?"google/link":"google/sign-in",{idToken});
  if(action==="link"){await refreshGoogleLink();status.textContent="Googleアカウントを連携しました。";}
  else if(linking)await continueToApp();
  else show(response);
 }catch(error){showError(Object.assign(error,{message:error.code||error.message}));}
 finally{
  if(temporaryAuth)try{const {sdk}=await loadGoogle();await sdk.signOut(temporaryAuth);}catch{}
  googlePending=false;buttons.forEach(button=>{button.disabled=false;});
 }
}
document.querySelector("#google-login").onclick=()=>googleAction("login");
document.querySelector("#google-link").onclick=()=>googleAction("link");
document.querySelector("#google-unlink").onclick=()=>perform(async()=>{
 if(!confirm("Googleアカウントの連携を解除しますか？"))return;
 await accountRequest("google/unlink",{});
 status.textContent="Googleアカウントの連携を解除しました。";
 try{show(await accountRequest("session"));}catch{show(null);}
});
if(location.origin==="https://account.urakatabu.com")loadGoogle().catch(()=>{});
async function preparePasskey(kind) {
  if (preparing) return preparing;
  preparing = Promise.all([webauthn(), accountRequest(`passkeys/${kind}/options`, {})]).then(([browser, data]) => {
    prepared = {kind, browser, ...data, expires: Date.now() + 120000};
  }).finally(() => { preparing = undefined; });
  return preparing;
}

async function perform(action) {
  if(googlePending)return;
  document.body.classList.add("is-busy");
  for (const control of [passkey, authorize, register, logout]) control.disabled = true;
  status.textContent = "確認しています…";
  try { await action(); }
  catch (error) { showError(error); }
  finally { document.body.classList.remove("is-busy"); for (const control of [passkey, authorize, register, logout]) control.disabled = false; }
}

// Invoke the credential API before the click handler yields. Fetching options or
// loading scripts here can lose the browser's user activation.
function startPasskey(kind) {
  if (!prepared || prepared.kind !== kind || prepared.expires <= Date.now()) {
    return perform(async () => {
      await preparePasskey(kind);
      status.textContent = "準備ができました。もう一度パスキーのボタンを押してください。";
    });
  }
  const {browser, options, ticket} = prepared;
  prepared = undefined;
  return perform(async () => {
    status.textContent = "指紋・顔認証などで確認してください。認証画面が開かない場合はChromeまたはSafariでお試しください。";
    let timer;
    try {
      const pending = kind === "login" ? browser.startAuthentication({optionsJSON: options}) : browser.startRegistration({optionsJSON: options});
      const response = await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => { reject(new Error("passkey_timeout")); browser.WebAuthnAbortService?.cancelCeremony(); }, 65000);
      })]);
      const profile = await accountRequest(`passkeys/${kind}/finish`, {ticket, response});
      if (kind === "register") status.textContent = "パスキーを追加しました。";
      else if (linking) await continueToApp();
      else show(profile);
    } finally {
      clearTimeout(timer);
      if ((kind === "login" && !passkey.hidden) || (kind === "register" && !register.hidden)) preparePasskey(kind).catch(() => {});
    }
  });
}
passkey.onclick = () => startPasskey("login");
register.onclick = () => startPasskey("register");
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
  document.querySelector("#google-login").disabled=true;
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
