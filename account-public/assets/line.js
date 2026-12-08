import {accountRequest} from "./api.js";
import {accountLiffId} from "./config.js";

const button = document.querySelector("#continue");
const status = document.querySelector("#status");
const callback = "https://account.urakatabu.com/line.html";

async function prepare() {
  if (!accountLiffId) {
    document.body.classList.remove("is-checking");
    status.textContent = "LINEでの本人確認は準備中です。";
    return;
  }
  const script = document.createElement("script");
  script.src = "https://static.line-scdn.net/liff/edge/2/sdk.js";
  await new Promise((resolve, reject) => {
    script.onload = resolve;
    script.onerror = reject;
    document.head.append(script);
  });
  await liff.init({liffId: accountLiffId});
  if (!liff.isLoggedIn()) {
    document.body.classList.remove("is-checking");
    button.hidden = false;
    button.onclick = () => liff.login({redirectUri: callback});
    return;
  }
  status.textContent = "裏方アカウントを確認しています…";
  const idToken = liff.getIDToken();
  if (!idToken) throw new Error("invalid_line_token");
  await accountRequest("line/sign-in", {idToken});
  let next = "";
  try {
    next = sessionStorage.getItem("account-return") || "";
    sessionStorage.removeItem("account-return");
  } catch {}
  location.replace("/" + (next.startsWith("?") ? next : ""));
}
prepare().catch(error => {
  document.body.classList.remove("is-checking");
  status.textContent = error.message === "registration_required" ?
    "このLINEアカウントはLMCに登録されていません。" : "本人確認できませんでした。ログイン画面からやり直してください。";
});
